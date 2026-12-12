/**
 * dsh-flowgate · 门禁决策与唤醒协议
 *
 * 「用户点了这个按钮之后，流程该变成什么样」以及「Agent 被唤醒时看到什么、能带什么回来」，
 * 这两件事都只该有一份实现：工作台按钮、工具调用、自动门禁三条路径必须给出同一个结果（G04/G20）。
 *
 * 依赖方向：decisions → flow / scope / guard / store / write / acceptance / notes / ledger / limits。
 * 不反向 import lib/index.js：决策层不该依赖工具层的装配顺序；需要服务实例的地方由调用方传入。
 */

import { createHash, randomUUID } from 'node:crypto'
import { reviewAdvisoriesOf, reviewAdvisoryLines, reviewOverrideReason, reviewOverridesOf } from './advisories.js'
import { artifactKindOfStage, artifactLabelOfStage } from './artifact.js'
import { EVENT } from './events.js'
import { DOC_DECISIONS, GATE_DECIDED, NEXT_STAGE, PRESETS, STAGES, STAGE_LABEL, TERMINAL_LABEL } from './stages.js'
import { readFileSync, unlinkSync } from 'node:fs'
import { appendEvent, archiveWardDoc, noteWardFailure, writeJsonAtomic } from './store.js'
import { applyBestEffort, commitFlowChange, commitStrict } from './write.js'
import { appendScopeEntries, assessCommandSupplement, commandSupplementCapacityMessage, commandSupplementContext, describeScopeCommand, emptyScopeCycle, frozenTermsOf, parseScopeCommand, pendingScopeFromFrozen, queuedCommandKey, queuedFileKey, scopeCommandEntry, uncoveredScopeCommands, uncoveredScopeFiles, validatedPendingScope } from './scope.js'
import { commandCoveredBy, normalizeCommand } from './shellchain.js'
import { alignmentOf, S1_INTAKE, commandUsableIssue, evidenceSignalOf, evidenceStateOf, fileAttestationOf, noAcceptanceDeclarationOf, normalizeAc, remediationList, scopeOwnership, scopeReadiness, testStall } from './acceptance.js'
import { agentNote, countPointResults, redirectNote, reviewOverrideSentence, reviewStallKeys, stallNote } from './notes.js'
import { clampText, REVISION_NOTE_LIMIT } from './limits.js'
import { assertPointResults } from './findings.js'
import { FLOW_PAUSED_MESSAGE, normalizeTarget, normalizeToolAllowlist, reopenedMessage, supplementedCommandList } from './guard.js'
import { acceptanceOf, artifactDefectDetails, artifactDefects, autoPassChecks, canSkipReviewWithoutReport, captureTerminalEvidence, clearGateDiagnostics, closureDecisionOf, currentSnapshot, emptyStage, endGateRequest, gapTicketMatches, gapTicketProblem, gateBlockerPlan, gateBlockers, gateDiagnosticOf, gateRequestOf, gateValidation, hasDevSummary, isCurrentStageRound, markGateRequested, nextScopeEpoch, pendingFileBlocker, readGapTicket, releaseScope, skippedCount, stageRoundOf, testReportId } from './flow.js'
import { projectProfile } from './profile.js'
import { abortChildRun } from './subagents.js'
import { findingId, ledgerSummary, observeStall, reconcileLedger, waiveFindings } from './ledger.js'
export { advisoryAcceptanceOf } from './flow.js'
import { ROLLBACK_TRIGGERS, makeOrder, noteRollback as noteRollbackOrder, summaryLine as rollbackSummaryText } from './rollback.js'
import { findingCounts } from './provenance.js'
import { BLOCK_KINDS, noteBlock } from './blocks.js'
import { registerModuleRevision } from './revisions.js'
import { captureRuleConfig, stageConfig } from './workspace.js'
import { readWard, releaseWard, wardDigest, wardFile, WARD_FILENAME } from './ward.js'
import { RESTATEMENT_SECTIONS, RESTATEMENT_SECTION_LABEL } from './requirements.js'

export const FLOWGATE_MODULE_REVISION = '6029b8d0039ca8f0049494680f0bae525b2208acddeb99bbb8c92e66371be3fb'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

const nowIso = () => new Date().toISOString()

export const WAKE_DECISIONS = {
  // R9：对齐确认不能跳过。skip 与 approve 的后果完全相同（scope 照样冻结、照样进 S2），
  // 唯一差别是快照上少一句「这个范围被人看过」——那是替用户删证据，不是给他选项。
  doc: new Set(DOC_DECISIONS),
  gate: new Set(['pass', 'skip', 'back', 'accept-risk', 'accept-advisories']),
  answer: new Set(['answer']),
}

/** 信号白名单：前两个重判后继续等，后两个交回调用方并给出明确指令。 */
export const WAKE_SIGNALS = new Set(['mode-changed', 'commands-decided', 'files-decided', 'scope-reopened', 'rules-reopened', 'cancelled'])
export const RESIGNALS = new Set(['mode-changed', 'commands-decided', 'files-decided'])

export function wakeShapeError(outcome, expectKind) {
  return new Error(
    '门禁唤醒值非法：' + expectKind + ' 等待器收到 ' + JSON.stringify(outcome ?? null) +
    '。合法形状只有 { type: "decision", decision } 与 { type: "signal", signal }。' +
    '这个值不会被执行，也不会被当成通过——请检查发出唤醒的那一处。',
  )
}

/**
 * 把一次唤醒归一化成 { kind, ... }。
 *
 * 这里是唯一入口：四个门禁工具与追问工具都从这里拿到结果，
 * 因此「不认识的值」在这里就被拦住，不会再流到任何一个 if 链的兜底分支里。
 */
export function normalizeWake(outcome, expectKind) {
  if (!outcome || typeof outcome !== 'object') throw wakeShapeError(outcome, expectKind)
  // 中断由 wait() 自己产生，不是外部注入：原样交回，由调用方走「停下来」那一支。
  if (outcome.kind === 'timeout' || outcome.kind === 'aborted' || outcome.kind === 'superseded') {
    return { kind: outcome.kind }
  }
  const carried = {
    ...(Array.isArray(outcome.selected) ? { selected: outcome.selected } : {}),
    ...(typeof outcome.customText === 'string' ? { customText: outcome.customText } : {}),
    ...(Array.isArray(outcome.supplemented) ? { supplemented: outcome.supplemented } : {}),
    ...(Array.isArray(outcome.declined) ? { declined: outcome.declined } : {}),
    ...(typeof outcome.remaining === 'number' ? { remaining: outcome.remaining } : {}),
    ...(typeof outcome.to === 'string' ? { to: outcome.to } : {}),
    ...(typeof outcome.note === 'string' && outcome.note ? { note: outcome.note } : {}),
  }
  if (outcome.type === 'decision') {
    const allowed = WAKE_DECISIONS[expectKind]
    if (!allowed) throw wakeShapeError(outcome, expectKind)
    if (!allowed.has(outcome.decision)) {
      throw new Error(
        '门禁唤醒值非法：' + expectKind + ' 等待器收到决定 ' + String(outcome.decision) +
        '，它只认 ' + [...allowed].join(' / ') + '。这个值不会被当成通过。',
      )
    }
    return { kind: outcome.decision, ...(outcome.applied === true ? { applied: true } : {}), ...carried }
  }
  if (outcome.type === 'signal') {
    if (!WAKE_SIGNALS.has(outcome.signal)) throw wakeShapeError(outcome, expectKind)
    return { kind: outcome.signal, ...carried }
  }
  throw wakeShapeError(outcome, expectKind)
}

/**
 * 把等待期间发生的「用户补了 / 不补」翻译成一句给 Agent 的话。
 *
 * 这些事在界面上早就写清楚了（CommandGapDecision 的说明文案），
 * 但只写给了用户看——Agent 那边一个字都没有，于是它要么不知道，
 * 要么按自己的猜测去试一条已经被明确否掉的命令。
 */
export function wakeNotesText(notes) {
  const list = Array.isArray(notes) ? notes : []
  const supplemented = [...new Set(list.flatMap((item) => item.supplemented ?? []))]
  const declined = [...new Set(list.flatMap((item) => item.declined ?? []))]
  let text = ''
  if (supplemented.length) {
    text += '\n等待期间用户把这几条命令补进了 scope 清单：' + supplemented.map(describeScopeCommand).join('、') +
      '。scope 已按新清单批准，这些命令可以直接用。'
  }
  if (declined.length) {
    text += '\n等待期间用户明确不批这几条命令：' + declined.map(describeScopeCommand).join('、') +
      '。之后不要再用它们，相关验收标准按未覆盖处理，不要反复尝试。'
  }
  return text
}

/**
 * 门禁请求被中断时的统一口径。
 * 关键在「停下来」这三个字：按钮仍然可点是为了不剥夺用户确认的权利，
 * 不是因为 Agent 可以自己往下做——它一边跑、用户一边批，就成了用户自顾自批准。
 */
export function gateWaitNote(reason, extra) {
  const request = extra?.request ?? null
  const label = reason === 'timeout'
    ? '等待超时（等满了配置的上限）'
    : reason === 'superseded'
      ? '被新的等待取代'
      : reason === 'aborted'
        ? '调用被取消'
        : '被中断（工具调用超时或宿主重启）'
  // 门禁 id 必须念出来：重启之后 Agent 只有靠它才能说清「上次等的是哪一关」。
  const id = request?.id ? '这次等待的门禁 id 是 ' + request.id + '。' : ''
  // 「会不会被叫醒」取决于有没有等待器，不能一律承诺收到唤醒消息——
  // 那正是 G35：用户点了、Agent 却一直等一条永远不会来的消息。
  const tail = extra?.willWake === true
    ? '用户点了按钮之后你会收到一条唤醒消息，届时读取 flowgate_status 看最新状态再继续。'
    : '现在没有等待器挂着：用户点了按钮只会记录决定，不会叫醒你。不要再调用同一个门禁工具空等，'
      + '停下来等用户发消息；也可以调用 flowgate_status 看 waiting 字段确认门禁是否还开着。'
  // 产物在挂起之前就已经 persist 了：中断只砍在「等」这一段。
  // 这句话不写进返回值，Agent 就会以为没交上去，重跑一遍把上一份覆盖掉。
  return '门禁请求' + label + '了，用户仍可在工作台点按钮。' + id + submissionSentence(extra?.submission)
    + '现在停下来等确认：不要继续做后续阶段的工作，也不要假设已经通过。' + tail
}

/**
 * 「本阶段产物已经落盘」这一句。
 *
 * G35 的残留就在这里：报告先落盘（flow.review / flow.test / devChanges）、再挂起等门禁，
 * 中断只砍在「等」这一段。返回值里只有「等被中断」，Agent 读不出「交」成功没有，
 * 于是重跑一遍——而提交是整体赋值，重跑既覆盖上一份结论，又白烧一轮。
 * 所以中断返回值必须自带凭据：交了什么、id 是多少、接下来不该再做什么。
 */
export function submissionSentence(submission) {
  if (!submission || typeof submission !== 'object' || !submission.label) return ''
  const id = typeof submission.id === 'string' && submission.id ? '（id ' + submission.id + '）' : ''
  const detail = typeof submission.detail === 'string' && submission.detail ? '，' + submission.detail : ''
  const tool = typeof submission.tool === 'string' && submission.tool ? '，也不要再调用 ' + submission.tool : ''
  return '本阶段的' + submission.label + '已经提交并保存' + id + detail + '：这次不需要重新提交' + tool
    + '——重跑会覆盖这份产物，并白烧一轮。'
}

/**
 * 两份提交内容是否完全相同。
 *
 * 相同就不覆盖：中断之后的重跑多半就是这种——它以为没交上去，报告其实早就在盘上了。
 * 内容真的改过（补了发现、重跑了测试）才允许覆盖，那是修正，不是重复。
 */
export function sameSubmission(a, b) {
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

/** 同一份回执的结构化版本：给 output schema 用，Agent 不用从文案里抠。 */
export function submissionPayload(submission) {
  if (!submission || typeof submission !== 'object' || !submission.label) return null
  return {
    kind: typeof submission.kind === 'string' ? submission.kind : '',
    label: typeof submission.label === 'string' ? submission.label : '',
    id: typeof submission.id === 'string' ? submission.id : '',
    detail: typeof submission.detail === 'string' ? submission.detail : '',
  }
}

/**
 * 门禁等待中断时四个工具共用的返回字段。
 *
 * gateId 取自落盘的请求记录（重启后仍然读得到），不是临时生成——
 * 临时 id 一重启就断，Agent 下次问「刚才等的是哪一关」还是答不上来。
 * willWake 读实时等待器：没有等待器时用户点按钮只会记录决定，不会唤醒 Agent。
 */
export function gateWaitPayload(outcome, submission) {
  // 只收中断分支：awaitGate 已把 timeout / aborted / superseded 归一化成同名 kind，
  // 四个调用点的分支条件与此一一对应。其他 kind 走到这里就是调用方接错了线，
  // 当场报错，不要静默编出一个 payload。
  if (!outcome || (outcome.kind !== 'timeout' && outcome.kind !== 'aborted' && outcome.kind !== 'superseded')) {
    throw new Error('gateWaitPayload 只处理等待被中断的结果（timeout / aborted / superseded），收到的是 ' + ((outcome && outcome.kind) ?? String(outcome)) + '。')
  }
  // 这次等待自己的请求必须由 awaitGate 附在结果的 self 上（唯一写入点）：
  // 被取代时盘上的 gateRequested 已经是取代者的新请求，读盘会拿错 id——
  // self 缺失就是契约被破坏，直接报错，不能回退读盘或静默给 null。
  const request = outcome.self
  if (!request || typeof request !== 'object' || typeof request.id !== 'string') {
    throw new Error('等待结果没有携带 outcome.self（awaitGate 是唯一写入点）：无法确定这次等待自己的门禁 id。')
  }
  // willWake 说的是「用户点按钮会叫醒收到这条文案的这次等待」：中断分支里这次
  // 等待都已经收尾，等待器即使还挂着也属于取代者的那次调用——一律 false。
  // 不读会话级 has()：被取代时它会念出「你会收到唤醒消息」这句假话。
  const willWake = false
  return {
    waitReason: outcome.kind,
    willWake,
    gateId: request.id,
    // 交了什么必须跟着返回值走：这是 Agent 判断「要不要重跑一遍」的唯一依据。
    submitted: submissionPayload(submission),
    note: outcome.flowTimedOut
      ? '门禁等待超时，流程已结束，范围约束已解除。' + submissionSentence(submission)
      : gateWaitNote(outcome.kind, { request, willWake, submission }),
  }
}

/**
 * 自动模式有阻塞项时的返回字段：这一关没有自动通过，也没有进入等待。
 *
 * 与 gateWaitPayload 的区别是「没挂起」：那里是等过又被中断，这里是当场判定、
 * 当场返回。willWake 一律 false——这次调用根本没有等待器，用户点按钮不会叫醒它。
 * 阻塞项逐条带回：只说「没自动通过」等于让 Agent 去猜该修什么，
 * 而它猜错的方向通常是把整份产物删掉重交（N14 的来路）。
 */
export function gateAutoBlockedPayload(autoBlocked, submission) {
  const blockers = Array.isArray(autoBlocked?.blockers) ? autoBlocked.blockers : []
  const rawSteps = Array.isArray(autoBlocked?.nextSteps) ? autoBlocked.nextSteps : []
  // 与 blockers 同序同长：缺一条就留空，不让「第 3 条的动作」错位贴到第 2 条上。
  const nextSteps = blockers.map((_, index) => (typeof rawSteps[index] === 'string' ? rawSteps[index] : ''))

  const lines = blockers.map((item, index) =>
    '（' + (index + 1) + '）' + item + (nextSteps[index] ? ' → ' + nextSteps[index] : ''))
  return {
    waitReason: 'auto-blocked',
    willWake: false,
    gateId: autoBlocked?.request?.id ?? '',
    submitted: submissionPayload(submission),
    blockers,
    nextSteps,
    note: '门禁模式是自动通过，但这一关有 ' + blockers.length + ' 条阻塞项：没有自动通过，也没有进入等待。'
      + lines.join(' ')
       + ' 按每一条给的下一步做完，再重新交件或重新调用 flowgate_wait。',
  }
}

/**
 * 本阶段产物交了没有。
 *
 * 门禁等待被中断后，Agent 能查到的只有「门禁还开着」——那既可能是「没交」，
 * 也可能是「交了、没人点」。这一行把两种状态分开念，重跑之前先看一眼就够了。
 */
export function stageArtifactLine(flow) {
  if (flow.stage === 'S1') {
    // doc 在创建流程时就是 { at: null } 的占位对象，存在不等于交过件。
    // 真正的提交证据是 at：交件时写入，「修改需求」会把它清回 null。
    if (!flow.doc?.at) return '本阶段还没有交对齐确认。'
    return '本阶段产物：对齐确认已提交（' + flow.doc.at + '），scope '
      + (flow.scope?.frozen ? '已冻结' : '未冻结') + '。'
  }
  if (flow.stage === 'S2') {
    if (!hasDevSummary(flow)) return ''
    return '本阶段产物：开发摘要已提交（快照 ' + flow.snapshot.id + '）。'
  }
  if (flow.stage === 'S3') {
    if (!flow.review) return ''
    return '本阶段产物：评审报告已提交（id ' + flow.review.id + '，阻塞 ' + flow.review.blocking + ' 条）。'
  }
  if (flow.stage === 'S4') {
    if (!flow.test) return ''
    return '本阶段产物：测试报告已提交（快照 ' + (flow.test.snapshot?.id ?? '未知') + '，失败 ' + flow.test.failed + ' 条）。'
  }
  return ''
}

/** 本阶段还没有可确认的产物：挂起只会让 Agent 等一个不会出现的按钮。 */
export function gateNoArtifactNote(flow) {
  const need = flow.stage === 'S3' ? '评审报告（flowgate_review）' : flow.stage === 'S4' ? '测试报告（flowgate_test）' : '开发摘要（flowgate_gate）'
  return '当前在 ' + flow.stage + '（' + STAGE_LABEL[flow.stage] + '），还没有提交' + need + '，门禁按钮不会出现。' +
    '先把本阶段的产物交上来，再调用 flowgate_wait 等签收。'
}

/** 用户在中断窗口里已经点过：这次等待不该再挂起，否则等的是一个不会来的按钮。 */
// 门禁回执与决策共用同一次快照写入。按原 gateId 读取时，无需当前阶段的产物或等待器。
export function gateReceiptOf(flow, gateId) {
  const receipts = flow.gateReceipts ?? {}
  if (!gateId || !Object.hasOwn(receipts, gateId)) return null
  // 轮次和诊断随回执存档，工具仍使用已有的对外回执契约。
  const { round, diagnostics, ...receipt } = receipts[gateId]
  return structuredClone(receipt)
}

/**
 * S1 的 detail 写复述摘要，不再写「包含 N 条验收标准」。
 *
 * 用户在这一屏核对的是「这次要做成这些，对吗」，所以首句取复述里「这次要做什么」
 * 的第一句；没有分节复述时退回整段复述的首句。后面括注的两个数回答的是
 * 「这次要动几件事」——功能与验收标准各几条，不是只报验收标准一个数。
 * 复述为空时只剩括注：宁可少说，不要凭空编一句「需求已对齐」。
 */
function s1DetailOf(flow) {
  const parts = flow.doc?.restatementParts
  const doing = typeof parts?.doing === 'string' ? parts.doing.trim() : ''
  const brief = typeof flow.doc?.restatement === 'string' ? flow.doc.restatement.trim() : ''
  const lead = clampText((doing || brief).split(/[。！？\n]/u)[0] ?? '', 60).trim()
  const draft = flow.scopeCycle?.draft ?? {}
  const features = Array.isArray(draft.features) ? draft.features.length : 0
  const criteria = Array.isArray(draft.acceptance_criteria) ? draft.acceptance_criteria.length : 0
  const counts = features + ' 件功能 / ' + criteria + ' 条验收标准'
  return lead ? lead + '（' + counts + '）' : '（' + counts + '）'
}

/**
 * 门禁产物描述：kind 与标签只从 lib/artifact.js 取，这里不再自带枚举。
 *
 * 迁移侧（lib/snapshot.js 的 reviewDefects.kind）与这里共用同一张表；
 * 两处各写一份的代价很具体——R17 修的「退回按钮按 kind 说错话」就是按这张表分派，
 * 漂一处就会让 S1 的产物被当成测试报告。
 */
export function gateSubmissionOf(flow) {
  const stage = flow.stage
  const kind = artifactKindOfStage(stage)
  if (!kind) return undefined
  const label = artifactLabelOfStage(stage)
  switch (stage) {
    case 'S1': return { kind, label, id: flow.doc?.at ?? '', detail: s1DetailOf(flow) }
    case 'S2': return { kind, label, id: flow.snapshot?.id ?? '' }
    case 'S3': return { kind, label, id: flow.review?.id ?? '', detail: '阻塞 ' + (flow.review?.blocking ?? 0) + ' 条' }
    case 'S4': return { kind, label, id: testReportId(flow.test) ?? '', detail: '失败 ' + (flow.test?.failed ?? 0) + ' 条' }
  }
}

function gateDiagnosticHistory(flow) {
  const blockers = gateDiagnosticOf(flow, flow.gateBlockers)
  const defects = gateDiagnosticOf(flow, flow.reviewDefects)
  const waitReason = flow.gateWaitReason
  if (!blockers && !defects && !waitReason) return null
  return {
    ...(blockers ? { blockers: blockers.items } : {}),
    ...(defects ? { defects: defects.items, attempts: defects.attempts, lastRequest: defects.lastRequest } : {}),
    ...(waitReason ? { waitReason } : {}),
  }
}

function gateReceiptContext(flow) {
  const stage = flow.stage
  const request = gateRequestOf(flow.stages[stage])
  if (!request?.id) return null
  return {
    stage,
    gateId: request.id,
    round: stageRoundOf(flow, stage),
    diagnostics: gateDiagnosticHistory(flow),
    submitted: submissionPayload(request.submitted ?? gateSubmissionOf(flow)),
    notes: flow.stages[stage].gateRequested?.notes,
    ...(stage === 'S3' ? { blocking: flow.review?.blocking ?? 0 } : {}),
    ...(stage === 'S4' ? { failed: flow.test?.failed ?? 0 } : {}),
  }
}

function alignmentReceiptNote(alignment) {
  if (!alignment) return ''
  const assumptions = alignment.assumptions.length
    ? 'Agent 自行补全的假设：\n- ' + alignment.assumptions.join('\n- ')
    : 'Agent 未提出假设。'
  const missing = S1_INTAKE.filter(({ key }) => alignment.intake.missing.includes(key)).map(({ label }) => label)
  return '\n' + assumptions + '\n' + (missing.length
    ? '必答面未记录带主题的追问：' + missing.join('、') + '。'
    : '六项必答面均有带主题的追问记录。')
}

function terminalReceiptMessage(flow, decision, overrides) {
  let message
  if (decision === 'skip') {
    message = '用户跳过验收门禁，流程结束。'
  } else if (flow.acceptanceDecision?.status === 'accepted-with-gaps') {
    message = flow.acceptanceDecision.signature === 'workbench'
      ? '用户已明确接受当前报告的缺口，流程以例外结束；相关验收标准和测试要点仍保留原状态。'
      : '缺口已按例外结项；签署来源没有留下可核对的凭据，报告里按「未经确认」记录。'
  } else {
    message = (overrides ? '测试验收通过' : '验收通过') + '，流程结束。完整记录已写入工作区的流程数据库。'
  }
  if (overrides) message += '\n' + reviewOverrideSentence(overrides) + '。'
  const open = flow.terminalEvidence?.review?.open
  if (open > 0) message += '\n另有 ' + open + ' 条评审建议未处置，已列入结项证据。'
  return message
}

function saveGateReceipt(flow, context, decision, options = {}) {
  if (!context || gateReceiptOf(flow, context.gateId)) return
  const { stage, gateId, notes, ...fields } = context
  const next = decision === 'cancelled' ? 'cancelled' : flow.finished ? 'done' : flow.stage
  const receipt = { ...fields, stage, gateId, decision, next, message: '' }
  if (stage === 'S1') {
    receipt.preset = flow.preset
    receipt.frozen = flow.scope?.frozen === true
  }
  if (decision === 'cancelled') {
    receipt.message = '用户放弃了这次流程。停止推进阶段。'
  } else if (decision === 'reopened') {
    const what = stage === 'S3' ? '这份评审' : stage === 'S4' ? '这份测试结果' : '本阶段的门禁与产物'
    receipt.message = options.reopenMessage ?? reopenedMessage(
      options.supplemented, what, flow.gateMode, (command) => evidenceSignalOf(command).ok,
    )
  } else if (stage === 'S1' && decision === 'revise') {
    const note = flow.doc?.revisionNote
    receipt.message = '用户要求修改需求，进入 S1 重新完善对齐确认，scope 尚未冻结。\n' +
      (note ? '修改意见原文：\n' + note + '\n' : '用户这次没有填写修改意见：先问清要改什么，不要自己猜。\n') +
      '按上面的意见改完后重新提交 flowgate_doc。'
  } else if (stage === 'S1') {
    const alignment = alignmentOf(flow)
    if (alignment) receipt.alignment = alignment
    receipt.scopeRisks = (options.risks ?? []).map((item) => item.message)
    receipt.message = 'scope 已冻结，进入 S2 开发阶段。只能修改：' +
      (flow.scope?.data?.in_scope?.files_expected_to_change?.join('、') || '（scope 未声明文件）') +
      '。现在直接开始 S2：先读这些文件再改，完成后调用 flowgate_gate；不要停下来等用户再确认一次。' +
      (receipt.scopeRisks.length ? '\n用户在批准时明确接受了 ' + receipt.scopeRisks.length + ' 条验收方案缺口：\n- ' +
        receipt.scopeRisks.join('\n- ') + '\nS4 仍然严格按每条 AC 声明的方法核验证据：unit 证据不能顶 integration，集成验收要真的跑到跨模块测试。' : '')
     + alignmentReceiptNote(alignment)
  } else if (decision === 'back') {
    const side = stage === 'S3' ? 'review' : 'test'
    const stall = stallNote(flow)
    if (stage !== 'S2') receipt.decision = 'reject'
    receipt.message = (flow.lastRedirect?.side === side
      ? redirectNote(flow, stall, side)
      : '用户退回到 ' + next + (stage === 'S4' ? ' 修复。' : ' 重做。') + (stage === 'S2' ? '' : stall)) +
      (stage === 'S3' ? '请同时处理阻塞发现和验收账本的失败/未覆盖项；严重度与验收状态分别记录。' : '') + agentNote(flow)
  } else if (stage === 'S4') {
    receipt.message = terminalReceiptMessage(flow, decision, reviewOverridesOf(flow))
  } else {
    const advisories = stage === 'S3' ? reviewAdvisoriesOf(flow) : null
    const advisoryAcceptance = flow.stages.S3.advisoryAcceptance
    if (decision === 'accept-advisories') receipt.advisoryAcceptance = advisoryAcceptance
    const acceptedDefects = reviewOverridesOf(flow)?.unverifiedDefectIds.length ?? 0
    const lead = decision === 'skip' ? '用户跳过了本阶段门禁。'
      : decision === 'accept-risk' ? '用户已接受当前评审风险，评审未通过。'
        + (acceptedDefects ? '其中 ' + acceptedDefects + ' 条轻微缺陷仍未核实，已记录用户签收。' : '')
        : decision === 'accept-advisories' ? '用户已接受 ' + advisoryAcceptance.advisoryIds.length + ' 条非阻塞建议，相关验收状态以验收账本为准。'
          : stage === 'S3' ? '评审通过。' : '用户通过了本阶段门禁。'
    receipt.message = lead + '进入 ' + next + '（' + STAGE_LABEL[next] + '）。' +
      (stage === 'S3' && decision === 'pass' && advisories.open
        ? '\n另有 ' + advisories.open + ' 条非阻塞发现尚未处置，其中具体缺陷 ' + advisories.openDefects + ' 条，已带到测试阶段。\n'
          + reviewAdvisoryLines(advisories).join('\n') + '\n' : '') +
      '现在直接开始 ' + next + (next === 'S4' ? ' 测试' : ' 的工作') + '，不要在阶段交界处停下等用户再说一句。'
  }
  if (options.commandNote) receipt.message += '\n' + options.commandNote
  receipt.message += wakeNotesText(options.notes ?? notes)
  flow.gateReceipts = { ...flow.gateReceipts, [gateId]: receipt }
  // 保留当前阶段的请求形状供状态视图使用。退回后这条记录可能已由新轮次替换。
  const record = flow.stages[stage]
  if (gateRequestOf(record)?.id === gateId) {
    record.gateRequested = { ...record.gateRequested, endedAt: nowIso(), endKind: 'decided' }
  }
}

export function gateStaleNote(flow) {
  const pendingFiles = pendingFileBlocker(flow)
  if (pendingFiles) return '开发门禁尚未开启。' + pendingFiles.text + pendingFiles.step
  if (flow.stage === 'S2' && gateRequestOf(flow.stages.S2)?.endKind === 'blocked') {
    return '上一张开发门禁已经关闭，请重新调用 flowgate_gate 提交开发摘要。'
  }
  if (flow.closure?.kind === 'timed_out') return '门禁等待超时，流程已结束，范围约束已解除。'
  if (flow.finished) return '这次流程已经结束了：用户已在门禁上确认过。不要再调用门禁工具，也不要继续往下一阶段做。'
  return '本阶段门禁已经由用户确认过，当前在 ' + flow.stage + '（' + STAGE_LABEL[flow.stage] + '）。' +
    '不要再等一次确认：读取 flowgate_status 看最新状态，直接开始当前阶段的工作。'
}

/**
 * R2：自动通过模式的当场判定。
 *
 * 这份判据只有一个语义、两个入口：等待里的 awaitGate 与交件里的 submitGate。
 * 以前它只写在 awaitGate 里，于是「自动放行」被绑在了第二次工具调用上——交件的
 * 返回值只能说「门禁已经打开」，auto 档的 Agent 于是去等一个不会有人点的按钮，
 * 而界面上的中断判据（请求已登记、没有等待器）还会把放行念成「等待已中断」。
 *
 * 返回两种形状，两个入口不必各自解释：
 * - { receipt }：没有阻塞项，已经替用户放行；回执与用户亲手点按钮完全同形。
 * - { autoBlocked }：有阻塞项，这一关需要人判断。请求已经登记（按钮照样可点），
 *   阻塞项逐条带回；不挂起，也不会被写成「等待中断」。
 */
export function autoDecide(service, flow, sessionId, kind, expectedStage, request) {
  const plan = gateBlockerPlan(flow, expectedStage)
  const blockers = plan.items
  if (!blockers.length) {
    // 判据在放行之前取：放行会推进阶段，S1 的 scope 草稿、S4 的账本都跟着换一批，
    // 事后再算出来的就是下一关的东西了。
    // S1 同次放行会冻结新清单，已被该清单覆盖的命令不会继续保持拒绝。
    const scope = kind === 'doc' ? { in_scope: { commands: flow.scopeCycle.draft?.commands } } : flow.scope?.data
    const pending = uncoveredScopeCommands(flow.scopeCycle.pendingCommands, scope).length
    const commandNote = pending ? '仍有 ' + pending + ' 条待补命令保持拒绝。补录须走需求分析重新批准，验收仍须提供有效证据。' : ''
    const checks = autoPassChecks(flow, expectedStage)
    if (commandNote) checks.unshift(commandNote)
    if (kind === 'doc') decideDoc(service, flow, sessionId, 'approve', { auto: true, autoChecks: checks, commandNote })
    else {
      passGate(flow, 'pass', { auto: true, autoChecks: checks, commandNote })
      invalidateQuestionWait(service, sessionId)
    }
    const receipt = gateReceiptOf(flow, request?.id)
    // 没抛错不等于放行了：decideDoc 的幂等分支什么都不做就直接返回。
    // 那时回一句「已自动通过」会让 Agent 直接跳过这一阶段——宁可停下来说清楚。
    if (!receipt) {
      throw new Error('自动放行没有落下决定回执（门禁 ' + (request?.id ?? '未知') + '）：这次交件按没有放行处理。'
        + '先读 flowgate_status 核对当前阶段，不要继续往下做。')
    }
    return { receipt, checks }
  }
  applyBestEffort(flow, (next) => {
    next.gateBlockers = { stage: expectedStage, round: stageRoundOf(flow, expectedStage), items: blockers, nextSteps: plan.steps }
  }, '门禁阻塞项只是界面提示，下一次交件会重算')
  // G57：自动模式遇到阻塞项，这一关需要人判断，不能替用户放行；但也不该让 Agent 挂到超时——
  // 那段等待里它既做不了下一阶段的工作，也不知道该去解决什么，用户回来只看到「等待中」。
  // 门禁请求已经登记（按钮照样可点），这里立刻把阻塞项交回调用方。
  const pending = uncoveredScopeCommands(flow.scopeCycle.pendingCommands, flow.scope?.data).length
  appendEvent(flow.cwd, flow, EVENT.gate_auto_blocked, { stage: expectedStage, items: blockers, pending })
  // 被拦账：halt 与 needs-revision 分开记，界面才能说清是「要求补件」还是「自动模式拦下」。
  // 同一轮同一关的重复判定不重复记：awaitGate 的循环会重判同一次等待。
  const previous = flow.blocks?.last
  const sameRound = Boolean(previous) && previous.stage === expectedStage
    && previous.round === stageRoundOf(flow, expectedStage) && previous.decision === 'halt'
  if (!sameRound) noteArtifactBlocked(flow, expectedStage, artifactKindOfStage(expectedStage), 'halt', blockers)
  return { autoBlocked: { stage: expectedStage, request, blockers, nextSteps: plan.steps } }
}

/**
 * 门禁等待的统一入口：auto 模式没有阻塞项就直接放行，manual 模式挂起等用户。
 * 用户中途切模式会唤醒这里（mode-changed），醒来重判一次，所以是个循环。
 * 自动放行返回的形状与客户端点按钮完全一致，下游分支不需要区分两种来源；
 * 判据本身只有 autoDecide 一份，交件与等待共用（R2）。
 */
export async function awaitGate(service, flow, sessionId, kind, exec, expectedStage, reuse) {
  const stale = () => ({ kind: 'stale', stage: flow.stage })
  const round = stageRoundOf(flow, expectedStage)
  for (;;) {
    const record = flow.stages[expectedStage]
    const current = gateRequestOf(record)
    const receipt = gateReceiptOf(flow, reuse)
    if (receipt) return { receipt }
    if (!isCurrentStageRound(flow, expectedStage, round) || record?.gate !== 'pending' ||
      (reuse && (current?.id !== reuse || current.endKind === 'blocked' || current.endKind === 'decided'))) return stale()

    if (flow.pausedAt) throw new Error(FLOW_PAUSED_MESSAGE)
    if (pendingFileBlocker(flow)) {
      blockFileSupplementGate(flow, service, sessionId)
      return stale()
    }
    const request = markGateRequested(flow, kind, { reuse, submitted: submissionPayload(gateSubmissionOf(flow)) })
    reuse = request.id
    // 判据只有 autoDecide 一份：等待与交件走同一条路，不会出现「交件说没放行、等待说放行了」。
    if (flow.gateMode === 'auto') return autoDecide(service, flow, sessionId, kind, expectedStage, request)
    const outcome = await service.gates.wait(sessionId, kind, service.gateWaitMs(flow), exec?.signal)
    const wake = normalizeWake(outcome, kind)
    // 投递中的 decision 和 applied 没有改状态的权限。只读与本次请求对应的已落盘结果。
    if (wake.kind !== 'superseded') {
      const receipt = gateReceiptOf(flow, request.id)
      if (receipt) return { receipt }
    }
    if (!isCurrentStageRound(flow, expectedStage, round)) return stale()
    if (RESIGNALS.has(wake.kind) || (wake.kind === 'scope-reopened' && kind === 'doc')) {
      const current = flow.stages[expectedStage]
      if (gateRequestOf(current)?.id === request.id) {
        applyBestEffort(flow, (next) => {
          const target = next.stages[expectedStage]
          target.gateRequested = { ...target.gateRequested, notes: [...(target.gateRequested.notes ?? []), wake] }
        }, '唤醒标记只是提示，下一次等待会重写')
      }
      continue
    }
    if (wake.kind === 'timeout' || wake.kind === 'aborted' || wake.kind === 'superseded') {
      // 替代者可订阅同一张门禁。最后一个订阅者才记中断。
      const ended = !service.gates.hasWaiter(sessionId, kind) && flow.stage === expectedStage
        ? endGateRequest(flow, wake.kind, request.id)
        : null
      const flowTimedOut = Boolean(ended && flow.closure?.kind === 'timed_out')
      if (flowTimedOut) invalidateQuestionWait(service, sessionId)
      return { ...wake, self: request, flowTimedOut }
    }
    if (flow.stage !== expectedStage || gateRequestOf(flow.stages[expectedStage])?.id !== request.id) return stale()
    if (WAKE_DECISIONS[kind].has(wake.kind)) {
      const subject = kind === 'doc' ? '文档决策' : '门禁决定'
      throw new Error('收到' + subject + '唤醒（' + wake.kind + '），但流程里没有对应的决策记录：请读取 flowgate_status 核对状态。')
    }
    return stale()
  }
}

/**
 * 交件的收尾：产物已经落盘，这里只负责开闸，然后立刻把「已提交」交回去。
 *
 * G35 的根因是「交件」与「等签收」两种失败语义塞在同一个返回值里：等待被中断时，
 * Agent 分不清是「没交成」还是「交了但没人点」，于是重跑一遍交件、覆盖掉上一份产物。
 * 拆开之后，交件这一步根本不等——它没有中断可言，重跑也就失去了理由。
 */
/**
 * 交件被产物自身的缺陷挡住时的返回值：产物已落盘，门禁不开。
 *
 * 单列一个函数是因为它有两个调用方：submitGate（正常交件）与
 * 「内容完全相同的重提」分支（那个分支不经过 submitGate，却原本要说
 * 「门禁还开着」——产物有缺陷时门禁从来没开过，那句话会把 Agent 骗去等一个
 * 永远不来的签名，N10）。两处的措辞必须一字不差，所以只留这一份。
 */
export function recordAutoBlockers(flow, defects) {
  if (!flow || !defects?.length || flow.gateMode !== 'auto') return
  applyBestEffort(flow, (next) => {
    next.gateBlockers = { stage: next.stage, round: stageRoundOf(next), items: defects }
  }, '自动阻塞项只是界面提示，下一次交件会重算')
}

/**
 * N11：交件被拦这件事本身要落在流程状态里，而不只是工具返回值。
 *
 * 以前只有返回值说 needs-revision，界面读到的只是「门禁没开」，于是卡片显示
 * 「准备中 / 等待 Agent 提交本阶段结果」——看起来像 Agent 还没干活，实际是干完了、
 * 被拦下了。两种状态在界面上长得一模一样，用户看不出差别，Agent 那边也可能
 * 已经结束这一轮在睡觉。原因写进流程状态，界面才说得出口，用户才有得可点。
 */
/**
 * N12：这份被拦下的产物还能不能靠「带风险继续」越过。
 *
 * 判定只写在这里：界面读它决定要不要给按钮，Agent 读它知道还剩哪条路。
 * 判据就是 gateValidation 本身，而不是另写一套规则——「按钮能点、点下去才报错」
 * 正是两套判据分叉的产物（N10 与 N12 都出在这个缝里）。
 */
export function riskOverrideOf(flow) {
  if (!flow || flow.stage !== 'S3') return { allowed: false, reason: '带风险继续只适用于 S3 评审门禁。' }
  const review = flow.review
  if (!review) return { allowed: false, reason: '还没有可越过的评审报告。' }
  if (!Number.isSafeInteger(review.blocking)) return { allowed: false, reason: '评审报告缺少阻塞计数，请重新提交。' }
  try {
    gateValidation(flow, 'accept-risk', { reviewId: review.id })
    return { allowed: true, reason: '' }
  } catch (error) {
    return { allowed: false, reason: clampText(error instanceof Error ? error.message : String(error ?? ''), 500) }
  }
}

/** R17：`kind` 只装产物种类（`dev-summary` / `review` / `test`），阶段看同一条记录里的 `stage`。 */
export function recordArtifactBlocked(flow, defects, kind = '', details = null) {
  if (!flow || !Array.isArray(defects) || !defects.length) return null
  const previous = gateDiagnosticOf(flow, flow.reviewDefects)
  const same = Boolean(previous) && previous.stage === flow.stage
    && Array.isArray(previous.items) && previous.items.length === defects.length
    && previous.items.every((item, index) => item === defects[index])
  const blocked = {
    stage: flow.stage,
    kind: String(kind ?? ''),
    round: stageRoundOf(flow),
    items: defects.slice(0, 20),
    // R16：同一批缺陷的结构化形态（code + ac/file/line/anchor），与 items 一一对齐。
    // 界面据此把「AC-1 的证据引用对不上：src/app.js 第 1–2 行里找不到 anchor」拆成
    // 「哪条 AC、哪个文件、第几行、哪段片段」，而不是整段念一句长句。
    details: blockedDetails(flow, defects, details),
    at: nowIso(),
    attempts: Number.isSafeInteger(previous?.attempts) ? previous.attempts : 0,
    lastAt: typeof previous?.lastAt === 'string' ? previous.lastAt : null,
    lastRequest: previous?.lastRequest ?? null,
    // 同一批缺陷被拦几次：界面据此说「已经是第 2 次」，而不是每次都说第一次。
    repeats: same ? (Number.isSafeInteger(previous?.repeats) ? previous.repeats + 1 : 2) : 1,
    // N12：被拦下的产物还剩哪条出路，由服务端一次判清。界面不自己猜——
    // 猜错了就是「按钮能点、点下去报错」，那正是这张单要修的东西。
    override: riskOverrideOf(flow),
  }
  commitStrict(flow, (next, emit) => {
    next.reviewDefects = blocked
    emit({ event: EVENT.gate_artifact_blocked, detail: { stage: next.stage, kind: String(kind ?? ''), items: blocked.items.length, auto: next.gateMode === 'auto' } })
  }, '记录被拦下的产物')
  return flow.reviewDefects
}

/**
 * R16：把这一批缺陷对齐成「人话 + 结构化定位」的一对。
 *
 * 调用方手里的 defects 才是它真正要报的那一批（有的是重算出来的 repeatedDefects），
 * 所以以 defects 为准逐条找结构化那条，找不到就退化成只有 message——
 * 宁可少一个字段，也不能让界面把原因挂到另一条上。
 */
function blockedDetails(flow, defects, details) {
  const source = Array.isArray(details) && details.length ? details : artifactDefectDetails(flow, flow.stage)
  const used = new Set()
  return defects.slice(0, 20).map((item, index) => {
    const hit = source.find((entry) => entry?.message === item)
      ?? source.find((entry, at) => at === index && !used.has(entry))
    if (hit) used.add(hit)
    return hit ? { ...hit, message: item } : { code: '', message: item }
  })
}

/** 产物重新站住或门禁已经过了：上一轮「被拦下」的记录必须消失，否则界面显示过期原因。 */
export function clearArtifactBlocked(flow) {
  if (!flow || !flow.reviewDefects) return false
  flow.reviewDefects = null
  return true
}

/**
 * N11：用户点了门禁却没过去时的账。
 *
 * 失败以前只回到浏览器（409），流程状态和审计流水里都没有痕迹，Agent 那边更是
 * 一片安静——用户看着一个点不动的按钮，Agent 以为门禁还开着。原因必须落盘：
 * 用户能事后核对，Agent 也能被这条记录叫醒。
 */
export function recordGateRejected(flow, decision, error) {
  if (!flow) return null
  const reason = clampText(error instanceof Error ? error.message : String(error ?? ''), 2000)
  const detail = { stage: flow.stage, decision: String(decision ?? ''), reason, kind: 'gate' }
  applyBestEffort(flow, { event: EVENT.gate_rejected, detail }, '门禁被拒的账：同一条原因已经随返回值交给界面与 Agent')
  if (error && typeof error === 'object') {
    // 路由层据此认出「这条 409 该叫醒 Agent」：参数错、未知动作不需要投递，
    // 只有「门禁明明在那儿、却过不去」才是 Agent 必须知道的事。
    error.flowgate = { ...(error.flowgate ?? {}), gateRejected: true, stage: flow.stage, decision: String(decision ?? ''), reason }
  }
  return detail
}

/**
 * R17：被拦下的产物该走哪条出路，只看产物种类这一个字段。
 *
 * R4 发现 S4 补的是测试证据，说成「评审补证据」会让用户以为点错了阶段；当时按
 * `stage === 'S4'` 与 `kind === 'test'` 两处拼判定，是因为 `kind` 里装的其实是门禁种类、
 * 永远读不出 `'test'`。现在 `kind` 只回答「被拦下的是哪一份产物」，阶段由 `stage` 回答，
 * 于是这里一张表说清，服务端摘要与工作台按钮都从这里取，不再各写一套 if。
 */
export function revisionActionText(kind) {
  if (kind === 'test') return '请补齐测试证据后重提'
  // S2 的产物是开发交付：它没有「补证据」这条路，出路是补齐后重新交件。
  if (kind === 'dev-summary') return '补齐开发交付后重新交件'
  return '请评审补证据后重提'
}

/**
 * 交件被拦记账的唯一入口：needs-revision 与 halt 都从这里进账本。
 *
 * 与 rollbacks 分开记：rollbacks 记「换了阶段」，被拦记「没换阶段」。合成一个数，
 * 「退回占比」「同一批卡住改道 S1」都会跟着算错。
 * 认不出的产物 kind 退回按阶段取：账本只收封闭枚举，坏条目会让分档与总数对不上。
 */
function noteArtifactBlocked(flow, stage, kind, decision, reasons) {
  const resolved = BLOCK_KINDS.includes(kind) ? kind : artifactKindOfStage(stage)
  if (!resolved) return
  applyBestEffort(flow, (next) => {
    next.blocks = noteBlock(next.blocks, {
      stage,
      round: stageRoundOf(flow, stage),
      kind: resolved,
      decision,
      reasons,
    })
  }, '被拦账只用于界面统计，丢了不影响门禁判定')
}

export function revisionResult(submission, extra, defects, flow, kind = '', details = null, { saved = true } = {}) {
  // 未保存的重提不能盖掉已保存报告的签收状态。
  if (saved || !flow.review) {
    recordAutoBlockers(flow, defects)
    recordArtifactBlocked(flow, defects, kind, details)
  }
  // 被拦账：这一份产物没交上去，记一笔。交件成功不清账——「被拦过几次」是流程级事实。
  noteArtifactBlocked(flow, flow.stage, kind, 'needs-revision', defects)
  const payload = saved ? submissionPayload(submission) : null
  return {
    ...extra,
    decision: 'needs-revision',
    revisions: defects,
    ...(payload ? { submitted: payload } : {}),
    message: '本阶段的' + (submission.label ?? '产物') + (saved ? '已经保存，但有 ' + defects.length + ' 处自己没有站住'
      : '未保存，有 ' + defects.length + ' 处需要修正') + '，门禁没有打开：'
      + defects.map((item, index) => '（' + (index + 1) + '）' + item).join(' ')
      + (!saved && flow.review
        ? ' 这次退件已记入流程记录，已有的评审报告及其门禁状态保持原样。'
        : ' 请按上面的原因补齐后重新提交本阶段产物；不要调用 flowgate_wait 等签收。'
          + ' 这次拦截已经记进流程记录：用户可以在工作台点「' + revisionActionText(submission?.kind) + '」把原因发给你。'),
  }
}

/**
 * @param {object} [hooks] R2：{ service, sessionId }。自动通过模式要在这里当场判定，
 * 所以交件需要能拿到服务（唤醒追问、记审计事件）。不传就退化成「只开闸不放行」——
 * 只有测试里手搓调用会这样，生产调用点四个都必须传。
 */
export function submitGate(flow, kind, submission, extra, hooks = {}) {
  const files = pendingFileBlocker(flow)
  if (files) {
    blockFileSupplementGate(flow, hooks.service, hooks.sessionId)
    noteArtifactBlocked(flow, flow.stage, submission.kind, 'halt', [files.text])
    return {
      ...extra,
      ...(submissionPayload(submission) ? { submitted: submissionPayload(submission) } : {}),
      decision: 'halt',
      ...(flow.gateMode === 'auto' ? { waitReason: 'auto-blocked' } : {}),
      blockers: [files.text],
      nextSteps: [files.step],
      willWake: false,
      message: '开发摘要已保存，门禁未打开。' + files.text + files.step,
    }
  }
  clearFileSupplementDiagnostic(flow)
  // 交件先问一遍「这份产物自己站不站得住」：签收侧会拦下的东西，交件时就得说出来。
  // 以前这里不问，于是交件回 submitted、用户一点按钮才 409——Agent 以为门禁开了，
  // 用户看着一个点不动的按钮，两边都卡着，而 Agent 手里没有任何可执行的线索（N10）。
  //
  // 两件事刻意不做：
  // 1）不回滚落盘。报告留在盘上，用户和 Agent 才看得到「具体哪一条没核实」；
  //    回滚会把证据一起删掉，Agent 反而失去补证据的依据。
  // 2）不 markGateRequested。门禁没开，界面上就不会出现那个点不动的按钮——
  //    「交了但签不了」和「还没交」在界面上本来就该长得不一样。
  const defects = artifactDefects(flow, flow.stage)
  if (defects.length) {
    // N12：这一份不登记门禁，可上一张闸可能还开着——先交成功过、随后又被换成了有缺陷的版本。
    // 不收尾，界面会按「门禁已开」把按钮点亮，用户点下去才撞上 409，正是 N12 的原始形态。
    // 「被拦下的产物」与「门禁还开着」必须互斥：两者同时为真时，界面说的每句话都是错的。
    const stale = gateRequestOf(flow.stages[flow.stage])
    if (stale && !stale.endedAt) endGateRequest(flow, 'blocked', stale.id)
    // 自动模式下「为什么这次没自动过」要有答案，和 awaitGate 里停下来时写的那份同形：
    // 界面上两句问的是同一件事，不能一处有记录一处是空白。
    // R17：第 5 参是「被拦下的是哪一份产物」，不是门禁种类——传错会让界面把 S2 的
    // 开发交付念成「请评审补证据后重提」，而那个位置根本没有这个按钮。
    return revisionResult(submission, extra, defects, flow, submission.kind, artifactDefectDetails(flow, flow.stage))
  }
  // 交件成功就清掉上一轮「被拦下」的记录：界面不能同时显示
  // 「报告被拦下」和「门禁已经打开」两种互相矛盾的状态。
  clearArtifactBlocked(flow)
  const payload = submissionPayload(submission)
  const request = markGateRequested(flow, kind, { submitted: payload })
  const label = submission.label ?? '产物'
  const savedLine = '本阶段的' + label + '已经提交并保存（id ' + (submission.id || '无') + '）。'
  const base = {
    ...extra,
    ...(payload ? { submitted: payload } : {}),
    ...(request?.id ? { gateId: request.id } : {}),
  }

  // R2：自动通过模式的判定必须发生在交件这一刻。
  //
  // 以前它只写在 awaitGate 里，而 awaitGate 是 flowgate_wait 才走的路。于是交件只能
  // 回一句「门禁已经打开」：auto 档的用户什么都没看到，Agent 却去等一个不会由人点的
  // 按钮；真正的放行要拖到下一次工具调用，那段时间里界面的中断判据（请求已登记、
  // 没有等待器）还会把「自动放行」念成「等待已中断」。
  // 放行与拦下两种结果在这里给全，Agent 一次调用就知道下一步该干什么。
  if (flow.gateMode === 'auto' && hooks.service) {
    const outcome = autoDecide(hooks.service, flow, hooks.sessionId, kind, flow.stage, request)
    if (outcome.receipt) {
      const receipt = outcome.receipt
      // 判据跟着消息走：Agent 在交件这一刻就能看到「系统凭什么放行」，
      // 不必等到事后去翻流程记录，也免得它以为这一关被跳过了。
      const judgedChecks = (Array.isArray(outcome.checks) ? outcome.checks : []).filter(Boolean)
      const overrides = receipt.stage === 'S4' && reviewOverridesOf(flow)
      const resultText = overrides ? terminalReceiptMessage(flow, receipt.decision, overrides)
        : (TERMINAL_LABEL[receipt.next] ?? (STAGE_LABEL[receipt.next] ? '现在在 ' + receipt.next : '终态未知')) + '。'
      return {
        ...base,
        // 与用户亲手点按钮拿到的回执同一个值：Agent 不需要学第二种「通过」。
        decision: receipt.decision,
        ...(receipt.next ? { next: receipt.next } : {}),
        // S1 的回执带着冻结结果：放行之后 scope 已经冻结，这里不能继续回 frozen=false。
        ...(receipt.frozen === undefined ? {} : { frozen: receipt.frozen }),
        ...(receipt.preset ? { preset: receipt.preset } : {}),
        autoPassed: true,
        ...(receipt.alignment ? { alignment: receipt.alignment } : {}),
        message: savedLine + '门禁模式是自动通过，这一关没有阻塞项，已经当场放行：'
          + resultText
          + (TERMINAL_LABEL[receipt.next]
            ? '流程已经结束，没有下一阶段的工作，不要再调用 flowgate_wait。'
            : '不要再调用 flowgate_wait——这里没有人在点按钮，直接开始当前阶段的工作。')
          + '这次放行是系统按规则判的，判据是：\n- ' + judgedChecks.join('\n- ')
          + '\n用户没有看过这一关，流程记录里会标明来源。'
          + alignmentReceiptNote(receipt.alignment),
      }
    }
    const auto = gateAutoBlockedPayload(outcome.autoBlocked, submission)
    return {
      ...base,
      // 与 flowgate_wait 的阻塞返回同形：Agent 不必分辨消息是从哪个入口来的。
      decision: 'halt',
      waitReason: auto.waitReason,
      willWake: false,
      blockers: auto.blockers,
      // 每一条阻塞项配一句能照做的下一步：动作只写在 message 里，Agent 就得先读散文再
      // 自己拆句——它多数时候不会拆，只会照着最后一句「重新交件」再撞一次同样的墙。
      nextSteps: auto.nextSteps,
      message: savedLine + auto.note,
    }
  }

  return {
    ...base,
    decision: 'submitted',
    message:
      savedLine +
      '门禁已经打开，用户现在就能在工作台点按钮。' +
      '接下来调用 flowgate_wait 等签收：不要重复提交这份产物，也不要先做下一阶段的工作——' +
      '用户点完按钮，结果会由 flowgate_wait 带回来。',
  }
}

/**
 * 缺口签署凭据的校验。返回签署来源；没有合法凭据就拒绝。
 *
 * 只认「服务端渲染过的那份视图」：门禁号、报告号、缺口集合三者都对得上才算数。
 * 缺口清单从当前账本重算而不是信凭据里的，多一条少一条都会让旧凭据作废。
 * 这条判断不扩大任何权限——它只决定这次「接受缺口」是不是有人真的看到过（G59）。
 */
function gapSignatureSource(service, flow, options) {
  const ledger = acceptanceOf(flow)
  const closure = closureDecisionOf(flow, ledger)
  const gaps = evidenceStateOf(flow, ledger).filter((item) => item.status === 'missing').map((item) => item.id)
  // 没有缺口就没有要签的东西：只有未通过要点（缺口集合为空）时不该要求票据。
  if (!closure.requiresUncovered || gaps.length === 0) return 'workbench'
  const ticket = readGapTicket(service?.gapTicketKey, options.gapTicket)
  // R15：漏带字段与凭据真的失效是两件事。先说漏带——那种情况下票本身没问题，
  // 去核对「门禁换没换」只会把人带偏（B29 实测：报「门禁已经换过一轮」而其实是从没带过）。
  if (options.gateId == null) {
    throw new Error('接受缺口需要工作台签发的确认凭据。这次确认没有带门禁号（gateId）：'
      + '请把工作台视图里这一场的门禁号原样带上再确认。')
  }
  const binding = { gateId: options.gateId ?? null, testId: closure.testId, gaps }
  if (gapTicketMatches(ticket, binding)) return 'workbench'
  // R15：三种失效（门禁换了 / 报告更新了 / 缺口清单变了）要分开说。
  // 以前一句「请刷新工作台后重新点」把三件事说成一件，调用方只能挨个试。
  throw new Error('接受缺口需要工作台签发的确认凭据。' + gapTicketProblem(ticket, binding))
}

function manualSignoffOptions(service, flow, options) {
  const snapshot = currentSnapshot(flow)
  const closure = closureDecisionOf(flow, acceptanceOf(flow, snapshot))
  const pending = closure.unsignedManual
  if (!pending.length) return options
  const request = gateRequestOf(flow.stages.S4)
  const ticket = readGapTicket(service?.gapTicketKey, options.manualSignoffTicket)
  if (!snapshot.complete || !request?.id || options.gateId !== request.id || !ticket
    || ticket.gateId !== request.id || ticket.testId !== closure.testId
    || ticket.manual?.flowId !== flow.id || ticket.manual.snapshotId !== snapshot.id
    || JSON.stringify(ticket.gaps) !== JSON.stringify([...pending].sort())) {
    throw new Error('人工核验需要当前工作台确认凭据，请刷新后重新核对。')
  }
  const acs = options.manualAcs
  if (!Array.isArray(acs) || acs.some((id) => !pending.includes(id)) || new Set(acs).size !== acs.length) {
    throw new Error('人工核验确认项与当前报告不一致，请重新核对。')
  }
  return { ...options, manualSignoff: { reportId: closure.testId, snapshotId: snapshot.id, acs: [...acs], by: 'user', at: nowIso() } }
}

function applyGatePass(flow, decision, options, recordEvent) {
  const validation = gateValidation(flow, decision, options)
  // 结项证据要用这次 S4 决定算出的账本；账本只在 S4 块里，先接出来，
  // 等 finished / closure 都设好之后再组装（见下方 next === null 分支）。
  let terminalLedger = null
  if (flow.stage === 'S4') {
    const snapshot = validation?.snapshot ?? currentSnapshot(flow)
    const ledger = validation?.ledger ?? acceptanceOf(flow, snapshot)
    const status = decision === 'skip' ? 'skipped' : validation.kind === 'accepted_with_gaps' ? 'accepted-with-gaps' : 'passed'
    // signature 由服务端判定、不由调用方自报：只有持有本实例签发凭据的请求才记 workbench。
    // 它决定回执与报告里那句「用户已明确接受」能不能说出口（E2E-05）。
    const signature = status === 'accepted-with-gaps' ? options.gapSignature : null
    flow.acceptanceDecision = { status, testId: validation.testId, version: snapshot.id, counts: ledger.counts, unpassedPoints: validation?.unpassedPoints ?? 0, pointCounts: validation?.pointCounts ?? countPointResults([]), note: clampText(options.acceptanceNote ?? options.note, 2000), ...(signature ? { signature } : {}), ...(validation.uncoveredReasons.length ? { uncoveredReasons: validation.uncoveredReasons } : {}), at: nowIso() }
    if (decision === 'pass' && options.manualSignoff?.acs.length) {
      flow.manualSignoff = options.manualSignoff
      flow.acceptanceDecision.manualSignoff = flow.manualSignoff
    }
    if (validation.unsignedManual.length) flow.acceptanceDecision.unsignedManual = validation.unsignedManual
    terminalLedger = ledger
    recordEvent({ event: EVENT.acceptance_decided, detail: flow.acceptanceDecision })
  }
  const stage = flow.stage
  const record = flow.stages[stage]
  const decidedAt = nowIso()
  // 带缺口结束不是「通过」：阶段记录、审计事件、流程结束方式必须三处同口径。
  // 否则界面读 gate === 'passed' 就会把一个有未覆盖项的流程显示成「已完成」。
  const gapsAccepted = decision !== 'skip' && flow.stage === 'S4' && flow.acceptanceDecision?.status === 'accepted-with-gaps'
  if (decision === 'skip') {
    if (canSkipReviewWithoutReport(flow)) flow.snapshot = validation.snapshot
    record.status = 'skipped_by_user'
    record.skipped = true
    record.gate = 'skipped'
  } else if (gapsAccepted) {
    record.status = 'accepted_with_gaps'
    record.gate = 'accepted_with_gaps'
    record.gapAcceptance = {
      ...(flow.acceptanceDecision.note ? { note: flow.acceptanceDecision.note } : {}),
      counts: flow.acceptanceDecision.counts,
      pointCounts: flow.acceptanceDecision.pointCounts,
      version: flow.acceptanceDecision.version,
      at: flow.acceptanceDecision.at,
    }
  } else {
    record.status = 'passed'
    record.gate = 'passed'
  }
  if (decision === 'accept-risk') {
    record.status = 'accepted_with_risk'
    record.gate = 'risk_accepted'
    const reason = reviewOverrideReason(options.riskReason)
    const { version, reviewId, blocking } = validation.reviewOverrides
    record.riskAcceptance = { ...(reason ? { reason } : {}), version, reviewId, blocking, at: decidedAt }
  } else if (decision === 'accept-advisories') {
    const ids = validation.advisoryIds
    const at = nowIso()
    record.status = 'accepted_with_advisories'
    record.gate = 'advisories_accepted'
    record.advisoryAcceptance = { reviewId: flow.review.id, advisoryIds: ids, version: validation.snapshot.id, at }
    flow.findings = waiveFindings(flow.findings, ids, { at })
    flow.waivers = [...(flow.waivers ?? []), { at, by: 'user', ids, note: null, reviewId: flow.review.id }]
    flow.reviewQuality = { round: flow.reviewRound, ...ledgerSummary(flow.findings) }
    record.waived = ids
  }
  record.decidedAt = decidedAt
  if (stage === 'S3' && validation?.reviewOverrides) {
    const reason = record.riskAcceptance?.reason
    record.reviewOverrides = { ...validation.reviewOverrides, at: decidedAt, ...(reason ? { reason } : {}) }
  }
  const next = NEXT_STAGE[stage]
  const eventType = decision === 'skip' ? EVENT.gate_skipped
    : decision === 'accept-risk' ? EVENT.gate_risk_accepted
      : decision === 'accept-advisories' ? EVENT.gate_advisories_accepted
        : gapsAccepted ? EVENT.gate_accepted_with_gaps
          : EVENT.gate_passed
  const eventDetail = decision === 'accept-risk' ? { stage, ...record.riskAcceptance, overrides: record.reviewOverrides }
    : stage === 'S3' && decision === 'skip' ? { stage, overrides: record.reviewOverrides }
      : decision === 'accept-advisories' ? { stage, ...record.advisoryAcceptance }
        : gapsAccepted ? { stage, ...record.gapAcceptance }
          : { stage }
  recordEvent({ event: eventType, detail: eventDetail })
  if (next === null) {
    flow.finished = true
    releaseScope(flow, 'finished')
    // 结束方式单独存一份：acceptanceDecision 只描述 S4 那次决定，
    // 而「这条流程到底怎么收尾的」是给汇总、列表和对外状态用的。
    flow.closure = {
      kind: decision === 'skip' ? 'skipped' : validation.kind,
      testId: validation.testId,
      ...(decision === 'skip' ? {} : {
        counts: flow.acceptanceDecision?.counts ?? null,
        pointCounts: flow.acceptanceDecision?.pointCounts ?? null,
        ...(flow.acceptanceDecision?.note ? { note: flow.acceptanceDecision.note } : {}),
      }),
      at: nowIso(),
    }
    // 证据正文与 finished / closure 同一次事务落盘：这里已经是终态，
    // buildTerminalEvidence 的「只有已结项流程可以归档证据」校验才过得去。
    captureTerminalEvidence(flow, terminalLedger ?? undefined)
    recordEvent({ event: EVENT.flow_finished, detail: { skipped: skippedCount(flow), closure: flow.closure.kind, testId: flow.closure.testId, ...(flow.closure.counts ? { counts: flow.closure.counts, pointCounts: flow.closure.pointCounts } : {}) } })
  } else {
    flow.stage = next
    flow.stages[next].status = 'active'
    // 读取痕迹只属于一轮评审：进入 S3 就是新一轮，上一轮的放行回执不能替这一轮免检（G63）。
    // 但「上一轮读过、这一轮没读」是要说清的一件事（G68）：清空前留一份快照，
    // 交件被拦时才分得清「从来没读」与「只是没在这一轮读」。
    if (next === 'S3') {
      flow.reviewReadsPrev = Array.isArray(flow.reviewReads) ? [...flow.reviewReads] : []
      flow.reviewReads = []
      flow.reviewReadMisses = []
    }
  }
  // 门禁过了，上一轮「被拦下」的记录就该消失：它描述的是「这份产物还签不了」，
  // 现在签了，留着只会让界面显示一条已经过期的原因（N11）。
  clearGateDiagnostics(flow)
  flow.grill.pending = null
}

export function passGate(flow, decision, options = {}) {
  const context = gateReceiptContext(flow)
  commitGateDecision(flow, (next, record) => {
    if (options.auto) recordAutoPass(next, record, options.autoChecks)
    applyGatePass(next, decision, options, record)
    saveGateReceipt(next, context, decision, options)
    options.onCommit?.(next)
  })
  abortChildRun(flow)
}

function commitGateDecision(flow, mutate) {
  // R2：门禁决定写不进库，与 scope 写不进是同一种事故——流程已经不能继续，
  // 必须当场停下来。commitStrict 抛 storage-failed，pauseAfterStorageFailure 接住后
  // 把流程置为暂停并说明原因；以前这里抛的是不带码的普通 Error，写盘失败只回一句 409，
  // 流程继续带着「内存里过了、盘上没过」的状态往下跑。
  commitStrict(flow, mutate, '门禁决定')
}

export function scopeRiskMessage(risk) {
  const acs = (risk.acs ?? []).filter(Boolean).join('、')
  return risk.message + (acs ? '（' + acs + '）' : '')
}

function frozenScopeDocument(pendingScope, { frozenAt, skipped, scopeRisks }) {
  // 批准或跳过都会冻结 scope：跳过只影响对齐确认，不影响 scope 的冻结。
  // 这里构造的是落盘形态：scope.json 是给人看的凭据，含冻结时刻与接受缺口的时刻。
  // 进指纹的条款由 frozenTermsOf 剥掉这些时间戳与格式位，见下方 flow.scope 赋值。
  return {
    version: 1,
    frozen_at: frozenAt,
    // 托管格式标记：落盘文件从此有「我是凭据」的自觉。刻意不写旧格式兼容分支——
    // 一份没有这一位的文件属于改造之前的留档，把它当成托管凭据等于替用户补签一次字。
    warded: true,
    // 解除托管是两个时刻字段：什么时候解除、为什么。条款一个字都不删，解除是盖章不是撕掉。
    released_at: null,
    release_reason: null,
    // PRD 4.1.2：跳过对齐确认也冻结 scope，但在落盘文件里留下这件事的痕迹。
    scope_frozen_without_doc_approval: skipped,
    in_scope: {
      files_expected_to_change: pendingScope.files_expected_to_change,
      // 命令清单是 scope 的一部分：用户批准的是「这些文件 + 这些命令」。
      commands: pendingScope.commands ?? [],
      // 功能清单随 scope 一起冻结：评审要据此判「这条发现算不算本次范围内」，结项后也要能回答「当初答应做成哪几件事」。
      features: pendingScope.features ?? [],
      // 影响面随 scope 一起冻结：评审要拿它判断一条发现是否落在本次开发范围内。
      shared_contracts: pendingScope.shared_contracts ?? [],
    },
    out_of_scope_explicitly: pendingScope.out_of_scope_explicitly ?? [],
    acceptance_criteria: pendingScope.acceptance_criteria ?? [],
    // 缺口是用户明确接受的例外：随冻结凭据一起落盘，事后能追溯当时接受了什么、为什么。
    ...(scopeRisks ? { scope_risks: scopeRisks } : {}),
  }
}

/** 指纹算不出来就算了：归档记的是「盘上原来是什么」，不该因为算不出指纹就不留档。 */
function digestOfWard(doc) {
  try { return wardDigest(doc) } catch { return null }
}

/**
 * 退回 S1 之后补做一件事：把盘上那份凭据作废。
 *
 * 为什么不在 rollbackTo 里直接做：四条退回入口都包在 commitFlowChange 事务里，事务可能
 * 失败（快照超限、写盘被拒）。先作废凭据再失败，用户会停在「流程还在 S2、界面一切正常」
 * 的状态上，手里那份凭据却已经作废——守卫读到它就拒绝，用户却看不出为什么。
 * 所以盖章只在事务提交成功后调用；它幂等，重复调用保留第一次的作废时刻（lib/ward.js 的 releaseWard）。
 *
 * 作废前先归档：此刻它还是有效的（released_at 为空），归档下来的才是「上一版批过什么」；
 * 盖上章再归档，记的就是同一份内容加一枚马克后章，历史里会多出一条没人批过的版本。
 */
export function settleReopenedWard(flow) {
  // 退回 S2 是重做，不是重批：凭据继续有效，一个字都不该动。
  // 守卫放在函数里而不是四个调用点各写一遍——少一处判断就少一次「某个入口忘了写」。
  if (flow.stage !== 'S1' || flow.scope?.frozen) return { ok: true, skipped: 'not-reopened' }
  const read = readWard(flow.cwd)
  // 文件不在（这个目录还没批过）或读不动：没有可盖章的东西，交给判定的三种原因去解释。
  if (!read.ok) return read
  archiveWardDoc(flow, read.doc, { kind: 'reopened', digest: digestOfWard(read.doc) })
  try {
    const stamped = releaseWard(flow.cwd, { reason: 'reopened', at: nowIso() })
    if (!stamped.ok) noteWardFailure(flow, new Error(stamped.message), 'reopened')
    return stamped
  } catch (error) {
    noteWardFailure(flow, error, 'reopened')
    return { ok: false, message: String(error?.message ?? error).slice(0, 200) }
  }
}

/**
 * 冻结凭据「写成功了、状态没存上、退也退不回去」时的错误。
 *
 * 抽成单独一个函数不是为了复用，是为了能测：这条路上要同时说清三件事——
 * 哪一步没存上、盘上还留着什么、下一步做什么。埋在 catch 里测试够不到，
 * 下次改文案时也没人会发现「盘上那份没生效」这句被删掉了。
 *
 * 它必须挂 storage-failed：只有这个码会被 lib/index.js 的 pauseAfterStorageFailure
 * 接住，把流程停在原地。AggregateError 没有 code，等于在最需要暂停的时候不暂停。
 */
export function frozenScopeRestoreError(error, restoreError, scopeFile) {
  const first = String(error?.message ?? error).slice(0, 200)
  const second = String(restoreError?.error?.message ?? restoreError?.error ?? restoreError).slice(0, 200)
  const third = String(restoreError?.removeError?.message ?? restoreError?.removeError ?? '').slice(0, 200)
  const failed = new Error(
    '冻结 scope 凭据没有保存：' + first +
    '\n内存里的流程没有冻结，盘上那份 ' + WARD_FILENAME + '（' + scopeFile + '）也没能收回去：' +
    '写回原内容失败（' + second + '），删除也失败（' + third + '）。' +
    '\n它是一份没有生效过的凭据——不要按它判断这个目录的范围。' +
    '\n下一步：先确认存储可用（磁盘空间 / 权限 / 另一个宿主是否卡住），再重试这一次批准；' +
    '重试会重新生成凭据并覆盖这一份。',
  )
  failed.code = 'storage-failed'
  failed.what = '冻结 scope 凭据'
  failed.storageMessage = first
  failed.storageCode = typeof error?.storageCode === 'string' ? error.storageCode : null
  failed.cause = restoreError
  return failed
}

/**
 * 把这次写进盘、但状态没提交成功的凭据收回去。
 *
 * 两条路都要试：写回原内容是最干净的撤销；写不回去时退而删掉——盘上那份从未生效，
 * 删掉比留一份「看起来像凭据」的东西更诚实，否则下一次冻结会把它当上一版归档。
 * 两条都失败才报错：那时盘上确实躺着一份没人批准过的文件，必须写进错误里让人去处理。
 *
 * 导出是为了能直接测那两条失败分支：文件系统层面很难在一个进程里同时造出
 * 「写得进去、删不掉」，而这两支恰恰是最需要有人盯着的代码。
 */
export function rollbackScopeFile(scopeFile, previousScope) {
  try {
    if (previousScope === undefined) unlinkSync(scopeFile)
    else writeJsonAtomic(scopeFile, previousScope)
    return { ok: true, removed: false }
  } catch (error) {
    try {
      unlinkSync(scopeFile)
      return { ok: true, removed: true }
    } catch (removeError) {
      return { ok: false, error, removeError }
    }
  }
}

function commitFrozenScope(flow, makeFrozen, mutate, lastSupplement) {
  // scope.json 与状态快照分开存放；快照失败时撤销外部副本，保持原决定可重试。
  // 路径出处只有一份（lib/ward.js 的 wardFile）：写侧与读侧各拼一次 .dsh-flowgate 的下场是
  // 某天数据目录改名，一侧跟着改、另一侧继续写到旧位置，然后「写成功但读不到」。
  const scopeFile = wardFile(flow.cwd)
  // R10：读与写分开报。以前读失败会被外层 catch 包成「scope.json 无法写入」，
  // 用户照着去查目录权限，而真正的问题是那份文件本身读不动（损坏、被换成目录、超大）。
  // 这里单独说清「冻结还没开始、原文件一个字节都没动」，重试前不必担心留下半截。
  let previousScope
  try {
    previousScope = JSON.parse(readFileSync(scopeFile, 'utf8'))
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw new Error(
        'scope.json 读不出来，这次冻结没有开始（盘上那份一个字节都没动）：' +
        String(error?.message ?? error).slice(0, 120) +
        '。先确认 .dsh-flowgate 目录里那份文件能不能打开，再重试。',
      )
    }
  }
  let frozen
  try {
    frozen = makeFrozen(previousScope)
    // 覆盖之前先归档：上一版凭据即将被整份替换，而它此刻可能仍然有效。
    // 「同一份凭据被追加条款」与「上一版已作废、这是新批的一份」在历史里是两件事，
    // 用 released_at 是不是空的来分，而不是看这次是谁调的——调用点会变，凭据状态不会说谎。
    if (previousScope && typeof previousScope === 'object') {
      archiveWardDoc(flow, previousScope, {
        kind: previousScope.released_at ? 'reapproved' : 'supplement',
        digest: digestOfWard(previousScope),
      })
    }
    writeJsonAtomic(scopeFile, frozen)
  } catch (error) {
    throw new Error('scope.json 无法写入（' + String(error?.message ?? error).slice(0, 120) + '）。请检查 .dsh-flowgate 目录权限后重试。')
  }
  try {
    commitGateDecision(flow, (flow, record) => {
      flow.scope = {
        frozen: true,
        frozenAt: frozen.frozen_at,
        // 指纹只包含冻结条款，时间和界面提示留在外层。
        data: frozenTermsOf(frozen),
        withoutDocApproval: frozen.scope_frozen_without_doc_approval,
        ...(lastSupplement ? { lastSupplement } : {}),
      }
      flow.scopeReleaseReason = null
      mutate(flow, record, frozen)
    })
  } catch (error) {
    // R10：状态没存上，盘上那份这次写进去的凭据必须收回去——它是「没生效过」的一份，
    // 留着它，下一次冻结会把它当成「上一版批过什么」归档（settleReopenedWard 的 reopened 同理），
    // 历史表里就多一件没发生过的事。
    const restored = rollbackScopeFile(scopeFile, previousScope)
    if (!restored.ok) throw frozenScopeRestoreError(error, restored, scopeFile)
    // 写回原内容失败、但删掉成功了：现场比原来干净，错误照原样抛，只补一句盘上现在是什么。
    if (restored.removed) {
      error.message += '\n盘上那份没有生效过的 scope.json 已经删掉：重试会重新生成一份。'
    }
    throw error
  }
}

/**
 * 文件申请与批准使用同一条 S2 队列。manual 登记只记申请，已有写授权仍可使用。
 * auto 的 Agent 申请经过举证后直接走应用路径；切换模式本身不处理待批准申请。
 */
export function supplementScopeEntries(service, flow, sessionId, wanted, by, declared) {
  requireRunning(flow)
  if (by !== 'user' && by !== 'agent') throw new Error('无法确认文件补录的决定来源。')
  if (flow.stage !== 'S2' || !flow.scope?.frozen || !flow.scope.data) {
    throw new Error('只有开发阶段（S2）且 scope 已冻结时才能补录 scope。')
  }
  const queued = uncoveredScopeFiles(flow.scopeCycle?.pendingFiles, flow.scope.data)
  if (!queued.length) {
    throw new Error('当前没有待补的文件路径：补 scope 只能从门禁上的待补提醒进入，没有「顺手加一条」的旁路。')
  }
  const chosen = resolveChosenFiles(queued, wanted)
  const paths = chosen.map((entry) => entry.path)
  const previous = flow.scope.data
  const attestation = fileAttestationOf(previous.acceptance_criteria, paths)
  const pending = appendScopeEntries(previous, { files: paths }, flow.cwd)
  let acceptance = attestation.attested
  if (by === 'agent') {
    acceptance = requireAgentAttestation(attestation, declared, paths)
    if (flow.gateMode !== 'auto') return registerFileSupplement(flow, acceptance, queued.length)
  } else {
    // 用户批准已登记申请时，用当前冻结条款重新核对该文件登记时引用的 AC。
    const requested = chosen.filter((entry) => entry.request?.by === 'agent')
    const requestedPaths = requested.map((entry) => entry.path)
    const verified = requireAgentAttestation(attestation, requested.flatMap((entry) =>
      (Array.isArray(entry.request.acceptance) ? entry.request.acceptance : [])
        .filter((proof) => proof?.file === entry.path)), requestedPaths)
    acceptance = [...attestation.attested.filter((entry) => !requestedPaths.includes(entry.file)), ...verified]
  }
  const files = pending.files_expected_to_change.slice(previous.in_scope.files_expected_to_change.length)
  if (!files.length) {
    // 路径已在清单里（队列与清单对账没跟上）：只出队，不改 scope。
    commitFlowChange(flow, (next) => {
      next.scopeCycle.pendingFiles = uncoveredScopeFiles(next.scopeCycle.pendingFiles, next.scope.data)
        .filter((entry) => !chosen.some((one) => queuedFileKey(one) === queuedFileKey(entry)))
    })
    return { files: [], remaining: queued.length - chosen.length }
  }
  // R13：补录是唯一一条「扩大 Agent 能改的范围」的通道，事后必须能回答三件事：
  // 谁批准的（by）、什么时候批准的（at）、凭什么批准的（acceptance）。
  // 与命令侧申请单同一口径，不新造字段名。
  const lastSupplement = {
    files,
    commands: [],
    by,
    at: nowIso(),
    acceptance: acceptance.filter((entry) => files.includes(entry.file)),
  }
  const previousAt = Date.parse(flow.scope.frozenAt)
  const frozenAt = new Date(Math.max(Date.now(), Number.isFinite(previousAt) ? previousAt + 1 : 0)).toISOString()
  commitFrozenScope(flow, (stored) => frozenScopeDocument(pending, {
    frozenAt,
    skipped: previous.scope_frozen_without_doc_approval,
    scopeRisks: previous.scope_risks && {
      ...previous.scope_risks,
      at: stored?.frozen_at === flow.scope.frozenAt ? stored.scope_risks?.at : flow.doc?.decision?.at,
    },
  }), (next, record) => {
    // 补进去的路径出队；没勾选的留着，门禁上还会再问一次。
    const keys = new Set(chosen.map((entry) => queuedFileKey(entry)))
    next.scopeCycle.pendingFiles = (next.scopeCycle.pendingFiles ?? []).filter((entry) => !keys.has(queuedFileKey(entry)))
    clearFileSupplementDiagnostic(next)
    record({ event: EVENT.scope_supplemented, detail: lastSupplement })
  }, lastSupplement)
  return { files, remaining: queued.length - chosen.length, acceptance: lastSupplement.acceptance }
}

/**
 * 用户收回一条命令的授权。
 *
 * 清单只增不减的那段时间里，一条写宽的命令只能靠退回 S1 重写整份对齐确认来消掉：
 * 为了删一行，用户要重新面对整份条款、Agent 要重写文档。这里把「删」拆出来。
 *
 * 判据不交给申请方：只有「没有任何验收标准依赖它」的命令可以收回，这个结论由
 * commandOwnersOf 按冻结 scope 里的验收标准自己算，与 fileAttestationOf 同一规矩。
 *
 * 不退回 S1：条款确实变了，但方向是收回授权，不是扩大范围。退回 S1 会把
 * S2/S3/S4 的产物一起作废，而收回授权对它们没有任何影响——多授权一条命令能跑
 * 任意脚本，少授权一条只是少一条路。
 */
export function trimScopeCommands(service, flow, sessionId, wanted, by = 'user') {
  requireRunning(flow)
  if (!flow.scope?.frozen || !flow.scope.data) {
    // 退回 S1 时 scope 会解冻，而缺口文案又写着「或者从清单里去掉」——
    // 以前这里直接抛「scope 还没冻结」，等于提示指的路自己走不通（G69）。
    // 解冻态能收的是待批准的草稿清单：那本来就是这一轮要批准的东西。
    return trimDraftCommands(flow, wanted, by)
  }
  const previous = flow.scope.data
  const commands = Array.isArray(previous.in_scope?.commands) ? previous.in_scope.commands.slice() : []
  if (!commands.length) throw new Error('冻结的 scope 里没有命令，没有可收回的东西。')
  const chosen = resolveTrimCommands(commands, wanted)
  const blocked = []
  for (const command of chosen) {
    const owners = commandOwnersOf(previous.acceptance_criteria, command)
    if (owners.length) blocked.push('· ' + command + '：' + owners.join('、') + ' 靠它产出证据')
  }
  if (blocked.length) {
    throw new Error(
      '这几条命令不能收回：\n' + blocked.join('\n') + '\n' +
      '删掉它们，S4 就没有实测输出可归档，那条验收标准会变成一次没有证据的通过。' +
      '要收回，先把验收标准里的 verification.commands 改掉——那是需求变更，本来就该回 S1。',
    )
  }
  const remaining = commands.filter((command) => !chosen.includes(command))
  const previousAt = Date.parse(flow.scope.frozenAt)
  const frozenAt = new Date(Math.max(Date.now(), Number.isFinite(previousAt) ? previousAt + 1 : 0)).toISOString()
  const pending = {
    files_expected_to_change: Array.isArray(previous.in_scope?.files_expected_to_change) ? previous.in_scope.files_expected_to_change : [],
    commands: remaining,
    features: Array.isArray(previous.in_scope?.features) ? previous.in_scope.features : [],
    shared_contracts: Array.isArray(previous.in_scope?.shared_contracts) ? previous.in_scope.shared_contracts : [],
    out_of_scope_explicitly: Array.isArray(previous.out_of_scope_explicitly) ? previous.out_of_scope_explicitly : [],
    acceptance_criteria: Array.isArray(previous.acceptance_criteria) ? previous.acceptance_criteria : [],
  }
  commitFrozenScope(flow, (stored) => frozenScopeDocument(pending, {
    frozenAt,
    skipped: previous.scope_frozen_without_doc_approval,
    scopeRisks: previous.scope_risks && {
      ...previous.scope_risks,
      at: stored?.frozen_at === flow.scope.frozenAt ? stored.scope_risks?.at : flow.doc?.decision?.at,
    },
  }), (next, record) => {
    // 收回的命令若还挂在补录申请单上，一起摘掉：留着它，下一次批准会报
    // 「补进来的命令不见了」——那条缺口是给「申请过、后来又反悔」用的；
    // 这里不是反悔，是用户把这条授权收了回去。
    next.scopeCycle.requests = (next.scopeCycle.requests ?? [])
      .filter((entry) => !chosen.some((command) => sameScopeCommand(entry?.entry, command)))
    next.scopeCycle.pendingCommands = (next.scopeCycle.pendingCommands ?? [])
      .filter((entry) => !chosen.some((command) => sameScopeCommand(entry?.command, command)))
    record({ event: EVENT.scope_command_trimmed, detail: { commands: chosen, by, remaining: remaining.length } })
  })
  return { commands: chosen, remaining }
}

/**
 * 收回还没冻结的草稿清单里的命令（G69）。
 *
 * 与冻结态收回同一条边界：被验收标准引用的命令不能删——删了 S4 就没有实测输出可归档。
 * 差别只在落地位置：冻结态要重写凭据文件，这里改的是 scopeCycle.draft，
 * 也就是用户下一步要批准的那份清单。
 */
function trimDraftCommands(flow, wanted, by) {
  const draft = flow.scopeCycle?.draft
  if (!draft) throw new Error('当前没有待批准的 scope 草稿：没有可收回的命令。')
  const commands = Array.isArray(draft.commands) ? draft.commands.slice() : []
  if (!commands.length) throw new Error('待批准的 scope 里没有命令，没有可收回的东西。')
  const chosen = resolveTrimCommands(commands, wanted)
  const blocked = []
  for (const command of chosen) {
    const owners = commandOwnersOf(draft.acceptance_criteria, command)
    if (owners.length) blocked.push('· ' + command + '：' + owners.join('、') + ' 靠它产出证据')
  }
  if (blocked.length) {
    throw new Error(
      '这几条命令不能收回：\n' + blocked.join('\n') + '\n' +
      '删掉它们，S4 就没有实测输出可归档，那条验收标准会变成一次没有证据的通过。' +
      '要收回，先把验收标准里的 verification.commands 改掉。',
    )
  }
  const remaining = commands.filter((command) => !chosen.includes(command))
  const result = commitFlowChange(flow, (next, record) => {
    const current = Array.isArray(next.scopeCycle?.draft?.commands) ? next.scopeCycle.draft.commands : []
    next.scopeCycle.draft = { ...next.scopeCycle.draft, commands: current.filter((command) => !chosen.includes(command)) }
    // 与冻结态收回一样：命令走了，申请单与待补队列里的同名项一起摘掉，
    // 否则下一轮体检还会拿它报缺口。
    next.scopeCycle.requests = (next.scopeCycle.requests ?? [])
      .filter((entry) => !chosen.some((command) => sameScopeCommand(entry?.entry, command)))
    next.scopeCycle.pendingCommands = (next.scopeCycle.pendingCommands ?? [])
      .filter((entry) => !chosen.some((command) => sameScopeCommand(entry?.command, command)))
    // 缺口不在这里重算：批准时 decideDoc 会按新清单重新体检（那份结论才算数），
    // 这里重算反而要再造一份 project 上下文，两处口径容易分叉。
    record({ event: EVENT.scope_command_trimmed, detail: {
      commands: chosen,
      by,
      remaining: next.scopeCycle.draft.commands.length,
      stage: next.stage,
      frozen: false,
    } })
    return { commands: chosen, remaining: next.scopeCycle.draft.commands.length }
  })
  if (!result.ok) throw new Error(result.message)
  return result.value
}

function resolveTrimCommands(commands, wanted) {
  if (wanted == null) return commands.slice()
  if (!Array.isArray(wanted) || !wanted.length) throw new Error('至少要收回一条命令。')
  const chosen = new Set()
  for (const text of wanted) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('要收回的命令格式无效。')
    const label = text.trim()
    const matches = commands.filter((entry) => sameScopeCommand(entry, label))
    if (matches.length !== 1) throw new Error('请选择命令清单里可唯一识别的命令：' + label + '。')
    chosen.add(matches[0])
  }
  return [...chosen]
}

// 「同一条命令」按命令本体 + 执行目录比：清单里存的是 `npm run build [packages/web]`，
// 界面传回来的可能是剥掉后缀的原文，也可能是带后缀的条目。
function sameScopeCommand(left, right) {
  const a = parseScopeCommand(typeof left === 'string' ? left : '')
  const b = parseScopeCommand(typeof right === 'string' ? right : '')
  if (!a || !b) return normalizeCommand(String(left ?? '')) === normalizeCommand(String(right ?? ''))
  return a.dir === b.dir && normalizeCommand(a.command) === normalizeCommand(b.command)
}

// 这条清单命令被哪几条验收标准引用着。方向与 scopeOwnership 一致：
// commandCoveredBy(某条 AC 声明的命令, 清单条目)。
function commandOwnersOf(criteria, command) {
  const owners = []
  for (const item of Array.isArray(criteria) ? criteria : []) {
    const declared = item?.verification?.commands ?? item?.commands
    if (!Array.isArray(declared) || !declared.length) continue
    if (commandCoveredBy(declared.map((entry) => String(entry ?? '')).filter(Boolean), command)) {
      owners.push(String(item?.id ?? '（未编号的验收标准）'))
    }
  }
  return owners
}

/** 用当前冻结的 AC 逐文件核对声明，只有匹配的依据会写进申请和批准记录。 */
function requireAgentAttestation(attestation, declared, paths) {
  const inputs = Array.isArray(declared) ? declared : []
  // 字符串 AC id 是公用候选；{ file, acs } 中的 AC 只归属于同一个文件。
  const common = inputs.flatMap((item) => Array.isArray(item) ? item : typeof item === 'string' ? [item] : [])
  const problems = []
  const acceptance = []
  for (const file of paths) {
    const ids = [...common, ...inputs.flatMap((item) => item?.file === file && Array.isArray(item.acs) ? item.acs : [])]
    const declaredAcs = new Set(ids.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()))
    const hit = attestation.attested.find((entry) => entry.file === file)
    const acs = hit?.acs.filter((id) => declaredAcs.has(id)) ?? []
    if (acs.length) {
      acceptance.push({ file, acs })
    } else if (!hit) {
      problems.push('· ' + file + '：没有任何一条已冻结的验收标准声明要改它')
    } else {
      problems.push('· ' + file + '：你点名的是 ' + ([...declaredAcs].join('、') || '（一条都没有）')
        + '，能作证的是 ' + hit.acs.join('、'))
    }
  }
  if (!problems.length) return acceptance
  throw new Error('文件补录的举证与已冻结的验收标准对不上：\n' + problems.join('\n') + '\n请核对 verification.files 或 verification.procedure，并在 acceptance 中给出对应 AC。也可以由用户在门禁上点「补进 scope」。')
}

function blockFileSupplementGate(flow, service, sessionId) {
  const blocker = pendingFileBlocker(flow)
  const request = gateRequestOf(flow.stages.S2)
  if (request && !request.endedAt) {
    endGateRequest(flow, 'blocked', request.id)
    service?.gates.notify(sessionId, { type: 'signal', signal: 'files-decided' }, 'gate')
  }
  if (flow.gateMode === 'auto') {
    applyBestEffort(flow, (next, record) => {
      next.gateBlockers = {
        stage: 'S2', round: stageRoundOf(next), items: [blocker.text], nextSteps: [blocker.step], fileSupplement: true,
      }
      record({ event: EVENT.gate_auto_blocked, detail: { stage: 'S2', items: [blocker.text], pending: 0 } })
    }, '待补文件门禁诊断')
  }
}

function clearFileSupplementDiagnostic(flow) {
  if (flow.gateBlockers?.fileSupplement) flow.gateBlockers = null
}

function registerFileSupplement(flow, acceptance, remaining) {
  const proofs = new Map(acceptance.map((entry) => [entry.file, entry]))
  const changed = uncoveredScopeFiles(flow.scopeCycle.pendingFiles, flow.scope.data).filter((entry) => {
    const proof = proofs.get(entry.path)
    return proof && (entry.request?.by !== 'agent' || JSON.stringify(entry.request.acceptance) !== JSON.stringify([proof]))
  }).map((entry) => entry.path)
  const result = { files: [], requested: [...proofs.keys()], remaining, changed: Boolean(changed.length) }
  if (!changed.length) return result
  const at = nowIso()
  commitStrict(flow, (next, record) => {
    next.scopeCycle.pendingFiles = next.scopeCycle.pendingFiles.map((entry) => changed.includes(entry.path)
      ? { ...entry, request: { by: 'agent', acceptance: [proofs.get(entry.path)], at } }
      : entry)
    record({ event: EVENT.scope_file_supplement_requested, detail: {
      files: changed, by: 'agent', acceptance: changed.map((file) => proofs.get(file)), at,
    } })
  }, '登记文件补录申请')
  return result
}

/**
 * 「不补」：用户看过了，明确不授权这些路径（R11）。
 *
 * 不补 ≠ 放行：写入照样被拒，只是不再重复入队——同一个问题每关问一遍比不修更烦。
 */
export function declineScopeFiles(service, flow, sessionId, wanted, by = 'user') {
  const result = commitFlowChange(flow, (next, record) => {
    if (next.finished) throw new Error('流程已经结束，不需要再处理待补文件。')
    const queued = uncoveredScopeFiles(next.scopeCycle?.pendingFiles, next.scope?.data)
    if (!queued.length) throw new Error('当前没有待补的文件路径。')
    const selected = resolveChosenFiles(queued, wanted)
    if (!Array.isArray(next.scopeCycle.declinedFiles)) next.scopeCycle.declinedFiles = []
    for (const entry of selected) {
      if (next.scopeCycle.declinedFiles.some((item) => queuedFileKey(item) === queuedFileKey(entry))) continue
      next.scopeCycle.declinedFiles.push({ ...entry, stage: next.stage, at: Date.now(), by })
    }
    const chosen = selected.map((entry) => entry.path)
    next.scopeCycle.pendingFiles = queued.filter((entry) => !selected.includes(entry))
    clearFileSupplementDiagnostic(next)
    record({ event: EVENT.scope_file_gap_decided, detail: {
      choice: 'decline',
      files: chosen,
      stage: next.stage,
      by,
    } })
    return { declined: chosen, remaining: next.scopeCycle.pendingFiles.length }
  })
  if (!result.ok) throw new Error(result.message)
  const declinedWake = { type: 'signal', signal: 'files-decided', ...result.value }
  for (const target of ['gate', 'doc']) service.gates.notify(sessionId, declinedWake, target)
  return result.value
}

/** 每个 selectionKey 精确解析为一项。 */
function resolveChosenFiles(queued, wanted) {
  if (wanted === undefined) return queued.slice()
  if (!Array.isArray(wanted) || !wanted.length || wanted.some((key) => typeof key !== 'string' || !key.trim())) {
    throw new Error('请明确选择待补文件。')
  }
  const selected = new Set()
  for (const key of wanted) {
    const matches = queued.filter((entry) => queuedFileKey(entry) === key)
    if (matches.length > 1) throw new Error('待补路径有歧义：' + key + '。请刷新列表后用 selectionKey 选择。')
    if (!matches.length) throw new Error('不在待补清单里：' + key + '。请用 selectionKey 选择真实被拒的路径。')
    selected.add(matches[0])
  }
  return [...selected]
}

/**
 * R19：自动放行留下逐条判据。
 *
 * 以前这里只记 { at, round, snapshot }——快照回答「按哪份代码放行的」，
 * 不回答「凭什么放行」。四关的 snapshot 还是同一个哈希，事后读起来等于
 * 一句「系统看过」。checks 是当时真正核过的那几条（见 flow.js 的 autoPassChecks），
 * 逐条可对账本、对报告、对 scope；事件里也留一份，避免只存在于内存快照。
 */
function recordAutoPass(flow, record, checks) {
  const judged = checks
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean)
  flow.autoPassed = { ...(flow.autoPassed ?? {}), [flow.stage]: { at: nowIso(), round: stageRoundOf(flow), snapshot: currentSnapshot(flow).id, checks: judged } }
  flow.gateBlockers = null
  record({ event: EVENT.gate_auto_passed, detail: { stage: flow.stage, checks: judged } })
}

/**
 * 评审发现里落在冻结 scope 之外的那些。
 * 升档回退时用它决定回退深度：scope 外的发现重做 S2 也修不了（D4）。
 */
export function reviewFindingsOutsideScope(flow) {
  const angles = flow.review?.angles ?? []
  const allowed = flow.scope?.data?.in_scope?.files_expected_to_change ?? []
  const normalizedAllowed = allowed.map((entry) => normalizeTarget(flow.cwd, entry))
  const outside = []
  for (const angle of angles) {
    for (const finding of angle?.findings ?? []) {
      if (finding?.severity === 'MINOR' || finding?.unverified === true) continue
      if (!finding?.file) continue
      const normalized = normalizeTarget(flow.cwd, finding.file)
      if (!normalizedAllowed.includes(normalized)) {
        outside.push({ file: finding.file, severity: finding.severity, angle: angle?.name ?? angle?.id })
      }
    }
  }
  return outside
}

/** 冻结 scope 里声明的验收标准 id 集合（归一后）：评审发现的唯一归属依据。 */
export function acceptanceIds(flow) {
  const criteria = flow.scope?.data?.acceptance_criteria ?? []
  return new Set(
    criteria.map((item) => normalizeAc(item?.id)).filter(Boolean),
  )
}

/**
 * 给一条评审发现定归属：挂在哪条验收标准上、文件是否在冻结 scope 内、算不算阻塞项。
 *
 * 只有「挂在已声明的验收标准上 + 文件在 scope 内 + 不是 MINOR」的发现才进重做清单。
 * 对不上验收标准的发现仍然展示，但降级成建议：没有验收标准的发现既证明不了是缺陷，
 * 重做时也无法判定「修好了没有」——把它塞进重做清单，回退就成了无底洞。
 */
export function classifyFinding(flow, finding) {
  // 与验收证据同一条 normalizeAc 口径：大小写漂移不改变归属（REV-06 / G75）。
  const ac = normalizeAc(finding?.ac)
  const acMatched = ac.length > 0 && acceptanceIds(flow).has(ac)
  const allowed = (flow.scope?.data?.in_scope?.files_expected_to_change ?? [])
    .map((entry) => normalizeTarget(flow.cwd, entry))
  // 没有 file 的发现（子代理整体失败之类）不按路径判定，交给严重度与 AC 归属决定。
  const fileInScope = !finding?.file ? true : allowed.includes(normalizeTarget(flow.cwd, finding.file))
  return { ac, acMatched, fileInScope, blocking: finding?.severity !== 'MINOR' && acMatched && fileInScope && finding?.unverified !== true }
}

/**
 * 把报告统一贴上归属标记，并算出「进重做清单」与「只作提示」的条数。
 * 标记随报告落盘：界面上要能一眼分清哪条会被要求修掉、哪条只是提示。
 */
export function applyFindingGate(flow, angles) {
  let blocking = 0
  let advisories = 0
  const marked = (Array.isArray(angles) ? angles : []).map((angle) => ({
    ...angle,
    findings: (Array.isArray(angle?.findings) ? angle.findings : []).map((finding) => {
      const verdict = classifyFinding(flow, finding)
      if (verdict.blocking) blocking += 1
      else advisories += 1
      return { ...finding, ...verdict }
    }),
  }))
  const counts = findingCounts(marked)
  return { angles: marked, blocking: counts.blocking, advisories: counts.advisories, counts }
}

/**
 * 把本轮的发现并进账本，返回「本轮该上报的那一部分」。
 *
 * 账本要回答的只有一件事：上一轮说过什么，这一轮还认不认。
 * 所以每条发现都要有与行号无关的稳定身份（file + 函数名 + 归一化摘要）：
 * 改完后换个行号再来一次，仍然落回同一条，rounds 加一；本轮 diff 覆盖了它所在的行，
 * 就判 fixed，下一轮不再提；用户接受过的，判 waived，此后不再上报。
 */
export function appendFindingLedger(flow, gated) {
  const previousRound = Number.isSafeInteger(flow.reviewRound) ? flow.reviewRound : 0
  const revising = previousRound > 0 && flow.review?.round === previousRound
  const round = revising ? previousRound : previousRound + 1
  flow.reviewRound = round
  const submitted = []
  for (const angle of gated?.angles ?? []) {
    for (const finding of angle?.findings ?? []) {
      submitted.push({
        file: finding?.file,
        line: finding?.line,
        resolvedFile: finding?.resolvedFile,
        ac: finding?.ac,
        acMatched: finding?.acMatched,
        fileInScope: finding?.fileInScope,
        summary: finding?.summary,
        severity: finding?.severity,
        kind: finding?.kind,
        angle: angle?.id ?? null,
        blocking: finding?.blocking === true,
        unverified: finding?.unverified === true,
      })
    }
  }
  // 建议豁免适用于已核实的非阻塞发现。后续阻塞发现与未核实证据仍要进入报告。
  const reopenedIds = new Set(submitted.filter((finding) => finding.blocking || finding.unverified).map(findingId))
  const previous = (Array.isArray(flow.findings) ? flow.findings : [])
    .filter((entry) => entry?.state !== 'waived' || !reopenedIds.has(entry.id))
  const result = reconcileLedger({
    entries: previous,
    submitted,
    hunks: Array.isArray(flow.devChanges?.hunks) ? flow.devChanges.hunks : [],
    round,
  })
  flow.findings = result.entries
  flow.reviewQuality = { round, ...ledgerSummary(flow.findings) }
  // 每轮只留趋势（阻塞几条、建议几条），不存报告全文：用户要判断的是「在收敛还是在发散」。
  const history = Array.isArray(flow.reviewHistory) ? flow.reviewHistory : []
  flow.reviewHistory = [...history.filter((entry) => entry.round !== round), {
    round,
    blocking: Number.isSafeInteger(gated?.blocking) ? gated.blocking : 0,
    advisories: Number.isSafeInteger(gated?.advisories) ? gated.advisories : 0,
    at: nowIso(),
  }].slice(-5)
  // 轮转审计：每提交一轮就换下一个非改动文件，n 轮覆盖整个 scope。
  if (!revising) flow.reviewAuditCursor = (Number.isSafeInteger(flow.reviewAuditCursor) ? flow.reviewAuditCursor : 0) + 1
  // 用账本里的 rounds 回填到本轮报告，界面据此显示「持续第 N 轮」。
  const rounds = new Map(flow.findings.map((entry) => [entry.id, entry.rounds ?? 1]))
  // 已被用户接受（waive）的问题不再上报：同一个 id 反复出现，等于把同一个裁决重新问一遍。
  const waived = new Set(result.waived)
  const angles = []
  for (const angle of gated?.angles ?? []) {
    const kept = []
    for (const finding of angle?.findings ?? []) {
      const id = findingId(finding)
      if (waived.has(id)) continue
      kept.push({ ...finding, id, rounds: rounds.get(id) ?? 1 })
    }
    angles.push({ ...angle, findings: kept })
  }
  const counts = findingCounts(angles)
  return {
    angles,
    blocking: counts.blocking,
    advisories: counts.advisories,
    counts,
    round,
    added: result.added.length,
    persisting: result.persisting.length,
    waived: result.waived,
  }
}


/** 环境受限的测试点必须显式排除并写明原因，不能让它永远停在「未覆盖」。 */
export function assertExclusions(directions, rawDirections = directions) {
  // 先过结果字段本身：status 误用 / result 缺失 / 认不出的写法在这里就拦下，
  // 不让它掉进归档层被降级成「未覆盖」（FG-01C）。这个入口可能先于归一被调用，
  // 所以判定放在这里而不是只放在 normalizeSubmittedDirections 里。
  assertPointResults(rawDirections)
  for (const direction of directions) {
    for (const point of direction?.points ?? []) {
      if (point?.result !== 'excluded') continue
      if (typeof point.excludeReason !== 'string' || !point.excludeReason.trim()) {
        throw new Error('测试要点「' + (point?.point ?? '') + '」标记为 excluded，必须用 excludeReason 写明环境限制原因。')
      }
    }
  }
}

export function countExcluded(directions) {
  return directions.reduce(
    (sum, direction) => sum + (direction?.points ?? []).filter((point) => point?.result === 'excluded').length,
    0,
  )
}

/**
 * 记一笔退回。只增不减，跨回退累积——回退到 S1 会清 scope、清产物，
 * 但「这条流程被退回几次」是流程级事实，不该跟着一起清零。
 * 账本形状与退回单的校验都在 lib/rollback.js，这里只负责接到 flow 上。
 */
export function noteRollback(flow, order, extras) {
  flow.rollbacks = noteRollbackOrder(flow.rollbacks, order, extras)
}

/** 被幂等拦下的重复退回：状态没动，所以不计入 total，但要能看出「按钮被点重了」。 */
export function noteRollbackSkipped(flow) {
  const counts = flow.rollbacks && typeof flow.rollbacks === 'object' && !Array.isArray(flow.rollbacks) ? flow.rollbacks : null
  if (!counts) return
  flow.rollbacks = { ...counts, skipped: (Number.isSafeInteger(counts.skipped) ? counts.skipped : 0) + 1 }
}

/** 「已退回 N 次（测试未通过 2 · 评审未通过 1）」；一次都没退过时返回空串，不占版面。 */
export function rollbackSummaryLine(flow) {
  return rollbackSummaryText(flow.rollbacks)
}

/**
 * 退回依据：让人一眼看到「这次是依据什么退的」。
 * 评审侧给阻塞发现的位置与摘要，测试侧给没通过的验收项；其余情形没有可引用的依据。
 * 条数与长度由 lib/rollback.js 再截一次，这里只负责挑。
 */
export function rollbackEvidence(flow, trigger) {
  const take = (items) => (Array.isArray(items) ? items : [])
  if (trigger === 'review') {
    const out = []
    for (const angle of take(flow.review?.angles)) {
      for (const finding of take(angle?.findings)) {
        if (finding?.severity !== 'CRITICAL' && finding?.severity !== 'MAJOR') continue
        out.push((finding.file ?? '') + (finding.line ? ':' + finding.line : '') + ' ' + (finding.summary ?? ''))
      }
    }
    return out
  }
  if (trigger === 'test') {
    return take(acceptanceOf(flow)?.items)
      .filter((item) => item.status === 'fail' || item.status === 'uncovered')
      .map((item) => item.id + ' ' + (item.reason || item.then || '未通过'))
  }
  return []
}

/**
 * 回退到某一阶段重做；只重置受影响的阶段，已通过阶段的产物保留下来供复用。
 *
 * @param {object} flow
 * @param {string} stage 目标阶段
 * @param {object} order 退回单：{ trigger, reason?, note?, evidence? }
 *   trigger 由发起方声明——用户点按钮、评审没过、测试没过、升档、补命令各是各的，
 *   服务端不再从「当前阶段 - 目标阶段」反推：反推出来的 user 同时表示
 *   「用户主动退回」和「原因不明」，按它做的统计一定算错（G28）。
 * @param {{record?: Function, reopenMessage?: string}} [options] 事务事件收集器及专用重开回执。
 */
export function rollbackTo(flow, stage, order, { record, reopenMessage } = {}) {
  // 事务调用方登记事件，并在提交成功后用原对象中止子代理运行。
  const recordEvent = record ?? (({ event, detail }) => appendEvent(flow.cwd, flow, event, detail))
  // 校验不过就抛错：退回是状态机里最贵的一步，记错比记不上更糟。
  const request = makeOrder(order)
  const reason = request.reason
  const fromStage = flow.stage
  const fromRound = stageRoundOf(flow)
  const diagnostics = gateDiagnosticHistory(flow)
  const context = request.trigger === 'command-denied' ? null : gateReceiptContext(flow)
  const requestedTo = stage
  // 每次回退先当作「不是改道」：只有下面真的命中连退上限才置回标记，
  // 文案据此区分「连退三轮改道」与「因为别的原因退回 S1」。
  flow.lastRedirect = null
  // 退回可能被触发两次：门禁工具被中断后补发的排队消息、或用户在按钮上连点。
  // 同一目标阶段的重复退回会清掉刚重做的产物，所以短时间内同因同目标的第二次调用只留事件、不再动手。
  // 只有「已经在目标阶段」时的第二次退回才是重复信号；已经推进到别的阶段再退回是正常操作。
  const lastRollback = flow.lastRollback
  if (!reopenMessage && flow.stage === stage && lastRollback && lastRollback.to === stage && Date.now() - lastRollback.at < 10000) {
    // 与 flow.rollback 同形（from / requestedTo / to + 退回单）：复盘被拦下的那次也读得出是谁、为什么。
    recordEvent({ event: EVENT.flow_rollback_skipped, detail: { from: fromStage, requestedTo, to: stage, ...request } })
    // 跳过计数也要落盘：只写事件不写快照，重启后 skipped 会退回旧值，
    // 复盘时「被拦下几次」与流水对不上。
    if (record) noteRollbackSkipped(flow)
    else commitStrict(flow, (next) => { noteRollbackSkipped(next) }, '记录被拦下的重复退回')
    return
  }
  // 同一个缺口连着退回两轮还在，第三轮大概率也一样：这不是 Agent 不努力，
  // 而是这条 AC 靠改代码修不好（环境测不了，或验收方法本身不成立）。
  // 这时只有改 scope 或接受缺口两条路，所以改道 S1——别让人在同一个循环里烧 token。
  // 兜底认「从 S4 退回 S2」这件事本身：调用方少给一次 reason，也不该让卡住判定整条失效。
  // 两侧共用 observeStall：同一批 key 连退到上限就改道，改道后连退轮数回到 1、改道次数 +1。
  const redirectedAt = nowIso()
  if (stage === 'S2' && (reason === 'test-rejected' || flow.stage === 'S4')) {
    const stall = testStall(acceptanceOf(flow), flow.testStall, redirectedAt)
    if (!stall) flow.testStall = null
    else {
      flow.testStall = { ...stall, at: redirectedAt, ...(stall.redirect ? { redirectedAt } : {}) }
      if (stall.redirect) {
        // from 记「从哪个阶段退回」，不是「从哪一层开始算连退」：调用方可能是 S4 退 S2，
        // 写死 S2 会让这条事件与紧随其后的 flow.rollback（from 是真实阶段）互相矛盾。
        recordEvent({ event: EVENT.flow_rollback_redirected, detail: { from: fromStage, to: 'S1', repeats: stall.reached, gaps: stall.gaps } })
        flow.lastRedirect = { side: 'test', at: redirectedAt }
        stage = 'S1'
      }
    }
  }
  // 评审侧的原地打转：同一批阻塞发现连退到上限还在，说明靠改这几行修不好
  // （判据有争议，或这条 AC 本身不成立），再退一轮只是把同一段代码重采样一遍。
  // 判据走 reviewStall，不读账本里的 rounds：rounds 跨改道累加，改道后第一次退回又是 3，
  // 换方案等于零次机会（G29 残留 A）。账本继续留着供复盘，只是不再参与「该不该改道」。
  if (stage === 'S2' && reason === 'review-rejected') {
    const keys = reviewStallKeys(flow)
    if (!keys.length) flow.reviewStall = null
    else {
      const stall = observeStall({ keys, previous: flow.reviewStall, at: redirectedAt })
      flow.reviewStall = { ...stall, at: redirectedAt, ...(stall.redirect ? { redirectedAt } : {}) }
      if (stall.redirect) {
        recordEvent({ event: EVENT.flow_rollback_redirected, detail: { from: fromStage, to: 'S1', repeats: stall.reached, findings: keys } })
        flow.lastRedirect = { side: 'review', at: redirectedAt }
        stage = 'S1'
      }
    }
  }
  if (!record) abortChildRun(flow)

  const remediation = remediationList(flow, acceptanceOf(flow), { reason, note: request.note })
  if (flow.review || flow.test || !flow.remediation) flow.remediation = remediation
  else if (request.note) flow.remediation = { ...flow.remediation, note: request.note }
  flow.execution = { status: 'idle', text: '已退回，等待按修复清单重做。' }
  const target = STAGES.indexOf(stage)
  if (target < 0) throw new Error('未知阶段：' + stage)
  // S2 原地重开时保留修复要求，新的轮次仍需重新勾选。
  const returnedAdvisories = stage === 'S2' && (fromStage === 'S3' || fromStage === 'S4')
    ? reviewAdvisoriesOf(flow) : fromStage === 'S2' ? flow.stages.S2.reviewAdvisories : null
  const currentReviewDefects = fromStage === 'S2' && stage === 'S2' ? flow.stages.S2.reviewDefects : null
  // 受影响阶段 = target 及其之后；target 之前已经通过，状态与产物原样保留。
  for (let i = target; i < STAGES.length; i += 1) {
    const key = STAGES[i]
    flow.stages[key] = emptyStage(stageRoundOf(flow, key) + 1, key)
  }
  flow.stages[stage].status = 'active'
  if (stage === 'S2' && returnedAdvisories?.open) flow.stages.S2.reviewAdvisories = returnedAdvisories
  if (stage === 'S2' && fromStage === 'S3') {
    // 只冻结本次退回报告中进重做清单的发现，跨角度复用账本身份。
    const defects = new Map()
    for (const angle of flow.review?.angles ?? []) {
      for (const finding of angle.findings ?? []) {
        if (!finding.blocking) continue
        const { file, line, severity, ac, summary } = finding
        const id = finding.id ?? findingId(finding)
        const existing = defects.get(id)
        if (!existing || (existing.severity !== 'CRITICAL' && severity === 'CRITICAL')) {
          defects.set(id, { id, file, line, severity, ac, summary })
        }
      }
    }
    flow.stages.S2.reviewDefects = [...defects.values()]
  } else if (currentReviewDefects?.length) {
    flow.stages.S2.reviewDefects = currentReviewDefects
  }
  flow.stage = stage
  flow.finished = false
  flow.grill.pending = null
  // 退回就是重来一轮：把上一轮的读取痕迹清掉，否则「回退前读过」能替新一轮的评审免检（G63）。
  // 同样留一份快照，退回后的第一轮才说得出「这个文件上一轮读过、这一轮没读」（G68）。
  flow.reviewReadsPrev = Array.isArray(flow.reviewReads) ? [...flow.reviewReads] : []
  flow.reviewReads = []
  flow.reviewReadMisses = []
  // 被回退覆盖的产物不再作数：旧摘要 / 旧评审 / 旧测试留着，门禁会以为「已经交过」而提前可点。
  flow.gateNote = null
  clearGateDiagnostics(flow)
  // 回退清掉的是「这一轮的报告」，不是「这笔账」：发现账本与用户裁决必须跨轮活着，
  // 否则下一轮评审又不知道上轮说过什么，只会换一批位置重新采样。

  // snapshot 继续用作文件覆盖基线，当前开发轮次的交件由 devChanges 单独标识。
  flow.devChanges = null
  flow.review = null
  flow.test = null
  // 回到 S1 是为了改 scope：旧 scope 必须解冻，否则用户改了文档、S2 却仍按旧白名单放行。
  if (stage === 'S1') {
    flow.grill.pending = null
    releaseScope(flow, 'reopened')
    flow.doc = { html: null, recommendedPreset: null, reason: null, at: null }
    // 换方案不等于「原地打转」：回到 S1 就是重新定范围，连退计数从这一轮重新数，
    // 否则新方案第一次退回就被当成第 4 轮。只重置轮数、保留 keys/gaps——
    // 改道说明要念「卡在哪几条」，清掉就念不出来了。
    if (flow.testStall) flow.testStall = { ...flow.testStall, streak: 1 }
    if (flow.reviewStall) flow.reviewStall = { ...flow.reviewStall, streak: 1 }
    // 换一轮就等于换掉整块状态（G21）：缺口记录、连续退回次数、补录申请都是
    // 「同一份方案」的账，留着会让新方案背着旧账——门禁追问一条早就不存在的问题，
    // 连续退回计数还会把新方案直接判成 AI 卡死。
    // 只有两个队列跨轮活着：它们记的是「用户想解决什么」和「用户拒绝过什么」，
    // 与方案内容无关，且都会在冻结时按新清单一并对账出队，不会变成死路。
    const prev = flow.scopeCycle
    flow.scopeCycle = {
      ...emptyScopeCycle(nextScopeEpoch(prev)),
      pendingCommands: Array.isArray(prev?.pendingCommands) ? prev.pendingCommands : [],
      declinedCommands: Array.isArray(prev?.declinedCommands) ? prev.declinedCommands : [],
    }
  }
  // 改道（连退上限）与普通退回要分得开：复盘时要看「退了几次」和「几次是判定卡死后改道」。
  const redirected = Boolean(flow.lastRedirect) && flow.lastRedirect.at === redirectedAt
  const rollbackStamp = { to: stage, reason, trigger: request.trigger, at: Date.now() }
  const rollbackEntry = { from: fromStage, requestedTo, to: stage, at: nowIso(), redirected }
  // 整张退回单落盘：to 只是「退到哪」，真正让人读得懂的是 trigger / reason / note / evidence。
  const change = { event: EVENT.flow_rollback, detail: { from: fromStage, fromRound, requestedTo, to: stage, toRound: stageRoundOf(flow), ...request, redirected, ...(diagnostics ? { diagnostics } : {}) } }
  if (record) {
    flow.lastRollback = rollbackStamp
    noteRollback(flow, request, rollbackEntry)
    saveGateReceipt(flow, context, reopenMessage ? 'reopened' : 'back', { reopenMessage })
    record(change)
  } else {
    commitStrict(flow, (next, emit) => {
      next.lastRollback = rollbackStamp
      noteRollback(next, request, rollbackEntry)
      saveGateReceipt(next, context, reopenMessage ? 'reopened' : 'back', { reopenMessage })
      emit(change)
    }, '记录退回')
  }
}

/**
 * 放弃整条流程：用户主动中止，随时可以重新开一条。
 *
 * @param {object} flow
 * @param {string} [reason]
 */
export function cancelFlow(flow, reason, { onCommit } = {}) {
  const context = gateReceiptContext(flow)
  commitGateDecision(flow, (flow, record) => {
    flow.finished = true
    flow.cancelled = true
    flow.execution = { status: 'cancelled', text: '用户已放弃流程，执行结果不再计为成功。' }
    flow.cancelledAt = nowIso()
    flow.cancelReason = reason && reason.trim() ? reason.trim().slice(0, 200) : '用户放弃这次流程'
    // 放弃那一刻可能还有没答的追问：留着它，工作台会继续显示一张已经作废的卡片。
    flow.grill.pending = null
    releaseScope(flow, 'cancelled')
    clearGateDiagnostics(flow)
    saveGateReceipt(flow, context, 'cancelled')
    captureTerminalEvidence(flow)
    // 归档拒绝记录后再清掉作废流程的待补队列。
    flow.scopeCycle = emptyScopeCycle(flow.scopeCycle?.epoch ?? 1)
    onCommit?.(flow)
    record({ event: EVENT.flow_cancelled, detail: { stage: flow.stage, reason: flow.cancelReason } })
  })
  abortChildRun(flow)
}

/** 旧客户端传命令文本时，该文本必须唯一对应队列中的一个条目。 */
export function resolveChosenCommands(queued, wanted) {
  if (wanted == null) return queued.slice()
  if (!Array.isArray(wanted) || !wanted.length) throw new Error('至少要勾选一条待补命令。')
  const chosen = new Set()
  for (const text of wanted) {
    if (typeof text !== 'string') throw new Error('待补命令选择格式无效。')
    const keyed = queued.find((entry) => queuedCommandKey(entry) === text)
    const matches = keyed ? [keyed] : queued.filter((entry) => (
      entry.command === text || scopeCommandEntry(entry.command, entry.dir) === text ||
      // 旧界面传的是被拒原文，清单里存的是归一写法：两种写法都要认得出是同一条。
      normalizeCommand(entry.command) === normalizeCommand(text)
    ))
    if (matches.length !== 1) throw new Error('请选择待补清单中可唯一识别的命令及目录。')
    chosen.add(matches[0])
  }
  return [...chosen]
}

/**
 * 冻结时把两个队列按新清单一并对账（G21）。
 *
 * 这两个队列跨轮保留——它们记的是「用户想解决什么」和「用户已经拒绝过什么」，
 * 与方案内容无关。但命令一旦进了新清单，那条诉求就已经被满足、那条拒绝也已经过期：
 * 不在这里出队，门禁会一直追问一条早就不存在的问题，用户点「补」还会撞上
 * 「这些命令已经在 scope 清单里了，不需要再补」——那是一条没有出口的死路。
 */
export function reconcileScopeQueues(flow, frozen) {
  flow.scopeCycle.pendingCommands = uncoveredScopeCommands(flow.scopeCycle.pendingCommands, frozen)
  flow.scopeCycle.declinedCommands = uncoveredScopeCommands(flow.scopeCycle.declinedCommands, frozen)
}

function presetChangeError(code, message, status = 409) {
  return Object.assign(new Error(message), { code, status })
}

/** 同一份领域预览供界面展示与写入时复核。 */
export function presetChangeOf(flow, target, workspace) {
  const unavailable = (code, reason) => ({
    allowed: false, code, reason, mode: null, target, confirmation: false, effects: [], expected: null, options: [],
  })
  if (typeof target !== 'string' || !Object.hasOwn(PRESETS, target)) return unavailable('preset-invalid', '未知档位。')
  if (!flow || flow.finished || flow.cancelled || !STAGES.includes(flow.stage)) {
    return unavailable('preset-unavailable', '当前没有可以切换档位的运行中流程。')
  }
  if (target === flow.preset) return unavailable('preset-unchanged', '当前流程已使用这个档位。')

  const request = gateRequestOf(flow.stages?.[flow.stage])
  const hasDoc = Boolean(flow.doc?.html || flow.doc?.at)
  const hasScope = Boolean(flow.scope?.frozen || flow.scope?.data || flow.scopeCycle?.draft)
  // 新阶段的 gate 默认就是 pending；请求记录才表示这一轮开过门禁。
  const hasGate = Boolean(request)
  const confirmation = flow.stage !== 'S1' || hasDoc || hasScope || hasGate
  const mode = confirmation ? 'reopen' : 'in-place'
  const targetFlow = { ...flow, preset: target }
  const options = STAGES.map((stage) => {
    const before = stageConfig(flow, stage, workspace)
    const after = stageConfig(targetFlow, stage, workspace)
    return { stage, source: after.source, before: before.ids, after: after.ids, items: after.items }
  })
  const effects = []
  if (confirmation) {
    effects.push('重开 S1，按新档位重新提交对齐确认并确认范围。')
    if (hasDoc) effects.push('原对齐确认失效。')
    if (hasScope) effects.push('原范围草稿或授权失效。')
    if (flow.devChanges) effects.push('原开发摘要失效。')
    if (flow.review) effects.push('原评审报告失效。')
    if (flow.test) effects.push('原测试报告失效。')
    if (hasGate) effects.push('原阶段门禁失效。')
    if (flow.grill?.pending) effects.push('当前追问失效。')
  } else {
    effects.push('在当前 S1 轮次切换档位，保留追问进度。')
  }
  const expected = { flowId: flow.id, stage: flow.stage, round: stageRoundOf(flow), preset: flow.preset }
  // 绑定目标与同轮交件，防止换稿、换选项或切回原档位后使用旧确认。
  expected.marker = createHash('sha256').update(JSON.stringify([
    expected, target, mode, flow.presetChangeId, options, flow.doc, flow.scope,
    flow.scopeCycle?.epoch, flow.scopeCycle?.draft, flow.devChanges, flow.snapshot?.id,
    flow.review, flow.test, flow.grill?.pending, request?.id,
  ])).digest('hex')
  return { allowed: true, reason: '', mode, target, confirmation, effects, expected, options }
}

function invalidateQuestionWait(service, sessionId) {
  service.gates?.notify(sessionId, { type: 'signal', signal: 'scope-reopened' }, 'answer')
}

function notifyS1Reopened(service, flow) {
  abortChildRun(flow)
  return service.gates.notify(flow.sessionId, { type: 'signal', signal: 'rules-reopened' }, null) === 'delivered'
}

/** 切档、旧门禁回执和操作回执一起提交，然后才结束旧轮次的执行。 */
export function changePreset(service, flow, target, expected, { onCommit } = {}) {
  const result = commitFlowChange(flow, (next, record) => {
    const preview = presetChangeOf(next, target, service.workspaceOf(next.cwd))
    if (!preview.allowed) {
      throw presetChangeError(preview.code, preview.reason, preview.code === 'preset-invalid' ? 400 : 409)
    }
    const current = preview.expected
    // R15：没带凭据与凭据对不上分开说。以前两者共用「流程、档位或交件已变化」——
    // 没带凭据的人根本无从得知自己漏了哪一项。
    if (!expected) {
      throw presetChangeError('preset-stale',
        '切换档位需要带上当前工作台视图里的 expected 凭据（' + Object.keys(current).join('、') + '），这次没有带。')
    }
    const staleFields = Object.keys(current).filter((key) => expected[key] !== current[key])
    if (staleFields.length) {
      throw presetChangeError('preset-stale',
        '切换档位的凭据与当前流程对不上：' + staleFields.join('、')
        + ' 变了（这一屏之后档位、交件或门禁换过了）；请重新读取工作台视图后再确认。')
    }
    if (preview.confirmation && expected.confirmed !== true) {
      throw presetChangeError('preset-confirmation-required', '切换档位会作废现有产物并重开 S1，请明确确认。')
    }
    const from = next.preset
    next.preset = target
    next.presetChangeId = randomUUID()
    const detail = { from, stage: current.stage, mode: preview.mode }
    if (from === 'fast' && target === 'strict') {
      record({ event: EVENT.preset_upgraded, detail: { ...detail, to: target } })
    } else {
      record({ event: EVENT.preset_set, detail: { ...detail, preset: target } })
    }
    if (preview.confirmation) {
      rollbackTo(next, 'S1', {
        trigger: 'user',
        note: '用户切换执行档位至「' + PRESETS[target].label + '」，重开 S1。',
        evidence: ['原档位 ' + from, '新档位 ' + target],
      }, {
        record,
        reopenMessage: '用户已切换执行档位，原门禁和交件已失效。请读取 flowgate_status，按新档位从 S1 重新提交对齐确认。',
      })
      next.autoPassed = null
    }
    const outcome = { mode: preview.mode, target, effects: preview.effects }
    onCommit?.(next, outcome)
    return outcome
  })
  if (!result.ok) throw presetChangeError('preset-save-failed', result.message, 503)
  // 盖章只在这里做：事务已经落盘，退回是真的发生了。
  settleReopenedWard(flow)
  const delivered = result.value.mode === 'reopen' && notifyS1Reopened(service, flow)
  return { ...result.value, delivered }
}

/** 用户确认已预览的工作区规则版本，持久化后才作废旧轮次的外部运行。 */
export function adoptWorkspaceConfig(service, flow, expected) {
  const result = commitFlowChange(flow, (next, record) => {
    if (!expected || next.cancelled || expected.flowId !== next.id ||
        !isCurrentStageRound(next, expected.stage, expected.round)) {
      throw new Error('流程或阶段轮次已变化，请刷新后重新确认采用工作区规则。')
    }
    const revision = captureRuleConfig(service.workspaceOf(next.cwd))
    if (revision.revision !== expected.revision) {
      throw new Error('工作区规则已变化，请刷新后重新确认要采用的版本。')
    }
    if (revision.revision === next.ruleConfig?.revision) {
      throw new Error('当前流程已使用这版工作区规则。')
    }
    const previous = next.ruleConfig?.revision ?? '（无）'
    next.ruleConfig = revision
    rollbackTo(next, 'S1', {
      trigger: 'user',
      note: '用户采用新工作区规则，重开 S1。',
      evidence: ['原规则修订 ' + previous, '新规则修订 ' + revision.revision],
    }, {
      record,
      reopenMessage: '用户已采用新工作区规则，原门禁和交件已失效。请读取 flowgate_status，按新规则从 S1 重新提交对齐确认。',
    })
    next.autoPassed = null
  })
  if (!result.ok) throw new Error(result.message)
  settleReopenedWard(flow)
  notifyS1Reopened(service, flow)
}

/** 将补录申请、S1 草稿和待补队列一起提交。 */
/**
 * by 区分谁补的：门禁按钮是 user，Agent 用 flowgate_commands 补录是 agent（G58）。
 * 两者都算补录决定，但事后追「这条命令是谁在什么情况下放行的」必须分得开。
 */
export function supplementScopeCommands(service, flow, sessionId, wanted, by = 'user') {
  const result = commitFlowChange(flow, (next, record) => {
    if (next.finished) throw new Error('流程已经结束，不能再补命令清单。')
    const queued = uncoveredScopeCommands(next.scopeCycle.pendingCommands, next.scope?.data)
    if (!queued.length) {
      throw new Error('当前没有待补的命令：补录只能针对真的被拒过一次的命令，加不进清单里没有的东西——先让它被拒一次，它就会进待补清单。')
    }
    const selected = resolveChosenCommands(queued, wanted)
    // 在回退换轮以前保留草稿，并整批验证，避免部分补录后才发现选择无效。
    // 有效性层要读仓库（scripts / 脚本本体 / PATH）：整批算一次，别让每条命令各读一遍盘。
    const context = { ...commandSupplementContext(next), project: projectProfile(next.cwd) }
    const candidates = selected.map((entry) => {
      const result = assessCommandSupplement(next.cwd, entry, context)
      if (!result.ok) throw new Error(result.message)
      // 有效性层：增补轮没有「重新提交文档」这一趟，等到批准时才在 risks 里报「这条命令跑不起来」，
      // 用户又只剩「接受缺口」或「重写文档」两条路——那正是这一轮要消掉的坑。当场拒绝，
      // 并说清它在这个仓库里为什么跑不起来。
      const unusable = commandUsableIssue(result.text, context.project)
      if (unusable) throw new Error(unusable.message)
      return { entry, text: result.text }
    })
    const fresh = [...new Set(candidates.map((candidate) => candidate.text))]
    if (fresh.length > context.remaining) throw new Error(commandSupplementCapacityMessage)
    const commands = [...context.commands, ...fresh]
    const draft = context.draft
    const from = next.stage
    const gateContext = from === 'S1' ? null : gateReceiptContext(next)
    // 补录申请单（G41）：现场由系统记下来，举证留给 Agent 重新提交时用 AC 引用补上。
    // 只加不覆盖：同一个门禁上连着补两批时，第一批的现场不能被第二批冲掉。
    // 去重只看本次这一批：上一轮的申请单属于上一轮，不能拿来挡新申请。
    // 换轮之后要用的清单在下面合并时现取（rollbackTo 会把它们整块换掉）。
    const requests = []
    for (const { entry, text: entryText } of candidates) {
      if (requests.some((old) => old.entry === entryText)) continue
      requests.push({
        command: entry.command,
        dir: entry.dir,
        cwd: entry.cwd ?? null,
        entry: entryText,
        deniedStage: entry.stage ?? null,
        deniedAt: entry.at ?? null,
        deniedBecause: entry.reason ?? '',
        context: entry.context ?? '',
        // 谁把这条补进清单的：门禁按钮是 user，Agent 用 flowgate_commands 申请是 agent。
        // 界面要据此分档说话（「你补的」/「Agent 申请」），不能一律说成用户自己补的。
        by,
        addedAt: Date.now(),
      })
    }
    // 文档内容没变，只有清单要补：退回后保留原文，用户核对完直接重新批准即可。
    const savedDoc = next.doc ?? null
    if (from !== 'S1') {
      rollbackTo(next, 'S1', {
        trigger: 'command-denied',
        reason: 'scope-commands-missing',
        note: '命令清单缺少：' + fresh.join('、'),
        evidence: fresh,
      }, { record })
    }
    // 申请单必须写在 rollbackTo 之后：退回 S1 会把这一轮的作业状态整块换掉（G21），
    // 先写后换等于自己把自己的现场清掉，Agent 重新提交时就没了举证依据。
    const existingRequests = Array.isArray(next.scopeCycle.requests) ? next.scopeCycle.requests : []
    next.scopeCycle.requests = [
      ...existingRequests,
      ...requests.filter((item) => !existingRequests.some((old) => old.entry === item.entry)),
    ]
    // 同一增补轮可以连续补录。保留上一批待指认的命令和已完成的指认，直到 S1 重新批准。
    const previousSupplement = next.scopeCycle.supplement
    next.scopeCycle.supplement = {
      commands: [...new Set([...(previousSupplement?.commands ?? []), ...fresh])],
      from: previousSupplement?.from ?? from,
      by,
      at: nowIso(),
      assigned: previousSupplement?.assigned ?? [],
    }
    if (savedDoc?.html) {
      // 保留文档、清掉已批准标记：界面据此重新显示「批准并冻结 scope」。
      next.doc = { html: savedDoc.html, recommendedPreset: savedDoc.recommendedPreset ?? null, reason: savedDoc.reason ?? null, at: savedDoc.at ?? null }
    }
    next.scopeCycle.draft = { ...draft, commands }
    next.scopeCycle.dropped = []
    // 按新草稿重算，保留与本次新增授权无关的缺口。
    refreshSupplementReadiness(next, context.project)
    // 用户主动补了一条命令：这是给 Agent 的一次新机会，退回计数从这里重新起算，
    // 否则「补命令 → 重新提交 → 被拒」会把流程直接推到自动结束。
    next.scopeCycle.strikes = null
    next.scopeCycle.riskLast = []
    // 补过的出队；没勾选的留着，门禁上还会再问一次。
    next.scopeCycle.pendingCommands = queued.filter((entry) => !selected.includes(entry))
    record({ event: EVENT.scope_command_supplemented, detail: {
      commands: fresh,
      from,
      risksAfter: next.scopeCycle.risks.length,
      // 申请单也要留痕：事后追「这条命令是谁在什么情况下补的」不能只靠内存快照。
      requests: requests.map((entry) => ({ command: entry.command, dir: entry.dir, deniedStage: entry.deniedStage })),
      // 谁补的：门禁按钮是 user，Agent 用 flowgate_commands 补录是 agent。
      // 两者都算「补录决定」，但事后追「这条命令是谁在什么情况下放行的」必须分得开。
      by,
      auto: false,
    } })
    saveGateReceipt(next, gateContext, 'reopened', { supplemented: fresh })
    return { commands: fresh, remaining: next.scopeCycle.pendingCommands.length, rolledBack: from !== 'S1' }
  })
  if (!result.ok) throw new Error(result.message)
  const { commands, remaining, rolledBack } = result.value
  if (rolledBack) settleReopenedWard(flow)
  if (rolledBack) abortChildRun(flow)
  // 一次提交同时保存回退、草稿和出队。提交成功后，文档等待器再按常规 S1 规则重判。
  const reopenedWake = { type: 'signal', signal: 'scope-reopened', supplemented: commands, remaining }
  for (const target of ['gate', 'doc']) service.gates.notify(sessionId, reopenedWake, target)
  if (rolledBack) invalidateQuestionWait(service, sessionId)
  return { frozen: false, commands, remaining }
}

/**
 * 「不补」：用户看过了，明确不授权这些命令。
 *
 * 不补 ≠ 放行：命令照样被拒，S3/S4 的账本会把相关验收标准记成未覆盖。
 * 记进 declinedCommands 是为了不再重复弹窗——同一个问题每关问一遍，比不修更烦。
 */
/** by 同上：Agent 用 flowgate_commands 表态时记 agent（G58），不冒充用户点按钮。 */
function refreshSupplementReadiness(flow, project = projectProfile(flow.cwd)) {
  const draft = flow.scopeCycle.draft
  const { risks, blockers } = scopeReadiness(draft.acceptance_criteria, draft.commands, draft.files_expected_to_change, {
    commandSources: draft.command_sources,
    features: draft.features,
    noAcceptanceDeclaration: noAcceptanceDeclarationOf(draft),
    project,
    supplementedCommands: supplementedCommandList(flow),
  })
  flow.scopeCycle.risks = risks
  flow.scopeCycle.blockers = blockers
  // 草稿已改变，上次自动判定的阻塞清单不再对应当前草稿。
  flow.gateBlockers = null
}

/** S1 增补轮里尚待指认的证据命令。纯准备命令仍保留在待批准清单。 */
export function remainingSupplementCommands(supplement) {
  const commands = Array.isArray(supplement?.commands) ? supplement.commands : []
  const assigned = Array.isArray(supplement?.assigned) ? supplement.assigned : []
  const done = new Set(assigned.map((item) => item.command))
  return commands.filter((command) => !done.has(command) && evidenceSignalOf(command).ok)
}

/**
 * S1 增补轮：把刚补进清单的证据命令挂到具体验收标准上（G61）。
 *
 * 补录仍然要回 S1 重新批准——授权边界必须重新过一遍——但不重走 S1 的文档与追问：
 * 文档原文、三份追问清单、必答面覆盖都还在，只有清单变了。指认补录的证据命令后，
 * 走同一个 S1 门禁重新批准。只补录纯准备命令时可直接请求重新批准。
 *
 * 举证由系统算，不采信 Agent 自报的结论（与文件侧的 fileAttestationOf 同一条规矩）：
 * 它只能说「挂到哪条」，系统核对 AC 真实存在、方法不是 manual、挂完之后
 * verification.commands 真的引用了这条命令——那才是 S4 认的作证。
 */
export function assignSupplementCommands(flow, assignments) {
  const result = commitFlowChange(flow, (next, record) => {
    if (next.finished) throw new Error('流程已经结束，不能再指认补录命令。')
    const supplement = next.scopeCycle?.supplement ?? null
    const pending = Array.isArray(supplement?.commands) ? supplement.commands : []
    if (!pending.length) {
      throw new Error('当前没有待指认的补录命令：只有刚补进清单、还没批准的那一批才需要指认。')
    }
    const draft = next.scopeCycle.draft
    if (!draft || !Array.isArray(draft.acceptance_criteria)) {
      throw new Error('scope 草稿不在了，没法把命令挂到验收标准上。')
    }
    const wanted = Array.isArray(assignments) ? assignments : []
    if (!wanted.length) throw new Error('assignments 不能为空：至少要说一条命令挂到哪条验收标准上。')
    const criteria = new Map()
    for (const item of draft.acceptance_criteria) {
      if (item && typeof item.id === 'string' && item.id) criteria.set(item.id, item)
    }
    const known = new Set(pending)
    const accepted = []
    // 先核对整批命令的证据资格，再动草稿中的 AC。任一准备命令会拒绝整批。
    const commandsToAssign = wanted.map((entry) => {
      const command = typeof entry?.command === 'string' ? entry.command.trim() : ''
      if (!command) throw new Error('每条指认都要写 command。')
      if (!known.has(command)) {
        throw new Error('这条命令不在这次补录的清单里：' + command + '。只有刚补进清单、还没批准的命令需要指认。')
      }
      const evidence = evidenceSignalOf(command)
      if (!evidence.ok) {
        throw new Error('「' + command + '」是纯准备命令，只需在 S1 重新批准授权，不能指认为验收证据。' + evidence.reason)
      }
      return { entry, command }
    })
    for (const { entry, command } of commandsToAssign) {
      if (accepted.some((item) => item.command === command)) {
        throw new Error('同一条命令只能指认一次：' + command + '。要挂多条验收标准，把它们一起写进 acs。')
      }
      const ids = Array.isArray(entry?.acs) ? entry.acs.map((id) => String(id ?? '').trim()).filter(Boolean) : []
      if (!ids.length) throw new Error('「' + command + '」没写 acs：它证明哪一条验收标准？')
      for (const id of ids) {
        const criterion = criteria.get(id)
        if (!criterion) throw new Error('验收标准 ' + id + ' 不存在：这份 scope 里没有这一条。')
        if (!['unit', 'integration'].includes(criterion.verification?.method)) {
          throw new Error('验收标准 ' + id + ' 的方法是 ' + criterion.verification?.method + '，请将命令挂到 unit / integration 的验收标准。')
        }
        const commands = Array.isArray(criterion.verification?.commands) ? criterion.verification.commands.slice() : []
        if (!commands.includes(command)) {
          // 与 normalizeAcceptance 同一条上限：每条 AC 最多认 20 条命令。
          if (commands.length >= 20) {
            throw new Error('验收标准 ' + id + ' 已经挂了 20 条命令，到上限了。请先删掉不再需要的，再挂这一条。')
          }
          commands.push(command)
        }
        criterion.verification = { ...(criterion.verification ?? {}), commands }
      }
      accepted.push({ command, acs: [...new Set(ids)] })
    }
    const before = Array.isArray(supplement.assigned) ? supplement.assigned : []
    supplement.assigned = [
      ...before,
      ...accepted.map((item) => ({ command: item.command, acs: item.acs, at: nowIso() })),
    ]
    const remaining = remainingSupplementCommands(supplement)
    refreshSupplementReadiness(next)
    record({ event: EVENT.scope_command_assigned, detail: {
      commands: accepted.map((item) => item.command),
      acs: [...new Set(accepted.flatMap((item) => item.acs))],
      remaining: remaining.length,
    } })
    return { assigned: accepted, remaining }
  })
  if (!result.ok) throw new Error(result.message)
  return result.value
}

export function declineScopeCommands(service, flow, sessionId, wanted, by = 'user') {
  const result = commitFlowChange(flow, (next, record) => {
    if (next.finished) throw new Error('流程已经结束，不需要再处理待补命令。')
    const queued = uncoveredScopeCommands(next.scopeCycle.pendingCommands, next.scope?.data)
    if (!queued.length) throw new Error('当前没有待补的命令。')
    const selected = resolveChosenCommands(queued, wanted)
    if (!Array.isArray(next.scopeCycle.declinedCommands)) next.scopeCycle.declinedCommands = []
    for (const entry of selected) {
      if (next.scopeCycle.declinedCommands.some((item) => queuedCommandKey(item) === queuedCommandKey(entry))) continue
      next.scopeCycle.declinedCommands.push({ ...entry, deniedStage: entry.stage, stage: next.stage, at: Date.now(), by })
    }
    // 「不补」也要报出归一后的写法：这里带出去的是展示文本、唤醒载荷与审计事件，
    // 掺着 2>&1 | tail -20 这类收尾，读的人会以为被拒的是一条不同的命令。
    const chosen = selected.map((entry) => {
      const canonical = normalizeCommand(entry.command)
      return (canonical && scopeCommandEntry(canonical, entry.dir)) || entry.command
    })
    next.scopeCycle.pendingCommands = queued.filter((entry) => !selected.includes(entry))
    // 「不补」是终态（G69）：申请单不摘掉，下一轮体检还会从它读出这条命令——
    // 在清单里报「没人作证」，不在清单里报「补进来的命令不见了」，用户再点一次「不补」也清不掉。
    // 与 trimScopeCommands 的清理保持一致：两个入口对同一件事必须给出同一个结果。
    const declinedKeys = new Set()
    for (const entry of selected) {
      for (const written of [entry?.command, normalizeCommand(entry?.command)]) {
        if (written) declinedKeys.add(String(written).toLowerCase())
      }
    }
    next.scopeCycle.requests = (next.scopeCycle.requests ?? [])
      .filter((item) => !declinedKeys.has(String(item?.entry ?? '').toLowerCase()))
    record({ event: EVENT.scope_command_gap_decided, detail: {
      choice: 'decline',
      commands: chosen,
      stage: next.stage,
      by,
      auto: false,
    } })
    return { declined: chosen, remaining: next.scopeCycle.pendingCommands.length }
  })
  if (!result.ok) throw new Error(result.message)
  // 通知等待器待补命令已处置，供回执说明。
  const declinedWake = { type: 'signal', signal: 'commands-decided', ...result.value }
  for (const target of ['gate', 'doc']) service.gates.notify(sessionId, declinedWake, target)
  return result.value
}

/**
 * Agent 请求把某个未登记工具声明为只读（G67）。
 *
 * 只写进 toolAllowRequests，不碰 toolAllowlist：与 G58 的同一条边界——Agent 能表态，
 * 不能自己批准。工具名走 normalizeToolAllowlist 的那套校验（名字合法、不是写工具、
 * 不是权限开关、插件没认识过），所以请求本身不会成为一条后门。
 */
export function requestToolAllowlist(service, flow, sessionId, names, reason) {
  const result = commitFlowChange(flow, (next, record) => {
    requireRunning(next)
    const wanted = normalizeToolAllowlist(names)
    if (!wanted.length) throw new Error('没有要声明的工具名：请写清被拒的那个工具。')
    const text = typeof reason === 'string' ? reason.trim() : ''
    if (!text) throw new Error('请写一句为什么认为它只读：用户要凭这句话做决定，不能空着。')
    const requests = Array.isArray(next.toolAllowRequests) ? next.toolAllowRequests : []
    const fresh = []
    for (const name of wanted) {
      if ((next.toolAllowlist ?? []).includes(name)) continue
      const existing = requests.find((item) => item.name === name)
      if (existing) {
        // 重复请求只更新理由，不再记一条流水：同一个人反复说同一件事，不该刷满账本。
        existing.reason = clampText(text, 400)
        existing.at = nowIso()
        existing.stage = next.stage
        continue
      }
      const request = { name, reason: clampText(text, 400), stage: next.stage, at: nowIso(), by: 'agent' }
      requests.push(request)
      fresh.push(request)
    }
    next.toolAllowRequests = requests
    for (const request of fresh) {
      record({ event: EVENT.flow_tool_allow_requested, detail: {
        name: request.name, reason: request.reason, stage: request.stage, by: 'agent',
      } })
    }
    return { requested: fresh.map((item) => item.name), pending: requests.map((item) => item.name) }
  })
  if (!result.ok) throw new Error(result.message)
  return result.value
}

/**
 * 用户对被默认拒绝的工具做决定：放行或维持拒绝（G67）。
 *
 * 只有这里会写 toolAllowlist——值来自用户的一次点击，不来自 Agent 的请求。
 * 「维持拒绝」也要落一条：否则同一个工具每次被重试都会重新出现在推荐里，
 * 用户得反复点同一个「不放行」。
 */
export function decideToolAllowlistEntry(service, flow, sessionId, name, choice, reason) {
  const result = commitFlowChange(flow, (next, record) => {
    requireRunning(next)
    const tool = String(name ?? '').trim()
    if (!tool) throw new Error('缺少工具名。')
    if (choice !== 'allow' && choice !== 'deny') {
      throw new Error('choice 只能是 allow（放行）或 deny（维持拒绝）。')
    }
    const requests = Array.isArray(next.toolAllowRequests) ? next.toolAllowRequests : []
    const denials = Array.isArray(next.toolDenials) ? next.toolDenials : []
    const known = denials.some((item) => item.name === tool) || requests.some((item) => item.name === tool)
    if (!known) {
      throw new Error('工具 ' + tool + ' 没有被默认拒绝记录过，也没有待确认的申请：这里只处理被拦下过的工具。')
    }
    if (choice === 'allow') {
      next.toolAllowlist = normalizeToolAllowlist([...(next.toolAllowlist ?? []), tool])
    }
    next.toolAllowRequests = requests.filter((item) => item.name !== tool)
    const entry = denials.find((item) => item.name === tool)
    if (entry) {
      entry.decidedAt = nowIso()
      entry.decision = choice
      entry.decisionReason = typeof reason === 'string' && reason.trim() ? clampText(reason.trim(), 400) : null
    }
    next.toolDenials = denials
    record({ event: EVENT.flow_tool_denial_decided, detail: { name: tool, choice, by: 'user' } })
    return { name: tool, choice, toolAllowlist: (next.toolAllowlist ?? []).slice() }
  })
  if (!result.ok) throw new Error(result.message)
  return result.value
}

/**
 * 工具层的第一道闸：流程结束后（验收通过或用户放弃）不再受理任何推进。
 *
 * 只有 flowgate_gate 查过 finished，其余工具只查阶段，于是「放弃后 Agent 还在追问
 * 需求」成了真事：状态已经判死，追问却照样弹出卡片、照样能提交文档。
 */
export { FLOW_PAUSED_MESSAGE }

export function requireRunning(flow) {
  if (flow.pausedAt) throw new Error(FLOW_PAUSED_MESSAGE)
  if (!flow.finished) return
  throw new Error(
    flow.cancelled
      ? '这次流程已被放弃（' + (flow.cancelReason ?? '用户放弃这次流程') + '），不再受理追问或提交。请让用户在工作台重新启动一条流程。'
      : '流程已经结束，不再受理追问或提交。',
  )
}

/**
 * 统一的对齐确认决策：不依赖某次工具调用是否还挂在内存里。
 *
 * 文档一提交就写进了流程快照，而「能不能批准」原来只取决于等待器还在不在：
 * 工具调用中止、宿主重启或等待被替换后，活跃流程的等待器可能消失，界面
 * 退回「门禁未就绪」，文档却还在，用户只能放弃整条流程。这里把决策直接落到
 * 流程状态上，等待器存在时再把同一个结果交给它。
 *
 * @param {object} service
 * @param {object} flow
 * @param {string} sessionId
 * @param {'approve'|'revise'} decision
 */
/**
 * 只认三节：「修改需求」点名了不存在的节，不能静默升级成「整份打回」。
 *
 * 以前这里是一句 filter：认不出的值直接丢掉，丢空之后又被写成 null，
 * 而 null 的既有语义是「整份打回」——用户点错一个节名，得到的是一次
 * 三节全改，事件里也只留下「整份打回」。范围被悄悄放宽，事后无法查证他到底点了哪一节。
 * 现在未知节名当场报错（带 code，路由层据此回 409），流程状态一个字节都不动。
 *
 * 不带节名、或给了空数组，仍然是「整份打回」：那是 R7 定下的约定，不改。
 */
function revisionTargetsOf(value, featureIds = []) {
  if (!Array.isArray(value)) return []
  const wanted = []
  const unknown = []
  for (const item of value) {
    const key = typeof item === 'string' ? item.trim() : ''
    if (!key || unknown.includes(key)) continue
    // 功能 id 与三节同级：用户点「F-2 这条不对」，Agent 该改的是那一条，不是整份重写。
    if (!RESTATEMENT_SECTIONS.includes(key) && !featureIds.includes(key)) {
      unknown.push(key)
      continue
    }
    if (!wanted.includes(key)) wanted.push(key)
  }
  if (unknown.length) {
    const legal = [
      ...RESTATEMENT_SECTIONS.map((key) => key + '（' + RESTATEMENT_SECTION_LABEL[key] + '）'),
      ...(featureIds.length ? ['功能 id（' + featureIds.join(' / ') + '）'] : []),
    ].join(' / ')
    throw Object.assign(
      new Error('「修改需求」只能点名这几节：' + legal + '。收到的是 ' + unknown.join('、') +
        '。这一节不存在——按整份打回会变成你没有点过的决定，所以这次没有生效。'),
      { code: 'revision-target-unknown' },
    )
  }
  return wanted
}

export function decideDoc(service, flow, sessionId, decision, options = {}) {
  // 封闭枚举：这里以前是「只认 revise，其余全当批准」，
  // 于是一个接错线的值（例如 'scope-reopened'）会直接变成一次真的冻结。
  // 现在不认识就报错——宁可这一次不生效，也不能替用户批准。
  if (!WAKE_DECISIONS.doc.has(decision)) {
    throw new Error(
      'decideDoc 只接受 ' + [...WAKE_DECISIONS.doc].join(' / ') + '，收到的是 ' + String(decision) +
      '。这个值不会被执行，也不会被当成批准。',
    )
  }
  if (flow.finished) {
    throw new Error(
      flow.cancelled
        ? '这次流程已被放弃，不能再确认对齐确认。'
        : '流程已经结束，不能再确认对齐确认。',
    )
  }
  // 幂等：同一份文档只生效一次，重复点击不重复冻结、也不重复推进。
  // kind 必须是合法的文档决定（FD-06）：脏 kind 只查 truthy 会让 S1 永远
  // 卡死——用户点批准拿到的是原样带回的脏值，什么也没发生。不算已决定过，
  // 重新走正常决定流程：宁可多批准一次，不能永远卡死。
  if (WAKE_DECISIONS.doc.has(flow.doc?.decision?.kind)) {
    return {
      decision: flow.doc.decision.kind,
      preset: flow.preset,
      frozen: flow.scope?.frozen === true,
      repeated: true,
      risksAccepted: flow.scope?.data?.scope_risks?.risks ?? [],
    }
  }
  if (flow.stage !== 'S1') throw new Error('对齐确认只在 S1 阶段，当前阶段是 ' + flow.stage + '。')
  if (!flow.doc?.at) throw new Error('当前还没有提交对齐确认。')

  const context = gateReceiptContext(flow)
  if (decision === 'revise') {
    commitGateDecision(flow, (flow, record) => {
      // 留住「用户点过修改需求」这件事：客户端据此在空态里说明下一步该做什么。
      const at = nowIso()
      const rawNote = typeof options.revisionNote === 'string' ? options.revisionNote.trim() : ''
      // 2000 字是硬上限：客户端已经先拦一次，这里仍要收口（客户端可以绕过）。
      // 真被截断时在事件里写明，别让「用户写了 3000 字」事后无从查证。
      const revisionNote = rawNote.slice(0, REVISION_NOTE_LIMIT)
      // R7：「这一段不同意」带上节名。收口在这里而不是只信客户端——节名会进事件、
      // 会让唤醒消息点名，写进一个不存在的节名等于让 Agent 去改一段不会出现的文字。
      // R18：认不出的节名不再丢弃。丢掉之后剩空数组，下一行就写成 null，
      // 而 null 的语义是「整份打回」——一次拼错会悄悄变成三节全改。现在当场报错。
      const revisionTargets = revisionTargetsOf(options.revisionTargets, (flow.scopeCycle?.draft?.features ?? []).map((feature) => feature.id))
      flow.doc = {
        html: null,
        // 追问记录不随「修改需求」清空：用户改了需求，之前问清的那几条依然算数，
        // Agent 下一轮接着问没问到的，而不是从头再问一遍。
        grill: flow.doc?.grill ?? null,
        recommendedPreset: null,
        reason: null,
        at: null,
        revisedAt: at,
        decision: { kind: 'revise', at },
        // 用户的修改意见必须留住：唤醒消息要念原文，Agent 才不用反问一遍。
        revisionNote: revisionNote || null,
        // 被点名要改的节：界面据此在重交的文档上标「你上次对这一节提了意见」。
        // 空数组与字段缺失同义（整份打回），所以留空就给 null，别让快照多一种空态。
        revisionTargets: revisionTargets.length ? revisionTargets : null,
      }
      flow.stages.S1 = { ...emptyStage(stageRoundOf(flow, 'S1') + 1), status: 'active' }
      flow.grill.pending = null
      clearGateDiagnostics(flow)
      // 改了需求，旧的白名单不能留着：下一份文档会带新的 scope 过来。
      flow.scopeCycle.draft = null
      flow.scopeCycle.dropped = []
      flow.scopeCycle.risks = []
      // 补录申请单一起作废：用户改的是需求本身，范围要重新谈，
      // 拿旧申请单去核对新 scope 只会报一堆对不上的错。
      flow.scopeCycle.requests = []
      // 改了需求就等于 scope 内容要变：缺口计数必须从零算（G21 原文那句「内容变了就重置」的落点）。
      // 留着它，Agent 改完重交时只要签名碰巧一样，计数就从 2 直接跳到 3，刚改完就被判卡住。
      flow.scopeCycle.strikes = null
      flow.scopeCycle.riskLast = []
      record({ event: EVENT.doc_revised, detail: {
        ...(revisionNote ? { note: revisionNote, ...(rawNote.length > REVISION_NOTE_LIMIT ? { truncated: true, noteLength: rawNote.length } : {}) } : {}),
        // 节名进事件：事后复盘「他到底不同意哪一段」只能靠这一行。
        ...(revisionTargets.length ? { targets: revisionTargets } : {}),
      } })
      saveGateReceipt(flow, context, decision, options)
      options.onCommit?.(flow)
    })
    invalidateQuestionWait(service, sessionId)
    return { decision: 'revise', preset: flow.preset, frozen: false, repeated: false, risksAccepted: [] }
  }

  // R9：这里不再有 'skip' 这个分支（枚举已在上面收口），剩下的两条路都要冻结 scope。
  // 常量留成字面量而不是删掉，是因为 frozenScopeDocument 的这个字段仍然要写、
  // 冷恢复时也仍会被读回来（见 supplementedCommandsOf 的 skipped 传参）。
  const skipped = false
  // 冻结前再规范化一次：草稿来自冷恢复或多次编辑，不能假定它已经干净。
  const normalizedPending = validatedPendingScope(flow.cwd, flow.scopeCycle.draft)
  const pendingScope = normalizedPending.scope
  // 体检也重算：pendingScope 可能来自冷恢复或多次编辑，提交时那份 risks 不能当作当前结论。
  const readiness = scopeReadiness(
    pendingScope.acceptance_criteria,
    pendingScope.commands,
    pendingScope.files_expected_to_change,
    {
      commandSources: pendingScope.command_sources,
      features: pendingScope.features,
      // 冻结前的重算与 S1 交件用同一份判定：草稿可能来自冷恢复，
      // 它写的是「只写标题没写理由」还是「真的写了理由」，得在这里重新认一遍。
      noAcceptanceDeclaration: noAcceptanceDeclarationOf(pendingScope),
      project: projectProfile(flow.cwd),
      supplementedCommands: supplementedCommandList(flow),
    },
  )
  if (readiness.blockers.length) {
    // 结论写回状态：界面靠它显示「这几条必须补」。只抛一句错的话，用户回头再看
    // scope 卡还是「没有缺口」，只能反复点批准、反复被拒。
    commitStrict(flow, (next) => { next.scopeCycle.blockers = readiness.blockers }, '记录 scope 验收阻塞项')
    throw new Error('scope 的验收标准无法核验，不能冻结：\n- ' + readiness.blockers.map((item) => item.message).join('\n- '))
  }
  const risks = readiness.risks
  const scopeRiskNote = typeof options.scopeRiskNote === 'string' ? options.scopeRiskNote.trim().slice(0, 2000) : ''
  if (risks.length && options.acceptScopeRisks !== true) {
    // 拒绝前先把这次的体检结论写回状态：界面靠 pendingScopeRisks 决定要不要弹确认区。
    // 不写回去就会出现「服务端说有缺口、界面说没有」的死循环——用户反复点批准，
    // 每次都被拒，却永远看不到那个能确认缺口的按钮。
    commitStrict(flow, (next) => { next.scopeCycle.risks = risks }, '记录 scope 验收方案缺口')
    throw new Error(
      '这份 scope 有 ' + risks.length + ' 条验收方案缺口，不能直接冻结：\n- ' +
      risks.map(scopeRiskMessage).join('\n- ') +
      '\n请先补 scope（补测试命令、测试文件或写明测量方式），或在确认区明确接受这些缺口后重试（acceptScopeRisks: true）。',
    )
  }
  const frozenAt = nowIso()
  const scopeRisks = risks.length
    ? { accepted: true, ...(scopeRiskNote ? { note: scopeRiskNote } : {}), at: frozenAt, risks }
    : null
  commitFrozenScope(flow, () => frozenScopeDocument(pendingScope, { frozenAt, skipped, scopeRisks }),
    (flow, record, frozen) => {
      flow.doc = { ...flow.doc, decision: { kind: skipped ? 'skip' : 'approve', by: options.auto ? 'auto' : 'user', at: frozen.frozen_at } }
      record({ event: EVENT.scope_frozen, detail: {
        withoutDocApproval: skipped,
        files: frozen.in_scope.files_expected_to_change,
        commands: frozen.in_scope.commands,
        droppedScopeEntries: normalizedPending.dropped,
        scopeRisks: risks.map((item) => item.code),
        // 这次批准里包含哪些补录命令：事后要能回答「这条命令是谁批进来的」。
        supplemented: supplementedCommandList(flow),
      } })
      // 例外要单独留痕：只写 scope.frozen 会让「用户接受过缺口」这件事无从追溯。
      if (risks.length) {
        record({ event: EVENT.scope_risks_accepted, detail: {
          codes: risks.map((item) => item.code),
          acs: risks.flatMap((item) => item.acs),
          // 原因可选：用户写了就留，没写不占位。留痕的核心是「接受了哪些缺口」。
          ...(scopeRiskNote ? { note: scopeRiskNote } : {}),
          decision: skipped ? 'skip' : 'approve',
        } })
      }
      // scope 已冻结：阻塞项的作用期到此结束，留着会让冻结后的界面继续喊「必须补」。
      flow.scopeCycle.blockers = []
      // 申请单与增补轮的作用期到此结束：scope 已按含这些命令的清单冻结，后续再引用只会念旧账。
      flow.scopeCycle.requests = []
      flow.scopeCycle.supplement = null
      // 队列同样按新清单对账：命令既然批进清单，这条诉求就满足了、这条拒绝也过期了。
      reconcileScopeQueues(flow, frozen)
      if (options.auto) recordAutoPass(flow, record, options.autoChecks)
      applyGatePass(flow, skipped ? 'skip' : 'pass', options, record)
      saveGateReceipt(flow, context, decision, { ...options, risks })
      options.onCommit?.(flow)
    })
  abortChildRun(flow)
  invalidateQuestionWait(service, sessionId)
  return { decision: flow.doc.decision.kind, preset: flow.preset, frozen: true, repeated: false, risksAccepted: risks }
}

/**
 * 应用一次门禁决策（S2 / S3 / S4 的出口门禁）。
 *
 * 和对齐确认同一套做法：决策先落流程状态，挂着的工具只是「顺带被告知」。
 * 工具调用中止或宿主重启后，活跃流程仍接受用户确认；
 * 同一阶段重复点击只推进一次。
 *
 * @param {object} service
 * @param {object} flow
 * @param {string} sessionId
 * @param {'pass'|'skip'|'back'|'accept-risk'|'accept-advisories'} decision
 * @param {string} [to]
 */
export function decideGate(service, flow, sessionId, decision, to, options = {}) {
  // 封闭枚举：与 decideDoc 同一口径，任何上游接错线都在这里停下。
  if (!WAKE_DECISIONS.gate.has(decision)) {
    throw new Error(
      'decideGate 只接受 ' + [...WAKE_DECISIONS.gate].join(' / ') + '，收到的是 ' + String(decision) +
      '。这个值不会被执行，也不会被当成通过。',
    )
  }
  if (flow.finished) {
    throw new Error(
      flow.cancelled ? '这次流程已被放弃，不能再确认门禁。' : '流程已经结束，不能再确认门禁。',
    )
  }
  const stage = flow.stage
  if (stage === 'S1') throw new Error('S1 的门禁是对齐确认：请在工作台点「批准并冻结 scope」。')
  const record = flow.stages[stage]
  if (GATE_DECIDED.includes(record.gate)) {
    return { decision, stage, next: flow.stage, repeated: true }
  }
  if (service.gates.hasWaiter(sessionId, 'doc')) {
    throw new Error('冲突：当前挂着的是对齐确认等待。刷新工作台后再确认阶段门禁。')
  }
  // HTTP 与等待器续体都核对快照和例外，避免有等待器时绕过校验。
  if (decision !== 'back' && !gateArtifactReady(flow) && !(decision === 'skip' && canSkipReviewWithoutReport(flow))) {
    throw new Error('当前阶段还没有可确认的产物：等 Agent 把 ' + STAGE_LABEL[stage] + ' 的结果交上来再点。')
  }
  // 接受缺口是一次「有人看过并认了」的签署，不是一个可以用参数表达的动作：
  // 没有服务端签发的凭据，任何本地进程都能替用户签下这句「已明确接受」。
  // 凭据校验排在 gateValidation 之前，是因为它判的正是「谁在签」，而不是「签得对不对」。
  let signedOptions = options
  if (decision === 'pass' && stage === 'S4') {
    try {
      signedOptions = manualSignoffOptions(service, flow, options)
    } catch (error) {
      recordGateRejected(flow, decision, error)
      throw error
    }
  }
  // skip 不在此列：它说的是「我不看这一关」，回执也如实这么写，不冒充「已明确接受缺口」。
  if (decision === 'pass' && flow.stage === 'S4' && options.acceptUncovered === true) {
    try {
      signedOptions = { ...signedOptions, gapSignature: gapSignatureSource(service, flow, options) }
    } catch (error) {
      recordGateRejected(flow, decision, error)
      throw error
    }
  }
  try {
    gateValidation(flow, decision, signedOptions)
  } catch (error) {
    // N11：点不动的时候浏览器拿到 409，Agent 那边什么都不知道，用户只能看着
    // 一个没有原因的失败干等。先把原因落成事件（点按钮、等待器续体都覆盖），
    // 再由路由层负责叫醒 Agent；错误照旧抛给调用方，签收行为不变。
    recordGateRejected(flow, decision, error)
    throw error
  }
  // 先落盘，再通知：醒来的一方读到的就是唯一真相（盘上的阶段与门禁状态）。
  // 顺序反过来的话，通知先到、状态后到，等待方就得自己猜这次决定是什么。
  // 退回单由点按钮的那一侧声明（trigger / reason / note / evidence），服务端只校验不再反推：
  // 同一个「S2 → S1」可能是用户主动改范围，也可能是补命令，反推只能得到 user，
  // 按它统计「评审侧退回占比」一定算错（G28）。
  let backOrder = null
  if (decision === 'back') {
    // 发起方必须由点按钮的那一侧说明：分不清「用户主动退回」与「补命令退回」，
    // 按它统计「评审侧退回占比」一定算错（G28）。缺失或非法都直接拒绝，不猜。
    const declared = typeof options.trigger === 'string' ? options.trigger.trim() : ''
    if (!ROLLBACK_TRIGGERS.includes(declared)) {
      throw new Error(
        '退回单必须声明合法的发起方：只接受 ' + ROLLBACK_TRIGGERS.join(' / ') +
        '，收到的是 ' + (declared || '（空）') + '。这次退回没有执行，请刷新工作台后重试。',
      )
    }
    const trigger = declared
    backOrder = {
      trigger,
      reason: options.reason,
      note: options.note ?? '',
      evidence: Array.isArray(options.evidence) && options.evidence.length ? options.evidence : rollbackEvidence(flow, trigger),
    }
    commitGateDecision(flow, (next, record) => {
      rollbackTo(next, to === 'S1' ? 'S1' : 'S2', backOrder, { record })
      options.onCommit?.(next)
    })
    settleReopenedWard(flow)
    abortChildRun(flow)
  } else {
    passGate(flow, decision, signedOptions)
  }
  invalidateQuestionWait(service, sessionId)
  // 退回单跟着决定一起发给等待器：消费端据此落同一条账，不再自己猜 trigger。
  const delivered = service.gates.notify(
    sessionId,
    { type: 'decision', decision, to, applied: true, ...(backOrder ?? {}) },
    'gate',
  )
  if (delivered === 'kind-mismatch') {
    // 已检查阶段等待类型；真走到这里说明等待器在这两步之间换了人。
    // 状态已经推进，但绝不能假装送达：把冲突说清楚，别让挂着的工具空等。
    throw new Error('冲突：门禁结果没能送达——挂着的等待器已经换成了别的类型。状态已推进，请刷新工作台核对。')
  }
  return { decision, stage, next: flow.stage, repeated: false, delivered: delivered === 'delivered' }
}

/**
 * 当前阶段是否已经交过产物、可以确认门禁。
 * 门禁按钮等产物落地才可用：避免用户提前点掉一个还没做的阶段。
 */
export function gateArtifactReady(flow) {
  if (flow.stage === 'S2') return hasDevSummary(flow)
  if (flow.stage === 'S3') return Boolean(flow.review)
  if (flow.stage === 'S4') return Boolean(flow.test)
  return false
}
