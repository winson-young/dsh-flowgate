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
import { mkdirSync, readFileSync, writeFileSync, appendFileSync, renameSync, readdirSync, unlinkSync, statSync } from 'node:fs'
import { basename, join, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { EVENT, assertEventName, readEventLog } from './events.js'
import { DATA_DIR } from './scope.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '26ef3f01a484dc9ae794393ab7881bbdf19dfea5dd28780ff3eef99b70c99ec2'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/** 时间戳：与 lib/index.js 里那一行同源同义，收口到单独模块前先各自保留一行。 */
const nowIso = () => new Date().toISOString()

/**
 * 落盘成功后的观察者：谁想知道「刚写了一份快照」，在这里登记，不要反过来让
 * 写入层去认识它们。
 *
 * 原来 lib/write.js 直接 import 面板缓存的 rememberPersistedFlow，于是「往盘上写」
 * 这一层反过来依赖了「给左侧栏列表做缓存」那一层。方向一反，将来任何一处想复用
 * persist 都必须先把面板层拖进来，分层就只剩下注释里的口号。
 *
 * 改成登记之后：写入层只调用 notePersisted，谁登记、登记了什么它都不知道。
 * 观察者抛错一律吞掉——缓存坏掉不能让一次落盘失败。
 */
const persistObservers = new Set()

export function onPersisted(observer) {
  persistObservers.add(observer)
  return () => persistObservers.delete(observer)
}

/**
 * 「刚写了一份快照」的通知。调用方必须先确认写盘真的成功了（G51）：
 * 观察者会拿磁盘签名去给内存摘要做缓存，而写失败时那个签名还是上一份快照的，
 * 通知出去就等于让缓存用旧签名认领一份没落盘的内容（N08）。
 */
export function notePersisted(flow, file) {
  for (const observer of persistObservers) {
    try {
      observer(flow, file)
    } catch {
      // 观察者只影响展示，不能影响落盘结果。
    }
  }
}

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
    ensureDir(dataRoot(cwd))
    appendFileSync(join(dataRoot(cwd), 'flows.jsonl'), JSON.stringify(record) + '\n', 'utf8')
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
 * 读审计流水：读取侧唯一入口。每条记录补上登记状态——
 * retired 的历史事件（shell.granted / write.declared / scope.reopened）标成「已下线（旧版本）」，
 * 不再与现役事件混在一起；表里没有的名字单独列进 unknown，不静默当成正常事件。
 */
export function readEvents(cwd) {
  return readEventLog(join(dataRoot(cwd), 'flows.jsonl'))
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
export function loadFlowsFromDisk(cwd, problems = null) {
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
    if (!name.endsWith('.json')) continue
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
