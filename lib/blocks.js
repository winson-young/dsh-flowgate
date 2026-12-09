/**
 * 交件被拦账本：一次「被打回来」要回答四个问题，各占一个字段。
 *
 *   stage    在哪一关被打回（S1–S4）
 *   kind     被打回的是哪一份产物（对齐确认 / 开发交付 / 评审报告 / 测试报告）
 *   decision 是「补完还能过」还是「要人判断」（needs-revision / halt）
 *   reasons  拦了几条原因，第一条是什么
 *
 * 为什么不塞进 rollbacks：rollbacks 记的是「换了阶段」，被拦记的是「没换阶段」。
 * 一个换阶段、一个不换，合成一个数之后，「退回占比」「同一批卡住改道 S1」都会跟着算错，
 * 而界面也会把「评审没过」与「报告没交成」念成同一件事。
 *
 * 为什么不只放快照里：快照有 8MB 上限，账本只留最近 20 条明细；跨流程复盘要问
 * 「这个项目在评审上被拦了多少次」，那是按目录聚合的查询，只有落库才答得出来。
 *
 * 本模块只有纯函数，不碰磁盘、不碰 flow 之外的状态，便于单测。
 */
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '8c5450814e99e78ca12c205b92b77cbfe8870b6b4d46f250e4860d9a99c89ce8'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/** 被拦账只留最近若干条：复盘要看的是「这次为什么被拦」，全量历史在库里。 */
export const BLOCK_LOG_LIMIT = 20
/** 第一条原因截断：账本是要在界面上一行念出来的，不是日志倾倒口。 */
const REASON_LIMIT = 200

/** 封闭枚举：认不出的条目按「不是一次被拦」剔除，与「坏行不进货架」同立场。 */
export const BLOCK_STAGES = Object.freeze(['S1', 'S2', 'S3', 'S4'])
export const BLOCK_KINDS = Object.freeze(['align', 'dev-summary', 'review', 'test'])
export const BLOCK_DECISIONS = Object.freeze(['needs-revision', 'halt'])

export const BLOCK_KIND_TEXT = Object.freeze({
  align: '对齐确认',
  'dev-summary': '开发交付',
  review: '评审报告',
  test: '测试报告',
})

export const BLOCK_DECISION_TEXT = Object.freeze({
  'needs-revision': '要求补证据后重提',
  halt: '自动模式拦下',
})

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** 编号：BL-1、BL-2……界面与复盘都能直接引用，不用再翻快照。 */
export function blockId(sequence) {
  const n = Number.isSafeInteger(sequence) && sequence > 0 ? sequence : 1
  return 'BL-' + n
}

/** 空账：新流程、修复过的坏快照、界面兜底都用这一份，形状只有一个。 */
export function emptyBlocks() {
  return { total: 0, byStage: {}, byKind: {}, byDecision: {}, last: {}, log: [] }
}

/**
 * 记一笔：只增不减，跨阶段累积。
 * 交件成功不清账——「被拦过几次」是流程级事实，不是当前这一轮的便签
 * （当前这一轮的便签仍然是 flow.reviewDefects / flow.docBlocked，各管各的）。
 */
export function noteBlock(previous, input) {
  const counts = previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : {}
  const byStage = counts.byStage && typeof counts.byStage === 'object' && !Array.isArray(counts.byStage) ? counts.byStage : {}
  const byKind = counts.byKind && typeof counts.byKind === 'object' && !Array.isArray(counts.byKind) ? counts.byKind : {}
  const byDecision = counts.byDecision && typeof counts.byDecision === 'object' && !Array.isArray(counts.byDecision) ? counts.byDecision : {}
  const total = (Number.isSafeInteger(counts.total) ? counts.total : 0) + 1
  const reasons = Array.isArray(input.reasons) ? input.reasons.filter((item) => typeof item === 'string' && item.trim()) : []
  const entry = {
    id: blockId(total),
    at: input.at ?? new Date().toISOString(),
    stage: input.stage,
    round: Number.isSafeInteger(input.round) ? input.round : 0,
    kind: input.kind,
    decision: input.decision,
    reasons: reasons.length,
    first: text(reasons[0]).slice(0, REASON_LIMIT),
  }
  const bump = (map, key) => ({ ...map, [key]: (Number.isSafeInteger(map[key]) ? map[key] : 0) + 1 })
  const log = Array.isArray(counts.log) ? counts.log.filter((item) => item && typeof item === 'object') : []
  return {
    total,
    byStage: bump(byStage, entry.stage),
    byKind: bump(byKind, entry.kind),
    byDecision: bump(byDecision, entry.decision),
    last: entry,
    log: [...log, entry].slice(-BLOCK_LOG_LIMIT),
  }
}

/**
 * 一条明细至少要有认得出的 stage / kind / decision：没有它就不是被拦记录，只是某个对象。
 * 只查「是不是字符串」不够——摘要会把 kind 念成人话（BLOCK_KIND_TEXT），
 * 脏值念出来就是一串看不懂的词。
 */
function isEntry(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && BLOCK_STAGES.includes(value.stage)
    && BLOCK_KINDS.includes(value.kind)
    && BLOCK_DECISIONS.includes(value.decision)
}

/** 只留单据自己的字段：脏快照里的未知字段不该顺着工具 schema（additionalProperties: false）漏出去。 */
function pickEntry(entry) {
  return {
    id: typeof entry.id === 'string' ? entry.id : '',
    at: typeof entry.at === 'string' ? entry.at : '',
    stage: entry.stage,
    round: Number.isSafeInteger(entry.round) && entry.round >= 0 ? entry.round : 0,
    kind: entry.kind,
    decision: entry.decision,
    reasons: Number.isSafeInteger(entry.reasons) && entry.reasons >= 0 ? entry.reasons : 0,
    first: typeof entry.first === 'string' ? entry.first : '',
  }
}

/** 坏形状一律按「还没被拦过」处理：一条脏快照不该让整个工作台打不开。 */
export function repairBlocks(value) {
  const counts = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const safeCount = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : 0)
  const safeMap = (map, allowed) => {
    const result = {}
    if (!map || typeof map !== 'object' || Array.isArray(map)) return result
    for (const [key, n] of Object.entries(map)) {
      if (allowed.includes(key) && Number.isSafeInteger(n) && n > 0) result[key] = n
    }
    return result
  }
  const log = Array.isArray(counts.log)
    ? counts.log.filter(isEntry).slice(-BLOCK_LOG_LIMIT).map(pickEntry)
    : []
  // total 与编号必须与账上真有的条目对得上，否则界面会念出「被拦 20 次（评审 50）」这种自相矛盾。
  // 三个下界取最大：声明的 total、log 里最大的 BL-N 序号、分档合计。
  const byStage = safeMap(counts.byStage, BLOCK_STAGES)
  const byKind = safeMap(counts.byKind, BLOCK_KINDS)
  const byDecision = safeMap(counts.byDecision, BLOCK_DECISIONS)
  const sumOf = (map) => Object.values(map).reduce((sum, n) => sum + n, 0)
  const lastEntry = isEntry(counts.last) ? pickEntry(counts.last) : {}
  const idSequence = (entry) => {
    const match = /^BL-(\d+)$/.exec(entry.id)
    return match ? Number(match[1]) : 0
  }
  const maxId = [...log, lastEntry].reduce((max, entry) => Math.max(max, idSequence(entry)), 0)
  return {
    total: Math.max(safeCount(counts.total), log.length, maxId, sumOf(byStage), sumOf(byKind), sumOf(byDecision)),
    byStage,
    byKind,
    byDecision,
    last: lastEntry,
    log,
  }
}

/**
 * 读侧兜底：工具 schema 把 last 声明成对象，「还没被拦过」就必须是空对象而不是 null。
 * 快照里可能留着 null，手改过的脏值也可能是别的形状；这里统一归一成空对象。
 */
export function blocksView(value) {
  const blocks = repairBlocks(value)
  return { ...blocks, last: blocks.last ?? {} }
}

/**
 * 「本流程交件被拦 2 次（评审报告 2 次）」；一次没被拦过时返回空串，不占版面。
 * 按**产物**分档而不是按阶段：用户关心的是「哪一份交不上去」，
 * 阶段与决定方式在最近一条明细里。
 */
export function blocksSummaryLine(blocks) {
  const total = Number.isSafeInteger(blocks?.total) ? blocks.total : 0
  if (total <= 0) return ''
  const byKind = blocks?.byKind && typeof blocks.byKind === 'object' ? blocks.byKind : {}
  const parts = Object.entries(byKind)
    .filter(([, n]) => Number.isSafeInteger(n) && n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([kind, n]) => (BLOCK_KIND_TEXT[kind] ?? kind) + ' ' + n)
  return '本流程交件被拦 ' + total + ' 次' + (parts.length ? '（' + parts.join(' · ') + '）' : '')
}
