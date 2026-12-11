import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { CANDIDATE_LIMIT, commandCandidates, sourceVerdicts } from '../lib/candidates.js'
import { projectProfile } from '../lib/profile.js'

// 候选命令表的意义：系统在批准时用来判 Agent 的那些事实（scripts、测试框架、子包），
// 要在 Agent 动手写清单之前就交给它。这里钉的是「交出去的形态」——命令可抄、出处可查、
// 与清单解析口径一致；以及「Agent 标的出处系统认不认」。

test('候选表：根 scripts 变成可抄的命令，生命周期钩子不进表', () => {
  const { items } = commandCandidates({
    scripts: { test: 'node --test', build: 'node build.mjs', pretest: 'node fix.mjs', postinstall: 'npm ci', prepare: 'husky' },
  })
  assert.deepEqual(items.map((item) => item.command), ['npm test', 'npm run build'])
  assert.equal(items[0].from, 'package.json:scripts.test')
  assert.equal(items[0].body, 'node --test')
  assert.equal(items[1].kind, 'script')
})

test('候选表：长 && 链只预览完整段，根命令、子包命令和出处保持原样', () => {
  const longChain = 'npm run lint&&  npm run check && node ' + 'long'.repeat(35) + ' && npm test'
  const profile = {
    scripts: { test: longChain },
    workspaceDirs: ['packages/web'],
    readScripts: () => ({ scripts: { build: longChain } }),
  }
  const { items } = commandCandidates(profile)
  const body = 'npm run lint&&  npm run check …（其余脚本省略，见出处）'
  assert.deepEqual(items, [
    { command: 'npm test', from: 'package.json:scripts.test', kind: 'script', dir: '.', body },
    { command: 'npm run build [packages/web]', from: 'packages/web/package.json:scripts.build', kind: 'script', dir: 'packages/web', body },
  ])
  const sources = items.map(({ command, from }) => ({ command, from }))
  assert.deepEqual(sourceVerdicts(items.map(({ command }) => command), sources, profile).verified, sources)
})

test('候选表：长脚本的引号、替换、转义、管道和控制结构均省略', () => {
  const long = 'x'.repeat(130)
  const scripts = {
    quoted: 'npm run lint && echo "one && two ' + long + '" && npm test',
    substitution: 'npm run lint && echo $(one && two ' + long + ') && npm test',
    escaped: 'npm run lint && echo one \\&& two ' + long + ' && npm test',
    piped: 'npm run lint | node ' + long + ' && npm test',
    control: 'if npm run lint && npm run check ' + long + '; then npm test; fi',
    keyword: 'rem text && npm run check ' + long,
    tooLongFirst: 'node ' + long + ' && npm test',
  }
  const { items } = commandCandidates({ scripts })
  for (const item of items) assert.equal(item.body, '…（脚本省略，见出处）', item.command)
})

test('候选表：短单行逐字保留，多行明确省略', () => {
  const scripts = {
    single: '  echo "a && b | c"  ',
    exactlyAtLimit: 'echo ' + 'x'.repeat(115),
    overLimit: 'echo ' + 'x'.repeat(116),
    multi: 'echo a\necho b',
    continued: 'echo a\\\r\n b',
    quotedLine: 'echo "a\nb"',
  }
  const { items } = commandCandidates({ scripts })
  assert.deepEqual(items.map((item) => item.body), [
    scripts.single,
    scripts.exactlyAtLimit,
    '…（脚本省略，见出处）',
    '…（多行脚本省略，见出处）',
    '…（多行脚本省略，见出处）',
    '…（多行脚本省略，见出处）',
  ])
})

test('候选表：测试框架的配置在，就给跑全量的直跑形态，出处是那个配置文件', () => {
  const { items } = commandCandidates({
    scripts: {},
    testRunners: ['vitest', 'go'],
    testRunnerFiles: { vitest: 'vitest.config.ts' },
  })
  assert.deepEqual(items.map((item) => item.command), ['npx vitest run', 'go test ./...'])
  assert.equal(items[0].from, 'vitest.config.ts')
  // 没有记录到具体配置文件时，出处写「测试框架配置」，不编一个文件名。
  assert.equal(items[1].from, '测试框架配置')
})

test('候选表：子包命令带目录后缀，只列开发常用脚本', () => {
  const { items } = commandCandidates({
    scripts: {},
    workspaceDirs: ['packages/web'],
    readScripts: () => ({ found: true, scripts: { build: 'node build.mjs', lint: 'eslint .', seed: 'node seed.mjs' } }),
  })
  assert.deepEqual(items.map((item) => item.command), [
    'npm run lint [packages/web]',
    'npm run build [packages/web]',
  ])
  assert.equal(items[0].dir, 'packages/web')
  assert.equal(items[0].from, 'packages/web/package.json:scripts.lint')
})

test('候选表：超过上限就截断，total 仍是真实条数', () => {
  const scripts = {}
  for (let index = 0; index < CANDIDATE_LIMIT + 10; index += 1) scripts['task' + index] = 'node task.mjs'
  const result = commandCandidates({ scripts }, { limit: 5 })
  assert.equal(result.items.length, 5)
  assert.equal(result.total, CANDIDATE_LIMIT + 10)
  assert.equal(result.truncated, true)
  const full = commandCandidates({ scripts }, { limit: Number.MAX_SAFE_INTEGER })
  assert.equal(full.items.length, full.total)
  assert.equal(full.total, CANDIDATE_LIMIT + 10)
  assert.equal(full.truncated, false)
})

test('候选表给的子包写法就是清单能解析的写法', async () => {
  const { parseScopeCommand } = await import('../lib/scope.js')
  const { items } = commandCandidates({
    scripts: {},
    workspaceDirs: ['packages/web'],
    readScripts: () => ({ found: true, scripts: { build: 'node build.mjs' } }),
  })
  const parsed = parseScopeCommand(items[0].command)
  assert.equal(parsed.command, 'npm run build')
  assert.equal(parsed.dir, 'packages/web')
  assert.equal(parsed.explicitDir, true)
})

test('projectProfile 读出 workspaces 子包，候选表端到端覆盖子包', () => {
  const root = mkdtempSync(join(tmpdir(), 'flowgate-candidates-'))
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: 'demo',
    scripts: { test: 'node --test' },
    workspaces: ['packages/*'],
  }))
  mkdirSync(join(root, 'packages', 'web'), { recursive: true })
  writeFileSync(join(root, 'packages', 'web', 'package.json'), JSON.stringify({
    name: 'web',
    scripts: { build: 'node build.mjs' },
  }))
  const profile = projectProfile(root)
  assert.deepEqual(profile.workspaceDirs, ['packages/web'])
  const { items } = commandCandidates(profile)
  assert.deepEqual(items.map((item) => item.command), ['npm test', 'npm run build [packages/web]'])
})

test('空目录：候选表是空的，不编任何命令', () => {
  const root = mkdtempSync(join(tmpdir(), 'flowgate-candidates-empty-'))
  const { items, total, truncated } = commandCandidates(projectProfile(root))
  assert.deepEqual(items, [])
  assert.equal(total, 0)
  assert.equal(truncated, false)
})

// 来源核验：三档结论必须互斥，且「没读到仓库」不能变成「全部对不上」——
// 那是误报，会把每一条命令都染成可疑。
const PROFILE = { scripts: { test: 'node --test', build: 'node build.mjs' } }

test('来源核验：命令与出处都在候选表里才算系统认得', () => {
  const verdicts = sourceVerdicts(['npm test', 'npm run build'], [
    { command: 'npm test', from: 'package.json:scripts.test' },
    { command: 'npm run build', from: 'package.json:scripts.build' },
  ], PROFILE)
  assert.deepEqual(verdicts.verified.map((entry) => entry.command), ['npm test', 'npm run build'])
  assert.deepEqual(verdicts.unverified, [])
  assert.deepEqual(verdicts.missing, [])
})

test('来源核验：出处写错就落到对不上，不因为命令本身合法就放过', () => {
  const verdicts = sourceVerdicts(['npm run lint'], [
    { command: 'npm run lint', from: 'package.json:scripts.lint' },
  ], PROFILE)
  assert.deepEqual(verdicts.verified, [])
  assert.deepEqual(verdicts.unverified.map((entry) => entry.command), ['npm run lint'])
})

test('来源核验：manual: 是明说的逃生口，不算编的；没标来源的单独记', () => {
  const verdicts = sourceVerdicts(['psql -c select 1', 'npm test'], [
    { command: 'psql -c select 1', from: 'manual:运维手册里的连通性检查' },
  ], PROFILE)
  assert.deepEqual(verdicts.manual.map((entry) => entry.command), ['psql -c select 1'])
  assert.deepEqual(verdicts.unverified, [])
  assert.deepEqual(verdicts.verified, [])
  assert.deepEqual(verdicts.missing, ['npm test'])
})

test('来源核验：没读到仓库就不下结论，不是把每条都判成对不上', () => {
  const verdicts = sourceVerdicts(['npm test'], [
    { command: 'npm test', from: 'package.json:scripts.test' },
  ], null)
  assert.deepEqual(verdicts, { verified: [], manual: [], newFile: [], unverified: [], missing: [] })
})

test('来源核验：宿主确认的新增脚本与命令的实际执行目录一致', () => {
  const sources = [
    { command: 'node --test "./test/new case.mjs"', from: 'new-file:test/new case.mjs' },
    { command: "node './new.cjs' 2>&1 | tail -5 [packages/web]", from: 'new-file:./packages\\web/new.cjs' },
    { command: 'npm test', from: 'package.json:scripts.test' },
    { command: 'bash -n check.sh', from: 'manual:构建手册' },
  ]
  const newFiles = ['test/new case.mjs', 'packages/web/new.cjs']
  const options = { newFiles, scopeFiles: newFiles }
  const verdicts = sourceVerdicts(sources.map(({ command }) => command), sources, PROFILE, options)
  assert.deepEqual(verdicts.newFile, sources.slice(0, 2))
  assert.deepEqual(verdicts.verified, [sources[2]])
  assert.deepEqual(verdicts.manual, [sources[3]])
  assert.deepEqual(verdicts.unverified, [])
  assert.deepEqual(sourceVerdicts([sources[0].command], sources, null, options).newFile, [sources[0]])
})

test('来源核验：缺少宿主确认、来源越界、目标不符或执行目录非法都说明原因', () => {
  const cases = [
    ['node test/existing.mjs', 'new-file:test/existing.mjs', /未经宿主确认/u],
    ['node test/new.mjs', 'new-file:../test/new.mjs', /相对文件路径/u],
    ['node ./test/new.mjs', 'new-file:C:\\test\\new.mjs', /相对文件路径/u],
    ['node --test test/new.mjs', 'new-file://share/test/new.mjs', /相对文件路径/u],
    ['node test/new.mjs 2>&1', 'new-file:', /相对文件路径/u],
    ['node test/other.mjs', 'new-file:test/new.mjs', /test\/other\.mjs.*test\/new\.mjs/u],
    ['node new.mjs [different]', 'new-file:test/new.mjs', /different\/new\.mjs.*test\/new\.mjs/u],
    ['node new.mjs [../test]', 'new-file:test/new.mjs', /执行目录/u],
    ['node new.mjs [test] [test]', 'new-file:test/new.mjs', /执行目录/u],
    ['node --test', 'new-file:test/new.mjs', /静态本地脚本目标/u],
    ['node test/other.mjs test/new.mjs', 'new-file:test/new.mjs', /静态本地脚本目标/u],
    ['echo test/new.mjs', 'new-file:test/new.mjs', /静态本地脚本目标/u],
    ['cd test && node new.mjs', 'new-file:test/new.mjs', /静态本地脚本目标/u],
  ]
  for (const [command, from, reason] of cases) {
    const verdicts = sourceVerdicts([command], [{ command, from }], PROFILE, { newFiles: ['test/new.mjs'] })
    assert.deepEqual(verdicts.newFile, [], command)
    assert.equal(verdicts.unverified[0]?.from, from, command)
    assert.match(verdicts.unverified[0]?.reason, reason, command)
  }
  const command = 'node test/new.mjs'
  const verdicts = sourceVerdicts([command], [{ command, from: 'new-file:test/new.mjs' }], PROFILE)
  assert.match(verdicts.unverified[0]?.reason, /未经宿主确认/u)
})

test('来源核验：完整 scope 清单可区分清单外路径和缺席未确认的清单内路径', () => {
  const sources = [
    { command: 'node test/outside.mjs', from: 'new-file:test/outside.mjs' },
    { command: 'node test/existing.mjs', from: 'new-file:test/existing.mjs' },
  ]
  const verdicts = sourceVerdicts(sources.map(({ command }) => command), sources, PROFILE, {
    newFiles: ['test/outside.mjs'],
    scopeFiles: ['test/existing.mjs'],
  })
  assert.deepEqual(verdicts.newFile, [])
  assert.match(verdicts.unverified[0]?.reason, /未列在 scope\.files_expected_to_change/u)
  assert.match(verdicts.unverified[1]?.reason, /已存在，或宿主无法确认它当前不存在/u)
})
