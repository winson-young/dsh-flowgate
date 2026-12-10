// 客户端单测（二）：左侧栏工作台面板、验收表、结项与追问卡。
// 共享环境与夹具在 ./helpers/client-host.mjs；本文件只放用例。
import assert from 'node:assert/strict'
import { act } from 'react-test-renderer'
import {
  state, require, h, styleNodes, docListeners,
  pressEscape, plugin, clientFactory, memoryStore, results,
  check, texts, findTags, flat, buttons,
  buttonByText, stagesFor, baseView, hubRevision, hubId,
  listCalls, addCalls, removeCalls, deleteCalls, outputCalls, flowCalls, ruleCalls,
  flowsById, rulesById, prepareCalls, prepareSignals, response,
  hubConflict, withoutFlows, flowPage, stageLabels, resolveWorkspaceStage,
  workspaceRules, mounted, render, click, changeValue,
  pressKey, settle, openSettings, switchGroup, hasButton,
  checkboxNodes, nodeByClass, nodeByTag, nodeByLabel, nodeByRole,
  inputByPlaceholder, registrations, fakeWorkspaces, stageHint, workspaceFlow,
  componentOf, FlowDetail, HubPanelIcon, TestRenderer, React,
  readFile, vm, createHash, webcrypto, fieldByAria, focusDomOf,
  grillView,
} from './helpers/client-host.mjs'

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
  state.members = members
  state.hubRevision = 1
  state.addResult = null
  listCalls.length = 0
  addCalls.length = 0
  removeCalls.length = 0
  deleteCalls.length = 0
  flowCalls.length = 0
  ruleCalls.length = 0
  flowsById.clear()
  rulesById.clear()
  state.flowHandler = null
  state.ruleHandler = null
  state.prepareHandler = null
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
  // 拆分后这份文件不再继承前一份用例留下的视图，展开详情前先摆好当前流程的视图。
  state.view = baseView('S2')
  state.addResult = alphaMember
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
  state.posted = []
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
    const start = state.posted.find((item) => item.action === 'start')
    assert.ok(start, JSON.stringify(state.posted))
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
  state.posted = []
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
    assert.equal(state.posted.filter((item) => item.action === 'start').length, 0)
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
    state.members = [alphaMember]
    state.hubRevision = 2
    await click(buttonByText(renderer.toJSON(), '添加目录…'))
    assert.deepEqual(addCalls, [{ path: 'D:/repo/beta', revision: hubRevision(1) }])
    assert.equal(listCalls.length, 2)
    assert.match(flat(renderer.toJSON()), /工作台名单已更新/)
    assert.ok(hasButton(renderer.toJSON(), 'alpha'))

    await click(buttonByText(renderer.toJSON(), '添加目录…'))
    assert.deepEqual(addCalls[1], { path: 'D:/repo/beta', revision: hubRevision(2) })
    assert.ok(flat(renderer.toJSON()).includes('D:/repo/beta'))
    assert.equal(listCalls.length, 2, '添加成功后直接采用响应里的版本')

    const beta = state.members.find((member) => member.name === 'beta')
    state.hubRevision = 4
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
  state.posted = []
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
    assert.deepEqual(state.posted, [])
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
    state.ruleHandler = (body) => Object.hasOwn(body, 'stages') ? response({ error: '规则保存失败，请重试' }, 500) : response({ rules: workspaceRules(body.workspaceId) })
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
    state.ruleHandler = null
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
  } finally { state.ruleHandler = null; await act(async () => { renderer.unmount() }) }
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
  state.view = baseView('S2')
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
  state.flowHandler = (body) => body.workspaceId === alpha.id && body.page === 2 ? delayedFlows : response(flowPage(body))
  state.ruleHandler = (body) => body.workspaceId === alpha.id ? delayedRules : response({ rules: workspaceRules(body.workspaceId) })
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
    state.flowHandler = null
    state.ruleHandler = null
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
    state.flowHandler = () => delayedFlows
    state.members = [{ ...member, missing: true }]
    await click(buttonByText(renderer.toJSON(), '刷新'))
    assert.equal(flowCalls.length, 2, '目录状态返回前分页请求已启动')
    assert.ok(flat(renderer.toJSON()).includes('目录不可用'))
    assert.equal(buttonByText(renderer.toJSON(), '刷新').props.disabled, false, '目录不可用时应取消加载状态，允许再次刷新')
    await act(async () => { releaseFlows(response({ error: '目录已消失' }, 400)) })
    await settle()
    assert.equal(buttonByText(renderer.toJSON(), '刷新').props.disabled, false)
    assert.ok(!flat(renderer.toJSON()).includes('目录已消失'), '已失效请求不能覆盖当前目录状态')
    state.flowHandler = null
    state.members = [member]
    await click(buttonByText(renderer.toJSON(), '刷新'))
    assert.equal(buttonByText(renderer.toJSON(), '刷新').props.disabled, false)
    assert.ok(flat(renderer.toJSON()).includes('恢复后任务01'), '恢复目录后能重新读取流程')
  } finally {
    releaseFlows(response({ flows: [], total: 0, page: 1, pageSize: 10, totalPages: 1 }))
    state.flowHandler = null
    await act(async () => { renderer.unmount() })
  }
})

await check('仅有完成或放弃记录时主区直接新建，历史详情不另开新建表单', async () => {
  for (const cancelled of [false, true]) {
    const member = { ...idleAlphaMember, flows: idleAlphaMember.flows.map((flow) => ({ ...flow, cancelled })) }
    resetHub([member])
    state.view = baseView('S4', { finished: true, cancelled })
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
  state.view = baseView('S4', { finished: true })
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
    state.view = baseView('S2')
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
      state.members = [{ ...alphaMember, activeCount: 0, waitingCount: 0 }]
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
  state.flowHandler = (body) => body.workspaceId === beta.id ? delayed : response(flowPage(body))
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
    state.flowHandler = null
    await act(async () => { renderer.unmount() })
  }
})

await check('流程读取失败或旧宿主缺少当前流程摘要时禁止新建，并可就地重试', async () => {
  for (const failure of [response({ error: '读取流程失败' }, 500), response({ flows: [], total: 0 })]) {
    resetHub([emptyMember('retry')])
    state.flowHandler = () => failure
    state.posted = []
    const renderer = await renderHub()
    try {
      await click(buttonByText(renderer.toJSON(), 'retry'))
      const primary = nodeByClass(renderer.toJSON(), 'fg-workspace-primary')
      assert.ok(flat(primary).includes('读取流程失败') || flat(primary).includes('流程数据不完整'))
      assert.equal(findTags(renderer.toJSON(), 'textarea').length, 0)
      assert.equal(state.posted.length, 0)
      state.flowHandler = null
      await click(buttonByText(primary, '重试'))
      assert.ok(hasButton(renderer.toJSON(), '开始需求分析'))
    } finally { state.flowHandler = null; await act(async () => { renderer.unmount() }) }
  }
})

await check('没有宿主会话服务时启动显示原因且不发送 start', async () => {
  resetHub([emptyMember('no-session')])
  state.posted = []
  const renderer = await renderHub()
  try {
    await click(buttonByText(renderer.toJSON(), 'no-session'))
    await changeValue(findTags(renderer.toJSON(), 'textarea')[0], '测试缺少会话服务')
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    assert.ok(flat(renderer.toJSON()).includes('宿主没有可用的会话'))
    assert.equal(state.posted.filter((item) => item.action === 'start').length, 0)
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('新建需求草稿跨规则保存、历史分页和刷新保留，工作区间互不串用', async () => {
  const alpha = { ...emptyMember('alpha'), flowCount: 23 }
  const beta = emptyMember('beta')
  resetHub([alpha, beta])
  flowsById.set(alpha.id, numberedFlows('已结束', 23))
  state.posted = []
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
    state.flowHandler = () => response({ error: '临时读取失败' }, 500)
    await click(buttonByText(renderer.toJSON(), '刷新'))
    assert.equal(findTags(renderer.toJSON(), 'textarea').length, 0)
    assert.equal(state.posted.length, 0)
    assert.equal(sessions.length, 0)
    state.flowHandler = null
    await click(buttonByText(renderer.toJSON(), '重试'))
    assertDraft()
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    assert.deepEqual(sessions, [alpha.path])
    assert.deepEqual(state.posted.find((item) => item.action === 'start').payload, { title: '先完整保留这份长需求', brief, preset: 'strict' })
    assert.equal(findTags(renderer.toJSON(), 'textarea')[0].props.value, '', '成功启动才清空本工作区草稿')
    await click(buttonByText(renderer.toJSON(), '工作区列表'))
    await click(buttonByText(renderer.toJSON(), 'beta'))
    assert.equal(findTags(renderer.toJSON(), 'textarea')[0].props.value, '乙工作区自己的草稿')
  } finally { state.flowHandler = null; await act(async () => { renderer.unmount() }) }
})

// ---------------------------------------------------------------------------
// 四阶段统一草稿、内容对照与自动整理的行为契约
// ---------------------------------------------------------------------------

await check('四阶段草稿切换保留，取消和Esc丢弃全部未保存改动', async () => {
  resetHub([emptyMember('all-stages')]); state.posted = []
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
    assert.deepEqual(state.posted, [])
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
  resetHub([emptyMember('write-direction')]); state.posted = []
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
    assert.deepEqual(state.posted, [])
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('流程S1沿用统一目录并支持toggleAnalysisRule和addAnalysisRule', async () => {
  state.posted = []
  const workspace = workspaceRules(hubId('unused-member')).stages.S1
  state.view = baseView('S1', { stageConfigs: { S1: { ids: ['clarity'], catalog: workspace.catalog, items: [workspace.catalog[0]], source: 'workspace' } } })
  const renderer = await render(FlowDetail, {})
  try {
    await openSettings(renderer)
    assert.ok(flat(nodeByRole(renderer.toJSON(), 'dialog')).includes('工作区默认'))
    const target = checkboxNodes(renderer.toJSON()).find((node) => node.props['aria-label'] === '明确验收标准')
    await act(async () => { target.props.onChange({ target: { checked: true } }) })
    assert.deepEqual(state.posted.at(-1).payload, { id: 'acceptance', enabled: true })
    assert.equal(state.posted.at(-1).action, 'toggleAnalysisRule')
    await click(buttonByText(renderer.toJSON(), '追加自定义需求规则'))
    await changeValue(inputByPlaceholder(renderer.toJSON(), '规则名称'), '确认错误路径')
    await click(buttonByText(nodeByRole(renderer.toJSON(), 'dialog'), '追加'))
    assert.equal(state.posted.at(-1).action, 'addAnalysisRule')
    assert.deepEqual(state.posted.at(-1).payload, { name: '确认错误路径', points: [] })
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('恢复已采用的默认只提交当前阶段', async () => {
  state.posted = []
  state.view = baseView('S3', { stageConfigs: { S3: { ids: ['security'], catalog: baseView('S3').angleCatalog, source: 'flow' } } })
  const renderer = await render(FlowDetail, {})
  try {
    await openSettings(renderer)
    assert.ok(flat(nodeByRole(renderer.toJSON(), 'dialog')).includes('本次流程临时调整'))
    await click(buttonByText(nodeByRole(renderer.toJSON(), 'dialog'), '恢复已采用的默认'))
    assert.equal(state.posted.at(-1).action, 'followStageDefaults')
    assert.deepEqual(state.posted.at(-1).payload, { stage: 'S3' })
    assert.equal(state.posted.length, 1)
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('输入需求原文时不发标题请求，按 Enter 才一次性生成标题', async () => {
  resetHub([emptyMember('prepare-on-start')]); state.posted = []
  state.prepareHandler = () => response({ title: '模型标题', status: 'ready' })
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
    assert.deepEqual(sessions, []); assert.deepEqual(state.posted, [])
    assert.ok(!flat(renderer.toJSON()).includes('正在生成'))
    assert.ok(!flat(renderer.toJSON()).includes('重新生成'))
    assert.ok(!flat(renderer.toJSON()).includes('已自动生成'))
    assert.equal(await pressKey(input(), { shiftKey: true }), 0, 'Shift + Enter 交由浏览器插入换行')
    assert.equal(await pressKey(input(), { nativeEvent: { keyCode: 229 } }), 0, '输入法确认不启动流程')
    assert.deepEqual(state.posted, [])
    assert.equal(await pressKey(input()), 1)
    await settle()
    // 提交时才带上完整原文请求一次标题，结果直接进 start payload。
    assert.deepEqual(prepareCalls, [{ workspaceId: hubId('prepare-on-start-member'), brief: raw }])
    assert.ok(prepareSignals[0] && typeof prepareSignals[0].addEventListener === 'function', '标题请求必须挂上可中止的 signal')
    assert.deepEqual(sessions, ['D:/repo/prepare-on-start'])
    const start = state.posted.filter((item) => item.action === 'start')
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
  } finally { state.prepareHandler = null; await act(async () => { renderer.unmount() }) }
})

await check('标题生成超时被中止后照常启动，不提示错误也不卡按钮', async () => {
  resetHub([emptyMember('prepare-timeout')]); state.posted = []
  const aborted = []
  // 宿主一直不回：只有客户端自己的期限能收掉这次请求。
  let missingSignal = false
  state.prepareHandler = (body, init) => new Promise((resolve, reject) => {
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
    const start = state.posted.filter((item) => item.action === 'start')
    assert.equal(start.length, 1)
    assert.deepEqual(start[0].payload, { title: '超时原文标题', preset: 'fast', brief: raw })
    assert.deepEqual(sessions, ['D:/repo/prepare-timeout'])
    assert.deepEqual(warns, ['[dsh-flowgate] 自动生成标题回落到原文派生：timeout'], '降级原因要留在诊断日志里')
  } finally { globalThis.setTimeout = realSetTimeout; console.warn = realWarn; state.prepareHandler = null; await act(async () => { renderer.unmount() }) }
})

await check('换不到会话时立即收掉在飞的标题请求，且不当作降级记日志', async () => {
  resetHub([emptyMember('prepare-cancel')]); state.posted = []
  const aborted = []
  let missingSignal = false
  state.prepareHandler = (body, init) => new Promise((resolve, reject) => {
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
    assert.equal(state.posted.filter((item) => item.action === 'start').length, 0)
    assert.ok(flat(renderer.toJSON()).includes('工作区目录已不存在'), '换不到会话要把原因显示出来')
    assert.ok(!flat(renderer.toJSON()).includes('正在启动…'), '按钮不能卡在启动中')
    assert.deepEqual(warns, [], '调用方主动取消不是降级，不该写诊断日志')
  } finally { globalThis.setTimeout = realSetTimeout; console.warn = realWarn; state.prepareHandler = null; await act(async () => { renderer.unmount() }) }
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
  resetHub([emptyMember('prepare-limit')]); state.posted = []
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
    assert.deepEqual(prepareCalls, []); assert.deepEqual(sessions, []); assert.deepEqual(state.posted, [])
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('标题生成失败静默回落到本地标题，重复点击只启动一次', async () => {
  resetHub([emptyMember('prepare-fallback')]); state.posted = []
  state.prepareHandler = () => response({ error: '模型暂不可用' }, 503)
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
    const start = state.posted.filter((item) => item.action === 'start')
    assert.equal(start.length, 1)
    assert.deepEqual(start[0].payload, { title: '原文标题', preset: 'fast', brief: raw })
    // 宿主返回错误与真超时是两种原因，日志要能区分，不能都写成 timeout。
    assert.deepEqual(warns, ['[dsh-flowgate] 自动生成标题回落到原文派生：unavailable'], '宿主不可用不能被记成超时')
  } finally { console.warn = realWarn; state.prepareHandler = null; await act(async () => { renderer.unmount() }) }
})

await check('进行中只展示需求原文，详情取最新view而非打开时快照', async () => {
  const flow = { ...alphaMember.flows[0], sessionId: 'sess-latest-requirement', brief: '快照旧原文', summary: '快照旧整理稿' }
  resetHub([{ ...alphaMember, flows: [flow] }])
  state.view = baseView('S2', { title: '最新流程标题', brief: '  最新原文\n  保留缩进  ', summary: '最新整理稿\n第二条验收' })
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
    assert.equal(paragraphs[0].children.join(''), state.view.brief)
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('旧流程带summary字段也只展示brief，不再出现整理稿', async () => {
  state.view = baseView('S2', { brief: '旧需求第一行\n第二行', summary: '旧版整理稿残留' })
  const renderer = await render(FlowDetail, {})
  try {
    const detail = nodeByClass(renderer.toJSON(), 'fg-flow-requirement')
    assert.equal(findTags(detail, 'p')[0].children.join(''), state.view.brief)
    assert.ok(!flat(detail).includes('旧版整理稿残留'), '旧快照的整理稿字段一律忽略')
    assert.equal(findTags(detail, 'details').length, 0, '不再有「查看需求原文」的折叠块')
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('长需求原文可展开和收起全文，按钮关联正文', async () => {
  const brief = '  未整理原文\n' + '原始约束'.repeat(220) + '  '
  state.view = baseView('S2', { brief, summary: '这份整理稿不该出现' })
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
    // 整行不再是按钮：打开详情的是行内的主按钮，删除是另一个按钮。
    const rows = findTags(renderer.toJSON(), 'div').filter((node) => node.props.className === 'fg-flow-row')
    assert.equal(rows.length, 2)
    const summaries = rows.map((row) => nodeByClass(row, 'fg-flow-summary').children.join(''))
    assert.deepEqual(summaries, ['历史行里应显示的旧原文', '没有整理稿时的旧需求摘要'])
    assert.ok(!summaries[0].includes('整理后的可见历史摘要'))
  } finally { await act(async () => { renderer.unmount() }) }
})

const flowRowNodes = (renderer) => findTags(renderer.toJSON(), 'div').filter((node) => node.props.className === 'fg-flow-row')

await check('只有结束的流程才显示删除入口', async () => {
  resetHub([alphaMember])
  const renderer = await renderHub()
  try {
    await click(buttonByText(renderer.toJSON(), 'alpha'))
    const rows = flowRowNodes(renderer)
    assert.equal(rows.length, 2)
    const labels = rows.map((row) => {
      const button = findTags(row, 'button').find((node) => node.props.className === 'fg-flow-row-delete')
      return button ? button.props['aria-label'] : null
    })
    // f1 进行中、f2 已结束：删除不能成为跳过门禁的捷径。
    assert.deepEqual(labels, [null, '删除流程：导出报表'])
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('删除终态流程要二次确认，确认后列表少一条并说明审计流水已一并删除', async () => {
  resetHub([idleAlphaMember])
  const renderer = await renderHub()
  try {
    await click(buttonByText(renderer.toJSON(), 'alpha'))
    const deleteEntry = () => findTags(renderer.toJSON(), 'button').find((node) => node.props.className === 'fg-flow-row-delete')
    const dialog = () => findTags(renderer.toJSON(), 'div').find((node) => node.props.className === 'fg-modal')
    await click(deleteEntry())
    assert.ok(dialog(), '点删除先出确认框')
    assert.ok(flat(dialog()).includes('审计流水会一起删除'), flat(dialog()))
    await click(buttonByText(dialog(), '取消'))
    assert.equal(deleteCalls.length, 0, '取消不发请求')
    assert.equal(flowRowNodes(renderer).length, 2, '取消后整条记录还在')
    await click(deleteEntry())
    await click(buttonByText(dialog(), '删除这条流程'))
    await settle()
    assert.equal(deleteCalls.length, 1)
    assert.deepEqual(deleteCalls[0], { workspaceId: hubId('alpha-member'), flowId: 'f1' })
    assert.equal(flowRowNodes(renderer).length, 1)
    assert.ok(flat(renderer.toJSON()).includes('已删除「会话过期检测」'))
  } finally { await act(async () => { renderer.unmount() }) }
})

// 只实现模态框使用的选择器，保留渲染后的DOM顺序与焦点身份。

await check('延迟保存禁用控件时原生summary仍参与Tab与Shift+Tab首尾回绕', async () => {
  const member = emptyMember('saving-focus')
  resetHub([member])
  let release
  state.ruleHandler = (body) => Object.hasOwn(body, 'stages') ? new Promise((resolve) => { release = resolve }) : response({ rules: workspaceRules(body.workspaceId) })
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
    state.ruleHandler = null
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
  state.view = baseView('S4', { acceptance: acceptanceOf(['pass', 'fail', 'uncovered', 'pending']) })
  const tree = (await render(FlowDetail, {})).toJSON()
  assert.equal(findTags(tree, 'table').length, 1)
  for (const text of ['独立浏览器测量', '选择目标并比较边界', '测量记录 0', 'src/ui.js:12', 'assert.equal(view, 0)', '命令：node test/ui.test.mjs · 退出码 0', 'layout-0.json', '未通过', '未覆盖', '待验证', '缺少真实浏览器']) assert.ok(flat(tree).includes(text), text)
})

await check('scope展示冻结的验证方法和步骤', async () => {
  state.view = baseView('S2')
  state.view.scope.acceptance[0] = { ...state.view.scope.acceptance[0], method: 'API 请求', procedure: '先过期再请求接口' }
  const text = flat((await render(FlowDetail, {})).toJSON())
  assert.ok(text.includes('验证方法：API 请求'))
  assert.ok(text.includes('验证步骤：先过期再请求接口'))
})

await check('N20 环境受限结项采用服务端文案并提交当前报告 ID', async () => {
  state.view = baseView('S4', {
    waiting: true,
    test: { id: 'test-current' },
    closureDecision: { testId: 'test-current', kind: 'accepted_with_gaps', requiresUncovered: false, requiresExcluded: true },
  })
  state.posted = []
  const renderer = await render(FlowDetail, {})
  await click(buttonByText(renderer.toJSON(), '结束流程'))
  assert.equal(state.posted.length, 0)
  await click(buttonByText(renderer.toJSON(), '确认结束流程'))
  const payload = state.posted.find((item) => item.action === 'gate').payload
  assert.equal(payload.testId, 'test-current')
  assert.equal(payload.acceptExcluded, true)
  assert.notEqual(payload.acceptUncovered, true)
})

await check('S4未全通过时按钮标出需确认，两步确认后才提交例外结项', async () => {
  // 按钮文案统一成一个短词：缺口性质由旁边的账本行说明，不再把三种长句塞进按钮。
  for (const statuses of [['pass', 'uncovered'], ['pending'], ['fail', 'uncovered']]) {
    state.view = baseView('S4', { waiting: true, acceptance: acceptanceOf(statuses) })
    state.posted = []
    const renderer = await render(FlowDetail, {})
    // R9：有缺口时按钮同样叫「结束流程」——第一次点击只摊开清单，第二次才投递。
    assert.ok(buttons(renderer.toJSON()).some((node) => flat(node) === '结束流程'), '有缺口时也给结束流程')
    await click(buttonByText(renderer.toJSON(), '结束流程'))
    assert.equal(state.posted.length, 0, '第一次点击只展开缺口，不发请求')
    await click(buttonByText(renderer.toJSON(), '确认结束流程'))
    const payload = state.posted.find((item) => item.action === 'gate').payload
    assert.equal(payload.acceptUncovered, true)
    assert.equal(payload.acceptanceNote, undefined)
    assert.deepEqual(state.view.acceptance.items.map((item) => item.status), statuses)
  }
})

await check('S4 缺少证据时留空采用系统判定，改写必须说清缺什么（E2E-05）', async () => {
  state.view = baseView('S4', {
    waiting: true,
    acceptance: acceptanceOf(['pass', 'uncovered']),
    evidenceState: [
      { id: 'AC-1', status: 'verified' },
      { id: 'AC-2', status: 'missing', reason: '未取得当前版本的布局回执' },
    ],
    test: { id: 'test-missing-evidence' },
    closureDecision: { testId: 'test-missing-evidence', kind: 'accepted_with_gaps', requiresUncovered: true, requiresExcluded: false },
  })
  state.posted = []
  const renderer = await render(FlowDetail, {})
  const tree = () => renderer.toJSON()
  assert.match(flat(tree()), /缺少证据/)
  // R9：按钮只有一个名字，缺证条目靠点下去先摊开清单来拦，而不是靠文案改口。
  assert.ok(buttons(tree()).some((node) => flat(node) === '结束流程'), '有缺证条目时也给结束流程')
  await click(buttonByText(tree(), '结束流程'))
  assert.equal(state.posted.length, 0, '第一次点击只摊开缺口，不投递')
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
  const actions = state.posted.filter((item) => item.action === 'gate')
  assert.equal(actions.length, 1)
  assert.equal(actions[0].payload.decision, 'pass')
  assert.equal(actions[0].payload.testId, 'test-missing-evidence')
  assert.equal(actions[0].payload.acceptUncovered, true)
  assert.deepEqual(actions[0].payload.uncoveredReasons, { 'AC-2': '当前宿主无法采集布局回执' })
})

await check('AC全通过但测试要点未通过时仍明确接受例外', async () => {
  for (const result of ['fail', 'uncovered', 'excluded']) {
    state.view = baseView('S4', { waiting: true, acceptance: acceptanceOf(['pass']), test: { directions: [{ id: 'smoke', points: [{ point: '独立验证', result }] }] } })
    state.posted = []
    const renderer = await render(FlowDetail, {})
    await click(buttonByText(renderer.toJSON(), '结束流程'))
    assert.equal(state.posted.length, 0)
    await click(buttonByText(renderer.toJSON(), '确认结束流程'))
    assert.equal(state.posted.find((item) => item.action === 'gate').payload.acceptUncovered, true)
  }
})

await check('测试要点 failed: 0 但 AC 一条没过时，两套账分别显示', async () => {
  // 这正是真实流程里出现过的那种：测试要点没有 fail，但 AC 0 通过 / 3 未覆盖。
  // 只报「失败 0 项」会让人以为没事，所以两套数字必须并排出现。
  state.view = baseView('S4', {
    waiting: true,
    acceptance: acceptanceOf(['uncovered', 'uncovered', 'uncovered']),
    test: { failed: 0, directions: [{ id: 'smoke', name: '冒烟验证', points: [{ point: '主路径可用', result: 'uncovered' }] }] },
  })
  state.posted = []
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
  assert.equal(state.posted.find((item) => item.action === 'gate').payload.acceptUncovered, true)
})

await check('流程以带缺口方式结束后，门禁卡显示缺口而不是绿色已完成', async () => {
  state.view = baseView('S4', {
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
  state.view = baseView('S4', { waiting: true, acceptance: acceptanceOf(['pass']),
    closureDecision: { testId: 'test-clean', kind: 'passed', requiresUncovered: false, requiresExcluded: false } })
  state.posted = []
  const renderer = await render(FlowDetail, {})
  await click(buttonByText(renderer.toJSON(), '结束流程'))
  const payload = state.posted.find((item) => item.action === 'gate').payload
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
    state.view = baseView(stage, { waiting: true, ...patch })
    state.posted = []
    const renderer = await render(FlowDetail, {})
    const fields = findTags(renderer.toJSON(), 'textarea').filter((node) => node.props['aria-label'] === '退回说明（可选）')
    assert.equal(fields.length, 0, stage + ' 不该再有退回说明输入框')
    await click(buttonByText(renderer.toJSON(), '退回开发修复'))
    const payload = state.posted.find((item) => item.action === 'gate').payload
    assert.equal(payload.to, 'S2')
    assert.equal(payload.note, undefined, '不再附带用户手写的退回说明')
  }
})

await check('N01 空回退账 last 为 {} 时不冒充退回单', async () => {
  // last 永远是对象，空记录是 {}（N01）。渲染层必须看单据自己的字段，不能只看对象真假——
  // 否则没有回退记录时，界面会凭空多出一条「退回 · 原因」的空说明。
  const remediation = { reason: 'test-rejected', note: '', items: [{ ac: 'AC-1', summary: '补空账断言', source: 'test', severity: 'MAJOR', status: 'pending' }], advisories: [] }
  const emptyRollbacks = { total: 0, byTrigger: {}, byReason: {}, skipped: 0, last: {}, log: [] }
  state.view = baseView('S2', { remediation, rollbacks: emptyRollbacks })
  const emptyText = flat((await render(FlowDetail, {})).toJSON())
  assert.ok(emptyText.includes('测试未通过'), emptyText)
  assert.equal(emptyText.includes('退回 · 测试未通过'), false, 'last 为 {} 时不能拼出触发方')
  assert.equal(emptyText.includes('（RB-'), false, 'last 为 {} 时不能拼出退回单号')
  // 反例：真有一张单据时这些字段必须照常显示，不能把判空写成永远不显示。
  const last = { id: 'RB-1', at: '2026-11-17T09:20:00Z', from: 'S4', to: 'S2', trigger: 'test', reason: 'test-rejected', note: '补空账断言', evidence: ['AC-1 未覆盖'], redirected: false }
  state.view = baseView('S2', { remediation, rollbacks: { ...emptyRollbacks, total: 1, last, log: [last] } })
  const filledText = flat((await render(FlowDetail, {})).toJSON())
  assert.ok(filledText.includes('测试退回 · 测试未通过（RB-1）'), filledText)
  assert.ok(filledText.includes('依据：AC-1 未覆盖'), filledText)
})
await check('S2展示自动修复清单与建议数量', async () => {
  state.view = baseView('S2', { remediation: { reason: '验收未覆盖', note: '补真实测量', items: [{ ac: 'AC-1', summary: '修正对齐边界', source: 'test', severity: 'MAJOR', status: 'pending' }], advisories: [{}] } })
  const text = flat((await render(FlowDetail, {})).toJSON())
  for (const wanted of ['本轮修复清单', '验收未覆盖', '补真实测量', '修正对齐边界', '另有 1 条建议']) assert.ok(text.includes(wanted), text)
})

await check('FG-09 终态将退回清单显示为历史并保留原记录', async () => {
  for (const cancelled of [true, false]) {
    state.view = baseView('S2', {
      active: false, finished: true, cancelled, stage: null, endedStage: 'S2',
      remediation: { items: [
        { ac: 'AC-1', summary: '当时缺少执行记录', status: 'pending' },
        { ac: 'AC-2', summary: '当时结果不符', status: 'fail' },
        { ac: 'AC-3', summary: '旧记录缺状态' },
      ], advisories: [{}] },
    })
    const text = flat((await render(FlowDetail, {})).toJSON())
    for (const wanted of ['退回记录（历史）', '当时未验证', '当时缺少执行记录', '未通过', '状态未记录', '当时不计入修复要求']) {
      assert.ok(text.includes(wanted), text)
    }
    assert.doesNotMatch(text, /本轮修复清单|待修复/)
  }
})

await check('零阻塞仍显示完整严重度与未覆盖AC，fast只折叠余项', async () => {
  const findings = Array.from({ length: 5 }, (_, index) => ({ severity: 'MINOR', summary: 'minor-' + index, file: 'src/auth/session.ts', ac: 'AC-1', acMatched: true, fileInScope: true }))
  state.view = baseView('S3', { acceptance: acceptanceOf(['uncovered']), review: { counts: { total: 5, critical: 0, major: 0, minor: 5, blocking: 0, advisories: 5, unscoped: 0 }, angles: [{ id: 'correctness', name: '正确性', verdict: 'advisory', findings }] } })
  const tree = (await render(FlowDetail, {})).toJSON()
  const text = flat(tree)
  for (const wanted of ['无阻塞项', '共 5 条发现', 'MINOR 5', '未覆盖 1', '共 1 个角度', '展开其余 2 条发现', 'minor-4']) assert.ok(text.includes(wanted), text)
  const details = findTags(tree, 'details').find((node) => flat(node).includes('展开其余'))
  assert.ok(details && !details.props.open, '余项使用原生details折叠，所有发现仍在树内')
  assert.equal(findTags(details, 'div').filter((node) => node.props.className === 'fg-item fg-finding').length, 2)
})

await check('摘要分开实现验证生效执行，技术哈希仅在诊断详情内', async () => {
  state.view = baseView('S2', { acceptance: acceptanceOf(['uncovered']), runtime: { status: 'unverified', hostRevision: 'host-hash', expectedClientRevision: 'client-hash' }, snapshot: { id: 'snapshot-hash', complete: false, files: [], errors: ['读取失败'] }, stageSummary: { implementation: { status: 'complete', text: '已完成实现' }, verification: acceptanceOf(['uncovered']).counts, runtime: { status: 'unverified', text: '页面尚未核对' }, execution: { status: 'idle', text: '等待独立验证' }, review: { total: 3 }, test: { total: 3 } } })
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
    state.view = baseView('S2')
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

function answerButtons(tree) {
  const opts = nodeByClass(tree, 'fg-hint-answer-opts') || nodeByClass(tree, 'fg-hint-answer-opts fg-hint-answer-opts-multi')
  return opts ? buttons(opts) : []
}

await check('阶段提示：S1 决策问题在 dock 里直接作答，选项与推荐项同源', async () => {
  state.view = grillView()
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
  state.view = grillView()
  const renderer = await render(stageHint, {})
  state.posted = []
  await click(answerButtons(renderer.toJSON())[1])
  assert.equal(state.posted.length, 1, '一次点击只投递一条请求')
  assert.equal(state.posted[0].action, 'answer')
  assert.deepEqual(state.posted[0].payload, { questionId: 'q_dock_1', selected: ['顺带发一条用户发言'], customText: '' })
})

await check('阶段提示：自定义答案 Ctrl+Enter 与按钮同源，禁用时不出现入口', async () => {
  state.view = grillView()
  const renderer = await render(stageHint, {})
  state.posted = []
  await click(buttonByText(renderer.toJSON(), '其他答案…'))
  assert.equal(buttonByText(renderer.toJSON(), '提交答案').props.disabled, true, '空草稿不能提交')
  await changeValue(findTags(renderer.toJSON(), 'textarea')[0], '  按我的方案来  ')
  const input = findTags(renderer.toJSON(), 'textarea')[0]
  assert.equal(buttonByText(renderer.toJSON(), '提交答案').props.disabled, false)
  assert.equal(await pressKey(input, { ctrlKey: true }), 1, 'Ctrl+Enter 要吞掉默认换行')
  assert.equal(state.posted.length, 1)
  assert.deepEqual(state.posted[0].payload, { questionId: 'q_dock_1', selected: [], customText: '按我的方案来' })
  // allowCustom === false：自定义入口完全不出现。
  const base = grillView()
  state.view = grillView({ grill: { ...base.grill, pending: { ...base.grill.pending, allowCustom: false } } })
  const tree = (await render(stageHint, {})).toJSON()
  // buttonByText 找不到时自己就会抛错，断言「不存在」只能用 buttons 自己找。
  assert.equal(buttons(tree).some((node) => flat(node).includes('其他答案…')), false, 'allowCustom:false 时不出现自定义入口')
  assert.equal(findTags(tree, 'textarea').length, 0)
})

await check('阶段提示：提交中锁住答案按钮，失败给出可读报错', async () => {
  state.view = grillView()
  const renderer = await render(stageHint, {})
  const originalFetch = globalThis.fetch
  let release
  const gate = new Promise((resolve) => { release = resolve })
  state.posted = []
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/action')) {
      state.posted.push(JSON.parse(init.body))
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
    assert.equal(state.posted.length, 1, '在飞时再点不会重复投递')
    const busy = renderer.toJSON()
    for (const node of answerButtons(busy)) assert.equal(node.props.disabled, true, '在飞时按钮锁住')
    assert.match(flat(busy), /提交中…/)
    await act(async () => {
      press(answerButtons(renderer.toJSON())[0])
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    assert.equal(state.posted.length, 1, '1.5 秒轮询窗口里连点也只发一次')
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
  const sessionId = 'hint-swap-' + (++state.seq)
  state.view = grillView()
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
    state.view = grillView({ grill: { ...base.grill, pending: { ...base.grill.pending, id: 'q_dock_2' } } })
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
  const sessionId = 'hint-answer-' + (++state.seq)
  state.view = grillView()
  const renderer = await render(stageHint, { session: { sessionId } }, false)
  assert.ok(nodeByClass(renderer.toJSON(), 'fg-hint-answer'))
  state.view = grillView({ grill: { pending: null, answeredCount: 1, awaiting: false } })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1650)) })
  const tree = renderer.toJSON()
  assert.equal(nodeByClass(tree, 'fg-hint-answer'), null)
  assert.equal(buttons(tree).some((node) => flat(node) === '其他答案…'), false)
})

await check('阶段提示：等待说明按 waitingKind 分流，只有可作答时才指向快捷答案', async () => {
  const why = (tree) => flat(nodeByClass(tree, 'fg-hint-why'))
  state.view = grillView()
  assert.equal(why((await render(stageHint, {})).toJSON()), '点上面的快捷答案，或到「流程工作台」回答')
  state.view = baseView('S1', { waiting: true, waitingKind: 'answer' })
  assert.equal(why((await render(stageHint, {})).toJSON()), '到左侧栏「流程工作台」回答这个问题')
  state.view = baseView('S1', { waiting: true, waitingKind: 'doc' })
  assert.equal(why((await render(stageHint, {})).toJSON()), '在左侧栏「流程工作台」确认后才继续')
  state.view = baseView('S2', { waiting: true, waitingKind: 'gate' })
  assert.equal(why((await render(stageHint, {})).toJSON()), '在左侧栏「流程工作台」确认后才继续')
})

await check('阶段提示：同目录邻居的流程只说一句，不冒充本会话的阶段，但挡住启动入口', async () => {
  const sessionId = 'hint-neighbor-' + (++state.seq)
  // 别人的流程在跑：本会话没有流程。阶段仍然只念自己的（这里没有），
  // 但「这片目录还能不能再开一条」由 G69 决定——所以启动入口不给，提示条说清是谁、在哪一侧。
  const blocker = { sessionId: 'owner', title: '共享提示', stage: 'S2', label: '开发', relation: 'same', cwd: '/repo' }
  state.view = baseView('S2', {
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
  state.view = baseView('S2', {
    workspace: { path: '/repo', active: true, flow: workspaceFlow({ sessionId, stage: 'S2', label: '开发' }), neighbors: [workspaceFlow({ sessionId: 'owner' })], blockedBy: null },
  })
})

await check('阶段提示：挡住启动的那条流程按关系说清位置（同目录 / 上级 / 子目录）', async () => {
  for (const [relation, expected] of [['same', '和你同一个目录'], ['ancestor', '在你的上级目录'], ['descendant', '在你的子目录']]) {
    // 每次换一个会话：视图按会话缓存，复用同一个会话会让第二、三轮读到上一轮的旧摘要。
    const sessionId = 'hint-relation-' + relation + '-' + (++state.seq)
    state.view = baseView('S1', {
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
  const sessionId = 'hint-free-' + (++state.seq)
  state.view = baseView('S1', { workspace: { path: '/repo', active: false, flow: null, neighbors: [], blockedBy: null } })
  const tree = (await render(stageHint, { session: { sessionId } }, false)).toJSON()
  assert.ok(buttonByText(tree, '开始需求分析'), '目录空着就必须能开新流程')
  assert.equal(nodeByClass(tree, 'fg-hint-why'), null, '没有邻居就不念邻居')
})

await check('阶段提示：自己有流程时不念邻居，只显示自己的阶段', async () => {
  const sessionId = 'hint-own-' + (++state.seq)
  state.view = baseView('S2', {
    workspace: { path: '/repo', active: true, flow: workspaceFlow({ sessionId, stage: 'S2', label: '开发' }), neighbors: [workspaceFlow({ sessionId: 'owner' })] },
  })
  const text = flat((await render(stageHint, { session: { sessionId } }, false)).toJSON())
  assert.ok(!text.includes('同目录另有流程'), '自己有流程时不念邻居：' + text)
  assert.ok(text.includes('S2 开发'), '显示的是自己的阶段：' + text)
})

await check('历史详情按 flowId 取，只读渲染，不出现当前流程的门禁', async () => {
  const sessionId = 'detail-history-' + (++state.seq)
  state.view = baseView('S1', { brief: '历史流程的原始需求', doc: { html: '<p>当初的文档</p>', pending: true, interrupted: false } })
  state.posted = []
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
    assert.ok(text.includes('历史记录：对齐确认只可查看'), '历史里的文档不给批准与换预设')
    // 文件路径收在「技术细节」里：这一屏的主体是功能清单与验收标准，路径要靠展开才看见。
    assert.match(text, /需求复述.*历史流程的原始需求.*冻结 scope.*这次要做成的事.*会话过期检测/)
    assert.equal(findTags(renderer.toJSON(), 'iframe').length, 0)
    await click(buttonByText(renderer.toJSON(), '技术细节'))
    const treeTitles = findTags(renderer.toJSON(), 'div')
      .filter((node) => node.props?.role === 'treeitem')
      .map((node) => node.props.title)
    assert.deepEqual(treeTitles, ['src', 'src/auth', 'src/auth/session.ts'])
    await click(buttonByText(renderer.toJSON(), '留痕文档'))
    const [iframe] = findTags(renderer.toJSON(), 'iframe')
    assert.equal(iframe.props.srcDoc, state.view.doc.html)
    assert.equal(iframe.props.sandbox, '')
    assert.equal(hasButton(renderer.toJSON(), '批准并冻结 scope'), false)
    assert.ok(!hasButton(renderer.toJSON(), '开始需求分析'), '历史详情不暴露新建入口')
    assert.equal(state.posted.length, 0)
  } finally { globalThis.fetch = originalFetch }
})

await check('当前流程的详情仍可操作门禁（历史只读不影响正常入口）', async () => {
  const sessionId = 'detail-live-' + (++state.seq)
  state.view = baseView('S2')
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
    state.view = baseView(nextStage, { grill: { pending, awaiting: true, answeredCount: 0 }, waiting: true, waitingKind: 'answer' })
    const sessionId = 'answer-stage-' + (++state.seq)
    const panel = await render(FlowDetail, { sessionId }, false)
    const dock = await render(stageHint, { session: { sessionId } }, false)
    try {
      state.posted = []
      for (const renderer of [panel, dock]) {
        const tree = renderer.toJSON()
        assert.ok(findTags(tree, 'span').some((node) => node.props?.className === 'fg-badge info' && flat(node) === stage + ' ' + label))
        await click(buttonByText(tree, '只发文档'))
      }
      assert.deepEqual(state.posted.map((entry) => entry.payload), [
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
    state.view = viewOf(pending)
    const sessionId = 'answer-multi-' + (++state.seq)
    const isDock = entry === stageHint
    const renderer = await render(entry, isDock ? { session: { sessionId } } : { sessionId }, false)
    const button = (text) => buttonByText(renderer.toJSON(), text)
    const selected = () => ['Alpha', 'Beta', 'Gamma'].map((label) => button(label).props['aria-pressed'])
    const submitChoices = (count) => button(isDock ? '提交（' + count + '）' : '提交选择（已选 ' + count + ' 项）')
    const input = () => findTags(renderer.toJSON(), 'textarea').find((node) => node.props['aria-label'] === '自定义答案')
    const customButton = isDock ? '其他答案…' : '自定义答案'
    try {
      state.posted = []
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
      assert.equal(state.posted.length, 0, '切换选项不投递')
      assert.equal(flat(renderer.toJSON()).includes('至少选 1 项'), false)
      await click(submitChoices(2))
      assert.deepEqual(state.posted.at(-1).payload, { questionId: 'q-multi', selected: ['Beta', 'Gamma'], customText: '' })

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
      assert.deepEqual(state.posted.at(-1).payload, { questionId: 'q-multi', selected: [], customText: '自定义方案' })

      await click(button('Gamma'))
      state.view = viewOf({ ...pending, id: 'q-next' })
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1650)) })
      assert.deepEqual(selected(), [false, false, false], '新题即使选项相同也从空选择开始')
      assert.equal(input(), undefined)
      assert.equal(submitChoices(0).props.disabled, true)
      await click(button(customButton))
      assert.equal(input().props.value, '', '新题草稿从空文本开始')
      await click(button('Alpha'))
      await click(submitChoices(1))
      assert.deepEqual(state.posted.at(-1).payload, { questionId: 'q-next', selected: ['Alpha'], customText: '' })
    } finally {
      await act(async () => { renderer.unmount() })
    }
  }
})

await check('阶段提示：只有 is_recommended 为真才展示推荐徽标', async () => {
  state.view = grillView({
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
  state.view = baseView('S1', {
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
  state.view = baseView('S3', {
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
  state.view = baseView('S3', {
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
  state.view = baseView('S1')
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
  state.posted = []
  state.view = baseView('S1', {
    title: '旧标题',
    doc: { html: '<html><body>对齐确认</body></html>', recommendedPreset: 'fast', reason: '只改两个文件', at: '2026-11-17T09:20:00Z', pending: true },
    waiting: true,
    waitingKind: 'doc',
  })
  const originalFetch = globalThis.fetch
  let release = null
  let hangNextState = false
  const gate = new Promise((resolve) => { release = resolve })
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/action')) {
      state.posted.push(JSON.parse(init.body))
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
  state.posted = []
  state.view = baseView('S1', {
    doc: { html: '<html><body>对齐确认</body></html>', recommendedPreset: 'fast', reason: '只改两个文件', at: '2026-11-17T09:20:00Z', pending: true },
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
  state.posted = []
  // 写操作仍在飞时触发刷新，验证宿主修订顺序优先于请求完成顺序。
  const sessionId = 'g10-race-' + (++state.seq)
  const doc = { html: '<html><body>对齐确认</body></html>', recommendedPreset: 'fast', reason: '只改两个文件', at: '2026-11-17T09:20:00Z', pending: true }
  const shared = { doc, waiting: true, waitingKind: 'doc', revision: 10, instanceId: 'host-a' }
  state.view = baseView('S1', shared)
  const originalFetch = globalThis.fetch
  let release = null
  const gate = new Promise((resolve) => { release = resolve })
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/action')) {
      const body = JSON.parse(init.body)
      state.posted.push(body)
      // 旧动作回包先被压住，刷新可取到更新的视图。
      if (body.payload?.decision === 'approve') {
        await gate
        return response(baseView('S1', { ...shared, title: '批准后的状态', revision: 11 }))
      }
      return response(baseView('S1', { ...shared, title: '跳过后的状态', revision: 12 }))
    }
    if (String(url).includes('/state')) return response(state.view)
    return originalFetch(url, init)
  }
  try {
    const first = await render(FlowDetail, { sessionId }, false)
    const second = await render(FlowDetail, { sessionId }, false)
    await click(buttonByText(first.toJSON(), '批准并冻结 scope'))
    // 用同一实例上的「批准并冻结 scope」当探针：另一个实例正在投递时它也置灰。
    assert.equal(buttonByText(second.toJSON(), '批准并冻结 scope').props.disabled, true)
    state.view = baseView('S1', { ...shared, title: '跳过后的状态', revision: 12 })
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
  state.view = baseView('S1', { title: '重启前的状态', revision: 50, instanceId: 'host-a' })
  const renderer = await render(FlowDetail, {})
  assert.match(flat(renderer.toJSON()), /重启前的状态/)
  // 宿主重启 / 插件重载：实例换了，号从 0 重新数。新号即使更小也必须接受，
  // 否则客户端会永远停在最后一次成功的那份视图上。
  state.view = baseView('S1', { title: '重启后的状态', revision: 3, instanceId: 'host-b' })
  await click(buttonByText(renderer.toJSON(), '刷新'))
  assert.match(flat(renderer.toJSON()), /重启后的状态/, '换实例后新号即使更小也必须接受')
  // 同一个实例内号仍然单调：更小的号照样要拒。
  state.view = baseView('S1', { title: '迟到的旧状态', revision: 2, instanceId: 'host-b' })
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
  const sessionId = 'g10-old-view-fact-' + (++state.seq)
  const doc = { html: '<html><body>对齐确认</body></html>', recommendedPreset: 'fast', reason: '只改两个文件', at: '2026-11-17T09:20:00Z', pending: true }
  const shared = { doc, waiting: true, waitingKind: 'doc', title: '当前状态', revision: 100, instanceId: 'host-a' }
  state.view = baseView('S1', shared)
  const originalFetch = globalThis.fetch
  let actionCalls = 0
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/action')) {
      actionCalls += 1
      if (actionCalls === 1) return response({ error: '体检未通过，不能冻结 scope' }, 409)
      return response(baseView('S1', { ...shared, title: '更旧的快照', revision: 50 }))
    }
    if (String(url).includes('/state')) return response(state.view)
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
  const sessionId = 'g10-force-' + (++state.seq)
  state.view = baseView('S1')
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
  const sessionId = 'g16-swap-' + (++state.seq)
  const grillOf = (id) => ({
    waiting: true,
    waitingKind: 'answer',
    grill: {
      pending: { id, question: '选哪个方案？', options: [{ label: '方案A' }, { label: '方案B' }], recommended: 0, allowCustom: false, at: '2026-11-21T10:00:00Z' },
      answeredCount: 0,
      awaiting: true,
    },
  })
  state.view = baseView('S1', grillOf('q_card_1'))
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
    state.view = baseView('S1', grillOf('q_card_2'))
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
  const sessionId = 'g16-throw-' + (++state.seq)
  state.view = baseView('S1', {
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
    state.ruleHandler = (body, init) => new Promise((resolve, reject) => {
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
    state.ruleHandler = null
    await act(async () => { renderer.unmount() })
  }
})

// ---------------------------------------------------------------------------
// G15 写操作的结果只有一个出口：失败必须说出来，破坏性操作的确认态失败时不收起
// ---------------------------------------------------------------------------

{
  state.posted = []
  state.view = baseView('S2', { waiting: true, waitingKind: 'gate' })
  const renderer = await render(FlowDetail, {})
  try {
    state.actionHandler = () => response({ error: '宿主拒绝了这次操作' }, 503)
    await click(buttonByText(renderer.toJSON(), '放弃这次流程'))
    await click(buttonByText(renderer.toJSON(), '确认放弃'))
    const text = flat(renderer.toJSON())
    await check('G15：放弃流程失败时说出原因，且不收起确认态', () => {
      assert.ok(text.includes('宿主拒绝了这次操作'), '取消失败必须说出原因：' + text)
      assert.ok(buttonByText(renderer.toJSON(), '确认放弃'), '失败还收起确认态，等于告诉用户「已经办好了」')
      assert.equal(state.posted.length, 1, '只能提交一次')
    })
  } finally {
    state.actionHandler = null
    await act(async () => { renderer.unmount() })
  }
}

{
  state.posted = []
  state.view = baseView('S3', { waiting: true, waitingKind: 'gate' })
  const renderer = await render(FlowDetail, {})
  try {
    state.actionHandler = () => response({ error: '宿主拒绝了这次操作' }, 503)
    await click(buttonByText(renderer.toJSON(), '回到需求分析调整 scope'))
    await click(buttonByText(renderer.toJSON(), '确认退回需求分析'))
    const text = flat(renderer.toJSON())
    await check('G15：退回 S1 失败时说出原因，且不收起确认态', () => {
      assert.ok(text.includes('宿主拒绝了这次操作'), '退回失败必须说出原因：' + text)
      assert.ok(buttonByText(renderer.toJSON(), '确认退回需求分析'), '失败还收起确认态，等于告诉用户「已经退回了」')
      assert.equal(state.posted.length, 1, '只能提交一次')
    })
  } finally {
    state.actionHandler = null
    await act(async () => { renderer.unmount() })
  }
}

{
  state.posted = []
  state.view = baseView('S1', {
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
    state.actionHandler = () => response({ error: '当前阶段不能换档位' }, 503)
    await click(buttonByText(renderer.toJSON(), '大需求严格执行'))
    await click(buttonByText(renderer.toJSON(), '确认改档并重开需求分析'))
    await check('G15：换档位失败时卡片里给出提示，不是点了没反应', () => {
      const text = flat(renderer.toJSON())
      assert.ok(text.includes('当前阶段不能换档位'), '换档失败必须说出原因：' + text)
      assert.equal(state.posted[0].action, 'preset')
    })
  } finally {
    state.actionHandler = null
    await act(async () => { renderer.unmount() })
  }
}

{
  state.posted = []
  state.view = baseView('S2', { waiting: true, waitingKind: 'gate' })
  const renderer = await render(FlowDetail, {})
  try {
    state.actionHandler = () => response({ error: '宿主拒绝了这次操作' }, 503)
    await click(buttonByText(renderer.toJSON(), '自动通过'))
    await check('G15：切门禁模式失败时说明原因，选中态不变也不装作成功', () => {
      const text = flat(renderer.toJSON())
      assert.ok(text.includes('宿主拒绝了这次操作'), '切模式失败必须说出原因：' + text)
      assert.equal(state.posted[0].action, 'setGateMode')
      assert.equal(state.posted[0].payload.mode, 'auto')
    })
  } finally {
    state.actionHandler = null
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

  state.view = baseView('S1')
  const first = await render(FlowDetail, {})
  const firstId = 's' + state.seq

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

  state.view = baseView('S1')
  const second = await render(FlowDetail, {})
  const secondId = 's' + state.seq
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
    state.view = baseView('S1')
    // 先正常渲染一次把状态拿到手，再让后续轮询挂住：这样缓存里确实有它，删不删看得出来。
    const busy = await render(FlowDetail, { sessionId: 'g17-busy' }, false)
    let release = null
    const baseFetch = globalThis.fetch
    globalThis.fetch = (url, init) => {
      const target = String(url)
      if (target.includes('/state') && target.includes('g17-busy')) {
        return new Promise((resolve) => {
          release = () => resolve({ ok: true, status: 200, json: async () => state.view })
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
    state.posted = []
    state.view = baseView('S2')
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
    state.posted = []
    state.view = baseView('S2')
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
  state.view = baseView('S1')
  const sessionId = 'n03-poll-body-' + (++state.seq)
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
  const sessionId = 'n03-action-body-' + (++state.seq)
  state.view = baseView('S1', {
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
  state.posted = []
  try {
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/action')) {
        state.posted.push(JSON.parse(init.body))
        return { ok: true, status: 200, json: () => new Promise(() => {}) }
      }
      return originalFetch(url, init)
    }
    globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms === 15000 ? 0 : ms, ...args)
    await click(buttonByText(renderer.toJSON(), '方案A'))
    const tree = renderer.toJSON()
    assert.match(flat(tree), /宿主端 15 秒没有响应/, '写动作的正文停滞要按期限说出来：' + flat(tree))
    assert.equal(buttonByText(tree, '方案A').props.disabled, false, '按钮必须复位，不能停在处理中')
    assert.equal(state.posted.length, 1, '正文没到就不能当成功再补一次提交')
    await act(async () => { renderer.unmount() })
  } finally {
    globalThis.setTimeout = realSetTimeout
    globalThis.fetch = originalFetch
  }
})

await check('N03：正文被截断时说成解析失败，不拿空数据糊过去', async () => {
  state.view = baseView('S1')
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/state')) {
        return { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected end of JSON input') } }
      }
      return originalFetch(url, init)
    }
    const renderer = await render(FlowDetail, { sessionId: 'n03-truncated-' + (++state.seq) }, false)
    assert.match(flat(renderer.toJSON()), /宿主返回的正文无法解析/, '截断的正文必须说成解析失败，不能显示成空列表')
    await act(async () => { renderer.unmount() })
  } finally {
    globalThis.fetch = originalFetch
  }
})

await check('N03：写动作的正文被截断时不能按成功收尾', async () => {
  const sessionId = 'n03-truncated-action-' + (++state.seq)
  state.view = baseView('S1', {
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
  state.view = baseView('S1')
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
    const renderer = await render(FlowDetail, { sessionId: 'n03-slow-' + (++state.seq) }, false)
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
  resetHub([emptyMember('n03-cancel')]); state.posted = []
  const warns = []
  const realWarn = console.warn
  let missingSignal = false
  state.prepareHandler = (body, init) => {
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
    state.prepareHandler = null
    await act(async () => { renderer.unmount() })
  }
})


await check('N13：确认目标变化后可关闭，双入口同帧只能提交一次，失败重试复用请求键', async () => {
  const sessionId = 'n13-cancel-shared'
  state.view = baseView('S2')
  state.posted = []
  const workbench = await render(FlowDetail, { sessionId }, false)
  const shortcut = await render(stageHint, { sessionId }, false)
  const work = (label) => buttonByText(workbench.toJSON(), label)
  const quick = (label) => buttonByText(shortcut.toJSON(), label)
  await click(work('放弃这次流程'))
  const oldConfirm = work('确认放弃')
  state.view = baseView('S2', { rollbackRevision: 'rollback-2' })
  await click(work('刷新'))
  assert.equal(work('确认放弃').props.disabled, true)
  await click(oldConfirm)
  assert.equal(state.posted.length, 0)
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
  state.actionHandler = () => responsePending
  try {
    const yes = work('确认放弃')
    const quickYes = quick('确认放弃')
    await act(async () => {
      yes.props.onClick()
      quickYes.props.onClick()
      yes.props.onClick()
    })
    assert.equal(state.posted.length, 1)
    assert.equal(work('处理中…').props.disabled, true)
    assert.equal(quick('处理中…').props.disabled, true)
    const request = state.posted[0]
    assert.ok(request.requestId)
    assert.equal(request.payload.expected.revision, 'rollback-2')
    await act(async () => { release({ ok: false, status: 503, json: async () => ({ error: '临时失败' }) }) })
    state.actionHandler = null
    await click(work('确认放弃'))
    assert.equal(state.posted.length, 2)
    assert.deepEqual(state.posted[1], request)
  } finally {
    state.actionHandler = null
    release?.({ ok: true, status: 200, json: async () => state.view })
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
  state.view = active
  state.posted = []
  const workbench = await render(FlowDetail, { sessionId }, false)
  const shortcut = await render(stageHint, { sessionId }, false)
  const work = (label) => buttons(workbench.toJSON()).find((node) => flat(node).includes(label))
  const quick = (label) => buttons(shortcut.toJSON()).find((node) => flat(node).includes(label))
  let release
  try {
    state.view = suspended
    await click(work('暂停流程'))
    assert.equal(state.posted[0].action, 'pause')
    assert.deepEqual(state.posted[0].payload.expected, expected)
    assert.equal(work('暂停流程'), undefined)
    assert.equal(work('放弃这次流程'), undefined)
    assert.equal(quick('放弃这次流程'), undefined)
    assert.match(JSON.stringify(workbench.toJSON()), /核对开发摘要/)
    assert.match(JSON.stringify(shortcut.toJSON()), /核对开发摘要/)

    state.actionHandler = () => new Promise((resolve) => { release = resolve })
    await act(async () => {
      work('恢复流程').props.onClick()
      quick('恢复流程').props.onClick()
    })
    assert.equal(state.posted.length, 2)
    assert.equal(state.posted[1].action, 'resume')
    assert.equal(work('恢复流程').props.disabled, true)
    assert.equal(quick('恢复流程').props.disabled, true)
    await act(async () => { release({ ok: false, status: 503, json: async () => ({ error: '临时失败' }) }) })
    assert.match(JSON.stringify(workbench.toJSON()), /临时失败/)
    state.actionHandler = null
    state.view = active
    await click(work('恢复流程'))
    assert.deepEqual(state.posted[2], state.posted[1])
    assert.ok(work('暂停流程'))
    assert.equal(quick('恢复流程'), undefined)
  } finally {
    state.actionHandler = null
    release?.({ ok: true, status: 200, json: async () => state.view })
    await act(async () => { workbench.unmount(); shortcut.unmount() })
  }
})

await check('N14：工作台与快捷栏使用建议 ID，保留独立的重提语义', async () => {
  const expected = { flowId: 'flow-1', stage: 'S3', revision: 'rollback-1' }
  const advisory = { decision: 'accept-advisories', reviewId: 'review-n14', advisoryIds: ['adv-1', 'adv-2'], expected }
  const revision = { reviewId: 'review-n14', expected }
  for (const surface of [FlowDetail, stageHint]) {
    state.posted = []
    state.view = baseView('S3', { waiting: true, waitingKind: 'gate',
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
    assert.equal(state.posted.at(-1).action, 'gate')
    assert.deepEqual(state.posted.at(-1).payload, advisory)
    assert.ok(state.posted.at(-1).requestId)
    await click(buttonByText(renderer.toJSON(), '请评审补证据后重提'))
    assert.equal(state.posted.at(-1).action, 'requestRevision')
    assert.deepEqual(state.posted.at(-1).payload, revision)
  }
  const stages = stagesFor('S4')
  stages[2] = { ...stages[2], status: 'accepted_with_advisories', advisoryAcceptance: { advisoryIds: advisory.advisoryIds } }
  state.view = baseView('S4', { stages })
  assert.match(flat((await render(FlowDetail, {})).toJSON()), /已接受建议/)
})

await check('N15：已交件 S1 和活动 S2–S4 的升档明示重开并二次确认', async () => {
  for (const stage of ['S1', 'S2', 'S3', 'S4']) {
    state.posted = []
    state.view = baseView(stage, { doc: { at: '2026-11-17T10:00:00Z' } })
    const renderer = await render(FlowDetail, {})
    await openSettings(renderer)
    if (stage !== 'S1') await click(buttonByText(renderer.toJSON(), '执行档位'))
    await click(buttonByText(renderer.toJSON(), '升档并重开需求分析'))
    assert.equal(state.posted.length, 0)
    assert.match(flat(renderer.toJSON()), /重新提交对齐确认/)
    await click(buttonByText(renderer.toJSON(), '确认改档并重开需求分析'))
    assert.equal(state.posted.at(-1).action, 'preset')
    assert.equal(state.posted.at(-1).payload.preset, 'strict')
    assert.equal(state.posted.at(-1).payload.confirmed, true)
    assert.equal(state.posted.at(-1).payload.expected.stage, stage)
    await click(buttonByText(renderer.toJSON(), '关闭'))
  }
})

// ---------------------------------------------------------------------------
// 验收账本的 observed：断言计数、失败行与命令原始输出
// ---------------------------------------------------------------------------

// observed 是服务端的投影：有就展示，没有就整块不出现，前端不能凭空造一行。
function acceptanceWithObserved(observed) {
  const items = [{
    id: 'AC-1', when: '会话超过 30 分钟', then: '返回 401',
    method: '自动化', procedure: '跑会话用例', status: 'fail', summary: '断言未通过',
    citations: [], command: 'node test/session.test.mjs', exitCode: 1, artifact: '', version: 'v1', reason: '',
    observed,
  }]
  return { version: 'v1', items, counts: { total: 1, pending: 0, pass: 0, fail: 1, uncovered: 0 } }
}

await check('验收账本展示断言通过数与失败数', async () => {
  state.view = baseView('S4', { acceptance: acceptanceWithObserved({ assertions: { passed: 12, failed: 1 } }) })
  const tree = (await render(FlowDetail, {})).toJSON()
  assert.ok(texts(tree).includes('断言：通过 12 · 失败 1'), flat(tree))
})

await check('验收账本逐行展示失败行，只有第一行带标签且最多三行', async () => {
  state.view = baseView('S4', { acceptance: acceptanceWithObserved({
    failedLines: ['期望 401，实际 200', 'at session.test.mjs:12', 'at run.test.mjs:30', '不该出现的第四行'],
  }) })
  const tree = (await render(FlowDetail, {})).toJSON()
  const lines = texts(tree)
  assert.ok(lines.includes('失败行：期望 401，实际 200'), flat(tree))
  assert.ok(lines.includes('at session.test.mjs:12'), flat(tree))
  assert.ok(lines.includes('at run.test.mjs:30'), flat(tree))
  // 每行都带标签会让人以为这是四行独立提示；超出的行不渲染，否则表会被一整段堆栈撑开。
  assert.equal(lines.filter((line) => line.startsWith('失败行：')).length, 1)
  assert.equal(lines.some((line) => line.includes('不该出现的第四行')), false)
})

await check('查看原始输出按工作区、流程与 id 取正文并渲染在弹窗里', async () => {
  // 取输出的调用记录是模块级的，用例之间不能互相看见对方发的请求。
  outputCalls.length = 0
  state.view = baseView('S4', { acceptance: acceptanceWithObserved({
    assertions: { passed: 12, failed: 1 },
    output: { id: 'out-1', bytes: 2048, chunks: 1, truncated: false },
  }) })
  const renderer = await render(FlowDetail, { workspaceId: 'w-alpha' })
  try {
    await click(buttonByText(renderer.toJSON(), '查看原始输出'))
    await settle()
    assert.equal(outputCalls.length, 1)
    assert.deepEqual(outputCalls[0], { workspaceId: 'w-alpha', flowId: 'flow-1', id: 'out-1' })
    const dialog = findTags(renderer.toJSON(), 'div').find((node) => node.props.className === 'fg-modal')
    assert.ok(dialog, '点按钮要打开弹窗')
    assert.ok(flat(dialog).includes('命令原始输出'), flat(dialog))
    assert.ok(flat(dialog).includes('2048 字节 · 1 段'), flat(dialog))
    assert.ok(flat(dialog).includes('命令原始输出：out-1'), flat(dialog))
    await click(buttonByText(dialog, '关闭'))
    await settle()
    assert.equal(findTags(renderer.toJSON(), 'div').some((node) => node.props.className === 'fg-modal'), false)
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('结项后的流程不提供查看原始输出入口，断言与失败行照旧展示', async () => {
  outputCalls.length = 0
  state.view = baseView('S4', {
    finished: true,
    acceptance: acceptanceWithObserved({
      assertions: { passed: 12, failed: 1 },
      failedLines: ['期望 401，实际 200'],
      output: { id: 'out-2', bytes: 10, chunks: 1, truncated: true },
    }),
  })
  const tree = (await render(FlowDetail, { workspaceId: 'w-alpha' })).toJSON()
  assert.equal(buttons(tree).some((node) => flat(node).includes('查看原始输出')), false, '结项后不再取输出')
  assert.ok(texts(tree).includes('断言：通过 12 · 失败 1'), flat(tree))
  assert.ok(texts(tree).includes('失败行：期望 401，实际 200'), flat(tree))
  assert.equal(outputCalls.length, 0)
})

await check('没有工作区 id 时不提供查看原始输出入口，也不拿空值发请求', async () => {
  outputCalls.length = 0
  state.view = baseView('S4', { acceptance: acceptanceWithObserved({
    assertions: { passed: 12, failed: 1 },
    output: { id: 'out-3', bytes: 8, chunks: 1, truncated: false },
  }) })
  const tree = (await render(FlowDetail, {})).toJSON()
  assert.equal(buttons(tree).some((node) => flat(node).includes('查看原始输出')), false)
  assert.equal(outputCalls.length, 0)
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
