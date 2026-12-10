import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { apply } from '../lib/index.js'

// ---------------------------------------------------------------------------
// FG-E09：S1 提交 open_questions 的 deferred 回执，数量只能报一次。
//
// 背景（FG-18）：flowgate_doc 发现未决问题时返回 needs-revision。旧实现里
// 「还有 N 项用户先不定」既由组装层拼在主 message 外层，又随 acceptance 的
// deferred.message 进入同一个 message，于是同一句话出现两遍；退回明细
// revisions 也可能带着数量前缀。修复后的口径：
//
//   - 数量只按真实 open_questions 条数，在 flowgate_doc 组装层报一次；
//   - deferred.message 只讲问题本身：「未决问题还没定下来：<原文>。再问一次
//     ——这一项不定，流程就停在这。」；
//   - revisions 每条未决问题一行「「<问题>」用户说过先不定，还没定下来：
//     再问一次。」，不带「还有 N 项」前缀；
//   - 状态侧 docBlocked.title 用真实条数，docBlocked.detail 与回执 revisions
//     逐项一致。
//
// 守五条不变量：
// (1) 单条未决问题：decision=needs-revision，preset 保留，message 中
//     「还有 1 项用户先不定」恰好一次，且仍含问题原文与「这一项不定，流程
//     就停在这」；revisions 长度 1，不含「还有」前缀。
// (2) 两条未决问题：message 中「还有 2 项用户先不定」恰好一次；revisions
//     长度 2，各自包含对应问题原文、互不重复。
// (3) 状态侧：/api/flowgate/state 的 docBlocked.title 含真实条数一次，
//     docBlocked.detail 与回执 revisions 深相等。
// (4) 整份回执可 JSON 往返且深比较不变。
// (5) 静态守卫：message 里数量前缀匹配数 === 1，revisions 里 === 0；
//     守卫本身也用一个反例样本证明不是恒真。
// ---------------------------------------------------------------------------

// 数量前缀只允许出现在主 message：revisions 是逐条明细，不是汇总。
const PENDING_COUNT_PREFIX = /还有 \d+ 项用户先不定/g

function countPendingPrefix(value) {
  if (typeof value !== 'string') return 0
  return (value.match(PENDING_COUNT_PREFIX) ?? []).length
}

/** 回执必须能原样 JSON 往返——宿主按 JSON 传递，任何不可序列化的值都会丢。 */
function assertJsonRoundTrip(receipt, label) {
  assert.deepEqual(JSON.parse(JSON.stringify(receipt)), receipt, label + ' 的整份回执必须可 JSON 往返')
}

/**
 * FG-18 的核心守卫：数量前缀在主 message 里恰好一次，在 revisions 里一次都没有。
 * expectedCount 必须等于真实的 open_questions 条数，不是随便某个数字。
 */
function assertPendingCountOnlyOnMessage(receipt, expectedCount, questions) {
  const phrase = '还有 ' + expectedCount + ' 项用户先不定'
  assert.equal(countPendingPrefix(receipt.message), 1,
    '主 message 里「还有 N 项用户先不定」必须恰好一次：' + JSON.stringify(receipt.message))
  assert.equal(receipt.message.split(phrase).length - 1, 1,
    '主 message 必须报告真实条数「' + phrase + '」且只报一次：' + JSON.stringify(receipt.message))
  assert.equal(receipt.revisions.length, questions.length,
    'revisions 条数必须等于真实未决问题条数：' + JSON.stringify(receipt.revisions))

  const leaked = receipt.revisions.reduce((total, line) => total + countPendingPrefix(line), 0)
  assert.equal(leaked, 0, 'revisions 是逐条明细，不能再带数量前缀：' + JSON.stringify(receipt.revisions))
  assert.ok(receipt.revisions.every((line) => !line.includes('还有')),
    'revisions 每行只讲问题本身，不能出现「还有」：' + JSON.stringify(receipt.revisions))

  questions.forEach((question, index) => {
    assert.ok(receipt.message.includes(question),
      '主 message 必须含第 ' + (index + 1) + ' 条未决问题原文：' + JSON.stringify(receipt.message))
    assert.ok(receipt.revisions[index].includes(question),
      'revisions[' + index + '] 必须包含对应问题原文：' + JSON.stringify(receipt.revisions[index]))
    assert.ok(receipt.revisions[index].includes('再问一次'),
      'revisions[' + index + '] 必须说清要再问一次：' + JSON.stringify(receipt.revisions[index]))
  })
}

/** 状态侧的 docBlocked 必须与这次交件回执说同一件事。 */
function assertDocBlockedMirrors(view, receipt, expectedCount) {
  const blocked = view?.doc?.docBlocked
  assert.ok(blocked, '状态里必须有 doc.docBlocked：' + JSON.stringify(view?.doc?.docBlocked))
  assert.equal(countPendingPrefix(blocked.title), 1,
    'docBlocked.title 里数量前缀必须恰好一次：' + JSON.stringify(blocked.title))
  assert.ok(blocked.title.includes('还有 ' + expectedCount + ' 项用户先不定'),
    'docBlocked.title 必须用真实条数：' + JSON.stringify(blocked.title))
  assert.deepEqual(blocked.detail, receipt.revisions,
    'docBlocked.detail 必须与回执 revisions 逐项一致：' + JSON.stringify(blocked.detail))
}

// ---------------------------------------------------------------------------
// 宿主夹具：会话、shell、路由与工具注册。只搭到能真实走完 S1 交件的程度。
// 做法与 fg-e08-receipt-schema.test.mjs 的 makeHost 一致：apply() + 最小 scoped。
// ---------------------------------------------------------------------------

function freshCwd() {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-e09-'))
  mkdirSync(join(dir, 'src'), { recursive: true })
  mkdirSync(join(dir, 'test'), { recursive: true })
  writeFileSync(join(dir, 'src', 'app.js'), 'export const value = 1\n')
  writeFileSync(join(dir, 'test', 'app.test.mjs'), "import assert from 'node:assert/strict'\nassert.equal(1, 1)\n")
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'e09-fixture', scripts: { test: 'node --test test/app.test.mjs' } }, null, 2) + '\n')
  return dir
}

const cleanScope = () => ({
  files_expected_to_change: ['src/app.js', 'test/app.test.mjs'],
  commands: ['node --test test/app.test.mjs'],
  command_sources: [{ command: 'node --test test/app.test.mjs', from: 'package.json scripts.test' }],
  features: [{ id: 'F-1', what: '把要求落地', done_when: '验收标准通过' }],
  out_of_scope_explicitly: [],
  acceptance_criteria: [{
    id: 'AC-1',
    when: '改完 src/app.js',
    then: 'node --test 通过',
    verification: { method: 'unit', procedure: '跑 node --test test/app.test.mjs', commands: ['node --test test/app.test.mjs'] },
  }],
})

// 已问定的决策非空，保证退回的原因只可能是 deferred，而不是「什么都没澄清」。
const BASE_GRILL = {
  decisions: [{ question: '这次要做到什么程度？', answer: '只验证 deferred 回执的数量与措辞' }],
  assumptions: [],
}

const CLEAN_GIT = ' M src/app.js\n---numstat---\n1\t0\tsrc/app.js\n'

function makeHost(cwd, sessionId) {
  const tools = new Map()
  const routes = new Map()
  const session = { header: { id: sessionId, cwd } }
  const shell = {
    resolve: (request) => ({ ...request, resolved: true }),
    async run() {
      return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        timeoutMs: 0,
        stdout: { text: CLEAN_GIT, truncated: false },
        stderr: { text: '', truncated: false },
      }
    },
  }
  const scoped = {
    effect(fn) { return fn() },
    on() { return () => {} },
    get(name) {
      if (name === 'sessions') return { get: () => session }
      if (name === 'agents') return { get: () => ({ followup: () => {} }) }
      if (name === 'shell') return shell
      return undefined
    },
    tools: {
      guard() { return () => {} },
      register(tool) { tools.set(tool.name, tool); return () => {} },
    },
    connection: { fetch: { register(route) { routes.set(route.path, route); return () => {} } } },
  }
  apply({ inject: (_names, callback) => callback(scoped) })
  const execOf = (name, args = {}) => ({ name, arguments: args, agent: { session } })
  const execute = (name, args = {}) => {
    const tool = tools.get(name)
    assert.ok(tool, '工具未注册：' + name)
    return tool.execute(args, execOf(name, args))
  }
  const request = async (path, body) => {
    const spec = routes.get(path.split('?')[0])
    assert.ok(spec, '路由未注册：' + path)
    const init = body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }
    const response = await spec.fetch(new Request('http://host' + path, init))
    return { status: response.status, body: await response.json() }
  }
  const state = async () => {
    const response = await request('/api/flowgate/state?sessionId=' + sessionId)
    assert.equal(response.status, 200, '读取状态失败：' + JSON.stringify(response.body))
    return response.body
  }
  return { cwd, sessionId, tool: execute, state }
}

/** 启动一条 fast 流程，拿到 S1 交件入口。不依赖 gateMode。 */
async function startFast(host, brief) {
  const started = await host.tool('flowgate_start', { brief, preset: 'fast' })
  assert.equal(started.preset, 'fast', 'flowgate_start 应保留 fast：' + JSON.stringify(started))
  return started
}

// ---------------------------------------------------------------------------

test('单条未决问题：数量只报一次，明细只讲问题', async (t) => {
  const cwd = freshCwd()
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const host = makeHost(cwd, 'sess-e09-single')
  await startFast(host, '验证单条未决问题的 deferred 回执')

  const question = '流程结束后再点撤回，是直接报错还是重开一条？'
  const receipt = await host.tool('flowgate_doc', {
    html: '<p>只验证 deferred 回执的数量与措辞。</p>',
    scope: cleanScope(),
    ...BASE_GRILL,
    open_questions: [question],
  })

  // (1) decision / preset：退回的是 S1 对齐确认，流程仍停在 S1。
  assert.equal(receipt.decision, 'needs-revision', '单条未决问题必须退回再问：' + JSON.stringify(receipt))
  assert.equal(receipt.preset, 'fast', '回执必须保留流程档位：' + JSON.stringify(receipt))
  assert.equal(receipt.frozen, false, '被退回时 scope 不能冻结：' + JSON.stringify(receipt))

  // (1)+(5) 数字只在主 message 报一次；明细里一次都没有。问题原文仍要出现。
  assert.ok(receipt.message.includes(question), '主 message 必须带问题原文：' + JSON.stringify(receipt.message))
  assert.match(receipt.message, /这一项不定，流程就停在这/u,
    '主 message 必须说清这一项不定流程就停在这：' + JSON.stringify(receipt.message))
  assert.equal(receipt.revisions.length, 1, '单条未决问题只能有一条退回明细：' + JSON.stringify(receipt.revisions))
  assertPendingCountOnlyOnMessage(receipt, 1, [question])
  assert.ok(!receipt.revisions[0].includes('还有'),
    'revisions 不能复制「还有 N 项」前缀：' + JSON.stringify(receipt.revisions[0]))

  // (3) 状态侧同步：title 用真实条数，detail 与回执明细一致。
  assertDocBlockedMirrors(await host.state(), receipt, 1)

  // (4) 整份回执 JSON 往返深比较。
  assertJsonRoundTrip(receipt, '单条未决问题')
})

test('两条未决问题：数量按真实条数报一次，明细逐条对应且互不重复', async (t) => {
  const cwd = freshCwd()
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const host = makeHost(cwd, 'sess-e09-double')
  await startFast(host, '验证两条未决问题的 deferred 回执')

  const questions = [
    '流程结束后再点撤回，是直接报错还是重开一条？',
    '验收只跑单元测试，还是也要真实宿主测量？',
  ]
  const receipt = await host.tool('flowgate_doc', {
    html: '<p>只验证 deferred 回执的数量与措辞。</p>',
    scope: cleanScope(),
    ...BASE_GRILL,
    open_questions: questions,
  })

  // (2) 数量必须是真实条数 2，且只报一次。
  assert.equal(receipt.decision, 'needs-revision', '两条未决问题必须退回再问：' + JSON.stringify(receipt))
  assert.equal(receipt.preset, 'fast', '回执必须保留流程档位：' + JSON.stringify(receipt))
  assertPendingCountOnlyOnMessage(receipt, 2, questions)
  assert.equal(receipt.revisions.length, 2, 'revisions 必须按问题条数逐条给出：' + JSON.stringify(receipt.revisions))

  // 每条明细只含自己的问题，两条明细互不重复。
  assert.equal(new Set(receipt.revisions).size, 2, '两条退回明细不能重复：' + JSON.stringify(receipt.revisions))
  assert.ok(!receipt.revisions[0].includes(questions[1]), 'revisions[0] 不能混入第二条问题：' + JSON.stringify(receipt.revisions[0]))
  assert.ok(!receipt.revisions[1].includes(questions[0]), 'revisions[1] 不能混入第一条问题：' + JSON.stringify(receipt.revisions[1]))

  // (3) 状态侧 title 含真实条数一次，detail 与回执 revisions 一致。
  assertDocBlockedMirrors(await host.state(), receipt, 2)

  // (4) 整份回执 JSON 往返深比较。
  assertJsonRoundTrip(receipt, '两条未决问题')
})

test('静态守卫：数量前缀只能出现在主 message，明细里一次都不许有', () => {
  // 修复后的正确形状：主 message 带一次数量前缀，明细只讲问题。
  const good = {
    message: '还有 1 项用户先不定：「某问题」\n这一项不定，流程就停在这。',
    revisions: ['「某问题」用户说过先不定，还没定下来：再问一次。'],
  }
  assert.equal(countPendingPrefix(good.message), 1, '正确形状的主 message 应恰好一次：' + JSON.stringify(good.message))
  assert.equal(good.revisions.reduce((total, line) => total + countPendingPrefix(line), 0), 0,
    '正确形状的明细不应带数量前缀：' + JSON.stringify(good.revisions))

  // 反例一：外层与 deferred.message 各拼一次——FG-18 的原症状。
  const duplicated = {
    ...good,
    message: good.message + '\n还有 1 项用户先不定',
  }
  assert.equal(countPendingPrefix(duplicated.message), 2, '守卫必须能抓住重复的数量前缀')

  // 反例二：数量前缀漏进退回明细。
  const leaked = {
    ...good,
    revisions: [...good.revisions, '还有 1 项用户先不定，再问一次。'],
  }
  assert.ok(leaked.revisions.some((line) => countPendingPrefix(line) > 0), '守卫必须能抓住明细里的数量前缀')
})
