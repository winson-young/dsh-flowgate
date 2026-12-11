import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '6f27383faab88fbba1a22fd3a3a644ff9e3bb5422d6a329482d9f62925e67079'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

// 接受只含固定调用骨架、简单绑定和静态参数的转发程序。
//
// 解析失败时不能只回一个 null：守卫拿着布尔值只能对调用方说「不行」，
// 被拒的 Agent 就得逐条试写法（G66）。所以每条失败路径都带诊断码与偏移量，
// 由 explainToolForwarding 交给守卫渲染成「第几行第几列、哪种写法、怎么改」。
// 诊断码是封闭集合；语法错误始终带位置和具体原因。
const MAX_SOURCE_LENGTH = 128 * 1024
const MAX_CALLS = 128
const MAX_JSON_DEPTH = 64
const TRIVIA = /(?:\s+|\/\/[^\r\n\u2028\u2029]*|\/\*[^]*?\*\/)+/y
const CALL = /tools\.([A-Za-z_][A-Za-z0-9_]*)\(/y
const AWAIT_LINE = /return[^\S\r\n\u2028\u2029]+await\s+/y
const AWAIT = /await\s+/y
const LINE_BREAK = /[\r\n\u2028\u2029]/u
const INLINE_SPACE = /[^\S\r\n\u2028\u2029]+/y
const IDENT_START = /[A-Za-z_$]/u
const IDENTIFIER = /[A-Za-z_$][A-Za-z0-9_$]*(?![\p{ID_Continue}$\u200c\u200d\\])/uy
const UNSUPPORTED_KEY = /[\p{ID_Start}\\]/uy
const RETURN = /return(?![\p{ID_Continue}$\u200c\u200d\\])/uy
const CONST = /const(?![\p{ID_Continue}$\u200c\u200d\\])/uy
const JSON_SPACE = /[ \t\r\n]+/y
const JSON_NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y
const BACKTICK = String.fromCharCode(96)
// 严格模式保留字与宿主提供的调用入口不能作为绑定使用。
const RESERVED_BINDINGS = new Set([
  'arguments', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
  'delete', 'do', 'else', 'enum', 'eval', 'export', 'extends', 'false', 'finally', 'for', 'function',
  'if', 'implements', 'import', 'in', 'instanceof', 'interface', 'let', 'new', 'null', 'package',
  'private', 'protected', 'public', 'return', 'static', 'super', 'switch', 'this', 'throw', 'true',
  'try', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'tools', 'Promise', 'inspect',
])

// 每种失败的一句话解释与改法。文案只描述这一类写法错在哪，不猜具体内容。
const DIAGNOSIS = {
  'source-not-text': { reason: 'code 参数不是字符串。', fix: '把转发语句作为字符串传进 code。' },
  'source-too-long': { reason: '转发源码超过 128 KB。', fix: '拆成几次调用，或先把大块内容写进文件再读取。' },
  'empty-source': { reason: 'code 是空的。', fix: '写一条 await tools.<工具名>({...})。' },
  'not-a-forwarding-statement': {
    reason: '开头不是有效的转发语句，或前面还有别的语句。',
    fix: '使用 await、const 名称 = await 或 return await 开始转发。',
  },
  'return-not-await': {
    reason: 'return 与 await 不在同一行，或中间夹了注释。',
    fix: '在 return 后同一行写 await 调用或已绑定的标识符或数组，中间不要夹注释。',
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
  'single-quote-key': { reason: '单引号键只支持原样字符，转义后的键必须用双引号。', fix: '需要转义时写成双引号键。' },
  'unquoted-key': { reason: '这种键必须带双引号。', fix: '直接写 ASCII 标识符，或用双引号写完整键名。' },
  'template-literal': {
    reason: '参数里不能出现模板字符串（反引号）。',
    fix: '改用双引号，换行写成 \\n 这两个字符。',
  },
  'newline-in-string': { reason: 'JSON 字符串里不能有真实换行。', fix: '把换行写成 \\n 这两个字符。' },
  'json-unbalanced': { reason: '括号或引号没有配平。', fix: '检查这一处附近的 { } [ ] " 是否成对。' },
  'json-too-deep': { reason: 'JSON 嵌套超过 64 层。', fix: '减少嵌套层级。' },
  'json-number': { reason: '数字超出可表示范围，会被解析成 Infinity。', fix: '改成有限数值，或改用字符串表示。' },
  'proto-key': { reason: '参数里不能有 __proto__ 键。', fix: '换一个普通的键名。' },
  'duplicate-key': { reason: '同一对象中出现了重复的键。', fix: '每个键只写一次。' },
  'json-syntax': { reason: '参数不符合静态字面量语法。', fix: '值需为 JSON 字面量，对象键使用 ASCII 标识符或双引号，不写注释。' },
  'missing-close-paren': { reason: '调用没有闭合的右括号。', fix: '在参数对象后面补上 )。' },
  'promise-all-shape': {
    reason: 'Promise.all 的形状不完整。',
    fix: '写成 return await Promise.all([tools.a({...}), tools.b({...})])，方括号和圆括号都要闭合。',
  },
  'trailing-code': { reason: '转发语句后面还有别的代码。', fix: '多条 await 语句之间写分号，return 放在最后。' },
  'invalid-binding': { reason: 'const 绑定无效、重名或使用了保留名称。', fix: '使用 const 新名称 = await ...，名称应为一个普通 ASCII 标识符。' },
  'return-not-bound': { reason: 'return 只能引用已绑定的标识符，或由它们组成的数组。', fix: '先用 const 名称 = await ... 绑定结果，再在最后 return 名称或 [名称, ...]。' },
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

  function jsonWhitespace() {
    take(JSON_SPACE)
  }

  let argsStart = 0

  function jsonSyntax(at, detail, fromJsonParse = false) {
    if (!fromJsonParse) {
      // 旧的严格 JSON 写法继续展示引擎错误，但仅在引擎指向同一处时使用。
      try {
        JSON.parse(source.slice(argsStart))
      } catch (error) {
        const message = String(error?.message ?? '')
        const match = /position (\d+)/u.exec(message)
        if (match && argsStart + Number(match[1]) === at) detail = message
      }
    }
    fail('json-syntax', at, detail)
  }

  function checkJsonClose(expected) {
    const char = source[pos]
    if (char === undefined) fail('json-unbalanced', Math.max(0, source.length - 1), '对象没有闭合')
    if ((char === '}' || char === ']') && char !== expected) fail('json-unbalanced', pos, char)
    if (char === BACKTICK) fail('template-literal', pos)
  }

  function jsonString() {
    const start = pos++
    while (pos < source.length) {
      const char = source[pos++]
      if (LINE_BREAK.test(char)) fail('newline-in-string', pos - 1)
      if (char === '\\') {
        if (LINE_BREAK.test(source[pos] ?? '')) fail('newline-in-string', pos)
        pos += 1
      } else if (char === '"') {
        try {
          return JSON.parse(source.slice(start, pos))
        } catch (error) {
          const detail = String(error?.message ?? '')
          const match = /position (\d+)/u.exec(detail)
          jsonSyntax(start + (match ? Number(match[1]) : 0), detail, true)
        }
      }
    }
    fail('json-unbalanced', Math.max(0, source.length - 1), '对象没有闭合')
  }

  function singleQuotedKey() {
    const start = ++pos
    while (pos < source.length) {
      const char = source[pos++]
      if (char === "'") return source.slice(start, pos - 1)
      if (char === '\\') fail('single-quote-key', pos - 1)
      if (LINE_BREAK.test(char)) fail('newline-in-string', pos - 1)
      if (char.charCodeAt(0) < 0x20) jsonSyntax(pos - 1, '对象键中不能出现未转义的控制字符。')
    }
    fail('json-unbalanced', Math.max(0, source.length - 1), '对象没有闭合')
  }

  function jsonValue(depth, close) {
    checkJsonClose(close)
    const char = source[pos]
    if (char === '{' || char === '[') {
      if (depth >= MAX_JSON_DEPTH) fail('json-too-deep', pos)
      return char === '{' ? jsonObject(depth + 1) : jsonArray(depth + 1)
    }
    if (char === '"') return jsonString()
    if (literal('true')) return true
    if (literal('false')) return false
    if (literal('null')) return null
    const at = pos
    const match = take(JSON_NUMBER)
    if (!match) jsonSyntax(at, '此处需要 JSON 字面量。')
    const value = Number(match[0])
    if (!Number.isFinite(value)) fail('json-number', at)
    return value
  }

  function jsonObject(depth) {
    const entries = []
    const keys = new Set()
    pos += 1
    jsonWhitespace()
    while (!literal('}')) {
      checkJsonClose('}')
      const at = pos
      const char = source[pos]
      let key
      if (char === '"') key = jsonString()
      else if (char === "'") key = singleQuotedKey()
      else key = take(IDENTIFIER)?.[0]
      if (key === undefined) {
        if (take(UNSUPPORTED_KEY)) fail('unquoted-key', at)
        jsonSyntax(at, '此处需要静态对象键。')
      }
      // 双引号键已解码。比较真正的属性名，覆盖 Unicode 转义和不同引号写法。
      if (key === '__proto__') fail('proto-key', at)
      if (keys.has(key)) fail('duplicate-key', at)
      keys.add(key)
      jsonWhitespace()
      checkJsonClose('}')
      if (!literal(':')) jsonSyntax(pos, '对象键后需要冒号。')
      jsonWhitespace()
      entries.push([key, jsonValue(depth, '}')])
      jsonWhitespace()
      if (literal('}')) break
      checkJsonClose('}')
      if (!literal(',')) jsonSyntax(pos, '对象属性后需要逗号或右花括号。')
      jsonWhitespace()
    }
    return Object.fromEntries(entries)
  }

  function jsonArray(depth) {
    const values = []
    pos += 1
    jsonWhitespace()
    while (!literal(']')) {
      values.push(jsonValue(depth, ']'))
      jsonWhitespace()
      if (literal(']')) break
      checkJsonClose(']')
      if (!literal(',')) jsonSyntax(pos, '数组元素后需要逗号或右方括号。')
      jsonWhitespace()
    }
    return values
  }

  const calls = []
  const offsets = []
  const steps = []
  const bindings = new Set()

  function call() {
    const at = pos
    if (calls.length >= MAX_CALLS) fail('too-many-calls', at)
    const match = take(CALL)
    if (!match) {
      if (IDENT_START.test(source[pos] ?? '')) fail('missing-tools-prefix', at)
      fail('not-a-tool-call', at)
    }
    if (match[1] === 'run_code') fail('forwarding-run-code', at)
    trivia()
    if (source[pos] !== '{') argsDenial(pos)
    argsStart = pos
    const args = jsonObject(1)
    trivia()
    if (!literal(')')) fail('missing-close-paren', pos)
    const entry = { name: match[1], args }
    calls.push(entry)
    offsets.push(at)
    return entry
  }

  function step() {
    if (!literal('Promise.all(')) return { parallel: false, calls: [call()] }
    trivia()
    if (!literal('[')) fail('promise-all-shape', pos)
    trivia()
    const batch = []
    do {
      batch.push(call())
      trivia()
      if (!literal(',')) break
      trivia()
      if (source[pos] === ']') break
    } while (true)
    if (!literal(']')) fail('promise-all-shape', pos)
    trivia()
    if (!literal(')')) fail('promise-all-shape', pos)
    return { parallel: true, calls: batch }
  }

  function boundIdentifier() {
    const at = pos
    const name = take(IDENTIFIER)?.[0]
    if (!bindings.has(name)) fail('return-not-bound', at)
  }

  function boundReturn() {
    if (!literal('[')) {
      boundIdentifier()
      return
    }
    trivia()
    while (!literal(']')) {
      boundIdentifier()
      trivia()
      if (literal(']')) break
      if (!literal(',')) fail('return-not-bound', pos)
      trivia()
    }
  }

  trivia()
  if (pos >= source.length) fail('empty-source', 0)
  let statementCount = 0
  let firstShape
  while (pos < source.length) {
    const head = pos
    let shape
    let returning = false
    if (take(AWAIT_LINE)) {
      returning = true
      const batch = step()
      steps.push(batch)
      shape = batch.parallel ? 'legacy-parallel' : 'regular-single'
    } else if (take(RETURN)) {
      // 换行触发 JS 自动分号插入，注释间隔继续沿用原来的拒绝诊断。
      take(INLINE_SPACE)
      if (LINE_BREAK.test(source[pos] ?? '') || source[pos] === '/' || !steps.length) {
        fail('return-not-await', pos)
      }
      boundReturn()
      returning = true
      shape = 'bound-return'
    } else {
      let binding
      if (take(CONST)) {
        trivia()
        const at = pos
        binding = take(IDENTIFIER)?.[0]
        if (!binding || RESERVED_BINDINGS.has(binding) || bindings.has(binding)) fail('invalid-binding', at)
        trivia()
        if (!literal('=')) fail('invalid-binding', pos)
        trivia()
      }
      if (!take(AWAIT)) fail(statementCount ? 'trailing-code' : 'not-a-forwarding-statement', head)
      const batch = step()
      steps.push(batch)
      if (binding) bindings.add(binding)
      shape = !binding && !batch.parallel ? 'regular-single' : 'await'
    }
    if (statementCount === 0) firstShape = shape
    statementCount += 1
    trivia()
    const semicolon = literal(';')
    trivia()
    if (pos === source.length) break
    if (returning || !semicolon) fail('trailing-code', pos)
  }

  // steps 只记录有调用的 await。offsets 与扁平 calls 一一对应，指向 tools. 的 UTF-16 偏移。
  const parallel = steps.length === 1 && steps[0].parallel
  return {
    parallel,
    calls,
    steps,
    offsets,
    regularSingle: statementCount === 1 && firstShape === 'regular-single',
    legacyParallel: statementCount === 1 && firstShape === 'legacy-parallel',
  }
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
