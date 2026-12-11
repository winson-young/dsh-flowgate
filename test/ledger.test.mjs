import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reviewAdvisoriesOf } from '../lib/advisories.js'
import { targetDenial } from '../lib/guard.js'

const scope = { frozen: true, data: { in_scope: { files_expected_to_change: ['a.js'] }, acceptance_criteria: [{ id: 'AC-1' }] } }
const minorDefect = { file: 'a.js', resolvedFile: 'a.js', line: 3, summary: '空编号仍被计数', severity: 'MINOR', kind: 'defect', blocking: false, ac: 'AC-1', acMatched: true, fileInScope: true }

test('已核实的范围内次要缺陷可退回，范围外建议和用户豁免仍能查到', () => {
  const outside = { ...minorDefect, file: 'b.js', resolvedFile: 'b.js', summary: '范围外问题' }
  const flow = { cwd: process.cwd(), scope, review: { angles: [{ findings: [minorDefect, outside] }] } }
  const first = reviewAdvisoriesOf(flow)
  assert.equal(first.open, 2)
  assert.equal(first.actionable, 1)
  flow.findings = reconcileLedger({ submitted: [minorDefect, outside], round: 1 }).entries
  flow.review = null
  assert.deepEqual(reviewAdvisoriesOf(flow), first, '退回清空当前报告后账本仍能定位缺陷')
  flow.findings = waiveFindings(flow.findings, [findingId(minorDefect)])
  const remaining = reviewAdvisoriesOf(flow)
  assert.equal(remaining.open, 1)
  assert.equal(remaining.actionable, 0)
  assert.equal(remaining.items.find((item) => item.id === findingId(minorDefect)).state, 'waived')
})

test('风险签收仅适用当前评审和快照，重复发现不能盖掉未核实状态', () => {
  const unverified = { ...minorDefect, line: 7, unverified: true }
  const flow = {
    cwd: process.cwd(), scope,
    review: { id: 'review-1', snapshot: { id: 'version-1' }, angles: [{ findings: [unverified, minorDefect] }] },
    stage: 'S4',
    stages: { S3: { status: 'accepted_with_risk', gate: 'risk_accepted', reviewOverrides: {
      by: 'risk', reviewId: 'review-1', version: 'old-version', at: '2026-12-11T00:00:00.000Z',
      blocking: 0, blockingFindingIds: [], unverifiedAngles: [], unverifiedDefectIds: [findingId(unverified)],
      dropped: false, coverage: false, rejectedOnly: false, droppedAngles: [], coverageAngles: [], rejectedAngles: [],
    } } },
  }
  const pending = reviewAdvisoriesOf(flow)
  assert.equal(pending.needsEvidence, 1)
  assert.equal(pending.openDefects, 1)
  assert.equal(pending.actionable, 0)
  assert.equal(pending.items[0].line, 7)
  flow.stages.S3.reviewOverrides.version = 'version-1'
  const accepted = reviewAdvisoriesOf(flow)
  assert.equal(accepted.needsEvidence, 0)
  assert.equal(accepted.items[0].state, 'risk_accepted')
  assert.equal(accepted.items[0].unverified, true)
  flow.review.id = 'review-2'
  assert.equal(reviewAdvisoriesOf(flow).needsEvidence, 1)
})

test('拒写提示指向当前阶段的出口，范围内文件也不能在评审或测试阶段编辑', () => {
  const cwd = process.cwd()
  for (const stage of ['S3', 'S4']) {
    const denied = targetDenial({ cwd, stage, scope }, { path: 'a.js' }, cwd)
    assert.match(denied, /「退回开发修复」回到 S2/)
    assert.doesNotMatch(denied, /S1 门禁/)
  }
  assert.match(targetDenial({ cwd, stage: 'S1', scope }, { path: 'a.js' }, cwd), /提交对齐确认/)
  assert.equal(targetDenial({ cwd, stage: 'S2', scope }, { path: 'a.js' }, cwd), null)
})
import {
  findingId, hunkRanges, ledgerSummary, normalizeSummary, observeStall,
  reconcileLedger, touchedByHunk, visibleEntries, waiveFindings,
} from '../lib/ledger.js'

test('findingId 只认文件与摘要，不认行号与标点', () => {
  const a = findingId({ file: 'a/b.js', line: 3, summary: '[run · 未引用] 没有校验 第 3 行' })
  const b = findingId({ file: './a/b.js', line: 99, summary: '[run · 未引用] 没有校验 第 88 行' })
  assert.equal(a, b)
  assert.notEqual(a, findingId({ file: 'a/b.js', line: 3, summary: '[run · 未引用] 校验了' }))
  // 同一个文件用反斜杠写还是同一个 id：Windows 上两种写法都会出现。
  assert.equal(a, findingId({ file: 'a\\b.js', line: 3, summary: '[run · 未引用] 没有校验 第 3 行' }))
})

test('normalizeSummary 去掉行号与标点', () => {
  assert.equal(normalizeSummary('[run] 第 12 行：没有校验。'), 'run没有校验')
})

test('hunkRanges 不给删除行分配新行号', () => {
  const ranges = hunkRanges([{ file: 'a.js', start: 10, lines: [
    { kind: 'del', text: 'x' }, { kind: 'ctx', text: 'y' }, { kind: 'add', text: 'z' },
  ] }])
  assert.equal(touchedByHunk(ranges, 'a.js', 10), true)
  assert.equal(touchedByHunk(ranges, 'a.js', 11), true)
  assert.equal(touchedByHunk(ranges, 'a.js', 12), false)
})

test('第一轮新增，第二轮同一处变 persisting 并累计轮数', () => {
  const finding = { file: 'a.js', line: 10, summary: '[run] 没校验', severity: 'MAJOR' }
  const first = reconcileLedger({ entries: [], submitted: [finding], hunks: [], round: 1 })
  assert.equal(first.entries.length, 1)
  assert.equal(first.entries[0].state, 'open')
  assert.equal(first.entries[0].rounds, 1)
  assert.deepEqual(first.added, [first.entries[0].id])
  // 行号变了但摘要还是同一处：必须落回同一个 id，而不是又开一案。
  const second = reconcileLedger({ entries: first.entries, submitted: [{ ...finding, line: 12 }], hunks: [], round: 2 })
  assert.equal(second.entries.length, 1)
  assert.equal(second.entries[0].state, 'persisting')
  assert.equal(second.entries[0].rounds, 2)
  assert.equal(second.entries[0].lastSeenRound, 2)
  assert.equal(second.entries[0].firstSeenRound, 1)
  assert.equal(ledgerSummary(second.entries).worstStreak, 2)
})

test('同轮重复发现只更新位置、不增加持续轮数', () => {
  const finding = { file: 'a.js', line: 10, summary: '没有校验', severity: 'MAJOR' }
  const first = reconcileLedger({ submitted: [finding, finding], round: 1 })
  const revised = reconcileLedger({ entries: first.entries, submitted: [{ ...finding, line: 11 }], round: 1 })
  assert.equal(revised.entries.length, 1)
  assert.equal(revised.entries[0].line, 11)
  assert.equal(revised.entries[0].rounds, 1)
  assert.equal(revised.entries[0].state, 'open')
  assert.deepEqual(revised.persisting, [])
})

test('本轮 hunk 覆盖了它所在的行就判 fixed', () => {
  const finding = { file: 'a.js', line: 10, summary: '[run] 没校验', severity: 'MAJOR' }
  const first = reconcileLedger({ entries: [], submitted: [finding], hunks: [], round: 1 })
  const hunks = [{ file: 'a.js', start: 9, lines: [{ kind: 'ctx' }, { kind: 'add' }, { kind: 'add' }] }]
  const second = reconcileLedger({ entries: first.entries, submitted: [], hunks, round: 2 })
  assert.equal(second.entries[0].state, 'fixed')
  assert.equal(second.entries[0].fixedRound, 2)
})

test('fixed 之后再次上报当成新开的一案', () => {
  const finding = { file: 'a.js', line: 10, summary: '[run] 没校验', severity: 'MAJOR' }
  const first = reconcileLedger({ entries: [], submitted: [finding], hunks: [], round: 1 })
  const hunks = [{ file: 'a.js', start: 10, lines: [{ kind: 'add' }] }]
  const fixed = reconcileLedger({ entries: first.entries, submitted: [], hunks, round: 2 })
  const again = reconcileLedger({ entries: fixed.entries, submitted: [finding], hunks: [], round: 3 })
  assert.equal(again.entries[0].state, 'open')
  assert.equal(again.entries[0].rounds, 1)
  assert.equal(again.entries[0].firstSeenRound, 3)
})

test('本轮改动覆盖了它、同轮又报出来：算持续，轮数累加而不是重开一案', () => {
  const finding = { file: 'a.js', line: 10, summary: '[run] 没校验', severity: 'MAJOR' }
  const first = reconcileLedger({ entries: [], submitted: [finding], hunks: [], round: 1 })
  const second = reconcileLedger({ entries: first.entries, submitted: [finding], hunks: [], round: 2 })
  // 第三轮：开发动了这一行，评审看完说还是不对——两件事同时发生。
  // 这恰恰是最该看「已经反复了几轮」的时刻，不能当成新开的一案。
  const hunks = [{ file: 'a.js', start: 10, lines: [{ kind: 'add' }] }]
  const third = reconcileLedger({ entries: second.entries, submitted: [finding], hunks, round: 3 })
  assert.equal(third.entries.length, 1)
  assert.equal(third.entries[0].state, 'persisting')
  assert.equal(third.entries[0].rounds, 3)
  assert.equal(third.entries[0].firstSeenRound, 1)
  // 活过来了就不能留着「第几轮判死」的标记。
  assert.equal(third.entries[0].fixedRound, undefined)
  assert.deepEqual(third.added, [])
  assert.deepEqual(third.persisting, [third.entries[0].id])
  assert.equal(ledgerSummary(third.entries).worstStreak, 3)
  // 连续多轮「改了还报」要一路累加，不能下一轮又被清零。
  const fourth = reconcileLedger({ entries: third.entries, submitted: [finding], hunks, round: 4 })
  assert.equal(fourth.entries[0].rounds, 4)
  assert.equal(fourth.entries[0].state, 'persisting')
  assert.equal(fourth.entries[0].firstSeenRound, 1)
})

test('waived 的发现不再回流，也不覆盖账本', () => {
  const finding = { file: 'a.js', line: 10, summary: '[run] 没校验', severity: 'MINOR' }
  const first = reconcileLedger({ entries: [], submitted: [finding], hunks: [], round: 1 })
  const id = first.entries[0].id
  const waived = waiveFindings(first.entries, [id], { at: '2026-01-01', note: '不改' })
  const again = reconcileLedger({ entries: waived, submitted: [finding], hunks: [], round: 2 })
  assert.deepEqual(again.waived, [id])
  assert.equal(again.entries[0].state, 'waived')
  assert.equal(again.entries[0].rounds, 1)
})

test('visibleEntries 只给本轮新发现与本轮仍在持续的', () => {
  const one = { file: 'a.js', line: 1, summary: '[x] 一', severity: 'MAJOR' }
  const two = { file: 'b.js', line: 2, summary: '[y] 二', severity: 'MAJOR' }
  const first = reconcileLedger({ entries: [], submitted: [one, two], hunks: [], round: 1 })
  const second = reconcileLedger({ entries: first.entries, submitted: [two], hunks: [], round: 2 })
  const visible = visibleEntries(second.entries, 2)
  assert.equal(visible.length, 1)
  assert.equal(visible[0].summary, '[y] 二')
  assert.equal(visibleEntries(first.entries, 1).length, 2)
})

test('observeStall：同一批累加、换批重置、到上限改道并留档', () => {
  const one = observeStall({ keys: ['a', 'b'], previous: null })
  assert.equal(one.streak, 1)
  assert.equal(one.redirect, false)
  const two = observeStall({ keys: ['a', 'b'], previous: one })
  assert.equal(two.streak, 2)
  // 换了一批（修好一条、多一条）就是进展，从第一轮重新数。
  assert.equal(observeStall({ keys: ['a'], previous: two }).streak, 1)
  const three = observeStall({ keys: ['a', 'b'], previous: two, at: '2026-01-01T00:00:00Z' })
  assert.equal(three.streak, 3)
  assert.equal(three.redirect, true)
  assert.equal(three.redirects, 1)
  // 改道这一轮如实报「连退了几轮」：归零由回退那一侧做，纯函数不替调用方决定现场。
  assert.equal(three.reached, 3)
  assert.deepEqual(three.history, [{ keys: ['a', 'b'], streak: 3, at: '2026-01-01T00:00:00Z' }])
})

test('observeStall：改道后从第一轮重新数，改道次数与历史跨轮累加', () => {
  let state = null
  for (let round = 1; round <= 3; round += 1) state = observeStall({ keys: ['x'], previous: state })
  assert.equal(state.redirect, true)
  // 回退那一侧把 streak 置 1，这里模拟它：不重置的话，用户改完 scope 再退一次就是第 4 轮，
  // 立刻又被扔回 S1——补救路径等于只给一次机会。
  const afterRedirect = { ...state, streak: 1 }
  const again = observeStall({ keys: ['x'], previous: afterRedirect })
  assert.equal(again.streak, 2)
  assert.equal(again.redirects, 1)
  const second = observeStall({ keys: ['x'], previous: again })
  assert.equal(second.redirect, true)
  assert.equal(second.redirects, 2)
  assert.equal(second.history.length, 2)
})
