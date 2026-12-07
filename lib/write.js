import { SNAPSHOT_LIMIT, formatBytes, recordEvent } from './store.js'
import { saveFlow } from './sqlite-store.js'
import { FLOW_SNAPSHOT_VERSION } from './snapshot.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = 'b39badfb5ca8f03a4d49bb1eba5b02aa3ec19cb66f5889cb4ba8b294c6ef2145'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

const nowIso = () => new Date().toISOString()
const SNAPSHOT_EVENT_KEEP = 50

function prepareSnapshot(flow) {
  flow.updatedAt = nowIso()
  flow.schemaVersion = FLOW_SNAPSHOT_VERSION
  flow.persistError = null
  flow.persistProblem = null
  flow.persistTrimmed = null
  const size = () => Buffer.byteLength(JSON.stringify(flow), 'utf8')
  let bytes = size()
  if (bytes > SNAPSHOT_LIMIT && flow.events.length > SNAPSHOT_EVENT_KEEP) {
    const dropped = flow.events.length - SNAPSHOT_EVENT_KEEP
    flow.events = flow.events.slice(-SNAPSHOT_EVENT_KEEP)
    flow.persistTrimmed = {
      at: nowIso(), events: dropped, kept: flow.events.length,
      message: '状态超过 ' + formatBytes(SNAPSHOT_LIMIT) + '，已裁剪 ' + dropped + ' 条近期事件副本。完整事件仍在审计库中。',
    }
    bytes = size()
  }
  if (bytes <= SNAPSHOT_LIMIT) return null
  return {
    at: nowIso(), kind: 'oversize', bytes, limit: SNAPSHOT_LIMIT,
    message: '状态体积 ' + formatBytes(bytes) + ' 超过存储上限 ' + formatBytes(SNAPSHOT_LIMIT) + '，本次未保存。',
  }
}

/**
 * 只有存储层自己定义的码才往外透传。
 * Node 的 sqlite 会给每个错误挂 err.code（如 ERR_SQLITE_ERROR），那是实现细节，
 * 混进来会让「code 是流程存储的语义标签」这条契约失效——调用方没法靠它分支。
 */
const STORAGE_CODES = new Set(['storage-busy', 'storage-conflict'])

/** 将候选状态（含回执）和这一操作的审计事件同时提交，提交后才发布。 */
export function commitFlowChange(flow, mutate) {
  const next = structuredClone(flow)
  const records = []
  const value = mutate(next, ({ event, detail }) => {
    records.push(recordEvent(next, event, detail))
  })
  try {
    const problem = prepareSnapshot(next)
    if (problem) return { ok: false, message: problem.message, problem }
    saveFlow(flow, next, records)
  } catch (error) {
    // 只有存储层自己说的两个码会透传：busy 是「等一下能过」，conflict 是「你手上这份
    // 已经落后了，得重新载入」。写坏数据与体积超限都是「这次就是不行」，调用方该看
    // message，不该靠码分支。
    return { ok: false, message: String(error?.message ?? '写盘失败').slice(0, 200), code: STORAGE_CODES.has(error?.code) ? error.code : null }
  }

  for (const [stage, current] of Object.entries(flow.stages ?? {})) {
    if (JSON.stringify(current) === JSON.stringify(next.stages?.[stage])) next.stages[stage] = current
  }
  Object.assign(flow, next)
  return { ok: true, value }
}

/**
 * 严格提交：写不进去就抛 storage-failed，什么都不发布。
 *
 * 与 commitFlowChange 的差别只在失败那一支：那边把结果交回调用方自己决定，
 * 这里直接抛错——调用方没得选，这正是这一版要的效果：进度没存上，流程必须停下来，
 * 不能带着一半状态继续跑，更不能让用户以为已经做完了。
 *
 * what 必填且不给默认值。错误文案要说得出「哪一步没存上」，
 * 给不出这句话，说明这个调用点自己也没想清这次写盘意味着什么。
 */
export function commitStrict(flow, mutate, what) {
  const label = typeof what === 'string' ? what.trim() : ''
  if (!label) {
    throw new Error('commitStrict 必须写明 what：说不清哪一步没存上，就没法告诉用户该怎么办。')
  }
  const saved = commitFlowChange(flow, mutate)
  if (saved.ok) return saved.value
  const error = new Error(label + '没有保存：' + (saved.problem?.message ?? saved.message))
  error.code = 'storage-failed'
  error.what = label
  error.storageMessage = saved.message
  error.storageCode = saved.code ?? null
  throw error
}

/**
 * 尽力而为的写盘：失败只记账（persistError / persistProblem），不抛错。
 *
 * 只留给「丢了也不影响流程推进」的观测与账——界面会重算、下一条事件会补上、
 * 或者本来就在 catch 里。第三参 why 必填且无默认值：允许丢这件事必须当场说出理由，
 * 否则下一个调用点会照着抄，「静默丢进度」就回来了。
 */
export function applyBestEffort(flow, mutate, why) {
  if (typeof why !== 'string' || !why.trim()) {
    throw new Error('applyBestEffort 必须写清为什么允许丢（第三参 why）。')
  }
  // 第二参可以是 mutate 回调，也可以是一条现成的事件：两种写法都常见，
  // 但都只走「允许丢」这一条路，不会有人误以为它比 commitStrict 更安全。
  const run = typeof mutate === 'function'
    ? mutate
    : (_, emit) => { if (mutate?.event) emit(mutate) }
  const saved = commitFlowChange(flow, run)
  if (!saved.ok) {
    flow.persistProblem = saved.problem ?? null
    flow.persistError = { at: nowIso(), message: saved.message, ...(saved.code ? { code: saved.code } : {}) }
  }
  return flow
}
