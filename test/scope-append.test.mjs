import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { appendScopeEntries, commandSupplementContext, SCOPE_COMMAND_LIMIT, SCOPE_COMMAND_MAX, uncoveredScopeCommands } from '../lib/scope.js'

test('命令补录以冻结清单为准，并只从队列移除已覆盖且现场完整的条目', () => {
  const frozen = frozenScope()
  const flow = { scope: { frozen: true, data: frozen }, scopeCycle: { draft: { commands: ['npm run stale'] } } }
  assert.deepEqual(commandSupplementContext(flow).commands, frozen.in_scope.commands)
  flow.scope.frozen = false
  assert.deepEqual(commandSupplementContext(flow).commands, ['npm run stale'])

  const notCovered = [
    { command: 'npm test', dir: 'packages/web' },
    { command: 'npm test', truncated: true },
    { command: 'npm test', directoryError: '目录不可用' },
    {},
  ]
  assert.deepEqual(uncoveredScopeCommands([{ command: 'npm test' }, ...notCovered], frozen), notCovered)
})

const fixture = (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'flowgate-append-scope-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  mkdirSync(join(cwd, 'packages', 'web'), { recursive: true })
  return cwd
}

const frozenScope = () => ({
  in_scope: {
    files_expected_to_change: ['src/old.js'],
    commands: ['node --check *', 'npm test', 'npm run lint'],
    features: [{ id: 'F-1', what: '修改核心实现', done_when: '核心实现改完' }],
    shared_contracts: ['保留既有契约'],
  },
  out_of_scope_explicitly: ['不调整发布流程'],
  acceptance_criteria: [{ id: 'AC-1', verification: { commands: ['npm test'] } }],
})

test('追加 scope 保留冻结条款，按规范条目精确去重，并隔离嵌套验收标准', (t) => {
  const cwd = fixture(t)
  const frozen = frozenScope()
  const before = structuredClone(frozen)
  const draft = appendScopeEntries(frozen, {
    files: ['./src/old.js', resolve(cwd, 'src/new.js'), 'src\\new.js', '..说明.md'],
    commands: [
      { command: ' npm  test 2>&1 | tail -20 ' },
      { command: 'npm test', dir: './packages\\web' },
      { command: 'npm test', dir: 'packages/web' },
      { command: 'node --check src/new.js' },
      { command: 'npm test && npm run lint' },
    ],
  }, cwd)
  assert.deepEqual(draft, {
    ...before.in_scope,
    command_sources: [],
    files_expected_to_change: ['src/old.js', 'src/new.js', '..说明.md'],
    commands: [...before.in_scope.commands, 'npm test [packages/web]', 'node --check src/new.js', 'npm test && npm run lint'],
    out_of_scope_explicitly: before.out_of_scope_explicitly,
    acceptance_criteria: before.acceptance_criteria,
  })
  draft.acceptance_criteria[0].verification.commands.push('npm run injected')
  assert.deepEqual(frozen, before)
})

test('追加 scope 严拒越界路径、删除或替换条款，失败时不改冻结原件', (t) => {
  const cwd = fixture(t)
  const frozen = frozenScope()
  const before = structuredClone(frozen)
  for (const entries of [
    { files: ['src/new.js', '../outside.js'] },
    { files: ['..\\outside.js'] },
    { files: [resolve(cwd, '../outside.js')] },
    { files: ['.'] },
    { files: ['.dsh-flowgate/scope.json'] },
    { files: [null] },
    { files: null },
    { files_expected_to_change: [] },
    { files: ['src/new.js'], remove: ['src/old.js'] },
    { acceptance_criteria: [] },
    { commands: [{ command: 'npm test', replace: 'npm run lint' }] },
  ]) {
    assert.throws(() => appendScopeEntries(frozen, entries, cwd), /scope|追加命令/u)
    assert.deepEqual(frozen, before)
  }
  assert.deepEqual(appendScopeEntries(frozen, { files: [], commands: [] }, cwd).commands, before.in_scope.commands)
})

test('追加 scope 拒绝经符号链接指向根外的文件，也支持尚未创建的项目内文件', (t) => {
  const cwd = fixture(t)
  const outside = fixture(t)
  symlinkSync(outside, join(cwd, 'outside-link'), 'junction')
  const frozen = frozenScope()
  assert.throws(() => appendScopeEntries(frozen, { files: ['outside-link/future.js'] }, cwd), /项目根内/u)
  assert.throws(() => appendScopeEntries(frozen, { files: ['packages/web'] }, cwd), /可授权的路径/u)
  assert.deepEqual(appendScopeEntries(frozen, { files: ['future/subdir/new.js'] }, cwd).files_expected_to_change,
    ['src/old.js', 'future/subdir/new.js'])
})

test('追加命令校验目录、语法和清单长度，重复项不占容量', (t) => {
  const cwd = fixture(t)
  const frozen = frozenScope()
  for (const entries of [
    { commands: ['npm test'] },
    { commands: [{ command: 'npm test', dir: '../outside' }] },
    { commands: [{ command: 'npm test', dir: cwd }] },
    { commands: [{ command: 'npm test', dir: 'missing' }] },
    { commands: [{ command: 'npm test [packages/web]' }] },
    { commands: [{ command: 'npm test\n' }] },
    { commands: [{ command: 'npm test &&' }] },
    { commands: [{ command: 'echo ' + 'a'.repeat(SCOPE_COMMAND_LIMIT - 4) }] },
  ]) assert.throws(() => appendScopeEntries(frozen, entries, cwd), /追加命令|不能补录|无法补录|命令不能补进/u)
  const exact = 'echo ' + 'a'.repeat(SCOPE_COMMAND_LIMIT - 5)
  assert.equal(appendScopeEntries(frozen, { commands: [{ command: exact }] }, cwd).commands.at(-1), exact)
  frozen.in_scope.commands = Array.from({ length: SCOPE_COMMAND_MAX }, (_, i) => 'npm run test-' + i)
  assert.deepEqual(appendScopeEntries(frozen, { commands: [{ command: 'npm run test-0' }] }, cwd).commands, frozen.in_scope.commands)
  assert.throws(() => appendScopeEntries(frozen, { commands: [{ command: 'npm test' }] }, cwd), /命令清单最多/u)
})
