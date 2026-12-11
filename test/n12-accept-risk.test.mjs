import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { riskOverrideOf } from '../lib/decisions.js'
import { readEvents as readAudit } from '../lib/store.js'

// ---------------------------------------------------------------------------
// N12：产物被拦下之后，除了「推回去重提」，还得有一条能走下去的路（G49）。
//
// 以前的形态：交件被产物缺陷拦下 → 门禁不开 → 界面上只有「请评审补证据后重提」，
// 但用户手上的报告如果就是这么一份（比如某个角度确实核不动），流程只有两条结局：
// 一直等，或者退回开发重走一整轮 S3。这一组用例钉住修复后的五件事：
//   1) 被拦下时视图给出「带风险越过」的判定（allowed + 被越过的原因）；
//   2) accept-risk 能真的越过，被越过的角度在流程记录里留名；
//   3) 越过之后「被拦下」的记录消失，界面不再催重提；
//   4) 新产物被拦下时，旧的门禁请求必须收尾——不能同时「被拦下」又「门禁开着」；
//   5) 报告站得住时没有越出口，riskOverrideOf 也不会给出 allowed。
//
// 夹具是 n11-revision.test.mjs 那份的最小自包含副本：不 import 其它 test 文件的内部函数。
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
      return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        timeoutMs: spec.timeoutMs ?? 0,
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
      guard() {
        return () => {}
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
    decisions: [{ question: '这次要改到什么程度？', answer: '把产物被拦下之后的出口补齐' }],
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
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-n12-'))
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

const reviewFinding = (overrides = {}) => ({
  file: 'src/app.js', line: 1, kind: 'defect', severity: 'MINOR', ac: 'AC-1',
  summary: 'value 在失败路径不返回预期', evidence: 'value',
  repro: { when: '调用失败路径', expected: '返回 2', actual: '返回 1' },
  ...overrides,
})
// 未核实：evidence 指向目标文件里不存在的标识符，交件时就被拦下。
const unverifiedAngle = () => ({
  id: 'correctness',
  name: '正确性',
  verdict: 'advisory',
  findings: [reviewFinding({ evidence: 'nonexistent' })],
})
// 站得住的评审：evidence 对得上，交件能过、门禁能开。
const cleanAngle = () => ({
  id: 'correctness',
  name: '正确性',
  verdict: 'advisory',
  findings: [reviewFinding()],
})

const readEvents = (cwd) => readAudit(cwd).events
const hasEvent = (events, type, match = {}) => events.some((event) => {
  if (event?.type !== type) return false
  return Object.entries(match).every(([key, value]) => event?.detail?.[key] === value)
})

async function reachS3(host) {
  await host.tool('flowgate_start', { brief: '核对评审产物', preset: 'strict' })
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

// 到 S3 之后交一份「全未核实」的评审，返回被拦下之后的现场。
async function blockedAtS3(sessionId) {
  const host = makeHost(freshCwd(), sessionId)
  await reachS3(host)
  const review = await host.tool('flowgate_review', { angles: [unverifiedAngle()] }, { wait: false })
  const view = await host.state()
  return { host, review, view }
}

// ---------------------------------------------------------------------------

await check('被拦下时视图给出「带风险越过」的判定，原因照旧留着', async () => {
  const { view } = await blockedAtS3('sess-n12-override')
  const revision = view.artifactDefects
  assert.ok(revision, '被拦下后 view.artifactDefects 不能是 null：' + JSON.stringify(view.artifactDefects))
  const override = revision.override
  assert.ok(override, '被拦下时 view.artifactDefects.override 不能缺：' + JSON.stringify(revision))
  assert.equal(override.allowed, true, '未核实的报告应当可以带风险越过：' + JSON.stringify(override))
  assert.equal(override.reason, '', '能越过时不该有拒绝原因：' + JSON.stringify(override))
  assert.ok(Array.isArray(revision.items) && revision.items.length > 0, '被拦下的原因不能因为能越过就丢掉：' + JSON.stringify(revision.items))
  assert.equal(view.actions.acceptAdvisories.allowed, false, '证据缺陷不能使用建议接受')
  assert.equal(view.actions.passReview.allowed, false, '证据缺陷不能正常通过')
})

await check('accept-risk 越过：进入 S4，被越过的角度在流程记录里留名', async () => {
  const { host, view } = await blockedAtS3('sess-n12-accept')
  const reviewId = view.review?.id
  assert.ok(reviewId, '被拦下的评审报告应该已经落盘：' + JSON.stringify(view.review))
  const response = await host.act('gate', { decision: 'accept-risk', reviewId })
  assert.equal(response.status, 200, JSON.stringify(response.body))
  const after = await host.state()
  assert.equal(after.stage, 'S4', '越过之后要进入 S4：' + JSON.stringify(after.stage))
  const accepted = after.reviewOverrides
  assert.deepEqual(accepted, {
    by: 'risk', reviewId, version: view.review.snapshot.id, at: accepted.at,
    blocking: 0, unverifiedAngles: ['correctness'],
    unverifiedDefectIds: view.review.angles[0].findings.map(({ id }) => id),
    dropped: false, coverage: false, rejectedOnly: false,
    droppedAngles: [], coverageAngles: [], rejectedAngles: [], blockingFindingIds: [],
  })
  assert.ok(Number.isFinite(Date.parse(accepted.at)))
  assert.deepEqual(after.review.overrides, accepted)
  assert.deepEqual(after.stages.find(({ id }) => id === 'S3').reviewOverrides, accepted)
  assert.equal(Object.hasOwn(after.review, 'riskAcceptedUnverified'), false)
  assert.equal(after.artifactDefects ?? null, null, '越过之后不能再显示「被拦下」的记录：' + JSON.stringify(after.artifactDefects))
})

await check('越过写审计：gate.risk_accepted 带被越过的角度', async () => {
  const { host, view } = await blockedAtS3('sess-n12-audit')
  const response = await host.act('gate', { decision: 'accept-risk', reviewId: view.review.id })
  assert.equal(response.status, 200, JSON.stringify(response.body))
  const events = readEvents(host.cwd)
  const accepted = events.find((event) => event?.type === 'gate.risk_accepted')
  assert.ok(accepted, '审计流水要有 gate.risk_accepted：' + JSON.stringify(events.map((e) => e.type)))
  assert.equal(accepted.detail?.stage, 'S3', JSON.stringify(accepted.detail))
  const overrides = (await host.state()).reviewOverrides
  assert.deepEqual(accepted.detail.overrides, overrides)
  assert.deepEqual(overrides.unverifiedAngles, ['correctness'])
  assert.equal(Object.hasOwn(accepted.detail, 'overriddenUnverified'), false)
})

await check('新产物被拦下时旧门禁请求收尾：不能同时「被拦下」又「门禁开着」', async () => {
  const host = makeHost(freshCwd(), 'sess-n12-stale')
  await reachS3(host)
  const clean = await host.tool('flowgate_review', { angles: [cleanAngle()] }, { wait: false })
  assert.equal(clean.decision, 'submitted', '站得住的评审应当能交件：' + JSON.stringify(clean))
  const opened = await host.state()
  assert.equal(opened.gate?.pending, true, '交件成功后门禁要开：' + JSON.stringify(opened.gate))
  assert.ok(opened.gate?.request?.id, '开闸要留下请求记录：' + JSON.stringify(opened.gate))
  const blocked = await host.tool('flowgate_review', { angles: [unverifiedAngle()] }, { wait: false })
  assert.equal(blocked.decision, 'needs-revision', '第二份有缺陷的评审要被拦下：' + JSON.stringify(blocked))
  const after = await host.state()
  assert.equal(after.gate?.pending, false, '被拦下时门禁不能还开着：' + JSON.stringify(after.gate))
  assert.ok(after.gate?.request?.endedAt, '旧的门禁请求必须收尾（endedAt）：' + JSON.stringify(after.gate?.request))
  assert.equal(after.gate?.request?.endKind, 'blocked', '收尾原因要写明是被拦下：' + JSON.stringify(after.gate?.request))
  const events = readEvents(host.cwd)
  assert.ok(hasEvent(events, 'gate.interrupted', { stage: 'S3', endKind: 'blocked' }), '审计流水要记这次收尾：' + JSON.stringify(events.map((e) => e.type)))
})

await check('报告站得住时没有越出口：artifactDefects 为 null，门禁正常开着', async () => {
  const host = makeHost(freshCwd(), 'sess-n12-clean')
  await reachS3(host)
  const clean = await host.tool('flowgate_review', { angles: [cleanAngle()] }, { wait: false })
  assert.equal(clean.decision, 'submitted', JSON.stringify(clean))
  const view = await host.state()
  assert.equal(view.artifactDefects ?? null, null, '没有缺陷就不该有重提/越过的记录：' + JSON.stringify(view.artifactDefects))
  assert.equal(view.gate?.pending, true, '门禁要正常开着：' + JSON.stringify(view.gate))
  assert.equal(view.actions.acceptAdvisories.allowed, true, view.actions.acceptAdvisories.reason)
  assert.equal(view.actions.acceptRisk.allowed, false, '已核实的非阻塞建议没有需要越过的风险')
  const pass = view.actions.passReview
  assert.equal(pass.allowed, true, pass.reason)
  const result = await host.act(pass.action, pass.payload)
  assert.equal(result.status, 200, JSON.stringify(result.body))
  const after = await host.state()
  assert.equal(after.stage, 'S4')
  assert.equal(after.reviewOverrides, null)
  assert.equal(after.review.overrides, null)
  assert.equal(after.stages.find(({ id }) => id === 'S3').reviewOverrides, null)
})

await check('riskOverrideOf 的边界：空流程 / 不在 S3 / 没有评审都不给出口', async () => {
  const nothing = riskOverrideOf(null)
  assert.equal(nothing.allowed, false, '空流程不能越过：' + JSON.stringify(nothing))
  assert.ok(String(nothing.reason ?? '').length > 0, '拒绝要给原因：' + JSON.stringify(nothing))
  assert.equal(riskOverrideOf({ stage: 'S2', review: { id: 'r1', blocking: 0, angles: [] } }).allowed, false, 'S2 没有评审门禁')
  assert.equal(riskOverrideOf({ stage: 'S3', review: null }).allowed, false, '没有评审报告时不能越过')
  const noCount = riskOverrideOf({ stage: 'S3', review: { id: 'r1', angles: [] } })
  assert.equal(noCount.allowed, false, '缺少阻塞计数时不能越过：' + JSON.stringify(noCount))
  assert.match(String(noCount.reason ?? ''), /阻塞计数/, JSON.stringify(noCount))
})

console.log('\n全部通过：' + passed + ' 项')
if (failures.length) {
  console.log('失败：' + failures.length + ' 项')
  for (const item of failures) console.log(' - ' + item.name + '：' + (item.error?.stack ?? item.error))
  process.exitCode = 1
}
