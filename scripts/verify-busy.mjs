import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// 写操作的静态契约检查。名字沿用 verify-busy，但它现在管两件事：
//
// 一、忙碌标记（G16）：每个按钮都手写「setBusy(true) → await act(...) → setBusy(false)」，
//     中间任何一条 return 或抛错路径漏了复位，按钮就永久停在「处理中」，界面上没有
//     任何报错，用户只能刷新页面。修法是把置位/复位收进 runAction 这一个出口。
// 二、写操作的结果（G15）：act 的返回值是「失败文案 / null」，调用方不看就等于
//     失败静默。修法是让 runAction 统一把失败交给 report，调用方只负责把 report
//     接到界面上的某处。破坏性操作（放弃流程、退回 S1）额外只允许走两个入口，
//     因为退回 S1 会清空已批准的 scope 与需求文档，不能随手接一个按钮。
//
// 这两条靠自觉都守不住：新加一个按钮、复制一段旧代码，就又是一处手写三件套或
// 一处丢弃返回值。而它坏掉时不会报错，只是某个按钮某天卡住、某次失败没有提示。
// 所以在这里静态拦下：
//   1. setBusy(true) 只允许出现在 runAction 内部；
//   2. act(...) 只允许出现在 runAction / runBusy 的回调里；
//   3. runAction 必须在 finally 里复位，runBusy 必须是它的薄包装；
//   4. act(sessionId, 'cancel', ...) 只能出现在 requestCancel 内部；
//   5. gate('back', 'S1', ...) 只能出现在 requestBackToScope 内部。

const MODES = { code: 0, line: 1, block: 2, single: 3, double: 4, template: 5, regex: 6 }

// 正则字面量与除号在源码里长得一样，只能靠前一个代码字符判断。
const REGEX_PREFIX = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', ';', '+', '-', '*', '%', '<', '>', '~', '^', 'return', 'typeof', 'case', 'in', 'of'])

// codeMask 把源码切成「代码态」与「非代码态」。字符串、模板、注释、正则字面量的内容
// 不参与结构判断——否则注释里写一句 setBusy(true) 就能骗过扫描。
// 同时单独标出注释位：破坏性调用的扫描要看见字符串里的 'cancel'，但看不见注释里的。
function codeMask(source) {
  const mask = new Uint8Array(source.length)
  const comment = new Uint8Array(source.length)
  const templateStack = []
  let mode = MODES.code
  let lastWord = ''
  let word = ''
  let index = 0
  while (index < source.length) {
    const char = source[index]
    if (mode === MODES.line) {
      comment[index] = 1
      if (char === '\n') mode = MODES.code
      index += 1
      continue
    }
    if (mode === MODES.block) {
      comment[index] = 1
      if (char === '*' && source[index + 1] === '/') {
        comment[index + 1] = 1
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
    if (char === '/' && source[index + 1] === '/') {
      mask[index] = 0
      comment[index] = 1
      comment[index + 1] = 1
      mode = MODES.line
      index += 2
      continue
    }
    if (char === '/' && source[index + 1] === '*') {
      mask[index] = 0
      comment[index] = 1
      comment[index + 1] = 1
      mode = MODES.block
      index += 2
      continue
    }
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
  return { code: mask, comment }
}

// 把 mask 为 0 的字符换成空格，得到只保留结构的骨架：字符串与注释的内容不参与匹配。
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

// 定义处（function act(...) / function runAction(...)）不是调用点，靠前一个词认出来。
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

function covers(ranges, call) {
  return ranges.some((range) => call.head > range.start && call.end < range.end)
}

// 破坏性操作只允许从两个入口出去。返回的不只是「不许乱写」，
// 更是「这行代码知道自己在放弃什么」——入口函数里写着后果文案，别处不该重写一遍。
const GUARDED_CALLS = [
  {
    pattern: /act\s*\(\s*sessionId\s*,\s*['"]cancel['"]/g,
    owner: 'requestCancel',
    message: "act(sessionId, 'cancel', ...) 只能出现在 requestCancel 内部：放弃流程是破坏性操作，必须走带二次确认、失败不关框的入口。",
  },
  {
    pattern: /gate\s*\(\s*['"]back['"]\s*,\s*['"]S1['"]/g,
    owner: 'requestBackToScope',
    message: "gate('back', 'S1', ...) 只能出现在 requestBackToScope 内部：退回 S1 会清空已批准的 scope 与需求文档，必须走带二次确认的入口。",
  },
]

// onConfirm 这类属性值在骨架里的范围：从冒号后开始，到同层的逗号或闭合括号为止。
// 骨架里字符串已清空，所以括号配平不会被内容里的括号带偏。
function attributeRanges(skel, name) {
  const ranges = []
  const pattern = new RegExp('\\b' + name + '\\s*:', 'g')
  let match
  while ((match = pattern.exec(skel)) !== null) {
    const start = skel.indexOf(':', match.index) + 1
    let depth = 0
    let index = start
    for (; index < skel.length; index += 1) {
      const char = skel[index]
      if (char === '(' || char === '[' || char === '{') depth += 1
      else if (char === ')' || char === ']' || char === '}') {
        if (depth === 0) break
        depth -= 1
      } else if (char === ',' && depth === 0) break
    }
    ranges.push({ head: match.index, start, end: index })
  }
  return ranges
}

// onConfirm 所在的那个 h(...) 是不是 h(ConfirmButton, {...})：往前找最近的 h(。
function ownerIsConfirmButton(skel, head) {
  const window = skel.slice(Math.max(0, head - 400), head)
  const pattern = /\bh\s*\(/g
  let last = -1
  let match
  while ((match = pattern.exec(window)) !== null) last = match.index
  if (last < 0) return false
  return /^h\s*\(\s*ConfirmButton\b/.test(window.slice(last))
}

// 破坏性操作的入口函数本身也要有人管：把调用点从 onClick 挪到 onConfirm，
// 等于把「一键执行」换成「点两下」，这一步漏了前面两条规则都看不出来。
const GUARDED_ENTRY_CALLS = ['requestCancel', 'requestBackToScope']
function scan(source, label = '<source>') {
  const { code, comment } = codeMask(source)
  const skel = skeleton(source, code)
  const problems = []
  const counts = { act: 0, writes: 0, guarded: 0, confirmed: 0, actLines: [], writeLines: [], guardedLines: [], confirmedLines: [] }

  const runActionBody = functionBody(skel, 'runAction')
  if (!runActionBody) {
    problems.push(label + ':1 找不到 runAction 的定义：忙碌标记与失败提示都必须有唯一出口，否则每个按钮各自管复位与提示。')
    return { problems, counts }
  }
  const actionBody = skel.slice(runActionBody.start, runActionBody.end + 1)
  if (!/\bfinally\b/.test(actionBody) || !/setBusy\s*\(\s*false\s*\)/.test(actionBody)) {
    problems.push(label + ':' + lineOf(source, runActionBody.start) + ' runAction 必须在 finally 里复位 setBusy(false)：抛错路径漏掉复位就会把按钮永久卡在「处理中」。')
  }

  const runBusyBody = functionBody(skel, 'runBusy')
  if (!runBusyBody) {
    problems.push(label + ':1 找不到 runBusy 的定义：它必须保留为 runAction 的薄包装，供调用方自己接错误的场景使用。')
  } else if (!findCalls(skel, 'runAction').some((range) => !isDefinition(skel, range.head) && range.head > runBusyBody.start && range.end < runBusyBody.end)) {
    problems.push(label + ':' + lineOf(source, runBusyBody.start) + ' runBusy 必须是 runAction 的薄包装：直接复制一份置位与复位，两处就会各自漂移。')
  }

  const writes = findCalls(skel, 'setBusy').filter((range) => /\btrue\b/.test(skel.slice(range.start, range.end + 1)))
  counts.writes = writes.length
  counts.writeLines = writes.map((range) => lineOf(source, range.head))
  for (const range of writes) {
    if (range.start > runActionBody.start && range.end < runActionBody.end) continue
    problems.push(label + ':' + lineOf(source, range.head) + ' setBusy(true) 只能出现在 runAction 内部：把整段操作包进 runAction(setBusy, report, async () => { ... })，别手写置位与复位。')
  }

  const runActionCalls = findCalls(skel, 'runAction').filter((range) => !isDefinition(skel, range.head))
  const runBusyCalls = findCalls(skel, 'runBusy').filter((range) => !isDefinition(skel, range.head))
  const actCalls = findCalls(skel, 'act').filter((range) => !isDefinition(skel, range.head))
  counts.act = actCalls.length
  counts.actLines = actCalls.map((call) => lineOf(source, call.head))
  for (const call of actCalls) {
    if (covers(runActionCalls, call) || covers(runBusyCalls, call)) continue
    problems.push(label + ':' + lineOf(source, call.head) + ' act(...) 必须包在 runAction / runBusy 的回调里：直接 await 会漏掉失败路径上的按钮复位与失败提示。')
  }

  // 注释换成空格、其余原样：这样字符串里的 'cancel' 看得见，注释里的看不见。
  const visible = skeleton(source, comment.map((value) => (value ? 0 : 1)))
  for (const rule of GUARDED_CALLS) {
    const ownerBody = functionBody(skel, rule.owner)
    if (!ownerBody) {
      problems.push(label + ':1 找不到 ' + rule.owner + ' 的定义：破坏性操作的入口函数不见了，别处就会各自直接调。')
      continue
    }
    rule.pattern.lastIndex = 0
    let match
    while ((match = rule.pattern.exec(visible)) !== null) {
      counts.guarded += 1
      counts.guardedLines.push(lineOf(source, match.index))
      // 字符串里写一段「示范代码」不该被当成调用点。
      if (!code[match.index]) continue
      if (match.index > ownerBody.start && match.index < ownerBody.end) continue
      problems.push(label + ':' + lineOf(source, match.index) + ' ' + rule.message)
    }
  }

  const onConfirms = attributeRanges(skel, 'onConfirm')
  for (const name of GUARDED_ENTRY_CALLS) {
    const calls = findCalls(skel, name).filter((range) => !isDefinition(skel, range.head))
    counts.confirmed += calls.length
    for (const call of calls) {
      counts.confirmedLines.push(lineOf(source, call.head))
      const host = onConfirms.find((range) => call.head > range.start && call.end < range.end)
      if (!host) {
        problems.push(label + ':' + lineOf(source, call.head) + ' ' + name + '(...) 只能出现在 ConfirmButton 的 onConfirm 里：单击即发等于一键清空已批准的 scope 与需求文档，中间必须隔一次「确认」。')
        continue
      }
      if (!ownerIsConfirmButton(skel, host.head)) {
        problems.push(label + ':' + lineOf(source, call.head) + ' ' + name + '(...) 必须挂在 h(ConfirmButton, { onConfirm: ... }) 上：别的组件没有确认态，接了就是单击即发。')
      }
    }
  }

  return { problems, counts }
}

const SELF_TESTS = [
  ['合规写法不报错', [
    'async function runAction(setBusy, report, fn) {',
    '  setBusy(true)',
    '  try {',
    '    const failure = await fn()',
    '    if (!failure) return true',
    '    if (typeof report === "function") report(failure)',
    '    return false',
    '  } finally { setBusy(false) }',
    '}',
    'function runBusy(setBusy, fn) { return runAction(setBusy, null, fn) }',
    'function requestCancel(sessionId, setBusy, report) {',
    '  return runAction(setBusy, report, () => act(sessionId, "cancel", { reason: "用户放弃" }))',
    '}',
    'function requestBackToScope(view, gate) {',
    '  return gate("back", "S1", { trigger: "user" })',
    '}',
    'async function go() { await runAction(setBusy, setError, async () => act(s, "gate", {})) }',
  ].join('\n'), []],
  ['手写置位与裸 act 都会被抓到', [
    'async function runAction(setBusy, report, fn) {',
    '  setBusy(true)',
    '  try { return await fn() } finally { setBusy(false) }',
    '}',
    'function runBusy(setBusy, fn) { return runAction(setBusy, null, fn) }',
    'function requestCancel(sessionId, setBusy, report) {',
    '  return runAction(setBusy, report, () => act(sessionId, "cancel", {}))',
    '}',
    'function requestBackToScope(view, gate) { return gate("back", "S1", {}) }',
    'async function go() { setBusy(true); await act(s, "gate", {}); setBusy(false) }',
  ].join('\n'), ['setBusy(true) 只能出现在 runAction 内部', 'act(...) 必须包在 runAction / runBusy 的回调里']],
  ['runAction 缺 finally 会被抓到', [
    'async function runAction(setBusy, report, fn) {',
    '  setBusy(true)',
    '  const value = await fn()',
    '  setBusy(false)',
    '  return value',
    '}',
    'function runBusy(setBusy, fn) { return runAction(setBusy, null, fn) }',
    'function requestCancel(sessionId, setBusy, report) {',
    '  return runAction(setBusy, report, () => act(sessionId, "cancel", {}))',
    '}',
    'function requestBackToScope(view, gate) { return gate("back", "S1", {}) }',
  ].join('\n'), ['必须在 finally 里复位']],
  ['runBusy 自己复制一份置位复位会被抓到', [
    'async function runAction(setBusy, report, fn) {',
    '  setBusy(true)',
    '  try { return await fn() } finally { setBusy(false) }',
    '}',
    'async function runBusy(setBusy, fn) {',
    '  setBusy(true)',
    '  try { return await fn() } finally { setBusy(false) }',
    '}',
    'function requestCancel(sessionId, setBusy, report) {',
    '  return runAction(setBusy, report, () => act(sessionId, "cancel", {}))',
    '}',
    'function requestBackToScope(view, gate) { return gate("back", "S1", {}) }',
  ].join('\n'), ['runBusy 必须是 runAction 的薄包装', 'setBusy(true) 只能出现在 runAction 内部']],
  ['破坏性操作绕开入口会被抓到', [
    'async function runAction(setBusy, report, fn) {',
    '  setBusy(true)',
    '  try { return await fn() } finally { setBusy(false) }',
    '}',
    'function runBusy(setBusy, fn) { return runAction(setBusy, null, fn) }',
    'function requestCancel(sessionId, setBusy, report) {',
    '  return runAction(setBusy, report, () => act(sessionId, "cancel", {}))',
    '}',
    'function requestBackToScope(view, gate) { return gate("back", "S1", {}) }',
    'async function go() {',
    '  await runAction(setBusy, setError, () => act(sessionId, "cancel", {}))',
    '  await gate("back", "S1", { trigger: "user" })',
    '}',
  ].join('\n'), ['只能出现在 requestCancel 内部', '只能出现在 requestBackToScope 内部']],
  ['入口调用没挂在确认按钮上会被抓到', [
    'async function runAction(setBusy, report, fn) {',
    '  setBusy(true)',
    '  try { return await fn() } finally { setBusy(false) }',
    '}',
    'function runBusy(setBusy, fn) { return runAction(setBusy, null, fn) }',
    'function requestCancel(sessionId, setBusy, report) {',
    '  return runAction(setBusy, report, () => act(sessionId, "cancel", {}))',
    '}',
    'function requestBackToScope(view, gate) { return gate("back", "S1", {}) }',
    'function Panel() {',
    '  return h(ConfirmButton, { onConfirm: () => requestBackToScope(view, gate) })',
    '}',
    'function Bad() {',
    '  return h(Btn, { onClick: () => requestBackToScope(view, gate) })',
    '}',
  ].join('\n'), ['只能出现在 ConfirmButton 的 onConfirm 里']],
  ['注释与字符串里的写法不算数', [
    'async function runAction(setBusy, report, fn) {',
    '  setBusy(true)',
    '  try { return await fn() } finally { setBusy(false) }',
    '}',
    'function runBusy(setBusy, fn) { return runAction(setBusy, null, fn) }',
    'function requestCancel(sessionId, setBusy, report) {',
    '  return runAction(setBusy, report, () => act(sessionId, "cancel", {}))',
    '}',
    'function requestBackToScope(view, gate) { return gate("back", "S1", {}) }',
    '// 旧代码是 setBusy(true) 然后 await act(...) 再 setBusy(false)',
    '// 也不要写 act(sessionId, "cancel", {}) 或 gate("back", "S1", {})',
    'const note = "setBusy(true); await act(s, 1, {}); act(sessionId, \'cancel\', {})"',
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
    console.error('写操作契约自检的元验证失败：' + failures.length + ' 处。')
    return 1
  }
  console.log('写操作契约自检的元验证通过：' + SELF_TESTS.length + ' 个样例。')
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
    console.error('写操作契约自检失败：' + problems.length + ' 处。')
    return 1
  }
  if (list) {
    console.log('act 调用行：' + counts.actLines.join(', '))
    console.log('setBusy(true) 行：' + counts.writeLines.join(', '))
    console.log('破坏性入口行：' + counts.guardedLines.join(', '))
    console.log('入口调用行：' + counts.confirmedLines.join(', '))
  }
  console.log('写操作契约自检通过：' + counts.act + ' 处 act 调用全部在 runAction / runBusy 内，' + counts.writes + ' 处 setBusy(true) 只有 runAction 一个出口，' + counts.guarded + ' 处破坏性调用全部走两个入口，' + counts.confirmed + ' 处入口调用全部挂在确认按钮上。')
  return 0
}

process.exitCode = main(process.argv.slice(2))
