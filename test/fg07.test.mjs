import assert from 'node:assert/strict'
import test from 'node:test'
import { acceptanceLedger, scopeReadiness, testEvidenceRevisions } from '../lib/acceptance.js'
import { scopeCommandMatches } from '../lib/guard.js'
import { normalizePendingScope, scopeCommandCoveredInDirectory } from '../lib/scope.js'
import { commandCoveredBy, normalizeCommand, splitCommandChain } from '../lib/shellchain.js'

const cwd = process.cwd()
const file = 'packages/web/scripts/verify.mjs'
const listed = 'node scripts/verify.mjs [packages/web]'
const equivalent = 'node "./scripts/verify.mjs" [packages/web]'
const run = 'node "./scripts/verify.mjs"'
const criterion = (command = listed) => ({
  id: 'AC-1', when: '运行校验', then: '返回预期值',
  verification: { method: 'integration', procedure: '运行命令并核对断言', files: [file], commands: [command] },
})
const project = {
  ecosystems: [], hasPackageJson: true, scripts: {},
  readScripts: () => ({ found: true, scripts: {} }),
  hasPath: () => false,
  resolveExecutable: () => ({ found: true }),
}
const readiness = (commands, files, ac = criterion(), options = {}) =>
  scopeReadiness([ac], commands, files, { project, ...options })
const flowOf = (commands) => ({
  cwd, stage: 'S4', finished: false,
  scope: { frozen: true, data: { in_scope: { commands, files_expected_to_change: [file] }, acceptance_criteria: [criterion()] } },
})

test('FG-07 S1：清单与 AC 显式声明的拟新增脚本可供集成验收', () => {
  const pending = normalizePendingScope(cwd, { files_expected_to_change: [file], commands: [listed] })
  assert.deepEqual(pending.commandErrors, [])
  assert.deepEqual(pending.scope.commands, [listed])
  const result = readiness(pending.scope.commands, [file], criterion(equivalent))
  assert.deepEqual(result.blockers, [])
  assert.deepEqual(result.risks, [])
  assert.deepEqual(result.testCommands, [listed])
  assert.deepEqual(result.testFiles, [file])
  assert.ok(readiness([listed], ['packages/web/scripts']).risks.some(({ code }) => code === 'command-script-unresolved'))
  assert.ok(readiness([listed], [file], criterion(), {
    project: { ...project, resolveExecutable: () => ({ found: false }) },
  }).risks.some(({ code }) => code === 'command-runtime-missing'))
  assert.ok(readiness([], [file]).blockers.some(({ code }) => code === 'ac-command-not-authorized'))
  const wrapper = 'npm run test:new [packages/web]'
  assert.ok(readiness([wrapper], [file], criterion(wrapper)).risks.some(({ code }) => code === 'command-not-applicable'))
})

test('FG-07 S2/S4：两种运行模式与执行目录各有独立授权', () => {
  const directory = { dir: 'packages/web' }
  const matches = (commands, execution = run, location = directory) =>
    scopeCommandMatches(flowOf(commands), splitCommandChain(execution).segments, location)
  assert.equal(matches([listed]), true)
  assert.equal(matches([]), false)
  assert.equal(matches([listed], run, { dir: '.' }), false)
  assert.equal(matches([listed], 'node --test scripts/verify.mjs'), false)
  assert.equal(matches(['node --test scripts/verify.mjs [packages/web]']), false)
  assert.equal(matches(['node --test scripts/verify.mjs [packages/web]'], 'node --test "./scripts/verify.mjs"'), true)
  assert.equal(scopeCommandCoveredInDirectory([listed], run, 'packages/web'), true)
  assert.equal(scopeCommandCoveredInDirectory([listed], run, '.'), false)
  assert.equal(commandCoveredBy([listed], run), false)
  assert.equal(commandCoveredBy([listed], 'node ./scripts/verify.mjs && git status [.]'), false)
})

test('FG-07 仅匹配可证明等价的相对脚本路径', () => {
  assert.equal(commandCoveredBy(['node scripts/verify.mjs'], run), true)
  for (const alternate of [
    'node scripts/Verify.mjs', 'node ./scripts/../scripts/verify.mjs',
    'node scripts\\verify.mjs', 'node /scripts/verify.mjs', 'node scripts/verify.mjs arg',
    'node --check scripts/verify.mjs', 'node --test scripts/verify.mjs',
    'node "scripts/verify*.mjs"', 'node \'scripts/verify.mjs\'',
    '"C:/Other/node.exe" ./scripts/verify.mjs',
  ]) assert.equal(commandCoveredBy(['node scripts/verify.mjs'], alternate), false, alternate)
  const quoted = 'node "scripts/with  spaces.mjs"'
  assert.equal(normalizeCommand(quoted), quoted)
  assert.equal(normalizeCommand(quoted + ' && npm test'), quoted + ' && npm test')
  assert.equal(commandCoveredBy([quoted], 'node "scripts/with spaces.mjs"'), false)
  assert.equal(commandCoveredBy([quoted], '"C:/Other/node.exe" "scripts/with spaces.mjs"'), false)
})

test('FG-07 S4：实际命令、已声明目录、引用与退出码一起入账', () => {
  const snapshot = { id: 'a'.repeat(64), complete: true }
  const citation = { file, line: 1, anchor: 'assert.equal(actual, expected)' }
  const runtime = { cwd, scopeFiles: [file], evidenceSources: [{ file, lineCount: 1, lines: [citation.anchor] }] }
  const evidence = { ac: 'AC-1', status: 'pass', method: 'integration', version: snapshot.id, command: equivalent, exitCode: 0, citations: [citation] }
  const flow = flowOf([listed])
  const shellResult = (detail) => ({ type: 'shell.result', detail })
  const observed = { command: 'node "./scripts/verify.mjs"', dir: 'packages/web', exitCode: 0, assertions: { passed: 1, failed: 0 } }
  const ledger = (record = evidence) => {
    flow.test = { snapshot, acceptance: [record] }
    return acceptanceLedger(flow, snapshot, runtime).items[0]
  }
  flow.events = [shellResult(observed)]
  assert.deepEqual(testEvidenceRevisions(flow, [evidence], runtime), [])
  assert.equal(ledger().status, 'pass')
  assert.equal(ledger().observed.command, observed.command)
  for (const command of [run, 'node --test scripts/verify.mjs [packages/web]']) {
    assert.equal(ledger({ ...evidence, command }).status, 'uncovered')
  }
  assert.equal(ledger({ ...evidence, exitCode: 1 }).status, 'uncovered')
  assert.equal(ledger({ ...evidence, citations: [] }).status, 'uncovered')
  for (const detail of [{ ...observed, dir: '.' }, { ...observed, command: 'node scripts/verify.mjs' }]) {
    flow.events = [shellResult(detail)]
    assert.equal(ledger().observed, undefined)
    assert.equal(ledger().status, 'uncovered')
    assert.match(testEvidenceRevisions(flow, [evidence], runtime)[0], /没有这条命令的结果/)
  }
  flow.events = [shellResult({ ...observed, assertions: { failed: 1 } })]
  assert.match(testEvidenceRevisions(flow, [evidence], runtime)[0], /自报 1 条断言失败/)
  assert.equal(ledger().status, 'uncovered')
})
