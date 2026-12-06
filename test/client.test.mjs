import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createHash, webcrypto } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import React from 'react'
import TestRenderer from 'react-test-renderer'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const require = createRequire(import.meta.url)
const { act } = TestRenderer
const h = React.createElement

// ---------------------------------------------------------------------------
// 浏览器环境替身：只提供客户端 bundle 真正用到的几个全局
// ---------------------------------------------------------------------------

const styleNodes = []
const docListeners = new Map()
globalThis.document = {
  adoptedStyleSheets: [],
  head: { appendChild(node) { styleNodes.push(node) } },
  body: { style: { overflow: '' } },
  getElementById() { return null },
  createElement() { return { id: '', textContent: '' } },
  addEventListener(type, fn) {
    const list = docListeners.get(type) ?? []
    list.push(fn)
    docListeners.set(type, list)
  },
  removeEventListener(type, fn) {
    docListeners.set(type, (docListeners.get(type) ?? []).filter((item) => item !== fn))
  },
}

// 模拟按下 Esc：直接触发弹窗注册在 document 上的 keydown 监听。
function pressEscape() {
  for (const fn of [...(docListeners.get('keydown') ?? [])]) fn({ key: 'Escape' })
}
globalThis.CSSStyleSheet = undefined

let plugin = null
let clientFactory = null
Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto })
// 工作台的页面记忆存在 localStorage 里：这里给一个内存替身，用例之间可清空。
const memoryStore = new Map()
globalThis.window = {
  innerWidth: 1280,
  innerHeight: 720,
  devicePixelRatio: 1,
  localStorage: {
    getItem(key) { return memoryStore.has(key) ? memoryStore.get(key) : null },
    setItem(key, value) { memoryStore.set(key, String(value)) },
    removeItem(key) { memoryStore.delete(key) },
  },
  __ModuleLoader__: {
    load(entry) { clientFactory = entry.factory; plugin = entry.factory(require) },
  },
}

await import('../lib/client.js')

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

const results = []
async function check(name, fn) {
  try {
    await fn()
    results.push({ ok: true, name })
  } catch (error) {
    results.push({ ok: false, name, message: error?.message ?? String(error) })
  }
}

function texts(node, out = []) {
  if (node == null) return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node))
    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) texts(child, out)
    return out
  }
  if (node.children) texts(node.children, out)
  return out
}

function findTags(node, tag, out = []) {
  if (node == null) return out
  if (Array.isArray(node)) {
    for (const child of node) findTags(child, tag, out)
    return out
  }
  if (node.type === tag) out.push(node)
  if (node.children) for (const child of node.children) findTags(child, tag, out)
  return out
}

function flat(node) {
  return texts(node).join(' ')
}

function buttons(node, out = []) {
  if (node == null) return out
  if (Array.isArray(node)) {
    for (const child of node) buttons(child, out)
    return out
  }
  if (node.type === 'button') out.push(node)
  if (node.children) buttons(node.children, out)
  return out
}

function buttonByText(tree, needle) {
  const found = buttons(tree).find((node) => flat(node).includes(needle))
  assert.ok(found, '找不到按钮：' + needle)
  return found
}

function stagesFor(stage) {
  const ids = ['S1', 'S2', 'S3', 'S4']
  const labels = ['需求分析', '开发', '评审', '测试']
  const outputs = ['需求文档 + scope.json', '代码变更', '评审报告', '测试报告']
  const index = ids.indexOf(stage)
  return ids.map((id, i) => ({
    id,
    label: labels[i],
    output: outputs[i],
    status: i < index ? 'passed' : i === index ? 'active' : 'pending',
    skipped: false,
  }))
}

function baseView(stage, patch = {}) {
  return {
    active: true,
    id: 'flow-1',
    rollbackRevision: 'rollback-1',
    title: '会话过期检测',
    stage,
    finished: false,
    preset: 'fast',
    presetInfo: { label: '小功能快速开发', summary: '两个评审角度 + 一个测试方向' },
    presets: {
      fast: { label: '小功能快速开发', summary: '两个评审角度 + 一个测试方向' },
      strict: { label: '大需求严格执行', summary: '四个评审角度 + 三个测试方向' },
    },
    stages: stagesFor(stage),
    skippedCount: 0,
    scope: {
      frozen: true,
      frozenAt: '2026-11-17T10:00:00Z',
      withoutDocApproval: false,
      files: ['src/auth/session.ts'],
      capabilities: ['会话过期检测'],
      sharedContracts: ['src/auth/session.ts 的 checkExpiry(session, now) 签名保持不变'],
      outOfScope: ['OAuth 第三方登录'],
      acceptance: [{ id: 'AC-1', when: '会话超过 30 分钟未活动', then: '返回 401' }],
    },
    doc: { html: null, recommendedPreset: 'fast', reason: '只改两个文件', at: null, pending: false },
    grill: { pending: null, answeredCount: 0, awaiting: false },
    angles: [{ id: 'correctness', name: '正确性', points: ['边界条件'] }],
    angleCatalog: [
      { id: 'correctness', name: '正确性', points: ['边界条件'] },
      { id: 'test-quality', name: '测试质量', points: ['覆盖失败路径'] },
      { id: 'security', name: '安全', points: ['凭据处理'] },
    ],
    directions: [{ id: 'smoke', name: '冒烟验证', points: ['主路径可用'] }],
    directionCatalog: [
      { id: 'smoke', name: '冒烟验证', points: ['主路径可用'] },
      { id: 'regression', name: '回归影响', points: ['旧用例不退化'] },
    ],
    rules: [
      { id: 'scope-only', name: '只改 scope 内的文件', points: ['不新增 scope 之外的文件'] },
      { id: 'no-debug-leftovers', name: '不留调试残留', points: ['不留 console.log / debugger'] },
    ],
    ruleIds: ['scope-only', 'no-debug-leftovers'],
    ruleCatalog: [
      { id: 'scope-only', name: '只改 scope 内的文件', points: ['不新增 scope 之外的文件'] },
      { id: 'no-debug-leftovers', name: '不留调试残留', points: ['不留 console.log / debugger'] },
      { id: 'match-style', name: '与既有代码风格一致', points: ['命名习惯一致'] },
    ],
    review: null,
    reviewOutsideScope: [],
    test: null,
    devChanges: null,
    waiting: false,
    waitingKind: null,
    canSpawn: true,
    createdAt: '2026-11-17T09:00:00Z',
    updatedAt: '2026-11-17T09:30:00Z',
    get actions() {
      const expected = { flowId: this.id, stage: this.stage, revision: this.rollbackRevision }
      // R21：被拦下的产物现在走 gate.blocked，夹具跟着服务端投影走。
      const ready = this.waiting || this.gate?.pending || this.gate?.override || this.gate?.blocked
      const reviewId = this.review?.id
      const risks = (this.review?.blocking ?? 0) > 0 || this.gate?.override || this.gate?.blocked
      const descriptor = (allowed, action, payload) => ({ allowed: Boolean(allowed), action, payload: { ...payload, expected } })
      const preset = Object.fromEntries(['fast', 'strict'].map((key) => {
        const mode = this.stage === 'S1' && !this.doc?.pending && !this.doc?.at && !this.doc?.html ? 'in-place' : 'reopen'
        return [key, { ...descriptor(!this.finished && key !== this.preset, 'preset', { preset: key }), mode,
          effects: mode === 'reopen' ? ['重新提交需求文档'] : [] }]
      }))
      return {
        preset, upgrade: this.preset === 'fast' ? preset.strict : null,
        acceptAdvisories: descriptor(false, 'gate', { decision: 'accept-advisories', reviewId, advisoryIds: [] }),
        acceptRisk: descriptor(this.stage === 'S3' && ready && risks, 'gate', { decision: 'accept-risk', reviewId }),
        passReview: descriptor(this.stage === 'S3' && ready && !risks, 'gate', { decision: 'pass', reviewId }),
        requestRevision: descriptor(this.stage === 'S3' && this.gate?.blocked, 'requestRevision', { reviewId }),
      }
    },
    ...patch,
  }
}

let currentView = null
let posted = []
// 面板读的是「用户添加过的工作区」名单：默认空，用例里按需塞。
let currentMembers = []
let currentHubRevision = 1
const hubRevision = (version) => String(version).repeat(64)
const hubId = (name) => 'w_' + createHash('sha256').update(name).digest('hex')
// add 的返回值要能定制：空目录与有任务/规则的目录要分别断言。
let addResult = null
const listCalls = []
const addCalls = []
const removeCalls = []
const flowCalls = []
const ruleCalls = []
const flowsById = new Map()
const rulesById = new Map()
let flowHandler = null
let ruleHandler = null
let prepareHandler = null
// 写操作（/action）的返回可以定制：失败提示与确认态都靠它验证。
let actionHandler = null
const prepareCalls = []
// 整理请求必须挂上可中止的 signal：超时和「换不到会话」都要能收掉在飞的请求。
const prepareSignals = []
const response = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data })
const hubConflict = () => response({ code: 'hub-registry-conflict', error: '工作台名单已更新，请重新载入后再试。' }, 409)
const withoutFlows = ({ flows: _flows, ...member }) => member
function flowPage(body) {
  const member = currentMembers.find((item) => item.id === body.workspaceId)
  const flows = flowsById.get(body.workspaceId) ?? member?.flows ?? []
  const page = body.page || 1
  const pageSize = body.pageSize || 10
  return { flows: flows.slice((page - 1) * pageSize, page * pageSize), currentFlow: flows.find((flow) => !flow.finished && !flow.cancelled) || null, total: flows.length, page, pageSize, totalPages: Math.max(1, Math.ceil(flows.length / pageSize)) }
}
const stageLabels = { S1: '需求分析', S2: '开发规则', S3: '评审角度', S4: '测试方向' }
function resolveWorkspaceStage(stage, input = null, existing = null) {
  const view = baseView('S2')
  const builtin = existing?.builtin || ({
    S1: [{ id: 'clarity', name: '明确需求目标', points: ['说明现状与目标'] }, { id: 'acceptance', name: '明确验收标准', points: ['逐条给出验收行为'] }],
    S2: view.ruleCatalog, S3: view.angleCatalog, S4: view.directionCatalog,
  })[stage]
  const defaults = existing?.defaults || { fast: stage === 'S2' ? builtin.map((item) => item.id) : [builtin[0].id], strict: builtin.map((item) => item.id) }
  const custom = input?.custom || []
  const edits = input?.edits || []
  const selection = input?.ids ?? null
  const catalog = builtin.map((entry) => edits.find((item) => item.id === entry.id) || entry).concat(custom)
  return { label: stageLabels[stage], configured: input !== null, selection, ids: selection || defaults.fast, defaults, builtin, custom, edits, catalog }
}
function workspaceRules(workspaceId) {
  const stored = rulesById.get(workspaceId)
  if (stored?.stages) return stored
  const legacy = stored || { configured: false, ids: baseView('S2').ruleCatalog.map((rule) => rule.id), custom: [], customCount: 0, catalog: baseView('S2').ruleCatalog }
  const stages = Object.fromEntries(Object.keys(stageLabels).map((stage) => [stage, resolveWorkspaceStage(stage,
    stage === 'S2' && legacy.configured ? { ids: legacy.ids, custom: legacy.custom || [], edits: [] } : null)]))
  return { ...legacy, stages }
}
globalThis.fetch = async (url, init) => {
  const target = String(url)
  if (target.includes('/hub/members')) {
    listCalls.push(1)
    return response({ revision: hubRevision(currentHubRevision), members: currentMembers.map(withoutFlows), file: '~/.dsh-flowgate/hub.json' })
  }
  if (target.includes('/hub/flows')) {
    const body = JSON.parse(init.body)
    assert.equal(init.method, 'POST')
    assert.equal(typeof body.workspaceId, 'string')
    assert.equal(Object.hasOwn(body, 'path'), false)
    flowCalls.push(body)
    return flowHandler ? flowHandler(body) : response(flowPage(body))
  }
  if (target.includes('/hub/prepare')) {
    const body = JSON.parse(init.body)
    assert.equal(Object.hasOwn(body, 'path'), false)
    assert.equal(typeof (body.workspaceId ?? body.sessionId), 'string')
    assert.ok(!(body.workspaceId && body.sessionId))
    prepareCalls.push(body)
    prepareSignals.push(init.signal || null)
    return prepareHandler ? prepareHandler(body, init) : response({ title: body.brief.split(/\r?\n/).find((line) => line.trim())?.trim() || '', status: 'fallback' })
  }
  if (target.includes('/hub/rules')) {
    const body = JSON.parse(init.body)
    assert.equal(init.method, 'POST')
    assert.equal(typeof body.workspaceId, 'string')
    assert.equal(Object.hasOwn(body, 'path'), false)
    ruleCalls.push(body)
    if (ruleHandler) return ruleHandler(body, init)
    if (Object.hasOwn(body, 'stages')) {
      const previous = workspaceRules(body.workspaceId)
      const stages = Object.fromEntries(Object.keys(stageLabels).map((stage) => [stage, resolveWorkspaceStage(stage, body.stages[stage], previous.stages[stage])]))
      rulesById.set(body.workspaceId, { ...previous, stages, ...stages.S2, customCount: stages.S2.custom.length })
    } else if (Object.hasOwn(body, 'rules')) {
      const previous = workspaceRules(body.workspaceId)
      const next = body.rules === null
        ? { configured: false, ids: baseView('S2').ruleCatalog.map((rule) => rule.id), custom: [], customCount: 0, catalog: baseView('S2').ruleCatalog }
        : { ...previous, ...body.rules, configured: true, customCount: body.rules.custom.length, catalog: baseView('S2').ruleCatalog.concat(body.rules.custom) }
      rulesById.set(body.workspaceId, next)
      currentMembers = currentMembers.map((member) => member.id === body.workspaceId ? { ...member, rules: next } : member)
    }
    return response({ rules: workspaceRules(body.workspaceId) })
  }
  if (target.includes('/hub/add')) {
    const body = JSON.parse(init.body)
    addCalls.push(body)
    if (body.revision !== hubRevision(currentHubRevision)) return hubConflict()
    const existing = currentMembers.find((item) => item.path === body.path)
    const member = existing || addResult || {
      id: hubId(body.path),
      path: body.path,
      name: body.path.split('/').pop(),
      missing: false,
      flows: [],
      flowCount: 0,
      activeCount: 0,
      waitingCount: 0,
      rules: { configured: false, ids: null, customCount: 0 },
    }
    if (!existing) {
      currentMembers = currentMembers.concat(member)
      currentHubRevision += 1
    }
    return response({
      revision: hubRevision(currentHubRevision),
      member: withoutFlows(member),
      created: !existing,
      imported: {
        flows: member.flowCount,
        rules: member.rules.ids ? member.rules.ids.length : 0,
        customRules: member.rules.customCount,
      },
    })
  }
  if (target.includes('/hub/remove')) {
    const body = JSON.parse(init.body)
    removeCalls.push(body)
    if (body.revision !== hubRevision(currentHubRevision)) return hubConflict()
    currentMembers = currentMembers.filter((member) => member.id !== body.workspaceId)
    currentHubRevision += 1
    return response({ removed: true, revision: hubRevision(currentHubRevision) })
  }
  if (target.includes('/action')) {
    const body = JSON.parse(init.body)
    posted.push(body)
    if (actionHandler) return actionHandler(body, init)
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  }
  return { ok: true, status: 200, json: async () => currentView }
}

const mounted = []
let seq = 0
async function render(Component, props, withSession = true) {
  const input = withSession ? { ...(props || {}), sessionId: 's' + (++seq) } : (props || {})
  let renderer = null
  await act(async () => {
    renderer = TestRenderer.create(h(Component, input))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  mounted.push(renderer)
  return renderer
}

async function click(node) {
  await act(async () => {
    node.props.onClick({ currentTarget: { focus() {} } })
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
}

async function changeValue(node, value) {
  await act(async () => { node.props.onChange({ target: { value } }) })
}

async function pressKey(node, modifiers = {}) {
  let prevented = 0
  await act(async () => {
    node.props.onKeyDown({ key: 'Enter', preventDefault() { prevented += 1 }, ...modifiers })
  })
  return prevented
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
}

// 设置面板收进弹窗：先点开，再断言弹窗里的分组内容。
async function openSettings(renderer) {
  await click(buttonByText(renderer.toJSON(), '配置角度与规则'))
  return renderer.toJSON()
}

async function switchGroup(renderer, label) {
  await click(buttonByText(renderer.toJSON(), label))
  return renderer.toJSON()
}

function hasButton(tree, needle) {
  return buttons(tree).some((node) => flat(node).includes(needle))
}

function checkboxNodes(tree) {
  const boxes = []
  const walk = (node) => {
    if (!node) return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.type === 'input' && node.props.type === 'checkbox') boxes.push(node)
    if (node.children) walk(node.children)
  }
  walk(tree)
  return boxes
}

function nodeByClass(tree, className) {
  let found = null
  const walk = (node) => {
    if (!node || found) return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.props && node.props.className === className) { found = node; return }
    if (node.children) walk(node.children)
  }
  walk(tree)
  return found
}

function nodeByTag(tree, tag) {
  let found = null
  const walk = (node) => {
    if (!node || found) return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.type === tag) { found = node; return }
    if (node.children) walk(node.children)
  }
  walk(tree)
  return found
}

function nodeByLabel(tree, label) {
  let found = null
  const walk = (node) => {
    if (!node || found) return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.props && node.props['aria-label'] === label) { found = node; return }
    if (node.children) walk(node.children)
  }
  walk(tree)
  return found
}

function nodeByRole(tree, role) {
  let found = null
  const walk = (node) => {
    if (!node || found) return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.props && node.props.role === role) { found = node; return }
    if (node.children) walk(node.children)
  }
  walk(tree)
  return found
}

function inputByPlaceholder(tree, placeholder) {
  let found = null
  const walk = (node) => {
    if (!node || found) return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.type === 'input' && node.props.placeholder === placeholder) { found = node; return }
    if (node.children) walk(node.children)
  }
  walk(tree)
  return found
}

// ---------------------------------------------------------------------------
// 1. 模块契约
// ---------------------------------------------------------------------------

await check('模块导出 name / inject / apply', () => {
  assert.equal(plugin.name, 'dsh-flowgate')
  // workspaces 是可选服务：靠 ctx.get 取，缺了也只影响面板，不该拖垮会话视图。
  assert.deepEqual([...plugin.inject], ['slots'])
  assert.equal(typeof plugin.apply, 'function')
})

const registrations = []
const fakeWorkspaces = { list: { getSnapshot: () => ({ items: [] }), subscribe: () => () => {} } }
plugin.apply({
  slots: {
    inject(_name, callback) { callback() },
    register(options, Component) { registrations.push({ options, Component }) },
  },
  get(name) { return name === 'workspaces' ? fakeWorkspaces : undefined },
})

await check('apply 注册左侧栏面板与会话输入框上方的阶段提示', () => {
  // 会话提示条提供快捷启动入口；门禁仍在工作台确认，两处注册 id 独立。
  assert.equal(registrations.length, 3)
  const names = registrations.map((item) => item.options.name).sort()
  assert.deepEqual(names, ['conversation.input.dock', 'main', 'sidebar.panellist'])
  const byName = (name) => registrations.find((item) => item.options.name === name)
  // 侧栏条目 id 与 main 的 key 必须同名，否则点图标打不开面板。
  assert.equal(byName('sidebar.panellist').options.id, 'flowgate-hub')
  assert.equal(byName('sidebar.panellist').options.label(), '流程工作台')
  assert.equal(byName('main').options.key, 'flowgate-hub')
  // 核对插槽注册的顺序值：提示 30 排在任务 0、目标 10、排队消息 20 之后。
  const dock = byName('conversation.input.dock')
  assert.equal(dock.options.id, 'flowgate-hub-stage-hint')
  assert.equal(dock.options.order, 30)
  assert.ok(dock.options.order > 20, '提示的顺序值必须大于排队消息的顺序值')
})

await check('会话视图仍不注册：流程状态只走输入框上方那一行', () => {
  assert.equal((registrations.filter((item) => item.options.name === 'conversation.view')).length, 0)
  assert.equal((registrations.filter((item) => item.options.name === 'conversation.input.dock')).length, 1)
})

const stageHint = registrations.find((item) => item.options.name === 'conversation.input.dock').Component

// 工作区摘要与当前会话独立：不附带 active/finished 等旧会话开关。
function workspaceFlow(patch = {}) {
  return {
    sessionId: 'other-running-session',
    stage: 'S4', stageIndex: 3, label: '测试',
    waiting: false, waitingKind: null,
    activity: { text: '核对工作区结果' }, elapsedMs: 125000,
    updatedAt: '2026-11-19T12:00:00Z',
    ...patch,
  }
}

await check('阶段提示：轮询返回同会话工作区摘要时保留本会话门禁按钮', async () => {
  const sessionId = 'hint-own-' + (++seq)
  const originalFetch = globalThis.fetch
  let pollCount = 0
  currentView = baseView('S2', {
    waiting: true, waitingKind: 'gate',
    progress: { stageIndex: 1, label: '开发' },
    workspace: { flow: workspaceFlow({ sessionId, stage: 'S4', label: '旧摘要阶段' }) },
  })
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/state?sessionId=' + sessionId)) pollCount++
    return originalFetch(url, init)
  }
  let renderer
  try {
    renderer = await render(stageHint, { session: { sessionId } }, false)
    let tree = renderer.toJSON()
    assert.ok(flat(tree).includes('S2 开发'), '阶段与门禁应来自完整视图')
    assert.ok(!flat(tree).includes('旧摘要阶段'))
    assert.equal(buttonByText(tree, '完成开发').props.disabled, false)
    currentView = { ...currentView, elapsedMs: 5000, workspace: { flow: workspaceFlow({ sessionId, stage: 'S4', label: '轮询摘要阶段' }) } }
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1650)) })
    tree = renderer.toJSON()
    assert.ok(pollCount >= 2, '应包含挂载后的初次拉取和后续轮询')
    assert.ok(flat(tree).includes('S2 开发'))
    assert.ok(!flat(tree).includes('轮询摘要阶段'))
    assert.equal(buttonByText(tree, '完成开发').props.disabled, false, '轮询后不能隐藏或置灰按钮')
    posted = []
    await click(buttonByText(tree, '完成开发'))
    assert.equal(posted.at(-1).sessionId, sessionId)
    assert.equal(posted.at(-1).action, 'gate')
  } finally {
    if (renderer) await act(async () => { renderer.unmount() })
    globalThis.fetch = originalFetch
  }
})

await check('阶段提示：归属不明的工作区摘要不提供流转按钮', async () => {
  for (const value of [undefined, null, '', 0]) {
    currentView = baseView('S2', { waiting: true, workspace: { flow: workspaceFlow({ sessionId: value }) } })
    const tree = (await render(stageHint, {})).toJSON()
    assert.ok(nodeByClass(tree, 'fg-hint-stage'), '摘要仍可显示')
    assert.equal(buttons(tree).length, 0, '归属不明不能操作门禁：' + String(value))
  }
})

await check('阶段提示：工作区摘要优先，本会话已结束或无流程也展示其他会话', async () => {
  for (const patch of [{}, { active: false }, { finished: true }, { cancelled: true }]) {
    currentView = baseView('S1', {
      progress: { stageIndex: 0, label: '旧会话需求' },
      waiting: true, waitingKind: 'doc', elapsedMs: 1000,
      activity: { text: '旧会话动作' },
      ...patch, workspace: { flow: workspaceFlow() },
    })
    const tree = (await render(stageHint, {})).toJSON()
    const text = flat(tree)
    assert.ok(text.includes('S4 测试'), text)
    assert.ok(text.includes('正在核对工作区结果'), text)
    assert.ok(text.includes('已用 2 分 5 秒'), text)
    assert.ok(!text.includes('旧会话') && !text.includes('批准并冻结'), text)
    assert.ok(nodeByClass(tree, 'fg-hint'), '不得继承本会话等待态')
    assert.equal(buttons(tree).length, 0, '跨会话摘要判不了门禁就绪，不给流转按钮')
    assert.ok(!hasButton(tree, '开始需求分析'), '流程进行中不能再从 dock 开新流程')
  }
})

await check('阶段提示：工作区等待使用摘要阶段与 waitingKind，不回读本会话', async () => {
  for (const [flow, expected] of [
    [workspaceFlow({ stage: 'S3', stageIndex: 2, label: '评审', waiting: true, waitingKind: 'gate' }), '等你点「通过评审，进入测试」'],
    [workspaceFlow({ stage: 'S1', stageIndex: 0, label: '需求分析', waiting: true, waitingKind: 'answer' }), '等你回答上面的问题'],
  ]) {
    currentView = baseView('S2', { workspace: { flow } })
    const tree = (await render(stageHint, {})).toJSON()
    assert.ok(nodeByClass(tree, 'fg-hint is-waiting'))
    assert.ok(flat(tree).includes(expected), flat(tree))
    assert.ok(!flat(tree).includes('完成开发'), flat(tree))
  }
})

await check('阶段提示：workspace 空摘要不回退，入口始终保留', async () => {
  for (const workspace of [{ flow: null }, {}, null]) {
    currentView = baseView('S2', { workspace })
    const tree = (await render(stageHint, {})).toJSON()
    assert.ok(buttonByText(tree, '开始需求分析'))
    assert.equal(nodeByClass(tree, 'fg-hint-stage'), null, JSON.stringify(workspace))
  }
  currentView = null
  assert.ok(buttonByText((await render(stageHint, {})).toJSON(), '开始需求分析'))
  assert.equal((await render(stageHint, {}, false)).toJSON(), null, '没有有效会话不占行')
})

await check('阶段提示：四阶段复用 Icon，每阶段图形不同且不增加读屏噪音', async () => {
  const paths = []
  for (const [index, stage] of ['S1', 'S2', 'S3', 'S4'].entries()) {
    currentView = baseView(stage, { workspace: { flow: workspaceFlow({ stage, stageIndex: index }) } })
    const renderer = await render(stageHint, {})
    const tree = renderer.toJSON()
    const icons = findTags(nodeByClass(tree, 'fg-hint-stage'), 'svg')
    assert.equal(icons.length, 1)
    assert.equal(icons[0].props.className, 'fg-icon')
    assert.equal(icons[0].props['aria-hidden'], true)
    assert.equal(renderer.root.findAll((node) => node.type?.name === 'Icon').length, 1, '复用现有 Icon 组件')
    paths.push(findTags(icons[0], 'path')[0].props.d)
  }
  assert.equal(new Set(paths).size, 4, '四阶段必须使用不同图形')
})

await check('阶段提示：切 session 首帧不闪旧 view，旧请求晚到不覆盖新会话', async () => {
  const originalFetch = globalThis.fetch
  const nextId = 'hint-switch-next-' + (++seq)
  const staleId = 'hint-switch-stale-' + (++seq)
  const commits = []
  let renderer = null
  let releaseNext = null
  let releaseStale = null
  function ObserveHint(props) {
    React.useLayoutEffect(() => { if (renderer) commits.push(flat(renderer.toJSON())) })
    return h(stageHint, props)
  }
  try {
    currentView = baseView('S2', { workspace: { flow: workspaceFlow({ stage: 'S2', stageIndex: 1, label: '旧工作区开发' }) } })
    renderer = await render(ObserveHint, { session: { sessionId: 'hint-switch-old-' + (++seq) } }, false)
    assert.ok(flat(renderer.toJSON()).includes('旧工作区开发'))
    globalThis.fetch = async (url, init) => {
      const id = new URL(String(url), 'http://localhost').searchParams.get('sessionId')
      if (id === nextId) return new Promise((resolve) => { releaseNext = resolve })
      if (id === staleId) return new Promise((resolve) => { releaseStale = resolve })
      return originalFetch(url, init)
    }
    commits.length = 0
    await act(async () => { renderer.update(h(ObserveHint, { session: { sessionId: staleId } })) })
    assert.ok(buttonByText(renderer.toJSON(), '开始需求分析'), '新会话加载中仍有入口')
    assert.equal(nodeByClass(renderer.toJSON(), 'fg-hint-stage'), null)
    assert.ok(commits.length > 0)
    assert.ok(commits.every((text) => !text.includes('旧工作区开发')), JSON.stringify(commits))
    await act(async () => { renderer.update(h(ObserveHint, { session: { sessionId: nextId } })) })
    assert.ok(buttonByText(renderer.toJSON(), '开始需求分析'))
    assert.equal(nodeByClass(renderer.toJSON(), 'fg-hint-stage'), null)
    assert.equal(typeof releaseNext, 'function')
    assert.equal(typeof releaseStale, 'function')
    await act(async () => { releaseNext(response({ active: false, workspace: { flow: workspaceFlow({ label: '新工作区测试' }) } })) })
    assert.ok(flat(renderer.toJSON()).includes('S4 新工作区测试'))
    await act(async () => { releaseStale(response({ active: false, workspace: { flow: workspaceFlow({ label: '迟到旧摘要' }) } })) })
    assert.ok(flat(renderer.toJSON()).includes('S4 新工作区测试'))
    assert.ok(!flat(renderer.toJSON()).includes('迟到旧摘要'))
  } finally {
    if (renderer) await act(async () => { renderer.unmount() })
    globalThis.fetch = originalFetch
    // 断言提前失败时也收掉在飞请求，不影响后续用例。
    await act(async () => {
      releaseNext?.(response(null))
      releaseStale?.(response(null))
    })
  }
})

await check('阶段提示样式：沿用宿主宽度变量和居中规则（静态契约，非视觉验收）', () => {
  const css = styleNodes[0].textContent
  const hint = css.match(/\.fg-hint\s*\{([^}]+)\}/)[1]
  assert.match(css, /\.fg-hint, \.fg-hint \*, \.fg-hint \*::before, \.fg-hint \*::after\s*\{\s*box-sizing:\s*border-box;/)
  assert.ok(hint.includes('width: calc(100% - 2 * var(--dsh-composer-side-clearance, 0px) - 4 * var(--dsh-composer-dock-inset, 0px));'))
  assert.ok(hint.includes('max-width: calc(var(--dsh-composer-card-max-width, 100%) - 4 * var(--dsh-composer-dock-inset, 0px));'))
  assert.match(hint, /flex:\s*none;/)
  assert.match(hint, /min-width:\s*0;/)
  assert.match(hint, /padding:\s*7px 0;/)
  assert.match(hint, /margin:\s*0 auto;/)
  assert.match(hint, /border:\s*0;/)
  assert.match(hint, /border-radius:\s*0;/)
  assert.match(hint, /background:\s*transparent;/)
  assert.ok(!/\.fg-hint\.is-waiting\s*\{/.test(css), '等待态也不应恢复卡片背景或边框')
})

await check('阶段提示：一行说清第几步、在做什么、已用多久', async () => {
  currentView = baseView('S2', {
    progress: { stageIndex: 1, label: '开发', percent: 50 },
    activity: { tool: 'edit', text: '编辑 lib/client.js', elapsedMs: 1000 },
    elapsedMs: 96000,
  })
  const tree = (await render(stageHint, {})).toJSON()
  assert.ok(nodeByClass(tree, 'fg-hint'), '应渲在输入框卡片上方那一行')
  const text = flat(tree)
  assert.ok(text.includes('S2 开发'), '应写明第几步与阶段名：' + text)
  assert.ok(text.includes('正在编辑 lib/client.js'), '应显示当前动作：' + text)
  assert.ok(text.includes('已用 1 分 36 秒'), '应显示已用时：' + text)
  assert.deepEqual(buttons(tree).map((node) => flat(node)), ['完成开发', '查看 scope 问题', '放弃这次流程'], 'S2 阶段信息旁给本阶段的流转按钮')
})

await check('阶段提示：宿主真实挂载形态（InputZone 的 session.sessionId）也渲染', async () => {
  currentView = baseView('S2', {
    progress: { stageIndex: 1, label: '开发', percent: 50 },
    elapsedMs: 96000,
  })
  // 宿主传给插槽组件的是 InputZone，sessionId 挂在 props.session.sessionId 上；
  // 这是组件唯一的真实挂载路径，写错时线上一个字都不显示。
  const tree = (await render(stageHint, { session: { sessionId: 'zone-session' } }, false)).toJSON()
  assert.ok(nodeByClass(tree, 'fg-hint'), '应渲染：' + flat(tree))
  assert.ok(flat(tree).includes('S2 开发'), '应认出当前阶段：' + flat(tree))
})

await check('阶段提示：已用时长不随轮询反复播报', async () => {
  currentView = baseView('S2', { progress: { stageIndex: 1, label: '开发' }, elapsedMs: 96000 })
  const tree = (await render(stageHint, {})).toJSON()
  const elapsed = nodeByClass(tree, 'fg-hint-elapsed')
  assert.ok(elapsed, '应显示已用时长：' + flat(tree))
  assert.equal(elapsed.props['aria-hidden'], 'true', '时长每 1.5 秒都在变，不该让读屏器反复重播整行')
})

await check('阶段提示：门禁在等时点名要点的按钮，并说明去哪里点', async () => {
  currentView = baseView('S3', {
    waiting: true,
    waitingKind: 'gate',
    progress: { stageIndex: 2, label: '评审', percent: 60 },
  })
  const tree = (await render(stageHint, {})).toJSON()
  const text = flat(tree)
  assert.ok(nodeByClass(tree, 'fg-hint is-waiting'), '等待态要有单独样式')
  assert.ok(text.includes('S3 评审'))
  assert.ok(text.includes('等你点「通过评审，进入测试」'), '应点名要点的按钮：' + text)
  assert.ok(text.includes('流程工作台'), '应说明去哪里点：' + text)
  // R9：S3 出口只留「通过评审，进入测试」——跳过评审那条通道已删除。
  assert.deepEqual(buttons(tree).map((node) => flat(node)), ['通过评审，进入测试', '退回开发修复', '回到需求分析调整 scope', '放弃这次流程'], '等待门禁时给的是本阶段可点的按钮')
})

await check('阶段提示：S1 的两种等待各自点名要做的动作', async () => {
  for (const [kind, want] of [['answer', '等你回答上面的问题'], ['doc', '等你点「批准并冻结 scope」']]) {
    currentView = baseView('S1', { waiting: true, waitingKind: kind })
    const text = flat((await render(stageHint, {})).toJSON())
    assert.ok(text.includes(want), kind + ' 应点名要做的动作：' + text)
  }
  // 子代理那边的 waitingKind 与阶段都取不到时，只说等确认，不编一个不存在的按钮名。
  currentView = baseView('S9', { waiting: true, waitingKind: null })
  const text = flat((await render(stageHint, {})).toJSON())
  assert.ok(text.includes('等你确认后继续'), '不该编造按钮名：' + text)
})

await check('阶段提示：视图没带 progress 时退回 stages 里的当前阶段', async () => {
  currentView = baseView('S3')
  const text = flat((await render(stageHint, {})).toJSON())
  assert.ok(text.includes('S3 评审'), '应能从 stages 认出当前阶段：' + text)
  assert.ok(text.includes('等待 Agent 下一步'), '没有动作时给中性文案：' + text)
  // 视图没带 elapsedMs 时不该渲染出一个不真实的「已用 0 秒」。
  assert.ok(!text.includes('已用 0 秒'), '缺时长时整段不渲染：' + text)
})

await check('阶段提示：阶段名缺失时只写 S 几，不留尾随空格', async () => {
  currentView = baseView('S2', {
    stages: [
      { id: 'S1', label: '' },
      { id: 'S2', label: '' },
      { id: 'S3', label: '' },
      { id: 'S4', label: '' },
    ],
  })
  const tree = (await render(stageHint, {})).toJSON()
  const stage = nodeByClass(tree, 'fg-hint-stage')
  assert.ok(stage, '应渲染阶段段：' + flat(tree))
  assert.equal(texts(stage).join(''), 'S2', '没有阶段名时只写 S2：' + JSON.stringify(texts(stage)))
})

await check('阶段提示：没有流程、已结束或已放弃时仅保留快捷入口', async () => {
  for (const patch of [{ active: false }, { finished: true }, { cancelled: true }]) {
    currentView = baseView('S2', patch)
    const tree = (await render(stageHint, {})).toJSON()
    assert.ok(buttonByText(tree, '开始需求分析'))
    assert.equal(nodeByClass(tree, 'fg-hint-stage'), null, JSON.stringify(patch))
  }
})

await check('阶段提示：dock 给出本阶段的流转按钮，四个阶段各不相同', async () => {
  const labels = (tree) => buttons(nodeByClass(tree, 'fg-hint-actions') || tree).map((node) => flat(node))
  const cases = [
    // R9：S1 只留批准与修改——「跳过评审，直接开发」与批准后果完全相同，删掉。
    ['S1', { doc: { html: '<p>需求</p>', pending: true } }, ['需求文档', '批准并冻结 scope', '修改需求', '放弃这次流程']],
    // S2 不再给「跳过门禁，直接评审」：服务端对 S2 不做门禁校验，两个按钮只有阶段标记不同。
    ['S2', {}, ['完成开发', '查看 scope 问题', '放弃这次流程']],
    ['S3', {}, ['通过评审，进入测试', '退回开发修复', '回到需求分析调整 scope', '放弃这次流程']],
    // S4 无缺口时只留结束流程：没有可修的东西，跳过门禁的结果还更差。
    ['S4', { acceptance: { items: [{ id: 'AC-1', status: 'pass', evidence: '日志' }], counts: { total: 1, pass: 1, fail: 0, uncovered: 0, pending: 0 } } }, ['结束流程', '放弃这次流程']],
  ]
  const seen = []
  for (const [stage, patch, expected] of cases) {
    currentView = baseView(stage, patch)
    const got = labels((await render(stageHint, {})).toJSON())
    assert.deepEqual(got, expected, stage + ' 的流转按钮')
    seen.push(got.join('|'))
  }
  assert.equal(new Set(seen).size, cases.length, '四个阶段的按钮集合两两不同')
})

await check('阶段提示：S1 未交文档只留放弃，S3 有 scope 外发现时先让回需求分析', async () => {
  // 文档还没交：工作台此时也不给决策按钮，dock 保持一致。
  currentView = baseView('S1', { waiting: true, waitingKind: 'answer' })
  assert.deepEqual(buttons((await render(stageHint, {})).toJSON()).map((node) => flat(node)), ['放弃这次流程'])
  // 有发现落在冻结 scope 之外：退回开发也改不到，要先调 scope，顺序与工作台一致。
  currentView = baseView('S3', { reviewOutsideScope: [{ id: 'f1', file: 'src/other.ts', severity: 'CRITICAL', summary: '跨出 scope' }] })
  assert.deepEqual(buttons((await render(stageHint, {})).toJSON()).map((node) => flat(node)), ['通过评审，进入测试', '退回开发修复', '回到需求分析调整 scope', '放弃这次流程'])
  // 为什么冒出回 S1 的入口，工作台会用一句话说清，dock 也要说清。
  assert.match(flat((await render(stageHint, {})).toJSON()), /评审有 1 条发现落在冻结 scope 之外/)
})

await check('阶段提示：流转按钮的置灰与门禁就绪同源', async () => {
  // 宿主没在等、门禁产物也还没交：点了不会发生任何事，跟工作台一样置灰。
  currentView = baseView('S2')
  let tree = (await render(stageHint, {})).toJSON()
  for (const label of ['完成开发']) {
    assert.equal(buttonByText(tree, label).props.disabled, true, label + ' 在门禁就绪前应置灰')
  }
  assert.equal(buttonByText(tree, '放弃这次流程').props.disabled, false, '放弃不受门禁限制')
  // 「查看 scope 问题」只是摊开原因，不推进阶段，门禁没就绪也该能点。
  assert.equal(buttonByText(tree, '查看 scope 问题').props.disabled, false, '查看类入口不受门禁限制')
  assert.ok(buttonByText(tree, '完成开发').props.className.includes('fg-hint-btn-primary'), '主按钮要与工作台一样用主色')
  // 宿主正在等：就绪。
  currentView = baseView('S2', { waiting: true, waitingKind: 'gate' })
  tree = (await render(stageHint, {})).toJSON()
  assert.equal(buttonByText(tree, '完成开发').props.disabled, false, '宿主在等时可点')
  // 门禁产物已交（gate.pending）同样算就绪。
  currentView = baseView('S2', { gate: { pending: true } })
  tree = (await render(stageHint, {})).toJSON()
  assert.equal(buttonByText(tree, '完成开发').props.disabled, false, '门禁产物已交时可点')
})

await check('N16：S2 未交件时快捷 scope 区打开门禁卡，回退仍需两次点击', async () => {
  currentView = baseView('S2', { waiting: false, gate: { pending: false } })
  posted = []
  const renderer = await render(stageHint, {})
  await click(buttonByText(renderer.toJSON(), '查看 scope 问题'))
  assert.ok(!buttons(renderer.toJSON()).some((node) => flat(node).includes('回到需求分析调整 scope')))
  await click(buttonByText(renderer.toJSON(), '查看门禁卡片'))
  assert.equal(posted.length, 0)
  assert.ok(renderer.root.findByProps({ 'aria-label': '出口门禁' }))
  const back = buttonByText(renderer.toJSON(), '回到需求分析调整 scope')
  assert.equal(back.props.disabled, false)
  await click(back)
  assert.equal(posted.length, 0)
  await click(buttonByText(renderer.toJSON(), '确认退回需求分析'))
  assert.equal(posted.length, 1)
  assert.deepEqual(posted[0].payload, {
    decision: 'back', to: 'S1', trigger: 'user',
    expected: { flowId: 'flow-1', stage: 'S2', revision: 'rollback-1' },
  })
})

await check('N16：同阶段轮询换轮后阻止旧确认，关闭再选可提交新目标', async () => {
  const sessionId = 'rollback-refresh-' + (++seq)
  const oldView = baseView('S2', { revision: 1, pendingCommands: [{ command: 'npm test' }], gate: { pending: true, request: { id: 'gate-old' } } })
  const newView = baseView('S2', { revision: 2, rollbackRevision: 'rollback-2', gate: { pending: true, request: { id: 'gate-new' } } })
  currentView = oldView
  posted = []
  const renderer = await render(plugin.components.FlowDetail, { sessionId }, false)
  const originalFetch = globalThis.fetch
  let stateRequests = 0
  try {
    await click(buttonByText(renderer.toJSON(), '回到需求分析调整 scope'))
    assert.equal(posted.length, 0)
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/state?sessionId=' + sessionId)) stateRequests++
      return originalFetch(url, init)
    }
    currentView = newView
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1650)) })
    assert.ok(stateRequests > 0, '确认期间收到同阶段新视图')
    assert.equal(buttonByText(renderer.toJSON(), '确认退回需求分析').props.disabled, true)
    await click(buttonByText(renderer.toJSON(), '确认退回需求分析'))
    assert.equal(posted.length, 0)
    assert.match(flat(renderer.toJSON()), /确认目标已变化/)
    await click(buttonByText(renderer.toJSON(), '再想想'))
    await click(buttonByText(renderer.toJSON(), '回到需求分析调整 scope'))
    await click(buttonByText(renderer.toJSON(), '确认退回需求分析'))
    assert.deepEqual(posted[0].payload.expected, { flowId: 'flow-1', stage: 'S2', revision: 'rollback-2' })
    assert.equal(posted[0].payload.gateId, 'gate-new')
    assert.equal(posted[0].payload.trigger, 'user')
  } finally {
    actionHandler = null
    globalThis.fetch = originalFetch
    await act(async () => { renderer.unmount() })
  }
})

await check('阶段提示：放弃要两次确认，S4 带缺口时不提供一键结束', async () => {
  currentView = baseView('S4', {
    waiting: true,
    waitingKind: 'gate',
    acceptance: { items: [{ id: 'AC-1', status: 'fail', reason: '返回 500' }], counts: { total: 1, pass: 0, fail: 1, uncovered: 0, pending: 0 } },
  })
  const renderer = await render(stageHint, {})
  posted = []
  await click(buttonByText(renderer.toJSON(), '放弃这次流程'))
  assert.equal(posted.length, 0, '第一次点击只是换按钮，不投递请求')
  assert.ok(buttonByText(renderer.toJSON(), '确认放弃'))
  await click(buttonByText(renderer.toJSON(), '再想想'))
  assert.ok(buttonByText(renderer.toJSON(), '放弃这次流程'), '反悔后回到原按钮')
  assert.equal(posted.length, 0)
  // R9：按钮只按后果分档，不按「要不要弹确认」分文案——有缺口时按钮同样叫「结束流程」，
  // 点下去先摊开缺口清单、第一次点击不投递，靠行为而不是靠按钮名保证「看清了再接受」。
  const hintTree = renderer.toJSON()
  const hintLabels = buttons(hintTree).map((node) => flat(node))
  assert.ok(hintLabels.includes('结束流程'), '快捷入口也有结束流程')
  assert.equal(hintLabels.includes('结束流程（需确认）'), false, '文案不再随有没有缺口改口')
  assert.ok(buttonByText(hintTree, '退回开发修复'), '带缺口时仍能退回修复')
  // 两本账并排写在一行：只报测试要点会让人把「0 失败」读成验收通过。
  assert.match(flat(hintTree), /验收标准：通过 0 · 未通过 1 · 未覆盖 0 · 环境受限 0 · 待验证 0（共 1 条）/, '快捷入口要说清 AC 账本')
  assert.match(flat(hintTree), /测试要点：通过 0 · 失败 0 · 未覆盖 0 · 环境受限 0（共 0 个）/, '快捷入口要并排报测试要点')
  assert.match(flat(hintTree), /带缺口结束要先看清缺口，再点「结束流程」，它会先把缺口清单摊开/)
  assert.equal(posted.length, 0, '摆说明本身不投递任何请求')
  // 放弃：两次确认后才真的投递 cancel。
  await click(buttonByText(renderer.toJSON(), '放弃这次流程'))
  await click(buttonByText(renderer.toJSON(), '确认放弃'))
  const cancel = posted[posted.length - 1]
  assert.equal(cancel.action, 'cancel')
  assert.ok(cancel.payload.reason, '放弃要留下原因')
})

await check('阶段提示：投递失败要留下可诊断的错误行，认不出的阶段落到最后一档', async () => {
  currentView = baseView('S2', { waiting: true, waitingKind: 'gate' })
  const renderer = await render(stageHint, {})
  posted = []
  // 只让这一次投递失败，其它请求照旧交给默认 mock。
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => String(url).includes('/action')
    ? { ok: false, status: 500, json: async () => ({ ok: false, error: '宿主拒绝了这次操作' }) }
    : realFetch(url, init)
  try {
    await click(buttonByText(renderer.toJSON(), '完成开发'))
    const err = nodeByClass(renderer.toJSON(), 'fg-hint-err')
    assert.ok(err, '投递失败要显示错误行，不能静默吞掉')
    assert.equal(err.props.role, 'alert')
    assert.match(flat(err), /宿主拒绝了这次操作/)
  } finally {
    globalThis.fetch = realFetch
  }
  // stage 认不出来时工作台落到最后一档，dock 给出同一组按钮。
  currentView = baseView('S9', { waiting: true, waitingKind: 'gate' })
  assert.deepEqual(buttons(nodeByClass((await render(stageHint, {})).toJSON(), 'fg-hint-actions')).map((node) => flat(node)), ['结束流程', '放弃这次流程'])
})

await check('阶段提示：标题计时与待办分组，右侧独立承载按钮', async () => {
  for (const stage of ['S1', 'S2', 'S3', 'S4']) {
    currentView = baseView(stage, { elapsedMs: 96000 })
    const tree = (await render(stageHint, {})).toJSON()
    const hint = nodeByClass(tree, 'fg-hint')
    const content = nodeByClass(hint, 'fg-hint-content')
    const head = nodeByClass(content, 'fg-hint-head')
    assert.ok(nodeByClass(head, 'fg-hint-title'), stage + ' 标题保留在左侧辅助信息组')
    assert.ok(nodeByClass(head, 'fg-hint-elapsed'), stage + ' 时长保留在左侧辅助信息组')
    assert.deepEqual(head.children.map((node) => node.props.className), ['fg-hint-title', 'fg-hint-elapsed'], stage + ' 标题在前，辅助计时在后')
    assert.ok(nodeByClass(content, 'fg-hint-info'), stage + ' 阶段与待办保留在独立信息组')
    assert.equal(nodeByClass(content, 'fg-hint-actions'), null, '按钮不应挤进左侧内容')
    assert.ok(nodeByClass(hint, 'fg-hint-actions'), stage + ' 右侧应有操作按钮')
  }
  currentView = baseView('S2', { active: false })
  const empty = (await render(stageHint, {})).toJSON()
  const content = nodeByClass(empty, 'fg-hint-content')
  assert.equal(flat(nodeByClass(content, 'fg-hint-info')), '从需求分析开始新流程')
  assert.equal(nodeByClass(content, 'fg-hint-start'), null)
  assert.ok(nodeByClass(empty, 'fg-hint-start'), '空态右侧保留开始入口')
  assert.equal(nodeByClass(empty, 'fg-hint-elapsed'), null)
})

function quickDialog(renderer) { return findTags(renderer.toJSON(), 'dialog')[0] || null }

await check('阶段提示：左右列自适应、按钮换排且颜色区分（样式契约）', async () => {
  const css = styleNodes[0].textContent
  assert.match(css, /\.fg-hint\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*minmax\(0, 1fr\) fit-content\(65%\);[^}]*align-items:\s*center;/)
  assert.match(css, /@media \(max-width: 640px\) \{\s*\.fg-hint \{ grid-template-columns: minmax\(0, 1fr\); \}\s*\.fg-hint-actions \{[^}]*justify-content: flex-start;[^}]*\}/)
  assert.match(css, /\.fg-hint-content\s*\{[^}]*flex-direction:\s*column;[^}]*justify-content:\s*center;/)
  assert.match(css, /\.fg-hint-title\s*\{[^}]*min-width:\s*0;[^}]*text-overflow:\s*ellipsis;/)
  assert.match(css, /\.fg-hint-actions\s*\{[^}]*justify-content:\s*flex-end;[^}]*flex-wrap:\s*wrap;/)
  assert.match(css, /\.fg-quick-panel\s*\{[^}]*grid-column:\s*1 \/ -1;[^}]*width:\s*100%;/, '展开的 scope 清单横跨快捷栏两列')
  assert.match(css, /\.fg-hint-btn-primary:not\(:disabled\)\s*\{[^}]*background:\s*var\(--dsw-alias-brand-primary\);/)
  assert.match(css, /\.fg-hint-btn-danger:not\(:disabled\)\s*\{[^}]*color:\s*var\(--dsw-alias-state-error-primary\);/)
  assert.match(css, /\.fg-hint-start\s*\{[^}]*justify-self:\s*end;[^}]*background:\s*var\(--dsw-alias-brand-primary\);/)
  currentView = baseView('S2', { title: '超长需求标题'.repeat(30) })
  const tree = (await render(stageHint, {})).toJSON()
  const title = nodeByClass(tree, 'fg-hint-title')
  assert.equal(title.props.title, currentView.title)
  assert.equal(flat(title), currentView.title)
})

await check('快捷文档：弹窗先展示复述和清单，留痕按需加载，关闭不触发门禁', async () => {
  currentView = baseView('S1', { scope: null, doc: {
    html: '<h1>验收标准</h1>', pending: true, restatement: '核对会话失效行为',
    pendingScope: { files_expected_to_change: ['src/shortcut.js'], commands: ['npm run shortcut'] },
  } }); posted = []
  const renderer = await render(stageHint, {})
  assert.equal(quickDialog(renderer), null, '报告完成后不自动弹窗')
  await click(buttonByText(renderer.toJSON(), '需求文档'))
  const dialog = quickDialog(renderer)
  assert.equal(dialog.props['aria-modal'], 'true')
  assert.match(flat(dialog), /需求复述.*核对会话失效行为.*src\/shortcut\.js.*npm run shortcut/)
  assert.equal(findTags(dialog, 'iframe').length, 0)
  await click(buttonByText(dialog, '查看留痕文档'))
  const [iframe] = findTags(quickDialog(renderer), 'iframe')
  assert.equal(iframe.props.srcDoc, currentView.doc.html)
  assert.equal(iframe.props.sandbox, '')
  await click(buttonByText(quickDialog(renderer), '关闭'))
  assert.equal(quickDialog(renderer), null)
  assert.equal(posted.length, 0)
  currentView = baseView('S1')
  assert.equal(buttons((await render(stageHint, {})).toJSON()).some((node) => flat(node) === '需求文档'), false)
})

await check('快捷评审：阻塞与建议分别列出，报告存在时才显示入口', async () => {
  currentView = baseView('S3', { review: { counts: { blocking: 1, advisories: 2 }, angles: [{ findings: [
    { severity: 'MAJOR', blocking: true, file: 'lib/client.js', ac: 'AC-1', summary: '阻塞问题' },
    { severity: 'CRITICAL', blocking: false, file: 'elsewhere.js', summary: '范围外建议' },
    { severity: 'MINOR', blocking: false, file: 'lib/client.js', summary: '次要建议' },
  ] }] } })
  const renderer = await render(stageHint, {})
  assert.equal(quickDialog(renderer), null)
  await click(buttonByText(renderer.toJSON(), '评审报告'))
  const dialog = quickDialog(renderer)
  assert.match(flat(dialog), /阻塞项 · 1.*阻塞问题.*建议项 · 2.*范围外建议.*次要建议/)
  assert.equal(findTags(dialog, 'h2')[0].props.id, dialog.props['aria-labelledby'])
  await click(buttonByText(dialog, '关闭'))
  assert.equal(quickDialog(renderer), null)
  assert.equal(buttons((await render(stageHint, {})).toJSON()).some((node) => flat(node).startsWith('测试报告')), false)
})

await check('快捷测试：区分失败、未覆盖、环境受限并保留原因', async () => {
  currentView = baseView('S4', {
    test: { directions: [{ name: '回归', points: [
      { result: 'fail', point: '提交失败', detail: '返回 500' },
      { result: 'uncovered', point: '窄屏测量', detail: '宿主未认证' },
      { result: 'excluded', point: '原生弹窗', excludeReason: '缺少桌面宿主' },
      { result: 'pass', point: '正常路径' },
    ] }] },
    acceptance: { items: [{ id: 'AC-4', status: 'fail', reason: '缺少截图' }] },
  })
  const renderer = await render(stageHint, {})
  assert.equal(quickDialog(renderer), null)
  await click(buttonByText(renderer.toJSON(), '测试报告'))
  const text = flat(quickDialog(renderer))
  for (const value of ['未通过 · 2', '提交失败', '返回 500', 'AC-4', '缺少截图', '未覆盖 · 1', '窄屏测量', '环境受限 · 1', '原生弹窗', '缺少桌面宿主']) assert.ok(text.includes(value), value + ' 未出现：' + text)
  assert.ok(!text.includes('正常路径'))
  await click(buttonByText(quickDialog(renderer), '关闭'))
  assert.equal(quickDialog(renderer), null)
})

await check('报告弹窗：进入顶层并在 Esc 和关闭按钮后归还触发按钮焦点', async () => {
  currentView = baseView('S2', { doc: { html: '<p>文档</p>' } })
  let focused = null, opened = 0
  const trigger = { focus() { focused = trigger } }
  const mock = (element) => {
    if (element.type === 'button' && element.props['aria-haspopup'] === 'dialog' && element.props.className === 'fg-hint-btn') return trigger
    if (element.type === 'dialog') return { open: false, showModal() { this.open = true; opened += 1 } }
    if (element.props.className === 'fg-modal-card') return { focus() {} }
    return null
  }
  let renderer
  await act(async () => { renderer = TestRenderer.create(h(stageHint, { sessionId: 'report-focus' }), { createNodeMock: mock }) })
  try {
    await settle()
    const open = async () => {
      await act(async () => {
        buttonByText(renderer.toJSON(), '需求文档').props.onClick({ currentTarget: trigger })
      })
      assert.ok(quickDialog(renderer))
    }
    await open()
    assert.equal(opened, 1)
    await click(buttonByText(quickDialog(renderer), '关闭'))
    assert.equal(quickDialog(renderer), null)
    assert.equal(focused, trigger)
    focused = null
    await open()
    await act(async () => { pressEscape() })
    assert.equal(quickDialog(renderer), null)
    assert.equal(focused, trigger)
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('快捷需求：关闭保留草稿和档位，切会话关闭并隔离草稿', async () => {
  currentView = baseView('S1', { active: false, workspace: { flow: null } })
  const first = 'quick-draft-a', second = 'quick-draft-b'
  const renderer = await render(stageHint, { session: { sessionId: first } }, false)
  try {
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    let dialog = quickDialog(renderer)
    const title = findTags(dialog, 'h2')[0]
    assert.equal(dialog.props['aria-labelledby'], title.props.id)
    assert.equal(dialog.props['aria-modal'], 'true')
    const raw = '  快捷需求 "引用" @"D:\\项目 空格\\文件"\n./路径 /d/repo \\\\server\\共享  '
    await changeValue(fieldByAria(dialog, '需求原文'), raw)
    await click(buttonByText(quickDialog(renderer), '大需求严格执行'))
    await click(buttonByText(quickDialog(renderer), '关闭'))
    assert.equal(quickDialog(renderer), null)
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    assert.equal(fieldByAria(quickDialog(renderer), '需求原文').props.value, raw)
    assert.equal(buttonByText(quickDialog(renderer), '大需求严格执行').props['aria-pressed'], true)
    await act(async () => { renderer.update(h(stageHint, { session: { sessionId: second } })) })
    assert.equal(quickDialog(renderer), null, '切换会话应关闭旧弹窗')
    await settle()
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    assert.equal(fieldByAria(quickDialog(renderer), '需求原文').props.value, '')
    await changeValue(fieldByAria(quickDialog(renderer), '需求原文'), '第二个会话')
    await act(async () => { renderer.update(h(stageHint, { session: { sessionId: first } })) })
    await settle()
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    assert.equal(fieldByAria(quickDialog(renderer), '需求原文').props.value, raw)
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('快捷需求：按钮和Ctrl/Cmd+Enter正确提交当前会话、原文与档位，成功清草稿', async () => {
  for (const mode of ['click', 'ctrl', 'meta']) {
    currentView = baseView('S1', { active: false, workspace: { flow: null } }); posted = []; prepareCalls.length = 0
    const sessionId = 'quick-success-' + mode
    const originalPrepare = prepareHandler
    prepareHandler = () => response({ title: '模型整理后的明确标题', status: 'ready' })
    const renderer = await render(stageHint, { sessionId }, false)
    try {
      await click(buttonByText(renderer.toJSON(), '开始需求分析'))
      const raw = '  新需求 "@file" 中文\n保留空格  '
      await changeValue(fieldByAria(quickDialog(renderer), '需求原文'), raw)
      await click(buttonByText(quickDialog(renderer), '大需求严格执行'))
      const advanced = findTags(quickDialog(renderer), 'details').find((node) => node.props.className?.includes('fg-start-advanced'))
      assert.equal(texts(findTags(advanced, 'summary')[0]).join(''), '高级：执行档位· 大需求严格执行')
      if (mode === 'click') await click(buttonByText(quickDialog(renderer), '开始需求分析'))
      else {
        assert.equal(await pressKey(fieldByAria(quickDialog(renderer), '需求原文'), { ctrlKey: mode === 'ctrl', metaKey: mode === 'meta' }), 1)
        await settle()
      }
      const starts = posted.filter((item) => item.action === 'start')
      assert.equal(starts.length, 1)
      assert.equal(starts[0].sessionId, sessionId)
      assert.equal(starts[0].payload.brief, raw)
      assert.equal(starts[0].payload.preset, 'strict')
      assert.deepEqual(prepareCalls, [{ sessionId, brief: raw }])
      assert.equal(starts[0].payload.title, '模型整理后的明确标题')
      assert.equal('summary' in starts[0].payload, false, '启动请求不再携带整理稿')
      assert.equal(quickDialog(renderer), null, '成功应关闭弹窗')
      await click(buttonByText(renderer.toJSON(), '开始需求分析'))
      assert.equal(fieldByAria(quickDialog(renderer), '需求原文').props.value, '')
      assert.equal(buttonByText(quickDialog(renderer), '小功能快速开发').props['aria-pressed'], true)
    } finally { prepareHandler = originalPrepare; await act(async () => { renderer.unmount() }) }
  }
})

await check('快捷需求：模型整理失败静默降级，保留原文并继续启动', async () => {
  currentView = baseView('S1', { active: false, workspace: { flow: null } }); posted = []; prepareCalls.length = 0
  const originalPrepare = prepareHandler
  const originalWarn = console.warn
  const warnings = []
  prepareHandler = () => response({ error: '临时不可用' }, 503)
  console.warn = (message) => warnings.push(message)
  const renderer = await render(stageHint, { sessionId: 'quick-fallback' }, false)
  try {
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    const brief = '  记录原文约束\n不能丢失  '
    await changeValue(fieldByAria(quickDialog(renderer), '需求原文'), brief)
    await click(buttonByText(quickDialog(renderer), '开始需求分析'))
    assert.deepEqual(prepareCalls, [{ sessionId: 'quick-fallback', brief }])
    assert.equal(posted.length, 1)
    assert.equal(posted[0].payload.brief, brief)
    assert.match(posted[0].payload.title, /记录原文约束/)
    assert.equal(quickDialog(renderer), null)
    assert.ok(warnings.some((message) => message.includes('unavailable')))
    prepareHandler = () => response({ title: '本地标题', status: 'fallback' })
    posted = []; prepareCalls.length = 0; warnings.length = 0
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    await changeValue(fieldByAria(quickDialog(renderer), '需求原文'), '再次提交')
    await click(buttonByText(quickDialog(renderer), '开始需求分析'))
    assert.deepEqual(prepareCalls, [{ sessionId: 'quick-fallback', brief: '再次提交' }])
    assert.equal(posted[0].payload.title, '本地标题')
    assert.equal(quickDialog(renderer), null)
    assert.ok(warnings.some((message) => message.includes('model-fallback')))
  } finally {
    prepareHandler = originalPrepare; console.warn = originalWarn
    await act(async () => { renderer.unmount() })
  }
})

await check('快捷需求：空白、超长、输入法组合态不提交，正好20000字符可提交', async () => {
  currentView = baseView('S1', { active: false, workspace: { flow: null } }); posted = []; prepareCalls.length = 0
  const renderer = await render(stageHint, { sessionId: 'quick-boundaries' }, false)
  try {
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    for (const raw of ['', ' \n\t ', '中'.repeat(20001), 'a'.repeat(100000)]) {
      await changeValue(fieldByAria(quickDialog(renderer), '需求原文'), raw)
      assert.equal(fieldByAria(quickDialog(renderer), '需求原文').props.value, raw, '不截断用户输入')
      assert.equal(buttonByText(quickDialog(renderer), '开始需求分析').props.disabled, true)
      await pressKey(fieldByAria(quickDialog(renderer), '需求原文'), { ctrlKey: true })
    }
    assert.equal(posted.length, 0); assert.equal(prepareCalls.length, 0)
    await changeValue(fieldByAria(quickDialog(renderer), '需求原文'), '正常需求')
    assert.equal(await pressKey(fieldByAria(quickDialog(renderer), '需求原文'), { ctrlKey: true, isComposing: true }), 0)
    assert.equal(await pressKey(fieldByAria(quickDialog(renderer), '需求原文'), { metaKey: true, nativeEvent: { isComposing: true } }), 0)
    assert.equal(posted.length, 0)
    const limit = '中'.repeat(20000)
    await changeValue(fieldByAria(quickDialog(renderer), '需求原文'), limit)
    assert.equal(buttonByText(quickDialog(renderer), '开始需求分析').props.disabled, false)
    await click(buttonByText(quickDialog(renderer), '开始需求分析'))
    assert.equal(posted.length, 1); assert.equal(posted[0].payload.brief, limit)
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('快捷需求：请求期间及切走返回均防重复提交，关闭/Esc/遮罩不能中断，完成后解锁', async () => {
  currentView = baseView('S1', { active: false, workspace: { flow: null } }); posted = []; prepareCalls.length = 0
  let release
  const originalFetch = globalThis.fetch
  globalThis.fetch = (url, init) => {
    if (!String(url).includes('/action')) return originalFetch(url, init)
    posted.push(JSON.parse(init.body))
    return new Promise((resolve) => { release = resolve })
  }
  const renderer = await render(stageHint, { sessionId: 'quick-busy' }, false)
  try {
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    await changeValue(fieldByAria(quickDialog(renderer), '需求原文'), '延迟启动')
    const button = buttonByText(quickDialog(renderer), '开始需求分析')
    await act(async () => { button.props.onClick(); button.props.onClick() })
    await pressKey(fieldByAria(quickDialog(renderer), '需求原文'), { metaKey: true })
    assert.equal(posted.length, 1)
    assert.equal(buttonByText(quickDialog(renderer), '关闭').props.disabled, true)
    await click(buttonByText(quickDialog(renderer), '关闭'))
    await act(async () => { pressEscape() })
    let prevented = 0
    await act(async () => {
      quickDialog(renderer).props.onCancel({ preventDefault() { prevented += 1 } })
      const target = {}
      quickDialog(renderer).props.onClick({ target, currentTarget: target })
    })
    assert.equal(prevented, 1); assert.ok(quickDialog(renderer))
    await act(async () => { renderer.update(h(stageHint, { sessionId: 'quick-busy-other' })) })
    assert.equal(quickDialog(renderer), null)
    await act(async () => { renderer.update(h(stageHint, { sessionId: 'quick-busy' })) })
    await settle()
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    assert.equal(fieldByAria(quickDialog(renderer), '需求原文').props.value, '延迟启动')
    assert.equal(fieldByAria(quickDialog(renderer), '需求原文').props.disabled, true, '旧请求未结束时返回也不能改写提交中的草稿')
    assert.equal(buttonByText(quickDialog(renderer), '正在启动…').props.disabled, true)
    await pressKey(fieldByAria(quickDialog(renderer), '需求原文'), { ctrlKey: true })
    await click(buttonByText(quickDialog(renderer), '正在启动…'))
    assert.equal(posted.length, 1, '跨挂载仍然只有一次请求')
    await act(async () => { release(response({ ok: true })) })
    assert.equal(posted.length, 1); assert.equal(quickDialog(renderer), null)
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    assert.equal(fieldByAria(quickDialog(renderer), '需求原文').props.value, '', '成功后共享草稿已清空')
    assert.equal(fieldByAria(quickDialog(renderer), '需求原文').props.disabled, false)
  } finally {
    release?.(response({ ok: true })); globalThis.fetch = originalFetch
    await act(async () => { renderer.unmount() })
  }
})

await check('快捷需求：启动失败保留原文、档位和错误并恢复关闭能力', async () => {
  currentView = baseView('S1', { active: false, workspace: { flow: null } })
  const originalFetch = globalThis.fetch
  globalThis.fetch = (url, init) => String(url).includes('/action') ? response({ error: '启动服务暂不可用' }, 503) : originalFetch(url, init)
  const renderer = await render(stageHint, { sessionId: 'quick-failure' }, false)
  try {
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    await changeValue(fieldByAria(quickDialog(renderer), '需求原文'), '不能丢失的原文')
    await click(buttonByText(quickDialog(renderer), '大需求严格执行'))
    await click(buttonByText(quickDialog(renderer), '开始需求分析'))
    assert.equal(fieldByAria(quickDialog(renderer), '需求原文').props.value, '不能丢失的原文')
    assert.equal(buttonByText(quickDialog(renderer), '大需求严格执行').props['aria-pressed'], true)
    assert.ok(flat(quickDialog(renderer)).includes('启动服务暂不可用'))
    assert.equal(buttonByText(quickDialog(renderer), '关闭').props.disabled, false)
    await click(buttonByText(quickDialog(renderer), '关闭'))
    assert.equal(quickDialog(renderer), null)
  } finally { globalThis.fetch = originalFetch; await act(async () => { renderer.unmount() }) }
})

await check('快捷需求：切走返回后的延迟失败持续保留原文档位及原因，成功重试后清除', async () => {
  currentView = baseView('S1', { active: false, workspace: { flow: null } }); posted = []
  const originalFetch = globalThis.fetch
  let release, attempts = 0
  globalThis.fetch = (url, init) => {
    if (!String(url).includes('/action')) return originalFetch(url, init)
    posted.push(JSON.parse(init.body))
    if (++attempts === 1) return new Promise((resolve) => { release = resolve })
    return response({ ok: true })
  }
  const renderer = await render(stageHint, { sessionId: 'quick-late-error' }, false)
  const switchTo = async (sessionId) => {
    await act(async () => { renderer.update(h(stageHint, { sessionId })) })
    await settle()
  }
  try {
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    await changeValue(fieldByAria(quickDialog(renderer), '需求原文'), '异步失败也不能丢失')
    await click(buttonByText(quickDialog(renderer), '大需求严格执行'))
    await click(buttonByText(quickDialog(renderer), '开始需求分析'))
    await switchTo('quick-late-error-other'); await switchTo('quick-late-error')
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    await act(async () => { release(response({ error: '延迟启动失败的具体原因' }, 503)) })
    assert.ok(flat(quickDialog(renderer)).includes('延迟启动失败的具体原因'))
    await click(buttonByText(quickDialog(renderer), '关闭'))
    // 重新订阅会拉取成功状态并清除临时 entry.error；启动错误仍须保留。
    await switchTo('quick-late-error-other'); await switchTo('quick-late-error')
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    assert.ok(flat(quickDialog(renderer)).includes('延迟启动失败的具体原因'))
    assert.equal(fieldByAria(quickDialog(renderer), '需求原文').props.value, '异步失败也不能丢失')
    assert.equal(buttonByText(quickDialog(renderer), '大需求严格执行').props['aria-pressed'], true)
    assert.equal(buttonByText(quickDialog(renderer), '开始需求分析').props.disabled, false)
    await click(buttonByText(quickDialog(renderer), '开始需求分析'))
    assert.equal(attempts, 2); assert.equal(quickDialog(renderer), null)
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    assert.equal(fieldByAria(quickDialog(renderer), '需求原文').props.value, '')
    assert.ok(!flat(quickDialog(renderer)).includes('延迟启动失败的具体原因'))
  } finally {
    release?.(response({ error: '清理延迟请求' }, 503)); globalThis.fetch = originalFetch
    await act(async () => { renderer.unmount() })
  }
})

await check('快捷需求：拿不到工作区流程状态时只允许写草稿，加载失败禁止提交', async () => {
  for (const patch of [
    { active: false, workspace: {} },
    { active: false, workspace: null },
  ]) {
    currentView = baseView('S2', patch); posted = []; prepareCalls.length = 0
    const sessionId = 'quick-guard-' + (++seq)
    const renderer = await render(stageHint, { sessionId }, false)
    try {
      await click(buttonByText(renderer.toJSON(), '开始需求分析'))
      await changeValue(fieldByAria(quickDialog(renderer), '需求原文'), '先记下新需求')
      assert.ok(/请先结束或放弃|暂时无法确认工作区流程状态/.test(flat(quickDialog(renderer))))
      assert.equal(buttonByText(quickDialog(renderer), '开始需求分析').props.disabled, true)
      await pressKey(fieldByAria(quickDialog(renderer), '需求原文'), { ctrlKey: true })
      await click(buttonByText(quickDialog(renderer), '开始需求分析'))
      assert.equal(posted.length, 0); assert.equal(prepareCalls.length, 0)
      assert.equal(fieldByAria(quickDialog(renderer), '需求原文').props.disabled, false)
    } finally { await act(async () => { renderer.unmount() }) }
  }
  const originalFetch = globalThis.fetch
  globalThis.fetch = () => response({ error: '读取状态失败' }, 503)
  const renderer = await render(stageHint, { sessionId: 'quick-load-failure' }, false)
  try {
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    await changeValue(fieldByAria(quickDialog(renderer), '需求原文'), '状态未知')
    assert.ok(flat(quickDialog(renderer)).includes('暂时无法确认流程状态'))
    assert.equal(buttonByText(quickDialog(renderer), '开始需求分析').props.disabled, true)
  } finally { globalThis.fetch = originalFetch; await act(async () => { renderer.unmount() }) }
})

await check('快捷需求：焦点进入原文、Tab回绕，Esc/关闭/遮罩退出后恢复触发按钮', async () => {
  currentView = baseView('S1', { active: false, workspace: { flow: null } })
  let focused = null, showCalls = 0
  const nodes = new Map(), tabNodes = []
  const mock = (element) => {
    const key = element.props.className === 'fg-hint-start' ? 'trigger'
      : element.props.className === 'fg-modal-card' ? 'card'
        : element.type === 'dialog' ? 'dialog' : element.type === 'textarea' ? 'input' : null
    if (!key) return null
    if (nodes.has(key)) return nodes.get(key)
    const node = { focus() { focused = node }, open: false, showModal() { this.open = true; showCalls += 1 } }
    if (key === 'card') node.querySelectorAll = () => tabNodes
    nodes.set(key, node)
    return node
  }
  let renderer
  await act(async () => { renderer = TestRenderer.create(h(stageHint, { sessionId: 'quick-focus' }), { createNodeMock: mock }) })
  try {
    await settle()
    const trigger = renderer.root.findByProps({ className: 'fg-hint-start' }).instance
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    assert.equal(showCalls, 1, '快捷弹窗进入浏览器顶层')
    assert.equal(focused, renderer.root.findByType('textarea').instance, '初始焦点应在原文')
    const first = { focus() { focused = first } }, last = { focus() { focused = last } }
    tabNodes.push(first, { disabled: true, focus() { assert.fail('禁用控件不能获得焦点') } }, last)
    let prevented = 0
    const tab = (target, shiftKey) => quickDialog(renderer).props.onKeyDown({
      key: 'Tab', currentTarget: nodes.get('dialog'), target, shiftKey, preventDefault() { prevented += 1 },
    })
    last.focus(); tab(last, false); assert.equal(focused, first)
    tab(first, true); assert.equal(focused, last)
    tab(nodes.get('card'), true); assert.equal(focused, last); assert.equal(prevented, 3)
    await act(async () => { pressEscape() })
    assert.equal(quickDialog(renderer), null); assert.equal(focused, trigger)
    for (const via of ['close', 'overlay']) {
      await click(buttonByText(renderer.toJSON(), '开始需求分析'))
      if (via === 'close') await click(buttonByText(quickDialog(renderer), '关闭'))
      else await act(async () => { const target = {}; quickDialog(renderer).props.onClick({ target, currentTarget: target }) })
      assert.equal(quickDialog(renderer), null); assert.equal(focused, trigger)
    }
  } finally { await act(async () => { renderer.unmount() }) }
  const plain = await render(stageHint, { sessionId: 'quick-tab' }, false)
  try {
    await click(buttonByText(plain.toJSON(), '开始需求分析'))
    const dialog = quickDialog(plain), card = focusDomOf(dialog)
    const focusable = card.querySelectorAll('button,textarea').filter((node) => !node.disabled)
    const first = focusable[0], last = focusable.at(-1)
    let prevented = 0
    const tab = (target, shiftKey) => dialog.props.onKeyDown({ key: 'Tab', currentTarget: card, target, shiftKey, preventDefault() { prevented += 1 } })
    last.focus(); tab(last, false); assert.equal(card.activeElement, first)
    tab(first, true); assert.equal(card.activeElement, last); assert.equal(prevented, 2)
  } finally { await act(async () => { plain.unmount() }) }
})

await check('样式只注入一次', () => {
  assert.equal(styleNodes.length, 1)
  assert.ok(styleNodes[0].textContent.includes('.fg-root'))
})

await check('样式不写死颜色，全部走 DSH 主题 token', () => {
  const css = styleNodes[0].textContent
  const literal = css.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/g) ?? []
  assert.deepEqual(literal, [], '不得出现颜色字面量：' + literal.join(', '))
  // 只允许 ui-theme 真正定义的 alias 名；写错名字会静默失效（var() 取不到值即继承/透明）。
  const KNOWN = new Set([
    'label-primary', 'label-secondary', 'label-tertiary', 'label-caption',
    'label-primary-inverted', 'label-primary-foreground',
    'bg-base', 'bg-layer-1', 'bg-layer-2', 'bg-layer-3', 'bg-overlay',
    'border-l1', 'border-l2', 'border-l3', 'border-l4',
    'brand-primary', 'brand-text', 'button-primary-hover',
    'state-error-primary', 'state-error-secondary',
    'state-success-primary', 'state-success-secondary', 'state-success-tertiary',
    'state-warn-primary', 'state-warn-secondary', 'state-warn-tertiary', 'state-warn-label',
    'state-business-primary', 'state-business-tertiary',
    'interactive-bg-hover', 'interactive-bg-hover-accent', 'interactive-bg-hover-danger',
  ])
  const used = [...new Set((css.match(/var\(--dsw-alias-([a-z0-9-]+)/g) ?? [])
    .map((s) => s.replace('var(--dsw-alias-', '')))]
  const unknown = used.filter((name) => !KNOWN.has(name))
  assert.deepEqual(unknown, [], '用到了 ui-theme 未定义的 token：' + unknown.join(', '))
  assert.ok(used.length > 8, '样式应当大量复用主题 token')
})

const componentOf = (name) => registrations.find((item) => item.options.name === name).Component
// 流程详情没有独立插槽：它是面板内部组件，由插件单独导出给单测用。
const FlowDetail = plugin.components.FlowDetail
assert.equal(typeof FlowDetail, 'function', '面板内嵌的流程详情要能被单测直接渲染')
const HubPanelIcon = componentOf('sidebar.panellist')

{
  const originalFetch = globalThis.fetch
  const originalCreate = document.createElement
  const originalAppend = document.body.appendChild
  const originalCreateUrl = URL.createObjectURL
  const originalRevokeUrl = URL.revokeObjectURL
  const downloads = []
  const blobs = []
  const ids = ['review:a', 'test:b']
  let mountedIds = ids.slice(0, 1)
  let submitted = null
  let renderer
  currentView = { active: true, id: 'f_e4', stage: 'S4', finished: true, reportRevision: 'report-e4',
    reportEntries: ids.map((id) => ({ id, title: id, text: '记录 ' + id })) }
  globalThis.fetch = async (url, init) => {
    if (!String(url).endsWith('/action')) return originalFetch(url, init)
    submitted = JSON.parse(init.body)
    if (submitted.payload.previewEntryIds.length !== ids.length) return response({ error: '预览缺少 1 条：test:b' }, 409)
    return response({ filename: 'flowgate-f_e4-S4.md', content: '# 流程报告\n\nreview:a\n\ntest:b\n' })
  }
  document.createElement = (tag) => tag === 'a'
    ? { click() { downloads.push(this.download) }, remove() {} }
    : originalCreate(tag)
  document.body.appendChild = () => {}
  URL.createObjectURL = (blob) => { blobs.push(blob); return 'blob:flowgate-report' }
  URL.revokeObjectURL = () => {}
  try {
    await act(async () => {
      renderer = TestRenderer.create(h(FlowDetail, { sessionId: 's' + (++seq), allowStart: false }), {
        createNodeMock: ({ props }) => props['aria-label'] === '报告预览条目' ? {
          querySelectorAll(selector) {
            assert.equal(selector, '[data-report-entry-id]')
            return mountedIds.map((id) => ({ getAttribute: () => id }))
          },
        } : null,
      })
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    await check('报告下载提交实际挂载的条目，缺项后不创建文件，完整后按宿主文件名下载', async () => {
      const tree = () => renderer.toJSON()
      assert.deepEqual(findTags(nodeByLabel(tree(), '报告预览条目'), 'li').map((node) => node.props['data-report-entry-id']), ids)
      await click(buttonByText(tree(), '导出报告'))
      assert.deepEqual(submitted.payload, { flowId: 'f_e4', stage: 'S4', reportRevision: 'report-e4', previewEntryIds: ['review:a'] })
      assert.match(flat(tree()), /预览缺少 1 条：test:b/)
      assert.deepEqual(downloads, [])
      assert.deepEqual(blobs, [])
      mountedIds = ids
      await click(buttonByText(tree(), '导出报告'))
      assert.deepEqual(submitted.payload.previewEntryIds, ids)
      assert.deepEqual(downloads, ['flowgate-f_e4-S4.md'])
      assert.match(await blobs[0].text(), /review:a[\s\S]*test:b/)
    })
  } finally {
    globalThis.fetch = originalFetch
    document.createElement = originalCreate
    if (originalAppend === undefined) delete document.body.appendChild
    else document.body.appendChild = originalAppend
    URL.createObjectURL = originalCreateUrl
    URL.revokeObjectURL = originalRevokeUrl
    await act(async () => { renderer?.unmount() })
  }
}

// ---------------------------------------------------------------------------
// 2. 空态
// ---------------------------------------------------------------------------

{
  const renderer = await render(FlowDetail, {}, false)
  await check('没有 sessionId 时不渲染任何东西', () => {
    assert.equal(renderer.toJSON(), null)
  })
}

{
  currentView = null
  const renderer = await render(FlowDetail, {})
  await check('拿不到宿主状态时提示正在连接', () => {
    assert.ok(flat(renderer.toJSON()).includes('正在连接宿主端'))
  })
}

{
  posted = []
  currentView = {
    active: false,
    presets: {
      fast: { label: '小功能快速开发', summary: '两个评审角度 + 一个测试方向' },
      strict: { label: '大需求严格执行', summary: '四个评审角度 + 三个测试方向' },
    },
    builtinAngles: [],
    builtinDirections: [],
  }
  const renderer = await render(FlowDetail, {})
  await check('流程未启动时可以直接在界面启动', () => {
    const text = flat(renderer.toJSON())
    assert.ok(text.includes('当前会话还没有流程'))
    assert.ok(text.includes('开始一次新流程'))
    assert.ok(text.includes('小功能快速开发'))
  })
  const areas = () => findTags(renderer.toJSON(), 'textarea')
  await check('空态只要求填写需求原文，标题自动生成', () => {
    assert.ok(flat(renderer.toJSON()).includes('需求描述'))
    const found = areas()
    assert.equal(found.length, 1, '标题自动生成，表单里不再提供可编辑的标题或整理稿输入框')
    assert.equal(found[0].props.rows, 3)
    assert.equal(found[0].props.required, true)
    assert.equal(found[0].props['aria-required'], true)
    const label = findTags(renderer.toJSON(), 'label').find((node) => findTags(node, 'textarea').length)
    assert.ok(flat(label).includes('需求描述'))
    const marker = nodeByClass(label, 'fg-required')
    assert.equal(flat(marker), '*')
    assert.equal(marker.props['aria-hidden'], true)
  })
  await check('需求描述为空时按钮不可点，点也不发请求', async () => {
    const button = buttonByText(renderer.toJSON(), '开始需求分析')
    assert.equal(button.props.disabled, true, '空需求时启动按钮应当禁用')
    await click(button)
    assert.equal(posted.length, 0, '空需求不该发出 start')
  })
  await check('需求描述纯空白时快捷键不启动并给出必填提示', async () => {
    posted = []
    await changeValue(areas()[0], ' \n  ')
    assert.equal(buttonByText(renderer.toJSON(), '开始需求分析').props.disabled, true)
    assert.equal(await pressKey(areas()[0], { ctrlKey: true }), 1)
    assert.equal(posted.length, 0)
    assert.ok(flat(nodeByRole(renderer.toJSON(), 'alert')).includes('先写一句这次要做什么'))
  })
  await check('需求描述 Shift + Enter 换行，不启动流程', async () => {
    await changeValue(areas()[0], '第一行需求\n第二行补充')
    const before = posted.length
    assert.equal(await pressKey(areas()[0], { shiftKey: true }), 0)
    assert.equal(posted.length, before)
    assert.equal(areas()[0].props.value, '第一行需求\n第二行补充')
  })
  await check('点「开始需求分析」发出 start 动作（标题可以留空）', async () => {
    // 先把需求写进去：这段文字会随 start 一起提交，宿主用它派生标题。
    const area = areas()[0]
    await act(async () => {
      area.props.onChange({ target: { value: '会话过期返回 401，并给出重新认证入口\n第二行补充说明' } })
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    const last = posted.at(-1)
    assert.equal(last.action, 'start')
    assert.equal(last.payload.preset, 'fast')
    assert.equal(last.payload.title, '会话过期返回 401，并给出重新认证入口')
    assert.equal(last.payload.brief, '会话过期返回 401，并给出重新认证入口\n第二行补充说明')
  })
  await check('先切档位再启动，请求里带上选择的档位', async () => {
    await click(buttonByText(renderer.toJSON(), '大需求严格执行'))
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    assert.equal(posted.at(-1).payload.preset, 'strict')
  })
}

// ---------------------------------------------------------------------------
// 3. S1：追问卡片（按钮化）
// ---------------------------------------------------------------------------

{
  posted = []
  currentView = baseView('S1', {
    grill: {
      pending: {
        id: 'q_1',
        question: '过期判定用滑动窗口还是绝对时间？',
        context: '影响是否需要额外的活动时间戳字段。',
        options: [
          { label: '滑动窗口', is_recommended: true, tradeoff: '语义更贴近“30 分钟未活动”，需要多存一个时间戳。' },
          { label: '绝对时间', tradeoff: '实现最省，但与需求描述不一致。' },
        ],
        allowCustom: true,
        at: '2026-11-17T09:10:00Z',
      },
      answeredCount: 2,
      awaiting: true,
    },
    waiting: true,
    waitingKind: 'answer',
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  const text = flat(tree)

  await check('S1 追问卡片显示问题、上下文与已回答数', () => {
    assert.ok(text.includes('拍板'))
    assert.ok(text.includes('过期判定用滑动窗口还是绝对时间？'))
    assert.ok(text.includes('影响是否需要额外的活动时间戳字段。'))
    assert.ok(text.includes('已回答 2 个决策问题'))
  })

  await check('推荐选项排第一并标注推荐', () => {
    const first = buttonByText(tree, '滑动窗口')
    assert.ok(flat(first).includes('滑动窗口'))
    assert.ok(flat(first).includes('推荐'))
    assert.equal(flat(nodeByClass(first, 'fg-badge info')), '推荐')
    assert.equal(flat(nodeByClass(first, 'fg-opt-label')), '滑动窗口')
  })

  await check('点选项即提交，不需要键盘输入', async () => {
    await click(buttonByText(tree, '滑动窗口'))
    assert.equal(posted.length, 1)
    assert.equal(posted[0].action, 'answer')
    // 答案必须自带题号：卡片是轮询刷新的，提交时不带题号就无法证明答的是哪一问。
    assert.equal(posted[0].payload.questionId, 'q_1')
    assert.deepEqual(posted[0].payload.selected, ['滑动窗口'])
    assert.equal(posted[0].payload.customText, '')
  })

  const customArea = () => findTags(renderer.toJSON(), 'textarea').find((node) => node.props['aria-label'] === '自定义答案')
  await check('自定义答案点击后才展开多行输入', async () => {
    assert.equal(customArea(), undefined)
    await click(buttonByText(renderer.toJSON(), '自定义答案'))
    assert.equal(customArea().props.rows, 3)
    assert.equal(customArea().props.autoFocus, true)
    assert.equal(hasButton(renderer.toJSON(), '提交答案'), true)
  })
  await check('自定义答案为空或纯空白时不可提交，快捷键也不发请求', async () => {
    const before = posted.length
    assert.equal(buttonByText(renderer.toJSON(), '提交答案').props.disabled, true)
    assert.equal(await pressKey(customArea(), { ctrlKey: true }), 1)
    await changeValue(customArea(), ' \n  ')
    assert.equal(buttonByText(renderer.toJSON(), '提交答案').props.disabled, true)
    assert.equal(await pressKey(customArea(), { metaKey: true }), 1)
    assert.equal(posted.length, before)
  })
  await check('自定义答案普通 Enter 保留多行，不提交', async () => {
    const before = posted.length
    await changeValue(customArea(), '保留滑动窗口\n超时后允许重新认证')
    assert.equal(await pressKey(customArea()), 0)
    assert.equal(posted.length, before)
    assert.equal(customArea().props.value, '保留滑动窗口\n超时后允许重新认证')
  })
  await check('输入法组合输入期间 Ctrl/Cmd+Enter 不提交', async () => {
    const before = posted.length
    for (const modifiers of [{ ctrlKey: true }, { metaKey: true }]) {
      assert.equal(await pressKey(customArea(), { ...modifiers, nativeEvent: { isComposing: true } }), 0)
    }
    assert.equal(posted.length, before)
  })
  await check('取消自定义答案只收起输入并保留草稿', async () => {
    const before = posted.length
    const draft = customArea().props.value
    await click(buttonByText(renderer.toJSON(), '取消'))
    assert.equal(customArea(), undefined)
    assert.equal(hasButton(renderer.toJSON(), '提交答案'), false)
    assert.equal(posted.length, before)
    await click(buttonByText(renderer.toJSON(), '自定义答案'))
    assert.equal(customArea().props.value, draft)
  })
  for (const [label, modifiers] of [['Ctrl', { ctrlKey: true }], ['Cmd', { metaKey: true }]]) {
    await check('自定义答案 ' + label + '+Enter 提交完整多行并去掉首尾空白', async () => {
      const before = posted.length
      await changeValue(customArea(), '  第一行方案\n第二行说明  ')
      assert.equal(await pressKey(customArea(), modifiers), 1)
      assert.equal(posted.length, before + 1)
      assert.equal(posted.at(-1).action, 'answer')
      assert.deepEqual(posted.at(-1).payload, { questionId: 'q_1', selected: [], customText: '第一行方案\n第二行说明' })
    })
  }
  await check('自定义答案按钮也提交完整多行内容', async () => {
    const before = posted.length
    await changeValue(customArea(), '按钮提交\n保留换行')
    await click(buttonByText(renderer.toJSON(), '提交答案'))
    assert.equal(posted.length, before + 1)
    assert.deepEqual(posted.at(-1).payload, { questionId: 'q_1', selected: [], customText: '按钮提交\n保留换行' })
  })
  await check('提交未完成时拦截同一轮快捷键与选项的重复提交', async () => {
    const originalFetch = globalThis.fetch
    let release
    const pendingResponse = new Promise((resolve) => { release = resolve })
    let calls = 0
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/action')) {
        calls += 1
        await pendingResponse
      }
      return originalFetch(url, init)
    }
    const before = posted.length
    try {
      const area = customArea()
      const option = buttonByText(renderer.toJSON(), '滑动窗口')
      await act(async () => {
        const event = { key: 'Enter', ctrlKey: true, preventDefault() {} }
        area.props.onKeyDown(event)
        area.props.onKeyDown(event)
        option.props.onClick()
      })
      assert.equal(calls, 1, 'React 重渲染前的重复事件也只能发出一次请求')
      assert.equal(customArea().props.disabled, true)
      assert.equal(buttonByText(renderer.toJSON(), '取消').props.disabled, true)
      assert.equal(buttonByText(renderer.toJSON(), '滑动窗口').props.disabled, true)
      assert.equal(nodeByClass(renderer.toJSON(), 'fg-list fg-options').props['aria-busy'], true)
    } finally {
      await act(async () => { release(); await pendingResponse })
      globalThis.fetch = originalFetch
    }
    assert.equal(posted.length, before + 1)
    assert.equal(customArea().props.disabled, false)
  })
  await act(async () => { renderer.unmount() })
}

{
  currentView = baseView('S1', {
    grill: { pending: { id: 'q-no-custom', question: '是否启用？', options: [{ label: '启用' }], allowCustom: false }, answeredCount: 0 },
  })
  const renderer = await render(FlowDetail, {})
  await check('禁止自定义时仅提供可直接提交的选项', () => {
    assert.equal(hasButton(renderer.toJSON(), '自定义答案'), false)
    assert.equal(findTags(renderer.toJSON(), 'textarea').length, 0)
    assert.ok(hasButton(renderer.toJSON(), '启用'))
  })
}

// ---------------------------------------------------------------------------
// 4. S1：需求文档门禁
// ---------------------------------------------------------------------------

{
  posted = []
  currentView = baseView('S1', {
    brief: '起始原文',
    scope: null,
    doc: {
      html: '<html><body>需求文档</body></html>',
      restatement: '核对 <script>字面文本</script>\n保留换行',
      pendingScope: {
        files_expected_to_change: ['src/alignment.js'],
        commands: ['npm run alignment'],
        acceptance_criteria: [{ id: 'AC-4', when: '需求已复述', then: '确认入口可用' }],
      },
      recommendedPreset: 'fast',
      reason: '只改两个文件，一个验收标准',
      at: '2026-11-17T09:20:00Z',
      pending: true,
    },
    waiting: true,
    waitingKind: 'doc',
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  const text = flat(tree)

  await check('S1 文档卡默认展示复述和文件、命令、验收清单，按需挂载受限预览', async () => {
    const card = findTags(tree, 'section').find((node) => flat(node).includes('需求复述'))
    assert.ok(card)
    assert.ok(findTags(card, 'p').some((node) => flat(node) === currentView.doc.restatement))
    assert.equal(findTags(card, 'script').length, 0)
    assert.match(flat(card), /src\/alignment\.js.*npm run alignment.*AC-4.*确认入口可用/)
    assert.equal(findTags(tree, 'iframe').length, 0)
    const trigger = buttonByText(card, '查看留痕文档')
    assert.equal(trigger.props['aria-expanded'], false)
    await click(trigger)
    const [iframe] = findTags(renderer.toJSON(), 'iframe')
    assert.equal(iframe.props.srcDoc, currentView.doc.html)
    assert.equal(iframe.props.sandbox, '')
    const close = buttonByText(renderer.toJSON(), '收起留痕文档')
    assert.equal(close.props['aria-expanded'], true)
    assert.equal(close.props['aria-controls'], trigger.props['aria-controls'])
    await click(close)
    assert.equal(findTags(renderer.toJSON(), 'iframe').length, 0)
    assert.equal(posted.length, 0)
  })

  await check('文档底部给出档位选择与推荐理由', () => {
    assert.ok(text.includes('推荐理由：只改两个文件，一个验收标准'))
    assert.ok(text.includes('小功能快速开发'))
    assert.ok(text.includes('大需求严格执行'))
  })

  await check('门禁面板只给批准 / 修改两个按钮', () => {
    assert.ok(buttonByText(tree, '批准并冻结 scope'))
    assert.ok(buttonByText(tree, '修改需求'))
    // R9：文档评审没有跳过通道——skip 与 approve 后果完全相同，只少了「这个范围被人看过」。
    assert.equal(hasButton(tree, '跳过评审，直接开发'), false)
  })

  await check('点「批准并冻结 scope」提交 doc/approve', async () => {
    await click(buttonByText(renderer.toJSON(), '批准并冻结 scope'))
    const last = posted[posted.length - 1]
    assert.equal(last.action, 'doc')
    assert.equal(last.payload.decision, 'approve')
  })
}

// 提交文档的那次工具调用可能被中断：文档还在就必须还能确认。
{
  posted = []
  currentView = baseView('S1', {
    doc: {
      html: '<html><body>需求文档</body></html>',
      recommendedPreset: 'fast',
      reason: '只改两个文件',
      at: '2026-11-17T09:20:00Z',
      pending: true,
      interrupted: true,
    },
    waiting: false,
    waitingKind: null,
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  await check('确认入口中断后按钮仍然在，并说明文档已保存', () => {
    assert.ok(buttonByText(tree, '批准并冻结 scope'))
    assert.ok(flat(tree).includes('被中断'))
  })
  await check('中断后点批准仍然提交 doc/approve', async () => {
    await click(buttonByText(renderer.toJSON(), '批准并冻结 scope'))
    const last = posted[posted.length - 1]
    assert.equal(last.action, 'doc')
    assert.equal(last.payload.decision, 'approve')
  })
}

// P0-4：批准前必须能看到「这次将允许改哪些文件」，否则等于盲签。
{
  currentView = baseView('S1', {
    doc: {
      html: '<html><body>需求文档</body></html>',
      recommendedPreset: 'fast',
      reason: '只改两个文件',
      at: '2026-11-17T09:20:00Z',
      pending: true,
      pendingScope: {
        files_expected_to_change: ['src/auth/session.ts', 'src/auth/store.ts'],
        // 带方括号后缀的条目要和它执行的目录一起展示：只显示命令原文，用户会以为它在流程根跑。
        commands: ['npm test', 'npm run *', 'npm run build [packages/web]'],
        capabilities: ['会话过期检测'],
        shared_contracts: ['checkExpiry(session, now) 的签名与返回值保持不变'],
        out_of_scope_explicitly: ['OAuth 第三方登录'],
        acceptance_criteria: [{ id: 'AC-1', when: '会话超过 30 分钟未活动', then: '返回 401' }],
      },
      droppedScopeEntries: ['../outside/evil.ts', 'D:/absolute/evil.ts'],
    },
    waiting: false,
    waitingKind: null,
  })
  const tree = (await render(FlowDetail, {})).toJSON()
  const text = flat(tree)
  await check('S1 批准前展示待冻结 scope 的白名单', () => {
    assert.ok(text.includes('待冻结 scope'))
    assert.ok(text.includes('src/auth/session.ts'))
    assert.ok(text.includes('src/auth/store.ts'))
    assert.ok(text.includes('会话过期检测'))
  })
  await check('S1 展示被剔除的越界条目', () => {
    assert.ok(text.includes('已剔除的越界条目'))
    assert.ok(text.includes('../outside/evil.ts'))
    assert.ok(text.includes('D:/absolute/evil.ts'))
  })
  // 影响面同样要盲签前可见：评审据它判定发现是否属于本次范围。
  await check('S1 批准前展示本次会动的共用契约', () => {
    assert.ok(text.includes('本次会动的共用契约与已知约束'))
    assert.ok(text.includes('checkExpiry(session, now) 的签名与返回值保持不变'))
  })
  // 命令清单也是用户批准的东西，批准前必须能逐条看到。
  await check('S1 批准前展示将直接放行的命令清单', () => {
    assert.ok(text.includes('允许直接执行的命令'))
    assert.ok(text.includes('npm test'))
    assert.ok(text.includes('npm run *'))
    assert.ok(text.includes('没有别的开关'))
    assert.ok(text.includes('退回 S1'))
  })
  // AC-9：带目录后缀的条目要把「在哪个目录跑」一起显示。只显示命令原文，
  // 用户会以为它和别的条目一样在流程根执行——那正是这次要修的歧义。
  await check('AC-9 命令清单里带目录的条目补一句执行目录', () => {
    assert.ok(text.includes('npm run build [packages/web]'))
    assert.ok(text.includes('仅限 packages/web 目录内执行'))
    // 不带后缀的条目只说流程根，不能被误读成「任意目录都行」。
    assert.ok(text.includes('方括号后缀是执行目录'))
    assert.ok(text.includes('没有后缀的条目只认流程根目录'))
  })
}

// P2：AC 声明集成验收、验证步骤点名 scope 外的夹具时，批准前必须摊开缺口并明确接受。
// 只点一下「批准」就签掉它，等于等到 S4 才发现方法对不上证据。
{
  posted = []
  currentView = baseView('S1', {
    doc: {
      html: '<html><body>需求文档</body></html>',
      pending: true,
      pendingScope: {
        files_expected_to_change: ['test/host.test.mjs'],
        commands: ['node test/host.test.mjs'],
        capabilities: ['补集成测试'],
        out_of_scope_explicitly: [],
        acceptance_criteria: [{
          id: 'AC-1', when: '跨模块联动', then: '夹具一起跑通',
          method: 'integration', procedure: '先改 test/fixtures/session.ts',
        }],
      },
      droppedScopeEntries: [],
      request: { id: 'gate-doc-risk' },
      pendingScopeRisks: [{
        code: 'procedure-file-outside-scope',
        acs: ['AC-1'],
        message: '这些验收标准的验证步骤点名了 scope 之外的文件：AC-1 → test/fixtures/session.ts。开发阶段改不了它们，评审也会把相关发现判成范围外。',
      }],
    },
    waiting: false,
    waitingKind: null,
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  await check('S1 批准前展示验收方案缺口', () => {
    const text = flat(tree)
    assert.ok(text.includes('验收方案缺口（批准前需确认）'), text)
    assert.ok(text.includes('test/fixtures/session.ts'))
    assert.ok(text.includes('批准并冻结 scope（需确认缺口）'))
    assert.equal(text.includes('跳过评审，直接开发'), false, 'R9：跳过的入口整条删掉')
  })
  await check('点批准先展开缺口确认区，不直接投递', async () => {
    await click(buttonByText(renderer.toJSON(), '批准并冻结 scope（需确认缺口）'))
    assert.equal(posted.length, 0, JSON.stringify(posted))
    const confirm = nodeByLabel(renderer.toJSON(), '验收方案缺口确认')
    const confirmText = flat(confirm)
    assert.ok(confirmText.includes('这份 scope 有 1 条验收方案缺口'), confirmText)
    assert.ok(confirmText.includes('AC-1'))
    assert.ok(confirmText.includes('test/fixtures/session.ts'))
    assert.ok(confirmText.includes('缺口不会被当成通过'))
  })
  await check('确认区不再要用户写接受原因，确认按钮直接可用', () => {
    const confirm = nodeByLabel(renderer.toJSON(), '验收方案缺口确认')
    const confirmButton = buttons(confirm).find((node) => flat(node).includes('确认接受缺口并冻结 scope'))
    assert.ok(confirmButton, '缺少确认按钮')
    assert.equal(confirmButton.props.disabled, false, '接受靠动作本身，不靠一段说明')
    assert.equal(findTags(confirm, 'textarea').length, 0, '确认区不应再有必填说明输入框')
    assert.ok(!flat(confirm).includes('接受原因'), '缺口清单与计数才是事后能核的东西')
  })
  await check('点确认提交 acceptScopeRisks，不附带说明', async () => {
    const confirm = nodeByLabel(renderer.toJSON(), '验收方案缺口确认')
    const confirmButton = buttons(confirm).find((node) => flat(node).includes('确认接受缺口并冻结 scope'))
    await click(confirmButton)
    const last = posted[posted.length - 1]
    assert.equal(last.action, 'doc')
    assert.equal(last.payload.decision, 'approve')
    assert.equal(last.payload.acceptScopeRisks, true)
    assert.equal(last.payload.gateId, 'gate-doc-risk')
    assert.equal(last.payload.scopeRiskNote, undefined)
  })
  await check('取消确认区后回到普通批准入口，缺口仍然摆着', async () => {
    const confirm = nodeByLabel(renderer.toJSON(), '验收方案缺口确认')
    await click(buttons(confirm).find((node) => flat(node).includes('取消')))
    assert.equal(nodeByLabel(renderer.toJSON(), '验收方案缺口确认'), null)
    assert.ok(flat(renderer.toJSON()).includes('验收方案缺口（批准前需确认）'))
  })
}

// G21：退回 S1 之后流程停在那儿等人选路，界面必须念「停住」，不能继续念「会被自动结束」——
// 那会让用户以为什么都不用做，实际既不会结束、也不会自动重试。
// 文案与宿主 statusTool 对齐：stalled 前说「再出现一次会停」，stalled 后说「已经停了」。
{
  const riskLast = [{
    code: 'procedure-file-outside-scope',
    acs: ['AC-1'],
    message: '这些验收标准的验证步骤点名了 scope 之外的文件：AC-1 → test/fixtures/session.ts。',
  }]
  posted = []
  currentView = baseView('S1', {
    doc: {
      html: null, recommendedPreset: 'fast', reason: null, at: null, pending: false,
      droppedScopeEntries: [],
      pendingScopeRisks: [],
      scopeRiskStrikes: { count: 2, stalled: false, signature: 'AC-1:procedure-file-outside-scope', at: '2026-11-28T00:00:00Z' },
      scopeRiskLast: riskLast,
    },
    pendingCommands: [{
      command: 'npm run build', dir: '.', entry: 'npm run build',
      selectionKey: 'npm run build', deniedAt: '2026-11-28T00:00:00Z',
    }],
    waiting: false,
    waitingKind: null,
  })
  const renderer = await render(FlowDetail, {})
  await check('退回 S1 后不再念「会被自动结束」，改说停在 S1 等人决定', () => {
    const text = flat(renderer.toJSON())
    assert.ok(text.includes('已被退回（第 2/3 次）'), text)
    assert.ok(text.includes('这条流程会停在 S1 等你决定，不会自动结束'), text)
    assert.ok(!text.includes('会被自动结束'), text)
    assert.ok(!text.includes('请选一条路'), '还没到上限，不该让人以为现在就停住了')
    assert.ok(text.includes('test/fixtures/session.ts'), text)
  })
}

{
  posted = []
  currentView = baseView('S1', {
    doc: {
      html: null, recommendedPreset: 'fast', reason: null, at: null, pending: false,
      droppedScopeEntries: [],
      pendingScopeRisks: [],
      scopeRiskStrikes: { count: 3, stalled: true, signature: 'AC-1:procedure-file-outside-scope', at: '2026-11-28T00:00:00Z' },
      scopeRiskLast: [{
        code: 'procedure-file-outside-scope',
        acs: ['AC-1'],
        message: '这些验收标准的验证步骤点名了 scope 之外的文件：AC-1 → test/fixtures/session.ts。',
      }],
    },
    // 队列为空：界面不该提「补一条被拒的命令」这条无处可点的路。
    pendingCommands: [],
    waiting: false,
    waitingKind: null,
  })
  const renderer = await render(FlowDetail, {})
  await check('连续三次后退回：界面列出可选的两条路，编号随实际条数走', () => {
    const text = flat(renderer.toJSON())
    assert.ok(text.includes('同一批 scope 缺口连续 3 次没能补齐'), text)
    assert.ok(text.includes('这条流程停在 S1：不会自动结束，也不会再自动重试'), text)
    assert.ok(text.includes('请选一条路'), text)
    assert.ok(text.includes('① 让 Agent 按下面的缺口改 scope'), text)
    assert.ok(!text.includes('补一条被拒的命令'), '没有待补命令时不该提这条')
    assert.ok(text.includes('② 放弃这条流程'), text)
  })
}

// 宿主拒绝批准时会把重算出的缺口写回状态：界面必须补拉一次，
// 否则用户反复点「批准」只看到红字，那个确认按钮永远不出现。
{
  posted = []
  const pendingScope = {
    files_expected_to_change: ['test/host.test.mjs'],
    commands: ['node test/host.test.mjs'],
    capabilities: ['补集成测试'],
    out_of_scope_explicitly: [],
    acceptance_criteria: [{
      id: 'AC-1', when: '跨模块联动', then: '夹具一起跑通',
      method: 'integration', procedure: '先改 test/fixtures/session.ts',
    }],
  }
  const staleDoc = {
    html: '<html><body>需求文档</body></html>',
    pending: true,
    pendingScope,
    droppedScopeEntries: [],
    pendingScopeRisks: [],
  }
  const freshDoc = {
    ...staleDoc,
    pendingScopeRisks: [{
      code: 'procedure-file-outside-scope',
      acs: ['AC-1'],
      message: '这些验收标准的验证步骤点名了 scope 之外的文件：AC-1 → test/fixtures/session.ts。开发阶段改不了它们，评审也会把相关发现判成范围外。',
    }],
  }
  currentView = baseView('S1', { doc: staleDoc, waiting: false, waitingKind: null })
  const renderer = await render(FlowDetail, {})
  const originalFetch = globalThis.fetch
  let stateCalls = 0
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    if (target.includes('/action')) {
      posted.push(JSON.parse(init.body))
      return response({ error: '这份 scope 有 1 条验收方案缺口，不能直接冻结：…或在确认区明确接受这些缺口后重试（acceptScopeRisks: true）。' }, 409)
    }
    if (target.includes('/state')) {
      stateCalls += 1
      currentView = baseView('S1', { doc: freshDoc, waiting: false, waitingKind: null })
      return response(currentView)
    }
    return originalFetch(url, init)
  }
  try {
    await check('被拒之后自动补拉状态，按钮改口提示要确认缺口', async () => {
      await click(buttonByText(renderer.toJSON(), '批准并冻结 scope'))
      await settle()
      assert.equal(posted.length, 1)
      assert.ok(stateCalls >= 1, '宿主拒绝后没有补拉状态：界面还拿着旧的空缺口清单')
      assert.ok(hasButton(renderer.toJSON(), '批准并冻结 scope（需确认缺口）'))
    })
    await check('补拉之后点一次就能展开确认区', async () => {
      await click(buttonByText(renderer.toJSON(), '批准并冻结 scope（需确认缺口）'))
      const confirm = nodeByLabel(renderer.toJSON(), '验收方案缺口确认')
      assert.ok(confirm, '补拉之后仍然没有确认区')
      assert.ok(flat(confirm).includes('test/fixtures/session.ts'))
      assert.equal(posted.length, 1, '展开确认区不该再发请求')
    })
  } finally {
    globalThis.fetch = originalFetch
    await act(async () => { renderer.unmount() })
  }
}

// 冻结后缺口要一直可见：结束之后也要能追溯当时接受了什么。用户自己补的原因有就显示，没有不占位。
{
  currentView = baseView('S2', {
    scope: {
      frozen: true,
      frozenAt: '2026-11-17T10:00:00Z',
      withoutDocApproval: false,
      files: ['test/host.test.mjs'],
      commands: ['node test/host.test.mjs'],
      capabilities: ['补集成测试'],
      acceptance: [{ id: 'AC-1', when: '跨模块联动', then: '夹具一起跑通' }],
      scopeRisks: {
        accepted: true,
        note: '夹具下一轮补，本轮先用主机测试兜底',
        risks: [{ code: 'procedure-file-outside-scope', acs: ['AC-1'], message: '验证步骤点名了 scope 之外的文件：test/fixtures/session.ts' }],
      },
    },
    waiting: false,
    waitingKind: null,
  })
  const tree = (await render(FlowDetail, {})).toJSON()
  await check('冻结后展示用户已接受的验收方案缺口', () => {
    const text = flat(tree)
    assert.ok(text.includes('验收方案缺口（用户已接受）'), text)
    assert.ok(text.includes('test/fixtures/session.ts'))
    // 用户主动补过原因时才展示，措辞也要说清这是补充说明，不是接受的前提。
    assert.ok(text.includes('用户补充的接受原因：夹具下一轮补，本轮先用主机测试兜底'))
    assert.ok(text.includes('unit 证据也顶不了 integration'))
  })
}

{
  currentView = baseView('S1', {
    doc: {
      html: '<html><body>需求文档</body></html>',
      pending: false,
      decision: { kind: 'approve', at: '2026-11-17T09:25:00Z' },
    },
    waiting: false,
  })
  const tree = (await render(FlowDetail, {})).toJSON()
  await check('已决策的文档不再显示批准按钮', () => {
    let approveButton = null
    try { approveButton = buttonByText(tree, '批准并冻结 scope') } catch { approveButton = null }
    assert.ok(!approveButton, '已决策的文档不应再给批准按钮')
    assert.ok(flat(tree).includes('已经确认过'))
  })
}
// ---------------------------------------------------------------------------
// 5. S2：开发
// ---------------------------------------------------------------------------

{
  posted = []
  currentView = baseView('S2', {
    devChanges: { files: ['src/auth/session.ts'], added: 42, removed: 7, at: '2026-11-17T09:40:00Z' },
    waiting: true,
    waitingKind: 'gate',
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  const text = flat(tree)

  await check('S2 显示自动采集的变更摘要', () => {
    assert.ok(text.includes('+42'))
    assert.ok(text.includes('-7'))
    assert.ok(text.includes('src/auth/session.ts'))
  })

  await check('S2 显示冻结 scope 的白名单与越界清单', () => {
    assert.ok(text.includes('OAuth 第三方登录'))
    assert.ok(text.includes('会话过期检测'))
  })

  // 影响面要和文件白名单一起摆出来：评审据它判断发现是否属于本次范围，用户批准 scope 时也批准了这部分。
  await check('S2 显示本次会动的共用契约与已知约束', () => {
    assert.ok(text.includes('本次会动的共用契约与已知约束'))
    assert.ok(text.includes('checkExpiry(session, now) 签名保持不变'))
    assert.ok(!text.includes('未声明影响面'))
  })

  // 没列命令时不能静默留白：用户要能预判「待会儿还得勾授权」。
  await check('scope 没有命令清单时说明仍要授权', () => {
    assert.ok(text.includes('未列出可执行命令'))
  })

  await check('S2 显示开发规则检查清单', () => {
    assert.ok(text.includes('开发规则检查清单'))
    assert.ok(text.includes('只改 scope 内的文件'))
    assert.ok(text.includes('逐条核对'))
  })

  await check('S2 门禁按钮可点并提交 gate/pass', async () => {
    await click(buttonByText(tree, '完成开发'))
    const last = posted[posted.length - 1]
    assert.equal(last.action, 'gate')
    assert.equal(last.payload.decision, 'pass')
  })

  await check('S2 提供回到需求分析调整 scope 的入口', () => {
    assert.ok(buttonByText(renderer.toJSON(), '回到需求分析调整 scope'))
  })
}

// 命令放行没有开关：唯一通道是 S1 批准过的 scope 清单，清单内的命令在 S2 / S4 直接执行。
{
  posted = []
  currentView = baseView('S2', {
    devChanges: { files: ['src/auth/session.ts'], added: 42, removed: 7, at: '2026-11-17T09:40:00Z' },
    waiting: true,
    waitingKind: 'gate',
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  await check('S2 不再提供命令授权勾选框，只说明清单放行', () => {
    const all = flat(tree)
    assert.ok(all.includes('不需要在这里勾选任何开关'), '要说清不用勾选')
    assert.equal(all.includes('允许执行构建/测试命令'), false, '命令授权开关必须退场')
    assert.equal(checkboxNodes(tree).length, 0, 'S2 开发卡不该再有任何授权勾选框')
    assert.ok(all.includes('scope 清单里没有命令'), '没有清单时要说明只能跑只读命令')
  })
}

// S4 要跑测试命令：入口必须和测试阶段同屏，且只列清单、不给开关。
{
  posted = []
  currentView = baseView('S4', {
    scope: {
      frozen: true,
      frozenAt: '2026-11-17T10:00:00Z',
      withoutDocApproval: false,
      files: ['src/auth/session.ts'],
      commands: ['npm test', 'npm run *'],
      capabilities: ['会话过期检测'],
    },
  })
  const tree = (await render(FlowDetail, {})).toJSON()
  await check('S4 命令入口只列 scope 清单，不给勾选', () => {
    const all = flat(tree)
    assert.ok(all.includes('npm test'), '清单要原样列出')
    assert.ok(all.includes('npm run *'))
    assert.ok(all.includes('不需要在这里勾选任何开关'))
    assert.equal(all.includes('允许执行构建/测试命令'), false)
    assert.equal(checkboxNodes(tree).length, 0, 'S4 也不该再有授权勾选框')
  })
}

// 清单写漏时的唯一出口：被拒的命令进待补队列，补与不补只能在门禁上二选一。
{
  posted = []
  currentView = baseView('S4', {
    pendingCommands: [{ command: 'npm run build', stage: 'S4', at: '2026-11-17T10:05:00Z' }],
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  await check('被拒命令在门禁上给出补 / 不补二选一', async () => {
    const all = flat(tree)
    assert.ok(all.includes('npm run build'), '要显示被拒的那条命令')
    assert.ok(all.includes('不在冻结 scope 清单里'))
    assert.ok(all.includes('本轮评审与测试需要重跑'), '要说清补的代价')
    assert.ok(all.includes('这些命令之后仍然会被拒'), '要说清不补的后果')
    await click(buttonByText(tree, '补进清单并重新批准'))
    const call = posted.find((item) => item.action === 'reopenScopeForCommands')
    assert.ok(call, '必须提交 reopenScopeForCommands')
    // 只提交勾选的那几条：整份清单是 S1 的事，这里只补被拒的。
    assert.deepEqual(call.payload.commands, ['npm run build'])
  })
}

// R6：补录申请单有两个来源——门禁按钮（用户点的）与 Agent 主动申请（flowgate_commands）。
// 界面必须按事实分开说：一律写成「你补的」，用户会为一件自己没做过的事负责。
{
  currentView = baseView('S1', {
    scopeRequests: [
      { command: 'npm run build', entry: 'npm run build', by: 'user', deniedStage: 'S2', deniedAt: '2026-11-17T10:05:00Z', attestedBy: ['AC-2'] },
      { command: 'npm run lint', entry: 'npm run lint', by: 'agent', deniedStage: 'S2', deniedAt: '2026-11-17T10:06:00Z', attestedBy: [] },
    ],
  })
  const tree = (await render(FlowDetail, {})).toJSON()
  await check('R6 补录申请单按来源分开写：你补的 / Agent 申请', () => {
    const all = flat(tree)
    assert.ok(all.includes('清单里新加了 2 条命令'), '有 Agent 申请时不能再说「你补进清单的」')
    assert.equal(all.includes('你补进清单的 2 条命令'), false)
    assert.ok(all.includes('其中 1 条是你在门禁上补的，1 条是 Agent 主动申请的'), '要说清两条通道各几条')
    assert.ok(all.includes('Agent 只能申请「真的被拒过一次」的命令'), '要说清 Agent 的边界')
    assert.ok(all.includes('你补的 · S2 阶段被拒'), '用户补的那条标「你补的」')
    assert.ok(all.includes('Agent 申请 · S2 阶段被拒'), 'Agent 申请的那条单独标出来')
  })
}

// 全是用户自己补的时候，标题照旧说「你补的」——也不能把用户做的事说成 Agent 做的。
{
  currentView = baseView('S1', {
    scopeRequests: [
      { command: 'npm run build', entry: 'npm run build', by: 'user', deniedStage: 'S2', attestedBy: ['AC-2'] },
    ],
  })
  const tree = (await render(FlowDetail, {})).toJSON()
  await check('R6 全部由用户补录时，申请单仍说「你补进清单的」', () => {
    const all = flat(tree)
    assert.ok(all.includes('你补进清单的 1 条命令'))
    assert.ok(all.includes('这些命令是你在门禁上补进来的'))
    assert.equal(all.includes('Agent 申请'), false)
  })
}

// 「不补」要把缺口记进结项账本，点一下就落定太轻：先二次确认。
{
  posted = []
  currentView = baseView('S4', {
    pendingCommands: [{ command: 'npm run build', stage: 'S4', at: '2026-11-17T10:05:00Z' }],
  })
  const renderer = await render(FlowDetail, {})
  await check('点「不补」先要确认，确认后才提交 declineScopeCommands', async () => {
    await click(buttonByText(renderer.toJSON(), '不补，继续'))
    assert.equal(posted.length, 0, '第一次点击不该直接提交')
    const confirmTree = renderer.toJSON()
    assert.ok(flat(confirmTree).includes('依赖它们的验收标准会记成未覆盖'), '要预告结项后果')
    await click(buttonByText(confirmTree, '确认不补'))
    const call = posted.find((item) => item.action === 'declineScopeCommands')
    assert.ok(call, '必须提交 declineScopeCommands')
    assert.deepEqual(call.payload.commands, ['npm run build'])
  })
}

// 勾选可以去掉某一条：补清单不该变成「要么全补要么全不补」。
{
  posted = []
  currentView = baseView('S2', {
    pendingCommands: [
      { command: 'npm run build', stage: 'S2', at: '2026-11-17T10:05:00Z' },
      { command: 'git checkout -- src/api/middleware.ts', stage: 'S2', at: '2026-11-17T10:06:00Z' },
    ],
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  await check('取消勾选后只补剩下的那条，按钮文案跟着变', async () => {
    const boxes = checkboxNodes(tree)
    assert.equal(boxes.length, 2, '每条待补命令一个勾选框')
    assert.equal(boxes[0].props.checked, true, '默认全选')
    await changeValue(boxes[0], false)
    const nextTree = renderer.toJSON()
    await click(buttonByText(nextTree, '补进清单（1 条）并重新批准'))
    const call = posted.find((item) => item.action === 'reopenScopeForCommands')
    assert.ok(call, '必须提交 reopenScopeForCommands')
    assert.deepEqual(call.payload.commands, ['git checkout -- src/api/middleware.ts'])
  })
}

{
  posted = []
  currentView = baseView('S2', {
    pendingCommands: [
      { command: 'npm run build', dir: '.', stage: 'S2', selectionKey: 'root', canSupplement: true },
      { command: 'npm run build', dir: 'packages/web', stage: 'S2', selectionKey: 'web', canSupplement: true },
      { command: 'npm run build', dir: 'packages/missing', stage: 'S2', selectionKey: 'missing',
        canSupplement: false, directoryError: '无法确认执行目录' },
    ],
  })
  const renderer = await render(FlowDetail, {})
  await check('待补命令按目录单独勾选，无法补录的目录只显示原因', async () => {
    const tree = renderer.toJSON()
    assert.ok(flat(tree).includes('npm run build [packages/web]'))
    assert.ok(flat(tree).includes('无法补录。无法确认执行目录'))
    await changeValue(checkboxNodes(tree)[0], false)
    await click(buttonByText(renderer.toJSON(), '补进清单（1 条）并重新批准'))
    const call = posted.find((item) => item.action === 'reopenScopeForCommands')
    assert.deepEqual(call?.payload.commands, ['web'])
  })
}

{
  posted = []
  currentView = baseView('S2', { pendingFiles: [
    { path: 'src/auth/added.ts', requested: 'src\\auth\\added.ts', stage: 'S2', round: 1, selectionKey: 'src/auth/added.ts' },
    { path: 'src/新 文件.js', stage: 'S2', round: 1, selectionKey: 'src/新 文件.js' },
  ] })
  const renderer = await render(FlowDetail, {})
  await check('R11 待补文件逐条勾选，补进 scope 只带选中的路径', async () => {
    const tree = renderer.toJSON()
    assert.ok(flat(tree).includes('有 2 个路径不在冻结 scope 里'))
    assert.ok(flat(tree).includes('src/auth/added.ts'))
    assert.equal(hasButton(tree, '补录 scope'), false, '补录不再是一个常驻按钮')
    // 待补清单在 ScopeBlock 里，排在开发卡与规则卡之后：最后两个勾选框就是它们。
    await changeValue(checkboxNodes(tree).at(-2), false)
    actionHandler = (body) => {
      assert.equal(body.action, 'supplement-scope')
      currentView = baseView('S2', {
        pendingFiles: [],
        scope: { ...currentView.scope, lastSupplement: { files: ['src/新 文件.js'], commands: [], by: 'user', at: '2026-12-06T08:00:00.000Z', acceptance: [] } },
      })
      return response(currentView)
    }
    try {
      await click(buttonByText(renderer.toJSON(), '补进 scope（1 条）'))
      assert.deepEqual(posted.at(-1)?.payload, { files: ['src/新 文件.js'] })
      const updated = renderer.toJSON()
      assert.equal(hasButton(updated, '补进 scope'), false, '队列清空后入口消失')
      assert.ok(flat(updated).includes('文件：src/新 文件.js'))
    } finally {
      actionHandler = null
    }
  })
}

{
  posted = []
  currentView = baseView('S2', {
    scope: {
      ...currentView.scope,
      lastSupplement: { files: ['src/旧 文件.js'], commands: [], by: 'unknown', at: null, acceptance: [] },
    },
  })
  const renderer = await render(FlowDetail, {})
  await check('R22 旧记录的补录来源显示「未记录」，不冒充用户点的', async () => {
    const text = texts(renderer.toJSON()).join('\n')
    assert.match(text, /来源未记录/)
    assert.equal(text.includes('用户点「补进 scope」'), false, '不能把 Agent 的旧申请显示成用户自己点的')
    assert.ok(text.includes('文件：src/旧 文件.js'))
  })
}

{
  posted = []
  currentView = baseView('S2', {
    gate: { pending: true, request: { id: 'gate-supplement' } },
    pendingFiles: [{ path: 'src/extra.js', stage: 'S2', round: 1, selectionKey: 'src/extra.js' }],
  })
  const renderer = await render(FlowDetail, {})
  await check('R11 补录失败保留勾选且不签收门禁', async () => {
    actionHandler = () => response({ error: '范围补录被拒绝' }, 400)
    try {
      await click(buttonByText(renderer.toJSON(), '补进 scope'))
      const updated = renderer.toJSON()
      assert.ok(flat(updated).includes('范围补录被拒绝'))
      assert.equal(checkboxNodes(updated).at(-1).props.checked, true, '失败后勾选不该被清掉')
      assert.equal(buttonByText(updated, '补进 scope').props.disabled, false)
      assert.equal(buttonByText(updated, '完成开发').props.disabled, false)
      actionHandler = () => {
        currentView = baseView('S2', {
          gate: currentView.gate,
          pendingFiles: [],
          scope: { ...currentView.scope, lastSupplement: { files: ['src/extra.js'], commands: [], by: 'user', at: '2026-12-06T08:00:00.000Z', acceptance: [] } },
        })
        return response(currentView)
      }
      await click(buttonByText(renderer.toJSON(), '补进 scope'))
      const afterRetry = renderer.toJSON()
      assert.ok(flat(afterRetry).includes('文件：src/extra.js'))
      assert.equal(buttonByText(afterRetry, '完成开发').props.disabled, false)
      assert.deepEqual(posted.map(({ action, payload }) => ({ action, payload })), [
        { action: 'supplement-scope', payload: { files: ['src/extra.js'] } },
        { action: 'supplement-scope', payload: { files: ['src/extra.js'] } },
      ])
      await click(buttonByText(afterRetry, '完成开发'))
      assert.equal(posted.at(-1)?.action, 'gate')
      assert.equal(posted.at(-1)?.payload.gateId, 'gate-supplement')
    } finally {
      actionHandler = null
    }
  })
}

await check('R11 补录入口只在运行中的 S2、scope 已冻结且有待补文件时出现', async () => {
  const pendingFiles = [{ path: 'src/extra.js', stage: 'S2', round: 1, selectionKey: 'src/extra.js' }]
  currentView = baseView('S3', { pendingFiles })
  assert.equal(hasButton((await render(FlowDetail, {})).toJSON(), '补进 scope'), false)
  currentView = baseView('S2', { scope: { frozen: false }, pendingFiles })
  assert.equal(hasButton((await render(FlowDetail, {})).toJSON(), '补进 scope'), false)
  currentView = baseView('S2', { finished: true, pendingFiles })
  assert.equal(hasButton((await render(FlowDetail, {})).toJSON(), '补进 scope'), false)
  currentView = baseView('S2')
  assert.equal(hasButton((await render(FlowDetail, {})).toJSON(), '补进 scope'), false, '没有待补文件时入口不出现')
  currentView = baseView('S2', { pendingFiles })
  assert.equal(hasButton((await render(FlowDetail, {})).toJSON(), '补进 scope'), true)
})

// 门禁请求被中断后等待器就没了：变更摘要已经采集完，按钮仍然该能点。
{
  posted = []
  currentView = baseView('S2', {
    devChanges: { files: ['src/auth/session.ts'], added: 42, removed: 7, at: '2026-11-17T09:40:00Z' },
    gate: { pending: true, interrupted: true },
    waiting: false,
    waitingKind: null,
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  await check('门禁中断后按钮仍然可点，并说明 Agent 已经停下', async () => {
    assert.ok(flat(tree).includes('上次的门禁请求被中断'))
    // 按钮可点是为了不剥夺用户确认的权利；文案必须说清 Agent 已经停了，不是还在后台干活。
    assert.ok(flat(tree).includes('Agent 已停下等你确认'), flat(tree))
    await click(buttonByText(tree, '完成开发'))
    const last = posted[posted.length - 1]
    assert.equal(last.action, 'gate')
    assert.equal(last.payload.decision, 'pass')
  })
}

// S3 / S4 同理：报告已经交上来，按钮就不该再等内存里的等待器。
{
  posted = []
  currentView = baseView('S3', {
    review: {
      id: 'review-interrupted',
      blocking: 1,
      by: 'subagents',
      at: '2026-11-17T10:10:00Z',
      angles: [
        {
          id: 'correctness',
          name: '正确性',
          verdict: 'blocking',
          suggestUpgrade: false,
          findings: [{ file: 'src/auth/session.ts', line: 88, severity: 'CRITICAL', summary: '过期判断用了客户端时间' }],
        },
      ],
    },
    gate: { pending: true, interrupted: true },
    waiting: false,
    waitingKind: null,
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  await check('S3 评审交上来后门禁按钮可点', async () => {
    assert.ok(flat(tree).includes('上次的门禁请求被中断'))
    assert.equal(hasButton(tree, '通过评审，进入测试'), false)
    assert.equal(hasButton(tree, '跳过评审，直接测试'), false)
    assert.equal(buttonByText(tree, '带风险进入测试').props.disabled, false)
    assert.equal(findTags(tree, 'textarea').filter((node) => node.props['aria-label'] === '接受风险原因（必填）').length, 0)
    await click(buttonByText(tree, '带风险进入测试'))
    const last = posted[posted.length - 1]
    assert.equal(last.action, 'gate')
    assert.equal(last.payload.decision, 'accept-risk')
    assert.equal(last.payload.riskReason, undefined)
    assert.equal(last.payload.reviewId, 'review-interrupted')
    currentView = { ...currentView, review: { ...currentView.review, id: 'review-interrupted-new' },
      actions: baseView('S3', { waiting: true, review: { id: 'review-interrupted-new', blocking: 1 } }).actions }
    await click(buttonByText(renderer.toJSON(), '刷新'))
    const replaced = renderer.toJSON()
    assert.equal(buttonByText(replaced, '带风险进入测试').props.disabled, false)
    await click(buttonByText(replaced, '带风险进入测试'))
    assert.equal(posted.at(-1).payload.riskReason, undefined)
    assert.equal(posted.at(-1).payload.reviewId, 'review-interrupted-new')
  })
}

{
  posted = []
  currentView = baseView('S4', {
    test: {
      directions: [{ id: 'unit', name: '单元测试', points: [{ point: '过期判断', result: 'pass' }] }],
      failed: 0,
      at: '2026-11-17T10:20:00Z',
    },
    gate: { pending: true, interrupted: true },
    waiting: false,
    waitingKind: null,
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  await check('S4 测试结果交上来后门禁按钮可点', async () => {
    assert.ok(flat(tree).includes('上次的门禁请求被中断'))
    await click(buttonByText(tree, '结束流程'))
    const last = posted[posted.length - 1]
    assert.equal(last.action, 'gate')
    assert.equal(last.payload.decision, 'pass')
  })
}

await check('S2 评审退回清单：主卡和快捷栏逐项确认，换轮次后重置并提交当前轮', async () => {
  const defects = [
    { id: 'defect-1', file: 'src/auth/session.ts', line: 17, severity: 'MAJOR', ac: 'AC-1', summary: '修复过期分支' },
    { id: 'defect-2', file: 'src/auth/clock.ts', line: 34, severity: 'CRITICAL', ac: 'AC-2', summary: '补齐计时边界' },
  ]
  currentView = baseView('S2', {
    gate: { pending: true, request: { id: 'gate-s2-review-defects' } },
    reviewDefects: defects,
    reviewDefectRound: 1,
  })
  posted = []
  const main = await render(FlowDetail, {})
  const quick = await render(stageHint, {})
  const checklist = (renderer) => nodeByLabel(renderer.toJSON(), '评审退回问题')
  const finish = (renderer) => buttonByText(renderer.toJSON(), '完成开发')
  const checkboxes = (renderer) => checkboxNodes(checklist(renderer))
  const toggle = async (renderer, index, checked) => {
    await act(async () => { checkboxes(renderer)[index].props.onChange({ target: { checked } }) })
  }
  try {
    const card = nodeByLabel(main.toJSON(), '出口门禁')
    assert.equal(card.children[1].props['aria-label'], '评审退回问题', '清单紧跟门禁标题')
    assert.equal(finish(quick).props.disabled, true)
    await click(buttonByText(quick.toJSON(), '评审退回问题（剩余 2 项）'))
    for (const renderer of [main, quick]) {
      const text = flat(checklist(renderer))
      for (const fragment of ['defect-1', 'src/auth/session.ts:17', 'MAJOR', 'AC-1', '修复过期分支', 'defect-2', 'src/auth/clock.ts:34', 'CRITICAL', 'AC-2', '补齐计时边界', '剩余 2 项']) {
        assert.ok(text.includes(fragment), text)
      }
      assert.equal(finish(renderer).props.disabled, true)
      await click(finish(renderer))
      await toggle(renderer, 0, true)
      assert.match(flat(checklist(renderer)), /剩余 1 项/)
      assert.equal(finish(renderer).props.disabled, true)
      await toggle(renderer, 1, true)
      assert.equal(finish(renderer).props.disabled, false)
      await toggle(renderer, 0, false)
      assert.equal(finish(renderer).props.disabled, true)
      await toggle(renderer, 0, true)
    }
    assert.equal(posted.length, 0, '全勾确认前没有发出门禁请求')

    // 同一流程下一轮复用同样的 ID，也要重新勾选。
    currentView = { ...currentView, reviewDefectRound: 2 }
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1650)) })
    for (const renderer of [main, quick]) {
      assert.deepEqual(checkboxes(renderer).map((node) => node.props.checked), [false, false])
      assert.match(flat(checklist(renderer)), /剩余 2 项/)
      assert.equal(finish(renderer).props.disabled, true)
      await toggle(renderer, 1, true)
      await toggle(renderer, 0, true)
      await click(finish(renderer))
      assert.deepEqual(posted.at(-1).payload, {
        decision: 'pass', gateId: 'gate-s2-review-defects',
        resolvedReviewDefectIds: ['defect-1', 'defect-2'], reviewDefectRound: 2,
      })
    }
    assert.deepEqual(posted.map(({ action }) => action), ['gate', 'gate'])
  } finally {
    await act(async () => { main.unmount(); quick.unmount() })
  }
})

// G40：等待器随进程一起没了，来路要分别说清，不能一律说「被中断了」。
{
  posted = []
  currentView = baseView('S2', {
    devChanges: { files: ['src/auth/session.ts'], added: 42, removed: 7, at: '2026-11-17T09:40:00Z' },
    gate: {
      pending: true,
      interrupted: true,
      request: { id: 'gate_ab12cd34', kind: 'gate', at: '2026-11-26T09:00:00Z', endedAt: null, endKind: null },
      recovered: { gateId: 'gate_ab12cd34', kind: 'gate', stage: 'S2', at: '2026-11-26T09:05:00Z' },
      waitReason: 'restart',
    },
    gateWait: { minutes: 10, min: 1, max: 60, fallback: 10, file: '.dsh-flowgate/config.json' },
    waiting: false,
    waitingKind: null,
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  await check('门禁等待器随进程没了：重启过要说明来源，不退回旧文案', async () => {
    const text = flat(tree)
    assert.ok(text.includes('宿主重启过：门禁仍在等待'), text)
    assert.ok(text.includes('gate_ab12cd34'), '要点名门禁 id：' + text)
    // 按钮确实会补发一条消息（applyAction 里 gateOutcome.delivered 为假时 wakeAfterGate），
    // 所以文案要说清「点了有效、消息会排队」，而不是让人以为必须回对话里再说一句。
    assert.ok(text.includes('现在点按钮仍然有效'), '要说清点按钮仍然有效：' + text)
    assert.ok(text.includes('排在这一轮结束后送到'), '要说清消息会排队：' + text)
    assert.equal(text.includes('不会叫醒 Agent'), false, '不能再声称按钮叫不醒 Agent')
    assert.equal(text.includes('上次的门禁请求被中断'), false, '知道来路时不该退回旧文案')
    await click(buttonByText(tree, '完成开发'))
    assert.equal(posted.at(-1).action, 'gate')
    assert.equal(posted.at(-1).payload.decision, 'pass')
    assert.ok(flat(renderer.toJSON()).includes('决定已生效'), '中断场景点完同样要给回音')
  })
}

// 点完按钮必须有回音：等待器还在时说「直接收到」，已经没了时说「消息会排队」。
// 以前两种情况点完都没有任何反馈，用户只能猜按钮是不是失效了。
{
  for (const [waiting, want] of [
    [true, '已经直接收到'],
    [false, '排在这一轮结束后送到'],
  ]) {
    posted = []
    currentView = baseView('S2', {
      devChanges: { files: ['src/auth/session.ts'], added: 42, removed: 7, at: '2026-11-17T09:40:00Z' },
      gate: { pending: true, interrupted: false, waitReason: null },
      gateWait: { minutes: 10, min: 1, max: 60, fallback: 10, file: '.dsh-flowgate/config.json' },
      waiting,
      waitingKind: waiting ? 'gate' : null,
    })
    const renderer = await render(FlowDetail, {})
    await check('门禁按钮点完给回音：' + (waiting ? '有人等' : '没人在等'), async () => {
      const tree = renderer.toJSON()
      assert.equal(flat(tree).includes('决定已生效'), false, '点之前不该有回音')
      await click(buttonByText(tree, '完成开发'))
      const after = flat(renderer.toJSON())
      assert.ok(after.includes('决定已生效'), after)
      assert.ok(after.includes(want), '要说清消息去哪了：' + after)
      assert.equal(after.includes('不会叫醒 Agent'), false, after)
    })
  }
}

{
  for (const [reason, want] of [
    ['timeout', '等满上限'],
    ['superseded', '已被取代'],
    ['aborted', '被取消了'],
  ]) {
    posted = []
    currentView = baseView('S2', {
      devChanges: { files: ['src/auth/session.ts'], added: 42, removed: 7, at: '2026-11-17T09:40:00Z' },
      gate: {
        pending: true,
        interrupted: true,
        request: { id: 'gate_ff00aa11', kind: 'gate', at: '2026-11-26T09:00:00Z', endedAt: '2026-11-26T09:10:00Z', endKind: reason },
        recovered: null,
        waitReason: reason,
      },
      gateWait: { minutes: 10, min: 1, max: 60, fallback: 10, file: '.dsh-flowgate/config.json' },
      waiting: false,
      waitingKind: null,
    })
    const tree = (await render(FlowDetail, {})).toJSON()
    await check('门禁等待中断：' + reason + ' 有自己的文案', () => {
      const text = flat(tree)
      assert.ok(text.includes(want), reason + ' 应说明来路：' + text)
      assert.ok(text.includes('gate_ff00aa11'), '要点名门禁 id：' + text)
      assert.equal(text.includes('上次的门禁请求被中断'), false, reason + ' 知道来路时不该退回旧文案')
    })
  }
}

// 等待器没了、门禁还开着：提示条不能再说「等待 Agent 下一步」，否则用户会一直等下去。
await check('阶段提示：等待器中断而门禁仍开着时如实说明', async () => {
  currentView = baseView('S2', {
    gate: { pending: true, interrupted: true, waitReason: 'timeout' },
    waiting: false,
    waitingKind: null,
  })
  const text = flat((await render(stageHint, {})).toJSON())
  assert.ok(text.includes('门禁仍在等待，但等待器已中断'), text)
  assert.equal(text.includes('等待 Agent 下一步'), false, '不能表现成还在干活')
})

// 追问卡片：Agent 已经不在了，卡片仍然有效，点选要落盘并叫醒它。
await check('追问卡片：等待器超时后仍可点选，并说明会叫醒 Agent', async () => {
  const base = grillView()
  currentView = grillView({ grill: { ...base.grill, awaiting: false } })
  const text = flat((await render(FlowDetail, {})).toJSON())
  assert.ok(text.includes('Agent 已经不在等了'), text)
  assert.ok(text.includes('叫醒'), '要说清点选会叫醒它：' + text)
})

// 门禁等待上限放在工作台里配：0 不接受，越界由服务端纠正。
{
  posted = []
  currentView = baseView('S2', { gateWait: { minutes: 10, min: 1, max: 60, fallback: 10, file: '.dsh-flowgate/config.json' } })
  const renderer = await render(FlowDetail, {})
  await check('门禁等待上限可在设置面板里改', async () => {
    await openSettings(renderer)
    const tree = await switchGroup(renderer, '门禁等待')
    const text = flat(tree)
    assert.ok(text.includes('门禁等待上限'), text)
    assert.ok(text.includes('不能设成 0'), '必须说清 0 不接受：' + text)
    assert.ok(text.includes('当前生效：10 分钟'), '要写清此刻真正生效的值：' + text)
    const input = findTags(tree, 'input').find((node) => node.props.type === 'number')
    assert.ok(input, '要有分钟输入框：' + text)
    assert.equal(input.props.min, 1)
    assert.equal(input.props.max, 60)
    await changeValue(input, '25')
    await click(buttonByText(renderer.toJSON(), '保存上限'))
    await settle()
    assert.equal(posted.at(-1).action, 'setGateWaitMinutes')
    assert.equal(posted.at(-1).payload.minutes, 25)
    await click(buttonByText(renderer.toJSON(), '恢复默认'))
    await settle()
    assert.equal(posted.at(-1).payload.minutes, 10)
    await click(buttonByText(renderer.toJSON(), '关闭'))
  })

  // 服务端拒绝时输入框不能留着那个非法值：留着它，下一次点保存还是同一条错误。
  await check('门禁等待上限被拒后输入框回到生效值', async () => {
    actionHandler = () => response({
      error: '门禁等待上限必须在 1–60 分钟之间（0 表示不超时，会把永久悬挂的缺陷重新打开，所以不接受）。未保存，当前仍是 10 分钟。',
      code: 'gate-wait-rejected',
    }, 409)
    try {
      await openSettings(renderer)
      await switchGroup(renderer, '门禁等待')
      const input = findTags(renderer.toJSON(), 'input').find((node) => node.props.type === 'number')
      await changeValue(input, '0')
      await click(buttonByText(renderer.toJSON(), '保存上限'))
      await settle()
      assert.equal(posted.at(-1).payload.minutes, 0)
      const after = renderer.toJSON()
      const rejected = findTags(after, 'input').find((node) => node.props.type === 'number')
      assert.equal(rejected.props.value, '10', '被拒后输入框要回到仍然生效的值')
      assert.ok(flat(after).includes('未保存，当前仍是 10 分钟'), flat(after))
      await click(buttonByText(after, '关闭'))
    } finally {
      actionHandler = null
    }
  })
}

{
  currentView = baseView('S2', {
    devChanges: {
      rows: [
        { path: 'src/auth/session.ts', intent: '处理会话过期', added: 42, removed: 7, isNew: false, inScope: true },
        { path: 'docs/new.md', intent: '补充说明', added: null, removed: null, isNew: true, inScope: false },
        { path: 'src/auth/types.ts', intent: '调整类型', added: 0, removed: 3, isNew: false, inScope: true },
        { path: 'docs/old.md', intent: null, added: 2, removed: 0, isNew: false, inScope: false },
      ],
    },
    waiting: true,
    waitingKind: 'gate',
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()

  await check('S2 按文件展示变更，范围外置顶标红，新增和未知行数有标识', () => {
    const table = findTags(tree, 'table').find((node) => node.props['aria-label'] === '开发文件变更')
    assert.ok(table)
    assert.deepEqual(findTags(table, 'th').map(flat), ['文件', '改动意图', '新增行', '删除行'])
    const [body] = findTags(table, 'tbody')
    const rows = findTags(body, 'tr')
    assert.deepEqual(rows.map((row) => findTags(row, 'td').map(flat)), [
      ['docs/new.md 范围外 新增', '补充说明', '—', '—'],
      ['docs/old.md 范围外', '—', '2', '0'],
      ['src/auth/session.ts', '处理会话过期', '42', '7'],
      ['src/auth/types.ts', '调整类型', '0', '3'],
    ])
    assert.deepEqual(rows.map((row) => row.props.className === 'fg-dev-out-of-scope'), [true, true, false, false])
    assert.ok(flat(tree).includes('4 个文件'))
    assert.ok(flat(tree).includes('1 个新增'))
  })
}

// 采集失败不等于没有变更：原因必须原样显示，否则空摘要会被误读成「什么都没改」。
{
  currentView = baseView('S2', {
    devChanges: {
      rows: [],
      error: '宿主没有可用的 shell 服务，无法自动采集变更摘要。',
    },
    waiting: true,
    waitingKind: 'gate',
  })
  const renderer = await render(FlowDetail, {})
  const text = flat(renderer.toJSON())

  await check('S2 采集失败时显示宿主给的原因', () => {
    assert.ok(text.includes('宿主没有可用的 shell 服务，无法自动采集变更摘要。'))
    assert.ok(!text.includes('git 未报告任何改动。'))
  })
}

// ---------------------------------------------------------------------------
// 6. S3：评审报告
// ---------------------------------------------------------------------------

{
  posted = []
  currentView = baseView('S3', {
    preset: 'strict',
    presetInfo: { label: '大需求严格执行', summary: '四个评审角度 + 三个测试方向' },
    review: {
      blocking: 1,
      advisories: 2,
      by: 'subagents',
      at: '2026-11-17T10:10:00Z',
      angles: [
        {
          id: 'correctness',
          name: '正确性',
          verdict: 'blocking',
          suggestUpgrade: false,
          findings: [
            { file: 'src/auth/session.ts', line: 88, severity: 'CRITICAL', summary: '过期判断用了客户端时间', ac: 'AC-1', acMatched: true },
            { file: 'src/auth/session.ts', line: 92, severity: 'MAJOR', summary: '并发刷新没有去重', acMatched: false },
            { file: 'src/config/secrets.ts', line: 3, severity: 'MAJOR', summary: '密钥写死在配置里', ac: 'AC-9', acMatched: true, fileInScope: false },
          ],
        },
        { id: 'test-quality', name: '测试质量', verdict: 'pass', findings: [] },
      ],
    },
    waiting: true,
    waitingKind: 'gate',
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  const text = flat(tree)

  await check('S3 按角度聚合评审报告', () => {
    assert.ok(text.includes('正确性'))
    assert.ok(text.includes('有阻塞项'))
    assert.ok(text.includes('1 个阻塞项'))
    assert.ok(text.includes('测试质量'))
    assert.ok(text.includes('该角度没有发现'))
  })

  await check('S3 每条发现带 file:line 与 severity', () => {
    assert.ok(text.includes('src/auth/session.ts:88'))
    assert.ok(text.includes('CRITICAL'))
    assert.ok(text.includes('过期判断用了客户端时间'))
  })

  // 归属口径：挂不上验收标准、或落在 scope 文件之外的发现只作提示，不进重做清单。
  await check('S3 标出发现的验收标准归属与仅提示条数', () => {
    assert.ok(text.includes('2 条仅提示'))
    assert.ok(text.includes('只有已核实、严重度为 CRITICAL/MAJOR、挂得上冻结 scope 验收标准'))
    assert.ok(text.includes('AC-9'))
    assert.ok(text.includes('未归属验收标准'))
    assert.ok(text.includes('scope 外文件'))
  })

  await check('S3 有阻塞项时仅提供带风险进入测试与退回', () => {
    assert.equal(hasButton(tree, '通过评审，进入测试'), false)
    assert.ok(buttonByText(tree, '带风险进入测试'))
    assert.ok(buttonByText(tree, '退回开发修复'))
    assert.equal(hasButton(tree, '跳过评审，直接测试'), false)
    assert.ok(flat(tree).includes('更多操作'))
  })

  await check('S3 点「退回开发修复」提交 gate/back S2，并声明发起方是评审', async () => {
    await click(buttonByText(renderer.toJSON(), '退回开发修复'))
    const last = posted[posted.length - 1]
    assert.equal(last.action, 'gate')
    assert.equal(last.payload.decision, 'back')
    assert.equal(last.payload.to, 'S2')
    // 发起方必须真的发出去：只写在按钮回调里、被 gate 的形参列表丢掉，
    // 服务端就只能按阶段差兜底，界面这一半的声明等于不存在（G28）。
    assert.equal(last.payload.trigger, 'review')
  })

  await check('升档按钮只在 fast 档出现', () => {
    assert.ok(!flat(renderer.toJSON()).includes('升档到大需求严格执行'))
  })
}

await check('S3 证据字符串、未核实原因、结论冲突与丢弃项均可见', async () => {
  currentView = baseView('S3', { review: { blocking: 0, advisories: 2,
    counts: { total: 2, critical: 0, major: 1, minor: 1, blocking: 0, advisories: 2, unscoped: 0, unverified: 1, unverifiedSevere: 1 },
    angles: [{ id: 'correctness', name: '正确性', verdict: 'advisory',
      verdictConflict: { declared: 'blocking', derived: 'advisory' },
      findings: [{ file: 'src/app.js', line: 1, kind: 'defect', severity: 'MAJOR', summary: '异常分支', evidence: 'value',
        repro: { when: '传入空值', expected: '拒绝', actual: '通过' }, unverified: true,
        unverifiedReason: 'evidence 标识符 value 不在 src/app.js 中' },
        { file: 'src/app.js', kind: 'design', severity: 'MINOR', summary: '界面约定冲突', evidence: 'render',
          basis: { quote: 'function render() {', conflict: 'AC-2 的设计约定' } }],
      rejectedFindings: [{ index: 0, severity: 'MAJOR', missing: ['repro.when'] }, { index: 2, severity: 'MAJOR', missing: ['counter.attempt'] }] }] } })
  const tree = (await render(FlowDetail, {})).toJSON()
  const text = flat(tree)
  for (const label of ['未核实', '未核实原因：', '位置证据：value', '复现：', '期望 拒绝', '实际 通过',
    '声称 有阻塞项', '未核实 1（其中 CRITICAL/MAJOR 1）', '第 1 条', '第 3 条', 'counter.attempt', '设计依据：', '已核实、严重度为 CRITICAL/MAJOR']) {
    assert.ok(text.includes(label), label)
  }
  assert.ok(findTags(tree, 'details').some((node) => node.props.className.includes('fg-finding-basis')))
})

await check('N07：数字排序号与评审缺陷同时存在，门禁与快捷操作都显示补证据入口', async () => {
  currentView = baseView('S3', {
    revision: 42,
    instanceId: 'n07-host',
    gate: { blocked: { stage: 'S3', kind: 'review', items: ['评审发现缺少证据'] } },
  })
  for (const component of [FlowDetail, stageHint]) {
    const tree = (await render(component, {})).toJSON()
    assert.match(flat(tree), /评审发现缺少证据/)
    assert.ok(buttonByText(tree, '请评审补证据后重提'))
  }
})

await check('R4：S4 证据缺口的重提入口说「测试证据」，S3 仍说「评审」', async () => {
  currentView = baseView('S4', { revision: 43, instanceId: 'r4-host',
    gate: { blocked: { stage: 'S4', kind: 'test', items: ['AC-1 缺少 citations'] } } })
  for (const component of [FlowDetail, stageHint]) {
    const tree = (await render(component, {})).toJSON()
    assert.ok(buttonByText(tree, '请补齐测试证据后重提'))
    assert.equal(hasButton(tree, '请评审补证据后重提'), false)
  }
})

await check('快捷评审报告单列因缺少证据被丢弃的条目', async () => {
  currentView = baseView('S3', { waiting: true, waitingKind: 'gate', review: { blocking: 0, advisories: 0,
    angles: [{ id: 'correctness', name: '正确性', verdict: 'advisory', findings: [],
      rejectedFindings: [{ index: 0, severity: 'MAJOR', missing: ['counter.attempt'] }] }] } })
  const renderer = await render(stageHint, {})
  await click(buttonByText(renderer.toJSON(), '评审报告'))
  const text = flat(quickDialog(renderer))
  for (const value of ['因缺少证据被丢弃 · 1', '正确性 · 第 1 条', 'counter.attempt', '仍会拦住普通通过']) assert.ok(text.includes(value), value + ' 未出现：' + text)
  await click(buttonByText(quickDialog(renderer), '关闭'))
  assert.equal(quickDialog(renderer), null)
})

await check('S3 老快照缺证据计数也不渲染 undefined', async () => {
  currentView = baseView('S3', { review: { blocking: 0, counts: { total: 0, critical: 0, major: 0, minor: 0, blocking: 0, advisories: 0 },
    angles: [{ id: 'correctness', name: '正确性', verdict: 'pass', findings: [] }] } })
  const text = flat((await render(FlowDetail, {})).toJSON())
  assert.ok(!text.includes('undefined'))
})

await check('快捷操作在阻塞评审时可直接带风险进入测试', async () => {
  posted = []
  currentView = baseView('S3', { waiting: true, waitingKind: 'gate', review: { id: 'review-dock', blocking: 2, angles: [] } })
  const renderer = await render(stageHint, { sessionId: 'risk-dock-reload' }, false)
  const detail = await render(FlowDetail, { sessionId: 'risk-dock-reload' }, false)
  let tree = renderer.toJSON()
  assert.equal(hasButton(tree, '通过评审，进入测试'), false)
  assert.equal(hasButton(tree, '跳过评审，直接测试'), false)
  assert.equal(buttonByText(tree, '带风险进入测试').props.disabled, false)
  assert.ok(buttonByText(tree, '回到需求分析调整 scope'))
  assert.ok(flat(tree).includes('更多操作'))
  assert.equal(findTags(tree, 'input').filter((node) => node.props['aria-label'] === '接受风险原因（必填）').length, 0)
  await click(buttonByText(tree, '带风险进入测试'))
  assert.equal(posted.at(-1).payload.decision, 'accept-risk')
  assert.equal(posted.at(-1).payload.riskReason, undefined)
  assert.equal(posted.at(-1).payload.reviewId, 'review-dock')
  currentView = { ...currentView, review: { ...currentView.review, id: 'review-dock-new' },
    actions: baseView('S3', { waiting: true, review: { id: 'review-dock-new', blocking: 2 } }).actions }
  await click(buttonByText(detail.toJSON(), '刷新'))
  tree = renderer.toJSON()
  assert.equal(buttonByText(tree, '带风险进入测试').props.disabled, false)
  await click(buttonByText(tree, '带风险进入测试'))
  assert.equal(posted.at(-1).payload.riskReason, undefined)
  assert.equal(posted.at(-1).payload.reviewId, 'review-dock-new')
})

await check('接受风险阶段标识与接受原因不同于评审通过或跳过', async () => {
  const stages = stagesFor('S4')
  stages[2] = { ...stages[2], status: 'accepted_with_risk', riskAcceptance: { reason: '接受剩余并发风险' } }
  currentView = baseView('S4', { stages })
  const tree = (await render(FlowDetail, {})).toJSON()
  assert.match(flat(tree), /带风险继续/)
  assert.match(flat(tree), /接受原因：接受剩余并发风险/)
  const css = styleNodes[0].textContent
  const hidden = css.indexOf('.fg-hub-flow .fg-stage-out, .fg-hub-flow .fg-stage-status { display: none; }')
  const visible = css.search(/\.fg-hub-flow \.fg-stage\.accepted_with_risk \.fg-stage-status,\s*\.fg-hub-flow \.fg-stage\.accepted_with_advisories \.fg-stage-status \{ display: block;/)
  assert.ok(hidden >= 0 && visible > hidden, '侧栏风险阶段徽标须覆盖通用隐藏规则')
})

// ---------------------------------------------------------------------------
// 7. S4：测试报告
// ---------------------------------------------------------------------------

{
  posted = []
  currentView = baseView('S4', {
    test: {
      failed: 1,
      by: 'subagents',
      at: '2026-11-17T10:30:00Z',
      directions: [
        {
          id: 'smoke',
          name: '冒烟验证',
          points: [
            { point: '主路径可用', result: 'pass' },
            { point: '过期后返回 401', result: 'fail', detail: '返回了 500' },
          ],
        },
        { id: 'regression', name: '回归影响', points: [{ point: '旧用例不退化', result: 'uncovered' }] },
      ],
    },
    waiting: true,
    waitingKind: 'gate',
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  const text = flat(tree)

  await check('S4 按方向分组展示要点结果', () => {
    assert.ok(text.includes('冒烟验证'))
    assert.ok(text.includes('1 项失败'))
    assert.ok(text.includes('通过'))
    assert.ok(text.includes('失败'))
    assert.ok(text.includes('未覆盖'))
    assert.ok(text.includes('返回了 500'))
  })

  await check('S4 门禁给出明确例外验收 / 退回，跳过不再是免检通道', () => {
    assert.ok(buttonByText(tree, '结束流程'))
    assert.ok(buttonByText(tree, '退回开发修复'))
    assert.equal(hasButton(tree, '跳过测试门禁'), false, '有缺口时跳过和结束流程等价，留着只会点出错')
  })

  await check('S4 点例外按钮先展开缺口清单，不直接投递', async () => {
    assert.equal(posted.length, 0)
    await click(buttonByText(renderer.toJSON(), '结束流程'))
    assert.equal(posted.length, 0, '第一次点击只展开缺口，不发请求')
    const panel = renderer.toJSON()
    assert.match(flat(panel), /这些项目不会被标记为通过/)
    // 缺口要逐条列出来：只有数字，用户没法判断自己接受的是什么。
    assert.match(flat(panel), /未通过的测试要点（2 个）/)
    assert.match(flat(panel), /冒烟验证 · 过期后返回 401（失败）/)
    assert.match(flat(panel), /回归影响 · 旧用例不退化（未覆盖）/)
    const confirmBtn = buttonByText(panel, '确认结束流程')
    assert.equal(confirmBtn.props.disabled, false, '看完清单点确认就能结束，不再要用户打字')
    // 退回修复的说明框还在，这里只断言不再有「接受原因」这种必填项。
    assert.equal(findTags(panel, 'textarea').filter((node) => String(node.props['aria-label'] ?? '').includes('接受原因')).length, 0, '缺口确认区不应再有必填说明输入框')
  })

  await check('S4 确认缺口后提交带缺口结项，不附带说明', async () => {
    await click(buttonByText(renderer.toJSON(), '确认结束流程'))
    const last = posted[posted.length - 1]
    assert.equal(last.action, 'gate')
    assert.equal(last.payload.decision, 'pass')
    assert.equal(last.payload.acceptUncovered, true)
    assert.equal(last.payload.acceptanceNote, undefined)
  })
}

// ---------------------------------------------------------------------------
// 8. 台账、等待态、设置面板
// ---------------------------------------------------------------------------

{
  currentView = baseView('S2', {
    skippedCount: 1,
    stages: stagesFor('S2').map((stage) => (stage.id === 'S1' ? { ...stage, status: 'skipped_by_user', skipped: true } : stage)),
    waiting: false,
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  const text = flat(tree)

  await check('顶部台账显示跳过计数', () => {
    assert.ok(text.includes('本流程有 1 个阶段被跳过'))
  })

  await check('被跳过的阶段在导航条里显示已跳过', () => {
    assert.ok(text.includes('已跳过'))
  })

  await check('门禁未就绪时按钮不可点并给出说明', () => {
    const node = buttonByText(tree, '完成开发')
    assert.equal(node.props.disabled, true)
    assert.ok(text.includes('等待 Agent 提交本阶段结果。'))
  })
}

{
  posted = []
  currentView = baseView('S1', { preset: 'fast' })
  const renderer = await render(FlowDetail, {})
  const text = flat(renderer.toJSON())
  await check('侧栏不再直接摆升档按钮', () => {
    assert.ok(text.includes('阶段设置'))
    assert.ok(!text.includes('升档到大需求严格执行'), '升档按钮应该收进弹窗')
  })

  await check('S1 弹窗默认落在执行档位，可升档', async () => {
    const tree = await openSettings(renderer)
    assert.ok(flat(tree).includes('升档到大需求严格执行'))
    await click(buttonByText(renderer.toJSON(), '升档到大需求严格执行'))
    const last = posted[posted.length - 1]
    assert.equal(last.action, 'preset')
    assert.equal(last.payload.preset, 'strict')
    // 收尾关掉弹窗：残留实例会共享 document.body 的滚动锁，影响后续断言。
    await click(buttonByText(renderer.toJSON(), '关闭'))
  })
}

await check('采用工作区规则需二次确认，并提交当次确认所绑定的流程、阶段、轮次和版本', async () => {
  posted = []
  const adoption = { flowId: 'flow-1', stage: 'S2', round: 2, revision: hubRevision(2) }
  currentView = baseView('S2', { ruleConfig: { revision: hubRevision(1), adoption } })
  const renderer = await render(FlowDetail, {})
  try {
    await openSettings(renderer)
    await click(buttonByText(renderer.toJSON(), '采用工作区的新版本'))
    assert.equal(posted.length, 0)
    assert.match(flat(renderer.toJSON()), /将重开需求分析/)
    await click(buttonByText(renderer.toJSON(), '确认采用并重开'))
    assert.equal(posted.length, 1)
    assert.equal(posted[0].action, 'adoptWorkspaceConfig')
    assert.deepEqual(posted[0].payload, adoption)
  } finally {
    await act(async () => { renderer.unmount() })
  }
})

{
  posted = []
  currentView = baseView('S2')
  const renderer = await render(FlowDetail, {})
  const text = flat(renderer.toJSON())
  await check('侧栏退化为统计摘要与打开按钮', () => {
    assert.ok(text.includes('阶段设置'))
    assert.ok(text.includes('评审角度 1/3'))
    assert.ok(text.includes('测试方向 1/2'))
    assert.ok(text.includes('开发规则 2/3'))
    const triggerButton = buttonByText(renderer.toJSON(), '配置角度与规则')
    assert.equal(triggerButton.props['aria-expanded'], false, '未打开时扩展状态为 false')
    assert.ok(!text.includes('追加自定义开发规则'), '侧栏不该再堆叠追加入口')
    assert.ok(!text.includes('与既有代码风格一致'), '侧栏不该再列全部规则')
  })

  const modalTree = await openSettings(renderer)

  await check('弹窗带 dialog 语义，S2 默认落在开发规则组', () => {
    const dialog = nodeByRole(renderer.toJSON(), 'dialog')
    assert.ok(dialog, '必须有 dialog 卡片')
    assert.equal(dialog.props['aria-modal'], 'true')
    assert.match(dialog.props['aria-labelledby'], /^fg-settings-title/)
    assert.equal(dialog.props.tabIndex, -1)
    assert.equal(buttonByText(renderer.toJSON(), '配置角度与规则').props['aria-expanded'], true)
    const paneText = flat(modalTree)
    assert.ok(paneText.includes('开发规则'))
    assert.ok(paneText.includes('与既有代码风格一致'))
    assert.ok(paneText.includes('追加自定义开发规则'))
    assert.equal(hasButton(modalTree, '追加自定义角度'), false, '默认组之外的入口不该渲染')
  })

  await check('打开弹窗时锁背景滚动', () => {
    assert.equal(globalThis.document.body.style.overflow, 'hidden')
  })

  await check('切换分组只渲染当前组', async () => {
    const anglesTree = await switchGroup(renderer, '评审角度')
    assert.ok(hasButton(anglesTree, '追加自定义角度'))
    assert.equal(hasButton(anglesTree, '追加自定义开发规则'), false)
    const backTree = await switchGroup(renderer, '开发规则')
    assert.ok(hasButton(backTree, '追加自定义开发规则'))
    assert.equal(hasButton(backTree, '追加自定义角度'), false)
  })

  await check('列表自己滚动，追加入口不在滚动区里', () => {
    const list = nodeByClass(renderer.toJSON(), 'fg-modal-list')
    assert.ok(list, '弹窗列表应有独立滚动容器')
    assert.equal(hasButton(list, '追加自定义开发规则'), false, '追加入口不能被滚走')
  })

  await check('Tab 在弹窗内首尾循环，不跑到背景', () => {
    const dialog = nodeByRole(renderer.toJSON(), 'dialog')
    assert.equal(typeof dialog.props.onKeyDown, 'function', '弹窗应拦截 Tab')
    const a = { focus() { a.focused = true } }
    const b = { focus() { b.focused = true } }
    const off = { disabled: true, focus() { off.focused = true } }
    const card = { querySelectorAll: () => [a, off, b] }
    let prevented = 0
    const tabEvent = (target, shiftKey) => ({
      key: 'Tab',
      shiftKey,
      target,
      currentTarget: card,
      preventDefault() { prevented += 1 },
    })
    dialog.props.onKeyDown(tabEvent(b, false))
    assert.equal(a.focused, true, '末位 Tab 应回绕到首位')
    dialog.props.onKeyDown(tabEvent(a, true))
    assert.equal(b.focused, true, '首位 Shift+Tab 应回绕到末位')
    prevented = 0
    dialog.props.onKeyDown(tabEvent(card, false))
    assert.equal(prevented, 0, '卡片自身出发的 Tab 交给浏览器')
    assert.equal(off.focused, undefined, 'disabled 元素不该被当成回绕目标')
  })

  await check('零个可聚焦项时Tab与Shift+Tab留在dialog且阻止默认跳出', () => {
    const dialog = nodeByRole(renderer.toJSON(), 'dialog')
    const disabled = { disabled: true, focus() { assert.fail('不能聚焦已禁用控件') } }
    const card = { focused: 0, querySelectorAll: () => [disabled], focus() { this.focused += 1 } }
    let prevented = 0
    for (const shiftKey of [false, true]) {
      dialog.props.onKeyDown({ key: 'Tab', target: card, currentTarget: card, shiftKey, preventDefault() { prevented += 1 } })
    }
    assert.equal(prevented, 2)
    assert.equal(card.focused, 2, '两个方向都将焦点保留在dialog自身')
  })

  await check('唯一可聚焦项时正反Tab均回到唯一项，从dialog出发同样受约束', () => {
    const dialog = nodeByRole(renderer.toJSON(), 'dialog')
    const disabled = { disabled: true, focus() { assert.fail('不能聚焦已禁用控件') } }
    const only = { focused: 0, focus() { this.focused += 1 } }
    const card = { querySelectorAll: () => [disabled, only], focus() { assert.fail('有可用项时应聚焦该项') } }
    let prevented = 0
    for (const target of [only, card]) for (const shiftKey of [false, true]) {
      dialog.props.onKeyDown({ key: 'Tab', target, currentTarget: card, shiftKey, preventDefault() { prevented += 1 } })
    }
    assert.equal(prevented, 4)
    assert.equal(only.focused, 4)
  })

  await check('窄屏下弹窗分组导航改横向、卡片占满高度', () => {
    const css = styleNodes[0].textContent
    const at = css.indexOf('@media (max-width: 720px)')
    assert.ok(at >= 0, '弹窗应按视口宽度响应，而非宿主侧栏宽度')
    const block = css.slice(at, css.indexOf('@container flowgate (max-width: 480px)', at))
    assert.ok(/\.fg-modal-nav \{[^}]*flex-direction: row/.test(block), '窄屏分组导航应横排')
    assert.ok(/\.fg-modal-body \{[^}]*grid-template-columns: minmax\(0, 1fr\)/.test(block), '窄屏应改成单列')
  })

  await check('勾选开发规则会提交 toggleRule', async () => {
    const target = checkboxNodes(renderer.toJSON()).find((node) => node.props['aria-label'] === '与既有代码风格一致')
    assert.ok(target, '找不到开发规则的勾选框')
    assert.equal(target.props.checked, false)
    await act(async () => {
      target.props.onChange({ target: { checked: true } })
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    const last = posted[posted.length - 1]
    assert.equal(last.action, 'toggleRule')
    assert.equal(last.payload.id, 'match-style')
    assert.equal(last.payload.enabled, true)
  })

  await check('追加自定义规则后留在当前组且表单收起', async () => {
    await click(buttonByText(renderer.toJSON(), '追加自定义开发规则'))
    const input = inputByPlaceholder(renderer.toJSON(), '规则名称')
    assert.ok(input, '追加表单应出现在列表上方')
    await act(async () => {
      input.props.onChange({ target: { value: '禁止新增第三方依赖' } })
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    await click(buttonByText(renderer.toJSON(), '追加'))
    const last = posted[posted.length - 1]
    assert.equal(last.action, 'addRule')
    assert.equal(last.payload.name, '禁止新增第三方依赖')
    assert.deepEqual(last.payload.points, [])
    const after = renderer.toJSON()
    assert.ok(hasButton(after, '追加自定义开发规则'), '提交后仍停在开发规则组')
    assert.equal(inputByPlaceholder(after, '规则名称'), null, '提交后表单收起')
  })

  await check('Esc 关闭弹窗并释放背景滚动', async () => {
    await act(async () => {
      pressEscape()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    assert.equal(nodeByRole(renderer.toJSON(), 'dialog'), null)
    assert.equal(globalThis.document.body.style.overflow, '')
  })

  await check('点遮罩关闭弹窗，点卡片内部不关闭', async () => {
    await openSettings(renderer)
    const overlay = nodeByClass(renderer.toJSON(), 'fg-modal')
    const card = nodeByRole(renderer.toJSON(), 'dialog')
    await act(async () => {
      overlay.props.onClick({ target: card, currentTarget: overlay })
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    assert.ok(nodeByRole(renderer.toJSON(), 'dialog'), '点卡片内部不该关闭')
    await act(async () => {
      overlay.props.onClick({ target: overlay, currentTarget: overlay })
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    assert.equal(nodeByRole(renderer.toJSON(), 'dialog'), null)
  })

  await check('关闭按钮关闭弹窗，重开后表单为空', async () => {
    await openSettings(renderer)
    await click(buttonByText(renderer.toJSON(), '关闭'))
    assert.equal(nodeByRole(renderer.toJSON(), 'dialog'), null)
    const reopened = await openSettings(renderer)
    assert.equal(inputByPlaceholder(reopened, '规则名称'), null)
    assert.ok(hasButton(reopened, '追加自定义开发规则'))
  })
}

{
  posted = []
  currentView = baseView('S3', { waiting: true, waitingKind: 'gate' })
  const renderer = await render(FlowDetail, {})
  // S3 默认落在评审角度组：弹窗一开就是这组勾选框。
  const boxes = checkboxNodes(await openSettings(renderer))
  await check('勾选评审角度会提交 toggleAngle', async () => {
    assert.ok(boxes.length >= 3, '应至少有三个角度勾选框，实际 ' + boxes.length)
    const target = boxes.find((node) => node.props.checked === false)
    await act(async () => {
      target.props.onChange({ target: { checked: true } })
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    const last = posted[posted.length - 1]
    assert.equal(last.action, 'toggleAngle')
    assert.equal(last.payload.enabled, true)
  })
}

await check('点「修改需求」后回到追问流程并说明下一步', async () => {
  currentView = baseView('S1', { doc: { html: null, revisedAt: '2026-11-17T10:00:00Z' } })
  const tree = await render(FlowDetail, {})
  const text = flat(tree.toJSON())
  assert.ok(text.includes('你点了「修改需求」'))
})

await check('点「修改需求」先展开意见输入框，不直接提交', async () => {
  currentView = baseView('S1', { doc: { html: '<p>需求</p>', pending: true } })
  posted = []
  const renderer = await render(FlowDetail, {})
  try {
    assert.equal(posted.length, 0)
    await click(buttonByText(renderer.toJSON(), '修改需求'))
    assert.equal(posted.length, 0, '点开输入框不能直接提交')
    const area = fieldByAria(renderer.toJSON(), '修改意见')
    assert.ok(area, '必须出现修改意见输入框')
    assert.equal(area.props.rows, 3)
    assert.equal(area.props.maxLength, 2000, '输入框要按宿主的 2000 字上限收口')
    assert.ok(flat(renderer.toJSON()).includes('要改哪里？'))
    assert.equal(buttonByText(renderer.toJSON(), '修改需求').props['aria-expanded'], true)
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('修改意见为空时不提交，填写后原样交给宿主', async () => {
  currentView = baseView('S1', { doc: { html: '<p>需求</p>', pending: true } })
  posted = []
  const renderer = await render(FlowDetail, {})
  try {
    await click(buttonByText(renderer.toJSON(), '修改需求'))
    await click(buttonByText(renderer.toJSON(), '提交修改意见'))
    assert.equal(posted.length, 0, '空意见不能提交')
    assert.ok(flat(renderer.toJSON()).includes('请先写清楚要改什么'))
    const note = '  把 AC-2 的测量方式写清楚，并补上失败分支  '
    await changeValue(fieldByAria(renderer.toJSON(), '修改意见'), note)
    await click(buttonByText(renderer.toJSON(), '提交修改意见'))
    const call = posted.find((item) => item.action === 'doc')
    assert.ok(call, '必须提交 doc 动作')
    assert.deepEqual(call.payload, { decision: 'revise', revisionNote: note.trim() })
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('R7 三段复述按节摆开，被驳回的那节留下记号', async () => {
  const parts = {
    doing: '把会话过期判定改成服务端时间',
    not_doing: '不引入新的会话表',
    done_when: '过期请求返回 401',
  }
  currentView = baseView('S1', {
    doc: { html: '<p>需求</p>', pending: true, restatement: '这次要做什么：把会话过期判定改成服务端时间', restatementParts: parts, revisionTargets: ['not_doing'] },
  })
  const renderer = await render(FlowDetail, {})
  try {
    const tree = renderer.toJSON()
    const text = flat(tree)
    // 三节都要摆出来：用户核对的是范围边界与验收口径，缺一节就少一个能核对的点。
    assert.ok(text.includes('这次要做什么'))
    assert.ok(text.includes('明确不做什么'))
    assert.ok(text.includes('怎么算做完'))
    assert.ok(text.includes(parts.doing))
    assert.ok(text.includes(parts.not_doing))
    assert.ok(text.includes(parts.done_when))
    // 被驳回的那节必须留记号，否则用户看不出自己上次点了哪一段。
    assert.equal(text.split('你上次对这一节提了修改意见').length - 1, 1, '只有被驳回的那节留记号')
    for (const label of ['这次要做什么', '明确不做什么', '怎么算做完']) {
      assert.ok(buttonByText(tree, '「' + label + '」这一段不同意'), label + ' 要有自己的入口')
    }
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('R7 点某一节不同意：标题点名那节，提交时带上节名', async () => {
  const parts = {
    doing: '把会话过期判定改成服务端时间',
    not_doing: '不引入新的会话表',
    done_when: '过期请求返回 401',
  }
  currentView = baseView('S1', { doc: { html: '<p>需求</p>', pending: true, restatementParts: parts } })
  posted = []
  const renderer = await render(FlowDetail, {})
  try {
    await click(buttonByText(renderer.toJSON(), '「明确不做什么」这一段不同意'))
    assert.ok(flat(renderer.toJSON()).includes('「明确不做什么」要改成什么？'), '标题要点名是哪一节')
    const note = '  不引入新的会话表，也不改现有表结构  '
    await changeValue(fieldByAria(renderer.toJSON(), '修改意见'), note)
    await click(buttonByText(renderer.toJSON(), '提交修改意见'))
    const call = posted.find((item) => item.action === 'doc')
    assert.ok(call, '必须提交 doc 动作')
    assert.deepEqual(call.payload, { decision: 'revise', revisionNote: note.trim(), revisionTargets: ['not_doing'] })
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('修改意见超过 2000 字时先拦下来，不提交也不静默截断', async () => {
  currentView = baseView('S1', { doc: { html: '<p>需求</p>', pending: true } })
  posted = []
  const renderer = await render(FlowDetail, {})
  try {
    await click(buttonByText(renderer.toJSON(), '修改需求'))
    await changeValue(fieldByAria(renderer.toJSON(), '修改意见'), '改'.repeat(2001))
    await click(buttonByText(renderer.toJSON(), '提交修改意见'))
    assert.equal(posted.length, 0, '超长意见不能提交')
    assert.ok(flat(renderer.toJSON()).includes('最多 2000 字'), '要明确告诉用户上限')
  } finally { await act(async () => { renderer.unmount() }) }
})

// 写权限不再由用户勾选：测试方向只决定验证什么，能执行什么由 S1 批准的 scope 清单决定。
{
  posted = []
  currentView = baseView('S4', {
    directions: [{ id: 'mig', name: '迁移回滚', points: ['回滚可恢复'] }],
    directionCatalog: [{ id: 'mig', name: '迁移回滚', points: ['回滚可恢复'] }],
  })
  const renderer = await render(FlowDetail, {})
  const modalTree = await openSettings(renderer)
  const text = flat(modalTree)
  await check('测试方向面板不再出现写权限声明与授权', () => {
    assert.equal(text.includes('授权执行变更性命令'), false, '用户不再为方向勾选命令授权')
    assert.equal(text.includes('声明该方向需要写权限'), false, '方向不再有写权限这个概念')
    assert.equal(text.includes('本次流程已声明写权限'), false)
    assert.ok(text.includes('不决定能执行什么'), '要说清能执行什么由 scope 清单决定')
  })
}


{
  // 宿主新增的只读工具（实机是刷新入口）默认被拒，界面上必须有个声明出口，
  // 否则 Agent 只能记一条「未覆盖」，用户也看不出该去哪儿改。
  posted = []
  currentView = baseView('S1', { toolAllowlist: ['unlag_refresh'] })
  const renderer = await render(FlowDetail, {})
  await openSettings(renderer)
  const tree = await switchGroup(renderer, '只读豁免')
  const text = flat(tree)
  await check('只读豁免面板列出已声明工具并说明边界', () => {
    assert.ok(text.includes('额外只读工具'))
    assert.ok(text.includes('写工具、shell 与流程自身的状态工具不能靠这里豁免'))
    const area = nodeByTag(tree, 'textarea')
    assert.ok(area, '必须有输入框')
    assert.equal(area.props.value, 'unlag_refresh')
  })
  await check('保存豁免名单提交 setToolAllowlist 并去掉空行', async () => {
    const area = nodeByTag(tree, 'textarea')
    await act(async () => {
      area.props.onChange({ target: { value: 'unlag_refresh\n\n  ops_extra  ' } })
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    await click(buttonByText(renderer.toJSON(), '保存豁免名单'))
    await settle()
    const call = posted.find((item) => item.action === 'setToolAllowlist')
    assert.ok(call, '必须提交 setToolAllowlist')
    assert.deepEqual(call.payload.tools, ['unlag_refresh', 'ops_extra'])
  })
}

{
  // G67：本流程被默认拒绝拦下过的工具必须主动列出来。用户看不到「有东西被拦过」，
  // Agent 就只能一遍遍重试，或者在报告里记一条未覆盖。
  posted = []
  currentView = baseView('S2', {
    toolAllowlist: [],
    toolDenials: [
      { name: 'mystery_inspect_tool', stage: 'S2', count: 3, firstAt: '2026-12-03T00:00:00.000Z', lastAt: '2026-12-03T00:01:00.000Z', allowlisted: false, reason: '它只读目录，不写盘' },
      { name: 'mystery_write_tool', stage: 'S2', count: 1, allowlisted: false, decision: 'deny', decisionReason: '它会写盘' },
      { name: 'mystery_refresh_tool', stage: 'S1', count: 1, allowlisted: true, decision: 'allow' },
    ],
    toolAllowRequests: [{ name: 'mystery_inspect_tool', reason: '它只读目录，不写盘', stage: 'S2', at: '2026-12-03T00:01:00.000Z', by: 'agent' }],
  })
  const renderer = await render(FlowDetail, {})
  await openSettings(renderer)
  const tree = await switchGroup(renderer, '只读豁免')
  const text = flat(tree)
  await check('G67 只读豁免面板列出被默认拒绝的工具与次数', () => {
    assert.ok(text.includes('本流程被默认拒绝拦下过 3 个工具'), '要说出有几个工具被拦过')
    assert.ok(text.includes('mystery_inspect_tool'))
    assert.ok(text.includes('被拦 3 次'))
    assert.ok(text.includes('待决定'))
    assert.ok(text.includes('Agent 的理由：它只读目录，不写盘'), 'Agent 的表态要摆在用户面前')
  })
  await check('G67 已决定的工具显示决定结果，不再出现放行按钮', async () => {
    assert.ok(text.includes('已维持拒绝'))
    assert.ok(text.includes('上次的决定理由：它会写盘'))
    assert.ok(text.includes('已放行'))
    const labels = buttons(tree).map((node) => flat(node))
    assert.equal(labels.filter((label) => label === '放行').length, 1, '只有待决定的那条才有放行按钮')
    assert.equal(labels.includes('维持拒绝'), true)
  })
  await check('G67 点「放行」提交 decideToolAllowlist，带上工具名与 allow', async () => {
    await click(buttonByText(renderer.toJSON(), '放行'))
    await settle()
    const call = posted.find((item) => item.action === 'decideToolAllowlist')
    assert.ok(call, '必须提交 decideToolAllowlist')
    assert.deepEqual(call.payload, { name: 'mystery_inspect_tool', choice: 'allow' })
  })
}


// ---------------------------------------------------------------------------
// 8.5 D4：scope 外的评审发现要给出「得回 S1」的指引
// ---------------------------------------------------------------------------

{
  currentView = baseView('S3', {
    review: {
      angles: [{ id: 'security', name: '安全', verdict: 'blocking', findings: [
        { file: 'src/config/secrets.ts', line: 7, severity: 'CRITICAL', summary: '密钥硬编码' },
      ] }],
      blocking: 1,
      at: '2026-11-17T09:20:00Z',
    },
    reviewOutsideScope: [{ file: 'src/config/secrets.ts', severity: 'CRITICAL', angle: '安全' }],
  })
  const renderer = await render(FlowDetail, {})
  const text = flat(renderer.toJSON())
  await check('D4 评审卡片提示 scope 外发现需要回 S1 调 scope', () => {
    assert.ok(text.includes('1 条发现落在冻结 scope 之外'))
    assert.ok(text.includes('src/config/secrets.ts'))
    assert.ok(text.includes('要先回到需求分析阶段更新 scope.json 并重新批准'))
  })
}

{
  currentView = baseView('S3', {
    review: {
      angles: [{ id: 'correctness', name: '正确性', verdict: 'advisory', findings: [
        { file: 'src/auth/session.ts', line: 12, severity: 'MINOR', summary: '缺少注释' },
      ] }],
      blocking: 0,
      at: '2026-11-17T09:20:00Z',
    },
    reviewOutsideScope: [],
  })
  const renderer = await render(FlowDetail, {})
  const text = flat(renderer.toJSON())
  await check('D4 没有 scope 外发现时不显示回 S1 提示', () => {
    assert.ok(!text.includes('落在冻结 scope 之外'))
  })
}

{
  currentView = baseView('S3', {
    waiting: true,
    waitingKind: 'gate',
    review: {
      angles: [{ id: 'security', name: '安全', verdict: 'blocking', findings: [
        { file: 'src/config/secrets.ts', line: 7, severity: 'CRITICAL', summary: '密钥硬编码' },
      ] }],
      blocking: 1,
      at: '2026-11-17T09:20:00Z',
    },
    reviewOutsideScope: [{ file: 'src/config/secrets.ts', severity: 'CRITICAL', angle: '安全' }],
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  const back = buttonByText(tree, '回到需求分析调整 scope')
  await check('D4 有 scope 外发现时 S3 门禁出现回 S1 的按钮', () => {
    assert.ok(back, '没找到「回到需求分析调整 scope」按钮')
    assert.ok(flat(tree).includes('退回开发修复也改不到它们'))
  })
  posted = []
  await click(back)
  await check('D4 点回 S1 只是二次确认，不会立刻退回', () => {
    assert.equal(posted.length, 0, '一按就退回等于把已批准的 scope 一键清空')
    const text = flat(renderer.toJSON())
    assert.ok(text.includes('确认退回需求分析'), '要点第二次才真的退回：' + text)
    assert.ok(text.includes('清空已批准的 scope 和需求文档'), '确认文案必须念出后果：' + text)
  })
  await click(buttonByText(renderer.toJSON(), '确认退回需求分析'))
  await check('D4 确认后发出 gate/back 且 to=S1', () => {
    assert.equal(posted.length, 1, '只能提交一次')
    assert.equal(posted[0].action, 'gate')
    assert.equal(posted[0].payload.decision, 'back')
    assert.equal(posted[0].payload.to, 'S1')
  })
}

{
  currentView = baseView('S3', {
    waiting: true,
    waitingKind: 'gate',
    review: {
      angles: [{ id: 'correctness', name: '正确性', verdict: 'advisory', findings: [], }],
      blocking: 0,
      at: '2026-11-17T09:20:00Z',
    },
    reviewOutsideScope: [],
  })
  const renderer = await render(FlowDetail, {})
  await check('即使没有 scope 外发现 S3 也保留回 S1 调整入口', () => {
    assert.ok(buttonByText(renderer.toJSON(), '回到需求分析调整 scope'))
  })
}

// ---------------------------------------------------------------------------
// 8.6 放弃流程：门禁面板底部必须有出口，而且要点两次才真的放弃
// ---------------------------------------------------------------------------

{
  posted = []
  currentView = baseView('S2', { waiting: true, waitingKind: 'gate' })
  const renderer = await render(FlowDetail, {})
  await check('门禁面板底部有「放弃这次流程」入口', () => {
    assert.ok(flat(renderer.toJSON()).includes('放弃这次流程'))
  })
  await click(buttonByText(renderer.toJSON(), '放弃这次流程'))
  await check('点一次只是二次确认，不会立刻放弃', () => {
    assert.equal(posted.length, 0, '一按就发 cancel 请求等于没有防手滑')
    const text = flat(renderer.toJSON())
    assert.ok(text.includes('确认放弃'))
    assert.ok(text.includes('都会作废'))
  })
  await click(buttonByText(renderer.toJSON(), '再想想'))
  await check('「再想想」收起确认，同样不发请求', () => {
    assert.equal(posted.length, 0)
    assert.ok(flat(renderer.toJSON()).includes('放弃这次流程'))
  })
  await click(buttonByText(renderer.toJSON(), '放弃这次流程'))
  await click(buttonByText(renderer.toJSON(), '确认放弃'))
  await check('确认放弃发出 cancel 动作并带上原因', () => {
    assert.equal(posted.length, 1, '只能提交一次')
    assert.equal(posted[0].action, 'cancel')
    assert.ok(posted[0].payload.reason.length > 0)
  })
}

{
  // 没有挂起门禁时也要能放弃：用户卡在 S1 想换个需求是常见情形。
  currentView = baseView('S1', { waiting: false })
  const renderer = await render(FlowDetail, {})
  await check('没有挂起门禁时也能放弃流程', () => {
    assert.ok(flat(renderer.toJSON()).includes('放弃这次流程'))
  })
}

{
  currentView = baseView('S2', {
    finished: true,
    cancelled: true,
    cancelledAt: '2026-11-17T10:30:00Z',
    cancelReason: '这个需求先不做了',
  })
  const renderer = await render(FlowDetail, {})
  const text = flat(renderer.toJSON())
  await check('已放弃的流程显示放弃标记与原因', () => {
    assert.ok(text.includes('流程已放弃'))
    assert.ok(text.includes('这个需求先不做了'))
    assert.ok(text.includes('scope 已解冻'))
  })
  await check('已放弃后不再显示放弃入口', () => {
    assert.ok(!text.includes('放弃这次流程'))
  })
}

{
  currentView = baseView('S4', { finished: true })
  const renderer = await render(FlowDetail, {})
  const text = flat(renderer.toJSON())
  await check('已结束时工作台仍然能开始新流程', () => {
    assert.ok(text.includes('这次流程已结束'))
    assert.ok(text.includes('开始一次新流程'))
    assert.ok(text.includes('开始需求分析'))
  })
}

{
  currentView = baseView('S2', { finished: true, cancelled: true, cancelReason: '先不做了' })
  const renderer = await render(FlowDetail, {})
  await check('已放弃时工作台也能开始新流程', () => {
    const text = flat(renderer.toJSON())
    assert.ok(text.includes('这次流程已放弃'))
    assert.ok(text.includes('开始一次新流程'))
  })
}


// ---------------------------------------------------------------------------
// 实时进度：用户提交需求后要能在工作台里看到「正在做什么」和推进到哪。
// ---------------------------------------------------------------------------

{
  currentView = baseView('S1', {
    progress: { percent: 43, stageIndex: 0, label: '需求分析' },
    activity: { tool: 'read', text: '读取文件：src/auth/session.ts', elapsedMs: 2000 },
    elapsedMs: 65000,
  })
  const renderer = await render(FlowDetail, {})
  const text = flat(renderer.toJSON())
  await check('工作台顶部显示阶段进度、正在做什么与已用时间', () => {
    assert.ok(text.includes('S1 需求分析 · 正在读取文件：src/auth/session.ts'), text)
    assert.ok(text.includes('43%'))
    assert.ok(text.includes('已用 1 分 5 秒'))
  })
}

{
  currentView = baseView('S2', {
    waiting: true,
    waitingKind: 'gate',
    progress: { percent: 50, stageIndex: 1, label: '开发' },
    elapsedMs: 125000,
  })
  const renderer = await render(FlowDetail, {})
  const text = flat(renderer.toJSON())
  await check('门禁等待时进度条说明在等你，不假装 Agent 还在跑', () => {
    assert.ok(text.includes('S2 开发 · 门禁等你确认'), text)
    const dots = findTags(renderer.toJSON(), 'span').filter((node) => node.props?.className === 'fg-live-dot')
    assert.equal(dots.length, 0)
  })
}

{
  currentView = baseView('S4', {
    finished: true,
    progress: { percent: 100, stageIndex: 3, label: '测试' },
    elapsedMs: 600000,
  })
  const renderer = await render(FlowDetail, {})
  const text = flat(renderer.toJSON())
  await check('流程结束后收起进度条，结果页不再被占一行', () => {
    assert.ok(!text.includes('已用'))
    assert.ok(!text.includes('等待 Agent 下一步'))
  })
}

{
  // 旧宿主不给 progress 时也不能崩：这条条是纯增量字段。
  currentView = baseView('S1')
  const renderer = await render(FlowDetail, {})
  await check('宿主没给进度字段时进度条不出现，布局也不塌', () => {
    assert.ok(!flat(renderer.toJSON()).includes('等待 Agent 下一步'))
  })
}
// ---------------------------------------------------------------------------
// 左侧栏全局面板：面板不属于任何会话，只读盘上快照
// ---------------------------------------------------------------------------

const HubPanel = componentOf('main')
const useWorkspacesOf = (items) => (selector) => selector({ items })

/** 面板的宿主动作替身：挑目录、登记工作区、跳会话。 */
const hubActionsWith = (overrides = {}) => ({
  pickDirectory: async () => null,
  createWorkspace: async (path) => ({ workspaceId: 'w-new', path }),
  openSession: () => {},
  ...overrides,
})

const alphaMember = {
  id: hubId('alpha-member'),
  path: 'D:/repo/alpha',
  name: 'alpha',
  addedAt: '2026-11-18T08:00:00Z',
  missing: false,
  activeCount: 1,
  waitingCount: 1,
  flowCount: 2,
  updatedAt: '2026-11-18T08:00:00Z',
  rules: { configured: true, ids: ['scope-only', 'no-debug-leftovers'], customCount: 1 },
  flows: [
    { id: 'f1', sessionId: 'sess-alpha-1', title: '会话过期检测', brief: '细节…', preset: 'fast', stage: 'S2', stageLabel: '开发', finished: false, cancelled: false, waiting: true, waitingKind: 'gate', skippedCount: 0, percent: 45, createdAt: '…', updatedAt: '…' },
    { id: 'f2', sessionId: 'sess-alpha-2', title: '导出报表', brief: '', preset: 'strict', stage: 'S4', stageLabel: '测试', finished: true, cancelled: false, waiting: false, waitingKind: null, skippedCount: 1, percent: 100, createdAt: '…', updatedAt: '…' },
  ],
}

const idleAlphaMember = {
  ...alphaMember, activeCount: 0, waitingCount: 0,
  flows: alphaMember.flows.map((flow) => ({ ...flow, finished: true, waiting: false, waitingKind: null })),
}

const resetHub = (members = []) => {
  // 页面记忆是跨挂载的状态：每个用例都从「没有记忆」开始，免得互相干扰。
  memoryStore.clear()
  currentMembers = members
  currentHubRevision = 1
  addResult = null
  listCalls.length = 0
  addCalls.length = 0
  removeCalls.length = 0
  flowCalls.length = 0
  ruleCalls.length = 0
  flowsById.clear()
  rulesById.clear()
  flowHandler = null
  ruleHandler = null
  prepareHandler = null
  prepareCalls.length = 0
  prepareSignals.length = 0
}

{
  // 用户没添加过任何工作区：工作台必须是空的，不能把宿主的工作区摊出来。
  resetHub([])
  const renderer = await render(HubPanel, {
    useHubWorkspaces: useWorkspacesOf([{ workspaceId: 'w1', path: 'D:/repo/alpha', title: 'alpha' }]),
    hubActions: hubActionsWith(),
  })
  const text = flat(renderer.toJSON())
  await check('名单为空时工作台是空的，不把宿主工作区摊出来', () => {
    assert.ok(text.includes('添加第一个工作区，集中查看需求、进度与待办。'), text)
    assert.ok(!text.includes('D:/repo/alpha'), '没添加过的工作区不该出现在工作台里')
    assert.equal(listCalls.length, 1, '只读一次名单，不读任何工作区目录')
    assert.equal(addCalls.length, 0)
  })
  await check('空名单给出两个添加入口', () => {
    assert.ok(hasButton(renderer.toJSON(), '添加目录…'))
    assert.ok(hasButton(renderer.toJSON(), '添加工作区'))
  })
}

{
  // 添加工作区：候选只来自宿主里还没加进名单的那些。
  resetHub([])
  addResult = alphaMember
  const importedCustom = { id: 'imported-custom', name: '导入的自定义规则', points: ['确认导入内容'] }
  rulesById.set(alphaMember.id, { ...alphaMember.rules, custom: [importedCustom], catalog: baseView('S2').ruleCatalog.concat([importedCustom]) })
  const renderer = await render(HubPanel, {
    useHubWorkspaces: useWorkspacesOf([{ workspaceId: 'w1', path: 'D:/repo/alpha', title: 'alpha' }]),
    hubActions: hubActionsWith(),
  })
  await click(buttonByText(renderer.toJSON(), '添加工作区'))
  await check('「添加工作区」列出的是宿主里还没添加过的', () => {
    assert.ok(flat(renderer.toJSON()).includes('D:/repo/alpha'))
  })
  await click(buttonByText(renderer.toJSON(), 'D:/repo/alpha'))
  await check('选中的工作区会被登记进名单', () => {
    assert.deepEqual(addCalls[0], { path: 'D:/repo/alpha', revision: hubRevision(1) })
  })
  const text = flat(renderer.toJSON())
  await check('添加后顺手导入任务与规则', () => {
    assert.ok(text.includes('导入 2 条任务'), text)
    assert.ok(text.includes('2 条规则'), text)
    assert.ok(text.includes('含自定义 1 条'), text)
  })
  await check('详情列出这个工作区的任务', () => {
    assert.ok(text.includes('会话过期检测'))
    assert.ok(text.includes('导出报表'))
    assert.ok(text.includes('等你确认'))
    assert.ok(text.includes('进行中 1 条'))
    assert.ok(text.includes('其中 1 条在等你确认'))
  })
  await check('规则摘要常驻，配置路径仅放在 title 中', () => {
    assert.ok(text.includes('工作区默认 · 2 条'), text)
    assert.ok(!text.includes('.dsh-flowgate/config.json'), '配置路径不应挤占常驻内容')
    const card = nodeByClass(renderer.toJSON(), 'fg-hub-section fg-workspace-card fg-workspace-rules')
    assert.ok(card)
    assert.ok(hasButton(card, '编辑规则'))
    assert.ok(flat(card).includes('S1 · 需求分析'))
    assert.ok(flat(card).includes('S4 · 测试方向'))
    assert.ok(flat(card).includes('内置默认'))
  })
  await check('有当前流程时主区提供继续入口，不展示新建表单，记录默认收起', () => {
    const primary = nodeByClass(renderer.toJSON(), 'fg-workspace-primary')
    assert.ok(flat(primary).includes('会话过期检测'))
    assert.ok(flat(primary).includes('S2 · 开发'))
    assert.ok(hasButton(primary, '继续流程'))
    assert.equal(findTags(renderer.toJSON(), 'textarea').length, 0)
    assert.equal(nodeByClass(renderer.toJSON(), 'fg-workspace-card fg-flow-history').props.open, false)
    const text = flat(renderer.toJSON())
    assert.ok(text.indexOf('继续流程') < text.indexOf('流程记录'))
  })

  await click(buttonByText(renderer.toJSON(), '继续流程'))
  const detail = flat(renderer.toJSON())
  await check('点任务展开详情，详情里就是完整工作台', () => {
    assert.ok(detail.includes('会话过期检测'), '详情标题用任务名')
    assert.ok(detail.includes('S2 开发'), '详情里要能看到当前阶段')
    // 面板内可以直接操作门禁与规则，不再把用户赶回会话。
    assert.ok(detail.includes('出口门禁'), '详情里要有门禁面板')
    assert.ok(detail.includes('阶段设置'), '详情里要有阶段设置')
  })

  const opened = []
  renderer.unmount()
  resetHub([alphaMember])
  const again = await render(HubPanel, {
    useHubWorkspaces: useWorkspacesOf([]),
    hubActions: hubActionsWith({ openSession: (id) => opened.push(id) }),
  })
  await click(buttonByText(again.toJSON(), 'alpha'))
  await click(buttonByText(again.toJSON(), '会话过期检测'))
  await click(buttonByText(again.toJSON(), '打开会话'))
  await check('详情里能把这个会话打开', () => {
    assert.deepEqual(opened, ['sess-alpha-1'])
  })
}

{
  // 已有完成记录也直接展开新建表单，启动时才向宿主换取会话。
  resetHub([idleAlphaMember])
  posted = []
  const asked = []
  const renderer = await render(HubPanel, {
    useHubWorkspaces: useWorkspacesOf([]),
    hubActions: hubActionsWith({
      sessionForWorkspace: async (path) => { asked.push(path); return 'sess-new' },
    }),
  })
  await click(buttonByText(renderer.toJSON(), 'alpha'))
  await check('选中工作区后就能写需求，不用回会话', () => {
    assert.ok(hasButton(renderer.toJSON(), '开始需求分析'))
    assert.equal(findTags(renderer.toJSON(), 'textarea').length, 1)
  })
  const area = findTags(renderer.toJSON(), 'textarea')[0]
  await act(async () => {
    area.props.onChange({ target: { value: '会话过期要返回 401' } })
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  await click(buttonByText(renderer.toJSON(), '开始需求分析'))
  await check('Hub 请求和页面记忆使用成员 ID，显示与宿主会话接口使用目录', () => {
    assert.equal(flowCalls[0].workspaceId, alphaMember.id)
    assert.deepEqual(ruleCalls[0], { workspaceId: alphaMember.id })
    assert.deepEqual(prepareCalls, [{ workspaceId: alphaMember.id, brief: '会话过期要返回 401' }])
    assert.equal(JSON.parse(memoryStore.get('dsh-flowgate.hub.memory.v1')).workspace, alphaMember.id)
    assert.ok(flat(renderer.toJSON()).includes(alphaMember.path))
    assert.ok(!flat(renderer.toJSON()).includes(alphaMember.id))
    assert.deepEqual(asked, [alphaMember.path])
  })
  await check('需求原文作为 brief 直接发给宿主', () => {
    const start = posted.find((item) => item.action === 'start')
    assert.ok(start, JSON.stringify(posted))
    assert.equal(start.sessionId, 'sess-new')
    assert.equal(start.payload.brief, '会话过期要返回 401')
  })
  await check('启动成功后显示状态提示并刷新流程名单', () => {
    assert.equal(flat(nodeByRole(renderer.toJSON(), 'status')), '流程已启动')
    assert.ok(listCalls.length >= 2, '成功启动后应重新读取工作区流程')
  })
  renderer.unmount()
}

{
  // 拿不到会话时不能假装成功：错误就地显示，一个请求都不发。
  resetHub([idleAlphaMember])
  posted = []
  const renderer = await render(HubPanel, {
    useHubWorkspaces: useWorkspacesOf([]),
    hubActions: hubActionsWith({
      sessionForWorkspace: async () => { throw new Error('这个目录还不是宿主的工作区') },
    }),
  })
  await click(buttonByText(renderer.toJSON(), 'alpha'))
  const area = findTags(renderer.toJSON(), 'textarea')[0]
  await act(async () => {
    area.props.onChange({ target: { value: '随便写点需求' } })
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  await click(buttonByText(renderer.toJSON(), '开始需求分析'))
  await check('换不到会话时显示原因且不发 start', () => {
    assert.ok(flat(renderer.toJSON()).includes('这个目录还不是宿主的工作区'), flat(renderer.toJSON()))
    assert.equal(posted.filter((item) => item.action === 'start').length, 0)
  })
  renderer.unmount()
}

{
  // 添加目录：调宿主选择器，目录还不是工作区就先 create。
  resetHub([])
  const created = []
  const renderer = await render(HubPanel, {
    useHubWorkspaces: useWorkspacesOf([]),
    hubActions: hubActionsWith({
      pickDirectory: async () => 'D:/repo/beta',
      createWorkspace: async (path) => { created.push(path); return { workspaceId: 'w2', path } },
    }),
  })
  await click(buttonByText(renderer.toJSON(), '添加目录…'))
  await check('选中的目录会先登记成工作区再进名单', () => {
    assert.deepEqual(created, ['D:/repo/beta'])
    assert.deepEqual(addCalls[0], { path: 'D:/repo/beta', revision: hubRevision(1) })
  })
  await check('工作区尚无流程时新建表单直接位于主区域', () => {
    const primary = nodeByClass(renderer.toJSON(), 'fg-workspace-primary')
    const start = findTags(primary, 'section').find((node) => node.props.className?.includes('fg-start-section'))
    assert.ok(start)
    const [advanced] = findTags(start, 'details')
    assert.ok(advanced.props.className.includes('fg-start-advanced'))
    assert.ok(!advanced.props.open)
    assert.ok(findTags(start, 'textarea').some((node) => node.props.required && node.props.autoFocus))
    assert.ok(hasButton(start, '开始需求分析'))
  })
}

{
  // 取消选目录：什么都不发生。
  resetHub([])
  const created = []
  const renderer = await render(HubPanel, {
    useHubWorkspaces: useWorkspacesOf([]),
    hubActions: hubActionsWith({ createWorkspace: async (path) => { created.push(path); return { path } } }),
  })
  await click(buttonByText(renderer.toJSON(), '添加目录…'))
  await check('取消选目录不会登记任何东西', () => {
    assert.deepEqual(created, [])
    assert.equal(addCalls.length, 0)
    assert.ok(flat(renderer.toJSON()).includes('添加第一个工作区，集中查看需求、进度与待办。'))
  })
}

{
  // 移除：只改名单，回到列表。
  resetHub([alphaMember])
  const renderer = await render(HubPanel, {
    useHubWorkspaces: useWorkspacesOf([]),
    hubActions: hubActionsWith(),
  })
  await click(buttonByText(renderer.toJSON(), 'alpha'))
  await click(buttonByText(renderer.toJSON(), '移除'))
  await check('移除只改名单，回到工作区列表', () => {
    assert.deepEqual(removeCalls[0], { workspaceId: alphaMember.id, revision: hubRevision(1) })
    assert.ok(!flat(renderer.toJSON()).includes('D:/repo/alpha'))
  })
}

await check('名单写入冲突会刷新成员和版本，再由用户重试', async () => {
  resetHub([])
  const renderer = await render(HubPanel, {
    useHubWorkspaces: useWorkspacesOf([]),
    hubActions: hubActionsWith({ pickDirectory: async () => 'D:/repo/beta' }),
  })
  try {
    // 另一页面修改了名单，客户端仍持有旧版本。
    currentMembers = [alphaMember]
    currentHubRevision = 2
    await click(buttonByText(renderer.toJSON(), '添加目录…'))
    assert.deepEqual(addCalls, [{ path: 'D:/repo/beta', revision: hubRevision(1) }])
    assert.equal(listCalls.length, 2)
    assert.match(flat(renderer.toJSON()), /工作台名单已更新/)
    assert.ok(hasButton(renderer.toJSON(), 'alpha'))

    await click(buttonByText(renderer.toJSON(), '添加目录…'))
    assert.deepEqual(addCalls[1], { path: 'D:/repo/beta', revision: hubRevision(2) })
    assert.ok(flat(renderer.toJSON()).includes('D:/repo/beta'))
    assert.equal(listCalls.length, 2, '添加成功后直接采用响应里的版本')

    const beta = currentMembers.find((member) => member.name === 'beta')
    currentHubRevision = 4
    await click(buttonByText(renderer.toJSON(), '移除'))
    assert.deepEqual(removeCalls, [{ workspaceId: beta.id, revision: hubRevision(3) }])
    assert.equal(listCalls.length, 3)
    assert.match(flat(renderer.toJSON()), /工作台名单已更新/)
    assert.ok(flat(renderer.toJSON()).includes(beta.path))

    await click(buttonByText(renderer.toJSON(), '移除'))
    assert.deepEqual(removeCalls[1], { workspaceId: beta.id, revision: hubRevision(4) })
    assert.ok(hasButton(renderer.toJSON(), 'alpha'))
    assert.ok(!flat(renderer.toJSON()).includes(beta.path))
  } finally {
    renderer.unmount()
  }
})

{
  // 宿主读名单失败时不能白屏。
  resetHub([])
  const saved = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/hub/members')) return { ok: false, status: 500, json: async () => ({ error: '读盘失败' }) }
    return saved(url, init)
  }
  const renderer = await render(HubPanel, {
    useHubWorkspaces: useWorkspacesOf([]),
    hubActions: hubActionsWith(),
  })
  const text = flat(renderer.toJSON())
  globalThis.fetch = saved
  await check('名单读取失败时面板显示错误而不是空白', () => {
    assert.match(text, /读盘失败/)
  })
}

// ---------------------------------------------------------------------------
// 工作台的页面记忆
// ---------------------------------------------------------------------------

{
  // 切到别的会话再点进工作台：面板会重新挂载，不能每次都回到首页。
  resetHub([alphaMember])
  const first = await render(HubPanel, {
    useHubWorkspaces: useWorkspacesOf([]),
    hubActions: hubActionsWith(),
  })
  await click(buttonByText(first.toJSON(), 'alpha'))
  await click(buttonByText(first.toJSON(), '继续流程'))
  assert.ok(flat(first.toJSON()).includes('流程详情'), '前置：详情已展开')
  first.unmount()

  const second = await render(HubPanel, {
    useHubWorkspaces: useWorkspacesOf([]),
    hubActions: hubActionsWith(),
  })
  await check('重进工作台回到上次打开的流程详情', () => {
    const text = flat(second.toJSON())
    assert.ok(text.includes('流程详情'), text)
    assert.ok(text.includes('会话过期检测'), text)
  })
  await click(buttonByText(second.toJSON(), '收起'))
  second.unmount()

  const third = await render(HubPanel, {
    useHubWorkspaces: useWorkspacesOf([]),
    hubActions: hubActionsWith(),
  })
  await check('收起详情后重进停在上次的工作区页', () => {
    const text = flat(third.toJSON())
    assert.ok(!text.includes('添加第一个工作区'), text)
    assert.ok(text.includes('D:/repo/alpha'), text)
    assert.ok(!text.includes('流程详情'), '收起后不该再展开详情')
  })
  await click(buttonByText(third.toJSON(), '工作区列表'))
  third.unmount()

  const fourth = await render(HubPanel, {
    useHubWorkspaces: useWorkspacesOf([]),
    hubActions: hubActionsWith(),
  })
  await check('主动回到工作区列表后记忆也跟着回到首页', () => {
    const text = flat(fourth.toJSON())
    // 名单非空时首页是工作区列表，不是空状态引导。
    assert.ok(text.includes('已添加的工作区'), text)
    assert.ok(!text.includes('工作区列表'), '不该还停在某个工作区页上')
    assert.ok(!text.includes('流程详情'), text)
  })
  fourth.unmount()
}

{
  // 记忆里的工作区已经从名单移除：重进必须回首页，不能停在「目录不可用」。
  resetHub([])
  memoryStore.set('dsh-flowgate.hub.memory.v1', JSON.stringify({ workspace: hubId('gone-member'), sessionId: null, page: 1 }))
  const renderer = await render(HubPanel, {
    useHubWorkspaces: useWorkspacesOf([]),
    hubActions: hubActionsWith(),
  })
  await check('记忆里的工作区不在名单时回首页', () => {
    const text = flat(renderer.toJSON())
    assert.ok(text.includes('添加第一个工作区'), text)
  })
}

{
  // 存储不可用（隐私模式、被策略禁用）：工作台照常工作，异常不冒到界面。
  resetHub([alphaMember])
  const brokenStore = {
    getItem() { throw new Error('storage disabled') },
    setItem() { throw new Error('storage disabled') },
  }
  const savedWindowStore = globalThis.window.localStorage
  const hasGlobalStore = typeof globalThis.localStorage !== 'undefined'
  const savedGlobalStore = hasGlobalStore ? globalThis.localStorage : null
  if (hasGlobalStore) globalThis.localStorage = brokenStore
  globalThis.window.localStorage = brokenStore
  let text = ''
  try {
    const renderer = await render(HubPanel, {
      useHubWorkspaces: useWorkspacesOf([]),
      hubActions: hubActionsWith(),
    })
    text = flat(renderer.toJSON())
  } finally {
    globalThis.window.localStorage = savedWindowStore
    if (hasGlobalStore) globalThis.localStorage = savedGlobalStore
  }
  await check('存储不可用时工作台照常显示，只是不记忆', () => {
    assert.ok(text.includes('已添加的工作区'), text)
    assert.ok(!text.includes('storage disabled'), '存储异常不能冒到界面上')
  })
}

// ---------------------------------------------------------------------------
// 工作区规则草稿与流程分页
// ---------------------------------------------------------------------------

const emptyMember = (name) => ({
  id: hubId(name + '-member'), path: 'D:/repo/' + name, name, missing: false, flowCount: 0, activeCount: 0, waitingCount: 0,
  rules: { configured: false, ids: null, customCount: 0 },
})
const ruleWrites = () => ruleCalls.filter((body) => Object.hasOwn(body, 'stages') || Object.hasOwn(body, 'rules'))
async function openWorkspaceRules(renderer, stage = 'S2') {
  await click(buttonByText(renderer.toJSON(), '编辑规则'))
  await click(buttonByText(nodeByRole(renderer.toJSON(), 'dialog'), stage + ' · ' + stageLabels[stage]))
}
async function switchRuleStage(renderer, stage) {
  await click(buttonByText(ruleDialog(renderer), stage + ' · ' + stageLabels[stage]))
}
const ruleDialog = (renderer) => nodeByRole(renderer.toJSON(), 'dialog')
function buttonByAria(tree, label) {
  const found = buttons(tree).find((node) => node.props['aria-label'] === label)
  assert.ok(found, '找不到按钮：' + label)
  return found
}
function ruleCheckbox(tree, name) {
  const label = findTags(tree, 'label').find((node) => flat(node).includes(name) && checkboxNodes(node).length)
  assert.ok(label, '找不到规则勾选框：' + name)
  return checkboxNodes(label)[0]
}
async function toggleRule(renderer, name, checked) {
  const box = ruleCheckbox(ruleDialog(renderer), name)
  await act(async () => { box.props.onChange({ target: { checked } }) })
  assert.equal(ruleCheckbox(ruleDialog(renderer), name).props.checked, checked)
}
async function addDraftRule(renderer, name, points = '检查第一项\n检查第二项') {
  await click(buttonByText(ruleDialog(renderer), '添加规则'))
  assert.equal(buttonByText(ruleDialog(renderer), '加入列表').props.disabled, true)
  await changeValue(inputByPlaceholder(ruleDialog(renderer), '规则名称'), name)
  const area = findTags(ruleDialog(renderer), 'textarea').find((node) => node.props.placeholder === '检查要点，每行一条')
  assert.ok(area, '规则检查要点使用多行表单')
  await changeValue(area, points)
  await click(buttonByText(ruleDialog(renderer), '加入列表'))
}
async function renderHub(actions = {}) {
  return render(HubPanel, { useHubWorkspaces: useWorkspacesOf([]), hubActions: hubActionsWith(actions) }, false)
}

await check('无流程工作区可直接配置规则，新增与取消草稿不创建会话或落盘', async () => {
  resetHub([emptyMember('empty')])
  posted = []
  const sessions = []
  const renderer = await renderHub({ sessionForWorkspace: async (path) => { sessions.push(path); return 'unexpected-session' } })
  try {
    await click(buttonByText(renderer.toJSON(), 'empty'))
    assert.ok(hasButton(renderer.toJSON(), '编辑规则'), '无流程也有常驻规则入口')
    await openWorkspaceRules(renderer)
    assert.ok(flat(ruleDialog(renderer)).includes('工作区规则'))
    assert.ok(flat(ruleDialog(renderer)).includes('四阶段改动统一保存'))
    assert.deepEqual(ruleCalls[0], { workspaceId: hubId('empty-member') })
    await addDraftRule(renderer, '仅保留在草稿')
    assert.ok(flat(ruleDialog(renderer)).includes('仅保留在草稿'))
    assert.equal(inputByPlaceholder(ruleDialog(renderer), '规则名称'), null)
    await toggleRule(renderer, '只改 scope 内的文件', false)
    await toggleRule(renderer, '仅保留在草稿', false)
    await toggleRule(renderer, '仅保留在草稿', true)
    assert.equal(ruleWrites().length, 0, '加入列表和勾选都不能立即保存')
    await click(buttonByText(ruleDialog(renderer), '取消'))
    assert.equal(ruleDialog(renderer), null)
    await openWorkspaceRules(renderer)
    assert.ok(!flat(ruleDialog(renderer)).includes('仅保留在草稿'), '取消后重开不保留未保存条目')
    assert.equal(ruleCheckbox(ruleDialog(renderer), '只改 scope 内的文件').props.checked, true)
    await addDraftRule(renderer, '关闭也丢弃草稿')
    await click(buttonByText(ruleDialog(renderer), '关闭'))
    await openWorkspaceRules(renderer)
    assert.ok(!flat(ruleDialog(renderer)).includes('关闭也丢弃草稿'))
    assert.equal(ruleWrites().length, 0)
    assert.deepEqual(sessions, [])
    assert.deepEqual(posted, [])
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('工作区规则保存失败保留草稿可重试，自定义编辑移除与恢复默认仅保存时生效', async () => {
  resetHub([emptyMember('rules')])
  const renderer = await renderHub()
  try {
    await click(buttonByText(renderer.toJSON(), 'rules'))
    await openWorkspaceRules(renderer)
    await addDraftRule(renderer, '禁止新增依赖', '  逐项核对依赖  \n\n检查锁文件  ')
    await toggleRule(renderer, '只改 scope 内的文件', false)
    ruleHandler = (body) => Object.hasOwn(body, 'stages') ? response({ error: '规则保存失败，请重试' }, 500) : response({ rules: workspaceRules(body.workspaceId) })
    await click(buttonByText(ruleDialog(renderer), '保存规则'))
    assert.ok(flat(ruleDialog(renderer)).includes('规则保存失败，请重试'))
    assert.ok(flat(ruleDialog(renderer)).includes('禁止新增依赖'))
    assert.equal(buttonByText(ruleDialog(renderer), '保存规则').props.disabled, false)
    const failedPayload = ruleWrites()[0]
    assert.equal(failedPayload.workspaceId, hubId('rules-member'))
    assert.equal(failedPayload.stages.S2.custom.length, 1)
    assert.equal(failedPayload.stages.S2.custom[0].name, '禁止新增依赖')
    assert.deepEqual(failedPayload.stages.S2.custom[0].points, ['逐项核对依赖', '检查锁文件'])
    assert.ok(!failedPayload.stages.S2.ids.includes('scope-only'))
    assert.ok(failedPayload.stages.S2.ids.includes(failedPayload.stages.S2.custom[0].id))
    ruleHandler = null
    await click(buttonByText(ruleDialog(renderer), '保存规则'))
    assert.deepEqual(ruleWrites()[1], failedPayload, '重试应保留同一个规则 id 和草稿')
    assert.equal(ruleDialog(renderer), null)
    assert.ok(flat(renderer.toJSON()).includes('工作区默认 · 3 条'), '成功后规则卡片刷新阶段摘要')
    await openWorkspaceRules(renderer)
    await click(buttonByAria(ruleDialog(renderer), '编辑规则：禁止新增依赖'))
    assert.equal(inputByPlaceholder(ruleDialog(renderer), '规则名称').props.value, '禁止新增依赖')
    await changeValue(inputByPlaceholder(ruleDialog(renderer), '规则名称'), '核对新增依赖')
    await click(buttonByText(ruleDialog(renderer), '更新规则'))
    assert.ok(flat(ruleDialog(renderer)).includes('核对新增依赖'))
    await toggleRule(renderer, '核对新增依赖', false)
    await click(buttonByText(ruleDialog(renderer), '保存规则'))
    const edited = ruleWrites().at(-1).stages.S2
    assert.equal(edited.custom[0].id, failedPayload.stages.S2.custom[0].id, '编辑保留 id')
    assert.equal(edited.custom[0].name, '核对新增依赖')
    assert.ok(!edited.ids.includes(edited.custom[0].id), '自定义规则可以关闭但保留定义')
    await openWorkspaceRules(renderer)
    await click(buttonByAria(ruleDialog(renderer), '移除规则：核对新增依赖'))
    assert.ok(!flat(ruleDialog(renderer)).includes('核对新增依赖'))
    assert.equal(ruleWrites().length, 3, '移除只改变本地草稿')
    await click(buttonByText(ruleDialog(renderer), '取消'))
    await openWorkspaceRules(renderer)
    assert.ok(flat(ruleDialog(renderer)).includes('核对新增依赖'), '取消移除后定义仍在')
    await click(buttonByText(ruleDialog(renderer), '恢复本阶段内置默认'))
    assert.ok(!flat(ruleDialog(renderer)).includes('核对新增依赖'))
    assert.ok(checkboxNodes(ruleDialog(renderer)).every((box) => box.props.checked))
    assert.equal(ruleWrites().length, 3, '恢复默认先留在草稿')
    await click(buttonByText(ruleDialog(renderer), '保存规则'))
    assert.deepEqual(ruleWrites().at(-1), { workspaceId: hubId('rules-member'), stages: { S1: null, S2: null, S3: null, S4: null } })
    assert.equal(ruleDialog(renderer), null)
  } finally { ruleHandler = null; await act(async () => { renderer.unmount() }) }
})

function numberedFlows(prefix, count) {
  return Array.from({ length: count }, (_, index) => ({ ...alphaMember.flows[1], id: prefix + '-' + (index + 1), sessionId: prefix + '-session-' + (index + 1), title: prefix + '任务' + String(index + 1).padStart(2, '0') }))
}

await check('流程列表通过新接口每页显示十条，翻页清详情，返回后进入其他工作区重置第一页', async () => {
  const alpha = { ...alphaMember, flowCount: 23, flows: [{ ...alphaMember.flows[0], title: '旧名单流程不能渲染' }] }
  const beta = { ...emptyMember('beta'), flowCount: 12 }
  resetHub([alpha, beta])
  flowsById.set(alpha.id, numberedFlows('甲', 23))
  flowsById.set(beta.id, numberedFlows('乙', 12))
  currentView = baseView('S2')
  const renderer = await renderHub()
  try {
    assert.equal(flowCalls.length, 0, '工作区列表不预取全部流程')
    await click(buttonByText(renderer.toJSON(), 'alpha'))
    assert.deepEqual(flowCalls[0], { workspaceId: alpha.id, page: 1, pageSize: 10 })
    assert.equal(buttonByText(renderer.toJSON(), '上一页').props.disabled, true)
    assert.ok(/第\s*1\s*[/]\s*3\s*页/.test(flat(renderer.toJSON())))
    assert.equal(buttons(renderer.toJSON()).filter((button) => /甲任务\d+/.test(flat(button))).length, 10)
    assert.ok(!flat(renderer.toJSON()).includes('甲任务11'))
    assert.ok(!flat(renderer.toJSON()).includes('旧名单流程不能渲染'))
    await click(buttonByText(renderer.toJSON(), '甲任务01'))
    // 历史记录只能看：门禁面板属于当前会话那条流程，这里不给。
    assert.ok(flat(renderer.toJSON()).includes('这条流程已不在当前会话上'))
    assert.ok(!flat(renderer.toJSON()).includes('出口门禁'), '历史详情不该出现当前流程的门禁面板')
    await click(buttonByText(renderer.toJSON(), '下一页'))
    assert.deepEqual(flowCalls.at(-1), { workspaceId: alpha.id, page: 2, pageSize: 10 })
    assert.ok(!flat(renderer.toJSON()).includes('出口门禁'), '换页必须清掉 opened 流程详情')
    assert.ok(flat(renderer.toJSON()).includes('甲任务11'))
    assert.ok(!flat(renderer.toJSON()).includes('甲任务01'))
    await click(buttonByText(renderer.toJSON(), '下一页'))
    assert.equal(buttons(renderer.toJSON()).filter((button) => /甲任务\d+/.test(flat(button))).length, 3)
    assert.equal(buttonByText(renderer.toJSON(), '下一页').props.disabled, true)
    await click(buttonByText(renderer.toJSON(), '上一页'))
    assert.deepEqual(flowCalls.at(-1), { workspaceId: alpha.id, page: 2, pageSize: 10 })
    await click(buttonByText(renderer.toJSON(), '工作区列表'))
    await click(buttonByText(renderer.toJSON(), 'beta'))
    assert.deepEqual(flowCalls.at(-1), { workspaceId: beta.id, page: 1, pageSize: 10 })
    assert.ok(/第\s*1\s*[/]\s*2\s*页/.test(flat(renderer.toJSON())))
    assert.ok(flat(renderer.toJSON()).includes('乙任务01'))
    assert.ok(!flat(renderer.toJSON()).includes('甲任务'))
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('翻页后旧目录的流程和规则迟到响应不能覆盖新选目录', async () => {
  const alpha = { ...emptyMember('alpha'), flowCount: 11 }
  const beta = { ...emptyMember('beta'), flowCount: 1 }
  resetHub([alpha, beta])
  flowsById.set(alpha.id, numberedFlows('迟到甲', 11))
  flowsById.set(beta.id, numberedFlows('当前乙', 1))
  let releaseFlows
  let releaseRules
  const delayedFlows = new Promise((resolve) => { releaseFlows = resolve })
  const delayedRules = new Promise((resolve) => { releaseRules = resolve })
  flowHandler = (body) => body.workspaceId === alpha.id && body.page === 2 ? delayedFlows : response(flowPage(body))
  ruleHandler = (body) => body.workspaceId === alpha.id ? delayedRules : response({ rules: workspaceRules(body.workspaceId) })
  const renderer = await renderHub()
  try {
    await click(buttonByText(renderer.toJSON(), 'alpha'))
    await click(buttonByText(renderer.toJSON(), '下一页'))
    assert.deepEqual(flowCalls.at(-1), { workspaceId: alpha.id, page: 2, pageSize: 10 })
    await click(buttonByText(renderer.toJSON(), '工作区列表'))
    await click(buttonByText(renderer.toJSON(), 'beta'))
    assert.ok(flat(renderer.toJSON()).includes('当前乙任务01'))
    await act(async () => {
      releaseFlows(response(flowPage({ workspaceId: alpha.id, page: 2, pageSize: 10 })))
      const custom = { id: 'late-rule', name: '迟到甲规则', points: [] }
      releaseRules(response({ rules: { configured: true, ids: [custom.id], custom: [custom], customCount: 1, catalog: [custom] } }))
    })
    await settle()
    assert.ok(flat(renderer.toJSON()).includes('当前乙任务01'))
    assert.ok(!flat(renderer.toJSON()).includes('迟到甲任务'), '旧目录第二页不能覆盖新目录第一页')
    assert.ok(!flat(renderer.toJSON()).includes('迟到甲规则'))
    await openWorkspaceRules(renderer)
    assert.ok(!flat(ruleDialog(renderer)).includes('迟到甲规则'))
    assert.ok(flat(ruleDialog(renderer)).includes('只改 scope 内的文件'))
  } finally {
    releaseFlows(response({ flows: [], total: 0, page: 1, pageSize: 10, totalPages: 1 }))
    releaseRules(response({ rules: workspaceRules(alpha.id) }))
    flowHandler = null
    ruleHandler = null
    await act(async () => { renderer.unmount() })
  }
})

await check('刷新时目录先消失且分页响应迟到，恢复目录后仍可刷新', async () => {
  const member = { ...emptyMember('recover'), flowCount: 1 }
  resetHub([member])
  flowsById.set(member.id, numberedFlows('恢复后', 1))
  const renderer = await renderHub()
  let releaseFlows
  const delayedFlows = new Promise((resolve) => { releaseFlows = resolve })
  try {
    await click(buttonByText(renderer.toJSON(), 'recover'))
    assert.equal(buttonByText(renderer.toJSON(), '刷新').props.disabled, false)
    flowHandler = () => delayedFlows
    currentMembers = [{ ...member, missing: true }]
    await click(buttonByText(renderer.toJSON(), '刷新'))
    assert.equal(flowCalls.length, 2, '目录状态返回前分页请求已启动')
    assert.ok(flat(renderer.toJSON()).includes('目录不可用'))
    assert.equal(buttonByText(renderer.toJSON(), '刷新').props.disabled, false, '目录不可用时应取消加载状态，允许再次刷新')
    await act(async () => { releaseFlows(response({ error: '目录已消失' }, 400)) })
    await settle()
    assert.equal(buttonByText(renderer.toJSON(), '刷新').props.disabled, false)
    assert.ok(!flat(renderer.toJSON()).includes('目录已消失'), '已失效请求不能覆盖当前目录状态')
    flowHandler = null
    currentMembers = [member]
    await click(buttonByText(renderer.toJSON(), '刷新'))
    assert.equal(buttonByText(renderer.toJSON(), '刷新').props.disabled, false)
    assert.ok(flat(renderer.toJSON()).includes('恢复后任务01'), '恢复目录后能重新读取流程')
  } finally {
    releaseFlows(response({ flows: [], total: 0, page: 1, pageSize: 10, totalPages: 1 }))
    flowHandler = null
    await act(async () => { renderer.unmount() })
  }
})

await check('仅有完成或放弃记录时主区直接新建，历史详情不另开新建表单', async () => {
  for (const cancelled of [false, true]) {
    const member = { ...idleAlphaMember, flows: idleAlphaMember.flows.map((flow) => ({ ...flow, cancelled })) }
    resetHub([member])
    currentView = baseView('S4', { finished: true, cancelled })
    const renderer = await renderHub()
    try {
      await click(buttonByText(renderer.toJSON(), 'alpha'))
      const tree = renderer.toJSON()
      assert.ok(hasButton(nodeByClass(tree, 'fg-workspace-primary'), '开始需求分析'))
      assert.ok(flat(tree).indexOf('开始新流程') < flat(tree).indexOf('流程记录'))
      assert.equal(nodeByClass(tree, 'fg-workspace-card fg-flow-history').props.open, false)
      await click(buttonByText(tree, '导出报表'))
      assert.equal(findTags(renderer.toJSON(), 'textarea').length, 1, '历史详情不能新增第二份启动表单')
    } finally { await act(async () => { renderer.unmount() }) }
  }
})

await check('当前流程在历史末页仍有主继续入口，翻页和打开结束详情均不暴露新建', async () => {
  resetHub([alphaMember])
  const archived = numberedFlows('历史', 22)
  flowsById.set(alphaMember.id, archived.concat([alphaMember.flows[0]]))
  currentView = baseView('S4', { finished: true })
  const renderer = await renderHub()
  try {
    await click(buttonByText(renderer.toJSON(), 'alpha'))
    assert.ok(!hasButton(nodeByClass(renderer.toJSON(), 'fg-workspace-card fg-flow-history'), '会话过期检测'))
    assert.ok(flat(nodeByClass(renderer.toJSON(), 'fg-workspace-primary')).includes('会话过期检测'))
    await click(buttonByText(renderer.toJSON(), '历史任务01'))
    assert.equal(findTags(renderer.toJSON(), 'textarea').length, 0)
    await click(buttonByText(renderer.toJSON(), '下一页'))
    assert.ok(hasButton(nodeByClass(renderer.toJSON(), 'fg-workspace-primary'), '继续流程'))
    assert.equal(findTags(renderer.toJSON(), 'textarea').length, 0)
    currentView = baseView('S2')
    await click(buttonByText(renderer.toJSON(), '继续流程'))
    assert.ok(flat(renderer.toJSON()).includes('出口门禁'))
    assert.ok(flat(renderer.toJSON()).indexOf('出口门禁') < flat(renderer.toJSON()).indexOf('流程记录'))
    assert.equal(findTags(renderer.toJSON(), 'textarea').length, 0)
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('当前流程完成或放弃后刷新恢复主新建表单', async () => {
  for (const cancelled of [false, true]) {
    resetHub([alphaMember])
    const renderer = await renderHub()
    try {
      await click(buttonByText(renderer.toJSON(), 'alpha'))
      assert.ok(hasButton(renderer.toJSON(), '继续流程'))
      const ended = alphaMember.flows.map((flow) => ({ ...flow, finished: true, cancelled, waiting: false }))
      flowsById.set(alphaMember.id, ended)
      currentMembers = [{ ...alphaMember, activeCount: 0, waitingCount: 0 }]
      await click(buttonByText(renderer.toJSON(), '刷新'))
      assert.ok(!hasButton(renderer.toJSON(), '继续流程'))
      assert.ok(hasButton(nodeByClass(renderer.toJSON(), 'fg-workspace-primary'), '开始需求分析'))
    } finally { await act(async () => { renderer.unmount() }) }
  }
})

await check('切换工作区等待流程数据时隐藏旧表单和旧继续入口，迟到数据不覆盖', async () => {
  const beta = emptyMember('beta')
  resetHub([idleAlphaMember, beta])
  let release
  const delayed = new Promise((resolve) => { release = resolve })
  flowHandler = (body) => body.workspaceId === beta.id ? delayed : response(flowPage(body))
  const renderer = await renderHub()
  try {
    await click(buttonByText(renderer.toJSON(), 'alpha'))
    assert.equal(findTags(renderer.toJSON(), 'textarea').length, 1)
    await click(buttonByText(renderer.toJSON(), '工作区列表'))
    await click(buttonByText(renderer.toJSON(), 'beta'))
    assert.ok(flat(renderer.toJSON()).includes('正在读取当前流程'))
    assert.equal(findTags(renderer.toJSON(), 'textarea').length, 0)
    await click(buttonByText(renderer.toJSON(), '工作区列表'))
    await click(buttonByText(renderer.toJSON(), 'alpha'))
    await act(async () => { release(response({ ...flowPage({ workspaceId: beta.id }), currentFlow: { ...alphaMember.flows[0], title: '迟到的当前流程' } })) })
    await settle()
    assert.ok(!flat(renderer.toJSON()).includes('迟到的当前流程'))
    assert.ok(hasButton(renderer.toJSON(), '开始需求分析'))
  } finally {
    release(response(flowPage({ workspaceId: beta.id })))
    flowHandler = null
    await act(async () => { renderer.unmount() })
  }
})

await check('流程读取失败或旧宿主缺少当前流程摘要时禁止新建，并可就地重试', async () => {
  for (const failure of [response({ error: '读取流程失败' }, 500), response({ flows: [], total: 0 })]) {
    resetHub([emptyMember('retry')])
    flowHandler = () => failure
    posted = []
    const renderer = await renderHub()
    try {
      await click(buttonByText(renderer.toJSON(), 'retry'))
      const primary = nodeByClass(renderer.toJSON(), 'fg-workspace-primary')
      assert.ok(flat(primary).includes('读取流程失败') || flat(primary).includes('流程数据不完整'))
      assert.equal(findTags(renderer.toJSON(), 'textarea').length, 0)
      assert.equal(posted.length, 0)
      flowHandler = null
      await click(buttonByText(primary, '重试'))
      assert.ok(hasButton(renderer.toJSON(), '开始需求分析'))
    } finally { flowHandler = null; await act(async () => { renderer.unmount() }) }
  }
})

await check('没有宿主会话服务时启动显示原因且不发送 start', async () => {
  resetHub([emptyMember('no-session')])
  posted = []
  const renderer = await renderHub()
  try {
    await click(buttonByText(renderer.toJSON(), 'no-session'))
    await changeValue(findTags(renderer.toJSON(), 'textarea')[0], '测试缺少会话服务')
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    assert.ok(flat(renderer.toJSON()).includes('宿主没有可用的会话'))
    assert.equal(posted.filter((item) => item.action === 'start').length, 0)
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('新建需求草稿跨规则保存、历史分页和刷新保留，工作区间互不串用', async () => {
  const alpha = { ...emptyMember('alpha'), flowCount: 23 }
  const beta = emptyMember('beta')
  resetHub([alpha, beta])
  flowsById.set(alpha.id, numberedFlows('已结束', 23))
  posted = []
  const sessions = []
  const renderer = await renderHub({ sessionForWorkspace: async (path) => { sessions.push(path); return 'draft-start' } })
  const brief = '先完整保留这份长需求\n保存规则、翻页和刷新后仍可以继续编辑。'
  const assertDraft = () => {
    const tree = renderer.toJSON()
    assert.equal(findTags(tree, 'textarea')[0].props.value, brief)
    // 表单只留需求原文：标题点击启动时才生成，界面上既不展示也没有输入框。
    assert.ok(!findTags(tree, 'input').some((node) => node.props['aria-label'] === '任务标题'), '不再要求填写标题')
    assert.ok(!findTags(tree, 'textarea').some((node) => node.props['aria-label'] === '需求整理稿'), '不再要求填写整理稿')
    assert.equal(buttonByText(tree, '大需求严格执行').props['aria-pressed'], true)
  }
  try {
    await click(buttonByText(renderer.toJSON(), 'alpha'))
    await changeValue(findTags(renderer.toJSON(), 'textarea')[0], brief)
    await click(buttonByText(renderer.toJSON(), '大需求严格执行'))
    await openWorkspaceRules(renderer)
    await click(buttonByText(ruleDialog(renderer), '保存规则'))
    assertDraft()
    await click(buttonByText(renderer.toJSON(), '下一页'))
    assertDraft()
    await click(buttonByText(renderer.toJSON(), '刷新'))
    assertDraft()
    await click(buttonByText(renderer.toJSON(), '工作区列表'))
    await click(buttonByText(renderer.toJSON(), 'beta'))
    assert.equal(findTags(renderer.toJSON(), 'textarea')[0].props.value, '')
    await changeValue(findTags(renderer.toJSON(), 'textarea')[0], '乙工作区自己的草稿')
    await click(buttonByText(renderer.toJSON(), '工作区列表'))
    await click(buttonByText(renderer.toJSON(), 'alpha'))
    assertDraft()
    flowHandler = () => response({ error: '临时读取失败' }, 500)
    await click(buttonByText(renderer.toJSON(), '刷新'))
    assert.equal(findTags(renderer.toJSON(), 'textarea').length, 0)
    assert.equal(posted.length, 0)
    assert.equal(sessions.length, 0)
    flowHandler = null
    await click(buttonByText(renderer.toJSON(), '重试'))
    assertDraft()
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    assert.deepEqual(sessions, [alpha.path])
    assert.deepEqual(posted.find((item) => item.action === 'start').payload, { title: '先完整保留这份长需求', brief, preset: 'strict' })
    assert.equal(findTags(renderer.toJSON(), 'textarea')[0].props.value, '', '成功启动才清空本工作区草稿')
    await click(buttonByText(renderer.toJSON(), '工作区列表'))
    await click(buttonByText(renderer.toJSON(), 'beta'))
    assert.equal(findTags(renderer.toJSON(), 'textarea')[0].props.value, '乙工作区自己的草稿')
  } finally { flowHandler = null; await act(async () => { renderer.unmount() }) }
})

// ---------------------------------------------------------------------------
// 四阶段统一草稿、内容对照与自动整理的行为契约
// ---------------------------------------------------------------------------

function fieldByAria(tree, label) {
  const field = [...findTags(tree, 'textarea'), ...findTags(tree, 'input')].find((node) => node.props['aria-label'] === label)
  assert.ok(field, '找不到输入：' + label)
  return field
}
await check('四阶段草稿切换保留，取消和Esc丢弃全部未保存改动', async () => {
  resetHub([emptyMember('all-stages')]); posted = []
  const renderer = await renderHub()
  try {
    await click(buttonByText(renderer.toJSON(), 'all-stages'))
    await openWorkspaceRules(renderer, 'S1')
    assert.equal(buttonByText(ruleDialog(renderer), 'S1 · 需求分析').props['aria-current'], 'true')
    await addDraftRule(renderer, 'S1 草稿规则')
    await switchRuleStage(renderer, 'S3')
    await addDraftRule(renderer, 'S3 草稿角度')
    await switchRuleStage(renderer, 'S1')
    assert.ok(flat(ruleDialog(renderer)).includes('S1 草稿规则'))
    assert.equal(ruleWrites().length, 0)
    await click(buttonByText(ruleDialog(renderer), '取消'))
    await openWorkspaceRules(renderer, 'S1')
    assert.ok(!flat(ruleDialog(renderer)).includes('S1 草稿规则'))
    await switchRuleStage(renderer, 'S3')
    assert.ok(!flat(ruleDialog(renderer)).includes('S3 草稿角度'))
    await addDraftRule(renderer, 'Esc 丢弃角度')
    await act(async () => { pressEscape() })
    assert.equal(ruleDialog(renderer), null)
    await openWorkspaceRules(renderer, 'S3')
    assert.ok(!flat(ruleDialog(renderer)).includes('Esc 丢弃角度'))
    assert.equal(ruleWrites().length, 0)
    assert.deepEqual(posted, [])
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('内置内容自定义保存同id和原文对照，单项与阶段恢复不修改其他阶段', async () => {
  const member = emptyMember('builtin-edits')
  resetHub([member])
  const original = structuredClone(workspaceRules(member.id).stages.S1.builtin[0])
  const renderer = await renderHub()
  try {
    await click(buttonByText(renderer.toJSON(), 'builtin-edits'))
    await openWorkspaceRules(renderer, 'S1')
    await toggleRule(renderer, original.name, false)
    await click(buttonByAria(ruleDialog(renderer), '编辑规则：' + original.name))
    await changeValue(inputByPlaceholder(ruleDialog(renderer), '规则名称'), '限定需求目标')
    await changeValue(findTags(ruleDialog(renderer), 'textarea')[0], '保留业务目标\n补全约束')
    await click(buttonByText(ruleDialog(renderer), '更新规则'))
    assert.ok(flat(ruleDialog(renderer)).includes('已自定义内置'))
    const comparison = findTags(ruleDialog(renderer), 'details').find((node) => flat(node).includes(original.name))
    assert.ok(flat(comparison).includes(original.points[0]))
    await switchRuleStage(renderer, 'S3')
    await addDraftRule(renderer, '新增业务评审')
    await click(buttonByText(ruleDialog(renderer), '保存规则'))
    const saved = ruleWrites().at(-1).stages
    assert.deepEqual(Object.keys(saved), ['S1', 'S2', 'S3', 'S4'])
    assert.deepEqual(saved.S1.edits, [{ id: original.id, name: '限定需求目标', points: ['保留业务目标', '补全约束'] }])
    assert.deepEqual(saved.S1.custom, [])
    assert.ok(!saved.S1.ids.includes(original.id))
    assert.equal(saved.S2, null); assert.equal(saved.S4, null)
    assert.equal(saved.S3.custom[0].name, '新增业务评审')
    assert.deepEqual(workspaceRules(member.id).stages.S1.builtin[0], original, '内置原文不得被内容自定义覆盖')
    await openWorkspaceRules(renderer, 'S1')
    await click(buttonByAria(ruleDialog(renderer), '恢复内置规则：限定需求目标'))
    assert.equal(ruleCheckbox(ruleDialog(renderer), original.name).props.checked, false, '恢复内容保留原来的关闭状态')
    await click(buttonByText(ruleDialog(renderer), '保存规则'))
    assert.deepEqual(ruleWrites().at(-1).stages.S1.edits, [])
    assert.deepEqual(ruleWrites().at(-1).stages.S3, saved.S3)
    await openWorkspaceRules(renderer, 'S1')
    await click(buttonByText(ruleDialog(renderer), '恢复本阶段内置默认'))
    await click(buttonByText(ruleDialog(renderer), '保存规则'))
    assert.equal(ruleWrites().at(-1).stages.S1, null)
    assert.deepEqual(ruleWrites().at(-1).stages.S3, saved.S3)
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('预览档位只切换默认启用项，内容自定义与跟随档位保存ids:null', async () => {
  resetHub([emptyMember('preset-preview')])
  const renderer = await renderHub()
  try {
    await click(buttonByText(renderer.toJSON(), 'preset-preview'))
    const overview = nodeByClass(renderer.toJSON(), 'fg-stage-rule-summary')
    assert.ok(flat(overview).includes('内置默认 · 随档位 · 快速 1 / 严格 2 条'))
    assert.ok(flat(overview).includes('内置默认 · 随档位 · 3 条'))
    await openWorkspaceRules(renderer, 'S1')
    assert.equal(ruleCheckbox(ruleDialog(renderer), '明确验收标准').props.checked, false)
    await changeValue(findTags(ruleDialog(renderer), 'select')[0], 'strict')
    assert.equal(ruleCheckbox(ruleDialog(renderer), '明确验收标准').props.checked, true)
    await click(buttonByAria(ruleDialog(renderer), '编辑规则：明确需求目标'))
    await changeValue(inputByPlaceholder(ruleDialog(renderer), '规则名称'), '保留档位默认的目标')
    await click(buttonByText(ruleDialog(renderer), '更新规则'))
    await click(buttonByText(ruleDialog(renderer), '保存规则'))
    assert.equal(ruleWrites().at(-1).stages.S1.ids, null)
    assert.equal(ruleWrites().at(-1).stages.S1.edits[0].id, 'clarity')
    assert.ok(flat(nodeByClass(renderer.toJSON(), 'fg-stage-rule-summary')).includes('工作区默认 · 随档位 · 快速 1 / 严格 2 条'))
    await openWorkspaceRules(renderer, 'S1')
    await toggleRule(renderer, '明确验收标准', true)
    await click(buttonByText(ruleDialog(renderer), '启用项跟随档位'))
    assert.equal(ruleCheckbox(ruleDialog(renderer), '明确验收标准').props.checked, false)
    await click(buttonByText(ruleDialog(renderer), '保存规则'))
    assert.equal(ruleWrites().at(-1).stages.S1.ids, null)
    assert.equal(ruleWrites().at(-1).stages.S1.edits[0].name, '保留档位默认的目标')
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('工作区S4方向不再声明写权限，只保存方向本身', async () => {
  resetHub([emptyMember('write-direction')]); posted = []
  const renderer = await renderHub()
  try {
    await click(buttonByText(renderer.toJSON(), 'write-direction'))
    await openWorkspaceRules(renderer, 'S4')
    await click(buttonByText(ruleDialog(renderer), '添加规则'))
    await changeValue(inputByPlaceholder(ruleDialog(renderer), '规则名称'), '迁移回滚验证')
    // 方向不再有「写权限」这个概念：能执行什么由 S1 批准的 scope 清单决定。
    assert.equal(flat(ruleDialog(renderer)).includes('仍需在 S4 单独授权'), false)
    await click(buttonByText(ruleDialog(renderer), '加入列表'))
    assert.ok(flat(ruleDialog(renderer)).includes('新增自定义'))
    await click(buttonByText(ruleDialog(renderer), '保存规则'))
    const stage = ruleWrites().at(-1).stages.S4
    assert.deepEqual(Object.keys(stage).sort(), ['custom', 'edits', 'ids'])
    assert.equal(Object.hasOwn(stage.custom[0], 'needsWrite'), false)
    assert.equal(Object.hasOwn(stage.custom[0], 'writeGranted'), false)
    assert.deepEqual(posted, [])
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('流程S1沿用统一目录并支持toggleAnalysisRule和addAnalysisRule', async () => {
  posted = []
  const workspace = workspaceRules(hubId('unused-member')).stages.S1
  currentView = baseView('S1', { stageConfigs: { S1: { ids: ['clarity'], catalog: workspace.catalog, items: [workspace.catalog[0]], source: 'workspace' } } })
  const renderer = await render(FlowDetail, {})
  try {
    await openSettings(renderer)
    assert.ok(flat(nodeByRole(renderer.toJSON(), 'dialog')).includes('工作区默认'))
    const target = checkboxNodes(renderer.toJSON()).find((node) => node.props['aria-label'] === '明确验收标准')
    await act(async () => { target.props.onChange({ target: { checked: true } }) })
    assert.deepEqual(posted.at(-1).payload, { id: 'acceptance', enabled: true })
    assert.equal(posted.at(-1).action, 'toggleAnalysisRule')
    await click(buttonByText(renderer.toJSON(), '追加自定义需求规则'))
    await changeValue(inputByPlaceholder(renderer.toJSON(), '规则名称'), '确认错误路径')
    await click(buttonByText(nodeByRole(renderer.toJSON(), 'dialog'), '追加'))
    assert.equal(posted.at(-1).action, 'addAnalysisRule')
    assert.deepEqual(posted.at(-1).payload, { name: '确认错误路径', points: [] })
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('恢复已采用的默认只提交当前阶段', async () => {
  posted = []
  currentView = baseView('S3', { stageConfigs: { S3: { ids: ['security'], catalog: baseView('S3').angleCatalog, source: 'flow' } } })
  const renderer = await render(FlowDetail, {})
  try {
    await openSettings(renderer)
    assert.ok(flat(nodeByRole(renderer.toJSON(), 'dialog')).includes('本次流程临时调整'))
    await click(buttonByText(nodeByRole(renderer.toJSON(), 'dialog'), '恢复已采用的默认'))
    assert.equal(posted.at(-1).action, 'followStageDefaults')
    assert.deepEqual(posted.at(-1).payload, { stage: 'S3' })
    assert.equal(posted.length, 1)
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('输入需求原文时不发标题请求，按 Enter 才一次性生成标题', async () => {
  resetHub([emptyMember('prepare-on-start')]); posted = []
  prepareHandler = () => response({ title: '模型标题', status: 'ready' })
  const sessions = []
  const renderer = await renderHub({ sessionForWorkspace: async (path) => { sessions.push(path); return 'started-session' } })
  try {
    await click(buttonByText(renderer.toJSON(), 'prepare-on-start'))
    const input = () => fieldByAria(renderer.toJSON(), '需求原文')
    const advanced = findTags(renderer.toJSON(), 'details').find((node) => node.props.className?.includes('fg-start-advanced'))
    assert.equal(input().props.autoFocus, true)
    assert.ok(!advanced.props.open, '高级选项默认收起')
    assert.equal(texts(findTags(advanced, 'summary')[0]).join(''), '高级：执行档位· 小功能快速开发')
    const raw = '  ## 规划需求。\r\n  - 保持缩进\r\n\r\n\r\n第三段  '
    await changeValue(input(), raw)
    // 输入期间不请求标题，也不在表单里展示标题、预览、重新生成按钮或状态行。
    assert.equal(prepareCalls.length, 0)
    assert.equal(fieldByAria(renderer.toJSON(), '需求原文').props.value, raw)
    assert.deepEqual(sessions, []); assert.deepEqual(posted, [])
    assert.ok(!flat(renderer.toJSON()).includes('正在生成'))
    assert.ok(!flat(renderer.toJSON()).includes('重新生成'))
    assert.ok(!flat(renderer.toJSON()).includes('已自动生成'))
    assert.equal(await pressKey(input(), { shiftKey: true }), 0, 'Shift + Enter 交由浏览器插入换行')
    assert.equal(await pressKey(input(), { nativeEvent: { keyCode: 229 } }), 0, '输入法确认不启动流程')
    assert.deepEqual(posted, [])
    assert.equal(await pressKey(input()), 1)
    await settle()
    // 提交时才带上完整原文请求一次标题，结果直接进 start payload。
    assert.deepEqual(prepareCalls, [{ workspaceId: hubId('prepare-on-start-member'), brief: raw }])
    assert.ok(prepareSignals[0] && typeof prepareSignals[0].addEventListener === 'function', '标题请求必须挂上可中止的 signal')
    assert.deepEqual(sessions, ['D:/repo/prepare-on-start'])
    const start = posted.filter((item) => item.action === 'start')
    assert.equal(start.length, 1)
    assert.deepEqual(start[0].payload, { title: '模型标题', preset: 'fast', brief: raw })
    // 下一个界面（工作区里的当前流程卡片）展示的就是这次提交的标题与原文：锚定卡片内的节点，不做全文包含匹配。
    flowsById.set(hubId('prepare-on-start-member'), [{ id: 'flow-prepare', title: '模型标题', brief: raw, stage: 'S1', stageLabel: '需求分析', finished: false, cancelled: false }])
    await click(buttonByText(renderer.toJSON(), '刷新'))
    const current = nodeByClass(renderer.toJSON(), 'fg-hub-section fg-workspace-card fg-current-flow')
    assert.ok(current, '工作区要渲染当前流程卡片')
    assert.deepEqual(findTags(current, 'h3').map((node) => texts(node).join('')), ['模型标题'])
    const summaryNodes = findTags(current, 'p').filter((node) => String(node.props.className).includes('fg-requirement-text'))
    assert.equal(texts(summaryNodes[0]).join(''), raw, '卡片里的需求正文就是这次提交的原文')
  } finally { prepareHandler = null; await act(async () => { renderer.unmount() }) }
})

await check('标题生成超时被中止后照常启动，不提示错误也不卡按钮', async () => {
  resetHub([emptyMember('prepare-timeout')]); posted = []
  const aborted = []
  // 宿主一直不回：只有客户端自己的期限能收掉这次请求。
  let missingSignal = false
  prepareHandler = (body, init) => new Promise((resolve, reject) => {
    const signal = init && init.signal
    // 生产代码一旦不再传 signal，这里如实记下，最后由明确的断言失败收场，而不是抛 TypeError。
    if (!signal || typeof signal.addEventListener !== 'function') { missingSignal = true; return }
    signal.addEventListener('abort', () => { aborted.push(1); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })) })
  })
  const sessions = []
  const renderer = await renderHub({ sessionForWorkspace: async (path) => { sessions.push(path); return 'timeout-session' } })
  const realSetTimeout = globalThis.setTimeout
  const realWarn = console.warn
  // 期限值写成字面量：拿生产常量当基准再断言它自己被用过，改坏两边一起变，断言永远不会红。
  // 9000 是 AC-6 写死的口径（宿主 6000ms + 3 秒余量）。
  const prepareTimeoutMs = 9000
  assert.equal(plugin.constants.prepareTimeoutMs, prepareTimeoutMs, '客户端标题期限必须是 9000ms')
  const timerDelays = []
  const warns = []
  globalThis.setTimeout = (fn, ms, ...args) => {
    timerDelays.push(ms)
    return realSetTimeout(fn, ms === prepareTimeoutMs ? 0 : ms, ...args)
  }
  console.warn = (...args) => { warns.push(args.join(' ')) }
  const raw = '超时原文标题\n\n  保留缩进'
  try {
    await click(buttonByText(renderer.toJSON(), 'prepare-timeout'))
    await changeValue(fieldByAria(renderer.toJSON(), '需求原文'), raw)
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    await act(async () => { await new Promise((resolve) => realSetTimeout(resolve, 20)) })
    assert.equal(missingSignal, false, '标题请求必须带可中止的 signal')
    assert.ok(timerDelays.includes(prepareTimeoutMs), '标题请求必须按 9000ms 设一次期限')
    assert.deepEqual(aborted, [1], '超时后必须 abort 在飞的标题请求')
    assert.equal(prepareSignals[0].aborted, true)
    // 启动已经发出（草稿随之清空、按钮回到空需求的禁用态），关键是没有停在「正在启动…」。
    assert.ok(!flat(renderer.toJSON()).includes('正在启动…'), '按钮不能卡在启动中')
    assert.ok(!flat(renderer.toJSON()).includes('自动生成暂不可用'))
    const start = posted.filter((item) => item.action === 'start')
    assert.equal(start.length, 1)
    assert.deepEqual(start[0].payload, { title: '超时原文标题', preset: 'fast', brief: raw })
    assert.deepEqual(sessions, ['D:/repo/prepare-timeout'])
    assert.deepEqual(warns, ['[dsh-flowgate] 自动生成标题回落到原文派生：timeout'], '降级原因要留在诊断日志里')
  } finally { globalThis.setTimeout = realSetTimeout; console.warn = realWarn; prepareHandler = null; await act(async () => { renderer.unmount() }) }
})

await check('换不到会话时立即收掉在飞的标题请求，且不当作降级记日志', async () => {
  resetHub([emptyMember('prepare-cancel')]); posted = []
  const aborted = []
  let missingSignal = false
  prepareHandler = (body, init) => new Promise((resolve, reject) => {
    const signal = init && init.signal
    if (!signal || typeof signal.addEventListener !== 'function') { missingSignal = true; return }
    signal.addEventListener('abort', () => { aborted.push(1); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })) })
  })
  const renderer = await renderHub({ sessionForWorkspace: async () => { throw new Error('工作区目录已不存在') } })
  const realSetTimeout = globalThis.setTimeout
  const realWarn = console.warn
  const warns = []
  console.warn = (...args) => { warns.push(args.join(' ')) }
  try {
    await click(buttonByText(renderer.toJSON(), 'prepare-cancel'))
    await changeValue(fieldByAria(renderer.toJSON(), '需求原文'), '换不到会话的原文')
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    await act(async () => { await new Promise((resolve) => realSetTimeout(resolve, 20)) })
    assert.equal(missingSignal, false, '标题请求必须带可中止的 signal')
    // 会话解析抛错也走同一条收网路径：请求被 abort，而不是继续在飞白耗一次模型。
    assert.deepEqual(aborted, [1], '解析会话抛错也必须收掉在飞的标题请求')
    assert.equal(posted.filter((item) => item.action === 'start').length, 0)
    assert.ok(flat(renderer.toJSON()).includes('工作区目录已不存在'), '换不到会话要把原因显示出来')
    assert.ok(!flat(renderer.toJSON()).includes('正在启动…'), '按钮不能卡在启动中')
    assert.deepEqual(warns, [], '调用方主动取消不是降级，不该写诊断日志')
  } finally { globalThis.setTimeout = realSetTimeout; console.warn = realWarn; prepareHandler = null; await act(async () => { renderer.unmount() }) }
})

await check('切换工作区各自保留启动草稿，返回原目录仍在且不发标题请求', async () => {
  resetHub([emptyMember('prepare-alpha'), emptyMember('prepare-beta')])
  const renderer = await renderHub()
  try {
    await click(buttonByText(renderer.toJSON(), 'prepare-alpha'))
    await changeValue(fieldByAria(renderer.toJSON(), '需求原文'), '甲目录原文')
    assert.equal(prepareCalls.length, 0)
    await click(buttonByText(renderer.toJSON(), '工作区列表'))
    await click(buttonByText(renderer.toJSON(), 'prepare-beta'))
    assert.equal(fieldByAria(renderer.toJSON(), '需求原文').props.value, '')
    await changeValue(fieldByAria(renderer.toJSON(), '需求原文'), '乙目录原文')
    await click(buttonByText(renderer.toJSON(), '工作区列表'))
    await click(buttonByText(renderer.toJSON(), 'prepare-alpha'))
    assert.equal(fieldByAria(renderer.toJSON(), '需求原文').props.value, '甲目录原文')
    assert.equal(prepareCalls.length, 0)
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('超20000字符保留完整输入并拒绝标题请求和启动', async () => {
  resetHub([emptyMember('prepare-limit')]); posted = []
  const sessions = []
  const renderer = await renderHub({ sessionForWorkspace: async (path) => { sessions.push(path); return 'unused' } })
  try {
    await click(buttonByText(renderer.toJSON(), 'prepare-limit'))
    const raw = '长'.repeat(20001)
    await changeValue(fieldByAria(renderer.toJSON(), '需求原文'), raw)
    assert.equal(fieldByAria(renderer.toJSON(), '需求原文').props.value, raw)
    assert.ok(flat(renderer.toJSON()).includes('原文未被截断'))
    assert.equal(buttonByText(renderer.toJSON(), '开始需求分析').props.disabled, true)
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    assert.deepEqual(prepareCalls, []); assert.deepEqual(sessions, []); assert.deepEqual(posted, [])
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('标题生成失败静默回落到本地标题，重复点击只启动一次', async () => {
  resetHub([emptyMember('prepare-fallback')]); posted = []
  prepareHandler = () => response({ error: '模型暂不可用' }, 503)
  const realWarn = console.warn
  const warns = []
  console.warn = (...args) => { warns.push(args.join(' ')) }
  const sessions = []
  let resolveSession
  const renderer = await renderHub({ sessionForWorkspace: (path) => { sessions.push(path); return new Promise((resolve) => { resolveSession = resolve }) } })
  try {
    await click(buttonByText(renderer.toJSON(), 'prepare-fallback'))
    const raw = '  原文标题\r\n\r\n\r\n  保留原文缩进  '
    await changeValue(fieldByAria(renderer.toJSON(), '需求原文'), raw)
    // 失败不提示错误、不在表单里回显生成结果，原文原样保留。
    assert.equal(fieldByAria(renderer.toJSON(), '需求原文').props.value, raw)
    assert.ok(!flat(renderer.toJSON()).includes('自动生成暂不可用'))
    assert.ok(!flat(renderer.toJSON()).includes('本地整理'))
    const button = buttonByText(renderer.toJSON(), '开始需求分析')
    await act(async () => { button.props.onClick(); button.props.onClick() })
    assert.deepEqual(sessions, ['D:/repo/prepare-fallback'])
    assert.deepEqual(prepareCalls, [{ workspaceId: hubId('prepare-fallback-member'), brief: raw }])
    await act(async () => { resolveSession('prepared-session') })
    const start = posted.filter((item) => item.action === 'start')
    assert.equal(start.length, 1)
    assert.deepEqual(start[0].payload, { title: '原文标题', preset: 'fast', brief: raw })
    // 宿主返回错误与真超时是两种原因，日志要能区分，不能都写成 timeout。
    assert.deepEqual(warns, ['[dsh-flowgate] 自动生成标题回落到原文派生：unavailable'], '宿主不可用不能被记成超时')
  } finally { console.warn = realWarn; prepareHandler = null; await act(async () => { renderer.unmount() }) }
})

await check('进行中只展示需求原文，详情取最新view而非打开时快照', async () => {
  const flow = { ...alphaMember.flows[0], sessionId: 'sess-latest-requirement', brief: '快照旧原文', summary: '快照旧整理稿' }
  resetHub([{ ...alphaMember, flows: [flow] }])
  currentView = baseView('S2', { title: '最新流程标题', brief: '  最新原文\n  保留缩进  ', summary: '最新整理稿\n第二条验收' })
  const renderer = await renderHub()
  try {
    await click(buttonByText(renderer.toJSON(), 'alpha'))
    const current = nodeByClass(renderer.toJSON(), 'fg-hub-section fg-workspace-card fg-current-flow')
    assert.ok(current, '主区应有当前流程卡片')
    assert.equal(findTags(nodeByClass(current, 'fg-requirement'), 'p')[0].children.join(''), '快照旧原文')
    assert.ok(!flat(current).includes('快照旧整理稿'), '旧整理稿字段不再出现在界面上')
    await click(buttonByText(renderer.toJSON(), '继续流程'))
    const detail = nodeByClass(renderer.toJSON(), 'fg-flow-requirement')
    assert.ok(flat(detail).includes('最新流程标题'))
    assert.ok(!flat(detail).includes('快照旧整理稿'))
    assert.ok(!flat(detail).includes('快照旧原文'))
    const paragraphs = findTags(detail, 'p')
    assert.equal(paragraphs.length, 1, '只展示一段需求原文')
    assert.equal(paragraphs[0].children.join(''), currentView.brief)
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('旧流程带summary字段也只展示brief，不再出现整理稿', async () => {
  currentView = baseView('S2', { brief: '旧需求第一行\n第二行', summary: '旧版整理稿残留' })
  const renderer = await render(FlowDetail, {})
  try {
    const detail = nodeByClass(renderer.toJSON(), 'fg-flow-requirement')
    assert.equal(findTags(detail, 'p')[0].children.join(''), currentView.brief)
    assert.ok(!flat(detail).includes('旧版整理稿残留'), '旧快照的整理稿字段一律忽略')
    assert.equal(findTags(detail, 'details').length, 0, '不再有「查看需求原文」的折叠块')
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('长需求原文可展开和收起全文，按钮关联正文', async () => {
  const brief = '  未整理原文\n' + '原始约束'.repeat(220) + '  '
  currentView = baseView('S2', { brief, summary: '这份整理稿不该出现' })
  const renderer = await render(FlowDetail, {})
  try {
    let requirement = nodeByClass(renderer.toJSON(), 'fg-requirement')
    let paragraph = findTags(requirement, 'p')[0]
    const preview = paragraph.children.join('')
    assert.ok(preview.length <= 241)
    assert.ok(preview.endsWith('…'))
    assert.ok(!flat(requirement).includes('这份整理稿不该出现'))
    const expand = buttonByText(requirement, '展开全文')
    assert.equal(expand.props['aria-expanded'], false)
    assert.equal(expand.props['aria-controls'], paragraph.props.id)
    await click(expand)
    requirement = nodeByClass(renderer.toJSON(), 'fg-requirement')
    paragraph = findTags(requirement, 'p')[0]
    assert.equal(paragraph.children.join(''), brief)
    assert.equal(buttonByText(requirement, '收起').props['aria-expanded'], true)
    await click(buttonByText(requirement, '收起'))
    assert.equal(findTags(nodeByClass(renderer.toJSON(), 'fg-requirement'), 'p')[0].children.join(''), preview)
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('历史行直接呈现需求原文，旧记录的整理稿字段被忽略', async () => {
  resetHub([{ ...idleAlphaMember, flows: [
    { ...idleAlphaMember.flows[0], summary: '整理后的可见历史摘要\n含验收标准', brief: '历史行里应显示的旧原文' },
    { ...idleAlphaMember.flows[1], brief: '没有整理稿时的旧需求摘要' },
  ] }])
  const renderer = await renderHub()
  try {
    await click(buttonByText(renderer.toJSON(), 'alpha'))
    const rows = findTags(renderer.toJSON(), 'button').filter((node) => node.props.className === 'fg-flow-row')
    assert.equal(rows.length, 2)
    const summaries = rows.map((row) => nodeByClass(row, 'fg-flow-summary').children.join(''))
    assert.deepEqual(summaries, ['历史行里应显示的旧原文', '没有整理稿时的旧需求摘要'])
    assert.ok(!summaries[0].includes('整理后的可见历史摘要'))
  } finally { await act(async () => { renderer.unmount() }) }
})

// 只实现模态框使用的选择器，保留渲染后的DOM顺序与焦点身份。
function focusDomOf(tree) {
  const nodes = []
  const append = (source, parentElement = null) => {
    if (!source || typeof source !== 'object') return null
    const node = { tagName: source.type, props: source.props, disabled: source.props?.disabled, parentElement, children: [],
      focus() { card.activeElement = node } }
    nodes.push(node)
    for (const child of source.children || []) { const element = append(child, node); if (element) node.children.push(element) }
    return node
  }
  const card = append(tree)
  card.querySelectorAll = (selector) => nodes.slice(1).filter((node) => selector.split(',').some((part) => {
    const value = part.trim()
    if (['button', 'input', 'select', 'textarea', 'summary'].includes(value)) return node.tagName === value
    if (value === 'a[href]') return node.tagName === 'a' && node.props.href !== undefined
    if (value === '[tabindex]:not([tabindex="-1"])') return node.props.tabIndex !== undefined && node.props.tabIndex !== -1
    if (value === 'details > summary:first-of-type:not([tabindex="-1"])') {
      return node.tagName === 'summary' && node.props.tabIndex !== -1 && node.parentElement?.tagName === 'details'
        && node.parentElement.children.find((child) => child.tagName === 'summary') === node
    }
    return false
  }))
  return card
}

await check('延迟保存禁用控件时原生summary仍参与Tab与Shift+Tab首尾回绕', async () => {
  const member = emptyMember('saving-focus')
  resetHub([member])
  let release
  ruleHandler = (body) => Object.hasOwn(body, 'stages') ? new Promise((resolve) => { release = resolve }) : response({ rules: workspaceRules(body.workspaceId) })
  const renderer = await renderHub()
  try {
    await click(buttonByText(renderer.toJSON(), 'saving-focus'))
    await openWorkspaceRules(renderer, 'S1')
    await click(buttonByText(ruleDialog(renderer), '保存规则'))
    const dialog = ruleDialog(renderer)
    assert.ok(buttons(dialog).every((button) => button.props.disabled), '延迟保存期间所有按钮均禁用')
    assert.ok([...findTags(dialog, 'input'), ...findTags(dialog, 'select')].every((node) => node.props.disabled))
    const card = focusDomOf(dialog)
    const summaries = card.querySelectorAll('summary')
    assert.equal(summaries.length, 2, '夹具应提供两个仍可展开的原生summary')
    let prevented = 0
    const tab = (target, shiftKey) => dialog.props.onKeyDown({ key: 'Tab', target, currentTarget: card, shiftKey, preventDefault() { prevented += 1 } })
    const [first, last] = summaries
    last.focus(); tab(last, false)
    assert.equal(prevented, 1)
    assert.equal(card.activeElement, first, '末个summary按Tab应回到首个summary')
    tab(first, true)
    assert.equal(prevented, 2)
    assert.equal(card.activeElement, last, '首个summary按Shift+Tab应回到末个summary')
    card.focus(); tab(card, true)
    assert.equal(prevented, 3)
    assert.equal(card.activeElement, last, '从dialog反向Tab仍应留在summary序列内')
    await act(async () => { pressEscape() })
    assert.ok(ruleDialog(renderer), '正在保存时Esc不应卸载弹窗')
    await act(async () => { release(response({ rules: workspaceRules(member.id) })) })
    assert.equal(ruleDialog(renderer), null)
  } finally {
    if (release) await act(async () => { release(response({ rules: workspaceRules(member.id) })) })
    ruleHandler = null
    await act(async () => { renderer.unmount() })
  }
})

// ---------------------------------------------------------------------------
// 客户端契约与诊断：这些是逻辑及数值替身测试，不代表真实浏览器布局已验证。
// ---------------------------------------------------------------------------

function acceptanceOf(statuses) {
  const items = statuses.map((status, index) => ({ id: 'AC-' + (index + 1), when: '输入 ' + index, then: '输出 ' + index,
    method: '独立浏览器测量', procedure: '选择目标并比较边界', status, summary: '测量记录 ' + index, citations: [{ file: 'src/ui.js', line: 12 + index, anchor: 'assert.equal(view, ' + index + ')' }], command: 'node test/ui.test.mjs', exitCode: 0, artifact: 'layout-' + index + '.json', version: 'v1', reason: status === 'uncovered' ? '缺少真实浏览器' : '' }))
  const counts = { total: items.length, pending: 0, pass: 0, fail: 0, uncovered: 0 }
  for (const item of items) counts[item.status] += 1
  return { version: 'v1', items, counts }
}

await check('验收表展示方法步骤、逐项状态、引用与产物', async () => {
  currentView = baseView('S4', { acceptance: acceptanceOf(['pass', 'fail', 'uncovered', 'pending']) })
  const tree = (await render(FlowDetail, {})).toJSON()
  assert.equal(findTags(tree, 'table').length, 1)
  for (const text of ['独立浏览器测量', '选择目标并比较边界', '测量记录 0', 'src/ui.js:12', 'assert.equal(view, 0)', '命令：node test/ui.test.mjs · 退出码 0', 'layout-0.json', '未通过', '未覆盖', '待验证', '缺少真实浏览器']) assert.ok(flat(tree).includes(text), text)
})

await check('scope展示冻结的验证方法和步骤', async () => {
  currentView = baseView('S2')
  currentView.scope.acceptance[0] = { ...currentView.scope.acceptance[0], method: 'API 请求', procedure: '先过期再请求接口' }
  const text = flat((await render(FlowDetail, {})).toJSON())
  assert.ok(text.includes('验证方法：API 请求'))
  assert.ok(text.includes('验证步骤：先过期再请求接口'))
})

await check('N20 环境受限结项采用服务端文案并提交当前报告 ID', async () => {
  currentView = baseView('S4', {
    waiting: true,
    test: { id: 'test-current' },
    closureDecision: { testId: 'test-current', kind: 'accepted_with_gaps', requiresUncovered: false, requiresExcluded: true },
  })
  posted = []
  const renderer = await render(FlowDetail, {})
  await click(buttonByText(renderer.toJSON(), '结束流程'))
  assert.equal(posted.length, 0)
  await click(buttonByText(renderer.toJSON(), '确认结束流程'))
  const payload = posted.find((item) => item.action === 'gate').payload
  assert.equal(payload.testId, 'test-current')
  assert.equal(payload.acceptExcluded, true)
  assert.notEqual(payload.acceptUncovered, true)
})

await check('S4未全通过时按钮标出需确认，两步确认后才提交例外结项', async () => {
  // 按钮文案统一成一个短词：缺口性质由旁边的账本行说明，不再把三种长句塞进按钮。
  for (const statuses of [['pass', 'uncovered'], ['pending'], ['fail', 'uncovered']]) {
    currentView = baseView('S4', { waiting: true, acceptance: acceptanceOf(statuses) })
    posted = []
    const renderer = await render(FlowDetail, {})
    // R9：有缺口时按钮同样叫「结束流程」——第一次点击只摊开清单，第二次才投递。
    assert.ok(buttons(renderer.toJSON()).some((node) => flat(node) === '结束流程'), '有缺口时也给结束流程')
    await click(buttonByText(renderer.toJSON(), '结束流程'))
    assert.equal(posted.length, 0, '第一次点击只展开缺口，不发请求')
    await click(buttonByText(renderer.toJSON(), '确认结束流程'))
    const payload = posted.find((item) => item.action === 'gate').payload
    assert.equal(payload.acceptUncovered, true)
    assert.equal(payload.acceptanceNote, undefined)
    assert.deepEqual(currentView.acceptance.items.map((item) => item.status), statuses)
  }
})

await check('S4 缺少证据时留空采用系统判定，改写必须说清缺什么（E2E-05）', async () => {
  currentView = baseView('S4', {
    waiting: true,
    acceptance: acceptanceOf(['pass', 'uncovered']),
    evidenceState: [
      { id: 'AC-1', status: 'verified' },
      { id: 'AC-2', status: 'missing', reason: '未取得当前版本的布局回执' },
    ],
    test: { id: 'test-missing-evidence' },
    closureDecision: { testId: 'test-missing-evidence', kind: 'accepted_with_gaps', requiresUncovered: true, requiresExcluded: false },
  })
  posted = []
  const renderer = await render(FlowDetail, {})
  const tree = () => renderer.toJSON()
  assert.match(flat(tree()), /缺少证据/)
  // R9：按钮只有一个名字，缺证条目靠点下去先摊开清单来拦，而不是靠文案改口。
  assert.ok(buttons(tree()).some((node) => flat(node) === '结束流程'), '有缺证条目时也给结束流程')
  await click(buttonByText(tree(), '结束流程'))
  assert.equal(posted.length, 0, '第一次点击只摊开缺口，不投递')
  assert.match(flat(tree()), /这些项目不会被标记为通过/)
  const confirm = () => buttonByText(tree(), '确认结束流程')
  const reasonFields = () => findTags(tree(), 'input').filter((node) => node.props['aria-label']?.endsWith('未覆盖原因'))
  assert.deepEqual(reasonFields().map((node) => node.props['aria-label']), ['AC-2 未覆盖原因'])
  assert.equal(reasonFields()[0].props.value, '')
  // 留空 = 采用上面的系统判定：用户不需要生产信息，只需要核对它是否属实。
  assert.equal(confirm().props.disabled, false)
  await changeValue(reasonFields()[0], '   ')
  assert.equal(confirm().props.disabled, false)
  // 一旦改写，就必须写出缺的是什么；一句话搪塞不算说明。
  await changeValue(reasonFields()[0], '退了很多次了')
  assert.equal(confirm().props.disabled, true)
  assert.match(flat(tree()), /说不清为什么没有覆盖/)
  await changeValue(reasonFields()[0], '当前宿主无法采集布局回执')
  assert.equal(confirm().props.disabled, false)
  await click(confirm())
  const actions = posted.filter((item) => item.action === 'gate')
  assert.equal(actions.length, 1)
  assert.equal(actions[0].payload.decision, 'pass')
  assert.equal(actions[0].payload.testId, 'test-missing-evidence')
  assert.equal(actions[0].payload.acceptUncovered, true)
  assert.deepEqual(actions[0].payload.uncoveredReasons, { 'AC-2': '当前宿主无法采集布局回执' })
})

await check('AC全通过但测试要点未通过时仍明确接受例外', async () => {
  for (const result of ['fail', 'uncovered', 'excluded']) {
    currentView = baseView('S4', { waiting: true, acceptance: acceptanceOf(['pass']), test: { directions: [{ id: 'smoke', points: [{ point: '独立验证', result }] }] } })
    posted = []
    const renderer = await render(FlowDetail, {})
    await click(buttonByText(renderer.toJSON(), '结束流程'))
    assert.equal(posted.length, 0)
    await click(buttonByText(renderer.toJSON(), '确认结束流程'))
    assert.equal(posted.find((item) => item.action === 'gate').payload.acceptUncovered, true)
  }
})

await check('测试要点 failed: 0 但 AC 一条没过时，两套账分别显示', async () => {
  // 这正是真实流程里出现过的那种：测试要点没有 fail，但 AC 0 通过 / 3 未覆盖。
  // 只报「失败 0 项」会让人以为没事，所以两套数字必须并排出现。
  currentView = baseView('S4', {
    waiting: true,
    acceptance: acceptanceOf(['uncovered', 'uncovered', 'uncovered']),
    test: { failed: 0, directions: [{ id: 'smoke', name: '冒烟验证', points: [{ point: '主路径可用', result: 'uncovered' }] }] },
  })
  posted = []
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  assert.match(flat(tree), /验收标准：通过 0 · 未通过 0 · 未覆盖 3 · 环境受限 0 · 待验证 0（共 3 条）/)
  assert.match(flat(tree), /测试要点：通过 0 · 失败 0 · 未覆盖 1 · 环境受限 0（共 1 个）/)
  // 结束方式必须自成一档，不能读成「全部验收通过」。
  assert.ok(buttons(tree).some((node) => flat(node) === '结束流程'))
  assert.ok(hasButton(tree, '结束流程'))
  await click(buttonByText(tree, '结束流程'))
  const confirmBtn = buttonByText(renderer.toJSON(), '确认结束流程')
  assert.equal(confirmBtn.props.disabled, false, '缺口已摊开，确认即接受')
  await click(buttonByText(renderer.toJSON(), '确认结束流程'))
  assert.equal(posted.find((item) => item.action === 'gate').payload.acceptUncovered, true)
})

await check('流程以带缺口方式结束后，门禁卡显示缺口而不是绿色已完成', async () => {
  currentView = baseView('S4', {
    finished: true,
    closure: { kind: 'accepted_with_gaps', counts: { total: 3, pass: 0, fail: 0, uncovered: 3, pending: 0 }, pointCounts: { total: 1, pass: 0, fail: 0, uncovered: 1, excluded: 0 }, note: '真实浏览器不可用' },
  })
  const tree = (await render(FlowDetail, {})).toJSON()
  assert.ok(hasButton(tree, '带缺口结束') === false, '结束方式用徽标呈现，不是可点按钮')
  assert.match(flat(tree), /带缺口结束/)
  assert.match(flat(tree), /验收标准 0 通过 \/ 0 未通过 \/ 3 未覆盖（共 3 条）/)
  assert.match(flat(tree), /用户补充的接受原因：真实浏览器不可用/)
  const gate = nodeByLabel(tree, '出口门禁')
  assert.ok(gate, '门禁卡必须存在')
  assert.ok(!flat(gate).includes('流程已结束'), '带缺口结束不能只写「流程已结束」，那句话和全部通过没区别')
  assert.ok(!flat(gate).includes('已完成'), '带缺口结束不能显示成绿色已完成')
})

await check('S4全部通过时沿用原按钮且不发送例外许可', async () => {
  currentView = baseView('S4', { waiting: true, acceptance: acceptanceOf(['pass']),
    closureDecision: { testId: 'test-clean', kind: 'passed', requiresUncovered: false, requiresExcluded: false } })
  posted = []
  const renderer = await render(FlowDetail, {})
  await click(buttonByText(renderer.toJSON(), '结束流程'))
  const payload = posted.find((item) => item.action === 'gate').payload
  assert.equal(payload.acceptUncovered, undefined)
  assert.equal(payload.acceptExcluded, undefined)
  assert.equal(payload.testId, 'test-clean')
})

await check('退回开发不再要求用户写说明，原因由宿主按未通过项生成', async () => {
  // 退回原因服务端已经知道（remediationList 按 AC 列出未通过项）：
  // 再让用户重述一遍，只是把系统已知的事变成一道必填题。
  // S3：任何情况都能退回修复；S4 只有带缺口时才有可修的东西。
  const cases = [
    ['S3', {}],
    ['S4', { acceptance: { items: [{ id: 'AC-1', status: 'fail', reason: '返回 500' }], counts: { total: 1, pass: 0, fail: 1, uncovered: 0, pending: 0 } } }],
  ]
  for (const [stage, patch] of cases) {
    currentView = baseView(stage, { waiting: true, ...patch })
    posted = []
    const renderer = await render(FlowDetail, {})
    const fields = findTags(renderer.toJSON(), 'textarea').filter((node) => node.props['aria-label'] === '退回说明（可选）')
    assert.equal(fields.length, 0, stage + ' 不该再有退回说明输入框')
    await click(buttonByText(renderer.toJSON(), '退回开发修复'))
    const payload = posted.find((item) => item.action === 'gate').payload
    assert.equal(payload.to, 'S2')
    assert.equal(payload.note, undefined, '不再附带用户手写的退回说明')
  }
})

await check('N01 空回退账 last 为 {} 时不冒充退回单', async () => {
  // last 永远是对象，空记录是 {}（N01）。渲染层必须看单据自己的字段，不能只看对象真假——
  // 否则没有回退记录时，界面会凭空多出一条「退回 · 原因」的空说明。
  const remediation = { reason: 'test-rejected', note: '', items: [{ ac: 'AC-1', summary: '补空账断言', source: 'test', severity: 'MAJOR', status: 'pending' }], advisories: [] }
  const emptyRollbacks = { total: 0, byTrigger: {}, byReason: {}, skipped: 0, last: {}, log: [] }
  currentView = baseView('S2', { remediation, rollbacks: emptyRollbacks })
  const emptyText = flat((await render(FlowDetail, {})).toJSON())
  assert.ok(emptyText.includes('测试未通过'), emptyText)
  assert.equal(emptyText.includes('退回 · 测试未通过'), false, 'last 为 {} 时不能拼出触发方')
  assert.equal(emptyText.includes('（RB-'), false, 'last 为 {} 时不能拼出退回单号')
  // 反例：真有一张单据时这些字段必须照常显示，不能把判空写成永远不显示。
  const last = { id: 'RB-1', at: '2026-11-17T09:20:00Z', from: 'S4', to: 'S2', trigger: 'test', reason: 'test-rejected', note: '补空账断言', evidence: ['AC-1 未覆盖'], redirected: false }
  currentView = baseView('S2', { remediation, rollbacks: { ...emptyRollbacks, total: 1, last, log: [last] } })
  const filledText = flat((await render(FlowDetail, {})).toJSON())
  assert.ok(filledText.includes('测试退回 · 测试未通过（RB-1）'), filledText)
  assert.ok(filledText.includes('依据：AC-1 未覆盖'), filledText)
})
await check('S2展示自动修复清单与建议数量', async () => {
  currentView = baseView('S2', { remediation: { reason: '验收未覆盖', note: '补真实测量', items: [{ ac: 'AC-1', summary: '修正对齐边界', source: 'test', severity: 'MAJOR', status: 'pending' }], advisories: [{}] } })
  const text = flat((await render(FlowDetail, {})).toJSON())
  for (const wanted of ['本轮修复清单', '验收未覆盖', '补真实测量', '修正对齐边界', '另有 1 条建议']) assert.ok(text.includes(wanted), text)
})

await check('零阻塞仍显示完整严重度与未覆盖AC，fast只折叠余项', async () => {
  const findings = Array.from({ length: 5 }, (_, index) => ({ severity: 'MINOR', summary: 'minor-' + index, file: 'src/auth/session.ts', ac: 'AC-1', acMatched: true, fileInScope: true }))
  currentView = baseView('S3', { acceptance: acceptanceOf(['uncovered']), review: { counts: { total: 5, critical: 0, major: 0, minor: 5, blocking: 0, advisories: 5, unscoped: 0 }, angles: [{ id: 'correctness', name: '正确性', verdict: 'advisory', findings }] } })
  const tree = (await render(FlowDetail, {})).toJSON()
  const text = flat(tree)
  for (const wanted of ['无阻塞项', '共 5 条发现', 'MINOR 5', '未覆盖 1', '共 1 个角度', '展开其余 2 条发现', 'minor-4']) assert.ok(text.includes(wanted), text)
  const details = findTags(tree, 'details').find((node) => flat(node).includes('展开其余'))
  assert.ok(details && !details.props.open, '余项使用原生details折叠，所有发现仍在树内')
  assert.equal(findTags(details, 'div').filter((node) => node.props.className === 'fg-item fg-finding').length, 2)
})

await check('摘要分开实现验证生效执行，技术哈希仅在诊断详情内', async () => {
  currentView = baseView('S2', { acceptance: acceptanceOf(['uncovered']), runtime: { status: 'unverified', hostRevision: 'host-hash', expectedClientRevision: 'client-hash' }, snapshot: { id: 'snapshot-hash', complete: false, files: [], errors: ['读取失败'] }, stageSummary: { implementation: { status: 'complete', text: '已完成实现' }, verification: acceptanceOf(['uncovered']).counts, runtime: { status: 'unverified', text: '页面尚未核对' }, execution: { status: 'idle', text: '等待独立验证' }, review: { total: 3 }, test: { total: 3 } } })
  const tree = (await render(FlowDetail, {})).toJSON()
  for (const text of ['实现：', '验证：', '生效：', '执行：', '已完成实现', '页面尚未核对', '等待独立验证', '采集不完整', '读取失败', '评审：3 个角度']) assert.ok(flat(tree).includes(text), text)
  const diagnostics = findTags(tree, 'details').find((node) => flat(node).includes('技术诊断'))
  assert.ok(flat(diagnostics).includes('host-hash'))
  assert.ok(!diagnostics.props.open)
})

await check('客户端上报实际factory的SHA-256，唯一标记可供宿主提取', async () => {
  const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.equal(source.split('/* flowgate-factory:start */').length, 2)
  assert.equal(source.split('/* flowgate-factory:end */').length, 2)
  const declared = source.split('/* flowgate-factory:start */')[1].split('/* flowgate-factory:end */')[0].trim()
  const expected = createHash('sha256').update(clientFactory.toString().replaceAll('\r\n', '\n')).digest('hex')
  assert.equal(createHash('sha256').update(declared.replaceAll('\r\n', '\n')).digest('hex'), expected)
  const originalFetch = globalThis.fetch
  const calls = []
  try {
    currentView = baseView('S2')
    globalThis.fetch = async (url, init) => { calls.push(String(url)); return originalFetch(url, init) }
    await render(FlowDetail, {})
    assert.ok(calls.some((url) => new URL(url, 'http://localhost').searchParams.get('clientRevision') === expected))
  } finally { globalThis.fetch = originalFetch }
})

await check('布局probe使用真实数值接口，覆盖对齐失败、容差与缺失能力', async () => {
  const originalFetch = globalThis.fetch
  const previousQuery = document.querySelectorAll
  const previousStyle = window.getComputedStyle
  const expected = createHash('sha256').update(clientFactory.toString().replaceAll('\r\n', '\n')).digest('hex')
  const sessionId = 'layout-probe-session'
  let right = 300
  const pageId = window.__DSH_FLOWGATE_DIAGNOSTICS__.pageId
  const verified = { status: 'verified', clientRevision: expected, expectedClientRevision: expected, pageId, viewport: { width: window.innerWidth, height: window.innerHeight } }
  let runtime = { ...verified }
  const reports = []
  const receipts = []
  let receiptMode = 'valid'
  let version = 'layout-snapshot'
  const owner = { getAttribute: () => sessionId }
  const target = { tagName: 'DIV', closest: () => owner, getRootNode: () => document, getBoundingClientRect: () => ({ left: 20, right }), isConnected: true }
  const reference = { getBoundingClientRect: () => ({ left: 20, right: 300 }), isConnected: true }
  const references = [{ name: '实际输入卡片', selector: '.explicit-input-card' }]
  let styleCalls = 0
  try {
    globalThis.fetch = async (url, init) => {
      if (init?.method === 'POST') {
        assert.equal(String(url), '/api/flowgate/action')
        const body = JSON.parse(init.body)
        assert.equal(body.sessionId, sessionId)
        assert.equal(body.action, 'layout-evidence')
        assert.equal(body.payload.version, version)
        assert.equal(body.payload.pageId, pageId)
        assert.equal(body.payload.clientRevision, expected)
        assert.deepEqual(body.payload.viewport, { width: window.innerWidth, height: window.innerHeight })
        assert.equal(body.payload.measurements.length, 1)
        receipts.push(body.payload)
        if (receiptMode === 'http') return response({}, 503)
        if (receiptMode === 'throw') throw new Error('receipt network unavailable')
        if (receiptMode === 'missing') return response({})
        if (receiptMode === 'resize') window.innerWidth = 900
        return response({ layoutEvidence: { id: 'receipt-' + receipts.length, ...body.payload,
          ...(receiptMode === 'mismatch' ? { pageId: 'other-page' } : {}) } })
      }
      const query = new URL(String(url), 'http://localhost').searchParams
      assert.equal(query.get('clientRevision'), expected)
      assert.equal(query.get('pageId'), pageId)
      assert.equal(Number(query.get('viewportWidth')), window.innerWidth)
      assert.equal(Number(query.get('viewportHeight')), window.innerHeight)
      reports.push({ width: Number(query.get('viewportWidth')), height: Number(query.get('viewportHeight')) })
      return response({ active: true, runtime, snapshot: { id: version } })
    }
    document.querySelectorAll = (selector) => selector === '.fg-hint' ? [target] : selector === '.explicit-input-card' ? [reference] : []
    window.getComputedStyle = () => { styleCalls += 1; return { display: 'block', visibility: 'visible' } }
    const probe = window.__DSH_FLOWGATE_DIAGNOSTICS__.inspectLayout
    let result = await probe({ sessionId, references })
    assert.equal(result.status, 'pass')
    assert.equal(result.pageId, pageId)
    assert.equal(result.runtime.pageId, pageId)
    assert.equal(result.version, version)
    assert.equal(result.evidenceId, 'receipt-1')
    assert.deepEqual(receipts[0].measurements, result.measurements)
    assert.deepEqual(result.viewport, { width: 1280, height: 720, devicePixelRatio: 1 })
    assert.deepEqual(result.measurements[0], { element: '.fg-hint', reference: '实际输入卡片', left: 20, right: 300, referenceLeft: 20, referenceRight: 300 })
    assert.ok(styleCalls >= 2)
    for (receiptMode of ['http', 'throw', 'missing', 'mismatch', 'resize']) {
      const failedReceipt = await probe({ sessionId, references })
      assert.equal(failedReceipt.status, 'uncovered', receiptMode)
      assert.equal(failedReceipt.evidenceId, null)
      window.innerWidth = 1280
    }
    receiptMode = 'valid'
    version = null
    assert.equal((await probe({ sessionId, references })).status, 'uncovered')
    version = 'layout-snapshot'
    const shadowRoot = { querySelectorAll: () => [reference] }
    assert.equal((await probe({ sessionId, element: { ...target, getRootNode: () => shadowRoot }, references })).status, 'pass', '显式元素实例可在其ShadowRoot内测量参照')
    right = 303
    assert.equal((await probe({ sessionId, references })).status, 'fail')
    assert.equal((await probe({ sessionId, references, tolerancePx: 3 })).status, 'pass')
    assert.equal((await probe({ sessionId, references: [] })).status, 'uncovered')
    assert.equal((await probe({ sessionId, references: [{ name: '缺失', selector: '.missing' }] })).status, 'uncovered')
    assert.equal((await probe({ sessionId, element: '.missing', references })).status, 'uncovered')
    assert.equal((await probe({ sessionId, element: { ...target, closest: () => ({ getAttribute: () => 'wrong-session' }) }, references })).status, 'uncovered')
    const select = document.querySelectorAll
    document.querySelectorAll = (selector) => selector === '.fg-hint' ? [target, target] : select(selector)
    assert.equal((await probe({ sessionId, references })).status, 'uncovered')
    document.querySelectorAll = (selector) => selector === '.explicit-input-card' ? [reference, reference] : select(selector)
    assert.equal((await probe({ sessionId, references })).status, 'uncovered')
    document.querySelectorAll = select
    assert.equal((await probe({ sessionId, references, tolerancePx: -1 })).status, 'uncovered')
    assert.equal((await probe({ references })).status, 'uncovered')
    const workingFetch = globalThis.fetch
    globalThis.fetch = async () => response({}, 503)
    assert.equal((await probe({ sessionId, references })).status, 'uncovered')
    globalThis.fetch = workingFetch
    runtime = { ...runtime, status: 'mismatch' }
    assert.equal((await probe({ sessionId, references })).status, 'uncovered')
    runtime = { ...runtime, status: 'verified', expectedClientRevision: 'different-source' }
    assert.equal((await probe({ sessionId, references })).status, 'uncovered')
    runtime = { ...verified, pageId: 'another-page-instance' }
    assert.equal((await probe({ sessionId, references })).status, 'uncovered')
    runtime = { ...verified, pageId: undefined }
    assert.equal((await probe({ sessionId, references })).status, 'uncovered')
    runtime = { ...verified, viewport: undefined }
    assert.equal((await probe({ sessionId, references })).status, 'uncovered')
    runtime = { ...verified }
    right = 300
    window.innerWidth = 1024
    assert.equal((await probe({ sessionId, references })).status, 'uncovered')
    const reportCount = reports.length
    runtime = { ...verified, viewport: { width: 1024, height: 720 } }
    assert.equal((await probe({ sessionId, references })).status, 'pass')
    assert.equal(reports.length, reportCount + 1, '视口变化后每次测量必须重新pull')
    assert.deepEqual(reports.at(-1), { width: 1024, height: 720 })
    window.innerWidth = 1280
    window.getComputedStyle = undefined
    assert.equal((await probe({ sessionId, references })).status, 'uncovered')
  } finally {
    globalThis.fetch = originalFetch
    document.querySelectorAll = previousQuery
    window.getComputedStyle = previousStyle
    window.innerWidth = 1280
  }
})

await check('无WebCrypto时正常拉取且诊断未核对，不伪造指纹', async () => {
  const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  let isolatedPlugin
  const urls = []
  const isolatedWindow = { getComputedStyle: () => ({ display: 'block' }), __ModuleLoader__: { load(entry) { isolatedPlugin = entry.factory(require) } } }
  vm.runInNewContext(source, { window: isolatedWindow, document, crypto: undefined, TextEncoder, fetch: async (url) => { urls.push(String(url)); return response(baseView('S2', { runtime: { status: 'unverified' } })) }, setInterval, clearInterval })
  const renderer = await render(isolatedPlugin.components.FlowDetail, {})
  try {
    const probe = await isolatedWindow.__DSH_FLOWGATE_DIAGNOSTICS__.inspectLayout({ sessionId: 'no-crypto', references: [{ name: 'ref', selector: '.ref' }] })
    assert.equal(probe.status, 'uncovered')
    assert.equal(probe.clientRevision, null)
    assert.ok(urls.length >= 2)
    assert.ok(urls.every((url) => !new URL(url, 'http://localhost').searchParams.has('clientRevision')))
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('指纹计算未完成时首次正常拉取，完成后的请求携带实际指纹', async () => {
  const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  let isolatedPlugin
  let releaseDigest
  const digest = new Promise((resolve) => { releaseDigest = resolve })
  const urls = []
  const isolatedWindow = { __ModuleLoader__: { load(entry) { isolatedPlugin = entry.factory(require) } } }
  vm.runInNewContext(source, { window: isolatedWindow, document, crypto: { subtle: { digest: () => digest } }, TextEncoder,
    fetch: async (url) => { urls.push(String(url)); return response(baseView('S2')) }, setInterval, clearInterval })
  const renderer = await render(isolatedPlugin.components.FlowDetail, {})
  try {
    assert.ok(urls.length > 0)
    assert.ok(urls.every((url) => !new URL(url, 'http://localhost').searchParams.has('clientRevision')))
    releaseDigest(await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode('deferred-test-source')))
    await isolatedWindow.__DSH_FLOWGATE_DIAGNOSTICS__.inspectLayout({ sessionId: 'digest-ready' })
    const expected = createHash('sha256').update('deferred-test-source').digest('hex')
    assert.equal(new URL(urls.at(-1), 'http://localhost').searchParams.get('clientRevision'), expected)
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('同代码的不同factory页面实例有独立身份，缺能力旧页不能沿用新页认证', async () => {
  const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  const calls = []
  let latestRuntime
  function createPage(crypto) {
    const isolatedWindow = { innerWidth: 1280, innerHeight: 720, __ModuleLoader__: { load(entry) { entry.factory(require) } } }
    vm.runInNewContext(source, { window: isolatedWindow, document, crypto, TextEncoder, setInterval, clearInterval,
      fetch: async (url, init) => {
        assert.notEqual(init?.method, 'POST', '身份未核对时不得保存布局采集')
        const query = new URL(String(url), 'http://localhost').searchParams
        calls.push(query)
        return response({ runtime: latestRuntime || { status: 'unverified' }, snapshot: { id: 'same-snapshot' } })
      } })
    return isolatedWindow.__DSH_FLOWGATE_DIAGNOSTICS__
  }
  const first = createPage(webcrypto)
  const second = createPage(webcrypto)
  assert.notEqual(first.pageId, second.pageId)
  assert.match(first.pageId, /^[a-f0-9-]{36}$/)
  assert.ok(Object.isFrozen(first))
  const one = await first.inspectLayout({ sessionId: 'same-task' })
  const two = await second.inspectLayout({ sessionId: 'same-task' })
  assert.equal(one.clientRevision, two.clientRevision, '相同源码应有相同哈希')
  assert.equal(calls[0].get('pageId'), first.pageId)
  assert.equal(calls[1].get('pageId'), second.pageId)
  latestRuntime = { status: 'verified', pageId: second.pageId, clientRevision: two.clientRevision,
    expectedClientRevision: two.clientRevision, viewport: { width: 1280, height: 720 } }
  assert.equal((await first.inspectLayout({ sessionId: 'same-task' })).status, 'uncovered', '其他页面认证不能用于本页')
  const noUuid = createPage({ subtle: webcrypto.subtle })
  const noUuidResult = await noUuid.inspectLayout({ sessionId: 'same-task' })
  assert.equal(noUuid.pageId, null)
  assert.equal(noUuidResult.status, 'uncovered')
  assert.ok(noUuidResult.clientRevision)
  assert.equal(calls.at(-1).has('pageId'), false)
  const noDigest = createPage({ randomUUID: () => webcrypto.randomUUID() })
  const oldPage = await noDigest.inspectLayout({ sessionId: 'same-task' })
  assert.equal(oldPage.clientRevision, null)
  assert.equal(oldPage.status, 'uncovered', '缺指纹旧页不能沿用服务端残留的新页verified')
  assert.equal(oldPage.evidenceId, null)
  assert.equal(calls.at(-1).has('clientRevision'), false)
})

await check('已有样式节点和ShadowRoot样式内容会在热更新时替换', async () => {
  const originalGet = document.getElementById
  const oldStyle = { id: 'dsh-flowgate-styles', textContent: 'old-style' }
  try {
    document.getElementById = () => oldStyle
    plugin.apply({ slots: { inject() {}, register() {} } })
    assert.ok(oldStyle.textContent.includes('.fg-ac-table'))
    assert.notEqual(oldStyle.textContent, 'old-style')
    const shadowStyle = { textContent: 'stale-shadow-style' }
    let renderer
    await act(async () => {
      renderer = TestRenderer.create(h(HubPanel, {}), { createNodeMock: (element) => element.props.className === 'fg-root fg-hub'
        ? { getRootNode: () => ({ getElementById: () => shadowStyle }) } : null })
    })
    mounted.push(renderer)
    assert.equal(shadowStyle.textContent, oldStyle.textContent)
  } finally { document.getElementById = originalGet }
})

// ---------------------------------------------------------------------------
// S1 决策问题：会话输入框上方直接作答
// ---------------------------------------------------------------------------

/** S1 停在一个待回答的决策问题上；问题与选项和工作台的 GrillCard 同源。 */
function grillView(patch = {}) {
  return baseView('S1', {
    waiting: true,
    waitingKind: 'answer',
    grill: {
      pending: {
        id: 'q_dock_1',
        question: '点选快捷答案后要不要再留一条用户发言？',
        context: '只影响会话记录，不影响流程推进。',
        options: [
          { label: '不用额外发消息，点一下即答', is_recommended: true, tradeoff: '不引入「发送用户消息」依赖' },
          { label: '顺带发一条用户发言', tradeoff: '会话里留下这次选择' },
        ],
        allowCustom: true,
        // R24：视图现在总会显式投影来源与可否作答，夹具跟着走真实形状。
        source: 'card',
        answerable: true,
        at: '2026-11-21T10:00:00Z',
      },
      answeredCount: 0,
      awaiting: true,
    },
    ...patch,
  })
}

function answerButtons(tree) {
  const opts = nodeByClass(tree, 'fg-hint-answer-opts') || nodeByClass(tree, 'fg-hint-answer-opts fg-hint-answer-opts-multi')
  return opts ? buttons(opts) : []
}

await check('阶段提示：S1 决策问题在 dock 里直接作答，选项与推荐项同源', async () => {
  currentView = grillView()
  const tree = (await render(stageHint, {})).toJSON()
  const box = nodeByClass(tree, 'fg-hint-answer')
  assert.ok(box, '有决策问题时 dock 出现回答区')
  assert.match(flat(box), /问：点选快捷答案后要不要再留一条用户发言？/)
  assert.match(flat(box), /只影响会话记录，不影响流程推进。/)
  const opts = answerButtons(tree)
  // 每个选项按钮里两行：标签（独立推荐徽标）与取舍说明，标签文案只取第一行。
  assert.deepEqual(opts.map((node) => flat(nodeByClass(node, 'fg-hint-answer-opt-label'))), ['不用额外发消息，点一下即答', '顺带发一条用户发言'])
  assert.equal(flat(nodeByClass(opts[0], 'fg-badge info')), '推荐')
  assert.equal(opts[0].props['aria-pressed'], undefined, '推荐只增加徽标')
  // 取舍说明直接排在选项下面：触屏、键盘与读屏都拿得到，不靠悬停。
  assert.equal(flat(nodeByClass(opts[0], 'fg-hint-answer-opt-label')), '不用额外发消息，点一下即答')
  assert.equal(flat(nodeByClass(opts[0], 'fg-hint-answer-opt-note')), '不引入「发送用户消息」依赖', '取舍说明可见')
  assert.equal(opts[0].props.title, undefined, '取舍不再只挂在 title 上')
  // 回答区独占一行：流转按钮组仍然是原来那一个（S1 未交文档时只剩放弃）。
  assert.deepEqual(buttons(nodeByClass(tree, 'fg-hint-actions')).map((node) => flat(node)), ['放弃这次流程'])
})

await check('阶段提示：点一下快捷答案只投递一次 answer', async () => {
  currentView = grillView()
  const renderer = await render(stageHint, {})
  posted = []
  await click(answerButtons(renderer.toJSON())[1])
  assert.equal(posted.length, 1, '一次点击只投递一条请求')
  assert.equal(posted[0].action, 'answer')
  assert.deepEqual(posted[0].payload, { questionId: 'q_dock_1', selected: ['顺带发一条用户发言'], customText: '' })
})

await check('阶段提示：自定义答案 Ctrl+Enter 与按钮同源，禁用时不出现入口', async () => {
  currentView = grillView()
  const renderer = await render(stageHint, {})
  posted = []
  await click(buttonByText(renderer.toJSON(), '其他答案…'))
  assert.equal(buttonByText(renderer.toJSON(), '提交答案').props.disabled, true, '空草稿不能提交')
  await changeValue(findTags(renderer.toJSON(), 'textarea')[0], '  按我的方案来  ')
  const input = findTags(renderer.toJSON(), 'textarea')[0]
  assert.equal(buttonByText(renderer.toJSON(), '提交答案').props.disabled, false)
  assert.equal(await pressKey(input, { ctrlKey: true }), 1, 'Ctrl+Enter 要吞掉默认换行')
  assert.equal(posted.length, 1)
  assert.deepEqual(posted[0].payload, { questionId: 'q_dock_1', selected: [], customText: '按我的方案来' })
  // allowCustom === false：自定义入口完全不出现。
  const base = grillView()
  currentView = grillView({ grill: { ...base.grill, pending: { ...base.grill.pending, allowCustom: false } } })
  const tree = (await render(stageHint, {})).toJSON()
  // buttonByText 找不到时自己就会抛错，断言「不存在」只能用 buttons 自己找。
  assert.equal(buttons(tree).some((node) => flat(node).includes('其他答案…')), false, 'allowCustom:false 时不出现自定义入口')
  assert.equal(findTags(tree, 'textarea').length, 0)
})

await check('阶段提示：提交中锁住答案按钮，失败给出可读报错', async () => {
  currentView = grillView()
  const renderer = await render(stageHint, {})
  const originalFetch = globalThis.fetch
  let release
  const gate = new Promise((resolve) => { release = resolve })
  posted = []
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/action')) {
      posted.push(JSON.parse(init.body))
      await gate
      return { ok: false, status: 500, json: async () => ({ error: '宿主正忙，请稍后再试' }) }
    }
    return originalFetch(url, init)
  }
  try {
    const press = (node) => node.props.onClick({ currentTarget: { focus() {} } })
    await act(async () => {
      press(answerButtons(renderer.toJSON())[0])
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    assert.equal(posted.length, 1, '在飞时再点不会重复投递')
    const busy = renderer.toJSON()
    for (const node of answerButtons(busy)) assert.equal(node.props.disabled, true, '在飞时按钮锁住')
    assert.match(flat(busy), /提交中…/)
    await act(async () => {
      press(answerButtons(renderer.toJSON())[0])
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    assert.equal(posted.length, 1, '1.5 秒轮询窗口里连点也只发一次')
    await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 60)) })
    const err = findTags(renderer.toJSON(), 'div').find((node) => node.props?.className === 'fg-hint-err')
    assert.ok(err, '失败要给出报错')
    assert.equal(err.props.role, 'alert')
    assert.match(flat(err), /宿主正忙/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

await check('阶段提示：换问题不继承上一条的提交态与回包', async () => {
  const sessionId = 'hint-swap-' + (++seq)
  currentView = grillView()
  const renderer = await render(stageHint, { session: { sessionId } }, false)
  const originalFetch = globalThis.fetch
  let release
  const gate = new Promise((resolve) => { release = resolve })
  try {
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/action')) {
        await gate
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      }
      return originalFetch(url, init)
    }
    await act(async () => {
      answerButtons(renderer.toJSON())[0].props.onClick({ currentTarget: { focus() {} } })
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    assert.match(flat(renderer.toJSON()), /提交中…/)
    // 旧请求还挂着时换一道题：新问题的按钮不该被上一道的提交态锁死。
    const base = grillView()
    currentView = grillView({ grill: { ...base.grill, pending: { ...base.grill.pending, id: 'q_dock_2' } } })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1650)) })
    const tree = renderer.toJSON()
    assert.ok(flat(tree).includes('问：'), '换上新问题后仍可作答')
    for (const node of answerButtons(tree)) assert.equal(node.props.disabled, false, '换问题后按钮不该被旧请求锁住')
    assert.ok(!flat(tree).includes('提交中…'))
    // 旧回包这时才到：结果属于上一道题，不能拿来改这一道的状态。
    await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 60)) })
    const after = renderer.toJSON()
    assert.equal(findTags(after, 'div').some((node) => node.props?.className === 'fg-hint-err'), false, '旧回包不能在新问题上报错')
    for (const node of answerButtons(after)) assert.equal(node.props.disabled, false)
  } finally {
    globalThis.fetch = originalFetch
  }
})

await check('阶段提示：问题被答掉后回答区随轮询消失，不残留答案按钮', async () => {
  const sessionId = 'hint-answer-' + (++seq)
  currentView = grillView()
  const renderer = await render(stageHint, { session: { sessionId } }, false)
  assert.ok(nodeByClass(renderer.toJSON(), 'fg-hint-answer'))
  currentView = grillView({ grill: { pending: null, answeredCount: 1, awaiting: false } })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1650)) })
  const tree = renderer.toJSON()
  assert.equal(nodeByClass(tree, 'fg-hint-answer'), null)
  assert.equal(buttons(tree).some((node) => flat(node) === '其他答案…'), false)
})

await check('阶段提示：等待说明按 waitingKind 分流，只有可作答时才指向快捷答案', async () => {
  const why = (tree) => flat(nodeByClass(tree, 'fg-hint-why'))
  currentView = grillView()
  assert.equal(why((await render(stageHint, {})).toJSON()), '点上面的快捷答案，或到「流程工作台」回答')
  currentView = baseView('S1', { waiting: true, waitingKind: 'answer' })
  assert.equal(why((await render(stageHint, {})).toJSON()), '到左侧栏「流程工作台」回答这个问题')
  currentView = baseView('S1', { waiting: true, waitingKind: 'doc' })
  assert.equal(why((await render(stageHint, {})).toJSON()), '在左侧栏「流程工作台」确认后才继续')
  currentView = baseView('S2', { waiting: true, waitingKind: 'gate' })
  assert.equal(why((await render(stageHint, {})).toJSON()), '在左侧栏「流程工作台」确认后才继续')
})

await check('阶段提示：同目录邻居的流程只说一句，不冒充本会话的阶段，但挡住启动入口', async () => {
  const sessionId = 'hint-neighbor-' + (++seq)
  // 别人的流程在跑：本会话没有流程。阶段仍然只念自己的（这里没有），
  // 但「这片目录还能不能再开一条」由 G69 决定——所以启动入口不给，提示条说清是谁、在哪一侧。
  const blocker = { sessionId: 'owner', title: '共享提示', stage: 'S2', label: '开发', relation: 'same', cwd: '/repo' }
  currentView = baseView('S2', {
    workspace: { path: '/repo', active: false, flow: null, neighbors: [workspaceFlow({ sessionId: 'owner', title: '共享提示', stage: 'S2', label: '开发', relation: 'same' })], blockedBy: blocker },
  })
  const tree = (await render(stageHint, { session: { sessionId } }, false)).toJSON()
  const why = flat(nodeByClass(tree, 'fg-hint-why'))
  assert.match(why, /另有流程：共享提示/)
  assert.match(why, /和你同一个目录/)
  assert.match(why, /属于别的会话/)
  assert.ok(!hasButton(tree, '开始需求分析'), '目录被占时不给启动入口：点了也是 409')
  assert.ok(!flat(tree).includes('该工作区已有流程在进行'), '不能拿别人的流程说「你已有流程」')
  // 自己也有流程时不再提邻居：那一条才是要点。
  currentView = baseView('S2', {
    workspace: { path: '/repo', active: true, flow: workspaceFlow({ sessionId, stage: 'S2', label: '开发' }), neighbors: [workspaceFlow({ sessionId: 'owner' })], blockedBy: null },
  })
})

await check('阶段提示：挡住启动的那条流程按关系说清位置（同目录 / 上级 / 子目录）', async () => {
  for (const [relation, expected] of [['same', '和你同一个目录'], ['ancestor', '在你的上级目录'], ['descendant', '在你的子目录']]) {
    // 每次换一个会话：视图按会话缓存，复用同一个会话会让第二、三轮读到上一轮的旧摘要。
    const sessionId = 'hint-relation-' + relation + '-' + (++seq)
    currentView = baseView('S1', {
      workspace: {
        path: '/repo', active: false, flow: null,
        neighbors: [workspaceFlow({ sessionId: 'owner', title: '邻居需求', relation })],
        blockedBy: { sessionId: 'owner', title: '邻居需求', stage: 'S2', label: '开发', relation, cwd: '/repo' },
      },
    })
    const tree = (await render(stageHint, { session: { sessionId } }, false)).toJSON()
    assert.match(flat(nodeByClass(tree, 'fg-hint-why')), new RegExp(expected), '关系 ' + relation + ' 的文案')
    assert.ok(!hasButton(tree, '开始需求分析'), '关系 ' + relation + ' 时也不给启动入口')
  }
})

await check('阶段提示：没有 blockedBy 时启动入口照给，对话框也能提交', async () => {
  const sessionId = 'hint-free-' + (++seq)
  currentView = baseView('S1', { workspace: { path: '/repo', active: false, flow: null, neighbors: [], blockedBy: null } })
  const tree = (await render(stageHint, { session: { sessionId } }, false)).toJSON()
  assert.ok(buttonByText(tree, '开始需求分析'), '目录空着就必须能开新流程')
  assert.equal(nodeByClass(tree, 'fg-hint-why'), null, '没有邻居就不念邻居')
})

await check('阶段提示：自己有流程时不念邻居，只显示自己的阶段', async () => {
  const sessionId = 'hint-own-' + (++seq)
  currentView = baseView('S2', {
    workspace: { path: '/repo', active: true, flow: workspaceFlow({ sessionId, stage: 'S2', label: '开发' }), neighbors: [workspaceFlow({ sessionId: 'owner' })] },
  })
  const text = flat((await render(stageHint, { session: { sessionId } }, false)).toJSON())
  assert.ok(!text.includes('同目录另有流程'), '自己有流程时不念邻居：' + text)
  assert.ok(text.includes('S2 开发'), '显示的是自己的阶段：' + text)
})

await check('历史详情按 flowId 取，只读渲染，不出现当前流程的门禁', async () => {
  const sessionId = 'detail-history-' + (++seq)
  currentView = baseView('S1', { brief: '历史流程的原始需求', doc: { html: '<p>当初的文档</p>', pending: true, interrupted: false } })
  posted = []
  const urls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => { urls.push(String(url)); return originalFetch(url, init) }
  try {
    const renderer = await render(FlowDetail, { sessionId, flowId: 'flow-1', history: true, workspaceId: alphaMember.id, allowStart: false }, false)
    const text = flat(renderer.toJSON())
    const query = urls.map((url) => new URL(url, 'http://localhost').searchParams)
      .find((params) => params.get('flowId') === 'flow-1')
    assert.ok(query, '历史详情必须按 flowId 取')
    assert.equal(query.get('workspaceId'), alphaMember.id)
    assert.equal(query.has('cwd'), false)
    assert.ok(text.includes('这条流程已不在当前会话上'), '历史详情要说明只能看')
    assert.ok(!text.includes('出口门禁'), '历史详情不给当前流程的门禁面板')
    assert.ok(text.includes('历史记录：需求文档只可查看'), '历史里的文档不给批准与换预设')
    assert.match(text, /需求复述.*历史流程的原始需求.*冻结 scope.*src\/auth\/session\.ts/)
    assert.equal(findTags(renderer.toJSON(), 'iframe').length, 0)
    await click(buttonByText(renderer.toJSON(), '查看留痕文档'))
    const [iframe] = findTags(renderer.toJSON(), 'iframe')
    assert.equal(iframe.props.srcDoc, currentView.doc.html)
    assert.equal(iframe.props.sandbox, '')
    assert.equal(hasButton(renderer.toJSON(), '批准并冻结 scope'), false)
    assert.ok(!hasButton(renderer.toJSON(), '开始需求分析'), '历史详情不暴露新建入口')
    assert.equal(posted.length, 0)
  } finally { globalThis.fetch = originalFetch }
})

await check('当前流程的详情仍可操作门禁（历史只读不影响正常入口）', async () => {
  const sessionId = 'detail-live-' + (++seq)
  currentView = baseView('S2')
  const renderer = await render(FlowDetail, { sessionId, flowId: 'flow-1', allowStart: false }, false)
  const text = flat(renderer.toJSON())
  assert.ok(text.includes('出口门禁'), '当前流程要有门禁面板')
  assert.ok(!text.includes('这条流程已不在当前会话上'))
})

await check('双入口：S2 至 S4 都按问题所属阶段展示和答题', async () => {
  const stageLabels = { S2: '开发', S3: '评审', S4: '测试' }
  for (const [stage, label] of Object.entries(stageLabels)) {
    // 当前阶段和问题阶段特意使用不同值，以确保徽标消费问题自己的字段。
    const nextStage = { S2: 'S3', S3: 'S4', S4: 'S2' }[stage]
    const pending = { id: 'q-' + stage, stage, question: '确认发布范围？', options: [{ label: '只发文档' }, { label: '一起发' }] }
    currentView = baseView(nextStage, { grill: { pending, awaiting: true, answeredCount: 0 }, waiting: true, waitingKind: 'answer' })
    const sessionId = 'answer-stage-' + (++seq)
    const panel = await render(FlowDetail, { sessionId }, false)
    const dock = await render(stageHint, { session: { sessionId } }, false)
    try {
      posted = []
      for (const renderer of [panel, dock]) {
        const tree = renderer.toJSON()
        assert.ok(findTags(tree, 'span').some((node) => node.props?.className === 'fg-badge info' && flat(node) === stage + ' ' + label))
        await click(buttonByText(tree, '只发文档'))
      }
      assert.deepEqual(posted.map((entry) => entry.payload), [
        { questionId: pending.id, selected: ['只发文档'], customText: '' },
        { questionId: pending.id, selected: ['只发文档'], customText: '' },
      ])
    } finally {
      await act(async () => { panel.unmount(); dock.unmount() })
    }
  }
})

await check('双入口：多选只切换，单独提交；选项、自定义与换题状态隔离', async () => {
  const pending = { id: 'q-multi', stage: 'S3', question: '选择要保留的范围', multiSelect: true, allowCustom: true,
    options: [{ label: 'Alpha' }, { label: 'Beta', is_recommended: true }, { label: 'Gamma' }] }
  const viewOf = (question) => baseView('S3', { grill: { pending: question, awaiting: true, answeredCount: 0 } })
  for (const entry of [FlowDetail, stageHint]) {
    currentView = viewOf(pending)
    const sessionId = 'answer-multi-' + (++seq)
    const isDock = entry === stageHint
    const renderer = await render(entry, isDock ? { session: { sessionId } } : { sessionId }, false)
    const button = (text) => buttonByText(renderer.toJSON(), text)
    const selected = () => ['Alpha', 'Beta', 'Gamma'].map((label) => button(label).props['aria-pressed'])
    const submitChoices = (count) => button(isDock ? '提交（' + count + '）' : '提交选择（已选 ' + count + ' 项）')
    const input = () => findTags(renderer.toJSON(), 'textarea').find((node) => node.props['aria-label'] === '自定义答案')
    const customButton = isDock ? '其他答案…' : '自定义答案'
    try {
      posted = []
      assert.deepEqual(selected(), [false, false, false], '推荐项也不预选')
      assert.equal(flat(nodeByClass(button('Beta'), 'fg-badge info')), '推荐')
      assert.equal(nodeByClass(button('Alpha'), 'fg-badge info'), null)
      assert.equal(submitChoices(0).props.disabled, true)
      assert.equal(flat(renderer.toJSON()).includes('至少选 1 项'), !isDock)
      if (isDock) {
        const row = nodeByClass(renderer.toJSON(), 'fg-hint-answer-choice-row')
        const scroller = nodeByClass(row, 'fg-hint-answer-opts fg-hint-answer-opts-multi')
        assert.equal(buttons(scroller).length, 3)
        assert.equal(buttons(scroller).some((node) => flat(node) === '提交（0）'), false)
        assert.ok(nodeByClass(row, 'fg-hint-btn fg-hint-btn-primary fg-hint-answer-send'))
      }
      await click(button('Alpha'))
      await click(button('Beta'))
      await click(button('Alpha'))
      await click(button('Gamma'))
      assert.deepEqual(selected(), [false, true, true])
      assert.equal(posted.length, 0, '切换选项不投递')
      assert.equal(flat(renderer.toJSON()).includes('至少选 1 项'), false)
      await click(submitChoices(2))
      assert.deepEqual(posted.at(-1).payload, { questionId: 'q-multi', selected: ['Beta', 'Gamma'], customText: '' })

      await click(button(customButton))
      assert.deepEqual(selected(), [false, false, false], '进入自定义清空选项')
      await changeValue(input(), '上一种答法')
      await click(button('Alpha'))
      assert.equal(input(), undefined, '点击选项收起自定义')
      assert.deepEqual(selected(), [true, false, false])
      await click(button(customButton))
      assert.equal(input().props.value, '', '选项模式清空自定义草稿')
      await changeValue(input(), ' 自定义方案 ')
      assert.equal(await pressKey(input(), { ctrlKey: true, nativeEvent: { isComposing: true } }), 0)
      assert.equal(await pressKey(input(), { ctrlKey: true }), 1)
      assert.deepEqual(posted.at(-1).payload, { questionId: 'q-multi', selected: [], customText: '自定义方案' })

      await click(button('Gamma'))
      currentView = viewOf({ ...pending, id: 'q-next' })
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1650)) })
      assert.deepEqual(selected(), [false, false, false], '新题即使选项相同也从空选择开始')
      assert.equal(input(), undefined)
      assert.equal(submitChoices(0).props.disabled, true)
      await click(button(customButton))
      assert.equal(input().props.value, '', '新题草稿从空文本开始')
      await click(button('Alpha'))
      await click(submitChoices(1))
      assert.deepEqual(posted.at(-1).payload, { questionId: 'q-next', selected: ['Alpha'], customText: '' })
    } finally {
      await act(async () => { renderer.unmount() })
    }
  }
})

await check('阶段提示：只有 is_recommended 为真才展示推荐徽标', async () => {
  currentView = grillView({
    grill: {
      pending: {
        id: 'q_dock_recommend',
        question: '选哪个方案？',
        options: [{ label: '方案A' }, { label: '方案B', is_recommended: true }],
        allowCustom: false,
        at: '2026-11-21T10:00:00Z',
      },
      answeredCount: 0,
      awaiting: true,
    },
  })
  const tree = (await render(stageHint, {})).toJSON()
  const labels = answerButtons(tree).map((node) => flat(nodeByClass(node, 'fg-hint-answer-opt-label')))
  assert.deepEqual(labels, ['方案A', '方案B'])
  const [first, second] = answerButtons(tree)
  assert.equal(nodeByClass(first, 'fg-badge info'), null)
  assert.equal(flat(nodeByClass(second, 'fg-badge info')), '推荐')
})

{
  currentView = baseView('S1', {
    waiting: true,
    waitingKind: 'answer',
    grill: {
      pending: {
        id: 'q_card_recommend',
        question: '选哪个方案？',
        options: [{ label: '方案A', tradeoff: '改动最小', is_recommended: true }, { label: '方案B' }],
        allowCustom: false,
        at: '2026-11-21T10:00:00Z',
      },
      answeredCount: 0,
      awaiting: true,
    },
  })
  const renderer = await render(FlowDetail, {})
  await check('工作台拍板卡片：推荐用独立徽标，原始标签透传', () => {
    const tree = renderer.toJSON()
    const opt = buttonByText(tree, '方案A')
    assert.equal(flat(nodeByClass(opt, 'fg-opt-label')), '方案A')
    assert.equal(flat(nodeByClass(opt, 'fg-badge info')), '推荐')
    assert.equal(nodeByClass(buttonByText(tree, '方案B'), 'fg-badge info'), null)
  })
  await act(async () => { renderer.unmount() })
}

await check('阶段提示：单选纵向铺开，多选独立滚动（样式契约）', async () => {
  const css = styleNodes[0].textContent
  assert.match(css, /\.fg-hint-answer \{[^}]*grid-column: 1 \/ -1;[^}]*display: flex;[^}]*flex-wrap: wrap;/)
  // 单选纵向，多选横向滚动，提交按钮固定在滚动区外。
  assert.match(css, /\.fg-hint-answer-opts \{[^}]*display: flex;[^}]*flex-direction: column;[^}]*width: 100%;/)
  assert.match(css, /\.fg-hint-answer-opts > button \{[^}]*text-align: left;[^}]*width: 100%;/)
  assert.match(css, /\.fg-hint-answer-opts-multi \{[^}]*flex-direction: row;[^}]*flex-wrap: nowrap;[^}]*overflow-x: auto;/)
  assert.match(css, /\.fg-hint-answer-send \{[^}]*flex: none;/)
  const optsRule = css.match(/\.fg-hint-answer-opts \{[^}]*\}/)
  assert.ok(optsRule, '样式里必须有 .fg-hint-answer-opts 规则')
  assert.doesNotMatch(optsRule[0], /flex-wrap: wrap/, '选项容器不能靠 flex-wrap 换行：' + optsRule[0])
  // 基础布局在窄屏继续适用。
  const narrow = css.match(/@media \(max-width: 640px\) \{[\s\S]*?\n\}/)
  assert.ok(narrow, '样式里必须有窄屏媒体查询')
  assert.doesNotMatch(narrow[0], /\.fg-hint-answer-opts/, '窄屏媒体查询不再重复声明选项布局：' + narrow[0])
  // 自定义入口仍在独立的一行里，不和选项挤在一起。
  assert.match(css, /\.fg-hint-answer-custom \{[^}]*flex: 1 1 100%;/)
  // 不写死布局像素宽度：只允许 min-height / max-height 这类纵向约束。
  for (const line of css.split('\n').filter((entry) => entry.includes('.fg-hint-answer'))) {
    assert.ok(!/width:\s*\d+px/.test(line), '回答区不能写死像素宽度：' + line.trim())
  }
  // .fg-hint 的宽度契约原样保留。
  assert.match(css, /\.fg-hint \{[^}]*width: calc\(100% - 2 \* var\(--dsh-composer-side-clearance, 0px\) - 4 \* var\(--dsh-composer-dock-inset, 0px\)\);/)
  assert.match(css, /max-width: calc\(var\(--dsh-composer-card-max-width, 100%\) - 4 \* var\(--dsh-composer-dock-inset, 0px\)\);/)
})

// ---------------------------------------------------------------------------
// G29：评审卡上的连退趋势——单轮数字看不出是在收敛还是在发散。
// ---------------------------------------------------------------------------

await check('评审卡：同一批发现连退时画出趋势，并说明再退几轮会改道', async () => {
  currentView = baseView('S3', {
    review: { counts: { total: 1, critical: 0, major: 1, minor: 0, blocking: 1, advisories: 0, unscoped: 0, unverified: 0, unverifiedSevere: 0 },
      angles: [{ id: 'correctness', name: '正确性', verdict: 'blocking', findings: [] }] },
    reviewLedger: {
      round: 2,
      stall: { streak: 2, limit: 3, redirects: 0, findings: ['f-1'] },
      history: [{ round: 1, blocking: 1, advisories: 0 }, { round: 2, blocking: 1, advisories: 0 }],
    },
  })
  const text = flat((await render(FlowDetail, {})).toJSON())
  assert.ok(text.includes('同一批阻塞发现已连续退回 2 轮'), '应说明已经退了几轮：' + text)
  assert.ok(text.includes('再退 1 轮就会改道 S1'), '应说明还剩几轮：' + text)
  assert.ok(text.includes('每轮趋势：第 1 轮 阻塞 1 · 建议 0 → 第 2 轮 阻塞 1 · 建议 0'), '应列出每轮条数：' + text)
})

await check('评审卡：只有一轮时不画趋势，改道次数为 0 时不提改道', async () => {
  currentView = baseView('S3', {
    review: { counts: { total: 0, critical: 0, major: 0, minor: 0, blocking: 0, advisories: 0, unscoped: 0, unverified: 0, unverifiedSevere: 0 }, angles: [] },
    reviewLedger: { round: 1, stall: null, history: [{ round: 1, blocking: 0, advisories: 0 }] },
  })
  const text = flat((await render(FlowDetail, {})).toJSON())
  // 一轮都没有连退记录时这行整段不渲染：空趋势比没有更让人以为出了事。
  assert.ok(!text.includes('每轮趋势'), '不该画只有一轮的趋势：' + text)
  assert.ok(!text.includes('已改道'), '没改道过就不提改道：' + text)
})
// ---------------------------------------------------------------------------
// G10：状态同步的序号、两个错误抽屉、超时与退避
// ---------------------------------------------------------------------------

await check('G10：连不上宿主端时说出原因、重试次数与倒计时，并给一个真能点的立即重试', async () => {
  currentView = baseView('S1')
  const originalFetch = globalThis.fetch
  let failing = true
  globalThis.fetch = async (url, init) => {
    if (failing && String(url).includes('/state')) throw new Error('连接被拒绝')
    return originalFetch(url, init)
  }
  try {
    const renderer = await render(FlowDetail, {})
    const tree = renderer.toJSON()
    const text = flat(tree)
    // 只写「正在连接」会让人一直等：原因、已经试了几次、下一次什么时候来，都要写在脸上。
    assert.match(text, /连不上宿主端：连接被拒绝/)
    assert.match(text, /已自动重试 1 次，2 秒后再试。/)
    assert.ok(buttonByText(tree, '立即重试'), '连不上时必须给一个能点的出口')
    failing = false
    await click(buttonByText(renderer.toJSON(), '立即重试'))
    const healed = renderer.toJSON()
    assert.match(flat(healed), /会话过期检测/, '点了重试就该拿到状态，而不是继续等退避')
    assert.equal(buttons(healed).some((node) => flat(node).includes('立即重试')), false, '连上之后不该再挂着重试按钮')
  } finally {
    globalThis.fetch = originalFetch
  }
})

await check('G10：迟到的旧快照不会盖掉刚操作完的新状态', async () => {
  posted = []
  currentView = baseView('S1', {
    title: '旧标题',
    doc: { html: '<html><body>需求文档</body></html>', recommendedPreset: 'fast', reason: '只改两个文件', at: '2026-11-17T09:20:00Z', pending: true },
    waiting: true,
    waitingKind: 'doc',
  })
  const originalFetch = globalThis.fetch
  let release = null
  let hangNextState = false
  const gate = new Promise((resolve) => { release = resolve })
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/action')) {
      posted.push(JSON.parse(init.body))
      // 操作成功后宿主给出的是「处理完之后」的视图。
      return { ok: true, status: 200, json: async () => baseView('S1', { title: '新标题' }) }
    }
    if (String(url).includes('/state') && hangNextState) {
      hangNextState = false
      // 先把响应内容固定成此刻的旧快照，再挂住：模拟「请求早发出去、回包晚到」。
      const snapshot = await (await originalFetch(url, init)).json()
      await gate
      return { ok: true, status: 200, json: async () => snapshot }
    }
    return originalFetch(url, init)
  }
  try {
    const renderer = await render(FlowDetail, {})
    assert.match(flat(renderer.toJSON()), /旧标题/)
    // 让下一次拉取挂住，同时把「旧状态」的响应定住。
    hangNextState = true
    await click(buttonByText(renderer.toJSON(), '刷新'))
    await click(buttonByText(renderer.toJSON(), '批准并冻结 scope'))
    assert.match(flat(renderer.toJSON()), /新标题/, '操作回包应当立刻生效')
    await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 60)) })
    const text = flat(renderer.toJSON())
    assert.match(text, /新标题/, '旧回包迟到不能把界面退回旧状态')
    assert.doesNotMatch(text, /旧标题/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

await check('G10：操作失败的提示不会被紧接着的拉取成功冲掉', async () => {
  posted = []
  currentView = baseView('S1', {
    doc: { html: '<html><body>需求文档</body></html>', recommendedPreset: 'fast', reason: '只改两个文件', at: '2026-11-17T09:20:00Z', pending: true },
    waiting: true,
    waitingKind: 'doc',
  })
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => String(url).includes('/action')
    ? { ok: false, status: 503, json: async () => ({ ok: false, error: '宿主拒绝了这次操作' }) }
    : originalFetch(url, init)
  try {
    const renderer = await render(FlowDetail, {})
    await click(buttonByText(renderer.toJSON(), '批准并冻结 scope'))
    const text = flat(renderer.toJSON())
    // 失败之后客户端会立刻补拉一次；那次拉取成功只说明「连得上」，不代表操作成功了。
    assert.match(text, /宿主拒绝了这次操作/, '操作失败要留在界面上，直到下一次操作成功')
    assert.ok(buttonByText(renderer.toJSON(), '批准并冻结 scope'), '状态还在，门禁按钮不该消失')
  } finally {
    globalThis.fetch = originalFetch
  }
})

await check('G10：操作回包迟到时，旧结果不会盖掉刷新得到的新状态', async () => {
  posted = []
  // 写操作仍在飞时触发刷新，验证宿主修订顺序优先于请求完成顺序。
  const sessionId = 'g10-race-' + (++seq)
  const doc = { html: '<html><body>需求文档</body></html>', recommendedPreset: 'fast', reason: '只改两个文件', at: '2026-11-17T09:20:00Z', pending: true }
  const shared = { doc, waiting: true, waitingKind: 'doc', revision: 10, instanceId: 'host-a' }
  currentView = baseView('S1', shared)
  const originalFetch = globalThis.fetch
  let release = null
  const gate = new Promise((resolve) => { release = resolve })
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/action')) {
      const body = JSON.parse(init.body)
      posted.push(body)
      // 旧动作回包先被压住，刷新可取到更新的视图。
      if (body.payload?.decision === 'approve') {
        await gate
        return response(baseView('S1', { ...shared, title: '批准后的状态', revision: 11 }))
      }
      return response(baseView('S1', { ...shared, title: '跳过后的状态', revision: 12 }))
    }
    if (String(url).includes('/state')) return response(currentView)
    return originalFetch(url, init)
  }
  try {
    const first = await render(FlowDetail, { sessionId }, false)
    const second = await render(FlowDetail, { sessionId }, false)
    await click(buttonByText(first.toJSON(), '批准并冻结 scope'))
    // 用同一实例上的「批准并冻结 scope」当探针：另一个实例正在投递时它也置灰。
    assert.equal(buttonByText(second.toJSON(), '批准并冻结 scope').props.disabled, true)
    currentView = baseView('S1', { ...shared, title: '跳过后的状态', revision: 12 })
    await click(buttonByText(second.toJSON(), '刷新'))
    assert.match(flat(first.toJSON()), /跳过后的状态/)
    await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 60)) })
    const text = flat(first.toJSON())
    assert.match(text, /跳过后的状态/, '先处理但迟到的回包不能把界面退回旧状态')
    assert.doesNotMatch(text, /批准后的状态/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

await check('G10：宿主换实例后修订号从 0 重数，客户端不能卡在旧视图上', async () => {
  currentView = baseView('S1', { title: '重启前的状态', revision: 50, instanceId: 'host-a' })
  const renderer = await render(FlowDetail, {})
  assert.match(flat(renderer.toJSON()), /重启前的状态/)
  // 宿主重启 / 插件重载：实例换了，号从 0 重新数。新号即使更小也必须接受，
  // 否则客户端会永远停在最后一次成功的那份视图上。
  currentView = baseView('S1', { title: '重启后的状态', revision: 3, instanceId: 'host-b' })
  await click(buttonByText(renderer.toJSON(), '刷新'))
  assert.match(flat(renderer.toJSON()), /重启后的状态/, '换实例后新号即使更小也必须接受')
  // 同一个实例内号仍然单调：更小的号照样要拒。
  currentView = baseView('S1', { title: '迟到的旧状态', revision: 2, instanceId: 'host-b' })
  await click(buttonByText(renderer.toJSON(), '刷新'))
  const text = flat(renderer.toJSON())
  assert.match(text, /重启后的状态/)
  assert.doesNotMatch(text, /迟到的旧状态/)
})

await check('G10：视图被判旧时，连不上与操作失败的提示仍按本机事实更新', async () => {
  // 本机事实（连接状态、错误文案）与「这份视图有多新」是两件事：
  // 一起丢掉会留下「明明连上了还写着连不上」这种假象。
  const originalFetch = globalThis.fetch
  let failing = false
  let stateCalls = 0
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/state')) {
      stateCalls += 1
      if (failing) throw new Error('连接被拒绝')
      // 第一份是当前状态；之后连上了，但送来的快照比客户端手上的更旧（并发时完全可能）。
      return response(stateCalls === 1
        ? baseView('S1', { title: '当前状态', revision: 100, instanceId: 'host-a' })
        : baseView('S1', { title: '更旧的快照', revision: 50, instanceId: 'host-a' }))
    }
    return originalFetch(url, init)
  }
  try {
    const renderer = await render(FlowDetail, {})
    assert.match(flat(renderer.toJSON()), /当前状态/)
    failing = true
    await click(buttonByText(renderer.toJSON(), '刷新'))
    assert.match(flat(renderer.toJSON()), /连接被拒绝/, '连不上时要说原因')
    failing = false
    // 「立即重试」只在完全没有视图时出现；这里视图还在，用工具栏的「刷新」再拉一次。
    await click(buttonByText(renderer.toJSON(), '刷新'))
    const text = flat(renderer.toJSON())
    assert.doesNotMatch(text, /连接被拒绝/, '连上了就要把「连不上」收起来，哪怕这份视图更旧')
    assert.match(text, /当前状态/, '更旧的视图仍然不能覆盖界面')
    assert.doesNotMatch(text, /更旧的快照/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

await check('G10：操作成功但回包的视图更旧时，上一次的失败提示照样收起', async () => {
  // 动作成功返回的视图可能比手上的更旧（并发时「先处理」的回包后到）。
  // 视图要拒，但「这次操作成功了」是本机事实，必须落地；否则失败提示永远挂着。
  const sessionId = 'g10-old-view-fact-' + (++seq)
  const doc = { html: '<html><body>需求文档</body></html>', recommendedPreset: 'fast', reason: '只改两个文件', at: '2026-11-17T09:20:00Z', pending: true }
  const shared = { doc, waiting: true, waitingKind: 'doc', title: '当前状态', revision: 100, instanceId: 'host-a' }
  currentView = baseView('S1', shared)
  const originalFetch = globalThis.fetch
  let actionCalls = 0
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/action')) {
      actionCalls += 1
      if (actionCalls === 1) return response({ error: '体检未通过，不能冻结 scope' }, 409)
      return response(baseView('S1', { ...shared, title: '更旧的快照', revision: 50 }))
    }
    if (String(url).includes('/state')) return response(currentView)
    return originalFetch(url, init)
  }
  try {
    const renderer = await render(FlowDetail, { sessionId }, false)
    await click(buttonByText(renderer.toJSON(), '批准并冻结 scope'))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })
    assert.match(flat(renderer.toJSON()), /体检未通过/, '操作失败要说出原因')
    await click(buttonByText(renderer.toJSON(), '批准并冻结 scope'))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })
    const text = flat(renderer.toJSON())
    assert.doesNotMatch(text, /体检未通过/, '操作成功了，过时的失败提示要收起，哪怕回包的视图更旧')
    assert.match(text, /当前状态/)
    assert.doesNotMatch(text, /更旧的快照/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

await check('G10：拉取 8 秒收口，重试间隔依次为 1.5 / 3 / 6 / 12 / 30 秒', async () => {
  assert.equal(plugin.constants.pollTimeoutMs, 8000)
  assert.equal(plugin.constants.actionTimeoutMs, 15000)
  assert.deepEqual(plugin.constants.backoffMs, [1500, 3000, 6000, 12000, 30000])
})

await check('G10：请求在飞时点「立即重试」不会被吞掉，回包一到立刻补拉一次', async () => {
  // 前面用例留下的面板还在轮询：只统计这条会话自己的请求，否则计数会被别人的轮次灌满。
  const sessionId = 'g10-force-' + (++seq)
  currentView = baseView('S1')
  const originalFetch = globalThis.fetch
  let stateCalls = 0
  let release = null
  let hold = true
  const gate = new Promise((resolve) => { release = resolve })
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    if (target.includes('/state') && target.includes('sessionId=' + encodeURIComponent(sessionId))) {
      stateCalls += 1
      const snapshot = await (await originalFetch(url, init)).json()
      if (hold) { hold = false; await gate }
      return { ok: true, status: 200, json: async () => snapshot }
    }
    return originalFetch(url, init)
  }
  try {
    const renderer = await render(FlowDetail, { sessionId }, false)
    // 第一次拉取还挂着，界面上只有连接页与「立即重试」。
    assert.match(flat(renderer.toJSON()), /正在连接宿主端…/)
    await click(buttonByText(renderer.toJSON(), '立即重试'))
    assert.equal(stateCalls, 1, '在飞时不该叠第二个请求')
    await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 60)) })
    assert.equal(stateCalls, 2, '点了重试就一定要再拉一次，不能等退避')
    assert.match(flat(renderer.toJSON()), /会话过期检测/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

// ---------------------------------------------------------------------------
// G16：忙碌标记只有一个出口——任何一条失败路径都不该把按钮永久锁死。
// ---------------------------------------------------------------------------

await check('G16：拍板卡换题时，上一题的提交态与回包都不继承', async () => {
  const sessionId = 'g16-swap-' + (++seq)
  const grillOf = (id) => ({
    waiting: true,
    waitingKind: 'answer',
    grill: {
      pending: { id, question: '选哪个方案？', options: [{ label: '方案A' }, { label: '方案B' }], recommended: 0, allowCustom: false, at: '2026-11-21T10:00:00Z' },
      answeredCount: 0,
      awaiting: true,
    },
  })
  currentView = baseView('S1', grillOf('q_card_1'))
  const renderer = await render(FlowDetail, { sessionId }, false)
  const originalFetch = globalThis.fetch
  let release
  const gate = new Promise((resolve) => { release = resolve })
  try {
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/action')) { await gate; return { ok: true, status: 200, json: async () => ({ ok: true }) } }
      return originalFetch(url, init)
    }
    await act(async () => {
      buttonByText(renderer.toJSON(), '方案A').props.onClick({ currentTarget: { focus() {} } })
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    assert.equal(buttonByText(renderer.toJSON(), '方案A').props.disabled, true, '在飞时选项要锁住')
    // 旧请求还挂着时换成下一题：新题的按钮不该被上一题的提交态锁死。
    currentView = baseView('S1', grillOf('q_card_2'))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1650)) })
    const tree = renderer.toJSON()
    assert.ok(flat(tree).includes('选哪个方案？'), '换上新问题后卡片仍在')
    assert.equal(buttonByText(tree, '方案A').props.disabled, false, '换题后按钮不该被旧请求锁住')
    // 旧回包这时才到：它属于上一道题，不能拿来改这一道的状态。
    await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 60)) })
    const after = renderer.toJSON()
    assert.equal(findTags(after, 'div').some((node) => node.props?.className === 'fg-err'), false, '旧回包不能在新题上报错')
    assert.equal(buttonByText(after, '方案A').props.disabled, false)
  } finally {
    globalThis.fetch = originalFetch
    await act(async () => { renderer.unmount() })
  }
})

await check('G16：操作抛错时按钮复位并给出提示，不停在处理中', async () => {
  const sessionId = 'g16-throw-' + (++seq)
  currentView = baseView('S1', {
    waiting: true,
    waitingKind: 'answer',
    grill: {
      pending: { id: 'q_card_throw', question: '选哪个方案？', options: [{ label: '方案A' }, { label: '方案B' }], recommended: 0, allowCustom: false, at: '2026-11-21T10:00:00Z' },
      answeredCount: 0,
      awaiting: true,
    },
  })
  const renderer = await render(FlowDetail, { sessionId }, false)
  const originalFetch = globalThis.fetch
  try {
    // 网络层直接抛错（不是 4xx/5xx）：这条路径以前会在 finally 之前溜走，把按钮留在灰态。
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/action')) throw new Error('网络断了')
      return originalFetch(url, init)
    }
    await click(buttonByText(renderer.toJSON(), '方案A'))
    const tree = renderer.toJSON()
    assert.match(flat(tree), /网络断了/, '抛错也要变成界面上的文案')
    assert.equal(buttonByText(tree, '方案A').props.disabled, false, '按钮必须复位，不能停在处理中')
  } finally {
    globalThis.fetch = originalFetch
    await act(async () => { renderer.unmount() })
  }
})

await check('G16：宿主 API 15 秒没有响应时收口，规则保存的按钮不会永久变灰', async () => {
  resetHub([emptyMember('rules-timeout')])
  // 期限写成字面量：拿生产常量当基准再断言它自己被用过，改坏两边一起变，断言永远不会红。
  assert.equal(plugin.constants.postTimeoutMs, 15000, '面板请求的期限是 15 秒')
  assert.equal(plugin.constants.sessionResolveTimeoutMs, 5000, '找会话的期限是 5 秒')
  const renderer = await renderHub()
  const realSetTimeout = globalThis.setTimeout
  const aborted = []
  let missingSignal = false
  try {
    await click(buttonByText(renderer.toJSON(), 'rules-timeout'))
    await openWorkspaceRules(renderer)
    await addDraftRule(renderer, '超时规则', '写一条')
    // 宿主一直不回：只有客户端自己的期限能收掉这次请求。
    ruleHandler = (body, init) => new Promise((resolve, reject) => {
      const signal = init && init.signal
      // 生产代码一旦不再传 signal，这里如实记下，最后由明确的断言失败收场。
      if (!signal || typeof signal.addEventListener !== 'function') { missingSignal = true; return }
      signal.addEventListener('abort', () => { aborted.push(1); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })) })
    })
    globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms === 15000 ? 0 : ms, ...args)
    await click(buttonByText(ruleDialog(renderer), '保存规则'))
    assert.equal(missingSignal, false, '面板请求也要带可中止的 signal')
    assert.deepEqual(aborted, [1], '超时后必须 abort 在飞的请求')
    const dialog = ruleDialog(renderer)
    assert.ok(flat(dialog).includes('宿主端 15 秒没有响应'), '要把超时说成人话：' + flat(dialog))
    assert.equal(buttonByText(dialog, '保存规则').props.disabled, false, '按钮必须复位')
  } finally {
    globalThis.setTimeout = realSetTimeout
    ruleHandler = null
    await act(async () => { renderer.unmount() })
  }
})

// ---------------------------------------------------------------------------
// G15 写操作的结果只有一个出口：失败必须说出来，破坏性操作的确认态失败时不收起
// ---------------------------------------------------------------------------

{
  posted = []
  currentView = baseView('S2', { waiting: true, waitingKind: 'gate' })
  const renderer = await render(FlowDetail, {})
  try {
    actionHandler = () => response({ error: '宿主拒绝了这次操作' }, 503)
    await click(buttonByText(renderer.toJSON(), '放弃这次流程'))
    await click(buttonByText(renderer.toJSON(), '确认放弃'))
    const text = flat(renderer.toJSON())
    await check('G15：放弃流程失败时说出原因，且不收起确认态', () => {
      assert.ok(text.includes('宿主拒绝了这次操作'), '取消失败必须说出原因：' + text)
      assert.ok(buttonByText(renderer.toJSON(), '确认放弃'), '失败还收起确认态，等于告诉用户「已经办好了」')
      assert.equal(posted.length, 1, '只能提交一次')
    })
  } finally {
    actionHandler = null
    await act(async () => { renderer.unmount() })
  }
}

{
  posted = []
  currentView = baseView('S3', { waiting: true, waitingKind: 'gate' })
  const renderer = await render(FlowDetail, {})
  try {
    actionHandler = () => response({ error: '宿主拒绝了这次操作' }, 503)
    await click(buttonByText(renderer.toJSON(), '回到需求分析调整 scope'))
    await click(buttonByText(renderer.toJSON(), '确认退回需求分析'))
    const text = flat(renderer.toJSON())
    await check('G15：退回 S1 失败时说出原因，且不收起确认态', () => {
      assert.ok(text.includes('宿主拒绝了这次操作'), '退回失败必须说出原因：' + text)
      assert.ok(buttonByText(renderer.toJSON(), '确认退回需求分析'), '失败还收起确认态，等于告诉用户「已经退回了」')
      assert.equal(posted.length, 1, '只能提交一次')
    })
  } finally {
    actionHandler = null
    await act(async () => { renderer.unmount() })
  }
}

{
  posted = []
  currentView = baseView('S1', {
    doc: {
      html: '<p>需求</p>',
      recommendedPreset: 'fast',
      reason: '只改两个文件',
      at: '2026-11-17T09:20:00Z',
      pending: true,
    },
    waiting: true,
    waitingKind: 'doc',
  })
  const renderer = await render(FlowDetail, {})
  try {
    actionHandler = () => response({ error: '当前阶段不能换档位' }, 503)
    await click(buttonByText(renderer.toJSON(), '大需求严格执行'))
    await click(buttonByText(renderer.toJSON(), '确认改档并重开需求分析'))
    await check('G15：换档位失败时卡片里给出提示，不是点了没反应', () => {
      const text = flat(renderer.toJSON())
      assert.ok(text.includes('当前阶段不能换档位'), '换档失败必须说出原因：' + text)
      assert.equal(posted[0].action, 'preset')
    })
  } finally {
    actionHandler = null
    await act(async () => { renderer.unmount() })
  }
}

{
  posted = []
  currentView = baseView('S2', { waiting: true, waitingKind: 'gate' })
  const renderer = await render(FlowDetail, {})
  try {
    actionHandler = () => response({ error: '宿主拒绝了这次操作' }, 503)
    await click(buttonByText(renderer.toJSON(), '自动通过'))
    await check('G15：切门禁模式失败时说明原因，选中态不变也不装作成功', () => {
      const text = flat(renderer.toJSON())
      assert.ok(text.includes('宿主拒绝了这次操作'), '切模式失败必须说出原因：' + text)
      assert.equal(posted[0].action, 'setGateMode')
      assert.equal(posted[0].payload.mode, 'auto')
    })
  } finally {
    actionHandler = null
    await act(async () => { renderer.unmount() })
  }
}

// ---------------------------------------------------------------------------
// G17 会话缓存与弹窗资源：登记了就得有地方划掉
// ---------------------------------------------------------------------------

{
  // 诊断口是只读快照：测试靠它断言「会话不再被缓存」，而不是去摸内部表。
  const cached = () => globalThis.window.__DSH_FLOWGATE_DIAGNOSTICS__.cachedSessions()
  const findCached = (sessionId) => cached().find((item) => item.sessionId === sessionId) || null

  await check('G17：会话缓存的两个闸是 60 秒冷藏与最多 12 个', () => {
    assert.equal(plugin.constants.sessionRetireMs, 60000, '冷藏 60 秒')
    assert.equal(plugin.constants.maxCachedSessions, 12, '最多留 12 个会话')
  })

  // 折时：把 60 秒的冷藏倒计时折成 0，不必真等一分钟。
  const realSetTimeout = globalThis.setTimeout
  const foldRetire = () => {
    globalThis.setTimeout = (fn, ms, ...rest) => realSetTimeout(fn, ms === 60000 ? 0 : ms, ...rest)
  }
  const unfold = () => { globalThis.setTimeout = realSetTimeout }

  // 前面的用例把组件都留在 mounted 里（原本等收尾统一卸载），缓存里塞着它们的会话。
  // 这里先卸干净并走完一轮冷藏，后面几条断言才有干净的起点。
  for (const renderer of mounted) await act(async () => { renderer.unmount() })
  mounted.length = 0
  foldRetire()
  try {
    await settle()
  } finally {
    unfold()
  }

  currentView = baseView('S1')
  const first = await render(FlowDetail, {})
  const firstId = 's' + seq

  await check('G17：看着的时候会话在缓存里，并且记着有几个人在看', () => {
    const entry = findCached(firstId)
    assert.ok(entry, '正在看的会话必须缓存：' + JSON.stringify(cached()))
    assert.equal(entry.listeners, 1, '一个详情页就是一个订阅者')
    assert.equal(entry.retiring, false, '有人在看就不该走冷藏倒计时')
  })

  await check('G17：离开后先冷藏，倒计时到点才真的划掉', async () => {
    foldRetire()
    try {
      await act(async () => { first.unmount() })
      await settle()
    } finally {
      unfold()
    }
    assert.equal(findCached(firstId), null, '冷藏到点必须清掉：' + JSON.stringify(cached()))
  })

  currentView = baseView('S1')
  const second = await render(FlowDetail, {})
  const secondId = 's' + seq
  await act(async () => { second.unmount() })

  await check('G17：冷藏期没到就切回来，不闪「正在连接宿主端…」也不重拉一次', async () => {
    const cold = findCached(secondId)
    assert.ok(cold, '刚离开应当留在缓存里等着：' + JSON.stringify(cached()))
    assert.equal(cold.retiring, true, '刚离开应当开始走冷藏倒计时')
    const back = await render(FlowDetail, { sessionId: secondId }, false)
    const text = flat(back.toJSON())
    assert.ok(!text.includes('正在连接宿主端'), '冷藏期内切回来应该直接有状态：' + text)
    assert.ok(text.includes('会话过期检测'), '首帧就该是原来那条流程：' + text)
    assert.equal(findCached(secondId)?.retiring, false, '回来就该复活，不能等倒计时把自己删掉')
  })

  await check('G17：缓存超过上限时，最久没被看的先走，最新的一定留着', async () => {
    for (let i = 1; i <= 13; i += 1) {
      const one = await render(FlowDetail, { sessionId: 'g17-lru-' + i }, false)
      await act(async () => { one.unmount() })
    }
    const list = cached()
    assert.ok(list.length <= 12, '缓存不该超过 12 个：' + list.length)
    assert.ok(list.some((item) => item.sessionId === 'g17-lru-13'), '最新的必须留着')
    assert.ok(!list.some((item) => item.sessionId === 'g17-lru-1'), '最久没被看的先被淘汰')
  })

  await check('G17：还有请求在飞时不回收，等它落地再判断', async () => {
    currentView = baseView('S1')
    // 先正常渲染一次把状态拿到手，再让后续轮询挂住：这样缓存里确实有它，删不删看得出来。
    const busy = await render(FlowDetail, { sessionId: 'g17-busy' }, false)
    let release = null
    const baseFetch = globalThis.fetch
    globalThis.fetch = (url, init) => {
      const target = String(url)
      if (target.includes('/state') && target.includes('g17-busy')) {
        return new Promise((resolve) => {
          release = () => resolve({ ok: true, status: 200, json: async () => currentView })
        })
      }
      return baseFetch(url, init)
    }
    try {
      // 等下一轮轮询发出并挂住：那之后这个会话就「还有活没干完」。
      await new Promise((resolve) => realSetTimeout(resolve, 1650))
      const mid = findCached('g17-busy')
      assert.ok(mid?.pulling, '应当在飞一个请求：' + JSON.stringify(mid))
      foldRetire()
      try {
        await act(async () => { busy.unmount() })
        await settle()
      } finally {
        unfold()
      }
      const entry = findCached('g17-busy')
      assert.ok(entry, '有请求在飞的会话不该被回收：' + JSON.stringify(cached()))
      assert.equal(entry.retiring, true, '应当记成「过一会儿再看」而不是直接删')
      if (release) release()
      await settle()
    } finally {
      globalThis.fetch = baseFetch
    }
  })

  await check('G17：直接卸载弹窗也把滚动锁与 Esc 监听一起还回去', async () => {
    posted = []
    currentView = baseView('S2')
    const renderer = await render(FlowDetail, {})
    const before = (docListeners.get('keydown') ?? []).length
    await openSettings(renderer)
    assert.equal(globalThis.document.body.style.overflow, 'hidden', '打开时锁住背景')
    assert.ok((docListeners.get('keydown') ?? []).length > before, '打开时挂上 Esc 监听')
    await act(async () => { renderer.unmount() })
    assert.equal(globalThis.document.body.style.overflow, '', '卸载后必须解锁')
    assert.equal((docListeners.get('keydown') ?? []).length, before, '卸载后必须摘掉 Esc 监听')
  })

  await check('G17：两个弹窗叠着开，先关一个不会把另一个的滚动锁解开', async () => {
    posted = []
    currentView = baseView('S2')
    const one = await render(FlowDetail, {})
    await openSettings(one)
    const two = await render(FlowDetail, {})
    await openSettings(two)
    assert.equal(globalThis.document.body.style.overflow, 'hidden', '两个都开着时当然锁着')
    await act(async () => { one.unmount() })
    assert.equal(globalThis.document.body.style.overflow, 'hidden', '还开着的那个必须继续锁着')
    await act(async () => { two.unmount() })
    assert.equal(globalThis.document.body.style.overflow, '', '最后一个关掉才解锁')
  })
}


// ---------------------------------------------------------------------------
// N03 一次请求的期限要覆盖正文：响应头到了不等于请求结束了。
//
// Response 在响应头到达时就 resolve，正文是之后才读的。只给 fetch 挂计时器，
// 正文停滞时计时器已经在 finally 里取消，请求永久挂着：轮询不再排下一轮，
// 按钮停在忙碌态。下面四条分别盯住「正文停滞 / 正文截断 / 合法慢响应 / 调用方取消」。
// ---------------------------------------------------------------------------

await check('N03：响应头到了、正文停滞，轮询在 8 秒期限收口并能重试', async () => {
  // 期限写成字面量：拿生产常量当基准再断言它自己被用过，改坏两边一起变，断言永远不会红。
  assert.equal(plugin.constants.pollTimeoutMs, 8000, '轮询的期限是 8 秒')
  currentView = baseView('S1')
  const sessionId = 'n03-poll-body-' + (++seq)
  const originalFetch = globalThis.fetch
  let stalled = true
  let stateCalls = 0
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/state')) {
      stateCalls += 1
      // 响应头先到、正文永远不来：这正是只包住 fetch 时计时器早已取消的那种卡法。
      if (stalled) return { ok: true, status: 200, json: () => new Promise(() => {}) }
    }
    return originalFetch(url, init)
  }
  const realSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms === 8000 ? 0 : ms, ...args)
  try {
    const renderer = await render(FlowDetail, { sessionId }, false)
    const tree = renderer.toJSON()
    assert.match(flat(tree), /宿主端 8 秒没有响应/, '正文停滞也要按期限说出来：' + flat(tree))
    assert.ok(buttonByText(tree, '立即重试'), '收口之后必须给一个能点的出口，而不是继续转圈')
    stalled = false
    const before = stateCalls
    await click(buttonByText(renderer.toJSON(), '立即重试'))
    assert.ok(stateCalls > before, '点了重试就一定要再发一次请求')
    assert.match(flat(renderer.toJSON()), /会话过期检测/, '重试拿到正文后界面必须恢复')
    await act(async () => { renderer.unmount() })
  } finally {
    globalThis.setTimeout = realSetTimeout
    globalThis.fetch = originalFetch
  }
})

await check('N03：写动作的正文停滞时按钮复位并说明，不假装成功', async () => {
  assert.equal(plugin.constants.actionTimeoutMs, 15000, '写动作的期限是 15 秒')
  const sessionId = 'n03-action-body-' + (++seq)
  currentView = baseView('S1', {
    waiting: true,
    waitingKind: 'answer',
    grill: {
      pending: { id: 'q_n03_body', question: '选哪个方案？', options: [{ label: '方案A' }, { label: '方案B' }], recommended: 0, allowCustom: false, at: '2026-11-21T10:00:00Z' },
      answeredCount: 0,
      awaiting: true,
    },
  })
  const renderer = await render(FlowDetail, { sessionId }, false)
  const originalFetch = globalThis.fetch
  const realSetTimeout = globalThis.setTimeout
  posted = []
  try {
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/action')) {
        posted.push(JSON.parse(init.body))
        return { ok: true, status: 200, json: () => new Promise(() => {}) }
      }
      return originalFetch(url, init)
    }
    globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms === 15000 ? 0 : ms, ...args)
    await click(buttonByText(renderer.toJSON(), '方案A'))
    const tree = renderer.toJSON()
    assert.match(flat(tree), /宿主端 15 秒没有响应/, '写动作的正文停滞要按期限说出来：' + flat(tree))
    assert.equal(buttonByText(tree, '方案A').props.disabled, false, '按钮必须复位，不能停在处理中')
    assert.equal(posted.length, 1, '正文没到就不能当成功再补一次提交')
    await act(async () => { renderer.unmount() })
  } finally {
    globalThis.setTimeout = realSetTimeout
    globalThis.fetch = originalFetch
  }
})

await check('N03：正文被截断时说成解析失败，不拿空数据糊过去', async () => {
  currentView = baseView('S1')
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/state')) {
        return { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected end of JSON input') } }
      }
      return originalFetch(url, init)
    }
    const renderer = await render(FlowDetail, { sessionId: 'n03-truncated-' + (++seq) }, false)
    assert.match(flat(renderer.toJSON()), /宿主返回的正文无法解析/, '截断的正文必须说成解析失败，不能显示成空列表')
    await act(async () => { renderer.unmount() })
  } finally {
    globalThis.fetch = originalFetch
  }
})

await check('N03：写动作的正文被截断时不能按成功收尾', async () => {
  const sessionId = 'n03-truncated-action-' + (++seq)
  currentView = baseView('S1', {
    waiting: true,
    waitingKind: 'answer',
    grill: {
      pending: { id: 'q_n03_cut', question: '选哪个方案？', options: [{ label: '方案A' }, { label: '方案B' }], recommended: 0, allowCustom: false, at: '2026-11-21T10:00:00Z' },
      answeredCount: 0,
      awaiting: true,
    },
  })
  const renderer = await render(FlowDetail, { sessionId }, false)
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async (url, init) => String(url).includes('/action')
      ? { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected end of JSON input') } }
      : originalFetch(url, init)
    await click(buttonByText(renderer.toJSON(), '方案A'))
    const tree = renderer.toJSON()
    assert.match(flat(tree), /宿主返回的正文无法解析/, '写动作读不到正文也要说出来')
    assert.equal(buttonByText(tree, '方案A').props.disabled, false, '按钮必须复位')
    await act(async () => { renderer.unmount() })
  } finally {
    globalThis.fetch = originalFetch
  }
})

await check('N03：合法的慢响应不会被误判超时', async () => {
  assert.equal(plugin.constants.flowTimeoutMs, 15000, '历史详情的期限是 15 秒')
  currentView = baseView('S1')
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/state')) {
        const snapshot = await (await originalFetch(url, init)).json()
        // 正文晚 80ms 才到：比 8 秒短得多，不该被当成失败。
        return { ok: true, status: 200, json: async () => { await new Promise((resolve) => setTimeout(resolve, 80)); return snapshot } }
      }
      return originalFetch(url, init)
    }
    const renderer = await render(FlowDetail, { sessionId: 'n03-slow-' + (++seq) }, false)
    await settle()
    const text = flat(renderer.toJSON())
    assert.match(text, /会话过期检测/, '慢一点的正文也要正常渲染：' + text)
    assert.doesNotMatch(text, /没有响应/, '正文慢不等于超时')
    await act(async () => { renderer.unmount() })
  } finally {
    globalThis.fetch = originalFetch
  }
})

await check('N03：调用方取消与真超时分开说话', async () => {
  resetHub([emptyMember('n03-cancel')]); posted = []
  const warns = []
  const realWarn = console.warn
  let missingSignal = false
  prepareHandler = (body, init) => {
    const signal = init && init.signal
    // 生产代码一旦不再传 signal，这里如实记下，最后由明确的断言失败收场。
    if (!signal || typeof signal.addEventListener !== 'function') { missingSignal = true; return response({ title: '兜底' }) }
    // 响应头已到、正文还挂着：取消到达时必须能把它打断，且被记成「取消」而不是「超时」。
    return { ok: true, status: 200, json: () => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
    }) }
  }
  const renderer = await renderHub({ sessionForWorkspace: async () => '' })
  console.warn = (...args) => { warns.push(args.join(' ')) }
  try {
    await click(buttonByText(renderer.toJSON(), 'n03-cancel'))
    await changeValue(fieldByAria(renderer.toJSON(), '需求原文'), '取消路径')
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })
    assert.equal(missingSignal, false, '标题请求必须带可中止的 signal')
    assert.match(flat(renderer.toJSON()), /宿主没有可用的会话/, '换不到会话要说出来')
    assert.equal(warns.some((line) => line.includes('timeout')), false, '取消不能被记成超时：' + warns.join(' | '))
  } finally {
    console.warn = realWarn
    prepareHandler = null
    await act(async () => { renderer.unmount() })
  }
})


await check('N13：确认目标变化后可关闭，双入口同帧只能提交一次，失败重试复用请求键', async () => {
  const sessionId = 'n13-cancel-shared'
  currentView = baseView('S2')
  posted = []
  const workbench = await render(FlowDetail, { sessionId }, false)
  const shortcut = await render(stageHint, { sessionId }, false)
  const work = (label) => buttonByText(workbench.toJSON(), label)
  const quick = (label) => buttonByText(shortcut.toJSON(), label)
  await click(work('放弃这次流程'))
  const oldConfirm = work('确认放弃')
  currentView = baseView('S2', { rollbackRevision: 'rollback-2' })
  await click(work('刷新'))
  assert.equal(work('确认放弃').props.disabled, true)
  await click(oldConfirm)
  assert.equal(posted.length, 0)
  assert.equal(work('再想想').props.disabled, false)
  const confirmRow = workbench.root.findAll((node) => node.type === 'div' && node.props.className === 'fg-row' && node.props.onKeyDown)[0]
  let intercepted = 0
  await act(async () => confirmRow.props.onKeyDown({ key: 'Escape', preventDefault() { intercepted++ }, stopPropagation() { intercepted++ } }))
  assert.equal(intercepted, 2)
  assert.ok(work('放弃这次流程'))
  await click(work('放弃这次流程'))
  await click(quick('放弃这次流程'))
  let release
  const responsePending = new Promise((resolve) => { release = resolve })
  actionHandler = () => responsePending
  try {
    const yes = work('确认放弃')
    const quickYes = quick('确认放弃')
    await act(async () => {
      yes.props.onClick()
      quickYes.props.onClick()
      yes.props.onClick()
    })
    assert.equal(posted.length, 1)
    assert.equal(work('处理中…').props.disabled, true)
    assert.equal(quick('处理中…').props.disabled, true)
    const request = posted[0]
    assert.ok(request.requestId)
    assert.equal(request.payload.expected.revision, 'rollback-2')
    await act(async () => { release({ ok: false, status: 503, json: async () => ({ error: '临时失败' }) }) })
    actionHandler = null
    await click(work('确认放弃'))
    assert.equal(posted.length, 2)
    assert.deepEqual(posted[1], request)
  } finally {
    actionHandler = null
    release?.({ ok: true, status: 200, json: async () => currentView })
  }
})

await check('R1：工作台可暂停，暂停后两处可恢复，同会话共享忙碌状态与重试请求', async () => {
  const sessionId = 'r1-pause-shared'
  const expected = { flowId: 'flow-1', stage: 'S2', revision: 'r1', pauseRevision: null }
  const descriptor = (action, pauseRevision) => ({ action, payload: { expected: { ...expected, pauseRevision } } })
  const pause = { pausedAt: '2026-12-02T08:00:00Z', resumeHint: '核对开发摘要' }
  const active = baseView('S2', { actions: { pauseControl: descriptor('pause', null) } })
  const suspended = baseView('S2', { waiting: true, waitingKind: 'gate', pause,
    actions: { pauseControl: descriptor('resume', 'pause-1') } })
  currentView = active
  posted = []
  const workbench = await render(FlowDetail, { sessionId }, false)
  const shortcut = await render(stageHint, { sessionId }, false)
  const work = (label) => buttons(workbench.toJSON()).find((node) => flat(node).includes(label))
  const quick = (label) => buttons(shortcut.toJSON()).find((node) => flat(node).includes(label))
  let release
  try {
    currentView = suspended
    await click(work('暂停流程'))
    assert.equal(posted[0].action, 'pause')
    assert.deepEqual(posted[0].payload.expected, expected)
    assert.equal(work('暂停流程'), undefined)
    assert.equal(work('放弃这次流程'), undefined)
    assert.equal(quick('放弃这次流程'), undefined)
    assert.match(JSON.stringify(workbench.toJSON()), /核对开发摘要/)
    assert.match(JSON.stringify(shortcut.toJSON()), /核对开发摘要/)

    actionHandler = () => new Promise((resolve) => { release = resolve })
    await act(async () => {
      work('恢复流程').props.onClick()
      quick('恢复流程').props.onClick()
    })
    assert.equal(posted.length, 2)
    assert.equal(posted[1].action, 'resume')
    assert.equal(work('恢复流程').props.disabled, true)
    assert.equal(quick('恢复流程').props.disabled, true)
    await act(async () => { release({ ok: false, status: 503, json: async () => ({ error: '临时失败' }) }) })
    assert.match(JSON.stringify(workbench.toJSON()), /临时失败/)
    actionHandler = null
    currentView = active
    await click(work('恢复流程'))
    assert.deepEqual(posted[2], posted[1])
    assert.ok(work('暂停流程'))
    assert.equal(quick('恢复流程'), undefined)
  } finally {
    actionHandler = null
    release?.({ ok: true, status: 200, json: async () => currentView })
    await act(async () => { workbench.unmount(); shortcut.unmount() })
  }
})

await check('N14：工作台与快捷栏使用建议 ID，保留独立的重提语义', async () => {
  const expected = { flowId: 'flow-1', stage: 'S3', revision: 'rollback-1' }
  const advisory = { decision: 'accept-advisories', reviewId: 'review-n14', advisoryIds: ['adv-1', 'adv-2'], expected }
  const revision = { reviewId: 'review-n14', expected }
  for (const surface of [FlowDetail, stageHint]) {
    posted = []
    currentView = baseView('S3', { waiting: true, waitingKind: 'gate',
      review: { id: 'review-n14', blocking: 0, angles: [] },
      gate: { blocked: { stage: 'S3', items: ['补证据'] } },
      actions: {
        acceptAdvisories: { allowed: true, action: 'gate', payload: advisory },
        acceptRisk: { allowed: false },
        requestRevision: { allowed: true, action: 'requestRevision', payload: revision },
      },
    })
    const renderer = await render(surface, {})
    const tree = renderer.toJSON()
    assert.equal(hasButton(tree, '带风险进入测试'), false)
    // R9：建议与干净通过后果相同（都进 S4），按钮共用一个名字，差别只在投递的 decision。
    await click(buttonByText(tree, '通过评审，进入测试'))
    assert.equal(posted.at(-1).action, 'gate')
    assert.deepEqual(posted.at(-1).payload, advisory)
    assert.ok(posted.at(-1).requestId)
    await click(buttonByText(renderer.toJSON(), '请评审补证据后重提'))
    assert.equal(posted.at(-1).action, 'requestRevision')
    assert.deepEqual(posted.at(-1).payload, revision)
  }
  const stages = stagesFor('S4')
  stages[2] = { ...stages[2], status: 'accepted_with_advisories', advisoryAcceptance: { advisoryIds: advisory.advisoryIds } }
  currentView = baseView('S4', { stages })
  assert.match(flat((await render(FlowDetail, {})).toJSON()), /已接受建议/)
})

await check('N15：已交件 S1 和活动 S2–S4 的升档明示重开并二次确认', async () => {
  for (const stage of ['S1', 'S2', 'S3', 'S4']) {
    posted = []
    currentView = baseView(stage, { doc: { at: '2026-11-17T10:00:00Z' } })
    const renderer = await render(FlowDetail, {})
    await openSettings(renderer)
    if (stage !== 'S1') await click(buttonByText(renderer.toJSON(), '执行档位'))
    await click(buttonByText(renderer.toJSON(), '升档并重开需求分析'))
    assert.equal(posted.length, 0)
    assert.match(flat(renderer.toJSON()), /重新提交需求文档/)
    await click(buttonByText(renderer.toJSON(), '确认改档并重开需求分析'))
    assert.equal(posted.at(-1).action, 'preset')
    assert.equal(posted.at(-1).payload.preset, 'strict')
    assert.equal(posted.at(-1).payload.confirmed, true)
    assert.equal(posted.at(-1).payload.expected.stage, stage)
    await click(buttonByText(renderer.toJSON(), '关闭'))
  }
})

// ---------------------------------------------------------------------------
// 收尾
// ---------------------------------------------------------------------------

for (const renderer of mounted) {
  await act(async () => { renderer.unmount() })
}

const failed = results.filter((item) => !item.ok)
for (const item of results) {
  console.log((item.ok ? 'ok   ' : 'FAIL ') + item.name + (item.ok ? '' : ' → ' + item.message))
}
console.log('')
console.log(failed.length === 0
  ? '全部通过：' + results.length + ' 项'
  : failed.length + ' / ' + results.length + ' 项失败')
process.exit(failed.length === 0 ? 0 : 1)