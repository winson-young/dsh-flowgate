import { findingId } from './ledger.js'
import { registerModuleRevision } from './revisions.js'
import { normalizeTarget } from './scope.js'

export const FLOWGATE_MODULE_REVISION = 'f8d05d1a2d4ac8aaba9aa96f22f9c8657bdde75e9dbc28be207afb7ca953a1d3'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

const ITEM_LIMIT = 100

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
  const acceptance = flow.stages?.S3?.riskAcceptance
  const accepted = new Set(acceptance && acceptance.reviewId === flow.review?.id
    && acceptance.version === flow.review?.snapshot?.id ? acceptance.unverifiedDefectIds : [])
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
