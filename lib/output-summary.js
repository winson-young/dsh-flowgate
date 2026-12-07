/**
 * 命令自报的断言摘要（0.3.61）。
 *
 * 这里回答一个问题：这条命令自己说跑了多少条、挂了几条。
 * 0.3.60 只认 TAP 的 `# pass N` / `# fail N`，而 `node --test` 22 起默认打 spec
 * （`ℹ pass 4` / `ℹ fail 0`）——同一条命令换个符号就认不出，本项目自己的测试
 * 因此在账本里永远写着「没有自报断言计数」，功能对着自家流水空转
 * （test/output.test.mjs 的样本是手打的 TAP，测出来全绿，照不出这个洞）。
 *
 * 三条硬规矩：
 *
 * 1. 只认整行摘要，不从任意位置抓数字。日志正文里出现 `12 passed` 不算结论，
 *    否则一段正常日志就能伪造出「全过」。
 * 2. 分账式（TAP / node spec / mocha）各自占一行，缺哪一行就是 null，不替人补 0；
 *    摘要式（pytest / vitest / jest / cargo / rspec / deno）一行就是一个完整结论，
 *    没写的那个计数按 0——它们在有失败时一定会写出失败数。
 * 3. 同一输出里出现多份摘要（跑了两轮、嵌套跑了一次），取最后出现的那份：
 *    用户要看的是这一趟最后报出来的结论。
 */
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '62c0876093fb61d1e860a6a45ca9d33bedfc0275687827f2559c2b45b558e13e'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

const FAILURE_LIMIT = 3
const FAILURE_CHARS = 200

// 终端被强制上色时（FORCE_COLOR / CI 里常见），摘要行前面会挂 ESC 序列：vitest
// 甚至把对齐用的空格包进粗体片段里。先剥颜色码再按行认，否则真流水一律认不出。
const stripAnsi = (text) => text.replace(/\u001b\[[0-9;]*m/gu, '')

const countIn = (text, word) => {
  const match = new RegExp('(\\d+)\\s+' + word + '\\b', 'u').exec(text)
  return match ? Number(match[1]) : null
}

/** 分账式：pass 与 fail 各占一行，两行各自可能是最后一份。 */
const LEDGERS = [
  {
    name: 'tap',
    defaults: false,
    words: [
      { key: 'passed', pattern: /^#\s*pass(?:ed)?\s+(\d+)\s*$/u },
      { key: 'failed', pattern: /^#\s*fail(?:ed)?\s+(\d+)\s*$/u },
    ],
  },
  {
    // node --test 的默认 reporter。实测 node 26.1.0：
    // ℹ tests 4 / ℹ suites 0 / ℹ pass 4 / ℹ fail 0
    name: 'node-spec',
    defaults: false,
    words: [
      { key: 'passed', pattern: /^ℹ\s*pass\s+(\d+)\s*$/u },
      { key: 'failed', pattern: /^ℹ\s*fail\s+(\d+)\s*$/u },
    ],
  },
  {
    // mocha 在失败时两行都打（先 passing 后 failing），通过时只打 passing，
    // 所以缺的失败数就是 0。
    name: 'mocha',
    defaults: true,
    words: [
      { key: 'passed', pattern: /^\s+(\d+)\s+passing\s+\(\d+(?:\.\d+)?\s*m?s\)\s*$/u },
      { key: 'failed', pattern: /^\s+(\d+)\s+failing\s*$/u },
    ],
  },
]

const PYTEST_TOKEN = /(\d+)\s+(passed|failed|error|errors|skipped|warning|warnings|xfailed|xpassed|deselected|rerun)/gu

/**
 * pytest 的摘要行：
 *   ============================= 3 passed in 0.12s =============================
 *   =================== 1 failed, 3 passed, 1 warning in 0.31s ===================
 * 去掉首尾等号与 in 耗时之后，剩下的必须只由「数字 + 计数字」组成——
 * 这一步是防伪：普通日志里的 12 passed 不会整行符合这个形状。
 */
const pytestOf = (line) => {
  const body = line.trim().replace(/^=+\s*/u, '').replace(/\s*=+$/u, '')
  const core = body.replace(/\s+in\s+[\d.]+s$/u, '')
  // 真 pytest 一定带 in 耗时，或用等号把摘要框起来。两样都没有的「12 passed」
  // 是正文，不认——这一条是防伪，不是格式洁癖。
  const timed = /\s+in\s+[\d.]+s$/u.test(body) || /^=+\s*/u.test(line.trim()) || /\s*=+$/u.test(line.trim())
  if (!timed) return null
  const rest = core.replace(PYTEST_TOKEN, '').replace(/[,\s]/gu, '')
  if (rest) return null
  if (!/\b(?:passed|failed|error)\b/u.test(core)) return null
  return { passed: countIn(core, 'passed') ?? 0, failed: countIn(core, 'failed') ?? countIn(core, 'error') ?? 0 }
}

/**
 * vitest：
 *   Tests  5 passed (5)
 *   Tests  1 failed | 4 passed (5)
 * 只认测试用例那行，不认 Test Files 那行——文件数不是断言数。
 */
const vitestOf = (line) => {
  const match = /^Tests\s+(.+?)\s+\((\d+)\)$/u.exec(line.trim())
  if (!match) return null
  const passed = countIn(match[1], 'passed')
  if (passed === null) return null
  return { passed, failed: countIn(match[1], 'failed') ?? 0 }
}

/**
 * jest：
 *   Tests:       5 passed, 5 total
 *   Tests:       1 failed, 4 passed, 5 total
 * total 是分母，不是断言数；只取 passed / failed。
 */
const jestOf = (line) => {
  const match = /^Tests:\s+(.+)$/u.exec(line.trim())
  if (!match) return null
  const passed = countIn(match[1], 'passed')
  const failed = countIn(match[1], 'failed')
  if (passed === null && failed === null) return null
  return { passed: passed ?? 0, failed: failed ?? 0 }
}

/**
 * cargo test：
 *   test result: ok. 4 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s
 *   test result: FAILED. 3 passed; 1 failed; 0 ignored; ...
 */
const cargoOf = (line) => {
  const match = /^test result: (?:ok|FAILED)\.\s+(\d+)\s+passed;\s+(\d+)\s+failed;/u.exec(line.trim())
  if (!match) return null
  return { passed: Number(match[1]), failed: Number(match[2]) }
}

/** RSpec：3 examples, 1 failure */
const rspecOf = (line) => {
  const match = /^(\d+)\s+examples?,\s+(\d+)\s+failures?$/u.exec(line.trim())
  if (!match) return null
  return { passed: Math.max(Number(match[1]) - Number(match[2]), 0), failed: Number(match[2]) }
}

/** Deno：ok | 3 passed | 0 failed (12ms) */
const denoOf = (line) => {
  const match = /^(?:ok|FAILED)\s+\|\s+(\d+)\s+passed\s+\|\s+(\d+)\s+failed/u.exec(line.trim())
  if (!match) return null
  return { passed: Number(match[1]), failed: Number(match[2]) }
}

/** 摘要式：一行就是完整结论，逐行试。 */
const SUMMARIES = [pytestOf, vitestOf, jestOf, cargoOf, rspecOf, denoOf]

/**
 * 命令自报的断言计数。
 *
 * 认不出就返回 null，界面上如实写「这条命令没有自报断言计数」。凭退出码 0 去猜
 * 「大概都过了」，正是判据②要拦的那种「缺证据也算通过」。
 */
export function assertionsOf(text) {
  if (typeof text !== 'string' || !text) return null
  const lines = stripAnsi(text).split(/\r?\n/u)
  let best = null

  for (const family of LEDGERS) {
    const found = {}
    let at = -1
    for (let index = 0; index < lines.length; index++) {
      for (const word of family.words) {
        const match = word.pattern.exec(lines[index])
        if (!match) continue
        found[word.key] = Number(match[1])
        at = Math.max(at, index)
      }
    }
    if (at < 0) continue
    const passed = found.passed ?? (family.defaults ? 0 : null)
    const failed = found.failed ?? (family.defaults ? 0 : null)
    if (passed === null && failed === null) continue
    if (!best || at >= best.at) best = { at, passed, failed }
  }

  for (let index = 0; index < lines.length; index++) {
    for (const read of SUMMARIES) {
      const entry = read(lines[index])
      if (!entry) continue
      if (!best || index >= best.at) best = { at: index, passed: entry.passed, failed: entry.failed }
    }
  }

  return best ? { passed: best.passed, failed: best.failed } : null
}

/**
 * 失败行：认得出哪一种测试框架的失败行，就留哪一种。
 *
 * 每条都要求明确的框架前缀（not ok / ✖ / × / FAILED / FAIL / test ... FAILED / rspec ./），
 * 不从正文里猜「看起来像失败的那行」——误报比漏报更坏：用户会去查一个根本不存在的问题。
 */
const FAILURE_LINES = [
  /^not ok\s+\d+/u,
  /^✖/u,
  /^✕/u,
  /^×\s/u,
  /^✗\s/u,
  /^FAILED\s+/u,
  /^FAIL\s+\S+/u,
  /^test .+ \.\.\. FAILED$/u,
  /^rspec \.\//u,
]

export function failedLinesOf(text) {
  if (typeof text !== 'string' || !text) return []
  const lines = []
  for (const line of stripAnsi(text).split(/\r?\n/u)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    if (!FAILURE_LINES.some((pattern) => pattern.test(trimmed))) continue
    lines.push(trimmed.slice(0, FAILURE_CHARS))
    if (lines.length >= FAILURE_LIMIT) break
  }
  return lines
}
