import assert from 'node:assert/strict'
import test from 'node:test'
import { workspaceActionsOf } from '../lib/routes.js'

// ---------------------------------------------------------------------------
// R12：门禁动作按阶段裁剪。
//
// 以前的形态：workspaceActionsOf 无论走到哪一阶段都返回同一组七个键，
// 于是 S1 的视图里能读到 passReview、S4 的视图里能读到 acceptAdvisories。
// 它们当然都 allowed=false，但界面必须逐处记得判，漏一处就是
// 「按钮能点、点下去报错」——判据 4 说的正是这个：门禁不能更容易被点过而不更容易被核对。
//
// 这一套只喂纯函数，不搭宿主：它钉的是「这一屏有哪些决策」本身，
// 而不是某个按钮长什么样。
// ---------------------------------------------------------------------------

function makeFlow(stage, patch = {}) {
  return {
    id: 'f_stage_actions',
    stage,
    preset: 'fast',
    finished: false,
    cancelled: false,
    stages: { S1: {}, S2: {}, S3: {}, S4: {} },
    doc: null,
    scope: null,
    scopeCycle: null,
    reviewDefects: null,
    review: null,
    test: null,
    devChanges: null,
    snapshot: null,
    ...patch,
  }
}

const keysOf = (flow, attached = true) => Object.keys(workspaceActionsOf(flow, {}, attached)).sort()

test('R12：S1 只放对齐确认的两个决策，不放评审与测试的门禁', () => {
  const actions = workspaceActionsOf(makeFlow('S1'), {})
  assert.deepEqual(Object.keys(actions).sort(), ['docApprove', 'docRevise', 'pauseControl', 'preset', 'upgrade'])
  // 旧实现这里能读到 passReview / acceptRisk / acceptAdvisories / requestRevision。
  for (const key of ['passReview', 'acceptRisk', 'acceptAdvisories', 'requestRevision', 'passDev', 'passTest']) {
    assert.equal(actions[key], undefined, key)
  }
})

test('R12：S2 只放开发门禁，不放评审补证据', () => {
  const actions = workspaceActionsOf(makeFlow('S2'), {})
  assert.deepEqual(Object.keys(actions).sort(), ['passDev', 'pauseControl', 'preset', 'upgrade'])
  assert.equal(actions.requestRevision, undefined, 'S2 的缺陷不能借用 S3 的补证据动作')
  assert.equal(actions.passReview, undefined)
})

test('R12：S3 放评审四个决策，不放开发与测试门禁', () => {
  const actions = workspaceActionsOf(makeFlow('S3'), {})
  assert.deepEqual(Object.keys(actions).sort(),
    ['acceptAdvisories', 'acceptRisk', 'passReview', 'pauseControl', 'preset', 'requestRevision', 'upgrade'])
  assert.equal(actions.passDev, undefined)
  assert.equal(actions.passTest, undefined)
  assert.equal(actions.docApprove, undefined)
})

test('R12：S4 放测试门禁与补证据，不放评审通过', () => {
  const actions = workspaceActionsOf(makeFlow('S4'), {})
  assert.deepEqual(Object.keys(actions).sort(), ['passTest', 'pauseControl', 'preset', 'requestRevision', 'upgrade'])
  assert.equal(actions.passReview, undefined)
  assert.equal(actions.acceptAdvisories, undefined, 'S4 没有可豁免的评审建议')
  assert.equal(actions.acceptRisk, undefined)
})

test('R12：结束态没有任何决策，档位与暂停也不出现', () => {
  assert.deepEqual(workspaceActionsOf(makeFlow('S4', { finished: true }), {}), {})
  assert.deepEqual(workspaceActionsOf(makeFlow('S1', { finished: true }), {}), {})
})

test('R12：未附着的流程不给暂停控制，附着的才给', () => {
  assert.equal(workspaceActionsOf(makeFlow('S2'), {}, false).pauseControl, undefined)
  assert.equal(workspaceActionsOf(makeFlow('S2', { cancelled: true }), {}).pauseControl, undefined)
  assert.equal(workspaceActionsOf(makeFlow('S2'), {}).pauseControl.action, 'pause')
  assert.equal(workspaceActionsOf(makeFlow('S2', { pausedAt: '2026-12-06T10:00:00Z' }), {}).pauseControl.action, 'resume')
})

test('R12：产物没交时，每个阶段说的是自己缺的那一件', () => {
  const s1 = workspaceActionsOf(makeFlow('S1'), {})
  assert.equal(s1.docApprove.allowed, false)
  assert.match(s1.docApprove.reason, /当前没有待确认的对齐确认/)
  const s2 = workspaceActionsOf(makeFlow('S2'), {})
  assert.equal(s2.passDev.allowed, false)
  assert.match(s2.passDev.reason, /门禁还没开/)
  const s3 = workspaceActionsOf(makeFlow('S3'), {})
  assert.equal(s3.passReview.allowed, false)
  assert.match(s3.passReview.reason, /当前没有可确认的评审报告/)
  const s4 = workspaceActionsOf(makeFlow('S4'), {})
  assert.equal(s4.passTest.allowed, false)
  assert.match(s4.passTest.reason, /当前没有可确认的测试报告/)
})

test('R12：对齐确认已交且未决策时，批准与修改都可以点', () => {
  const actions = workspaceActionsOf(makeFlow('S1', { doc: { html: '<p>需求</p>', decision: null } }), {})
  assert.equal(actions.docApprove.allowed, true)
  assert.equal(actions.docApprove.reason, '')
  assert.equal(actions.docRevise.allowed, true)
  assert.equal(actions.docApprove.payload.decision, 'approve')
  assert.equal(actions.docRevise.payload.decision, 'revise')
})

test('R12：补证据只在真的有缺陷记录时可点', () => {
  const empty = workspaceActionsOf(makeFlow('S3'), {})
  assert.equal(empty.requestRevision.allowed, false)
  assert.match(empty.requestRevision.reason, /当前没有需要补证据的报告/)
  const defects = { kind: 'review', at: '2026-12-06T10:00:00Z', items: [{ id: 'x' }] }
  const blocked = workspaceActionsOf(makeFlow('S3', { reviewDefects: defects }), {})
  assert.equal(blocked.requestRevision.allowed, true)
  assert.equal(blocked.requestRevision.reason, '')
  // S4 的缺陷也写在同一个字段里（decisions.js 的 next.reviewDefects = blocked），所以 S4 同样可点。
  const s4 = workspaceActionsOf(makeFlow('S4', { reviewDefects: defects }), {})
  assert.equal(s4.requestRevision.allowed, true)
})
