import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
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

test('assertionsOf 认得 TAP 与 node --test 默认的 spec：分账式缺一行就是 null', () => {
  assert.deepEqual(assertionsOf('ok 1 - a\nnot ok 2 - b\n# pass 12\n# fail 1\n'), { passed: 12, failed: 1 })
  // 0.3.60 只认 TAP。node --test 22 起默认打 spec（ℹ 而不是 #），本项目自己的测试
  // 因此在账本里永远写着「没有自报断言计数」。下面几行是 2026-12-07 实测
  // node --test test/quote-match.test.mjs 的真实输出副本，一个字没改。
  const spec = [
    '✔ G46：行首缩进、制表符、全角空格与行尾空白都不参与比较 (0.4707ms)',
    '✔ G46：行内空白与字符必须逐字一致，写成另一行照样判不上 (0.0933ms)',
    'ℹ tests 4',
    'ℹ suites 0',
    'ℹ pass 4',
    'ℹ fail 0',
    'ℹ cancelled 0',
    'ℹ skipped 0',
    'ℹ todo 0',
    'ℹ duration_ms 77.1407',
  ].join('\n')
  assert.deepEqual(assertionsOf(spec), { passed: 4, failed: 0 })
  // 分账式缺哪一行就是 null：没写失败数不能读成 0 失败。
  assert.deepEqual(assertionsOf('# pass 3'), { passed: 3, failed: null })
  assert.deepEqual(assertionsOf('ℹ pass 3'), { passed: 3, failed: null })
  assert.deepEqual(assertionsOf('# fail 2'), { passed: null, failed: 2 })
  // # tests / ℹ tests 是别的计数，不是断言结论。
  assert.equal(assertionsOf('# tests 12\n# suites 3'), null)
  assert.equal(assertionsOf('ℹ tests 12\nℹ suites 0'), null)
  // 行首才算：命令正文里出现的「# pass 12」是日志的一部分，不是这条命令的结论。
  assert.equal(assertionsOf('npm test # pass 12'), null)
  assert.equal(assertionsOf(''), null)
  assert.equal(assertionsOf(null), null)
  // 一条命令里跑了两轮：取最后那份结论，不是最上面那份旧的。
  assert.deepEqual(assertionsOf('# pass 3\n# fail 0\n...\n# pass 90\n# fail 1'), { passed: 90, failed: 1 })
})

test('assertionsOf 认得 pytest / vitest / jest / mocha / cargo / rspec 的摘要行', () => {
  // 下面的样本按各框架官方文档 / 官方仓库的原文抄，不是自己编的形状：
  // 摘要式一行就是完整结论，没写失败数时按 0（这些框架有失败一定会写出来）。

  // pytest：默认模式用等号把摘要框起来，-q 模式整行没有等号，两种都要认。
  assert.deepEqual(assertionsOf('============================== 3 passed in 0.09s ==============================='), { passed: 3, failed: 0 })
  assert.deepEqual(assertionsOf('============================ 1 failed in 0.12s ============================='), { passed: 0, failed: 1 })
  assert.deepEqual(assertionsOf('1 passed in 0.12s'), { passed: 1, failed: 0 })
  assert.deepEqual(assertionsOf('1 failed, 1 passed in 0.12s'), { passed: 1, failed: 1 })
  assert.deepEqual(assertionsOf('2 passed, 1 skipped in 0.05s'), { passed: 2, failed: 0 })
  // pytest 的 error 也算没跑过：1 error 与 1 failed 同属「这条命令没通过」。
  assert.deepEqual(assertionsOf('===== 1 error in 0.21s ====='), { passed: 0, failed: 1 })
  // 只有跳过：既没 passed 也没 failed，不猜成 0/0，留空。
  assert.equal(assertionsOf('1 skipped in 0.01s'), null)

  // vitest：Tests 行前面有对齐用的空格（官方 ANSI 快照里是 6 个），剥色后仍在。
  assert.deepEqual(assertionsOf('     Tests  4 passed (4)'), { passed: 4, failed: 0 })
  assert.deepEqual(assertionsOf('     Tests  16 passed | 4 skipped (20)'), { passed: 16, failed: 0 })
  assert.deepEqual(assertionsOf('     Tests  1 failed | 1 passed (2)'), { passed: 1, failed: 1 })
  // Test Files 那行是文件数，不是断言数。
  assert.equal(assertionsOf(' Test Files  4 passed (4)'), null)

  // jest：Tests: 后面用 7 个空格对齐，行尾总是带 total。
  assert.deepEqual(assertionsOf('Tests:       3 passed, 3 total'), { passed: 3, failed: 0 })
  assert.deepEqual(assertionsOf('Tests:       1 failed, 2 passed, 3 total'), { passed: 2, failed: 1 })
  assert.equal(assertionsOf('Test Suites: 1 passed, 1 total'), null)

  // mocha：两个前导空格 + 耗时括号；全挂时 passing 那行是 0。
  assert.deepEqual(assertionsOf('  1 passing (9ms)'), { passed: 1, failed: 0 })
  assert.deepEqual(assertionsOf('  0 passing (9ms)\n  1 failing'), { passed: 0, failed: 1 })
  assert.deepEqual(assertionsOf('  5 passing (12ms)\n  2 failing'), { passed: 5, failed: 2 })

  // cargo test：通过时也写 0 failed，五个计数段总是全在。
  assert.deepEqual(assertionsOf('test result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s'), { passed: 3, failed: 0 })
  assert.deepEqual(assertionsOf('test result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s'), { passed: 1, failed: 1 })

  // RSpec：passed 没直接给，用 examples 减 failures 算。
  assert.deepEqual(assertionsOf('1 example, 0 failures'), { passed: 1, failed: 0 })
  assert.deepEqual(assertionsOf('1 example, 1 failure'), { passed: 0, failed: 1 })
  assert.deepEqual(assertionsOf('8 examples, 3 failures'), { passed: 5, failed: 3 })

  // 上色后仍要认得出：vitest 把对齐空格包在粗体片段里，jest 只包数字。
  const esc = String.fromCharCode(27)
  assert.deepEqual(assertionsOf(esc + '[1m     Tests' + esc + '[22m  ' + esc + '[32m1 failed | 1 passed' + esc + '[39m (2)'), { passed: 1, failed: 1 })
  assert.deepEqual(assertionsOf(esc + '[1mTests:' + esc + '[22m       3 passed, 3 total'), { passed: 3, failed: 0 })
})

test('日志正文里的计数不算成绩单：整行形状不对就不认', () => {
  // mocha 的 passing 行必须带缩进与耗时括号；正文里顺手写的「12 passing」不算。
  assert.equal(assertionsOf('all tests passed\n12 passing'), null)
  // pytest 摘要必须带 in 耗时或等号框；光一句「12 passed」是日志。
  assert.equal(assertionsOf('12 passed'), null)
  // 前面有别的字就不是摘要行：只在行首认。
  assert.equal(assertionsOf('npm test: Tests  5 passed (5)'), null)
  assert.equal(assertionsOf('see # pass 12 in the log'), null)
  // 行内混着别的句子也不认（pytest 那条的 rest 检查）。
  assert.equal(assertionsOf('finished: 3 passed and now exiting'), null)
})

test('failedLinesOf 认得出各框架的失败行：最多 3 条、每行截 200 字', () => {
  const lines = failedLinesOf([
    'ok 1 - 通过',
    'not ok 2 - 断言失败：期望 1 得到 2',
    'ok 3 - 通过',
    '  not ok 4 - 缩进的失败行也算',
    '  not ok 5 - 第三条',
    'not ok 6 - 第四条不该出现',
    'not okfoo 7 - 不是 TAP 失败行',
    '✖ G46：引文对不上 (0.4ms)',
    'FAILED tests/test_api.py::test_login - assert 1 == 2',
  ].join('\n'))
  // 前 3 条按出现顺序取：not ok 2 / 缩进的 not ok 4 / not ok 5。
  assert.deepEqual(lines, [
    'not ok 2 - 断言失败：期望 1 得到 2',
    'not ok 4 - 缩进的失败行也算',
    'not ok 5 - 第三条',
  ])
  // 单条框架的失败行也认：node spec 的 ✖、pytest 的 FAILED。
  assert.deepEqual(failedLinesOf('✖ G46：引文对不上 (0.4ms)'), ['✖ G46：引文对不上 (0.4ms)'])
  assert.deepEqual(failedLinesOf('FAILED tests/test_api.py::test_login - assert 1 == 2'), ['FAILED tests/test_api.py::test_login - assert 1 == 2'])
  assert.deepEqual(failedLinesOf('test krate::bad ... FAILED'), ['test krate::bad ... FAILED'])
  assert.deepEqual(failedLinesOf('3 examples, 1 failure\nrspec ./spec/x_spec.rb:12 # 第 12 行'), ['rspec ./spec/x_spec.rb:12 # 第 12 行'])
  // 上限 200 字：失败消息可能整段贴出期望值与实际值，全塞进事件里会把快照撑爆。
  const long = failedLinesOf('not ok 1 - ' + 'x'.repeat(500))
  assert.equal(long.length, 1)
  assert.equal(long[0].length, 200)
  assert.deepEqual(failedLinesOf('all good\n# pass 3'), [])
  // 正文里形似失败、但不是框架前缀的行不认（误报比漏报更坏）。
  assert.deepEqual(failedLinesOf('error: 12 tests failed'), [])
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

test('真流水：node --test 自己打出来的输出，不靠手抄样本也读得对', () => {
  // 0.3.60 的测试样本是手打的 TAP，等于出题人按答案写题——所以	node --test 默认打 spec
  // 这件事一直没被照出来。这一条真的起一个子进程跑，输出原样喂给 assertionsOf。
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-live-out-'))
  try {
    const ok = join(dir, 'ok.test.mjs')
    writeFileSync(ok, [
      "import test from 'node:test'",
      "import assert from 'node:assert/strict'",
      "test('a', () => assert.ok(true))",
      "test('b', () => assert.equal(1, 1))",
    ].join('\n'))
    const passedRun = spawnSync(process.execPath, ['--test', ok], { encoding: 'utf8' })
    assert.equal(passedRun.status, 0)
    assert.deepEqual(assertionsOf(passedRun.stdout), { passed: 2, failed: 0 })

    // 挂一条：计数与退出码两条证据各说各的，插件两条都读。
    const bad = join(dir, 'bad.test.mjs')
    writeFileSync(bad, [
      "import test from 'node:test'",
      "import assert from 'node:assert/strict'",
      "test('a', () => assert.ok(true))",
      "test('b', () => assert.equal(1, 2))",
    ].join('\n'))
    const failedRun = spawnSync(process.execPath, ['--test', bad], { encoding: 'utf8' })
    assert.notEqual(failedRun.status, 0)
    const seen = assertionsOf(failedRun.stdout + failedRun.stderr)
    assert.equal(seen.passed, 1)
    assert.equal(seen.failed, 1)
    // 失败行也认得出：spec reporter 用 ✖ 标挂掉的那条（文件级汇总也会再标一次，
    // 所以这里只要求「抓到了、且里面有那条挂掉的用例」，不钉死条数）。
    const failedLines = failedLinesOf(failedRun.stdout)
    assert.ok(failedLines.length >= 1)
    assert.ok(failedLines.some((line) => line.startsWith('✖') && line.includes('b')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
