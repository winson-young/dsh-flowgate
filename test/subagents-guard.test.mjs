import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import {
  SUBMIT_TOOLS, WAIT_MS, defer, eventually, fixture, makeHost, observe,
  reportFor, reportForActivation, turn, uncoveredReasonsOf, within,
} from './helpers/subagent-host.mjs'

await test('最终守卫默认拒绝未知、写入、代理、消息、流程、提权与调度能力', async () => {
  await fixture({ manualResult: true }, async (host) => {
    await host.advance()
    const pending = host.call('flowgate_review_run')
    await eventually(() => host.activations.length === 1, '子代理运行')
    const id = host.activations[0].childId
    for (const name of ['read', 'ops_read_files', 'ops_stat', 'ops_diff', 'ops_grep', 'ops_glob']) {
      assert.equal((await host.check(name, {}, id, true)).kind, 'allow', name)
    }
    for (const name of [
      'unknown_plugin_tool', 'ops_write_file', 'ops_edit_file', 'ops_remove', 'ops_batch',
      'ops_copy', 'ops_move', 'ops_replace', 'write', 'edit', 'str_replace_editor',
      'subagent', 'subagent_fork', 'send_message', 'flowgate_start', 'flowgate_cancel',
      'schedule_create', 'schedule_edit', 'suggest_workspace_rule',
    ]) assert.equal((await host.check(name, { path: 'src/auth/session.ts' }, id, true)).kind, 'deny', name)
    assert.equal((await host.check('ops_bash', { command: 'git diff --stat', sandbox_permissions: 'danger-full-access' }, id, true)).kind, 'deny', '只读命令也不得提权')
    assert.equal((await host.check('ops_result', { action: 'page', id: 'ref://fixture' }, id, true)).kind, 'allow')
    for (const action of ['put', 'release']) {
      assert.equal((await host.check('ops_result', { action, id: 'ref://fixture' }, id, true)).kind, 'deny')
    }
    assert.equal((await host.check('ops_result', { action: 'page', sandbox_permissions: 'danger-full-access' }, id, true)).kind, 'deny')
    assert.equal((await host.check('ops_bash', { command: 'pwd' }, id, true)).kind, 'allow')
    // 最终 tools.guard 也必须使用严格参数语法，不能让 parse 正则吃掉任意尾参。
    for (const command of ['node --check source.js', 'node --check "目录/语法 检查.js"',
      "node --check '目录/语法 检查.js'", 'bash -n deploy.sh', 'php -l index.php',
      'node --version', 'npm -v', 'python --version']) {
      assert.equal((await host.check('ops_bash', { command }, id, true)).kind, 'allow', command)
      const code = 'return await tools.ops_bash(' + JSON.stringify({ command }) + ');'
      assert.equal((await host.check('run_code', { code, description: '纯解析转发' }, id, true)).kind, 'allow', command)
    }
    for (const command of [
      'node --check --require ./preload.cjs source.js',
      'node --check --require=./preload.cjs source.js',
      'node --check --import ./preload.mjs source.js',
      'node --check --loader ./loader.mjs source.js',
      'node --check source.js --require ./preload.cjs',
      'node --check source.js --import ./preload.mjs',
      'node --check source.js --loader ./loader.mjs',
      'node --check source.js --trace-warnings',
      'node --check source.js other.js', 'node --check',
      'node --version --require ./preload.cjs', 'npm -v exec arbitrary',
      'bash -n +n deploy.sh', 'bash -n -c "touch changed"',
      'bash -n deploy.sh +n', 'bash -n deploy.sh -c "touch changed"',
      'php -l -r "unlink(1);"', 'php -l index.php -r "unlink(1);"',
      'tsc --noEmit -p tsconfig.json', 'deno check source.ts',
      'python -E test/check.py', 'perl -E "say 1"',
    ]) {
      for (const name of ['ops_bash', 'bash']) {
        assert.equal((await host.check(name, { command }, id, true)).kind, 'deny', name + ': ' + command)
      }
      const code = 'return await tools.ops_bash(' + JSON.stringify({ command }) + ');'
      assert.equal((await host.check('run_code', { code, description: 'parse 尾参逃逸' }, id, true)).kind, 'deny', command)
    }
    // 评审要核对「实际改了什么」，测试方向要核对工作区有没有多余改动；
    // 原来只认精确的 pwd，子代理只能按文件正文猜。git 的这三个子命令只读。
    for (const command of ['git diff --stat', 'git status', 'git log --oneline -5']) {
      assert.equal((await host.check('ops_bash', { command }, id, true)).kind, 'allow', command)
    }
    for (const args of [
      { script_path: 'script.sh' }, { command: 'node -e "process.exit(0)"' },
      { command: 'python -c "print(1)"' }, { command: 'pnpm test' },
      { command: 'npm run test' }, { command: 'git diff; touch changed' },
      { command: 'git diff && touch changed' }, { command: 'touch changed' },
    ]) assert.equal((await host.check('ops_bash', args, id, true)).kind, 'deny', JSON.stringify(args))
    for (let index = 0; index < 2; index++) {
      await eventually(() => host.activations.length > index, 'activation ' + index)
      host.activations[index].result.resolve(reportFor(host.activations[index].spec))
    }
    await host.complete('review', pending, { decision: 'skip' })
  })
})

await test('run_code 只允许严格 JSON 工具转发，主子流程共用最终守卫', async () => {
  await fixture({ manualResult: true }, async (host) => {
    await host.advance()
    const pending = host.call('flowgate_review_run')
    await eventually(() => host.activations.length === 1, '子代理运行')
    const id = host.activations[0].childId
    for (const code of [
      'return await tools.ops_read_files({"files":[{"path":"x"}]})',
      'await tools.ops_stat({"path":"x"});',
      'return await tools.ops_result({"action":"page","id":"ref://fixture"});',
      // 评审要一次核对十几个文件：并行只读是同一个判定的批量形式。
      'return await Promise.all([tools.ops_stat({"path":"x"}), tools.ops_grep({"pattern":"a"})]);',
      'return await Promise.all([\n  tools.ops_stat({"path":"x"}),\n  tools.read({"file_path":"src/auth/session.ts"}),\n]);',
    ]) {
      for (const session of [id, undefined]) {
        assert.equal((await host.check('run_code', { code, description: 'fixture' }, session, true)).kind, 'allow', code)
      }
    }
    for (const session of [id, undefined]) {
      const check = (code) => host.check('run_code', { code }, session, true)
      const text = 'return await tools.ops_stat({"path":"template-${literal}.txt"})'
      assert.equal((await check(text)).kind, 'allow')
      assert.equal((await check('return `template-${1 + 2}`')).kind, 'deny')
    }
    for (const code of [
      'return await tools.ops_write_file({"path":"x","content":"x","expectedRevision":"absent"});',
      'return await tools.run_code({"code":"return 1"});',
      'return await tools.ops_result({"action":"put","items":[]});',
      'return await tools.ops_result({"action":"release","id":"ref://fixture"});',
      'return await tools.ops_result({"action":"page","nested":{"action":"put"}});',
      'const fs = await import("node:fs"); fs.writeFileSync("x", "x");',
      'return await tools.ops_stat({"path":"x",});',
      'return await tools.ops_stat({"path":"x"}); await tools.ops_remove({"path":"x"});',
      'return await tools.ops_stat({"path": "x" + "y"});',
      'return await tools.ops_stat({path:"x"});',
      'return await tools.ops_stat({"path":"x","nested":{"__proto__":{"x":true}}});',
      'return await tools.ops_stat({"path":"x","nested":[{"constructor":"x"}]});',
      'return await tools.ops_stat({"path":"x","prototype":"x"});',
      'return await tools.ops_stat({"path":"x","action":"write"});',
      'return await tools.ops_stat({"path":"x","mode":"write"});',
      'return await tools.ops_stat({"path":"x","sandbox_permissions":"danger-full-access"});',
      'return await tools.ops_stat({"path":"x"});\nreturn 1;',
      // 并行形状也要逐个过同一套判定：夹一个写工具或非严格 JSON 就整体拒绝。
      'return await Promise.all([tools.ops_stat({"path":"x"}), tools.ops_write_file({"path":"x","content":"x"})]);',
      'return await Promise.all([tools.ops_stat({"path":"x"}), tools.run_code({"code":"return 1"})]);',
      'return await Promise.all([tools.ops_stat({path:"x"})]);',
      'return await Promise.all([tools.ops_stat({"path":"x"})]).then(() => 1);',
      'const r = await Promise.all([tools.ops_stat({"path":"x"})]); return r;',
    ]) assert.equal((await host.check('run_code', { code, description: 'fixture' }, id, true)).kind, 'deny', code)
    assert.equal((await host.check('run_code', { code: 'return await tools.ops_stat({"path":"x"});', sandbox_permissions: 'danger-full-access' }, id, true)).kind, 'deny')
    for (let index = 0; index < 2; index++) {
      await eventually(() => host.activations.length > index, 'activation ' + index)
      host.activations[index].result.resolve(reportFor(host.activations[index].spec))
    }
    await host.complete('review', pending, { decision: 'skip' })
  })
})

await test('S4 子代理只看 scope 清单：清单内放行、清单外一律拒，没有方向级写权限', async () => {
  await fixture({ onStart: async (activation, host) => {
    const id = activation.childId
    assert.equal((await host.check('ops_bash', { command: 'npm test' }, id, true)).kind, 'allow')
    assert.equal((await host.check('ops_bash', { command: 'python -E test/check.py' }, id, true)).kind, 'allow')
    for (const command of [
      'node --check --require ./preload.cjs source.js',
      'node --check source.js --require ./preload.cjs',
      'node --check source.js --import ./preload.mjs',
      'node --check source.js --loader ./loader.mjs',
      'bash -n +n deploy.sh', 'php -l -r "unlink(1);"',
      'perl -E "say 1"', 'tsc --noEmit -p tsconfig.json', 'deno check source.ts',
    ]) {
      assert.equal((await host.check('ops_bash', { command }, id, true)).kind, 'deny', command)
      const code = 'return await tools.ops_bash(' + JSON.stringify({ command }) + ');'
      assert.equal((await host.check('run_code', { code, description: 'S4 尾参逃逸' }, id, true)).kind, 'deny', command)
    }
    assert.equal((await host.check('ops_bash', { command: 'touch fixture-output' }, id, true)).kind, 'deny')
    assert.equal((await host.check('ops_write_file', { path: 'src/auth/session.ts' }, id, true)).kind, 'deny')
    assert.equal((await host.check('unknown_plugin_tool', {}, id, true)).kind, 'deny')
    assert.equal((await host.check('ops_bash', { command: 'pwd', sandbox_permissions: 'danger-full-access' }, id, true)).kind, 'deny')
  } }, async (host) => {
    await host.advance('S4', { reviewDecision: 'skip', commands: ['npm test', 'python -E test/check.py'] })
    const added = await host.action('addDirection', { name: '迁移回滚', points: ['迁移后回滚'], needsWrite: true })
    const direction = added.directions.find((item) => item.name === '迁移回滚')
    // 客户端多传的 needsWrite 被忽略：方向对象里没有这个概念，也没有任何授予结果。
    assert.equal('needsWrite' in direction, false)
    assert.equal('writeGranted' in direction, false)
    for (const item of added.directions.filter((item) => item.id !== direction.id)) {
      await host.action('toggleDirection', { id: item.id, enabled: false })
    }
    const { before } = await host.complete('test', host.call('flowgate_test_run'))
    // 迁移回滚 + 从 AC-1 派生的验收方向：两条方向各跑一次子代理。
    assert.equal(host.activations.length, before.test.directions.length)
    assert.equal(before.test.directions[0].id, direction.id)
  })
})

for (const [name, options, marker] of [
  ['启动失败', { startFails: true }, /fixture start failed/],
  ['执行失败', { executionFails: true }, /fixture execution failed/],
  ['非正常结束', { response: (activation) => ({ ...reportFor(activation.spec), stopReason: 'error' }) }, /error|正常结束/],
  ['坏 JSON', { response: () => ({ stopReason: 'completed', output: [{ type: 'text', text: '{invalid json' }] }) }, /JSON|报告|解析/],
]) {
  for (const kind of ['review', 'test']) {
    await test(kind + ' 的' + name + '可见降级且不悬挂', async () => {
      await fixture(options, async (host) => {
        await host.advance(kind === 'review' ? 'S3' : 'S4')
        // S4 的跳过不再免检：这些降级夹具没有真实 AC 证据，缺口必须显式接受。
        const skipPayload = kind === 'test' ? { decision: 'skip', acceptUncovered: true } : { decision: 'skip' }
        const { before } = await host.complete(kind, host.call('flowgate_' + kind + '_run'), skipPayload)
        const report = before[kind]
        assert.equal(before.stageSummary.execution.status, 'failed', '降级报告不能掩盖实际执行失败')
        assert.match(JSON.stringify(report), marker)
        if (kind === 'review') {
          assert.ok(report.angles.every((angle) => angle.verdict === 'advisory'))
          assert.ok(report.angles.every((angle) => angle.findings.length && angle.findings.every((finding) => finding.severity === 'MINOR')))
        } else {
          assert.ok(report.directions.every((direction) => direction.points.length && direction.points.every((point) => point.result === 'uncovered')))
        }
        if (!options.startFails) assert.ok(host.activations.every((activation) => activation.disposeCalls === 1 && activation.stopped))
        else for (const activation of host.activations) {
          assert.equal((await host.check('ops_write_file', { path: 'x' }, activation.childId, true)).kind, 'deny', '无 receipt 的启动失败不能证明资源已释放')
        }
      })
    })
  }
}

await test('正常完成也要等 dispose 结束，清理期间保护子会话且不提前聚合', async () => {
  const disposeGate = defer()
  await fixture({ disposeGate }, async (host) => {
    await host.advance()
    const pending = observe(host.call('flowgate_review_run'))
    await eventually(() => host.activations[0]?.disposeCalls === 1, '进入清理')
    const first = host.activations[0]
    assert.equal(first.stopped, false)
    assert.equal((await host.state()).stageSummary.execution.status, 'running', 'result 已完成但 dispose 未结束时仍在运行')
    assert.equal((await host.check('ops_write_file', { path: 'x' }, first.childId, true)).kind, 'deny')
    assert.equal((await host.state()).review, null)
    assert.equal(host.activations.length, 1)
    assert.equal(pending.settled, false)
    disposeGate.resolve()
    const { before } = await host.complete('review', pending.promise)
    assert.equal(before.stageSummary.execution.status, 'completed', '全部 dispose 成功后才显示执行完成')
    assert.ok(host.activations.every((activation) => activation.stopped))
  })
})

await test('清理失败：可见降级、继续隔离旧子会话，流程取消后也不撤销保护', async () => {
  await fixture({ cleanupFails: true }, async (host) => {
    await host.advance()
    const pending = host.call('flowgate_review_run')
    await eventually(async () => Boolean((await host.state()).review), '清理失败报告')
    const view = await host.state()
    assert.equal(host.activations.length, 2)
    assert.match(JSON.stringify(view.review), /fixture cleanup failed/)
    assert.ok(view.review.angles.every((angle) => angle.verdict === 'advisory'))
    for (const activation of host.activations) {
      assert.equal(activation.stopped, false)
      assert.equal((await host.check('ops_write_file', { path: 'x' }, activation.childId, true)).kind, 'deny')
    }
    await host.call('flowgate_cancel', { reason: 'fixture cleanup failure' })
    await within(pending, '取消失败清理后的门禁')
    for (const activation of host.activations) {
      assert.equal((await host.check('ops_write_file', { path: 'x' }, activation.childId, true)).kind, 'deny', 'result 已完成也不能替代 dispose 成功')
    }
  })
})

await test('signal 在 receipt 前取消：等待 receipt 并清理，不继续启动、不写报告', async () => {
  const receiptGate = defer()
  const controller = new AbortController()
  await fixture({ receiptGate, manualResult: true }, async (host) => {
    await host.advance()
    const pending = observe(host.call('flowgate_review_run', {}, { signal: controller.signal }))
    await eventually(() => host.activations.length === 1, 'startActivation 已进入')
    const activation = host.activations[0]
    assert.equal((await host.check('ops_write_file', { path: 'x' }, activation.childId, true)).kind, 'deny')
    controller.abort()
    await turn()
    assert.equal(pending.settled, false, 'receipt 未到，不能声称已完成清理')
    receiptGate.resolve()
    const outcome = await within(pending.promise, 'receipt 到达后取消完成')
    assert.equal(outcome.ok, false)
    assert.equal(outcome.error.name, 'AbortError')
    assert.equal(activation.disposeCalls, 1)
    assert.equal(activation.stopped, true)
    assert.equal(host.activations.length, 1)
    assert.equal((await host.state()).review, null)
    assert.equal((await host.state()).waiting, false)
  })
})

for (const failure of ['startFails', 'cleanupFails']) {
  await test('S4 方向执行失败后子会话仍被隔离，变更性 shell 始终被拒：' + failure, async () => {
    await fixture({ [failure]: true, onStart: async (activation, host) => {
      assert.equal((await host.check('ops_bash', { command: 'touch fixture-output' }, activation.childId, true)).kind, 'deny')
    } }, async (host) => {
      await host.advance('S4', { reviewDecision: 'skip' })
      const added = await host.action('addDirection', { name: '失败方向', points: ['执行并回滚'] })
      const custom = added.directions.find((direction) => direction.name === '失败方向')
      for (const direction of added.directions.filter((direction) => direction.id !== custom.id)) {
        await host.action('toggleDirection', { id: direction.id, enabled: false })
      }
      const pending = host.call('flowgate_test_run')
      await eventually(async () => Boolean((await host.state()).test), '失败方向报告')
      assert.equal((await host.state()).stage, 'S4')
      // 工作区方向 + 从 AC-1 派生的验收方向：两个都试过，失败也要留下现场。
      assert.equal(host.activations.length, (await host.state()).directions.length)
      const activation = host.activations[0]
      assert.equal(activation.stopped, false)
      assert.equal((await host.check('ops_write_file', { path: 'x' }, activation.childId, true)).kind, 'deny')
      assert.equal((await host.check('ops_bash', { command: 'touch fixture-output' }, activation.childId, true)).kind, 'deny')
      assert.match(JSON.stringify((await host.state()).test), /fixture (start|cleanup) failed/)
      await host.complete('test', pending)
      assert.equal((await host.check('ops_bash', { command: 'touch fixture-output' }, activation.childId, true)).kind, 'deny')
    })
  })
}

await test('夹具内断言不能被生产降级逻辑吞掉', async () => {
  await assert.rejects(fixture({ onStart: () => assert.fail('fixture assertion sentinel') }, async (host) => {
    await host.advance()
    await host.complete('review', host.call('flowgate_review_run'), { decision: 'skip' })
  }), /fixture assertion sentinel/)
})

for (const kind of ['review', 'test']) {
  await test(kind + ' 接收 structured 报告，不依赖文本 JSON', async () => {
    await fixture({ response: (activation) => ({
      stopReason: 'completed',
      structured: JSON.parse(reportForActivation(activation).output[0].text),
      output: [{ type: 'text', text: '这段文本不是 JSON' }],
    }) }, async (host) => {
      await host.advance(kind === 'review' ? 'S3' : 'S4')
      const { before } = await host.complete(kind, host.call('flowgate_' + kind + '_run'))
      if (kind === 'review') {
        assert.ok(before.review.angles.every((angle) => angle.findings[0].summary === 'fixture finding'))
      } else {
        assert.deepEqual(before.test.directions[0].points.map((point) => point.point), before.directions[0].points)
        assert.equal(before.test.directions[0].points[0].result, 'pass')
        assert.equal(before.test.directions[0].points[1].result, 'fail')
      }
    })
  })
}

await test('test 运行取消且清理失败：不生成报告，父流程结束仍保留隔离', async () => {
  const controller = new AbortController()
  await fixture({ manualResult: true, cleanupFails: true }, async (host) => {
    await host.advance('S4')
    await host.action('addDirection', { name: '稍后方向', points: ['不能继续启动'] })
    const pending = observe(host.call('flowgate_test_run', {}, { signal: controller.signal }))
    await eventually(() => host.activations.length === 1, '测试子代理运行')
    const activation = host.activations[0]
    controller.abort()
    const outcome = await within(pending.promise, '清理失败后取消')
    assert.equal(outcome.ok, false)
    assert.equal(outcome.error.name, 'AbortError')
    assert.match(outcome.error.message, /fixture cleanup failed/)
    assert.equal(activation.disposeCalls, 1)
    assert.equal(activation.stopped, false)
    assert.equal(host.activations.length, 1)
    assert.equal((await host.state()).test, null)
    assert.equal((await host.check('ops_write_file', { path: 'x' }, activation.childId, true)).kind, 'deny')
    await host.call('flowgate_cancel', { reason: 'fixture cleanup failure' })
    assert.equal((await host.check('ops_write_file', { path: 'x' }, activation.childId, true)).kind, 'deny')
  })
})

await test('测试子代理运行中改动方向配置，仍然只能跑 scope 清单里的命令', async () => {
  await fixture({ manualResult: true }, async (host) => {
    const previousHome = process.env.DSH_FLOWGATE_HOME
    process.env.DSH_FLOWGATE_HOME = join(host.cwd, 'hub-home')
    try {
      const direction = { id: 'running-scope', name: '运行中方向', points: ['运行中要点'] }
      const stages = { S1: null, S2: null, S3: null, S4: { ids: ['running-scope'], custom: [direction], edits: [] } }
      const members = await host.hub('members', {})
      assert.equal(members.status, 200)
      const added = await host.hub('add', { path: host.cwd, revision: members.body.revision })
      assert.equal(added.status, 200)
      const workspaceId = added.body.member.id
      assert.equal((await host.hub('rules', { workspaceId, stages })).status, 200)
      await host.advance('S4', { commands: ['npm test'] })
      const planned = (await host.state()).directions.length
      const frozen = (await host.call('flowgate_status')).testPlan[0].pointPlan[0]
      const running = observe(host.call('flowgate_test_run'))
      await eventually(() => host.activations.length === 1, '方向正在执行')
      const activation = host.activations[0]
      assert.equal((await host.check('ops_bash', { command: 'npm test' }, activation.childId, true)).kind, 'allow')
      assert.equal((await host.check('ops_bash', { command: 'touch fixture-output' }, activation.childId, true)).kind, 'deny')
      // 运行中把方向从工作区配置里删掉：放行依据只有 scope 清单，与方向配置无关。
      const changed = structuredClone(stages)
      changed.S4 = { ids: [], custom: [], edits: [] }
      assert.equal((await host.hub('rules', { workspaceId, stages: changed })).status, 200)
      const status = await host.state()
      assert.deepEqual(status.stageConfigs.S4.ids, [direction.id])
      assert.notEqual(status.ruleConfig.workspaceRevision, status.ruleConfig.revision)
      assert.equal((await host.check('ops_bash', { command: 'npm test' }, activation.childId, true)).kind, 'allow')
      assert.equal((await host.check('ops_bash', { command: 'touch fixture-output' }, activation.childId, true)).kind, 'deny')
      assert.equal((await host.check('ops_write_file', { path: 'src/auth/session.ts' }, activation.childId, true)).kind, 'deny')
      activation.result.resolve({ stopReason: 'completed', structured: { points: [{ id: frozen.id, result: 'pass' }] } })
      // 派生自 AC-1 的那条方向也要跑完，不然报告等不齐。
      for (let index = 1; index < planned; index += 1) {
        await eventually(() => host.activations.length === index + 1, '后续方向正在执行')
        const next = host.activations[index]
        next.result.resolve({ stopReason: 'completed', structured: { points: next.points.map((point) => ({ id: point.id, result: 'pass' })) } })
      }
      await eventually(async () => Boolean((await host.state()).test), '冻结计划报告落盘')
      const before = await host.state()
      assert.equal(before.test.directions[0].id, direction.id)
      assert.deepEqual(before.test.directions[0].points.map(({ id, point, result }) => ({ id, point, result })),
        [{ ...frozen, result: 'pass' }])
      const closure = await host.requestAction('gate', {
        decision: 'skip', testId: before.closureDecision.testId, acceptUncovered: true, uncoveredReasons: uncoveredReasonsOf(before),
      })
      assert.equal(closure.status, 200, JSON.stringify(closure.body))
      await within(running.promise, '签收按已采用规则生成的测试报告')
    } finally {
      if (previousHome === undefined) delete process.env.DSH_FLOWGATE_HOME
      else process.env.DSH_FLOWGATE_HOME = previousHome
    }
  })
})

for (const stage of ['S3', 'S4']) {
  await test('无子代理时 status 提供有效阶段 ID、要点与来源：' + stage, async () => {
    await fixture({ noService: true }, async (host) => {
      mkdirSync(join(host.cwd, '.dsh-flowgate'))
      writeFileSync(join(host.cwd, '.dsh-flowgate', 'config.json'), JSON.stringify({ version: 2, stages: {
        S1: null,
        S2: { ids: ['scope-only', 'workspace-rule'], edits: [{ id: 'scope-only', name: '开发编辑名', points: ['开发编辑标记'] }],
          custom: [{ id: 'workspace-rule', name: '开发新增名', points: ['开发新增标记'] }] },
        S3: { ids: ['correctness', 'workspace-review'], edits: [{ id: 'correctness', name: '评审编辑名', points: ['评审编辑标记'] }],
          custom: [{ id: 'workspace-review', name: '评审新增名', points: ['评审新增标记'] }] },
        S4: { ids: ['smoke', 'workspace-test'], edits: [{ id: 'smoke', name: '测试编辑名', points: ['测试编辑标记'] }],
          custom: [{ id: 'workspace-test', name: '测试新增名', points: ['测试新增标记'] }] },
      } }))
      await host.advance(stage)
      assert.equal((await host.state()).canSpawn, false)
      const status = await host.call('flowgate_status')
      assert.match(status.summary, /来源：工作区默认/)
      for (const token of stage === 'S3'
        ? ['correctness', '评审编辑名', '评审编辑标记', 'workspace-review', '评审新增名', '评审新增标记', 'scope-only', '开发编辑名', '开发编辑标记', 'workspace-rule', '开发新增名', '开发新增标记']
        : ['smoke', '测试编辑名', '测试编辑标记', 'workspace-test', '测试新增名', '测试新增标记']) {
        assert.ok(status.summary.includes(token), '主会话 status 缺少：' + token)
      }
    })
  })
}

for (const kind of ['review', 'test']) for (const cancellation of ['signal', 'flowgate_cancel', 'rollback']) {
  await test(kind + '运行中取消并等待清理：' + cancellation, async () => {
    const disposeGate = defer()
    const controller = new AbortController()
    await fixture({ manualResult: true, disposeGate }, async (host) => {
      if (kind === 'review') await host.advance('S3')
      else await host.advance('S4', { commands: ['npm test'] })
      if (kind === 'test') {
        const added = await host.action('addDirection', { name: '正在测试', points: ['清单命令'] })
        const custom = added.directions.find((direction) => direction.name === '正在测试')
        for (const direction of added.directions.filter((direction) => direction.id !== custom.id)) {
          await host.action('toggleDirection', { id: direction.id, enabled: false })
        }
        await host.action('addDirection', { name: '稍后方向', points: ['不能继续启动'] })
      }
      const pending = observe(host.call('flowgate_' + kind + '_run', {}, { signal: controller.signal }))
      await eventually(() => host.activations.length === 1, '子代理运行中')
      const activation = host.activations[0]
      if (kind === 'test') assert.equal((await host.check('ops_bash', { command: 'npm test' }, activation.childId, true)).kind, 'allow')
      let request
      if (cancellation === 'signal') controller.abort()
      else if (cancellation === 'flowgate_cancel') request = host.call('flowgate_cancel', { reason: 'fixture cancellation' })
      else request = host.action('gate', { decision: 'back', to: 'S2', trigger: 'review' })
      request?.catch(() => {})
      await eventually(() => activation.disposeCalls === 1, '取消触发 dispose')
      assert.equal((await host.check('ops_write_file', { path: 'x' }, activation.childId, true)).kind, 'deny', '父流程已结束或回退也要保护清理中的子会话')
      // 回退到 S2 后 scope 清单仍然有效，那里由既有用例覆盖；取消与结束则必须立刻失效。
      if (kind === 'test' && cancellation !== 'rollback') assert.equal((await host.check('ops_bash', { command: 'npm test' }, activation.childId, true)).kind, 'deny', '取消后清理期间不再放行清单内命令')
      assert.equal(pending.settled, false)
      assert.equal(host.activations.length, 1)
      disposeGate.resolve()
      const outcome = await within(pending.promise, '取消后停止')
      assert.equal(outcome.ok, false)
      assert.equal(outcome.error.name, 'AbortError')
      if (request) await within(request, '取消/回退请求')
      assert.equal(activation.stopped, true)
      assert.equal(host.activations.length, 1)
      const state = await host.state()
      assert.equal(state[kind], null)
      assert.equal(state.waiting, false)
      assert.notEqual(state.stageSummary.execution.status, 'completed', '取消或回退不能显示执行成功')
      if (cancellation === 'rollback') assert.equal(state.stage, 'S2')
      if (cancellation === 'flowgate_cancel') assert.equal(state.cancelled, true)
    })
  })
}
