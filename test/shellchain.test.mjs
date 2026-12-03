import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shellDenial } from '../lib/guard.js'

/**
 * 命令行判定的两组矩阵原来长在 test/host.test.mjs 里，靠 makeHost 起真流程才跑得起来。
 * 它们其实只喂假流程对象、只调 shellDenial：搬出来之后「命令怎么判」可以单独跑，
 * host 那边只剩「宿主怎么接线」的用例——和 guard.test.mjs 是同一条分工线。
 */

const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-shellchain-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return realpathSync.native(dir)
}

/** 最小流程对象：只带 shellDenial 真正会读的字段。 */
const flowAt = (cwd, stage, commands = []) => ({
  id: 'f_shellchain',
  sessionId: 'sess_shellchain',
  cwd,
  stage,
  finished: false,
  events: [],
  scope: { frozen: true, data: { in_scope: { files_expected_to_change: ['src/a.ts'], commands, capabilities: [] } } },
  scopeCycle: { epoch: 1, draft: null, dropped: [], risks: [], riskLast: [], strikes: null, requests: [], pendingCommands: [], declinedCommands: [] },
})

// 真实 --check 会不会写盘由 test/spawn.test.mjs 起真进程证明：那一套在受限环境里
// 显式记 SKIP（FLOWGATE_TEST_SKIP），主套件不再依赖能否派生进程。
// 这里只钉守卫对 parse 尾参与 preload 的字符串判定。
test('node --check 只认 parse 尾参：preload 与额外脚本在 S1 / S3 一律拒', (t) => {
  const cwd = temp(t)
  const safe = ['node --check a.js', 'node --check "语法 检查.cjs"', "node --check '语法 检查.cjs'"]
  const unsafe = [
    'node --check --require ./preload.cjs "语法 检查.cjs"',
    'node --check --require=./preload.cjs a.js',
    'node --check --import ./preload.mjs a.js', 'node --check --loader ./loader.mjs a.js',
    'node --check a.js --require ./preload.cjs', 'node --check a.js --import ./preload.mjs',
    'node --check a.js --loader ./loader.mjs', 'node --check a.js --trace-warnings',
    'node --check a.js b.js', 'node --check',
    'bash -n +n deploy.sh', 'bash -n -c "touch changed"', 'bash -n deploy.sh +n',
    'php -l -r "unlink(1);"', 'php -l index.php -r "unlink(1);"',
    'tsc --noEmit -p tsconfig.json', 'deno check source.ts',
    'node --version --require ./preload.cjs',
  ]
  for (const stage of ['S1', 'S3']) {
    const flow = flowAt(cwd, stage)
    for (const command of safe) assert.equal(shellDenial(flow, { command }), null, stage + ': ' + command)
    for (const command of unsafe) assert.ok(shellDenial(flow, { command }), stage + ': ' + command)
  }
})

// python -E 忽略环境变量，不是内联执行；清单提交与实际 S2/S4 判定必须一致。
test('解释器隔离选项按生态判定：python -E 与 wrapper 放行，perl / php 内联仍拒', (t) => {
  const cwd = temp(t)
  const wrappers = ['mvnw --version', 'gradlew -v']
  const commands = ['python -E test/check.py', 'php -F test/check.php', ...wrappers]
  const flow = flowAt(cwd, 'S1', commands)
  for (const stage of ['S1', 'S2', 'S3', 'S4']) {
    const at = { ...flow, stage }
    const denial = shellDenial(at, { command: commands[0] })
    if (stage === 'S2' || stage === 'S4') assert.equal(denial, null, stage)
    else assert.ok(denial, stage)
    const fileModeDenial = shellDenial(at, { command: commands[1] })
    if (stage === 'S2' || stage === 'S4') assert.equal(fileModeDenial, null, stage)
    else assert.ok(fileModeDenial, stage)
    // 没写进清单时，同样的命令在 S2 / S4 也要拒：放行来自清单，不来自命令形状。
    const unapproved = { ...flow, stage, scope: { frozen: true, data: { in_scope: { commands: [] } } } }
    assert.ok(shellDenial(unapproved, { command: commands[1] }), stage)
    for (const command of ['perl -E "say 1"', 'php -E "echo 1;"', 'php -nE1']) {
      assert.ok(shellDenial({ ...unapproved, scope: { frozen: true, data: { in_scope: { commands: [command] } } } }, { command }), stage + ': ' + command)
    }
    for (const command of wrappers) {
      assert.ok(shellDenial(unapproved, { command }), command)
      const wrapperDenial = shellDenial(at, { command })
      if (stage === 'S2' || stage === 'S4') assert.equal(wrapperDenial, null, command)
      else assert.ok(wrapperDenial, command)
    }
    // 版本查询是只读，四个阶段都放行。
    for (const command of ['node --version', 'npm -v', 'python --version', 'perl --version', 'mvn --version', 'gradle -v']) {
      assert.equal(shellDenial(at, { command }), null, command)
    }
  }
})

/**
 * E2E-11 / G68：内联执行与 --output 被拒时，文案要给出可核对的出路。
 *
 * 判定本身在这一组用例里一个字没变——变的只是被拒之后 Agent 读到的内容。所以断言分两层：
 * 真值（仍然被拒）在前，出路（文案含具体替代路径）在后。只断言真值的话，文案退化回一句
 * 「请改用读取工具」也照样通过，而那正是这条问题报的现场。
 */
test('E2E-11 内联执行被拒时给出三条出路，且不因阶段或授权而放行', (t) => {
  const cwd = temp(t)
  const flow = flowAt(cwd, 'S1')
  for (const stage of ['S1', 'S2', 'S3', 'S4']) {
    // 就算用户把这条命令写进清单，判定也看命令形状：内联永不执行。
    const at = { ...flow, stage, scope: { frozen: true, data: { in_scope: { commands: ['node -e "process.exit(0)"'] } } } }
    const denial = shellDenial(at, { command: 'node -e "process.exit(0)"' })
    assert.ok(denial, stage + ' 不该放行')
    assert.match(denial, /解释器内联执行/u, stage)
    // 出路一：读源码就够。
    assert.match(denial, /read \/ ops_read_files \/ ops_grep/u, stage)
    // 出路二：语法检查走只读白名单里的 node --check。
    assert.match(denial, /node --check/u, stage)
    // 出路三：确实要跑就写进 scope.commands，由用户在批准时过目。
    assert.match(denial, /scope\.commands/u, stage)
    // 顺带说清为什么求值不是出路：只读命令不构成验收证据（G44）。
    assert.match(denial, /G44/u, stage)
  }
})

test('E2E-11 --output 的出路是文件工具，不是换个写法再试', (t) => {
  const cwd = temp(t)
  const denial = shellDenial(flowAt(cwd, 'S2', ['git diff --output=evil.patch']), { command: 'git diff --output=evil.patch' })
  assert.ok(denial)
  assert.match(denial, /把输出写进文件/u)
  // 这一段要的是文件内容，所以出路是读/写工具，而不是「去执行侧想办法」。
  assert.match(denial, /read \/ ops_read_files \/ ops_grep/u)
  assert.match(denial, /edit \/ write/u)
  // 说清 --output 绕开的是哪道核对：冻结 scope 的逐目标核对。
  assert.match(denial, /冻结 scope/u)
  // 两类逃逸的出路不同，所以不能给同一句文案。
  assert.doesNotMatch(denial, /node --check/u)
})

test('E2E-11 分类函数只回答类别，措辞留给调用方', () => {
  const of = (command) => shellDenial(flowAt('/tmp', 'S2', []), { command })
  // 同一段里两类都命中时，--output 优先：它没有只读等价物，说明必须按写盘讲。
  assert.ok(of('git diff --output=x.patch').includes('把输出写进文件'))
  assert.ok(of('node -e "1"').includes('解释器内联'))
  assert.ok(of('python -c "print(1)"').includes('解释器内联'))
  assert.ok(of('bash -c "true"').includes('解释器内联'))
  // 只读命令与普通变更性命令不进入这条文案。
  assert.equal(of('git status'), null)
  assert.doesNotMatch(of('npm test') ?? '', /解释器内联|把输出写进文件/u)
})

