/**
 * dsh-flowgate · 当前服务实例
 *
 * 插件 apply() 时登记、dispose 时清空。流程模型里的两处（工作区配置、页面版本）
 * 需要问「当前这条会话的服务实例」，但它们不该 import lib/index.js——
 * 那是装配层，反过来依赖会让判定层跟着装配顺序一起动。
 */

/** 当前生效的服务实例；null 表示插件还没 apply 或已经 dispose。 */
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = 'cbd9ab7c5b512f2538d76bd59362089c2bf145463b05640d4a3fd0fe2b7cd86d'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/** 当前生效的服务实例；null 表示插件还没 apply 或已经 dispose。 */
let current = null

export function setService(service) {
  current = service
}

export function getService() {
  return current
}
