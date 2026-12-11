import { createHash } from "node:crypto"
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '804b2e2568d26310fb40cdc70e88b9495e0cb7f4a4bf2b6bb3b5d68071b4ec4f'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

// 行号、标点、空白都不该影响「这是不是同一处问题」的判断：
// 同一处缺陷下一轮换了行号再来一次，必须落回同一个 id。
const LINE_REFERENCE = /第\s*\d+\s*行|line\s*\d+|\b\d+:\d+\b/giu
const KEEP = /[^\p{L}\p{N}]+/gu

/** 归一化摘要：只保留文字与数字，去掉行号。 */
export function normalizeSummary(summary) {
  return String(summary ?? "").replace(LINE_REFERENCE, "").replace(KEEP, "").toLowerCase()
}

/** 摘要开头的「[函数 · 分支]」前缀里，函数名是同一处问题最稳定的识别点。 */
export function summarySymbol(summary) {
  const match = /^\[([^\]]*)\]/u.exec(String(summary ?? ""))
  if (!match) return ""
  return match[1].split("·")[0].trim().toLowerCase()
}

/** 路径一律归一：同一文件用 a/b.js、a\\b.js、./a/b.js 写的都是同一处。 */
export function normalizeFile(file) {
  return String(file ?? "").replace(/\\/gu, "/").replace(/^\.\//u, "").toLowerCase()
}

/** 发现的稳定身份：file + 符号 + 归一化摘要。与行号无关，所以换行号不会换 id。 */
export function findingId(finding) {
  const file = normalizeFile(finding?.file)
  const symbol = summarySymbol(finding?.summary)
  const body = normalizeSummary(finding?.summary)
  return createHash("sha1").update(file + "\u0000" + symbol + "\u0000" + body).digest("hex").slice(0, 16)
}

/**
 * 把 hunks 折成「新文件里被这次改动覆盖的行区间」。
 * -U3 的 hunk 自带上下文行，所以落在这个区间里的发现就算「本轮碰过它」。
 */
export function hunkRanges(hunks) {
  const ranges = new Map()
  for (const hunk of Array.isArray(hunks) ? hunks : []) {
    const file = normalizeFile(hunk?.file)
    if (!file) continue
    const start = Number(hunk?.start)
    if (!Number.isSafeInteger(start) || start < 1) continue
    const lines = Array.isArray(hunk?.lines) ? hunk.lines : []
    let cursor = start
    let end = start
    for (const line of lines) {
      if (line?.kind === "del") continue
      end = cursor
      cursor += 1
    }
    const list = ranges.get(file) ?? []
    list.push([start, Math.max(end, start)])
    ranges.set(file, list)
  }
  return ranges
}

/** 这一行是否落在本轮任一 hunk 的覆盖区间内。 */
export function touchedByHunk(ranges, file, line) {
  const list = ranges.get(normalizeFile(file))
  const at = Number(line)
  if (!list || !Number.isSafeInteger(at) || at < 1) return false
  return list.some(([start, end]) => at >= start && at <= end)
}

/**
 * 每轮评审判一次账：
 * - 上一轮还开着的发现，本轮 hunk 覆盖了它所在的行，就判 fixed；
 * - 本轮报告里又出现的同一个 id，判 persisting 并把 rounds 加一；
 * - 本轮第一次出现的，判 open 并记下 firstSeenRound。
 * 返回的 entries 是这条流程唯一的发现账本，跨轮存在；调用方整体写回即可。
 */
export function reconcileLedger({ entries, submitted, hunks, round } = {}) {
  const previous = Array.isArray(entries) ? entries : []
  const ranges = hunkRanges(hunks)
  const ledger = new Map()
  // 本轮因「hunk 覆盖了它所在的行」而暂判 fixed 的 id（G50）。第二步要靠它区分两件事：
  // 这是本轮刚判死的（开发动了这一行、评审又说没改好，其实还活着），
  // 还是历史轮次就已经判死的（那才是新开的一案）。
  const fixedThisRound = new Set()
  for (const entry of previous) {
    if (!entry || typeof entry.id !== "string") continue
    if (entry.state !== "open" && entry.state !== "persisting") {
      ledger.set(entry.id, { ...entry })
      continue
    }
    const hit = entry.lastSeenRound !== round && touchedByHunk(ranges, entry.file, entry.line)
    if (hit) fixedThisRound.add(entry.id)
    ledger.set(entry.id, hit
      ? { ...entry, state: "fixed", fixedRound: round, lastSeenRound: entry.lastSeenRound }
      : { ...entry })
  }
  const added = []
  const persisting = []
  const waived = []
  for (const finding of Array.isArray(submitted) ? submitted : []) {
    const id = findingId(finding)
    const existing = ledger.get(id)
    if (existing?.state === "waived") {
      waived.push(id)
      continue
    }
    // 上轮判过 fixed 的，这一轮又被报出来：当成新开的一案，重新数轮次；
    // 否则一次误判可以把 rounds 永久钉在很高的位置。
    // 但「本轮刚因 hunk 判 fixed」不算这一类：开发动了这一行、评审说还是不对，
    // 这正是要看「同一处已经反复了几轮」的时刻，当成新案会让轮数永远从 1 重新数（N07）。
    const revived = existing?.state === "fixed" && fixedThisRound.has(id)
    if (existing && (revived || (existing.state !== "refuted" && existing.state !== "fixed"))) {
      const next = {
        ...existing,
        line: Number.isSafeInteger(Number(finding.line)) ? Number(finding.line) : existing.line,
        severity: finding.severity ?? existing.severity,
        angle: finding.angle ?? existing.angle ?? null,
        blocking: finding.blocking === true,
        ...findingLocation(finding),
        lastSeenRound: round,
        rounds: (existing.rounds ?? 1) + Number(existing.lastSeenRound !== round),
        state: existing.lastSeenRound === round ? existing.state : "persisting",
      }
      // 已经活过来了，就不能留着「第几轮判死」的标记：下一轮读账本的人会被它误导。
      if (revived) delete next.fixedRound
      ledger.set(id, next)
      if (existing.lastSeenRound !== round) persisting.push(id)
      continue
    }
    ledger.set(id, {
      id,
      file: normalizeFile(finding?.file),
      line: Number.isSafeInteger(Number(finding?.line)) ? Number(finding.line) : 0,
      summary: String(finding?.summary ?? "").slice(0, 400),
      severity: finding?.severity ?? "MINOR",
      kind: finding?.kind ?? "defect",
      angle: finding?.angle ?? null,
      blocking: finding?.blocking === true,
      ...findingLocation(finding),
      firstSeenRound: round,
      lastSeenRound: round,
      rounds: 1,
      // 这里刻意不记「第几轮方案」：换方案后同一处问题往往仍会被重新报出来，
      // 按方案代号隔离会让它在新一轮里变成另一条，连退判据永远从 1 开始、再也到不了上限。
      // 需要分清新旧方案时看 firstSeenRound / lastSeenRound 就够了。
      state: "open",
    })
    added.push(id)
  }
  return { entries: [...ledger.values()], added, persisting, waived }
}

function findingLocation(finding) {
  const location = {}
  for (const key of ['resolvedFile', 'ac', 'acMatched', 'fileInScope', 'unverified']) {
    if (finding?.[key] !== undefined) location[key] = finding[key]
  }
  return location
}

/** 账本的计数摘要：卡片、事件和改道判定都读它，避免各处自己数。 */
export function ledgerSummary(entries) {
  const counts = { open: 0, persisting: 0, fixed: 0, waived: 0, refuted: 0 }
  let worstStreak = 0
  let total = 0
  for (const entry of Array.isArray(entries) ? entries : []) {
    total += 1
    if (counts[entry?.state] !== undefined) counts[entry.state] += 1
    if (entry?.state === "persisting" && Number.isSafeInteger(entry.rounds)) {
      worstStreak = Math.max(worstStreak, entry.rounds)
    }
  }
  return { total, counts, worstStreak }
}

/** 本轮应当上报给用户的发现：本轮新开的，加上本轮仍在持续的老问题。 */
export function visibleEntries(entries, round) {
  return (Array.isArray(entries) ? entries : []).filter((entry) => (entry?.state === "open"
    ? entry.firstSeenRound === round
    : entry?.state === "persisting" && entry.lastSeenRound === round))
}

/** 用户一次性接受一批建议：被 waiver 的 id 此后不再上报。 */
export function waiveFindings(entries, ids, { at, note } = {}) {
  const drop = new Set(Array.isArray(ids) ? ids : [])
  return (Array.isArray(entries) ? entries : []).map((entry) => (drop.has(entry?.id)
    ? { ...entry, state: "waived", waivedAt: at ?? null, waiveNote: note ?? null }
    : entry))
}

/**
 * 卡住的统一判据：同一批 key 连续出现 limit 轮，就该换方案，而不是继续在同一处改代码。
 *
 * 测试侧与评审侧此前各写一套：重置规则不同、改道后计数行为不同、可见性也不同，
 * 于是修了一侧另一侧照旧（G29）。这里只留一条规则，两边都调它：
 * - key 集合与上一轮相同 → 连退轮数 +1；
 * - key 集合变了（修好一条、换了一批、改了验收办法）→ 从第 1 轮重新数；
 * - 达到上限 → 触发改道：连退轮数回到 1，改道次数 +1，这一批记进 history。
 *
 * 改道后必须回到 1，否则「换方案」等于零次机会：用户改完 scope 回来，
 * 第一次退回就是 streak = 4，立刻又被扔回去。
 */
export const STALL_LIMIT = 3

export function observeStall({ keys, previous, limit = STALL_LIMIT, at = null } = {}) {
  const next = (Array.isArray(keys) ? keys : []).map((key) => String(key))
  const before = Array.isArray(previous?.keys) ? previous.keys : []
  const redirects = Number.isSafeInteger(previous?.redirects) && previous.redirects >= 0 ? previous.redirects : 0
  const history = Array.isArray(previous?.history) ? previous.history : []
  // 顺序不参与判定：调用方负责把 key 排序后再传进来。
  const sameBatch = next.length > 0 && before.length === next.length && before.every((key, index) => key === next[index])
  const counted = sameBatch && Number.isSafeInteger(previous?.streak) && previous.streak >= 1 ? previous.streak + 1 : 1
  if (counted < limit) {
    return { keys: next, streak: counted, reached: counted, redirects, history, redirect: false }
  }
  return {
    keys: next,
    // 触发改道这一轮仍然如实报「连退了几轮」：事件、文案和界面要念的是这个数。
    // 归零由回退那一侧做（rollbackTo 落到 S1 时置 1），纯函数不替调用方决定现场长什么样。
    streak: counted,
    reached: counted,
    redirects: redirects + 1,
    history: [...history, { keys: next, streak: counted, at }].slice(-5),
    redirect: true,
  }
}
