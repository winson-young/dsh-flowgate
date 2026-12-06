import { clipGraphemes, graphemeLength } from './text.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = 'a750427b44139ba5a73ba3fd055b2c66720564c6b880abc5dc8ab73cc8b1963f'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/**
 * 长度上限的唯一来源。
 *
 * 这些数字原来各写一份：宿主在 lib/requirements.js 里定义，界面在 lib/client.js 里抄一遍，
 * HTTP 路由里再写死一次 20000。抄写总会漂：改一处，另外两处还按旧数字拦人，于是
 * 「界面说可以、宿主说超了」这种自相矛盾的提示就出现了。
 *
 * 现在宿主侧只认这里的常量，连「超限就拒绝」这句话也只写一次（assertBriefSize）。
 * 界面那一半（lib/client.js 是浏览器里跑的字符串工厂，import 不了本模块）仍然各写一份
 * 常量，但 test/text.test.mjs 会拿源码里的数字和这里逐一比对——谁改漏了当场红。
 */
/** 用户输入的原始需求上限，按「字素簇」计数（一个 emoji 算一个字，不是两个码元）。 */
export const MAX_INPUT_CHARS = 20_000
/** 会话标题上限，同样按字素簇计数。 */
export const MAX_TITLE_CHARS = 24
/**
 * 读一个外部文本文件时最多看多少个字节（目前只有项目体检读 README 用）。
 *
 * 和 MAX_INPUT_CHARS 数值相同纯属巧合，是两把不同的尺子：那个是「用户能输入多少个字」，
 * 这个是「我们愿意读多少字节进来找标题」。分头写死的代价很具体——R25 在 lib/profile.js
 * 里裸写了一个 20000，test/text.test.mjs 的「lib/ 不许有第二把尺子」当场红，
 * 而那一次没跑全量，红着发了一个版本。数字放在这里，改哪儿都只有一处。
 */
export const README_HEAD_BYTES = 20_000
/**
 * 采集 git 变更时给 shell 的超时。
 *
 * 和上面两个不是一回事（一个是字符数、一个是毫秒），放在一起只因为「宿主侧的魔法数字
 * 只在这个文件里」：分头写死的话，改一处永远不知道另一处还在按旧值跑。
 */
export const GIT_COLLECT_TIMEOUT_MS = 20_000
/**
 * 需求原文超限的唯一判定：上限、计数口径（按字素，不按 UTF-16 码元）与文案都只在这里。
 *
 * 两处调用点——路由的 prepare 前置检查与流程创建——各写一遍的结果是「一边说超了、
 * 一边说没超」，或者按码元算的那一边把两万个 emoji 当成四万个拒掉。
 * 需求整理内部还有一条更精确的拒绝（带 limit / actual），那是给用户看「超了多少」的，
 * 阈值同样取自本文件，不是第二把尺子。
 */
export function assertBriefSize(text) {
  if (graphemeLength(text) > MAX_INPUT_CHARS) {
    throw new Error('需求原文不能超过 ' + MAX_INPUT_CHARS + ' 字符，请精简后重试。')
  }
}

/** 评审角度 / 测试方向单次提交的条数上限：报告会随快照全量落盘，条数必须有边界。 */
export const REPORT_ENTRY_LIMIT = 40
/** 单个测试方向最多保留的验证要点条数。 */
export const POINT_LIMIT = 200
/** 单条验收证据内部的视觉测量条数上限；超限拒绝，不截断。 */
export const MEASUREMENT_LIMIT = 100
/** 单条验收证据内部的文件引用条数上限；超限拒绝，不截断。 */
export const CITATION_ENTRY_LIMIT = 20
/**
 * 布局回执的保留上限。
 *
 * 回执按「引用」而不是按时间滚动淘汰：还挂在验收记录上的回执永不丢弃，
 * 因为丢掉它就等于把一条已经通过的视觉验收改成「没有证据」。
 */
export const LAYOUT_EVIDENCE_LIMIT = 200
/** 单个评审角度原始发现数上限；手工超限整份拒绝，子代理超限标未覆盖。 */
export const FINDINGS_LIMIT = 200
/**
 * 单轮评审允许上报的发现条数上限。
 *
 * FINDINGS_LIMIT 是「保存」上限，不是「产出」上限：只写保存上限，评审子代理就会把
 * 六维矩阵的每一格都写成一条，每轮稳定产出五六条互不重叠的新发现，于是「改 → 评 → 退」
 * 永远收敛不了。上限必须落在产出侧，超出部分只报总数。
 */
export const REVIEW_ROUND_CAP = 8
/** 单条发现摘要的字符上限；超长截断并加标记。 */
export const FINDING_SUMMARY_LIMIT = 400
/** 门禁回执里「上一轮修订说明」的字符上限：够长到能说清改了什么，又不至于把快照撑爆。 */
export const REVISION_NOTE_LIMIT = 2000

/** 报告字段一律按上限裁剪：静默放行超长内容会让快照越写越大，直到写盘变慢。 */
export function clampText(value, limit) {
  const text = typeof value === 'string' ? value : String(value ?? '')
  // 按字素截断：按 UTF-16 码元切会把 emoji 切成半个代理对，日志里留下一个替换符。
  const clipped = clipGraphemes(text, limit)
  return clipped.truncated ? clipped.text + '…（超长已截断）' : text
}

