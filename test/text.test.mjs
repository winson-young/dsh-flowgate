import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { graphemes, graphemeLength, clipGraphemes } from '../lib/text.js'
import { MAX_INPUT_CHARS, MAX_TITLE_CHARS, README_HEAD_BYTES, assertBriefSize } from '../lib/limits.js'
import { prepareRequirement, sanitizeTitle, SYSTEM_PROMPT } from '../lib/requirements.js'

const FAMILY = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}'
// 半个代理对的特征：高位代理后面没跟低位代理，或低位代理前面没有高位代理。
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

test('graphemeLength 数的是看得见的字，不是 UTF-16 码元', () => {
  assert.equal(graphemeLength('abc'), 3)
  assert.equal(graphemeLength('\u{1F600}\u{1F600}\u{1F600}'), 3)
  // 按码元数是 6：三个 emoji 每个占两个码元。
  assert.equal('\u{1F600}\u{1F600}\u{1F600}'.length, 6)
  assert.equal(graphemeLength(FAMILY), 1)
  // 家庭 emoji 按码元数是 11、按码点是 7：只有按字素才是 1。
  assert.equal(FAMILY.length, 11)
  assert.equal(Array.from(FAMILY).length, 7)
  assert.equal(graphemeLength('\u{1F44D}\u{1F3FD}'), 1)
  assert.equal(graphemeLength('e\u0301'), 1)
  assert.equal(graphemeLength(''), 0)
  assert.deepEqual(graphemes(null), [])
})

test('clipGraphemes 切在字的边界上，不产出半个代理对', () => {
  const text = '\u{1F600}\u{1F600}\u{1F600}\u{1F600}'
  const clipped = clipGraphemes(text, 2)
  assert.equal(clipped.text, '\u{1F600}\u{1F600}')
  assert.equal(clipped.truncated, true)
  assert.equal(clipped.kept, 2)
  assert.equal(clipped.total, 4)
  assert.doesNotMatch(clipped.text, LONE_SURROGATE)
  // 反例：按码元 slice 会切出半个字符，这里只是把「原来的坑」钉在用例里。
  assert.match(text.slice(0, 3), LONE_SURROGATE)
})

test('clipGraphemes 不超限时原样返回，并说明没截断', () => {
  const exact = clipGraphemes('\u{1F600}\u{1F600}', 2)
  assert.deepEqual(exact, { text: '\u{1F600}\u{1F600}', truncated: false, kept: 2, total: 2 })
  assert.equal(clipGraphemes('abc', 0).text, '')
  // 非法上限按「不截断」处理：调用方写错上限不该把内容切没了。
  assert.equal(clipGraphemes('abc', -1).text, 'abc')
  assert.equal(clipGraphemes('abc', 1.5).text, 'abc')
})

test('sanitizeTitle 按字素截到上限，标题栏里不出现替换符', () => {
  const title = sanitizeTitle('\u{1F600}'.repeat(MAX_TITLE_CHARS + 6))
  assert.equal(graphemeLength(title), MAX_TITLE_CHARS)
  assert.doesNotMatch(title, LONE_SURROGATE)
  // 短标题一个字符都不动。
  assert.equal(sanitizeTitle('会话过期检测'), '会话过期检测')
})

test('输入上限按字素算：两万个 emoji 不超限，两万个半才算', () => {
  assert.equal(graphemeLength('\u{1F600}'.repeat(MAX_INPUT_CHARS)), MAX_INPUT_CHARS)
  assert.equal('\u{1F600}'.repeat(MAX_INPUT_CHARS).length, MAX_INPUT_CHARS * 2)
})

test('超限报错的文案由常量生成，并带上 limit/actual', async () => {
  const brief = '字'.repeat(MAX_INPUT_CHARS + 1)
  await assert.rejects(() => prepareRequirement({}, { brief, sessionId: 'sess_text' }), (error) => {
    assert.ok(error instanceof RangeError)
    assert.equal(error.code, 'BRIEF_TOO_LONG')
    assert.equal(error.statusCode, 400)
    assert.equal(error.limit, MAX_INPUT_CHARS)
    assert.equal(error.actual, MAX_INPUT_CHARS + 1)
    // 文案里的数字必须来自常量：改了上限还在念旧数字，用户会照着旧上限改，改完还是错。
    assert.ok(error.message.includes(String(MAX_INPUT_CHARS)), error.message)
    return true
  })
})

test('上限只有一个来源：提示词与界面常量都和 lib/limits.js 一致', () => {
  assert.ok(SYSTEM_PROMPT.includes(String(MAX_TITLE_CHARS)))
  // 界面跑在浏览器里，import 不了 lib/limits.js，只能各写一份常量。
  // 这里把两份数字对起来：改漏一处当场红，而不是等用户发现界面和宿主说法不一致。
  const client = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const titleMax = /const TITLE_MAX_CHARS = (\d+)/.exec(client)
  const briefMax = /const MAX_BRIEF_CHARS = (\d+)/.exec(client)
  assert.ok(titleMax, 'lib/client.js 里应有 TITLE_MAX_CHARS 常量')
  assert.ok(briefMax, 'lib/client.js 里应有 MAX_BRIEF_CHARS 常量')
  assert.equal(Number(titleMax[1]), MAX_TITLE_CHARS)
  assert.equal(Number(briefMax[1]), MAX_INPUT_CHARS)
  // 除了那一行常量定义，客户端不许再出现写死的 20000：上限改了它不会跟着改。
  const withoutConst = client.split('\n').filter((line) => line.trim() !== 'const MAX_BRIEF_CHARS = ' + MAX_INPUT_CHARS).join('\n')
  assert.doesNotMatch(withoutConst, /\b20000\b/)
})

test('宿主侧上限判定只有一处：lib/ 里没有裸 20000，两处调用点都走 assertBriefSize', () => {
  // 宿主侧曾经三处各写一遍：路由按字素判、流程创建按码元判、文案各念各的数字。
  // 现在判定与文案都收在 lib/limits.js 的 assertBriefSize，这条用例守住「不要再长回来」。
  const libDir = new URL('../lib/', import.meta.url)
  const offenders = []
  for (const name of readdirSync(libDir).filter((item) => item.endsWith('.js'))) {
    const source = readFileSync(new URL(name, libDir), 'utf8')
    source.split('\n').forEach((line, index) => {
      // 注释里提到「原来写死过 20000」是历史说明，不算第二把尺子。
      if (/^\s*(\*|\/\/)/.test(line)) return
      if (/\b20000\b/.test(line)) offenders.push(name + ':' + (index + 1) + ' ' + line.trim())
    })
  }
  // 唯一的例外是界面常量：lib/client.js 跑在浏览器里，import 不了 lib/limits.js。
  assert.deepEqual(
    offenders.filter((line) => !line.startsWith('client.js:')),
    [],
    '宿主模块不许再写一份上限：' + offenders.join(' | '),
  )
  // 两处调用点确实都改用了同一个判定，而不是各自留了一个 if。
  for (const name of ['flow.js', 'routes.js']) {
    const source = readFileSync(new URL(name, libDir), 'utf8')
    assert.match(source, /assertBriefSize\(/u, name + ' 应当调用 assertBriefSize')
  }
  // 读外部文本的上限也归这里：R25 在 profile.js 里裸写了一个 20000，这条规则当场红，
  // 而那一次没跑全量，红着发了一个版本。数字来源写死在这里，别再靠「碰巧一样」维持一致。
  const profile = readFileSync(new URL('profile.js', libDir), 'utf8')
  assert.match(profile, /import \{[^}]*README_HEAD_BYTES[^}]*\} from '\.\/limits\.js'/u, 'profile.js 的读取上限应当来自 lib/limits.js')
  assert.match(profile, /slice\(0, README_HEAD_BYTES\)/u, 'profile.js 应当用 README_HEAD_BYTES 截取，而不是写死的数字')
  assert.ok(README_HEAD_BYTES > 0 && Number.isInteger(README_HEAD_BYTES), 'README_HEAD_BYTES 应当是个正整数')
})

test('assertBriefSize 按字素判定：两万个 emoji 放行，两万零一个才拒', () => {
  assertBriefSize('\u{1F600}'.repeat(MAX_INPUT_CHARS))
  assert.throws(() => assertBriefSize('\u{1F600}'.repeat(MAX_INPUT_CHARS + 1)), (error) => {
    assert.equal(error.message, '需求原文不能超过 ' + MAX_INPUT_CHARS + ' 字符，请精简后重试。')
    return true
  })
  // 非字符串入参不该在这里抛类型错：调用方各自先做类型检查，这里只量长度。
  assertBriefSize(undefined)
})
