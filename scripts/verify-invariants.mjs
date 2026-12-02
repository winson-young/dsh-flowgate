/**
 * 不变量索引校验：把「G 编号」从散落在注释里的暗号变成一份能对账的索引。
 *
 * 编号本来只是注释里的一句 `（G34）`。它有两个失效方向，而且都不会自己报错：
 *   1. 新加一条不变量，代码里引用了 `G43`，索引里没有——半年后没人知道 G43 是什么；
 *   2. 删掉一段实现，引用它的注释与用例一起没了，索引里那一行变成没有所指的符号。
 *
 * 所以这里做双向核对：`lib/` 与 `test/` 里出现的编号必须在 docs/invariants.md 表里，
 * 表里的编号也必须在代码里还出现。另外核对两列事实是否还成立——落点模块还在、
 * 守它的检查文件还在。落点只写模块名不写函数名：函数会被搬，模块名有 verify-layers 守着。
 *
 * 索引只有一处出处——docs/invariants.md 的表格。这个脚本从文档里读它，不在脚本里再抄一份。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createFlow } from '../lib/flow.js'
import { WorkbenchService } from '../lib/index.js'
import { scopeViewOf } from '../lib/scope.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const libDir = join(root, 'lib')
const testDir = join(root, 'test')
const docFile = join(root, 'docs', 'invariants.md')

/** 表格行：`| G34 | 不变量 | 落点 | 检查 |`。表头与分隔行不匹配，天然被跳过。 */
const ROW = /^\|\s*(G\d{1,2})\s*\|(.*)$/

/** 列里的多个值用顿号或逗号分隔；占位符 `—` 表示这一格没有。 */
const splitCell = (cell) => cell.split(/[、,]/u).map((part) => part.trim()).filter((part) => part && part !== '—')

/** 纯函数：表格行 + 代码里的编号 + 两个存在性判定，返回问题清单。自检直接喂假数据。 */
export function analyze({ rows, codeIds, moduleExists, fileExists }) {
  const problems = []
  const seen = new Map()
  for (const row of rows) {
    if (!/^G\d{2}$/u.test(row.id)) {
      problems.push({ code: 'bad-id', message: row.id + ' 不是两位编号（写成 G01 而不是 G1）' })
    }
    if (seen.has(row.id)) {
      problems.push({ code: 'duplicate', message: row.id + ' 在表里出现了两次（第 ' + seen.get(row.id) + ' 行与这一行）' })
    } else {
      seen.set(row.id, row.line)
    }
    for (const name of row.modules) {
      if (!moduleExists(name)) {
        problems.push({ code: 'no-module', message: row.id + ' 的落点 ' + name + ' 在 lib/ 里不存在' })
      }
    }
    for (const path of row.checks) {
      if (!fileExists(path)) {
        problems.push({ code: 'no-check', message: row.id + ' 的检查 ' + path + ' 不存在' })
      }
    }
  }
  for (const id of [...codeIds].sort()) {
    if (!seen.has(id)) {
      problems.push({ code: 'unlisted', message: id + ' 在 lib/ 或 test/ 里被引用，索引里没有这一行' })
    }
  }
  for (const id of [...seen.keys()].sort()) {
    if (!codeIds.includes(id)) {
      problems.push({ code: 'unused', message: id + ' 在索引里登记了，但 lib/ 与 test/ 里都没有引用（实现删了就退役这一行，别让它悬着）' })
    }
  }
  return problems
}

/** 读盘：解析索引表。 */
function readRows(source) {
  const rows = []
  source.split(/\r?\n/u).forEach((line, index) => {
    const match = ROW.exec(line.trim())
    if (!match) return
    const cells = line.split('|').map((cell) => cell.trim())
    // cells: ['', id, 不变量, 落点, 检查, ''] —— 列顺序与文档表头一致。
    rows.push({ id: match[1], line: index + 1, modules: splitCell(cells[3] ?? ''), checks: splitCell(cells[4] ?? '') })
  })
  return rows
}

/** 读盘：扫 lib/*.js 与 test/*.mjs 里的编号。client.js 也算——页面产物里同样有编号引用。 */
function codeIds() {
  const found = new Set()
  const scan = (dir, ext) => {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(ext)) continue
      const source = readFileSync(join(dir, name), 'utf8')
      for (const match of source.matchAll(/\bG(\d{2})\b/gu)) found.add('G' + match[1])
    }
  }
  scan(libDir, '.js')
  scan(testDir, '.mjs')
  return [...found].sort()
}

/** 对比文件和命令的多重集，每一项的出现次数都要与冻结条款一致。 */
function scopeProblems(inScope, projection, source) {
  const problems = []
  for (const [field, expected] of [['files', inScope.files_expected_to_change], ['commands', inScope.commands]]) {
    const actual = projection?.[field]
    const label = source + '.' + field
    if (!Array.isArray(actual)) {
      problems.push({ code: 'scope-shape', message: label + ' 必须是数组' })
      continue
    }
    const delta = new Map()
    for (const entry of expected) delta.set(entry, (delta.get(entry) ?? 0) - 1)
    for (const entry of actual) delta.set(entry, (delta.get(entry) ?? 0) + 1)
    for (const [entry, count] of delta) {
      if (!count) continue
      problems.push({
        code: count > 0 ? 'scope-extra' : 'scope-missing',
        message: label + (count > 0 ? ' 多出 ' : ' 缺少 ') + JSON.stringify(entry) + ' ×' + Math.abs(count),
      })
    }
  }
  return problems
}

function verifyFrozenScope() {
  const flow = createFlow({ sessionId: 'verify-invariants', cwd: root, title: '冻结 scope 校验' })
  flow.scope = {
    frozen: true,
    frozenAt: '2026-01-01T00:00:00.000Z',
    withoutDocApproval: false,
    data: {
      in_scope: {
        files_expected_to_change: ['src/入口.js', 'test/入口.test.mjs', 'src/入口.js'],
        commands: ['npm run check', 'npm test [packages/web]', 'npm run check'],
      },
      out_of_scope_explicitly: [],
      acceptance_criteria: [],
    },
  }
  const inScope = structuredClone(flow.scope.data.in_scope)
  const service = new WorkbenchService({})
  service.flows.set(flow.sessionId, flow)
  return [
    ...scopeProblems(inScope, scopeViewOf(flow), 'scopeViewOf'),
    ...scopeProblems(inScope, service.view(flow.sessionId).scope, 'service.view.scope'),
  ]
}

/** 自检：每个问题码各喂一份假数据，必须各自报出来。 */
function selfTest() {
  const ok = {
    rows: [
      { id: 'G01', line: 20, modules: ['runtime.js'], checks: ['test/runtime.test.mjs'] },
      { id: 'G34', line: 21, modules: ['guard.js', 'scope.js'], checks: ['test/guard.test.mjs'] },
    ],
    codeIds: ['G01', 'G34'],
    moduleExists: () => true,
    fileExists: () => true,
  }
  const cases = [
    ['干净的两行', ok, []],
    ['代码里有、索引里没有', { ...ok, codeIds: ['G01', 'G34', 'G43'] }, ['unlisted']],
    ['索引里有、代码里没有', { ...ok, codeIds: ['G01'] }, ['unused']],
    ['表里重复一行', { ...ok, rows: [...ok.rows, { id: 'G01', line: 40, modules: [], checks: [] }] }, ['duplicate']],
    ['编号写成一位', { ...ok, rows: [{ id: 'G1', line: 20, modules: [], checks: [] }, ok.rows[1]] }, ['bad-id', 'unlisted']],
    ['落点模块不存在', { ...ok, moduleExists: (name) => name !== 'guard.js' }, ['no-module']],
    ['检查文件不存在', { ...ok, fileExists: (path) => path !== 'test/guard.test.mjs' }, ['no-check']],
    ['落点写占位符不算缺', { ...ok, rows: [{ id: 'G01', line: 20, modules: [], checks: [] }, ok.rows[1]], codeIds: ['G01', 'G34'] }, []],
  ]
  let failed = 0
  for (const [title, input, expected] of cases) {
    const codes = analyze(input).map((problem) => problem.code)
    const missing = expected.filter((code) => !codes.includes(code))
    const extra = expected.length ? [] : codes
    if (missing.length || extra.length) {
      failed += 1
      console.error('自检失败：' + title + ' 应报 [' + (expected.join('/') || '无') + ']，实际 [' + (codes.join('/') || '无') + ']')
    }
  }
  const inScope = { files_expected_to_change: ['a.js', 'b.js', 'a.js'], commands: ['npm test', 'npm run check'] }
  const reordered = { files: ['b.js', 'a.js', 'a.js'], commands: ['npm run check', 'npm test'] }
  const scopeCases = [
    ['仅改变顺序', reordered, []],
    ['界面多报一个已存在的文件', { ...reordered, files: [...reordered.files, 'a.js'] }, ['scope-extra']],
    ['界面少报一个重复文件', { ...reordered, files: ['b.js', 'a.js'] }, ['scope-missing']],
  ]
  for (const [title, projection, expected] of scopeCases) {
    const codes = scopeProblems(inScope, projection, '自检').map((problem) => problem.code)
    if (codes.join('/') !== expected.join('/')) {
      failed += 1
      console.error('冻结 scope 自检失败：' + title + ' 应报 [' + expected.join('/') + ']，实际 [' + codes.join('/') + ']')
    }
  }
  if (failed) process.exit(1)
  console.log('不变量索引与冻结 scope 自检通过：' + (cases.length + scopeCases.length) + ' 个用例。')
}

if (process.argv.includes('--self-test')) {
  selfTest()
} else {
  const rows = readRows(readFileSync(docFile, 'utf8'))
  const ids = codeIds()
  const problems = analyze({
    rows,
    codeIds: ids,
    moduleExists: (name) => existsSync(join(libDir, name.endsWith('.js') ? name : name + '.js')),
    fileExists: (path) => existsSync(join(root, path)),
  })
  problems.push(...verifyFrozenScope())
  if (problems.length) {
    for (const problem of problems) console.error('[' + problem.code + '] ' + problem.message)
    console.error('不变量索引校验失败：' + problems.length + ' 处。')
    process.exit(1)
  }
  console.log('不变量索引通过：' + rows.length + ' 个编号，lib/ 与 test/ 里 ' + ids.length + ' 个引用全部登记。')
  console.log('冻结 scope 校验通过：scopeViewOf 与服务视图的文件和命令均与冻结条款一致。')
}
