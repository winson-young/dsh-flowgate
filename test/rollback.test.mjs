import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { awaitGate, decideDoc, gateReceiptOf, rollbackTo } from '../lib/decisions.js'
import { createFlow, gateRequestOf, isCurrentStageRound, markGateRequested, repairFlow, stageRoundOf } from '../lib/flow.js'

import {
  ROLLBACK_LOG_LIMIT,
  ROLLBACK_REASONS,
  ROLLBACK_TRIGGERS,
  ROLLBACK_REASON_TEXT,
  ROLLBACK_TRIGGER_TEXT,
  defaultReasonFor,
  emptyRollbacks,
  fallbackTrigger,
  makeOrder,
  noteRollback,
  orderLabel,
  repairRollbacks,
  rollbackId,
  rollbacksView,
  summaryLine,
} from '../lib/rollback.js'
import { checkValue, collectToolDefinitions } from '../scripts/verify-tool-schema.mjs'

test('退回单：trigger 与 reason 是两件事，各自封闭', () => {
  assert.deepEqual([...ROLLBACK_TRIGGERS], ['user', 'review', 'test', 'upgrade', 'command-denied'])
  assert.deepEqual([...ROLLBACK_REASONS], [
    'user', 'review-rejected', 'test-rejected',
    'upgrade-after-review', 'upgrade-scope-overflow', 'scope-commands-missing',
  ])
  for (const trigger of ROLLBACK_TRIGGERS) {
    assert.equal(typeof ROLLBACK_TRIGGER_TEXT[trigger], 'string', trigger + ' 要有中文说法')
    assert.ok(defaultReasonFor(trigger), trigger + ' 要有默认原因')
  }
  for (const reason of ROLLBACK_REASONS) {
    assert.equal(typeof ROLLBACK_REASON_TEXT[reason], 'string', reason + ' 要有中文说法')
  }
})

test('退回单：缺 trigger 直接拒收，不猜也不默认成用户', () => {
  assert.throws(() => makeOrder({}), /trigger/)
  assert.throws(() => makeOrder({ trigger: 'user-again' }), /trigger/)
  // 这是 G28 的核心：命令被拒触发的退回不能再冒充 user。
  assert.throws(() => makeOrder({ trigger: 'command-denied', reason: 'user' }), /reason/)
})

test('退回单：只声明 trigger 时补齐默认原因，说明与依据按上限截断', () => {
  const order = makeOrder({
    trigger: 'command-denied',
    note: '  命令清单缺少：npm run build  ' + 'x'.repeat(400),
    evidence: ['npm run build', 'npm run build', '', 'npm test', 'y'.repeat(400)],
  })
  assert.equal(order.trigger, 'command-denied')
  assert.equal(order.reason, 'scope-commands-missing', '补命令退回自带原因，不用调用方重复声明')
  assert.equal(order.note.length, 200, '说明截到 200 字')
  assert.equal(order.note.startsWith('命令清单缺少'), true, '首尾空白要去掉')
  assert.deepEqual(order.evidence, ['npm run build', 'npm test', 'y'.repeat(200)], '依据要去重、去空、逐条截断')
})

test('退回单：依据最多 8 条，界面才念得完', () => {
  const evidence = Array.from({ length: 20 }, (_, i) => 'cmd-' + i)
  const order = makeOrder({ trigger: 'review', evidence })
  assert.equal(order.evidence.length, 8)
  assert.deepEqual(order.evidence, ['cmd-0', 'cmd-1', 'cmd-2', 'cmd-3', 'cmd-4', 'cmd-5', 'cmd-6', 'cmd-7'])
})

test('兜底发起方：只给老客户端用，S3 退 S1 仍算用户退回', () => {
  assert.equal(fallbackTrigger('S4', 'S2'), 'test')
  assert.equal(fallbackTrigger('S4', 'S1'), 'user', '测试不过退到 S1 是用户决定重做文档')
  assert.equal(fallbackTrigger('S3', 'S2'), 'review')
  assert.equal(fallbackTrigger('S3', 'S1'), 'user')
  assert.equal(fallbackTrigger('S2', 'S1'), 'user')
})

test('一句话说法：谁退的 · 为什么退，两者同名时不重复', () => {
  assert.equal(orderLabel({ trigger: 'command-denied', reason: 'scope-commands-missing' }), '补命令退回 · 命令清单缺命令')
  assert.equal(orderLabel({ trigger: 'user', reason: 'user' }), '用户退回')
  assert.equal(orderLabel({ trigger: 'review', reason: 'review-rejected' }), '评审退回 · 评审未通过')
})

test('累计摘要按发起方分档：一次没退过时不占版面', () => {
  assert.equal(summaryLine(emptyRollbacks()), '')
  assert.equal(summaryLine(null), '')
  const line = summaryLine({ total: 3, byTrigger: { test: 2, review: 1 }, byReason: { 'test-rejected': 2, 'review-rejected': 1 } })
  assert.equal(line, '本流程已退回 3 次（测试退回 2 · 评审退回 1）')
  assert.equal(summaryLine({ total: 1, byTrigger: { 'command-denied': 1 } }), '本流程已退回 1 次（补命令退回 1）')
})

test('编号与流水一一对应：RB-1、RB-2……', () => {
  assert.equal(rollbackId(1), 'RB-1')
  assert.equal(rollbackId(7), 'RB-7')
  assert.equal(rollbackId(0), 'RB-1')
  assert.equal(rollbackId('3'), 'RB-1', '非整数一律按第一张处理')
})

test('记一笔：跨回退累积，回退到 S1 也不清零', () => {
  const first = noteRollback(emptyRollbacks(), makeOrder({ trigger: 'user' }), { from: 'S2', requestedTo: 'S1', to: 'S1', at: '2026-11-24T01:38:28.000Z' })
  assert.equal(first.total, 1)
  assert.equal(first.byTrigger.user, 1)
  assert.equal(first.byReason.user, 1)
  assert.equal(first.last.id, 'RB-1')
  assert.equal(first.last.from, 'S2')
  assert.equal(first.last.at, '2026-11-24T01:38:28.000Z')

  const second = noteRollback(first, makeOrder({ trigger: 'command-denied', note: '命令清单缺少：npm run build' }), { from: 'S2', requestedTo: 'S1', to: 'S1' })
  assert.equal(second.total, 2)
  assert.equal(second.byTrigger['command-denied'], 1)
  assert.equal(second.byTrigger.user, 1, '两种发起方各记各的，不再混成一个 user')
  assert.equal(second.byReason['scope-commands-missing'], 1)
  assert.equal(second.last.id, 'RB-2')
  assert.equal(second.last.note, '命令清单缺少：npm run build')
  assert.deepEqual(second.log.map((item) => item.id), ['RB-1', 'RB-2'])
  assert.equal(first.log.length, 1, '旧账不被就地改写')
})

test('记一笔：连退改道只多一条单，记下改道后的落点', () => {
  const order = makeOrder({ trigger: 'review' })
  const counts = noteRollback(emptyRollbacks(), order, { from: 'S3', requestedTo: 'S2', to: 'S1', redirected: true })
  assert.equal(counts.last.requestedTo, 'S2')
  assert.equal(counts.last.to, 'S1')
  assert.equal(counts.last.redirected, true)
})

test('记一笔：账本只留最近 20 张，跳过计数不被顺手清掉', () => {
  let counts = { ...emptyRollbacks(), skipped: 4 }
  for (let i = 0; i < ROLLBACK_LOG_LIMIT + 5; i += 1) {
    counts = noteRollback(counts, makeOrder({ trigger: 'test' }))
  }
  assert.equal(counts.total, ROLLBACK_LOG_LIMIT + 5)
  assert.equal(counts.byTrigger.test, ROLLBACK_LOG_LIMIT + 5)
  assert.equal(counts.log.length, ROLLBACK_LOG_LIMIT)
  assert.equal(counts.log[0].id, 'RB-6', '最早的单被挤出去，编号仍连续')
  assert.equal(counts.log.at(-1).id, 'RB-' + (ROLLBACK_LOG_LIMIT + 5))
  assert.equal(counts.skipped, 4)
})

test('坏快照按「还没退过」处理，工作台不因为一条脏数据打不开', () => {
  const repaired = repairRollbacks({
    total: -1,
    byTrigger: { user: 2, review: 0, test: '3', '': 1 },
    byReason: null,
    skipped: 1.5,
    last: 'not-an-object',
    log: [{ id: 'RB-1', trigger: 'user' }, { nope: true }, null],
  })
  assert.deepEqual(repaired.byTrigger, { user: 2 })
  assert.deepEqual(repaired.byReason, {})
  assert.equal(repaired.skipped, 0)
  assert.deepEqual(repaired.last, {})
  assert.deepEqual(repaired.log.map((item) => item.id), ['RB-1'], '没有 trigger 的条目不是退回单')
  // total 丢了但分档合计还在：total 取各下界的最大值（分档合计 2 > log 1 条），
  // 否则下一张单会从 RB-1 重新编号，与账上已有的单撞号。
  assert.equal(repaired.total, 2)
  const next = noteRollback(repaired, makeOrder({ trigger: 'user' }))
  assert.equal(next.last.id, 'RB-3', '编号接着账上已有的单往下走')
  // 脏字段不顺着工具 schema（additionalProperties: false）漏出去；没给阶段的单据也不留 null 阶段字段
  // （schema 把 from / requestedTo / to 声明成 string，写 null 会被宿主按 must be a string 拒收）。
  assert.deepEqual(Object.keys(repaired.log[0]).sort(), ['at', 'evidence', 'id', 'note', 'reason', 'redirected', 'trigger'])
  assert.deepEqual(repairRollbacks('nonsense'), emptyRollbacks())
  // N01 评审发现：log 被截断或清空而 last 还在时，total 必须跟着 last 的序号走，
  // 否则下一张单会重新从 RB-1 编号，与 last 里那张单撞号。
  const truncated = repairRollbacks({ total: 0, byTrigger: {}, byReason: {}, skipped: 0, last: { id: 'RB-7', at: '2026-11-30T00:00:00.000Z', trigger: 'user' }, log: [] })
  assert.equal(truncated.total, 7, 'last 的序号也是 total 的下界')
  assert.equal(truncated.last.id, 'RB-7')
  assert.equal(noteRollback(truncated, makeOrder({ trigger: 'test' })).last.id, 'RB-8', '编号接着 last 往下走')
})

test('FD-06：trigger 认不出的单不是退回单，reason 认不出落该 trigger 的默认原因', () => {
  const repaired = repairRollbacks({ log: [
    { at: 1700000000000, trigger: 'who-knows', reason: 'user' },
    { at: 1700000000001, trigger: 'user', reason: 'made-up', from: 'S2' },
    { at: 1700000000002, trigger: 'review', reason: 'review-rejected' },
  ] })
  assert.deepEqual(repaired.log.map((item) => item.trigger), ['user', 'review'], '脏 trigger 整条剔除')
  assert.equal(repaired.log[0].reason, 'user', '脏 reason 按 trigger 落默认，不洗成空串')
  assert.equal(repaired.log[1].reason, 'review-rejected', '合法 reason 原样保留')
  // 摘要念的是 reason 分档：脏 reason 洗成空串会让「已退回 N 次」多出一个无名分档。
  const line = summaryLine(repaired)
  assert.ok(line.includes('已退回 2 次'), '摘要与账对得上：' + line)
})

test('N01 空账契约：last 永远是对象，空记录就是 {}', () => {
  assert.deepEqual(emptyRollbacks().last, {})
  // 老快照里的 null 由读侧归一，已有单据原样保留。
  assert.deepEqual(rollbacksView({ ...emptyRollbacks(), last: null }).last, {})
  assert.deepEqual(rollbacksView(null), emptyRollbacks())
  const counts = noteRollback(emptyRollbacks(), makeOrder({ trigger: 'test' }))
  assert.equal(rollbacksView(counts).last.id, 'RB-1')
  // 阶段字段缺省时省略键：schema 里 from / requestedTo / to 是 string，写 null 会被拒收。
  assert.equal(Object.prototype.hasOwnProperty.call(counts.last, 'to'), false)
})

test('N01 无流程、零回退、已有回退、坏快照修复都过同一份 rollbacks 输出 schema', () => {
  const definition = collectToolDefinitions().find((item) => item.name === 'flowgate_status')
  assert.ok(definition, 'flowgate_status 未注册')
  const schema = definition.output.schema.properties.rollbacks
  // 真实退回（lib/decisions.js 的 rollbackTo）总会带齐阶段字段。
  const counted = noteRollback(emptyRollbacks(), makeOrder({ trigger: 'review', reason: 'review-rejected' }), {
    from: 'S3',
    requestedTo: 'S2',
    to: 'S2',
    at: '2026-11-30T00:00:00.000Z',
    redirected: true,
  })
  // 缺阶段字段的单据：省略键而不是写 null，同样要过同一份 schema。
  const stageless = noteRollback(emptyRollbacks(), makeOrder({ trigger: 'test' }))
  const repaired = repairRollbacks({ total: -1, last: 'not-an-object', log: [] })
  const cases = {
    // 无流程时状态工具拿不到 flow，只能靠 rollbacksView 把 undefined 归一成空账——
    // 与「新流程零回退」不是同一个来源，必须分开取证。
    '无流程': rollbacksView(null),
    '新流程零回退': emptyRollbacks(),
    '已有回退': counted,
    '缺阶段字段的退回单': stageless,
    '坏快照修复后': repaired,
  }
  for (const [label, rollbacks] of Object.entries(cases)) {
    const violations = checkValue(schema, rollbacks, 'value.rollbacks')
    assert.deepEqual(violations, [], label + ' 不符合 rollbacks schema：' + violations.join('；'))
  }
  assert.deepEqual(emptyRollbacks().log, [], '新流程零回退的 log 是空数组')
  assert.deepEqual(emptyRollbacks().last, {}, '新流程零回退的 last 是空对象')
  assert.equal(counted.last.from, 'S3', '真实退回仍保留阶段字段')
  assert.equal(Object.prototype.hasOwnProperty.call(stageless.last, 'from'), false, '缺阶段时省略键，不写 null')
})

test('空账每次都是新对象，界面兜底不会互相串改', () => {
  const a = emptyRollbacks()
  const b = emptyRollbacks()
  assert.notEqual(a, b)
  a.byTrigger.user = 1
  assert.deepEqual(b.byTrigger, {})
})

function n19Flow() {
  return createFlow({ sessionId: 'n19', cwd: process.cwd(), preset: 'strict', title: '阶段轮次' })
}

test('N19 · S3 退回 S2 开新轮，旧诊断只留在历史回执与回退事件', () => {
  const flow = n19Flow()
  flow.stage = 'S3'
  flow.review = { id: 'review-1', blocking: 3 }
  flow.stages.S3.gateRequested = { id: 'gate-old', kind: 'gate', endKind: 'timeout' }
  flow.gateWaitReason = 'timeout'
  flow.gateRecovered = { gateId: 'gate-old', stage: 'S3' }
  flow.gateBlockers = { stage: 'S3', round: 1, items: ['旧自动放行阻塞'] }
  flow.reviewDefects = { stage: 'S3', round: 1, items: ['旧交件缺陷'] }
  const events = []
  rollbackTo(flow, 'S2', { trigger: 'review', note: '补齐评审证据' }, { record: (event) => events.push(event) })
  assert.deepEqual(['S1', 'S2', 'S3', 'S4'].map((stage) => stageRoundOf(flow, stage)), [1, 2, 2, 2])
  assert.equal(flow.stage, 'S2')
  assert.equal(flow.gateBlockers, null)
  assert.equal(flow.reviewDefects, null)
  assert.equal(flow.gateWaitReason, null)
  assert.equal(flow.gateRecovered, null)
  assert.equal(flow.stages.S2.gateRequested, null)
  assert.equal(flow.rollbacks.last.note, '补齐评审证据')
  assert.equal(events.at(-1).detail.toRound, 2)
  assert.deepEqual(events.at(-1).detail.diagnostics.blockers, ['旧自动放行阻塞'])
  const restored = repairFlow(structuredClone(flow))
  const receipt = gateReceiptOf(restored, 'gate-old')
  assert.equal(receipt.decision, 'reject')
  assert.equal(receipt.stage, 'S3')
  assert.equal(Object.hasOwn(receipt, 'round'), false)
  assert.equal(Object.hasOwn(receipt, 'diagnostics'), false)
  const historical = restored.gateReceipts['gate-old']
  assert.equal(historical.round, 1)
  assert.equal(historical.diagnostics.waitReason, 'timeout')
  assert.deepEqual(historical.diagnostics.defects, ['旧交件缺陷'])
  assert.equal(stageRoundOf(restored, 'S2'), 2)
})

test('N19 · 返回同名阶段后，旧等待超时不会收尾新门禁', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'flowgate-n19-'))
  try {
    const flow = createFlow({ sessionId: 'n19-wait', cwd, preset: 'strict' })
    flow.stage = 'S2'
    flow.stages.S2.status = 'active'
    let resolveWait
    const service = { gates: { has: () => false, wait: () => new Promise((resolve) => { resolveWait = resolve }) }, gateWaitMs: () => 1000 }
    const waiting = awaitGate(service, flow, flow.sessionId, 'gate', {}, 'S2')
    const oldRequest = gateRequestOf(flow.stages.S2)
    rollbackTo(flow, 'S2', { trigger: 'command-denied' }, { record: () => {} })
    const current = markGateRequested(flow, 'gate')
    assert.notEqual(current.id, oldRequest.id)
    assert.equal(isCurrentStageRound(flow, 'S2', 1), false)
    resolveWait({ kind: 'timeout' })
    assert.deepEqual(await waiting, { kind: 'stale', stage: 'S2' })
    assert.equal(gateRequestOf(flow.stages.S2).id, current.id)
    assert.equal(gateRequestOf(flow.stages.S2).endKind, null)
    assert.equal(flow.gateWaitReason, null)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('N19 · S1 改需求开启新轮，保留已答追问和旧 gateId 回执', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'flowgate-n19-doc-'))
  try {
    const flow = createFlow({ sessionId: 'n19-doc', cwd, preset: 'strict' })
    const answer = { questionId: 'answered', stage: 'S1', round: 1, question: '是否保留？', selected: ['保留'], custom: '' }
    flow.grill = { pending: { id: 'pending', stage: 'S1', round: 1 }, answered: [answer] }
    flow.doc.at = new Date().toISOString()
    const old = markGateRequested(flow, 'doc')
    decideDoc({}, flow, flow.sessionId, 'revise', { revisionNote: '修改范围' })
    assert.equal(stageRoundOf(flow, 'S1'), 2)
    assert.equal(flow.grill.pending, null)
    assert.deepEqual(flow.grill.answered, [answer])
    assert.equal(flow.gateReceipts[old.id].round, 1)
    assert.match(gateReceiptOf(flow, old.id).message, /修改范围/)
    const restored = repairFlow({ ...flow, grill: { ...flow.grill, pending: { id: 'pending', round: 1 } }, gateBlockers: { stage: 'S1', round: 1, items: ['旧轮'] } })
    assert.equal(restored.grill.pending, null)
    assert.equal(restored.gateBlockers, null)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
