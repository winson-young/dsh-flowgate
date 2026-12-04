import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FLOW_SNAPSHOT_VERSION, migrateSnapshot, readSnapshots, snapshotVersionOf } from '../lib/snapshot.js'
import { createFlow, ensureTerminalEvidence, repairFlow } from '../lib/flow.js'
import { EVENT } from '../lib/events.js'
import { DATABASE_NAME, saveFlow } from '../lib/sqlite-store.js'
import { cwdKeyOf, dataRoot, readEvents, recordEvent, storeRoot } from '../lib/store.js'
import { commitFlowChange } from '../lib/write.js'
import { collectContract } from '../scripts/collect-contract.mjs'

// 流程库整机一个：这套用例要断言「库里有什么」，必须独占一个数据目录。
// 并发跑时 runner 已经注入；单独跑这套时这里补上，免得写进真实 home。
if (!process.env.DSH_FLOWGATE_HOME) {
  const home = mkdtempSync(join(tmpdir(), 'flowgate-snapshot-store-'))
  process.env.DSH_FLOWGATE_HOME = home
  process.on('exit', () => rmSync(home, { recursive: true, force: true }))
}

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

// 直接往库里种一行原始 body：坏 JSON、未来版本这类「读得出来但不认识」的状态
// 只能这样造——saveFlow 写出来的永远是当前代、永远可解析。
//
// 建表语句与 lib/sqlite-store.js 同形：这里先建，那边 CREATE TABLE IF NOT EXISTS
// 就会跳过。两边一旦漂移，saveFlow 的 INSERT 缺列当场红，不会悄悄少写一列。
function seedStored(cwd, id, body) {
  const root = storeRoot()
  mkdirSync(root, { recursive: true })
  const db = new DatabaseSync(join(root, DATABASE_NAME))
  try {
    db.exec(
      'CREATE TABLE IF NOT EXISTS flows (' +
      'id TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL, cwd TEXT NOT NULL, ' +
      'cwd_key TEXT NOT NULL, session_id TEXT, live INTEGER NOT NULL, body TEXT NOT NULL)',
    )
    let sessionId = null
    let live = 1
    try {
      const parsed = JSON.parse(body)
      sessionId = parsed?.sessionId ?? null
      live = parsed?.finished === true || parsed?.cancelled === true ? 0 : 1
    } catch { /* 坏 body 只种行，不从里面取列 */ }
    db.prepare(
      'INSERT INTO flows(id, revision, cwd, cwd_key, session_id, live, body) VALUES (?, ?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, cwd=excluded.cwd, cwd_key=excluded.cwd_key, ' +
      'session_id=excluded.session_id, live=excluded.live, body=excluded.body',
    ).run(id, 1, cwd, cwdKeyOf(cwd), sessionId, live, body)
  } finally {
    db.close()
  }
}

/** 这个目录在库里有几行：只读路径不该给任何目录新增行。 */
function storedRows(cwd) {
  const file = join(storeRoot(), DATABASE_NAME)
  if (!existsSync(file)) return 0
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return db.prepare('SELECT count(*) AS n FROM flows WHERE cwd_key = ?').get(cwdKeyOf(cwd)).n
  } catch {
    // 库文件在、表还没建：等价于一行都没有。
    return 0
  } finally {
    db.close()
  }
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
  seedStored(cwd, 'f_legacy', JSON.stringify({ id: 'f_legacy', sessionId: 'sess_a', cwd, title: '旧' }))
  seedStored(cwd, 'f_future', JSON.stringify({ id: 'f_future', sessionId: 'sess_b', cwd, schemaVersion: FLOW_SNAPSHOT_VERSION + 5 }))
  seedStored(cwd, 'f_broken', '{not json')
  const problems = []
  const out = readSnapshots(cwd, problems)
  assert.equal(out.length, 1)
  assert.equal(out[0].id, 'f_legacy')
  assert.equal(out[0].schemaVersion, FLOW_SNAPSHOT_VERSION)
  const repaired = repairFlow(out[0])
  assert.equal(repaired.pausedAt, null)
  assert.equal(repaired.resumeHint, null)
  const reasons = problems.map((item) => item.reason).sort()
  assert.deepEqual(reasons, ['bad-json', 'future-version'])
  // 每一条跳过都要能说清「哪个文件、为什么」——悄悄少一个流程比报错更糟。
  for (const item of problems) assert.ok(item.file && item.message)
})

test('落盘时写入当前代数，读回来无需迁移', (t) => {
  const cwd = temp(t)
  const flow = createFlow({ sessionId: 'sess_persist', cwd, title: '落盘', preset: 'fast', brief: '' })
  assert.equal(flow.schemaVersion, FLOW_SNAPSHOT_VERSION, '新流程在内存里就带版本号')
  assert.equal(commitFlowChange(flow, () => {}).ok, true)
  const out = readSnapshots(cwd)
  assert.equal(out.length, 1)
  assert.equal(out[0].id, flow.id)
  // 直接核对存储内容，避免读侧迁移让漏写版本号的回归蒙混过关。
  const db = new DatabaseSync(join(storeRoot(), DATABASE_NAME), { readOnly: true })
  try {
    const row = db.prepare('SELECT body FROM flows WHERE id = ?').get(flow.id)
    assert.equal(JSON.parse(row.body).schemaVersion, FLOW_SNAPSHOT_VERSION)
  } finally {
    db.close()
  }
})

test('新流程的暂停字段默认为空，有效值落盘后可恢复', (t) => {
  const cwd = temp(t)
  const flow = createFlow({ sessionId: 'sess_pause', cwd, title: '暂停' })
  assert.equal(flow.pausedAt, null)
  assert.equal(flow.resumeHint, null)

  const pausedAt = '2026-12-02T06:32:00.000Z'
  const resumeHint = '继续当前阶段'
  assert.equal(commitFlowChange(flow, (draft) => {
    draft.pausedAt = pausedAt
    draft.resumeHint = resumeHint
  }).ok, true)
  const [saved] = readSnapshots(cwd)
  const restored = repairFlow(saved)
  assert.equal(restored.pausedAt, pausedAt)
  assert.equal(restored.resumeHint, resumeHint)
})

test('恢复时分别处理暂停时间和恢复提示的缺失或坏值', (t) => {
  const cwd = temp(t)
  const flow = createFlow({ sessionId: 'sess_pause_repair', cwd, title: '修复暂停字段' })
  const pausedAt = '2026-12-02T06:32:00.000Z'
  const resumeHint = '继续当前阶段'
  for (const bad of [undefined, null, '', '  ', 42, {}, []]) {
    const withoutPause = repairFlow({ ...flow, pausedAt: bad, resumeHint })
    assert.equal(withoutPause.pausedAt, null)
    assert.equal(withoutPause.resumeHint, resumeHint)
    const withoutHint = repairFlow({ ...flow, pausedAt, resumeHint: bad })
    assert.equal(withoutHint.pausedAt, pausedAt)
    assert.equal(withoutHint.resumeHint, null)
  }
})

test('两个独立读取副本只有最新代可以提交快照和审计', (t) => {
  const cwd = temp(t)
  const flow = createFlow({ sessionId: 'sess_cas', cwd, title: '初始', preset: 'fast', brief: '' })
  assert.equal(commitFlowChange(flow, () => {}).ok, true)
  const problems = []
  const [first] = readSnapshots(cwd, problems)
  const [stale] = readSnapshots(cwd, problems)
  assert.deepEqual(problems, [])
  assert.notEqual(first, stale)
  assert.deepEqual(first, stale)

  const writeTitle = (copy, title) => commitFlowChange(copy, (next, record) => {
    next.title = title
    record({ event: EVENT.flow_started, detail: { title } })
  })
  assert.equal(writeTitle(first, '已提交').ok, true)
  const rejected = writeTitle(stale, '旧副本覆盖')
  assert.equal(rejected.ok, false)
  assert.match(rejected.message, /重新载入/)
  assert.equal(stale.title, '初始')
  assert.deepEqual(stale.events, [])
  const [saved] = readSnapshots(cwd, problems)
  assert.deepEqual(problems, [])
  assert.equal(saved.title, '已提交')
  assert.deepEqual(saved.events.map(({ detail }) => detail.title), ['已提交'])
  assert.deepEqual(readEvents(cwd).events.map(({ detail }) => detail.title), ['已提交'])
})

test('旧 JSON 快照与 flows.jsonl 不再被读取：写了也不进内存，文件原样留着', (t) => {
  const cwd = temp(t)
  const legacy = { id: 'f_readonly', sessionId: 'sess_legacy', cwd, title: '旧流程' }
  const legacyFile = join(flowsDir(cwd), legacy.id + '.json')
  const auditFile = join(dataRoot(cwd), 'flows.jsonl')
  const legacyBytes = JSON.stringify(legacy, null, 2) + '\n'
  const auditBytes = JSON.stringify({ flowId: legacy.id, type: EVENT.flow_started, detail: { title: legacy.title } }) + '\n'
  writeFileSync(legacyFile, legacyBytes)
  writeFileSync(auditFile, auditBytes)

  // 唯一的读取路径是库。旧格式文件躺着也不会被当成流程或事件，
  // 插件既不读也不删——「不再使用」比「顺手清理」少一次误删的机会。
  const problems = []
  assert.deepEqual(readSnapshots(cwd, problems), [])
  assert.deepEqual(problems, [])
  assert.deepEqual(readEvents(cwd).events, [])
  assert.equal(readFileSync(legacyFile, 'utf8'), legacyBytes)
  assert.equal(readFileSync(auditFile, 'utf8'), auditBytes)
  assert.equal(existsSync(join(dataRoot(cwd), DATABASE_NAME)), false, '项目目录里不再有库')
  assert.equal(storedRows(cwd), 0, '只读路径不往库里写这个目录的行')
})

test('第二条审计写入失败回滚快照和本事务全部事件', (t) => {
  const cwd = temp(t)
  const flow = createFlow({ sessionId: 'sess_rollback', cwd, title: '待提交', preset: 'fast', brief: '' })
  // 初始化表后注入失败，确保失败发生在快照和本批第一条审计写入之后。
  const seed = createFlow({ sessionId: 'sess_seed', cwd, title: '已有流程', preset: 'fast', brief: '' })
  assert.equal(commitFlowChange(seed, () => {}).ok, true)
  const db = new DatabaseSync(join(storeRoot(), DATABASE_NAME))
  try {
    db.exec(`
      CREATE TRIGGER fail_second_audit BEFORE INSERT ON audit
      WHEN json_extract(NEW.body, '$.detail.order') = 2
      BEGIN SELECT RAISE(ABORT, 'forced second audit failure'); END;
    `)
  } finally {
    db.close()
  }

  const rejected = commitFlowChange(flow, (next, record) => {
    next.title = '不可见'
    record({ event: EVENT.flow_started, detail: { order: 1 } })
    record({ event: EVENT.flow_started, detail: { order: 2 } })
  })
  assert.equal(rejected.ok, false)
  assert.match(rejected.message, /forced second audit failure/)
  assert.equal(flow.title, '待提交')
  assert.deepEqual(flow.events, [])
  const problems = []
  assert.deepEqual(readSnapshots(cwd, problems).map(({ id }) => id), [seed.id])
  assert.deepEqual(problems, [])
  assert.deepEqual(readEvents(cwd).events, [])
})

const cleanupSession = 'sess_cleanup'
const cleanupFields = [
  'status', 'message', 'count', 'bytes', 'earliest', 'latest', 'titles', 'skipped', 'deleted', 'confirmation',
].sort()

function cleanupTool(cwd) {
  const tool = collectContract().tools.get('flowgate_cleanup')
  assert.equal(typeof tool?.execute, 'function', '通过宿主注册入口取到清理工具')
  return (params = {}, header = { id: cleanupSession, cwd }) => tool.execute(params, { agent: { session: { header } } })
}

function seedCleanupFlow(cwd, title, fields = {}) {
  const flow = Object.assign(createFlow({ sessionId: cleanupSession, cwd, title }), fields)
  const event = recordEvent(flow, EVENT.flow_started, { title })
  saveFlow(flow, flow, [event])
  return flow
}

function storedFlowBytes(cwd, flows) {
  const db = new DatabaseSync(join(storeRoot(), DATABASE_NAME), { readOnly: true })
  try {
    const read = db.prepare('SELECT length(CAST(body AS BLOB)) AS bytes FROM flows WHERE id = ?')
    return flows.reduce((sum, flow) => sum + read.get(flow.id).bytes, 0)
  } finally {
    db.close()
  }
}

function cleanupExample(label, value) {
  if (process.env.FLOWGATE_CLEANUP_EXAMPLE === '1') console.log(label, JSON.stringify(value))
}

test('清理工具先预览，再按确认令牌删除 11 条终态快照并完整保留审计证据', async (t) => {
  const cwd = temp(t)
  const terminal = []
  const timestamp = (day) => '2026-11-' + String(day).padStart(2, '0') + 'T08:00:00.000Z'
  for (let index = 1; index <= 9; index++) {
    terminal.push(seedCleanupFlow(cwd, '历史流程 ' + index, {
      finished: true,
      closure: { kind: 'passed', at: timestamp(index) },
      updatedAt: timestamp(29),
      createdAt: '2026-10-01T08:00:00.000Z',
    }))
  }
  terminal.push(seedCleanupFlow(cwd, '旧版已完成', {
    finished: true, updatedAt: timestamp(10), createdAt: '2026-10-01T08:00:00.000Z',
  }))
  terminal.push(seedCleanupFlow(cwd, '旧版已放弃', {
    cancelled: true, updatedAt: null, createdAt: timestamp(11),
  }))
  const active = seedCleanupFlow(cwd, '进行中的流程')
  const auditBefore = readEvents(cwd)
  assert.equal(auditBefore.events.length, 12)
  const evidenceDir = join(dataRoot(cwd), 'evidence')
  const evidence = join(evidenceDir, terminal[0].id + '.json')
  assert.equal(ensureTerminalEvidence(terminal[0]), evidence)
  const evidenceBytes = readFileSync(evidence, 'utf8')
  assert.equal(JSON.parse(evidenceBytes).flowId, terminal[0].id)
  const cleanup = cleanupTool(cwd)

  const preview = await cleanup()
  assert.deepEqual(Object.keys(preview).sort(), cleanupFields)
  assert.equal(preview.status, 'preview', preview.message)
  assert.ok(preview.message)
  assert.equal(preview.count, 11)
  assert.equal(preview.bytes, storedFlowBytes(cwd, terminal))
  assert.equal(preview.earliest, timestamp(1), '有 closure.at 时优先于 updatedAt 和 createdAt')
  assert.equal(preview.latest, timestamp(11), '缺少 closure.at 时回退到 updatedAt，再回退到 createdAt')
  assert.deepEqual(preview.titles, terminal.slice(0, 10).map(({ title }) => title))
  assert.equal(preview.skipped, 0, '进行中的流程正常排除，不计为无法确认')
  assert.equal(preview.deleted, 0)
  assert.equal(typeof preview.confirmation, 'string')
  assert.ok(preview.confirmation)
  assert.equal(readSnapshots(cwd).length, 12, '预览不会删除任何快照')
  cleanupExample('flowgate_cleanup preview', preview)

  const deleted = await cleanup({ confirmation: preview.confirmation })
  assert.deepEqual(Object.keys(deleted).sort(), cleanupFields)
  assert.equal(deleted.status, 'deleted', deleted.message)
  assert.equal(deleted.deleted, 11)
  assert.deepEqual(readSnapshots(cwd).map(({ id }) => id), [active.id])
  assert.deepEqual(readEvents(cwd), auditBefore)
  assert.equal(readFileSync(evidence, 'utf8'), evidenceBytes)
  for (const { id } of terminal) {
    const archived = JSON.parse(readFileSync(join(evidenceDir, id + '.json'), 'utf8'))
    assert.equal(archived.flowId, id)
  }
  assert.equal(existsSync(join(evidenceDir, active.id + '.json')), false)
  cleanupExample('flowgate_cleanup deleted', deleted)
  const remaining = await cleanup()
  assert.equal(remaining.status, 'preview')
  assert.equal(remaining.count, 0)
  assert.equal(remaining.bytes, 0)
  assert.equal(remaining.confirmation, '')
  cleanupExample('flowgate_cleanup remaining', remaining)
})

test('证据目录不能写入时，确认清理保留快照与审计', async (t) => {
  const cwd = temp(t)
  const terminal = seedCleanupFlow(cwd, '等待保存证据', { finished: true })
  const auditBefore = readEvents(cwd)
  const evidencePath = join(dataRoot(cwd), 'evidence')
  // 流程库搬出项目目录之后，工作区数据根不会再被写库顺带建出来——这条用例要自己建。
  mkdirSync(dataRoot(cwd), { recursive: true })
  writeFileSync(evidencePath, '占用证据目录的文件')
  const cleanup = cleanupTool(cwd)
  const preview = await cleanup()
  assert.equal(preview.count, 1, preview.message)
  const failed = await cleanup({ confirmation: preview.confirmation })
  assert.equal(failed.status, 'error', failed.message)
  assert.equal(failed.deleted, 0)
  assert.deepEqual(readSnapshots(cwd).map(({ id }) => id), [terminal.id])
  assert.deepEqual(readEvents(cwd), auditBefore)
  assert.equal(readFileSync(evidencePath, 'utf8'), '占用证据目录的文件')
  rmSync(evidencePath)
  const refreshed = await cleanup()
  const completed = await cleanup({ confirmation: refreshed.confirmation })
  assert.equal(completed.status, 'deleted', completed.message)
  assert.deepEqual(readSnapshots(cwd), [])
  assert.equal(existsSync(join(evidencePath, terminal.id + '.json')), true)
})

test('清理令牌绑定会话和工作区，候选更新使预览令牌失效', async (t) => {
  const cwd = temp(t)
  const otherCwd = temp(t)
  const terminal = seedCleanupFlow(cwd, '原终态', {
    finished: true, closure: { kind: 'passed', at: '2026-11-01T08:00:00.000Z' },
  })
  const cleanup = cleanupTool(cwd)
  const preview = await cleanup()
  assert.equal(preview.status, 'preview', preview.message)
  const params = { confirmation: preview.confirmation }
  assert.equal((await cleanup(params, { id: 'sess_other', cwd })).status, 'stale')
  assert.equal((await cleanup(params, { id: cleanupSession, cwd: otherCwd })).status, 'stale')
  assert.deepEqual(readSnapshots(cwd).map(({ title }) => title), ['原终态'])

  const beforeChange = await cleanup()
  assert.equal(beforeChange.status, 'preview', beforeChange.message)
  assert.ok(beforeChange.confirmation)
  assert.equal(commitFlowChange(terminal, (next) => { next.title = '终态已改' }).ok, true)
  const stale = await cleanup({ confirmation: beforeChange.confirmation })
  assert.deepEqual(Object.keys(stale).sort(), cleanupFields)
  assert.equal(stale.status, 'stale', stale.message)
  assert.equal(stale.deleted, 0)
  assert.deepEqual(readSnapshots(cwd).map(({ title }) => title), ['终态已改'])
  cleanupExample('flowgate_cleanup stale', stale)

  const refreshed = await cleanup()
  assert.equal(refreshed.status, 'preview', refreshed.message)
  assert.notEqual(refreshed.confirmation, beforeChange.confirmation)
  assert.deepEqual(refreshed.titles, ['终态已改'])
  assert.equal((await cleanup({ confirmation: refreshed.confirmation })).status, 'deleted')
  assert.deepEqual(readSnapshots(cwd), [])

  const error = await cleanup({}, { id: cleanupSession })
  assert.deepEqual(Object.keys(error).sort(), cleanupFields)
  assert.equal(error.status, 'error', error.message)
  assert.equal(error.deleted, 0)
  cleanupExample('flowgate_cleanup error', error)
})

test('清理只认本目录库里的终态行：读不出来与认不得的行一律保留', async (t) => {
  const cwd = temp(t)
  const terminal = { finished: true, closure: { kind: 'passed', at: '2026-11-01T08:00:00.000Z' } }
  const known = seedCleanupFlow(cwd, '已知终态', terminal)
  const future = seedCleanupFlow(cwd, '未知格式的终态', {
    ...terminal, schemaVersion: FLOW_SNAPSHOT_VERSION + 1,
  })
  const brokenId = 'f_unreadable'
  seedStored(cwd, brokenId, '{not json')
  const cleanup = cleanupTool(cwd)

  const preview = await cleanup()
  assert.equal(preview.status, 'preview', preview.message)
  assert.equal(preview.count, 1, '只有读得出来、代数认得的终态才是候选')
  assert.equal(preview.bytes, storedFlowBytes(cwd, [known]))
  assert.equal(preview.skipped, 2, '读不出来的行与代数不认得的行各记一条跳过')
  assert.deepEqual(preview.titles, ['已知终态'])
  const deleted = await cleanup({ confirmation: preview.confirmation })
  assert.equal(deleted.status, 'deleted', deleted.message)
  assert.equal(deleted.deleted, 1)
  const db = new DatabaseSync(join(storeRoot(), DATABASE_NAME), { readOnly: true })
  try {
    const count = (id) => db.prepare('SELECT count(*) AS n FROM flows WHERE id = ?').get(id).n
    assert.equal(count(known.id), 0, '确认清理后这一行真的没了')
    assert.equal(count(future.id), 1, '代数不认得的行原地保留')
    assert.equal(count(brokenId), 1, '读不出来的行原地保留')
  } finally {
    db.close()
  }
  const problems = []
  // 代数不认得的那条不载入、但要说清为什么——悄悄少一个流程比报错更糟。
  assert.deepEqual(readSnapshots(cwd, problems), [])
  assert.ok(problems.some(({ reason }) => reason === 'future-version'))
})
