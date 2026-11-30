import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, currentService } from '../lib/index.js'
import { routes } from '../lib/routes.js'
import { readEvents } from '../lib/store.js'

// ---------------------------------------------------------------------------
// 门禁等待上限：走真实路由，不绕过动作分派直接调 service。
// ---------------------------------------------------------------------------
// 这套用例的存在理由是一次真实缺陷（N02）：`setGateWaitMinutes` 的动作分支
// 调用了裸函数 `setWorkspaceGateWaitMinutes(...)`，而 lib/routes.js 既没导入也没定义它。
// 运行时抛 ReferenceError，被 /action 的 catch 包成 409「冲突」，界面上显示成
// 「你填的值不对」，真实原因是「少接一根线」。
//
// 原来的 G40 用例全都在直接调 service 方法，所以这条路径永远走不到。这里补的
// 是「路由 → 动作分支 → service → 磁盘」整条链，并且断言 service 方法真的被调用了。

let passed = 0
const failures = []

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log('  ok   ' + name)
  } catch (error) {
    failures.push({ name, error })
    console.log('  FAIL ' + name + '\n       ' + (error?.message ?? error))
  }
}

const CONFIG = '.dsh-flowgate/config.json'
const readConfig = (cwd) => JSON.parse(readFileSync(join(cwd, CONFIG), 'utf8'))

function makeHost(cwd, sessionId) {
  const registered = new Map()
  const delivered = []
  const scoped = {
    effect(fn) {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    on() {
      return () => {}
    },
    get(name) {
      if (name === 'sessions') return { get: (id) => ({ header: { id, cwd } }) }
      if (name === 'agents') return { get: (id) => ({ followup: (message) => delivered.push({ id, message }) }) }
      return undefined
    },
    tools: { register() { return () => {} }, guard() { return () => {} } },
    connection: {
      fetch: {
        register(spec) {
          registered.set(spec.path, spec)
          return () => {}
        },
      },
    },
  }
  apply({
    inject: (_names, callback) => callback(scoped),
    effect: (fn) => fn(),
    on: () => () => {},
    get: () => undefined,
  })
  const request = async (path, body, method = 'POST') => {
    const pathname = path.split('?')[0]
    const spec = registered.get(pathname)
    assert.ok(spec, '路由未注册：' + pathname)
    const init = body === undefined ? { method } : { method, body: JSON.stringify(body) }
    const response = await spec.fetch(new Request('http://host' + path, init))
    return { status: response.status, body: await response.json() }
  }
  return { request, delivered, service: currentService(), sessionId }
}

const cwd = mkdtempSync(join(tmpdir(), 'flowgate-wait-'))
const host = makeHost(cwd, 'sess_wait')
const action = (payload) => host.request('/api/flowgate/action', { sessionId: 'sess_wait', ...payload })

try {
  const started = await action({ action: 'start', payload: { title: '等待上限接线' } })
  assert.equal(started.status, 200, JSON.stringify(started.body))

  // 计数包在 service 上：路由必须真的走到实例方法，而不是又出现一个「看起来像函数」的裸名字。
  const service = host.service
  const original = service.setWorkspaceGateWaitMinutes.bind(service)
  let calls = 0
  service.setWorkspaceGateWaitMinutes = (target, value) => {
    calls += 1
    return original(target, value)
  }
  const flow = () => service.get('sess_wait')

  await check('W1 合法分钟数经路由保存到工作区配置，并落到事件流水', async () => {
    const saved = await action({ action: 'setGateWaitMinutes', payload: { minutes: 25 } })
    assert.equal(saved.status, 200, JSON.stringify(saved.body))
    assert.equal(calls, 1, '动作分支必须调用 service.setWorkspaceGateWaitMinutes')
    assert.equal(readConfig(cwd).gateWaitMinutes, 25)
    assert.equal(service.gateWaitMs(flow()), 25 * 60000, '下一次等待必须读到新值')
    const changed = readEvents(cwd).events.filter((entry) => entry.type === 'gate.wait.changed')
    assert.equal(changed.length, 1)
    assert.equal(changed[0].detail.minutes, 25)
  })

  await check('W2 非法值被拒：409 + 稳定 code，磁盘保持上一次的合法值', async () => {
    for (const bad of [0, -5, 61, 120, 'abc', null, true]) {
      const rejected = await action({ action: 'setGateWaitMinutes', payload: { minutes: bad } })
      assert.equal(rejected.status, 409, '配置 ' + String(bad) + ' 必须被拒')
      assert.equal(rejected.body.code, 'gate-wait-rejected', '配置 ' + String(bad) + ' 必须带稳定 code')
      assert.equal(readConfig(cwd).gateWaitMinutes, 25, '配置 ' + String(bad) + ' 不能写盘')
      assert.equal(service.gateWaitMs(flow()), 25 * 60000)
    }
    assert.equal(calls, 8, '每次请求都必须真的走到 service 方法，不能被分支提前挡掉')
  })

  await check('W3 上限被拒时事件记的是「没变的值」，不是用户填的那个数', async () => {
    const changed = readEvents(cwd).events.filter((entry) => entry.type === 'gate.wait.changed')
    assert.equal(changed.length, 8, '被拒的请求也要留痕，否则事后看不出用户试过')
    for (const entry of changed.slice(1)) {
      assert.equal(entry.detail.minutes, 25)
      assert.equal(entry.detail.rejected, true)
    }
  })

  await check('W4 状态视图里的上限跟着变，边界值仍是 1–60', async () => {
    const state = await host.request('/api/flowgate/state?sessionId=sess_wait', undefined, 'GET')
    assert.equal(state.status, 200, JSON.stringify(state.body))
    assert.equal(state.body.gateWait.minutes, 25)
    assert.equal(state.body.gateWait.min, 1)
    assert.equal(state.body.gateWait.max, 60)
  })

  // 代码缺陷必须回 500：409 会把「插件少接一根线」报成「你的参数和状态冲突」。
  // 这里用一个会抛 ReferenceError 的假 service 重现同一类故障。
  await check('W5 动作分支里的程序缺陷回 500 internal，不再伪装成 409 冲突', async () => {
    const registered = new Map()
    const fakeFlow = { id: 'flow_fake', cwd, sessionId: 'sess_fake', stage: 'S1', events: [] }
    const fakeService = {
      get: () => fakeFlow,
      gates: {},
      workspaceOf: () => null,
      setWorkspaceGateWaitMinutes() {
        throw new ReferenceError('setWorkspaceGateWaitMinutes is not defined')
      },
    }
    routes({}, (path, _methods, handler) => registered.set(path, handler), fakeService)
    const response = await registered.get('/api/flowgate/action')(
      new Request('http://host/api/flowgate/action', {
        method: 'POST',
        body: JSON.stringify({ sessionId: 'sess_fake', action: 'setGateWaitMinutes', payload: { minutes: 10 } }),
      }),
    )
    const body = await response.json()
    assert.equal(response.status, 500, JSON.stringify(body))
    assert.equal(body.code, 'internal')
    assert.match(body.error, /内部错误/)
  })
} finally {
  rmSync(cwd, { recursive: true, force: true })
}

console.log('')
if (failures.length) {
  console.log('失败 ' + failures.length + ' 项，通过 ' + passed + ' 项')
  process.exitCode = 1
} else {
  console.log('全部通过：' + passed + ' 项')
}
