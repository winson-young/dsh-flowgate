import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import {
  SUBMIT_TOOLS, WAIT_MS, defer, eventually, fixture, makeHost, observe,
  reportFor, reportForActivation, turn, uncoveredReasonsOf, within,
} from './helpers/subagent-host.mjs'

await test('新版 test：按方向聚合通过、失败与未覆盖，清理后才进入门禁', async () => {
  await fixture({}, async (host) => {
    await host.advance('S4', { reviewDecision: 'skip' })
    const added = await host.action('addDirection', { name: '三种验证结果', points: ['主路径', '错误路径', '未覆盖路径'] })
    const custom = added.directions.find((item) => item.name === '三种验证结果')
    for (const direction of added.directions.filter((item) => item.id !== custom.id)) {
      await host.action('toggleDirection', { id: direction.id, enabled: false })
    }
    const { before, value } = await host.complete('test', host.call('flowgate_test_run'))
    assert.equal(host.activations.length, before.directions.length)
    assert.match(host.activations[0].spec.prompt[0].text, /默认可用的 read/)
    assert.doesNotMatch(host.activations[0].spec.prompt[0].text, /直接调用 tools\.ops_read_files/)
    assert.equal(before.test.failed, 1)
    assert.equal(before.test.by, 'subagents')
    assert.deepEqual(before.test.directions[0].points.map((point) => point.result), ['pass', 'fail', 'uncovered'])
    assert.equal(value.directions, before.directions.length)
    const planned = before.directions.reduce((count, direction) => count + direction.pointPlan.length, 0)
    assert.deepEqual(value.pointAudit, { planned, submitted: planned, accepted: planned, dropped: 0, missing: 0, extra: 0 })
    assert.deepEqual(before.test.pointAudit, value.pointAudit)
    assert.ok(host.activations.every((activation) => activation.disposeCalls === 1 && activation.stopped))
  })
})

for (const [name, options, explanation] of [
  ['无服务', { noService: true }, /subagents|服务/i],
  ['仅旧 start/list', { legacyOnly: true }, /subagents|新版|服务|startActivation/i],
  ['缺 getProvider', { noGetProvider: true }, /subagents|服务|getProvider/i],
  ['缺 startActivation', { noStartActivation: true }, /subagents|服务|startActivation/i],
  ['spawn 未注册', { noProvider: true }, /provider|spawn|注册/i],
  ['provider 不支持预留 ID', { nonContinuable: true }, /continuable|预留|prepare|provider/i],
  ['provider 查询失败', { providerThrows: true }, /provider|lookup|服务/i],
  ['缺最终 guard', { noGuard: true }, /只读|guard/i],
]) {
  await test('能力不足不启动：' + name, async () => {
    await fixture(options, async (host) => {
      await host.advance()
      assert.equal((await host.state()).canSpawn, false)
      const { before } = await host.complete('review', host.call('flowgate_review_run'), { decision: 'skip' })
      assert.equal(host.activations.length, 0)
      assert.deepEqual(host.oldCalls, [])
      assert.ok(before.review.angles.every((angle) => angle.verdict === 'advisory'))
      assert.ok(before.review.angles.every((angle) => angle.findings.length && angle.findings.every((finding) => finding.severity === 'MINOR')))
      assert.match(JSON.stringify(before.review), explanation)
    })
  })
}

await test('R4 测试子代理回报通过但退出码非零：同一份判据在交件期就拦住', async () => {
  await fixture({ response: (activation) => {
    const base = reportForActivation(activation)
    const body = JSON.parse(base.output[0].text)
    return { ...base, structured: { ...body, acceptance: [{
      ac: 'AC-1', status: 'pass', method: 'unit',
      citations: [{ file: 'src/auth/session.ts', line: 1, anchor: 'fixture source' }],
      command: 'npm test', exitCode: 1,
    }] } }
  } }, async (host) => {
    await host.advance('S4', { commands: ['npm test'], criteria: [{ id: 'AC-1', when: '运行', then: '可验证',
      verification: { method: 'unit', procedure: '跑一次 npm test 并看退出码', commands: ['npm test'] } }] })
    const { before, value } = await host.complete('test', host.call('flowgate_test_run'))
    assert.equal(value.decision, 'needs-revision')
    assert.match(value.revisions.join('；'), /AC-1 的退出码是 1，却标成通过/)
    assert.equal(before.test.acceptance[0].rejection.code, 'evidence-incomplete')
    assert.equal(before.gate.request ?? null, null)
  })
})

await test('N18 子代理按已发布 ID 对齐改写以及乱序的结果', async () => {
  await fixture({ response: (activation) => ({
    stopReason: 'completed', structured: { points: (activation.pointPlan ?? []).map(({ id }) => ({ id, point: '措辞变化', result: 'pass' })).reverse() },
  }), onStart: async (activation, host) => {
    const direction = (await host.state()).directions.find((item) => activation.spec.label === '测试：' + item.name)
    activation.pointPlan = direction.pointPlan
  } }, async (host) => {
    await host.advance('S4')
    const { before } = await host.complete('test', host.call('flowgate_test_run'))
    const expected = before.directions[0]
    assert.ok(expected.pointPlan?.every(({ id }) => id), '状态必须发布稳定 ID')
    assert.deepEqual(before.test.directions[0].points.map(({ id, point, result }) => ({ id, point, result })),
      expected.pointPlan.map(({ id, point }) => ({ id, point, result: 'pass' })))
  })
})

await test('FG-02 手工交件拒绝未知要点编号，修正后按状态中的固定计划归档', async () => {
  await fixture({}, async (host) => {
    await host.advance('S4')
    await host.action('addDirection', { name: '交件中整组省略', points: ['仍需保留未覆盖'] })
    const plan = (await host.state()).directions
    const desired = plan[0]
    const status = await host.call('flowgate_status')
    assert.deepEqual(status.testPlan?.find(({ id }) => id === desired.id)?.pointPlan, desired.pointPlan)
    assert.match(status.summary, new RegExp(desired.pointPlan[0].id))
    const directions = [{ id: desired.id, name: desired.name, points: [{ id: desired.pointPlan[0].id, result: 'pass' }] }]
    await assert.rejects(host.call('flowgate_test', { directions: [{ ...directions[0], points: [
      ...directions[0].points, { id: 'unknown', point: desired.pointPlan[1].point, result: 'pass' },
    ] }] }), /unknown[\s\S]*本次报告未保存/)
    assert.ok(!(await host.state()).test)
    const { before } = await host.complete('test', host.call('flowgate_test', { directions }))
    const actual = before.test.directions[0].points
    assert.deepEqual(actual.map(({ id, point }) => ({ id, point })), desired.pointPlan)
    assert.equal(actual[0].result, 'pass')
    assert.equal(actual[1].result, 'uncovered')
    const omitted = plan.find((direction) => direction.name === '交件中整组省略')
    assert.deepEqual(before.test.directions.find(({ id }) => id === omitted.id).points.map(({ id, point, result }) => ({ id, point, result })),
      omitted.pointPlan.map(({ id, point }) => ({ id, point, result: 'uncovered' })))
    const planned = plan.reduce((count, direction) => count + direction.pointPlan.length, 0)
    assert.deepEqual(before.test.pointAudit, { planned, submitted: 1, accepted: 1, dropped: 0, missing: planned - 1, extra: 0 })
  })
})

await test('FG-02 手工交件按唯一归一化文本匹配，并单列计划外的自定义方向', async () => {
  await fixture({}, async (host) => {
    await host.advance('S4')
    const expected = (await host.call('flowgate_status')).testPlan[0]
    const extra = { id: 'custom-extra', name: '自定义方向', points: [{ point: '自定义要点', result: 'pass' }] }
    const known = { id: expected.id, name: expected.name, points: [{ point: '  ' + expected.pointPlan[0].point + '！  ', result: 'pass' }] }
    const { before } = await host.complete('test', host.call('flowgate_test', { directions: [known, extra] }))
    const [archived] = before.test.directions
    const custom = before.test.directions.at(-1)
    assert.equal(archived.points[0].id, expected.pointPlan[0].id)
    assert.equal(archived.points[0].result, 'pass')
    assert.equal(archived.points[1].result, 'uncovered')
    assert.equal(custom.source, 'extra')
    assert.deepEqual(custom.points.map(({ point, result }) => ({ point, result })), extra.points)
    assert.equal(before.test.pointAudit.extra, 1)
  })
})

for (const knownId of [true, false]) {
  await test('FG-02 手工交件拒绝计划零匹配：' + (knownId ? '自定义要点复用内置方向 ID' : '只交计划外方向'), async () => {
    await fixture({}, async (host) => {
      await host.advance('S4')
      const expected = (await host.call('flowgate_status')).testPlan[0]
      const direction = {
        id: knownId ? expected.id : 'custom-extra', name: knownId ? expected.name : '自定义方向',
        points: [{ point: '完全独立的测试要点', result: 'pass' }],
      }
      await assert.rejects(host.call('flowgate_test', { directions: [direction] }), /没有任何提交的测试要点匹配/)
      assert.ok(!(await host.state()).test)
    })
  })
}

await test('S4 执行状态等待 result 与 dispose，不把任务 ID 或报告接收当验收通过', async () => {
  const disposeGate = defer()
  await fixture({ manualResult: true, disposeGate }, async (host) => {
    await host.advance('S4')
    const running = observe(host.call('flowgate_test_run'))
    // 计划里除了内置方向，还有从 scope 验收标准派生的那一条：子代理串行执行，
    // 每份 receipt 都要先放行 result 与 dispose，才会轮到下一个方向。
    const planned = (await host.state()).directions.length
    await eventually(() => host.activations.length === 1, '测试 receipt 已发布')
    const activation = host.activations[0]
    assert.equal((await host.state()).stageSummary.execution.status, 'running')
    assert.equal((await host.state()).test, null)
    assert.equal(running.settled, false)
    activation.result.resolve(reportFor(activation.spec, activation.points))
    await eventually(() => activation.disposeCalls === 1, '测试 result 完成并进入清理')
    assert.equal(activation.stopped, false)
    assert.equal((await host.state()).stageSummary.execution.status, 'running')
    assert.equal((await host.state()).test, null)
    disposeGate.resolve()
    for (let index = 1; index < planned; index += 1) {
      await eventually(() => host.activations.length === index + 1, '后续方向 receipt 发布')
      host.activations[index].result.resolve(reportFor(host.activations[index].spec, host.activations[index].points))
    }
    const { before } = await host.complete('test', running.promise)
    assert.equal(before.stageSummary.execution.status, 'completed')
    assert.ok(host.activations.every((child) => child.stopped))
    assert.equal(before.acceptance.counts.pass, 0, '方向通过总数不能替代 AC 执行证据')
    assert.equal(before.acceptance.counts.uncovered, 1)
    assert.equal((await host.state()).acceptanceDecision.status, 'skipped')
  })
})



for (const kind of ['review', 'test']) for (const stale of [false, true]) {
  await test(kind + ' 子报告传输 AC 证据与原始版本，不替陈旧证据补盖当前版本：' + stale, async () => {
    let submitted
    await fixture({
      onStart: async (activation, host) => {
        const state = await host.state()
        const prompt = activation.spec.prompt[0].text
        assert.ok(prompt.includes(state.snapshot.id), '子代理提示必须携带实际内容版本')
        assert.match(prompt, /getBoundingClientRect\(\)/)
        assert.match(prompt, /element\/reference\/left\/right\/referenceLeft\/referenceRight/)
        assert.match(prompt, /hostRevision,clientRevision,pageId,viewport/)
        assert.match(prompt, /inspectLayout.*evidenceId/)
        assert.match(prompt, /401.*未认证/)
        assert.match(prompt, /真实 DOM 时记录 uncovered/)
        assert.match(prompt, /CSS 字符串.*不是实际执行证据/)
        assert.match(prompt, /不得伪造命令、测量或截图/)
        if (host.activations.length === 1) {
          submitted = {
            ac: 'AC-1', status: 'uncovered', method: 'visual',
            summary: '模拟宿主没有已认证的真实 DOM；未执行视觉测量。',
            version: stale ? '0'.repeat(64) : state.snapshot.id,
          }
          activation.acceptance = [submitted]
        }
      },
      response: (activation) => ({
        stopReason: 'completed',
        structured: { ...JSON.parse(reportForActivation(activation).output[0].text), acceptance: activation.acceptance ?? [] },
        output: [],
      }),
    }, async (host) => {
      await host.advance(kind === 'review' ? 'S3' : 'S4', { criteria: [{
        id: 'AC-1', when: '显示实际宿主界面', then: '目标与任务参照元素左右边缘对齐',
        verification: { method: 'visual', procedure: '核对页面版本后测量真实元素左右边缘' },
      }] })
      const { before } = await host.complete(kind, host.call('flowgate_' + kind + '_run'))
      assert.equal(before[kind].snapshot.id, before.snapshot.id)
      assert.equal(before[kind].snapshot.complete, true)
      assert.equal(before[kind].acceptance.length, 1)
      for (const [key, value] of Object.entries(submitted)) assert.deepEqual(before[kind].acceptance[0][key], value)
      assert.equal(before[kind].acceptance[0].version, stale ? '0'.repeat(64) : before.snapshot.id)
      assert.equal(before.acceptance.items[0].status, 'uncovered')
      assert.equal(before.acceptance.counts.pass, 0)
      if (stale) assert.match(before.acceptance.items[0].reason, /版本/)
      else assert.match(before.acceptance.items[0].summary, /未执行视觉测量/)
    })
  })
}

await test('S4 只加测试方向不算代码变化，已通过的评审仍然有效', async () => {
  await fixture({}, async (host) => {
    await host.advance('S4')
    const reviewed = (await host.state()).review.snapshot.id
    await host.action('addDirection', { name: '评审后新增规则', points: ['真实执行仍待覆盖'] })
    const pending = host.call('flowgate_test_run')
    await eventually(async () => Boolean((await host.state()).test) && (await host.state()).waitingKind === 'gate', '新规则测试报告')
    const state = await host.state()
    // 加方向会让整份快照 id 变（规则进了 digest），但代码一行没动，
    // 所以不该判成「评审后代码已变化」把用户赶回 S2 重做评审。
    assert.notEqual(state.snapshot.id, reviewed)
    assert.equal(state.test.snapshot.id, state.snapshot.id)
    await host.complete('test', pending, { decision: 'pass', acceptUncovered: true, acceptanceNote: '规则变化不等于代码变化；缺口显式接受' })
    const after = await host.state()
    assert.equal(after.finished, true)
    assert.equal(after.acceptanceDecision.status, 'accepted-with-gaps')
  })
})

await test('S4 无 AC 证据及非通过要点必须显式接受缺口，接受后仍保留未覆盖', async () => {
  await fixture({}, async (host) => {
    await host.advance('S4')
    const pending = host.call('flowgate_test_run')
    await eventually(async () => Boolean((await host.state()).test) && (await host.state()).waitingKind === 'gate', '缺口测试报告')
    const before = await host.state()
    const rejected = await host.requestAction('gate', { decision: 'pass', testId: before.closureDecision.testId })
    assert.equal(rejected.status, 409)
    assert.match(rejected.body.error, /acceptUncovered: true/)
    assert.equal((await host.state()).finished, false)
    await host.complete('test', pending, { decision: 'pass', acceptUncovered: true, acceptanceNote: '测试夹具明确接受未覆盖；不声称实际通过' })
    const accepted = await host.state()
    assert.equal(accepted.finished, true)
    assert.equal(accepted.acceptanceDecision.status, 'accepted-with-gaps')
    assert.equal(accepted.acceptanceDecision.version, before.snapshot.id)
    assert.equal(accepted.acceptanceDecision.counts.pass, 0)
    assert.deepEqual(accepted.acceptance.counts, before.acceptance.counts)
    assert.equal(accepted.acceptanceDecision.unpassedPoints, 1)
  })
})
