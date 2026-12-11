import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../../lib/index.js'
import { readEvents } from '../../lib/store.js'

// 独立假宿主只暴露新版 subagents 契约；不调用或导出生产内部辅助函数。
export const WAIT_MS = 2500
// 交件工具（立即返回）与等签收工具（挂起）已拆开，夹具按旧语义把它们串起来。
export const SUBMIT_TOOLS = new Set(['flowgate_doc', 'flowgate_gate', 'flowgate_review', 'flowgate_test'])
export function uncoveredReasonsOf(view) {
  return Object.fromEntries(view.evidenceState
    .filter(({ status }) => status === 'missing')
    .map(({ id, reason }) => [id, reason || '测试夹具未提交验收标准执行证据']))
}

export const defer = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  promise.catch(() => {})
  return { promise, resolve, reject }
}
export const turn = () => new Promise((resolve) => setImmediate(resolve))
export async function within(promise, label) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error('等待超时：' + label)), WAIT_MS) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
export async function eventually(predicate, label) {
  const deadline = Date.now() + WAIT_MS
  do {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  } while (Date.now() < deadline)
  assert.fail('条件未满足：' + label)
}
export function observe(promise) {
  const state = { settled: false, outcome: undefined }
  state.promise = promise.then(
    (value) => { state.settled = true; return (state.outcome = { ok: true, value }) },
    (error) => { state.settled = true; return (state.outcome = { ok: false, error }) },
  )
  return state
}
export function reportFor(spec, expectedPoints = [], checkedFiles = [], readEvidence = []) {
  const report = spec.label.startsWith('测试')
    ? { points: expectedPoints.map((point, index) => ({
      point, result: ['pass', 'fail', 'uncovered'][index % 3], detail: 'fixture evidence',
    })) }
    : { verdict: 'advisory', suggestUpgrade: false, checkedFiles,
      readEvidence, findings: [
      // 发现现在要带能对上的证据：design 类给出文件里逐字存在的一行与冲突的约定。
      { file: 'src/auth/session.ts', kind: 'design', evidence: 'fixture', summary: 'fixture finding', severity: 'MINOR',
        basis: { quote: 'fixture source', conflict: '缺少失败路径的注释' } },
    ] }
  return { stopReason: 'completed', output: [{ type: 'text', text: JSON.stringify(report) }] }
}

export function reportForActivation(activation) {
  return reportFor(activation.spec, activation.points, activation.checkedFiles, activation.readEvidence)
}

export function makeHost(options = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'flowgate-subagents-'))
  mkdirSync(join(cwd, 'src', 'auth'), { recursive: true })
  writeFileSync(join(cwd, 'src', 'auth', 'session.ts'), 'fixture source\n')
  const sessionId = 'parent-' + cwd.split(/[\\/]/).pop()
  const parent = { session: { header: { id: sessionId, cwd } } }
  const shutdown = new AbortController()
  const definitions = new Map()
  const routes = new Map()
  const listeners = new Map()
  const guards = []
  const effects = []
  const pending = []
  const activations = []
  const providerLookups = []
  const oldCalls = []
  const fixtureErrors = []
  const capture = async (callback) => {
    try { return await callback() } catch (error) {
      if (error?.code === 'ERR_ASSERTION') fixtureErrors.push(error)
      throw error
    }
  }
  const visible = new Set([
    'read', 'ops_stat', 'ops_diff', 'ops_grep', 'ops_glob',
    'write', 'edit', 'str_replace_editor', 'ops_write_file', 'ops_edit_file', 'ops_remove',
    'ops_batch', 'ops_copy', 'ops_move', 'ops_replace', 'bash', 'ops_bash', 'run_code',
    'subagent', 'subagent_fork', 'send_message', 'schedule_create', 'schedule_edit',
    'unknown_plugin_tool', 'ops_load_sdk', 'suggest_workspace_rule',
  ])
  let host
  const provider = options.nonContinuable ? {} : { prepareContinuable() {} }
  const subagents = {
    getProvider(name) {
      providerLookups.push(name)
      if (options.providerThrows) throw new Error('fixture provider lookup failed')
      return options.noProvider || name !== 'spawn' ? undefined : provider
    },
    startActivation(spec) {
      return capture(async () => {
        const activation = {
          spec, childId: spec.childId, result: defer(), disposeCalls: 0, stopped: false,
        }
        activations.push(activation)
        if (spec.label.startsWith('测试')) {
          const direction = (await host.state()).directions.find((item) => spec.label === '测试：' + item.name)
          assert.ok(direction, '测试 activation 必须对应公开方向')
          activation.points = direction.points
        }
        if (options.onStart) await options.onStart(activation, host)
        if (spec.label.startsWith('评审') && !options.skipRead) {
          try {
            const file = 'src/auth/session.ts'
            const response = await host.childSdk(spec.childId).read({ file_path: file })
            const content = response.content.trim()
            activation.checkedFiles = [file]
            activation.readEvidence = [{ file, firstLine: content, lastLine: content }]
          } catch { activation.checkedFiles = []; activation.readEvidence = [] }
        }
        if (options.startFails) throw new Error('fixture start failed')
        if (options.receiptGate) await options.receiptGate.promise
        if (!options.manualResult) {
          if (options.executionFails) activation.result.reject(new Error('fixture execution failed'))
          else activation.result.resolve(options.response ? options.response(activation) : reportFor(spec, activation.points, activation.checkedFiles, activation.readEvidence))
        }
        return {
          childId: spec.childId,
          name: 'child-' + activations.length,
          messageId: 'message-' + activations.length,
          result: activation.result.promise,
          async dispose() {
            activation.disposeCalls += 1
            if (options.onDispose) await capture(() => options.onDispose(activation, host))
            if (options.disposeGate) await options.disposeGate.promise
            if (options.cleanupFails) throw new Error('fixture cleanup failed')
            activation.stopped = true
            activation.result.resolve({ stopReason: 'aborted', output: [] })
          },
        }
      })
    },
  }
  if (options.legacyOnly) {
    delete subagents.getProvider
    delete subagents.startActivation
    subagents.list = () => { oldCalls.push('list'); throw new Error('旧 list 不应调用') }
    subagents.start = () => { oldCalls.push('start'); throw new Error('旧 start 不应调用') }
  }
  if (options.noGetProvider) delete subagents.getProvider
  if (options.noStartActivation) delete subagents.startActivation

  const tools = {
    register(definition) { definitions.set(definition.name, definition); return () => {} },
    get(name) { return definitions.get(name) ?? (visible.has(name) ? { name } : undefined) },
    list() { return [...definitions.values(), ...[...visible].map((name) => ({ name }))] },
  }
  if (!options.noGuard) tools.guard = (guard) => {
    guards.push(guard)
    return () => { const index = guards.indexOf(guard); if (index >= 0) guards.splice(index, 1) }
  }
  const ctx = {
    inject(_names, callback) { callback(ctx) },
    effect(callback) { const dispose = callback(); if (typeof dispose === 'function') effects.push(dispose); return dispose },
    on(name, listener) {
      const entries = listeners.get(name) ?? []
      entries.push(listener)
      listeners.set(name, entries)
      return () => { const index = entries.indexOf(listener); if (index >= 0) entries.splice(index, 1) }
    },
    get(name) {
      if (name === 'subagents') return options.noService ? undefined : subagents
      if (name === 'sessions') return { get: (id) => ({ header: { id, cwd } }) }
      if (name === 'agents') return { get: () => ({ followup() {} }) }
      if (name === 'shell') return {
        resolve: (request) => request,
        run: async () => ({
          exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 0,
          stdout: { text: ' M src/auth/session.ts\n---numstat---\n1\t0\tsrc/auth/session.ts\n', truncated: false },
          stderr: { text: '', truncated: false },
        }),
      }
      return undefined
    },
    tools,
    connection: { fetch: { register(spec) { routes.set(spec.path, spec); return () => {} } } },
    workingDirectory: { ensure: async () => cwd },
  }
  const execFor = (name, args, id, signal) => ({
    name, arguments: args, signal,
    agent: id === sessionId ? parent : { session: { header: { id, cwd } } },
  })
  async function checkExec(exec, finalOnly = false) {
    const chain = listeners.get('tools/pre-execute') ?? []
    const next = async (index) => index >= chain.length
      ? { kind: 'allow' }
      : chain[index](exec, () => next(index + 1))
    // 模拟宿主不可被普通 pre-execute allow 覆盖的最终守卫。
    const before = finalOnly ? { kind: 'allow' } : await next(0)
    if (before.kind === 'deny') return before
    for (const guard of guards) {
      const verdict = await guard(exec)
      const reason = typeof verdict === 'string' ? verdict : verdict?.reason
      if (reason) return { kind: 'deny', reason }
    }
    return before
  }
  host = {
    cwd, sessionId, parent, activations, guards, oldCalls, providerLookups, fixtureErrors,
    childSdk(id) {
      let loaded = false
      const access = async (name, args) => {
        if (name === 'ops_read_files' && !loaded) throw new TypeError('tools.ops_read_files is not a function')
        const verdict = await host.check(name, args, id, true)
        if (verdict.kind !== 'allow') throw new Error(verdict.reason)
        if (options.readFails) throw new Error('fixture read failed')
        const path = args.file_path ?? args.files?.[0]?.path
        return { path, content: readFileSync(join(cwd, path), 'utf8') }
      }
      const sdk = {
        read: (args) => access('read', args),
        async ops_load_sdk(args) {
          const verdict = await host.check('ops_load_sdk', args, id, true)
          if (verdict.kind !== 'allow') throw new Error(verdict.reason)
          if (args.tools.includes('read_files')) {
            loaded = true
            sdk.ops_read_files = (args) => access('ops_read_files', args)
          }
        },
      }
      return sdk
    },
    check(name, args = {}, id = sessionId, finalOnly = false) {
      return checkExec(execFor(name, args, id, undefined), finalOnly)
    },
    call(name, args = {}, options = {}) {
      const signal = options.signal ? AbortSignal.any([shutdown.signal, options.signal]) : shutdown.signal
      const run = async (toolName, toolArgs) => {
        const exec = execFor(toolName, toolArgs, options.sessionId ?? sessionId, signal)
        const verdict = await checkExec(exec)
        if (verdict?.kind === 'deny') throw new Error(verdict.reason)
        const definition = definitions.get(toolName)
        assert.ok(definition, '工具必须注册：' + toolName)
        return { value: await definition.execute(toolArgs, exec) }
      }
      const promise = (async () => {
        const { value } = await run(name, args)
        // G35 第四层：交件工具立即返回 submitted，等签收由 flowgate_wait 承担。
        // 本文件的用例验的是「交件之后门禁怎么走」，所以夹具替用例补上等签收这一步；
        // 拆分本身（交件不等、wait 才中断）在 test/host.test.mjs 的专项用例里单独断言。
        if (!SUBMIT_TOOLS.has(name) || value?.decision !== 'submitted') return value
        const waitArgs = value.gateId ? { gateId: value.gateId } : {}
        return (await run('flowgate_wait', waitArgs)).value
      })()
      pending.push(promise)
      promise.catch(() => {})
      return promise
    },
    async state() {
      const route = routes.get('/api/flowgate/state')
      const response = await route.fetch(new Request('http://host/api/flowgate/state?sessionId=' + encodeURIComponent(sessionId)))
      assert.equal(response.status, 200)
      return response.json()
    },
    async requestAction(action, payload = {}) {
      const route = routes.get('/api/flowgate/action')
      const response = await route.fetch(new Request('http://host/api/flowgate/action', {
        method: 'POST', body: JSON.stringify({ sessionId, action, payload }),
      }))
      return { status: response.status, body: await response.json() }
    },
    async action(action, payload = {}) {
      const response = await host.requestAction(action, payload)
      assert.equal(response.status, 200, JSON.stringify(response.body))
      return response.body
    },
    async hub(route, body) {
      const endpoint = routes.get('/api/flowgate/hub/' + route)
      const response = await endpoint.fetch(new Request('http://host/api/flowgate/hub/' + route, {
        method: 'POST', body: JSON.stringify(body),
      }))
      return { status: response.status, body: await response.json() }
    },
    async advance(stage = 'S3', { reviewDecision = 'pass', criteria, commands = [] } = {}) {
      await host.call('flowgate_start', { title: '新版子代理黑盒回归', preset: 'fast' })
      // 这套黑盒用例验证每步都要人点的手动门禁；fast 档默认自动通过，这里显式切回来。
      await host.action('setGateMode', { mode: 'manual' })
      const verification = commands.length
        ? { method: 'unit', procedure: '运行清单中的测试命令并检查退出码', commands }
        : { method: 'manual', procedure: '运行夹具并查看执行结果' }
      const doc = host.call('flowgate_doc', {
        html: '<!doctype html><html><body>fixture requirements</body></html>',
        // 这套黑盒用例验子代理与门禁，追问内容给一份能过校验的清单。
        decisions: [{ question: '这次要改到什么程度？', answer: '把追问纪律写进工具文案与提交校验' }],
        assumptions: [],
        open_questions: [],
        scope: {
          files_expected_to_change: ['src/auth/session.ts'], commands, features: [{ id: 'F-1', what: 'fixture', done_when: '夹具跑通' }],
          out_of_scope_explicitly: [], acceptance_criteria: criteria ?? [{ id: 'AC-1', when: '运行', then: '可验证', verification }],
        },
      })
      await eventually(async () => (await host.state()).waitingKind === 'doc', '文档待确认')
      await host.action('doc', { decision: 'approve' })
      await within(doc, '批准文档')
      const dev = host.call('flowgate_gate', {})
      await eventually(async () => (await host.state()).waitingKind === 'gate', '开发门禁')
      await host.action('gate', { decision: 'pass' })
      await within(dev, '开发完成')
      if (stage === 'S4') {
        // 判 pass 的角度要有本轮读取痕迹（G63）：夹具补一次守卫放行，用例验的是子代理与门禁。
        await host.check('read', { file_path: 'src/auth/session.ts' })
        const review = host.call('flowgate_review', { angles: [{ id: 'correctness', name: '正确性', verdict: 'pass', findings: [] }] })
        await eventually(async () => (await host.state()).waitingKind === 'gate', '评审门禁')
        await host.action('gate', { decision: reviewDecision })
        await within(review, '评审完成')
      }
      assert.equal((await host.state()).stage, stage)
    },
    // 这些传输/权限夹具没有实际 AC 执行证据；S4 默认明确跳过，不冒充验收通过。
    // 跳过与通过走同一套校验，所以缺口要显式接受，否则这些夹具都会被 409 拦住。
    async complete(kind, promise, payload = kind === 'test' ? { decision: 'skip', acceptUncovered: true } : { decision: 'pass' }) {
      const field = kind === 'review' ? 'review' : 'test'
      // 等的是「报告落盘」，不是「门正在等」：报告自己没站住时交件侧判
      // needs-revision、门禁不开（N10），而「跳过评审」对这样一份报告仍然合法。
      await eventually(async () => Boolean((await host.state())[field]), field + '报告落盘')
      const before = await host.state()
      const closure = kind === 'test' && ['pass', 'skip'].includes(payload.decision)
        ? {
            testId: before.closureDecision.testId,
            // 缺口凭据由视图签发：夹具从 state() 取，和界面点按钮走同一条路。
            ...(before.gapTicket ? { gateId: before.gate.request.id, gapTicket: before.gapTicket } : {}),
            ...(before.test.excluded ? { acceptExcluded: true } : {}),
            ...(payload.acceptUncovered ? { uncoveredReasons: uncoveredReasonsOf(before) } : {}),
          }
        : {}
      await host.action('gate', { ...closure, ...payload })
      const value = await within(promise, field + '运行返回')
      return { before, value }
    },
    async close() {
      shutdown.abort()
      options.receiptGate?.resolve()
      options.disposeGate?.resolve()
      for (const activation of activations) activation.result.resolve({ stopReason: 'aborted', output: [] })
      await Promise.allSettled(pending.map((promise) => within(promise, 'fixture teardown')))
      for (const dispose of effects.reverse()) await dispose()
      rmSync(cwd, { recursive: true, force: true })
    },
  }
  apply(ctx)
  return host
}
export async function fixture(options, body) {
  const host = makeHost(options)
  try {
    await body(host)
    if (host.fixtureErrors.length) throw host.fixtureErrors[0]
  } finally { await host.close() }
}
