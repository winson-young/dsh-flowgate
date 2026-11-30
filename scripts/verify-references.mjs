#!/usr/bin/env node
/**
 * 引用完整性校验：抓「调用了一个既没导入、也没在本文件声明、也不是全局内置的名字」。
 *
 * 守的是什么
 *   一个名字出现在调用位置（名字紧跟左括号），但它在本文件里既没有 import 绑定，也没有
 *   function / class / const / let / var / 形参 / catch / for-of 之类的声明。这种代码能过
 *   语法检查、能过大部分测试，只在真正走到那一行时抛 ReferenceError；如果外面有 try/catch，
 *   它还会被包装成一句看不懂的业务错误。
 *
 * 为什么需要
 *   真实事故：函数被搬到 service 实例上之后，lib/routes.js 的 setGateWaitMinutes 分支仍写成
 *   裸函数名 setWorkspaceGateWaitMinutes(...)。这个名字既不在该文件的 import 里，文件内也
 *   没有定义，真实实现是 lib/index.js 里 service 的方法。用户点按钮只得到
 *   「setWorkspaceGateWaitMinutes is not defined」，而测试照常全绿——因为测试直接调用
 *   service 方法，从不走那条路由分支。
 *   这类缺陷的共同点是：静态可判定，但没有任何工具会去看它。语法检查只看语法，单测只覆盖
 *   走过的路径，评审靠人眼。本脚本把「这个名字在本文件里有没有出处」变成退出码。
 *
 * 判定方式
 *   1. 模块清单来自 lib/runtime.js 的 HOST_MODULES，不在脚本里另抄一份（抄一份的下场是拆
 *      模块时忘了改这里，检查变成假通过）。
 *   2. 先做词法剥离：注释、字符串、正则字面量、模板字符串的静态部分全部换成空格，只留代码；
 *      模板里的插值表达式部分照常参与扫描。剥离在字符状态机上做，不靠逐行正则，所以正则
 *      字面量里的引号不会把后文吞进字符串态。
 *   3. 收集已定义标识符：import 绑定（default / namespace / as 别名）、function / class
 *      声明、const / let / var（含对象与数组解构）、函数与箭头函数形参（含解构、默认值、
 *      rest）、catch 形参、for-of / for-in 的声明绑定。
 *   4. 在剥离后的文本上找「名字 紧跟 左括号」，排除属性访问（点号后、可选链后）、关键字、
 *      JS 全局内置，以及 function 名字 / class 名字 / 对象与类的方法定义这类声明位。
 *
 * 不覆盖的边界（这些情况本脚本不会报，也不该被当成「已检查」）
 *   - 动态代码：eval(...) 与 new Function(...) 里拼出来的字符串不解析。
 *   - with 语句：它把名字解析推迟到运行时对象上，静态无从判断（本项目也不用它）。
 *   - 裸引用：只查「名字 + 左括号」的调用形态。typeof foo、[foo]、{ foo } 这类不带括号的
 *     引用不在范围内。
 *   - 属性访问：service.foo() 不查——方法在不在那个对象上属于运行时契约。
 *   - 作用域与提升：不判断同名遮蔽、TDZ、块级作用域；只回答「这个名字在本文件里有没有出处」。
 *   - 跨文件 re-export 链：import 绑定名即视为已定义，不再追它最终指向哪里。
 *   - 宿主或 globalThis 上临时挂的全局：只认一份显式白名单，白名单外的自定义全局会被当成
 *     未定义（需要时加进 GLOBALS，并说明为什么它是全局）。
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = resolve(here, '..')
const LIB_DIR = 'lib'
const MANIFEST_FILE = 'runtime.js'
const BACKTICK = String.fromCharCode(96)
const DOLLAR_BRACE = '$' + '{'

/** 语言关键字与上下文关键字：它们不会作为调用名出现，出现也不该算未定义。 */
const KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
  'debugger', 'default', 'delete', 'do', 'else', 'export', 'extends', 'finally',
  'for', 'from', 'function', 'get', 'if', 'import', 'in', 'instanceof', 'let',
  'new', 'of', 'return', 'set', 'static', 'super', 'switch', 'this', 'throw',
  'try', 'typeof', 'var', 'void', 'while', 'with', 'yield',
])

/** 控制流关键字：它们的括号是条件，不是形参列表。 */
const CONTROL_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'with', 'catch'])

/** 这些关键字后面出现斜杠时，斜杠是正则字面量的开头，不是除号。 */
const REGEX_KEYWORDS = new Set([
  'await', 'case', 'default', 'delete', 'do', 'else', 'in', 'instanceof', 'new',
  'of', 'return', 'throw', 'typeof', 'void', 'yield',
])

/** JS 语言内置与 Node / Web 平台共有的全局。只认这一份显式清单。 */
const GLOBALS = new Set([
  // 语言内置构造器
  'Object', 'Function', 'Boolean', 'Symbol', 'Number', 'BigInt', 'String', 'Array',
  'Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef', 'FinalizationRegistry',
  'Date', 'RegExp', 'Promise', 'Proxy', 'Reflect', 'Intl',
  'ArrayBuffer', 'SharedArrayBuffer', 'DataView',
  'Uint8Array', 'Uint8ClampedArray', 'Uint16Array', 'Uint32Array',
  'Int8Array', 'Int16Array', 'Int32Array',
  'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array',
  'Math', 'JSON', 'Atomics',
  // 错误类型
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError',
  'EvalError', 'URIError', 'AggregateError',
  // 语言级函数与值
  'isNaN', 'isFinite', 'parseInt', 'parseFloat', 'encodeURI', 'encodeURIComponent',
  'decodeURI', 'decodeURIComponent', 'escape', 'unescape', 'eval', 'structuredClone',
  'globalThis', 'undefined', 'NaN', 'Infinity', 'arguments',
  // 宿主与 Web 平台（Node 20+ 与浏览器共有的那部分）
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate',
  'clearImmediate', 'queueMicrotask', 'process', 'Buffer', 'console',
  'fetch', 'Request', 'Response', 'Headers', 'FormData', 'Blob', 'File',
  'URL', 'URLSearchParams', 'URLPattern',
  'AbortController', 'AbortSignal',
  'TextEncoder', 'TextDecoder', 'atob', 'btoa', 'crypto', 'performance',
  'Event', 'EventTarget', 'CustomEvent', 'MessageChannel', 'MessagePort',
  'BroadcastChannel', 'WebSocket', 'EventSource', 'navigator',
])

const ID_START = /[\p{ID_Start}$_]/u
const ID_CONTINUE = /[\p{ID_Continue}$\u200c\u200d]/u

function isAsciiIdStart(code) {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 36 || code === 95
}

function isAsciiIdContinue(code) {
  return isAsciiIdStart(code) || (code >= 48 && code <= 57)
}

function isIdStart(code, ch) {
  if (isAsciiIdStart(code)) return true
  return code > 127 && ID_START.test(ch)
}

function isIdContinue(code, ch) {
  if (isAsciiIdContinue(code)) return true
  return code > 127 && ID_CONTINUE.test(ch)
}

/**
 * 词法剥离：返回 mask，mask[i] === 1 表示第 i 个字符是代码。
 * 注释、字符串、正则字面量、模板字符串的静态部分都是 0；模板插值里的表达式是 1。
 */
function lex(source) {
  const length = source.length
  const mask = new Uint8Array(length)
  const stack = []
  let mode = 'code'
  let prev = 'op'
  let i = 0
  while (i < length) {
    const ch = source[i]
    const code = source.charCodeAt(i)
    if (mode === 'template') {
      if (ch === '\\') { i += 2; continue }
      if (ch === BACKTICK) { stack.pop(); mode = 'code'; prev = 'value'; i += 1; continue }
      if (ch === '$' && source[i + 1] === '{') {
        stack.push({ kind: 'expr', braces: 0 })
        mode = 'code'
        prev = 'op'
        i += 2
        continue
      }
      i += 1
      continue
    }
    if (ch === '/' && source[i + 1] === '/') {
      i += 2
      while (i < length && source[i] !== '\n') i += 1
      continue
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2
      while (i < length && !(source[i] === '*' && source[i + 1] === '/')) i += 1
      i += 2
      continue
    }
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\v' || code === 0xa0 || code === 0xfeff) {
      i += 1
      continue
    }
    if (ch === "'" || ch === '"') {
      const quote = ch
      i += 1
      while (i < length) {
        const current = source[i]
        if (current === '\\') { i += 2; continue }
        if (current === quote) { i += 1; break }
        if (current === '\n') break
        i += 1
      }
      prev = 'value'
      continue
    }
    if (ch === BACKTICK) {
      stack.push({ kind: 'template' })
      mode = 'template'
      i += 1
      continue
    }
    if (ch === '/') {
      if (prev !== 'value') {
        i += 1
        let inClass = false
        while (i < length) {
          const current = source[i]
          if (current === '\\') { i += 2; continue }
          if (current === '[') { inClass = true; i += 1; continue }
          if (current === ']') { inClass = false; i += 1; continue }
          if (current === '/' && !inClass) { i += 1; break }
          if (current === '\n') break
          i += 1
        }
        while (i < length && /[a-z]/i.test(source[i])) i += 1
        prev = 'value'
        continue
      }
      mask[i] = 1
      prev = 'op'
      i += 1
      continue
    }
    if (isIdStart(code, ch)) {
      const start = i
      i += 1
      while (i < length && isIdContinue(source.charCodeAt(i), source[i])) i += 1
      for (let k = start; k < i; k += 1) mask[k] = 1
      const word = source.slice(start, i)
      prev = REGEX_KEYWORDS.has(word) ? 'op' : 'value'
      continue
    }
    if (code >= 48 && code <= 57) {
      const start = i
      i += 1
      while (i < length) {
        const next = source.charCodeAt(i)
        if (isAsciiIdContinue(next)) { i += 1; continue }
        if (source[i] === '.' && i + 1 < length && source.charCodeAt(i + 1) >= 48 && source.charCodeAt(i + 1) <= 57) {
          i += 1
          continue
        }
        break
      }
      for (let k = start; k < i; k += 1) mask[k] = 1
      prev = 'value'
      continue
    }
    if (ch === '{') {
      const top = stack[stack.length - 1]
      if (top && top.kind === 'expr') top.braces += 1
      mask[i] = 1
      prev = 'op'
      i += 1
      continue
    }
    if (ch === '}') {
      const top = stack[stack.length - 1]
      if (top && top.kind === 'expr') {
        if (top.braces === 0) {
          stack.pop()
          mode = 'template'
          i += 1
          continue
        }
        top.braces -= 1
      }
      mask[i] = 1
      prev = 'value'
      i += 1
      continue
    }
    mask[i] = 1
    prev = ch === ')' || ch === ']' ? 'value' : 'op'
    i += 1
  }
  return mask
}

/** 把非代码字符换成空格，保留换行，行号因此不会漂。 */
function strip(source, mask) {
  const parts = new Array(source.length)
  for (let i = 0; i < source.length; i += 1) {
    if (mask[i]) parts[i] = source[i]
    else parts[i] = source[i] === '\n' ? '\n' : ' '
  }
  return parts.join('')
}

function skipSpace(text, i) {
  while (i < text.length && /\s/.test(text[i])) i += 1
  return i
}

function previousNonSpace(text, index) {
  let i = index
  while (i >= 0 && /\s/.test(text[i])) i -= 1
  return i >= 0 ? text[i] : ''
}

function readWord(text, i) {
  if (i < 0 || i >= text.length) return { value: '', end: i }
  if (!isIdStart(text.charCodeAt(i), text[i])) return { value: '', end: i }
  const start = i
  i += 1
  while (i < text.length && isIdContinue(text.charCodeAt(i), text[i])) i += 1
  return { value: text.slice(start, i), end: i }
}

function previousToken(text, index) {
  let i = index - 1
  while (i >= 0 && /\s/.test(text[i])) i -= 1
  if (i < 0) return { value: '', start: -1 }
  const end = i + 1
  if (isIdContinue(text.charCodeAt(i), text[i])) {
    while (i >= 0 && isIdContinue(text.charCodeAt(i), text[i])) i -= 1
    return { value: text.slice(i + 1, end), start: i + 1 }
  }
  return { value: text[i], start: i }
}

function lineOf(source, index) {
  let line = 1
  const limit = Math.min(index, source.length)
  for (let i = 0; i < limit; i += 1) if (source[i] === '\n') line += 1
  return line
}

/** 预计算每个左括号对应的右括号位置，避免逐个调用点重新配对。 */
function matchParens(text) {
  const match = new Int32Array(text.length).fill(-1)
  const stack = []
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '(') stack.push(i)
    else if (ch === ')') {
      const open = stack.pop()
      if (open !== undefined) { match[open] = i; match[i] = open }
    }
  }
  return match
}

function skipBalanced(text, index, open, close) {
  let depth = 0
  let i = index
  while (i < text.length) {
    if (text[i] === open) depth += 1
    else if (text[i] === close) {
      depth -= 1
      if (depth === 0) return i + 1
    }
    i += 1
  }
  return i
}

const CONTINUATION_END = '+-*/%=&|^!~?:<>.,('
const CONTINUATION_START = '.?:+-*/%=&|^<>'

/**
 * 跳过一段表达式，停在深度 0 的逗号、分号、右括号，或一条看起来已经结束的换行上。
 * 换行处用 ASI 的两个常见信号判断是否续行：上一行以运算符结尾，或下一行以点号/运算符开头。
 */
function skipExpression(text, index) {
  let i = index
  let depth = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '(' || ch === '[' || ch === '{') { depth += 1; i += 1; continue }
    if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0) return i
      depth -= 1
      i += 1
      continue
    }
    if (depth === 0) {
      if (ch === ',' || ch === ';') return i
      if (ch === '\n') {
        const prevChar = previousNonSpace(text, i - 1)
        const nextIndex = skipSpace(text, i + 1)
        const nextChar = nextIndex < text.length ? text[nextIndex] : ''
        if (prevChar !== '' && CONTINUATION_END.indexOf(prevChar) >= 0) { i += 1; continue }
        if (nextChar !== '' && CONTINUATION_START.indexOf(nextChar) >= 0) { i += 1; continue }
        return i
      }
    }
    i += 1
  }
  return i
}

/** 解析一个绑定模式：标识符、对象解构、数组解构。 */
function parsePattern(text, index) {
  const ch = text[index]
  if (ch === '{') return parseObjectPattern(text, index)
  if (ch === '[') return parseArrayPattern(text, index)
  const word = readWord(text, index)
  if (!word.value) return null
  return { names: [word.value], end: word.end }
}

function parseObjectPattern(text, open) {
  const names = []
  let i = open + 1
  while (i < text.length) {
    i = skipSpace(text, i)
    if (i >= text.length) break
    if (text[i] === '}') { i += 1; break }
    if (text[i] === ',') { i += 1; continue }
    if (text.startsWith('...', i)) {
      i = skipSpace(text, i + 3)
      const pattern = parsePattern(text, i)
      if (!pattern) break
      for (const name of pattern.names) names.push(name)
      i = pattern.end
    } else if (text[i] === '[') {
      i = skipBalanced(text, i, '[', ']')
      i = skipSpace(text, i)
      if (text[i] !== ':') break
      i = skipSpace(text, i + 1)
      const pattern = parsePattern(text, i)
      if (!pattern) break
      for (const name of pattern.names) names.push(name)
      i = pattern.end
    } else if (text[i] === ':') {
      i = skipSpace(text, i + 1)
      const pattern = parsePattern(text, i)
      if (!pattern) break
      for (const name of pattern.names) names.push(name)
      i = pattern.end
    } else {
      const key = readWord(text, i)
      if (!key.value) break
      const afterKey = skipSpace(text, key.end)
      if (text[afterKey] === ':') {
        i = skipSpace(text, afterKey + 1)
        const pattern = parsePattern(text, i)
        if (!pattern) break
        for (const name of pattern.names) names.push(name)
        i = pattern.end
      } else {
        names.push(key.value)
        i = afterKey
      }
    }
    i = skipSpace(text, i)
    if (text[i] === '=') i = skipExpression(text, i + 1)
    i = skipSpace(text, i)
    if (text[i] === ',') { i += 1; continue }
    if (text[i] === '}') { i += 1; break }
    break
  }
  return { names, end: i }
}

function parseArrayPattern(text, open) {
  const names = []
  let i = open + 1
  while (i < text.length) {
    i = skipSpace(text, i)
    if (i >= text.length) break
    if (text[i] === ']') { i += 1; break }
    if (text[i] === ',') { i += 1; continue }
    if (text.startsWith('...', i)) i = skipSpace(text, i + 3)
    const pattern = parsePattern(text, i)
    if (!pattern) break
    for (const name of pattern.names) names.push(name)
    i = pattern.end
    i = skipSpace(text, i)
    if (text[i] === '=') i = skipExpression(text, i + 1)
    i = skipSpace(text, i)
    if (text[i] === ',') { i += 1; continue }
    if (text[i] === ']') { i += 1; break }
    break
  }
  return { names, end: i }
}

/** const / let / var 的声明列表：每个声明符的绑定名，initializer 里的名字不算。 */
function parseDeclarationList(text, from) {
  const names = []
  let i = from
  while (i < text.length) {
    i = skipSpace(text, i)
    if (i >= text.length) break
    if (text[i] === ';') break
    if (text[i] === ',') { i += 1; continue }
    const pattern = parsePattern(text, i)
    if (!pattern) break
    for (const name of pattern.names) names.push(name)
    i = skipSpace(text, pattern.end)
    if (text[i] === '=') i = skipExpression(text, i + 1)
    i = skipSpace(text, i)
    if (text[i] === ',') { i += 1; continue }
    break
  }
  return { names, end: i }
}

/** 形参列表：名字、解构、默认值、rest 都算绑定。 */
function parseBindingList(text, from, to) {
  const names = []
  let i = from
  while (i < to) {
    i = skipSpace(text, i)
    if (i >= to) break
    if (text[i] === ',') { i += 1; continue }
    if (text[i] === ')' || text[i] === ']' || text[i] === '}') break
    if (text.startsWith('...', i)) i = skipSpace(text, i + 3)
    const pattern = parsePattern(text, i)
    if (!pattern) break
    for (const name of pattern.names) names.push(name)
    i = pattern.end
    i = skipSpace(text, i)
    if (text[i] === '=') i = skipExpression(text, i + 1)
    i = skipSpace(text, i)
    if (text[i] === ',') { i += 1; continue }
    break
  }
  return names
}

/** import 绑定名：a / a as b / * as ns / default, { a } / default, * as ns。 */
function parseImportAt(text, index) {
  let i = skipSpace(text, index + 6)
  if (i >= text.length) return null
  if (text[i] === '(' || text[i] === '.') return null
  const names = []
  if (text[i] === '{') {
    const close = skipBalanced(text, i, '{', '}')
    for (const part of text.slice(i + 1, close - 1).split(',')) {
      const name = bindingNameOf(part)
      if (name) names.push(name)
    }
    i = skipSpace(text, close)
  } else if (text[i] === '*') {
    i = skipSpace(text, i + 1)
    const asWord = readWord(text, i)
    if (asWord.value !== 'as') return null
    i = skipSpace(text, asWord.end)
    const namespace = readWord(text, i)
    if (!namespace.value) return null
    names.push(namespace.value)
    i = skipSpace(text, namespace.end)
  } else {
    const first = readWord(text, i)
    if (!first.value) return null
    names.push(first.value)
    i = skipSpace(text, first.end)
    if (text[i] === ',') {
      i = skipSpace(text, i + 1)
      if (text[i] === '{') {
        const close = skipBalanced(text, i, '{', '}')
        for (const part of text.slice(i + 1, close - 1).split(',')) {
          const name = bindingNameOf(part)
          if (name) names.push(name)
        }
        i = skipSpace(text, close)
      } else if (text[i] === '*') {
        i = skipSpace(text, i + 1)
        const asWord = readWord(text, i)
        if (asWord.value !== 'as') return null
        i = skipSpace(text, asWord.end)
        const namespace = readWord(text, i)
        if (!namespace.value) return null
        names.push(namespace.value)
        i = skipSpace(text, namespace.end)
      } else {
        return null
      }
    }
  }
  const fromWord = readWord(text, i)
  if (fromWord.value !== 'from') return null
  return names
}

function bindingNameOf(part) {
  const trimmed = part.trim()
  if (!trimmed) return null
  const aliased = /\bas\s+([A-Za-z_$][\w$]*)\s*$/.exec(trimmed)
  if (aliased) return aliased[1]
  const plain = /^([A-Za-z_$][\w$]*)$/.exec(trimmed)
  return plain ? plain[1] : null
}

/** 形参：function 声明、箭头函数、对象与类的方法、catch 子句。 */
function collectParameters(text, names) {
  const parens = matchParens(text)
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== '(') continue
    const close = parens[i]
    if (close < 0) continue
    const after = skipSpace(text, close + 1)
    const isArrow = text.startsWith('=>', after)
    const before = previousToken(text, i)
    if (isArrow || before.value === 'catch') {
      for (const name of parseBindingList(text, i + 1, close)) names.add(name)
      continue
    }
    let isFunction = before.value === 'function'
    if (!isFunction) {
      const beforeBefore = previousToken(text, before.start)
      if (beforeBefore.value === 'function') isFunction = true
      else if (beforeBefore.value === '*') {
        const beforeStar = previousToken(text, beforeBefore.start)
        if (beforeStar.value === 'function') isFunction = true
      }
    }
    if (isFunction) {
      for (const name of parseBindingList(text, i + 1, close)) names.add(name)
      continue
    }
    if (text[after] !== '{') continue
    if (CONTROL_KEYWORDS.has(before.value)) continue
    if (before.value === 'await' && previousToken(text, before.start).value === 'for') continue
    for (const name of parseBindingList(text, i + 1, close)) names.add(name)
  }
}

/** 收集一个文件里所有「有出处」的标识符。 */
function collectDefinitions(text) {
  const names = new Set()
  const importPattern = /\bimport\b/g
  let matched
  while ((matched = importPattern.exec(text)) !== null) {
    const parsed = parseImportAt(text, matched.index)
    if (parsed) for (const name of parsed) names.add(name)
  }
  const functionPattern = /\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/g
  while ((matched = functionPattern.exec(text)) !== null) names.add(matched[1])
  const classPattern = /\bclass\s+(?!extends\b)([A-Za-z_$][\w$]*)/g
  while ((matched = classPattern.exec(text)) !== null) names.add(matched[1])
  const declarationPattern = /\b(?:const|let|var)\b/g
  while ((matched = declarationPattern.exec(text)) !== null) {
    const parsed = parseDeclarationList(text, matched.index + matched[0].length)
    for (const name of parsed.names) names.add(name)
  }
  collectParameters(text, names)
  const singleArrow = /\b([A-Za-z_$][\w$]*)\s*=>/g
  while ((matched = singleArrow.exec(text)) !== null) names.add(matched[1])
  return names
}

/**
 * 扫描一段源码：返回核验过的调用点数量，以及其中「既没导入、也没声明、也不是全局内置」的名字。
 * 自检与真实扫描走同一条路径，自检通过才说明真实扫描的判定是真的在判定。
 */
export function scanSource(source, file = '<source>') {
  const mask = lex(source)
  const text = strip(source, mask)
  const defined = collectDefinitions(text)
  const parens = matchParens(text)
  const problems = []
  let calls = 0
  const callPattern = /\b([A-Za-z_$][\w$]*)\s*\(/g
  let matched
  while ((matched = callPattern.exec(text)) !== null) {
    const name = matched[1]
    const start = matched.index
    if (KEYWORDS.has(name) || GLOBALS.has(name)) continue
    if (previousNonSpace(text, start - 1) === '.') continue
    const open = start + matched[0].length - 1
    const close = parens[open]
    if (close >= 0) {
      const after = skipSpace(text, close + 1)
      if (text[after] === '{') continue
    }
    const before = previousToken(text, start)
    if (before.value === 'function') continue
    if (before.value === '*' && previousToken(text, before.start).value === 'function') continue
    calls += 1
    if (defined.has(name)) continue
    problems.push({ file, line: lineOf(source, start), name })
  }
  return { calls, problems }
}

/**
 * 「同一个动作只能有一个出口」的检查。
 *
 * 一次请求原来有三个出口（轮询、写动作、面板），每个出口各自决定要不要设期限、
 * 要不要读正文、读不到正文算什么。改一个漏两个，缺陷就藏在漏掉的那条路径里。
 * 收敛成 fetchJson 之后，唯一还会被写回裸调用的地方就是「新加一条请求时顺手 fetch」——
 * 那正是这类缺陷的复发点，所以用静态检查把它堵住：这个文件里对 fetch 的调用
 * 只能出现在指定的那个函数体内。
 *
 * 只查裸调用：`globalThis.fetch(...)` 这种属性访问不查——那是另一个名字，一眼能看出来。
 */
const EXIT_GUARDS = {
  'client.js': [
    {
      callee: 'fetch',
      owner: 'fetchJson',
      hint: '一次请求只能走 fetchJson：它把发起、读正文、解析圈在同一次截止时间里',
    },
  ],
}

/** 找到 `function name(...) { ... }` 的函数体区间（含大括号）。text 必须已经词法剥离。 */
function functionBodyRange(text, name) {
  const pattern = new RegExp('\\bfunction\\s+\\*?\\s*' + name + '\\s*\\(', 'g')
  const matched = pattern.exec(text)
  if (!matched) return null
  const open = text.indexOf('{', matched.index + matched[0].length - 1)
  if (open < 0) return null
  let depth = 0
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1
    else if (text[i] === '}') {
      depth -= 1
      if (depth === 0) return { start: open, end: i }
    }
  }
  return null
}

/**
 * 扫描一个文件里的受限调用：返回查到的调用点数量，以及落在允许范围之外的调用。
 * 与 scanSource 一样，自检与真实扫描走同一条路径。
 */
export function scanExits(source, file, guards) {
  const mask = lex(source)
  const text = strip(source, mask)
  const problems = []
  let checked = 0
  for (const guard of guards || []) {
    const body = functionBodyRange(text, guard.owner)
    const pattern = new RegExp('\\b' + guard.callee + '\\s*\\(', 'g')
    let matched
    while ((matched = pattern.exec(text)) !== null) {
      const start = matched.index
      // 属性访问（`obj.fetch(...)`）不查：那不是这个函数名。
      if (previousNonSpace(text, start - 1) === '.') continue
      checked += 1
      if (body && start > body.start && start < body.end) continue
      problems.push({ file: 'lib/' + file, line: lineOf(source, start), callee: guard.callee, hint: guard.hint })
    }
  }
  return { checked, problems }
}

const EXIT_SELF_TESTS = [
  ['出口函数体内的调用放行', 'async function fetchJson(u) {\n  const res = await fetch(u)\n  return res\n}', []],
  ['出口函数体外的裸调用被抓到', 'async function fetchJson(u) {\n  return fetch(u)\n}\nawait fetch(u)', ['fetch']],
  ['没有出口函数时全部算违规', 'await fetch(u)', ['fetch']],
  ['属性访问不算裸调用', 'async function fetchJson(u) {\n  return globalThis.fetch(u)\n}', []],
  ['可选链属性不算裸调用', 'const a = globalThis?.fetch(u)', []],
  ['注释里的调用不查', '// await fetch(u)\nasync function fetchJson(u) { return 1 }', []],
  ['字符串里的调用不查', "const s = 'await fetch(u)'\nasync function fetchJson(u) { return 1 }", []],
  ['嵌套函数里的调用仍在范围内', 'async function fetchJson(u) {\n  const run = () => fetch(u)\n  return run\n}', []],
  ['嵌套函数在出口之外照报', 'async function fetchJson(u) { return 1 }\nconst run = () => fetch(u)', ['fetch']],
  ['不 await 的裸调用也算', 'async function fetchJson(u) { return 1 }\nvoid fetch(u)', ['fetch']],
]

const SELF_TESTS = [
  ['裸调用被抓到', 'fooBarBaz()', ['fooBarBaz']],
  ['属性访问不查', 'service.fooBarBaz()', []],
  ['可选链属性不查', 'service?.fooBarBaz()', []],
  ['行注释里的调用不查', '// fooBarBaz()\nconst a = 1', []],
  ['块注释里的调用不查', '/* fooBarBaz() */\nconst a = 1', []],
  ['单引号字符串不查', "const s = 'fooBarBaz()'", []],
  ['双引号字符串不查', 'const s = "fooBarBaz()"', []],
  ['模板静态部分不查', 'const s = ' + BACKTICK + 'fooBarBaz()' + BACKTICK, []],
  ['模板表达式照常扫描', 'const s = ' + BACKTICK + DOLLAR_BRACE + 'fooBarBaz()}' + BACKTICK, ['fooBarBaz']],
  ['嵌套模板表达式照常扫描', 'const s = ' + BACKTICK + 'a' + DOLLAR_BRACE + BACKTICK + 'b' + DOLLAR_BRACE + 'fooBarBaz()}' + BACKTICK + '}' + BACKTICK, ['fooBarBaz']],
  ['正则字面量不查', 'const re = /fooBarBaz\\(\\)/', []],
  ['正则里的引号不吞后文', "const re = /['\"]/\nfooBarBaz()", ['fooBarBaz']],
  ['除号不吞后文', 'const a = b / c\nfooBarBaz()', ['fooBarBaz']],
  ['命名导入算已定义', "import { fooBarBaz } from './x.js'\nfooBarBaz()", []],
  ['默认导入算已定义', "import fooBarBaz from './x.js'\nfooBarBaz()", []],
  ['命名空间导入算已定义', "import * as fooBarBaz from './x.js'\nfooBarBaz()", []],
  ['as 别名算已定义', "import { a as fooBarBaz } from './x.js'\nfooBarBaz()", []],
  ['默认导入加命名导入', "import fooBarBaz, { a } from './x.js'\nfooBarBaz()", []],
  ['多行导入', "import {\n  a,\n  fooBarBaz,\n} from './x.js'\nfooBarBaz()", []],
  ['function 声明算已定义', 'function fooBarBaz() {}\nfooBarBaz()', []],
  ['生成器声明算已定义', 'function* fooBarBaz() {}\nfooBarBaz()', []],
  ['class 声明算已定义', 'class FooBarBaz {}\nnew FooBarBaz()', []],
  ['const 箭头函数算已定义', 'const fooBarBaz = () => 1\nfooBarBaz()', []],
  ['let 声明算已定义', 'let fooBarBaz = 1\nfooBarBaz()', []],
  ['var 声明算已定义', 'var fooBarBaz = 1\nfooBarBaz()', []],
  ['对象解构算已定义', 'const { fooBarBaz } = obj\nfooBarBaz()', []],
  ['解构重命名算已定义', 'const { a: fooBarBaz } = obj\nfooBarBaz()', []],
  ['数组解构算已定义', 'const [fooBarBaz] = arr\nfooBarBaz()', []],
  ['嵌套解构算已定义', 'const { a: [fooBarBaz] } = obj\nfooBarBaz()', []],
  ['函数形参算已定义', 'function f(fooBarBaz) { fooBarBaz() }', []],
  ['箭头函数形参算已定义', 'const f = (fooBarBaz) => fooBarBaz()', []],
  ['单参数箭头形参算已定义', 'const f = fooBarBaz => fooBarBaz()', []],
  ['解构形参算已定义', 'const f = ({ fooBarBaz }) => fooBarBaz()', []],
  ['catch 形参算已定义', 'try {} catch (fooBarBaz) { fooBarBaz() }', []],
  ['for-of 声明绑定算已定义', 'for (const fooBarBaz of list) fooBarBaz()', []],
  ['对象方法定义不是调用', 'const o = { fooBarBaz() {} }', []],
  ['类方法定义不是调用', 'class A { fooBarBaz() {} }', []],
  ['全局内置不查', 'Math.max(1, 2)', []],
  ['初始化表达式里的裸调用照报', 'const a = fooBarBaz(1)', ['fooBarBaz']],
  ['默认值里的裸调用照报', 'function f(a = fooBarBaz()) {}', ['fooBarBaz']],
  ['解构默认值里的裸调用照报', 'const { a = fooBarBaz() } = obj', ['fooBarBaz']],
  ['定义与裸调用混在一起', 'function fooBarBaz() {}\nfooBarBaz()\nquxQuux()', ['quxQuux']],
  ['多行调用照报', 'fooBarBaz(\n  1,\n)', ['fooBarBaz']],
  ['未定义的构造函数照报', 'new FooBarBaz()', ['FooBarBaz']],
]

function selfTest() {
  const failures = []
  for (const [title, source, expected] of SELF_TESTS) {
    const { problems } = scanSource(source, '<self-test>')
    const names = problems.map((problem) => problem.name)
    if (names.length !== expected.length || names.some((name, index) => name !== expected[index])) {
      failures.push(title + '：期望 [' + expected.join(', ') + ']，实际 [' + names.join(', ') + ']')
    }
  }
  const lineProbe = scanSource('const a = 1\n\nfooBarBaz()', '<self-test>')
  if (lineProbe.problems.length !== 1 || lineProbe.problems[0].line !== 3) {
    failures.push('行号：期望第 3 行 1 处，实际 ' + lineProbe.problems.map((problem) => problem.line).join(', '))
  }
  for (const [title, source, expected] of EXIT_SELF_TESTS) {
    const { problems } = scanExits(source, '<self-test>', EXIT_GUARDS['client.js'])
    const names = problems.map((problem) => problem.callee)
    if (names.length !== expected.length || names.some((name, index) => name !== expected[index])) {
      failures.push('出口检查 · ' + title + '：期望 [' + expected.join(', ') + ']，实际 [' + names.join(', ') + ']')
    }
  }
  const total = SELF_TESTS.length + EXIT_SELF_TESTS.length + 1
  if (failures.length) {
    for (const failure of failures) console.error('  FAIL ' + failure)
    console.error('references self-test failed (' + failures.length + ' / ' + total + ' cases).')
    return 1
  }
  console.log('references self-test passed (' + total + ' cases).')
  return 0
}

/** 从 lib/runtime.js 的源码里抓 HOST_MODULES，作为模块清单的唯一出处。 */
function hostModulesOf(runtimeSource) {
  const matched = /export const HOST_MODULES = Object\.freeze\(\[([\s\S]*?)\]\)/.exec(runtimeSource)
  if (!matched) return null
  return [...matched[1].matchAll(/'([a-z0-9-]+\.js)'/g)].map((item) => item[1])
}

function main(argv) {
  let root = DEFAULT_ROOT
  let runSelfTest = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--self-test') runSelfTest = true
    else if (arg === '--root' && argv[index + 1] && !argv[index + 1].startsWith('--')) {
      root = resolve(argv[index + 1])
      index += 1
    } else {
      console.error('Usage: node scripts/verify-references.mjs [--root path] [--self-test]')
      return 2
    }
  }
  if (runSelfTest) return selfTest()
  let runtimeSource
  try {
    runtimeSource = readFileSync(join(root, LIB_DIR, MANIFEST_FILE), 'utf8')
  } catch {
    console.error('读不到 ' + LIB_DIR + '/' + MANIFEST_FILE + '，无法确定要扫哪些模块。')
    return 1
  }
  const hostModules = hostModulesOf(runtimeSource)
  if (!hostModules || !hostModules.length) {
    console.error(LIB_DIR + '/' + MANIFEST_FILE + ' 里找不到 HOST_MODULES，无法确定要扫哪些模块。')
    return 1
  }
  const problems = []
  let calls = 0
  let scanned = 0
  for (const name of hostModules) {
    let source
    try {
      source = readFileSync(join(root, LIB_DIR, name), 'utf8')
    } catch {
      console.error('HOST_MODULES 登记了 ' + name + '，但 lib/ 里读不到这个文件。')
      return 1
    }
    const result = scanSource(source, LIB_DIR + '/' + name)
    calls += result.calls
    scanned += 1
    for (const problem of result.problems) problems.push(problem)
  }
  if (!calls) {
    console.error('扫了 ' + scanned + ' 个模块却没有找到任何调用点，判定不可信。')
    return 1
  }
  const exitProblems = []
  let exitChecked = 0
  for (const [file, guards] of Object.entries(EXIT_GUARDS)) {
    let source
    try {
      source = readFileSync(join(root, LIB_DIR, file), 'utf8')
    } catch {
      console.error('出口检查读不到 ' + LIB_DIR + '/' + file + '。')
      return 1
    }
    const result = scanExits(source, file, guards)
    exitChecked += result.checked
    for (const problem of result.problems) exitProblems.push(problem)
  }
  if (!exitChecked) {
    console.error('出口检查一个调用点都没找到，判定不可信（检查本身可能已经失效）。')
    return 1
  }
  if (exitProblems.length) {
    for (const problem of exitProblems) {
      console.error('  FAIL ' + problem.file + ':' + problem.line + ' ' + problem.callee + ' 绕过了唯一出口——' + problem.hint)
    }
    console.error('request exits failed: ' + exitProblems.length + ' bypass(es).')
    return 1
  }
  if (problems.length) {
    for (const problem of problems) {
      console.error('  FAIL ' + problem.file + ':' + problem.line + ' ' + problem.name + ' 既没有导入、也没有在本文件声明，也不是全局内置')
    }
    const files = new Set(problems.map((problem) => problem.file))
    console.error('references failed: ' + problems.length + ' undefined call(s) in ' + files.size + ' file(s).')
    return 1
  }
  console.log('references verified (' + scanned + ' files, ' + calls + ' calls).')
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2))
}
