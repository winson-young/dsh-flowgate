// 客户端单测的共享环境（第三步拆分自 test/client.test.mjs 的 1-536 行）。
// 这里放宿主替身（document / window / localStorage / CSSStyleSheet / crypto）、
// 渲染与点击工具、以及模块级可变状态 state；用例文件只写用例，不再复制这一坨。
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

await import('../../lib/client.js')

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
  const outputs = ['对齐确认 + scope.json', '代码变更', '评审报告', '测试报告']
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
      features: [{ id: 'F-1', what: '会话过期检测', done_when: '过期后返回 401' }],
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
    // 服务端恒返回四阶段的目录与生效勾选；界面只读这一份，不再回退到顶层 catalog。
    get stageConfigs() {
      const s1 = [
        { id: 'clarity', name: '明确需求目标', points: ['说明现状与目标'] },
        { id: 'acceptance', name: '明确验收标准', points: ['逐条给出验收行为'] },
      ]
      return {
        S1: { ids: s1.map((entry) => entry.id), catalog: s1, items: s1, source: 'default' },
        S2: { ids: this.ruleIds, catalog: this.ruleCatalog, items: this.ruleCatalog.filter((entry) => this.ruleIds.includes(entry.id)), source: 'default' },
        S3: { ids: this.angles.map((entry) => entry.id), catalog: this.angleCatalog, items: this.angles, source: 'default' },
        S4: { ids: this.directions.map((entry) => entry.id), catalog: this.directionCatalog, items: this.directions, source: 'default' },
      }
    },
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
          effects: mode === 'reopen' ? ['重新提交对齐确认'] : [] }]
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

// 模块级可变状态集中在一个对象里（第三步拆分）：抽成 helper 后，用例文件给字段赋值
// 不再受「import 绑定只读」限制，而 fetch 桩与用例读到的仍是同一份。
export const state = {
  view: null, // 当前视图，用例里逐条改写
  posted: [], // 发出去的请求体
  members: [], // 面板读的「用户添加过的工作区」名单：默认空，用例里按需塞
  hubRevision: 1,
  seq: 0, // 用例内唯一 id 计数
  addResult: null, // add 的返回值要能定制：空目录与有任务/规则的目录要分别断言
  flowHandler: null,
  ruleHandler: null,
  prepareHandler: null,
  actionHandler: null, // 写操作（/action）的返回可以定制
  outputHandler: null, // 命令原始输出的返回可以定制：真实正文由宿主侧存，替身只回一段能认出来的文本
}
// 面板读的是「用户添加过的工作区」名单：默认空，用例里按需塞。
const hubRevision = (version) => String(version).repeat(64)
const hubId = (name) => 'w_' + createHash('sha256').update(name).digest('hex')
// add 的返回值要能定制：空目录与有任务/规则的目录要分别断言。
const listCalls = []
const addCalls = []
const removeCalls = []
const deleteCalls = []
const outputCalls = []
const flowCalls = []
const ruleCalls = []
const flowsById = new Map()
const rulesById = new Map()
// 写操作（/action）的返回可以定制：失败提示与确认态都靠它验证。
const prepareCalls = []
// 整理请求必须挂上可中止的 signal：超时和「换不到会话」都要能收掉在飞的请求。
const prepareSignals = []
const response = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data })
const hubConflict = () => response({ code: 'hub-registry-conflict', error: '工作台名单已更新，请重新载入后再试。' }, 409)
const withoutFlows = ({ flows: _flows, ...member }) => member
function flowPage(body) {
  const member = state.members.find((item) => item.id === body.workspaceId)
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
  const stored = rulesById.get(workspaceId) || { configured: false, ids: null, custom: [], customCount: 0 }
  if (stored.stages) return stored
  // 成员登记时只带扁平的 S2 规则；这里展开成四阶段，供 /hub/rules 读取。
  const stages = Object.fromEntries(Object.keys(stageLabels).map((stage) => [stage, resolveWorkspaceStage(stage,
    stage === 'S2' && stored.configured ? { ids: stored.ids, custom: stored.custom || [], edits: [] } : null)]))
  return { ...stored, stages }
}
globalThis.fetch = async (url, init) => {
  const target = String(url)
  if (target.includes('/hub/members')) {
    listCalls.push(1)
    return response({ revision: hubRevision(state.hubRevision), members: state.members.map(withoutFlows), file: '~/.dsh-flowgate/hub.json' })
  }
  if (target.includes('/hub/flows')) {
    const body = JSON.parse(init.body)
    assert.equal(init.method, 'POST')
    assert.equal(typeof body.workspaceId, 'string')
    assert.equal(Object.hasOwn(body, 'path'), false)
    flowCalls.push(body)
    return state.flowHandler ? state.flowHandler(body) : response(flowPage(body))
  }
  if (target.includes('/hub/prepare')) {
    const body = JSON.parse(init.body)
    assert.equal(Object.hasOwn(body, 'path'), false)
    assert.equal(typeof (body.workspaceId ?? body.sessionId), 'string')
    assert.ok(!(body.workspaceId && body.sessionId))
    prepareCalls.push(body)
    prepareSignals.push(init.signal || null)
    return state.prepareHandler ? state.prepareHandler(body, init) : response({ title: body.brief.split(/\r?\n/).find((line) => line.trim())?.trim() || '', status: 'fallback' })
  }
  if (target.includes('/hub/rules')) {
    const body = JSON.parse(init.body)
    assert.equal(init.method, 'POST')
    assert.equal(typeof body.workspaceId, 'string')
    assert.equal(Object.hasOwn(body, 'path'), false)
    ruleCalls.push(body)
    if (state.ruleHandler) return state.ruleHandler(body, init)
    if (Object.hasOwn(body, 'stages')) {
      const previous = workspaceRules(body.workspaceId)
      const stages = Object.fromEntries(Object.keys(stageLabels).map((stage) => [stage, resolveWorkspaceStage(stage, body.stages[stage], previous.stages[stage])]))
      rulesById.set(body.workspaceId, { ...previous, stages, ...stages.S2, customCount: stages.S2.custom.length })
    }
    return response({ rules: workspaceRules(body.workspaceId) })
  }
  if (target.includes('/hub/add')) {
    const body = JSON.parse(init.body)
    addCalls.push(body)
    if (body.revision !== hubRevision(state.hubRevision)) return hubConflict()
    const existing = state.members.find((item) => item.path === body.path)
    const member = existing || state.addResult || {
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
      state.members = state.members.concat(member)
      state.hubRevision += 1
    }
    return response({
      revision: hubRevision(state.hubRevision),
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
    if (body.revision !== hubRevision(state.hubRevision)) return hubConflict()
    state.members = state.members.filter((member) => member.id !== body.workspaceId)
    state.hubRevision += 1
    return response({ removed: true, revision: hubRevision(state.hubRevision) })
  }
  if (target.includes('/hub/flow/delete')) {
    const body = JSON.parse(init.body)
    deleteCalls.push(body)
    const member = state.members.find((item) => item.id === body.workspaceId)
    const list = flowsById.get(body.workspaceId) ?? member?.flows ?? []
    const flow = list.find((item) => item.id === body.flowId)
    if (!flow) return response({ code: 'hub-flow-missing', error: '这个工作区里没有这条流程。' }, 404)
    // 服务端会再判一次终态：替身照做，前端就不能靠按钮是否渲染来兜底。
    if (!flow.finished && !flow.cancelled) return response({ code: 'hub-flow-running', error: '这条流程还没结束，不能删除。' }, 409)
    const next = list.filter((item) => item.id !== body.flowId)
    if (flowsById.has(body.workspaceId)) flowsById.set(body.workspaceId, next)
    if (member) {
      member.flows = next
      member.flowCount = Math.max(0, (member.flowCount ?? next.length) - 1)
    }
    return response({ deleted: 1 })
  }
  if (target.includes('/hub/flow/output')) {
    const body = JSON.parse(init.body)
    assert.equal(init.method, 'POST')
    outputCalls.push(body)
    if (state.outputHandler) return state.outputHandler(body)
    return response({ id: body.id, chunks: 1, text: '命令原始输出：' + body.id, at: '2026-12-07T00:00:00.000Z' })
  }
  if (target.includes('/action')) {
    const body = JSON.parse(init.body)
    state.posted.push(body)
    if (state.actionHandler) return state.actionHandler(body, init)
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  }
  return { ok: true, status: 200, json: async () => state.view }
}

const mounted = []
async function render(Component, props, withSession = true) {
  const input = withSession ? { ...(props || {}), sessionId: 's' + (++state.seq) } : (props || {})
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

const registrations = []
const fakeWorkspaces = { list: { getSnapshot: () => ({ items: [] }), subscribe: () => () => {} } }
plugin.apply({
  slots: {
    inject(_name, callback) { callback() },
    register(options, Component) { registrations.push({ options, Component }) },
  },
  get(name) { return name === 'workspaces' ? fakeWorkspaces : undefined },
})

const stageHint = registrations.find((item) => item.options.name === 'conversation.input.dock').Component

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
const componentOf = (name) => registrations.find((item) => item.options.name === name).Component
// 流程详情没有独立插槽：它是面板内部组件，由插件单独导出给单测用。
const FlowDetail = plugin.components.FlowDetail
assert.equal(typeof FlowDetail, 'function', '面板内嵌的流程详情要能被单测直接渲染')
const HubPanelIcon = componentOf('sidebar.panellist')

function fieldByAria(tree, label) {
  const field = [...findTags(tree, 'textarea'), ...findTags(tree, 'input')].find((node) => node.props['aria-label'] === label)
  assert.ok(field, '找不到输入：' + label)
  return field
}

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

export {
  require, h, styleNodes, docListeners, pressEscape,
  plugin, clientFactory, memoryStore, results, check,
  texts, findTags, flat, buttons, buttonByText,
  stagesFor, baseView, hubRevision, hubId, listCalls,
  addCalls, removeCalls, deleteCalls, outputCalls, flowCalls, ruleCalls, flowsById,
  rulesById, prepareCalls, prepareSignals, response, hubConflict,
  withoutFlows, flowPage, stageLabels, resolveWorkspaceStage, workspaceRules,
  mounted, render, click, changeValue, pressKey,
  settle, openSettings, switchGroup, hasButton, checkboxNodes,
  nodeByClass, nodeByTag, nodeByLabel, nodeByRole, inputByPlaceholder,
  registrations, fakeWorkspaces, stageHint, workspaceFlow, componentOf,
  FlowDetail, HubPanelIcon, TestRenderer, React, readFile,
  vm, createHash, webcrypto, fieldByAria, focusDomOf, grillView,
}
