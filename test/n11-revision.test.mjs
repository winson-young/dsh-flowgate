import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, currentService } from '../lib/index.js'
import { readSnapshots } from '../lib/snapshot.js'
import { readEvents as readAudit } from '../lib/store.js'

// ---------------------------------------------------------------------------
// N11：产物被拦下之后，得有人能把它推回去（G48）。
//
// 以前交件被产物缺陷拦下，只换来一个工具返回值：门禁不开、视图不记录、Agent 不知道，
// 于是这份产物就永远停在那里。这一组用例钉住修复后的四件事：
//   1) 拦下时 flowgate_review 回 needs-revision，门禁真的不开；
//   2) 视图新增 view.artifactDefects，记下被拦下的阶段、原因和重提次数；
//   3) requestRevision 把「重新提交」回传给 Agent，且不重复投递、不覆盖已有报告；
//   4) 签收被拒（有阻塞发现）也要回传 Agent，并写审计。
//
// 夹具是 gatemode.test.mjs 那份的最小自包含副本：不 import 其它 test 文件的内部函数。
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

function makeHost(cwd, sessionId) {
  const tools = new Map()
  const routes = []
  const handlers = new Map()
  let guard
  // Agent 投递的捕获：requestRevision 与签收被拒都要回传 Agent，这里就是「Agent 收到了什么」。
  const followups = []
  const textOf = (message) => {
    if (typeof message === 'string') return message
    const content = message?.content
    if (Array.isArray(content)) {
      return content.map((part) => (typeof part === 'string' ? part : (part?.text ?? ''))).join('')
    }
    return String(message?.text ?? '')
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
        stdout: { text: ' M src/app.js\n---numstat---\n1\t0\tsrc/app.js\n', truncated: false },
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
      if (name === 'sessions') return { get: (id) => ({ header: { id, cwd } }) }
      if (name === 'agents') {
        return {
          get: (id) => ({
            followup: (message) => {
              followups.push(textOf(message))
              return Promise.resolve()
            },
          }),
        }
      }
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

  // flowgate_doc 必须交代追问结果；这一组验的是 N11 的产物回传，追问内容给一份默认清单。
  const GRILL = {
    decisions: [{ question: '这次要改到什么程度？', answer: '把产物被拦下之后的回传路径补齐' }],
    assumptions: [],
    open_questions: [],
  }
  // 交件工具立即返回 submitted，等签收由 flowgate_wait 承担。
  // 默认替用例补上等签收这一步；传 { wait: false } 时不补——「点 pass 被拒」的用例必须这样，
  // 否则那个等待会一直挂到门禁超时。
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
      .then((result) => (opts.wait === false ? result : chainWait(name, result)))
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

  const guardTool = (name, args) => guard(execOf(name, args))
  return { tools, routes, shell, tool, request, state, act, guardTool, cwd, followups }
}

// 一个工作区同时只允许一条流程：每个用例开自己的目录，互不干扰。
// scope 里声明的文件要真的存在，否则快照不完整（S2 门禁会因此不自动放行）。
function freshCwd() {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-n11-'))
  mkdirSync(join(dir, 'src'), { recursive: true })
  mkdirSync(join(dir, 'test'), { recursive: true })
  writeFileSync(join(dir, 'src', 'app.js'), 'export const value = 1\n')
  writeFileSync(join(dir, 'test', 'app.test.mjs'), "import assert from 'node:assert/strict'\nassert.equal(1, 1)\n")
  return dir
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

// 一份「体检无阻塞项也无缺口」的 scope：AC 可执行、有对应命令、命令写了来源。
const cleanScope = (over = {}) => ({
  files_expected_to_change: ['src/app.js', 'test/app.test.mjs'],
  commands: ['node --test test/app.test.mjs'],
  command_sources: [{ command: 'node --test test/app.test.mjs', from: 'package.json scripts.test' }],
  capabilities: [],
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

// 一条站得住的发现：evidence 指向 src/app.js 里真实存在的标识符。
const reviewFinding = (overrides = {}) => ({
  file: 'src/app.js', line: 1, kind: 'defect', severity: 'MINOR', ac: 'AC-1',
  summary: 'value 在失败路径不返回预期', evidence: 'value',
  repro: { when: '调用失败路径', expected: '返回 2', actual: '返回 1' },
  ...overrides,
})
// 「未核实」的构造：evidence 指向目标文件里不存在的标识符，交件时就被拦下。
const unverifiedAngle = () => ({
  id: 'correctness',
  name: '正确性',
  verdict: 'advisory',
  findings: [reviewFinding({ evidence: 'nonexistent' })],
})
// 「门禁能开、但点 pass 会被拒」的构造：阻塞发现是签收时校验的，不是交件时校验的。
// 这条路径不能用「未核实」——未核实在交件时就被拦下，门禁根本不开。
const blockingAngle = () => ({
  id: 'correctness',
  name: '正确性',
  verdict: 'blocking',
  findings: [reviewFinding({
    severity: 'MAJOR',
    summary: '失败路径直接返回 1，AC-1 无法成立',
    counter: { attempt: '我尝试反驳：失败路径也许不在本次改动范围内，但 AC-1 写的就是它。', survived: true },
  })],
})

const readEvents = (cwd) => readAudit(cwd).events
const hasEvent = (events, type, match = {}) => events.some((event) => {
  if (event?.type !== type) return false
  return Object.entries(match).every(([key, value]) => event?.detail?.[key] === value)
})

// strict 档准备到 S3：每一步都要用户点确认，所以 scope 一定冻结、阶段一定停在 S3。
async function reachS3(host) {
  await host.tool('flowgate_start', { brief: '核对评审产物', preset: 'strict' })
  const doc = host.tool('flowgate_doc', { html: '<p>需求</p>', scope: cleanScope() })
  await tick()
  assert.equal((await host.act('doc', { decision: 'approve' })).status, 200)
  await doc
  const dev = host.tool('flowgate_gate', {})
  await tick()
  assert.equal((await host.act('gate', { decision: 'pass' })).status, 200)
  await dev
  const view = await host.state()
  assert.equal(view.stage, 'S3', '准备到 S3 失败：' + JSON.stringify(view.stage))
  return view
}

// 到 S3 之后交一份「全未核实」的评审，返回被拦下之后的现场。
async function blockedAtS3(sessionId) {
  const host = makeHost(freshCwd(), sessionId)
  await reachS3(host)
  const review = await host.tool('flowgate_review', { angles: [unverifiedAngle()] }, { wait: false })
  const view = await host.state()
  return { host, review, view }
}

// ---------------------------------------------------------------------------

await check('交件被产物缺陷拦下：返回 needs-revision，门禁不开', async () => {
  const { review, view } = await blockedAtS3('sess-n11-blocked')
  assert.equal(review.decision, 'needs-revision', '交件结果：' + JSON.stringify(review))
  assert.ok(Array.isArray(review.revisions) && review.revisions.length > 0, '要说明哪里没站住：' + JSON.stringify(review.revisions))
  assert.equal(view.gate?.pending, false, '被拦下时门禁不能开：' + JSON.stringify(view.gate))
  assert.ok(!view.waiting, '被拦下时不该有人在等签收：' + JSON.stringify(view.waiting))
})

await check('view.artifactDefects 记录被拦下的阶段、原因与重提次数', async () => {
  const { view } = await blockedAtS3('sess-n11-view')
  const revision = view.artifactDefects
  assert.ok(revision, '被拦下后 view.artifactDefects 不能是 null：' + JSON.stringify(view.artifactDefects))
  const missing = ['stage', 'items', 'at', 'attempts', 'lastAt', 'lastRequest'].filter((key) => !Object.hasOwn(revision, key))
  assert.deepEqual(missing, [], 'view.artifactDefects 缺少字段：' + missing.join(', '))
  assert.equal(revision.stage, 'S3')
  assert.ok(Array.isArray(revision.items) && revision.items.length > 0, 'items 要写明被拦下的原因：' + JSON.stringify(revision.items))
  assert.ok(revision.items.every((item) => typeof item === 'string'), 'items 是字符串数组：' + JSON.stringify(revision.items))
  assert.equal(revision.attempts, 0, '还没请求过重提，次数是 0')
  assert.equal(typeof revision.at, 'string')
})

await check('requestRevision：200、attempts 0→1、不清空已有报告、Agent 收到重提消息', async () => {
  const { host, view } = await blockedAtS3('sess-n11-request')
  const beforeId = view.review?.id
  assert.ok(beforeId, '被拦下的评审报告应该已经落盘：' + JSON.stringify(view.review))
  host.followups.length = 0
  const response = await host.act('requestRevision', {})
  assert.equal(response.status, 200, JSON.stringify(response.body))
  assert.ok(response.body.artifactDefects, '返回的视图里要有 artifactDefects：' + JSON.stringify(response.body.artifactDefects))
  assert.equal(response.body.artifactDefects.attempts, 1, '请求一次之后 attempts 从 0 变 1')
  assert.equal(response.body.review?.id, beforeId, '请求重提不能把已有报告清掉')
  assert.equal(host.followups.length, 1, 'Agent 要收到一条重提消息：' + JSON.stringify(host.followups))
  // FG-E02 后重提消息逐条列出病因，动作话术是「重新调用 flowgate_review 提交本阶段产物」。
  assert.match(host.followups[0], /重新调用 flowgate_review|重新提交/, '重提消息要说明动作：' + host.followups[0])
  assert.match(host.followups[0], /正确性/, '重提消息要点名具体角度：' + host.followups[0])
})

await check('10 秒内再点一次：仍 200、不重复投递、attempts 变 2', async () => {
  const { host } = await blockedAtS3('sess-n11-repeat')
  host.followups.length = 0
  const first = await host.act('requestRevision', {})
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.equal(first.body.artifactDefects?.attempts, 1, JSON.stringify(first.body.artifactDefects))
  const second = await host.act('requestRevision', {})
  assert.equal(second.status, 200, JSON.stringify(second.body))
  assert.equal(second.body.artifactDefects?.attempts, 2, '再点一次要记账：' + JSON.stringify(second.body.artifactDefects))
  assert.equal(host.followups.length, 1, '10 秒内连点不能重复投递：' + JSON.stringify(host.followups))
})

await check('没有被拦下的产物时 requestRevision 返回 409', async () => {
  const host = makeHost(freshCwd(), 'sess-n11-no-revision')
  await reachS3(host)
  assert.equal((await host.state()).artifactDefects ?? null, null, 'S3 还没交件，artifactDefects 应该是 null')
  const response = await host.act('requestRevision', {})
  assert.equal(response.status, 409, JSON.stringify(response.body))
  assert.match(String(response.body.error ?? ''), /没有被拦下的产物/, '错误文案要说明没有可重提的产物：' + JSON.stringify(response.body))
})

await check('签收被拒要回传 Agent：409 + 拒绝原因 + gate.rejected', async () => {
  const host = makeHost(freshCwd(), 'sess-n11-reject')
  await reachS3(host)
  const review = await host.tool('flowgate_review', { angles: [blockingAngle()] }, { wait: false })
  assert.equal(review.decision, 'submitted', '阻塞发现是签收时才拦的，交件应当成功：' + JSON.stringify(review))
  const opened = await host.state()
  assert.equal(opened.gate?.pending, true, '交件成功后门禁要开：' + JSON.stringify(opened.gate))
  host.followups.length = 0
  const rejected = await host.act('gate', { decision: 'pass' })
  assert.equal(rejected.status, 409, JSON.stringify(rejected.body))
  assert.match(String(rejected.body.error ?? ''), /阻塞发现/, JSON.stringify(rejected.body))
  assert.equal(host.followups.length, 1, '被拒要回传 Agent：' + JSON.stringify(host.followups))
  assert.match(host.followups[0], /阻塞发现/, '回传消息要含拒绝原因：' + host.followups[0])
  assert.match(host.followups[0], /不能通过/, '回传消息要含拒绝原因：' + host.followups[0])
  const events = readEvents(host.cwd)
  assert.ok(hasEvent(events, 'gate.rejected', { stage: 'S3', decision: 'pass' }), '审计流水要有 gate.rejected：' + JSON.stringify(events.map((e) => e.type)))
})

await check('审计流水：被拦下写 gate.artifact_blocked，请求重提写 gate.revision.requested', async () => {
  const { host } = await blockedAtS3('sess-n11-audit')
  const blockedEvents = readEvents(host.cwd)
  assert.ok(hasEvent(blockedEvents, 'gate.artifact_blocked', { stage: 'S3' }), '审计流水要有 gate.artifact_blocked：' + JSON.stringify(blockedEvents.map((e) => e.type)))
  const response = await host.act('requestRevision', {})
  assert.equal(response.status, 200, JSON.stringify(response.body))
  const after = readEvents(host.cwd)
  assert.ok(hasEvent(after, 'gate.revision.requested', { stage: 'S3' }), '审计流水要有 gate.revision.requested：' + JSON.stringify(after.map((e) => e.type)))
})

async function submitReadAngle(host) {
  await host.guardTool('read', { file_path: 'src/app.js' })
  const angle = { id: 'correctness', name: '正确性', verdict: 'pass', findings: [] }
  const submitted = await host.tool('flowgate_review', { angles: [angle] }, { wait: false })
  assert.equal(submitted.decision, 'submitted', JSON.stringify(submitted))
  assert.ok(submitted.gateId, JSON.stringify(submitted))
  return submitted.gateId
}

await check('FG-20：空手工评审退回，阶段和落盘报告保持原样', async () => {
  const host = makeHost(freshCwd(), 'sess-fg20-empty-review')
  const before = await reachS3(host)
  const submitEmpty = () => host.tool('flowgate_review', { angles: [] }, { wait: false })
  const review = await submitEmpty()
  assert.equal(review.decision, 'needs-revision', JSON.stringify(review))
  assert.ok(review.revisions?.length > 0, JSON.stringify(review))
  assert.equal(review.submitted, undefined)
  assert.equal(review.gateId, undefined)
  const after = await host.state()
  assert.equal(after.stage, 'S3')
  assert.equal(after.gate?.pending, false)
  assert.deepEqual(after.review ?? null, before.review ?? null)
  assert.ok(readSnapshots(host.cwd).some((flow) => flow.stage === 'S3'))
  assert.ok(readSnapshots(host.cwd).every((flow) => !flow.review), '空评审不能写入流程快照')

  const gateId = await submitReadAngle(host)
  const saved = readSnapshots(host.cwd).find((flow) => flow.review)?.review
  assert.equal(saved?.angles.length, 1)
  assert.equal((await submitEmpty()).decision, 'needs-revision')
  const current = await host.state()
  assert.equal(current.review?.id, saved.id)
  assert.equal(current.gate?.pending, true)
  assert.deepEqual(readSnapshots(host.cwd).find((flow) => flow.review)?.review, saved)
  const accepted = await host.act('gate', { decision: 'pass', gateId })
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body))
  assert.equal(accepted.body.stage, 'S4')
})

await check('FG-20：只提交未知角度时退回且不落盘', async () => {
  const host = makeHost(freshCwd(), 'sess-fg20-unknown-angle')
  await reachS3(host)
  await host.guardTool('read', { file_path: 'src/app.js' })
  const angle = { id: 'unknown-angle', name: '正确性', verdict: 'pass', findings: [] }
  const review = await host.tool('flowgate_review', { angles: [angle] }, { wait: false })
  assert.equal(review.decision, 'needs-revision', JSON.stringify(review))
  assert.ok(review.revisions?.length > 0, JSON.stringify(review))
  assert.equal(review.submitted, undefined)
  assert.equal((await host.state()).gate?.pending, false)
  assert.ok(readSnapshots(host.cwd).every((flow) => !flow.review))
})

await check('FG-20：空报告退件后可从工作台显式跳过并进入 S4', async () => {
  const host = makeHost(freshCwd(), 'sess-fg20-skip-empty-review')
  const before = await reachS3(host)
  assert.notEqual(before.actions?.skipReview?.allowed, true)
  const review = await host.tool('flowgate_review', { angles: [] }, { wait: false })
  assert.equal(review.decision, 'needs-revision', JSON.stringify(review))

  const state = await host.state()
  const skip = state.actions?.skipReview
  assert.equal(skip?.allowed, true, JSON.stringify(state.actions))
  const pass = state.actions.passReview
  assert.equal(pass.allowed, false)
  const rejected = await host.act(pass.action, pass.payload)
  assert.equal(rejected.status, 409, JSON.stringify(rejected.body))
  const skipped = await host.act(skip.action, skip.payload)
  assert.equal(skipped.status, 200, JSON.stringify(skipped.body))
  assert.equal(skipped.body.stage, 'S4')
  const saved = readSnapshots(host.cwd).find((flow) => flow.stage === 'S4')
  assert.equal(saved?.stages.S3.status, 'skipped_by_user')
  assert.equal(saved?.stages.S3.gate, 'skipped')
  assert.equal(saved?.review ?? null, null)
  assert.ok(hasEvent(readEvents(host.cwd), 'gate.skipped', { stage: 'S3' }))
})

await check('FG-20：历史空评审无法签收通过，仍可显式跳过', async () => {
  const id = 'sess-fg20-legacy-review'
  const host = makeHost(freshCwd(), id)
  await reachS3(host)
  const gateId = await submitReadAngle(host)
  const flow = currentService().get(id)
  // 模拟旧版本保存过的空报告，保留已打开的门禁及其快照。
  flow.review = { ...flow.review, angles: [] }

  const rejected = await host.act('gate', { decision: 'pass', gateId })
  assert.equal(rejected.status, 409, JSON.stringify(rejected.body))
  assert.match(rejected.body.error, /评审.*角度|空.*评审/)
  assert.equal((await host.state()).stage, 'S3')
  assert.equal((await host.state()).gate?.pending, true)

  const skipped = await host.act('gate', { decision: 'skip', gateId })
  assert.equal(skipped.status, 200, JSON.stringify(skipped.body))
  assert.equal(skipped.body.stage, 'S4')
  const receipt = await host.tool('flowgate_wait', { gateId })
  assert.equal(receipt.decision, 'skip')
  assert.ok(hasEvent(readEvents(host.cwd), 'gate.skipped', { stage: 'S3' }))
})

console.log('\n全部通过：' + passed + ' 项')
if (failures.length) {
  console.log('失败：' + failures.length + ' 项')
  for (const item of failures) console.log(' - ' + item.name + '：' + (item.error?.stack ?? item.error))
  process.exitCode = 1
}
