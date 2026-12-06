/**
 * run_code 里的 Node IO 痕迹（T5）。
 *
 * run_code 是唯一一条守卫看不见目标的通道：程序里 `await import('node:fs')`
 * 之后写哪个文件是运行时算出来的，pre-execute 拿不到参数。0.2.16 及以前用正则扫
 * 源码拦过，0.2.17（N01 重写工具转发语法）把 `RUN_CODE_IO_HINTS` 与 `stripCodeNoise`
 * 整块删了，拦截只剩「转发语法足够严格」这个巧合——解析器一放宽就静默放行，
 * 而且没有任何一条测试会变红。
 *
 * 这里只做一件事：把可执行代码从源码里取出来，再交给痕迹表。取的时候必须剥掉
 * 字符串与注释，否则 `tools.ops_bash({command:'rmdir .tmp-x'})` 这种正常清理
 * 命令、以及 `// 清理 rmdir 残留` 这种说明文字，都会被 \brmdir 误判成 Node IO
 * （0.2.0 实机踩到过）。
 *
 * 模板字面量的 ${...} 插值**不能**一起剥掉——那是真实会执行的代码。0.2.0 的
 * 剥离器把整个模板字面量替换成空串，`${require('fs').writeFileSync(...)}` 因此
 * 整段消失、痕迹表什么也看不到（旧核验报告里记着这个实测）。
 *
 * 判定顺序上，本模块只在转发解析**失败之后**才被调用：合法转发根本不经过这里，
 * 所以即使剥离器有误判，最坏结果也只是「一段本来就要被拒的代码，理由说得不够准」，
 * 不会误伤正常调用。
 */
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '517827b665b0c66a543512f7c8acf6718bec284c0aacd2d319572d64516c6d86'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/**
 * 痕迹表。
 *
 * 逐条沿用 0.2.0 那张表，一个字不改：它是实机验证过的（`fs.writeFileSync` 在
 * S1 阶段真的写出过文件），收紧或放宽都该有新的实测撑腰，而不是凭感觉调。
 */
const IO_HINTS = [
  { label: 'import(...)', pattern: /\bimport\s*\(/gu },
  { label: 'require(...)', pattern: /\brequire\s*\(/gu },
  { label: 'node:fs', pattern: /node:fs/gu },
  { label: 'node:child_process', pattern: /node:child_process/gu },
  { label: 'node:net', pattern: /node:net/gu },
  { label: 'node:http', pattern: /node:http/gu },
  { label: 'child_process', pattern: /\bchild_process\b/gu },
  { label: 'process.binding / dlopen / mainModule', pattern: /\bprocess\.(?:binding|dlopen|mainModule)/gu },
  { label: 'globalThis', pattern: /\bglobalThis\b/gu },
  { label: 'Deno', pattern: /\bDeno\b/gu },
  { label: 'Bun', pattern: /\bBun\b/gu },
  { label: 'fs.', pattern: /\bfs\s*\./gu },
  { label: 'writeFile', pattern: /\bwriteFile/gu },
  { label: 'appendFile', pattern: /\bappendFile/gu },
  { label: 'unlink', pattern: /\bunlink/gu },
  { label: 'rmdir', pattern: /\brmdir/gu },
  { label: 'renameSync', pattern: /\brenameSync/gu },
  { label: 'mkdirSync', pattern: /\bmkdirSync/gu },
  { label: 'copyFile', pattern: /\bcopyFile/gu },
  { label: 'createWriteStream', pattern: /\bcreateWriteStream/gu },
  { label: 'Function(...)', pattern: /\bFunction\s*\(/gu },
  { label: 'eval(...)', pattern: /\beval\s*\(/gu },
  { label: 'constructor[...]', pattern: /\bconstructor\s*[.[]/gu },
]

/** `/` 前面出现这些字符时，它是正则的开头而不是除号。 */
const REGEX_PRECEDERS = '(,=:[!&|?{};+-*%<>~^'

const LINE_BREAK = /[\r\n\u2028\u2029]/u

function blankRange(out, from, to) {
  for (let index = from; index < to && index < out.length; index += 1) {
    const ch = out[index]
    if (ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029') continue
    out[index] = ' '
  }
}

/**
 * 只留可执行代码：字符串、注释、正则字面量换成空格，模板字面量的静态段换成空格，
 * 但 `${...}` 里的插值原样保留。
 *
 * 返回的字符串与输入等长、换行位置不变，所以命中位置可以直接换算回行列。
 */
export function bareCodeOf(source) {
  const text = typeof source === 'string' ? source : ''
  const out = text.split('')
  /** 模板与插值的嵌套栈：模板里的 `${` 进插值，插值里的 `{` 计数、`}` 退栈。 */
  const stack = []
  let index = 0
  let previous = ''
  while (index < text.length) {
    const ch = text[index]
    const top = stack[stack.length - 1]
    if (top && top.kind === 'template') {
      if (ch === '\\') {
        blankRange(out, index, index + 2)
        index += 2
        continue
      }
      if (ch === '`') {
        blankRange(out, index, index + 1)
        index += 1
        stack.pop()
        continue
      }
      if (ch === '$' && text[index + 1] === '{') {
        blankRange(out, index, index + 2)
        index += 2
        stack.push({ kind: 'interp', depth: 0 })
        previous = '{'
        continue
      }
      blankRange(out, index, index + 1)
      index += 1
      continue
    }
    if (ch === '/' && text[index + 1] === '/') {
      let end = index + 2
      while (end < text.length && !LINE_BREAK.test(text[end])) end += 1
      blankRange(out, index, end)
      index = end
      continue
    }
    if (ch === '/' && text[index + 1] === '*') {
      const close = text.indexOf('*/', index + 2)
      const end = close === -1 ? text.length : close + 2
      blankRange(out, index, end)
      index = end
      continue
    }
    if (ch === "'" || ch === '"') {
      let end = index + 1
      while (end < text.length) {
        if (text[end] === '\\') {
          end += 2
          continue
        }
        if (text[end] === ch) {
          end += 1
          break
        }
        if (LINE_BREAK.test(text[end])) break
        end += 1
      }
      blankRange(out, index, end)
      index = end
      continue
    }
    if (ch === '`') {
      stack.push({ kind: 'template' })
      blankRange(out, index, index + 1)
      index += 1
      continue
    }
    if (ch === '/' && (previous === '' || REGEX_PRECEDERS.includes(previous))) {
      let end = index + 1
      let inClass = false
      while (end < text.length) {
        const current = text[end]
        if (current === '\\') {
          end += 2
          continue
        }
        if (inClass) {
          if (current === ']') inClass = false
          end += 1
          continue
        }
        if (current === '[') {
          inClass = true
          end += 1
          continue
        }
        if (current === '/') {
          end += 1
          break
        }
        if (LINE_BREAK.test(current)) break
        end += 1
      }
      blankRange(out, index, end)
      index = end
      continue
    }
    if (top && top.kind === 'interp') {
      if (ch === '{') {
        top.depth += 1
      } else if (ch === '}') {
        if (top.depth === 0) {
          blankRange(out, index, index + 1)
          index += 1
          stack.pop()
          previous = '}'
          continue
        }
        top.depth -= 1
      }
    }
    if (!/\s/u.test(ch)) previous = ch
    index += 1
  }
  return out.join('')
}

function positionOf(rows, index) {
  let consumed = 0
  for (let line = 0; line < rows.length; line += 1) {
    const length = rows[line].length
    if (index <= consumed + length) {
      return { line: line + 1, column: index - consumed + 1, text: rows[line] }
    }
    consumed += length + 1
  }
  const last = rows.length - 1
  return { line: last + 1, column: (rows[last] ?? '').length + 1, text: rows[last] ?? '' }
}

/**
 * 源码里最靠前的一条 Node IO 痕迹；没有则返回 null。
 *
 * 返回 `{ label, index, line, column, text }`：label 是命中哪一种写法，
 * text 是那一行的原文（渲染插入符要用）。
 */
export function ioTraceOf(source) {
  const text = typeof source === 'string' ? source : ''
  if (!text) return null
  const bare = bareCodeOf(text)
  let best = null
  for (const hint of IO_HINTS) {
    hint.pattern.lastIndex = 0
    const match = hint.pattern.exec(bare)
    if (!match) continue
    if (!best || match.index < best.index) best = { label: hint.label, index: match.index }
  }
  if (!best) return null
  const rows = text.split(/\r\n|[\r\n\u2028\u2029]/u)
  const position = positionOf(rows, best.index)
  return { label: best.label, index: best.index, line: position.line, column: position.column, text: position.text }
}
