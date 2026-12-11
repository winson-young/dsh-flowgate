import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { readEvents } from '../lib/store.js'
import { normalizeSubmittedDirections } from '../lib/findings.js'
import { archiveDirectionPoints, bindSubmittedTestPoints } from '../lib/subagents.js'
import {
  SUBMIT_TOOLS, WAIT_MS, defer, eventually, fixture, makeHost, observe,
  reportFor, reportForActivation, turn, uncoveredReasonsOf, within,
} from './helpers/subagent-host.mjs'

await test('新版 review：预留真实 childId，执行前已有最终只读守卫，按角度聚合并清理', async () => {
  await fixture({ onStart: async (activation, host) => {
    const { spec } = activation
    assert.equal(spec.provider, 'spawn')
    assert.match(spec.childId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    assert.equal(spec.parent, host.parent)
    assert.equal(spec.cwd, host.cwd)
    assert.equal(spec.delivery, 'caller')
    assert.ok(spec.signal instanceof AbortSignal)
    assert.ok(Array.isArray(spec.prompt) && spec.prompt[0].type === 'text')
    assert.ok(host.guards.length > 0, '必须注册 tools.guard 最终守卫')
    assert.equal((await host.check('write', { file_path: 'src/auth/session.ts' }, spec.childId, true)).kind, 'deny', 'startActivation 返回前也已保护真实 childId')
    assert.equal((await host.check('read', { file_path: 'src/auth/session.ts' }, spec.childId, true)).kind, 'allow')
  } }, async (host) => {
    await host.advance()
    assert.equal((await host.state()).canSpawn, true)
    const { before, value } = await host.complete('review', host.call('flowgate_review_run'))
    assert.equal(host.activations.length, 2)
    assert.equal(new Set(host.activations.map((activation) => activation.childId)).size, 2)
    assert.equal(before.review.angles.length, 2)
    assert.equal(before.review.blocking, 0)
    assert.equal(before.review.by, 'subagents')
    assert.equal(before.review.angles[0].findings[0].summary, 'fixture finding')
    assert.equal(value.next, 'S4')
    assert.deepEqual(host.oldCalls, [])
    assert.ok(host.providerLookups.every((name) => name === 'spawn'))
    for (const activation of host.activations) {
      assert.equal(activation.disposeCalls, 1)
      assert.equal(activation.stopped, true)
      assert.equal((await host.check('write', { path: 'x' }, activation.childId, true)).kind, 'allow', '确认停止后才允许移除子会话归属')
    }
    const correctnessPrompt = host.activations.find((activation) => activation.spec.label.includes('正确性')).spec.prompt[0].text
    assert.match(correctnessPrompt, /用户定义的开发规则/)
    // 增量枚举：只报 hunk 触及的函数，且单轮有硬上限——整仓重采样正是 G42 的病根。
    assert.match(correctnessPrompt, /增量枚举/)
    assert.match(correctnessPrompt, /单轮最多输出 8 条/)
    for (const token of ['带引号引用', '普通引用', '未引用', 'Unicode', 'UNC', '盘根', '上限 + 1']) {
      assert.ok(correctnessPrompt.includes(token), '提示词缺少边界分支：' + token)
    }
  })
})

await test('AC-8 子代理 shell 与主 Agent 同一套目录规则', async () => {
  await fixture({ manualResult: true }, async (host) => {
    const webTests = join(host.cwd, 'packages', 'web', 'test')
    mkdirSync(webTests, { recursive: true })
    writeFileSync(join(webTests, 'host.test.mjs'), '')
    await host.advance('S4', { commands: ['npm test', 'node --test test/host.test.mjs [packages/web]'] })
    const running = observe(host.call('flowgate_test_run'))
    // 方向计划里还有从 scope 验收标准派生的那一条（AC-1）：子代理是一个接一个跑的，
    // 所以每份报告都要按顺序收，不能只等「至少一个」。
    const planned = (await host.state()).directions.length
    await eventually(() => host.activations.length >= 1, '测试子代理启动')
    const activation = host.activations[0]
    const id = activation.childId
    // 子会话的 cwd 就是流程根：带 [packages/web] 的条目在这里不该命中。
    const wrongDir = await host.check('ops_bash', { command: 'node --test test/host.test.mjs' }, id, true)
    assert.equal(wrongDir.kind, 'deny', '子代理在流程根不能命中只批准在子目录执行的条目')
    // 不带目录后缀的条目照旧在流程根放行：收紧的是目录，不是命令本身。
    assert.equal((await host.check('ops_bash', { command: 'npm test' }, id, true)).kind, 'allow')
    // 换行在子代理通道同样先被拒：多行命令会让审查只看前半句。
    const multiline = await host.check('ops_bash', { command: 'npm test\nrm -rf src' }, id, true)
    assert.equal(multiline.kind, 'deny')
    assert.match(multiline.reason, /换行/)
    const trailingNewline = await host.check('ops_bash', { command: 'npm test\r\n' }, id, true)
    assert.equal(trailingNewline.kind, 'deny')
    assert.match(trailingNewline.reason, /换行/)
    // 主 Agent 用的是同一个判定：同一条命令在流程根同样被拒，清单内的照旧放行。
    assert.equal((await host.check('ops_bash', { command: 'node --test test/host.test.mjs' })).kind, 'deny')
    assert.equal((await host.check('ops_bash', { command: 'npm test' })).kind, 'allow')
    // workdir 是同一个旁路的第二个入口：子会话 header.cwd 在流程根，但 `ops_bash({ command, workdir })`
    // 能让它在子目录里跑另一个同名程序。判定必须跟着 workdir 走，否则「绑目录」只在 header.cwd 上成立。
    const listedInSubdir = await host.check('ops_bash', { command: 'node --test test/host.test.mjs', workdir: 'packages/web' }, id, true)
    assert.equal(listedInSubdir.kind, 'allow', '带 workdir 指向被批准的子目录时应该放行')
    const wrongWorkdir = await host.check('ops_bash', { command: 'npm test', workdir: 'packages/web' }, id, true)
    assert.equal(wrongWorkdir.kind, 'deny', '流程根批准的命令带 workdir 换到子目录必须被拒')
    const events = () => readEvents(host.cwd).events
    const auditStart = events().length
    assert.equal((await host.check('ops_bash', { command: 'npm test', workdir: 'packages/web' }, id)).kind, 'deny')
    assert.equal((await host.check('ops_bash', { command: 'node --test test/host.test.mjs', workdir: 'packages/web' }, id)).kind, 'allow')
    assert.deepEqual(events().slice(auditStart).map(({ type, detail }) => [type, detail.dir, detail.cwd]), [
      ['shell.denied', 'packages/web', join(host.cwd, 'packages', 'web')],
      ['shell.allowed', 'packages/web', join(host.cwd, 'packages', 'web')],
    ])
    // 主 Agent 侧同一个旁路同样堵上。
    assert.equal((await host.check('ops_bash', { command: 'npm test', workdir: 'packages/web' })).kind, 'deny')
    assert.equal((await host.check('ops_bash', { command: 'node --test test/host.test.mjs', workdir: 'packages/web' })).kind, 'allow')
    for (let index = 0; index < planned; index += 1) {
      await eventually(() => host.activations.length >= index + 1, '测试子代理启动')
      host.activations[index].result.resolve(reportFor(host.activations[index].spec, host.activations[index].points))
    }
    await host.complete('test', running.promise)
  })
})

await test('等签收被中断时 review_run 带回 submitted 回执，说明报告已落盘', async () => {
  // *_run 把「跑子代理、落盘、等签收」放在同一次调用里：落盘之后只剩等待，
  // 所以中断一定发生在「报告已经存好」之后。返回值必须自己把这件事说清，
  // 否则 Agent 会以为没交成功，重跑一遍并覆盖掉这份报告。
  await fixture({}, async (host) => {
    await host.advance()
    const controller = new AbortController()
    const pending = host.call('flowgate_review_run', {}, { signal: controller.signal })
    await eventually(async () => Boolean((await host.state()).review) && (await host.state()).waitingKind === 'gate', '评审报告已落盘并挂起')
    const report = (await host.state()).review
    controller.abort()
    const value = await within(pending, '中断返回')
    assert.equal(value.decision, 'halt')
    assert.equal(value.submitted?.kind, 'review')
    assert.equal(value.submitted.id, report.id)
    assert.equal(value.waitReason, 'aborted')
  })
})

await test('初始 SDK 未加载 ops_read_files：默认 read 与按需加载均通过只读守卫', async () => {
  await fixture({ onStart: async (activation, host) => {
    if (!activation.spec.label.startsWith('评审')) return
    const sdk = host.childSdk(activation.childId)
    assert.equal(sdk.ops_read_files, undefined)
    assert.match(activation.spec.prompt[0].text, /默认可用的 read/)
    assert.doesNotMatch(activation.spec.prompt[0].text, /直接调用 tools\.ops_read_files/)
    // 提示要给出自救路径：ops_* 默认未加载，先 ops_load_sdk 下一轮才可用。
    assert.match(activation.spec.prompt[0].text, /先调 ops_load_sdk/)
    assert.match(activation.spec.prompt[0].text, /下一轮才能用/)
    assert.equal((await host.check('ops_load_sdk', { tools: ['write_file'] }, activation.childId, true)).kind, 'deny')
    await sdk.ops_load_sdk({ tools: ['read_files'] })
    assert.equal((await sdk.ops_read_files({ files: [{ path: 'src/auth/session.ts' }] })).content, 'fixture source\n')
    assert.equal((await sdk.read({ file_path: 'src/auth/session.ts' })).content, 'fixture source\n')
  } }, async (host) => {
    await host.advance()
    const { before, value } = await host.complete('review', host.call('flowgate_review_run'))
    assert.equal(value.next, 'S4')
    assert.ok(before.review.angles.every((angle) => angle.coverage !== 'uncovered'))
  })
})

for (const [name, content] of [['空文件', ''], ['纯空白文件', '  \n\t\n']]) {
  await test(name + '成功读取后不误标未覆盖', async () => {
    await fixture({ response: (activation) => {
      const report = reportForActivation(activation)
      if (!activation.spec.label.startsWith('评审')) return report
      const body = JSON.parse(report.output[0].text)
      return { stopReason: 'completed', structured: { ...body, verdict: 'pass', findings: [] }, output: [] }
    } }, async (host) => {
      await host.advance()
      writeFileSync(join(host.cwd, 'src/auth/session.ts'), content)
      const { before, value } = await host.complete('review', host.call('flowgate_review_run'))
      assert.equal(value.next, 'S4')
      assert.ok(before.review.angles.every((angle) => angle.coverage !== 'uncovered'))
    })
  })
}

await test('并行读取也算读过：Promise.all 读到目标文件后不判未覆盖', async () => {
  await fixture({
    skipRead: true,
    onStart: async (activation, host) => {
      if (!activation.spec.label.startsWith('评审')) return
      const code = 'return await Promise.all([tools.read({"file_path":"src/auth/session.ts"}), tools.read({"file_path":"src/auth/other.ts"})])'
      const verdict = await host.check('run_code', { code }, activation.childId, true)
      assert.equal(verdict.kind, 'allow', '并行只读应放行')
      activation.checkedFiles = ['src/auth/session.ts']
      activation.readEvidence = [{ file: 'src/auth/session.ts', firstLine: 'fixture source', lastLine: 'fixture source' }]
    },
  }, async (host) => {
    await host.advance()
    const { before, value } = await host.complete('review', host.call('flowgate_review_run'))
    assert.equal(value.next, 'S4')
    assert.ok(before.review.angles.every((angle) => angle.coverage !== 'uncovered'), JSON.stringify(before.review.angles))
  })
})

await test('并行读取没碰到目标文件时仍判未覆盖', async () => {
  await fixture({
    skipRead: true,
    onStart: async (activation, host) => {
      if (!activation.spec.label.startsWith('评审')) return
      const code = 'return await Promise.all([tools.read({"file_path":"src/auth/other.ts"}), tools.read({"file_path":"src/auth/third.ts"})])'
      await host.check('run_code', { code }, activation.childId, true)
      activation.checkedFiles = ['src/auth/session.ts']
      activation.readEvidence = [{ file: 'src/auth/session.ts', firstLine: 'fixture source', lastLine: 'fixture source' }]
    },
  }, async (host) => {
    await host.advance()
    const pending = host.call('flowgate_review_run')
    await eventually(async () => Boolean((await host.state()).review), '待处理评审报告')
    const report = (await host.state()).review
    assert.ok(report.angles.every((angle) => angle.coverage === 'uncovered' && angle.verdict !== 'pass'), JSON.stringify(report.angles))
    const rejected = await host.requestAction('gate', { decision: 'pass' })
    assert.equal(rejected.status, 409)
    assert.match(rejected.body.error, /声明了未覆盖/)
    await host.complete('review', pending, { decision: 'skip' })
  })
})

for (const [name, options] of [
  ['读取失败', { readFails: true }],
  ['读取失败且报告谎称已读', { readFails: true, response: () => ({
    stopReason: 'completed', output: [{ type: 'text', text: JSON.stringify({
      verdict: 'pass', checkedFiles: ['src/auth/session.ts'],
      readEvidence: [{ file: 'src/auth/session.ts', firstLine: '猜测的内容', lastLine: '猜测的内容' }], findings: [],
    }) }],
  }) }],
  ['读取成功但报告遗漏内容证据', { response: (activation) => ({
    stopReason: 'completed', output: [{ type: 'text', text: JSON.stringify({
      verdict: 'pass', checkedFiles: activation.checkedFiles, findings: [],
    }) }],
  }) }],
  ['未读取目标文件', { skipRead: true }],
  ['子代理主动报告未覆盖', { response: (activation) => ({
    stopReason: 'completed', output: [{ type: 'text', text: JSON.stringify({ verdict: 'pass', coverage: 'uncovered', checkedFiles: activation.checkedFiles, findings: [] }) }],
  }) }],
  ['报告伪称已读取但无调用', { skipRead: true, response: () => ({
    stopReason: 'completed', output: [{ type: 'text', text: JSON.stringify({
      verdict: 'pass', checkedFiles: ['src/auth/session.ts'],
      readEvidence: [{ file: 'src/auth/session.ts', firstLine: 'fixture source', lastLine: 'fixture source' }], findings: [],
    }) }],
  }) }],
]) {
  await test(name + '：聚合标未覆盖并拒绝评审通过', async () => {
    await fixture(options, async (host) => {
      await host.advance()
      const pending = host.call('flowgate_review_run')
      // 报告自己没站住时 _run 当场返回 needs-revision、门禁不开（N10）；这里只等报告落盘。
      await eventually(async () => Boolean((await host.state()).review), '待处理评审报告')
      const report = (await host.state()).review
      assert.ok(report.angles.every((angle) => angle.coverage === 'uncovered' && angle.verdict !== 'pass'))
      const rejected = await host.requestAction('gate', { decision: 'pass' })
      assert.equal(rejected.status, 409)
      assert.match(rejected.body.error, /声明了未覆盖/)
      assert.equal((await host.state()).stage, 'S3')
      await host.complete('review', pending, { decision: 'skip' })
    })
  })
}

await test('异步 result：第一子代理未完成时不提前聚合或启动下一角度', async () => {
  await fixture({ manualResult: true }, async (host) => {
    await host.advance()
    const pending = observe(host.call('flowgate_review_run'))
    await eventually(() => host.activations.length === 1, '首个 activation')
    assert.equal((await host.state()).review, null)
    assert.equal((await host.state()).stageSummary.execution.status, 'running', 'receipt 任务 ID 不能证明 result 已完成')
    assert.equal(pending.settled, false)
    host.activations[0].result.resolve(reportForActivation(host.activations[0]))
    await eventually(() => host.activations.length === 2, '第二个 activation')
    assert.equal(host.activations[0].disposeCalls, 1)
    assert.equal((await host.state()).review, null)
    host.activations[1].result.resolve(reportForActivation(host.activations[1]))
    const { before } = await host.complete('review', pending.promise)
    assert.equal(before.review.angles.length, 2)
    assert.equal(before.stageSummary.execution.status, 'completed')
  })
})

await test('手工与子代理同一批坏发现给出相同缺项清单并保留合格同伴', async () => {
  const valid = { file: 'src/auth/session.ts', kind: 'design', severity: 'MINOR', evidence: 'fixture',
    summary: 'fixture finding', basis: { quote: 'fixture source', conflict: '缺少失败路径注释' } }
  const findings = [
    { ...valid, kind: undefined },
    { ...valid, severity: 'UNKNOWN', counter: { attempt: '已尝试反驳', survived: true } },
    { ...valid, basis: { quote: 'fixture source' } },
    { ...valid, evidence: undefined },
    valid,
  ]
  let manual
  await fixture({}, async (host) => {
    await host.advance()
    const report = { angles: [{ id: 'correctness', name: '正确性', verdict: 'advisory', findings }] }
    const { before } = await host.complete('review', host.call('flowgate_review', JSON.parse(JSON.stringify(report))), { decision: 'skip' })
    manual = before.review.angles[0]
  })
  await fixture({ response: (activation) => {
    const report = JSON.parse(reportForActivation(activation).output[0].text)
    return { stopReason: 'completed', structured: { ...report, findings: JSON.parse(JSON.stringify(findings)) }, output: [] }
  } }, async (host) => {
    await host.advance()
    const { before } = await host.complete('review', host.call('flowgate_review_run'), { decision: 'skip' })
    const child = before.review.angles[0]
    assert.deepEqual(child.rejectedFindings, manual.rejectedFindings)
    assert.deepEqual([...child.rejectedFindings].sort((a, b) => a.index - b.index).map((item) => item.missing),
      [['kind'], ['severity'], ['basis.conflict'], ['evidence']])
    assert.equal(child.findings.length, 1)
    assert.equal(manual.findings.length, 1)
  })
})

for (const sample of [
  { name: '缺失 verdict，文本报告', count: 201, format: 'text' },
  { name: '非法 verdict，文本报告', count: 205, format: 'text', verdict: 'UNKNOWN' },
  { name: '缺失 verdict，structured 报告', count: 205, format: 'structured' },
  { name: '非法 verdict，structured 报告', count: 201, format: 'structured', verdict: 'UNKNOWN' },
]) {
  await test('AC-3 原始发现超限优先于 verdict 校验：' + sample.name, async () => {
    const expectedError = '这些评审角度的发现超过单角度上限 200 条：正确性 ' + sample.count + ' 条；请缩减到上限以内后重新提交整份报告。'
    const findings = Array.from({ length: sample.count }, () => ({ severity: 'UNKNOWN' }))
    const verdictFields = Object.hasOwn(sample, 'verdict') ? { verdict: sample.verdict } : {}
    await fixture({ response: (activation) => {
      const report = JSON.parse(reportForActivation(activation).output[0].text)
      if (activation.spec.label === '评审：正确性') {
        delete report.verdict
        Object.assign(report, verdictFields, { findings })
      }
      return sample.format === 'structured'
        ? { stopReason: 'completed', structured: report, output: [] }
        : { stopReason: 'completed', output: [{ type: 'text', text: JSON.stringify(report) }] }
    } }, async (host) => {
      await host.advance()
      let manualError
      await assert.rejects(within(host.call('flowgate_review', {
        angles: [{ id: 'correctness', name: '正确性', ...verdictFields, findings }],
      }), '手工原始发现超限被拒'), (error) => {
        assert.equal(error.message, expectedError)
        manualError = error.message
        return true
      })
      const { before } = await host.complete('review', host.call('flowgate_review_run'), { decision: 'skip' })
      const boundary = before.review.angles.find((angle) => angle.id === 'correctness')
      const sibling = before.review.angles.find((angle) => angle.id === 'tests')
      assert.equal(boundary.executionError, expectedError)
      assert.equal(boundary.executionError, manualError)
      assert.equal(boundary.coverage, 'uncovered')
      assert.deepEqual(boundary.findings, [])
      assert.notEqual(sibling.coverage, 'uncovered')
      assert.equal(sibling.executionError, undefined)
      assert.deepEqual(sibling.findings.map((finding) => finding.summary), ['fixture finding'])
      assert.equal(before.review.counts.total, 1)
      assert.equal(before.review.blocking, 0)
    })
  })
}

await test('AC-3 子代理仅隔离超过发现上限的角度，恰好 200 条仍逐条校验证据', async () => {
  const design = {
    file: 'src/auth/session.ts', kind: 'design', ac: 'AC-3', evidence: 'fixture',
    basis: { quote: 'fixture source', conflict: '缺少失败路径注释' },
  }
  const severe = { ...design, severity: 'MAJOR', summary: '测试质量角度的严重发现',
    counter: { attempt: '对照文件确认已有注释是否覆盖失败路径', survived: true } }
  const overflowing = Array.from({ length: 201 }, (_, index) => ({
    ...severe, severity: 'CRITICAL', summary: '正确性角度的超限发现 ' + (index + 1),
  }))
  const atLimit = [severe, ...Array.from({ length: 199 }, (_, index) => ({
    ...design, severity: 'MINOR', summary: '测试质量角度的轻微发现 ' + (index + 2),
    evidence: index === 198 ? 'notInSource' : design.evidence,
  }))]
  const expectedError = '这些评审角度的发现超过单角度上限 200 条：正确性 201 条；请缩减到上限以内后重新提交整份报告。'

  await fixture({ response: (activation) => {
    const report = JSON.parse(reportForActivation(activation).output[0].text)
    const findings = activation.spec.label === '评审：正确性' ? overflowing : atLimit
    return { stopReason: 'completed', structured: { ...report, verdict: 'blocking', findings }, output: [] }
  } }, async (host) => {
    await host.advance('S3', { criteria: [{ id: 'AC-3', when: '提交角度结果', then: '检查发现条数', verification: { method: 'manual', procedure: '提交角度结果并核对发现总数' } }] })
    const manual = host.call('flowgate_review', {
      angles: [{ id: 'correctness', name: '正确性', verdict: 'blocking', findings: overflowing }],
    })
    let manualError
    await assert.rejects(within(manual, '手工报告超限被拒'), (error) => {
      assert.equal(error.message, expectedError)
      manualError = error.message
      return true
    })

    const { before, value } = await host.complete('review', host.call('flowgate_review_run'), { decision: 'back', to: 'S2', trigger: 'review' })
    const { angles, blocking, counts } = before.review
    assert.equal(angles.length, 2)
    const overflowAngle = angles.find((angle) => angle.id === 'correctness')
    const validAngle = angles.find((angle) => angle.id === 'tests')
    assert.equal(overflowAngle.coverage, 'uncovered')
    assert.equal(overflowAngle.executionError, manualError)
    assert.deepEqual(overflowAngle.findings, [])

    assert.notEqual(validAngle.coverage, 'uncovered')
    assert.equal(validAngle.executionError, undefined)
    assert.equal(validAngle.verdict, 'blocking')
    assert.deepEqual(validAngle.findings.map((finding) => finding.summary), atLimit.map((finding) => finding.summary))
    assert.equal(validAngle.findings[0].blocking, true)
    assert.notEqual(validAngle.findings[0].unverified, true)
    assert.equal(validAngle.findings[199].unverified, true)
    assert.match(validAngle.findings[199].unverifiedReason, /notInSource/)
    assert.equal(counts.total, 200)
    assert.equal(counts.critical, 0)
    assert.equal(counts.major, 1)
    assert.equal(counts.minor, 199)
    assert.equal(counts.unverified, 1)
    assert.equal(counts.blocking, 1)
    assert.equal(blocking, 1)
    assert.equal(value.blocking, 1)
    // 正确性那个角度一条都没读成：产物自己没站住，_run 当场返回 needs-revision（N10）。
    // 退回 S2 是用户动作，照常生效——它不依赖门禁开没开。
    assert.equal(value.decision, 'needs-revision')
    assert.equal(value.next, 'S3')
    assert.equal((await host.state()).stage, 'S2')
  })
})

for (const sample of [
  { name: '一致', change: (report) => report, verdict: 'advisory' },
  { name: '声称通过但有发现', change: (report) => ({ ...report, verdict: 'pass' }), verdict: 'advisory', declared: 'pass' },
  { name: '零发现却声称阻塞', change: (report) => ({ ...report, verdict: 'blocking', findings: [] }), verdict: 'pass', declared: 'blocking' },
  { name: '严重发现未核实', change: (report) => ({ ...report, verdict: 'blocking', findings: [{
    file: 'src/auth/session.ts', kind: 'design', severity: 'MAJOR', evidence: 'notInSource', summary: '定位符号不存在',
    basis: { quote: 'fixture source', conflict: '缺少失败路径的注释' },
    counter: { attempt: '我尝试证明存在对应标识符', survived: true },
  }] }), verdict: 'advisory', declared: 'blocking', unverified: true },
  { name: '缺字段不丢掉同角度合格发现', change: (report) => ({ ...report, findings: [
    { ...report.findings[0], kind: undefined }, report.findings[0],
  ] }), verdict: 'advisory', rejected: true },
  { name: '未知严重度只丢弃对应一条', change: (report) => ({ ...report, findings: [
    { ...report.findings[0], severity: 'UNKNOWN', counter: { attempt: '检查过严重度', survived: true } }, report.findings[0],
  ] }), verdict: 'advisory', rejected: true, missing: ['severity'] },
]) {
  await test('子代理证据与结论：' + sample.name, async () => {
    await fixture({ response: (activation) => ({ stopReason: 'completed',
      structured: sample.change(JSON.parse(reportForActivation(activation).output[0].text)), output: [],
    }) }, async (host) => {
      await host.advance()
      const { before } = await host.complete('review', host.call('flowgate_review_run'), { decision: 'skip' })
      const angle = before.review.angles[0]
      assert.equal(angle.verdict, sample.verdict)
      if (sample.declared) assert.deepEqual(angle.verdictConflict, { declared: sample.declared, derived: sample.verdict })
      else assert.equal(Object.hasOwn(angle, 'verdictConflict'), false)
      if (sample.unverified) {
        assert.equal(angle.findings[0].unverified, true)
        assert.equal(before.review.counts.unverifiedSevere, before.review.angles.length)
        assert.equal(before.review.blocking, 0)
      }
      if (sample.rejected) {
        assert.equal(angle.findings.length, 1)
        assert.deepEqual(angle.rejectedFindings[0].missing, sample.missing ?? ['kind'])
        assert.equal(angle.coverage, undefined)
        assert.equal(angle.executionError, undefined)
      }
    })
  })
}

for (const [name, report] of [
  ['缺字段', {}],
  ['findings 非数组', { verdict: 'pass', findings: {} }],
  ['未知 verdict', { verdict: 'unknown', findings: [] }],
]) {
  await test('合法 JSON 的坏评审结构也降级：' + name, async () => {
    await fixture({ response: () => ({ stopReason: 'completed', output: [{ type: 'text', text: JSON.stringify(report) }] }) }, async (host) => {
      await host.advance()
      const { before } = await host.complete('review', host.call('flowgate_review_run'), { decision: 'skip' })
      assert.ok(before.review.angles.every((angle) => angle.verdict === 'advisory'))
      assert.ok(before.review.angles.every((angle) => angle.findings[0].severity === 'MINOR'))
      assert.match(JSON.stringify(before.review), /有效的 JSON 评审报告/)
    })
  })
}

for (const [name, pointsFor, partial] of [
  ['遗漏', () => [], false],
  ['重复', (points) => [
    ...points.map((point) => ({ point, result: 'pass' })),
    { point: points[0], result: 'pass' },
  ], true],
  ['非法状态', (points) => points.map((point, index) => ({ point, result: index === 0 ? 'ok' : 'pass' })), true],
  ['额外通过项', () => [{ point: '不属于方向的要点', result: 'pass' }], false],
]) {
  await test('测试报告保留原始方向要点，不让坏结果替代验证：' + name, async () => {
    await fixture({ response: (activation) => ({
      stopReason: 'completed', structured: { points: pointsFor(activation.points) }, output: [],
    }) }, async (host) => {
      await host.advance('S4')
      const { before } = await host.complete('test', host.call('flowgate_test_run'))
      const expected = before.directions[0].points
      const actual = before.test.directions[0].points
      assert.deepEqual(actual.map((point) => point.point), expected)
      assert.deepEqual(actual.map((point) => point.result), expected.map((_point, index) => partial && index > 0 ? 'pass' : 'uncovered'))
      const planned = expected.length
      const submitted = pointsFor(expected).length
      const accepted = partial ? planned - 1 : 0
      assert.deepEqual(before.test.directions[0].pointAudit, {
        planned, submitted, accepted, dropped: submitted - accepted, missing: planned - accepted, extra: 0,
      })
      // 「填错字段」和「没测」要分开说：这条走的是前者（result 写了 'ok'）。
      assert.match(actual[0].detail, /result 不可用|唯一有效结果/)
    })
  })
}

await test('FD-07 归位路径与手工路径对同一字段用同一份上限：超长说明被裁到安全长度', async () => {
  const direction = { id: 'd1', name: '方向', pointPlan: [{ id: 'T1', point: '验证登录' }] }
  const big = 'x'.repeat(50000)
  const [passRow] = archiveDirectionPoints(direction, [
    { id: 'T1', point: '验证登录', result: 'pass', detail: big, excludeReason: 'y'.repeat(2000) },
  ], {})
  const [excludedRow] = archiveDirectionPoints(direction, [
    { id: 'T1', point: '验证登录', result: 'excluded', excludeReason: 'z'.repeat(2000) },
  ], {})
  // detail 2000 / excludeReason 400 与 normalizeSubmittedDirections 的白名单构造一致（G71：落盘不裸展开）。
  // clampText 语义：正文裁到 2000，截断标记「…（超长已截断）」8 字——两条路径同限（2008）。
  assert.ok(passRow.detail.length <= 2008 && passRow.detail.length > 0, 'detail 落盘长度受 clampText(2000) 控制，实际 ' + passRow.detail.length)
  assert.equal(passRow.excludeReason, undefined, '非环境受限要点不落 excludeReason')
  assert.ok(excludedRow.excludeReason.length <= 408, 'excludeReason 落盘长度受 clampText(400) 控制，实际 ' + excludedRow.excludeReason.length)
  assert.equal(excludedRow.result, 'excluded')
})

const manualTestPlan = [
  { id: 'login', name: '登录', pointPlan: [
    { id: 'p-login', point: '验证登录' },
    { id: 'p-logout', point: '验证退出' },
    { id: 'p-session', point: '验证会话' },
  ] },
  { id: 'acceptance', name: '验收标准', source: 'scope', pointPlan: [{ id: 'AC-1', point: '验收登录' }] },
]

await test('FG-02 手工交件以计划为分母，接受稳定编号与唯一文本，另列自定义方向', () => {
  const submitted = normalizeSubmittedDirections([
    { id: 'extra', name: '旁路核验', source: 'scope', points: [{ point: '检查辅助说明', result: 'pass' }] },
    { id: 'login', name: '提交方向名称', points: [
      { id: 'p-logout', result: 'excluded', excludeReason: '当前环境缺权限' },
      { point: '  验证登录！', result: 'pass', detail: '核对通过' },
    ] },
  ])
  const { directions, pointAudit, problems } = bindSubmittedTestPoints(manualTestPlan, submitted)
  assert.deepEqual(problems, [])
  assert.deepEqual(pointAudit, { planned: 4, submitted: 3, accepted: 3, dropped: 0, missing: 2, extra: 1 })
  assert.deepEqual(directions.map(({ id, name, source }) => [id, name, source]), [
    ['login', '登录', undefined], ['acceptance', '验收标准', 'scope'], ['extra', '旁路核验', 'extra'],
  ])
  assert.deepEqual(directions[0].points.map(({ id, point, result }) => [id, point, result]), [
    ['p-login', '验证登录', 'pass'], ['p-logout', '验证退出', 'excluded'], ['p-session', '验证会话', 'uncovered'],
  ])
  assert.equal(directions[0].points[0].detail, '核对通过')
  assert.equal(directions[0].points[1].excludeReason, '当前环境缺权限')
  assert.equal(directions[1].points[0].result, 'uncovered')
  assert.deepEqual(directions[2].points, submitted[0].points)
})

await test('FG-02 手工绑定拒绝未知编号、跨方向编号、文本冲突与重复提交', () => {
  const { directions, pointAudit, problems } = bindSubmittedTestPoints(manualTestPlan, normalizeSubmittedDirections([
    { id: 'login', points: [
      { id: 'p-login', result: 'uncovered' },
      { point: '验证登录', result: 'pass' },
      { id: 'AC-1', point: '验证退出', result: 'pass' },
      { id: 'p-logout', point: '验证会话', result: 'pass' },
      { point: '计划外要点', result: 'pass' },
    ] },
    { id: 'login', points: [{ id: 'p-logout', result: 'pass' }] },
    { id: 'unknown', points: [{ id: 'p-logout', point: '验证退出', result: 'pass' }] },
  ]))
  assert.equal(problems.length, 6)
  for (const pattern of [/p-login.*重复/, /AC-1/, /p-logout.*不一致/, /计划外要点/, /login.*重复/, /unknown.*不在计划中/]) {
    assert.ok(problems.some((problem) => pattern.test(problem)), String(pattern))
  }
  assert.deepEqual(pointAudit, { planned: 4, submitted: 7, accepted: 1, dropped: 6, missing: 3, extra: 0 })
  assert.deepEqual(directions[0].points.map(({ result }) => result), ['uncovered', 'uncovered', 'uncovered'])
})

await test('FG-02 唯一文本匹配不从歧义文本猜测，也不会用自定义点满足计划', () => {
  const plan = [{ id: 'duplicate-text', name: '重复正文', pointPlan: [
    { id: 'P1', point: '名称' }, { id: 'P2', point: '名称！' },
  ] }]
  const submitted = normalizeSubmittedDirections([
    { id: 'duplicate-text', points: [{ point: '名称', result: 'pass' }] },
    { id: 'extra', points: [{ point: '独立核验', result: 'pass' }] },
  ])
  const { directions, pointAudit, problems } = bindSubmittedTestPoints(plan, submitted)
  assert.deepEqual(pointAudit, { planned: 2, submitted: 2, accepted: 1, dropped: 1, missing: 2, extra: 1 })
  assert.match(problems[0], /没有唯一匹配/)
  assert.match(problems[1], /没有任何提交的测试要点匹配/)
  assert.deepEqual(directions[0].points.map(({ result }) => result), ['uncovered', 'uncovered'])
  assert.equal(directions[1].source, 'extra')
  assert.deepEqual(bindSubmittedTestPoints([], submitted.slice(1)).problems, [])
  assert.match(bindSubmittedTestPoints(manualTestPlan, []).problems[0], /没有任何提交的测试要点匹配/)
})

await test('FG-02 计划外方向须有非空要点，同一方向的自定义要点不得重复', () => {
  const { directions, pointAudit, problems } = bindSubmittedTestPoints([], normalizeSubmittedDirections([
    { id: 'empty', points: [] },
    { id: 'extra', points: [{ point: '旁路', result: 'pass' }, { point: ' 旁路！ ', result: 'pass' }, { result: 'pass' }] },
  ]))
  assert.equal(problems.length, 3)
  assert.deepEqual(pointAudit, { planned: 0, submitted: 3, accepted: 1, dropped: 2, missing: 0, extra: 1 })
  assert.deepEqual(directions.map(({ id, source }) => [id, source]), [['extra', 'extra']])
})

await test('N17 文本唯一契约候选可从说明及示例中提取', async () => {
  await fixture({ response: (activation) => {
    const base = reportForActivation(activation)
    const report = JSON.parse(base.output[0].text)
    report.findings[0].summary = '正式报告包含字符串 { 和 } 以及 "引号"'
    return { ...base, output: [{ type: 'text', text: '说明 {未闭合\n' + '~~~json\n' + JSON.stringify(report) + '\n~~~\n补充 {"note":"例子"}' }] }
  } }, async (host) => {
    await host.advance()
    const { before } = await host.complete('review', host.call('flowgate_review_run'), { decision: 'skip' })
    assert.ok(before.review.angles.every((angle) => angle.findings[0].summary.startsWith('正式报告')))
  })
})

for (const scenario of ['仅歧义文本', '有效结构化优先', '坏结构化不回退']) {
  await test('N17 ' + scenario, async () => {
    await fixture({ response: (activation) => {
      const base = reportForActivation(activation)
      const body = base.output[0].text
      const structured = scenario === '有效结构化优先' ? JSON.parse(body)
        : scenario === '坏结构化不回退' ? { verdict: 'pass' } : undefined
      return { ...base, structured, output: [{ type: 'text', text: scenario === '坏结构化不回退' ? body
        : '```json\n' + body + '\n```\n说明\n' + body }] }
    } }, async (host) => {
      await host.advance()
      const { before } = await host.complete('review', host.call('flowgate_review_run'), { decision: 'skip' })
      const angle = before.review.angles[0]
      if (scenario === '有效结构化优先') assert.equal(angle.findings[0].summary, 'fixture finding')
      else assert.match(angle.executionError, scenario === '仅歧义文本' ? /唯一.*第 2 行和第 5 行/ : /结构化结果/)
    })
  })
}

for (const kind of ['review', 'test']) {
  await test('N04/N05 子代理入口保留逐条验收来源和拒收回执：' + kind, async () => {
    await fixture({ response: (activation) => {
      const base = reportForActivation(activation)
      const body = JSON.parse(base.output[0].text)
      if (kind === 'review') {
        // REV-06 修复后小写 ac 也挂得上标准（MAJOR + 在 scope 内 = 阻塞，skip 会被拦）。
        // 这条用例关心的是验收证据链与拒收回执，不是门禁阻塞，文件移出 scope 保住 skip 路径。
        body.verdict = 'blocking'
        body.findings[0] = {
          ...body.findings[0],
          file: 'src/auth/other.ts',
          severity: 'MAJOR',
          ac: ' ac-1 ',
          counter: { attempt: '核查明确的契约和源码位置', survived: true },
        }
      }
      return { ...base, structured: { ...body, acceptance: [
        { ac: ' ac-1 ', status: 'pass', method: 'manual', citations: [{ file: 'src/auth/session.ts', line: 1, anchor: 'fixture source' }] },
        { ac: 'AC-UNDECLARED', status: 'pass', method: 'manual' },
      ] } }
    } }, async (host) => {
      await host.advance(kind === 'review' ? 'S3' : 'S4', { criteria: [{ id: 'AC-1', when: '核查源码', then: '源码引用真实',
        verification: { method: 'manual', procedure: '人工核对冻结文件中的引用' } }] })
      const { before } = await host.complete(kind, host.call('flowgate_' + kind + '_run'),
        kind === 'review' ? { decision: 'skip' } : { decision: 'skip', acceptUncovered: true })
      const group = kind === 'review' ? before.review.angles[0] : before.test.directions[0]
      const accepted = before[kind].acceptance.find((entry) => entry.origin?.id === group.id && entry.ac === 'AC-1')
      const rejected = before[kind].acceptance.find((entry) => entry.origin?.id === group.id && entry.ac === 'AC-UNDECLARED')
      assert.equal(accepted.status, 'pass')
      assert.equal(rejected.index, 1)
      assert.equal(rejected.rejection.code, 'unknown-ac')
      // 阶段验收账只对 S4 执行结果记分，S3 的有效证据留在评审产物里。
      assert.equal(before.acceptance.counts.pass, kind === 'test' ? 1 : 0)
      if (kind === 'review') {
        // 发现文件移出 scope 后归属降级成建议：verdict 以归属判定为准，声明的 blocking
        // 记进 verdictConflict——「说它阻塞」和「系统判它阻塞」必须对得上账。
        assert.equal(group.verdict, 'advisory')
        // 归一口径下发现上的 ac 返回规范写法：写法漂移不改变归属，也不保留漂移本身。
      assert.equal(group.findings[0].ac, 'AC-1')
      }
    })
  })
}

await test('工作区 S2/S3 内置编辑进入真实评审子代理，保留最终只读守卫', async () => {
  await fixture({ onStart: async (activation, host) => {
    assert.equal(activation.spec.label, '评审：工作区正确性')
    assert.match(activation.spec.prompt[0].text, /工作区评审要点标记/)
    assert.match(activation.spec.prompt[0].text, /工作区开发规则标记/)
    assert.equal((await host.check('write', { file_path: 'src/auth/session.ts' }, activation.childId, true)).kind, 'deny')
  } }, async (host) => {
    mkdirSync(join(host.cwd, '.dsh-flowgate'))
    writeFileSync(join(host.cwd, '.dsh-flowgate', 'config.json'), JSON.stringify({ version: 2, stages: {
      S1: null,
      S2: { ids: ['scope-only'], custom: [], edits: [{ id: 'scope-only', name: '工作区开发规范', points: ['工作区开发规则标记'] }] },
      S3: { ids: ['correctness'], custom: [], edits: [{ id: 'correctness', name: '工作区正确性', points: ['工作区评审要点标记'] }] },
      S4: null,
    } }))
    await host.advance('S3')
    const { before } = await host.complete('review', host.call('flowgate_review_run'))
    assert.equal(host.activations.length, 1)
    assert.equal(before.stageConfigs.S2.source, 'workspace')
    assert.equal(before.stageConfigs.S3.source, 'workspace')
    assert.equal(before.review.angles[0].name, '工作区正确性')
  })
})

await test('工作区 S4 里的 needsWrite 字段被忽略：不落盘、不给权限', async () => {
  await fixture({ onStart: async (activation, host) => {
    assert.match(activation.spec.label, /^测试：/)
    // 从 AC-1 派生的方向也会启动子代理；工作区定义的名称只该标在冒烟那一条上。
    if (/冒烟/.test(activation.spec.label)) assert.match(activation.spec.prompt[0].text, /工作区测试验证标记/)
    assert.equal((await host.check('ops_bash', { command: 'touch fixture-output' }, activation.childId, true)).kind, 'deny')
    assert.equal((await host.check('ops_write_file', { path: 'src/auth/session.ts' }, activation.childId, true)).kind, 'deny')
  } }, async (host) => {
    mkdirSync(join(host.cwd, '.dsh-flowgate'))
    // 旧版本写下的 writeGrants 与 needsWrite 留在配置里，新宿主一律不认。
    writeFileSync(join(host.cwd, '.dsh-flowgate', 'config.json'), JSON.stringify({ version: 2, writeGrants: ['smoke'], stages: {
      S1: null, S2: null, S3: null,
      S4: { ids: ['smoke'], custom: [], edits: [{ id: 'smoke', name: '工作区冒烟', points: ['工作区测试验证标记'], needsWrite: true }] },
    } }))
    await host.advance('S4')
    const inherited = await host.state()
    assert.equal(inherited.stageConfigs.S4.source, 'workspace')
    assert.equal('needsWrite' in inherited.directions[0], false)
    assert.equal('writeGranted' in inherited.directions[0], false)
    assert.equal('writeGrants' in inherited, false)
    const { before } = await host.complete('test', host.call('flowgate_test_run'))
    // 工作区的 smoke 方向 + 从 AC-1 派生的验收方向：两条都要跑。
    assert.equal(host.activations.length, 2)
    assert.deepEqual(before.test.directions[0].points.map((item) => item.point), ['工作区测试验证标记'])
    assert.equal(before.test.directions[0].points[0].result, 'pass')
  })
})
