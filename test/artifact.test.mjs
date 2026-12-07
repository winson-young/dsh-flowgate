/**
 * 0.3.62：S1 门禁产物的 kind 从 'doc' 改成 'align'，标签改成「对齐确认」。
 *
 * lib/artifact.js 现在是产物 kind 的唯一来源：业务侧 gateSubmissionOf 与迁移侧
 * reviewDefects.kind 都从这里取。0.3.62 之前两处各写一份枚举，没有任何测试钉
 * 「必须同源」——漂一处，界面就会把 S1 的产物当成测试报告，说「请补齐测试证据」。
 *
 * 本文件钉四件事：
 *   1. 表本身：四个阶段的 kind / label，以及不认识的阶段返回 null / ''；
 *   2. 业务侧同源：gateSubmissionOf 的 kind / label 直接等于表里的值；
 *   3. 迁移侧同源：lib/snapshot.js 与 lib/decisions.js 源码里不再自带枚举；
 *   4. 迁移行为：第 1 代快照里 reviewDefects.kind === 'gate' 换成产物种类。
 *
 * kind 与「等待器种类」是两回事：等待器仍叫 doc / gate / answer（内部通道名），
 * test/host.test.mjs 里 waiting.kind 与 gateRequested.kind 那两处仍是 'doc'。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  ARTIFACT_KIND_BY_STAGE,
  ARTIFACT_LABEL_BY_STAGE,
  artifactKindOfStage,
  artifactLabelOfStage,
} from '../lib/artifact.js'
import { gateSubmissionOf } from '../lib/decisions.js'
import { migrateSnapshot } from '../lib/snapshot.js'

const sourceOf = (name) => readFileSync(new URL('../lib/' + name, import.meta.url), 'utf8')

test('产物表：四个阶段的 kind 与 label 逐一钉住', () => {
  assert.equal(artifactKindOfStage('S1'), 'align')
  assert.equal(artifactKindOfStage('S2'), 'dev-summary')
  assert.equal(artifactKindOfStage('S3'), 'review')
  assert.equal(artifactKindOfStage('S4'), 'test')

  assert.equal(artifactLabelOfStage('S1'), '对齐确认')
  assert.equal(artifactLabelOfStage('S2'), '开发摘要')
  assert.equal(artifactLabelOfStage('S3'), '评审报告')
  assert.equal(artifactLabelOfStage('S4'), '测试报告')

  // 访问器不是第二份数据：表里写什么，访问器就返回什么。
  for (const stage of ['S1', 'S2', 'S3', 'S4']) {
    assert.equal(artifactKindOfStage(stage), ARTIFACT_KIND_BY_STAGE[stage])
    assert.equal(artifactLabelOfStage(stage), ARTIFACT_LABEL_BY_STAGE[stage])
  }

  // 不认识的阶段不编一个种类：调用方必须自己决定怎么报错。
  assert.equal(artifactKindOfStage('S9'), null)
  assert.equal(artifactLabelOfStage('S9'), '')
})

const s1Flow = () => ({
  stage: 'S1',
  doc: {
    at: '2026-12-07T00:00:00.000Z',
    restatementParts: { doing: '把会话过期检测加上。第二步再说' },
  },
  scopeCycle: { draft: { features: [{}, {}], acceptance_criteria: [{}] } },
})

test('S1 交件：kind / label 取自表，detail 是复述首句加两个计数', () => {
  const sub = gateSubmissionOf(s1Flow())
  assert.equal(sub.kind, artifactKindOfStage('S1'))
  assert.equal(sub.kind, 'align')
  assert.equal(sub.label, artifactLabelOfStage('S1'))
  assert.equal(sub.label, '对齐确认')
  assert.equal(sub.id, '2026-12-07T00:00:00.000Z')
  // 首句到第一个句号为止，括注功能与验收标准各几条。
  assert.equal(sub.detail, '把会话过期检测加上（2 件功能 / 1 条验收标准）')
})

test('S1 交件：没有复述时 detail 只剩括注，不凭空编一句「需求已对齐」', () => {
  const sub = gateSubmissionOf({
    stage: 'S1',
    doc: { at: '2026-12-07T00:00:00.000Z' },
    scopeCycle: { draft: {} },
  })
  assert.equal(sub.kind, 'align')
  assert.equal(sub.id, '2026-12-07T00:00:00.000Z')
  assert.equal(sub.detail, '（0 件功能 / 0 条验收标准）')
})

test('S2 / S3 / S4 交件的 kind 与 label 同样取自表', () => {
  const s2 = gateSubmissionOf({ stage: 'S2', snapshot: { id: 'snap-1' } })
  assert.equal(s2.kind, artifactKindOfStage('S2'))
  assert.equal(s2.label, artifactLabelOfStage('S2'))
  assert.equal(s2.id, 'snap-1')

  const s3 = gateSubmissionOf({ stage: 'S3', review: { id: 'r1', blocking: 2 } })
  assert.equal(s3.kind, artifactKindOfStage('S3'))
  assert.equal(s3.label, artifactLabelOfStage('S3'))
  assert.equal(s3.id, 'r1')
  assert.equal(s3.detail, '阻塞 2 条')

  const s4 = gateSubmissionOf({ stage: 'S4', test: { id: 't1', failed: 3 } })
  assert.equal(s4.kind, artifactKindOfStage('S4'))
  assert.equal(s4.label, artifactLabelOfStage('S4'))
  assert.equal(s4.id, 't1')
  assert.equal(s4.detail, '失败 3 条')
})

test('S4 的产物 id 与 testReportId 同形：没有 id 时用 at:snapshot.id', () => {
  const sub = gateSubmissionOf({
    stage: 'S4',
    test: { at: '2026-12-07T01:00:00.000Z', snapshot: { id: 'abc123' }, failed: 0 },
  })
  assert.equal(sub.id, '2026-12-07T01:00:00.000Z:abc123')
  assert.equal(sub.detail, '失败 0 条')

  // 连报告都没有时 id 是空串（gateSubmissionOf 的 ?? ''），不是 'undefined'。
  assert.equal(gateSubmissionOf({ stage: 'S4' }).id, '')
})

test('不认识的阶段没有产物描述：返回 undefined，不猜一个 kind', () => {
  assert.equal(gateSubmissionOf({ stage: 'S9' }), undefined)
})

test('迁移侧不再自带枚举：snapshot.js 从 artifact.js 取产物种类', () => {
  const snapshot = sourceOf('snapshot.js')
  assert.equal(snapshot.includes("S1: 'doc'"), false, 'snapshot.js 不该再有 S1 的旧 kind')
  assert.equal(snapshot.includes('const ARTIFACT_KIND_BY_STAGE'), false, 'snapshot.js 不该再自带枚举')
  assert.equal(snapshot.includes("from './artifact.js'"), true, 'snapshot.js 必须从 artifact.js 取')
  assert.equal(snapshot.includes('artifactKindOfStage'), true)
})

test('业务侧不再硬编码产物 kind：decisions.js 用 artifactKindOfStage', () => {
  const decisions = sourceOf('decisions.js')
  assert.equal(decisions.includes("kind: 'doc'"), false, 'gateSubmissionOf 不该再硬编码 kind')
  assert.equal(decisions.includes('artifactKindOfStage'), true)
})

test('第 1 代快照迁移：reviewDefects.kind === gate 换成产物种类', () => {
  const result = migrateSnapshot({
    schemaVersion: 1,
    stage: 'S1',
    reviewDefects: { kind: 'gate', stage: 'S1', items: [] },
  })
  assert.equal(result.from, 1)
  assert.equal(result.flow.reviewDefects.kind, 'align')
})

test('迁移按阶段分派：S2 / S3 / S4 分别换成各自的产物种类', () => {
  for (const [stage, kind] of [['S2', 'dev-summary'], ['S3', 'review'], ['S4', 'test']]) {
    const result = migrateSnapshot({
      schemaVersion: 1,
      stage,
      reviewDefects: { kind: 'gate', stage, items: [] },
    })
    assert.equal(result.flow.reviewDefects.kind, kind, stage + ' 的缺陷账应记成 ' + kind)
  }
})

test('迁移不碰等待器通道名：gateRequested.kind 仍是 doc', () => {
  // 迁移只改 reviewDefects.kind 这一个字段；等待器种类是内部通道名，与产物无关。
  const result = migrateSnapshot({
    schemaVersion: 1,
    stage: 'S1',
    stages: { S1: { gateRequested: { id: 'g1', at: '2026-12-07T00:00:00.000Z', kind: 'doc', endedAt: null, endKind: null } } },
  })
  assert.equal(result.flow.stages.S1.gateRequested.kind, 'doc')
})
