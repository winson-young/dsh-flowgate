/**
 * 快照版本：库里的流程快照属于第几代。
 *
 * 本项目不考虑旧数据：只认当前代，其他代数一律不载入并说明原因。
 *
 * 为什么不做迁移：迁移是「把旧格式翻译成新格式」，翻译规则一旦写进代码，
 * 每一个新字段都要回答两次「这是旧快照没有，还是写坏了」——而猜错的方向永远
 * 是「把坏值当成正常旧值抹平」。旧数据本来就不需要保留，这层翻译没有收益。
 *
 * 与 repairFlow 的分工（这条边界必须守住）：
 *   - 这里校验代数及当前代必备的评审签收凭据；按 ID 读结项证据也经过这里。
 *   - repairFlow 负责其余字段的形状校验、越界回退与脏值清洗。
 *
 * 改变字段语义时把 FLOW_SNAPSHOT_VERSION 加一即可：盘上旧代快照从此不被载入，
 * 由界面与 flowgate_status 报出来，不静默降级（G72：不保留旧数据兼容层）。
 */
import { validReviewOverrideRecord } from './advisories.js'
import { SNAPSHOT_LIMIT } from './store.js'
import { readStoredFlow, readStoredFlows, storedSnapshotVersion } from './sqlite-store.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = 'b2525f8721bf03c6c3b4f6d60becea785536e0103659ebfdca0a01828bfa13e3'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/** 当前写出的流程快照代数。改变字段语义时加一，旧代拒载；结项证据版本独立。 */
export const FLOW_SNAPSHOT_VERSION = 4

/**
 * 读一条快照的代数。
 *
 * 缺失、非整数、负数一律按 0 处理：写侧每次都会打标，读不到只可能是坏数据。
 * 按 0 处理的结果是「不是当前代」——于是它在下面被拒绝载入，而不是被猜成某一代。
 */
export function snapshotVersionOf(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 0
  return storedSnapshotVersion(raw.schemaVersion)
}

/** 供目录占位和界面共用：只有正整数的低代才能作为可识别的旧数据。 */
export function classifySnapshotVersion(schemaVersion) {
  const version = storedSnapshotVersion(schemaVersion)
  if (version === 0) return 'unknown'
  if (version === FLOW_SNAPSHOT_VERSION) return 'current'
  return version < FLOW_SNAPSHOT_VERSION ? 'stale' : 'future'
}

/**
 * 确认一条原始快照是不是当前代。
 *
 * 返回 { flow, from }；数据形状不可用时返回 null（与 repairFlow 对非对象的处理一致）。
 * 名字不叫 migrate：这里没有翻译规则，只有「是不是当前代」这一个问题。
 *
 * 代数不等于当前代时返回 { problem }，不载入：
 *   - 高代是新版本插件写的，用当前代码读会丢掉不认识的字段，冷恢复之后还会把
 *     残缺状态写回盘上——「降级运行一次，数据就真没了」；
 *   - 低代是旧数据，本项目不考虑兼容：读进来只能靠猜「这是旧格式没有，还是写坏了」，
 *     猜错的方向永远是「把坏值当成正常旧值抹平」。
 * 两种情况都宁可这次不载入并说明原因，也不降级运行。
 */
export function admitSnapshot(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const from = snapshotVersionOf(raw)
  const version = classifySnapshotVersion(from)
  if (version !== 'current') {
    const id = typeof raw.id === 'string' && raw.id ? raw.id : '(未知流程)'
    const label = from === 0 ? '没有版本号' : '是第 ' + from + ' 代快照'
    return {
      problem: {
        file: id,
        reason: version === 'future' ? 'future-version' : 'stale-version',
        from,
        limit: FLOW_SNAPSHOT_VERSION,
        message: id + ' ' + label + '，当前插件只读第 ' + FLOW_SNAPSHOT_VERSION + ' 代，本次未载入'
          + (version === 'future'
            ? '（请升级插件，或先备份该文件再手动处理）'
            : '（本项目不兼容旧数据；需要留档请先备份该文件）'),
      },
    }
  }
  if (!validReviewOverrideRecord(raw)) {
    const id = typeof raw.id === 'string' && raw.id ? raw.id : '(未知流程)'
    return {
      problem: {
        file: id,
        reason: 'rejected-field',
        message: '流程 ' + id + ' 无法载入：stages.S3.reviewOverrides 缺失、格式无效或与当前阶段及报告不匹配。',
      },
    }
  }
  return { flow: raw, from }
}

/**
 * 冷恢复读快照：读库 + 代数校验。
 *
 * 数据来源只有一处——整机一个流程库（`~/dsh-flowgate/flowgate.sqlite`，见
 * lib/sqlite-store.js 的 storeRoot），按 cwd_key 分出各工作区的行。
 * 工作区里的 `.dsh-flowgate/` 只剩 config / scope / ward / tmp 这些「这个目录自己的事」。
 *
 * liveOnly 只给冷恢复用：hydrate 收下快照后立刻跳过终态流程，所以它不必把历史结项快照
 * 的 body 也读出来再丢掉。历史详情、清理预览、工作台列表要终态行，用默认值。
 *
 * 读盘失败（权限等）由 readStoredFlows 向上抛——那是环境问题，修好重试即可；
 * 快照未通过准入校验时，把原因登记进 problems，
 * 让界面与 flowgate_status 说出来，而不是让流程凭空消失。
 */
export function readSnapshots(cwd, problems = null, { liveOnly = false } = {}) {
  const out = []
  const stored = readStoredFlows(cwd, SNAPSHOT_LIMIT, problems, null, { liveOnly })
  for (const raw of stored) {
    const result = admitSnapshot(raw)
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
 * 与 readSnapshots 的分工是查询范围，不是语义：代数准入、坏行登记、上限判断全部共用，
 * 免得「列表里读不到、按 id 却读得到」这种两种说法。
 */
export function readSnapshot(cwd, id, problems = null) {
  if (typeof id !== 'string' || !id) return null
  const raw = readStoredFlow(cwd, id, SNAPSHOT_LIMIT, problems)
  if (!raw) return null
  const result = admitSnapshot(raw)
  if (!result) return null
  if (result.problem) {
    problems?.push(result.problem)
    return null
  }
  return result.flow
}
