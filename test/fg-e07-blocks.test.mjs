import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { apply, currentService } from '../lib/index.js'
import {
  BLOCK_LOG_LIMIT, blockId, blocksSummaryLine, blocksView, emptyBlocks, noteBlock, repairBlocks,
} from '../lib/blocks.js'
import { cwdKeyOf, deleteFlowRecords } from '../lib/sqlite-store.js'
import { storeRoot } from '../lib/store.js'

// ---------------------------------------------------------------------------
// FG-E07：结项态的 rollbacks 不统计 needs-revision。被拦账与退回账分开记：
// 退回记「换了阶段」，被拦记「没换阶段、被要求补件」。这里锁住账本本身的形状，
// 以及「谁在什么时候记一笔」——三个入口（S1 对齐确认、S2–S4 交件、自动模式拦下）。
// ---------------------------------------------------------------------------

const entry = (over = {}) => ({
  stage: 'S3', round: 1, kind: 'review', decision: 'needs-revision', reasons: ['证据对不上'], ...over,
})

test('记一笔：编号递增，阶段/产物/决定各记一档', () => {
  const first = noteBlock(emptyBlocks(), entry({ at: '2026-12-10T00:00:00.000Z' }))
  assert.equal(first.total, 1)
  assert.deepEqual(first.byStage, { S3: 1 })
  assert.deepEqual(first.byKind, { review: 1 })
  assert.deepEqual(first.byDecision, { 'needs-revision': 1 })
  assert.equal(first.last.id, 'BL-1')
  assert.equal(first.last.at, '2026-12-10T00:00:00.000Z')
  assert.equal(first.last.reasons, 1)
  assert.equal(first.last.first, '证据对不上')
  const second = noteBlock(first, entry({ stage: 'S4', kind: 'test', decision: 'halt', reasons: ['没采到输出', '缺 AC-2'] }))
  assert.equal(second.total, 2)
  assert.equal(second.last.id, 'BL-2')
  assert.equal(second.last.reasons, 2)
  assert.deepEqual(second.byKind, { review: 1, test: 1 })
  assert.deepEqual(second.byDecision, { 'needs-revision': 1, halt: 1 })
  // 记一笔只增不减：清空是流程删除的事，不是下一次交件成功的事。
  assert.equal(second.log.length, 2)
})

test('账本只留最近 ' + BLOCK_LOG_LIMIT + ' 条明细，total 继续涨', () => {
  let blocks = emptyBlocks()
  for (let index = 0; index < BLOCK_LOG_LIMIT + 5; index += 1) blocks = noteBlock(blocks, entry())
  assert.equal(blocks.total, BLOCK_LOG_LIMIT + 5)
  assert.equal(blocks.log.length, BLOCK_LOG_LIMIT)
  assert.equal(blocks.log[0].id, blockId(6))
  assert.equal(blocks.log.at(-1).id, blockId(BLOCK_LOG_LIMIT + 5))
  // 第一条原因截断：界面要一行念完，不是日志倾倒口。
  const long = noteBlock(emptyBlocks(), entry({ reasons: ['字'.repeat(500)] }))
  assert.equal(long.last.first.length, 200)
  assert.equal(noteBlock(emptyBlocks(), entry({ reasons: ['  ', ''] })).last.reasons, 0)
})

test('坏快照归一：认不出的条目剔除，total 取三下界最大', () => {
  const repaired = repairBlocks({
    total: 5,
    byStage: { S1: 2, S9: 9 },
    byKind: { review: 1, bogus: 3 },
    byDecision: { halt: 1, unknown: 4 },
    last: { stage: 'S2', kind: 'dev-summary', decision: 'halt', id: 'BL-7', reasons: 2, first: '采集不完整' },
    log: [
      { stage: 'S9', kind: 'review', decision: 'halt' },
      { stage: 'S3', kind: 'review', decision: 'needs-revision', id: 'BL-2', round: 1, reasons: 1, first: 'x' },
    ],
  })
  assert.equal(repaired.total, 7, '声明的 total 小于编号下界时以编号为准')
  assert.deepEqual(repaired.byStage, { S1: 2 })
  assert.deepEqual(repaired.byKind, { review: 1 })
  assert.deepEqual(repaired.byDecision, { halt: 1 })
  assert.equal(repaired.log.length, 1)
  assert.equal(repaired.log[0].id, 'BL-2')
  assert.equal(repaired.last.id, 'BL-7')
  // 一条脏快照不该让整个工作台打不开：认不出就当「还没被拦过」。
  assert.deepEqual(blocksView(null), emptyBlocks())
  assert.deepEqual(blocksView({ total: 'x', log: 'y' }), emptyBlocks())
  assert.deepEqual(blocksView({ last: null }).last, {})
})

test('摘要行按产物分档，空账不占版面', () => {
  assert.equal(blocksSummaryLine(emptyBlocks()), '')
  assert.equal(blocksSummaryLine(null), '')
  assert.equal(
    blocksSummaryLine({ total: 3, byKind: { review: 2, test: 1 } }),
    '本流程交件被拦 3 次（评审报告 2 · 测试报告 1）',
  )
})

// ---------------------------------------------------------------------------
// 宿主夹具：只搭出「走到 S2」需要的几件东西（会话、shell、路由、工具注册）。
// ---------------------------------------------------------------------------

function freshCwd() {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-e07-'))
  mkdirSync(join(dir, 'src'), { recursive: true })
  mkdirSync(join(dir, 'test'), { recursive: true })
  writeFileSync(join(dir, 'src', 'app.js'), 'export const value = 1\n')
  writeFileSync(join(dir, 'test', 'app.test.mjs'), "import assert from 'node:assert/strict'\nassert.equal(1, 1)\n")
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'e07-fixture', scripts: { test: 'node --test test/app.test.mjs' } }, null, 2) + '\n')
  return dir
}

const cleanScope = (over = {}) => ({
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
  ...over,
})

const GRILL = {
  decisions: [{ question: '这次要改到什么程度？', answer: '把被拦账落库' }],
  assumptions: [],
  open_questions: [],
}

const CLEAN_GIT = ' M src/app.js\n---numstat---\n1\t0\tsrc/app.js\n'

function makeHost(cwd, sessionId, gitStatus = () => CLEAN_GIT) {
  const tools = new Map()
  const routes = new Map()
  const session = { header: { id: sessionId, cwd } }
  const shell = {
    resolve: (request) => ({ ...request, resolved: true }),
    async run() {
      return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        timeoutMs: 0,
        // 变更摘要必须带 numstat 段，否则插件判「git 没正常返回」、快照不完整。
        stdout: { text: await gitStatus(), truncated: false },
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
      guard() { return () => {} },
      register(tool) { tools.set(tool.name, tool); return () => {} },
    },
    connection: { fetch: { register(route) { routes.set(route.path, route); return () => {} } } },
  }
  apply({ inject: (_names, callback) => callback(scoped) })
  const execOf = (name, args = {}) => ({ name, arguments: args, agent: { session } })
  const execute = (name, args = {}) => tools.get(name).execute(args, execOf(name, args))
  const request = async (path, body) => {
    const spec = routes.get(path.split('?')[0])
    assert.ok(spec, '路由未注册：' + path)
    const init = body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }
    const response = await spec.fetch(new Request('http://host' + path, init))
    return { status: response.status, body: await response.json() }
  }
  const state = async () => (await request('/api/flowgate/state?sessionId=' + sessionId)).body
  const action = (kind, payload) => request('/api/flowgate/action', { sessionId, action: kind, payload })
  return { cwd, sessionId, tool: execute, state, action }
}

function countRows(flowId) {
  const db = new DatabaseSync(join(storeRoot(), 'flowgate.sqlite'))
  try {
    return Number(db.prepare('SELECT COUNT(*) AS n FROM blocks WHERE flow_id=?').get(flowId)?.n ?? 0)
  } finally {
    db.close()
  }
}

test('S1 交件被硬阻塞：记一笔对齐确认，落库一行，重复保存不产生第二行', async (t) => {
  const cwd = freshCwd()
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const host = makeHost(cwd, 'sess-e07-s1-block')
  const started = await host.tool('flowgate_start', { brief: '被拦账', preset: 'fast' })
  const receipt = await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope({ commands: [], command_sources: [] }), ...GRILL })
  assert.equal(receipt.decision, 'needs-revision')
  assert.match(receipt.message, /无法核验/)
  const flow = currentService().require('sess-e07-s1-block')
  assert.equal(flow.blocks.total, 1)
  assert.equal(flow.blocks.last.stage, 'S1')
  assert.equal(flow.blocks.last.kind, 'align', 'S1 的产物口径与 artifact.js 一致：align')
  assert.equal(flow.blocks.last.decision, 'needs-revision')
  assert.equal(flow.blocks.last.first, receipt.revisions[0])
  const view = await host.state()
  assert.equal(view.blocks.total, 1)
  assert.equal(view.blocks.byKind.align, 1)
  assert.equal(countRows(started.flowId), 1, '一次被拦落库一行')
  // 同一份账重复保存：UNIQUE(flow_id, block_id) + INSERT OR IGNORE 不该长出第二行。
  assert.equal((await host.action('setGateMode', { mode: 'auto' })).status, 200)
  assert.equal(countRows(started.flowId), 1)
  const status = await host.tool('flowgate_status', {})
  assert.match(status.summary, /本流程交件被拦 1 次（对齐确认 1）/u)
})

test('FG-05 同一提交汇总硬缺口与风险，风险专属重试与交件账分开记', async (t) => {
  const cwd = freshCwd()
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const host = makeHost(cwd, 'sess-fg05-mixed')
  const started = await host.tool('flowgate_start', { brief: '汇总 scope 缺口', preset: 'fast' })
  const doc = (scope) => host.tool('flowgate_doc', { html: '<p>需求</p>', scope, ...GRILL })
  const scope = cleanScope({ commands: ['npm run missing'], command_sources: [] })
  const mixed = await doc({ ...scope, acceptance_criteria: [{
    ...scope.acceptance_criteria[0], when: '',
  }] })
  assert.equal(mixed.decision, 'needs-revision')
  assert.equal(mixed.frozen, false)
  assert.equal(mixed.gateId, undefined)
  assert.equal(mixed.submitted, undefined)
  assert.ok(mixed.revisions.some((reason) => /触发条件/.test(reason)))
  assert.ok(mixed.revisions.some((reason) => /命令清单之外的命令/.test(reason)))
  assert.ok(mixed.scopeRisks.some((reason) => reason.includes('npm run missing')))
  assert.deepEqual(mixed.revisions.slice(-mixed.scopeRisks.length), mixed.scopeRisks)
  assert.doesNotMatch(mixed.message, /（）/)
  const first = await host.state()
  assert.equal(first.doc.pending, false)
  assert.equal(first.doc.scopeRiskStrikes, null)
  assert.deepEqual(first.doc.docBlocked.detail, mixed.revisions)
  assert.equal(first.blocks.last.reasons, mixed.revisions.length)
  assert.equal(first.blocks.last.round, first.doc.docBlocked.round)
  assert.equal(first.blocks.total, 1)
  assert.equal(countRows(started.flowId), 1)
  const premature = await host.action('doc', { decision: 'approve', acceptScopeRisks: true })
  assert.equal(premature.status, 409)

  const riskCommands = ['node --test test/app.test.mjs', 'npm run missing']
  const [riskAc] = cleanScope().acceptance_criteria
  const riskOnly = cleanScope({
    commands: riskCommands,
    acceptance_criteria: [{
      ...riskAc,
      verification: { ...riskAc.verification, procedure: '运行清单里的两条测试命令', commands: riskCommands },
    }],
  })
  for (let count = 1; count <= 4; count += 1) {
    const receipt = await doc(riskOnly)
    assert.equal(receipt.decision, 'needs-revision')
    assert.deepEqual(receipt.revisions, receipt.scopeRisks)
    assert.doesNotMatch(receipt.message, /（）/)
    const view = await host.state()
    assert.equal(view.doc.pending, false)
    assert.equal(view.doc.scopeRiskStrikes.count, Math.min(count, 3))
    assert.equal(Boolean(view.doc.scopeRiskStrikes.stalled), count >= 3)
    assert.equal(view.doc.docBlocked.round, count + 1)
    assert.equal(view.blocks.last.reasons, receipt.revisions.length)
    assert.equal(view.blocks.total, count + 1)
    assert.equal(countRows(started.flowId), count + 1)
  }
  const status = await host.tool('flowgate_status', {})
  assert.doesNotMatch(status.summary, /（）/)
  assert.match(status.summary, /本流程交件被拦 5 次/)
  assert.equal((await doc(cleanScope())).frozen, true)
  const fixed = await host.state()
  assert.equal(fixed.doc.docBlocked, null)
  assert.equal(fixed.doc.scopeRiskStrikes, null)
  assert.equal(fixed.blocks.total, 5)
})

test('FG-05 既有草稿等待签收时，含硬缺口的重交保留原稿和原授权', async (t) => {
  const cwd = freshCwd()
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const host = makeHost(cwd, 'sess-fg05-prior-doc')
  await host.tool('flowgate_start', { brief: '保留现有草稿', preset: 'fast' })
  assert.equal((await host.action('setGateMode', { mode: 'manual' })).status, 200)
  const scope = cleanScope({
    commands: [], command_sources: [],
    acceptance_criteria: [{ id: 'AC-1', when: '查看', then: '结果正确', verification: {
      method: 'manual', procedure: '改 test/scratch.mjs 后人工核对',
    } }],
  })
  const initial = await host.tool('flowgate_doc', { html: '<p>原稿</p>', scope, ...GRILL })
  assert.equal(initial.decision, 'submitted')
  const before = await host.state()
  const invalid = await host.tool('flowgate_doc', { html: '<p>无效重交</p>', scope: cleanScope({ commands: [] }), ...GRILL })
  assert.equal(invalid.decision, 'needs-revision')
  assert.equal(invalid.gateId, undefined)
  const after = await host.state()
  assert.equal(after.doc.pending, true)
  assert.equal(after.doc.request.id, initial.gateId)
  assert.deepEqual(after.doc.pendingScope, before.doc.pendingScope)
  assert.equal(after.doc.html, before.doc.html)
  assert.equal(after.blocks.total, 1)
  assert.equal((await host.action('doc', { decision: 'approve' })).status, 200)
  assert.equal((await host.state()).stage, 'S2')
})

test('自动模式在 S2 被拦：halt 记一笔，同轮重判不重复，交件成功后账本不清空', async (t) => {
  const cwd = freshCwd()
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  // 一个文件都没动却交开发摘要：自动通过不认，halt 就是这一关的拦下记录。
  let git = '---numstat---\n'
  const host = makeHost(cwd, 'sess-e07-halt', () => git)
  const started = await host.tool('flowgate_start', { brief: '自动拦下', preset: 'fast' })
  assert.equal((await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope(), ...GRILL })).frozen, true)
  const flow = currentService().require('sess-e07-halt')
  assert.equal(flow.blocks.total, 0, '干净冻结不算被拦')
  const halt = await host.tool('flowgate_gate', { summary: '开发完成' }, { wait: false })
  assert.equal(halt.decision, 'halt', JSON.stringify(halt))
  assert.equal(halt.waitReason, 'auto-blocked')
  assert.equal(flow.blocks.total, 1)
  assert.equal(flow.blocks.byDecision.halt, 1)
  assert.equal(flow.blocks.last.stage, 'S2')
  assert.equal(flow.blocks.last.kind, 'dev-summary')
  assert.equal(flow.blocks.last.reasons, halt.blockers.length)
  // 同一轮同一关重判一次：不该再记一笔（awaitGate 的循环会重判同一次等待）。
  const again = await host.tool('flowgate_gate', { summary: '开发完成' }, { wait: false })
  assert.equal(again.decision, 'halt')
  assert.equal(flow.blocks.total, 1, '同轮重判不重复记账')
  // FG-E06 契约回归：halt 回执必须逐条带下一步动作，且与 blockers 同序同长。
  // 只有这条夹具真的走到了 submitGate 的自动拦截分支——纯函数用例断言过 payload.nextSteps，
  // 却没发现交件回执把它漏了，于是「声明了字段、返回里没有」一路绿灯到实机。
  assert.equal(again.nextSteps.length, again.blockers.length, 'nextSteps 与 blockers 同序同长')
  assert.ok(again.nextSteps.every((step) => typeof step === 'string' && step.length > 0), JSON.stringify(again.nextSteps))
  // status 侧也要念出来：Agent 被中断后读的第一段就是 summary。
  const blocked = await host.tool('flowgate_status', {})
  assert.equal(blocked.autoBlocked.nextSteps.length, blocked.autoBlocked.items.length)
  assert.match(blocked.summary, /→/u, '摘要里每条阻塞项后面要跟动作')
  // 补上真实改动再交：这一关过了，账本照样留着——被拦过几次是流程级事实。
  git = CLEAN_GIT
  const gate = await host.tool('flowgate_gate', { summary: '开发完成' })
  assert.equal(gate.next, 'S3', JSON.stringify(gate))
  assert.equal(flow.blocks.total, 1, '交件成功不清账')
  assert.equal(countRows(started.flowId), 1)
  const status = await host.tool('flowgate_status', {})
  assert.match(status.summary, /本流程交件被拦 1 次（开发交付 1）/u)
})

test('删除流程时被拦账跟着一起删，不留孤儿行', async (t) => {
  const cwd = freshCwd()
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const host = makeHost(cwd, 'sess-e07-delete')
  const started = await host.tool('flowgate_start', { brief: '删除清账', preset: 'fast' })
  const receipt = await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope({ commands: [], command_sources: [] }), ...GRILL })
  assert.equal(receipt.decision, 'needs-revision')
  assert.match(receipt.message, /无法核验/)
  assert.equal(countRows(started.flowId), 1)
  const db = new DatabaseSync(join(storeRoot(), 'flowgate.sqlite'))
  try {
    const row = db.prepare('SELECT revision FROM flows WHERE id=?').get(started.flowId)
    assert.ok(row, '流程快照应已落库')
    deleteFlowRecords(db, cwdKeyOf(cwd), started.flowId, row.revision)
  } finally {
    db.close()
  }
  assert.equal(countRows(started.flowId), 0)
})
