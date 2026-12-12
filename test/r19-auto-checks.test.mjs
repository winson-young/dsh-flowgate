import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { autoPassChecks } from '../lib/flow.js'
import { appendEventRecord, readEvents, recordEvent } from '../lib/store.js'
import { getService } from '../lib/service.js'

// ---------------------------------------------------------------------------
// R19：自动放行留下逐条判据。
//
// 以前 view.autoPassed[stage] 只有 { at, round, snapshot }。快照回答的是
// 「按哪份代码放行的」，不回答「凭什么放行」——四关的 snapshot 还是同一个哈希，
// 事后读起来等于一句「系统看过」。判据本身一直都在（gateBlockers / 验收账本），
// 只是没人把它写下来。
//
// 这里验三件事：
// 1. 四关自动放行后，每关都带一组能对上具体检查的 checks；
// 2. 事件里的 checks 与 state 里的一致（重启后还能复盘）；
// 3. 判据做坏（引用对不上）时不再自动放行——checks 不是事后补的说明，是当时真核过的。
//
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
      if (name === 'agents') return { get: () => ({ followup: () => Promise.resolve() }) }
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
    decisions: [{ question: '这次要改到什么程度？', answer: '让自动放行留下判据' }],
    assumptions: [],
    open_questions: [],
  }
  const tool = (name, args, opts = {}) => {
    const definition = tools.get(name)
    assert.ok(definition, '工具未注册：' + name)
    const prepared = name === 'flowgate_doc' ? { ...GRILL, ...args } : args
    return Promise.resolve(definition.execute(prepared, execOf(name, prepared, opts.signal)))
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
  const read = (file) => guard(execOf('read', { file_path: file }))

  return { tools, routes, shell, tool, request, state, act, read, cwd, sessionId }
}

function freshCwd() {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-r19-'))
  mkdirSync(join(dir, 'src'), { recursive: true })
  mkdirSync(join(dir, 'test'), { recursive: true })
  writeFileSync(join(dir, 'src', 'app.js'), 'export const value = 1\n')
  writeFileSync(join(dir, 'test', 'app.test.mjs'), "import assert from 'node:assert/strict'\nassert.equal(1, 1)\n")
  // 自动通过现在会先确认「仓里读得出工程配置」：没有 package.json 时命令可行性那一层整个没判，
  // 判据会把这条流程拦在 S1（见 lib/flow.js 的 judgmentGaps）。
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'r19-fixture', scripts: { test: 'node --test test/app.test.mjs' } }, null, 2) + '\n')
  return dir
}

const cleanScope = (over = {}) => ({
  files_expected_to_change: ['src/app.js', 'test/app.test.mjs'],
  commands: ['node --test test/app.test.mjs'],
  command_sources: [{ command: 'node --test test/app.test.mjs', from: 'package.json:scripts.test' }],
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

/** fast 档一路走到底：四关都由系统放行，用户一次都没点过按钮。 */
async function runFast(host, { testOver = {} } = {}) {
  const started = await host.tool('flowgate_start', { brief: '让自动放行留下判据', preset: 'fast' })
  assert.equal(started.preset, 'fast')
  const doc = await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() })
  assert.equal(doc.decision, 'approve', 'S1 应当自动冻结：' + JSON.stringify(doc))
  const dev = await host.tool('flowgate_gate', { summary: '开发完成' })
  assert.equal(dev.decision, 'pass', 'S2 应当自动放行：' + JSON.stringify(dev))
  const review = await host.tool('flowgate_review', { angles: [cleanAngle()] })
  assert.equal(review.decision, 'pass', 'S3 应当自动放行：' + JSON.stringify(review))
  const view = await host.state()
  assert.equal(view.stage, 'S4', '准备到 S4 失败：' + JSON.stringify(view.stage))
  // S4 的自动放行现在要求「系统真采到过这条命令的执行输出」（judgmentGaps）。这个夹具有自己的
  // shell，不经过守卫，也就没有 shell.result；补一条同样的记录，模拟一次走插件 shell 的执行。
  const live = getService()?.flows?.get(host.sessionId)
  assert.ok(live, '拿不到当前流程：夹具无法补模拟执行记录')
  const shellRecord = recordEvent(live, 'shell.result', {
    command: 'node --test test/app.test.mjs',
    dir: '.',
    exitCode: 0,
    timedOut: false,
    aborted: false,
    truncated: false,
    assertions: { passed: 1, failed: 0 },
  })
  appendEventRecord(host.cwd, live, shellRecord)
  const test = await host.tool('flowgate_test', {
    directions: passDirections(view),
    acceptance: acceptanceOf(GOOD_CITATION),
    ...testOver,
  })
  return { started, doc, dev, review, test }
}

// ---------------------------------------------------------------------------

await check('R19：四关自动放行后每关都带逐条判据', async () => {
  const host = makeHost(freshCwd(), 'sess-r19-checks')
  const { doc, dev, review, test } = await runFast(host)
  assert.equal(test.decision, 'pass', 'S4 应当自动放行：' + JSON.stringify(test))
  const view = await host.state()
  assert.equal(view.finished, true, '四关放行后流程应当结项')
  const autoPassed = view.autoPassed ?? {}
  for (const stage of ['S1', 'S2', 'S3', 'S4']) {
    const entry = autoPassed[stage]
    assert.ok(entry, stage + ' 应当留下自动放行记录：' + JSON.stringify(autoPassed))
    assert.ok(Array.isArray(entry.checks) && entry.checks.length > 0, stage + ' 的判据不能是空的：' + JSON.stringify(entry))
    for (const line of entry.checks) assert.equal(typeof line, 'string')
  }
  // 每条都要对上当时真核过的东西，而不是「系统看过」这类自述。
  assert.ok(autoPassed.S1.checks.some((line) => line.includes('AC-1') && line.includes('单元测试')), JSON.stringify(autoPassed.S1.checks))
  assert.ok(autoPassed.S1.checks.some((line) => line.includes('src/app.js')), JSON.stringify(autoPassed.S1.checks))
  assert.ok(autoPassed.S2.checks.some((line) => line.includes('开发快照完整')), JSON.stringify(autoPassed.S2.checks))
  assert.ok(autoPassed.S3.checks.some((line) => line.includes('正确性') || line.includes('角度')), JSON.stringify(autoPassed.S3.checks))
  assert.ok(autoPassed.S3.checks.some((line) => line === '评审期间记录 0 次文件读取'), JSON.stringify(autoPassed.S3.checks))
  assert.ok(autoPassed.S4.checks.some((line) => line.includes('AC-1') && line.includes('src/app.js:1') && line.includes('export const value = 1')), JSON.stringify(autoPassed.S4.checks))
  assert.ok(autoPassed.S4.checks.some((line) => line.includes('退出码 0')), JSON.stringify(autoPassed.S4.checks))
  // 交件那一刻就把判据念给 Agent，不必等它事后翻记录。
  assert.match(String(doc.message ?? ''), /判据是/, JSON.stringify(doc.message))
  assert.match(String(dev.message ?? ''), /判据是/, JSON.stringify(dev.message))
  assert.match(String(review.message ?? ''), /判据是/, JSON.stringify(review.message))
  assert.match(String(test.message ?? ''), /判据是/, JSON.stringify(test.message))
})

await check('R19：事件里的判据与视图里的一致', async () => {
  const host = makeHost(freshCwd(), 'sess-r19-events')
  await runFast(host)
  const view = await host.state()
  const events = readEvents(view.cwd ?? host.cwd).events.filter((event) => event.type === 'gate.auto_passed')
  assert.equal(events.length, 4, '四关各留一条事件：' + JSON.stringify(events.map((event) => event.detail)))
  for (const event of events) {
    const stage = event.detail?.stage
    assert.ok(Array.isArray(event.detail?.checks), stage + ' 的事件要带判据：' + JSON.stringify(event.detail))
    assert.deepEqual(event.detail.checks, view.autoPassed[stage].checks, stage + ' 的事件与视图要一致')
  }
})

await check('R19：判据做坏时不再自动放行', async () => {
  const host = makeHost(freshCwd(), 'sess-r19-broken')
  const { test } = await runFast(host, {
    testOver: { acceptance: acceptanceOf({ ...GOOD_CITATION, anchor: 'NOPE-ANCHOR' }) },
  })
  assert.equal(test.decision, 'needs-revision', '引用对不上就不该自动放行：' + JSON.stringify(test))
  const view = await host.state()
  assert.ok(!view.autoPassed?.S4, '被拦下的这一关不能留下自动放行记录：' + JSON.stringify(view.autoPassed?.S4))
  assert.equal(view.stage, 'S4', '流程停在被拦下的这一关')
  assert.ok(Array.isArray(view.artifactDefects?.items) && view.artifactDefects.items.length > 0, '要说清被拦下的原因')
  assert.match(String(view.artifactDefects.items[0]), /引用|anchor|找不到/, JSON.stringify(view.artifactDefects.items))
})

await check('FG-08 纯人工验收在 S1 自动冻结，S4 要求可核对的证据和用户签收', async () => {
  const host = makeHost(freshCwd(), 'sess-r19-manual-acceptance')
  await host.tool('flowgate_start', { brief: '人工核验模块的导出值', preset: 'fast' })
  const scope = cleanScope({
    files_expected_to_change: ['src/app.js'],
    commands: [],
    command_sources: [],
    acceptance_criteria: [{
      id: 'AC-1', when: '人工打开模块', then: '导出值为 1',
      verification: { method: 'manual', procedure: '打开 src/app.js 核对导出值', files: ['src/app.js'] },
    }],
  })
  const doc = await host.tool('flowgate_doc', { restatement: '人工核验导出值为 1', scope })
  assert.equal(doc.decision, 'approve', JSON.stringify(doc))
  assert.equal(doc.autoPassed, true)
  const s1 = (await host.state()).autoPassed?.S1
  assert.ok(s1?.checks.some((line) => line.includes('AC-1') && line.includes('人工核验')), JSON.stringify(s1))
  assert.ok(s1.checks.every((line) => !line.includes('没有全部落在人工核验上')), JSON.stringify(s1))
  assert.equal((await host.tool('flowgate_gate', { summary: '开发完成' })).decision, 'pass')
  assert.equal((await host.tool('flowgate_review', { angles: [cleanAngle()] })).decision, 'pass')
  const view = await host.state()
  assert.equal(view.stage, 'S4')
  const directions = passDirections(view)
  const missing = await host.tool('flowgate_test', {
    directions,
    acceptance: [{ ac: 'AC-1', method: 'manual', status: 'pass' }],
  })
  assert.equal(missing.decision, 'needs-revision', JSON.stringify(missing))
  assert.match(JSON.stringify(missing.revisions), /AC-1.*citations/)
  const blocked = await host.state()
  assert.equal(blocked.stage, 'S4')
  assert.equal(blocked.finished, false)
  assert.ok(!blocked.autoPassed?.S4)
  assert.equal(blocked.manualSignoffTicket, undefined)

  const verified = await host.tool('flowgate_test', {
    directions,
    acceptance: [{ ac: 'AC-1', method: 'manual', status: 'pass', citations: [GOOD_CITATION] }],
  })
  assert.equal(verified.decision, 'halt', JSON.stringify(verified))
  assert.equal(verified.waitReason, 'auto-blocked')
  assert.match(verified.blockers.join('\n'), /人工核验.*确认/)
  const waiting = await host.state()
  assert.equal(waiting.stage, 'S4')
  assert.equal(waiting.finished, false)
  assert.equal(waiting.gate.pending, true)
  assert.equal(waiting.autoPassed?.S4, undefined)
  assert.ok(waiting.manualSignoffTicket)
  assert.ok(verified.gateId)
  assert.equal(waiting.gate.request.id, verified.gateId)
  const manualAcs = ['AC-1']
  assert.deepEqual(waiting.closureDecision.unsignedManual, manualAcs)
  assert.deepEqual(waiting.evidenceState.map(({ status }) => status), ['unsigned'])

  const signed = await host.act('gate', {
    decision: 'pass', gateId: waiting.gate.request.id, testId: waiting.test.id,
    manualSignoffTicket: waiting.manualSignoffTicket, manualAcs,
  })
  assert.equal(signed.status, 200, JSON.stringify(signed.body))
  const finished = await host.state()
  assert.equal(finished.finished, true)
  assert.equal(finished.closure.kind, 'passed')
  assert.equal(finished.autoPassed?.S4, undefined)
  assert.deepEqual(finished.acceptanceDecision.manualSignoff.acs, manualAcs)
  assert.deepEqual(finished.evidenceState.map(({ status }) => status), ['verified'])
})

await check('R19：autoPassChecks 不臆造判据，阶段没有账本就返回空', async () => {
  const host = makeHost(freshCwd(), 'sess-r19-empty')
  await host.tool('flowgate_start', { brief: '让自动放行留下判据', preset: 'fast' })
  const view = await host.state()
  // 刚开流程时 S3/S4 还没有任何产物：宁可返回空数组，也不要编一条「已检查」。
  assert.deepEqual(autoPassChecks({ cwd: view.cwd, scopeCycle: {}, stages: {} }, 'S3'), [])
  assert.deepEqual(autoPassChecks({ cwd: view.cwd, scopeCycle: {}, stages: {} }, 'S4'), [])
  assert.deepEqual(autoPassChecks({ cwd: view.cwd, scopeCycle: {} }, 'S1'), [])
})

await check('R19：验收要求填错位置或缺必填项时不会进入开发', async () => {
  const host = makeHost(freshCwd(), 'sess-r19-scope-gap')
  await host.tool('flowgate_start', { brief: '开始开发前的验收检查', preset: 'fast' })
  // 1) 验收标准没写验证方式：S4 不知道该交什么证据，提交当场退回。
  const receipt1 = await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope({ acceptance_criteria: [{ id: 'AC-1', when: '改完', then: '通过', verification: { procedure: '跑一遍' } }] }) })
  assert.equal(receipt1.decision, 'needs-revision')
  assert.match(receipt1.message, /verification\.method/)
  const blocked = await host.state()
  assert.equal(blocked.stage, 'S1', '被退回时不能进入开发：' + JSON.stringify(blocked.stage))
  assert.ok(blocked.doc?.docBlocked, '输出区要留下这次被拦下的原因：' + JSON.stringify(blocked.doc))
  assert.match(JSON.stringify(blocked.doc.docBlocked), /AC-1/, '要逐条点名是哪一条：' + JSON.stringify(blocked.doc.docBlocked))
  // 2) 验收要求写在功能描述里、清单却是空的：这是填错了位置，不是「没有验收项」。
  const receipt2 = await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope({ acceptance_criteria: [], features: [{ id: 'scope-check', what: '开始开发前的检查会指出填错的位置', done_when: 'AC-1 通过才算完' }] }) })
  assert.equal(receipt2.decision, 'needs-revision')
  assert.match(receipt2.message, /acceptance_criteria/)
  // 3) 一条验收标准都没有、也没写不需要的理由：空白清单不许放行。
  const receipt3 = await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope({ acceptance_criteria: [], features: [] }) })
  assert.equal(receipt3.decision, 'needs-revision')
  assert.match(receipt3.message, /out_of_scope_explicitly/)
  const view = await host.state()
  assert.equal(view.stage, 'S1', '三次被退回后仍停在需求分析')
  assert.ok(!view.doc?.html, '被退回的需求说明不能留下确认文档：' + JSON.stringify(view.doc))
})

await check('R19：写明不需要验收项时放行，确认文档显示理由', async () => {
  const host = makeHost(freshCwd(), 'sess-r19-no-ac')
  await host.tool('flowgate_start', { brief: '不需要验收项的任务', preset: 'fast' })
  const reason = '这次只调整注释，没有可执行的行为变化。'
  const scope = cleanScope({
    commands: [],
    command_sources: [],
    acceptance_criteria: [],
    features: [],
    out_of_scope_explicitly: ['不需要验收项：' + reason],
  })
  const doc = await host.tool('flowgate_doc', { html: '<p>需求</p>', scope })
  assert.equal(doc.decision, 'approve', 'S1 应当放行：' + JSON.stringify(doc))
  const view = await host.state()
  assert.ok(String(view.doc?.html ?? '').includes(reason), '确认文档要显示这条理由：' + String(view.doc?.html ?? '').slice(0, 400))
})

console.log('\n全部通过：' + passed + ' 项')
if (failures.length) {
  console.log('失败：' + failures.length + ' 项')
  for (const item of failures) console.log(' - ' + item.name + '：' + (item.error?.stack ?? item.error))
  process.exitCode = 1
}
