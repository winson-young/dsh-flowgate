import assert from 'node:assert/strict'
import test from 'node:test'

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
  summaryLine,
} from '../lib/rollback.js'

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
  assert.equal(repaired.last, null)
  assert.deepEqual(repaired.log.map((item) => item.id), ['RB-1'], '没有 trigger 的条目不是退回单')
  // total 丢了但分档合计还在：total 取各下界的最大值（分档合计 2 > log 1 条），
  // 否则下一张单会从 RB-1 重新编号，与账上已有的单撞号。
  assert.equal(repaired.total, 2)
  const next = noteRollback(repaired, makeOrder({ trigger: 'user' }))
  assert.equal(next.last.id, 'RB-3', '编号接着账上已有的单往下走')
  // 脏字段不顺着工具 schema（additionalProperties: false）漏出去。
  assert.deepEqual(Object.keys(repaired.log[0]).sort(), ['at', 'evidence', 'from', 'id', 'note', 'reason', 'redirected', 'requestedTo', 'to', 'trigger'])
  assert.deepEqual(repairRollbacks('nonsense'), emptyRollbacks())
})

test('空账每次都是新对象，界面兜底不会互相串改', () => {
  const a = emptyRollbacks()
  const b = emptyRollbacks()
  assert.notEqual(a, b)
  a.byTrigger.user = 1
  assert.deepEqual(b.byTrigger, {})
})
