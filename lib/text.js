import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = 'f295fe753401466ad48db4c84bf44dbafb5aac307df5ecb923622c1dc41c84a1'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/**
 * 按「看得见的一个字」计数与截断。
 *
 * JS 的 string.length 数的是 UTF-16 码元：一个 emoji 占两个码元，家庭 emoji（👨‍👩‍👧‍👦）
 * 占十一个。按码元 slice 会切在代理对中间，留下半个字符——界面上是一个替换符，
 * 日志里按字符边界做的搜索与比对会漏命中。
 *
 * 这里统一按「字素簇」（grapheme cluster，用户眼里的一个字）计数与切分：
 * 一个 emoji、一个带声调的字母、一个肤色组合都算一个字。
 */
const SEGMENTER = (() => {
  try {
    return new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  } catch {
    // 老运行时不支持 Segmenter：退回按码点切，至少不会切出半个代理对。
    return null
  }
})()

/** 把文本切成一串「看得见的字」。 */
export function graphemes(value) {
  const text = typeof value === 'string' ? value : String(value ?? '')
  if (!text) return []
  if (SEGMENTER) {
    const out = []
    for (const piece of SEGMENTER.segment(text)) out.push(piece.segment)
    return out
  }
  return Array.from(text)
}

/** 字素长度：用户看到的字有几个。 */
export function graphemeLength(value) {
  return graphemes(value).length
}

/**
 * 按字素截断。
 *
 * 返回 { text, truncated, kept, total }：调用方要能说出「截了多少」，
 * 否则界面上只剩「怎么少了半句」而无从解释。
 */
export function clipGraphemes(value, limit) {
  const text = typeof value === 'string' ? value : String(value ?? '')
  const parts = graphemes(text)
  const total = parts.length
  if (!Number.isSafeInteger(limit) || limit < 0 || total <= limit) {
    return { text, truncated: false, kept: total, total }
  }
  return { text: parts.slice(0, limit).join(''), truncated: true, kept: limit, total }
}

/**
 * 把外部交来的枚举值归一成白名单里的规范写法（G71）。
 *
 * 为什么不按字面严格相等：JSON 由模型生成，大小写与首尾空白是它最常写错的两处，
 * 而这两处并不改变意图——「Uncovered」和「uncovered」想说的是同一件事。按字面比对
 * 等于用排版错误去否决一条诚实声明，而且错误方向永远是 fail-open：认不出的值落到
 * 「没有声明」，于是「我没看完」被读成「我看完了没问题」。
 *
 * 归一之后只剩两种结果：命中白名单，或者明确地认不出。认不出的处置由调用方决定——
 * 状态类字段一律落到最保守的一档，绝不落进「通过」。这里只回答「它是不是那个值」，
 * 不替任何字段决定错了该怎么办。
 */
export function normalizeEnum(value, allowed) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return { ok: false, raw, lowered: '' }
  const lowered = raw.toLowerCase()
  // 表项也要折叠大小写再比对：枚举表里有大写（STAGES 的 'S2'）时，
  // 快照里写 's2' 应当就地规范成表里的写法，而不是当成认不出来。
  const hit = (Array.isArray(allowed) ? allowed : []).find((item) => String(item).toLowerCase() === lowered)
  return hit ? { ok: true, value: hit, raw, lowered } : { ok: false, raw, lowered }
}
