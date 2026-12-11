import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

import { gateBlockerPlan, gateBlockers } from '../lib/flow.js'
import { gateAutoBlockedPayload } from '../lib/decisions.js'

const ROOT = fileURLToPath(new URL('../', import.meta.url))

function flowOf(over = {}) {
  return {
    stage: 'S2',
    cwd: ROOT,
    preset: 'fast',
    scopeCycle: { pendingCommands: [] },
    scope: { data: { in_scope: { commands: ['npm test'] } } },
    devChanges: null,
    snapshot: null,
    review: null,
    test: null,
    closure: null,
    events: [],
    ...over,
  }
}

test('待补命令不改变 S2 的阻塞项与下一步', () => {
  const flow = flowOf({ scopeCycle: { pendingCommands: [{ command: 'npm run build' }] } })
  assert.deepEqual(gateBlockerPlan(flow, 'S2'), gateBlockerPlan(flowOf(), 'S2'))
})

test('S1 还没交对齐确认：下一步直接点名 flowgate_doc', () => {
  const plan = gateBlockerPlan(flowOf({ stage: 'S1', scopeCycle: {} }), 'S1')
  assert.equal(plan.items.length, plan.steps.length)
  assert.deepEqual(plan.items, ['还没有提交待冻结的 scope'])
  assert.match(plan.steps[0], /flowgate_doc/)
})

test('待补命令不改变 S1 的阻塞项与下一步', () => {
  const flow = flowOf({ stage: 'S1', scopeCycle: { pendingCommands: [{ command: 'npm run build' }] } })
  assert.deepEqual(gateBlockerPlan(flow, 'S1'), gateBlockerPlan(flowOf({ stage: 'S1' }), 'S1'))
})

test('没有待补命令时不再出现 flowgate_commands', () => {
  const plan = gateBlockerPlan(flowOf(), 'S2')
  assert.equal(plan.items.length, plan.steps.length)
  assert.ok(!plan.steps.some((step) => step.includes('flowgate_commands')))
})

test('S3 / S4 的校验拦下时，下一步点名对应工具', () => {
  const s3 = gateBlockerPlan(flowOf({ stage: 'S3', review: null }), 'S3')
  assert.equal(s3.items.length, s3.steps.length)
  assert.match(s3.steps[0], /flowgate_review/)
  const s4 = gateBlockerPlan(flowOf({ stage: 'S4', test: null }), 'S4')
  assert.equal(s4.items.length, s4.steps.length)
  assert.match(s4.steps[0], /flowgate_test/)
})

test('gateBlockers 仍只返回文本，旧的调用方不受影响', () => {
  const flow = flowOf({ stage: 'S1', scopeCycle: {} })
  assert.deepEqual(gateBlockers(flow, 'S1'), gateBlockerPlan(flow, 'S1').items)
})

test('halt 回执：nextSteps 与 blockers 同序同长，note 逐条带上动作', () => {
  const payload = gateAutoBlockedPayload({
    blockers: ['第一条', '第二条'],
    nextSteps: ['第一步', undefined],
    request: { id: 'g-1' },
  })
  assert.deepEqual(payload.nextSteps, ['第一步', ''])
  assert.match(payload.note, /（1）第一条 → 第一步/)
  assert.match(payload.note, /（2）第二条/)
  assert.match(payload.note, /按每一条给的下一步/)
  assert.equal(payload.gateId, 'g-1')
})
