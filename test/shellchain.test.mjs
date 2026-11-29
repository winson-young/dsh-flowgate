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
