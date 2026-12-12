import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { apply } from '../lib/index.js'
import { checkToolOutput, checkToolSchemas, checkValue } from '../scripts/verify-tool-schema.mjs'

// ---------------------------------------------------------------------------
// FG-E08：halt 回执的字段必须成套出现，且 review / test 真的能返回它。
//
// 守两条不变量：
//
// (1) 静态契约：插件注册的每个门禁工具，只要 output.schema 声明了 halt 回执
//     五个字段（blockers / waitReason / willWake / nextSteps / gateId）中的
//     任意一个，就必须五个全部声明；flowgate_review 与 flowgate_test 的
//     nextSteps 描述还必须与 flowgate_gate 逐字一致（含「同序同长」）。
//
// (2) 真实回执：自动门禁模式下，S3 交一份带阻塞发现的评审、S4 交一份带
//     失败测试点且 AC 未覆盖的测试报告，两个工具都必须返回真正的
//     decision=halt / waitReason=auto-blocked，并且 nextSteps 是数组、
//     与 blockers 同序同长、每条非空，整份回执可 JSON 往返。
//
// 为什么这两条能抓住 FG-17：运行时 lib/decisions.js 的自动拦截分支会返回
// nextSteps，但旧 schema 没声明它，宿主 additionalProperties:false 就把整份
// 回执拒掉——副作用已经发生，Agent 却只看到 invalid output。静态那条会在
// 「声明了 blockers/waitReason 却漏 nextSteps」时直接红；真实回执那条用真调
// 工具拿到的对象断言，避免只测纯函数 payload、漏掉交件这一层。
//
// 说明：flowgate_ask 的 waitReason 表示「追问等待超时」，它不是门禁 halt
// 回执，故按工具名显式豁免；其余任何工具只要声明了这五个字段中的任意一个，
// 就必须五个齐全。
// ---------------------------------------------------------------------------

const HALT_FIELDS = ['blockers', 'waitReason', 'willWake', 'nextSteps', 'gateId']

// 追问等待是另一套语义：flowgate_ask 的 waitReason 说的是「等用户回答超时」，
// 不是门禁自动拦截。它的输出里也没有 decision，混进门禁回执只会制造假阳性。
const NOT_A_GATE_HALT_RECEIPT = new Set(['flowgate_ask'])

/**
 * 只实现注册阶段真正用到的 ctx 成员，收集插件注册的全部工具定义。
 * 做法与 scripts/verify-tool-schema.mjs 的 collectRegistrations 一致：
 * 注册本身不执行工具，给一个最小 scoped 就能拿到完整目录。
 */
function collectTools() {
  const tools = new Map()
  const scoped = {
    effect(fn) {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    on() {
      return () => {}
    },
    get() {
      return undefined
    },
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => {}
      },
      guard() {
        return () => {}
      },
    },
    connection: {
      fetch: {
        register() {
          return () => {}
        },
      },
    },
  }
  apply({
    inject(_services, callback) {
      callback(scoped)
    },
    effect(fn) {
      return scoped.effect(fn)
    },
    on() {
      return () => {}
    },
    get() {
      return undefined
    },
  })
  return tools
}

test('G79 状态诊断明细允许附加字段且保留核心约束', () => {
  const definition = collectTools().get('flowgate_status')
  const health = definition.output.schema.properties.health
  const diagnostics = health.properties.loadProblems.items
  const item = { file: 'f_fixture', reason: 'bad-json', message: '记录不可解析', detail: { offset: 3 } }
  assert.deepEqual(checkValue(diagnostics, item), [])
  assert.deepEqual(checkValue(diagnostics, { ...item, from: '3' }), ['"value.from" must be a number'])
  for (const key of ['file', 'reason', 'message']) {
    const missing = { ...item }
    delete missing[key]
    assert.deepEqual(checkValue(diagnostics, missing), ['"value.' + key + '" is required'])
  }
  assert.equal(health.additionalProperties, false)
  assert.equal(definition.output.schema.additionalProperties, false)
  assert.deepEqual(checkToolSchemas([definition]), [])
  const closed = { ...diagnostics, additionalProperties: false }
  const loadProblems = { ...health.properties.loadProblems, items: closed }
  const closedHealth = { ...health, properties: { ...health.properties, loadProblems } }
  const schema = { ...definition.output.schema, properties: { ...definition.output.schema.properties, health: closedHealth } }
  assert.match(checkToolSchemas([{ ...definition, output: { ...definition.output, schema } }]).join('\n'), /loadProblems\.items\.additionalProperties.*G79/u)
})

test('静态契约：声明了 halt 回执字段的工具必须五个字段齐全', () => {
  const tools = collectTools()
  assert.ok(tools.size >= 10, '只收集到 ' + tools.size + ' 个工具，注册路径可能变了')

  const haltTools = [...tools.values()].filter((definition) => {
    if (NOT_A_GATE_HALT_RECEIPT.has(definition.name)) return false
    const properties = definition?.output?.schema?.properties ?? {}
    return HALT_FIELDS.some((field) => Object.hasOwn(properties, field))
  })
  // 门禁入口有 doc / gate / review / test / review_run / test_run / wait。
  // 数量下界只是防止收集器静默失灵；真正的断言在下面逐工具做。
  assert.ok(haltTools.length >= 6, 'halt 回执工具只剩 ' + haltTools.length + ' 个')

  for (const definition of haltTools) {
    const properties = definition.output.schema.properties
    const missing = HALT_FIELDS.filter((field) => !Object.hasOwn(properties, field))
    assert.deepEqual(missing, [], definition.name + ' 声明了 halt 回执，却漏了：' + missing.join(', '))

    // 字段存在还不够：回执里这两个字段实际是 string[]，类型也必须对得上。
    for (const field of ['blockers', 'nextSteps']) {
      assert.equal(properties[field]?.type, 'array', definition.name + '.' + field + ' 必须是数组')
      assert.equal(properties[field]?.items?.type, 'string', definition.name + '.' + field + ' 的元素必须是字符串')
    }
  }
})

test('静态契约：review / test 的 nextSteps 就是 gate 那一份，不是各写各的', () => {
  const tools = collectTools()
  const gate = tools.get('flowgate_gate')
  assert.ok(gate, 'flowgate_gate 未注册')
  const gateNextSteps = gate.output.schema.properties.nextSteps
  assert.ok(gateNextSteps, 'flowgate_gate 必须声明 nextSteps')

  for (const name of ['flowgate_review', 'flowgate_test']) {
    const definition = tools.get(name)
    assert.ok(definition, name + ' 未注册')
    const properties = definition.output.schema.properties
    assert.ok(Object.hasOwn(properties, 'nextSteps'), name + ' 的 output.schema 没声明 nextSteps（FG-17 回归）')
    // 逐字比较而不是只比较「有没有」：HTML 与文案抄一份就不会漂移；哪天有人
    // 把它改回各写各的，这里会立刻看到两份描述开始分叉。
    assert.equal(properties.nextSteps.description, gateNextSteps.description, name + ' 的 nextSteps 描述必须与 flowgate_gate 逐字一致')
    assert.match(properties.nextSteps.description, /同序同长/u, name + ' 的 nextSteps 描述必须说清与 blockers 同序同长')
  }
})

// ---------------------------------------------------------------------------
// 宿主夹具：会话、shell、路由与工具注册。只搭到能真实走完 S1/S2 的程度。
// ---------------------------------------------------------------------------

function freshCwd() {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-e08-'))
  mkdirSync(join(dir, 'src'), { recursive: true })
  mkdirSync(join(dir, 'test'), { recursive: true })
  writeFileSync(join(dir, 'src', 'app.js'), 'export const value = 1\n')
  writeFileSync(join(dir, 'test', 'app.test.mjs'), "import assert from 'node:assert/strict'\nassert.equal(1, 1)\n")
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'e08-fixture', scripts: { test: 'node --test test/app.test.mjs' } }, null, 2) + '\n')
  return dir
}

const cleanScope = () => ({
  files_expected_to_change: ['src/app.js', 'test/app.test.mjs'],
  commands: ['node --test test/app.test.mjs'],
  command_sources: [{ command: 'node --test test/app.test.mjs', from: 'package.json scripts.test' }],
  features: [{ id: 'F-1', what: '把要求落地', done_when: '验收标准通过' }],
  out_of_scope_explicitly: [],
  acceptance_criteria: [{
    id: 'AC-1',
    when: '改完 src/app.js',
    then: 'node --test 通过',
    verification: { method: 'unit', procedure: '跑 node --test test/app.test.mjs', commands: ['node --test test/app.test.mjs'] },
  }],
})

const GRILL = {
  decisions: [{ question: '这次要改到什么程度？', answer: '只验证 halt 回执形状' }],
  assumptions: [],
  open_questions: [],
}

const CLEAN_GIT = ' M src/app.js\n---numstat---\n1\t0\tsrc/app.js\n'

function makeHost(cwd, sessionId) {
  const tools = new Map()
  const routes = new Map()
  const session = { header: { id: sessionId, cwd } }
  let guard
  const shell = {
    resolve: (request) => ({ ...request, resolved: true }),
    async run() {
      return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        timeoutMs: 0,
        stdout: { text: CLEAN_GIT, truncated: false },
        stderr: { text: '', truncated: false },
      }
    },
  }
  const scoped = {
    effect(fn) { return fn() },
    on() { return () => {} },
    get(name) {
      if (name === 'sessions') return { get: () => session }
      if (name === 'agents') return { get: () => ({ followup: () => {} }) }
      if (name === 'shell') return shell
      return undefined
    },
    tools: {
      guard(check) { guard = check; return () => { guard = undefined } },
      register(tool) { tools.set(tool.name, tool); return () => {} },
    },
    connection: { fetch: { register(route) { routes.set(route.path, route); return () => {} } } },
  }
  apply({ inject: (_names, callback) => callback(scoped) })
  const execOf = (name, args = {}) => ({ name, arguments: args, agent: { session } })
  const execute = (name, args = {}) => {
    const tool = tools.get(name)
    assert.ok(tool, '工具未注册：' + name)
    return tool.execute(args, execOf(name, args))
  }
  const request = async (path, body) => {
    const spec = routes.get(path.split('?')[0])
    assert.ok(spec, '路由未注册：' + path)
    const init = body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }
    const response = await spec.fetch(new Request('http://host' + path, init))
    return { status: response.status, body: await response.json() }
  }
  const state = async () => (await request('/api/flowgate/state?sessionId=' + sessionId)).body
  const action = (kind, payload) => request('/api/flowgate/action', { sessionId, action: kind, payload })
  const definition = (name) => tools.get(name)
  const commandDenial = (command) => guard(execOf('bash', { command }))
  return { cwd, sessionId, tool: execute, state, action, definition, commandDenial }
}

/** 一段会自动冻结、自动放行开发摘要的前置流程，终点是 S3。 */
async function reachS3Auto(host, label, scope = cleanScope()) {
  const started = await host.tool('flowgate_start', { brief: '验证 ' + label + ' 自动拦截回执', preset: 'fast' })
  assert.equal(started.preset, 'fast')
  assert.equal((await host.action('setGateMode', { mode: 'auto' })).status, 200)
  const doc = await host.tool('flowgate_doc', { html: '<p>需求</p>', scope, ...GRILL })
  assert.equal(doc.decision, 'approve', 'S1 应当自动冻结：' + JSON.stringify(doc))
  const dev = await host.tool('flowgate_gate', { summary: '开发完成' })
  assert.equal(dev.decision, 'pass', 'S2 应当自动放行：' + JSON.stringify(dev))
  const view = await host.state()
  assert.equal(view.stage, 'S3', '准备到 S3 失败：' + JSON.stringify(view.stage))
  return view
}

/** 干净评审过 S3，终点是 S4。 */
async function reachS4Auto(host, label, scope) {
  await reachS3Auto(host, label, scope)
  const review = await host.tool('flowgate_review', { angles: [cleanAngle()] })
  assert.equal(review.decision, 'pass', 'S3 应当自动放行：' + JSON.stringify(review))
  const view = await host.state()
  assert.equal(view.stage, 'S4', '准备到 S4 失败：' + JSON.stringify(view.stage))
  return view
}

/** 真正会进重做清单的发现：AC-1 已冻结、文件在 scope 内、MAJOR 且证据站得住。 */
const blockingAngle = () => ({
  id: 'correctness',
  name: '正确性',
  verdict: 'blocking',
  findings: [{
    file: 'src/app.js', line: 1, kind: 'defect', severity: 'MAJOR', ac: 'AC-1',
    summary: 'value 在失败路径不返回预期', evidence: 'value',
    repro: { when: '调用失败路径', expected: '返回 2', actual: '返回 1' },
    counter: {
      attempt: '先试着反驳自己：第 1 行确实有 value，也许只是测试没覆盖到失败路径；但提交的 repro 给出了相反的实际结果，反驳不成立。',
      survived: true,
    },
  }],
})

/** 不会阻塞的发现：MINOR 只作建议，让 S3 自动放行到 S4。 */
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

/** S4 方向：第一条测试点判 fail，其余 pass；fail 是这一关自动拦截的事实依据。 */
function failFirstDirection(view) {
  const plan = Array.isArray(view.directions) ? view.directions : []
  assert.ok(plan.length > 0, 'S4 应当有验收方向：' + JSON.stringify(view.directions))
  let failed = false
  return plan.map(({ id, name, pointPlan }) => ({
    id,
    name,
    points: pointPlan.map((point) => {
      if (failed) return { ...point, result: 'pass' }
      failed = true
      return { ...point, result: 'fail', detail: '独立复跑失败：实际返回 1，预期返回 2' }
    }),
  }))
}

function assertAutoBlockedHalt(receipt, label, definition) {
  assert.equal(receipt.decision, 'halt', label + ' 应当返回 halt：' + JSON.stringify(receipt))
  assert.equal(receipt.waitReason, 'auto-blocked', label + ' 的 waitReason：' + JSON.stringify(receipt))
  assert.ok(Array.isArray(receipt.blockers) && receipt.blockers.length > 0, label + ' 应当给出至少一条 blocker：' + JSON.stringify(receipt))
  assert.ok(Array.isArray(receipt.nextSteps), label + ' 的 nextSteps 必须是数组：' + JSON.stringify(receipt))
  assert.equal(receipt.nextSteps.length, receipt.blockers.length, label + ' 的 nextSteps 必须与 blockers 同序同长')
  receipt.nextSteps.forEach((step, index) => {
    assert.equal(typeof step, 'string', label + ' nextSteps[' + index + '] 必须是字符串')
    assert.ok(step.length > 0, label + ' nextSteps[' + index + '] 不能为空')
  })
  // 宿主按 JSON 校验 output：回执必须能原样往返。旧 schema 的 additionalProperties:false
  // 会把多出来的 nextSteps 拒掉，这条断言把「运行时确实带了这个字段」钉在真实对象上。
  assert.deepEqual(JSON.parse(JSON.stringify(receipt)), receipt, label + ' 的 halt 回执必须可 JSON 往返')
  // 用项目里与宿主同形的 output 校验器再跑一次：旧 schema 没声明 nextSteps，
  // 这一步会得到 "value.nextSteps" is not allowed——那正是 FG-17 的 invalid output。
  const violations = checkToolOutput(definition, receipt)
  assert.deepEqual(violations, [], label + ' 的回执必须通过 output.schema 校验：' + violations.join('；'))
}

async function signManualAcceptance(host, receipt, { automatic = true, manualAcs = ['AC-1'] } = {}) {
  if (automatic) {
    assertAutoBlockedHalt(receipt, 'flowgate_test', host.definition('flowgate_test'))
    assert.match(receipt.blockers.join('\n'), /人工核验.*确认/)
    assert.equal(receipt.willWake, false)
  } else {
    assert.equal(receipt.decision, 'submitted', JSON.stringify(receipt))
  }
  const waiting = await host.state()
  assert.equal(waiting.stage, 'S4')
  assert.equal(waiting.finished, false)
  assert.equal(waiting.gate.pending, true)
  assert.equal(waiting.autoPassed?.S4, undefined)
  assert.ok(waiting.manualSignoffTicket)
  assert.ok(receipt.gateId)
  assert.equal(waiting.gate.request.id, receipt.gateId)
  assert.deepEqual(waiting.closureDecision.unsignedManual, manualAcs)

  const signed = await host.action('gate', {
    decision: 'pass', gateId: waiting.gate.request.id, testId: waiting.test.id,
    manualSignoffTicket: waiting.manualSignoffTicket, manualAcs,
  })
  assert.equal(signed.status, 200, JSON.stringify(signed.body))
  const finished = await host.state()
  assert.equal(finished.finished, true)
  assert.equal(finished.closure.kind, 'passed')
  assert.equal(finished.autoPassed?.S4, undefined)
  assert.deepEqual(finished.acceptanceDecision.manualSignoff.acs, manualAcs)
}

// ---------------------------------------------------------------------------

test('真实回执：S3 带阻塞发现交评审，flowgate_review 返回可被宿主接受的 halt', async (t) => {
  const cwd = freshCwd()
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const host = makeHost(cwd, 'sess-e08-review')
  await reachS3Auto(host, '评审')

  // 真调工具：自动模式下 submitGate 走 autoDecide，gateValidation 看到 blocking>0
  // 就抛出拦截，回执由 gateAutoBlockedPayload 组装。这正是 FG-17 被拒的那份对象。
  const halt = await host.tool('flowgate_review', { angles: [blockingAngle()] }, { wait: false })
  assertAutoBlockedHalt(halt, 'flowgate_review', host.definition('flowgate_review'))
})

test('真实回执：S4 带失败点且 AC 未覆盖，flowgate_test 返回可被宿主接受的 halt', async (t) => {
  const cwd = freshCwd()
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const host = makeHost(cwd, 'sess-e08-test')
  const view = await reachS4Auto(host, '测试')
  assert.match(host.commandDenial('npm test'), /此命令未获授权.*待补清单/s)

  // AC-1 显式记 uncovered：这一关一定有阻塞项；第一条测试点同时判 fail，
  // 让回执来自「测试真的没通过」而不是某个夹具偶然造成的空转。
  const acceptance = [{
    ac: 'AC-1',
    method: 'unit',
    status: 'uncovered',
    summary: '本夹具没有走插件 shell 的执行事件通道，无法提供真实命令输出，如实记为未覆盖。',
  }]
  const halt = await host.tool('flowgate_test', {
    directions: failFirstDirection(view),
    acceptance,
  }, { wait: false })
  assertAutoBlockedHalt(halt, 'flowgate_test', host.definition('flowgate_test'))
  assert.doesNotMatch(halt.blockers.join('\n'), /待补命令|npm test/)
  const status = await host.tool('flowgate_status')
  assert.deepEqual(status.pendingCommands.map(({ command }) => command), ['npm test'])
  assert.equal(status.reviewAdvisories.open, 1)
  assert.equal(status.reviewAdvisories.actionable, 1)
  assert.deepEqual(checkToolOutput(host.definition('flowgate_status'), status), [])
  const back = await host.action('gate', { decision: 'back', to: 'S2', trigger: 'test' })
  assert.equal(back.status, 200, JSON.stringify(back.body))
  assert.equal(back.body.stage, 'S2')
  assert.equal(back.body.scope.frozen, true)
  assert.deepEqual(back.body.returnedReviewAdvisories, status.reviewAdvisories)
  const returned = await host.tool('flowgate_status')
  assert.match(returned.summary, /value 在失败路径不返回预期/)
  assert.deepEqual(returned.returnedReviewAdvisories, status.reviewAdvisories)
  const resubmitted = await host.tool('flowgate_gate', { summary: '按范围处理退回的建议' })
  assert.equal(resubmitted.decision, 'pass', JSON.stringify(resubmitted))
  assert.equal((await host.state()).stage, 'S3')
})

async function reachS4WithSixPoints(t, scenario) {
  const cwd = freshCwd()
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const host = makeHost(cwd, 'sess-fg02-' + scenario)
  const criteria = [1, 2, 3, 4].map((number) => ({
    id: 'AC-' + number,
    when: '检查变更 ' + number,
    then: '源码声明符合要求 ' + number,
    verification: { method: 'manual', procedure: '读取源码中的 value 声明', files: ['src/app.js'] },
  }))
  await reachS4Auto(host, 'FG-02', {
    ...cleanScope(),
    files_expected_to_change: ['src/app.js'],
    commands: [],
    command_sources: [],
    acceptance_criteria: criteria,
  })
  const status = await host.tool('flowgate_status')
  assert.deepEqual(status.testPlan.map(({ id, pointPlan }) => [id, pointPlan.length]), [
    ['smoke', 2], ['acceptance', 4],
  ])
  const acceptance = criteria.map(({ id }) => ({
    ac: id,
    method: 'manual',
    status: 'pass',
    citations: [{ file: 'src/app.js', line: 1, anchor: 'export const value = 1' }],
  }))
  const directions = status.testPlan.map(({ id, name, pointPlan }) => ({
    id, name, points: pointPlan.map(({ id: pointId }) => ({ id: pointId, result: 'pass' })),
  }))
  return { host, acceptance, directions }
}

test('FG-02：空交件即使附上四条通过验收也必须拒绝', async (t) => {
  const { host, acceptance, directions } = await reachS4WithSixPoints(t, 'empty')
  const empty = directions.map((direction) => ({ ...direction, points: [] }))
  await assert.rejects(() => host.tool('flowgate_test', { directions: empty, acceptance }))
  assert.equal((await host.tool('flowgate_status')).stage, 'S4')
})

test('FG-02：把有效要点编号填在错误方向，即使其他点和验收都通过也必须拒绝', async (t) => {
  const { host, acceptance, directions: [smoke, acDirection] } = await reachS4WithSixPoints(t, 'misplaced')
  const misplaced = { ...smoke, points: [smoke.points[0], acDirection.points[0]] }
  await assert.rejects(() => host.tool('flowgate_test', {
    directions: [misplaced, acDirection],
    acceptance,
  }))
  const view = await host.state()
  assert.equal(view.stage, 'S4')
  assert.equal(view.test, null)
})

test('FG-02：只交验收方向时，缺少的两个冒烟点归为未覆盖', async (t) => {
  const { host, acceptance, directions: [smoke, acDirection] } = await reachS4WithSixPoints(t, 'partial')
  const receipt = await host.tool('flowgate_test', { directions: [acDirection], acceptance })
  assertAutoBlockedHalt(receipt, 'flowgate_test', host.definition('flowgate_test'))
  const pointAudit = { planned: 6, submitted: 4, accepted: 4, dropped: 0, missing: 2, extra: 0 }
  assert.deepEqual(receipt.pointAudit, pointAudit)

  const status = await host.tool('flowgate_status')
  assert.equal(status.stage, 'S4')
  assert.deepEqual(status.pointAudit, pointAudit)
  const view = await host.state()
  assert.deepEqual(view.acceptance.items.map(({ status }) => status), ['pass', 'pass', 'pass', 'pass'])
  const archivedSmoke = view.test.directions.find(({ id }) => id === smoke.id)
  assert.deepEqual(archivedSmoke?.points.map(({ id, result }) => ({ id, result })),
    smoke.points.map(({ id }) => ({ id, result: 'uncovered' })))
})

test('FG-02：完整六点交件的计数贯穿回执、状态和结项证据', async (t) => {
  const { host, acceptance, directions } = await reachS4WithSixPoints(t, 'complete')
  const receipt = await host.tool('flowgate_test', { directions, acceptance })
  const pointAudit = { planned: 6, submitted: 6, accepted: 6, dropped: 0, missing: 0, extra: 0 }
  assert.deepEqual(receipt.pointAudit, pointAudit)
  await signManualAcceptance(host, receipt, { manualAcs: ['AC-1', 'AC-2', 'AC-3', 'AC-4'] })

  const status = await host.tool('flowgate_status')
  assert.equal(status.finished, true)
  assert.deepEqual(status.pointAudit, pointAudit)
  assert.deepEqual(checkToolOutput(host.definition('flowgate_status'), status), [])

  const evidence = await host.tool('flowgate_evidence')
  assert.equal(evidence.status, 'ok', evidence.message)
  assert.equal(evidence.verified, true)
  assert.deepEqual(evidence.evidence.points, {
    pointAudit,
    pointCounts: { total: 6, pass: 6, fail: 0, uncovered: 0, excluded: 0 },
  })
  assert.deepEqual(checkToolOutput(host.definition('flowgate_evidence'), evidence), [])
})

// ---------------------------------------------------------------------------
// FG-04：未核实的“具体缺陷”不能跟着普通建议一起被自动放行。
//
// 角度里同时放两条 MINOR：
//   - defect：位置能解析，但 evidence 不在源码里，评审只能算“未核实”；
//   - design：basis.quote 对得上、counter 也站得住，是真正已核实的普通建议。
// 期望：前者阻止自动通过，后者不阻止；MINOR 永不升级成 blocking。
// ---------------------------------------------------------------------------

const verifiedSuggestion = () => ({
  file: 'src/app.js',
  line: 1,
  kind: 'design',
  severity: 'MINOR',
  ac: 'AC-1',
  summary: '导出名可以更明确地表达单位',
  evidence: 'value',
  basis: { quote: 'export const value = 1', conflict: '项目约定要求导出名带单位后缀' },
  counter: {
    attempt: '先试着反驳自己：value 是既有导出，改名会破坏调用方；但这条只是建议，不要求本轮改名，反驳不成立。',
    survived: true,
  },
})

const mixedAngle = ({ verified = false } = {}) => ({
  id: 'correctness',
  name: '正确性',
  verdict: 'advisory',
  findings: [
    {
      file: 'src/app.js',
      line: 1,
      kind: 'defect',
      severity: 'MINOR',
      ac: 'AC-1',
      summary: '失败路径返回了错误的值',
      evidence: verified ? 'value' : 'missingSymbol',
      repro: { when: '调用失败路径', expected: '返回 2', actual: '返回 1' },
    },
    verifiedSuggestion(),
  ],
})

test('FG-04：同一角度里未核实的 MINOR defect 不能随普通建议自动放行', async (t) => {
  const cwd = freshCwd()
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const host = makeHost(cwd, 'sess-fg04-blocked')
  await reachS3Auto(host, 'FG-04 blocked')

  const halt = await host.tool('flowgate_review', { angles: [mixedAngle()] }, { wait: false })
  assertAutoBlockedHalt(halt, 'flowgate_review', host.definition('flowgate_review'))
  assert.match(halt.blockers.join('\n'), /未核实|具体缺陷|证据/)

  const status = await host.tool('flowgate_status')
  assert.equal(status.stage, 'S3')
  const view = await host.state()
  assert.equal(view.review.blocking, 0, 'MINOR 不应升级成 blocking')
  assert.equal(view.review.counts.blocking, 0)
  assert.equal((await host.action('gate', { decision: 'pass' })).status, 409)
  assert.equal((await host.action('gate', { decision: 'skip' })).status, 409)
  assert.equal(status.reviewAdvisories.needsEvidence, 1)
  assert.equal(status.reviewAdvisories.openDefects, 1)
  assert.equal(status.reviewAdvisories.actionable, 0, '未核实缺陷还不能直接退回修')
  const pending = status.reviewAdvisories.items.filter((item) => item.needsEvidence)
  assert.equal(pending.length, 1)
  assert.equal(pending[0].kind, 'defect')
  assert.equal(pending[0].unverified, true)
})

test('FG-04：补上能对上的证据后同一轮可以自动通过', async (t) => {
  const cwd = freshCwd()
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const host = makeHost(cwd, 'sess-fg04-revised')
  await reachS3Auto(host, 'FG-04 revised')

  const halt = await host.tool('flowgate_review', { angles: [mixedAngle()] }, { wait: false })
  assertAutoBlockedHalt(halt, 'flowgate_review', host.definition('flowgate_review'))

  const pass = await host.tool('flowgate_review', { angles: [mixedAngle({ verified: true })] })
  assert.equal(pass.decision, 'pass', JSON.stringify(pass))
  assert.equal(pass.autoPassed, true)

  const status = await host.tool('flowgate_status')
  assert.equal(status.stage, 'S4')
  assert.equal((await host.state()).review.blocking, 0)
  assert.equal(status.reviewAdvisories.needsEvidence, 0)
  assert.equal(status.reviewAdvisories.openDefects, 1)
  assert.equal(status.reviewAdvisories.actionable, 1)
})

test('FG-04：用户显式接受风险后，结项证据保留 risk_accepted 与 unverified', async (t) => {
  const cwd = freshCwd()
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const host = makeHost(cwd, 'sess-fg04-risk')
  const scope = cleanScope()
  scope.commands = []
  scope.command_sources = []
  scope.files_expected_to_change = ['src/app.js']
  scope.acceptance_criteria[0].verification = { method: 'manual', procedure: '读取源码中的 value 声明', files: ['src/app.js'] }
  await reachS3Auto(host, 'FG-04 risk', scope)

  const halt = await host.tool('flowgate_review', { angles: [mixedAngle()] }, { wait: false })
  assertAutoBlockedHalt(halt, 'flowgate_review', host.definition('flowgate_review'))

  const before = await host.state()
  const accepted = await host.action('gate', {
    decision: 'accept-risk',
    reviewId: before.review.id,
    riskReason: '接受这条未核实缺陷的风险',
  })
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body))

  const atS4 = await host.tool('flowgate_status')
  assert.equal(atS4.stage, 'S4')
  assert.equal((await host.state()).review.blocking, 0)
  assert.equal(atS4.reviewAdvisories.needsEvidence, 0, '接受风险后不再计入待核实')
  const acceptedItem = atS4.reviewAdvisories.items.find((item) => item.kind === 'defect')
  assert.ok(acceptedItem, JSON.stringify(atS4.reviewAdvisories.items))
  assert.equal(acceptedItem.state, 'risk_accepted')
  assert.equal(acceptedItem.unverified, true)
  assert.equal(acceptedItem.needsEvidence, false)

  const directions = atS4.testPlan.map(({ id, name, pointPlan }) => ({
    id,
    name,
    points: pointPlan.map(({ id: pointId }) => ({ id: pointId, result: 'pass' })),
  }))
  const acceptance = [{
    ac: 'AC-1',
    method: 'manual',
    status: 'pass',
    citations: [{ file: 'src/app.js', line: 1, anchor: 'export const value = 1' }],
  }]
  const receipt = await host.tool('flowgate_test', { directions, acceptance })
  await signManualAcceptance(host, receipt)

  const evidence = await host.tool('flowgate_evidence')
  assert.equal(evidence.status, 'ok', evidence.message)
  const defect = evidence.evidence.review.items.find((item) => item.kind === 'defect' && item.unverified === true)
  assert.ok(defect, JSON.stringify(evidence.evidence.review.items))
  assert.equal(defect.state, 'risk_accepted')
  assert.equal(defect.unverified, true)
  assert.equal(defect.needsEvidence, false)
  assert.equal(evidence.evidence.review.needsEvidence, 0)
  assert.equal(evidence.evidence.review.openDefects, 0)
})

for (const mode of ['auto', 'manual']) {
  test('FG-22：有待补命令时仍按 ' + mode + ' 门禁模式推进', async (t) => {
    const cwd = freshCwd()
    t.after(() => rmSync(cwd, { recursive: true, force: true }))
    const host = makeHost(cwd, 'sess-fg22-' + mode)
    await host.tool('flowgate_start', { brief: '验证待补命令与门禁状态', preset: 'fast' })
    assert.equal((await host.action('setGateMode', { mode: 'auto' })).status, 200)
    const doc = await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope(), ...GRILL })
    assert.equal(doc.decision, 'approve', JSON.stringify(doc))
    assert.equal((await host.action('setGateMode', { mode })).status, 200)
    assert.match(host.commandDenial('npm test'), /此命令未获授权.*待补清单/s)

    const before = await host.tool('flowgate_status')
    assert.equal(before.stage, 'S2')
    assert.deepEqual(before.pendingCommands.map(({ command }) => command), ['npm test'])
    if (mode === 'auto') {
      assert.match(before.summary, /^在等：无$/m)
      assert.match(before.summary, /^下一步：.*flowgate_gate/m)
    }

    const receipt = await host.tool('flowgate_gate', { summary: '开发完成' })
    const status = await host.tool('flowgate_status')
    assert.deepEqual(status.pendingCommands, before.pendingCommands)
    assert.doesNotMatch(status.summary, /^(?:在等|下一步)：.*(?:待补命令|flowgate_commands)/m)
    if (mode === 'auto') {
      assert.equal(receipt.decision, 'pass', JSON.stringify(receipt))
      assert.equal(receipt.autoPassed, true)
      assert.equal(status.stage, 'S3')
      assert.match(status.summary, /^下一步：.*flowgate_review/m)
    } else {
      assert.equal(receipt.decision, 'submitted', JSON.stringify(receipt))
      assert.ok(receipt.gateId)
      assert.equal(status.stage, 'S2')
      assert.match(status.summary, /^在等：用户签收$/m)
      assert.match(status.summary, /^下一步：.*flowgate_wait/m)
    }
  })
}

for (const terminal of ['passed', 'cancelled']) {
  test('FG-03：结项证据记录未决定和明确不补的命令（' + terminal + '）', async (t) => {
    const cwd = freshCwd()
    t.after(() => rmSync(cwd, { recursive: true, force: true }))
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({
      name: 'e08-fixture',
      scripts: { test: 'node --test test/app.test.mjs', 'test:extra': 'node --test test/app.test.mjs' },
    }))
    const host = makeHost(cwd, 'sess-fg03-evidence-' + terminal)
    const scope = cleanScope()
    scope.commands = []
    scope.command_sources = []
    scope.files_expected_to_change = ['src/app.js']
    scope.acceptance_criteria[0].verification = { method: 'manual', procedure: '读取源码中的 value 声明', files: ['src/app.js'] }

    await host.tool('flowgate_start', { brief: '核对结项时留档的拒绝命令', preset: 'fast' })
    assert.equal((await host.tool('flowgate_doc', { html: '<p>需求</p>', scope, ...GRILL })).decision, 'approve')
    assert.match(host.commandDenial('npm test'), /此命令未获授权.*待补清单/s)
    const dev = await host.tool('flowgate_gate', { summary: '开发完成' })
    assert.equal(dev.decision, 'pass', JSON.stringify(dev))
    assert.equal(dev.autoPassed, true)
    assert.match(dev.message, /仍有 1 条待补命令保持拒绝/)
    assert.equal((await host.tool('flowgate_review', { angles: [cleanAngle()] })).decision, 'pass')
    const before = await host.tool('flowgate_status')
    assert.equal(before.stage, 'S4')
    assert.match(host.commandDenial('npm test'), /此命令未获授权/)
    assert.match(host.commandDenial('npm run test:extra'), /此命令未获授权.*待补清单/s)
    const candidate = (await host.state()).pendingCommands.find(({ command }) => command === 'npm run test:extra')
    assert.ok(candidate?.selectionKey)
    const declined = await host.tool('flowgate_commands', { action: 'decline', commands: [candidate.selectionKey] })
    assert.equal(declined.changed, true)
    assert.equal(declined.remaining, 1)
    assert.match(host.commandDenial('npm run test:extra'), /此命令未获授权/)
    const status = await host.tool('flowgate_status')
    assert.deepEqual(checkToolOutput(host.definition('flowgate_status'), status), [])
    assert.deepEqual(status.pendingCommands, (await host.state()).pendingCommands)
    assert.deepEqual(status.declinedCommands.map(({ command, dir, stage, selectionKey, uncoveredAcs }) => ({
      command, dir, stage, selectionKey, uncoveredAcs,
    })), [{ command: 'npm run test:extra', dir: '.', stage: 'S4', selectionKey: candidate.selectionKey, uncoveredAcs: [] }])
    assert.deepEqual(status.pendingCommands.map(({ command, stage }) => ({ command, stage })), [{ command: 'npm test', stage: 'S2' }])

    if (terminal === 'cancelled') {
      assert.equal((await host.tool('flowgate_cancel', { reason: '核对取消结项凭据' })).cancelled, true)
    } else {
      const directions = status.testPlan.map(({ id, name, pointPlan }) => ({
        id,
        name,
        points: pointPlan.map(({ id: pointId }) => ({ id: pointId, result: 'pass' })),
      }))
      const acceptance = [{
        ac: 'AC-1', method: 'manual', status: 'pass',
        citations: [{ file: 'src/app.js', line: 1, anchor: 'export const value = 1' }],
      }]
      const receipt = await host.tool('flowgate_test', { directions, acceptance })
      assert.deepEqual((await host.state()).pendingCommands, status.pendingCommands)
      await signManualAcceptance(host, receipt)
    }

    const evidence = await host.tool('flowgate_evidence')
    assert.equal(evidence.status, 'ok', evidence.message)
    assert.equal(evidence.verified, true)
    assert.equal(evidence.evidence.closure.kind, terminal)
    assert.deepEqual(new Map(evidence.evidence.closure.rejectedCommands.map((entry) => [entry.command, entry])), new Map([
      ['npm test', { command: 'npm test', cwd, stage: 'S2', status: 'not_decided' }],
      ['npm run test:extra', { command: 'npm run test:extra', cwd, stage: 'S4', status: 'declined' }],
    ]))
    assert.equal(evidence.evidence.closure.rejectedCommands.length, 2)
    assert.deepEqual((await host.state()).pendingCommands, [])
  })
}

test('FG-04：普通建议不触发未核实缺陷判据', async (t) => {
  const cwd = freshCwd()
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const host = makeHost(cwd, 'sess-fg04-advisory')
  await reachS3Auto(host, 'FG-04 advisory')

  const receipt = await host.tool('flowgate_review', {
    angles: [{
      id: 'correctness',
      name: '正确性',
      verdict: 'advisory',
      findings: [verifiedSuggestion()],
    }],
  })
  assert.equal(receipt.decision, 'pass', JSON.stringify(receipt))
  assert.equal(receipt.autoPassed, true)

  const status = await host.tool('flowgate_status')
  assert.equal(status.stage, 'S4')
  assert.equal((await host.state()).review.blocking, 0)
  assert.equal(status.reviewAdvisories.needsEvidence, 0)
  assert.equal(status.reviewAdvisories.openDefects, 0)
})

for (const preset of ['fast', 'strict']) {
  test('FG-05：退回依赖本流程结项的方案，改为可核对的验收标准后正常结项（' + preset + '）', async (t) => {
    const cwd = freshCwd()
    t.after(() => rmSync(cwd, { recursive: true, force: true }))
    const host = makeHost(cwd, 'sess-fg05-' + preset)
    const automatic = preset === 'fast'
    const scope = cleanScope()
    scope.commands = []
    scope.command_sources = []
    scope.files_expected_to_change = ['src/app.js']
    scope.acceptance_criteria[0] = {
      id: 'AC-1', when: '本流程已结项', then: 'flowgate_status 显示结项方式与门禁序列',
      verification: { method: 'manual', procedure: '读取 flowgate_status 确认结项方式', files: ['src/app.js'] },
    }
    await host.tool('flowgate_start', { brief: '验证结项时序', preset })
    assert.equal((await host.action('setGateMode', { mode: automatic ? 'auto' : 'manual' })).status, 200)
    const invalid = await host.tool('flowgate_doc', { html: '<p>需求</p>', scope, ...GRILL })
    assert.equal(invalid.decision, 'needs-revision', JSON.stringify(invalid))
    assert.match(invalid.scopeRisks.join(' '), /AC-1.*结项/)
    assert.equal((await host.action('doc', { decision: 'approve' })).status, 409)
    scope.acceptance_criteria[0].when = '读取 src/app.js 的导出声明'
    scope.acceptance_criteria[0].then = 'value 的初始值为 1'
    scope.acceptance_criteria[0].verification.procedure = '核对源码中的 value 声明'
    const doc = await host.tool('flowgate_doc', { html: '<p>需求</p>', scope, ...GRILL })
    assert.equal(doc.decision, automatic ? 'approve' : 'submitted', JSON.stringify(doc))
    if (!automatic) assert.equal((await host.action('doc', { decision: 'approve' })).status, 200)
    const dev = await host.tool('flowgate_gate', { summary: '开发完成' })
    assert.equal(dev.decision, automatic ? 'pass' : 'submitted', JSON.stringify(dev))
    if (!automatic) assert.equal((await host.action('gate', { decision: 'pass' })).status, 200)
    const reviewView = await host.state()
    const angles = reviewView.angles.filter(({ enabled }) => enabled !== false).map(({ id, name }) => ({ ...cleanAngle(), id, name }))
    const review = await host.tool('flowgate_review', { angles })
    assert.equal(review.decision, automatic ? 'pass' : 'submitted', JSON.stringify(review))
    if (!automatic) assert.equal((await host.action('gate', { decision: 'pass' })).status, 200)

    const before = await host.tool('flowgate_status')
    assert.equal(before.stage, 'S4')
    assert.equal(before.terminal.kind, 'pending')
    const directions = before.testPlan.map(({ id, name, pointPlan }) => ({
      id, name, points: pointPlan.map(({ id: pointId }) => ({ id: pointId, result: 'pass' })),
    }))
    const receipt = await host.tool('flowgate_test', { directions, acceptance: [{
      ac: 'AC-1', method: 'manual', status: 'pass',
      citations: [{ file: 'src/app.js', line: 1, anchor: 'export const value = 1' }],
    }] })
    await signManualAcceptance(host, receipt, { automatic })
    const status = await host.tool('flowgate_status')
    const evidence = await host.tool('flowgate_evidence')
    assert.equal(status.terminal.kind, 'passed')
    assert.equal(status.terminal.kind, evidence.terminal)
    assert.equal(evidence.verified, true)
  })
}
