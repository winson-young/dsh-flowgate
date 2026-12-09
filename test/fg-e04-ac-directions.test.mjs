import assert from 'node:assert/strict'
import test from 'node:test'
import { acceptanceLedger, normalizeAc } from '../lib/acceptance.js'
import { resolveDirections } from '../lib/flow.js'
import { countPointResults } from '../lib/notes.js'
import { archiveDirectionPoints } from '../lib/subagents.js'

// ---------------------------------------------------------------------------
// FG-E04：S4 的测试计划曾只读方向目录。
//
// 用户在 S1 批准的验收标准一条都不进测试计划，报告却另有一套 acceptance 账本：
// 两边各记各的缺口，工作台并排两个进度，fast 档位把方向全部关掉时 S4 还会
// 报「没有启用的测试方向」。这里直接调纯函数 resolveDirections / 归档层，
// 把「每条 AC 都是一个带编号的要点」钉在计划本身。
// ---------------------------------------------------------------------------

const CRITERIA = [
  { id: 'AC-1', when: '输入超过 40 个字', then: '给出字数提示', verification: { method: 'unit', commands: ['npm run test:text'] } },
  { id: 'AC-2', when: '保存失败', then: '显示错误', verification: { method: 'manual' } },
]

function flowWith(acceptance_criteria = CRITERIA, patch = {}) {
  return { preset: 'fast', scope: { data: { acceptance_criteria } }, ...patch }
}

const scoped = (flow) => resolveDirections(flow, {}).find((direction) => direction.source === 'scope')

test('FG-E04：方向全部关掉时，scope 的验收标准自己就是一个测试方向', () => {
  const flow = flowWith(CRITERIA, { overrides: { directions: [] } })
  const directions = resolveDirections(flow, {})
  assert.equal(directions.length, 1)
  const direction = directions[0]
  assert.equal(direction.id, 'acceptance')
  assert.equal(direction.source, 'scope')
  assert.equal(direction.name, '验收标准（来自本次 scope）')
  assert.deepEqual(direction.pointPlan.map((point) => point.id), ['AC-1', 'AC-2'])
  assert.equal(direction.pointPlan[0].point, '输入超过 40 个字 → 给出字数提示（命令：npm run test:text）')
  assert.equal(direction.pointPlan[1].point, '保存失败 → 显示错误（人工核验）')
})

test('FG-E04：内置方向照旧在前，验收标准方向追加在最后', () => {
  const directions = resolveDirections(flowWith(CRITERIA), {})
  assert.equal(directions[0].id, 'smoke')
  assert.equal(directions[directions.length - 1].id, 'acceptance')
  assert.equal(directions[directions.length - 1].source, 'scope')
})

test('FG-E04：没有 when / then 时回落到验证步骤，不丢要点', () => {
  const flow = flowWith([{ id: 'AC-9', verification: { method: 'manual', procedure: '人工检查文案' } }])
  const point = scoped(flow).pointPlan[0]
  assert.equal(point.id, 'AC-9')
  assert.equal(point.point, '人工检查文案（人工核验）')
})

test('FG-E04：scope 没冻结或没有验收标准时不造方向', () => {
  assert.equal(scoped({ preset: 'fast' }), undefined)
  assert.equal(scoped(flowWith([])), undefined)
})

test('FG-E04：要点编号与验收账本用同一个字符串（大写规范化后互引）', () => {
  const flow = flowWith([{ id: 'ac-1', when: '输入超过 40 个字', then: '给出字数提示', verification: { method: 'unit', commands: ['npm run test:text'] } }])
  const point = scoped(flow).pointPlan[0]
  const ledgerItem = acceptanceLedger(flow).items[0]
  assert.equal(point.id, 'AC-1')
  assert.equal(ledgerItem.id, 'ac-1')
  assert.equal(normalizeAc(ledgerItem.id), point.id)
})

test('FG-E04：漏交的验收标准要点被补记未覆盖并点名是哪条 AC', () => {
  const direction = scoped(flowWith(CRITERIA))
  const archived = archiveDirectionPoints(direction, [])
  assert.equal(archived.length, 2)
  assert.equal(archived[0].id, 'AC-1')
  assert.equal(archived[0].result, 'uncovered')
  assert.match(archived[0].detail, /这条验收标准没有提交测试要点结果/)
})

test('FG-E04：提交 pass 的结果按 AC 编号归位并计数通过', () => {
  const direction = scoped(flowWith(CRITERIA))
  const archived = archiveDirectionPoints(direction, [{ id: 'AC-1', result: 'pass', detail: '单测通过' }])
  assert.equal(archived.find((point) => point.id === 'AC-1').result, 'pass')
  assert.equal(archived.find((point) => point.id === 'AC-2').result, 'uncovered')
  assert.equal(countPointResults(archived).pass, 1)
})

test('FG-E04：计划编号稳定，重复解析不会换编号', () => {
  const first = scoped(flowWith(CRITERIA)).pointPlan.map((point) => point.id)
  const second = scoped(flowWith(CRITERIA)).pointPlan.map((point) => point.id)
  assert.deepEqual(first, second)
})