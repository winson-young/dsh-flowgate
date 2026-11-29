import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '40fb727e10d8612386c008809d373101254d8b9deda4a3e2c58caa6d17b15346'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/**
 * 长度上限的唯一来源。
 *
 * 这些数字原来各写一份：宿主在 lib/requirements.js 里定义，界面在 lib/client.js 里抄一遍，
 * HTTP 路由在 lib/index.js 里再写死一次 20000。抄写总会漂：改一处，另外两处还按旧数字
 * 拦人，于是「界面说可以、宿主说超了」这种自相矛盾的提示就出现了。
 *
 * 界面那一半（lib/client.js 是浏览器里跑的字符串工厂，import 不了本模块）仍然各写一份
 * 常量，但 test/client.test.mjs 会拿源码里的数字和这里逐一比对——谁改漏了当场红。
 */
/** 用户输入的原始需求上限，按「字素簇」计数（一个 emoji 算一个字，不是两个码元）。 */
export const MAX_INPUT_CHARS = 20_000
/** 会话标题上限，同样按字素簇计数。 */
export const MAX_TITLE_CHARS = 24
