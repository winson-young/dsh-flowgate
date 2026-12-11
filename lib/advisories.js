import { findingId } from './ledger.js'
import { FINDINGS_LIMIT, REPORT_ENTRY_LIMIT, REVISION_NOTE_LIMIT } from './limits.js'
import { registerModuleRevision } from './revisions.js'
import { normalizeTarget } from './scope.js'

export const FLOWGATE_MODULE_REVISION = 'd08f2eb2eff731bfdae5dac07f7c20b3649b700d9ddada0ee0429ac6654559de'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

const ITEM_LIMIT = 100
const ANGLE_ID_LIMIT = 256
const REPORT_ID_LIMIT = 128
const FINDING_ID_LIMIT = 64
const FINDING_COUNT_LIMIT = REPORT_ENTRY_LIMIT * FINDINGS_LIMIT
const OVERRIDE_LISTS = {
  unverifiedAngles: [REPORT_ENTRY_LIMIT, ANGLE_ID_LIMIT],
  unverifiedDefectIds: [FINDING_COUNT_LIMIT, FINDING_ID_LIMIT],
  droppedAngles: [REPORT_ENTRY_LIMIT, ANGLE_ID_LIMIT],
  coverageAngles: [REPORT_ENTRY_LIMIT, ANGLE_ID_LIMIT],
  rejectedAngles: [REPORT_ENTRY_LIMIT, ANGLE_ID_LIMIT],
  blockingFindingIds: [FINDING_COUNT_LIMIT, FINDING_ID_LIMIT],
}
const OVERRIDE_FLAGS = ['dropped', 'coverage', 'rejectedOnly']
const OVERRIDE_KEYS = new Set(['by', 'reviewId', 'version', 'at', 'blocking', 'reason', ...OVERRIDE_FLAGS, ...Object.keys(OVERRIDE_LISTS)])
const TRUNCATED = '…（超长已截断）'
const recordObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const boundedText = (value, limit) => typeof value === 'string' && value.trim() !== '' && value.length <= limit

function boundedPrefix(value, limit) {
  if (value.length <= limit) return value
  const last = value.charCodeAt(limit - 1)
  return value.slice(0, last >= 0xD800 && last <= 0xDBFF ? limit - 1 : limit)
}

export function reviewOverrideReason(value) {
  if (typeof value !== 'string') return ''
  const reason = value.trim()
  return reason.length <= REVISION_NOTE_LIMIT ? reason : boundedPrefix(reason, REVISION_NOTE_LIMIT) + TRUNCATED
}

export function reviewOverrideIds(key, ids) {
  const [count, length] = OVERRIDE_LISTS[key]
  const bounded = ids.filter((id) => typeof id === 'string')
    .map((id) => boundedPrefix(id, length)).filter((id) => id.trim() !== '')
  return [...new Set(bounded)].sort().slice(0, count)
}

function validOverride(value) {
  if (!recordObject(value) || Object.keys(value).some((key) => !OVERRIDE_KEYS.has(key))) return false
  if (value.by !== 'risk' && value.by !== 'skip') return false
  if (value.reviewId === null || value.version === null) {
    if (value.by !== 'skip' || value.reviewId !== null || value.version !== null) return false
  } else if (!boundedText(value.reviewId, REPORT_ID_LIMIT) || !boundedText(value.version, REPORT_ID_LIMIT)) return false
  if (!boundedText(value.at, 40)) return false
  const timestamp = Date.parse(value.at)
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== value.at) return false
  if (!Number.isSafeInteger(value.blocking) || value.blocking < 0) return false
  if (Object.hasOwn(value, 'reason') && !boundedText(value.reason, REVISION_NOTE_LIMIT + TRUNCATED.length)) return false
  if (!OVERRIDE_FLAGS.every((key) => typeof value[key] === 'boolean')) return false
  if (!Object.entries(OVERRIDE_LISTS).every(([key, [count, length]]) => {
    const ids = value[key]
    return Array.isArray(ids) && ids.length <= count && Array.from(ids).every((id) => boundedText(id, length))
      && new Set(ids).size === ids.length
  })) return false
  if ((!value.dropped && value.droppedAngles.length) || (!value.coverage && value.coverageAngles.length)
    || (!value.rejectedOnly && value.rejectedAngles.length)) return false
  if (value.reviewId === null) {
    return value.blocking === 0 && OVERRIDE_FLAGS.every((key) => !value[key])
      && Object.keys(OVERRIDE_LISTS).every((key) => value[key].length === 0)
  }
  return true
}

function overrideMatchesReview(flow, value) {
  const record = flow.stages?.S3
  if (flow.stage !== 'S4') return false
  if (value.by === 'risk') {
    if (record.status !== 'accepted_with_risk' || record.gate !== 'risk_accepted') return false
  } else if (record.status !== 'skipped_by_user' || record.gate !== 'skipped') return false
  return flow.review == null ? value.reviewId === null
    : value.reviewId === flow.review.id && value.version === flow.review.snapshot?.id
}

/** 当前轮次签收只认阶段记录与当前报告身份。历史审计从事件读取。 */
export function reviewOverridesOf(flow) {
  const value = flow?.stages?.S3?.reviewOverrides
  return validOverride(value) && overrideMatchesReview(flow, value) ? value : null
}

/** 快照准入须区分「没有例外」与「例外凭据缺失或损坏」。 */
export function validReviewOverrideRecord(flow) {
  const record = flow?.stages?.S3
  if (!recordObject(record) || !Object.hasOwn(record, 'reviewOverrides')) return false
  if (['S1', 'S2', 'S4'].some((stage) => Object.hasOwn(flow.stages[stage] ?? {}, 'reviewOverrides'))) return false
  if (record.reviewOverrides !== null) return reviewOverridesOf(flow) !== null
  const status = typeof record.status === 'string' ? record.status.trim().toLowerCase() : record.status
  const gate = typeof record.gate === 'string' ? record.gate.trim().toLowerCase() : record.gate
  return !['skipped_by_user', 'accepted_with_risk'].includes(status) && !['skipped', 'risk_accepted'].includes(gate)
}

/** 门禁只判本次交件，且不受界面展示上限影响。 */
export function unverifiedMinorDefectsOf(review) {
  const pending = new Map()
  for (const angle of review?.angles ?? []) {
    for (const finding of angle.findings ?? []) {
      if (finding.severity !== 'MINOR' || finding.kind !== 'defect' || finding.unverified !== true) continue
      pending.set(findingId(finding), finding)
    }
  }
  return pending
}

/** 发现账本跨轮保留，由当前报告补充位置及归属。 */
export function reviewAdvisoriesOf(flow) {
  const findings = new Map()
  for (const entry of flow.findings ?? []) {
    if (entry.blocking !== false || !['open', 'persisting', 'waived'].includes(entry.state)) continue
    findings.set(entry.id, entry)
  }
  const pending = unverifiedMinorDefectsOf(flow.review)
  const acceptance = reviewOverridesOf(flow)
  const accepted = new Set(acceptance?.by === 'risk' ? acceptance.unverifiedDefectIds : [])
  const reported = new Map()
  for (const angle of flow.review?.angles ?? []) {
    for (const finding of angle.findings ?? []) {
      const id = finding.id ?? findingId(finding)
      if (finding.blocking !== false) continue
      const previous = reported.get(id)
      // 重复身份只要有一条未经核实，就不能生成返工作业。
      const unverified = finding.unverified === true || previous?.unverified === true
      reported.set(id, { ...findings.get(id), ...previous, ...finding, id, unverified })
    }
  }
  for (const [id, finding] of reported) {
    const unresolved = pending.get(id)
    findings.set(id, unresolved ? { ...finding, ...unresolved, id } : finding)
  }
  const scope = flow.scope?.data
  const allowed = new Set((scope?.in_scope?.files_expected_to_change ?? [])
    .map((file) => normalizeTarget(flow.cwd, file)))
  const acs = new Set((scope?.acceptance_criteria ?? []).map(({ id }) => id))
  const items = []
  let open = 0
  let actionable = 0
  let openDefects = 0
  let needsEvidence = 0
  for (const finding of findings.values()) {
    const pendingDefect = pending.has(finding.id)
    const state = pendingDefect && accepted.has(finding.id) ? 'risk_accepted'
      : pendingDefect || finding.state !== 'waived' ? 'open' : 'waived'
    const evidenceMissing = pendingDefect && state === 'open'
    const canRepair = state === 'open' && finding.kind === 'defect' && finding.unverified !== true
      && finding.fileInScope === true && finding.acMatched === true && Boolean(finding.resolvedFile)
      && allowed.has(normalizeTarget(flow.cwd, finding.resolvedFile)) && acs.has(finding.ac)
    if (state === 'open') {
      open += 1
      if (finding.kind === 'defect') openDefects += 1
    }
    if (evidenceMissing) needsEvidence += 1
    if (canRepair) actionable += 1
    items.push({
      id: finding.id, file: String(finding.file ?? '').slice(0, 400), line: finding.line ?? null,
      summary: String(finding.summary ?? '').slice(0, 200), severity: finding.severity, kind: finding.kind,
      ac: finding.ac ?? null, state, unverified: finding.unverified === true, actionable: canRepair, needsEvidence: evidenceMissing,
    })
  }
  items.sort((a, b) => Number(b.needsEvidence) - Number(a.needsEvidence)
    || Number(b.state === 'risk_accepted') - Number(a.state === 'risk_accepted')
    || Number(b.actionable) - Number(a.actionable) || Number(b.state === 'open') - Number(a.state === 'open'))
  return { total: items.length, open, actionable, openDefects, needsEvidence,
    items: items.slice(0, ITEM_LIMIT), omitted: Math.max(0, items.length - ITEM_LIMIT) }
}

export function reviewAdvisoryLines(summary, limit = 5) {
  const items = summary.items.filter((item) => item.state === 'open')
  const lines = items.slice(0, limit).map(({ file, line, summary: text }) =>
    '- ' + (file ? file + (line ? ':' + line : '') + ' · ' : '') + text)
  const remaining = summary.open - lines.length
  if (remaining > 0) lines.push('另有 ' + remaining + ' 条未展开。')
  return lines
}
