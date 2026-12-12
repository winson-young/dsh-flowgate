import assert from 'node:assert/strict'
import test from 'node:test'
import { statusWaitAndNext } from '../lib/index.js'

function flowAt(stage, fields = {}) {
  return {
    stage,
    gateMode: 'auto',
    stages: { [stage]: {} },
    scope: { frozen: true, data: { in_scope: { files_expected_to_change: ['src/allowed.js'] } } },
    scopeCycle: { pendingFiles: [{ path: 'src/other.js', stage: 'S2' }] },
    ...fields,
  }
}

test('G84：仅 S2 把待补文件列为等待项，处理动作与门禁共用', () => {
  const s2 = statusWaitAndNext(flowAt('S2'), {})
  assert.equal(s2.wait, '待补文件的处理结果')
  assert.match(s2.next, /flowgate_files/)
  for (const stage of ['S3', 'S4']) {
    const outcome = statusWaitAndNext(flowAt(stage), {})
    assert.equal(outcome.wait, '无')
    assert.match(outcome.next, stage === 'S3' ? /flowgate_review/ : /flowgate_test/)
  }
})

test('G84：真正的自动阻塞优先于签收提示', () => {
  const flow = flowAt('S1', { doc: { at: 'now' }, stages: { S1: { gate: 'pending' } } })
  const gateRequest = { id: 'gate' }
  assert.deepEqual(statusWaitAndNext(flow, { gateRequest, autoBlocked: { nextSteps: ['修正当前交件'] } }), {
    wait: '阻塞项处理', next: '修正当前交件',
  })
  assert.equal(statusWaitAndNext(flow, { gateRequest }).wait, '用户签收')
})

test('G84：写盘异常和增补轮继续给出实际的处理动作', () => {
  const pause = { resumeHint: '继续开发' }
  assert.equal(statusWaitAndNext(flowAt('S2', { persistError: {} }), { pause }).wait, '状态写盘恢复')
  assert.equal(statusWaitAndNext(flowAt('S2'), { pause }).wait, '用户在工作台点「恢复」')
  const supplement = { remaining: ['npm test'], assigned: [] }
  const outcome = statusWaitAndNext(flowAt('S1'), { supplement })
  assert.equal(outcome.wait, 'S1 增补轮的门禁判定')
  assert.match(outcome.next, /flowgate_supplement/)
})
