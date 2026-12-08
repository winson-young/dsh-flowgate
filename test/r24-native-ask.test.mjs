import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply, currentService } from '../lib/index.js'
import { readEvents } from '../lib/store.js'

/**
 * R24：原生提问投影到工作台。
 *
 * 投影的目的只有一个——让不在会话前的人也能看到 Agent 在等什么。所以这里守的是
 * 两条线：投影必须真的出现（source/answerable/选项都要对），以及投影不能变成第二个
 * 作答入口（工作台的 answer 动作必须拒绝 native pending）。
 */

const nativeAsk = (id = 'q1', extra = {}) => ({
  name: 'ask_user_question',
  arguments: {
    questions: [{
      id,
      question: '用哪种方案？',
      header: '选择',
      multi_select: false,
      options: [
        { label: 'A（推荐）', description: '省事' },
        { label: 'B', description: '灵活' },
      ],
      ...extra,
    }],
  },
})

async function fixture(t, stage = 'S2') {
  const cwd = mkdtempSync(join(tmpdir(), 'flowgate-r24-'))
  const id = 'r24-native'
  const session = { header: { id, cwd } }
  const tools = new Map()
  const routes = new Map()
  const signal = new AbortController()
  t.after(() => {
    signal.abort()
    rmSync(cwd, { recursive: true, force: true })
  })
  const handlers = new Map()
  const scoped = {
    effect(fn) { return fn() },
    on(name, handler) { handlers.set(name, handler); return () => {} },
    get(name) {
      if (name === 'sessions') return { get: () => session }
      if (name === 'agents') return { get: () => ({ followup() {} }) }
    },
    tools: {
      guard() { return () => {} },
      register(tool) { tools.set(tool.name, tool); return () => {} },
    },
    connection: { fetch: { register(route) { routes.set(route.path, route); return () => {} } } },
  }
  apply({ inject: (_names, callback) => callback(scoped) })
  const execute = (name, args) => tools.get(name).execute(args, { name, arguments: args, agent: { session }, signal: signal.signal })
  await execute('flowgate_start', { title: '原生提问投影', brief: '核对原生提问在流程里的落点' })
  const flow = currentService().require(id)
  flow.stage = stage
  const onPre = handlers.get('tools/pre-execute')
  const onResult = handlers.get('tools/result')
  const pre = (exec) => onPre({ ...exec, agent: { session }, signal: signal.signal }, () => undefined)
  const result = (exec, payload) => onResult({ ...exec, agent: { session } }, payload)
  const action = async (name, payload) => {
    const response = await routes.get('/api/flowgate/action').fetch(new Request('http://host/api/flowgate/action', {
      method: 'POST', body: JSON.stringify({ sessionId: id, action: name, payload }),
    }))
    return { status: response.status, body: await response.json() }
  }
  const events = (type) => readEvents(cwd).events.filter((event) => event.type === type)
  // grill 投影只走工作台视图（viewOf），flowgate_status 的回执是给 Agent 看的摘要，不含它。
  const state = async () => {
    const response = await routes.get('/api/flowgate/state').fetch(new Request('http://host/api/flowgate/state?sessionId=' + id))
    return { status: response.status, body: await response.json() }
  }
  return { cwd, flow, execute, action, pre, result, events, handlers, state }
}

test('pre-execute 把原生提问投影成只读卡片', async t => {
  const { flow, pre, events } = await fixture(t)
  await pre(nativeAsk('q7'))
  const pending = flow.grill.pending
  assert.ok(pending, '原生提问应在流程里留下 pending')
  assert.equal(pending.id, 'q7')
  assert.equal(pending.source, 'native')
  assert.equal(pending.answerable, false)
  assert.equal(pending.question, '用哪种方案？')
  assert.equal(pending.context, '选择')
  assert.deepEqual(pending.options, [
    { label: 'A', tradeoff: '省事' },
    { label: 'B', tradeoff: '灵活' },
  ])
  const asked = events('grill.asked').at(-1)
  assert.equal(asked.detail.source, 'native')
  assert.equal(asked.detail.questionId, 'q7')
})

test('投影过来的题目在工作台点不动，答案要回会话里给', async t => {
  const { flow, pre, action } = await fixture(t)
  await pre(nativeAsk('q8'))
  const answered = await action('answer', { questionId: flow.grill.pending.id, selected: ['A'], customText: '' })
  assert.equal(answered.status, 409)
  assert.match(answered.body.error, /回到会话/)
  assert.equal(flow.grill.answered.length, 0, '被拒绝的作答不能记进流程')
  assert.equal(flow.grill.pending.id, 'q8', '拒绝作答不该把卡片收掉')
})

test('答案回到会话后，工作台那张卡片自己收起', async t => {
  const { flow, pre, result } = await fixture(t)
  const exec = nativeAsk('q9')
  await pre(exec)
  assert.equal(flow.grill.pending.source, 'native')
  result(exec, { isError: false, value: { answers: [{ id: 'q9', selected: ['A（推荐）'], custom: '' }] } })
  assert.equal(flow.grill.pending, null)
  assert.deepEqual(flow.grill.answered.at(-1).selected, ['A'])
})

test('宿主报错时卡片同样收起，不留下一个早就失效的等待', async t => {
  const { flow, pre, result } = await fixture(t)
  const exec = nativeAsk('q10')
  await pre(exec)
  result(exec, { isError: true })
  assert.equal(flow.grill.pending, null)
})

test('工作台视图把来源与可否作答显式投影出去', async t => {
  const { pre, state } = await fixture(t)
  await pre(nativeAsk('q11'))
  const view = await state()
  assert.equal(view.status, 200)
  assert.equal(view.body.grill.pending.source, 'native')
  assert.equal(view.body.grill.pending.answerable, false)
})

test('工作台卡片路径的 pending 仍然是可作答的 card', async t => {
  const { flow, execute, state } = await fixture(t)
  const waiting = execute('flowgate_ask', {
    question: '选哪个？',
    options: [{ label: 'A', tradeoff: '省事' }, { label: 'B', tradeoff: '灵活' }],
  })
  await Promise.race([waiting, new Promise((resolve) => setImmediate(resolve))])
  assert.ok(flow.grill.pending, '卡片应挂出')
  const view = await state()
  assert.equal(view.body.grill.pending.source, 'card')
  assert.equal(view.body.grill.pending.answerable, true)
})

test('工作台上还有没答的题：原生提问不覆盖它，只留一条 deferred 事件', async t => {
  const { flow, pre, events } = await fixture(t)
  // 模拟工作台卡片留下的 pending：用户正对着这道题，还没答。
  flow.grill.pending = {
    id: 'q_workbench', stage: flow.stage, round: 1, question: '先答这道', context: '',
    options: [], multiSelect: false, allowCustom: true, at: new Date().toISOString(),
  }
  await pre(nativeAsk('q9'))
  assert.equal(flow.grill.pending.id, 'q_workbench', '没答的那道不能被顶掉')
  const asked = events('grill.asked')
  assert.equal(asked.length, 1)
  assert.equal(asked[0].detail.questionId, 'q9')
  assert.equal(asked[0].detail.deferred, true, '被让路的那次提问要留痕')
})

test('一次问多个问题时只投影第一个', async t => {
  const { flow, pre } = await fixture(t)
  const exec = {
    name: 'ask_user_question',
    arguments: {
      questions: [
        { id: 'first', question: '先问这个？', options: [{ label: 'A' }] },
        { id: 'second', question: '再问那个？', options: [{ label: 'B' }] },
      ],
    },
  }
  await pre(exec)
  assert.equal(flow.grill.pending.id, 'first')
  assert.equal(flow.grill.pending.question, '先问这个？')
})

test('流程结束后不再投影', async t => {
  const { flow, pre } = await fixture(t)
  flow.finished = true
  await pre(nativeAsk('q12'))
  assert.equal(flow.grill.pending, null)
})

// ---------------------------------------------------------------------------
// 超时之后换入口重问：原生答案保存成功才算接续，旧卡随之收起。
// ---------------------------------------------------------------------------

/** 超时留下的工作台卡片：题还挂着，Agent 那边的等待早就返回了。 */
function timeoutCard(flow, over = {}) {
  return {
    id: 'q_timeout', stage: flow.stage, round: 1, question: '用哪种方案？', context: '',
    options: [{ label: 'A', tradeoff: '省事' }, { label: 'B', tradeoff: '灵活' }],
    multiSelect: false, allowCustom: true, at: new Date().toISOString(), ...over,
  }
}

test('超时旧卡遇到原生同题提问：先记下接续，答案回来才收起', async t => {
  const { flow, pre, result, events } = await fixture(t)
  flow.grill.pending = timeoutCard(flow)
  const exec = nativeAsk('q20')
  await pre(exec)
  assert.equal(flow.grill.pending.id, 'q_timeout', '答案还没回来，旧卡不能先收')
  assert.equal(flow.grill.pending.resumedByNative, 'q20', '要记下这次原生提问接续的是哪张卡')
  assert.equal(events('grill.asked').at(-1).detail.resumes, 'q_timeout')
  result(exec, { isError: false, value: { answers: [{ id: 'q20', selected: ['A（推荐）'], custom: '' }] } })
  assert.equal(flow.grill.pending, null, '答案保存成功后旧卡要收起')
  const resolved = flow.grill.answered.find((entry) => entry.questionId === 'q_timeout')
  assert.ok(resolved, '旧卡那道题也要记成已回答：' + JSON.stringify(flow.grill.answered))
  assert.equal(resolved.resolvedBy, 'q20')
  assert.deepEqual(resolved.selected, ['A'])
  assert.equal(flow.grill.answered.filter((entry) => entry.questionId === 'q20').length, 1, '原生答案只记一条')
})

test('原生问的是另一道题：不建立接续，旧卡继续挂着', async t => {
  const { flow, pre } = await fixture(t)
  flow.grill.pending = timeoutCard(flow)
  await pre(nativeAsk('q21', { question: '另一个问题？' }))
  assert.equal(flow.grill.pending.id, 'q_timeout', '换了题目，旧卡必须留着')
  assert.equal(flow.grill.pending.resumedByNative, undefined)
})

test('题面只是措辞不同：不算同一道题，旧卡不接续', async t => {
  const { flow, pre } = await fixture(t)
  flow.grill.pending = timeoutCard(flow)
  await pre(nativeAsk('q22', { question: '用哪种方案呢？' }))
  assert.equal(flow.grill.pending.id, 'q_timeout')
  assert.equal(flow.grill.pending.resumedByNative, undefined)
})

test('原生问答报错：接续不成立，旧卡继续待答', async t => {
  const { flow, pre, result } = await fixture(t)
  flow.grill.pending = timeoutCard(flow)
  const exec = nativeAsk('q23')
  await pre(exec)
  result(exec, { isError: true })
  assert.equal(flow.grill.pending.id, 'q_timeout', '没答成，旧卡要留着让用户回来答')
})

test('旧卡已被工作台答过：原生答案回来只记自己那条，不重复', async t => {
  const { flow, pre, result, action } = await fixture(t)
  flow.grill.pending = timeoutCard(flow)
  await action('answer', { questionId: 'q_timeout', selected: ['A'], customText: '' })
  assert.equal(flow.grill.pending, null)
  const exec = nativeAsk('q24')
  await pre(exec)
  result(exec, { isError: false, value: { answers: [{ id: 'q24', selected: ['B'], custom: '' }] } })
  assert.equal(flow.grill.pending, null)
  assert.equal(flow.grill.answered.filter((entry) => entry.questionId === 'q_timeout').length, 1, '旧题只记一次')
})

console.log('全部通过：13 项')
