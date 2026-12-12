import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { acceptanceRejections, assertPointResults, normalizeAcceptance, normalizeSubmittedAngles, normalizeSubmittedDirections, pointResultProblems, reportAcceptance } from '../lib/findings.js'
import { normalizeCriteria, acceptanceLedger, annotateEvidenceRejections, assertEvidenceShape, evidenceShapeProblems, evidenceSignalOf, evidenceStateOf, grillReadiness, noAcceptanceDeclarationOf, remediationList, scopeOwnership, scopeReadiness, stageSummary, testEvidenceRevisions, testStall, TEST_STALL_LIMIT } from '../lib/acceptance.js'
import { assertExclusions } from '../lib/decisions.js'
import { acceptanceManifestHtml } from '../lib/index.js'
import { archiveDirectionPoints } from '../lib/subagents.js'
import { INLINE_EXEC, PARSE_ONLY, READONLY_VERSION, TEST_COMMAND, ecosystemsFor, needsOf, resolveExecutable } from '../lib/ecosystems.js'
import { isBroadCommand } from '../lib/shellchain.js'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { projectProfile } from '../lib/profile.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const snapshot = { id: 'a'.repeat(64), complete: true }
const sourceLines = Array.from({ length: 40 }, (_, index) => `// line ${index + 1}`)
sourceLines[11] = 'export function render() { return ui }'
const runtime = { status: 'verified', hostRevision: 'host-v1', clientRevision: 'client-v1', pageId: 'page-1', viewport: { width: 1440, height: 900 }, cwd: 'D:/Projects/demo', scopeFiles: ['src/ui.js'], evidenceSources: [{ file: 'src/ui.js', lineCount: sourceLines.length, lines: sourceLines }] }
// AC 必须自己声明用哪条命令证明它：S4 的覆盖判定只认这一处（commandProves）。
// 不写 commands 的 unit / integration 验收标准，任何命令都证明不了它。
const unit = { id: 'AC-1', when: '提交有效请求', then: '返回成功结果', verification: { method: 'unit', procedure: '运行请求断言', commands: ['node test/ui.test.mjs'] } }
const layout = { id: 'AC-2', when: '打开桌面界面', then: '输入框与表格左右对齐，宽度相同', verification: { method: 'visual', procedure: '用 inspectLayout 实测输入框与表格的左右边界' } }
const visual = { id: 'AC-3', when: '打开界面', then: '按钮颜色符合设计', verification: { method: 'visual', procedure: '核对截图' } }
const flowOf = (criteria = [unit]) => ({
  cwd: 'D:/Projects/demo',
  scope: { data: { acceptance_criteria: criteria, in_scope: { files_expected_to_change: ['src/ui.js'], commands: ['node test/ui.test.mjs'] } } },
  events: [shellEvent({ command: 'node test/ui.test.mjs', dir: '.', exitCode: 0 })],
})
const evidence = (ac = 'AC-1', overrides = {}) => ({ ac, status: 'pass', method: 'unit', summary: '实际运行断言：1 项通过', citations: [{ file: 'src/ui.js', line: 12, anchor: 'export function render() {' }], command: 'node test/ui.test.mjs', exitCode: 0, version: snapshot.id, ...overrides })
const report = (acceptance, overrides = {}) => ({ snapshot: { ...snapshot }, acceptance, ...overrides })
const layoutEvidenceId = 'a0a0a0a0-1111-4111-8111-a0a0a0a0a0a0'
const measured = (overrides = {}) => evidence('AC-2', { evidenceId: layoutEvidenceId, method: 'visual', summary: '浏览器 getBoundingClientRect 实际测量', runtime: { hostRevision: runtime.hostRevision, clientRevision: runtime.clientRevision, pageId: runtime.pageId, viewport: { ...runtime.viewport } }, measurements: [{ element: 'input', reference: 'table', left: 24, right: 800, referenceLeft: 24, referenceRight: 800 }], ...overrides })
const receiptFor = (entry, overrides = {}) => ({ id: entry.evidenceId, version: entry.version, ...entry.runtime, measurements: structuredClone(entry.measurements), at: '2026-11-19T15:00:00.000Z', ...overrides })
// 模拟宿主采集回执；每次修改几何数据的试验都显式提供对应回执。
runtime.layoutEvidence = [receiptFor(measured())]
const statusOf = (flow, current = snapshot, live = runtime) => acceptanceLedger(flow, current, live).items[0].status

test('FG-05 S1 和 S4 按同一条时序判定拒绝本流程的结项依赖', () => {
  const commands = unit.verification.commands
  const files = ['src/ui.js']
  const cases = [
    ['manual', '流程已结项', 'flowgate_status 显示结项方式与门禁序列', '读取回执', 'when'],
    ['unit', '打开当前流程状态', 'closure.kind = passed', '运行状态断言', 'then'],
    ['unit', '调用状态接口', '返回有效结果', '本流程结项后调用 flowgate_status', 'verification.procedure'],
    ['manual', '调用状态接口', '返回本流程的结项方式', '读取状态回执', 'then'],
    ['manual', '结项后读取状态', '显示完成方式', '核对状态回执', 'when'],
    ['unit', 'Read this workflow', 'terminal: "accepted_with_gaps"', 'Assert the result', 'then'],
  ]
  for (const [method, when, then, procedure, field] of cases) {
    const criterion = { ...unit, when, then, verification: { method, procedure, files, ...(method === 'unit' ? { commands } : {}) } }
    const flow = flowOf([criterion])
    const { risks } = scopeReadiness([criterion], method === 'unit' ? commands : [], files)
    const risk = risks.find(({ code }) => code === 'closure-dependent-ac')
    assert.deepEqual(risk?.acs, ['AC-1'], when)
    assert.deepEqual(risk.fields, ['acceptance_criteria[0].' + field], when)
    const proof = evidence('AC-1', { method })
    flow.review = report([proof])
    const reviewLedger = acceptanceLedger(flow, snapshot, runtime)
    assert.equal(reviewLedger.items[0].status, 'uncovered', when)
    assert.match(reviewLedger.items[0].reason, /S4 必须在结项前完成/)
    assert.ok(risk.message.includes(reviewLedger.items[0].reason))
    flow.test = report([proof])
    const testLedger = acceptanceLedger(flow, snapshot, runtime)
    assert.deepEqual(testLedger.items, reviewLedger.items)
    assert.equal(testLedger.counts.uncovered, 1)
    assert.deepEqual(evidenceStateOf(flow, testLedger), [{ id: 'AC-1', status: 'missing', reason: reviewLedger.items[0].reason }])
    flow.finished = true
    flow.closure = { kind: 'accepted_with_gaps' }
    assert.deepEqual(acceptanceLedger(flow, snapshot, runtime), testLedger)
  }
})

test('FG-05 允许验证夹具结项、结项前 pending 与包含相同术语的可执行行为', () => {
  const cases = [
    ['另一条流程结项后', 'status 返回该流程已结项', '读取其结项方式'],
    ['创建一个独立流程并结项', '结项后显示结项方式', '运行断言核对 closure.kind = passed'],
    ['加载已结项的夹具流程', 'closure.kind = passed', '运行 fixture 断言'],
    ['本流程结项前', '本流程结项状态为 pending，结项证据不可用', '读取当前流程的结项证据不可用状态'],
    ['当前流程尚未结项', '返回本流程结项方式字段，字段值为空', '运行断言'],
    ['打开当前流程', '显示结项按钮，closure 字段存在', '检查界面及字段结构'],
    ['打开帮助页', '显示「结项后可查看证据」提示', '核对文案'],
    ['运行结束钩子测试', '支持 passed 值', '断言 closure.kind = passed'],
    ['Finish another workflow', 'terminal: "passed"', 'Read closure evidence'],
  ]
  for (const [when, then, procedure] of cases) {
    const files = ['src/ui.js']
    const criterion = { ...unit, when, then, verification: { ...unit.verification, files, procedure } }
    const { risks } = scopeReadiness([criterion], criterion.verification.commands, files)
    assert.ok(!risks.some(({ code }) => code === 'closure-dependent-ac'), when)
    const flow = flowOf([criterion])
    flow.test = report([evidence()])
    assert.equal(statusOf(flow), 'pass', when)
  }
})

test('N04 按正常报告入口聚合跨方向验收并保留冲突来源', () => {
  const flow = flowOf()
  const client = { id: 'client', name: '客户端', acceptance: [evidence()] }
  const integration = { id: 'integration', name: '集成', acceptance: [evidence()] }
  const submit = (directions = [client, integration]) => {
    flow.test = report(reportAcceptance(flow, directions, undefined, snapshot))
    return acceptanceLedger(flow, snapshot, runtime).items[0]
  }
  assert.equal(submit().status, 'pass')
  assert.equal(submit([integration, client]).status, 'pass')
  integration.acceptance = [evidence('AC-1', { status: 'fail', summary: '集成断言失败' })]
  const conflicting = submit()
  assert.equal(conflicting.status, 'fail')
  assert.deepEqual(conflicting.conflict.map(({ origin, status }) => [origin.id, status]), [
    ['client', 'pass'], ['integration', 'fail'],
  ])
  assert.deepEqual(submit([integration, client]), conflicting)
  integration.acceptance = [evidence('AC-1', { status: 'uncovered' })]
  assert.equal(submit().status, 'uncovered')
  assert.equal(submit([integration, client]).status, 'uncovered')
  integration.acceptance = [evidence('AC-1', { exitCode: 1 })]
  assert.equal(submit().status, 'uncovered')
  assert.equal(submit([integration, client]).status, 'uncovered')
})

test('N05 手工报告入口收录格式变体并只拒绝问题证据', () => {
  const flow = flowOf()
  const excess = Array.from({ length: 21 }, () => ({ file: 'src/ui.js', line: 12, anchor: 'export function render() {' }))
  const acceptance = reportAcceptance(flow, [], [
    evidence(' ac-1 ', { status: ' PASS ', method: ' UNIT ' }),
    evidence('不存在'), null, evidence('AC-1', { citations: excess }),
  ], snapshot)
  assert.equal(acceptance[0].ac, 'AC-1')
  assert.deepEqual(acceptance.slice(1).map(({ index, rejection }) => [index, rejection.code]), [
    [1, 'unknown-ac'], [2, 'invalid-record'], [3, 'citation-limit'],
  ])
  flow.test = report(acceptance)
  assert.equal(statusOf(flow), 'pass')
})

test('证据状态沿用当次账本，引用拒收与快照变化均可见', () => {
  const flow = flowOf()
  const currentState = (current = snapshot) => evidenceStateOf(flow, acceptanceLedger(flow, current, runtime))[0]
  const malformed = evidence('AC-1', { citations: 'invalid' })
  flow.test = report(reportAcceptance(flow, [], [malformed], snapshot))
  assert.deepEqual(currentState(), { id: 'AC-1', status: 'missing', reason: '文件引用必须是数组' })
  flow.test = report(reportAcceptance(flow, [], [evidence()], snapshot))
  assert.equal(currentState().status, 'verified')
  assert.equal(currentState({ ...snapshot, id: 'b'.repeat(64) }).status, 'missing')
  flow.test = report(reportAcceptance(flow, [], [evidence('AC-1', {
    status: 'excluded', excludeReason: '缺少运行环境', probe: { command: 'node test/ui.test.mjs', exitCode: 1, failure: '环境不可用' },
  })], snapshot))
  assert.equal(currentState().status, 'excluded')
})

test('自动报告汇总保留子报告的逐项拒收出处与已声明的旧版本', () => {
  const flow = flowOf()
  const direction = { id: 'integration', name: '集成' }
  direction.acceptance = normalizeAcceptance(flow, [null, evidence(' ac-1 ', { version: 'old' })], direction)
  const acceptance = reportAcceptance(flow, [direction], undefined, snapshot)
  assert.deepEqual(acceptanceRejections(acceptance), [{
    ac: '', index: 0, origin: { id: 'integration', name: '集成' },
    rejection: { code: 'invalid-record', reason: '验收证据必须是对象' },
  }])
  assert.equal(acceptance[1].version, 'old')
  flow.test = report(acceptance)
  assert.equal(statusOf(flow), 'uncovered')
  assert.match(acceptanceLedger(flow, snapshot, runtime).items[0].reason, /验收证据版本与当前代码版本不一致/)
})

test('规范化只认声明：正文含 width / align 也不改方法，缺声明留空', () => {
  const normalized = normalizeCriteria([layout, { id: '缺方法声明', when: '出现错误', then: '显示提示' }, unit])
  assert.equal(normalized[0].verification.method, 'visual')
  assert.equal(normalized[0].verification.tolerancePx, 1)
  // 声明优先：正文写着「宽度相同」也不许替人改方法，unit 就是 unit。
  assert.equal(normalizeCriteria([{ ...layout, verification: { method: 'unit', procedure: '跑断言' } }])[0].verification.method, 'unit')
  assert.equal(normalized[0].when, layout.when)
  assert.equal(normalized[0].then, layout.then)
  assert.ok(normalized[0].verification.procedure)
  assert.equal(normalized[1].verification.method, '')
  assert.equal(normalized[1].verification.procedure, '')
  assert.deepEqual(normalized[2], unit)
  assert.deepEqual(normalizeCriteria(null), [])
  assert.equal(normalizeCriteria([{ ...layout, verification: { method: 'visual', tolerancePx: -1 } }])[0].verification.tolerancePx, 1)
  assert.equal(normalizeCriteria([{ ...layout, verification: { method: 'visual', tolerancePx: 0 } }])[0].verification.tolerancePx, 0)
})

test('冻结前的验收方案体检：没写 verification.commands 是硬阻塞，不是风险', () => {
  const criteria = [
    { id: 'AC-1', when: '跨模块调用', then: '夹具联动成功', verification: { method: 'integration', procedure: '运行集成用例' } },
  ]
  const readiness = scopeReadiness(criteria, [], ['src/auth/session.ts'])
  assert.deepEqual(readiness.blockers.map((item) => item.code), ['ac-without-command'])
  assert.deepEqual(readiness.blockers[0].acs, ['AC-1'])
  assert.match(readiness.blockers[0].message, /没写 verification\.commands/)
})

test('写了命令但清单里没有测试命令、也没有测试文件时给出缺口，不拦截', () => {
  const criteria = [
    { id: 'AC-1', when: '跨模块调用', then: '夹具联动成功', verification: { method: 'integration', procedure: '运行集成用例', commands: ['node scripts/build.mjs'], files: ['src/auth/session.ts'] } },
  ]
  const readiness = scopeReadiness(criteria, ['node scripts/build.mjs'], ['src/auth/session.ts'])
  assert.deepEqual(readiness.blockers, [])
  assert.deepEqual(readiness.risks.map((item) => item.code), ['no-test-command', 'integration-without-test-file'])
  assert.deepEqual(readiness.risks[0].acs, ['AC-1'])
  assert.match(readiness.risks[0].message, /声明了可执行验证（集成测试）/)
  assert.match(readiness.risks[0].message, /现有 1 条都不是测试命令/)
  assert.match(readiness.risks[1].message, /没有任何测试文件/)
  assert.match(readiness.risks[1].message, /S3 评审会要求回 S1 调 scope/)
})

test('清单写对了但机器上没有这个可执行体时给出缺口，仓库没声明该生态就不误报', () => {
  const criteria = [{ id: 'AC-1', when: '跑测试', then: '全部通过', verification: { method: 'unit', procedure: '运行用例', commands: ['node test/host.test.mjs'] } }]
  const project = (ecosystems, found) => ({
    ecosystems,
    resolveExecutable: (token) => ({ found: found.includes(token), path: found.includes(token) ? '/usr/bin/' + token : null, source: 'path' }),
  })
  const missing = scopeReadiness(criteria, ['node test/host.test.mjs', 'php -l index.php'], ['test/host.test.mjs'], {
    project: project(['node'], []),
  })
  const runtime = missing.risks.find((item) => item.code === 'command-runtime-missing')
  assert.ok(runtime, JSON.stringify(missing.risks))
  assert.deepEqual(runtime.commands, ['node test/host.test.mjs'])
  assert.match(runtime.message, /找不到/)
  assert.match(runtime.message, /绝对路径/)
  // php 没在仓库里声明：空目录里写 php 命令无从判断，跳过比误报有用。
  assert.ok(!runtime.commands.includes('php -l index.php'))
  // 找得到就不报；绝对路径与登记名同样按可执行体核对。
  const found = scopeReadiness(criteria, ['node test/host.test.mjs'], ['test/host.test.mjs'], {
    project: project(['node'], ['node']),
  })
  assert.deepEqual(found.risks.map((item) => item.code), ['no-test-command'].filter(() => false))
  // 没有 project 时跑不跑得起来那一层不参与：老调用点与未知工作区不受影响。
  assert.ok(!scopeReadiness(criteria, ['node test/x.mjs'], ['test/x.mjs']).risks.some((item) => item.code === 'command-runtime-missing'))
})

test('每个生态都登记了「它靠谁才能跑」：包管理器指向解释器，自包含的留空', () => {
  for (const [name, deps] of [
    ['npm', ['node']], ['pnpm', ['node']], ['yarn', ['node']], ['npx', ['node']], ['corepack', ['node']],
    ['composer', ['php']],
    ['pip', ['python', 'python3', 'py']], ['poetry', ['python', 'python3', 'py']], ['uv', ['python', 'python3', 'py']],
    ['bundle', ['ruby']], ['gem', ['ruby']],
    ['mvn', ['java']], ['gradlew', ['java']],
    ['prove', ['perl']],
    ['luarocks', ['lua', 'luajit']],
    ['cargo', ['rustc']],
    ['mix', ['elixir']],
  ]) {
    assert.deepEqual(needsOf(name), deps, name)
  }
  // 自包含的生态留空：解释器就是那个工具本身，没有额外一层可查。
  for (const name of ['go', 'dotnet', 'deno', 'bash', 'pwsh', 'cmd', 'make']) {
    assert.deepEqual(needsOf(name), [], name)
  }
  // 名字先归一化再查表：带目录、带 Windows 扩展名的写法认得出同一条。
  assert.deepEqual(needsOf('C:/tools/npm.cmd'), ['node'])
  assert.deepEqual(needsOf('C:\\tools\\npm.cmd'), ['node'])
  assert.deepEqual(needsOf('"npm"'), ['node'])
  // 没登记的名字不猜。
  assert.deepEqual(needsOf('some-unknown-tool'), [])
})

test('免授权解析只接受明确的单文件形式，不接纳启动选项或隐式配置', () => {
  for (const command of [
    'node --check file.js', 'nodejs -c file.js', 'php -l index.php', 'php --syntax-check index.php',
    'bash -n script.sh', 'sh -n script.sh', 'zsh -n script.sh', 'dash -n script.sh',
    'node --check "目录/文件 名.js"', "node --check '目录/文件 名.js'",
    'node --check C:/repo/file.js', 'node --check C:\\repo\\file.js',
  ]) assert.equal(PARSE_ONLY.test(command), true, command)
  for (const command of [
    '', 'node --check', 'node --check a.js b.js', 'node --check --require',
    'node --require ./hook.cjs --check file.js', 'node --check file.js --require ./hook.cjs',
    'node --import ./hook.mjs --check file.js', 'node --check file.js --import ./hook.mjs',
    'node --loader ./hook.mjs --check file.js', 'node --check file.js --loader ./hook.mjs',
    'node --check "file.js" --require ./hook.cjs', 'node --check *', 'node --check [ab].js', 'node --check \\--require=./hook.cjs',
    'node --check file.js\n', 'node --check file.js\r\n', 'node --check ""',
    'node --check "--require"', 'node --check "file.js\n--require hook.cjs"',
    'bash +n script.sh', 'bash -n script.sh +n', 'bash -n script.sh -c echo',
    'bash -c echo -n script.sh', 'bash -nc echo', 'php -l index.php -r echo',
    'php -r echo -l index.php', 'php -l --run=echo', 'perl -c script.pl', 'ruby -c script.rb',
    'tsc --noEmit', 'tsc --noEmit file.ts', 'deno check file.ts',
  ]) assert.equal(PARSE_ONLY.test(command), false, command)
})

test('版本规则逐条退出且不继承任意尾参或其他生态的选项', () => {
  for (const command of [
    'node --version', 'npm --version', 'node -v', 'npm -v', 'nodejs --version',
    'python -V', 'py --version', 'pip --version', 'php -v', 'composer -V',
    'go version', 'cargo -V', 'java -version', 'javac --version', 'dotnet --version',
    'mvn --version', 'gradle -v',
    'ruby --version', 'bundle -v', 'perl -v', 'luarocks --version', 'bash --version',
    'pwsh --version', 'make --version', 'command -v node', 'where node', 'npm --version\t',
  ]) assert.equal(READONLY_VERSION.test(command), true, command)
  for (const command of [
    '', 'node --version file.js', 'npm --version --require hook.cjs', 'python -v',
    'pip -V', 'gofmt version', 'go --version', 'ruby -v', 'lua -v', 'cmd --version',
    'sh --version', 'node --version\n', 'node --version\r\n', 'where node npm',
    'mvnw --version', 'mvnw -v', 'gradlew --version', 'gradlew -v', './gradlew --version',
    'node --version'.padEnd(1024, ' ') + '--require hook.cjs',
  ]) assert.equal(READONLY_VERSION.test(command), false, command)
})

test('内联执行按解释器标志区分大小写并识别相邻、组合、引号及路径写法', () => {
  const embedded = new RegExp(INLINE_EXEC.source, 'u')
  for (const command of [
    'node -e1', 'node -pe1', 'node --eval=1', 'node --print 1', 'nodejs -p1', 'bun -e1',
    'npx -c echo', 'python -c1', 'python3 -Ic1', 'py -Ec1', 'perl -E1', 'perl -we1',
    'ruby -ne1', 'ruby -W2e1', 'ruby -0777ne1', 'perl -0777ne1', 'perl -l0777e1', 'php -nr1', 'php --run=1', 'php -R1', 'php -E1', 'php -nE1', 'php -E "echo 1;"', 'php --process-end=1', 'elixir -e 1', 'iex --eval 1',
    'lua -e1', 'luajit -e1', 'deno eval 1', 'bash -xc echo', 'sh -c echo',
    'pwsh -COMMAND echo', 'powershell -enc QQ==', 'pwsh -CommandWithArgs echo', 'cmd /Cecho',
    'NODE.EXE -e1', 'C:/工具/node.exe -e1', 'C:\\工具\\python.exe -c1',
    '"C:/Program Files/node.exe" -e1', "'/usr/bin/perl' -E1",
    'n"od"e -"e"1', '"node" "-e"1', 'node --require hook.cjs -e1',
    'node --version -e1', 'php -l index.php -r1', 'node \\-e1', 'n\\ode -\\e1',
  ]) {
    assert.equal(INLINE_EXEC.test(command), true, command)
    assert.equal(embedded.test(command), true, '嵌入 source：' + command)
  }
  for (const command of [
    '', 'python -E', 'python -E script.py', 'python -e1', 'node -E1', 'node --Eval=1',
    'node --check file.js', 'node -c file.js', 'php -l index.php', 'php -e index.php', 'php -F script.php', 'php -nFscript.php', 'php --process-file script.php',
    'perl -c file.pl', 'ruby -c file.rb', 'bash -n script.sh', 'bash +n script.sh',
    'npm -e1', 'pip -c1', 'go -e1', 'mix -e1', 'cmd -c echo', 'deno --eval 1',
    'notnode -e1', 'node-helper -e1', 'node --evaluation=1',
  ]) {
    assert.equal(INLINE_EXEC.test(command), false, command)
    assert.equal(embedded.test(command), false, '嵌入 source：' + command)
  }
})

test('严格执行规则不收紧体检的测试、宽泛命令和生态依赖识别', () => {
  for (const command of ['npm run test -- --coverage', 'NODE --test test/x.mjs', 'python -m pytest -q', 'deno test --allow-all', 'composer run test']) {
    assert.equal(TEST_COMMAND.test(command), true, command)
  }
  for (const command of ['npm *', 'PYTHON *', 'php *', 'deno *', '*']) {
    assert.equal(isBroadCommand(command), true, command)
  }
  // S1 与执行侧只承认同一组有界模式。
  // 不按子命令逐个列举——列举只能覆盖想到的那几个，`npm x *`、`uv run *` 这类就漏了。
  for (const command of [
    'npm exec *', 'npm exec --package *', 'npm x *', 'pnpm exec *', 'pnpm dlx *', 'yarn dlx *', 'bun x *',
    'uvx *', 'uv run *', 'pipx run *', 'cargo install *', 'go install *', 'docker run *', 'composer global require *',
    // yarn 1 的 run 找不到 script 会回退到 node_modules/.bin，bun run 能直接跑文件：都不算有界。
    'yarn run *', 'bun run *',
  ]) {
    assert.equal(isBroadCommand(command), true, command)
  }
  // 清单条目可以带执行目录（`node * [.]`）：只给超宽命令加一个方括号后缀就能把它洗成
  // 「看起来限定在某目录」的合规条目，所以超宽判定必须穿透后缀看命令本身。
  for (const command of ['npm * [.]', 'node * [packages/web]', '* [packages/web]', 'PYTHON * [ a/b ]']) {
    assert.equal(isBroadCommand(command), true, command)
  }
  // 具体命令带后缀不算超宽：后缀不是命令的一部分。
  // `npm run *` 是登记表里声明过的有界通配（只能在 scripts 里选），是唯一放过的写法。
  for (const command of ['npm run *', 'npm run * [packages/web]', 'pnpm run *', 'node test/host.test.mjs [.]', 'npm test', 'npm run build']) {
    assert.equal(isBroadCommand(command), false, command)
  }
  for (const [token, ids] of [
    ['"C:/工具/NODE.EXE"', ['node']], ['C:\\tools\\python3.exe', ['python']],
    ['"./gradlew.bat"', ['java']], ['bun', ['node']], ['some-unknown-tool', []],
  ]) assert.deepEqual(ecosystemsFor(token), ids, token)
  assert.deepEqual(needsOf('"C:/工具/NPM.CMD"'), ['node'])
  assert.deepEqual(needsOf('C:\\tools\\pip3.exe'), ['python', 'python3', 'py'])
  const readiness = scopeReadiness([{ ...unit, verification: { ...unit.verification, commands: ['python -E -m pytest -q'] } }], ['python -E -m pytest -q', 'deno test --allow-all'], ['test/example.test.js'])
  assert.ok(!readiness.risks.some((risk) => risk.code === 'no-test-command'))
  // 超宽命令是硬阻塞：`npm exec *` 等于授权安装并运行任意第三方包，不是「缺口，需显式接受」。
  const overBroad = scopeReadiness([{ ...unit, verification: { ...unit.verification, commands: ['npm exec *'] } }], ['npm exec *'], ['test/example.test.js'])
  const broadBlocker = overBroad.blockers.find((item) => item.code === 'over-broad-command')
  assert.deepEqual(broadBlocker?.commands, ['npm exec *'])
  assert.match(broadBlocker.message, /npm exec/)
  assert.ok(overBroad.blockers.some((item) => item.code === 'ac-command-not-authorized'))
})

test('G78 S1 对命令链的任一超宽段给出硬阻塞', () => {
  const files = ['src/ui.js']
  for (const command of [
    'npm * && npm test',
    'npm test && npm * && npm run build',
    'npm test && npm * [packages/web]',
    'npm * 2>&1 | tail -5 && npm test',
    'npm test && npm * 2>&1 | tail -5 [packages/web]',
  ]) {
    assert.equal(isBroadCommand(command), true, command)
    const criterion = { ...unit, verification: { ...unit.verification, commands: [command], files } }
    const { blockers } = scopeReadiness([criterion], [command], files)
    assert.deepEqual(blockers.filter(({ code }) => code === 'over-broad-command').flatMap(({ commands }) => commands), [command])
  }
})

test('G78 S1 对裸星条目给出任意命令的专属提示', () => {
  const files = ['src/ui.js']
  const command = '* [packages/web]'
  const criterion = { ...unit, verification: { ...unit.verification, commands: [command], files } }
  const { blockers } = scopeReadiness([criterion], [command], files)
  const blocker = blockers.find(({ code }) => code === 'over-broad-command')
  assert.deepEqual(blocker?.commands, [command])
  assert.match(blocker.message, /任意命令/)
})

test('G78 引号内分隔符和有界命令不触发超宽判定', () => {
  const files = ['src/ui.js']
  for (const command of [
    'git log --grep="fix && notes" && npm test',
    "git log --grep='fix; notes | summary' && npm test",
    'npm run * && npm test [packages/web]',
    'npm test && pnpm run * 2>&1 | tail -5',
  ]) {
    assert.equal(isBroadCommand(command), false, command)
    const criterion = { ...unit, verification: { ...unit.verification, commands: [command], files } }
    const { blockers } = scopeReadiness([criterion], [command], files)
    assert.equal(blockers.some(({ code }) => code === 'over-broad-command'), false, command)
  }
})

test('带目录的写法相对仓库根解析：宿主进程 cwd 不是仓库根时也不误报', () => {
  const root = process.cwd()
  // 相对路径按调用方给的 cwd 解析，而不是按宿主进程的 cwd。
  const here = resolveExecutable('./package.json', { cwd: root })
  assert.equal(here.found, true)
  assert.equal(here.source, 'relative')
  assert.equal(here.path, join(root, 'package.json'))
  // 换个 cwd 就找不到：证明用的是传入的 cwd，不是 process.cwd()。
  assert.equal(resolveExecutable('./package.json', { cwd: join(root, 'lib') }).found, false)
  // 绝对路径直接查，不走 cwd。
  const absolute = resolveExecutable(process.execPath, { cwd: join(root, 'lib') })
  assert.equal(absolute.found, true)
  assert.equal(absolute.source, 'absolute')
  // 空 token 不猜。
  assert.equal(resolveExecutable('   ').source, 'empty')
  assert.equal(resolveExecutable('   ').reason, 'empty')
})

test('可执行性体检不只看名字：同名目录、没有执行位的文件都不算找到', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-exec-'))
  try {
    // 同名目录：`existsSync` 会说「找到了」，真到执行时是 126/127。
    mkdirSync(join(dir, 'tool-dir'))
    const asDir = resolveExecutable('./tool-dir', { cwd: dir })
    assert.equal(asDir.found, false)
    assert.equal(asDir.reason, 'directory')
    // PATH 上撞到同名目录不算找到，继续往后找。
    assert.equal(resolveExecutable('tool-dir', { pathDirs: [dir], platform: 'linux' }).reason, 'directory')
    // 文件但 POSIX 下没有执行位：要先 `chmod +x`。
    writeFileSync(join(dir, 'tool-file'), '#!/bin/sh\n')
    chmodSync(join(dir, 'tool-file'), 0o644)
    assert.equal(resolveExecutable('./tool-file', { cwd: dir, platform: 'linux' }).reason, 'not-executable')
    // Windows 的可执行性写在扩展名上（PATHEXT），不看权限位。
    assert.equal(resolveExecutable('./tool-file', { cwd: dir, platform: 'win32' }).found, true)
    // 加上执行位后 POSIX 下才算找到（Windows 上 chmod 不落执行位，跳过这一半）。
    chmodSync(join(dir, 'tool-file'), 0o755)
    if (process.platform !== 'win32') {
      const asExec = resolveExecutable('./tool-file', { cwd: dir, platform: 'linux' })
      assert.equal(asExec.found, true)
      assert.equal(asExec.reason, '')
    }
    // 不存在的路径给 missing，与「是文件夹」「没权限」区分开，文案才能分三种说。
    assert.equal(resolveExecutable('./nope', { cwd: dir }).reason, 'missing')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('工具在、它依赖的解释器不在时照样报缺口，并点名缺的是哪一层', () => {
  const criteria = [{ id: 'AC-1', when: '跑测试', then: '全部通过', verification: { method: 'unit', procedure: '运行用例', commands: ['npm test'] } }]
  const project = (ecosystems, found) => ({
    ecosystems,
    resolveExecutable: (token) => ({ found: found.includes(token), path: found.includes(token) ? '/usr/bin/' + token : null, source: 'path' }),
  })
  // npm 本身是 node 程序：npm 在、node 不在，命令到 S2 照样 127。
  const viaTool = scopeReadiness(criteria, ['npm test'], [], { project: project(['node'], ['npm']) })
  assert.deepEqual(viaTool.risks.map((item) => item.code), ['command-runtime-missing'])
  assert.deepEqual(viaTool.risks[0].commands, ['npm test'])
  assert.match(viaTool.risks[0].message, /npm 在，但它需要的 node 不在/)
  // 依赖也在就不报。
  const both = scopeReadiness(criteria, ['npm test'], [], { project: project(['node'], ['npm', 'node']) })
  assert.ok(!both.risks.some((item) => item.code === 'command-runtime-missing'))
  // 候选写法任一存在即算通过：python / python3 的命名差异不该判成缺。
  const candidate = scopeReadiness(criteria, ['uv sync'], [], { project: project(['python'], ['uv', 'python3']) })
  assert.ok(!candidate.risks.some((item) => item.code === 'command-runtime-missing'))
  const candidateGone = scopeReadiness(criteria, ['uv sync'], [], { project: project(['python'], ['uv']) })
  // uv sync 不是测试命令，会先多出一条 no-test-command：按 code 取，不赌顺序。
  const candidateRisk = candidateGone.risks.find((item) => item.code === 'command-runtime-missing')
  assert.ok(candidateRisk, JSON.stringify(candidateGone.risks))
  assert.match(candidateRisk.message, /uv 在，但它需要的 python 或 python3 或 py 不在/)
  // 首 token 也不在时第一层就收下，不再顺依赖查第二层：缺口只出一条，命令不重复记。
  const headGone = scopeReadiness(criteria, ['npm test', 'npm run build'], [], { project: project(['node'], []) })
  assert.equal(headGone.risks.filter((item) => item.code === 'command-runtime-missing').length, 1)
  const headRisk = headGone.risks.find((item) => item.code === 'command-runtime-missing')
  assert.deepEqual(headRisk.commands, ['npm test', 'npm run build'])
  assert.match(headRisk.message, /命令本身找不到/)
  // 仓库没声明这个生态：跳过比误报有用。
  const skipped = scopeReadiness(criteria, ['composer install'], [], { project: project(['node'], ['composer']) })
  assert.ok(!skipped.risks.some((item) => item.code === 'command-runtime-missing'))
})

test('清单里的脚本名要在它真正执行的目录里找：monorepo 后缀不误报，根目录缺脚本才报', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-scripts-'))
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node scripts/run-tests.mjs' } }))
    mkdirSync(join(dir, 'packages', 'web'), { recursive: true })
    writeFileSync(join(dir, 'packages', 'web', 'package.json'), JSON.stringify({ scripts: { build: 'node build.mjs' } }))
    mkdirSync(join(dir, 'scripts'))
    writeFileSync(join(dir, 'scripts', 'run-tests.mjs'), '')
    writeFileSync(join(dir, 'packages', 'web', 'build.mjs'), '')
    const project = projectProfile(dir)
    const criteria = [{ id: 'AC-1', when: '构建', then: '产出成功', verification: { method: 'unit', procedure: '跑构建', commands: ['npm run build [packages/web]'] } }]
    // 根 package.json 没有 build，但后缀指明去 packages/web 找：一条正确的命令不能判成脚本不存在。
    const ok = scopeReadiness(criteria, ['npm run build [packages/web]'], [], { project })
    assert.ok(!ok.risks.some((item) => item.code === 'command-not-applicable'), JSON.stringify(ok.risks))
    assert.ok(!ok.risks.some((item) => item.code === 'command-script-unresolved'), JSON.stringify(ok.risks))
    // 根目录确实没有这个脚本时才报，并且报的是原文（用户要对得上号）。
    const missing = scopeReadiness(criteria, ['npm run build'], [], { project })
    const risk = missing.risks.find((item) => item.code === 'command-not-applicable')
    assert.ok(risk, JSON.stringify(missing.risks))
    assert.deepEqual(risk.commands, ['npm run build'])
    // 目录后缀只认流程根之内：越界的目录不读，也不当成「那里没有 package.json」去猜。
    assert.deepEqual(project.readScripts('..'), { found: false, scripts: {} })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('脚本名对了但脚本体点名的文件不在时给缺口：静态体检不能只看键名', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-scripts-'))
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      scripts: { test: 'node scripts/run-tests.mjs', build: 'tsc -p tsconfig.json', lint: 'vitest run' },
    }))
    mkdirSync(join(dir, 'scripts'))
    writeFileSync(join(dir, 'tsconfig.json'), '{}')
    const project = projectProfile(dir)
    // test 指向的 scripts/run-tests.mjs 故意不建：脚本名对得上，真正执行的那一步不存在。
    const gone = scopeReadiness([unit], ['npm test'], [], { project })
    const risk = gone.risks.find((item) => item.code === 'command-script-unresolved')
    assert.ok(risk, JSON.stringify(gone.risks))
    assert.match(risk.message, /scripts\/run-tests\.mjs/)
    assert.match(risk.message, /不存在/)
    // 首参数不是文件的工具不能按文件核：`vitest run` 的 run 是子命令。首 token 未登记
    // 解释器时整个跳过；`eslint --fix src` 的目录参数也不核——不存在的目录在运行期由
    // 工具自己解析，静态体检多断言一层就多一类误报。
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      scripts: { test: 'node scripts/run-tests.mjs', build: 'tsc -p tsconfig.json', lint: 'vitest run', check: 'eslint --fix src' },
    }))
    writeFileSync(join(dir, 'scripts', 'run-tests.mjs'), '')
    const ok = scopeReadiness([unit], ['npm test', 'npm run build', 'npm run lint', 'npm run check'], [], { project })
    assert.ok(!ok.risks.some((item) => item.code === 'command-script-unresolved'), JSON.stringify(ok.risks))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('验证步骤点名 scope 外的文件时给出缺口，点名的文件已在 scope 内就不再提示', () => {
  const criteria = [{
    id: 'AC-1',
    when: '跨模块联动',
    then: '夹具一起跑通',
    verification: { method: 'integration', procedure: '先改 test/fixtures/session.ts，再运行 test/integration.test.mjs', commands: ['npm test'] },
  }]
  const outside = scopeReadiness(criteria, ['npm test'], ['test/integration.test.mjs'])
  const risk = outside.risks.find((item) => item.code === 'procedure-file-outside-scope')
  assert.ok(risk, JSON.stringify(outside.risks))
  assert.deepEqual(risk.acs, ['AC-1'])
  assert.match(risk.message, /test\/fixtures\/session\.ts/)
  assert.doesNotMatch(risk.message, /test\/integration\.test\.mjs/)
  // 目录级覆盖也算：scope 列了 test/ 就把下面的文件都算在内。
  const covered = scopeReadiness(criteria, ['npm test'], ['test/integration.test.mjs', 'test/'])
  assert.deepEqual(covered.risks.map((item) => item.code), [])
  // 人工核验不需要动文件，不该被这条规则误伤。
  const manual = [{ id: 'AC-2', when: '看界面', then: '观感正常', verification: { method: 'manual', procedure: '人工核对 src/a.ts 的文案' } }]
  assert.deepEqual(scopeReadiness(manual, [], []).risks.map((item) => item.code), [])
})

// G62：只读核对与改动在同一句话里长得几乎一样。以前见到路径就算「要改」，
// 于是「运行 npm test 并检查 test/slugify.test.js」被判成要改测试文件，S1 直接退回提交；
// Agent 只剩「把测试文件塞进 files_expected_to_change」一条路，为了过体检而扩大写权限。
test('G62：验证步骤只读点名 scope 外的文件不算缺口，写着要改才算', () => {
  const ac = (procedure, extra = {}) => [{
    id: 'AC-1',
    when: extra.when ?? '给定输入',
    then: extra.then ?? '得到输出',
    verification: { method: 'unit', procedure, commands: ['npm test'] },
  }]
  const riskOf = (criteria) => scopeReadiness(criteria, ['npm test'], ['src/slugify.js'])
    .risks.find((item) => item.code === 'procedure-file-outside-scope')
  // 读测试文件来核对结果：不是改动范围。
  assert.equal(riskOf(ac('运行 npm test 并检查 test/slugify.test.js 的断言结果')), undefined)
  // 英文同形：check 不是改动。
  assert.equal(riskOf(ac('run npm test then check test/slugify.test.js')), undefined)
  // 明确说不改，就不算要改。
  assert.equal(riskOf(ac('不改动 test/fixtures/session.ts，只跑 npm test')), undefined)
  // when / then 是行为描述，里面的路径不参与判定。
  assert.equal(riskOf(ac('运行 npm test', { when: '给定 src/other.js 的输入', then: '结果写进 test/x.test.js' })), undefined)
  // 真写着要改，就得在 scope 内：缺口要念出触发它的那句原文，并给两条出路。
  const risky = riskOf(ac('更新 test/fixtures/session.ts 里的夹具后再跑 npm test'))
  assert.ok(risky, '写着要改 scope 外的夹具，必须报缺口')
  assert.deepEqual(risky.acs, ['AC-1'])
  assert.deepEqual(risky.files, ['test/fixtures/session.ts'])
  assert.match(risky.message, /原句「更新 test\/fixtures\/session\.ts 里的夹具后再跑 npm test」/)
  assert.match(risky.message, /把文件补进 files_expected_to_change/)
  // 一句里既有改动又有只读：只报改动的那半句。
  const mixed = riskOf(ac('先改 test/fixtures/session.ts，再运行 test/integration.test.mjs'))
  assert.deepEqual(mixed.files, ['test/fixtures/session.ts'])
})

test('FG-21：verification.files 与文件清单按双向路径归属对账', async (t) => {
  const cases = [
    { name: '同一文件', declared: ['src/app.js'], scope: ['src/app.js'], missing: [] },
    { name: '点前缀、空白和大小写', declared: ['  ././SRC/页面.js  '], scope: ['src/页面.js'], missing: [] },
    { name: 'scope 目录覆盖 AC 文件', declared: ['src/ui/app.js'], scope: ['src/ui/'], missing: [] },
    { name: 'AC 目录与 scope 子文件匹配', declared: ['src/ui/'], scope: ['src/ui/app.js'], missing: [] },
    { name: '目录近似前缀不能匹配', declared: ['src/ui-old/app.js'], scope: ['src/ui'], missing: ['src/ui-old/app.js'] },
    { name: '同目录的兄弟文件不能匹配', declared: ['src/other.js'], scope: ['src/app.js'], missing: ['src/other.js'] },
    { name: '空清单仍报告显式声明的文件', declared: ['src/app.js'], scope: [], missing: ['src/app.js'] },
    { name: '没有显式声明文件', declared: undefined, scope: ['src/app.js'], missing: [] },
    { name: '空声明', declared: ['', '  '], scope: [], missing: [] },
  ]

  for (const { name, declared, scope, missing } of cases) {
    await t.test(name, () => {
      const criterion = {
        id: 'AC-manual', when: '打开页面', then: '显示提示',
        verification: { method: 'manual', procedure: '人工核对界面提示', files: declared },
      }
      const { risks, blockers } = scopeReadiness([criterion], [], scope)
      assert.deepEqual(blockers, [])
      assert.deepEqual(risks.map(({ code }) => code), missing.length ? ['ac-file-outside-scope'] : [])
      if (missing.length) {
        assert.deepEqual(risks[0].acs, [criterion.id])
        assert.deepEqual(risks[0].files, missing)
      }
    })
  }
})

test('FG-21：结构化文件风险列出涉及的 AC 和文件，并按文件去重', () => {
  const criteria = [
    { id: 'AC-1', when: '打开页面', then: '显示提示', verification: {
      method: 'manual', procedure: '人工核对提示', files: ['src/app.js', 'src/missed.js', 'src/missed.js'],
    } },
    { id: 'AC-2', when: '运行用例', then: '结果正确', verification: {
      method: 'unit', procedure: '检查 test/read-only.test.js 的结果，再运行测试',
      commands: ['npm test'], files: ['src/missed.js', 'src/额外.js'],
    } },
    { id: 'AC-3', when: '打开设置', then: '显示版本号', verification: {
      method: 'manual', procedure: '人工核对版本号', files: ['src/app.js'],
    } },
  ]
  const { risks, blockers } = scopeReadiness(criteria, ['npm test'], ['src/app.js'])
  assert.deepEqual(blockers, [])
  assert.deepEqual(risks.map(({ code }) => code), ['ac-file-outside-scope'])
  const [risk] = risks
  assert.deepEqual(risk.acs, ['AC-1', 'AC-2'])
  assert.deepEqual(risk.files, ['src/missed.js', 'src/额外.js'])
  assert.match(risk.message, /verification\.files/)
  assert.match(risk.message, /AC-1.*src\/missed\.js/)
  assert.match(risk.message, /AC-2.*src\/额外\.js/)
  assert.match(risk.message, /files_expected_to_change/)
  assert.doesNotMatch(risk.message, /AC-3|read-only\.test\.js/)
})

test('清单里已经有测试文件时不再报「没有测试文件」', () => {
  const criteria = [{ id: 'AC-1', when: '跨模块调用', then: '夹具联动成功', verification: { method: 'integration', procedure: '运行集成用例', commands: ['npm test'] } }]
  const readiness = scopeReadiness(criteria, ['npm test'], ['test/host.test.mjs'])
  assert.deepEqual(readiness.risks, [])
})

test('文件清单里没人认领的文件被单独列出来，测试文件豁免', () => {
  const criteria = [
    { id: 'AC-1', when: '提交请求', then: '返回成功', verification: { method: 'unit', procedure: '跑单测', commands: ['npm test'], files: ['src/a.js'] } },
  ]
  // 结论不进 risks：S1 的 risks 是「接受缺口还是退回去改」的清单，而这件事该由 Agent 自己改。
  const { orphanFiles } = scopeOwnership(criteria, ['src/a.js', 'src/orphan.js', 'test/a.test.js'], ['npm test'])
  assert.deepEqual(orphanFiles, ['src/orphan.js'])
  // 测试文件是验收标准的执行载体：已经出现在 verification.commands 里，不必再单独挂一条验收标准。
  assert.ok(!orphanFiles.includes('test/a.test.js'))
  // 每个文件都有验收标准认领之后就列不出东西了。
  assert.deepEqual(scopeOwnership(criteria, ['src/a.js'], ['npm test']).orphanFiles, [])
})

test('命令清单里没人认领的命令被单独列出来', () => {
  const criteria = [{ id: 'AC-1', when: '跑测试', then: '全部通过', verification: { method: 'unit', procedure: '跑单测', commands: ['npm test'] } }]
  const { idleCommands } = scopeOwnership(criteria, ['test/a.test.js'], ['npm test', 'npm run build'])
  assert.deepEqual(idleCommands, ['npm run build'])
  // 每条命令都有验收标准引用之后就列不出东西了。
  assert.deepEqual(scopeOwnership(criteria, ['test/a.test.js'], ['npm test']).idleCommands, [])
})

test('FG-06 仅 unit / integration 的命令声明能认领普通证据命令', () => {
  const testCommand = 'npm test'
  const packageScript = 'node test/ui.test.mjs [packages/web]'
  const orphan = 'npm run lint'
  const preparation = 'mkdir -p fixtures && echo ready > fixtures/setup.txt'
  const criterion = (id, method, ...commands) => ({
    ...unit, id, verification: { ...unit.verification, method, commands },
  })
  const criteria = [
    criterion('AC-1', 'unit', testCommand),
    criterion('AC-2', 'integration', packageScript),
    criterion('AC-3', 'manual', orphan),
    criterion('AC-4', 'visual', orphan),
  ]
  const commands = [testCommand + ' 2>&1 | tail -20', packageScript,
    'node test/ui.test.mjs [packages/other]', orphan, preparation]
  const blockers = scopeReadiness(criteria, commands, []).blockers
  assert.deepEqual(blockers.map(({ code, commands }) => [code, commands]), [
    ['command-without-ac', ['node test/ui.test.mjs [packages/other]', orphan]],
  ])
  assert.match(blockers[0].message, /verification\.commands/)
  assert.deepEqual(scopeReadiness([criteria[2]], [preparation], []).blockers, [])
})

test('FG-06 对未认领的补录命令优先给出补录专门诊断', () => {
  const supplemental = 'npm run lint [packages/web]'
  const ordinary = 'npm run build'
  const otherDir = 'npm run lint [packages/other]'
  const commands = [...unit.verification.commands, 'npm run lint 2>&1 [packages/web]', otherDir, ordinary]
  const { blockers } = scopeReadiness([unit], commands, [], { supplementedCommands: [supplemental] })
  assert.deepEqual(blockers.map(({ code, commands }) => [code, commands]), [
    ['supplemented-command-without-ac', [supplemental]],
    ['command-without-ac', [otherDir, ordinary]],
  ])
})

test('FG-06 同目录的整链声明认领分段授权，其他目录的 npm 命令仍须认领', () => {
  const chain = 'npm test && npm run lint [./packages/web]'
  const criterion = { ...unit, verification: { ...unit.verification, commands: [chain] } }
  const scoped = ['npm test 2>&1 [packages/web]', 'npm run lint [packages/web]']
  assert.deepEqual(scopeReadiness([criterion], scoped, []).blockers, [])
  const otherDir = ['npm test', 'npm run lint [packages/other]']
  const { blockers } = scopeReadiness([criterion], [...scoped, ...otherDir], [])
  assert.deepEqual(blockers.map(({ code, commands }) => [code, commands]), [['command-without-ac', otherDir]])

  const [testCommand] = scoped
  const incomplete = scopeReadiness([criterion], [testCommand, otherDir[1]], []).blockers
  assert.deepEqual(incomplete.find(({ code }) => code === 'command-without-ac')?.commands, [testCommand, otherDir[1]])
})

test('FG-06 保留原命令数量上限与通配诊断', () => {
  const verification = Array.from({ length: 8 }, (_, i) => 'npm run check-' + i)
  const criterion = { ...unit, verification: { ...unit.verification, commands: verification } }
  assert.deepEqual(scopeReadiness([criterion], verification, []).blockers, [])
  const { blockers } = scopeReadiness([criterion], [...verification, 'mkdir -p fixture'], [])
  assert.deepEqual(blockers.map(({ code, commands }) => [code, commands]), [['over-broad-command', []]])
  const wildcard = scopeReadiness([criterion], [...verification.slice(0, 7), 'npm *'], []).blockers
  assert.deepEqual(wildcard.find(({ code }) => code === 'over-broad-command')?.commands, ['npm *'])
})

test('补全命令与测试文件后体检无缺口', () => {
  const criteria = [
    { id: 'AC-1', when: '跨模块调用', then: '夹具联动成功', verification: { method: 'integration', procedure: '运行集成用例', commands: ['npm test'] } },
    { id: 'AC-2', when: '提交请求', then: '返回成功', verification: { method: 'unit', procedure: '跑单测', commands: ['npm test'] } },
  ]
  const readiness = scopeReadiness(criteria, ['npm test'], ['test/integration.test.mjs'])
  assert.deepEqual(readiness.blockers, [])
  assert.deepEqual(readiness.risks, [])
  assert.deepEqual(readiness.testCommands, ['npm test'])
  assert.deepEqual(readiness.testFiles, ['test/integration.test.mjs'])
})

test('视觉验收没写测量方式时给出缺口，写了就不再提示', () => {
  const vague = [{ id: 'AC-1', when: '打开界面', then: '按钮居中', verification: { method: 'visual', procedure: '看一下' } }]
  assert.deepEqual(scopeReadiness(vague, [], []).risks.map((item) => item.code), ['visual-without-measurement'])
  const measured = [{ id: 'AC-1', when: '打开界面', then: '按钮居中', verification: { method: 'visual', procedure: '用 getBoundingClientRect 量左右边界，容差 1px' } }]
  assert.deepEqual(scopeReadiness(measured, [], []).risks, [])
})

test('追问体检：先不定的项退回要求再问，决策缺半边与什么都没澄清当场拒绝', () => {
  const agreed = grillReadiness(
    [{ question: '追问纪律落在哪一层？', answer: '工具参数加提交校验，不只写在提示词里' }],
    ['不新增依赖'],
    [],
  )
  assert.deepEqual(agreed.blockers, [])
  assert.deepEqual(agreed.deferred, [])
  assert.equal(agreed.decisions[0].question, '追问纪律落在哪一层？')
  assert.deepEqual(agreed.assumptions, ['不新增依赖'])

  // 用户说「先不定」的项不是硬阻塞：退回让 Agent 再问一次，而不是当场抛错。
  // 硬阻塞的话 Agent 只有一个合法出口——把没问清的改写成决策，等于奖励装懂。
  const pending = grillReadiness([{ question: '问什么', answer: '定什么' }], [], ['失败后要不要自动重试'])
  assert.deepEqual(pending.blockers, [])
  assert.deepEqual(pending.deferred.map((item) => item.code), ['open-questions-remain'])
  assert.match(pending.deferred[0].message, /失败后要不要自动重试/)
  assert.match(pending.deferred[0].message, /这一项不定，流程就停在这/)

  const half = grillReadiness([{ question: '只问了问题' }, { answer: '只写了结论' }], [], [])
  assert.deepEqual(half.blockers.map((item) => item.code), ['incomplete-decision'])
  assert.match(half.blockers[0].message, /缺 question 或 answer/)

  assert.deepEqual(grillReadiness([], [], []).blockers.map((item) => item.code), ['nothing-clarified'])
  // 只写假设、一条决策都没有也算澄清过：确实无需追问时允许这么提交。
  assert.deepEqual(grillReadiness([], ['沿用现有门禁语义'], []).blockers, [])
  // 未决清单必须真正为空，空白条目也不视为已解决。
  assert.deepEqual(grillReadiness([{ question: '问', answer: '答' }], [], ['  ']).deferred.map((item) => item.code), ['open-questions-remain'])
  assert.deepEqual(grillReadiness([], [], [], { requireClarification: false }).blockers, [])
})

test('FG-15 决策诊断按原始序号列出前三条缺口和标准示例', () => {
  const readiness = grillReadiness([
    { q: '要重试吗？', a: '不重试' },
    { question: '使用哪份数据？', answer: '使用新数据' },
    { question: '只写问题' },
    { answer: '只写结论' },
    { question: 42, answer: [] },
  ], [], [])

  assert.deepEqual(readiness.blockers.map((item) => item.code), ['incomplete-decision'])
  const [{ message }] = readiness.blockers
  assert.deepEqual([...message.matchAll(/第\s*(\d+)\s*条/g)].map((match) => Number(match[1])), [1, 3, 4])
  assert.match(message, /第 1 条[^；]*question、answer[^；]*额外字段/)
  assert.match(message, /第 3 条缺 answer/)
  assert.match(message, /第 4 条缺 question/)
  assert.match(message, /另有 1 条/)
  assert.ok(message.includes("{question: '…', answer: '…'}"))
})

test('FG-15 对象形式的假设和未决问题报类型错误，无空清单误报', () => {
  for (const [field, assumptions, openQuestions] of [
    ['assumptions', [{ assumption: '只改本地' }], []],
    ['open_questions', [], [{ question: '要重试吗？' }]],
  ]) {
    const { blockers, deferred } = grillReadiness([], assumptions, openQuestions)
    assert.deepEqual(blockers.map((item) => item.code), ['non-string-clarification'], field)
    assert.deepEqual(deferred, [], field)
    assert.match(blockers[0].message, new RegExp(field))
  }
})

test('id 缺失或重复是硬阻塞，不是风险', () => {
  const readiness = scopeReadiness([
    { when: '没有 id', then: '无法关联证据', verification: { method: 'unit', procedure: '跑单测', commands: ['npm test'] } },
    { id: 'AC-1', when: 'a', then: 'b', verification: { method: 'unit', procedure: '跑单测', commands: ['npm test'] } },
    { id: 'AC-1', when: 'c', then: 'd', verification: { method: 'unit', procedure: '跑单测', commands: ['npm test'] } },
  ], ['npm test'], ['test/a.test.mjs'])
  assert.deepEqual(readiness.blockers.map((item) => item.code), ['missing-id', 'duplicate-id'])
  assert.match(readiness.blockers[0].message, /没有 id/)
  assert.match(readiness.blockers[1].message, /AC-1（2 条）/)
})

test('缺 when / then 或只填空白的验收项在 S1 就是硬阻塞，不再拖到 S4', () => {
  const base = { verification: { method: 'unit', procedure: '运行断言', commands: ['npm test'] } }
  const cases = [
    ['ac-without-when', { id: 'AC-1', when: '   ', then: '返回成功' }],
    ['ac-without-then', { id: 'AC-1', when: '提交请求', then: '' }],
  ]
  for (const [code, criterion] of cases) {
    const readiness = scopeReadiness([{ ...base, ...criterion }], ['npm test'], ['test/a.test.mjs'])
    assert.ok(readiness.blockers.some((item) => item.code === code), code + ' 应该是硬阻塞')
    const hit = readiness.blockers.find((item) => item.code === code)
    assert.deepEqual(hit.acs, ['AC-1'])
    assert.equal(hit.fields[0], code === 'ac-without-when' ? 'acceptance_criteria[0].when' : 'acceptance_criteria[0].then')
    assert.match(hit.message, /S4 账本会按「缺少触发条件或预期结果」/)
  }
  // 规范化不再拿 when / then 拼 procedure：缺什么就留空，判定读原始字段也不会因此变宽松。
  const patched = normalizeCriteria([{ id: 'AC-1', then: '返回成功', verification: { method: 'unit' } }])
  assert.equal(patched[0].verification.procedure, '')
  assert.ok(scopeReadiness(patched, ['npm test'], ['test/a.test.mjs']).blockers.some((item) => item.code === 'ac-without-when'))
})

test('S4 账本与 S1 体检用同一个判定：缺 when / then 时点名缺在原清单哪一位', () => {
  const flow = flowOf([
    { id: 'AC-1', when: '提交有效请求', then: '返回成功结果', verification: { method: 'unit', procedure: '运行请求断言', commands: ['node test/ui.test.mjs'] } },
    { id: 'AC-2', when: '  ', then: '表格对齐', verification: { method: 'unit', procedure: '运行断言', commands: ['node test/ui.test.mjs'] } },
  ])
  const item = acceptanceLedger(flow, snapshot, runtime).items[1]
  assert.equal(item.status, 'uncovered')
  assert.match(item.reason, /acceptance_criteria\[1\]\.when/)
})

test('提交测试之前为 pending，旧测试总数和方向通过不转为 AC 通过', () => {
  const flow = flowOf()
  assert.equal(statusOf(flow), 'pending')
  flow.test = { failed: 0, directions: [{ id: 'functional', points: [{ result: 'pass' }] }] }
  assert.equal(statusOf(flow), 'uncovered')
  assert.deepEqual(acceptanceLedger(flow, snapshot).counts, { total: 1, pending: 0, pass: 0, fail: 0, uncovered: 1, excluded: 0 })
})

test('只有当前版本的 test 证据可以证明通过，review pass 不算执行', () => {
  const flow = flowOf()
  flow.review = report([evidence()])
  assert.equal(statusOf(flow), 'pending')
  flow.test = report([evidence()])
  assert.equal(statusOf(flow), 'pass')
  assert.equal(acceptanceLedger(flow, snapshot).items[0].version, snapshot.id)
})

test('代码变化使旧报告证据失效，同路径同测试总数不能续用', () => {
  const flow = flowOf()
  flow.test = report([evidence()])
  const changed = { id: 'b'.repeat(64), complete: true }
  assert.equal(statusOf(flow, changed), 'uncovered')
  flow.test.snapshot = { ...changed }
  assert.equal(statusOf(flow, changed), 'uncovered')
  flow.test.acceptance[0].version = changed.id
  assert.equal(statusOf(flow, changed), 'pass')
})

test('报告和当前快照必须都有同 ID 且明确完整', () => {
  for (const invalid of [undefined, {}, { id: snapshot.id }, { id: snapshot.id, complete: false }, { id: 'other', complete: true }]) {
    const flow = flowOf()
    flow.test = report([evidence()], { snapshot: invalid })
    assert.equal(statusOf(flow), 'uncovered')
  }
  const flow = flowOf()
  flow.test = report([evidence()])
  for (const invalid of [undefined, {}, { id: snapshot.id }, { id: snapshot.id, complete: false }, { id: '', complete: true }]) {
    assert.equal(statusOf(flow, invalid ?? {}), 'uncovered')
  }
})

test('证据必须包含可核对的引用、授权命令、匹配方法与当前版本', () => {
  const bad = [
    { citations: [] },
    { citations: [{ file: 'src/ui.js', line: 12, anchor: '' }] },
    { citations: [{ file: 'src/ui.js', line: 12, anchor: '不存在的断言文本' }] },
    { citations: [{ file: 'src/ui.js', line: 999, anchor: 'export function' }] },
    { citations: [{ file: 'src/absent.js', line: 1, anchor: 'x' }] },
    { citations: [{ file: 'src/other.js', line: 1, anchor: 'x' }] },
    { command: '' },
    { command: 'node run-everything.mjs' },
    { exitCode: 1 },
    { method: 'manual' },
    { version: 'old' }, { version: undefined }, { status: 'completed' },
  ]
  for (const override of bad) {
    const flow = flowOf()
    flow.test = report([evidence('AC-1', override)])
    assert.equal(statusOf(flow), 'uncovered')
  }
})

test('无效 ID、归一后重复的 scope ID、未知 AC 与冲突证据均不能误通过', () => {
  for (const id of ['', ' ', 'AC 1', 12, null]) {
    const flow = flowOf([{ ...unit, id }])
    flow.test = report([evidence(id)])
    assert.equal(statusOf(flow), 'uncovered')
  }
  const flow = flowOf([unit, { ...unit, id: ' ac-1 ' }])
  flow.test = report([evidence()])
  assert.equal(acceptanceLedger(flow, snapshot).counts.pass, 0)
  assert.equal(acceptanceLedger(flow, snapshot).counts.uncovered, 2)
  flow.scope.data.acceptance_criteria = [unit]
  flow.test = report([evidence('unknown')])
  assert.equal(statusOf(flow), 'uncovered')
  flow.test = report([evidence(), evidence()])
  assert.equal(statusOf(flow), 'pass')
  flow.test = report([evidence(), evidence('AC-1', { status: 'fail', summary: '实际断言失败' })])
  assert.equal(statusOf(flow), 'fail')
  flow.test = report([evidence(), evidence('AC-1', { status: 'uncovered' })])
  assert.equal(statusOf(flow), 'uncovered')
})

test('有效当前 test pass 关闭 review uncovered，review fail 仍优先', () => {
  const flow = flowOf()
  flow.review = report([evidence('AC-1', { status: 'uncovered' })])
  assert.equal(statusOf(flow), 'uncovered')
  flow.test = report([evidence('AC-1', { version: 'old' })])
  assert.equal(statusOf(flow), 'uncovered')
  flow.test = report([evidence()])
  assert.equal(statusOf(flow), 'pass')
  flow.review.acceptance.push(evidence('AC-1', { status: 'uncovered' }))
  assert.equal(statusOf(flow), 'pass', '重复的旧缺口也由实际执行证据关闭')
  flow.review = report([evidence('AC-1', { status: 'fail' })])
  assert.equal(statusOf(flow), 'fail')
  flow.review = report([evidence('AC-1', { status: 'fail', version: 'old' })], { snapshot: { id: 'old', complete: true } })
  assert.equal(statusOf(flow), 'pass')
})

test('布局 AC 声明 unit 时只提示不改判；声明 visual 就必须交真实测量', () => {
  // 前半段：声明优先。系统不再替人改方法，只把「正文像视觉、却声明 unit」当提示说出来。
  const declared = { ...layout, verification: { method: 'unit', procedure: '断言 CSS width:100%', commands: ['node test/ui.test.mjs'], files: ['src/ui.js'] } }
  assert.equal(normalizeCriteria([declared])[0].verification.method, 'unit')
  const readiness = scopeReadiness([declared], ['node test/ui.test.mjs'], ['src/ui.js', 'test/ui.test.mjs'])
  assert.deepEqual(readiness.blockers, [])
  assert.deepEqual(readiness.risks.map((item) => item.code), ['layout-method-suspicion'])
  assert.match(readiness.risks[0].message, /读起来像视觉结果/)
  // 声明 unit 就走 unit 的账：方法一致时证据照常结算，不再被视觉门槛拦下。
  const unitFlow = flowOf([declared])
  unitFlow.test = report([evidence('AC-2', { method: 'unit', summary: 'CSS width:100% 断言通过' })])
  assert.equal(statusOf(unitFlow), 'pass')
  // 后半段：真正该守的防线。声明 visual 却没有实测测量，仍然未覆盖。
  for (const method of ['unit', 'integration', 'manual']) {
    const flow = flowOf([layout])
    flow.test = report([measured({ method })])
    assert.equal(statusOf(flow), 'uncovered', method)
  }
  const visualFlow = flowOf([layout])
  visualFlow.test = report([measured({ measurements: undefined })])
  assert.equal(statusOf(visualFlow), 'uncovered')
  visualFlow.test = report([measured()])
  assert.equal(statusOf(visualFlow), 'pass')
})

test('FG23 人工验收通过后只认可当前报告、快照、AC 的用户签收', () => {
  const manual = { ...unit, id: 'AC-manual', verification: { method: 'manual', procedure: '人工核对显示文案' } }
  const flow = flowOf([manual, unit])
  const proof = evidence(manual.id, { method: 'manual', command: undefined, exitCode: undefined })
  const at = '2026-12-13T00:00:00.000Z'
  flow.test = report([proof, evidence()], { id: 'current-report', at })
  const signoff = { reportId: flow.test.id, snapshotId: snapshot.id, acs: ['AC-MANUAL', unit.id], by: 'user' }
  const assertSigned = (signed, message, current = snapshot) => {
    const ledger = acceptanceLedger(flow, current, runtime)
    const [item, automated] = ledger.items
    assert.equal(item.status, 'pass', message)
    assert.equal(item.signed, signed, message)
    assert.match(item.reason, signed ? /用户已确认/ : /待用户确认/, message)
    assert.deepEqual(evidenceStateOf(flow, ledger)[0], {
      id: manual.id, status: signed ? 'verified' : 'unsigned', reason: item.reason,
    }, message)
    assert.equal(ledger.counts.pass, 2, message)
    assert.equal(automated.signed, undefined, message)
    assert.equal(evidenceStateOf(flow, ledger)[1].status, 'verified', message)
  }

  assertSigned(false, '没有签收')
  for (const [message, invalid] of [
    ['旧报告', { reportId: 'old-report' }],
    ['显式 ID 优先于旧格式', { reportId: at + ':' + snapshot.id }],
    ['旧快照', { snapshotId: 'b'.repeat(64) }],
    ['签收了其他 AC', { acs: [unit.id] }],
    ['损坏的 AC 列表', { acs: manual.id }],
    ['自动签收', { by: 'auto' }],
  ]) {
    flow.manualSignoff = { ...signoff, ...invalid }
    assertSigned(false, message)
  }
  flow.manualSignoff = signoff
  assertSigned(true, '当前签收')
  flow.test = { ...flow.test, id: 'new-report' }
  assertSigned(false, '同一快照重交报告')
  const updated = { ...snapshot, id: 'c'.repeat(64) }
  flow.test = report([{ ...proof, version: updated.id }, evidence(unit.id, { version: updated.id })], { id: signoff.reportId, snapshot: updated })
  assertSigned(false, '通过证据已随当前快照更新，签收还绑定旧快照', updated)

  flow.test = report([proof, evidence()], { at })
  flow.manualSignoff = { ...signoff, reportId: at + ':' + snapshot.id }
  assertSigned(true, '旧格式报告标识')
  delete flow.test.at
  flow.manualSignoff = { ...signoff, reportId: null }
  assertSigned(false, '缺少有效报告标识')
})

test('FG23 用户签收不能让缺证据、过期或冲突的人工 AC 通过', () => {
  const manual = { ...unit, verification: { method: 'manual', procedure: '人工核对显示文案' } }
  const flow = flowOf([manual])
  const proof = evidence(manual.id, { method: 'manual', command: undefined, exitCode: undefined })
  flow.manualSignoff = { reportId: 'current-report', snapshotId: snapshot.id, acs: [manual.id], by: 'user' }
  for (const [entries, status] of [
    [[], 'uncovered'],
    [[{ ...proof, citations: [] }], 'uncovered'],
    [[{ ...proof, version: 'b'.repeat(64) }], 'uncovered'],
    [[proof, { ...proof, status: 'fail' }], 'fail'],
  ]) {
    flow.test = report(entries, { id: flow.manualSignoff.reportId })
    const ledger = acceptanceLedger(flow, snapshot, runtime)
    assert.equal(ledger.items[0].status, status)
    assert.equal(ledger.items[0].signed, undefined)
    assert.equal(evidenceStateOf(flow, ledger)[0].status, 'missing')
  }
})

test('CSS 字符串或截图不能证明对齐，必须包含实际几何测量', () => {
  const flow = flowOf([layout])
  flow.test = report([measured({ measurements: undefined, summary: 'width:100%; margin-left:0', artifact: 'screenshot.png' })])
  const item = acceptanceLedger(flow, snapshot, runtime).items[0]
  assert.equal(item.status, 'uncovered')
  assert.match(item.reason, /实际边界测量/)
})

test('完整当前版本实际测量可通过，左右两边分别比较并支持声明容差', () => {
  const flow = flowOf([layout])
  flow.test = report([measured()])
  assert.equal(statusOf(flow), 'pass')
  flow.test.acceptance[0].measurements[0].left = 25
  flow.test.acceptance[0].measurements[0].right = 799
  const live = { ...runtime, layoutEvidence: [receiptFor(flow.test.acceptance[0])] }
  assert.equal(statusOf(flow, snapshot, live), 'pass')
  flow.scope.data.acceptance_criteria[0] = { ...layout, verification: { method: 'visual', tolerancePx: 0 } }
  assert.equal(statusOf(flow, snapshot, live), 'fail')
  flow.scope.data.acceptance_criteria[0].verification.tolerancePx = 2
  assert.equal(statusOf(flow, snapshot, live), 'pass')
})

test('视觉测量任一左右边超差即 fail，相同宽度但整体错位不能通过', () => {
  for (const override of [{ left: 26 }, { right: 802 }, { left: 27, right: 803 }]) {
    const flow = flowOf([layout])
    const entry = measured()
    Object.assign(entry.measurements[0], override)
    flow.test = report([entry])
    const live = { ...runtime, layoutEvidence: [receiptFor(entry)] }
    assert.equal(statusOf(flow, snapshot, live), 'fail')
  }
})

test('视觉测量必须有限、矩形有效且具名，所有测量均需有效', () => {
  for (const override of [{ left: NaN }, { right: Infinity }, { referenceLeft: '24' }, { referenceRight: null }, { right: 24 }, { right: 23 }, { referenceRight: 24 }, { element: '' }, { reference: ' ' }]) {
    const flow = flowOf([layout])
    const entry = measured()
    entry.measurements.push({ ...entry.measurements[0], ...override })
    flow.test = report([entry])
    assert.equal(statusOf(flow), 'uncovered')
  }
})

test('视觉证据要求 verified 运行态、宿主客户端版本吻合及有效视口', () => {
  const flow = flowOf([layout])
  flow.test = report([measured()])
  for (const live of [{}, { ...runtime, status: 'pending' }, { ...runtime, hostRevision: 'host-v2' }, { ...runtime, clientRevision: 'client-v2' }, { ...runtime, hostRevision: '' }]) {
    assert.equal(statusOf(flow, snapshot, live), 'uncovered')
  }
  for (const viewport of [undefined, {}, { width: 0, height: 900 }, { width: '1440', height: 900 }, { width: 1440, height: Infinity }, { width: 1440, height: -1 }]) {
    flow.test = report([measured()])
    flow.test.acceptance[0].runtime.viewport = viewport
    assert.equal(statusOf(flow), 'uncovered')
  }
  flow.test = report([measured()])
  assert.equal(statusOf(flow, snapshot, { ...runtime, viewport: { width: 800, height: 600 } }), 'uncovered')
})

test('视觉通过要求相同非空页面标识，不能以其它页面的测量通过', () => {
  const flow = flowOf([layout])
  flow.test = report([measured()])
  assert.equal(statusOf(flow), 'pass')
  for (const pageId of [undefined, '', ' ', 'another-page']) {
    assert.equal(statusOf(flow, snapshot, { ...runtime, pageId }), 'uncovered')
    flow.test = report([measured()])
    flow.test.acceptance[0].runtime.pageId = pageId
    assert.equal(statusOf(flow), 'uncovered')
    flow.test = report([measured()])
  }
})

test('缺少或无效运行态视口时，即使证据视口有效也不能通过', () => {
  const flow = flowOf([layout])
  flow.test = report([measured()])
  for (const viewport of [undefined, null, {}, { width: 0, height: 900 }, { width: '1440', height: 900 }, { width: 1440, height: Infinity }, { width: 1440, height: -1 }]) {
    assert.equal(statusOf(flow, snapshot, { ...runtime, viewport }), 'uncovered')
  }
  assert.equal(statusOf(flow), 'pass')
})

test('布局通过必须引用当前宿主采集回执，缺失、错页、旧版本或篡改均未覆盖', () => {
  const flow = flowOf([layout])
  const entry = measured()
  flow.test = report([entry])
  assert.equal(statusOf(flow), 'pass')
  for (const layoutEvidence of [undefined, [], [{}], [receiptFor(entry, { id: 'unknown-receipt' })]]) {
    assert.equal(statusOf(flow, snapshot, { ...runtime, layoutEvidence }), 'uncovered')
  }
  for (const evidenceId of [undefined, '', ' ', 'another-receipt']) {
    flow.test = report([measured({ evidenceId })])
    assert.equal(statusOf(flow), 'uncovered')
  }
  flow.test = report([entry])
  for (const overrides of [
    { version: 'b'.repeat(64) }, { pageId: 'another-page' },
    { hostRevision: 'other-host' }, { clientRevision: 'other-client' },
    { viewport: { width: 800, height: 600 } },
    { measurements: [{ ...entry.measurements[0], left: 25 }] },
    { measurements: [] },
  ]) {
    const live = { ...runtime, layoutEvidence: [receiptFor(entry, overrides)] }
    assert.equal(statusOf(flow, snapshot, live), 'uncovered')
  }
  flow.test = report([measured({ measurements: [{ ...entry.measurements[0], right: 799 }] })])
  assert.equal(statusOf(flow), 'uncovered', '手填修改记录不能替代宿主原始采集结果')
})

test('其它视觉尚无真实通用截图采集，任意产物字符串不能证明通过', () => {
  const flow = flowOf([visual])
  const entry = measured({ ac: 'AC-3', measurements: undefined })
  flow.test = report([entry])
  assert.equal(statusOf(flow), 'uncovered')
  for (const artifact of ['does-not-exist.png', 'screenshots/button.png', 'data:image/png;base64,pretend']) {
    entry.artifact = artifact
    assert.equal(statusOf(flow), 'uncovered', '任意产物名称不得充当真实采集和视觉验证')
  }
  entry.summary = ''
  assert.equal(statusOf(flow), 'uncovered')
})

test('MINOR 只影响评审发现分级，不能把未通过或未覆盖的 AC 变成通过', () => {
  const flow = flowOf()
  flow.test = report([evidence('AC-1', { status: 'fail' })])
  flow.review = report([], { angles: [{ findings: [{ ac: 'AC-1', file: 'src/ui.js', severity: 'MINOR', summary: '视觉缺口' }] }] })
  const ledger = acceptanceLedger(flow, snapshot)
  const remediation = remediationList(flow, ledger, { reason: 'test', note: '重新验证' })
  assert.equal(ledger.items[0].status, 'fail')
  assert.equal(remediation.items[0].ac, 'AC-1')
  assert.equal(remediation.items[0].status, 'fail')
  assert.equal(remediation.advisories.length, 1)
  assert.equal(remediation.reason, 'test')
  assert.equal(remediation.note, '重新验证')
})

test('重做清单保留 AC 缺口及 scope 内归属发现，scope 外与未知归属仅建议', () => {
  const flow = flowOf([unit, layout, { ...unit, id: 'AC-4' }])
  flow.test = report([evidence('AC-1', { status: 'fail' })])
  flow.review = { angles: [{ findings: [
    { ac: 'AC-1', resolvedFile: 'D:/Projects/demo/src/ui.js', file: 'D:/Projects/demo/src/ui.js', severity: 'MAJOR', summary: '必须修复' },
    { ac: 'AC-1', resolvedFile: 'D:/Projects/demo/src/else.js', file: 'src/else.js', severity: 'CRITICAL', summary: '范围外建议' },
    { ac: 'UNKNOWN', resolvedFile: 'D:/Projects/demo/src/ui.js', file: 'src/ui.js', severity: 'MAJOR', summary: '未知归属建议' },
  ] }] }
  const ledger = acceptanceLedger(flow, snapshot)
  const frozenBefore = structuredClone(flow)
  const result = remediationList(flow, ledger)
  assert.equal(result.items.filter((item) => item.source === 'acceptance').length, 3)
  assert.equal(result.items.filter((item) => item.source === 'review').length, 1)
  assert.equal(result.advisories.length, 2)
  assert.equal(result.items[0].status, 'fail')
  assert.ok(result.items.every((item) => item.summary !== '范围外建议'))
  assert.deepEqual(flow, frozenBefore)
  flow.review = null
  assert.equal(result.advisories.length, 2, '调用方保存清单后可安全清空旧报告')
})

test('Windows 路径按大小写和分隔符规范匹配，不接受目录相似前缀', () => {
  const flow = flowOf()
  flow.review = { angles: [{ findings: [
    { ac: 'AC-1', resolvedFile: 'd:/projects/DEMO/src/UI.js', file: 'd:/projects/DEMO/src/UI.js', severity: 'MAJOR', summary: '相同文件' },
    { ac: 'AC-1', resolvedFile: 'D:/Projects/demo/outside.js', file: 'src/ui.js/../outside.js', severity: 'MAJOR', summary: '不同文件' },
  ] }] }
  const result = remediationList(flow, acceptanceLedger(flow, snapshot))
  assert.equal(result.items.filter((item) => item.source === 'review').length, 1)
  assert.equal(result.advisories.length, 1)
})

test('未核实的 MAJOR 保留原严重度但只能进入重做建议', () => {
  const flow = flowOf()
  flow.review = { angles: [{ findings: [
    { ac: 'AC-1', resolvedFile: 'D:/Projects/demo/src/ui.js', file: 'src/ui.js', severity: 'MAJOR', summary: '真实阻塞项' },
    { ac: 'AC-1', resolvedFile: 'D:/Projects/demo/src/ui.js', file: 'src/ui.js', severity: 'MAJOR', summary: '位置与描述对不上', unverified: true },
  ] }] }
  const result = remediationList(flow, acceptanceLedger(flow, snapshot))
  assert.equal(result.items.filter((item) => item.source === 'review').length, 1)
  assert.equal(result.items.find((item) => item.source === 'review').summary, '真实阻塞项')
  assert.equal(result.advisories.length, 1)
  assert.equal(result.advisories[0].severity, 'MAJOR')
  assert.equal(result.advisories[0].unverified, true)
})

test('阶段摘要独立展示开发、验收、运行态、执行及报告规模', () => {
  const flow = flowOf()
  flow.devChanges = { files: ['src/ui.js'], untracked: [{ path: 'src/helper.js' }, 'src/ui.js'] }
  flow.gateNote = '实现已提交，等待浏览器实测'
  flow.execution = { status: 'running', taskId: 'job-1' }
  flow.review = { angles: [{ id: 'new' }, { id: 'old' }] }
  flow.test = { directions: [{ id: 'fresh' }, { id: 'reused' }, { id: 'another' }] }
  const summary = stageSummary(flow, acceptanceLedger(flow, snapshot), runtime)
  assert.equal(summary.implementation.status, 'submitted')
  assert.equal(summary.implementation.text, flow.gateNote)
  assert.deepEqual(summary.implementation.files, ['src/ui.js', 'src/helper.js'])
  assert.equal(summary.verification.pass, 0)
  assert.equal(summary.verification.uncovered, 1)
  assert.equal(summary.execution.status, 'running')
  assert.equal(summary.runtime.status, 'verified')
  assert.equal(stageSummary(flow, undefined, { status: 'stale', reason: '客户端版本仍旧' }).runtime.text, '客户端版本仍旧')
  assert.deepEqual(summary.review, { total: 2 })
  assert.deepEqual(summary.test, { total: 3 })
})

test('执行摘要保留具体阶段文案，流程或执行取消时固定取消提示', () => {
  const flow = flowOf()
  const ledger = acceptanceLedger(flow, snapshot)
  for (const [status, message] of [
    ['completed', '手工报告已接收；实际执行证据见验收账本'],
    ['completed', '已复用本轮新执行0'],
    ['running', '子代理仍运行'],
    ['failed', '子代理失败'],
  ]) {
    flow.execution = { status, text: message }
    assert.equal(stageSummary(flow, ledger).execution.text, message)
  }
  flow.execution = { status: 'completed', text: '  ' }
  assert.match(stageSummary(flow, ledger).execution.text, /执行已完成/ )
  flow.execution.text = '不可覆盖取消状态的旧文案'
  flow.cancelled = true
  assert.equal(stageSummary(flow, ledger).execution.text, '执行或流程已取消')
  flow.cancelled = false
  flow.execution.status = 'cancelled'
  assert.equal(stageSummary(flow, ledger).execution.text, '执行或流程已取消')
})

const excludedFlow = (overrides = {}) => {
  const flow = flowOf()
  flow.scope.data.in_scope.commands = ['npx playwright test']
  // 探测命令也要归属这条 AC：环境受限不是绕过覆盖关系的后门。
  flow.scope.data.acceptance_criteria = [{ ...unit, verification: { ...unit.verification, commands: ['npx playwright test'] } }]
  flow.test = report([{
    ac: 'AC-1', status: 'excluded', method: 'unit',
    excludeReason: '本机没有 Playwright 浏览器',
    summary: '探测 npx playwright test 失败：Executable doesn\'t exist',
    probe: { command: 'npx playwright test', exitCode: 1, failure: 'Error: browserType.launch: Executable doesn\'t exist at ...' },
    version: snapshot.id, ...overrides,
  }])
  return flow
}

test('环境受限不是写句理由就免检：探测命令、退出码、失败原文、阶段、方法与证据一项不能少', () => {
  const good = excludedFlow()
  assert.equal(statusOf(good), 'excluded')
  assert.equal(acceptanceLedger(good, snapshot).counts.excluded, 1)
  const cases = [
    [{ probe: undefined }, /必须附探测记录/],
    [{ probe: { command: '', exitCode: 1, failure: 'x' } }, /探测记录缺少命令/],
    [{ probe: { command: 'npm test', exitCode: 1, failure: 'x' } }, /不在授权命令清单内/],
    [{ probe: { command: 'npx playwright test', exitCode: 0, failure: 'x' } }, /退出码无效/],
    [{ probe: { command: 'npx playwright test', exitCode: 1, failure: '' } }, /缺少失败原文/],
    [{ method: 'manual' }, /证据方法 manual 与 AC 声明的方法 unit 不一致/],
    [{ summary: '' }, /缺少非空说明/],
    [{ excludeReason: '' }, /没写明原因/],
  ]
  for (const [override, pattern] of cases) {
    const flow = excludedFlow(override)
    assert.equal(statusOf(flow), 'uncovered', JSON.stringify(override))
    assert.match(acceptanceLedger(flow, snapshot).items[0].reason, pattern)
  }
  // 评审阶段不能替测试阶段宣布「环境测不了」：那等于用一句理由把 S4 的门槛挪走。
  const reviewOnly = flowOf()
  reviewOnly.scope.data.in_scope.commands = ['npx playwright test']
  reviewOnly.review = report([{ ac: 'AC-1', status: 'excluded', method: 'unit', excludeReason: '没有浏览器', summary: '探测失败', probe: { command: 'npx playwright test', exitCode: 1, failure: 'ENOENT' }, version: snapshot.id }])
  assert.match(acceptanceLedger(reviewOnly, snapshot).items[0].reason, /评审阶段不能把验收标准标记为环境受限/)
})
test('G44：能执行不等于能证明，清单里授权过的别的命令与只读命令都不能给这条 AC 当证据', () => {
  // 权限与证明是两件事。commandAuthorized 回答「这条命令用户批准过没有」，
  // 只读白名单命令（git status / ls / pwd…）执行侧从来不看清单就放行，于是它永远「被授权」。
  // 拿权限当证明，一条 git status 就能给任意验收标准背书——只读、永远被授权、于是永远通过。
  const flow = flowOf()
  flow.scope.data.in_scope.commands = ['node test/ui.test.mjs', 'node test/other.test.mjs', 'git status && git log --oneline -3']
  // ① 声明 A、证据 B（B 也在清单里被授权）：uncovered。
  flow.test = report([evidence('AC-1', { command: 'node test/other.test.mjs' })])
  assert.equal(statusOf(flow), 'uncovered')
  assert.match(acceptanceLedger(flow, snapshot, runtime).items[0].reason, /不是这条验收标准声明的命令：node test\/other\.test\.mjs/)
  // ② 声明 A、证据 A：pass（判据里确实有 AC 这一维，不是「一律拒」）。
  flow.test = report([evidence()])
  assert.equal(statusOf(flow), 'pass')
  // ③ 只读命令就算写进了清单，也证明不了这条 AC。
  flow.test = report([evidence('AC-1', { command: 'git status && git log --oneline -3' })])
  assert.equal(statusOf(flow), 'uncovered')
  assert.match(acceptanceLedger(flow, snapshot, runtime).items[0].reason, /AC 声明的命令：node test\/ui\.test\.mjs/)
  // ④ 完全没声明命令的 AC，任何命令都证明不了它——清单里有也白搭。
  const noCommand = flowOf([{ ...unit, verification: { method: 'unit', procedure: '运行请求断言' } }])
  noCommand.test = report([evidence()])
  assert.equal(statusOf(noCommand), 'uncovered')
  assert.match(acceptanceLedger(noCommand, snapshot, runtime).items[0].reason, /AC 声明的命令：（没写）/)
  // ⑤ 探测命令走同一条判定：环境受限不能拿一条无关命令的失败来结项。
  const probeFlow = excludedFlow({ probe: { command: 'git status', exitCode: 1, failure: 'not a git repository' } })
  assert.equal(statusOf(probeFlow), 'uncovered')
  assert.match(acceptanceLedger(probeFlow, snapshot, runtime).items[0].reason, /探测命令不是这条验收标准声明的命令/)
})

test('FG-11 保守区分纯准备、只读查询及包含验证的命令链', () => {
  const preparation = [
    'mkdir x', 'MD x', 'touch x', 'rmdir x', 'rm x', 'del x', 'cp x y', 'mv x y', 'chmod +x x', 'chown user x',
    'git init', 'git add x', 'git commit -m init', 'git checkout main', 'git reset HEAD', 'git stash', 'git stash push',
    'git config user.name Example', 'git config --global --unset user.name', 'git config set user.name Example',
    'export MODE=test', 'set MODE=test', 'unset MODE', 'cd x', 'source setup.sh',
    'echo "生成 && 夹具" >> "临时 目录/fixture.txt"', 'echo > fixture.txt',
    'echo input > fixture.txt && mkdir x && touch file [packages/web]',
    'mkdir x && git config user.name "长 名称" [packages/web]',
    '"mkdir" x',
  ]
  for (const command of preparation) {
    const signal = evidenceSignalOf(command)
    assert.equal(signal.ok, false, command)
    assert.equal(signal.code, 'no-evidence-signal', command)
    assert.ok(signal.reason.includes(command), command)
  }
  const other = [
    'node --test test/ui.test.mjs', 'git status', 'git diff --exit-code', 'git config --get user.name',
    "git config 'submodule.example dir.url'", 'git config --get "config user.name query"',
    'git config user.name', 'git config user.name # comment', 'git stash list', 'git stash show',
    'echo hello', 'echo "text > fixture.txt"', 'echo hello > $target', 'echo hello > file | test -s file',
    'echo hello > file && npm test', 'cd dir && mkdir x && npm test [packages/web]',
    './mkdir --verify', '"mkdir"-check x', 'touch-next x', 'custom-verifier check',
  ]
  for (const command of other) assert.deepEqual(evidenceSignalOf(command), { ok: true }, command)
})

test('FG-11 S1 拦截把准备动作挂到 AC，G41 只豁免保留在原目录中的纯准备补录', () => {
  const verification = 'node test/ui.test.mjs'
  const preparation = 'mkdir -p fixture [packages/web]'
  const redirect = 'echo ready > fixture.txt [packages/web]'
  const mixed = 'mkdir -p fixture && npm test [packages/web]'
  const criterion = (...commands) => ({ ...unit, verification: { ...unit.verification, commands } })
  const blockers = (declared, scope, supplements = []) => scopeReadiness([criterion(...declared)], scope, ['src/ui.js'], {
    supplementedCommands: supplements,
  }).blockers

  const bad = blockers([verification, preparation], [verification, preparation], [preparation])
  assert.deepEqual(bad.map(({ code, acs, commands }) => ({ code, acs, commands })), [
    { code: 'no-evidence-signal', acs: ['AC-1'], commands: [preparation] },
  ])
  assert.deepEqual(blockers([verification], [verification, preparation, redirect], [preparation, redirect]), [])
  const dropped = blockers([verification], [verification, 'mkdir -p fixture [packages/other]'], [preparation, redirect])
  assert.deepEqual(dropped.map(({ code, commands }) => [code, commands]), [['supplemented-command-dropped', [preparation, redirect]]])
  assert.deepEqual(blockers([verification], [verification, mixed], [mixed]).map(({ code }) => code), ['supplemented-command-without-ac'])
  assert.deepEqual(blockers([mixed], [mixed], [mixed]), [])
  assert.deepEqual(blockers([mixed], []).map(({ code }) => code), ['ac-command-not-authorized'])
})

test('FG-11 S4 pass 和 excluded 都拒绝纯准备命令，混合整链仍可用', () => {
  const preparation = 'mkdir -p fixture'
  const mixed = preparation + ' && node test/ui.test.mjs'
  const probe = (command) => evidence('AC-1', { status: 'excluded', excludeReason: '缺少依赖',
    probe: { command, exitCode: 1, failure: 'ENOENT' } })
  const flow = flowOf([{ ...unit, verification: { ...unit.verification, commands: [preparation, mixed] } }])
  flow.scope.data.in_scope.commands = [preparation, mixed]
  flow.events.push(shellEvent({ command: mixed, exitCode: 0 }))
  for (const entry of [evidence('AC-1', { command: preparation }), probe(preparation)]) {
    const [annotated] = annotateEvidenceRejections(flow, [entry], runtime)
    assert.equal(annotated.rejection.code, 'no-evidence-signal')
    flow.test = report([entry])
    assert.equal(statusOf(flow), 'uncovered')
    assert.match(acceptanceLedger(flow, snapshot, runtime).items[0].reason, /仅包含准备步骤/)
  }
  // 只引用混合链、却单独交准备动作，即使命令自己另获授权也无法拿到证据。
  flow.scope.data.acceptance_criteria[0].verification.commands = [mixed]
  flow.test = report([evidence('AC-1', { command: preparation })])
  assert.equal(statusOf(flow), 'uncovered')
  for (const entry of [evidence('AC-1', { command: mixed }), probe(mixed)]) {
    assert.equal(annotateEvidenceRejections(flow, [entry], runtime)[0].rejection, undefined)
    flow.test = report([entry])
    assert.equal(statusOf(flow), entry.status)
  }
  flow.scope.data.in_scope.commands = ['node test/ui.test.mjs']
  flow.test = report([evidence('AC-1', { command: mixed })])
  assert.match(acceptanceLedger(flow, snapshot, runtime).items[0].reason, /不在授权命令清单内/)
})

test('任务 ID 不代表完成，开发提交与流程取消也不能变成执行成功', () => {
  const flow = flowOf()
  flow.devChanges = { files: [] }
  flow.execution = { taskId: 'job-1' }
  assert.equal(stageSummary(flow, acceptanceLedger(flow, snapshot)).execution.status, 'pending')
  flow.execution = { status: 'completed', taskId: 'job-1' }
  assert.equal(stageSummary(flow, acceptanceLedger(flow, snapshot)).execution.status, 'completed')
  flow.cancelled = true
  assert.equal(stageSummary(flow, acceptanceLedger(flow, snapshot)).execution.status, 'cancelled')
  flow.cancelled = false
  for (const status of ['failed', 'cancelled', 'running']) {
    flow.execution.status = status
    assert.equal(stageSummary(flow, acceptanceLedger(flow, snapshot)).execution.status, status)
  }
})

// G20：判据是「这一轮没通过的 AC 集合」，不是「AC + 状态」拼出来的签名。
// 签名取错字段的后果是两头都判不准：换一批缺口被当成原地打转，同一批状态一抖又数不出来。
const ledgerOf = (pairs) => ({ items: pairs.map(([id, status]) => ({ id, status })) })

test('同一批缺口连续退回才累加，换一批就重数', () => {
  const first = testStall(ledgerOf([['AC-1', 'fail'], ['AC-2', 'uncovered']]), null)
  assert.deepEqual(first.gaps, ['AC-1', 'AC-2'])
  assert.deepEqual(first.statuses, { 'AC-1': 'fail', 'AC-2': 'uncovered' })
  assert.equal(first.streak, 1)
  const second = testStall(ledgerOf([['AC-1', 'fail'], ['AC-2', 'uncovered']]), first)
  assert.equal(second.streak, 2)
  const third = testStall(ledgerOf([['AC-1', 'fail'], ['AC-2', 'uncovered']]), second)
  assert.equal(third.streak, 3)
  assert.equal(third.streak >= TEST_STALL_LIMIT, true)
})

test('状态抖一下不算新缺口：同一批 AC 仍继续累加', () => {
  // 早先按「id + 状态」拼签名，fail 变 uncovered 就整批换新，计数被洗回 1，判死永远到不了。
  const first = testStall(ledgerOf([['AC-1', 'fail'], ['AC-2', 'fail']]), null)
  const second = testStall(ledgerOf([['AC-1', 'uncovered'], ['AC-2', 'fail']]), first)
  assert.equal(second.streak, 2)
  assert.deepEqual(second.statuses, { 'AC-1': 'uncovered', 'AC-2': 'fail' })
})

test('换一批缺口、多一条或少一条都重置为第一轮', () => {
  const first = testStall(ledgerOf([['AC-1', 'fail'], ['AC-2', 'fail']]), null)
  const second = testStall(ledgerOf([['AC-1', 'fail'], ['AC-2', 'fail']]), first)
  assert.equal(second.streak, 2)
  // 修好一条、换出另一条：这是进展，不是原地打转。
  assert.equal(testStall(ledgerOf([['AC-1', 'fail'], ['AC-3', 'fail']]), second).streak, 1)
  assert.equal(testStall(ledgerOf([['AC-1', 'fail']]), second).streak, 1)
  assert.equal(testStall(ledgerOf([['AC-1', 'fail'], ['AC-2', 'fail'], ['AC-3', 'fail']]), second).streak, 1)
})

test('改了验收办法就是新的一批：procedure 变了不再算原地打转', () => {
  // 改道 S1 的用意就是「换一种验收办法」，而用户改的往往正是 procedure——id 一个字没变。
  // 只认 id 的话，改完再退一次又被扔回 S1，补救路径等于没生效。
  const of = (status, procedure, method = 'integration') => ({ items: [{ id: 'AC-1', status, method, procedure }] })
  const first = testStall(of('uncovered', '手工在设置页点一遍'), null)
  assert.equal(first.streak, 1)
  // 原样重交：还是同一批，继续累加。
  assert.equal(testStall(of('uncovered', '手工在设置页点一遍'), first).streak, 2)
  // 换成能量测的办法：新办法值得从头数起。
  const changed = testStall(of('uncovered', '运行 node scripts/check-settings.mjs 并断言退出码 0'), first)
  assert.equal(changed.streak, 1)
  // 方法本身换了也算新的一批：manual 改 integration 是换了验证方式，不是原地不动。
  assert.equal(testStall(of('uncovered', '运行 node scripts/check-settings.mjs 并断言退出码 0', 'manual'), changed).streak, 1)
})

test('顺序不参与判定，全部通过时清空记录', () => {
  const first = testStall(ledgerOf([['AC-2', 'fail'], ['AC-1', 'fail']]), null)
  assert.deepEqual(first.gaps, ['AC-1', 'AC-2'])
  assert.equal(testStall(ledgerOf([['AC-1', 'fail'], ['AC-2', 'fail']]), first).streak, 2)
  assert.equal(testStall(ledgerOf([['AC-1', 'pass'], ['AC-2', 'pass']]), first), null)
  // 缺口条目的 id 缺失时不该造出一个空身份：它既不能比也不能念。
  assert.equal(testStall(ledgerOf([['', 'fail']]), null), null)
  assert.equal(testStall(null, first), null)
})

// 命令自报的断言计数是插件从原始输出里读出来的，Agent 填不了这一段（判据②）。
// 退出码 0 只说明「进程正常退出」：管道（| tail）会把上游的失败换成自己的 0，
// 所以「命令自己打印了 N 条失败」与「Agent 标了 pass」冲突时，只能按未覆盖记。
const npmUnit = { id: 'AC-1', when: '提交有效请求', then: '返回成功结果', verification: { method: 'unit', procedure: '运行 npm test', commands: ['npm test'] } }
function shellEvent(detail) {
  return { at: '2026-12-07T08:00:00.000Z', flowId: 'f_demo', sessionId: 'sess_demo', stage: 'S4', type: 'shell.result', detail: { dir: '.', ...detail } }
}
const shellFlow = (events) => {
  const flow = flowOf([npmUnit])
  // 清单里只批了 npm test：观测能不能被采用，与这条命令有没有被授权是两件事，
  // 两个条件都得满足，否则一条无关命令的失败也能改判这条 AC。
  flow.scope.data.in_scope.commands = ['npm test']
  flow.events = events
  return flow
}
const npmEvidence = (overrides = {}) => evidence('AC-1', { command: 'npm test', summary: '实际运行 npm test：12 项通过', ...overrides })

test('命令自报 1 条断言失败、退出码却是 0：AC 判未覆盖，观测计数随账本给出', () => {
  const flow = shellFlow([shellEvent({
    command: 'npm test',
    exitCode: 0,
    assertions: { passed: 12, failed: 1 },
    failedLines: ['not ok 3 - x'],
  })])
  flow.test = report([npmEvidence()])
  const item = acceptanceLedger(flow, snapshot, runtime).items[0]
  assert.equal(item.status, 'uncovered')
  assert.match(item.reason, /自报 1 条断言失败/)
  // 观测是插件读出来的，不是 Agent 填的：账本要把它原样给界面看，用户才知道该改哪一边。
  assert.equal(item.observed.assertions.failed, 1)
  assert.equal(item.observed.assertions.passed, 12)
  assert.deepEqual(item.observed.failedLines, ['not ok 3 - x'])
})

test('自报 0 条失败时照常通过，观测到的通过计数一并给出', () => {
  const flow = shellFlow([shellEvent({ command: 'npm test', exitCode: 0, assertions: { passed: 12, failed: 0 } })])
  flow.test = report([npmEvidence()])
  const item = acceptanceLedger(flow, snapshot, runtime).items[0]
  assert.equal(item.status, 'pass')
  assert.equal(item.observed.assertions.passed, 12)
  assert.equal(item.observed.assertions.failed, 0)
  // 没有失败行时 observed 里不出现 failedLines：空数组会被界面读成「有失败行、但内容是空的」。
  assert.equal(item.observed.failedLines, undefined)
})

test('FG-19 自动化验收要求同一命令、同一目录的宿主执行结果', () => {
  const success = { command: 'npm test', dir: '.', exitCode: 0 }
  const cases = [
    ['A 没有执行记录', [], 'uncovered'],
    ['A 只有放行记录', [{ ...shellEvent(success), type: 'shell.allowed' }], 'uncovered'],
    ['B 命令不同', [shellEvent({ ...success, command: 'npm run test' })], 'uncovered'],
    ['B 中间空格不同', [shellEvent({ ...success, command: 'npm  test' })], 'uncovered'],
    ['B 目录不同', [shellEvent({ ...success, dir: 'packages/web' })], 'uncovered'],
    ['B 不采用请求的目录别名', [shellEvent({ ...success, dir: 'packages/web', requestedDir: '.' })], 'uncovered'],
    ['B 截断的命令不可认定', [shellEvent({ ...success, truncated: true })], 'uncovered'],
    ['C 安静成功', [shellEvent(success)], 'pass'],
    ['C 其他目录的失败不盖掉已执行的成功', [shellEvent(success), shellEvent({ ...success, dir: 'packages/web', exitCode: 1 })], 'pass'],
    ['C 失败后重跑成功', [shellEvent({ ...success, exitCode: 1 }), shellEvent(success)], 'pass'],
    ['D 最新执行退出非零', [shellEvent(success), shellEvent({ ...success, exitCode: 1 })], 'uncovered'],
    ['D 最新执行转入后台', [shellEvent(success), shellEvent({ ...success, exitCode: null, background: true })], 'uncovered'],
    ['D 最新执行超时', [shellEvent(success), shellEvent({ ...success, timedOut: true })], 'uncovered'],
    ['D 最新执行被信号终止', [shellEvent(success), shellEvent({ ...success, signal: 'SIGTERM' })], 'uncovered'],
    ['D 最新执行被沙箱拒绝', [shellEvent(success), shellEvent({ ...success, sandboxDenied: true })], 'uncovered'],
    ['D 最新执行被宿主标为失败', [shellEvent(success), shellEvent({ ...success, failed: true })], 'uncovered'],
  ]
  for (const [label, events, expected] of cases) {
    const flow = shellFlow(events)
    const proof = npmEvidence()
    flow.test = report([proof])
    const item = acceptanceLedger(flow, snapshot, runtime).items[0]
    assert.equal(item.status, expected, label)
    const revisions = testEvidenceRevisions(flow, [proof], runtime)
    if (expected === 'pass') {
      assert.deepEqual(revisions, [], label)
    } else {
      assert.equal(revisions.length, 1, label)
      assert.ok(item.reason, label)
    }
  }
})

test('G81 长命令只认完整摘要，不能借用同前缀的结果', () => {
  const command = 'npm test -- --label=' + 'x'.repeat(201)
  const result = (raw, exitCode) => shellEvent({
    command: raw.slice(0, 200), truncated: true,
    commandSha256: createHash('sha256').update(raw).digest('hex'), exitCode,
  })
  const proof = npmEvidence({ command })
  const flow = shellFlow([result(command + 'y', 0)])
  assert.equal(testEvidenceRevisions(flow, [proof], runtime).length, 1)
  flow.events.push(result(command, 0))
  assert.deepEqual(testEvidenceRevisions(flow, [proof], runtime), [])
  flow.events.push(result(command, 1))
  assert.match(testEvidenceRevisions(flow, [proof], runtime)[0], /实际退出码是 1/u)
})

// ---------------------------------------------------------------------------
// 开始开发前：验收要求填错位置、缺必填项、以及「本次不需要验收项」。
// ---------------------------------------------------------------------------

const declare = (over = {}) => ({ enforceAcceptanceDeclaration: true, ...over })
const feature = (over = {}) => ({ id: 'scope-check', what: '开始开发前的检查会指出填错的位置', done_when: '提交被退回并逐条列出哪条错在哪，改好后才能进入开发', ...over })

test('验收要求写在功能描述里、验收标准却是空的：拦下并点名那条功能', () => {
  const readiness = scopeReadiness([], ['node --test test/ui.test.mjs'], ['src/ui.js'], declare({
    features: [feature({ what: '开始开发前的检查会指出填错的位置，AC-1 通过才算完' })],
  }))
  const blocker = readiness.blockers.find((entry) => entry.code === 'feature-carries-acceptance')
  assert.ok(blocker, '应当拦下：' + JSON.stringify(readiness.blockers))
  assert.deepEqual(blocker.features, ['scope-check'])
  assert.match(blocker.message, /acceptance_criteria/)
  assert.match(blocker.message, /scope-check/)
})

test('一条验收标准都没有、也没写不需要的理由：拦下', () => {
  const readiness = scopeReadiness([], ['node --test test/ui.test.mjs'], ['src/ui.js'], declare())
  const blocker = readiness.blockers.find((entry) => entry.code === 'no-ac-without-reason')
  assert.ok(blocker, '应当拦下：' + JSON.stringify(readiness.blockers))
  assert.match(blocker.message, /out_of_scope_explicitly/)
})

test('写明不需要验收项并给出理由：放行，理由进确认文档', () => {
  const reason = '这次只改注释与文档，没有可执行的行为变化。'
  const options = declare({ noAcceptanceDeclaration: noAcceptanceDeclarationOf({ out_of_scope_explicitly: ['无需验收项：' + reason] }) })
  const readiness = scopeReadiness([], [], ['src/ui.js'], options)
  assert.deepEqual(readiness.blockers, [])
  assert.deepEqual(scopeReadiness([], ['node --test test/ui.test.mjs'], ['src/ui.js'], options).blockers.map(({ code }) => code), ['command-without-ac'])
  const html = acceptanceManifestHtml({ acceptance_criteria: [] }, reason)
  assert.match(html, /本次不设验收项/)
  assert.ok(html.includes(reason), '确认文档里应当原样出现这条理由：' + html)
})

test('「不设验收项」的三态：没写、只写标题、写了理由要分得开', () => {
  const stateOf = (entries) => noAcceptanceDeclarationOf({ out_of_scope_explicitly: entries })
  // 只写标题：以前标题自己会变成理由，一句空话就能换来 S4 零证据。
  for (const entry of ['无需验收项', '无需验收项：', '不需要验收项：   ', '本次不设验收项：　', '不设验收项: ', '不用验收项：', '无需验收项（只改文档）']) {
    assert.equal(stateOf([entry]).state, 'blank', entry + ' 应当算只写标题')
    assert.equal(stateOf([entry]).reason, '', entry + ' 不该留下理由')
  }
  // 换个说法也要认得出来：以前这几种会被判成「也没写理由」，用户不知道该改成什么样。
  for (const [entry, reason] of [
    ['这次不需要验收项：只改文档', '只改文档'],
    ['不需要验收：只改文档', '只改文档'],
    ['无验收项：只改文档', '只改文档'],
    ['本条不需要验收项：只改文档', '只改文档'],
  ]) {
    const declaration = stateOf([entry])
    assert.equal(declaration.state, 'declared', entry)
    assert.equal(declaration.reason, reason)
  }
  assert.equal(stateOf([]).state, 'absent')
})

test('只写标题的豁免声明在 S1 被拦下，并点名是哪一条', () => {
  const blockerOf = (entries) => scopeReadiness([], [], [], declare({
    noAcceptanceDeclaration: noAcceptanceDeclarationOf({ out_of_scope_explicitly: entries }),
  })).blockers.find((entry) => entry.code === 'no-ac-without-reason')
  const blank = blockerOf(['本次不设验收项：'])
  assert.ok(blank, '只写标题必须拦下')
  assert.equal(blank.state, 'blank')
  assert.deepEqual(blank.fields, ['out_of_scope_explicitly[0]'])
  assert.match(blank.message, /标题本身不是理由/)
  assert.equal(blockerOf(['不需要验收项：这次只改文档，没有可执行行为']), undefined, '写了理由就放行')
  // 多条声明里只要有一条写清了，就按写清的那条算：Agent 补一句更完整的说明不该被前面那条空话挡住。
  assert.equal(blockerOf(['本次不设验收项：', '本次不设验收项：只改文档']), undefined)
})

test('S4 账本与确认文档都记得这次为什么不验', () => {
  const flow = { scope: { data: { acceptance_criteria: [], out_of_scope_explicitly: ['不需要验收项：这次只改文档，没有可执行行为'] } } }
  const ledger = acceptanceLedger(flow, null, {})
  assert.deepEqual(ledger.exemption, { state: 'declared', reason: '这次只改文档，没有可执行行为' })
  const html = acceptanceManifestHtml({ acceptance_criteria: [] }, '')
  assert.match(html, /未填写理由/, '理由为空不能整节消失：' + html)
})

test('确认文档逐条列出本次生效的验收标准', () => {
  const html = acceptanceManifestHtml({ acceptance_criteria: [unit, layout] }, '', { includeList: true })
  assert.match(html, /本次生效的验收标准（2 条）/)
  assert.ok(html.includes('AC-1') && html.includes('AC-2'), '编号要逐条出现：' + html)
  assert.ok(html.includes('运行请求断言'), '验证步骤要逐条出现：' + html)
})

test('测试阶段按验收标准逐条给结论，每条都能对上报告里的执行证据', () => {
  // observed 只由插件自己采到的 shell.result 事件提供：报告里自报的退出码不算「追到了那次执行」。
  const flow = shellFlow([shellEvent({ command: 'npm test', exitCode: 0, assertions: { passed: 12, failed: 0 } })])
  flow.scope.data.acceptance_criteria = [npmUnit, { ...npmUnit, id: 'AC-2' }]
  flow.test = report([npmEvidence(), npmEvidence({ ac: 'AC-2' })])
  const ledger = acceptanceLedger(flow, snapshot, runtime)
  assert.equal(ledger.items.length, 2)
  for (const item of ledger.items) {
    assert.equal(item.status, 'pass', item.id + ' 应当对上自己的证据：' + JSON.stringify(item))
    assert.ok(item.observed, item.id + ' 应当能追到那次执行')
    assert.equal(item.observed.command, 'npm test')
  }
})

// ---------------------------------------------------------------------------
// 测试阶段：报告填错位置不等于没测。
// ---------------------------------------------------------------------------

const pointPlan = [
  { id: 'p1', point: 'src/app.js 的导出值不变' },
  { id: 'p2', point: '测试命令退出码为 0' },
]
const direction = { id: 'correctness', name: '正确性', pointPlan }

test('两项结果填反了编号：指出错位、按要点内容各自归位，都不算未覆盖', () => {
  // 用户实测的正是这一种：两条结果互相填到了对方的编号下，旧实现把两条都降成「未覆盖」。
  const resolved = archiveDirectionPoints(direction, [
    { id: 'p2', point: 'src/app.js 的导出值不变', result: 'pass', detail: '导出值仍是 1' },
    { id: 'p1', point: '测试命令退出码为 0', result: 'fail', detail: '退出码 1' },
  ])
  const first = resolved.find((item) => item.id === 'p1')
  assert.equal(first.result, 'pass', '按要点内容对得上就不该算未覆盖：' + JSON.stringify(first))
  assert.equal(first.misplacedFrom, 'p2')
  assert.match(first.detail, /填在了 p2 下/)
  assert.ok(first.detail.includes('导出值仍是 1'), '原说明要保留：' + first.detail)
  const second = resolved.find((item) => item.id === 'p2')
  assert.equal(second.result, 'fail', '另一条同样按内容归位：' + JSON.stringify(second))
  assert.equal(second.misplacedFrom, 'p1')
  assert.match(second.detail, /填在了 p1 下/)
})

test('编号不在计划里、要点也对不上：说清它对不上任何要点，并给最接近的候选', () => {
  const resolved = archiveDirectionPoints(direction, [
    { id: 'p9', point: '完全无关的一句话', result: 'pass' },
  ])
  const first = resolved.find((item) => item.id === 'p1')
  assert.equal(first.result, 'uncovered')
  assert.ok(first.detail.includes('p9'), '要指出哪条结果编号对不上：' + first.detail)
  assert.match(first.detail, /填错了位置/)
  assert.match(first.detail, /最接近的候选/)
})

test('确实没有结果的要点记未覆盖，其余要点的结论不受影响', () => {
  const resolved = archiveDirectionPoints(direction, [
    { id: 'p1', point: 'src/app.js 的导出值不变', result: 'pass' },
  ])
  assert.equal(resolved.find((item) => item.id === 'p1').result, 'pass')
  assert.equal(resolved.find((item) => item.id === 'p2').result, 'uncovered')
})

test('测试要点把结果写在 status 字段：整份拒绝，并说清该写 result', () => {
  // 用户实测的正是这一种：同一份交件里 acceptance 用 status、points 用 result，写串之后
  // 归档层只认 result，status:'fail' 被降成「未覆盖」——真实失败被记成没测。
  const mislabeled = [{ id: 'T1', points: [{ id: 'p1', point: '导出值不变', status: 'fail' }] }]
  const problems = pointResultProblems(mislabeled)
  assert.equal(problems.length, 1)
  assert.match(problems[0], /status 字段/u)
  assert.match(problems[0], /result/u)
  assert.throws(() => assertPointResults(mislabeled), {
    name: 'RangeError',
    message: '第 1 个测试方向的第 1 个要点「p1」把结果写在了 status 字段（现在是「fail」）。测试要点用 result，acceptance 里的验收标准才用 status，两个字段不通用。 这份报告没有落盘，改好后重新提交整份。',
  })
  const normalized = normalizeSubmittedDirections([{ id: 'T1', points: [{ id: 'p1', point: '导出值不变', result: ' FAIL ', extra: { deep: 'y' } }] }])
  const point = normalized[0].points[0]
  assert.equal(point.result, 'fail', '大小写与空格由归一收口，不再降级成未覆盖')
  assert.equal(point.extra, undefined, '多余字段不再原样落盘')
})

test('认不出的结果值点名原值，漏写的也要各自说出来', () => {
  const problems = pointResultProblems([{ id: 'T1', points: [{ id: 'p1', result: 'ok' }, { id: 'p2' }] }])
  assert.equal(problems.length, 2)
  assert.ok(problems[0].includes('ok'), problems[0])
  assert.match(problems[1], /没有 result 字段/u)
})

function pointErrorLines(assertResults) {
  let lines
  assert.throws(assertResults, (error) => {
    assert.ok(error instanceof RangeError)
    assert.ok(error.message.length <= 2000, '整份回执包含尾注，最多 2000 字符')
    lines = error.message.split('\n')
    assert.equal(lines.pop(), '这份报告没有落盘，改好后重新提交整份。')
    return true
  })
  return lines
}

test('FG-14 手工交件逐条定位写串、缺失和非法结果', () => {
  const rawDirections = [
    { id: 'T1', points: [{ id: 'p1', status: 'fail' }, { id: 'p2', result: ' PASS ' }] },
    { id: 'T2', points: [{ id: 'p3' }, { id: 'p4', result: 'no\nvalue' }] },
  ]
  const directions = normalizeSubmittedDirections(rawDirections)
  assert.equal(Object.hasOwn(directions[0].points[0], 'status'), false)
  assert.deepEqual(pointErrorLines(() => assertExclusions(directions, rawDirections)), [
    '- 测试方向「T1」：第 1 个测试方向的第 1 个要点「p1」把结果写在了 status 字段（现在是「fail」）。测试要点用 result，acceptance 里的验收标准才用 status，两个字段不通用。',
    '- 测试方向「T2」：第 2 个测试方向的第 1 个要点「p3」没有 result 字段。每个要点都要写 result：pass / fail / uncovered / excluded。',
    '- 测试方向「T2」：第 2 个测试方向的第 2 个要点「p4」的 result 写成了「no\\nvalue」，只认 pass / fail / uncovered / excluded。',
  ])
})

test('FG-14 最多列十处错误，并统计未列出的数量', () => {
  const points = Array.from({ length: 13 }, (_, index) => ({ id: 'p' + (index + 1) }))
  const firstTen = pointResultProblems([{ points }]).slice(0, 10).map((message) => '- ' + message)
  assert.deepEqual(pointErrorLines(() => assertPointResults([{ points: points.slice(0, 10) }])), firstTen)
  assert.deepEqual(pointErrorLines(() => assertPointResults([{ points }])), [...firstTen, '另有 3 处问题未列出。'])
})

test('FG-14 字符预算只保留完整诊断，并计入超出条数及预算的错误', () => {
  const id = 'D'.repeat(64)
  const points = Array.from({ length: 13 }, (_, index) => ({ id: 'P'.repeat(78) + String(index).padStart(2, '0'), status: '错'.repeat(40) }))
  const directions = [{ id, points }]
  const fullLines = pointResultProblems(directions).map((message) => '- 测试方向「' + id + '」：' + message)
  assert.deepEqual(pointErrorLines(() => assertPointResults(directions)), [...fullLines.slice(0, 6), '另有 7 处问题未列出。'])
})

test('评审角度声明未覆盖写错大小写：判定照旧，原文留痕不吞', () => {
  const [angle] = normalizeSubmittedAngles({}, [{ id: 'security', name: '安全', verdict: 'pass', coverage: 'Uncovered', executionError: '目标文件读不了', findings: [] }])
  assert.equal(angle.verdict, 'uncovered')
  assert.equal(angle.coverage, 'uncovered')
  assert.equal(angle.coverageRaw, 'Uncovered', '声明原文要留一份，界面才能说清「它写的是 Uncovered」')
  assert.equal(angle.executionError, '目标文件读不了')
})

test('评审角度的 findings 不是数组：整份拒绝，不当成零发现', () => {
  // 静默清空等于把一个「写错格式的角度」判成零发现 pass：错得越离谱看起来越合格。
  assert.throws(() => normalizeSubmittedAngles({}, [{ id: 'a', name: '甲', verdict: 'pass', findings: 'nope' }]), /findings 必须是数组/u)
})

test('验收证据形状错在交件时就拦下，不等账本', () => {
  const problems = evidenceShapeProblems([
    { ac: 'AC-1', status: 'excluded', probe: { command: 'npm run x', exitCode: 0, failure: '' } },
    { ac: 'AC-2', status: 'pass', citations: [{ file: 'src/ui.js', line: 0, anchor: 'x' }], measurements: [{ element: 'input', reference: 'table', left: 800, right: 24, referenceLeft: 24, referenceRight: 800 }], runtime: { viewport: { width: 0, height: 900 } } },
  ])
  assert.deepEqual(problems.map((item) => item.path), [
    'acceptance[0].probe.exitCode',
    'acceptance[1].citations[0].line',
    'acceptance[1].measurements[0]',
    'acceptance[1].runtime.viewport',
  ])
  assert.throws(() => assertEvidenceShape([{ ac: 'AC-1', status: 'excluded', probe: { exitCode: 0 } }]), /改好后重新提交整份报告/u)
  assert.deepEqual(evidenceShapeProblems([{ ac: 'AC-1', status: 'pass' }]), [], '干净的证据不该被挑刺')
})
