import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'

// ---------------------------------------------------------------------------
// R18：点名了不存在的节，不能静默变成「整份打回」。
//
// 以前 decideDoc 的 revise 分支是一句 filter：认不出的节名直接丢掉，丢空之后
// 又写成 null，而 null 的既有语义是「整份打回」——用户点错一个字，得到的是一次
// 三节全改，事件里也只留下「整份打回」，事后无法查证他到底点了哪一节。
//
// 现在未知节名当场报错（code=revision-target-unknown，路由层回 409），
// 流程状态一个字节都不动；点对了仍然只打回那一节。
//
// 每一条用例都真跑链路（start → 交文档 → 点「修改需求」），不构造快照。
// 夹具是 test/r17-kind.test.mjs 那份最小自包含副本。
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
        return { get: () => ({ followup: (message) => Promise.resolve(textOf(message)) }) }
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

  const execOf = (name, args) => ({
    name,
    arguments: args,
    agent: { session: { header: { id: sessionId, cwd } } },
    signal: undefined,
  })

  const GRILL = {
    decisions: [{ question: '这一节怎么改？', answer: '只驳回被点名的那一节' }],
    assumptions: [],
    open_questions: [],
  }
  const tool = (name, args, opts = {}) => {
    const definition = tools.get(name)
    assert.ok(definition, '工具未注册：' + name)
    const prepared = name === 'flowgate_doc' ? { ...GRILL, ...args } : args
    return Promise.resolve(definition.execute(prepared, execOf(name, prepared)))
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

  return { tools, routes, tool, request, state, act, cwd }
}

function freshCwd() {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-r18-'))
  mkdirSync(join(dir, 'src'), { recursive: true })
  mkdirSync(join(dir, 'test'), { recursive: true })
  writeFileSync(join(dir, 'src', 'app.js'), 'export const value = 1\n')
  writeFileSync(join(dir, 'test', 'app.test.mjs'), "import assert from 'node:assert/strict'\nassert.equal(1, 1)\n")
  return dir
}

const cleanScope = () => ({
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
})

const PARTS = { doing: '把 value 改成 2', not_doing: '不改测试框架', done_when: 'node --test 全绿' }

/** 开一条流程并交上一份三节齐全的文档：这一步之后才有「修改需求」可点。 */
async function ready() {
  const cwd = freshCwd()
  const host = makeHost(cwd, 'sess-r18')
  await host.tool('flowgate_start', { brief: '分节驳回只认三节', preset: 'strict' })
  const submitted = await host.tool('flowgate_doc', { restatement_parts: PARTS, scope: cleanScope() })
  assert.equal(submitted.decision, 'submitted', '文档应当提交成功：' + JSON.stringify(submitted))
  return host
}

// 1. 一个不存在的节名：整次不生效，并点名合法的三节。
await check('点名不存在的节 → 409 且列出三节，流程状态不动', async () => {
  const host = await ready()
  const before = await host.state()
  assert.equal(before.stage, 'S1')
  assert.ok(before.doc?.restatementParts?.done_when, '文档应当已提交：' + JSON.stringify(before.doc))

  const res = await host.act('doc', { decision: 'revise', revisionTargets: ['bogus'] })
  assert.equal(res.status, 409, '非法节名应当被拒：' + JSON.stringify(res.body))
  assert.equal(res.body.code, 'revision-target-unknown')
  for (const key of ['doing', 'not_doing', 'done_when']) {
    assert.match(res.body.error, new RegExp(key), '报错里应当列出 ' + key + '：' + res.body.error)
  }
  assert.match(res.body.error, /bogus/, '报错应当念出收到的那个值：' + res.body.error)

  const after = await host.state()
  assert.ok(!after.doc?.decision, '被拒的这次不该落任何决定：' + JSON.stringify(after.doc?.decision))
  // 没有落盘时这个字段根本不存在（JSON 里是 undefined），只要不是数组就算没写。
  assert.ok(!after.doc?.revisionTargets, '不该留下节名：' + JSON.stringify(after.doc?.revisionTargets))
  assert.ok(after.doc?.html, '文档不该被清空')
  assert.equal(after.stage, 'S1', '阶段不该动')
})

// 2. 一半合法一半非法：不能「能认的先生效」，整次都不生效。
await check('合法与非法混在一起 → 整次被拒，合法的那个也不生效', async () => {
  const host = await ready()
  const res = await host.act('doc', { decision: 'revise', revisionTargets: ['done_when', 'bogus'] })
  assert.equal(res.status, 409, '混了非法值也应当被拒：' + JSON.stringify(res.body))
  const after = await host.state()
  assert.ok(!after.doc?.decision, '不该部分生效')
  assert.ok(!after.doc?.revisionTargets, '合法的那个也不该留下：' + JSON.stringify(after.doc?.revisionTargets))
})

// 3. 正常的分节驳回不回退：点哪一节就只打回哪一节。
await check('点名 done_when → 200 且只打回这一节', async () => {
  const host = await ready()
  const res = await host.act('doc', { decision: 'revise', revisionNote: '验收口径要改', revisionTargets: ['done_when'] })
  assert.equal(res.status, 200, '合法的分节驳回应当成功：' + JSON.stringify(res.body))
  const after = await host.state()
  assert.equal(after.doc?.decision?.kind, 'revise')
  assert.deepEqual(after.doc?.revisionTargets, ['done_when'])
  assert.equal(after.doc?.revisionNote, '验收口径要改')
  assert.equal(after.doc?.html, null, '改需求后文档要清空等重交')
  assert.equal(after.stage, 'S1')
})

// 4. 不带节名仍然是「整份打回」：R7 的约定不改。
await check('不带节名 → 200 且 revisionTargets 为 null（整份）', async () => {
  const host = await ready()
  const res = await host.act('doc', { decision: 'revise', revisionNote: '整份重写' })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  const after = await host.state()
  assert.equal(after.doc?.revisionTargets, null)
  assert.equal(after.doc?.decision?.kind, 'revise')
})

// 5. 重复点同一节：去重，不留两个一样的。
await check('同一节点两次 → 去重成一个', async () => {
  const host = await ready()
  const res = await host.act('doc', { decision: 'revise', revisionTargets: ['doing', 'doing'] })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  const after = await host.state()
  assert.deepEqual(after.doc?.revisionTargets, ['doing'])
})

if (failures.length) {
  console.log('\nR18 失败 ' + failures.length + ' 项 / 通过 ' + passed + ' 项')
  process.exitCode = 1
} else {
  console.log('\n全部通过：' + passed + ' 项')
}
