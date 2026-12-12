/**
 * dsh-flowgate · 流程模型
 *
 * 一条流程是什么、坏了怎么修、门禁能不能过、报告依据怎么算——这些问题的答案只该有一份。
 * 工具层只负责「什么时候问」，判定本身留在这里；这样 flowgate_status、工作台按钮、
 * 自动门禁三条路径读到的才是同一套规则。
 *
 * 依赖方向：flow → scope / workspace / acceptance / provenance / rollback / runtime / write。
 * 需要「当前服务实例」的两处（工作区配置、页面版本）经 lib/service.js 取，
 * 不反向 import lib/index.js——判定层不该依赖工具层的装配顺序。
 */

import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { deriveTitle, sanitizeTitle } from './requirements.js'
import { assertBriefSize, clampText } from './limits.js'
import { captureSnapshot, findingCounts, sameSnapshot } from './provenance.js'
import { reviewAdvisoriesOf, reviewOverrideIds, unverifiedMinorDefectsOf, validReviewOverrideRecord } from './advisories.js'
import { findingId, visibleEntries } from './ledger.js'
import { acceptanceLedger, acceptanceRejections, evidenceSignalOf, evidenceStateOf, METHOD_LABEL, normalizeAc, normalizeCriteria, noAcceptanceDeclarationOf, noAcceptanceReasonOf, scopeReadiness, testReportId } from './acceptance.js'
import { buildTerminalEvidence, verifyTerminalEvidence } from './evidence.js'
import { countPointResults, gapSentence, pointAuditSentence, validPointAudit } from './notes.js'
import { graphemeLength, normalizeEnum } from './text.js'
import { emptyRollbacks, repairRollbacks } from './rollback.js'
import { emptyBlocks, repairBlocks } from './blocks.js'
import { emptyScopeCycle, isToolExemptionEligible, normalizeTarget, reconcileScopeFiles, supplementedCommandList, uncoveredScopeCommands, uncoveredScopeFiles } from './scope.js'
import { captureRuleConfig, stageConfig } from './workspace.js'
import { CLOSURE_KINDS, DOC_DECISIONS, GATE_DECISIONS, GATE_END_KINDS, GATE_MODES, GATE_REQUEST_KINDS, GATE_STATES, PRESETS, SETTLED_STATUSES, STAGES, STAGE_STATUSES, isClosed } from './stages.js'
import { EVENT } from './events.js'
import { commitFlowChange, commitStrict } from './write.js'
import { projectProfile } from './profile.js'
import { clientState, expectedClientRevisionOf, hostState, moduleRevisions, packageVersion, runtimeFields } from './runtime.js'
import { getService } from './service.js'
import { registerModuleRevision } from './revisions.js'
import { FLOW_SNAPSHOT_VERSION } from './snapshot.js'

export const FLOWGATE_MODULE_REVISION = '89f58e24282f8ae751c0a3d6c12cf842ab23d31f1af8b683238579eb9eb13e0a'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

const nowIso = () => new Date().toISOString()

// ---------------------------------------------------------------------------
// 流程模型
// ---------------------------------------------------------------------------

export function emptyStage(round = 1, stage) {
  return {
    round,
    status: 'pending',
    gate: 'pending',
    skipped: false,
    decidedAt: null,
    note: null,
    ...(stage === 'S3' ? { reviewOverrides: null } : {}),
    // 门禁请求记录：null 表示本阶段还没请求过门禁；请求时写成 { id, at, kind, endedAt, endKind }。
    gateRequested: null,
  }
}

/** 阶段轮次缺失或不可信时按第一轮算。 */
export function stageRoundOf(flow, stage = flow.stage) {
  const round = flow.stages?.[stage]?.round
  return Number.isSafeInteger(round) && round > 0 ? round : 1
}

export function isLive(flow) {
  // 「活 / 结束」只有一份判定（lib/stages.js 的 isClosed）：只认严格 true。
  // 从前这里是真值判断，与 sqlite-store、结项证据的 ===true 各说各话——
  // 同一个字段在两处给出相反的答案，就是 FD-01 那批缺陷的温床。
  return Boolean(flow) && !isClosed(flow)
}

/** 历史条款供报告复盘，重开范围时则开始新一轮审批。 */
export function releaseScope(flow, reason) {
  flow.scope = {
    frozen: false, frozenAt: null, withoutDocApproval: false,
    data: reason === 'reopened' ? null : flow.scope?.data ?? null,
  }
  flow.scopeReleaseReason = reason
}

export function isCurrentStageRound(flow, stage, round) {
  return isLive(flow) && flow.stage === stage && stageRoundOf(flow, stage) === round
}

// ---------------------------------------------------------------------------
// FG-E05：追问失败不静默
//
// 「用用户的话问」只写在规则目录里，宿主提问不受校验。系统能直接观测到的信号是
// 用户反问「这是什么」——问题里有他没见过的说法，他才反问。所以这里不枚举技术词，
// 只认反问：用户说「我不懂」就是最准的检测器。
// ---------------------------------------------------------------------------

/** 反问句式。只认「这是什么 / 什么意思 / 看不懂」这类，不认单独的「明白」——正常回答里也会出现。 */
export const REASK_MARKERS = ['这是什么', '是什么意思', '什么意思', '啥意思', '是啥意思', '是什么', '是啥', '为什么', '为啥', '怎么用', '看不懂', '看不明白', '不明白', '听不懂', '说人话']

/** 返回命中的反问词；没有反问返回空串。 */
export function reaskMarkerOf(text) {
  const value = typeof text === 'string' ? text.replace(/\s+/gu, ' ').trim() : ''
  if (!value) return ''
  for (const marker of REASK_MARKERS) if (value.includes(marker)) return marker
  return ''
}

/** 本轮有效的追问失败记录：换轮（重新审批回 S1）后旧账不算数。 */
export function grillWordingOf(flow) {
  const wording = flow?.grill?.wording
  if (!wording || !Number.isSafeInteger(wording.count) || wording.count <= 0) return null
  return stageRoundOf(flow) === wording.round ? wording : null
}

/** 记一次追问失败。同一轮累加；换轮从 1 重记——上一轮的失败不跟着压下一轮。 */
export function nextGrillWording(flow, question) {
  const round = stageRoundOf(flow)
  const prev = flow?.grill?.wording
  const count = prev && prev.round === round && Number.isSafeInteger(prev.count) && prev.count > 0 ? prev.count + 1 : 1
  return { round, count, question: String(question ?? '').slice(0, 200), at: new Date().toISOString() }
}

/**
 * 回执里的要求：第 1 次要求换大白话重问；第 2 次起不再重问，让用户按推荐定 / 先不定。
 * 同一次追问最多重来一次——换措辞不能变成原地打转。
 */
export function grillReaskHint(marker, count) {
  if (count <= 1) {
    return '用户没看懂这个问题（他说「' + marker + '」）。这一问算一次追问失败，最多重来一次：换大白话重问，不出现类名、函数名、文件路径、协议名；术语非用不可时在同一句里解释。'
  }
  return '用户又反问了（他说「' + marker + '」）。已经重问过一次还被反问：这一项别再换问法，把推荐项摊给用户，请他按推荐定或先不定。'
}

export function reviewDefectsOf(flow) {
  const defects = flow.stages?.S2?.reviewDefects
  return !flow.finished && flow.stage === 'S2' && Array.isArray(defects) ? defects : []
}

function reviewDefectGateError(flow, options) {
  const defects = reviewDefectsOf(flow)
  if (!defects.length) return null
  const selected = new Set(options.reviewDefectRound === stageRoundOf(flow, 'S2')
    && Array.isArray(options.resolvedReviewDefectIds) ? options.resolvedReviewDefectIds : [])
  const remaining = defects.filter(({ id }) => !selected.has(id)).length
  return remaining ? '还有 ' + remaining + ' 条评审问题未勾选，请勾选当前开发轮次的全部问题后完成开发。' : null
}

export function gateDiagnosticOf(flow, diagnostic) {
  if (diagnostic?.stage !== flow.stage) return null
  return diagnostic.round == null || diagnostic.round === stageRoundOf(flow) ? diagnostic : null
}

/**
 * R3：这一关是「自动通过被阻塞项拦下」，还是「等待被中断」。
 *
 * 这不是新状态，只是给同一个字段一个明确的语义：gateBlockers 只有两个写入点
 * （awaitGate 的 auto 阻塞分支、recordAutoBlockers），两处都自带 gateMode === 'auto'
 * 判断，所以「它存在」本身就是「这条流程在自动模式下被拦过」的事实。
 *
 * 刻意不在这里再读一次 flow.gateMode：那个值用户随时可切，切回 manual 之后清单还在，
 * 按它判断会让界面立刻改口说「等待已中断」——比不说更糟。
 */
export function autoBlockedOf(flow) {
  if (!flow) return null
  return gateDiagnosticOf(flow, flow.gateBlockers)
}

export function clearGateDiagnostics(flow) {
  flow.gateBlockers = null
  flow.reviewDefects = null
  flow.gateWaitReason = null
  flow.gateRecovered = null
}

/**
 * 读门禁请求记录。
 *
 * 记录要回答两件事（G40）：重启后 Agent 得知道上次等的是哪个门禁，界面也得区分
 * 「还在等」与「等过但中断了」。`true` 这种只表示「请求过」的形状一件都答不了，
 * 所以它不算记录——按没有处理，而不是替它编一个空 id。
 */
export function gateRequestOf(record) {
  const raw = record?.gateRequested
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : null,
    at: typeof raw.at === 'string' ? raw.at : null,
    // kind 与 endKind 按形状表归一（FD-06）：只查「是不是字符串」会让脏值一路流进
    // 等待复用比对（markGateRequested 的 current.kind === kind）与中断文案分派。
    // 认不出落 null——宁可多等一次确认，不能拿脏值错配成「已经答过了」。
    kind: normalizeEnum(raw.kind, GATE_REQUEST_KINDS).value ?? null,
    endedAt: typeof raw.endedAt === 'string' ? raw.endedAt : null,
    endKind: normalizeEnum(raw.endKind, GATE_END_KINDS).value ?? null,
    ...(raw.submitted && typeof raw.submitted === 'object' ? { submitted: raw.submitted } : {}),
  }
}

/**
 * 记下「这一轮确实请求过门禁」：用来区分「产物刚落地、Agent 还没请求」与「请求被中断」。
 * 前者不该提示用户「上次的请求被中断」。
 *
 * 同一份交件在多次等待和重启之间共用一个 id。交新产物时才生成新的请求。
 */
export function markGateRequested(flow, kind, { reuse, submitted } = {}) {
  const record = flow.stages[flow.stage]
  if (!record) return null
  // 交件与等签收是两次工具调用：交件时已经把闸打开了，等签收必须认同一张闸。
  // 换 id 会让 Agent 手上那个 gateId 立刻失效，界面也会把一次等待显示成两次。
  const current = gateRequestOf(record)
  if (reuse && current?.id === reuse && current.kind === kind && current.endKind !== 'blocked') {
    if (!current.endedAt) return current
    commitStrict(flow, (next) => {
      next.stages[next.stage].gateRequested = { ...record.gateRequested, endedAt: null, endKind: null }
      next.gateRecovered = null
      next.gateWaitReason = null
    }, '恢复门禁等待')
    return gateRequestOf(flow.stages[flow.stage])
  }
  const request = {
    id: 'gate_' + randomUUID().slice(0, 8),
    at: nowIso(),
    kind: kind ?? null,
    endedAt: null,
    endKind: null,
    ...(submitted ? { submitted } : {}),
  }
  // 新的一轮等待开始了：上一轮的「重启过」「已超时」都不再描述当前状态。
  commitStrict(flow, (next) => {
    next.stages[next.stage].gateRequested = request
    next.gateRecovered = null
    next.gateWaitReason = null
  }, '登记门禁请求')
  return request
}

/**
 * 给当前门禁请求收尾：等待器没了（超时、被取消、被新的等待取代），
 * 但请求本身确实发生过——不清空，只标记它是怎么结束的。
 *
 * 清掉会让界面回到「pending 且未中断」，把「没提交」与「提交了但没人点」合并成一件事。
 */
export function endGateRequest(flow, endKind, gateId) {
  const record = flow.stages[flow.stage]
  const request = gateRequestOf(record)
  if (!record || !request || request.endedAt) return null
  // 只收尾自己那一次：被取代时新等待已经写了自己的 id，
  // 旧调用晚一步回来，绝不能把新请求标成「已结束」——那正是「以为还在等、其实记录说结束了」。
  if (gateId && request.id !== gateId) return null
  const ended = { ...request, endedAt: nowIso(), endKind: endKind ?? 'unknown' }
  const change = { event: ended.endKind === 'timeout' ? EVENT.gate_timeout : EVENT.gate_interrupted, detail: {
    gateId: ended.id, kind: ended.kind, stage: flow.stage, endKind: ended.endKind,
  } }
  // 主动暂停时允许原等待自然收尾，用户回来后仍可沿用原门禁。
  if (ended.endKind === 'timeout' && isLive(flow) && !flow.pausedAt) {
    commitStrict(flow, (next, recordEvent) => {
      next.stages[next.stage].gateRequested = ended
      next.stages[next.stage].gate = null
      next.grill.pending = null
      clearGateDiagnostics(next)
      next.gateWaitReason = ended.endKind
      next.finished = true
      next.closure = { kind: 'timed_out', testId: null, at: ended.endedAt }
      next.execution = { status: 'stalled', text: '门禁等待超时，流程已结束。' }
      releaseScope(next, 'timeout')
      captureTerminalEvidence(next)
      recordEvent(change)
      recordEvent({ event: EVENT.flow_finished, detail: {
        skipped: skippedCount(next), closure: next.closure.kind, testId: null,
      } })
    }, '超时结项')
  } else {
    commitStrict(flow, (next, emit) => {
      next.stages[next.stage].gateRequested = ended
      next.gateWaitReason = ended.endKind
      emit(change)
    }, '收尾门禁请求')
  }
  return ended
}

export function createFlow({ sessionId, cwd, title, preset, brief, workspace, rootUnverified }) {
  const at = nowIso()
  // 类型写错时不能静默当成空串：需求原文是 S1 唯一的分析依据，
  // 悄悄丢掉之后流程还能照常跑，用户与 Agent 都会以为需求已经被记录下来了。
  if (brief !== undefined && brief !== null && typeof brief !== 'string') {
    throw new Error('需求原文必须是字符串，收到的是 ' + typeof brief + '。')
  }
  const text = typeof brief === 'string' ? brief : ''
  // 上限与计数口径都来自 lib/limits.js：这里按码元算过一版，两万个 emoji 会被当成四万个拒掉。
  assertBriefSize(text)
  // 档位写错要当场报错：静默回落到 fast 会让用户以为选了 strict。
  if (preset !== undefined && preset !== null && !PRESETS[preset]) {
    throw new Error('未知档位：' + String(preset) + '。可选 fast（小功能快速开发）或 strict（大需求严格执行）。')
  }
  const resolvedPreset = preset === 'strict' ? 'strict' : 'fast'
  return {
    id: 'f_' + randomUUID().slice(0, 12),
    /**
     * 快照代数：读侧靠它判断「这份数据是第几代的」，见 lib/snapshot.js。
     * 写盘时由 persist 统一刷新，这里给初值是为了让内存对象与盘上的文件同形——
     * 否则刚建好的流程在落盘之前看起来像一份没有版本号的历史快照。
     */
    schemaVersion: FLOW_SNAPSHOT_VERSION,
    sessionId,
    cwd,
    /**
     * 启动时没能确认 Agent 此刻的工作目录（G64）。
     *
     * cwd 是会话创建时的绑定值，G54 靠「和实际目录比对」来保证流程根没跑偏；
     * 但比对要问宿主，问不到时只能当「不知道」。不知道不等于一致——把它记在流程上，
     * 结项证据才写得出「这条流程的根有没有被核验过」，而不是一律看起来核验过。
     */
    rootUnverified: rootUnverified === true,
    title: cleanTitle(title, text),
    /** 界面里贴进来的需求原文；Agent 在 S1 用它提问，不再要求用户复述一遍。 */
    brief: text,
    createdAt: at,
    updatedAt: at,
    stage: 'S1',
    finished: false,
    pausedAt: null,
    resumeHint: null,
    preset: resolvedPreset,
    ruleConfig: captureRuleConfig(workspace, at),
    /**
     * 门禁模式：auto 没有阻塞项就直接通过，manual 每一步都停下等确认。
     * 默认跟随档位——strict 是「大需求严格执行」，不该被默认跳过人工确认；
     * fast 是小功能，每次都点一遍只是噪音。两种模式随时可切。
     */
    gateMode: resolvedPreset === 'strict' ? 'manual' : 'auto',
    /** 用户对预设的覆盖：null 表示跟随 preset。 */
    overrides: { analysisRules: null, angles: null, directions: null, rules: null },
    customAnalysisRules: [],
    customAngles: [],
    customDirections: [],
    customRules: [],
    scope: { frozen: false, frozenAt: null, data: null, withoutDocApproval: false },
    scopeReleaseReason: null,
    /**
     * 用户声明的额外只读工具名。
     * 宿主新增只读工具（例如刷新入口）时，插件不认识就一律拒绝——默认拒绝是对的，
     * 但没有出口的话，一个刷新按钮就能把整条流程卡死（实机踩到）。
     * 用户在这里声明「我确认它只读」，插件就放行；写工具与 shell 不接受这种豁免。
     */
    toolAllowlist: [],
    toolAllowlistPruned: [],
    /**
     * 被「默认拒绝」拦下过的工具（G67）：{ name, stage, firstAt, lastAt, count }。
     *
     * 只记未登记工具那一种拒绝，不记越界——越界有 scope 与补录通道，Agent 自己就能
     * 爬起来；未登记工具的出口只掌握在用户手里，用户看不到这件事，Agent 只能干等。
     * 界面据此在「只读豁免」里列出来，一次点击就能放行。
     */
    toolDenials: [],
    /**
     * Agent 提交的只读豁免请求（G67）：{ name, reason, stage, at, by }。
     *
     * 这是「Agent 能表态、不能自己批准」的那一半：请求只落在这里，不写进 toolAllowlist，
     * 要等用户在工作台确认。与 G58 的补录通道同一条边界。
     */
    toolAllowRequests: [],
    doc: { html: null, recommendedPreset: null, reason: null, at: null },
    /** 本轮 scope 作业的全部易失状态；退回 S1 时整体换掉，见 emptyScopeCycle。 */
    scopeCycle: emptyScopeCycle(),
    // reask 是「用户说先不定、卡片已收起」的那一项：pending 一清，恢复后就只剩一句「再问一次」，
    // 问哪一项、选项是什么全丢了，所以那一项要单独留在这里。
    grill: { pending: null, reask: null, answered: [] },
    /**
     * 宿主重启后补写的「门禁还开着，但等待器没了」记录：{ gateId, kind, stage, at }。
     * 与 gateRequested 分开存：后者是「请求过」，前者是「发现它悬在重启里」。
     */
    gateRecovered: null,
    /** 最近一次等待是怎么结束的：timeout / superseded / aborted / restart；null 表示还在等或没等过。 */
    gateWaitReason: null,
    // 决策与阶段推进一起落盘。回退重建阶段记录时，历史回执仍可按原 id 读取。
    gateReceipts: {},
    stages: { S1: emptyStage(), S2: emptyStage(), S3: emptyStage(1, 'S3'), S4: emptyStage() },
    review: null,
    /**
     * 评审发现账本：跨轮存在。每条问题有与行号无关的稳定 id，记着出现轮数与状态。
     * 它是「上一轮说过什么」的唯一答案——没有它，每轮评审都只能重新采样。
     */
    findings: [],
    /** 当前是第几轮评审；账本用它判断「第几次」。 */
    reviewRound: 0,
    /** 用户一次性接受（waive）的建议：{ at, by, ids, note } 的追加列表。 */
    waivers: [],
    /** 轮转审计游标：每轮额外审一个本轮没改过的文件，按顺序轮换，N 轮覆盖全仓。 */
    reviewAuditCursor: 0,
    /**
     * 本轮 S3 里主 Agent 真正读过哪些文件（相对流程根，来自守卫的放行回执）。
     *
     * 评审的「这个角度没发现问题」是个结论，判据 2 要求它不能在没有外部事实时显示为通过：
     * 子代理路径早有读取痕迹（readAttempts），手工路径此前只有自报。这里记的是守卫看到的事实，
     * 提交方填不了假；每轮评审交件后清空，避免上一轮的痕迹替这一轮免检（G63）。
     */
    reviewReads: [],
    /** 本轮「试着读过但没算」的记录：{ file, reason, tool, at }，reason 见 lib/guard.js 的读取规则。 */
    reviewReadMisses: [],
    /** 上一轮读过的文件：进入新一轮前把 reviewReads 快照到这里，用来解释「上一轮的记录不算」（G68）。 */
    reviewReadsPrev: [],
    /** 账本计数摘要：界面显示「持续第 N 轮」与改道判定都读它。 */
    reviewQuality: null,
    test: null,
    devChanges: null,

    /**
     * S4 退回时卡住的 AC 批次：{ gaps, statuses, streak, at }。
     * 同一批 AC 连续 TEST_STALL_LIMIT 轮没通过就改道 S1，别再让人在同一个循环里烧 token。
     */
    testStall: null,
    /**
     * 评审侧的同款记录：同一批阻塞发现连续 STALL_LIMIT 轮还在，就改道 S1。
     * 与 testStall 共用一套规则（lib/ledger.js 的 observeStall），只是 key 换成阻塞发现的 id。
     * 此前评审侧读的是账本里的 rounds，改道后不重置，用户换完方案第一次退回就又被扔回 S1（G29）。
     */
    reviewStall: null,
    /**
     * 每轮评审的趋势留档：{ round, blocking, advisories, at }，最多 5 条。
     * 不存报告全文——用户要判断的是「阻塞数在降还是在升」，不是把旧报告再读一遍。
     */
    reviewHistory: [],
    /**
     * 本流程被退回的累计账：{ total, byTrigger, byReason, skipped, last, log }。
     * 与 testStall 分工不同：testStall 判「是不是在原地打转」（会重置），
     * 这里记「这条流程一共被退回几次、每次是谁为什么」（只增不减），用来看成本与复盘。
     */
    rollbacks: emptyRollbacks(),
    /**
     * 交件被拦的累计账：{ total, byStage, byKind, byDecision, last, log }。
     * 与 rollbacks 分开记：退回是「换了阶段」，被拦是「没换阶段、原地补齐再交」。
     * 合成一个数之后，「退回占比」与「同一批卡住改道 S1」都会跟着算错。
     * 只留最近 BLOCK_LOG_LIMIT 条明细，全量在流程库的 blocks 表里。
     */
    blocks: emptyBlocks(),
    events: [],
  }
}

/** 标题来自 Agent 或界面输入，长度不可控：截断而不是让超长标题撑爆列表与快照。 */
export function cleanTitle(title, brief) {
  const raw = typeof title === 'string' ? title.trim() : ''
  if (raw) return sanitizeTitle(raw) || '未命名任务'
  return deriveTitle(brief) || '未命名任务'
}

/**
 * 冷恢复兜底：磁盘快照可能被手工改过，或者写到一半。
 * 这里只补结构、不改语义——缺的字段按新流程的默认值填，坏字段整个丢弃。
 * 没有这层的话，一个缺 `stages` 的快照会让 `flow.stages.S1.status` 抛 TypeError，
 * 而 hydrate 是同步调用，异常会一路冒到工具执行，整个会话的流程功能都用不了。
 */
/** 轮次号只增不减；坏值按第 1 轮处理，别让一条脏快照把计数洗回去。 */
export function nextScopeEpoch(cycle) {
  const current = cycle && Number.isSafeInteger(cycle.epoch) && cycle.epoch >= 1 ? cycle.epoch : 0
  return current + 1
}

/**
 * 冷恢复：整块读回 scope 作业状态。
 *
 * 逐字段抢救看起来更「宽容」，实际会把快照里的半套状态带进新的一轮——
 * 那正是 G21 的病根。这里只认两种结果：整块形状可信就整块留下，否则整块作废。
 */
export function repairScopeCycle(saved, fallback) {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return fallback
  const listOf = (value) => (Array.isArray(value) ? value : [])
  const objectOr = (value, empty) => (value && typeof value === 'object' && !Array.isArray(value) ? value : empty)
  return {
    epoch: Number.isSafeInteger(saved.epoch) && saved.epoch >= 1 ? saved.epoch : fallback.epoch,
    draft: objectOr(saved.draft, null),
    dropped: listOf(saved.dropped),
    risks: listOf(saved.risks),
    riskLast: listOf(saved.riskLast),
    strikes: objectOr(saved.strikes, null),
    requests: listOf(saved.requests),
    pendingCommands: listOf(saved.pendingCommands),
    declinedCommands: listOf(saved.declinedCommands),
    // R11：文件待补队列与命令队列同一形状。快照里没有这两个字段，
    // 整块形状可信时按空队列补齐——它们描述的是「这一轮被拒过什么」，
    // 丢了只是少问一次，不会让任何写入被放行。
    pendingFiles: listOf(saved.pendingFiles),
    declinedFiles: listOf(saved.declinedFiles),
  }
}

/**
 * 冷恢复的归一层：快照里的坏值按固定方向修，修不了的整份拒载。
 *
 * 方向性是这套规则的核心（G74）：
 *   - 只差大小写的枚举就地规范化（'Strict' → 'strict'）：意图明确，不算事故；
 *   - 缺失取默认；能往严落的往严落（scope.frozen 脏值落 false：没批准就要重新批准）；
 *   - 决定流程生死的布尔（finished / cancelled）与结项依据（closure.kind）认不出来
 *     就整份拒载——猜错任何一边都在伪造历史；
 *   - 档位（preset）认不出同样拒载：它是用户的选择，替用户猜等于替用户改主意；
 *   - 阶段认不出时整条作业线作废回落 S1（G21：scope 作业状态要么整块可信、要么整块作废）。
 *
 * 传 repairs 数组时逐条收集 { field, from, to, action }；拒载原因带 fatal 标记，
 * 由载入方（hydrate）转成界面可见的载入问题。事件留痕也由载入方负责：本函数会被
 * 只读路径反复调用（viewOf、归属检查），在这里写审计会造成同一份修复记录重复落盘。
 */
export function repairFlow(raw, repairs) {
  if (!raw || typeof raw !== 'object') return null
  if (typeof raw.id !== 'string' || typeof raw.sessionId !== 'string' || typeof raw.cwd !== 'string') return null
  const log = Array.isArray(repairs) ? repairs : []
  const show = (value) => typeof value === 'string'
    ? JSON.stringify(value).slice(0, 60)
    : Array.isArray(value) ? '数组' : value === null ? 'null' : value === undefined ? '缺省' : typeof value === 'object' ? '对象' : String(value)
  const note = (field, from, to, action) => log.push({ field, from: show(from), to: show(to), action })
  const reject = (field, value, why) => {
    log.push({ fatal: true, field, from: show(value), message: why })
    return null
  }
  if (!validReviewOverrideRecord(raw)) {
    return reject('stages.S3.reviewOverrides', raw.stages?.S3?.reviewOverrides,
      '评审例外凭据缺失、格式无效或与当前阶段及报告不匹配，无法载入快照。')
  }
  // 生死布尔只认 true / false / 缺省（含字符串形式）：1、'yes'、{} 都不可信，整份拒载。
  const lifeOf = (field, value) => {
    if (value === true || value === false || value === undefined || value === null) return value === true
    if (value === 'true') { note(field, value, true, 'normalized'); return true }
    if (value === 'false') { note(field, value, false, 'normalized'); return false }
    return null
  }
  const finished = lifeOf('finished', raw.finished)
  const cancelled = lifeOf('cancelled', raw.cancelled)
  if (finished === null) {
    return reject('finished', raw.finished, '快照里的 finished（' + show(raw.finished) + '）不是 true / false，无法判断这条流程是否已结束。修好这个字段再载入。')
  }
  if (cancelled === null) {
    return reject('cancelled', raw.cancelled, '快照里的 cancelled（' + show(raw.cancelled) + '）不是 true / false，无法判断这条流程是否已放弃。修好这个字段再载入。')
  }
  const presetGuess = normalizeEnum(raw.preset, Object.keys(PRESETS))
  if (raw.preset != null && raw.preset !== '' && !presetGuess.ok) {
    return reject('preset', raw.preset, '快照里的 preset（' + show(raw.preset) + '）不是 fast / strict。档位是用户的选择，不能替用户猜。')
  }
  let base
  try {
    base = createFlow({
      sessionId: raw.sessionId,
      cwd: raw.cwd,
      title: raw.title,
      preset: presetGuess.ok ? presetGuess.value : 'fast',
      brief: raw.brief,
    })
  } catch {
    // 原文超长这类不可修复的坏快照直接丢弃，不影响其他流程恢复。
    return null
  }
  if (presetGuess.ok && presetGuess.value !== raw.preset) note('preset', raw.preset, presetGuess.value, 'normalized')
  const flow = { ...base, ...raw }
  // 展开会把 raw.preset 原样盖回来（'Strict'、undefined 都会赢过 base 里修好的值）：
  // 档位只认归一结果——认得出写规范值，认不出/没写落 'fast'。
  flow.preset = presetGuess.ok ? presetGuess.value : 'fast'
  // 展开会把快照里的 title 原样盖回来：那份标题可能是旧的 40 字截断或带句末标点，
  // 形式收口必须在这一层重算，否则标题规则只对新流程成立。
  flow.title = cleanTitle(raw.title, raw.brief) || '未命名任务'
  flow.id = raw.id
  // 形状不对的规则快照直接当没有：不修、不补、不从半截数据里推授权。
  flow.ruleConfig = raw.ruleConfig && typeof raw.ruleConfig === 'object' && !Array.isArray(raw.ruleConfig)
    ? raw.ruleConfig : null
  flow.finished = finished
  flow.cancelled = cancelled
  // 只有明确写过 true 才算未核验：缺字段与 false 都表示核验过（G64）。
  flow.rootUnverified = flow.rootUnverified === true
  flow.pausedAt = typeof flow.pausedAt === 'string' && flow.pausedAt.trim() ? flow.pausedAt : null
  flow.resumeHint = typeof flow.resumeHint === 'string' && flow.resumeHint.trim() ? flow.resumeHint : null
  flow.gateReceipts = flow.gateReceipts && typeof flow.gateReceipts === 'object' && !Array.isArray(flow.gateReceipts)
    ? flow.gateReceipts : {}
  flow.actionReceipts = Array.isArray(flow.actionReceipts) ? flow.actionReceipts.filter((entry) =>
    typeof entry?.id === 'string' && typeof entry.fingerprint === 'string').slice(-128) : []
  // 模式只认精确小写：'AUTO' 规范成 auto 等于替用户把确认环节关掉。
  // 大小写不对或写错一律落 manual（往严：门禁宁可多等一次确认），并留下修复痕迹。
  const modeGuess = normalizeEnum(flow.gateMode, GATE_MODES)
  if (!modeGuess.ok || modeGuess.value !== flow.gateMode) {
    if (flow.gateMode != null) note('gateMode', flow.gateMode, 'manual', 'tightened')
    flow.gateMode = 'manual'
  }
  // 阶段认不出时整条作业线作废（G21）：产物与阶段记录都不可信，从 S1 重来；
  // 只差大小写（'s2' → 'S2'）则就地规范，产物不动。
  const stageGuess = normalizeEnum(raw.stage, STAGES)
  const stageReset = raw.stage != null && !stageGuess.ok
  if (stageGuess.ok) {
    if (flow.stage !== stageGuess.value) note('stage', raw.stage, stageGuess.value, 'normalized')
    flow.stage = stageGuess.value
  } else {
    if (raw.stage != null) note('stage', raw.stage, 'S1', 'tightened')
    flow.stage = 'S1'
  }
  if (stageReset) {
    for (const key of ['devChanges', 'snapshot', 'review', 'test', 'closure', 'execution', 'acceptanceDecision', 'terminalEvidence']) delete flow[key]
  }
  flow.stages = flow.stages && typeof flow.stages === 'object' && !Array.isArray(flow.stages) ? flow.stages : {}
  for (const stage of STAGES) {
    const saved = stageReset ? null : flow.stages[stage]
    const round = stageReset ? 1 : stageRoundOf(flow, stage)
    const record = { ...emptyStage(1, stage), ...(saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}), round }
    // 状态与门禁收进形状表：大小写写错就地规范；认不出按「还没开始」处理（往严，
    // 门禁必须重新确认、进度必须重新挣），并点名是哪个阶段的哪个字段。
    for (const [key, allowed] of [['status', STAGE_STATUSES], ['gate', GATE_STATES]]) {
      const guess = normalizeEnum(record[key], allowed)
      if (guess.ok) {
        if (record[key] !== guess.value) note('stages.' + stage + '.' + key, record[key], guess.value, 'normalized')
        record[key] = guess.value
      } else {
        if (record[key] != null && record[key] !== 'pending') note('stages.' + stage + '.' + key, record[key], 'pending', 'tightened')
        record[key] = 'pending'
      }
    }
    record.skipped = record.skipped === true
    // gateRequested 经 gateRequestOf 归一（FD-06）：kind / endKind 认不出落 null，
    // 否则脏值会流进等待复用比对与中断文案分派。
    record.gateRequested = gateRequestOf(record)
    flow.stages[stage] = record
  }
  flow.scope = { ...base.scope, ...(flow.scope && typeof flow.scope === 'object' ? flow.scope : {}) }
  // 冻结标记只认严格 true：1、'yes' 这类真值一律落 false（往严：没批准过就要重新批准）。
  if (flow.scope.frozen != null && flow.scope.frozen !== true && flow.scope.frozen !== false) {
    note('scope.frozen', flow.scope.frozen, false, 'tightened')
  }
  flow.scope.frozen = flow.scope.frozen === true
  // 结项依据不能猜：快照里写了 closure 就必须 kind 认得出，认不出整份拒载。
  if (flow.closure != null) {
    const kind = normalizeEnum(flow.closure?.kind, CLOSURE_KINDS)
    if (!kind.ok) {
      return reject('closure.kind', flow.closure?.kind, '快照里的结束方式（' + show(flow.closure?.kind) + '）认不出来。这条流程是怎么结束的不能猜，修好 closure.kind 再载入。')
    }
    if (kind.value !== flow.closure.kind) {
      note('closure.kind', flow.closure.kind, kind.value, 'normalized')
      flow.closure = { ...flow.closure, kind: kind.value }
    }
  }
  // lastRollback 只喂 10 秒防重复退回的幂等判重（decisions.js）：at 不是安全数字时
  // Date.now() - 'x' 得 NaN，判重永远失效——重复退回会清掉刚重做的产物。
  // 形状不对整块置空（当作「没有上次退回」），修好比沿用一条读不懂的时间戳更严。
  if (flow.lastRollback !== null && flow.lastRollback !== undefined
    && (!flow.lastRollback || typeof flow.lastRollback !== 'object' || Array.isArray(flow.lastRollback)
      || !Number.isSafeInteger(flow.lastRollback.at))) {
    note('lastRollback', flow.lastRollback, null, 'tightened')
    flow.lastRollback = null
  }
  if (!isLive(flow)) {
    releaseScope(flow, flow.cancelled ? 'cancelled' : flow.closure?.kind === 'timed_out' ? 'timeout' : 'finished')
  } else if (flow.scope.frozen || flow.scopeReleaseReason !== 'reopened') {
    flow.scopeReleaseReason = null
  }
  flow.doc = { ...base.doc, ...(flow.doc && typeof flow.doc === 'object' ? flow.doc : {}) }
  // doc.decision.kind 必须是合法的文档决定（approve / revise，与 decideDoc 同一张单）。
  // 脏 kind 若原样保留，decideDoc 的幂等分支读它就像读一句咒语：用户点批准
  // 永远只拿回原值，流程卡死。认不出就当作还没决定过——宁可多批一次，不能锁死。
  if (flow.doc.decision != null && !DOC_DECISIONS.includes(flow.doc.decision?.kind)) {
    note('doc.decision', flow.doc.decision, null, 'tightened')
    flow.doc.decision = null
  }
  flow.grill = { ...base.grill, ...(flow.grill && typeof flow.grill === 'object' ? flow.grill : {}) }
  const pending = flow.grill.pending
  if (pending && !isCurrentStageRound(flow, pending.stage, pending.round)) flow.grill.pending = null
  flow.gateBlockers = gateDiagnosticOf(flow, flow.gateBlockers)
  flow.reviewDefects = gateDiagnosticOf(flow, flow.reviewDefects)
  const request = gateRequestOf(flow.stages[flow.stage])
  if (!request?.id || flow.gateRecovered?.gateId !== request.id) flow.gateRecovered = null
  flow.gateWaitReason = flow.gateRecovered ? 'restart' : request?.endKind && request.endKind !== 'decided' ? request.endKind : null
  flow.overrides = { ...base.overrides, ...(flow.overrides && typeof flow.overrides === 'object' ? flow.overrides : {}) }
  for (const key of ['customAnalysisRules', 'customAngles', 'customDirections', 'customRules', 'toolAllowlist', 'toolDenials', 'toolAllowRequests', 'events']) {
    if (!Array.isArray(flow[key])) flow[key] = []
  }
  const approvedTools = [...new Set(flow.toolAllowlist.filter(isToolExemptionEligible))]
  const removedTools = flow.toolAllowlist.filter((name) => typeof name === 'string' && !isToolExemptionEligible(name))
  if (flow.toolAllowlist.length !== approvedTools.length) {
    note('toolAllowlist', flow.toolAllowlist.length, approvedTools.length, 'tightened')
    flow.toolAllowlist = approvedTools
  }
  const previousPruned = Array.isArray(flow.toolAllowlistPruned) ? flow.toolAllowlistPruned : []
  flow.toolAllowlistPruned = [...new Set([...previousPruned, ...removedTools]
    .filter((name) => typeof name === 'string' && !isToolExemptionEligible(name))
    .map((name) => name.slice(0, 64)))].slice(0, 12)
  // scope 作业状态要么整块可信、要么整块作废：不做逐字段抢救。
  // 抢救出来的半套状态正是 G21 的来源——草稿清空了、队列还在，界面自相矛盾。
  flow.scopeCycle = repairScopeCycle(raw.scopeCycle, base.scopeCycle)
  // 卡住记录同理：形状不对就当作没卡住，别让一条坏快照决定「改道 S1」。
  if (!flow.testStall || typeof flow.testStall !== 'object' || Array.isArray(flow.testStall)
    || !Array.isArray(flow.testStall.gaps) || !Number.isSafeInteger(flow.testStall.streak)) {
    flow.testStall = null
  } else {
    // 缺口身份（id + 验收办法）与改道次数都要可信：缺了 keys 就没法判断「还是不是同一批」，
    // 而 redirects 决定界面要不要升级提示，坏值按「还没改道过」处理。
    if (!Array.isArray(flow.testStall.keys)) flow.testStall.keys = []
    flow.testStall.redirects = Number.isSafeInteger(flow.testStall.redirects) && flow.testStall.redirects >= 0 ? flow.testStall.redirects : 0
  }
  // 评审侧的卡住记录同理：形状不可信就当作没卡住；keys / redirects / history 逐项兜底。
  if (!flow.reviewStall || typeof flow.reviewStall !== 'object' || Array.isArray(flow.reviewStall)
    || !Array.isArray(flow.reviewStall.keys) || !Number.isSafeInteger(flow.reviewStall.streak)) {
    flow.reviewStall = null
  } else {
    flow.reviewStall.redirects = Number.isSafeInteger(flow.reviewStall.redirects) && flow.reviewStall.redirects >= 0 ? flow.reviewStall.redirects : 0
    if (!Array.isArray(flow.reviewStall.history)) flow.reviewStall.history = []
  }
  // 审计失败账只认「有次数的对象」：脏值会让界面显示「失败了 NaN 次」，比不显示更糟。
  if (flow.auditFailures !== undefined) {
    const failures = flow.auditFailures
    if (!failures || !Number.isSafeInteger(failures.count) || failures.count <= 0) delete flow.auditFailures
  }
  // 评审趋势只留最近 5 轮：坏条目丢弃，别让一条脏快照在界面上画出一张假曲线。
  flow.reviewHistory = Array.isArray(flow.reviewHistory)
    ? flow.reviewHistory.filter((entry) => entry && Number.isSafeInteger(entry.round)).slice(-5)
    : []
  // 回退账只保留可信的字段：坏形状按「还没退过」处理，别让一条坏快照算出负数次数。
  // 退回单（trigger / reason / note / evidence）是这一版新加的维度，快照里没有就按空账算。
  flow.rollbacks = repairRollbacks(flow.rollbacks)
  // 交件被拦账同样只认可信的条目：坏形状按「还没被拦过」处理。
  flow.blocks = repairBlocks(flow.blocks)
  // 快照里可能带着已废弃的整理稿字段：一律丢掉，需求依据只有 brief 原文。
  delete flow.summary
  // 单值的被拒命令字段已被 pendingCommands 队列取代：展开会把旧值带回来，
  // 留着只会变成没人读的僵尸字段，读它的代码也已经改完了。
  delete flow.lastDeniedCommand
  // 快照里的授权字段同样丢掉：权限只有一个来源，就是冻结 scope 的 commands 清单。
  delete flow.shellGrant
  delete flow.writeGrants
  delete flow.directionWriteDeclared
  // 旧的顶层 scope 作业字段已经搬进 scopeCycle：展开会把它们原样带回来，
  // 留着就是两份真相，而且是没人更新的那一份。
  for (const key of [
    'pendingScope', 'pendingScopeDropped', 'pendingScopeRisks', 'scopeRiskLast',
    'scopeRiskStrikes', 'scopeRequests', 'pendingCommands', 'declinedCommands',
  ]) {
    delete flow[key]
  }
  return flow
}

export function activeAngles(flow, workspace) { return stageConfig(flow, 'S3', workspace).ids }
export function activeDirections(flow, workspace) { return stageConfig(flow, 'S4', workspace).ids }
export function angleCatalog(flow, workspace) { return stageConfig(flow, 'S3', workspace).catalog }
export function directionCatalog(flow, workspace) { return stageConfig(flow, 'S4', workspace).catalog }
export function ruleSourceOf(flow, workspace) { return stageConfig(flow, 'S2', workspace).source }
export function activeRules(flow, workspace) { return stageConfig(flow, 'S2', workspace).ids }
export function ruleCatalog(flow, workspace) { return stageConfig(flow, 'S2', workspace).catalog }
export function resolveRules(flow, workspace) { return stageConfig(flow, 'S2', workspace).items }
export function resolveAngles(flow, workspace) { return stageConfig(flow, 'S3', workspace).items }
const SCOPE_DIRECTION_ID = 'acceptance'
const SCOPE_DIRECTION_ALT_ID = 'acceptance-scope'
const SCOPE_DIRECTION_NAME = '验收标准（来自本次 scope）'

function evidenceCommandSuffix({ verification }) {
  // 冷恢复的旧 scope 可能仍把纯准备命令写在 AC 中。派生计划只展示可作为证据的命令。
  const commands = (verification.commands ?? []).filter((command) => evidenceSignalOf(command).ok)
  return commands.length
    ? '（命令：' + commands.join(' / ') + '）'
    : '（方法：' + verification.method + '，未声明命令）'
}

/** 每条验收标准的证明方式，附在要点正文后面（FG-E04）。 */
const POINT_METHOD_SUFFIX = {
  unit: evidenceCommandSuffix,
  integration: evidenceCommandSuffix,
  manual: () => '（人工核验）',
  visual: () => '（视觉对齐）',
}

/**
 * 把一条方向计划化成可提交的要点。内置方向的要点 id 由内容哈希生成；
 * 「来自 scope」的方向自带 id（就是 AC 编号），不能再哈希——编号是账本与报告互指的钥匙。
 */
function withPointPlan(direction, fixedIds = null) {
  const points = [...(direction?.points ?? [])]
  const occurrences = new Map()
  const pointPlan = points.map((point, index) => {
    const fixed = Array.isArray(fixedIds) ? fixedIds[index] : null
    if (fixed) return { id: fixed, point }
    const occurrence = (occurrences.get(point) ?? 0) + 1
    occurrences.set(point, occurrence)
    const key = JSON.stringify([direction.id, point, occurrence])
    return { id: 'pt-' + createHash('sha256').update(key).digest('hex').slice(0, 32), point }
  })
  return { ...direction, points, pointPlan }
}

/**
 * S4 的计划里必须出现用户在 S1 批准的验收标准（FG-E04）。
 *
 * 以前 S4 只读方向目录：验收标准一条都不进测试计划，报告却另有一套 acceptance 账本，
 * 两本账各自记缺口；fast 档位把方向全部关掉时 S4 甚至会报「没有启用的测试方向」。
 * 派生方向刻意不过 stageConfig——验收标准是 scope 事实，不是可勾选的目录条目。
 */
function scopeDirection(flow, catalog) {
  const criteria = normalizeCriteria(flow?.scope?.data?.acceptance_criteria)
  if (!criteria.length) return null
  // 自定义目录已经占了 acceptance 时让位：两套编号同名会让回执与账本各指一处。
  const taken = new Set((catalog ?? []).map((entry) => entry?.id))
  const id = taken.has(SCOPE_DIRECTION_ID) ? SCOPE_DIRECTION_ALT_ID : SCOPE_DIRECTION_ID
  const points = criteria.map((criterion, index) => {
    const acId = normalizeAc(criterion.id) || 'AC-' + (index + 1)
    const when = criterion.when.trim()
    const then = criterion.then.trim()
    const body = when && then
      ? when + ' → ' + then
      : when ? '当 ' + when
        : then ? '则 ' + then
          : (criterion.verification.procedure || '这条验收标准没有写 when / then')
    const suffix = POINT_METHOD_SUFFIX[criterion.verification.method]?.(criterion) ?? ''
    return { id: acId, point: body + suffix }
  })
  return {
    direction: { id, name: SCOPE_DIRECTION_NAME, source: 'scope', points: points.map((point) => point.point) },
    ids: points.map((point) => point.id),
  }
}

export function resolveDirections(flow, workspace) {
  const config = stageConfig(flow, 'S4', workspace)
  const directions = config.items.map((direction) => withPointPlan(direction))
  const derived = scopeDirection(flow, config.catalog)
  if (derived) directions.push(withPointPlan(derived.direction, derived.ids))
  return directions
}

/**
 * 全文、冻结 scope 和实际启用规则共同决定报告依据。
 *
 * 运行环境（宿主/客户端版本）刻意不参与：它衡量的是「这份报告可不可信」，
 * 不是「这份报告针对哪些代码」。把它算进 id，重载插件、重新生成 revision 标记
 * 这类与代码无关的动作就会让全部验收证据变成「版本不一致」——
 * 12 条全 pass 的报告在一次重启后全判未覆盖，正是这么发生的。
 * 环境可信度由 runtimeOf() 单独报告，不参与内容比对。
 */
export function currentSnapshot(flow) {
  const workspace = getService()?.workspaceOf(flow.cwd)
  const previousFiles = (flow.snapshot?.files ?? []).map((file) => file.path)
  return captureSnapshot({
    ...flow,
    devChanges: { ...flow.devChanges, files: [...(flow.devChanges?.files ?? []), ...previousFiles] },
  }, {
    preset: flow.preset,
    stages: Object.fromEntries(STAGES.map((stage) => [
      stage,
      stageConfig(flow, stage, workspace).items,
    ])),
  })
}

/**
 * 运行版本：宿主层与页面层分开算，合并态 status 仍是三值（verified / mismatch / unverified），
 * 既有消费方（布局证据回执、visualResult）读的是它，语义不变。
 * 页面层的 absent 与 unverified 在合并态里都记 unverified——把保护性断言改弱比多一个分支更糟；
 * 但 status 输出会各自念出来，Agent 才分得清「页面没开」和「上报了垃圾」。
 */
/**
 * 验收引用要按真实文件核对：按 citations 里出现的文件去重读一次，读不到也记下来，交给账本降级。
 *
 * R16：extra 是「这一次正要交上去、还没落盘」的记录。交件期要核对引用，
 * 就必须读它自己带的文件；只读盘上已有的旧报告，新引用永远查不到源文件，
 * 于是每条都被判成「不在可核对范围」——比不核对更误导。
 */
export function evidenceCitations(flow, extra = []) {
  const entries = [
    ...(Array.isArray(flow?.test?.acceptance) ? flow.test.acceptance : []),
    ...(Array.isArray(flow?.review?.acceptance) ? flow.review.acceptance : []),
    ...(Array.isArray(extra) ? extra : []),
  ]
  const files = new Set()
  for (const entry of entries) {
    for (const citation of Array.isArray(entry?.citations) ? entry.citations : []) {
      const file = typeof citation?.file === 'string' ? citation.file.trim() : ''
      if (file) files.add(file)
    }
  }
  const cache = new Map()
  return [...files].slice(0, 40).map((file) => {
    const source = findingSource(flow, file, cache)
    return source
      ? { file, lineCount: source.lineCount, lines: source.lines }
      : { file, lineCount: 0, lines: [], error: '文件不存在、不可读或不在项目目录内' }
  })
}

export function runtimeOf(flow, extraAcceptance = []) {
  const page = getService()?.runtimeClients.get(flow.sessionId)
  const detected = moduleRevisions()
  const host = hostState(detected)
  const client = clientState(page ?? null, detected.expectedClientRevision ?? expectedClientRevisionOf())
  // 运行版本字段只在这里产出一次；stale / hostStatus 是内部消费方沿用的旧名字。
  const runtime = {
    ...runtimeFields(packageVersion(), host, client),
    stale: host.stale,
    hostStatus: host.status,
    pageId: page?.pageId ?? '',
    viewport: page?.viewport ?? null,
    layoutEvidence: flow.layoutEvidence ?? [],
    cwd: flow.cwd ?? '',
    evidenceSources: evidenceCitations(flow, extraAcceptance),
    scopeFiles: Array.isArray(flow?.scope?.data?.in_scope?.files_expected_to_change)
      ? flow.scope.data.in_scope.files_expected_to_change : [],
  }
  if (host.status !== 'verified') return { ...runtime, status: host.status, reason: host.reason }
  // 页面层：过期与「没参与」都归 absent，由 clientState 一处判定。TTL 只在那里比一次——
  // 两处各比一次，阈值一旦漂移，页面层与合并层就会对「过期」给出不同结论，而 G38 的价值
  // 恰恰在两层结论可互相核对。这里只补 clientState 看不到的页面实例信息。
  if (client.status === 'verified' && page?.pageId && page.viewport) {
    return { ...runtime, status: 'verified', reason: '页面执行的插件与宿主实际加载模块版本均已核对。' }
  }
  if (client.status === 'mismatch') return { ...runtime, status: 'mismatch', reason: client.reason }
  // verified 却缺 pageId / 视口的记录不该存在；真出现也按「实例不全」念，
  // 不借用「已核对」的文案，更不把「过期」再判一遍。
  if (client.status === 'verified') return { ...runtime, status: 'unverified', reason: '页面实例或视口信息缺失，页面层无法核对。' }
  return { ...runtime, status: 'unverified', reason: client.reason || '页面尚未上报实际执行的插件指纹。' }
}

export function acceptanceOf(flow, snapshot = currentSnapshot(flow)) {
  return acceptanceLedger(flow, snapshot, runtimeOf(flow))
}

/**
 * 结项时把证据组装进流程状态。
 *
 * 调用点必须在 commitStrict 的 mutate 里：证据正文与 finished / closure 同一次事务落盘，
 * 要么一起在，要么一起不在。以前这里是「先提交结项、再写独立文件」，第二步失败就只能
 * 把错误记在内存里——重启即丢，清理时又看不见（T2）。
 */
export function captureTerminalEvidence(flow, ledger) {
  const snapshot = flow.test?.snapshot ?? flow.snapshot ?? { id: '' }
  flow.terminalEvidence = buildTerminalEvidence(flow, ledger ?? acceptanceOf(flow, snapshot))
}

/**
 * 读回一条已结项流程的证据，并核验它没被改过。
 *
 * 只读，不补写：证据要么在结项那次事务里就存进去了，要么这条流程本来就没有。
 * 需要重算时现场按当前状态组装一份即可——但那是「现在的判定」，不是「当时签收的
 * 判定」，所以绝不覆盖已存的那份。
 */
export function terminalEvidenceOf(flow) {
  const evidence = flow?.terminalEvidence
  if (!evidence) return { ok: false, reason: '这条流程没有结项证据。' }
  return verifyTerminalEvidence(evidence, flow)
}

// canEnter 已删：全库没有调用点（死代码），且它的 index <= 0 分支会把
// 「查无此人」当成起点放行。真要恢复阶段推进判定时从形状表重写，
// 不要从 git 历史里把这个带病版本捞回来。

export function skippedCount(flow) {
  return STAGES.filter((s) => flow.stages[s].status === 'skipped_by_user').length
}

/**
 * 只比代码内容：评审之后代码变了才该拦。
 *
 * 规则与配置（含 S4 自己的测试方向）刻意不进这个比较——
 * 在 S4 里勾一个测试方向会让整份快照 id 变，于是评审「失效」，
 * 用户只能退回 S2 重做一遍评审，而代码其实一行没动。
 * 快照不完整（文件读不到）时仍然拦：那时连「代码有没有变」都无从判断。
 */
export function sameCode(left, right) {
  if (left?.complete !== true || right?.complete !== true) return false
  const codeOf = (side) => JSON.stringify((side.files ?? []).map((file) => [file.path, file.hash]))
  return codeOf(left) === codeOf(right)
}

/** S2 的留存快照仍可供后续快照跟踪文件，但交件必须来自当前开发轮次。 */
export function hasDevSummary(flow) {
  return Boolean(flow.devChanges && flow.snapshot)
}

function devSummaryDefect(flow) {
  if (!hasDevSummary(flow)) return '当前开发轮次还没有提交开发摘要（flowgate_gate）。'
  if (flow.snapshot.complete !== true) return '开发快照不完整，请检查变更采集或文件读取后重新提交开发摘要。'
  return ''
}

/**
 * 产物自身的完整性：这份报告自己站不站得住。
 *
 * 与门禁判定的分界在「谁来负责」：这里只判提交方当场就能修的东西——
 * 快照不完整、发现全没核实、严重发现被丢弃、角度没读完；而「评审后代码变了」
 * 「验收还有缺口」取决于外部条件与用户取舍，只属于签收时的 gateValidation（G47）。
 *
 * 交件与签收引用同一份判据：以前只有签收时问，于是交件报 submitted、
 * 用户一点按钮才 409——Agent 不知道，用户点不动，流程卡在那里（N10）。
 */
/**
 * 缺字段的字段说明。
 *
 * 同一份 missing 列表里混着两件事：真没写的字段，和写了但内容不合格的字段
 * （evidence 贴了整行源码）。两者都要丢弃这条发现，但说成同一句会让 Agent
 * 去补一个已经填过的字段，第二次还是同一句话。
 */
function missingFieldParts(item) {
  const missing = Array.isArray(item?.missing) ? item.missing : []
  const invalidOf = new Map((Array.isArray(item?.invalid) ? item.invalid : [])
    .filter((entry) => typeof entry?.field === 'string' && entry.field)
    .map((entry) => [entry.field, clampText(String(entry.why ?? ''), 120)]))
  return {
    plain: missing.filter((field) => !invalidOf.has(field)),
    invalid: [...invalidOf.entries()].map(([field, why]) => ({ field, why })),
  }
}

function missingFieldText(item, plainPrefix = '缺少字段：') {
  const parts = missingFieldParts(item)
  const segments = []
  if (parts.plain.length) segments.push(plainPrefix + parts.plain.join('、'))
  for (const { field, why } of parts.invalid) segments.push(field + ' 不合格' + (why ? '（' + why + '）' : ''))
  return segments.length ? segments.join('；') : plainPrefix + '证据'
}

/** 「角度名 第 N 条」+ 字段说明：中文里「条缺 X」与「条 evidence 不合格」要贴不同间隔。 */
function findingFieldLine(name, item, plainPrefix) {
  const seq = Number.isSafeInteger(item?.index) ? item.index + 1 : '?'
  const text = missingFieldText(item, plainPrefix)
  // 「第 1 条缺 kind」连写、「第 1 条 evidence 不合格」留一个空格：中文里两种间隔不同。
  return name + ' 第 ' + seq + ' 条' + (/^缺/u.test(text) ? text : ' ' + text)
}

// G82：交件和签收都至少需要一个启用角度的结论。
export function reviewAngleIssue(enabled, submitted) {
  if (!enabled.length) return '当前没有启用的评审角度，请先在阶段设置里勾选至少一个。'
  const enabledIds = new Set(enabled.map(({ id }) => id))
  if (submitted.some(({ id }) => enabledIds.has(id))) return ''
  return '评审报告没有任何启用角度的结论。本轮启用：' + enabled.map(({ name, id }) => name || id).join('、')
    + '。请按实际评审结果补交至少一个启用角度。'
}

export function canSkipReviewWithoutReport(flow) {
  const defect = flow.reviewDefects
  return flow.stage === 'S3' && !flow.review && defect?.stage === 'S3'
    && defect.round === stageRoundOf(flow, 'S3')
    && defect.details?.some(({ code }) => code === 'empty-angles') === true
}

function artifactSignals(flow, stage, snapshot) {
  // details 是同一批判据的结构化形态：每条带 code（哪种缺陷）与可核对的定位
  // （ac / file / line / anchor）。R16 之前这里只有一句人话，界面只能整段显示，
  // Agent 也无法一眼看出「是哪一条 AC 的第几行对不上」。
  const out = { snapshot: '', emptyAngles: '', unverified: '', rejectedOnly: '', evidence: '', evidenceList: [], dropped: '', coverage: '', unverifiedAngleIds: [], droppedAngleIds: [], coverageAngleIds: [], rejectedAngleIds: [], details: [] }
  if (stage === 'S2') {
    out.snapshot = devSummaryDefect(flow)
    if (out.snapshot) out.details.push({ code: 'snapshot', message: out.snapshot })
  }
  if (!['S3', 'S4'].includes(stage)) return out
  const report = stage === 'S3' ? flow.review : flow.test
  if (!sameSnapshot(report?.snapshot, snapshot ?? currentSnapshot(flow))) {
    out.snapshot = '当前报告的内容或规则快照已失效或不完整，请重新提交本阶段报告后再确认。'
    out.details.push({ code: 'snapshot', message: out.snapshot })
    return out
  }
  // 证据缺口在交件期就判过并打在条目上（R4）：这里读标记，不重算。
  // 重算会让「交件被拦下的那几条」和「签收时看到的理由」变成两套判据——
  // 一处说缺 citations、另一处说未覆盖，谁也解释不清到底哪份算数。
  //
  // 只有 S4 读，而且只在「一条证据都没站住」时才算缺陷：
  // - S3 的 acceptance[] 是预交材料，真正的验收账在 S4。它挡评审签收会让「顺带交了
  //   一条引用错 AC 的证据」卡住评审，而评审的产出是发现与结论，不是验收账（REV-09
  //   要治的是静默丢弃，界面从 view.review.acceptance 的 rejection 字段直接读）。
  // - S4 全部被拒 = 这份报告没有一条能用的验收证据，交上去也签不了，退回补。
  //   部分被拒只是缺口：账本会逐条记成未覆盖，结项时必须显式确认，那是既有路径。
  //   在这里连缺口一起拦，会把「有缺口」和「整份作废」混成一件事。
  const rejected = acceptanceRejections(report?.acceptance)
  const entries = Array.isArray(report?.acceptance) ? report.acceptance : []
  out.evidenceList = rejected.map((entry) => String(entry?.rejection?.reason ?? entry?.ac ?? ''))
  if (stage === 'S4' && out.evidenceList.length > 0 && out.evidenceList.length === entries.length) {
    out.evidence = '这份测试报告里这些验收证据自己没有站住：'
      + out.evidenceList.join('；') + '；请补齐后重新提交测试报告。'
    // 交件期打的标记（annotateEvidenceRejections）本来就是结构化的，
    // 这里只把 message 补上就够界面与 Agent 各取所需，不必重新解析那句话。
    out.details.push(...rejected.map((entry) => {
      const rejection = entry?.rejection ?? {}
      return {
        code: String(rejection.code ?? 'evidence-incomplete'),
        ac: rejection.ac ?? entry?.ac ?? null,
        file: rejection.file ?? null,
        line: rejection.line ?? null,
        anchor: rejection.anchor ?? null,
        message: String(rejection.reason ?? entry?.ac ?? ''),
      }
    }))
  }
  // S3 到此为止：上面几条（未核实 / 自相矛盾 / 未覆盖声明）是评审专有，
  // S4 的 report 是 flow.test，没有 angles，取空集就没什么可判。
  if (stage !== 'S3') return out
  // 未核实不等于已评审：位置与描述对不上的发现，格式齐全也只是「看起来像证据」。
  // 整条角度的发现全部未核实，说明这个角度没有一条站得住——放过去就是把
  // 「评审通过」变成一句没有内容的话，而这正是评审要挡的事。
  const angles = report?.angles ?? []
  out.emptyAngles = reviewAngleIssue(resolveAngles(flow, getService()?.workspaceOf(flow.cwd)), angles)
  if (out.emptyAngles) out.details.push({ code: 'empty-angles', message: out.emptyAngles })
  const hasFindings = (angle) => Array.isArray(angle?.findings) && angle.findings.length > 0
  // FG-E02：真空判定修正。以前条件里「或 rejectedFindings 非空」让 every 在 findings
  // 为空时真空为真——纯缺字段的角度也被叫「未核实（位置与描述对不上）」，退回文案
  // 说错病因，Agent 照着去补证据，实际该补的是字段。缺字段的单独分类成 rejectedOnly。
  const unverifiedAngles = angles.filter((angle) =>
    hasFindings(angle) && angle.findings.every((finding) => finding?.unverified === true))
  const missingAngles = angles.filter((angle) =>
    !hasFindings(angle) && Array.isArray(angle?.rejectedFindings) && angle.rejectedFindings.length > 0)
  out.unverifiedAngleIds = unverifiedAngles.map((angle) => String(angle?.id ?? ''))
  if (unverifiedAngles.length) {
    // 只说「位置与描述对不上」等于让 Agent 去猜是哪条、错在哪：它下一步往往是把发现
    // 整条删掉再交一份零发现（N14）。这里带出第一条的 unverifiedReason。
    out.unverified = '这些评审角度的发现全部未核实：'
      + unverifiedAngles.map((angle) => {
        const first = (angle?.findings ?? []).find((finding) => finding?.unverified === true)
        const reason = clampText(String(first?.unverifiedReason ?? ''), 120)
        return String(angle?.name ?? angle?.id ?? '') + (reason ? '（' + reason + '）' : '')
      }).join('、')
      + '；请让评审补上能对上的证据后重新提交。'
    // FG-E02：逐条列到 finding——角度名 + 提交顺序里的第几条 + 原因。排序按 severity
    // 打乱过顺序，序号必须用 findings.js 记录的 submittedIndex（提交顺序），
    // 否则回执说「第 1 条」而提交者数出来是第 2 条，照着改就改错条目。
    for (const angle of unverifiedAngles) {
      const angleName = String(angle?.name ?? angle?.id ?? '')
      for (const finding of angle.findings) {
        if (finding?.unverified !== true) continue
        out.details.push({
          code: 'unverified',
          angle: angleName,
          index: Number.isSafeInteger(finding.submittedIndex) ? finding.submittedIndex + 1 : null,
          severity: finding.severity ?? null,
          message: angleName + ' 第 ' + (Number.isSafeInteger(finding.submittedIndex) ? finding.submittedIndex + 1 : '?')
            + ' 条发现证据对不上：' + clampText(String(finding.unverifiedReason ?? ''), 200),
        })
      }
    }
  }
  // FG-E02：纯缺字段角度的回执。汇总串保留「缺少证据字段被丢弃」的口径（签收侧
  // 拦截文案的既有用例锚在这句话上），details 逐条列到「角度 × 第几条 × 缺哪些字段」。
  if (missingAngles.length) {
    out.rejectedAngleIds = missingAngles.map(({ id }) => id)
    out.rejectedOnly = '这些评审角度的发现因缺少证据字段被丢弃：'
      + missingAngles.map((angle) => {
        const name = String(angle?.name ?? angle?.id ?? '')
        return (angle.rejectedFindings ?? []).map((item) => findingFieldLine(name, item, '缺 ')).join('；')
      }).join('；')
      + '；请补齐字段后重新提交评审。'
    for (const angle of missingAngles) {
      const angleName = String(angle?.name ?? angle?.id ?? '')
      for (const item of angle.rejectedFindings ?? []) {
        out.details.push({
          code: 'missing-fields',
          angle: angleName,
          index: Number.isSafeInteger(item?.index) ? item.index + 1 : null,
          severity: item?.severity ?? null,
          message: angleName + ' 第 ' + (Number.isSafeInteger(item?.index) ? item.index + 1 : '?')
            + ' 条（' + (item?.severity ?? 'INVALID') + '）'
            + (/^缺少字段/u.test(missingFieldText(item)) ? '发现' + missingFieldText(item) : ' ' + missingFieldText(item))
            + '；补齐后重新提交。',
        })
      }
    }
  }
  // 证据与严重度自相矛盾：CRITICAL/MAJOR 一条都核实不了，却因为「这个角度里还有
  // 已核实的 MINOR」而没被判成整体未核实，于是漏过上面那道检查。blocking 只数
  // 已核实的严重发现（findings.js 里 unverified 的不计入），结果是门禁照开、
  // 点「通过」一路放行，几条最该挡的发现被静默丢掉——比挡住更糟。
  // 补证据或降级是提交方当场能做的，所以这属于产物缺陷，不是签收时的取舍（N11）。
  const contradicting = (report?.angles ?? []).filter((angle) => {
    const findings = Array.isArray(angle?.findings) ? angle.findings : []
    const serious = findings.filter((finding) => finding?.severity !== 'MINOR')
    if (!serious.length) return false
    if (!serious.every((finding) => finding?.unverified === true)) return false
    // 整条角度都未核实时由上面那条负责报，不在这里重复。
    return !findings.every((finding) => finding?.unverified === true)
  })
  if (contradicting.length) {
    out.evidence = '这些角度写了 CRITICAL/MAJOR 级发现，但证据一条都对不上（文件、行号或描述与代码不符）：'
      + contradicting.map((angle) => String(angle?.name ?? angle?.id ?? '')).join('、')
      + '；请补齐能对上的证据，或把这些发现降为 MINOR 后重新提交。'
    out.details.push({ code: 'evidence', message: out.evidence })
  }
  // 被丢弃的严重发现是另一种漏网：它因为缺字段没进 blocking，但缺的恰恰是
  // 「严重」这一档最该有的证据。当成没看见，等于用格式错误换一次放行。
  const dropped = (report?.angles ?? []).flatMap((angle) => (Array.isArray(angle?.rejectedFindings) ? angle.rejectedFindings : [])
    .filter((item) => item?.severity !== 'MINOR')
    .map((item) => ({ angle, item })))
    // FG-E02：整角度缺字段已由 rejectedOnly 负责报，这里按角度对象引用排除，
    // 不再在 dropped 里重复念一遍（id 可能重复或为空，引用比较才唯一）。
    .filter(({ angle }) => !missingAngles.includes(angle))
  if (dropped.length) {
    out.droppedAngleIds = dropped.map(({ angle }) => angle.id)
    out.dropped = '这些角度有 CRITICAL/MAJOR 级发现因缺少证据字段被丢弃：'
      + dropped.map(({ angle, item }) => findingFieldLine(String(angle?.name ?? angle?.id ?? ''), item, '缺 ')).join('；')
      + '；请补上证据后重新提交评审。'
    out.details.push({ code: 'dropped', message: out.dropped })
  }
  // 只认显式声明的未覆盖：这条文案要能指回是哪个角度、为什么，否则 Agent 看到
  // 「证据字段不完整」只会去猜，猜不到的下一步就是把发现全删了交一份零发现的报告（N14）。
  const uncoveredAngles = (report?.angles ?? []).filter((angle) => angle.coverage === 'uncovered' || angle.executionError)
  if (uncoveredAngles.length) {
    out.coverageAngleIds = uncoveredAngles.map(({ id }) => id)
    out.coverage = '这些评审角度声明了未覆盖，不能通过评审：'
      + uncoveredAngles.map((angle) => String(angle?.name ?? angle?.id ?? '未命名角度')
        + '（' + clampText(String(angle?.executionError || '没有写明原因'), 120) + '）').join('；')
      + '；请把没读到的目标文件读完、按实际结论重新评审后再提交。'
    out.details.push({ code: 'coverage', message: out.coverage })
  }
  // 上面几条（未核实 / 自相矛盾 / 未覆盖声明）都是 S3 评审专有：S4 的 report 是 flow.test，
  // 没有 angles，三个检查都取空集，走完直接返回。测试方向的缺口由 artifactDefects 的
  // S4 分支另外判。
  return out
}

/**
 * 同上的「交件侧视图」：一串人话原因，空数组表示这份产物自己站得住。
 * gateValidation 要分条判（报错优先级不同），所以两者共用 artifactSignals。
 * 这是 G47 的落点：交件侧与签收侧判「能不能签收」只能有这一份判据，
 * 两边各写一套就会分叉成「交件说成功、点按钮才拒绝」。
 */
export function artifactDefects(flow, stage = flow.stage) {
  // S4 的证据缺口是逐条列的（evidenceList）；其余信号各自一句。details 按同一顺序
  // 组装，所以这里只取 message——顺序一旦分叉，界面就会把原因挂到错的那一条上。
  return artifactDefectDetails(flow, stage).map((detail) => detail.message)
}

/** R16：同 artifactDefects 的结构化形态（code + ac/file/line/anchor），供界面逐条展开。 */
export function artifactDefectDetails(flow, stage = flow.stage) {
  return artifactSignals(flow, stage).details
}

export { testReportId }

/** 结项预览与签收共用同一裁决：环境受限独立确认，也保留为缺口。 */
export function closureDecisionOf(flow, ledger = acceptanceOf(flow)) {
  const pointCounts = countPointResults((flow.test?.directions ?? []).flatMap((direction) => direction.points ?? []))
  const unsignedManual = (ledger.items ?? []).filter((item) => item.status === 'pass' && item.method === 'manual' && item.signed !== true).map((item) => item.id)
  const excluded = ledger.counts.excluded ?? 0
  const unpassedPoints = pointCounts.fail + pointCounts.uncovered
  const gaps = ledger.counts.total - ledger.counts.pass
  const requiresUncovered = gaps > excluded || unpassedPoints > 0
  const requiresExcluded = excluded > 0 || pointCounts.excluded > 0
  return {
    testId: testReportId(flow.test),
    kind: requiresUncovered || requiresExcluded || unsignedManual.length ? 'accepted_with_gaps' : 'passed',
    requiresUncovered, requiresExcluded, gaps, excluded, pointCounts, unpassedPoints, unsignedManual,
    pointAudit: flow.test?.pointAudit,
  }
}

/**
 * 一条缺口写进结项账本时的说明。
 *
 * 默认取系统判定：账本里那条 reason 是唯一指向实际执行事实的陈述（缺哪个文件、
 * 哪条命令没跑通、哪个回执没采到）。让用户把这句话重抄一遍不是校验，是填空。
 * 改写才要求实质：低于 GAP_DETAIL_MIN 个字素的改写一律退回——「退了很多次了」
 * 既没说明缺什么，也没指向任何可核对的事实，写进账本就等于把这份唯一的事后
 * 复盘凭据变成废纸。留空则采用系统判定，用户不必生产信息，只需核对它是否属实。
 */
const GAP_DETAIL_MIN = 12

// G59：理由要么指向系统判定（可核对），要么说清缺的是什么（可复核），不能是一句搪塞。
export function gapDetailOf(id, supplied, systemReason) {
  const system = typeof systemReason === 'string' ? systemReason.trim() : ''
  const given = typeof supplied === 'string' ? supplied.trim() : ''
  if (!given) {
    if (!system) throw new Error(id + ' 缺少未覆盖原因：系统没有给出判定依据，请写明这条为什么没有覆盖。')
    return clampText(system, 400)
  }
  if (given === system) return clampText(given, 400)
  const length = graphemeLength(given)
  if (length < GAP_DETAIL_MIN) {
    throw new Error(id + ' 的未覆盖原因只有 ' + length + ' 个字（「' + clampText(given, 40) + '」），说不清为什么没有覆盖。'
      + '请写明缺的是什么（环境 / 数据 / 时间 / 已知限制），或者留空采用系统判定：「' + clampText(system || '（本次没有系统判定）', 120) + '」。')
  }
  return clampText(given, 400)
}

// ---------------------------------------------------------------------------
// 结项凭据
// ---------------------------------------------------------------------------

/**
 * 缺口结项凭据：把「服务端这一次渲染出来的缺口清单」与「签署那一刻的门禁」
 * 绑成一个自造不出来的令牌。
 *
 * 没有它，任何能往 /action 发一条 POST 的进程都能替用户写下「已明确接受缺口」；
 * 有了它，签署至少要持有服务端渲染的那份视图，而视图只在门禁真正开着、
 * 缺口清单是当前这一份的时候才带得出令牌。令牌不落盘、不带服务端状态：
 * 有效期、门禁号、报告号、缺口集合全在签名里，服务端只需要一把进程内密钥。
 * 缺口一变（多一条、少一条、报告换了），旧令牌立刻失效——这正是要的效果。
 */
const GAP_TICKET_TTL_MS = 15 * 60 * 1000

export function signGapTicket(key, { gateId, testId, gaps, manual }) {
  if (!key || !testId || !Array.isArray(gaps) || !gaps.length) return null
  const payload = { v: 1, gateId: gateId ?? null, testId, gaps: [...gaps].sort(), ...(manual ? { manual } : {}), exp: Date.now() + GAP_TICKET_TTL_MS }
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  return body + '.' + createHmac('sha256', key).update(body).digest('base64url')
}

export function readGapTicket(key, token) {
  if (!key || typeof token !== 'string' || !token) return null
  const cut = token.lastIndexOf('.')
  if (cut <= 0) return null
  const body = token.slice(0, cut)
  const expected = createHmac('sha256', key).update(body).digest('base64url')
  // 定长比较：签名逐字节短路会让人从耗时差里试探出正确前缀。
  const given = Buffer.from(token.slice(cut + 1), 'utf8')
  const want = Buffer.from(expected, 'utf8')
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null
  let payload
  try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) } catch { return null }
  if (!payload || payload.v !== 1) return null
  if (!Number.isSafeInteger(payload.exp) || payload.exp < Date.now()) return null
  return payload
}

/**
 * R15：凭据核对要说得出「缺」还是「对不上」。
 *
 * 以前这两种情况被压成同一句话——「流程状态已变化，请刷新工作台后重试」。
 * 状态其实一点没变，缺的是调用方没有递上来的那一项；刷新一百次也不会让一个
 * 没带凭据的请求变得带凭据。字段名从 target 算，不手写清单：以后给凭据加一项，
 * 报错自动跟着点名，不会出现「文案漏了新字段」。
 */
export function credentialDiff(expected, target) {
  const fields = Object.keys(target ?? {})
  if (!expected || typeof expected !== 'object') return { kind: 'missing', fields, changed: [] }
  const missing = fields.filter((key) => expected[key] === undefined)
  if (missing.length) return { kind: 'missing', fields: missing, changed: [] }
  const changed = fields.filter((key) => expected[key] !== target[key])
  return changed.length ? { kind: 'mismatch', fields: [], changed } : { kind: null, fields: [], changed: [] }
}

/** 空串表示凭据对得上；否则是一句能照着做的话。 */
export function credentialProblem(expected, target, label = 'expected') {
  const diff = credentialDiff(expected, target)
  if (!diff.kind) return ''
  if (diff.kind === 'missing') {
    return label + ' 这次没有带：需要在请求里给出 ' + diff.fields.join('、')
      + '（从当前工作台视图里原样取那一份，不要自己拼）。'
  }
  return label + ' 与当前流程对不上：' + diff.changed.join('、')
    + ' 这一项变了，说明这份确认是在状态改变之前拿到的；请重新读取工作台视图后再确认。'
}

/** 凭据必须对得上这一刻的门禁号、报告号与缺口清单，缺一项都不算数。 */
export function gapTicketMatches(payload, { gateId, testId, gaps }) {
  return !payload?.manual && gapTicketProblem(payload, { gateId, testId, gaps }) === ''
}

/**
 * N15：缺口凭据的三种失效要说得出是哪一种。
 *
 * 这三种以前共用一句「请刷新工作台后重新点」——门禁换了一轮、报告更新了、
 * 缺口清单多了一条，对调用方来说是完全不同的事：第一种重开当前门禁，第二种
 * 要重新读报告，第三种要看清楚多出来的缺口是什么。压成一句等于让它挨个试。
 */
export function gapTicketProblem(payload, { gateId, testId, gaps }) {
  if (!payload) return '这次确认没有带缺口凭据（gapTicket），或者它已经过期：请用工作台当前签发的那一份重新确认。'
  const signedGate = payload.gateId ?? null
  const wantedGate = gateId ?? null
  if (signedGate !== wantedGate) {
    return signedGate == null
      ? '缺口凭据没有绑定门禁号（gateId）：当前要收尾的门禁是 ' + (wantedGate ?? '（无）') + '，请用工作台当前签发的凭据重新确认。'
      : '缺口凭据绑定的门禁号（gateId）是 ' + signedGate + '，当前门禁是 ' + (wantedGate ?? '（无）')
        + '：门禁已经换过一轮，请针对当前门禁重新确认。'
  }
  if (payload.testId !== testId) {
    return payload.testId == null
      ? '缺口凭据没有绑定测试报告号（testId）：请用工作台当前签发的凭据重新确认。'
      : '缺口凭据绑定的测试报告（testId ' + payload.testId + '）不是当前这份（' + (testId ?? '（无）')
        + '）：报告更新之后旧凭据就失效了，请针对当前报告重新确认。'
  }
  const signed = Array.isArray(payload.gaps) ? payload.gaps : []
  const current = [...(gaps ?? [])].sort()
  if (signed.length !== current.length || !signed.every((id, index) => id === current[index])) {
    return '缺口清单已变化：凭据里是 ' + (signed.length ? signed.join('、') : '（空）')
      + '，现在是 ' + (current.length ? current.join('、') : '（空）') + '：请看清楚变化后针对当前清单重新确认。'
  }
  return ''
}

/** 当前报告与当前轮账本都确认的建议。重复身份只要有一条不可豁免，就从候选中排除。 */
function waivableAdvisoryIds(flow) {
  const report = flow.review
  if (!Number.isSafeInteger(report.round) || report.round !== flow.reviewRound) return []
  const candidates = new Set()
  const ineligible = new Set()
  for (const angle of report.angles ?? []) {
    for (const finding of angle?.findings ?? []) {
      if (!finding) continue
      const id = findingId(finding)
      if (finding.id !== id || finding.blocking !== false || finding.unverified === true) ineligible.add(id)
      else candidates.add(id)
    }
  }
  return [...new Set(visibleEntries(flow.findings, report.round)
    .filter((entry) => entry.blocking === false && candidates.has(entry.id) && !ineligible.has(entry.id))
    .map((entry) => entry.id))].sort()
}

function unverifiedDefectMessage(defects) {
  const locations = [...defects.values()].slice(0, 5).map(({ file, line, summary }) =>
    String(file) + ':' + line + ' · ' + clampText(summary, 100))
  const remaining = defects.size - locations.length
  return '有 ' + defects.size + ' 条未核实的轻微缺陷：' + locations.join('；')
    + (remaining ? '；另有 ' + remaining + ' 条' : '')
    + '。请补证据后重新提交，或由用户在工作台选择「带风险进入测试」或「退回开发修复」。'
}

function advisoryAcceptanceError(flow, signals) {
  if (flow?.stage !== 'S3' || flow.finished) return '接受非阻塞建议仅适用于当前 S3 评审。'
  const report = flow.review
  if (typeof report?.id !== 'string' || !report.id) return '还没有可确认的评审报告。'
  const defect = signals.snapshot || signals.emptyAngles || signals.evidence || signals.dropped || signals.unverified || signals.coverage
  if (defect) return defect
  if (report.blocking !== 0 || findingCounts(report.angles).blocking > 0) return '评审仍有阻塞发现或阻塞计数不完整，不能接受建议后继续。'
  const pending = unverifiedMinorDefectsOf(report)
  return pending.size ? unverifiedDefectMessage(pending) : ''
}

/** 使用与签收相同的约束投影当前报告实际可豁免的 ID。 */
export function advisoryAcceptanceOf(flow) {
  const reviewId = flow?.stage === 'S3' && typeof flow.review?.id === 'string' ? flow.review.id : null
  const signals = reviewId && !flow.finished ? artifactSignals(flow, 'S3') : {}
  const reason = advisoryAcceptanceError(flow, signals)
  if (reason) return { allowed: false, reason, reviewId, advisoryIds: [] }
  const advisoryIds = waivableAdvisoryIds(flow)
  return {
    allowed: advisoryIds.length > 0,
    reason: advisoryIds.length ? '' : '当前报告没有可豁免的非阻塞建议。',
    reviewId,
    advisoryIds,
  }
}

export function gateValidation(flow, decision, options = {}) {
  if (decision === 'accept-risk' && flow.stage !== 'S3') throw new Error('带风险继续仅适用于 S3 阻塞评审。')
  if (decision === 'accept-advisories' && flow.stage !== 'S3') throw new Error('接受非阻塞建议仅适用于当前 S3 评审。')
  // 白名单外的决定不再按「无需校验」放行（FD-06）：以前这里 return null，
  // passGate 拿到 null 会走 else 分支把阶段写成 passed——一个拼错的按钮值
  // 等于万能钥匙。阶段不对时的 return null 仍合法（S1 没有产物可校验），
  // 改的只是「值不认识」和「阶段不对」被混成同一个返回值这件事。
  // back 是退回单，不走这里的产物校验（decideGate 在退回分支里另有 trigger /
  // reason 校验）——放它过，和「阶段不对」一样按无需校验处理。
  if (decision === 'back') return null
  if (!GATE_DECISIONS.includes(decision)) {
    throw new Error('未知的门禁决定：' + String(decision) + '。只接受 ' + GATE_DECISIONS.join(' / ') + '。')
  }
  if (flow.stage === 'S2') {
    const defect = pendingFileBlocker(flow)?.text || devSummaryDefect(flow) || reviewDefectGateError(flow, options)
    if (defect) throw new Error(defect)
    return null
  }
  if (!['S3', 'S4'].includes(flow.stage)) return null
  // 跳过不是免检：S4 的 skip 曾经在这里直接放行，于是「跳过测试门禁」比
  // 「验收通过」还容易过——有缺口时前者一点就走，后者反而被拦。
  // 现在两条路走同一套校验，只是结果记成 skipped、缺口照实留在账本里。
  const snapshot = currentSnapshot(flow)
  const report = flow.stage === 'S3' ? flow.review : flow.test
  // 产物自身的缺陷统一由 artifactSignals 判（交件侧用同一份）：这里保留原有的
  // 报错优先级——快照 → 阻塞 → 带风险确认 → 未核实 → 被丢弃的严重发现 → 覆盖不全。
  const signals = artifactSignals(flow, flow.stage, snapshot)
  const pendingDefects = flow.stage === 'S3' ? unverifiedMinorDefectsOf(report) : null
  let advisoryIds = []
  if (decision === 'accept-advisories') {
    const reason = advisoryAcceptanceError(flow, signals)
    if (reason) throw new Error(reason)
    if (options.reviewId !== report.id) throw new Error('评审报告已更新，请针对当前报告重新确认。')
    const eligible = new Set(waivableAdvisoryIds(flow))
    if (!Array.isArray(options.advisoryIds) || !options.advisoryIds.length || options.advisoryIds.length > eligible.size) {
      throw new Error('请明确确认当前报告中可豁免的非阻塞建议。')
    }
    const selected = new Set(options.advisoryIds)
    if (selected.size !== options.advisoryIds.length || [...selected].some((id) => !eligible.has(id))) {
      throw new Error('建议清单包含重复、已失效或不可豁免的 ID，请刷新报告后重新确认。')
    }
    advisoryIds = [...selected].sort()
  }
  const skipWithoutReport = decision === 'skip' && canSkipReviewWithoutReport(flow)
  if (skipWithoutReport && !snapshot.complete) throw new Error('当前代码快照不完整，无法记录跳过评审时的代码版本。')
  if (signals.snapshot && !skipWithoutReport) throw new Error(signals.snapshot)
  if (signals.emptyAngles && decision !== 'skip') throw new Error(signals.emptyAngles)
  // 证据对不上的严重发现排在阻塞之前：它给的是「补证据或降级」这种当场能做的
  // 动作，而「退回修复」要重走一整轮。先报可执行的那条（N11）。
  // 证据缺口不在签收侧成硬拦。S3 的 acceptance[] 是预交材料，S4 的证据缺口由结项
  // 裁决（closureDecisionOf）要求显式确认：签收在这里再拦一次，用户就会撞上一句
  // 「报告有证据没站住」却没有任何按钮可点——缺口该在结项时由人确认，不是不让签。
  if (flow.stage === 'S3' && report?.blocking > 0 && (decision === 'pass' || decision === 'skip')) {
    throw new Error('当前评审仍有阻塞发现，不能通过或跳过评审；请退回修复，或选择显式带风险继续。')
  }
  if (decision === 'accept-risk') {
    if (!Number.isSafeInteger(report?.blocking) || report.blocking < 0) throw new Error('评审报告缺少阻塞计数，请重新提交。')
    if (typeof options.reviewId !== 'string' || !options.reviewId || options.reviewId !== report.id) throw new Error('评审报告已更新，请针对当前报告重新确认。')
    if (report.blocking === 0 && !signals.unverified && !signals.dropped && !signals.coverage && !signals.rejectedOnly && !pendingDefects.size) {
      throw new Error('当前报告没有可越过的评审阻塞风险。')
    }
  }
  // 跳过评审仍允许，但被跳过的未核实角度要留名：跳过是用户的权利，
  // 事后要能看出「这个角度是没核过就被跳过的」，而不是只剩一句「用户跳过了」。
  // N12：这里只挡「通过」——只有它在声明「这份产物站得住」。
  // 跳过与带风险继续都是用户的显式覆盖：前者是「我不看」，后者是「我看了、我认」。
  // 以前两条一起被挡，于是「不想看」放行、「认了」被拦，语义正好倒过来。
  // 两类决定均记录当时的例外事实，供结项回执和历史审计使用。
  if (flow.stage === 'S3' && decision === 'pass') {
    // FG-E02：纯缺字段角度同样不能被「通过」放过——字段都缺了，发现根本没进 blocking。
    if (signals.rejectedOnly) throw new Error(signals.rejectedOnly)
    if (signals.dropped) throw new Error(signals.dropped)
    if (signals.unverified) throw new Error(signals.unverified)
    if (signals.coverage) throw new Error(signals.coverage)
  }
  if (flow.stage === 'S3' && (decision === 'pass' || decision === 'skip') && pendingDefects.size) {
    throw new Error(unverifiedDefectMessage(pendingDefects))
  }
  const reviewBaseline = flow.review?.snapshot
    ?? (flow.stages.S3.status === 'skipped_by_user' ? flow.snapshot : null)
  if (flow.stage === 'S4' && SETTLED_STATUSES.includes(flow.stages.S3.status) && !sameCode(reviewBaseline, snapshot)) {
    throw new Error('评审后代码已变化，请退回开发并重新评审，不能用旧评审通过新代码。')
  }
  // G85：只接受工作台签收入口构造的签认，提交事务中再核对内容快照。
  const signoff = flow.stage === 'S4' && decision === 'pass' ? options.manualSignoff : null
  if (signoff && (signoff.snapshotId !== snapshot.id || signoff.reportId !== testReportId(report))) {
    throw new Error('人工核验的报告或代码快照已更新，请重新确认。')
  }
  const signedFlow = signoff ? { ...flow, manualSignoff: signoff } : flow
  const ledger = acceptanceOf(signedFlow, snapshot)
  if (signoff && signoff.acs.some((id) => !ledger.items.some((item) => item.id === id && item.signed === true))) {
    throw new Error('人工核验的当前证据已变化，请重新确认。')
  }
  const closure = closureDecisionOf(signedFlow, ledger)
  if (flow.stage === 'S4' && decision === 'pass' && closure.unsignedManual.length && options.acceptUnsignedManual !== true) {
    throw new Error('有 ' + closure.unsignedManual.length + ' 条人工核验等你确认，请在工作台打开「结束流程」并逐条核对。')
  }
  const { pointCounts, pointAudit, excluded, requiresUncovered, requiresExcluded, testId } = closure
  if (flow.stage === 'S4' && (!validPointAudit(pointAudit, pointCounts)
    || pointAudit.planned !== resolveDirections(flow, getService()?.workspaceOf(flow.cwd))
      .reduce((sum, direction) => sum + direction.pointPlan.length, 0))) {
    throw new Error('测试要点账本与当前计划不一致，请重新提交测试报告。')
  }
  // R15：缺 testId 与「报告换了」是两件事。前者是调用方没递凭据，后者是递了旧凭据；
  // 以前合成一句，于是漏带字段的人会去刷新一份本来就没变的报告。
  if (flow.stage === 'S4' && (options.testId != null || options.acceptUncovered === true || options.acceptExcluded === true)
    && (!testId || options.testId !== testId)) {
    throw new Error(options.testId == null
      ? '这次确认没有带测试报告 ID（testId）：接受缺口必须绑定当前这份报告，请从工作台视图里原样带上它再确认。'
      : '测试报告已更新：你确认时那份报告的 ID 是 ' + options.testId + '，当前报告是 ' + (testId ?? '（无）')
        + '，旧确认不能签在新报告上——请针对当前报告重新确认。')
  }
  if (flow.stage === 'S4' && requiresUncovered) {
    if (options.acceptUncovered !== true) {
      throw new Error('仍有 ' + gapSentence(ledger.counts, pointCounts) + '；请选择退回修复，或明确接受未通过/未覆盖项（acceptUncovered: true）。')
    }
  }
  if (flow.stage === 'S4' && requiresExcluded && options.acceptExcluded !== true) {
    const ids = (ledger.items ?? []).filter((item) => item.status === 'excluded').map((item) => item.id + '（' + (item.excludeReason || '未写明原因') + '）')
    throw new Error('另有 ' + excluded + ' 条验收标准及 ' + pointCounts.excluded + ' 个测试要点标为环境受限、没有验证过' + (ids.length ? '：' + ids.join('、') : '')
      + '。环境受限不是通过；接受它需要单独确认（acceptExcluded: true），否则请退回修复到能验证的环境。')
  }
  // 每条缺口都带着两个字段进账本：系统判定（唯一指向执行事实的那句话）与签署说明。
  // 以前只收一句话、只判非空，于是「退了很多次了」也能成为结项理由——
  // 缺口账本是这条流程唯一的事后复盘凭据，理由随便填等于账本失效（E2E-05）。
  const uncoveredReasons = []
  if (flow.stage === 'S4' && requiresUncovered) {
    const reasons = options.uncoveredReasons
    for (const { id, status, reason: systemReason } of evidenceStateOf(flow, ledger)) {
      if (status !== 'missing') continue
      const supplied = reasons && Object.hasOwn(reasons, id) ? reasons[id] : undefined
      uncoveredReasons.push({ id, detail: gapDetailOf(id, supplied, systemReason), systemReason: clampText(systemReason ?? '', 400) })
    }
  }
  const reviewOverrides = flow.stage === 'S3' && (decision === 'skip' || decision === 'accept-risk')
    ? {
        by: decision === 'skip' ? 'skip' : 'risk',
        reviewId: report?.id ?? null,
        version: report?.snapshot?.id ?? null,
        blocking: report?.blocking ?? 0,
        unverifiedAngles: reviewOverrideIds('unverifiedAngles', signals.unverifiedAngleIds),
        unverifiedDefectIds: reviewOverrideIds('unverifiedDefectIds', [...pendingDefects.keys()]),
        dropped: Boolean(signals.dropped),
        coverage: Boolean(signals.coverage),
        rejectedOnly: Boolean(signals.rejectedOnly),
        droppedAngles: reviewOverrideIds('droppedAngles', signals.droppedAngleIds),
        coverageAngles: reviewOverrideIds('coverageAngles', signals.coverageAngleIds),
        rejectedAngles: reviewOverrideIds('rejectedAngles', signals.rejectedAngleIds),
        blockingFindingIds: reviewOverrideIds('blockingFindingIds', (report?.angles ?? []).flatMap((angle) =>
          (angle.findings ?? []).filter((finding) => finding.blocking === true).map((finding) => finding.id ?? findingId(finding)))),
      }
    : null
  return { snapshot, ledger, ...closure, advisoryIds, uncoveredReasons, reviewOverrides }
}

/**
 * 测试要点与验收标准是两套独立账本。
 * 一个方向可以 0 个失败要点，而它的验收标准一条都没通过——
 * 把两者合成一个数字，就会得出「失败 0 项」这种听起来没事的结论。
 */
/**
 * 自动门禁的阻塞项：返回空数组表示这一关没有需要人判断的东西，可以直接放行。
 * 判定只认清单与报告，不碰任何权限位——自动通过是少点几下，不是多给权限。
 */
export function gateBlockers(flow, stage) {
  return gateBlockerPlan(flow, stage).items
}

/**
 * 与阻塞项同序的「下一个动作」：每一条告诉 Agent 该调哪个工具、传什么参数。
 *
 * 阻塞项回答「为什么没放行」，这里回答「接下来做什么」——两件事以前压在同一段
 * 自由文本里，Agent 只能猜，猜错的方向通常是整份产物删掉重交（N14）。只给建议，
 * 不改拦截：动作本身不会被执行，放不放行仍由 blockers 判定。
 */
export function gateBlockerPlan(flow, stage) {
  const plan = stageGateBlockerPlan(flow, stage)
  const files = stage === 'S2' ? pendingFileBlocker(flow) : null
  if (files) {
    plan.items.unshift(files.text)
    plan.steps.unshift(files.step)
  }
  return plan
}

/** 档位无关的 S2 文件待补判据。 */
export function pendingFileBlocker(flow) {
  if (flow.stage !== 'S2' || !flow.scope?.frozen) return null
  const pending = uncoveredScopeFiles(flow.scopeCycle?.pendingFiles, flow.scope.data)
  if (!pending.length) return null
  return {
    text: '还有 ' + pending.length + ' 个文件待决定是否补录：' + pending.map((entry) => entry.path).join('、') + '。',
    step: '用 flowgate_files 申请补录或明确不补。已登记的申请由用户在工作台批准；期间可继续已有授权内的工作。处理完后重新调用 flowgate_gate。',
  }
}


/**
 * 判据完整性：这一关的自动判定，靠的那份事实到底采到了没有。
 *
 * 与其余阻塞项不同，这里问的不是「产物有没有毛病」，而是「系统有没有真的看过」。
 * 采集失败、仓库读不出工程配置、评审没留下读取痕迹——这三种情况今天都让对应那一层
 * 检查静默跳过，于是自动放行照旧发生：派出去的检查员没到岗，报告却写着「一切正常」。
 * 自动通过是替用户认下一个范围，认之前至少要确认自己看过了。
 *
 * 只在自动模式下生效（gateBlockers 只服务 autoDecide）：手动模式下用户自己就是那个
 * 看的人，这里再拦一次等于替他做决定。
 */
function judgmentGapPlan(flow, stage) {
  const gaps = []
  const gap = (message, step) => gaps.push({ message, step })
  const rows = (value) => (Array.isArray(value) ? value : [])
  const brief = (list, limit = 6) => {
    const head = list.slice(0, limit).join('、')
    return list.length > limit ? head + ' 等 ' + list.length + ' 个' : head
  }
  if (stage === 'S1') {
    const draft = flow.scopeCycle?.draft
    const commands = rows(draft?.commands).map((entry) => String(entry ?? '').trim()).filter(Boolean)
    // 没有声明命令就没有「跑不跑得起来」可判：这一层本来就不存在，不是没查到。
    if (!commands.length) return gaps
    const project = projectProfile(flow.cwd)
    const knowsRepo = project?.hasPackageJson === true
      || rows(project?.ecosystems).length > 0
      || project?.hasMakefile === true
      || project?.hasTsConfig === true
      || rows(project?.testRunners).length > 0
    if (knowsRepo) return gaps
    gap('命令清单有 ' + commands.length + ' 条，但这个仓库里既没有 package.json，也没有系统认得的工程配置（tsconfig、Makefile、测试框架、语言生态）：这些命令跑不跑得起来，这一层整个没判。自动通过等于替你认下它们。',
      '在 scope 的 command_sources 里为这些命令标出来源文件；没有可标来源就删掉跑不起来的命令，然后重新 flowgate_doc。')
    return gaps
  }
  if (stage === 'S2') {
    const error = typeof flow.devChanges?.error === 'string' ? flow.devChanges.error.trim() : ''
    if (error) {
      gap('这一轮的变更采集没有完整跑完：' + clampText(error, 300)
        + '自动通过等于替你认下一份可能不完整的改动清单——先在流程根目录里确认 git 可用，或切到每步确认、自己看过再放行。',
      '先在流程根目录确认 git 可用后重新交件（flowgate_gate）；确认不了就切「每步确认」自己看过改动。')
    }
    // 采集正常才敢下「一个都没动」这种结论：git 没跑完时 files 为空是采集失败，不是没改。
    if (!error) {
      const reconcile = reconcileScopeFiles(flow, flow.devChanges)
      if (reconcile && reconcile.scopeFiles) {
        if (!reconcile.changed) {
          gap('这一轮一个文件都没动，却交了开发摘要（冻结清单点了 ' + reconcile.scopeFiles
            + ' 个文件）。自动通过等于替你认下一个没有发生的改动——要么真的把改动做完再交，要么在开发摘要里说清这一轮为什么不需要动文件。',
          '把改动做完后重新交件；这一轮确实不需要动文件，就在 flowgate_gate 的 summary 里说明原因。')
        } else if (reconcile.unlisted.length && reconcile.unlisted.length === reconcile.changed) {
          gap('这一轮动的 ' + reconcile.changed + ' 个文件全部在冻结清单之外：' + brief(reconcile.unlisted, 6)
            + '。授权范围一份都没用上，改动全在范围外——要么清单写漏了（退回 S1 补），要么这些改动本来就不该在这一轮做。自动通过等于替你认下一份没人授权过的改动。',
          '把清单外的改动撤回或落回冻结清单内的文件后重新交件；确实要扩范围只能回 S1 重写 scope（没有直接补文件的入口）。')
        }
      }
    }
    return gaps
  }
  // 手工评审交件时检查零读取，部分读取随报告保留为覆盖说明。
  if (stage === 'S4') {
    const ledger = acceptanceOf(flow)
    const unobserved = []
    for (const item of rows(ledger.items)) {
      if (item.status !== 'pass') continue
      const method = String(item.method ?? '').toLowerCase()
      // 人工核验与视觉验收没有命令可跑，本来就没有观测可言。
      if (method !== 'unit' && method !== 'integration') continue
      if (item.observed) continue
      unobserved.push(String(item.id))
    }
    if (unobserved.length) {
      gap('这些验收项的通过只有报告里自报的退出码，系统没有采到那次执行的输出：' + unobserved.join('、')
        + '。自动通过等于把一条没人观测过的命令当成验过了——先真的把命令跑一遍（走插件的 shell，输出会被记下来），或切到每步确认、自己看过再放行。',
      '通过插件的 shell 真跑这些命令、让系统采到那次输出，再重新调用 flowgate_test；或切「每步确认」自己看过再放行。')
    }
    return gaps
  }
  return gaps
}

/** 只取判据缺口的文本：完整计划（含下一步）走 judgmentGapPlan。 */
export function judgmentGaps(flow, stage) {
  return judgmentGapPlan(flow, stage).map((entry) => entry.message)
}

/** 单看这一阶段自己的阻塞项与「下一步」。 */
function stageGateBlockerPlan(flow, stage) {
  // 判据完整性先算：它问的是「系统有没有真的看过」，与产物有没有毛病是两件事。
  const gaps = judgmentGapPlan(flow, stage)
  const gapItems = gaps.map((entry) => entry.message)
  const gapSteps = gaps.map((entry) => entry.step)
  if (stage === 'S1') {
    const pending = flow.scopeCycle.draft
    if (!pending) {
      return {
        items: ['还没有提交待冻结的 scope'],
        steps: ['先调用 flowgate_doc 提交对齐确认（含 scope 清单与验收标准），再调用 flowgate_gate 请求这一关。'],
      }
    }
    const readiness = scopeReadiness(
      pending.acceptance_criteria,
      pending.commands,
      pending.files_expected_to_change,
      {
        commandSources: pending.command_sources,
        features: pending.features,
        // 三态判定：自动确认要能把「只写了标题」和「写了理由」分开——只写标题时
        // 自动放行等于系统替用户认下一个没有任何验收证据的范围。
        noAcceptanceDeclaration: noAcceptanceDeclarationOf(pending),
        // 自动确认是在替用户拍板：一条验收标准都没有时必须在这里拦住，不能替它认下空清单。
        enforceAcceptanceDeclaration: true,
        project: projectProfile(flow.cwd),
        supplementedCommands: supplementedCommandList(flow),
      },
    )
    // 缺口和阻塞一样挡住自动通过：S1 的缺口是「这份 scope 有东西会拖到 S4 才炸」，
    // 自动模式下没人看它，就只能现在停下来问。
    const issues = [...readiness.blockers, ...readiness.risks]
    const items = issues.map((entry) => entry.message)
    const steps = issues.map((entry) => entry.code === 'supplemented-command-without-ac'
      ? '用 flowgate_supplement 指认这些证据命令，再调用 flowgate_wait。'
      : '把这条说到的缺口补进 scope 草稿，再重新调用 flowgate_doc 交件；冻结会退回 S1 重新批准。')
    return { items: [...items, ...gapItems], steps: [...steps, ...gapSteps] }
  }
  if (stage === 'S2') {
    const confirmation = reviewDefectGateError(flow, {})
    const defects = artifactDefects(flow, stage)
    return {
      items: [...defects, ...(confirmation ? [confirmation] : []), ...gapItems],
      steps: [
        ...defects.map(() => '按这条把开发摘要补齐（改动说明 / fileIntents），再重新调用 flowgate_gate。'),
        ...(confirmation ? ['先按这条处理评审遗留的缺陷，再重新交件。'] : []),
        ...gapSteps,
      ],
    }
  }
  // S3 / S4 与用户手动点「通过」走同一条校验：口径必须一致，
  // 否则自动通过会放过手动通过根本不允许的东西。
  try {
    const audit = stage === 'S4' ? flow.test?.pointAudit : null
    if (audit && (audit.dropped > 0 || (audit.planned > 0 && audit.accepted === audit.extra))) {
      return {
        items: [pointAuditSentence(audit) + ' 自动通过要求计划要点有实际结果，且所有提交结果均已入账。', ...gapItems],
        steps: ['按测试计划修正报告后重新提交，或重新运行测试子代理。', ...gapSteps],
      }
    }
    gateValidation(flow, 'pass', {})
    return { items: gapItems, steps: gapSteps }
  } catch (error) {
    const pending = stage === 'S3' && unverifiedMinorDefectsOf(flow.review).size > 0
    return {
      items: [error.message, ...gapItems],
      steps: [
        stage === 'S3'
          ? (pending
              ? '补齐证据后重新调用 flowgate_review；用户也可以从当前门禁选择「带风险进入测试」或「退回开发修复」。处理前流程停在 S3。'
              : '按这条改完后重新调用 flowgate_review；改不了就切「每步确认」自己看过再放行。')
          : error.message.includes('条人工核验等你确认')
            ? '请用户在工作台的「结束流程」确认区核对人工验收项。'
            : '按这条改完后重新调用 flowgate_test；改不了就切「每步确认」自己看过再放行。',
        ...gapSteps,
      ],
    }
  }
}

/**
 * R19：自动放行留下的逐条判据。
 *
 * autoPassed 以前只记 { at, round, snapshot }：快照回答的是「按哪份代码放行的」，
 * 不回答「凭什么放行」；四关的 snapshot 还是同一个哈希，事后读起来等于一句
 * 「系统看过」。这里把当时真正核过的东西逐条写下来，用户可以拿去对账本、对报告、
 * 对 scope，而不必信任一句系统自述。
 *
 * 这些检查本来就在 gateBlockers / artifactSignals / 验收账本里——能走到自动放行，
 * 说明它们当时一条都没报错。这里只陈述，不新增采集，也不给每条打一个 ok 标记：
 * 「没有阻塞项」本身就是结论，再补一套 checks[].ok 就是两套判据，迟早分叉。
 */
export function autoPassChecks(flow, stage, snapshot = null) {
  const checks = []
  const line = (value) => (typeof value === 'string' ? value.trim() : '')
  const rows = (value) => (Array.isArray(value) ? value : [])
  if (stage === 'S1') {
    const draft = flow.scopeCycle?.draft
    if (!draft) return checks
    const readiness = scopeReadiness(
      draft.acceptance_criteria,
      draft.commands,
      draft.files_expected_to_change,
      {
        commandSources: draft.command_sources,
        features: draft.features,
        noAcceptanceDeclaration: noAcceptanceDeclarationOf(draft),
        enforceAcceptanceDeclaration: true,
        project: projectProfile(flow.cwd),
        supplementedCommands: supplementedCommandList(flow),
      },
    )
    const items = rows(readiness.items)
    for (const item of items) {
      const method = METHOD_LABEL[item.verification.method] ?? item.verification.method
      const procedure = line(item.verification.procedure)
      checks.push(String(item.id) + ' 的验证方式是 ' + method
        + (procedure ? '，步骤：' + clampText(procedure, 80) : '，没有写验证步骤'))
    }
    const files = rows(draft.files_expected_to_change).map((entry) => line(entry)).filter(Boolean)
    const commands = rows(draft.commands).map((entry) => line(entry)).filter(Boolean)
    checks.push('冻结的文件清单 ' + files.length + ' 条：' + (files.join('、') || '（没有声明文件）'))
    checks.push('命令清单 ' + commands.length + ' 条：' + (commands.join('、') || '（没有声明命令）'))
    if (items.length) {
      const manual = items.filter((item) => item.verification.method === 'manual').length
      checks.push('验收标准 ' + items.length + ' 条，scope 没有缺口'
        + (manual ? '；其中 ' + manual + ' 条声明为人工核验，须由你在 S4 结项时逐条确认' : ''))
    } else {
      // 没有验收项本身合法，但只在写明理由时合法：自动通过要把那句理由一并说出来，
      // 否则「0 条」看起来像根本没检查过。
      checks.push('这次不需要验收项，理由：' + line(noAcceptanceReasonOf(draft)))
    }
    return checks
  }
  if (stage === 'S2') {
    const current = snapshot ?? currentSnapshot(flow)
    // 没有采集到快照就没有判据可陈述：宁可返回空，也不写「0 个文件都读到了内容」。
    if (!current?.id) return checks
    checks.push('开发快照完整：' + rows(current.files).length + ' 个文件都读到了内容，采集没有报错')
    checks.push('开发摘要已提交，记录了 ' + rows(flow.devChanges?.files).length + ' 个改动文件')
    return checks
  }
  if (stage === 'S3') {
    const review = flow.review
    // 评审还没交件时没有可陈述的判据：别用空账本拼出「覆盖 0 个角度」。
    if (!review || !rows(review.angles).length) return checks
    checks.push('评审快照与当前代码一致（' + String(review.snapshot?.id ?? '').slice(0, 12) + '）')
    checks.push('评审报告列出 ' + rows(review.angles).length + ' 个角度，阻塞发现 '
      + (Number.isSafeInteger(review.blocking) ? review.blocking : 0) + ' 条')
    if (Number.isSafeInteger(review.readTrace?.reads)) {
      checks.push('评审期间记录 ' + review.readTrace.reads + ' 次文件读取')
    }
    checks.push('没有未核实、被丢弃的严重发现，也没有角度声明未覆盖')
    checks.push('当前报告没有待核实的轻微缺陷')
    const { open, openDefects } = reviewAdvisoriesOf(flow)
    if (open) checks.push('仍有 ' + open + ' 条非阻塞评审建议未处置，其中具体缺陷 ' + openDefects + ' 条；自动放行不会将它们标为已处理')
    return checks
  }
  if (stage === 'S4') {
    const ledger = acceptanceOf(flow)
    // 账本为空说明还没有交件记录：这一关的判据不存在，不能编。
    if (!rows(ledger.items).length) return checks
    for (const item of rows(ledger.items)) {
      if (item.status !== 'pass') continue
      const spot = rows(item.citations)
        .map((citation) => line(citation?.file) + ':' + String(citation?.line) + ' anchor「' + line(citation?.anchor) + '」')
        .join('、')
      if (item.method === 'manual') {
        checks.push(String(item.id) + ' 的人工核验依据：' + spot)
      } else {
        checks.push(String(item.id) + ' 有 citation：' + spot
          + (Number.isInteger(item.exitCode) ? '，退出码 ' + item.exitCode : ''))
      }
    }
    const points = closureDecisionOf(flow, ledger).pointCounts
    checks.push(pointAuditSentence(flow.test.pointAudit))
    checks.push('测试要点 ' + points.total + ' 项：' + points.pass + ' 通过、' + points.fail + ' 失败、' + points.uncovered + ' 未覆盖、' + points.excluded + ' 环境受限')
    checks.push('验收账本 ' + ledger.counts.total + ' 条：' + ledger.counts.pass + ' 通过、'
      + ledger.counts.fail + ' 失败、' + ledger.counts.uncovered + ' 未覆盖')
    return checks
  }
  return checks
}

// 证据锚点必须是单个标识符：带括号、参数或行号的写法一律不合格，
// 否则「整行代码」也能当锚点蒙混过去。
export const FINDING_IDENTIFIER = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]{0,63}$/u

/** 按 JS 标识符字符切词，避免把标识符片段或数字前缀当成独立锚点。 */
export function findingWords(content) {
  return new Set(content.split(/[^$_\u200c\u200d\p{ID_Continue}]+/u).filter((word) => FINDING_IDENTIFIER.test(word)))
}

/** 读 finding.file 的源码：同一轮里同一个文件只读一次。 */
export function findingSource(flow, file, cache) {
  const key = normalizeTarget(flow.cwd, file)
  if (cache.has(key)) return cache.get(key)
  let source = null
  try {
    const root = realpathSync(resolve(flow.cwd))
    const full = realpathSync(resolve(root, file))
    // 对真实路径做边界检查：项目内的符号链接不能指向项目外仍算已核实。
    if (full === root || full.startsWith(root + sep)) {
      const content = readFileSync(full, 'utf8')
      source = {
        path: full,
        words: findingWords(content),
        lines: content.split('\n').map((line) => line.replace(/\r$/u, '')),
        lineCount: content.split('\n').length,
      }
    }
  } catch {
    source = null
  }
  cache.set(key, source)
  return source
}
