import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = 'a9562300f2600e6304b149d5c1d0378111609b02696bcbf10002b170a413da95'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

// 接受完整的转发语句，语法只包含固定的调用骨架与 JSON 对象参数。
//
// 解析失败时不能只回一个 null：守卫拿着布尔值只能对调用方说「不行」，
// 被拒的 Agent 就得逐条试写法（G66）。所以每条失败路径都带诊断码与偏移量，
// 由 explainToolForwarding 交给守卫渲染成「第几行第几列、哪种写法、怎么改」。
// 诊断码是封闭集合；兜底分支（json-syntax）始终带位置与 JSON.parse 的原文。
const MAX_SOURCE_LENGTH = 128 * 1024
const MAX_CALLS = 128
const MAX_JSON_DEPTH = 64
const TRIVIA = /(?:\s+|\/\/[^\r\n\u2028\u2029]*|\/\*[^]*?\*\/)+/y
const CALL = /tools\.([A-Za-z_][A-Za-z0-9_]*)\(/y
const AWAIT_LINE = /return[^\S\r\n\u2028\u2029]+await\s+/y
const AWAIT = /await\s+/y
const LINE_BREAK = /[\r\n\u2028\u2029]/u
const IDENT_START = /[A-Za-z_$]/u
const SPACE = /\s/u

// 每种失败的一句话解释与改法。文案只描述这一类写法错在哪，不猜具体内容。
const DIAGNOSIS = {
  'source-not-text': { reason: 'code 参数不是字符串。', fix: '把转发语句作为字符串传进 code。' },
  'source-too-long': { reason: '转发源码超过 128 KB。', fix: '拆成几次调用，或先把大块内容写进文件再读取。' },
  'empty-source': { reason: 'code 是空的。', fix: '写一条 await tools.<工具名>({...})。' },
  'not-a-forwarding-statement': {
    reason: '开头不是 await 或 return await，前面还有别的语句。',
    fix: 'code 里只放一条转发语句，前面不要有赋值、声明、import 或其它调用。',
  },
  'return-not-await': {
    reason: 'return 与 await 不在同一行，或中间夹了注释。',
    fix: '写成 return await tools.<工具名>({...})，中间不留注释和换行。',
  },
  'missing-tools-prefix': { reason: '调用没写 tools. 前缀。', fix: '补上前缀：await tools.<工具名>({...})。' },
  'not-a-tool-call': {
    reason: '这里不是一个 tools.<工具名>(...) 调用。',
    fix: '只调用已登记的工具，参数写成括号里的 JSON 对象。',
  },
  'forwarding-run-code': { reason: 'run_code 不能转发 run_code。', fix: '把内部那段代码直接写在这一层，或改用具体工具。' },
  'args-not-object': {
    reason: '参数位置不是一个 JSON 对象字面量。',
    fix: '参数必须是 {...}，不能是变量、数组、字符串或用反引号拼出来的内容。',
  },
  'single-quote-key': { reason: 'JSON 的键必须用双引号。', fix: '把 \'键\' 改成 "键"。' },
  'unquoted-key': { reason: 'JSON 的键必须带双引号。', fix: '把 键: 改成 "键":。' },
  'template-literal': {
    reason: '参数里不能出现模板字符串（反引号）。',
    fix: '改用双引号，换行写成 \\n 这两个字符。',
  },
  'newline-in-string': { reason: 'JSON 字符串里不能有真实换行。', fix: '把换行写成 \\n 这两个字符。' },
  'json-unbalanced': { reason: '括号或引号没有配平。', fix: '检查这一处附近的 { } [ ] " 是否成对。' },
  'json-too-deep': { reason: 'JSON 嵌套超过 64 层。', fix: '减少嵌套层级。' },
  'json-number': { reason: '数字超出可表示范围，会被解析成 Infinity。', fix: '改成有限数值，或改用字符串表示。' },
  'proto-key': { reason: '参数里不能有 __proto__ 键。', fix: '换一个普通的键名。' },
  'json-syntax': { reason: '这一段不是合法 JSON。', fix: '键用双引号、不写注释、不留尾逗号；字符串里的换行要写成 \\n。' },
  'missing-close-paren': { reason: '调用没有闭合的右括号。', fix: '在参数对象后面补上 )。' },
  'promise-all-shape': {
    reason: 'Promise.all 的形状不完整。',
    fix: '写成 return await Promise.all([tools.a({...}), tools.b({...})])，方括号和圆括号都要闭合。',
  },
  'trailing-code': { reason: '转发语句后面还有别的代码。', fix: 'code 里只留这一条语句；多步操作分成几次 run_code。' },
  'too-many-calls': { reason: '一次转发超过 128 个调用。', fix: '拆成几次 run_code。' },
}

class ForwardingFailure extends Error {
  constructor(code, offset, detail = '') {
    super(code)
    this.name = 'ForwardingFailure'
    this.code = code
    this.offset = Math.max(0, Number(offset) || 0)
    this.detail = detail
  }
}

function fail(code, offset, detail = '') {
  throw new ForwardingFailure(code, offset, detail)
}

function parsePlan(source) {
  if (typeof source !== 'string') fail('source-not-text', 0)
  if (source.length > MAX_SOURCE_LENGTH) fail('source-too-long', 0)

  let pos = 0

  function take(pattern) {
    pattern.lastIndex = pos
    const match = pattern.exec(source)
    if (match) pos = pattern.lastIndex
    return match
  }

  function literal(text) {
    if (!source.startsWith(text, pos)) return false
    pos += text.length
    return true
  }

  function trivia() {
    take(TRIVIA)
  }

  function argsDenial(at) {
    const char = source[at]
    if (char === undefined) fail('args-not-object', at, '（缺少参数对象）')
    fail('args-not-object', at, char === ' ' ? '' : char)
  }

  // 从 { 起扫到配对的 }，再交给 JSON.parse 做真正的语法判定。
  // 扫描期只认三种结构性问题：键没用双引号、字符串里有真实换行、括号不配平。
  function jsonObject() {
    const start = pos
    if (source[pos] !== '{') argsDenial(start)
    pos += 1
    const stack = [{ close: '}', expectKey: true }]
    let string = false
    while (pos < source.length) {
      const at = pos
      const char = source[pos]
      const top = stack[stack.length - 1]
      if (string) {
        if (char === '\\') {
          pos += 2
          continue
        }
        if (char === '"') {
          string = false
          pos += 1
          continue
        }
        if (LINE_BREAK.test(char)) fail('newline-in-string', at)
        pos += 1
        continue
      }
      if (top && top.expectKey) {
        if (SPACE.test(char)) {
          pos += 1
          continue
        }
        if (char === '"') {
          string = true
          top.expectKey = false
          pos += 1
          continue
        }
        if (char === '}') {
          // 空对象，交给下面的闭合分支处理。
        } else if (char === "'") {
          fail('single-quote-key', at)
        } else if (char === '`') {
          fail('template-literal', at)
        } else if (IDENT_START.test(char)) {
          fail('unquoted-key', at)
        }
      }
      if (char === '"') {
        string = true
        pos += 1
        continue
      }
      if (char === '`') fail('template-literal', at)
      if (char === '{') {
        pos += 1
        stack.push({ close: '}', expectKey: true })
        if (stack.length > MAX_JSON_DEPTH) fail('json-too-deep', at)
        continue
      }
      if (char === '[') {
        pos += 1
        stack.push({ close: ']', expectKey: false })
        if (stack.length > MAX_JSON_DEPTH) fail('json-too-deep', at)
        continue
      }
      if (char === '}' || char === ']') {
        if (top?.close !== char) fail('json-unbalanced', at, char)
        stack.pop()
        pos += 1
        if (!stack.length) return fromSlice(start, pos)
        continue
      }
      if (char === ',') {
        pos += 1
        const current = stack[stack.length - 1]
        if (current?.close === '}') current.expectKey = true
        continue
      }
      pos += 1
    }
    fail('json-unbalanced', Math.max(0, Math.min(pos, source.length - 1)), '对象没有闭合')
  }

  function fromSlice(start, end) {
    const slice = source.slice(start, end)
    try {
      return JSON.parse(slice, (key, value) => {
        if (key === '__proto__') fail('proto-key', start)
        if (typeof value === 'number' && !Number.isFinite(value)) fail('json-number', start)
        return value
      })
    } catch (error) {
      if (error instanceof ForwardingFailure) throw error
      const message = String(error?.message ?? '')
      const match = /position (\d+)/u.exec(message)
      fail('json-syntax', start + (match ? Number(match[1]) : 0), message)
    }
  }

  function call() {
    const at = pos
    const match = take(CALL)
    if (!match) {
      if (IDENT_START.test(source[pos] ?? '')) fail('missing-tools-prefix', at)
      fail('not-a-tool-call', at)
    }
    if (match[1] === 'run_code') fail('forwarding-run-code', at)
    trivia()
    const args = jsonObject()
    trivia()
    if (!literal(')')) fail('missing-close-paren', pos)
    return { name: match[1], args }
  }

  trivia()
  if (pos >= source.length) fail('empty-source', 0)
  const head = pos
  const returned = Boolean(take(AWAIT_LINE))
  if (!returned && !take(AWAIT)) {
    if (/^return\b/u.test(source.slice(head))) {
      // 指向 return 之后第一个让 AWAIT_LINE 失败的位置：注释、换行或别的 token。
      let cursor = head
      while (cursor < source.length && SPACE.test(source[cursor])) cursor += 1
      cursor += 'return'.length
      while (cursor < source.length && SPACE.test(source[cursor]) && !LINE_BREAK.test(source[cursor])) cursor += 1
      fail('return-not-await', cursor)
    }
    fail('not-a-forwarding-statement', head)
  }
  const parallel = returned && literal('Promise.all(')
  if (parallel) {
    trivia()
    if (!literal('[')) fail('promise-all-shape', pos)
  }
  const calls = []
  do {
    if (calls.length >= MAX_CALLS) fail('too-many-calls', pos)
    trivia()
    calls.push(call())
    trivia()
    if (!parallel || !literal(',')) break
    trivia()
    if (source[pos] === ']') break
  } while (true)
  if (parallel) {
    if (!literal(']')) fail('promise-all-shape', pos)
    trivia()
    if (!literal(')')) fail('promise-all-shape', pos)
    trivia()
  }
  literal(';')
  trivia()
  if (pos !== source.length) fail('trailing-code', pos)
  return { parallel, calls }
}

// 把偏移量换算成「第几行第几列 + 那一行原文 + 插入符该落在哪一列」。
// 行太长时只截一段窗口，但插入符位置跟着一起平移，保证指的还是同一个字符。
function locate(source, offset) {
  const text = typeof source === 'string' ? source : ''
  const at = Math.min(Math.max(0, offset), text.length)
  const before = text.slice(0, at)
  const lines = before.split(/\r\n|[\r\n\u2028\u2029]/u)
  const line = lines.length
  const lineStart = before.length - lines[lines.length - 1].length
  const tail = text.slice(at)
  const breakAt = LINE_BREAK.exec(tail)
  const lineEnd = breakAt ? at + breakAt.index : text.length
  const raw = text.slice(lineStart, lineEnd)
  const column = at - lineStart + 1
  const LIMIT = 96
  let from = 0
  if (raw.length > LIMIT) {
    from = Math.max(0, Math.min(column - 1 - Math.floor(LIMIT / 2), raw.length - LIMIT))
  }
  return {
    line,
    column,
    text: raw.slice(from, from + LIMIT),
    caret: Math.max(0, Math.min(column - 1 - from, LIMIT)),
    truncated: from > 0,
  }
}

export function explainToolForwarding(source) {
  try {
    return { ok: true, plan: parsePlan(source) }
  } catch (error) {
    if (!(error instanceof ForwardingFailure)) throw error
    const diagnosis = DIAGNOSIS[error.code] ?? DIAGNOSIS['json-syntax']
    return {
      ok: false,
      error: {
        code: error.code,
        offset: error.offset,
        detail: error.detail,
        reason: diagnosis.reason,
        fix: diagnosis.fix,
        at: locate(source, error.offset),
      },
    }
  }
}

export function parseToolForwarding(source) {
  const report = explainToolForwarding(source)
  return report.ok ? report.plan : null
}
