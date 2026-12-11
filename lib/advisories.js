import { findingId } from './ledger.js'
import { registerModuleRevision } from './revisions.js'
import { normalizeTarget } from './scope.js'

export const FLOWGATE_MODULE_REVISION = '3795636371bfdbe893b8d553be77dd3bb51a052f8b543ab2d8b42dd9f0ea7ee7'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

const ITEM_LIMIT = 100

/** 发现账本跨轮保留，当前报告补充历史快照可能没有的位置和归属。 */
export function reviewAdvisoriesOf(flow) {
  const findings = new Map()
  for (const entry of flow.findings ?? []) {
    if (entry.blocking !== false || !['open', 'persisting', 'waived'].includes(entry.state)) continue
    findings.set(entry.id, entry)
  }
  for (const angle of flow.review?.angles ?? []) {
    for (const finding of angle.findings ?? []) {
      const id = finding.id ?? findingId(finding)
      if (finding.blocking !== false) continue
      const previous = findings.get(id)
      // 重复身份只要有一条未经核实，就不能生成返工作业。
      const unverified = finding.unverified === true || previous?.unverified === true
      findings.set(id, { ...previous, ...finding, id, unverified })
    }
  }
  const scope = flow.scope?.data
  const allowed = new Set((scope?.in_scope?.files_expected_to_change ?? [])
    .map((file) => normalizeTarget(flow.cwd, file)))
  const acs = new Set((scope?.acceptance_criteria ?? []).map(({ id }) => id))
  const items = []
  let open = 0
  let actionable = 0
  for (const finding of findings.values()) {
    const state = finding.state === 'waived' ? 'waived' : 'open'
    const canRepair = state === 'open' && finding.kind === 'defect' && finding.unverified !== true
      && finding.fileInScope === true && finding.acMatched === true && Boolean(finding.resolvedFile)
      && allowed.has(normalizeTarget(flow.cwd, finding.resolvedFile)) && acs.has(finding.ac)
    if (state === 'open') open += 1
    if (canRepair) actionable += 1
    items.push({
      id: finding.id, file: String(finding.file ?? '').slice(0, 400), line: finding.line ?? null,
      summary: String(finding.summary ?? '').slice(0, 200), severity: finding.severity, kind: finding.kind,
      ac: finding.ac ?? null, state, unverified: finding.unverified === true, actionable: canRepair,
    })
  }
  items.sort((a, b) => Number(b.actionable) - Number(a.actionable) || Number(b.state === 'open') - Number(a.state === 'open'))
  return { total: items.length, open, actionable, items: items.slice(0, ITEM_LIMIT), omitted: Math.max(0, items.length - ITEM_LIMIT) }
}

export function reviewAdvisoryLines(summary, limit = 5) {
  const items = summary.items.filter((item) => item.state === 'open')
  const lines = items.slice(0, limit).map(({ file, line, summary: text }) =>
    '- ' + (file ? file + (line ? ':' + line : '') + ' · ' : '') + text)
  const remaining = summary.open - lines.length
  if (remaining > 0) lines.push('另有 ' + remaining + ' 条未展开。')
  return lines
}
