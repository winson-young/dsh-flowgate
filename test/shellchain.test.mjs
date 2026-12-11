import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readonlyDenial, shellDenial } from '../lib/guard.js'
import { validatedPendingScope, validateCommandSupplement } from '../lib/scope.js'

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

const inlineCommand = 'node -e "process.exit(0)"'
const outputCommand = 'git diff --output=result.patch'
const inlineGuidanceFrom = (denial) => denial.match(/内联命令本身[^\n]*\n[\s\S]*?S2\s*\/\s*S4[^\n]*。/u)?.[0]
const oldInlineExit = /确实要跑：写进对齐确认的 scope\.commands/u

// FG-13 / E2E-11 / G68：实际执行、补录与 S1 清单体检给出相同的内联处理方式。
test('FG-13 主代理与只读子代理共用内联拒绝文案，即使在清单内仍拦截', (t) => {
  const cwd = temp(t)
  // 这里只验证守卫对清单内脚本命令的放行判定，不启动脚本。
  const scriptCommand = 'node test/check.mjs'
  const args = { command: inlineCommand }
  const childDenial = readonlyDenial('bash', args, () => null)
  assert.match(childDenial, /评审 \/ 测试子代理是只读的/u)
  assert.match(childDenial, /解释器内联执行/u)
  const guidance = inlineGuidanceFrom(childDenial)
  assert.ok(guidance, '应给出从内联禁止到已批准命令执行的完整提示')
  assert.match(guidance, /内联命令本身[^。]*无法补录到 scope\.commands/u)
  assert.match(guidance, /read \/ ops_read_files \/ ops_grep/u)
  assert.match(guidance, /node --check/u)
  assert.match(guidance, /G44[^。]*不能代替验收[^。]*实际运行证据/u)
  assert.match(guidance, /仓库里已有、可审查的测试脚本[^。]*S1[^。]*列出运行命令/u)
  assert.match(guidance, /新增或修改脚本[^。]*同时[^。]*本次会动的文件/u)
  assert.match(guidance, /批准后在 S2 用文件工具[^。]*S2\s*\/\s*S4 执行已批准的命令/u)
  assert.doesNotMatch(childDenial, oldInlineExit)

  for (const stage of ['S1', 'S2', 'S3', 'S4']) {
    const flow = flowAt(cwd, stage, [inlineCommand, scriptCommand])
    const denial = shellDenial(flow, args)
    assert.match(denial, /解释器内联执行/u, stage)
    assert.equal(inlineGuidanceFrom(denial), guidance, stage)
    assert.doesNotMatch(denial, oldInlineExit, stage)
    const scriptDenial = shellDenial(flow, { command: scriptCommand })
    if (stage === 'S2' || stage === 'S4') {
      assert.equal(scriptDenial, null, stage)
      assert.ok(shellDenial(flowAt(cwd, stage), { command: scriptCommand }), stage)
    } else {
      assert.ok(scriptDenial, stage)
    }
  }
})

test('FG-13 内联拒绝、补录与 S1 清单体检的下一步一致', (t) => {
  const cwd = temp(t)
  const denial = shellDenial(flowAt(cwd, 'S2'), { command: inlineCommand })
  const guidance = inlineGuidanceFrom(denial)
  assert.ok(guidance)
  const supplement = validateCommandSupplement(cwd, { command: inlineCommand, dir: '.', cwd })
  assert.equal(supplement.ok, false)
  assert.equal(supplement.code, 'invalid-command')
  assert.equal(inlineGuidanceFrom(supplement.message), guidance)
  assert.doesNotMatch(supplement.message, oldInlineExit)
  assert.throws(() => validatedPendingScope(cwd, { files_expected_to_change: ['src/a.ts'], commands: [inlineCommand] }), (err) => {
    assert.match(err.message, /永远不会被放行/u)
    assert.equal(inlineGuidanceFrom(err.message), guidance)
    assert.doesNotMatch(err.message, oldInlineExit)
    return true
  })
})

test('E2E-11 --output 的出路是文件工具，不是换个写法再试', (t) => {
  const cwd = temp(t)
  const denial = shellDenial(flowAt(cwd, 'S2', [outputCommand]), { command: outputCommand })
  assert.ok(denial)
  assert.match(denial, /把输出写进文件/u)
  // 这一段要的是文件内容，所以出路是读/写工具，而不是「去执行侧想办法」。
  assert.match(denial, /read \/ ops_read_files \/ ops_grep/u)
  assert.match(denial, /edit \/ write/u)
  // 说清 --output 绕开的是哪道核对：冻结 scope 的逐目标核对。
  assert.match(denial, /冻结 scope/u)
  assert.equal(inlineGuidanceFrom(denial), undefined)
  assert.doesNotMatch(denial, /node --check|测试脚本/u)
  const childDenial = readonlyDenial('bash', { command: outputCommand }, () => null)
  assert.match(childDenial, /评审 \/ 测试子代理是只读的/u)
  assert.equal(childDenial.split('\n').slice(1).join('\n'), denial.split('\n').slice(1).join('\n'))
  const supplement = validateCommandSupplement(cwd, { command: outputCommand, dir: '.', cwd })
  assert.equal(supplement.ok, false)
  assert.equal(supplement.code, 'invalid-command')
  assert.match(supplement.message, /--output[^\n]*不能补录[^\n]*文件工具/u)
  assert.doesNotMatch(supplement.message, /测试脚本/u)
  assert.throws(() => validatedPendingScope(cwd, { files_expected_to_change: ['src/a.ts'], commands: [outputCommand] }), (err) => {
    assert.match(err.message, /永远不会被放行/u)
    assert.match(err.message, /--output[^\n]*不能补录[^\n]*文件工具/u)
    assert.doesNotMatch(err.message, /测试脚本/u)
    return true
  })
})

test('E2E-11 分类函数只回答类别，措辞留给调用方', () => {
  const of = (command) => shellDenial(flowAt('/tmp', 'S2', []), { command })
  // 各类命令按各自对应的拒绝原因给出提示。
  assert.ok(of('git diff --output=x.patch').includes('把输出写进文件'))
  assert.ok(of('node -e "1"').includes('解释器内联'))
  assert.ok(of('python -c "print(1)"').includes('解释器内联'))
  assert.ok(of('bash -c "true"').includes('解释器内联'))
  // 只读命令与普通变更性命令不进入这条文案。
  assert.equal(of('git status'), null)
  assert.doesNotMatch(of('npm test') ?? '', /解释器内联|把输出写进文件/u)
})

