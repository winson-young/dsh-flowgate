// R20：只读白名单补上包管理器的查询子命令（npm ls / npm view / pnpm list …）。
//
// 施工单 B4 实测里 Agent 想「先看一眼装了什么」：git status 放行、npm ls 被拒。
// 两类动作都不写工作区、都不改历史，答案却不一致。拒绝一条纯读取的命令，
// 换来的是换个写法重试，或者干脆不看——白名单漏一项，代价落在每一轮开发里。
//
// 判定只有一份：readonlyCommandOk（lib/shellchain.js）。主 Agent 的 shellDenial、
// 子代理的 readonlyDenial、验收记账的 commandAuthorized 都调它，所以三条通道
// 必须给出同一个答案。这份用例逐条比对三处——只验一处等于没验。
import assert from 'node:assert/strict'
import { acceptanceLedger } from '../lib/acceptance.js'
import { readonlyDenial, shellDenial } from '../lib/guard.js'
import { readonlyCommandOk, splitCommandChain } from '../lib/shellchain.js'

let passed = 0
const failures = []
async function check(name, fn) {
  try {
    await fn()
    passed += 1
  } catch (error) {
    failures.push({ name, error })
  }
}

/** 只读查询：读依赖树、读包元数据、读配置，不写工作区也不改清单。 */
const READONLY = [
  'npm ls',
  'npm ls --depth=0',
  'npm list',
  'npm view lodash version',
  'npm info react',
  'npm why left-pad',
  'npm outdated',
  'npm pkg get name',
  'npm config get registry',
  'pnpm list',
  'pnpm ls -r',
  'yarn list',
  'bun pm ls',
  'git diff --stat',
]

/** 变更性命令：装包、跑脚本、发布、改配置——共享前缀不是放行的理由。 */
const MUTATING = [
  'npm install',
  'npm i lodash',
  'npm ci',
  'npm run build',
  'npm exec x',
  'npm publish',
  'npm link',
  'npm pack',
  'npm init',
  'npm set registry x',
  'npm config set registry x',
  'npm pkg set name=x',
  'pnpm add lodash',
  'yarn add lodash',
]

/** 主通道用的流程：已冻结、清单里只有 npm test，所以只读命令之外的都得靠清单。 */
const flowAt = (stage = 'S2') => ({
  id: 'f_r20',
  cwd: '/tmp/r20',
  stage,
  finished: false,
  events: [],
  scope: { frozen: true, data: { in_scope: { files_expected_to_change: [], commands: ['npm test'] } } },
  scopeCycle: { epoch: 1, draft: null, dropped: [], risks: [], riskLast: [], strikes: null, requests: [], pendingCommands: [], declinedCommands: [] },
})

/** 记账通道的最小流程：一条 AC 声明了某条命令，测试阶段拿同一条命令作证据。 */
const ledgerFlow = (command) => ({
  events: [{ type: 'shell.result', detail: { command, dir: '.', exitCode: 0 } }],
  scope: {
    data: {
      acceptance_criteria: [{
        id: 'AC-1',
        when: '跑依赖检查',
        then: '能读到依赖树',
        verification: { method: 'unit', procedure: '跑 ' + command + ' 看依赖树', commands: [command] },
      }],
      in_scope: { commands: [], files_expected_to_change: ['src/app.js'] },
    },
  },
  test: {
    snapshot: { id: 'a'.repeat(64), complete: true, files: [], errors: [], at: '2026-12-06T00:00:00.000Z' },
    acceptance: [{
      ac: 'AC-1',
      status: 'pass',
      method: 'unit',
      command,
      exitCode: 0,
      version: 'a'.repeat(64),
      citations: [{ file: 'src/app.js', line: 1, anchor: 'export const value' }],
    }],
  },
})

const ledgerRuntime = {
  cwd: '/tmp/r20',
  scopeFiles: ['src/app.js'],
  evidenceSources: [{ file: 'src/app.js', lineCount: 2, lines: ['export const value = 1', ''] }],
}

await check('R20：包管理查询命令进只读白名单，git diff --stat 也钉住', () => {
  for (const command of READONLY) assert.equal(readonlyCommandOk(command), true, command + ' 应当被当成只读')
})

await check('R20：装包、跑脚本、发布、改配置仍然不是只读', () => {
  for (const command of MUTATING) assert.equal(readonlyCommandOk(command), false, command + ' 不该被当成只读')
})

await check('R20：子命令按词边界命中，共享前缀不算命中', () => {
  // 正则是「子命令 + 词边界」，不是前缀匹配：少一个边界，npm ls 会顺手放行 npm lsinstall。
  for (const command of ['npm lsinstall', 'npm viewlodash', 'npm lsfoo bar', 'npm list-all', 'npm']) {
    assert.equal(readonlyCommandOk(command), false, command + ' 不该被当成只读')
  }
})

await check('R20：带冒号的尾参不进白名单，避免一条查询顺手改配置', () => {
  assert.equal(readonlyCommandOk('npm view lodash --registry=http://evil.example'), false)
  assert.equal(readonlyCommandOk('npm view lodash version'), true)
})

await check('R20：链式命令不会因为第一段只读就整条放行', () => {
  const chain = 'npm ls && rm -rf src'
  assert.equal(readonlyCommandOk(chain), false, '整条链里有写操作，不能算只读')
  const split = splitCommandChain(chain)
  assert.equal(split.ok, true)
  assert.equal(readonlyCommandOk(split.segments[0].baseMasked), true, '第一段是只读查询')
  assert.equal(readonlyCommandOk(split.segments[1].baseMasked), false, '第二段是写操作')
})

await check('R20：主通道与子代理通道对同一条命令给出同一个答案', () => {
  const flow = flowAt()
  for (const command of READONLY) {
    assert.equal(shellDenial(flow, { command }), null, '主通道应当放行：' + command)
    assert.equal(readonlyDenial('bash', { command }), null, '子代理通道应当放行：' + command)
  }
  for (const command of MUTATING) {
    const main = shellDenial(flow, { command })
    const sub = readonlyDenial('bash', { command })
    assert.ok(main, '主通道应当拒绝：' + command)
    assert.ok(sub, '子代理通道应当拒绝：' + command)
    // 两条通道拒绝的是同一件事，文案不必逐字相同，但都要说清「不在清单里」。
    assert.match(main, /未获授权|不在清单/u, main)
    assert.match(sub, /不在清单/u, sub)
  }
})

await check('R20：记账通道用同一份判定，只读命令不必写进批准清单', () => {
  // 只读查询作证据：没有出现在 scope.commands 里也成立，否则「看一眼」就成了不可证的事。
  const readonlyFlow = ledgerFlow('npm ls --depth=0')
  const readonlyLedger = acceptanceLedger(readonlyFlow, readonlyFlow.test.snapshot, ledgerRuntime)
  assert.equal(readonlyLedger.items[0].status, 'pass', JSON.stringify(readonlyLedger.items[0]))
  // 变更性命令作证据：清单里没有就退回未覆盖，理由必须点名那条命令。
  const mutatingFlow = ledgerFlow('npm install')
  const mutatingLedger = acceptanceLedger(mutatingFlow, mutatingFlow.test.snapshot, ledgerRuntime)
  assert.equal(mutatingLedger.items[0].status, 'uncovered', JSON.stringify(mutatingLedger.items[0]))
  assert.match(String(mutatingLedger.items[0].reason), /不在授权命令清单内：npm install/u)
})

console.log('\n全部通过：' + passed + ' 项')
if (failures.length) {
  console.log('失败：' + failures.length + ' 项')
  for (const item of failures) console.log(' - ' + item.name + '：' + (item.error?.stack ?? item.error))
  process.exitCode = 1
}
