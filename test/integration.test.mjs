import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { clientFactoryRevision } from '../lib/runtime.js'
import { readEvents } from '../lib/store.js'
import { readSnapshots } from '../lib/snapshot.js'
import { join } from 'node:path'

// 假宿主：只实现 flowgate 用到的 ctx 能力（inject/effect/on/get/tools/connection/workingDirectory），
// 让真实的 apply() 跑起来，从而验证注册、守卫、路由与门禁全链路。
const CWD = mkdtempSync(join(tmpdir(), 'flowgate-integration-'))
process.once('exit', () => rmSync(CWD, { recursive: true, force: true }))
console.log('FLOWGATE_INTEGRATION_FIXTURE ' + CWD)
mkdirSync(join(CWD, 'src', 'auth'), { recursive: true })
writeFileSync(join(CWD, 'src', 'auth', 'session.ts'), 'fixture source\n')
const PREVIOUS_HUB_HOME = process.env.DSH_FLOWGATE_HOME
process.env.DSH_FLOWGATE_HOME = join(CWD, 'hub-home')

const SESSION = 'sess-main'
const SHELL_OUT = ' M src/auth/session.ts\n---numstat---\n3\t1\tsrc/auth/session.ts\n'

// 与真实夹具源码对应，避免证据契约把旧用例的阻塞发现逐条丢弃。
const reviewFinding = (severity, summary) => ({
  file: 'src/auth/session.ts', line: 1, severity, ac: 'AC-1', kind: 'defect',
  evidence: 'fixture', summary,
  repro: { when: '调用 session 的刷新分支', expected: '处理并发刷新', actual: '缺少并发处理' },
  ...(severity === 'MINOR' ? {} : { counter: { attempt: '检查是否已有处理并发刷新的路径', survived: true } }),
})

function makeHost() {
  const tools = new Map()
  const routes = new Map()
  const listeners = new Map()
  const guards = []
  const sessions = new Map([SESSION, 'sess-other'].map((id) => [id, { header: { id, cwd: CWD, delegationDepth: 0 } }]))
  const agents = new Map()
  // 假子代理：捕获 spawn 请求，立即返回一份结构化报告。
  const spawns = []
  const subagents = {
    getProvider(name) { return name === 'spawn' ? { prepareContinuable() {} } : undefined },
    async startActivation(request) {
      const entry = { provider: request.provider, request, released: false }
      spawns.push(entry)
      sessions.set(request.childId, { header: { id: request.childId, cwd: CWD, delegationDepth: request.parent.session.header.delegationDepth + 1, origin: 'subagent', parentSession: request.parent.session.header.id } })
      const write = execFor(request.childId, 'ops_write_file', { path: 'src/auth/session.ts' })
      assert.ok(guards.some((guard) => guard(write)), '启动返回前真实 childId 已受最终守卫保护')
      const sdk = {
        read: async ({ file_path }) => {
          const read = execFor(request.childId, 'read', { file_path })
          assert.ok(guards.every((guard) => !guard(read)), '默认读取工具须获只读守卫授权')
          return { lines: [{ number: 1, text: readFileSync(join(CWD, file_path), 'utf8').trim() }] }
        },
      }
      assert.equal(sdk.ops_read_files, undefined, '初始 SDK 不预加载 ops_read_files')
      const checkedFiles = request.prompt[0].text.includes('checkedFiles') ? ['src/auth/session.ts'] : []
      const readContent = checkedFiles.length ? (await sdk.read({ file_path: checkedFiles[0] })).lines[0].text : null
      return {
        childId: request.childId,
        name: 'child-' + spawns.length,
        messageId: 'message-' + spawns.length,
        result: Promise.resolve({
          stopReason: 'completed',
          output: [{
            type: 'text',
            text: JSON.stringify({
              verdict: 'advisory',
              suggestUpgrade: false,
              ...(checkedFiles.length ? { checkedFiles, readEvidence: [
                { file: checkedFiles[0], firstLine: readContent, lastLine: readContent },
              ] } : {}),
              findings: [reviewFinding('MINOR', '缺少失败路径的注释')],
            }),
          }],
        }),
        dispose: async () => {
          assert.ok(guards.some((guard) => guard(write)), '释放过程中仍保留最终守卫')
          entry.released = true
        },
      }
    },
  }
  const host = { tools, routes, listeners, spawns, guards, sessions, agents }
  const ctx = {
    inject(_deps, cb) { cb(ctx) },
    effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {} },
    on(event, handler) { listeners.set(event, handler); return () => {} },
    get(name) {
      if (name === 'sessions') return { get: (id) => sessions.get(id) }
      if (name === 'agents') return { get: (id) => agents.get(id) }
      if (name === 'subagents') return subagents
      if (name === 'shell') {
      return {
        resolve: (request) => ({ ...request, resolved: true }),
        run: async (spec) => ({
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          timeoutMs: spec.timeoutMs ?? 0,
          stdout: { text: SHELL_OUT, truncated: false },
          stderr: { text: '', truncated: false },
        }),
      }
    }
      return undefined
    },
    tools: {
      register(def) { tools.set(def.name, def); return () => {} },
      get(name) { return tools.get(name) },
      guard(check) { guards.push(check); return () => { guards.splice(guards.indexOf(check), 1) } },
    },
    connection: { fetch: { register(spec) { routes.set(spec.path, spec); return () => {} } } },
    workingDirectory: { ensure: async () => CWD },
  }
  host.ctx = ctx
  return host
}

const host = makeHost()
const mod = await import('../lib/index.js')
mod.apply(host.ctx)

const execFor = (sessionId, name, args) => {
  let session = host.sessions.get(sessionId) ?? host.agents.get(sessionId)?.session
  if (!session) {
    session = { header: { id: sessionId, cwd: CWD, delegationDepth: 0 } }
    host.sessions.set(sessionId, session)
  }
  return { name, arguments: args, signal: undefined, agent: { session } }
}

const actionRouteRef = () => host.routes.get('/api/flowgate/action')
// 本文件的用例验证「每一步都停下来等确认」的手动门禁语义：门禁模式默认随档位
// （fast 档是自动通过），启动后显式切成每步确认。自动通过的行为在 test/gatemode.test.mjs 里覆盖。
// flowgate_doc 必须交代追问结果；这套用例验的是流程串联，追问内容给一份默认清单。
const DEFAULT_GRILL = {
  decisions: [{ question: '这次要改到什么程度？', answer: '把追问纪律写进工具文案与提交校验' }],
  assumptions: [],
  open_questions: [],
}
const withGrill = (name, args) => (name === 'flowgate_doc' ? { ...DEFAULT_GRILL, ...args } : args)

// G35 第四层：交件工具立即返回 submitted，等签收由 flowgate_wait 承担。
// 本文件的用例几乎都在验「交件后等门禁」的整段行为，夹具替它们补上这一步；
// 拆分本身（交件不等、wait 才中断）在 test/host.test.mjs 的专项用例里单独断言。
const SUBMIT_TOOLS = new Set(['flowgate_doc', 'flowgate_gate', 'flowgate_review', 'flowgate_test'])
const chainWait = (name, result, sessionId) => {
  if (!SUBMIT_TOOLS.has(name) || result?.decision !== 'submitted') return Promise.resolve(result)
  const definition = host.tools.get('flowgate_wait')
  assert.ok(definition, '工具未注册：flowgate_wait')
  const waitArgs = result.gateId ? { gateId: result.gateId } : {}
  return definition.execute(waitArgs, execFor(sessionId, 'flowgate_wait', waitArgs))
}

// G69：同一片目录同一时刻只允许一条活流程。本文件所有用例都把 CWD 当成同一个工作区，
// 各自验的又是不同链路（C2 文档形态、C3 增量补录、证据闭环、N16 回退……），互不相干。
// 所以每段开始前先让出上一段留下的活流程——放弃是用户的正常出口，也确实把目录还了回来。
// 不自动塞进 call()：主流程那一条要一路走到结项，被顺手取消就再也验不了后面的链路。
const releaseWorkspace = async (keep) => {
  for (const flow of mod.currentService().flows.values()) {
    if (flow.finished || flow.cancelled || flow.sessionId === keep) continue
    const released = await post({ sessionId: flow.sessionId, action: 'cancel', payload: {} })
    assert.equal(released.status, 200, '让出工作区失败：' + JSON.stringify(released.data))
  }
}
const call = async (name, args, sessionId = SESSION) => {
  const prepared = withGrill(name, args)
  const value = await chainWait(name, await host.tools.get(name).execute(prepared, execFor(sessionId, name, prepared)), sessionId)
  if (name === 'flowgate_start') {
    const res = await actionRouteRef().fetch(new Request('http://host/api/flowgate/action', {
      method: 'POST', body: JSON.stringify({ sessionId, action: 'setGateMode', payload: { mode: 'manual' } }),
    }))
    assert.equal(res.status, 200)
  }
  return value
}

const guard = async (name, args, sessionId = SESSION) => {
  const handler = host.listeners.get('tools/pre-execute')
  assert.ok(handler, 'pre-execute 守卫必须注册')
  const exec = execFor(sessionId, name, args)
  const before = await handler(exec, async () => ({ kind: 'allow' }))
  if (before.kind === 'deny') return before
  for (const check of host.guards) {
    const reason = check(exec)
    if (reason) return { kind: 'deny', reason }
  }
  return before
}

const stateRoute = host.routes.get('/api/flowgate/state')
const actionRoute = host.routes.get('/api/flowgate/action')

const getState = async (sessionId = SESSION) => {
  const res = await stateRoute.fetch({ url: 'http://host/api/flowgate/state?sessionId=' + encodeURIComponent(sessionId) })
  assert.equal(res.status, 200)
  return res.json()
}

const postHubApi = async (route, body) => {
  const res = await host.routes.get('/api/flowgate/hub/' + route).fetch({ json: async () => body })
  return { status: res.status, data: await res.json() }
}

const post = async (body) => {
  const res = await actionRoute.fetch({ json: async () => body })
  return { status: res.status, data: await res.json() }
}

// 挂起的工具不能真的卡死测试：等它注册进 waiters 再唤醒，超时就失败。
const tick = () => new Promise((r) => setTimeout(r, 30))
const within = (promise, label) => Promise.race([
  promise,
  new Promise((_r, rej) => setTimeout(() => rej(new Error('超时未返回：' + label)), 4000)),
])

let passed = 0
const check = async (name, fn) => {
  await fn()
  passed += 1
  console.log('ok   ' + name)
}

await check('apply 注册 18 个工具与 10 条路由', () => {
  assert.deepEqual([...host.tools.keys()].sort(), [
    'flowgate_allow_tool', 'flowgate_ask', 'flowgate_cancel', 'flowgate_cleanup', 'flowgate_commands', 'flowgate_doc', 'flowgate_evidence', 'flowgate_gate', 'flowgate_pause', 'flowgate_resume', 'flowgate_review',
    'flowgate_review_run', 'flowgate_start', 'flowgate_status', 'flowgate_supplement', 'flowgate_test', 'flowgate_test_run',
    'flowgate_wait',
  ])
  assert.ok(host.routes.has('/api/flowgate/state'))
  assert.ok(host.routes.has('/api/flowgate/action'))
  assert.equal(host.routes.has('/api/flowgate/hub'), false)
  assert.ok(host.routes.has('/api/flowgate/hub/members'))
  assert.ok(host.routes.has('/api/flowgate/hub/add'))
  assert.ok(host.routes.has('/api/flowgate/hub/remove'))
  assert.ok(host.routes.has('/api/flowgate/hub/flows'))
  assert.ok(host.routes.has('/api/flowgate/hub/rules'))
  assert.ok(host.routes.has('/api/flowgate/hub/prepare'))
  assert.ok(host.routes.has('/api/flowgate/hub/flow/delete'))
  assert.ok(host.routes.has('/api/flowgate/hub/flow/output'))
  // state 是 GET，其余都是 POST —— 工作台读名单、添加、移除、按工作区 ID 拉快照、删一条流程、读一条命令的原始输出。
  assert.deepEqual([...host.routes.values()].map((r) => r.methods.join(',')).sort(), ['GET', 'POST', 'POST', 'POST', 'POST', 'POST', 'POST', 'POST', 'POST', 'POST'])
})

await check('未启动时 status 给出引导', async () => {
  const value = await call('flowgate_status', {})
  assert.equal(value.active, false)
  assert.match(value.summary, /flowgate_start/)
})

await check('未启动时 S1 之外的写操作不被守卫拦截（无流程即不管）', async () => {
  const d = await guard('write', { file_path: 'src/anything.ts' })
  assert.equal(d.kind, 'allow')
})

let workspaceId

await check('Hub 无流程时保存规则，不建立流程或 scope 授权', async () => {
  const initial = await postHubApi('members', {})
  assert.equal(initial.status, 200)
  assert.deepEqual(initial.data.members, [])
  assert.equal(typeof initial.data.revision, 'string')
  const added = await postHubApi('add', { path: CWD, revision: initial.data.revision })
  assert.equal(added.status, 200)
  assert.equal(typeof added.data.revision, 'string')
  assert.notEqual(added.data.revision, initial.data.revision)
  workspaceId = added.data.member.id
  assert.equal(typeof workspaceId, 'string')
  assert.ok(workspaceId)
  const repeated = await postHubApi('add', { path: CWD, revision: added.data.revision })
  assert.equal(repeated.status, 200)
  assert.equal(repeated.data.member.id, workspaceId)
  assert.equal(repeated.data.revision, added.data.revision)
  assert.equal(added.data.member.flowCount, 0)
  assert.equal(Object.hasOwn(added.data.member, 'flows'), false)
  const defaults = (await postHubApi('rules', { workspaceId })).data.rules.stages
  const ids = { S1: 'clarify-goal', S2: 'scope-only', S3: 'correctness', S4: 'smoke' }
  const stages = Object.fromEntries(Object.entries(ids).map(([stage, id]) => [stage, {
    ids: null, custom: [], edits: [{ ...defaults[stage].builtin.find((item) => item.id === id), points: ['集成工作区规则 ' + stage] }],
  }]))
  stages.S2.ids = ['scope-only', 'integration-rule']
  stages.S2.custom = [{ id: 'integration-rule', name: '集成规则', points: ['输出结构化日志'] }]
  const saved = await postHubApi('rules', { workspaceId, stages })
  assert.equal(saved.status, 200)
  assert.deepEqual(saved.data.rules.ids, ['scope-only', 'integration-rule'])
  assert.equal((await getState()).active, false)
  const config = JSON.parse(readFileSync(join(CWD, '.dsh-flowgate', 'config.json'), 'utf8'))
  // gateWaitMinutes 是工作区级的门禁等待上限：保存规则时一并写回，不额外建文件。
  assert.deepEqual(Object.keys(config).sort(), ['gateWaitMinutes', 'stages', 'updatedAt', 'version'])
  assert.equal(config.gateWaitMinutes, 10)
  assert.ok(Object.values(saved.data.rules.stages).every((value) => value.configured))
  assert.deepEqual(config.stages, stages)
  assert.equal(existsSync(join(CWD, '.dsh-flowgate', 'scope.json')), false)
})

const REQUIREMENT_BRIEF = '  原文需求 src/auth/session.ts\n约束 123 保持完整。  '

await check('prepare 在没有模型能力时降级，不启动流程也不改变配置', async () => {
  const file = join(CWD, '.dsh-flowgate', 'config.json')
  const before = readFileSync(file, 'utf8')
  for (const target of [{ workspaceId }, { sessionId: SESSION }]) {
    const prepared = await postHubApi('prepare', { ...target, brief: REQUIREMENT_BRIEF })
    assert.equal(prepared.status, 200)
    assert.equal(prepared.data.status, 'fallback')
    assert.equal(prepared.data.title, '原文需求 src/auth/session.ts')
    assert.equal('summary' in prepared.data, false, 'prepare 只返回标题，不再返回整理稿')
  }
  assert.equal((await getState()).active, false)
  assert.equal(readFileSync(file, 'utf8'), before)
  assert.equal(existsSync(join(CWD, '.dsh-flowgate', 'scope.json')), false)
})

await check('flowgate_start 启动流程并进入 S1', async () => {
  const value = await call('flowgate_start', { brief: REQUIREMENT_BRIEF })
  assert.equal(value.stage, 'S1')
  const view = await getState()
  assert.equal(view.active, true)
  assert.equal(view.stage, 'S1')
  assert.equal(view.preset, 'fast')
  assert.equal(view.ruleSource, 'workspace')
  assert.deepEqual(view.ruleIds, ['scope-only', 'integration-rule'])
  assert.equal(view.brief, REQUIREMENT_BRIEF)
  assert.equal(view.summary, undefined, '状态里不再带整理稿，需求依据只有原文')
  for (const stage of ['S1', 'S2', 'S3', 'S4']) assert.equal(view.stageConfigs[stage].source, 'workspace')
  assert.match((await call('flowgate_status', {})).summary, /集成工作区规则 S1/)
})

await check('流程归属按会话判定：邻居只作只读提示，且同目录只许一条活流程（G69）', async () => {
  const sibling = await getState('sess-other')
  assert.equal(sibling.active, false)
  // 判据是会话：别人在跑不代表「你现在处于 S1」，界面不能拿它渲染阶段与按钮。
  assert.equal(sibling.workspace.active, false)
  assert.equal(sibling.workspace.flow, null)
  assert.equal(sibling.workspace.neighbors.length, 1)
  assert.equal(sibling.workspace.neighbors[0].sessionId, SESSION)
  assert.equal(sibling.workspace.neighbors[0].stage, 'S1')
  assert.equal(sibling.workspace.neighbors[0].stageIndex, 0)
  // 位置关系必须念出来：同目录 / 上级 / 子目录，下一步该做什么完全不同。
  assert.equal(sibling.workspace.neighbors[0].relation, 'same')
  // 同一会话重复启动仍然被拒：那会把上一条顶掉。
  await assert.rejects(call('flowgate_start', {}), /当前会话已经有一条进行中的流程/)
  const rejected = await post({ sessionId: SESSION, action: 'start', payload: {} })
  assert.equal(rejected.status, 409)
  assert.equal(rejected.data.code, 'session-busy', '两种拒绝必须是两个码，界面才能分诊')
  assert.match(rejected.data.error, /先结束或放弃/)
  // 同一片目录另开一个会话不再是「正常用法」：两条流程各有清单，同时改同一片文件之后
  // 「这次批准了什么」就没有唯一答案。被拒的一方拿到结构化 blockedBy，界面据此说清是谁在跑。
  const busy = await post({ sessionId: 'sess-other', action: 'start', payload: { title: '同目录第二条' } })
  assert.equal(busy.status, 409)
  assert.equal(busy.data.code, 'workspace-busy')
  assert.match(busy.data.error, /这片目录上已经有一条进行中的流程/)
  assert.equal(busy.data.blockedBy.sessionId, SESSION)
  assert.equal(busy.data.blockedBy.relation, 'same')
  assert.equal((await getState('sess-other')).active, false)
  assert.equal((await getState()).workspace.flow.sessionId, SESSION)
})

await check('S1 阶段的写操作被拒绝', async () => {
  const d = await guard('write', { file_path: 'src/auth/session.ts' })
  assert.equal(d.kind, 'deny')
  assert.match(d.reason, /S1/)
  assert.match(d.reason, /批准并冻结 scope/)
})

await check('S1 的变更性 shell 被拒绝，只读 shell 放行', async () => {
  const bad = await guard('bash', { command: 'rm -rf src' })
  assert.equal(bad.kind, 'deny')
  const ok = await guard('bash', { command: 'git diff' })
  assert.equal(ok.kind, 'allow')
})

// AC-4：评审 / 测试子代理的会话归到父流程，写工具在工具层被拒绝（不是靠提示词）。
await check('AC-4 子代理会话的写工具被工具层拒绝', async () => {
  const service = mod.currentService()
  assert.ok(service, 'apply() 之后必须能拿到当前服务')
  host.sessions.set('sess-review', { header: { id: 'sess-review', cwd: CWD, delegationDepth: 1, origin: 'subagent', parentSession: SESSION } })
  service.registerChild(SESSION, 'sess-review')
  try {
    for (const name of ['write', 'edit', 'str_replace_editor']) {
      const args = name === 'str_replace_editor' ? { path: 'src/auth/session.ts' } : { file_path: 'src/auth/session.ts' }
      const d = await guard(name, args, 'sess-review')
      assert.equal(d.kind, 'deny', name + ' 必须被拒绝')
      assert.match(d.reason, /只读/)
    }
    const shell = await guard('bash', { command: 'rm -rf src' }, 'sess-review')
    assert.equal(shell.kind, 'deny')
    // 只读 Git 放行：评审子代理要能自己看改了什么，否则只能按文件正文猜。
    for (const command of ['git diff', 'git status', 'git log --oneline -5', 'git diff --stat']) {
      assert.equal((await guard('bash', { command }, 'sess-review')).kind, 'allow', command + ' 应放行')
    }
    // 写 Git 与解释器内联仍然拒绝，放行范围只到只读子命令。
    for (const command of ['git push', 'git commit -am x', 'git checkout main', 'git diff | tee out.txt', 'node -e "x"']) {
      assert.equal((await guard('bash', { command }, 'sess-review')).kind, 'deny', command + ' 应拒绝')
    }
    const readShell = await guard('bash', { command: 'pwd' }, 'sess-review')
    assert.equal(readShell.kind, 'allow')
    const read = await guard('read', { file_path: 'src/auth/session.ts' }, 'sess-review')
    assert.equal(read.kind, 'allow')
  } finally {
    service.unregisterChild('sess-review')
  }
})

// D2：手工布尔标志不能替代实际 S4 的方向授权。完整授权路径另由子代理回归测试覆盖。
await check('D2 非 S4 的手工写权限标志仍拒绝变更性 shell', async () => {
  const service = mod.currentService()
  service.registerChild(SESSION, 'sess-test', { allowShellWrite: true })
  try {
    const shell = await guard('bash', { command: 'pnpm migrate && pnpm migrate:rollback' }, 'sess-test')
    assert.equal(shell.kind, 'deny', '只有实际 S4 的已授权方向才能放行变更性 shell')
    const write = await guard('write', { file_path: 'src/auth/session.ts' }, 'sess-test')
    assert.equal(write.kind, 'deny', '写权限例外不覆盖代码写工具')
  } finally {
    service.unregisterChild('sess-test')
  }
})

// 解绑只读权限后仍保留真实父链：普通流程后代也必须过 scope，不能靠解绑绕过。
await check('AC-4 子会话解绑后仍按真实父链所属流程判 scope', async () => {
  assert.equal(mod.currentService().childOwner.has('sess-review'), false)
  const d = await guard('write', { file_path: 'src/auth/session.ts' }, 'sess-review')
  assert.equal(d.kind, 'deny', '真实流程后代解绑后仍不能绕过 S1 的写限制')
  assert.match(d.reason, /S1|需求分析/)
})

await check('S1 同 cwd 独立顶层会话及其子代理放行', async () => {
  host.sessions.set('sess-independent', { header: { id: 'sess-independent', cwd: CWD, delegationDepth: 0 } })
  host.sessions.set('sess-independent-child', { header: { id: 'sess-independent-child', cwd: CWD, delegationDepth: 1, origin: 'subagent', parentSession: 'sess-independent' } })
  for (const id of ['sess-independent', 'sess-independent-child']) {
    assert.equal((await guard('write', { file_path: 'src/outside.ts' }, id)).kind, 'allow', id + ' 不属于流程，应放行')
    assert.equal((await guard('bash', { command: 'pnpm run independent' }, id)).kind, 'allow')
  }
})

const assertWorkbenchAnswer = async (stage, { multi_select = false, selected = ['返回 401'] } = {}) => {
  const question = '过期后是返回 401 还是静默续期？'
  const pending = within(call('flowgate_ask', {
    question,
    options: [
      { label: '返回 401', tradeoff: '客户端能明确提示重新登录', is_recommended: true },
      { label: '静默续期', tradeoff: '体验好但会掩盖会话失效' },
    ],
    multi_select,
  }), 'flowgate_ask ' + stage)
  await tick()
  const view = await getState()
  assert.equal(view.stage, stage)
  const card = view.grill.pending
  assert.equal(card.question, question)
  assert.equal(card.stage, stage)
  assert.equal(card.multiSelect, multi_select)
  assert.equal(card.options[0].label, '返回 401')
  assert.equal(card.options[0].is_recommended, true)
  assert.equal(view.waitingKind, 'answer')
  assert.equal(view.waiting, true)
  const res = await post({ sessionId: SESSION, action: 'answer', payload: { questionId: card.id, selected } })
  assert.equal(res.status, 200, JSON.stringify(res.data))
  assert.equal(res.data.stage, stage)
  assert.deepEqual(await pending, {
    answers: [{ id: card.id, question, selected, custom: '', by: 'user' }], waitReason: '',
  })
}

await check('S1 追问卡片挂起，用户点选项后工具返回答案', async () => {
  await assertWorkbenchAnswer('S1')
  assert.equal((await getState()).grill.pending, null)
})

await check('对齐确认门禁：批准后 scope 冻结并进入 S2', async () => {
  const pending = within(call('flowgate_doc', {
    html: '<!doctype html><html><body><h1>需求</h1></body></html>',
    recommendedPreset: 'fast',
    reason: '只改一个中间件，范围可控',
    // AC-4：三份清单齐备、open_questions 为空、decisions 有两条 —— 走完整条 start → ask → doc 路径。
    decisions: [
      { question: '过期后是返回 401 还是静默续期？', answer: '返回 401' },
      { question: '过期检测放在中间件还是网关？', answer: '放在中间件' },
    ],
    assumptions: ['客户端会自己跳转登录页'],
    open_questions: [],
    scope: {
      files_expected_to_change: ['src/auth/session.ts'],
      commands: [],
      features: [{ id: 'F-1', what: '会话过期检测', done_when: '过期后返回 401' }],
      out_of_scope_explicitly: ['OAuth 第三方登录'],
      acceptance_criteria: [{ id: 'AC-1', when: '会话超过 30 分钟未活动', then: '返回 401',
        verification: { method: 'manual', procedure: '用未活动超过 30 分钟的会话发送请求，核对响应状态码' } }],
    },
  }), 'flowgate_doc')
  await tick()
  const res = await post({ sessionId: SESSION, action: 'doc', payload: { decision: 'approve' } })
  assert.equal(res.status, 200)
  const value = await pending
  assert.equal(value.decision, 'approve')
  assert.equal(value.frozen, true)
  const view = await getState()
  assert.equal(view.stage, 'S2')
  assert.equal(view.scope.frozen, true)
  // AC-4：决策清单随文档落盘，批准后仍能从状态里查到「问了什么、定了什么」。
  assert.equal(view.doc.grill.decisions.length, 2)
  assert.equal(view.doc.grill.decisions[0].question, '过期后是返回 401 还是静默续期？')
  assert.equal(view.doc.grill.decisions[1].answer, '放在中间件')
  assert.deepEqual(view.doc.grill.assumptions, ['客户端会自己跳转登录页'])
  assert.deepEqual(view.doc.grill.openQuestions, [])
  assert.deepEqual(view.doc.grill.blockers, [])
  assert.deepEqual(view.scope.files, ['src/auth/session.ts'])
})

await check('S2 工作台可提交多选答案', async () => {
  await assertWorkbenchAnswer('S2', { multi_select: true, selected: ['返回 401', '静默续期'] })
  assert.equal((await getState()).grill.pending, null)
})

await check('S2 无关会话或父链查不到流程时放行，不污染所属流程台账', async () => {
  const service = mod.currentService()
  const flow = service.get(SESSION)
  const pending = structuredClone(flow.scopeCycle.pendingCommands)
  const activity = structuredClone([...service.activity])
  // R8：这一组是「归属能确认、只是不属于这条流程」——普通会话与父会话没有流程的子代理。
  // 它们本来就不受约束（G07），放行是正确结论，不是漏判。
  const unrelated = [
    ['sess-independent', { delegationDepth: 0 }],
    ['sess-independent-child', { delegationDepth: 1, origin: 'subagent', parentSession: 'sess-independent' }],
    ['sess-missing-chain', { delegationDepth: 2, origin: 'subagent', parentSession: 'sess-unloaded-parent' }],
  ]
  for (const [id, header] of unrelated) {
    host.sessions.set(id, { header: { id, cwd: CWD, ...header } })
    assert.equal((await guard('write', { file_path: 'src/outside.ts' }, id)).kind, 'allow', id + ' 不应借 cwd 归入流程')
    assert.equal((await guard('bash', { command: 'pnpm run ' + id }, id)).kind, 'allow', id + ' 命令应放行')
  }
  assert.deepEqual(flow.scopeCycle.pendingCommands, pending, '无关命令不能进入流程待补清单')
  assert.deepEqual([...service.activity], activity, '无关调用不能覆盖流程活动或新增活动记录')
})

await check('R8 自称子代理却凑不出父链的会话一律拒绝，不再当作没有父流程放行', async () => {
  // 这些 header 都声称自己是子代理（origin / parentSession / delegationDepth 至少给了一项），
  // 却凑不齐 origin=subagent + parentSession 非空 + delegationDepth 正整数。
  // 原来它们与普通会话同待遇：直接放行——于是少填一项就成了拿到全部权限的路径，
  // 比越界写省事得多，而账本上什么都看不出来（R8）。
  const service = mod.currentService()
  const flow = service.get(SESSION)
  const pending = structuredClone(flow.scopeCycle.pendingCommands)
  const activity = structuredClone([...service.activity])
  const unconfirmed = [
    ['sess-depth-zero', { delegationDepth: 0, origin: 'subagent', parentSession: SESSION }],
    ['sess-depth-negative', { delegationDepth: -1, origin: 'subagent', parentSession: SESSION }],
    ['sess-depth-fraction', { delegationDepth: 0.5, origin: 'subagent', parentSession: SESSION }],
    ['sess-depth-string', { delegationDepth: '1', origin: 'subagent', parentSession: SESSION }],
    ['sess-depth-unsafe', { delegationDepth: Number.MAX_SAFE_INTEGER + 1, origin: 'subagent', parentSession: SESSION }],
    ['sess-wrong-origin', { delegationDepth: 1, origin: 'user', parentSession: SESSION }],
    ['sess-no-parent', { delegationDepth: 1, origin: 'subagent', parentSession: '' }],
    ['sess-orphan-depth', { delegationDepth: 3 }],
  ]
  for (const [id, header] of unconfirmed) {
    host.sessions.set(id, { header: { id, cwd: CWD, ...header } })
    const denied = await guard('write', { file_path: 'src/outside.ts' }, id)
    assert.equal(denied.kind, 'deny', id + ' 归属不明不能放行')
    assert.match(denied.reason, /无法确认这个会话属于哪条流程/, id)
    assert.match(denied.reason, /origin \/ parentSession \/ delegationDepth/, id + ' 文案要说清缺哪三项')
    assert.equal((await guard('bash', { command: 'pnpm run ' + id }, id)).kind, 'deny', id + ' 命令同样拒绝')
  }
  assert.deepEqual(flow.scopeCycle.pendingCommands, pending, '被拒命令不进待补清单：它们没有一次真实授权作依据')
  assert.deepEqual([...service.activity], activity, '拒绝也不能污染流程活动')
})

await check('S2 未登记真实后代沿 sessions 与 agents 父链拒绝越界并记录所属流程', async () => {
  const service = mod.currentService()
  const flow = service.get(SESSION)
  host.agents.set('sess-agent-parent', { session: { header: { id: 'sess-agent-parent', cwd: CWD, delegationDepth: 1, origin: 'subagent', parentSession: SESSION } } })
  host.sessions.set('sess-grandchild', { header: { id: 'sess-grandchild', cwd: CWD, delegationDepth: 2, origin: 'subagent', parentSession: 'sess-agent-parent' } })
  for (const id of ['sess-review', 'sess-grandchild']) {
    assert.equal(service.childOwner.has(id), false, '用例必须走未登记会话父链')
    const denied = await guard('write', { file_path: 'src/outside.ts' }, id)
    assert.equal(denied.kind, 'deny')
    assert.match(denied.reason, /不在冻结 scope 内/)
    const command = 'pnpm run blocked-' + id
    assert.equal((await guard('bash', { command }, id)).kind, 'deny')
    assert.ok(flow.scopeCycle.pendingCommands.some((entry) => entry.command === command && entry.stage === 'S2'), '后代命令应写入所属流程的待补清单')
    assert.equal(service.activity.get(SESSION)?.tool, 'bash')
    assert.equal(service.activity.has(id), false, '活动应记在流程所有者而非子会话')
    assert.equal(service.get(id), null, '后代不应另建流程')
    host.listeners.get('agent/status')({ status: 'idle', agent: execFor(id, 'bash', { command }).agent })
    assert.equal(service.activity.has(SESSION), false, '后代空闲应清除所属流程活动')
  }
  const declined = await post({ sessionId: SESSION, action: 'declineScopeCommands', payload: {} })
  assert.equal(declined.status, 200, '后续门禁前通过真实用户动作处理本例产生的待补命令')
  assert.deepEqual(flow.scopeCycle.pendingCommands, [])
})

await check('S2 放行 scope 内的写操作', async () => {
  const d = await guard('write', { file_path: 'src/auth/session.ts' })
  assert.equal(d.kind, 'allow')
  const e = await guard('edit', { file_path: 'src/auth/session.ts' })
  assert.equal(e.kind, 'allow')
})

await check('S2 越界写被拒绝并给出回退指引', async () => {
  const d = await guard('write', { file_path: 'src/api/middleware.ts' })
  assert.equal(d.kind, 'deny')
  assert.match(d.reason, /不在冻结 scope 内/)
  assert.match(d.reason, /src\/auth\/session\.ts/)
  assert.match(d.reason, /处理「待补文件」/)
  assert.match(d.reason, /点「补进 scope」/)
  assert.match(d.reason, /删改现有条款.*回到需求分析调整 scope/)
})

// P0-2：数据目录由插件自己维护。以前是无条件放行，等于让 Agent 改自己的 scope 与状态快照。
// AC-7 / AC-10：命令授权必须绑住执行目录。审计流水与待补队列都要留下「在哪个目录跑的」，
// 用户点「补进清单」时也要把那个目录一起带进去——否则补进去的条目只认流程根，
// 同一条命令换个目录照样跑不了，用户还得再被拒一次。
await check('AC-7 审计流水与待补队列都记下执行目录', async () => {
  const sub = join(CWD, 'packages', 'web')
  mkdirSync(sub, { recursive: true })
  const header = host.sessions.get(SESSION).header
  const original = header.cwd
  const command = 'pnpm run denied-in-subdir'
  let denied
  try {
    header.cwd = sub
    denied = await guard('bash', { command })
  } finally {
    header.cwd = original
  }
  assert.equal(denied.kind, 'deny')
  const flow = mod.currentService().get(SESSION)
  const queued = flow.scopeCycle.pendingCommands.find((entry) => entry.command === command)
  assert.ok(queued, '被拒命令必须进待补队列')
  assert.equal(queued.dir, 'packages/web', '待补队列要记下被拒时的执行目录')
  assert.equal(queued.cwd, sub)
  const events = readEvents(CWD).events
  const audit = events.filter((item) => item.type === 'shell.denied' && item.detail?.command === command)
  assert.ok(audit.length, '判定必须进审计流水')
  assert.equal(audit.at(-1).detail.dir, 'packages/web', '审计要记下执行目录')
  assert.equal(audit.at(-1).detail.cwd, sub)
  assert.equal(audit.at(-1).detail.outcome, 'denied')
})

await check('AC-10 补进清单时自动带上被拒时的目录后缀', async () => {
  const command = 'pnpm run denied-in-subdir'
  const supplemented = await post({ sessionId: SESSION, action: 'reopenScopeForCommands', payload: {} })
  assert.equal(supplemented.status, 200, JSON.stringify(supplemented.data))
  const view = await getState()
  assert.equal(view.stage, 'S1', '补命令要退回需求分析重新批准 scope')
  assert.deepEqual(view.doc.pendingScope.commands, [command + ' [packages/web]'], '补进去的条目必须带目录后缀')
  // G41：补进来的命令要有人作证。把它的原文（含目录后缀）写进 AC 的 verification.commands，
  // 说明它证明哪一条；没人作证的补录命令会让这份 scope 拒绝冻结。
  const pendingScope = mod.currentService().get(SESSION).scopeCycle.draft
  const attested = pendingScope.acceptance_criteria[0]
  attested.verification = {
    method: 'integration',
    procedure: '在集成测试里按清单执行这条命令并断言退出码为 0',
    commands: [command + ' [packages/web]'],
  }
  // 重新批准后冻结的 scope 也要是带后缀的那一条：清单与执行目录一起被批准。
  const reapproved = await post({ sessionId: SESSION, action: 'doc', payload: { decision: 'approve', acceptScopeRisks: true } })
  assert.equal(reapproved.status, 200, JSON.stringify(reapproved.data))
  const after = await getState()
  assert.equal(after.stage, 'S2')
  assert.deepEqual(after.scope.commands, [command + ' [packages/web]'])
})

// AC-7 的第二个入口：`ops_bash({ command, workdir })` 里的 workdir 才是真正决定跑哪个程序的东西。
// 会话 header.cwd 留在流程根，光看它就等于把目录绑定交回给调用方——本轮要修的问题会从这里原样漏回来。
await check('AC-7 命令带 workdir 时按 workdir 判定，审计与待补队列都记子目录', async () => {
  const command = 'pnpm run denied-via-workdir'
  const denied = await guard('bash', { command, workdir: 'packages/web' })
  assert.equal(denied.kind, 'deny', '清单条目只批准在流程根执行，workdir 换到子目录必须被拒')
  const flow = mod.currentService().get(SESSION)
  const queued = flow.scopeCycle.pendingCommands.find((entry) => entry.command === command)
  assert.ok(queued, '被拒命令必须进待补队列')
  assert.equal(queued.dir, 'packages/web', '待补队列要记下 workdir 决定的执行目录')
  assert.equal(queued.cwd, join(CWD, 'packages', 'web'))
  // 同一条命令不带 workdir 就是流程根：审计里的 dir 要跟着变，不能一律记成流程根。
  assert.equal((await guard('bash', { command })).kind, 'deny')
  const events = readEvents(CWD).events
  const audit = events.filter((item) => item.type === 'shell.denied' && item.detail?.command === command)
  assert.equal(audit.length, 2, '两次判定都要进审计流水')
  assert.equal(audit.at(-2).detail.dir, 'packages/web', '带 workdir 时审计要记子目录')
  assert.equal(audit.at(-1).detail.dir, '.', '不带 workdir 时审计要记流程根')
  assert.equal(audit.at(-2).detail.cwd, join(CWD, 'packages', 'web'))
  assert.equal(audit.at(-1).detail.cwd, CWD)
  const declined = await post({ sessionId: SESSION, action: 'declineScopeCommands', payload: {} })
  assert.equal(declined.status, 200, '清理本例产生的待补命令')
  assert.deepEqual(flow.scopeCycle.pendingCommands, [])
})

await check('AC-7 空命令拒绝有审计且不进入待补队列', async () => {
  const flow = mod.currentService().get(SESSION)
  const count = flow.scopeCycle.pendingCommands.length
  assert.equal((await guard('bash', { command: '   ', workdir: 'packages/web' })).kind, 'deny')
  assert.equal(flow.scopeCycle.pendingCommands.length, count)
  const event = flow.events.at(-1)
  assert.equal(event.type, 'shell.denied')
  assert.equal(event.detail.outcome, 'empty')
  assert.equal(event.detail.dir, 'packages/web')
  assert.equal(event.detail.cwd, join(CWD, 'packages', 'web'))
})

// 审计流水只记「放行 / 拒绝」回答不了两个问题：它当时有多少权限、最后跑成没跑成。
// 权限模式、退出码、提权申请各记一条独立事件——合进 shell.allowed 会让「判定」与「结果」混成一条。
await check('审计流水记录权限模式、退出码与提权申请', async () => {
  const events = () => readEvents(CWD).events
  const since = (start) => events().slice(start)

  // 判定事件：取不到宿主沙箱策略时写 unknown，而不是省略这个字段。
  // 省略会让「这条事件没有权限信息」和「老版本写的事件」长得一样。
  let start = events().length
  assert.equal((await guard('ops_bash', { command: 'pwd' })).kind, 'allow')
  const judged = since(start).filter((item) => item.type === 'shell.allowed').at(-1)
  assert.equal(judged.detail.mode, 'unknown')

  // 结果事件：判定放行之后，退出码由 tools/result 单独记一条。
  const resultListener = host.listeners.get('tools/result')
  assert.ok(resultListener, 'tools/result 必须注册')
  start = events().length
  resultListener(execFor(SESSION, 'ops_bash', { command: 'pwd' }), {
    isError: false, value: { exitCode: 3, signal: null, timedOut: false }, content: [],
  })
  const result = since(start).find((item) => item.type === 'shell.result')
  assert.ok(result, '执行结果必须留一条独立事件')
  assert.equal(result.detail.command, 'pwd')
  assert.equal(result.detail.exitCode, 3, '退出码是区分「跑成功」与「跑失败」的唯一硬证据')
  assert.equal(result.detail.mode, 'unknown')
  // 拿不到退出码（后台任务、宿主未提供）时写 null：省略会被读成成功。
  start = events().length
  resultListener(execFor(SESSION, 'ops_bash', { command: 'npm test' }), {
    isError: false, value: { kind: 'background', jobId: 'bash-1' }, content: [],
  })
  const background = since(start).find((item) => item.type === 'shell.result')
  assert.equal(background.detail.exitCode, null)
  assert.equal(background.detail.background, true)

  // 提权申请：模型带上 sandbox_permissions 重试的那一刻就留痕，与判定结果无关。
  start = events().length
  await guard('ops_bash', { command: 'pwd', sandbox_permissions: 'danger-full-access', justification: '需要写 dist' })
  const applied = since(start).find((item) => item.type === 'sandbox.escalated')
  assert.ok(applied, '提权申请必须留一条独立事件')
  assert.equal(applied.detail.tool, 'ops_bash')
  assert.equal(applied.detail.command, 'pwd')
  assert.equal(applied.detail.from, 'unknown')
  assert.equal(applied.detail.to, 'danger-full-access')
  assert.equal(applied.detail.justification, '需要写 dist')
  // 提权是独立的一条事件，不是塞进判定里的字段：判定照旧记它自己的结果，
  // 「申请升权」与「判定放行」在流水里必须是两个能分别过滤的类型。
  assert.ok(since(start).some((item) => item.type === 'shell.allowed' && item.detail.command === 'pwd'),
    '判定本身照旧记一条 shell.allowed')

  // 批准与驳回分开记：实际生效的那一档才是证据，调用有没有报错不算。
  const escalate = { command: 'pwd', sandbox_permissions: 'danger-full-access' }
  start = events().length
  resultListener(execFor(SESSION, 'ops_bash', escalate), {
    isError: false, value: { exitCode: 0, sandbox: { mode: 'danger-full-access', denied: false } }, content: [],
  })
  const approved = since(start).find((item) => item.type === 'sandbox.approved')
  assert.ok(approved, '批准必须单独记一条')
  assert.equal(approved.detail.effective, 'danger-full-access')
  start = events().length
  resultListener(execFor(SESSION, 'ops_bash', escalate), {
    isError: false, value: { exitCode: 0, sandbox: { mode: 'workspace-write', denied: false } }, content: [],
  })
  const declined = since(start).find((item) => item.type === 'sandbox.denied')
  assert.ok(declined, '驳回必须单独记一条')
  assert.equal(declined.detail.effective, 'workspace-write', '驳回时生效的还是原档位')
  assert.equal(declined.detail.to, 'danger-full-access')
})

await check('AC-10 目录无法确认时禁止补录，同名命令按目录分别处理', async () => {
  const command = 'pnpm run docs-check'
  const invalid = await guard('bash', { command, workdir: 'packages/missing' })
  assert.equal(invalid.kind, 'deny')
  assert.match(invalid.reason, /无法确认执行目录/)
  assert.match(invalid.reason, /未入队/)
  assert.equal((await guard('bash', { command })).kind, 'deny')
  const view = await getState()
  const missing = view.pendingCommands.find((entry) => entry.dir === 'packages/missing')
  const root = view.pendingCommands.find((entry) => entry.dir === '.')
  assert.equal(missing, undefined)
  assert.equal(root.canSupplement, true)
  assert.deepEqual(view.pendingCommands.map((entry) => entry.selectionKey), [root.selectionKey])
  assert.equal((await post({ sessionId: SESSION, action: 'declineScopeCommands', payload: {} })).status, 200)
})

await check('数据目录不接受工具写入（含 S2 内部台账）', async () => {
  const d = await guard('write', { file_path: '.dsh-flowgate/notes.md' })
  assert.equal(d.kind, 'deny')
  assert.match(d.reason, /由插件自身维护/)
  for (const filePath of ['.dsh-flowgate/flowgate.sqlite', '.dsh-flowgate/flows/f_x.json']) {
    const snapshot = await guard('write', { file_path: filePath })
    assert.equal(snapshot.kind, 'deny')
  }
})

await check('R1 S2 暂停阻止交件和门禁签收，恢复后沿用原开发摘要并进入 S3', async () => {
  // 直接交件，暂停前先拿到真实且可签收的门禁编号。
  const submitDev = (summary) => {
    const args = { summary }
    return host.tools.get('flowgate_gate').execute(args, execFor(SESSION, 'flowgate_gate', args))
  }
  const dev = await submitDev('改完了')
  assert.equal(dev.decision, 'submitted')
  assert.ok(dev.gateId)
  // 对账结论随回执一起回来：这一轮结束后，只有 Agent 还能据此把下一轮清单写准。
  assert.match(String(dev.message ?? ''), /冻结清单点了 1 个文件，实际动了 1 个，清单里点的每一个都动过/)
  const before = await getState()
  assert.equal(before.stage, 'S2')
  assert.equal(before.scope.frozen, true)
  assert.equal(before.gate.pending, true)
  assert.equal(before.gate.request.id, dev.gateId)
  const snapshot = () => readSnapshots(CWD).find((flow) => flow.id === before.id)
  const beforeSnapshot = snapshot()
  const beforeRound = beforeSnapshot.stages.S2.round
  assert.equal(beforeSnapshot.gateNote, '改完了')
  const scopeFile = join(CWD, '.dsh-flowgate', 'scope.json')
  const beforeScope = readFileSync(scopeFile, 'utf8')
  assert.ok(beforeRound > 0)

  const assertPreservedS2 = async () => {
    const current = await getState()
    assert.equal(current.id, before.id)
    assert.equal(current.stage, 'S2')
    const saved = snapshot()
    assert.equal(saved.stages.S2.round, beforeRound)
    assert.equal(saved.gateNote, beforeSnapshot.gateNote)
    assert.deepEqual(current.scope, before.scope)
    assert.equal(readFileSync(scopeFile, 'utf8'), beforeScope)
    assert.deepEqual(current.devChanges, before.devChanges)
    assert.equal(current.gate.request.id, dev.gateId)
  }
  const gate = () => post({ sessionId: SESSION, action: 'gate', payload: { decision: 'pass', gateId: dev.gateId } })
  const pauseEvents = () => readEvents(CWD).events.filter((event) =>
    event.flowId === before.id && ['flow.paused', 'flow.resumed'].includes(event.type))
  const resumeHint = '恢复后先核对原开发摘要'
  const pause = before.actions.pauseControl
  assert.equal(pause.action, 'pause')
  const send = (descriptor, requestId, sessionId = SESSION, hint) => post({
    sessionId, action: descriptor.action, requestId,
    payload: { ...descriptor.payload, ...(hint ? { resumeHint: hint } : {}) },
  })
  const header = host.sessions.get(SESSION).header
  try {
    header.cwd = join(CWD, 'elsewhere')
    assert.equal((await send(pause, 'wrong-workspace')).data.code, 'flow-context-mismatch')
  } finally {
    header.cwd = CWD
  }
  assert.equal((await send(pause, 'wrong-child', 'sess-review')).data.code, 'flow-context-mismatch')
  assert.equal((await send(pause, 'wrong-session', 'sess-other')).data.code, 'action-stale')
  // R15：缺凭据与凭据对不上是两件事。以前两者共用「流程状态已变化」，
  // 于是漏带字段的调用方会去刷新一份本来就没变的视图——刷多少次都不会通过。
  const noExpected = await post({ sessionId: SESSION, action: 'pause', payload: {} })
  assert.equal(noExpected.status, 409)
  assert.match(noExpected.data.error, /expected 这次没有带/)
  assert.match(noExpected.data.error, /pauseRevision/, '缺凭据要把缺的字段名点出来')
  assert.doesNotMatch(noExpected.data.error, /已变化|刷新/)
  const notPaused = await post({ sessionId: SESSION, action: 'resume', payload: { expected: pause.payload.expected } })
  assert.equal(notPaused.status, 409)
  assert.match(notPaused.data.error, /没有暂停/)
  assert.deepEqual(pauseEvents(), [], '被拒的暂停/恢复不能落事件')
  const first = await send(pause, 'pause-via-http', SESSION, resumeHint)
  assert.equal(first.status, 200, JSON.stringify(first.data))
  assert.equal(first.data.pause.resumeHint, resumeHint)
  assert.equal(first.data.actions.pauseControl.action, 'resume')
  const repeated = await send(pause, 'pause-via-http', SESSION, resumeHint)
  assert.deepEqual(first.data.actionReceipt, { id: 'pause-via-http', replayed: false })
  assert.deepEqual(repeated.data.actionReceipt, { id: 'pause-via-http', replayed: true })
  const paused = await call('flowgate_status', {})
  assert.equal(paused.stage, 'S2')
  assert.equal(paused.scopeFrozen, true)
  assert.ok(Number.isFinite(Date.parse(paused.pausedAt)))
  assert.equal(paused.resumeHint, resumeHint)
  // R14：恢复是用户的动作。状态里不再给「去调哪个工具恢复」这个指针，文案也不再教 Agent 自己松开刹车——
  // 留着它们等于拒绝之后再递一把钥匙。
  assert.equal(paused.resumeAction, undefined)
  assert.match(paused.summary.split('\n')[0], /暂停/)
  assert.match(paused.summary, /只能由用户在工作台点「恢复」/)
  assert.doesNotMatch(paused.summary, /flowgate_resume/)
  await call('flowgate_pause', { resumeHint })
  assert.equal((await call('flowgate_status', {})).pausedAt, paused.pausedAt)
  assert.deepEqual(pauseEvents().map((event) => event.type), ['flow.paused'])
  await assertPreservedS2()

  await assert.rejects(submitDev('暂停期间尝试替换开发摘要'), /需要用户在工作台点「恢复」/)
  await assert.rejects(call('flowgate_wait', { gateId: dev.gateId }), /需要用户在工作台点「恢复」/)
  const blockedGate = await gate()
  assert.equal(blockedGate.status, 409, JSON.stringify(blockedGate.data))
  assert.match(blockedGate.data.error, /需要用户在工作台点「恢复」/)
  await assertPreservedS2()

  const oldResume = (await getState()).actions.pauseControl
  // R14：Agent 手里这条路必须先失败，并且要在说清「谁来恢复」之前就失败——
  // 恢复凭据防的是重放与过期确认，不是越权，所以恢复通道本身对 Agent 关闭。
  await assert.rejects(call('flowgate_resume', {}), /恢复只能由用户在工作台门禁上点「恢复」/)
  assert.equal((await getState()).pause?.pausedAt, paused.pausedAt, 'Agent 调 resume 不该改动流程状态')
  const userResume = await send(oldResume, 'resume-by-user')
  assert.equal(userResume.status, 200, JSON.stringify(userResume.data))
  assert.equal(userResume.data.pause, null)
  assert.equal((await send(pause, 'stale-pause')).data.code, 'action-stale')
  await call('flowgate_pause', { resumeHint })
  const current = await getState()
  assert.notEqual(current.actions.pauseControl.payload.expected.pauseRevision, oldResume.payload.expected.pauseRevision)
  assert.equal((await send(oldResume, 'stale-resume')).data.code, 'action-stale')
  const second = await send(current.actions.pauseControl, 'resume-via-http')
  assert.equal(second.status, 200, JSON.stringify(second.data))
  assert.equal(second.data.pause, null)
  assert.equal(second.data.actions.pauseControl.action, 'pause')
  assert.ok(second.data.actionReceipt)
  const resumed = await call('flowgate_status', {})
  assert.equal(resumed.pausedAt, undefined)
  assert.equal(resumed.resumeHint, undefined)
  assert.equal(resumed.resumeAction, undefined)
  assert.doesNotMatch(resumed.summary.split('\n')[0], /暂停/)
  assert.deepEqual(pauseEvents().map((event) => [event.type, event.stage]), [
    ['flow.paused', 'S2'], ['flow.resumed', 'S2'],
    ['flow.paused', 'S2'], ['flow.resumed', 'S2'],
  ])
  await assertPreservedS2()

  const pending = within(call('flowgate_wait', { gateId: dev.gateId }), 'flowgate_wait S2')
  await tick()
  assert.equal((await gate()).status, 200)
  const value = await pending
  assert.equal(value.decision, 'pass')
  assert.equal(value.next, 'S3')
  const view = await getState()
  assert.equal(view.stage, 'S3')
  assert.equal(view.devChanges.files.length, 1)
  assert.equal(view.devChanges.added, 3)
  assert.deepEqual(view.devChanges.reconcile, { scopeFiles: 1, changed: 1, untouched: [], unlisted: [] })
})

await check('S3 工作台可提交单选答案', async () => {
  await assertWorkbenchAnswer('S3')
  assert.equal((await getState()).grill.pending, null)
})

await check('评审阻塞时仅允许当前报告的显式风险接受进入 S4', async () => {
  const pending = within(call('flowgate_review', {
    angles: [{
      id: 'correctness',
      name: '正确性',
      verdict: 'blocking',
      findings: [reviewFinding('MAJOR', '未处理并发刷新')],
    }],
  }), 'flowgate_review')
  await tick()
  const mid = await getState()
  const eventCount = () => readEvents(CWD).events.length
  // N11 之后被拒的点击不再「什么都不写」：它会留一条 gate.rejected 说明为什么没过。
  // 断言因此从「事件数不变」改成「恰好 +1，且那条就是本次拒绝」——它要证明的仍然是「点击不推进阶段」。
  const assertRejectedOnly = (before, decision) => {
    assert.equal(eventCount(), before + 1, '被拒的点击只留一条 gate.rejected')
    const last = readEvents(CWD).events.at(-1)
    assert.equal(last.type, 'gate.rejected')
    assert.equal(last.stage, 'S3')
    assert.equal(last.detail.decision, decision)
    assert.ok(last.detail.reason, '拒绝原因必须落盘，Agent 才知道该补什么')
  }
  assert.equal(mid.review.blocking, 1)
  assert.equal(mid.review.angles[0].findings[0].file, 'src/auth/session.ts')
  for (const decision of ['pass', 'skip']) {
    const denied = await post({ sessionId: SESSION, action: 'gate', payload: { decision } })
    assert.equal(denied.status, 409, decision + ' must not advance a blocking review')
  }
  assert.equal((await getState()).waiting, true)
  const beforeOldReport = eventCount()
  const oldReport = await post({ sessionId: SESSION, action: 'gate', payload: { decision: 'accept-risk', reviewId: 'old-report', riskReason: 'accept' } })
  assert.equal(oldReport.status, 409)
  assertRejectedOnly(beforeOldReport, 'accept-risk')
  assert.equal((await getState()).stage, 'S3')
  const source = join(CWD, 'src/auth/session.ts')
  const original = readFileSync(source, 'utf8')
  writeFileSync(source, original + 'changed after review\n')
  const beforeStale = eventCount()
  const stale = await post({ sessionId: SESSION, action: 'gate', payload: { decision: 'accept-risk', reviewId: mid.review.id, riskReason: 'accept stale' } })
  assert.equal(stale.status, 409, '失效报告不能复用风险接受')
  assert.match(stale.data.error, /快照已失效/)
  assert.equal((await getState()).stage, 'S3')
  assertRejectedOnly(beforeStale, 'accept-risk')
  writeFileSync(source, original)
  const replaced = within(call('flowgate_review', {
    angles: [{ id: 'correctness', name: '正确性', verdict: 'blocking',
      findings: [reviewFinding('MAJOR', '重新核对并发刷新')] }],
  }), 'flowgate_review replacement')
  await tick()
  const fresh = await getState()
  assert.notEqual(fresh.review.id, mid.review.id, '重交报告应更新例外绑定目标')
  const haltedPending = await pending
  assert.equal(haltedPending.decision, 'halt', '旧评审等待器已被新报告取代')
  // 被取代同样是「等待中断」：报告已经落盘，回执必须跟着返回值走，否则 Agent 会重跑一遍。
  assert.equal(haltedPending.submitted?.kind, 'review', '被取代的等待也要说清报告已经落盘')
  const beforeReplay = eventCount()
  const replay = await post({ sessionId: SESSION, action: 'gate', payload: { decision: 'accept-risk', reviewId: mid.review.id, riskReason: '旧理由' } })
  assert.equal(replay.status, 409, '旧报告 id 不得沿用')
  assert.equal((await getState()).stage, 'S3')
  assertRejectedOnly(beforeReplay, 'accept-risk')
  assert.equal(fresh.actions.passReview.allowed, false, '阻塞发现不能正常通过')
  assert.equal(fresh.actions.acceptAdvisories.allowed, false, '阻塞发现不能走建议接受')
  const risk = fresh.actions.acceptRisk
  assert.equal(risk.allowed, true, risk.reason)
  const res = await post({ sessionId: SESSION, action: risk.action, payload: risk.payload })
  assert.equal(res.status, 200)
  const value = await replaced
  assert.equal(value.decision, 'accept-risk')
  assert.equal(value.next, 'S4')
  assert.doesNotMatch(value.message, /^评审通过/)
  const view = await getState()
  assert.equal(view.stage, 'S4')
  assert.equal(view.skippedCount, 0)
  const stage = view.stages.find((item) => item.id === 'S3')
  assert.equal(stage.status, 'accepted_with_risk')
  assert.equal(stage.riskAcceptance.reason, undefined)
  assert.equal(stage.riskAcceptance.reviewId, fresh.review.id)
  assert.equal(stage.riskAcceptance.version, fresh.review.snapshot.id)
  const events = readEvents(CWD).events
  assert.equal(events.filter((event) => event.type === 'gate.risk_accepted' && event.detail.stage === 'S3' && !('reason' in event.detail)).length, 1)
  assert.ok(!events.some((event) => event.type === 'gate.passed' && event.detail.stage === 'S3'))
})

await check('S4 工作台可提交单选答案', async () => {
  await assertWorkbenchAnswer('S4')
  assert.equal((await getState()).grill.pending, null)
})

await check('测试汇总通过不能替代 AC 证据，明确接受缺口后结束', async () => {
  const pending = within(call('flowgate_test', {
    directions: [{
      id: 'smoke',
      name: '冒烟验证',
      points: [{ point: '过期后请求返回 401', result: 'pass' }, { point: '未过期请求正常', result: 'pass' }],
    }],
  }), 'flowgate_test')
  await tick()
  const rejected = await post({ sessionId: SESSION, action: 'gate', payload: { decision: 'pass' } })
  assert.equal(rejected.status, 409)
  assert.match(rejected.data.error, /验收标准.*未通过/)
  assert.equal((await getState()).waiting, true, '拒绝发生在唤醒等待工具之前')
  const testId = (await getState()).closureDecision.testId
  assert.ok(testId)
  const falseFlag = await post({ sessionId: SESSION, action: 'gate', payload: { decision: 'pass', testId, acceptUncovered: 'true' } })
  assert.equal(falseFlag.status, 409, '字符串不能冒充明确的布尔确认')
  const missingState = await getState()
  assert.equal(missingState.evidenceState.find(({ id }) => id === 'AC-1')?.status, 'missing')
  assert.equal(missingState.acceptance.counts.pass, 0)
  // 凭据由服务端渲染视图时签发：调用方只能转交，不能声明。
  const beforeGaps = await getState()
  const closure = { decision: 'pass', testId, gateId: beforeGaps.gate.request.id, gapTicket: beforeGaps.gapTicket, acceptUncovered: true }
  const unsigned = await post({ sessionId: SESSION, action: 'gate', payload: { ...closure, gapTicket: null, uncoveredReasons: { 'AC-1': '没有执行会话请求' } } })
  assert.equal(unsigned.status, 409, '没有工作台签发的凭据不能替用户签下「已明确接受缺口」')
  assert.match(unsigned.data.error, /确认凭据/)
  // R15：缺口凭据的失效要说得清是哪一件变了——缺 field、门禁换了、报告更新、缺口清单变了，
  // 对调用方来说是四件要做不同事的事，压成一句「请刷新工作台」等于让它挨个试。
  const expected = beforeGaps.actions.passTest.payload.expected
  const noTestId = await post({ sessionId: SESSION, action: 'gate', payload: { ...closure, testId: undefined, expected } })
  assert.equal(noTestId.status, 409)
  assert.match(noTestId.data.error, /没有带测试报告 ID（testId）/)
  const noGateId = await post({ sessionId: SESSION, action: 'gate', payload: { ...closure, gateId: undefined, expected } })
  assert.equal(noGateId.status, 409)
  assert.match(noGateId.data.error, /gateId/)
  assert.doesNotMatch(noGateId.data.error, /请刷新工作台/)
  assert.equal((await getState()).waiting, true, '凭据不足的确认不能推进门禁')
  // E2E-05：一句话搪塞不算说明——要写出缺的是什么，或者留空采用系统判定。
  for (const uncoveredReasons of [{ 'AC-1': '退了很多次了' }, { 'AC-1': '做不完' }]) {
    const invalid = await post({ sessionId: SESSION, action: 'gate', payload: { ...closure, uncoveredReasons } })
    assert.equal(invalid.status, 409)
    assert.match(invalid.data.error, /AC-1.*未覆盖原因/)
    assert.equal((await getState()).waiting, true)
  }
  const res = await post({ sessionId: SESSION, action: 'gate', payload: { ...closure, uncoveredReasons: { 'AC-1': '当前宿主没有可用的执行会话，采集不到真实请求回执' }, acceptanceNote: '接受本次未执行会话请求的验证缺口' } })
  assert.equal(res.status, 200)
  const value = await pending
  assert.equal(value.decision, 'pass')
  const view = await getState()
  assert.equal(view.finished, true)
  assert.equal(view.acceptanceDecision.status, 'accepted-with-gaps')
  // 两个字段分开落：系统判定指向执行事实，签署说明是当场的解释（E2E-05）。
  assert.equal(view.acceptanceDecision.uncoveredReasons[0].id, 'AC-1')
  assert.equal(view.acceptanceDecision.uncoveredReasons[0].detail, '当前宿主没有可用的执行会话，采集不到真实请求回执')
  assert.ok(view.acceptanceDecision.uncoveredReasons[0].systemReason)
  assert.equal(view.acceptanceDecision.signature, 'workbench', '凭据核验通过才记 workbench')
  assert.equal(view.acceptanceDecision.note, '接受本次未执行会话请求的验证缺口')
  assert.equal(view.acceptance.counts.uncovered, 1, '接受例外不能把未覆盖项改成通过')
  // 结束方式要三处同口径：阶段记录、审计事件、closure。
  assert.equal(view.stages.find((stage) => stage.id === 'S4').status, 'accepted_with_gaps', '阶段记录不能写 passed')
  assert.equal(view.closure.kind, 'accepted_with_gaps')
  assert.deepEqual(view.closure.counts, view.acceptance.counts)
  const tail = readEvents(CWD).events
  const gapEvents = tail.filter((event) => event.flowId === view.id)
  assert.equal(gapEvents.filter((event) => event.type === 'gate.accepted_with_gaps' && event.detail.stage === 'S4').length, 1, '带缺口结项要有独立事件')
  assert.ok(!gapEvents.some((event) => event.type === 'gate.passed' && event.detail.stage === 'S4'), '带缺口结项不能同时写 gate.passed')
  assert.ok(gapEvents.some((event) => event.type === 'flow.finished' && event.detail.closure === 'accepted_with_gaps'), '结束事件要写明结束方式')
  assert.equal(view.workspace.flow, null)
  // 结项之后这片目录就空出来了：邻居名单里不再有它（终态流程不进 flowsUnder），
  // 而 sess-other 从来没有自己的流程——它在同目录那条流程还在跑时就被 G69 拒过。
  const neighbour = (await getState('sess-other')).workspace
  assert.equal(neighbour.flow, null, '邻居的流程不会因为这条结束就变成「本会话的流程」')
  assert.ok(!neighbour.neighbors.some((item) => item.sessionId === SESSION), '终态流程不再占着这片目录')
})

await check('流程结束后写操作不再受 scope 限制', async () => {
  const d = await guard('write', { file_path: 'src/anything.ts' })
  assert.equal(d.kind, 'allow')
})

await check('SQLite 审计流水记录完整阶段事件', async () => {
  const events = readEvents(CWD).events
  const kinds = events.map((e) => e.type)
  for (const expected of ['flow.started', 'gate.passed', 'review.submitted', 'test.submitted', 'flow.finished']) {
    assert.ok(kinds.includes(expected), '缺少事件 ' + expected)
  }
  assert.ok(events.some((e) => e.type === 'gate.risk_accepted' && e.detail.stage === 'S3'))
})

await check('未知 session 的 state 请求给出非活动视图', async () => {
  const view = await getState('nope')
  assert.equal(view.active, false)
})

await check('action 缺字段返回 400', async () => {
  const res = await post({ sessionId: SESSION })
  assert.equal(res.status, 400)
})

await check('scope.json 冻结后落盘', async () => {
  const file = join(CWD, '.dsh-flowgate', 'scope.json')
  assert.ok(existsSync(file))
  const scope = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(scope.in_scope.files_expected_to_change[0], 'src/auth/session.ts')
})

await check('C2 最小需求参数生成安全文档，并按旧结构批准冻结 scope', async () => {
  const sessionId = 'sess-c2-minimum-doc'
  const legacySessionId = 'sess-c2-explicit-doc'
  // 绕过会注入追问清单并自动等待的 call 夹具，实际提交最小参数。
  const submit = (id, args) => host.tools.get('flowgate_doc').execute(args, execFor(id, 'flowgate_doc', args))
  const scopeFile = join(CWD, '.dsh-flowgate', 'scope.json')
  const commands = ['node test/integration.test.mjs', 'node test/host.test.mjs']
  const criterion = {
    id: 'AC-1', when: '提交需求 <c2-condition> & 等待批准', then: '冻结范围 <c2-result>',
    verification: { method: 'integration', procedure: '执行两条测试命令并核对冻结授权', commands },
  }
  const scope = {
    files_expected_to_change: ['lib/index.js', 'test/integration.test.mjs', 'test/host.test.mjs'],
    commands,
    acceptance_criteria: [criterion],
  }
  const restatement = '核对 <script>c2Sentinel</script> & 保留原文'
  // 三份追问清单现在无条件必填：最小参数也只省掉 html 与草稿，不省交代。
  const minimum = {
    restatement,
    scope,
    decisions: [{ question: '过期后是返回 401 还是静默续期？', answer: '返回 401' }],
    assumptions: ['沿用现有门禁语义，不新引入状态。'],
    open_questions: [],
  }
  await call('flowgate_start', { title: 'C2 最小提交', brief: '独立的用户需求原文' }, sessionId)
  const originalScopeFile = readFileSync(scopeFile, 'utf8')
  const assertNoDocGate = async () => {
    const view = await getState(sessionId)
    assert.equal(view.stage, 'S1')
    assert.equal(view.doc.pending, false)
    assert.equal(view.doc.request, null)
    assert.equal(view.doc.restatement, null)
    assert.ok(!view.doc.html)
    assert.equal(view.doc.pendingScope, null)
    assert.equal(view.waiting, false)
    assert.equal(view.scope.frozen, false)
    assert.equal(readFileSync(scopeFile, 'utf8'), originalScopeFile)
  }
  // 未决问题不再当场抛错：退回要求再问一次，门禁不开、scope 不落盘。
  const deferred = await submit(sessionId, { ...minimum, open_questions: ['是否仍有未决事项？'] })
  assert.equal(deferred.decision, 'needs-revision')
  assert.match(deferred.message, /是否仍有未决事项|未决问题|先不定/)
  await assertNoDocGate()
  await assert.rejects(() => submit(sessionId, {
    ...minimum,
    scope: { ...scope, acceptance_criteria: [{ ...criterion, verification: { method: 'integration', commands } }] },
  }), /procedure|验证步骤/)
  await assertNoDocGate()

  const submitted = await submit(sessionId, minimum)
  assert.equal(submitted.decision, 'submitted')
  assert.ok(submitted.gateId)
  const pending = await getState(sessionId)
  assert.equal(pending.doc.pending, true)
  assert.equal(pending.doc.request.id, submitted.gateId)
  assert.deepEqual(pending.doc.pendingScopeRisks, [])
  assert.equal(pending.doc.restatement, restatement)
  assert.match(pending.doc.html, /<!doctype html>\s*<html\b[\s\S]*<\/html>/i)
  assert.match(pending.doc.html, /<style\b[^>]*>[\s\S]+<\/style>/i)
  assert.match(pending.doc.html, /&lt;script&gt;c2Sentinel&lt;\/script&gt; &amp; 保留原文/)
  assert.match(pending.doc.html, /&lt;c2-condition&gt; &amp; 等待批准/)
  assert.match(pending.doc.html, /&lt;c2-result&gt;/)
  assert.doesNotMatch(pending.doc.html, /<(?:script|link|c2-condition|c2-result)\b|\b(?:src|href)\s*=\s*["'](?:https?:)?\/\/|@import\b/i)

  const approve = async (id, receipt) => {
    const res = await post({ sessionId: id, action: 'doc', payload: { decision: 'approve', gateId: receipt.gateId } })
    assert.equal(res.status, 200, JSON.stringify(res.data))
    // 批准后用真实门禁 ID 读取回执，避免依赖计时等待。
    const result = await within(call('flowgate_wait', { gateId: receipt.gateId }, id), 'C2 需求批准回执')
    assert.equal(result.decision, 'approve')
    assert.equal(result.frozen, true)
    const view = await getState(id)
    assert.equal(view.stage, 'S2')
    assert.equal(view.doc.pending, false)
    assert.equal(view.scope.frozen, true)
    // 盘上的凭据比条款多四样元数据：冻结时刻、托管格式位与解除记录。
    // 它们属于「这份文件长什么样」，不属于「用户批准了什么」，所以读条款时一起剥掉（G23）。
    const { frozen_at, warded, released_at, release_reason, ...terms } = JSON.parse(readFileSync(scopeFile, 'utf8'))
    assert.ok(Number.isFinite(Date.parse(frozen_at)))
    assert.deepEqual(view.scope.files, terms.in_scope.files_expected_to_change)
    assert.deepEqual(view.scope.commands, terms.in_scope.commands)
    assert.deepEqual(view.scope.outOfScope, terms.out_of_scope_explicitly)
    assert.deepEqual(view.scope.acceptance, terms.acceptance_criteria)
    assert.equal(view.scope.frozenAt, frozen_at)
    assert.equal('data' in view.scope, false)
    return { view, terms }
  }
  const actual = await approve(sessionId, submitted)
  assert.equal(actual.view.doc.restatement, restatement)
  assert.equal(actual.view.doc.html, pending.doc.html)
  const saved = readSnapshots(CWD).find((flow) => flow.id === actual.view.id)
  assert.equal(saved?.doc.restatement, restatement)
  assert.equal(saved.doc.html, pending.doc.html)

  await releaseWorkspace(legacySessionId)
  await call('flowgate_start', { title: 'C2 传统 HTML 对照' }, legacySessionId)
  const legacyHtml = '<!doctype html><html><body><h1>传统 HTML 文档</h1></body></html>'
  const legacySubmitted = await submit(legacySessionId, {
    ...DEFAULT_GRILL,
    html: legacyHtml,
    scope: { ...scope, features: [], shared_contracts: [], out_of_scope_explicitly: [] },
  })
  assert.equal(legacySubmitted.decision, 'submitted')
  assert.ok(legacySubmitted.gateId)
  const legacy = await approve(legacySessionId, legacySubmitted)
  assert.equal(legacy.view.doc.html, legacyHtml)
  assert.deepEqual(actual.terms, legacy.terms)
  assert.deepEqual(actual.terms, {
    version: 1,
    scope_frozen_without_doc_approval: false,
    in_scope: {
      files_expected_to_change: scope.files_expected_to_change,
      commands,
      features: [],
      shared_contracts: [],
    },
    out_of_scope_explicitly: [],
    acceptance_criteria: [criterion],
  })
})

await check('C3 HTTP 增量补录在 S2 原子扩展冻结授权并保留现有门禁', async () => {
  const sessionId = 'sess-c3-supplement-scope'
  const scopeFile = join(CWD, '.dsh-flowgate', 'scope.json')
  const originalFile = 'src/auth/session.ts'
  const addedFile = 'src/auth/c3-added.ts'
  const workdir = 'packages/web'
  const command = 'pnpm run c3-supplement'
  const commandEntry = command + ' [' + workdir + ']'
  const action = async (name, payload) => {
    const response = await actionRouteRef().fetch(new Request('http://host/api/flowgate/action', {
      method: 'POST', body: JSON.stringify({ sessionId, action: name, payload }),
    }))
    return { status: response.status, data: await response.json() }
  }
  const submit = (name, args) => host.tools.get(name).execute(args, execFor(sessionId, name, args))
  const state = () => getState(sessionId)
  const snapshot = (flowId) => readSnapshots(CWD).find((flow) => flow.id === flowId)
  const audit = (flowId) => readEvents(CWD).events.filter((event) => event.flowId === flowId)

  await releaseWorkspace(sessionId)
  await call('flowgate_start', { title: 'C3 冻结范围增量补录' }, sessionId)
  const doc = await submit('flowgate_doc', {
    ...DEFAULT_GRILL,
    restatement: '验证增量补录保留本轮开发门禁',
    scope: {
      files_expected_to_change: [originalFile], commands: [],
      acceptance_criteria: [{ id: 'AC-1', when: '补录文件和命令', then: '保留已提交的开发门禁',
        verification: { method: 'manual', procedure: '核对冻结范围和开发门禁记录' } }],
    },
  })
  assert.equal(doc.decision, 'submitted')
  const approved = await action('doc', { decision: 'approve', gateId: doc.gateId })
  assert.equal(approved.status, 200, JSON.stringify(approved.data))
  const docReceipt = await call('flowgate_wait', { gateId: doc.gateId }, sessionId)
  assert.equal(docReceipt.decision, 'approve')
  const outside = await guard('write', { file_path: addedFile }, sessionId)
  assert.equal(outside.kind, 'deny')
  // R11：越界写不再只是一句拒绝——它进待补队列，用户到门禁上逐条勾。
  assert.match(outside.reason, /已经记进文件待补清单/)
  assert.equal((await guard('ops_bash', { command, workdir }, sessionId)).kind, 'deny')
  const queuedFiles = (await state()).pendingFiles
  assert.deepEqual(queuedFiles.map((entry) => entry.path), [addedFile])
  assert.equal(queuedFiles[0].stage, 'S2')
  assert.equal(queuedFiles[0].selectionKey, addedFile)

  const dev = await submit('flowgate_gate', { summary: 'C3 补录前已经提交的开发摘要' })
  assert.equal(dev.decision, 'submitted')
  const before = await state()
  assert.equal(before.stage, 'S2')
  assert.equal(before.scope.frozen, true)
  assert.ok(Number.isFinite(Date.parse(before.scope.frozenAt)))
  assert.ok(before.devChanges)
  assert.equal(before.gate.pending, true)
  assert.equal(before.gate.request.id, dev.gateId)
  const beforeSnapshot = snapshot(before.id)
  assert.ok(beforeSnapshot.stages.S2.round > 0)
  assert.equal(beforeSnapshot.stages.S2.gateRequested.id, dev.gateId)
  assert.ok(beforeSnapshot.gateReceipts[doc.gateId])
  const beforeScope = readFileSync(scopeFile, 'utf8')
  assert.equal(JSON.parse(beforeScope).frozen_at, before.scope.frozenAt)
  const beforeAudit = audit(before.id)
  assert.ok(beforeAudit.some((event) => event.type === 'scope.frozen'))
  assert.ok(beforeAudit.some((event) => event.type === 'dev.summary'))

  async function rejectWithoutMutation(payload, currentView) {
    const saved = snapshot(currentView.id)
    const scope = readFileSync(scopeFile, 'utf8')
    const events = audit(currentView.id)
    const rejected = await action('supplement-scope', payload)
    assert.equal(rejected.status, 409, JSON.stringify(rejected.data))
    const after = await state()
    assert.equal(after.stage, currentView.stage)
    assert.deepEqual(after.scope, currentView.scope)
    assert.deepEqual(after.devChanges, currentView.devChanges)
    assert.deepEqual(after.gate, currentView.gate)
    assert.deepEqual(snapshot(currentView.id), saved)
    assert.equal(readFileSync(scopeFile, 'utf8'), scope)
    assert.deepEqual(audit(currentView.id), events)
  }
  // R11：补录只认队列里的路径。手打的路径没有任何一次真实请求作依据，整批拒。
  await rejectWithoutMutation({ files: ['src/auth/c3-hand-written.ts'] }, before)
  await rejectWithoutMutation({ files: [addedFile, '../c3-outside.ts'] }, before)

  const supplemented = await action('supplement-scope', { files: [addedFile] })
  assert.equal(supplemented.status, 200, JSON.stringify(supplemented.data))
  const after = await state()
  assert.equal(after.stage, 'S2')
  assert.equal(after.scope.frozen, true)
  assert.ok(Date.parse(after.scope.frozenAt) > Date.parse(before.scope.frozenAt), '成功补录应生成新的冻结时间')
  // R13：补录是扩大授权范围的通道，除了「补了什么」还要留下「谁批的、什么时候、
  // 哪条验收标准为它作证」——用户点按钮是授权人，验收标准是凭什么。
  const lastSupplement = after.scope.lastSupplement
  assert.deepEqual({ files: lastSupplement.files, commands: lastSupplement.commands }, { files: [addedFile], commands: [] })
  assert.equal(lastSupplement.by, 'user')
  assert.ok(!Number.isNaN(Date.parse(lastSupplement.at)), '补录应留下时间戳')
  assert.deepEqual(lastSupplement.acceptance, [])
  assert.deepEqual(after.scope.files, [originalFile, addedFile])
  assert.deepEqual(after.scope.commands, [])
  assert.deepEqual(after.scope.acceptance, before.scope.acceptance)
  assert.deepEqual(after.scope.outOfScope, before.scope.outOfScope)
  // 补录改的是授权范围，开发摘要本身不该动。reconcile 是按当前 scope 现算的派生视图，
  // 补进来的文件自然多一条「还没动」——所以摘要本体与对账分开比，并把这一条当成预期钉住。
  const { reconcile: afterReconcile, ...afterSummary } = after.devChanges
  const { reconcile: _beforeReconcile, ...beforeSummary } = before.devChanges
  assert.deepEqual(afterSummary, beforeSummary)
  assert.deepEqual(afterReconcile, { scopeFiles: 2, changed: 1, untouched: [addedFile], unlisted: [] })
  assert.deepEqual(after.gate, before.gate)
  assert.deepEqual(after.rollbacks, before.rollbacks)
  const afterSnapshot = snapshot(before.id)
  assert.deepEqual(afterSnapshot.scope.data, {
    ...beforeSnapshot.scope.data,
    in_scope: { ...beforeSnapshot.scope.data.in_scope, files_expected_to_change: after.scope.files, commands: after.scope.commands },
  })
  // 落盘副本比 flow.scope.data 多三样托管字段：格式标记与解除时刻。
  // 它们是给人看的凭据的一部分，但按 G23 不属于条款，绝不进指纹，所以逐字段比对而不是整份相减。
  const onDiskScope = JSON.parse(readFileSync(scopeFile, 'utf8'))
  assert.equal(onDiskScope.warded, true)
  assert.equal(onDiskScope.released_at, null)
  assert.equal(onDiskScope.release_reason, null)
  const { warded: _warded, released_at: _releasedAt, release_reason: _releaseReason, ...onDiskTerms } = onDiskScope
  assert.deepEqual(onDiskTerms, { ...afterSnapshot.scope.data, frozen_at: after.scope.frozenAt })
  assert.deepEqual(afterSnapshot.stages.S2, beforeSnapshot.stages.S2)
  assert.deepEqual(afterSnapshot.devChanges, beforeSnapshot.devChanges)
  assert.equal(afterSnapshot.gateNote, beforeSnapshot.gateNote)
  assert.deepEqual(afterSnapshot.gateReceipts, beforeSnapshot.gateReceipts)
  const afterAudit = audit(before.id)
  assert.deepEqual(afterAudit.slice(0, beforeAudit.length), beforeAudit)
  const supplementEvents = afterAudit.slice(beforeAudit.length)
  assert.deepEqual(supplementEvents.map((event) => event.type), ['scope.supplemented'])
  assert.deepEqual(supplementEvents[0].detail.files, [addedFile])
  assert.deepEqual(supplementEvents[0].detail.commands, [])
  // 补进去的路径出队：门禁上不会为同一条再问一遍。
  assert.deepEqual(after.pendingFiles, [])

  assert.equal((await guard('write', { file_path: originalFile }, sessionId)).kind, 'allow')
  assert.equal((await guard('write', { file_path: addedFile }, sessionId)).kind, 'allow')
  assert.equal((await guard('write', { file_path: '../c3-outside.ts' }, sessionId)).kind, 'deny')
  // 命令不再有「顺手补一条」的旁路：没进清单就一直是拒绝，要补得退回 S1。
  assert.equal((await guard('ops_bash', { command, workdir }, sessionId)).kind, 'deny')
  assert.equal((await guard('ops_bash', { command }, sessionId)).kind, 'deny')
  // 「不补」只是知情：路径仍然被拒，但不再重复入队。
  const declinedFile = 'src/auth/c3-declined.ts'
  assert.equal((await guard('write', { file_path: declinedFile }, sessionId)).kind, 'deny')
  const beforeDecline = await state()
  assert.deepEqual(beforeDecline.pendingFiles.map((entry) => entry.path), [declinedFile])
  const declined = await action('decline-scope-files', { files: [declinedFile] })
  assert.equal(declined.status, 200, JSON.stringify(declined.data))
  const afterDecline = await state()
  assert.deepEqual(afterDecline.pendingFiles, [])
  assert.deepEqual(afterDecline.declinedFiles.map((entry) => entry.path), [declinedFile])
  const deniedAgain = await guard('write', { file_path: declinedFile }, sessionId)
  assert.equal(deniedAgain.kind, 'deny')
  assert.match(deniedAgain.reason, /已决定不补/)
  assert.deepEqual((await state()).pendingFiles, [], '同一个路径被拒第二次不该再入队')
  const passed = await action('gate', { decision: 'pass', gateId: dev.gateId })
  assert.equal(passed.status, 200, JSON.stringify(passed.data))
  const devReceipt = await call('flowgate_wait', { gateId: dev.gateId }, sessionId)
  assert.equal(devReceipt.decision, 'pass')
  assert.equal(devReceipt.next, 'S3')
  const review = await state()
  assert.equal(review.stage, 'S3')
  await rejectWithoutMutation({ files: ['src/auth/c3-late.ts'] }, review)
})

await check('R13 Agent 补录必须点名一条由系统核对的验收标准', async () => {
  const sessionId = 'sess-r13-agent-attestation'
  const agentSession = 'sess-r13-agent-child'
  const addedFile = 'src/auth/r13-agent.ts'
  const action = async (name, payload, as = sessionId) => {
    const response = await actionRouteRef().fetch(new Request('http://host/api/flowgate/action', {
      method: 'POST', body: JSON.stringify({ sessionId: as, action: name, payload }),
    }))
    return { status: response.status, data: await response.json() }
  }
  const submit = (name, args) => host.tools.get(name).execute(args, execFor(sessionId, name, args))
  try {
    await releaseWorkspace(sessionId)
    await call('flowgate_start', { title: 'R13 补录举证' }, sessionId)
    const doc = await submit('flowgate_doc', {
      ...DEFAULT_GRILL,
      restatement: '验证 Agent 补录必须点名由系统核对的验收标准',
      scope: {
        files_expected_to_change: ['src/auth/session.ts'],
        commands: [],
        // AC-2 的验证步骤里写着要新增 scope 外的文件。它声明成 manual，所以不构成 S1 的
        // 验收方案缺口（那条缺口只算可执行验证：读一个文件核对结果不是改动范围）。
        // 但这条步骤确实描述了「要动这个文件」——它就是 S2 补录时 Agent 唯一能点名的依据。
        acceptance_criteria: [
          { id: 'AC-1', when: '改动会话实现', then: '既有行为不变',
            verification: { method: 'manual', procedure: '修改 src/auth/session.ts 后重跑验收' } },
          { id: 'AC-2', when: '补入新的鉴权模块', then: '可被测试引用',
            verification: { method: 'manual', procedure: '新增 src/auth/r13-agent.ts 后重跑验收' } },
        ],
      },
    })
    assert.equal(doc.decision, 'submitted')
    const approved = await action('doc', { decision: 'approve', gateId: doc.gateId })
    assert.equal(approved.status, 200, JSON.stringify(approved.data))

    const denied = await guard('write', { file_path: addedFile }, sessionId)
    assert.equal(denied.kind, 'deny')
    const queued = (await getState(sessionId)).pendingFiles
    assert.deepEqual(queued.map((entry) => entry.path), [addedFile])
    // R13：待补条目要说清「为什么被拒」，只说「被拒了」，用户没法判断该补还是该改。
    assert.match(String(queued[0].reason ?? ''), /files_expected_to_change/)

    host.sessions.set(agentSession, { header: {
      id: agentSession, cwd: CWD, delegationDepth: 1, origin: 'subagent', parentSession: sessionId,
    } })
    // 身份由服务端从会话 header 推出，不读 payload：让申请方自报「我是用户」，
    // 等于把「谁批准的」交给被批准的一方填写。
    const noProof = await action('supplement-scope', { files: [addedFile] }, agentSession)
    assert.equal(noProof.status, 409, JSON.stringify(noProof.data))
    // 系统自己算出「哪条 AC 作证」，所以它能在拒绝时直接点名：你一条都没点，而能作证的是 AC-2。
    assert.match(String(noProof.data.error ?? ''), /点名的是 （一条都没有）/)
    assert.match(String(noProof.data.error ?? ''), /能作证的是 AC-2/)
    assert.match(String(noProof.data.error ?? ''), /由用户在门禁上点/)
    const wrongProof = await action('supplement-scope', { files: [addedFile], acceptance: ['AC-1'] }, agentSession)
    assert.equal(wrongProof.status, 409, JSON.stringify(wrongProof.data))
    assert.match(String(wrongProof.data.error ?? ''), /能作证的是 AC-2/)
    // 两次被拒都不能留下任何痕迹：拒绝是拒绝，不是「部分补录」。
    const untouched = await getState(sessionId)
    assert.deepEqual(untouched.scope.files, ['src/auth/session.ts'])
    assert.deepEqual(untouched.pendingFiles.map((entry) => entry.path), [addedFile])
    assert.equal(untouched.scope.lastSupplement ?? null, null)

    const ok = await action('supplement-scope', { files: [addedFile], acceptance: ['AC-2'] }, agentSession)
    assert.equal(ok.status, 200, JSON.stringify(ok.data))
    const after = await getState(sessionId)
    assert.deepEqual(after.scope.files, ['src/auth/session.ts', addedFile])
    assert.equal(after.scope.lastSupplement.by, 'agent')
    assert.ok(!Number.isNaN(Date.parse(after.scope.lastSupplement.at)), '补录要留下时间')
    // 作证的 AC 由系统按验证步骤算出来，申请方报的 id 只是「我点名的是这条」。
    assert.deepEqual(after.scope.lastSupplement.acceptance, [{ file: addedFile, acs: ['AC-2'] }])
    const supplementEvent = readEvents(CWD).events
      .filter((event) => event.type === 'scope.supplemented' && event.flowId === after.id).at(-1)
    assert.equal(supplementEvent.detail.by, 'agent')
    assert.deepEqual(supplementEvent.detail.acceptance, [{ file: addedFile, acs: ['AC-2'] }])
  } finally {
    host.sessions.delete(agentSession)
  }
})

await check('收回一条没人依赖的命令授权：就地重新冻结，不退回 S1', async () => {
  const sessionId = 'sess-trim-command'
  const action = async (name, payload) => {
    const response = await actionRouteRef().fetch(new Request('http://host/api/flowgate/action', {
      method: 'POST', body: JSON.stringify({ sessionId, action: name, payload }),
    }))
    return { status: response.status, data: await response.json() }
  }
  const submit = (name, args) => host.tools.get(name).execute(args, execFor(sessionId, name, args))
  await releaseWorkspace(sessionId)
  await call('flowgate_start', { title: 'T 收回命令授权' }, sessionId)
  const doc = await submit('flowgate_doc', {
    ...DEFAULT_GRILL,
    restatement: '验证没人依赖的命令授权可以就地收回，不用重走需求分析',
    scope: {
      files_expected_to_change: ['src/auth/session.ts', 'test/integration.test.mjs'],
      commands: ['node test/integration.test.mjs', 'node test/acceptance.test.mjs'],
      features: [{ id: 'F-1', what: '写宽的命令授权能单独收回', done_when: '清单只剩被验收标准引用的那一条' }],
      out_of_scope_explicitly: [],
      acceptance_criteria: [{
        id: 'AC-1', when: '跑集成用例', then: '读到本轮的精确文本',
        verification: { method: 'integration', procedure: '在 test/integration.test.mjs 里断言精确文本', commands: ['node test/integration.test.mjs'] },
      }],
    },
  })
  assert.equal(doc.decision, 'submitted')
  const approved = await action('doc', { decision: 'approve' })
  assert.equal(approved.status, 200, JSON.stringify(approved.data))
  const before = await getState(sessionId)
  assert.equal(before.stage, 'S2')
  assert.deepEqual(before.scope.commands, ['node test/integration.test.mjs', 'node test/acceptance.test.mjs'])
  // 被验收标准引用的那条删不掉：删了它 S4 就没有实测输出可归档。
  const blocked = await action('trim-scope-command', { commands: ['node test/integration.test.mjs'] })
  assert.notEqual(blocked.status, 200)
  assert.match(String(blocked.data?.error ?? ''), /靠它产出证据/)
  assert.deepEqual((await getState(sessionId)).scope.commands, before.scope.commands)
  // 没人依赖的那条可以收回，而且流程停在 S2、产物不作废。
  const trimmed = await action('trim-scope-command', { commands: ['node test/acceptance.test.mjs'] })
  assert.equal(trimmed.status, 200, JSON.stringify(trimmed.data))
  const after = await getState(sessionId)
  assert.equal(after.stage, 'S2')
  assert.deepEqual(after.scope.commands, ['node test/integration.test.mjs'])
  assert.equal(after.scope.frozen, true)
  assert.ok(Date.parse(after.scope.frozenAt) > Date.parse(before.scope.frozenAt), '收回授权也要留下新的冻结时刻')
  const trimmedEvents = readEvents(CWD).events.filter((event) => event.flowId === after.id && event.type === 'scope.command_trimmed')
  assert.equal(trimmedEvents.length, 1)
  assert.deepEqual(trimmedEvents[0].detail.commands, ['node test/acceptance.test.mjs'])
  assert.equal(trimmedEvents[0].detail.by, 'user')
  // 盘上那份凭据跟着变：收回是重写条款，不是只改内存。
  const onDisk = JSON.parse(readFileSync(join(CWD, '.dsh-flowgate', 'scope.json'), 'utf8'))
  assert.deepEqual(onDisk.in_scope.commands, ['node test/integration.test.mjs'])
})

await check('当前版本的逐 AC 实际执行证据才可正常验收通过', async () => {
  const S = 'sess-proof'
  const sample = join(CWD, 'proof.txt')
  writeFileSync(sample, '本轮已读取的样例', 'utf8')
  await releaseWorkspace(S)
  await call('flowgate_start', { title: '证据闭环', preset: 'fast' }, S)
  const doc = within(call('flowgate_doc', {
    html: '<html><body>验证实际样例读取</body></html>',
    scope: { files_expected_to_change: ['proof.txt', 'test/integration.test.mjs'],
      commands: ['node test/integration.test.mjs'], features: [], out_of_scope_explicitly: [],
      acceptance_criteria: [{ id: 'AC-1', when: '读取本轮样例文件', then: '得到本轮写入的精确文本',
        verification: { method: 'integration', procedure: '在集成测试中读取 proof.txt 并断言精确文本', commands: ['node test/integration.test.mjs'] } }] },
  }, S), '证据文档')
  await tick()
  // 本例要验证「证据能对上版本」。scope 必须自带集成测试要动的文件与命令：
  // 缺口类问题在提交这一步就退回给 Agent 补齐了，走不到批准按钮。
  assert.equal((await post({ sessionId: S, action: 'doc', payload: { decision: 'approve' } })).status, 200)
  await doc
  const dev = within(call('flowgate_gate', {}, S), '证据开发门禁')
  await tick()
  assert.equal((await post({ sessionId: S, action: 'gate', payload: { decision: 'pass' } })).status, 200)
  await dev
  // 判 pass 的角度要有本轮读取痕迹（G63）：这条用例验的是证据版本对得上，不是读取判定。
  await guard('read', { file_path: 'proof.txt' }, S)
  await guard('read', { file_path: 'test/integration.test.mjs' }, S)
  const review = within(call('flowgate_review', { angles: [{ id: 'correctness', name: '正确性', verdict: 'pass', findings: [] }] }, S), '证据评审')
  await tick()
  assert.equal((await post({ sessionId: S, action: 'gate', payload: { decision: 'pass' } })).status, 200)
  await review
  const version = (await getState(S)).snapshot.id
  assert.equal(readFileSync(sample, 'utf8'), '本轮已读取的样例')
  const verified = within(call('flowgate_test', {
    directions: [{ id: 'smoke', name: '读取集成验证', points: [{ point: '读取样例并断言精确文本', result: 'pass' }] }],
    acceptance: [{ ac: 'AC-1', status: 'pass', method: 'integration', version,
      summary: 'test/integration.test.mjs 已实际 readFileSync(proof.txt) 并 strictEqual 精确文本，通过。',
      citations: [{ file: 'proof.txt', line: 1, anchor: '本轮已读取的样例' }],
      command: 'node test/integration.test.mjs', exitCode: 0 }],
  }, S), '证据验收')
  await tick()
  const mid = await getState(S)
  assert.equal(mid.acceptance.counts.pass, 1)
  assert.equal(mid.acceptance.items[0].method, 'integration')
  assert.equal(mid.acceptance.items[0].version, version)
  const accepted = await post({ sessionId: S, action: 'gate', payload: { decision: 'pass' } })
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data))
  await verified
  const done = await getState(S)
  assert.equal(done.finished, true)
  assert.equal(done.acceptanceDecision.status, 'passed')
  assert.equal(done.acceptanceDecision.counts.pass, 1)
})

await check('E4：两条实际流程分别导出与预览一致的 Markdown，并拦截条目差异', async () => {
  const stage = 'S4'
  const exportDir = mkdtempSync(join(CWD, 'report-exports-'))
  const exportReport = (sessionId, view, previewEntryIds, reportRevision = view.reportRevision) => post({
    sessionId, action: 'export-report', payload: { flowId: view.id, stage, previewEntryIds, reportRevision },
  })
  const assertConflict = (response, code) => {
    assert.equal(response.status, 409, JSON.stringify(response.data))
    assert.equal(response.data.code, code)
    assert.equal(typeof response.data.error, 'string')
    assert.equal(Object.hasOwn(response.data, 'filename'), false)
    assert.equal(Object.hasOwn(response.data, 'content'), false)
  }
  const files = []
  for (const sessionId of [SESSION, 'sess-proof']) {
    const view = await getState(sessionId)
    assert.equal(view.finished, true)
    // R1：结束态不再输出进行中语义，真实停下的阶段在 endedStage；
    // 导出报告用的仍是这个真实阶段，所以下面 report-target 校验照旧成立。
    assert.equal(view.stage, null)
    assert.equal(view.endedStage, stage)
    const entries = view.reportEntries
    assert.ok(Array.isArray(entries) && entries.length >= 2, '预览必须提供多个可比较的条目')
    assert.equal(typeof view.reportRevision, 'string')
    assert.ok(view.reportRevision)
    const previewEntryIds = entries.map(({ id }) => id)
    assert.equal(new Set(previewEntryIds).size, entries.length, '预览条目 ID 必须唯一')
    const exported = await exportReport(sessionId, view, previewEntryIds)
    assert.equal(exported.status, 200, JSON.stringify(exported.data))
    const { filename, content } = exported.data
    assert.equal(filename, `flowgate-${view.id}-${stage}.md`)
    assert.equal(typeof content, 'string')
    const path = join(exportDir, filename)
    writeFileSync(path, Buffer.from(content, 'utf8'))
    const markdown = readFileSync(path, 'utf8')
    assert.equal(markdown, content)
    const markers = [...markdown.matchAll(/^<!-- flowgate-entry: ([^\r\n]+) -->$/gm)]
    assert.deepEqual(markers.map((marker) => marker[1]), previewEntryIds, '文件条目和预览必须逐项同序一致')
    for (const [index, { id, title, text }] of entries.entries()) {
      const section = markdown.slice(markers[index].index, markers[index + 1]?.index)
      const heading = section.match(/^## (.+)$/m)?.[1]
      assert.ok(heading, `文件条目 ${id} 应包含预览标题`)
      assert.equal(heading.replace(/&#(\d+);/g, (_, codePoint) => String.fromCodePoint(Number(codePoint))), title)
      const body = section.split('\n').filter((line) => line.startsWith('    ')).map((line) => line.slice(4)).join('\n')
      assert.equal(body, text.replace(/\r\n?/g, '\n'), `文件条目 ${id} 应包含完整预览正文`)
    }
    files.push({ filename, markdown })

    const missing = entries.at(-1)
    const remaining = previewEntryIds.slice(0, -1)
    const foreignId = 'e4-entry-from-another-preview'
    assert.ok(!previewEntryIds.includes(foreignId))
    const omitted = await exportReport(sessionId, view, remaining)
    assertConflict(omitted, 'report-preview-mismatch')
    assert.deepEqual(omitted.data.missing, [missing.id])
    assert.deepEqual(omitted.data.extra, [])
    assert.ok(omitted.data.error.includes(missing.id) || omitted.data.error.includes(missing.title), omitted.data.error)
    const extra = await exportReport(sessionId, view, [...previewEntryIds, foreignId])
    assertConflict(extra, 'report-preview-mismatch')
    assert.deepEqual(extra.data.missing, [])
    assert.deepEqual(extra.data.extra, [foreignId])
    assert.ok(extra.data.error.includes(foreignId), extra.data.error)
    const replacement = [...remaining, foreignId]
    assert.equal(replacement.length, previewEntryIds.length)
    const replaced = await exportReport(sessionId, view, replacement)
    assertConflict(replaced, 'report-preview-mismatch')
    assert.deepEqual(replaced.data.missing, [missing.id])
    assert.deepEqual(replaced.data.extra, [foreignId])
    assertConflict(await exportReport(sessionId, view, previewEntryIds, 'stale-revision'), 'report-preview-stale')
  }
  assert.notEqual(files[0].filename, files[1].filename, '不同流程的同阶段报告文件名必须不同')
  assert.ok(files[0].markdown.includes('过期后请求返回 401'))
  assert.ok(!files[0].markdown.includes('读取样例并断言精确文本'))
  assert.ok(files[1].markdown.includes('读取样例并断言精确文本'))
  assert.ok(!files[1].markdown.includes('过期后请求返回 401'))
  console.log('FLOWGATE_E4_EXPORTS ' + files.map(({ filename }) => filename).join(' '))
})

await check('N16：S2 未交件可退回，缺失或过期确认不能清空当前范围', async () => {
  const sessionId = 'sess-n16-rollback'
  const state = () => getState(sessionId)
  const action = (name, payload) => post({ sessionId, action: name, payload })
  const expectedOf = (view) => ({ flowId: view.id, stage: view.stage, revision: view.rollbackRevision })
  const back = (expected) => action('gate', { decision: 'back', to: 'S1', expected })
  async function approveScope(title) {
    const pending = within(call('flowgate_doc', {
      html: '<p>' + title + '</p>',
      scope: {
        files_expected_to_change: ['src/auth/session.ts'], commands: [],
        features: [], out_of_scope_explicitly: [],
        acceptance_criteria: [{ id: 'AC-1', when: '验证结果', then: '呈现正确状态',
          verification: { method: 'manual', procedure: '人工核对状态' } }],
      },
    }, sessionId), title)
    await tick()
    assert.equal((await action('doc', { decision: 'approve' })).status, 200)
    assert.equal((await pending).frozen, true)
    const view = await state()
    assert.equal(view.stage, 'S2')
    assert.equal(view.gate.pending, false)
    assert.match(view.rollbackRevision, /^[0-9a-f]{64}$/)
    return view
  }
  async function rejectWithoutMutation(expected, before) {
    const rejected = await back(expected)
    assert.equal(rejected.status, 409)
    assert.equal(rejected.data.code, 'rollback-stale')
    const after = await state()
    assert.equal(after.stage, before.stage)
    assert.equal(after.rollbackRevision, before.rollbackRevision)
    assert.equal(after.rollbacks.total, before.rollbacks.total)
    assert.deepEqual(after.scope, before.scope)
    assert.equal(after.doc?.html, before.doc?.html)
  }

  await releaseWorkspace(sessionId)
  await call('flowgate_start', { title: 'N16 回退确认', preset: 'fast' }, sessionId)
  const first = await approveScope('首轮文档')
  const firstExpected = expectedOf(first)
  assert.deepEqual(expectedOf(await state()), firstExpected, '重复读取不改变回退版本')
  await rejectWithoutMutation(undefined, first)
  await rejectWithoutMutation({ ...firstExpected, flowId: 'old-flow' }, first)
  const rolledBack = await back(firstExpected)
  assert.equal(rolledBack.status, 200, JSON.stringify(rolledBack.data))
  assert.equal(rolledBack.data.stage, 'S1')
  assert.equal(rolledBack.data.scope.frozen, false)
  assert.ok(!rolledBack.data.doc?.html)
  await rejectWithoutMutation(firstExpected, await state())

  const second = await approveScope('下一轮文档')
  const secondExpected = expectedOf(second)
  assert.equal(secondExpected.flowId, firstExpected.flowId)
  assert.equal(secondExpected.stage, firstExpected.stage)
  assert.notEqual(secondExpected.revision, firstExpected.revision)
  await rejectWithoutMutation(firstExpected, second)

  assert.equal((await action('setGateMode', { mode: 'auto' })).status, 200)
  const beforeSubmit = expectedOf(await state())
  // R2：自动通过模式下的判定发生在交件这一刻，S2 没有阻塞项就直接进 S3——不再先回
  // 一句「已提交」再去等一个不会由人点的按钮。
  const submitted = await host.tools.get('flowgate_gate').execute({ summary: '开发完成' }, execFor(sessionId, 'flowgate_gate', {}))
  assert.equal(submitted.decision, 'pass', JSON.stringify(submitted))
  assert.equal(submitted.autoPassed, true)
  const review = await state()
  assert.equal(review.stage, 'S3')
  assert.notEqual(review.rollbackRevision, beforeSubmit.revision)
  // 交件前的确认单在推进之后作废：拿它回退只会报 stale。
  await rejectWithoutMutation(beforeSubmit, review)
})

await check('state 只根据真实上报的客户端代码指纹核对页面版本', async () => {
  const digest = clientFactoryRevision(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'))
  assert.match(digest, /^[a-f0-9]{64}$/)
  const query = async (revision) => (await stateRoute.fetch({ url: 'http://host/api/flowgate/state?sessionId=sess-proof&clientRevision=' + revision + '&pageId=de54a6e1-b162-42c9-910a-470575847521&viewportWidth=1280&viewportHeight=800' })).json()
  assert.equal((await query(digest)).runtime.status, 'verified')
  assert.equal((await query('f'.repeat(64))).runtime.status, 'mismatch')
  assert.equal((await query(digest)).runtime.status, 'verified')
})

// G38：非法上报必须留痕，不能和「没参与」同值——否则 status 会沉默地把垃圾读成 absent。
await check('非法指纹记 rejected 并清掉旧可信记录，只有完全不带上报才算没参与', async () => {
  const digest = clientFactoryRevision(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'))
  const query = async (revision) => (await stateRoute.fetch({ url: 'http://host/api/flowgate/state?sessionId=sess-proof&clientRevision=' + revision + '&pageId=de54a6e1-b162-42c9-910a-470575847521&viewportWidth=1280&viewportHeight=800' })).json()
  assert.equal((await query(digest)).runtime.status, 'verified')
  const rejected = (await query('invalid')).runtime
  assert.equal(rejected.status, 'unverified', '非法指纹不能被当成已核对')
  assert.equal(rejected.clientStatus, 'unverified', 'rejected 必须与 absent 分开记')
  assert.match(rejected.clientReason, /上报被拒/)
  assert.equal(rejected.clientRevision, '', '非法指纹不能顶替旧的可信指纹')
  assert.equal((await getState('sess-proof')).runtime.clientStatus, 'absent', '完全不带参数才算没参与')
})

// G38/AC-2：factory 标记损坏时客户端没有指纹可报，但仍会带 pageId+viewport 上报。
// 端到端必须念成「页面源码标记缺失」——念成「上报被拒」会把 Agent 引去查上报参数而不是查构建标记。
await check('页面参与了轮询却没有指纹可报时念成源码标记缺失，不是上报被拒', async () => {
  const noMark = await (await stateRoute.fetch({ url: 'http://host/api/flowgate/state?sessionId=sess-proof&pageId=de54a6e1-b162-42c9-910a-470575847521&viewportWidth=1280&viewportHeight=800' })).json()
  assert.equal(noMark.runtime.clientStatus, 'unverified', '参与了但读不懂，不能算没参与')
  assert.match(noMark.runtime.clientReason, /页面源码标记缺失/)
  assert.doesNotMatch(noMark.runtime.clientReason, /指纹不是 64 位十六进制/)
  assert.equal(noMark.runtime.hostStatus, 'verified', '页面侧的问题不能拖累宿主层判定')
  const invalid = await (await stateRoute.fetch({ url: 'http://host/api/flowgate/state?sessionId=sess-proof&clientRevision=zzz&pageId=de54a6e1-b162-42c9-910a-470575847521&viewportWidth=1280&viewportHeight=800' })).json()
  assert.match(invalid.runtime.clientReason, /上报被拒/)
  assert.match(invalid.runtime.clientReason, /指纹不是 64 位十六进制/)
})

await check('布局采集回执绑定内容、页面实例和视口，视口变化会使证据失效', async () => {
  // 此处是宿主 API 契约夹具；矩形来自测试替身，不是实际桌面布局结果。
  const S = 'sess-layout-proof'
  const fixture = 'layout-proof.html'
  const anchor = '<div class="fixture-row">布局回执样例</div>'
  writeFileSync(join(CWD, fixture), anchor, 'utf8')
  await releaseWorkspace(S)
  await call('flowgate_start', { title: '布局回执契约', preset: 'fast' }, S)
  const doc = within(call('flowgate_doc', { html: '<html><body>对齐采集契约</body></html>',
    scope: { files_expected_to_change: [fixture], commands: [], features: [], out_of_scope_explicitly: [],
      acceptance_criteria: [{ id: 'AC-1', when: '显示样例行', then: '与参照左右对齐',
        verification: { method: 'visual', procedure: '从已核对页面采集实际左右边界' } }] },
  }, S), '布局回执文档')
  await tick()
  assert.equal((await post({ sessionId: S, action: 'doc', payload: { decision: 'approve' } })).status, 200)
  await doc
  const dev = within(call('flowgate_gate', {}, S), '布局回执开发门禁')
  await tick()
  assert.equal((await post({ sessionId: S, action: 'gate', payload: { decision: 'pass' } })).status, 200)
  await dev
  // 判 pass 的角度要有本轮读取痕迹（G63）：这条用例验的是布局回执绑定，不是读取判定。
  await guard('read', { file_path: fixture }, S)
  const review = within(call('flowgate_review', { angles: [{ id: 'correctness', name: '正确性', verdict: 'pass', findings: [] }] }, S), '布局回执评审')
  await tick()
  assert.equal((await post({ sessionId: S, action: 'gate', payload: { decision: 'pass' } })).status, 200)
  await review
  const digest = clientFactoryRevision(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'))
  const pageId = 'a6ac4d37-b034-4bdf-b622-6c72b74c6083'
  const page = async (width = 1280) => (await stateRoute.fetch({ url: 'http://host/api/flowgate/state?sessionId=' + S + '&clientRevision=' + digest + '&pageId=' + pageId + '&viewportWidth=' + width + '&viewportHeight=800' })).json()
  const view = await page()
  assert.equal(view.runtime.status, 'verified')
  const viewport = { width: 1280, height: 800 }
  const measurements = [{ element: '.fixture-row', reference: 'fixture-reference', left: 10, right: 400, referenceLeft: 10, referenceRight: 400 }]
  const payload = { version: view.snapshot.id, pageId, clientRevision: digest, viewport, measurements }
  assert.equal((await post({ sessionId: S, action: 'layout-evidence', payload: { ...payload, pageId: 'wrong-page' } })).status, 409)
  assert.equal((await post({ sessionId: S, action: 'layout-evidence', payload: { ...payload, version: '0'.repeat(64) } })).status, 409)
  assert.equal((await post({ sessionId: S, action: 'layout-evidence', payload: { ...payload, measurements: [{ ...measurements[0], right: 10 }] } })).status, 409)
  const captured = await post({ sessionId: S, action: 'layout-evidence', payload })
  assert.equal(captured.status, 200, JSON.stringify(captured.data))
  const receipt = captured.data.layoutEvidence
  assert.equal(receipt.version, view.snapshot.id)
  assert.equal(receipt.pageId, pageId)
  const test = within(call('flowgate_test', { directions: [{ id: 'smoke', name: '布局取证契约', points: [{ point: '验证回执绑定', result: 'pass' }] }],
    acceptance: [{ ac: 'AC-1', status: 'pass', method: 'visual', version: view.snapshot.id,
      evidence: '宿主 API 契约夹具已核验采集回执绑定，不代表真实桌面测量。', evidenceId: receipt.id,
      citations: [{ file: fixture, line: 1, anchor }],
      runtime: { hostRevision: view.runtime.hostRevision, clientRevision: digest, pageId, viewport }, measurements }],
  }, S), '布局回执验收')
  await tick()
  assert.equal((await page()).acceptance.counts.pass, 1)
  assert.equal((await page(1024)).acceptance.counts.uncovered, 1, '同代码不同视口不能沿用测量')
  assert.equal((await post({ sessionId: S, action: 'gate', payload: { decision: 'pass' } })).status, 409)
  assert.equal((await page()).acceptance.counts.pass, 1)
  assert.equal((await post({ sessionId: S, action: 'gate', payload: { decision: 'pass' } })).status, 200)
  await test
  const done = await page()
  assert.equal(done.acceptanceDecision.status, 'passed')
  assert.ok(done.reportEntries.some(({ title }) => title === 'AC 已验证 · AC-1'))
  const exported = await post({ sessionId: S, action: 'export-report', payload: {
    // R1：与客户端同一读法（lib/client.js 的 view.endedStage ?? view.stage）：
    // 结束态 stage 为 null，导出报告要拿真实停下的阶段。
    flowId: done.id, stage: done.endedStage ?? done.stage, reportRevision: done.reportRevision,
    previewEntryIds: done.reportEntries.map(({ id }) => id),
  } })
  assert.equal(exported.status, 200, JSON.stringify(exported.data))
  assert.ok(exported.data.content.includes('## AC 已验证 &#183; AC&#45;1'))
})

// G19 情况三：回执按时间滚动淘汰时，第 21 张采集之后第一张悄悄失效，
// 下一轮核算把一条已经通过的视觉验收倒退回 uncovered，而且没有任何地方说明原因。
// 规则改成「引用保护」：还挂在验收记录上的回执一条都不丢，只有没人引用的旧回执才让位。
await check('视觉回执按引用保护：采集超过上限也不让已通过的验收倒退回未覆盖', async () => {
  const S = 'sess-layout-retention'
  const fixture = 'layout-retention.html'
  const anchor = '<div class="fixture-row">保留回执样例</div>'
  writeFileSync(join(CWD, fixture), anchor, 'utf8')
  await call('flowgate_start', { title: '回执保留策略', preset: 'fast' }, S)
  const doc = within(call('flowgate_doc', {
    html: '<html><body>回执保留策略</body></html>',
    scope: {
      files_expected_to_change: [fixture], commands: [], features: [], out_of_scope_explicitly: [],
      acceptance_criteria: [{ id: 'AC-1', when: '显示样例行', then: '与参照左右对齐',
        verification: { method: 'visual', procedure: '从已核对页面采集实际左右边界' } }],
    },
  }, S), '回执保留文档')
  await tick()
  assert.equal((await post({ sessionId: S, action: 'doc', payload: { decision: 'approve' } })).status, 200)
  await doc
  const dev = within(call('flowgate_gate', {}, S), '回执保留开发门禁')
  await tick()
  assert.equal((await post({ sessionId: S, action: 'gate', payload: { decision: 'pass' } })).status, 200)
  await dev
  // 同上：读取痕迹只补事实，不影响这条用例要验的回执保留行为。
  await guard('read', { file_path: fixture }, S)
  const review = within(call('flowgate_review', { angles: [{ id: 'correctness', name: '正确性', verdict: 'pass', findings: [] }] }, S), '回执保留评审')
  await tick()
  assert.equal((await post({ sessionId: S, action: 'gate', payload: { decision: 'pass' } })).status, 200)
  await review

  const digest = clientFactoryRevision(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'))
  const pageId = 'c1f0f5e2-6a3d-4a5f-9d0e-2f5a1b7c9d31'
  const page = async () => (await stateRoute.fetch({ url: 'http://host/api/flowgate/state?sessionId=' + S + '&clientRevision=' + digest + '&pageId=' + pageId + '&viewportWidth=1280&viewportHeight=800' })).json()
  const view = await page()
  assert.equal(view.runtime.status, 'verified')
  const viewport = { width: 1280, height: 800 }
  const measurements = [{ element: '.fixture-row', reference: 'fixture-reference', left: 10, right: 400, referenceLeft: 10, referenceRight: 400 }]
  const capture = () => post({ sessionId: S, action: 'layout-evidence', payload: { version: view.snapshot.id, pageId, clientRevision: digest, viewport, measurements } })

  const first = await capture()
  assert.equal(first.status, 200, JSON.stringify(first.data))
  const pinned = first.data.layoutEvidence.id

  // 先把第一张回执挂进验收记录，再开始海量采集——这正是滚动淘汰会出事的地方。
  // 门禁会挂起等用户点按钮，这里不 await（await 会一直等到超时），先拿住 promise。
  const test = call('flowgate_test', {
    directions: [{ id: 'smoke', name: '回执保留', points: [{ point: '视觉验收先通过', result: 'pass' }] }],
    acceptance: [{ ac: 'AC-1', status: 'pass', method: 'visual', version: view.snapshot.id,
      evidence: '夹具核验了首张回执与当前页面实例一致。', evidenceId: pinned,
      citations: [{ file: fixture, line: 1, anchor }],
      runtime: { hostRevision: view.runtime.hostRevision, clientRevision: digest, pageId, viewport }, measurements }],
  }, S)
  await tick()
  assert.equal((await page()).acceptance.counts.pass, 1)

  let last = null
  for (let index = 0; index < 200; index += 1) {
    last = await capture()
    assert.equal(last.status, 200, JSON.stringify(last.data))
  }
  assert.equal(last.data.layoutEvidenceKept, 200, '保留总数必须停在上限，不能无限增长')
  assert.equal(last.data.layoutEvidenceLimit, 200)
  assert.ok(last.data.layoutEvidenceEvicted.length >= 1, '淘汰发生了就必须报出来，不能悄悄少一条')
  assert.equal(last.data.layoutEvidenceEvicted.includes(pinned), false, '还挂在验收记录上的回执不能被淘汰')

  const after = await page()
  assert.equal(after.acceptance.counts.pass, 1, '采集更多回执不能让已通过的视觉验收倒退回未覆盖')
  assert.equal(after.runtime.layoutEvidence.some((item) => item.id === pinned), true)
  assert.ok(after.runtime.layoutEvidence.length <= 200)

  // 证据还在，S4 门禁就照常放行；收尾把挂起的调用接回来，别让它悬着。
  assert.equal((await post({ sessionId: S, action: 'gate', payload: { decision: 'pass' } })).status, 200)
  await test
  assert.equal((await page()).acceptanceDecision.status, 'passed')
})

await check('flowgate_review_run 为每个角度 spawn 只读子代理并带上开发规则', async () => {
  const S = 'sess-rev'
  await call('flowgate_start', { title: '子代理评审', preset: 'fast' }, S)
  const docPending = within(call('flowgate_doc', {
    html: '<!doctype html><html><body>子代理评审</body></html>',
    scope: {
      files_expected_to_change: ['src/auth/session.ts'],
      commands: [],
      features: [{ id: 'F-1', what: '会话过期检测', done_when: '过期后返回 401' }],
      out_of_scope_explicitly: [],
      acceptance_criteria: [{ id: 'AC-1', when: '会话过期', then: '返回 401',
        verification: { method: 'manual', procedure: '用已过期的会话发送请求，核对响应状态码' } }],
    },
  }, S), 'flowgate_doc 子代理流程')
  await tick()
  await post({ sessionId: S, action: 'doc', payload: { decision: 'approve' } })
  await docPending

  const gatePending = within(call('flowgate_gate', {}, S), 'flowgate_gate 子代理流程')
  await tick()
  await post({ sessionId: S, action: 'gate', payload: { decision: 'pass' } })
  await gatePending

  host.spawns.length = 0
  const reviewPending = within(call('flowgate_review_run', {}, S), 'flowgate_review_run')
  await tick()

  const view = await getState(S)
  assert.equal(view.review.angles.length, 2, 'fast 档应有两个评审角度')
  assert.equal(view.review.blocking, 0)
  assert.equal(host.spawns.length, 2, '每个角度各 spawn 一个子代理')

  const reviewSpawn = host.spawns.find((item) => String(item.request.label).includes('正确性'))
  assert.ok(reviewSpawn, '应有正确性角度的子代理')
  assert.equal(reviewSpawn.provider, 'spawn')
  assert.equal(reviewSpawn.request.delivery, 'caller')
  assert.ok(reviewSpawn.request.childId, '必须预留真实 childId')
  assert.equal(reviewSpawn.request.toolFilter, undefined, '新协议不发送旧 toolFilter')
  assert.equal(reviewSpawn.request.parent.session.header.id, S)
  assert.ok(host.spawns.every((item) => item.released), '每次 activation 都应释放：' + JSON.stringify(view.review.angles))
  assert.equal(mod.currentService().childOwner.size, 0, '停止成功后解绑只读会话')
  assert.equal(view.review.angles[0].findings[0].file, 'src/auth/session.ts', '必须实际采用子代理报告')
  // PRD 4.5：正确性角度会逐条核对用户定义的开发规则。
  const prompt = reviewSpawn.request.prompt[0].text
  assert.match(prompt, /用户定义的开发规则/)
  assert.match(prompt, /只改 scope 内的文件/)

  const res = await post({ sessionId: S, action: 'gate', payload: { decision: 'skip' } })
  assert.equal(res.status, 200)
  const value = await reviewPending
  assert.equal(value.decision, 'skip')
  assert.equal(value.next, 'S4')
})

await check('Hub 成员摘要与分页计数一致，分页包含完成及活跃流程', async () => {
  const members = await postHubApi('members', {})
  assert.equal(members.status, 200)
  assert.equal(typeof members.data.revision, 'string')
  assert.equal(members.data.members.length, 1, '重复添加同一个工作区不会新增成员')
  const [member] = members.data.members
  assert.equal(member.id, workspaceId)
  assert.equal(member.path, CWD)
  assert.equal(Object.hasOwn(member, 'flows'), false)
  assert.equal(typeof member.waitingCount, 'number')

  const page = await postHubApi('flows', { workspaceId, pageSize: 50 })
  assert.equal(page.status, 200)
  assert.equal(member.flowCount, page.data.total)
  assert.equal(member.activeCount, page.data.flows.filter((flow) => !flow.finished && !flow.cancelled).length)
  const completedFlow = page.data.flows.find((flow) => flow.sessionId === SESSION && flow.finished)
  assert.ok(completedFlow, '必须包含本会话已完成的流程')
  assert.equal(completedFlow.stage, 'S4')
  assert.equal(completedFlow.stageLabel, '测试')
  assert.ok(completedFlow.brief.length <= 200, '列表摘要应截断长需求')
  assert.equal(completedFlow.summary, undefined, 'Hub 列表不带整理稿')
  assert.deepEqual(page.data.currentFlow, page.data.flows.find((flow) => !flow.finished && !flow.cancelled))
  assert.ok(page.data.currentFlow, '必须包含活跃流程')

  const one = await postHubApi('flows', { workspaceId, page: page.data.total, pageSize: 1 })
  assert.equal(one.status, 200)
  assert.deepEqual(one.data.currentFlow, page.data.currentFlow, '当前流程摘要独立于页码和每页条数')
  const query = new URLSearchParams({ sessionId: completedFlow.sessionId, flowId: completedFlow.id, workspaceId })
  const detail = await stateRoute.fetch({ url: 'http://host/api/flowgate/state?' + query })
  assert.equal(detail.status, 200)
  assert.equal((await detail.json()).id, completedFlow.id)

  const cleared = await postHubApi('rules', { workspaceId, rules: null })
  assert.equal(cleared.status, 200)
  assert.equal(cleared.data.rules.configured, false)
  assert.equal(cleared.data.rules.ids.length, 5)
  for (const stage of ['S1', 'S3', 'S4']) assert.equal(cleared.data.rules.stages[stage].configured, true)
})

await check('Hub 按工作区 ID 和名单修订号移除成员', async () => {
  const before = await postHubApi('members', {})
  assert.equal(before.status, 200)
  const removed = await postHubApi('remove', { workspaceId, revision: before.data.revision })
  assert.equal(removed.status, 200)
  assert.notEqual(removed.data.revision, before.data.revision)
  const after = await postHubApi('members', {})
  assert.equal(after.status, 200)
  assert.deepEqual(after.data.members, [])
  assert.equal(after.data.revision, removed.data.revision)
})

// 这条性质原先由 runner 里「跑两遍整套集成」的用例守着，代价是 12.6 秒。夹具目录是否
// 独立、流程库是否落在夹具内部，本进程自己就能核对，不必再起第二个自己。
await check('夹具使用独立临时目录，流程库落在夹具内部', async () => {
  assert.ok(CWD.startsWith(tmpdir()), '夹具必须建在系统临时目录下：' + CWD)
  assert.match(CWD, /flowgate-integration-/)
  assert.equal(process.env.DSH_FLOWGATE_HOME, join(CWD, 'hub-home'), '流程库必须落在本次夹具里，两个进程才不会共用一份状态')
  assert.ok(existsSync(CWD), '夹具目录在本进程内必须存在（退出时由 exit 钩子清理）')
  assert.notEqual(CWD, mkdtempSync(join(tmpdir(), 'flowgate-integration-')), '每次运行的夹具目录必须唯一')
})

if (PREVIOUS_HUB_HOME === undefined) delete process.env.DSH_FLOWGATE_HOME
else process.env.DSH_FLOWGATE_HOME = PREVIOUS_HUB_HOME
console.log('\n全部通过：' + passed + ' 项')
