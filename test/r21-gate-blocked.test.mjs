import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'

// ---------------------------------------------------------------------------
// R21：交件被拦下后，门禁留在 blocked 态。
//
// needs-revision 不是「门禁散了」，是「门禁在等你补齐再交一次」。以前被拦下时
// submitGate 会先 endGateRequest(flow, 'blocked')，于是 view.gate 的 pending /
// interrupted / request 全是空值——门禁卡在状态上看起来像「这一关还没有东西」，
// 用户只能从 artifactDefects 那句原因里推断，读出来的结论是「卡住了」。
//
// 现在服务端把同一份账投影到 gate.blocked：pending 是「等用户点」，
// blocked 是「等 Agent 补」，两态并列、互斥，读一处就知道该谁动。
//
// 每条用例都真跑链路（start → 交件 → 被拦），不构造快照。
// 夹具是 test/r17-kind.test.mjs 那份最小自包含副本。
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

function makeHost(cwd, sessionId, shellOptions = {}) {
  const shellText = typeof shellOptions === 'string' ? shellOptions : shellOptions.shellText
  const shellFail = typeof shellOptions === 'object' ? Boolean(shellOptions.shellFail) : false
  const tools = new Map()
  const routes = []
  const handlers = new Map()
  let guard
  const followups = []
  const textOf = (message) => {
    if (typeof message === 'string') return message
    const content = message?.content
    if (Array.isArray(content)) {
      return content.map((part) => (typeof part === 'string' ? part : (part?.text ?? ''))).join('')
    }
    return String(message?.text ?? '')
  }
  const shell = {
    resolve(request) {
      return { ...request, resolved: true }
    },
    async run(spec) {
      if (shellFail) throw new Error('shell unavailable')
      return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        timeoutMs: spec.timeoutMs ?? 0,
        stdout: { text: shellText ?? ' M src/app.js\n---numstat---\n1\t0\tsrc/app.js\n', truncated: false },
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
      if (name === 'agents') {
        return {
          get: (id) => ({
            followup: (message) => {
              followups.push(textOf(message))
              return Promise.resolve()
            },
          }),
        }
      }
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

  const GRILL = {
    decisions: [{ question: '这次要改到什么程度？', answer: '被拦下的门禁说清在等谁' }],
    assumptions: [],
    open_questions: [],
  }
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

  const state = async () => (await request('/api/flowgate/state?sessionId=' + sessionId)).body
  const act = (action, payload) => request('/api/flowgate/action', { sessionId, action, payload })

  const recordTestResult = () => handlers.get('tools/result')(execOf('ops_bash', { command: 'node --test test/app.test.mjs' }),
    { isError: false, value: { exitCode: 0 }, content: [] })
  return { tools, routes, shell, tool, request, state, act, cwd, followups, recordTestResult }
}

function freshCwd() {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-r21-'))
  mkdirSync(join(dir, 'src'), { recursive: true })
  mkdirSync(join(dir, 'test'), { recursive: true })
  writeFileSync(join(dir, 'src', 'app.js'), 'export const value = 1\n')
  writeFileSync(join(dir, 'test', 'app.test.mjs'), "import assert from 'node:assert/strict'\nassert.equal(1, 1)\n")
  return dir
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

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

/** 证据站得住的发现：src/app.js 第 1 行确实有 value。 */
const cleanAngle = () => ({
  id: 'correctness',
  name: '正确性',
  verdict: 'advisory',
  findings: [{
    file: 'src/app.js', line: 1, kind: 'defect', severity: 'MINOR', ac: 'AC-1',
    summary: 'value 在失败路径不返回预期', evidence: 'value',
    repro: { when: '调用失败路径', expected: '返回 2', actual: '返回 1' },
  }],
})

/** 证据对不上的发现：那一行里没有这段片段，整条角度因此未核实。 */
const unverifiedAngle = () => ({
  id: 'correctness',
  name: '正确性',
  verdict: 'advisory',
  findings: [{
    file: 'src/app.js', line: 1, kind: 'defect', severity: 'MINOR', ac: 'AC-1',
    summary: 'value 在失败路径不返回预期', evidence: 'NOT-IN-THIS-FILE',
    repro: { when: '调用失败路径', expected: '返回 2', actual: '返回 1' },
  }],
})

async function reachS3(host) {
  await host.tool('flowgate_start', { brief: '被拦下的门禁说清在等谁', preset: 'strict' })
  const doc = host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() })
  await tick()
  assert.equal((await host.act('doc', { decision: 'approve' })).status, 200)
  await doc
  const dev = host.tool('flowgate_gate', {})
  await tick()
  assert.equal((await host.act('gate', { decision: 'pass' })).status, 200)
  await dev
  const view = await host.state()
  assert.equal(view.stage, 'S3', '准备到 S3 失败：' + JSON.stringify(view.stage))
  return view
}

/** 到 S4：评审站得住、签收通过，于是测试这一关的门禁才轮得到。 */
async function reachS4(host) {
  await reachS3(host)
  const review = await host.tool('flowgate_review', { angles: [cleanAngle()] }, { wait: false })
  assert.equal(review.decision, 'submitted', '干净的评审应当交件成功：' + JSON.stringify(review))
  const signed = await host.act('gate', { decision: 'pass' })
  assert.equal(signed.status, 200, 'S3 签收失败：' + JSON.stringify(signed.body))
  const view = await host.state()
  assert.equal(view.stage, 'S4', '准备到 S4 失败：' + JSON.stringify(view.stage))
  return view
}

/** 把 S4 的验收方向摊成 flowgate_test 要的形状：全部通过。 */
function passDirections(view) {
  const plan = Array.isArray(view.directions) ? view.directions : []
  assert.ok(plan.length > 0, 'S4 应当有验收方向：' + JSON.stringify(view.directions))
  return plan.map(({ id, name, pointPlan }) => ({
    id,
    name,
    points: pointPlan.map((point) => ({ ...point, result: 'pass' })),
  }))
}

const GOOD_CITATION = { file: 'src/app.js', line: 1, anchor: 'export const value = 1' }

const acceptanceOf = (citation, over = {}) => ([{
  ac: 'AC-1',
  method: 'unit',
  status: 'pass',
  command: 'node --test test/app.test.mjs',
  exitCode: 0,
  citations: [citation],
  ...over,
}])

/** 摘要里有没有这句话：status 工具的输出按 JSON 取，避免绑定某个字段名。 */
const statusText = async (host) => JSON.stringify(await host.tool('flowgate_status', {}))

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------

await check('R21：S4 被拦下后门禁自带 blocked，说清在等谁', async () => {
  const host = makeHost(freshCwd(), 'sess-r21-s4')
  const view = await reachS4(host)
  const submitted = await host.tool('flowgate_test', {
    directions: passDirections(view),
    acceptance: acceptanceOf({ ...GOOD_CITATION, anchor: 'NOPE-ANCHOR' }),
  }, { wait: false })
  assert.equal(submitted.decision, 'needs-revision', JSON.stringify(submitted))
  const after = await host.state()
  const blocked = after.gate?.blocked
  assert.ok(blocked, '被拦下后 view.gate.blocked 不能是 null：' + JSON.stringify(after.gate))
  assert.equal(blocked.stage, 'S4', JSON.stringify(blocked))
  assert.equal(blocked.kind, 'test', 'S4 被拦下的是测试报告：' + JSON.stringify(blocked))
  assert.ok(Array.isArray(blocked.items) && blocked.items.length > 0, 'blocked 要带原因：' + JSON.stringify(blocked))
  assert.deepEqual(blocked.items, after.artifactDefects.items, '两处是同一份账：' + JSON.stringify([blocked.items, after.artifactDefects?.items]))
  assert.deepEqual(blocked.details, after.artifactDefects.details, '定位也要同源：' + JSON.stringify([blocked.details, after.artifactDefects?.details]))
  assert.ok(Number.isFinite(Date.parse(String(blocked.since))), 'since 要是可解析的时间：' + JSON.stringify(blocked.since))
  assert.equal(blocked.attempts, 0, '还没请求过重提：' + JSON.stringify(blocked))
})

await check('R21：blocked 与 pending 互斥，不再让门禁看起来是空的', async () => {
  const host = makeHost(freshCwd(), 'sess-r21-mutex')
  const view = await reachS4(host)
  await host.tool('flowgate_test', {
    directions: passDirections(view),
    acceptance: acceptanceOf({ ...GOOD_CITATION, anchor: 'NOPE-ANCHOR' }),
  }, { wait: false })
  const after = await host.state()
  assert.ok(after.gate?.blocked, '被拦下时 blocked 必须在：' + JSON.stringify(after.gate))
  assert.equal(after.gate.pending, false, '被拦下时没有「等用户点」这回事：' + JSON.stringify(after.gate))
  assert.equal(after.gate.interrupted, false, '被拦下不是「等待断了」，不该报中断：' + JSON.stringify(after.gate))
  assert.equal(after.waiting, false, JSON.stringify(after.waiting))
  // 结项前也读得到：这一关在等 Agent，不是「还没交件」。
  assert.ok(after.stage === 'S4', JSON.stringify(after.stage))
})

await check('R21：点「请补齐测试证据后重提」之后 blocked 仍在，次数加一', async () => {
  const host = makeHost(freshCwd(), 'sess-r21-revise')
  const view = await reachS4(host)
  await host.tool('flowgate_test', {
    directions: passDirections(view),
    acceptance: acceptanceOf({ ...GOOD_CITATION, anchor: 'NOPE-ANCHOR' }),
  }, { wait: false })
  const before = await host.state()
  const expected = before.actions?.requestRevision?.payload?.expected
  assert.ok(expected, 'S4 被拦下时该有重提入口：' + JSON.stringify(Object.keys(before.actions ?? {})))
  const rr = await host.act('requestRevision', { expected })
  assert.equal(rr.status, 200, '重提请求应当成功：' + JSON.stringify(rr.body))
  const after = await host.state()
  assert.ok(after.gate?.blocked, '重提请求不该把 blocked 清掉：' + JSON.stringify(after.gate))
  assert.equal(after.gate.blocked.attempts, 1, '请求一次要记账：' + JSON.stringify(after.gate.blocked))
  assert.equal(after.waiting, false, '请求重提不等于门禁打开：' + JSON.stringify(after.waiting))
})

await check('R21：补齐后重新交件成功，blocked 变 null、门禁回到等用户点', async () => {
  const host = makeHost(freshCwd(), 'sess-r21-clear')
  const view = await reachS4(host)
  await host.tool('flowgate_test', {
    directions: passDirections(view),
    acceptance: acceptanceOf({ ...GOOD_CITATION, anchor: 'NOPE-ANCHOR' }),
  }, { wait: false })
  assert.ok((await host.state()).gate?.blocked, '先要真的被拦下')
  host.recordTestResult()
  const again = await host.tool('flowgate_test', {
    directions: passDirections(view),
    acceptance: acceptanceOf(GOOD_CITATION),
  }, { wait: false })
  assert.equal(again.decision, 'submitted', '补齐后应当交件成功：' + JSON.stringify(again))
  const signed = await host.state()
  assert.equal(signed.gate?.blocked ?? null, null, '补齐后 blocked 要清掉：' + JSON.stringify(signed.gate))
  assert.equal(signed.gate.pending, true, '门禁回到「等用户点」：' + JSON.stringify(signed.gate))
  assert.equal(signed.artifactDefects ?? null, null, JSON.stringify(signed.artifactDefects))
  const done = await host.act('gate', { decision: 'pass' })
  assert.equal(done.status, 200, '签收失败：' + JSON.stringify(done.body))
  const finished = await host.state()
  assert.equal(finished.finished, true, JSON.stringify(finished.finished))
  assert.equal(finished.gate?.blocked ?? null, null, '结项后不再有 blocked：' + JSON.stringify(finished.gate))
})

await check('R21：S3 被拦下同样有 blocked（不只 S4）', async () => {
  const host = makeHost(freshCwd(), 'sess-r21-s3')
  await reachS3(host)
  const submitted = await host.tool('flowgate_review', { angles: [unverifiedAngle()] }, { wait: false })
  assert.equal(submitted.decision, 'needs-revision', '证据对不上的评审必须被拦：' + JSON.stringify(submitted))
  const after = await host.state()
  assert.ok(after.gate?.blocked, 'S3 被拦下时 blocked 也要在：' + JSON.stringify(after.gate))
  assert.equal(after.gate.blocked.stage, 'S3', JSON.stringify(after.gate.blocked))
  assert.equal(after.gate.blocked.kind, 'review', JSON.stringify(after.gate.blocked))
  assert.equal(after.actions?.requestRevision?.allowed, true, '被拦下时要给重提入口：' + JSON.stringify(after.actions?.requestRevision))
})

await check('R21：S2 被拦下时门禁是 blocked，不是「还没交件」', async () => {
  // 开发摘要的缺陷来自快照：变更采集失败，快照就不完整（真实路径：宿主 shell 不可用）。
  const host = makeHost(freshCwd(), 'sess-r21-s2', { shellFail: true })
  await host.tool('flowgate_start', { brief: '被拦下的门禁说清在等谁', preset: 'strict' })
  const doc = host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() })
  await tick()
  assert.equal((await host.act('doc', { decision: 'approve' })).status, 200)
  await doc
  assert.equal((await host.state()).stage, 'S2', '准备到 S2 失败')
  const submitted = await host.tool('flowgate_gate', {}, { wait: false })
  assert.equal(submitted.decision, 'needs-revision', '快照不完整必须被拦：' + JSON.stringify(submitted))
  const after = await host.state()
  assert.ok(after.gate?.blocked, 'S2 被拦下时 blocked 也要在：' + JSON.stringify(after.gate))
  assert.equal(after.gate.blocked.stage, 'S2', JSON.stringify(after.gate.blocked))
  assert.equal(after.gate.blocked.kind, 'dev-summary', JSON.stringify(after.gate.blocked))
  assert.equal(after.gate.pending, false, JSON.stringify(after.gate))
})

console.log('\n全部通过：' + passed + ' 项')
if (failures.length) {
  console.log('失败：' + failures.length + ' 项')
  for (const item of failures) console.log(' - ' + item.name + '：' + (item.error?.stack ?? item.error))
  process.exitCode = 1
}
