import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'

// ---------------------------------------------------------------------------
// R16：引用对不上与退出码矛盾同一严重度。
//
// 以前只有「退出码非 0 却标成通过」在交件期被拦；引用对不上（文件不存在、
// 行号越界、那一行里没有这段片段、落在 scope 之外）要等到签收期才被降级成
// 未覆盖。于是同一份报告交件回 submitted、门禁亮着，用户一点就把一条从没
// 被验证过的 AC 记成「已接受缺口」——门禁该挡的正是这一刻。
//
// 每一条用例都真跑链路（start → 交件 → 签收），不构造快照。
// 夹具是 test/n11-revision.test.mjs 那份最小自包含副本。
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

  const GRILL = {
    decisions: [{ question: '这次要改到什么程度？', answer: '核对测试证据里的引用' }],
    assumptions: [],
    open_questions: [],
  }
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

  const recordTestResult = () => handlers.get('tools/result')(execOf('ops_bash', { command: 'node --test test/app.test.mjs' }),
    { isError: false, value: { exitCode: 0 }, content: [] })
  return { tools, routes, shell, tool, request, state, act, cwd, followups, recordTestResult }
}

function freshCwd() {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-r16-'))
  mkdirSync(join(dir, 'src'), { recursive: true })
  mkdirSync(join(dir, 'test'), { recursive: true })
  writeFileSync(join(dir, 'src', 'app.js'), 'export const value = 1\n')
  writeFileSync(join(dir, 'test', 'app.test.mjs'), "import assert from 'node:assert/strict'\nassert.equal(1, 1)\n")
  // 存在、能读，但不在冻结 scope 的 files_expected_to_change 里：
  // 用来区分「引用不存在」与「引用落在 scope 之外」这两条不同的缺陷码。
  writeFileSync(join(dir, 'src', 'extra.js'), 'export const extra = 2\n')
  return dir
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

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

const cleanAngle = () => ({
  id: 'correctness',
  name: '正确性',
  verdict: 'advisory',
  findings: [{
    file: 'src/app.js', line: 1, kind: 'defect', severity: 'MINOR', ac: 'AC-1',
    summary: 'value 在失败路径不返回预期', evidence: 'value',
    repro: { when: '调用失败路径', expected: '返回 2', actual: '返回 1' },
  }],
})

async function reachS3(host) {
  await host.tool('flowgate_start', { brief: '核对测试证据引用', preset: 'strict' })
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

/** 到 S4：评审站得住、签收通过，于是测试这一关的门禁才轮得到。 */
async function reachS4(host) {
  await reachS3(host)
  const review = await host.tool('flowgate_review', { angles: [cleanAngle()] }, { wait: false })
  assert.equal(review.decision, 'submitted', '干净的评审应当交件成功：' + JSON.stringify(review))
  const signed = await host.act('gate', { decision: 'pass' })
  assert.equal(signed.status, 200, 'S3 签收失败：' + JSON.stringify(signed.body))
  const view = await host.state()
  assert.equal(view.stage, 'S4', '准备到 S4 失败：' + JSON.stringify(view.stage))
  return view
}

/** 把 S4 的验收方向摊成 flowgate_test 要的形状：全部通过。 */
function passDirections(view) {
  const plan = Array.isArray(view.directions) ? view.directions : []
  assert.ok(plan.length > 0, 'S4 应当有验收方向：' + JSON.stringify(view.directions))
  return plan.map(({ id, name, pointPlan }) => ({
    id,
    name,
    points: pointPlan.map((point) => ({ ...point, result: 'pass' })),
  }))
}

const GOOD_CITATION = { file: 'src/app.js', line: 1, anchor: 'export const value = 1' }

const acceptanceOf = (citation, over = {}) => ([{
  ac: 'AC-1',
  method: 'unit',
  status: 'pass',
  command: 'node --test test/app.test.mjs',
  exitCode: 0,
  citations: [citation],
  ...over,
}])

// ---------------------------------------------------------------------------

await check('S4 引用片段对不上：交件当场退回，缺陷码是 citation-mismatch', async () => {
  const host = makeHost(freshCwd(), 'sess-r16-anchor')
  const view = await reachS4(host)
  const report = {
    directions: passDirections(view),
    acceptance: acceptanceOf({ ...GOOD_CITATION, anchor: 'NOPE-ANCHOR' }),
  }
  const submitted = await host.tool('flowgate_test', report, { wait: false })
  assert.deepEqual(submitted, JSON.parse(JSON.stringify(submitted)), '交件回执必须能无损传给工具调用方')
  assert.ok(submitted.submitted?.id)
  assert.match(submitted.message, /找不到 anchor/)
  const diagnostic = submitted.acceptanceRejections?.[0]
  assert.equal(diagnostic?.ac, 'AC-1')
  assert.equal(diagnostic?.index, 0)
  assert.equal(diagnostic?.rejection?.code, 'citation-mismatch')
  assert.match(diagnostic.rejection.reason, /NOPE-ANCHOR/)
  assert.equal(diagnostic.rejection.anchor, 'NOPE-ANCHOR')
  const status = await host.tool('flowgate_status', {})
  assert.equal(status.stage, 'S4')
  assert.equal(status.blocks.last.kind, 'test')
  assert.equal(status.blocks.last.decision, submitted.decision)
  assert.match(status.blocks.last.first, /NOPE-ANCHOR/)
  const repeated = await host.tool('flowgate_test', report, { wait: false })
  assert.deepEqual(repeated, JSON.parse(JSON.stringify(repeated)))
  assert.equal(repeated.submitted?.id, submitted.submitted.id)
  assert.deepEqual(repeated.acceptanceRejections, submitted.acceptanceRejections)
  assert.deepEqual(repeated.revisions, submitted.revisions)
  assert.equal(submitted.decision, 'needs-revision', '假引用必须在交件那一刻被退回：' + JSON.stringify(submitted))
  assert.match(String(submitted.revisions?.[0] ?? ''), /证据引用对不上/, '退回原因要点明是引用对不上：' + JSON.stringify(submitted.revisions))
  assert.match(String(submitted.revisions?.[0] ?? ''), /找不到 anchor/, '退回原因要说明是片段找不到：' + JSON.stringify(submitted.revisions))
  const after = await host.state()
  assert.equal(after.gate?.pending, false, '被拦下时门禁不能开：' + JSON.stringify(after.gate))
  assert.ok(!after.waiting, '被拦下时不该有人在等签收：' + JSON.stringify(after.waiting))
  const rejection = after.test?.acceptance?.[0]?.rejection
  assert.equal(rejection?.code, 'citation-mismatch', '落盘的标记要带缺陷码：' + JSON.stringify(rejection))
  assert.equal(rejection?.ac, 'AC-1', JSON.stringify(rejection))
  assert.equal(rejection?.file, 'src/app.js', JSON.stringify(rejection))
  assert.equal(rejection?.line, 1, JSON.stringify(rejection))
  assert.equal(rejection?.anchor, 'NOPE-ANCHOR', JSON.stringify(rejection))
})

await check('S3 直传的验收证据被拒收时，共享诊断仍能无损返回', async () => {
  const host = makeHost(freshCwd(), 'sess-r16-review-diagnostic')
  await reachS3(host)
  const receipt = await host.tool('flowgate_review', {
    angles: [cleanAngle()],
    acceptance: acceptanceOf(GOOD_CITATION, { ac: 'AC-404' }),
  }, { wait: false })
  assert.deepEqual(receipt, JSON.parse(JSON.stringify(receipt)))
  assert.equal(receipt.acceptanceRejections?.[0]?.ac, 'AC-404')
  assert.equal(receipt.acceptanceRejections[0].rejection.code, 'unknown-ac')
})

await check('view.artifactDefects.details 给出可核对的定位，与 items 一一对齐', async () => {
  const host = makeHost(freshCwd(), 'sess-r16-details')
  const view = await reachS4(host)
  await host.tool('flowgate_test', {
    directions: passDirections(view),
    acceptance: acceptanceOf({ ...GOOD_CITATION, anchor: 'NOPE-ANCHOR' }),
  }, { wait: false })
  const after = await host.state()
  const defects = after.artifactDefects
  assert.ok(defects, '被拦下后 view.artifactDefects 不能是 null：' + JSON.stringify(defects))
  assert.ok(Array.isArray(defects.details), '要给出结构化定位：' + JSON.stringify(defects))
  assert.equal(defects.details.length, defects.items.length, 'details 与 items 必须一一对齐：' + JSON.stringify(defects))
  const first = defects.details[0]
  assert.equal(first.code, 'citation-mismatch', JSON.stringify(first))
  assert.equal(first.ac, 'AC-1', JSON.stringify(first))
  assert.equal(first.file, 'src/app.js', JSON.stringify(first))
  assert.equal(first.line, 1, JSON.stringify(first))
  assert.equal(first.anchor, 'NOPE-ANCHOR', JSON.stringify(first))
  assert.equal(typeof first.message, 'string', '每条都要带一句人话：' + JSON.stringify(first))
  assert.equal(first.message, defects.items[0], '人话与 items 必须是同一句：' + JSON.stringify({ item: defects.items[0], detail: first.message }))
})

await check('行号越界也是引用对不上，缺陷码同一档', async () => {
  const host = makeHost(freshCwd(), 'sess-r16-line')
  const view = await reachS4(host)
  const submitted = await host.tool('flowgate_test', {
    directions: passDirections(view),
    acceptance: acceptanceOf({ ...GOOD_CITATION, line: 999 }),
  }, { wait: false })
  assert.equal(submitted.decision, 'needs-revision', JSON.stringify(submitted))
  // src/app.js 只有一行内容（末尾换行让行数是 2）：越界必须点名真实行数，而不是「引用对不上」四个字。
  assert.match(String(submitted.revisions?.[0] ?? ''), /只有 2 行，引用的是第 999 行/, JSON.stringify(submitted.revisions))
  const after = await host.state()
  assert.equal(after.test?.acceptance?.[0]?.rejection?.code, 'citation-mismatch', JSON.stringify(after.test?.acceptance?.[0]?.rejection))
})

await check('引用落在冻结 scope 之外：缺陷码是 citation-outside-scope', async () => {
  const host = makeHost(freshCwd(), 'sess-r16-scope')
  const view = await reachS4(host)
  const submitted = await host.tool('flowgate_test', {
    directions: passDirections(view),
    acceptance: acceptanceOf({ file: 'src/extra.js', line: 1, anchor: 'export const extra = 2' }),
  }, { wait: false })
  assert.equal(submitted.decision, 'needs-revision', 'scope 外的引用同样要退回：' + JSON.stringify(submitted))
  assert.match(String(submitted.revisions?.[0] ?? ''), /冻结 scope 之外/, JSON.stringify(submitted.revisions))
  const after = await host.state()
  assert.equal(after.test?.acceptance?.[0]?.rejection?.code, 'citation-outside-scope', JSON.stringify(after.test?.acceptance?.[0]?.rejection))
})

await check('引用站得住时照常交件：artifactDefects 为 null、门禁打开', async () => {
  const host = makeHost(freshCwd(), 'sess-r16-ok')
  const view = await reachS4(host)
  host.recordTestResult()
  const pending = host.tool('flowgate_test', {
    directions: passDirections(view),
    acceptance: acceptanceOf(GOOD_CITATION),
  })
  await tick()
  const after = await host.state()
  assert.equal(after.artifactDefects ?? null, null, '站得住的报告不该有缺陷记录：' + JSON.stringify(after.artifactDefects))
  assert.equal(after.gate?.pending, true, '交件成功后门禁要开：' + JSON.stringify(after.gate))
  assert.equal(after.test?.acceptance?.[0]?.rejection ?? null, null, JSON.stringify(after.test?.acceptance?.[0]))
  const signed = await host.act('gate', { decision: 'pass' })
  assert.equal(signed.status, 200, '站得住的报告应当能签收：' + JSON.stringify(signed.body))
  await pending
})

await check('同一份报告里的两种缺陷各自带码，逐条不串位', async () => {
  const host = makeHost(freshCwd(), 'sess-r16-mixed')
  const view = await reachS4(host)
  const submitted = await host.tool('flowgate_test', {
    directions: passDirections(view),
    acceptance: [
      ...acceptanceOf({ ...GOOD_CITATION, anchor: 'NOPE-ANCHOR' }),
      { ac: 'AC-1', method: 'unit', status: 'pass', command: 'node --test test/app.test.mjs', exitCode: 0 },
    ],
  }, { wait: false })
  assert.equal(submitted.decision, 'needs-revision', JSON.stringify(submitted))
  assert.equal(submitted.revisions?.length, 2, '两条缺陷都要报：' + JSON.stringify(submitted.revisions))
  const after = await host.state()
  const codes = (after.artifactDefects?.details ?? []).map((detail) => detail.code)
  assert.deepEqual(codes, ['citation-mismatch', 'evidence-incomplete'], '逐条缺陷码：' + JSON.stringify(after.artifactDefects?.details))
  assert.equal(after.artifactDefects.details[0].anchor, 'NOPE-ANCHOR', JSON.stringify(after.artifactDefects.details[0]))
  assert.equal(after.artifactDefects.details[1].anchor ?? null, null, '第二条缺的是 citations，不该带上别的定位：' + JSON.stringify(after.artifactDefects.details[1]))
})

console.log('\n全部通过：' + passed + ' 项')
if (failures.length) {
  console.log('失败：' + failures.length + ' 项')
  for (const item of failures) console.log(' - ' + item.name + '：' + (item.error?.stack ?? item.error))
  process.exitCode = 1
}
