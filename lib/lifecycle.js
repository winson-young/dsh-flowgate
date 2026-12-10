/**
 * 流程的生死判定：什么算「已经结束」。
 *
 * 判据只有这一份：只认严格 true，字段缺省、null、'true' 字符串一律不算结束
 * （读侧先经过 repairFlow 归一，见 lib/flow.js）。
 *
 * 为什么单独成模块：流程模型（lib/stages.js）、落库层（lib/sqlite-store.js）、
 * 清理预览（lib/store.js）都要回答「这条是不是终态」，但 sqlite-store 与 store
 * 在分层白名单里不许 import stages——抽成这个只认字段的纯函数，三处才能共用一份判据。
 * 三处各写一遍的代价不只是重复：同一个字段给出不同答案时，会出现「工作台列出来、
 * 清理却看不见」这种只在特定数据形状下复现的 bug。
 */
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '2a8628afa90ef6a7266d837350eebe7278294b6c0dae869e3785bf20f8fa1c94'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/** 这条流程是否已经结束：正常收尾（done）或被放弃（cancelled）。 */
export function isClosed(flow) {
  return Boolean(flow) && (flow.finished === true || flow.cancelled === true)
}
