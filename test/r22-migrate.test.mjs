/**
 * R22：旧数据在迁移表里升成新形状，消费点不再替它猜。
 *
 * 这套用例只压 lib/snapshot.js 的迁移步骤——它是仓库里唯一允许「兼容旧数据」的地方。
 * 三本账（补录来源、缺陷定位、自动放行判据）在第 1 代快照里没有字段，读侧曾经
 * 各写一段兜底替它猜，而猜出来的是有方向的：「用户批准」「系统按规则判的」。
 * 两句都在替没有发生过的核对作证，所以兼容只能留在迁移表里，不能留在消费点。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FLOW_SNAPSHOT_VERSION, migrateSnapshot, snapshotVersionOf } from '../lib/snapshot.js'
import { createFlow } from '../lib/flow.js'

/** 一条第 1 代快照：三本账都只记了一半，正是 R13/R16/R19 之前的盘上形态。 */
const legacyV1 = () => ({
  id: 'f_legacy', sessionId: 'sess_legacy', cwd: '/tmp/x', schemaVersion: 1,
  stage: 'S4', finished: false,
  scope: { lastSupplement: { files: ['src/extra.js'], commands: [] } },
  reviewDefects: {
    stage: 'S4', kind: 'gate', round: 2,
    items: ['AC-1 缺少 citations'], at: '2026-12-01T00:00:00.000Z',
  },
  autoPassed: {
    S1: { at: '2026-12-01T00:00:00.000Z', round: 1, snapshot: 'a'.repeat(64) },
    S4: { at: '2026-12-01T00:10:00.000Z', round: 2, snapshot: 'a'.repeat(64) },
  },
})

test('第 1 代快照升到第 2 代：三本账补齐字段名，不冒充任何核对', () => {
  const result = migrateSnapshot(legacyV1())
  assert.equal(result.from, 1)
  const flow = result.flow
  assert.equal(flow.schemaVersion, FLOW_SNAPSHOT_VERSION)
  assert.equal(FLOW_SNAPSHOT_VERSION, 2)

  // 补录来源：'unknown' 而不是 'user'。第 1 代没有 by，说成用户点的等于替一次
  // 从没发生过的批准作证——那正是判据①要防的方向。
  assert.equal(flow.scope.lastSupplement.by, 'unknown')
  assert.equal(flow.scope.lastSupplement.at, null)
  assert.deepEqual(flow.scope.lastSupplement.acceptance, [])
  assert.deepEqual(flow.scope.lastSupplement.files, ['src/extra.js'], '原有字段一个不少')

  // 缺陷账：kind 从门禁种类改名为产物种类，其余可空字段补 null / 计数补默认。
  assert.equal(flow.reviewDefects.kind, 'test')
  assert.equal(flow.reviewDefects.stage, 'S4')
  assert.deepEqual(flow.reviewDefects.details, [])
  assert.equal(flow.reviewDefects.attempts, 0)
  assert.equal(flow.reviewDefects.repeats, 1)
  assert.equal(flow.reviewDefects.lastAt, null)
  assert.equal(flow.reviewDefects.lastRequest, null)
  assert.equal(flow.reviewDefects.override, null)
  assert.deepEqual(flow.reviewDefects.items, ['AC-1 缺少 citations'], '人话原因原样保留')

  // 自动放行判据：null 而不是 []。空数组会被读成「判据是零条，所以没问题」。
  assert.equal(flow.autoPassed.S1.checks, null)
  assert.equal(flow.autoPassed.S4.checks, null)
  assert.equal(flow.autoPassed.S4.at, '2026-12-01T00:10:00.000Z', '时间戳原样保留')
})

test('迁移步骤是纯函数：不改入参，同一条快照反复迁移结果一致', () => {
  const old = legacyV1()
  const before = JSON.stringify(old)
  const first = migrateSnapshot(old)
  assert.equal(JSON.stringify(old), before, '迁移不该改入参')
  const second = migrateSnapshot(first.flow)
  assert.equal(second.from, 2)
  assert.deepEqual(second.flow, first.flow, '已升到当前代的快照再迁移一次必须原样')
})

test('已是第 2 代的快照原样返回，不再走迁移', () => {
  const current = { ...legacyV1(), schemaVersion: 2 }
  const result = migrateSnapshot(current)
  assert.equal(result.from, 2)
  assert.deepEqual(result.flow, current)
})

test('没有三本账的快照不会凭空长出字段', () => {
  const bare = { id: 'f_bare', sessionId: 'sess_bare', cwd: '/tmp/y', schemaVersion: 1, stage: 'S1' }
  const { schemaVersion, ...rest } = migrateSnapshot(bare).flow
  assert.equal(schemaVersion, 2)
  assert.deepEqual(rest, { id: 'f_bare', sessionId: 'sess_bare', cwd: '/tmp/y', stage: 'S1' })
})

test('kind 改名按阶段走，已是产物口径的值不动', () => {
  const cases = [
    ['S1', 'align'], ['S2', 'dev-summary'], ['S3', 'review'], ['S4', 'test'],
  ]
  for (const [stage, kind] of cases) {
    const raw = { id: 'f', sessionId: 's', cwd: '/tmp', schemaVersion: 1, stage, reviewDefects: { stage, kind: 'gate', items: [] } }
    assert.equal(migrateSnapshot(raw).flow.reviewDefects.kind, kind, stage + ' 的产物种类')
  }
  // R17 之后写出的记录本来就是产物口径：迁移不该把 'review' 再改一次。
  const written = { id: 'f', sessionId: 's', cwd: '/tmp', schemaVersion: 1, stage: 'S3', reviewDefects: { stage: 'S3', kind: 'review', items: [] } }
  assert.equal(migrateSnapshot(written).flow.reviewDefects.kind, 'review')
  // 认不出的阶段不猜：留 null，让界面走「未记录」而不是编一个种类。
  const odd = { id: 'f', sessionId: 's', cwd: '/tmp', schemaVersion: 1, stage: 'S9', reviewDefects: { stage: 'S9', kind: 'gate', items: [] } }
  assert.equal(migrateSnapshot(odd).flow.reviewDefects.kind, null)
})

test('新流程写出来就是第 2 代，不凭空带 by', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'flowgate-r22-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const flow = createFlow({ sessionId: 'sess_new', cwd, title: '新流程。', preset: 'fast', brief: '做点东西' })
  assert.equal(flow.schemaVersion, FLOW_SNAPSHOT_VERSION)
  assert.equal(snapshotVersionOf(flow), FLOW_SNAPSHOT_VERSION)
  // 补录来源只对旧记录补 'unknown'；新流程还没补录过，不该有一个凭空的 lastSupplement。
  assert.equal('lastSupplement' in flow, false)
  assert.deepEqual(migrateSnapshot(flow).flow, flow, '当前代快照原样返回')
})

test('第 3 代快照仍然不载入：升级方向只认「旧→新」', () => {
  const future = { ...legacyV1(), schemaVersion: FLOW_SNAPSHOT_VERSION + 1 }
  const result = migrateSnapshot(future)
  assert.equal(result.flow, undefined)
  assert.equal(result.problem.reason, 'future-version')
  assert.equal(result.problem.limit, FLOW_SNAPSHOT_VERSION)
  assert.match(result.problem.message, /本次未载入/)
})

console.log('全部通过：7 项')
