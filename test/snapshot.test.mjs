import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FLOW_SNAPSHOT_VERSION, migrateSnapshot, readSnapshots, snapshotVersionOf } from '../lib/snapshot.js'
import { createFlow } from '../lib/flow.js'
import { persist } from '../lib/write.js'

const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-snapshot-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const flowsDir = (cwd) => {
  const dir = join(cwd, '.dsh-flowgate', 'flows')
  mkdirSync(dir, { recursive: true })
  return dir
}

test('版本号缺失、非整数、负数一律按第 0 代处理', () => {
  const cases = [undefined, null, 0, -1, 1.5, '1', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]
  for (const value of cases) {
    assert.equal(snapshotVersionOf({ schemaVersion: value }), 0, String(value))
  }
  for (const raw of [null, undefined, 1, 'x', []]) assert.equal(snapshotVersionOf(raw), 0)
  assert.equal(snapshotVersionOf({ schemaVersion: 0 }), 0)
  assert.equal(snapshotVersionOf({ schemaVersion: FLOW_SNAPSHOT_VERSION }), FLOW_SNAPSHOT_VERSION)
})

test('旧快照迁移只打版本号，不改任何业务字段', () => {
  // 这一步刻意不修数据：修坏值是 repairFlow 的职责，混在一起会造出第二套兼容规则。
  const old = {
    id: 'f_legacy', sessionId: 'sess_legacy', cwd: '/tmp/x',
    title: '旧标题。', stage: 'S2', finished: false,
    stages: { S1: { status: 'passed' } },
    shellGrant: true, writeGrants: ['a.js'], unknownField: { keep: 1 },
  }
  const result = migrateSnapshot(old)
  assert.equal(result.from, 0)
  const { schemaVersion, ...rest } = result.flow
  assert.equal(schemaVersion, FLOW_SNAPSHOT_VERSION)
  // 除版本号外逐字段相同：迁移不替 repairFlow 做判断。
  assert.deepEqual(rest, old)
  assert.equal('shellGrant' in rest, true, '授权字段由 repairFlow 丢掉，不是迁移')
  // 不改入参：迁移步骤必须是纯函数，同一条快照反复迁移结果一致。
  assert.equal('schemaVersion' in old, false)
  assert.deepEqual(migrateSnapshot(old).flow, result.flow)
})

test('已是当前代数的快照原样返回，不再走迁移', () => {
  const current = { id: 'f_now', sessionId: 'sess_now', cwd: '/tmp/y', schemaVersion: FLOW_SNAPSHOT_VERSION }
  const result = migrateSnapshot(current)
  assert.equal(result.from, FLOW_SNAPSHOT_VERSION)
  assert.deepEqual(result.flow, current)
})

test('高于当前代数的快照不载入，并说明原因', () => {
  // 降级读一次就会把不认识的字段丢掉，再写回盘上——等于用一次运行把数据真删了。
  const future = { id: 'f_future', sessionId: 'sess_future', cwd: '/tmp/z', schemaVersion: FLOW_SNAPSHOT_VERSION + 1 }
  const result = migrateSnapshot(future)
  assert.equal(result.flow, undefined)
  assert.equal(result.problem.reason, 'future-version')
  assert.equal(result.problem.from, FLOW_SNAPSHOT_VERSION + 1)
  assert.equal(result.problem.limit, FLOW_SNAPSHOT_VERSION)
  assert.match(result.problem.message, /本次未载入/)
  assert.match(result.problem.message, /f_future/)
})

test('非对象输入返回 null，坏数据不影响其他快照恢复', () => {
  for (const raw of [null, undefined, 1, 'x', true, []]) assert.equal(migrateSnapshot(raw), null)
})

test('冷恢复把旧快照升到当前代，未来版本的单独登记且不载入', (t) => {
  const cwd = temp(t)
  const dir = flowsDir(cwd)
  writeFileSync(join(dir, 'f_legacy.json'), JSON.stringify({ id: 'f_legacy', sessionId: 'sess_a', cwd, title: '旧' }))
  writeFileSync(join(dir, 'f_future.json'), JSON.stringify({ id: 'f_future', sessionId: 'sess_b', cwd, schemaVersion: FLOW_SNAPSHOT_VERSION + 5 }))
  writeFileSync(join(dir, 'f_broken.json'), '{not json')
  const problems = []
  const out = readSnapshots(cwd, problems)
  assert.equal(out.length, 1)
  assert.equal(out[0].id, 'f_legacy')
  assert.equal(out[0].schemaVersion, FLOW_SNAPSHOT_VERSION)
  const reasons = problems.map((item) => item.reason).sort()
  assert.deepEqual(reasons, ['bad-json', 'future-version'])
  // 每一条跳过都要能说清「哪个文件、为什么」——悄悄少一个流程比报错更糟。
  for (const item of problems) assert.ok(item.file && item.message)
})

test('落盘时写入当前代数，读回来无需迁移', (t) => {
  const cwd = temp(t)
  const flow = createFlow({ sessionId: 'sess_persist', cwd, title: '落盘', preset: 'fast', brief: '' })
  assert.equal(flow.schemaVersion, FLOW_SNAPSHOT_VERSION, '新流程在内存里就带版本号')
  persist(flow)
  const saved = JSON.parse(readFileSync(join(flowsDir(cwd), flow.id + '.json'), 'utf8'))
  assert.equal(saved.schemaVersion, FLOW_SNAPSHOT_VERSION)
  const result = migrateSnapshot(saved)
  assert.equal(result.from, FLOW_SNAPSHOT_VERSION)
  const out = readSnapshots(cwd)
  assert.equal(out.length, 1)
  assert.equal(out[0].id, flow.id)
})
