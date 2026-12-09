import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { normalizeSubmittedAngles } from '../lib/findings.js'
import { currentSnapshot, artifactDefects, artifactDefectDetails } from '../lib/flow.js'

// ---------------------------------------------------------------------------
// FG-E02：S3 退回回执要能逐条定位到「哪个角度、第几条、缺什么」。
//
// 以前 artifactDefectDetails 只把所有角度的原因拼成一句总括（「位置与描述对不上」），
// Agent 看完只知道「没核实」，不知道该去补哪个字段。现在 details 按「角度 → finding」
// 逐条列出，纯缺字段的角度单独分类（rejectedOnly），不再冒充「未核实」。
// artifactSignals 不导出，汇总串（rejectedOnly / unverified）由签收侧拦截文案承载，
// 宿主路径在 gatemode / host 覆盖；这里锁 details 的逐条形状，不搭宿主。
// ---------------------------------------------------------------------------

const cwd = fileURLToPath(new URL('../', import.meta.url))

function s3FlowOf(angles) {
  const flow = { stage: 'S3', cwd, devChanges: { files: [] }, snapshot: null, scope: null, scopeCycle: null, preset: 'fast', review: { angles } }
  // 报告快照必须与当前快照配对（sameSnapshot），否则 artifactSignals 走「快照失效」提前返回。
  flow.review.snapshot = currentSnapshot(flow)
  return flow
}

function s3Details(angles) {
  return artifactDefectDetails(s3FlowOf(angles), 'S3')
}

function rejectedAngle() {
  return { id: 'quality', name: '测试质量', findings: [], rejectedFindings: [
    { index: 0, severity: 'MAJOR', missing: ['kind', 'counter.attempt', 'counter.survived'] },
  ] }
}

test('FG-E02：纯缺字段角度逐条列出缺哪些字段，不再给出「未核实」条目', () => {
  const details = s3Details([rejectedAngle()])
  assert.equal(details.filter((item) => item.code === 'unverified').length, 0, '缺字段不算「未核实」：未核实是证据问题，缺字段是形状问题')
  const detail = details.find((item) => item.code === 'missing-fields')
  assert.ok(detail, 'details 里有一条 missing-fields')
  assert.equal(detail.angle, '测试质量')
  assert.equal(detail.index, 1, '第几条按提交顺序：index 0 → 第 1 条')
  assert.equal(detail.severity, 'MAJOR')
  assert.match(detail.message, /缺少字段：kind、counter\.attempt、counter\.survived/)
  // artifactDefects（= 交件回执的 revisions）就是这些 message 的数组。
  assert.deepEqual(artifactDefects(s3FlowOf([rejectedAngle()]), 'S3'), [detail.message])
})

test('FG-E02：未核实角度逐条列出角度 × 提交第几条 × 原因', () => {
  const details = s3Details([
    { id: 'correctness', name: '正确性', findings: [
      { severity: 'MAJOR', unverified: true, unverifiedReason: 'evidence 标识符 missingOutside 不在 src/app.js 中', submittedIndex: 1 },
      { severity: 'MINOR', unverified: true, unverifiedReason: 'summary 只说了结论', submittedIndex: 0 },
    ] },
  ])
  const unverified = details.filter((item) => item.code === 'unverified')
  assert.equal(unverified.length, 2)
  // 排序按 severity 打乱过顺序：序号必须按提交顺序（submittedIndex），不随排序漂移。
  // index 是人类序号（submittedIndex + 1）：MAJOR 提交时排第 2，回执就报「第 2 条」。
  assert.equal(unverified[0].index, 2, 'MAJOR 排在前面，但提交序号按原序：它是提交时的第 2 条')
  assert.equal(unverified[0].message, '正确性 第 2 条发现证据对不上：evidence 标识符 missingOutside 不在 src/app.js 中')
  assert.equal(unverified[1].index, 1)
  assert.equal(unverified[1].message, '正确性 第 1 条发现证据对不上：summary 只说了结论')
  assert.equal(details.filter((item) => item.code === 'missing-fields').length, 0)
})

test('FG-E02：dropped 与 rejectedOnly 不重复报同一角度', () => {
  const details = s3Details([
    { id: 'audit', name: '审查', findings: [{ severity: 'MINOR', unverified: false }], rejectedFindings: [
      { index: 1, severity: 'MAJOR', missing: ['evidence'] },
    ] },
  ])
  assert.equal(details.filter((item) => item.code === 'missing-fields').length, 0, '有有效发现的角度不算「纯缺字段」：整角度被拒由 dropped 负责')
  assert.equal(details.filter((item) => item.code === 'dropped').length, 1)
  assert.match(details.find((item) => item.code === 'dropped').message, /审查 第 2 条缺 evidence/)
})

test('FG-E02：details 顺序按角度数组顺序，missing-fields 在 unverified 之后', () => {
  const details = s3Details([
    { id: 'quality', name: '测试质量', findings: [], rejectedFindings: [{ index: 0, severity: 'MAJOR', missing: ['kind'] }] },
    { id: 'correctness', name: '正确性', findings: [{ severity: 'MINOR', unverified: true, unverifiedReason: 'evidence 标识符 foo 不在 src/a.js 中' }] },
  ])
  // details 按「信号分类」成块 push（未核实先、缺字段后），不强求与角度数组同序；
  // 钉住顺序是为了 revisions 输出可预测，不是承诺角度序。
  assert.deepEqual(details.map((item) => item.code), ['unverified', 'missing-fields'])
})

test('FG-E02：evidence 写了但不是标识符，回执说「不合格」而不是「缺 evidence」', () => {
  // 实机复现：Agent 把整行源码当成 evidence 贴进来。字段是有的，只是不合格；
  // 回执如果说「缺 evidence」，它下一次只会原样再填一遍，然后撞同一堵墙。
  const normalized = normalizeSubmittedAngles({ cwd }, [{
    name: '正确性',
    findings: [{
      severity: 'MAJOR', file: 'lib/blocks.js', line: 1, kind: 'design', summary: 'x', ac: 'AC-1',
      evidence: 'export function blockId(sequence) {',
      basis: { quote: 'export function blockId(sequence) {', conflict: 'R1' },
      counter: { attempt: 'a', survived: true },
    }],
  }])
  const rejected = normalized[0].rejectedFindings
  assert.equal(rejected.length, 1, '形状不合格的发现照样丢弃：拦截口径不变')
  assert.deepEqual(rejected[0].missing, ['evidence'], 'missing 仍是 evidence：它确实没给出合格值')
  assert.equal(rejected[0].invalid?.[0]?.field, 'evidence', '另记一份「写了但不合格」')
  // 纯缺字段角度：走 rejectedOnly，措辞要说清是内容不合格。
  const detail = s3Details([{ id: 'correctness', name: '正确性', findings: [], rejectedFindings: rejected }])
    .find((item) => item.code === 'missing-fields')
  assert.match(detail.message, /正确性 第 1 条（MAJOR） evidence 不合格（不是文件里真实出现的标识符/u)
  assert.doesNotMatch(detail.message, /缺少字段：evidence|条缺 evidence/u, '字段在，不能说成缺')
  // 有有效发现的角度走 dropped，同样不能念成「缺」。
  const dropped = s3Details([{ id: 'c2', name: '正确性', findings: [{ severity: 'MINOR' }], rejectedFindings: rejected }])
    .find((item) => item.code === 'dropped')
  assert.match(dropped.message, /正确性 第 1 条 evidence 不合格/u)
})

test('FG-E02：normalizeSubmittedAngles 记录提交序号，排序不漂移', () => {
  const angles = [{ name: 'x', findings: [
    { severity: 'MINOR', file: 'nope/missing.js', line: 2, kind: 'design', summary: 'y', ac: 'AC-1', evidence: 'bar', basis: { quote: 'q', conflict: 'c' }, counter: { attempt: 'a', survived: true } },
    { severity: 'MAJOR', file: 'nope/missing.js', line: 1, kind: 'defect', summary: 'x', ac: 'AC-1', evidence: 'foo', repro: { when: 'w', expected: 'e', actual: 'a' }, counter: { attempt: 'a', survived: true } },
  ] }]
  // cwd 指向项目根：nope/missing.js 读不到，两条都判 unverified，不触发其它校验。
  const normalized = normalizeSubmittedAngles({ cwd }, angles)
  const findings = normalized[0].findings
  assert.equal(findings[0].severity, 'MAJOR', '排序按 severity：MAJOR 在前')
  // 提交顺序是 [MINOR, MAJOR]：MAJOR 排序后跑到第 1 位，但 submittedIndex 仍是 1——
  // 这正是 FG-E02 要钉的行为：回执报「第 2 条」指回提交者写下的位置，不随排序漂移。
  assert.equal(findings[0].submittedIndex, 1)
  assert.equal(findings[1].submittedIndex, 0)
})
