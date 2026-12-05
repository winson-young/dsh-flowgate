import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  RELEASE_REASON_LIMIT,
  WARD_FILENAME,
  releaseWard,
  wardActive,
  wardDigest,
  wardFile,
  writeWard,
  readWard,
} from '../lib/ward.js'
import { archiveWardDoc, readJsonFile, writeJsonAtomic } from '../lib/store.js'
import { appendWardHistory, readWardHistory } from '../lib/sqlite-store.js'
import { createFlow } from '../lib/flow.js'
import { frozenScopeRestoreError, rollbackScopeFile, settleReopenedWard } from '../lib/decisions.js'

const fixture = (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'flowgate-ward-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  mkdirSync(join(cwd, '.dsh-flowgate'), { recursive: true })
  return cwd
}

/**
 * 让流程库写不进去。
 *
 * 库搬成整机一个之后，「把项目里的 .dsh-flowgate 占成文件」不再能造出写失败——
 * 那已经不是库的位置了。真正的位置由 DSH_FLOWGATE_HOME 决定，所以占这里。
 */
const blockedStore = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-ward-store-'))
  const file = join(dir, 'blocked')
  writeFileSync(file, 'not a directory', 'utf8')
  const prior = process.env.DSH_FLOWGATE_HOME
  process.env.DSH_FLOWGATE_HOME = file
  t.after(() => {
    if (prior === undefined) delete process.env.DSH_FLOWGATE_HOME
    else process.env.DSH_FLOWGATE_HOME = prior
    rmSync(dir, { recursive: true, force: true })
  })
}

const wardDoc = (over = {}) => ({
  version: 1,
  frozen_at: '2026-01-01T00:00:00.000Z',
  warded: true,
  released_at: null,
  release_reason: null,
  scope_frozen_without_doc_approval: false,
  in_scope: {
    files_expected_to_change: ['src/a.js', 'src/b.js'],
    commands: ['npm test', 'npm run lint'],
    capabilities: ['修改核心实现'],
    shared_contracts: ['保留既有契约'],
  },
  out_of_scope_explicitly: ['不调整发布流程'],
  acceptance_criteria: [{ id: 'AC-1', verification: { commands: ['npm test'] } }],
  ...over,
})

test('凭据路径由数据目录拼出，不自己抄一遍 .dsh-flowgate', (t) => {
  const cwd = fixture(t)
  assert.equal(wardFile(cwd), join(cwd, '.dsh-flowgate', WARD_FILENAME))
})

test('文件不存在时返回 missing，而不是 corrupt', (t) => {
  const cwd = fixture(t)
  const read = readWard(cwd)
  assert.equal(read.ok, false)
  // 「没有凭据」与「凭据坏了」必须分开：第一次使用不能被判成损坏。
  assert.equal(read.reason, 'missing')
  assert.match(read.message, new RegExp(WARD_FILENAME))
})

test('坏 JSON 返回 corrupt 并带上解析现场', (t) => {
  const cwd = fixture(t)
  writeFileSync(wardFile(cwd), '{ 这不是 JSON', 'utf8')
  const read = readWard(cwd)
  assert.equal(read.ok, false)
  assert.equal(read.reason, 'corrupt')
  assert.match(read.message, /不是合法 JSON/)
})

test('合法 JSON 但不是托管凭据同样算 corrupt', (t) => {
  const cwd = fixture(t)
  // 改造之前的留档没有 warded 标记：把它当成托管凭据等于替用户补签一次字。
  writeFileSync(wardFile(cwd), JSON.stringify({ version: 1, in_scope: { files_expected_to_change: [] } }), 'utf8')
  const read = readWard(cwd)
  assert.equal(read.ok, false)
  assert.equal(read.reason, 'corrupt')
  assert.match(read.message, /不是托管凭据/)

  writeFileSync(wardFile(cwd), JSON.stringify([wardDoc()]), 'utf8')
  assert.equal(readWard(cwd).reason, 'corrupt')
  writeFileSync(wardFile(cwd), 'null', 'utf8')
  assert.equal(readWard(cwd).reason, 'corrupt')
})

test('凭据位置是目录时算 unreadable，不算损坏', (t) => {
  const cwd = fixture(t)
  // 用目录占住凭据路径：文件在、读不动，属于环境问题而不是有人动过内容。
  mkdirSync(wardFile(cwd))
  const read = readWard(cwd)
  assert.equal(read.ok, false)
  assert.equal(read.reason, 'unreadable')
})

test('读写往返：写进去的凭据能原样读回来', (t) => {
  const cwd = fixture(t)
  const doc = wardDoc()
  writeWard(cwd, doc)
  const read = readWard(cwd)
  assert.equal(read.ok, true)
  assert.deepEqual(read.doc, doc)
})

test('只写带托管标记的文档：拒绝把半成品落到用户盘上', (t) => {
  const cwd = fixture(t)
  assert.throws(() => writeWard(cwd, { version: 1 }), /warded/)
  assert.throws(() => writeWard(cwd, null), /warded/)
  assert.equal(readWard(cwd).reason, 'missing')
})

test('解除托管只盖章不删条款：files 与 commands 长度不变', (t) => {
  const cwd = fixture(t)
  const doc = wardDoc()
  writeWard(cwd, doc)
  const released = releaseWard(cwd, { reason: '这个目录转给别人维护了' })
  assert.equal(released.ok, true)
  assert.equal(released.alreadyReleased, false)
  const read = readWard(cwd)
  assert.equal(read.ok, true)
  // 条款一个字都不删：事后要判断「这个目录能不能信任」，靠的就是这一份。
  assert.equal(read.doc.in_scope.files_expected_to_change.length, doc.in_scope.files_expected_to_change.length)
  assert.equal(read.doc.in_scope.commands.length, doc.in_scope.commands.length)
  assert.deepEqual(read.doc.in_scope.files_expected_to_change, doc.in_scope.files_expected_to_change)
  assert.equal(typeof read.doc.released_at, 'string')
  assert.equal(read.doc.release_reason, '这个目录转给别人维护了')
  assert.equal(wardActive(read.doc), false)
})

test('解除必须写明原因，且原因超长时截断', (t) => {
  const cwd = fixture(t)
  writeWard(cwd, wardDoc())
  assert.throws(() => releaseWard(cwd, { reason: '   ' }), /必须写明原因/)
  assert.throws(() => releaseWard(cwd), /必须写明原因/)

  const long = '原'.repeat(RELEASE_REASON_LIMIT + 50)
  const released = releaseWard(cwd, { reason: long })
  assert.equal(released.doc.release_reason.length > RELEASE_REASON_LIMIT, true)
  assert.match(released.doc.release_reason, /…（超长已截断）$/)
})

test('解除是幂等的：后来者不能把解除时刻改成现在', (t) => {
  const cwd = fixture(t)
  writeWard(cwd, wardDoc())
  const first = releaseWard(cwd, { reason: '第一次解除', at: '2026-02-02T00:00:00.000Z' })
  assert.equal(first.doc.released_at, '2026-02-02T00:00:00.000Z')
  const second = releaseWard(cwd, { reason: '第二次解除', at: '2026-03-03T00:00:00.000Z' })
  assert.equal(second.alreadyReleased, true)
  // 解除时刻是一条「一次真实执行」的证据，重复调用不能篡改它。
  assert.equal(second.doc.released_at, '2026-02-02T00:00:00.000Z')
  assert.equal(second.doc.release_reason, '第一次解除')
})

test('没有凭据时解除返回 missing，不凭空造一份空凭据', (t) => {
  const cwd = fixture(t)
  const released = releaseWard(cwd, { reason: '顺手调用' })
  assert.equal(released.ok, false)
  assert.equal(released.reason, 'missing')
  assert.equal(readWard(cwd).reason, 'missing')
})

test('指纹只盖条款：时间戳与格式位变化不影响它', (t) => {
  const cwd = fixture(t)
  const base = wardDigest(wardDoc())
  assert.equal(wardDigest(wardDoc({ frozen_at: '2027-12-31T23:59:59.999Z' })), base)
  assert.equal(wardDigest(wardDoc({ released_at: '2026-05-05T00:00:00.000Z', release_reason: '解除' })), base)
  assert.equal(wardDigest(wardDoc({ scope_risks: { gaps: [], at: '2026-06-06T00:00:00.000Z' } })),
    wardDigest(wardDoc({ scope_risks: { gaps: [], at: '2026-07-07T00:00:00.000Z' } })))
})

test('指纹必须跟着条款变：文件或命令多一条就不是同一份授权', (t) => {
  const cwd = fixture(t)
  const base = wardDigest(wardDoc())
  const moreFiles = wardDoc()
  moreFiles.in_scope.files_expected_to_change = [...moreFiles.in_scope.files_expected_to_change, 'src/c.js']
  assert.notEqual(wardDigest(moreFiles), base)

  const moreCommands = wardDoc()
  moreCommands.in_scope.commands = [...moreCommands.in_scope.commands, 'npm run build']
  assert.notEqual(wardDigest(moreCommands), base)

  const dropped = wardDoc()
  dropped.out_of_scope_explicitly = []
  assert.notEqual(wardDigest(dropped), base)
})

test('指纹忽略键的书写顺序：条款一样就得到一样的指纹', (t) => {
  const left = wardDoc()
  const right = {
    in_scope: {
      shared_contracts: left.in_scope.shared_contracts,
      capabilities: left.in_scope.capabilities,
      commands: left.in_scope.commands,
      files_expected_to_change: left.in_scope.files_expected_to_change,
    },
    acceptance_criteria: left.acceptance_criteria,
    out_of_scope_explicitly: left.out_of_scope_explicitly,
    scope_frozen_without_doc_approval: false,
    release_reason: null,
    released_at: null,
    warded: true,
    frozen_at: left.frozen_at,
    version: 1,
  }
  assert.equal(wardDigest(right), wardDigest(left))
})

test('非托管凭据算不出指纹：拿不到就该报错，不能给一个能蒙混的值', () => {
  assert.throws(() => wardDigest({ version: 1 }), /托管凭据/)
  assert.throws(() => wardDigest(null), /托管凭据/)
})

test('readJsonFile 把失败分成可分类的几种，任何情况都不抛', (t) => {
  const cwd = fixture(t)
  const missing = readJsonFile(join(cwd, 'nope.json'))
  assert.equal(missing.ok, false)
  assert.equal(missing.error.code, 'ENOENT')

  const broken = join(cwd, 'broken.json')
  writeFileSync(broken, 'nope', 'utf8')
  assert.equal(readJsonFile(broken).error.code, 'PARSE')

  const big = join(cwd, 'big.json')
  writeFileSync(big, JSON.stringify({ pad: 'x'.repeat(2048) }), 'utf8')
  const limited = readJsonFile(big, 128)
  assert.equal(limited.ok, false)
  assert.equal(limited.error.code, 'TOO_LARGE')
  assert.match(limited.error.message, /超过读取上限/)

  const okFile = join(cwd, 'ok.json')
  writeFileSync(okFile, JSON.stringify({ a: 1 }), 'utf8')
  assert.deepEqual(readJsonFile(okFile), { ok: true, value: { a: 1 }, error: null })
})

// ---------------------------------------------------------------------------
// W3：凭据历史的归档与退回盖章
// ---------------------------------------------------------------------------

test('归档一份凭据：按目录查得到，条款原样留着', (t) => {
  const cwd = fixture(t)
  const flow = createFlow({ sessionId: 'ward-archive', cwd, title: '归档' })
  const doc = wardDoc()
  assert.equal(archiveWardDoc(flow, doc, { kind: 'frozen', digest: wardDigest(doc) }), true)
  const rows = readWardHistory(cwd)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].kind, 'frozen')
  assert.equal(rows[0].frozen_at, doc.frozen_at)
  // 条款全文都在：归档的意义是「事后查得到当初批过什么」。
  assert.deepEqual(rows[0].doc.in_scope.files_expected_to_change, doc.in_scope.files_expected_to_change)
  assert.deepEqual(rows[0].doc.acceptance_criteria, doc.acceptance_criteria)
})

test('归档追加不去重：同一份清单批两次就是两行事实', (t) => {
  const cwd = fixture(t)
  const flow = createFlow({ sessionId: 'ward-archive-twice', cwd, title: '归档两次' })
  const doc = wardDoc()
  archiveWardDoc(flow, doc, { kind: 'frozen' })
  archiveWardDoc(flow, doc, { kind: 'supplement' })
  const rows = readWardHistory(cwd)
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map((row) => row.kind), ['frozen', 'supplement'])
})

test('归档失败只记账、不抛出：调用方正在办的事不受影响', (t) => {
  const cwd = fixture(t)
  const flow = createFlow({ sessionId: 'ward-archive-fail', cwd, title: '归档失败' })
  // 把库的位置占成一个文件：sqlite 建不出来，归档必然失败。
  blockedStore(t)
  const ok = archiveWardDoc(flow, wardDoc(), { kind: 'frozen' })
  assert.equal(ok, false)
  assert.equal(flow.wardFailures.count, 1)
  assert.equal(flow.wardFailures.action, 'frozen')
  assert.ok(flow.wardFailures.message.length > 0)
  // 首次失败补一条事件：读状态的人至少知道这段历史缺了一行。
  assert.equal(flow.events.length, 1)
  assert.equal(flow.events[0].type, 'ward.degraded')
  assert.deepEqual(Object.keys(flow.events[0].detail).sort(), ['action', 'count', 'message'])
})

test('归档连续失败只累加计数，不重复刷事件', (t) => {
  const cwd = fixture(t)
  const flow = createFlow({ sessionId: 'ward-archive-fail-twice', cwd, title: '归档连续失败' })
  blockedStore(t)
  archiveWardDoc(flow, wardDoc(), { kind: 'frozen' })
  archiveWardDoc(flow, wardDoc(), { kind: 'reopened' })
  assert.equal(flow.wardFailures.count, 2)
  assert.equal(flow.wardFailures.action, 'reopened')
  assert.equal(flow.events.length, 1)
})

test('退回 S1 给盘上凭据盖章：作废时刻写上，条款一条不删', (t) => {
  const cwd = fixture(t)
  const flow = createFlow({ sessionId: 'ward-reopen', cwd, title: '退回' })
  const doc = wardDoc()
  writeWard(cwd, doc)
  // 退回之后流程停在 S1 且 scope 未冻结，这正是 settleReopenedWard 的判定条件。
  flow.stage = 'S1'
  flow.scope = { frozen: false, frozenAt: null, withoutDocApproval: false, data: null }
  settleReopenedWard(flow)
  const read = readWard(cwd)
  assert.equal(read.ok, true)
  assert.ok(Number.isFinite(Date.parse(read.doc.released_at)))
  assert.equal(read.doc.release_reason, 'reopened')
  // 条款完整：解除是盖章不是撕掉。
  assert.deepEqual(read.doc.in_scope.files_expected_to_change, doc.in_scope.files_expected_to_change)
  // 盖章之前归档的是「仍然有效」的那一版：历史里那一行的 released_at 必须是空的。
  const rows = readWardHistory(cwd)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].kind, 'reopened')
  assert.equal(rows[0].released_at, null)
  assert.equal(flow.wardFailures, undefined)
})

test('退回 S2 不碰凭据：重做不是重批', (t) => {
  const cwd = fixture(t)
  const flow = createFlow({ sessionId: 'ward-back-s2', cwd, title: '退回 S2' })
  writeWard(cwd, wardDoc())
  flow.stage = 'S2'
  flow.scope = { frozen: true, frozenAt: '2026-01-01T00:00:00.000Z', withoutDocApproval: false, data: {} }
  settleReopenedWard(flow)
  assert.equal(readWard(cwd).doc.released_at, null)
  assert.equal(readWardHistory(cwd).length, 0)
})

test('重复盖章保留第一次的时刻：后来者不能伪造证据时间', (t) => {
  const cwd = fixture(t)
  const flow = createFlow({ sessionId: 'ward-reopen-twice', cwd, title: '重复退回' })
  writeWard(cwd, wardDoc())
  flow.stage = 'S1'
  flow.scope = { frozen: false, frozenAt: null, withoutDocApproval: false, data: null }
  settleReopenedWard(flow)
  const first = readWard(cwd).doc.released_at
  settleReopenedWard(flow)
  assert.equal(readWard(cwd).doc.released_at, first)
  // 归档仍记两次：两次退回都是真的发生过。
  assert.equal(readWardHistory(cwd).length, 2)
})

test('没有凭据时盖章什么都不做：不凭空造一份空凭据', (t) => {
  const cwd = fixture(t)
  const flow = createFlow({ sessionId: 'ward-missing', cwd, title: '无凭据' })
  flow.stage = 'S1'
  flow.scope = { frozen: false, frozenAt: null, withoutDocApproval: false, data: null }
  const result = settleReopenedWard(flow)
  assert.equal(result.reason, 'missing')
  assert.equal(readJsonFile(wardFile(cwd)).ok, false)
})

// ---------------------------------------------------------------------------
// R10：冻结凭据「写进盘了、状态没存上」时的回滚。
// 盘上那份从没生效过，收不回去就会被下一次冻结当成「上一版批过什么」归档。
// ---------------------------------------------------------------------------

test('R10 回滚：写回原内容成功时盘上是旧凭据，不是这次没生效的那份', (t) => {
  const cwd = fixture(t)
  const file = wardFile(cwd)
  const previous = wardDoc({ frozen_at: '2025-12-31T00:00:00.000Z' })
  // 模拟「这次写进去了、状态没提交成功」：盘上已经换成新的一份。
  writeJsonAtomic(file, wardDoc({ frozen_at: '2026-02-02T00:00:00.000Z' }))
  const restored = rollbackScopeFile(file, previous)
  assert.deepEqual(restored, { ok: true, removed: false })
  assert.equal(readWard(cwd).doc.frozen_at, '2025-12-31T00:00:00.000Z')
})

test('R10 回滚：这次是新凭据（盘上原本没有）就直接删掉，不凭空留一份', (t) => {
  const cwd = fixture(t)
  const file = wardFile(cwd)
  writeWard(cwd, wardDoc())
  const restored = rollbackScopeFile(file, undefined)
  assert.deepEqual(restored, { ok: true, removed: false })
  assert.equal(readJsonFile(file).ok, false)
})

test('R10 回滚：写不回去就删掉——宁可盘上什么都没有，也不留一份像凭据的东西', (t) => {
  const cwd = fixture(t)
  const file = wardFile(cwd)
  writeWard(cwd, wardDoc())
  // BigInt 序列化不了：这正是「写回原内容失败」，而删除仍然可行的那条分支。
  const restored = rollbackScopeFile(file, { ...wardDoc(), version: 1n })
  assert.deepEqual(restored, { ok: true, removed: true })
  assert.equal(readJsonFile(file).ok, false)
})

test('R10 回滚：写回和删除都失败时才报错，两件事都要写进错误里', (t) => {
  const cwd = fixture(t)
  const file = wardFile(cwd)
  // 目录：写不进去（rename 到目录失败），也 unlink 不掉。
  mkdirSync(file, { recursive: true })
  const restored = rollbackScopeFile(file, wardDoc())
  assert.equal(restored.ok, false)
  assert.ok(restored.error, '要留下写回失败的原因')
  assert.ok(restored.removeError, '要留下删除失败的原因')
  const failed = frozenScopeRestoreError(new Error('流程状态快照没有保存'), restored, file)
  // 只有 storage-failed 会被 pauseAfterStorageFailure 接住；以前的 AggregateError 没有 code，
  // 于是最需要暂停的那条路反而不暂停。
  assert.equal(failed.code, 'storage-failed')
  assert.equal(failed.what, '冻结 scope 凭据')
  assert.match(failed.message, /冻结 scope 凭据没有保存/u)
  assert.match(failed.message, /流程状态快照没有保存/u)
  assert.match(failed.message, /写回原内容失败/u)
  assert.match(failed.message, /删除也失败/u)
  assert.match(failed.message, /没有生效过的凭据/u)
  assert.match(failed.message, /重试/u)
})

