/**
 * dsh-flowgate · 工作台路由与按钮动作
 *
 * 界面只做「拉数据 + 渲染 + 按钮回调」：路由拿到的每个动作都要落到同一条状态机上，
 * 所以按钮、工具调用、自动门禁三条路径共用 lib/decisions.js 的决策函数，这里只负责
 * 解析请求、挑出参数、把结果包成视图。
 *
 * 依赖方向：routes → decisions / flow / hub / profile / store / write / guard / limits，不反向 import lib/index.js。
 * 服务实例由插件入口通过 routes(scoped, register, service) 传入。
 */

import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import { EVENT } from './events.js'
import { evidenceStateOf } from './acceptance.js'
import { BUILTIN_RULES, GATE_WAIT_MAX_MINUTES, GATE_WAIT_MIN_MINUTES, PRESETS, RULE_SOURCE_LABEL, STAGES, STAGE_KEYS, STAGE_LABEL } from './stages.js'
import { LAYOUT_EVIDENCE_LIMIT, MEASUREMENT_LIMIT, REVISION_NOTE_LIMIT, assertBriefSize, clampText } from './limits.js'
import { agentNote } from './notes.js'
import { projectSummary } from './profile.js'
import { deleteCleanupSnapshots, isDirectory, listCleanupSnapshots, readShellOutput } from './store.js'
import { applyBestEffort, commitFlowChange, commitStrict } from './write.js'
import { activeAngles, activeDirections, activeRules, advisoryAcceptanceOf, canSkipReviewWithoutReport, credentialProblem, currentSnapshot, gateRequestOf, gateValidation, isCurrentStageRound, resolveDirections, reviewDefectsOf, ruleCatalog, runtimeOf, stageRoundOf, testReportId } from './flow.js'
import { stageConfig, workspaceStage } from './workspace.js'
import { cancelFlow, changePreset, decideDoc, decideGate, decideToolAllowlistEntry, declineScopeCommands, declineScopeFiles, gateArtifactReady, gateReceiptOf, passGate, presetChangeOf, requestToolAllowlist, requireRunning, FLOW_PAUSED_MESSAGE, revisionActionText, supplementScopeCommands, supplementScopeEntries, trimScopeCommands } from './decisions.js'
import { clientState } from './runtime.js'
import { compareKey, normalizeScopeEntry, reconcileScopeFiles, scopeViewOf } from './scope.js'
import { normalizeToolAllowlist } from './guard.js'
import { prepareRequirement, RESTATEMENT_SECTION_LABEL } from './requirements.js'
import { HubError, hubCurrentFlow, hubFlowForWorkspace, hubFlowIsActive, hubFlows, hubMemberSummary, hubRegistryLabel, hubRegistrySummaries, hubRules, hubWorkspaceMatcher, loadHubRegistry, registerHubMember, removeHubMember, requireHubWorkspacePath, validateHubStages } from './hub.js'
import { registerModuleRevision } from './revisions.js'
import { cwdOfSession, sessionHeaderOf, sessionIdForWorkspace, sessionIdOf } from './session.js'

export const FLOWGATE_MODULE_REVISION = '60bebe4ee4a976c2a3ae74dfc5674e430183be621694bfd4f71804bcc664ef4a'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/** 插件在宿主上的 HTTP 前缀；路由与客户端共用这一个值。 */
const API_BASE = '/api/flowgate'

const nowIso = () => new Date().toISOString()

/**
 * 用户可纠正的动作拒绝：带上稳定 code，路由据此回 4xx。
 *
 * 与普通 Error 的区别只有一个，但很关键——普通 Error 一律按「动作被拒」处理，
 * 于是代码缺陷（引用了不存在的名字、类型用错）和「你填的分钟数越界」共用同一个出口，
 * 排查的人会先去怀疑参数。程序缺陷必须走 500。
 */
class ActionError extends Error {
  constructor(message, { status = 409, code = 'action-rejected' } = {}) {
    super(message)
    this.name = 'ActionError'
    this.status = status
    this.code = code
  }
}

/** 四阶段现值：只改一阶段时其余按现状带回，整体保存不丢别人的设置。 */
function stagesOfWorkspace(service, cwd) {
  const current = service.workspaceOf(cwd)
  return Object.fromEntries(STAGES.map((stage) => [stage, workspaceStage(current, stage)]))
}

export function workbenchEvidenceOf(flow, acceptance) {
  return flow.stage === 'S4' ? { evidenceState: evidenceStateOf(flow, acceptance) } : {}
}

/** 工作台范围卡片使用同一批准条款，并附上界面需要的历史标记。 */
export function workbenchScopeOf(flow) {
  const { frozen, withoutDocApproval, lastSupplement, data } = flow.scope ?? {}
  return {
    ...scopeViewOf(flow),
    frozen: frozen === true,
    withoutDocApproval,
    lastSupplement,
    scopeRisks: data?.scope_risks ?? null,
    features: data?.in_scope?.features ?? [],
    sharedContracts: data?.in_scope?.shared_contracts ?? [],
  }
}

/** 每个实际改动的文件一行，范围外文件排在前面。 */
export function workbenchDevChangesOf(flow) {
  const changes = flow.devChanges
  if (!changes) return changes
  const pathKey = (path) => {
    const normalized = normalizeScopeEntry(flow.cwd, path)
    return normalized ? compareKey(normalized) : null
  }
  // 对账口径只有一处（lib/scope.js 的 reconcileScopeFiles）：界面、S2 交件回执、
  // 自动放行判据必须读同一份结论，否则「界面说没动」与「判据说空跑」会变成两件事。
  const reconcile = reconcileScopeFiles(flow, changes)
  const approved = reconcile?.approved ?? new Map()
  const rows = (changes.fileChanges ?? [...new Set(changes.files ?? [])].map((path) => ({
    path, isNew: changes.untracked?.includes(path) ?? false,
  }))).map(({ path, intent, added, removed, isNew }) => {
    const key = pathKey(path)
    const entry = key && approved.get(key)
    return {
      path,
      intent: intent ?? (entry ? '冻结范围第 ' + entry.position + ' 项' : '未声明'),
      added: added ?? null,
      removed: removed ?? (isNew ? 0 : null),
      isNew,
      inScope: Boolean(entry),
    }
  })
  rows.sort((left, right) => Number(left.inScope) - Number(right.inScope))
  // approved 只是逐行起名用的内部结构，不往外投影；对账结论本身由 reconcileScopeFiles 给。
  const { approved: _approved, ...counts } = reconcile ?? {}
  const { fileChanges: _fileChanges, ...summary } = changes
  return { ...summary, rows, reconcile: reconcile ? counts : null }
}

export function workbenchReviewDefectsOf(flow) {
  const reviewDefects = reviewDefectsOf(flow)
  return flow.stage === 'S2' ? { reviewDefects, reviewDefectRound: stageRoundOf(flow) } : {}
}

// 绑定回退会清除的工作轮次和产物。普通轮询和同一门禁的等待重挂不改变版本。
export function rollbackRevisionOf(flow) {
  const stage = flow.stage
  const request = gateRequestOf(flow.stages[stage])
  const identity = [
    flow.id, stage, flow.finished, flow.rollbacks?.total,
    flow.scopeCycle?.epoch, flow.scope?.frozenAt, flow.doc?.at,
    request?.id,
    stage === 'S2' && flow.devChanges ? flow.snapshot?.id ?? true : null,
    flow.review?.id, flow.test?.id,
    (flow.scopeCycle?.pendingCommands ?? []).map((entry) => entry.command),
  ]
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex')
}

function actionTarget(flow) {
  return { flowId: flow.id, stage: flow.stage, revision: rollbackRevisionOf(flow) }
}

function revisionTarget(flow) {
  return { ...actionTarget(flow), defect: createHash('sha256').update(JSON.stringify([
    flow.reviewDefects?.kind, flow.reviewDefects?.at, flow.reviewDefects?.items,
  ])).digest('hex') }
}

function matchesTarget(expected, target) {
  return expected && Object.entries(target).every(([key, value]) => expected[key] === value)
}

function pauseTarget(flow) {
  return { ...actionTarget(flow), pauseRevision: flow.pauseRevision ?? null }
}

// 产物没交时，每个阶段要缺的东西不是同一件：说成「没有可确认的评审报告」
// 会让 S2 的用户以为自己在等一份根本不存在的报告。
function missingArtifactReason(flow) {
  if (flow.stage === 'S3') return '当前没有可确认的评审报告。'
  if (flow.stage === 'S4') return '当前没有可确认的测试报告。'
  if (flow.stage === 'S2') return '当前没有可确认的开发交付：门禁还没开。'
  return '当前没有可确认的产物。'
}

/**
 * 工作台这一屏能点的决策。
 *
 * R12：以前无论走到哪一阶段都返回同一组七个键，S1 的视图里能读到「通过评审」，
 * S4 的视图里能读到「接受非阻塞建议」——它们当然都 allowed=false，但界面必须逐处记得判，
 * 漏一处就是「按钮能点、点下去报错」。现在键集合按阶段裁剪：这一屏只放此刻真的存在的决策，
 * 客户端照读也不会读到本阶段不存在的动作（判据 4：门禁不能更容易被点过而不更容易被核对）。
 */
export function workspaceActionsOf(flow, workspace, attached = true) {
  const target = actionTarget(flow)
  const request = gateRequestOf(flow.stages[flow.stage])
  const reviewId = flow.review?.id
  function presetAction(preset) {
    const preview = presetChangeOf(flow, preset, workspace)
    return { ...preview, action: 'preset', payload: { preset, expected: preview.expected } }
  }
  // 结束态没有任何能点的决策：主按钮区在那时本来就整块不渲染。
  if (flow.finished) return {}
  // 档位与暂停跨阶段成立：切档位会重开 S1，暂停与产物无关，所以两者随每个阶段一起给。
  const preset = { fast: presetAction('fast'), strict: presetAction('strict') }
  const shared = {
    preset, upgrade: preset.strict,
    ...(attached && !flow.cancelled ? {
      pauseControl: { action: flow.pausedAt ? 'resume' : 'pause', payload: { expected: pauseTarget(flow) } },
    } : {}),
  }
  function gateAction(decision, extra = {}) {
    const payload = { decision, reviewId, expected: target, ...(request?.id ? { gateId: request.id } : {}), ...extra }
    let reason = ''
    // 门禁产物已交才谈得上决策：否则 gateValidation 报的是「报告里的问题」，
    // 而实际情况是「还没有报告」——两者给出的下一步完全不同。
    if (!gateArtifactReady(flow) && !(decision === 'skip' && canSkipReviewWithoutReport(flow))) reason = missingArtifactReason(flow)
    else {
      // 这里只预检按钮可用性。实际签收重新校验工作台凭据与逐项选择。
      const preview = flow.stage === 'S4'
        ? { ...payload, testId: testReportId(flow.test), acceptUnsignedManual: true, acceptUncovered: true, acceptExcluded: true }
        : payload
      try { gateValidation(flow, decision, preview) } catch (error) { reason = error.message }
    }
    return { allowed: !reason, reason, action: 'gate', payload }
  }
  const canRevise = !!flow.reviewDefects?.items?.length
  const revise = {
    allowed: canRevise, reason: canRevise ? '' : '当前没有需要补证据的报告。',
    action: 'requestRevision', payload: { expected: revisionTarget(flow) },
  }
  if (flow.stage === 'S1') {
    const pendingDoc = Boolean(flow.doc?.html) && !flow.doc?.decision
    const docAction = (decision) => ({
      allowed: pendingDoc,
      reason: pendingDoc ? '' : '当前没有待确认的对齐确认。',
      action: 'doc',
      payload: { decision, ...(request?.id ? { gateId: request.id } : {}) },
    })
    return { docApprove: docAction('approve'), docRevise: docAction('revise'), ...shared }
  }
  if (flow.stage === 'S2') return { passDev: gateAction('pass'), ...shared }
  if (flow.stage === 'S3') {
    const advisory = advisoryAcceptanceOf(flow)
    return {
      passReview: gateAction('pass'),
      ...(canSkipReviewWithoutReport(flow) ? { skipReview: gateAction('skip') } : {}),
      acceptAdvisories: gateAction('accept-advisories', { advisoryIds: advisory.advisoryIds }),
      acceptRisk: gateAction('accept-risk'),
      requestRevision: revise,
      ...shared,
    }
  }
  if (flow.stage === 'S4') return { passTest: gateAction('pass'), requestRevision: revise, ...shared }
  return { ...shared }
}

const RECEIPT_ACTIONS = new Set(['gate', 'doc', 'preset', 'upgrade', 'cancel', 'answer', 'requestRevision', 'pause', 'resume'])
const RECEIPT_LIMIT = 128

function actionReplay(flow, action, payload, requestId) {
  if (requestId == null || !RECEIPT_ACTIONS.has(action)) return {}
  if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(requestId)) {
    throw new ActionError('请求标识格式无效。', { status: 400, code: 'request-id-invalid' })
  }
  const ordered = (value) => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, ordered(value[key])])) : value
  const fingerprint = createHash('sha256').update(JSON.stringify([action, ordered(payload)])).digest('hex')
  const old = flow?.actionReceipts?.find((entry) => entry.id === requestId)
  if (old) {
    if (old.fingerprint !== fingerprint) throw new ActionError('该请求标识已经用于另一项操作。', { code: 'request-id-conflict' })
    return { receipt: { id: requestId, replayed: true } }
  }
  return { onCommit(next) {
    next.actionReceipts = [...(next.actionReceipts ?? []).slice(1 - RECEIPT_LIMIT), { id: requestId, fingerprint }]
  }, response: { id: requestId, replayed: false } }
}

function json(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/**
 * 界面启动后投递给 Agent 的那条消息：把档位与需求原文交代清楚，并指定下一步动作。
 */
function wakeMessage(flow, workspace) {
  const label = PRESETS[flow.preset]?.label ?? flow.preset
  const lines = ['【流程工作台】已启动一次四阶段流程（档位：' + label + '），当前阶段 S1 需求分析。']
  // R25：先让 Agent 知道这个仓库是什么，再读需求原文——否则它只能拿通用技术词问通用问题。
  const projectLine = projectSummary(flow.cwd)
  if (projectLine) lines.push(projectLine)
  if (flow.brief) {
    lines.push('需求原文：', flow.brief)
    lines.push(
      '',
      '请接着做 S1：先调用 flowgate_status 确认状态，然后一次只问一个关键决策问题——用户正在会话里对话时用宿主原生的 ask_user_question，需要跨会话保留的卡片时才用 flowgate_ask；需求原文里已经写清楚的内容不要重复问。问完后用 flowgate_doc 提交对齐确认与 scope。',
      '需求分析以「需求原文」为唯一依据：流程标题只是界面显示用的短名，不替代原文，也不得据它增删目标、约束或验收标准；两者不一致时一律以原文为准。',
      '这是同一条流程的 S1，不是一次单独的需求分析：flowgate_doc 返回 approve 后立刻继续 S2 开发，此后每个门禁通过都直接进入下一阶段，直到流程验收结束或用户放弃——不要在阶段交界处停下等用户再说一句。S1 本身不写代码，也不要跳过任何门禁。',
      '追问要问到共识再动手：一次只问一个关键决策，把模糊表述、隐含假设和关键取舍逼出来，答完接着问下一个，直到没有未决问题或只剩用户能拍板的事——问一句就收工不算做完 S1。',
    )
  } else {
    // 用户可能只是点了「开始需求分析」，一个字都没留。这时候「需求分析」不能变成
    // 照着这四个字自己编一个需求去分析——S1 的第一步必须是问清目标。
    lines.push('用户这次没有填写需求描述，可能只是点了「开始需求分析」就进来了。')
    lines.push(
      '',
      '请接着做 S1：先调用 flowgate_status 确认状态，然后只问一个问题——这次要做什么。用户就在会话里，直接用宿主原生的 ask_user_question 问（需要跨会话保留的卡片时才用 flowgate_ask）。不要自己假设目标，不要直接产出对齐确认，也不要写代码。',
      '问清楚目标后同样一路走完四阶段：对齐确认获批就直接进入 S2，不要在阶段交界处停下等用户再发一句。',
      '追问要问到共识再动手：一次只问一个关键决策，把模糊表述、隐含假设和关键取舍逼出来，答完接着问下一个，直到没有未决问题或只剩用户能拍板的事——问一句就收工不算做完 S1。',
    )
  }
  const analysis = stageConfig(flow, 'S1', workspace)
  lines.push('需求分析规则（来源：' + RULE_SOURCE_LABEL[analysis.source] + '）：')
  for (const rule of analysis.items) lines.push('- ' + rule.name + '：' + rule.points.join('；'))
  return lines.join('\n')
}

/**
 * 唤醒当前会话的 Agent。
 *
 * 界面点「开始需求分析」只创建流程状态，Agent 并不知道流程开了；不补一条消息，
 * S1 会一直停在「进行中」等用户自己在对话里再说一句。这里用宿主的 agents 服务
 * 取 live agent，再用 followup 排一条 user 消息。取不到时降级：界面提示用户开口。
 */
function deliverToAgent(service, flow, text) {
  const record = { at: nowIso(), ok: false, reason: '' }
  const agents = service.ctx && typeof service.ctx.get === 'function' ? service.ctx.get('agents') : null
  const agent = agents && typeof agents.get === 'function' ? agents.get(flow.sessionId) : null
  if (!agent || typeof agent.followup !== 'function') {
    record.reason = '宿主没有返回这个会话的 Agent。'
    return record
  }
  try {
    agent.followup({
      id: 'm_' + randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'user' },
    })
    record.ok = true
  } catch (error) {
    record.reason = error?.message ?? String(error)
  }
  return record
}

function wakeAgent(service, flow) {
  const record = deliverToAgent(service, flow, wakeMessage(flow, service.workspaceOf(flow.cwd)))
  service.nudges.set(flow.sessionId, record)
  return record
}

/**
 * 门禁决策落地后给 Agent 的跟进消息。
 *
 * 界面上的点击只改流程状态；Agent 那边等门禁的工具如果已经被中断（工具调用超时、
 * 宿主重启、新的门禁取代旧的），没有这条消息，流程就停在阶段交界处——阶段已经推进，
 * 却没有人叫醒 Agent，用户必须自己再发一句。
 */
function gateWakeText(flow, lead) {
  const head = '【流程工作台】' + lead
  // 放弃优先于结束：放弃的流程 finished 也可能为真，先说「已放弃」，别让 Agent 接着推进。
  if (flow.cancelled) return head + '\n这次流程已放弃，停下手上的阶段工作，等用户重新开始。'
  if (flow.finished) return head + '\n四个阶段已经全部结束，不需要再推进阶段。'
  return (
    head +
    '\n进入 ' + flow.stage + '（' + STAGE_LABEL[flow.stage] + '）。' +
    '先调用 flowgate_status 读取当前有效规则、ID 与要点。现在直接开始 ' + flow.stage + ' 的工作，不要在阶段交界处停下等用户再说一句。' +
    // 这条消息只是状态通知：决策已经落进流程状态，Agent 再执行一次阶段切换就会把刚重做的产物清掉。
    '\n这是状态通知，不是要求你再切一次阶段：决策已经落地，不要再次回退，也不要重新提交上一个门禁的产物。'
  )
}

/** 决策已落地但没有等待器接着跑时，补一条消息把 Agent 叫醒；记录留下来给界面降级提示。 */
function wakeAfterGate(service, flow, lead) {
  return deliverToAgent(service, flow, gateWakeText(flow, lead) + (flow.remediation ? '\n' + agentNote(flow) : ''))
}

/**
 * 对齐确认决策的跟进消息。
 *
 * 「修改需求」和「批准/跳过」的下一步完全不同：修改时 scope 还没冻结，Agent 必须回去改文档
 * 而不是开始写代码，所以不能和批准共用一句「scope 已冻结」。
 */
function docWakeText(flow, decision) {
  const head = '【流程工作台】'
  if (decision === 'revise') {
    const note = typeof flow.doc?.revisionNote === 'string' ? flow.doc.revisionNote.trim() : ''
    // R7：点了「这一段不同意」时点名是哪一节——只写「用户不同意」等于让它自己找。
    const targets = Array.isArray(flow.doc?.revisionTargets) ? flow.doc.revisionTargets : []
    const target = targets.length
      ? '用户点名要改的是「' + targets.map((key) => RESTATEMENT_SECTION_LABEL[key] ?? key).join('」「') + '」这一节：' +
        '只改这一节即可，其余两节保持原样（改了要在重新提交时说明为什么）。\n'
      : ''
    return (
      head + '用户要求修改对齐确认，scope 尚未冻结。\n' +
      target +
      (note ? '修改意见原文：\n' + note + '\n' : '用户这次没有填写修改意见：先问清要改什么，不要自己猜。\n') +
      '进入 ' + flow.stage + '（' + STAGE_LABEL[flow.stage] + '）：' +
      '按上面的意见改完后重新提交 flowgate_doc，不要在阶段交界处停下等用户再说一句。'
    )
  }
  // R9：只剩「批准」这一条（revise 在上面已经返回），文案不再分叉。
  return gateWakeText(flow, '对齐确认已批准，scope 已冻结。')
}

/** 对齐确认决策已落地但没有等待器接手时补一条消息；和门禁共用同一条投递路径。 */
function wakeAfterDoc(service, flow, decision) {
  return deliverToAgent(service, flow, docWakeText(flow, decision))
}

/**
 * 追问答案的跟进消息。
 *
 * 等待被中断（等待器被顶掉、流程重挂）时卡片仍然留在工作台（不清 pending），用户这时点选，
 * 答案照样算数——但 Agent 那边的工具早就返回了，没有这条消息它会以为用户没回答，重复问同一个问题。
 * 等满上限不是这种情况：那条路会把流程暂停，点选先被 requireRunning 拦下，用户要先点「恢复」，
 * 走的是 wakeAfterResume 那条消息。
 */
function askWakeText(flow, record) {
  // 「先不定」不是答案：这条消息要让 Agent 知道那一项还悬着，而不是以为拿到了答复。
  if (record.deferred === true) {
    return (
      '【流程工作台】用户对你这一问说「先不定」：' + record.question + String.fromCharCode(10) +
      '这一项没有定下来。把它原样写进 open_questions：交件会被退回要求再问一次；' +
      '再问还是不定，流程会暂停等他回来。不要替用户假设答案。'
    )
  }
  const answer = record.custom || record.selected.join('、')
  return (
    '【流程工作台】用户回答了你的追问「' + record.question + '」：' + answer + '\n' +
    '这条回答已经记进流程状态（flow.grill.answered），追问卡片已收起。' +
    '继续 ' + flow.stage + '（' + STAGE_LABEL[flow.stage] + '）：不要重新提同一个问题，也不要替用户假设别的答案。'
  )
}

function wakeAfterAnswer(service, flow, record) {
  return deliverToAgent(service, flow, askWakeText(flow, record))
}

/**
 * 暂停恢复后的跟进消息。
 *
 * 追问超时会把流程停下来（pauseReason 为 ask-timeout）：那道题留在 grill.pending 里
 * 没清，但 Agent 那边的等待早就返回了。用户点「恢复」只是松开了刹车——不叫它一声，
 * 它会以为用户还没回来，流程就停在「已恢复、没人干活」上。
 *
 * 只在这种恢复里发：用户主动暂停/恢复时没有待答的题，不该凭空多一条消息。
 */
function resumeWakeText(flow) {
  // 两种暂停各留一份题面：超时留下的是 pending（卡片还在），
  // 「先不定」两次留下的是 reask（卡片已收起，这一项还悬着）。
  const pending = flow.grill?.pending ?? flow.grill?.reask
  const fromReask = !flow.grill?.pending
  const head = '【流程工作台】用户点了「恢复」，流程已从暂停中恢复。'
  const options = (Array.isArray(pending.options) ? pending.options : [])
    .map((option, index) => (index + 1) + '. ' + option.label + (option.tradeoff ? '——' + option.tradeoff : ''))
    .join('\n')
  return head + (fromReask
    ? '\n这一项用户上次说「先不定」，现在他回来了，再问一次：\n'
    : '\n还有一道追问在等你回答，用户现在回来了：\n') +
    '问题：' + pending.question + '\n' +
    (options ? '选项：\n' + options + '\n' : '') +
    '用 flowgate_ask 把这一问原样重新问一遍（问题与选项不要改写），然后等用户回答。'
}

function wakeAfterResume(service, flow) {
  return deliverToAgent(service, flow, resumeWakeText(flow))
}

/**
 * N11：产物被拦下时给 Agent 的那条消息。
 *
 * 要点是「只补证据」：退回开发修复会把整份报告清空、重走一整轮 S3，
 * 而这里的问题是报告里几处证据对不上。消息必须把「补哪几条、补完调哪个工具、
 * 不要重跑全部角度」讲清楚，否则 Agent 最省事的做法还是整份重来。
 */
function revisionWakeText(flow, defects) {
  const stage = defects.stage ?? flow.stage
  const items = Array.isArray(defects.items) ? defects.items : []
  const tool = stage === 'S4' ? 'flowgate_test' : 'flowgate_review'
  return [
    // R17：按钮叫什么由产物种类决定，阶段只决定「补完调哪个工具」。
    '【流程工作台】用户在 ' + stage + ' 的工作台上点了「' + revisionActionText(defects.kind) + '」。',
    '你交的' + (stage === 'S4' ? '测试报告' : '评审报告') + '已经保存，但下面这些地方自己没有站住，门禁没有打开：',
    ...items.map((item, index) => (index + 1) + '. ' + item),
    '请只补这些证据，然后重新调用 ' + tool + ' 提交本阶段产物：',
    '- 不要退回开发，也不要重跑全部角度：已经核实的发现和结论原样保留。',
    '- 位置与描述对不上的发现，要么补上能对上的证据（文件 + 行号 + 原文片段），要么把严重度降为 MINOR。',
    '- 这是第 ' + (defects.attempts ?? 1) + ' 次请求。补齐后重新交件，门禁会重新打开。',
  ].join('\n')
}

/**
 * N11：门禁点了没过，把同一句原因发给 Agent。
 *
 * 失败以前只回到浏览器：用户看到一句报错，Agent 那边一直安静，以为门禁还开着。
 * 事件由 decideGate 先落盘，这里只负责叫醒——顺序不能反，Agent 醒来要能读到原因。
 */
function wakeAfterRejected(service, sessionId, info) {
  const flow = service.get(sessionId)
  if (!flow) return null
  const text = [
    '【流程工作台】用户点了 ' + (info.stage ?? flow.stage) + ' 的门禁，但校验没有通过，这次点击没有生效。',
    '原因：' + (info.reason || '（没有给出原因）'),
    '流程状态没有任何变化，门禁还停在原地。请按这条原因补齐后重新提交本阶段产物，不要让用户再点一次同样的按钮。',
  ].join('\n')
  const record = deliverToAgent(service, flow, text)
  service.nudges.set(sessionId, record)
  return record
}

/** 验收记录里实际引用到的回执 id：这些回执是「已通过」的支撑，不能淘汰。 */
function referencedEvidenceIds(flow) {
  const ids = new Set()
  for (const entry of [...(flow.test?.acceptance ?? []), ...(flow.review?.acceptance ?? [])]) {
    if (entry && typeof entry.evidenceId === 'string' && entry.evidenceId) ids.add(entry.evidenceId)
  }
  return ids
}

/**
 * 应用一次客户端操作。返回新的视图；无法应用时抛错。
 */
async function applyAction(service, sessionId, action, payload, requestId) {
  const pauseControl = action === 'pause' || action === 'resume'
  // R13：补录申请可以由子会话提出——Agent 没有自己的工作台会话，它只能在父会话的流程里干活。
  // 这里只放宽 supplement-scope 一个动作，其余动作仍然只认流程所属的那个会话：
  // 「能申请」不等于「能批准」，补录还要过 AC 举证核对，核的是用户在 S1 批过的那条验收标准。
  const flow = service.get(sessionId) ?? (action === 'supplement-scope'
    ? service.flowForSession(sessionHeaderOf(service, sessionId))
    : null)
  if (pauseControl) {
    const header = sessionHeaderOf(service, sessionId)
    const cwd = header?.cwd
    if (!header || header.delegationDepth > 0 || service.ownerOf(sessionId) !== sessionId
      || typeof cwd !== 'string' || !isAbsolute(cwd)
      || (flow && (flow.sessionId !== sessionId || !hubWorkspaceMatcher(cwd)(flow.cwd)))) {
      throw new ActionError('请在这条流程所属的工作区会话操作。', { status: 403, code: 'flow-context-mismatch' })
    }
  }
  const replay = actionReplay(flow, action, payload, requestId)
  if (replay.receipt) return { ...service.view(sessionId), actionReceipt: replay.receipt }
  const { onCommit } = replay
  if (pauseControl) {
    // R15：四种失败以前共用一句「流程状态已变化」——状态其实一点没变，
    // 缺的是调用方没递上来的那一项。按下面的顺序逐个说清，别让调用方去刷新一份没变的视图。
    if (!flow) throw new ActionError('当前会话没有流程，无法暂停或恢复。', { code: 'action-stale' })
    if (flow.finished || flow.cancelled) {
      throw new ActionError('这条流程已经' + (flow.finished ? '结项' : '放弃') + '，暂停与恢复都不再适用。', { code: 'action-stale' })
    }
    if (Boolean(flow.pausedAt) !== (action === 'resume')) {
      throw new ActionError(action === 'pause'
        ? '这条流程已经在暂停中，不需要重复暂停。'
        : '这条流程当前没有暂停，没有可恢复的状态。', { code: 'action-stale' })
    }
    const pauseProblem = credentialProblem(payload?.expected, pauseTarget(flow))
    if (pauseProblem) throw new ActionError(pauseProblem, { code: 'action-stale' })
    const result = service.setPaused(flow, action === 'pause', { hint: payload?.resumeHint, onCommit })
    // 追问超时暂停的流程：恢复只是松开了刹车，Agent 那边还不知道自己该回来。
    // 那道题还留在状态里（超时不清理 pending），这条消息让它原样重新问一遍。
    if (action === 'resume' && result.changed && (flow.grill?.pending || flow.grill?.reask)) {
      service.nudges.set(sessionId, wakeAfterResume(service, flow))
    }
    const view = service.view(sessionId)
    return result.changed && replay.response ? { ...view, actionReceipt: replay.response } : view
  }
  if (flow?.pausedAt) throw new ActionError(FLOW_PAUSED_MESSAGE, { code: 'flow-paused' })

  if (action === 'start') {
    // 界面一键启动：客户端只带 sessionId，标题与档位都可以省略。
    // 拒绝判定不在这里复写：会话已有一条、这片目录已有一条，两句话都在 service.start 里，
    // 这里只负责把工作目录交过去。分开写一份的后果是改一处忘一处，界面与工具端各说各话。
    const cwd = cwdOfSession(service, sessionId)
    if (!cwd) {
      throw new Error('无法确定当前会话的工作目录，界面启动失败。可以让 Agent 调用 flowgate_start 启动，或确认这个会话已经绑定项目目录。')
    }
    const title = typeof payload?.title === 'string' ? payload.title.trim() : ''
    const brief = typeof payload?.brief === 'string' ? payload.brief : ''
    const created = service.start(sessionId, cwd, title || undefined, payload?.preset ?? 'fast', brief)
    // 状态建好了，Agent 还不知情：补一条消息让它接着做 S1。
    service.nudges.set(sessionId, wakeAgent(service, created))
    return service.view(sessionId)
  }
  const backToScope = action === 'gate' && payload?.decision === 'back' && payload?.to === 'S1'
  const rollbackStale = () => new ActionError('这次退回确认已过期。请重新查看当前门禁并确认。', { code: 'rollback-stale' })
  // 签收只作用于客户端看到的门禁。相同签收重试只返回视图，不再通知或推进。
  if ((action === 'doc' || action === 'gate') && payload?.gateId != null) {
    const { gateId, decision } = payload
    const receipt = typeof gateId === 'string' && flow ? gateReceiptOf(flow, gateId) : null
    if (receipt) {
      const receiptAction = receipt.stage === 'S1' ? 'doc' : 'gate'
      const receiptDecision = receipt.decision === 'reject' ? 'back' : receipt.decision
      const sameBackTarget = decision !== 'back' || (receipt.next === 'S1') === backToScope
      if (!onCommit && receiptAction === action && receiptDecision === decision && sameBackTarget
        && !['cancelled', 'reopened'].includes(decision)) return service.view(sessionId)
    }
    const request = flow && gateRequestOf(flow.stages[flow.stage])
    const currentAction = flow?.stage === 'S1' ? 'doc' : 'gate'
    if (receipt || !request?.id || request.id !== gateId
      || ['blocked', 'decided'].includes(request.endKind) || currentAction !== action) {
      if (backToScope) throw rollbackStale()
      throw new ActionError('这张门禁已经收尾或已更换。请刷新后查看当前门禁。', { code: 'gate-stale' })
    }
  }
  if (backToScope) {
    const expected = payload.expected
    if (!flow || flow.finished || flow.stage === 'S1'
      || expected?.flowId !== flow.id || expected?.stage !== flow.stage
      || expected?.revision !== rollbackRevisionOf(flow)) {
      throw rollbackStale()
    }
  }
  if (!flow) throw new Error('当前会话没有流程。')
  const targetRequired = onCommit && (action === 'cancel' || !payload?.gateId)
  if (['cancel', 'doc', 'gate'].includes(action) && (payload?.expected != null || targetRequired)) {
    // R15：同样拆成两句——没带凭据与凭据对不上，调用方要做的事完全不同。
    const confirmProblem = credentialProblem(payload?.expected, actionTarget(flow))
    if (confirmProblem) throw new ActionError(confirmProblem, { code: 'action-stale' })
  }
  if (action === 'layout-evidence') {
    requireRunning(flow)
    const runtime = runtimeOf(flow)
    const snapshot = currentSnapshot(flow)
    if (!snapshot.complete || payload?.version !== snapshot.id || runtime.status !== 'verified'
      || payload?.pageId !== runtime.pageId || payload?.clientRevision !== runtime.clientRevision
      || payload?.viewport?.width !== runtime.viewport?.width || payload?.viewport?.height !== runtime.viewport?.height) {
      throw new Error('真实页面实例、版本或视口未核对，不能登记布局证据。')
    }
    const measurements = payload.measurements
    if (!Array.isArray(measurements) || !measurements.length || measurements.length > MEASUREMENT_LIMIT
      || measurements.some((m) => !m || typeof m.element !== 'string' || !m.element.trim() || m.element.length > 400
        || typeof m.reference !== 'string' || !m.reference.trim() || m.reference.length > 400
        || !['left', 'right', 'referenceLeft', 'referenceRight'].every((key) => Number.isFinite(m[key]))
        || m.right <= m.left || m.referenceRight <= m.referenceLeft)) throw new Error('布局证据缺少实际有效的具名边界测量。')
    const receipt = { id: randomUUID(), version: snapshot.id, pageId: runtime.pageId,
      hostRevision: runtime.hostRevision, clientRevision: runtime.clientRevision,
      viewport: { ...runtime.viewport }, measurements: measurements.map(({ element, reference, left, right, referenceLeft, referenceRight }) => ({ element, reference, left, right, referenceLeft, referenceRight })), at: nowIso() }
    // 回执不按时间滚动淘汰。滚动淘汰的后果是：第 21 次采集之后，第一个 AC 的证据悄悄失效，
    // 下一轮核算把一条已经通过的视觉验收倒退回 uncovered，而没有任何地方说明原因。
    // 规则改成「引用保护」：还挂在验收记录上的回执一条都不丢，只有没人引用的旧回执才会让位。
    const previous = (flow.layoutEvidence ?? []).filter((item) => item && typeof item.id === 'string')
    const referenced = referencedEvidenceIds(flow)
    const pinned = previous.filter((item) => referenced.has(item.id))
    const spare = previous.filter((item) => !referenced.has(item.id))
    const room = Math.max(0, LAYOUT_EVIDENCE_LIMIT - pinned.length - 1)
    // room 大于 spare.length 时 spare.length - room 是负数，slice 会从末尾倒数——
    // 那等于在还没到上限时就开始丢回执，比原来的滚动淘汰更难发现。先夹到 0。
    const keepFrom = Math.max(0, spare.length - room)
    const evicted = spare.length > room ? spare.slice(0, keepFrom) : []
    commitStrict(flow, (next) => {
      next.layoutEvidence = [...pinned, ...spare.slice(keepFrom), receipt]
    }, '记录视觉布局回执')
    return {
      layoutEvidence: receipt,
      // 淘汰本身必须留痕：被丢弃的回执数量与保留总数都要能看见，不能悄悄少一条。
      layoutEvidenceEvicted: evicted.map((item) => item.id),
      layoutEvidenceKept: flow.layoutEvidence.length,
      layoutEvidenceLimit: LAYOUT_EVIDENCE_LIMIT,
    }
  }

  const gates = service.gates
  const workspace = service.workspaceOf(flow.cwd)
  flow.overrides = flow.overrides ?? {}

  switch (action) {
    case 'answer': {
      requireRunning(flow)
      // 老卡片上的点击不能被解释成当前题目的答案。
      const questionId = typeof payload?.questionId === 'string' ? payload.questionId : ''
      if (!questionId) throw new Error('答案缺少 questionId：请刷新页面后重新点选当前卡片。')
      // selected 允许缺省：「先不定」与「就按推荐定」这两个出口本来就不带选项。
      // 给了就必须是字符串数组——给错类型是调用方的问题，不能当成「没给」糊过去。
      if (payload.selected !== undefined && payload.selected !== null
        && (!Array.isArray(payload.selected) || payload.selected.some((label) => typeof label !== 'string'))) {
        throw new Error('selected 必须是由选项标签组成的字符串数组。')
      }
      const requested = new Set(Array.isArray(payload.selected) ? payload.selected : [])
      const customText = typeof payload.customText === 'string' ? payload.customText : ''
      // 两个新出口：用户说「先不定」（这一项悬着，不是答案），或让系统按推荐项定。
      // 后者也算作答——用户把决定权交出来了，但必须留下「这是系统帮选的」的痕迹。
      const deferred = payload?.deferred === true
      const byRecommended = payload?.recommended === true
      if (deferred && byRecommended) throw new Error('「先不定」与「就按推荐定」不能同时选。')
      const previous = flow.grill.answered.find((answer) => answer.questionId === questionId)
      if (previous) {
        const same = deferred
          ? previous.deferred === true
          : byRecommended
            ? previous.by === 'recommended'
            : previous.deferred !== true && previous.custom === customText
              && previous.selected?.length === requested.size && previous.selected.every((label) => requested.has(label))
        if (same) break
        throw new Error('这条追问已经处理过了。')
      }
      const pending = flow.grill.pending
      if (!pending || !isCurrentStageRound(flow, pending.stage, pending.round)) throw new Error('这条追问已经处理过了。')
      if (pending.id !== questionId) {
        throw new Error('这道题已经换掉了：你答的是上一问，请以工作台上当前的卡片为准。')
      }
      // R24：原生提问只是投影过来让用户看见，答案只能回会话里给。两处都能答就等于
      // 同一道题有两次作答机会，后到的那次会把先到的盖掉。
      if (pending.source === 'native') {
        throw new Error('这道题是 Agent 在会话里直接问你的：请回到会话里回答。工作台这张卡片只用来让你看到它在等什么。')
      }
      const labels = pending.options.map((option) => option.label)
      const recommended = pending.options.find((option) => option?.is_recommended === true)
      let selected = []
      if (deferred) {
        // 「先不定」只记「用户说不定」这件事，不带任何答案。
        if (requested.size || customText) throw new Error('「先不定」不能再带选项或自定义内容。')
      } else if (byRecommended) {
        if (!recommended) throw new Error('这道题没有标推荐项，没法按推荐定：请点一个选项，或自己填答案。')
        if (requested.size || customText) throw new Error('「就按推荐定」不能再带选项或自定义内容。')
        selected = [recommended.label]
      } else {
        const unknown = [...requested].filter((label) => !labels.includes(label))
        if (unknown.length) throw new Error('答案包含不存在的选项：' + unknown.map((label) => JSON.stringify(label)).join('、'))
        // 用可见选项原序生成答案，去重后最多包含卡片上的全部选项。
        selected = labels.filter((label) => requested.has(label))
        if (customText) {
          if (customText.length > 2000) throw new Error('自定义内容不能超过 2000 字符（当前 ' + customText.length + '）。')
          if (!customText.trim()) throw new Error('自定义内容不能为空。')
          if (selected.length) throw new Error('已经选了选项，就不能再填自定义内容。')
          if (pending.allowCustom === false) throw new Error('这道题不接受自定义答案，请点上面的选项。')
        } else {
          if (!selected.length) throw new Error('至少选 1 项或填写自定义内容。')
          if (!pending.multiSelect && selected.length !== 1) throw new Error('这道题只收一项。')
        }
      }
      const { stage, round, question } = pending
      // topic 必须随答案一起记：S1 必答面「这六项问到了哪几条」只认它。
      // 少记这一格，交件时的覆盖统计就会是空的——问过也等于没问。
      const topic = typeof pending.topic === 'string' ? pending.topic : null
      const record = deferred
        ? { questionId, round, question, selected: [], custom: '', at: nowIso(), source: 'card', deferred: true, ...(topic ? { topic } : {}) }
        : { questionId, round, question, selected, custom: customText, at: nowIso(), source: 'card', by: byRecommended ? 'recommended' : 'user', ...(topic ? { topic } : {}) }
      const activeWaiter = gates.hasWaiter(sessionId, 'answer', questionId)
      const saved = commitFlowChange(flow, (next, addEvent) => {
        next.grill.answered = [...next.grill.answered.slice(-99), record]
        next.grill.pending = null
        // 「先不定」的那一项留着待重问：卡片收起了，但这一项还没定。
        // 不留下它，恢复后就只剩一句「再问一次」，问哪一项、选项是什么全丢了。
        next.grill.reask = deferred
          ? { question, options: pending.options, multiSelect: pending.multiSelect, ...(pending.topic ? { topic: pending.topic } : {}), at: nowIso() }
          : null
        onCommit?.(next)
        addEvent({ event: EVENT.grill_answered, detail: { questionId, stage, round, selected: record.selected, custom: record.custom, source: 'card', ...(deferred ? { deferred: true } : { by: record.by }), ...(!activeWaiter ? { late: true } : {}) } })
      })
      if (!saved.ok) throw new Error('追问回答未保存：' + saved.message)
      // 同一项第二次说「先不定」：不是出错，是这件事只有用户能定——停下来等他。
      // 写不进去不该盖掉「用户说不定」这个事实，所以只记 persistError，不抛。
      if (deferred) {
        const times = (flow.grill.answered ?? []).filter((entry) => entry.deferred === true && entry.question === question).length
        if (times >= 2) {
          try {
            service.setPaused(flow, true, { reason: 'open-question', hint: '再问一次这一项：' + question })
          } catch (error) {
            flow.persistError = { at: nowIso(), message: ('「先不定」两次后没能暂停流程：' + String(error?.message ?? error)).slice(0, 200) }
          }
        }
      }
      const delivered = gates.notify(sessionId, { type: 'decision', decision: 'answer', selected, customText }, 'answer', questionId)
      if (delivered !== 'delivered') service.nudges.set(sessionId, wakeAfterAnswer(service, flow, record))
      break
    }
    case 'doc': {
      const decision = payload?.decision
      // R9：对齐确认不能跳过——skip 只会让快照少一句「被人看过」，后果与批准完全相同。
      if (decision !== 'approve' && decision !== 'revise') {
        throw new Error('decision 必须是 approve / revise')
      }
      // 决策直接落流程状态：等待器可能已被中断或重启清掉，界面仍然要能确认。
      // 验收方案缺口必须显式接受（acceptScopeRisks: true）；接受原因可选，写了才留痕。
      const result = decideDoc(service, flow, sessionId, decision, {
        acceptScopeRisks: payload?.acceptScopeRisks === true,
        scopeRiskNote: clampText(payload?.scopeRiskNote, 2000),
        revisionNote: clampText(payload?.revisionNote, REVISION_NOTE_LIMIT),
        // R7：分节复述上的「这一段不同意」。节名由 decisions 侧收口（只认三节），
        // 这里只负责原样递过去——路由层不判断哪一节合法。
        // R18：非法节名在那边抛 code=revision-target-unknown，按本文件的错误映射回 409，
        // 流程状态不动。路由层仍然不复制一份节名白名单，只透传。
        revisionTargets: payload?.revisionTargets,
        onCommit,
      })
      // 还挂着的工具立刻收到同一结果；没有等待器时通知不到，也不影响推进。
      const docDelivered = gates.notify(sessionId, { type: 'decision', decision: result.decision }, 'doc') === 'delivered'
      // 重复点击不重复唤醒；等待器已经接手时也不需要补消息。
      if (!docDelivered && !result.repeated) {
        service.nudges.set(sessionId, wakeAfterDoc(service, flow, result.decision))
      }
      break
    }
    case 'cancel': {
      if (flow.finished) throw new Error('流程已经结束，不需要再放弃。')
      cancelFlow(flow, typeof payload?.reason === 'string' ? payload.reason : '', { onCommit })
      // 挂起的工具必须被叫醒，否则它会一直等一个永远不会来的按钮。
      // expectKind 显式传 null（任意等待器）：放弃流程要连追问卡片一起作废，
      // 所以不能只发给门禁——全库只有这一处「谁在等都算」，写在这里而不是靠省略参数。
      const cancelledDelivered = gates.notify(sessionId, { type: 'signal', signal: 'cancelled' }, null) === 'delivered'
      if (!cancelledDelivered) {
        service.nudges.set(sessionId, wakeAfterGate(service, flow, '用户放弃了这次流程。'))
      }
      break
    }
    case 'gate': {
      const decision = payload?.decision
      if (!['pass', 'skip', 'back', 'accept-advisories', 'accept-risk'].includes(decision)) throw new Error('decision 必须是 pass / skip / back / accept-advisories / accept-risk')
      if (flow.stage === 'S3' && payload?.reviewId != null && payload.reviewId !== flow.review?.id && onCommit) {
        throw new ActionError('评审报告已更新，请针对当前报告重新确认。', { code: 'action-stale' })
      }
      // 决策直接落流程状态：等待器可能已被中断或重启清掉，界面仍然要能确认。
      const gateOutcome = decideGate(service, flow, sessionId, decision, payload?.to, {
        acceptUncovered: payload?.acceptUncovered === true,
        acceptExcluded: payload?.acceptExcluded === true,
        testId: payload?.testId,
        uncoveredReasons: payload?.uncoveredReasons,
        // 缺口签署凭据：由服务端渲染视图时签发，客户端原样带回。
        // 调用方只能转交，不能伪造——校验在 decisions.js 的 gapSignatureSource。
        gapTicket: typeof payload?.gapTicket === 'string' ? payload.gapTicket : null,
        manualSignoffTicket: typeof payload?.manualSignoffTicket === 'string' ? payload.manualSignoffTicket : null,
        manualAcs: payload?.manualAcs,
        acceptUnsignedManual: payload?.acceptUnsignedManual === true,
        gateId: typeof payload?.gateId === 'string' ? payload.gateId : null,
        acceptanceNote: clampText(payload?.acceptanceNote, 2000),
        note: clampText(payload?.note, 2000),
        // 退回单的发起方与依据由界面声明：同一个「退回」按钮在不同阶段可能是不同的事，
        // 只有点它的人知道自己是「改范围」「补命令」还是「退回修复」（G28）。
        trigger: clampText(payload?.trigger, 40),
        reason: clampText(payload?.reason, 60),
        evidence: Array.isArray(payload?.evidence)
          ? payload.evidence.slice(0, 8).map((item) => clampText(item, 200)).filter(Boolean)
          : [],
        riskReason: payload?.riskReason,
        reviewId: payload?.reviewId,
        advisoryIds: payload?.advisoryIds,
        reviewDefectRound: payload?.reviewDefectRound,
        resolvedReviewDefectIds: payload?.resolvedReviewDefectIds,
        onCommit,
      })
      // 没有等待器接手时补一条消息：否则阶段推进了，Agent 却还停在上一个阶段。
      if (!gateOutcome.delivered && !gateOutcome.repeated) {
        // 两个阶段分开命名：passedStage 是被点掉的那个门禁，nextStage 是接下来要做的阶段。
        const passedStage = gateOutcome.stage
        const nextStage = flow.stage
        const lead =
          decision === 'back'
            ? '退回已经生效，当前在 ' + nextStage + '（' + STAGE_LABEL[nextStage] + '）重做。'
            : decision === 'accept-risk' ? '用户显式接受了 ' + passedStage + ' 的评审风险。'
            : decision === 'accept-advisories' ? '用户接受了 ' + passedStage + ' 的评审建议。'
            : (decision === 'skip' ? '用户跳过了 ' : '用户通过了 ') + passedStage + ' 门禁。'
        service.nudges.set(sessionId, wakeAfterGate(service, flow, lead))
      }
      break
    }
    case 'requestRevision': {
      // N11：产物被拦下后，用户唯一的出路曾经是「退回开发修复」——那会清空整份报告、
      // 重走一整轮 S3。这个动作只做一件事：把「补什么」发给 Agent，报告原样留着。
      // 只发消息、只记账，不动 flow.review：重提的前提就是「报告还在，只是证据补上」。
      if (flow.finished) throw new Error('流程已经结束，不能再请求重提。')
      const defects = flow.reviewDefects
      if (!defects || !Array.isArray(defects.items) || !defects.items.length) {
        throw new ActionError('当前没有被拦下的产物，不需要请求重提。', { status: 409, code: 'revision-missing' })
      }
      if ((onCommit || payload?.expected != null) && !matchesTarget(payload?.expected, revisionTarget(flow))) {
        throw new ActionError('待补证据已变化，请查看最新报告后重试。', { code: 'action-stale' })
      }
      const now = nowIso()
      const previousAt = Date.parse(defects.lastAt ?? '')
      const repeat = Number.isFinite(previousAt) && Date.parse(now) - previousAt < 10000
      const attempts = (Number.isSafeInteger(defects.attempts) ? defects.attempts : 0) + 1
      const accepted = commitFlowChange(flow, (next, record) => {
        Object.assign(next.reviewDefects, { attempts, lastAt: now, lastRequest: repeat
          ? { at: now, ok: false, reason: '刚刚已经请求过，没有重复叫醒 Agent。' }
          : { at: now, ok: false, reason: '重提请求已保存，投递结果待确认。' } })
        onCommit?.(next)
        record({ event: EVENT.gate_revision_requested, detail: {
          stage: defects.stage, attempts, items: defects.items.length, repeat,
        } })
      })
      if (!accepted.ok) throw new ActionError('重提请求未保存：' + accepted.message, { status: 503, code: 'revision-save-failed' })
      if (!repeat) {
        const result = deliverToAgent(service, flow, revisionWakeText(flow, flow.reviewDefects))
        const updated = commitFlowChange(flow, (next) => { next.reviewDefects.lastRequest = result })
        if (!updated.ok) flow.persistError = { at: nowIso(), message: updated.message, ...(updated.code ? { code: updated.code } : {}) }
      }
      break
    }
    case 'preset':
    case 'upgrade': {
      const target = payload?.preset ?? (action === 'upgrade' ? 'strict' : null)
      const preview = presetChangeOf(flow, target, workspace)
      const expected = payload?.expected ?? (preview.mode === 'in-place' && !onCommit ? preview.expected : null)
      const outcome = changePreset(service, flow, target,
        expected && { ...expected, confirmed: payload?.confirmed === true }, { onCommit })
      if (outcome.mode === 'reopen' && !outcome.delivered) {
        service.nudges.set(sessionId, wakeAfterGate(service, flow, '用户已切换到' + PRESETS[target].label + '档位，S1 已重新开启。'))
      }
      break
    }
    case 'followStageDefaults': {
      const stage = payload?.stage
      if (!STAGES.includes(stage)) throw new Error('未知阶段')
      commitStrict(flow, (next, emit) => {
        next.overrides[STAGE_KEYS[stage]] = null
        emit({ event: EVENT.stage_defaults_followed, detail: { stage } })
      }, '恢复阶段默认配置')
      break
    }
    case 'toggleAnalysisRule': {
      const id = payload?.id
      const config = stageConfig(flow, 'S1', workspace)
      if (!config.catalog.some((rule) => rule.id === id)) throw new Error('未知的需求分析规则：' + id)
      const set = new Set(config.ids)
      if (payload?.enabled !== false) set.add(id)
      else set.delete(id)
      commitStrict(flow, (next, emit) => {
        next.overrides.analysisRules = Array.from(set)
        emit({ event: EVENT.analysis_rules_changed, detail: { id, enabled: payload?.enabled !== false } })
      }, '保存需求分析规则')
      break
    }
    case 'addAnalysisRule': {
      const name = String(payload?.name ?? '').trim()
      if (!name) throw new Error('名称不能为空')
      const points = Array.isArray(payload?.points)
        ? payload.points.map((point) => String(point).trim()).filter(Boolean)
        : String(payload?.points ?? '').split('\n').map((point) => point.trim()).filter(Boolean)
      const item = { id: 'analysis_' + randomUUID().slice(0, 8), name, points }
      const ids = stageConfig(flow, 'S1', workspace).ids
      commitStrict(flow, (next, emit) => {
        next.customAnalysisRules = (next.customAnalysisRules ?? []).concat(item)
        next.overrides.analysisRules = ids.concat(item.id)
        emit({ event: EVENT.analysis_rule_added, detail: { name } })
      }, '新增需求分析规则')
      break
    }
    case 'toggleRule': {
      const id = payload?.id
      if (!ruleCatalog(flow, workspace).some((rule) => rule.id === id)) throw new Error('未知的开发规则：' + id)
      const enabled = payload?.enabled !== false
      // 起点是当前生效的那一套：跟随工作区默认时，取消一条也基于它，而不是内置默认。
      const set = new Set(activeRules(flow, workspace))
      if (enabled) set.add(id)
      else set.delete(id)
      commitStrict(flow, (next, emit) => {
        next.overrides.rules = Array.from(set)
        emit({ event: EVENT.rules_changed, detail: { id, enabled } })
      }, '切换开发规则')
      break
    }
    case 'addRule': {
      const name = String(payload?.name ?? '').trim()
      if (!name) throw new Error('名称不能为空')
      const points = Array.isArray(payload?.points)
        ? payload.points.map((p) => String(p).trim()).filter(Boolean)
        : String(payload?.points ?? '').split('\n').map((p) => p.trim()).filter(Boolean)
      const item = { id: 'rule_' + randomUUID().slice(0, 8), name, points }
      const set = new Set(activeRules(flow, workspace))
      set.add(item.id)
      commitStrict(flow, (next, emit) => {
        next.customRules = (next.customRules ?? []).concat(item)
        // 追加总是落在本次流程上；要不要留给以后，由「保存为工作区默认」决定。
        next.overrides.rules = Array.from(set)
        emit({ event: EVENT.rule_added, detail: { name } })
      }, '新增开发规则')
      break
    }
    case 'saveRuleDefaults': {
      // 把当前流程生效的规则存成工作区默认：之后新流程自动继承，不必每次重勾。
      const ids = activeRules(flow, workspace)
      const builtinIds = new Set(BUILTIN_RULES.map((rule) => rule.id))
      const custom = ruleCatalog(flow, workspace)
        .filter((rule) => !builtinIds.has(rule.id) && ids.includes(rule.id))
      service.setWorkspaceStages(flow.cwd, {
        ...stagesOfWorkspace(service, flow.cwd),
        S2: { ids, custom, edits: workspaceStage(flow.ruleConfig ?? workspace, 'S2')?.edits ?? [] },
      })
      commitStrict(flow, (next, emit) => {
        emit({ event: EVENT.rules_saved, detail: { count: ids.length, custom: custom.length } })
      }, '保存工作区规则默认')
      break
    }
    case 'adoptWorkspaceConfig': {
      service.adoptWorkspaceConfig(flow, payload)
      break
    }
    case 'clearRuleDefaults': {
      service.setWorkspaceStages(flow.cwd, { ...stagesOfWorkspace(service, flow.cwd), S2: null })
      commitStrict(flow, (next, emit) => {
        emit({ event: EVENT.rules_cleared, detail: {} })
      }, '清空工作区规则默认')
      break
    }
    case 'toggleAngle':
    case 'toggleDirection': {
      const isAngle = action === 'toggleAngle'
      const id = payload?.id
      const enabled = payload?.enabled !== false
      const key = isAngle ? 'angles' : 'directions'
      const config = stageConfig(flow, isAngle ? 'S3' : 'S4', workspace)
      if (!config.catalog.some((entry) => entry.id === id)) {
        // 派生方向来自 scope 的验收标准：它属于「必须被测的事实」，不是可勾选的条目。
        // 界面只渲染 stageConfig 目录里的开关；客户端批量关方向时带上它也不算错，
        // 这里静默忽略，免得一条自动项把整批操作连同拒绝掉。
        const derived = !isAngle && resolveDirections(flow, workspace).some((direction) => direction.id === id && direction.source === 'scope')
        if (!derived) throw new Error('未知阶段条目：' + id)
        break
      }
      const current = config.ids
      const set = new Set(current)
      if (enabled) set.add(id)
      else set.delete(id)
      commitStrict(flow, (next, emit) => {
        next.overrides[key] = Array.from(set)
        emit({ event: isAngle ? EVENT.angles_changed : EVENT.directions_changed, detail: { id, enabled } })
      }, isAngle ? '切换评审角度' : '切换测试方向')
      break
    }
    case 'setGateMode': {
      // 流程级开关，任何阶段都能切：人往往是被门禁卡住的那一刻才想起来要切。
      const mode = payload?.mode === 'auto' ? 'auto' : payload?.mode === 'manual' ? 'manual' : null
      if (!mode) throw new Error('门禁模式只能是 auto（没有阻塞项就自动通过）或 manual（每一步都等确认）。')
      if (flow.gateMode === mode) break
      commitStrict(flow, (next, emit) => {
        next.gateMode = mode
        if (next.gateBlockers?.fileSupplement) next.gateBlockers = null
        emit({ event: EVENT.gate_mode_changed, detail: { mode, stage: next.stage } })
      }, '切换门禁模式')
      // 正挂在门禁上时立刻重判：切到 auto 就该当场放行，切到 manual 就继续等。
      // 没挂起时 notify 返回 'no-waiter'，不改任何状态。
      const modeWake = { type: 'signal', signal: 'mode-changed' }
      if (service.gates.notify(sessionId, modeWake, 'gate') !== 'delivered') {
        service.gates.notify(sessionId, modeWake, 'doc')
      }
      break
    }
    case 'setGateWaitMinutes': {
      // 工作区级：门禁等待器等多久算「没人来」。改完立刻影响下一次等待；
      // 已经挂着的等待器保持它自己的定时器（不重排，否则改配置等于偷偷延长/缩短当前等待）。
      // 等待上限属于工作区配置，统一走 service 的配置入口。这里曾经写成裸函数名
      // setWorkspaceGateWaitMinutes(...)，本模块既没导入也没定义，运行时抛 ReferenceError，
      // 又被下面那条 catch 包装成 409「冲突」——「少接一根线」在界面上显示成「你填的值不对」。
      const result = service.setWorkspaceGateWaitMinutes(flow.cwd, payload?.minutes)
      commitStrict(flow, (next, emit) => {
        emit({ event: EVENT.gate_wait_changed, detail: { minutes: result.minutes, rejected: result.rejected } })
      }, '修改门禁等待上限')
      if (result.rejected) {
        throw new ActionError(
          '门禁等待上限必须在 ' + GATE_WAIT_MIN_MINUTES + '–' + GATE_WAIT_MAX_MINUTES +
          ' 分钟之间（0 表示不超时，会把永久悬挂的缺陷重新打开，所以不接受）。未保存，当前仍是 ' +
          result.minutes + ' 分钟。',
          { status: 409, code: 'gate-wait-rejected' },
        )
      }
      break
    }
    case 'supplement-scope': {
      // 只有流程归属会话的工作台可签署用户批准。委托会话只能发起 Agent 申请。
      const header = sessionHeaderOf(service, sessionId)
      const by = flow.sessionId !== sessionId || header?.origin === 'subagent' || Number(header?.delegationDepth) > 0
        ? 'agent' : 'user'
      if (!Array.isArray(payload?.files) || !payload.files.length ||
        payload.files.some((key) => typeof key !== 'string' || !key.trim())) {
        throw new Error('请明确选择要补录的待补文件。')
      }
      supplementScopeEntries(service, flow, sessionId, payload.files, by, payload?.acceptance)
      break
    }
    case 'trim-scope-command': {
      // 收回授权与扩大授权的代价不同，所以入口也分开：补录要退回 S1 重新批准，
      // 收回就地生效、不作废任何产物。谁点的由会话 header 推出来，与补录同一口径；
      // 「这条命令有没有验收标准依赖」由服务端按冻结 scope 自己算，不读 payload。
      const header = sessionHeaderOf(service, sessionId)
      const by = header?.origin === 'subagent' || Number(header?.delegationDepth) > 0 ? 'agent' : 'user'
      trimScopeCommands(service, flow, sessionId, payload?.commands, by)
      break
    }
    case 'decline-scope-files': {
      // 与「不补命令」成对：不补只是知情，写入照样被拒。
      declineScopeFiles(service, flow, sessionId, payload?.files)
      break
    }
    case 'reopenScopeForCommands': {
      // 退回 S1 的命令缺口入口只接受待补队列里的原文。
      supplementScopeCommands(service, flow, sessionId, payload?.commands)
      break
    }
    case 'declineScopeCommands': {
      // 「不补」与「补」成对出现：两个按钮都在门禁上，都要落进流程状态。
      declineScopeCommands(service, flow, sessionId, payload?.commands)
      break
    }
    case 'decideToolAllowlist': {
      // 用户对被默认拒绝的工具做决定：allow 写进豁免名单，deny 只记「维持拒绝」。
      // 两条都落账：不然每次重试都会重新冒出来，用户得反复点同一个按钮。
      decideToolAllowlistEntry(service, flow, sessionId, payload?.name, payload?.choice, payload?.reason)
      break
    }
    case 'setToolAllowlist': {
      // 只读豁免：整份覆盖，便于界面上一次编辑多行。规范化在 normalizeToolAllowlist 里，
      // 写工具 / shell / 权限开关会在那里被拒。
      const allowlist = normalizeToolAllowlist(payload?.tools)
      const previous = flow.toolAllowlist ?? []
      const added = allowlist.filter((name) => !previous.includes(name))
      const removed = previous.filter((name) => !allowlist.includes(name))
      // 名单本身也要落盘：它是「用户已经放行过什么」的唯一记录，丢了下一次重试又要重新问。
      // 没有增删也照写：规范化可能改顺序或去掉重复项，只改内存会让盘上的名单继续是旧的。
      commitStrict(flow, (next, emit) => {
        next.toolAllowlist = allowlist
        if (added.length || removed.length) {
          emit({ event: EVENT.tools_allowlist, detail: { added, removed } })
        }
      }, '保存工具豁免名单')
      break
    }
    case 'addAngle':
    case 'addDirection': {
      const isAngle = action === 'addAngle'
      const name = String(payload?.name ?? '').trim()
      if (!name) throw new Error('名称不能为空')
      const points = Array.isArray(payload?.points)
        ? payload.points.map((p) => String(p).trim()).filter(Boolean)
        : String(payload?.points ?? '').split('\n').map((p) => p.trim()).filter(Boolean)
      const item = { id: 'custom_' + randomUUID().slice(0, 8), name, points }
      commitStrict(flow, (next, emit) => {
        if (isAngle) {
          next.customAngles = (next.customAngles ?? []).concat(item)
          const set = new Set(activeAngles(next, workspace))
          set.add(item.id)
          next.overrides.angles = Array.from(set)
        } else {
          next.customDirections = (next.customDirections ?? []).concat(item)
          const set = new Set(activeDirections(next, workspace))
          set.add(item.id)
          next.overrides.directions = Array.from(set)
        }
        emit({ event: isAngle ? EVENT.angle_added : EVENT.direction_added, detail: { name } })
      }, isAngle ? '新增评审角度' : '新增测试方向')
      break
    }
    case 'note': {
      // 备注会随快照全量落盘：留个上限，别让一次粘贴把流程文件撑大。
      commitStrict(flow, (next) => {
        next.gateNote = String(payload?.text ?? '').slice(0, 2000)
      }, '保存门禁备注')
      break
    }
    default:
      throw new Error('未知操作：' + action)
  }

  // 唤醒挂起的工具后，它的续体会同步推进状态机（passGate / rollbackTo 都不 await）。
  // 让出一拍再取视图，客户端拿到的就是推进后的状态，不需要自己再轮询一次。
  await new Promise((resolve) => setTimeout(resolve, 0))
  const view = service.view(sessionId)
  return replay.response && flow.actionReceipts?.some(({ id }) => id === replay.response.id)
    ? { ...view, actionReceipt: replay.response } : view
}


function hubFailure(error, fallbackStatus = 500) {
  return error instanceof HubError
    ? json(error.status, { error: error.message, code: error.code })
    : json(fallbackStatus, { error: error?.message ?? String(error) })
}

async function hubBody(request) {
  let body
  try { body = await request.json() }
  catch { throw new HubError(400, 'hub-invalid-body', '请求体必须是 JSON') }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HubError(400, 'hub-invalid-body', '请求体必须是对象')
  }
  return body
}

const reportList = (value) => Array.isArray(value) ? value : []
const reportText = (value) => typeof value === 'string' ? value : ''
const reportIdPart = (value) => encodeURIComponent(String(value ?? '').toWellFormed()).replaceAll('-', '%2D')
const reportLocation = (file, line) => [file, line].filter(Boolean).join(':')
const reportField = (label, value) => value == null || value === '' ? '' : label + '：' + value
const reportLines = (...items) => items.filter(Boolean).join('\n')

function acceptanceText(entry) {
  return reportLines(
    reportField('状态', entry.status),
    reportField('方法', entry.method),
    reportField('版本', entry.version),
    reportField('说明', entry.summary),
    reportField('原因', entry.rejection?.reason || entry.reason || entry.excludeReason),
    reportField('命令', entry.command),
    reportField('退出码', entry.exitCode),
    reportField('产物', entry.artifact),
    reportField('布局证据回执', entry.evidenceId),
    ...reportList(entry.citations).map((item) => reportField('引用', reportLines(reportLocation(item?.file, item?.line), item?.anchor))),
    reportField('环境探测', entry.probe && reportLines(entry.probe.command, reportField('退出码', entry.probe.exitCode), entry.probe.failure)),
  )
}

/** 始终按需求、开发、评审、测试、验收排列；组内沿用快照记录顺序。 */
export function reportEntriesOf(flow, ledger) {
  const entries = []
  const prefix = reportIdPart(flow.id) + ':'
  const add = (id, title, body) => entries.push({ id: prefix + id, title, text: body })
  const restatement = reportText(flow.doc?.restatement) || reportText(flow.brief)
  if (restatement) add('requirement', flow.doc?.html ? '需求复述' : '需求原文', restatement)

  const dev = flow.devChanges
  if (dev) {
    const summary = reportLines(flow.gateNote, dev.error, dev.note)
    if (summary) add('development:summary', '开发摘要', summary)
    const changes = Array.isArray(dev.fileChanges)
      ? dev.fileChanges
      : [...new Set(reportList(dev.files))].map((path) => ({ path }))
    changes.forEach((change, index) => {
      if (!change?.path) return
      add('development:file:' + (index + 1) + ':' + reportIdPart(change.path), '开发改动 · ' + change.path, reportLines(
        reportField('改动意图', reportText(change.intent) || '未声明'),
        reportField('增加行数', change.added),
        reportField('删除行数', change.removed),
      ))
    })
  }

  const review = flow.review
  const reviewKey = reportIdPart(review?.id ?? review?.at)
  reportList(review?.angles).forEach((angle, index) => {
    const key = 'review:' + reviewKey + ':' + (index + 1) + ':' + reportIdPart(angle?.id)
    const name = angle?.name || angle?.id || '角度 ' + (index + 1)
    if (angle?.executionError) add(key + ':coverage', '评审覆盖 · ' + name, angle.executionError)
    reportList(angle?.findings).forEach((finding, ordinal) => {
      if (!finding) return
      add(key + ':finding:' + (ordinal + 1), '评审发现 · ' + name, reportLines(
        finding.summary,
        reportField('等级', finding.severity),
        reportField('位置', reportLocation(finding.file, finding.line)),
        reportField('验收标准', finding.ac),
        reportField('证据', finding.evidence),
        reportField('未核实原因', finding.unverifiedReason),
        reportField('触发条件', finding.repro?.when),
        reportField('预期', finding.repro?.expected),
        reportField('实际', finding.repro?.actual),
        reportField('原文', finding.basis?.quote),
        reportField('约定', finding.basis?.conflict),
      ))
    })
  })

  const test = flow.test
  const testKey = reportIdPart(testReportId(test) ?? test?.at)
  reportList(test?.directions).forEach((direction, index) => {
    const key = 'test:' + testKey + ':' + (index + 1) + ':' + reportIdPart(direction?.id)
    const name = direction?.name || direction?.id || '方向 ' + (index + 1)
    reportList(direction?.points).forEach((point, ordinal) => {
      if (!point) return
      add(key + ':point:' + (ordinal + 1) + ':' + reportIdPart(point.id), '测试要点 · ' + name, reportLines(
        point.point,
        reportField('结果', point.result),
        reportField('详情', point.detail),
        reportField('排除原因', point.excludeReason),
      ))
    })
  })

  for (const [source, label, key, report] of [['review', '评审', reviewKey, review], ['test', '测试', testKey, test]]) {
    reportList(report?.acceptance).forEach((entry, index) => {
      if (!entry) return
      add('acceptance:' + source + ':' + key + ':' + (index + 1) + ':' + reportIdPart(entry.ac),
        'AC 提交证据 · ' + label + ' · ' + (entry.ac || '未声明'), acceptanceText(entry))
    })
  }
  reportList(ledger.items).forEach((item, index) => {
    add('acceptance:ledger:' + (index + 1) + ':' + reportIdPart(item.id),
      (item.status === 'pass' ? 'AC 已验证' : 'AC 验收缺口') + ' · ' + item.id, reportLines(
        reportField('条件', item.when), reportField('预期', item.then), acceptanceText(item),
      ))
  })
  const scopeRisks = flow.scope?.data?.scope_risks
  reportList(scopeRisks?.risks).forEach((risk, index) => {
    if (!risk?.message) return
    add('acceptance:scope-risk:' + (index + 1) + ':' + reportIdPart(risk.code), '验收方案缺口', reportLines(
      risk.message, reportField('接受备注', scopeRisks.note),
    ))
  })
  const decision = flow.acceptanceDecision
  if (decision?.status === 'accepted-with-gaps') {
    add('acceptance:decision:' + reportIdPart(decision.testId ?? decision.at), '带缺口验收决定', reportLines(
      decision.note,
      // 报告里两个字段都留：系统判定指向执行事实，签署说明是当场的解释，
      // 只留一句话就分不清「谁说的」（E2E-05）。
      ...reportList(decision.uncoveredReasons).map(({ id, detail, systemReason }) => reportField(
        id,
        [systemReason ? '系统判定：' + systemReason : '', detail && detail !== systemReason ? '签署说明：' + detail : ''].filter(Boolean).join('\n'),
      )),
    ))
  }
  return entries
}

export function reportRevisionOf(entries) {
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex')
}

/** 分别消耗两边每个 ID 的出现次数，重复的预览 ID 仍算额外记录。 */
function reportPreviewDiff(entries, previewEntryIds) {
  const missing = new Set(entries.map(({ id }) => id))
  const extra = []
  for (const id of previewEntryIds) {
    if (!missing.delete(id)) extra.push(id)
  }
  return { missing: [...missing], extra }
}

function reportMarkdownOf(stage, entries) {
  const sections = entries.map(({ id, title, text }) => {
    // 缩进原文，使原文中的 Markdown 控制符和伪造记录标记保持为字面文本。
    const heading = title.replace(/\s+/g, ' ').replace(/[^\p{L}\p{N} ]/gu, (char) => '&#' + char.codePointAt(0) + ';')
    const body = text.split(/\r\n?|\n/).map((line) => '    ' + line).join('\n')
    return '<!-- flowgate-entry: ' + id + ' -->\n\n## ' + heading + '\n\n' + body
  })
  return ['# 流程报告 · ' + stage, ...sections].join('\n\n') + '\n'
}

function exportReport(service, sessionId, payload, workspaceId) {
  const { flowId, stage, previewEntryIds, reportRevision } = payload
  if (typeof flowId !== 'string' || !flowId || !STAGES.includes(stage)) {
    return json(409, { code: 'report-target-invalid', error: '报告需要有效的流程 ID 和阶段。' })
  }
  const current = workspaceId == null ? service.get(sessionId) : null
  let entry
  if (current?.id === flowId) {
    entry = { flow: current, live: true }
  } else {
    const cwd = workspaceId != null ? requireHubWorkspacePath(workspaceId) : service.workspaceHint(sessionId)?.path
    entry = cwd && hubFlowForWorkspace(service, cwd, flowId)
  }
  if (!entry || entry.flow.stage !== stage) {
    return json(409, { code: 'report-target-stale', error: '流程或阶段已变化，请重新打开报告预览。' })
  }
  const { reportEntries: entries, reportRevision: currentRevision } = service.viewOf(entry.flow, entry.flow.sessionId, entry.live)
  const validIds = Array.isArray(previewEntryIds)
  const { missing, extra } = reportPreviewDiff(entries, validIds ? previewEntryIds : [])
  if (!validIds || missing.length || extra.length) {
    const details = []
    if (!validIds) details.push('previewEntryIds 必须是数组')
    if (missing.length) {
      const missingIds = new Set(missing)
      const labels = entries.filter(({ id }) => missingIds.has(id)).map(({ id, title }) => title + '（' + id + '）')
      details.push('预览缺少 ' + missing.length + ' 条：' + labels.join('、'))
    }
    if (extra.length) details.push('预览多出 ' + extra.length + ' 条：' + JSON.stringify(extra))
    return json(409, { code: 'report-preview-mismatch', error: details.join('；'), missing, extra })
  }
  if (reportRevision !== currentRevision) {
    return json(409, { code: 'report-preview-stale', error: '报告内容已变化，请重新打开报告预览。' })
  }
  return json(200, { filename: 'flowgate-' + entry.flow.id + '-' + stage + '.md', content: reportMarkdownOf(stage, entries) })
}

export function routes(scoped, register, service) {
  if (!service) throw new Error('flowgate: workbench service 尚未就绪')

  register(API_BASE + '/state', ['GET'], async (request) => {
    try {
      const url = new URL(request.url)
      const sessionId = url.searchParams.get('sessionId')
      if (!sessionId) return json(400, { error: 'sessionId 必填' })
      const flowId = url.searchParams.get('flowId')
      const workspaceId = url.searchParams.get('workspaceId')
      const hubPath = workspaceId !== null ? requireHubWorkspacePath(workspaceId) : null
      if (hubPath && !flowId) return json(400, { error: 'flowId 必填' })
      const clientRevision = url.searchParams.get('clientRevision')
      const pageId = url.searchParams.get('pageId')
      const width = Number(url.searchParams.get('viewportWidth')), height = Number(url.searchParams.get('viewportHeight'))
      // 参数存在与参数合法必须分开：factory 标记缺失时客户端压根没有指纹可报，那不是「上报了垃圾」。
      const revisionPresent = typeof clientRevision === 'string' && clientRevision !== ''
      const revisionValid = revisionPresent && /^[a-f0-9]{64}$/.test(clientRevision)
      const pageValid = /^[a-f0-9-]{36}$/i.test(pageId ?? '')
      const viewportValid = Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0
      // 四态：合法上报记可信；页面参与了但没有指纹可报记 reported；带了非法参数记 rejected（留痕，供 status 念出来）；完全没带参数才算「没参与」，清掉旧记录。
      const hasAnyReport = Boolean(clientRevision || pageId || url.searchParams.get('viewportWidth') || url.searchParams.get('viewportHeight'))
      if (revisionValid && pageValid && viewportValid) {
        service.runtimeClients.set(sessionId, { clientRevision, pageId, viewport: { width, height }, reportedAt: Date.now() })
      } else if (!hasAnyReport) {
        service.runtimeClients.delete(sessionId)
      } else if (!revisionPresent && pageValid && viewportValid) {
        // 页面参与了轮询却没有指纹可报：缺的是构建期标记，不是上报本身有问题。
        // 记 reported 而不是 rejected，clientState 才能说「页面源码标记缺失」而不是「上报被拒」。
        service.runtimeClients.set(sessionId, { reported: true, clientRevision: '', pageId, viewport: { width, height }, reportedAt: Date.now() })
      } else {
        // 非法上报必须留痕：直接 delete 会让「上报了垃圾」与「没参与」在 status 输出里同值（G01/G18 反模式）。
        // 整份覆盖旧值：旧的可信指纹不能借这条记录继续当「已验证」。
        const reasons = []
        if (revisionPresent && !revisionValid) reasons.push('指纹不是 64 位十六进制')
        if (!pageValid) reasons.push('pageId 不是 UUID')
        if (!viewportValid) reasons.push('视口宽高非法')
        service.runtimeClients.set(sessionId, {
          rejected: true,
          reason: reasons.join('、'),
          // 非法值只留前 64 字符用于诊断：这张表与合法分支的定长指纹同放，不能让它被一条超长参数撑住。
          clientRevision: typeof clientRevision === 'string' ? clientRevision.slice(0, 64) : '',
          // 不记 pageId：这张表的 pageId 只在可信上报分支被 view() 读（且要求 status 为 verified），
          // rejected 记录永远读不到；诊断信息已经在 reasons 里写明了哪个参数不合法。
          reportedAt: Date.now(),
        })
      }
      const workspace = hubPath ? { path: hubPath } : service.workspaceHint(sessionId)
      let view
      if (flowId) {
        const entry = workspace?.path && hubFlowForWorkspace(service, workspace.path, flowId)
        if (entry) view = service.viewOf(entry.flow, entry.flow.sessionId, entry.live)
      } else {
        view = service.view(sessionId)
      }
      if (!view) return json(404, { error: '找不到这条流程，可能已经被清理。' })
      return json(200, {
        ...view,
        workspace,
        loadProblems: view.loadProblems ?? service.loadProblemsFor(workspace?.path ?? ''),
        ...(workspace?.staleLive ? { staleLive: workspace.staleLive } : {}),
      })
    } catch (error) {
      return hubFailure(error)
    }
  })

  // 左侧栏全局面板只从注册表枚举成员。
  register(API_BASE + '/hub/members', ['POST'], async () => {
    try {
      const registry = loadHubRegistry()
      return json(200, { members: hubRegistrySummaries(service, registry), file: hubRegistryLabel(), revision: registry.revision })
    } catch (error) {
      return hubFailure(error)
    }
  })

  // 翻页只输出当前页；快照缓存由工作区持有。
  register(API_BASE + '/hub/flows', ['POST'], async (request) => {
    try {
      const body = await hubBody(request)
      let { page = 1, pageSize = 10 } = body
      if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1) {
        throw new HubError(400, 'hub-invalid-page', 'page 与 pageSize 必须是正安全整数')
      }
      const path = requireHubWorkspacePath(body.workspaceId)
      pageSize = Math.min(pageSize, 50)
      const flows = hubFlows(service, path)
      const total = flows.length
      const totalPages = Math.max(1, Math.ceil(total / pageSize))
      page = Math.min(page, totalPages)
      const currentFlow = hubCurrentFlow(service, path, flows.find(hubFlowIsActive))
      return json(200, { flows: flows.slice((page - 1) * pageSize, page * pageSize), currentFlow, total, page, pageSize, totalPages })
    } catch (error) {
      return hubFailure(error)
    }
  })

  // stages 整体校验后原子保存：四阶段是一份事实，不接受只写其中一阶段。
  register(API_BASE + '/hub/rules', ['POST'], async (request) => {
    try {
      const body = await hubBody(request)
      const path = requireHubWorkspacePath(body.workspaceId)
      const writingStages = Object.hasOwn(body, 'stages')
      const forFlow = Object.hasOwn(body, 'flowId')
      let stages, flow
      try {
        if (forFlow && writingStages) throw new Error('流程规则视图只读')
        if (forFlow && (typeof body.flowId !== 'string' || !body.flowId)) throw new Error('flowId 必须是非空字符串')
        if (writingStages) stages = validateHubStages(body.stages)
      } catch (error) {
        throw new HubError(400, 'hub-invalid-rules', error.message)
      }
      if (forFlow) {
        flow = hubFlowForWorkspace(service, path, body.flowId)?.flow
        if (!flow) throw new HubError(404, 'hub-flow-not-found', '找不到该工作区的流程。')
      }
      if (writingStages) service.setWorkspaceStages(path, stages)
      return json(200, { rules: hubRules(service, path, flow) })
    } catch (error) {
      return hubFailure(error)
    }
  })

  // 会话分支使用宿主已绑定目录，工作台分支使用注册表成员。
  register(API_BASE + '/hub/prepare', ['POST'], async (request) => {
    try {
      const body = await hubBody(request)
      const hasWorkspace = Object.hasOwn(body, 'workspaceId')
      const hasSession = Object.hasOwn(body, 'sessionId')
      if (hasWorkspace === hasSession || Object.hasOwn(body, 'path')) {
        throw new HubError(400, 'hub-invalid-context', '需要指定一个 workspaceId 或 sessionId。')
      }
      try {
        if (typeof body.brief !== 'string') throw new Error('需求原文必须是字符串')
        assertBriefSize(body.brief)
      } catch (error) {
        throw new HubError(400, 'hub-invalid-brief', error.message)
      }
      let sessionId
      if (hasWorkspace) {
        const path = requireHubWorkspacePath(body.workspaceId)
        sessionId = sessionIdForWorkspace(service, path, hubWorkspaceMatcher(path))
      } else {
        sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
        const cwd = sessionId && cwdOfSession(service, sessionId)
        if (!cwd || !isAbsolute(cwd) || !isDirectory(cwd)) {
          throw new HubError(400, 'hub-invalid-context', '无法确定当前会话的工作目录')
        }
      }
      return json(200, await prepareRequirement(scoped, { brief: body.brief, ...(sessionId ? { sessionId } : {}) }))
    } catch (error) {
      return hubFailure(error, error?.statusCode === 400 ? 400 : 500)
    }
  })

  register(API_BASE + '/hub/add', ['POST'], async (request) => {
    try {
      const body = await hubBody(request)
      const { member, created, revision } = registerHubMember(body.path, body.revision)
      const summary = hubMemberSummary(service, member)
      return json(200, {
        member: summary, created, revision,
        imported: { flows: summary.flowCount, rules: summary.rules.ids?.length ?? 0, customRules: summary.rules.customCount },
      })
    } catch (error) {
      return hubFailure(error)
    }
  })

  // 移除只改名单，失联的成员仍可按 ID 删除。
  register(API_BASE + '/hub/remove', ['POST'], async (request) => {
    try {
      const body = await hubBody(request)
      return json(200, removeHubMember(body.workspaceId, body.revision))
    } catch (error) {
      return hubFailure(error)
    }
  })

  // 删除一条已结束的流程。这是不可撤销的：快照行、它的审计流水、它的凭据历史一起删。
  // 只有终态流程可删，进行中的流程必须由用户自己走完或取消——删除按钮不该变成
  // 「跳过门禁」的捷径。目录级的 scope.json 是当前凭据，不按流程存，这里不碰。
  register(API_BASE + '/hub/flow/delete', ['POST'], async (request) => {
    try {
      const body = await hubBody(request)
      const cwd = requireHubWorkspacePath(body.workspaceId)
      if (typeof body.flowId !== 'string' || !body.flowId) {
        throw new HubError(400, 'hub-invalid-body', 'flowId 必填')
      }
      const found = hubFlowForWorkspace(service, cwd, body.flowId)
      if (!found) throw new HubError(404, 'hub-flow-missing', '这个工作区里没有这条流程。')
      const { flow } = found
      if (flow.finished !== true && flow.cancelled !== true) {
        throw new HubError(409, 'hub-flow-running', '这条流程还没结束，不能删除。')
      }
      // 删除前按磁盘上的实际内容复查一遍字节与指纹：确认之后有人动过就不删。
      const entry = listCleanupSnapshots(cwd).entries.find((item) => item.flow.id === flow.id)
      if (!entry) throw new HubError(404, 'hub-flow-missing', '这条流程的快照已经不在磁盘上了。')
      deleteCleanupSnapshots(cwd, [entry])
      const cached = service.get(flow.sessionId)
      if (cached?.id === flow.id) service.flows.delete(flow.sessionId)
      return json(200, { deleted: 1 })
    } catch (error) {
      // 「确认后发生变化」是并发冲突，不是服务器错误：让前端提示用户刷新重试。
      if (error?.message === '流程快照在确认清理后发生变化。') {
        return hubFailure(new HubError(409, 'hub-flow-changed', '这条流程刚才被改动过，请刷新后重试。'))
      }
      return hubFailure(error)
    }
  })

  // 读一条命令的原始输出。按需取，不随流程视图一起下发——一次 npm test 就是 168KB，
  // 每条视图都背上的话，开一次工作台就搬一遍。
  register(API_BASE + '/hub/flow/output', ['POST'], async (request) => {
    try {
      const body = await hubBody(request)
      const cwd = requireHubWorkspacePath(body.workspaceId)
      if (typeof body.flowId !== 'string' || !body.flowId) {
        throw new HubError(400, 'hub-invalid-body', 'flowId 必填')
      }
      if (typeof body.id !== 'string' || !body.id) {
        throw new HubError(400, 'hub-invalid-body', 'id 必填')
      }
      const found = hubFlowForWorkspace(service, cwd, body.flowId)
      if (!found) throw new HubError(404, 'hub-flow-missing', '这个工作区里没有这条流程。')
      // 按 flow_id + id 一起查：id 只在一条流程里有意义，跨流程拿别人的输出不行。
      const record = readShellOutput(cwd, found.flow.id, body.id)
      if (!record) throw new HubError(404, 'hub-output-missing', '这条命令的原始输出已经不在库里了。')
      return json(200, { id: record.id, chunks: record.chunks, text: record.text, at: record.at })
    } catch (error) {
      return hubFailure(error)
    }
  })

  register(API_BASE + '/action', ['POST'], async (request) => {
    // 失败原因要能追到会话上：catch 里叫醒 Agent 时需要它，而它在 try 里才解析出来。
    let rejectedSession = null
    try {
      let body
      try {
        body = await request.json()
      } catch {
        return json(400, { error: '请求体必须是 JSON' })
      }
      if (typeof body !== 'object' || body === null) return json(400, { error: '请求体必须是对象' })
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : null
      if (!sessionId) return json(400, { error: 'sessionId 必填' })
      rejectedSession = sessionId
      const action = typeof body.action === 'string' ? body.action : null
      if (!action) return json(400, { error: 'action 必填' })
      if (action === 'export-report') {
        const payload = body.payload ?? {}
        return exportReport(service, sessionId, payload, body.workspaceId ?? payload.workspaceId)
      }
      const view = await applyAction(service, sessionId, action, body.payload ?? {}, body.requestId)
      return json(200, view)
    } catch (error) {
      // 动作失败分两类，不能混在一起：
      //   1. 用户能纠正的拒绝（ActionError）——按它自带的 4xx 回，带 code；
      //   2. 代码缺陷（ReferenceError / TypeError / RangeError / SyntaxError）——回 500。
      // 第 2 类如果也回 409，就等于把「插件少接一根线」报成「你的参数和状态冲突」，
      // 界面上看起来是业务问题，真实原因却永远查不到。
      // N11：门禁点不动的原因以前只回浏览器，Agent 那边一直安静——它以为门禁还开着，
      // 用户以为 Agent 还在干活。原因已经由 decideGate 落成 gate.rejected 事件，
      // 这里把同一句话发给 Agent，让它当场改，而不是等用户放弃这次流程。
      // 写盘失败：调用点只抛 storage-failed，暂停与文案在这里补上——与工具入口同一套收尾。
      if (error?.code === 'storage-failed' && rejectedSession) {
        service.pauseAfterStorageFailure(error, service.get(rejectedSession))
      }
      if (error?.flowgate?.gateRejected && rejectedSession) {
        wakeAfterRejected(service, rejectedSession, error.flowgate)
      }
      if (error instanceof ActionError || error instanceof HubError) {
        return json(error.status, { error: error.message, code: error.code })
      }
      if (typeof error?.code === 'string' && error.code.startsWith('preset-')) {
        return json(error.status ?? 409, { error: error.message, code: error.code })
      }
      // 启动被拒的两个码（session-busy / workspace-busy）走这条：状态还是 409（用户能纠正），
      // 但必须带 code——界面要靠它区分「你自己还有一条」和「这片目录上有别人在跑」。
      // blockedBy 一并透出：提示条要说出是哪一条、在哪个阶段、和你的目录什么关系。
      if (typeof error?.code === 'string' && error.code !== '') {
        return json(error.status ?? 409, {
          error: error.message,
          code: error.code,
          ...(error.blockedBy ? { blockedBy: error.blockedBy } : {}),
        })
      }
      if (error instanceof ReferenceError || error instanceof TypeError || error instanceof RangeError || error instanceof SyntaxError) {
        return json(500, { error: '工作台内部错误：' + (error?.message ?? String(error)), code: 'internal' })
      }
      return json(409, { error: error?.message ?? String(error) })
    }
  })
}
