/**
 * dsh-flowgate · 流程说明文案
 *
 * 这里只做一件事：把流程状态翻译成用户与 Agent 都能读懂的中文句子。
 *
 * 单独成模块的理由是「念错」的代价：这些句子直接显示在工作台上、直接进 Agent 的作业单，
 * 一句「评审未通过」就足以让用户去翻报告找原因，一句「流程已结束」就能把带缺口结束
 * 说成全部通过。它们不写盘、不记事件、不碰快照——纯函数，给什么念什么。
 */

import { registerModuleRevision } from './revisions.js'
import { visibleEntries } from './ledger.js'
import { isClosed } from './stages.js'

export const FLOWGATE_MODULE_REVISION = '6aead4e49a8d6fe80b4d08d4781a5c59c30311f533e84e555049392a7eb93aa7'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

function stallStatusText(status) {
  const text = { pending: '待验证', pass: '通过', fail: '未通过', uncovered: '未覆盖', excluded: '环境受限' }[status]
  return text ?? (status ? String(status) : '未通过')
}

export function testStallNote(flow) {
  const stall = flow.testStall
  if (!stall || !Array.isArray(stall.gaps) || !stall.gaps.length) return ''
  // 这段文本会直接显示在工作台上，状态写英文码等于让用户自己翻译。
  const detail = stall.gaps.map((id) => id + '（' + stallStatusText(stall.statuses?.[id]) + '）').join('、')
  return '这些验收标准已连续 ' + (stall.reached ?? stall.streak) + ' 轮退回仍没通过：' + detail
}

export function reviewStallNote(flow) {
  const stall = flow.reviewStall
  if (!stall || !Array.isArray(stall.keys) || !stall.keys.length) return ''
  const byId = new Map((Array.isArray(flow.findings) ? flow.findings : []).map((entry) => [entry?.id, entry]))
  const detail = stall.keys.map((id) => {
    const entry = byId.get(id)
    if (!entry) return id
    const where = entry.file ? entry.file + (entry.line ? ':' + entry.line : '') : '（无位置）'
    const summary = String(entry.summary ?? '').replace(/\s+/gu, ' ').trim().slice(0, 60)
    return where + (summary ? ' ' + summary : '')
  }).join('；')
  return '这些评审发现已连续 ' + (stall.reached ?? stall.streak) + ' 轮退回仍没修掉：' + detail
}

export function stallNote(flow) {
  return testStallNote(flow) || reviewStallNote(flow)
}

export function redirectNote(flow, stall, side) {
  const times = side === 'review' ? (flow.reviewStall?.redirects ?? 0) : (flow.testStall?.redirects ?? 0)
  return '已改道 S1：' + stall + '。改代码这条路走不通，请改验收方案或明确接受缺口；改道后重新计数，这是第 ' + times + ' 次改道。'
}

export function reviewStallKeys(flow) {
  const round = Number.isSafeInteger(flow.reviewRound) ? flow.reviewRound : 0
  return visibleEntries(Array.isArray(flow.findings) ? flow.findings : [], round)
    .filter((entry) => entry?.blocking === true)
    .map((entry) => String(entry.id))
    .sort()
}

export function countPointResults(points) {
  const counts = { total: points.length, pass: 0, fail: 0, uncovered: 0, excluded: 0 }
  for (const point of points) {
    if (point?.result === 'pass') counts.pass += 1
    else if (point?.result === 'fail') counts.fail += 1
    else if (point?.result === 'excluded') counts.excluded += 1
    else counts.uncovered += 1
  }
  return counts
}

export const POINT_AUDIT_FIELDS = ['planned', 'submitted', 'accepted', 'dropped', 'missing', 'extra']

export function validPointAudit(audit, counts) {
  return POINT_AUDIT_FIELDS.every((key) => Number.isSafeInteger(audit?.[key]) && audit[key] >= 0)
    && ['total', 'pass', 'fail', 'uncovered', 'excluded'].every((key) => Number.isSafeInteger(counts?.[key]) && counts[key] >= 0)
    && audit.submitted === audit.accepted + audit.dropped
    && audit.accepted + audit.missing === audit.planned + audit.extra
    && audit.extra <= audit.accepted && audit.missing <= counts.uncovered
    && counts.total === audit.planned + audit.extra
    && counts.total === counts.pass + counts.fail + counts.uncovered + counts.excluded
}

export function pointAuditSentence(audit) {
  return '测试要点交件 ' + audit.submitted + ' 项，入账 ' + audit.accepted + ' 项，未入账 ' + audit.dropped
    + ' 项（计划 ' + audit.planned + ' 项、缺交 ' + audit.missing + ' 项、计划外 ' + audit.extra + ' 项）。'
}

export function gapSentence(counts, pointCounts) {
  const ac = counts ?? {}
  const points = pointCounts ?? {}
  return '验收标准 ' + (ac.pass ?? 0) + ' 通过 / ' + (ac.fail ?? 0) + ' 未通过 / ' + (ac.uncovered ?? 0) + ' 未覆盖 / ' + (ac.excluded ?? 0) + ' 环境受限（共 ' + (ac.total ?? 0) + ' 条），'
    + '测试要点 ' + (points.fail ?? 0) + ' 失败 / ' + (points.uncovered ?? 0) + ' 未覆盖（共 ' + (points.total ?? 0) + ' 个）'
}

export function reviewOverrideSentence(record) {
  if (record?.by !== 'risk' && record?.by !== 'skip') return ''
  const count = (key) => record.counts?.[key] ?? record[key]?.length ?? 0
  const details = []
  if (record.blocking > 0) details.push(record.blocking + ' 条阻塞发现')
  if (count('unverifiedAngles') > 0) details.push(count('unverifiedAngles') + ' 个未核实角度')
  if (count('unverifiedDefectIds') > 0) details.push(count('unverifiedDefectIds') + ' 条未核实缺陷')
  if (record.dropped) details.push('有发现未入账')
  if (record.coverage) details.push('有角度未覆盖')
  if (record.rejectedOnly) details.push('有角度的发现全部因缺少证据字段被丢弃')
  const action = record.by === 'risk' ? '用户接受风险后越过评审门禁' : '用户跳过评审门禁'
  return 'S3 评审：' + action + (details.length ? '（' + details.join('、') + '）' : '')
}

export function closureSentence(flow, overrides = flow.closure?.overrides) {
  const closure = flow.closure
  const kind = flow.cancelled ? 'cancelled' : closure?.kind
  if (!closure && !flow.finished && !flow.cancelled) return '流程进行中'
  const override = reviewOverrideSentence(overrides)
  let result
  switch (kind) {
    case 'cancelled': result = '流程已结束：用户已放弃'; break
    case 'timed_out': result = '流程已结束：门禁等待超时'; break
    case 'skipped': result = '流程已结束：用户跳过验收门禁'; break
    case 'passed': result = override ? '流程已结束：验收通过' : '流程已结束：全部验收通过'; break
    case 'accepted_with_gaps':
      result = '流程已结束：带缺口结束（用户明确接受未通过/未覆盖/环境受限项）——'
        + gapSentence(closure.counts, closure.pointCounts)
        + (closure.note ? '；用户补充的接受原因：' + closure.note : '')
      break
    default: result = '流程已结束（结束方式未记录）'
  }
  return override ? result + '；' + override : result
}

export function agentNote(flow) {
  const list = flow.remediation
  if (!list) return ''
  const items = Array.isArray(list.items) ? list.items : []
  const advisories = Array.isArray(list.advisories) ? list.advisories : []
  if (isClosed(flow)) {
    const unverified = [...new Set(items.filter((item) => item?.source === 'acceptance'
      && (item.status === 'pending' || item.status === 'uncovered')).map((item) => item.ac).filter(Boolean))]
    const ending = flow.cancelled ? '流程已放弃' : '流程已结束'
    const coverage = unverified.length ? '，退回时未经验证的验收标准为 ' + unverified.join('、') : ''
    return ending + '。历史小结：上次退回记录有 ' + items.length + ' 项、非阻塞建议 ' + advisories.length + ' 条' + coverage + '。'
  }
  const tail = advisories.length
    ? '另有 ' + advisories.length + ' 条非阻塞发现（含 MINOR、范围外建议及未核实条目），不计入修复要求、不要主动改：用户接受后会自动从清单消失。'
    : ''
  return '退回修复清单（按 AC）：' + JSON.stringify({ reason: list.reason, note: list.note, items }) + tail
}
