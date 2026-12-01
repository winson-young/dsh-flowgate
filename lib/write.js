import { SNAPSHOT_LIMIT, dataRoot, formatBytes, recordEvent } from './store.js'
import { saveFlow } from './sqlite-store.js'
import { FLOW_SNAPSHOT_VERSION } from './snapshot.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '66bb3602590588dca3e52e8017f6583fd36788ea7cc69e1ee971b664d71000ee'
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
    saveFlow(dataRoot(next.cwd), flow, next, records)
  } catch (error) {
    return { ok: false, message: String(error?.message ?? '写盘失败').slice(0, 200) }
  }

  for (const [stage, current] of Object.entries(flow.stages ?? {})) {
    if (JSON.stringify(current) === JSON.stringify(next.stages?.[stage])) next.stages[stage] = current
  }
  delete next.storageRevision
  Object.assign(flow, next)
  return { ok: true, value }
}

export function persist(flow) {
  return applyChange(flow)
}

/** 普通更新也走同一个事务。需要在失败時停止发布的入口直接调用 commitFlowChange。 */
export function applyChange(flow, change = null) {
  const saved = commitFlowChange(flow, (_, record) => {
    if (change?.event) record(change)
  })
  if (!saved.ok) {
    flow.persistProblem = saved.problem ?? null
    flow.persistError = { at: nowIso(), message: saved.message }
  }
  return flow
}
