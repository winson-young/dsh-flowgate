import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = 'b5ed75d259b005e676a10ffcfa3abde6d4af7751f85aff5136aa0e2153d4c2c9'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

// 接受完整的转发语句，语法只包含固定的调用骨架与 JSON 对象参数。
const MAX_SOURCE_LENGTH = 128 * 1024
const MAX_CALLS = 128
const MAX_JSON_DEPTH = 64
const TRIVIA = /(?:\s+|\/\/[^\r\n\u2028\u2029]*|\/\*[^]*?\*\/)+/y
const CALL = /tools\.([A-Za-z_][A-Za-z0-9_]*)\(/y
const AWAIT_LINE = /return[^\S\r\n\u2028\u2029]+await\s+/y
const AWAIT = /await\s+/y

export function parseToolForwarding(source) {
  if (typeof source !== 'string' || source.length > MAX_SOURCE_LENGTH) return null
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
  function jsonObject() {
    const start = pos
    if (source[pos] !== '{') return null
    const stack = []
    let string = false
    while (pos < source.length) {
      const char = source[pos++]
      if (string) {
        if (char === '\\') pos++
        else if (char === '"') string = false
      } else if (char === '"') {
        string = true
      } else if (char === '{' || char === '[') {
        stack.push(char === '{' ? '}' : ']')
        if (stack.length > MAX_JSON_DEPTH) return null
      } else if (char === '}' || char === ']') {
        if (stack.pop() !== char) return null
        if (!stack.length) {
          try {
            return JSON.parse(source.slice(start, pos), (key, value) => {
              if (key === '__proto__' || (typeof value === 'number' && !Number.isFinite(value))) {
                throw new Error('Invalid tool argument')
              }
              return value
            })
          } catch {
            return null
          }
        }
      }
    }
    return null
  }
  function call() {
    const match = take(CALL)
    if (!match || match[1] === 'run_code') return null
    trivia()
    const args = jsonObject()
    trivia()
    return args && literal(')') ? { name: match[1], args } : null
  }

  trivia()
  const returned = Boolean(take(AWAIT_LINE))
  if (!returned && !take(AWAIT)) return null
  const parallel = returned && literal('Promise.all(')
  if (parallel) {
    trivia()
    if (!literal('[')) return null
  }
  const calls = []
  do {
    if (calls.length >= MAX_CALLS) return null
    trivia()
    const entry = call()
    if (!entry) return null
    calls.push(entry)
    trivia()
    if (!parallel || !literal(',')) break
    trivia()
    if (source[pos] === ']') break
  } while (true)
  if (parallel) {
    if (!literal(']')) return null
    trivia()
    if (!literal(')')) return null
    trivia()
  }
  literal(';')
  trivia()
  return pos === source.length ? { parallel, calls } : null
}
