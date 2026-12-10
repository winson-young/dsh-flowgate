import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply } from '../lib/index.js'
import { BUILTIN_ANALYSIS_RULES } from '../lib/stages.js'
import { projectSummary } from '../lib/profile.js'

// R25：S1 追问的口径。问得对不对没有自动判据（判据②：不许在缺证据时也算通过），
// 所以这里只钉住三件事：规则里写没写、工具描述里写没写、启动/唤醒文案里有没有项目背景。
// 「Agent 实际会问出什么」靠真机跑一次看，不在这份测试里假装能测。

function makeRepo(t, files) {
  const cwd = mkdtempSync(join(tmpdir(), 'flowgate-grill-wording-'))
  for (const [name, body] of Object.entries(files)) writeFileSync(join(cwd, name), body)
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  return cwd
}

function pointsOf(id) {
  const rule = BUILTIN_ANALYSIS_RULES.find((item) => item.id === id)
  assert.ok(rule, '找不到规则 ' + id)
  return rule.points.join('；')
}

test('S1 的两条规则写明了问题形态，不只是数量纪律', () => {
  const goal = pointsOf('clarify-goal')
  assert.match(goal, /只问用户说了算的事/)
  assert.match(goal, /写进 assumptions，不拿去问用户/)
  assert.match(goal, /用户答不上来的问题说明问错了/)
  // 原来那两句不能被替换掉：一次一个问题仍是数量纪律的底线。
  assert.match(goal, /一次一个问题/)

  const grill = pointsOf('grill-until-agreed')
  assert.match(grill, /不出现类名、函数名、文件路径、协议名/)
  assert.match(grill, /什么情况下、做了什么、看到什么/)
  assert.match(grill, /不要问「这样设计好不好」/)
  assert.match(grill, /必须问成具体数字或具体场景/)
  assert.match(grill, /不提前把后面的问题摆出来/)
  assert.match(grill, /未决问题清零/)
})

test('项目背景只取仓库自己写下的两处，读不到就整行不出现', (t) => {
  const both = projectSummary(makeRepo(t, {
    'package.json': JSON.stringify({ name: 'shift-planner', description: '给门店排班的内部工具' }),
    'README.md': '# shift-planner\n\n排班说明\n',
  }))
  assert.match(both, /项目背景：这个仓库是「shift-planner」/)
  assert.match(both, /给门店排班的内部工具/)
  assert.match(both, /追问时用这个项目的说法/)
  // README 的一级标题只是项目名本身，不该重复成「「x」——x」。
  assert.doesNotMatch(both, /——shift-planner/)

  const readmeOnly = projectSummary(makeRepo(t, { 'README.md': '# 门店排班助手\n' }))
  assert.match(readmeOnly, /门店排班助手/)

  const nameOnly = projectSummary(makeRepo(t, { 'package.json': JSON.stringify({ name: 'shift-planner' }) }))
  assert.match(nameOnly, /这个仓库叫「shift-planner」/)

  assert.equal(projectSummary(makeRepo(t, {})), null)
})

test('启动文案与唤醒消息都把项目背景念给 Agent', async (t) => {
  const cwd = makeRepo(t, {
    'package.json': JSON.stringify({ name: 'shift-planner', description: '给门店排班的内部工具' }),
    'README.md': '# shift-planner\n',
  })
  // 同一片目录同一时刻只允许一条流程（workspace-busy），唤醒用例换一个目录。
  const wakeCwd = makeRepo(t, {
    'package.json': JSON.stringify({ name: 'shift-planner', description: '给门店排班的内部工具' }),
    'README.md': '# shift-planner\n',
  })
  const ids = ['grill-start', 'grill-wake']
  const sessions = new Map([[ids[0], { header: { id: ids[0], cwd } }], [ids[1], { header: { id: ids[1], cwd: wakeCwd } }]])
  const delivered = []
  const tools = new Map()
  const routes = new Map()
  const signal = new AbortController()
  t.after(() => signal.abort())
  const scoped = {
    effect(fn) { return fn() },
    on() { return () => {} },
    get(name) {
      if (name === 'sessions') return { get: (id) => sessions.get(id) }
      if (name === 'agents') return { get: () => ({ followup: (message) => delivered.push(message) }) }
      if (name === 'workingDirectory') return { ensure: async () => cwd }
      return null
    },
    tools: {
      guard() { return () => {} },
      register(tool) { tools.set(tool.name, tool); return () => {} },
    },
    connection: { fetch: { register(route) { routes.set(route.path, route); return () => {} } } },
  }
  apply({ inject: (_names, callback) => callback(scoped) })
  const execute = (name, args) => tools.get(name).execute(args, { name, arguments: args, agent: { session: sessions.get(ids[0]) }, signal: signal.signal })

  const started = await execute('flowgate_start', { brief: '把追问从技术词改成人话' })
  assert.match(started.message, /项目背景：这个仓库是「shift-planner」/)
  // 原来的两句仍在：改口径不是把旧的纪律抹掉。
  assert.match(started.message, /一次只解决一个分歧/)
  assert.match(started.message, /答完接着问下一个/)

  const ask = tools.get('flowgate_ask').description
  assert.match(ask, /问题的写法/)
  assert.match(ask, /反例/)
  assert.match(ask, /正例/)
  assert.match(ask, /追问要问到共识/)
  assert.match(ask, /用 topic 标记追问对应的事项，交件时保存覆盖记录/)

  const response = await routes.get('/api/flowgate/action').fetch(new Request('http://host/api/flowgate/action', {
    method: 'POST',
    body: JSON.stringify({ sessionId: ids[1], action: 'start', payload: { preset: 'fast', brief: '再开一条' } }),
  }))
  assert.equal(response.status, 200, await response.clone().text())
  const wake = delivered.map((message) => message.content.map((block) => block.text).join('\n')).join('\n')
  assert.match(wake, /项目背景：这个仓库是「shift-planner」/)
  assert.match(wake, /追问时用这个项目的说法/)
  assert.match(wake, /一次只问一个关键决策/)
})

test('没有 package.json 与 README 时启动文案不留空的项目行', async (t) => {
  const cwd = makeRepo(t, {})
  const session = { header: { id: 'grill-empty', cwd } }
  const tools = new Map()
  const signal = new AbortController()
  t.after(() => signal.abort())
  const scoped = {
    effect(fn) { return fn() },
    on() { return () => {} },
    get(name) {
      if (name === 'sessions') return { get: () => session }
      if (name === 'agents') return { get: () => ({ followup() {} }) }
      if (name === 'workingDirectory') return { ensure: async () => cwd }
      return null
    },
    tools: {
      guard() { return () => {} },
      register(tool) { tools.set(tool.name, tool); return () => {} },
    },
    connection: { fetch: { register() { return () => {} } } },
  }
  apply({ inject: (_names, callback) => callback(scoped) })
  const started = await tools.get('flowgate_start').execute({ brief: '空仓库' }, { name: 'flowgate_start', arguments: {}, agent: { session }, signal: signal.signal })
  assert.doesNotMatch(started.message, /项目背景/)
  assert.doesNotMatch(started.message, /undefined|null/)
})
