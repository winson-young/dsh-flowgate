import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, currentService } from '../lib/index.js'

// ---------------------------------------------------------------------------
// R1：结束之后状态要跟着结束。
//
// 流程结束（通过 / 放弃 / 超时）之后，服务端不能再自称「进行中」：
//   - view.active 由 isLive(flow) 计算（lib/flow.js:65-67），结束后必须是 false；
//   - view.stage 输出 null，真实停下的阶段留在 view.endedStage；
//   - flowgate_status 的 stage 输出 '-'，stageLabel 输出 已放弃 / 已超时 / 已结束。
//
// 每一条用例都真跑链路（start → 交件 → 签收 / 放弃 / 超时），不构造快照。
// 夹具是 test/n11-revision.test.mjs 那份最小自包含副本：不 import 其它 test 文件的内部函数。
// ---------------------------------------------------------------------------

let passed = 0
const failures = []

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log('  ok   ' + name)
  } catch (error) {
    failures.push({ name, error })
    console.log('  FAIL ' + name + '\n       ' + (error?.message ?? error))
  }
}

function makeHost(cwd, sessionId) {
  const tools = new Map()
  const routes = []
  const handlers = new Map()
  let guard
  const shell = {
    resolve(request) {
      return { ...request, resolved: true }
    },
    async run(spec) {
      return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        timeoutMs: spec.timeoutMs ?? 0,
        // 变更摘要必须带 numstat 段，否则插件判「git 没正常返回」，快照不完整、S2 不会自动放行。
        stdout: { text: ' M src/app.js\n---numstat---\n1\t0\tsrc/app.js\n', truncated: false },
        stderr: { text: '', truncated: false },
      }
    },
  }
  const scoped = {
    effect(fn) {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    on(event, handler) {
      handlers.set(event, handler)
      return () => {}
    },
    get(name) {
      if (name === 'shell') return shell
      if (name === 'sessions') return { get: (id) => ({ header: { id, cwd } }) }
      if (name === 'agents') return { get: () => ({ followup: () => {} }) }
      return undefined
    },
    tools: {
      guard(check) {
        guard = check
        return () => { guard = undefined }
      },
      register(definition) {
        tools.set(definition.name, definition)
        return () => {}
      },
    },
    connection: {
      fetch: {
        register(spec) {
          routes.push(spec)
          return () => {}
        },
      },
    },
  }
  apply({ inject: (_names, cb) => cb(scoped) })

  const execOf = (name, args, signal, id = sessionId) => ({
    name,
    arguments: args,
    agent: { session: { header: { id, cwd } } },
    signal,
  })

  // flowgate_doc 必须交代追问结果；本文件验的是结束态，追问内容给一份默认清单。
  const GRILL = {
    decisions: [{ question: '这次要改到什么程度？', answer: '把结束态的状态输出补齐' }],
    assumptions: [],
    open_questions: [],
  }
  // 交件工具立即返回 submitted，等签收由 flowgate_wait 承担。
  // 夹具默认替用例补上等签收这一步；传 { wait: false } 时不补（S4 结项要自己点 pass）。
  const SUBMIT_TOOLS = new Set(['flowgate_doc', 'flowgate_gate', 'flowgate_review', 'flowgate_test'])
  const chainWait = (name, result) => {
    if (!SUBMIT_TOOLS.has(name) || result?.decision !== 'submitted') return Promise.resolve(result)
    const definition = tools.get('flowgate_wait')
    assert.ok(definition, '工具未注册：flowgate_wait')
    const waitArgs = result.gateId ? { gateId: result.gateId } : {}
    return definition.execute(waitArgs, execOf('flowgate_wait', waitArgs))
  }
  const tool = (name, args, opts = {}) => {
    const definition = tools.get(name)
    assert.ok(definition, '工具未注册：' + name)
    const prepared = name === 'flowgate_doc' ? { ...GRILL, ...args } : args
    return Promise.resolve(definition.execute(prepared, execOf(name, prepared, opts.signal)))
      .then((result) => (opts.wait === false ? result : chainWait(name, result)))
  }

  const request = async (path, body) => {
    const pathname = path.split('?')[0]
    const spec = routes.find((r) => r.path === pathname)
    assert.ok(spec, '路由未注册：' + pathname)
    const init = body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }
    const response = await spec.fetch(new Request('http://host' + path, init))
    return { status: response.status, body: await response.json() }
  }

  // 视图的两个读法：HTTP 路由（工作台用的那份）与 flowgate_status（Agent 用的那份）。
  const state = async () => (await request('/api/flowgate/state?sessionId=' + sessionId)).body
  const act = (action, payload) => request('/api/flowgate/action', { sessionId, action, payload })
  // 评审交件要求目标文件有本轮读取痕迹（lib/guard.js:951）：由夹具补一次真实的守卫放行。
  const read = (file) => assert.equal(guard(execOf('read', { file_path: file })), undefined, file)

  const recordTestResult = () => handlers.get('tools/result')(execOf('ops_bash', { command: 'node --test test/app.test.mjs' }),
    { isError: false, value: { exitCode: 0 }, content: [] })
  return { tools, routes, shell, tool, request, state, act, read, cwd, sessionId, recordTestResult }
}

// 一个工作区同时只允许一条流程：每个用例开自己的目录，互不干扰。
// scope 里声明的文件要真的存在，否则快照不完整（S2 门禁不会自动放行）。
function freshCwd() {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-r1-'))
  mkdirSync(join(dir, 'src'), { recursive: true })
  mkdirSync(join(dir, 'test'), { recursive: true })
  writeFileSync(join(dir, 'src', 'app.js'), 'export const value = 1\n')
  writeFileSync(join(dir, 'test', 'app.test.mjs'), "import assert from 'node:assert/strict'\nassert.equal(1, 1)\n")
  return dir
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

// 门禁等待的定时器是 unref 的：只剩它时事件循环判定为空、顶层 await 直接悬空（进程以 13 退出）。
// 等超时必须自己挂一个被引用的句柄，否则测的根本不是超时。test/host.test.mjs 的 keepAlive 同款。
async function keepAlive(promise) {
  const timer = setInterval(() => {}, 50)
  try {
    return await promise
  } finally {
    clearInterval(timer)
  }
}

// 一份「体检无阻塞项也无缺口」的 scope：AC 可执行、有对应命令、命令写了来源。
const cleanScope = (over = {}) => ({
  files_expected_to_change: ['src/app.js', 'test/app.test.mjs'],
  commands: ['node --test test/app.test.mjs'],
  command_sources: [{ command: 'node --test test/app.test.mjs', from: 'package.json scripts.test' }],
  capabilities: [],
  out_of_scope_explicitly: [],
  acceptance_criteria: [
    {
      id: 'AC-1',
      when: '改完 src/app.js',
      then: 'node --test 通过',
      verification: { method: 'unit', procedure: '跑 node --test test/app.test.mjs', commands: ['node --test test/app.test.mjs'] },
    },
  ],
  ...over,
})

// strict 档准备到 S2：doc 提交后等用户点 approve，scope 冻结、阶段停在 S2。
// strict 是手动门禁，后面的每一步都要用例自己点，正好用来观察「结束时停在哪个阶段」。
async function reachS2(host) {
  await host.tool('flowgate_start', { brief: '结束态回归', preset: 'strict' })
  const doc = host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() })
  await tick()
  assert.equal((await host.act('doc', { decision: 'approve' })).status, 200)
  await doc
  const view = await host.state()
  assert.equal(view.stage, 'S2', '准备到 S2 失败：' + JSON.stringify(view.stage))
  assert.equal(view.active, true, '流程进行中 active 必须是 true')
  return view
}

// 从 S2 交件并签收开发门禁，推进到 S3。
async function reachS3(host) {
  await reachS2(host)
  const dev = host.tool('flowgate_gate', { summary: '开发完成' })
  await tick()
  assert.equal((await host.act('gate', { decision: 'pass' })).status, 200)
  await dev
  const view = await host.state()
  assert.equal(view.stage, 'S3', '准备到 S3 失败：' + JSON.stringify(view.stage))
  return view
}

// 从 S3 交一份零发现的评审并签收，推进到 S4。
async function reachS4(host) {
  await reachS3(host)
  host.read('src/app.js')
  host.read('test/app.test.mjs')
  const review = host.tool('flowgate_review', {
    angles: [{ id: 'correctness', name: '正确性', verdict: 'advisory', findings: [] }],
  })
  await tick()
  assert.equal((await host.act('gate', { decision: 'pass' })).status, 200)
  await review
  const view = await host.state()
  assert.equal(view.stage, 'S4', '准备到 S4 失败：' + JSON.stringify(view.stage))
  return view
}

// S4 交一份全部通过、全部 AC 有证据的测试报告（不 wait，结项由用例自己点 pass）。
async function submitPassingTest(host) {
  host.recordTestResult()
  const ready = await host.state()
  const submitted = await host.tool('flowgate_test', {
    directions: ready.directions.map(({ id, name, pointPlan }) => ({
      id,
      name,
      points: pointPlan.map((point) => ({ ...point, result: 'pass' })),
    })),
    acceptance: [{
      ac: 'AC-1',
      method: 'unit',
      status: 'pass',
      command: 'node --test test/app.test.mjs',
      exitCode: 0,
      citations: [{ file: 'src/app.js', line: 1, anchor: 'export const value = 1' }],
    }],
  }, { wait: false })
  assert.equal(submitted.decision, 'submitted', JSON.stringify(submitted))
  const opened = await host.state()
  assert.equal(opened.stage, 'S4', '测试报告交件后仍停在 S4：' + JSON.stringify(opened.stage))
  assert.ok(opened.test?.id, '测试报告要有 id 才能签收：' + JSON.stringify(opened.test))
  // 门禁必须真的开着：否则后面的 pass 只是空点一次，结项路径没被走到。
  assert.equal(opened.gate?.pending, true, '测试报告交件后门禁要开：' + JSON.stringify(opened.gate))
  return opened
}

// ---------------------------------------------------------------------------

await check('用例一：走完全程后 view 不再进行中、stage 为 null、endedStage 留在 S4', async () => {
  const host = makeHost(freshCwd(), 'sess-r1-passed')
  await reachS4(host)
  const opened = await submitPassingTest(host)
  const signed = await host.act('gate', { decision: 'pass', testId: opened.test.id })
  assert.equal(signed.status, 200, JSON.stringify(signed.body))

  const view = await host.state()
  // 结项之后这条流程不再是「进行中」：active 由 isLive 算，不能写死。
  assert.equal(view.active, false, '结项后 view.active 必须是 false：' + JSON.stringify(view.active))
  // stage 不再输出进行中语义，避免工作台把已结束的流程画成当前阶段。
  assert.equal(view.stage, null, '结项后 view.stage 必须是 null：' + JSON.stringify(view.stage))
  // 真实停下的阶段不能丢：复盘和报告导出都靠 endedStage。
  assert.equal(view.endedStage, 'S4', '结项后 view.endedStage 必须保留 S4：' + JSON.stringify(view.endedStage))
  assert.equal(view.finished, true)
  assert.equal(view.closure?.kind, 'passed', '全部通过结项：' + JSON.stringify(view.closure))

  const status = await host.tool('flowgate_status', {})
  // 两个出口同一份判定：status 也不能说还在某阶段。
  assert.equal(status.active, false, '结项后 status.active 必须是 false：' + JSON.stringify(status.active))
  assert.equal(status.stage, '-', '结项后 status.stage 必须是 -：' + JSON.stringify(status.stage))
  assert.equal(status.stageLabel, '已结束', '全部通过结项要说已结束：' + JSON.stringify(status.stageLabel))
})

await check('用例二：放弃后 view 保留放弃前阶段、status 说已放弃且 finished', async () => {
  const host = makeHost(freshCwd(), 'sess-r1-cancelled')
  const before = await reachS2(host)
  // 放弃前记下真实阶段：endedStage 必须等于它，而不是某个默认值。
  assert.equal(before.stage, 'S2')

  const cancelled = await host.tool('flowgate_cancel', { reason: '用例二主动放弃' })
  assert.equal(cancelled.cancelled, true, JSON.stringify(cancelled))

  const view = await host.state()
  assert.equal(view.active, false, '放弃后 view.active 必须是 false：' + JSON.stringify(view.active))
  assert.equal(view.stage, null, '放弃后 view.stage 必须是 null：' + JSON.stringify(view.stage))
  assert.equal(view.endedStage, 'S2', '放弃后 endedStage 必须等于放弃前所在阶段：' + JSON.stringify(view.endedStage))

  const status = await host.tool('flowgate_status', {})
  // 放弃是三种结束方式之一，标签必须说清是哪一种，不能笼统写已结束。
  assert.equal(status.stageLabel, '已放弃', '放弃后 stageLabel 必须是已放弃：' + JSON.stringify(status.stageLabel))
  assert.equal(status.finished, true, '放弃即结束：' + JSON.stringify(status.finished))
})

await check('用例三：门禁等待超时后 view 与 status 都说已超时，closure 记 timed_out', async () => {
  const host = makeHost(freshCwd(), 'sess-r1-timeout')
  const service = currentService()
  try {
    await reachS2(host)
    // 超时上限压到 60ms（test/host.test.mjs 的 G40 段同款），否则这条用例要等真实上限。
    // 放在 reachS2 之后设置：doc 那一步靠用例自己点按钮唤醒，不吃这个上限。
    service.gateWaitOverrideMs = 60
    // 交件后由夹具默认等签收：没有人点按钮，等满上限即超时结项。
    const outcome = await keepAlive(host.tool('flowgate_gate', { summary: '开发完成' }))
    assert.equal(outcome.decision, 'halt', JSON.stringify(outcome))
    assert.equal(outcome.waitReason, 'timeout', JSON.stringify(outcome))

    const view = await host.state()
    // 超时同样是结束：active/stage 的语义与通过、放弃一致。
    assert.equal(view.active, false, '超时后 view.active 必须是 false：' + JSON.stringify(view.active))
    assert.equal(view.stage, null, '超时后 view.stage 必须是 null：' + JSON.stringify(view.stage))
    // 结束方式必须留下证据：closure.kind 是事后区分超时与放弃的唯一依据。
    assert.equal(view.closure?.kind, 'timed_out', '超时要记 closure.kind=timed_out：' + JSON.stringify(view.closure))
    assert.equal(view.endedStage, 'S2', '超时后 endedStage 必须保留超时所在阶段：' + JSON.stringify(view.endedStage))

    const status = await host.tool('flowgate_status', {})
    assert.equal(status.stageLabel, '已超时', '超时后 stageLabel 必须是已超时：' + JSON.stringify(status.stageLabel))
    assert.equal(status.finished, true, '超时即结束：' + JSON.stringify(status.finished))
  } finally {
    service.gateWaitOverrideMs = null
  }
})

await check('用例四：结束后重新 flowgate_start，新流程是活的并停在 S1', async () => {
  const host = makeHost(freshCwd(), 'sess-r1-restart')
  await reachS2(host)
  await host.tool('flowgate_cancel', { reason: '给新流程让位' })
  const ended = await host.state()
  assert.equal(ended.active, false, '第一条流程已放弃：' + JSON.stringify(ended.active))

  const started = await host.tool('flowgate_start', { brief: '结束之后的新流程', preset: 'fast' })
  const view = await host.state()
  // 新流程必须是新的一条：结束的那条不能被「重新激活」，否则 endedStage 之类的字段会串味。
  assert.notEqual(view.id, ended.id, '新流程要有新的 flow id：' + JSON.stringify({ old: ended.id, now: view.id }))
  assert.equal(view.id, started.flowId, '视图要指向刚启动的那条流程：' + JSON.stringify({ started: started.flowId, now: view.id }))
  assert.equal(view.active, true, '新流程必须是活的：' + JSON.stringify(view.active))
  assert.equal(view.stage, 'S1', '新流程停在 S1：' + JSON.stringify(view.stage))
  assert.equal(view.endedStage, null, '进行中的流程不该有 endedStage：' + JSON.stringify(view.endedStage))

  const status = await host.tool('flowgate_status', {})
  assert.equal(status.active, true, JSON.stringify(status.active))
  assert.equal(status.stage, 'S1', JSON.stringify(status.stage))
})

console.log('\n全部通过：' + passed + ' 项')
if (failures.length) {
  console.log('失败：' + failures.length + ' 项')
  for (const item of failures) console.log(' - ' + item.name + '：' + (item.error?.stack ?? item.error))
  process.exitCode = 1
}
