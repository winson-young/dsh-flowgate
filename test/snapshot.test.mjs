import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FLOW_SNAPSHOT_VERSION, admitSnapshot, readSnapshot, readSnapshots, snapshotVersionOf } from '../lib/snapshot.js'
import { captureTerminalEvidence, createFlow, repairFlow, terminalEvidenceOf } from '../lib/flow.js'
import { buildTerminalEvidence, verifyTerminalEvidence } from '../lib/evidence.js'
import { findingId } from '../lib/ledger.js'
import { EVENT } from '../lib/events.js'
import { DATABASE_NAME, appendWardHistory, saveFlow } from '../lib/sqlite-store.js'
import { cwdKeyOf, dataRoot, deleteCleanupSnapshots, listCleanupSnapshots, readEvents, recordEvent, storeRoot } from '../lib/store.js'
import { commitFlowChange } from '../lib/write.js'
import { collectContract } from '../scripts/collect-contract.mjs'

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

test('低代快照不载入：本项目不兼容旧数据', () => {
  // 旧数据不需要保留：读进来只能靠猜「这是旧格式没有，还是写坏了」，
  // 猜错的方向永远是「把坏值当成正常旧值抹平」。
  const old = {
    id: 'f_legacy', sessionId: 'sess_legacy', cwd: '/tmp/x',
    title: '旧标题。', stage: 'S2', finished: false,
    stages: { S1: { status: 'passed' } },
    shellGrant: true, writeGrants: ['a.js'], unknownField: { keep: 1 },
  }
  const result = admitSnapshot(old)
  assert.equal(result.flow, undefined, '没有版本号的快照不载入')
  assert.equal(result.problem.reason, 'stale-version')
  assert.equal(result.problem.from, 0)
  assert.match(result.problem.message, /没有版本号/)
  assert.match(result.problem.message, /不兼容旧数据/)
  assert.equal(FLOW_SNAPSHOT_VERSION, 4)
  const previous = admitSnapshot({ ...old, schemaVersion: 3, stages: { S3: { reviewOverrides: null } } })
  assert.equal(previous.flow, undefined)
  assert.equal(previous.problem.reason, 'stale-version')
  assert.equal(previous.problem.from, 3)
  assert.equal(previous.problem.limit, 4)
  assert.match(previous.problem.message, /第 3 代.*只读第 4 代/)
})

test('已是当前代数的快照原样返回', () => {
  const current = { id: 'f_now', sessionId: 'sess_now', cwd: '/tmp/y', schemaVersion: FLOW_SNAPSHOT_VERSION,
    stages: { S3: { reviewOverrides: null } } }
  const result = admitSnapshot(current)
  assert.equal(result.from, FLOW_SNAPSHOT_VERSION)
  assert.deepEqual(result.flow, current)
})

test('高于当前代数的快照不载入，并说明原因', () => {
  // 降级读一次就会把不认识的字段丢掉，再写回盘上——等于用一次运行把数据真删了。
  const future = { id: 'f_future', sessionId: 'sess_future', cwd: '/tmp/z', schemaVersion: FLOW_SNAPSHOT_VERSION + 1 }
  const result = admitSnapshot(future)
  assert.equal(result.flow, undefined)
  assert.equal(result.problem.reason, 'future-version')
  assert.equal(result.problem.from, FLOW_SNAPSHOT_VERSION + 1)
  assert.equal(result.problem.limit, FLOW_SNAPSHOT_VERSION)
  assert.match(result.problem.message, /本次未载入/)
  assert.match(result.problem.message, /f_future/)
})

test('非对象输入返回 null，坏数据不影响其他快照恢复', () => {
  for (const raw of [null, undefined, 1, 'x', true, []]) assert.equal(admitSnapshot(raw), null)
})

test('冷恢复与按 ID 读取只认当前代快照', (t) => {
  const cwd = temp(t)
  seedStored(cwd, 'f_legacy', JSON.stringify({ id: 'f_legacy', sessionId: 'sess_a', cwd, title: '旧' }))
  seedStored(cwd, 'f_previous', JSON.stringify({ id: 'f_previous', sessionId: 'sess_previous', cwd, schemaVersion: 3, stages: { S3: { reviewOverrides: null } } }))
  seedStored(cwd, 'f_now', JSON.stringify({ id: 'f_now', sessionId: 'sess_now', cwd, schemaVersion: FLOW_SNAPSHOT_VERSION, title: '当前', stages: { S3: { reviewOverrides: null } } }))
  seedStored(cwd, 'f_future', JSON.stringify({ id: 'f_future', sessionId: 'sess_b', cwd, schemaVersion: FLOW_SNAPSHOT_VERSION + 5 }))
  seedStored(cwd, 'f_broken', '{not json')
  const problems = []
  const out = readSnapshots(cwd, problems)
  assert.equal(out.length, 1)
  assert.equal(out[0].id, 'f_now')
  assert.deepEqual(readSnapshot(cwd, 'f_now'), out[0])
  const repaired = repairFlow(out[0])
  assert.equal(repaired.pausedAt, null)
  assert.equal(repaired.resumeHint, null)
  const reasons = problems.map((item) => item.reason).sort()
  assert.deepEqual(reasons, ['bad-json', 'future-version', 'stale-version', 'stale-version'])
  const previous = problems.find(({ file }) => file === 'f_previous')
  assert.equal(previous?.from, 3)
  const idProblems = []
  assert.equal(readSnapshot(cwd, 'f_previous', idProblems), null)
  assert.deepEqual(idProblems, [previous])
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

test('两个独立读取副本先后提交：后一份被拦下，库里仍是先提交那一份', (t) => {
  const cwd = temp(t)
  const flow = createFlow({ sessionId: 'sess_cas', cwd, title: '初始', preset: 'fast', brief: '' })
  assert.equal(commitFlowChange(flow, () => {}).ok, true)
  const problems = []
  const [first] = readSnapshots(cwd, problems)
  const [second] = readSnapshots(cwd, problems)
  assert.deepEqual(problems, [])
  assert.notEqual(first, second)
  assert.deepEqual(first, second)

  const stored = () => {
    const db = new DatabaseSync(join(storeRoot(), DATABASE_NAME))
    try { return db.prepare('SELECT revision, body FROM main.flows WHERE id=?').get(flow.id) } finally { db.close() }
  }
  const writeTitle = (copy, title) => commitFlowChange(copy, (next, record) => {
    next.title = title
    record({ event: EVENT.flow_started, detail: { title } })
  })
  // 两份副本读的是同一版：先记下这一版，后面用来说明被拦下的到底是哪一版写的。
  const beforeFirst = stored().revision
  assert.equal(first.storageRevision, beforeFirst, '读回来的副本要知道自己是第几版')
  assert.equal(second.storageRevision, beforeFirst)
  assert.equal(writeTitle(first, '先提交').ok, true)
  const afterFirst = stored().revision
  assert.equal(afterFirst, beforeFirst + 1, '写成功之后版本号递增一')
  // 第二份副本是照着写盘之前那一版读出来的，它手上的版本号已经落后于库。
  // 这一写必须被拦下：放它过去，就是把「先提交」那次改动连同事件一起盖掉，
  // 而用户界面上海显示着「先提交」——静默覆盖比报错更糟，它伪造了一条记录。
  const rejected = writeTitle(second, '后提交')
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'storage-conflict')
  assert.match(rejected.message, /另一个宿主更新/)
  assert.equal(second.storageRevision, beforeFirst, '被拦下的那次不能改动副本自己记的版本号')
  assert.equal(stored().revision, afterFirst, '被拦下的一次不能动库里的版本号')
  const [saved] = readSnapshots(cwd, problems)
  assert.deepEqual(problems, [])
  assert.equal(saved.title, '先提交')
  // 快照与审计都停在先提交那一版：被拦下的那次什么都没留下。
  assert.deepEqual(saved.events.map(({ detail }) => detail.title), ['先提交'])
  assert.deepEqual(readEvents(cwd).events.map(({ detail }) => detail.title), ['先提交'])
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
  'status', 'message', 'count', 'bytes', 'earliest', 'latest', 'titles', 'skipped', 'staleLiveCount', 'deleted', 'confirmation',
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

// 凭据历史只能按 flow_id 看：删除之后「这个目录批过哪些版本」里不该再有被删流程的行。
function storedWardFlows(cwd) {
  const db = new DatabaseSync(join(storeRoot(), DATABASE_NAME), { readOnly: true })
  try {
    return db.prepare('SELECT flow_id FROM ward_history WHERE cwd_key = ? ORDER BY seq')
      .all(cwdKeyOf(cwd)).map(({ flow_id }) => flow_id)
  } finally {
    db.close()
  }
}

function cleanupExample(label, value) {
  if (process.env.FLOWGATE_CLEANUP_EXAMPLE === '1') console.log(label, JSON.stringify(value))
}

test('清理工具先预览，再按确认令牌删除 11 条终态快照并连带删掉它们的三处记录', async (t) => {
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
  // 每条流程都有一份凭据历史：它和被取代的凭据一样，属于这条流程而不是这个目录。
  for (const flow of [...terminal, active]) {
    appendWardHistory({
      cwd, flowId: flow.id, digest: 'sha256-' + flow.id, kind: 'frozen',
      frozenAt: '2026-11-01T08:00:00.000Z', at: '2026-11-01T08:00:00.000Z',
      doc: JSON.stringify({ version: 1 }),
    })
  }
  const auditBefore = readEvents(cwd)
  assert.equal(auditBefore.events.length, 12)
  assert.deepEqual(storedWardFlows(cwd), [...terminal, active].map(({ id }) => id))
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
  // 删除是连坐的（用户 2026-12-07 拍板）：被删流程的审计流水与凭据历史一起走，
  // 没被删的那条一行都不许少。只保留「审计事件已保留」这句旧承诺就会在这里失败。
  assert.deepEqual(readEvents(cwd).events.map(({ flowId }) => flowId), [active.id])
  assert.deepEqual(storedWardFlows(cwd), [active.id])
  // 证据随流程行一起删（用户拍板）：清理之后不再有独立的证据文件留下。
  assert.equal(existsSync(join(dataRoot(cwd), 'evidence')), false)
  cleanupExample('flowgate_cleanup deleted', deleted)
  const remaining = await cleanup()
  assert.equal(remaining.status, 'preview')
  assert.equal(remaining.count, 0)
  assert.equal(remaining.bytes, 0)
  assert.equal(remaining.confirmation, '')
  cleanupExample('flowgate_cleanup remaining', remaining)
})

test('删到一半发现候选变了：一行都不删，审计也不动', async (t) => {
  const cwd = temp(t)
  const first = seedCleanupFlow(cwd, '待清理一', { finished: true })
  const second = seedCleanupFlow(cwd, '待清理二', { finished: true })
  const third = seedCleanupFlow(cwd, '待清理三', { finished: true })
  const auditBefore = readEvents(cwd)
  const cleanup = cleanupTool(cwd)
  const preview = await cleanup()
  assert.equal(preview.count, 3, preview.message)

  // 确认之后、真正删之前，另一条连接改了其中一行——revision 是清理身份的组成部分，
  // 变了就说明「这一行不再是用户确认时看到的那一行」。
  // 先按「确认时」的样子取一份候选身份，后面用它冒充确认那一刻的快照。
  const confirmed = listCleanupSnapshots(cwd)
  assert.equal(confirmed.entries.length, 3)
  const db = new DatabaseSync(join(storeRoot(), DATABASE_NAME))
  db.prepare('UPDATE flows SET revision = revision + 1 WHERE id = ?').run(third.id)
  db.close()

  // 第一道：预览令牌带候选摘要，候选一变令牌立刻失效，连删除流程都进不去。
  const stale = await cleanup({ confirmation: preview.confirmation })
  assert.equal(stale.status, 'stale', stale.message)
  assert.equal(stale.deleted ?? 0, 0, '令牌失效时一条都不该删：' + JSON.stringify(stale))

  // 第二道：绕过令牌直接调删除层，删除本身也必须整批原子回滚。
  assert.throws(() => deleteCleanupSnapshots(cwd, confirmed.entries), /流程快照在确认清理后发生变化/)
  assert.deepEqual(readSnapshots(cwd).map(({ id }) => id).sort(), [first.id, second.id, third.id].sort())
  assert.deepEqual(readEvents(cwd), auditBefore)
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
test('G77 / FG-15 清理只预览并删除本目录的历史终态和旧代活行', async (t) => {
  const root = temp(t)
  const cwd = join(root, 'workspace')
  const child = join(cwd, 'child')
  mkdirSync(child, { recursive: true })
  const previousHome = process.env.DSH_FLOWGATE_HOME
  process.env.DSH_FLOWGATE_HOME = join(root, 'home')
  t.after(() => {
    if (previousHome === undefined) delete process.env.DSH_FLOWGATE_HOME
    else process.env.DSH_FLOWGATE_HOME = previousHome
  })
  const terminal = { finished: true }
  const stale = { schemaVersion: FLOW_SNAPSHOT_VERSION - 1 }
  const active = seedCleanupFlow(cwd, '当前代活行')
  const ended = seedCleanupFlow(cwd, '当前代终态', terminal)
  const oldActive = seedCleanupFlow(cwd, '旧代活行', stale)
  const oldEnded = seedCleanupFlow(cwd, '旧代终态', { ...terminal, ...stale })
  const futureActive = seedCleanupFlow(cwd, '未来代活行', { schemaVersion: FLOW_SNAPSHOT_VERSION + 1 })
  const futureEnded = seedCleanupFlow(cwd, '未来代终态', { ...terminal, schemaVersion: FLOW_SNAPSHOT_VERSION + 1 })
  const unknown = createFlow({ sessionId: cleanupSession, cwd, title: '无法辨认代数' })
  const missing = createFlow({ sessionId: cleanupSession, cwd, title: '缺失代数' })
  seedStored(cwd, unknown.id, JSON.stringify({ ...unknown, schemaVersion: String(FLOW_SNAPSHOT_VERSION - 1) }))
  seedStored(cwd, missing.id, JSON.stringify({ ...missing, schemaVersion: undefined }))
  const brokenId = 'fg15-broken'
  seedStored(cwd, brokenId, '{broken')
  const parentActive = seedCleanupFlow(root, '父目录旧代活行', stale)
  const childActive = seedCleanupFlow(child, '子目录旧代活行', stale)
  const cleanup = cleanupTool(cwd)

  const preview = await cleanup()
  assert.equal(preview.status, 'preview', preview.message)
  assert.equal(preview.count, 3)
  assert.equal(preview.staleLiveCount, 1)
  assert.equal(preview.skipped, 5, '未来代、不可辨认代数与坏 JSON 各自计入；当前代活行正常排除')
  assert.equal(preview.bytes, storedFlowBytes(cwd, [ended, oldActive, oldEnded]))
  assert.deepEqual([...preview.titles].sort(), [ended.title, '【旧代遗留】' + oldActive.title, '【旧代遗留】' + oldEnded.title].sort())
  assert.ok(preview.confirmation)
  assert.equal(storedRows(cwd), 9, '预览保留全部行')

  const db = new DatabaseSync(join(storeRoot(), DATABASE_NAME))
  try {
    // 预览后原地改遗留活行的内容，连清单显示的标题也改变，旧令牌必须失效。
    assert.equal(db.prepare('UPDATE flows SET body = json_set(body, ?, ?) WHERE id = ?')
      .run('$.title', '已改的旧代活行', oldActive.id).changes, 1)
    const changed = await cleanup({ confirmation: preview.confirmation })
    assert.equal(changed.status, 'stale', changed.message)
    assert.equal(changed.deleted, 0)
    assert.equal(storedRows(cwd), 9)

    const renewed = await cleanup()
    assert.ok(renewed.titles.includes('【旧代遗留】已改的旧代活行'))
    assert.notEqual(renewed.confirmation, preview.confirmation)
    const deleted = await cleanup({ confirmation: renewed.confirmation })
    assert.equal(deleted.status, 'deleted', deleted.message)
    assert.equal(deleted.deleted, 3)
    assert.equal(deleted.staleLiveCount, 1)
    const exists = db.prepare('SELECT count(*) AS n FROM flows WHERE id = ?')
    for (const { id } of [ended, oldActive, oldEnded]) assert.equal(exists.get(id).n, 0, id)
    for (const { id } of [active, futureActive, futureEnded, unknown, missing, parentActive, childActive, { id: brokenId }]) {
      assert.equal(exists.get(id).n, 1, id)
    }
  } finally {
    db.close()
  }
})

function advisory(file, summary) {
  const finding = { file, resolvedFile: file, line: 1, summary, severity: 'MINOR', kind: 'design', ac: 'AC-1',
    blocking: false, fileInScope: true, acMatched: true }
  return { ...finding, id: findingId(finding) }
}

test('结项证据跟着流程行走：库里能核验，清理时随流程行一起删，审计流水与凭据历史一并删', async (t) => {
  const cwd = temp(t)
  const flow = seedCleanupFlow(cwd, '带证据的终态', {
    finished: true,
    closure: { kind: 'passed', at: '2026-11-01T08:00:00.000Z' },
  })
  // 证据由生产函数组装：手写一份「形状对得上」的对象，测的只是自己的想象力。
  const archived = { ...flow }
  // 一关自动放行、一关用户点过：全自动走完的流程，用户可能一次按钮都没点过。
  const approvedAt = '2026-11-01T07:00:00.000Z'
  archived.doc = {
    html: '<p>已提交</p>', at: '2026-11-01T06:00:00.000Z', decision: { kind: 'approve', by: 'auto', at: approvedAt },
    grill: { assumptions: ['按现有授权范围验收'], decisions: [{ question: '保留入口？', answer: '保留' }] },
    intake: { asked: ['goal', 'done'], missing: ['not_doing', 'commands', 'boundary', 'external'] },
  }
  archived.autoPassed = { S1: { at: approvedAt, round: 1, snapshot: 'snap-1', checks: ['命令清单 1 条：npm test'] } }
  archived.gateReceipts = { g_s2: { stage: 'S2', gateId: 'g_s2', decision: 'pass', next: 'S3', round: 1 } }
  const open = advisory('src/open.js', '补充边界说明')
  const waived = advisory('src/waived.js', '改用统一命名')
  const blocking = { ...advisory('src/blocking.js', '保留既有行为'), severity: 'MAJOR', blocking: true }
  archived.reviewRound = 1
  archived.review = { id: 'r_1', round: 1, blocking: 1, angles: [{ findings: [open, waived, blocking] }] }
  archived.findings = [{ ...waived, state: 'waived', lastSeenRound: 1 }]
  captureTerminalEvidence(archived)
  saveFlow(flow, archived, [])
  const stored = readSnapshots(cwd).find(({ id }) => id === flow.id)
  assert.ok(stored?.terminalEvidence, '结项证据必须随流程状态一起落盘')
  const verified = terminalEvidenceOf(stored)
  assert.equal(verified.ok, true, '库里的证据必须能通过指纹核验')
  assert.equal(verified.data.flowId, flow.id)
  assert.equal(verified.data.acceptance.source, 'closure')
  // 每一关是谁批的：全自动放行与用户逐关点过，在证据里必须分得开。
  assert.deepEqual(verified.data.approvals.map(({ stage, by }) => ({ stage, by })), [
    { stage: 'S1', by: 'auto' },
    { stage: 'S2', by: 'user' },
  ])
  assert.deepEqual(verified.data.approvals[0].checks, ['命令清单 1 条：npm test'])
  assert.equal(verified.data.approvals[1].decision, 'pass')
  assert.deepEqual(verified.data.doc, {
    assumptions: archived.doc.grill.assumptions, intake: archived.doc.intake, decisionCount: 1,
    approval: { by: 'auto', at: approvedAt }, assumptionsOmitted: 0,
  })
  const { review } = verified.data
  assert.equal(review.total, 2)
  assert.equal(review.open, 1)
  assert.equal(review.openDefects, 0)
  assert.equal(review.needsEvidence, 0)
  assert.equal(review.omitted, 0)
  const states = Object.fromEntries(review.items.map(({ id, state }) => [id, state]))
  assert.deepEqual(states, { [open.id]: 'open', [waived.id]: 'waived' })

  // 六条拒绝分支：读路径上每一句「不行」都要能真的被走到，否则等于没有核验。
  const evidence = stored.terminalEvidence
  const reject = (mutate, reason) => {
    const broken = { ...evidence }
    mutate(broken)
    assert.deepEqual(verifyTerminalEvidence(broken, stored), { ok: false, reason })
  }
  assert.equal(verifyTerminalEvidence(null).reason, '证据不存在或格式无效。')
  reject((broken) => { broken.version = 99 }, '证据格式版本不匹配。')
  reject((broken) => { delete broken.flowId }, '证据缺少流程标识。')
  reject((broken) => { broken.flowId = 'f_someone_else' }, '证据不属于这条流程。')
  reject((broken) => { broken.acceptance = { items: null } }, '证据缺少验收账本。')
  reject((broken) => { delete broken.diff }, '证据缺少改动摘要。')
  reject((broken) => { broken.title = '被改过的标题' }, '证据指纹不匹配，内容已被改动。')
  reject((broken) => {
    broken.review = { ...review, items: review.items.map((item) => ({ ...item, state: 'waived' })) }
  }, '证据指纹不匹配，内容已被改动。')

  // 即使指纹正确，缺少评审建议清单的证据也不能通过核验。
  const { review: _review, sha256: _sha256, bytes: _bytes, ...legacyData } = evidence
  const legacySha256 = createHash('sha256').update(JSON.stringify(legacyData)).digest('hex')
  const legacyBody = { ...legacyData, sha256: legacySha256 }
  const legacy = { ...legacyBody, bytes: Buffer.byteLength(JSON.stringify(legacyBody)) }
  assert.deepEqual(verifyTerminalEvidence(legacy, stored), { ok: false, reason: '结项证据缺少评审建议清单。' })

  const auditBefore = readEvents(cwd)
  const cleanup = cleanupTool(cwd)
  const preview = await cleanup()
  assert.equal(preview.status, 'preview', preview.message)
  assert.deepEqual(preview.titles, ['带证据的终态'])
  assert.equal((await cleanup({ confirmation: preview.confirmation })).status, 'deleted')
  // 用户拍板：证据随流程行一起删；这条流程的审计流水与凭据历史也一并删（0.3.59）。
  assert.deepEqual(readSnapshots(cwd), [])
  assert.deepEqual(readEvents(cwd).events.filter(({ flowId }) => flowId === flow.id), [])
  assert.deepEqual(storedWardFlows(cwd), [])
  const db = new DatabaseSync(join(storeRoot(), DATABASE_NAME), { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM flows WHERE id = ?').get(flow.id).n, 0, '证据没有第二张表可留')
  } finally {
    db.close()
  }
})

test('结项证据截断多字节评审建议时保留原始计数和指纹', () => {
  const findings = Array.from({ length: 140 }, (_, i) => advisory('src/file-' + i + '.js', '边界提议'.repeat(150)))
  const flow = {
    id: 'f_review_evidence', stage: 'S4', finished: true, reviewRound: 1,
    review: { id: 'r_1', round: 1, blocking: 0, angles: [{ findings }] },
  }
  const evidence = buildTerminalEvidence(flow, { items: [] })
  const { review } = evidence
  assert.equal(review.total, findings.length)
  assert.equal(review.open, findings.length)
  assert.ok(review.items.length > 0 && review.items.length < 100, '结项证据还要遵守独立字节预算')
  assert.equal(review.items.length + review.omitted, review.total)
  assert.ok(Buffer.byteLength(JSON.stringify(review)) <= 32 * 1024)
  const { bytes, ...body } = evidence
  assert.equal(bytes, Buffer.byteLength(JSON.stringify(body)))
  assert.ok(bytes <= 256 * 1024)
  assert.equal(verifyTerminalEvidence(evidence, flow).ok, true)
})

test('结项证据区分需核实与已接受风险，并校验全量计数和未核实标记', () => {
  const needs = { ...advisory('src/needs.js', '补空编号用例'), kind: 'defect', unverified: true }
  const design = advisory('src/design.js', '命名建议')
  const review = { id: 'r_needs', round: 1, blocking: 0, snapshot: { id: 'snap-r' },
    angles: [{ findings: [needs, design] }] }
  const base = { id: 'f_needs_evidence', stage: 'S4', finished: true, reviewRound: 1, review,
    closure: { kind: 'passed', at: '2026-11-01T08:00:00.000Z' } }

  const open = buildTerminalEvidence({ ...base }, { items: [] })
  assert.equal(open.review.openDefects, 1)
  assert.equal(open.review.needsEvidence, 1)
  const openItem = open.review.items.find(({ id }) => id === needs.id)
  assert.deepEqual({ state: openItem.state, unverified: openItem.unverified, needsEvidence: openItem.needsEvidence },
    { state: 'open', unverified: true, needsEvidence: true })
  assert.equal(verifyTerminalEvidence(open, base).ok, true)
  const { sha256: _sha, bytes: _bytes, ...missingOverride } = structuredClone(open)
  delete missingOverride.closure.overrides
  const sha256 = createHash('sha256').update(JSON.stringify(missingOverride)).digest('hex')
  const signed = { ...missingOverride, sha256 }
  assert.match(verifyTerminalEvidence({ ...signed, bytes: Buffer.byteLength(JSON.stringify(signed)) }, base).reason, /评审越过记录无效/)

  assert.equal(open.closure.overrides, null)
  assert.equal(open.review.blockingOverridden, 0)
  const overrides = {
    by: 'risk', reviewId: review.id, version: review.snapshot.id, at: base.closure.at,
    blocking: 0, unverifiedAngles: [], unverifiedDefectIds: [needs.id],
    dropped: false, coverage: false, rejectedOnly: false,
    droppedAngles: [], coverageAngles: [], rejectedAngles: [], blockingFindingIds: [],
  }
  const accepted = buildTerminalEvidence({
    ...base,
    stages: { S3: { status: 'accepted_with_risk', gate: 'risk_accepted', reviewOverrides: overrides } },
  }, { items: [] })
  const { counts, omitted, ...archivedOverrides } = accepted.closure.overrides
  assert.deepEqual(archivedOverrides, overrides)
  assert.equal(counts.unverifiedDefectIds, 1)
  assert.ok(Object.values(omitted).every((value) => value === 0))
  assert.equal(accepted.review.blockingOverridden, overrides.blocking)
  assert.equal(accepted.review.needsEvidence, 0)
  assert.equal(accepted.review.openDefects, 0)
  const acceptedItem = accepted.review.items.find(({ id }) => id === needs.id)
  assert.deepEqual({ state: acceptedItem.state, unverified: acceptedItem.unverified, needsEvidence: acceptedItem.needsEvidence },
    { state: 'risk_accepted', unverified: true, needsEvidence: false })
  assert.equal(verifyTerminalEvidence(accepted, base).ok, true)

  // 计数与状态被改过但指纹重算：内部关系仍必须拒绝。
  const tamper = (mutate) => {
    const broken = { ...accepted, review: { ...accepted.review } }
    mutate(broken.review)
    const { sha256: _sha, bytes: _bytes, ...body } = broken
    const sha256 = createHash('sha256').update(JSON.stringify(body)).digest('hex')
    return { ...body, sha256, bytes: Buffer.byteLength(JSON.stringify({ ...body, sha256 })) }
  }
  assert.match(verifyTerminalEvidence(tamper((review) => { review.blockingOverridden = 1 }), base).reason,
    /评审阻塞计数不一致/)
  assert.deepEqual(verifyTerminalEvidence(tamper((counts) => { counts.needsEvidence = 1 }), base),
    { ok: false, reason: '结项证据的评审建议计数不一致。' })
  assert.deepEqual(verifyTerminalEvidence(tamper((counts) => {
    counts.items = counts.items.map((item) => item.state === 'risk_accepted' ? { ...item, unverified: false } : item)
  }), base), { ok: false, reason: '结项证据的评审建议状态不一致。' })
})

test('结项拒绝命令按目录过滤已授权条目，并保留原文和最初拒绝阶段', () => {
  const command = 'npm run check  2>&1 | tail -20'
  const root = { command, dir: '.', cwd: '/repo', stage: 'S2' }
  const nested = { ...root, dir: 'packages/sub', cwd: '/repo/packages/sub' }
  const declined = { ...root, command: 'npm run unused', stage: 'S4', deniedStage: 'S2' }
  const base = {
    id: 'f_rejected_commands', stage: 'S4', finished: true,
    scope: { frozen: false, data: { in_scope: { commands: ['npm run check'] } } },
    scopeCycle: {
      pendingCommands: [root, nested, declined], declinedCommands: [declined],
      requests: [
        { ...root, deniedStage: 'S2', deniedAt: 1 },
        { ...nested, deniedStage: 'S2', deniedAt: 1 },
        { ...root, command: 'npm run awaiting-freeze', deniedStage: 'S3', deniedAt: 1 },
        { ...root, command: 'npm run no-denial', deniedStage: 'S2' },
      ],
    },
  }
  const expected = [
    { command: declined.command, cwd: declined.cwd, stage: 'S2', status: 'declined' },
    { command, cwd: nested.cwd, stage: 'S2', status: 'not_decided' },
    { command: 'npm run awaiting-freeze', cwd: root.cwd, stage: 'S3', status: 'not_decided' },
  ]
  for (const kind of ['passed', 'skipped', 'accepted_with_gaps', 'timed_out', 'cancelled', 'finished']) {
    const at = '2026-11-01T08:00:00.000Z'
    const flow = { ...base, updatedAt: at,
      ...(kind === 'cancelled' ? { cancelled: true } : kind === 'finished' ? {} : { closure: { kind, at, testId: null } }) }
    const evidence = buildTerminalEvidence(flow, { items: [] })
    assert.equal(evidence.version, 7)
    assert.equal(evidence.closure.overrides, null)
    assert.equal(evidence.closure.kind, kind)
    assert.equal(evidence.closure.at, at)
    assert.deepEqual(evidence.closure.rejectedCommands, expected)
    assert.equal(evidence.closure.rejectedCommandsOmitted, 0)
    assert.equal(verifyTerminalEvidence(evidence, flow).ok, true)
  }
})

test('结项拒绝命令受字节预算约束，且指纹与格式校验覆盖每一项', () => {
  const pendingCommands = Array.from({ length: 60 }, (_, i) => ({
    command: 'npm run ' + '长'.repeat(269) + i,
    cwd: '/repo', dir: '.', stage: 'S2',
  }))
  const flow = { id: 'f_rejected_budget', stage: 'S4', finished: true, scopeCycle: { pendingCommands } }
  const evidence = buildTerminalEvidence(flow, { items: [] })
  const { rejectedCommands, rejectedCommandsOmitted } = evidence.closure
  assert.ok(rejectedCommands.length > 0 && rejectedCommandsOmitted > 0)
  assert.equal(rejectedCommands.length + rejectedCommandsOmitted, pendingCommands.length)
  assert.ok(Buffer.byteLength(JSON.stringify(rejectedCommands)) <= 32 * 1024)
  assert.ok(evidence.bytes <= 256 * 1024)
  assert.equal(rejectedCommands[0].command, pendingCommands[0].command)
  assert.equal(verifyTerminalEvidence(evidence, flow).ok, true)

  const tampered = structuredClone(evidence)
  tampered.closure.rejectedCommands[0].status = 'declined'
  assert.match(verifyTerminalEvidence(tampered, flow).reason, /指纹不匹配/)

  for (const mutate of [
    (closure) => { delete closure.rejectedCommands },
    (closure) => { closure.rejectedCommandsOmitted = -1 },
    (closure) => { closure.rejectedCommands[0].status = 'authorized' },
    (closure) => { closure.rejectedCommands[0].stage = 'S5' },
    (closure) => { delete closure.rejectedCommands[0].cwd },
    (closure) => { closure.rejectedCommands[0].command = ' ' },
    (closure) => { closure.rejectedCommands[0].cwd = '长'.repeat(32 * 1024) },
    (closure) => { closure.rejectedCommands[1] = closure.rejectedCommands[0] },
  ]) {
    const { sha256: _sha, bytes: _bytes, ...body } = structuredClone(evidence)
    mutate(body.closure)
    const sha256 = createHash('sha256').update(JSON.stringify(body)).digest('hex')
    const signed = { ...body, sha256 }
    assert.match(verifyTerminalEvidence({ ...signed, bytes: Buffer.byteLength(JSON.stringify(signed)) }, flow).reason,
      /拒绝命令清单无效/)
  }
})

test('结项 S1 证据区分未交件、未批准、退回与人工批准', () => {
  const at = '2026-11-01T07:00:00.000Z'
  const base = { id: 'f_s1_doc', stage: 'S1', cancelled: true, cancelledAt: at }
  const doc = {
    html: '<p>已提交</p>', at: '2026-11-01T06:00:00.000Z',
    grill: { assumptions: ['保留 Unicode 😃'], decisions: [{ question: '保留入口？', answer: '保留' }] },
    intake: { asked: ['goal'], missing: ['not_doing', 'done', 'commands', 'boundary', 'external'] },
  }
  const pastApprovals = { old: { stage: 'S1', decision: 'approve', round: 1 } }
  const cancelledBeforeDoc = buildTerminalEvidence({ ...base, gateReceipts: pastApprovals }, { items: [] })
  assert.equal(cancelledBeforeDoc.doc, null)
  assert.deepEqual(cancelledBeforeDoc.approvals, [])
  assert.equal(verifyTerminalEvidence(cancelledBeforeDoc).ok, true)

  for (const decision of [null, { kind: 'revise', at }, { kind: 'skip', at }, { kind: 'approve', at }]) {
    const evidence = buildTerminalEvidence({ ...base, doc: { ...doc, decision }, gateReceipts: pastApprovals }, { items: [] })
    assert.deepEqual(evidence.doc, {
      assumptions: doc.grill.assumptions, intake: doc.intake, decisionCount: 1, approval: null, assumptionsOmitted: 0,
    })
    assert.deepEqual(evidence.approvals, [])
    assert.equal(verifyTerminalEvidence(evidence).ok, true)
  }

  const evidence = buildTerminalEvidence({ ...base, stage: 'S2', doc: { ...doc, decision: { kind: 'approve', by: 'user', at } } }, { items: [] })
  assert.deepEqual(evidence.doc.approval, { by: 'user', at })
  assert.deepEqual(evidence.approvals.map(({ stage, by }) => ({ stage, by })), [{ stage: 'S1', by: 'user' }])
  assert.equal(verifyTerminalEvidence(evidence).ok, true)
})

test('结项 S1 证据按 UTF-8 预算保存完整假设，拒绝旧版与重签的坏形状', () => {
  const assumptions = Array.from({ length: 50 }, (_, i) => i + '假设「边界😃」'.repeat(100))
  const doc = {
    html: '<p>已提交</p>', at: '2026-11-01T06:00:00.000Z',
    grill: { assumptions, decisions: [] },
    intake: { asked: ['goal'], missing: ['not_doing', 'done', 'commands', 'boundary', 'external'] },
  }
  const flow = { id: 'f_s1_doc_budget', stage: 'S1', cancelled: true, doc }
  const evidence = buildTerminalEvidence(flow, { items: [] })
  const kept = evidence.doc.assumptions
  assert.ok(kept.length > 0 && evidence.doc.assumptionsOmitted > 0)
  assert.deepEqual(kept, assumptions.slice(0, kept.length))
  assert.equal(kept.length + evidence.doc.assumptionsOmitted, assumptions.length)
  assert.deepEqual(evidence.doc.intake, doc.intake)
  assert.ok(Buffer.byteLength(JSON.stringify(evidence.doc)) <= 16 * 1024)
  assert.ok(evidence.bytes <= 256 * 1024)
  assert.equal(verifyTerminalEvidence(evidence, flow).ok, true)

  const tampered = structuredClone(evidence)
  tampered.doc.assumptions[0] = '被改过的假设'
  assert.match(verifyTerminalEvidence(tampered, flow).reason, /指纹不匹配/)

  const signedWith = (mutate) => {
    const { sha256: _sha, bytes: _bytes, ...body } = structuredClone(evidence)
    mutate(body)
    const sha256 = createHash('sha256').update(JSON.stringify(body)).digest('hex')
    const signed = { ...body, sha256 }
    return { ...signed, bytes: Buffer.byteLength(JSON.stringify(signed)) }
  }
  const oldFormat = signedWith((body) => { body.version = 5; delete body.doc })
  assert.match(verifyTerminalEvidence(oldFormat, flow).reason, /格式版本不匹配/)
  for (const mutate of [
    (body) => { delete body.doc },
    (body) => { delete body.doc.approval },
    (body) => { body.doc.approval = { by: 'agent', at: '' } },
    (body) => { body.doc.approval = { by: 'user', at: '' } },
    (body) => { body.doc.decisionCount = -1 },
    (body) => { body.doc.assumptionsOmitted = 0.5 },
    (body) => { body.doc.assumptions[0] = 42 },
    (body) => { body.doc.assumptions[0] = '假'.repeat(16 * 1024) },
    (body) => { body.doc.intake.asked = ['unknown'] },
    (body) => { body.doc.intake.missing = ['goal'] },
    (body) => { body.doc.html = '<p>内部原文</p>' },
  ]) {
    assert.match(verifyTerminalEvidence(signedWith(mutate), flow).reason, /需求对齐记录无效/)
  }
})

test('FG-12 当前代冷恢复拒载缺失或无效的 S3 越过记录', () => {
  const base = {
    id: 'f_review_overrides', sessionId: 'sess_review_overrides', cwd: 'D:/Projects/override',
    schemaVersion: FLOW_SNAPSHOT_VERSION, preset: 'fast', stage: 'S4',
  }
  for (const S3 of [
    { status: 'passed' },
    { status: 'accepted_with_risk', gate: 'risk_accepted', reviewOverrides: null },
    { status: 'skipped_by_user', gate: 'skipped', reviewOverrides: { by: 'skip' } },
  ]) {
    const repairs = []
    assert.equal(repairFlow({ ...base, stages: { S3 } }, repairs), null)
    assert.ok(repairs.some(({ fatal, field }) => fatal && field === 'stages.S3.reviewOverrides'))
  }
})

// ── FD-01：快照字段形状归一（G74）────────────────────────────────────────────
// 归一的方向写死在这里：哪类字段规范大小写、哪类往严落、哪类拒载、
// 哪类连带作废。改归一规则必须先改这张表，让分歧在这里先红一次。
test('FG-11 恢复快照撤销未登记豁免并保留旧拒绝与申请记录', () => {
  const raw = {
    id: 'f_repairfd01a2', sessionId: 's-fd02', cwd: 'D:/Projects/fd02', preset: 'fast',
    stages: { S3: { reviewOverrides: null } },
    toolAllowlist: ['future_reader', 'unlag_refresh', 'unlag_refresh'],
    toolDenials: [{ name: 'future_reader', decision: 'allow' }],
    toolAllowRequests: [{ name: 'future_reader' }],
  }
  const repairs = []
  const restored = repairFlow(raw, repairs)
  assert.deepEqual(restored.toolAllowlist, ['unlag_refresh'])
  assert.deepEqual(restored.toolAllowlistPruned, ['future_reader'])
  assert.deepEqual(restored.toolDenials, raw.toolDenials)
  assert.deepEqual(restored.toolAllowRequests, raw.toolAllowRequests)
  assert.ok(repairs.some((entry) => entry.field === 'toolAllowlist' && entry.action === 'tightened'))
  const subsequentRepairs = []
  assert.deepEqual(repairFlow(restored, subsequentRepairs).toolAllowlistPruned, ['future_reader'])
  assert.ok(!subsequentRepairs.some((entry) => entry.field === 'toolAllowlist'))
})

test('repairFlow 按字段类别归一：大小写规范、往严落、认不出拒载、阶段作废连带复位', () => {
  const base = () => ({
    id: 'f_repairfd01a1', sessionId: 's-fd01', cwd: 'D:/Projects/fd01',
    title: '探针', brief: '探针', preset: 'fast',
  })
  const rows = [
    ['preset 大写就地规范', { preset: 'Strict' }, (f) => assert.equal(f.preset, 'strict')],
    ['preset 认不出拒载：档位不能替用户猜', { preset: 'turbo' }, (f, repairs) => {
      assert.equal(f, null)
      assert.ok(repairs.some((e) => e.fatal && e.field === 'preset'))
    }],
    ['preset 没写落 fast', { preset: undefined }, (f) => assert.equal(f.preset, 'fast')],
    ['gateMode 大写往严落 manual', { gateMode: 'AUTO' }, (f) => assert.equal(f.gateMode, 'manual')],
    ['cancelled 字符串 true 规范化', { cancelled: 'true' }, (f) => assert.equal(f.cancelled, true)],
    ['cancelled 认不出拒载', { cancelled: 'yes' }, (f, repairs) => {
      assert.equal(f, null)
      assert.ok(repairs.some((e) => e.fatal && e.field === 'cancelled'))
    }],
    ['finished 数字拒载', { finished: 1 }, (f, repairs) => {
      assert.equal(f, null)
      assert.ok(repairs.some((e) => e.fatal && e.field === 'finished'))
    }],
    ['stage 小写就地规范，产物不动', { stage: 's2', finished: false }, (f) => assert.equal(f.stage, 'S2')],
    ['stage 认不出复位 S1 且产物作废', {
      stage: 'S9', devChanges: { files: [] }, snapshot: { id: 'x' }, closure: { kind: 'passed' },
    }, (f) => {
      assert.equal(f.stage, 'S1')
      assert.equal(f.devChanges, undefined)
      assert.equal(f.snapshot, undefined)
      assert.equal(f.closure, undefined)
    }],
    ['阶段状态大小写规范', { stage: 'S2', finished: false, stages: { S2: { status: 'PASSED' } } },
      (f) => assert.equal(f.stages.S2.status, 'passed')],
    ['阶段状态认不出落 pending', { stage: 'S2', finished: false, stages: { S2: { status: 'done' } } },
      (f) => assert.equal(f.stages.S2.status, 'pending')],
    ['accepted_with_gaps 在形状表里不被洗掉', { stage: 'S4', finished: false, stages: { S4: { status: 'accepted_with_gaps', gate: 'accepted_with_gaps' } } },
      (f) => assert.equal(f.stages.S4.status, 'accepted_with_gaps')],
    ['scope.frozen 真值往严落 false', { finished: false, scope: { frozen: 1 } }, (f) => assert.equal(f.scope.frozen, false)],
    ['closure.kind 大写规范', { finished: true, closure: { kind: 'PASSED' } }, (f) => assert.equal(f.closure.kind, 'passed')],
    ['closure.kind 认不出拒载', { finished: true, closure: { kind: 'somehow' } }, (f, repairs) => {
      assert.equal(f, null)
      assert.ok(repairs.some((e) => e.fatal && e.field === 'closure.kind'))
    }],
    ['干净快照零修复', {}, (f, repairs) => assert.deepEqual(repairs, [])],
    ['cancelled true 走结项路径释放 scope', { cancelled: 'true' }, (f) => {
      assert.equal(f.scope.frozen, false)
      assert.equal(f.scopeReleaseReason, 'cancelled')
    }],
    // ── FD-06：门禁决定的枚举口径 ──
    ['doc.decision 脏 kind 清成 null（幂等分支只认合法决定）', { doc: { decision: { kind: 'who-knows' } } }, (f) => assert.equal(f.doc.decision, null)],
    ['doc.decision 合法 kind 保留', { doc: { decision: { kind: 'approve' } } }, (f) => assert.equal(f.doc.decision?.kind, 'approve')],
    ['lastRollback 脏 at 置空（防重复退回的幂等不能拿 NaN 比时间）', { lastRollback: { at: 'x', trigger: 'user', reason: 'user' } }, (f) => assert.equal(f.lastRollback, null)],
    ['lastRollback 合法条目保留', { lastRollback: { at: 1700000000000, trigger: 'user', reason: 'user' } }, (f) => assert.equal(f.lastRollback?.trigger, 'user')],
    ['gateRequested kind / endKind 认不出落 null', { finished: false, stages: { S2: { gateRequested: { kind: 'mystery', endKind: 'whatever', id: 'g1', at: '2026-12-09T00:00:00.000Z' } } } }, (f) => {
      assert.equal(f.stages.S2.gateRequested.kind, null)
      assert.equal(f.stages.S2.gateRequested.endKind, null)
      assert.equal(f.stages.S2.gateRequested.id, 'g1')
    }],
  ]
  for (const [label, patch, check] of rows) {
    const repairs = []
    const flow = repairFlow({ ...base(), ...patch, stages: { S3: { reviewOverrides: null }, ...patch.stages } }, repairs)
    check(flow, repairs)
    assert.ok(Array.isArray(repairs), label + ' 的 repairs 必须是数组')
  }
})

// 静态守门：这些枚举在 lib 里只许有一份字面量（stages.js 的形状表），
// 其他文件要判枚举必须 import，不许再抄一份——抄了迟早漂移（FD-01 的病根）。
test('形状表是枚举的唯一字面量出处', () => {
  const stagesSrc = readFileSync(new URL('../lib/stages.js', import.meta.url), 'utf8')
  for (const name of ['STAGE_STATUSES', 'GATE_STATES', 'CLOSURE_KINDS', 'GATE_MODES', 'SETTLED_STATUSES', 'GATE_DECIDED']) {
    assert.ok(stagesSrc.includes('export const ' + name), 'stages.js 缺形状表 ' + name)
  }
  // 只禁「数组字面量 + includes」这种白名单判断：写侧赋值（record.status = '…'）
  // 与单值比较（=== 'skipped_by_user'）是合法使用，不是抄表。
  for (const file of ['flow.js', 'progress.js', 'decisions.js', 'sqlite-store.js', 'evidence.js']) {
    const src = readFileSync(new URL('../lib/' + file, import.meta.url), 'utf8')
    assert.ok(!/\[[^\]]*'(?:skipped_by_user|accepted_with_risk|accepted_with_gaps|advisories_accepted)'[^\]]*\]\.includes\(/.test(src),
      file + ' 里又抄了一份状态白名单数组，请 import stages.js 的形状表')
  }
})


