import assert from 'node:assert/strict'
import { run } from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, markPreexistingChanges, parseChanges } from '../lib/index.js'
import { gateBlockers } from '../lib/flow.js'
import { dataRoot, readEvents, storeRoot } from '../lib/store.js'
import { readSnapshots } from '../lib/snapshot.js'
import { readWardHistory } from '../lib/sqlite-store.js'

// 在当前进程运行真实夹具断言。交件里的 command 用于校验冻结范围的报告契约。
async function runAcceptanceFixture(cwd, host) {
  const tests = run({ files: [join(cwd, 'test', 'app.test.mjs')], isolation: 'none' })
  let summary
  for await (const event of tests) {
    if (event.type === 'test:fail') assert.fail(event.data.details.error)
    if (event.type === 'test:summary') summary = event.data
  }
  assert.ok(summary?.success && summary.counts.passed > 0, '验收夹具必须实际通过')
  const command = 'node --test test/app.test.mjs'
  host.emit(host.execOf('ops_bash', { command }), { isError: false, value: { exitCode: 0 } })
  return 0
}

// ---------------------------------------------------------------------------
// 门禁模式：auto 没有阻塞项就放行，manual 每一步都等确认。
// 本文件只覆盖新模式本身；每一步都停的旧语义在 host.test.mjs 里。
// ---------------------------------------------------------------------------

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

function makeHost(cwd, sessionId, reviewFindingsFor, gitStatus = () => ' M src/app.js\n---numstat---\n1\t0\tsrc/app.js\n') {
  const tools = new Map()
  const routes = []
  const handlers = new Map()
  let guard
  const subagents = {
    getProvider(name) { return name === 'spawn' ? { prepareContinuable() {} } : undefined },
    async startActivation({ childId, label }) {
      const checkedFiles = cleanScope().files_expected_to_change
      // 通过宿主注册的最终守卫发起读取，生成生产代码核对的读取痕迹。
      const readEvidence = checkedFiles.map((file) => {
        const attempt = execOf('read', { file_path: file }, undefined, childId)
        assert.equal(guard(attempt), undefined, file)
        const lines = readFileSync(join(cwd, file), 'utf8').trim().split(/\r?\n/)
        return { file, firstLine: lines[0], lastLine: lines.at(-1) }
      })
      const text = JSON.stringify({ verdict: 'advisory', checkedFiles, readEvidence, findings: reviewFindingsFor(label) })
      return {
        childId,
        result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text }] }),
        async dispose() {},
      }
    },
  }
  const shell = {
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
        // 变更摘要必须带 numstat 段，否则插件判「git 没正常返回」，快照不完整、S2 不会自动放行。
        stdout: { text: await gitStatus(), truncated: false },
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
      if (name === 'shell') return shell
      if (name === 'subagents' && reviewFindingsFor) return subagents
      if (name === 'sessions') return { get: (id) => ({ header: { id, cwd } }) }
      if (name === 'agents') return { get: (id) => ({ followup: () => {} }) }
      return undefined
    },
    tools: {
      guard(check) {
        guard = check
        return () => { guard = undefined }
      },
      register(definition) {
        tools.set(definition.name, definition)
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
  }
  apply({ inject: (_names, cb) => cb(scoped) })

  const execOf = (name, args, signal, id = sessionId) => ({
    name,
    arguments: args,
    agent: { session: { header: { id, cwd } } },
    signal,
  })

  // flowgate_doc 必须交代追问结果；这套用例验门禁模式，追问内容给一份默认清单。
  const GRILL = {
    decisions: [{ question: '这次要改到什么程度？', answer: '把追问纪律写进工具文案与提交校验' }],
    assumptions: [],
    open_questions: [],
  }
  // G35 第四层：交件工具立即返回 submitted，等签收由 flowgate_wait 承担。
  // 本文件的用例验的是「门禁模式决定流程走到哪」，所以夹具替用例补上等签收这一步；
  // 拆分本身（交件不等、wait 才中断）在 test/host.test.mjs 的专项用例里单独断言。
  const SUBMIT_TOOLS = new Set(['flowgate_doc', 'flowgate_gate', 'flowgate_review', 'flowgate_test'])
  const chainWait = (name, result) => {
    if (!SUBMIT_TOOLS.has(name) || result?.decision !== 'submitted') return Promise.resolve(result)
    const definition = tools.get('flowgate_wait')
    assert.ok(definition, '工具未注册：flowgate_wait')
    const waitArgs = result.gateId ? { gateId: result.gateId } : {}
    return definition.execute(waitArgs, execOf('flowgate_wait', waitArgs))
  }
  const tool = (name, args, opts = {}) => {
    const definition = tools.get(name)
    assert.ok(definition, '工具未注册：' + name)
    const prepared = name === 'flowgate_doc' ? { ...GRILL, ...args } : args
    return Promise.resolve(definition.execute(prepared, execOf(name, prepared, opts.signal)))
      .then((result) => opts.wait === false ? result : chainWait(name, result))
  }

  const request = async (path, body) => {
    const pathname = path.split('?')[0]
    const spec = routes.find((r) => r.path === pathname)
    assert.ok(spec, '路由未注册：' + pathname)
    const init = body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }
    const response = await spec.fetch(new Request('http://host' + path, init))
    return { status: response.status, body: await response.json() }
  }

  const state = async () => (await request('/api/flowgate/state?sessionId=' + sessionId)).body
  const act = (action, payload) => request('/api/flowgate/action', { sessionId, action, payload })
  // 判 pass 的角度要有本轮读取痕迹（G63）。本文件的用例验的是门禁模式与证据门禁，
  // 不是读取判定，所以由夹具替用例补上一次真实的守卫放行。
  const read = (file = 'src/app.js') => assert.equal(guard(execOf('read', { file_path: file })), undefined, file)

  // 宿主在工具结果返回后 emit tools/result——夹具对齐这一契约：
  // auto 模式的 S4 验收（shellObservationOf）只认 flow.events 里宿主采到的那次执行。
  const emit = (exec, result) => handlers.get('tools/result')?.(exec, result)
  const commandDenial = (command) => guard(execOf('bash', { command }))
  const fileDenial = (file) => guard(execOf('write', { file_path: file }))
  const guardTool = (name, args) => guard(execOf(name, args))
  return { tools, routes, shell, tool, request, state, act, read, emit, execOf, commandDenial, fileDenial, guardTool }
}

// 一个工作区同时只允许一条流程：每个用例开自己的目录，互不干扰。
// scope 里声明的文件要真的存在，否则快照不完整（S2 门禁会因此不自动放行）。
function freshCwd() {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-gatemode-'))
  mkdirSync(join(dir, 'src'), { recursive: true })
  mkdirSync(join(dir, 'test'), { recursive: true })
  writeFileSync(join(dir, 'src', 'app.js'), 'export const value = 1\n')
  writeFileSync(join(dir, 'test', 'app.test.mjs'), "import assert from 'node:assert/strict'\nassert.equal(1, 1)\n")
  // 仓库里得有真的工程配置：自动通过会先核对「这份命令清单能不能在这个仓库里跑起来」，
  // 一个凭空的目录骗不过它——那正是这条判据存在的理由。
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'gate-fixture', scripts: { test: 'node --test test/app.test.mjs' } }, null, 2) + '\n')
  return dir
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

// 一份「体检无阻塞项也无缺口」的 scope：AC 可执行、有对应命令、命令写了来源。
const cleanScope = (over = {}) => ({
  files_expected_to_change: ['src/app.js', 'test/app.test.mjs'],
  commands: ['node --test test/app.test.mjs'],
  command_sources: [{ command: 'node --test test/app.test.mjs', from: 'package.json scripts.test' }],
  features: [{ id: 'F-1', what: '把要求落地', done_when: '验收标准通过' }],
  out_of_scope_explicitly: [],
  acceptance_criteria: [
    {
      id: 'AC-1',
      when: '改完 src/app.js',
      then: 'node --test 通过',
      verification: { method: 'unit', procedure: '跑 node --test test/app.test.mjs', commands: ['node --test test/app.test.mjs'] },
    },
  ],
  ...over,
})

await check('fast 档默认自动通过', async () => {
  const host = makeHost(freshCwd(), 'sess-default-fast')
  const started = await host.tool('flowgate_start', { brief: '加一个功能', preset: 'fast' })
  assert.equal(started.preset, 'fast')
  assert.equal((await host.state()).gateMode, 'auto')
})

await check('strict 档默认每步确认', async () => {
  const host = makeHost(freshCwd(), 'sess-default-strict')
  const started = await host.tool('flowgate_start', { brief: '大改', preset: 'strict' })
  assert.equal(started.preset, 'strict')
  const first = await host.state()
  const second = await host.state()
  assert.equal(first.gateMode, 'manual')
  assert.equal(typeof first.revision, 'number', 'S1 普通状态的视图排序版本必须是数字')
  assert.ok(second.revision > first.revision, '同一宿主按生成顺序递增视图版本')
  assert.equal(first.artifactDefects, null)
})

await check('自动通过模式下 S1 体检干净就直接冻结，不等用户', async () => {
  const host = makeHost(freshCwd(), 'sess-auto-s1')
  await host.tool('flowgate_start', { brief: '加一个功能', preset: 'fast' })
  const doc = await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() })
  assert.equal(doc.decision, 'approve')
  assert.equal(doc.frozen, true)
  const state = await host.state()
  assert.equal(state.stage, 'S2')
  assert.ok(state.autoPassed?.S1, '自动放行要留痕')
  assert.equal(state.gateBlockers, null)
})

await check('FG-06 自动批准按 topic 存覆盖记录，仍会拒绝未解决的追问', async () => {
  const cwd = freshCwd()
  const host = makeHost(cwd, 'sess-auto-intake-coverage')
  try {
    await host.tool('flowgate_start', { brief: '用户已在会话确认交付目标', preset: 'fast' })
    const status = await host.tool('flowgate_status', {})
    assert.match(status.summary, /未记录.*目标/)
    assert.doesNotMatch(status.summary, /没问过|根本没问|还没问到/)

    const submission = {
      scope: cleanScope(),
      restatement: '交付指定的会话行为',
      decisions: [{ question: '要实现什么结果？', answer: '在普通会话中按现有标准完成该行为。' }],
    }
    const unresolved = await host.tool('flowgate_doc', { ...submission, open_questions: ['失败后是否支持重试？'] }, { wait: false })
    assert.equal(unresolved.decision, 'needs-revision', JSON.stringify(unresolved))
    assert.match(unresolved.message, /失败后是否支持重试/)
    assert.equal((await host.state()).doc.pending, false)

    const approved = await host.tool('flowgate_doc', submission, { wait: false })
    assert.equal(approved.decision, 'approve', JSON.stringify(approved))
    const view = await host.state()
    assert.equal(view.stage, 'S2')
    assert.deepEqual(view.doc.alignment.intake.asked, [])
    assert.deepEqual([...view.doc.alignment.intake.missing].sort(), ['boundary', 'commands', 'done', 'external', 'goal', 'not_doing'])
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

await check('自动通过模式下 S1 有缺口就直接退回，不摆到批准按钮前', async () => {
  const host = makeHost(freshCwd(), 'sess-auto-s1-gap')
  await host.tool('flowgate_start', { brief: '加一个功能', preset: 'fast' })
  // 缺口在提交这一步就退回给 Agent：AC 声明了可执行验证，但清单里只有构建命令、没有测试命令。
  // 自动模式只是少了「等人点确认」，不会把一份体检不过的 scope 端到批准按钮前。
  const buildOnly = cleanScope({
    commands: ['node scripts/build.mjs'],
    command_sources: [],
    acceptance_criteria: [{
      id: 'AC-1',
      when: '改完 src/app.js',
      then: '构建产出版本号',
      verification: { method: 'unit', procedure: '跑 node scripts/build.mjs', commands: ['node scripts/build.mjs'] },
    }],
  })
  const receipt = await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: buildOnly })
  assert.equal(receipt.decision, 'needs-revision')
  assert.match(receipt.message, /提交被退回（第 1\/3 次）/)
  const state = await host.state()
  assert.equal(state.stage, 'S1')
  assert.equal(state.gateMode, 'auto')
  assert.equal(state.doc.pending, false, '带缺口的草稿不进待批准状态')
  assert.match(state.doc.scopeRiskLast.map((item) => item.message).join('|'), /测试命令/)
  assert.equal(state.doc.scopeRiskStrikes.count, 1)
  // 补齐命令后照常冻结：缺口本来就该由 Agent 补，不是让用户签掉。
  const doc = await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() })
  assert.equal(doc.frozen, true)
  assert.equal((await host.state()).stage, 'S2')
})

for (const mode of ['auto', 'manual']) {
  await check('FG-21：S1 文件声明风险可见，修正后可在 ' + mode + ' 模式推进', async () => {
    const cwd = freshCwd()
    const host = makeHost(cwd, 'sess-fg21-s1-' + mode)
    try {
      await host.tool('flowgate_start', { brief: '核对验收文件声明', preset: 'fast' })
      if (mode === 'manual') assert.equal((await host.act('setGateMode', { mode })).status, 200)
      const base = cleanScope()
      const [criterion] = base.acceptance_criteria
      const submit = (files) => host.tool('flowgate_doc', {
        html: '<p>核对验收文件声明</p>',
        scope: { ...base, acceptance_criteria: [{
          ...criterion,
          verification: { ...criterion.verification, files },
        }] },
      }, { wait: false })
      const assertRisk = (message) => {
        assert.match(message, /AC-1/)
        assert.match(message, /src\/outside\.js/)
        assert.match(message, /verification\.files/)
        assert.match(message, /files_expected_to_change/)
      }

      const rejected = await submit(['src/app.js', 'src/outside.js'])
      assert.equal(rejected.decision, 'needs-revision')
      assert.equal(rejected.frozen, false)
      assert.equal(rejected.scopeRisks.length, 1)
      assertRisk(rejected.scopeRisks[0])
      const blocked = await host.state()
      assert.equal(blocked.stage, 'S1')
      assert.equal(blocked.gateMode, mode)
      assert.equal(blocked.doc.pending, false)
      assert.equal(blocked.doc.docBlocked.reason, 'scope-risks')
      assertRisk(blocked.doc.docBlocked.detail.join('\n'))
      assert.deepEqual(blocked.doc.scopeRiskLast.map(({ code, acs, files }) => ({ code, acs, files })), [
        { code: 'ac-file-outside-scope', acs: ['AC-1'], files: ['src/outside.js'] },
      ])

      const fixed = await submit(['src/app.js'])
      const clean = await host.state()
      assert.deepEqual(clean.doc.scopeRiskLast, [])
      assert.deepEqual(clean.doc.pendingScopeRisks, [])
      assert.equal(clean.doc.scopeRiskStrikes, null)
      assert.equal(clean.doc.docBlocked ?? null, null)
      if (mode === 'manual') {
        assert.equal(fixed.decision, 'submitted')
        assert.equal(clean.stage, 'S1')
        assert.equal(clean.doc.pending, true)
        const approved = await host.act('doc', { decision: 'approve' })
        assert.equal(approved.status, 200)
        assert.equal(approved.body.stage, 'S2')
        assert.equal(approved.body.scope.scopeRisks, null)
      } else {
        assert.equal(fixed.decision, 'approve')
        assert.equal(fixed.frozen, true)
        assert.equal(clean.stage, 'S2')
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })
}

await check('硬阻塞项当场拒绝提交，不占缺口退回次数', async () => {
  const host = makeHost(freshCwd(), 'sess-auto-s1-blocker')
  await host.tool('flowgate_start', { brief: '加一个功能', preset: 'fast' })
  // AC 引用了清单里没有的命令：这是硬阻塞，不是可累积的缺口——当场拒绝，不写缺口台账。
  const receipt = await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope({ commands: [] }) })
  assert.equal(receipt.decision, 'needs-revision')
  assert.match(receipt.message, /scope 的验收标准无法核验/)
  const state = await host.state()
  assert.equal(state.stage, 'S1')
  assert.equal(state.doc.pending, false, '被拒绝的草稿不进待批准状态')
  assert.equal(state.doc.scopeRiskStrikes?.count ?? 0, 0, '硬阻塞不占缺口退回次数')
  // 被拒绝的原因要落进流程状态：只抛给调用方的话，用户在工作台看到的还是
  // 「等待 Agent 提交对齐确认」，分不清是没交还是交件不合格。
  assert.equal(state.doc.docBlocked?.reason, 'scope-unverifiable')
  assert.match(state.doc.docBlocked.title, /无法核验/)
  assert.ok(state.doc.docBlocked.detail.length >= 1, JSON.stringify(state.doc.docBlocked))
})

// R3：自动通过被阻塞项拦下 ≠ 等待被中断。
//
// 两者的判据本来是同一个（请求过门禁 + 没有等待器），但要说的话正好相反：
// 中断是系统出了状况，用户该去刷新、该去对话里补一句「继续」；阻塞项是系统按规则
// 替他停下了，用户该看那几条清单、该决定要不要切回每步确认。判据不分家，界面就会把
// 「系统替你停」说成「系统坏了」——用户学会忽略这条提示之后，真中断也就没人看了。
await check('自动通过被阻塞项拦下不算等待中断', async () => {
  const cwd = freshCwd()
  rmSync(join(cwd, 'package.json'))
  const host = makeHost(cwd, 'sess-r3-auto-blocked')
  await host.tool('flowgate_start', { brief: '加一个功能', preset: 'fast' })
  const pending = host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() })
  await tick()
  const stopped = await pending
  assert.equal(stopped.waitReason, 'auto-blocked')

  const state = await host.state()
  // 判据分家：这一关确实没有等待器，但那不是中断。
  assert.equal(state.doc.interrupted, false, '自动通过拦下不能报成「等待已中断」')
  assert.equal(state.gate.interrupted, false)
  assert.equal(state.doc.pending, true, '文档仍然等着用户批准')
  // 阻塞项本身一条不少：界面与 flowgate_wait 读的是同一份。
  assert.ok(Array.isArray(state.autoBlocked?.items) && state.autoBlocked.items.length > 0,
    JSON.stringify(state.autoBlocked))
  assert.deepEqual(state.autoBlocked.items, stopped.blockers)
  // 老字段保留（老快照冷恢复还要读它），新代码只是不再拿它当判据。
  assert.deepEqual(state.gateBlockers.items, state.autoBlocked.items)

  // Agent 那边念的必须是同一份清单：工具说「这一关没自动通过」，界面就不能说「等待已中断」。
  const status = await host.tool('flowgate_status', {})
  assert.match(status.summary, /这一关没有自动通过，因为：/)
  assert.match(status.summary, /这一层整个没判/)

  // 阻塞不挡路：按钮照点，点了照样进 S2。
  const approved = await host.act('doc', { decision: 'approve' })
  assert.equal(approved.status, 200, JSON.stringify(approved.body))
  const after = await host.state()
  assert.equal(after.stage, 'S2')
  assert.equal(after.autoBlocked, null, '进了新阶段，上一关的阻塞项不能再挂在这里')
})

// R3 的反面：真中断不能因为这次改动被一起吞掉。
// 手动模式下等待器被取消，请求还在、等待器没了——那才是「中断」，文案与判据都照旧。
await check('手动等待被取消仍报中断，不退回成阻塞项', async () => {
  const host = makeHost(freshCwd(), 'sess-r3-real-interrupt')
  await host.tool('flowgate_start', { brief: '加一个功能', preset: 'strict' })
  const submission = await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() }, { wait: false })
  assert.equal(submission.decision, 'submitted', JSON.stringify(submission))
  const controller = new AbortController()
  const waiting = host.tool('flowgate_wait', { gateId: submission.gateId }, { signal: controller.signal })
  for (let i = 0; i < 20 && !(await host.state()).waiting; i++) await tick()
  controller.abort()
  await waiting.catch(() => null)
  const state = await host.state()
  assert.equal(state.doc.interrupted, true, '等待器没了、请求还在，这就是中断')
  assert.equal(state.autoBlocked, null, '手动模式从来不写阻塞项，不能凭空长出来')
  assert.equal(state.gateBlockers, null)
})

await check('自动通过模式下 S2 快照完整就当场放行进 S3', async () => {
  const host = makeHost(freshCwd(), 'sess-auto-s2')
  await host.tool('flowgate_start', { brief: '加一个功能', preset: 'fast' })
  await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() })
  // R2：判定发生在交件这一刻，不再回一句「已提交」再去等一个不会由人点的按钮。
  const submitted = await host.tool('flowgate_gate', { summary: '开发完成' }, { wait: false })
  assert.equal(submitted.decision, 'pass', JSON.stringify(submitted))
  assert.equal(submitted.autoPassed, true)
  assert.equal(submitted.next, 'S3')
  assert.doesNotMatch(submitted.message, /接下来调用 flowgate_wait/u)
  assert.equal((await host.state()).stage, 'S3')
  // 真去等也不会错：回执早就落了，调了只是立刻拿回同一个决定。
  const gate = await host.tool('flowgate_wait', { gateId: submitted.gateId }, { signal: AbortSignal.timeout(2000) })
  assert.equal(gate.decision, 'pass')
  // 返回里的 stage 是进入门禁时的阶段，next 才是推进后的阶段。
  assert.equal(gate.stage, 'S2')
  assert.equal(gate.next, 'S3')
  assert.ok((await host.state()).autoPassed?.S2)
})
await check('FG-03 待补命令保持拒绝，S2 自动放行并保持状态可见', async () => {
  const cwd = freshCwd()
  const host = makeHost(cwd, 'sess-fg03-pending-command')
  const command = 'npm test'
  try {
    await host.tool('flowgate_start', { brief: '检查待补命令对自动门禁的影响', preset: 'fast' })
    assert.equal((await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() }, { wait: false })).decision, 'approve')
    assert.match(host.commandDenial(command), /此命令未获授权.*待补清单/s)

    const status = await host.tool('flowgate_status', {})
    assert.deepEqual(status.pendingCommands, (await host.state()).pendingCommands)
    assert.equal(status.pendingCommands.length, 1)
    assert.equal(status.pendingCommands[0].command, command)
    assert.equal(status.pendingCommands[0].canSupplement, true)
    assert.ok(status.pendingCommands[0].selectionKey)
    assert.match(status.summary, /待补命令.*1 条.*仍被拒绝/)

    const passed = await host.tool('flowgate_gate', { summary: '开发完成' }, { wait: false })
    assert.equal(passed.decision, 'pass', JSON.stringify(passed))
    assert.equal(passed.autoPassed, true)
    assert.equal(passed.next, 'S3')
    assert.match(passed.message, /仍有 1 条待补命令保持拒绝/)
    const atReview = await host.state()
    assert.deepEqual(atReview.pendingCommands, status.pendingCommands)
    assert.equal(atReview.gateBlockers, null)
    assert.ok(host.commandDenial(command), '自动放行不授予清单外命令权限')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

async function openCommandSupplement(mode, selected = ['build', 'lint']) {
  const cwd = freshCwd()
  const host = makeHost(cwd, 'sess-command-supplement-' + mode)
  const build = 'npm run build'
  const lint = 'npm run lint'
  const setup = 'mkdir -p scratch'
  const commands = selected.map((key) => ({ build, lint, setup })[key])
  const manifest = join(cwd, 'package.json')
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
  Object.assign(pkg.scripts, { build: 'node scripts/build.mjs', lint: 'node scripts/lint.mjs' })
  mkdirSync(join(cwd, 'scripts'))
  writeFileSync(join(cwd, 'scripts', 'build.mjs'), 'console.log("built")\n')
  writeFileSync(join(cwd, 'scripts', 'lint.mjs'), 'console.log("linted")\n')
  writeFileSync(manifest, JSON.stringify(pkg))
  const deadline = () => ({ signal: AbortSignal.timeout(2000) })
  try {
    await host.tool('flowgate_start', { brief: '补录命令后重审门禁', preset: 'fast' })
    assert.equal((await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() }, { wait: false })).decision, 'approve')
    if (mode === 'manual') assert.equal((await host.act('setGateMode', { mode })).status, 200)
    for (const command of commands) {
      assert.ok(host.commandDenial(command), '命令必须真实被宿主守卫拒绝：' + command)
    }
    let gate
    if (mode === 'manual') {
      gate = await host.tool('flowgate_gate', { summary: '开发完成' }, { wait: false })
      assert.equal(gate.decision, 'submitted')
      assert.ok(gate.gateId)
    }
    const supplemented = await host.tool('flowgate_commands', { action: 'supplement', commands })
    assert.equal(supplemented.rolledBack, true)
    assert.deepEqual(supplemented.commands, commands)
    let reopened
    if (gate) {
      reopened = await host.tool('flowgate_wait', { gateId: gate.gateId }, deadline())
      assert.equal(reopened.decision, 'reopened')
      assert.equal(reopened.gateId, gate.gateId)
      assert.equal(reopened.stage, 'S2')
      assert.equal(reopened.next, 'S1')
      for (const command of commands) assert.ok(reopened.message.includes(command), reopened.message)
    }
    const status = await host.tool('flowgate_status', {})
    assert.equal(status.stage, 'S1')
    assert.equal(status.scopeFrozen, false)
    const state = await host.state()
    assert.equal(state.doc.pending, true)
    const previousAutoRound = state.autoPassed?.S1?.round ?? 0
    const assign = (command) => host.tool('flowgate_supplement', { assignments: [{ command, acs: ['AC-1'] }] })
    return { cwd, host, build, lint, setup, supplemented, reopened, status, assign, deadline, previousAutoRound }
  } catch (error) {
    rmSync(cwd, { recursive: true, force: true })
    throw error
  }
}

await check('FG-02 自动模式补录指认后，当前 S1 门禁当场判定', async () => {
  const { cwd, host, build, lint, supplemented, status, assign, deadline, previousAutoRound } = await openCommandSupplement('auto')
  try {
    for (const message of [supplemented.message, status.summary]) {
      assert.match(message, /flowgate_supplement/)
      assert.match(message, /当场判定/)
      assert.doesNotMatch(message, /等用户重新批准|等 S1 门禁/)
    }
    assert.match(status.summary, /2 条没人认领/)
    const partial = await assign(build)
    assert.deepEqual(partial.remaining, [lint])
    assert.match(partial.message, /1 条没人认领/)
    assert.match(partial.message, /flowgate_supplement/)
    assert.match(partial.message, /当场判定/)
    assert.doesNotMatch(partial.message, /用户点/)
    const partialStatus = await host.tool('flowgate_status', {})
    assert.match(partialStatus.summary, /1 条没人认领/)

    const blocked = await host.tool('flowgate_wait', {}, deadline())
    assert.equal(blocked.decision, 'halt')
    assert.equal(blocked.stage, 'S1')
    assert.equal(blocked.waitReason, 'auto-blocked')
    assert.equal(blocked.willWake, false)
    assert.equal(blocked.frozen, false)
    assert.ok(blocked.gateId)
    assert.ok(blocked.blockers.some((item) => item.includes(lint)), JSON.stringify(blocked.blockers))
    const blockedStatus = await host.tool('flowgate_status', {})
    assert.deepEqual(blockedStatus.autoBlocked.items, blocked.blockers)

    const assigned = await assign(lint)
    assert.deepEqual(assigned.remaining, [])
    const readyStatus = await host.tool('flowgate_status', {})
    for (const message of [assigned.message, readyStatus.summary]) {
      assert.match(message, /都有人作证/)
      assert.match(message, /flowgate_wait/)
      assert.match(message, /当场判定/)
      assert.doesNotMatch(message, /等用户重新批准|等 S1 门禁/)
    }
    const approved = await host.tool('flowgate_wait', {}, deadline())
    assert.equal(approved.decision, 'approve')
    assert.equal(approved.next, 'S2')
    assert.equal(approved.frozen, true)
    const finalStatus = await host.tool('flowgate_status', {})
    assert.equal(finalStatus.stage, 'S2')
    assert.equal(finalStatus.scopeFrozen, true)
    assert.deepEqual(finalStatus.waiting, {})
    assert.ok((await host.state()).autoPassed?.S1?.round > previousAutoRound, '当前 S1 已留下新一轮自动通过记录')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

await check('FG-02 手动模式补录后继续等待用户批准', async () => {
  const { cwd, host, build, lint, supplemented, reopened, status, assign, deadline } = await openCommandSupplement('manual')
  try {
    for (const message of [supplemented.message, reopened.message, status.summary]) {
      assert.match(message, /用户重新批准|等用户在 S1 重新批准/)
      assert.doesNotMatch(message, /当场判定/)
    }
    const partial = await assign(build)
    assert.deepEqual(partial.remaining, [lint])
    assert.match(partial.message, /用户点.*批准/)
    const assigned = await assign(lint)
    assert.deepEqual(assigned.remaining, [])
    assert.match(assigned.message, /flowgate_wait 等 S1 门禁/)

    const waiting = host.tool('flowgate_wait', {}, deadline())
    const pending = await host.tool('flowgate_status', {})
    assert.equal(pending.stage, 'S1')
    assert.equal(pending.scopeFrozen, false)
    assert.equal(pending.waiting.kind, 'doc')
    assert.equal((await host.act('doc', { decision: 'approve' })).status, 200)
    assert.equal((await waiting).decision, 'approve')
    assert.equal((await host.state()).stage, 'S2')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

await check('FG-11 混合补录仅要求指认证据命令，错误指认整批拒绝', async () => {
  const { cwd, host, build, setup, supplemented, status, assign, deadline } = await openCommandSupplement('auto', ['build', 'setup'])
  try {
    const before = await host.state()
    assert.deepEqual(before.doc.supplement.commands, [build, setup])
    assert.deepEqual(before.doc.supplement.setup, [setup])
    assert.deepEqual(before.doc.supplement.remaining, [build])
    assert.deepEqual(before.scopeRequests.map(({ entry, setup, attestedBy }) => ({ entry, setup, attestedBy })), [
      { entry: build, setup: false, attestedBy: [] },
      { entry: setup, setup: true, attestedBy: [] },
    ])
    await assert.rejects(host.tool('flowgate_supplement', { assignments: [
      { command: build, acs: ['AC-1'] },
      { command: setup, acs: ['AC-1'] },
    ] }), /纯准备命令.*不能指认为验收证据/)
    const after = await host.state()
    assert.deepEqual(after.doc.pendingScope, before.doc.pendingScope)
    assert.deepEqual(after.doc.supplement, before.doc.supplement)
    assert.deepEqual(readEvents(cwd).events.filter((event) => event.type === 'scope.command_assigned'), [])

    const blocked = await host.tool('flowgate_wait', {}, deadline())
    assert.equal(blocked.waitReason, 'auto-blocked')
    assert.ok(blocked.blockers.some((item) => item.includes(build)))
    assert.ok(blocked.blockers.every((item) => !item.includes(setup)))
    assert.ok(blocked.nextSteps.some((item) => item.includes('flowgate_supplement')))
    assert.deepEqual((await assign(build)).remaining, [])
    const ready = await host.state()
    assert.deepEqual(ready.doc.pendingScopeBlockers, [])
    assert.equal(ready.autoBlocked, null)
    assert.equal((await host.tool('flowgate_wait', {}, deadline())).decision, 'approve')
    assert.equal(host.commandDenial(setup), undefined)
    const assignments = readEvents(cwd).events.filter((event) => event.type === 'scope.command_assigned')
    assert.deepEqual(assignments.map((event) => event.detail.commands), [[build]])
    for (const message of [supplemented.message, status.summary]) {
      assert.match(message, /纯准备命令/)
      assert.match(message, /flowgate_supplement/)
    }
    assert.match(status.summary, /1 条没人认领：npm run build/)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

for (const mode of ['auto', 'manual']) {
  await check('FG-11 仅补录纯准备命令可直接请求 S1 重新批准（' + mode + '）', async () => {
    const { cwd, host, setup, supplemented, reopened, status, deadline } = await openCommandSupplement(mode, ['setup'])
    try {
      const before = await host.state()
      assert.deepEqual(before.doc.supplement.remaining, [])
      assert.deepEqual(before.doc.supplement.assigned, [])
      assert.deepEqual(before.doc.supplement.setup, [setup])
      assert.deepEqual(before.doc.pendingScopeBlockers, [])
      const waiting = host.tool('flowgate_wait', {}, deadline())
      if (mode === 'manual') {
        assert.equal((await host.tool('flowgate_status', {})).waiting.kind, 'doc')
        const decision = await host.act('doc', { decision: 'approve' })
        assert.equal(decision.status, 200, JSON.stringify(decision.body))
      }
      const approved = await waiting
      assert.equal(approved.decision, 'approve')
      assert.equal(approved.next, 'S2')
      assert.equal(approved.frozen, true)
      assert.equal(host.commandDenial(setup), undefined)
      assert.deepEqual(readEvents(cwd).events.filter((event) => event.type === 'scope.command_assigned'), [])
      const messages = [supplemented.message, status.summary]
      if (reopened) messages.push(reopened.message)
      for (const message of messages) {
        assert.match(message, /纯准备命令/)
        assert.match(message, /flowgate_wait/)
        assert.doesNotMatch(message, /flowgate_supplement|没人认领/)
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })
}

await check('FG-04 文件补录以同一冻结验收依据在两种模式获得相同授权', async () => {
  const added = 'src/extra.js'
  const declined = 'src/not-needed.js'
  const original = cleanScope().files_expected_to_change
  const acceptance = ['AC-2']
  const finalTerms = []
  for (const mode of ['manual', 'auto']) {
    const cwd = freshCwd()
    const host = makeHost(cwd, 'sess-file-supplement-' + mode)
    const options = { wait: false }
    const scopePath = join(cwd, '.dsh-flowgate', 'scope.json')
    const readTerms = () => JSON.parse(readFileSync(scopePath, 'utf8'))
    const pending = async () => (await host.tool('flowgate_status', {})).pendingFiles
    const filesTool = (action, files, proof) => {
      const args = { action, files, ...(proof ? { acceptance: proof } : {}) }
      assert.equal(host.guardTool('flowgate_files', args), undefined)
      return host.tool('flowgate_files', args, options)
    }
    try {
      await host.tool('flowgate_start', { brief: '验证冻结范围的文件补录', preset: 'fast' })
      const scope = cleanScope()
      scope.acceptance_criteria.push({
        id: 'AC-2', when: '补入新模块', then: '可人工核对导出值',
        verification: { method: 'manual', procedure: '新增 src/extra.js 后检查导出值' },
      })
      assert.equal((await host.tool('flowgate_doc', { restatement: '验证开发阶段文件补录', scope }, options)).decision, 'approve')
      if (mode === 'manual') assert.equal((await host.act('setGateMode', { mode })).status, 200)
      const before = await host.state()
      const beforeScope = readTerms()

      assert.match(host.fileDenial(added), /待补清单/)
      assert.match(host.fileDenial(added), /待补清单/)
      assert.match(host.fileDenial(declined), /待补清单/)
      const queued = await pending()
      assert.deepEqual(queued.map(({ path }) => path).sort(), [added, declined])
      const addedKey = queued.find(({ path }) => path === added).selectionKey
      const declinedKey = queued.find(({ path }) => path === declined).selectionKey
      assert.equal(queued.find(({ path }) => path === added).stage, 'S2')
      assert.equal((await host.state()).stage, 'S2')
      assert.deepEqual((await host.state()).rollbacks, before.rollbacks)

      await assert.rejects(filesTool('supplement', ['./' + addedKey], acceptance), /selectionKey/)
      await assert.rejects(filesTool('decline', [declinedKey.toUpperCase()]), /selectionKey/)
      await assert.rejects(filesTool('supplement', [addedKey, 'src/forged.js'], acceptance), /selectionKey/)
      await assert.rejects(filesTool('supplement', [addedKey]), /AC-2/)
      await assert.rejects(filesTool('supplement', [addedKey], ['AC-1']), /AC-2/)
      assert.deepEqual(await pending(), queued)
      assert.deepEqual(readTerms(), beforeScope)

      const decision = await filesTool('decline', [declinedKey])
      assert.equal(decision.changed, true)
      assert.deepEqual(decision.files, [declined])
      assert.match(host.fileDenial(declined), /已决定不补/)
      await assert.rejects(filesTool('supplement', [declinedKey], acceptance), /selectionKey/)
      assert.deepEqual((await pending()).map(({ path }) => path), [added])
      assert.deepEqual((await host.state()).declinedFiles.map(({ path }) => path), [declined])
      assert.deepEqual(readTerms(), beforeScope)

      const supplemented = await filesTool('supplement', [addedKey], acceptance)
      assert.equal(supplemented.changed, true)
      if (mode === 'manual') {
        assert.deepEqual(supplemented.requested, [added])
        assert.equal(supplemented.awaiting, 'user')
        const requests = await pending()
        assert.equal(requests.length, 1)
        assert.equal(requests[0].request?.by, 'agent')
        assert.deepEqual(requests[0].request?.acceptance, [{ file: added, acs: acceptance }])
        assert.equal((await filesTool('supplement', [addedKey], acceptance)).changed, false)
        assert.deepEqual(await pending(), requests)
        assert.match(host.fileDenial(added), /待补清单|批准/)
        assert.equal(host.fileDenial(original[0]), undefined)
        writeFileSync(join(cwd, original[0]), 'export const value = 2\n')
        assert.deepEqual(readTerms(), beforeScope)
        assert.deepEqual((await host.state()).rollbacks, before.rollbacks)

        const stopped = await host.tool('flowgate_gate', { summary: '有一条待批准的补录申请' }, options)
        assert.equal(stopped.decision, 'halt', JSON.stringify(stopped))
        assert.match(JSON.stringify(stopped.blockers ?? stopped.message), /extra\.js/)
        assert.equal(stopped.gateId, undefined)
        assert.equal((await host.state()).gate.request, null)
        assert.match(host.fileDenial(added), /待补清单|批准/)
        const approved = await host.act('supplement-scope', { files: [addedKey] })
        assert.equal(approved.status, 200, JSON.stringify(approved.body))
      } else {
        assert.equal(supplemented.awaiting, 'none')
        assert.deepEqual(supplemented.files, [added])
        assert.deepEqual(supplemented.requested, [])
        assert.equal(supplemented.approvedBy, 'auto')
        assert.deepEqual(supplemented.basis, [{ file: added, acs: acceptance }])
      }
      assert.deepEqual(await pending(), [])
      await assert.rejects(filesTool('supplement', [addedKey], acceptance), /selectionKey/)
      assert.equal(host.fileDenial(added), undefined)
      assert.match(host.fileDenial(declined), /已决定不补/)
      const after = await host.state()
      assert.equal(after.stage, 'S2')
      assert.equal(after.scope.frozen, true)
      assert.deepEqual(after.rollbacks, before.rollbacks)
      assert.deepEqual(after.scope.files, [...original, added])
      assert.equal(after.scope.lastSupplement.by, mode === 'manual' ? 'user' : 'agent')
      assert.deepEqual(after.scope.lastSupplement.acceptance, [{ file: added, acs: acceptance }])
      const { frozen_at: _timestamp, ...terms } = readTerms()
      assert.deepEqual(terms.in_scope.files_expected_to_change, after.scope.files)
      finalTerms.push(terms)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  }
  assert.deepEqual(finalTerms[0], finalTerms[1])
})

// B：判据完整性——采集不到不许自动过。派出去的检查员没到岗，报告不能写「一切正常」。
await check('S1 读不到工程配置：自动通过不认这份命令清单', async () => {
  const dir = freshCwd()
  // 把工程配置拿掉：命令清单还在，但「这些命令在这个仓库里跑不跑得起来」这一层整个判不了。
  rmSync(join(dir, 'package.json'), { force: true })
  const host = makeHost(dir, 'sess-auto-s1-noprofile')
  await host.tool('flowgate_start', { brief: '加一个功能', preset: 'fast' })
  const stopped = await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() })
  assert.equal(stopped.decision, 'halt', JSON.stringify(stopped))
  assert.equal(stopped.waitReason, 'auto-blocked')
  assert.ok(stopped.blockers.some((item) => item.includes('这一层整个没判')), JSON.stringify(stopped.blockers))
  assert.equal((await host.state()).stage, 'S1', '没自动通过，还停在 S1')
})

// A：清单对账进了自动放行判据——一个文件都没动却交开发摘要，那是冒认。
await check('S2 一个文件都没动：自动通过不认这份开发摘要', async () => {
  const host = makeHost(freshCwd(), 'sess-auto-s2-empty', undefined, () => '---numstat---\n')
  await host.tool('flowgate_start', { brief: '加一个功能', preset: 'fast' })
  await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() })
  const submitted = await host.tool('flowgate_gate', { summary: '开发完成' }, { wait: false })
  assert.equal(submitted.decision, 'halt', JSON.stringify(submitted))
  assert.equal(submitted.waitReason, 'auto-blocked')
  assert.ok(submitted.blockers.some((item) => item.includes('一个文件都没动')), JSON.stringify(submitted.blockers))
  assert.equal((await host.state()).stage, 'S2', '没自动通过，还停在 S2')
})

// A 的另一半：改动全在冻结清单之外，等于这一轮压根没用上授权。
await check('S2 改动全在冻结清单之外：自动通过不认', async () => {
  const host = makeHost(freshCwd(), 'sess-auto-s2-unlisted', undefined, () => ' M lib/other.js\n---numstat---\n1\t0\tlib/other.js\n')
  await host.tool('flowgate_start', { brief: '加一个功能', preset: 'fast' })
  await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() })
  const submitted = await host.tool('flowgate_gate', { summary: '开发完成' }, { wait: false })
  assert.equal(submitted.decision, 'halt', JSON.stringify(submitted))
  assert.ok(submitted.blockers.some((item) => item.includes('全部在冻结清单之外')), JSON.stringify(submitted.blockers))
  // 清单估宽了仍只陈述、不拦：这一轮的 untouched 不进阻塞项。
  const reconcile = (await host.state()).devChanges?.reconcile
  assert.deepEqual(reconcile?.unlisted, ['lib/other.js'])
})

await check('FG-03 未跟踪文件只有两种时间均早于流程才归前存', () => {
  const parsed = parseChanges('?? old.md\n?? edited.md\n?? created.md\n?? unknown.md\n---numstat---\n', 'now')
  const known = {
    'old.md': { kind: 'file', mtimeMs: 1, ctimeMs: 2 },
    'edited.md': { kind: 'file', mtimeMs: 1, ctimeMs: 11 },
    'created.md': { kind: 'file', mtimeMs: 10, ctimeMs: 10 },
  }
  const changes = markPreexistingChanges(parsed, 10, (path) => known[path])
  assert.deepEqual(changes.preexisting, ['old.md'])
  assert.deepEqual(changes.files, ['edited.md', 'created.md', 'unknown.md'])
  assert.deepEqual(changes.fileChanges.map(({ path }) => path), changes.files)
})

await check('FG-03 S2 回执、工作台和自动判定使用同一份对账', async () => {
  const dir = freshCwd()
  try {
    writeFileSync(join(dir, 'old draft.md'), 'old\n')
    await new Promise((resolve) => setTimeout(resolve, 20))
    const host = makeHost(dir, 'sess-fg03', undefined, () => '?? "old draft.md"\n M src/app.js\n---numstat---\n1\t0\tsrc/app.js\n')
    await host.tool('flowgate_start', { brief: '加一个功能', preset: 'fast' })
    await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope({
      files_expected_to_change: ['src/app.js', 'test/app.test.mjs', 'src/not-created.js'],
    }) })
    const receipt = await host.tool('flowgate_gate', { summary: '开发完成' })
    assert.equal(receipt.decision, 'pass', JSON.stringify(receipt))
    assert.match(receipt.message, /采集时不存在.*src\/not-created\.js/)
    assert.match(receipt.message, /未计入本轮.*old draft\.md/)
    const { reconcile, rows, hunks } = (await host.state()).devChanges
    assert.deepEqual(reconcile.absent, ['src/not-created.js'])
    assert.deepEqual(reconcile.untouched, ['test/app.test.mjs'])
    assert.deepEqual(reconcile.preexisting, ['old draft.md'])
    assert.deepEqual(reconcile.unlisted, [])
    assert.deepEqual(rows.map(({ path }) => path), ['src/app.js'])
    assert.ok(hunks.every(({ file }) => file !== 'old draft.md'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

await check('FG-03 S2 本轮新增的范围外文件仍阻塞自动通过', async () => {
  const dir = freshCwd()
  try {
    const host = makeHost(dir, 'sess-fg03-new-outside', undefined, () => '?? new.md\n---numstat---\n')
    await host.tool('flowgate_start', { brief: '加一个功能', preset: 'fast' })
    await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() })
    writeFileSync(join(dir, 'new.md'), 'new\n')
    const receipt = await host.tool('flowgate_gate', { summary: '开发完成' })
    assert.equal(receipt.waitReason, 'auto-blocked')
    assert.ok(receipt.blockers.some((item) => item.includes('全部在冻结清单之外')))
    const { reconcile } = (await host.state()).devChanges
    assert.deepEqual(reconcile.preexisting, [])
    assert.deepEqual(reconcile.unlisted, ['new.md'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

await check('每步确认下挂起，切成自动通过后当场放行', async () => {
  const host = makeHost(freshCwd(), 'sess-switch-to-auto')
  await host.tool('flowgate_start', { brief: '加一个功能', preset: 'fast' })
  await host.act('setGateMode', { mode: 'manual' })
  const pending = host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() })
  await tick()
  assert.equal((await host.state()).doc.pending, true)
  const switched = await host.act('setGateMode', { mode: 'auto' })
  assert.equal(switched.status, 200, JSON.stringify(switched.body))
  const doc = await pending
  assert.equal(doc.frozen, true, '切到自动后要重判并放行')
  assert.equal((await host.state()).stage, 'S2')
})

await check('自动通过因阻塞项停下后切回每步确认仍然等用户', async () => {
  const cwd = freshCwd()
  rmSync(join(cwd, 'package.json'))
  const host = makeHost(cwd, 'sess-switch-to-manual')
  await host.tool('flowgate_start', { brief: '加一个功能', preset: 'fast' })
  const pending = host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() })
  // 自动模式先当场停下：没有进入等待，阻塞项在返回值里。
  const stopped = await pending
  assert.equal(stopped.decision, 'halt')
  assert.equal(stopped.waitReason, 'auto-blocked')
  assert.ok(stopped.blockers?.length)
  await host.act('setGateMode', { mode: 'manual' })
  await tick()
  const state = await host.state()
  assert.equal(state.gateMode, 'manual')
  assert.equal(state.doc.pending, true, '切回手动不能顺手放行')
  // 切回手动之后重新等签收：这一关必须真的等用户点按钮，而不是又一次当场返回。
  let settled = null
  const waiting = host.tool('flowgate_wait', {}).then((value) => { settled = value; return value })
  await tick()
  await tick()
  assert.equal(settled, null, '手动模式下要真的挂起')
  await host.act('doc', { decision: 'approve' })
  const approved = await waiting
  assert.equal(approved.decision, 'approve')
  assert.equal(approved.frozen, true)
})

await check('非法门禁模式被拒绝且不改流程', async () => {
  const host = makeHost(freshCwd(), 'sess-bad-mode')
  await host.tool('flowgate_start', { brief: '加一个功能', preset: 'fast' })
  const before = (await host.state()).gateMode
  const bad = await host.act('setGateMode', { mode: 'always' })
  assert.equal(bad.status, 409)
  assert.equal((await host.state()).gateMode, before)
})

await check('同一模式重复设置是幂等的', async () => {
  const host = makeHost(freshCwd(), 'sess-same-mode')
  await host.tool('flowgate_start', { brief: '加一个功能', preset: 'fast' })
  const first = await host.act('setGateMode', { mode: 'auto' })
  assert.equal(first.status, 200)
  const second = await host.act('setGateMode', { mode: 'auto' })
  assert.equal(second.status, 200)
  assert.equal((await host.state()).gateMode, 'auto')
})

// 证据门禁：未核实与缺字段分别拦截；零发现和部分未核实不应误拦。
const reviewFinding = (overrides = {}) => ({
  file: 'src/app.js', line: 1, kind: 'defect', severity: 'MINOR', ac: 'AC-1',
  summary: 'value 在失败路径不返回预期', evidence: 'value',
  repro: { when: '调用失败路径', expected: '返回 2', actual: '返回 1' },
  ...overrides,
})
const unverifiedDesign = reviewFinding({ kind: 'design', summary: '建议统一返回值文案', evidence: 'nonexistent',
  basis: { quote: 'export const value = 1', conflict: '文案约定' } })
const reviewCases = [
  { name: '已核实 MINOR 与被拒 MAJOR', findings: [reviewFinding(), reviewFinding({ severity: 'MAJOR', counter: undefined })], status: 409, message: /缺少证据字段被丢弃/, skipped: [] },
  { name: '全未核实角度', findings: [unverifiedDesign], status: 409, message: /全部未核实/, skipped: ['correctness'] },
  { name: '部分未核实角度', findings: [reviewFinding(), unverifiedDesign], status: 200, skipped: [] },
  { name: '零发现角度', findings: [], status: 200, skipped: [] },
  // FG-E02：缺字段角度归 rejectedOnly，全未核实角度归 unverifiedAngles。
  { name: '严重缺字段条目', findings: [reviewFinding({ severity: 'MAJOR', counter: undefined })], status: 409, message: /缺少证据字段被丢弃/, skipped: [] },
]
for (const [index, sample] of reviewCases.entries()) {
  await check('评审证据门禁：' + sample.name, async () => {
    const cwd = freshCwd()
    const host = makeHost(cwd, 'sess-evidence-' + index)
    await host.tool('flowgate_start', { brief: '核对评审证据', preset: 'strict' })
    const doc = host.tool('flowgate_doc', { html: '<p>证据</p>', scope: cleanScope() })
    await tick()
    assert.equal((await host.act('doc', { decision: 'approve' })).status, 200)
    await doc
    const dev = host.tool('flowgate_gate', {})
    await tick()
    assert.equal((await host.act('gate', { decision: 'pass' })).status, 200)
    await dev
    host.read()
    const review = host.tool('flowgate_review', { angles: [{ id: 'correctness', name: '正确性', verdict: 'advisory', findings: sample.findings }] })
    await tick()
    const current = await host.state()
    // 未覆盖只来自显式声明（G55）：全未核实与严重缺字段都只是「这条发现不可信」，
    // 角度仍算有内容（advisory）；真正挡住门禁的是 flow.js 的 unverified / dropped 信号。
    const expectedVerdicts = ['advisory', 'advisory', 'advisory', 'pass', 'advisory']
    assert.equal(current.review.angles[0].verdict, expectedVerdicts[index])
    if (sample.message?.source.includes('缺少证据字段')) {
      assert.ok(Number.isSafeInteger(current.revision))
      assert.equal(current.artifactDefects.stage, 'S3')
      // FG-E02：纯缺字段角度走 rejectedOnly（汇总串仍带这句话），混合角度仍走 dropped。
      assert.match(current.artifactDefects.items.join(' '), /缺少证据字段被丢弃|缺少字段/)
      assert.ok((await host.state()).revision > current.revision)
      assert.deepEqual(current.review.angles[0].rejectedFindings[0].missing, ['counter.attempt', 'counter.survived'])
      assert.equal(Object.hasOwn(current.review.angles[0].rejectedFindings[0], 'summary'), false)
      assert.equal(Object.hasOwn(current.review.angles[0].rejectedFindings[0], 'file'), false)
    }
    const response = await host.act('gate', { decision: 'pass' })
    assert.equal(response.status, sample.status, JSON.stringify(response.body))
    if (sample.message) assert.match(response.body.error, sample.message)
    if (sample.status === 409) {
      const skipped = await host.act('gate', { decision: 'skip' })
      assert.equal(skipped.status, 200, JSON.stringify(skipped.body))
      const after = await host.state()
      const overrides = after.reviewOverrides
      assert.equal(overrides.by, 'skip')
      assert.equal(overrides.reviewId, current.review.id)
      assert.deepEqual(overrides.unverifiedAngles, sample.skipped)
      assert.equal(overrides.dropped, index === 0)
      assert.equal(overrides.rejectedOnly, index === 4)
      assert.deepEqual(overrides.droppedAngles, index === 0 ? ['correctness'] : [])
      assert.deepEqual(overrides.rejectedAngles, index === 4 ? ['correctness'] : [])
      assert.deepEqual(after.review.overrides, overrides)
      assert.deepEqual(after.stages.find(({ id }) => id === 'S3').reviewOverrides, overrides)
      assert.equal(Object.hasOwn(after.review, 'skippedUnverified'), false)
      const event = readEvents(cwd).events.find((item) => item.type === 'gate.skipped' && item.detail.stage === 'S3')
      assert.deepEqual(event?.detail.overrides, overrides)
    }
    await review
  })
}

await check('N20 测试报告覆盖后旧确认失效，环境受限单独确认后带缺口结束', async () => {
  const cwd = freshCwd()
  const host = makeHost(cwd, 'sess-closure-report-id')
  await host.tool('flowgate_start', { brief: '验证结项判定', preset: 'fast' })
  await host.tool('flowgate_doc', { html: '<p>结项</p>', scope: cleanScope() })
  await host.tool('flowgate_gate', {})
  host.read()
  await host.tool('flowgate_review', { angles: [{ id: 'correctness', name: '正确性', findings: [] }] })
  const plan = (await host.state()).directions
  await runAcceptanceFixture(cwd, host)
  const submit = (reason) => host.tool('flowgate_test', {
    directions: plan.map(({ id, name, pointPlan }, i) => ({ id, name, points: pointPlan.map((point, j) =>
      i === 0 && j === 0 ? { ...point, result: 'excluded', excludeReason: reason } : { ...point, result: 'pass' }) })),
    acceptance: [{ ac: 'AC-1', method: 'unit', status: 'pass', command: 'node --test test/app.test.mjs', exitCode: 0,
      citations: [{ file: 'src/app.js', line: 1, anchor: 'value' }] }, { ac: 'AC-999', method: 'unit', status: 'pass', command: 'node --test test/app.test.mjs', exitCode: 0, citations: [{ file: 'src/app.js', line: 1, anchor: 'value' }] }],
  }, { wait: false })
  const first = await submit('缺少浏览器')
  assert.equal(first.acceptanceRejections[0].rejection.code, 'unknown-ac')
  assert.equal(first.acceptanceRejections[0].ac, 'AC-999')
  let current = await host.state()
  const testId = current.test.id
  assert.equal(current.closureDecision?.kind, 'accepted_with_gaps')
  assert.equal(current.closureDecision?.requiresExcluded, true)
  const changed = submit('浏览器不可用')
  await tick()
  current = await host.state()
  assert.notEqual(current.test.id, testId)
  const stale = await host.act('gate', { decision: 'pass', acceptExcluded: true, testId })
  assert.equal(stale.status, 409, JSON.stringify(stale.body))
  assert.match(stale.body.error, /报告已更新/)
  const accepted = await host.act('gate', { decision: 'pass', acceptExcluded: true, testId: current.test.id })
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body))
  const closed = (await host.state()).closure
  assert.equal(closed.kind, 'accepted_with_gaps')
  assert.equal(closed.testId, current.test.id)
  assert.equal(closed.pointCounts.excluded, 1)
  assert.equal(closed.counts.excluded, 0)
  await changed
})

// 多角度时的量词边界：被拦的只有「全未核实」的那个角度，跳过也只记它的名。
// 把已核实的角度也写进拦截文案，等于让人去补本来就有的证据。
await check('评审证据门禁：多角度只拦未核实的那个并只记它的名', async () => {
  const host = makeHost(freshCwd(), 'sess-evidence-multi')
  await host.tool('flowgate_start', { brief: '多角度证据核对', preset: 'strict' })
  const doc = host.tool('flowgate_doc', { html: '<p>多角度</p>', scope: cleanScope() })
  await tick()
  assert.equal((await host.act('doc', { decision: 'approve' })).status, 200)
  await doc
  const dev = host.tool('flowgate_gate', {})
  await tick()
  assert.equal((await host.act('gate', { decision: 'pass' })).status, 200)
  await dev
  const review = host.tool('flowgate_review', { angles: [
    { id: 'correctness', name: '正确性', verdict: 'advisory', findings: [unverifiedDesign] },
    { id: 'security', name: '安全', verdict: 'advisory', findings: [reviewFinding()] },
  ] })
  await tick()
  const blocked = await host.act('gate', { decision: 'pass' })
  assert.equal(blocked.status, 409, JSON.stringify(blocked.body))
  assert.match(blocked.body.error, /：正确性（/)
  assert.ok(!/、安全/.test(blocked.body.error), blocked.body.error)
  assert.ok(!/：安全/.test(blocked.body.error), blocked.body.error)
  const skipped = await host.act('gate', { decision: 'skip' })
  assert.equal(skipped.status, 200, JSON.stringify(skipped.body))
  const after = await host.state()
  assert.deepEqual(after.reviewOverrides.unverifiedAngles, ['correctness'])
  assert.deepEqual(after.review.overrides, after.reviewOverrides)
  await review
})

for (const [scenario, filesRead] of [
  ['零读取', []],
  ['部分读取', ['src/app.js']],
  ['全部读取', ['src/app.js', 'test/app.test.mjs']],
]) {
  await check('FG-10 自动评审门禁：' + scenario, async () => {
    const cwd = freshCwd()
    try {
      const host = makeHost(cwd, 'sess-review-read-' + filesRead.length, undefined,
        () => ' M src/app.js\n M test/app.test.mjs\n---numstat---\n1\t0\tsrc/app.js\n1\t0\ttest/app.test.mjs\n')
      await host.tool('flowgate_start', { brief: '核对评审读取回执', preset: 'fast' })
      assert.equal((await host.tool('flowgate_doc', { html: '<p>读取回执</p>', scope: cleanScope() }, { wait: false })).decision, 'approve')
      assert.equal((await host.tool('flowgate_gate', {}, { wait: false })).next, 'S3')

      const angles = [
        { id: 'correctness', name: '正确性', verdict: 'pass', findings: [] },
        { id: 'tests', name: '测试', verdict: 'pass', findings: [] },
      ]
      for (const file of filesRead) host.read(file)
      const receipt = await host.tool('flowgate_review', { angles }, { wait: false })
      const state = await host.state()
      const stored = readSnapshots(cwd).find((flow) => flow.review)
      const noteHeading = '读取覆盖说明（不构成放行依据）'

      if (!filesRead.length) {
        assert.equal(receipt.decision, 'needs-revision')
        const revisions = receipt.revisions.join('\n')
        assert.match(revisions, /本轮 S3 里没有任何一次读取它们的必读文件/)
        assert.match(revisions, /正确性.*src\/app\.js.*test\/app\.test\.mjs/)
        assert.match(revisions, /coverage: "uncovered"/)
        assert.equal(state.stage, 'S3')
        assert.equal(state.autoPassed?.S3, undefined)
        assert.equal(stored, undefined, '零读取退回时不应留下评审账本')
        return
      }

      assert.equal(receipt.decision, 'pass')
      assert.equal(receipt.autoPassed, true)
      assert.equal(receipt.next, 'S4')
      assert.equal(state.stage, 'S4')
      const checks = state.autoPassed.S3.checks
      assert.ok(checks.includes('评审报告列出 2 个角度，阻塞发现 0 条'))
      assert.deepEqual(checks.filter((text) => /读|覆盖 \d+ 个角度/.test(text)), [
        '评审期间记录 ' + filesRead.length + ' 次文件读取',
      ])
      assert.equal(stored.review.readTrace.reads, filesRead.length)

      if (filesRead.length === 1) {
        const [decision, note] = receipt.message.split('\n' + noteHeading)
        assert.ok(decision)
        assert.match(note, /正确性.*test\/app\.test\.mjs/)
        assert.doesNotMatch(note, /src\/app\.js/)
        assert.deepEqual(stored.review.readTrace.partial, angles.map(({ id, name }) => ({ id, name, unread: ['test/app.test.mjs'] })))
      } else {
        assert.doesNotMatch(receipt.message, /读取覆盖说明|缺少本轮读取记录/)
        assert.deepEqual(stored.review.readTrace.partial, [])
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })
}

// AC-3 从子代理文本报告入口走到状态与确认 API，覆盖超限角度与有效角度共存。
for (const count of [201, 200]) {
  await check('AC-3 子代理评审门禁：单角度 ' + count + ' 条发现', async () => {
    const host = makeHost(freshCwd(), 'sess-review-limit-' + count, (label) => {
      if (label === '评审：正确性') {
        return Array.from({ length: count }, (_, index) => reviewFinding({ summary: '边界发现 ' + (index + 1) }))
      }
      return [reviewFinding({ summary: '另一角度的有效发现' })]
    })
    await host.tool('flowgate_start', { brief: '验证子代理评审发现上限', preset: 'fast' })
    assert.equal((await host.tool('flowgate_doc', { html: '<p>评审发现上限</p>', scope: cleanScope() })).frozen, true)
    assert.equal((await host.tool('flowgate_gate', {})).next, 'S3')

    const controller = new AbortController()
    const review = host.tool('flowgate_review_run', {}, { signal: controller.signal })
    // 在状态查询期间已拒绝时避免未处理的拒绝，最终仍直接等待原调用。
    void review.catch(() => {})
    try {
      await tick()
      const state = await host.state()
      assert.equal(state.review?.by, 'subagents')
      assert.equal(state.review.angles.length, 2)
      const boundary = state.review.angles.find((angle) => angle.id === 'correctness')
      const sibling = state.review.angles.find((angle) => angle.id === 'tests')
      assert.notEqual(sibling.coverage, 'uncovered')
      assert.equal(sibling.executionError, undefined)
      assert.deepEqual(sibling.findings.map((finding) => finding.summary), ['另一角度的有效发现'])
      assert.equal(state.review.blocking, 0)
      const expectedTotal = count === 201 ? 1 : 201
      assert.equal(state.review.counts.total, expectedTotal)
      assert.equal(state.review.counts.minor, expectedTotal)
      assert.equal(state.review.counts.advisories, expectedTotal)
      assert.equal(state.review.counts.unverified, 0)

      if (count === 201) {
        assert.equal(boundary.coverage, 'uncovered')
        assert.match(boundary.executionError, /正确性.*201.*条/)
        assert.deepEqual(boundary.findings, [])
        assert.equal(state.stage, 'S3')
        // 这个角度一条发现都没读成：产物自己没站住，_run 当场返回 needs-revision，
        // 门禁不开，所以这里没有等待器（N10）。
        assert.equal(state.waitingKind, null)
        assert.equal(state.autoPassed?.S3, undefined)
        const blocked = await host.act('gate', { decision: 'pass' })
        assert.equal(blocked.status, 409, JSON.stringify(blocked.body))
        const uncoveredDiagnostic = '这些评审角度声明了未覆盖，不能通过评审'
        const reviewAdvice = '请把没读到的目标文件读完、按实际结论重新评审后再提交'
        assert.ok(state.gateBlockers?.items.some((reason) => reason.includes(uncoveredDiagnostic) && reason.includes(reviewAdvice)),
          '自动通过拒绝理由必须包含既有未覆盖角度诊断与重评建议')
        assert.ok(blocked.body.error.includes(uncoveredDiagnostic), '普通通过拒绝理由必须包含既有未覆盖角度诊断')
        assert.ok(blocked.body.error.includes(reviewAdvice), '普通通过拒绝理由必须包含重评建议')
        assert.ok(state.gateBlockers?.items.includes(blocked.body.error), '自动与普通通过应由同一原因拦截')
        assert.equal((await host.state()).stage, 'S3')

        const skipped = await host.act('gate', { decision: 'skip' })
        assert.equal(skipped.status, 200, JSON.stringify(skipped.body))
      } else {
        assert.notEqual(boundary.coverage, 'uncovered')
        assert.equal(boundary.executionError, undefined)
        assert.deepEqual(boundary.findings.map((finding) => finding.summary),
          Array.from({ length: count }, (_, index) => '边界发现 ' + (index + 1)))
        assert.ok(state.autoPassed?.S3)
        assert.equal(state.stage, 'S4')
      }
      const result = await review
      // 201 条那个角度未覆盖：产物没站住，_run 不挂起，也不会因为用户点了跳过而改口。
      assert.equal(result.decision, count === 201 ? 'needs-revision' : 'pass')
      assert.equal(result.next, count === 201 ? 'S3' : 'S4')
      if (count === 201) {
        const after = await host.state()
        assert.equal(after.stages.find((stage) => stage.id === 'S3').status, 'skipped_by_user')
        assert.deepEqual(after.reviewOverrides.unverifiedAngles, [])
        assert.equal(after.reviewOverrides.coverage, true)
        assert.deepEqual(after.reviewOverrides.coverageAngles, ['correctness'])
        assert.equal(after.review.angles.find((angle) => angle.id === 'correctness').coverage, 'uncovered')
      }
    } finally {
      controller.abort()
      await review.catch(() => {})
    }
  })
}

function strictSignFixture(host) {
  const timeline = []
  const startAt = performance.now()
  let lastRevision = -1
  const state = async () => {
    const view = await host.state()
    assert.ok(Number.isSafeInteger(view.revision) && view.revision > lastRevision, '每次 GET 状态的 revision 应递增')
    lastRevision = view.revision
    assert.equal(view.artifactDefects, null)
    return view
  }
  const sign = async (stage, tool, args, action, payload, expected, beforeDecision) => {
    const startedAt = performance.now()
    assert.equal((await state()).stage, stage)
    const submission = await host.tool(tool, args, { wait: false })
    assert.equal(submission.decision, 'submitted', JSON.stringify(submission))
    assert.ok(submission.gateId)
    const ready = await state()
    assert.equal(ready.waiting, false, '交件立即返回；调用 wait 前尚无等待器')
    assert.equal(ready[action].pending, true)
    assert.equal(ready[action].request.id, submission.gateId)

    const controller = new AbortController()
    const waitAt = performance.now()
    const timeout = setTimeout(() => controller.abort(), 2000)
    const pending = host.tool('flowgate_wait', { gateId: submission.gateId }, { signal: controller.signal })
    void pending.catch(() => {})
    try {
      let waiting = await state()
      let stateRetries = 0
      while (!waiting.waiting && stateRetries < 20) {
        await tick()
        stateRetries += 1
        waiting = await state()
      }
      assert.equal(waiting.waiting, true, stage + ' 的等待器应已注册')
      assert.equal(waiting.waitingKind, action)
      assert.ok(waiting[action].request.id)
      const waitingGateId = waiting[action].request.id
      const gateIdChanged = waitingGateId !== submission.gateId
      assert.equal(gateIdChanged, false)
      const decisionFields = await beforeDecision?.(waiting)
      const confirmation = stage === 'S2' && waiting.reviewDefects?.length ? {
        reviewDefectRound: waiting.reviewDefectRound,
        resolvedReviewDefectIds: waiting.reviewDefects.map(({ id }) => id),
      } : {}
      const response = await host.act(action, { ...payload, ...confirmation, ...decisionFields })
      assert.equal(response.status, 200, JSON.stringify(response.body))
      const outcome = await pending
      assert.equal(outcome.decision, expected)
      assert.equal(outcome.gateId, submission.gateId)
      assert.deepEqual(outcome.submitted, submission.submitted)
      assert.deepEqual(await host.tool('flowgate_wait', { gateId: submission.gateId },
        { signal: AbortSignal.timeout(2000) }), outcome)
      const after = await state()
      assert.equal(after.waiting, false)
      timeline.push({ stage, action: payload.decision, decision: outcome.decision, next: after.finished ? 'done' : after.stage,
        stateRetries, gateIdChanged, submissionGateId: submission.gateId, waitingGateId, httpStatus: response.status, waitMs: Math.round(performance.now() - waitAt), totalMs: Math.round(performance.now() - startedAt) })
      return { beforeSign: waiting, after }
    } finally {
      clearTimeout(timeout)
      controller.abort()
      await pending.catch(() => {})
    }
  }
  return { state, sign, timeline, startAt }
}

await check('N07 严格档通过状态与动作路由完成四阶段，并保留持续发现轮次', async () => {
  const cwd = freshCwd()
  let value = 1
  const host = makeHost(cwd, 'sess-n07-manual-lifecycle', undefined, () => [
    ' M src/app.js', '---numstat---', '1	1	src/app.js', '---patch---',
    'diff --git a/src/app.js b/src/app.js', '--- a/src/app.js', '+++ b/src/app.js',
    '@@ -1 +1 @@', '-export const value = 1', '+export const value = ' + value, '',
  ].join('\n'))
  const { state, sign, timeline, startAt } = strictSignFixture(host)
  try {
    const started = await host.tool('flowgate_start', { brief: '验证 N07 与门禁状态排序', preset: 'strict' })
    assert.equal((await state()).gateMode, 'manual')
    const { after: approved } = await sign('S1', 'flowgate_doc', { html: '<h1>N07 回归</h1>', scope: cleanScope() },
      'doc', { decision: 'approve' }, 'approve')
    assert.equal(approved.scope.frozen, true)

    writeFileSync(join(cwd, 'test', 'app.test.mjs'), [
      "import assert from 'node:assert/strict'",
      "import { readFileSync } from 'node:fs'",
      "assert.equal(readFileSync(new URL('../src/app.js', import.meta.url), 'utf8').trim(), 'export const value = 4')",
      '',
    ].join('\n'))
    let findingId
    for (let round = 1; round <= 3; round += 1) {
      value = round + 1
      writeFileSync(join(cwd, 'src', 'app.js'), 'export const value = ' + value + '\n')
      const { after: developed } = await sign('S2', 'flowgate_gate', { summary: '第 ' + round + ' 轮开发完成' },
        'gate', { decision: 'pass' }, 'pass')
      assert.equal(developed.stage, 'S3')
      assert.deepEqual(developed.devChanges.hunks, [{ file: 'src/app.js', start: 1, intent: '冻结范围第 1 项', lines: [
        { kind: 'del', text: 'export const value = 1' }, { kind: 'add', text: 'export const value = ' + value },
      ] }])

      const payload = round < 3 ? { decision: 'back', to: 'S2', trigger: 'review', note: '再检查同一处发现' } : { decision: 'pass' }
      const { beforeSign, after } = await sign('S3', 'flowgate_review', {
        angles: [{ id: 'correctness', name: '正确性', verdict: 'advisory', findings: [reviewFinding()] }],
      }, 'gate', payload, round < 3 ? 'reject' : 'pass')
      const [finding] = beforeSign.review.angles[0].findings
      findingId ??= finding.id
      assert.ok(findingId)
      assert.equal(finding.id, findingId)
      assert.equal(finding.rounds, round)
      assert.equal(beforeSign.reviewLedger.total, 1)
      assert.equal(beforeSign.reviewLedger.counts.persisting, round === 1 ? 0 : 1)
      assert.equal(after.stage, round < 3 ? 'S2' : 'S4')
    }

    const command = 'node --test test/app.test.mjs'
    const exitCode = await runAcceptanceFixture(cwd, host)
    const { directions } = await state()
    const { after: closed } = await sign('S4', 'flowgate_test', {
      directions: directions.map(({ id, name, pointPlan }) => ({ id, name, points: pointPlan.map((point) => ({ ...point, result: 'pass' })) })),
      acceptance: [{ ac: 'AC-1', method: 'unit', status: 'pass', command, exitCode,
        citations: [{ file: 'src/app.js', line: 1, anchor: 'export const value = 4' }] }],
    }, 'gate', { decision: 'pass' }, 'pass')
    assert.equal(closed.finished, true)
    assert.equal(closed.closure.kind, 'passed')
    assert.equal(closed.skippedCount, 0)
    assert.equal(closed.rollbacks.byReason['review-rejected'], 2)
    assert.equal(closed.reviewLedger.worstStreak, 3)
    assert.equal(closed.gate.pending, false)
    assert.equal(closed.waitingKind, null)
    assert.equal(closed.autoPassed, null)
    const snapshot = readSnapshots(cwd).find(({ id }) => id === started.flowId)
    assert.equal(snapshot.finished, true)
    assert.deepEqual(snapshot.findings.map(({ id, firstSeenRound, lastSeenRound, rounds, state }) => ({ id, firstSeenRound, lastSeenRound, rounds, state })),
      [{ id: findingId, firstSeenRound: 1, lastSeenRound: 3, rounds: 3, state: 'persisting' }])
    console.log('       N07 夹具操作记录 ' + JSON.stringify({ timeline, elapsedMs: Math.round(performance.now() - startAt) }))
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

const n06Doc = () => {
  const report = readFileSync(new URL('../reports/dsh-flowgate-合并核验报告-2026-12-01.html', import.meta.url), 'utf8')
  const data = report.match(/<script type="application\/json" id="report-data">([\s\S]*?)<\/script>/)
  assert.ok(data, '核验报告缺少 report-data')
  const brief = JSON.parse(data[1]).issues.find(({ id }) => id === 'N06')?.copy
  assert.match(brief, /^N06 · P1 · B 族 · /)
  const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const expectations = [
    ['AC-1', 'S3 退回 S2 后继续签收', '旧产物失效，S2 必须重新交件'],
    ['AC-2', 'S2 重新交件并签收', '使用本轮产物推进 S3，随后可完成验收'],
    ['AC-3', '在同一产物状态下切换签收模式', '手动和自动采用相同的产物就绪判据'],
  ]
  const scope = cleanScope({
    shared_contracts: ['S2 交件快照、状态接口与手动和自动门禁共享同一产物判据'],
    acceptance_criteria: expectations.map(([id, when, then]) => ({
      id, when, then,
      verification: id === 'AC-2'
        ? { method: 'unit', procedure: '运行夹具测试验证本轮文件内容', commands: ['node --test test/app.test.mjs'] }
        : { method: 'manual', procedure: '通过宿主动作路由检查退回后签收是否被拒绝' },
    })),
  })
  const rows = expectations.map((cells) => '<tr>' + cells.map((cell) => '<td>' + escape(cell) + '</td>').join('') + '</tr>').join('')
  const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
    '<title>N06 需求</title><style>:root{color-scheme:light dark}pre{white-space:pre-wrap}</style>' +
    '<h1>N06 需求</h1><p>目标：退回后必须重新交件，手动与自动共享判据。</p>' +
    '<p>范围内：S2 产物有效性、退回和重新签收。范围外：桌面渲染与其他报告条目。</p>' +
    '<table><thead><tr><th>编号</th><th>触发</th><th>预期</th></tr></thead><tbody>' + rows + '</tbody></table>' +
    '<h2>报告复制正文</h2><pre>' + escape(brief) + '</pre></html>'
  return { brief, args: { html, scope,
    decisions: [{ question: '产物过期时如何处理？', answer: '清除上一轮开发产物并要求重新交件。' }],
    assumptions: ['使用独立临时工作区的宿主路由夹具。'], open_questions: [],
  } }
}

await check('N06 严格档逐字提交报告正文，经正式动作路由完成回退、重交和验收', async () => {
  const cwd = freshCwd()
  let value = 1
  let collectionStarted
  let releaseCollection
  let lateSubmission
  const inFlight = new Promise((resolve) => { collectionStarted = resolve })
  const obsoleteSummary = new Promise((resolve) => { releaseCollection = resolve })
  let deferNextCollection = true
  const host = makeHost(cwd, 'sess-n06-strict-lifecycle', undefined, () => {
    if (deferNextCollection) {
      deferNextCollection = false
      collectionStarted()
      return obsoleteSummary
    }
    return [
      ' M src/app.js', '---numstat---', '1	1	src/app.js', '---patch---',
      'diff --git a/src/app.js b/src/app.js', '--- a/src/app.js', '+++ b/src/app.js',
      '@@ -1 +1 @@', '-export const value = 1', '+export const value = ' + value, '',
    ].join('\n')
  })
  const { state, sign, timeline } = strictSignFixture(host)
  const { brief, args } = n06Doc()
  try {
    const started = await host.tool('flowgate_start', { brief, preset: 'strict' })
    const initial = await state()
    assert.equal(initial.brief, brief)
    assert.equal(initial.preset, 'strict')
    assert.equal(initial.gateMode, 'manual')
    const { beforeSign, after: approved } = await sign('S1', 'flowgate_doc', args,
      'doc', { decision: 'approve' }, 'approve')
    assert.deepEqual(beforeSign.doc.pendingScopeRisks, [])
    assert.equal(beforeSign.doc.html, args.html)
    const embedded = beforeSign.doc.html.match(/<pre>([\s\S]*?)<\/pre>/)[1]
    assert.equal(embedded.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'), brief)
    assert.equal(approved.stage, 'S2')
    assert.equal(approved.scope.frozen, true)
    const persisted = () => readSnapshots(cwd).find(({ id }) => id === started.flowId)
    assert.equal(persisted().brief, brief)
    assert.deepEqual(approved.scope.acceptance.map(({ id }) => id), ['AC-1', 'AC-2', 'AC-3'])
    console.log('       N06 S1 操作记录 ' + JSON.stringify({ briefBytes: Buffer.byteLength(brief), scopeRisks: beforeSign.doc.pendingScopeRisks.length, timeline }))

    value = 2
    writeFileSync(join(cwd, 'src', 'app.js'), 'export const value = 2\n')
    // 用受控的宿主采集暂停旧轮交件，让另一份交件、签收、退回先发生。
    lateSubmission = host.tool('flowgate_gate', { summary: '异步采集的旧交件' }, { wait: false })
    await Promise.race([inFlight, lateSubmission.then((result) => assert.fail('采集暂停前交件已经结束：' + JSON.stringify(result)))])
    const first = await sign('S2', 'flowgate_gate', { summary: '第一轮开发' }, 'gate', { decision: 'pass' }, 'pass')
    assert.equal(first.after.stage, 'S3')
    const firstSnapshot = persisted().snapshot.id
    const finding = reviewFinding({ severity: 'MAJOR', counter: { attempt: '检查上游是否已处理', survived: true } })
    const report = { angles: [{ id: 'correctness', name: '正确性', verdict: 'blocking', findings: [finding] }] }
    const submitted = await host.tool('flowgate_review', report, { wait: false })
    assert.equal(submitted.decision, 'submitted')
    const rejected = await sign('S3', 'flowgate_review', report, 'gate',
      { decision: 'back', to: 'S2', trigger: 'review', note: '旧开发产物必须失效' }, 'reject')
    const [{ id }] = rejected.after.reviewDefects
    assert.deepEqual(rejected.after.reviewDefects, [{ id, file: finding.file, line: finding.line,
      severity: finding.severity, ac: finding.ac, summary: finding.summary }])
    assert.equal(persisted().findings[0].rounds, 1)
    assert.deepEqual(persisted().stages.S2.reviewDefects, rejected.after.reviewDefects)
    assert.equal(rejected.after.stage, 'S2')
    assert.equal(rejected.after.gate.pending, false)
    assert.equal(rejected.after.devChanges, null)
    const rolledBack = persisted()
    assert.equal(rolledBack.snapshot.id, firstSnapshot, '保留上一轮快照作为文件覆盖基线')
    const automaticBlockers = gateBlockers(rolledBack, 'S2')
    releaseCollection(' M src/app.js\n---numstat---\n1\t0\tsrc/app.js\n')
    const obsolete = await lateSubmission
    assert.equal(obsolete.decision, 'stale', JSON.stringify(obsolete))
    assert.equal((await state()).devChanges, null)
    const blockers = []
    for (const mode of ['manual', 'auto']) {
      const switched = await host.act('setGateMode', { mode })
      assert.equal(switched.status, 200, JSON.stringify(switched.body))
      const blocked = await host.act('gate', { decision: 'pass' })
      assert.equal(blocked.status, 409, JSON.stringify(blocked.body))
      const wait = await host.tool('flowgate_wait', { gateId: first.beforeSign.gate.request.id },
        { signal: AbortSignal.timeout(2000) })
      assert.equal(wait.decision, 'pass', JSON.stringify(wait))
      assert.equal(wait.next, 'S3')
      assert.equal(wait.stage, 'S2')
      assert.equal((await state()).stage, 'S2')
      blockers.push({ mode, status: blocked.status, error: blocked.body.error, wait: wait.decision })
    }
    assert.equal(blockers[0].error, blockers[1].error)
    const manual = await host.act('setGateMode', { mode: 'manual' })
    assert.equal(manual.status, 200, JSON.stringify(manual.body))

    value = 3
    writeFileSync(join(cwd, 'src', 'app.js'), 'export const value = 3\n')
    writeFileSync(join(cwd, 'test', 'app.test.mjs'), [
      "import assert from 'node:assert/strict'",
      "import { readFileSync } from 'node:fs'",
      "assert.equal(readFileSync(new URL('../src/app.js', import.meta.url), 'utf8').trim(), 'export const value = 3')",
      '',
    ].join('\n'))
    const second = await sign('S2', 'flowgate_gate', { summary: '第二轮重新交件' }, 'gate', { decision: 'pass' }, 'pass', async (view) => {
      const missing = await host.act('gate', { decision: 'pass' })
      assert.equal(missing.status, 409)
      assert.match(missing.body.error, /还有 1 条评审问题未勾选/)
      const stale = await host.act('gate', { decision: 'skip', reviewDefectRound: view.reviewDefectRound - 1, resolvedReviewDefectIds: [id] })
      assert.equal(stale.status, 409)
      assert.match(stale.body.error, /还有 1 条评审问题未勾选/)
      assert.match(gateBlockers(persisted(), 'S2').join(' '), /还有 1 条评审问题未勾选/)
    })
    assert.equal(second.after.reviewDefects, undefined)
    assert.equal(second.after.stage, 'S3')
    assert.notEqual(second.beforeSign.gate.request.id, first.beforeSign.gate.request.id)
    const secondSnapshot = persisted().snapshot.id
    assert.notEqual(secondSnapshot, firstSnapshot)
    assert.deepEqual(second.after.devChanges.hunks[0].lines.at(-1), { kind: 'add', text: 'export const value = 3' })
    host.read()
    const reviewed = await sign('S3', 'flowgate_review', {
      angles: [{ id: 'correctness', name: '正确性', verdict: 'pass', findings: [] }],
    }, 'gate', { decision: 'pass' }, 'pass')
    assert.equal(reviewed.after.stage, 'S4')
    const command = 'node --test test/app.test.mjs'
    const exitCode = await runAcceptanceFixture(cwd, host)
    const citations = [{ file: 'src/app.js', line: 1, anchor: 'export const value = 3' }]
    const { after: closed } = await sign('S4', 'flowgate_test', {
      directions: reviewed.after.directions.map(({ id, name, pointPlan }) => ({
        id, name, points: pointPlan.map((point) => ({ ...point, result: 'pass' })),
      })),
      acceptance: [
        { ac: 'AC-1', method: 'manual', status: 'pass', citations, summary: '回退后手动签收返回 409，旧门禁等待返回 stale。' },
        { ac: 'AC-2', method: 'unit', status: 'pass', citations, command, exitCode },
        { ac: 'AC-3', method: 'manual', status: 'pass', citations, summary: '两种模式拒绝原因相同，后续手动重交正常推进。' },
      ],
    }, 'gate', { decision: 'pass' }, 'pass', (view) => {
      const manualAcs = ['AC-1', 'AC-3']
      assert.deepEqual(view.closureDecision.unsignedManual, manualAcs)
      assert.ok(view.manualSignoffTicket)
      return { gateId: view.gate.request.id, testId: view.test.id, manualSignoffTicket: view.manualSignoffTicket, manualAcs }
    })
    assert.equal(closed.finished, true)
    assert.equal(closed.closure.kind, 'passed')
    assert.deepEqual(closed.acceptanceDecision.manualSignoff.acs, ['AC-1', 'AC-3'])
    assert.equal(closed.skippedCount, 0)
    assert.equal(closed.rollbacks.byReason['review-rejected'], 1)
    assert.equal(closed.autoPassed, null)
    assert.deepEqual(closed.acceptance.items.map(({ status }) => status), ['pass', 'pass', 'pass'])
    assert.equal(persisted().finished, true)
    console.log('       N06 生命周期操作记录 ' + JSON.stringify({
      timeline, blockers, automaticBlockers, obsoleteDecision: obsolete.decision,
      firstSnapshot, rollbackSnapshot: rolledBack.snapshot.id, secondSnapshot,
    }))
    assert.match(automaticBlockers.join('\n'), /当前开发轮次还没有提交开发摘要/, '历史快照不能满足自动门禁')
  } finally {
    releaseCollection('')
    await lateSubmission?.catch(() => {})
    rmSync(cwd, { recursive: true, force: true })
  }
})

await check('N06 S2 采集不完整时，手动签收和自动等待返回同一阻塞原因', async () => {
  const cwd = freshCwd()
  let summary = ' M src/app.js\n'
  const host = makeHost(cwd, 'sess-n06-incomplete-dev-summary', undefined, () => summary)
  try {
    await host.tool('flowgate_start', { brief: '核对不完整的开发摘要', preset: 'fast' })
    await host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() })
    assert.match(host.commandDenial('npm test'), /此命令未获授权.*待补清单/s)
    const submission = await host.tool('flowgate_gate', { summary: '采集缺少 numstat' }, { wait: false })
    assert.equal(submission.decision, 'needs-revision', JSON.stringify(submission))
    assert.match(submission.revisions[0], /开发快照不完整/)
    const state = await host.state()
    assert.equal(state.stage, 'S2')
    assert.equal(state.waiting, false)
    assert.equal(state.gate.pending, false)
    assert.deepEqual(state.pendingCommands.map(({ command }) => command), ['npm test'])
    const auto = await host.tool('flowgate_wait', {}, { signal: AbortSignal.timeout(2000) })
    assert.equal(auto.decision, 'needs-revision', JSON.stringify(auto))
    assert.deepEqual(auto.revisions, submission.revisions)
    const manual = await host.act('setGateMode', { mode: 'manual' })
    assert.equal(manual.status, 200, JSON.stringify(manual.body))
    const blocked = await host.act('gate', { decision: 'pass' })
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body))
    assert.equal(blocked.body.error, auto.revisions[0])
    assert.equal((await host.state()).stage, 'S2')

    summary = ' M src/app.js\n---numstat---\n1\t0\tsrc/app.js\n'
    const retried = await host.tool('flowgate_gate', { summary: '重新采集' }, { wait: false })
    assert.equal(retried.decision, 'submitted', JSON.stringify(retried))
    const response = await host.act('gate', { decision: 'pass' })
    assert.equal(response.status, 200, JSON.stringify(response.body))
    assert.equal((await host.state()).stage, 'S3')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

await check('N06 先批准 S1 后调用 wait，记录同一交件的实际回执', async () => {
  const cwd = freshCwd()
  const host = makeHost(cwd, 'sess-n06-approve-before-wait')
  const { brief, args } = n06Doc()
  try {
    await host.tool('flowgate_start', { brief, preset: 'strict' })
    const submission = await host.tool('flowgate_doc', args, { wait: false })
    assert.equal(submission.decision, 'submitted', JSON.stringify(submission))
    const ready = await host.state()
    assert.equal(ready.waiting, false)
    assert.equal(ready.doc.request.id, submission.gateId)
    const response = await host.act('doc', { decision: 'approve' })
    assert.equal(response.status, 200, JSON.stringify(response.body))
    const waitAt = performance.now()
    const outcome = await host.tool('flowgate_wait', { gateId: submission.gateId },
      { signal: AbortSignal.timeout(2000) })
    const after = await host.state()
    const waitMs = Math.round(performance.now() - waitAt)
    console.log('       N06 先批准后等待 ' + JSON.stringify({
      approvalHttp: response.status, gateId: submission.gateId, decision: outcome.decision,
      message: outcome.message, stage: after.stage, waiting: after.waiting, waitMs,
    }))
    assert.equal(outcome.decision, 'approve', JSON.stringify(outcome))
    assert.equal(outcome.gateId, submission.gateId)
    assert.equal(outcome.next, 'S2')
    assert.deepEqual(outcome.submitted, submission.submitted)
    assert.equal(after.stage, 'S2')
    assert.equal(after.scope.frozen, true)
    assert.equal(after.waiting, false)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

await check('替换交件、重启和写入失败后仍能按原 gateId 收到唯一决定', async () => {
  const cwd = freshCwd()
  const sessionId = 'sess-gate-receipt-recovery'
  let host = makeHost(cwd, sessionId)
  const { brief, args } = n06Doc()
  const wait = (gateId, signal = AbortSignal.timeout(2000)) => host.tool('flowgate_wait', { gateId }, { signal })
  try {
    const start = await host.tool('flowgate_start', { brief, preset: 'strict' })
    const old = await host.tool('flowgate_doc', args, { wait: false })
    const submitted = await host.tool('flowgate_doc', { ...args, html: args.html.replace('</body>', '<p>更新方案</p></body>') + '<!-- 更新 -->' }, { wait: false })
    assert.notEqual(old.gateId, submitted.gateId)
    assert.equal((await wait(old.gateId)).decision, 'stale')
    assert.equal((await host.state()).waiting, false)

    host = makeHost(cwd, sessionId)
    assert.equal((await host.state()).doc.request.id, submitted.gateId)
    const controller = new AbortController()
    const pending = wait(submitted.gateId, controller.signal)
    try {
      for (let i = 0; i < 20 && !(await host.state()).waiting; i++) await tick()
      assert.equal((await host.state()).waiting, true)
      const snapshot = () => readSnapshots(cwd).find(({ id }) => id === start.flowId)
      const before = snapshot()
      const auditBefore = readEvents(cwd).events
      const db = new DatabaseSync(join(storeRoot(), 'flowgate.sqlite'))
      try {
        db.exec("CREATE TRIGGER block_gate_audit BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT, 'gate audit blocked'); END")
        const failed = await host.act('doc', { decision: 'approve' })
        assert.equal(failed.status, 409, JSON.stringify(failed.body))
        // R2：写盘失败必须带 storage-failed——只有这个码会被 pauseAfterStorageFailure
        // 接住，把流程停在原地；以前它抛的是不带码的普通 Error，流程会带着
        // 「内存过了、盘上没过」的状态继续往前跑。
        assert.equal(failed.body.code, 'storage-failed', JSON.stringify(failed.body))
        // 收尾必须在同一条错误里说清：流程停了，或停不下来也照样要说清楚。
        assert.match(String(failed.body.error), /流程已(在内存里)?暂停/u)
      } finally {
        db.exec('DROP TRIGGER IF EXISTS block_gate_audit')
        db.close()
      }
      assert.deepEqual(snapshot(), before)
      assert.deepEqual(readEvents(cwd).events, auditBefore)
      assert.equal(existsSync(join(dataRoot(cwd), 'scope.json')), false)
      const current = await host.state()
      assert.equal(current.stage, 'S1')
      assert.equal(current.waiting, true)
      assert.equal(current.doc.request.id, submitted.gateId)
      controller.abort()
      const halted = await pending
      assert.equal(halted.decision, 'halt')
      assert.equal(halted.gateId, submitted.gateId)
    } finally {
      controller.abort()
      await pending.catch(() => {})
    }

    host = makeHost(cwd, sessionId)
    // 那次写盘失败会把流程停下，但暂停位本身也要落盘——同一次故障里它同样可能没写进去，
    // 那时错误文案会直说「重启后会回到未暂停」。所以这里不假设一定暂停：
    // 还在暂停就先恢复，不在就说明磁盘上的状态本来就能继续。
    const pausedState = await host.state()
    assert.equal(pausedState.doc.request.id, submitted.gateId)
    if (pausedState.pause?.pauseReason === 'storage') {
      // R14：暂停只能由用户解除。夹具扮演用户，走界面点「恢复」的那条动作路由（带 expected）。
      const descriptor = pausedState.actions.pauseControl
      assert.equal(descriptor.action, 'resume')
      const resumed = await host.act(descriptor.action, { ...descriptor.payload, resumeHint: '核对开发摘要' })
      assert.equal(resumed.status, 200, JSON.stringify(resumed.body))
      assert.equal(resumed.body.pause, null)
    }
    const approved = await host.act('doc', { decision: 'approve' })
    assert.equal(approved.status, 200, JSON.stringify(approved.body))
    host = makeHost(cwd, sessionId)
    const receipt = await wait(submitted.gateId)
    assert.equal(receipt.decision, 'approve')
    assert.equal(receipt.gateId, submitted.gateId)
    assert.deepEqual(receipt.submitted, submitted.submitted)
    assert.equal(receipt.next, 'S2')
    assert.deepEqual(await wait(submitted.gateId), receipt)
    assert.equal((await wait(old.gateId)).decision, 'stale')
    assert.equal((await host.state()).waiting, false)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

await check('R10 坏掉的 scope.json 说「读不出来」，不是「写不进去」，原文件一个字节都不动', async () => {
  const cwd = freshCwd()
  const host = makeHost(cwd, 'sess-r10-broken-ward')
  const { brief, args } = n06Doc()
  try {
    await host.tool('flowgate_start', { brief, preset: 'strict' })
    await host.tool('flowgate_doc', args, { wait: false })
    const file = join(dataRoot(cwd), 'scope.json')
    mkdirSync(dataRoot(cwd), { recursive: true })
    // 盘上那份读不动（坏 JSON）。以前这个错误会被外层 catch 包成「scope.json 无法写入」，
    // 用户照着去查目录权限，而真正的问题是文件本身打不开。
    writeFileSync(file, '{ 这不是 JSON', 'utf8')
    const before = readFileSync(file)
    const response = await host.act('doc', { decision: 'approve' })
    assert.equal(response.status, 409, JSON.stringify(response.body))
    assert.match(String(response.body.error), /scope\.json 读不出来/u)
    assert.match(String(response.body.error), /一个字节都没动/u)
    assert.deepEqual(readFileSync(file), before)
    const state = await host.state()
    assert.equal(state.stage, 'S1')
    assert.equal(state.scope.frozen, false)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

await check('R10 状态没存上时盘上那份没生效的凭据被收回去，重试成功才留下凭据', async () => {
  const cwd = freshCwd()
  const sessionId = 'sess-r10-rollback'
  let host = makeHost(cwd, sessionId)
  const { brief, args } = n06Doc()
  try {
    const start = await host.tool('flowgate_start', { brief, preset: 'strict' })
    const submitted = await host.tool('flowgate_doc', args, { wait: false })
    const file = join(dataRoot(cwd), 'scope.json')
    const db = new DatabaseSync(join(storeRoot(), 'flowgate.sqlite'))
    try {
      db.exec("CREATE TRIGGER block_r10_ward BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT, 'r10 blocked'); END")
      const failed = await host.act('doc', { decision: 'approve' })
      assert.equal(failed.status, 409, JSON.stringify(failed.body))
      assert.equal(failed.body.code, 'storage-failed', JSON.stringify(failed.body))
      // 这次写进盘的那份凭据从没生效过。收不回去，下一次冻结就会把它当成
      // 「上一版批过什么」归档——历史表里多一件没发生过的事。
      assert.equal(existsSync(file), false)
    } finally {
      db.exec('DROP TRIGGER IF EXISTS block_r10_ward')
      db.close()
    }
    host = makeHost(cwd, sessionId)
    const paused = await host.state()
    assert.equal(paused.doc.request.id, submitted.gateId)
    if (paused.pause?.pauseReason === 'storage') {
      const descriptor = paused.actions.pauseControl
      assert.equal(descriptor.action, 'resume')
      const resumed = await host.act(descriptor.action, { ...descriptor.payload, resumeHint: '核对开发摘要' })
      assert.equal(resumed.status, 200, JSON.stringify(resumed.body))
      assert.equal(resumed.body.pause, null)
    }
    const approved = await host.act('doc', { decision: 'approve' })
    assert.equal(approved.status, 200, JSON.stringify(approved.body))
    const state = await host.state()
    assert.equal(state.stage, 'S2')
    assert.equal(state.scope.frozen, true)
    const written = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(written.frozen_at, state.scope.frozenAt)
    // 盘上从来只有一份生效过的凭据：失败那次没有留下「上一版」，
    // 所以这条流程的归档里不该有 supplement / reapproved。
    const rows = readWardHistory(cwd).filter((row) => row.flow_id === start.flowId)
    assert.deepEqual(rows.filter((row) => row.kind === 'supplement' || row.kind === 'reapproved'), [])
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

await check('FG23 自动模式停在 S4，逐项确认人工验收后才能通过', async () => {
  const cwd = freshCwd()
  const host = makeHost(cwd, 'sess-auto-manual-signoff')
  const manualAcs = ['AC-1', 'AC-2']
  const files = ['src/app.js', 'test/app.test.mjs']
  try {
    await host.tool('flowgate_start', { brief: '核对人工验收签收', preset: 'fast' })
    const scope = cleanScope({
      commands: [], command_sources: [],
      acceptance_criteria: manualAcs.map((id, index) => ({
        id, when: '完成夹具改动', then: '预期代码存在',
        verification: { method: 'manual', procedure: '人工核对代码', files: [files[index]] },
      })),
    })
    const doc = await host.tool('flowgate_doc', { html: '<p>人工核对</p>', scope })
    assert.equal(doc.decision, 'approve', JSON.stringify(doc))
    const gate = await host.tool('flowgate_gate', { summary: '开发完成' })
    assert.equal(gate.next, 'S3', JSON.stringify(gate))
    files.forEach(host.read)
    const review = await host.tool('flowgate_review', {
      angles: [{ id: 'correctness', name: '正确性', verdict: 'pass', findings: [] }],
    })
    assert.equal(review.next, 'S4', JSON.stringify(review))
    const { directions } = await host.state()
    const anchors = ['export const value = 1', 'import assert from']
    const test = await host.tool('flowgate_test', {
      directions: directions.map(({ id, name, pointPlan }) => ({
        id, name, points: pointPlan.map((point) => ({ ...point, result: 'pass' })),
      })),
      acceptance: manualAcs.map((ac, index) => ({
        ac, method: 'manual', status: 'pass', summary: '已核对代码',
        citations: [{ file: files[index], line: 1, anchor: anchors[index] }],
      })),
    })
    assert.equal(test.decision, 'halt', JSON.stringify(test))
    assert.equal(test.waitReason, 'auto-blocked')
    assert.match(test.blockers.join('\n'), /人工/)
    const view = await host.state()
    assert.equal(view.stage, 'S4')
    assert.equal(view.finished, false)
    assert.equal(view.gate.pending, true)
    assert.deepEqual(view.closureDecision.unsignedManual, manualAcs)
    assert.ok(view.manualSignoffTicket)

    const payload = { decision: 'pass', gateId: view.gate.request.id, testId: view.test.id,
      manualSignoffTicket: view.manualSignoffTicket, manualAcs }
    const missingGate = await host.act('gate', { ...payload, gateId: undefined })
    assert.equal(missingGate.status, 409, JSON.stringify(missingGate.body))
    assert.match(missingGate.body.error, /人工.*凭据/)
    const partial = await host.act('gate', { ...payload, manualAcs: ['AC-1'] })
    assert.equal(partial.status, 409, JSON.stringify(partial.body))
    assert.match(partial.body.error, /人工.*确认/)
    assert.equal((await host.state()).finished, false)

    const signed = await host.act('gate', payload)
    assert.equal(signed.status, 200, JSON.stringify(signed.body))
    const closed = await host.state()
    assert.equal(closed.finished, true)
    assert.equal(closed.closure.kind, 'passed')
    assert.deepEqual(closed.acceptanceDecision.manualSignoff.acs, manualAcs)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

// FG-E03：终态是共享事实——S4 通过后回执与摘要都念 TERMINAL_LABEL 的人话，不再出现「done（…）」。
await check('自动通过模式走完全程：终态回执与摘要统一念「流程已结束」', async () => {
  const cwd = freshCwd()
  const host = makeHost(cwd, 'sess-auto-full-done', (label) => [reviewFinding({ summary: label + ' 的有效发现' })])
  try {
    await host.tool('flowgate_start', { brief: '全程自动', preset: 'fast' })
    assert.equal((await host.tool('flowgate_doc', { html: '<p>全程</p>', scope: cleanScope() })).frozen, true)
    const gate = await host.tool('flowgate_gate', { summary: '开发完成' })
    assert.equal(gate.next, 'S3', JSON.stringify(gate))
    const review = await host.tool('flowgate_review_run', {})
    assert.equal(review.decision, 'pass', JSON.stringify(review))
    assert.equal(review.next, 'S4')
    const exitCode = await runAcceptanceFixture(cwd, host)
    const { directions } = await host.state()
    // FG-E03：S4 验收前宿主真跑一次 AC 声明的命令并采到输出（emit tools/result）——
    // 自动通过不能建立在没人观测过的执行上。
    // 夹具没有宿主 shell 工具（注册表里只有 flowgate_*）：emit 与 mock shell.run
    // 同形的返回值，对齐宿主在工具结果返回后 emit tools/result 的契约。
    // 宿主的工具结果形状：{ isError: false, value: { exitCode, stdout, stderr, ... } }。
    // emit 的 result 必须与 mock shell.run 的返回值同形，否则审计层读不到输出（shellResultOf）。
    const shellRunResult = await host.shell.run({ command: 'node --test test/app.test.mjs' })
    const shellResult = { isError: false, value: shellRunResult }
    assert.equal(shellRunResult.exitCode, 0, JSON.stringify(shellRunResult))
    host.emit(host.execOf('shell', { command: 'node --test test/app.test.mjs' }), shellResult)
    const test = await host.tool('flowgate_test', {
      directions: directions.map(({ id, name, pointPlan }) => ({ id, name, points: pointPlan.map((point) => ({ ...point, result: 'pass' })) })),
      acceptance: [{ ac: 'AC-1', method: 'unit', status: 'pass', command: 'node --test test/app.test.mjs', exitCode,
        citations: [{ file: 'src/app.js', line: 1, anchor: 'export const value = 1' }] }],
    })
    assert.equal(test.decision, 'pass', JSON.stringify(test))
    assert.equal(test.next, 'done')
    assert.doesNotMatch(test.message, /done\(/u)
    assert.match(test.message, /流程已结束（全部验收通过）/, test.message)
    const status = await host.tool('flowgate_status', {})
    assert.doesNotMatch(status.summary, /当前阶段：/u)
    assert.match(status.summary, /状态：流程已结束（全部验收通过）/u)
    const view = await host.state()
    assert.equal(view.finished, true)
    // view 的终态口径（R1）：stage 归 null、真实阶段进 endedStage，结束方式由 closure 承载。
    assert.equal(view.stage, null)
    assert.equal(view.endedStage, 'S4')
    assert.equal(view.closure?.kind, 'passed')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

console.log('\n全部通过：' + passed + ' 项')
if (failures.length) {
  console.log('失败：' + failures.length + ' 项')
  for (const item of failures) console.log(' - ' + item.name + '：' + (item.error?.stack ?? item.error))
  process.exitCode = 1
}
