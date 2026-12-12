import test from 'node:test'
import assert from 'node:assert/strict'
import { commandCoveredBy, normalizeCommand, splitCommandChain, stripHarmlessSuffixes } from '../lib/shellchain.js'
import { normalizeCriteria, scopeReadiness } from '../lib/acceptance.js'
import { describeScopeCommand } from '../lib/index.js'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rememberDeniedCommand, shellDenialResult } from '../lib/guard.js'
import { assessCommandSupplement, commandSupplementContext, emptyScopeCycle, executionDirectory, SCOPE_COMMAND_MAX } from '../lib/scope.js'
import { reconcileScopeQueues, supplementScopeCommands } from '../lib/decisions.js'

const readiness = (list, command) => scopeReadiness(
  normalizeCriteria([{ id: 'AC-1', when: '输入合法', then: '输出正确', verification: { method: 'unit', procedure: '跑一次', commands: [command] } }]),
  list,
  ['lib/index.js'],
  {},
)
const codesOf = (list, command) => readiness(list, command).blockers.map((blocker) => blocker.code)

test('normalizeCommand：剥掉无害输出收尾与多余空白', () => {
  assert.equal(normalizeCommand('npm test 2>&1 | tail -20'), 'npm test')
  assert.equal(normalizeCommand('npm  run  build'), 'npm run build')
  assert.equal(normalizeCommand('git log | head -5'), 'git log')
  assert.equal(normalizeCommand('  npm test > /dev/null  '), 'npm test')
})

test('normalizeCommand：只有收尾没有命令时返回空串', () => {
  assert.equal(normalizeCommand('2>&1'), '')
  assert.equal(normalizeCommand('   '), '')
})

test('normalizeCommand：保留通配与未登记可执行体的原文', () => {
  assert.equal(normalizeCommand('node --check *'), 'node --check *')
  assert.equal(normalizeCommand('node --check lib/index.js'), 'node --check lib/index.js')
})

test('commandCoveredBy：清单原文带后缀、待判定命令不带', () => {
  assert.equal(commandCoveredBy(['npm test 2>&1 | tail -20'], 'npm test'), true)
})

test('commandCoveredBy：清单干净、待判定命令带后缀', () => {
  assert.equal(commandCoveredBy(['npm test'], 'npm test 2>&1'), true)
})

test('commandCoveredBy：空白差异不算两条命令', () => {
  assert.equal(commandCoveredBy(['npm  test'], 'npm test'), true)
})

test('commandCoveredBy：清单带目录后缀、待判定命令不带', () => {
  assert.equal(commandCoveredBy(['npm run build [packages/web]'], 'npm run build'), true)
})

test('commandCoveredBy：待判定命令带目录后缀（AC 照抄条目的形态）', () => {
  assert.equal(commandCoveredBy(['npm run build [packages/web]'], 'npm run build [packages/web]'), true)
})

test('commandCoveredBy：清单分段授权覆盖整链', () => {
  assert.equal(commandCoveredBy(['npm test', 'npm run lint'], 'npm test && npm run lint'), true)
})

test('G80：npm/pnpm 通配仅覆盖保守的字面脚本名及脚本参数', () => {
  for (const manager of ['npm', 'pnpm']) {
    const prefix = manager + ' run '
    const allowlist = [prefix + '*']
    for (const tail of ['Build', '2build', '_build', 'build.X_2:docs-ui', 'build -- docs', 'build --', 'build -- --label docs']) {
      const command = prefix + tail
      assert.equal(commandCoveredBy(allowlist, command), true, command)
    }
    for (const tail of ['*', 'build*', '-build', '.build', ':build', 'build/docs', '构建', 'build@docs', '"build docs"', 'build --silent']) {
      const command = prefix + tail
      assert.equal(commandCoveredBy(allowlist, command), false, command)
    }
    const leadingOption = manager + ' --silent run build'
    assert.equal(commandCoveredBy(allowlist, leadingOption), false, leadingOption)
  }
})

test('G80：其他旧通配条目不再授权具体命令', () => {
  for (const [pattern, command] of [
    ['node --check *', 'node --check lib/index.js'],
    ['npm *', 'npm run build'],
    ['pnpm *', 'pnpm run build'],
    ['npm run build *', 'npm run build docs'],
    ['pnpm run build *', 'pnpm run build docs'],
  ]) {
    assert.equal(commandCoveredBy([pattern], command), false, pattern)
  }
})

test('commandCoveredBy：清单外的另一条命令仍然不覆盖', () => {
  assert.equal(commandCoveredBy(['npm test'], 'npm run lint'), false)
})

test('commandCoveredBy：待判定命令比清单更宽时不覆盖', () => {
  assert.equal(commandCoveredBy(['npm test'], 'npm test --watch'), false)
})

test('commandCoveredBy：只覆盖一段的链不算覆盖', () => {
  assert.equal(commandCoveredBy(['npm test'], 'npm test && npm run lint'), false)
})

test('commandCoveredBy：空清单不覆盖任何命令', () => {
  assert.equal(commandCoveredBy([], 'npm test'), false)
})

test('S1 体检：清单带无害后缀时 AC 写裸命令不再报越权', () => {
  assert.deepEqual(codesOf(['npm test 2>&1 | tail -20'], 'npm test'), [])
})

test('S1 体检：清单带目录后缀时 AC 照抄条目形态不报越权', () => {
  assert.deepEqual(codesOf(['npm run build [packages/web]'], 'npm run build [packages/web]'), [])
})

test('S1 体检：清单分段授权时 AC 写整链不报越权', () => {
  assert.deepEqual(codesOf(['npm test', 'npm run lint'], 'npm test && npm run lint'), [])
})

test('S1 体检：清单外的命令仍然报 ac-command-not-authorized', () => {
  assert.ok(codesOf(['npm test'], 'npm run lint').includes('ac-command-not-authorized'))
})

test('S1 体检：比清单更宽的 AC 仍然被拒', () => {
  assert.ok(codesOf(['npm test'], 'npm test --watch').includes('ac-command-not-authorized'))
})

test('G44：S1 体检里只读命令没进清单也是越权，不能靠「执行侧放行」混进来', () => {
  // 执行侧对 git status 这类只读命令从不看清单，但 AC 引用它等于引用一条用户
  // 批准时没见过的命令：清单是唯一的授权范围，只读通道不是授权。
  assert.ok(codesOf(['npm test'], 'git status').includes('ac-command-not-authorized'))
  // 反过来：用户真把它写进清单了，就不再报越权（判据是「谁批准过」，不是「是不是只读」）。
  assert.deepEqual(codesOf(['git status'], 'git status'), [])
})

test('补录核对：补进清单的命令换了写法不算被删', () => {
  const result = scopeReadiness(
    normalizeCriteria([{ id: 'AC-1', when: 'w', then: 't', verification: { method: 'unit', procedure: 'p', commands: ['npm test'] } }]),
    ['npm test 2>&1'],
    ['lib/index.js'],
    { supplementedCommands: ['npm test'] },
  )
  assert.deepEqual(result.blockers.map((blocker) => blocker.code), [])
})

test('补录核对：没人作证的补录命令仍然报出来', () => {
  const result = scopeReadiness(
    normalizeCriteria([{ id: 'AC-1', when: 'w', then: 't', verification: { method: 'unit', procedure: 'p', commands: ['npm test'] } }]),
    ['npm test', 'npm run lint'],
    ['lib/index.js'],
    { supplementedCommands: ['npm run lint'] },
  )
  assert.ok(result.blockers.map((blocker) => blocker.code).includes('supplemented-command-without-ac'))
})

test('提示词口径：清单条目说成「命令本体 + 在哪个目录执行」', () => {
  // 方括号是给人看的执行目录标记，不属于命令本体；连方括号一起拼进提示词，
  // Agent 会照着执行，就成了一条对不上的新命令（G25）。
  assert.equal(describeScopeCommand('npm run build [packages/web]'), 'npm run build（在 packages/web 目录执行）')
  assert.equal(describeScopeCommand('npm test'), 'npm test')
  assert.equal(describeScopeCommand('npm test 2>&1'), 'npm test 2>&1')
  assert.equal(describeScopeCommand('not a scope entry ['), 'not a scope entry [')
})

test('来源标注按覆盖判定匹配，不因写法不同被丢掉', () => {
  // 清单入库时归一，Agent 自填的 command_sources 却是原文：严格相等会把来源标注静默丢掉。
  const commands = ['npm test', 'npm run build [packages/web]']
  assert.equal(commands.find((item) => commandCoveredBy([item], 'npm test 2>&1 | tail -20')), 'npm test')
  assert.equal(commands.find((item) => commandCoveredBy([item], 'npm run build')), 'npm run build [packages/web]')
  assert.equal(commands.find((item) => commandCoveredBy([item], 'npm run lint')), undefined)
})

test('剥壳行为保持不变：只剥段尾，不剥中间的真管道', () => {
  assert.equal(stripHarmlessSuffixes('npm test 2>&1 | tail -20'), 'npm test')
  assert.equal(stripHarmlessSuffixes('npm test | tee out'), 'npm test | tee out')
  assert.equal(splitCommandChain('npm test | tee out').ok, false)
})

function commandFlow(t, commands = []) {
  const cwd = mkdtempSync(join(tmpdir(), 'fg-command-supplement-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const scopeCycle = emptyScopeCycle()
  scopeCycle.draft = { commands }
  // 流程库是整机一个：id 是主键，同一套夹具里反复用同一个字面量会互相顶掉。
  // 真实流程的 id 是 UUID，不会撞；这里照那个形状给。
  return { id: 'command-supplement-' + randomUUID(), cwd, events: [], stage: 'S2', scopeCycle, scope: { frozen: true, data: { in_scope: { commands } } } }
}

test('shell 拒绝按实际入队结果返回结构化状态', (t) => {
  const flow = commandFlow(t)
  const command = 'npm run tenant-test'
  const deny = () => shellDenialResult(flow, { command })
  const first = deny()
  assert.equal(first.code, 'scope-command-missing')
  assert.equal(first.queue.status, 'queued')
  assert.match(first.message, /已记进待补清单/)
  const duplicate = deny()
  assert.equal(duplicate.queue.status, 'already-pending')
  assert.match(duplicate.message, /未重复入队/)
  flow.scopeCycle.declinedCommands.push(flow.scopeCycle.pendingCommands.pop())
  const declined = deny()
  assert.equal(declined.queue.status, 'declined')
  assert.match(declined.message, /未重新加入待补清单/)
  assert.equal(flow.scopeCycle.pendingCommands.length, 0)
  const directory = executionDirectory(flow.cwd, flow.cwd)
  for (let i = 0; i < SCOPE_COMMAND_MAX; i++) rememberDeniedCommand(flow, 'npm run example-' + i, '未列出', directory)
  const full = shellDenialResult(flow, { command: 'npm run example-full' })
  assert.equal(full.queue.status, 'queue-full')
  assert.match(full.message, /未入队/)
  assert.doesNotMatch(full.message, /已记进待补清单/)
  assert.equal(flow.scopeCycle.pendingCommands.length, SCOPE_COMMAND_MAX)
})

test('补录校验重查真实目录，且清单覆盖按目录区分', (t) => {
  const flow = commandFlow(t, ['npm test'])
  const subdir = join(flow.cwd, 'project')
  mkdirSync(subdir)
  const sub = { ...executionDirectory(flow.cwd, subdir), command: 'npm test' }
  const context = commandSupplementContext(flow)
  assert.equal(assessCommandSupplement(flow.cwd, sub, context).text, 'npm test [project]')
  const root = { ...executionDirectory(flow.cwd, flow.cwd), command: 'npm test' }
  assert.equal(assessCommandSupplement(flow.cwd, root, context).code, 'already-covered')
  flow.scopeCycle.pendingCommands.push(root, sub)
  reconcileScopeQueues(flow, flow.scope.data)
  assert.deepEqual(flow.scopeCycle.pendingCommands, [sub])
  rmdirSync(subdir)
  const issue = assessCommandSupplement(flow.cwd, sub, context)
  assert.equal(issue.code, 'invalid-directory')
  assert.throws(() => supplementScopeCommands({}, flow, 'session'), { message: issue.message })
  assert.deepEqual(flow.scopeCycle.pendingCommands, [sub])
})

test('补录批次超出清单剩余容量时整批拒绝', (t) => {
  const commands = Array.from({ length: SCOPE_COMMAND_MAX - 1 }, (_, i) => 'npm run saved-' + i)
  const flow = commandFlow(t, commands)
  const directory = executionDirectory(flow.cwd, flow.cwd)
  rememberDeniedCommand(flow, 'npm run new-one', '未列出', directory)
  rememberDeniedCommand(flow, 'npm run new-two', '未列出', directory)
  const context = commandSupplementContext(flow)
  assert.equal(context.remaining, 1)
  assert.ok(flow.scopeCycle.pendingCommands.every((entry) => assessCommandSupplement(flow.cwd, entry, context).ok))
  assert.throws(() => supplementScopeCommands({}, flow, 'session'), /命令清单最多/)
  assert.equal(flow.stage, 'S2')
  assert.equal(flow.scopeCycle.pendingCommands.length, 2)
  assert.equal(flow.scopeCycle.draft.commands.length, SCOPE_COMMAND_MAX - 1)
})
