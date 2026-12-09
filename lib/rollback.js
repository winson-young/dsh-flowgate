/**
 * 退回单：一次「退回」要回答四个问题，各占一个字段，谁也不能顶替谁。
 *
 *   trigger  谁发起的——用户点了按钮？评审没过？测试没过？升档？补命令？
 *   reason   为什么退——具体是哪一类问题
 *   evidence 依据什么——被拒的命令原文、卡住的发现、没过的验收项
 *   note     一句话补充说明
 *
 * 以前这几件事挤在 reason 一个字符串里：命令被拒之后的人工退回记成 'user'，
 * 与用户主动点退回长得一模一样，按 reason 做的任何统计都会算错。
 * 现在 trigger 与 reason 正交：trigger 说「这条路是谁走的」，reason 说「为什么走」。
 *
 * 本模块只有纯函数，不碰磁盘、不碰 flow 之外的状态，便于单测。
 */
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '2813fedd441730fab43eb41f2f74e03316fef825a524fbc6a5ed771538e89f4f'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/** 说明与依据都要截断：退回单是要在界面上一行行念出来的，不是日志倾倒口。 */
const NOTE_LIMIT = 200
const EVIDENCE_LIMIT = 8
const EVIDENCE_ITEM_LIMIT = 200
/** 退回单只留最近若干张：复盘要看的是「这次为什么退」，不是全部历史。 */
export const ROLLBACK_LOG_LIMIT = 20

/** 封闭枚举：发起方必须说清自己是谁，服务端不再从阶段差反推。 */
export const ROLLBACK_TRIGGERS = Object.freeze(['user', 'review', 'test', 'upgrade', 'command-denied'])

export const ROLLBACK_REASONS = Object.freeze([
  'user',
  'review-rejected',
  'test-rejected',
  'upgrade-after-review',
  'upgrade-scope-overflow',
  'scope-commands-missing',
])

export const ROLLBACK_TRIGGER_TEXT = Object.freeze({
  user: '用户退回',
  review: '评审退回',
  test: '测试退回',
  upgrade: '升档退回',
  'command-denied': '补命令退回',
})

export const ROLLBACK_REASON_TEXT = Object.freeze({
  user: '用户手动退回',
  'review-rejected': '评审未通过',
  'test-rejected': '测试未通过',
  'upgrade-after-review': '升档后重做评审',
  'upgrade-scope-overflow': '升档后发现超出范围',
  'scope-commands-missing': '命令清单缺命令',
})

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** 每种发起方都有默认原因：调用方只声明 trigger 时也能得到一张完整的单。 */
export function defaultReasonFor(trigger) {
  switch (trigger) {
    case 'review': return 'review-rejected'
    case 'test': return 'test-rejected'
    case 'upgrade': return 'upgrade-after-review'
    case 'command-denied': return 'scope-commands-missing'
    default: return 'user'
  }
}

/** 依据去重、去空、逐条截断：同一批命令被拒两次不该在单子上写两遍。 */
function normalizeEvidence(evidence) {
  if (!Array.isArray(evidence)) return []
  const seen = new Set()
  const result = []
  for (const item of evidence) {
    const value = text(item).slice(0, EVIDENCE_ITEM_LIMIT)
    if (!value || seen.has(value)) continue
    seen.add(value)
    result.push(value)
    if (result.length >= EVIDENCE_LIMIT) break
  }
  return result
}

/**
 * 校验并规整一张退回单。字段不合法直接抛错——退回是状态机里最贵的一步，
 * 记错比记不上更糟：宁可在入口停下，也不要在流水里留一条读不懂的记录。
 */
export function makeOrder(input = {}) {
  const trigger = text(input.trigger)
  if (!ROLLBACK_TRIGGERS.includes(trigger)) {
    throw new Error(
      '退回单缺少合法的 trigger：只接受 ' + ROLLBACK_TRIGGERS.join(' / ') +
      '，收到的是 ' + String(input.trigger) + '。这次退回不会被执行。',
    )
  }
  const reason = text(input.reason) || defaultReasonFor(trigger)
  if (!ROLLBACK_REASONS.includes(reason)) {
    throw new Error(
      '退回单的 reason 不合法：只接受 ' + ROLLBACK_REASONS.join(' / ') +
      '，收到的是 ' + String(input.reason) + '。这次退回不会被执行。',
    )
  }
  // 'user' 这个原因只属于用户主动点退回。别的发起方借用它，正是 G28 要根治的病：
  // 「补命令退回」若记成「用户手动退回」，按原因做的统计又会错回原样。
  if (reason === 'user' && trigger !== 'user') {
    throw new Error(
      '退回单自相矛盾：reason=user 只用于用户主动退回，' + trigger + ' 有它自己的原因（' +
      defaultReasonFor(trigger) + '）。这次退回不会被执行。',
    )
  }
  return {
    trigger,
    reason,
    note: text(input.note).slice(0, NOTE_LIMIT),
    evidence: normalizeEvidence(input.evidence),
  }
}

/**
 * 调用方没声明 trigger 时的兜底：只按「从哪个阶段退回」推。
 * 这只是给老客户端留的退路——反推出来的值分不清「用户主动退回」与「补命令退回」，
 * 新代码一律显式声明，别依赖这里（G28）。
 */
export function fallbackTrigger(stage, to) {
  if (stage === 'S4' && to !== 'S1') return 'test'
  if (stage === 'S3' && to !== 'S1') return 'review'
  return 'user'
}

/** 单子的一句话说法：「补命令退回 · 命令清单缺命令」。 */
export function orderLabel(order) {
  const rawTrigger = order?.trigger ?? ''
  const rawReason = order?.reason ?? ''
  const trigger = ROLLBACK_TRIGGER_TEXT[rawTrigger] || rawTrigger || '退回'
  const reason = ROLLBACK_REASON_TEXT[rawReason] || rawReason || ''
  // 判重看的是原始码：trigger=user 与 reason=user 是同一件事，念两遍没有信息量。
  if (!rawReason || rawReason === rawTrigger) return trigger
  return trigger + ' · ' + reason
}

/**
 * 「本流程已退回 3 次（测试退回 2 · 评审退回 1）」；一次没退过时返回空串，不占版面。
 * 按**发起方**分档而不是按原因：G28 要回答的正是「谁在退」，原因与依据在最近一张单里。
 */
export function summaryLine(rollbacks) {
  const total = Number.isSafeInteger(rollbacks?.total) ? rollbacks.total : 0
  if (total <= 0) return ''
  const byTrigger = rollbacks?.byTrigger && typeof rollbacks.byTrigger === 'object' ? rollbacks.byTrigger : {}
  const parts = Object.entries(byTrigger)
    .filter(([, n]) => Number.isSafeInteger(n) && n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([trigger, n]) => (ROLLBACK_TRIGGER_TEXT[trigger] ?? trigger) + ' ' + n)
  return '本流程已退回 ' + total + ' 次' + (parts.length ? '（' + parts.join(' · ') + '）' : '')
}

/** 编号：RB-1、RB-2……与流水里的事件一一对应，界面和复盘都能直接引用。 */
export function rollbackId(sequence) {
  const n = Number.isSafeInteger(sequence) && sequence > 0 ? sequence : 1
  return 'RB-' + n
}

/**
 * 阶段字段只在真给了阶段时才写这一笔：flowgate_status 的 schema 把 from / requestedTo / to 声明成
 * { type: 'string' }（都不 required），写 null 会被宿主按「must be a string」拒收。省略键才是
 * 「这次没提阶段」——构造（noteRollback）与修复（pickEntry）共用这一条判据。
 */
function stageFields(source) {
  const out = {}
  if (typeof source.from === 'string') out.from = source.from
  if (typeof source.requestedTo === 'string') out.requestedTo = source.requestedTo
  if (typeof source.to === 'string') out.to = source.to
  return out
}

/** 记一笔：只增不减，跨回退累积——回退到 S1 会清产物，但「退过几次」是流程级事实。 */
export function noteRollback(previous, order, extras = {}) {
  const counts = previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : {}
  const byTrigger = counts.byTrigger && typeof counts.byTrigger === 'object' && !Array.isArray(counts.byTrigger) ? counts.byTrigger : {}
  const byReason = counts.byReason && typeof counts.byReason === 'object' && !Array.isArray(counts.byReason) ? counts.byReason : {}
  const total = (Number.isSafeInteger(counts.total) ? counts.total : 0) + 1
  const stages = stageFields({
    from: extras.from,
    requestedTo: extras.requestedTo ?? extras.to,
    to: extras.to,
  })
  const entry = {
    id: rollbackId(total),
    at: extras.at ?? new Date().toISOString(),
    ...stages,
    trigger: order.trigger,
    reason: order.reason,
    note: order.note,
    evidence: order.evidence,
    redirected: extras.redirected === true,
  }
  const log = Array.isArray(counts.log) ? counts.log.filter((item) => item && typeof item === 'object') : []
  return {
    total,
    byTrigger: { ...byTrigger, [order.trigger]: (Number.isSafeInteger(byTrigger[order.trigger]) ? byTrigger[order.trigger] : 0) + 1 },
    byReason: { ...byReason, [order.reason]: (Number.isSafeInteger(byReason[order.reason]) ? byReason[order.reason] : 0) + 1 },
    skipped: Number.isSafeInteger(counts.skipped) ? counts.skipped : 0,
    last: entry,
    log: [...log, entry].slice(-ROLLBACK_LOG_LIMIT),
  }
}

/**
 * 一张单至少要有认得出的 trigger：没有它就不是退回单，只是某个对象。
 * 只查「是不是字符串」不够（FD-06）：摘要会把 trigger 念成人话
 * （ROLLBACK_TRIGGER_TEXT），脏值念出来就是一串看不懂的词——
 * 认不出的单按「不是退回单」从账里剔除，与「坏行不进货架」同立场。
 */
function isEntry(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && typeof value.trigger === 'string' && ROLLBACK_TRIGGERS.includes(value.trigger)
}

/** 只留单据自己的字段：脏快照里的未知字段不该顺着工具 schema（additionalProperties: false）漏出去。 */
function pickEntry(entry) {
  return {
    id: typeof entry.id === 'string' ? entry.id : '',
    at: typeof entry.at === 'string' ? entry.at : '',
    ...stageFields(entry),
    trigger: entry.trigger,
    // reason 只认封闭枚举；脏值按该 trigger 的默认原因落，不给空串——
    // 「已退回 N 次」统计（byReason）以这里为源头，空串会造出无名分档。
    reason: ROLLBACK_REASONS.includes(entry.reason) ? entry.reason : defaultReasonFor(entry.trigger),
    note: typeof entry.note === 'string' ? entry.note : '',
    evidence: Array.isArray(entry.evidence) ? entry.evidence.filter((item) => typeof item === 'string') : [],
    redirected: entry.redirected === true,
  }
}

/** 坏形状一律按「还没退过」处理：一条脏快照不该让整个工作台打不开。 */
export function repairRollbacks(value) {
  const counts = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const safeCount = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : 0)
  const safeMap = (map) => {
    const result = {}
    if (!map || typeof map !== 'object' || Array.isArray(map)) return result
    for (const [key, n] of Object.entries(map)) {
      if (typeof key === 'string' && key && Number.isSafeInteger(n) && n > 0) result[key] = n
    }
    return result
  }
  const log = Array.isArray(counts.log)
    ? counts.log.filter(isEntry).slice(-ROLLBACK_LOG_LIMIT).map(pickEntry)
    : []
  // total 只认 total 是不够的：一份「total 丢了、log 还在」的快照会让下一张单重新从 RB-1
  // 编号，与 log 里的单撞号；而 log 只留 20 张，也不能直接拿条数当 total。
  // 三个下界取最大：声明的 total、log 里最大的 RB-N 序号、分档合计——编号与「已退回 N 次」
  // 必须与账上真有的单对得上，否则界面会念出「已退回 20 次（用户退回 50）」这种自相矛盾。
  // last 必须与 log 一起参与序号下界：log 被截断或清空而 last 还在时，只从 log 取序号会让
  // 下一张单重新从 RB-1 开始，与 last 里那张单撞号；界面也会因 total 为 0 不显示这张单。
  const byTrigger = safeMap(counts.byTrigger)
  const byReason = safeMap(counts.byReason)
  const sumOf = (map) => Object.values(map).reduce((sum, n) => sum + n, 0)
  const lastEntry = isEntry(counts.last) ? pickEntry(counts.last) : {}
  const idSequence = (entry) => {
    const match = /^RB-(\d+)$/.exec(entry.id)
    return match ? Number(match[1]) : 0
  }
  const maxId = [...log, lastEntry].reduce((max, entry) => Math.max(max, idSequence(entry)), 0)
  return {
    total: Math.max(safeCount(counts.total), log.length, maxId, sumOf(byTrigger), sumOf(byReason)),
    byTrigger,
    byReason,
    skipped: safeCount(counts.skipped),
    last: lastEntry,
    log,
  }
}

/** 空账：新流程、修复过的坏快照、界面兜底都用这一份，形状只有一个。 */
export function emptyRollbacks() {
  return { total: 0, byTrigger: {}, byReason: {}, skipped: 0, last: {}, log: [] }
}

/**
 * 读侧兜底：工具 schema 把 last 声明成对象，「还没退过」就必须是空对象而不是 null。
 * 快照里可能留着 null，手改过的脏值也可能是别的形状；这里统一归一成空对象，
 * 让构造（emptyRollbacks）、修复（repairRollbacks）、状态工具（flowgate_status）
 * 与客户端读的是同一套可空约定——空账只有一种形状。
 */
export function rollbacksView(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return emptyRollbacks()
  const last = value.last
  if (last && typeof last === 'object' && !Array.isArray(last)) return value
  return { ...value, last: {} }
}
