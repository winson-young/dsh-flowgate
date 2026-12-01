/**
 * 快照版本：盘上的 flows/*.json 属于第几代。
 *
 * 为什么需要它：版本号出现之前，读侧只能靠「猜」来兼容旧快照——每个字段在
 * lib/flow.js 的 repairFlow 里各写一段 if，判断「这是旧格式没有，还是写坏了」。
 * 那种写法有两个后果：
 *   1. 新字段永远说不清自己是「旧快照没有」还是「被写坏了」，只能一律兜底，
 *      于是真正的坏值也被当成正常旧值悄悄抹平；
 *   2. 一旦某次真的改变了字段语义，读侧没有任何地方能表达「这条快照是上一代的」，
 *      只能在每个用到该字段的地方各写一次兼容分支。
 *
 * 版本号只做一件事：让读侧在解析之后、修复之前，明确知道自己在读第几代，
 * 并按一张表逐级升到当前代。
 *
 * 与 repairFlow 的分工（这条边界必须守住）：
 *   - 这里回答「这份数据是第几代的，跨代怎么换算」——只做加法与改名字，
 *     绝不判断「值是否可信」，也绝不丢弃字段；
 *   - repairFlow 回答「这份数据里哪些值是坏的」——形状校验、越界回退、脏值清洗。
 * 把两者混在一起，迁移步骤就会变成「顺手修一下」的垃圾桶，下一代又只能靠猜。
 *
 * 新增一代的做法（三步，缺一不可）：
 *   1. 把 FLOW_SNAPSHOT_VERSION 加一；
 *   2. 在 STEPS 末尾补一个 (raw) => next，只描述「数据怎么变」；
 *   3. 确认 write 侧不需要额外处理——lib/write.js 的 persist 每次都会把
 *      当前代数写进快照，所以盘上不会出现「新代码写出旧版本」的文件。
 */
import { SNAPSHOT_LIMIT, dataRoot, loadFlowsFromDisk } from './store.js'
import { readStoredFlows } from './sqlite-store.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = 'ae55eba6f4d8c824559d682a8dbe5cc0be4b315382a7a1c1af0a89f7c82f5cef'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/** 当前写出的快照代数。改动任何字段语义都必须同时加一并补一步迁移。 */
export const FLOW_SNAPSHOT_VERSION = 1

/**
 * 版本链：STEPS[n] 把第 n 代升到第 n+1 代。
 *
 * 每一步都必须是纯函数：读入上一代的对象，返回新对象，不改入参、不碰磁盘、
 * 不依赖当前时间或环境——否则同一条快照在不同机器上会迁移出不同结果。
 */
const STEPS = [
  /**
   * v0 → v1：历史快照（没有版本号）补上版本号。
   *
   * 这一步刻意只打标、不改任何字段：v0 的全部语义已经被 repairFlow 完整兜住，
   * 在这里重做一遍清洗只会制造第二套兼容规则。这一代存在的意义是给后面的迁移
   * 一个起点——从此「没有版本号」不再是一种需要长期支持的形态。
   */
  function v0ToV1(raw) {
    return { ...raw, schemaVersion: 1 }
  },
]

/**
 * 读一条快照的代数。
 *
 * 缺失、非整数、负数一律按 0 处理：那是版本号出现之前的形态，也可能是被外部
 * 工具改坏的值。两种情况都只能按最老的形态去迁移，猜高版本会更危险。
 */
export function snapshotVersionOf(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 0
  const value = raw.schemaVersion
  return Number.isSafeInteger(value) && value >= 0 ? value : 0
}

/**
 * 把一条原始快照升到当前代。
 *
 * 返回 { flow, from }；数据形状不可用时返回 null（与 repairFlow 对非对象的处理一致）。
 *
 * 版本高于当前时返回 { problem } 而不是照原样放行：那种快照是新版本插件写的，
 * 用当前代码读会丢掉不认识的字段，而冷恢复之后还会把残缺状态写回盘上——
 * 也就是「降级运行一次，数据就真没了」。宁可这次不载入并说明原因。
 */
export function migrateSnapshot(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const from = snapshotVersionOf(raw)
  if (from > FLOW_SNAPSHOT_VERSION) {
    const id = typeof raw.id === 'string' && raw.id ? raw.id : '(未知流程)'
    return {
      problem: {
        file: id, reason: 'future-version', from, limit: FLOW_SNAPSHOT_VERSION,
        message: id + ' 是第 ' + from + ' 代快照，当前插件只认到第 ' + FLOW_SNAPSHOT_VERSION
          + ' 代，本次未载入（请升级插件，或先备份该文件再手动处理）',
      },
    }
  }
  let flow = raw
  for (let version = from; version < FLOW_SNAPSHOT_VERSION; version += 1) {
    flow = STEPS[version](flow)
  }
  return { flow, from }
}

/**
 * 冷恢复读快照：读盘 + 迁移一步到位。
 *
 * 读盘失败（权限等）仍由 loadFlowsFromDisk 向上抛——那是环境问题，修好重试即可；
 * 这里只处理「读到了，但代数不对」这一种情况，并把它登记进 problems，
 * 让界面与 flowgate_status 说出来，而不是让流程凭空消失。
 */
export function readSnapshots(cwd, problems = null) {
  const out = []
  const updated = new Set()
  const stored = readStoredFlows(dataRoot(cwd), SNAPSHOT_LIMIT, problems, updated)
  const legacyProblems = []
  const legacy = loadFlowsFromDisk(cwd, legacyProblems, updated)
  problems?.push(...legacyProblems)
  for (const raw of [...stored, ...legacy.filter((flow) => !updated.has(flow?.id))]) {
    const result = migrateSnapshot(raw)
    if (!result) continue
    if (result.problem) {
      problems?.push(result.problem)
      continue
    }
    out.push(result.flow)
  }
  return out
}
