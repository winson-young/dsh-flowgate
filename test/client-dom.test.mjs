import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { webcrypto } from 'node:crypto'
import { Window } from 'happy-dom'
import React from 'react'

// 真 DOM 下的组件测试：只覆盖 react-test-renderer 的替身根本走不到的那一块。
//
// 为什么单开一份而不是并进 test/client.test.mjs：那套 helper 在模块顶层就把
// globalThis.document 换成了手写替身（几十个用例共享），这里需要真 document，
// 两者不能共存于同一个进程。分开之后互不污染，也不动既有 195 项。
//
// 边界（写清楚，免得后来的人把这里的结论读大）：happy-dom 不是浏览器。
// 它给了 HTMLDialogElement 与 showModal/close 的开关语义，但没有 ::backdrop、
// 没有 :modal 伪类、没有浏览器级焦点陷阱、也没有真的滚动锁定。所以这里能证的是
// 「代码调的是真 API、元素是真的、状态翻转是对的」；不能证「浏览器的模态行为」。
// 参考：jsdom 至今只有 HTMLDialogElement 空壳（showModal/close 都没有），
// 这也是当初「用 jsdom 测 <dialog>」这条建议必须换掉的原因。

const win = new Window({ url: 'http://localhost/', width: 1280, height: 720 })
// Node 24 的 globalThis.navigator 是只读 getter，只能 defineProperty。
const put = (key, value) => {
  Object.defineProperty(globalThis, key, { value, writable: true, configurable: true })
}
put('window', win)
put('document', win.document)
put('navigator', win.navigator)
put('HTMLElement', win.HTMLElement)
put('Element', win.Element)
put('Node', win.Node)
put('Event', win.Event)
put('CustomEvent', win.CustomEvent)
put('getComputedStyle', win.getComputedStyle.bind(win))
put('IS_REACT_ACT_ENVIRONMENT', true)
put('crypto', webcrypto)

const require = createRequire(import.meta.url)
let factory = null
win.__ModuleLoader__ = { load(entry) { factory = entry.factory } }
await import('../lib/client.js')
const plugin = factory(require)
const { Modal } = plugin.components

// react-dom 在模块初始化时就会看 window/document，所以必须在上面的全局设好之后再加载。
const { createRoot } = await import('react-dom/client')
const { act } = await import('react-dom/test-utils')
const h = React.createElement

function mount(node) {
  const container = win.document.createElement('div')
  win.document.body.appendChild(container)
  const root = createRoot(container)
  return {
    container,
    root,
    async render() { await act(async () => { root.render(node) }) },
    async unmount() {
      await act(async () => { root.unmount() })
      container.remove()
    },
  }
}

const card = (id = 'card-title') => h('div', { className: 'fg-modal-head' },
  h('h2', { id }, '标题'),
  h('button', { id: 'inner-close', type: 'button' }, '关闭'))

test('顶层弹窗是真的 <dialog>：showModal 把它打开，无障碍属性落在元素上', async () => {
  const trigger = win.document.createElement('button')
  trigger.id = 'trigger'
  win.document.body.appendChild(trigger)
  const view = mount(h(Modal, { labelledBy: 'dlg-title', topLayer: true, onClose() {} }, card('dlg-title')))
  await view.render()
  const dialog = win.document.querySelector('dialog')
  assert.ok(dialog, '应该渲染出真的 <dialog> 元素')
  // 替身里 open 是测试自己赋的；这里它由 showModal() 翻转，这才是「真的开了」。
  assert.equal(dialog.open, true)
  assert.equal(dialog.getAttribute('aria-modal'), 'true')
  assert.equal(dialog.getAttribute('aria-labelledby'), 'dlg-title')
  assert.equal(dialog.className, 'fg-modal')
  await view.unmount()
  trigger.remove()
})

test('Esc：原生 cancel 事件把弹窗关掉，而且事件被 preventDefault', async () => {
  let closed = 0
  const view = mount(h(Modal, { labelledBy: 'esc-title', topLayer: true, onClose: () => { closed += 1 } }, card('esc-title')))
  await view.render()
  const dialog = win.document.querySelector('dialog')
  const event = new win.Event('cancel', { cancelable: true })
  await act(async () => { dialog.dispatchEvent(event) })
  assert.equal(closed, 1, 'cancel 应该走到 onClose')
  // preventDefault 是「关由 React 来关，而不是让浏览器直接收掉」的信号。
  assert.equal(event.defaultPrevented, true)
  await view.unmount()
})

test('Esc 的另一条路：document 上的 keydown 监听也能关（无 dialog 语义时的兜底）', async () => {
  let closed = 0
  const view = mount(h(Modal, { labelledBy: 'key-title', topLayer: true, onClose: () => { closed += 1 } }, card('key-title')))
  await view.render()
  const event = new win.KeyboardEvent('keydown', { key: 'Escape' })
  await act(async () => { win.document.dispatchEvent(event) })
  assert.equal(closed, 1)
  await view.unmount()
})

test('initialFocusRef 生效：打开后焦点真的落在指定元素上，而不是停在卡片壳上', async () => {
  const ref = React.createRef()
  const view = mount(h(Modal, { labelledBy: 'f-title', topLayer: true, onClose() {}, initialFocusRef: ref },
    h('div', null,
      h('button', { id: 'first-action', type: 'button' }, '第一个动作'),
      h('input', { id: 'want-focus', ref }))))
  await view.render()
  // 打开时先 focus 卡片壳、再 focus initialFocusRef，后者必须赢——否则键盘用户
  // 打开弹窗后要自己 Tab 一下才进得来。
  assert.equal(win.document.activeElement?.id, 'want-focus')
  await view.unmount()
})

test('点遮罩关闭，点卡片内部不关', async () => {
  let closed = 0
  const view = mount(h(Modal, { labelledBy: 'mask-title', topLayer: true, onClose: () => { closed += 1 } }, card('mask-title')))
  await view.render()
  const dialog = win.document.querySelector('dialog')
  const inner = win.document.getElementById('inner-close')
  await act(async () => { inner.dispatchEvent(new win.MouseEvent('click', { bubbles: true })) })
  assert.equal(closed, 0, '点卡片内部不该关')
  await act(async () => { dialog.dispatchEvent(new win.MouseEvent('click', { bubbles: true })) })
  assert.equal(closed, 1, '点遮罩应该关')
  await view.unmount()
})

test('Tab 焦点陷阱：从最后一个可聚焦元素按 Tab 回到第一个', async () => {
  const view = mount(h(Modal, { labelledBy: 'tab-title', topLayer: true, onClose() {} },
    h('div', null, h('button', { id: 'first', type: 'button' }, '第一个'), h('button', { id: 'last', type: 'button' }, '最后一个'))))
  await view.render()
  const dialog = win.document.querySelector('dialog')
  const first = win.document.getElementById('first')
  const last = win.document.getElementById('last')
  last.focus()
  assert.equal(win.document.activeElement, last)
  const event = new win.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
  await act(async () => { last.dispatchEvent(event) })
  assert.equal(event.defaultPrevented, true, '末位按 Tab 应该被拦下')
  assert.equal(win.document.activeElement, first, '焦点应该循环回第一个')
  await view.unmount()
})

test('打开时锁背景滚动；两个弹窗叠开时，先关一个仍然锁着', async () => {
  assert.equal(win.document.body.style.overflow, '', '前置：一开始没有锁')
  const outer = mount(h(Modal, { labelledBy: 'lock-1', topLayer: true, onClose() {} }, card('lock-1')))
  await outer.render()
  assert.equal(win.document.body.style.overflow, 'hidden')
  const inner = mount(h(Modal, { labelledBy: 'lock-2', topLayer: true, onClose() {} }, card('lock-2')))
  await inner.render()
  assert.equal(win.document.body.style.overflow, 'hidden')
  await inner.unmount()
  // 计数锁的意义就在这一行：先关的那个不是最后关的，锁不能提前解。
  assert.equal(win.document.body.style.overflow, 'hidden', '还有一窗开着，锁不该解')
  await outer.unmount()
  assert.equal(win.document.body.style.overflow, '', '全关掉才还原')
})

test('非顶层弹窗不碰 <dialog>：对照组，差异确实来自 topLayer', async () => {
  const view = mount(h(Modal, { labelledBy: 'plain-title', topLayer: false, onClose() {} }, card('plain-title')))
  await view.render()
  assert.equal(win.document.querySelector('dialog'), null, 'topLayer=false 应该渲染 div')
  const wrapper = view.container.querySelector('.fg-modal')
  assert.ok(wrapper, '应该有 .fg-modal 外壳')
  assert.equal(wrapper.getAttribute('aria-modal'), null, '无障碍属性落在内层卡片上')
  const innerCard = wrapper.querySelector('.fg-modal-card')
  assert.equal(innerCard.getAttribute('aria-modal'), 'true')
  await view.unmount()
})
