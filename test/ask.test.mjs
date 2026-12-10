import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply, currentService } from '../lib/index.js'
import { readEvents } from '../lib/store.js'

const question = '本轮采用哪些方案？'
const options = [
  { label: 'A', tradeoff: '简明' },
  { label: 'B', tradeoff: '灵活' },
  { label: 'C', tradeoff: '稳妥', is_recommended: true },
]

async function fixture(t, stage = 'S1') {
  const cwd = mkdtempSync(join(tmpdir(), 'flowgate-ask-'))
  const id = 'ask-test'
  const session = { header: { id, cwd } }
  const tools = new Map()
  const routes = new Map()
  const followups = []
  const signal = new AbortController()
  t.after(() => {
    signal.abort()
    rmSync(cwd, { recursive: true, force: true })
  })
  const scoped = {
    effect(fn) { return fn() },
    on() { return () => {} },
    get(name) {
      if (name === 'sessions') return { get: () => session }
      if (name === 'agents') return { get: () => ({ followup: (...args) => followups.push(args) }) }
    },
    tools: {
      guard() { return () => {} },
      register(tool) { tools.set(tool.name, tool); return () => {} },
    },
    connection: { fetch: { register(route) { routes.set(route.path, route); return () => {} } } },
  }
  apply({ inject: (_names, callback) => callback(scoped) })
  const execute = (name, args) => tools.get(name).execute(args, { name, arguments: args, agent: { session }, signal: signal.signal })
  await execute('flowgate_start', { title: '追问回归', brief: '核对追问与记录' })
  const flow = currentService().require(id)
  flow.stage = stage
  const action = async (action, payload) => {
    const response = await routes.get('/api/flowgate/action').fetch(new Request('http://host/api/flowgate/action', {
      method: 'POST', body: JSON.stringify({ sessionId: id, action, payload }),
    }))
    return { status: response.status, body: await response.json() }
  }
  const open = async (args = {}) => {
    const result = execute('flowgate_ask', { question, options, ...args })
    await Promise.race([result, new Promise(resolve => setImmediate(resolve))])
    const pending = flow.grill.pending
    assert.ok(pending, '追问应同时挂出卡片')
    const answer = (selected, customText = '') => action('answer', { questionId: pending.id, selected, customText })
    return { pending, answer, result }
  }
  return { tool: tools.get('flowgate_ask'), flow, open, cwd, followups, signal, action }
}

test('选项推荐位和多选开关通过正式工具注册', async t => {
  const { tool, open } = await fixture(t)
  const { properties } = tool.parameters
  assert.equal(properties.options.items.properties.is_recommended.type, 'boolean')
  assert.equal(properties.multi_select.type, 'boolean')
  assert.equal(properties.recommended, undefined)
  assert.deepEqual(tool.output.schema.required, ['answers', 'waitReason'])
  const { pending, answer, result } = await open()
  assert.equal(pending.multiSelect, false)
  assert.equal(pending.options[2].is_recommended, true)
  assert.equal((await answer(['A'])).status, 200)
  // by 记的是「这条答案是用户自己定的」还是「按推荐定的」：结项时用户有权分清哪几条是系统替他选的。
  assert.deepEqual(await result, { answers: [{ id: pending.id, question, selected: ['A'], custom: '', by: 'user' }], waitReason: '' })
})

for (const stage of ['S2', 'S3', 'S4']) {
  test(stage + ' 可以挂出追问并接收自定义答案', async t => {
    const { open } = await fixture(t, stage)
    const { pending, answer, result } = await open()
    assert.equal(pending.stage, stage)
    assert.equal((await answer([], '自定义方案')).status, 200)
    assert.deepEqual((await result).answers, [{ id: pending.id, question, selected: [], custom: '自定义方案', by: 'user' }])
  })
}

test('多选拒绝非法答案，规范化顺序并持久化审计', async t => {
  const { open, flow, cwd } = await fixture(t, 'S2')
  const { pending, answer, result } = await open({ multi_select: true })
  const empty = await answer([])
  assert.equal(empty.status, 409)
  assert.match(empty.body.error, /至少选 1 项/)
  const unknown = await answer(['不存在的选项'])
  assert.equal(unknown.status, 409)
  assert.match(unknown.body.error, /不存在的选项/)
  assert.equal((await answer(['A'], '选项和自定义不能同时送出')).status, 409)
  assert.equal(flow.grill.pending.id, pending.id)
  assert.equal((await answer(['C', 'A'])).status, 200)
  assert.deepEqual((await result).answers[0].selected, ['A', 'C'])
  assert.deepEqual(flow.grill.answered.at(-1).selected, ['A', 'C'])
  assert.deepEqual(readEvents(cwd).events.find(event => event.type === 'grill.answered').detail.selected, ['A', 'C'])
  for (const selected of [['A'], ['A', 'C'], ['A', 'A']]) {
    const next = await open({ multi_select: true })
    assert.equal((await next.answer(selected)).status, 200)
    assert.deepEqual((await next.result).answers[0].selected, [...new Set(selected)])
  }
})

test('缺省单选拒绝两项，等待中断时返回空答案，迟到多选完整唤醒', async t => {
  const { open, signal, followups } = await fixture(t, 'S3')
  const single = await open()
  const invalid = await single.answer(['A', 'C'])
  assert.equal(invalid.status, 409)
  assert.match(invalid.body.error, /这道题只收一项/)
  await single.answer(['B'])
  await single.result
  const late = await open({ multi_select: true })
  signal.abort()
  const result = await late.result
  assert.deepEqual(result.answers, [])
  assert.ok(result.waitReason)
  assert.equal((await late.answer(['C', 'A'])).status, 200)
  assert.match(JSON.stringify(followups), /A、C/)
})

test('答题不会释放阶段门禁，阶段退回会清除旧题', async t => {
  const { open, flow, action, signal } = await fixture(t, 'S2')
  const { gates } = currentService()
  const gate = gates.wait(flow.sessionId, 'gate', 2000, signal.signal)
  const first = await open()
  assert.equal((await first.answer(['A'])).status, 200)
  assert.deepEqual((await first.result).answers[0].selected, ['A'])
  assert.equal(gates.hasWaiter(flow.sessionId, 'gate'), true)

  const second = await open()
  const view = currentService().view(flow.sessionId)
  const expected = { flowId: view.id, stage: view.stage, revision: view.rollbackRevision }
  const back = await action('gate', { decision: 'back', to: 'S1', trigger: 'user', expected })
  assert.equal(back.status, 200, JSON.stringify(back.body))
  await gate
  assert.deepEqual(await second.result, { answers: [], waitReason: 'stale' })
  assert.equal(flow.grill.pending, null)
  assert.equal((await second.answer(['A'])).status, 409)
})
