#!/usr/bin/env node
/**
 * 由 lib/events.js 的 EVENT_TABLE 生成 docs/development.md 里的事件表（G30）。
 * 手抄的表格会漂移（G11 就是例子），所以这张表由脚本维护：
 *
 *   node scripts/gen-events-doc.mjs          重写表格
 *   node scripts/gen-events-doc.mjs --check  只比对，不一致就退出 1（挂在 npm run check 上）
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = resolve(here, '..')
const DOC_FILE = 'docs/development.md'
export const BEGIN_MARK = '<!-- BEGIN EVENT TABLE（由 npm run docs:events 生成，勿手改） -->'
export const END_MARK = '<!-- END EVENT TABLE -->'

/** 表格正文；调用方负责把它塞进标记块。 */
export function renderTable(EVENT_TABLE, EVENT_ACTIVE) {
  const rows = EVENT_TABLE.map((entry) => {
    const status = entry.status === EVENT_ACTIVE ? 'active' : 'retired（已下线）'
    const detail = entry.detail.length ? entry.detail.map((field) => '`' + field + '`').join('、') : '（无字段）'
    return '| `' + entry.name + '` | ' + status + ' | ' + entry.when + ' | ' + detail + ' |'
  })
  return [
    '| 事件名 | 状态 | 什么时候写 | detail 字段 |',
    '| --- | --- | --- | --- |',
    ...rows,
  ].join('\n')
}

/** 把生成内容替换进标记块；返回新全文。文档里没有标记块时抛错。 */
export function replaceBlock(source, table, newline = '\n') {
  const begin = source.indexOf(BEGIN_MARK)
  const end = source.indexOf(END_MARK)
  if (begin < 0 || end < 0 || end < begin) {
    throw new Error('docs/development.md 里找不到事件表标记块：' + BEGIN_MARK + ' … ' + END_MARK)
  }
  const head = source.slice(0, begin + BEGIN_MARK.length)
  const tail = source.slice(end)
  return head + newline + table + newline + tail
}

function valueOf(argv, flag) {
  const index = argv.indexOf(flag)
  return index >= 0 ? argv[index + 1] : undefined
}

export async function main(argv = process.argv.slice(2)) {
  const root = valueOf(argv, '--root') ?? DEFAULT_ROOT
  const check = argv.includes('--check')
  const table = await import(pathToFileURL(join(root, 'lib', 'events.js')).href)
  const rendered = renderTable(table.EVENT_TABLE, table.EVENT_ACTIVE)
  const file = join(root, DOC_FILE)
  const source = readFileSync(file, 'utf8')
  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  let next
  try {
    next = replaceBlock(source, rendered, newline)
  } catch (error) {
    console.error(error.message)
    return 1
  }
  if (check) {
    if (next === source) {
      console.log('事件表与代码一致：' + table.EVENT_TABLE.length + ' 个事件。')
      return 0
    }
    console.error('事件表与 lib/events.js 不一致：运行 npm run docs:events 重新生成，别手改那张表。')
    return 1
  }
  if (next !== source) writeFileSync(file, next, 'utf8')
  console.log('事件表已生成：' + table.EVENT_TABLE.length + ' 个事件（active ' + table.activeEventNames().length + ' 个）。')
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2))
}