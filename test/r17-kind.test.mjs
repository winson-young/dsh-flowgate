import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { revisionActionText } from '../lib/decisions.js'

// ---------------------------------------------------------------------------
// R17：缺陷记录只用一个口径说产物种类，阶段交给 stage。
//
// 以前 view.artifactDefects 长这样：{ stage: 'S4', kind: 'gate', items: [...] }。
// kind 是门禁种类（交件时由 submitGate 传入），而界面与摘要要看的是「被拦下的
// 是哪一份产物」——同一个字段名同时表达两件事，于是判定只能写成
// `kind === 'test' || stage === 'S4'`：一处按种类、一处按阶段，两边迟早分叉。
//
// 现在 kind 只回答产物种类（dev-summary / review / test），stage 只回答阶段，
// 三条出路由 decisions.revisionActionText 一张表说清。
//
// 每一条用例都真跑链路（start → 交件 → 被拦），不构造快照。
// 夹具是 test/r16-citation.test.mjs 那份最小自包含副本。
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
    decisions: [{ question: '这次要改到什么程度？', answer: '核对被拦下的产物说清种类' }],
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

  return { tools, routes, shell, tool, request, state, act, cwd, followups }
}

function freshCwd() {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-r17-'))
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
  await host.tool('flowgate_start', { brief: '核对被拦下的产物说清种类', preset: 'strict' })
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

await check('R17：S4 被拦下时 kind 说 test、stage 说 S4', async () => {
  const host = makeHost(freshCwd(), 'sess-r17-s4')
  const view = await reachS4(host)
  const submitted = await host.tool('flowgate_test', {
    directions: passDirections(view),
    acceptance: acceptanceOf({ ...GOOD_CITATION, anchor: 'NOPE-ANCHOR' }),
  }, { wait: false })
  assert.equal(submitted.decision, 'needs-revision', JSON.stringify(submitted))
  const after = await host.state()
  const defects = after.artifactDefects
  assert.ok(defects, '被拦下后 view.artifactDefects 不能是 null：' + JSON.stringify(defects))
  assert.equal(defects.kind, 'test', 'S4 被拦下的产物是测试报告，kind 该说 test：' + JSON.stringify(defects))
  assert.equal(defects.stage, 'S4', '阶段由 stage 回答：' + JSON.stringify(defects))
  assert.match(String(submitted.message ?? ''), /请补齐测试证据后重提/, JSON.stringify(submitted.message))
  assert.doesNotMatch(String(submitted.message ?? ''), /请评审补证据后重提/, 'S4 不该念成评审的按钮：' + JSON.stringify(submitted.message))
  assert.match(await statusText(host), /请补齐测试证据后重提/, 'Agent 摘要里的按钮名也要跟着种类走')
})

await check('R17：S3 被拦下时 kind 说 review、stage 说 S3', async () => {
  const host = makeHost(freshCwd(), 'sess-r17-s3')
  await reachS3(host)
  const submitted = await host.tool('flowgate_review', { angles: [unverifiedAngle()] }, { wait: false })
  assert.equal(submitted.decision, 'needs-revision', '证据对不上的评审必须被拦：' + JSON.stringify(submitted))
  const after = await host.state()
  const defects = after.artifactDefects
  assert.ok(defects, '被拦下后 view.artifactDefects 不能是 null：' + JSON.stringify(defects))
  assert.equal(defects.kind, 'review', 'S3 被拦下的产物是评审报告，kind 该说 review：' + JSON.stringify(defects))
  assert.equal(defects.stage, 'S3', JSON.stringify(defects))
  assert.match(String(submitted.message ?? ''), /请评审补证据后重提/, JSON.stringify(submitted.message))
  assert.doesNotMatch(String(submitted.message ?? ''), /请补齐测试证据后重提/, 'S3 不该念成测试的按钮：' + JSON.stringify(submitted.message))
  assert.match(await statusText(host), /请评审补证据后重提/, 'Agent 摘要里的按钮名也要跟着种类走')
})

await check('R17：S2 被拦下时 kind 说 dev-summary、stage 说 S2', async () => {
  // 开发摘要的缺陷来自快照：变更采集失败，快照就不完整（真实路径：宿主 shell 不可用，
  // 回落去跑 git 也失败）。沙箱里 shell 被拒就是这个形态，不是构造出来的边角。
  const host = makeHost(freshCwd(), 'sess-r17-s2', { shellFail: true })
  await host.tool('flowgate_start', { brief: '核对被拦下的产物说清种类', preset: 'strict' })
  const doc = host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() })
  await tick()
  assert.equal((await host.act('doc', { decision: 'approve' })).status, 200)
  await doc
  assert.equal((await host.state()).stage, 'S2', '准备到 S2 失败')
  const submitted = await host.tool('flowgate_gate', {}, { wait: false })
  assert.equal(submitted.decision, 'needs-revision', '快照不完整必须被拦：' + JSON.stringify(submitted))
  const after = await host.state()
  const defects = after.artifactDefects
  assert.ok(defects, '被拦下后 view.artifactDefects 不能是 null：' + JSON.stringify(defects))
  assert.equal(defects.kind, 'dev-summary', 'S2 被拦下的产物是开发交付，kind 该说 dev-summary：' + JSON.stringify(defects))
  assert.equal(defects.stage, 'S2', JSON.stringify(defects))
  assert.match(String(submitted.message ?? ''), /补齐开发交付后重新交件/, JSON.stringify(submitted.message))
  assert.doesNotMatch(String(submitted.message ?? ''), /请评审补证据后重提/, 'S2 不该念成评审的按钮：' + JSON.stringify(submitted.message))
  assert.match(await statusText(host), /补齐开发交付后重新交件/, 'Agent 摘要里的出路也要跟着种类走')
})

await check('R17：三个阶段的 kind 都不再是门禁种类 gate', async () => {
  // 同一字段以前装的是门禁种类，S3/S4 都会读到 'gate'；那是「一个字段两件事」的现场。
  const host = makeHost(freshCwd(), 'sess-r17-notgate')
  const view = await reachS4(host)
  await host.tool('flowgate_test', {
    directions: passDirections(view),
    acceptance: acceptanceOf({ ...GOOD_CITATION, anchor: 'NOPE-ANCHOR' }),
  }, { wait: false })
  const defects = (await host.state()).artifactDefects
  assert.notEqual(defects.kind, 'gate', 'kind 不该再装门禁种类：' + JSON.stringify(defects))
  assert.ok(['dev-summary', 'review', 'test', 'doc'].includes(defects.kind), 'kind 只能是产物种类：' + JSON.stringify(defects))
})

await check('R17：revisionActionText 一张表说清三条出路', async () => {
  assert.equal(revisionActionText('test'), '请补齐测试证据后重提')
  assert.equal(revisionActionText('dev-summary'), '补齐开发交付后重新交件')
  assert.equal(revisionActionText('review'), '请评审补证据后重提')
  // 老记录或未知值退回评审文案：它是最常见的被拦产物，且不会说出一个不存在的按钮。
  assert.equal(revisionActionText(undefined), '请评审补证据后重提')
  assert.equal(revisionActionText('gate'), '请评审补证据后重提')
})

console.log('\n全部通过：' + passed + ' 项')
if (failures.length) {
  console.log('失败：' + failures.length + ' 项')
  for (const item of failures) console.log(' - ' + item.name + '：' + (item.error?.stack ?? item.error))
  process.exitCode = 1
}
