/**
 * 落盘层：数据目录布局、原子写、草稿清扫、事件流水追加、快照读写。
 *
 * 这些函数原来都在 lib/index.js 的「持久化」分区里，混在状态机与工具实现之间。
 * 它们共同的形状是「只认文件与字节」——不认识阶段、门禁、评审、子代理，
 * 也不反过来驱动流程：写失败只登记进快照，绝不回滚内存状态。
 *
 * 分层的意义在于依赖方向：host 层（index.js）决定「什么时候写」，本模块只决定
 * 「怎么写才不会写出自己读不回来的文件」。写侧与读侧共用同一组上限（SNAPSHOT_LIMIT），
 * 所以它们必须待在同一个模块里，不能各自散落。
 */
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, writeFileSync, renameSync, readdirSync, unlinkSync, statSync } from 'node:fs'
import { basename, join, dirname } from 'node:path'
import { isUtf8 } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { EVENT, assertEventName, readEventLog, summarizeEventLines } from './events.js'
import { DATA_DIR } from './scope.js'
import { appendStoredAudit, appendWardHistory, cleanupStoredRows, deleteCleanupStoredRow, readStoredAudit, withCleanupDatabase } from './sqlite-store.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '647f1d4a7840a1f37712505ddf176f60171019dd903d2a9fe1de2b080324e4db'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/** 时间戳：与 lib/index.js 里那一行同源同义，收口到单独模块前先各自保留一行。 */
const nowIso = () => new Date().toISOString()


/** 目录判定：读盘失败一律当作「不是目录」，调用方只关心能不能走这条路。 */
export function isDirectory(path) {
  try { return statSync(path).isDirectory() } catch { return false }
}

export function dataRoot(cwd) {
  return join(cwd, DATA_DIR)
}

export function flowFile(cwd, flowId) {
  return join(dataRoot(cwd), 'flows', flowId + '.json')
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true })
}

/** 草稿箱目录名：临时文件先落在这里，再 rename 到目标位置。 */
export const TMP_DIR = 'tmp'
/** 草稿箱里超过这么久没动过的文件就是崩溃残留：正常写入在毫秒内就 rename 掉了。 */
const TMP_DRAFT_TTL_MS = 60 * 60 * 1000

/** 目标文件旁边的草稿箱：与目标同盘，rename 仍然是原子的。 */
export function tmpDirOf(file) {
  return join(dirname(file), TMP_DIR)
}

/**
 * 原子写：先写临时文件再 rename，避免半截 JSON。
 *
 * 临时文件落在目标目录的 tmp/ 草稿箱里，而不是直接躺在目标目录：进程崩在 rename 之前时，
 * 草稿会留在那里，混在快照堆里就再也分不清哪份是快照、哪份是崩溃残留。
 * try/finally 保证「写失败」这条路径自己收掉草稿，只有被强杀才会留下文件，交给启动清扫。
 */
export function writeJsonAtomic(file, value) {
  const dir = dirname(file)
  ensureDir(dir)
  const draftDir = tmpDirOf(file)
  ensureDir(draftDir)
  // 临时名带上随机后缀：同一个进程里两个流程快照并发写同一文件时，只用 pid 会互相覆盖。
  const draft = join(draftDir, basename(file) + '.' + process.pid + '-' + randomUUID().slice(0, 8) + '.draft')
  try {
    writeFileSync(draft, JSON.stringify(value, null, 2), 'utf8')
    renameSync(draft, file)
  } finally {
    // rename 成功后草稿已经不在；写失败时这里把它收掉，别把半截文件留给下一个读的人。
    try { unlinkSync(draft) } catch {}
  }
}

/**
 * 清理草稿箱：只删「足够老」的草稿，正在写的不会被误删。
 *
 * 返回删掉了哪些文件名。静默删除等于把「曾经崩过」这件事一起抹掉，所以调用方要把它念出来。
 */
export function sweepDrafts(dir) {
  let names
  try {
    names = readdirSync(dir)
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return []
    throw error
  }
  const removed = []
  const now = Date.now()
  for (const name of names) {
    const file = join(dir, name)
    try {
      if (now - statSync(file).mtimeMs < TMP_DRAFT_TTL_MS) continue
      unlinkSync(file)
      removed.push(name)
    } catch {
      // 删不掉（被占用、权限不足）就留着下次再试：清理失败不能挡住流程加载。
    }
  }
  return removed
}

/** 单个流程快照的体积上限：超过就不参与冷恢复，避免一个坏文件拖垮整个工作区。 */
export const SNAPSHOT_LIMIT = 8 * 1024 * 1024
/** 快照里保留的事件条数上限；完整流水在 flows.jsonl，这里只是副本。 */
export const EVENT_LIMIT = 500

/** 人类可读的字节数：界面与报错文案都靠它说清「到底多大」。 */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '未知大小'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KiB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MiB'
}

/** 读盘失败的文案：带上文件名与 errno，调用方不必各自再拼一次。 */
function describeReadError(file, error) {
  const code = error?.code ?? '未知错误'
  const detail = error?.message ? String(error.message).slice(0, 120) : String(error)
  return basename(file) + ' 读取失败（' + code + '：' + detail + '）'
}

/**
 * 读回一个 JSON 文件：返回 { ok, value, error }，任何情况都不抛。
 *
 * 与 writeJsonAtomic 对称。写侧保证「不写出自己读不回来的文件」，读侧就必须能把
 * 「读不回来」讲清楚，而不是让每个调用方各自 try/catch——调用方之一是工具守卫，
 * 那里抛异常就等于放行，而漏写一个 catch 的代价是「授权看起来还在，其实已经没了」。
 *
 * 先看大小再读：上限与快照同源（SNAPSHOT_LIMIT）。守卫路径上的卡死比拒绝更糟——
 * 拒绝至少还有一份回执，卡死只有一次没有结尾的等待。被写成几百 MB 的凭据、
 * 指向 /dev/zero 的符号链接，都真的会让一次 readFileSync 永远回不来。
 *
 * error.code 的取值与含义：
 *   ENOENT / ENOTDIR  文件不存在，调用方通常映射成「没有凭据」
 *   TOO_LARGE         超过上限，本次不读
 *   PARSE             内容不是合法 JSON
 *   其余（EACCES、EISDIR、ELOOP…）原样透出 errno：那是环境问题，不是数据问题
 */
export function readJsonFile(file, limit = SNAPSHOT_LIMIT) {
  let size
  try {
    size = statSync(file).size
  } catch (error) {
    return { ok: false, error: { code: error?.code ?? 'ESTAT', message: describeReadError(file, error) } }
  }
  if (Number.isFinite(size) && size > limit) {
    return {
      ok: false,
      error: {
        code: 'TOO_LARGE',
        message: basename(file) + ' 有 ' + formatBytes(size) + '，超过读取上限 ' + formatBytes(limit) + '，本次未读取',
      },
    }
  }
  let raw
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    return { ok: false, error: { code: error?.code ?? 'EREAD', message: describeReadError(file, error) } }
  }
  try {
    return { ok: true, value: JSON.parse(raw), error: null }
  } catch (error) {
    return {
      ok: false,
      error: {
        code: 'PARSE',
        message: basename(file) + ' 不是合法 JSON（' + (error?.message ? String(error.message).slice(0, 120) : '解析失败') + '）',
      },
    }
  }
}

/**
 * 审计流水写失败：计数记进快照，界面与 flowgate_status 念出来。
 *
 * 以前这里是空的 catch——流水断了行，状态看起来却完全正常，事后无法从流水复现发生了什么。
 * 不能靠 appendEvent 自己重试（那会递归写同一条失败路径），所以这里只写内存：
 * 首次失败补一条 audit.degraded，让读快照的人至少知道「这一段流水不可信」。
 */
export function noteAuditFailure(flow, error) {
  const message = error?.message ? String(error.message).slice(0, 200) : '写盘失败'
  const at = nowIso()
  const prev = flow.auditFailures && typeof flow.auditFailures === 'object' ? flow.auditFailures : null
  const count = (Number.isSafeInteger(prev?.count) && prev.count > 0 ? prev.count : 0) + 1
  flow.auditFailures = { count, lastAt: at, message }
  if (count === 1) {
    const record = {
      at,
      flowId: flow.id,
      sessionId: flow.sessionId,
      stage: flow.stage,
      type: EVENT.audit_degraded,
      detail: { count, message },
    }
    flow.events.push(record)
    if (flow.events.length > EVENT_LIMIT) flow.events.splice(0, flow.events.length - EVENT_LIMIT)
  }
}

export function recordEvent(flow, type, detail) {
  // 事件名必须先登记（lib/events.js）：写侧消失、读侧还留着的事件名（G30 的 shell.granted）
  // 就是没有这层守卫才攒下来的。写错名字当场抛错，别让它变成一条查不到出处的流水。
  assertEventName(type)
  const record = {
    at: nowIso(),
    flowId: flow.id,
    sessionId: flow.sessionId,
    stage: flow.stage,
    type,
    detail: detail ?? null,
  }
  flow.events.push(record)
  // 事件是审计流水，不是状态机：只留最近的一段，避免快照随流程寿命无限增长。
  // 完整的流水另有 flows.jsonl 追加记录，不会因为这里的截断而丢失。
  if (flow.events.length > EVENT_LIMIT) flow.events.splice(0, flow.events.length - EVENT_LIMIT)
  return record
}

export function appendEventRecord(cwd, flow, record) {
  try {
    appendStoredAudit(dataRoot(cwd), record)
  } catch (error) {
    // 日志失败不影响流程本身，但不能装作没发生：计数记进快照，界面与 flowgate_status 念出来。
    noteAuditFailure(flow, error)
  }
}

export function appendEvent(cwd, flow, type, detail) {
  const record = recordEvent(flow, type, detail)
  appendEventRecord(cwd, flow, record)
  return record
}

/**
 * 工作区级事件：没有流程可挂的事也要留痕。
 *
 * 有些事发生在「还没有流程」的那一刻——最典型的是启动被拒（同一片目录上已经有一条在跑）。
 * 那时候既没有本会话的流程对象可以 `push` 进 `flow.events`，也不该借别人的 flow 写一笔
 * （那是把别人的流水弄脏）。这类记录只落审计表，`flow_id` 记空串，`sessionId` 记发起方，
 * `detail` 自带 `cwd`。
 *
 * 名字照样过 `assertEventName`：绕过登记表的守卫是 G30 的成因，不因为「没流程」就开这个口子。
 */
export function appendWorkspaceEvent(cwd, { sessionId, type, detail }) {
  assertEventName(type)
  const record = {
    at: nowIso(),
    flowId: '',
    sessionId: sessionId ?? '',
    stage: null,
    type,
    detail: detail ?? null,
  }
  try {
    // 写盘失败不抛出：拒绝启动的理由已经在返回值里给了调用方，
    // 少一条审计不该把「为什么不能启动」变成「启动时报错了」。
    appendStoredAudit(dataRoot(cwd), record)
  } catch {
    return null
  }
  return record
}

/**
 * 凭据归档写失败：与审计流水失败分开记一笔，原因同 noteAuditFailure——
 * 两种失败丢的是不同的证据，混在一个计数里，事后谁也说不清断的是哪一段。
 *
 * 只写内存，不重试：失败的原因是权限、磁盘或库文件被换，重试只会重演一遍。
 */
export function noteWardFailure(flow, error, action) {
  const message = error?.message ? String(error.message).slice(0, 200) : '写盘失败'
  const at = nowIso()
  const prev = flow.wardFailures && typeof flow.wardFailures === 'object' ? flow.wardFailures : null
  const count = (Number.isSafeInteger(prev?.count) && prev.count > 0 ? prev.count : 0) + 1
  flow.wardFailures = { count, lastAt: at, message, action }
  if (count === 1) {
    flow.events.push({ at, flowId: flow.id, sessionId: flow.sessionId, stage: flow.stage, type: EVENT.ward_degraded, detail: { count, message, action } })
    if (flow.events.length > EVENT_LIMIT) flow.events.splice(0, flow.events.length - EVENT_LIMIT)
  }
}

/**
 * 把一份「即将被取代」的凭据记进历史表。
 *
 * 尽力而为：失败只记账、绝不抛出，因为调用它的人正在办一件与归档无关的事（重新批准范围）。
 * 代价必须被看见，不能被吞掉——失败会累加进 wardFailures，由 flowgate_status 念出来，
 * 否则用户会以为历史是完整的，而中间其实断了一段。
 */
export function archiveWardDoc(flow, doc, { kind, digest }) {
  if (!doc || typeof doc !== 'object') return false
  try {
    appendWardHistory(dataRoot(flow.cwd), {
      cwd: flow.cwd,
      flowId: flow.id,
      digest: digest ?? null,
      kind,
      frozenAt: typeof doc.frozen_at === 'string' ? doc.frozen_at : null,
      releasedAt: typeof doc.released_at === 'string' ? doc.released_at : null,
      releaseReason: typeof doc.release_reason === 'string' ? doc.release_reason : null,
      at: nowIso(),
      doc: JSON.stringify(doc),
    })
    return true
  } catch (error) {
    noteWardFailure(flow, error, kind)
    return false
  }
}

/**
 * 读审计流水：读取侧唯一入口。每条记录补上登记状态——
 * retired 的历史事件（shell.granted / write.declared / scope.reopened）标成「已下线（旧版本）」，
 * 不再与现役事件混在一起；表里没有的名字单独列进 unknown，不静默当成正常事件。
 */
export function readEvents(cwd) {
  const legacy = readEventLog(join(dataRoot(cwd), 'flows.jsonl'))
  const current = summarizeEventLines(readStoredAudit(dataRoot(cwd)).map((event) => JSON.stringify(event)))
  return {
    events: legacy.events.concat(current.events),
    retired: legacy.retired + current.retired,
    unknown: [...new Set([...legacy.unknown, ...current.unknown])],
    malformed: legacy.malformed + current.malformed,
  }
}

export function fileSignature(file) {
  try {
    const stat = statSync(file, { bigint: true })
    return [stat.mtimeNs, stat.ctimeNs, stat.size, stat.ino].join(':')
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null
    throw error
  }
}

/**
 * 冷恢复读快照。
 *
 * 跳过一个快照的后果是「流程凭空消失」，而数据其实还在盘上——所以每一次跳过
 * 都必须登记进 problems（超大 / 坏 JSON），由界面与 flowgate_status 说出来。
 * 读错误（权限等）仍然向上抛：那是环境问题，修好权限重试即可，不该被当成坏数据。
 */
export function loadFlowsFromDisk(cwd, problems = null, skip = null) {
  const dir = join(dataRoot(cwd), 'flows')
  let names
  try {
    names = readdirSync(dir)
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return []
    throw error
  }
  const out = []
  for (const name of names) {
    if (!name.endsWith('.json') || skip?.has(name.slice(0, -5))) continue
    const file = join(dir, name)
    let raw
    let size = null
    try {
      size = statSync(file).size
      if (size > SNAPSHOT_LIMIT) {
        problems?.push({
          file: name, bytes: size, limit: SNAPSHOT_LIMIT, reason: 'oversize',
          message: name + ' 有 ' + formatBytes(size) + '，超过快照上限 ' + formatBytes(SNAPSHOT_LIMIT) + '，本次未载入',
        })
        continue
      }
      raw = readFileSync(file, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') continue
      throw error
    }
    try {
      out.push(JSON.parse(raw))
    } catch (error) {
      problems?.push({
        file: name, bytes: size, limit: SNAPSHOT_LIMIT, reason: 'bad-json',
        message: name + ' 不是合法 JSON，本次未载入（'
          + (error?.message ? String(error.message).slice(0, 120) : '解析失败') + '）',
      })
    }
  }
  return out
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const cleanupFileSignature = (stat) => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')

function cleanupLstat(path) {
  try { return lstatSync(path, { bigint: true }) }
  catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function cleanupDirectory(path) {
  const stat = cleanupLstat(path)
  if (!stat) return null
  if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(path) !== path) {
    throw new Error('清理路径须是插件数据目录内的真实目录。')
  }
  return [stat.dev, stat.ino].join(':')
}

function cleanupPaths(cwd) {
  const root = dataRoot(realpathSync(cwd))
  const dir = join(root, 'flows')
  return { root, dir, rootIdentity: cleanupDirectory(root), dirIdentity: cleanupDirectory(dir) }
}

function checkCleanupPaths(paths) {
  if (cleanupDirectory(paths.root) !== paths.rootIdentity || cleanupDirectory(paths.dir) !== paths.dirIdentity) {
    throw new Error('确认清理后插件数据目录发生变化。')
  }
}

function parseCleanupObject(text) {
  try {
    const flow = JSON.parse(text)
    return flow && typeof flow === 'object' && !Array.isArray(flow) ? flow : null
  } catch {
    return null
  }
}

function validCleanupFlow(flow, id) {
  return typeof id === 'string' && !!id && flow?.id === id
    && typeof flow.sessionId === 'string' && typeof flow.cwd === 'string'
}

function isCleanupTerminal(flow) {
  return flow.finished === true || flow.cancelled === true
}

function readCleanupLegacy(file, before = cleanupLstat(file)) {
  if (!before?.isFile() || before.size > BigInt(SNAPSHOT_LIMIT)) return null
  const signature = cleanupFileSignature(before)
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    if (cleanupFileSignature(fstatSync(fd, { bigint: true })) !== signature) return null
    const bytes = Number(before.size)
    const data = Buffer.alloc(bytes + 1)
    let read = 0
    while (read < data.length) {
      const count = readSync(fd, data, read, data.length - read, null)
      if (!count) break
      read += count
    }
    const after = cleanupLstat(file)
    if (read !== bytes || !after?.isFile() || cleanupFileSignature(after) !== signature
      || cleanupFileSignature(fstatSync(fd, { bigint: true })) !== signature) return null
    // Decode as cold recovery does to identify aliases, but never delete invalid UTF-8.
    const payload = data.subarray(0, bytes)
    const flow = parseCleanupObject(payload.toString('utf8'))
    const safeFile = before.nlink === 1n && isUtf8(payload)
    return flow ? { flow, bytes, signature: signature + ':' + sha256(payload), safeFile } : null
  } finally {
    closeSync(fd)
  }
}

function scanCleanupSnapshots(paths, db, databaseIdentity) {
  checkCleanupPaths(paths)
  const rows = new Map()
  for (const { id, revision, bytes, body } of cleanupStoredRows(db, SNAPSHOT_LIMIT)) {
    const flow = body && isUtf8(body) ? parseCleanupObject(Buffer.from(body).toString('utf8')) : null
    const safe = validCleanupFlow(flow, id) && Number.isSafeInteger(revision)
      && revision > 0 && body.byteLength === bytes
    rows.set(id, safe ? { flow, bytes, revision, digest: sha256(body) } : null)
  }
  const legacy = new Map()
  const blocked = new Set()
  let hasUnresolvedAlias = false
  if (paths.dirIdentity) {
    for (const name of readdirSync(paths.dir).sort()) {
      if (!name.endsWith('.json')) continue
      const id = name.slice(0, -5)
      const file = join(paths.dir, name)
      const stat = cleanupLstat(file)
      // Cold recovery follows symlinks. Their target ID is unknown without
      // reading through them, so a linked alias can hide any confirmed ID.
      if (stat?.isSymbolicLink()) hasUnresolvedAlias = true
      const snapshot = readCleanupLegacy(file, stat)
      if (!snapshot?.safeFile || !validCleanupFlow(snapshot.flow, id)) {
        blocked.add(id)
        // Cold recovery accepts a legacy JSON body under a different filename.
        // Skip both IDs so deleting a canonical row cannot expose this alias.
        if (typeof snapshot?.flow.id === 'string') blocked.add(snapshot.flow.id)
      } else {
        legacy.set(id, snapshot)
      }
    }
  }
  checkCleanupPaths(paths)
  const entries = []
  let skipped = 0
  const ids = new Set([...rows.keys(), ...legacy.keys(), ...blocked])
  for (const id of [...ids].sort()) {
    const row = rows.get(id)
    const shadow = legacy.get(id)
    if (blocked.has(id) || (rows.has(id) && !row)) {
      skipped += 1
      continue
    }
    const flow = (row ?? shadow).flow
    if (!isCleanupTerminal(flow)) continue
    if (hasUnresolvedAlias) {
      skipped += 1
      continue
    }
    entries.push({
      flow,
      bytes: (row?.bytes ?? 0) + (shadow?.bytes ?? 0),
      identity: {
        root: paths.rootIdentity,
        dir: paths.dirIdentity,
        sqlite: row ? { database: databaseIdentity, revision: row.revision, digest: row.digest } : null,
        legacy: shadow?.signature ?? null,
        ...(shadow ? { legacySchemaVersion: shadow.flow.schemaVersion } : {}),
      },
    })
  }
  return { entries, skipped, legacyIds: new Set([...legacy.keys(), ...blocked]), hasUnresolvedAlias }
}

/** Enumerate terminal disk snapshots with their compare-and-delete identities. */
export function listCleanupSnapshots(cwd) {
  const paths = cleanupPaths(cwd)
  return withCleanupDatabase(paths.root, false, (db, checkDatabase, databaseIdentity) => {
    const { entries, skipped } = scanCleanupSnapshots(paths, db, databaseIdentity)
    checkDatabase()
    return { entries, skipped }
  })
}

/** Delete exactly the confirmed set, after verifying it against both backends. */
export function deleteCleanupSnapshots(cwd, entries) {
  if (!entries.length) return 0
  const paths = cleanupPaths(cwd)
  let deletedLegacyFiles = 0
  let deletedLegacyOnlyFlows = 0
  try {
    return withCleanupDatabase(paths.root, true, (db, checkDatabase, databaseIdentity) => {
      const scan = scanCleanupSnapshots(paths, db, databaseIdentity)
      const current = new Map(scan.entries.map((entry) => [entry.flow.id, entry]))
      const selected = new Map()
      for (const entry of entries) {
        const id = entry?.flow?.id
        const fresh = current.get(id)
        if (selected.has(id) || !fresh || entry.bytes !== fresh.bytes
          || JSON.stringify(entry.identity) !== JSON.stringify(fresh.identity)) {
          throw new Error('流程快照在确认清理后发生变化。')
        }
        selected.set(id, fresh.identity)
      }
      for (const [id, identity] of selected) {
        if (!identity.legacy) continue
        checkCleanupPaths(paths)
        checkDatabase()
        const file = flowFile(dirname(paths.root), id)
        const fresh = readCleanupLegacy(file)
        if (!fresh?.safeFile || fresh.signature !== identity.legacy) {
          throw new Error('旧流程快照在确认清理后发生变化。')
        }
        unlinkSync(file)
        deletedLegacyFiles += 1
        if (!identity.sqlite) deletedLegacyOnlyFlows += 1
      }
      // SQLite stays authoritative if a legacy unlink fails. Before dropping any
      // row, also reject a legacy snapshot that reappeared during the unlink pass.
      const after = scanCleanupSnapshots(paths, db, databaseIdentity)
      checkDatabase()
      for (const [id, identity] of selected) {
        if (after.hasUnresolvedAlias || after.legacyIds.has(id)
          || (identity.sqlite && cleanupLstat(flowFile(dirname(paths.root), id)))) {
          throw new Error('旧流程快照在清理期间重新出现。')
        }
        if (identity.sqlite) deleteCleanupStoredRow(db, id, identity.sqlite.revision)
      }
      checkCleanupPaths(paths)
      return selected.size
    })
  } catch (error) {
    // Filesystem unlinks cannot be rolled back with SQLite.
    if (deletedLegacyFiles) {
      error.deletedLegacyFiles = deletedLegacyFiles
      error.deletedLegacyOnlyFlows = deletedLegacyOnlyFlows
    }
    throw error
  }
}
