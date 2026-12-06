/**
 * R23：宿主没注入 workingDirectory 时，「Agent 此刻在哪个目录」只能答不知道。
 *
 * 崩溃点不在逻辑里，在求值顺序里：lib/session.js 原来写的是
 *
 *   if (!agent || !scoped || !scoped.workingDirectory) return null
 *   try { ... } catch { return null }
 *
 * 真机的作用域对象是代理，读一个没注入的服务当场就抛
 * `cannot get property "workingDirectory" without inject`。这一抛发生在 if 的条件里，
 * 下面的 try/catch 根本轮不到——于是「探测失败返回 null」这条降级路径永远走不到，
 * flowgate_status 与 flowgate_start 在真实会话里直接崩，用户只看到一句工具报错。
 *
 * 离线测试一直全绿，是因为夹具是普通对象：读未声明属性得 undefined，短路成立。
 * 所以这套用例的第一件事，是把夹具换成「读未声明属性就抛」的严格作用域。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sessionOf, workingDirectoryOf } from '../lib/session.js'

/**
 * 宿主 inject 作用域的最小复刻。
 *
 * 与真机一致的两条：服务只能从 get(name) 取；读未注入的属性直接抛。
 * services 里放什么，get 就返回什么。
 */
function strictScope(services = {}) {
  const base = { get: (name) => services[name] }
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (typeof prop === 'symbol' || prop in target) return Reflect.get(target, prop, receiver)
      throw new Error('cannot get property "' + String(prop) + '" without inject')
    },
  })
}

const agentOf = (cwd) => ({ session: { header: { id: 'sess_r23', cwd } } })

test('严格作用域里没有 workingDirectory 时，探测返回 null 而不是抛', async () => {
  const scoped = strictScope()
  const actual = await workingDirectoryOf(scoped, agentOf('/tmp/x'), undefined)
  assert.equal(actual, null)
})

test('服务可用时返回它的 ensure 结果', async () => {
  const scoped = strictScope({ workingDirectory: { ensure: async () => '/work/real' } })
  assert.equal(await workingDirectoryOf(scoped, agentOf('/work'), undefined), '/work/real')
})

test('get 自己抛错时也返回 null：拿不到事实不能变成拒绝工作的理由', async () => {
  const scoped = {
    get() {
      throw new Error('inject scope disposed')
    },
  }
  assert.equal(await workingDirectoryOf(scoped, agentOf('/work'), undefined), null)
})

test('ensure 抛错、返回空串或返回非字符串时都返回 null', async () => {
  const cases = [
    { ensure: async () => { throw new Error('no such agent') } },
    { ensure: async () => '' },
    { ensure: async () => null },
    { ensure: async () => 42 },
    { ensure: 'not-a-function' },
  ]
  for (const workingDirectory of cases) {
    const scoped = strictScope({ workingDirectory })
    assert.equal(await workingDirectoryOf(scoped, agentOf('/work'), undefined), null)
  }
})

test('服务挂在作用域对象上、get 取不到时，照样用属性那份', async () => {
  // 宿主把服务同时挂在作用域对象上，老夹具（test/host.test.mjs、test/integration.test.mjs）
  // 就是照这个形状搭的。只认 get 会让它们「探测不到目录」，把正常流程标成未核验。
  const scoped = { get: () => undefined, workingDirectory: { ensure: async () => '/work/attached' } }
  assert.equal(await workingDirectoryOf(scoped, agentOf('/work'), undefined), '/work/attached')
})

test('sessionOf 在 header.cwd 为空时，属性挂法的服务同样可用', async () => {
  // 这条链路就是老夹具走的那条：服务不在 get 上，只挂在作用域对象上。
  const scoped = { get: () => undefined, workingDirectory: { ensure: async () => '/work/attached' } }
  const session = await sessionOf(scoped, { agent: agentOf('') })
  assert.equal(session.cwd, '/work/attached')
})

test('作用域没有 get 方法时返回 null：老夹具与不支持的宿主都不该崩', async () => {
  assert.equal(await workingDirectoryOf({}, agentOf('/work'), undefined), null)
  assert.equal(await workingDirectoryOf(null, agentOf('/work'), undefined), null)
})

test('sessionOf 在 header.cwd 有值时根本不问宿主', async () => {
  // 作用域里刻意不放 workingDirectory：真读了就会抛，走通即证明短路成立。
  const scoped = strictScope()
  const session = await sessionOf(scoped, { agent: agentOf('/work/bound') })
  assert.equal(session.cwd, '/work/bound')
  assert.equal(session.sessionId, 'sess_r23')
})

test('sessionOf 在 header.cwd 缺失时抛自己的文案，而不是宿主的 inject 报错', async () => {
  const scoped = strictScope()
  await assert.rejects(
    () => sessionOf(scoped, { agent: agentOf('') }),
    (error) => {
      assert.match(error.message, /无法确定当前会话的工作目录/)
      assert.doesNotMatch(error.message, /without inject/)
      return true
    },
  )
})

test('sessionOf 在 header.cwd 缺失、服务可用时用 ensure 的值', async () => {
  const scoped = strictScope({ workingDirectory: { ensure: async () => '/work/ensured' } })
  const session = await sessionOf(scoped, { agent: agentOf('') })
  assert.equal(session.cwd, '/work/ensured')
})

// ---------------------------------------------------------------------------
// 端到端：真机上崩的是这两个工具，所以最后两条真跑链路。
// ---------------------------------------------------------------------------

const HOME = mkdtempSync(join(tmpdir(), 'flowgate-r23-home-'))
process.env.DSH_FLOWGATE_HOME = HOME

test('flowgate_status 在严格作用域下不再崩，并如实报未核验', async (t) => {
  const { apply } = await import('../lib/index.js')
  const cwd = mkdtempSync(join(tmpdir(), 'flowgate-r23-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))

  const tools = new Map()
  const routes = []
  const session = { header: { id: 'sess_status', cwd } }
  const services = {
    sessions: { get: () => session },
    agents: { get: () => ({ followup() {} }) },
  }
  const scoped = strictScope(services)
  scoped.effect = (fn) => fn() ?? (() => {})
  scoped.on = () => () => {}
  scoped.tools = { guard: () => () => {}, register: (definition) => { tools.set(definition.name, definition); return () => {} } }
  scoped.connection = { fetch: { register: (spec) => { routes.push(spec); return () => {} } } }
  apply({ inject: (_names, callback) => callback(scoped) })

  const status = tools.get('flowgate_status')
  assert.ok(status, 'flowgate_status 未注册')
  const view = await status.execute({}, { name: 'flowgate_status', arguments: {}, agent: { session }, signal: new AbortController().signal })
  assert.equal(view.active, false)
  assert.equal(view.stageLabel, '未启动')
  // 没启动流程时没有可核验的对象；关键是不崩，且答案是一句可读的状态。
  assert.equal(typeof view.summary, 'string')
})

test('flowgate_start 在严格作用域下不再崩，根未核验如实落进流程', async (t) => {
  t.after(() => rmSync(HOME, { recursive: true, force: true }))
  const { apply } = await import('../lib/index.js')
  const cwd = mkdtempSync(join(tmpdir(), 'flowgate-r23-start-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))

  const tools = new Map()
  const routes = []
  const session = { header: { id: 'sess_start', cwd } }
  const services = {
    sessions: { get: () => session },
    agents: { get: () => ({ followup() {} }) },
  }
  const scoped = strictScope(services)
  scoped.effect = (fn) => fn() ?? (() => {})
  scoped.on = () => () => {}
  scoped.tools = { guard: () => () => {}, register: (definition) => { tools.set(definition.name, definition); return () => {} } }
  scoped.connection = { fetch: { register: (spec) => { routes.push(spec); return () => {} } } }
  apply({ inject: (_names, callback) => callback(scoped) })

  const start = tools.get('flowgate_start')
  assert.ok(start, 'flowgate_start 未注册')
  const out = await start.execute(
    { title: 'R23 回归', brief: '严格作用域下启动不该崩。' },
    { name: 'flowgate_start', arguments: {}, agent: { session }, signal: new AbortController().signal },
  )
  assert.equal(out.stage, 'S1')
  assert.equal(out.cwd, cwd)
  // 探测不到实际目录 → rootUnverified，且文案把这件事说出来（G64）。
  // start 的回执里没有 flow 本体，所以这一位用 status 复核：它是用户能自查的唯一出口。
  assert.match(out.message, /没能确认你此刻的工作目录/)
  const view = await tools.get('flowgate_status').execute(
    {},
    { name: 'flowgate_status', arguments: {}, agent: { session }, signal: new AbortController().signal },
  )
  assert.equal(view.active, true)
  assert.match(view.summary, /启动时没能确认你的实际工作目录/)
  // 而且不能把「未核验」写成「不一致」：拿不到事实不等于两个目录不同。
  assert.doesNotMatch(view.summary, /不是同一个位置/)
})

console.log('全部通过：10 项')
