import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertionsOf, chunkOutput, failedLinesOf } from '../lib/guard.js'
import { createFlow } from '../lib/flow.js'
import { EVENT } from '../lib/events.js'
import { appendStoredOutput, readStoredOutput, saveFlow } from '../lib/sqlite-store.js'
import { deleteCleanupSnapshots, listCleanupSnapshots, readEvents, recordEvent } from '../lib/store.js'

// 命令原始输出不进快照（一次 npm test 实测 168KB，必撞 8MB 快照上限），而是按段落在
// audit_output 表里。这里核两件事：切段是无损的、删除流程时它跟着一起走。
//
// 流程库整机一个，这套用例要断言「库里还剩什么」，必须独占一个数据目录。
// 单独跑这套时 runner 不会注入 DSH_FLOWGATE_HOME，这里补上，免得写进真实 home。
if (!process.env.DSH_FLOWGATE_HOME) {
  const home = mkdtempSync(join(tmpdir(), 'flowgate-output-store-'))
  process.env.DSH_FLOWGATE_HOME = home
  process.on('exit', () => rmSync(home, { recursive: true, force: true }))
}

const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-output-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const AT = '2026-12-07T08:00:00.000Z'

// 种一条真流程：原始输出按 flow_id 归堆，删除又按流程行做连坐，
// 只往 audit_output 里插一行、没有对应的 flows 行，是测不出删除连带的。
const seedFlow = (cwd, title, fields = {}) => {
  const flow = Object.assign(createFlow({ sessionId: 'sess_output', cwd, title }), fields)
  const event = recordEvent(flow, EVENT.flow_started, { title })
  saveFlow(flow, flow, [event])
  return flow
}

test('chunkOutput 按 UTF-8 字节切段：不切出半个汉字，拼回来等于原文', () => {
  // 汉字一个 3 字节。按「字符数」切段，落盘与回读之间就多了一层口径不一致；
  // 按字节切而不管边界，拼回来的原文会缺字。两条都得成立，所以逐段核上限、整体核拼接。
  const text = '中文输出按字节切分，不会切出半个字'
  const chunks = chunkOutput(text, 7)
  assert.equal(chunks.join(''), text)
  assert.ok(chunks.length > 1, '7 字节一段时这段中文必然被切成多段')
  for (const chunk of chunks) {
    assert.ok(Buffer.byteLength(chunk, 'utf8') <= 7, '每段不超过 size：' + chunk)
    assert.ok(chunk.length > 0, '不产出空段：空段会让拼接与分段计数都对不上')
    // 半个字在这里会变成替换字符 U+FFFD，说明切在了多字节序列中间。
    assert.equal(chunk.includes('\uFFFD'), false, '段尾不能是半个字：' + chunk)
  }
  // 恰好等于 size 时就是一段，不多切一刀。
  assert.deepEqual(chunkOutput('abcdefgh', 8), ['abcdefgh'])
  // 空串没有可切的段：空数组，不是 ['']——后者会被数成「存了一段空正文」。
  assert.deepEqual(chunkOutput('', 8), [])
  // size 比一个汉字还小：退化成按码点切，仍然前进、仍然不切出半个字（不能原地打转）。
  const tiny = chunkOutput('中文', 1)
  assert.equal(tiny.join(''), '中文')
  assert.ok(tiny.every((chunk) => chunk.length === 1))
})

test('assertionsOf 只认行首的 TAP 摘要行：末尾的 # pass 12 / # fail 1 才算数', () => {
  assert.deepEqual(assertionsOf('ok 1 - a\nnot ok 2 - b\n# pass 12\n# fail 1\n'), { passed: 12, failed: 1 })
  // 只有 pass：failed 是 null。null 与 0 是两件事——「没写」不能读成「没失败」。
  assert.deepEqual(assertionsOf('# pass 3'), { passed: 3, failed: null })
  // 只写 failed：passed 同样是 null，不替人补 0。
  assert.deepEqual(assertionsOf('# fail 2'), { passed: null, failed: 2 })
  // 一条 TAP 摘要行都没有：null，而不是 {passed:null, failed:null}。
  assert.equal(assertionsOf('all tests passed\n12 passing'), null)
  // # tests / # suites 是别的计数，不是断言结论。
  assert.equal(assertionsOf('# tests 12\n# suites 3'), null)
  // 行首才算：命令正文里出现的「# pass 12」是日志的一部分，不是这条命令的结论。
  assert.equal(assertionsOf('npm test # pass 12'), null)
  assert.equal(assertionsOf(''), null)
  assert.equal(assertionsOf(null), null)
  // 一条命令里跑了两轮：取最后那份结论，不是最上面那份旧的。
  assert.deepEqual(assertionsOf('# pass 3\n# fail 0\n...\n# pass 90\n# fail 1'), { passed: 90, failed: 1 })
})

test('failedLinesOf 只留 not ok 行：最多 3 条、每行截 200 字', () => {
  const lines = failedLinesOf([
    'ok 1 - 通过',
    'not ok 2 - 断言失败：期望 1 得到 2',
    'ok 3 - 通过',
    '  not ok 4 - 缩进的失败行也算',
    'not ok 5 - 第三条',
    'not ok 6 - 第四条不该出现',
    'not okfoo 7 - 不是 TAP 失败行',
  ].join('\n'))
  assert.deepEqual(lines, [
    'not ok 2 - 断言失败：期望 1 得到 2',
    'not ok 4 - 缩进的失败行也算',
    'not ok 5 - 第三条',
  ])
  // 上限 200 字：失败消息可能整段贴出期望值与实际值，全塞进事件里会把快照撑爆。
  const long = failedLinesOf('not ok 1 - ' + 'x'.repeat(500))
  assert.equal(long.length, 1)
  assert.equal(long[0].length, 200)
  assert.deepEqual(failedLinesOf('all good\n# pass 3'), [])
})

test('appendStoredOutput / readStoredOutput 往返：分段数与正文都对得上，没写过的 id 是 null', (t) => {
  const cwd = temp(t)
  const flow = seedFlow(cwd, '往返')
  const chunks = chunkOutput('中文正文测试', 6)
  assert.deepEqual(chunks, ['中文', '正文', '测试'])
  appendStoredOutput(cwd, { flowId: flow.id, id: 'out_roundtrip', chunks, at: AT })

  const stored = readStoredOutput(cwd, flow.id, 'out_roundtrip')
  assert.equal(stored.id, 'out_roundtrip')
  assert.equal(stored.flowId, flow.id)
  assert.equal(stored.chunks, 3)
  assert.equal(stored.text, '中文正文测试')
  assert.equal(stored.at, AT)

  // 没存过的 id：null。返回空串会让「没存下」与「输出为空」分不开，
  // 而这两件事在界面上一个要提示、一个是正常。
  assert.equal(readStoredOutput(cwd, flow.id, 'out_missing'), null)
  // 换个流程拿同一个 id 也读不到：归堆键是 flow_id + id，不是 id 单键。
  const other = seedFlow(cwd, '另一条')
  assert.equal(readStoredOutput(cwd, other.id, 'out_roundtrip'), null)

  // 同一个 (流程, 输出 id) 重写就是覆盖：段号从 1 重新排，读回来仍是这一份正文。
  // 若改成追加，两遍段号会交错拼成「中文中文正文正文测试测试」——那种日志谁也读不懂。
  appendStoredOutput(cwd, { flowId: flow.id, id: 'out_roundtrip', chunks: ['改写后'], at: AT })
  const again = readStoredOutput(cwd, flow.id, 'out_roundtrip')
  assert.equal(again.chunks, 1)
  assert.equal(again.text, '改写后')
})

test('删除流程连带删掉它的原始输出，另一条流程的输出与审计仍在', (t) => {
  const cwd = temp(t)
  const doomed = seedFlow(cwd, '待清理', { finished: true })
  const kept = seedFlow(cwd, '保留', { finished: true })
  appendStoredOutput(cwd, { flowId: doomed.id, id: 'out_doomed', chunks: ['alpha', 'beta'], at: AT })
  appendStoredOutput(cwd, { flowId: kept.id, id: 'out_kept', chunks: ['gamma'], at: AT })
  assert.equal(readStoredOutput(cwd, doomed.id, 'out_doomed').text, 'alphabeta')

  const entries = listCleanupSnapshots(cwd).entries
  const removed = entries.filter(({ flow }) => flow.id === doomed.id)
  assert.equal(removed.length, 1)
  assert.equal(deleteCleanupSnapshots(cwd, removed), 1)

  // 确认框对用户说的是「测试结果一起删」：原始输出留在库里当孤儿，那句话就是假的。
  assert.equal(readStoredOutput(cwd, doomed.id, 'out_doomed'), null)
  // 没被删的那条一行都不许少：删除按 flow_id + cwd_key 定位，不能误伤同目录的别的流程。
  assert.equal(readStoredOutput(cwd, kept.id, 'out_kept').text, 'gamma')
  assert.deepEqual([...new Set(readEvents(cwd).events.map(({ flowId }) => flowId))], [kept.id])
})
