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
import { readJsonFile } from '../lib/store.js'

const fixture = (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'flowgate-ward-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  mkdirSync(join(cwd, '.dsh-flowgate'), { recursive: true })
  return cwd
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
