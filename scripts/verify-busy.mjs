import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// 忙碌标记（busy）契约的静态检查。
//
// 背景：G16 之前每个按钮都手写「setBusy(true) → await act(...) → setBusy(false)」。
// 只要中间有一条 return 或抛错路径漏了复位，按钮就永久停在「处理中」，界面上没有
// 任何报错，用户只能刷新页面。修法是把置位/复位收进 runBusy 这一个出口。
//
// 但这条契约靠自觉守不住：新加一个按钮、复制一段旧代码，就又是一处手写三件套。
// 而它坏掉时不会报错，只是某个按钮有一天突然卡住。所以在这里静态拦两道：
//   1. setBusy(true) 只允许出现在 runBusy 内部；
//   2. act(...) 只允许出现在 runBusy 的回调里。
// runBusy 自身必须在 finally 里复位，否则抛错路径照样卡死。

const MODES = { code: 0, line: 1, block: 2, single: 3, double: 4, template: 5, regex: 6 }

// 正则字面量与除号在源码里长得一样，只能靠前一个代码字符判断。
const REGEX_PREFIX = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', ';', '+', '-', '*', '%', '<', '>', '~', '^', 'return', 'typeof', 'case', 'in', 'of'])

// codeMask 把源码切成「代码态」与「非代码态」。字符串、模板、注释、正则字面量的内容
// 不参与结构判断——否则注释里写一句 setBusy(true) 就能骗过扫描。
function codeMask(source) {
  const mask = new Uint8Array(source.length)
  const templateStack = []
  let mode = MODES.code
  let lastWord = ''
  let word = ''
  let index = 0
  while (index < source.length) {
    const char = source[index]
    if (mode === MODES.line) {
      if (char === '\n') mode = MODES.code
      index += 1
      continue
    }
    if (mode === MODES.block) {
      if (char === '*' && source[index + 1] === '/') {
        mode = MODES.code
        index += 2
        continue
      }
      index += 1
      continue
    }
    if (mode === MODES.single || mode === MODES.double) {
      if (char === '\\') { index += 2; continue }
      if ((mode === MODES.single && char === "'") || (mode === MODES.double && char === '"')) mode = MODES.code
      index += 1
      continue
    }
    if (mode === MODES.template) {
      if (char === '\\') { index += 2; continue }
      if (char === '`') { mode = MODES.code; index += 1; continue }
      if (char === '$' && source[index + 1] === '{') {
        templateStack.push('tpl')
        mode = MODES.code
        index += 2
        continue
      }
      index += 1
      continue
    }
    if (mode === MODES.regex) {
      if (char === '\\') { index += 2; continue }
      if (char === '[') {
        index += 1
        while (index < source.length) {
          if (source[index] === '\\') { index += 2; continue }
          if (source[index] === ']') break
          if (source[index] === '\n') break
          index += 1
        }
        index += 1
        continue
      }
      if (char === '/') {
        mode = MODES.code
        index += 1
        while (index < source.length && /[a-z]/i.test(source[index])) index += 1
        continue
      }
      index += 1
      continue
    }
    // 代码态
    mask[index] = 1
    if (char === '/' && source[index + 1] === '/') { mask[index] = 0; mode = MODES.line; index += 2; continue }
    if (char === '/' && source[index + 1] === '*') { mask[index] = 0; mode = MODES.block; index += 2; continue }
    if (char === "'") { mode = MODES.single; index += 1; continue }
    if (char === '"') { mode = MODES.double; index += 1; continue }
    if (char === '`') { mode = MODES.template; index += 1; continue }
    if (char === '/') {
      if (REGEX_PREFIX.has(lastWord)) { mask[index] = 0; mode = MODES.regex; index += 1; continue }
      lastWord = ''
      index += 1
      continue
    }
    if (char === '{' && templateStack.length) { templateStack.push('brace'); index += 1; continue }
    if (char === '}' && templateStack.length) {
      if (templateStack[templateStack.length - 1] === 'brace') {
        templateStack.pop()
        index += 1
        continue
      }
      templateStack.pop()
      mode = MODES.template
      index += 1
      continue
    }
    if (/[\w$]/.test(char)) {
      word += char
    } else {
      if (word) { lastWord = word; word = '' }
      // 标点也要留作「前一个代码字符」：正则字面量常常紧跟在 ( , = : 之后。
      // 早先这里一律清空，导致 /["'`…]/ 这类正则被当成除号，里面的引号
      // 把后文整段吞进字符串态——扫描器于是静默漏掉了它后面的代码。
      if (!/\s/.test(char)) lastWord = REGEX_PREFIX.has(char) ? char : ''
    }
    index += 1
  }
  return mask
}

// 把非代码态字符换成空格，得到只保留结构的骨架：字符串与注释的内容不参与匹配。
function skeleton(source, mask) {
  let out = ''
  for (let index = 0; index < source.length; index += 1) out += mask[index] ? source[index] : ' '
  return out
}

function lineOf(source, index) {
  let line = 1
  for (let at = 0; at < index && at < source.length; at += 1) if (source[at] === '\n') line += 1
  return line
}

// findCalls 在骨架上找出 name(...) 的每一处调用，返回实参括号的范围。
// 骨架里字符串与注释已变成空格，所以括号配对不会被内容干扰。
function findCalls(skel, name) {
  const ranges = []
  const pattern = new RegExp('\\b' + name + '\\s*\\(', 'g')
  let match
  while ((match = pattern.exec(skel)) !== null) {
    const open = skel.indexOf('(', match.index)
    let depth = 0
    let index = open
    for (; index < skel.length; index += 1) {
      if (skel[index] === '(') depth += 1
      else if (skel[index] === ')') {
        depth -= 1
        if (depth === 0) break
      }
    }
    ranges.push({ head: match.index, start: open, end: index })
  }
  return ranges
}

// 定义处（function act(...) / function runBusy(...)）不是调用点，靠前一个词认出来。
function isDefinition(skel, head) {
  return /\bfunction\s+$/.test(skel.slice(Math.max(0, head - 16), head))
}

function functionBody(skel, name) {
  const pattern = new RegExp('\\bfunction\\s+' + name + '\\s*\\(', 'g')
  const match = pattern.exec(skel)
  if (!match) return null
  const open = skel.indexOf('{', match.index)
  if (open < 0) return null
  let depth = 0
  let index = open
  for (; index < skel.length; index += 1) {
    if (skel[index] === '{') depth += 1
    else if (skel[index] === '}') {
      depth -= 1
      if (depth === 0) break
    }
  }
  return { start: open, end: index }
}

function scan(source, label = '<source>') {
  const skel = skeleton(source, codeMask(source))
  const problems = []
  const counts = { act: 0, writes: 0, actLines: [], writeLines: [] }

  const runBusyBody = functionBody(skel, 'runBusy')
  if (!runBusyBody) {
    problems.push(label + ':1 找不到 runBusy 的定义：忙碌标记必须有唯一出口，否则每个按钮各自管复位。')
    return { problems, counts }
  }
  const body = skel.slice(runBusyBody.start, runBusyBody.end + 1)
  if (!/\bfinally\b/.test(body) || !/setBusy\s*\(\s*false\s*\)/.test(body)) {
    problems.push(label + ':' + lineOf(source, runBusyBody.start) + ' runBusy 必须在 finally 里复位 setBusy(false)：抛错路径漏掉复位就会把按钮永久卡在「处理中」。')
  }

  const writes = findCalls(skel, 'setBusy').filter((range) => /\btrue\b/.test(skel.slice(range.start, range.end + 1)))
  counts.writes = writes.length
  counts.writeLines = writes.map((range) => lineOf(source, range.head))
  for (const range of writes) {
    if (range.start > runBusyBody.start && range.end < runBusyBody.end) continue
    problems.push(label + ':' + lineOf(source, range.head) + ' setBusy(true) 只能出现在 runBusy 内部：把整段操作包进 runBusy(setBusy, async () => { ... })，别手写置位与复位。')
  }

  const runBusyCalls = findCalls(skel, 'runBusy').filter((range) => !isDefinition(skel, range.head))
  const actCalls = findCalls(skel, 'act').filter((range) => !isDefinition(skel, range.head))
  counts.act = actCalls.length
  counts.actLines = actCalls.map((call) => lineOf(source, call.head))
  for (const call of actCalls) {
    const covered = runBusyCalls.some((range) => call.head > range.start && call.end < range.end)
    if (covered) continue
    problems.push(label + ':' + lineOf(source, call.head) + ' act(...) 必须包在 runBusy 的回调里：直接 await 会漏掉失败路径上的按钮复位。')
  }

  return { problems, counts }
}

const SELF_TESTS = [
  ['合规写法不报错', [
    'async function runBusy(setBusy, fn) {',
    '  setBusy(true)',
    '  try { return await fn() } finally { setBusy(false) }',
    '}',
    'async function go() { await runBusy(setBusy, async () => { await act(s, "gate", {}) }) }',
  ].join('\n'), []],
  ['手写置位与裸 act 都会被抓到', [
    'async function runBusy(setBusy, fn) {',
    '  setBusy(true)',
    '  try { return await fn() } finally { setBusy(false) }',
    '}',
    'async function go() { setBusy(true); await act(s, "gate", {}); setBusy(false) }',
  ].join('\n'), ['setBusy(true) 只能出现在 runBusy 内部', 'act(...) 必须包在 runBusy 的回调里']],
  ['runBusy 缺 finally 会被抓到', [
    'async function runBusy(setBusy, fn) {',
    '  setBusy(true)',
    '  const value = await fn()',
    '  setBusy(false)',
    '  return value',
    '}',
  ].join('\n'), ['必须在 finally 里复位']],
  ['注释与字符串里的写法不算数', [
    'async function runBusy(setBusy, fn) {',
    '  setBusy(true)',
    '  try { return await fn() } finally { setBusy(false) }',
    '}',
    '// 旧代码是 setBusy(true) 然后 await act(...) 再 setBusy(false)',
    'const note = "setBusy(true); await act(s, 1, {})"',
  ].join('\n'), []],
]

function selfTest() {
  const failures = []
  for (const [name, source, expected] of SELF_TESTS) {
    const { problems } = scan(source, name)
    const messages = problems.map((problem) => problem.split(' ').slice(1).join(' '))
    if (messages.length !== expected.length) {
      failures.push(name + '：期望 ' + expected.length + ' 条，实得 ' + messages.length + ' 条 → ' + JSON.stringify(problems))
      continue
    }
    for (const needle of expected) {
      if (!messages.some((message) => message.includes(needle))) failures.push(name + '：没抓到「' + needle + '」→ ' + JSON.stringify(problems))
    }
  }
  if (failures.length) {
    for (const failure of failures) console.error('FAIL ' + failure)
    console.error('忙碌标记自检的元验证失败：' + failures.length + ' 处。')
    return 1
  }
  console.log('忙碌标记自检的元验证通过：' + SELF_TESTS.length + ' 个样例。')
  return 0
}

function main(argv) {
  let root = fileURLToPath(new URL('../', import.meta.url))
  let list = false
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--self-test') return selfTest()
    if (argv[index] === '--list') { list = true; continue }
    if (argv[index] === '--root' && argv[index + 1]) { root = resolve(argv[++index]); continue }
    console.error('Usage: node scripts/verify-busy.mjs [--root path] [--self-test]')
    return 2
  }
  const file = resolve(root, 'lib/client.js')
  let source
  try {
    source = readFileSync(file, 'utf8')
  } catch (error) {
    console.error('读不到 lib/client.js：' + error.message)
    return 1
  }
  const { problems, counts } = scan(source, 'lib/client.js')
  if (problems.length) {
    for (const problem of problems) console.error(problem)
    console.error('忙碌标记自检失败：' + problems.length + ' 处。')
    return 1
  }
  if (list) {
    console.log('act 调用行：' + counts.actLines.join(', '))
    console.log('setBusy(true) 行：' + counts.writeLines.join(', '))
  }
  console.log('忙碌标记自检通过：' + counts.act + ' 处 act 调用全部在 runBusy 内，' + counts.writes + ' 处 setBusy(true) 只有 runBusy 一个出口。')
  return 0
}

process.exitCode = main(process.argv.slice(2))
