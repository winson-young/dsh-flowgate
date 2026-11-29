#!/usr/bin/env node
/**
 * 事件名登记表自检（G30）。
 *
 * 审计流水里的事件名以前只是写侧散落的字符串：功能删掉之后写侧没了，读侧还留着
 * 查不到出处的历史记录（shell.granted / write.declared / scope.reopened）。
 * lib/events.js 的 EVENT_TABLE 是唯一登记处，本脚本把两边的偏差变成退出码：
 *
 *   正向：appendEvent(...) 的第三参数是字符串字面量时，名字必须已登记且仍是 active。
 *   反向：登记为 active 的名字必须至少有一个写入点；登记为 retired 的名字不得再被写。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = resolve(here, '..')
const LIB_DIR = 'lib'
const TABLE_FILE = 'events.js'

/** 把注释抹成空格、字符串原样留下：注释里的 appendEvent( 不该被当成写入点。 */
export function stripComments(source) {
  let out = ''
  let i = 0
  let state = 'code'
  while (i < source.length) {
    const c = source[i]
    const d = source[i + 1]
    if (state === 'code') {
      if (c === '/' && d === '/') { state = 'line'; out += '  '; i += 2; continue }
      if (c === '/' && d === '*') { state = 'block'; out += '  '; i += 2; continue }
      if (c === "'" || c === '"' || c === '`') { state = c; out += c; i += 1; continue }
      out += c; i += 1; continue
    }
    if (state === 'line') {
      if (c === '\n') { state = 'code'; out += c; i += 1; continue }
      out += ' '; i += 1; continue
    }
    if (state === 'block') {
      if (c === '*' && d === '/') { state = 'code'; out += '  '; i += 2; continue }
      out += c === '\n' ? '\n' : ' '; i += 1; continue
    }
    // 字符串态：转义字符连下一个字符一起吞掉，避免 \' 提前结束。
    if (c === '\\') { out += c + (source[i + 1] ?? ''); i += 2; continue }
    if (c === state) { state = 'code'; out += c; i += 1; continue }
    out += c; i += 1
  }
  return out
}

/** 从 openIndex 处的 '(' 起切分实参，括号内的逗号不算分隔符。 */
export function callArguments(source, openIndex) {
  const args = []
  let depth = 0
  let current = ''
  let quote = ''
  for (let i = openIndex; i < source.length; i += 1) {
    const c = source[i]
    if (quote) {
      current += c
      if (c === '\\') { current += source[i + 1] ?? ''; i += 1; continue }
      if (c === quote) quote = ''
      continue
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; current += c; continue }
    if (c === '(' || c === '[' || c === '{') { depth += 1; current += c; continue }
    if (c === ')' || c === ']' || c === '}') {
      depth -= 1
      if (depth === 0) { args.push(current.trim()); return args }
      current += c; continue
    }
    if (c === ',' && depth === 1) { args.push(current.trim()); current = ''; continue }
    current += c
  }
  return args
}

const LITERAL = /^'([^']*)'$|^"([^"]*)"$|^`([^`]*)`$/

/** 参数文本若整个是字符串字面量，返回其中的名字；否则返回空串。 */
export function literalOf(text) {
  const matched = LITERAL.exec(String(text).trim())
  if (!matched) return ''
  return matched[1] ?? matched[2] ?? matched[3] ?? ''
}

/** 一个源文件里的写入点：字面量名字（带行号）+ 引用到的 EVENT 键。 */
export function scanWrites(source) {
  const text = stripComments(source)
  const literals = []
  const keys = new Set()
  const call = /appendEvent\s*\(/g
  let matched
  while ((matched = call.exec(text))) {
    const open = text.indexOf('(', matched.index)
    if (open < 0) continue
    const args = callArguments(text, open)
    const name = literalOf(args[2] ?? '')
    if (name) literals.push({ name, at: text.slice(0, matched.index).split('\n').length })
  }
  const key = /EVENT\.([A-Za-z][A-Za-z0-9_]*)/g
  while ((matched = key.exec(text))) keys.add(matched[1])
  return { literals, keys }
}

function valueOf(argv, flag) {
  const index = argv.indexOf(flag)
  return index >= 0 ? argv[index + 1] : undefined
}

function selfTest() {
  const cases = [
    ['注释里的调用不算写入点', () => scanWrites("// appendEvent(cwd, flow, 'ghost.event', {})\nconst a = 1\n").literals.length === 0],
    ['字符串里的斜杠不会被当成注释', () => {
      const { literals } = scanWrites("appendEvent(cwd, flow, 'shell.allowed', { command: 'a//b' })\n")
      return literals.length === 1 && literals[0].name === 'shell.allowed'
    }],
    ['嵌套对象里的逗号不切参数', () => {
      const args = callArguments('f(cwd, flow, EVENT.a, { a: 1, b: { c: 2 } })', 1)
      return args.length === 4 && args[2] === 'EVENT.a' && args[3] === '{ a: 1, b: { c: 2 } }'
    }],
    ['EVENT 键会被收集', () => scanWrites('appendEvent(cwd, flow, EVENT.shell_allowed, {})\n').keys.has('shell_allowed')],
    ['双引号与模板字符串字面量都能识别', () => literalOf('\"a.b\"') === 'a.b' && literalOf('`c.d`') === 'c.d'],
  ]
  const failed = cases.filter(([, run]) => {
    try { return !run() } catch { return true }
  })
  if (failed.length) {
    for (const [name] of failed) console.error('自检用例失败：' + name)
    return 1
  }
  console.log('事件名自检通过：' + cases.length + ' 个用例。')
  return 0
}

export async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--self-test')) return selfTest()
  const root = valueOf(argv, '--root') ?? DEFAULT_ROOT
  const table = await import(pathToFileURL(join(root, LIB_DIR, TABLE_FILE)).href)
  const { EVENT_TABLE, EVENT_ACTIVE, EVENT_RETIRED, EVENT } = table
  const registered = new Map(EVENT_TABLE.map((entry) => [entry.name, entry]))
  const nameOfKey = new Map(Object.entries(EVENT))
  const active = EVENT_TABLE.filter((entry) => entry.status === EVENT_ACTIVE).map((entry) => entry.name)
  const retired = EVENT_TABLE.filter((entry) => entry.status === EVENT_RETIRED).map((entry) => entry.name)
  const problems = []
  if (registered.size !== EVENT_TABLE.length) problems.push('EVENT_TABLE 里有重复的事件名。')
  for (const entry of EVENT_TABLE) {
    if (entry.status !== EVENT_ACTIVE && entry.status !== EVENT_RETIRED) problems.push('事件「' + entry.name + '」的 status 只能是 active 或 retired。')
    if (!Array.isArray(entry.detail)) problems.push('事件「' + entry.name + '」的 detail 必须是字段名数组。')
    if (!entry.when) problems.push('事件「' + entry.name + '」缺 when：写清什么时候写这条事件。')
  }

  const files = readdirSync(join(root, LIB_DIR)).filter((name) => name.endsWith('.js') && name !== TABLE_FILE).sort()
  const written = new Set()
  let literalCount = 0
  for (const name of files) {
    const source = readFileSync(join(root, LIB_DIR, name), 'utf8')
    const { literals, keys } = scanWrites(source)
    for (const [key, eventName] of nameOfKey) if (keys.has(key)) written.add(eventName)
    for (const literal of literals) {
      literalCount += 1
      written.add(literal.name)
      const entry = registered.get(literal.name)
      if (!entry) problems.push(LIB_DIR + '/' + name + ':' + literal.at + ' 写了未登记的事件名「' + literal.name + '」。先在 lib/events.js 的 EVENT_TABLE 里加一条，再用 EVENT.<键> 引用。')
      else if (entry.status !== EVENT_ACTIVE) problems.push(LIB_DIR + '/' + name + ':' + literal.at + ' 还在写已经下线的事件名「' + literal.name + '」。')
    }
  }

  for (const name of active) {
    if (!written.has(name)) problems.push('登记为 active 的「' + name + '」在 lib 里找不到写入点：删功能时把写侧一起删了。改成 retired 并写清 when，或把写入点补回来。')
  }
  for (const name of retired) {
    if (written.has(name)) problems.push('登记为 retired 的「' + name + '」仍被写入：要恢复它就改回 active，否则删掉写入点。')
  }

  if (problems.length) {
    for (const problem of problems) console.error(problem)
    console.error('事件名自检失败：' + problems.length + ' 处。')
    return 1
  }
  console.log('事件名自检通过：' + active.length + ' 个 active 事件全部有写入点，' + literalCount + ' 处字面量写入点已登记。')
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2))
}