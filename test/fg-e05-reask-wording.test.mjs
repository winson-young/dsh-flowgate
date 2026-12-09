import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply, currentService } from '../lib/index.js'
import { grillReaskHint, grillWordingOf, nextGrillWording, reaskMarkerOf, stageRoundOf } from '../lib/flow.js'

const question = 'slugify 要不要保留？'
const options = [
  { label: '保留', tradeoff: '地址稳定' },
  { label: '去掉', tradeoff: '更好读' },
]

async function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'flowgate-e05-'))
  const id = 'e05-test'
  const session = { header: { id, cwd } }
  const tools = new Map()
  const routes = new Map()
  const handlers = new Map()
  const signal = new AbortController()
  t.after(() => {
    signal.abort()
    rmSync(cwd, { recursive: true, force: true })
  })
  const scoped = {
    effect(fn) { return fn() },
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, [])
      handlers.get(event).push(fn)
      return () => {}
    },
    get(name) {
      if (name === 'sessions') return { get: () => session }
      if (name === 'agents') return { get: () => ({ followup: () => {} }) }
    },
    tools: {
      guard() { return () => {} },
      register(tool) { tools.set(tool.name, tool); return () => {} },
    },
    connection: { fetch: { register(route) { routes.set(route.path, route); return () => {} } } },
  }
  apply({ inject: (_names, callback) => callback(scoped) })
  const execOf = (name, args = {}) => ({ name, arguments: args, agent: { session }, signal: signal.signal })
  const execute = (name, args = {}) => tools.get(name).execute(args, execOf(name, args))
  await execute('flowgate_start', { title: '追问措辞', brief: '核对反问与重问' })
  const flow = currentService().require(id)
  const action = async (kind, payload) => {
    const response = await routes.get('/api/flowgate/action').fetch(new Request('http://host/api/flowgate/action', {
      method: 'POST', body: JSON.stringify({ sessionId: id, action: kind, payload }),
    }))
    return { status: response.status, body: await response.json() }
  }
  const ask = async (args = {}) => {
    const result = execute('flowgate_ask', { question, options, ...args })
    await Promise.race([result, new Promise(resolve => setImmediate(resolve))])
    const pending = flow.grill.pending
    assert.ok(pending, '追问应同时挂出卡片')
    return { pending, result, answer: (customText, selected = []) => action('answer', { questionId: pending.id, selected, customText }) }
  }
  return { flow, tools, ask, execute, action, cwd, session, handlers, execOf }
}

/** 原生通道：宿主把 ask_user_question 的结果交回来，插件只读 answers 里的 id / selected / custom。 */
async function nativeAnswer(fixtureState, custom, questionId = 'native-' + Math.random().toString(36).slice(2)) {
  const exec = { name: 'ask_user_question', agent: { session: fixtureState.session }, arguments: {} }
  const result = { isError: false, value: { answers: [{ id: questionId, question: 'slugify 要不要保留？', selected: [], custom }] } }
  for (const handler of fixtureState.handlers.get('tools/result') ?? []) await handler(exec, result)
  return questionId
}

test('反问词表只认反问，不认正常回答', () => {
  assert.equal(reaskMarkerOf('slugify 是什么'), '是什么')
  assert.equal(reaskMarkerOf('  什么意思？  '), '什么意思')
  assert.equal(reaskMarkerOf('我看不懂你的问题'), '看不懂')
  assert.equal(reaskMarkerOf('用 slugify 就行'), '')
  assert.equal(reaskMarkerOf('保留，理由都明白'), '')
  assert.equal(reaskMarkerOf(''), '')
  assert.equal(reaskMarkerOf(null), '')
  assert.equal(reaskMarkerOf('说实话这是问题吗'), '')
})

test('追问失败同一轮累加，换轮从 1 重记', () => {
  const flow = { stage: 'S1', stages: { S1: { round: 1 } }, grill: {} }
  const first = nextGrillWording(flow, '问题一')
  assert.equal(first.round, 1)
  assert.equal(first.count, 1)
  assert.equal(first.question, '问题一')
  assert.equal(new Date(first.at).toISOString(), first.at)
  flow.grill.wording = first
  assert.equal(nextGrillWording(flow, '问题二').count, 2)
  assert.equal(nextGrillWording(flow, '问'.repeat(300)).question.length, 200)
  // 换轮（退回 S1 重新审批）后旧账不算数：上一轮的失败不跟着压下一轮。
  flow.stages.S1.round = 2
  assert.equal(grillWordingOf(flow), null)
  const reset = nextGrillWording(flow, '问题三')
  assert.equal(reset.count, 1)
  flow.grill.wording = reset
  assert.equal(grillWordingOf(flow).count, 1)
  // 两档要求：第一次换大白话重问；已经重问过还被反问就改用推荐项。
  assert.match(grillReaskHint('这是什么', 1), /换大白话重问/)
  assert.match(grillReaskHint('这是什么', 1), /一次追问失败/)
  assert.match(grillReaskHint('听不懂', 2), /按推荐定/)
})

test('反问的答案回执带重问要求，并记一次追问失败', async (t) => {
  const { flow, tools, ask } = await fixture(t)
  const { result, answer } = await ask()
  assert.equal((await answer('slugify 是什么')).status, 200)
  const receipt = await result
  assert.equal(receipt.answers[0].reaskCount, 1)
  assert.match(receipt.answers[0].reask, /换大白话重问/)
  assert.equal(flow.grill.wording.count, 1)
  assert.equal(flow.grill.wording.round, stageRoundOf(flow))
  assert.equal(flow.grill.wording.question, question)
  // Agent 读的 render 文字也要带这条要求：反问失败不能只留在流程状态里。
  const text = tools.get('flowgate_ask').output.render({}, receipt)[0].text
  assert.match(text, /换大白话重问/)
})

test('第 2 次仍反问：不再换问法，改用推荐项', async (t) => {
  const { flow, ask } = await fixture(t)
  const first = await ask()
  await first.answer('这是什么')
  await first.result
  const second = await ask()
  assert.equal((await second.answer('听不懂')).status, 200)
  const receipt = await second.result
  assert.equal(receipt.answers[0].reaskCount, 2)
  assert.match(receipt.answers[0].reask, /按推荐定/)
  assert.match(receipt.answers[0].reask, /先不定/)
  assert.equal(flow.grill.wording.count, 2)
})

test('正常回答不计数、不乱加字段', async (t) => {
  const { flow, tools, ask } = await fixture(t)
  const { pending, result, answer } = await ask()
  assert.equal((await answer('保留 slugify')).status, 200)
  const receipt = await result
  // 回执契约不变：只有反问才带 reask / reaskCount。
  assert.deepEqual(receipt, { answers: [{ id: pending.id, question, selected: [], custom: '保留 slugify', by: 'user' }], waitReason: '' })
  assert.equal(flow.grill.wording, undefined)
  assert.equal(grillWordingOf(flow), null)
  const text = tools.get('flowgate_ask').output.render({}, receipt)[0].text
  assert.doesNotMatch(text, /追问失败|换大白话/)
})

test('原生提问的反问同样计入，status 里看得见提醒', async (t) => {
  const { flow, execute, session, handlers } = await fixture(t)
  const before = await execute('flowgate_status', {})
  assert.doesNotMatch(before.summary, /本轮追问失败/)
  await nativeAnswer({ session, handlers }, 'slugify 什么意思')
  assert.equal(flow.grill.wording.count, 1)
  assert.equal(flow.grill.wording.round, stageRoundOf(flow))
  // 原生通道回执文字插件改不了：提醒写进 S1 status，Agent 接手时照样看得见。
  const after = await execute('flowgate_status', {})
  assert.match(after.summary, /本轮追问失败 1 次/)
  assert.match(after.summary, /用户反问「slugify 要不要保留？」/)
  assert.match(after.summary, /大白话/)
})
