/**
 * G68：「本轮读过」要认全部受支持的读取入口，没算的那一次也要说清缺什么。
 *
 * 缺陷起点：单文件查看工具不在读取入口白名单里，于是「用单文件工具读了 result.txt」
 * 被判成没读过，换成批量读取工具才放行。同一个文件、同一份报告，两种工具两种结论。
 * 这里把分支固定下来：三种入口都认，打不开 / 只看属性 / 读错工作区 / 上一轮记录 /
 * 入口不认识各自给出自己的原因。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { auditReviewReadResult, recordReadAttempts } from '../lib/guard.js'
import { unreadAngleGaps } from '../lib/subagents.js'

const SRC = ['第一行', '中间一行', '最后一行']

function makeFlow(t, declared, hunks = [{ file: declared[0], added: 1, removed: 0 }]) {
  const cwd = mkdtempSync(join(tmpdir(), 'flowgate-g68-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  for (const file of declared) {
    const path = resolve(cwd, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, SRC.join('\n') + '\n')
  }
  return {
    cwd,
    stage: 'S3',
    reviewReads: [],
    reviewReadMisses: [],
    reviewReadsPrev: [],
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

const pass = (id = 'correctness', name = '正确性') => ({ id, name, verdict: 'pass', findings: [] })

/** 与 index.js 的 noteReviewReads 同一套动作：痕迹与 misses 都留在流程上。 */
function readInto(flow, name, args) {
  const reads = new Set(Array.isArray(flow.reviewReads) ? flow.reviewReads : [])
  const misses = Array.isArray(flow.reviewReadMisses) ? flow.reviewReadMisses.slice() : []
  recordReadAttempts(reads, flow, name, args, misses)
  flow.reviewReads = [...reads]
  flow.reviewReadMisses = misses
  return [...reads]
}

test('G68：单文件查看、批量读取、单文件读取三种入口都算读过', (t) => {
  const flow = makeFlow(t, ['result.txt'])
  for (const [name, args] of [
    ['ops_inspect_local_file', { path: 'result.txt' }],
    ['ops_read_files', { files: [{ path: 'result.txt' }] }],
    ['read', { file_path: 'result.txt' }],
  ]) {
    const fresh = makeFlow(t, ['result.txt'])
    const reads = readInto(fresh, name, args)
    assert.deepEqual(reads, ['result.txt'], name)
    assert.deepEqual(unreadAngleGaps(fresh, [pass()], reads).gaps, [], name)
  }
  // run_code 里转发的同一次调用展开后仍是受支持的入口。
  const forwarded = readInto(flow, 'run_code', { code: 'return await tools.ops_inspect_local_file({"path":"result.txt"})' })
  assert.deepEqual(forwarded, ['result.txt'])
  assert.deepEqual(unreadAngleGaps(flow, [pass()], forwarded).gaps, [])
})


test('G68：顺序组合不能把尚未执行的读取计入本轮评审', (t) => {
  const flow = makeFlow(t, ['a.txt', 'b.txt'])
  const code = 'await tools.read({"file_path":"a.txt"}); return await tools.read({"file_path":"b.txt"})'
  assert.deepEqual(readInto(flow, 'run_code', { code }), [])
  assert.deepEqual(readInto(flow, 'read', { file_path: 'a.txt' }), ['a.txt'])
  auditReviewReadResult(flow, { name: 'run_code', arguments: { code } }, { isError: true })
  assert.deepEqual(flow.reviewReads, ['a.txt'])
  assert.deepEqual(readInto(flow, 'run_code', {
    code: 'return await Promise.all([tools.read({"file_path":"b.txt"})])',
  }), ['a.txt', 'b.txt'])
})

test('G68：调用失败时撤掉刚才的痕迹，并说明这个文件打不开', (t) => {
  const flow = makeFlow(t, ['result.txt'])
  assert.deepEqual(readInto(flow, 'ops_inspect_local_file', { path: 'result.txt' }), ['result.txt'])
  auditReviewReadResult(flow, { name: 'ops_inspect_local_file', arguments: { path: 'result.txt' } }, { isError: true })
  assert.deepEqual(flow.reviewReads, [])
  const { gaps } = unreadAngleGaps(flow, [pass()], flow.reviewReads)
  assert.deepEqual(gaps[0].reasons, [{ file: 'result.txt', reason: 'open-failed' }])
})

test('G68：只看了文件属性不算读过内容', (t) => {
  const flow = makeFlow(t, ['result.txt'])
  const reads = readInto(flow, 'ops_stat', { path: 'result.txt' })
  assert.deepEqual(reads, [])
  const { gaps } = unreadAngleGaps(flow, [pass()], reads)
  assert.deepEqual(gaps[0].reasons, [{ file: 'result.txt', reason: 'stat-only' }])
})

test('G68：读的是流程根之外的同名文件，不算本工作区的事实', (t) => {
  const flow = makeFlow(t, ['result.txt'])
  const outside = resolve(flow.cwd, '..', 'elsewhere', 'result.txt')
  const reads = readInto(flow, 'ops_inspect_local_file', { path: outside })
  assert.deepEqual(reads, [])
  const { gaps } = unreadAngleGaps(flow, [pass()], reads)
  assert.deepEqual(gaps[0].reasons, [{ file: 'result.txt', reason: 'wrong-workspace' }])
})

test('G68：只在上一轮读过，这一轮仍算没读，并说明是上一轮的记录', (t) => {
  const flow = makeFlow(t, ['result.txt'])
  flow.reviewReadsPrev = ['result.txt']
  const { gaps } = unreadAngleGaps(flow, [pass()], [])
  assert.deepEqual(gaps[0].reasons, [{ file: 'result.txt', reason: 'stale-round' }])
})

test('G68：工作台不认识的读取方式不算数，但要在提示里点名', (t) => {
  const flow = makeFlow(t, ['result.txt'])
  const reads = readInto(flow, 'some_future_reader', { path: 'result.txt' })
  assert.deepEqual(reads, [])
  const { gaps, unknownEntries } = unreadAngleGaps(flow, [pass()], reads)
  assert.deepEqual(gaps[0].reasons, [{ file: 'result.txt', reason: 'unrecognized' }])
  assert.deepEqual(unknownEntries, ['some_future_reader'])
})

test('G68：读到一部分时，没读到的那个也要说清原因', (t) => {
  const flow = makeFlow(t, ['a.txt', 'b.txt'], [
    { file: 'a.txt', added: 1, removed: 0 },
    { file: 'b.txt', added: 1, removed: 0 },
  ])
  const reads = readInto(flow, 'read', { file_path: 'a.txt' })
  readInto(flow, 'ops_stat', { path: 'b.txt' })
  const { partial } = unreadAngleGaps(flow, [pass()], reads)
  assert.deepEqual(partial, [{
    id: 'correctness',
    name: '正确性',
    unread: ['b.txt'],
    reasons: [{ file: 'b.txt', reason: 'stat-only' }],
  }])
})
