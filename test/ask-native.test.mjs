import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply, currentService } from '../lib/index.js'
import { auditAskResult } from '../lib/guard.js'
import { readEvents } from '../lib/store.js'

const question = '用哪种方案？'
const options = [
  { label: 'A', tradeoff: '省事' },
  { label: 'B', tradeoff: '灵活', is_recommended: true },
  { label: 'C', tradeoff: '稳妥' },
]

async function fixture(t, stage = 'S2') {
  const cwd = mkdtempSync(join(tmpdir(), 'flowgate-ask-native-'))
  const id = 'ask-native'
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
  await execute('flowgate_start', { title: '原生提问', brief: '核对原生提问的记账' })
  const flow = currentService().require(id)
  flow.stage = stage
  const exec = { name: 'ask_user_question', agent: { session } }
  const events = () => readEvents(cwd).events.filter((event) => event.type === 'grill.answered')
  const action = async (name, payload) => {
    const response = await routes.get('/api/flowgate/action').fetch(new Request('http://host/api/flowgate/action', {
      method: 'POST', body: JSON.stringify({ sessionId: id, action: name, payload }),
    }))
    return { status: response.status, body: await response.json() }
  }
  return { flow, exec, events, execute, action, handlers }
}

test('原生回答剥掉推荐位后缀，事件记 source=native', async t => {
  const { flow, exec, events } = await fixture(t)
  const saved = auditAskResult(flow, exec, {
    isError: false,
    value: { answers: [{ id: 'q1', question: '选哪个？', selected: ['B（推荐）'], custom: '' }] },
  })
  assert.equal(saved.ok, true)
  assert.equal(flow.grill.answered.length, 1)
  assert.deepEqual(flow.grill.answered[0].selected, ['B'])
  assert.equal(flow.grill.answered[0].source, 'native')
  const event = events().at(-1)
  assert.equal(event.detail.source, 'native')
  assert.equal(event.detail.questionId, 'q1')
  assert.deepEqual(event.detail.selected, ['B'])
  assert.equal(event.detail.custom, '')
})

test('多选按选项原序剥离，正文里的推荐二字不误伤', async t => {
  const { flow, exec } = await fixture(t)
  auditAskResult(flow, exec, {
    isError: false,
    value: { answers: [{ id: 'q2', selected: ['B（推荐）', 'D', 'C（推荐）备注'], custom: '' }] },
  })
  assert.deepEqual(flow.grill.answered[0].selected, ['B', 'D', 'C（推荐）备注'])
})

test('宿主报错时不写答案，只记一条 skipped 事件', async t => {
  const { flow, exec, events } = await fixture(t)
  const saved = auditAskResult(flow, exec, { isError: true })
  assert.equal(saved.ok, true)
  assert.equal(flow.grill.answered.length, 0)
  const event = events().at(-1)
  assert.equal(event.detail.skipped, true)
  assert.equal(event.detail.source, 'native')
  assert.deepEqual(event.detail.selected, [])
  assert.equal(event.detail.custom, '')
})

test('同一 questionId 只记一次，缺 id 时补 q_ 前缀', async t => {
  const { flow, exec, events } = await fixture(t)
  const result = { isError: false, value: { answers: [{ id: 'q3', selected: ['A'], custom: '' }] } }
  auditAskResult(flow, exec, result)
  auditAskResult(flow, exec, result)
  assert.equal(flow.grill.answered.length, 1)
  assert.equal(events().length, 1)
  auditAskResult(flow, exec, { isError: false, value: { answers: [{ selected: ['A'], custom: '' }] } })
  assert.equal(flow.grill.answered.length, 2)
  assert.match(flow.grill.answered.at(-1).questionId, /^q_/)
})

test('一次结果里的多条答案按 100 条上限保留最近记录', async t => {
  const { flow, exec } = await fixture(t)
  const answers = Array.from({ length: 120 }, (_, index) => ({ id: 'q' + index, selected: ['A'], custom: '' }))
  auditAskResult(flow, exec, { isError: false, value: { answers } })
  assert.equal(flow.grill.answered.length, 100)
  assert.equal(flow.grill.answered.at(-1).questionId, 'q119')
  assert.equal(flow.grill.answered[0].questionId, 'q20')
})

test('工作台卡片路径仍记 source=card', async t => {
  const { flow, execute, action, events } = await fixture(t)
  const waiting = execute('flowgate_ask', { question, options })
  await Promise.race([waiting, new Promise((resolve) => setImmediate(resolve))])
  const pending = flow.grill.pending
  assert.ok(pending, '追问应挂出卡片')
  const answered = await action('answer', { questionId: pending.id, selected: ['B'], customText: '' })
  assert.equal(answered.status, 200)
  assert.equal(flow.grill.answered.at(-1).source, 'card')
  assert.equal(events().at(-1).detail.source, 'card')
})

test('tools/result 钩子把原生答案记进流程', async t => {
  const { flow, exec, handlers, events } = await fixture(t)
  const onResult = handlers.get('tools/result')
  assert.equal(typeof onResult, 'function', 'tools/result 钩子应已注册')
  onResult(exec, { isError: false, value: { answers: [{ id: 'q9', selected: ['C（推荐）'], custom: '' }] } })
  assert.deepEqual(flow.grill.answered.at(-1).selected, ['C'])
  assert.equal(flow.grill.answered.at(-1).source, 'native')
  assert.equal(events().at(-1).detail.source, 'native')
})
