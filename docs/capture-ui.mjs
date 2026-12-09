/**
 * Verify plugin components with file: fixtures; this does not verify deployed DSH.
 * Node 22+ and existing React dev dependencies are required. Connect Chrome CDP
 * with file access enabled, then run: node docs/capture-ui.mjs [--verify-only] [--questions-only]
 * FLOWGATE_CDP overrides http://127.0.0.1:9229. The workspace, rules, gate
 * mode, acceptance and closure images are written only during capture mode.
 * A dedicated tab is created and closed without navigating existing tabs. Browsers
 * that cannot create a tab through PUT /json/new are rejected: navigating an existing
 * page would discard unsaved user input even if its URL were restored afterwards.
 * DSH desktop (Electron) is one of them, so point FLOWGATE_CDP at a Chromium browser
 * instead; scripts/run-ui.mjs does exactly that, starting one when 9229 is free.
 */
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const cdpAddress = process.env.FLOWGATE_CDP || 'http://127.0.0.1:9229'
const endpoint = cdpAddress.endsWith('/') ? cdpAddress.slice(0, -1) : cdpAddress
const verifyOnly = process.argv.includes('--verify-only')
const questionsOnly = process.argv.includes('--questions-only')
const questionStages = ['S1', 'decision-multi', 'quick-answer']
const json = async (path, options) => {
  const response = await fetch(endpoint + path, { ...options, signal: AbortSignal.timeout(10000) })
  if (!response.ok) throw Error('CDP HTTP ' + response.status + ': ' + path)
  return response.json()
}
const originalPages = (await json('/json/list')).filter(page => page.type === 'page')
// Never navigate an existing target: restoring its URL cannot restore unsaved state.
const target = await json('/json/new?about:blank', { method: 'PUT' }).catch(error => {
  throw Error('CDP 无法新建专用标签；为保护现有页面，截图已取消：' + error.message)
})
let ws = null, nextId = 0, currentCase = null
const pending = new Map(), events = new Map(), errors = [], cases = [], layoutIssues = [], checks = [], screenshots = []
const onMessage = event => {
  const msg = JSON.parse(event.data)
  if (msg.id) {
    const item = pending.get(msg.id)
    if (!item) return
    pending.delete(msg.id); clearTimeout(item.timer)
    msg.error ? item.reject(Error(JSON.stringify(msg.error))) : item.resolve(msg.result)
  } else {
    events.get(msg.method)?.()
    if (msg.method === 'Runtime.exceptionThrown') errors.push({ case: currentCase, error: msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text })
  }
}
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++nextId
  const timer = setTimeout(() => { pending.delete(id); reject(Error('CDP timed out: ' + method)) }, 15000)
  pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params }))
})
const evaluate = async expression => {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
  return result.result.value
}
const ready = condition => evaluate('new Promise((resolve,reject)=>{let n=0;function check(){if(' + condition + ')requestAnimationFrame(()=>requestAnimationFrame(resolve));else if(n++<240)requestAnimationFrame(check);else reject(Error("Preview not ready: "+' + JSON.stringify(condition) + '))}check()})')
const button = (label, scope = 'document') => '[...' + scope + '.querySelectorAll("button")].find(b=>b.textContent.trim()===' + JSON.stringify(label) + ')'
const click = async (label, scope) => evaluate('(()=>{const b=' + button(label, scope) + ';if(!b||b.disabled)throw Error("Button unavailable: "+' + JSON.stringify(label) + ');b.click()})()')
const focus = async selector => evaluate('(()=>{const el=document.querySelector(' + JSON.stringify(selector) + ');if(!el)throw Error("Focus target missing");el.focus();if(document.activeElement!==el)throw Error("Focus failed")})()')
const key = async (name, modifiers = 0) => {
  const code = { Enter: 13, Tab: 9, Escape: 27, ' ': 32 }[name]
  const params = { key: name, code: name === ' ' ? 'Space' : name, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, modifiers }
  const text = !modifiers && (name === 'Enter' || name === ' ') ? (name === 'Enter' ? String.fromCharCode(13) : ' ') : undefined
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...params, ...(text ? { text, unmodifiedText: text } : {}) })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...params })
}
const check = (name, pass, detail) => {
  checks.push({ case: currentCase, name, pass, ...(detail === undefined ? {} : { detail }) })
  if (!pass) layoutIssues.push({ ...currentCase, issue: name, detail })
}
const navigate = async (stage, state, theme) => {
  const url = new URL('./ui-preview.html', import.meta.url)
  url.searchParams.set('stage', stage); url.searchParams.set('theme', theme)
  if (state) url.searchParams.set('state', state)
  const loaded = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { events.delete('Page.loadEventFired'); reject(Error('Page load timed out')) }, 10000)
    events.set('Page.loadEventFired', () => { clearTimeout(timer); events.delete('Page.loadEventFired'); resolve() })
  })
  await send('Page.navigate', { url: url.href }); await loaded
  await ready('document.querySelector(".fg-root,.fg-hint") && !document.body.textContent.includes("正在连接宿主端")')
}
const inspectLayout = async phase => {
  const info = await evaluate('(()=>({overflow:[...document.querySelectorAll(".fg-root,.fg-content,.fg-head,.fg-card,.fg-opt,.fg-hint,.fg-hub-ws,.fg-stage-list,.fg-gate,.fg-workspace-overview,.fg-workspace-primary,.fg-workspace-card,.fg-pagination,.fg-modal,.fg-workspace-rule-row,.fg-workspace-rule-body,.fg-workspace-rule-footer,.fg-requirement,.fg-disclosure,.fg-disclosure-body")].filter(el=>el.getClientRects().length&&el.scrollWidth>el.clientWidth+2).map(el=>({class:el.className,width:el.clientWidth,scroll:el.scrollWidth})),background:getComputedStyle(document.querySelector(".fg-root,.fg-hint")).backgroundColor}))()')
  cases.push({ ...currentCase, phase, ...info })
}
const inspectDetailGeometry = async (phase = 'initial') => {
  const info = await evaluate(`(() => {
    const flow = document.querySelector('.fg-hub-flow');
    const bounds = el => {
      if (!el?.getClientRects().length) return null;
      const { left, right, top, bottom } = el.getBoundingClientRect();
      return { left, right, top, bottom };
    };
    const measure = selector => bounds(flow.querySelector(selector));
    return {
      containerWidth: flow.closest('.fg-root').getBoundingClientRect().width,
      frame: bounds(flow), toolbar: measure(':scope > .fg-toolbar'),
      progress: measure(':scope > .fg-progress'), banner: measure(':scope > .fg-banner'),
      nav: measure(':scope > .fg-nav'), main: measure(':scope > .fg-main'),
      side: measure(':scope > .fg-hub-side'), gate: measure('.fg-gate'), settings: measure('.fg-settings'),
      readOnly: !!flow.querySelector('.fg-hub-side[aria-label="历史说明"]'),
      stages: [...flow.querySelectorAll('.fg-stage-list > .fg-stage')].map(bounds),
    };
  })()`)
  const { containerWidth, frame, toolbar, progress, banner, nav, main, side, gate, settings, stages } = info
  const close = (a, b) => Math.abs(a - b) <= 2
  const above = (a, b) => a.bottom <= b.top + 2
  const before = (a, b) => a.right <= b.left + 2
  const inside = (el, box) => el.left >= box.left - 2 && el.right <= box.right + 2
  const fullWidth = (el, box) => close(el.left, box.left) && close(el.right, box.right)
  const { stage } = currentCase
  const actionsFirst = info.readOnly || stage === 'S3' || stage === 'S4'
  const rail = side && side.bottom - side.top > 2 ? side : null
  const valid = toolbar && nav && main && stages.length === 4 && stages.every(el => el && inside(el, nav))
  const columns = !valid ? false : containerWidth >= 1100
    ? before(nav, main) && close(nav.top, main.top) && (!rail || (before(main, rail) && close(main.top, rail.top))) &&
      stages.slice(1).every((el, index) => above(stages[index], el) && fullWidth(el, stages[0]))
    : fullWidth(nav, frame) && above(nav, main) &&
      stages.slice(1).every((el, index) => before(stages[index], el) && close(el.top, stages[0].top)) &&
      (containerWidth >= 760
        ? !rail || (before(main, rail) && close(main.top, rail.top))
        : fullWidth(main, frame) && (!rail || (fullWidth(rail, frame) && (actionsFirst ? above(nav, rail) && above(rail, main) : above(main, rail)))))
  check('detail columns and stage order at ' + phase, columns && (stage === 'paused' || !!rail) &&
    [nav, main, rail].filter(Boolean).every(el => inside(el, frame)), info)
  const controls = [toolbar, progress, banner].filter(Boolean)
  check('detail header rows clear the columns at ' + phase, valid &&
    controls.slice(1).every((el, index) => above(controls[index], el)) &&
    controls.every(el => inside(el, frame) && above(el, nav) && above(el, main)), info)
  if (gate && settings) check('settings are reachable below the gate in the same column at ' + phase,
    !!rail && inside(gate, rail) && inside(settings, rail) && above(gate, settings), info)
}
const inspectDetailScroll = async () => {
  const info = await evaluate(`(() => {
    const host = document.querySelector('.fg-hub > .fg-main');
    const main = document.querySelector('.fg-hub-flow > .fg-main');
    const target = main.querySelector('.fg-content').lastElementChild;
    const action = document.querySelector('.fg-hub-flow .fg-gate button:not([disabled])');
    const original = host.scrollTop;
    const clip = host.getBoundingClientRect();
    const inView = el => {
      const { top, bottom } = el.getBoundingClientRect();
      return top >= clip.top - 2 && bottom <= clip.bottom + 2;
    };
    host.scrollTop = 0;
    const targetAtStart = target.getBoundingClientRect().bottom;
    target.scrollIntoView({ block: 'end', behavior: 'instant' });
    const content = { scrolled: host.scrollTop, detailScroll: main.scrollTop,
      targetAtStart, targetAtEnd: target.getBoundingClientRect().bottom, clipTop: clip.top, clipBottom: clip.bottom };
    action?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    const actionVisible = !!action && inView(action);
    host.scrollTop = original;
    return { content, actionVisible };
  })()`)
  const { scrolled, detailScroll, targetAtStart, targetAtEnd, clipTop, clipBottom } = info.content
  check('long detail scrolls to the final content via the workbench', targetAtStart > clipBottom + 2 &&
    scrolled > 0 && detailScroll === 0 && targetAtEnd <= clipBottom + 2 && targetAtEnd > clipTop, info.content)
  check('the same scroll area can reveal a gate action', info.actionVisible, info)
}
const inspectGateFirst = async stage => {
  const label = stage === 'S3' ? '通过评审，进入测试' : '结束流程'
  const primary = button(label, 'document.querySelector(".fg-hub-side")')
  const ordered = sideFirst => '(()=>{const gate=document.querySelector(".fg-hub-side"), main=document.querySelector(".fg-hub-flow > .fg-main");return gate&&main&&Boolean(gate.compareDocumentPosition(main)&Node.DOCUMENT_POSITION_FOLLOWING)===' + sideFirst + '})()'
  await ready(primary + ' && !(' + primary + ').disabled')
  const info = await evaluate(`(() => {
    const pane = document.querySelector('.fg-hub > .fg-main');
    const materials = document.querySelector('.fg-hub-flow > .fg-main');
    pane.scrollTop = 0;
    const action = (${primary}).getBoundingClientRect();
    const clip = pane.getBoundingClientRect();
    return { action: action.toJSON(), clip: clip.toJSON(), materialHeight: materials.getBoundingClientRect().height };
  })()`)
  check('long report leaves its primary gate action visible in the first screen', info.action.top >= info.clip.top - 2 && info.action.bottom <= info.clip.bottom + 2 && info.materialHeight > info.clip.height, info)
  await focus('.fg-hub-flow > .fg-toolbar button:last-child')
  let focusArea = ''
  for (let step = 0; step < 30; step += 1) {
    await key('Tab')
    focusArea = await evaluate('(() => { const el=document.activeElement; return el===(' + primary + ') ? "primary" : el?.closest(".fg-hub-flow > .fg-main") ? "materials" : "" })()')
    if (focusArea) break
  }
  check('Tab reaches the primary action before report controls without a write', focusArea === 'primary' && await evaluate('window.fixtureActions.length === 0'), focusArea)
  await evaluate('window.originalGate = document.querySelector(".fg-gate")')
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 844, deviceScaleFactor: 1, mobile: false })
  await ready(ordered(false))
  await inspectDetailGeometry('resized wide')
  await evaluate('document.querySelector("#app").style.width = "390px"')
  await ready(ordered(true))
  await inspectDetailGeometry('narrow panel within a wide window')
  check('resizing moves the existing gate without remounting it', await evaluate('window.originalGate === document.querySelector(".fg-gate")'))
}
const inspectTheme = async (selector, phase = 'initial') => {
  const info = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el?.getClientRects().length) return null;
    // Let Chromium resolve and alpha-composite its computed colors, including color-mix().
    const canvas = document.createElement('canvas');
    canvas.width = 2; canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const layers = [];
    for (let layer = el; layer; layer = layer.parentElement) layers.unshift(getComputedStyle(layer).backgroundColor);
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 2, 1);
    for (const color of layers) { ctx.fillStyle = color; ctx.fillRect(0, 0, 2, 1); }
    const foreground = getComputedStyle(el).color;
    ctx.fillStyle = foreground; ctx.fillRect(1, 0, 1, 1);
    const luminance = rgb => rgb.map(x => x / 255).map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
      .reduce((total, x, i) => total + x * [0.2126, 0.7152, 0.0722][i], 0);
    const pixels = [...ctx.getImageData(0, 0, 2, 1).data];
    const bg = luminance(pixels.slice(0, 3)), fg = luminance(pixels.slice(4, 7));
    return { bg, fg, contrast: (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05), foreground, layers };
  })()`)
  check('theme surfaces and text are readable at ' + phase,
    !!info && info.contrast >= 4.5 && (currentCase.theme === 'dark' ? info.bg < info.fg : info.bg > info.fg), info)
}
const inspectWorkspace = async state => {
  const info = await evaluate('(()=>{const primary=document.querySelector(".fg-workspace-primary"),overview=document.querySelector(".fg-workspace-overview"),history=document.querySelector(".fg-flow-history"),rules=document.querySelector(".fg-workspace-tools"),form=primary?.querySelector(".fg-start-section"),current=primary?.querySelector(".fg-current-flow");return {formTag:form?.tagName,current:!!current,forms:document.querySelectorAll(".fg-start-section").length,historyClosed:!history?.open,historyAfterOverview:!!(overview.compareDocumentPosition(history)&Node.DOCUMENT_POSITION_FOLLOWING),rulesAside:rules?.tagName==="ASIDE",primaryBeforeRules:!!(primary.compareDocumentPosition(rules)&Node.DOCUMENT_POSITION_FOLLOWING),primaryVisible:(form||current)?.getBoundingClientRect().top<innerHeight,firstPageHasCurrent:[...document.querySelectorAll(".fg-flow-row")].some(row=>row.textContent.includes("会话过期检测与重新认证提示"))}})()')
  check('primary entry matches workspace state', state === 'active' ? info.current && info.forms === 0 : info.formTag === 'SECTION' && info.forms === 1, info)
  check('history starts collapsed after overview; rules follow primary in aside', info.historyClosed && info.historyAfterOverview && info.rulesAside && info.primaryBeforeRules && info.primaryVisible, info)
  if (state === 'active') check('current flow is available independently of first history page', !info.firstPageHasCurrent && info.current)
  const geometry = await evaluate(`(() => {
    const bounds = selector => {
      const { top, bottom, left, right } = document.querySelector(selector).getBoundingClientRect();
      return { top, bottom, left, right };
    };
    return { primary: bounds('.fg-workspace-primary'), rules: bounds('.fg-workspace-tools'),
      overview: bounds('.fg-workspace-overview'), history: bounds('.fg-flow-history') };
  })()`)
  const { primary, rules, overview, history } = geometry
  const close = (a, b) => Math.abs(a - b) <= 2
  const sameEdges = (a, b) => close(a.left, b.left) && close(a.right, b.right)
  const alignedCards = currentCase.width >= 900
    ? close(primary.top, rules.top) && close(primary.left, overview.left) &&
      primary.right <= rules.left + 2 && close(rules.right, overview.right)
    : primary.bottom <= rules.top + 2 && sameEdges(primary, overview) && sameEdges(rules, overview)
  check('workspace primary and rules align above history', alignedCards && sameEdges(history, overview) &&
    overview.bottom <= history.top + 2, geometry)
  await inspectTheme('.fg-workspace-primary .fg-section-head h2', 'workspace primary')
}
const historyAndKeyboard = async state => {
  await focus('.fg-flow-history > summary'); await key('Enter')
  await ready('document.querySelector(".fg-flow-history").open')
  check('Enter expands history', true)
  await inspectLayout('history expanded')
  const reachability = await evaluate('(()=>{const main=document.querySelector(".fg-hub > .fg-main"),list=document.querySelector(".fg-flow-history .fg-flow-list"),pagination=document.querySelector(".fg-pagination");pagination.scrollIntoView({block:"end"});const p=pagination.getBoundingClientRect(),m=main.getBoundingClientRect();return {width:document.querySelector(".fg-root").clientWidth,overflow:getComputedStyle(main).overflowY,listOverflow:getComputedStyle(list).overflowY,top:p.top,bottom:p.bottom,mainTop:m.top,mainBottom:m.bottom}})()')
  check('history pagination is reachable through the workspace scroll area', reachability.overflow === 'auto' && reachability.top >= reachability.mainTop - 1 && reachability.bottom <= reachability.mainBottom + 1 && (reachability.width > 480 || reachability.listOverflow === 'visible'), reachability)
  for (const [label, page, rows] of [['下一页', 2, 10], ['下一页', 3, 3], ['上一页', 2, 10], ['上一页', 1, 10]]) {
    await evaluate('(' + button(label, 'document.querySelector(".fg-pagination")') + ').focus()')
    await key('Enter')
    await ready('document.querySelector(".fg-pagination").textContent.includes("第 ' + page + ' / 3 页") && document.querySelectorAll(".fg-flow-row").length===' + rows)
    check('keyboard history page ' + page + ' has ' + rows + ' rows', true)
    if (state === 'active') check('continue entry survives history page ' + page, await evaluate('!!document.querySelector(".fg-current-flow") && !document.querySelector(".fg-start-section")'))
  }
  await focus('.fg-flow-history > summary'); await key(' ')
  await ready('!document.querySelector(".fg-flow-history").open')
  check('Space collapses history', true)
}
const openAndInspectDetail = async state => {
  if (state === 'active') {
    await focus('.fg-current-flow button'); await key('Enter')
  } else {
    await focus('.fg-flow-history > summary'); await key('Enter')
    await focus('.fg-flow-row-main'); await key('Enter')
  }
  await ready('document.querySelector(".fg-hub-flow .fg-nav")')
  if (state !== 'active') {
    const details = await evaluate(`window.fixtureRequests.map(r => new URL(r.route, location.href)).filter(url => url.pathname.endsWith('/state') && url.searchParams.has('flowId')).map(url => Object.fromEntries(url.searchParams))`)
    const workspaceId = await evaluate('window.fixtureState().workspaceId')
    check('Hub history requests use the selected workspace ID', details.length > 0 && details.every(query => query.workspaceId === workspaceId && !('cwd' in query)), details)
  }
  const info = await evaluate('(()=>{const flow=document.querySelector(".fg-hub-flow"),detail=flow.closest("section"),history=document.querySelector(".fg-flow-history");return {historyAfterDetail:!!(detail.compareDocumentPosition(history)&Node.DOCUMENT_POSITION_FOLLOWING),detailForms:flow.querySelectorAll(".fg-start-section").length,allForms:document.querySelectorAll(".fg-start-section").length,historyStatus:history.querySelector(".fg-flow-row")?.textContent,readOnly:flow.querySelector(".fg-hub-side")?.textContent.includes("历史记录") && !flow.querySelector(".fg-gate")}})()')
  check('detail precedes history and has no restart form', info.historyAfterDetail && info.detailForms === 0 && info.allForms === (state === 'active' ? 0 : 1), { historyAfterDetail: info.historyAfterDetail, detailForms: info.detailForms, allForms: info.allForms })
  if (state === 'finished' || state === 'cancelled') check('ended flow status stays visible in history with the read-only detail open', info.readOnly && info.historyStatus?.includes(state === 'cancelled' ? '已放弃' : '已结束'))
  await inspectLayout('detail opened')
  if (state === 'active' || state === 'finished') {
    await inspectDetailGeometry(state + ' workspace detail')
    await inspectTheme('.fg-hub-flow .fg-flow-requirement > h2', state + ' workspace detail')
  }
  await click('收起')
  await ready('!document.querySelector(".fg-hub-flow")')
}
const fill = async (selector, text) => {
  await focus(selector)
  await evaluate('document.querySelector(' + JSON.stringify(selector) + ').select()')
  await send('Input.insertText', { text })
}
const saveScreenshot = async name => {
  if (verifyOnly || currentCase.width !== 1280 || currentCase.theme !== 'light') return
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, clip: { x: 0, y: 0, width: currentCase.width, height: { home: 425, 'quick-panel': 248, 'quick-answer': 420 }[name] ?? 1000, scale: 1 } })
  const dest = new URL('./images/' + name + '.png', import.meta.url)
  await writeFile(dest, Buffer.from(shot.data, 'base64')); screenshots.push(fileURLToPath(dest))
}
const startWithKeyboard = async theme => {
  const raw = '.fg-start-section textarea[aria-label="需求原文"]'
  const form = '.fg-start-section'
  const brief = '新需求：超过 30 分钟返回 401，保留 C:/Projects/atlas-console。'
  await fill(raw, brief)
  // 只填需求原文：输入期间不生成标题、预览或重新生成按钮，也不发整理请求。
  check('start form asks only for the requirement and prepares nothing while typing', await evaluate('(function(){const form=document.querySelector(' + JSON.stringify(form) + ');return form.textContent.includes("需求描述") && form.querySelectorAll("textarea").length===1 && form.querySelectorAll("input").length===0 && !form.textContent.includes("标题与整理稿") && !form.textContent.includes("重新生成") && window.fixtureRequests.every(r=>!r.route.includes("/hub/prepare"))})()'))
  await inspectLayout('requirement filled')
  await evaluate('document.activeElement?.blur()')
  await saveScreenshot('workspace')
  // 慢响应：点击后用工作区 ID 与原文请求标题。
  await evaluate('window.fixturePrepare.delay=1500')
  if (theme === 'light') {
    await focus(raw); await key('Enter', 2)
  } else {
    await evaluate('(' + button('开始需求分析') + ').focus()'); await key('Enter')
  }
  await ready('window.fixtureActions.some(a=>a.action==="start") && document.querySelector(".fg-current-flow")')
  const actions = await evaluate('window.fixtureActions.filter(a=>a.action==="start")')
  const prepared = await evaluate('window.fixtureRequests.filter(r=>r.route.includes("/hub/prepare"))')
  const workspaceId = await evaluate('window.fixtureState().workspaceId')
  check('clicking start prepares once for the selected workspace with the raw requirement', prepared.length === 1 && prepared[0].body.workspaceId === workspaceId && prepared[0].body.brief === brief && !('path' in prepared[0].body), prepared.length)
  // 启动请求只带标题、档位与原文。
  check(theme === 'light' ? 'Ctrl+Enter starts once with the original requirement' : 'Enter starts once with the original requirement', actions.length === 1 && actions[0].payload.brief === brief && actions[0].payload.title.startsWith('新需求') && !('summary' in actions[0].payload))
  check('start form shows no preparation status copy', await evaluate('!document.body.textContent.includes("自动生成暂不可用") && !document.body.textContent.includes("本地整理") && !document.body.textContent.includes("重新生成标题与整理稿")'))
  check('current flow shows the original requirement', await evaluate('document.querySelector(".fg-current-flow .fg-requirement-text")?.textContent===' + JSON.stringify(brief)))
  await evaluate('window.fixturePrepare.delay=80')
}
const inspectRules = async () => {
  const modal = 'document.querySelector("[role=dialog]")'
  const stageLabels = ['S1 · 需求分析', 'S2 · 开发规则', 'S3 · 评审角度', 'S4 · 测试方向']
  const before = await evaluate('JSON.stringify(window.fixtureState().workspaceStages)')
  await click('编辑规则'); await ready('document.querySelector("[role=dialog]")')
  check('all four stages are editable without a session', await evaluate(modal + '.querySelectorAll("nav[aria-label=工作区规则分组] button").length===4'))
  const initialChecked = await evaluate(modal + '.querySelector(".fg-workspace-rule-row input").checked')
  await evaluate(modal + '.querySelector(".fg-workspace-rule-row input").click()')
  await key('Escape'); await ready('!document.querySelector("[role=dialog]")')
  check('Escape discards edits without writing', await evaluate('JSON.stringify(window.fixtureState().workspaceStages)===' + JSON.stringify(before) + ' && !window.fixtureRequests.some(r=>r.route.includes("/hub/rules")&&r.body.stages)'))
  check('Escape returns focus to edit trigger', await evaluate('document.activeElement.textContent.trim()==="编辑规则"'))
  await click('编辑规则'); await ready('document.querySelector("[role=dialog]")')
  await evaluate(modal + '.querySelector("button").focus()'); await key('Tab', 8)
  check('Shift+Tab stays within dialog', await evaluate(modal + '.contains(document.activeElement)'))
  await key('Tab')
  check('Tab wraps to dialog first button', await evaluate('document.activeElement===' + modal + '.querySelector("button")'))
  check('cancelled stage draft was reset', await evaluate(modal + '.querySelector(".fg-workspace-rule-row input").checked===' + initialChecked))
  await evaluate(modal + '.querySelector(".fg-workspace-rule-row input").click()')
  await click(stageLabels[1], modal)
  check('default, edited builtin and custom origins are distinct', await evaluate('["内置","已自定义内置","新增自定义"].every(label=>[...' + modal + '.querySelectorAll(".fg-badge")].some(b=>b.textContent===label))'))
  const original = modal + '.querySelector("button[aria-label^=恢复内置规则]").closest(".fg-workspace-rule-item").querySelector("details")'
  await evaluate('(' + original + ').querySelector("summary").focus()'); await key('Enter')
  check('builtin original expands for comparison', await evaluate('(' + original + ').open'))
  const disclosure = await evaluate('(()=>{const el=(' + original + '),head=el.querySelector("summary"),body=el.querySelector(".fg-disclosure-body"),h=head.getBoundingClientRect(),b=body.getBoundingClientRect(),r=el.getBoundingClientRect();return {height:h.height,display:getComputedStyle(head).display,outline:getComputedStyle(head).outlineStyle,focus:document.activeElement===head,padding:parseFloat(getComputedStyle(body).paddingLeft),bodyInside:b.left>=r.left&&b.right<=r.right,title:body.querySelector("strong")?.textContent,content:body.textContent,points:body.querySelectorAll("li").length,compact:h.width<r.width,border:getComputedStyle(el).borderTopWidth,rail:getComputedStyle(body).borderLeftWidth,background:getComputedStyle(head).backgroundColor,overflow:el.scrollWidth>el.clientWidth+2}})()')
  check('builtin disclosure has a compact keyboard trigger and unboxed inset content', disclosure.height >= 32 && disclosure.display === 'flex' && disclosure.focus && disclosure.outline === 'solid' && disclosure.padding >= 10 && disclosure.bodyInside && disclosure.compact && disclosure.border === '0px' && disclosure.rail === '1px' && disclosure.background === 'rgba(0, 0, 0, 0)' && disclosure.points > 0 && !disclosure.overflow, disclosure)
  await key(' '); await ready('!(' + original + ').open')
  check('Space collapses builtin original without changing its content', await evaluate('(' + original + ').querySelector(".fg-disclosure-body").textContent===' + JSON.stringify(disclosure.content)))
  await key('Enter'); await ready('(' + original + ').open')
  await evaluate('(' + original + ').scrollIntoView({block:"center"})')
  await inspectLayout('builtin original expanded')
  await saveScreenshot('rules')
  await click('恢复内置', modal)
  check('single restore removes only the builtin edit', await evaluate('!' + modal + '.textContent.includes("已自定义内置") && ' + modal + '.textContent.includes("新增自定义")'))
  await click(stageLabels[2], modal)
  await evaluate(modal + '.querySelector(".fg-workspace-rule-row input").click()')
  await click(stageLabels[3], modal)
  await click('添加规则', modal)
  await fill('[role=dialog] input[placeholder="规则名称"]', '检查会话恢复')
  await fill('[role=dialog] textarea[placeholder="检查要点，每行一条"]', '保留 30 分钟与 401\n写入仅在单独授权后执行')
  await click('加入列表', modal)
  await inspectLayout('custom test direction added')
  await click(stageLabels[0], modal)
  check('stage switching keeps unsaved selections', await evaluate(modal + '.querySelector(".fg-workspace-rule-row input").checked!==' + initialChecked))
  await click(stageLabels[1], modal)
  await click('恢复本阶段内置默认', modal)
  await evaluate('window.fixtureRuleSaveDelay=1500')
  await click('保存规则', modal)
  await ready(button('保存中…', modal) + '?.disabled')
  await evaluate('const summaries=' + modal + '.querySelectorAll("details > summary");summaries[summaries.length-1].focus()')
  await key('Tab')
  check('Tab wraps between builtin originals while save is pending', await evaluate('document.activeElement===' + modal + '.querySelector("details > summary")'))
  await key('Tab', 8)
  check('Shift+Tab stays within pending save dialog', await evaluate('(()=>{const summaries=' + modal + '.querySelectorAll("details > summary");return document.activeElement===summaries[summaries.length-1]})()'))
  await ready('!document.querySelector("[role=dialog]")')
  await evaluate('window.fixtureRuleSaveDelay=0')
  const ruleRequests = await evaluate('window.fixtureRequests.filter(r=>r.route.endsWith("/hub/rules")).map(r=>r.body)')
  const workspaceId = await evaluate('window.fixtureState().workspaceId')
  check('rules reads and writes use the selected workspace ID', ruleRequests.length > 1 && ruleRequests.every(body => body.workspaceId === workspaceId && !('path' in body)))
  const writes = ruleRequests.filter(body => 'stages' in body)
  const stages = writes[0]?.stages
  check('one save commits all stages and preserves other stage drafts on reset', writes.length === 1 && stages?.S1 !== null && stages.S2 === null && stages.S3 !== null && stages.S4.custom.some(rule => rule.name === '检查会话恢复') && !JSON.stringify(stages).includes('needsWrite'))
  check('test direction configuration grants no write permission', !!stages && !JSON.stringify(stages).includes('writeGrants'))
}
try {
  if (!target.id || !target.webSocketDebuggerUrl) throw Error('Chrome did not create a dedicated preview tab')
  ws = new WebSocket(target.webSocketDebuggerUrl)
  ws.addEventListener('message', onMessage)
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('CDP connection timed out')), 10000)
    ws.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
    ws.addEventListener('error', event => { clearTimeout(timer); reject(Error('CDP WebSocket failed: ' + event.message)) }, { once: true })
  })
  await send('Runtime.enable'); await send('Page.enable')
  // Each fixture starts at its own homepage rather than inheriting another case's navigation.
  await send('Page.addScriptToEvaluateOnNewDocument', { source: "try { localStorage.removeItem('dsh-flowgate.hub.memory.v1') } catch {}" })
  await send('Page.bringToFront')
  await send('Emulation.setFocusEmulationEnabled', { enabled: true })
  const scenarios = [
    ...['idle', 'active', 'finished', 'cancelled'].map(state => ({ stage: 'workspace', state })),
    ...['running', 'gaps', 'passed'].map(state => ({ stage: 'quick-test', state })),
    ...['home', 'rules', 'empty', 'missing', 'S1', 'S2', 'S3', 'S4', 'closed', 'doc', 'paused', 'quick', 'decision-multi', 'quick-answer'].map(stage => ({ stage }))
  ].filter(({ stage }) => !questionsOnly || questionStages.includes(stage))
  const widths = [1280, 900, 768, 390, 320, 264]
  const themes = ['light', 'dark']
  for (const width of widths) for (const theme of themes) for (const scenario of scenarios) {
    currentCase = { width, theme, ...scenario }
    try {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false })
      await navigate(scenario.stage, scenario.state, theme)
      if (['workspace', 'rules', 'missing'].includes(scenario.stage)) {
        await ready('[...document.querySelectorAll("button")].some(b=>b.textContent.includes("atlas-console"))')
        await evaluate('[...document.querySelectorAll("button")].find(b=>b.textContent.includes("atlas-console")).click()')
        if (scenario.stage === 'missing') {
          await ready('document.querySelector(".fg-workspace-primary")')
          check('missing workspace cannot start', await evaluate('!document.querySelector(".fg-start-section") && !document.querySelector(".fg-current-flow")'))
        } else {
          await ready('document.querySelector(".fg-workspace-primary .fg-start-section,.fg-workspace-primary .fg-current-flow") && document.querySelectorAll(".fg-flow-row").length===10 && ' + button('编辑规则') + ' && !' + button('编辑规则') + '.disabled')
        }
        if (scenario.stage === 'rules') {
          await inspectRules()
        }
      } else if (!['home', 'empty', 'quick', 'quick-answer', 'quick-test'].includes(scenario.stage)) {
        await ready('document.querySelector(".fg-nav")')
      }
      if (scenario.stage === 'home') await ready(button('添加目录…'))
      if (scenario.stage === 'S1') await ready('[...document.querySelectorAll(".fg-decision-opt .fg-opt-label")].some(label=>label.textContent.includes("保留当前页面并展示重新登录入口"))')
      if (scenario.stage === 'paused') await ready(button('恢复流程'))
      if (scenario.stage === 'quick') {
        await ready('document.querySelector(".fg-hint-stage") && ' + button('完成开发'))
        check('session dock shows ready development actions', await evaluate('!(' + button('完成开发') + ').disabled && !!(' + button('暂停流程') + ')'))
        await saveScreenshot('quick-panel')
      }
      if (scenario.stage === 'quick-test') {
        await ready('document.querySelector(".fg-hint-test-summary")')
        const content = await evaluate('(()=>{const dock=document.querySelector(".fg-hint");const summary=dock.querySelector(".fg-hint-content");const group=dock.querySelector(".fg-hint-test-actions");return {text:summary.innerText,details:dock.querySelector(".fg-hint-test-details").open,summary:summary.getBoundingClientRect().toJSON(),group:group.getBoundingClientRect().toJSON(),overflow:dock.scrollWidth>dock.clientWidth+2}})()')
        check('test dock summary and actions fit at current viewport', !content.overflow && !content.details && (width <= 640 ? content.group.top >= content.summary.bottom - 1 : content.group.left >= content.summary.right - 1), content)
        if (scenario.state === 'running') {
          check('running test waits for a report with nine pending criteria', content.text.includes('9 条待验证') && content.text.includes('等待测试报告') && !await evaluate(button('带缺口结束…')+' || '+button('退回开发修复')))
          await evaluate('document.querySelector(".fg-hint-test-details > summary").click()')
          check('expanded details retain command and rollback record', await evaluate('(()=>{const d=document.querySelector(".fg-hint-test-details");return d.open && d.innerText.includes("npm test") && d.innerText.includes("已退回 1 次") && d.scrollWidth<=d.clientWidth+2})()'))
        } else if (scenario.state === 'gaps') {
          await click('带缺口结束…')
          check('gap details appear before a decision is sent', await evaluate('document.querySelector(".fg-quick-panel").innerText.includes("AC-2") && !window.fixtureActions.some(entry=>entry.action==="gate")'))
        } else {
          check('passing tests offer explicit acceptance', await evaluate('Boolean('+button('确认验收并结束')+')'))
        }
      }
      if (['decision-multi', 'quick-answer'].includes(scenario.stage)) {
        const compact = scenario.stage === 'quick-answer'
        const selector = compact ? '.fg-hint-answer-opt' : '.fg-decision-opt'
        const submit = count => compact ? '提交（' + count + '）' : '提交选择（已选 ' + count + ' 项）'
        await ready('document.querySelectorAll(' + JSON.stringify(selector) + ').length === 3')
        check('multi-select requires a choice before submitting', await evaluate(button(submit(0)) + '.disabled'))
        for (const index of [1, 0]) {
          await focus(selector + ':nth-child(' + (index + 1) + ')')
          await key('Enter')
        }
        await ready('document.querySelectorAll(' + JSON.stringify(selector + '[aria-pressed=true]') + ').length === 2')
        check('selecting options has not sent an answer', await evaluate('window.fixtureActions.length === 0'))
        await evaluate('document.activeElement.blur()')
        await ready(button(submit(2)))
        if (width === 1280 && theme === 'light') {
          const bounds = await evaluate('(' + button(submit(2)) + ').getBoundingClientRect().toJSON()')
          check('submit button fits the screenshot', bounds.top >= 0 && bounds.bottom <= (compact ? 420 : 1000), bounds)
        }
        await saveScreenshot(scenario.stage)
        await click(submit(2))
        await ready('window.fixtureActions.some(entry => entry.action === "answer")')
        const answers = await evaluate('window.fixtureActions.filter(entry => entry.action === "answer").map(entry => entry.payload)')
        check('multi-select sends both choices in one answer', answers.length === 1 && answers[0].questionId === 'question-development' && Array.isArray(answers[0].selected) && answers[0].selected.length === 2 && ['未提交的表单草稿', '当前页面的位置'].every(label => answers[0].selected.includes(label)), answers)
      }
      await inspectLayout('initial')
      if (['S3', 'S4', 'paused'].includes(scenario.stage)) {
        await inspectDetailGeometry()
        await inspectTheme('.fg-hub-flow .fg-flow-requirement > h2', 'session detail')
      }
      if (scenario.stage === 'quick') await inspectTheme('.fg-hint-stage', 'session dock')
      if (scenario.stage === 'home') await saveScreenshot('home')
      if (scenario.stage === 'S1') await saveScreenshot('decision')
      if (scenario.stage === 'paused') {
        check('paused workbench shows recovery and no live gate prompt', await evaluate('document.querySelector(".fg-progress").innerText.includes("已暂停") && !document.querySelector(".fg-progress .fg-live-dot,.fg-hub-side") && !!(' + button('恢复流程') + ')'))
        await saveScreenshot('paused')
      }
      if (scenario.stage === 'S2') await saveScreenshot('gate-mode')
      if (scenario.stage === 'S4') await saveScreenshot('workbench')
      if (scenario.stage === 'closed') await saveScreenshot('closure')
      if (scenario.stage === 'workspace') {
        await inspectWorkspace(scenario.state)
        await historyAndKeyboard(scenario.state)
        await openAndInspectDetail(scenario.state)
        if (scenario.state === 'idle') await startWithKeyboard(theme)
        if (scenario.state === 'active') for (const cancelled of [false, true]) {
          await evaluate('window.fixtureFinish(' + cancelled + ')')
          await click('刷新', 'document.querySelector(".fg-head")')
          await ready('document.querySelector(".fg-start-section")')
          check(cancelled ? 'abandoning current flow restores primary start form' : 'finishing current flow restores primary start form', await evaluate('!document.querySelector(".fg-current-flow") && document.querySelectorAll(".fg-start-section").length===1'))
          await inspectLayout(cancelled ? 'after abandonment refresh' : 'after completion refresh')
          if (!cancelled) {
            await navigate('workspace', 'active', theme)
            await ready('[...document.querySelectorAll("button")].some(b=>b.textContent.includes("atlas-console"))')
            await evaluate('[...document.querySelectorAll("button")].find(b=>b.textContent.includes("atlas-console")).click()')
            await ready('document.querySelector(".fg-current-flow")')
          }
        }
      }
      if (scenario.stage === 'S3') {
        if ([1280, 900, 768, 390].includes(width)) {
          await send('Emulation.setDeviceMetricsOverride', { width, height: 480, deviceScaleFactor: 1, mobile: false })
          await inspectDetailScroll()
        }
        await evaluate(`(() => {
          const flow = document.querySelector('.fg-hub-flow');
          const banner = document.createElement('div');
          banner.className = 'fg-banner';
          banner.textContent = '无法刷新，正在显示上次保存的结果';
          flow.insertBefore(banner, flow.querySelector('.fg-nav'));
        })()`)
        await inspectDetailGeometry('review banner with progress')
        await evaluate('document.querySelector(".fg-hub-flow > .fg-progress")?.remove()')
        await inspectDetailGeometry('review banner without progress')
      }
    } catch (error) {
      errors.push({ case: currentCase, error: error.message })
    }
  }
  if (!questionsOnly) for (const stage of ['S3', 'S4']) {
    const width = 390
    const height = 844
    const theme = 'light'
    currentCase = { stage, width, theme, state: 'gate-layout' }
    try {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
      await navigate(stage, 'gate-layout', theme)
      await ready('document.querySelector(".fg-gate")')
      await inspectGateFirst(stage)
      currentCase = { stage, width, theme, state: 'gate-blocked' }
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
      await navigate(stage, 'gate-blocked', theme)
      await ready('document.querySelector(".fg-gate")')
      const expected = stage === 'S3' ? '请先修复会话续期逻辑' : '验收证据缺失'
      const reason = await evaluate(`(() => {
        const clip = document.querySelector('.fg-hub > .fg-main').getBoundingClientRect();
        const reason = [...document.querySelectorAll('.fg-gate > div')].find(el => el.innerText.includes(${JSON.stringify(expected)}));
        const action = (${button(stage === 'S3' ? '通过评审，进入测试' : '结束流程')});
        const rect = reason?.getBoundingClientRect();
        return { visible: !!rect && rect.top >= clip.top - 2 && rect.bottom <= clip.bottom + 2, disabled: action?.disabled };
      })()`)
      check('blocked action stays disabled and its reason is visible on the first screen', reason.visible && reason.disabled, reason)
    } catch (error) {
      errors.push({ case: currentCase, error: error.message })
    }
  }
  const after = await json('/json/list')
  const result = { preview: 'file fixtures, not deployed DSH', scenarios: scenarios.length * widths.length * themes.length, layoutSnapshots: cases.length, checks: checks.length, failedChecks: checks.filter(item => !item.pass), errors, overflows: cases.filter(item => item.overflow.length), layoutIssues, screenshots, originalTabsPreserved: originalPages.every(page => after.some(item => item.id === page.id && item.url === page.url)) }
  console.log(JSON.stringify(result, null, 2))
  for (const { width, theme, stage, state, issue } of layoutIssues) {
    console.error(`布局异常 ${width}px ${theme} ${stage}${state ? `/${state}` : ""}：${issue}`)
  }
  if (errors.length || result.overflows.length || layoutIssues.length) process.exitCode = 1
} finally {
  ws?.close()
  for (const item of pending.values()) { clearTimeout(item.timer); item.reject(Error('Preview connection closed')) }
  if (target.id) {
    const closed = await fetch(endpoint + '/json/close/' + target.id, { signal: AbortSignal.timeout(10000) })
    if (!closed.ok) throw Error('Could not close dedicated preview tab: HTTP ' + closed.status)
  }
}
