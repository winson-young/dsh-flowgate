/**
 * 快照版本：库里的流程快照属于第几代。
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
 *
 * 已经走过的两代：
 *   v0 → v1  历史快照补上版本号（只打标，字段清洗留给 repairFlow）；
 *   v2       R13/R16/R17/R19 往流程里加了三本账的字段（补录来源、缺陷定位、
 *            自动放行判据）。第 1 代快照里没有这些字段，读侧当时各写一段兜底
 *            替它猜——猜出来的是「用户批准」「系统按规则判的」这类从没发生过的
 *            核对。第 2 代把该补的字段名一次补齐，读侧从此直接读。
 */
import { SNAPSHOT_LIMIT } from './store.js'
import { readStoredFlow, readStoredFlows } from './sqlite-store.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '3b892869bc08fcae22456e58d845f2234130b3d7003f072f2731fd1bf08c2c68'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/** 当前写出的快照代数。改动任何字段语义都必须同时加一并补一步迁移。 */
export const FLOW_SNAPSHOT_VERSION = 2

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
  /**
   * v1 → v2：把「记了但记不全」的三本账补齐字段名。
   *
   * 为什么需要这一代：R13 给 scope 补录加了 by（谁批准的）、R16 给缺陷账加了
   * details（结构化定位）、R19 给自动放行加了 checks（判据）。第 1 代快照里没有
   * 这些字段，读侧当时各自写兜底替它猜，而猜出来的是有方向的：
   *   - lastSupplement 缺 by → 界面判 `entry?.by === 'agent'` 得 false →
   *     **把 Agent 的扩权申请显示成「用户点「补进 scope」」**，方向正好反了；
   *   - autoPassed[stage] 缺 checks → 事后翻旧账看到的还是「系统按规则判的」，
   *     那句没有信息量的话正是 R19 要消灭的。
   * 两处都在替没有发生过的核对作证，所以兼容不能留在消费点。
   *
   * 这一步仍然只补字段名与改名，不判断值可不可信（那是 repairFlow 的活）：
   *   - 补录来源补 'unknown'——「记于还没有区分批准方的版本」，不冒充用户批准；
   *   - 自动放行判据补 null——「这一关没有留下判据」，空数组会读成「判据是零条」；
   *   - reviewDefects.kind 从门禁种类改名为产物种类（R17 的语义变更）。
   */
  function v1ToV2(raw) {
    const next = { ...raw }
    // 补录来源记在 scope 里（lib/decisions.js 的 commitFrozenScope 写到 flow.scope.lastSupplement），
    // 不在顶层——写错层级会让这一步静默变成空操作，测试也就跟着一起错。
    const saved = raw.scope?.lastSupplement
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      const supplement = { ...saved }
      if (supplement.by == null) supplement.by = 'unknown'
      if (supplement.at == null) supplement.at = null
      if (!Array.isArray(supplement.acceptance)) supplement.acceptance = []
      next.scope = { ...raw.scope, lastSupplement: supplement }
    }
    if (raw.reviewDefects && typeof raw.reviewDefects === 'object' && !Array.isArray(raw.reviewDefects)) {
      const defects = { ...raw.reviewDefects }
      // R17 之前 kind 装的是门禁种类，永远是 'gate'；现在它回答「被拦下的是哪一份产物」。
      if (defects.kind === 'gate') defects.kind = artifactKindOfStage(defects.stage)
      if (!Array.isArray(defects.items)) defects.items = []
      if (!Array.isArray(defects.details)) defects.details = []
      for (const key of ['at', 'lastAt', 'lastRequest', 'override']) if (defects[key] === undefined) defects[key] = null
      if (defects.attempts == null) defects.attempts = 0
      if (defects.repeats == null) defects.repeats = 1
      next.reviewDefects = defects
    }
    if (raw.autoPassed && typeof raw.autoPassed === 'object' && !Array.isArray(raw.autoPassed)) {
      const passes = {}
      for (const [stage, entry] of Object.entries(raw.autoPassed)) {
        passes[stage] = entry && typeof entry === 'object' && !Array.isArray(entry)
          ? { ...entry, checks: entry.checks === undefined ? null : entry.checks }
          : entry
      }
      next.autoPassed = passes
    }
    return { ...next, schemaVersion: 2 }
  },
]

/**
 * 产物种类与阶段的对应（R17 之后 reviewDefects.kind 的口径）。
 *
 * 写在这里而不是从 lib/flow.js 导入：迁移步骤必须是纯函数，而 flow.js 本身要读
 * 快照模块，反向导入会成环。这张表只服务迁移，不与业务侧共用判断。
 */
const ARTIFACT_KIND_BY_STAGE = Object.freeze({ S1: 'doc', S2: 'dev-summary', S3: 'review', S4: 'test' })

function artifactKindOfStage(stage) {
  return ARTIFACT_KIND_BY_STAGE[stage] ?? null
}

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
 * 冷恢复读快照：读库 + 迁移一步到位。
 *
 * 数据来源只有一处——整机一个流程库（`~/dsh-flowgate/flowgate.sqlite`，见
 * lib/sqlite-store.js 的 storeRoot），按 cwd_key 分出各工作区的行。旧版的 `flows/*.json`
 * 快照不再被读取：那条写路径早就没了，留着它只是让同一份流程有第二个说法，还得决定信哪一份。
 * 工作区里的 `.dsh-flowgate/` 只剩 config / scope / ward / tmp 这些「这个目录自己的事」。
 *
 * liveOnly 只给冷恢复用：hydrate 收下快照后立刻跳过终态流程，所以它不必把历史结项快照
 * 的 body 也读出来再丢掉。历史详情、清理预览、工作台列表要终态行，用默认值。
 *
 * 读盘失败（权限等）由 readStoredFlows 向上抛——那是环境问题，修好重试即可；
 * 这里只处理「读到了，但代数不对」这一种情况，并把它登记进 problems，
 * 让界面与 flowgate_status 说出来，而不是让流程凭空消失。
 */
export function readSnapshots(cwd, problems = null, { liveOnly = false } = {}) {
  const out = []
  const stored = readStoredFlows(cwd, SNAPSHOT_LIMIT, problems, null, { liveOnly })
  for (const raw of stored) {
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

/**
 * 按 id 读一条：历史详情与结项证据只要「那一条」。
 *
 * 与 readSnapshots 的分工是查询范围，不是语义：迁移、坏行登记、上限判断全部共用，
 * 免得「列表里读不到、按 id 却读得到」这种两种说法。
 */
export function readSnapshot(cwd, id, problems = null) {
  if (typeof id !== 'string' || !id) return null
  const raw = readStoredFlow(cwd, id, SNAPSHOT_LIMIT, problems)
  if (!raw) return null
  const result = migrateSnapshot(raw)
  if (!result) return null
  if (result.problem) {
    problems?.push(result.problem)
    return null
  }
  return result.flow
}
