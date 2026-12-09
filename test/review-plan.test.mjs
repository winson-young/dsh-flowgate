/**
 * G45：评审的「这一轮该读哪些文件」只产生一次，提示与校验共用同一份。
 *
 * 这套用例只喂纯函数（reviewTargetPlan / reviewReadGaps / anglePrompt），不搭宿主。
 * 缺陷本身就是「两侧各自推导目标集合」：提示用 plan.targets、校验用整个 scope，
 * 多文件 scope 下必读清单与校验清单天然不相等。只有把两份推导摆在一起比，才看得见。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { anglePrompt, reviewReadGaps, reviewTargetPlan, unreadAngleGaps } from '../lib/subagents.js'

const SRC = ['第一行', '中间一行', '最后一行']

/** declared 是 scope 声明的文件，present 是真正写进磁盘的：审计池只收存在的文件。 */
function makeFlow(t, declared, hunks, present = declared) {
  const cwd = mkdtempSync(join(tmpdir(), 'flowgate-g45-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  for (const file of present) {
    const path = resolve(cwd, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, SRC.join('\n') + '\n')
  }
  return {
    cwd,
    scope: {
      data: {
        in_scope: { files_expected_to_change: declared, commands: [] },
        out_of_scope_explicitly: [],
        acceptance_criteria: [],
      },
    },
    devChanges: { hunks },
    reviewAuditCursor: 0,
  }
}

const proofFor = (file) => ({ file, firstLine: SRC[0], lastLine: SRC[2] })
const angle = { id: 'correctness', name: '正确性', points: ['fixture point'] }

test('G45：hunk 只触及一个文件时，必读只剩这个文件，另一个进轮转审计', (t) => {
  const flow = makeFlow(t, ['src/a.ts', 'src/b.ts'], [{ file: 'src/a.ts', added: 3, removed: 0 }])
  const plan = reviewTargetPlan(flow)
  assert.deepEqual(plan.targets, ['src/a.ts'])
  assert.deepEqual(plan.audit, ['src/b.ts'])
  assert.equal(plan.fallback, false)
  assert.deepEqual(plan.outOfScope, [])
  // 提示里列出的必读清单必须就是 plan.targets：这正是旧实现漏掉的那一半。
  const prompt = anglePrompt(flow, angle, {})
  assert.ok(prompt.includes(JSON.stringify(plan.targets)), prompt)
})

test('G45：按提示读必读文件、审计文件只读到过，不算未完成（旧实现会在这里报 b.ts）', (t) => {
  const flow = makeFlow(t, ['src/a.ts', 'src/b.ts'], [{ file: 'src/a.ts', added: 3, removed: 0 }])
  const plan = reviewTargetPlan(flow)
  const report = { checkedFiles: ['src/a.ts'], readEvidence: [proofFor('src/a.ts')] }
  const gaps = reviewReadGaps(flow, plan, report, ['src/a.ts', 'src/b.ts'])
  assert.deepEqual(gaps.missing, [])
  assert.deepEqual(gaps.auditMissed, [])
})

test('G45：审计文件只要读到过，不要求写进 checkedFiles，也不要求给证据', (t) => {
  const flow = makeFlow(t, ['src/a.ts', 'src/b.ts'], [{ file: 'src/a.ts', added: 3, removed: 0 }])
  const plan = reviewTargetPlan(flow)
  // 报告里完全没有 b.ts 的 checkedFiles 与 readEvidence，只有 guard 侧的读取记录。
  const gaps = reviewReadGaps(flow, plan, { checkedFiles: ['src/a.ts'], readEvidence: [proofFor('src/a.ts')] }, ['src/a.ts', 'src/b.ts'])
  assert.deepEqual(gaps.auditMissed, [])
  // 连读取记录都没有，才算本轮保底覆盖没做。
  const missed = reviewReadGaps(flow, plan, { checkedFiles: ['src/a.ts'], readEvidence: [proofFor('src/a.ts')] }, ['src/a.ts'])
  assert.deepEqual(missed.auditMissed, ['src/b.ts'])
})

test('G45：必读文件漏读、没进 checkedFiles、证据缺失或对不上都算未完成', (t) => {
  const flow = makeFlow(t, ['src/a.ts', 'src/b.ts'], [{ file: 'src/a.ts', added: 3, removed: 0 }])
  const plan = reviewTargetPlan(flow)
  const good = { checkedFiles: ['src/a.ts'], readEvidence: [proofFor('src/a.ts')] }
  assert.deepEqual(reviewReadGaps(flow, plan, good, []).missing, ['src/a.ts'], '没有读取记录')
  assert.deepEqual(reviewReadGaps(flow, plan, { checkedFiles: [], readEvidence: [proofFor('src/a.ts')] }, ['src/a.ts']).missing, ['src/a.ts'], '没进 checkedFiles')
  assert.deepEqual(reviewReadGaps(flow, plan, { checkedFiles: ['src/a.ts'], readEvidence: [] }, ['src/a.ts']).missing, ['src/a.ts'], '缺证据')
  assert.deepEqual(
    reviewReadGaps(flow, plan, { checkedFiles: ['src/a.ts'], readEvidence: [{ file: 'src/a.ts', firstLine: '猜的内容', lastLine: SRC[2] }] }, ['src/a.ts']).missing,
    ['src/a.ts'],
    '首行对不上',
  )
  assert.deepEqual(
    reviewReadGaps(flow, plan, { checkedFiles: ['src/a.ts'], readEvidence: [proofFor('src/a.ts'), proofFor('src/a.ts')] }, ['src/a.ts']).missing,
    ['src/a.ts'],
    '证据必须恰好一条',
  )
})

test('G45：没有 hunk 时退回全 scope，审计池为空，提示里要说明这是降级', (t) => {
  const flow = makeFlow(t, ['src/a.ts', 'src/b.ts'], [])
  const plan = reviewTargetPlan(flow)
  assert.deepEqual(plan.targets, ['src/a.ts', 'src/b.ts'])
  assert.deepEqual(plan.audit, [])
  assert.equal(plan.fallback, true)
  assert.ok(anglePrompt(flow, angle, {}).includes('未拿到 diff'))
})

test('G45：轮转审计只在磁盘上存在的文件里轮转', (t) => {
  const flow = makeFlow(t, ['src/a.ts', 'src/missing.ts'], [{ file: 'src/a.ts', added: 3, removed: 0 }], ['src/a.ts'])
  const plan = reviewTargetPlan(flow)
  // missing.ts 声明了但不存在：排进审计池就等于让这一轮永远「没读完」。
  assert.deepEqual(plan.scopeFiles, ['src/a.ts', 'src/missing.ts'])
  assert.deepEqual(plan.audit, [])
})

test('G45：hunk 触及 scope 外的文件时单独标出，提示里要说清不是 scope 内缺陷', (t) => {
  const flow = makeFlow(t, ['src/a.ts'], [{ file: 'src/a.ts', added: 1, removed: 0 }, { file: 'src/extra.ts', added: 2, removed: 0 }])
  const plan = reviewTargetPlan(flow)
  assert.deepEqual(plan.targets, ['src/a.ts', 'src/extra.ts'])
  assert.deepEqual(plan.outOfScope, ['src/extra.ts'])
  const prompt = anglePrompt(flow, angle, {})
  assert.ok(prompt.includes(JSON.stringify(plan.outOfScope)), prompt)
  assert.ok(prompt.includes('不在冻结 scope 内'), prompt)
})

test('G63：零发现的角度，本轮一个必读文件都没读过就判缺口', (t) => {
  const flow = makeFlow(t, ['src/a.ts', 'src/b.ts'], [{ file: 'src/a.ts', added: 3, removed: 0 }])
  const pass = { id: 'correctness', name: '正确性', verdict: 'pass', findings: [] }
  // 提示写着「必读 src/a.ts」，却一次都没打开：这条 pass 在账本上与「读过三遍确实没问题」完全一样。
  assert.deepEqual(unreadAngleGaps(flow, [pass], []), {
    gaps: [{ id: 'correctness', name: '正确性', targets: ['src/a.ts'] }],
    partial: [],
    unknownEntries: [],
  })
  assert.deepEqual(unreadAngleGaps(flow, [pass], ['src/a.ts']), { gaps: [], partial: [], unknownEntries: [] })
  // 读了一半只给提示不阻塞：读得够不够是下一个问题，先认「确实看过代码」。
  const two = makeFlow(t, ['src/a.ts', 'src/b.ts'], [{ file: 'src/a.ts', added: 1, removed: 0 }, { file: 'src/b.ts', added: 1, removed: 0 }])
  assert.deepEqual(unreadAngleGaps(two, [pass], ['src/a.ts']).partial, [
    { id: 'correctness', name: '正确性', unread: ['src/b.ts'] },
  ])
})

test('G63：有发现的角度与已声明未覆盖的角度都不追读取痕迹', (t) => {
  const flow = makeFlow(t, ['src/a.ts'], [{ file: 'src/a.ts', added: 1, removed: 0 }])
  // blocking / advisory 的 file:line 与标识符原文已经过宿主核对，是更强的外部事实，不需要读痕迹。
  for (const verdict of ['blocking', 'advisory']) {
    const angleWithFinding = { id: 'correctness', name: '正确性', verdict, findings: [{ file: 'src/a.ts', line: 1 }] }
    assert.deepEqual(unreadAngleGaps(flow, [angleWithFinding], []), { gaps: [], partial: [], unknownEntries: [] }, verdict)
  }
  // coverage=uncovered 说的正是「我没读完」，再拦一次等于把诚实上报判成不合格（G55 那条边界）。
  const declared = { id: 'correctness', name: '正确性', verdict: 'pass', coverage: 'uncovered', executionError: '只读了前半段' }
  assert.deepEqual(unreadAngleGaps(flow, [declared], []), { gaps: [], partial: [], unknownEntries: [] })
  // 采集不到改动行时退回整份 scope：那时没有具体目标可核，不能凭空判缺口。
  const noTargets = makeFlow(t, [], [])
  assert.deepEqual(unreadAngleGaps(noTargets, [{ id: 'x', name: 'x', verdict: 'pass' }], []), { gaps: [], partial: [], unknownEntries: [] })
})

test('G68：缺口里带上「只看了属性」的原因', (t) => {
  const flow = makeFlow(t, ['src/a.ts'], [{ file: 'src/a.ts', added: 1, removed: 0 }])
  const pass = { id: 'correctness', name: '正确性', verdict: 'pass', findings: [] }
  flow.reviewReadMisses = [{ file: 'src/a.ts', reason: 'stat-only', tool: 'ops_stat', at: '2026-01-01T00:00:00.000Z' }]
  // 同一个缺口，新流程要多说一句：不是没读，是只看了属性。
  assert.deepEqual(unreadAngleGaps(flow, [pass], []).gaps[0].reasons, [{ file: 'src/a.ts', reason: 'stat-only' }])
  assert.deepEqual(unreadAngleGaps(flow, [pass], ['src/a.ts']), { gaps: [], partial: [], unknownEntries: [] })
})

