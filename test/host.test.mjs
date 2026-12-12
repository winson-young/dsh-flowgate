import assert from 'node:assert/strict'
import fs, { mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { captureSync } from '../scripts/capture-child.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, scopeDenial, shellDenial, currentService, parseChanges } from '../lib/index.js'
import { prepareRequirement, SYSTEM_PROMPT, TIMEOUT_MS } from '../lib/requirements.js'
import { appendEvent, cwdKeyOf, readEvents, storeRoot } from '../lib/store.js'
import { FLOW_SNAPSHOT_VERSION, readSnapshots } from '../lib/snapshot.js'
import { currentSnapshot } from '../lib/flow.js'
import { commitFlowChange } from '../lib/write.js'
import { DatabaseSync } from 'node:sqlite'
import { checkToolOutput, checkValue } from '../scripts/verify-tool-schema.mjs'

// 库是整机一个：位置只由 storeRoot() 决定，不再跟着工作目录走。
const databasePath = () => join(storeRoot(), 'flowgate.sqlite')
const storedSnapshot = (cwd, id) => readSnapshots(cwd).find((flow) => flow.id === id)

// 流程库搬出项目目录之后，跑过流程的目录不再「顺带」被建出来——
// 登记要求目录真实存在，所以夹具自己补一步（登记文件的那条用例传的是文件，靠 catch 放过）。
async function registerHubWorkspace(host, path) {
  try { mkdirSync(path, { recursive: true }) } catch { /* 路径已是文件：交给被测逻辑报 400 */ }
  const members = await host.request('/api/flowgate/hub/members', {})
  assert.equal(members.status, 200)
  return host.request('/api/flowgate/hub/add', { path, revision: members.body.revision })
}

function withTestDatabase(run) {
  const db = new DatabaseSync(databasePath())
  try {
    return run(db)
  } finally {
    db.close()
  }
}

function replaceStoredBody(cwd, id, body) {
  const { storageRevision, ...record } = body
  withTestDatabase((db) => {
    assert.equal(db.prepare('UPDATE flows SET body = ? WHERE id = ?').run(JSON.stringify(record), id).changes, 1)
  })
}

/**
 * 与真实宿主同形的输出校验：先按线上形态做一次 JSON 往返（undefined 字段本就不会上线），
 * 再按 output.schema 校验；不合法时抛的文案与宿主一致，用例能照着 grep。
 */
function assertToolOutput(name, definition, value) {
  const wire = value === undefined ? value : JSON.parse(JSON.stringify(value))
  const violations = checkToolOutput(definition, wire)
  if (violations.length) throw new Error('tool "' + name + '" returned invalid output: ' + violations[0])
  return value
}

// ---------------------------------------------------------------------------
// 宿主端 mock：只实现插件实际用到的 ctx 成员。
// ---------------------------------------------------------------------------

// flowgate_doc 现在必须交代追问结果（decisions / assumptions / open_questions）。
// 本文件多数用例关心的是门禁与 scope 语义，不是追问内容，所以夹具补一份默认清单；
// 追问校验本身的用例也走 runTool，在调用处覆盖对应清单来打三条阻塞。
const DEFAULT_GRILL = {
  decisions: [{ question: '这次要改到什么程度？', answer: '把追问纪律写进工具文案与提交校验' }],
  assumptions: [],
  open_questions: [],
}
const withGrill = (name, args) => (name === 'flowgate_doc' ? { ...DEFAULT_GRILL, ...args } : args)

function makeHost(cwd, sessionId, options = {}) {
  const tools = new Map()
  const routes = []
  const handlers = new Map()
  // 界面启动后插件会通过宿主 agents 服务给会话补一条消息；这里记下来给用例断言。
  const delivered = []
  // sess-late-agent 用它模拟「第一次拿不到、之后拿得到」：验证重复点开始会重试唤醒。
  const agentLookups = new Map()
  // options.shell 用来模拟慢采集：S2 采集变更摘要最长有 10 秒窗口，
  // 期间用户点门禁会把阶段推进掉，用例要能停在这个窗口里断言。
  const shell = options.shell ?? {
    resolve(request) {
      return { ...request, resolved: true }
    },
    async run(spec) {
      return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        timeoutMs: spec.timeoutMs ?? 0,
        stdout: {
          text: ' M src/auth/session.ts\n?? src/auth/new-helper.ts\n---numstat---\n1\t2\tsrc/auth/session.ts\n',
          truncated: false,
        },
        stderr: { text: '', truncated: false },
      }
    },
  }
  const scoped = {
    effect(fn) {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    on(event, handler) {
      handlers.set(event, handler)
      return () => {}
    },
    get(name) {
      if (Object.prototype.hasOwnProperty.call(options.services ?? {}, name)) return options.services[name]
      // noShell 用来模拟 dsh-ops 这类退掉官方 shell 行的 profile。
      if (name === 'shell') return options.noShell ? undefined : shell
      // 界面一键启动靠它把 sessionId 换成工作目录；sess-no-cwd 用来验失败分支。
      if (name === 'sessions') {
        return { get: (id) => (id === 'sess-no-cwd' ? undefined : { header: { id, cwd } }) }
      }
      // sess-no-agent 模拟宿主没返回 live agent：唤醒失败时要降级成界面提示。
      if (name === 'agents') {
        const live = (id) => ({ followup: (message) => { delivered.push({ sessionId: id, message }) } })
        return {
          get: (id) => {
            if (id === 'sess-no-agent') return undefined
            if (id === 'sess-late-agent') {
              const seen = agentLookups.get(id) ?? 0
              agentLookups.set(id, seen + 1)
              return seen === 0 ? undefined : live(id)
            }
            return live(id)
          },
        }
      }
      return undefined
    },
    tools: {
      register(definition) {
        // 真实宿主会在工具返回后按 output.schema 校验；mock 以前只存定义、从不校验，
        // 于是 0.2.2 的 last: null 一路漏过整份用例。这里补上同一道闸：假宿主也拒收坏值。
        const execute = definition.execute
        // AC-5：包装后的 execute 打上标记，用例才能逐一检查全部注册工具，
        // 而不是只抽查到 status 一个。
        const guarded = async (args, exec) => assertToolOutput(definition.name, definition, await execute.call(definition, args, exec))
        guarded.schemaGuarded = true
        tools.set(definition.name, { ...definition, execute: guarded })
        return () => {}
      },
    },
    connection: {
      fetch: {
        register(spec) {
          routes.push(spec)
          return () => {}
        },
      },
    },
    // 真实宿主的 workingDirectory.ensure 返回该 Agent 此刻真正的工作目录（缺失时会真的建目录），
    // 与会话头里的 cwd 是两个独立来源：Agent 换过目录之后头里的值不会跟着变（G54）。
    // 夹具默认让两者一致；要模拟漂移的用例传 options.workingDirectory。
    workingDirectory: options.workingDirectory ?? {
      ensure: async (agent) => agent?.session?.header?.cwd ?? cwd,
    },
  }
  // 便捷入口：一个宿主实例自带 session 上下文，多流程用例不必各自拼 exec 与 Request。
  // opts.signal 用来模拟工具调用被中断：真实宿主在执行超时时会中止这个 signal。
  const tool = (name, args, opts = {}) => {
    const definition = tools.get(name)
    assert.ok(definition, '工具未注册：' + name)
    const prepared = withGrill(name, args)
    const exec = {
      name,
      arguments: prepared,
      agent: { session: { header: { id: sessionId, cwd } } },
      signal: opts.signal,
    }
    const value = Promise.resolve(definition.execute(prepared, exec))
      .then((result) => chainWait(tools, name, result, exec))
    // 本文件的用例全部验证「每一步都停下来等确认」的手动门禁语义。
    // 门禁模式默认随档位（fast 档是自动通过），夹具里显式切成每步确认；
    // 自动通过的行为在 test/gatemode.test.mjs 里单独覆盖。
    if (name !== 'flowgate_start') return value
    return value.then(async (result) => {
      const switched = await request('/api/flowgate/action', {
        sessionId, action: 'setGateMode', payload: { mode: 'manual' },
      })
      assert.equal(switched.status, 200, JSON.stringify(switched.body))
      return result
    })
  }
  const request = async (path, body) => {
    const pathname = path.split('?')[0]
    // 取最新注册的那份：多 host 用例会重复 apply，只有最新的 service 是当前生效的。
    const spec = routes.findLast((r) => r.path === pathname)
    assert.ok(spec, '路由未注册：' + pathname)
    const init = body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }
    const response = await spec.fetch(new Request('http://host' + path, init))
    return { status: response.status, body: await response.json() }
  }

  const guard = (name, args) => {
    const handler = handlers.get('tools/pre-execute')
    assert.ok(handler, 'scope 守卫未注册')
    return handler(
      { name, arguments: args, agent: { session: { header: { id: sessionId, cwd } } }, signal: undefined },
      async () => ({ kind: 'allow' }),
    )
  }

  const shellResult = (command, value) => {
    const handler = handlers.get('tools/result')
    assert.ok(handler, '执行结果监听未注册')
    handler({ name: 'ops_bash', arguments: { command }, agent: { session: { header: { id: sessionId, cwd } } } },
      { isError: false, value, content: [] })
  }

  // 插件只认最后一次 apply 的 service：用例里临时建 host 验完必须切回来，
  // 否则后面的流程会落到别人的工作目录里。
  const activate = () => apply({ inject: (_names, cb) => cb(scoped) })
  activate()
  return { tools, routes, handlers, shell, tool, request, guard, shellResult, delivered, activate }
}

const cwd = mkdtempSync(join(tmpdir(), 'flowgate-'))
// 目录闸跨目录生效之后，用例块之间不能再共享同一个祖先目录：
// 上一块留下的活流程会挡住下一块在它的子目录里启动。每个块拿一个自己的临时目录，
// 退出时统一清掉（与上面数据目录的处理一致）。
const extraDirs = []
const workspace = (label) => {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-' + label + '-'))
  extraDirs.push(dir)
  return dir
}
process.on('exit', () => { for (const dir of extraDirs) rmSync(dir, { recursive: true, force: true }) })
const sessionId = 'sess_test'
const host = makeHost(cwd, sessionId)

const execOf = (name, args) => ({
  name,
  arguments: args,
  agent: { session: { header: { id: sessionId, cwd } } },
  signal: undefined,
})

const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

// 评审发现现在要带证据：evidence 必须是目标文件里真实出现的标识符，
// defect 还要给能对上的 line 与复现。下面这些用例关心的是门禁语义，
// 不是证据校验本身，所以统一准备一份真实文件并生成合法发现。
const REVIEW_SOURCE = 'export const session = (now, expiresAt) => (now > expiresAt ? 401 : 200)\n'
function seedReviewSource(root) {
  mkdirSync(join(root, 'src', 'auth'), { recursive: true })
  writeFileSync(join(root, 'src', 'auth', 'session.ts'), REVIEW_SOURCE)
}
function reviewFinding(overrides = {}) {
  return {
    file: 'src/auth/session.ts',
    line: 1,
    severity: 'MAJOR',
    ac: 'AC-1',
    summary: '时区错误',
    kind: 'defect',
    evidence: 'expiresAt',
    repro: { when: 'now 与 expiresAt 处于不同时区', expected: '返回 401', actual: '返回 200' },
    counter: { attempt: '我尝试证明 now 与 expiresAt 同源、不会跨时区', survived: true },
    ...overrides,
  }
}

// G35 第四层：交件工具现在立即返回 submitted，等签收由 flowgate_wait 承担。
// 本文件的用例几乎都在验「交件后等门禁」的整段行为，所以夹具替用例补上这一步；
// 拆分本身（交件不等、wait 才中断）由「交件与等签收拆开」那组用例单独覆盖。
const SUBMIT_TOOLS = new Set(['flowgate_doc', 'flowgate_gate', 'flowgate_review', 'flowgate_test'])
function chainWait(tools, name, result, exec) {
  if (!SUBMIT_TOOLS.has(name) || result?.decision !== 'submitted') return result
  const waitDef = tools.get('flowgate_wait')
  assert.ok(waitDef, '工具未注册：flowgate_wait')
  const waitArgs = result.gateId ? { gateId: result.gateId } : {}
  // 夹具交回的是「签收」的结果，而不是交件回执：用例关心的一直是「等到了什么决定」。
  // 交件那一步的返回（decision=submitted、submitted 回执）由下面那组拆分用例单独断言。
  return Promise.resolve(waitDef.execute(waitArgs, { ...exec, name: 'flowgate_wait', arguments: waitArgs }))
}

async function runTool(name, args = {}) {
  const definition = host.tools.get(name)
  assert.ok(definition, '工具未注册：' + name)
  const prepared = withGrill(name, args)
  const value = await chainWait(host.tools, name, await definition.execute(prepared, execOf(name, prepared)), execOf(name, prepared))
  // 本文件的用例全部验证「每一步都停下来等用户确认」的手动门禁语义。
  // 门禁模式默认随档位（fast 档是自动通过），夹具里显式切成每步确认；
  // 自动通过的行为在 test/gatemode.test.mjs 里单独覆盖。
  if (name === 'flowgate_start') {
    const switched = await postAction('setGateMode', { mode: 'manual' })
    assert.equal(switched.status, 200, JSON.stringify(switched.body))
  }
  return value
}

function routeOf(path) {
  const spec = host.routes.findLast((r) => r.path === path)
  assert.ok(spec, '路由未注册：' + path)
  return spec
}

async function getState() {
  const spec = routeOf('/api/flowgate/state')
  const response = await spec.fetch(new Request('http://host/api/flowgate/state?sessionId=' + sessionId))
  return { status: response.status, body: await response.json() }
}

async function postAction(action, payload, requestId) {
  const spec = routeOf('/api/flowgate/action')
  const response = await spec.fetch(
    new Request('http://host/api/flowgate/action', {
      method: 'POST',
      body: JSON.stringify({ sessionId, action, payload, requestId }),
    }),
  )
  return { status: response.status, body: await response.json() }
}

function strictPresetAction(view, mode) {
  const action = view.actions?.preset?.strict
  assert.ok(action, '视图必须给出严格档位动作')
  assert.equal(action.allowed, true, action.reason)
  assert.equal(action.mode, mode)
  assert.ok(action.payload.expected, '档位动作必须绑定当前视图')
  assert.equal(action.action, 'preset')
  assert.equal(action.payload.preset, 'strict')
  assert.ok(Array.isArray(action.effects) && action.effects.length > 0)
  return action
}

async function guard(name, args) {
  const handler = host.handlers.get('tools/pre-execute')
  assert.ok(handler, 'scope 守卫未注册')
  return handler(execOf(name, args), async () => ({ kind: 'allow' }))
}

function testClosurePayload(view, acceptUncovered, reason) {
  return {
    testId: view.closureDecision.testId,
    // 缺口凭据由视图签发，夹具和界面点按钮走同一条路。
    ...(view.gapTicket ? { gateId: view.gate.request.id, gapTicket: view.gapTicket } : {}),
    ...(acceptUncovered ? { uncoveredReasons: Object.fromEntries(
      view.evidenceState.filter(({ status }) => status === 'missing').map(({ id }) => [id, reason]),
    ) } : {}),
  }
}

// 门禁工具会挂起等按钮：先让 execute 跑到 wait()，再模拟用户点击。
async function gateRound(name, args, payload) {
  const pending = runTool(name, args)
  await tick()
  const closure = payload.acceptUncovered || payload.acceptExcluded ? testClosurePayload((await getState()).body, payload.acceptUncovered, '此夹具只验证授权回收，没有可采集的执行回执') : {}
  const result = await postAction('gate', { ...closure, ...payload })
  assert.equal(result.status, 200, JSON.stringify(result.body))
  return pending
}

const passed = []
function check(label, fn) {
  try {
    fn()
    passed.push(label)
    console.log('  ok   ' + label)
  } catch (error) {
    console.log('  FAIL ' + label + ' -> ' + error.message)
    throw error
  }
}

// ---------------------------------------------------------------------------

console.log('flowgate host 单测')


// 用例体里需要 await 时必须走这个入口：交给同步 check 的话，它在断言跑完之前就记了通过，
// 失败也带不上用例名。
async function checkAsync(label, fn) {
  try {
    await fn()
    passed.push(label)
    console.log('  ok   ' + label)
  } catch (error) {
    console.log('  FAIL ' + label + ' -> ' + error.message)
    throw error
  }
}
const status0 = await runTool('flowgate_status', {})
check('FG-05 无流程时提供明确终态空值', () => {
  assert.equal(status0.active, false)
  assert.deepEqual(status0.terminal, { kind: 'none', label: '未启动' })
})
// G38：没有流程时也要能确认「验的是哪一版」，否则 Agent 连自己跑的是不是刚发布的那一版都不知道。
check('G38 无流程时 status 也带齐七个版本字段', () => {
  // AC-8：版本号必须来自 package.json——写成常量会把「没读盘」也断言成通过，而且每升一次版本就得跟着改一次，忘了改就让整个 host 套件一直红（它曾写死 0.1.5，升到 0.1.6 之后这条断言再没通过过）。所以这里只跟 package.json 比，再校验形状，不钉具体版本号。
  assert.equal(status0.version, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
  assert.match(status0.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
  assert.match(status0.moduleRevision, /^[a-f0-9]{64}$/)
  assert.equal(status0.diskModuleRevision, status0.moduleRevision)
  assert.equal(status0.runtimeStatus, 'verified')
  assert.equal(status0.clientRevision, '')
  assert.equal(status0.clientStatus, 'absent')
  assert.deepEqual(status0.staleModules, [])
  // AC-6：没有流程时 summary 也必须首行念版本——接手任务的那一刻往往还没启动流程。
  assert.equal(status0.summary.split('\n')[0].startsWith('运行版本：'), true)
  assert.match(status0.summary.split('\n')[0], /host [a-f0-9]{8}（与磁盘一致）/)
  assert.match(status0.summary, /当前会话还没有流程/)
  assert.deepEqual(status0.summary.split('\n').slice(0, 5).map((line) => line.split('：', 1)[0]),
    ['运行版本', '阶段', '在等', '下一步', '待决'])
  assert.doesNotMatch(status0.summary, /^健康：/mu)
})
// N01 AC-1：没有流程时 last 也必须是对象（空记录 {}），不能是 null。
check('N01 无流程时 rollbacks.last 是空对象', () => {
  assert.equal(typeof status0.rollbacks.last, 'object')
  assert.deepEqual(status0.rollbacks.last, {})
})
// FG-E07：没有流程时也必须给空账——blocks 在 schema 的 required 里，缺这一块整条 status 会被宿主判成非法输出，
// 真实宿主上「还没启动流程」就变成一句报错（0.3.92 发出去后实机第一次调用就这样失败过）。
check('FG-E07 无流程时 status 带齐空账并通过 output.schema 校验', () => {
  assert.deepEqual(status0.pendingCommands, [])
  assert.equal(Object.hasOwn(status0, 'brief'), false)
  assert.deepEqual(status0.health, { loadProblems: [], auditFailures: {}, wardFailures: {}, staleDrafts: {} })
  assert.deepEqual(status0.blocks, { total: 0, byStage: {}, byKind: {}, byDecision: {}, last: {}, log: [] })
  assertToolOutput('flowgate_status', host.tools.get('flowgate_status'), status0)
})
// N01：mock 宿主现在按 output.schema 校验返回值，坏值必须与真实宿主一样被拒。
check('N01 mock 宿主拒收 last 为 null 的 status 返回值', () => {
  const definition = host.tools.get('flowgate_status')
  const bad = { ...status0, rollbacks: { ...status0.rollbacks, last: null } }
  assert.throws(
    () => assertToolOutput('flowgate_status', definition, bad),
    /tool "flowgate_status" returned invalid output: "value\.rollbacks\.last" must be an object/,
  )
})
// AC-5：所有注册工具都要套 output.schema 校验——只抽查 status 时，
// review_run / test_run 这类长尾工具漏装校验也发现不了（0.2.2 就是这么漏的）。
check('AC-5 全部注册工具都套了 output.schema 校验', () => {
  const names = [...host.tools.keys()].sort()
  assert.deepEqual(names, [
    'flowgate_allow_tool', 'flowgate_ask', 'flowgate_cancel', 'flowgate_cleanup', 'flowgate_commands', 'flowgate_doc', 'flowgate_evidence', 'flowgate_files', 'flowgate_gate',
    'flowgate_pause', 'flowgate_resume', 'flowgate_review', 'flowgate_review_run', 'flowgate_start',
    'flowgate_status', 'flowgate_supplement', 'flowgate_test', 'flowgate_test_run', 'flowgate_wait',
  ])
  for (const name of names) {
    const definition = host.tools.get(name)
    assert.ok(definition.output?.schema, name + ' 没声明 output.schema')
    assert.equal(definition.execute.schemaGuarded, true, name + ' 没套 output.schema 校验')
    assert.throws(
      () => assertToolOutput(name, definition, 'not-an-object'),
      new RegExp('tool "' + name + '" returned invalid output'),
      name + ' 的坏返回值没被拒收',
    )
  }
})

// AC-1：schema 与返回值必须同时增字段——additionalProperties 为 false，漏写 required 时宿主侧会拒收。
check('G38 status 的 output.schema 把七个版本字段都列为 required', () => {
  const schema = host.tools.get('flowgate_status').output.schema
  const added = ['version', 'moduleRevision', 'diskModuleRevision', 'runtimeStatus', 'clientRevision', 'clientStatus', 'staleModules']
  assert.equal(schema.additionalProperties, false)
  for (const key of added) {
    assert.ok(schema.required.includes(key), 'required 缺 ' + key)
    assert.ok(schema.properties[key], 'properties 缺 ' + key)
  }
  assert.ok(schema.properties.testPlan, '缺少 S4 测试计划契约')
  assert.equal(schema.required.includes('testPlan'), false)
  const pauseFields = ['pausedAt', 'resumeHint', 'resumeAction', 'pauseReason']
  for (const key of pauseFields) {
    assert.equal(schema.properties[key]?.type, 'string', '暂停状态字段类型不符：' + key)
    assert.equal(schema.required.includes(key), false, '暂停状态字段应为可选：' + key)
  }
  // 写盘告警：不声明就永远读不到，而它恰恰是「当前进度只存在内存里」的唯一信号。
  const warnFields = ['persistError', 'persistProblem']
  for (const key of warnFields) {
    assert.equal(schema.properties[key]?.type, 'object', '写盘告警字段类型不符：' + key)
    assert.equal(schema.required.includes(key), false, '写盘告警应当只在真出过问题时出现：' + key)
  }
  // viaParent 只在子代理会话里出现：主会话读状态时它必须缺席，否则「我是不是子代理」就靠猜。
  // autoBlocked 只在这一关真被拦过时出现：它是可选字段，不进 required。
  const optional = new Set(['brief', 'candidates', 'pendingFiles', 'testPlan', 'pointAudit', 'autoBlocked', 'reviewAdvisories', 'reviewOverrides', 'returnedReviewAdvisories', ...pauseFields, ...warnFields, 'viaParent'])
  assert.deepEqual(Object.keys(schema.properties).filter((key) => !optional.has(key)).sort(), Object.keys(status0).sort())
  // 键集合全等挡不住「properties 里误加内部字段」——那种情况下两边同样相等。
  // 这里独立证明内部字段既不进契约也不进返回值，pickRuntime 的剔除名单才真的有效。
  const internal = ['expectedClientRevision', 'clientReason', 'clientExpired', 'clientRejectedReason', 'clientReportedWithoutRevision', 'hostRevision', 'diskHostRevision', 'stale', 'hostStatus', 'pageId', 'viewport', 'layoutEvidence']
  for (const key of internal) {
    assert.equal(Object.prototype.hasOwnProperty.call(schema.properties, key), false, 'properties 不该含内部字段 ' + key)
    assert.equal(Object.prototype.hasOwnProperty.call(status0, key), false, 'status 返回值不该含内部字段 ' + key)
  }
})

const started = await runTool('flowgate_start', { title: '会话过期检测', preset: 'fast' })
check('start 进入 S1', () => assert.equal(started.stage, 'S1'))
// N01 AC-2：新流程零回退时同样必须是空对象，不能因为换了一条分支就退回 null。
const freshStatus = await runTool('flowgate_status')
check('N01 新流程零回退时 rollbacks.last 是空对象', () => {
  assert.equal(freshStatus.active, true)
  assert.equal(freshStatus.rollbacks.total, 0)
  assert.deepEqual(freshStatus.rollbacks.last, {})
})
// AC-3：S1 只是起点，文案必须说清文档获批后继续 S2，否则模型会把 S1 当终点。
check('start 返回说明 S1 之后继续推进', () => {
  assert.match(started.message, /S1 只是这条流程的起点/)
  assert.match(started.message, /直接继续 S2 开发/)
  assert.match(started.message, /不要在阶段交界处停下来/)
})

// AC-1：未通过 S1 门禁前，写操作被拒。
const denyS1 = await guard('write', { file_path: join(cwd, 'src/auth/session.ts'), content: 'x' })
check('AC-1 S1 阶段 write 被拒', () => {
  assert.equal(denyS1.kind, 'deny')
  assert.match(denyS1.reason, /不能修改业务代码/)
})
const allowRead = await guard('read', { file_path: join(cwd, 'src/auth/session.ts') })
check('读操作在 S1 放行', () => assert.equal(allowRead.kind, 'allow'))

// AC-5：追问卡片点选即回答，不需要键盘输入。
const askPending = runTool('flowgate_ask', {
  question: '过期判定以什么为准？',
  options: [
    { label: '最后活动时间 30 分钟', tradeoff: '简单，但长任务会被打断', is_recommended: true },
    { label: '绝对会话时长 8 小时', tradeoff: '不打断长任务，但过期更晚' },
  ],
})
await tick()
// 答案要带题号：宿主据此确认「这是当前这一问的回答」，而不是屏幕上恰好显示的那张卡。
const questionCard = (await getState()).body.grill.pending
const questionId = questionCard.id
check('AC-5 工作台通过选项字段投影推荐位', () => {
  assert.equal(questionCard.options[0].is_recommended, true)
  assert.equal(questionCard.options[0].label, '最后活动时间 30 分钟')
})
const answered = await postAction('answer', { questionId, selected: ['最后活动时间 30 分钟'] })
check('AC-5 点选推荐选项即完成回答', () => assert.equal(answered.status, 200))
const askResult = await askPending
check('AC-5 追问返回题号、问题与选项标签数组', () => {
  assert.deepEqual(askResult.answers, [{
    id: questionId, question: '过期判定以什么为准？', selected: ['最后活动时间 30 分钟'], custom: '', by: 'user',
  }])
  assert.equal(askResult.waitReason, '')
})

// 自定义输入是唯一键盘路径。
const askPending2 = runTool('flowgate_ask', {
  question: '401 响应体要不要带重新认证链接？',
  options: [
    { label: '带 reauthenticate_url', tradeoff: '前端可直接跳转', is_recommended: true },
    { label: '只返回 401', tradeoff: '最简单，前端自己拼' },
  ],
})
await tick()
const questionId2 = (await getState()).body.grill.pending.id
const badCustom = await postAction('answer', { questionId: questionId2, selected: [], customText: '   ' })
check('自定义内容为空时被拒', () => assert.equal(badCustom.status, 409))
const customAnswer = await postAction('answer', { questionId: questionId2, selected: [], customText: '带 reauthenticate_url 且附 expires_at' })
check('自定义文本可提交', () => assert.equal(customAnswer.status, 200))
const customResult = await askPending2
check('自定义回答返回空选项数组与文本', () => {
  assert.deepEqual(customResult.answers, [{
    id: questionId2, question: '401 响应体要不要带重新认证链接？',
    selected: [], custom: '带 reauthenticate_url 且附 expires_at', by: 'user',
  }])
  assert.equal(customResult.waitReason, '')
})

// G08：答案必须自带题号。缺题号、题号对不上、未知选项标签、选项与自定义并存，四种都拒——
// 否则旧卡片的答案会落到新问题上，或者记下一条「已答，但答案是空」。
{
  const askG08 = runTool('flowgate_ask', {
    question: '过期之后还允许续期吗？',
    options: [
      { label: '允许续期', tradeoff: '体验连贯，需要额外的续期接口' },
      { label: '不允许', tradeoff: '更安全，用户要重新登录' },
    ],
  })
  await tick()
  const before = (await getState()).body
  const currentQuestionId = before.grill.pending.id
  const answeredBefore = before.grill.answeredCount

  const missing = await postAction('answer', { selected: ['允许续期'] })
  check('G08 缺少 questionId 的答案被拒', () => {
    assert.equal(missing.status, 409)
    assert.match(missing.body.error, /questionId/)
  })

  const stale = await postAction('answer', { questionId: 'q_stale001', selected: ['允许续期'] })
  const afterStale = (await getState()).body
  check('G08 题号对不上时被拒：旧卡片的答案不会落到新问题上', () => {
    assert.equal(stale.status, 409)
    assert.match(stale.body.error, /已经换掉了/)
    assert.equal(afterStale.grill.pending.id, currentQuestionId, '被拒的答案不能动当前卡片')
    assert.equal(afterStale.grill.answeredCount, answeredBefore, '被拒的答案不能写进追问记录')
  })

  const unknownLabel = await postAction('answer', { questionId: currentQuestionId, selected: ['未知选项'] })
  check('G08 未知选项标签被拒，不会记成「已答但答案是空」', () => {
    assert.equal(unknownLabel.status, 409)
    assert.match(unknownLabel.body.error, /不存在的选项.*未知选项/)
  })

  const multiple = await postAction('answer', { questionId: currentQuestionId, selected: ['允许续期', '不允许'] })
  check('G08 单选题拒绝同时选多个标签', () => {
    assert.equal(multiple.status, 409)
    assert.match(multiple.body.error, /只能选择一个选项|只收一项/)
  })

  const both = await postAction('answer', { questionId: currentQuestionId, selected: ['允许续期'], customText: '再补一句' })
  check('G08 选了选项又填自定义内容被拒：记录里不能同时出现两种答案', () => {
    assert.equal(both.status, 409)
    assert.match(both.body.error, /不能再填自定义内容/)
  })

  const ok = await postAction('answer', { questionId: currentQuestionId, selected: ['不允许'] })
  check('G08 题号匹配时答案正常落盘，selected 取对应选项文案', () => {
    assert.equal(ok.status, 200, JSON.stringify(ok.body))
    assert.equal(ok.body.grill.answeredCount, answeredBefore + 1)
    assert.equal(ok.body.grill.pending, null)
    const recorded = currentService().get(sessionId).grill.answered.at(-1)
    assert.deepEqual(recorded.selected, ['不允许'])
    assert.equal(recorded.questionId, currentQuestionId)
  })
  const outcome = await askG08
  check('G08 等待器按题号唤醒：工具拿到的是这一问的答案', () => {
    assert.deepEqual(outcome.answers, [{
      id: currentQuestionId, question: '过期之后还允许续期吗？', selected: ['不允许'], custom: '', by: 'user',
    }])
    assert.equal(outcome.waitReason, '')
  })

  // allowCustom=false 时必须拒绝自定义输入：否则「不接受自定义」只是一句界面约定。
  const askNoCustom = runTool('flowgate_ask', {
    question: '要不要补一个迁移脚本？',
    options: [
      { label: '要', tradeoff: '数据保持一致' },
      { label: '不要', tradeoff: '少一步操作' },
    ],
    allowCustom: false,
  })
  await tick()
  const noCustomId = (await getState()).body.grill.pending.id
  const rejectedCustom = await postAction('answer', { questionId: noCustomId, selected: [], customText: '我自己写一个' })
  check('G08 题目声明不接受自定义时拒绝文本提交', () => {
    assert.equal(rejectedCustom.status, 409)
    assert.match(rejectedCustom.body.error, /不接受自定义/)
  })
  const picked = await postAction('answer', { questionId: noCustomId, selected: ['要'] })
  check('G08 同一张卡片改点选项仍然可以答', () => assert.equal(picked.status, 200))
  await askNoCustom
}

// 追问内容会随快照全量落盘：空问题与超长问题都要在提交前挡住。
{
  const opts = [{ label: 'A', tradeoff: 'a' }, { label: 'B', tradeoff: 'b' }]
  const emptyQuestion = await runTool('flowgate_ask', { question: '   ', options: opts }).catch((error) => error)
  const longQuestion = await runTool('flowgate_ask', { question: '问'.repeat(501), options: opts }).catch((error) => error)
  const oneOption = await runTool('flowgate_ask', { question: '只有一个选项？', options: [{ label: 'A', tradeoff: 'a' }] }).catch((error) => error)
  const blankOptions = await runTool('flowgate_ask', { question: '选项都是空的？', options: [{ label: '  ', tradeoff: 'a' }, { label: '', tradeoff: 'b' }] }).catch((error) => error)
  check('追问的空内容与超长内容被拒', () => {
    assert.match(String(emptyQuestion?.message ?? emptyQuestion), /不能为空/)
    assert.match(String(longQuestion?.message ?? longQuestion), /500/)
    assert.match(String(oneOption?.message ?? oneOption), /至少给出 2 个选项/)
    // 空白选项被剔除后不足两个，同样要拒：界面上点不到有效选项。
    assert.match(String(blankOptions?.message ?? blankOptions), /至少给出 2 个选项/)
  })
}

// 只读白名单里漏登记的工具会被整体拒绝。skill 只把说明文本读进上下文，必须登记。
const allowSkill = await guard('skill', { name: 'office-docx' })
check('skill 这类只读工具在流程运行期间照常可用', () => assert.equal(allowSkill.kind, 'allow'))
// 未登记的工具默认拒绝：宿主新增写工具时是「被挡住」而不是「静默放行」。
const unknownTool = await guard('some_future_write_tool', { file_path: 'src/auth/session.ts' })
check('未登记进白名单的工具默认被拒绝', () => {
  assert.equal(unknownTool.kind, 'deny')
  assert.match(unknownTool.reason, /未登记为可豁免的只读工具/)
  assert.doesNotMatch(unknownTool.reason, /flowgate_allow_tool/)
})
const unregisteredStateTool = await guard('flowgate_unknown_state', {})
check('未登记的状态工具保留专用拒绝文案', () => {
  assert.equal(unregisteredStateTool.kind, 'deny')
  assert.match(unregisteredStateTool.reason, /自己.*流程通道/)
  assert.doesNotMatch(unregisteredStateTool.reason, /flowgate_allow_tool/)
})

// G07 / P1-5：防绕过以真实父链为界，同目录不代表同一条需求。
{
  const ws = mkdtempSync(join(tmpdir(), 'flowgate-归属-'))
  const owner = '流程 owner'
  const headers = new Map()
  const child = (id, parentSession, cwd = ws, delegationDepth = 1) => ({ id, cwd, parentSession, delegationDepth, origin: 'subagent' })
  const services = { sessions: { get: (id) => headers.has(id) ? { header: headers.get(id) } : undefined }, agents: { get: () => undefined } }
  const run = (cx, header, name = 'write', args = { file_path: join(ws, 'x'), content: 'x' }) => cx.handlers.get('tools/pre-execute')(
    { name, arguments: args, agent: { session: { header } } }, async () => ({ kind: 'allow' }),
  )
  try {
    const cx = makeHost(ws, owner, { services })
    await cx.tool('flowgate_start', { title: '归属隔离' })
    const service = currentService()
    const flow = service.get(owner)
    headers.set(owner, { id: owner, cwd: ws, delegationDepth: 0 })
    headers.set('middle', child('middle', owner))
    headers.set('other', { id: 'other', cwd: ws, delegationDepth: 0 })
    headers.set('other-middle', child('other-middle', 'other'))
    const ordinary = [
      { id: 'top', cwd: ws, delegationDepth: 0 }, { id: 'legacy', cwd: ws },
      { id: 'nested', cwd: join(ws, 'nested'), delegationDepth: 0 },
      child('other-child', 'other'), child('other-grandchild', 'other-middle', ws, 2),
    ]
    const operations = [
      ['read', { file_path: join(ws, 'x') }], ['ops_bash', { command: 'git status' }],
      ['ops_bash', { command: 'npm test' }], ['ops_bash', { command: 'npm install left-pad' }],
      ['write', { file_path: join(ws, 'x'), content: 'x' }], ['some_future_write_tool', {}],
    ]
    for (const stage of ['S1', 'S2', 'S3', 'S4']) {
      flow.stage = stage
      flow.scope = { frozen: true, data: { commands: ['npm test'], files_expected_to_change: ['allowed.js'] } }
      const before = JSON.stringify(flow.scopeCycle.pendingCommands)
      service.noteActivity(owner, { name: 'read', arguments: { path: 'owner-marker' } }, stage)
      const activity = service.activity.get(owner)
      for (const header of ordinary) {
        for (const [name, args] of operations) assert.equal((await run(cx, header, name, args)).kind, 'allow', `${stage}: ${header.id}: ${name}`)
        cx.handlers.get('agent/status')({ status: 'idle', agent: { session: { header } } })
      }
      check(`G07 ${stage} 无关顶层与子代理普通操作全部放行且不污染清单或进度`, () => {
        assert.equal(JSON.stringify(flow.scopeCycle.pendingCommands), before)
        assert.equal(service.activity.get(owner), activity)
      })
      for (const header of [child('sess_sibling', owner), child('sess_nested', owner, join(ws, 'nested')), child('moved', owner, tmpdir()), child('grandchild', 'middle', ws, 2)]) {
        assert.equal((await run(cx, header)).kind, 'deny', `${stage}: ${header.id}`)
        assert.notEqual(service.activity.get(owner), activity)
        cx.handlers.get('agent/status')({ status: 'idle', agent: { session: { header } } })
        assert.equal(service.activity.has(owner), false)
      }
    }
    check('G07 同目录、子目录、跨目录和多级真实后代始终受流程约束', () => assert.ok(flow))
    flow.stage = 'S1'
    // R8：自称子代理却凑不出父链的会话一律拒绝。
    // 原来这里断言 allow —— 那等于「少填一项就拿到全部权限」，比越界写省事得多。
    const invalid = [undefined, null, 0, -1, 1.5, '1', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]
    for (const depth of invalid) {
      const result = await run(cx, { ...child('invalid', owner), delegationDepth: depth })
      assert.equal(result.kind, 'deny', 'delegationDepth=' + String(depth))
      assert.match(result.reason, /无法确认这个会话属于哪条流程/u)
    }
    await checkAsync('R8 三项元数据缺一项就拒绝；字段齐全的异常父链仍按 G07 安全终止', async () => {
      // R8 堵的是「少填一项就拿到全部权限」这条路：header 自称子代理，却凑不出
      // origin / parentSession / delegationDepth，于是查不到它继承的是哪条 scope。
      for (const header of [
        { ...child('no-origin', owner), origin: undefined },
        { ...child('wrong-origin', owner), origin: 'main' },
        child('blank-parent', ''), child('null-parent', null),
        { id: 'top-parent', cwd: ws, parentSession: owner, delegationDepth: 0 },
        { id: 'no-depth', cwd: ws, parentSession: owner, origin: 'subagent' },
      ]) {
        const result = await run(cx, header)
        assert.equal(result.kind, 'deny', String(header.id))
        assert.match(result.reason, /无法确认这个会话属于哪条流程/u)
      }
      // 字段齐全时归属是能确认的（只是可能查不出流程）：循环、断链、id 为空的 header
      // 一律交回 flowForSession，按 G07 的既有语义安全终止——那些不是「少填一项」。
      for (const header of [
        child('', owner), child('self', 'self'), child('broken', 'missing'),
      ]) assert.equal((await run(cx, header)).kind, 'allow', String(header.id))
      headers.set('cycle-a', child('cycle-a', 'cycle-b'))
      headers.set('cycle-b', child('cycle-b', 'cycle-a'))
      assert.equal((await run(cx, headers.get('cycle-a'))).kind, 'allow')
      for (const id of ['ASCII', '会话 🧪', 'x'.repeat(10000)]) {
        assert.equal((await run(cx, child(id, owner))).kind, 'deny')
        assert.equal((await run(cx, { id, cwd: ws, delegationDepth: 0 })).kind, 'allow')
      }
      services.sessions.get = () => { throw new Error('session store unavailable') }
      services.agents.get = (id) => id === 'middle' ? { session: { header: headers.get(id) } } : undefined
      assert.equal((await run(cx, child('agent-fallback', 'middle', ws, 2))).kind, 'deny')
      services.agents.get = () => { throw new Error('agent store unavailable') }
      assert.equal((await run(cx, child('unresolved', 'middle', ws, 2))).kind, 'allow')
      services.sessions.get = (id) => headers.has(id) ? { header: headers.get(id) } : undefined
      services.agents.get = () => undefined
      service.flows.set('finished-middle', { sessionId: 'finished-middle', finished: true })
      headers.set('finished-middle', child('finished-middle', owner))
      assert.equal((await run(cx, child('after-finish', 'finished-middle', ws, 2))).kind, 'allow')
    })

    // 全新服务第一次执行的就是守卫，不先调用任何工作台或 flowgate 查询。
    await checkAsync('G07 冷启动先恢复再核对身份：本人和完整后代受限，无关及缺失链放行', async () => {
      for (const header of [headers.get(owner), child('cold-direct', owner), child('cold-grandchild', 'middle', ws, 2), child('cold-moved', 'middle', tmpdir(), 2)]) {
        const cold = makeHost(ws, owner, { services })
        assert.equal((await run(cold, header)).kind, 'deny', header.id)
      }
      for (const header of [...ordinary, child('cold-missing', 'missing', ws, 2)]) {
        const cold = makeHost(ws, owner, { services })
        assert.equal((await run(cold, header)).kind, 'allow', header.id)
      }
    })

    flow.stage = 'S2'
    flow.scope.data = { in_scope: { commands: ['npm test'], files_expected_to_change: ['allowed.js', 'nested/allowed-nested.js'] } }
    mkdirSync(join(ws, 'nested'), { recursive: true })
    const nested = child('relative-child', owner, join(ws, 'nested'))
    const outside = child('relative-outside', owner, tmpdir())
    await checkAsync('G07 后代相对目标按执行目录解析，嵌套调用和批量 root 不得绕出 scope', async () => {
      const writes = [
        ['write', { file_path: 'allowed.js', content: 'x' }, 'deny'],
        ['write', { file_path: '../allowed.js', content: 'x' }, 'allow'],
        ['edit', { file_path: 'allowed-nested.js', old_string: 'a', new_string: 'b' }, 'allow'],
        ['write', { file_path: join(ws, 'allowed.js'), content: 'x' }, 'allow'],
        ['write', { file_path: join(ws, 'nested', 'allowed.js'), content: 'x' }, 'deny'],
        ['ops_move', { path: '../allowed.js', to: 'allowed.js' }, 'deny'],
        ['ops_copy', { path: '../allowed.js', to: 'allowed-nested.js' }, 'allow'],
        ['ops_batch', { root: '.', action: 'run', operations: [{ op: 'remove', path: 'allowed.js' }] }, 'deny'],
        ['ops_batch', { root: '..', action: 'run', operations: [{ op: 'remove', path: 'allowed.js' }] }, 'allow'],
        ['decompress', { toFile: 'allowed.js' }, 'deny'],
        ['run_code', { code: 'return await tools.write({"file_path":"allowed.js","content":"x"})' }, 'deny'],
        ['run_code', { code: 'return await tools.write({"file_path":"../allowed.js","content":"x"})' }, 'allow'],
      ]
      for (const [name, args, expected] of writes) {
        const result = await run(cx, nested, name, args)
        assert.equal(result.kind, expected, name + ': ' + JSON.stringify(args) + ' => ' + (result.reason ?? ''))
      }
      assert.equal((await run(cx, outside, 'write', { file_path: 'allowed.js', content: 'x' })).kind, 'deny')
      assert.equal((await run(cx, outside, 'write', { file_path: join(ws, 'allowed.js'), content: 'x' })).kind, 'allow')
    })

    await checkAsync('FG-09 主通道和只读子通道整批预检静态转发', async () => {
      const reviewer = child('fg09-readonly-reviewer', owner)
      service.registerChild(owner, reviewer.id, { flowId: flow.id })
      const read = 'tools.ops_inspect_local_file({path: "missing.js",})'
      const stat = 'tools.ops_stat({path: "allowed.js",})'
      const edit = 'tools.ops_edit_file({path: "allowed.js", expectedRevision: "' + 'a'.repeat(64) + '", edits: [{oldText: "a", newText: "b",}],})'
      const preflight = async (header, code, kind) => {
        let dispatched = 0
        const result = await cx.handlers.get('tools/pre-execute')(
          { name: 'run_code', arguments: { code }, agent: { session: { header } } },
          async () => {
            dispatched += 1
            return { kind: 'allow' }
          },
        )
        assert.equal(result.kind, kind, code)
        assert.equal(dispatched, kind === 'allow' ? 1 : 0, code)
        return result
      }
      try {
        const sequence = '// plan: 查看正文; 查询属性\n' +
          'const contents = await ' + read + '; const metadata = await ' + stat + '; return [contents, metadata,];'
        const parallel = 'return await Promise.all([' + stat + ', ' + read + ',]);'
        for (const header of [headers.get(owner), reviewer]) {
          await preflight(header, sequence, 'allow')
          await preflight(header, parallel, 'allow')
          await preflight(header, 'await ' + read + '; await tools.some_future_write_tool({});', 'deny')
          await preflight(header, 'await ' + read + '; await tools.ops_stat({path: result.path});', 'deny')
          // OPS 读取可能返回失败 Outcome 而不抛异常，因此即使末尾写入在 scope 内，整批也不能分发。
          for (const code of [
            'const result = await ' + read + '; return await ' + edit + ';',
            'return await Promise.all([' + read + ', ' + edit + ']);',
          ]) {
            const denial = await preflight(header, code, 'deny')
            assert.match(denial.reason, /仅允许已登记的只读查询/u, code)
            assert.match(denial.reason, /单独调用/u, code)
          }
        }
        await preflight(headers.get(owner), 'return await ' + edit + ';', 'allow')
        await preflight(reviewer, 'return await ' + edit + ';', 'deny')
      } finally {
        service.unregisterChild(reviewer.id)
      }
    })

    // 最近已结束的流程是父链边界；热态与第一次调用即守卫的冷态必须一致。
    // endedCwd 刻意放在 ws 之外：ws 上有一条活流程，目录闸（冷恢复后按 cwd_key 查库）不允许在它的子目录里再开一条。
    // 「不套用更远祖先」这条语义由父链承担——finished-middle 的父是 owner（ws 有活流程），
    // 而它自己那条已结束流程把约束截断在这里，所以放行。
    await checkAsync('G07 已结束最近流程的持久化边界在冷热态一致，不套用更远祖先', async () => {
      const endedCwd = mkdtempSync(join(tmpdir(), 'flowgate-ended-'))
      try {
        const endedHost = makeHost(endedCwd, 'finished-middle', { services })
        await endedHost.tool('flowgate_start', { title: '已经结束的最近流程' })
        await endedHost.tool('flowgate_cancel', { reason: '结束边界回归' })
        headers.set('finished-middle', child('finished-middle', owner, endedCwd))
        for (const header of [headers.get('finished-middle'), child('cold-after-finish', 'finished-middle', endedCwd, 2)]) {
          assert.equal((await run(cx, header)).kind, 'allow')
          const cold = makeHost(ws, owner, { services })
          assert.equal((await run(cold, header)).kind, 'allow', header.id)
          assert.equal(currentService().get('finished-middle'), null, '不改变 hydrate 对结束快照的处理')
          assert.equal((await run(cold, child('still-owned', owner))).kind, 'deny', '其他真实后代仍受活动流程约束')
        }
      } finally {
        rmSync(endedCwd, { recursive: true, force: true })
      }
    })
  } finally {
    rmSync(ws, { recursive: true, force: true })
    host.activate()
  }
}

// git branch 有删除与创建模式：通用只读白名单允许尾部任意参数，
// `git branch -a --delete main` 就能借 -a 混过白名单再删分支。
{
  const branchList = await host.guard('ops_bash', { command: 'git branch -a' })
  const branchPattern = await host.guard('ops_bash', { command: "git branch --list 'feat*'" })
  const branchDelete = await host.guard('ops_bash', { command: 'git branch -a --delete main' })
  const branchCreate = await host.guard('ops_bash', { command: 'git branch feature-x' })
  check('git branch 只放行列分支，删除与创建照旧被拦', () => {
    assert.equal(branchList.kind, 'allow', JSON.stringify(branchList))
    assert.equal(branchPattern.kind, 'allow', JSON.stringify(branchPattern))
    assert.equal(branchDelete.kind, 'deny', JSON.stringify(branchDelete))
    assert.equal(branchCreate.kind, 'deny', JSON.stringify(branchCreate))
  })
}

// 命令授权开关已退场：任何阶段都没有 toggleShellGrant 这个操作，S1 更不能提前开。
const earlyShellGrant = await postAction('toggleShellGrant', { enabled: true })
check('命令授权开关已退场，S1 也开不了', () => {
  assert.equal(earlyShellGrant.status, 409)
  assert.match(earlyShellGrant.body.error, /未知操作/)
})

// 文档与 scope 都会原样进快照、每次全量写盘：体积不设上限，一次提交就能让流程卡死。
{
  const minimalScope = {
    commands: [], files_expected_to_change: ['src/auth/session.ts'],
    capabilities: ['体积校验'],
    out_of_scope_explicitly: [],
    acceptance_criteria: [{ id: 'AC-1', when: '体积超限', then: '提交被拒绝', verification: { method: 'manual', procedure: '提交超限文档并检查返回的错误' } }],
  }
  const emptyHtml = await runTool('flowgate_doc', { html: '   ', scope: minimalScope }).catch((error) => error)
  const bigHtml = await runTool('flowgate_doc', { html: '<p>' + 'x'.repeat(400001) + '</p>', scope: minimalScope }).catch((error) => error)
  const bigScope = await runTool('flowgate_doc', {
    html: '<html><body><p>体积</p></body></html>',
    scope: { ...minimalScope, capabilities: Array.from({ length: 4000 }, () => '能力条目'.repeat(4)) },
  }).catch((error) => error)
  check('对齐确认与 scope 的体积上限在提交前拦住', () => {
    assert.match(String(emptyHtml?.message ?? emptyHtml), /不能为空/)
    assert.match(String(bigHtml?.message ?? bigHtml), /400000/)
    assert.match(String(bigScope?.message ?? bigScope), /40000/)
  })
}
// 追问纪律是提交门槛，不是提示词里的建议：没问到共识的三种形态都在 submit 之前被拦下。
{
  const grillScope = {
    commands: [], files_expected_to_change: ['src/auth/session.ts'],
    capabilities: ['追问门槛'], out_of_scope_explicitly: [],
    acceptance_criteria: [{ id: 'AC-1', when: '追问没问到共识', then: '提交被拒绝', verification: { method: 'manual', procedure: '提交含未决问题的草稿并检查返回的错误' } }],
  }
  const askDoc = (overrides) =>
    runTool('flowgate_doc', {
      html: '<html><body><h1>对齐确认</h1></body></html>',
      scope: grillScope,
      ...overrides,
    }).catch((error) => error)
  const stillOpen = await askDoc({ open_questions: ['两处数据冲突时以哪份为准'] })
  const halfDecision = await askDoc({ decisions: [{ question: '只问了问题没有结论' }] })
  const nothingClarified = await askDoc({ decisions: [], assumptions: [] })
  check('未问清的三种形态都在提交前被拦：先不定的退回重问，硬缺口当场拒绝', () => {
    // 「先不定」不是错误，是「还没定」：退回让 Agent 再问一次，门禁不开，但不抛错。
    // 抛错的话 Agent 只有一个合法出口——把没问清的改写成决策，正好奖励装懂。
    assert.equal(stillOpen?.decision, 'needs-revision', JSON.stringify(stillOpen))
    assert.match(String(stillOpen?.message ?? stillOpen), /还有 1 项用户先不定/)
    assert.match(String(stillOpen?.message ?? stillOpen), /两处数据冲突时以哪份为准/)
    assert.match(String(halfDecision?.message ?? halfDecision), /缺 question 或 answer/)
    assert.match(String(nothingClarified?.message ?? nothingClarified), /没有澄清任何东西/)
  })
  // 三种形态都是 grill-unresolved：拦截原因必须落进流程状态，否则用户在工作台只看到
  // 「等待 Agent 提交对齐确认」，和「Agent 还没干活」分不开。
  const grillView = (await host.request('/api/flowgate/state?sessionId=' + sessionId)).body
  check('追问清单校验原因落进流程状态，并按次数累计', () => {
    assert.equal(grillView.doc?.docBlocked?.reason, 'grill-unresolved')
    assert.equal(grillView.doc.docBlocked.round, 3, '三次被拦都要计数：' + JSON.stringify(grillView.doc.docBlocked))
    assert.match(grillView.doc.docBlocked.title, /对齐确认.*校验/)
    assert.ok(grillView.doc.docBlocked.detail.length >= 1, JSON.stringify(grillView.doc.docBlocked))
  })
}
// AC-2：三份清单任意一份缺失都在提交前被拦，报错点名缺了哪份——schema 层拦不住直接调 execute 的宿主。
{
  const missingScope = {
    commands: [], files_expected_to_change: ['src/auth/session.ts'],
    capabilities: ['追问门槛'], out_of_scope_explicitly: [],
    acceptance_criteria: [{ id: 'AC-1', when: '清单缺失', then: '提交被拒绝', verification: { method: 'manual', procedure: '分别省略追问清单并检查缺失字段提示' } }],
  }
  // 夹具默认会补一份清单，这里显式给 undefined 覆盖掉，模拟调用方根本没传这个字段。
  const dropDoc = (key) => runTool('flowgate_doc', {
    html: '<html><body><h1>对齐确认</h1></body></html>',
    scope: missingScope,
    decisions: [{ question: '问什么', answer: '定什么' }],
    assumptions: [],
    open_questions: [],
    [key]: undefined,
  }).catch((error) => error)
  const missing = {
    decisions: await dropDoc('decisions'),
    assumptions: await dropDoc('assumptions'),
    open_questions: await dropDoc('open_questions'),
  }
  check('三份追问清单缺一份就拒绝提交，并点名缺了哪个', () => {
    for (const [key, value] of Object.entries(missing)) {
      const message = String(value?.message ?? value)
      assert.match(message, /三份追问清单/, key)
      assert.match(message, new RegExp('缺少 ' + key), key)
      for (const name of ['decisions', 'assumptions', 'open_questions']) {
        assert.ok(message.includes(name), key + ' 的报错里必须出现 ' + name)
      }
    }
  })
}
// FG-15：宿主夹具只校验输出，输入 schema 与直接 execute 分别验证。
await checkAsync('FG-15 严格输入 schema、宿主直调诊断和修正后的交件', async () => {
  const sid = 'sess-fg15'
  const cwd = workspace(sid)
  const cx = makeHost(cwd, sid)
  try {
    await cx.tool('flowgate_start', { title: '验证追问清单格式', preset: 'fast' })
    const name = 'flowgate_doc'
    const definition = cx.tools.get(name)
    const valid = {
      html: '<h1>追问清单格式</h1>',
      decisions: [{ question: '是否保留旧入口？', answer: '保留' }],
      assumptions: ['沿用现有的交件入口'],
      open_questions: [],
      scope: {
        commands: [],
        files_expected_to_change: ['src/auth/session.ts'],
        features: [{ id: 'F-1', what: '按标准格式交件', done_when: '进入待签收状态', acs: ['AC-1'] }],
        acceptance_criteria: [{
          id: 'AC-1', when: '使用标准格式', then: '交件成功',
          verification: { method: 'manual', procedure: '检查交件回执', files: ['src/auth/session.ts'] },
        }],
      },
    }
    const formatExample = JSON.stringify(valid.decisions)
    const status = await cx.tool('flowgate_status', {})
    for (const hint of [definition.description, status.summary]) {
      assert.ok(hint.includes(formatExample), hint)
      assert.match(hint, /assumptions 和 open_questions 都是字符串数组/)
    }

    assert.deepEqual(checkValue(definition.parameters, valid), [])
    const invalidCases = [
      [{ decisions: [{ q: '是否保留旧入口？', a: '保留' }] }, [
        '"value.decisions[0].question" is required', '"value.decisions[0].answer" is required',
        '"value.decisions[0].q" is not allowed', '"value.decisions[0].a" is not allowed',
      ], /第 1 条缺 question、answer[^\n]*\{question: '…', answer: '…'\}/],
      [{ decisions: [], assumptions: [{ assumption: '沿用现有的交件入口' }] }, [
        '"value.assumptions[0]" must be a string',
      ], /assumptions 只接受字符串数组[^。]*第 1 条不是字符串/],
      [{ decisions: [], assumptions: [], open_questions: [{ question: '是否保留旧入口？' }] }, [
        '"value.open_questions[0]" must be a string',
      ], /open_questions 只接受字符串数组[^。]*第 1 条不是字符串/],
    ]
    const submit = (args) => definition.execute(args, {
      name, arguments: args, agent: { session: { header: { id: sid, cwd } } },
    })
    for (const [override, violations, diagnostic] of invalidCases) {
      const invalid = { ...valid, ...override }
      assert.deepEqual(checkValue(definition.parameters, invalid), violations)
      await assert.rejects(() => submit(invalid), (error) => {
        assert.match(error.message, /^对齐确认未通过校验/)
        assert.match(error.message, diagnostic)
        assert.doesNotMatch(error.message, /没有澄清任何东西/)
        return true
      })
      const view = await cx.request('/api/flowgate/state?sessionId=' + sid)
      assert.equal(view.status, 200)
      assert.equal(view.body.doc?.docBlocked?.reason, 'grill-unresolved')
      assert.match(view.body.doc.docBlocked.detail.join('\n'), diagnostic)
    }

    const submitted = await submit(valid)
    assert.equal(submitted.decision, 'submitted', JSON.stringify(submitted))
    assert.ok(submitted.gateId)
    const view = await cx.request('/api/flowgate/state?sessionId=' + sid)
    assert.equal(view.body.doc?.docBlocked, null)
  } finally {
    host.activate()
  }
})
// AC-5：追问纪律要出现在 Agent 真正读得到的地方，不能只写进一条提示词。
{
  const root = mkdtempSync(join(tmpdir(), 'flowgate-grill-'))
  const ws = join(root, 'workspace')
  mkdirSync(ws)
  const cx = makeHost(ws, 'sess-grill')
  // 工具启动与界面启动是两条路径：唤醒消息只有界面启动才会投递，工具返回的文案单独验。
  mkdirSync(join(root, 'tool'))
  const viaTool = makeHost(join(root, 'tool'), 'sess-grill-tool')
  try {
    const started = await viaTool.tool('flowgate_start', { preset: 'fast', brief: '把追问纪律写进 S1' })
    // 全新工作区没有规则覆盖，S1 走档位默认——fast 档也必须带上追问规则。
    await cx.request('/api/flowgate/action', {
      sessionId: 'sess-grill', action: 'start', payload: { preset: 'fast', brief: '把追问纪律写进 S1' },
    })
    await tick()
    const view = await cx.request('/api/flowgate/state?sessionId=sess-grill')
    const ask = cx.tools.get('flowgate_ask').description
    const wake = cx.delivered.map((item) => item.message.content.map((block) => block.text).join('\n')).join('\n')
    check('追问纪律在 S1 规则、唤醒消息、ask 描述与 start 返回消息四处都写明', () => {
      assert.ok(view.body.stageConfigs.S1.ids.includes('grill-until-agreed'), JSON.stringify(view.body.stageConfigs.S1.ids))
      assert.ok(view.body.stageConfigs.S1.items.some((item) => item.name === '追问到共识再动手'))
      assert.match(wake, /追问到共识再动手/)
      assert.match(wake, /一次只问一个关键决策/)
      assert.match(ask, /追问要问到共识/)
      assert.match(ask, /用 topic 标记.*覆盖记录/)
      assert.doesNotMatch(ask, /六项每一项都要问到用户|没问过/)
      assert.match(cx.tools.get('flowgate_doc').description, /open_questions 非空时这次交件会被退回/)
      assert.match(started.message, /一次只解决一个分歧/)
      assert.match(started.message, /答完接着问下一个/)
      // 清单里的命令能不能跑，S1 就该验一次：这条要求写在 doc 工具描述里，Agent 才读得到。
      assert.match(cx.tools.get('flowgate_doc').description, /提交 scope 前先对清单里每个工具跑一次版本探测/)
      assert.match(cx.tools.get('flowgate_doc').description, /绝对路径的探测/)
      // 探测出问题要落到清单上，不是知道了就完：这条是「S1 就该验」的收口。
      assert.match(cx.tools.get('flowgate_doc').description, /跑不通就把绝对路径或替代方案写进清单/)
    })
    // 推荐标记只能有一个来源：标签只写文本，推荐由 is_recommended 表达，界面统一追加「（推荐）」。
    // 少了这条约束，Agent 会自己往 label 里写「（推荐）」，界面上就变成「（推荐）（推荐）」。
    check('flowgate_ask 的选项标签契约：推荐交给 is_recommended，标签只写文本', () => {
      const properties = cx.tools.get('flowgate_ask').parameters.properties.options.items.properties
      const { label } = properties
      assert.equal(properties.is_recommended.type, 'boolean')
      assert.match(label.description, /不要自己加「（推荐）」/)
      assert.match(label.description, /is_recommended/)
      // 参数级描述不一定被模型读到：工具顶层 description 里也要有同一条约束，
      // 否则只靠 schema 兜底，Agent 照样会自己往标签里写「（推荐）」。
      const description = cx.tools.get('flowgate_ask').description
      assert.match(description, /不要自己加「（推荐）」/)
      assert.match(description, /is_recommended/)
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
    // 把插件的当前 service 切回主 host：后面所有用例都还挂在它上面。
    host.activate()
  }
}
// 甲组 ②：用户说「先不定」不是错误，是「还没定」——退回再问一次，同一项两次不定就停下来等人。
{
  const root = mkdtempSync(join(tmpdir(), 'flowgate-defer-'))
  const ws = join(root, 'ws')
  mkdirSync(ws, { recursive: true })
  const sid = 'sess-defer'
  const cx = makeHost(ws, sid)
  const action = (name, payload) => cx.request('/api/flowgate/action', { sessionId: sid, action: name, payload })
  const state = async () => (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
  const scope = {
    commands: [], files_expected_to_change: ['src/auth/session.ts'],
    capabilities: ['先不定'], out_of_scope_explicitly: [],
    acceptance_criteria: [{ id: 'AC-1', when: '用户先不定', then: '交件被退回', verification: { method: 'manual', procedure: '提交含未定项的对齐确认并检查返回' } }],
  }
  // 交件要直调：走 cx.tool 会挂到门禁上等签收，而这一段的重点是「交上去了但被退回」。
  const submitDoc = (args) => cx.tools.get('flowgate_doc').execute(args, {
    name: 'flowgate_doc', arguments: args, agent: { session: { header: { id: sid, cwd: ws } } }, signal: undefined,
  })
  const QUESTION = '旧令牌要不要保留 5 分钟？'
  const askQuestion = (question, topic) => cx.tool('flowgate_ask', {
    question, topic,
    options: [
      { label: '保留 5 分钟', tradeoff: '滚动发布期间不中断', is_recommended: true },
      { label: '立刻失效', tradeoff: '最安全，但不兼容滚动发布' },
    ],
  })
  try {
    await cx.tool('flowgate_start', { title: '先不定', preset: 'fast' })
    const firstAsk = askQuestion(QUESTION, 'boundary')
    await tick()
    const beforeCard = await state()
    const firstCard = beforeCard.grill.pending
    assert.ok(firstCard, '卡片没有挂出来：' + JSON.stringify(beforeCard.grill))
    const deferred = await action('answer', { questionId: firstCard.id, deferred: true })
    assert.equal(deferred.status, 200, JSON.stringify(deferred.body))
    const firstOutcome = await firstAsk
    check('用户说「先不定」：卡片收起，工具拿到的是 deferred 而不是空答案', () => {
      assert.equal(deferred.status, 200, JSON.stringify(deferred.body))
      assert.deepEqual(firstOutcome.answers, [])
      assert.equal(firstOutcome.waitReason, 'deferred')
    })
    const afterDefer = await state()
    check('「先不定」记进流程状态：这一项还悬着，卡片不会再挂出来', () => {
      assert.equal(afterDefer.grill.pending, null)
      assert.equal(afterDefer.grill.reask?.question, QUESTION)
    })
    const blocked = await submitDoc({
      html: '<html><body><h1>需求</h1></body></html>',
      restatement: '旧令牌的保留时长交给用户定',
      scope,
      decisions: [{ question: '改哪个模块？', answer: '会话中间件' }],
      assumptions: [],
      open_questions: [QUESTION],
    })
    check('还有一项「先不定」没定下来：交件被退回要求再问一次，门禁不开', () => {
      assert.equal(blocked.decision, 'needs-revision', JSON.stringify(blocked))
      assert.match(blocked.message, /先不定/)
      assert.match(blocked.message, /旧令牌要不要保留 5 分钟/)
    })
    const secondAsk = askQuestion(QUESTION, 'boundary')
    await tick()
    const secondCard = (await state()).grill.pending
    const chosen = await action('answer', { questionId: secondCard.id, recommended: true })
    const secondOutcome = await secondAsk
    check('用户点「就按推荐定」：答案照用，但要标记成系统帮选的那一条', () => {
      assert.equal(chosen.status, 200, JSON.stringify(chosen.body))
      assert.equal(secondOutcome.answers[0].by, 'recommended')
      assert.deepEqual(secondOutcome.answers[0].selected, ['保留 5 分钟'])
    })
    const doneAsk = askQuestion('回滚时要不要同时撤掉已发的令牌？', 'external')
    await tick()
    const doneCard = (await state()).grill.pending
    await action('answer', { questionId: doneCard.id, selected: ['立刻失效'] })
    const doneOutcome = await doneAsk
    check('用户自己点的选项标记为 user，与「按推荐定」分得开', () => {
      assert.equal(doneOutcome.answers[0].by, 'user')
    })
    const submitted = await submitDoc({
      html: '<html><body><h1>需求</h1></body></html>',
      restatement: '旧令牌的保留时长由用户定了，回滚时一并撤掉已发的令牌',
      scope,
      decisions: [{ question: '旧令牌要不要保留 5 分钟？', answer: '保留 5 分钟' }],
      assumptions: [],
      open_questions: [],
    })
    const accepted = await state()
    check('必答面覆盖随文档一起落盘：批准前看得见哪些事项有标记', () => {
      assert.equal(submitted.decision, 'submitted', JSON.stringify(submitted))
      assert.deepEqual(accepted.doc.alignment, {
        assumptions: [],
        intake: { asked: ['boundary', 'external'], missing: ['goal', 'not_doing', 'done', 'commands'] },
        decisionCount: 1,
        approval: null,
      })
      assert.equal(Object.hasOwn(accepted.doc, 'intake'), false)
    })
    // 同一项第二次说「先不定」：不再退回，直接停下来等人——项目要么定，要么永远卡在这。
    const againAsk = askQuestion(QUESTION, 'boundary')
    await tick()
    const againCard = (await state()).grill.pending
    await action('answer', { questionId: againCard.id, deferred: true })
    const againOutcome = await againAsk
    const paused = await state()
    check('同一项两次「先不定」：流程暂停在 S1，等用户自己点恢复', () => {
      assert.equal(againOutcome.waitReason, 'deferred')
      assert.equal(paused.pause?.pauseReason, 'open-question', JSON.stringify(paused.pause))
      assert.equal(paused.grill.reask?.question, QUESTION)
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
    host.activate()
  }
}
// FG-10：S1 放行回执、状态工具和工作台必须展示同一份已批准的对齐记录。
await checkAsync('FG-10 自动放行保留原文假设与追问覆盖，并同步三个入口', async () => {
  const ws = workspace('fg10-alignment')
  const sid = 'sess-fg10-alignment'
  const cx = makeHost(ws, sid)
  const path = '/api/flowgate/state?sessionId=' + sid
  const action = (name, payload) => cx.request('/api/flowgate/action', { sessionId: sid, action: name, payload })
  const status = async () => assertToolOutput('flowgate_status', cx.tools.get('flowgate_status'), await cx.tool('flowgate_status', {}))
  const state = async () => {
    const response = await cx.request(path)
    assert.equal(response.status, 200, JSON.stringify(response.body))
    return response.body
  }
  const ask = async (question, topic) => {
    const pending = cx.tool('flowgate_ask', {
      question, ...(topic ? { topic } : {}),
      options: [{ label: '是', tradeoff: '纳入需求' }, { label: '否', tradeoff: '排除在外' }],
    })
    await tick()
    const card = (await state()).grill.pending
    assert.ok(card, '追问卡片应显示：' + question)
    const response = await action('answer', { questionId: card.id, selected: ['是'] })
    assert.equal(response.status, 200, JSON.stringify(response.body))
    const answered = await pending
    assert.deepEqual(answered.answers[0].selected, ['是'])
    return { question, answer: '是' }
  }
  try {
    assert.equal((await status()).alignment, null)
    await cx.tool('flowgate_start', { title: '对齐记录', preset: 'fast' })
    const switched = await action('setGateMode', { mode: 'auto' })
    assert.equal(switched.status, 200, JSON.stringify(switched.body))
    assert.equal((await status()).alignment, null, '启动后尚未提交对齐文档')

    const decisions = [
      await ask('这次只检查状态页吗？', 'goal'),
      // 这道外部权限问题确实获得了回答，但未标 topic，所以仍属于未记录项。
      await ask('可以沿用已有的外部服务权限吗？'),
    ]
    const assumptions = ['沿用「只读」模式，保留  A/B  两侧空格。', '空状态显示为「尚无记录」。']
    const args = {
      restatement_parts: {
        doing: '更新状态页空状态', not_doing: '不调整其他页面', done_when: '打开状态页可见约定文案',
      },
      scope: {
        files_expected_to_change: ['src/status.js'],
        commands: [],
        acceptance_criteria: [{
          id: 'AC-1', when: '无记录时打开状态页', then: '显示尚无记录',
          verification: { method: 'manual', procedure: '打开状态页并核对空状态文案', files: ['src/status.js'] },
        }],
      },
      decisions, assumptions, open_questions: [],
    }
    const definition = cx.tools.get('flowgate_doc')
    // 直读交件回执，避免夹具把回归后的 submitted 自动接成等待。
    const receipt = assertToolOutput('flowgate_doc', definition, await definition.execute(args, {
      name: 'flowgate_doc', arguments: args, agent: { session: { header: { id: sid, cwd: ws } } }, signal: undefined,
    }))
    assert.equal(receipt.decision, 'approve', JSON.stringify(receipt))
    assert.equal(receipt.autoPassed, true)
    assert.equal(receipt.frozen, true)
    assert.equal(receipt.next, 'S2')
    for (const assumption of assumptions) assert.ok(receipt.message.includes(assumption), receipt.message)
    const missingLine = receipt.message.split('\n').find((line) => line.includes('未记录'))
    assert.ok(missingLine, receipt.message)
    for (const label of ['明确不做什么', '怎么算做完', '命令与文件从哪来', '边界与失败后果', '外部依赖与权限']) {
      assert.ok(missingLine.includes(label), missingLine)
    }
    assert.ok(!missingLine.includes('目标与成功标准'), missingLine)
    assert.doesNotMatch(receipt.message, /没问过|未问过|没有追问/u)

    const approvedAt = receipt.alignment?.approval?.at
    assert.equal(typeof approvedAt, 'string')
    assert.ok(Number.isFinite(Date.parse(approvedAt)), approvedAt)
    assert.deepEqual(receipt.alignment, {
      assumptions,
      intake: { asked: ['goal'], missing: ['not_doing', 'done', 'commands', 'boundary', 'external'] },
      decisionCount: 2,
      approval: { by: 'auto', at: approvedAt },
    })
    const currentStatus = await status()
    const view = await state()
    assert.equal(currentStatus.stage, 'S2')
    assert.deepEqual(currentStatus.alignment, receipt.alignment)
    assert.deepEqual(view.doc.alignment, receipt.alignment)
  } finally {
    host.activate()
  }
})

// 对齐确认 → 批准并冻结 scope（AC-2 的对照：这里走正常批准路径）。
const scopeInput = {
  // P0-4：scope 由 Agent 自报。绝对路径与项目根之外的条目必须在提交时就被剔除，
  // 否则 normalizeTarget 会把绝对路径原样返回，等于给任意文件开通行证。
  commands: [], files_expected_to_change: ['src/auth/session.ts', '../outside/evil.ts', 'D:/absolute/evil.ts'],
  capabilities: ['会话过期检测', '过期后返回 401'],
  out_of_scope_explicitly: ['OAuth 第三方登录', '前端 UI 改动'],
  acceptance_criteria: [
    { id: 'AC-1', when: 'session 超过 30 分钟未活动', then: '下一次请求返回 401', verification: { method: 'manual', procedure: '用过期会话请求并核对响应状态码' } },
    { id: 'AC-2', when: '并发刷新令牌', then: '只产生一次刷新请求', verification: { method: 'manual', procedure: '并发刷新令牌并统计实际刷新请求数' } },
  ],
  // 影响面：评审发现的归属与「这次会动哪些共用契约」都靠它，冻结后原样落进 scope.json。
  shared_contracts: ['lib/auth/token.ts 的刷新入口参数保持 (sessionId, now) 不变'],
}
const docPending = runTool('flowgate_doc', {
  html: '<!doctype html><html><body><h1>对齐确认</h1></body></html>',
  scope: scopeInput,
  recommendedPreset: 'fast',
  reason: '只动一个文件、一条验收标准',
})
await tick()
const docState = await getState()
check('文档提交后进入待批准状态', () => {
  assert.equal(docState.body.doc.pending, true)
  assert.equal(docState.body.stage, 'S1')
})
// 批准前用户必须看到「这次将允许改哪些文件」，并且越界条目已被剔除（P0-4）。
check('提交的 scope 里越界条目被剔除并回报给界面', () => {
  assert.deepEqual(docState.body.doc.pendingScope.files_expected_to_change, ['src/auth/session.ts'])
  assert.equal(docState.body.doc.droppedScopeEntries.length, 2)
  assert.ok(docState.body.doc.droppedScopeEntries.includes('../outside/evil.ts'))
  assert.ok(docState.body.doc.droppedScopeEntries.includes('D:/absolute/evil.ts'))
})
// 追问结果是文档的一部分，不是提交后即弃的对话记录：批准前就该能从落盘状态里查。
check('追问结果随文档一起落盘', () => {
  const saved = readSnapshots(cwd).find((snapshot) => snapshot.doc?.grill?.decisions?.length === 1)
  assert.ok(saved, '没有包含追问结果的流程快照')
  assert.equal(saved.doc.grill.decisions.length, 1)
  assert.equal(saved.doc.grill.decisions[0].question, '这次要改到什么程度？')
  assert.deepEqual(saved.doc.grill.openQuestions, [])
  assert.deepEqual(saved.doc.grill.blockers, [])
})
const approved = await postAction('doc', { decision: 'approve' })
check('点「批准并冻结 scope」成功', () => assert.equal(approved.status, 200))
await checkAsync('FG-10 手动批准后工作台与状态工具记录同一个批准时间', async () => {
  const approvedStatus = await runTool('flowgate_status', {})
  const approval = approved.body.doc.alignment.approval
  assert.equal(approval.by, 'user')
  assert.equal(typeof approval.at, 'string')
  assert.ok(Number.isFinite(Date.parse(approval.at)), approval.at)
  assert.deepEqual(approvedStatus.alignment, approved.body.doc.alignment)
})
const docResult = await docPending
check('批准后 scope 冻结并进入 S2', () => {
  assert.equal(docResult.frozen, true)
  assert.equal(docResult.decision, 'approve')
  assert.equal(approved.body.stage, 'S2')
  assert.equal(approved.body.scope.frozen, true)
  // AC-4：批准之后必须立刻进入 S2，而不是停在 S1 等用户再发一句。
  assert.match(docResult.message, /现在直接开始 S2/)
  assert.match(docResult.message, /flowgate_gate/)
  assert.match(docResult.message, /不要停下来等用户再确认一次/)
})
check('scope.json 已落盘', () => {
  const file = join(cwd, '.dsh-flowgate', 'scope.json')
  assert.ok(existsSync(file), 'scope.json 未生成')
  const frozen = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(frozen.in_scope.files_expected_to_change, ['src/auth/session.ts'])
  // PRD 4.1.2：走「批准」路径时这个标记是 false，只有跳过对齐确认才为 true。
  assert.equal(frozen.scope_frozen_without_doc_approval, false)
})
// G23：指纹只盖用户批准过的条款。冻结时刻与「何时接受缺口」属于元数据，不能混进
// flow.scope.data；但 scope.json 是给人看的凭据，落盘形态仍要带顶层 frozen_at。
const frozenView = await getState()
check('冻结后的 scope.data 不含时间戳元数据，落盘 scope.json 仍保留 frozen_at', () => {
  const data = storedSnapshot(cwd, frozenView.body.id).scope.data
  // 键集本身就是契约：多出 frozen_at，指纹就会把「什么时候冻的」也算进条款。
  assert.deepEqual(Object.keys(data).sort(), [
    'acceptance_criteria', 'in_scope', 'out_of_scope_explicitly', 'scope_frozen_without_doc_approval', 'version',
  ])
  // 冻结时刻没丢：它挂在 data 之外，界面与门禁照样看得到。
  const frozen = JSON.parse(readFileSync(join(cwd, '.dsh-flowgate', 'scope.json'), 'utf8'))
  assert.equal(typeof frozen.frozen_at, 'string')
  assert.equal(frozenView.body.scope.frozenAt, frozen.frozen_at)
  // 这条流程没有接受缺口；一旦有，scope_risks.at 同样是落盘元数据，不进指纹。
  if (data.scope_risks) assert.equal('at' in data.scope_risks, false)
})

// AC-3 / FG-07：scope 外写入的拒绝回执须给出可直接复用的真实键。
function selectionKeyFromDenial(denied) {
  assert.equal(denied.kind, 'deny')
  const match = denied.reason.match(/selectionKey：("(?:[^"\\]|\\.)*")/u)
  assert.ok(match, denied.reason)
  return JSON.parse(match[1])
}

const outsideFile = 'src/api/middleware.ts'
const denyOut = await guard('write', { file_path: join(cwd, outsideFile), content: 'x' })
const outsideKey = selectionKeyFromDenial(denyOut)
const outsideStatus = await host.tool('flowgate_status', {})
const outsideView = await getState()
check('FG-07 S2 越界回执携带与 status 和工作台一致的可复制键', () => {
  assert.match(denyOut.reason, /不在冻结 scope 内/)
  assert.match(denyOut.reason, /middleware\.ts/)
  assert.ok(denyOut.reason.split('\n').includes(JSON.stringify({ files: [outsideKey] })))
  assert.match(denyOut.reason, /flowgate_files/)
  assert.match(denyOut.reason, /S2 工作台的「待补文件」.*点「补进 scope」/)
  assert.match(denyOut.reason, /回到需求分析调整 scope/)
  assert.equal(outsideStatus.stage, 'S2')
  assert.equal(outsideView.status, 200)
  assert.equal(outsideStatus.pendingFiles.find(({ path }) => path === outsideFile)?.selectionKey, outsideKey)
  assert.equal(outsideView.body.pendingFiles.find(({ path }) => path === outsideFile)?.selectionKey, outsideKey)
})
await checkAsync('FG-07 拒绝错误形状和未知键时给出可复制示例且保持待补队列', async () => {
  const args = { action: 'decline', files: [outsideKey] }
  const invalidShapes = [{ selectionKey: outsideKey }, [], [outsideKey, { selectionKey: outsideKey }]]
  for (const files of invalidShapes) {
    await assert.rejects(host.tool('flowgate_files', { ...args, files }), (error) => {
      assert.match(error.message, /files.*非空.*selectionKey.*字符串数组/u)
      const example = error.message.match(/例如\s*(\{[^{}]*"action"[^{}]*\})/u)
      assert.ok(example, error.message)
      assert.deepEqual(JSON.parse(example[1]), args)
      return true
    })
  }
  const unknownKey = 'src/api/not-queued.ts'
  await assert.rejects(host.tool('flowgate_files', { ...args, files: [outsideKey, unknownKey] }), (error) => {
    assert.match(error.message, /只能选择待补清单里已有的 selectionKey/u)
    assert.match(error.message, /flowgate_status\.pendingFiles/u)
    const selectable = error.message.match(/当前可选 selectionKey：\s*(\[[^\n]*?\])/u)
    assert.ok(selectable, error.message)
    assert.deepEqual(JSON.parse(selectable[1]), outsideStatus.pendingFiles.map(({ selectionKey }) => selectionKey))
    return true
  })
  assert.deepEqual((await host.tool('flowgate_status', {})).pendingFiles, outsideStatus.pendingFiles)
})
await checkAsync('FG-07 可直接用拒绝回执中的键执行 decline', async () => {
  const result = await host.tool('flowgate_files', { action: 'decline', files: [outsideKey] })
  assert.equal(result.changed, true, JSON.stringify(result))
  assert.deepEqual(result.files, [outsideFile])
  const view = await getState()
  assert.ok(view.body.pendingFiles.every(({ selectionKey }) => selectionKey !== outsideKey))
  assert.equal(view.body.declinedFiles.find(({ path }) => path === outsideFile)?.selectionKey, outsideKey)
})
const allowIn = await guard('edit', { file_path: join(cwd, 'src/auth/session.ts'), old_string: 'a', new_string: 'b' })
check('scope 内 edit 放行', () => assert.equal(allowIn.kind, 'allow'))
// 变更性 shell 无法逐条核对 scope，S2 也必须拒绝——放行等于给 scope 边界开后门。
const denyShell = await guard('bash', { command: 'git checkout -- src/api/middleware.ts' })
check('变更性 shell 在 S2 被拒，并指向 scope 清单与待补决定', () => {
  assert.equal(denyShell.kind, 'deny')
  assert.match(denyShell.reason, /已批准的 scope\.commands/)
  // 唯一通道是 S1 批准过的 scope 清单，界面上没有别的授权开关。
  assert.match(denyShell.reason, /变更性命令只有一条通道/)
  // 补清单不再是「点一下就把这条加进去」：命令先进待补队列，由用户在门禁上二选一。
  assert.match(denyShell.reason, /已记进待补清单/)
  assert.match(denyShell.reason, /请停止重试/)
})
const deniedView = await getState()
check('被拒命令进待补队列，供门禁二选一', () => {
  const pending = deniedView.body.pendingCommands
  assert.ok(Array.isArray(pending), 'pendingCommands 应为数组')
  const entry = pending.find((one) => one.command === 'git checkout -- src/api/middleware.ts')
  assert.ok(entry, '被拒的命令应进待补队列')
  assert.equal(entry.stage, 'S2')
  // 单值字段已退场：一个「最近一条」装不下开发期间连拒的多条命令。
  assert.equal('deniedCommand' in deniedView.body, false)
  assert.equal('shellGrant' in deniedView.body, false)
})
const denyShellOps = await guard('ops_bash', { command: 'rm -rf src/api' })
check('ops_bash 这类别名 shell 同样被拦（不同 profile 装的 shell 插件不同）', () => {
  assert.equal(denyShellOps.kind, 'deny')
  assert.match(denyShellOps.reason, /已批准的 scope\.commands/)
})
const denyShell2 = await guard('bash', { command: 'echo hello' })
check('只读 shell 放行', () => assert.equal(denyShell2.kind, 'allow'))
const allowGitDiff = await guard('ops_bash', { command: 'git diff --stat' })
check('ops_bash 的只读命令放行', () => assert.equal(allowGitDiff.kind, 'allow'))

// scope 清单里没有 npm run build：S2 照样拒绝，且没有任何勾选能绕过它。
const unlistedBuild = await guard('bash', { command: 'npm run build' })
const unlistedView = await getState()
check('清单外的构建命令被拒，没有可勾选的授权通道', () => {
  assert.equal(unlistedBuild.kind, 'deny')
  assert.match(unlistedBuild.reason, /已批准的 scope\.commands/)
  assert.ok(unlistedView.body.pendingCommands.some((one) => one.command === 'npm run build'))
  assert.equal('shellGrant' in unlistedView.body, false)
})
// 解释器内联执行始终拒绝：那等价于任意代码执行，与清单无关。
const stillEscape = await guard('bash', { command: 'node -e "require(\'fs\').writeFileSync(\'x\',\'y\')"' })
check('解释器内联执行始终被拒绝', () => {
  assert.equal(stillEscape.kind, 'deny')
  assert.match(stillEscape.reason, /任意代码/)
})

// 只读白名单本身也有边界：多行命令、能写文件的选项、会改 refs 的子命令。
const denyMultiline = await guard('bash', { command: 'pwd\nrm -rf src' })
check('多行 shell 不能借只读前缀夹带变更命令', () => {
  assert.equal(denyMultiline.kind, 'deny')
})
const denyOutput = await guard('bash', { command: 'git diff --output=evil.patch' })
check('git 的 --output 选项被拒绝（它能把内容写进任意文件）', () => {
  assert.equal(denyOutput.kind, 'deny')
  assert.match(denyOutput.reason, /写盘或执行任意代码/)
})
const denyBranch = await guard('bash', { command: 'git branch feature-x' })
check('git branch 建分支被拒绝（会写 .git/refs）', () => {
  assert.equal(denyBranch.kind, 'deny')
})
const allowBranchList = await guard('bash', { command: 'git branch --list' })
check('git branch --list 放行', () => assert.equal(allowBranchList.kind, 'allow'))

// run_code 是 PTC：程序里能直接 import node:fs 写盘，pre-execute 看不到。
const denyNodeIo = await guard('run_code', { code: "await import('node:fs')" })
check('run_code 里直接用 Node IO 被拒绝', () => {
  assert.equal(denyNodeIo.kind, 'deny')
  assert.match(denyNodeIo.reason, /仅允许/)
})
const denyMultiWrite = await guard('run_code', {
  code: "const r = await tools.ops_remove({ path: 'src/api/middleware.ts', expectedRevision: 'x' })\nreturn r",
})
check('run_code 多语句里夹带写工具被拒绝', () => {
  assert.equal(denyMultiWrite.kind, 'deny')
  assert.match(denyMultiWrite.reason, /仅允许/)
})
const denyBracket = await guard('run_code', { code: "return await tools['ops_remove']({ path: 'src/api/middleware.ts' })" })
check('run_code 用括号访问工具名同样被拒绝', () => {
  assert.equal(denyBracket.kind, 'deny')
})
const denySingleWrite = await guard('run_code', {
  code: 'return await tools.write({"file_path":"src/api/middleware.ts","content":"x"})',
})
check('run_code 单次调用写工具仍按 scope 判定', () => {
  assert.equal(denySingleWrite.kind, 'deny')
  assert.match(denySingleWrite.reason, /不在冻结 scope 内/)
})
const allowReadOnly = await guard('run_code', {
  code: 'return await Promise.all([tools.ops_grep({"pattern":"x","path":"src"}), tools.ops_stat({"path":"package.json"})])',
})
check('run_code 里组合只读工具照常放行', () => assert.equal(allowReadOnly.kind, 'allow'))

// batching-guidance 这类插件要求在程序第一行写 `// plan: …`。单调用前面带注释时
// 仍要能解析出参数：解析失败会退化成「提到工具名就拒绝」，Agent 按报错提示改成
// 单调用也永远过不去，提示与行为自相矛盾（实机踩到）。
{
  const annotatedRead = await guard('run_code', {
    code: '// plan: 读 package.json\nreturn await tools.ops_stat({"path":"package.json"})',
  })
  const annotatedWrite = await guard('run_code', {
    code: '// plan: 写文件\nreturn await tools.write({"file_path":"src/api/middleware.ts","content":"x"})',
  })
  check('单次调用带前置注释仍能解析参数并按 scope 判定', () => {
    assert.equal(annotatedRead.kind, 'allow', JSON.stringify(annotatedRead))
    assert.equal(annotatedWrite.kind, 'deny')
    // 解析成功才会走到 scope 判定；解析失败会报「多语句程序无法静态取出参数」。
    assert.match(annotatedWrite.reason, /S1|需求分析/)
    assert.doesNotMatch(annotatedWrite.reason, /多语句程序/)
  })
}

// 命令文本与文件路径都在字符串里：`rmdir` / `unlink` 这些词出现在 shell 命令或路径里
// 不代表程序在直接用 Node IO。扫原文会把一条正常的清理命令整条拒掉。
{
  const cleanUp = await guard('run_code', {
    code: 'return await tools.ops_bash({"command":"rmdir .tmp-x","description":"清理临时目录"})',
  })
  const readPath = await guard('run_code', {
    code: 'return await tools.ops_read_files({"files":[{"path":"docs/unlink-notes.md"}]})',
  })
  // 注释里写说明文字同样不该被当成 IO：`// 清理 rmdir 残留` 只是注释。
  const commentOnly = await guard('run_code', {
    code: '// 用 rmdir 清理临时目录，别再 unlink 单文件\nreturn await tools.ops_bash({"command":"pwd","description":"看目录"})',
  })
  const blockComment = await guard('run_code', {
    code: '/* rmdir / unlink / writeFile 都只是注释 */\nreturn await tools.ops_stat({"path":"package.json"})',
  })
  check('run_code 不把字符串与注释里的 rmdir / unlink 当成 Node IO', () => {
    assert.equal(cleanUp.kind, 'deny')
    assert.doesNotMatch(cleanUp.reason, /仅允许/)
    assert.equal(readPath.kind, 'allow', JSON.stringify(readPath))
    assert.equal(commentOnly.kind, 'allow', JSON.stringify(commentOnly))
    assert.equal(blockComment.kind, 'allow', JSON.stringify(blockComment))
  })
  // 真正的 IO 痕迹在字面量之外，剥字符串不能把它一起放过。
  const realIo = await guard('run_code', {
    code: 'const fs = await import("node:fs")\nfs.writeFileSync("x", "y")\nreturn 1',
  })
  const hiddenIo = await guard('run_code', {
    code: 'const name = "node:" + "fs"\nconst m = await import(name)\nreturn m',
  })
  check('非转发程序一律拒绝', () => {
    assert.equal(realIo.kind, 'deny')
    assert.equal(hiddenIo.kind, 'deny')
  })
}

// 放行按阶段判定：只有 S2 / S4 认 scope 清单，S1 与 S3 一律只接受只读命令（AC4）。
check('G07 执行目录参数保留空流程与结束流程的放行契约', () => {
  for (const flow of [null, undefined, { finished: true }]) {
    assert.equal(scopeDenial(flow, 'write', { file_path: 'ordinary.js' }), null)
  }
})

// scope 未冻结分支：直接构造 flow 验证守卫文案。
check('scope 未冻结时 S2 写操作返回「scope 未冻结」', () => {
  const flow = { cwd, finished: false, stage: 'S2', scope: { frozen: false, data: null } }
  const reason = scopeDenial(flow, 'write', { file_path: join(cwd, 'src/auth/session.ts') })
  assert.match(String(reason), /scope 尚未冻结/)
})

// S2 出口门禁：完成开发 → 变更摘要作为凭据。
const devPending = gateRound('flowgate_gate', { summary: '实现了过期检测' }, { decision: 'pass' })
const devResult = await devPending
// AC-5：门禁通过后直接给出下一阶段动作，措辞里不能只有「进入 S3」。
check('S2 完成开发后进入 S3', () => {
  assert.equal(devResult.next, 'S3')
  assert.match(devResult.message, /现在直接开始 S3/)
  assert.match(devResult.message, /不要在阶段交界处停下/)
})
const afterDev = await getState()
check('AC1 离开 S2 进入 S3 后视图不再有任何授权字段', () => {
  assert.equal(afterDev.body.stage, 'S3')
  assert.equal('shellGrant' in afterDev.body, false)
  assert.equal('writeGrants' in afterDev.body, false)
})
// AC4：阶段闸门在前——评审阶段不能跑变更性命令，哪怕清单里写了。
const s3ShellAfterAdvance = await guard('bash', { command: 'npm run build' })
check('AC4 S3 阶段仍拒绝变更性 shell', () => {
  assert.equal(s3ShellAfterAdvance.kind, 'deny')
  assert.match(s3ShellAfterAdvance.reason, /只允许只读 shell 命令/)
})
check('S2 记录变更摘要凭据', () => {
  assert.equal(afterDev.body.stages.find((s) => s.id === 'S2').status, 'passed')
  assert.ok(afterDev.body.devChanges.files.includes('src/auth/session.ts'))
  // 新文件在开发阶段很常见：porcelain 的 ?? 行必须进摘要，否则评审看不到新增文件。
  assert.ok(afterDev.body.devChanges.untracked.includes('src/auth/new-helper.ts'))
  assert.equal(afterDev.body.devChanges.added, 1)
  assert.equal(afterDev.body.devChanges.removed, 2)
})

// AC-6 / AC-7：评审阶段升档 + 评审发现问题 → 回退 S2。
seedReviewSource(cwd)
const reviewPending = runTool(
  'flowgate_review',
  {
    angles: [
      {
        id: 'correctness',
        name: '正确性',
        verdict: 'blocking',
        findings: [
          // 挂在已声明的验收标准上、且在 scope 文件内：这类发现才进重做清单。
          reviewFinding({ ac: 'AC-1', summary: '过期时间未考虑时区' }),
        ],
      },
    ],
  },
)
await tick()
const blockedReport = await getState()
const blockedPass = await postAction('gate', { decision: 'pass' })
const blockedSkip = await postAction('gate', { decision: 'skip' })
check('阻塞评审的普通通过和跳过均被拒绝', () => {
  assert.equal(blockedPass.status, 409)
  assert.equal(blockedSkip.status, 409)
  assert.equal(blockedReport.body.review.blocking, 1)
})
const acceptedRisk = await postAction('gate', { decision: 'accept-risk', reviewId: blockedReport.body.review.id, riskReason: '接受本轮时区缺陷风险' })
check('显式例外记录报告与接受原因', () => {
  assert.equal(acceptedRisk.status, 200)
  const stage = acceptedRisk.body.stages.find((s) => s.id === 'S3')
  assert.equal(stage.status, 'accepted_with_risk')
  const overrides = acceptedRisk.body.reviewOverrides
  assert.equal(overrides.by, 'risk')
  assert.equal(overrides.reviewId, blockedReport.body.review.id)
  assert.equal(overrides.reason, '接受本轮时区缺陷风险')
  assert.equal(overrides.blocking, 1)
  assert.deepEqual(overrides.blockingFindingIds, blockedReport.body.review.angles[0].findings.map(({ id }) => id))
  assert.deepEqual(stage.reviewOverrides, overrides)
  assert.deepEqual(acceptedRisk.body.review.overrides, overrides)
  assert.equal(stage.riskAcceptance.reason, overrides.reason)
  assert.equal(Object.hasOwn(stage.riskAcceptance, 'overriddenDropped'), false)
})
const reviewResult = await reviewPending
// AC-6：评审通过后要求立即开始 S4，不停在阶段交界处。
check('显式带风险继续后进入 S4 且不声称评审通过', () => {
  assert.equal(reviewResult.decision, 'accept-risk')
  assert.doesNotMatch(reviewResult.message, /^评审通过/)
  assert.equal(reviewResult.next, 'S4')
  assert.match(reviewResult.message, /现在直接开始 S4 测试/)
  assert.match(reviewResult.message, /不要在阶段交界处停下/)
})
check('评审报告结构化聚合', () => {
  assert.equal(reviewResult.blocking, 1)
})
// AC2：阶段推进不改变放行口径——S4 认的还是同一份 scope 清单，没有可继承的授权。
const s4InheritedState = await getState()
const s4InheritedShell = await guard('bash', { command: 'npm run build' })
check('AC2 进 S4 不继承任何授权，清单外命令照样被拒', () => {
  assert.equal(s4InheritedState.body.stage, 'S4')
  assert.equal('shellGrant' in s4InheritedState.body, false)
  assert.equal(s4InheritedShell.kind, 'deny')
})

// AC3：回退不产生也不残留任何授权字段。
const ac3Dir = await postAction('addDirection', {
  name: '回退授权口径',
  points: ['回退后仍能跑构建与测试'],
})
check('AC3 前置：追加方向不产生写授权', () => {
  assert.equal(ac3Dir.status, 200)
  assert.equal('writeGrants' in ac3Dir.body, false)
})

// 回退验证：S4 门禁点「退回开发修复」。
const s4Gate = runTool('flowgate_gate', {})
await tick()
const backToDev = await postAction('gate', { decision: 'back', to: 'S2', trigger: 'test' })
check('门禁可回退到 S2', () => {
  assert.equal(backToDev.status, 200)
  assert.equal(backToDev.body.stage, 'S2')
  assert.equal(backToDev.body.reviewOverrides, null)
  assert.equal(backToDev.body.stages.find(({ id }) => id === 'S3').reviewOverrides, null)
})
check('AC3 回退后视图仍无授权字段', () => {
  assert.equal('shellGrant' in backToDev.body, false)
  assert.equal('writeGrants' in backToDev.body, false)
})
await s4Gate

// AC7：界面文案与新语义一致，不能再声称「阶段推进就失效」。
{
  const clientSource = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  check('AC7 客户端不再提供任何命令授权开关', () => {
    assert.doesNotMatch(clientSource, /允许执行构建\/测试命令/)
    assert.doesNotMatch(clientSource, /授权只在当前阶段有效/)
    assert.doesNotMatch(clientSource, /阶段推进后需重新授权/)
    assert.match(clientSource, /scope 清单/)
  })
}

const devPending2 = gateRound('flowgate_gate', {}, { decision: 'pass' })
await devPending2
const reviewPending2 = runTool('flowgate_review', {
  angles: [
    {
      id: 'correctness',
      name: '正确性',
      verdict: 'blocking',
      findings: [reviewFinding({ severity: 'CRITICAL', ac: 'AC-2', summary: '缺少并发保护' })],
    },
  ],
})
await tick()
const strictReview = strictPresetAction((await getState()).body, 'reopen')
const unconfirmed = await postAction(strictReview.action, strictReview.payload, 'n15-blocking-unconfirmed')
assert.equal(unconfirmed.status, 409, JSON.stringify(unconfirmed.body))
assert.equal((await getState()).body.review.blocking, 1)
const upgraded = await postAction(strictReview.action, { ...strictReview.payload, confirmed: true }, 'n15-blocking-confirmed')
check('N15 S3 已交件升档回到 S1 并清除旧评审和范围', () => {
  assert.equal(upgraded.status, 200, JSON.stringify(upgraded.body))
  assert.equal(upgraded.body.preset, 'strict')
  assert.equal(upgraded.body.stage, 'S1')
  assert.equal(upgraded.body.review, null)
  assert.equal(upgraded.body.scope.frozen, false)
})
const reviewResult2 = await reviewPending2
check('N15 重开后评审工具收到 reopened 回执', () => {
  assert.equal(reviewResult2.decision, 'reopened')
  assert.equal(reviewResult2.next, 'S1')
})
check('升档后评审角度切换为 4 个', () => assert.equal(upgraded.body.angles.length, 4))
check('升档保留用户勾选的开发规则', () => assert.equal(upgraded.body.ruleIds.length, 5))

// 重新批准范围后继续开发、评审和测试。
const reopenedDoc = runTool('flowgate_doc', { html: '<p>重开后重新确认范围</p>', scope: scopeInput })
await tick()
assert.equal((await postAction('doc', { decision: 'approve' })).status, 200)
await reopenedDoc
const devPending3 = gateRound('flowgate_gate', {}, { decision: 'pass' })
await devPending3
const reviewPending3 = gateRound(
  'flowgate_review',
  {
    angles: [
      {
        id: 'security',
        name: '安全',
        verdict: 'pass',
        findings: [reviewFinding({ severity: 'MINOR', ac: 'AC-1', summary: '建议日志脱敏' })],
      },
    ],
  },
  { decision: 'pass' },
)
const zeroReviewResult = await reviewPending3
const zeroReportState = await getState()
check('零阻塞评审仍按普通通过落状态并写入评审通过事件', () => {
  assert.equal(zeroReviewResult.decision, 'pass')
  assert.equal(zeroReviewResult.next, 'S4')
  assert.match(zeroReviewResult.message, /^评审通过/)
  assert.equal(zeroReportState.body.review.blocking, 0)
  assert.equal(zeroReportState.body.stages.find((stage) => stage.id === 'S3').status, 'passed')
  const events = readEvents(cwd).events
  assert.ok(events.some((event) => event.type === 'gate.passed' && event.detail.stage === 'S3'))
})

// S4 要跑测试命令，入口仍然只有 scope 清单：清单里没有的命令照样拒绝。
const s4Shell = await guard('bash', { command: 'npm test' })
const s4Escape = await guard('bash', { command: 'node -e "process.exit(0)"' })
check('S4 清单外的测试命令被拒，只给待补队列', () => {
  assert.equal(s4Shell.kind, 'deny')
  assert.match(s4Shell.reason, /已记进待补清单/)
})
check('S4 解释器内联执行仍被拒绝', () => {
  assert.equal(s4Escape.kind, 'deny')
  assert.match(s4Escape.reason, /任意代码/)
})

// 写权限声明与授权已整体退场：测试方向只决定验证什么，不决定能执行什么。
const addDir = await postAction('addDirection', {
  name: '迁移回滚',
  points: ['迁移后回滚可恢复'],
  needsWrite: true,
})
check('追加测试方向不再带写权限声明', () => {
  assert.equal(addDir.status, 200)
  const dir = addDir.body.directions.find((d) => d.name === '迁移回滚')
  assert.equal('needsWrite' in dir, false, '方向对象不该再有 needsWrite')
  assert.equal('writeGranted' in dir, false, '方向对象不该再有 writeGranted')
})
const legacyGrant = await postAction('toggleWriteGrant', { id: 'smoke', enabled: true })
check('写权限授权操作已退场', () => {
  assert.equal(legacyGrant.status, 409)
  assert.match(legacyGrant.body.error, /未知操作/)
})
const legacyDeclare = await postAction('declareDirectionWrite', { id: 'smoke', enabled: true })
check('写权限声明操作已退场', () => {
  assert.equal(legacyDeclare.status, 409)
  assert.match(legacyDeclare.body.error, /未知操作/)
})
const dirView = await getState()
check('视图不再暴露任何写权限字段', () => {
  assert.equal('writeGrants' in dirView.body, false)
  assert.equal('directionWriteDeclared' in dirView.body, false)
  for (const dir of dirView.body.directions) {
    assert.equal('needsWrite' in dir, false)
    assert.equal('writeGranted' in dir, false)
  }
})

// 已登记的刷新入口默认拒绝，用户确认后只放行空对象参数。
const allowBefore = await guard('unlag_refresh', {})
check('未获确认的刷新入口默认被拒并指向豁免入口', () => {
  assert.equal(allowBefore.kind, 'deny')
  assert.match(allowBefore.reason, /只读豁免/)
})
const allowSet = await postAction('setToolAllowlist', { tools: ['unlag_refresh', 'unlag_refresh', '  '] })
check('只读豁免名单去重去空并写进视图', () => {
  assert.equal(allowSet.status, 200)
  assert.deepEqual(allowSet.body.toolAllowlist, ['unlag_refresh'])
})
const allowAfter = await guard('unlag_refresh', {})
check('声明后的刷新入口放行空对象参数', () => assert.equal(allowAfter.kind, 'allow'))
await checkAsync('已获豁免的刷新入口仍拒绝非空或非对象参数', async () => {
  for (const args of [{ option: true }, [], null, '']) {
    assert.equal((await guard('unlag_refresh', args)).kind, 'deny')
  }
})
for (const tools of [['write'], ['ops_bash'], ['run_code'], ['bad name'], ['future_reader'], ['UNLAG_REFRESH'], ['unlag_refresh', 'future_reader']]) {
  const denied = await postAction('setToolAllowlist', { tools })
  check('豁免名单不能声明 ' + tools[0], () => assert.equal(denied.status, 409))
}
const allowCleared = await postAction('setToolAllowlist', { tools: [] })
check('清空豁免名单后恢复默认拒绝', () => {
  assert.deepEqual(allowCleared.body.toolAllowlist, [])
})

function plannedTestResults(directions) {
  return directions.map(({ id, name, pointPlan }) => ({
    id, name, points: pointPlan.map(({ id }) => ({ id, result: 'pass' })),
  }))
}

const testPending = gateRound(
  'flowgate_test',
  {
    directions: plannedTestResults((await getState()).body.directions),
  },
  // 本夹具只验证授权回收；S4 已改方向规则，显式跳过而不伪造当前验收证据。
  // 跳过不再免检：缺口必须由用户显式接受，所以这里带上 acceptUncovered。
  { decision: 'skip', acceptUncovered: true },
)
const testResult = await testPending
check('S4 显式跳过后流程结束', () => assert.equal(testResult.next, 'done'))

// AC-8：审计流水完整、跳过计数正确。
const finalState = await getState()
const finalStatus = await host.tool('flowgate_status', {})
check('AC-8 流程结束且显式跳过 S4 的计数为 1', () => {
  assert.equal(finalState.body.finished, true)
  assert.equal(finalState.body.scope.frozen, false)
  assert.equal(finalStatus.scopeFrozen, false)
  assert.match(finalStatus.summary, /约束当前：已解除（流程已结项）/)
  assert.equal(finalState.body.skippedCount, 1)
})
check('结项时把证据写进流程状态并记录账本和 diff 摘要', () => {
  // 证据在流程状态里，所以从库里读：内存视图只给结项结论，不给整份证据正文。
  const stored = storedSnapshot(cwd, finalState.body.id)
  const evidence = stored?.terminalEvidence
  assert.ok(evidence, '结项必须留下证据')
  assert.equal(evidence.flowId, finalState.body.id)
  assert.equal(evidence.acceptance.source, 'closure')
  assert.equal(evidence.closure.overrides, null)
  assert.equal(evidence.review.blockingOverridden, 0)
  assert.deepEqual(evidence.acceptance.counts, finalState.body.acceptance.counts)
  assert.ok(Array.isArray(evidence.diff?.files))
  // G64：能确认工作目录的流程不写这一位，别把正常流程也标成没核验过。
  assert.equal(Object.hasOwn(evidence, 'rootUnverified'), false)
  // 证据与结项同一次事务：磁盘上那份也必须带着它，而不是只在内存里有。
  assert.deepEqual(storedSnapshot(cwd, finalState.body.id).terminalEvidence, evidence)
  // 旧的文件形态不再产生：结项不再往工作区写独立证据文件。
  assert.equal(existsSync(join(cwd, '.dsh-flowgate', 'evidence')), false)
})
// 证据随流程一起删（用户拍板），所以「清理前读出来」是唯一的留档途径——
// 这个工具就是那条途径，必须能读、能核验，也必须在读不到时说清为什么。
const evidenceRead = await host.tool('flowgate_evidence', {})
check('flowgate_evidence 读回结项证据并核验指纹', () => {
  assert.equal(evidenceRead.status, 'ok', evidenceRead.message)
  assert.equal(evidenceRead.verified, true)
  assert.equal(evidenceRead.flowId, finalState.body.id)
  assert.equal(evidenceRead.finished, true)
  assert.equal(evidenceRead.cancelled, false)
  assert.equal(evidenceRead.evidence.sha256, evidenceRead.sha256)
  assert.equal(evidenceRead.evidence.flowId, finalState.body.id)
  assert.match(evidenceRead.message, /指纹已核验/)
  assert.match(evidenceRead.message, /验收：共 \d+ 条/)
})
check('FG-05 跳过时以签收记录与证据为准', () => {
  assert.deepEqual(finalStatus.terminal, {
    kind: 'skipped', label: '跳过验收门禁', at: finalState.body.closure.at,
    counts: evidenceRead.acceptance.counts, pointCounts: evidenceRead.evidence.points.pointCounts,
  })
  assert.equal(finalStatus.terminal.kind, evidenceRead.terminal)
  assert.equal(finalStatus.terminal.kind, finalState.body.closure.kind)
})
const evidenceById = await host.tool('flowgate_evidence', { flowId: finalState.body.id })
check('flowgate_evidence 按 id 读：结项流程重启后不在内存里，仍然读得到', () => {
  assert.equal(evidenceById.status, 'ok', evidenceById.message)
  assert.equal(evidenceById.flowId, finalState.body.id)
  assert.equal(evidenceById.sha256, evidenceRead.sha256)
})
const evidenceMissing = await host.tool('flowgate_evidence', { flowId: 'f_not_here' })
check('flowgate_evidence 读不存在的流程：说清可能已被清理，不假装成功', () => {
  assert.equal(evidenceMissing.status, 'missing')
  assert.equal(evidenceMissing.verified, false)
  assert.match(evidenceMissing.message, /没有流程 f_not_here/)
  assert.match(evidenceMissing.message, /清理/)
})
check('AC6 流程结束后视图不再有授权字段', () => {
  assert.equal('shellGrant' in finalState.body, false)
  assert.equal('writeGrants' in finalState.body, false)
  // 待补命令与已拒命令都不该跟到流程结束后。
  assert.deepEqual(finalState.body.pendingCommands, [])
  assert.deepEqual(finalState.body.declinedCommands, [])
})
check('AC-8 SQLite 审计记录完整阶段事件', () => {
  const events = readEvents(cwd).events
  const types = new Set(events.map((e) => e.type))
  for (const required of ['flow.started', 'scope.frozen', 'gate.passed', 'review.submitted', 'flow.rollback', 'flow.finished']) {
    assert.ok(types.has(required), '缺少事件：' + required)
  }
})

// 结束后写操作恢复放行（流程结束不再守卫）。
const afterFinish = await guard('write', { file_path: join(cwd, 'anywhere.ts'), content: 'x' })
check('流程结束后守卫不再拦截', () => assert.equal(afterFinish.kind, 'allow'))

// R9（0.3.22）：对齐确认不能跳过。skip 以前与 approve 后果完全相同（scope 照样冻结、照样进 S2），
// 唯一差别是快照上少一句「这个范围被人看过」——那不算给用户选项，算替他删证据。
// 现在 doc 动作只收 approve / revise，这里钉住新契约：skip 被拒且门禁原地不动，然后照正常路径批准。
const started2 = await runTool('flowgate_start', { title: '第二个任务', preset: 'fast' })
check('新流程从 S1 开始', () => assert.equal(started2.stage, 'S1'))
const docPending2 = runTool('flowgate_doc', {
  html: '<!doctype html><html><body>没有跳过通道</body></html>',
  scope: { ...scopeInput, commands: [], files_expected_to_change: ['src/auth/session.ts'] },
})
await tick()
const skipDenied = await postAction('doc', { decision: 'skip' })
check('R9 对齐确认拒绝 skip，门禁与 scope 都没被动过', () => {
  assert.equal(skipDenied.status, 409)
  assert.match(skipDenied.body.error, /approve \/ revise/)
})
const approved2 = await postAction('doc', { decision: 'approve' })
const docResult2 = await docPending2
check('R9 改走批准后照常冻结 scope 并进入 S2', () => {
  assert.equal(approved2.status, 200)
  assert.equal(docResult2.frozen, true)
  assert.equal(docResult2.decision, 'approve')
  assert.equal(approved2.body.stage, 'S2')
  assert.equal(approved2.body.scope.frozen, true)
  assert.equal(approved2.body.scope.withoutDocApproval, false)
})
check('R9 S1 记为通过，跳过计数为 0', () => {
  assert.equal(approved2.body.stages.find((s) => s.id === 'S1').status, 'passed')
  assert.equal(approved2.body.skippedCount, 0)
})
const writeAfterApprove = await guard('write', { file_path: join(cwd, 'src/auth/session.ts'), content: 'x' })
check('批准后 S2 写操作放行', () => assert.equal(writeAfterApprove.kind, 'allow'))
check('批准路径写出的 without_doc_approval 是 false', () => {
  const frozen = JSON.parse(readFileSync(join(cwd, '.dsh-flowgate', 'scope.json'), 'utf8'))
  assert.equal(frozen.scope_frozen_without_doc_approval, false, 'R9：新流程不再产生 true')
})

// PRD 4.5：开发规则是结构化检查清单，用户可勾选，也可追加自定义规则。
const rulesState = await getState()
check('PRD 4.5 开发规则默认启用全部内置规则', () => {
  assert.equal(rulesState.body.rules.length, 5)
  assert.equal(rulesState.body.ruleCatalog.length, 5)
  assert.ok(rulesState.body.ruleIds.includes('scope-only'))
})

const statusS2 = await runTool('flowgate_status', {})
check('PRD 4.5 S2 的 status 给出逐条检查清单', () => {
  assert.match(statusS2.summary, /开发规则检查清单/)
  assert.match(statusS2.summary, /只改 scope 内的文件/)
})
check('FG-08 状态摘要首屏依次给出版本、阶段、等待、下一步与待决项', () => {
  const lines = statusS2.summary.split('\n')
  assert.deepEqual(lines.slice(0, 5).map((line) => line.split('：', 1)[0]),
    ['运行版本', '阶段', '在等', '下一步', '待决'])
  assert.match(lines[1], /S2.*门禁/)
  assert.match(lines[3], /flowgate_gate/)
  assert.doesNotMatch(statusS2.summary, /^健康：/mu)
  for (const key of ['loadProblems', 'auditFailures', 'wardFailures', 'staleDrafts']) {
    assert.equal(Object.hasOwn(statusS2, key), false, key)
    assert.equal(Object.hasOwn(statusS2.health, key), true, key)
  }
})
// G38：summary 首行必须是运行版本，Agent 第一眼就能看到验的是哪一版。
check('G38 有流程时 status 首行是运行版本', () => {
  assert.equal(statusS2.summary.split('\n')[0].startsWith('运行版本：'), true)
  assert.match(statusS2.summary.split('\n')[0], /host [a-f0-9]{8}（与磁盘一致）/)
  assert.match(statusS2.version, /^\d+\.\d+\.\d+$/)
  assert.match(statusS2.moduleRevision, /^[a-f0-9]{64}$/)
  assert.equal(statusS2.diskModuleRevision, statusS2.moduleRevision)
  assert.equal(statusS2.runtimeStatus, 'verified')
  assert.ok(['verified', 'mismatch', 'absent', 'unverified'].includes(statusS2.clientStatus))
  assert.ok(Array.isArray(statusS2.staleModules))
  // 常规 S2 返回值应与 schema 的常规字段集合相同。
  const schemaBoth = host.tools.get('flowgate_status').output.schema
  const optional = new Set(['candidates', 'testPlan', 'pointAudit', 'autoBlocked', 'reviewAdvisories', 'reviewOverrides', 'returnedReviewAdvisories', 'pausedAt', 'resumeHint', 'resumeAction', 'pauseReason', 'persistError', 'persistProblem', 'viaParent'])
  assert.deepEqual(Object.keys(statusS2).sort(), Object.keys(schemaBoth.properties).filter((key) => !optional.has(key)).sort())
})

const ruleOff = await postAction('toggleRule', { id: 'no-debug-leftovers', enabled: false })
check('PRD 4.5 取消勾选后规则从清单里移除', () => {
  assert.equal(ruleOff.status, 200)
  assert.equal(ruleOff.body.rules.length, 4)
  assert.ok(!ruleOff.body.ruleIds.includes('no-debug-leftovers'))
})

const ruleAdded = await postAction('addRule', { name: '日志用结构化字段', points: ['不拼字符串', '不带敏感值'] })
check('PRD 4.5 追加自定义规则后默认启用', () => {
  assert.equal(ruleAdded.status, 200)
  const rule = ruleAdded.body.ruleCatalog.find((item) => item.name === '日志用结构化字段')
  assert.ok(rule, '自定义规则没有进 catalog')
  assert.ok(ruleAdded.body.ruleIds.includes(rule.id))
  assert.deepEqual(rule.points, ['不拼字符串', '不带敏感值'])
})

const unknownRule = await postAction('toggleRule', { id: 'nope', enabled: true })
check('PRD 4.5 未知规则 id 被拒绝', () => assert.equal(unknownRule.status, 409))

// ---------------------------------------------------------------------------
// D4：升档只改执行深度，不改范围——回退深度由「发现落在哪」决定。
// ---------------------------------------------------------------------------

{
  // 用独立 session 起一条新流程，避免被上面的流程状态污染。
  const d4Session = 'sess-d4'
  const cwd = workspace(d4Session)
  const ctx4 = makeHost(cwd, d4Session)
  const state4 = await ctx4.request('/api/flowgate/state?sessionId=' + d4Session)
  assert.equal(state4.body.active, false)

  await ctx4.tool('flowgate_start', { title: 'D4 回退深度', preset: 'fast' })
  const doc4 = ctx4.tool('flowgate_doc', {
    html: '<html><body><p>D4</p></body></html>',
    recommendedPreset: 'fast',
    reason: '只验回退深度',
    scope: {
      commands: [], files_expected_to_change: ['src/auth/session.ts'],
      capabilities: ['会话过期检测'],
      out_of_scope_explicitly: ['OAuth'],
      acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
    },
  })
  await tick()
  await ctx4.request('/api/flowgate/action', { sessionId: d4Session, action: 'doc', payload: { decision: 'approve' } })
  await doc4

  const dev4 = ctx4.tool('flowgate_gate', {})
  await tick()
  await ctx4.request('/api/flowgate/action', { sessionId: d4Session, action: 'gate', payload: { decision: 'pass' } })
  await dev4

  // 发现落在 scope 之外：重做 S2 也修不了，只能回 S1 调 scope。
  // 这条发现要能进快照，证据就得对得上真实文件，所以先把它说的文件写出来。
  mkdirSync(join(cwd, 'src', 'config'), { recursive: true })
  writeFileSync(join(cwd, 'src', 'config', 'secrets.ts'), 'export const secret = process.env.API_KEY\nexport const rotated = () => secret\nexport const ttl = 60\n')
  const review4 = ctx4.tool('flowgate_review', {
    angles: [{
      id: 'correctness',
      name: '正确性',
      verdict: 'blocking',
      // 挂上了验收标准，但文件不在 scope 内：仍然不算阻塞项，且说明 scope 没划够。
      findings: [reviewFinding({ file: 'src/config/secrets.ts', line: 1, severity: 'CRITICAL', ac: 'AC-1', summary: '密钥硬编码', evidence: 'API_KEY' })],
    }],
  })
  await tick()
  const beforeUp4 = (await ctx4.request('/api/flowgate/state?sessionId=' + d4Session)).body
  const strict4 = strictPresetAction(beforeUp4, 'reopen')
  check('越界发现出现在重开前的评审视图', () => {
    assert.equal(beforeUp4.reviewOutsideScope.length, 1)
    assert.equal(beforeUp4.reviewOutsideScope[0].file, 'src/config/secrets.ts')
  })
  const up4 = await ctx4.request('/api/flowgate/action', { sessionId: d4Session, action: strict4.action,
    requestId: 'n15-outside-scope', payload: { ...strict4.payload, confirmed: true } })
  check('D4 确认切档后回 S1 重新规划越界发现', () => {
    assert.equal(up4.status, 200, JSON.stringify(up4.body))
    assert.equal(up4.body.stage, 'S1')
    assert.equal(up4.body.preset, 'strict')
  })
  const review4Result = await review4
  check('D4 重开 S1 后评审工具收到 reopened 回执', () => {
    assert.equal(review4Result.decision, 'reopened')
    assert.equal(review4Result.next, 'S1')
  })
  check('D4 回退 S1 后 scope 解冻，必须重新批准（不自动扩充）', () => {
    assert.equal(up4.body.scope.frozen, false)
    assert.deepEqual(up4.body.scope.files, [])
    assert.deepEqual(up4.body.scope.commands, [])
  })
  // 解冻的意义：用户改文档重新批准前，S2 的写操作不能被旧白名单放行。
  const afterRollback = await ctx4.guard('write', { file_path: join(cwd, 'src/auth/session.ts'), content: 'x' })
  check('D4 回退 S1 后写操作被拒（旧 scope 不再放行）', () => {
    assert.equal(afterRollback.kind, 'deny')
    assert.match(afterRollback.reason, /不能修改业务代码|scope 尚未冻结/)
  })
}

// ---------------------------------------------------------------------------
// 界面一键启动：客户端只带 sessionId，工作目录由宿主自己解析。
// ---------------------------------------------------------------------------

{
  // 上面的用例已经跑过，这里用独立 session 起一条新流程。
  const uiCtx = makeHost(workspace('ui'), 'sess-ui')
  const started = await uiCtx.request('/api/flowgate/action', {
    sessionId: 'sess-ui',
    action: 'start',
    payload: { preset: 'fast' },
  })
  check('界面启动：不带标题也能开流程，标题回落默认值', () => {
    assert.equal(started.status, 200)
    assert.equal(started.body.active, true)
    assert.equal(started.body.stage, 'S1')
    assert.equal(started.body.title, '未命名任务')
    assert.equal(started.body.preset, 'fast')
  })
  const again = await uiCtx.request('/api/flowgate/action', {
    sessionId: 'sess-ui',
    action: 'start',
    payload: { title: '第二次点击', preset: 'strict' },
  })
  const unchanged = await uiCtx.request('/api/flowgate/state?sessionId=sess-ui')
  check('界面重复启动明确拒绝，原流程和档位保留', () => {
    assert.equal(again.status, 409)
    // 判据是「这个会话」有没有在跑，不是「这个目录」：同目录别的会话不挡这一条。
    assert.match(again.body.error, /当前会话已经有一条进行中的流程/)
    assert.equal(unchanged.body.id, started.body.id)
    assert.equal(unchanged.body.preset, 'fast')
  })
  // 用户什么都没写就点了输入框上方那个按钮：Agent 不能照着「需求分析」四个字
  // 自己编一个需求去分析，S1 第一步必须是问清目标。
  check('没填需求时唤醒消息要求 Agent 先问要做什么，不许自己开始分析', () => {
    assert.equal(uiCtx.delivered.length, 1)
    const text = uiCtx.delivered[0].message.content.map((block) => block.text).join('\n')
    assert.match(text, /没有填写需求描述/)
    assert.match(text, /只问一个问题/)
    assert.match(text, /这次要做什么/)
    assert.match(text, /不要自己假设目标/)
    // AC-2：问清目标之后仍是一路走完四阶段，不能停在 S1。
    assert.match(text, /问清楚目标后同样一路走完四阶段/)
    assert.match(text, /不要在阶段交界处/)
    assert.doesNotMatch(text, /需求原文：/)
  })
  // 需求描述：标题由第一行派生，原文进 brief，Agent 在 S1 直接读它提问。
  const briefCtx = makeHost(workspace('brief'), 'sess-brief')
  const withBrief = await briefCtx.request('/api/flowgate/action', {
    sessionId: 'sess-brief',
    action: 'start',
    payload: { brief: '# 会话过期返回 401，并给出重新认证入口。\n\n第二段补充说明。' },
  })
  check('界面启动带需求描述时标题从第一行派生', () => {
    assert.equal(withBrief.status, 200)
    assert.equal(withBrief.body.stage, 'S1')
    assert.equal(withBrief.body.preset, 'fast')
    assert.equal(withBrief.body.title, '会话过期返回 401，并给出重新认证入口')
    assert.equal(withBrief.body.brief, '# 会话过期返回 401，并给出重新认证入口。\n\n第二段补充说明。')
  })
  check('界面启动会把需求投递给 Agent，S1 不会停在原地等用户开口', () => {
    assert.equal(withBrief.body.nudge.ok, true)
    assert.equal(briefCtx.delivered.length, 1)
    const { sessionId: target, message } = briefCtx.delivered[0]
    assert.equal(target, 'sess-brief')
    assert.equal(message.role, 'user')
    assert.equal(message.source.kind, 'user')
    const text = message.content.map((block) => block.text).join('\n')
    assert.match(text, /S1 需求分析/)
    assert.match(text, /会话过期返回 401/)
    assert.match(text, /flowgate_doc/)
    // AC-1：有需求原文时说明 S1 不是一次单独的需求分析，批准后继续 S2。
    assert.match(text, /这是同一条流程的 S1/)
    assert.match(text, /立刻继续 S2 开发/)
    assert.match(text, /不要在阶段交界处/)
  })
  // 宿主没返回 live agent 时不能吞掉启动：流程照建，只是界面提示用户去对话里说一句。
  const noAgent = await makeHost(workspace('no-agent'), 'sess-no-agent').request('/api/flowgate/action', {
    sessionId: 'sess-no-agent',
    action: 'start',
    payload: { brief: '宿主拿不到 Agent 时也要能开流程' },
  })
  check('拿不到 Agent 时启动照常成功，视图里标记唤醒失败', () => {
    assert.equal(noAgent.status, 200)
    assert.equal(noAgent.body.active, true)
    assert.equal(noAgent.body.nudge.ok, false)
    assert.ok(noAgent.body.nudge.reason.length > 0)
  })
  // 已有流程即使唤醒失败，也需明确拒绝重复启动。
  const lateCtx = makeHost(workspace('late-agent'), 'sess-late-agent')
  const lateFirst = await lateCtx.request('/api/flowgate/action', {
    sessionId: 'sess-late-agent',
    action: 'start',
    payload: { brief: '第一次拿不到 Agent' },
  })
  const lateSecond = await lateCtx.request('/api/flowgate/action', {
    sessionId: 'sess-late-agent',
    action: 'start',
    payload: { brief: '第一次拿不到 Agent' },
  })
  check('唤醒失败后仍拒绝重复启动，不重复投递消息', () => {
    assert.equal(lateFirst.body.nudge.ok, false)
    assert.equal(lateSecond.status, 409)
    assert.match(lateSecond.body.error, /先结束或放弃/)
    assert.equal(lateCtx.delivered.length, 0)
  })
  const briefStatus = await briefCtx.tool('flowgate_status', {})
  check('FG-08 需求原文逐字保留在结构化字段，摘要只展示标题', () => {
    assert.equal(briefStatus.preset, 'fast')
    assert.deepEqual(briefStatus.brief, { title: withBrief.body.title, text: withBrief.body.brief })
    assert.ok(briefStatus.summary.includes(withBrief.body.title))
    assert.ok(!briefStatus.summary.includes(withBrief.body.brief))
  })
  const longTitle = await makeHost(workspace('brief-long'), 'sess-brief-long').request('/api/flowgate/action', {
    sessionId: 'sess-brief-long',
    action: 'start',
    payload: { brief: '一'.repeat(60) },
  })
  check('过长的需求第一行按 24 字截断成标题', () => {
    assert.equal(longTitle.body.title, '一'.repeat(24))
  })
  const rewritten = await makeHost(workspace('brief-rewritten'), 'sess-brief-rewritten').request('/api/flowgate/action', {
    sessionId: 'sess-brief-rewritten',
    action: 'start',
    payload: { title: '模型改写的标题', brief: '  原文不许动：路径 src/a.js 与 123\n第二行  ' },
  })
  check('标题被改写时需求原文逐字保留，快照里没有第二份需求文本', () => {
    assert.equal(rewritten.body.title, '模型改写的标题')
    assert.equal(rewritten.body.brief, '  原文不许动：路径 src/a.js 与 123\n第二行  ')
    assert.equal('summary' in rewritten.body, false)
  })
  const noCwd = await uiCtx.request('/api/flowgate/action', {
    sessionId: 'sess-no-cwd',
    action: 'start',
    payload: {},
  })
  check('界面启动：拿不到工作目录时给出可执行的提示', () => {
    assert.equal(noCwd.status, 409)
    assert.match(noCwd.body.error, /无法确定当前会话的工作目录/)
    assert.match(noCwd.body.error, /flowgate_start/)
  })
}

// 工具的 title 不再必填，Agent 省略它也能启动。
{
  const toolCtx = makeHost(workspace('ui-tool'), 'sess-ui-tool')
  const viaTool = await toolCtx.tool('flowgate_start', {})
  check('工具启动：title 可以省略', () => {
    assert.equal(viaTool.stage, 'S1')
    assert.equal(viaTool.preset, 'fast')
  })
}

// ---------------------------------------------------------------------------
// D1 兜底采集：有些 profile 没有宿主 shell 服务（例如 dsh-ops 退掉了 shell 行），
// 这时必须改用 child_process 直接跑 git，不能把变更摘要丢成空。
// ---------------------------------------------------------------------------
{
  // 受限沙箱会禁止管道 stdio 的 spawn（EPERM），捕获一律走文件描述符，探到的才是真结论。
  // 真找不到 git 时构造不出真实仓库，跳过这段而不是中断整套测试。
  const probe = captureSync('git', ['--version'], { windowsHide: true, timeout: 5000 })
  let skipReason
  if (probe.error) {
    if (!['ENOENT', 'EACCES', 'EPERM'].includes(probe.error.code)) throw probe.error
    skipReason = '宿主无 shell 时的 Git 子进程用例未执行：Git 不可用（' + probe.error.code + '）'
  } else if (probe.status !== 0) {
    skipReason = '宿主无 shell 时的 Git 子进程用例未执行：git --version 退出码 ' + probe.status
  }
  if (skipReason) {
    console.log('FLOWGATE_TEST_SKIP ' + JSON.stringify({ reason: skipReason }))
  } else {
  const repo = mkdtempSync(join(tmpdir(), 'flowgate-repo-'))
  const git = (args) => {
    const result = captureSync('git', args, { cwd: repo, windowsHide: true })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error('git ' + args.join(' ') + ' 失败：' + result.stderr)
    return result.stdout
  }
  git(['init', '-q'])
  git(['config', 'user.email', 'test@example.com'])
  git(['config', 'user.name', 'test'])
  git(['config', 'commit.gpgsign', 'false'])
  writeFileSync(join(repo, 'a.txt'), 'one\n')
  writeFileSync(join(repo, '范围内.txt'), 'before\n')
  writeFileSync(join(repo, '.gitignore'), '/.dsh-flowgate/\n')
  git(['add', '.'])
  git(['commit', '-q', '-m', 'init'])
  writeFileSync(join(repo, 'a.txt'), 'one\ntwo\nthree\n')
  writeFileSync(join(repo, '开工前草稿.md'), 'preexisting\n')
  // 文件系统与流程时间戳必须落在不同毫秒。
  await new Promise((resolve) => setTimeout(resolve, 20))
  writeFileSync(join(repo, '范围内.txt'), 'after\n')

  const noShellCtx = makeHost(repo, 'sess-noshell', { noShell: true })
  await noShellCtx.tool('flowgate_start', { title: '兜底采集', preset: 'fast' })
  const docNoShell = noShellCtx.tool('flowgate_doc', {
    html: '<!doctype html><html><body><h1>兜底采集</h1></body></html>',
    scope: {
      commands: [], files_expected_to_change: ['a.txt', '范围内.txt'],
      capabilities: ['改 a.txt'],
      out_of_scope_explicitly: [],
      acceptance_criteria: [{ id: 'AC-1', when: '改完', then: '能采到变更', verification: { method: 'manual', procedure: '改动范围内的样例文件并查看变更摘要' } }],
    },
  })
  await tick()
  await noShellCtx.request('/api/flowgate/action', { sessionId: 'sess-noshell', action: 'doc', payload: { decision: 'approve' } })
  await docNoShell
  writeFileSync(join(repo, 'b.txt'), 'new\nsecond line\n')

  const gateNoShell = noShellCtx.tool('flowgate_gate', {
    summary: '改完了 a.txt',
    fileIntents: [{ path: './a.txt', intent: '补上第二、三行' }],
  })
  // 等真实 Git 采集完成、门禁注册后再模拟点击。
  const deadline = performance.now() + 15_000
  for (;;) {
    const state = await noShellCtx.request('/api/flowgate/state?sessionId=sess-noshell')
    assert.equal(state.status, 200, JSON.stringify(state.body))
    if (state.body.waitingKind === 'gate') break
    assert.ok(performance.now() < deadline, '15 秒内未观察到开发门禁就绪')
    await tick()
  }
  const gateReply = await noShellCtx.request('/api/flowgate/action', { sessionId: 'sess-noshell', action: 'gate', payload: { decision: 'pass' } })
  assert.equal(gateReply.status, 200, JSON.stringify(gateReply.body))
  const gateResult = await gateNoShell
  check('没有 shell 服务时改用 child_process 采集变更摘要', () => {
    assert.equal(gateReply.status, 200, JSON.stringify(gateReply.body))
    assert.equal(gateResult.decision, 'pass')
    const changes = gateReply.body.devChanges
    assert.ok(changes, '门禁后应留下变更摘要')
    assert.equal(changes.via, 'child_process')
    assert.equal(changes.error, undefined)
    assert.ok(changes.files.includes('a.txt'), '应包含已跟踪的修改')
    assert.ok(changes.files.includes('b.txt'), '应包含未跟踪的新文件')
    assert.ok(changes.untracked.includes('b.txt'))
    assert.deepEqual(changes.reconcile.preexisting, ['开工前草稿.md'])
    assert.ok(!changes.files.includes('开工前草稿.md'))
    assert.equal(changes.added, 3)
  })
  check('S2 工作台逐文件显示声明、冻结顺序和范围外新增行数', () => {
    assert.deepEqual(gateReply.body.devChanges.rows, [
      { path: 'b.txt', intent: '未声明', added: 2, removed: 0, isNew: true, inScope: false },
      { path: 'a.txt', intent: '补上第二、三行', added: 2, removed: 0, isNew: false, inScope: true },
      { path: '范围内.txt', intent: '冻结范围第 2 项', added: 1, removed: 1, isNew: false, inScope: true },
    ])
    assert.deepEqual(gateReply.body.devChanges.hunks.map(({ file, intent }) => [file, intent]), [
      ['a.txt', '补上第二、三行'], ['范围内.txt', '冻结范围第 2 项'], ['b.txt', '未声明'],
    ])
  })
  rmSync(repo, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 采集解析：git 的报错文本不能变成「改动文件」。非仓库目录下 stderr 会被
// 某些 shell 实现混进 stdout，逐行解析时 "fatal: not a git repository" 的
// 前两个字符 'fa' 看起来正好像一个 porcelain 状态码。
// ---------------------------------------------------------------------------
{
  check('采集解析：非仓库的报错文本不会被当成改动文件', () => {
    const parsed = parseChanges('fatal: not a git repository (or any of the parent directories): .git\n', 'now')
    assert.deepEqual(parsed.files, [])
    assert.deepEqual(parsed.tracked, [])
    assert.deepEqual(parsed.untracked, [])
    assert.match(String(parsed.error), /变更摘要可能不完整/)
  })

  check('采集解析：正常输出照旧解析并统计行数', () => {
    const parsed = parseChanges(' M src/a.ts\n?? src/b.ts\n---numstat---\n3\t1\tsrc/a.ts\n', 'now')
    assert.deepEqual(parsed.tracked, ['src/a.ts'])
    assert.deepEqual(parsed.untracked, ['src/b.ts'])
    assert.deepEqual(parsed.files, ['src/a.ts', 'src/b.ts'])
    assert.equal(parsed.added, 3)
    assert.equal(parsed.removed, 1)
    assert.equal(parsed.error, undefined)
  })
}
// ---------------------------------------------------------------------------
// 取消：用户放弃流程时必须把流程判死、解冻 scope，并唤醒挂起的门禁工具。
// 否则 Agent 的工具会一直等到超时，用户看到的是「点了没反应」。
// ---------------------------------------------------------------------------

{
  const cwd = workspace('sess-cancel')
  const cx = makeHost(cwd, 'sess-cancel')
  await cx.tool('flowgate_start', { title: '取消演示', preset: 'fast' })

  // 对齐确认门禁挂起时放弃：工具要立刻返回 cancelled，而不是等到超时。
  const pendingDoc = cx.tool('flowgate_doc', {
    html: '<html><body><p>取消</p></body></html>',
    scope: {
      commands: [], files_expected_to_change: ['src/a.ts'],
      capabilities: ['改 a.ts'],
      out_of_scope_explicitly: [],
      acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
    },
  })
  await tick()
  const cancelReply = await cx.request('/api/flowgate/action', {
    sessionId: 'sess-cancel',
    action: 'cancel',
    payload: { reason: '这个需求先不做了' },
  })
  const docResult = await pendingDoc
  check('取消会唤醒挂起的文档门禁，工具返回 cancelled', () => {
    assert.equal(cancelReply.status, 200, JSON.stringify(cancelReply.body))
    assert.equal(docResult.decision, 'cancelled')
    assert.equal(docResult.frozen, false)
    assert.match(docResult.message, /放弃/)
  })
  check('取消后流程标记为已放弃，scope 解冻', () => {
    const v = cancelReply.body
    assert.equal(v.finished, true)
    assert.equal(v.cancelled, true)
    assert.equal(v.cancelReason, '这个需求先不做了')
    assert.ok(v.cancelledAt, '应记录放弃时间')
    assert.equal(v.scope.frozen, false)
    // 本用例的文档还挂在门禁上、scope 从未冻结，所以 data 本来就是 null：
    // 这行不证明「放弃保留 scope」，那份证据在下面 AC6 的已冻结用例里。
    assert.deepEqual(v.scope.files, [])
    assert.deepEqual(v.scope.commands, [])
    assert.equal(v.acceptance.counts.total, 0)
  })
  const afterCancel = await cx.guard('write', { file_path: join(cwd, 'src/a.ts'), content: 'x' })
  check('取消后写操作不再被 scope 拦截', () => assert.equal(afterCancel.kind, 'allow'))

  const twice = await cx.tool('flowgate_cancel', {})
  check('流程已结束后再放弃工具返回「不需要」而不是报错', () => {
    assert.equal(twice.cancelled, false)
    assert.match(twice.message, /已经结束/)
  })
  const again = await cx.request('/api/flowgate/action', { sessionId: 'sess-cancel', action: 'cancel', payload: {} })
  check('已结束流程再发 cancel 动作返回 409', () => {
    assert.equal(again.status, 409)
    assert.match(again.body.error, /已经结束/)
  })

  // 用户点了「结束」，Agent 却不知道：修复前它还能继续追问、继续提交文档，
  // 用户就会看到「明明结束了，对话框里还在问我问题」。
  let askError = null
  try {
    await cx.tool('flowgate_ask', { question: '还要继续吗？', options: [{ label: '要', tradeoff: '继续做' }, { label: '不要', tradeoff: '收工' }] })
  } catch (err) {
    askError = err
  }
  check('放弃后追问工具直接报错，不再挂起等用户回答', () => {
    assert.ok(askError, '应抛错')
    assert.match(String(askError.message), /放弃/)
    assert.match(String(askError.message), /重新启动/)
  })
  let docError = null
  try {
    await cx.tool('flowgate_doc', {
      html: '<html><body><p>作废</p></body></html>',
      scope: {
        commands: [], files_expected_to_change: ['src/a.ts'],
        capabilities: ['改 a.ts'],
        out_of_scope_explicitly: [],
        acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
      },
    })
  } catch (err) {
    docError = err
  }
  check('放弃后文档提交也被拒绝，流程不会自己复活', () => {
    assert.ok(docError, '应抛错')
    assert.match(String(docError.message), /放弃/)
  })
  const deadView = await cx.request('/api/flowgate/state?sessionId=sess-cancel')
  check('放弃后视图不再残留作废的追问卡片', () => {
    assert.equal(deadView.body.finished, true)
    assert.equal(deadView.body.grill.pending, null)
    assert.equal(deadView.body.doc.pending, false)
  })
  // 文档要留着给人看，但不能再被批准：放弃是终态，不能靠点按钮复活。
  check('放弃后文档仍可查看，只是不再待批准', () => {
    assert.ok(deadView.body.doc.html, '已提交的文档应保留给用户查看')
    assert.equal(deadView.body.doc.decision, null)
  })
  const approveAfterCancel = await cx.request('/api/flowgate/action', {
    sessionId: 'sess-cancel',
    action: 'doc',
    payload: { decision: 'approve' },
  })
  check('放弃后批准对齐确认被拒', () => {
    assert.equal(approveAfterCancel.status, 409)
    assert.match(approveAfterCancel.body.error, /放弃/)
  })

  // 放弃后必须能重开，并且新流程不带着上一轮的 scope 白名单。
  const restarted = await cx.request('/api/flowgate/action', {
    sessionId: 'sess-cancel',
    action: 'start',
    payload: { title: '再来一次' },
  })
  check('放弃后可以重新启动一条干净的新流程', () => {
    assert.equal(restarted.status, 200)
    assert.equal(restarted.body.active, true)
    assert.equal(restarted.body.cancelled, false)
    assert.equal(restarted.body.title, '再来一次')
    assert.equal(restarted.body.scope.frozen, false)
  })
}

// 开发阶段门禁挂起时放弃：gate 工具返回 cancelled，阶段不再推进。
{
  const cwd = workspace('sess-cancel-gate')
  const gx = makeHost(cwd, 'sess-cancel-gate')
  await gx.tool('flowgate_start', { title: '取消开发门禁', preset: 'fast' })
  const docGate = gx.tool('flowgate_doc', {
    html: '<html><body><p>取消</p></body></html>',
    scope: {
      commands: [], files_expected_to_change: ['src/a.ts'],
      capabilities: ['改 a.ts'],
      out_of_scope_explicitly: [],
      acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
    },
  })
  await tick()
  await gx.request('/api/flowgate/action', { sessionId: 'sess-cancel-gate', action: 'doc', payload: { decision: 'approve' } })
  await docGate

  const pendingGate = gx.tool('flowgate_gate', { summary: '改完了' })
  await tick()
  await gx.request('/api/flowgate/action', { sessionId: 'sess-cancel-gate', action: 'cancel', payload: { reason: '不想做了' } })
  const gateResult = await pendingGate
  check('取消会唤醒挂起的开发门禁，gate 返回 cancelled 且停在原地', () => {
    assert.equal(gateResult.decision, 'cancelled')
    assert.equal(gateResult.next, 'cancelled')
    assert.equal(gateResult.stage, 'S2')
    assert.match(gateResult.message, /放弃/)
  })
  const v = await gx.request('/api/flowgate/state?sessionId=sess-cancel-gate')
  const afterCancelStatus = await gx.tool('flowgate_status', {})
  const cancelEvidence = await gx.tool('flowgate_evidence', {})
  check('FG-05 放弃使用已归档时间及计数，测试报告不存在时省略要点计数', () => {
    assert.equal(cancelEvidence.verified, true)
    assert.deepEqual(afterCancelStatus.terminal, {
      kind: 'cancelled', label: '流程已放弃', at: cancelEvidence.evidence.terminal.at,
      counts: cancelEvidence.acceptance.counts,
    })
    assert.equal(afterCancelStatus.terminal.kind, cancelEvidence.terminal)
    assert.equal(v.body.cancelled, true)
  })
  check('取消后阶段不再推进，S2 作为结束阶段保留在 endedStage', () => {
    // R1：结束态 stage 为 null（不再自称进行中），真实停下的阶段留在 endedStage。
    assert.equal(v.body.stage, null)
    assert.equal(v.body.endedStage, 'S2')
    assert.equal(v.body.finished, true)
    assert.equal(v.body.cancelled, true)
    assert.equal(v.body.scope.frozen, false)
    assert.equal(afterCancelStatus.scopeFrozen, false)
    assert.match(afterCancelStatus.summary, /约束当前：已解除（流程已放弃）/)
  })
  const { events } = readEvents(cwd)
  check('放弃写了一条 flow.cancelled 审计事件', () => {
    const cancelled = events.filter((event) => event.type === 'flow.cancelled' && event.flowId === v.body.id)
    assert.equal(cancelled.length, 1)
    assert.match(JSON.stringify(cancelled[0].detail), /不想做了/)
  })

  // AC6：放弃流程时授权必须一起清掉，别把「看似仍有效」的开关留在已结束的流程里。
  // 放在本块最后：另起宿主会换掉内存里的 service 实例，前面的 cx 断言必须先跑完。
  {
    const grantCwd = mkdtempSync(join(tmpdir(), 'flowgate-grant-'))
    const gx = makeHost(grantCwd, 'sess-cancel-grant')
    await gx.tool('flowgate_start', { title: '放弃前授权', preset: 'fast' })
    const gxDoc = gx.tool('flowgate_doc', {
      html: '<html><body><p>授权</p></body></html>',
      scope: {
        commands: [], files_expected_to_change: ['src/g.ts'],
        capabilities: ['改 g.ts'],
        out_of_scope_explicitly: [],
        acceptance_criteria: [{ id: 'AC-1', when: '授权后放弃', then: '开关清空', verification: { method: 'manual', procedure: '放弃流程并检查授权开关的状态' } }],
      },
    })
    await tick()
    const gxApprove = await gx.request('/api/flowgate/action', { sessionId: 'sess-cancel-grant', action: 'doc', payload: { decision: 'approve' } })
    await gxDoc
    const gxCancel = await gx.request('/api/flowgate/action', { sessionId: 'sess-cancel-grant', action: 'cancel', payload: {} })
    check('AC6 放弃流程后视图不再有授权字段', () => {
      assert.equal(gxApprove.status, 200)
      assert.equal(gxCancel.status, 200)
      assert.equal('shellGrant' in gxCancel.body, false)
      assert.equal('writeGrants' in gxCancel.body, false)
    })
    // 这里的 scope 已经冻结过：放弃可以解冻白名单，但不能把验收账本抹成 0 条，
    // 否则一条缺口流程在放弃后会显示成「0 条 · 全部通过」。
    check('取消已冻结的流程后验收标准仍在账本里，不归零', () => {
      assert.equal(gxCancel.body.scope.frozen, false)
      assert.deepEqual(gxCancel.body.scope.acceptance.map((item) => item.id), ['AC-1'])
      assert.equal(gxCancel.body.acceptance.counts.total, 1)
      assert.equal(gxCancel.body.acceptance.counts.pending, 1)
    })
  }
}

rmSync(cwd, { recursive: true, force: true })

// ---------------------------------------------------------------------------
// 实时进度：提交需求后工作台要能显示「正在做什么」与推进到哪，
// 否则用户只能对着一个静止页面等 Agent。
// ---------------------------------------------------------------------------

{
  const cwd = workspace('sess-live')
  const cx = makeHost(cwd, 'sess-live')
  const exec = (name, args) => ({ name, arguments: args, agent: { session: { header: { id: 'sess-live', cwd } } }, signal: undefined })
  const pre = cx.handlers.get('tools/pre-execute')

  await cx.tool('flowgate_start', { title: '实时进度', preset: 'fast', brief: '会话过期返回 401' })

  const first = await cx.request('/api/flowgate/state?sessionId=sess-live')
  check('启动后视图带阶段进度与已用时', () => {
    const progress = first.body.progress
    assert.ok(progress, '缺少 progress')
    assert.equal(progress.steps.length, 4)
    assert.equal(progress.steps[0].status, 'active')
    assert.equal(progress.steps[1].status, 'pending')
    assert.equal(progress.label, '需求分析')
    assert.ok(progress.percent > 0 && progress.percent < 100, '进行中的流程不该是 0 或 100')
    assert.equal(typeof first.body.elapsedMs, 'number')
    assert.equal(first.body.activity, null)
  })

  await pre(exec('read', { path: join(cwd, 'src/auth/session.ts') }), async () => ({ kind: 'allow' }))
  const second = await cx.request('/api/flowgate/state?sessionId=sess-live')
  check('工具执行会留下「正在做什么」的摘要', () => {
    const activity = second.body.activity
    assert.ok(activity, '缺少 activity')
    assert.match(activity.text, /读取文件/)
    assert.match(activity.text, /session\.ts/)
    assert.ok(activity.elapsedMs >= 0)
  })

  // Agent 停下来以后，上一条「正在读取文件」必须消失，否则像是卡住了。
  const statusHandler = cx.handlers.get('agent/status')
  assert.ok(statusHandler, 'agent/status 未被订阅')
  statusHandler({ agent: { session: { header: { id: 'sess-live' } } }, status: 'idle' })
  const idle = await cx.request('/api/flowgate/state?sessionId=sess-live')
  check('Agent 空闲后不再显示上一次动作', () => assert.equal(idle.body.activity, null))

  const docPending = cx.tool('flowgate_doc', {
    html: '<html><body><h1>实时进度</h1></body></html>',
    scope: {
      commands: [], files_expected_to_change: ['src/auth/session.ts'],
      capabilities: ['会话过期检测'],
      out_of_scope_explicitly: [],
      acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
    },
  })
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: 'sess-live', action: 'doc', payload: { decision: 'approve' } })
  await docPending
  const third = await cx.request('/api/flowgate/state?sessionId=sess-live')
  check('进入下一阶段后不再显示上个阶段的旧动作', () => {
    assert.equal(third.body.stage, 'S2')
    assert.equal(third.body.activity, null)
    assert.equal(third.body.progress.steps[0].status, 'done')
    assert.equal(third.body.progress.steps[1].status, 'active')
    assert.ok(third.body.progress.percent >= 25, 'S1 落地后总进度应有四分之一以上')
  })

  await cx.request('/api/flowgate/action', { sessionId: 'sess-live', action: 'cancel', payload: { reason: '测进度' } })
  const ended = await cx.request('/api/flowgate/state?sessionId=sess-live')
  check('放弃后的视图不再带活动摘要，进度保留实际值', () => {
    assert.equal(ended.body.activity, null)
    assert.ok(ended.body.progress.percent > 0)
  })
}

// ---------------------------------------------------------------------------
// G35 第四层：交件与等签收拆成两步。交件工具（doc/gate/review/test）落盘后
// 立即返回 decision=submitted 并开闸，等签收由 flowgate_wait 单独挂起。
// 这样「调用被中断」只可能发生在 wait 上，Agent 没有理由重跑交件。
// 本文件其余用例仍按旧语义串联两步（见 chainWait），这里专门验拆分本身。
// ---------------------------------------------------------------------------

{
  const cwd = workspace('sess-split')
  const cx = makeHost(cwd, 'sess-split')
  const sid = 'sess-split'
  // 绕过 chainWait：这一步要的是交件工具自己的返回值，不是签收结果。
  const submit = (name, args, opts = {}) => {
    const definition = cx.tools.get(name)
    assert.ok(definition, '工具未注册：' + name)
    const prepared = withGrill(name, args)
    return definition.execute(prepared, {
      name,
      arguments: prepared,
      agent: { session: { header: { id: sid, cwd } } },
      signal: opts.signal,
    })
  }

  await cx.tool('flowgate_start', { title: '交件与等签收拆开', preset: 'fast' })
  const docArgs = {
    html: '<html><body><h1>拆分</h1></body></html>',
    scope: {
      commands: [], files_expected_to_change: ['src/auth/session.ts'],
      capabilities: ['会话过期检测'],
      out_of_scope_explicitly: [],
      acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
    },
  }

  const submitted = await submit('flowgate_doc', docArgs)
  check('交件立即返回 submitted，不再挂起等用户点按钮', () => {
    assert.equal(submitted.decision, 'submitted')
    assert.equal(submitted.frozen, false)
    assert.equal(submitted.submitted.kind, 'align')
    assert.ok(submitted.submitted.id, '交件回执必须带产物 id')
    assert.ok(submitted.gateId, '交件必须带上这次开的门禁 id')
    assert.match(submitted.message, /已经提交并保存/)
    assert.match(submitted.message, /flowgate_wait/)
  })

  const opened = await cx.request('/api/flowgate/state?sessionId=' + sid)
  check('交件之后门禁已经开着，但还没有等待器（等签收要单独调 wait）', () => {
    assert.equal(opened.body.doc.pending, true)
    assert.equal(opened.body.waiting, false)
    assert.equal(opened.body.waitingKind, null)
  })

  // 忘了调 flowgate_wait 也不会把用户卡住：按钮照常生效，流程照常往下走。
  const approve = { sessionId: sid, action: 'doc', payload: { decision: 'approve', gateId: submitted.gateId } }
  const approved = await cx.request('/api/flowgate/action', approve)
  check('交件后忘了调 wait，用户点按钮仍然生效', () => {
    assert.equal(approved.status, 200)
  })
  const advanced = await cx.request('/api/flowgate/state?sessionId=' + sid)
  check('忘调 wait 时流程照样进入 S2，不会停在 S1', () => {
    assert.equal(advanced.body.stage, 'S2')
    assert.equal(advanced.body.scope.frozen, true)
  })

  const dev = await submit('flowgate_gate', {})
  check('S2 交件同样立即返回 submitted 并带开发摘要 id', () => {
    assert.equal(dev.decision, 'submitted')
    assert.equal(dev.submitted.kind, 'dev-summary')
    assert.ok(dev.gateId)
  })

  const beforeReplay = await cx.request('/api/flowgate/state?sessionId=' + sid)
  const replay = await cx.request('/api/flowgate/action', approve)
  const stale = await cx.request('/api/flowgate/action', { ...approve, payload: { ...approve.payload, decision: 'revise' } })
  check('N16：原签收重试无副作用，旧门禁换决定返回 409', () => {
    assert.equal(replay.status, 200)
    assert.equal(replay.body.stage, 'S2')
    assert.equal(replay.body.rollbackRevision, beforeReplay.body.rollbackRevision)
    assert.deepEqual(replay.body.rollbacks, beforeReplay.body.rollbacks)
    assert.equal(replay.body.scope.frozen, true)
    assert.equal(stale.status, 409)
    assert.equal(stale.body.code, 'gate-stale')
  })

  // 中断只可能落在 wait 上：此时产物早已落盘，回执必须说清「不要重提」。
  const controller = new AbortController()
  const waiting = submit('flowgate_wait', { gateId: dev.gateId }, { signal: controller.signal })
  await tick()
  controller.abort()
  const halted = await waiting
  check('wait 被中断时返回 halt，并带回「开发摘要已提交」的回执', () => {
    assert.equal(halted.decision, 'halt')
    assert.equal(halted.waitReason, 'aborted')
    assert.equal(halted.submitted.kind, 'dev-summary')
    assert.match(halted.message, /已经提交并保存/)
    assert.match(halted.message, /不要再调用 flowgate_gate/)
  })

  // 没有产物就调 wait：当场说清，不许挂起等一个不会出现的按钮。
  const early = await cx.request('/api/flowgate/state?sessionId=' + sid)
  assert.equal(early.body.stage, 'S2')
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'gate', payload: { decision: 'pass' } })
  // 判 pass 的角度必须在本轮 S3 里留下读取痕迹（G63）。这里走一遍守卫的放行，
  // 模拟 Agent 真的打开过那个文件：痕迹只认守卫看过的调用，报告自己说不算。
  seedReviewSource(cwd)
  await cx.guard('read', { file_path: 'src/auth/session.ts' })
  const reviewGate = await submit('flowgate_review', {
    angles: [{ id: 'correctness', name: '正确性', verdict: 'pass', findings: [] }],
  })
  check('S3 交件返回 submitted 并带阻塞条数', () => {
    assert.equal(reviewGate.decision, 'submitted')
    assert.equal(reviewGate.blocking, 0)
    assert.equal(reviewGate.submitted.kind, 'review')
  })

  // 同一份报告再交一次：不覆盖、不重跑，直接说「已经交过了」。
  const again = await submit('flowgate_review', {
    angles: [{ id: 'correctness', name: '正确性', verdict: 'pass', findings: [] }],
  })
  check('内容相同的评审报告再交一次不覆盖，直接返回已提交', () => {
    assert.equal(again.decision, 'submitted')
    assert.equal(again.submitted.id, reviewGate.submitted.id)
    assert.match(again.message, /已经提交过/)
  })

  // 中断落在「等签收」上时，返回值必须自己说清报告已经落盘：
  // 这是 Agent 判断要不要重跑一遍的唯一依据，缺了它就会白烧一轮。
  // *_run 两个入口的返回值就是这里的同一个分支，所以这条断言同时锁住它们。
  const waitController = new AbortController()
  const waitingReview = cx.tool('flowgate_wait', { gateId: reviewGate.gateId }, { signal: waitController.signal })
  await tick()
  waitController.abort()
  const haltedReview = await waitingReview
  check('S3 等签收被中断：halt 带回评审报告回执，并说清不要重交', () => {
    assert.equal(haltedReview.decision, 'halt')
    assert.equal(haltedReview.waitReason, 'aborted')
    assert.equal(haltedReview.submitted.kind, 'review')
    assert.equal(haltedReview.submitted.id, reviewGate.submitted.id)
    assert.match(haltedReview.message, /已经提交并保存/)
    assert.match(haltedReview.message, /不要再调用 flowgate_review/)
  })
}

// ---------------------------------------------------------------------------
// 文档等待的韧性：提交对齐确认的那次工具调用可能被中断（执行超时、宿主重启、
// 新门禁取代旧门禁）。文档已经落盘，批准入口不能跟着调用一起消失。
// ---------------------------------------------------------------------------

{
  const cwd = workspace('sess-resume')
  const cx = makeHost(cwd, 'sess-resume')
  await cx.tool('flowgate_start', { title: '中断恢复', preset: 'fast' })
  const controller = new AbortController()
  const pending = cx.tool('flowgate_doc', {
    html: '<html><body><h1>中断</h1></body></html>',
    scope: {
      commands: [], files_expected_to_change: ['src/auth/session.ts'],
      capabilities: ['会话过期检测'],
      out_of_scope_explicitly: [],
      acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
    },
  }, { signal: controller.signal })
  await tick()
  const before = await cx.request('/api/flowgate/state?sessionId=sess-resume')
  check('中断前文档处于待批准且未标记中断', () => {
    assert.equal(before.body.doc.pending, true)
    assert.equal(before.body.doc.interrupted, false)
  })
  controller.abort()
  const interrupted = await pending
  check('调用中断后工具返回 halt 而不是 timeout，并说清文档已保存、不要重提', () => {
    assert.equal(interrupted.decision, 'halt')
    assert.equal(interrupted.waitReason, 'aborted')
    assert.equal(interrupted.frozen, false)
    assert.match(interrupted.message, /已经提交并保存/)
    assert.match(interrupted.message, /不要再调用 flowgate_doc/)
    assert.equal(interrupted.submitted.kind, 'align')
  })
  const after = await cx.request('/api/flowgate/state?sessionId=sess-resume')
  check('中断后仍停在 S1 待批准，并标记确认入口曾中断', () => {
    assert.equal(after.body.stage, 'S1')
    assert.equal(after.body.finished, false)
    assert.equal(after.body.doc.pending, true)
    assert.equal(after.body.doc.interrupted, true)
  })
  const approved = await cx.request('/api/flowgate/action', {
    sessionId: 'sess-resume',
    action: 'doc',
    payload: { decision: 'approve' },
  })
  check('没有等待器时批准按钮仍然生效', () => {
    assert.equal(approved.status, 200)
    assert.equal(approved.body.stage, 'S2')
    assert.equal(approved.body.scope.frozen, true)
  })
}

{
  const cwd = workspace('sess-reboot')
  const first = makeHost(cwd, 'sess-reboot')
  await first.tool('flowgate_start', { title: '重启恢复', preset: 'fast' })
  const scope = {
    commands: [], files_expected_to_change: ['src/auth/session.ts'],
    capabilities: ['会话过期检测'],
    out_of_scope_explicitly: [],
    acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
  }
  // 故意不 await：重启会丢掉内存里的等待器，这次调用永远不会结算。
  void first.tool('flowgate_doc', { html: '<html><body><h1>重启</h1></body></html>', scope }).catch(() => {})
  await tick()
  // 新实例 = 宿主重启：内存等待器全没了，只剩磁盘上的流程快照。
  const second = makeHost(cwd, 'sess-reboot')
  // 名单与库现在同一个根：换根等于换机器，流程行会跟着消失。这条用例要的是
  // 「同一个库、新的宿主进程」，所以根不动——重启由 second 这个新实例表达。
  const added = await registerHubWorkspace(second, cwd)
  assert.equal(added.status, 200)
  const listed = await second.request('/api/flowgate/hub/flows', { workspaceId: added.body.member.id })
  assert.ok(listed.body.flows.some((flow) => flow.sessionId === 'sess-reboot' && !flow.finished))
  // 不调用任何工具预热：工作台应能从磁盘摘要直接进入完整详情。
  const restored = await second.request('/api/flowgate/state?sessionId=sess-reboot')
  check('宿主重启后直接打开工作台可恢复待批准文档，无需先调用工具', () => {
    assert.equal(restored.body.active, true)
    assert.equal(restored.body.stage, 'S1')
    assert.equal(restored.body.finished, false)
    assert.equal(restored.body.doc.pending, true)
    assert.equal(restored.body.doc.interrupted, true)
  })
  const coldStatus = await second.tool('flowgate_status', {})
  check('G40-6/7 冷恢复保留原门禁，状态和界面均能识别宿主重启', () => {
    const request = restored.body.doc.request
    assert.equal(restored.body.doc.recovered.gateId, request.id)
    // waiting.kind 是等待器通道名（doc / gate / answer），不是产物 kind：0.3.62 只把 S1 的
    // 产物 kind 改成 'align'，等待器这一侧不受影响。
    assert.deepEqual(coldStatus.waiting, { gateId: request.id, kind: 'doc', since: request.at })
    assert.match(coldStatus.summary, /宿主重启过/)
    assert.match(coldStatus.summary.split('\n')[2], /在等：.+/)
    assert.doesNotMatch(coldStatus.summary.split('\n')[3], /flowgate_doc/)
    const recovered = readEvents(cwd).events.filter((event) => event.type === 'flow.gate.recovered')
    assert.equal(recovered.length, 1)
    assert.equal(recovered[0].detail.gateId, request.id)
  })
  const approved = await second.request('/api/flowgate/action', {
    sessionId: 'sess-reboot',
    action: 'doc',
    payload: { decision: 'approve' },
  })
  check('重启后仍能批准，scope 与验收标准完整保留', () => {
    assert.equal(approved.status, 200)
    assert.equal(approved.body.stage, 'S2')
    assert.deepEqual(approved.body.scope.files, ['src/auth/session.ts'])
    assert.deepEqual(approved.body.scope.acceptance.map((item) => item.id), ['AC-1'])
  })
  const repeat = await second.request('/api/flowgate/action', {
    sessionId: 'sess-reboot',
    action: 'doc',
    payload: { decision: 'approve' },
  })
  check('重启后重复批准不会重复推进', () => {
    assert.equal(repeat.status, 200)
    assert.equal(repeat.body.stage, 'S2')
    assert.equal(repeat.body.doc.decision.kind, 'approve')
  })
}

{
  const cwd = workspace('sess-race')
  const cx = makeHost(cwd, 'sess-race')
  await cx.tool('flowgate_start', { title: '等待竞争', preset: 'fast' })
  const scope = {
    commands: [], files_expected_to_change: ['src/auth/session.ts'],
    capabilities: ['会话过期检测'],
    out_of_scope_explicitly: [],
    acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
  }
  const staleSignal = new AbortController()
  const freshSignal = new AbortController()
  const stale = cx.tool('flowgate_doc', { html: '<html><body><p>旧</p></body></html>', scope }, { signal: staleSignal.signal })
  await tick()
  const fresh = cx.tool('flowgate_doc', { html: '<html><body><p>新</p></body></html>', scope }, { signal: freshSignal.signal })
  await tick()
  const staleResult = await stale
  check('新门禁取代旧门禁时旧调用返回 halt', () => {
    assert.equal(staleResult.decision, 'halt')
  })
  // 修复前：旧 signal 的 abort 回调会删掉「当前」等待器，后一次调用永远不结算。
  staleSignal.abort()
  await tick()
  const approved = await cx.request('/api/flowgate/action', {
    sessionId: 'sess-race',
    action: 'doc',
    payload: { decision: 'approve' },
  })
  const freshResult = await Promise.race([
    fresh,
    new Promise((_, reject) => setTimeout(() => reject(new Error('新等待被旧信号误删：批准没有结算它')), 500)),
  ])
  check('旧调用中断不影响新等待，批准能结算新调用', () => {
    assert.equal(approved.status, 200)
    assert.equal(freshResult.decision, 'approve')
    assert.equal(freshResult.frozen, true)
  })
}

// 门禁等待也可能被中断：S2 的变更摘要已经采集完，用户点「完成开发」不能因为等待器没了而失效。
{
  const cwd = workspace('sess-gate')
  const cx = makeHost(cwd, 'sess-gate')
  await cx.tool('flowgate_start', { title: '门禁中断', preset: 'fast' })
  const scope = {
    commands: [], files_expected_to_change: ['src/auth/session.ts'],
    capabilities: ['会话过期检测'],
    out_of_scope_explicitly: [],
    acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
  }
  const docSignal = new AbortController()
  const docCall = cx.tool('flowgate_doc', { html: '<html><body><p>门禁</p></body></html>', scope }, { signal: docSignal.signal })
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: 'sess-gate', action: 'doc', payload: { decision: 'approve' } })
  await docCall
  const gateSignal = new AbortController()
  const gateCall = cx.tool('flowgate_gate', { summary: '代码已改完' }, { signal: gateSignal.signal })
  await tick()
  gateSignal.abort()
  const waited = await gateCall
  check('门禁调用中断后返回 halt，并且明确要求 Agent 停下来等确认', () => {
    assert.equal(waited.decision, 'halt')
    // 按钮仍然可点是为了不剥夺用户确认的权利；Agent 不能因此自己往下做。
    assert.match(waited.message, /停下来等确认/)
    assert.match(waited.message, /不要继续做后续阶段的工作/)
    assert.doesNotMatch(waited.message, /门禁还在等待用户操作/)
  })
  const view = await cx.request('/api/flowgate/state?sessionId=sess-gate')
  check('门禁中断后仍停在 S2 并标记可确认', () => {
    assert.equal(view.body.stage, 'S2')
    assert.equal(view.body.gate.pending, true)
    assert.equal(view.body.gate.interrupted, true)
  })
  const passed = await cx.request('/api/flowgate/action', {
    sessionId: 'sess-gate',
    action: 'gate',
    payload: { decision: 'pass' },
  })
  check('没有等待器时「完成开发」仍然推进到 S3', () => {
    assert.equal(passed.status, 200)
    assert.equal(passed.body.stage, 'S3')
  })
  // 阶段推进了但没有人叫醒 Agent，流程就停在交界处；这里锁住补发的唤醒消息。
  check('门禁决策落地后补一条唤醒消息，Agent 不会被留在阶段交界处', () => {
    const texts = cx.delivered.map((item) => item.message.content.map((block) => block.text).join('\n'))
    assert.ok(
      texts.some((text) => /进入 S3/.test(text)),
      '没有补发「进入 S3」的唤醒消息',
    )
    assert.ok(
      texts.some((text) => /用户通过了 S2 门禁/.test(text)),
      '唤醒消息没有说明是哪一次门禁',
    )
    assert.ok(texts.some((text) => /先调用 flowgate_status 读取当前有效规则、ID 与要点/.test(text)), '主会话开始下一阶段前必须先读取完整检查清单')
  })
  const again = await cx.request('/api/flowgate/action', {
    sessionId: 'sess-gate',
    action: 'gate',
    payload: { decision: 'pass' },
  })
  check('S3 还没有评审报告时重复点击会被拒绝并说明原因', () => {
    assert.equal(again.status, 409)
    assert.match(again.body.error, /可确认的产物/)
  })
}

// 用户点击与 Agent 采集撞在一起：S2 采集变更摘要最长有 10 秒窗口，
// 期间用户点「完成开发」会把阶段推进到 S3。采集返回后若照写开发摘要再挂门禁，
// Agent 会以一个按钮永远不会再出现的阶段身份等下去——卡到工具超时。
{
  const cwd = workspace('sess-stale-gate')
  const fastResult = {
    exitCode: 0,
    signal: null,
    timedOut: false,
    aborted: false,
    timeoutMs: 0,
    stdout: { text: ' M src/auth/session.ts\n---numstat---\n1\t2\tsrc/auth/session.ts\n', truncated: false },
    stderr: { text: '', truncated: false },
  }
  // 第一次采集立刻返回（上一轮开发摘要已经落地），第二次挂起，用来停住「采集窗口」。
  let calls = 0
  let release = null
  const twoStepShell = {
    resolve(request) {
      return { ...request, resolved: true }
    },
    run() {
      calls += 1
      if (calls === 1) return Promise.resolve(fastResult)
      return new Promise((resolve) => { release = () => resolve(fastResult) })
    },
  }
  const cx = makeHost(cwd, 'sess-stale-gate', { shell: twoStepShell })
  await cx.tool('flowgate_start', { title: '撞车', preset: 'fast' })
  const scope = {
    commands: [], files_expected_to_change: ['src/auth/session.ts'],
    capabilities: ['会话过期检测'],
    out_of_scope_explicitly: [],
    acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
  }
  const docCall = cx.tool('flowgate_doc', { html: '<html><body><p>撞车</p></body></html>', scope })
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: 'sess-stale-gate', action: 'doc', payload: { decision: 'approve' } })
  await docCall
  // 上一轮门禁被中断：开发摘要已经写进流程，按钮因此可点。
  const firstSignal = new AbortController()
  const firstGate = cx.tool('flowgate_gate', {}, { signal: firstSignal.signal })
  await tick()
  firstSignal.abort()
  await firstGate

  const gateCall = cx.tool('flowgate_gate', { summary: '改完了' })
  await tick()
  // 采集还卡着，用户先点了「完成开发」。
  const passed = await cx.request('/api/flowgate/action', {
    sessionId: 'sess-stale-gate',
    action: 'gate',
    payload: { decision: 'pass' },
  })
  check('采集窗口里点门禁：阶段照常推进到 S3', () => {
    assert.equal(passed.status, 200)
    assert.equal(passed.body.stage, 'S3')
  })
  release()
  const stale = await gateCall
  check('采集回来发现阶段已经变了：返回 stale，不再挂到一个没有按钮的阶段上', () => {
    assert.equal(stale.decision, 'stale')
    assert.equal(stale.stage, 'S2')
    assert.equal(stale.next, 'S3')
    assert.match(stale.message, /阶段已推进到 S3/)
    assert.match(stale.message, /读取 flowgate_status/)
  })
  const after = await cx.request('/api/flowgate/state?sessionId=sess-stale-gate')
  check('撞车后停在 S3，开发摘要仍是上一轮那份', () => {
    assert.equal(after.body.stage, 'S3')
    assert.ok(after.body.devChanges, '第一轮的开发摘要不该被清掉')
    assert.equal(after.body.devChanges.files.length, 1)
  })
  const events = readEvents(cwd).events
  // 同一处的另一种表现：撞车之后已经站在 S3，但评审报告还没交。
  // S3 的门禁按钮要等评审报告才出现，此时挂起就是在等一个不会来的按钮。
  const noArtifact = await cx.tool('flowgate_gate', {})
  check('本阶段还没有产物就调用门禁：当场返回 stale，不挂起', () => {
    assert.equal(noArtifact.decision, 'stale')
    assert.equal(noArtifact.stage, 'S3')
    assert.equal(noArtifact.next, 'S3')
    assert.match(noArtifact.message, /评审报告（flowgate_review）/)
    assert.match(noArtifact.message, /门禁按钮不会出现/)
  })

  check('撞车不写第二条 dev.summary：审计里不能出现没生效的开发摘要', () => {
    assert.equal(events.filter((item) => item.type === 'dev.summary').length, 1)
  })
}

// AC-5 / AC-7：跳过门禁同样要给出下一阶段动作，且等待回执绑定门禁编号与原交件。
{
  const cwd = workspace('sess-skip')
  const cx = makeHost(cwd, 'sess-skip')
  await cx.tool('flowgate_start', { title: '跳过门禁文案', preset: 'fast' })
  const scope = {
    commands: [], files_expected_to_change: ['src/auth/session.ts'],
    capabilities: ['会话过期检测'],
    out_of_scope_explicitly: [],
    acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
  }
  const docCall = cx.tool('flowgate_doc', { html: '<html><body><p>跳过门禁</p></body></html>', scope })
  await tick()
  await cx.request('/api/flowgate/action', {
    sessionId: 'sess-skip',
    action: 'doc',
    payload: { decision: 'approve' },
  })
  const docSkipped = await docCall
  check('AC-7 文档批准回执包含门禁编号、交件和 scopeRisks', () => {
    // scopeRisks 是刻意扩展的契约：Agent 要能看到「用户带着哪些缺口批准了 scope」。
    assert.deepEqual(Object.keys(docSkipped).sort(), ['alignment', 'decision', 'frozen', 'gateId', 'message', 'next', 'preset', 'scopeRisks', 'stage', 'submitted'])
    assert.equal(docSkipped.submitted.kind, 'align')
    assert.equal(docSkipped.next, 'S2')
    // 没有缺口时是空数组，调用方不需要额外分支。
    assert.deepEqual(docSkipped.scopeRisks, [])
  })
  const gateCall = cx.tool('flowgate_gate', {})
  await tick()
  await cx.request('/api/flowgate/action', {
    sessionId: 'sess-skip',
    action: 'gate',
    payload: { decision: 'skip' },
  })
  const skippedGate = await gateCall
  check('AC-5 跳过门禁后同样给出下一阶段动作', () => {
    assert.equal(skippedGate.decision, 'skip')
    assert.equal(skippedGate.next, 'S3')
    assert.match(skippedGate.message, /用户跳过了本阶段门禁/)
    assert.match(skippedGate.message, /现在直接开始 S3 的工作/)
    assert.match(skippedGate.message, /不要在阶段交界处停下/)
  })
  check('AC-7 跳过回执包含门禁编号与原开发摘要', () => {
    assert.deepEqual(Object.keys(skippedGate).sort(), ['decision', 'gateId', 'message', 'next', 'stage', 'submitted'])
    assert.equal(skippedGate.submitted.kind, 'dev-summary')
    assert.notEqual(skippedGate.gateId, docSkipped.gateId)
  })
  // 工具还挂在门禁上时它自己会接着跑，不需要再补一条消息（否则会重复推进）。
  check('等待器还在时不重复补发唤醒消息', () => {
    const texts = cx.delivered.map((item) => item.message.content.map((block) => block.text).join('\n'))
    assert.equal(texts.filter((text) => /进入 S3/.test(text)).length, 0)
  })
}

// 评审回归：Agent 的工具已经中断时点「修改需求」，补发的消息不能宣称 scope 已冻结，
// 否则 Agent 会跳过改文档、直接开始改代码——而 revise 分支里 scope 根本没有冻结。
{
  const cwd = workspace('sess-revise')
  const cx = makeHost(cwd, 'sess-revise')
  await cx.tool('flowgate_start', { title: '修改需求', preset: 'fast' })
  const scope = {
    commands: [], files_expected_to_change: ['src/auth/session.ts'],
    capabilities: ['会话过期检测'],
    out_of_scope_explicitly: [],
    acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
  }
  const docSignal = new AbortController()
  const docCall = cx.tool(
    'flowgate_doc',
    { html: '<html><body><p>修改</p></body></html>', scope },
    { signal: docSignal.signal },
  )
  await tick()
  docSignal.abort()
  const waited = await docCall
  check('修改需求前文档工具已中断，停在等待状态', () => {
    assert.equal(waited.decision, 'halt', '文档工具中断后应返回 halt，实际：' + waited.decision)
  })
  const revised = await cx.request('/api/flowgate/action', {
    sessionId: 'sess-revise',
    action: 'doc',
    payload: { decision: 'revise', revisionNote: '把 AC-2 的测量方式写清楚，并补上失败分支' },
  })
  check('修改需求后仍停在 S1', () => {
    assert.equal(revised.status, 200)
    assert.equal(revised.body.stage, 'S1')
  })
  check('修改需求的补发文案要求改完文档重新提交，且不宣称 scope 已冻结', () => {
    const last = cx.delivered[cx.delivered.length - 1]
    const text = last.message.content.map((block) => block.text).join('\n')
    assert.match(text, /用户要求修改对齐确认/)
    assert.match(text, /scope 尚未冻结/)
    assert.match(text, /重新提交 flowgate_doc/)
    assert.doesNotMatch(text, /scope 已冻结/)
  })
  check('修改意见原文原样进入唤醒消息', () => {
    const last = cx.delivered[cx.delivered.length - 1]
    const text = last.message.content.map((block) => block.text).join('\n')
    assert.match(text, /把 AC-2 的测量方式写清楚，并补上失败分支/)
  })
  const revisedState = await cx.request('/api/flowgate/state?sessionId=sess-revise')
  check('修改意见原文落盘到快照与事件日志', () => {
    assert.equal(revisedState.body.doc.revisionNote, '把 AC-2 的测量方式写清楚，并补上失败分支')
    const events = readEvents(cwd).events
    const revisedEvent = events.filter((event) => event.type === 'doc.revised').at(-1)
    assert.equal(revisedEvent.detail.note, '把 AC-2 的测量方式写清楚，并补上失败分支')
  })
}

// R7：需求复述按三节交。缺了「明确不做什么」「怎么算做完」就退回——
// 那两节正是范围边界与验收口径，缺一节用户就只能整份同意或整份打回。
{
  const sid = 'sess-r7-restatement'
  const cwd = workspace(sid)
  const cx = makeHost(cwd, sid)
  await cx.tool('flowgate_start', { title: '分节复述', preset: 'fast' })
  const scope = {
    commands: [],
    files_expected_to_change: ['src/auth/session.ts'],
    capabilities: ['会话过期检测'],
    out_of_scope_explicitly: [],
    acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
  }
  const partial = await cx.tool('flowgate_doc', { restatement_parts: { doing: '把会话过期判定改成服务端时间' }, scope })
  check('R7 复述缺两节时当场退回，逐条说缺哪一节', () => {
    assert.equal(partial.decision, 'needs-revision')
    assert.deepEqual(partial.revisions, [
      '需求复述缺少「明确不做什么」这一节。',
      '需求复述缺少「怎么算做完」这一节。',
    ])
    assert.match(partial.message, /文档没有落盘/)
  })
  const partialState = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
  check('R7 被退回的复述不进状态，门禁也没有打开', () => {
    assert.equal(partialState.doc?.html ?? null, null)
    assert.equal(partialState.doc?.restatementParts ?? null, null)
    assert.equal(partialState.doc?.pending ?? false, false)
    assert.equal(partialState.gate?.request ?? null, null)
  })
  // 拦截只回给调用方时，界面只能说「等待 Agent 提交对齐确认」——和「Agent 还没干活」一模一样。
  check('R7 被退回的原因落进流程状态：用户看得到，Agent 也自查得到', () => {
    assert.equal(partialState.doc?.docBlocked?.reason, 'restatement-incomplete')
    assert.equal(partialState.doc?.docBlocked?.round, 1)
    assert.match(partialState.doc.docBlocked.title, /明确不做什么/)
    assert.match(partialState.doc.docBlocked.title, /怎么算做完/)
    assert.ok(partialState.doc.docBlocked.detail.length >= 2, JSON.stringify(partialState.doc.docBlocked))
  })
  const parts = {
    doing: '把会话过期判定改成服务端时间',
    not_doing: '不引入新的会话表，也不改现有表结构',
    done_when: '过期请求返回 401，未过期请求照旧 200',
  }
  // 交件挂起后中断它：没人接手的门禁决定才会补发唤醒消息，这条用例要验的正是那句话。
  const signal = new AbortController()
  const docCall = cx.tool('flowgate_doc', { restatement_parts: parts, scope }, { signal: signal.signal })
  await tick()
  const submitted = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
  signal.abort()
  const waited = await docCall
  check('R7 分节复述交件后等用户确认，中断也只返回 halt', () => {
    assert.equal(waited.decision, 'halt')
  })
  check('R7 三节齐全时按节落盘，留痕文档也是三节', () => {
    assert.deepEqual(submitted.doc.restatementParts, parts)
    assert.equal(submitted.doc.restatement, '这次要做什么：' + parts.doing + '\n明确不做什么：' + parts.not_doing + '\n怎么算做完：' + parts.done_when)
    assert.match(submitted.doc.html, /<h2>这次要做什么<\/h2>/)
    assert.match(submitted.doc.html, /<h2>明确不做什么<\/h2>/)
    assert.match(submitted.doc.html, /<h2>怎么算做完<\/h2>/)
  })
  // R18：编的节名不再被丢掉——丢掉会剩空数组、进而变成「整份打回」。
  // 现在整次被拒，流程状态不动，也不落 doc.revised 事件。
  const bogus = await cx.request('/api/flowgate/action', {
    sessionId: sid,
    action: 'doc',
    payload: { decision: 'revise', revisionNote: '不做什么这一节写得太窄', revisionTargets: ['not_doing', '不存在的节'] },
  })
  const bogusState = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
  check('R18 编的节名让这次驳回整次被拒，不再静默丢掉', () => {
    assert.equal(bogus.status, 409)
    assert.equal(bogus.body.code, 'revision-target-unknown')
    assert.match(bogus.body.error, /不存在的节/)
    assert.match(bogus.body.error, /done_when/)
    assert.ok(!bogusState.doc?.decision, '被拒的这次不该落决定')
    assert.equal(bogusState.stage, 'S1')
    const revisedEvents = readEvents(cwd).events.filter((event) => event.type === 'doc.revised')
    assert.equal(revisedEvents.length, 0, '被拒的这次不该落 doc.revised 事件')
  })
  const revised = await cx.request('/api/flowgate/action', {
    sessionId: sid,
    action: 'doc',
    payload: { decision: 'revise', revisionNote: '不做什么这一节写得太窄', revisionTargets: ['not_doing'] },
  })
  const revisedState = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
  check('R7 点某一节不同意：节名落盘', () => {
    assert.equal(revised.status, 200)
    assert.deepEqual(revisedState.doc.revisionTargets, ['not_doing'])
    const revisedEvent = readEvents(cwd).events.filter((event) => event.type === 'doc.revised').at(-1)
    assert.deepEqual(revisedEvent.detail.targets, ['not_doing'])
  })
  check('R7 唤醒消息点名是哪一节，不让 Agent 自己猜', () => {
    const last = cx.delivered[cx.delivered.length - 1]
    const text = last.message.content.map((block) => block.text).join('\n')
    assert.match(text, /用户点名要改的是「明确不做什么」这一节/)
    assert.match(text, /只改这一节即可/)
  })
  await cx.tool('flowgate_cancel', {})
}

// 文档工具还挂在等待器上时点「修改需求」：这句意见必须原样回到工具返回值里。
// 只有补发唤醒消息这条支路带备注是不够的 —— 用户大多数时候并不会中断工具再点按钮。
{
  const sid = 'sess-revise-live'
  const cwd = workspace(sid)
  const cx = makeHost(cwd, sid)
  await cx.tool('flowgate_start', { title: '意见直达', preset: 'fast' })
  const scope = {
    commands: [],
    files_expected_to_change: ['src/auth/session.ts'],
    capabilities: ['会话过期检测'],
    out_of_scope_explicitly: [],
    acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
  }
  const liveCall = cx.tool('flowgate_doc', { html: '<html><body><p>待改</p></body></html>', scope })
  await tick()
  // G21：点「修改需求」是最明确的「scope 内容要变」——上一轮的退回计数不能跟着走进新一轮。
  // 先注入一轮旧账：不清的话 Agent 改完重交、缺口签名碰巧一样，计数会从 2 直接跳到 3。
  const liveFlow = currentService().get(sid)
  liveFlow.scopeCycle.strikes = { signature: 'AC-1:procedure-file-outside-scope', count: 2, at: '2026-11-28T00:00:00Z' }
  liveFlow.scopeCycle.riskLast = [{ code: 'procedure-file-outside-scope', acs: ['AC-1'], message: '验证步骤点名了 scope 之外的文件' }]
  const liveNote = '  把 AC-1 的失败分支补上，并写明退出码  '
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'doc', payload: { decision: 'revise', revisionNote: liveNote } })
  const liveResult = await liveCall
  check('AC-11 文档工具在途时点修改需求，意见原文直接回到工具返回值', () => {
    assert.equal(liveResult.decision, 'revise')
    assert.match(liveResult.message, /把 AC-1 的失败分支补上，并写明退出码/)
    assert.match(liveResult.message, /进入 S1/)
    assert.doesNotMatch(liveResult.message, /补齐未决项/)
  })
  const liveState = await cx.request('/api/flowgate/state?sessionId=' + sid)
  check('AC-11 点修改需求把缺口计数清零：改完重交从第 1 次重新数', () => {
    assert.equal(liveState.body.doc.scopeRiskStrikes, null, '用户主动改需求，旧计数不能跟着走')
    assert.deepEqual(liveState.body.doc.scopeRiskLast, [])
  })
  await cx.tool('flowgate_cancel', {})
}

// 空着意见点提交：工具值不能假装有意见，必须明确告诉 Agent 先问清要改什么。
{
  const sid = 'sess-revise-empty'
  const cwd = workspace(sid)
  const cx = makeHost(cwd, sid)
  await cx.tool('flowgate_start', { title: '空白意见', preset: 'fast' })
  const scope = {
    commands: [],
    files_expected_to_change: ['src/auth/session.ts'],
    capabilities: ['会话过期检测'],
    out_of_scope_explicitly: [],
    acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
  }
  const emptyCall = cx.tool('flowgate_doc', { html: '<html><body><p>待改</p></body></html>', scope })
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'doc', payload: { decision: 'revise', revisionNote: '   ' } })
  const emptyResult = await emptyCall
  check('AC-11 没填修改意见时，工具返回值要求先问清要改什么', () => {
    assert.equal(emptyResult.decision, 'revise')
    assert.match(emptyResult.message, /没有填写修改意见/)
    assert.doesNotMatch(emptyResult.message, /修改意见原文/)
  })
  await cx.tool('flowgate_cancel', {})
}

// 2000 字是备注的硬上限：超出的部分不进快照，长度断言就是这条边界的证据。
{
  const sid = 'sess-revise-long'
  const cwd = workspace(sid)
  const cx = makeHost(cwd, sid)
  await cx.tool('flowgate_start', { title: '超长意见', preset: 'fast' })
  const scope = {
    commands: [],
    files_expected_to_change: ['src/auth/session.ts'],
    capabilities: ['会话过期检测'],
    out_of_scope_explicitly: [],
    acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
  }
  const longCall = cx.tool('flowgate_doc', { html: '<html><body><p>待改</p></body></html>', scope })
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'doc', payload: { decision: 'revise', revisionNote: '改'.repeat(2500) } })
  await longCall
  const longState = await cx.request('/api/flowgate/state?sessionId=' + sid)
  check('AC-11 修改意见按 2000 字上限收口后落盘', () => {
    assert.equal(longState.body.doc.revisionNote.length, 2000)
  })
  await cx.tool('flowgate_cancel', {})
}

// 门禁被中断后点「退回开发修复」：Agent 必须被告知回到 S2 重做，否则它会停在 S3。
{
  const sid = 'sess-back'
  const cwd = workspace(sid)
  const cx = makeHost(cwd, sid)
  await cx.tool('flowgate_start', { title: '退回唤醒', preset: 'fast' })
  const scope = {
    commands: [], files_expected_to_change: ['src/auth/session.ts'],
    capabilities: ['会话过期检测'],
    out_of_scope_explicitly: [],
    acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
  }
  const docCall = cx.tool('flowgate_doc', { html: '<html><body><p>退回</p></body></html>', scope })
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'doc', payload: { decision: 'approve' } })
  await docCall
  const devCall = cx.tool('flowgate_gate', { summary: '代码已改完' })
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'gate', payload: { decision: 'pass' } })
  await devCall
  // 判 pass 的角度要有本轮读取痕迹（G63）：先走一遍守卫放行，模拟真的打开过文件。
  seedReviewSource(cwd)
  await cx.guard('read', { file_path: 'src/auth/session.ts' })
  const reviewSignal = new AbortController()
  const reviewCall = cx.tool(
    'flowgate_review',
    { angles: [{ id: 'correctness', name: '正确性', verdict: 'pass', findings: [] }] },
    { signal: reviewSignal.signal },
  )
  await tick()
  reviewSignal.abort()
  await reviewCall
  const back = await cx.request('/api/flowgate/action', {
    sessionId: sid,
    action: 'gate',
    payload: { decision: 'back', to: 'S2', trigger: 'review' },
  })
  check('无等待器时退回开发修复会补发回到 S2 的指令', () => {
    assert.equal(back.status, 200)
    assert.equal(back.body.stage, 'S2')
    const last = cx.delivered[cx.delivered.length - 1]
    const text = last.message.content.map((block) => block.text).join('\n')
    assert.match(text, /退回已经生效/)
    assert.match(text, /进入 S2（/)
    // 补发的是状态通知：Agent 收到时若已经在 S2 重做，不能把它当成再来一次回退。
    assert.match(text, /不要再次回退/)
  })
}

// 评审报告已经落盘但等待器中断：HTTP 仍必须阻止普通通过，风险例外仍需绑定报告。
{
  const sid = 'sess-risk-interrupted'
  const cwd = workspace(sid)
  const cx = makeHost(cwd, sid)
  await cx.tool('flowgate_start', { title: '阻塞评审中断', preset: 'fast' })
  const scope = { commands: [], files_expected_to_change: ['src/auth/session.ts'], capabilities: ['会话过期检测'],
    out_of_scope_explicitly: [], acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }] }
  const docCall = cx.tool('flowgate_doc', { html: '<html><body><p>阻塞评审</p></body></html>', scope })
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'doc', payload: { decision: 'approve' } })
  await docCall
  const devCall = cx.tool('flowgate_gate', {})
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'gate', payload: { decision: 'pass' } })
  await devCall
  seedReviewSource(cwd)
  const signal = new AbortController()
  const reviewCall = cx.tool('flowgate_review', { angles: [{ id: 'correctness', name: '正确性', verdict: 'blocking',
    findings: [reviewFinding()] }] }, { signal: signal.signal })
  await tick()
  const submitted = await cx.request('/api/flowgate/state?sessionId=' + sid)
  assert.equal(submitted.body.review.blocking, 1)
  signal.abort()
  await reviewCall
  for (const decision of ['pass', 'skip']) {
    const denied = await cx.request('/api/flowgate/action', { sessionId: sid, action: 'gate', payload: { decision } })
    assert.equal(denied.status, 409, decision + ' cannot close a blocking review without a waiter')
  }
  const still = await cx.request('/api/flowgate/state?sessionId=' + sid)
  check('无等待器时阻塞报告仍不可普通通过且阶段和事件未变', () => {
    assert.equal(still.body.stage, 'S3')
    const events = readEvents(cwd).events
    assert.ok(!events.some((event) => event.type === 'gate.passed' && event.detail.stage === 'S3'))
  })
  const accepted = await cx.request('/api/flowgate/action', { sessionId: sid, action: 'gate',
    payload: { decision: 'accept-risk', reviewId: submitted.body.review.id } })
  check('无等待器时无理由也能带风险继续且绑定当前报告', () => {
    assert.equal(accepted.status, 200)
    assert.equal(accepted.body.stage, 'S4')
    const stage = accepted.body.stages.find((item) => item.id === 'S3')
    assert.equal(stage.status, 'accepted_with_risk')
    assert.equal(Object.hasOwn(stage.reviewOverrides, 'reason'), false)
    assert.equal(stage.reviewOverrides.reviewId, submitted.body.review.id)
    assert.equal(accepted.body.skippedCount, 0)
    const events = readEvents(cwd).events
    const event = events.find((item) => item.type === 'gate.risk_accepted' && item.detail.stage === 'S3')
    assert.deepEqual(event?.detail.overrides, stage.reviewOverrides)
    assert.ok(!events.some((event) => event.type === 'gate.passed' && event.detail.stage === 'S3'))
    const text = cx.delivered.at(-1).message.content.map((block) => block.text).join('\n')
    assert.match(text, /显式接受/)
  })
  const cold = makeHost(cwd, sid)
  const state = async () => (await cold.request('/api/flowgate/state?sessionId=' + sid)).body
  const resumed = await state()
  check('FG-12 重启后仍能读到本轮评审越过记录', () => {
    assert.equal(resumed.stage, 'S4')
    assert.deepEqual(resumed.reviewOverrides, accepted.body.reviewOverrides)
    assert.deepEqual(resumed.review.overrides, resumed.reviewOverrides)
  })
  const pending = cold.tool('flowgate_test', { directions: plannedTestResults(resumed.directions) })
  await tick()
  const submittedTest = await state()
  const close = await cold.request('/api/flowgate/action', { sessionId: sid, action: 'gate', payload: {
    decision: 'skip', acceptUncovered: true,
    ...testClosurePayload(submittedTest, true, '当前没有可采集的测试执行回执'),
  } })
  assert.equal(close.status, 200, JSON.stringify(close.body))
  const receipt = await pending
  const status = await cold.tool('flowgate_status', {})
  const evidence = await cold.tool('flowgate_evidence', {})
  check('FG-12 S4 回执、状态和结项证据保留 S4 签收与 S3 风险例外', () => {
    assert.match(receipt.message, /跳过验收门禁/)
    assert.match(receipt.message, /S3 评审.*接受风险/)
    assert.match(status.summary, /跳过验收门禁/)
    assert.match(status.summary, /S3 评审.*接受风险/)
    assert.deepEqual(status.reviewOverrides, resumed.reviewOverrides)
    assert.equal(evidence.status, 'ok', evidence.message)
    assert.equal(evidence.evidence.version, 7)
    assert.equal(evidence.evidence.closure.kind, 'skipped')
    const { counts, omitted, ...archivedOverrides } = evidence.evidence.closure.overrides
    assert.deepEqual(archivedOverrides, resumed.reviewOverrides)
    assert.equal(counts.blockingFindingIds, 1)
    assert.equal(omitted.blockingFindingIds, 0)
    assert.equal(evidence.evidence.review.blockingOverridden, resumed.reviewOverrides.blocking)
  })
}

// blocking === 0 的评审：建议不再只是「另有 N 条」的数字。接受即落 waiver，
// 同一个 id 此后不再上报——用户不必靠「再退一轮、换一批新意见」来收敛。
{
  const sid = 'sess-advisory-waiver'
  const cwd = workspace(sid)
  const cx = makeHost(cwd, sid)
  await cx.tool('flowgate_start', { title: '建议可接受', preset: 'fast' })
  const scope = { commands: [], files_expected_to_change: ['src/auth/session.ts'], capabilities: ['会话过期检测'],
    out_of_scope_explicitly: [], acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }] }
  const docCall = cx.tool('flowgate_doc', { html: '<html><body><p>建议可接受</p></body></html>', scope })
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'doc', payload: { decision: 'approve' } })
  await docCall
  const devCall = cx.tool('flowgate_gate', {})
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'gate', payload: { decision: 'pass' } })
  await devCall
  seedReviewSource(cwd)
  const reviewCall = cx.tool('flowgate_review', { angles: [{ id: 'correctness', name: '正确性', verdict: 'advisory',
    findings: [reviewFinding({ severity: 'MINOR' })] }] })
  await tick()
  const reported = await cx.request('/api/flowgate/state?sessionId=' + sid)
  check('没有阻塞发现时仍记录建议与账本轮次', () => {
    assert.equal(reported.body.review.blocking, 0)
    assert.equal(reported.body.review.advisories, 1)
    assert.equal(reported.body.reviewLedger.round, 1)
  })
  const action = reported.body.actions.acceptAdvisories
  assert.equal(action.allowed, true, action.reason)
  assert.equal(action.action, 'gate')
  assert.equal(action.payload.decision, 'accept-advisories')
  assert.equal(action.payload.reviewId, reported.body.review.id)
  assert.ok(action.payload.expected)
  assert.equal(action.payload.advisoryIds.length, 1)
  assert.equal(reported.body.actions.passReview.allowed, true)
  assert.equal(reported.body.actions.acceptRisk.allowed, false)
  const submit = (payload) => cx.request('/api/flowgate/action', { sessionId: sid, action: action.action, payload })
  const rejected = await submit({ ...action.payload, advisoryIds: ['unknown-advisory-id'] })
  assert.equal(rejected.status, 409, JSON.stringify(rejected.body))
  const unchanged = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
  assert.equal(unchanged.stage, 'S3')
  assert.equal(unchanged.gate.pending, true)
  assert.equal(unchanged.reviewLedger.waivers.length, 0)
  const accepted = await submit(action.payload)
  const receipt = await reviewCall
  const after = await cx.request('/api/flowgate/state?sessionId=' + sid)
  check('N14 接受建议独立推进 S4、记录 waiver 并拒绝未知建议 ID', () => {
    assert.equal(receipt.decision, 'accept-advisories')
    assert.deepEqual(receipt.advisoryAcceptance.advisoryIds, action.payload.advisoryIds)
    const stage = after.body.stages.find((stage) => stage.id === 'S3')
    assert.equal(stage.status, 'accepted_with_advisories')
    assert.equal(stage.advisoryAcceptance.reviewId, action.payload.reviewId)
    const events = readEvents(cwd).events
    const audit = events.filter((event) => event.type === 'gate.advisories_accepted')
    assert.equal(audit.length, 1)
    assert.deepEqual(audit[0].detail.advisoryIds, action.payload.advisoryIds)
    assert.equal(events.filter((event) => event.type === 'gate.risk_accepted').length, 0)
    assert.equal(accepted.status, 200)
    assert.equal(accepted.body.stage, 'S4')
    assert.equal(after.body.reviewLedger.waivers.length, 1)
    assert.deepEqual(after.body.reviewLedger.waivers[0].ids, action.payload.advisoryIds)
    assert.equal(after.body.reviewLedger.counts.waived, 1)
    assert.equal(after.body.reviewLedger.counts.persisting + after.body.reviewLedger.counts.open, 0)
  })
}

// E2E-02（G55）：手工交件时，一条证据对得上的发现不该把整个角度判成「没评审」。
// 以前 deriveAngleVerdict 把「提交的发现都没核实」也算未覆盖，于是提交方唯一能交上去的
// 形态是零发现——报告要么说没问题，要么根本交不了。未覆盖现在只认显式声明。
{
  const sid = 'sess-review-minor-verified'
  const cwd = workspace(sid)
  const cx = makeHost(cwd, sid)
  await cx.tool('flowgate_start', { title: '已核实发现', preset: 'fast' })
  const scope = { commands: [], files_expected_to_change: ['src/auth/session.ts'], capabilities: ['会话过期检测'],
    out_of_scope_explicitly: [], acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }] }
  const docCall = cx.tool('flowgate_doc', { html: '<html><body><p>已核实发现</p></body></html>', scope })
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'doc', payload: { decision: 'approve' } })
  await docCall
  const devCall = cx.tool('flowgate_gate', {})
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'gate', payload: { decision: 'pass' } })
  await devCall
  seedReviewSource(cwd)
  const reviewCall = cx.tool('flowgate_review', {
    angles: [{
      id: 'correctness',
      name: '正确性',
      verdict: 'advisory',
      findings: [{
        file: 'src/auth/session.ts',
        line: 1,
        severity: 'MINOR',
        ac: 'AC-1',
        summary: '时区没有显式归一',
        kind: 'design',
        evidence: 'expiresAt',
        basis: { quote: REVIEW_SOURCE.trim(), conflict: '时间比较前没有把两侧归一到同一时区' },
      }],
    }],
  })
  await tick()
  const reported = await cx.request('/api/flowgate/state?sessionId=' + sid)
  check('已核实的 MINOR/design 发现不会把角度判成未覆盖', () => {
    const stored = readSnapshots(cwd).find((flow) => flow.review)
    const angle = stored.review.angles[0]
    assert.equal(angle.verdict, 'advisory')
    assert.equal(angle.coverage, undefined)
    assert.equal(angle.findings.length, 1)
    assert.equal(angle.findings[0].unverified, undefined)
    assert.equal(reported.body.review.blocking, 0)
    assert.equal(reported.body.actions.passReview.allowed, true, reported.body.actions.passReview.reason)
  })
  const passAction = reported.body.actions.passReview
  await cx.request('/api/flowgate/action', { sessionId: sid, action: passAction.action, payload: passAction.payload })
  const receipt = await reviewCall
  check('带一条已核实发现时评审能正常交件并通过门禁', () => {
    assert.equal(receipt.decision, 'pass')
    const stage = (readSnapshots(cwd).find((flow) => flow.review) ?? {}).stages?.S3
    assert.equal(stage.status, 'passed')
  })
}

// 未覆盖的另一半：真的没评审完时必须能说出来，而且文案要点名哪个角度、为什么。
{
  const sid = 'sess-review-uncovered-declared'
  const cwd = workspace(sid)
  const cx = makeHost(cwd, sid)
  await cx.tool('flowgate_start', { title: '声明未覆盖', preset: 'fast' })
  const scope = { commands: [], files_expected_to_change: ['src/auth/session.ts'], capabilities: ['会话过期检测'],
    out_of_scope_explicitly: [], acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }] }
  const docCall = cx.tool('flowgate_doc', { html: '<html><body><p>声明未覆盖</p></body></html>', scope })
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'doc', payload: { decision: 'approve' } })
  await docCall
  const devCall = cx.tool('flowgate_gate', {})
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'gate', payload: { decision: 'pass' } })
  await devCall
  seedReviewSource(cwd)
  const result = await cx.tool('flowgate_review', {
    angles: [{
      id: 'correctness',
      name: '正确性',
      verdict: 'pass',
      findings: [],
      coverage: 'uncovered',
      executionError: 'src/auth/session.ts 只读到第 1 段，后面的分支没有读全',
    }],
  })
  check('显式声明未覆盖时交件被拒且文案点名角度与原因', () => {
    assert.equal(result.decision, 'needs-revision')
    const text = result.revisions.join('\n')
    assert.match(text, /正确性/)
    assert.match(text, /只读到第 1 段/)
    assert.ok(!/证据字段不完整/.test(text), text)
  })
}

for (const [kind, reason, expected] of [
  ['ascii', 'x'.repeat(2001), 'x'.repeat(2000) + '…（超长已截断）'],
  ['unicode', 'x'.repeat(1999) + '😀', 'x'.repeat(1999) + '…（超长已截断）'],
]) {
  const sid = 'sess-risk-overlong-' + kind
  const cwd = workspace(sid)
  const cx = makeHost(cwd, sid)
  await cx.tool('flowgate_start', { title: '风险理由边界 ' + kind, preset: 'fast' })
  const scope = { commands: [], files_expected_to_change: ['src/auth/session.ts'], capabilities: ['会话过期检测'],
    out_of_scope_explicitly: [], acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }] }
  const docCall = cx.tool('flowgate_doc', { html: '<html><body><p>风险理由边界</p></body></html>', scope })
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'doc', payload: { decision: 'approve' } })
  await docCall
  const devCall = cx.tool('flowgate_gate', {})
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'gate', payload: { decision: 'pass' } })
  await devCall
  seedReviewSource(cwd)
  const reviewCall = cx.tool('flowgate_review', { angles: [{ id: 'correctness', name: '正确性', verdict: 'blocking',
    findings: [reviewFinding()] }] })
  await tick()
  const report = await cx.request('/api/flowgate/state?sessionId=' + sid)
  const accepted = await cx.request('/api/flowgate/action', { sessionId: sid, action: 'gate',
    payload: { decision: 'accept-risk', reviewId: report.body.review.id, riskReason: reason } })
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body))
  const result = await reviewCall
  check('超长风险理由 ' + kind + ' 不破坏可见字符或独立风险状态', () => {
    assert.equal(accepted.status, 200)
    assert.equal(result.decision, 'accept-risk')
    const stage = accepted.body.stages.find((item) => item.id === 'S3')
    assert.equal(stage.status, 'accepted_with_risk')
    assert.equal(stage.reviewOverrides.reason, expected)
    const events = readEvents(cwd).events
    assert.ok(events.some((event) => event.type === 'gate.risk_accepted' && event.detail.overrides?.reason === expected))
  })
}

// 等待器在场时点「退回开发修复」：决策由工具结果带回，不能再补一条排队消息——
// 否则 Agent 跑完当前轮又收到一次退回，把刚重做的产物清掉（用户看到的「又退回一次」）。
{
  const sid = 'sess-back-live'
  const cwd = workspace(sid)
  const cx = makeHost(cwd, sid)
  await cx.tool('flowgate_start', { title: '退回不重复', preset: 'fast' })
  const scope = {
    commands: [], files_expected_to_change: ['src/auth/session.ts'],
    capabilities: ['会话过期检测'],
    out_of_scope_explicitly: [],
    acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
  }
  const docCall = cx.tool('flowgate_doc', { html: '<html><body><p>退回</p></body></html>', scope })
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'doc', payload: { decision: 'approve' } })
  await docCall
  const devCall = cx.tool('flowgate_gate', { summary: '代码已改完' })
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'gate', payload: { decision: 'pass' } })
  await devCall
  // 零发现角度要有本轮读取痕迹（G63）：这条用例验的是退回只发生一次，不是读取判定。
  seedReviewSource(cwd)
  await cx.guard('read', { file_path: 'src/auth/session.ts' })
  const reviewCall = cx.tool(
    'flowgate_review',
    { angles: [{ id: 'correctness', name: '正确性', verdict: 'pass', findings: [] }] },
  )
  await tick()
  const before = cx.delivered.length
  const back = await cx.request('/api/flowgate/action', {
    sessionId: sid,
    action: 'gate',
    payload: { decision: 'back', to: 'S2', trigger: 'review' },
  })
  const reviewed = await reviewCall
  check('等待器在场时退回只回退一次且不补发排队消息', () => {
    assert.equal(back.status, 200)
    assert.equal(back.body.stage, 'S2')
    assert.equal(cx.delivered.length, before)
    assert.equal(reviewed.decision, 'reject')
    assert.equal(reviewed.next, 'S2')
  })
  // 同一目标阶段在时间窗内的第二次退回只留事件，不再重置刚重做的阶段产物。
  const again = await cx.request('/api/flowgate/action', {
    sessionId: sid,
    action: 'gate',
    payload: { decision: 'back', to: 'S2', trigger: 'review' },
  })
  check('重复退回不会二次重置阶段', () => {
    assert.equal(again.status, 200)
    assert.equal(again.body.stage, 'S2')
    const events = readEvents(cwd).events
    assert.ok(events.some((event) => event.type === 'flow.rollback.skipped'))
  })
}

// 最后一个门禁通过后流程结束：补发的消息要说「结束了」，不能让 Agent 再找下一阶段。
{
  const sid = 'sess-finish'
  const cwd = workspace(sid)
  const cx = makeHost(cwd, sid)
  await cx.tool('flowgate_start', { title: '结束唤醒', preset: 'fast' })
  const scope = {
    commands: [], files_expected_to_change: ['src/auth/session.ts'],
    capabilities: ['会话过期检测'],
    out_of_scope_explicitly: [],
    acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
  }
  const docCall = cx.tool('flowgate_doc', { html: '<html><body><p>结束</p></body></html>', scope })
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'doc', payload: { decision: 'approve' } })
  await docCall
  const devCall = cx.tool('flowgate_gate', { summary: '代码已改完' })
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'gate', payload: { decision: 'pass' } })
  await devCall
  seedReviewSource(cwd)
  await cx.guard('read', { file_path: 'src/auth/session.ts' })
  const reviewCall = cx.tool('flowgate_review', {
    angles: [{ id: 'correctness', name: '正确性', verdict: 'pass', findings: [] }],
  })
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'gate', payload: { decision: 'pass' } })
  await reviewCall
  const testSignal = new AbortController()
  const testCall = cx.tool(
    'flowgate_test',
    { directions: plannedTestResults((await cx.request('/api/flowgate/state?sessionId=' + sid)).body.directions) },
    { signal: testSignal.signal },
  )
  await tick()
  testSignal.abort()
  await testCall
  // 缺口理由留空 = 采用系统判定（缺证据这一事实本身），比自填一句话更可核对。
  const beforeDone = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
  const done = await cx.request('/api/flowgate/action', {
    sessionId: sid,
    action: 'gate',
    payload: { decision: 'pass', testId: beforeDone.test.id, gateId: beforeDone.gate.request.id, gapTicket: beforeDone.gapTicket, acceptUncovered: true, acceptanceNote: '测试夹具：证据缺口已确认可接受' },
  })
  check('无等待器时显式接受证据缺口后说明流程已结束', () => {
    assert.equal(done.status, 200)
    // R1：结束态 stage 为 null，真实停下的阶段在 endedStage。
    assert.equal(done.body.stage, null)
    assert.equal(done.body.endedStage, 'S4')
    assert.equal(done.body.finished, true)
    const last = cx.delivered[cx.delivered.length - 1]
    const text = last.message.content.map((block) => block.text).join('\n')
    assert.match(text, /用户通过了 S4 门禁/)
    assert.match(text, /四个阶段已经全部结束/)
  })
}

// ---------------------------------------------------------------------------
// A：开发规则跟工作区走（工作区默认 < 本次流程临时调整 < 内置默认）
// ---------------------------------------------------------------------------

{
  const wsCwd = mkdtempSync(join(tmpdir(), 'flowgate-ws-'))
  const configFile = join(wsCwd, '.dsh-flowgate', 'config.json')
  const stateOf = (target, sid) => target.request('/api/flowgate/state?sessionId=' + sid)
  const act = (target, sid, action, payload) => target.request('/api/flowgate/action', { sessionId: sid, action, payload })

  const firstSid = 'sess-ws-first'
  const first = makeHost(wsCwd, firstSid)
  await first.tool('flowgate_start', { title: '工作区默认规则', preset: 'fast' })
  const fresh = await stateOf(first, firstSid)
  check('A 没有 config.json 时规则来源是内置默认', () => {
    assert.equal(fresh.body.ruleSource, 'default')
    assert.equal(fresh.body.workspaceRules.configured, false)
    assert.equal(existsSync(configFile), false)
  })

  const toggled = await act(first, firstSid, 'toggleRule', { id: 'no-debug-leftovers', enabled: false })
  check('A 勾选只改本次流程，不写工作区配置', () => {
    assert.equal(toggled.status, 200)
    assert.equal(toggled.body.ruleSource, 'flow')
    assert.ok(!toggled.body.ruleIds.includes('no-debug-leftovers'))
    assert.equal(existsSync(configFile), false)
  })

  const strictRules = strictPresetAction(toggled.body, 'in-place')
  const switched = await first.request('/api/flowgate/action', { sessionId: firstSid, action: strictRules.action,
    requestId: 'n15-s1-rules', payload: strictRules.payload })
  check('N15 S1 未交件时原地切档并保留本次规则勾选', () => {
    assert.equal(switched.status, 200, JSON.stringify(switched.body))
    assert.equal(switched.body.stage, 'S1')
    assert.equal(switched.body.preset, 'strict')
    assert.equal(switched.body.id, toggled.body.id)
    assert.equal(switched.body.rollbacks.total, toggled.body.rollbacks.total)
    assert.equal(switched.body.ruleSource, 'flow')
    assert.ok(!switched.body.ruleIds.includes('no-debug-leftovers'))
  })

  const saved = await act(first, firstSid, 'saveRuleDefaults', {})
  check('A 保存为工作区默认后写入 config.json，当前流程保留临时选择', () => {
    assert.equal(saved.status, 200)
    assert.equal(saved.body.ruleSource, 'flow')
    assert.equal(saved.body.workspaceRules.configured, true)
    assert.ok(existsSync(configFile), 'config.json 没有落盘')
    const config = JSON.parse(readFileSync(configFile, 'utf8'))
    assert.deepEqual(config.stages.S2.ids, saved.body.ruleIds)
    assert.equal(config.stages.S2.ids.includes('no-debug-leftovers'), false)
  })
  check('A 工作区配置里没有写权限之类的流程内授权', () => {
    const raw = readFileSync(configFile, 'utf8')
    assert.equal(raw.includes('writeGrants'), false)
    assert.equal(raw.includes('needWrite'), false)
  })

  // 换一个宿主实例：确认规则是从盘上的 config.json 继承来的，不是内存缓存。
  const secondSid = 'sess-ws-second'
  await first.tool('flowgate_cancel', {})
  const second = makeHost(wsCwd, secondSid)
  await second.tool('flowgate_start', { title: '继承工作区默认', preset: 'fast' })
  const inherited = await stateOf(second, secondSid)
  check('A 同工作区的新流程继承工作区默认规则', () => {
    assert.equal(inherited.body.ruleSource, 'workspace')
    assert.deepEqual(inherited.body.ruleIds, saved.body.ruleIds)
    assert.ok(!inherited.body.ruleIds.includes('no-debug-leftovers'))
  })

  await act(second, secondSid, 'addRule', { name: '日志用结构化字段', points: ['不拼字符串'] })
  const savedCustom = await act(second, secondSid, 'saveRuleDefaults', {})
  const customRule = savedCustom.body.ruleCatalog.find((rule) => rule.name === '日志用结构化字段')
  check('A 自定义规则能存进工作区默认', () => {
    assert.ok(customRule, '自定义规则没有生成 id')
    const config = JSON.parse(readFileSync(configFile, 'utf8'))
    assert.ok(config.stages.S2.custom.some((rule) => rule.id === customRule.id))
    assert.deepEqual(config.stages.S2.custom.find((rule) => rule.id === customRule.id).points, ['不拼字符串'])
  })

  const thirdSid = 'sess-ws-third'
  await second.tool('flowgate_cancel', {})
  const third = makeHost(wsCwd, thirdSid)
  await third.tool('flowgate_start', { title: '继承自定义规则', preset: 'fast' })
  const thirdState = await stateOf(third, thirdSid)
  check('A 新流程的规则目录带出工作区自定义规则', () => {
    assert.ok(thirdState.body.ruleCatalog.some((rule) => rule.id === customRule.id))
    assert.ok(thirdState.body.ruleIds.includes(customRule.id))
    assert.equal(thirdState.body.rules.length, 5)
  })

  const cleared = await act(third, thirdSid, 'clearRuleDefaults', {})
  check('A 清除工作区默认后当前流程保留已采用规则', () => {
    assert.equal(cleared.status, 200)
    assert.equal(existsSync(configFile), false)
    assert.equal(cleared.body.ruleSource, 'workspace')
    assert.equal(cleared.body.rules.length, 5)
  })

  rmSync(wsCwd, { recursive: true, force: true })
}
// Hub 不依赖 session：空工作区先设规则，再启动流程继承。
{
  const root = mkdtempSync(join(tmpdir(), 'flowgate-hub-api-'))
  const ws = join(root, 'workspace')
  const empty = join(root, 'empty')
  const unlisted = join(root, 'unlisted')
  for (const dir of [ws, empty, unlisted]) mkdirSync(dir)
  const previousHome = process.env.DSH_FLOWGATE_HOME
  const hubHome = join(root, 'home')
  mkdirSync(hubHome, { recursive: true })
  process.env.DSH_FLOWGATE_HOME = hubHome
  const cx = makeHost(ws, 'hub-new-flow')
  const post = (route, body) => cx.request('/api/flowgate/hub/' + route, body)
  const configFile = join(ws, '.dsh-flowgate', 'config.json')
  const flowsDir = join(ws, '.dsh-flowgate', 'flows')
  mkdirSync(flowsDir, { recursive: true })
  const fixture = (n) => ({
    schemaVersion: FLOW_SNAPSHOT_VERSION,
    id: 'f_' + String(n).padStart(2, '0'), sessionId: 'archived-' + n, cwd: ws,
    title: '历史流程 ' + n, brief: '需求'.repeat(300), stage: 'S4', preset: 'fast', finished: true,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    stages: Object.fromEntries(['S1', 'S2', 'S3', 'S4'].map((id) => [id, { status: 'done', gate: 'pass', ...(id === 'S3' ? { reviewOverrides: null } : {}) }])),
  })
  const insertFixture = (flow) => withTestDatabase((db) => {
    db.prepare(
      'INSERT INTO flows (id, revision, cwd, cwd_key, session_id, live, body) VALUES (?, 1, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, body=excluded.body',
    ).run(flow.id, flow.cwd ?? ws, cwdKeyOf(flow.cwd ?? ws), flow.sessionId ?? null,
      flow.finished === true || flow.cancelled === true ? 0 : 1, JSON.stringify(flow))
  })
  withTestDatabase((db) => db.exec(
    'CREATE TABLE IF NOT EXISTS flows (id TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL, ' +
    'cwd TEXT NOT NULL, cwd_key TEXT NOT NULL, session_id TEXT, live INTEGER NOT NULL, body TEXT NOT NULL)',
  ))
  for (let n = 1; n < 25; n++) insertFixture(fixture(n))
  writeFileSync(join(flowsDir, 'f_00.json'), JSON.stringify(fixture(0)))
  const legacyShadow = join(flowsDir, 'f_24.json')
  writeFileSync(legacyShadow, JSON.stringify({ ...fixture(24), title: '不应采用旧快照' }))
  const originals = { readFileSync: fs.readFileSync, writeFileSync: fs.writeFileSync, unlinkSync: fs.unlinkSync }
  let snapshotReads = 0
  let shadowReads = 0
  fs.readFileSync = function (file, ...args) {
    if (String(file).startsWith(flowsDir)) snapshotReads++
    if (String(file) === legacyShadow) shadowReads++
    return originals.readFileSync.call(this, file, ...args)
  }
  syncBuiltinESMExports()
  try {
    const added = await registerHubWorkspace(cx, ws)
    const emptyAdded = await registerHubWorkspace(cx, empty)
    const workspaceId = added.body.member.id
    const emptyId = emptyAdded.body.member.id
    check('Hub 添加成员仅返回摘要，旧格式 JSON 快照不再参与冷扫描', () => {
      assert.equal(added.status, 200)
      // 只剩库里那 24 条：flows/ 下的旧 JSON 躺着也不读、不删除。
      assert.equal(added.body.member.flowCount, 24)
      assert.equal(Object.hasOwn(added.body.member, 'flows'), false)
      assert.equal(emptyAdded.body.member.flowCount, 0)
      assert.equal(snapshotReads, 0, '冷恢复只读库，不按文件读旧快照')
      assert.equal(shadowReads, 0, '同名旧快照不能被当成第二份数据')
    })
    const first = await post('flows', { workspaceId })
    const second = await post('flows', { workspaceId, page: 2, pageSize: 10 })
    const last = await post('flows', { workspaceId, page: 999, pageSize: 10 })
    const capped = await post('flows', { workspaceId, pageSize: 500 })
    const members = await post('members', {})
    check('Hub 分页默认10条、稳定排序、末页归一与最大50条', () => {
      assert.equal(first.status, 200)
      assert.deepEqual([first.body.total, first.body.page, first.body.pageSize, first.body.totalPages], [24, 1, 10, 3])
      assert.deepEqual(first.body.flows.map((flow) => flow.id), Array.from({ length: 10 }, (_, n) => fixture(n + 1).id))
      assert.equal(second.body.flows[0].id, 'f_11')
      assert.equal(last.body.page, 3)
      assert.equal(last.body.flows.length, 4)
      assert.equal(capped.body.pageSize, 50)
      assert.equal(first.body.flows[0].brief.length, 200)
      assert.equal(first.body.currentFlow, null, '只有已结束记录时没有当前流程')
      assert.equal(members.body.members[0].flowCount, 24)
      assert.equal(Object.hasOwn(members.body.members[0], 'flows'), false)
      assert.equal(snapshotReads, 0, '翻页与成员刷新不看文件，只看库缓存')
    })
    const emptyPage = await post('flows', { workspaceId: emptyId, page: 99 })
    check('Hub 空集固定第一页且总页数为1', () => {
      assert.deepEqual(emptyPage.body, { flows: [], currentFlow: null, total: 0, page: 1, pageSize: 10, totalPages: 1 })
    })
    const invalidPages = []
    for (const body of [{ page: 0 }, { page: -1 }, { page: 1.5 }, { page: '2' }, { page: null }, { page: Number.MAX_SAFE_INTEGER + 1 }, { pageSize: 0 }, { pageSize: '10' }, { pageSize: null }]) {
      invalidPages.push((await post('flows', { workspaceId, ...body })).status)
    }
    const plainFile = join(root, 'plain-file')
    writeFileSync(plainFile, 'text')
    const invalidIds = []
    for (const badId of [null, 1, '', 'invalid-id']) {
      invalidIds.push((await post('flows', { workspaceId: badId })).status)
      invalidIds.push((await post('rules', { workspaceId: badId, rules: null })).status)
    }
    const plainAdd = await registerHubWorkspace(cx, plainFile)
    const invalidBodies = []
    for (const route of ['flows', 'rules']) {
      invalidBodies.push((await post(route, null)).status)
      invalidBodies.push((await post(route, [])).status)
      const spec = cx.routes.find((item) => item.path.endsWith('/hub/' + route))
      const response = await spec.fetch(new Request('http://host/api/flowgate/hub/' + route, { method: 'POST', body: '{' }))
      invalidBodies.push(response.status)
    }
    // 断言必须写进回调：写在 check 之前时，失败不会带上用例名，用例计数也照旧算通过（G13）。
    check('Hub 拒绝非法页码、非法工作区 ID/文件路径与非法请求体', () => {
      assert.deepEqual(invalidPages, Array.from({ length: 9 }, () => 400))
      assert.deepEqual(invalidIds, Array.from({ length: 8 }, () => 400))
      assert.equal(plainAdd.status, 400)
      assert.deepEqual(invalidBodies, Array.from({ length: 6 }, () => 400))
    })

    const changed = { ...fixture(24), updatedAt: '2099-01-01T00:00:00.000Z', title: '外部更新' }
    replaceStoredBody(ws, changed.id, changed)
    const changedPage = await post('flows', { workspaceId })
    check('Hub 外部更新数据库记录后重新排序，数据库优先于旧快照', () => {
      assert.equal(changedPage.body.flows[0].title, '外部更新')
      assert.equal(shadowReads, 0)
    })
    insertFixture(fixture(25))
    const pageAfterAdd = await post('flows', { workspaceId })
    withTestDatabase((db) => db.prepare('DELETE FROM flows WHERE id = ?').run('f_01'))
    const membersAfterRemove = await post('members', {})
    withTestDatabase((db) => db.prepare('UPDATE flows SET body = ? WHERE id = ?').run('{bad', 'f_24'))
    const pageAfterCorrupt = await post('flows', { workspaceId })
    const readsAfterCorruption = snapshotReads
    const pageAfterCorruptAgain = await post('flows', { workspaceId, page: 2 })
    const readsAfterPaging = snapshotReads
    replaceStoredBody(ws, changed.id, changed)
    const pageAfterRepair = await post('flows', { workspaceId })
    check('Hub 外部新增、删除、损坏与修复数据库记录及时更新计数', () => {
      assert.equal(pageAfterAdd.body.total, 25)
      assert.equal(membersAfterRemove.body.members[0].flowCount, 24)
      assert.equal(pageAfterCorrupt.body.total, 23)
      assert.equal(pageAfterCorruptAgain.body.total, 23)
      assert.equal(shadowReads, 0, '损坏数据库记录也不会回退到同名旧快照')
      assert.equal(readsAfterPaging, readsAfterCorruption, '翻页不重读已缓存的快照')
      assert.equal(pageAfterRepair.body.total, 24)
    })

    const defaults = await post('rules', { workspaceId })
    const custom = { id: 'project-logs', name: '结构化日志', points: ['输出结构化字段'] }
    const stages = Object.fromEntries(Object.keys(defaults.body.rules.stages).map((stage) => [stage, {
      ids: defaults.body.rules.stages[stage].selection,
      custom: defaults.body.rules.stages[stage].custom,
      edits: defaults.body.rules.stages[stage].edits,
    }]))
    stages.S2 = { ids: ['scope-only', custom.id], custom: [custom], edits: [] }
    const saved = await post('rules', { workspaceId, stages, scope: { files: ['unsafe'] }, writeGrants: ['all'] })
    check('Hub 无流程即可读写工作区规则，响应包含有效ID和目录', () => {
      assert.equal(defaults.body.rules.configured, false)
      assert.equal(defaults.body.rules.ids.length, 5)
      assert.equal(saved.status, 200)
      assert.equal(saved.body.rules.configured, true)
      assert.equal(saved.body.rules.customCount, 1)
      assert.deepEqual(saved.body.rules.ids, ['scope-only', custom.id])
      assert.deepEqual(saved.body.rules.custom, [custom])
      assert.equal(saved.body.rules.catalog.length, 6)
      const config = JSON.parse(readFileSync(configFile, 'utf8'))
      assert.deepEqual(Object.keys(config).sort(), ['gateWaitMinutes', 'stages', 'updatedAt', 'version'])
      // gateWaitMinutes 是工作区级门禁等待上限，保存规则时一并写回。
      assert.equal(config.gateWaitMinutes, 10)
      assert.deepEqual(config.stages.S2.custom, [custom])
    })
    const invalid = [
      {}, [], false, { ids: [], custom: null }, { ids: ['unknown'], custom: [] },
      { ids: ['scope-only', 'scope-only'], custom: [] },
      { ids: [], custom: [custom, custom] },
      { ids: [], custom: [{ ...custom, id: 'scope-only' }] },
      { ids: [], custom: [{ ...custom, name: '  ' }] },
      { ids: [], custom: [{ ...custom, points: [1] }] },
    ]
    const stagesWith = (S2) => ({ ...stages, S2 })
    const invalidStatuses = []
    for (const rules of invalid) invalidStatuses.push((await post('rules', { workspaceId, stages: stagesWith(rules) })).status)
    const afterInvalidRules = await post('rules', { workspaceId })
    check('Hub 拒绝重复/未知/冲突规则ID、空名称和非法字段类型', () => {
      assert.deepEqual(invalidStatuses, Array.from({ length: invalid.length }, () => 400))
      assert.deepEqual(afterInvalidRules.body, saved.body)
    })

    fs.writeFileSync = function (file, ...args) {
      const target = String(file)
      // 原子写是先落草稿再 rename：拦截必须覆盖草稿路径，否则「写失败」根本没发生，用例会假绿。
      if (target === configFile || /tmp[\\/]config\.json\.[^\\/]*\.draft$/.test(target)) throw Object.assign(new Error('写入失败 EACCES'), { code: 'EACCES' })
      return originals.writeFileSync.call(this, file, ...args)
    }
    syncBuiltinESMExports()
    const failedSave = await post('rules', { workspaceId, stages: stagesWith({ ids: [], custom: [], edits: [] }) })
    fs.writeFileSync = originals.writeFileSync
    fs.unlinkSync = function (file, ...args) {
      if (String(file) === configFile) throw Object.assign(new Error('删除失败 EACCES'), { code: 'EACCES' })
      return originals.unlinkSync.call(this, file, ...args)
    }
    syncBuiltinESMExports()
    const failedClear = await post('rules', { workspaceId, stages: Object.fromEntries(Object.keys(stages).map((stage) => [stage, null])) })
    fs.unlinkSync = originals.unlinkSync
    syncBuiltinESMExports()
    check('Hub 保存或清除失败显式返回500且缓存保留原规则', () => {
      assert.equal(failedSave.status, 500)
      assert.match(failedSave.body.error, /EACCES/)
      assert.equal(failedClear.status, 500)
      assert.match(failedClear.body.error, /EACCES/)
    })
    assert.deepEqual((await post('rules', { workspaceId })).body, saved.body)
    await cx.tool('flowgate_start', { title: '从 Hub 规则启动', preset: 'fast' })
    const state = await cx.request('/api/flowgate/state?sessionId=hub-new-flow')
    const livePage = await post('flows', { workspaceId, pageSize: 50 })
    const liveLastPage = await post('flows', { workspaceId, page: 3 })
    check('Hub 保存刷新服务缓存，新流程继承规则并立即更新流程计数', () => {
      assert.deepEqual(state.body.ruleIds, ['scope-only', custom.id])
      assert.equal(state.body.ruleSource, 'workspace')
      assert.equal(livePage.body.total, 25)
      assert.equal(livePage.body.currentFlow.id, state.body.id)
      assert.equal(liveLastPage.body.currentFlow.id, state.body.id, '当前流程不随历史分页变化')
      assert.ok(!liveLastPage.body.flows.some((flow) => flow.id === state.body.id))
      assert.ok(livePage.body.flows.some((flow) => flow.id === state.body.id && !flow.finished))
      assert.equal(shadowReads, 0, '活跃流程与分页均跳过影子旧快照')
    })
    const stale = storedSnapshot(ws, state.body.id)
    stale.title = '外部陈旧状态'
    stale.finished = true
    replaceStoredBody(ws, stale.id, stale)
    const memoryPage = await post('flows', { workspaceId, pageSize: 50 })
    const activeBefore = await post('members', {})
    await cx.request('/api/flowgate/action', { sessionId: 'hub-new-flow', action: 'cancel', payload: {} })
    const cancelled = await post('members', {})
    const afterCancelPage = await post('flows', { workspaceId })
    check('Hub 内存状态优先，取消后摘要计数立即刷新', () => {
      assert.equal(memoryPage.body.flows.find((flow) => flow.id === state.body.id).title, '从 Hub 规则启动')
      assert.equal(activeBefore.body.members[0].activeCount, 1)
      assert.equal(cancelled.body.members[0].activeCount, 0)
      assert.equal(afterCancelPage.body.currentFlow, null, '放弃后恢复空闲主入口')
    })

    writeFileSync(configFile, JSON.stringify({ version: 2, stages: { S1: null, S2: { ids: ['match-style', 'unknown', 'match-style'], custom: [], edits: [] }, S3: null, S4: null } }))
    const external = await post('rules', { workspaceId })
    assert.deepEqual(external.body.rules.ids, ['match-style'])
    assert.deepEqual((await cx.request('/api/flowgate/state?sessionId=hub-new-flow')).body.ruleIds, saved.body.rules.ids)
    const cleared = await post('rules', { workspaceId, stages: Object.fromEntries(Object.keys(stages).map((stage) => [stage, null])) })
    check('Hub 外部规则更新刷新缓存，null 恢复内置默认且不创建流程', () => {
      assert.equal(external.body.rules.configured, true)
      assert.equal(cleared.status, 200)
      assert.equal(cleared.body.rules.configured, false)
      assert.equal(cleared.body.rules.ids.length, 5)
      assert.equal(existsSync(configFile), false)
    })
    const listed = await post('members', {})
    assert.equal((await post('remove', { workspaceId, revision: listed.body.revision })).body.removed, true)
    const rulesAfterRemove = await post('rules', { workspaceId, stages: Object.fromEntries(Object.keys(stages).map((stage) => [stage, null])) })
    rmSync(empty, { recursive: true })
    const flowsAfterGone = await post('flows', { workspaceId: emptyId })
    const rulesAfterGone = await post('rules', { workspaceId: emptyId })
    const membersAfterGone = await post('members', {})
    check('Hub 已移除成员或已消失目录拒绝读取和写入', () => {
      assert.equal(rulesAfterRemove.status, 404)
      assert.equal(flowsAfterGone.status, 410)
      assert.equal(rulesAfterGone.status, 410)
      assert.equal(membersAfterGone.body.members[0].missing, true)
    })
  } finally {
    Object.assign(fs, originals)
    syncBuiltinESMExports()
    if (previousHome === undefined) delete process.env.DSH_FLOWGATE_HOME
    else process.env.DSH_FLOWGATE_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
}
// 读取失败不能被当成空闲；恢复权限后同一个服务实例必须可以重试。
{
  const root = mkdtempSync(join(tmpdir(), 'flowgate-hub-read-failure-'))
  const ws = join(root, 'workspace')
  mkdirSync(ws)
  const previousHome = process.env.DSH_FLOWGATE_HOME
  process.env.DSH_FLOWGATE_HOME = join(root, 'home')
  const originalStat = fs.statSync
  try {
    const first = makeHost(ws, 'read-existing')
    await first.tool('flowgate_start', { title: '不能被漏掉的流程', preset: 'fast' })
    const state = (await first.request('/api/flowgate/state?sessionId=read-existing')).body
    const workspaceId = (await registerHubWorkspace(first, ws)).body.member.id
    const database = databasePath()
    for (const [kind, code] of [
      ['数据库文件访问', 'EPERM'],
      ['数据库内容不可读', 'not a database'],
    ]) {
      const originalBytes = readFileSync(database)
      const restore = () => {
        fs.statSync = originalStat
        syncBuiltinESMExports()
        if (kind === '数据库内容不可读') writeFileSync(database, originalBytes)
      }
      if (kind === '数据库文件访问') {
        fs.statSync = function (file, ...args) {
          if (String(file) === database) throw Object.assign(new Error(kind + '失败 ' + code), { code })
          return originalStat.call(this, file, ...args)
        }
        syncBuiltinESMExports()
      } else {
        writeFileSync(database, 'invalid SQLite database')
      }
      const restarted = makeHost(ws, 'read-new')
      const readService = currentService()
      try {
        await checkAsync('G07 ' + kind + '失败不打断无关或归属无法确认的普通操作，不污染进度', async () => {
          for (const header of [
            { id: 'independent', cwd: ws, delegationDepth: 0 },
            { id: 'independent-child', cwd: ws, delegationDepth: 1, origin: 'subagent', parentSession: 'independent' },
            { id: 'unconfirmed-child', cwd: ws, delegationDepth: 1, origin: 'subagent', parentSession: 'read-existing' },
          ]) {
            const result = await restarted.handlers.get('tools/pre-execute')(
              { name: 'write', arguments: { file_path: 'ordinary.js', content: 'x' }, agent: { session: { header } } },
              async () => ({ kind: 'allow' }),
            )
            assert.equal(result.kind, 'allow', kind + ': ' + header.id)
          }
          assert.equal(readService.activity.size, 0)
          assert.equal(readService.loaded.has(ws), false, '读失败不标记已恢复，权限修复后必须能重试')
        })
        // C1 / FG-17：两种库读取故障均经 mock 宿主的严格回执检查。
        // 没有这一条，flowgate_status 会和别的入口一起抛，用户连「为什么不能用」都问不到。
        await checkAsync('C1 ' + kind + '失败时 flowgate_status 仍能回答，并说清读不了、盘上没丢、修复后不必重启', async () => {
          const status = await restarted.tool('flowgate_status', {})
          assert.equal(status.active, false)
          assert.equal(status.health.loadProblems.length, 1)
          const [problem] = status.health.loadProblems
          assert.equal(problem.file, 'flowgate.sqlite')
          assert.equal(problem.reason, 'read-error')
          // 路径必须在文案里：用户要照着它去查权限、磁盘空间，或者 DSH_FLOWGATE_HOME 指错了地方。
          assert.ok(problem.message.includes(ws), '文案要带工作区路径')
          assert.ok(problem.message.includes(code), '文案要保留读取故障原因')
          assert.match(problem.message, /盘上的流程没有丢/)
          assert.match(problem.message, /不必重启/)
          assert.match(status.summary, /无法读取流程存储/)
          assert.doesNotMatch(status.summary.split('\n')[3], /flowgate_start/)
        })
        await checkAsync('C1 ' + kind + '失败时不许把「读不了」说成「没有流程」', async () => {
          // 这两句话指向两条完全不同的出路：前者去修库或改 DSH_FLOWGATE_HOME，后者去 flowgate_start。
          // 混成一句，用户会照着错误提示再撞一次墙。
          await assert.rejects(restarted.tool('flowgate_cancel', {}), /流程库现在读不了，所以确认不了/)
        })
        for (let retry = 0; retry < 2; retry++) {
          const page = await restarted.request('/api/flowgate/hub/flows', { workspaceId })
          assert.equal(page.status, 500)
          assert.match(page.body.error, new RegExp(code))
          const start = await restarted.request('/api/flowgate/action', {
            sessionId: 'read-new', action: 'start', payload: { title: '不能误启动', brief: '读取失败时不能创建流程', preset: 'fast' },
          })
          assert.equal(start.status, 409)
          assert.match(start.body.error, new RegExp(code))
        }
      } finally {
        restore()
      }
      const page = await restarted.request('/api/flowgate/hub/flows', { workspaceId })
      const restored = await restarted.request('/api/flowgate/state?sessionId=read-existing')
      check('Hub ' + kind + '失败显式报错，连续重试安全且恢复后能继续原流程', () => {
        assert.equal(page.status, 200)
        assert.equal(page.body.currentFlow.id, state.id)
        assert.equal(restored.status, 200)
        assert.equal(restored.body.active, true)
        assert.equal(restored.body.id, state.id)
        assert.equal(page.body.total, 1)
      })
    }
  } finally {
    fs.statSync = originalStat
    syncBuiltinESMExports()
    if (previousHome === undefined) delete process.env.DSH_FLOWGATE_HOME
    else process.env.DSH_FLOWGATE_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
}
// 缺口 C2：冷恢复给悬着的门禁补一条「宿主重启过」的记号。这一步写不进去只该记账
// （applyBestEffort），不能把整片工作区带塌——流程与门禁都还在内存里，用户还读得到
// 「门禁在等」，下一条事件也还会照常落盘。
{
  const root = mkdtempSync(join(tmpdir(), 'flowgate-cold-gate-'))
  const ws = join(root, 'workspace')
  mkdirSync(ws)
  const previousHome = process.env.DSH_FLOWGATE_HOME
  process.env.DSH_FLOWGATE_HOME = join(root, 'home')
  const originalMkdir = fs.mkdirSync
  const sid = 'cold-gate-write-failure'
  try {
    const first = makeHost(ws, sid)
    const started = await first.tool('flowgate_start', { title: '冷恢复写失败', preset: 'fast' })
    const raw = storedSnapshot(ws, started.flowId)
    // 手工造「门禁正悬着、宿主却退出了」的那一刻：正常路径要交件再等按钮，绕远才能停进这个窗口。
    // 这里的 kind 同样是等待器通道名（仍是 doc），与产物 kind 'align' 是两回事。
    raw.stages.S1.gateRequested = { id: 'gate-cold', at: new Date().toISOString(), kind: 'doc', endedAt: null, endKind: null }
    replaceStoredBody(ws, started.flowId, raw)
    // 只让写连接建目录失败：读连接走的是 statSync，于是读得动、写不进——正是要区分的那个组合。
    fs.mkdirSync = function (target, ...args) {
      if (String(target) === storeRoot()) throw Object.assign(new Error('流程库目录不可写 EACCES'), { code: 'EACCES' })
      return originalMkdir.call(this, target, ...args)
    }
    syncBuiltinESMExports()
    const cold = makeHost(ws, sid)
    const status = await cold.tool('flowgate_status', {})
    check('C2 冷恢复补记门禁时写不进去：只记账、不抛，流程与门禁都还读得到', () => {
      assert.equal(status.active, true)
      assert.equal(status.stage, 'S1')
      assert.equal(status.waiting.gateId, 'gate-cold')
      assert.match(status.summary, /状态写盘失败/, '写失败要念出来，不能静默吞掉')
      assert.match(status.summary, /无法创建流程库目录/)
    })
  } finally {
    fs.mkdirSync = originalMkdir
    syncBuiltinESMExports()
    if (previousHome === undefined) delete process.env.DSH_FLOWGATE_HOME
    else process.env.DSH_FLOWGATE_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
}
// 缺口 T3：宿主进程重启后的状态恢复。既有「重启」用例验的是「放弃后重开一条新流程」，
// 没有一条把同一份磁盘快照交还给一个全新的宿主实例。这里用同一个工作目录、同一个
// sessionId 起第二个宿主（内存状态全新，什么都不继承），断言读回来的就是盘上那一份：
// 同一条流程、同一个阶段、同一份已冻结的 scope。
{
  const fx = await provenanceFixture('cold-restart')
  const { ws, sid } = fx
  const before = await fx.state()
  const beforeScope = JSON.parse(readFileSync(join(ws, '.dsh-flowgate', 'scope.json'), 'utf8'))
  const restarted = makeHost(ws, sid)
  const status = await restarted.tool('flowgate_status', {})
  const restored = await restarted.request('/api/flowgate/state?sessionId=' + sid)
  check('T3 冷启动读回磁盘上那一份：同一条流程、同一阶段、同一份已冻结 scope', () => {
    assert.equal(before.active, true, '重启前该有一条进行中的流程')
    assert.equal(before.scope.frozen, true, '重启前 scope 已经冻结')
    assert.equal(status.active, true, '新宿主必须认得盘上那条流程，不能说「没有流程」')
    assert.equal(restored.status, 200)
    // 这条最关键：新宿主若开了新流程，id 就会变；读回旧快照则一字符不差。
    assert.equal(restored.body.id, before.id, '读回来的必须是同一条流程，不是新开的一条')
    assert.equal(status.stage, before.stage, '阶段要接着重启前那一格')
    assert.equal(status.scopeFrozen, true, '冻结状态不能因为换进程就丢了')
    // 冻结凭据以磁盘上的 scope.json 为准：界面读到的时刻必须与文件里的一致。
    assert.equal(restored.body.scope.frozenAt, beforeScope.frozen_at)
    assert.deepEqual(restored.body.scope.files, before.scope.files, 'scope 文件清单逐条一致')
  })
  // 再起第三个宿主：证明「读得回」不是前一个实例残留的巧合。
  const third = await makeHost(ws, sid).request('/api/flowgate/state?sessionId=' + sid)
  check('T3 第三个全新宿主读到的仍是同一条流程（不是内存残留）', () => {
    assert.equal(third.body.id, before.id)
    assert.equal(third.body.stage, before.stage)
  })
  const snapshot = storedSnapshot(ws, before.id)
  snapshot.scope.data.in_scope.commands.push('npm * 2>&1')
  replaceStoredBody(ws, before.id, snapshot)
  const historicalStatus = await makeHost(ws, sid).tool('flowgate_status', {})
  check('G78 已冻结的历史清单在状态回执给出逐段提示', () => {
    assert.equal(historicalStatus.scopeFrozen, true)
    assert.match(historicalStatus.summary, /已冻结的命令范围过宽.*第 1 段.*列出具体要运行的命令/u)
  })
}
// 四阶段统一配置：旧格式迁移、内置对照、来源优先、局部重置与原子失败。

{
  const root = mkdtempSync(join(tmpdir(), 'flowgate-stages-'))
  const ws = join(root, 'workspace'), other = join(root, 'other')
  mkdirSync(ws); mkdirSync(other)
  const previousHome = process.env.DSH_FLOWGATE_HOME
  process.env.DSH_FLOWGATE_HOME = join(root, 'home')
  const configFile = join(ws, '.dsh-flowgate', 'config.json')
  const sid = 'all-stages'
  const cx = makeHost(ws, sid)
  const post = (route, body) => cx.request('/api/flowgate/hub/' + route, body)
  const act = (action, payload, sessionId = sid) => cx.request('/api/flowgate/action', { sessionId, action, payload })
  const originalRename = fs.renameSync
  try {
    const workspaceId = (await registerHubWorkspace(cx, ws)).body.member.id
    const otherId = (await registerHubWorkspace(cx, other)).body.member.id
    const defaults = (await post('rules', { workspaceId })).body.rules.stages
    check('四阶段 Hub 读出各阶段内置目录、档位默认和未配置状态', () => {
      assert.deepEqual(Object.keys(defaults), ['S1', 'S2', 'S3', 'S4'])
      for (const value of Object.values(defaults)) {
        assert.equal(value.configured, false)
        assert.equal(value.selection, null)
        assert.deepEqual(value.ids, value.defaults.fast)
        assert.ok(value.builtin.length > 0 && value.defaults.strict.length > 0)
      }
      assert.equal(existsSync(join(ws, '.dsh-flowgate')), false)
    })
    mkdirSync(join(ws, '.dsh-flowgate'))
    const handwritten = { version: 2, stages: { S1: null, S2: { ids: ['match-style', 'unknown', 'match-style'], custom: [], edits: [] }, S3: null, S4: null } }
    writeFileSync(configFile, JSON.stringify(handwritten))
    const written = (await post('rules', { workspaceId })).body.rules.stages
    check('手写配置过滤重复与未知ID，读取不改盘', () => {
      assert.deepEqual(written.S2.ids, ['match-style'])
      assert.equal(written.S2.configured, true)
      assert.ok(['S1', 'S3', 'S4'].every((stage) => !written[stage].configured))
      assert.deepEqual(JSON.parse(readFileSync(configFile, 'utf8')), handwritten)
    })
    const chosen = { S1: 'clarify-goal', S2: 'scope-only', S3: 'correctness', S4: 'smoke' }
    const stages = Object.fromEntries(Object.entries(chosen).map(([stage, id]) => {
      const custom = { id: 'project-' + stage, name: '新增 ' + stage, points: ['新增要点 ' + stage] }
      const edit = { ...defaults[stage].builtin.find((item) => item.id === id), name: '已编辑 ' + stage, points: ['执行标记 ' + stage] }
      return [stage, { ids: stage === 'S1' ? null : [id, custom.id], custom: [custom], edits: [edit] }]
    }))
    const saved = await post('rules', { workspaceId, stages, scope: { frozen: true }, writeGrants: ['smoke'] })
    check('四阶段整体保存，保留内置原文并单独提供编辑版和新增条目', () => {
      assert.equal(saved.status, 200)
      for (const stage of Object.keys(chosen)) {
        const value = saved.body.rules.stages[stage]
        assert.equal(value.configured, true)
        assert.deepEqual(value.selection, stages[stage].ids)
        assert.deepEqual(value.builtin, defaults[stage].builtin)
        assert.deepEqual(value.catalog.find((item) => item.id === chosen[stage]).points, ['执行标记 ' + stage])
        assert.deepEqual(value.custom, stages[stage].custom)
      }
      assert.ok(!saved.body.rules.stages.S1.ids.includes('project-S1'), '跟随档位不应自动启用新增条目')
      const disk = JSON.parse(readFileSync(configFile, 'utf8'))
      assert.equal(disk.version, 2)
      assert.deepEqual(disk.stages, stages)
      assert.deepEqual(Object.keys(disk).sort(), ['gateWaitMinutes', 'stages', 'updatedAt', 'version'])
      // 写权限概念已删除：客户端多传的字段不会被写进工作区配置。
      assert.equal(JSON.stringify(disk).includes('needsWrite'), false)
    })
    const savedRaw = readFileSync(configFile, 'utf8')
    const invalidStages = [
      { S1: null }, { ...stages, S5: null }, { ...stages, S3: { ...stages.S3, ids: ['unknown'] } },
      { ...stages, S1: { ...stages.S1, edits: [{ id: 'security', name: '跨阶段编辑', points: [] }] } },
      { ...stages, S3: { ...stages.S3, edits: [...stages.S3.edits, ...stages.S3.edits] } },
      { ...stages, S4: { ...stages.S4, custom: [{ id: 'smoke', name: '冲突', points: [] }] } },
      { ...stages, S4: { ...stages.S4, edits: [{ ...stages.S4.edits[0], points: '不是数组' }] } },
      { ...stages, S2: { ...stages.S2, custom: [{ ...stages.S2.custom[0], points: [1] }] } },
    ]
    for (const invalid of invalidStages) assert.equal((await post('rules', { workspaceId, stages: invalid })).status, 400)
    check('任一阶段非法则全部拒绝，配置与有效目录都不发生部分更新', () => {
      assert.equal(readFileSync(configFile, 'utf8'), savedRaw)
    })
    fs.renameSync = function (from, to) {
      if (String(to) === configFile) throw Object.assign(new Error('原子保存 EACCES'), { code: 'EACCES' })
      return originalRename.call(this, from, to)
    }
    syncBuiltinESMExports()
    const failed = await post('rules', { workspaceId, stages: { ...stages, S1: null } })
    fs.renameSync = originalRename; syncBuiltinESMExports()
    const afterFailure = (await post('rules', { workspaceId })).body.rules.stages
    check('四阶段原子重命名失败显式报错，盘与缓存继续保持旧配置', () => {
      assert.equal(failed.status, 500)
      assert.match(failed.body.error, /EACCES/)
      assert.equal(readFileSync(configFile, 'utf8'), savedRaw)
      assert.deepEqual(afterFailure, saved.body.rules.stages)
    })
    const brief = '  需求原文含路径 src/a.js 与数字 123\n' + '完整保留需求原文。\n'.repeat(650) + '\n '
    const badPreset = await act('start', { preset: 'turbo', brief: '档位写错' })
    const noFlowYet = await cx.request('/api/flowgate/state?sessionId=' + sid)
    check('未知档位启动被拒绝，不静默回落到 fast', () => {
      assert.equal(badPreset.status, 409)
      assert.match(badPreset.body.error, /未知档位/)
      assert.equal(noFlowYet.body.active, false)
    })
    const started = await act('start', { title: '语义标题', brief, preset: 'strict' })
    const duplicate = await act('start', { title: '重复标题', brief: '替换原文', preset: 'fast' })
    const afterDuplicate = await cx.request('/api/flowgate/state?sessionId=' + sid)
    check('流程完整独立保存原文，重复启动被拒绝', () => {
      assert.equal(started.status, 200)
      assert.equal(started.body.title, '语义标题')
      assert.equal(started.body.brief, brief)
      // 需求整理稿已废弃：快照里不能再带这个字段，需求依据只有 brief。
      assert.equal('summary' in started.body, false)
      assert.equal(duplicate.status, 409)
      assert.match(duplicate.body.error, /当前会话已经有一条进行中的流程/)
      assert.equal(afterDuplicate.body.id, started.body.id)
      assert.equal(afterDuplicate.body.brief, brief)
      assert.equal('summary' in afterDuplicate.body, false)
      assert.equal(afterDuplicate.body.preset, 'strict')
      assert.equal(started.body.scope.frozen, false)
      assert.equal('writeGrants' in started.body, false)
      for (const stage of Object.keys(chosen)) assert.equal(started.body.stageConfigs[stage].source, 'workspace')
      assert.deepEqual(started.body.stageConfigs.S1.ids, defaults.S1.defaults.strict)
      assert.ok(started.body.directions.every((item) => !('writeGranted' in item)))
      assert.match(cx.delivered[0].message.content.map((item) => item.text).join('\n'), /执行标记 S1/)
      assert.match(cx.delivered[0].message.content.map((item) => item.text).join('\n'), /完整保留需求原文/)
      // 需求依据只能来自原文：唤醒消息里出现 brief 首行，而不是把标题当成需求描述。
      const wake = cx.delivered[0].message.content.map((item) => item.text).join('\n')
      assert.match(wake, /需求原文含路径 src\/a\.js 与数字 123/)
      assert.match(wake, /需求分析以「需求原文」为唯一依据/)
      assert.equal(wake.includes('需求整理稿'), false)
    })
    const status = await cx.tool('flowgate_status', {})
    const page = await post('flows', { workspaceId })
    check('S1 消费工作区需求规则，当前流程全文与历史短摘要独立', () => {
      assert.match(status.summary, /执行标记 S1/)
      assert.equal(page.body.currentFlow.brief, brief)
      assert.equal(page.body.currentFlow.summary, undefined)
      assert.equal(page.body.flows.find((flow) => flow.id === started.body.id).brief, brief.slice(0, 200))
      assert.equal(page.body.flows.find((flow) => flow.id === started.body.id).summary, undefined)
      assert.equal(started.body.stage, 'S1')
    })
    for (const [stage, id] of Object.entries(chosen)) {
      const action = { S1: 'toggleAnalysisRule', S2: 'toggleRule', S3: 'toggleAngle', S4: 'toggleDirection' }[stage]
      const changed = await act(action, { id, enabled: false })
      assert.equal(changed.status, 200)
      assert.equal(changed.body.stageConfigs[stage].source, 'flow')
      assert.ok(!changed.body.stageConfigs[stage].ids.includes(id))
    }
    const analysisAdded = await act('addAnalysisRule', { name: '本次需求补充', points: ['仅本次启用的需求要点'] })
    check('S1 新增需求规则仅作用本次流程，保留工作区配置', () => {
      assert.equal(analysisAdded.status, 200)
      assert.ok(analysisAdded.body.stageConfigs.S1.items.some((item) => item.name === '本次需求补充' && item.points[0] === '仅本次启用的需求要点'))
      assert.equal(analysisAdded.body.stageConfigs.S1.source, 'flow')
      assert.equal(readFileSync(configFile, 'utf8'), savedRaw)
    })
    const followed = await act('followStageDefaults', { stage: 'S3' })
    check('本次选择优先于工作区，恢复跟随只清指定阶段覆盖', () => {
      assert.equal(followed.body.stageConfigs.S3.source, 'workspace')
      assert.deepEqual(followed.body.stageConfigs.S3.ids, stages.S3.ids)
      for (const stage of ['S1', 'S2', 'S4']) assert.equal(followed.body.stageConfigs[stage].source, 'flow')
      assert.equal(readFileSync(configFile, 'utf8'), savedRaw)
      assert.equal('writeGrants' in followed.body, false)
    })
    const reset = await post('rules', { workspaceId, stages: { ...stages, S2: null } })
    await act('followStageDefaults', { stage: 'S2' })
    check('只重置 S2 时其他阶段配置及内置编辑保留', () => {
      assert.equal(reset.body.rules.stages.S2.configured, false)
      for (const stage of ['S1', 'S3', 'S4']) assert.deepEqual(reset.body.rules.stages[stage], saved.body.rules.stages[stage])
      assert.equal(existsSync(configFile), true)
    })
    const restoredBuiltin = await post('rules', { workspaceId, stages: { ...stages, S2: null, S3: { ...stages.S3, ids: null, edits: [] } } })
    const current = await cx.request('/api/flowgate/state?sessionId=' + sid)
    check('修改工作区默认保持现有流程已采用配置，规则预览展示新目录', () => {
      assert.equal(restoredBuiltin.status, 200)
      assert.deepEqual(current.body.stageConfigs.S3.ids, stages.S3.ids)
      assert.equal(restoredBuiltin.body.rules.stages.S3.catalog.find((item) => item.id === 'correctness').name, '正确性')
      assert.equal(current.body.stageConfigs.S2.source, 'workspace')
    })
    const otherConfig = await post('rules', { workspaceId: otherId })
    check('工作区配置相互隔离且任何阶段配置均不创建 scope 或授权', () => {
      assert.ok(Object.values(otherConfig.body.rules.stages).every((value) => !value.configured))
      assert.equal(existsSync(join(other, '.dsh-flowgate')), false)
      assert.equal(existsSync(join(ws, '.dsh-flowgate', 'scope.json')), false)
      assert.equal(JSON.stringify(JSON.parse(readFileSync(configFile, 'utf8'))).includes('writeGrants'), false)
    })
    const titleHost = makeHost(other, 'long-title-start')
    const longTitle = await titleHost.request('/api/flowgate/action', { sessionId: 'long-title-start', action: 'start', payload: { title: '标'.repeat(500), brief: '标题截断' } })
    check('超长标题按 24 字截断，不写进快照', () => {
      assert.equal(longTitle.status, 200)
      assert.equal(longTitle.body.title.length, 24)
    })
    // 这条流程只是参数校验的载体，立刻结束，免得抢走后面 Hub 的 currentFlow。
    await titleHost.tool('flowgate_cancel', {})
    const tooLong = await titleHost.request('/api/flowgate/action', { sessionId: 'overlong-start', action: 'start', payload: { brief: 'x'.repeat(20001) } })
    check('启动明确拒绝超限需求且不静默截断', () => {
      assert.equal(tooLong.status, 409)
      assert.match(tooLong.body.error, /20000/)
    })
    const restarted = makeHost(ws, sid)
    const loaded = await restarted.request('/api/flowgate/state?sessionId=' + sid)
    check('重启恢复需求原文', () => {
      assert.equal(loaded.body.brief, brief)
      assert.equal(loaded.body.summary, undefined)
    })
    // 旧快照可能还带着已废弃的整理稿字段：读盘时一律丢掉，不能让界面或提示词再用到它。
    const old = storedSnapshot(ws, started.body.id)
    old.summary = '旧版整理稿残留'
    replaceStoredBody(ws, old.id, old)
    const legacyHost = makeHost(ws, sid)
    const legacyPage = await legacyHost.request('/api/flowgate/hub/flows', { workspaceId })
    const legacyPageAgain = await legacyHost.request('/api/flowgate/hub/flows', { workspaceId, pageSize: 1 })
    const legacyState = await legacyHost.request('/api/flowgate/state?sessionId=' + sid)
    check('旧流程的整理稿字段被忽略，详情和 Hub 只给原文', () => {
      assert.equal(legacyState.body.brief, brief)
      assert.equal(legacyState.body.summary, undefined)
      assert.equal(legacyPage.body.flows.find((flow) => flow.id === old.id).summary, undefined)
      assert.equal(legacyPage.body.currentFlow.summary, undefined)
      assert.equal(legacyPage.body.currentFlow.brief, brief)
      assert.deepEqual(legacyPageAgain.body.currentFlow, legacyPage.body.currentFlow)
    })
    // 冷恢复兜底：缺字段、坏字段、无法解析的库行都不能让整个工作台的流程功能崩掉。
    // 数据来源只有库这一处，所以残缺行也只能往库里种——旧 JSON 快照已经不在读取路径上了。
    const brokenId = 'f_broken000001'
    withTestDatabase((db) => {
      // 库行必须带 cwd / cwd_key / live：这三列是「按目录取数」的依据，种行时绕不过去。
      const insert = db.prepare(
        'INSERT INTO flows (id, revision, cwd, cwd_key, session_id, live, body) VALUES (?, 1, ?, ?, ?, 1, ?) ' +
        'ON CONFLICT(id) DO UPDATE SET body=excluded.body',
      )
      insert.run(brokenId, ws, cwdKeyOf(ws), 'broken-session', JSON.stringify({
        // 代数必须是当前代：本项目不保留旧数据兼容层，没有版本号的快照一律不载入（G72）。
        schemaVersion: FLOW_SNAPSHOT_VERSION,
        id: brokenId, sessionId: 'broken-session', cwd: ws, title: '残缺快照',
        // preset 写成 'Fast'（大小写错）：可归一的坏值要被修好；写成 'turbo' 这种认不出的
        // 现在整份拒载（G74，档位不能替用户猜），不再落回 fast。
        preset: 'Fast', stage: 'S9', finished: false,
        stages: { S3: { reviewOverrides: null } },
        scope: 'oops', doc: null, writeGrants: 'nope', shellGrant: true,
      }))
      insert.run('f_noid', ws, cwdKeyOf(ws), null, JSON.stringify({ sessionId: 'x' }))
    })
    const brokenHost = makeHost(ws, 'broken-session')
    const brokenState = await brokenHost.request('/api/flowgate/state?sessionId=broken-session')
    const brokenHub = await brokenHost.request('/api/flowgate/hub/flows', { workspaceId })
    check('AC6 残缺快照冷恢复时补齐结构并撤销授权，无法修复的条目直接丢弃', () => {
      assert.equal(brokenState.status, 200)
      assert.equal(brokenState.body.active, true)
      assert.equal(brokenState.body.stage, 'S1')
      assert.equal(brokenState.body.preset, 'fast')
      // 旧快照里的授权字段一律清洗掉：权限只有一个来源，就是冻结 scope 的 commands 清单。
      assert.equal('shellGrant' in brokenState.body, false)
      assert.equal('writeGrants' in brokenState.body, false)
      assert.equal(brokenHub.status, 200, JSON.stringify(brokenHub.body))
      assert.equal(brokenHub.body.flows.some((flow) => flow.id === 'f_noid'), false)
    })
  } finally {
    fs.renameSync = originalRename; syncBuiltinESMExports()
    if (previousHome === undefined) delete process.env.DSH_FLOWGATE_HOME
    else process.env.DSH_FLOWGATE_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
}

// 权限只有一个来源：S1 批准过的 scope.commands 清单。冷恢复不复活任何授权，
// 旧快照里残留的授权字段一律清洗，测试子代理也只看清单。
{
  const root = mkdtempSync(join(tmpdir(), 'flowgate-scope-only-'))
  const ws = join(root, 'workspace'), other = join(root, 'other')
  mkdirSync(ws); mkdirSync(other)
  const previousHome = process.env.DSH_FLOWGATE_HOME
  process.env.DSH_FLOWGATE_HOME = join(root, 'home')
  const sid = 'scope-only', foreignSid = 'scope-only-other'
  const sessionDirs = new Map([[sid, ws], [foreignSid, other]])
  const services = { sessions: { get: (id) => ({ header: { id, cwd: sessionDirs.get(id) ?? ws } }) } }
  let cx = makeHost(ws, sid, { services })
  const post = (route, body) => cx.request('/api/flowgate/hub/' + route, body)
  const act = (action, payload, id = sid) => cx.request('/api/flowgate/action', { sessionId: id, action, payload })
  const state = (id = sid) => cx.request('/api/flowgate/state?sessionId=' + encodeURIComponent(id))
  // 这套用例验证每步都要人点的手动门禁；fast 档默认自动通过，启动后显式切回来。
  const call = async (name, args, id = sid) => {
    const prepared = withGrill(name, args)
    const value = await cx.tools.get(name).execute(prepared, {
      name, arguments: prepared, agent: { session: { header: { id, cwd: sessionDirs.get(id) } } },
    })
    if (name === 'flowgate_start') assert.equal((await act('setGateMode', { mode: 'manual' }, id)).status, 200)
    return value
  }
  try {
    for (const path of [ws, other]) assert.equal((await registerHubWorkspace(cx, path)).status, 200)
    for (const id of [sid, foreignSid]) {
      await call('flowgate_start', { title: '清单是唯一权限', preset: 'fast' }, id)
      const doc = call('flowgate_doc', { html: '<html><body>清单</body></html>', scope: {
        commands: ['npm test'], files_expected_to_change: ['src/auth/session.ts'], capabilities: ['清单放行'],
        out_of_scope_explicitly: [],
        acceptance_criteria: [{ id: 'AC-1', when: '清单命中', then: '放行', verification: { method: 'unit', procedure: '执行清单内的命令并检查守卫结果', commands: ['npm test'] } }],
      } }, id)
      await tick(); assert.equal((await act('doc', { decision: 'approve' }, id)).status, 200); await doc
      const dev = call('flowgate_gate', {}, id)
      await tick(); assert.equal((await act('gate', { decision: 'pass' }, id)).status, 200); await dev
      // 零发现角度要有本轮读取痕迹（G63）：这条用例验的是权限来源，不是读取判定。
      // 读取痕迹按「流程根 + 相对路径」记，所以这次守卫调用必须带该会话自己的 cwd。
      const dir = sessionDirs.get(id) ?? ws
      seedReviewSource(dir)
      await cx.handlers.get('tools/pre-execute')(
        { name: 'read', arguments: { file_path: 'src/auth/session.ts' }, agent: { session: { header: { id, cwd: dir } } }, signal: undefined },
        async () => ({ kind: 'allow' }),
      )
      const review = call('flowgate_review', { angles: [{ id: 'correctness', name: '正确性', verdict: 'pass', findings: [] }] }, id)
      await tick(); assert.equal((await act('gate', { decision: 'pass' }, id)).status, 200); await review
    }
    const initial = (await state()).body
    check('两个工作区都进到 S4，视图里没有任何授权字段', () => {
      assert.equal(initial.stage, 'S4')
      assert.equal('shellGrant' in initial, false)
      assert.equal('writeGrants' in initial, false)
      assert.equal('directionWriteDeclared' in initial, false)
      for (const dir of initial.directions) {
        assert.equal('needsWrite' in dir, false)
        assert.equal('writeGranted' in dir, false)
      }
    })
    // 旧版本留在磁盘上的授权字段：冷恢复必须清洗，不能靠「上次勾过」继续放行。
    const legacy = storedSnapshot(ws, initial.id)
    legacy.shellGrant = true
    legacy.writeGrants = ['smoke']
    legacy.directionWriteDeclared = ['smoke']
    replaceStoredBody(ws, initial.id, legacy)
    cx = makeHost(ws, sid, { services })
    const restored = (await state()).body
    check('旧快照里的授权字段冷恢复后被清洗', () => {
      assert.equal(restored.stage, 'S4')
      assert.equal('shellGrant' in restored, false)
      assert.equal('writeGrants' in restored, false)
      assert.equal('directionWriteDeclared' in restored, false)
      assert.equal(storedSnapshot(ws, initial.id).shellGrant, undefined)
    })
    // 测试子代理同样只看清单：登记里根本没有权限位可传。
    const service = currentService()
    service.registerChild(sid, 'scope-only-child', { flowId: restored.id, directionId: restored.directions[0].id })
    const childExec = (command) => ({ name: 'ops_bash', arguments: { command },
      agent: { session: { header: { id: 'scope-only-child', cwd: ws } } } })
    const childIn = service.childDenial(childExec('npm test'))
    const childOut = service.childDenial(childExec('npm publish'))
    check('测试子代理只按 scope 清单放行，没有别的权限位', () => {
      assert.equal(childIn, null)
      assert.ok(childOut)
      assert.match(String(childOut), /scope\.commands/)
    })
  } finally {
    if (previousHome === undefined) delete process.env.DSH_FLOWGATE_HOME
    else process.env.DSH_FLOWGATE_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
}

// 需求整理只借用工作区已有模型：无会话创建、流程落盘、工具调用或 Agent 唤醒。
{
  const root = mkdtempSync(join(tmpdir(), 'flowgate-prepare-'))
  const ws = join(root, 'workspace'), foreign = join(root, 'foreign')
  mkdirSync(ws); mkdirSync(foreign)
  const previousHome = process.env.DSH_FLOWGATE_HOME
  process.env.DSH_FLOWGATE_HOME = join(root, 'home')
  const live = [
    { header: { id: 'foreign', cwd: foreign } },
    { header: { id: 'same-workspace', cwd: ws } },
    { header: { id: 'missing-model', cwd: ws } },
    { header: { id: 'child', cwd: ws, delegationDepth: 1 } },
  ]
  const calls = [], streams = []
  let created = 0, delivered = 0, modelFails = false
  let modelResult = { title: '工作区模型生成标题' }
  const services = {
    sessions: { list: () => live, get: (id) => live.find((session) => session.header.id === id), create() { created++; throw new Error('不许创建会话') } },
    agents: { get: (id) => ({ model: { current: () => id === 'missing-model' ? undefined : { provider: 'fixture-provider', model: 'fixture-' + id } }, followup() { delivered++ } }) },
    agentDefaultModel: { currentSelection: () => ({ provider: 'default-provider', model: 'default-model' }) },
    llm: { async prepareCall(config, signal) {
      calls.push({ config, signal })
      if (modelFails) throw new Error('credential secret-forbidden')
      return { config: { ...config, maxTokens: 2048 }, async *stream(options) {
        streams.push(options)
        yield { type: 'text-delta', index: 0, text: JSON.stringify(modelResult) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      } }
    } },
  }
  const cx = makeHost(ws, 'prepare-view', { services })
  const post = (route, body) => cx.request('/api/flowgate/hub/' + route, body)
  try {
    const workspaceId = (await registerHubWorkspace(cx, ws)).body.member.id
    const brief = '  原文含路径 src/a.js\n保留 123 与约束。\n '
    const prepared = await post('prepare', { workspaceId, brief })
    const state = await cx.request('/api/flowgate/state?sessionId=prepare-view')
    const page = await post('flows', { workspaceId })
    check('prepare 优先当前工作区已有模型，跳过其他工作区和子会话且不创建流程', () => {
      assert.equal(prepared.status, 200)
      assert.deepEqual(prepared.body, { title: '工作区模型生成标题', status: 'ready' })
      assert.equal(calls.length, 1)
      assert.equal(calls[0].config.model, 'fixture-same-workspace')
      assert.equal(streams[0].sessionId, 'same-workspace')
      assert.deepEqual(streams[0].tools, [])
      assert.equal(streams[0].maxTokens, 2048)
      assert.equal(JSON.parse(streams[0].messages[0].content[0].text).brief, brief)
      // 提示词本身必须带上会话标题的口径，否则模型只会照着原文首句复述。
      assert.equal(streams[0].system, SYSTEM_PROMPT)
      assert.match(streams[0].system, /会话标题/)
      assert.match(streams[0].system, /名词短语/)
      assert.match(streams[0].system, /4 到 12 个字/)
      assert.match(streams[0].system, /只输出一个 JSON 对象/)
      assert.equal(state.body.active, false)
      assert.equal(page.body.total, 0)
      assert.equal(created, 0)
      assert.equal(delivered, 0)
      assert.equal(existsSync(join(ws, '.dsh-flowgate')), false)
    })
    check('标题生成期限固定为 6000ms', () => {
      assert.equal(TIMEOUT_MS, 6_000)
    })
    for (const value of [null, [], {}, 1, false]) assert.equal((await post('prepare', { workspaceId, brief: value })).status, 400)
    assert.equal((await post('prepare', { workspaceId, brief: 'x'.repeat(20001) })).status, 400)
    assert.equal((await post('prepare', { workspaceId: '', brief })).status, 400)
    assert.equal((await post('prepare', { workspaceId: 1, brief })).status, 400)
    const maxInput = 'x'.repeat(20000)
    const maximum = await post('prepare', { workspaceId, brief: maxInput })
    check('prepare 拒绝非法需求和未登记路径，20000字符边界原样交给模型', () => {
      assert.equal(maximum.status, 200)
      assert.equal(calls.length, 2)
      assert.equal(JSON.parse(streams[1].messages[0].content[0].text).brief, maxInput)
    })
    // 标题只做形式收敛：带标点、带编号、超长时按同一规则清洗；空标题或带「整理稿」
    // 字样的答案整次降级，绝不让脏标题进快照。
    for (const [label, value, expected, status] of [
      ['带句末标点', '会话过期检测。', '会话过期检测', 'ready'],
      ['带 Markdown 前缀与引号', '## 「导出报表」', '导出报表', 'ready'],
      ['超长标题截断', '会'.repeat(40), '会'.repeat(24), 'ready'],
      ['空标题降级', '   ', '', 'fallback'],
      ['整理稿字样降级', '需求整理稿', '', 'fallback'],
      ['非字符串标题降级', 42, '', 'fallback'],
    ]) {
      modelResult = { title: value }
      const result = await post('prepare', { workspaceId, brief: '会话过期后请求返回 401。' })
      check('标题形式收敛：' + label, () => {
        assert.equal(result.status, 200)
        assert.equal(result.body.status, status)
        assert.equal(result.body.title, status === 'ready' ? expected : '会话过期后请求返回 401')
      })
    }
    modelResult = { title: '会话模型标题' }
    const sessionBrief = '目标：保留全部需求。'
    const bySession = await post('prepare', { sessionId: 'foreign', brief: sessionBrief })
    check('会话入口按真实会话选择模型，无须先登记工作区', () => {
      assert.equal(bySession.status, 200)
      assert.equal(bySession.body.status, 'ready')
      assert.equal(bySession.body.title, '会话模型标题')
      assert.equal(streams.at(-1).sessionId, 'foreign')
      assert.equal(JSON.parse(streams.at(-1).messages[0].content[0].text).brief, sessionBrief)
    })
    const beforeInvalid = calls.length
    for (const invalid of [undefined, '', 'not-a-session']) {
      const rejected = await post('prepare', { sessionId: invalid, brief: sessionBrief })
      assert.equal(rejected.status, 400)
    }
    assert.equal((await post('prepare', { sessionId: 'foreign', workspaceId, brief: sessionBrief })).status, 400)
    check('无效会话和未登记的显式路径不得触发模型或流程', () => {
      assert.equal(calls.length, beforeInvalid)
      assert.equal(created, 0)
      assert.equal(delivered, 0)
    })
    modelFails = true
    const fallback = await post('prepare', { workspaceId, brief: '  # 本地标题。\n\n\n保留原文 456  ' })
    check('模型不可用时标题回落到原文首个非空行，原始错误不进用户消息', () => {
      assert.equal(fallback.status, 200)
      assert.equal(fallback.body.status, 'fallback')
      assert.equal(fallback.body.title, '本地标题')
      assert.equal(fallback.body.summary, undefined)
      assert.equal(JSON.stringify(fallback.body).includes('secret-forbidden'), false)
      assert.equal(created, 0)
      assert.equal(delivered, 0)
      assert.equal(existsSync(join(ws, '.dsh-flowgate')), false)
    })
  } finally {
    if (previousHome === undefined) delete process.env.DSH_FLOWGATE_HOME
    else process.env.DSH_FLOWGATE_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
}

// 直接调用公开 helper，避免期限替身经过 Hub 的文件或 JSON 请求链路。
{
  const realNow = performance.now.bind(performance)
  const immediateContext = (title) => ({
    agentDefaultModel: { currentSelection: () => ({ provider: 'fixture', model: 'fixture' }) },
    llm: {
      async prepareCall(config) {
        return {
          config,
          async *stream() {
            yield { type: 'text-delta', index: 0, text: JSON.stringify({ title }) }
            yield { type: 'finish', reason: { kind: 'stop' } }
          },
        }
      },
    },
  })

  // 标题只解析一个字段：两万字的原文也必须在一瞬间走完，不能因为体积卡在解析或截断上。
  for (const [label, brief, title] of [
    ['中文原文达到合法上限', '中'.repeat(20_000), '会话过期检测'],
    // 19991 + ' src/x.md' 正好 20000：卡在合法上限，不再是 20004 那种越界请求。
    ['最大中文文本附真实相对路径', '中'.repeat(19_991) + ' src/x.md', '修复路径解析'],
    ['超长标题按 24 字截断', '需求。', '会'.repeat(40)],
    ['英文需求给英文标题', 'Add session expiry detection.', 'Session expiry'],
  ]) {
    const ctx = immediateContext(title)
    const started = realNow()
    const result = await prepareRequirement(ctx, { brief })
    const elapsed = realNow() - started
    check('标题生成性能：' + label, () => {
      assert.equal(result.status, 'ready')
      assert.equal(result.title, title.length > 24 ? title.slice(0, 24) : title)
      assert.ok(elapsed < 2_000, label + ' 用时 ' + elapsed.toFixed(2) + 'ms，必须低于2000ms')
    })
    console.log('       性能耗时：' + elapsed.toFixed(2) + 'ms')
  }

  async function deadlineProbe(phase, elapsed, { invalidJson = false } = {}) {
    const brief = '原始需求。'
    const payload = invalidJson ? '{' : JSON.stringify({ title: '需求标题' })
    const origin = 40_000
    let logicalNow = origin
    let signal
    let streamCalls = 0
    let nextCalls = 0
    let closed = 0
    let result
    const events = []
    const timers = []
    const restores = []
    const perf = globalThis.performance
    const originalParse = JSON.parse
    const properties = [
      [globalThis, 'performance'],
      [perf, 'now'],
      [globalThis, 'setTimeout'],
      [globalThis, 'clearTimeout'],
      [JSON, 'parse'],
    ].map(([object, key]) => ({ object, key, descriptor: Object.getOwnPropertyDescriptor(object, key) }))

    function reach(event) {
      events.push(event)
      if (event === 'prepare') logicalNow = origin + 4_500
      if (event === phase) logicalNow = origin + elapsed
    }

    function replace(object, key, value) {
      const descriptor = Object.getOwnPropertyDescriptor(object, key)
      Object.defineProperty(object, key, { configurable: true, writable: true, value })
      restores.push(() => {
        if (descriptor) Object.defineProperty(object, key, descriptor)
        else Reflect.deleteProperty(object, key)
      })
    }

    try {
      replace(perf, 'now', () => logicalNow)
      // 不执行定时器回调：逻辑期限必须独立发现同步工作已超时。
      replace(globalThis, 'setTimeout', (callback, delay) => {
        const timer = { callback, delay, cleared: false, unref() { return this } }
        timers.push(timer)
        return timer
      })
      replace(globalThis, 'clearTimeout', (timer) => { timer.cleared = true })
      replace(JSON, 'parse', function (text, ...args) {
        try {
          return Reflect.apply(originalParse, this, [text, ...args])
        } finally {
          // 原生解析成功和抛错都在完成这个响应时推进时间。
          if (text === payload) reach('json')
        }
      })
      const ctx = {
        agentDefaultModel: { currentSelection: () => ({ provider: 'fixture', model: 'fixture' }) },
        llm: {
          async prepareCall(config, receivedSignal) {
            signal = receivedSignal
            await Promise.resolve()
            reach('prepare')
            return {
              config,
              stream(options) {
                assert.equal(options.signal, signal)
                streamCalls++
                reach('stream-open')
                const cut = Math.floor(payload.length / 2)
                const steps = [
                  ['first', { type: 'text-delta', index: 0, text: payload.slice(0, cut) }],
                  ['chunk', { type: 'text-delta', index: 0, text: payload.slice(cut) }],
                  ['finish', { type: 'finish', reason: { kind: 'stop' } }],
                ]
                let index = 0
                return {
                  [Symbol.asyncIterator]() { return this },
                  next() {
                    nextCalls++
                    const step = steps[index++]
                    if (!step) return Promise.resolve({ done: true })
                    reach(step[0])
                    return Promise.resolve({ done: false, value: step[1] })
                  },
                  return() {
                    closed++
                    return Promise.resolve({ done: true })
                  },
                }
              },
            }
          },
        },
      }
      result = await prepareRequirement(ctx, { brief })
    } finally {
      for (let index = restores.length - 1; index >= 0; index--) restores[index]()
      // 同时比较函数和自有属性；原型上的now不能被恢复成新增自有属性。
      for (const { object, key, descriptor } of properties) {
        assert.deepEqual(Object.getOwnPropertyDescriptor(object, key), descriptor, key + '替身未完整恢复')
      }
      assert.equal(globalThis.performance, perf)
      assert.equal(JSON.parse, originalParse)
    }
    return { result, signal, events, timers, streamCalls, nextCalls, closed, brief }
  }

  // 所有替身串行安装、finally恢复，断言与日志在恢复后运行。
  for (const [label, phase, elapsed, invalidJson, expected] of [
    ['JSON完成5999ms仍成功', 'json', 5_999, false, 'ready'],
    ['prepare完成6000ms中止且不开始流', 'prepare', 6_000, false, 'fallback'],
    ['stream返回6000ms中止且不读取', 'stream-open', 6_000, false, 'fallback'],
    ['中途片段6000ms中止并关闭流', 'chunk', 6_000, false, 'fallback'],
    ['finish完成6000ms中止并关闭流', 'finish', 6_000, false, 'fallback'],
    ['JSON成功解析6000ms仍按超时降级', 'json', 6_000, false, 'fallback'],
    ['JSON抛错6000ms优先超时文案', 'json', 6_000, true, 'fallback'],
  ]) {
    const probe = await deadlineProbe(phase, elapsed, { invalidJson })
    check('标题生成统一期限：' + label, () => {
      assert.equal(probe.result.status, expected)
      assert.ok(probe.events.includes(phase))
      assert.ok(probe.timers.length > 0)
      assert.ok(probe.timers.every((timer) => timer.cleared))
      if (expected === 'ready') {
        assert.equal(probe.result.title, '需求标题')
        assert.equal(probe.signal.aborted, false)
      } else {
        assert.equal(probe.result.title, '原始需求')
        assert.equal(probe.result.message, '标题生成超时，已回落为本地取值。')
        assert.equal(probe.signal.aborted, true)
        assert.equal(probe.signal.reason?.code, 'timeout')
      }
      if (phase === 'prepare') {
        assert.equal(probe.streamCalls, 0)
        assert.equal(probe.nextCalls, 0)
        assert.equal(probe.closed, 0)
      } else if (phase === 'stream-open') {
        assert.equal(probe.streamCalls, 1)
        assert.equal(probe.nextCalls, 0)
        assert.equal(probe.closed, 0)
      } else {
        assert.equal(probe.streamCalls, 1)
        assert.ok(probe.nextCalls > 0)
        assert.equal(probe.closed, 1)
      }
    })
  }

// ---------------------------------------------------------------------------
// 部分重跑：回退只重置受影响阶段，已通过的结论留下来复用。
// ---------------------------------------------------------------------------

{
  const sid = 'sess-carry'
  const cwd = workspace(sid)
  const cx = makeHost(cwd, sid)
  const act = (action, payload) => cx.request('/api/flowgate/action', { sessionId: sid, action, payload })
  const state = () => cx.request('/api/flowgate/state?sessionId=' + sid)
  const round = async (name, args, payload) => {
    const pending = cx.tool(name, args)
    await tick()
    const done = await act('gate', payload)
    assert.equal(done.status, 200, JSON.stringify(done.body))
    return pending
  }

  await cx.tool('flowgate_start', { title: '部分重跑', preset: 'fast' })
  const doc = cx.tool('flowgate_doc', {
    html: '<html><body><p>复用</p></body></html>',
    recommendedPreset: 'fast',
    reason: '验部分重跑',
    scope: {
      commands: [], files_expected_to_change: ['src/auth/session.ts'],
      capabilities: ['会话过期检测'],
      out_of_scope_explicitly: ['OAuth'],
      acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }],
    },
  })
  await tick()
  await act('doc', { decision: 'approve' })
  await doc

  await round('flowgate_gate', {}, { decision: 'pass' })
  // 零发现角度要有本轮读取痕迹（G63）：这条用例验的是部分重跑，不是读取判定。
  seedReviewSource(cwd)
  await cx.guard('read', { file_path: 'src/auth/session.ts' })
  await round('flowgate_review', {
    angles: [{ id: 'correctness', name: '正确性', verdict: 'pass', findings: [] }],
  }, { decision: 'pass' })



  // 环境受限的测试点必须写明原因，否则「排除」就是绕过验收的后门。
  let exclusionError = null
  try {
    await cx.tool('flowgate_test', {
      directions: [{ id: 'smoke', name: '冒烟验证', points: [{ point: '迁移后回滚可恢复', result: 'excluded' }] }],
    })
  } catch (error) {
    exclusionError = error
  }
  check('环境受限的测试点缺原因时被拒', () => {
    assert.match(String(exclusionError?.message), /必须用 excludeReason 写明环境限制原因/)
  })

  const testDirections = plannedTestResults((await state()).body.directions)
  Object.assign(testDirections[0].points[1], { result: 'excluded', excludeReason: '沙箱没有数据库，无法执行迁移' })
  const excludedTest = cx.tool('flowgate_test', { directions: testDirections })
  await tick()
  const uncoveredGate = await act('gate', { decision: 'pass' })
  check('环境排除与缺失 AC 证据不能默认验收通过', () => {
    assert.equal(uncoveredGate.status, 409)
    assert.match(uncoveredGate.body.error, /acceptUncovered/)
  })
  const doneGate = await act('gate', {
    ...testClosurePayload((await state()).body, true, '测试报告仅提供了方向要点，缺少验收标准的执行证据'),
    decision: 'pass', acceptUncovered: true, acceptExcluded: true, acceptanceNote: '环境受限项已确认，其余要点通过',
  })
  await excludedTest
  check('环境受限的点显式排除并单独计数', () => {
    assert.equal(doneGate.status, 200)
    assert.equal(doneGate.body.test.excluded, 1)
    assert.equal(doneGate.body.test.directions[0].points[1].result, 'excluded')
    assert.match(doneGate.body.test.directions[0].points[1].excludeReason, /沙箱/)
  })
}
}

// ---------------------------------------------------------------------------
// 需求原文是 S1 唯一的分析依据：类型写错时必须报错，不能静默当空串。
// 这条校验在 createFlow 里、不在 pre-execute 钩子上，所以要真的调工具。
// 放在最后单独起一个 host：currentService 是模块级单例，中途再 apply 会顶掉前面的实例。
// ---------------------------------------------------------------------------
{
  const cwd = workspace('sess-typecheck')
  const typeCtx = makeHost(cwd, 'sess-typecheck')
  const startWith = (args) => typeCtx.tool('flowgate_start', args).catch((error) => error)
  const badBrief = await startWith({ title: '类型校验', brief: 12345 })
  // 整理稿参数已废弃：传进来也不会落进快照，需求依据只有 brief。
  const staleSummary = await startWith({ title: '类型校验', brief: '正常需求', summary: { a: 1 } })
  const staleState = await typeCtx.request('/api/flowgate/state?sessionId=sess-typecheck')
  check('需求原文的类型错误被拒绝，整理稿参数不再落进快照', () => {
    assert.match(String(badBrief?.message ?? badBrief), /需求原文必须是字符串/)
    // summary 已从 flowgate_start 的入参删掉：真传了也只当多余字段丢掉，
    // 流程照常启动，快照里只有 brief 原文这一份需求文本。
    assert.equal(staleSummary.stage, 'S1')
    assert.equal(staleState.body.brief, '正常需求')
    assert.equal('summary' in staleState.body, false)
  })
  await typeCtx.tool('flowgate_cancel', {})
}

// ---------------------------------------------------------------------------
// AC4 的 S1 那一半与 AC6 的冷恢复那一半：授权字段可以跨阶段存活，
// 但放行永远按阶段判定；冷恢复则一律清除，不静默继承。
// 放在最后单独起 host：currentService 是模块级单例，中途再 apply 会顶掉前面的实例。
// ---------------------------------------------------------------------------
{
  const grantCwd = mkdtempSync(join(tmpdir(), 'flowgate-s1-grant-'))
  try {
    const sx = makeHost(grantCwd, 'sess-s1-grant')
    await sx.tool('flowgate_start', { title: '回退到 S1 的授权口径', preset: 'fast' })
    const s1Doc = sx.tool('flowgate_doc', {
      html: '<html><body><p>回退授权</p></body></html>',
      scope: {
        commands: [], files_expected_to_change: ['src/s1.ts'],
        capabilities: ['改 s1.ts'],
        out_of_scope_explicitly: [],
        acceptance_criteria: [{ id: 'AC-1', when: '退回 S1', then: '变更性命令仍被拒', verification: { method: 'manual', procedure: '在退回需求分析后尝试执行变更性命令并检查拒绝结果' } }],
      },
    })
    await tick()
    await sx.request('/api/flowgate/action', { sessionId: 'sess-s1-grant', action: 'doc', payload: { decision: 'approve' } })
    await s1Doc
    const s1Grant = await sx.request('/api/flowgate/action', { sessionId: 'sess-s1-grant', action: 'toggleShellGrant', payload: { enabled: true } })
    // S2 直接退回 S1：权限只来自冻结 scope 的清单，回退不该留下任何授权残留。
    const s1View = (await sx.request('/api/flowgate/state?sessionId=sess-s1-grant')).body
    const s1Back = await sx.request('/api/flowgate/action', { sessionId: 'sess-s1-grant', action: 'gate', payload: {
      decision: 'back', to: 'S1', trigger: 'user', expected: { flowId: s1View.id, stage: s1View.stage, revision: s1View.rollbackRevision },
    } })
    const s1Shell = await sx.guard('bash', { command: 'npm run build' })
    check('AC4 退回 S1 后变更性 shell 仍被拒，且没有授权字段', () => {
      assert.equal(s1Grant.status, 409, '授权开关已退场，S1 里也不该存在')
      assert.equal(s1Back.body.stage, 'S1')
      assert.equal('shellGrant' in s1Back.body, false)
      assert.equal(s1Shell.kind, 'deny')
      assert.match(s1Shell.reason, /只允许只读 shell 命令/)
    })

    // AC6 冷恢复：快照里不会有授权字段，新宿主读出来的视图也不该凭空多出来。
    const cold = makeHost(grantCwd, 'sess-s1-grant')
    const coldState = await cold.request('/api/flowgate/state?sessionId=sess-s1-grant')
    check('AC6 结构完好的快照冷恢复后没有授权字段', () => {
      assert.equal(coldState.body.active, true)
      assert.equal(coldState.body.stage, 'S1')
      assert.equal('shellGrant' in coldState.body, false)
      assert.equal('writeGrants' in coldState.body, false)
    })
  } finally {
    rmSync(grantCwd, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// A 档纯解析命令 + scope 命令清单：这两条决定用户还要不要勾授权。
// 纯解析命令不执行仓库代码，任何阶段都放行；清单内的命令在 S1 批准 scope 时
// 一并过目，S2 / S4 直接放行，清单外的变更性命令仍走原来的开关。
// 放在最后单独起 host：currentService 是模块级单例，中途再 apply 会顶掉前面的实例。
// ---------------------------------------------------------------------------
{
  const cmdCwd = mkdtempSync(join(tmpdir(), 'flowgate-scope-cmd-'))
  try {
    mkdirSync(join(cmdCwd, 'test'))
    writeFileSync(join(cmdCwd, 'test/host.test.mjs'), '')
    writeFileSync(join(cmdCwd, 'package.json'), JSON.stringify({ scripts: { test: 'node --version', build: 'node --version' } }))
    const cx = makeHost(cmdCwd, 'sess-scope-cmd')
    const act = (action, payload) => cx.request('/api/flowgate/action', { sessionId: 'sess-scope-cmd', action, payload })
    await cx.tool('flowgate_start', { title: 'scope 命令清单', preset: 'fast' })

    const s1Parse = await cx.guard('bash', { command: 'node --check lib/index.js' })
    const s1Tsc = await cx.guard('bash', { command: 'tsc --noEmit -p tsconfig.json' })
    const s1Build = await cx.guard('bash', { command: 'npm run build' })
    const s1Sneak = await cx.guard('bash', { command: 'node --check a.js; rm -rf src' })
    check('A 档纯解析命令不需要授权就放行，夹带逃逸的照样拒', () => {
      assert.equal(s1Parse.kind, 'allow', JSON.stringify(s1Parse))
      assert.equal(s1Tsc.kind, 'deny', JSON.stringify(s1Tsc))
      assert.equal(s1Build.kind, 'deny')
      assert.equal(s1Sneak.kind, 'deny')
      assert.match(s1Sneak.reason, /任意代码|无法核对/)
    })
    // 只读白名单与纯解析不再只认 node：登记表里有哪个生态，就放行哪个生态的版本探测与语法检查。
    const multiVersion = await cx.guard('bash', { command: 'php --version' })
    const multiVersionPy = await cx.guard('bash', { command: 'python --version' })
    const multiWhich = await cx.guard('bash', { command: 'command -v php' })
    const multiLint = await cx.guard('bash', { command: 'php -l index.php' })
    const multiSyntax = await cx.guard('bash', { command: 'bash -n deploy.sh' })
    // 内联执行是任意代码执行：php -r 原来根本不在名单里，一路放行。
    const multiInline = await cx.guard('bash', { command: "php -r 'unlink(1);'" })
    const multiPwsh = await cx.guard('bash', { command: 'pwsh -Command Get-Item .' })
    check('版本探测与语法检查按生态放行，内联执行一律拒', () => {
      for (const item of [multiVersion, multiVersionPy, multiWhich, multiLint, multiSyntax]) {
        assert.equal(item.kind, 'allow', JSON.stringify(item))
      }
      for (const item of [multiInline, multiPwsh]) {
        assert.equal(item.kind, 'deny', JSON.stringify(item))
        assert.match(item.reason, /任意代码|无法核对/)
      }
    })

    const cmdHtml = '<html><body><p>命令清单</p></body></html>'
    const cmdScope = (commands) => ({
      files_expected_to_change: ['src/cmd.ts'],
      commands,
      capabilities: ['改 cmd.ts'],
      out_of_scope_explicitly: [],
      acceptance_criteria: [{ id: 'AC-1', when: '清单内命令', then: '不需要授权', verification: { method: 'manual', procedure: '执行已登记命令，检查是否直接放行' } }],
    })
    // 无效条目包括空、超长、含逃逸或换行、后缀含控制字符、超量。
    // 全部在提交时拒绝，不留待批准文档。
    for (const [commands, marker] of [
      [['   '], /空命令条目/],
      [['x'.repeat(400)], /超过 300 字/],
      [['node -e "process.exit(0)"'], /永远不会被放行/],
      // 引号不改变参数含义：git 收到的还是 --output，写成 "--output=x" 一样会写盘。
      // 录入与执行都看「去掉引号之后的那串参数」，否则加一对引号就能绕过。
      [['git diff "--output=evil.patch"'], /永远不会被放行/],
      [['bash -c "rm -rf src"'], /永远不会被放行/],
      // 换行是命令分隔符：一条条目里写两条命令，放行的永远只是第一行。
      [['npm run build\nrm -rf src'], /换行/],
      // 换行落在目录后缀前面也得拦：后缀正则的 `\s+\[` 会把那个换行当成空白吃掉，
      // 只按剥完后缀的 command 判，剥出来是单行的 `npm run build`，含换行的原文就安静存进清单了。
      [['npm run build\n[packages/web]'], /换行/],
      [['npm run build\r\n'], /换行/],
      // 后缀里的控制字符会拼出一个永远算不出来的目录名：commandDirKey 得到的是真实路径，
      // 带制表符的目录名和任何真实 cwd 都比不上——条目看着在清单里，执行侧永远拒。
      [['npm run build [a\tb]'], /目录后缀无效/],
      [Array.from({ length: 25 }, (_, index) => 'cmd-' + index), /超过上限 20 条/],
    ]) {
      await assert.rejects(cx.tool('flowgate_doc', { html: cmdHtml, scope: cmdScope(commands) }), marker)
    }
    const cmdRejected = await cx.request('/api/flowgate/state?sessionId=sess-scope-cmd')
    check('无法生效的命令条目在提交时就拒绝，不留待批准文档', () => {
      assert.equal(cmdRejected.body.stage, 'S1')
      assert.equal(cmdRejected.body.doc.pending, false)
    })
    const cmdDoc = cx.tool('flowgate_doc', {
      html: cmdHtml,
      scope: {
        files_expected_to_change: ['src/cmd.ts'],
        // 无效条目必须在 S1 就报错。原来空白与超长会被静默剔掉、`node -e *` 会被安静存下来：
        // 界面显示「已经授权」，实际每次都被逃逸检查拦掉，用户与 Agent 都以为放行过了。
        // G34：`&&` 连起来的只读组合以前连写进清单都不可能（录入用同一道逃逸检查）。
        // 现在录入与执行共用同一套切分：能跑的命令才写得进去，写得进去的也一定跑得起来。
        commands: ['  npm test  ', 'npm test', 'npm run *', 'node test/host.test.mjs', 'git status && git log --oneline -3'],
        capabilities: ['改 cmd.ts'],
        out_of_scope_explicitly: [],
        acceptance_criteria: [{ id: 'AC-1', when: '清单内命令', then: '不需要授权', verification: { method: 'unit', procedure: '执行已登记命令，检查是否直接放行', commands: ['npm test', 'npm run build', 'node test/host.test.mjs', 'git status && git log --oneline -3'] } }],
      },
    })
    await tick()
    const approvedCmd = await act('doc', { decision: 'approve' })
    const submittedCmdDoc = await cmdDoc
    check('scope 命令清单规范化：去空、去重、保留原顺序', () => {
      assert.equal(approvedCmd.status, 200, JSON.stringify({ approval: approvedCmd.body, submitted: submittedCmdDoc }))
      assert.deepEqual(approvedCmd.body.scope.commands, ['npm test', 'npm run *', 'node test/host.test.mjs', 'git status && git log --oneline -3'])
    })

    const listExact = await cx.guard('bash', { command: 'npm test' })
    const listWild = await cx.guard('bash', { command: 'npm run build' })
    const listMiss = await cx.guard('bash', { command: 'npm publish' })
    // 清单里写的是裸 node，机器上跑的是带盘符的 node.exe：这是同一条命令。
    // 不按解释器身份归一化，Agent 照抄 package.json 的 scripts 写清单，到 S2 就一条都放行不了。
    const listAbs = await cx.guard('bash', { command: '"' + process.execPath + '" test/host.test.mjs' })
    const listOther = await cx.guard('bash', { command: '"' + process.execPath + '" test/other.test.mjs' })
    const s2CmdState = await cx.request('/api/flowgate/state?sessionId=sess-scope-cmd')
    check('S2 清单内命令不需要开关就放行，清单外仍然拒', () => {
      assert.equal(s2CmdState.body.stage, 'S2')
      // 放行完全来自 scope 清单：视图里根本没有授权字段。
      assert.equal('shellGrant' in s2CmdState.body, false)
      assert.equal(listExact.kind, 'allow', JSON.stringify(listExact))
      assert.equal(listWild.kind, 'allow', JSON.stringify(listWild))
      assert.equal(listMiss.kind, 'deny')
      assert.match(listMiss.reason, /scope\.commands/)
      assert.match(listMiss.reason, /已记进待补清单/)
      // 同一条命令换个可执行体路径仍然算命中，参数不同就不算。
      assert.equal(listAbs.kind, 'allow', JSON.stringify(listAbs))
      assert.equal(listOther.kind, 'deny', JSON.stringify(listOther))
    })

    await checkAsync('G80：宿主守卫拒绝通配本身及包管理器选项，选项拒绝记入待补清单', async () => {
      const guardCommand = (command) => cx.guard('bash', { command })
      const scriptArgs = await guardCommand('npm run Build.X_2:docs-ui -- --label docs')
      assert.equal(scriptArgs.kind, 'allow', JSON.stringify(scriptArgs))
      assert.equal((await guardCommand('npm run *')).kind, 'deny')
      assert.equal((await guardCommand('npm run .build')).kind, 'deny')
      const managerOptions = ['npm --silent run build', 'npm run build --silent']
      for (const command of managerOptions) {
        const result = await guardCommand(command)
        assert.equal(result.kind, 'deny', command)
        assert.match(result.reason, /包管理器选项/, command)
        assert.match(result.reason, /已记进待补清单/, command)
      }
      const state = await cx.request('/api/flowgate/state?sessionId=sess-scope-cmd')
      for (const command of managerOptions) {
        const pending = state.body.pendingCommands.find((item) => item.command === command)
        assert.ok(pending?.selectionKey, command)
      }
    })

    mkdirSync(join(cmdCwd, 'packages', 'web'), { recursive: true })
    const inside = await cx.guard('working_directory', { cd: 'packages/web' })
    const outside = await cx.guard('working_directory', { cd: tmpdir() })
    const query = await cx.guard('working_directory', {})
    check('AC-6 宿主守卫在 S2 按流程根核对换目录请求', () => {
      assert.equal(inside.kind, 'allow')
      assert.equal(outside.kind, 'deny')
      assert.equal(query.kind, 'allow')
    })
    await cx.guard('bash', { command: 'npm publish ' + 'a'.repeat(300) })
    const audit = readEvents(cmdCwd).events
      .filter((item) => item.type === 'shell.allowed' || item.type === 'shell.denied')
    check('每条 shell 判定都进审计流水，带命令原文与判定依据', () => {
      const allowed = audit.filter((item) => item.type === 'shell.allowed')
      const denied = audit.filter((item) => item.type === 'shell.denied')
      assert.ok(allowed.some((item) => item.detail.command === 'npm test' && item.detail.reason === 'scope 命令清单'))
      assert.ok(allowed.some((item) => item.detail.command === 'node --check lib/index.js' && item.detail.reason === '只读白名单'))
      assert.ok(denied.some((item) => item.detail.command === 'npm publish' && item.detail.outcome === 'denied'))
      // 逃逸命令单列 outcome：事后能分清是「不在白名单」还是「想拼出别的事」。
      assert.ok(audit.some((item) => item.detail.outcome === 'escape'))
      const clipped = audit.find((item) => item.detail.truncated === true)
      assert.ok(clipped, '超长命令必须标记 truncated')
      assert.equal(clipped.detail.command.length, 200)
    })
  } finally {
    rmSync(cmdCwd, { recursive: true, force: true })
  }
}


// ---------------------------------------------------------------------------
// S1 冻结前的验收方案体检：AC 声明集成验收、验证步骤点名跨模块夹具，而 scope 只列了
// 主机测试文件与命令——这是「scope 与验证方法不相容」里唯一能静态抓到的一类。
// 必须批准前摊开缺口清单并明确接受；补全 scope 后要能正常推进，S4 仍按方法核验。
// 放在最后单独起 host：currentService 是模块级单例，中途再 apply 会顶掉前面的实例。
// ---------------------------------------------------------------------------
{
  const riskCwd = mkdtempSync(join(tmpdir(), 'flowgate-scope-risk-'))
  try {
    const rx = makeHost(riskCwd, 'sess-scope-risk')
    const act = (action, payload) => rx.request('/api/flowgate/action', { sessionId: 'sess-scope-risk', action, payload })
    await rx.tool('flowgate_start', { title: '验收方案缺口', preset: 'fast' })
    const riskHtml = '<html><body><p>缺口</p></body></html>'
    const riskScope = (extraFiles) => ({
      files_expected_to_change: ['test/host.test.mjs', ...(extraFiles || [])],
      commands: ['node test/host.test.mjs'],
      capabilities: ['补集成测试'],
      out_of_scope_explicitly: [],
      acceptance_criteria: [{
        id: 'AC-1',
        when: '跨模块联动',
        then: '夹具一起跑通',
        verification: { method: 'integration', procedure: '先改 test/fixtures/session.ts，再运行集成用例', commands: ['node test/host.test.mjs'] },
      }],
    })
    const rejected = async (scope) => {
      const receipt = await rx.tool('flowgate_doc', { html: riskHtml, scope })
      assert.equal(receipt.decision, 'needs-revision')
      return receipt
    }

    const { message: firstError, scopeRisks } = await rejected(riskScope())
    const firstState = await rx.request('/api/flowgate/state?sessionId=sess-scope-risk')
    check('提交时就体检出验收方案缺口，直接退回，不摆到批准按钮前', () => {
      assert.match(firstError, /验收方案缺口/)
      assert.match(firstError, /提交被退回（第 1\/3 次）/)
      assert.match(firstError, /test\/fixtures\/session\.ts/)
      assert.match(firstError, /不要让用户来接受这些缺口/)
      assert.equal(scopeRisks.length, 1)
      assert.match(scopeRisks[0], /test\/fixtures\/session\.ts/)
      assert.equal(firstState.body.doc.pending, false, '带缺口的草稿不进待批准状态')
      assert.deepEqual(firstState.body.doc.pendingScopeRisks, [])
      assert.equal(firstState.body.doc.scopeRiskStrikes.count, 1)
      assert.equal(firstState.body.doc.scopeRiskLast[0].code, 'procedure-file-outside-scope')
      assert.deepEqual(firstState.body.doc.scopeRiskLast[0].acs, ['AC-1'])
    })

    const { message: secondError } = await rejected(riskScope())
    const secondState = await rx.request('/api/flowgate/state?sessionId=sess-scope-risk')
    check('同一批缺口再交一次，计数累加并预告下一次会停下来等人决定', () => {
      assert.match(secondError, /第 2\/3 次/)
      assert.match(secondError, /同一批缺口再出现一次，这条流程会停在 S1 等你决定，不会自动结束/)
      assert.equal(secondState.body.doc.scopeRiskStrikes.count, 2)
    })

    // 补全 scope 后应能正常推进：把夹具补进白名单，缺口消失。
    const fixedDoc = rx.tool('flowgate_doc', { html: riskHtml, scope: riskScope(['test/fixtures/session.ts']) })
    await tick()
    const fixedState = await rx.request('/api/flowgate/state?sessionId=sess-scope-risk')
    const fixedOk = await act('doc', { decision: 'approve' })
    await fixedDoc
    check('补全 scope 后缺口消失，不需要接受例外就能冻结', () => {
      assert.deepEqual(fixedState.body.doc.pendingScopeRisks, [])
      assert.deepEqual(fixedState.body.doc.scopeRiskLast, [], '补齐后不再留着上一轮的缺口')
      assert.equal(fixedState.body.doc.scopeRiskStrikes, null)
      assert.equal(fixedOk.status, 200)
      assert.equal(fixedOk.body.stage, 'S2')
      assert.equal(fixedOk.body.scope.scopeRisks, null)
    })

    // 缺口补掉之后再退回补命令，重算结果应当仍是「没有缺口」：
    // 重算不是「一律报缺口」，它只是让结论跟着当前清单走。
    // 先让这条命令真的被拒一次：待补队列只收实际拒绝过的命令，
    // 「随手加一条进清单」的入口已经不存在了。
    await rx.guard('bash', { command: 'npm test' })
    await act('reopenScopeForCommands', {})
    const cleanState = await rx.request('/api/flowgate/state?sessionId=sess-scope-risk')
    check('缺口补掉后补命令，重算不会凭空造出缺口', () => {
      assert.deepEqual(cleanState.body.doc.pendingScopeRisks, [])
      assert.ok(cleanState.body.doc.pendingScope.commands.includes('npm test'))
    })
    // 退回 S1 后文档还挂着门禁，收尾：此时没有缺口，直接放行。
    await act('doc', { decision: 'approve' })
  } finally {
    rmSync(riskCwd, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 同一批缺口连交三次：不替用户判死，而是停在 S1 把决定权交回去。
// 卡住的原因可能是 Agent 没改对，也可能是这份验收方法在当前环境根本测不了；
// 前者该继续修，后者该放弃，这个判断只有用户做得出来。
// ---------------------------------------------------------------------------
{
  const strikeCwd = mkdtempSync(join(tmpdir(), 'flowgate-scope-strike-'))
  try {
    const sx = makeHost(strikeCwd, 'sess-scope-strike')
    const act = (action, payload) => sx.request('/api/flowgate/action', { sessionId: 'sess-scope-strike', action, payload })
    await sx.tool('flowgate_start', { title: '缺口三振', preset: 'fast' })
    const strikeScope = {
      files_expected_to_change: ['test/host.test.mjs'],
      commands: ['node test/host.test.mjs'],
      capabilities: ['补集成测试'],
      out_of_scope_explicitly: [],
      acceptance_criteria: [{
        id: 'AC-1',
        when: '跨模块联动',
        then: '夹具一起跑通',
        verification: { method: 'integration', procedure: '先改 test/fixtures/session.ts，再运行集成用例', commands: ['node test/host.test.mjs'] },
      }],
    }
    const submitStrike = async () => {
      const receipt = await sx.tool('flowgate_doc', { html: '<html><body><p>缺口</p></body></html>', scope: strikeScope })
      assert.equal(receipt.decision, 'needs-revision')
      return receipt.message
    }
    const messages = []
    for (let round = 0; round < 3; round += 1) messages.push(await submitStrike())
    const strikeState = await sx.request('/api/flowgate/state?sessionId=sess-scope-strike')
    check('同一批缺口连交三次：停在 S1 等用户选路，不替用户判死', () => {
      assert.match(messages[0], /第 1\/3 次/)
      assert.match(messages[1], /第 2\/3 次/)
      assert.match(messages[2], /连续 3 次没能补齐/)
      assert.match(messages[2], /这条流程停在 S1/)
      assert.match(messages[2], /放弃这条流程/)
      assert.equal(strikeState.body.finished, false, '停在 S1，不是结束')
      assert.equal(strikeState.body.stage, 'S1')
      assert.equal(strikeState.body.doc.scopeRiskStrikes.count, 3)
      assert.equal(strikeState.body.doc.scopeRiskStrikes.stalled, true)
      // 缺口原文留着：用户得能看见到底卡在哪一条，才谈得上选路。
      assert.equal(strikeState.body.doc.scopeRiskLast[0].code, 'procedure-file-outside-scope')
    })

    // 再交一次：人还没做决定，计数封顶不再涨，流程原地等着。
    const fourthError = await submitStrike()
    const fourthState = await sx.request('/api/flowgate/state?sessionId=sess-scope-strike')
    check('卡住之后再交一次，计数封顶在 3，处罚不加重', () => {
      assert.match(fourthError, /连续 3 次没能补齐/)
      assert.equal(fourthState.body.doc.scopeRiskStrikes.count, 3)
      assert.equal(fourthState.body.finished, false)
    })

    // 用户选第一条路：自己把缺口改掉再交一次。停在 S1 不是判死——改好了门禁照常放行。
    // 补命令那条路在这里走不通也说得通：S1 阶段被拒的命令本来就不进待补队列（那是阶段违规，不是清单写漏）。
    strikeScope.acceptance_criteria[0].verification.procedure = '先改 test/host.test.mjs，再运行集成用例'
    // 绕过 chainWait：交件成功它会把这一步接成「等签收」，而这里没有人点按钮，会一直挂着。
    const submitDirect = () => {
      const definition = sx.tools.get('flowgate_doc')
      const prepared = withGrill('flowgate_doc', { html: '<html><body><p>缺口</p></body></html>', scope: strikeScope })
      return definition.execute(prepared, {
        name: 'flowgate_doc',
        arguments: prepared,
        agent: { session: { header: { id: 'sess-scope-strike', cwd: strikeCwd } } },
        signal: undefined,
      })
    }
    const recovered = await submitDirect()
    const recoveredState = await sx.request('/api/flowgate/state?sessionId=sess-scope-strike')
    check('改好缺口再交一次：门禁照常放行，不因为之前的 3 次就拒收', () => {
      assert.equal(recovered.decision, 'submitted', '缺口补掉后这次提交应当成功')
      assert.equal(recoveredState.body.stage, 'S1')
      assert.equal(recoveredState.body.doc.pending, true)
      assert.equal(recoveredState.body.finished, false)
      assert.equal(recoveredState.body.doc.scopeRiskStrikes, null)
    })
  } finally {
    rmSync(strikeCwd, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// G21：退回 S1 是换一轮 scope 作业，不是接着上一轮做。
// 旧账不清，新方案一上来就背着别人的缺口：门禁追问一条早就不存在的命令，
// 连续退回的次数还会把新方案直接判成「AI 卡死了」。
// ---------------------------------------------------------------------------
{
  const cycleWs = g40Workspace('scope-cycle')
  // 要补的命令得真在项目里，否则「命令不适用」会盖过这里要验的换轮。
  writeFileSync(join(cycleWs, 'package.json'), JSON.stringify({
    name: 'g21-fixture',
    scripts: { test: 'node --test test/session.test.mjs', build: 'node scripts/build.mjs' },
  }, null, 2) + '\n')
  const sid = 'sess-scope-cycle'
  try {
    const cx = makeHost(cycleWs, sid)
    const service = currentService()
    const act = (action, payload) => cx.request('/api/flowgate/action', { sessionId: sid, action, payload })
    await cx.tool('flowgate_start', { title: '换一轮', preset: 'fast' })
    // 本块自带一份干净 scope：G40_SCOPE 定义在文件末尾，const 的 TDZ 让这里读不到它。
    const cycleScope = {
      files_expected_to_change: ['src/session.mjs'],
      commands: ['npm test'],
      command_sources: [{ command: 'npm test', from: 'package.json scripts.test' }],
      capabilities: [],
      out_of_scope_explicitly: [],
      acceptance_criteria: [{
        id: 'AC-1',
        when: '会话过期后发请求',
        then: '返回 401',
        verification: { method: 'unit', procedure: '调用 response(true) 并断言状态码 401', commands: ['npm test'] },
      }],
    }
    const docCall = cx.tool('flowgate_doc', { html: '<p>需求</p>', scope: cycleScope })
    await tick()
    assert.equal((await act('doc', { decision: 'approve' })).status, 200)
    await keepAlive(docCall)
    assert.equal(service.get(sid).stage, 'S2', '干净 scope 批准后进 S2')
    // S2 撞一条不在清单里的命令：它进待补队列，这就是退回 S1 的由头。
    await cx.guard('bash', { command: 'npm run build' })
    // 上一轮攒下的旧账从内存造进来：这条用例验的是「换轮时它们会不会被带走」，
    // 不是它们怎么来的。
    const before = service.get(sid).scopeCycle
    assert.equal(before.pendingCommands.length, 1, '被拒的命令要先入队')
    before.strikes = { signature: 'AC-1:procedure-file-outside-scope', count: 2, at: '2026-01-01T00:00:00.000Z' }
    before.riskLast = [{ code: 'procedure-file-outside-scope', message: '上一轮的缺口', acs: ['AC-1'] }]
    before.risks = [{ code: 'procedure-file-outside-scope', message: '上一轮的缺口', acs: ['AC-1'] }]
    before.requests = [{ command: 'npm test', dir: '.', entry: 'npm test', addedAt: 1 }]
    const epochBefore = before.epoch
    const reopened = await act('reopenScopeForCommands', {})
    const after = service.get(sid).scopeCycle
    check('G21-1 退回 S1 是换一轮：旧缺口、旧计数、旧申请单都不跟着走', () => {
      assert.equal(reopened.status, 200, JSON.stringify(reopened.body))
      assert.equal(service.get(sid).stage, 'S1')
      assert.equal(after.epoch, epochBefore + 1, '换轮要留下递增的代号，界面才说得清这是第几轮')
      assert.equal(after.strikes, null, '上一轮的退回计数不能带进新方案')
      assert.deepEqual(after.riskLast, [], '旧缺口不能留给 Agent 当返工清单')
      assert.equal(after.risks.some((item) => item.code === 'procedure-file-outside-scope'), false, '缺口要按新清单重算，不能原样留着上一轮的结论')
      assert.deepEqual(after.requests.map((item) => item.command), ['npm run build'], '申请单只留本次补录的那一条')
      assert.deepEqual(after.pendingCommands, [], '刚进清单的命令已出队，门禁不该再问它')
    })
  } finally {
    rmSync(cycleWs, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 评审归属口径与完整计数：只有挂在冻结 scope 的验收标准上、且落在 scope 文件内的
// 非 MINOR 发现才进重做清单；对不上的降级成建议。fast 档同样保留完整发现。
// 放在最后单独起 host：currentService 是模块级单例，中途再 apply 会顶掉前面的实例。
// ---------------------------------------------------------------------------
{
  const gateCwd = mkdtempSync(join(tmpdir(), 'flowgate-finding-gate-'))
  try {
    const px = makeHost(gateCwd, 'sess-finding-gate')
    const act = (action, payload) => px.request('/api/flowgate/action', { sessionId: 'sess-finding-gate', action, payload })
    await px.tool('flowgate_start', { title: '评审归属口径', preset: 'fast' })
    const doc = px.tool('flowgate_doc', {
      html: '<html><body><p>归属口径</p></body></html>',
      scope: {
        commands: [], files_expected_to_change: ['src/gate.ts'],
        capabilities: ['改 gate.ts'],
        out_of_scope_explicitly: [],
        acceptance_criteria: [{ id: 'AC-1', when: '并发调用', then: '只刷新一次令牌', verification: { method: 'manual', procedure: '并发发出请求并核对令牌刷新次数' } }],
        shared_contracts: ['src/gate.ts 导出的 gate(x) 签名不变'],
      },
    })
    await tick()
    const s1State = await px.request('/api/flowgate/state?sessionId=sess-finding-gate')
    check('影响面随 scope 一起进待批准清单', () => {
      assert.deepEqual(s1State.body.doc.pendingScope.shared_contracts, ['src/gate.ts 导出的 gate(x) 签名不变'])
    })
    await act('doc', { decision: 'approve' })
    await doc
    const frozenScope = JSON.parse(readFileSync(join(gateCwd, '.dsh-flowgate', 'scope.json'), 'utf8'))
    const s2Status = await px.tool('flowgate_status', {})
    check('影响面冻结进 scope.json 并写进状态摘要', () => {
      assert.deepEqual(frozenScope.in_scope.shared_contracts, ['src/gate.ts 导出的 gate(x) 签名不变'])
      assert.match(s2Status.summary, /本次会动的共用契约与已知约束/)
      assert.match(s2Status.summary, /gate\(x\) 签名不变/)
    })

    const dev = px.tool('flowgate_gate', {})
    await tick()
    await act('gate', { decision: 'pass' })
    await dev
    // 发现要带能对上的证据：先把它们说的文件写出来，否则全部按未核实降级。
    mkdirSync(join(gateCwd, 'src'), { recursive: true })
    writeFileSync(join(gateCwd, 'src', 'gate.ts'), [
      'export const gate = (x) => x',
      'export const refresh = (token) => token',
      'export const lock = new Set()',
      'export const pending = new Map()',
      'export const retry = () => {}',
      'export const backoff = 0',
      'export const jitter = 0',
      'export const queued = []',
      'export const flushed = false',
      'export const metrics = {}',
    ].join('\n') + '\n')
    writeFileSync(join(gateCwd, 'src', 'other.ts'), 'export const legacy = true\nexport const old = true\nexport const deprecated = true\n')
    const review = px.tool('flowgate_review', {
      angles: [{
        id: 'correctness',
        name: '正确性',
        verdict: 'blocking',
        findings: [
          reviewFinding({ file: 'src/gate.ts', line: 1, severity: 'MAJOR', ac: 'AC-1', summary: '并发时可能重复刷新', evidence: 'gate' }),
          reviewFinding({ file: 'src/gate.ts', line: 2, severity: 'CRITICAL', summary: '没挂验收标准的发现', evidence: 'refresh', ac: undefined }),
          reviewFinding({ file: 'src/other.ts', line: 3, severity: 'MAJOR', ac: 'AC-1', summary: '落在 scope 之外', evidence: 'legacy' }),
          reviewFinding({ file: 'src/gate.ts', line: 4, severity: 'MAJOR', ac: 'AC-9', summary: '验收标准 id 不存在', evidence: 'lock' }),
          reviewFinding({ file: 'src/gate.ts', line: 5, severity: 'MINOR', ac: 'AC-1', summary: '只是建议', evidence: 'pending' }),
          ...Array.from({ length: 4 }, (_, index) => reviewFinding({ file: 'src/gate.ts', line: 6 + index, severity: 'MINOR', ac: 'AC-1', summary: '额外建议 ' + index, evidence: ['retry', 'backoff', 'jitter', 'queued'][index] })),
        ],
      }],
    })
    await tick()
    const reviewState = await px.request('/api/flowgate/state?sessionId=sess-finding-gate')
    const reported = reviewState.body.review
    const kept = reported.angles[0].findings
    check('fast 档保留完整发现与超过 3 条的 MINOR 计数，不用摘要冒充发现', () => {
      assert.equal(kept.length, 9)
      assert.deepEqual(reported.counts, { total: 9, critical: 1, major: 3, minor: 5, blocking: 1, advisories: 8, unscoped: 3, unverified: 0, unverifiedSevere: 0 })
      assert.equal(kept.filter((finding) => finding.severity === 'MINOR').length, 5)
      assert.ok(kept.every((finding) => !/另有.*未列出/.test(finding.summary)))
    })
    check('只有挂在验收标准上且在 scope 文件内的发现进重做清单', () => {
      assert.equal(reported.blocking, 1)
      assert.equal(reported.advisories, 8)
      assert.equal(kept[0].acMatched, false)
      assert.equal(kept[0].blocking, false)
      assert.equal(kept[1].acMatched, true)
      assert.equal(kept[1].fileInScope, true)
      assert.equal(kept[1].blocking, true)
      assert.equal(kept[2].fileInScope, false)
      assert.equal(kept[2].blocking, false)
    })
    check('scope 外的发现单独回报给界面', () => {
      assert.equal(reviewState.body.reviewOutsideScope.length, 1)
      assert.equal(reviewState.body.reviewOutsideScope[0].file, 'src/other.ts')
    })
    const returned = await act('gate', { decision: 'back', to: 'S2', trigger: 'review', note: '先补 AC-1 并发复现，再修复重复刷新' })
    const reviewResult = await review
    check('退回时保留用户 note 和按 AC 的修复清单，MINOR 与范围外发现仍作建议', () => {
      assert.equal(returned.status, 200)
      assert.equal(reviewResult.decision, 'reject')
      assert.match(reviewResult.message, /另有 8 条非阻塞发现/)
      assert.match(reviewResult.message, /先补 AC-1 并发复现，再修复重复刷新/)
      assert.match(reviewResult.message, /退回修复清单（按 AC）/)
      assert.equal(returned.body.remediation.note, '先补 AC-1 并发复现，再修复重复刷新')
      assert.ok(returned.body.remediation.items.some((item) => item.ac === 'AC-1' && item.source === 'review' && item.summary === '并发时可能重复刷新'))
      assert.ok(returned.body.remediation.items.some((item) => item.ac === 'AC-1' && item.source === 'acceptance'))
      assert.ok(returned.body.remediation.items.every((item) => item.ac === 'AC-1'))
      assert.equal(returned.body.remediation.advisories.length, 8)
    })
    const priorDeliveries = px.delivered.length
    const cancelled = await act('cancel', { reason: '停止本次修复' })
    check('FG-09：工作台放弃后实际跟进消息只把修复记录作为历史', () => {
      assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body))
      assert.equal(px.delivered.length, priorDeliveries + 1)
      const { sessionId, message } = px.delivered.at(-1)
      assert.equal(sessionId, 'sess-finding-gate')
      const text = message.content.map((block) => block.text).join('\n')
      assert.match(text, /已放弃/)
      assert.doesNotMatch(text, /退回修复清单（按 AC）|待修复/)
      assert.match(text, /历史/)
    })
    const history = await px.request('/api/flowgate/state?sessionId=sess-finding-gate&flowId=' + encodeURIComponent(returned.body.id))
    check('FG-09：放弃流程的历史详情保留终态和修复记录', () => {
      assert.equal(history.status, 200, JSON.stringify(history.body))
      assert.equal(history.body.id, returned.body.id)
      assert.equal(history.body.finished, true)
      assert.equal(history.body.cancelled, true)
      assert.equal(history.body.cancelReason, '停止本次修复')
      assert.ok(history.body.cancelledAt)
      assert.deepEqual(history.body.remediation, returned.body.remediation)
    })
    // 提示词住在 lib/subagents.js（anglePrompt）：断言指向定义处，否则搬一次家就得再改一次测试。
    const indexSource = readFileSync(new URL('../lib/subagents.js', import.meta.url), 'utf8')
    check('评审子代理的提示里带上冻结 scope 的影响面与验收标准', () => {
      assert.match(indexSource, /in_scope\.shared_contracts 就是本次允许触及的影响面/)
      assert.match(indexSource, /'验收标准：' \+ JSON\.stringify\(scope\.acceptance_criteria/)
    })
  } finally {
    rmSync(gateCwd, { recursive: true, force: true })
  }
}

// 同一片目录（含父子目录）同一时刻只许一条活流程（G69）；流程身份仍然只按会话取，
// 邻居只做只读提示，既不接管门禁也不冒充本会话的流程（G07/G09）。
{
  const ws = mkdtempSync(join(tmpdir(), 'flowgate-共享 工作区-'))
  const services = { sessions: { get: (id) => ({ header: { id, cwd: id === 'nested' ? join(ws, 'nested') : id === 'outside' ? join(ws, '..', 'other-workspace') : id === 'case-alias' ? ws.toUpperCase() : ws } }) } }
  const state = (host, id) => host.request('/api/flowgate/state?sessionId=' + id)
  try {
    const first = makeHost(ws, 'owner', { services })
    const idle = (await state(first, 'sibling')).body.workspace
    assert.equal(idle.flow, null)
    assert.deepEqual(idle.neighbors, [])
    await first.tool('flowgate_start', { title: '共享提示' })
    const shared = (await state(first, 'sibling')).body
    check('同目录邻居的流程只出现在 neighbors 里，不冒充本会话的流程', () => {
      assert.equal(shared.active, false)
      // 判据是会话：别人的流程不能变成「你现在的阶段」，否则界面会拿它渲染提示与按钮。
      assert.equal(shared.workspace.active, false)
      assert.equal(shared.workspace.flow, null)
      assert.equal(shared.workspace.neighbors.length, 1)
      assert.equal(shared.workspace.neighbors[0].sessionId, 'owner')
      assert.equal(shared.workspace.neighbors[0].stage, 'S1')
      assert.equal(shared.workspace.neighbors[0].stageIndex, 0)
      // 位置关系必须说清：同目录 / 上级目录 / 子目录，下一步该做什么完全不同。
      assert.equal(shared.workspace.neighbors[0].relation, 'same')
      // 标题与目录是提示条的两根支柱：缺了它们，界面只能显示「未命名需求」和一句空话。
      assert.equal(shared.workspace.neighbors[0].title, '共享提示')
      assert.equal(shared.workspace.neighbors[0].cwd, ws)
      // blockedBy 只回答「这片目录现在还能不能再开一条」，与 flow 是两件事（G69 是启动闸，不是授权）。
      assert.equal(shared.workspace.blockedBy.sessionId, 'owner')
      assert.equal(shared.workspace.blockedBy.title, '共享提示')
      assert.equal(shared.workspace.blockedBy.stage, 'S1')
      assert.equal(shared.workspace.blockedBy.label, '需求分析')
      assert.equal(shared.workspace.blockedBy.relation, 'same')
      assert.equal(shared.workspace.blockedBy.cwd, ws)
    })
    const own = (await state(first, 'owner')).body.workspace
    check('自己的流程仍然按会话取，且不把自己算成邻居', () => {
      assert.equal(own.active, true)
      assert.equal(own.flow.sessionId, 'owner')
      assert.deepEqual(own.neighbors, [])
      // 自己已经有流程：启动闸问的是「还能不能再开一条」，答案由会话闸给，不是 blockedBy。
      assert.equal(own.blockedBy, null)
    })
    const nested = (await state(first, 'nested')).body.workspace
    const outside = (await state(first, 'outside')).body.workspace
    check('重叠目录看得见父目录的流程（relation=ancestor），不相干的目录仍然看不见', () => {
      // 子目录不再被当成「另一个工作区」：父目录那条流程就在它的上游，看得见才谈得上避让。
      assert.equal(nested.flow, null)
      assert.equal(nested.neighbors.length, 1)
      assert.equal(nested.neighbors[0].relation, 'ancestor')
      assert.equal(outside.flow, null)
      assert.deepEqual(outside.neighbors, [])
    })
    const restored = makeHost(ws, 'owner', { services })
    const cold = await state(restored, 'sibling')
    check('宿主冷恢复后邻居提示仍在，且不冒充这个会话的流程', () => {
      assert.equal(cold.body.workspace.neighbors[0].sessionId, 'owner')
      assert.equal(cold.body.workspace.flow, null)
    })
    const next = await restored.request('/api/flowgate/action', { sessionId: 'sibling', action: 'start', payload: { title: '同目录第二条' } })
    check('同目录的第二个会话再启动被拒，拒绝理由念出挡住它的那一条（G69）', () => {
      assert.equal(next.status, 409)
      // 码用来分诊：session-busy 是「你自己还有一条」，workspace-busy 是「这片目录上有别人在跑」。
      assert.equal(next.body.code, 'workspace-busy')
      assert.match(next.body.error, /这片目录上已经有一条进行中的流程/)
      assert.match(next.body.error, /共享提示/)
      // 结构化字段让界面不必去正则匹配中文：谁挡的、哪个阶段、和我的目录什么关系。
      assert.equal(next.body.blockedBy.sessionId, 'owner')
      assert.equal(next.body.blockedBy.stage, 'S1')
      assert.equal(next.body.blockedBy.relation, 'same')
      // 与 workspaceHint().blockedBy 逐字段同形：界面只认一种结构，不必两处兼容。
      assert.equal(next.body.blockedBy.title, '共享提示')
      assert.equal(next.body.blockedBy.label, '需求分析')
      assert.equal(next.body.blockedBy.cwd, ws)
    })
    // 两道闸判据不同，所以必须是两个码：上面那条是「这片目录上有别人在跑」，
    // 这条是「你自己还有一条没结束」。混成一个码，界面就只能去正则匹配中文。
    const duplicate = await restored.request('/api/flowgate/action', { sessionId: 'owner', action: 'start', payload: {} })
    check('同一会话再启动仍被拒绝，且拒绝码说的是这个会话自己', () => {
      assert.equal(duplicate.status, 409)
      assert.equal(duplicate.body.code, 'session-busy')
      assert.match(duplicate.body.error, /当前会话已经有一条进行中的流程.*先结束或放弃/)
    })
    // 被拒这件事必须能事后回答：没有流程可挂的时刻，流水里也得留下「为什么这次没启动起来」。
    const blocked = readEvents(ws).events.filter((event) => event.type === 'flow.start_blocked')
    check('启动被目录拒下时落一条工作区级审计，记下被谁挡、在哪一侧', () => {
      assert.equal(blocked.length, 1)
      assert.equal(blocked[0].sessionId, 'sibling')
      assert.equal(blocked[0].detail.blockedBy.sessionId, 'owner')
      assert.equal(blocked[0].detail.relation, 'same')
    })
    await restored.request('/api/flowgate/action', { sessionId: 'owner', action: 'cancel', payload: {} })
    const afterCancel = (await state(restored, 'sibling')).body.workspace
    // 拒绝只针对「同时」，不是永久占用：前一条一结束，这片目录立刻可以开新的。
    const reopened = await restored.request('/api/flowgate/action', { sessionId: 'sibling', action: 'start', payload: { title: '接上一条' } })
    const takenOver = (await state(restored, 'sibling')).body.workspace
    check('邻居放弃后提示消失，这片目录立刻可以开新流程', () => {
      assert.deepEqual(afterCancel.neighbors, [])
      assert.equal(reopened.status, 200)
      assert.equal(takenOver.flow.sessionId, 'sibling')
    })
    if (process.platform === 'win32') {
      // 路径大小写只是同一目录的别名：判定重叠时它们必须算同一处，否则这条闸在 Windows 上一推就倒。
      const alias = await restored.request('/api/flowgate/action', { sessionId: 'case-alias', action: 'start', payload: { title: '大小写别名' } })
      check('Windows 路径仅大小写不同时仍算同一片目录，启动照拒', () => {
        assert.equal(alias.status, 409)
        assert.equal(alias.body.code, 'workspace-busy')
        assert.equal(alias.body.blockedBy.sessionId, 'sibling')
        assert.equal(alias.body.blockedBy.relation, 'same')
      })
    }
    // 父子两个方向都要挡：只挡同目录，等于把「两条流程改同一片文件」换个层级重演一遍。
    const fromNested = await restored.request('/api/flowgate/action', { sessionId: 'nested', action: 'start', payload: { title: '子目录里的一条' } })
    check('父目录有活流程时子目录启动被拒，关系说的是「它在我上游」', () => {
      assert.equal(fromNested.status, 409)
      assert.equal(fromNested.body.code, 'workspace-busy')
      assert.equal(fromNested.body.blockedBy.sessionId, 'sibling')
      // ancestor = 挡住我的那条在我的上级目录：去那边继续，或者等它结束。
      assert.equal(fromNested.body.blockedBy.relation, 'ancestor')
    })
    await restored.request('/api/flowgate/action', { sessionId: 'sibling', action: 'cancel', payload: {} })
    const nestedOwn = await restored.request('/api/flowgate/action', { sessionId: 'nested', action: 'start', payload: { title: '子目录里的一条' } })
    assert.equal(nestedOwn.status, 200)
    const fromRoot = await restored.request('/api/flowgate/action', { sessionId: 'root-after-nested', action: 'start', payload: { title: '父目录里的一条' } })
    check('子目录有活流程时父目录启动同样被拒，关系说的是「它在我下游」', () => {
      assert.equal(fromRoot.status, 409)
      assert.equal(fromRoot.body.code, 'workspace-busy')
      assert.equal(fromRoot.body.blockedBy.sessionId, 'nested')
      assert.equal(fromRoot.body.blockedBy.relation, 'descendant')
    })
    await restored.request('/api/flowgate/action', { sessionId: 'nested', action: 'cancel', payload: {} })
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
}
// 宿主重启后内存是空的：跨目录的活流程必须从库里查出来，否则父目录在子目录里看不见（W2b-3）。
// 这个块刻意让「先碰哪个目录」成为唯一变量：restarted 从没访问过父目录，内存里没有那条流程。
{
  const ws = mkdtempSync(join(tmpdir(), 'flowgate-冷恢复跨目录-'))
  const services = { sessions: { get: (id) => ({ header: { id, cwd: id === 'nested' ? join(ws, 'nested') : ws } }) } }
  const state = (host, id) => host.request('/api/flowgate/state?sessionId=' + id)
  try {
    const first = makeHost(ws, 'owner', { services })
    await first.tool('flowgate_start', { title: '父目录的一条' })
    const restarted = makeHost(ws, 'owner', { services })
    const nested = (await state(restarted, 'nested')).body.workspace
    check('宿主重启后，子目录仍能从库里看见父目录的活流程', () => {
      // 内存里没有任何流程：这条提示只能来自库。
      assert.equal(nested.flow, null)
      assert.equal(nested.neighbors.length, 1)
      assert.equal(nested.neighbors[0].sessionId, 'owner')
      assert.equal(nested.neighbors[0].title, '父目录的一条')
      assert.equal(nested.neighbors[0].relation, 'ancestor')
      // 提示条靠 blockedBy 决定给不给「开始需求分析」：它必须和邻居同时出现，
      // 否则重启后界面会给一个点了就被拒的按钮。
      assert.equal(nested.blockedBy.sessionId, 'owner')
      assert.equal(nested.blockedBy.relation, 'ancestor')
    })
    const blocked = await restarted.request('/api/flowgate/action', { sessionId: 'nested', action: 'start', payload: { title: '子目录里的一条' } })
    check('宿主重启后，子目录启动仍被父目录那条挡住', () => {
      assert.equal(blocked.status, 409)
      assert.equal(blocked.body.code, 'workspace-busy')
      assert.equal(blocked.body.blockedBy.sessionId, 'owner')
      assert.equal(blocked.body.blockedBy.relation, 'ancestor')
    })
    // 反方向：父目录也要看得见子目录里那条。先腾空父目录，再在子目录起一条。
    // 放弃走的是会话级动作，得先让这个新宿主把 owner 的流程读进内存（界面上就是先看到进度条再点放弃）。
    await state(restarted, 'owner')
    const cancelled = await restarted.request('/api/flowgate/action', { sessionId: 'owner', action: 'cancel', payload: {} })
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body))
    const nestedHost = makeHost(ws, 'nested', { services })
    const nestedStart = await nestedHost.request('/api/flowgate/action', { sessionId: 'nested', action: 'start', payload: { title: '子目录的一条' } })
    assert.equal(nestedStart.status, 200, JSON.stringify(nestedStart.body))
    const rootAfter = makeHost(ws, 'root-after', { services })
    const fromRoot = (await state(rootAfter, 'root-after')).body.workspace
    check('宿主重启后，父目录也看得见子目录的活流程', () => {
      assert.equal(fromRoot.flow, null)
      assert.equal(fromRoot.neighbors.length, 1)
      assert.equal(fromRoot.neighbors[0].sessionId, 'nested')
      assert.equal(fromRoot.neighbors[0].relation, 'descendant')
      // 反过来挡：父目录此时也起不了新流程。
      assert.equal(fromRoot.blockedBy.relation, 'descendant')
    })
    await nestedHost.request('/api/flowgate/action', { sessionId: 'nested', action: 'cancel', payload: {} })
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
}

// FG-15：库里仍标为活跃的旧代快照只给遗留提示；未来代和不可辨认的行沿用目录闸。
await checkAsync('G77 / FG-15 冷启动区分跨目录的遗留活行与仍需阻塞的活行', async () => {
  const root = mkdtempSync(join(tmpdir(), 'flowgate-fg15-start-'))
  const previousHome = process.env.DSH_FLOWGATE_HOME
  process.env.DSH_FLOWGATE_HOME = join(root, 'home')
  const assertStale = (stale, id) => {
    assert.deepEqual({ count: stale?.count, ids: stale?.ids, blocking: stale?.blocking }, {
      count: 1, ids: [id], blocking: false,
    })
    assert.ok(stale.message.trim())
  }
  try {
    for (const kind of ['旧代', '未来代', '缺失代数', '无效代数', '坏 JSON']) {
      for (const relation of ['same', 'ancestor', 'descendant']) {
        const parent = join(root, kind, relation)
        const child = join(parent, 'child')
        mkdirSync(child, { recursive: true })
        const storedCwd = relation === 'descendant' ? child : parent
        const startCwd = relation === 'ancestor' ? child : parent
        const storedSession = 'fg15-stored-' + kind + '-' + relation
        const startSession = 'fg15-start-' + kind + '-' + relation
        const initial = makeHost(storedCwd, storedSession)
        const { flowId } = await initial.tool('flowgate_start', { title: kind })
        const { storageRevision, ...raw } = storedSnapshot(storedCwd, flowId)
        if (kind === '旧代') raw.schemaVersion = FLOW_SNAPSHOT_VERSION - 1
        if (kind === '未来代') raw.schemaVersion = FLOW_SNAPSHOT_VERSION + 1
        if (kind === '缺失代数') delete raw.schemaVersion
        if (kind === '无效代数') raw.schemaVersion = String(FLOW_SNAPSHOT_VERSION - 1)
        const body = kind === '坏 JSON' ? '{broken' : JSON.stringify(raw)
        withTestDatabase((db) => {
          assert.equal(db.prepare('UPDATE flows SET body = ? WHERE id = ? AND live = 1').run(body, flowId).changes, 1)
        })

        const restarted = makeHost(startCwd, startSession)
        const readView = () => restarted.request('/api/flowgate/state?sessionId=' + encodeURIComponent(startSession))
        const before = await readView()
        assert.equal(before.status, 200, JSON.stringify(before.body))
        assert.equal(before.body.active, false)
        assert.equal(before.body.workspace.flow, null)
        if (kind === '旧代') {
          assert.equal(before.body.workspace.blockedBy, null)
          assert.deepEqual(before.body.workspace.neighbors, [])
          assertStale(before.body.staleLive, flowId)
          assert.deepEqual(before.body.workspace.staleLive, before.body.staleLive)
          const status = await restarted.tool('flowgate_status', {})
          assert.equal(status.active, false)
          assert.deepEqual(status.health.staleLive, before.body.staleLive)
        } else {
          assert.equal(before.body.staleLive, undefined)
          assert.equal(before.body.workspace.blockedBy.relation, relation)
        }

        // FG-17：只有同目录的损坏记录进入 status 的载入诊断。
        if (relation === 'same') {
          const status = await restarted.tool('flowgate_status', {})
          assert.equal(status.active, false)
          assert.equal(status.health.loadProblems.length, 1)
          const [problem] = status.health.loadProblems
          assert.equal(problem.file, flowId)
          if (kind === '坏 JSON') {
            assert.equal(problem.reason, 'bad-json')
            assert.equal(problem.bytes, Buffer.byteLength(body))
            assert.ok(problem.limit >= problem.bytes)
            assert.match(problem.message, /不可解析/)
          } else {
            assert.equal(problem.reason, kind === '未来代' ? 'future-version' : 'stale-version')
            assert.equal(problem.from, Number.isInteger(raw.schemaVersion) ? raw.schemaVersion : 0)
            assert.equal(problem.limit, FLOW_SNAPSHOT_VERSION)
            assert.match(problem.message, /本次未载入/)
          }
        }

        const started = await restarted.request('/api/flowgate/action', {
          sessionId: startSession, action: 'start', payload: { title: 'FG-15 测试开工' },
        })
        if (kind === '旧代') {
          assert.equal(started.status, 200, JSON.stringify(started.body))
          assert.equal(started.body.stage, 'S1')
          assert.notEqual(started.body.id, flowId)
          const after = await readView()
          assert.equal(after.body.active, true)
          assert.equal(after.body.id, started.body.id)
          assertStale(after.body.staleLive, flowId)
        } else {
          assert.equal(started.status, 409, JSON.stringify(started.body))
          assert.equal(started.body.code, 'workspace-busy')
          assert.equal(started.body.blockedBy.relation, relation)
        }
        withTestDatabase((db) => {
          assert.equal(db.prepare('SELECT body FROM flows WHERE id = ? AND live = 1').get(flowId)?.body, body)
        })
      }
    }
  } finally {
    if (previousHome === undefined) delete process.env.DSH_FLOWGATE_HOME
    else process.env.DSH_FLOWGATE_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
})

await checkAsync('FG-17 flowgate_status 返回当前代快照的 rejected-field 诊断', async () => {
  const ws = workspace('fg17-rejected-field')
  const sid = 'fg17-rejected-field'
  const initial = makeHost(ws, sid)
  const { flowId } = await initial.tool('flowgate_start', { title: '评审凭据缺失' })
  const raw = storedSnapshot(ws, flowId)
  assert.equal(raw.schemaVersion, FLOW_SNAPSHOT_VERSION)
  delete raw.stages.S3.reviewOverrides
  replaceStoredBody(ws, flowId, raw)

  const restarted = makeHost(ws, sid)
  const status = await restarted.tool('flowgate_status', {})
  assert.equal(status.active, false)
  assert.equal(status.health.loadProblems.length, 1)
  const [problem] = status.health.loadProblems
  assert.equal(problem.file, flowId)
  assert.equal(problem.reason, 'rejected-field')
  assert.match(problem.message, /stages\.S3\.reviewOverrides/)
})

// G09：历史详情必须按流程自己的 id 取。同一个会话开了新流程之后，
// 再按 sessionId 问只会拿到新的那条——用户以为在翻旧账，看的却是今天的。
{
  const ws = mkdtempSync(join(tmpdir(), 'flowgate-历史详情-'))
  const host = makeHost(ws, 'hist')
  try {
    await host.tool('flowgate_start', { title: '第一条', preset: 'fast' })
    const first = (await host.request('/api/flowgate/state?sessionId=hist')).body
    await host.tool('flowgate_cancel', { reason: '腾出位置开第二条' })
    await host.tool('flowgate_start', { title: '第二条', preset: 'strict' })
    const second = (await host.request('/api/flowgate/state?sessionId=hist')).body
    const current = (await host.request('/api/flowgate/state?sessionId=hist')).body
    const history = await host.request('/api/flowgate/state?sessionId=hist&flowId=' + encodeURIComponent(first.id))
    const missing = await host.request('/api/flowgate/state?sessionId=hist&flowId=f_不存在&cwd=' + encodeURIComponent(ws))
    check('同会话换新流程后，按 flowId 仍然取得到当初那条', () => {
      assert.notEqual(first.id, second.id)
      // 不带 flowId 时只能拿到当前这条：这正是「用错键」的表现。
      assert.equal(current.id, second.id)
      assert.equal(history.status, 200)
      assert.equal(history.body.id, first.id)
      assert.equal(history.body.title, '第一条')
      assert.equal(history.body.cancelled, true)
      assert.equal(history.body.preset, 'fast')
    })
    check('历史视图不借用当前会话的等待器与门禁', () => {
      // 历史快照不绑活会话：没有等待器，也就没有「门禁还在等你点」这种说法。
      assert.equal(history.body.waiting, false)
      assert.equal(history.body.waitingKind, null)
      assert.equal(history.body.gate.pending, false)
      assert.equal(history.body.doc.interrupted, false)
      assert.equal(history.body.activity, null)
      assert.equal(history.body.nudge, null)
    })
    check('找不到这条流程时明确报找不到，不退回当前流程', () => {
      assert.equal(missing.status, 404)
      assert.match(missing.body.error, /找不到这条流程/)
    })
    // 结束的流程仍然读得到：历史详情看的本来就是已经收尾的那条。
    await host.tool('flowgate_cancel', { reason: '收尾' })
    const archived = await host.request('/api/flowgate/state?sessionId=hist&flowId=' + encodeURIComponent(second.id))
    check('已结束的流程仍可按 flowId 取回，且不带可操作门禁', () => {
      assert.equal(archived.status, 200)
      assert.equal(archived.body.id, second.id)
      assert.equal(archived.body.finished, true)
      assert.equal(archived.body.waiting, false)
    })
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 内容、规则与执行证据必须通过真实宿主工具与 HTTP 门禁串起来，不能只测纯函数。
// ---------------------------------------------------------------------------
async function provenanceFixture(label, criteria, command = 'npm test') {
  const ws = mkdtempSync(join(tmpdir(), 'flowgate-provenance-' + label + '-'))
  const sid = 'provenance-' + label
  const files = ['src/session.mjs', 'src/helper.mjs']
  mkdirSync(join(ws, 'src'))
  writeFileSync(join(ws, 'src/session.mjs'), 'export const response = (expired) => expired ? 401 : 200\n')
  writeFileSync(join(ws, 'src/helper.mjs'), 'export const unchanged = true\n')
  if (command !== 'npm test' || criteria?.some(({ verification }) => verification.method === 'integration')) {
    mkdirSync(join(ws, 'test'))
    writeFileSync(join(ws, 'test/session.test.mjs'), "import assert from 'node:assert/strict'\nimport { response } from '../src/session.mjs'\nassert.equal(response(true), 401)\n")
    files.push('test/session.test.mjs')
  }
  const px = makeHost(ws, sid)
  px.shell.run = async () => ({
    exitCode: 0, signal: null, timedOut: false, aborted: false,
    stdout: { text: ' M src/session.mjs\n M src/helper.mjs\n---numstat---\n1\t1\tsrc/session.mjs\n1\t1\tsrc/helper.mjs\n', truncated: false },
    stderr: { text: '', truncated: false },
  })
  const act = (action, payload) => px.request('/api/flowgate/action', { sessionId: sid, action, payload })
  const state = async () => (await px.request('/api/flowgate/state?sessionId=' + sid)).body
  // 判 pass 的角度要有本轮读取痕迹（G63），而痕迹随阶段切换清空：这批用例验的是落盘凭据
  // 与死循环判定，不是读取痕迹本身，所以每次交评审前重放一遍守卫放行，模拟真的读过文件。
  const readSources = async () => {
    for (const file of new Set(files)) await px.guard('read', { file_path: join(ws, file) })
  }
  const round = async (name, args, payload) => {
    if (name === 'flowgate_review') await readSources()
    const pending = px.tool(name, args)
    await tick()
    const view = await state()
    const confirmation = view.stage === 'S2' && payload.decision === 'pass' && view.reviewDefects?.length ? {
      reviewDefectRound: view.reviewDefectRound,
      resolvedReviewDefectIds: view.reviewDefects.map(({ id }) => id),
    } : {}
    const result = await act('gate', { ...payload, ...confirmation })
    assert.equal(result.status, 200, JSON.stringify(result.body))
    await pending
    return result
  }
  const angles = ['correctness', 'safety'].map((id) => ({ id, name: id, verdict: 'pass', findings: [] }))
  const readDirections = async () => plannedTestResults((await state()).directions)
  await px.tool('flowgate_start', { title: label, preset: 'fast' })
  const docArgs = withGrill('flowgate_doc', {
    html: '<html><body><p>按内容与执行证据验收</p></body></html>',
    scope: {
      // 验收方案体检会拦住「声明了 unit 验收却没有测试命令」：这个夹具要走完整条流程，
      // 所以补一条真实可用的测试命令，而不是每次批准都接受缺口。
      commands: !criteria || criteria.some(({ verification }) => ['unit', 'integration'].includes(verification.method)) ? [command] : [],
      files_expected_to_change: files,
      capabilities: ['过期请求拒绝'], out_of_scope_explicitly: [],
      acceptance_criteria: criteria ?? [{ id: 'AC-1', when: '会话过期后发请求', then: '返回 401', verification: { method: 'unit', procedure: '调用 response(true) 并断言状态码', commands: [command] } }],
    },
  })
  const doc = await px.tools.get('flowgate_doc').execute(docArgs, {
    name: 'flowgate_doc', arguments: docArgs, agent: { session: { header: { id: sid, cwd: ws } } },
  })
  assert.equal(doc.decision, 'submitted', JSON.stringify(doc))
  const approval = await act('doc', { decision: 'approve' })
  assert.equal(approval.status, 200, JSON.stringify(approval.body))
  await round('flowgate_gate', {}, { decision: 'pass' })
  return { ws, sid, px, act, state, round, readSources, angles, readDirections }
}

{
  const fx = await provenanceFixture('preset-request-replay')
  try {
    const before = await fx.state()
    const { action, payload } = strictPresetAction(before, 'reopen')
    const post = (host, body) => host.request('/api/flowgate/action', {
      sessionId: fx.sid, action, ...body,
    })
    const unconfirmed = await post(fx.px, { payload, requestId: 'preset-reopen-unconfirmed' })
    assert.equal(unconfirmed.status, 409, JSON.stringify(unconfirmed.body))
    assert.equal(unconfirmed.body.code, 'preset-confirmation-required')
    assert.equal((await fx.state()).stage, 'S3')

    const request = { payload: { ...payload, confirmed: true }, requestId: 'preset-reopen-once' }
    const priorDeliveries = fx.px.delivered.length
    const responses = await Promise.all([post(fx.px, request), post(fx.px, request)])
    for (const response of responses) {
      assert.equal(response.status, 200, JSON.stringify(response.body))
      assert.equal(response.body.stage, 'S1')
      assert.equal(response.body.preset, 'strict')
      assert.equal(response.body.actionReceipt.id, request.requestId)
    }
    assert.deepEqual(responses.map(({ body }) => body.actionReceipt.replayed).sort(), [false, true])
    await tick()
    assert.equal(fx.px.delivered.length, priorDeliveries + 1)
    assert.match(fx.px.delivered.at(-1).message.content[0].text, /S1 已重新开启/)

    const cold = makeHost(fx.ws, fx.sid)
    const restored = await cold.request('/api/flowgate/state?sessionId=' + fx.sid)
    assert.equal(restored.status, 200, JSON.stringify(restored.body))
    assert.equal(restored.body.id, before.id)
    assert.equal(restored.body.stage, 'S1')
    const replayed = await post(cold, request)
    assert.equal(replayed.status, 200, JSON.stringify(replayed.body))
    assert.deepEqual(replayed.body.actionReceipt, { id: request.requestId, replayed: true })
    assert.equal(replayed.body.id, before.id)
    assert.equal(replayed.body.stage, 'S1')
    assert.equal(replayed.body.scope.frozen, false)
    const conflict = await post(cold, { ...request, payload: { ...request.payload, preset: 'fast' } })
    assert.equal(conflict.status, 409, JSON.stringify(conflict.body))
    assert.equal(conflict.body.code, 'request-id-conflict')
    await tick()
    assert.equal(cold.delivered.length, 0)
    const events = readEvents(fx.ws).events
    check('N13 并发与冷恢复重试仅执行和通知一次，同 ID 异请求冲突', () => {
      assert.equal(events.filter((event) => event.type === 'preset.upgraded').length, 1)
      assert.equal(events.filter((event) => event.type === 'flow.rollback').length, 1)
    })
  } finally {
    rmSync(fx.ws, { recursive: true, force: true })
  }
}

{
  const fx = await provenanceFixture('preset-stale-after-review')
  try {
    const preview = strictPresetAction(await fx.state(), 'reopen')
    await fx.readSources()
    const review = fx.px.tool('flowgate_review', { angles: fx.angles })
    await tick()
    const reviewed = await fx.state()
    const refreshed = strictPresetAction(reviewed, 'reopen')
    assert.notEqual(preview.payload.expected.marker, refreshed.payload.expected.marker)
    const stale = await fx.act(preview.action, { ...preview.payload, confirmed: true })
    assert.equal(stale.status, 409, JSON.stringify(stale.body))
    assert.equal(stale.body.code, 'preset-stale')
    const unchanged = await fx.state()
    assert.equal(unchanged.stage, 'S3')
    assert.equal(unchanged.preset, 'fast')
    assert.equal(unchanged.review.id, reviewed.review.id)
    assert.equal(unchanged.gate.request.id, reviewed.gate.request.id)
    const pass = unchanged.actions.passReview
    assert.equal(pass.allowed, true, pass.reason)
    const passed = await fx.act(pass.action, pass.payload)
    const receipt = await review
    check('N15 S3 同轮交件后旧切档确认过期，正常评审仍可通过', () => {
      assert.equal(passed.status, 200, JSON.stringify(passed.body))
      assert.equal(passed.body.stage, 'S4')
      assert.equal(receipt.decision, 'pass')
    })
  } finally {
    rmSync(fx.ws, { recursive: true, force: true })
  }
}

{
  const fx = await provenanceFixture('finding-spoofs-unicode')
  try {
    assert.equal((await fx.act('setGateMode', { mode: 'manual' })).status, 200)
    const schema = fx.px.tools.get('flowgate_review').parameters.properties.angles.items.properties.findings.items
    check('发现的参数模式不先于逐条校验拒绝混合报告', () => {
      assert.equal(schema.required, undefined)
      assert.equal(schema.allOf, undefined)
      assert.equal(schema.properties.repro.required, undefined)
      assert.equal(schema.properties.counter.properties.survived.enum, undefined)
    })
    writeFileSync(join(fx.ws, 'src/session.mjs'), 'export const response = () => 401\nexport const 处理 = response\n')
    const base = { file: 'src/session.mjs', line: 1, severity: 'MAJOR', kind: 'defect', ac: 'AC-1',
      summary: 'response 分支异常', evidence: 'response',
      repro: { when: '调用 response()', expected: '返回 200', actual: '返回 401' },
      counter: { attempt: '我尝试确认分支是否已改为 200', survived: true } }
    const pending = fx.px.tool('flowgate_review', { angles: [{ id: 'correctness', name: '正确性', verdict: 'blocking',
      rejectedFindings: [{ index: 0, severity: 'MAJOR', missing: ['counter'] }],
      findings: [{ ...base, unverified: true, unverifiedReason: '伪造的原因' },
        { ...base, evidence: '处理', summary: '处理 分支异常' }] }] })
    await tick()
    const angle = (await fx.state()).review.angles[0]
    check('已核实的严重发现不能靠伪造 unverified 降级', () => {
      assert.equal(angle.findings.length, 2)
      assert.ok(angle.findings.every((item) => item.blocking === true && item.unverified !== true))
      assert.ok(angle.findings.every((item) => !Object.hasOwn(item, 'unverifiedReason')))
      assert.equal(Object.hasOwn(angle, 'rejectedFindings'), false)
    })
    check('Unicode 标识符能从真实源码核对通过', () => {
      assert.equal(angle.findings[1].evidence, '处理')
      assert.equal(angle.findings[1].blocking, true)
    })
    assert.equal((await fx.act('gate', { decision: 'back', to: 'S2', trigger: 'review' })).status, 200)
    await pending
    await fx.px.tool('flowgate_cancel', {})
  } finally { rmSync(fx.ws, { recursive: true, force: true }) }
}

{
  const fx = await provenanceFixture('finding-evidence')
  try {
    assert.equal((await fx.act('setGateMode', { mode: 'manual' })).status, 200)
    const base = { file: 'src/session.mjs', kind: 'defect', line: 1, evidence: 'response', severity: 'MAJOR', ac: 'AC-1',
      summary: '过期分支返回错误状态', repro: { when: '调用 response(true)', expected: '401', actual: '200' },
      counter: { attempt: '我尝试证明过期分支已正确返回 401', survived: true } }
    const findings = [
      { ...base, kind: undefined },
      { ...base, evidence: undefined },
      { ...base, line: undefined },
      { ...base, repro: { when: '调用 response(true)', expected: '401', actual: '401' } },
      { ...base, counter: { attempt: '自我反驳', survived: false } },
      { ...base, evidence: 'a'.repeat(65) },
      { ...base, kind: 'design', basis: undefined },
      { ...base, evidence: 'notInSource' },
      { ...base, kind: 'design', evidence: 'response', basis: { quote: '不存在的一行', conflict: '违反过期约定' } },
      { ...base, line: 999 },
      { ...base, severity: 'MINOR', counter: undefined },
    ]
    const pending = fx.px.tool('flowgate_review', { angles: [{ id: 'correctness', name: '正确性', verdict: 'advisory', findings }] })
    await tick()
    const view = await fx.state()
    check('缺字段逐条丢弃并保留安全的索引和缺项，不泄漏原文', () => {
      const rejected = view.review.angles[0].rejectedFindings
      assert.equal(rejected.length, 7)
      assert.deepEqual(rejected.map((item) => item.index).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6])
      // 键集合仍是白名单：只允许多一个 invalid，且它只带字段名与固定说明——
      // 提交者写的原文（整行源码、超长串）一律不进快照。
      assert.ok(rejected.every((item) => ['index,missing,severity', 'index,invalid,missing,severity']
        .includes(Object.keys(item).sort().join(','))))
      const withInvalid = rejected.filter((item) => item.invalid)
      assert.equal(withInvalid.length, 1, '只有 index 5 的 evidence 是「写了但不合格」，不是漏写')
      assert.deepEqual(withInvalid[0].invalid, [{ field: 'evidence', why: '不是文件里真实出现的标识符：整行源码、一句话描述、超长串都不算' }])
      assert.ok(rejected.some((item) => item.index === 3 && item.missing.includes('repro.actual')))
      assert.ok(rejected.some((item) => item.index === 4 && item.missing.includes('counter.survived')))
    })
    check('严重发现的源码证据对不上时保留严重度但不阻塞', () => {
      assert.equal(view.review.angles[0].findings.length, 4)
      assert.equal(view.review.counts.unverified, 3)
      assert.equal(view.review.counts.unverifiedSevere, 3)
      assert.equal(view.review.counts.blocking, 0)
      assert.equal(view.review.counts.advisories, 4)
      assert.equal(view.review.angles[0].verdict, 'advisory')
      const reasons = view.review.angles[0].findings.filter((item) => item.unverified).map((item) => item.unverifiedReason)
      assert.ok(reasons.some((reason) => /evidence 标识符 notInSource 不在/.test(reason)))
      assert.ok(reasons.some((reason) => /basis.quote 不是/.test(reason)))
      assert.ok(reasons.some((reason) => /line 999 超出/.test(reason)))
    })
    assert.equal((await fx.act('gate', { decision: 'back', to: 'S2', trigger: 'review' })).status, 200)
    await pending
    await fx.px.tool('flowgate_cancel', {})
  } finally { rmSync(fx.ws, { recursive: true, force: true }) }
}

{
  const fx = await provenanceFixture('finding-evidence-boundaries')
  try {
    assert.equal((await fx.act('setGateMode', { mode: 'manual' })).status, 200)
    const longQuote = 'export const longQuote = \"' + 'x'.repeat(305) + '\"'
    writeFileSync(join(fx.ws, 'src/session.mjs'), 'export const response = () => 401\n  const indented = response\n' + longQuote + '\n')
    const base = { file: 'src/session.mjs', line: 1, severity: 'MAJOR', kind: 'defect', ac: 'AC-1',
      summary: 'response 分支错误', evidence: 'response',
      repro: { when: '调用 response()', expected: '返回 200', actual: '返回 401' },
      counter: { attempt: '尝试检查其他路径', survived: true } }
    const design = { ...base, kind: 'design', evidence: 'indented',
      basis: { quote: '  const indented = response', conflict: '与约定冲突' } }
    const findings = [
      // 合格发现额外带嵌套的非契约字段与超大对象：它们一律不许进快照。
      { ...base,
        repro: { ...base.repro, expected: 'a'.repeat(200) + 'X', actual: 'a'.repeat(200) + 'Y', payload: { blob: 'x'.repeat(512 * 1024) } },
        counter: { ...base.counter, payload: { blob: 'y'.repeat(512 * 1024) } },
        ignored: 'z'.repeat(512 * 1024) },
      { ...design, evidence: 'longQuote', basis: { ...design.basis, quote: longQuote } },
      design,
      // 少写行首缩进不再判未核实：模型交 JSON 最常丢的就是缩进（G46）。
      { ...design, basis: { ...design.basis, quote: 'const indented = response' } },
      { ...design, basis: { ...design.basis, quote: 'const  indented = response' } },
      { ...base, file: undefined }, { ...base, summary: undefined }, { ...base, kind: undefined },
      { ...base, evidence: undefined }, { ...base, line: undefined },
      { ...base, repro: { ...base.repro, when: undefined } },
      { ...base, repro: { ...base.repro, expected: undefined } },
      { ...base, repro: { ...base.repro, actual: undefined } },
      { ...design, basis: { ...design.basis, quote: undefined } },
      { ...design, basis: { ...design.basis, conflict: undefined } },
      { ...base, counter: { ...base.counter, attempt: undefined } },
      { ...base, counter: { ...base.counter, survived: false } },
      { ...base, severity: 'X'.repeat(65536) },
    ]
    const pending = fx.px.tool('flowgate_review', { angles: [{ id: 'correctness', name: '正确性', verdict: 'pass', findings }] })
    await tick()
    const view = await fx.state()
    const angle = view.review.angles[0]
    check('手工结论按已核实严重项推导，原声称另存冲突', () => {
      assert.equal(angle.verdict, 'blocking')
      assert.deepEqual(angle.verdictConflict, { declared: 'pass', derived: 'blocking' })
    })
    check('按原文判定超长差异和逐字引文，且只保存合同字段', () => {
      assert.equal(angle.findings.length, 5)
      assert.equal(angle.findings[0].unverified, undefined)
      assert.notEqual(angle.findings[0].repro.expected, angle.findings[0].repro.actual)
      assert.match(angle.findings[0].repro.expected, /SHA-256/)
      assert.equal(angle.findings[1].unverified, undefined)
      assert.match(angle.findings[1].basis.quote, /SHA-256/)
      assert.equal(angle.findings[2].unverified, undefined)
      // 去掉行首缩进与原文是同一行；行内多一个空格就不是了。
      assert.equal(angle.findings[3].unverified, undefined)
      assert.equal(angle.findings[4].unverified, true)
      assert.match(angle.findings[4].unverifiedReason, /basis.quote 不是/)
      assert.equal(Object.hasOwn(angle.findings[0], 'ignored'), false)
      // 嵌套位置上的非合同字段同样不许落盘：子代理入口不过 schema，
      // 原样保留一个 512KB 的嵌套对象就能把快照顶过冷恢复上限。
      assert.equal(Object.hasOwn(angle.findings[0].repro, 'payload'), false)
      assert.equal(Object.hasOwn(angle.findings[0].counter, 'payload'), false)
    })
    check('必填字段逐个拒绝，非法严重度不以原文写入快照', () => {
      const rejected = new Map(angle.rejectedFindings.map((item) => [item.index, item]))
      // 前五条是落盘的五条发现，缺口从第 6 条（index 5）起。
      for (const [index, field] of [[5, 'file'], [6, 'summary'], [7, 'kind'], [8, 'evidence'],
        [9, 'line'], [10, 'repro.when'], [11, 'repro.expected'], [12, 'repro.actual'],
        [13, 'basis.quote'], [14, 'basis.conflict'], [15, 'counter.attempt'], [16, 'counter.survived'], [17, 'severity']]) {
        assert.ok(rejected.get(index)?.missing.includes(field), field)
      }
      assert.equal(rejected.get(17).severity, 'INVALID')
      assert.ok(JSON.stringify(view.review).length < 16000)
    })
    assert.equal((await fx.act('gate', { decision: 'back', to: 'S2', trigger: 'review' })).status, 200)
    await pending
    await fx.px.tool('flowgate_cancel', {})
  } finally { rmSync(fx.ws, { recursive: true, force: true }) }
}

// AC1：范围外的严重发现仍保留展示严重度，只有已核实项能触发升档回退。
for (const severity of ['MAJOR', 'CRITICAL']) {
  for (const mixed of [false, true]) {
    const fx = await provenanceFixture('outside-evidence-' + severity + '-' + mixed)
    try {
      writeFileSync(join(fx.ws, 'src/outside.mjs'), 'export const outside = true\n')
      const unverified = reviewFinding({ file: 'src/outside.mjs', severity, evidence: 'missingOutside', summary: '未核实的范围外发现' })
      const verified = reviewFinding({ file: 'src/outside.mjs', severity, evidence: 'outside', summary: '已核实的范围外发现' })
      const pending = fx.px.tool('flowgate_review', { angles: [{ id: 'correctness', name: '正确性', verdict: 'blocking',
        findings: mixed ? [unverified, verified] : [unverified] }] })
      await tick()
      const before = await fx.state()
      const waiter = currentService().gates.waiters.get(fx.sid)
      const expectedOutside = mixed ? [{ file: 'src/outside.mjs', severity, angle: '正确性' }] : []
      check('AC1 ' + severity + (mixed ? ' 混合证据' : ' 仅未核实') + '保留严重度、范围与未核实原因', () => {
        const findings = before.review.angles[0].findings
        assert.equal(findings.length, mixed ? 2 : 1)
        assert.ok(findings.every((item) => item.severity === severity && item.fileInScope === false && item.blocking === false))
        assert.equal(findings[0].unverified, true)
        assert.match(findings[0].unverifiedReason, /evidence 标识符 missingOutside 不在/)
        if (mixed) assert.equal(findings[1].unverified, undefined)
        assert.equal(before.review.counts.blocking, 0)
        assert.equal(before.review.counts.advisories, findings.length)
        assert.equal(before.review.counts.unverifiedSevere, 1)
        assert.deepEqual(before.reviewOutsideScope, expectedOutside)
        // 整条角度的发现全未核实：产物自己没站住，交件侧当场就拒绝开闸（N10）。
        // 混合证据里有一条已核实，角度站得住，门禁照常打开。
        if (mixed) assert.ok(waiter)
        else assert.equal(waiter, undefined)
      })
      if (!mixed) {
        const refused = await pending
        check('AC1 ' + severity + ' 仅未核实：交件当场返回 needs-revision，门禁不开', () => {
          assert.equal(refused.decision, 'needs-revision')
          // FG-E02：revisions 逐条列到 finding，含「evidence 标识符 xxx 不在 …」。
          assert.match(String(refused.revisions), /不在|证据对不上/)
          assert.equal(before.gate.request, null)
        })
        // 交件已经说过一遍，flowgate_wait 不能换个说法重开一次等待：那样 Agent 会
        // 为一个永远不会来的签名挂住（N10）。它只把同一份缺口复述一遍就返回。
        const impatient = await fx.px.tool('flowgate_wait', {})
        check('AC1 ' + severity + ' 仅未核实：flowgate_wait 不挂起，只复述同一份缺口', () => {
          assert.equal(impatient.decision, 'needs-revision')
          assert.equal(impatient.stage, 'S3')
          assert.match(String(impatient.revisions), /不在|证据对不上/)
          assert.match(String(impatient.message), /门禁没有打开/)
        })
      }
      const action = strictPresetAction(before, 'reopen')
      const upgraded = await fx.px.request('/api/flowgate/action', { sessionId: fx.sid, action: action.action,
        requestId: 'n15-evidence-' + severity + '-' + mixed, payload: { ...action.payload, confirmed: true } })
      check('N15 ' + severity + ' 切档重开并作废当前评审', () => {
        assert.equal(upgraded.status, 200, JSON.stringify(upgraded.body))
        assert.equal(upgraded.body.preset, 'strict')
        assert.equal(upgraded.body.stage, 'S1')
        assert.equal(upgraded.body.scope.frozen, false)
        assert.equal(upgraded.body.review, null)
        assert.equal(currentService().gates.waiters.get(fx.sid), undefined)
      })
      if (mixed) {
        const result = await pending
        assert.equal(result.decision, 'reopened')
        assert.equal(result.next, 'S1')
      }
      await fx.px.tool('flowgate_cancel', {})
      if (!mixed) await pending
    } finally { rmSync(fx.ws, { recursive: true, force: true }) }
  }
}

// AC2：上限按原始数组预检；拒绝整份提交，不改旧报告或其门禁等待。
{
  const fx = await provenanceFixture('hard-cap-atomic')
  try {
    const base = reviewFinding({ file: 'src/session.mjs', evidence: 'response' })
    const valid = Array.from({ length: 197 }, (_, i) => ({ ...base, severity: i === 0 ? 'MINOR' : 'MAJOR', summary: '有效发现 ' + i }))
    const findings = [...valid, { ...base, severity: 'CRITICAL', evidence: 'missingResponse' },
      { ...base, line: 999 }, { ...base, evidence: undefined }]
    const angle = (name, items, id = 'correctness') => ({ id, name, verdict: 'blocking', findings: items })
    const pending = fx.px.tool('flowgate_review', { angles: [angle('原报告', findings)] })
    await tick()
    const before = await fx.state()
    const service = currentService()
    const flow = service.get(fx.sid)
    const oldReview = flow.review
    const waiter = service.gates.waiters.get(fx.sid)
    const disk = storedSnapshot(fx.ws, flow.id)
    const audit = readEvents(fx.ws).events
    check('AC2 200 条仍逐条校验证据与缺失字段，不静默跳过校验', () => {
      const stored = before.review.angles[0]
      assert.equal(findings.length, 200)
      assert.equal(stored.findings.length, 199)
      assert.equal(stored.rejectedFindings.length, 1)
      assert.equal(stored.rejectedFindings[0].index, 199)
      assert.ok(stored.rejectedFindings[0].missing.includes('evidence'))
      assert.equal(before.review.counts.total, 199)
      assert.equal(before.review.counts.blocking, 196)
      assert.equal(before.review.counts.advisories, 3)
      assert.equal(before.review.counts.unverified, 2)
      assert.equal(before.review.counts.unverifiedSevere, 2)
      assert.ok(stored.findings.some((item) => item.severity === 'CRITICAL' && /missingResponse/.test(item.unverifiedReason)))
      assert.ok(stored.findings.some((item) => /line 999 超出/.test(item.unverifiedReason)))
      assert.equal(Object.hasOwn(stored, 'omittedCounts'), false)
      // 第 200 条是 MAJOR 却缺 evidence：它被丢弃，于是这份产物自己没站住，
      // 交件当场判 needs-revision、门禁不开（N10）。上限与逐条校验照常跑完，
      // 下面的「状态原样保留」断言依赖的正是这个「没开闸」的基准状态。
      assert.equal(waiter, undefined)
      assert.equal(before.waiting, false)
      assert.deepEqual({ ...disk.review, overrides: null }, before.review)
    })
    const overflow = (count) => Array.from({ length: count }, () => ({ ...base }))
    const prefix = '这些评审角度的发现超过单角度上限 200 条：'
    const suffix = '；请缩减到上限以内后重新提交整份报告。'
    const longNames = Array.from({ length: 12 }, (_, i) => '角度' + i + '长'.repeat(200))
    const longListed = longNames.slice(0, 10).map((name, i) => name.slice(0, 120) + '…（超长已截断） ' + (201 + i) + ' 条')
    const asciiPrefix = 'x'.repeat(119)
    const cases = [
      { label: '201 整份拒绝', angles: [angle('正确性', overflow(201))], message: prefix + '正确性 201 条' + suffix },
      { label: '空白名称回退到去除首尾空白的 id',
        angles: [angle(' \t ', overflow(201), ' correctness ')],
        message: prefix + 'correctness 201 条' + suffix },
      { label: '长名称去除首尾空白后在 emoji 前截断',
        angles: [angle(' ' + asciiPrefix + '😀 ', overflow(201))],
        message: prefix + asciiPrefix + '…（超长已截断） 201 条' + suffix },
      { label: '多角度只有一个超限', angles: [angle('合格角度', valid), angle('安全性', overflow(201), 'safety')], message: prefix + '安全性 201 条' + suffix },
      { label: '所有超限角度均列入错误', angles: [angle('正确性', overflow(201)), angle('安全性', overflow(202), 'safety')], message: prefix + '正确性 201 条、安全性 202 条' + suffix },
      { label: '长名称限 120 且只列前十角度和剩余数量',
        angles: longNames.map((name, i) => angle(name, overflow(201 + i), 'angle-' + i)),
        message: prefix + [...longListed, '另有 2 个角度超限'].join('、') + suffix },
      { label: '无效发现仍按原始数组长度计数', angles: [angle('无效发现', Array.from({ length: 201 }, (_, i) => i % 2 ? {} : null))], message: prefix + '无效发现 201 条' + suffix },
    ]
    for (const item of cases) {
      const error = await fx.px.tool('flowgate_review', { angles: item.angles }).catch((error) => error)
      const after = await fx.state()
      check('AC2 ' + item.label + '，报告、磁盘和等待器原样保留', () => {
        assert.ok(error instanceof RangeError)
        assert.equal(error.message, item.message)
        assert.ok(error.message.length <= 2000 + '…（超长已截断）'.length)
        assert.equal(flow.review, oldReview)
        assert.deepEqual(after.review, before.review)
        assert.equal(after.stage, before.stage)
        assert.deepEqual(after.stages, before.stages)
        assert.deepEqual(after.gate, before.gate)
        assert.equal(after.waiting, before.waiting)
        assert.equal(after.waitingKind, before.waitingKind)
        assert.equal(service.gates.waiters.get(fx.sid), waiter)
        assert.deepEqual(storedSnapshot(fx.ws, flow.id), disk)
        assert.deepEqual(readEvents(fx.ws).events, audit)
      })
    }
    const reduced = fx.px.tool('flowgate_review', { angles: [angle('缩减后的报告', overflow(200))] })
    await tick()
    const resubmitted = await fx.state()
    check('AC2 超限报告缩减至 200 后可重新提交整份报告', () => {
      assert.notEqual(resubmitted.review.id, before.review.id)
      assert.equal(resubmitted.review.angles[0].name, '缩减后的报告')
      assert.equal(resubmitted.review.angles[0].findings.length, 200)
      assert.equal(resubmitted.review.counts.blocking, 200)
      assert.equal(resubmitted.waiting, true)
      assert.notEqual(service.gates.waiters.get(fx.sid), waiter)
      assert.deepEqual({ ...storedSnapshot(fx.ws, flow.id).review, overrides: null }, resubmitted.review)
    })
    await pending
    assert.equal((await fx.act('gate', { decision: 'back', to: 'S2', trigger: 'review' })).status, 200)
    await reduced
    await fx.px.tool('flowgate_cancel', {})
  } finally { rmSync(fx.ws, { recursive: true, force: true }) }
}


{
  const criteria = ['unit', 'integration', 'manual', 'visual', 'unit'].map((method, index) => {
    const automated = method === 'unit' || method === 'integration'
    return {
      id: 'AC-' + (index + 1), when: '验证会话过期行为', then: '返回 401',
      verification: {
        method,
        procedure: method === 'visual'
          ? '用 inspectLayout 测量真实宿主的提示元素和参考元素的左右边界'
          : '调用 response(true) 并断言状态码',
        ...(automated ? { commands: ['npm test'] } : {}),
      },
    }
  })
  const { ws, px, act, state, round, angles, readDirections } = await provenanceFixture('evidence-methods', criteria)
  try {
    await round('flowgate_review', { angles }, { decision: 'pass' })
    const { snapshot } = await state()
    const directions = await readDirections()
    const acceptance = criteria.map(({ id, verification: { method, commands } }) => ({
      ac: id, status: 'pass', method, version: snapshot.id,
      ...(commands ? { command: commands[0], exitCode: 0 } : {}),
    }))
    px.shellResult('npm test', { exitCode: 0 })
    const rejected = await px.tool('flowgate_test', { directions, acceptance })
    const afterRejection = await state()
    check('S4 手工交件的四种方法缺引用均退回：报告留在盘上并逐条打标记', () => {
      assert.equal(rejected.decision, 'needs-revision')
      assert.deepEqual(rejected.revisions, criteria.map(({ id }) => id + ' 缺少 citations'))
      assert.equal(afterRejection.stage, 'S4')
      // R4：退回不再靠「不落盘」。报告留着、标记打在条目上，
      // 签收侧与账本读的都是这一份结论，不会一处说缺证据、一处说未覆盖。
      assert.equal(afterRejection.test?.acceptance?.length, criteria.length, JSON.stringify(afterRejection.test))
      assert.deepEqual(afterRejection.test.acceptance.map((entry) => entry.rejection?.code),
        criteria.map(() => 'evidence-incomplete'))
      assert.equal(afterRejection.gate.pending, false)
      assert.equal(afterRejection.gate.request ?? null, null)
    })

    const citations = [{ file: 'src/session.mjs', line: 1, anchor: 'expired ? 401 : 200' }]
    const unexecuted = await px.tool('flowgate_test', { directions, acceptance: [{
      ...acceptance[4], command: 'npm run build', citations,
    }] })
    assert.equal(unexecuted.decision, 'needs-revision')
    assert.match(unexecuted.revisions[0], /没有这条命令的结果：npm run build/)
    assert.equal((await state()).acceptance.items.find(({ id }) => id === 'AC-5')?.status, 'uncovered')
    const pending = px.tool('flowgate_test', {
      directions,
      acceptance: acceptance.slice(0, 4).map((entry) => ({
        ...entry,
        citations: entry.method === 'integration' ? [{ ...citations[0], anchor: '不存在的片段' }] : citations,
      })),
    })
    await tick()
    const submitted = await state()
    check('S4 核对引用片段，并为视觉验收单独核对 DOM 测量', () => {
      const evidence = Object.fromEntries(submitted.evidenceState.map((item) => [item.id, item]))
      assert.equal(evidence['AC-1'].status, 'verified')
      assert.equal(evidence['AC-2'].status, 'missing')
      assert.match(evidence['AC-2'].reason, /证据引用对不上/)
      assert.equal(evidence['AC-3'].status, 'unsigned')
      assert.equal(evidence['AC-4'].status, 'missing')
      assert.match(evidence['AC-4'].reason, /视觉|宿主|DOM/)
    })
    assert.equal((await act('gate', { decision: 'back', to: 'S2', trigger: 'test' })).status, 200)
    await pending
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
}

{
  const { ws, px, state, round, angles, readDirections } = await provenanceFixture('exit-code-mismatch')
  try {
    await round('flowgate_review', { angles, acceptance: [] }, { decision: 'pass' })
    const atS4 = await state()
    assert.equal(atS4.stage, 'S4')
    const version = atS4.snapshot.id
    const directions = await readDirections()
    const rejected = await px.tool('flowgate_test', {
      directions,
      acceptance: [{
        ac: 'AC-1', status: 'pass', method: 'unit', summary: '命令跑过，但退出码是 1',
        citations: [{ file: 'src/session.mjs', line: 1, anchor: 'expired ? 401 : 200' }],
        command: 'npm test', exitCode: 1, version,
      }],
    })
    const after = await state()
    check('R4 退出码非零却标成通过：交件当场退回，账本说的是同一句', () => {
      assert.equal(rejected.decision, 'needs-revision')
      assert.match(rejected.revisions[0], /AC-1 的退出码是 1，却标成通过/)
      assert.equal(after.test?.acceptance?.[0]?.rejection?.code, 'evidence-incomplete')
      assert.match(after.acceptance.items[0].reason, /AC-1 的退出码是 1，却标成通过/)
      assert.equal(after.gate.request ?? null, null)
    })
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
}

for (const evidenceCase of ['missing', 'uncited', 'valid', 'nonpass-point']) {
  const script = 'test/session.test.mjs'
  const command = 'node ' + script
  const { ws, sid, px, act, state, round, angles, readDirections } = await provenanceFixture('evidence-' + evidenceCase, undefined, command)
  try {
    const reviewedVersion = (await state()).snapshot.id
    await round('flowgate_review', {
      angles,
      acceptance: [{ ac: 'AC-1', status: 'pass', method: 'unit', summary: '静态检查声称通过，不能替代执行', version: reviewedVersion }],
    }, { decision: 'pass' })
    const reviewed = await state()
    assert.equal(reviewed.acceptance.counts.pass, 0)
    const version = reviewed.snapshot.id
    const source = readFileSync(join(ws, 'src/session.mjs'), 'utf8')
    const executed = await import('data:text/javascript,' + encodeURIComponent(source))
    const actualStatus = executed.response(true)
    assert.equal(actualStatus, 401)
    const evidence = '实际调用当前 src/session.mjs response(true) 得到 ' + actualStatus + '，assert.equal(actualStatus, 401) 通过'
    const acceptance = evidenceCase === 'missing' ? [] : [{
      ac: 'AC-1', status: 'pass', method: 'unit', summary: evidence,
      citations: evidenceCase === 'uncited' ? [] : [{ file: 'src/session.mjs', line: 1, anchor: 'expired ? 401 : 200' }],
      command, exitCode: 0, version,
    }]
    const reportedDirections = await readDirections()
    if (evidenceCase === 'nonpass-point') reportedDirections[0].points[0].result = 'uncovered'
    if (evidenceCase === 'uncited') {
      const rejected = await px.tool('flowgate_test', { directions: reportedDirections, acceptance: [{ ac: 'AC-1', status: 'pass', method: 'unit' }] })
      check('S4 缺证据字段时退回原交件并逐项指名', () => {
        assert.equal(rejected.decision, 'needs-revision')
        assert.deepEqual(rejected.revisions, ['AC-1 缺少 citations、command、exitCode'])
      })
      const status = await state()
      assert.equal(status.test?.acceptance?.[0]?.rejection?.code, 'evidence-incomplete')
      assert.equal(status.gate.request ?? null, null)
    }
    const submission = { directions: reportedDirections, acceptance: evidenceCase === 'uncited' ? [] : acceptance }
    if (evidenceCase === 'valid' || evidenceCase === 'nonpass-point') {
      const priorResults = () => readEvents(ws).events.filter((event) => event.sessionId === sid && event.type === 'shell.result')
      if (evidenceCase === 'valid') {
        assert.deepEqual(priorResults(), [])
        const rejected = await px.tool('flowgate_test', submission)
        const after = await state()
        check('FG-19 无宿主执行记录时，S4 退回且账本未覆盖', () => {
          assert.equal(rejected.decision, 'needs-revision')
          assert.equal(rejected.revisions.length, 1)
          assert.match(rejected.revisions[0], /AC-1.*没有这条命令的结果：node test\/session\.test\.mjs/)
          assert.equal(after.stage, 'S4')
          assert.equal(after.gate.request ?? null, null)
          assert.equal(after.acceptance.items[0].status, 'uncovered')
        })
      }
      assert.equal((await px.guard('ops_bash', { command })).kind, 'allow')
      const actual = captureSync(process.execPath, [script], { cwd: ws, timeout: 5000 })
      assert.ifError(actual.error)
      assert.equal(actual.status, 0, actual.stderr)
      assert.equal(actual.stdout + actual.stderr, '')
      px.shellResult(command, { exitCode: actual.status, signal: actual.signal, stdout: actual.stdout, stderr: actual.stderr })
      const observed = priorResults().at(-1)
      assert.equal(observed?.detail?.command, command)
      assert.equal(observed.detail.dir, '.')
      assert.equal(observed.detail.exitCode, 0)
    }
    const pending = px.tool('flowgate_test', submission)
    await tick()
    const submitted = await state()
    const pendingStatus = await px.tool('flowgate_status', {})
    check(evidenceCase + '：FG-05 签收前只显示 pending', () => {
      assert.ok(submitted.closureDecision)
      assert.equal(submitted.closure, null)
      assert.deepEqual(pendingStatus.terminal, { kind: 'pending', label: '进行中' })
    })
    const assertSignedTerminal = async (finished, kind, label) => {
      const status = await px.tool('flowgate_status', {})
      const archived = await px.tool('flowgate_evidence', {})
      check(evidenceCase + '：FG-05 签收后与工作台和证据一致', () => {
        assert.equal(archived.verified, true)
        assert.equal(archived.terminal, kind)
        assert.equal(finished.closure.kind, kind)
        assert.equal(archived.evidence.terminal.at, finished.closure.at)
        assert.deepEqual(status.terminal, {
          kind, label, at: finished.closure.at,
          counts: archived.acceptance.counts, pointCounts: archived.evidence.points.pointCounts,
        })
        assert.deepEqual(status.terminal.counts, finished.closure.counts)
        assert.deepEqual(status.terminal.pointCounts, finished.closure.pointCounts)
      })
    }
    const first = await act('gate', { decision: 'pass' })
    if (evidenceCase === 'valid') {
      const result = await pending
      const finished = await state()
      await assertSignedTerminal(finished, 'passed', '全部验收通过')
      check('当前版本有实际 AC 执行证据且验证要点全通过才记录 passed', () => {
        assert.equal(first.status, 200)
        assert.equal(result.decision, 'pass')
        assert.equal(finished.acceptanceDecision.status, 'passed')
        assert.equal(finished.acceptance.counts.pass, 1)
        assert.equal(finished.acceptance.items[0].summary, evidence)
        assert.equal(finished.acceptance.items[0].citations[0].anchor, 'expired ? 401 : 200')
        assert.equal(finished.acceptance.items[0].version, version)
        assert.equal(finished.finished, true)
      })
    } else {
      const stillPending = await state()
      check(evidenceCase + '：缺执行证据或存在非 pass 要点时最终门禁返回 409', () => {
        assert.equal(first.status, 409)
        assert.match(first.body.error, /acceptUncovered/)
        assert.equal(stillPending.finished, false)
        assert.equal(stillPending.gate.pending, true)
        assert.equal(stillPending.acceptance.counts.pass, evidenceCase === 'nonpass-point' ? 1 : 0)
      })
      const payload = { decision: 'pass', testId: stillPending.test.id, gateId: stillPending.gate.request.id, gapTicket: stillPending.gapTicket, acceptUncovered: true, acceptanceNote: '明确接受未覆盖项，保留账本原状态' }
      if (evidenceCase !== 'nonpass-point') {
        assert.equal(stillPending.evidenceState[0].status, 'missing')
        // E2E-05：一句话搪塞不算说明——要写出缺的是什么，或者留空采用系统判定。
        const vague = await act('gate', { ...payload, uncoveredReasons: { 'AC-1': '退了很多次了' } })
        assert.equal(vague.status, 409)
        assert.match(vague.body.error, /AC-1.*未覆盖原因/)
        // 没有工作台签发的凭据，接口调用方不能替用户签「已明确接受缺口」。
        const forged = await act('gate', { ...payload, gapTicket: null, uncoveredReasons: { 'AC-1': '当前没有文件引用，夹具也没有生成可核对的引用位置' } })
        assert.equal(forged.status, 409)
        assert.match(forged.body.error, /确认凭据/)
        payload.uncoveredReasons = { 'AC-1': '当前没有文件引用，夹具也没有生成可核对的引用位置' }
      }
      const accepted = await act('gate', payload)
      await pending
      const finished = await state()
      await assertSignedTerminal(finished, 'accepted_with_gaps', '带缺口结束')
      check(evidenceCase + '：显式例外记录 accepted-with-gaps，AC 原状态与验证要点不被改写', () => {
        assert.equal(accepted.status, 200)
        assert.equal(finished.finished, true)
        assert.equal(finished.acceptanceDecision.status, 'accepted-with-gaps')
        assert.equal(finished.acceptanceDecision.note, '明确接受未覆盖项，保留账本原状态')
        assert.deepEqual(finished.acceptance, submitted.acceptance)
        assert.deepEqual(finished.test.directions, submitted.test.directions)
        assert.equal(finished.acceptanceDecision.unpassedPoints, evidenceCase === 'nonpass-point' ? 1 : 0)
      })
    }
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
}

async function manualSignoffFixture(label) {
  const criteria = [
    { id: 'AC-1', when: '检查会话过期分支', then: '返回 401', verification: { method: 'manual', procedure: '人工核对状态码', files: ['src/session.mjs'] } },
    { id: 'AC-2', when: '检查共用辅助模块', then: '保留原导出值', verification: { method: 'manual', procedure: '人工核对导出值', files: ['src/helper.mjs'] } },
  ]
  const fx = await provenanceFixture(label, criteria)
  await fx.round('flowgate_review', { angles: fx.angles }, { decision: 'pass' })
  const mode = await fx.act('setGateMode', { mode: 'auto' })
  assert.equal(mode.status, 200, JSON.stringify(mode.body))
  const directions = await fx.readDirections()
  const submit = (summary) => {
    const args = { directions, acceptance: criteria.map(({ id, verification }) => ({
      ac: id, status: 'pass', method: 'manual', summary,
      citations: [{ file: verification.files[0], line: 1, anchor: id === 'AC-1' ? 'expired ? 401 : 200' : 'unchanged = true' }],
    })) }
    return fx.px.tools.get('flowgate_test').execute(args, {
      name: 'flowgate_test', arguments: args, agent: { session: { header: { id: fx.sid, cwd: fx.ws } } },
    })
  }
  const passPayload = (view, manualAcs) => ({
    decision: 'pass', gateId: view.gate.request.id, testId: view.test.id,
    manualSignoffTicket: view.manualSignoffTicket, manualAcs,
  })
  return { ...fx, submit, passPayload }
}

await checkAsync('FG23 自动门禁等待人工签收，拒绝旧报告和旧快照凭据，当前签收全部通过', async () => {
  const fx = await manualSignoffFixture('fg23-signed')
  try {
    const result = await fx.submit('人工核验已提供引用')
    assert.equal(result.decision, 'halt')
    assert.equal(result.waitReason, 'auto-blocked')
    assert.match(result.blockers.join('\n'), /人工/)
    const first = await fx.state()
    assert.equal(first.stage, 'S4')
    assert.equal(first.finished, false)
    assert.equal(first.gate.pending, true)
    assert.deepEqual(first.closureDecision.unsignedManual, ['AC-1', 'AC-2'])
    assert.deepEqual(first.evidenceState.map(({ status }) => status), ['unsigned', 'unsigned'])
    assert.ok(first.manualSignoffTicket)

    await fx.submit('核对依据已更新，生成新报告')
    const second = await fx.state()
    assert.notEqual(second.test.id, first.test.id)
    assert.equal(second.snapshot.id, first.snapshot.id)
    assert.ok(second.manualSignoffTicket)
    const selected = ['AC-1', 'AC-2']
    const staleReport = await fx.act('gate', {
      ...fx.passPayload(second, selected), manualSignoffTicket: first.manualSignoffTicket,
    })
    assert.equal(staleReport.status, 409, JSON.stringify(staleReport.body))
    assert.match(staleReport.body.error, /人工.*凭据/)
    assert.equal((await fx.state()).finished, false)

    // 只更新内容快照和对应证据，维持报告及门禁身份，以单独检验票据的快照绑定。
    const flow = currentService().get(fx.sid)
    const source = join(fx.ws, 'src/session.mjs')
    writeFileSync(source, readFileSync(source, 'utf8') + '// 更新内容快照\n')
    const updatedSnapshot = currentSnapshot(flow)
    flow.snapshot = updatedSnapshot
    flow.review = { ...flow.review, snapshot: updatedSnapshot }
    flow.test = {
      ...flow.test, snapshot: updatedSnapshot,
      acceptance: flow.test.acceptance.map((entry) => ({ ...entry, version: updatedSnapshot.id })),
    }
    const third = await fx.state()
    assert.notEqual(third.snapshot.id, second.snapshot.id)
    assert.equal(third.test.id, second.test.id)
    assert.equal(third.gate.request.id, second.gate.request.id)
    assert.deepEqual(third.closureDecision.unsignedManual, selected)
    assert.ok(third.manualSignoffTicket)
    const staleSnapshot = await fx.act('gate', {
      ...fx.passPayload(third, selected), manualSignoffTicket: second.manualSignoffTicket,
    })
    assert.equal(staleSnapshot.status, 409, JSON.stringify(staleSnapshot.body))
    assert.match(staleSnapshot.body.error, /人工.*凭据/)
    assert.equal((await fx.state()).finished, false)

    const signed = await fx.act('gate', fx.passPayload(third, selected))
    assert.equal(signed.status, 200, JSON.stringify(signed.body))
    const finished = await fx.state()
    assert.equal(finished.finished, true)
    assert.equal(finished.closure.kind, 'passed')
    assert.equal(finished.acceptanceDecision.status, 'passed')
    assert.deepEqual(finished.evidenceState.map(({ status }) => status), ['verified', 'verified'])
    const archived = await fx.px.tool('flowgate_evidence', {})
    assert.equal(archived.verified, true)
    assert.equal(archived.terminal, 'passed')
  } finally {
    rmSync(fx.ws, { recursive: true, force: true })
  }
})

await checkAsync('FG23 不勾选人工项需显式确认，结束后仍保留未签缺口', async () => {
  const fx = await manualSignoffFixture('fg23-unsigned')
  try {
    await fx.submit('已提供人工核验依据')
    const waiting = await fx.state()
    assert.ok(waiting.manualSignoffTicket)
    const payload = fx.passPayload(waiting, [])
    const rejected = await fx.act('gate', payload)
    assert.equal(rejected.status, 409, JSON.stringify(rejected.body))
    assert.match(rejected.body.error, /人工.*确认/)
    assert.equal((await fx.state()).gate.pending, true)

    const accepted = await fx.act('gate', { ...payload, acceptUnsignedManual: true })
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body))
    const finished = await fx.state()
    assert.equal(finished.finished, true)
    assert.equal(finished.closure.kind, 'accepted_with_gaps')
    assert.equal(finished.acceptanceDecision.status, 'accepted-with-gaps')
    assert.deepEqual(finished.acceptanceDecision.unsignedManual, ['AC-1', 'AC-2'])
    assert.deepEqual(finished.evidenceState.map(({ status }) => status), ['unsigned', 'unsigned'])
    const archived = await fx.px.tool('flowgate_evidence', {})
    assert.equal(archived.verified, true)
    assert.equal(archived.terminal, 'accepted_with_gaps')
  } finally {
    rmSync(fx.ws, { recursive: true, force: true })
  }
})

{
  const ws = mkdtempSync(join(tmpdir(), 'flowgate-running-recovery-'))
  const sid = 'running-recovery'
  try {
    const first = makeHost(ws, sid)
    const started = await first.tool('flowgate_start', { title: '恢复未完成任务' })
    const raw = storedSnapshot(ws, started.flowId)
    raw.execution = { status: 'running', taskId: 'persisted-task-42', stage: 'S3', text: '仍在等待最终结果' }
    replaceStoredBody(ws, started.flowId, raw)
    const restored = makeHost(ws, sid)
    const cold = (await restored.request('/api/flowgate/state?sessionId=' + sid)).body
    const persisted = storedSnapshot(ws, started.flowId)
    check('持久化 running 任务冷恢复后标为 failed，任务 ID 不能冒充执行完成', () => {
      assert.equal(cold.active, true)
      assert.equal(cold.finished, false)
      assert.equal(cold.stageSummary.execution.status, 'failed')
      assert.match(cold.stageSummary.execution.text, /没有可确认的最终执行结果.*不能按任务 ID 认为已经完成/)
      assert.equal(cold.acceptanceDecision, null)
      assert.equal(persisted.execution.status, 'failed')
      assert.equal(persisted.execution.taskId, 'persisted-task-42')
    })
    await restored.tool('flowgate_cancel', {})
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
}

// S1 清单要在提交时校验，并在冻结前重验旧待批准数据。
for (const listedCommands of [[], ['mkdir fixture-output']]) {
  const ws = mkdtempSync(join(tmpdir(), 'flowgate-scope-shape-'))
  const sid = 'scope-shape-' + listedCommands.length
  try {
    const host = makeHost(ws, sid)
    await host.tool('flowgate_start', { title: '清单结构验证' })
    const base = { files_expected_to_change: ['src/gate.ts'], commands: listedCommands, capabilities: [],
      out_of_scope_explicitly: [], acceptance_criteria: [{ id: 'AC-1', when: '提交', then: '冻结正确清单', verification: { method: 'manual', procedure: '批准后核对冻结的文件和命令条目' } }] }
    const html = '<html><body><p>清单校验</p></body></html>'
    const invalid = [
      [{ in_scope: { files_expected_to_change: base.files_expected_to_change, commands: listedCommands },
        capabilities: [], out_of_scope_explicitly: [], acceptance_criteria: base.acceptance_criteria }, /scope.files_expected_to_change/],
      [{ ...base, files_expected_to_change: undefined }, /scope.files_expected_to_change/],
      [{ ...base, commands: undefined }, /scope.commands/],
      [{ ...base, files_expected_to_change: [] }, /没有有效的项目内文件/],
      [{ ...base, files_expected_to_change: ['../outside.ts'] }, /没有有效的项目内文件/],
    ]
    for (const [scope, error] of invalid) {
      await assert.rejects(host.tool('flowgate_doc', { html, scope }), error)
      const state = (await host.request('/api/flowgate/state?sessionId=' + sid)).body
      check('无效清单在提交时拒绝且不留下待批准文档：' + error + '/' + listedCommands.length, () => {
        assert.equal(state.stage, 'S1')
        assert.equal(state.doc.pending, false)
      })
    }
    const pending = host.tool('flowgate_doc', { html, scope: base })
    await tick()
    const before = (await host.request('/api/flowgate/state?sessionId=' + sid)).body
    check('合法清单保留显式的命令数组：' + listedCommands.length, () => {
      assert.deepEqual(before.doc.pendingScope.commands, listedCommands)
      assert.deepEqual(before.doc.pendingScope.files_expected_to_change, ['src/gate.ts'])
    })
    const live = currentService().get(sid)
    const saved = live.scopeCycle.draft
    live.scopeCycle.draft = { ...saved, files_expected_to_change: [] }
    // R9：doc 只剩 approve / revise，skip 在枚举处就被拒，走不到「空清单」这条校验。
    for (const decision of ['approve']) {
      const denied = await host.request('/api/flowgate/action', { sessionId: sid, action: 'doc', payload: { decision } })
      check('旧待批准空清单不能在 ' + decision + ' 时冻结：' + listedCommands.length, () => {
        assert.equal(denied.status, 409)
        assert.match(denied.body.error, /没有有效的项目内文件/)
        assert.equal(live.stage, 'S1')
        assert.equal(live.scope.frozen, false)
      })
    }
    live.scopeCycle.draft = saved
    const approved = await host.request('/api/flowgate/action', { sessionId: sid, action: 'doc', payload: { decision: 'approve' } })
    await pending
    const frozen = JSON.parse(readFileSync(join(ws, '.dsh-flowgate', 'scope.json'), 'utf8'))
    check('修复后可正常冻结并进入 S2：' + listedCommands.length, () => {
      assert.equal(approved.status, 200)
      assert.equal(approved.body.stage, 'S2')
      assert.deepEqual(frozen.in_scope.files_expected_to_change, ['src/gate.ts'])
      assert.deepEqual(frozen.in_scope.commands, listedCommands)
    })
    await host.tool('flowgate_cancel', {})
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// 正式字段与三类目标结果：缺目标必须拒绝，确定没有写入才可跨阶段放行。
{
  const ws = mkdtempSync(join(tmpdir(), 'flowgate-target-contract-'))
  mkdirSync(join(ws, 'src', 'tree'), { recursive: true })
  const flowOf = (stage, files = ['src/a.js', 'src/b.js', 'src/目标.js', 'src/tree/']) => ({
    id: 'target-contract', sessionId: 'target-contract', cwd: ws, finished: false, stage, events: [],
    scope: { frozen: true, data: { in_scope: { files_expected_to_change: files, commands: [] } } },
  })
  const batch = (operations, extra = {}) => ({ action: 'run', operations, ...extra })
  const legitimateWrites = [
    ['write', { file_path: 'src/a.js' }], ['edit', { file_path: 'src/a.js' }],
    ['str_replace_editor', { path: 'src/a.js' }],
    ...['ops_write_file', 'ops_edit_file', 'ops_remove', 'ops_replace'].map((name) => [name, { path: 'src/a.js' }]),
    ...['ops_copy', 'ops_move'].map((name) => [name, { path: 'src/a.js', to: 'src/b.js' }]),
    ['ops_batch', batch([{ op: 'copy', path: 'src/a.js', to: 'src/b.js' },
      { op: 'move', path: 'src/b.js', to: 'src/目标.js' }, { op: 'remove', path: 'src/目标.js' }])],
    ['decompress', { toFile: 'src/a.js' }],
  ]
  try {
    for (const stage of ['S1', 'S2', 'S3', 'S4']) {
      const flow = flowOf(stage)
      check(stage + ' 正式字段写目标只在冻结 S2 放行', () => {
        for (const [name, args] of legitimateWrites) {
          const denial = scopeDenial(flow, name, args)
          if (stage === 'S2') assert.equal(denial, null, name + ': ' + denial)
          else assert.ok(denial, stage + ': ' + name)
        }
      })
      check(stage + ' tsc/deno 复杂命令只按批准清单在 S2/S4 准入', () => {
        const commands = ['tsc --noEmit -p tsconfig.json', 'deno check source.ts']
        const listed = { ...flow, scope: { frozen: true, data: { in_scope: { commands } } } }
        for (const command of commands) {
          const denial = shellDenial(listed, { command })
          if (stage === 'S2' || stage === 'S4') assert.equal(denial, null, command)
          else assert.ok(denial, command)
          assert.ok(shellDenial(flow, { command }), '未批准：' + command)
        }
        for (const command of ['tsc --noEmit -p other.json', 'deno check other.ts']) {
          assert.ok(shellDenial(listed, { command }), '参数不匹配：' + command)
        }
      })
      check(stage + ' 明确无写入的 plan、空 run 与普通 decompress 放行', () => {
        for (const [name, args] of [
          ['ops_batch', { action: 'plan' }],
          ['ops_batch', { action: 'plan', root: '..', operations: 'invalid', operationsRef: 'ref://opaque' }],
          ['ops_batch', batch([])], ['decompress', {}], ['decompress', { blockId: 'b1' }],
          ['decompress', { imageRef: 'list' }],
        ]) assert.equal(scopeDenial(flow, name, args), null, name + ': ' + JSON.stringify(args))
      })
      check(stage + ' 旧豁免名单不放行未知工具或已知工具的无效目标', () => {
        assert.ok(scopeDenial(flow, 'future_reader', {}))
        assert.ok(scopeDenial({ ...flow, toolAllowlist: ['future_reader'] }, 'future_reader', {}))
        for (const [name] of legitimateWrites.filter(([tool]) => tool !== 'decompress')) {
          assert.ok(scopeDenial({ ...flow, toolAllowlist: [name] }, name, {}), name)
        }
        for (const [name] of legitimateWrites) {
          for (const args of [null, [], '', 42]) assert.ok(scopeDenial(flow, name, args), name + ': 非 record')
        }
      })
    }
    const flow = flowOf('S2')
    check('write/edit 只接受 file_path；其他正式写工具只接受 path', () => {
      for (const name of ['write', 'edit']) {
        for (const args of [{}, { path: 'src/a.js' }, { filePath: 'src/a.js' },
          { dest: 'outside.js' }, { file: 'outside.js' }, { filename: 'outside.js' },
          { file_path: '' }, { file_path: '   ' }, { file_path: null }, { file_path: 42 }, { file_path: [] },
          { file_path: '', path: 'src/a.js' }]) assert.ok(scopeDenial(flow, name, args), name + ': ' + JSON.stringify(args))
        assert.equal(scopeDenial(flow, name, { file_path: 'src/a.js', path: 'outside.js' }), null)
        assert.ok(scopeDenial(flow, name, { file_path: 'outside.js', path: 'src/a.js' }))
      }
      for (const name of ['str_replace_editor', 'ops_write_file', 'ops_edit_file', 'ops_remove', 'ops_replace']) {
        for (const args of [{}, { file_path: 'src/a.js' },
          { dest: 'outside.js' }, { file: 'outside.js' }, { filename: 'outside.js' },
          { path: '' }, { path: null }, { path: 42 }, { path: [] }]) {
          assert.ok(scopeDenial(flow, name, args), name + ': ' + JSON.stringify(args))
        }
        assert.equal(scopeDenial(flow, name, { path: 'src/a.js', file_path: 'outside.js' }), null)
        assert.ok(scopeDenial(flow, name, { path: 'outside.js', file_path: 'src/a.js' }))
      }
    })
    check('move/copy 必须完整提供正式 path/to 且两端都在 scope', () => {
      for (const name of ['ops_move', 'ops_copy']) {
        for (const args of [{ path: 'src/a.js' }, { to: 'src/b.js' },
          { path: 'src/a.js', dest: 'outside.js' }, { path: 'src/a.js', file: 'outside.js' },
          { path: 'src/a.js', filename: 'outside.js' }, { dest: 'outside.js', to: 'src/b.js' },
          { file: 'outside.js', to: 'src/b.js' }, { filename: 'outside.js', to: 'src/b.js' },
          { source: 'src/a.js', destination: 'src/b.js' }, { from: 'src/a.js', to: 'src/b.js' },
          { path: '', to: 'src/b.js' }, { path: 'src/a.js', to: '' },
          { path: null, to: 'src/b.js' }, { path: 'src/a.js', to: 42 },
          { path: 'src/a.js\u0000', to: 'src/b.js' }, { path: 'src/a.js', to: 'src/b.js\u0000' },
          { path: 'outside.js', to: 'src/b.js' }, { path: 'src/a.js', to: 'outside.js' }]) {
          assert.ok(scopeDenial(flow, name, args), name + ': ' + JSON.stringify(args))
        }
      }
    })
    check('ops_replace 仅精确文件，目录 scope、点根、缺省与文件后代均拒绝', () => {
      for (const args of [{}, { path: '.' }, { path: './' }, { path: ws }, { path: 'src/tree' },
        { path: 'src/tree/' }, { path: 'src/tree/new.js' }, { path: 'src/a.js/descendant' }]) {
        assert.ok(scopeDenial(flow, 'ops_replace', args), JSON.stringify(args))
      }
      assert.equal(scopeDenial(flow, 'ops_replace', { path: 'src/目标.js' }), null)
    })
    check('batch run 无法完整枚举操作与路径时 fail closed', () => {
      for (const args of [{}, { operations: [] }, { action: 'run' },
        batch(null), batch({}), batch('operations'), batch([null]), batch([42]), batch([{}]),
        batch([{ op: null }]), batch([{ op: [] }]), batch([{ op: {} }]),
        batch([{ op: { toString: null }, path: 'src/a.js' }]),
        batch([{ op: 'remove', path: 'src/a.js\u0000' }]),
        batch([{ op: 'copy', path: 'src/a.js', to: 'src/b.js\u0000' }]),
        batch([{ op: 'write', path: 'src/a.js' }]), batch([{ kind: 'remove', path: 'src/a.js' }]),
        batch([{ op: 'future', path: 'src/a.js' }]), batch([{ op: 'remove' }]),
        batch([{ op: 'copy', path: 'src/a.js' }]), batch([{ op: 'move', to: 'src/a.js' }]),
        batch([{ op: 'remove', path: 'outside.js' }]),
        batch([{ op: 'copy', path: 'outside.js', to: 'src/a.js' }]),
        batch([{ op: 'move', path: 'src/a.js', to: 'outside.js' }]),
        batch([], { operationsRef: 'ref://opaque' }), batch([], { operationsRef: '' }),
        { action: 'resume' }, { action: 'resume', operations: [] }, { action: 'future', operations: [] }]) {
        assert.ok(scopeDenial(flow, 'ops_batch', args), JSON.stringify(args))
      }
    })
    check('decompress 显式无效 toFile 与隐式图片落盘不能冒充只读', () => {
      for (const args of [{ toFile: '' }, { toFile: '   ' }, { toFile: null }, { toFile: 42 },
        { toFile: [] }, { toFile: {} }, { imageRef: 'm00001' }, { imageRef: 'm00001', toFile: 'src/a.js' }]) {
        assert.ok(scopeDenial(flow, 'decompress', args), JSON.stringify(args))
      }
    })
    check('ASCII/Unicode、正反斜杠、UNC、盘根、超长及数据目录隔离', () => {
      for (const path of ['src/a.js', 'src/目标.js', './src/a.js', join(ws, 'src', 'a.js')]) {
        assert.equal(scopeDenial(flow, 'write', { file_path: path }), null, path)
      }
      if (process.platform === 'win32') {
        assert.equal(scopeDenial(flow, 'write', { file_path: 'src\\目标.js' }), null)
        for (const path of ['C:/', 'C:\\', '\\\\server\\share\\outside.js', '//server/share/outside.js']) {
          assert.ok(scopeDenial(flow, 'write', { file_path: path }), path)
        }
      }
      for (const path of ['../outside.js', 'src/a.js/child', 'src/a.js\u0000', 'x'.repeat(10000)]) {
        assert.ok(scopeDenial(flow, 'write', { file_path: path }), path.slice(0, 80))
      }
      const internal = '.dsh-flowgate/scope.json'
      assert.ok(scopeDenial(flowOf('S2', [internal]), 'write', { file_path: internal }))
      assert.ok(scopeDenial({ ...flow, scope: { ...flow.scope, frozen: false } }, 'write', { file_path: 'src/a.js' }))
    })
    check('batch root 与执行 cwd 按流程根 scope 隔离', () => {
      const nested = join(ws, 'src')
      assert.equal(scopeDenial(flow, 'ops_batch', batch([{ op: 'remove', path: 'a.js' }]), nested), null)
      assert.ok(scopeDenial(flow, 'ops_batch', batch([{ op: 'remove', path: 'src/a.js' }]), nested))
      assert.equal(scopeDenial(flow, 'ops_batch', batch([{ op: 'remove', path: 'src/a.js' }], { root: '..' }), nested), null)
      assert.ok(scopeDenial(flow, 'ops_batch', batch([{ op: 'remove', path: 'src/a.js' }], { root: '..' })))
      assert.ok(scopeDenial(flow, 'write', { file_path: 'src/a.js' }, tmpdir()))
      assert.equal(scopeDenial(flow, 'write', { file_path: join(ws, 'src/a.js') }, tmpdir()), null)
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}


// python -E 忽略环境变量，不是内联执行；清单提交与实际 S2/S4 判定必须一致。
{
  const ws = mkdtempSync(join(tmpdir(), 'flowgate-python-E-'))
  const sid = 'python-E-contract'
  try {
    const cx = makeHost(ws, sid)
    await cx.tool('flowgate_start', { title: '解释器选项按生态判定' })
    const wrappers = ['mvnw --version', 'gradlew -v']
    const scope = { files_expected_to_change: ['src/a.js'], commands: ['npm test', 'python -E test/check.py', 'php -F test/check.php', ...wrappers],
      capabilities: [], out_of_scope_explicitly: [],
      acceptance_criteria: [{ id: 'AC-1', when: '清单批准后', then: 'python -E 正常放行', verification: { method: 'unit', procedure: '请求执行已批准的 python -E 命令并检查守卫结果', commands: ['npm test', 'python -E test/check.py', 'php -F test/check.php', ...wrappers] } }] }
    for (const command of ['perl -E "say 1"', 'python -c "print(1)"', 'node -e "1"',
      'php -r "echo 1;"', 'php -E "echo 1;"', 'php -nE1', 'ruby -e "puts 1"', 'bash -c "touch x"']) {
      await assert.rejects(cx.tool('flowgate_doc', { html: '<p>inline</p>', scope: { ...scope, commands: [command] } }), /永远不会被放行/)
    }
    const pending = cx.tool('flowgate_doc', { html: '<p>python 环境隔离选项</p>', scope })
    await tick()
    const approved = await cx.request('/api/flowgate/action', { sessionId: sid, action: 'doc', payload: { decision: 'approve' } })
    assert.equal(approved.status, 200, JSON.stringify(approved.body))
    await pending
    check('normalizePendingScope 保留合法 python -E 清单', () => {
      assert.deepEqual(approved.body.scope.commands, scope.commands)
    })

    await cx.tool('flowgate_cancel', {})
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// ---------------------------------------------------------------------------
// G40：门禁等待器随进程消失，真正等满上限与中断必须区别处理。
// 用例用毫秒级注入驱动真实定时器。
// ---------------------------------------------------------------------------
function g40Workspace(label) {
  const ws = mkdtempSync(join(tmpdir(), 'flowgate-g40-' + label + '-'))
  mkdirSync(join(ws, 'src'), { recursive: true })
  writeFileSync(join(ws, 'src', 'session.mjs'), 'export const response = (expired) => (expired ? 401 : 200)\n')
  // 脚本体点名的文件要真的在：S1 体检会顺着 scripts 里那一行去核对路径，
  // 缺文件就报 command-script-unresolved，把用例真正要验的门禁语义盖住。
  mkdirSync(join(ws, 'test'), { recursive: true })
  writeFileSync(join(ws, 'test', 'session.test.mjs'), "import assert from 'node:assert/strict'\nimport { response } from '../src/session.mjs'\nassert.equal(response(true), 401)\n")
  mkdirSync(join(ws, 'scripts'), { recursive: true })
  writeFileSync(join(ws, 'scripts', 'build.mjs'), "console.log('built')\n")
  // build 也要真的挂在 scripts 上：补录会当场核对「这条命令在这个仓库里跑不跑得起来」，
  // 脚本文件放着而 scripts 里没登记，补录就会被有效性层拒掉，用例验的门禁语义反而测不到。
  writeFileSync(join(ws, 'package.json'), JSON.stringify({ name: 'g40-fixture', scripts: { test: 'node --test test/session.test.mjs', build: 'node scripts/build.mjs' } }, null, 2) + '\n')
  return ws
}

// AC 可执行、命令带来源：S1 体检不留缺口，用例只关心等待语义。
const G40_SCOPE = {
  files_expected_to_change: ['src/session.mjs'],
  commands: ['npm test'],
  command_sources: [{ command: 'npm test', from: 'package.json scripts.test' }],
  capabilities: [],
  out_of_scope_explicitly: [],
  acceptance_criteria: [{
    id: 'AC-1',
    when: '会话过期后发请求',
    then: '返回 401',
    verification: { method: 'unit', procedure: '调用 response(true) 并断言状态码 401', commands: ['npm test'] },
  }],
}

function g40Events(ws) {
  return readEvents(ws).events
}

/**
 * 等待器给自己的定时器调了 unref：它是为了让等待器不拖住宿主退出，代价是
 * 「只剩这个定时器」时事件循环判定为空、顶层 await 直接悬空（进程以 13 退出）。
 * 用例里等超时必须自己挂一个被引用的句柄，否则测的根本不是超时。
 */
async function keepAlive(promise) {
  const timer = setInterval(() => {}, 50)
  try {
    return await promise
  } finally {
    clearInterval(timer)
  }
}

async function openG40DevelopmentGate(cx, ws, sid, title) {
  await cx.tool('flowgate_start', { title, preset: 'fast' })
  const pendingDoc = cx.tool('flowgate_doc', { html: '<p>等待上限</p>', scope: G40_SCOPE })
  await tick()
  const approved = await cx.request('/api/flowgate/action', { sessionId: sid, action: 'doc', payload: { decision: 'approve' } })
  assert.equal(approved.status, 200, JSON.stringify(approved.body))
  await pendingDoc
  const args = { summary: '开发摘要已交件' }
  const dev = await cx.tools.get('flowgate_gate').execute(args, {
    name: 'flowgate_gate', arguments: args, agent: { session: { header: { id: sid, cwd: ws } } },
  })
  assert.equal(dev.decision, 'submitted', JSON.stringify(dev))
  assert.match(dev.gateId, /^gate_[0-9a-f]{8}$/)
  return dev.gateId
}

// 用例 A：S2 已冻结且有门禁等待器，实际等满后立即结束并解冻。
{
  const ws = g40Workspace('timeout')
  const sid = 'g40-timeout'
  try {
    const cx = makeHost(ws, sid)
    const service = currentService()
    const gateId = await openG40DevelopmentGate(cx, ws, sid, '门禁等待上限')
    const flow = service.get(sid)
    const edit = { file_path: join(ws, 'src', 'outside.mjs'), content: 'x' }
    const denied = await cx.guard('write', edit)
    check('G40-1 S2 冻结后，scope 外写入确实被拒', () => {
      assert.equal(flow.scope.frozen, true)
      assert.equal(denied.kind, 'deny')
      assert.match(denied.reason, /不在冻结 scope 内/)
    })
    const queued = (await cx.tool('flowgate_status', {})).pendingFiles
    assert.equal(queued.length, 1)
    assert.equal((await cx.tool('flowgate_files', { action: 'decline', files: [queued[0].selectionKey] })).changed, true)
    service.gateWaitOverrideMs = 200
    const pending = cx.tool('flowgate_wait', { gateId })
    await tick()
    const during = flow.stages.S2.gateRequested
    const statusDuring = await cx.tool('flowgate_status', {})
    check('G40-1 挂起时 status 显示同一门禁和冻结状态', () => {
      assert.equal(during.id, gateId)
      assert.equal(during.endedAt, null)
      assert.equal(statusDuring.scopeFrozen, true)
      assert.deepEqual(statusDuring.waiting, { gateId, kind: 'gate', since: during.at })
      assert.match(statusDuring.summary.split('\n')[2], /在等：.+/)
      assert.doesNotMatch(statusDuring.summary.split('\n')[3], /flowgate_gate/)
    })
    const outcome = await keepAlive(pending)
    const statusAfter = await cx.tool('flowgate_status', {})
    const after = await cx.guard('write', edit)
    check('G40-2 等满返回 halt，原调用报出超时和解除范围约束', () => {
      assert.equal(outcome.decision, 'halt')
      assert.equal(outcome.waitReason, 'timeout')
      assert.equal(outcome.willWake, false)
      assert.equal(outcome.gateId, gateId)
      assert.match(outcome.message, /等待超时/)
      assert.match(outcome.message, /范围约束已解除/)
    })
    check('G40-3 超时返回时范围已解冻，原本被拒的写入立即放行', () => {
      assert.equal(statusAfter.finished, true)
      // R1：超时也是结束态，status 不再念进行中的阶段，改念「已超时」。
      assert.equal(statusAfter.stage, '-')
      assert.equal(statusAfter.stageLabel, '已超时')
      assert.equal(statusAfter.scopeFrozen, false)
      assert.deepEqual(statusAfter.waiting, {})
      assert.match(statusAfter.summary, /约束当前：已解除（门禁等待超时）/)
      assert.equal(after.kind, 'allow')
    })
    const stored = storedSnapshot(ws, flow.id)
    check('G40-4 超时后的结束状态、门禁收尾与事件均已落盘', () => {
      assert.equal(stored.finished, true)
      assert.equal(stored.scope.frozen, false)
      assert.equal(stored.closure.kind, 'timed_out')
      assert.equal(stored.stages.S2.gate, null)
      const record = stored.stages.S2.gateRequested
      assert.equal(record.id, gateId)
      assert.ok(record.endedAt, '必须写下收尾时间')
      assert.equal(record.endKind, 'timeout')
      const timeouts = g40Events(ws).filter((event) => event.type === 'gate.timeout')
      assert.equal(timeouts.length, 1)
      assert.equal(timeouts[0].detail.gateId, gateId)
      assert.equal(timeouts[0].detail.endKind, 'timeout')
      assert.equal(timeouts[0].detail.stage, 'S2')
    })
    const viewAfter = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
    const timeoutEvidence = await cx.tool('flowgate_evidence', {})
    check('FG-05 真正超时结项后端与证据时间一致，无测试报告就省略要点计数', () => {
      assert.equal(timeoutEvidence.verified, true)
      assert.equal(timeoutEvidence.terminal, viewAfter.closure.kind)
      assert.deepEqual(statusAfter.terminal, {
        kind: 'timed_out', label: '门禁等待超时', at: viewAfter.closure.at,
        counts: timeoutEvidence.acceptance.counts,
      })
      assert.equal(statusAfter.terminal.at, timeoutEvidence.evidence.terminal.at)
    })
    const staleWait = await cx.tool('flowgate_wait', { gateId })
    const late = await cx.request('/api/flowgate/action', { sessionId: sid, action: 'gate', payload: { gateId, decision: 'pass' } })
    check('G40-5 结束后的门禁不可继续等待或签收', () => {
      assert.equal(viewAfter.finished, true)
      assert.equal(viewAfter.closure.kind, 'timed_out')
      assert.equal(viewAfter.waiting, false)
      assert.equal(viewAfter.gate.pending, false)
      assert.equal(staleWait.decision, 'stale')
      assert.equal(late.status, 409, JSON.stringify(late.body))
    })
    const started = await cx.tool('flowgate_start', { title: '超时后开始新流程', preset: 'fast' })
    check('G40-5 同一会话可开始新流程', () => {
      assert.notEqual(started.flowId, flow.id)
      assert.equal(started.stage, 'S1')
      assert.equal(service.get(sid).finished, false)
      assert.equal(service.get(sid).scope.frozen, false)
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// 暂停已有等待后，让定时器自然到期，恢复流程后仍可签收原门禁。
{
  const ws = g40Workspace('paused-timeout')
  const sid = 'g40-paused-timeout'
  try {
    const cx = makeHost(ws, sid)
    const service = currentService()
    const gateId = await openG40DevelopmentGate(cx, ws, sid, '暂停等待上限')
    service.gateWaitOverrideMs = 200
    const pending = cx.tool('flowgate_wait', { gateId })
    await tick()
    assert.equal(service.gates.kindOf(sid), 'gate', '必须先进入等待再暂停')
    const paused = await cx.tool('flowgate_pause', {})
    assert.equal(paused.paused, true)
    const outcome = await keepAlive(pending)
    const status = await cx.tool('flowgate_status', {})
    const view = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
    check('G40 暂停中的实际超时仅收尾等待，保留冻结范围和原门禁', () => {
      assert.equal(outcome.decision, 'halt')
      assert.equal(outcome.waitReason, 'timeout')
      assert.equal(outcome.willWake, false)
      assert.equal(outcome.gateId, gateId)
      assert.equal(status.finished, false)
      assert.equal(status.scopeFrozen, true)
      assert.ok(status.pausedAt)
      assert.deepEqual(status.waiting, {})
      assert.equal(view.gate.pending, true)
      assert.equal(view.gate.request.id, gateId)
      assert.equal(view.gate.waitReason, 'timeout')
    })
    // R14：恢复只有用户能做。这里扮用户点工作台上的「恢复」，走的是带 expected 的动作路由；
    // Agent 那条 flowgate_resume 已经被关掉，下面单独验它必然失败。
    const pauseControl = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body.actions.pauseControl
    const resumed = await cx.request('/api/flowgate/action', { sessionId: sid, action: pauseControl.action, payload: pauseControl.payload })
    const applied = await cx.request('/api/flowgate/action', { sessionId: sid, action: 'gate', payload: { gateId, decision: 'pass' } })
    check('G40 暂停等待超时后，用户恢复即可签收原门禁', () => {
      assert.equal(resumed.status, 200, JSON.stringify(resumed.body))
      assert.equal(resumed.body.pause, null)
      assert.equal(applied.status, 200, JSON.stringify(applied.body))
      assert.equal(applied.body.stage, 'S3')
      assert.equal(applied.body.scope.frozen, true)
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// 用例 B：追问等待也吃同一个上限，超时不清卡片，用户点选仍然算数。
{
  const ws = g40Workspace('ask')
  const sid = 'g40-ask'
  try {
    const cx = makeHost(ws, sid)
    const service = currentService()
    service.gateWaitOverrideMs = 60
    await cx.tool('flowgate_start', { title: '追问等待上限', preset: 'fast' })
    const flow = service.get(sid)
    const pendingAsk = cx.tool('flowgate_ask', {
      question: '门禁等待上限放在哪里配？',
      options: [
        { label: '工作区配置', tradeoff: '一处生效，所有流程共用', is_recommended: true },
        { label: '每条流程各自配', tradeoff: '灵活，但多一层覆盖规则' },
      ],
    })
    await tick()
    const questionId = flow.grill.pending?.id
    const askOutcome = await keepAlive(pendingAsk)
    check('G40-8 追问等满上限返回空 answers，并把流程暂停下来', () => {
      assert.deepEqual(askOutcome.answers, [])
      assert.equal(askOutcome.waitReason, 'timeout')
      assert.match(cx.tools.get('flowgate_ask').output.render({}, askOutcome)[0].text, /等待超时/)
      assert.match(cx.tools.get('flowgate_ask').output.render({}, askOutcome)[0].text, /流程已经暂停/)
      assert.match(cx.tools.get('flowgate_ask').output.render({}, askOutcome)[0].text, /点「恢复」后会重新问一遍/)
      assert.match(String(questionId), /^q_[0-9a-f]{8}$/)
    })
    const viewAfterTimeout = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
    check('G40-9 超时不清 grill.pending，同时把流程暂停下来等人', () => {
      assert.equal(viewAfterTimeout.active, true)
      assert.equal(viewAfterTimeout.finished, false)
      assert.equal(flow.grill.pending.id, questionId)
      assert.equal(viewAfterTimeout.grill.pending.id, questionId)
      assert.equal(viewAfterTimeout.grill.awaiting, false)
      // 超时不再把 Agent 放回去猜：流程停下，恢复后由 Agent 把这道题重问一遍。
      assert.equal(viewAfterTimeout.pause?.pauseReason, 'ask-timeout')
      assert.match(String(viewAfterTimeout.pause?.resumeHint ?? ''), /等你回来回答的追问/)
      assert.match(String(viewAfterTimeout.pause?.pausedAt ?? ''), /^\d{4}-\d{2}-\d{2}T/)
    })
    // 暂停期间卡片还在，但点下去不算数：requireRunning 先拦，界面这一屏也不给按钮。
    const late = await cx.request('/api/flowgate/action', { sessionId: sid, action: 'answer', payload: { questionId, selected: ['每条流程各自配'] } })
    check('G40-10 暂停期间点卡片被拦下：答案没进账，题还挂着', () => {
      assert.equal(late.status, 409)
      assert.match(String(late.body.error), /流程已暂停/)
      assert.equal(flow.grill.answered.length, 0)
      assert.equal(flow.grill.pending.id, questionId)
    })
    // 用户在工作台点「恢复」：流程恢复，同时给 Agent 排一条「把这道题原样重问一遍」。
    const resumeControl = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body.actions.pauseControl
    const resumed = await cx.request('/api/flowgate/action', { sessionId: sid, action: resumeControl.action, payload: resumeControl.payload })
    check('G40-11 恢复后叫醒 Agent：题目与选项原样重问，答案不会丢', () => {
      assert.equal(resumed.status, 200, JSON.stringify(resumed.body))
      assert.equal(resumed.body.pause, null)
      assert.equal(flow.grill.pending.id, questionId)
      const wake = cx.delivered.filter((item) => String(item.message?.content?.[0]?.text ?? '').includes('用户点了「恢复」'))
      assert.equal(wake.length, 1)
      const text = String(wake[0].message.content[0].text)
      assert.match(text, /用 flowgate_ask 把这一问原样重新问一遍/)
      assert.match(text, /门禁等待上限放在哪里配/)
      assert.match(text, /每条流程各自配/)
    })
    // Agent 按那条消息重问一次（同题同选项）。这次不再超时，用户点选直接落盘。
    service.gateWaitOverrideMs = null
    const reask = cx.tool('flowgate_ask', {
      question: '门禁等待上限放在哪里配？',
      options: [
        { label: '工作区配置', tradeoff: '一处生效，所有流程共用', is_recommended: true },
        { label: '每条流程各自配', tradeoff: '灵活，但多一层覆盖规则' },
      ],
    })
    await tick()
    const secondId = flow.grill.pending?.id
    const second = await cx.request('/api/flowgate/action', { sessionId: sid, action: 'answer', payload: { questionId: secondId, selected: ['每条流程各自配'] } })
    const reaskOutcome = await reask
    check('G40-12 重问之后再答：等待中的追问直接拿到答案，卡片收起，不再补唤醒', () => {
      assert.notEqual(secondId, questionId)
      assert.equal(second.status, 200, JSON.stringify(second.body))
      assert.equal(flow.grill.answered.length, 1)
      assert.equal(flow.grill.answered[0].questionId, secondId)
      assert.deepEqual(flow.grill.answered[0].selected, ['每条流程各自配'])
      assert.equal(flow.grill.pending, null)
      assert.equal(second.body.grill.pending, null)
      assert.equal(second.body.grill.answeredCount, 1)
      // 这次有等待器接着，答案直接交回给 Agent 那次调用；补发的「用户回答了你的追问」只在没人接时才需要。
      assert.equal(reaskOutcome.waitReason, '')
      assert.equal(reaskOutcome.answers.length, 1)
      assert.deepEqual(reaskOutcome.answers[0].selected, ['每条流程各自配'])
      assert.equal(cx.delivered.filter((item) => String(item.message?.content?.[0]?.text ?? '').includes('用户回答了你的追问')).length, 0)
      const events = g40Events(ws).filter((event) => event.type === 'grill.answered')
      assert.equal(events.length, 1)
      assert.equal(events[0].detail.questionId, secondId)
      assert.equal(events[0].detail.late, undefined)
    })
    const beforeRetry = storedSnapshot(ws, flow.id)
    const auditBeforeRetry = g40Events(ws)
    const retry = await cx.request('/api/flowgate/action', { sessionId: sid, action: 'answer', payload: { questionId: secondId, selected: ['每条流程各自配'] } })
    check('G40-12 精确重试返回 200，保留原答案且不重复写审计或唤醒', () => {
      assert.equal(retry.status, 200, JSON.stringify(retry.body))
      assert.equal(retry.body.grill.answeredCount, 1)
      assert.deepEqual(storedSnapshot(ws, flow.id), beforeRetry)
      assert.deepEqual(g40Events(ws), auditBeforeRetry)
      assert.equal(cx.delivered.filter((item) => String(item.message?.content?.[0]?.text ?? '').includes('用户回答了你的追问')).length, 0)
    })
    const again = await cx.request('/api/flowgate/action', { sessionId: sid, action: 'answer', payload: { questionId: secondId, selected: ['工作区配置'] } })
    check('G40-12 同一题号改选被拒，不重复写记录也不重复唤醒', () => {
      assert.equal(again.status, 409)
      assert.match(again.body.error, /已经处理过/)
      assert.equal(flow.grill.answered.length, 1)
      assert.equal(cx.delivered.filter((item) => String(item.message?.content?.[0]?.text ?? '').includes('用户回答了你的追问')).length, 0)
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// 用例 B2：同一时刻只允许一道没答的题，新问题不许把没答的那道顶掉。
// 顶掉等于让那道题自行跳过——用户手上的上下文跟着没了，而且他根本不知道发生过。
// 只有「原样重问同一题」放行：那是用户点了「恢复」之后 Agent 该做的事，
// 所以下面第三条专门钉住这个例外，把放行条件删掉它就会红。
{
  const ws = g40Workspace('ask-race')
  const sid = 'g40-ask-race'
  try {
    const cx = makeHost(ws, sid)
    const service = currentService()
    await cx.tool('flowgate_start', { title: '并发追问', preset: 'fast' })
    const first = cx.tool('flowgate_ask', {
      question: '第一问：过期后要不要续期？',
      options: [{ label: '续期', tradeoff: '体验连贯' }, { label: '不续期', tradeoff: '更安全' }],
    })
    await tick()
    const firstId = service.get(sid).grill.pending.id
    await assert.rejects(cx.tool('flowgate_ask', {
      question: '第二问：续期要不要写审计日志？',
      options: [{ label: '要写', tradeoff: '可追溯' }, { label: '不写', tradeoff: '少一次写入' }],
    }), /还有一道题没答/)
    check('G08 未答题不许被顶掉：新问题被拒，第一问的卡片原样还在', () => {
      assert.equal(service.get(sid).grill.pending.id, firstId, '第一问必须还在')
      assert.equal(service.get(sid).grill.pending.question, '第一问：过期后要不要续期？')
      assert.equal(service.get(sid).grill.answered.length, 0)
    })
    const again = cx.tool('flowgate_ask', {
      question: '第一问：过期后要不要续期？',
      options: [{ label: '续期', tradeoff: '体验连贯' }, { label: '不续期', tradeoff: '更安全' }],
    })
    await tick()
    const secondId = service.get(sid).grill.pending.id
    const firstOutcome = await keepAlive(first)
    check('G08 原样重问同一题放行：换新卡片，旧调用收到 superseded', () => {
      assert.notEqual(secondId, firstId)
      assert.deepEqual(firstOutcome.answers, [])
      assert.equal(firstOutcome.waitReason, 'superseded')
      assert.equal(service.get(sid).grill.pending.question, '第一问：过期后要不要续期？')
    })
    const stale = await cx.request('/api/flowgate/action', { sessionId: sid, action: 'answer', payload: { questionId: firstId, selected: ['续期'] } })
    check('G08 旧题号回答被拒，新卡片不受影响', () => {
      assert.equal(stale.status, 409)
      assert.match(stale.body.error, /已经换掉了/)
      assert.equal(service.get(sid).grill.pending.id, secondId)
      assert.equal(service.get(sid).grill.answered.length, 0)
    })
    const fresh = await cx.request('/api/flowgate/action', { sessionId: sid, action: 'answer', payload: { questionId: secondId, selected: ['不续期'] } })
    check('G08 新题号正常作答并收起卡片', () => {
      assert.equal(fresh.status, 200, JSON.stringify(fresh.body))
      assert.equal(service.get(sid).grill.pending, null)
    })
    const secondOutcome = await keepAlive(again)
    check('G08 重问的那次调用拿到的是自己那一问的答案', () => {
      assert.deepEqual(secondOutcome.answers, [{
        id: secondId, question: '第一问：过期后要不要续期？', selected: ['不续期'], custom: '', by: 'user',
      }])
      assert.equal(secondOutcome.waitReason, '')
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// 用例 C：上限的真源是工作区配置（不是测试注入），越界与脏类型一律拒绝且不写盘。
// 没有这组，把 gateWaitMs 里读配置那行改成固定 60000，上面两组用例仍然全绿。
{
  const ws = g40Workspace('config')
  const sid = 'g40-config'
  try {
    const cx = makeHost(ws, sid)
    await cx.tool('flowgate_start', { title: '等待上限来源', preset: 'fast' })
    const service = currentService()
    const flow = service.get(sid)
    const configFile = join(ws, '.dsh-flowgate', 'config.json')
    const readConfigMinutes = () => JSON.parse(readFileSync(configFile, 'utf8')).gateWaitMinutes
    check('G40-13 没有配置时等待上限是默认 10 分钟，且不靠测试注入', () => {
      assert.equal(service.gateWaitOverrideMs, null, '生产路径不该预设注入值')
      assert.equal(service.gateWaitMs(flow), 10 * 60000)
    })
    check('G40-14 工作区配置的分钟数被真实读到，改了对下一次等待立即生效', () => {
      assert.deepEqual(service.setWorkspaceGateWaitMinutes(ws, 25), { minutes: 25, rejected: false, saved: true })
      assert.equal(readConfigMinutes(), 25)
      assert.equal(service.gateWaitMs(flow), 25 * 60000)
      service.setWorkspaceGateWaitMinutes(ws, 60)
      assert.equal(service.gateWaitMs(flow), 60 * 60000)
      service.setWorkspaceGateWaitMinutes(ws, 1)
      assert.equal(service.gateWaitMs(flow), 1 * 60000)
    })
    check('G40-15 0 与越界值不会被当成「不超时」：拒绝且不写盘，当前生效值不变', () => {
      const before = readConfigMinutes()
      for (const bad of [0, -5, 61, 120]) {
        const result = service.setWorkspaceGateWaitMinutes(ws, bad)
        assert.equal(result.rejected, true, '配置 ' + bad + ' 必须标成被拒')
        assert.equal(result.saved, false, '配置 ' + bad + ' 不能被保存')
        assert.equal(result.minutes, before, '被拒时回报的是仍然生效的值，不是用户填的那个数')
        assert.equal(readConfigMinutes(), before, '被拒的配置不许落盘')
        assert.equal(service.gateWaitMs(flow), before * 60000)
      }
    })
    check('G40-16 脏类型（布尔 / 空串 / 非数字）拒绝且不写盘，不把 true 解释成 1 分钟', () => {
      const before = readConfigMinutes()
      for (const dirty of [true, false, '', 'abc', null]) {
        const result = service.setWorkspaceGateWaitMinutes(ws, dirty)
        assert.equal(result.rejected, true, '脏类型 ' + String(dirty) + ' 必须标 rejected：写错了要让用户看见，不能静默当成默认值')
        assert.equal(result.saved, false, '脏类型 ' + String(dirty) + ' 不能被保存')
        assert.equal(result.minutes, before)
        assert.equal(readConfigMinutes(), before, '脏类型 ' + String(dirty) + ' 不许落盘')
        assert.equal(service.gateWaitMs(flow), before * 60000)
      }
    })
    const viewConfig = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
    check('G40-17 界面读得到上限与边界，供设置面板挡住 0', () => {
      // 上一轮被拒的写入不该改动视图里的生效值：仍然是 G40-14 最后保存的 1 分钟。
      assert.equal(viewConfig.gateWait.minutes, 1)
      assert.equal(viewConfig.gateWait.min, 1)
      assert.equal(viewConfig.gateWait.max, 60)
      assert.equal(viewConfig.gateWait.fallback, 10)
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// 用例 D：同一会话挂起新等待会取代旧的。被取代的旧调用必须知道「自己被换掉了」，
// 而等待器归新调用所有——这是 gateWaitPayload 里 outcome.self 修复的底层语义。
{
  const ws = g40Workspace('superseded')
  const sid = 'g40-superseded'
  try {
    const cx = makeHost(ws, sid)
    const service = currentService()
    await cx.tool('flowgate_start', { title: '被取代的等待', preset: 'fast' })
    const first = service.gates.wait(sid, 'answer', 60000)
    await tick()
    const second = service.gates.wait(sid, 'answer', 60000)
    await tick()
    const firstOutcome = await keepAlive(first)
    check('G40-18 新等待取代旧等待：旧调用收到 superseded，等待器归新调用', () => {
      assert.equal(firstOutcome.kind, 'superseded')
      assert.equal(service.gates.has(sid), true)
      assert.equal(service.gates.kindOf(sid), 'answer')
    })
    // 用户点选路径：notify 必须叫醒「现在挂着的那次等待」（second），而不是别的。
    await tick()
    const notified = service.gates.notify(sid, { type: 'decision', decision: 'answer', selected: ['A'] }, 'answer')
    const delivered = await keepAlive(second)
    check('G40-19 用户回答只唤醒当前那次等待，被取代的旧调用不会被误唤醒', () => {
      assert.equal(notified, 'delivered', 'notify 必须命中还挂着的等待器')
      // gates.wait 交出的是投递原值（归一化在 awaitGate 里做），这里直接看投递内容。
      assert.equal(delivered.decision, 'answer')
      assert.deepEqual(delivered.selected, ['A'])
      assert.equal(firstOutcome !== delivered, true, '两次等待必须解析成不同的结果对象')
      assert.equal(service.gates.has(sid), false)
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// 用例 D2：等待器带题号，别的题目的答案叫不醒它。
{
  const ws = g40Workspace('ask-tag')
  const sid = 'g40-ask-tag'
  try {
    const cx = makeHost(ws, sid)
    const service = currentService()
    await cx.tool('flowgate_start', { title: '等待器题号', preset: 'fast' })
    const waiting = service.gates.wait(sid, 'answer', 60000, null, 'q_aaaa1111')
    await tick()
    check('G08 notify 带错题号时不唤醒，等待器仍在', () => {
      assert.equal(
        service.gates.notify(sid, { type: 'decision', decision: 'answer', selected: ['A'] }, 'answer', 'q_bbbb2222'),
        'kind-mismatch',
        '有等待器但题号对不上，必须报冲突而不是假装没人等',
      )
      assert.equal(service.gates.has(sid), true)
    })
    check('G08 notify 题号匹配时正常唤醒', () => {
      assert.equal(
        service.gates.notify(sid, { type: 'decision', decision: 'answer', selected: ['B'] }, 'answer', 'q_aaaa1111'),
        'delivered',
      )
      assert.equal(service.gates.has(sid), false)
    })
    const outcome = await keepAlive(waiting)
    check('G08 被唤醒的等待器拿到的是自己那一问的答案', () => assert.deepEqual(outcome.selected, ['B']))
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// 用例 E：走宿主 flowgate_doc 完整路径验证被取代语义——不再直接调 gates.wait，
// 而是让两个真实的 flowgate_doc 调用撞在一起：旧调用必须报「自己」的 gateId，
// 且 willWake 为 false（等待器即使挂着也属于取代者，文案不能说「你会被唤醒」）。
{
  const ws = g40Workspace('host-superseded')
  const sid = 'g40-hostsup'
  try {
    const cx = makeHost(ws, sid)
    const service = currentService()
    await cx.tool('flowgate_start', { title: '宿主路径被取代', preset: 'fast' })
    const first = cx.tool('flowgate_doc', { html: '<p>第一次等待</p>', scope: G40_SCOPE })
    await tick()
    const second = cx.tool('flowgate_doc', { html: '<p>第二次等待</p>', scope: G40_SCOPE })
    await tick()
    const firstResult = await keepAlive(first)
    check('G40-20 宿主路径被取代：旧调用报自己的 gateId，不是盘上取代者的', () => {
      assert.equal(firstResult.decision, 'halt')
      assert.equal(firstResult.waitReason, 'superseded')
      assert.equal(firstResult.willWake, false, '这次等待已收尾：等待器即使挂着也属于取代者')
      assert.match(firstResult.gateId, /^gate_[0-9a-f]{8}$/)
      assert.match(firstResult.message, /被新的等待取代/)
      assert.match(firstResult.message, /不会叫醒你/)
      // 盘上的请求已经是取代者的：id 必须与旧调用报出的不同。
      const onDisk = service.get(sid).stages.S1.gateRequested
      assert.notEqual(onDisk.id, firstResult.gateId)
    })
    const gateId = service.get(sid).stages.S1.gateRequested.id
    const signed = await cx.request('/api/flowgate/action', { sessionId: sid, action: 'doc', payload: { gateId, decision: 'approve' } })
    check('G40-20 等待被取代后当前门禁仍可签收', () => {
      assert.equal(signed.status, 200, JSON.stringify(signed.body))
      assert.equal(signed.body.stage, 'S2')
      assert.equal(signed.body.scope.frozen, true)
    })
    if (signed.status === 200) await second
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// G04：唤醒结果必须一路传回来——发给了谁、送没送到、醒来看到的是什么。
// 三种后果各一条：叫错人、把「送不出去」当成「没人要」、醒来读到不认识的值。
// ---------------------------------------------------------------------------
{
  const ws = g40Workspace('wake')
  const sid = 'g04-wake'
  try {
    const cx = makeHost(ws, sid)
    const service = currentService()
    await cx.tool('flowgate_start', { title: '唤醒结果', preset: 'fast' })
    check('G04-1 notify 不说明唤醒哪一种等待器就报错，不再默认「谁在等都行」', () => {
      assert.throws(
        () => service.gates.notify(sid, { type: 'signal', signal: 'cancelled' }),
        /notify 必须显式说明唤醒哪一种等待器/,
      )
    })
    const waiting = service.gates.wait(sid, 'doc', 60000)
    await tick()
    check('G04-2 唤醒对象说错时报冲突，等待器保持挂着', () => {
      assert.equal(service.gates.notify(sid, { type: 'signal', signal: 'scope-reopened' }, 'gate'), 'kind-mismatch')
      assert.equal(service.gates.kindOf(sid), 'doc', '类型不符不能把文档等待唤醒成门禁结果')
    })
    check('G04-3 「送不出去」与「没人等」分开报，调用方才知道该不该本地推进', () => {
      assert.equal(service.gates.notify(sid, { type: 'signal', signal: 'cancelled' }, 'doc'), 'delivered')
      assert.equal(service.gates.has(sid), false)
      assert.equal(service.gates.notify(sid, { type: 'signal', signal: 'cancelled' }, 'doc'), 'no-waiter')
    })
    await keepAlive(waiting)
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// 醒来读到不认识的值：必须当场报错，不能落进「其余一律当批准」的兜底。
// 这条正是原报告情况一的后果：一次看不懂的唤醒变成了一次真的冻结。
{
  const ws = g40Workspace('shape')
  const sid = 'g04-shape'
  try {
    const cx = makeHost(ws, sid)
    const service = currentService()
    await cx.tool('flowgate_start', { title: '非法唤醒值', preset: 'fast' })
    const docCall = cx.tool('flowgate_doc', { html: '<p>需求</p>', scope: G40_SCOPE })
    await tick()
    assert.equal(service.gates.kindOf(sid), 'doc')
    // 投递层只管送到，形状由消费端拦：这里投一个没有 type 的旧形状。
    assert.equal(service.gates.notify(sid, { decision: 'approve' }, 'doc'), 'delivered')
    await checkAsync('G04-4 唤醒值形状不对时报错，而不是被当成批准冻结 scope', async () => {
      await assert.rejects(() => keepAlive(docCall), /合法形状只有/)
      const flow = service.get(sid)
      assert.equal(flow.stage, 'S1')
      assert.notEqual(flow.scope?.frozen, true, 'scope 不能被一次看不懂的唤醒冻结')
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// 补命令把 scope 打回 S1：挂在阶段门禁上的工具必须收到明确指令，
// 而不是把这条广播当成一次「通过」。
{
  const ws = g40Workspace('reopened')
  const sid = 'g04-reopened'
  try {
    const cx = makeHost(ws, sid)
    const service = currentService()
    await cx.tool('flowgate_start', { title: '补命令后重开', preset: 'fast' })
    const docCall = cx.tool('flowgate_doc', { html: '<p>需求</p>', scope: G40_SCOPE })
    await tick()
    const approved = await cx.request('/api/flowgate/action', {
      sessionId: sid, action: 'doc', payload: { decision: 'approve' },
    })
    assert.equal(approved.status, 200, JSON.stringify(approved.body))
    assert.equal((await keepAlive(docCall)).decision, 'approve')
    const gateCall = cx.tool('flowgate_gate', { summary: '改完了' })
    await tick()
    assert.equal(service.gates.kindOf(sid), 'gate')
    // 清单外的命令被拒 → 进待补队列；用户选择「补进清单」。
    assert.equal((await cx.guard('bash', { command: 'npm run build' })).kind, 'deny')
    const supplemented = await cx.request('/api/flowgate/action', {
      sessionId: sid, action: 'reopenScopeForCommands', payload: { commands: ['npm run build'] },
    })
    assert.equal(supplemented.status, 200, JSON.stringify(supplemented.body))
    const gateResult = await keepAlive(gateCall)
    check('G04-5 补命令唤醒门禁等待器：返回 reopened 与补进来的命令原文', () => {
      assert.equal(gateResult.decision, 'reopened')
      assert.equal(gateResult.next, 'S1')
      assert.match(gateResult.message, /npm run build/)
      assert.match(gateResult.message, /退回 S1 重新批准/)
    })
    check('G04-6 补命令之后 scope 确实没批准，流程停在 S1', () => {
      const flow = service.get(sid)
      assert.equal(flow.stage, 'S1')
      assert.notEqual(flow.scope?.frozen, true)
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// 不补：文档等待器收到「命令已决定」后继续原地等，不会把这条信号当成批准。
{
  const ws = g40Workspace('declined')
  const sid = 'g04-declined'
  try {
    const cx = makeHost(ws, sid)
    const service = currentService()
    await cx.tool('flowgate_start', { title: '不补命令', preset: 'fast' })
    const docCall = cx.tool('flowgate_doc', { html: '<p>需求</p>', scope: G40_SCOPE })
    await tick()
    // 队列直接从内存造一条：这条用例验的是唤醒路径，不是拒绝入队的判定。
    service.get(sid).scopeCycle.pendingCommands = [{
      command: 'npm run build', dir: '.', cwd: ws, reason: '不在 scope 命令清单', stage: 'S1', at: Date.now(),
    }]
    const declined = await cx.request('/api/flowgate/action', {
      sessionId: sid, action: 'declineScopeCommands', payload: { commands: ['npm run build'] },
    })
    assert.equal(declined.status, 200, JSON.stringify(declined.body))
    check('G04-7 不补命令：文档等待器继续原地等，不把信号当成批准', () => {
      assert.equal(service.gates.kindOf(sid), 'doc')
      assert.notEqual(service.get(sid).scope?.frozen, true)
    })
    // 收尾：放弃流程，让挂着的文档等待醒过来。
    const cancelled = await cx.request('/api/flowgate/action', { sessionId: sid, action: 'cancel', payload: {} })
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body))
    const cancelledResult = await keepAlive(docCall)
    check('G04-8 放弃流程才叫醒文档等待，并如实说是被放弃的', () => {
      assert.equal(cancelledResult.decision, 'cancelled')
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// ---------------------------------------------------------------------------
// G69：「不补」是终态。申请单不摘掉，下一轮体检还会从它读出这条命令——
// 在清单里报「补进来的命令没人作证」，不在清单里报「补进来的命令不见了」，
// 用户再点一次「不补」也清不掉：缺口在下一轮体检里复活，批准永远过不去。
{
  const ws = g40Workspace('declined-request')
  const sid = 'g69-declined-request'
  try {
    const cx = makeHost(ws, sid)
    const service = currentService()
    await cx.tool('flowgate_start', { title: '不补清申请单', preset: 'fast' })
    const docCall = cx.tool('flowgate_doc', { html: '<p>需求</p>', scope: G40_SCOPE })
    await tick()
    // 队列与申请单直接从内存造：这条用例验的是「不补」之后的清理，不是入队判定。
    const flow = service.get(sid)
    flow.scopeCycle.pendingCommands = [{ command: 'npm run build', dir: '.', cwd: ws, reason: '不在 scope 命令清单', stage: 'S1', at: Date.now() }]
    flow.scopeCycle.requests = [{ command: 'npm run build', dir: '.', cwd: ws, entry: 'npm run build', by: 'user', addedAt: Date.now() }]
    const declined = await cx.request('/api/flowgate/action', {
      sessionId: sid, action: 'declineScopeCommands', payload: { commands: ['npm run build'] },
    })
    assert.equal(declined.status, 200, JSON.stringify(declined.body))
    check('G69-1 点「不补」之后补录申请单一起摘掉，缺口不会在下一轮体检里复活', () => {
      const after = service.get(sid)
      assert.deepEqual(after.scopeCycle.pendingCommands, [])
      assert.deepEqual(after.scopeCycle.requests, [])
      // 「不补」是用户可见的决定，账本要留痕：复盘时唯一能看出「他拒绝了这条命令」的地方。
      assert.ok(after.scopeCycle.declinedCommands.some((item) => item.command === 'npm run build'))
    })
    const cancelled = await cx.request('/api/flowgate/action', { sessionId: sid, action: 'cancel', payload: {} })
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body))
    await keepAlive(docCall)
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// FG-06：普通交件的无主证据命令在门禁打开前退回。
{
  const ws = g40Workspace('idle-command')
  const sid = 'fg06-idle-command'
  try {
    const cx = makeHost(ws, sid)
    await cx.tool('flowgate_start', { title: '未关联验收标准的命令', preset: 'fast' })
    const scope = { ...G40_SCOPE, commands: ['npm test', 'npm run build'] }
    const rejected = await cx.tool('flowgate_doc', { html: '<p>需求</p>', scope })
    assert.equal(rejected.decision, 'needs-revision')
    assert.match(rejected.revisions.join('\n'), /证据命令没有任何.*npm run build/)
    assert.deepEqual(rejected.scopeRisks, [])
    const after = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
    assert.equal(after.doc.pending, false)
    assert.match(after.doc.docBlocked.detail.join('\n'), /npm run build/)
    const corrected = cx.tool('flowgate_doc', { html: '<p>需求</p>', scope: G40_SCOPE })
    await tick()
    assert.equal((await cx.request('/api/flowgate/state?sessionId=' + sid)).body.doc.pending, true)
    await cx.request('/api/flowgate/action', { sessionId: sid, action: 'cancel', payload: {} })
    await keepAlive(corrected)
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// N02：命令拒绝与用户决定的状态以流程快照为准。
const N02_COMMAND = 'npm run build'

async function startCommandGapHost(ws, sid) {
  // 三条命令都要真的挂得上：补录会当场核对「这条命令在这个仓库里跑不跑得起来」。
  // 有效性层自己那条用例（G61）要的是仓库里真没有的脚本，所以它另用 npm run deploy。
  mkdirSync(join(ws, 'scripts'), { recursive: true })
  writeFileSync(join(ws, 'scripts', 'build.mjs'), "console.log('built')\n")
  writeFileSync(join(ws, 'scripts', 'lint.mjs'), "console.log('linted')\n")
  writeFileSync(join(ws, 'package.json'), JSON.stringify({
    name: 'n02-fixture',
    scripts: { test: 'node --test test/session.test.mjs', build: 'node scripts/build.mjs', lint: 'node scripts/lint.mjs' },
  }))
  const cx = makeHost(ws, sid)
  const started = await cx.tool('flowgate_start', { title: '命令补录持久化', preset: 'fast' })
  const docCall = cx.tool('flowgate_doc', { html: '<p>需求</p>', scope: G40_SCOPE })
  await tick()
  const approved = await cx.request('/api/flowgate/action', {
    sessionId: sid, action: 'doc', payload: { decision: 'approve' },
  })
  assert.equal(approved.status, 200, JSON.stringify(approved.body))
  assert.equal((await keepAlive(docCall)).decision, 'approve')
  return { cx, flowId: started.flowId }
}

async function failCommandGapTransaction(cwd, run, operation = 'INSERT ON audit') {
  withTestDatabase((db) => db.exec(
    `CREATE TRIGGER fail_command_gap BEFORE ${operation} BEGIN SELECT RAISE(ABORT, 'N02 事务失败'); END`,
  ))
  try {
    return await run()
  } finally {
    withTestDatabase((db) => db.exec('DROP TRIGGER fail_command_gap'))
  }
}

await checkAsync('N02 首次拒绝即保存，立即冷恢复后仍可补，重复拒绝只保留一条', async () => {
  const ws = g40Workspace('n02-cold')
  const sid = 'n02-cold'
  try {
    const { cx, flowId } = await startCommandGapHost(ws, sid)
    const first = await cx.guard('bash', { command: N02_COMMAND })
    assert.equal(first.kind, 'deny')
    // 紧接第一次拒绝重建宿主，旧宿主没有后续动作可顺带存盘。
    const cold = makeHost(ws, sid)
    const stateUrl = '/api/flowgate/state?sessionId=' + sid
    const restored = (await cold.request(stateUrl)).body
    assert.equal(restored.stage, 'S2')
    assert.equal(restored.pendingCommands.length, 1, '首次拒绝产生的候选必须已落盘')
    const [candidate] = restored.pendingCommands
    assert.equal(candidate.command, N02_COMMAND)
    assert.equal(candidate.canSupplement, true)
    const queued = storedSnapshot(ws, flowId).scopeCycle.pendingCommands
    assert.equal((await cold.guard('bash', { command: N02_COMMAND })).kind, 'deny')
    assert.deepEqual((await cold.request(stateUrl)).body.pendingCommands, [candidate])
    assert.deepEqual(storedSnapshot(ws, flowId).scopeCycle.pendingCommands, queued)
    const supplemented = await cold.request('/api/flowgate/action', {
      sessionId: sid, action: 'reopenScopeForCommands', payload: { commands: [candidate.selectionKey] },
    })
    assert.equal(supplemented.status, 200, JSON.stringify(supplemented.body))
    assert.equal(supplemented.body.stage, 'S1')
    assert.deepEqual(supplemented.body.scopeRequests.map((entry) => entry.command), [N02_COMMAND])
    assert.equal(supplemented.body.scopeRequests[0].by, 'user', '门禁按钮补的记 user：界面才能说「你补的」')
  } finally { rmSync(ws, { recursive: true, force: true }) }
})

await checkAsync('N02 拒绝时快照写入失败仍拒绝，候选未入队并可重试', async () => {
  const ws = g40Workspace('n02-guard-failure')
  const sid = 'n02-guard-failure'
  try {
    const { cx, flowId } = await startCommandGapHost(ws, sid)
    const stateUrl = '/api/flowgate/state?sessionId=' + sid
    const before = storedSnapshot(ws, flowId)
    const auditBefore = readEvents(ws).events
    const deny = () => cx.guard('bash', { command: N02_COMMAND })
    const failed = await failCommandGapTransaction(ws, deny, 'UPDATE ON flows')
    assert.equal(failed.kind, 'deny')
    assert.doesNotMatch(failed.reason, /已记进待补清单|请停止重试/)
    assert.deepEqual((await cx.request(stateUrl)).body.pendingCommands, [])
    assert.deepEqual(storedSnapshot(ws, flowId), before)
    const auditAfter = readEvents(ws).events
    assert.deepEqual(auditAfter.slice(0, -1), auditBefore)
    assert.equal(auditAfter.at(-1).type, 'shell.denied')
    assert.equal(auditAfter.at(-1).flowId, flowId)

    assert.equal((await deny()).kind, 'deny')
    const cold = makeHost(ws, sid)
    const restored = (await cold.request(stateUrl)).body
    assert.deepEqual(restored.pendingCommands.map((entry) => entry.command), [N02_COMMAND])
    assert.equal(restored.pendingCommands[0].canSupplement, true)
  } finally { rmSync(ws, { recursive: true, force: true }) }
})

for (const { label, action, signal, stage, resultField, queueField } of [
  { label: '补录', action: 'reopenScopeForCommands', signal: 'scope-reopened', stage: 'S1', resultField: 'supplemented', queueField: 'requests' },
  { label: '不补', action: 'declineScopeCommands', signal: 'commands-decided', stage: 'S2', resultField: 'declined', queueField: 'declinedCommands' },
]) {
  await checkAsync('N02 ' + label + '只有存盘成功才出队并通知，失败可重试', async () => {
    const ws = g40Workspace('n02-' + action)
    const sid = 'n02-' + action
    try {
      const { cx, flowId } = await startCommandGapHost(ws, sid)
      const service = currentService()
      const stateUrl = '/api/flowgate/state?sessionId=' + sid
      assert.equal((await cx.guard('bash', { command: N02_COMMAND })).kind, 'deny')
      const initial = (await cx.request(stateUrl)).body
      assert.equal(initial.pendingCommands.length, 1)
      const [candidate] = initial.pendingCommands
      const postDecision = () => cx.request('/api/flowgate/action', {
        sessionId: sid, action, payload: { commands: [candidate.selectionKey] },
      })
      const before = storedSnapshot(ws, flowId)
      const auditBefore = readEvents(ws).events
      const snapshotsAtNotify = []
      const notify = service.gates.notify
      service.gates.notify = function (sessionId, wake, ...args) {
        if (sessionId === sid && wake.signal === signal) {
          snapshotsAtNotify.push(storedSnapshot(ws, flowId))
        }
        return notify.call(this, sessionId, wake, ...args)
      }
      const waiting = service.gates.wait(sid, 'gate', 60000)
      try {
        const failed = await failCommandGapTransaction(ws, postDecision)
        assert.ok(failed.status >= 400, JSON.stringify(failed.body))
        assert.match(failed.body.error, /N02 事务失败/)
        assert.deepEqual(storedSnapshot(ws, flowId), before)
        assert.deepEqual(readEvents(ws).events, auditBefore)
        const afterFailure = (await cx.request(stateUrl)).body
        assert.equal(afterFailure.stage, 'S2')
        assert.equal(afterFailure.scope.frozen, true)
        assert.deepEqual(afterFailure.pendingCommands, [candidate])
        assert.deepEqual(afterFailure.declinedCommands, initial.declinedCommands)
        assert.deepEqual(afterFailure.scopeRequests, initial.scopeRequests)
        assert.deepEqual(snapshotsAtNotify, [], '失败时不能发决定通知')
        assert.equal(service.gates.kindOf(sid), 'gate', '失败时仍保留原等待器')

        const saved = await postDecision()
        assert.equal(saved.status, 200, JSON.stringify(saved.body))
        assert.equal(saved.body.stage, stage)
        assert.deepEqual(saved.body.pendingCommands, [])
        assert.ok(snapshotsAtNotify.length > 0, '成功时应发出决定通知')
        for (const committed of snapshotsAtNotify) {
          assert.equal(committed.stage, stage)
          assert.deepEqual(committed.scopeCycle.pendingCommands, [])
          assert.deepEqual(committed.scopeCycle[queueField].map((entry) => entry.command), [N02_COMMAND])
        }
        assert.equal(service.gates.has(sid), false, '成功时应唤醒原等待器')
        const wake = await keepAlive(waiting)
        assert.equal(wake.signal, signal)
        assert.deepEqual(wake[resultField], [N02_COMMAND])
      } finally {
        service.gates.notify = notify
        service.gates.notify(sid, { type: 'signal', signal: 'cancelled' }, 'gate')
        await waiting
      }
    } finally { rmSync(ws, { recursive: true, force: true }) }
  })
}

// ---------------------------------------------------------------------------
// G41：补命令退回 S1 之后，Agent 必须为每条补录命令给出举证。
// 用户点头只说明「这条命令可以进清单」，不说明「它证明哪一条验收标准」；
// 没人作证的命令进了清单，S4 不会为它产出证据，它只是一份额外授权。
// ---------------------------------------------------------------------------
{
  const ws = g40Workspace('scope-requests')
  // 夹具默认只有 scripts.test：补录的 build 得真在 package.json 里，
  // 否则「命令不适用」这条缺口会把用例要验的举证问题盖住。
  writeFileSync(join(ws, 'package.json'), JSON.stringify({
    name: 'g41-fixture',
    scripts: { test: 'node --test test/session.test.mjs', build: 'node scripts/build.mjs' },
  }, null, 2) + '\n')
  const sid = 'g41-requests'
  try {
    const cx = makeHost(ws, sid)
    const service = currentService()
    await cx.tool('flowgate_start', { title: '补录举证', preset: 'fast' })
    // 先交一份草稿：补录要从草稿里抄清单，S1 上空着草稿就无处可补。
    const firstDoc = cx.tool('flowgate_doc', { html: '<p>需求</p>', scope: G40_SCOPE })
    await tick()
    // S1 上被拒的命令不进待补队列（那属于阶段违规），这里直接造一条：
    // 本条用例验的是补录之后的举证要求，不是入队判定。
    service.get(sid).scopeCycle.pendingCommands = [{
      command: 'npm run build', dir: '.', cwd: ws, reason: '不在 scope 命令清单', stage: 'S2', at: Date.now(), context: 'S2 开发',
    }]
    const reopened = await cx.request('/api/flowgate/action', {
      sessionId: sid, action: 'reopenScopeForCommands', payload: { commands: ['npm run build'] },
    })
    assert.equal(reopened.status, 200, JSON.stringify(reopened.body))
    check('G41-1 补录后申请单留下命令原文与被拒现场', () => {
      const flow = service.get(sid)
      assert.equal(flow.stage, 'S1')
      assert.equal(flow.scopeCycle.requests.length, 1)
      const entry = flow.scopeCycle.requests[0]
      assert.equal(entry.entry, 'npm run build')
      assert.equal(entry.deniedStage, 'S2')
      assert.equal(entry.context, 'S2 开发')
      assert.equal(entry.deniedBecause, '不在 scope 命令清单')
    })
    await checkAsync('G41-2 重新提交时把补录命令静默删掉会被拒绝', async () => {
      const receipt = await cx.tool('flowgate_doc', { html: '<p>需求</p>', scope: G40_SCOPE })
      assert.equal(receipt.decision, 'needs-revision')
      assert.match(receipt.revisions.join('\n'), /补进清单的命令在新提交里不见了/)
      assert.equal(service.get(sid).scopeCycle.requests.length, 1, '被拒的提交不能把申请单一起清掉')
    })
    const withCommand = {
      ...G40_SCOPE,
      commands: ['npm test', 'npm run build'],
      command_sources: [
        { command: 'npm test', from: 'package.json scripts.test' },
        { command: 'npm run build', from: 'package.json scripts.build' },
      ],
    }
    await checkAsync('G41-3 补录命令进了清单但没有任何验收标准引用它，同样被拒绝', async () => {
      const receipt = await cx.tool('flowgate_doc', { html: '<p>需求</p>', scope: withCommand })
      assert.equal(receipt.decision, 'needs-revision')
      assert.match(receipt.revisions.join('\n'), /没有任何 unit \/ integration 验收标准在 verification\.commands 里引用它们/)
    })
    const attested = {
      ...withCommand,
      acceptance_criteria: [{
        ...G40_SCOPE.acceptance_criteria[0],
        verification: {
          ...G40_SCOPE.acceptance_criteria[0].verification,
          commands: ['npm test', 'npm run build'],
        },
      }],
    }
    const docCall = cx.tool('flowgate_doc', { html: '<p>需求</p>', scope: attested })
    await tick()
    const firstResult = await keepAlive(firstDoc)
    check('G41-4 重新提交取代上一次挂着的等待，旧调用拿到 halt 而不是某个决策', () => {
      assert.equal(firstResult.decision, 'halt')
      assert.equal(firstResult.waitReason, 'superseded')
    })
    const view = await cx.request('/api/flowgate/state?sessionId=' + sid)
    check('G41-5 申请单在 S1 上标出为它作证的验收标准', () => {
      const entry = (view.body.scopeRequests ?? [])[0]
      assert.ok(entry, 'S1 上要能看到申请单：' + JSON.stringify(view.body.scopeRequests))
      assert.deepEqual(entry.attestedBy, ['AC-1'])
    })
    const approved = await cx.request('/api/flowgate/action', {
      sessionId: sid, action: 'doc', payload: { decision: 'approve' },
    })
    assert.equal(approved.status, 200, JSON.stringify(approved.body))
    assert.equal((await keepAlive(docCall)).decision, 'approve')
    check('G41-6 冻结后申请单清空，冻结事件里留下这次补录', () => {
      const flow = service.get(sid)
      assert.equal(flow.scope.frozen, true)
      assert.deepEqual(flow.scopeCycle.requests, [])
      const frozen = g40Events(ws).filter((event) => event.type === 'scope.frozen').pop()
      assert.deepEqual(frozen.detail.supplemented, ['npm run build'])
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// 改需求会把申请单一起作废：用户改的是需求本身，范围要重新谈。
{
  const ws = g40Workspace('scope-requests-revise')
  const sid = 'g41-revise'
  try {
    const cx = makeHost(ws, sid)
    const service = currentService()
    await cx.tool('flowgate_start', { title: '改需求清申请单', preset: 'fast' })
    // 申请单直接造：本条验的是 revise 的清空动作，不是补录路径本身。
    service.get(sid).scopeCycle.requests = [{
      command: 'npm test', dir: '.', cwd: ws, entry: 'npm test', deniedStage: 'S2', deniedAt: Date.now(),
      deniedBecause: '不在 scope 命令清单', context: 'S2 开发', addedAt: Date.now(),
    }]
    const docCall = cx.tool('flowgate_doc', { html: '<p>需求</p>', scope: G40_SCOPE })
    await tick()
    const revised = await cx.request('/api/flowgate/action', {
      sessionId: sid, action: 'doc', payload: { decision: 'revise', note: '范围要重谈' },
    })
    assert.equal(revised.status, 200, JSON.stringify(revised.body))
    assert.equal((await keepAlive(docCall)).decision, 'revise')
    check('G41-7 改需求会把申请单一起作废：拿旧申请单核对新 scope 只会报对不上的错', () => {
      assert.deepEqual(service.get(sid).scopeCycle.requests, [])
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// 自动模式不是「补录命令免检」：没人作证时照样不能自己放行。
{
  const ws = g40Workspace('scope-requests-auto')
  const sid = 'g41-auto'
  try {
    const cx = makeHost(ws, sid)
    const service = currentService()
    await cx.tool('flowgate_start', { title: '自动模式补录', preset: 'fast' })
    assert.equal((await cx.request('/api/flowgate/action', { sessionId: sid, action: 'setGateMode', payload: { mode: 'auto' } })).status, 200)
    // 自动模式下这份 scope 没有缺口，提交即冻结并进 S2：补录要从冻结 scope 抄回草稿。
    const autoDoc = await keepAlive(cx.tool('flowgate_doc', { html: '<p>需求</p>', scope: G40_SCOPE }))
    assert.equal(autoDoc.decision, 'approve', JSON.stringify(autoDoc))
    assert.equal(service.get(sid).stage, 'S2')
    service.get(sid).scopeCycle.pendingCommands = [{
      command: 'npm run build', dir: '.', cwd: ws, reason: '不在 scope 命令清单', stage: 'S4', at: Date.now(), context: 'S4 测试',
    }]
    const reopened = await cx.request('/api/flowgate/action', {
      sessionId: sid, action: 'reopenScopeForCommands', payload: { commands: ['npm run build'] },
    })
    assert.equal(reopened.status, 200, JSON.stringify(reopened.body))
    check('G41-8 自动模式不会替没人作证的补录命令放行', () => {
      const flow = service.get(sid)
      assert.notEqual(flow.scope?.frozen, true, '补录命令还没有 AC 作证，不能自动冻结')
      assert.equal(flow.stage, 'S1')
      assert.equal(flow.scopeCycle.requests.length, 1)
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// ---------------------------------------------------------------------------
// G19：数据超限时必须整份拒绝或如实记账，不能截断后当成完整数据参与判定。
// ---------------------------------------------------------------------------

// 情况一：报告条数超限。先截断再统计，会把排在上限之后的 fail 从账本里抹掉——
// 一次大报告里 3 条 fail 排在 200 条之后，门禁就判「0 失败」直接放行。
{
  const fx = await provenanceFixture('g19-report-limits')
  try {
    assert.equal((await fx.act('setGateMode', { mode: 'manual' })).status, 200)
    await fx.round('flowgate_review', { angles: fx.angles }, { decision: 'pass' })

    const manyDirections = Array.from({ length: 41 }, (_, index) => ({
      id: 'd' + index,
      name: '方向' + index,
      points: [{ point: '第 ' + (index + 1) + ' 个方向', result: 'pass' }],
    }))
    const manyPoints = [{
      id: 'd0',
      name: '宽方向',
      points: Array.from({ length: 201 }, (_, index) => ({ point: '要点 ' + index, result: index === 200 ? 'fail' : 'pass' })),
    }]
    await checkAsync('G19 方向超过 40 条时整份拒绝，不截断后统计', async () => {
      await assert.rejects(fx.px.tool('flowgate_test', { directions: manyDirections }), /超过条数上限/)
    })
    await checkAsync('G19 单方向要点超过 200 条时整份拒绝，不截断后统计', async () => {
      await assert.rejects(fx.px.tool('flowgate_test', { directions: manyPoints }), /上限 200 条/)
    })

    // 边界内一条不少：第 40 个方向的失败必须被数进 failed，而不是被 slice 掉。
    const atLimit = Array.from({ length: 40 }, (_, index) => ({
      id: 'd' + index,
      name: '方向' + index,
      points: [{ point: '第 ' + (index + 1) + ' 个方向', result: index === 39 ? 'fail' : 'pass' }],
    }))
    atLimit[0] = (await fx.readDirections())[0]
    const pending = fx.px.tool('flowgate_test', { directions: atLimit })
    await tick()
    const submitted = await fx.state()
    check('G19 恰好 40 个方向时全部计入，最后一个方向的失败不会被丢掉', () => {
      assert.equal(submitted.test.pointAudit.extra, 39)
      assert.equal(submitted.test.pointAudit.accepted, submitted.test.pointAudit.submitted)
      assert.equal(submitted.test.failed, 1)
    })
    assert.equal((await fx.act('gate', { decision: 'back', to: 'S2', trigger: 'test' })).status, 200)
    await pending
    await fx.px.tool('flowgate_cancel', {})
  } finally {
    rmSync(fx.ws, { recursive: true, force: true })
  }
}

// 情况二：快照超过 8 MiB。写入侧照写，读取侧原先静默跳过——重启后流程凭空消失，
// 数据其实还在盘上，界面却显示成「没启动过流程」。现在跳过必须记账并念出来。
{
  const ws = mkdtempSync(join(tmpdir(), 'flowgate-g19-snapshot-'))
  const sid = 'g19-snapshot'
  try {
    const first = makeHost(ws, sid)
    const started = await first.tool('flowgate_start', { title: '快照超限' })
    const raw = storedSnapshot(ws, started.flowId)
    // 直接构造超过读取上限的持久化记录。
    raw.padding = 'x'.repeat(9 * 1024 * 1024)
    replaceStoredBody(ws, started.flowId, raw)

    const restored = makeHost(ws, sid)
    const cold = (await restored.request('/api/flowgate/state?sessionId=' + sid)).body
    check('G19 超过 8 MiB 的快照没载入时必须明说，不能当成「没启动过流程」', () => {
      assert.equal(cold.active, false)
      assert.equal(cold.loadProblems.length, 1)
      assert.equal(cold.loadProblems[0].file, started.flowId)
      assert.equal(cold.loadProblems[0].reason, 'oversize')
      assert.match(cold.loadProblems[0].message, /超过存储读取上限/)
    })
    const status = await restored.tool('flowgate_status', {})
    check('G19 / FG-17 flowgate_status 返回 oversize 诊断，并说明数据还在盘上', () => {
      assert.equal(status.active, false)
      assert.equal(status.health.loadProblems.length, 1)
      const [problem] = status.health.loadProblems
      assert.equal(problem.file, started.flowId)
      assert.equal(problem.reason, 'oversize')
      assert.equal(problem.limit, 8 * 1024 * 1024)
      assert.ok(problem.bytes > problem.limit)
      assert.match(problem.message, /超过存储读取上限/)
      assert.match(status.summary.split('\n')[5], /^健康：/u)
      assert.match(status.summary, /没有载入/)
      assert.match(status.summary, /数据还在盘上/)
    })
    check('G19 宿主不会因为快照超限就删掉用户数据', () => {
      const row = withTestDatabase((db) => db.prepare('SELECT length(body) AS bytes FROM flows WHERE id = ?').get(started.flowId))
      assert.ok(row.bytes > 8 * 1024 * 1024)
    })
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// G20：判死看的是「这一轮没通过的 AC 集合」，不是 id+状态拼出来的签名。
// 签名取错字段时两头都判不准：换一批缺口被当成原地打转，同一批状态一抖又数不出来。
// ---------------------------------------------------------------------------
{
  const fx = await provenanceFixture('g20-stall')
  try {
    assert.equal((await fx.act('setGateMode', { mode: 'manual' })).status, 200)
    // 夹具已经走完 S2 门禁，起点就是 S3：每一轮 = 交评审 → 进 S4 → 交测试 → 退回开发。
    assert.equal((await fx.state()).stage, 'S3')
    const seen = []
    for (let round = 1; round <= 3; round += 1) {
      // 退回 S2 会清掉评审与测试产物，每轮都要重新走一遍 S2 门禁再交报告。
      if ((await fx.state()).stage === 'S2') await fx.round('flowgate_gate', {}, { decision: 'pass' })
      await fx.round('flowgate_review', { angles: fx.angles }, { decision: 'pass' })
      // 点击侧只回执「已落盘」，说明文字在工具侧的返回体里：两处都要看，用户看到的是后者。
      const pending = fx.px.tool('flowgate_test', { directions: await fx.readDirections() })
      await tick()
      await fx.act('gate', { decision: 'back', to: 'S2', trigger: 'test' })
      const outcome = await pending
      const view = await fx.state()
      seen.push({ round, stage: view.stage, stall: view.testStall, scope: view.scope, rollbacks: view.rollbacks, message: String(outcome?.message ?? '') })
    }
    check('G20 同一批 AC 连续退回：前两轮留在 S2 并逐轮记账', () => {
      assert.equal(seen[0].stage, 'S2')
      assert.deepEqual(seen[0].stall.gaps, ['AC-1'])
      assert.equal(seen[0].stall.streak, 1)
      assert.equal(seen[1].stage, 'S2')
      assert.equal(seen[1].stall.streak, 2)
    })
    check('G20 第三轮仍是同一批就改道 S1，而不是让人在同一个循环里烧 token', () => {
      assert.equal(seen[2].stage, 'S1')
      assert.deepEqual(seen[2].stall.gaps, ['AC-1'])
      // 改道后从第一轮重新数起。不重置的话，用户回 S1 改完 scope 再退一次就是 streak = 4，
      // 立刻又被扔回 S1——补救路径等于只给一次机会。
      assert.equal(seen[2].stall.streak, 1)
      assert.equal(seen[2].stall.redirects, 1)
      assert.equal(typeof seen[2].stall.redirectedAt, 'string')
      // 改道要解冻 scope：否则用户改了文档、S2 仍按旧白名单放行。
      assert.notEqual(seen[2].scope?.frozen, true)
    })
    check('G20 改道留下了可核对的事件，不是悄悄换阶段', () => {
      const redirected = readEvents(fx.ws).events.filter((entry) => entry.type === 'flow.rollback.redirected')
      assert.equal(redirected.length, 1)
      assert.deepEqual(redirected[0].detail.gaps, ['AC-1'])
      assert.equal(redirected[0].detail.repeats, 3)
      // 测试侧连退是 S4 退回 S2：from 要记真实来源，不能写死 S2。
      assert.equal(redirected[0].detail.from, 'S4')
      assert.equal(redirected[0].detail.to, 'S1')
    })
    const stallStatus = await fx.px.tool('flowgate_status', {})
    check('G20 退回累计账只增不减，改道也不清零', () => {
      assert.equal(seen[0].rollbacks.total, 1)
      assert.equal(seen[2].rollbacks.total, 3)
      assert.equal(seen[2].rollbacks.byReason['test-rejected'], 3)
      // 第三轮改道 S1：to 记最终落点，reason 仍是被退回的真实原因。
      assert.equal(seen[2].rollbacks.last.to, 'S1')
      assert.equal(seen[2].rollbacks.last.reason, 'test-rejected')
      // 幂等拦下的重复退回不计入 total：状态没动，算进去会虚增次数。
      assert.equal(seen[2].rollbacks.skipped, 0)
    })
    check('G20 状态摘要念出退回次数，接手的人不用翻审计才知道这条流程耗了多少轮', () => {
      assert.match(stallStatus.summary, /本流程已退回 3 次/)
      // 摘要按发起方分档：G28 之后同一句里说清「谁在退」，原因与依据看最近一张单。
      assert.match(stallStatus.summary, /测试退回 3/)
      assert.equal(stallStatus.rollbacks.total, 3)
    })
    check('G20 改道后的退回说明念清卡在哪几条 AC，而不是只说「已退回」', () => {
      const last = seen[2].message
      assert.match(last, /已改道 S1/)
      assert.match(last, /AC-1/)
      // 状态要给用户看得懂的字，不是把 uncovered 原样丢出来。
      assert.match(last, /AC-1（未覆盖）/)
      // 第二轮的说明还在「退回 S2 修复」阶段，也要说清卡的是哪条。
      assert.match(seen[1].message, /AC-1（未覆盖）/)
    })
  } finally { rmSync(fx.ws, { recursive: true, force: true }) }
}

// ---------------------------------------------------------------------------
// G29：连续退回的判据两侧共用一条，且改道后重新计数。
// 此前改道只认 test-rejected：评审连退三轮照转；账本 rounds 跨改道累加，
// 改道后第一次退回又是第 3 轮，换方案等于零次机会。
// ---------------------------------------------------------------------------
{
  const fx = await provenanceFixture('g29-review-stall')
  try {
    assert.equal((await fx.act('setGateMode', { mode: 'manual' })).status, 200)
    assert.equal((await fx.state()).stage, 'S3')
    // 同一处问题每轮都上报：账本按「文件 + 摘要里的符号」给它一个与行号无关的 id，
    // 所以第二轮换个行号也仍算同一处，这正是「有没有在原地打转」要判断的东西。
    const finding = reviewFinding({ file: 'src/session.mjs', severity: 'MAJOR', ac: 'AC-1', summary: '过期分支仍可能返回 200', evidence: 'response' })
    const minor = reviewFinding({ file: 'src/session.mjs', severity: 'MINOR', ac: 'AC-1', summary: '命名可以更清楚', evidence: 'response' })
    const seen = []
    for (let round = 1; round <= 3; round += 1) {
      if ((await fx.state()).stage === 'S2') await fx.round('flowgate_gate', {}, { decision: 'pass' })
      const pending = fx.px.tool('flowgate_review', { angles: [{ id: 'correctness', name: '正确性', verdict: 'blocking', findings: [finding, minor] }] })
      await tick()
      await fx.act('gate', { decision: 'back', to: 'S2', trigger: 'review', note: '还是同一处' })
      const outcome = await pending
      const view = await fx.state()
      // 卡住记录挂在评审账本上（view.reviewLedger.stall），不是顶层字段：
      // 它和 history 一样属于「跨轮趋势」，与这一轮的报告同生共死会看不清收敛与否。
      seen.push({ round, stage: view.stage, scope: view.scope, stall: view.reviewLedger?.stall ?? null, ledger: view.reviewLedger, rollbacks: view.rollbacks, message: String(outcome?.message ?? '') })
    }
    check('G29 评审连退：前两轮留在 S2 并逐轮记账', () => {
      assert.equal(seen[0].stage, 'S2')
      assert.equal(seen[0].stall.streak, 1)
      assert.equal(seen[1].stage, 'S2')
      assert.equal(seen[1].stall.streak, 2)
      assert.equal(seen[0].rollbacks.byReason['review-rejected'], 1)
    })
    check('G29 第三轮仍是同一批阻塞发现就改道 S1，而不是让人继续在同一个循环里烧 token', () => {
      assert.equal(seen[2].stage, 'S1')
      assert.equal(seen[2].stall.streak, 1)
      assert.equal(seen[2].stall.redirects, 1)
      assert.equal(typeof seen[2].stall.redirectedAt, 'string')
      // 改道要解冻 scope：否则用户改了文档、S2 仍按旧白名单放行。
      assert.notEqual(seen[2].scope?.frozen, true)
    })
    check('G29 改道留下可核对的事件，且念的是发现而不是测试缺口', () => {
      const redirected = readEvents(fx.ws).events.filter((entry) => entry.type === 'flow.rollback.redirected')
      assert.equal(redirected.length, 1)
      assert.equal(redirected[0].detail.repeats, 3)
      // 评审侧连退是 S3 退回 S2：from 要记真实来源。
      assert.equal(redirected[0].detail.from, 'S3')
      assert.equal(redirected[0].detail.to, 'S1')
      assert.equal(redirected[0].detail.findings.length, 1)
      assert.equal(redirected[0].detail.gaps, undefined)
    })
    check('G29 改道说明讲清卡在哪条发现、为什么改道、这是第几次', () => {
      const last = seen[2].message
      assert.match(last, /已改道 S1/)
      assert.match(last, /src\/session\.mjs:1/)
      assert.match(last, /过期分支仍可能返回 200/)
      assert.match(last, /这是第 1 次改道/)
      // 第二轮的说明还在「退回 S2 重做」阶段，也要念清卡的是哪条。
      assert.match(seen[1].message, /退回到 S2/)
      assert.match(seen[1].message, /过期分支仍可能返回 200/)
    })
    check('G29 退回清单只把必须修的交给 Agent，建议只报条数', () => {
      const last = seen[2].message
      assert.match(last, /退回修复清单（按 AC）/)
      assert.match(last, /另有 1 条非阻塞发现/)
      // 建议明细不进 Agent 的作业单：它会照着全修，于是每轮都修出新发现。
      assert.doesNotMatch(last, /命名可以更清楚/)
      assert.equal(seen[2].ledger.history.length, 3)
      assert.deepEqual(seen[2].ledger.history.map((entry) => entry.blocking), [1, 1, 1])
      assert.deepEqual(seen[2].ledger.history.map((entry) => entry.advisories), [1, 1, 1])
    })
  } finally { rmSync(fx.ws, { recursive: true, force: true }) }
}
// ---------------------------------------------------------------------------
// G28：退回单要把「谁发起的 / 为什么退 / 依据什么 / 补一句说明」分开记。
// 以前说明 note 只活在内存里、不进流水；命令被拒之后的人工退回还与用户主动退回
// 记成同一个 reason='user'，按原因做的任何统计必然算错。
// ---------------------------------------------------------------------------
{
  const ws = g40Workspace('rollback-order')
  const sid = 'sess-g28-rollback'
  try {
    const cx = makeHost(ws, sid)
    const service = currentService()
    const act = (action, payload) => cx.request('/api/flowgate/action', { sessionId: sid, action, payload })
    const state = () => cx.request('/api/flowgate/state?sessionId=' + sid)
    const submitDoc = async () => {
      const call = cx.tool('flowgate_doc', { html: '<p>需求</p>', scope: G40_SCOPE })
      await tick()
      assert.equal((await act('doc', { decision: 'approve' })).status, 200)
      await keepAlive(call)
    }
    const rollbackEvents = () => readEvents(ws).events
      .filter((entry) => entry.type === 'flow.rollback')

    await cx.tool('flowgate_start', { title: '退回单', preset: 'fast' })
    await submitDoc()
    assert.equal(service.get(sid).stage, 'S2')

    // 退回单自行声明发起方：服务端不再按阶段猜谁在退。
    const expectedRollback = async () => {
      const view = (await state()).body
      return { flowId: view.id, stage: view.stage, revision: view.rollbackRevision }
    }
    const first = await act('gate', { decision: 'back', to: 'S1', trigger: 'user', note: '范围要重写', expected: await expectedRollback() })
    check('G28-1 退回说明进流水，不再只活在内存里', () => {
      assert.equal(first.status, 200, JSON.stringify(first.body))
      const [entry] = rollbackEvents()
      assert.equal(entry.detail.note, '范围要重写')
      assert.equal(entry.detail.trigger, 'user')
      assert.equal(entry.detail.from, 'S2')
      assert.equal(entry.detail.requestedTo, 'S1')
      assert.equal(entry.detail.to, 'S1')
      assert.equal(entry.detail.redirected, false)
    })
    const afterFirst = await state()
    check('G28-2 退回累计账按发起方分档，编号与流水一一对应', () => {
      assert.equal(afterFirst.body.rollbacks.total, 1)
      assert.equal(afterFirst.body.rollbacks.byTrigger.user, 1)
      assert.equal(afterFirst.body.rollbacks.last.id, 'RB-1')
      assert.equal(afterFirst.body.rollbacks.last.note, '范围要重写')
    })

    // 回到 S2 再撞一条不在清单里的命令：这就是「补命令退回」的由头。
    await submitDoc()
    assert.equal(service.get(sid).stage, 'S2')
    await cx.guard('bash', { command: 'npm run build' })
    assert.equal(service.get(sid).scopeCycle.pendingCommands.length, 1, '被拒的命令要先入队')

    const second = await act('gate', {
      decision: 'back',
      to: 'S1',
      trigger: 'command-denied',
      expected: await expectedRollback(),
      reason: 'scope-commands-missing',
      note: '命令清单缺少：npm run build',
      evidence: ['npm run build'],
    })
    check('G28-3 命令被拒触发的退回单独记成补命令，不再冒充用户操作', () => {
      assert.equal(second.status, 200, JSON.stringify(second.body))
      const entry = rollbackEvents().at(-1)
      assert.equal(entry.detail.trigger, 'command-denied')
      assert.equal(entry.detail.reason, 'scope-commands-missing')
      assert.deepEqual(entry.detail.evidence, ['npm run build'])
      assert.equal(entry.detail.note, '命令清单缺少：npm run build')
    })
    const afterSecond = await state()
    check('G28-4 两种退回各记各的账：用户退回与补命令退回不再混成一个数', () => {
      assert.equal(afterSecond.body.rollbacks.total, 2)
      assert.deepEqual(afterSecond.body.rollbacks.byTrigger, { user: 1, 'command-denied': 1 })
      assert.equal(afterSecond.body.rollbacks.byReason['scope-commands-missing'], 1)
      assert.equal(afterSecond.body.rollbacks.last.id, 'RB-2')
      assert.deepEqual(afterSecond.body.rollbacks.log.map((entry) => entry.id), ['RB-1', 'RB-2'])
    })
    const status = await cx.tool('flowgate_status', {})
    check('G28-5 状态摘要念的是谁在退，复盘不用翻审计', () => {
      assert.match(status.summary, /本流程已退回 2 次/)
      assert.match(status.summary, /补命令退回 1/)
      assert.match(status.summary, /用户退回 1/)
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}
// ---------------------------------------------------------------------------
// G26：崩溃残留的草稿、审计流水断行——两件「不报错，但事后查不到」的事。
// ---------------------------------------------------------------------------
{
  const ws = mkdtempSync(join(tmpdir(), 'flowgate-g26-'))
  const sid = 'g26-storage'
  const dataRoot = join(ws, '.dsh-flowgate')
  const flowsDir = join(dataRoot, 'flows')
  // 草稿箱跟着「现在还会写盘的那批文件」走：快照进库之后，草稿只落在数据根的 tmp/。
  const draftsDir = join(dataRoot, 'tmp')
  try {
    const cx = makeHost(ws, sid)
    await cx.tool('flowgate_start', { title: '草稿箱与审计', preset: 'fast' })
    const first = currentService().get(sid)
    check('G26-1 SQLite 保存产生快照与审计，旧文件没有新写入', () => {
      assert.equal(storedSnapshot(ws, first.id).id, first.id)
      assert.equal(readEvents(ws).events.filter((event) => event.flowId === first.id && event.type === 'flow.started').length, 1)
      assert.equal(existsSync(join(flowsDir, first.id + '.json')), false)
      assert.equal(existsSync(join(dataRoot, 'flows.jsonl')), false)
      assert.deepEqual(existsSync(draftsDir) ? fs.readdirSync(draftsDir) : [], [])
    })

    // 原子写留下的草稿要清理：够老的才算崩溃残留。
    mkdirSync(draftsDir, { recursive: true })
    const staleName = first.id + '.json.999999-deadbeef.draft'
    const stalePath = join(draftsDir, staleName)
    writeFileSync(stalePath, '{"half":')
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000)
    fs.utimesSync(stalePath, twoHoursAgo, twoHoursAgo)
    // 刚写的草稿可能正在写：清理不能把它一起删了。
    const freshName = first.id + '.json.999999-fresh000.draft'
    const freshPath = join(draftsDir, freshName)
    writeFileSync(freshPath, '{"fresh":')

    // 换一个 service 实例再打开工作区：清理发生在加载工作区的时候。
    const cx2 = makeHost(ws, 'g26-sweep')
    const swept = await cx2.tool('flowgate_status', {})
    check('G26-2 加载时清掉崩溃残留的草稿，只清足够老的，并且念出来', () => {
      assert.equal(existsSync(stalePath), false, '超过一小时的草稿是崩溃残留，应当清掉')
      assert.equal(existsSync(freshPath), true, '刚写的草稿可能正在写，不能删')
      assert.equal(swept.health.staleDrafts.count, 1)
      assert.deepEqual(swept.health.staleDrafts.files, [staleName])
      assert.match(swept.summary, /草稿箱：清理了 1 个/)
    })
    rmSync(freshPath, { force: true })

    // 同一片目录同一时刻只允许一条活流程（G69）：这一条要测的是「审计降级」，不是并行，
    // 所以先把上一条放弃掉——放弃是用户的正常出口，也顺带证明它确实把目录让了出来。
    const released = await cx2.request('/api/flowgate/action', { sessionId: sid, action: 'cancel', payload: {} })
    assert.equal(released.status, 200)
    await cx2.tool('flowgate_start', { title: '审计降级', preset: 'fast' })
    const degradedFlow = currentService().get('g26-sweep')
    const auditBefore = readEvents(ws).events
    // 独立审计仍允许降级；需要原子保存的门禁和补录另有事务回滚用例。
    withTestDatabase((db) => db.exec(
      "CREATE TRIGGER fail_standalone_audit BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT, 'G26 审计流水写盘失败'); END",
    ))
    try {
      appendEvent(ws, degradedFlow, 'gate.mode.changed', { mode: 'manual', stage: 'S1' })
      appendEvent(ws, degradedFlow, 'gate.mode.changed', { mode: 'manual', stage: 'S1' })
    } finally {
      withTestDatabase((db) => db.exec('DROP TRIGGER fail_standalone_audit'))
    }
    const countAfterFailures = degradedFlow.auditFailures?.count ?? 0
    check('G26-3 独立审计失败逐次记账，只补一条 audit.degraded', () => {
      assert.deepEqual(readEvents(ws).events, auditBefore)
      assert.equal(countAfterFailures, 2)
      assert.match(degradedFlow.auditFailures.message, /G26 审计流水写盘失败/)
      const records = degradedFlow.events.filter((item) => item.type === 'audit.degraded')
      assert.equal(records.length, 1)
      assert.equal(records[0].detail.count, 1)
    })
    const saved = await cx2.request('/api/flowgate/action', { sessionId: 'g26-sweep', action: 'setGateMode', payload: { mode: 'auto' } })
    check('G26-4 恢复写盘后 SQLite 保留失败计数，新审计成功追加', () => {
      assert.equal(saved.status, 200)
      const snapshot = storedSnapshot(ws, degradedFlow.id)
      assert.equal(snapshot.auditFailures.count, countAfterFailures)
      assert.ok(readEvents(ws).events.some((event) => event.flowId === degradedFlow.id && event.type === 'gate.mode.changed'))
    })
    const auditStatus = await cx2.tool('flowgate_status', {})
    check('G26-5 status 把断掉的审计流水念出来，而不是只留一个数字', () => {
      assert.equal(auditStatus.health.auditFailures.count, countAfterFailures)
      assert.match(auditStatus.summary, /审计流水有 \d+ 次写盘失败/)
      assert.match(auditStatus.summary, /事后不能只凭 jsonl 复现/)
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}
// ---------------------------------------------------------------------------
// G54：流程根目录必须等于 Agent 实际工作目录
//
// 断点很安静：会话头里的 cwd 只在会话创建时写过一次，Agent 用 working_directory 换过目录
// 之后它还是旧值。流程根继续跟着它走，scope 与证据就落到另一个仓库，而 S4 是拿实际目录里
// 的文件去核对——门禁说通过、账本说全未覆盖。这里把两条出路（拒绝启动、status 念出两个路径）
// 各自钉住。
// ---------------------------------------------------------------------------
{
  const rootDir = mkdtempSync(join(tmpdir(), 'flowgate-g54-'))
  const otherDir = mkdtempSync(join(tmpdir(), 'flowgate-g54-other-'))
  try {
    const aligned = makeHost(rootDir, 'g54-aligned')
    const alignedStart = await aligned.tool('flowgate_start', { title: '流程根一致', preset: 'fast' })
    check('G54-1 start 回显流程根绝对路径，流程库落在整机数据目录下', () => {
      assert.equal(alignedStart.cwd, rootDir)
      assert.match(alignedStart.message, /流程根目录：/)
      // 库搬成整机一个之后，启动不再顺带在项目里建数据根；流程数据的落点是 storeRoot()。
      assert.ok(existsSync(join(storeRoot(), 'flowgate.sqlite')), '流程库必须落在整机数据目录下')
      assert.equal(existsSync(join(rootDir, '.dsh-flowgate', 'flowgate.sqlite')), false, '项目目录里不再有库')
    })
    const alignedStatus = await aligned.tool('flowgate_status', {})
    check('G54-2 status 念出流程根，一致时不给警告', () => {
      assert.equal(alignedStatus.cwd, rootDir)
      assert.match(alignedStatus.summary, /流程根目录：/)
      assert.equal(alignedStatus.summary.includes('不是同一个位置'), false)
    })

    // 同一片目录同一时刻只允许一条活流程（G69）：下面那条要在同一个 rootDir 上启动，
    // 先把上面这条让出来。本段测的是流程根是否一致，不是能不能并行。
    assert.equal((await aligned.request('/api/flowgate/action', { sessionId: 'g54-aligned', action: 'cancel', payload: {} })).status, 200)

    // Agent 换过目录：会话头仍停在 rootDir，ensure 报出 otherDir。
    const probe = { current: otherDir }
    const drifting = makeHost(rootDir, 'g54-drift', { workingDirectory: { ensure: async () => probe.current } })
    let rejection = null
    try {
      await drifting.tool('flowgate_start', { title: '目录分叉', preset: 'fast' })
    } catch (error) {
      rejection = error
    }
    check('G54-3 目录不一致时拒绝启动，并说清两个路径各是什么', () => {
      assert.ok(rejection, '目录不一致必须拒绝启动')
      assert.match(rejection.message, /流程根目录与当前工作目录不一致/)
      assert.ok(rejection.message.includes(rootDir), '要念出会话绑定目录')
      assert.ok(rejection.message.includes(otherDir), '要念出 Agent 当前工作目录')
      assert.equal(currentService().get('g54-drift') ?? null, null, '被拒绝时不能留下流程')
    })

    probe.current = rootDir
    await drifting.tool('flowgate_start', { title: '回到流程根', preset: 'fast' })
    probe.current = otherDir
    const driftedStatus = await drifting.tool('flowgate_status', {})
    check('G54-4 目录漂移后 status 念出两个路径并指出后果', () => {
      assert.equal(driftedStatus.cwd, rootDir, '流程根不随 Agent 换目录而改变')
      assert.match(driftedStatus.summary, /流程根目录：/)
      assert.ok(driftedStatus.summary.includes(rootDir))
      assert.ok(driftedStatus.summary.includes(otherDir))
      assert.match(driftedStatus.summary, /不是同一个位置/)
    })
  } finally {
    rmSync(rootDir, { recursive: true, force: true })
    rmSync(otherDir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// G64：探测不到工作目录时，流程根只是会话绑定值，不能装成核验过
//
// G54 靠「会话绑定目录 = Agent 实际目录」保证流程根没跑偏，可这一步要问宿主；
// 问不到时只能当「不知道」。不知道不是一致：启动照常放行（宿主抖一下不该卡住
// 整条流程），但回执、状态与结项证据都必须写明这次没核验，否则事后复盘会以为
// 这条流程的根被核对过。
// ---------------------------------------------------------------------------
{
  const rootDir = mkdtempSync(join(tmpdir(), 'flowgate-g64-'))
  try {
    const unknown = makeHost(rootDir, 'g64-unknown', {
      workingDirectory: { ensure: async () => { throw new Error('宿主未能报告工作目录') } },
    })
    const started = await unknown.tool('flowgate_start', { title: '探测不到工作目录', preset: 'fast' })
    check('G64-1 探测失败不阻止启动，回执说明这次未核验', () => {
      assert.equal(started.cwd, rootDir)
      assert.match(started.message, /没能确认你此刻的工作目录/)
      assert.match(started.message, /结项证据会如实记下这次未核验/)
    })
    const unknownStatus = await unknown.tool('flowgate_status', {})
    check('G64-2 status 念出未核验，而不是装作两者一致', () => {
      assert.match(unknownStatus.summary, /两者是否一致未经核验/)
      assert.equal(currentService().get('g64-unknown')?.rootUnverified, true)
    })

    // 同一片目录同一时刻只允许一条活流程（G69）：下面那条要在同一个 rootDir 上启动，
    // 先把这条让出来。本段要证明的是「未核验不会粘在目录上」，不是并行。
    assert.equal((await unknown.request('/api/flowgate/action', { sessionId: 'g64-unknown', action: 'cancel', payload: {} })).status, 200)

    // 探测恢复后新建的流程不该继承这一位：不知道与知道是两件事，不能粘在目录上。
    const known = makeHost(rootDir, 'g64-known')
    await known.tool('flowgate_start', { title: '能确认工作目录', preset: 'fast' })
    const knownStatus = await known.tool('flowgate_status', {})
    check('G64-3 探测正常时不写未核验，状态也不给这条提示', () => {
      assert.equal(currentService().get('g64-known')?.rootUnverified, false)
      assert.equal(knownStatus.summary.includes('未经核验'), false)
    })
  } finally {
    rmSync(rootDir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// G58：Agent 对被拒命令的表态不越权
//
// 命令被拒之后，Agent 是唯一知道「这条命令为什么需要」的一方，但它不能自己给自己
// 发授权：supplement 只是把命令补进清单并解冻 scope，仍然要用户重新批准；decline
// 只是记下「不补」，之后照样被拒、相关 AC 按未覆盖记账。两条都要写审计，by 记
// agent——事后追「这条命令是谁认下的」必须能分清是用户点的还是 Agent 自己认的。
// ---------------------------------------------------------------------------
{
  const ws = g40Workspace('g58-decline')
  const sid = 'g58-decline'
  try {
    const { cx } = await startCommandGapHost(ws, sid)
    const service = currentService()
    assert.equal((await cx.guard('bash', { command: N02_COMMAND })).kind, 'deny')
    await checkAsync('G58-1 / FG-12 decline 记录不补决定，命令仍然被拒', async () => {
      // 空数组与未知 action 都是误用：省略才是「全部」，写空数组等于要求处理零条。
      await assert.rejects(cx.tool('flowgate_commands', { action: 'decline', commands: [] }), /commands 传了空数组/)
      await assert.rejects(cx.tool('flowgate_commands', { action: 'approve' }), /action 只能是/)
      const before = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
      const declined = await cx.tool('flowgate_commands', { action: 'decline', reason: '构建脚本还没写好' })
      assert.equal(declined.action, 'decline')
      assert.equal(declined.changed, true)
      assert.deepEqual(declined.commands, [N02_COMMAND])
      assert.equal(declined.remaining, 0, '处理过的条目要出队')
      assert.match(declined.message, /命令不在授权清单内/)
      assert.match(declined.message, /仍然会被拒绝/)
      assert.doesNotMatch(declined.message, /按未覆盖记账|自动记账/)
      assert.match(declined.message, /构建脚本还没写好/, '理由要念给用户看')
      const state = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
      assert.ok(before.acceptance.items.length > 0, '夹具应有可比对的验收账本')
      assert.deepEqual(state.acceptance, before.acceptance)
      assert.deepEqual(state.pendingCommands, [])
      assert.deepEqual(state.declinedCommands.map((item) => item.command), [N02_COMMAND])
      assert.equal(state.stage, 'S2', 'decline 不动阶段')
      assert.equal((await cx.guard('bash', { command: N02_COMMAND })).kind, 'deny', '不补就是不补：再撞仍然拒绝')
      const flowId = service.get(sid).id
      const record = readEvents(ws).events.find((event) => event.type === 'scope.command_gap_decided' && event.flowId === flowId)
      assert.ok(record, '要写审计')
      assert.equal(record.detail.choice, 'decline')
      assert.equal(record.detail.by, 'agent')
      assert.equal(record.detail.auto, false)
      // 队列空了再表态没有可处理的东西：不能变成「顺手加一条」的旁路。
      await assert.rejects(cx.tool('flowgate_commands', { action: 'supplement' }), /当前没有待补的命令/)
      // R6：文案不能再说「只能从门禁上的待补提醒进入」——Agent 确实可以主动申请，
      // 它真正的边界是「这条命令必须真的被拒过一次」，文案要说这条边界。
      await assert.rejects(cx.tool('flowgate_commands', { action: 'supplement' }), /只能针对真的被拒过一次的命令/)
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

{
  const ws = g40Workspace('g58-supplement')
  const sid = 'g58-supplement'
  try {
    const { cx } = await startCommandGapHost(ws, sid)
    const service = currentService()
    assert.equal((await cx.guard('bash', { command: 'npm run build' })).kind, 'deny')
    assert.equal((await cx.guard('bash', { command: 'npm run lint' })).kind, 'deny')
    await checkAsync('G58-2 supplement 只补进清单：退回 S1、scope 解冻、仍等用户批准', async () => {
      const pending = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body.pendingCommands
      assert.equal(pending.length, 2)
      const target = pending.find((item) => item.command === 'npm run lint')
      assert.ok(target?.selectionKey, '每条待补命令都要带 selectionKey，否则 Agent 点不到具体那一条')
      const supplemented = await cx.tool('flowgate_commands', { action: 'supplement', commands: [target.selectionKey] })
      assert.equal(supplemented.action, 'supplement')
      assert.equal(supplemented.changed, true)
      assert.equal(supplemented.rolledBack, true, 'S2 补录要退回 S1')
      assert.deepEqual(supplemented.commands, ['npm run lint'])
      assert.equal(supplemented.remaining, 1, '没选的那条还留在待补清单')
      assert.match(supplemented.message, /退回 S1/)
      assert.match(supplemented.message, /批准前这些命令仍然不能用/)
      // R6：申请单要记是谁补的。界面按这个字段分档说话，缺了它就只能一律说成「你补的」。
      const afterSupplement = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
      assert.equal(afterSupplement.scopeRequests.length, 1)
      assert.equal(afterSupplement.scopeRequests[0].by, 'agent', 'Agent 申请的记 agent')
      const flow = service.get(sid)
      assert.equal(flow.stage, 'S1')
      assert.notEqual(flow.scope?.frozen, true, '补录不会替用户批准 scope')
      assert.deepEqual(flow.scopeCycle.draft.commands, ['npm test', 'npm run lint'], '命令要进清单，没选的那条不能顺手加进去')
      assert.equal((await cx.guard('bash', { command: 'npm run lint' })).kind, 'deny', '批准前仍然不能用')
      const record = readEvents(ws).events.find((event) => event.type === 'scope.command_supplemented' && event.flowId === flow.id)
      assert.ok(record, '要写审计')
      assert.equal(record.detail.by, 'agent')
      assert.equal(record.detail.auto, false)
      assert.deepEqual(record.detail.commands, ['npm run lint'])
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// ---------------------------------------------------------------------------
// G61：补录退回 S1 之后是增补轮，不重走对齐确认
//
// 补一条命令的代价原来是重写整份对齐确认：退回 S1 把 doc 与三份追问清单一起清空，
// 重新批准时体检又报「这条命令没人作证」。G61 把那一趟拆成「指认 + 批准」两步：
// 文档原样留着，命令挂到哪条验收标准由系统核对，指认完再批准。
// ---------------------------------------------------------------------------
{
  const ws = g40Workspace('g61-supplement')
  const sid = 'g61-supplement'
  try {
    const { cx } = await startCommandGapHost(ws, sid)
    assert.equal((await cx.guard('bash', { command: N02_COMMAND })).kind, 'deny')
    assert.equal((await cx.guard('bash', { command: 'npm run deploy' })).kind, 'deny')
    await checkAsync('FG-03 状态顶层和摘要复用工作台待补命令投影', async () => {
      const pending = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body.pendingCommands
      const status = await cx.tool('flowgate_status', {})
      assertToolOutput('flowgate_status', host.tools.get('flowgate_status'), status)
      assert.deepEqual(status.pendingCommands, pending)
      const build = pending.find((entry) => entry.command === N02_COMMAND)
      assert.equal(build.dir, '.')
      assert.equal(build.stage, 'S2')
      assert.equal(build.canSupplement, true)
      assert.match(build.supplementConsequence, /重新批准范围/)
      assert.match(build.declineConsequence, /命令仍会被拒绝.*按实际证据判断/)
      assert.ok(status.summary.includes(build.selectionKey))
      assert.match(status.summary, /目录：\.，被拒阶段：S2，可补录/)
      assert.match(status.summary, /npm run deploy.*不可补录/)
    })
    await checkAsync('G61-1 跑不起来的命令在补录当场就被拒，不等批准时才发现', async () => {
      const pending = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body.pendingCommands
      const deploy = pending.find((item) => item.command === 'npm run deploy')
      assert.ok(deploy, '被拒过的命令要进待补清单')
      // package.json 里没有 deploy 脚本：界面当场就要说不行，不能让用户先勾、再被拒一次。
      assert.equal(deploy.canSupplement, false)
      assert.equal(deploy.supplementIssue.code, 'command-unusable')
      assert.match(deploy.supplementIssue.message, /补录当场就核对/)
      await assert.rejects(
        cx.tool('flowgate_commands', { action: 'supplement', commands: [deploy.selectionKey] }),
        /补录当场就核对/,
      )
    })
    await checkAsync('G61-2 补录退回 S1：文档原样留着，这一轮等的是重新批准', async () => {
      const build = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body.pendingCommands
        .find((item) => item.command === N02_COMMAND)
      const supplemented = await cx.tool('flowgate_commands', { action: 'supplement', commands: [build.selectionKey] })
      assert.equal(supplemented.rolledBack, true)
      const state = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
      assert.equal(state.stage, 'S1')
      assert.equal(state.doc.pending, true, '文档还在：等的是重新批准，不是重写')
      assert.deepEqual(state.doc.supplement.commands, [N02_COMMAND])
      assert.deepEqual(state.doc.supplement.remaining, [N02_COMMAND], '刚补进来的还没人作证')
      assert.deepEqual(state.doc.supplement.assigned, [])
      assert.equal(state.doc.supplement.by, 'agent', 'Agent 申请的记 agent')
    })
    await checkAsync('G61-3 没人作证就批准：拦下来说清是哪条命令', async () => {
      const blocked = await cx.request('/api/flowgate/action', { sessionId: sid, action: 'doc', payload: { decision: 'approve' } })
      assert.notEqual(blocked.status, 200)
      assert.match(String(blocked.body.error), /S4 不会为它们产出证据/)
      assert.match(String(blocked.body.error), /flowgate_supplement/)
      assert.notEqual(currentService().get(sid).scope?.frozen, true, '被拦就是没冻结')
    })
    await checkAsync('G61-4 指认到 AC：命令挂上去，S4 才有证据可产出', async () => {
      const assigned = await cx.tool('flowgate_supplement', {
        assignments: [{ command: N02_COMMAND, acs: ['AC-1'] }],
      })
      assert.equal(assigned.changed, true)
      assert.deepEqual(assigned.remaining, [])
      const flow = currentService().get(sid)
      assert.deepEqual(flow.scopeCycle.draft.acceptance_criteria[0].verification.commands, ['npm test', N02_COMMAND])
      const state = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
      assert.deepEqual(state.doc.supplement.assigned.map((item) => item.command), [N02_COMMAND])
      assert.deepEqual(state.doc.supplement.assigned[0].acs, ['AC-1'])
      assert.deepEqual(state.doc.supplement.remaining, [])
      const record = readEvents(ws).events.find((event) => event.type === 'scope.command_assigned' && event.flowId === flow.id)
      assert.ok(record, '要写审计')
      assert.deepEqual(record.detail.commands, [N02_COMMAND])
      assert.deepEqual(record.detail.acs, ['AC-1'])
    })
    await checkAsync('G61-5 指认完再批准：scope 冻结，补进来的命令不再被拒', async () => {
      const approved = await cx.request('/api/flowgate/action', { sessionId: sid, action: 'doc', payload: { decision: 'approve' } })
      assert.equal(approved.status, 200, JSON.stringify(approved.body))
      const flow = currentService().get(sid)
      assert.equal(flow.scope?.frozen, true)
      assert.equal(flow.stage, 'S2')
      assert.equal(flow.scopeCycle.supplement, null, '批准之后增补轮作废')
      assert.equal((await cx.guard('bash', { command: N02_COMMAND })).kind, 'allow', '批准之后才真正可用')
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// ---------------------------------------------------------------------------
// G63：判 pass 的评审角度必须在本轮真的读过它的必读文件
//
// 子代理路径有四件事核对（报告列了、守卫记到、证据一条、首尾行对得上）；手工评审路径
// 此前只能看报告自己怎么说，于是「真读过确实没问题」与「一条没读直接报没问题」在账本上
// 是同一行 pass。这条只补那一半事实：一个必读文件都没读到的 pass 退回重交，其余不拦。
// ---------------------------------------------------------------------------
{
  const sid = 'sess-review-unread-angle'
  const cwd = workspace(sid)
  const cx = makeHost(cwd, sid)
  await cx.tool('flowgate_start', { title: '零发现要有读取痕迹', preset: 'fast' })
  const scope = { commands: [], files_expected_to_change: ['src/auth/session.ts'], capabilities: ['会话过期检测'],
    out_of_scope_explicitly: [], acceptance_criteria: [{ id: 'AC-1', when: '过期时', then: '返回 401', verification: { method: 'manual', procedure: '用过期会话请求并检查响应状态码为 401' } }] }
  const docCall = cx.tool('flowgate_doc', { html: '<html><body><p>零发现要有读取痕迹</p></body></html>', scope })
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'doc', payload: { decision: 'approve' } })
  await docCall
  const devCall = cx.tool('flowgate_gate', {})
  await tick()
  await cx.request('/api/flowgate/action', { sessionId: sid, action: 'gate', payload: { decision: 'pass' } })
  await devCall
  seedReviewSource(cwd)
  const angles = [{ id: 'correctness', name: '正确性', verdict: 'pass', findings: [] }]
  // 一次都没打开过必读文件就报「没问题」：退回，并说清要么补读、要么如实记为未覆盖。
  const blind = await cx.tool('flowgate_review', { angles })
  check('G63 零发现的角度没有任何读取痕迹时退回，并给出补读与显式未覆盖两条出路', () => {
    assert.equal(blind.decision, 'needs-revision')
    const text = blind.revisions.join('\n')
    assert.match(text, /正确性/)
    assert.match(text, /src\/auth\/session\.ts/)
    assert.match(text, /coverage: "uncovered"/)
    assert.equal((readSnapshots(cwd).find((flow) => flow.review) ?? {}).review, undefined, '退回时不能留下评审账本')
  })
  // 真的读了（这里走守卫放行模拟一次 read）：同一份报告就能收下。
  // 交件工具在夹具里会接着等门禁签收，所以这里不 await 它，只看落盘的账本。
  await cx.guard('read', { file_path: 'src/auth/session.ts' })
  void cx.tool('flowgate_review', { angles })
  await tick()
  check('G63 读过必读文件后同一份零发现报告可以交件', () => {
    const stored = readSnapshots(cwd).find((flow) => flow.review)
    assert.ok(stored, '交件要落盘')
    assert.equal(stored.review.readTrace.reads, 1)
    assert.deepEqual(stored.review.readTrace.partial, [])
  })
}


// ---------------------------------------------------------------------------
// G67：刷新入口被默认拒绝后，Agent 能申请，用户能决定。
//
// 校验拒绝次数、申请和用户决定的状态与审计记录，同时核对未知工具的申请入口。
// ---------------------------------------------------------------------------
{
  const ws = g40Workspace('g67-tool-denial')
  const sid = 'g67-tool-denial'
  try {
    const { cx } = await startCommandGapHost(ws, sid)
    const service = currentService()
    const stateUrl = '/api/flowgate/state?sessionId=' + sid
    const refresh = 'unlag_refresh'
    const first = await cx.guard(refresh, {})
    check('G67 已登记刷新默认拒绝并提示申请入口', () => {
      assert.equal(first.kind, 'deny')
      const text = String(first.reason ?? '')
      assert.match(text, /默认拒绝/)
      assert.match(text, /flowgate_allow_tool/, 'Agent 侧唯一的出口要被点名')
      assert.equal(text.includes('PASSIVE_TOOLS'), false, '不能让 Agent 去改插件源码')
      assert.equal(text.includes('action:'), false, '工具没有 action 参数，写上等于教它调错')
    })
    await checkAsync('G67 同一工具反复被拒只累加次数，不刷满流水', async () => {
      await cx.guard(refresh, {})
      await cx.guard(refresh, {})
      const state = (await cx.request(stateUrl)).body
      assert.equal(state.toolDenials.length, 1, '同一个工具只记一条')
      assert.equal(state.toolDenials[0].name, refresh)
      assert.equal(state.toolDenials[0].count, 3)
      assert.equal(state.toolDenials[0].allowlisted, false)
      assert.equal(state.toolDenials[0].decision, undefined, '还没决定')
      const flowId = service.get(sid).id
      const denials = readEvents(ws).events.filter((event) => event.type === 'flow.tool_denied' && event.flowId === flowId)
      assert.equal(denials.length, 1, '首次拦下写一条审计，重复不写')
      assert.equal(denials[0].detail.name, refresh)
      assert.equal(denials[0].detail.allowlisted, false)
    })
    await checkAsync('G67 Agent 只能提交申请：理由落账，豁免名单不变，工具照样被拒', async () => {
      const reason = '刷新入口只读'
      await assert.rejects(cx.tool('flowgate_allow_tool', { tools: [refresh], reason: '   ' }), /reason 不能为空/)
      await assert.rejects(cx.tool('flowgate_allow_tool', { tools: [], reason }), /tools 不能为空/)
      const requested = await cx.tool('flowgate_allow_tool', { tools: [refresh], reason })
      assert.equal(requested.changed, true)
      assert.deepEqual(requested.requested, [refresh])
      assert.match(requested.message, /确认后才生效/)
      assert.match(requested.message, /仍然被默认拒绝/)
      const state = (await cx.request(stateUrl)).body
      assert.deepEqual(state.toolAllowlist, [], '申请不能直接改权限')
      assert.equal(state.toolAllowRequests.length, 1)
      assert.equal(state.toolAllowRequests[0].reason, reason)
      assert.equal(state.toolAllowRequests[0].by, 'agent')
      assert.equal(state.toolDenials[0].reason, reason, '申请理由要能被用户看到')
      assert.equal(state.toolDenials[0].decision, undefined, '申请不等于决定')
      assert.equal((await cx.guard(refresh, {})).kind, 'deny', '批准前仍然拒绝')
      const flowId = service.get(sid).id
      const record = readEvents(ws).events.find((event) => event.type === 'flow.tool_allow_requested' && event.flowId === flowId)
      assert.ok(record, '申请要写审计')
      assert.equal(record.detail.by, 'agent')
    })
    await checkAsync('G67 用户放行之后工具才真的可用，决定记在被拦过的那一条上', async () => {
      const allowed = await cx.request('/api/flowgate/action', {
        sessionId: sid, action: 'decideToolAllowlist', payload: { name: refresh, choice: 'allow' },
      })
      assert.equal(allowed.status, 200, JSON.stringify(allowed.body))
      const state = (await cx.request(stateUrl)).body
      assert.deepEqual(state.toolAllowlist, [refresh])
      assert.deepEqual(state.toolAllowRequests, [], '决定完就把申请收走')
      assert.equal(state.toolDenials[0].decision, 'allow')
      assert.ok(state.toolDenials[0].decidedAt)
      assert.equal((await cx.guard(refresh, {})).kind, 'allow', '放行之后守卫不再拦')
      const flowId = service.get(sid).id
      const record = readEvents(ws).events.find((event) => event.type === 'flow.tool_denial_decided' && event.flowId === flowId)
      assert.ok(record, '决定要写审计')
      assert.equal(record.detail.choice, 'allow')
      assert.equal(record.detail.by, 'user')
    })
    await checkAsync('G67 清空名单后可维持对刷新入口的拒绝并记录理由', async () => {
      const cleared = await cx.request('/api/flowgate/action', {
        sessionId: sid, action: 'setToolAllowlist', payload: { tools: [] },
      })
      assert.equal(cleared.status, 200, JSON.stringify(cleared.body))
      assert.equal((await cx.guard(refresh, {})).kind, 'deny')
      const denied = await cx.request('/api/flowgate/action', {
        sessionId: sid, action: 'decideToolAllowlist', payload: { name: refresh, choice: 'deny', reason: '本轮不需要刷新' },
      })
      assert.equal(denied.status, 200, JSON.stringify(denied.body))
      const state = (await cx.request(stateUrl)).body
      assert.deepEqual(state.toolAllowlist, [])
      const entry = state.toolDenials.find((item) => item.name === refresh)
      assert.equal(entry.decision, 'deny')
      assert.equal(entry.decisionReason, '本轮不需要刷新')
      assert.equal((await cx.guard(refresh, {})).kind, 'deny')
    })
    await checkAsync('G67 未知工具被拦后仍不可申请或确认放行', async () => {
      const name = 'future_reader'
      const blocked = await cx.guard(name, {})
      assert.equal(blocked.kind, 'deny')
      assert.doesNotMatch(blocked.reason, /flowgate_allow_tool/)
      await assert.rejects(cx.tool('flowgate_allow_tool', { tools: [name], reason: '只读' }))
      const allowed = await cx.request('/api/flowgate/action', {
        sessionId: sid, action: 'decideToolAllowlist', payload: { name, choice: 'allow' },
      })
      assert.equal(allowed.status, 409, JSON.stringify(allowed.body))
      const state = (await cx.request(stateUrl)).body
      assert.deepEqual(state.toolAllowlist, [])
      assert.deepEqual(state.toolAllowRequests, [])
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

// ---------------------------------------------------------------------------
// W2b-0c-1：写盘失败要看得见，暂停要分得清为什么
//
// 三件事各自都能静默退化：status 少念一行（Agent 读不到）、暂停原因不分岔
// （用户看到「恢复后先做」就往回走）、恢复后不清账（下一次失败前一直挂着旧错误）。
// 所以走真宿主 + 真库，不喂假 flow。
// ---------------------------------------------------------------------------
{
  const ws = g40Workspace('w2b0c1')
  const sid = 'w2b0c1'
  try {
    const cx = makeHost(ws, sid)
    await cx.tool('flowgate_start', { title: '写盘失败可见性', preset: 'fast' })
    const flow = currentService().get(sid)

    await checkAsync('W2b-0c-1 用户主动暂停：pauseReason 是 user，schema 三个新字段可选', async () => {
      const paused = await cx.tool('flowgate_pause', { resumeHint: '核对开发摘要' })
      assert.equal(paused.paused, true)
      const status = await cx.tool('flowgate_status', {})
      assert.equal(status.pauseReason, 'user')
      assert.match(status.summary, /已暂停于 S1/)
      assert.doesNotMatch(status.summary, /状态写盘失败/, '主动暂停不该被说成写盘失败')
      const schema = host.tools.get('flowgate_status').output.schema
      for (const key of ['pauseReason', 'persistError', 'persistProblem']) {
        assert.ok(schema.properties[key], 'schema 缺 ' + key)
        assert.equal(schema.required.includes(key), false, key + ' 应当可选：没有写盘失败时不该伪造一个空对象')
      }
      assert.equal(schema.properties.persistError.additionalProperties, false)
      // R14：恢复是用户的动作。Agent 手里那条工具必须失败，并且失败之前不能改动流程状态——
      // 半途停下（比如先解了暂停再报错）等于给了它一把真钥匙。
      await assert.rejects(cx.tool('flowgate_resume', {}), /恢复只能由用户在工作台门禁上点「恢复」/)
      assert.equal((await cx.tool('flowgate_status', {})).pauseReason, 'user', 'Agent 调 resume 不该改动流程状态')
      const view = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
      const pauseControl = view.actions.pauseControl
      assert.equal(pauseControl.action, 'resume')
      const resumed = await cx.request('/api/flowgate/action', { sessionId: sid, action: pauseControl.action, payload: pauseControl.payload })
      assert.equal(resumed.status, 200, JSON.stringify(resumed.body))
    })

    await checkAsync('W2b-0c-2 写盘失败直接 409，并且流程必须当场停下', async () => {
      withTestDatabase((db) => db.exec(
        "CREATE TRIGGER fail_w2b0c1_flow_write BEFORE INSERT ON flows BEGIN SELECT RAISE(ABORT, 'W2b-0c-1 写盘失败'); END",
      ))
      try {
        const saved = await cx.request('/api/flowgate/action', {
          sessionId: sid, action: 'setGateMode', payload: { mode: 'auto' },
        })
        // 0c-1 时这里返回 200（失败只记账）；0c-2 起写不进去就是 409 storage-failed。
        assert.equal(saved.status, 409, JSON.stringify(saved.body))
        assert.equal(saved.body.code, 'storage-failed')
        assert.match(saved.body.error, /切换门禁模式没有保存：W2b-0c-1 写盘失败/)
        // 暂停位也写不进去，但「停下」这件事必须在内存里成立，且文案要直说撑不过重启。
        assert.match(saved.body.error, /流程已在内存里暂停/)
        assert.match(saved.body.error, /重启 DSH 后这条流程会回到未暂停状态/)
      } finally {
        withTestDatabase((db) => db.exec('DROP TRIGGER fail_w2b0c1_flow_write'))
      }
      const status = await cx.tool('flowgate_status', {})
      assert.equal(status.pauseReason, 'storage', '写盘失败之后流程必须停着：' + JSON.stringify(status.pauseReason))
      assert.match(status.summary, /状态写盘失败，当前进度可能没存上/)
      // 这一笔的错误已经当场抛给调用方了，不该再往 status 上挂一份（挂上就成了永远读不完的旧账）。
      assert.equal(status.persistError, undefined, 'commitStrict 失败不写 persistError')
      assert.equal(flow.persistError, null)
      // 恢复之后写盘又能成功，账要清干净。恢复是用户的动作：走工作台那条带 expected 的路。
      const pauseControl = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body.actions.pauseControl
      assert.equal(pauseControl.action, 'resume')
      const resumed = await cx.request('/api/flowgate/action', { sessionId: sid, action: pauseControl.action, payload: pauseControl.payload })
      assert.equal(resumed.status, 200, JSON.stringify(resumed.body))
      const clean = await cx.tool('flowgate_status', {})
      assert.equal(clean.pauseReason, undefined, '恢复之后不该还留着上次的暂停原因')
      assert.doesNotMatch(clean.summary, /状态写盘失败/)
      assert.equal(flow.pauseReason, null)
    })

    await checkAsync('W2b-0c-1 存储失败导致的暂停：文案先说存储，不说「恢复后先做」', async () => {
      // 直接把暂停位按存储原因写进流程，模拟 0c-2 之后「失败即暂停」的现场。
      const pausedAt = new Date().toISOString()
      const applied = commitFlowChange(flow, (next, record) => {
        next.pausedAt = pausedAt
        next.pauseReason = 'storage'
        next.resumeHint = '核对开发摘要'
        record({ event: 'flow.paused', detail: { stage: next.stage, round: 1, pausedAt, resumeHint: '核对开发摘要', reason: 'storage' } })
      })
      assert.equal(applied.ok, true, JSON.stringify(applied))
      const status = await cx.tool('flowgate_status', {})
      assert.equal(status.pauseReason, 'storage')
      assert.match(status.summary, /状态写盘失败，当前进度可能没存上/)
      assert.match(status.summary, /先确认存储可用/)
      const view = (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
      assert.equal(view.pause.pauseReason, 'storage')
      const pauseControl = view.actions.pauseControl
      assert.equal(pauseControl.action, 'resume')
      const resumedReply = await cx.request('/api/flowgate/action', { sessionId: sid, action: pauseControl.action, payload: pauseControl.payload })
      assert.equal(resumedReply.status, 200, JSON.stringify(resumedReply.body))
      const resumed = await cx.tool('flowgate_status', {})
      assert.equal(resumed.pauseReason, undefined, '恢复之后不该还留着上次的暂停原因')
      assert.equal(flow.pauseReason, null)
    })
  } finally { rmSync(ws, { recursive: true, force: true }) }
}

{
  const root = mkdtempSync(join(tmpdir(), 'flowgate-hub-delete-'))
  const ws = join(root, 'workspace')
  mkdirSync(ws)
  const cx = makeHost(ws, 'hub-delete')
  const post = (route, body) => cx.request('/api/flowgate/hub/' + route, body)
  try {
    const workspaceId = (await registerHubWorkspace(cx, ws)).body.member.id
    await cx.tool('flowgate_start', { title: '要删掉的流程', preset: 'fast' })
    await cx.tool('flowgate_cancel', { reason: '腾出位置开第二条' })
    await cx.tool('flowgate_start', { title: '留在列表里的流程', preset: 'fast' })
    const listed = (await post('flows', { workspaceId })).body
    const doomed = listed.flows.find((flow) => flow.finished === true || flow.cancelled === true)
    const kept = listed.flows.find((flow) => flow.finished !== true && flow.cancelled !== true)
    assert.ok(doomed && kept, JSON.stringify(listed.flows))
    assert.equal(doomed.title, '要删掉的流程')

    await checkAsync('E1 进行中的流程不能删：拒绝并原地保留', async () => {
      const refused = await post('flow/delete', { workspaceId, flowId: kept.id })
      assert.equal(refused.status, 409)
      assert.equal(refused.body.code, 'hub-flow-running')
      assert.equal(refused.body.error, '这条流程还没结束，不能删除。')
      assert.equal((await post('flows', { workspaceId })).body.total, 2)
    })

    await checkAsync('E2 删除必须指名这个工作区里的流程', async () => {
      assert.equal((await post('flow/delete', { workspaceId })).status, 400)
      assert.equal((await post('flow/delete', { workspaceId, flowId: '' })).status, 400)
      const missing = await post('flow/delete', { workspaceId, flowId: 'f_not_exist' })
      assert.equal(missing.status, 404)
      assert.equal(missing.body.code, 'hub-flow-missing')
    })

    await checkAsync('E3 删掉终态流程后它的审计流水一并消失，别的流程原样', async () => {
      assert.ok(readEvents(ws).events.some((event) => event.flowId === doomed.id), '删之前这条流程有审计流水')
      const removed = await post('flow/delete', { workspaceId, flowId: doomed.id })
      assert.equal(removed.status, 200)
      assert.deepEqual(removed.body, { deleted: 1 })
      const after = (await post('flows', { workspaceId })).body
      assert.deepEqual(after.flows.map((flow) => flow.id), [kept.id])
      assert.equal(after.total, 1)
      assert.equal(readEvents(ws).events.filter((event) => event.flowId === doomed.id).length, 0, '审计流水一并删除')
      assert.ok(readEvents(ws).events.some((event) => event.flowId === kept.id), '别的流程的账不动')
      // 第二次点：快照已经不在磁盘上，报「找不到」而不是「已删除」。
      const again = await post('flow/delete', { workspaceId, flowId: doomed.id })
      assert.equal(again.status, 404)
    })
  } finally { rmSync(root, { recursive: true, force: true }) }
}

await checkAsync('FG-16 启动回执与状态摘要显示同一条完整候选命令', async () => {
  const ws = workspace('fg16-candidates')
  const sid = 'sess-fg16-candidates'
  const fixture = makeHost(ws, sid)
  const body = 'npm run lint && node ' + 'long'.repeat(35) + ' && npm test'
  const scripts = Object.fromEntries(Array.from({ length: 76 }, (_, i) => ['verify-' + i, 'node --version']))
  writeFileSync(join(ws, 'package.json'), JSON.stringify({ scripts: { check: body, ...scripts } }))
  const startArgs = { title: '核对候选命令' }
  const exec = (name, args) => ({ name, arguments: args, agent: { session: { header: { id: sid, cwd: ws } } } })
  const start = await fixture.tools.get('flowgate_start').execute(startArgs, exec('flowgate_start', startArgs))
  const status = await fixture.tools.get('flowgate_status').execute({}, exec('flowgate_status', {}))
  const lineOf = (text) => text.split('\n').find((line) => line.startsWith('- npm run check（'))
  const candidate = lineOf(start.message)
  assert.equal(candidate, '- npm run check（出处：package.json:scripts.check；脚本：npm run lint …（其余脚本省略，见出处））')
  assert.equal(lineOf(status.summary), candidate)
  assert.match(start.message, /完整 77 条见 flowgate_status 的 candidates 字段/)
  assert.equal(status.candidates.total, 77)
  assert.equal(status.candidates.items.length, 77)
  assert.deepEqual(status.candidates.items.at(-1), {
    command: 'npm run verify-75', from: 'package.json:scripts.verify-75', body: 'node --version',
  })
})

await checkAsync('FG-06 待冻结范围只标记核对到的新建脚本来源', async () => {
  const ws = g40Workspace('new-file-command-source')
  const sid = 'fg06-new-file-command-source'
  try {
    const cx = makeHost(ws, sid)
    await cx.tool('flowgate_start', { title: '新建脚本来源' })
    const script = 'scripts/verify-new.mjs'
    const command = 'node ' + script
    const declared = { command, from: 'new-file:' + script }
    const scope = {
      ...G40_SCOPE,
      files_expected_to_change: [script],
      commands: [command],
      command_sources: [declared],
      acceptance_criteria: [{ ...G40_SCOPE.acceptance_criteria[0], verification: {
        ...G40_SCOPE.acceptance_criteria[0].verification, commands: [command], files: [script],
      } }],
    }
    const pending = cx.tool('flowgate_doc', { html: '<p>需求</p>', scope })
    await tick()
    const state = async () => (await cx.request('/api/flowgate/state?sessionId=' + sid)).body
    assert.deepEqual((await state()).doc.newFileCommandSources, [declared])
    mkdirSync(join(ws, 'scripts'), { recursive: true })
    writeFileSync(join(ws, script), '')
    assert.deepEqual((await state()).doc.newFileCommandSources, [])
    await cx.request('/api/flowgate/action', { sessionId: sid, action: 'cancel', payload: {} })
    await keepAlive(pending)
  } finally { rmSync(ws, { recursive: true, force: true }) }
})

await checkAsync('FG-07 可直接用拒绝回执中的键申请 supplement 并在工作台批准', async () => {
  const ws = workspace('fg07-file-supplement')
  const sid = 'sess-fg07-file-supplement'
  const cx = makeHost(ws, sid)
  const file = 'src/auth/request-context.ts'
  const fileArgs = { file_path: join(ws, file), content: 'export const context = true' }
  const state = () => cx.request('/api/flowgate/state?sessionId=' + sid)
  const act = (action, payload) => cx.request('/api/flowgate/action', { sessionId: sid, action, payload })
  try {
    await cx.tool('flowgate_start', { title: 'FG-07 文件补录回执' })
    const doc = cx.tool('flowgate_doc', {
      restatement: '验证 S2 越界写的回执可直接用于文件补录',
      scope: {
        files_expected_to_change: ['src/auth/session.ts'],
        commands: [],
        acceptance_criteria: [{
          id: 'AC-1', when: '补入请求上下文', then: '可以人工核对导出值',
          verification: { method: 'manual', procedure: '新增 src/auth/request-context.ts 后核对导出值' },
        }],
      },
    })
    await tick()
    const approved = await act('doc', { decision: 'approve' })
    assert.equal(approved.status, 200, JSON.stringify(approved.body))
    assert.equal((await doc).decision, 'approve')

    const key = selectionKeyFromDenial(await cx.guard('write', fileArgs))
    const status = await cx.tool('flowgate_status', {})
    assert.deepEqual(status.pendingFiles.map(({ path, selectionKey }) => ({ path, selectionKey })), [{ path: file, selectionKey: key }])
    const result = await cx.tool('flowgate_files', { action: 'supplement', files: [key], acceptance: ['AC-1'] })
    assert.equal(result.changed, true, JSON.stringify(result))
    assert.equal(result.awaiting, 'user')
    assert.deepEqual(result.requested, [file])
    const entry = (await state()).body.pendingFiles.find(({ path }) => path === file)
    assert.equal(entry?.selectionKey, key)
    assert.deepEqual(entry.request?.acceptance, [{ file, acs: ['AC-1'] }])
    assert.equal((await cx.guard('write', fileArgs)).kind, 'deny')

    const supplemented = await act('supplement-scope', { files: [key] })
    assert.equal(supplemented.status, 200, JSON.stringify(supplemented.body))
    assert.equal((await cx.guard('write', fileArgs)).kind, 'allow')
  } finally {
    host.activate()
  }
})

console.log('\n全部通过：' + passed.length + ' 项')
