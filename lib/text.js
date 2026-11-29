import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = 'b34451a172ec36449ecf1a52d43a36f016244c347beb2b7fd4a9ba8b50bd02c9'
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
