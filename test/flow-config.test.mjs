import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { awaitGate } from '../lib/decisions.js'
import { activeRules, createFlow, gateValidation, repairFlow, stageRoundOf } from '../lib/flow.js'
import { WorkbenchService } from '../lib/index.js'
import { readSnapshots } from '../lib/snapshot.js'
import { STAGES } from '../lib/stages.js'
import { commitStrict } from '../lib/write.js'
import { builtinStageItems, stageConfig } from '../lib/workspace.js'

const idFor = (stage) => 'n10-' + stage.toLowerCase()
const stageDefaults = (name) => Object.fromEntries(STAGES.map((stage) => [stage, {
  ids: [idFor(stage)],
  custom: [{ id: idFor(stage), name, description: name }],
  edits: [{ ...builtinStageItems(stage)[0], name }],
}]))

function workspace(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-flowgate-n10-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  return cwd
}

const stored = (cwd, flow) => readSnapshots(cwd).find((entry) => entry.id === flow.id)

test('四阶段共享固定规则层，宿主重启仍使用原快照', (t) => {
  const cwd = workspace(t)
  const service = new WorkbenchService({})
  service.setWorkspaceStages(cwd, stageDefaults('初版'))
  const flow = service.start('first', cwd, '初版流程', 'fast')
  const revision = flow.ruleConfig.revision
  assert.equal(service.view('first').ruleConfig.adoption, null)
  service.setWorkspaceStages(cwd, stageDefaults('后续版'))
  // G69：同一片目录同一时刻只允许一条活流程，所以「采用新版规则层」的那条流程另起一个目录。
  // 规则层的 revision 由配置内容决定、与目录无关，跨目录同样能验「后开的流程不吃旧快照」。
  const laterCwd = workspace(t)
  service.setWorkspaceStages(laterCwd, stageDefaults('后续版'))
  const next = service.start('second', laterCwd, '后续流程', 'fast')
  assert.notEqual(next.ruleConfig.revision, revision)
  const restarted = new WorkbenchService({})
  restarted.hydrate(cwd)
  const retained = restarted.require('first')
  const laterWorkspace = restarted.workspaceOf(cwd)
  const view = restarted.view('first')
  assert.equal(view.ruleConfig.revision, revision)
  for (const stage of STAGES) {
    assert.deepEqual(view.stageConfigs[stage], stageConfig(retained, stage, laterWorkspace))
    assert.deepEqual(view.stageConfigs[stage].ids, [idFor(stage)])
    assert.equal(view.stageConfigs[stage].catalog.find((entry) => entry.id === idFor(stage)).name, '初版')
    const builtinId = builtinStageItems(stage)[0].id
    assert.equal(view.stageConfigs[stage].catalog.find((entry) => entry.id === builtinId).name, '初版')
  }
  assert.deepEqual(activeRules(retained, laterWorkspace), [idFor('S2')])
  retained.overrides.rules = []
  assert.deepEqual(activeRules(retained, laterWorkspace), [])
})

test('空规则层是快照，档位、流程覆盖和即时等待设置各走原入口', (t) => {
  const cwd = workspace(t)
  const service = new WorkbenchService({})
  const flow = service.start('empty', cwd, '首次启动', 'fast')
  const initial = service.view('empty')
  service.setWorkspaceGateWaitMinutes(cwd, 23)
  assert.equal(service.gateWaitMs(flow), 23 * 60_000)
  assert.equal(service.view('empty').ruleConfig.adoption, null)
  service.setWorkspaceStages(cwd, stageDefaults('新规则'))
  assert.deepEqual(service.view('empty').stageConfigs, initial.stageConfigs)
  flow.preset = 'strict'
  const strict = createFlow({ sessionId: 'strict', cwd, title: '严格档', preset: 'strict' })
  assert.deepEqual(activeRules(flow, service.workspaceOf(cwd)), activeRules(strict))
})

test('旧活动快照只在首次恢复时固定，旧历史仍能兼容解析', (t) => {
  const cwd = workspace(t)
  const service = new WorkbenchService({})
  const flow = service.start('legacy', cwd, '旧流程', 'fast')
  delete flow.ruleConfig
  // 落一份「旧流程没有 ruleConfig」的盘上状态：恢复时应当回填，而不是崩。
  commitStrict(flow, () => {}, '测试：落盘缺少 ruleConfig 的旧流程')
  service.setWorkspaceStages(cwd, stageDefaults('恢复时'))
  const legacy = repairFlow(stored(cwd, flow))
  assert.equal(legacy.ruleConfig, null)
  assert.deepEqual(activeRules(legacy, service.workspaceOf(cwd)), [idFor('S2')])
  const restarted = new WorkbenchService({})
  restarted.hydrate(cwd)
  const migrated = restarted.require('legacy')
  assert.equal(stored(cwd, flow).ruleConfig.revision, migrated.ruleConfig.revision)
  restarted.setWorkspaceStages(cwd, {})
  assert.deepEqual(activeRules(migrated, restarted.workspaceOf(cwd)), [idFor('S2')])
})

test('采用校验候选版本及流程阶段轮次，原子重开 S1 并唤醒旧门禁', async (t) => {
  const cwd = workspace(t)
  const service = new WorkbenchService({})
  const flow = service.start('adopt', cwd, '采用新规则', 'fast')
  flow.stage = 'S2'
  flow.stages.S2.status = 'active'
  flow.stages.S2.gate = 'pending'
  // fast 档默认自动通过：auto 模式下这一关有阻塞项会当场返回（G57），根本不会挂起，
  // 也就没有「旧门禁被唤醒」这件事可验。这条用例要的是挂起 + 唤醒，所以显式切回每步确认。
  flow.gateMode = 'manual'
  const before = Object.fromEntries(STAGES.map((stage) => [stage, stageRoundOf(flow, stage)]))
  service.setWorkspaceStages(cwd, stageDefaults('第二版'))
  const stale = service.view('adopt').ruleConfig.adoption
  service.setWorkspaceStages(cwd, stageDefaults('第三版'))
  assert.throws(() => service.adoptWorkspaceConfig(flow, stale), /工作区规则已变化/)
  const expected = service.view('adopt').ruleConfig.adoption
  assert.throws(() => service.adoptWorkspaceConfig(flow, { ...expected, flowId: 'different' }), /阶段轮次已变化/)
  assert.throws(() => service.adoptWorkspaceConfig(flow, { ...expected, round: expected.round + 1 }), /阶段轮次已变化/)
  const waiting = awaitGate(service, flow, flow.sessionId, 'gate', {}, 'S2')
  service.adoptWorkspaceConfig(flow, expected)
  assert.equal((await waiting).receipt.decision, 'reopened')
  assert.equal(flow.stage, 'S1')
  assert.equal(flow.ruleConfig.revision, expected.revision)
  assert.equal(stored(cwd, flow).ruleConfig.revision, expected.revision)
  assert.equal(service.view('adopt').ruleConfig.adoption, null)
  for (const stage of STAGES) assert.equal(stageRoundOf(flow, stage), before[stage] + 1)
  assert.throws(() => service.adoptWorkspaceConfig(flow, expected), /阶段轮次已变化/)
})

// ── FD-06：门禁决定的枚举口径 ────────────────────────────────────────────────
// 白名单外的决定不再按「无需校验」放行：以前 return null，passGate 拿到 null
// 会走 else 分支把阶段写成 passed——一个拼错的按钮值等于万能钥匙。
test('FD-06：gateValidation 对认不出的决定抛人话错误，back 按无需校验放行', () => {
  const s4 = { stage: 'S4', test: { id: 'report-1' } }
  assert.throws(() => gateValidation(s4, 'bogus'), /未知的门禁决定：bogus.*只接受 pass \/ skip \/ accept-risk \/ accept-advisories/)
  assert.equal(gateValidation(s4, 'back'), null, 'back 是退回单，trigger / reason 由 decideGate 另行校验')
  assert.throws(() => gateValidation({ stage: 'S2' }, 'pass'), /还没有提交开发摘要/)
})
