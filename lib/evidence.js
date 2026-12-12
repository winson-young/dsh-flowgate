import { createHash } from 'node:crypto'
import { alignmentOf, S1_INTAKE_KEYS } from './acceptance.js'
import { reviewAdvisoriesOf, reviewOverridesOf } from './advisories.js'
import { countPointResults, validPointAudit } from './notes.js'
import { registerModuleRevision } from './revisions.js'
import { SCOPE_COMMAND_LIMIT, uncoveredScopeCommands } from './scope.js'

export const FLOWGATE_MODULE_REVISION = 'a04cd870c5a1dd3c5a372e439db2ed5c86509c6669956530d779b890b9ed611f'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

const FORMAT_VERSION = 7
const TERMINAL_KINDS = new Set(['passed', 'skipped', 'accepted_with_gaps', 'timed_out', 'cancelled', 'finished'])
const DOC_BUDGET = 16 * 1024
const ACCEPTANCE_BUDGET = 96 * 1024
const DIFF_BUDGET = 48 * 1024
const REVIEW_BUDGET = 32 * 1024
const REVIEW_OVERRIDES_BUDGET = 16 * 1024
const OVERRIDE_LISTS = ['blockingFindingIds', 'unverifiedAngles', 'unverifiedDefectIds', 'droppedAngles', 'coverageAngles', 'rejectedAngles']
const OVERRIDE_DETAIL_KEYS = [...OVERRIDE_LISTS, 'reason']
const OVERRIDE_FLAG_DETAILS = { dropped: 'droppedAngles', coverage: 'coverageAngles', rejectedOnly: 'rejectedAngles' }
const OVERRIDE_FIELDS = ['by', 'reviewId', 'version', 'at', 'blocking', ...Object.keys(OVERRIDE_FLAG_DETAILS),
  ...OVERRIDE_LISTS, 'counts', 'omitted']
const REJECTED_COMMANDS_BUDGET = 32 * 1024
const REJECTED_COMMAND_STAGES = new Set(['S1', 'S2', 'S3', 'S4'])
const REJECTED_COMMAND_STATUSES = new Set(['not_decided', 'declined'])
const SHA256_PLACEHOLDER = '0'.repeat(64)
/**
 * 单份证据的字节上限。
 *
 * 证据现在随流程快照一起进 flows.body，受 SNAPSHOT_LIMIT（8 MiB）约束。
 * 这条上限比快照上限小得多，是为了让「体积超限」在组装证据时当场报出来，
 * 而不是等到 commitStrict 才发现整份状态写不进去——那时结项已经进行了一半。
 */
const EVIDENCE_LIMIT = 256 * 1024
const bytesOf = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8')
const asList = (value) => Array.isArray(value) ? value : []
const integer = (value) => Number.isSafeInteger(value) ? value : null

function fitItems(items, budget) {
  const kept = []
  let bytes = 0
  for (const item of items) {
    const size = bytesOf(item) + 1
    if (bytes + size > budget) break
    bytes += size
    kept.push(item)
  }
  return { items: kept, omitted: items.length - kept.length }
}

const excerpt = (text) => typeof text === 'string' ? text.slice(0, 240) : ''

/** 所有 AC 都保留基本结果，长正文、引用及其它证据按总预算留存。 */
export function compactTerminalAcceptance(ledger, source) {
  let remaining = ACCEPTANCE_BUDGET
  let detailsOmitted = 0
  const items = asList(ledger.items).map((item) => {
    const size = bytesOf(item)
    if (size <= remaining) {
      remaining -= size
      return item
    }
    detailsOmitted += 1
    // 断言计数与失败行不跟着正文一起丢：它们正是「这条 AC 当时到底过没过」的硬证据，
    // 丢了就只剩一个 Agent 自己填的「通过」。原始输出的去处也留一句。
    return { id: item.id, when: excerpt(item.when), then: excerpt(item.then), method: item.method,
      status: item.status, reason: excerpt(item.reason),
      ...(typeof item.signed === 'boolean' ? { signed: item.signed } : {}),
      ...(item.observed ? { observed: item.observed } : {}), detailsOmitted: true }
  })
  return { version: ledger.version, counts: ledger.counts, items, detailsOmitted, source }
}

function compactTerminalDoc(alignment) {
  if (alignment === null) return null
  const { assumptions, intake, decisionCount } = alignment
  const approval = validDocApproval(alignment.approval) ? alignment.approval : null
  const doc = { assumptions: [], intake, decisionCount, approval, assumptionsOmitted: assumptions.length }
  // 保留追问覆盖和审批记录，假设按提交顺序整条保留，超限的条目逐条计数。
  const kept = fitItems(assumptions, DOC_BUDGET - bytesOf(doc))
  return { ...doc, assumptions: kept.items, assumptionsOmitted: kept.omitted }
}

function hasKeys(value, keys) {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
}

function validDocApproval(approval) {
  return hasKeys(approval, ['by', 'at']) && ['auto', 'user'].includes(approval.by)
    && typeof approval.at === 'string' && approval.at.trim() !== ''
}

function validTerminalDoc(doc) {
  if (doc === null) return true
  if (!hasKeys(doc, ['assumptions', 'intake', 'decisionCount', 'approval', 'assumptionsOmitted'])) return false
  const { assumptions, intake, decisionCount, approval, assumptionsOmitted } = doc
  if (!Array.isArray(assumptions) || !assumptions.every((item) => typeof item === 'string')
    || ![decisionCount, assumptionsOmitted].every((count) => Number.isSafeInteger(count) && count >= 0)
    || !hasKeys(intake, ['asked', 'missing']) || !Array.isArray(intake.asked) || !Array.isArray(intake.missing)) return false
  const topics = [...intake.asked, ...intake.missing]
  if (!topics.every((topic) => S1_INTAKE_KEYS.includes(topic)) || new Set(topics).size !== topics.length) return false
  if (approval !== null && !validDocApproval(approval)) return false
  return bytesOf(doc) <= DOC_BUDGET
}

function diffSummary(flow) {
  const changes = flow.devChanges
  if (!changes) return null
  const limit = DIFF_BUDGET / 3
  const files = fitItems(asList(changes.files), limit)
  const fileChanges = fitItems(asList(changes.fileChanges).map((file) => ({
    path: file?.path, isNew: file?.isNew === true, added: integer(file?.added), removed: integer(file?.removed),
    ...(file?.intent ? { intent: file.intent } : {}),
  })), limit)
  // 只留改动位置和统计，不归档 patch 原文。
  const hunks = fitItems(asList(changes.hunks).map((hunk) => ({
    file: hunk?.file, start: integer(hunk?.start), lines: asList(hunk?.lines).length,
  })), limit)
  return {
    snapshotId: flow.snapshot?.id ?? null,
    at: changes.at ?? null,
    added: integer(changes.added),
    removed: integer(changes.removed),
    ...(typeof changes.error === 'string' ? { error: changes.error.slice(0, 1000) } : {}),
    files: files.items,
    fileChanges: fileChanges.items,
    hunks: hunks.items,
    omitted: { files: files.omitted, fileChanges: fileChanges.omitted, hunks: hunks.omitted },
    diffTruncated: changes.diffTruncated === true || Boolean(files.omitted || fileChanges.omitted || hunks.omitted),
  }
}

function emptyReviewOverrides(record) {
  const { by, reviewId, version, at, blocking, dropped, coverage, rejectedOnly } = record
  const detail = Object.fromEntries(OVERRIDE_LISTS.map((key) => [key, []]))
  const counts = Object.fromEntries(OVERRIDE_LISTS.map((key) => [key, record[key].length]))
  counts.reason = Number(typeof record.reason === 'string')
  return { by, reviewId, version, at, blocking, dropped, coverage, rejectedOnly,
    ...detail, counts, omitted: { ...counts } }
}

function remainingEvidenceBytes(data) {
  return EVIDENCE_LIMIT - bytesOf({ ...data, sha256: SHA256_PLACEHOLDER })
}

function addReviewOverrideDetails(record, data) {
  const overrides = data.closure.overrides
  let budget = Math.min(REVIEW_OVERRIDES_BUDGET - bytesOf(overrides), remainingEvidenceBytes(data))
  // 明细整条保留，避免截断标识符。数组逗号计入预算，省略计数减少腾出的空间留作余量。
  for (const key of OVERRIDE_LISTS) {
    const kept = fitItems(record[key], budget)
    overrides[key] = kept.items
    overrides.omitted[key] = kept.omitted
    budget -= bytesOf(kept.items) - 2
  }
  if (overrides.counts.reason && bytesOf({ reason: record.reason }) - 1 <= budget) {
    overrides.reason = record.reason
    overrides.omitted.reason = 0
  }
}

function validReviewOverrides(record) {
  if (record === null) return true
  const hasReason = record != null && Object.hasOwn(record, 'reason')
  if (!hasKeys(record, hasReason ? [...OVERRIDE_FIELDS, 'reason'] : OVERRIDE_FIELDS)
    || !['risk', 'skip'].includes(record.by)
    || typeof record.at !== 'string' || !Number.isFinite(Date.parse(record.at))
    || !nonnegativeInteger(record.blocking) || (record.by === 'skip' && record.blocking !== 0)
    || !hasKeys(record.counts, OVERRIDE_DETAIL_KEYS) || !hasKeys(record.omitted, OVERRIDE_DETAIL_KEYS)) return false
  const { counts, omitted } = record
  if (!OVERRIDE_DETAIL_KEYS.every((key) => nonnegativeInteger(counts[key]) && nonnegativeInteger(omitted[key]))
    || !OVERRIDE_LISTS.every((key) => Array.isArray(record[key]) && Array.from(record[key]).every(nonemptyString)
      && new Set(record[key]).size === record[key].length && record[key].length + omitted[key] === counts[key])
    || !Object.entries(OVERRIDE_FLAG_DETAILS).every(([flag, key]) => record[flag] === (counts[key] > 0))
    || counts.blockingFindingIds > record.blocking
    || (hasReason && !nonemptyString(record.reason))
    || counts.reason > 1 || Number(hasReason) + omitted.reason !== counts.reason) return false
  const withoutReport = record.reviewId === null && record.version === null
  if (withoutReport ? record.by !== 'skip' || OVERRIDE_LISTS.some((key) => counts[key] > 0)
    : !nonemptyString(record.reviewId) || !nonemptyString(record.version)) return false
  return bytesOf(record) <= REVIEW_OVERRIDES_BUDGET
}

function nonemptyString(value) {
  return typeof value === 'string' && value.trim() !== ''
}

function nonnegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function addReviewAdvisoryDetails(items, omitted, data) {
  const review = data.review
  const budget = Math.min(REVIEW_BUDGET - bytesOf(review), remainingEvidenceBytes(data))
  const kept = fitItems(items, budget)
  review.items = kept.items
  review.omitted = omitted + kept.omitted
}

function terminalIdentity(flow) {
  const fallbackAt = flow.updatedAt ?? flow.createdAt ?? null
  if (flow.cancelled === true) return { kind: 'cancelled', at: flow.cancelledAt ?? fallbackAt }
  const decisionKinds = { passed: 'passed', skipped: 'skipped', 'accepted-with-gaps': 'accepted_with_gaps' }
  const inferred = flow.scopeReleaseReason === 'timeout' ? 'timed_out' : 'finished'
  const rawKind = flow.closure?.kind ?? (Object.hasOwn(decisionKinds, flow.acceptanceDecision?.status)
    ? decisionKinds[flow.acceptanceDecision.status] : inferred)
  const kind = TERMINAL_KINDS.has(rawKind) ? rawKind : 'finished'
  return { kind, at: flow.closure?.at ?? flow.acceptanceDecision?.at ?? flow.stages?.[flow.stage]?.decidedAt ?? fallbackAt }
}

function isRejectedCommand(row) {
  return typeof row?.command === 'string' && row.command.trim() !== '' && row.command.length <= SCOPE_COMMAND_LIMIT
    && typeof row.cwd === 'string' && row.cwd.trim() !== ''
    && REJECTED_COMMAND_STAGES.has(row.stage) && REJECTED_COMMAND_STATUSES.has(row.status)
}

const rejectedCommandKey = ({ command, cwd }) => JSON.stringify([command, cwd])

function rejectedCommandsOf(flow) {
  const cycle = flow.scopeCycle
  const rejectedCommands = []
  const seen = new Set()
  let rejectedCommandsOmitted = 0
  let bytes = 2 // JSON 数组的括号。
  // 申请补录时原条目已出待补队列，正式冻结之前仍没有获得授权。
  const requests = asList(cycle?.requests).filter((entry) => Number.isSafeInteger(entry?.deniedAt) && entry.deniedAt > 0
    && REJECTED_COMMAND_STAGES.has(entry.deniedStage))
  // 明确拒绝优先。同一命令在不同目录执行时分别记账。
  for (const [queue, status] of [[cycle?.declinedCommands, 'declined'], [cycle?.pendingCommands, 'not_decided'], [requests, 'not_decided']]) {
    for (const entry of uncoveredScopeCommands(asList(queue), flow.scope?.data)) {
      const row = { command: entry?.command, cwd: entry?.cwd, stage: entry?.deniedStage ?? entry?.stage, status }
      if (entry?.truncated || !isRejectedCommand(row)) {
        rejectedCommandsOmitted += 1
        continue
      }
      const key = rejectedCommandKey(row)
      if (seen.has(key)) continue
      seen.add(key)
      const size = bytesOf(row) + Number(rejectedCommands.length > 0)
      if (bytes + size > REJECTED_COMMANDS_BUDGET) {
        rejectedCommandsOmitted += 1
        continue
      }
      bytes += size
      rejectedCommands.push(row)
    }
  }
  return { rejectedCommands, rejectedCommandsOmitted }
}

function checksum(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

/**
 * 组装一份结项证据。
 *
 * 以前这里写的是独立文件：先在目标目录独占建草稿、fsync、rename、再读回来核验
 * （旧实现的 safeDirectory / hasEvidence / 草稿清理那一整套）。那套代码要防的是
 * 「目录被换成链接」「草稿被别人接管」「发布后内容对不上」——都是文件系统才有的问题。
 *
 * 现在证据就是流程状态里的一个字段，跟着 commitStrict 的那一次事务落盘：要么
 * 结项和证据一起写进去，要么两样都没有。原来那个「结项成功、证据失败、只能记在
 * 内存里等下次补」的窗口不存在了，所以那套防线和 persistTerminalEvidence 一起删掉。
 *
 * 代价是证据不再跟着项目目录走：清理流程行时它一起消失（用户拍板），要留档只能
 * 在清理前用 flowgate_evidence 读出来。审计表同样按流程清理（deleteFlowRecords），
 * 所以这份证据是这条流程唯一保留下来的自述——这也是它必须写清「每一关是谁批的」的原因。
 */

/**
 * 谁批准的每一关。
 *
 * 没有这一项时，全自动走完的流程与用户逐关点过的流程在证据里一模一样：都是
 * 「四关都过了」。而这两件事的可信度完全不同——前者是系统按规则放行，后者有人
 * 逐关看过。自动放行的关带上当时核过的判据，用户点过的关带上当时选的那个决定。
 */
function approvalsOf(flow, alignmentApproval) {
  const auto = flow?.autoPassed && typeof flow.autoPassed === 'object' && !Array.isArray(flow.autoPassed) ? flow.autoPassed : {}
  const receipts = flow?.gateReceipts && typeof flow.gateReceipts === 'object' && !Array.isArray(flow.gateReceipts) ? flow.gateReceipts : {}
  const decided = new Map()
  const userDecisions = new Set(['approve', 'pass', 'skip', 'accept-risk', 'accept-advisories'])
  for (const receipt of Object.values(receipts)) {
    const stage = receipt?.stage
    if (!stage || !userDecisions.has(receipt?.decision)) continue
    // 一关可能有多张收据（退回重做）：最后写入的那张才是这一关真的怎么过的。
    decided.set(stage, { decision: receipt.decision, round: receipt.round ?? null })
  }
  const rows = []
  for (const stage of ['S1', 'S2', 'S3', 'S4']) {
    // S1 可能留有前一版的门禁回执，这一版是否已批以对齐记录为准。
    if (stage === 'S1' && alignmentApproval == null) continue
    if (stage === 'S1' ? alignmentApproval.by === 'auto' : auto[stage]) {
      const entry = auto[stage]
      rows.push({
        stage,
        by: 'auto',
        round: entry?.round ?? null,
        at: stage === 'S1' ? alignmentApproval.at : entry?.at ?? null,
        ...(entry?.snapshot ? { snapshot: entry.snapshot } : {}),
        checks: Array.isArray(entry?.checks) ? entry.checks.slice(0, 20).map((item) => String(item).slice(0, 300)) : [],
      })
      continue
    }
    const user = decided.get(stage)
    if (stage === 'S1') {
      rows.push({ stage, by: 'user', decision: 'approve', round: user?.round ?? null, at: alignmentApproval.at })
    } else if (user) rows.push({ stage, by: 'user', decision: user.decision, round: user.round })
  }
  return rows
}
export function buildTerminalEvidence(flow, ledger) {
  if (flow?.finished !== true && flow?.cancelled !== true) throw new Error('只有已结项流程可以归档证据。')
  if (typeof flow.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(flow.id)) throw new Error('无法定位结项证据。')
  const acceptance = compactTerminalAcceptance(ledger, 'closure')
  // 零验收项的豁免理由随账本一起来（acceptanceLedger 给出）：证据里只写「0 条」，
  // 读的人分不清这是「声明过这次不需要验」还是「清单漏了」。
  // 只有声明过豁免理由的流程才带它：没声明的流程没有这段可写。
  const exemption = ledger?.exemption
  const terminal = terminalIdentity(flow)
  const doc = compactTerminalDoc(alignmentOf(flow))
  const overrides = reviewOverridesOf(flow)
  const blocking = overrides?.blocking ?? 0
  const { items: advisoryItems, omitted: advisoryOmitted, ...advisoryCounts } = reviewAdvisoriesOf(flow)
  const data = {
    version: FORMAT_VERSION,
    flowId: flow.id,
    title: excerpt(flow.title),
    stage: flow.stage,
    terminal,
    closure: { ...flow.closure, ...terminal, ...rejectedCommandsOf(flow), blocking,
      overrides: overrides === null ? null : emptyReviewOverrides(overrides) },
    ...(flow.cancelReason ? { cancelReason: flow.cancelReason } : {}),
    ...(flow.acceptanceDecision ? { acceptanceDecision: flow.acceptanceDecision } : {}),
    acceptance: exemption && typeof exemption === 'object' ? { ...acceptance, exemption } : acceptance,
    points: flow.test ? {
      pointAudit: flow.test.pointAudit ?? null,
      pointCounts: countPointResults(flow.test.directions.flatMap((direction) => direction.points)),
    } : null,
    diff: diffSummary(flow),
    // 每一关是谁批的：全自动走完的流程，用户可能一次按钮都没点过。
    approvals: approvalsOf(flow, doc?.approval),
    doc,
    // 流程根有没有被核对过，是这条流程可信度的一部分：探测失败时启动照常放行，
    // 但证据里不能装成「核验过」（G64）。
    ...(flow.rootUnverified === true ? { rootUnverified: true } : {}),
  }
  data.review = { ...advisoryCounts, blockingOverridden: blocking, items: [], omitted: advisoryOmitted + advisoryItems.length }
  if (overrides !== null) addReviewOverrideDetails(overrides, data)
  addReviewAdvisoryDetails(advisoryItems, advisoryOmitted, data)
  const sha256 = checksum(data)
  const bytes = bytesOf({ ...data, sha256 })
  if (bytes > EVIDENCE_LIMIT) {
    throw new Error('结项证据 ' + bytes + ' 字节，超过 ' + EVIDENCE_LIMIT + ' 字节上限，本次未保存。')
  }
  return { ...data, sha256, bytes }
}

/**
 * 核验一份已存的证据。
 *
 * 指纹覆盖除 sha256 / bytes 之外的全部字段：改一个字节就对不上。这是「存进库里的
 * 那份没被悄悄动过」的唯一凭据，读路径（flowgate_evidence、status 摘要）都要过这一关。
 */
export function verifyTerminalEvidence(evidence, flow) {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return { ok: false, reason: '证据不存在或格式无效。' }
  const { sha256, bytes: _bytes, ...data } = evidence
  if (data.version !== FORMAT_VERSION) return { ok: false, reason: '证据格式版本不匹配。' }
  if (typeof data.flowId !== 'string') return { ok: false, reason: '证据缺少流程标识。' }
  if (flow && data.flowId !== flow.id) return { ok: false, reason: '证据不属于这条流程。' }
  if (!Array.isArray(data.acceptance?.items)) return { ok: false, reason: '证据缺少验收账本。' }
  if (!Object.hasOwn(data, 'diff')) return { ok: false, reason: '证据缺少改动摘要。' }
  if (sha256 !== checksum(data)) return { ok: false, reason: '证据指纹不匹配，内容已被改动。' }
  if (!Object.hasOwn(data, 'doc') || !validTerminalDoc(data.doc)) {
    return { ok: false, reason: '结项证据的需求对齐记录无效。' }
  }
  if (!TERMINAL_KINDS.has(data.terminal?.kind) || !Object.hasOwn(data.terminal, 'at')
    || (data.terminal.at !== null && typeof data.terminal.at !== 'string')
    || data.closure?.kind !== data.terminal.kind || data.closure?.at !== data.terminal.at) {
    return { ok: false, reason: '结项证据的结束方式无效。' }
  }
  const { rejectedCommands, rejectedCommandsOmitted, overrides, blocking } = data.closure
  if (!validReviewOverrides(overrides) || blocking !== (overrides?.blocking ?? 0)) {
    return { ok: false, reason: '结项证据的评审越过记录无效。' }
  }
  if (!Array.isArray(rejectedCommands) || !Number.isSafeInteger(rejectedCommandsOmitted) || rejectedCommandsOmitted < 0
    || bytesOf(rejectedCommands) > REJECTED_COMMANDS_BUDGET || !rejectedCommands.every(isRejectedCommand)
    || new Set(rejectedCommands.map(rejectedCommandKey)).size !== rejectedCommands.length) {
    return { ok: false, reason: '结项证据的拒绝命令清单无效。' }
  }
  if (!Object.hasOwn(data, 'points')) return { ok: false, reason: '结项证据缺少测试要点账本。' }
  if (data.points === null ? data.closure?.testId != null
    : !validPointAudit(data.points?.pointAudit, data.points?.pointCounts)) {
    return { ok: false, reason: '结项证据的测试要点计数不一致。' }
  }
  const review = data.review
  if (review == null) return { ok: false, reason: '结项证据缺少评审建议清单。' }
  if (review.blockingOverridden !== blocking) return { ok: false, reason: '结项证据的评审阻塞计数不一致。' }
  // 计数是截断前的全量，items 只留预算允许的部分；两者只能在 omitted 上对账。
  if (!Array.isArray(review.items) || !['total', 'open', 'actionable', 'openDefects', 'needsEvidence', 'omitted']
    .every((key) => Number.isSafeInteger(review[key]) && review[key] >= 0)
    || review.items.length + review.omitted !== review.total
    || review.actionable > review.open || review.open > review.total
    || review.openDefects > review.open || review.needsEvidence > review.openDefects) {
    return { ok: false, reason: '结项证据的评审建议计数不一致。' }
  }
  // 接受风险不等于核实：risk_accepted 必须仍带 unverified；需核实的条目只能还是 open。
  const advisoryStates = new Set(['open', 'waived', 'risk_accepted'])
  if (review.items.some((item) => !advisoryStates.has(item?.state)
    || typeof item?.needsEvidence !== 'boolean'
    || (item.needsEvidence && (item.state !== 'open' || item.unverified !== true))
    || (item.state === 'risk_accepted' && item.unverified !== true))) {
    return { ok: false, reason: '结项证据的评审建议状态不一致。' }
  }
  return { ok: true, data }
}
