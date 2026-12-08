import assert from 'node:assert/strict'
import { test } from 'node:test'
import { workbenchDevChangesOf } from '../lib/routes.js'

// 清单对账的意义：清单决定的是这条流程的授权范围，而「清单估宽了」只有和实际改动
// 对起来才看得见。以前这一屏只有「改了什么」，用户看不出清单里另外十几个文件是估的
// 还是确有其事。这里钉两件事：反向那一半（点名了却没动）算得对，以及它只陈述、不判定。

const cwd = process.cwd()

const flowOf = (files, changes, frozen = true) => ({
  cwd,
  scope: { frozen, data: { in_scope: { files_expected_to_change: files } } },
  devChanges: changes,
})

const change = (path, extra = {}) => ({ path, intent: null, added: 1, removed: 0, isNew: false, ...extra })

test('清单点的和实际动起来的对上了：没有未动项，也没有清单外改动', () => {
  const view = workbenchDevChangesOf(flowOf(['src/a.ts', 'src/b.ts'], {
    files: ['src/a.ts', 'src/b.ts'],
    fileChanges: [change('src/a.ts'), change('src/b.ts')],
    untracked: [],
    at: '2026-12-08T00:00:00Z',
  }))
  assert.deepEqual(view.reconcile, { scopeFiles: 2, changed: 2, untouched: [], unlisted: [] })
})

test('清单估宽了：没动的文件被点名出来，改动本身照旧计', () => {
  const view = workbenchDevChangesOf(flowOf(['src/a.ts', 'src/b.ts', 'lib/c.js'], {
    files: ['src/a.ts'],
    fileChanges: [change('src/a.ts', { intent: '改 A' })],
    untracked: [],
    at: '2026-12-08T00:00:00Z',
  }))
  assert.deepEqual(view.reconcile, { scopeFiles: 3, changed: 1, untouched: ['src/b.ts', 'lib/c.js'], unlisted: [] })
  assert.equal(view.rows[0].inScope, true)
  assert.equal(view.rows[0].intent, '改 A')
})

test('改动不在清单里：标成范围外，同时列进 unlisted', () => {
  const view = workbenchDevChangesOf(flowOf(['src/a.ts'], {
    files: ['src/a.ts', 'docs/x.md'],
    fileChanges: [change('src/a.ts'), change('docs/x.md', { isNew: true })],
    untracked: ['docs/x.md'],
    at: '2026-12-08T00:00:00Z',
  }))
  assert.deepEqual(view.reconcile.unlisted, ['docs/x.md'])
  assert.equal(view.rows.find((row) => row.path === 'docs/x.md').inScope, false)
  // 范围外排在最前面：用户先看到越界的那几行。
  assert.equal(view.rows[0].path, 'docs/x.md')
})

test('scope 还没冻结：不做对账，也就没有可对的那份清单', () => {
  const view = workbenchDevChangesOf(flowOf([], { files: ['src/a.ts'], fileChanges: [], untracked: [], at: null }, false))
  assert.equal(view.reconcile, null)
})

test('老摘要只有 files 没有 fileChanges 时照样能对账', () => {
  const view = workbenchDevChangesOf(flowOf(['src/a.ts', 'src/b.ts'], { files: ['src/a.ts'], untracked: [], at: null }))
  assert.deepEqual(view.reconcile, { scopeFiles: 2, changed: 1, untouched: ['src/b.ts'], unlisted: [] })
})

test('没有开发摘要时不凭空造一份', () => {
  const flow = { cwd, scope: { frozen: true, data: { in_scope: { files_expected_to_change: ['src/a.ts'] } } }, devChanges: null }
  assert.equal(workbenchDevChangesOf(flow), null)
})
