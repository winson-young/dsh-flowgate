/**
 * 写入层：一次状态变化的唯一出口。
 *
 * 这个模块回答一个问题——「状态改了，怎么让它既在内存里、又在盘上、还在流水里」。
 * 它不决定「什么时候改」（那是状态机的事），也不决定「怎么写字节」（那是 lib/store.js 的事），
 * 只负责让三件事同时成立：
 *   1. 事件先写流水（flows.jsonl），因为流水是审计的原始记录，快照丢了流水还在；
 *   2. 快照后落盘（flows/*.json），并保证绝不写出一个自己读不回来的文件；
 *   3. 落盘失败不回滚内存状态——状态机优先，但失败必须写进快照让界面看得见。
 *
 * 之所以要收口：原来 `appendEvent(...)` 与 `persist(flow)` 在 lib/index.js 里成对出现了几十次，
 * 每一处都是「记得两件事都要做」的隐形约定。漏掉 appendEvent 就是流水缺一条，
 * 漏掉 persist 就是重启后状态退回上一步，而两种漏法在代码里长得一模一样。
 * 现在调用方只描述「发生了什么变化」，写不写、写什么由这里决定。
 */
import { SNAPSHOT_LIMIT, appendEvent, flowFile, formatBytes, notePersisted, writeJsonAtomic } from './store.js'
import { FLOW_SNAPSHOT_VERSION } from './snapshot.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = 'bf83e98f31f8f6cd7f6f61183c90dc04dc69ebcb4ff21e4bdbba2b616023f649'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/** 时间戳：与状态机里那一行同源同义。 */
const nowIso = () => new Date().toISOString()

/**
 * 快照超限时先裁事件流水副本（完整流水在 flows.jsonl）保留最近这么多条。
 *
 * 快照里的 events 只是「界面上能看到的最近几条」，不是审计来源；
 * 裁它是唯一不损失信息的瘦身手段——账本、报告、验收记录都不能裁。
 */
const SNAPSHOT_EVENT_KEEP = 50

/**
 * 把当前内存状态写进快照。
 *
 * 三条硬约束写在这里，而不是散在调用点：
 *   - 写侧与读侧必须用同一把尺子（SNAPSHOT_LIMIT）：读侧超限会拒绝载入，
 *     所以写侧绝不产出一个自己读不回来的文件——那种文件只会让流程在重启后凭空消失；
 *   - 写盘失败不回滚内存状态：状态机优先，日志与快照是审计用途；
 *   - 但失败也不能装作没发生：冷恢复后状态会退回旧快照，界面必须能看见这条。
 */
export function persist(flow) {
  flow.updatedAt = nowIso()
  // 每次落盘都盖当前代数：盘上因此不会出现「新代码写出旧版本」的文件，
  // 读侧也就永远不需要在迁移表之外再猜一次版本。
  flow.schemaVersion = FLOW_SNAPSHOT_VERSION
  const file = flowFile(flow.cwd, flow.id)
  // 先清掉上一次的失败记录：成功写盘时快照里不该残留旧告警。
  flow.persistError = null
  flow.persistProblem = null
  flow.persistTrimmed = null
  let body = null
  try {
    body = JSON.stringify(flow, null, 2)
  } catch (error) {
    flow.persistError = { at: nowIso(), message: error?.message ? String(error.message).slice(0, 200) : '序列化失败' }
  }
  if (body !== null && Buffer.byteLength(body, 'utf8') > SNAPSHOT_LIMIT) {
    const before = Array.isArray(flow.events) ? flow.events.length : 0
    if (before > SNAPSHOT_EVENT_KEEP) {
      flow.events = flow.events.slice(-SNAPSHOT_EVENT_KEEP)
      const dropped = before - flow.events.length
      flow.persistTrimmed = {
        at: nowIso(), events: dropped, kept: flow.events.length,
        message: '快照超过 ' + formatBytes(SNAPSHOT_LIMIT) + '，已丢弃最早的 ' + dropped
          + ' 条事件副本；完整流水仍在 flows.jsonl，账本与报告不受影响。',
      }
      body = JSON.stringify(flow, null, 2)
    }
    if (Buffer.byteLength(body, 'utf8') > SNAPSHOT_LIMIT) {
      const bytes = Buffer.byteLength(body, 'utf8')
      // 裁无可裁：不写盘，但必须说出来。悄悄写出去等于让重启后的流程消失。
      flow.persistProblem = {
        at: nowIso(), kind: 'oversize', bytes, limit: SNAPSHOT_LIMIT,
        message: '状态体积 ' + formatBytes(bytes) + ' 超过快照上限 ' + formatBytes(SNAPSHOT_LIMIT)
          + '，本次没有写盘；当前进度只在内存里，重启会退回上一次成功保存的状态。',
      }
      body = null
    }
  }
  // 只有真的落到盘上才通知观察者。这一行不能挪出 try：
  // 观察者拿磁盘签名配内存摘要写进缓存，而写失败时那个签名还是上一份快照的——
  // 把没落盘的状态通知出去，缓存就用旧签名认领了新内容，此后签名不变、
  // 列表永远跳过读盘，显示一份从未落盘的状态（N08 / G51）。
  let persisted = false
  if (body !== null) {
    try {
      writeJsonAtomic(file, flow)
      persisted = true
    } catch (error) {
      flow.persistError = { at: nowIso(), message: error?.message ? String(error.message).slice(0, 200) : '写盘失败' }
    }
  }
  // 通知登记的观察者（左侧栏列表的读盘缓存），写入层不认识它们是谁。
  if (persisted) notePersisted(flow, file)
}

/**
 * 一次状态变化的统一出口：先记流水，再落快照。
 *
 * change 描述「发生了什么」，而不是「怎么存」：
 *   - `{ event: EVENT.xxx, detail: {...} }`：状态迁移，需要同时留审计流水；
 *   - 省略或 null：只有内存里的派生状态变了（进度、活动摘要），只落快照不写流水。
 *
 * 顺序是刻意的：流水先写。反过来的话，写盘失败会让「快照里有、流水里没有」，
 * 复盘时那一步就成了无来源的状态跳变；而「流水里有、快照里没有」至少还能解释成
 * 落盘失败，且快照里本来就带着 persistError 说明这件事。
 */
export function applyChange(flow, change = null) {
  if (change && change.event) appendEvent(flow.cwd, flow, change.event, change.detail ?? {})
  persist(flow)
  return flow
}
