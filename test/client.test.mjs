// 客户端单测（一）：阶段提示、需求/开发/评审/测试门禁与各类弹窗。
// 共享环境与夹具在 ./helpers/client-host.mjs；本文件只放用例。
import assert from 'node:assert/strict'
import { act } from 'react-test-renderer'
import { workbenchDevChangesOf } from '../lib/routes.js'
import {
  state, require, h, styleNodes, docListeners,
  pressEscape, plugin, clientFactory, memoryStore, results,
  check, texts, findTags, flat, buttons,
  buttonByText, stagesFor, baseView, hubRevision, hubId,
  listCalls, addCalls, removeCalls, flowCalls, ruleCalls,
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

await check('模块导出 name / inject / apply', () => {
  assert.equal(plugin.name, 'dsh-flowgate')
  // workspaces 是可选服务：靠 ctx.get 取，缺了也只影响面板，不该拖垮会话视图。
  assert.deepEqual([...plugin.inject], ['slots'])
  assert.equal(typeof plugin.apply, 'function')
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

// 工作区摘要与当前会话独立：不附带 active/finished 等旧会话开关。

await check('阶段提示：轮询返回同会话工作区摘要时保留本会话门禁按钮', async () => {
  const sessionId = 'hint-own-' + (++state.seq)
  const originalFetch = globalThis.fetch
  let pollCount = 0
  state.view = baseView('S2', {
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
    state.view = { ...state.view, elapsedMs: 5000, workspace: { flow: workspaceFlow({ sessionId, stage: 'S4', label: '轮询摘要阶段' }) } }
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1650)) })
    tree = renderer.toJSON()
    assert.ok(pollCount >= 2, '应包含挂载后的初次拉取和后续轮询')
    assert.ok(flat(tree).includes('S2 开发'))
    assert.ok(!flat(tree).includes('轮询摘要阶段'))
    assert.equal(buttonByText(tree, '完成开发').props.disabled, false, '轮询后不能隐藏或置灰按钮')
    state.posted = []
    await click(buttonByText(tree, '完成开发'))
    assert.equal(state.posted.at(-1).sessionId, sessionId)
    assert.equal(state.posted.at(-1).action, 'gate')
  } finally {
    if (renderer) await act(async () => { renderer.unmount() })
    globalThis.fetch = originalFetch
  }
})

await check('阶段提示：归属不明的工作区摘要不提供流转按钮', async () => {
  for (const value of [undefined, null, '', 0]) {
    state.view = baseView('S2', { waiting: true, workspace: { flow: workspaceFlow({ sessionId: value }) } })
    const tree = (await render(stageHint, {})).toJSON()
    assert.ok(nodeByClass(tree, 'fg-hint-stage'), '摘要仍可显示')
    assert.equal(buttons(tree).length, 0, '归属不明不能操作门禁：' + String(value))
  }
})

await check('阶段提示：工作区摘要优先，本会话已结束或无流程也展示其他会话', async () => {
  for (const patch of [{}, { active: false }, { finished: true }, { cancelled: true }]) {
    state.view = baseView('S1', {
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
    state.view = baseView('S2', { workspace: { flow } })
    const tree = (await render(stageHint, {})).toJSON()
    assert.ok(nodeByClass(tree, 'fg-hint is-waiting'))
    assert.ok(flat(tree).includes(expected), flat(tree))
    assert.ok(!flat(tree).includes('完成开发'), flat(tree))
  }
})

await check('阶段提示：遗留诊断可见，同目录清理建议不拦启动', async () => {
  const staleLive = { count: 1, ids: ['old'], blocking: false, message: '请切换到记录所属目录，运行 flowgate_cleanup() 预览。' }
  for (const diagnostics of [{ staleLive }, { workspace: { flow: null, staleLive } }]) {
    state.view = baseView('S2', { active: false, workspace: { flow: null }, ...diagnostics })
    const tree = (await render(stageHint, {})).toJSON()
    assert.ok(flat(tree).includes(staleLive.message))
    assert.ok(hasButton(tree, '开始需求分析'))
    assert.equal(nodeByClass(tree, 'fg-hint-stage'), null)
  }
})

await check('阶段提示：快照挡路时指出所属目录，不渲染阶段和等待状态', async () => {
  for (const [snapshotKind, snapshotVersion, relation, expected] of [
    ['future', 5, 'ancestor', /上级目录.*第 5 代.*插件版本/],
    ['unknown', 0, 'descendant', /子目录.*备份流程库/],
  ]) {
    const blockedBy = { ...workspaceFlow({ stage: 'S3', waiting: true }), snapshotKind, snapshotVersion, relation, cwd: '/projects/example' }
    // 同会话未载入的 blocker 可以没有 neighbor。
    state.view = baseView('S2', { active: false, workspace: { flow: null, blockedBy } })
    const tree = (await render(stageHint, {})).toJSON()
    const text = flat(tree)
    assert.match(text, expected)
    assert.match(text, /暂时无法开始新流程/)
    assert.doesNotMatch(text, /进行中|等待|flowgate_cleanup/)
    assert.equal(nodeByClass(tree, 'fg-hint-stage'), null)
    assert.equal(buttons(tree).length, 0)
  }
})

await check('工作台流程记录：非当前代快照行仅展示说明，不提供详情或删除', async () => {
  const id = hubId('snapshot-demo')
  const previousMembers = state.members
  const entries = [
    { id: 'stale', snapshotKind: 'stale', snapshotVersion: 3, title: '旧代遗留记录', waiting: true },
    { id: 'future', snapshotKind: 'future', snapshotVersion: 5, title: '未来代记录', finished: true },
    { id: 'unknown', snapshotKind: 'unknown', snapshotVersion: 0, title: '无法判别的记录', cancelled: true },
  ]
  let renderer
  state.members = [{ id, name: '快照示例工作区', path: '/projects/snapshot-demo', flowCount: entries.length, activeCount: 0, waitingCount: 0, flows: entries }]
  try {
    renderer = await render(componentOf('main'), {}, false)
    await click(buttonByText(renderer.toJSON(), '快照示例工作区'))
    const tree = renderer.toJSON()
    const text = flat(tree)
    assert.match(text, /旧代遗留记录.*flowgate_cleanup.*清理只作用于该目录/u)
    assert.match(text, /未来代记录.*第 5 代.*插件版本/u)
    assert.match(text, /无法判别的记录.*备份流程库/u)
    assert.ok(hasButton(tree, '开始需求分析'))
    assert.ok(!hasButton(tree, '继续流程'))
    assert.equal(buttons(tree).some((button) => /旧代遗留记录|未来代记录|无法判别的记录|删除/.test(flat(button))), false)
    assert.doesNotMatch(text, /等你确认|S1 · 0%/)
  } finally {
    if (renderer) await act(async () => { renderer.unmount() })
    state.members = previousMembers
  }
})

await check('阶段提示：workspace 空摘要不回退，入口始终保留', async () => {
  for (const workspace of [{ flow: null }, {}, null]) {
    state.view = baseView('S2', { workspace })
    const tree = (await render(stageHint, {})).toJSON()
    assert.ok(buttonByText(tree, '开始需求分析'))
    assert.equal(nodeByClass(tree, 'fg-hint-stage'), null, JSON.stringify(workspace))
  }
  state.view = null
  assert.ok(buttonByText((await render(stageHint, {})).toJSON(), '开始需求分析'))
  assert.equal((await render(stageHint, {}, false)).toJSON(), null, '没有有效会话不占行')
})

await check('阶段提示：四阶段复用 Icon，每阶段图形不同且不增加读屏噪音', async () => {
  const paths = []
  for (const [index, stage] of ['S1', 'S2', 'S3', 'S4'].entries()) {
    state.view = baseView(stage, { workspace: { flow: workspaceFlow({ stage, stageIndex: index }) } })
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
  const nextId = 'hint-switch-next-' + (++state.seq)
  const staleId = 'hint-switch-stale-' + (++state.seq)
  const commits = []
  let renderer = null
  let releaseNext = null
  let releaseStale = null
  function ObserveHint(props) {
    React.useLayoutEffect(() => { if (renderer) commits.push(flat(renderer.toJSON())) })
    return h(stageHint, props)
  }
  try {
    state.view = baseView('S2', { workspace: { flow: workspaceFlow({ stage: 'S2', stageIndex: 1, label: '旧工作区开发' }) } })
    renderer = await render(ObserveHint, { session: { sessionId: 'hint-switch-old-' + (++state.seq) } }, false)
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
  state.view = baseView('S2', {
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
  state.view = baseView('S2', {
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
  state.view = baseView('S2', { progress: { stageIndex: 1, label: '开发' }, elapsedMs: 96000 })
  const tree = (await render(stageHint, {})).toJSON()
  const elapsed = nodeByClass(tree, 'fg-hint-elapsed')
  assert.ok(elapsed, '应显示已用时长：' + flat(tree))
  assert.equal(elapsed.props['aria-hidden'], 'true', '时长每 1.5 秒都在变，不该让读屏器反复重播整行')
})

await check('阶段提示：门禁在等时点名要点的按钮，并说明去哪里点', async () => {
  state.view = baseView('S3', {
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
    state.view = baseView('S1', { waiting: true, waitingKind: kind })
    const text = flat((await render(stageHint, {})).toJSON())
    assert.ok(text.includes(want), kind + ' 应点名要做的动作：' + text)
  }
  // 子代理那边的 waitingKind 与阶段都取不到时，只说等确认，不编一个不存在的按钮名。
  state.view = baseView('S9', { waiting: true, waitingKind: null })
  const text = flat((await render(stageHint, {})).toJSON())
  assert.ok(text.includes('等你确认后继续'), '不该编造按钮名：' + text)
})

await check('阶段提示：视图没带 progress 时退回 stages 里的当前阶段', async () => {
  state.view = baseView('S3')
  const text = flat((await render(stageHint, {})).toJSON())
  assert.ok(text.includes('S3 评审'), '应能从 stages 认出当前阶段：' + text)
  assert.ok(text.includes('等待 Agent 下一步'), '没有动作时给中性文案：' + text)
  // 视图没带 elapsedMs 时不该渲染出一个不真实的「已用 0 秒」。
  assert.ok(!text.includes('已用 0 秒'), '缺时长时整段不渲染：' + text)
})

await check('阶段提示：阶段名缺失时只写 S 几，不留尾随空格', async () => {
  state.view = baseView('S2', {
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
    state.view = baseView('S2', patch)
    const tree = (await render(stageHint, {})).toJSON()
    assert.ok(buttonByText(tree, '开始需求分析'))
    assert.equal(nodeByClass(tree, 'fg-hint-stage'), null, JSON.stringify(patch))
  }
})

await check('阶段提示：dock 给出本阶段的流转按钮，四个阶段各不相同', async () => {
  const labels = (tree) => buttons(nodeByClass(tree, 'fg-hint-actions') || tree).map((node) => flat(node))
  const cases = [
    // R9：S1 只留批准与修改——「跳过评审，直接开发」与批准后果完全相同，删掉。
    ['S1', { doc: { html: '<p>需求</p>', pending: true } }, ['对齐确认', '批准并冻结 scope', '修改需求', '放弃这次流程']],
    // S2 不再给「跳过门禁，直接评审」：服务端对 S2 不做门禁校验，两个按钮只有阶段标记不同。
    ['S2', {}, ['完成开发', '查看 scope 问题', '放弃这次流程']],
    ['S3', {}, ['通过评审，进入测试', '退回开发修复', '回到需求分析调整 scope', '放弃这次流程']],
    // S4 没有缺口也没有可修建议时只留结束流程。
    ['S4', { waiting: true, waitingKind: 'gate', test: { id: 'clean' }, acceptance: { items: [{ id: 'AC-1', status: 'pass', evidence: '日志' }], counts: { total: 1, pass: 1, fail: 0, uncovered: 0, pending: 0 } } }, ['确认验收并结束']],
  ]
  const seen = []
  for (const [stage, patch, expected] of cases) {
    state.view = baseView(stage, patch)
    const got = labels((await render(stageHint, {})).toJSON())
    assert.deepEqual(got, expected, stage + ' 的流转按钮')
    seen.push(got.join('|'))
  }
  assert.equal(new Set(seen).size, cases.length, '四个阶段的按钮集合两两不同')
})

await check('阶段提示：S1 未交文档只留放弃，S3 有 scope 外发现时先让回需求分析', async () => {
  // 文档还没交：工作台此时也不给决策按钮，dock 保持一致。
  state.view = baseView('S1', { waiting: true, waitingKind: 'answer' })
  assert.deepEqual(buttons((await render(stageHint, {})).toJSON()).map((node) => flat(node)), ['放弃这次流程'])
  // 有发现落在冻结 scope 之外：退回开发也改不到，要先调 scope，顺序与工作台一致。
  state.view = baseView('S3', { reviewOutsideScope: [{ id: 'f1', file: 'src/other.ts', severity: 'CRITICAL', summary: '跨出 scope' }] })
  assert.deepEqual(buttons((await render(stageHint, {})).toJSON()).map((node) => flat(node)), ['通过评审，进入测试', '退回开发修复', '回到需求分析调整 scope', '放弃这次流程'])
  // 为什么冒出回 S1 的入口，工作台会用一句话说清，dock 也要说清。
  assert.match(flat((await render(stageHint, {})).toJSON()), /评审有 1 条发现落在冻结 scope 之外/)
})

await check('阶段提示：流转按钮的置灰与门禁就绪同源', async () => {
  // 宿主没在等、门禁产物也还没交：点了不会发生任何事，跟工作台一样置灰。
  state.view = baseView('S2')
  let tree = (await render(stageHint, {})).toJSON()
  for (const label of ['完成开发']) {
    assert.equal(buttonByText(tree, label).props.disabled, true, label + ' 在门禁就绪前应置灰')
  }
  assert.equal(buttonByText(tree, '放弃这次流程').props.disabled, false, '放弃不受门禁限制')
  // 「查看 scope 问题」只是摊开原因，不推进阶段，门禁没就绪也该能点。
  assert.equal(buttonByText(tree, '查看 scope 问题').props.disabled, false, '查看类入口不受门禁限制')
  assert.ok(buttonByText(tree, '完成开发').props.className.includes('fg-hint-btn-primary'), '主按钮要与工作台一样用主色')
  // 宿主正在等：就绪。
  state.view = baseView('S2', { waiting: true, waitingKind: 'gate' })
  tree = (await render(stageHint, {})).toJSON()
  assert.equal(buttonByText(tree, '完成开发').props.disabled, false, '宿主在等时可点')
  // 门禁产物已交（gate.pending）同样算就绪。
  state.view = baseView('S2', { gate: { pending: true } })
  tree = (await render(stageHint, {})).toJSON()
  assert.equal(buttonByText(tree, '完成开发').props.disabled, false, '门禁产物已交时可点')
})

await check('N16：S2 未交件时快捷 scope 区打开门禁卡，回退仍需两次点击', async () => {
  state.view = baseView('S2', { waiting: false, gate: { pending: false } })
  state.posted = []
  const renderer = await render(stageHint, {})
  await click(buttonByText(renderer.toJSON(), '查看 scope 问题'))
  assert.ok(!buttons(renderer.toJSON()).some((node) => flat(node).includes('回到需求分析调整 scope')))
  await click(buttonByText(renderer.toJSON(), '查看门禁卡片'))
  assert.equal(state.posted.length, 0)
  assert.ok(renderer.root.findByProps({ 'aria-label': '出口门禁' }))
  const back = buttonByText(renderer.toJSON(), '回到需求分析调整 scope')
  assert.equal(back.props.disabled, false)
  await click(back)
  assert.equal(state.posted.length, 0)
  await click(buttonByText(renderer.toJSON(), '确认退回需求分析'))
  assert.equal(state.posted.length, 1)
  assert.deepEqual(state.posted[0].payload, {
    decision: 'back', to: 'S1', trigger: 'user',
    expected: { flowId: 'flow-1', stage: 'S2', revision: 'rollback-1' },
  })
})

await check('N16：同阶段轮询换轮后阻止旧确认，关闭再选可提交新目标', async () => {
  const sessionId = 'rollback-refresh-' + (++state.seq)
  const oldView = baseView('S2', { revision: 1, pendingCommands: [{ command: 'npm test' }], gate: { pending: true, request: { id: 'gate-old' } } })
  const newView = baseView('S2', { revision: 2, rollbackRevision: 'rollback-2', gate: { pending: true, request: { id: 'gate-new' } } })
  state.view = oldView
  state.posted = []
  const renderer = await render(plugin.components.FlowDetail, { sessionId }, false)
  const originalFetch = globalThis.fetch
  let stateRequests = 0
  try {
    await click(buttonByText(renderer.toJSON(), '回到需求分析调整 scope'))
    assert.equal(state.posted.length, 0)
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/state?sessionId=' + sessionId)) stateRequests++
      return originalFetch(url, init)
    }
    state.view = newView
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1650)) })
    assert.ok(stateRequests > 0, '确认期间收到同阶段新视图')
    assert.equal(buttonByText(renderer.toJSON(), '确认退回需求分析').props.disabled, true)
    await click(buttonByText(renderer.toJSON(), '确认退回需求分析'))
    assert.equal(state.posted.length, 0)
    assert.match(flat(renderer.toJSON()), /确认目标已变化/)
    await click(buttonByText(renderer.toJSON(), '再想想'))
    await click(buttonByText(renderer.toJSON(), '回到需求分析调整 scope'))
    await click(buttonByText(renderer.toJSON(), '确认退回需求分析'))
    assert.deepEqual(state.posted[0].payload.expected, { flowId: 'flow-1', stage: 'S2', revision: 'rollback-2' })
    assert.equal(state.posted[0].payload.gateId, 'gate-new')
    assert.equal(state.posted[0].payload.trigger, 'user')
  } finally {
    state.actionHandler = null
    globalThis.fetch = originalFetch
    await act(async () => { renderer.unmount() })
  }
})

await check('测试尚未交报告时快捷栏只呈现待验证进度，命令和退回记录折叠', async () => {
  state.view = baseView('S4', {
    activity: { text: '执行命令：npm test' },
    rollbacks: { total: 1 },
    acceptance: { counts: { total: 9, pending: 9 } },
  })
  const tree = (await render(stageHint, {})).toJSON()
  assert.match(flat(nodeByClass(tree, 'fg-hint-content')), /测试进行中 · 等待测试报告/)
  assert.match(flat(nodeByClass(tree, 'fg-hint-test-summary')), /验收标准 9 条待验证 \/ 暂无测试要点/)
  assert.deepEqual(buttons(nodeByClass(tree, 'fg-hint-actions')).map(flat), [])
  const details = nodeByClass(tree, 'fg-hint-test-details')
  assert.equal(details.props.open, undefined)
  assert.match(flat(details), /npm test/)
  assert.match(flat(details), /已退回 1 次/)
})

const openReviewAdvisory = { id: 'adv-open', file: 'src/auth/session.ts', line: 17, summary: '补齐会话边界验证', severity: 'MINOR', kind: 'defect', ac: 'AC-1', state: 'open', unverified: false, actionable: true, needsEvidence: false }
const referenceReviewAdvisory = { id: 'adv-reference', file: 'elsewhere.js', line: 3, summary: '记录外围建议', severity: 'MINOR', kind: 'design', ac: '', state: 'open', unverified: false, actionable: false, needsEvidence: false }
const needsEvidenceReviewAdvisory = { id: 'adv-needs', file: 'scripts/verify-experience.mjs', line: 21, summary: '空编号条目计数', severity: 'MINOR', kind: 'defect', ac: 'AC-1', state: 'open', unverified: true, actionable: false, needsEvidence: true }
const riskAcceptedReviewAdvisory = { ...needsEvidenceReviewAdvisory, state: 'risk_accepted', needsEvidence: false }

await check('S4：验收全过但评审建议可修，工作台和快捷栏走同一个退回操作', async () => {
  const view = (reviewAdvisories) => baseView('S4', {
    waiting: true,
    waitingKind: 'gate',
    gate: { pending: true, request: { gateId: 'gate-s4' } },
    test: { id: 'clean-review-advisories' },
    acceptance: { items: [{ id: 'AC-1', status: 'pass' }], counts: { total: 1, pass: 1, fail: 0, uncovered: 0, pending: 0 } },
    reviewAdvisories,
  })
  for (const [component, finishLabel] of [[FlowDetail, '结束流程'], [stageHint, '确认验收并结束']]) {
    state.view = view({ total: 2, open: 2, actionable: 1, openDefects: 1, needsEvidence: 0, items: [openReviewAdvisory, referenceReviewAdvisory], omitted: 0 })
    const renderer = await render(component, {})
    const tree = renderer.toJSON()
    assert.match(flat(tree), /评审建议 · 2 条（不阻塞）.*待处理 2 条 · 可修复 1 条 · 具体缺陷 1 条.*src\/auth\/session\.ts:17.*补齐会话边界验证.*记录外围建议/)
    assert.equal(buttonByText(tree, finishLabel).props.disabled, false)
    assert.equal(buttonByText(tree, '退回开发修复').props.disabled, false)
    state.posted = []
    await click(buttonByText(tree, '退回开发修复'))
    const { action, payload: { decision, to, trigger } } = state.posted.at(-1)
    assert.deepEqual({ action, decision, to, trigger }, { action: 'gate', decision: 'back', to: 'S2', trigger: 'test' })

    const waived = { ...openReviewAdvisory, state: 'waived', actionable: false }
    state.view = view({ total: 2, open: 1, actionable: 0, openDefects: 0, needsEvidence: 0, items: [referenceReviewAdvisory, waived], omitted: 0 })
    const noBackTree = (await render(component, {})).toJSON()
    assert.equal(hasButton(noBackTree, '退回开发修复'), false)
    assert.match(flat(noBackTree), /待处理 1 条 · 可修复 0 条.*补齐会话边界验证.*已接受/)

    state.view = view({ total: 2, open: 2, actionable: 1, openDefects: 1, needsEvidence: 0, items: [referenceReviewAdvisory], omitted: 1 })
    const truncatedTree = (await render(component, {})).toJSON()
    assert.equal(buttonByText(truncatedTree, '退回开发修复').props.disabled, false)
    assert.match(flat(truncatedTree), /另有 1 条建议未列出/)
  }
})

await check('S2：逐条展示退回的评审建议，完成开发仍然可点', async () => {
  state.view = baseView('S2', {
    waiting: true,
    waitingKind: 'gate',
    returnedReviewAdvisories: { total: 2, open: 2, actionable: 1, openDefects: 1, needsEvidence: 0, items: [openReviewAdvisory, referenceReviewAdvisory], omitted: 0 },
  })
  for (const component of [FlowDetail, stageHint]) {
    const tree = (await render(component, {})).toJSON()
    assert.match(flat(tree), /退回的评审建议 · 2 条（不阻塞）.*src\/auth\/session\.ts:17.*补齐会话边界验证.*AC-1.*记录外围建议/)
    assert.equal(buttonByText(tree, '完成开发').props.disabled, false)
    assert.equal(findTags(tree, 'input').some((node) => node.props.type === 'checkbox'), false)
  }
})

await check('S3：出口门禁仅从统一投影展示评审建议', async () => {
  const review = { angles: [{ findings: [{ file: 'legacy.js', line: 1, summary: '旧视图建议', blocking: false, severity: 'MINOR' }] }] }
  state.view = baseView('S3', {
    review,
    reviewAdvisories: { total: 1, open: 1, actionable: 1, openDefects: 1, needsEvidence: 0, items: [openReviewAdvisory], omitted: 0 },
  })
  const gate = (tree) => findTags(tree, 'section').find((node) => node.props['aria-label'] === '出口门禁')
  const gateText = flat(gate((await render(FlowDetail, {})).toJSON()))
  assert.match(gateText, /评审建议 · 1 条（不阻塞）.*待处理 1 条 · 可修复 1 条 · 具体缺陷 1 条.*补齐会话边界验证/)
  assert.doesNotMatch(gateText, /旧视图建议/)

  state.view = baseView('S3', { review })
  assert.doesNotMatch(flat(gate((await render(FlowDetail, {})).toJSON())), /评审建议 ·|条建议（不阻塞）|旧视图建议/)
})

await check('S3：未核实的具体缺陷单独报数，接受风险仍标记未核实', async () => {
  const review = { id: 'r-needs', angles: [{ findings: [] }] }
  const view = (items, counts) => baseView('S3', {
    waiting: true,
    gate: { pending: true, override: true },
    review,
    reviewAdvisories: { ...counts, items, omitted: 0 },
  })
  state.view = view([needsEvidenceReviewAdvisory, referenceReviewAdvisory],
    { total: 2, open: 2, actionable: 0, openDefects: 1, needsEvidence: 1 })
  const tree = (await render(FlowDetail, {})).toJSON()
  const gate = findTags(tree, 'section').find((node) => node.props['aria-label'] === '出口门禁')
  const text = flat(gate)
  assert.match(text, /评审建议 · 2 条（需核实 1 条）/)
  assert.match(text, /待处理 2 条 · 可修复 0 条 · 具体缺陷 1 条 · 需核实 1 条/)
  assert.match(text, /空编号条目计数.*需核实/)
  assert.match(text, /需核实的是带复现步骤的具体缺陷，不能当作已核实通过/)
  assert.match(text, /确需继续时用门禁上的「带风险进入测试」，接受后仍保留未核实标记/)
  assert.match(text, /还有 1 条未核实的具体缺陷.*接受风险后它们仍标记为「未核实」，不会变成已核实/)
  assert.equal(buttonByText(tree, '带风险进入测试').props.disabled, false)

  state.view = view([riskAcceptedReviewAdvisory],
    { total: 1, open: 0, actionable: 0, openDefects: 0, needsEvidence: 0 })
  const acceptedTree = (await render(FlowDetail, {})).toJSON()
  const acceptedText = flat(findTags(acceptedTree, 'section').find((node) => node.props['aria-label'] === '出口门禁'))
  assert.match(acceptedText, /已接受风险 · 仍未核实/)
  assert.doesNotMatch(acceptedText, /需核实的是带复现步骤的具体缺陷/)
})

await check('阶段提示：放弃要两次确认，S4 带缺口时不提供一键结束', async () => {
  state.view = baseView('S4', {
    waiting: true,
    waitingKind: 'gate',
    test: { id: 'with-gaps' },
    acceptance: { items: [{ id: 'AC-1', status: 'fail', reason: '返回 500' }], counts: { total: 1, pass: 0, fail: 1, uncovered: 0, pending: 0 } },
  })
  const renderer = await render(stageHint, {})
  state.posted = []
  await click(buttonByText(renderer.toJSON(), '放弃这次流程'))
  assert.equal(state.posted.length, 0, '第一次点击只是换按钮，不投递请求')
  assert.ok(buttonByText(renderer.toJSON(), '确认放弃'))
  await click(buttonByText(renderer.toJSON(), '再想想'))
  assert.ok(buttonByText(renderer.toJSON(), '放弃这次流程'), '反悔后回到原按钮')
  assert.equal(state.posted.length, 0)
  const hintTree = renderer.toJSON()
  assert.ok(buttonByText(hintTree, '退回开发修复'))
  assert.match(flat(hintTree), /验收标准 1 条未通过 \/ 暂无测试要点/)
  await click(buttonByText(hintTree, '带缺口结束…'))
  assert.ok(buttonByText(renderer.toJSON(), '确认结束流程'))
  assert.equal(state.posted.length, 0, '第一次点击只展开实际缺口')
  assert.equal(state.posted.length, 0, '摆说明本身不投递任何请求')
  // 放弃：两次确认后才真的投递 cancel。
  await click(buttonByText(renderer.toJSON(), '放弃这次流程'))
  await click(buttonByText(renderer.toJSON(), '确认放弃'))
  const cancel = state.posted[state.posted.length - 1]
  assert.equal(cancel.action, 'cancel')
  assert.ok(cancel.payload.reason, '放弃要留下原因')
})

await check('阶段提示：投递失败要留下可诊断的错误行，认不出的阶段落到最后一档', async () => {
  state.view = baseView('S2', { waiting: true, waitingKind: 'gate' })
  const renderer = await render(stageHint, {})
  state.posted = []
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
  state.view = baseView('S9', { waiting: true, waitingKind: 'gate' })
  assert.deepEqual(buttons(nodeByClass((await render(stageHint, {})).toJSON(), 'fg-hint-actions')).map((node) => flat(node)), ['结束流程', '放弃这次流程'])
})

await check('阶段提示：标题计时与待办分组，右侧独立承载按钮', async () => {
  for (const stage of ['S1', 'S2', 'S3', 'S4']) {
    state.view = baseView(stage, { elapsedMs: 96000 })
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
  state.view = baseView('S2', { active: false })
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
  state.view = baseView('S2', { title: '超长需求标题'.repeat(30) })
  const tree = (await render(stageHint, {})).toJSON()
  const title = nodeByClass(tree, 'fg-hint-title')
  assert.equal(title.props.title, state.view.title)
  assert.equal(flat(title), state.view.title)
})

await check('快捷文档：弹窗先展示复述和清单，留痕按需加载，关闭不触发门禁', async () => {
  state.view = baseView('S1', { scope: null, doc: {
    html: '<h1>验收标准</h1>', pending: true, restatement: '核对会话失效行为',
    pendingScope: {
      features: [{ id: 'F-1', what: '令牌失效后旧会话立刻被拒', done_when: '过期后请求返回 401' }],
      files_expected_to_change: ['src/shortcut.js'], commands: ['npm run shortcut'],
    },
  } }); state.posted = []
  const renderer = await render(stageHint, {})
  assert.equal(quickDialog(renderer), null, '报告完成后不自动弹窗')
  await click(buttonByText(renderer.toJSON(), '对齐确认'))
  const dialog = quickDialog(renderer)
  assert.equal(dialog.props['aria-modal'], 'true')
  // 弹窗先给功能清单：文件与命令收在技术细节里，要展开才看得见。
  assert.match(flat(dialog), /需求复述.*核对会话失效行为.*令牌失效后旧会话立刻被拒/)
  await click(buttonByText(dialog, '技术细节'))
  // 文件树按目录分层，行上只显示这一段的名字；完整路径在每行的 title 上。
  assert.match(flat(quickDialog(renderer)), /shortcut\.js.*npm run shortcut/)
  assert.deepEqual(findTags(quickDialog(renderer), 'div').filter((node) => node.props?.role === 'treeitem').map((node) => node.props.title), ['src', 'src/shortcut.js'])
  // 文件自己说不出「为哪条验收标准服务」时，技术细节里直接标出来。
  assert.match(flat(quickDialog(renderer)), /shortcut\.js · 没有验收标准认领/)
  // 功能卡也说实话：没有声明要动什么，就不假装牵动了什么东西。
  assert.match(flat(quickDialog(renderer)), /这一条没有声明要动哪些文件、跑哪些命令/)
  assert.equal(findTags(quickDialog(renderer), 'iframe').length, 0)
  await click(buttonByText(quickDialog(renderer), '查看完整留痕文档（附录）'))
  const [iframe] = findTags(quickDialog(renderer), 'iframe')
  assert.equal(iframe.props.srcDoc, state.view.doc.html)
  assert.equal(iframe.props.sandbox, '')
  await click(buttonByText(quickDialog(renderer), '关闭'))
  assert.equal(quickDialog(renderer), null)
  assert.equal(state.posted.length, 0)
  state.view = baseView('S1')
  assert.equal(buttons((await render(stageHint, {})).toJSON()).some((node) => flat(node) === '对齐确认'), false)
})

await check('对齐确认展示追问覆盖、决策数量与未经用户确认的 Agent 假设，自动放行后可回看', async () => {
  const doc = {
    html: '<p>需求</p>',
    alignment: {
      assumptions: ['沿用已有登录入口', '会话失效后显示登录提示'],
      intake: { asked: ['goal', 'not_doing', 'done'], missing: ['commands', 'boundary', 'external'] },
      decisionCount: 2,
    },
  }
  const assertAlignment = (tree) => {
    const section = findTags(tree, 'section').find((node) => node.props['aria-label'] === '追问覆盖与假设')
    assert.ok(section)
    const text = flat(section)
    assert.match(text, /已记录追问：目标与成功标准、明确不做什么、怎么算做完/)
    assert.match(text, /未记录追问：命令与文件从哪来、边界与失败后果、外部依赖与权限/)
    assert.match(text, /决策记录：2 项/)
    assert.match(text, /Agent 自行补全的假设（未经用户确认）/)
    assert.deepEqual(findTags(section, 'li').map(flat), doc.alignment.assumptions)
  }

  state.view = baseView('S1', { doc: { ...doc, pending: true } })
  assertAlignment((await render(FlowDetail, {})).toJSON())

  state.view = baseView('S2', {
    doc: { ...doc, pending: false },
    autoPassed: { S1: { at: '2026-11-01T07:00:00.000Z', round: 1, checks: [] } },
  }); state.posted = []
  const renderer = await render(stageHint, {})
  await click(buttonByText(renderer.toJSON(), '对齐确认'))
  assertAlignment(quickDialog(renderer))
  assert.equal(state.posted.length, 0)
})

await check('对齐确认的覆盖数据可空，无数据时不显示覆盖区', async () => {
  state.view = baseView('S1', { doc: { html: '<p>需求</p>', pending: true, alignment: null } })
  const tree = (await render(FlowDetail, {})).toJSON()
  assert.ok(flat(tree).includes('对齐确认'))
  assert.equal(findTags(tree, 'section').some((node) => node.props['aria-label'] === '追问覆盖与假设'), false)
})

await check('快捷评审：阻塞与建议分别列出，报告存在时才显示入口', async () => {
  state.view = baseView('S3', { review: { counts: { blocking: 1, advisories: 2 }, angles: [{ findings: [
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
  state.view = baseView('S4', {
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
  state.view = baseView('S2', { doc: { html: '<p>文档</p>' } })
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
        buttonByText(renderer.toJSON(), '对齐确认').props.onClick({ currentTarget: trigger })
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
  state.view = baseView('S1', { active: false, workspace: { flow: null } })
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
    state.view = baseView('S1', { active: false, workspace: { flow: null } }); state.posted = []; prepareCalls.length = 0
    const sessionId = 'quick-success-' + mode
    const originalPrepare = state.prepareHandler
    state.prepareHandler = () => response({ title: '模型整理后的明确标题', status: 'ready' })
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
      const starts = state.posted.filter((item) => item.action === 'start')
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
    } finally { state.prepareHandler = originalPrepare; await act(async () => { renderer.unmount() }) }
  }
})

await check('快捷需求：模型整理失败静默降级，保留原文并继续启动', async () => {
  state.view = baseView('S1', { active: false, workspace: { flow: null } }); state.posted = []; prepareCalls.length = 0
  const originalPrepare = state.prepareHandler
  const originalWarn = console.warn
  const warnings = []
  state.prepareHandler = () => response({ error: '临时不可用' }, 503)
  console.warn = (message) => warnings.push(message)
  const renderer = await render(stageHint, { sessionId: 'quick-fallback' }, false)
  try {
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    const brief = '  记录原文约束\n不能丢失  '
    await changeValue(fieldByAria(quickDialog(renderer), '需求原文'), brief)
    await click(buttonByText(quickDialog(renderer), '开始需求分析'))
    assert.deepEqual(prepareCalls, [{ sessionId: 'quick-fallback', brief }])
    assert.equal(state.posted.length, 1)
    assert.equal(state.posted[0].payload.brief, brief)
    assert.match(state.posted[0].payload.title, /记录原文约束/)
    assert.equal(quickDialog(renderer), null)
    assert.ok(warnings.some((message) => message.includes('unavailable')))
    state.prepareHandler = () => response({ title: '本地标题', status: 'fallback' })
    state.posted = []; prepareCalls.length = 0; warnings.length = 0
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    await changeValue(fieldByAria(quickDialog(renderer), '需求原文'), '再次提交')
    await click(buttonByText(quickDialog(renderer), '开始需求分析'))
    assert.deepEqual(prepareCalls, [{ sessionId: 'quick-fallback', brief: '再次提交' }])
    assert.equal(state.posted[0].payload.title, '本地标题')
    assert.equal(quickDialog(renderer), null)
    assert.ok(warnings.some((message) => message.includes('model-fallback')))
  } finally {
    state.prepareHandler = originalPrepare; console.warn = originalWarn
    await act(async () => { renderer.unmount() })
  }
})

await check('快捷需求：空白、超长、输入法组合态不提交，正好20000字符可提交', async () => {
  state.view = baseView('S1', { active: false, workspace: { flow: null } }); state.posted = []; prepareCalls.length = 0
  const renderer = await render(stageHint, { sessionId: 'quick-boundaries' }, false)
  try {
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    for (const raw of ['', ' \n\t ', '中'.repeat(20001), 'a'.repeat(100000)]) {
      await changeValue(fieldByAria(quickDialog(renderer), '需求原文'), raw)
      assert.equal(fieldByAria(quickDialog(renderer), '需求原文').props.value, raw, '不截断用户输入')
      assert.equal(buttonByText(quickDialog(renderer), '开始需求分析').props.disabled, true)
      await pressKey(fieldByAria(quickDialog(renderer), '需求原文'), { ctrlKey: true })
    }
    assert.equal(state.posted.length, 0); assert.equal(prepareCalls.length, 0)
    await changeValue(fieldByAria(quickDialog(renderer), '需求原文'), '正常需求')
    assert.equal(await pressKey(fieldByAria(quickDialog(renderer), '需求原文'), { ctrlKey: true, isComposing: true }), 0)
    assert.equal(await pressKey(fieldByAria(quickDialog(renderer), '需求原文'), { metaKey: true, nativeEvent: { isComposing: true } }), 0)
    assert.equal(state.posted.length, 0)
    const limit = '中'.repeat(20000)
    await changeValue(fieldByAria(quickDialog(renderer), '需求原文'), limit)
    assert.equal(buttonByText(quickDialog(renderer), '开始需求分析').props.disabled, false)
    await click(buttonByText(quickDialog(renderer), '开始需求分析'))
    assert.equal(state.posted.length, 1); assert.equal(state.posted[0].payload.brief, limit)
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('快捷需求：请求期间及切走返回均防重复提交，关闭/Esc/遮罩不能中断，完成后解锁', async () => {
  state.view = baseView('S1', { active: false, workspace: { flow: null } }); state.posted = []; prepareCalls.length = 0
  let release
  const originalFetch = globalThis.fetch
  globalThis.fetch = (url, init) => {
    if (!String(url).includes('/action')) return originalFetch(url, init)
    state.posted.push(JSON.parse(init.body))
    return new Promise((resolve) => { release = resolve })
  }
  const renderer = await render(stageHint, { sessionId: 'quick-busy' }, false)
  try {
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    await changeValue(fieldByAria(quickDialog(renderer), '需求原文'), '延迟启动')
    const button = buttonByText(quickDialog(renderer), '开始需求分析')
    await act(async () => { button.props.onClick(); button.props.onClick() })
    await pressKey(fieldByAria(quickDialog(renderer), '需求原文'), { metaKey: true })
    assert.equal(state.posted.length, 1)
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
    assert.equal(state.posted.length, 1, '跨挂载仍然只有一次请求')
    await act(async () => { release(response({ ok: true })) })
    assert.equal(state.posted.length, 1); assert.equal(quickDialog(renderer), null)
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    assert.equal(fieldByAria(quickDialog(renderer), '需求原文').props.value, '', '成功后共享草稿已清空')
    assert.equal(fieldByAria(quickDialog(renderer), '需求原文').props.disabled, false)
  } finally {
    release?.(response({ ok: true })); globalThis.fetch = originalFetch
    await act(async () => { renderer.unmount() })
  }
})

await check('快捷需求：启动失败保留原文、档位和错误并恢复关闭能力', async () => {
  state.view = baseView('S1', { active: false, workspace: { flow: null } })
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
  state.view = baseView('S1', { active: false, workspace: { flow: null } }); state.posted = []
  const originalFetch = globalThis.fetch
  let release, attempts = 0
  globalThis.fetch = (url, init) => {
    if (!String(url).includes('/action')) return originalFetch(url, init)
    state.posted.push(JSON.parse(init.body))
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
    state.view = baseView('S2', patch); state.posted = []; prepareCalls.length = 0
    const sessionId = 'quick-guard-' + (++state.seq)
    const renderer = await render(stageHint, { sessionId }, false)
    try {
      await click(buttonByText(renderer.toJSON(), '开始需求分析'))
      await changeValue(fieldByAria(quickDialog(renderer), '需求原文'), '先记下新需求')
      assert.ok(/请先结束或放弃|暂时无法确认工作区流程状态/.test(flat(quickDialog(renderer))))
      assert.equal(buttonByText(quickDialog(renderer), '开始需求分析').props.disabled, true)
      await pressKey(fieldByAria(quickDialog(renderer), '需求原文'), { ctrlKey: true })
      await click(buttonByText(quickDialog(renderer), '开始需求分析'))
      assert.equal(state.posted.length, 0); assert.equal(prepareCalls.length, 0)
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
  state.view = baseView('S1', { active: false, workspace: { flow: null } })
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
  state.view = { active: true, id: 'f_e4', stage: 'S4', finished: true, reportRevision: 'report-e4',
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
      renderer = TestRenderer.create(h(FlowDetail, { sessionId: 's' + (++state.seq), allowStart: false }), {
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
  state.view = null
  const renderer = await render(FlowDetail, {})
  await check('拿不到宿主状态时提示正在连接', () => {
    assert.ok(flat(renderer.toJSON()).includes('正在连接宿主端'))
  })
}

{
  state.posted = []
  state.view = {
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
    assert.equal(state.posted.length, 0, '空需求不该发出 start')
  })
  await check('需求描述纯空白时快捷键不启动并给出必填提示', async () => {
    state.posted = []
    await changeValue(areas()[0], ' \n  ')
    assert.equal(buttonByText(renderer.toJSON(), '开始需求分析').props.disabled, true)
    assert.equal(await pressKey(areas()[0], { ctrlKey: true }), 1)
    assert.equal(state.posted.length, 0)
    assert.ok(flat(nodeByRole(renderer.toJSON(), 'alert')).includes('先写一句这次要做什么'))
  })
  await check('需求描述 Shift + Enter 换行，不启动流程', async () => {
    await changeValue(areas()[0], '第一行需求\n第二行补充')
    const before = state.posted.length
    assert.equal(await pressKey(areas()[0], { shiftKey: true }), 0)
    assert.equal(state.posted.length, before)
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
    const last = state.posted.at(-1)
    assert.equal(last.action, 'start')
    assert.equal(last.payload.preset, 'fast')
    assert.equal(last.payload.title, '会话过期返回 401，并给出重新认证入口')
    assert.equal(last.payload.brief, '会话过期返回 401，并给出重新认证入口\n第二行补充说明')
  })
  await check('先切档位再启动，请求里带上选择的档位', async () => {
    await click(buttonByText(renderer.toJSON(), '大需求严格执行'))
    await click(buttonByText(renderer.toJSON(), '开始需求分析'))
    assert.equal(state.posted.at(-1).payload.preset, 'strict')
  })
}

// ---------------------------------------------------------------------------
// 3. S1：追问卡片（按钮化）
// ---------------------------------------------------------------------------

{
  state.posted = []
  state.view = baseView('S1', {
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
    assert.equal(state.posted.length, 1)
    assert.equal(state.posted[0].action, 'answer')
    // 答案必须自带题号：卡片是轮询刷新的，提交时不带题号就无法证明答的是哪一问。
    assert.equal(state.posted[0].payload.questionId, 'q_1')
    assert.deepEqual(state.posted[0].payload.selected, ['滑动窗口'])
    assert.equal(state.posted[0].payload.customText, '')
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
    const before = state.posted.length
    assert.equal(buttonByText(renderer.toJSON(), '提交答案').props.disabled, true)
    assert.equal(await pressKey(customArea(), { ctrlKey: true }), 1)
    await changeValue(customArea(), ' \n  ')
    assert.equal(buttonByText(renderer.toJSON(), '提交答案').props.disabled, true)
    assert.equal(await pressKey(customArea(), { metaKey: true }), 1)
    assert.equal(state.posted.length, before)
  })
  await check('自定义答案普通 Enter 保留多行，不提交', async () => {
    const before = state.posted.length
    await changeValue(customArea(), '保留滑动窗口\n超时后允许重新认证')
    assert.equal(await pressKey(customArea()), 0)
    assert.equal(state.posted.length, before)
    assert.equal(customArea().props.value, '保留滑动窗口\n超时后允许重新认证')
  })
  await check('输入法组合输入期间 Ctrl/Cmd+Enter 不提交', async () => {
    const before = state.posted.length
    for (const modifiers of [{ ctrlKey: true }, { metaKey: true }]) {
      assert.equal(await pressKey(customArea(), { ...modifiers, nativeEvent: { isComposing: true } }), 0)
    }
    assert.equal(state.posted.length, before)
  })
  await check('取消自定义答案只收起输入并保留草稿', async () => {
    const before = state.posted.length
    const draft = customArea().props.value
    await click(buttonByText(renderer.toJSON(), '取消'))
    assert.equal(customArea(), undefined)
    assert.equal(hasButton(renderer.toJSON(), '提交答案'), false)
    assert.equal(state.posted.length, before)
    await click(buttonByText(renderer.toJSON(), '自定义答案'))
    assert.equal(customArea().props.value, draft)
  })
  for (const [label, modifiers] of [['Ctrl', { ctrlKey: true }], ['Cmd', { metaKey: true }]]) {
    await check('自定义答案 ' + label + '+Enter 提交完整多行并去掉首尾空白', async () => {
      const before = state.posted.length
      await changeValue(customArea(), '  第一行方案\n第二行说明  ')
      assert.equal(await pressKey(customArea(), modifiers), 1)
      assert.equal(state.posted.length, before + 1)
      assert.equal(state.posted.at(-1).action, 'answer')
      assert.deepEqual(state.posted.at(-1).payload, { questionId: 'q_1', selected: [], customText: '第一行方案\n第二行说明' })
    })
  }
  await check('自定义答案按钮也提交完整多行内容', async () => {
    const before = state.posted.length
    await changeValue(customArea(), '按钮提交\n保留换行')
    await click(buttonByText(renderer.toJSON(), '提交答案'))
    assert.equal(state.posted.length, before + 1)
    assert.deepEqual(state.posted.at(-1).payload, { questionId: 'q_1', selected: [], customText: '按钮提交\n保留换行' })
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
    const before = state.posted.length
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
    assert.equal(state.posted.length, before + 1)
    assert.equal(customArea().props.disabled, false)
  })
  await act(async () => { renderer.unmount() })
}

{
  state.view = baseView('S1', {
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
// 4. S1：对齐确认门禁
// ---------------------------------------------------------------------------

{
  state.posted = []
  state.view = baseView('S1', {
    brief: '起始原文',
    scope: null,
    doc: {
      html: '<html><body>对齐确认</body></html>',
      restatement: '核对 <script>字面文本</script>\n保留换行',
      pendingScope: {
        features: [{ id: 'F-1', what: '需求已复述', done_when: '确认入口可用', acs: ['AC-4'] }],
        files_expected_to_change: ['src/alignment.js'],
        commands: ['npm run alignment'],
        acceptance_criteria: [{
          id: 'AC-4', when: '需求已复述', then: '确认入口可用',
          verification: { method: 'unit', procedure: '跑对齐用例', commands: ['npm run alignment'], files: ['src/alignment.js'] },
        }],
      },
      recommendedPreset: 'fast',
      reason: '只改两个文件，一个验收标准',
      alignment: { assumptions: [], intake: { asked: [], missing: ['goal'] }, decisionCount: 0 },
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
    assert.ok(findTags(card, 'p').some((node) => flat(node) === state.view.doc.restatement))
    assert.equal(findTags(card, 'script').length, 0)
    // 主体是功能清单与验收标准；文件与命令收在技术细节里，展开才看得见。
    assert.match(flat(card), /F-1.*需求已复述.*AC-4.*确认入口可用/)
    // 每条功能标明它牵动多少文件、多少命令：用户判断的是功能，不是那两个数字本身。
    assert.match(flat(card), /这条要用到 1 个文件、1 条命令/)
    await click(buttonByText(card, '技术细节'))
    assert.match(flat(renderer.toJSON()), /alignment\.js.*npm run alignment/)
    // 文件与验收标准的归属在技术细节里逐行可见：没人认领的条目一眼就能看出来。
    assert.match(flat(renderer.toJSON()), /alignment\.js · AC-4/)
    assert.equal(findTags(renderer.toJSON(), 'iframe').length, 0)
    const trigger = buttonByText(renderer.toJSON(), '查看完整留痕文档（附录）')
    assert.equal(trigger.props['aria-expanded'], false)
    await click(trigger)
    const [iframe] = findTags(renderer.toJSON(), 'iframe')
    assert.equal(iframe.props.srcDoc, state.view.doc.html)
    assert.equal(iframe.props.sandbox, '')
    const close = buttonByText(renderer.toJSON(), '收起完整留痕文档')
    assert.equal(close.props['aria-expanded'], true)
    assert.equal(close.props['aria-controls'], trigger.props['aria-controls'])
    await click(close)
    assert.equal(findTags(renderer.toJSON(), 'iframe').length, 0)
    assert.equal(state.posted.length, 0)
  })

  await check('文档底部给出档位选择与推荐理由', () => {
    assert.ok(text.includes('推荐理由：只改两个文件，一个验收标准'))
    assert.ok(text.includes('小功能快速开发'))
    assert.ok(text.includes('大需求严格执行'))
  })

  await check('S1 必答面提示显示追问覆盖记录，仍可批准', () => {
    const notice = flat(nodeByLabel(tree, '必答面缺口'))
    assert.match(notice, /1 项未记录追问：「目标与成功标准」/)
    assert.match(notice, /仅显示带主题的追问覆盖记录/)
    assert.equal(buttonByText(tree, '批准并冻结 scope').props.disabled, false)
  })

  await check('门禁面板只给批准 / 修改两个按钮', () => {
    assert.ok(buttonByText(tree, '批准并冻结 scope'))
    assert.ok(buttonByText(tree, '修改需求'))
    // R9：对齐确认没有跳过通道——skip 与 approve 后果完全相同，只少了「这个范围被人看过」。
    assert.equal(hasButton(tree, '跳过评审，直接开发'), false)
  })

  await check('点「批准并冻结 scope」提交 doc/approve', async () => {
    await click(buttonByText(renderer.toJSON(), '批准并冻结 scope'))
    const last = state.posted[state.posted.length - 1]
    assert.equal(last.action, 'doc')
    assert.equal(last.payload.decision, 'approve')
  })
}

// 清单写宽了：没人依赖的那条命令可以就地收回，不用退回 S1 重批。
{
  state.posted = []
  state.view = baseView('S1', {
    brief: '收回没人依赖的命令授权',
    waiting: true,
    waitingKind: 'doc',
    doc: {
      html: '<html><body>对齐确认</body></html>',
      restatement: '清单里有一条命令没人依赖',
      pendingScope: {
        features: [{ id: 'F-1', what: '写宽的命令授权能单独收回', done_when: '清单只剩被验收标准引用的那一条', acs: ['AC-1'] }],
        files_expected_to_change: ['src/trim.js'],
        commands: ['npm run trim', 'npm run spare'],
        acceptance_criteria: [{
          id: 'AC-1', when: '跑收回用例', then: '清单只剩被引用的那一条',
          verification: { method: 'unit', procedure: '跑 npm run trim 核对清单', commands: ['npm run trim'], files: ['src/trim.js'] },
        }],
      },
      recommendedPreset: 'fast',
      reason: '一个验收标准',
      at: '2026-12-08T09:20:00Z',
      pending: true,
    },
  })
  const renderer = await render(FlowDetail, {})
  await click(buttonByText(renderer.toJSON(), '技术细节'))
  const tree = renderer.toJSON()
  const owners = findTags(tree, 'div').find((node) => node.props?.['aria-label'] === '命令的归属')
  assert.ok(owners, '技术细节里应列出每条命令的归属')
  // 被验收标准引用的命令没有收回入口：删了它 S4 就没有实测输出可归档。
  assert.match(flat(owners), /npm run trim」 · AC-1/)
  assert.ok(flat(owners).includes('npm run spare」 · 没有验收标准认领'))
  const trims = buttons(owners).filter((node) => flat(node).includes('去掉这条命令的授权'))
  assert.equal(trims.length, 1, '只有没人认领的那条命令给出收回入口')
  await click(trims[0])
  const last = state.posted.at(-1)
  assert.equal(last.action, 'trim-scope-command')
  assert.deepEqual(last.payload.commands, ['npm run spare'])
}

// 提交对齐确认的那次工具调用可能被中断：文档还在就必须还能确认。
{
  state.posted = []
  state.view = baseView('S1', {
    doc: {
      html: '<html><body>对齐确认</body></html>',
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
    const last = state.posted[state.posted.length - 1]
    assert.equal(last.action, 'doc')
    assert.equal(last.payload.decision, 'approve')
  })
}

// P0-4：批准前必须能看到「这次将允许改哪些文件」，否则等于盲签。
{
  state.view = baseView('S1', {
    doc: {
      html: '<html><body>对齐确认</body></html>',
      recommendedPreset: 'fast',
      reason: '只改两个文件',
      at: '2026-11-17T09:20:00Z',
      pending: true,
      pendingScope: {
        files_expected_to_change: ['src/auth/session.ts', 'src/auth/store.ts'],
        // 带方括号后缀的条目要和它执行的目录一起展示：只显示命令原文，用户会以为它在流程根跑。
        commands: ['npm test', 'npm run *', 'npm run build [packages/web]'],
        features: [{ id: 'F-1', what: '会话过期检测', done_when: '过期后返回 401' }],
        shared_contracts: ['checkExpiry(session, now) 的签名与返回值保持不变'],
        out_of_scope_explicitly: ['OAuth 第三方登录'],
        acceptance_criteria: [{ id: 'AC-1', when: '会话超过 30 分钟未活动', then: '返回 401' }],
      },
      droppedScopeEntries: ['../outside/evil.ts', 'D:/absolute/evil.ts'],
    },
    waiting: false,
    waitingKind: null,
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  const text = flat(tree)
  // 文件、命令、影响面都收在技术细节里：默认收起，用户先核功能。
  await click(buttonByText(tree, '技术细节'))
  const expanded = flat(renderer.toJSON())
  await check('S1 批准前展示待冻结 scope 的白名单', () => {
    assert.ok(text.includes('待冻结 scope'))
    assert.ok(text.includes('会话过期检测'), '功能清单在主体，不需要展开')
    // 文件树按目录分层显示，完整路径挂在每行的 title 上：缩进只表达层级，
    // 光看缩进分不出 src/auth 与 packages/auth。
    assert.deepEqual(
      findTags(renderer.toJSON(), 'div').filter((node) => node.props?.role === 'treeitem').map((node) => node.props.title),
      ['src', 'src/auth', 'src/auth/session.ts', 'src/auth/store.ts'])
  })
  await check('S1 展示被剔除的越界条目', () => {
    assert.ok(text.includes('已剔除的越界条目'))
    assert.ok(text.includes('../outside/evil.ts'))
    assert.ok(text.includes('D:/absolute/evil.ts'))
  })
  // 影响面同样要盲签前可见：评审据它判定发现是否属于本次范围。
  await check('S1 批准前展示本次会动的共用契约', () => {
    assert.ok(expanded.includes('本次会动的共用契约与已知约束'))
    assert.ok(expanded.includes('checkExpiry(session, now) 的签名与返回值保持不变'))
  })
  // 命令清单也是用户批准的东西，批准前必须能逐条看到。
  await check('S1 批准前展示将直接放行的命令清单', () => {
    assert.ok(expanded.includes('允许直接执行的命令'))
    assert.ok(expanded.includes('npm test'))
    assert.ok(expanded.includes('npm run *'))
    assert.ok(expanded.includes('没有别的开关'))
    assert.ok(expanded.includes('退回 S1'))
  })
  // AC-9：带目录后缀的条目要把「在哪个目录跑」一起显示。只显示命令原文，
  // 用户会以为它和别的条目一样在流程根执行——那正是这次要修的歧义。
  await check('AC-9 命令清单里带目录的条目补一句执行目录', () => {
    assert.ok(expanded.includes('npm run build [packages/web]'))
    assert.ok(expanded.includes('仅限 packages/web 目录内执行'))
    // 不带后缀的条目只说流程根，不能被误读成「任意目录都行」。
    assert.ok(expanded.includes('方括号后缀是执行目录'))
    assert.ok(expanded.includes('没有后缀的条目只认流程根目录'))
  })
}

await check('FG-06 待冻结 scope 只标注宿主确认的本轮新建来源，并保留硬缺口按钮', async () => {
  const declaredNewSource = { command: 'node --test test/new.test.mjs', from: 'new-file:test/new.test.mjs' }
  const unverifiedSource = { command: 'node test/new.test.mjs', from: declaredNewSource.from }
  const existingSource = { command: 'npm test', from: 'package.json#scripts.test' }
  const blocker = '命令来源未通过核验，请补齐后重新提交。'
  state.view = baseView('S1', {
    actions: { docApprove: { allowed: false, reason: blocker }, docRevise: { allowed: true } },
    doc: {
      html: '<html><body>对齐确认</body></html>',
      pending: true,
      newFileCommandSources: [declaredNewSource],
      pendingScopeBlockers: [{ code: 'test-source-blocker', acs: ['AC-1'], message: blocker }],
      pendingScope: {
        files_expected_to_change: ['test/new.test.mjs'],
        commands: [declaredNewSource.command, unverifiedSource.command, existingSource.command],
        command_sources: [declaredNewSource, unverifiedSource, existingSource],
        features: [{ id: 'F-1', what: '新增测试', done_when: '测试跑通' }],
        acceptance_criteria: [{ id: 'AC-1', when: '运行测试', then: '测试通过' }],
      },
    },
  })
  const renderer = await render(FlowDetail, {})
  await click(buttonByText(renderer.toJSON(), '技术细节'))
  const tree = renderer.toJSON()
  const text = flat(tree)
  assert.ok(text.includes(declaredNewSource.command + ' ← 本轮新建 · test/new.test.mjs'), text)
  assert.ok(text.includes(unverifiedSource.command + ' ← ' + unverifiedSource.from), text)
  assert.ok(text.includes(existingSource.command + ' ← ' + existingSource.from), text)
  assert.equal(text.match(/本轮新建 ·/g)?.length, 1)
  assert.ok(flat(nodeByLabel(tree, '验收方案阻塞项')).includes(blocker), text)
  assert.equal(buttonByText(tree, '批准并冻结 scope').props.disabled, true)
  assert.equal(buttonByText(tree, '修改需求').props.disabled, false)
})

// P2：AC 声明集成验收、验证步骤点名 scope 外的夹具时，批准前必须摊开缺口并明确接受。
// 只点一下「批准」就签掉它，等于等到 S4 才发现方法对不上证据。
{
  state.posted = []
  state.view = baseView('S1', {
    doc: {
      html: '<html><body>对齐确认</body></html>',
      pending: true,
      pendingScope: {
        files_expected_to_change: ['test/host.test.mjs'],
        commands: ['node test/host.test.mjs'],
        features: [{ id: 'F-1', what: '补集成测试', done_when: '夹具一起跑通' }],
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
    assert.equal(state.posted.length, 0, JSON.stringify(state.posted))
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
    const last = state.posted[state.posted.length - 1]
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
  state.posted = []
  state.view = baseView('S1', {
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
  state.posted = []
  state.view = baseView('S1', {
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
  state.posted = []
  const pendingScope = {
    files_expected_to_change: ['test/host.test.mjs'],
    commands: ['node test/host.test.mjs'],
    features: [{ id: 'F-1', what: '补集成测试', done_when: '夹具一起跑通' }],
    out_of_scope_explicitly: [],
    acceptance_criteria: [{
      id: 'AC-1', when: '跨模块联动', then: '夹具一起跑通',
      method: 'integration', procedure: '先改 test/fixtures/session.ts',
    }],
  }
  const staleDoc = {
    html: '<html><body>对齐确认</body></html>',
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
  state.view = baseView('S1', { doc: staleDoc, waiting: false, waitingKind: null })
  const renderer = await render(FlowDetail, {})
  const originalFetch = globalThis.fetch
  let stateCalls = 0
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    if (target.includes('/action')) {
      state.posted.push(JSON.parse(init.body))
      return response({ error: '这份 scope 有 1 条验收方案缺口，不能直接冻结：…或在确认区明确接受这些缺口后重试（acceptScopeRisks: true）。' }, 409)
    }
    if (target.includes('/state')) {
      stateCalls += 1
      state.view = baseView('S1', { doc: freshDoc, waiting: false, waitingKind: null })
      return response(state.view)
    }
    return originalFetch(url, init)
  }
  try {
    await check('被拒之后自动补拉状态，按钮改口提示要确认缺口', async () => {
      await click(buttonByText(renderer.toJSON(), '批准并冻结 scope'))
      await settle()
      assert.equal(state.posted.length, 1)
      assert.ok(stateCalls >= 1, '宿主拒绝后没有补拉状态：界面还拿着旧的空缺口清单')
      assert.ok(hasButton(renderer.toJSON(), '批准并冻结 scope（需确认缺口）'))
    })
    await check('补拉之后点一次就能展开确认区', async () => {
      await click(buttonByText(renderer.toJSON(), '批准并冻结 scope（需确认缺口）'))
      const confirm = nodeByLabel(renderer.toJSON(), '验收方案缺口确认')
      assert.ok(confirm, '补拉之后仍然没有确认区')
      assert.ok(flat(confirm).includes('test/fixtures/session.ts'))
      assert.equal(state.posted.length, 1, '展开确认区不该再发请求')
    })
  } finally {
    globalThis.fetch = originalFetch
    await act(async () => { renderer.unmount() })
  }
}

// 冻结后缺口要一直可见：结束之后也要能追溯当时接受了什么。用户自己补的原因有就显示，没有不占位。
{
  state.view = baseView('S2', {
    scope: {
      frozen: true,
      frozenAt: '2026-11-17T10:00:00Z',
      withoutDocApproval: false,
      files: ['test/host.test.mjs'],
      commands: ['node test/host.test.mjs'],
      features: [{ id: 'F-1', what: '补集成测试', done_when: '夹具一起跑通' }],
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
  state.view = baseView('S1', {
    doc: {
      html: '<html><body>对齐确认</body></html>',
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
  state.posted = []
  state.view = baseView('S2', {
    devChanges: { files: ['src/auth/session.ts'], added: 42, removed: 7, at: '2026-11-17T09:40:00Z' },
    waiting: true,
    waitingKind: 'gate',
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  const text = flat(tree)
  // 影响面与命令同样收在技术细节里，展开后再断言。
  await click(buttonByText(tree, '技术细节'))
  const expanded = flat(renderer.toJSON())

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
    assert.ok(expanded.includes('本次会动的共用契约与已知约束'))
    assert.ok(expanded.includes('checkExpiry(session, now) 签名保持不变'))
    assert.ok(!expanded.includes('未声明影响面'))
  })

  // 没列命令时不能静默留白：用户要能预判「待会儿还得勾授权」。
  await check('scope 没有命令清单时说明仍要授权', () => {
    assert.ok(expanded.includes('未列出可执行命令'))
  })

  await check('S2 显示开发规则检查清单', () => {
    assert.ok(text.includes('开发规则检查清单'))
    assert.ok(text.includes('只改 scope 内的文件'))
    assert.ok(text.includes('逐条核对'))
  })

  await check('S2 门禁按钮可点并提交 gate/pass', async () => {
    await click(buttonByText(tree, '完成开发'))
    const last = state.posted[state.posted.length - 1]
    assert.equal(last.action, 'gate')
    assert.equal(last.payload.decision, 'pass')
  })

  await check('S2 提供回到需求分析调整 scope 的入口', () => {
    assert.ok(buttonByText(renderer.toJSON(), '回到需求分析调整 scope'))
  })
}

// 命令放行没有开关：唯一通道是 S1 批准过的 scope 清单，清单内的命令在 S2 / S4 直接执行。
{
  state.posted = []
  state.view = baseView('S2', {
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
  state.posted = []
  state.view = baseView('S4', {
    scope: {
      frozen: true,
      frozenAt: '2026-11-17T10:00:00Z',
      withoutDocApproval: false,
      files: ['src/auth/session.ts'],
      commands: ['npm test', 'npm run *'],
      features: [{ id: 'F-1', what: '会话过期检测', done_when: '过期后返回 401' }],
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
  state.posted = []
  state.view = baseView('S4', {
    pendingCommands: [{ command: 'npm run build', stage: 'S4', at: '2026-11-17T10:05:00Z' }],
  })
  const renderer = await render(FlowDetail, {})
  const tree = renderer.toJSON()
  await check('被拒命令在门禁上给出补 / 不补二选一', async () => {
    const all = flat(tree)
    assert.ok(all.includes('npm run build'), '要显示被拒的那条命令')
    assert.ok(all.includes('不在冻结 scope 清单里'))
    assert.ok(all.includes('本轮评审与测试需要重跑'), '要说清补的代价')
    assert.ok(all.includes('不补时命令仍会被拒绝'), '要说清不补的后果')
    await click(buttonByText(tree, '补进清单并重新批准'))
    const call = state.posted.find((item) => item.action === 'reopenScopeForCommands')
    assert.ok(call, '必须提交 reopenScopeForCommands')
    // 只提交勾选的那几条：整份清单是 S1 的事，这里只补被拒的。
    assert.deepEqual(call.payload.commands, ['npm run build'])
  })
}

{
  const pendingCommands = [{ command: 'npm run build', stage: 'S2', selectionKey: 'build', canSupplement: true }]
  state.view = baseView('S2', {
    gateMode: 'auto', pendingCommands, gate: { pending: true }, actions: { passDev: { allowed: true } },
  })
  const ready = (await render(FlowDetail, {})).toJSON()
  await check('FG-03 自动档待补卡保留两个操作并说明仍拒绝命令，单有待补不阻塞', async () => {
    const all = flat(ready)
    assert.match(all, /命令仍会被拒绝.*单有待补命令不阻塞门禁.*其他实际阻塞项照常生效/)
    assert.equal(buttonByText(ready, '完成开发').props.disabled, false)
    assert.ok(hasButton(ready, '补进清单并重新批准'))
    assert.ok(hasButton(ready, '不补，继续'))

    state.view = { ...state.view, actions: { passDev: { allowed: false, reason: '开发摘要缺失' } } }
    const blocked = (await render(FlowDetail, {})).toJSON()
    assert.equal(buttonByText(blocked, '完成开发').props.disabled, true)
  })
}

// R6：补录申请单有两个来源——门禁按钮（用户点的）与 Agent 主动申请（flowgate_commands）。
// 界面必须按事实分开说：一律写成「你补的」，用户会为一件自己没做过的事负责。
{
  state.view = baseView('S1', {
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
  state.view = baseView('S1', {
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

{
  state.view = baseView('S1', {
    scopeRequests: [{ command: 'mkdir -p out', by: 'agent', setup: true, attestedBy: [] }],
  })
  const tree = (await render(FlowDetail, {})).toJSON()
  await check('FG-11 前置命令显示审批状态，不计入待作证命令', () => {
    const all = flat(tree)
    assert.ok(all.includes('前置命令，随清单审批'))
    assert.doesNotMatch(all, /还没有验收标准为它作证|这份 scope 冻结不了/)
  })
}

// 「不补」会记录决定并保留命令拒绝，先二次确认。
{
  state.posted = []
  state.view = baseView('S4', {
    pendingCommands: [{ command: 'npm run build', stage: 'S4', at: '2026-11-17T10:05:00Z' }],
  })
  const renderer = await render(FlowDetail, {})
  await check('点「不补」先要确认，确认后才提交 declineScopeCommands', async () => {
    await click(buttonByText(renderer.toJSON(), '不补，继续'))
    assert.equal(state.posted.length, 0, '第一次点击不该直接提交')
    const confirmTree = renderer.toJSON()
    assert.ok(flat(confirmTree).includes('验收按实际证据判断'), '要预告验收后果')
    await click(buttonByText(confirmTree, '确认不补'))
    const call = state.posted.find((item) => item.action === 'declineScopeCommands')
    assert.ok(call, '必须提交 declineScopeCommands')
    assert.deepEqual(call.payload.commands, ['npm run build'])
  })
}

// 勾选可以去掉某一条：补清单不该变成「要么全补要么全不补」。
{
  state.posted = []
  state.view = baseView('S2', {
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
    const call = state.posted.find((item) => item.action === 'reopenScopeForCommands')
    assert.ok(call, '必须提交 reopenScopeForCommands')
    assert.deepEqual(call.payload.commands, ['git checkout -- src/api/middleware.ts'])
  })
}

{
  state.posted = []
  state.view = baseView('S2', {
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
    const call = state.posted.find((item) => item.action === 'reopenScopeForCommands')
    assert.deepEqual(call?.payload.commands, ['web'])
  })
}

{
  state.posted = []
  state.view = baseView('S2', { pendingFiles: [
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
    state.actionHandler = (body) => {
      assert.equal(body.action, 'supplement-scope')
      state.view = baseView('S2', {
        pendingFiles: [],
        scope: { ...state.view.scope, lastSupplement: { files: ['src/新 文件.js'], commands: [], by: 'user', at: '2026-12-06T08:00:00.000Z', acceptance: [] } },
      })
      return response(state.view)
    }
    try {
      await click(buttonByText(renderer.toJSON(), '补进 scope（1 条）'))
      assert.deepEqual(state.posted.at(-1)?.payload, { files: ['src/新 文件.js'] })
      const updated = renderer.toJSON()
      assert.equal(hasButton(updated, '补进 scope'), false, '队列清空后入口消失')
      assert.ok(flat(updated).includes('文件：src/新 文件.js'))
    } finally {
      state.actionHandler = null
    }
  })
}

{
  state.posted = []
  const file = 'src/验收 文件.js'
  const legacy = { path: 'src/other.js', stage: 'S2', selectionKey: 'src/other.js' }
  const request = { by: 'agent', acceptance: [{ file, acs: ['AC-1', 'AC-2'] }] }
  state.view = baseView('S2', {
    gate: { pending: true, request: { id: 'gate-agent-file-request' } },
    pendingFiles: [legacy, { path: file, stage: 'S2', selectionKey: file, request }],
  })
  const renderer = await render(FlowDetail, {})
  await check('待补文件显示 Agent 申请和验收依据，沿用 S2 批准控件', async () => {
    const pending = nodeByLabel(renderer.toJSON(), '待补文件')
    const rows = findTags(pending, 'label')
    assert.equal(rows.length, 2)
    assert.ok(flat(rows[0]).includes(legacy.path))
    assert.doesNotMatch(flat(rows[0]), /Agent 申请|作证的验收标准/)
    assert.ok(flat(rows[1]).includes('Agent 申请'))
    assert.ok(flat(rows[1]).includes('AC-1、AC-2 → ' + file))
    await changeValue(checkboxNodes(pending)[0], false)
    state.actionHandler = () => {
      state.view = baseView('S2', {
        gate: state.view.gate,
        pendingFiles: [legacy],
        scope: { ...state.view.scope, lastSupplement: { files: [file], commands: [], ...request } },
      })
      return response(state.view)
    }
    try {
      await click(buttonByText(renderer.toJSON(), '补进 scope（1 条）'))
      assert.deepEqual(state.posted.map(({ action, payload }) => ({ action, payload })), [
        { action: 'supplement-scope', payload: { files: [file] } },
      ])
      const updated = renderer.toJSON()
      assert.ok(flat(nodeByLabel(updated, '最近一次 scope 补录')).includes('AC-1、AC-2 → ' + file))
      assert.ok(flat(nodeByLabel(updated, '待补文件')).includes(legacy.path))
      assert.doesNotMatch(flat(nodeByLabel(updated, '待补文件')), /Agent 申请/)
      assert.equal(buttonByText(updated, '完成开发').props.disabled, false)
    } finally {
      state.actionHandler = null
    }
  })
}

{
  state.posted = []
  state.view = baseView('S2', {
    scope: {
      ...state.view.scope,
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
  state.posted = []
  state.view = baseView('S2', {
    gate: { pending: true, request: { id: 'gate-supplement' } },
    pendingFiles: [{ path: 'src/extra.js', stage: 'S2', round: 1, selectionKey: 'src/extra.js' }],
  })
  const renderer = await render(FlowDetail, {})
  await check('R11 补录失败保留勾选且不签收门禁', async () => {
    state.actionHandler = () => response({ error: '范围补录被拒绝' }, 400)
    try {
      await click(buttonByText(renderer.toJSON(), '补进 scope'))
      const updated = renderer.toJSON()
      assert.ok(flat(updated).includes('范围补录被拒绝'))
      assert.equal(checkboxNodes(updated).at(-1).props.checked, true, '失败后勾选不该被清掉')
      assert.equal(buttonByText(updated, '补进 scope').props.disabled, false)
      assert.equal(buttonByText(updated, '完成开发').props.disabled, false)
      state.actionHandler = () => {
        state.view = baseView('S2', {
          gate: state.view.gate,
          pendingFiles: [],
          scope: { ...state.view.scope, lastSupplement: { files: ['src/extra.js'], commands: [], by: 'user', at: '2026-12-06T08:00:00.000Z', acceptance: [] } },
        })
        return response(state.view)
      }
      await click(buttonByText(renderer.toJSON(), '补进 scope'))
      const afterRetry = renderer.toJSON()
      assert.ok(flat(afterRetry).includes('文件：src/extra.js'))
      assert.equal(buttonByText(afterRetry, '完成开发').props.disabled, false)
      assert.deepEqual(state.posted.map(({ action, payload }) => ({ action, payload })), [
        { action: 'supplement-scope', payload: { files: ['src/extra.js'] } },
        { action: 'supplement-scope', payload: { files: ['src/extra.js'] } },
      ])
      await click(buttonByText(afterRetry, '完成开发'))
      assert.equal(state.posted.at(-1)?.action, 'gate')
      assert.equal(state.posted.at(-1)?.payload.gateId, 'gate-supplement')
    } finally {
      state.actionHandler = null
    }
  })
}

await check('R11 补录入口只在运行中的 S2、scope 已冻结且有待补文件时出现', async () => {
  const pendingFiles = [{ path: 'src/extra.js', stage: 'S2', round: 1, selectionKey: 'src/extra.js' }]
  state.view = baseView('S3', { pendingFiles })
  assert.equal(hasButton((await render(FlowDetail, {})).toJSON(), '补进 scope'), false)
  state.view = baseView('S2', { scope: { frozen: false }, pendingFiles })
  assert.equal(hasButton((await render(FlowDetail, {})).toJSON(), '补进 scope'), false)
  state.view = baseView('S2', { finished: true, pendingFiles })
  assert.equal(hasButton((await render(FlowDetail, {})).toJSON(), '补进 scope'), false)
  state.view = baseView('S2')
  assert.equal(hasButton((await render(FlowDetail, {})).toJSON(), '补进 scope'), false, '没有待补文件时入口不出现')
  state.view = baseView('S2', { pendingFiles })
  assert.equal(hasButton((await render(FlowDetail, {})).toJSON(), '补进 scope'), true)
})

// 门禁请求被中断后等待器就没了：变更摘要已经采集完，按钮仍然该能点。
{
  state.posted = []
  state.view = baseView('S2', {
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
    const last = state.posted[state.posted.length - 1]
    assert.equal(last.action, 'gate')
    assert.equal(last.payload.decision, 'pass')
  })
}

// S3 / S4 同理：报告已经交上来，按钮就不该再等内存里的等待器。
{
  state.posted = []
  state.view = baseView('S3', {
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
    const last = state.posted[state.posted.length - 1]
    assert.equal(last.action, 'gate')
    assert.equal(last.payload.decision, 'accept-risk')
    assert.equal(last.payload.riskReason, undefined)
    assert.equal(last.payload.reviewId, 'review-interrupted')
    state.view = { ...state.view, review: { ...state.view.review, id: 'review-interrupted-new' },
      actions: baseView('S3', { waiting: true, review: { id: 'review-interrupted-new', blocking: 1 } }).actions }
    await click(buttonByText(renderer.toJSON(), '刷新'))
    const replaced = renderer.toJSON()
    assert.equal(buttonByText(replaced, '带风险进入测试').props.disabled, false)
    await click(buttonByText(replaced, '带风险进入测试'))
    assert.equal(state.posted.at(-1).payload.riskReason, undefined)
    assert.equal(state.posted.at(-1).payload.reviewId, 'review-interrupted-new')
  })
}

{
  state.posted = []
  state.view = baseView('S4', {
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
    const last = state.posted[state.posted.length - 1]
    assert.equal(last.action, 'gate')
    assert.equal(last.payload.decision, 'pass')
  })
}

await check('S2 评审退回清单：主卡和快捷栏逐项确认，换轮次后重置并提交当前轮', async () => {
  const defects = [
    { id: 'defect-1', file: 'src/auth/session.ts', line: 17, severity: 'MAJOR', ac: 'AC-1', summary: '修复过期分支' },
    { id: 'defect-2', file: 'src/auth/clock.ts', line: 34, severity: 'CRITICAL', ac: 'AC-2', summary: '补齐计时边界' },
  ]
  state.view = baseView('S2', {
    gate: { pending: true, request: { id: 'gate-s2-review-defects' } },
    reviewDefects: defects,
    reviewDefectRound: 1,
  })
  state.posted = []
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
    assert.equal(state.posted.length, 0, '全勾确认前没有发出门禁请求')

    // 同一流程下一轮复用同样的 ID，也要重新勾选。
    state.view = { ...state.view, reviewDefectRound: 2 }
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1650)) })
    for (const renderer of [main, quick]) {
      assert.deepEqual(checkboxes(renderer).map((node) => node.props.checked), [false, false])
      assert.match(flat(checklist(renderer)), /剩余 2 项/)
      assert.equal(finish(renderer).props.disabled, true)
      await toggle(renderer, 1, true)
      await toggle(renderer, 0, true)
      await click(finish(renderer))
      assert.deepEqual(state.posted.at(-1).payload, {
        decision: 'pass', gateId: 'gate-s2-review-defects',
        resolvedReviewDefectIds: ['defect-1', 'defect-2'], reviewDefectRound: 2,
      })
    }
    assert.deepEqual(state.posted.map(({ action }) => action), ['gate', 'gate'])
  } finally {
    await act(async () => { main.unmount(); quick.unmount() })
  }
})

// G40：等待器随进程一起没了，来路要分别说清，不能一律说「被中断了」。
{
  state.posted = []
  state.view = baseView('S2', {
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
    assert.equal(state.posted.at(-1).action, 'gate')
    assert.equal(state.posted.at(-1).payload.decision, 'pass')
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
    state.posted = []
    state.view = baseView('S2', {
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
    state.posted = []
    state.view = baseView('S2', {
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
  state.view = baseView('S2', {
    gate: { pending: true, interrupted: true, waitReason: 'timeout' },
    waiting: false,
    waitingKind: null,
  })
  const text = flat((await render(stageHint, {})).toJSON())
  assert.ok(text.includes('门禁仍在等待，但等待器已中断'), text)
  assert.equal(text.includes('等待 Agent 下一步'), false, '不能表现成还在干活')
})

// 追问卡片：等待被中断（不是等满上限——那条路会暂停流程），卡片仍然有效，点选要落盘并叫醒它。
await check('追问卡片：等待被中断后仍可点选，并说明会叫醒 Agent', async () => {
  const base = grillView()
  state.view = grillView({ grill: { ...base.grill, awaiting: false } })
  const text = flat((await render(FlowDetail, {})).toJSON())
  assert.ok(text.includes('Agent 已经不在等了'), text)
  assert.ok(text.includes('叫醒'), '要说清点选会叫醒它：' + text)
})

// 门禁等待上限放在工作台里配：0 不接受，越界由服务端纠正。
{
  state.posted = []
  state.view = baseView('S2', { gateWait: { minutes: 10, min: 1, max: 60, fallback: 10, file: '.dsh-flowgate/config.json' } })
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
    assert.equal(state.posted.at(-1).action, 'setGateWaitMinutes')
    assert.equal(state.posted.at(-1).payload.minutes, 25)
    await click(buttonByText(renderer.toJSON(), '恢复默认'))
    await settle()
    assert.equal(state.posted.at(-1).payload.minutes, 10)
    await click(buttonByText(renderer.toJSON(), '关闭'))
  })

  // 服务端拒绝时输入框不能留着那个非法值：留着它，下一次点保存还是同一条错误。
  await check('门禁等待上限被拒后输入框回到生效值', async () => {
    state.actionHandler = () => response({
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
      assert.equal(state.posted.at(-1).payload.minutes, 0)
      const after = renderer.toJSON()
      const rejected = findTags(after, 'input').find((node) => node.props.type === 'number')
      assert.equal(rejected.props.value, '10', '被拒后输入框要回到仍然生效的值')
      assert.ok(flat(after).includes('未保存，当前仍是 10 分钟'), flat(after))
      await click(buttonByText(after, '关闭'))
    } finally {
      state.actionHandler = null
    }
  })
}

{
  const frozenFiles = [
    'src/auth/session.ts', 'src/auth/types.ts', 'src/auth/store.ts', 'src/auth/missing.ts',
    'src/auth/unknown.ts', 'src/auth/local.ts', 'src/auth/supplemented.ts',
  ]
  const devChanges = workbenchDevChangesOf({
    cwd: process.cwd(),
    scope: { frozen: true, data: { in_scope: { files_expected_to_change: frozenFiles } } },
    devChanges: {
      fileChanges: [
        { path: 'src/auth/session.ts', intent: '处理会话过期', added: 42, removed: 7, isNew: false },
        { path: 'docs/new.md', intent: '补充说明', added: null, removed: null, isNew: true },
        { path: 'src/auth/types.ts', intent: '调整类型', added: 0, removed: 3, isNew: false },
        { path: 'docs/old.md', intent: '未声明', added: 2, removed: 0, isNew: false },
      ],
      attribution: {
        present: ['src/auth/store.ts'],
        absent: ['src/auth/missing.ts'],
        unknown: ['src/auth/unknown.ts'],
        preexisting: ['src/auth/local.ts', 'docs/local.md'],
      },
    },
  })
  state.view = baseView('S2', {
    devChanges,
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
      ['docs/new.md 范围外 新增', '补充说明', '—', '0'],
      ['docs/old.md 范围外', '未声明', '2', '0'],
      ['src/auth/session.ts', '处理会话过期', '42', '7'],
      ['src/auth/types.ts', '调整类型', '0', '3'],
    ])
    assert.deepEqual(rows.map((row) => row.props.className === 'fg-dev-out-of-scope'), [true, true, false, false])
    assert.ok(flat(tree).includes('4 个文件'))
    assert.ok(flat(tree).includes('1 个新增'))
  })

  await check('S2 清单对账按采集归因展示，范围外改动仅来自过滤后的摘要', () => {
    const note = nodeByLabel(tree, '清单对账')
    assert.ok(note, 'DevCard 必须把清单对账念出来')
    assert.ok(flat(note).includes('冻结清单点了 7 个文件，本轮采集到 4 个改动。'))
    const itemsOf = (label) => findTags(nodeByLabel(note, label), 'div')
      .filter((node) => node.props.className === 'fg-mono fg-item')
      .map(flat)
    assert.deepEqual(itemsOf('存在但未采到改动'), ['src/auth/store.ts'])
    assert.deepEqual(itemsOf('采集时不存在'), ['src/auth/missing.ts'])
    assert.deepEqual(itemsOf('本轮改动归属待确认'), ['src/auth/unknown.ts', 'src/auth/supplemented.ts'])
    assert.deepEqual(itemsOf('开发前已存在的未跟踪文件'), ['src/auth/local.ts', 'docs/local.md'])
    assert.deepEqual(itemsOf('清单外的改动'), ['docs/new.md', 'docs/old.md'])
  })
}

{
  await check('S2 旧摘要只展示已记录的改动和待确认路径', async () => {
    for (const untouched of [['src/unknown.ts'], []]) {
      state.view = baseView('S2', {
        devChanges: {
          files: ['src/main.ts'],
          reconcile: { scopeFiles: 1 + untouched.length, changed: 1, untouched, unlisted: [] },
        },
      })
      const renderer = await render(FlowDetail, {})
      const note = nodeByLabel(renderer.toJSON(), '清单对账')
      const text = flat(note)
      assert.ok(text.includes('旧摘要记录了 1 个改动。'), text)
      assert.ok(!nodeByLabel(note, '存在但未采到改动'))
      assert.ok(!text.includes('每一个都动过'), text)
      const unknown = nodeByLabel(note, '本轮改动归属待确认')
      if (untouched.length) assert.ok(flat(unknown).includes(untouched[0]))
      else assert.ok(!unknown)
    }
  })
}

// 采集失败不等于没有变更：原因必须原样显示，否则空摘要会被误读成「什么都没改」。
{
  state.view = baseView('S2', {
    devChanges: {
      rows: [],
      error: '宿主没有可用的 shell 服务，无法自动采集变更摘要。',
      reconcile: { scopeFiles: 1, changed: 0, untouched: ['src/main.ts'], unlisted: [], absent: [], unknown: [], preexisting: [] },
    },
    waiting: true,
    waitingKind: 'gate',
  })
  const renderer = await render(FlowDetail, {})
  const text = flat(renderer.toJSON())

  await check('S2 采集失败时显示宿主给的原因', () => {
    assert.ok(text.includes('宿主没有可用的 shell 服务，无法自动采集变更摘要。'))
    assert.ok(!text.includes('git 未报告任何改动。'))
    assert.ok(!nodeByLabel(renderer.toJSON(), '清单对账'))
  })
}

// ---------------------------------------------------------------------------
// 6. S3：评审报告
// ---------------------------------------------------------------------------

{
  state.posted = []
  state.view = baseView('S3', {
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
    const last = state.posted[state.posted.length - 1]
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
  state.view = baseView('S3', { review: { blocking: 0, advisories: 2,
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
  state.view = baseView('S3', {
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
  state.view = baseView('S4', { revision: 43, instanceId: 'r4-host',
    gate: { blocked: { stage: 'S4', kind: 'test', items: ['AC-1 缺少 citations'] } } })
  for (const component of [FlowDetail, stageHint]) {
    const tree = (await render(component, {})).toJSON()
    assert.ok(buttonByText(tree, '请补齐测试证据后重提'))
    assert.equal(hasButton(tree, '请评审补证据后重提'), false)
  }
})

await check('快捷评审报告单列因缺少证据被丢弃的条目', async () => {
  state.view = baseView('S3', { waiting: true, waitingKind: 'gate', review: { blocking: 0, advisories: 0,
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
  state.view = baseView('S3', { review: { blocking: 0, counts: { total: 0, critical: 0, major: 0, minor: 0, blocking: 0, advisories: 0 },
    angles: [{ id: 'correctness', name: '正确性', verdict: 'pass', findings: [] }] } })
  const text = flat((await render(FlowDetail, {})).toJSON())
  assert.ok(!text.includes('undefined'))
})

await check('快捷操作在阻塞评审时可直接带风险进入测试', async () => {
  state.posted = []
  state.view = baseView('S3', { waiting: true, waitingKind: 'gate', review: { id: 'review-dock', blocking: 2, angles: [] } })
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
  assert.equal(state.posted.at(-1).payload.decision, 'accept-risk')
  assert.equal(state.posted.at(-1).payload.riskReason, undefined)
  assert.equal(state.posted.at(-1).payload.reviewId, 'review-dock')
  state.view = { ...state.view, review: { ...state.view.review, id: 'review-dock-new' },
    actions: baseView('S3', { waiting: true, review: { id: 'review-dock-new', blocking: 2 } }).actions }
  await click(buttonByText(detail.toJSON(), '刷新'))
  tree = renderer.toJSON()
  assert.equal(buttonByText(tree, '带风险进入测试').props.disabled, false)
  await click(buttonByText(tree, '带风险进入测试'))
  assert.equal(state.posted.at(-1).payload.riskReason, undefined)
  assert.equal(state.posted.at(-1).payload.reviewId, 'review-dock-new')
})

await check('接受风险阶段标识与接受原因不同于评审通过或跳过', async () => {
  const stages = stagesFor('S4')
  const reviewOverrides = {
    by: 'risk', reviewId: 'review-accepted', version: 'snap-review', at: '2026-11-17T10:30:00Z',
    blocking: 1, unverifiedAngles: [], unverifiedDefectIds: [],
    dropped: false, coverage: false, rejectedOnly: false,
    droppedAngles: [], coverageAngles: [], rejectedAngles: [], blockingFindingIds: ['finding-1'],
    reason: '接受剩余并发风险',
  }
  const reviewOverrideText = 'S3 评审：用户接受风险后越过评审门禁（1 条阻塞发现）'
  stages[2] = { ...stages[2], status: 'accepted_with_risk', reviewOverrides }
  state.view = baseView('S4', { stages, reviewOverrides, reviewOverrideText })
  const tree = (await render(FlowDetail, {})).toJSON()
  assert.match(flat(tree), /带风险继续/)
  assert.ok(flat(tree).includes(reviewOverrideText))
  state.view = baseView('S4', {
    finished: true, closure: { kind: 'passed' }, stages, reviewOverrides, reviewOverrideText,
  })
  const closed = flat((await render(FlowDetail, {})).toJSON())
  assert.match(closed, /验收通过（评审有越过记录）/)
  assert.match(closed, /接受原因：接受剩余并发风险/)
  assert.match(closed, /阻塞发现：finding-1/)
  const css = styleNodes[0].textContent
  const hidden = css.indexOf('.fg-hub-flow .fg-stage-out, .fg-hub-flow .fg-stage-status { display: none; }')
  const visible = css.search(/\.fg-hub-flow \.fg-stage\.accepted_with_risk \.fg-stage-status,\s*\.fg-hub-flow \.fg-stage\.accepted_with_advisories \.fg-stage-status \{ display: block;/)
  assert.ok(hidden >= 0 && visible > hidden, '侧栏风险阶段徽标须覆盖通用隐藏规则')
})

// ---------------------------------------------------------------------------
// 7. S4：测试报告
// ---------------------------------------------------------------------------

{
  state.posted = []
  state.view = baseView('S4', {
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
    assert.equal(state.posted.length, 0)
    await click(buttonByText(renderer.toJSON(), '结束流程'))
    assert.equal(state.posted.length, 0, '第一次点击只展开缺口，不发请求')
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
    const last = state.posted[state.posted.length - 1]
    assert.equal(last.action, 'gate')
    assert.equal(last.payload.decision, 'pass')
    assert.equal(last.payload.acceptUncovered, true)
    assert.equal(last.payload.acceptanceNote, undefined)
  })
}

function manualSignoffView(patch = {}) {
  return baseView('S4', {
    waiting: true, waitingKind: 'gate',
    gate: { pending: true, request: { id: 'gate-manual' } },
    test: { id: 'test-manual' },
    snapshot: { id: 'snapshot-manual' },
    closureDecision: { testId: 'test-manual', kind: 'accepted_with_gaps', unsignedManual: ['AC-1', 'AC-2'] },
    manualSignoffTicket: 'ticket-manual',
    acceptance: { items: [
      { id: 'AC-1', status: 'pass', method: 'manual', summary: '核对首条人工验收结果' },
      { id: 'AC-2', status: 'pass', method: 'manual', summary: '核对第二条人工验收结果' },
      { id: 'AC-3', status: 'pass', method: 'unit' },
    ] },
    evidenceState: [
      { id: 'AC-1', status: 'unsigned' },
      { id: 'AC-2', status: 'unsigned' },
      { id: 'AC-3', status: 'verified' },
    ],
    ...patch,
  })
}

for (const [entry, Component, selectAll] of [['结束流程', FlowDetail, false], ['确认人工验收…', stageHint, true]]) {
  await check('FG23：' + entry + '逐条签收，并传递已有的门禁编号与票据', async () => {
    state.view = manualSignoffView()
    state.posted = []
    const renderer = await render(Component, {})
    const tree = () => renderer.toJSON()
    const checkboxes = () => checkboxNodes(nodeByLabel(tree(), '人工验收确认'))
    if (!selectAll) assert.match(flat(tree()), /待你确认/)
    await click(buttonByText(tree(), entry))
    assert.equal(state.posted.length, 0)
    assert.match(flat(nodeByLabel(tree(), '人工验收确认')), /AC-1 · 核对首条人工验收结果/)
    assert.deepEqual(checkboxes().map((node) => node.props.checked), [false, false])
    await act(async () => { checkboxes()[0].props.onChange({ target: { checked: true } }) })
    assert.match(flat(tree()), /还有 1 条人工验收项未勾选/)
    if (selectAll) await act(async () => { checkboxes()[1].props.onChange({ target: { checked: true } }) })
    await click(buttonByText(tree(), selectAll ? '确认结束流程' : '确认带缺口结束'))
    assert.equal(state.posted.length, 1)
    assert.equal(state.posted[0].action, 'gate')
    assert.deepEqual(state.posted[0].payload, {
      decision: 'pass', gateId: 'gate-manual', testId: 'test-manual', manualSignoffTicket: 'ticket-manual',
      manualAcs: selectAll ? ['AC-1', 'AC-2'] : ['AC-1'],
      ...(selectAll ? {} : { acceptUnsignedManual: true }), uncoveredReasons: {},
    })
  })
}

await check('FG23：票据续签保留选择，报告、快照或门禁变更后重新勾选', async () => {
  state.view = manualSignoffView({ revision: 1 })
  state.posted = []
  const renderer = await render(FlowDetail, {})
  const tree = () => renderer.toJSON()
  const panel = () => nodeByLabel(tree(), '人工验收确认')
  const open = () => click(buttonByText(tree(), '结束流程'))
  const selectFirst = () => act(async () => { checkboxNodes(panel())[0].props.onChange({ target: { checked: true } }) })
  const poll = async (patch) => {
    state.view = { ...state.view, ...patch, revision: state.view.revision + 1 }
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1650)) })
  }
  try {
    await open()
    await selectFirst()
    await poll({ manualSignoffTicket: 'ticket-renewed' })
    assert.equal(checkboxNodes(panel())[0].props.checked, true)
    for (const patch of [
      { test: { id: 'test-new' }, closureDecision: { ...state.view.closureDecision, testId: 'test-new' } },
      { snapshot: { id: 'snapshot-new' } },
      { gate: { pending: true, request: { id: 'gate-reopened' } } },
    ]) {
      await poll(patch)
      assert.ok(!panel(), '旧确认区应当关闭')
      await open()
      assert.deepEqual(checkboxNodes(panel()).map((node) => node.props.checked), [false, false])
      await selectFirst()
    }
    assert.equal(state.posted.length, 0)
  } finally {
    await act(async () => { renderer.unmount() })
  }
})

// ---------------------------------------------------------------------------
// 8. 台账、等待态、设置面板
// ---------------------------------------------------------------------------

{
  state.view = baseView('S2', {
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
  state.posted = []
  state.view = baseView('S1', { preset: 'fast' })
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
    const last = state.posted[state.posted.length - 1]
    assert.equal(last.action, 'preset')
    assert.equal(last.payload.preset, 'strict')
    // 收尾关掉弹窗：残留实例会共享 document.body 的滚动锁，影响后续断言。
    await click(buttonByText(renderer.toJSON(), '关闭'))
  })
}

await check('采用工作区规则需二次确认，并提交当次确认所绑定的流程、阶段、轮次和版本', async () => {
  state.posted = []
  const adoption = { flowId: 'flow-1', stage: 'S2', round: 2, revision: hubRevision(2) }
  state.view = baseView('S2', { ruleConfig: { revision: hubRevision(1), adoption } })
  const renderer = await render(FlowDetail, {})
  try {
    await openSettings(renderer)
    await click(buttonByText(renderer.toJSON(), '采用工作区的新版本'))
    assert.equal(state.posted.length, 0)
    assert.match(flat(renderer.toJSON()), /将重开需求分析/)
    await click(buttonByText(renderer.toJSON(), '确认采用并重开'))
    assert.equal(state.posted.length, 1)
    assert.equal(state.posted[0].action, 'adoptWorkspaceConfig')
    assert.deepEqual(state.posted[0].payload, adoption)
  } finally {
    await act(async () => { renderer.unmount() })
  }
})

{
  state.posted = []
  state.view = baseView('S2')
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
    const last = state.posted[state.posted.length - 1]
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
    const last = state.posted[state.posted.length - 1]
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
  state.posted = []
  state.view = baseView('S3', { waiting: true, waitingKind: 'gate' })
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
    const last = state.posted[state.posted.length - 1]
    assert.equal(last.action, 'toggleAngle')
    assert.equal(last.payload.enabled, true)
  })
}

await check('点「修改需求」后回到追问流程并说明下一步', async () => {
  state.view = baseView('S1', { doc: { html: null, revisedAt: '2026-11-17T10:00:00Z' } })
  const tree = await render(FlowDetail, {})
  const text = flat(tree.toJSON())
  assert.ok(text.includes('你点了「修改需求」'))
})

await check('点「修改需求」先展开意见输入框，不直接提交', async () => {
  state.view = baseView('S1', { doc: { html: '<p>需求</p>', pending: true } })
  state.posted = []
  const renderer = await render(FlowDetail, {})
  try {
    assert.equal(state.posted.length, 0)
    await click(buttonByText(renderer.toJSON(), '修改需求'))
    assert.equal(state.posted.length, 0, '点开输入框不能直接提交')
    const area = fieldByAria(renderer.toJSON(), '修改意见')
    assert.ok(area, '必须出现修改意见输入框')
    assert.equal(area.props.rows, 3)
    assert.equal(area.props.maxLength, 2000, '输入框要按宿主的 2000 字上限收口')
    assert.ok(flat(renderer.toJSON()).includes('要改哪里？'))
    assert.equal(buttonByText(renderer.toJSON(), '修改需求').props['aria-expanded'], true)
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('修改意见为空时不提交，填写后原样交给宿主', async () => {
  state.view = baseView('S1', { doc: { html: '<p>需求</p>', pending: true } })
  state.posted = []
  const renderer = await render(FlowDetail, {})
  try {
    await click(buttonByText(renderer.toJSON(), '修改需求'))
    await click(buttonByText(renderer.toJSON(), '提交修改意见'))
    assert.equal(state.posted.length, 0, '空意见不能提交')
    assert.ok(flat(renderer.toJSON()).includes('请先写清楚要改什么'))
    const note = '  把 AC-2 的测量方式写清楚，并补上失败分支  '
    await changeValue(fieldByAria(renderer.toJSON(), '修改意见'), note)
    await click(buttonByText(renderer.toJSON(), '提交修改意见'))
    const call = state.posted.find((item) => item.action === 'doc')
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
  state.view = baseView('S1', {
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
  state.view = baseView('S1', { doc: { html: '<p>需求</p>', pending: true, restatementParts: parts } })
  state.posted = []
  const renderer = await render(FlowDetail, {})
  try {
    await click(buttonByText(renderer.toJSON(), '「明确不做什么」这一段不同意'))
    assert.ok(flat(renderer.toJSON()).includes('「明确不做什么」要改成什么？'), '标题要点名是哪一节')
    const note = '  不引入新的会话表，也不改现有表结构  '
    await changeValue(fieldByAria(renderer.toJSON(), '修改意见'), note)
    await click(buttonByText(renderer.toJSON(), '提交修改意见'))
    const call = state.posted.find((item) => item.action === 'doc')
    assert.ok(call, '必须提交 doc 动作')
    assert.deepEqual(call.payload, { decision: 'revise', revisionNote: note.trim(), revisionTargets: ['not_doing'] })
  } finally { await act(async () => { renderer.unmount() }) }
})

await check('修改意见超过 2000 字时先拦下来，不提交也不静默截断', async () => {
  state.view = baseView('S1', { doc: { html: '<p>需求</p>', pending: true } })
  state.posted = []
  const renderer = await render(FlowDetail, {})
  try {
    await click(buttonByText(renderer.toJSON(), '修改需求'))
    await changeValue(fieldByAria(renderer.toJSON(), '修改意见'), '改'.repeat(2001))
    await click(buttonByText(renderer.toJSON(), '提交修改意见'))
    assert.equal(state.posted.length, 0, '超长意见不能提交')
    assert.ok(flat(renderer.toJSON()).includes('最多 2000 字'), '要明确告诉用户上限')
  } finally { await act(async () => { renderer.unmount() }) }
})

// 写权限不再由用户勾选：测试方向只决定验证什么，能执行什么由 S1 批准的 scope 清单决定。
{
  state.posted = []
  state.view = baseView('S4', {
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
  // 工作台保留已登记刷新入口的豁免面板，并报告旧名单项已撤销。
  state.posted = []
  state.view = baseView('S1', { toolAllowlist: ['unlag_refresh'], toolAllowlistPruned: ['future_reader'] })
  const renderer = await render(FlowDetail, {})
  await openSettings(renderer)
  const tree = await switchGroup(renderer, '只读豁免')
  const text = flat(tree)
  await check('只读豁免面板列出已声明工具并说明边界', () => {
    assert.ok(text.includes('已登记的只读工具'))
    assert.ok(text.includes('调用须为空参数'))
    assert.ok(text.includes('已撤销未登记的豁免：future_reader'))
    assert.ok(text.includes('写工具、shell 与流程自身的状态工具不能靠这里豁免'))
    const area = nodeByTag(tree, 'textarea')
    assert.ok(area, '必须有输入框')
    assert.equal(area.props.value, 'unlag_refresh')
  })
  await check('保存豁免名单提交 setToolAllowlist 并去掉空行', async () => {
    const area = nodeByTag(tree, 'textarea')
    await act(async () => {
      area.props.onChange({ target: { value: '\n\n  unlag_refresh  ' } })
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    await click(buttonByText(renderer.toJSON(), '保存豁免名单'))
    await settle()
    const call = state.posted.find((item) => item.action === 'setToolAllowlist')
    assert.ok(call, '必须提交 setToolAllowlist')
    assert.deepEqual(call.payload.tools, ['unlag_refresh'])
  })
}

{
  // G67：本流程被默认拒绝拦下过的工具必须主动列出来。用户看不到「有东西被拦过」，
  // Agent 就只能一遍遍重试，或者在报告里记一条未覆盖。
  state.posted = []
  state.view = baseView('S2', {
    toolAllowlist: [],
    toolDenials: [
      { name: 'unlag_refresh', stage: 'S2', count: 3, eligible: true, allowlisted: false, reason: '刷新入口只读' },
      { name: 'future_reader', stage: 'S2', count: 1, eligible: false, allowlisted: false },
    ],
    toolAllowRequests: [{ name: 'unlag_refresh', reason: '刷新入口只读', stage: 'S2', at: '2026-12-03T00:01:00.000Z', by: 'agent' }],
  })
  const renderer = await render(FlowDetail, {})
  await openSettings(renderer)
  const tree = await switchGroup(renderer, '只读豁免')
  const text = flat(tree)
  await check('G67 只读豁免面板列出被默认拒绝的工具与次数', () => {
    assert.ok(text.includes('本流程被默认拒绝拦下过 2 个工具'), '要说出有几个工具被拦过')
    assert.ok(text.includes('unlag_refresh'))
    assert.ok(text.includes('future_reader'))
    assert.ok(text.includes('不可豁免'))
    assert.ok(text.includes('被拦 3 次'))
    assert.ok(text.includes('待决定'))
    assert.ok(text.includes('Agent 的理由：刷新入口只读'), 'Agent 的表态要摆在用户面前')
  })
  await check('G67 待决定的刷新入口显示放行按钮，未知工具不可放行', () => {
    const labels = buttons(tree).map((node) => flat(node))
    assert.equal(labels.filter((label) => label === '放行').length, 1)
  })
  await check('G67 点「放行」提交 decideToolAllowlist，带上工具名与 allow', async () => {
    await click(buttonByText(renderer.toJSON(), '放行'))
    await settle()
    const call = state.posted.find((item) => item.action === 'decideToolAllowlist')
    assert.ok(call, '必须提交 decideToolAllowlist')
    assert.deepEqual(call.payload, { name: 'unlag_refresh', choice: 'allow' })
  })
}

for (const choice of ['allow', 'deny']) {
  const allowlisted = choice === 'allow'
  state.view = baseView('S2', {
    toolAllowlist: allowlisted ? ['unlag_refresh'] : [],
    toolDenials: [{
      name: 'unlag_refresh', stage: 'S2', count: 1, eligible: true, allowlisted,
      decision: choice, decisionReason: allowlisted ? null : '本轮不需要刷新',
    }],
  })
  const renderer = await render(FlowDetail, {})
  await openSettings(renderer)
  const tree = await switchGroup(renderer, '只读豁免')
  await check('G67 刷新入口显示用户决定：' + choice, () => {
    const text = flat(tree)
    assert.ok(text.includes(allowlisted ? '已放行' : '已维持拒绝'))
    if (!allowlisted) assert.ok(text.includes('上次的决定理由：本轮不需要刷新'))
    const labels = buttons(tree).map((node) => flat(node))
    assert.equal(labels.includes('放行'), false)
    assert.equal(labels.includes('维持拒绝'), false)
  })
}


// ---------------------------------------------------------------------------
// 8.5 D4：scope 外的评审发现要给出「得回 S1」的指引
// ---------------------------------------------------------------------------

{
  state.view = baseView('S3', {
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
  state.view = baseView('S3', {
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
  state.view = baseView('S3', {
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
  state.posted = []
  await click(back)
  await check('D4 点回 S1 只是二次确认，不会立刻退回', () => {
    assert.equal(state.posted.length, 0, '一按就退回等于把已批准的 scope 一键清空')
    const text = flat(renderer.toJSON())
    assert.ok(text.includes('确认退回需求分析'), '要点第二次才真的退回：' + text)
    assert.ok(text.includes('清空已批准的 scope 和对齐确认'), '确认文案必须念出后果：' + text)
  })
  await click(buttonByText(renderer.toJSON(), '确认退回需求分析'))
  await check('D4 确认后发出 gate/back 且 to=S1', () => {
    assert.equal(state.posted.length, 1, '只能提交一次')
    assert.equal(state.posted[0].action, 'gate')
    assert.equal(state.posted[0].payload.decision, 'back')
    assert.equal(state.posted[0].payload.to, 'S1')
  })
}

{
  state.view = baseView('S3', {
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
  state.posted = []
  state.view = baseView('S2', { waiting: true, waitingKind: 'gate' })
  const renderer = await render(FlowDetail, {})
  await check('门禁面板底部有「放弃这次流程」入口', () => {
    assert.ok(flat(renderer.toJSON()).includes('放弃这次流程'))
  })
  await click(buttonByText(renderer.toJSON(), '放弃这次流程'))
  await check('点一次只是二次确认，不会立刻放弃', () => {
    assert.equal(state.posted.length, 0, '一按就发 cancel 请求等于没有防手滑')
    const text = flat(renderer.toJSON())
    assert.ok(text.includes('确认放弃'))
    assert.ok(text.includes('都会作废'))
  })
  await click(buttonByText(renderer.toJSON(), '再想想'))
  await check('「再想想」收起确认，同样不发请求', () => {
    assert.equal(state.posted.length, 0)
    assert.ok(flat(renderer.toJSON()).includes('放弃这次流程'))
  })
  await click(buttonByText(renderer.toJSON(), '放弃这次流程'))
  await click(buttonByText(renderer.toJSON(), '确认放弃'))
  await check('确认放弃发出 cancel 动作并带上原因', () => {
    assert.equal(state.posted.length, 1, '只能提交一次')
    assert.equal(state.posted[0].action, 'cancel')
    assert.ok(state.posted[0].payload.reason.length > 0)
  })
}

{
  // 没有挂起门禁时也要能放弃：用户卡在 S1 想换个需求是常见情形。
  state.view = baseView('S1', { waiting: false })
  const renderer = await render(FlowDetail, {})
  await check('没有挂起门禁时也能放弃流程', () => {
    assert.ok(flat(renderer.toJSON()).includes('放弃这次流程'))
  })
}

{
  state.view = baseView('S2', {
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
  state.view = baseView('S4', { finished: true })
  const renderer = await render(FlowDetail, {})
  const text = flat(renderer.toJSON())
  await check('已结束时工作台仍然能开始新流程', () => {
    assert.ok(text.includes('这次流程已结束'))
    assert.ok(text.includes('开始一次新流程'))
    assert.ok(text.includes('开始需求分析'))
  })
}

{
  state.view = baseView('S2', { finished: true, cancelled: true, cancelReason: '先不做了' })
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
  state.view = baseView('S1', {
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
  state.view = baseView('S2', {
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

await check('长评审与长测试随工作台宽度切换实际节点顺序', async () => {
  const originalObserver = globalThis.ResizeObserver
  const container = {}
  let reportWidth
  let disconnected = false
  globalThis.ResizeObserver = class {
    constructor(notify) { reportWidth = (width) => notify([{ contentRect: { width } }]) }
    observe(target) { assert.equal(target, container) }
    disconnect() { disconnected = true }
  }
  try {
    for (const stage of ['S3', 'S4']) {
      state.view = baseView(stage, { waiting: true })
      let renderer
      try {
        await act(async () => {
          renderer = TestRenderer.create(h(FlowDetail, { sessionId: 'gate-width-' + stage }), {
            createNodeMock: ({ props }) => props.className === 'fg-hub-flow' ? { closest: (selector) => selector === '.fg-hub' ? container : null } : null,
          })
          await settle()
        })
        const order = () => nodeByClass(renderer.toJSON(), 'fg-hub-flow').children
          .filter((node) => node.type === 'main' || node.type === 'aside').map((node) => node.type)
        await act(async () => reportWidth(390))
        assert.deepEqual(order(), ['aside', 'main'])
        await act(async () => reportWidth(760))
        assert.deepEqual(order(), ['main', 'aside'])
        await act(async () => reportWidth(759.5))
        assert.deepEqual(order(), ['aside', 'main'])
      } finally {
        if (renderer) await act(async () => renderer.unmount())
      }
      assert.equal(disconnected, true)
      disconnected = false
    }
  } finally {
    if (originalObserver === undefined) delete globalThis.ResizeObserver
    else globalThis.ResizeObserver = originalObserver
  }
})

{
  state.view = baseView('S3', {
    waiting: true,
    progress: { percent: 75, stageIndex: 2, label: '评审' },
    pause: { pausedAt: '2026-12-02T08:00:00Z', resumeHint: '核对评审报告' },
  })
  const renderer = await render(FlowDetail, {})
  await check('工作台暂停时，仍在等待的门禁让位给恢复提示', () => {
    const tree = renderer.toJSON()
    const text = flat(tree)
    assert.ok(text.includes('S3 评审 · 已暂停'), text)
    assert.ok(text.includes('核对评审报告'), text)
    assert.ok(!text.includes('门禁等你确认'), text)
    assert.equal(findTags(tree, 'aside').some((node) => node.props?.className === 'fg-hub-side'), false)
    assert.equal(findTags(tree, 'span').some((node) => node.props?.className === 'fg-live-dot'), false)
  })
}

{
  state.view = baseView('S4', {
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
  state.view = baseView('S1')
  const renderer = await render(FlowDetail, {})
  await check('宿主没给进度字段时进度条不出现，布局也不塌', () => {
    assert.ok(!flat(renderer.toJSON()).includes('等待 Agent 下一步'))
  })
}
// 自动放行：没人为你点过按钮的关卡，事后要能看见当时是按什么放的。
{
  state.view = baseView('S2', {})
  const renderer = await render(FlowDetail, {})
  await check('没有自动放行过任何关：门禁上不渲染这块说明', () => {
    const found = findTags(renderer.toJSON(), 'div').some((node) => node.props['aria-label'] === '这几关是系统自动放行的')
    assert.equal(found, false)
  })
}

{
  state.view = baseView('S2', {
    autoPassed: {
      S1: {
        at: '2026-11-01T07:00:00.000Z',
        round: 1,
        snapshot: 'snap-1',
        checks: ['命令清单 1 条：npm test', '冻结的文件清单 2 条'],
      },
    },
  })
  const renderer = await render(FlowDetail, {})
  await check('自动放行过的关：门禁上要念出当时按什么放的', () => {
    const note = findTags(renderer.toJSON(), 'div').find((node) => node.props['aria-label'] === '这几关是系统自动放行的')
    assert.ok(note, '门禁上要渲染自动放行的关卡说明')
    const text = flat(note)
    assert.ok(text.includes('没有人为你点过按钮'), text)
    assert.ok(text.includes('S1（第 1 轮）'), text)
    assert.ok(text.includes('命令清单 1 条：npm test'), text)
    assert.ok(text.includes('切成「每步确认」'), text)
  })
}

// FG-01B：零验收项的豁免理由要出现在批准前与结项账本上，
// 否则 S4 那个「共 0 条」没人能解释，用户只能猜是漏了还是故意。
{
  state.posted = []
  state.view = baseView('S1', {
    doc: {
      html: '<html><body>对齐确认</body></html>',
      pending: true,
      pendingScope: {
        files_expected_to_change: ['docs/usage.md'],
        commands: [],
        features: [],
        out_of_scope_explicitly: ['本次不设验收项：只改文档'],
        acceptance_criteria: [],
      },
      droppedScopeEntries: [],
      pendingScopeRisks: [],
      pendingScopeBlockers: [],
    },
    noAcceptance: { state: 'declared', entry: '本次不设验收项：只改文档', index: 0, reason: '只改文档' },
  })
  const renderer = await render(FlowDetail, {})
  await check('零验收项的流程在待冻结卡上写明理由，而不是整块消失', () => {
    const text = flat(renderer.toJSON())
    assert.ok(text.includes('本次不设验收项'), text)
    assert.ok(text.includes('理由：只改文档'), text)
    assert.ok(text.includes('S4 不会产出任何验收证据，结项时账本是 0 条。'), text)
  })
}

{
  // 只写标题：待冻结卡上要同时出现阻塞项与「标题不是理由」，
  // 而且零验收的阻塞项没有 AC 号，徽标要用「验收方案」兜底。
  state.view = baseView('S1', {
    doc: {
      html: '<html><body>对齐确认</body></html>',
      pending: true,
      pendingScope: {
        files_expected_to_change: ['docs/usage.md'],
        commands: [],
        features: [],
        out_of_scope_explicitly: ['本次不设验收项：'],
        acceptance_criteria: [],
      },
      droppedScopeEntries: [],
      pendingScopeRisks: [],
      pendingScopeBlockers: [{
        code: 'no-ac-without-reason',
        state: 'blank',
        fields: ['out_of_scope_explicitly[0]'],
        acs: [],
        message: '这份 scope 一条验收标准都没有，声明「不设验收项」的那一条只写了标题、没写理由（out_of_scope_explicitly[0]：本次不设验收项：）：标题本身不是理由。',
      }],
    },
    noAcceptance: { state: 'blank', entry: '本次不设验收项：', index: 0, reason: '' },
  })
  const renderer = await render(FlowDetail, {})
  await check('只写标题的豁免声明在待冻结卡上被当成缺口，不显示成「已写理由」', () => {
    const text = flat(renderer.toJSON())
    assert.ok(text.includes('验收方案阻塞项（批准前必须补齐）'), text)
    assert.ok(text.includes('验收方案'), '零验收阻塞项没有 AC 号时用「验收方案」兜底：' + text)
    assert.ok(text.includes('只写了标题、没写理由'), text)
    // 空白分支的文案里本来就有「没写理由：…」，所以只能查「有没有以理由：开头的一行」。
    assert.equal(/^\s*理由：/mu.test(text), false, '标题不是理由，不能渲染成「理由：」开头的一行')
  })
}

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
