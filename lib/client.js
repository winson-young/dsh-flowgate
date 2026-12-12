
/* flowgate-factory:start */
function flowgateFactory(require) {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const react = require('react')
    const h = react.createElement
    const useEffect = react.useEffect
    const useState = react.useState
    const useRef = react.useRef

    // =======================================================================
    // 本文件是宿主插件页面的客户端产物，必须保持「单文件、自包含、单闭包」：
    // 宿主只从本文件那两条 flowgate-factory 标记之间取出这一个函数的源码算
    // 指纹（lib/runtime.js 的 clientFactoryRevision），页面靠
    // window.__ModuleLoader__.load 直接执行它，没有打包步骤，也没有第二个文件。
    // 所以这里不 import 任何本地模块，也不把代码拆成多份——要整理就整理分区
    // 顺序与边界，不要拆文件。
    //
    // 分区顺序（自上而下，每个分区前有一行横线标题）：
    //   ① 样式        CSS_TEXT 与它的注入、根节点、视口测量
    //   ② 数据层      拉取、发号、退避、订阅、会话缓存与退休
    //   ③ 原子组件    Icon / Badge / Btn / Card / Empty 这类没有业务含义的零件
    //   ④ 阶段卡片    S1 追问与文档、S2 开发、S3 评审、S4 测试
    //   ⑤ 工作台外壳  左侧阶段导航、右侧设置与门禁、设置弹窗
    //   ⑥ 详情视图    FlowDetail 与其内部快捷栏、开始与进度
    //   ⑦ 全局面板    左侧栏的工作区与流程列表，以及插件入口 service / apply
    // =======================================================================

    const API = '/api/flowgate'
    const STYLE_ID = 'dsh-flowgate-styles'
    const POLL_MS = 1500

    // -----------------------------------------------------------------------
    // 样式：整份 CSS 作为字符串内联，注入一次到 <style id="dsh-flowgate-styles">
    //
    // 内联的理由与单文件约束同源——页面只加载这一个文件，没有资源目录可放 .css。
    // 选择器一律以 .fg- 开头并挂在 .fg-root 之下，避免污染宿主页面的其它组件。
    // -----------------------------------------------------------------------

    const HUB_COLUMNS_MIN_WIDTH = 760
    const CSS_TEXT = `
.fg-root, .fg-root *, .fg-root *::before, .fg-root *::after { box-sizing: border-box; }
/* 对齐官方 ui-theme：标签、控件、条目、内容块、卡片与弹窗分层使用圆角。
   左侧栏面板是唯一根，跟随宿主主题取值。 */
.fg-hint, .fg-root {
  --fg-radius-badge: 999px;
  --fg-radius-control: 9px;
  --fg-radius-item: 12px;
  --fg-radius-surface: 14px;
  --fg-radius-panel: 16px;
  --fg-radius-dialog: 20px;
  --fg-surface: var(--dsw-alias-bg-layer-1);
  --fg-canvas: var(--dsw-alias-bg-base);
  --fg-line: var(--dsw-alias-border-l2);
  --fg-accent: var(--dsw-alias-state-business-primary);
  --fg-accent-soft: var(--dsw-alias-state-business-tertiary);
  --fg-accent-border: color-mix(in srgb, var(--fg-accent) 34%, var(--fg-line));
  --fg-shadow: 0 1px 3px color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent);
  --fg-gutter: clamp(12px, 2.4cqi, 32px);
}
.fg-root {
  container: flowgate / inline-size;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  font-family: 'Segoe UI Variable', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', 'Microsoft YaHei', system-ui, sans-serif;
  font-size: 13px;
  line-height: 1.7;
  -webkit-font-smoothing: antialiased;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
}
.fg-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px 20px;
  padding: 16px 22px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  flex: none;
}
.fg-brand { display: flex; align-items: center; gap: 11px; min-width: 0; flex: 1 1 230px; }
.fg-brand-mark {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  flex: none;
  border: 1px solid var(--fg-accent-border);
  border-radius: var(--fg-radius-item);
  color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-state-business-tertiary);
}
.fg-brand-mark .fg-icon { width: 21px; height: 21px; }
.fg-heading { min-width: 0; }
.fg-title { font-weight: 650; font-size: 14px; line-height: 1.5; letter-spacing: 0.015em; }
.fg-sub { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
.fg-task-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 48ch; }
.fg-toolbar { display: flex; align-items: center; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
.fg-spacer { flex: 1; }
.fg-icon { width: 16px; height: 16px; flex: none; vertical-align: middle; }
.fg-body {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-columns: clamp(154px, 14cqi, 186px) minmax(0, 1fr) clamp(268px, 24cqi, 318px);
  grid-template-rows: minmax(0, 1fr);
  grid-template-areas: 'nav main side';
}
.fg-body.collapsed { grid-template-columns: clamp(154px, 14cqi, 186px) minmax(0, 1fr); grid-template-areas: 'nav main'; }
.fg-nav {
  grid-area: nav;
  min-width: 0;
  overflow: auto;
  padding: 20px 12px;
  border-right: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}
.fg-nav-heading { padding: 0 10px 12px; }
.fg-nav-heading .fg-tiny { margin-top: 4px; }
.fg-stage-list { display: flex; flex-direction: column; gap: 8px; margin: 0; padding: 0; list-style: none; }
.fg-stage {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 12px 10px;
  border: 1px solid transparent;
  border-radius: var(--fg-radius-surface);
  cursor: default;
}
.fg-stage.on {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 24%, var(--dsw-alias-border-l2));
  background: var(--dsw-alias-state-business-tertiary);
}
.fg-stage-top { display: flex; align-items: center; gap: 9px; min-width: 0; }
.fg-stage-idx {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 27px;
  height: 27px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--fg-radius-control);
  font-size: 11px;
  line-height: 1;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary);
  background: var(--dsw-alias-bg-base);
}
.fg-stage.on .fg-stage-idx { color: var(--dsw-alias-state-business-primary); border-color: currentColor; }
.fg-stage.passed .fg-stage-idx { color: var(--dsw-alias-state-success-primary); background: var(--dsw-alias-state-success-tertiary); }
.fg-stage-name { font-size: 13px; line-height: 1.5; font-weight: 550; }
.fg-stage.on .fg-stage-name { font-weight: 650; }
.fg-stage-out { margin-left: 36px; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 1.5; overflow-wrap: anywhere; }
.fg-stage-status { margin-left: 36px; }
.fg-stage.skipped_by_user .fg-stage-idx { border-style: dashed; }
.fg-main {
  grid-area: main;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  /* 底部让出输入框的高度：视图带 data-conversation-composer-overlay 后，输入框是浮在
     视图之上的绝对定位元素（ConversationRoot.module.css:294），不留 clearance 会把
     卡片最后一行压在输入框下面。--dsh-composer-height 由 ConversationRoot 的
     seat observer 实时发布（ConversationRoot.tsx:46）。 */
  padding: 26px clamp(18px, 2.4cqi, 36px) calc(var(--dsh-composer-height, 152px) + 20px);
  scrollbar-gutter: stable;
}
.fg-root > .fg-main { flex: 1; }
.fg-content { display: flex; flex-direction: column; gap: 20px; width: 100%; max-width: 1040px; margin-inline: auto; min-width: 0; }
.fg-main-intro { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 0 2px 2px; }
.fg-main-intro h1 { margin: 5px 0 6px; font-size: 23px; line-height: 1.35; font-weight: 650; letter-spacing: -0.025em; }
.fg-main-intro p { margin: 0; max-width: 64ch; }
.fg-main-intro > .fg-badge { margin-top: 5px; }
.fg-side {
  grid-area: side;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  padding: 18px 16px 28px;
  gap: 16px;
  border-left: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  scrollbar-gutter: stable;
}
.fg-gate, .fg-settings { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.fg-gate {
  grid-area: gate;
  padding: 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--fg-radius-panel);
  background: var(--dsw-alias-bg-base);
}
.fg-gate.ready { border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 40%, var(--dsw-alias-border-l2)); }
.fg-gate-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.fg-gate .fg-btn { width: 100%; }
.fg-gate .fg-doc-actions { display: flex; flex-direction: column; }
.fg-gate .fg-doc-actions .fg-btn { flex: none; }
.fg-gate .fg-doc-actions .fg-btn:first-child { flex: none; }
/* 放弃入口：与门禁按钮用一条虚线分开，视觉上降级，避免和主操作抢注意力。 */
.fg-abandon { margin-top: 2px; padding-top: 12px; border-top: 1px dashed var(--dsw-alias-border-l1); }
.fg-abandon .fg-tiny { margin-bottom: 2px; }
.fg-settings { grid-area: settings; padding: 6px 0; gap: 16px; }
.fg-settings-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 4px; }
.fg-settings-section { display: flex; flex-direction: column; gap: 9px; padding: 0 4px 16px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.fg-settings-section:last-of-type { border-bottom: 0; padding-bottom: 0; }
.fg-settings-section h3 { margin: 0; }
.fg-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.fg-settings-section > .fg-btn { align-self: flex-start; }
.fg-setting-items { display: flex; flex-direction: column; gap: 3px; }
.fg-settings .fg-btn { padding: 7px 10px; font-size: 12px; line-height: 1.5; }
.fg-settings .fg-row .fg-badge { max-width: 100%; }
.fg-settings-note { padding: 0 4px; }
/* 工作区默认规则：与「本次流程」的临时勾选分开呈现，避免保存动作被误认为即时生效。 */
.fg-ws-rules {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px dashed var(--dsw-alias-border-l1);
  border-radius: var(--fg-radius-control);
  background: var(--dsw-alias-bg-layer-1);
}
.fg-ws-rules .fg-btn { padding: 6px 10px; }
/* 设置摘要 + 弹窗：侧栏只留摘要，四组配置在弹窗里按分组切换，列表限高独立滚动。 */
.fg-settings-summary { display: flex; flex-direction: column; gap: 10px; padding: 0 4px; }
.fg-settings-summary .fg-btn { align-self: flex-start; }
.fg-modal {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 45%, transparent);
}
.fg-modal-card {
  display: flex;
  flex-direction: column;
  width: min(960px, 100%);
  max-height: min(84vh, 760px);
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--fg-radius-dialog);
  background: var(--dsw-alias-bg-base);
  box-shadow: 0 24px 64px color-mix(in srgb, var(--dsw-alias-label-primary) 20%, transparent);
}
.fg-modal-card:focus { outline: none; }
.fg-modal-head {
  flex-shrink: 0;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 18px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
}
.fg-modal-heading { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.fg-modal-head .fg-btn { flex: none; }
.fg-modal-body { display: grid; grid-template-columns: 196px minmax(0, 1fr); flex: 1 1 auto; min-height: 0; }
/* 单栏确认框：没有分组导航，只需要一段能滚的正文。 */
.fg-modal-plain { display: flex; flex-direction: column; gap: 10px; padding: 16px 18px 18px; overflow: auto; min-height: 0; }
.fg-modal-nav {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-height: 0;
  overflow: auto;
  padding: 12px;
  border-right: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}
.fg-modal-tab {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 9px 10px;
  border: 1px solid transparent;
  border-radius: var(--fg-radius-control);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12.5px;
  line-height: 1.5;
  text-align: left;
  cursor: pointer;
}
.fg-modal-tab:hover { background: var(--dsw-alias-interactive-bg-hover); }
.fg-modal-tab.on { border-color: var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-base); font-weight: 600; }
.fg-modal-tab-count { color: var(--dsw-alias-label-tertiary); font-size: 11.5px; }
.fg-modal-pane { display: flex; flex-direction: column; gap: 10px; min-height: 0; padding: 14px 16px 16px; }
.fg-modal-pane-head { display: flex; flex-direction: column; gap: 3px; flex: none; }
.fg-modal-pane-head h3 { margin: 0; font-size: 13px; font-weight: 650; }
.fg-modal-actions, .fg-modal-form { flex: none; }
.fg-modal-actions .fg-btn { padding: 7px 10px; font-size: 12px; }
.fg-modal-list { display: flex; flex-direction: column; gap: 4px; flex: 1 1 auto; min-height: 0; overflow: auto; padding-right: 4px; }
.fg-card {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
  flex-shrink: 0;
  padding: clamp(16px, 2cqi, 24px);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--fg-radius-panel);
  background: var(--fg-surface);
  box-shadow: var(--fg-shadow);
}
.fg-card.grow { min-height: 440px; }
.fg-card-head { display: flex; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: 8px 12px; }
.fg-card-title { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; margin: 0; font-weight: 700; font-size: 15px; line-height: 1.5; }
.fg-q { max-width: 52ch; font-size: 20px; line-height: 1.5; font-weight: 600; letter-spacing: -0.015em; }
.fg-muted { color: var(--dsw-alias-label-secondary); line-height: 1.7; overflow-wrap: anywhere; }
.fg-tiny { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 1.65; overflow-wrap: anywhere; }
.fg-empty { padding: 14px 0; }
.fg-opt {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 7px;
  text-align: left;
  width: 100%;
  min-width: 0;
  padding: 15px 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--fg-radius-surface);
  background: var(--dsw-alias-bg-base);
  color: inherit;
  font: inherit;
  cursor: pointer;
  transition: border-color 160ms ease, background-color 160ms ease, box-shadow 160ms ease, transform 160ms ease;
}
.fg-opt:hover:not(:disabled) { border-color: var(--dsw-alias-state-business-primary); background: var(--dsw-alias-interactive-bg-hover); }
.fg-opt:disabled { opacity: 0.5; cursor: not-allowed; }
.fg-opt.rec { border-color: var(--dsw-alias-state-business-primary); background: color-mix(in srgb, var(--dsw-alias-state-business-tertiary) 55%, var(--dsw-alias-bg-layer-1)); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, transparent); }
.fg-preset-options .fg-opt-label::after { content: ''; margin-left: auto; width: 15px; height: 15px; flex: none; border: 1px solid var(--dsw-alias-border-l2); border-radius: 50%; }
.fg-preset-options .fg-opt.rec .fg-opt-label::after { border: 5px solid var(--dsw-alias-brand-primary); background: var(--dsw-alias-bg-layer-1); }
.fg-opt-label { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-weight: 600; line-height: 1.5; }
.fg-opt-label > .fg-badge { margin-left: auto; }
.fg-opt-tradeoff { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.65; overflow-wrap: anywhere; }
.fg-options { gap: 10px; }
.fg-required { color: var(--dsw-alias-state-error-primary); }
.fg-decision-opt { flex-direction: row; align-items: flex-start; gap: 12px; padding: 16px; }
.fg-opt-index { display: grid; place-items: center; flex: none; width: 28px; height: 28px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--fg-radius-control); color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 600; }
.fg-answer-option-heading { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 7px; min-width: 0; }
.fg-decision-opt[aria-pressed="true"], .fg-hint-answer-opt[aria-pressed="true"] { border-color: var(--dsw-alias-state-business-primary); background: var(--dsw-alias-state-business-tertiary); }
.fg-opt-copy { display: flex; flex: 1; min-width: 0; flex-direction: column; gap: 5px; }
.fg-opt-arrow { flex: none; align-self: center; color: var(--dsw-alias-label-tertiary); }
/* R24：原生提问投影到工作台时只做展示——静态选项看起来像选项，但不接受点击。 */
.fg-opt-static { cursor: default; border-style: dashed; }
.fg-opt-static:hover { border-color: var(--dsw-alias-border-l2); }
.fg-custom-answer { flex-direction: column; }
.fg-workspace-primary { min-width: 0; }
.fg-current-flow h3 { margin: 0; font-size: 20px; overflow-wrap: anywhere; }
.fg-current-flow p, .fg-start-section p { margin: 0; overflow-wrap: anywhere; }
.fg-hub > .fg-head { gap: 12px; padding: 14px clamp(12px, 2cqi, 24px); background: linear-gradient(115deg, var(--dsw-alias-bg-layer-1), color-mix(in srgb, var(--dsw-alias-state-business-tertiary) 35%, var(--dsw-alias-bg-layer-1))); }
.fg-hub > .fg-head > .fg-brand-mark { width: 34px; height: 34px; border-radius: var(--fg-radius-control); }
.fg-hub > .fg-head > .fg-heading { flex: 1; }
.fg-hub > .fg-head h1 { margin: 3px 0 4px; font-size: clamp(18px, 2cqi, 22px); font-weight: 650; line-height: 1.3; letter-spacing: -.025em; overflow-wrap: anywhere; }
.fg-hub > .fg-head p { margin: 0; font-size: 12px; }
.fg-hub > .fg-main > .fg-content { width: 100%; max-width: 1080px; margin-inline: auto; }
.fg-hub .fg-ws-row { min-height: 128px; padding: 16px; gap: 6px; position: relative; box-shadow: var(--fg-shadow); }
.fg-ws-symbol { display: grid; place-items: center; width: 36px; height: 36px; margin-bottom: 4px; border-radius: 10px; background: var(--dsw-alias-state-business-tertiary); color: var(--dsw-alias-brand-primary); }
.fg-ws-symbol .fg-icon { width: 20px; height: 20px; }
.fg-ws-arrow { position: absolute; right: 18px; top: 26px; color: var(--dsw-alias-label-tertiary); transition: transform 160ms ease; }
.fg-ws-row:hover .fg-ws-arrow { transform: translateX(3px); color: var(--dsw-alias-brand-primary); }
.fg-hub .fg-ws-name { font-size: 15px; }
.fg-hub .fg-hub-pick { padding-top: 8px; }
.fg-root :is(button, summary, input, textarea, select, a, [tabindex]):focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 3px; }
@container flowgate (max-width: 480px) {
  .fg-decision-opt { padding: 12px; gap: 9px; }
  .fg-opt-arrow { display: none; }
  .fg-hub-ws { grid-template-columns: minmax(0, 1fr); }
}
.fg-custom-answer { display: flex; flex-wrap: wrap; gap: 8px; }
.fg-custom-answer .fg-input { width: auto; flex: 1 1 180px; }
.fg-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; }
.fg-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 36px;
  max-width: 100%;
  padding: 8px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--fg-radius-control);
  background: var(--dsw-alias-bg-layer-1);
  color: inherit;
  font: inherit;
  font-size: 12px;
  line-height: 1.5;
  font-weight: 500;
  text-align: center;
  overflow-wrap: anywhere;
  cursor: pointer;
  transition: border-color 160ms ease, background-color 160ms ease, box-shadow 160ms ease, transform 160ms ease;
}
.fg-btn:hover:not(:disabled) { border-color: color-mix(in srgb, var(--dsw-alias-label-primary) 30%, var(--dsw-alias-border-l2)); background: color-mix(in srgb, var(--dsw-alias-label-primary) 6%, var(--dsw-alias-bg-layer-1)); color: var(--dsw-alias-label-primary); }
.fg-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.fg-btn.primary { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-label-primary-foreground); font-weight: 600; }
/* 主按钮必须覆盖普通 hover 的底色与文字色，避免反色文字落在普通按钮的浅底上。 */
.fg-btn.primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); border-color: var(--dsw-alias-button-primary-hover); color: var(--dsw-alias-label-primary-foreground); }
.fg-btn.danger { color: var(--dsw-alias-state-error-primary); }
.fg-btn.danger:hover:not(:disabled) { border-color: var(--dsw-alias-state-error-secondary); background: var(--dsw-alias-interactive-bg-hover-danger); color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 85%, var(--dsw-alias-label-primary)); }
.fg-btn.quiet { background: transparent; border-color: transparent; color: var(--dsw-alias-label-secondary); }
.fg-btn.quiet:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.fg-root :is(button, input, textarea):focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 3px; }
.fg-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  gap: 4px;
  padding: 2px 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--fg-radius-badge);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 18px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.fg-badge.ok { color: var(--dsw-alias-state-success-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-success-secondary) 28%, var(--dsw-alias-border-l2)); background: var(--dsw-alias-state-success-tertiary); }
.fg-badge.warn { color: var(--dsw-alias-state-warn-label); border-color: color-mix(in srgb, var(--dsw-alias-state-warn-secondary) 28%, var(--dsw-alias-border-l2)); background: var(--dsw-alias-state-warn-tertiary); }
.fg-badge.bad { color: var(--dsw-alias-state-error-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-error-secondary) 28%, var(--dsw-alias-border-l2)); background: var(--dsw-alias-interactive-bg-hover-danger); }
.fg-badge.info { color: var(--dsw-alias-state-business-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 22%, var(--dsw-alias-border-l2)); background: var(--dsw-alias-state-business-tertiary); }
.fg-doc { display: flex; min-width: 0; min-height: 380px; height: 48vh; overflow: hidden; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--fg-radius-surface); }
.fg-doc iframe { flex: 1; width: 100%; min-width: 0; min-height: 380px; border: 0; background: transparent; }
.fg-doc-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.fg-doc-actions .fg-btn:first-child { flex: 1 1 180px; }
.fg-preset-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.fg-list { display: flex; flex-direction: column; min-width: 0; gap: 8px; }
.fg-item { display: flex; align-items: baseline; flex-wrap: wrap; min-width: 0; gap: 8px 12px; padding: 11px 13px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--fg-radius-item); background: var(--dsw-alias-bg-base); overflow-wrap: anywhere; }
.fg-item > :not(.fg-badge) { min-width: 0; }
.fg-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.65; overflow-wrap: anywhere; }/* 命令清单走一个代码块：一行一条，用户扫的是「这个项目会跑哪些东西」，不是逐条审。 */
.fg-code { margin: 0; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--fg-radius-item); background: var(--dsw-alias-bg-base); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.7; white-space: pre; overflow-x: auto; }
/* 文件清单走树：缩进表达层级，比一列扁平的完整路径好扫。 */
.fg-tree { display: flex; flex-direction: column; gap: 2px; }
.fg-tree-row { min-width: 0; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.7; overflow-wrap: anywhere; }
.fg-tree-dir { color: var(--dsw-alias-label-secondary); }
.fg-feature { align-items: stretch; }
.fg-rule { display: flex; flex-direction: column; gap: 3px; }
.fg-report-group { display: flex; flex-direction: column; gap: 10px; }
.fg-report-group + .fg-report-group { border-top: 1px solid var(--dsw-alias-border-l2); padding-top: 18px; }
.fg-finding { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: start; gap: 5px 10px; }
.fg-finding .fg-badge { grid-row: span 2; align-self: start; margin-top: 1px; }
.fg-finding .fg-finding-summary { grid-column: 2; }
.fg-test-point { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: start; gap: 4px 10px; }
.fg-test-point > .fg-tiny { grid-column: 2; }
.fg-check { display: flex; align-items: flex-start; min-width: 0; gap: 9px; padding: 9px 8px; border-radius: var(--fg-radius-control); cursor: pointer; }
.fg-check:hover { background: var(--dsw-alias-interactive-bg-hover); }
.fg-check input { width: 15px; height: 15px; margin: 3px 0 0; flex: none; accent-color: var(--dsw-alias-brand-primary); cursor: inherit; }
.fg-check > span { min-width: 0; }
.fg-check .fg-tiny { margin-top: 3px; font-size: 11px; line-height: 1.6; }
/* 补录申请单：与「待补命令」并排出现，但要看得出这是记录而不是又一道选择题。 */
.fg-request-list { display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1px solid var(--dsw-alias-border-l2); border-left: 3px solid var(--dsw-alias-state-warn-secondary); border-radius: var(--fg-radius-surface); }
.fg-request-item { display: flex; flex-direction: column; gap: 3px; padding: 9px 10px; border-radius: var(--fg-radius-control); background: var(--dsw-alias-interactive-bg-hover); }
.fg-grant { margin: 2px 0 6px 24px; border-left: 2px solid var(--dsw-alias-state-warn-secondary); border-radius: 0 var(--fg-radius-control) var(--fg-radius-control) 0; }
.fg-input, .fg-textarea { transition: border-color 160ms ease, box-shadow 160ms ease; width: 100%; min-width: 0; padding: 9px 11px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--fg-radius-control); background: var(--dsw-alias-bg-base); color: inherit; font: inherit; font-size: 12px; line-height: 1.6; }
.fg-input:focus, .fg-textarea:focus { border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); }
.fg-input::placeholder, .fg-textarea::placeholder { color: var(--dsw-alias-label-tertiary); opacity: 1; }
.fg-textarea { min-height: 88px; border-radius: var(--fg-radius-surface); resize: vertical; }
.fg-form { padding: 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--fg-radius-surface); background: var(--dsw-alias-bg-base); }
.fg-err { padding: 12px 14px; border: 1px solid var(--dsw-alias-state-error-secondary); border-radius: var(--fg-radius-surface); background: var(--dsw-alias-interactive-bg-hover-danger); color: var(--dsw-alias-state-error-primary); font-size: 12px; line-height: 1.65; overflow-wrap: anywhere; }
/* 例外结项的提醒：不是错误，但也不该被当成普通说明读过去。 */
.fg-warn { padding: 10px 12px; border: 1px solid var(--dsw-alias-state-warn-secondary); border-radius: var(--fg-radius-surface); background: color-mix(in srgb, var(--dsw-alias-state-warn-secondary) 12%, transparent); color: var(--dsw-alias-state-warn-label); font-size: 12px; line-height: 1.65; overflow-wrap: anywhere; }
/* 头部下方：阶段进度 + 正在进行的那一步。宿主每 1.5 秒给一份新视图，界面自己会动。 */
.fg-progress {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 9px 22px 11px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  flex: none;
}
.fg-live { display: flex; align-items: center; gap: 7px; min-width: 0; flex: 1 1 260px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.fg-live-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fg-live-dot { width: 6px; height: 6px; flex: none; border-radius: 50%; corner-shape: round; background: var(--dsw-alias-state-business-primary); animation: fg-live 1.4s ease-in-out infinite; }
@keyframes fg-live { 0%, 100% { opacity: 0.25; transform: scale(0.8); } 50% { opacity: 1; transform: scale(1); } }
.fg-track { position: relative; flex: 1 1 160px; height: 6px; border-radius: 999px; corner-shape: round; background: var(--dsw-alias-interactive-bg-hover); overflow: hidden; }
.fg-fill { position: absolute; inset: 0 auto 0 0; border-radius: 999px; corner-shape: round; background: var(--dsw-alias-state-business-primary); transition: width 400ms ease; }
.fg-pct { font-size: 12px; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); min-width: 3ch; text-align: right; }
.fg-elapsed { font-size: 12px; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-tertiary); }
.fg-banner { padding: 12px 22px 0; flex: none; }
.fg-hr { height: 1px; flex: none; background: var(--dsw-alias-border-l2); }
.fg-sec-title { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; font-weight: 600; }
/* 修改意见区要跟上面的按钮行分开：不设间距时 textarea 紧贴「批准」那一排，看着像同一个操作。 */
.fg-revise { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--dsw-alias-border-l2); }
@container flowgate (max-width: 1099px) {
  .fg-body { grid-template-columns: minmax(0, 1fr) clamp(244px, 30cqi, 288px); grid-template-rows: auto minmax(0, 1fr); grid-template-areas: 'nav nav' 'main side'; }
  .fg-body.collapsed { grid-template-columns: minmax(0, 1fr); grid-template-areas: 'nav' 'main'; }
  .fg-nav { padding: 10px 18px; border-right: 0; border-bottom: 1px solid var(--dsw-alias-border-l2); }
  .fg-nav-heading { display: none; }
  .fg-stage-list { flex-direction: row; gap: 8px; }
  .fg-stage { flex: 1 1 0; padding: 9px 10px; }
  .fg-stage-out, .fg-stage-status { display: none; }
  .fg-stage.accepted_with_risk .fg-stage-status,
  .fg-stage.accepted_with_advisories .fg-stage-status { display: block; margin: 4px 0 0; }
  .fg-stage.accepted_with_risk .fg-stage-status .fg-tiny,
  .fg-stage.accepted_with_advisories .fg-stage-status .fg-tiny { display: none; }
  .fg-stage-top { gap: 7px; }
  .fg-stage-name { font-size: 12px; }
  .fg-side { padding: 16px 12px 24px; }
  .fg-main { padding: 22px 20px calc(var(--dsh-composer-height, 152px) + 16px); }
  .fg-head { padding: 14px 18px; }
  .fg-progress { padding: 8px 18px 10px; }
  .fg-live { flex-basis: 100%; }
  .fg-toolbar { gap: 6px; }
  .fg-card { padding: 18px; }
}
@container flowgate (max-width: 759px) {
  .fg-body { overflow: auto; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto auto auto auto; grid-template-areas: 'nav' 'main' 'gate' 'settings'; align-content: start; padding-bottom: calc(var(--dsh-composer-height, 152px) + 12px); }
  .fg-body.collapsed { grid-template-rows: auto auto; grid-template-areas: 'nav' 'main'; }
  .fg-nav { overflow: visible; padding: 10px 14px; }
  .fg-side { display: contents; }
  .fg-gate { margin: 0 16px 14px; padding: 14px; }
  .fg-gate > .fg-btn, .fg-gate .fg-doc-actions > .fg-btn { width: auto; flex: 1 1 180px; }
  .fg-gate { flex-direction: row; flex-wrap: wrap; gap: 8px; }
  .fg-gate > :not(.fg-btn) { width: 100%; }
  .fg-gate .fg-doc-actions { flex-direction: row; }
  .fg-gate .fg-doc-actions .fg-btn:first-child { flex: 1 1 180px; }
  .fg-main { min-height: auto; overflow: visible; padding: 18px 16px 14px; scrollbar-gutter: auto; }
  .fg-settings { margin: 0 16px; padding: 18px 16px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--fg-radius-panel); }
  .fg-settings-section { padding-inline: 0; }
  .fg-main-intro h1 { font-size: 21px; }
  .fg-head { gap: 10px; padding: 14px 16px; }
  .fg-progress { padding: 8px 16px 10px; gap: 6px 10px; }
  .fg-toolbar { justify-content: flex-start; }
  .fg-stage-list { gap: 4px; }
  .fg-stage { padding: 8px 6px; }
  .fg-stage-idx { width: 24px; height: 24px; }
  .fg-content { gap: 16px; }
  .fg-q { font-size: 18px; }
  .fg-task-title { max-width: 100%; }
}
/* 弹窗固定在视口内，响应视口宽度，避免窄宿主侧栏把宽屏弹窗挤成单列。 */
@media (max-width: 720px) {
  .fg-modal { padding: 12px; }
  .fg-modal-card { width: 100%; max-height: none; height: calc(100vh - 24px); height: calc(100dvh - 24px); }
  .fg-modal-body { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
  .fg-modal-nav { flex-direction: row; overflow: auto; padding: 10px; border-right: 0; border-bottom: 1px solid var(--dsw-alias-border-l2); }
  .fg-modal-tab { width: auto; white-space: nowrap; }
  .fg-modal-tab-count { display: none; }
}
@container flowgate (max-width: 480px) {
  .fg-head { padding: 12px; }
  .fg-toolbar { width: 100%; }
  .fg-toolbar > .fg-badge { max-width: 100%; white-space: normal; }
  .fg-nav { padding: 8px; }
  .fg-stage-top { flex-direction: column; gap: 4px; }
  .fg-stage-name { font-size: 11px; }
  .fg-gate { margin-inline: 12px; }
  .fg-main { padding: 20px 12px 6px; }
  .fg-card { padding: 16px; }
  .fg-card-title { font-size: 13px; }
  .fg-main-intro { flex-direction: column; gap: 10px; }
  .fg-main-intro > .fg-badge { margin-top: 0; }
  .fg-settings { margin-inline: 12px; }
  .fg-preset-options { grid-template-columns: minmax(0, 1fr); }
}
@media (prefers-reduced-motion: reduce) {
  .fg-root *, .fg-root *::before, .fg-root *::after { transition: none !important; animation: none !important; }
  .fg-root .fg-ws-row:hover, .fg-root .fg-ws-row:hover .fg-ws-arrow { transform: none; }
}
/* 左侧栏全局面板：先挑工作区，再挑那条流程。根复用 .fg-root 的布局，
   这里只补条目形态，避免出现第二套按钮/卡片视觉。 */
.fg-hub-ws { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr)); gap: 16px; }
.fg-ws-row {
  display: flex; flex-direction: column; gap: 4px; padding: 12px 14px; text-align: left;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--fg-radius-item);
  background: var(--dsw-alias-bg-layer-1); color: inherit; font: inherit; cursor: pointer;
}
.fg-ws-row { transition: border-color 160ms ease, box-shadow 160ms ease, transform 160ms ease; }
.fg-ws-row:hover { border-color: var(--fg-accent-border); transform: translateY(-2px); box-shadow: 0 8px 24px color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent); }
.fg-ws-row.on { border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-state-business-tertiary); }
.fg-ws-name { font-weight: 600; overflow-wrap: anywhere; }
.fg-ws-path { color: var(--dsw-alias-label-tertiary); font-size: 11px; overflow-wrap: anywhere; }
.fg-flow-list { display: flex; flex-direction: column; gap: 8px; }
.fg-flow-row {
  display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 8px 6px 10px; text-align: left;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--fg-radius-item);
  background: var(--dsw-alias-bg-layer-1); color: inherit; font: inherit;
}
.fg-flow-row { transition: border-color 160ms ease, background-color 160ms ease; }
.fg-flow-row:not(.is-static):hover { border-color: var(--fg-accent-border); background: var(--dsw-alias-bg-base); }
/* 整行不再是按钮：左边打开详情、右边的删除是另一个动作，两个按钮不能互相嵌套。 */
.fg-flow-row-main {
  display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1 1 auto;
  padding: 5px 4px; border: 0; background: none; color: inherit; font: inherit;
  text-align: left; cursor: pointer; border-radius: var(--fg-radius-control);
}
.fg-flow-row-main.is-static { cursor: default; }
.fg-flow-row-main:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.fg-flow-row-delete {
  flex: none; padding: 5px 9px; border: 1px solid transparent; border-radius: var(--fg-radius-control);
  background: transparent; color: var(--dsw-alias-label-tertiary); font: inherit; font-size: 12px; cursor: pointer;
}
.fg-flow-row-delete:hover {
  border-color: var(--dsw-alias-state-error-secondary); background: var(--dsw-alias-interactive-bg-hover-danger);
  color: var(--dsw-alias-state-error-primary);
}
.fg-flow-row-delete:focus-visible { outline: 2px solid var(--dsw-alias-state-error-primary); outline-offset: 1px; }
.fg-flow-title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fg-flow-summary { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary); font-size: 12px; }
/* 面板没有浮层输入框，不需要会话页那 152px 的 composer clearance。 */
.fg-hub > .fg-main { min-height: 0; overflow: auto; padding: clamp(16px, 3cqi, 34px) var(--fg-gutter) 32px; }
.fg-hub > .fg-main > .fg-content { gap: clamp(14px, 2cqi, 24px); }
.fg-hub-section { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.fg-workspace-overview { display: grid; grid-template-columns: minmax(0, 1fr); align-items: start; gap: clamp(14px, 2cqi, 24px); }
.fg-workspace-tools { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.fg-workspace-card { padding: clamp(16px, 2.4cqi, 26px); border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--fg-radius-panel); background: var(--dsw-alias-bg-layer-1); box-shadow: var(--fg-shadow); }
.fg-section-head h2 { display: inline-flex; align-items: center; gap: 9px; }
.fg-section-head h2 > .fg-icon { color: var(--dsw-alias-brand-primary); width: 18px; height: 18px; }
.fg-start-section > .fg-card { padding: 0; border: 0; background: transparent; border-radius: 0; gap: 14px; }
.fg-start-brief.fg-textarea { field-sizing: content; font-size: 14px; padding: 12px; min-height: calc(3lh + 26px); max-height: calc(6lh + 26px); resize: none; overflow-y: auto; }
.fg-start-section .fg-start-brief { background: var(--dsw-alias-bg-layer-1); }
.fg-start-advanced[open] .fg-start-preset-current { display: none; }
.fg-start-advanced > .fg-preset-options { margin-top: 6px; }
.fg-start-section .fg-card > .fg-row:last-of-type > .fg-btn { min-height: 40px; padding-inline: 18px; }
.fg-section-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; min-width: 0; }
.fg-section-head h2 { font-size: 15px; margin: 0; font-weight: 650; }
/* 原生折叠语义保留；普通内容、历史卡片和快捷浮层共用触发器规范。 */
.fg-disclosure { min-width: 0; max-width: 100%; border: 0; background: transparent; }
.fg-disclosure > summary, .fg-flow-history > summary { display: flex; align-items: center; gap: 10px; min-width: 0; list-style: none; cursor: pointer; color: var(--dsw-alias-label-secondary); border-radius: 9px; transition: background-color 140ms ease, color 140ms ease; }
.fg-disclosure > summary { width: fit-content; max-width: 100%; min-height: 32px; gap: 7px; padding: 3px 2px; border-radius: 3px; font-size: 11px; font-weight: 400; line-height: 1.5; overflow-wrap: anywhere; }
.fg-disclosure > summary::-webkit-details-marker, .fg-flow-history > summary::-webkit-details-marker { display: none; }
.fg-disclosure > summary::after, .fg-flow-history > summary::after, .fg-disclosure-toggle::after { content: ''; width: 6px; height: 6px; margin: 0 3px 3px auto; flex: none; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: rotate(45deg); transition: transform 140ms ease; }
.fg-disclosure > summary::after { order: -1; width: 5px; height: 5px; margin: 0 2px 0 1px; transform: rotate(-45deg); }
.fg-disclosure > summary:hover { color: var(--dsw-alias-brand-primary); }
.fg-flow-history > summary:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover); }
.fg-disclosure[open] > summary { color: var(--dsw-alias-label-primary); }
.fg-flow-history[open] > summary::after, .fg-disclosure-toggle[aria-expanded="true"]::after { transform: translateY(3px) rotate(225deg); }
.fg-disclosure[open] > summary::after { transform: translateY(-2px) rotate(45deg); }
.fg-disclosure > summary:focus-visible, .fg-flow-history > summary:focus-visible, .fg-disclosure-toggle:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 3px; }
.fg-disclosure-body { display: grid; gap: 8px; min-width: 0; margin: 3px 0 8px 4px; padding: 4px 0 4px 14px; border-left: 1px solid var(--dsw-alias-border-l2); line-height: 1.8; overflow-wrap: anywhere; }
.fg-disclosure-body > strong { font-size: 11px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
.fg-disclosure-body > ul { display: grid; gap: 6px; margin: 0; padding-left: 18px; color: var(--dsw-alias-label-secondary); }
.fg-disclosure-body > ul li::marker { color: var(--dsw-alias-label-tertiary); }
.fg-findings-more .fg-finding { display: flex; align-items: baseline; gap: 6px 8px; padding: 8px 0; border: 0; border-radius: 0; background: transparent; }
.fg-findings-more .fg-finding .fg-badge { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
.fg-findings-more .fg-finding .fg-mono { flex: 1 1 160px; }
.fg-findings-more .fg-finding-summary { flex-basis: 100%; }
.fg-disclosure-toggle { display: inline-flex; align-items: center; gap: 8px; }
.fg-btn.quiet.fg-disclosure-toggle { align-self: flex-start; min-height: 32px; padding: 3px 2px; border-color: transparent; background: transparent; font-size: 11px; font-weight: 400; color: var(--dsw-alias-label-secondary); }
.fg-btn.quiet.fg-disclosure-toggle:hover:not(:disabled) { border-color: transparent; background: transparent; color: var(--dsw-alias-brand-primary); }
.fg-disclosure-toggle::after { margin-left: 4px; }
.fg-disclosure-toggle[aria-expanded="true"] { color: var(--dsw-alias-label-primary); }
@media (prefers-reduced-motion: reduce) {
  .fg-disclosure > summary, .fg-disclosure > summary::after, .fg-flow-history > summary, .fg-flow-history > summary::after, .fg-disclosure-toggle::after { transition: none; }
}
.fg-flow-history > summary > .fg-badge { margin-left: auto; }
.fg-flow-history[open] > summary { margin-bottom: 14px; }
.fg-flow-history .fg-flow-list { max-height: 360px; overflow: auto; scrollbar-gutter: stable; }
.fg-pagination { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; padding-top: 14px; margin-top: 12px; border-top: 1px solid var(--dsw-alias-border-l2); }
.fg-pagination .fg-row { margin-left: auto; }
.fg-rule-preview { display: flex; flex-wrap: wrap; gap: 6px; }
.fg-rule-preview .fg-badge { flex: 0 1 auto; min-width: 0; white-space: normal; overflow-wrap: anywhere; }
.fg-workspace-rule-body { display: flex; flex-direction: column; gap: 12px; overflow: auto; min-height: 0; padding: 18px; }
.fg-workspace-rule-body .fg-modal-list { flex: none; overflow: visible; }
.fg-workspace-rule-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; min-width: 0; }
.fg-workspace-rule-row .fg-check { flex: 1; }
.fg-workspace-rule-row > .fg-row { flex: none; }
.fg-stage-rule-summary { display: grid; gap: 10px; }
.fg-workspace-rule-item { padding-block: 8px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.fg-rule-original { font-size: 12px; margin: 4px 0 2px 24px; overflow-wrap: anywhere; }
.fg-rule-original .fg-disclosure-body > ul { list-style: none; padding-left: 0; gap: 4px; }
.fg-rule-preset { display: flex; align-items: center; gap: 6px; font-size: 12px; }
.fg-rule-preset .fg-input { width: auto; }
.fg-flow-requirement { min-width: 0; }
.fg-flow-requirement h2 { margin: 0 0 10px; overflow-wrap: anywhere; }
.fg-requirement { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.fg-requirement-text { white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; }
.fg-requirement:has(.fg-disclosure-toggle) > .fg-requirement-text { padding: 2px 0 2px 14px; border-left: 1px solid var(--dsw-alias-border-l2); }
.fg-workspace-rule-footer { flex-shrink: 0; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 10px; padding: 14px 18px; border-top: 1px solid var(--dsw-alias-border-l2); }
@container flowgate (min-width: 900px) {
  .fg-workspace-overview { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); }
}
@container flowgate (max-width: 480px) {
  .fg-workspace-card { padding: 12px; }
  .fg-flow-history .fg-flow-list { max-height: none; overflow: visible; scrollbar-gutter: auto; }
  .fg-flow-row { align-items: flex-start; flex-wrap: wrap; }
  .fg-flow-row-main { flex-basis: 100%; }
  .fg-hub > .fg-head { gap: 10px; padding-block: 12px; }
  .fg-workspace-rule-row { flex-wrap: wrap; }
  .fg-workspace-rule-row > .fg-row { margin-left: auto; }
}
.fg-hub-section > h2 { margin: 0; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); letter-spacing: 0.02em; }
.fg-icon-btn {
  display: inline-flex; align-items: center; justify-content: center; padding: 0; border: 0;
  background: transparent; color: inherit; cursor: pointer; border-radius: var(--fg-radius-badge);
}
.fg-icon-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
/* 选择页：工作区可以挑已有的，也可以挑一个目录把它加进来。 */
.fg-hub-pick { display: flex; flex-direction: column; gap: 8px; margin-top: 4px; }
.fg-hub-pick-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
/* 添加成功后的「导入了几条任务、几条规则」：一次性提示，不占常驻位置。 */
.fg-hub-notice { padding: 6px 10px; margin-top: 6px; border-radius: 8px; border: 1px dashed var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); }
/* 面板里的流程详情：宿主侧栏只有 264–420px，会话页那套 184px/1fr/320px 三列在这里没有位置，
   所以详情按单列堆叠，阶段条压成横向小格。门禁确认、改规则、放弃流程都在这一列里做完。 */
.fg-hub-flow { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.fg-hub-flow .fg-nav { grid-area: auto; overflow: visible; padding: 0; border-right: 0; background: transparent; }
.fg-hub-flow .fg-nav-heading { padding: 0 0 8px; }
.fg-hub-flow .fg-stage-list { flex-direction: row; gap: 6px; }
.fg-hub-flow .fg-stage { flex: 1 1 0; min-width: 0; padding: 8px 6px; gap: 5px; }
.fg-hub-flow .fg-stage-top { flex-direction: column; align-items: flex-start; gap: 5px; }
.fg-hub-flow .fg-stage-idx { width: 22px; height: 22px; }
.fg-hub-flow .fg-stage-name { font-size: 11px; }
.fg-hub-flow .fg-stage-out, .fg-hub-flow .fg-stage-status { display: none; }
.fg-hub-flow .fg-stage.accepted_with_risk .fg-stage-status,
.fg-hub-flow .fg-stage.accepted_with_advisories .fg-stage-status { display: block; margin: 0; }
.fg-hub-flow .fg-stage.accepted_with_risk .fg-stage-status .fg-badge,
.fg-hub-flow .fg-stage.accepted_with_advisories .fg-stage-status .fg-badge { max-width: 100%; padding: 2px 3px; white-space: normal; overflow-wrap: anywhere; line-height: 1.2; text-align: center; }
.fg-hub-flow .fg-stage.accepted_with_risk .fg-stage-status .fg-tiny,
.fg-hub-flow .fg-stage.accepted_with_advisories .fg-stage-status .fg-tiny { display: none; }
.fg-hub-flow .fg-main-intro { flex-direction: column; gap: 8px; padding: 0; }
.fg-hub-flow .fg-main-intro h1 { margin: 4px 0 6px; font-size: 18px; }
.fg-hub-flow .fg-content { gap: 12px; }
.fg-hub-flow > .fg-main > .fg-content + .fg-content { margin-block-start: 12px; }
.fg-hub-side { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.fg-hub-flow .fg-gate { grid-area: auto; padding: 14px; margin: 0; }
.fg-hub-flow .fg-settings { grid-area: auto; margin: 0; padding: 0; }
.fg-hub-flow .fg-card { padding: 14px; gap: 12px; border-radius: var(--fg-radius-surface); }
.fg-hub-flow .fg-main-intro p { font-size: 12px; }
.fg-hub-flow .fg-progress {
  flex: none; padding: 8px 10px; gap: 6px 10px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--fg-radius-control);
  background: var(--dsw-alias-bg-layer-1);
}
/* 面板里没有浮层输入框，也不需要自己滚：外层 .fg-main 已经在滚了，
   会话页那 152px composer clearance 与内部滚动都要去掉，否则详情底部凭空多出一屏空白。 */
.fg-hub-flow > .fg-main { padding: 0 0 4px; overflow: visible; grid-area: auto; }
.fg-hub-flow .fg-toolbar { flex-wrap: wrap; gap: 8px; }
.fg-hub-flow .fg-live { flex-basis: 100%; }
@container flowgate (min-width: ${HUB_COLUMNS_MIN_WIDTH}px) {
  .fg-hub-flow:has(> .fg-nav) { display: grid; grid-template-columns: minmax(0, 1fr) clamp(230px, 27cqi, 280px); align-items: start; gap: 18px; }
  .fg-hub-flow > :is(.fg-toolbar, .fg-progress, .fg-banner, .fg-nav) { grid-column: 1 / -1; }
  .fg-hub-flow > .fg-main { grid-column: 1; }
  .fg-hub-flow > .fg-hub-side { grid-column: 2; }
  .fg-hub-flow:has(> .fg-nav):not(:has(> .fg-hub-side)) { grid-template-columns: minmax(0, 1fr); }
  .fg-hub-flow .fg-stage { padding: 12px; }
  .fg-hub-flow .fg-stage-top { flex-direction: row; align-items: center; gap: 8px; }
  .fg-hub-flow .fg-stage-name { font-size: 12px; }
  .fg-hub-flow .fg-card { padding: 16px; }
}
@container flowgate (min-width: 1100px) {
  .fg-hub-flow:has(> .fg-nav) { grid-template-columns: 148px minmax(0, 1fr) 256px; gap: 16px 20px; }
  .fg-hub-flow > .fg-nav { grid-column: 1; border-bottom: 0; }
  .fg-hub-flow > .fg-main { grid-column: 2; }
  .fg-hub-flow > .fg-hub-side { grid-column: 3; }
  .fg-hub-flow:has(> .fg-nav):not(:has(> .fg-hub-side)) { grid-template-columns: 148px minmax(0, 1fr); }
  .fg-hub-flow .fg-nav-heading { display: block; }
  .fg-hub-flow .fg-stage-list { flex-direction: column; }
  .fg-hub-flow .fg-stage-status { display: block; margin-left: 30px; }
}

/* 会话输入框上方的阶段提示条：注册在宿主的 conversation.input.dock 槽，
   与任务条、目标条同一个座位，order 30 在排队消息(20)之后，目标是最靠近输入框。
   只读一行：现在第几步、要做什么、为什么停着。
   插槽本身不限制宽度；与宿主任务条/目标条使用相同的两侧留白、四份缩进和卡片上限。
   它不是 .fg-root 的后代，单独约束盒模型；旧宿主无这些变量时保持占满可用区域。 */
.fg-hint, .fg-hint *, .fg-hint *::before, .fg-hint *::after { box-sizing: border-box; }
.fg-hint {
  display: grid;
  grid-template-columns: minmax(0, 1fr) fit-content(65%);
  align-items: center;
  gap: 6px 16px;
  flex: none;
  width: calc(100% - 2 * var(--dsh-composer-side-clearance, 0px) - 4 * var(--dsh-composer-dock-inset, 0px));
  max-width: calc(var(--dsh-composer-card-max-width, 100%) - 4 * var(--dsh-composer-dock-inset, 0px));
  min-width: 0;
  padding: 7px 0;
  margin: 0 auto;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.6;
}
.fg-hint-content { display: flex; flex-direction: column; justify-content: center; gap: 4px; min-width: 0; }
.fg-hint-head { display: flex; align-items: center; gap: 8px; min-width: 0; order: 1; font-size: 11px; }
.fg-hint-title { display: block; flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 400; color: var(--dsw-alias-label-secondary); }
.fg-hint-stage {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.fg-hint.is-waiting .fg-hint-stage {
  color: var(--dsw-alias-state-warn-label);
}
.fg-hint-todo {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  min-width: 0;
  overflow-wrap: anywhere;
}
.fg-hint-why {
  min-width: 0;
  color: var(--dsw-alias-label-tertiary);
  overflow-wrap: anywhere;
}
.fg-dev-table-scroll { margin-top: 8px; overflow-x: auto; }
.fg-dev-table { width: 100%; border-collapse: collapse; text-align: left; }
.fg-dev-table th, .fg-dev-table td { padding: 8px; border-bottom: 1px solid var(--dsw-alias-border-l2); vertical-align: top; overflow-wrap: anywhere; }
.fg-dev-table th:nth-child(n+3), .fg-dev-table td:nth-child(n+3) { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.fg-dev-table tr.fg-dev-out-of-scope { color: var(--dsw-alias-state-error-primary); background: var(--dsw-alias-interactive-bg-hover-danger); }
.fg-dev-file-labels { display: flex; flex-wrap: wrap; gap: 4px; }
.fg-ac-scroll { overflow-x: auto; container: acceptance / inline-size; }
.fg-ac-table { width: 100%; border-collapse: collapse; text-align: left; }
.fg-ac-table th, .fg-ac-table td { padding: 8px; border-bottom: 1px solid var(--dsw-alias-border-l2); vertical-align: top; overflow-wrap: anywhere; min-width: 8em; }
@container acceptance (max-width: 640px) {
  .fg-ac-table, .fg-ac-table tbody, .fg-ac-table tr, .fg-ac-table td { display: block; width: 100%; min-width: 0; }
  .fg-ac-table thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .fg-ac-table tr { padding-block: 8px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
  .fg-ac-table tr:last-child { border-bottom: 0; }
  .fg-ac-table td { padding: 5px 0; border: 0; }
  .fg-ac-table td::before { content: attr(data-label); display: block; margin-bottom: 2px; font-size: 11px; font-weight: 600; color: var(--dsw-alias-label-secondary); }
}
.fg-prewrap { white-space: pre-wrap; overflow-wrap: anywhere; }
/* 断言计数与失败行是「这条验收为什么没通过」的第一现场，用失败色让它在一屏里先跳出来。 */
.fg-ac-failed { color: var(--dsw-alias-state-error-primary); }
/* 原始输出可能很长：容器自己滚，弹窗不跟着长；分段靠 details 折叠，避免一次铺满。 */
.fg-output-view { max-height: 420px; overflow: auto; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--fg-radius-item); background: var(--dsw-alias-bg-base); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; line-height: 1.7; white-space: pre-wrap; overflow-wrap: anywhere; }
.fg-output-view pre { margin: 0; font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; }
.fg-output-view details { margin-top: 6px; }
.fg-output-view summary { cursor: pointer; color: var(--dsw-alias-label-secondary); }
.fg-diagnostics { margin-top: 10px; }
.fg-diagnostics pre { min-width: 0; margin: 0; font-size: 11px; line-height: 1.7; max-height: 24em; overflow: auto; }
.fg-hint-actions { display: flex; align-items: center; align-content: center; justify-content: flex-end; flex-wrap: wrap; gap: 6px; min-width: 0; }
.fg-hint-actions > button { flex: 0 1 auto; }
.fg-hint-test-actions { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; min-width: 0; }
.fg-hint-test-summary { color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.fg-hint-test-details { grid-column: 1 / -1; min-width: 0; overflow-wrap: anywhere; }
.fg-hint-test-details > summary { cursor: pointer; width: fit-content; }
.fg-hint-test-details-body { display: grid; gap: 6px; padding-block: 6px; }
@media (max-width: 640px) { .fg-hint-test-actions { align-items: flex-start; } }
.fg-gate-more:not([open]) { width: fit-content; max-width: 100%; }
.fg-hint-more { position: relative; align-self: center; }
.fg-hint-more > summary { padding: 3px 2px; font-size: 11px; white-space: nowrap; }
.fg-hint-more .fg-list { position: absolute; right: 0; bottom: calc(100% + 8px); z-index: 10; box-sizing: border-box; width: max-content; max-width: min(280px, 85vw); min-width: 190px; margin: 0; padding: 8px; gap: 6px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); box-shadow: var(--fg-shadow); }
.fg-hint-more .fg-hint-btn { width: 100%; text-align: left; }
.fg-hint-message { grid-column: 1 / -1; min-width: 0; width: 100%; }
/* 快捷回答区：整行占满 dock，问题一行、选项一行、自定义答案一行。
   只声明 grid-column 与内部 flex 换行，不碰 .fg-hint 的 width / max-width 契约。 */
.fg-hint-answer {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  min-width: 0;
  width: 100%;
  margin-top: 4px;
  padding-top: 10px;
  border-top: 1px solid var(--dsw-alias-border-l2);
}
.fg-hint-answer-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; min-width: 0; flex: 1 1 100%; }
.fg-hint-answer-q { flex: 1 1 auto; min-width: 0; font-weight: 600; color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
.fg-hint-answer-ctx { flex: 1 1 100%; min-width: 0; color: var(--dsw-alias-label-tertiary); overflow-wrap: anywhere; }
/* 单选保留纵向布局，多选通过独立的滚动区横向浏览。 */
.fg-hint-answer-choice-row { display: flex; align-items: flex-start; gap: 6px; min-width: 0; flex: 1 1 100%; }
.fg-hint-answer-opts { display: flex; flex-direction: column; align-items: stretch; gap: 6px; min-width: 0; width: 100%; }
.fg-hint-answer-opts > button { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; text-align: left; width: 100%; }
/* R24：原生提问投影过来的选项是 disabled 按钮——形状一致，但边框虚线提示点不动。 */
.fg-hint-answer-opt-static { cursor: default; border-style: dashed; }
.fg-hint-answer-opts-multi { flex: 1 1 0; flex-direction: row; flex-wrap: nowrap; overflow-x: auto; padding: 6px; scroll-padding-inline: 6px; }
.fg-hint-answer-opts-multi > button { flex: 0 0 auto; width: max-content; max-width: min(16em, 100%); }
.fg-hint-answer-send { flex: none; white-space: nowrap; }
.fg-hint-answer-opt-label { min-width: 0; overflow-wrap: anywhere; }
.fg-hint-answer-opt-note { min-width: 0; font-weight: 400; font-size: 11.5px; line-height: 1.5; color: var(--dsw-alias-label-tertiary); overflow-wrap: anywhere; }
.fg-hint-answer-state { flex: none; color: var(--dsw-alias-label-caption); white-space: nowrap; }
.fg-hint-answer-custom { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; flex: 1 1 100%; }
.fg-hint-answer-input { flex: 1 1 12em; min-width: 0; min-height: 30px; max-height: 9em; padding: 5px 9px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px; font: inherit; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1); resize: vertical; }
.fg-hint-answer-input:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 3px; }
/* 快捷条就地展开的确认区：摆不下一排按钮，但清单必须能摊开在这里。 */
.fg-quick-panel { display: flex; flex-direction: column; grid-column: 1 / -1; gap: 8px; width: 100%; min-width: 0; margin-top: 8px; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); overflow-wrap: anywhere; }
.fg-quick-panel .fg-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.fg-quick-panel .fg-textarea { width: 100%; box-sizing: border-box; }
.fg-quick-panel ul { margin: 4px 0 0; padding-left: 18px; }
.fg-quick-report { min-height: 0; overflow: auto; padding: 18px; }
.fg-quick-report .fg-doc { min-height: 280px; height: min(62dvh, 640px); }
.fg-quick-report .fg-doc iframe { min-height: 280px; }
.fg-quick-report .fg-item { margin-bottom: 8px; }
.fg-hint-btn { max-width: 100%; min-height: 28px; padding: 4px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px; font: inherit; font-weight: 600; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1); overflow-wrap: anywhere; cursor: pointer; }
.fg-hint-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); border-color: var(--dsw-alias-brand-primary); }
.fg-hint-btn:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 3px; }
.fg-hint-btn:disabled { color: var(--dsw-alias-label-caption); border-color: var(--dsw-alias-border-l1); background: transparent; cursor: not-allowed; }
.fg-hint-btn-primary:not(:disabled) { color: var(--dsw-alias-label-primary-foreground); border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-brand-primary); }
.fg-hint-btn-primary:hover:not(:disabled) { color: var(--dsw-alias-label-primary-foreground); border-color: var(--dsw-alias-button-primary-hover); background: var(--dsw-alias-button-primary-hover); }
.fg-hint-btn-danger:not(:disabled) { color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-secondary); background: var(--dsw-alias-interactive-bg-hover-danger); }
.fg-hint-err { flex: 1 1 100%; min-width: 0; color: var(--dsw-alias-state-warn-label); overflow-wrap: anywhere; }
.fg-hint-note { flex: 1 1 100%; min-width: 0; color: var(--dsw-alias-label-caption); overflow-wrap: anywhere; }
.fg-hint-elapsed {
  flex: none;
  white-space: nowrap;
  color: var(--dsw-alias-label-caption);
}
.fg-hint-info { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; min-width: 0; width: 100%; }
@media (max-width: 640px) {
  .fg-hint { grid-template-columns: minmax(0, 1fr); }
  .fg-hint-actions { position: relative; justify-content: flex-start; }
  .fg-hint-more { position: static; }
  /* 竖排与左对齐已是基础规则，宽窄屏行为一致，这里不再单独声明。 */
}
.fg-hint-start { justify-self: end; max-width: 100%; min-height: 32px; padding: 5px 10px; border: 1px solid var(--dsw-alias-brand-primary); border-radius: 10px; font: inherit; font-weight: 600; color: var(--dsw-alias-label-primary-foreground); background: var(--dsw-alias-brand-primary); overflow-wrap: anywhere; cursor: pointer; }
.fg-hint-start:hover { background: var(--dsw-alias-button-primary-hover); border-color: var(--dsw-alias-button-primary-hover); }
.fg-hint-start:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 3px; }
.fg-root.fg-quick-shell { display: contents; container: none; }
.fg-quick-shell dialog.fg-modal { width: 100%; height: 100%; max-width: none; max-height: none; margin: 0; border: 0; color: inherit; font: inherit; }
.fg-quick-shell dialog::backdrop { background: transparent; }
.fg-quick-shell .fg-modal-card { width: min(760px, 100%); max-height: calc(100dvh - 48px); height: auto; }
.fg-quick-content { min-height: 0; overflow: auto; padding: 20px; }
.fg-quick-content > .fg-card { padding: 0; border: 0; background: transparent; }
@media (max-width: 540px) {
  .fg-quick-shell .fg-modal { padding: 12px; }
  .fg-quick-shell .fg-modal-card { max-height: calc(100dvh - 24px); }
  .fg-quick-content { padding: 16px; }
  .fg-quick-content .fg-preset-options { grid-template-columns: minmax(0, 1fr); }
}

/* 阅读顺序：页标题 > 当前阶段或主任务 > 证据 > 低频操作。 */
.fg-root .fg-sub, .fg-root .fg-tiny { color: var(--dsw-alias-label-secondary); }
.fg-head { padding-inline: var(--fg-gutter); }
.fg-task-title, .fg-main-intro h1 { overflow-wrap: anywhere; }
.fg-main-intro { padding: 2px 0 6px; }
.fg-main-intro > :first-child { min-width: 0; }
.fg-main-intro h1 { font-size: clamp(20px, 3cqi, 30px); font-weight: 700; }
.fg-settings, .fg-gate { align-self: stretch; }
.fg-gate { background: var(--fg-surface); box-shadow: var(--fg-shadow); }
.fg-gate.ready { border-color: var(--fg-accent-border); border-block-start: 3px solid var(--fg-accent); }
.fg-settings { border-block-start: 1px solid var(--fg-line); padding-block-start: 14px; }
.fg-stage { background: var(--fg-canvas); border-color: var(--fg-line); }
.fg-stage.on { border-color: var(--fg-accent); background: var(--fg-accent-soft); }
.fg-stage.on .fg-stage-idx { border-color: transparent; background: var(--fg-surface); }
.fg-stage-top { overflow-wrap: anywhere; }
.fg-root .fg-badge { max-width: 100%; }
.fg-report-group + .fg-report-group { margin-block-start: 4px; }
.fg-dev-table th, .fg-ac-table th { background: var(--fg-canvas); color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 650; }
.fg-dev-table tbody tr:last-child td, .fg-ac-table tbody tr:last-child td { border-bottom: 0; }
.fg-decision-opt[aria-pressed="true"], .fg-hint-answer-opt[aria-pressed="true"] { box-shadow: inset 3px 0 var(--fg-accent); }
.fg-root .fg-opt-index { background: var(--fg-canvas); }
.fg-hub .fg-hub-pick { margin: 0; padding: 0; }
.fg-hub-home { gap: clamp(14px, 2cqi, 22px); }
.fg-hub-home > .fg-empty { padding: 20px; border: 1px dashed var(--fg-line); border-radius: var(--fg-radius-panel); }
.fg-hub .fg-ws-row { min-height: 124px; border-radius: var(--fg-radius-panel); }
.fg-ws-name, .fg-ws-path { min-width: 0; }
.fg-start-section, .fg-current-flow { border-color: var(--fg-accent-border); }
.fg-start-section .fg-start-brief { background: var(--fg-canvas); }
.fg-start-section > .fg-card, .fg-quick-content > .fg-card { box-shadow: none; }
.fg-flow-history > summary { min-height: 36px; padding: 2px 6px; }
.fg-flow-row { background: var(--fg-canvas); }
.fg-modal-head, .fg-workspace-rule-footer { background: var(--fg-surface); }
.fg-modal-head .fg-card-title { font-size: 16px; }
.fg-modal-tab.on { box-shadow: inset 3px 0 var(--fg-accent); }
.fg-hint-stage { border-radius: var(--fg-radius-badge); padding: 1px 8px; background: var(--fg-accent-soft); }
.fg-hint.is-waiting .fg-hint-stage { background: var(--dsw-alias-state-warn-tertiary); }
.fg-hint-btn { border-radius: var(--fg-radius-control); }
.fg-hint-answer { padding: 10px 12px; border: 1px solid var(--fg-line); border-radius: var(--fg-radius-item); background: var(--fg-canvas); }
.fg-hint-answer-opts-multi { scroll-snap-type: x proximity; }
.fg-hint-answer-opts-multi > button { scroll-snap-align: start; }
@container flowgate (max-width: 480px) {
  .fg-gate.ready { padding-inline: 12px; }
  .fg-settings { padding-block-start: 14px; }
  .fg-hub .fg-ws-row { min-height: 0; }
}
@media (max-width: 540px) {
  .fg-hint-answer { padding-inline: 8px; }
  .fg-hint-answer-choice-row { flex-wrap: wrap; }
  .fg-hint-answer-opts-multi { flex-basis: 100%; }
  .fg-hint-answer-send { margin-inline-start: auto; }
}
`

    function ensureStyles(root) {
      if (typeof document === 'undefined') return
      const target = root || document
      const existing = target.getElementById?.(STYLE_ID) || target.querySelector?.('#' + STYLE_ID)
      if (existing) {
        if (existing.textContent !== CSS_TEXT) existing.textContent = CSS_TEXT
        return
      }
      try {
        if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in target) {
          const sheets = Array.from(target.adoptedStyleSheets)
          const previous = sheets.find((sheet) => sheet.__dshFlowgateStyleId === STYLE_ID)
          if (previous) {
            if (previous.__dshFlowgateCss !== CSS_TEXT) {
              previous.replaceSync(CSS_TEXT)
              previous.__dshFlowgateCss = CSS_TEXT
            }
            return
          }
          const sheet = new CSSStyleSheet()
          sheet.replaceSync(CSS_TEXT)
          sheet.__dshFlowgateStyleId = STYLE_ID
          sheet.__dshFlowgateCss = CSS_TEXT
          target.adoptedStyleSheets = sheets.concat(sheet)
          return
        }
      } catch (error) {
        // 落到 <style> 路径，包括不支持可构造样式表的 ShadowRoot。
      }
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = CSS_TEXT
      ;(target.head || target).appendChild(style)
    }

    function styleRoot(node) {
      if (node) ensureStyles(node.getRootNode?.())
    }

    let pageId = null
    try {
      if (typeof globalThis.crypto?.randomUUID === 'function') pageId = globalThis.crypto.randomUUID()
    } catch (error) { /* 无可靠页面身份时保持未核对。 */ }

    function pageViewport() {
      const width = window.innerWidth
      const height = window.innerHeight
      return Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0 ? { width, height } : null
    }

    let clientRevision = null
    const revisionReady = (async () => {
      try {
        if (!globalThis.crypto?.subtle || typeof TextEncoder !== 'function') return
        const source = flowgateFactory.toString().replaceAll('\r\n', '\n')
        const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))
        clientRevision = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
      } catch (error) {
        // 无 WebCrypto 或函数字符串不可用时保持未核对，不生成替代指纹。
      }
    })()

    // -----------------------------------------------------------------------
    // 数据层：客户端只拉取 + 渲染 + 回调，流程逻辑全在宿主
    // -----------------------------------------------------------------------

    // 状态同步的三条硬规矩（G10）：
    // 1. 每个请求发号，号比已应用的旧就丢弃——迟到的旧响应绝不能盖掉更新的状态。
    // 2. 「连不上宿主端」和「你刚才那个操作失败了」是两个抽屉，拉取成功只清前者。
    // 3. 每个请求都有超时；失败按退避重排下一轮，用户随时可以点「立即重试」。
    const POLL_TIMEOUT_MS = 8000
    const ACTION_TIMEOUT_MS = 15000
    // 面板里的每次点击（加工作区、读历史、存规则）都走 POST：它们没有轮询兜底，
    // 卡住一次就是按钮永久变灰，所以也必须带超时。
    const POST_TIMEOUT_MS = 15000
    // 打开历史流程详情也是面板里的一次点击，同样必须有截止时间：
    // 这条路径原来连超时都没有，卡住就只能关掉面板重开。
    const FLOW_TIMEOUT_MS = 15000
    // 找会话走的是宿主 API，不是我们自己的 fetch：卡住时连超时都没有，
    // 按钮就永远停在「正在启动…」。这里给它一个截止时间。
    const SESSION_RESOLVE_TIMEOUT_MS = 5000
    // 第一次失败就退回 POLL_MS，之后 3/6/12/30 秒封顶：网断了不该还在每 1.5 秒打一次宿主。
    const BACKOFF_MS = [POLL_MS, 3000, 6000, 12000, 30000]

    // 会话缓存的两道闸（G17）：
    // 1. 最后一个订阅者离开后不立刻删——用户常常切出去瞄一眼再切回来，
    //    立刻删会让界面闪一下「正在连接宿主端…」再重拉。冷藏 60 秒，期间回来直接复活。
    // 2. 光靠时间不够：一分钟内连开 30 个会话照样涨。再按「最久没被看」淘汰，最多留 12 个。
    const SESSION_RETIRE_MS = 60000
    const SESSION_RETIRE_RECHECK_MS = 5000
    const MAX_CACHED_SESSIONS = 12

    // 浏览器里定时器一定有；但客户端 bundle 也会被塞进没有定时器的沙箱里跑，
    // 那里直接调用会抛 ReferenceError 把整块界面带崩。统一走这两个包装，缺了就退化成「不自动轮询」。
    function after(delay, fn) {
      if (typeof setTimeout !== 'function') return null
      return setTimeout(fn, delay)
    }
    function cancel(timer) {
      if (timer && typeof clearTimeout === 'function') clearTimeout(timer)
    }

    const EMPTY = { view: null, error: null, actionError: null, connError: null, retryCount: 0, retryInMs: 0 }

    /** sessionId → 对外快照 { view, error, actionError, connError, retryCount, retryInMs } */
    const entries = new Map()
    const sessionActions = new Set()
    const sessionActionListeners = new Map()
    let requestSequence = 0
    /** sessionId → 内部状态（序号、在飞标记、重试计数）；对外只经 entries 暴露 */
    const states = new Map()
    /** sessionId → Set<listener> */
    const listeners = new Map()
    /** sessionId → 下一轮拉取的定时器（递归 setTimeout，不是固定周期） */
    const timers = new Map()
    /** sessionId → 冷藏倒计时的定时器：最后一个订阅者走了才开始走表 */
    const retirements = new Map()

    function emit(sessionId) {
      const set = listeners.get(sessionId)
      if (!set) return
      for (const fn of Array.from(set)) {
        // 一个订阅者出错不该拖垮数据层：publish 是所有写路径的必经之地，
        // 它一抛，调用方后面的复位逻辑就跟着断，按钮就永远停在忙碌态。
        try { fn() } catch (error) { console.warn('[dsh-flowgate] 状态订阅者出错：' + (error?.message ?? String(error))) }
      }
    }

    function stateOf(sessionId) {
      let state = states.get(sessionId)
      if (!state) {
        state = { view: null, actionError: null, connError: null, seq: 0, appliedSeq: 0, viewRevision: 0, viewInstance: null, pulling: false, actions: 0, retryCount: 0, retryInMs: 0, forcePending: false }
        states.set(sessionId, state)
      }
      return state
    }

    /**
     * 把内部状态摊成对外快照并通知订阅者。
     * error 是两种错误的合并，只给「现在能不能提交」这类判断用；界面要分开说就取两个具体字段。
     */
    function publish(sessionId) {
      const state = stateOf(sessionId)
      // 先删再设：Map 保持插入顺序，最近一次写入排到最后，
      // 淘汰时从表头挑就是「最久没被看过的那个」，LRU 不用另建结构。
      entries.delete(sessionId)
      entries.set(sessionId, {
        view: state.view,
        error: state.actionError ?? state.connError,
        actionError: state.actionError,
        connError: state.connError,
        retryCount: state.retryCount,
        retryInMs: state.retryInMs,
      })
      emit(sessionId)
    }

    /** 领一个号。全局自增，用来排「本机事实」（错误文案、重试计数）的先后。 */
    let seqCounter = 0
    function nextSeq(sessionId) {
      const state = stateOf(sessionId)
      seqCounter += 1
      state.seq = seqCounter
      return seqCounter
    }

    /**
     * 视图自带的修订号：宿主处理完请求、生成视图时领的号。
     *
     * 判新旧只能用服务端的号，不能用本机的到达顺序：两个操作并发时，网络完全可以
     * 让「后处理的」先回包、「先处理的」后回包；谁最后到达并不代表谁更新，
     * 按到达顺序收就会退回旧状态。宿主没给（老宿主、测试替身）时返回 null，
     * 调用方退回按本机序号判。
     */
    function revisionOf(view) {
      const revision = view?.revision
      return typeof revision === 'number' && Number.isFinite(revision) ? revision : null
    }

    /**
     * 唯一写入口。
     *
     * 带视图的更新按宿主的修订号判新旧：号小的整条丢弃，绝不覆盖更新的状态。
     * 不带视图的更新（错误文案、重试计数）是本机事实，按本机序号判——它们描述的是
     * 「这台机器第几次请求的结果」，与宿主处理请求的顺序无关。
     */
    function applyUpdate(sessionId, seq, patch) {
      const state = stateOf(sessionId)
      const hasView = Object.prototype.hasOwnProperty.call(patch, 'view')
      const revision = hasView ? revisionOf(patch.view) : null
      if (revision !== null) {
        // 宿主换了实例（重启 / 插件重载）：号从 0 重新数，旧的比较基准必须先清零，
        // 否则新号永远小于旧号，界面会卡在最后一次成功的那份视图上。
        const instance = typeof patch.view?.instanceId === 'string' ? patch.view.instanceId : null
        if (instance && state.viewInstance !== instance) {
          state.viewInstance = instance
          state.viewRevision = 0
        }
        if (revision < state.viewRevision) {
          // 视图本身是旧的，整块不采纳；但同一个 patch 里的本机事实（错误文案、连接状态、
          // 重试计数）与该视图的新旧无关。一起丢掉会出两种假象：一次成功的拉取因为视图
          // 更旧而清不掉「连不上」，一次成功的操作清不掉上一次的失败提示。
          const facts = {}
          for (const key of Object.keys(patch)) if (key !== 'view') facts[key] = patch[key]
          if (!Object.keys(facts).length) return false
          if (seq < state.appliedSeq) return false
          state.appliedSeq = seq
          Object.assign(state, facts)
          publish(sessionId)
          return false
        }
        state.viewRevision = revision
        // 本地事实的栅栏也要往前推：否则一次更早发出的请求失败，会按旧号把
        // 连接状态、重试计数写回去，而此刻视图其实已经是新的了。
        state.appliedSeq = Math.max(state.appliedSeq, seq)
      } else {
        if (seq < state.appliedSeq) return false
        state.appliedSeq = seq
      }
      Object.assign(state, patch)
      publish(sessionId)
      return true
    }

    /**
     * 一次请求的唯一出口：发起、读正文、解析，全在同一次截止时间内。
     *
     * 为什么不能只包住 fetch：Response 在响应头到达时就 resolve 了，正文是之后才读的。
     * 只给 fetch 挂计时器，正文停滞时计时器已经在 finally 里取消，请求会永久挂着——
     * 轮询不再安排下一轮，按钮停在忙碌态，界面只剩转圈。
     *
     * 为什么到点还要 race 而不只靠 abort：abort 能否真打断正文取决于宿主 fetch 的实现。
     * 到点先由 race 给出结论，abort 只负责尽力让传输停下；两件都做，界面才一定恢复。
     *
     * 返回 { ok, status, data }，非 2xx 不抛：有的调用方要报 HTTP 码，有的要取 data.error。
     */
    async function fetchJson(url, init, timeoutMs) {
      const controller = typeof AbortController === 'function' ? new AbortController() : null
      // 调用方自己的 signal（组件卸载、用户点取消）和超时是两个独立的中断源。
      // 老写法在 AbortSignal.any 不可用时会整个丢掉超时信号，那条路径其实没有超时；
      // 这里改成把调用方的 abort 转发给 controller，永远只有一个 signal，两个中断源都生效。
      const given = init && init.signal ? init.signal : null
      let detach = null
      if (controller && given) {
        if (given.aborted) controller.abort()
        else if (typeof given.addEventListener === 'function') {
          const forward = () => controller.abort()
          given.addEventListener('abort', forward)
          detach = () => given.removeEventListener('abort', forward)
        }
      }
      const signal = controller ? controller.signal : given
      const timeoutError = () => {
        // 文案换成人话，但 name 必须保留 AbortError：上层（例如标题生成）
        // 靠它区分「被取消 / 超时」与「宿主不可用」，换掉 name 就全被记成后者了。
        const reason = new Error(given && given.aborted
          ? '请求已取消'
          : '宿主端 ' + Math.round(timeoutMs / 1000) + ' 秒没有响应')
        reason.name = 'AbortError'
        return reason
      }
      let timer = null
      // 没有 setTimeout 的环境（客户端 bundle 也会被塞进沙箱里跑）退化成不设截止时间，
      // 与改造前一样只是不自动恢复，而不是把整块界面带崩。
      const deadline = typeof setTimeout === 'function'
        ? new Promise((_, reject) => {
          timer = after(timeoutMs, () => {
            try { if (controller) controller.abort() } catch (error) { /* 没有 abort 就只靠 race 收网 */ }
            reject(timeoutError())
          })
        })
        : null
      const work = (async () => {
        const request = { ...init }
        if (signal) request.signal = signal
        const res = await fetch(url, request)
        // 正文读取留在同一个截止时间里：这一步才是响应头到了之后会永久挂住的地方。
        // 成功响应必须能解析（解析不了就是失败，不能当成「没有数据」）；
        // 错误响应保住状态码即可，正文读不到不该把「宿主返回 HTTP 503」盖成解析错误。
        const data = res.ok ? await res.json() : await res.json().catch(() => null)
        return { ok: res.ok, status: res.status, data }
      })()
      try {
        return deadline ? await Promise.race([work, deadline]) : await work
      } catch (error) {
        // 到点后 work 可能还在跑（宿主 fetch 不认 abort 时它会一直等）：
        // 挂一个吞掉的处理器，免得它稍后抛错变成 unhandled rejection。
        void work.catch(() => {})
        if (error?.name === 'AbortError') throw timeoutError()
        if (error?.name === 'SyntaxError') throw new Error('宿主返回的正文无法解析')
        throw error
      } finally {
        cancel(timer)
        if (detach) detach()
      }
    }

    /**
     * 写操作的唯一出口：置位、跑完、必定复位，失败必定说出来。
     *
     * 忙碌标记（G16）：原来每个调用点都手写「setBusy(true) → await → setBusy(false)」三件套，
     * 中间任何一个 await 抛错，第三行就永远执行不到：按钮变灰后再也回不来。
     *
     * 失败提示（G15）：原来调用点各自决定要不要把 act 的返回值写进界面，
     * 不写的地方就变成「点了没反应」——用户分不清是被拒了还是坏了。
     * 现在 report 是必填形参：要提示就传 setError，确实不该提示的传 null。
     *
     * 返回值是「这次操作有没有成功」：确认按钮靠它决定收不收起确认态，
     * 收起等于告诉用户「办好了」，失败还收起就是撒谎。
     *
     * 换题时的那种清零不走这里：那是重置，不是一次操作。
     */
    async function runAction(setBusy, report, fn) {
      if (setBusy(true) === false) return false
      try {
        const failure = await fn()
        if (!failure) return true
        if (typeof report === 'function') report(failure)
        return false
      } finally {
        setBusy(false)
      }
    }

    function newRequestId() {
      return globalThis.crypto?.randomUUID?.() ?? 'fg-' + Date.now().toString(36) + '-' + (++requestSequence).toString(36) + '-' + Math.random().toString(36).slice(2)
    }

    // 同会话的工作台、快捷栏和弹层共用同步锁。React 的 disabled 要等下一次渲染，
    // 事件处理器也必须在真正发请求前检查锁。
    function useSessionAction(sessionId) {
      const [, refresh] = useState(0)
      useEffect(() => {
        const sync = () => refresh((value) => value + 1)
        const listeners = sessionActionListeners.get(sessionId) || new Set()
        sessionActionListeners.set(sessionId, listeners)
        listeners.add(sync)
        sync()
        return () => {
          listeners.delete(sync)
          if (listeners.size === 0) sessionActionListeners.delete(sessionId)
        }
      }, [sessionId])
      const setBusy = (busy) => {
        if (busy) {
          if (sessionActions.has(sessionId)) return false
          sessionActions.add(sessionId)
        } else {
          sessionActions.delete(sessionId)
        }
        for (const sync of sessionActionListeners.get(sessionId) || []) sync()
        return true
      }
      return [sessionActions.has(sessionId), setBusy]
    }

    function PauseControl({ sessionId, view, compact = false }) {
      const [busy, setBusy] = useSessionAction(sessionId)
      const [error, setError] = useState(null)
      const request = useRef(null)
      const descriptor = view.actions?.pauseControl
      const key = descriptor ? JSON.stringify([sessionId, descriptor]) : null
      const current = useRef(key)
      current.current = key
      if (!descriptor) return null
      const paused = descriptor.action === 'resume'
      const label = paused ? '恢复流程' : '暂停流程'
      const submit = () => {
        if (current.current !== key || sessionActions.has(sessionId)) return
        if (request.current?.key !== key) request.current = { key, id: newRequestId() }
        const pending = request.current
        setError(null)
        void runAction(setBusy, (message) => setError({ key, message }), async () => {
          const failure = await act(sessionId, descriptor.action, { ...descriptor.payload, requestId: pending.id }, () => {
            if (request.current === pending) request.current = null
          })
          if (!failure && request.current === pending) request.current = null
          return failure
        })
      }
      const button = compact
        ? h('button', { type: 'button', className: 'fg-hint-btn', disabled: busy, onClick: submit }, label)
        : h(Btn, { tone: paused ? 'primary' : 'quiet', disabled: busy, onClick: submit }, label)
      return h(react.Fragment, null, button, error?.key === key
        ? h('span', { className: compact ? 'fg-hint-err' : 'fg-err', role: 'alert' }, error.message) : null)
    }

    /** 不需要把失败写进界面的操作（调用方自己接错误，比如 postJson 抛错）。 */
    function runBusy(setBusy, fn) {
      return runAction(setBusy, null, fn)
    }

    /**
     * 回到需求分析：这是唯一能清空 scope 的入口，工作台与快捷栏必须走同一条路。
     *
     * 退回单的 trigger / reason / note / evidence 在这里一次算清：
     * 有待补命令时，用户回 S1 多半是为了把被拒的命令批进来，
     * 声明成 user 会让 byTrigger 少计一次 command-denied（G28）。
     */
    function backToScopeExtra(view) {
      const pending = Array.isArray(view.pendingCommands) ? view.pendingCommands : []
      if (!pending.length) return { trigger: 'user' }
      return {
        trigger: 'command-denied',
        reason: 'scope-commands-missing',
        note: '命令清单缺少：' + pending.map((entry) => entry.command).join('、'),
        evidence: pending.map((entry) => entry.command),
      }
    }

    /**
     * 破坏性操作的两个入口之一：放弃流程。
     * 失败时确认态必须留着——关掉确认等于告诉用户「办好了」，而流程其实还在跑（G15）。
     */
    function cancelConfirmation(view) {
      return { reason: '用户在工作台放弃这次流程', expected: { flowId: view.id, stage: view.stage, revision: view.rollbackRevision } }
    }

    async function requestCancel(sessionId, setBusy, report, confirmation) {
      let stale = false
      const ok = await runAction(setBusy, report, () => act(sessionId, 'cancel', confirmation, () => { stale = true }))
      return ok || stale
    }

    /**
     * 破坏性操作的另一个入口：回到需求分析调整 scope。
     *
     * 这里只管「怎么发」，不管「要不要问」：二次确认由界面上的 ConfirmButton 负责。
     * 回退会清空 scope 与对齐确认，服务端只接受和首次点击所见轮次匹配的确认。
     */
    async function requestBackToScope(confirmation, gate) {
      let stale = false
      const ok = await gate('back', 'S1', confirmation, () => { stale = true })
      // 已经过期的确认无法重试。操作错误仍照常提示，普通失败则保留确认态。
      return ok || stale
    }

    function gateIdOf(request) {
      return request?.id || undefined
    }

    function backToScopeConfirmation(view) {
      return {
        ...backToScopeExtra(view),
        gateId: gateIdOf(view.gate?.request),
        expected: { flowId: view.id, stage: view.stage, revision: view.rollbackRevision },
      }
    }

    /** 给不归我们管的 Promise（宿主 API）加一个截止时间：超时当失败，别让界面无限等。 */
    function withTimeout(promise, timeoutMs, message) {
      return new Promise((resolve, reject) => {
        const timer = after(timeoutMs, () => reject(new Error(message)))
        Promise.resolve(promise).then(
          (value) => { cancel(timer); resolve(value) },
          (error) => { cancel(timer); reject(error) },
        )
      })
    }

    function backoffOf(retryCount) {
      return BACKOFF_MS[Math.min(Math.max(retryCount, 1), BACKOFF_MS.length) - 1]
    }

    /** 排下一轮拉取。没有订阅者就不排：面板关掉后不留空转的定时器。 */
    function schedulePull(sessionId, delay) {
      cancel(timers.get(sessionId))
      timers.delete(sessionId)
      const set = listeners.get(sessionId)
      if (!set || set.size === 0) return
      const state = stateOf(sessionId)
      const changed = state.retryInMs !== delay
      state.retryInMs = delay
      // 「N 秒后再试」要跟着排期走，否则界面会停在上一次的秒数上。
      if (changed) publish(sessionId)
      const timer = after(delay, () => { timers.delete(sessionId); void pull(sessionId) })
      if (timer !== null) timers.set(sessionId, timer)
    }

    async function pull(sessionId, options) {
      const state = stateOf(sessionId)
      const force = options?.force === true
      // 已经在飞：由它结束时负责排下一轮，这里不再叠一个请求。
      // 但「强制」不能就这么吞掉：用户点「刷新」「立即重试」时，卡住的那次请求
      // 可能还要等好几秒，点下去毫无反应会被当成坏掉。记一笔，等它结束立刻补一次。
      if (state.pulling) {
        if (force) state.forcePending = true
        return
      }
      // 操作在飞时也照常拉：判新旧靠视图自带的修订号，迟到的旧快照不会被当成新的，
      // 也不该把轮询整个停掉——否则 Agent 在这几秒里换了问题，界面要等操作结束才看得见。
      state.pulling = true
      const seq = nextSeq(sessionId)
      let delay = POLL_MS
      try {
        const viewport = pageViewport()
        const revisionQuery = clientRevision ? '&clientRevision=' + encodeURIComponent(clientRevision) : ''
        const pageQuery = pageId && viewport
          ? '&pageId=' + encodeURIComponent(pageId) + '&viewportWidth=' + viewport.width + '&viewportHeight=' + viewport.height
          : ''
        const { ok, status, data: view } = await fetchJson(API + '/state?sessionId=' + encodeURIComponent(sessionId) + revisionQuery + pageQuery, {
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
        }, POLL_TIMEOUT_MS)
        if (!ok) throw new Error('宿主返回 HTTP ' + status)
        // 成功只清连接错误。操作失败的文案留在原处，等用户处理或下一次操作成功。
        applyUpdate(sessionId, seq, { view, connError: null, retryCount: 0 })
      } catch (error) {
        const message = error?.message ?? String(error)
        if (applyUpdate(sessionId, seq, { connError: message, retryCount: state.retryCount + 1 })) delay = backoffOf(state.retryCount)
      } finally {
        state.pulling = false
        // 在飞期间攒下的强制刷新优先：它代表用户当下看到的还是旧状态。
        if (state.forcePending) {
          state.forcePending = false
          void pull(sessionId, { force: true })
        } else {
          schedulePull(sessionId, delay)
        }
      }
    }

    /** 用户点「立即重试」：清掉退避立刻重来一次，并把号往前推。 */
    function retryPull(sessionId) {
      const state = stateOf(sessionId)
      state.retryCount = 0
      cancel(timers.get(sessionId))
      timers.delete(sessionId)
      publish(sessionId)
      void pull(sessionId, { force: true })
    }

    /**
     * 拉一条流程自己的只读视图（历史详情用）。
     *
     * 不走 entries：那张表的键是 sessionId，只能放「这个会话现在这条」，
     * 把历史流程塞进去会把当前视图挤掉。历史详情由组件自己持有这份结果。
     */
    async function pullFlow(sessionId, flowId, workspaceId) {
      const viewport = pageViewport()
      const revisionQuery = clientRevision ? '&clientRevision=' + encodeURIComponent(clientRevision) : ''
      const pageQuery = pageId && viewport
        ? '&pageId=' + encodeURIComponent(pageId) + '&viewportWidth=' + viewport.width + '&viewportHeight=' + viewport.height
        : ''
      const workspaceQuery = typeof workspaceId === 'string' && workspaceId ? '&workspaceId=' + encodeURIComponent(workspaceId) : ''
      const { ok, status, data } = await fetchJson(API + '/state?sessionId=' + encodeURIComponent(sessionId)
        + '&flowId=' + encodeURIComponent(flowId) + workspaceQuery + revisionQuery + pageQuery, {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      }, FLOW_TIMEOUT_MS)
      if (!ok) throw new Error(data?.error || '宿主返回 HTTP ' + status)
      return data
    }

    // 仅在独立脚本显式调用时测量；参照元素由调用者指定，不扫描宿主私有结构。
    async function inspectLayout({ sessionId, element = '.fg-hint', references = [], tolerancePx = 1 } = {}) {
      await revisionReady
      if (sessionId) await pull(sessionId)
      const runtime = entries.get(sessionId)?.view?.runtime || null
      const version = entries.get(sessionId)?.view?.snapshot?.id || null
      const result = { clientRevision, pageId, runtime, version, evidenceId: null, viewport: null, measurements: [], status: 'uncovered', reason: '' }
      const uncovered = (reason) => ({ ...result, reason })
      if (!sessionId) return uncovered('必须明确指定真实任务的 sessionId。')
      if (typeof document === 'undefined' || typeof window.getComputedStyle !== 'function') return uncovered('当前环境没有浏览器布局测量能力。')
      const viewport = pageViewport()
      result.viewport = viewport ? { ...viewport, devicePixelRatio: window.devicePixelRatio } : null
      if (entries.get(sessionId)?.connError) return uncovered('无法获取当前任务的页面版本核对结果。')
      if (!clientRevision || runtime?.status !== 'verified' || runtime.clientRevision !== clientRevision || runtime.expectedClientRevision !== clientRevision) return uncovered('页面版本尚未核对，无法记录有效布局证据。')
      if (!pageId || runtime.pageId !== pageId) return uncovered('当前页面实例身份尚未核对，无法记录有效布局证据。')
      if (!viewport || runtime.viewport?.width !== viewport.width || runtime.viewport?.height !== viewport.height) return uncovered('运行版本的视口与当前实测视口不一致，无法记录有效布局证据。')
      if (!version) return uncovered('当前任务缺少快照版本，无法保存布局采集回执。')
      if (!Number.isFinite(tolerancePx) || tolerancePx < 0) return uncovered('tolerancePx 必须是非负有限数值。')
      if (!Array.isArray(references) || !references.length) return uncovered('必须明确指定真实任务和目标参照元素。')
      try {
        const targets = typeof element === 'string'
          ? Array.from(document.querySelectorAll(element)).filter((node) => node.closest?.('[data-fg-session-id]')?.getAttribute('data-fg-session-id') === sessionId)
          : [element]
        if (targets.length !== 1) return uncovered('目标必须唯一匹配指定任务的真实元素。')
        const target = targets[0]
        if (!target || target.closest?.('[data-fg-session-id]')?.getAttribute('data-fg-session-id') !== sessionId) return uncovered('找不到指定任务的目标元素。')
        const root = target.getRootNode?.() || document
        const measure = (node) => {
          if (!node?.getBoundingClientRect || node.isConnected === false) return null
          const style = window.getComputedStyle(node)
          const rect = node.getBoundingClientRect()
          if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return null
          return Number.isFinite(rect.left) && Number.isFinite(rect.right) && rect.right > rect.left ? rect : null
        }
        const bounds = measure(target)
        if (!bounds) return uncovered('目标元素没有有效的可见布局测量。')
        for (const reference of references) {
          if (!reference?.name || typeof reference.selector !== 'string' || !reference.selector.trim()) return uncovered('每个参照都必须提供名称和明确的 selector。')
          const nodes = Array.from(root.querySelectorAll(reference.selector))
          if (nodes.length !== 1 || nodes[0] === target) return uncovered('参照 ' + reference.name + ' 必须唯一匹配其他真实元素。')
          const rect = measure(nodes[0])
          if (!rect) return uncovered('参照 ' + reference.name + ' 没有有效的可见布局测量。')
          result.measurements.push({ element: typeof element === 'string' ? element : target.tagName || 'element', reference: reference.name,
            left: bounds.left, right: bounds.right, referenceLeft: rect.left, referenceRight: rect.right })
        }
        const pass = result.measurements.every((item) => Math.abs(item.left - item.referenceLeft) <= tolerancePx && Math.abs(item.right - item.referenceRight) <= tolerancePx)
        const { ok, status, data } = await fetchJson(API + '/action', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ sessionId, action: 'layout-evidence', payload: { version, pageId, clientRevision, viewport, measurements: result.measurements } }),
        }, POST_TIMEOUT_MS)
        if (!ok) return uncovered('布局采集回执保存失败：宿主返回 HTTP ' + status)
        const receipt = data?.layoutEvidence
        if (!receipt?.id || receipt.version !== version || receipt.pageId !== pageId || receipt.clientRevision !== clientRevision ||
            receipt.viewport?.width !== viewport.width || receipt.viewport?.height !== viewport.height) return uncovered('布局采集回执缺失或与本次页面、版本、视口不一致。')
        if (pageViewport()?.width !== viewport.width || pageViewport()?.height !== viewport.height) return uncovered('保存采集回执期间视口已变化，请重新测量。')
        return { ...result, evidenceId: receipt.id, status: pass ? 'pass' : 'fail', reason: pass ? '真实 DOM 两侧边界在允许误差内。' : '真实 DOM 两侧边界超过允许误差。' }
      } catch (error) {
        return uncovered('浏览器测量未完成：' + (error?.message || String(error)))
      }
    }

    window.__DSH_FLOWGATE_DIAGNOSTICS__ = Object.freeze({ pageId, inspectLayout, cachedSessions })

    // -----------------------------------------------------------------------
    // 会话退休：登记簿上有人进来，走的时候也得划掉（G17）
    //
    // 原来 entries / states / listeners 只写不删：每个瞄过一眼的会话都留一份完整
    // view（对齐确认、评审报告、测试报告），页面越用越沉，而且不会自行恢复。
    // 现在两道闸：离开后冷藏 60 秒（切回来直接复活），以及总量最多 12 个。
    // -----------------------------------------------------------------------

    /** 这个会话还有没有在飞的活。删掉正在跑的会话，回包一到又会被重建，白删一场。 */
    function hasWorkInFlight(sessionId) {
      const state = states.get(sessionId)
      return Boolean(state && (state.pulling || state.actions > 0))
    }

    /**
     * 只丢「重」的那部分：视图、状态、订阅、定时器。
     * 淘汰超额缓存走这里——用户输入（草稿、提交锁）不因为「缓存太满」被顺手抹掉，
     * 那属于用户的东西，等冷藏到点、确认没人再要了才清。
     */
    function evictSession(sessionId) {
      cancel(retirements.get(sessionId))
      retirements.delete(sessionId)
      cancel(timers.get(sessionId))
      timers.delete(sessionId)
      entries.delete(sessionId)
      states.delete(sessionId)
      listeners.delete(sessionId)
    }

    /**
     * 彻底忘掉一个会话：几张表里属于它的那几格一起清。
     * quickStarts / quickDrafts 定义在本文件后面，函数声明会提升，调用时早已初始化。
     */
    function forgetSession(sessionId) {
      evictSession(sessionId)
      quickStarts.delete(sessionId)
      quickDrafts.delete(sessionId)
    }

    /** 回来就用：冷藏作废，免得倒计时到点把正在用的状态删掉。 */
    function reviveSession(sessionId) {
      const timer = retirements.get(sessionId)
      if (timer === undefined) return
      cancel(timer)
      retirements.delete(sessionId)
    }

    /** 超出上限就从表头淘汰，跳过还有人看着的、还有活没干完的。 */
    function evictOverflow() {
      if (entries.size <= MAX_CACHED_SESSIONS) return
      for (const sessionId of Array.from(entries.keys())) {
        if (entries.size <= MAX_CACHED_SESSIONS) break
        const set = listeners.get(sessionId)
        if ((set && set.size > 0) || hasWorkInFlight(sessionId)) continue
        evictSession(sessionId)
      }
    }

    /**
     * 最后一个订阅者走了：先冷藏，到点还没人回来才真删。
     * 到点时若还有在飞的请求，隔一会儿再看——那次回包马上要落地，现在删会被重建。
     */
    function scheduleRetire(sessionId, delay = SESSION_RETIRE_MS) {
      if (retirements.has(sessionId)) return
      const timer = after(delay, () => {
        retirements.delete(sessionId)
        const set = listeners.get(sessionId)
        if (set && set.size > 0) return
        if (hasWorkInFlight(sessionId)) {
          scheduleRetire(sessionId, SESSION_RETIRE_RECHECK_MS)
          return
        }
        forgetSession(sessionId)
      })
      if (timer !== null) retirements.set(sessionId, timer)
    }

    /** 诊断用：现在缓存了哪些会话、各被几个组件看着。测试靠它断言「不涨回去」。 */
    function cachedSessions() {
      return Array.from(entries.keys()).map((sessionId) => {
        const state = states.get(sessionId)
        return {
          sessionId,
          listeners: listeners.get(sessionId)?.size ?? 0,
          pulling: Boolean(state?.pulling),
          actions: state?.actions ?? 0,
          retiring: retirements.has(sessionId),
        }
      })
    }

    function subscribe(sessionId, fn) {
      // 没有 sessionId 就没有可问的状态：不发无主请求，不起空转的轮询，
      // 也不在 listeners 里留下一个空键。
      if (!sessionId) return () => {}
      // 回来了：冷藏作废，这个会话立刻恢复成「正在被看」。
      reviveSession(sessionId)
      let set = listeners.get(sessionId)
      if (!set) {
        set = new Set()
        listeners.set(sessionId, set)
      }
      set.add(fn)
      // 首个订阅者进来先拉一次，之后由 schedulePull 按「成功 1.5 秒 / 失败退避」递归排期。
      if (!timers.has(sessionId) && !stateOf(sessionId).pulling) void pull(sessionId)
      return () => {
        set.delete(fn)
        if (set.size === 0) {
          cancel(timers.get(sessionId))
          timers.delete(sessionId)
          // 空键也要删：只删集合里的函数、把键留着，等于「谁来过」这件事永远记着，
          // 这张表就成了只增不减的第二处泄漏。
          listeners.delete(sessionId)
          scheduleRetire(sessionId)
          evictOverflow()
        }
      }
    }

    function useEntry(sessionId) {
      const [snapshot, setState] = useState(() => ({ sessionId, entry: entries.get(sessionId) || EMPTY }))
      useEffect(() => {
        let alive = true
        const sync = () => { if (alive) setState({ sessionId, entry: entries.get(sessionId) || EMPTY }) }
        sync()
        const unsubscribe = subscribe(sessionId, sync)
        return () => { alive = false; unsubscribe() }
      }, [sessionId])
      // 切会话的首帧先核对归属；不能等 effect 才清掉上一会话的视图。
      return snapshot.sessionId === sessionId ? snapshot.entry : entries.get(sessionId) || EMPTY
    }

    /** 提交一次按钮操作；返回错误文案或 null。 */
    async function act(sessionId, action, payload, onRollbackStale) {
      const state = stateOf(sessionId)
      // 视图的新旧由宿主在响应里带的 revision 说了算，与回包先后无关：
      // 两个操作并发时，晚到的那份可能是「先被处理」的旧状态，按到达顺序收就会退回旧状态。
      // 下面领的本机号只用于错误文案这类本地事实的先后。
      state.actions += 1
      try {
        const { requestId, ...actionPayload } = payload || {}
        const { ok, status, data } = await fetchJson(API + '/action', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId, action, payload: actionPayload, requestId }),
        }, ACTION_TIMEOUT_MS)
        if (!ok) {
          if (status === 409 && ['rollback-stale', 'action-stale', 'gate-stale', 'preset-stale'].includes(data?.code)) onRollbackStale?.()
          throw new Error(data?.error || '宿主返回 HTTP ' + status)
        }
        // 正文读不到就等于不知道宿主到底办没办成：以前 .catch(() => null) 把它当成
        // 「没有状态返回」，补拉一次就按成功收尾，按钮复位、确认态收起，全是假象。
        if (!data || typeof data !== 'object') throw new Error('宿主没有返回操作结果，无法确认是否成功')
        if (data && typeof data === 'object' && 'active' in data) {
          // 操作成功就清掉上一次的操作失败提示：那条提示已经过时了。
          applyUpdate(sessionId, nextSeq(sessionId), { view: data, actionError: null, connError: null, retryCount: 0 })
        } else {
          void pull(sessionId, { force: true })
        }
        return null
      } catch (error) {
        const message = error?.message ?? String(error)
        // 只写操作抽屉：随后的补拉即使成功，也碰不到这里。
        // act 的契约是「返回文案，绝不抛」：这条兜底必须自己也不抛，
        // 否则调用方拿不到文案，还会把已经拿到的状态一起丢掉。
        try {
          applyUpdate(sessionId, nextSeq(sessionId), { actionError: message })
          // 失败时宿主可能已经改过状态（例如拒绝批准时顺手记下了体检缺口）：
          // 只留旧 view 会让界面一直按旧数据渲染，用户永远看不到那个确认按钮。
          void pull(sessionId, { force: true })
        } catch (secondary) {
          console.warn('[dsh-flowgate] 操作失败后写状态也失败了：' + (secondary?.message ?? String(secondary)))
        }
        return message
      } finally {
        state.actions -= 1
      }
    }

    /**
     * 左侧栏面板的数据层。
     * 面板拿不到 sessionId，也不能假设宿主里的工作区都归它管：
     * 名单由用户在面板里逐个添加，宿主只按名单读盘。
     */
    async function postJson(path, body, init) {
      // init 只接受 signal：method/headers/body 由这里说了算，调用方传错也覆盖不掉请求语义。
      // 带超时：面板里的每次点击都走这条路，卡住一次按钮就永久变灰。
      const { ok, status, data } = await fetchJson(API + path, {
        credentials: 'same-origin',
        ...(init && init.signal ? { signal: init.signal } : {}),
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      }, POST_TIMEOUT_MS)
      if (!ok) {
        const error = new Error(data?.error || '宿主返回 HTTP ' + status)
        error.code = data?.code
        throw error
      }
      return data
    }

    /** 名单里有什么。空数组就是「用户还没添加过任何工作区」。 */
    async function pullMembers() {
      const data = await postJson('/hub/members', {})
      return {
        members: Array.isArray(data?.members) ? data.members : [],
        revision: data?.revision ?? null,
        file: typeof data?.file === 'string' ? data.file : null,
      }
    }

    /** 把一个目录加进名单；宿主顺带返回它已有的任务与规则。 */
    async function addMember(path, revision) {
      return postJson('/hub/add', { path, revision })
    }

    /** 只从名单里拿掉，不动那个目录里的任何文件。 */
    async function removeMember(workspaceId, revision) {
      return postJson('/hub/remove', { workspaceId, revision })
    }

    // -----------------------------------------------------------------------
    // 原子组件
    // -----------------------------------------------------------------------

    function Icon({ name, size }) {
      const paths = {
        workbench: 'M5 3h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z M15 3h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z M5 15h4a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2Z M17 15v6 M14 18h6',
        folder: 'M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z M3 10h18',
        arrow: 'M5 12h14 M13 6l6 6-6 6',
        back: 'M19 12H5 M11 6l-6 6 6 6',
        spark: 'm12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z',
        settings: 'M4 7h16 M4 17h16 M8 4v6 M16 14v6',
        history: 'M3 4v5h5 M3.5 9a9 9 0 1 1 .8 8 M12 7v5l3 2',
        bolt: 'm13 2-9 12h7l-1 8 10-12h-7l1-8Z',
        shield: 'm12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z M8 12l3 3 5-6',
        refresh: 'M20 7v5h-5 M4 17v-5h5 M6.1 7a7 7 0 0 1 11.5-2L20 8 M4 16l2.4 3A7 7 0 0 0 18 17',
        panel: 'M4 4h16v16H4z M14 4v16',
        check: 'M5 12l4 4L19 6',
        plus: 'M12 5v14 M5 12h14',
        lock: 'M6 10h12v10H6z M8 10V7a4 4 0 0 1 8 0v3',
      }
      return h('svg', { className: 'fg-icon', width: size, height: size, style: size ? { width: size, height: size } : undefined, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: paths[name] || paths.workbench }))
    }

    function Badge({ tone, children }) {
      return h('span', { className: 'fg-badge' + (tone ? ' ' + tone : '') }, children)
    }

    function Btn({ children, icon, onClick, disabled, tone, title, expanded, controls, buttonRef, 'aria-label': ariaLabel }) {
      return h('button', {
        type: 'button',
        className: 'fg-btn' + (tone ? ' ' + tone : '') + (expanded !== undefined ? ' fg-disclosure-toggle' : ''),
        onClick,
        disabled: Boolean(disabled),
        title,
        'aria-expanded': expanded,
        'aria-controls': controls,
        'aria-label': ariaLabel,
        ref: buttonRef,
      }, icon ? h(Icon, { name: icon }) : null, children)
    }

    /**
     * 破坏性操作的两段式按钮：点第一下只是把按钮换成确认，点第二下才动手。
     *
     * 确认态收不收，只看 onConfirm 的返回值——它必须返回「有没有成功」。
     * 失败还收起确认态，等于告诉用户「办好了」，而流程其实还在跑（G15）。
     * variant 为 'hint' 时用快捷栏的按钮样式，其余用常规按钮。
     */
    function ConfirmButton({ sessionId, label, confirmLabel, question, tone, disabled, busy, onConfirm, variant, confirmation, renderAsk }) {
      const [asking, setAsking] = useState(null)
      const askingRef = useRef(null)
      const running = useRef(false)
      const current = useRef(null)
      const key = JSON.stringify([sessionId, confirmation])
      current.current = { disabled, busy, key, onConfirm }
      const setConfirmation = (value) => {
        askingRef.current = value
        setAsking(value)
      }
      const button = (key, text, btnTone, onClick, isDisabled) => variant === 'hint'
        ? h('button', { key, type: 'button', className: 'fg-hint-btn' + (btnTone ? ' fg-hint-btn-' + btnTone : ''), disabled: isDisabled, onClick }, text)
        : h(Btn, { key, tone: btnTone, disabled: isDisabled, onClick }, text)
      const ask = () => {
        const now = current.current
        if (askingRef.current || now.disabled || now.busy || now.key !== key) return
        setConfirmation({ key, payload: { ...confirmation, requestId: newRequestId() } })
      }
      const confirm = async () => {
        const now = current.current
        if (!asking || askingRef.current !== asking || running.current || now.disabled || now.busy || now.key !== asking.key) return
        running.current = true
        try {
          if (await now.onConfirm(asking.payload)) setConfirmation(null)
        } finally {
          running.current = false
        }
      }
      const dismiss = () => {
        if (running.current || current.current.busy) return false
        setConfirmation(null)
        return true
      }
      if (!asking) return renderAsk ? renderAsk(ask, !!(disabled || busy)) : button('ask', label, tone, ask, !!(disabled || busy))
      const stale = asking.key !== key
      return h('div', {
        className: variant === 'hint' ? 'fg-hint-confirm' : 'fg-row',
        onKeyDown: (event) => {
          if (event.key === 'Escape' && dismiss()) {
            event.preventDefault()
            event.stopPropagation()
          }
        },
      },
        h('span', { className: variant === 'hint' ? 'fg-hint-note' : 'fg-tiny' }, stale ? '确认目标已变化，请关闭后重新选择。' : question),
        button('yes', busy ? '处理中…' : confirmLabel, 'danger', () => { void confirm() }, !!(disabled || busy || stale)),
        button('no', '再想想', null, dismiss, !!busy))
    }

    function Card({ title, children, grow, extra }) {
      return h('section', { className: 'fg-card' + (grow ? ' grow' : '') },
        title ? h('div', { className: 'fg-card-head' }, h('h2', { className: 'fg-card-title' }, title), extra) : null,
        children)
    }

    function Empty({ children }) {
      return h('div', { className: 'fg-muted fg-empty' }, children)
    }

    // 取值与 lib/stages.js 的 STAGE_STATUSES 同一张表：client 是单文件单闭包、不 import lib，
    // 写侧新增取值时这里必须跟着补——漏掉的状态会显示成空白（accepted_with_gaps 漏过一回）。
    const STAGE_TONE = { passed: 'ok', accepted_with_gaps: 'warn', accepted_with_risk: 'warn', accepted_with_advisories: 'info', active: 'info', skipped_by_user: '', pending: '' }
    const STAGE_TEXT = { passed: '已通过', accepted_with_gaps: '带缺口收尾', accepted_with_risk: '带风险继续', accepted_with_advisories: '已接受建议', active: '进行中', skipped_by_user: '已跳过', pending: '待开始' }
    // 与宿主端 clampText(payload.revisionNote, 2000) 同口径：先在输入框卡住，避免提交后被静默截断。
    const REVISION_NOTE_MAX = 2000
    // R7：需求复述的三节。节名与宿主端 lib/requirements.js 的 RESTATEMENT_SECTION_LABEL 同一套说法——
    // 用户点完「这一段不同意」，Agent 收到的必须是同一个名字，否则它得自己猜是哪一段。
    const RESTATEMENT_SECTIONS = [
      ['doing', '这次要做什么'],
      ['not_doing', '明确不做什么'],
      ['done_when', '怎么算做完'],
    ]
    const RESTATEMENT_LABEL = Object.fromEntries(RESTATEMENT_SECTIONS)
    // 退回 S1 的后果不是「换个阶段」：宿主端在 stage === 'S1' 时会把 flow.scope 重置成空、
    // 并清空 flow.doc。确认文案必须念出这件事，否则用户在门禁卡上一点就把已批准的 scope 一起丢了。
    const BACK_TO_SCOPE_QUESTION = '退回需求分析会清空已批准的 scope 和对齐确认，Agent 需要重新提交。确定吗？'
    // 与 lib/index.js 的 SCOPE_RISK_STRIKE_LIMIT 同口径：这里只用于文案，不参与判定。
    const SCOPE_RISK_STRIKE_MAX = 3
    // 与 lib/acceptance.js 的 TEST_STALL_LIMIT 同值：同一批 AC 连续几轮没通过就改道 S1。
    const TEST_STALL_MAX = 3
    const VERDICT_TONE = { pass: 'ok', blocking: 'bad', advisory: 'warn', uncovered: 'warn' }
    const VERDICT_TEXT = { pass: '通过', blocking: '有阻塞项', advisory: '有建议项', uncovered: '未覆盖' }
    const SEV_TONE = { CRITICAL: 'bad', MAJOR: 'warn', MINOR: '' }
    const RESULT_TONE = { pass: 'ok', fail: 'bad', uncovered: 'warn', excluded: '' }
    const RESULT_TEXT = { pass: '通过', fail: '失败', uncovered: '未覆盖', excluded: '环境受限' }


    // -----------------------------------------------------------------------
    // S1：追问卡片
    // -----------------------------------------------------------------------

    const ANSWER_STAGE_LABELS = { S1: '需求分析', S2: '开发', S3: '评审', S4: '测试' }

    function answerStage(view) {
      const stage = view.grill.pending.stage || view.stage
      const label = ANSWER_STAGE_LABELS[stage]
      return label ? stage + ' ' + label : stage
    }

    function answerKey(sessionId, view) {
      return JSON.stringify([sessionId, view.id, view.grill.pending.id])
    }

    // 调用方按会话、流程和题号挂载：换题时旧请求只能更新已经卸载的实例。
    function useAnswer(sessionId, pending) {
      const [selected, setSelected] = useState([])
      const [custom, setCustom] = useState('')
      const [drafting, setDrafting] = useState(false)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const sending = useRef(false)
      const options = Array.isArray(pending.options) ? pending.options : []
      const multiSelect = pending.multiSelect === true
      const canCustom = pending.allowCustom !== false
      const trimmed = custom.trim()
      // 「先不定」与「就按推荐定」都不带 selected/customText：它们各自是一种作答，
      // 而不是某个选项的别名——混进 selected 里，事后就分不清是用户自己选的还是让系统选的。
      const send = async (payload) => {
        if (sending.current) return
        sending.current = true
        setError(null)
        try {
          await runAction(setBusy, setError, () => act(sessionId, 'answer', {
            questionId: pending.id, selected: [], customText: '', ...payload,
          }))
        } finally {
          sending.current = false
        }
      }
      const submit = async (labels, customText = '') => {
        if (!labels.length && !customText) return
        await send({ selected: labels, customText })
      }
      const recommended = options.find((option) => option?.is_recommended === true)
      const clearDraft = () => { setDrafting(false); setSelected([]); setCustom('') }
      const defer = () => { clearDraft(); void send({ deferred: true }) }
      const chooseRecommended = () => { clearDraft(); void send({ recommended: true }) }
      const choose = (label) => {
        if (sending.current || typeof label !== 'string' || !label.trim()) return
        setDrafting(false)
        setCustom('')
        setError(null)
        if (multiSelect) {
          setSelected((labels) => labels.includes(label) ? labels.filter((item) => item !== label) : [...labels, label])
        } else {
          void submit([label])
        }
      }
      const openCustom = () => {
        setSelected([])
        setDrafting(true)
        setError(null)
      }
      const closeCustom = () => setDrafting(false)
      const sendCustom = () => { if (canCustom && drafting) void submit([], trimmed) }
      const sendSelected = () => { if (!drafting) void submit(selected) }
      const customKeys = (event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent?.isComposing) {
          event.preventDefault()
          sendCustom()
        } else if (event.key === 'Escape' && !sending.current && !event.nativeEvent?.isComposing) {
          event.preventDefault()
          closeCustom()
        }
      }
      return { options, multiSelect, selected, choose, sendSelected, canCustom, drafting, custom, setCustom,
        openCustom, closeCustom, sendCustom, customKeys, trimmed, busy, error, recommended, defer, chooseRecommended }
    }

    function AnswerOptionHeading({ option, index, labelClass }) {
      return h('span', { className: 'fg-answer-option-heading' },
        h('span', { className: labelClass }, option?.label || '选项 ' + (index + 1)),
        option?.is_recommended === true ? h(Badge, { tone: 'info' }, '推荐') : null)
    }

    /**
     * R24：原生提问会投影到工作台，但**不能在这里作答**。
     *
     * 原生卡片就开在会话里，用户正在那里看着同一道题；工作台再放一组可点的按钮，
     * 同一道题就有两次作答机会，后到的那次会把先到的盖掉。所以这里只把问题、选项
     * 和推荐标出来，告诉用户回会话回答。
     */
    function nativeAskOnly(pending) {
      return pending?.source === 'native' || pending?.answerable === false
    }

    function GrillCard({ sessionId, pending, awaiting, stage, wording }) {
      const answer = useAnswer(sessionId, pending)
      const readOnly = nativeAskOnly(pending)
      return h(Card, { title: ['拍板', stage ? h(Badge, { key: 'c', tone: 'info' }, stage) : null] },
        h('div', { className: 'fg-q' }, pending.question),
        pending.context ? h('div', { className: 'fg-muted' }, pending.context) : null,
        // FG-E05：本轮被反问过几次要写在题面上——措辞失败是用户的感受，Agent 看不到，
        // 工作台就得让两边都看见它：问了几次、最近一次是哪道题、下一步怎么走。
        wording ? h('div', { className: 'fg-tiny' }, wording.count >= 2
          ? '本轮追问失败 ' + wording.count + ' 次，最近一次用户反问「' + wording.question + '」：这一项不会再换问法，请按推荐定或先不定。'
          : '用户反问过「' + wording.question + '」：这算一次追问失败，Agent 会用大白话重问（最多重来一次）。') : null,
        readOnly
          ? h('div', { className: 'fg-tiny' }, 'Agent 正在会话里问你，请回到会话回答。这里只是让你看到它在等什么，选项在这里点不动。')
          : null,
        readOnly
          ? null
          : awaiting === false
            ? h('div', { className: 'fg-tiny' }, 'Agent 已经不在等了（等待超时或被中断），但这个问题仍然有效：提交后会记录答案，并把它叫醒接着做。')
            : null,
        h('div', { className: 'fg-list fg-options' + (readOnly ? ' fg-options-static' : ''), 'aria-busy': readOnly ? undefined : answer.busy },
          answer.options.map((option, index) => readOnly
            ? h('div', { key: 'opt-' + index, className: 'fg-opt fg-decision-opt fg-opt-static' },
              h('span', { className: 'fg-opt-index', 'aria-hidden': true }, String.fromCharCode(65 + index)),
              h('span', { className: 'fg-opt-copy' },
                h(AnswerOptionHeading, { option, index, labelClass: 'fg-opt-label' }),
                option?.tradeoff ? h('span', { className: 'fg-opt-tradeoff' }, option.tradeoff) : null))
            : h('button', {
              key: 'opt-' + index, type: 'button', className: 'fg-opt fg-decision-opt',
              'aria-pressed': answer.multiSelect ? answer.selected.includes(option?.label) : undefined,
              disabled: answer.busy, onClick: () => answer.choose(option?.label),
            },
              h('span', { className: 'fg-opt-index', 'aria-hidden': true }, String.fromCharCode(65 + index)),
              h('span', { className: 'fg-opt-copy' },
                h(AnswerOptionHeading, { option, index, labelClass: 'fg-opt-label' }),
                option?.tradeoff ? h('span', { className: 'fg-opt-tradeoff' }, option.tradeoff) : null),
              answer.multiSelect ? null : h('span', { className: 'fg-opt-arrow', 'aria-hidden': true }, '→')))),
        readOnly ? null : answer.multiSelect && !answer.drafting
          ? h('div', { className: 'fg-row' }, h(Btn, { tone: 'primary', disabled: answer.busy || !answer.selected.length, onClick: answer.sendSelected }, '提交选择（已选 ' + answer.selected.length + ' 项）'),
              answer.selected.length === 0 ? h('span', { className: 'fg-tiny' }, '至少选 1 项') : null) : null,
        readOnly ? null : answer.canCustom ? (answer.drafting
          ? h('div', { className: 'fg-custom-answer' },
              h('textarea', { className: 'fg-textarea', 'aria-label': '自定义答案', rows: 3,
                value: answer.custom, placeholder: '填写你的方案或补充意见…', autoFocus: true, disabled: answer.busy,
                onChange: (event) => answer.setCustom(event.target.value), onKeyDown: answer.customKeys,
              }),
              h('div', { className: 'fg-row' },
                h(Btn, { tone: 'primary', disabled: answer.busy || !answer.trimmed, onClick: answer.sendCustom }, answer.busy ? '提交中…' : '提交答案'),
                h(Btn, { tone: 'quiet', disabled: answer.busy, onClick: answer.closeCustom }, '取消'),
                h('span', { className: 'fg-tiny' }, 'Ctrl / ⌘ + Enter')))
          : h('div', { className: 'fg-row' }, h(Btn, { tone: 'quiet', onClick: answer.openCustom, disabled: answer.busy }, '自定义答案'))) : null,
        readOnly ? null : h('div', { className: 'fg-row fg-ask-exits' },
          answer.recommended && !answer.multiSelect
            ? h(Btn, { tone: 'quiet', disabled: answer.busy, onClick: answer.chooseRecommended }, '就按推荐定')
            : null,
          h(Btn, { tone: 'quiet', disabled: answer.busy, onClick: answer.defer }, '先不定'),
          h('span', { className: 'fg-tiny' }, '「先不定」会记下来：这一项不定，流程就停在这，Agent 会再问一次。')),
        readOnly ? null : answer.error ? h('div', { className: 'fg-err', role: 'alert' }, answer.error) : null)
    }

    // -----------------------------------------------------------------------
    // S1：对齐确认
    // -----------------------------------------------------------------------

    function DocGate({ sessionId, view, pending, busy, setBusy }) {
      const risks = Array.isArray(view.doc?.pendingScopeRisks) ? view.doc.pendingScopeRisks : []
      // 阻塞项与缺口分开：缺口是「用户知情后可以接受」，阻塞项是「S4 根本没法核对」。
      // 混在一起会让用户以为点一下接受就能过，批准时照样被拒。
      const blockers = Array.isArray(view.doc?.pendingScopeBlockers) ? view.doc.pendingScopeBlockers : []
      // 功能清单是这一屏的主体，所以「哪一条不对」也要能直接点：让用户从整份文档里
      // 挑一条功能，比让他写一段「第二条不太对」准确得多。
      const features = view.doc?.pendingScope?.features ?? view.scope?.features ?? []
      const featureLabel = (id) => {
        if (RESTATEMENT_LABEL[id]) return RESTATEMENT_LABEL[id]
        const feature = features.find((item) => item?.id === id)
        return feature?.what ? id + ' ' + String(feature.what).slice(0, 14) + '…' : id
      }
      // 验收方案缺口必须先摊开再批准：只点一下「批准」就签掉「声明了集成验收却没有测试文件」
      // 这类缺口，等 S4 才发现方法对不上证据，只能带缺口结项或整轮退回。
      // R9：对齐确认只剩「批准 / 修改」两条路，缺口确认区不再需要记住「这次是批准还是跳过」。
      const [confirmRisks, setConfirmRisks] = useState(false)
      const [error, setError] = useState(null)
      const [done, setDone] = useState('')
      // 修改需求必须带走一句话：点一下直接提交，Agent 只能反过来问「你要改什么」。
      const [revising, setRevising] = useState(false)
      const [revisionNote, setRevisionNote] = useState('')
      // R7：「这一段不同意」把节名带进来。不过滤的话，Agent 只知道「用户不同意」，
      // 得自己猜是哪一段——而用户点的正是那一段。
      const [revisionTarget, setRevisionTarget] = useState(null)
      const run = async (decision, extra) => {
        // 缺口确认只针对「带着缺口往下走」；修改需求本来就不冻结 scope。
        if (decision !== 'revise' && risks.length && !extra) {
          setConfirmRisks({ gateId: gateIdOf(view.doc?.request) })
          setError(null)
          return true
        }
        setError(null)
        setDone('')
        return runAction(setBusy, setError, async () => {
          const failure = await act(sessionId, 'doc', { decision, gateId: gateIdOf(view.doc?.request), ...(extra || {}) })
          if (!failure) setDone(gateDoneText(Boolean(view.waiting)))
          return failure
        })
      }
      // 缺口不能只点一下就过去：先摊开清单，再点一次明确接受。
      // 接受靠的是这个动作本身，不靠用户打一段说明——清单与计数才是事后能核的东西。
      const submitRisks = async () => {
        await run('approve', { acceptScopeRisks: true, gateId: confirmRisks.gateId })
      }
      // 空意见不提交：没有内容时 Agent 只能反问，等于白走一轮门禁。
      // 2000 字是宿主端的硬上限（lib/index.js 的 clampText）：在这里先卡住，
      // 用户写超了能看到提示，而不是提交后被悄悄截掉。
      const submitRevision = async () => {
        const note = revisionNote.trim()
        if (!note) {
          setError('请先写清楚要改什么，再提交修改意见。')
          return
        }
        if (note.length > REVISION_NOTE_MAX) {
          setError('修改意见最多 ' + REVISION_NOTE_MAX + ' 字，请删减后再提交。')
          return
        }
        const ok = await run('revise', {
          revisionNote: note,
          gateId: revising.gateId,
          ...(revisionTarget ? { revisionTargets: [revisionTarget] } : {}),
        })
        // 提交成功后收起输入框并清空：组件实例不随 pending 重置，留着上一轮的字
        // 会让下一次「修改需求」一打开就是旧意见，容易误提交。
        if (ok) {
          setRevising(false)
          setRevisionNote('')
          setRevisionTarget(null)
        }
      }
      // 待批准是流程状态，不再跟着某次工具调用走：只要文档在、还没决策，按钮就在。
      const strikes = view.doc?.scopeRiskStrikes ?? null
      const lastRisks = Array.isArray(view.doc?.scopeRiskLast) ? view.doc.scopeRiskLast : []
      if (!pending) {
        if (view.finished) {
          return h('div', { className: 'fg-tiny' }, view.cancelled
            ? '这次流程已放弃，对齐确认只作查看，不能再确认。'
            : '流程已结束，对齐确认只作查看。')
        }
        // 缺口在 S1 就该补齐：这里说清「为什么还没轮到批准」，并把缺口原样摊开，
        // 而不是让用户对着「等待 Agent 提交对齐确认」猜自己是不是卡住了。
        if (strikes?.count && lastRisks.length) {
          // 停在 S1 之后必须说清「现在该怎么办」：既不会自动结束，也不会自动重试，
          // 界面再念「会被自动结束」就是假消息，用户会以为什么都不用做。
          const stalled = strikes.stalled === true
          const supplementable = Array.isArray(view.pendingCommands) && view.pendingCommands.some((entry) => entry.canSupplement !== false)
          const routes = ['让 Agent 按下面的缺口改 scope，改完重新提交']
            .concat(supplementable ? ['在门禁上补一条被拒的命令——这算给这次重写一次新机会，退回计数会清零'] : [])
            .concat(['放弃这条流程，重新梳理需求后再启动'])
          return h('div', { className: 'fg-list', 'aria-label': 'scope 缺口退回说明' },
            h('div', { className: 'fg-warn' }, stalled
              ? '同一批 scope 缺口连续 ' + strikes.count + ' 次没能补齐，提交仍被退回。这条流程停在 S1：不会自动结束，也不会再自动重试。'
              : '上一次提交的 scope 有 ' + lastRisks.length + ' 条验收方案缺口，已被退回（第 '
                + strikes.count + '/' + SCOPE_RISK_STRIKE_MAX + ' 次）。同一批缺口再出现一次，这条流程会停在 S1 等你决定，不会自动结束。'),
            h('div', { className: 'fg-list' }, lastRisks.map((risk, index) => h('div', { key: 'risk-' + index, className: 'fg-item' },
              h(Badge, { tone: 'warn' }, (risk.acs || []).join('、') || '验收方案'),
              h('div', null, risk.message)))),
            h('div', { className: 'fg-tiny' }, stalled
              ? '请选一条路：' + routes.map((label, index) => '①②③'[index] + ' ' + label).join('；') + '。'
              : view.doc?.decision
                ? '这份对齐确认已经确认过。'
                : '等 Agent 补完 scope 会重新提交；缺口不通过就不该走到批准这一步。'))
        }
        // 交件被拦：Agent 交了，但产物自己没站住。没有这一段，界面只会说「等待 Agent 提交对齐确认」，
        // 用户分不清是 Agent 没干活还是交件不合格，也就不知道该等谁、要不要动手。
        // 放在 scope 缺口之后：那条更具体，还带着「停在 S1 怎么办」的三条出路。
        const blocked = view.doc?.docBlocked
        if (blocked?.title) {
          const detail = Array.isArray(blocked.detail) ? blocked.detail : []
          return h('div', { className: 'fg-list', 'aria-label': 'S1 交件被拦说明' },
            h('div', { className: 'fg-warn' },
              '对齐确认交上来了，但被拦下了（第 ' + (blocked.round || 1) + ' 次）：' + blocked.title),
            detail.length
              ? h('div', { className: 'fg-list' }, detail.map((item, index) => h('div', { key: 'blocked-' + index, className: 'fg-item' }, item)))
              : null,
            h('div', { className: 'fg-tiny' }, '门禁没有打开：现在等 Agent 补齐后重新提交，你不需要点任何按钮。'))
        }
        return h('div', { className: 'fg-tiny' }, view.doc?.decision
          ? '这份对齐确认已经确认过。'
          : '等待 Agent 提交对齐确认。')
      }
      // 必答面覆盖依据带 topic 的追问记录；会话里的原生提问没有 topic 可标。
      const missingIntake = view.doc?.alignment?.intake.missing ?? []
      const supplement = view.doc?.supplement
      return h('div', null,
        // 阻塞项不提供「接受」按钮：它们不是判断取舍，是缺了就没法核对。
        // 这里只负责让用户看懂「为什么批准会被拒、下一步该让谁做什么」。
        blockers.length
          ? h('div', { className: 'fg-list', 'aria-label': '验收方案阻塞项' },
              h('div', { className: 'fg-warn' },
                '这份 scope 有 ' + blockers.length + ' 项验收方案不完整，现在点批准会被直接拒绝：'),
              h('div', { className: 'fg-list' }, blockers.map((item, index) => h('div', { key: 'blk-' + index, className: 'fg-item' },
                h(Badge, { tone: 'bad' }, (item.acs || []).join('、') || '验收方案'),
                h('div', null, item.message)))),
              h('div', { className: 'fg-tiny' },
                '这些不是「可以接受的风险」，而是缺了就没法核对：请退回让它补齐（写清 when / then / 验证方法），补完重新提交后这里会消失。'))
          : null,
        missingIntake.length
          ? h('div', { className: 'fg-list', 'aria-label': '必答面缺口' },
              h('div', { className: 'fg-warn' },
                'S1 必答面还有 ' + missingIntake.length + ' 项未记录追问：' + missingIntake.map((key) => '「' + S1_INTAKE_LABEL[key] + '」').join('')),
              h('div', { className: 'fg-tiny' },
                '此处仅显示带主题的追问覆盖记录。可以退回补充记录，也可以继续批准。批准后，这份覆盖记录会随文档保留。'))
          : null,
        // S1 增补轮：补录之后只剩「指认 + 批准」两步，界面要说清这一轮不用重写文档，
        // 以及哪几条命令还没人认领——没人作证的命令批准时会被拦。
        supplement
          ? h('div', { className: 'fg-list', 'aria-label': 'S1 增补轮' },
              h('div', { className: 'fg-warn' },
                '命令清单刚补了 ' + supplement.commands.length + ' 条（' + (supplement.by === 'agent' ? 'Agent 申请补录' : '你补的')
                  + '）。这一轮不重写对齐确认：核对前置命令和验收命令的归属后，重新批准清单。'),
              h('div', { className: 'fg-list' }, (supplement.commands || []).map((command, index) => {
                const setup = (supplement.setup || []).includes(command)
                const owner = setup ? null : (supplement.assigned || []).find((item) => item.command === command)
                return h('div', { key: 'supp-' + index, className: 'fg-item' },
                  h(Badge, { tone: owner || setup ? 'info' : 'warn' }, setup ? '前置命令' : owner ? '已认领' : '还没人认领'),
                  h('div', null, command),
                  owner ? h('div', { className: 'fg-tiny' }, '证明：' + (owner.acs || []).join('、')) : null)
              })),
              h('div', { className: 'fg-tiny' },
                (supplement.remaining || []).length
                  ? '还有 ' + supplement.remaining.length + ' 条没人认领：没人作证的命令 S4 不会为它产出证据，批准时也会被拦。'
                  : '验收命令已完成指认，可以核对清单。'))
          : null,
        confirmRisks
          ? h('div', { className: 'fg-warn', 'aria-label': '验收方案缺口确认' },
              h('div', { className: 'fg-sec-title' }, '这份 scope 有 ' + risks.length + ' 条验收方案缺口'),
              h('div', { className: 'fg-list' }, risks.map((risk, index) => h('div', { key: 'risk-' + index, className: 'fg-item' },
                h(Badge, { tone: 'warn' }, (risk.acs || []).join('、') || '验收方案'),
                h('div', null, risk.message)))),
              h('div', { className: 'fg-tiny' }, '现在补 scope 最省事：补测试命令、测试文件或写明测量方式，重新提交文档即可。带着缺口推进时，S4 仍然严格按每条 AC 声明的方法核验证据，缺口不会被当成通过。'),
              h('div', { className: 'fg-row' },
                h(Btn, {
                  tone: 'primary',
                  disabled: busy,
                  onClick: () => { void submitRisks() },
                }, '确认接受缺口并冻结 scope'),
                h(Btn, {
                  tone: 'quiet',
                  disabled: busy,
                  onClick: () => { setConfirmRisks(false); setError(null) },
                }, '取消')))
          : null,
        h('div', { className: 'fg-doc-actions' },
          // R12：服务端按阶段裁剪了动作集合，这里照读 allowed——两端判据同源，
          // 不会出现「按钮亮着、点下去才说没有待确认的对齐确认」。
          h(Btn, { tone: 'primary', disabled: busy || view.actions?.docApprove?.allowed === false,
            title: view.actions?.docApprove?.reason,
            onClick: () => { void run('approve') } },
            risks.length ? '批准并冻结 scope（需确认缺口）' : '批准并冻结 scope'),
          h(Btn, {
            disabled: busy || view.actions?.docRevise?.allowed === false,
            expanded: Boolean(revising),
            onClick: () => { setRevisionTarget(null); setRevising((value) => value ? false : { gateId: gateIdOf(view.doc?.request) }); setError(null) },
          }, '修改需求')),
        // R7：分节文档上，用户可以直接对某一节提意见。按钮只在有节时出现——
        // 没有节的时候它没有指向，点了也只能写一段自由文本，等于多按一次。
        view.doc?.restatementParts && !view.finished
          ? h('div', { className: 'fg-row', 'aria-label': '按节提意见' }, RESTATEMENT_SECTIONS
              .filter(([key]) => view.doc.restatementParts[key])
              .map(([key, label]) => h(Btn, {
                key: 'decline-' + key,
                tone: 'quiet',
                disabled: busy,
                expanded: Boolean(revising) && revisionTarget === key,
                onClick: () => {
                  setRevisionTarget(key)
                  setRevising({ gateId: gateIdOf(view.doc?.request) })
                  setError(null)
                },
              }, '「' + label + '」这一段不同意')))
          : null,
        // 按功能条打回：功能清单是主体，用户最可能说的就是「第三条不是我要的」。
        features.length && !view.finished
          ? h('div', { className: 'fg-row', 'aria-label': '按功能条提意见' }, features
              .filter((feature) => typeof feature?.id === 'string' && feature.id)
              .map((feature) => h(Btn, {
                key: 'decline-feature-' + feature.id,
                tone: 'quiet',
                disabled: busy,
                expanded: Boolean(revising) && revisionTarget === feature.id,
                onClick: () => {
                  setRevisionTarget(feature.id)
                  setRevising({ gateId: gateIdOf(view.doc?.request) })
                  setError(null)
                },
              }, '「' + feature.id + ' ' + String(feature.what ?? '').slice(0, 12) + '…」这条不对')))
          : null,
        revising
          ? h('div', { className: 'fg-revise' },
              h('div', { className: 'fg-sec-title' }, revisionTarget
                ? '「' + featureLabel(revisionTarget) + '」要改成什么？'
                : '要改哪里？'),
              h('textarea', {
                className: 'fg-textarea',
                rows: 3,
                'aria-label': '修改意见',
                maxLength: REVISION_NOTE_MAX,
                placeholder: revisionTarget
                  ? '写清楚这一节应该是什么样。节名会一并交给 Agent，它知道该改哪一段。'
                  : '写清楚要改什么，这句话会原样交给 Agent，改完再重新提交文档。',
                value: revisionNote,
                disabled: busy,
                onChange: (event) => setRevisionNote(event.target.value),
              }),
              h('div', { className: 'fg-tiny' }, '最多 ' + REVISION_NOTE_MAX + ' 字。'),
              h('div', { className: 'fg-row' },
                h(Btn, { tone: 'primary', disabled: busy, onClick: () => { void submitRevision() } }, '提交修改意见'),
                h(Btn, { tone: 'quiet', disabled: busy, onClick: () => { setRevising(false); setRevisionTarget(null); setError(null) } }, '取消')))
          : null,
        error ? h('div', { className: 'fg-err', role: 'alert' }, error) : null,
        done ? h('div', { className: 'fg-tiny', role: 'status' }, done) : null)
    }

    /**
     * R9：出口只有一个问题——「继续」还是「返工」。
     *
     * 以前这里按系统要记的章返回三种文案（通过评审 / 接受 N 条建议 / 带风险进入测试），
     * 三者的后果完全相同：都进 S4。用户得先学会记账规则才敢点，点错也不报错，账本静默改掉。
     * 现在由系统按报告事实判定记哪一种，按钮上只说这一下会发生什么（见 continueConsequence）。
     */
    function continueDecisionOf(view) {
      const { acceptAdvisories, acceptRisk, passReview, skipReview } = view.actions || {}
      // 顺序即优先级：能带风险越过就是带风险，能接受建议就是接受建议，否则是干净通过。
      // 这三者在服务端本来就互斥（lib/flow.js 的 gateValidation 已经把同时成立的情况判死），
      // 所以这里读到的永远是唯一一种，界面不需要再判断一次。
      if (acceptRisk?.allowed) return { decision: 'accept-risk', label: '带风险进入测试', descriptor: acceptRisk }
      if (acceptAdvisories?.allowed) return { decision: 'accept-advisories', label: '通过评审，进入测试', descriptor: acceptAdvisories }
      if (skipReview?.allowed) return { decision: 'skip', label: '跳过评审，进入测试', descriptor: skipReview }
      return { decision: 'pass', label: '通过评审，进入测试', descriptor: passReview }
    }

    /**
     * R9：「继续」按钮正下方常驻的那一行。
     *
     * 这是按钮收敛的硬前提。同一后果只留一个按钮，就必须在旁边写清这一下会承认什么——
     * 少了这一行，合并只是把三种说法藏起来，用户照样不知道签掉的是什么（判据 3、判据 4）。
     * 数字全部取自当前视图，不在这里另算，所以「意味着」与账本说的必然是同一批数。
     */
    function continueConsequence(view) {
      if (view.stage === 'S1') {
        const scope = view.doc?.pendingScope
        if (!scope) return null
        const count = (list) => (Array.isArray(list) ? list.length : 0)
        return '这次继续意味着：允许改这 ' + count(scope.files_expected_to_change) + ' 个文件、跑这 '
          + count(scope.commands) + ' 条命令，按 ' + count(scope.acceptance_criteria)
          + ' 条验收标准核验。批准后 scope 立刻冻结，改别处会被拒绝。'
      }
      if (view.stage === 'S3') {
        if (view.actions?.skipReview?.allowed) return '这次继续会记录为跳过评审，S4 仍会按验收标准核验。'
        const advisories = view.reviewAdvisories ?? {}
        const needsEvidence = advisories.needsEvidence ?? 0
        const openDefects = advisories.openDefects ?? 0
        const open = advisories.open ?? 0
        // 未核实的 MINOR defect 也是具体缺陷，不能因为不阻塞就写成「没有未核实」。
        if (needsEvidence > 0) {
          const canAccept = view.actions?.acceptRisk?.allowed === true
          return '这次继续意味着：进入 S4 验收。报告里还有 ' + needsEvidence + ' 条未核实的具体缺陷；'
            + (canAccept
              ? '接受风险后它们仍标记为「未核实」，不会变成已核实。'
              : '先补证据或让评审重提，不能当作已核实通过。')
        }
        const over = []
        const unverified = view.review?.counts?.unverified ?? 0
        if (unverified > 0) over.push(unverified + ' 条未核实发现')
        if (openDefects > 0) over.push(openDefects + ' 条具体缺陷')
        if (open > openDefects) over.push((open - openDefects) + ' 条建议')
        return over.length
          ? '这次继续意味着：进入 S4 验收。这次会越过 ' + over.join('、') + '，它们连同评审报告一起写进流程记录。'
          : '这次继续意味着：进入 S4 验收。'
      }
      if (view.stage === 'S4') {
        if (unsignedManualAcs(view).length) return '结束前请逐条确认人工核验项。未勾选的项目会作为结项缺口保留。'
        const counts = acceptanceCounts(view)
        const gaps = (counts.fail ?? 0) + (counts.uncovered ?? 0) + (counts.excluded ?? 0) + (counts.pending ?? 0)
        if (!gaps) {
          if (view.reviewOverrides) return '这次继续意味着：验收通过并结束流程，评审越过记录会随结项证据保留。'
          return '这次继续意味着：结束流程，记为「全部验收通过」——' + counts.total + ' 条验收标准都有通过证据。'
        }
        return '这次继续意味着：结束流程，记为「带缺口结束」——' + counts.pass + ' 条通过照原样记，剩下 '
          + gaps + ' 条保留原状态，不会被标成通过。'
      }
      return null
    }

    function hasActionableReviewAdvisories(view) {
      // 用宿主的总数，避免列表截断时把可修建议误判为零。
      return view.reviewAdvisories?.actionable > 0
    }

    function ReviewAdvisoryRows({ advisories }) {
      return h('div', { className: 'fg-list' },
        advisories.items.map((item, index) => h('div', { key: item.id || index, className: 'fg-item' },
          item.severity ? h(Badge, { tone: SEV_TONE[item.severity] || '' }, item.severity) : null,
          h('span', null, [item.file && (item.file + (item.line ? ':' + item.line : '')), item.summary].filter(Boolean).join(' · ')),
          item.ac ? h(Badge, { tone: 'info' }, item.ac) : null,
          item.needsEvidence ? h(Badge, { tone: 'warn' }, '需核实') : null,
          item.state === 'risk_accepted'
            ? h(Badge, { tone: 'warn' }, '已接受风险 · 仍未核实')
            : item.state === 'waived' ? h(Badge, { tone: 'info' }, '已接受') : null,
          !item.needsEvidence && item.state !== 'risk_accepted' && item.unverified
            ? h(Badge, { tone: 'warn' }, '未核实') : null,
          item.actionable ? h(Badge, { tone: 'info' }, '可在当前范围内修复') : null)),
        advisories.omitted > 0 ? h('div', { className: 'fg-tiny' }, '另有 ' + advisories.omitted + ' 条建议未列出。') : null)
    }

    function ReviewAdvisoryPanel({ advisories, returned = false }) {
      if (!advisories?.total) return null
      const label = returned ? '退回的评审建议' : '评审建议'
      const open = advisories.open ?? 0
      const openDefects = advisories.openDefects ?? 0
      const needsEvidence = advisories.needsEvidence ?? 0
      const stats = ['待处理 ' + open + ' 条', '可修复 ' + (advisories.actionable ?? 0) + ' 条']
      if (openDefects > 0) stats.push('具体缺陷 ' + openDefects + ' 条')
      if (needsEvidence > 0) stats.push('需核实 ' + needsEvidence + ' 条')
      return h('details', { className: 'fg-disclosure fg-gate-more', open: (returned || needsEvidence > 0) || undefined },
        h('summary', null, label + ' · ' + advisories.total + ' 条'
          + (needsEvidence > 0 ? '（需核实 ' + needsEvidence + ' 条）' : '（不阻塞）')),
        h('div', { className: 'fg-disclosure-body' },
          !returned ? h('div', { className: 'fg-tiny' }, stats.join(' · ')) : null,
          h(ReviewAdvisoryRows, { advisories }),
          !returned && needsEvidence > 0
            ? h('div', { className: 'fg-tiny', key: 'advisory-evidence' },
              '需核实的是带复现步骤的具体缺陷，不能当作已核实通过。可让评审补证据后重提；'
              + '确需继续时用门禁上的「带风险进入测试」，接受后仍保留未核实标记。')
            : null))
    }

    function runViewAction(descriptor, run, confirmation) {
      if (!descriptor?.allowed) return false
      return run(descriptor.action, { ...descriptor.payload, requestId: newRequestId(), ...confirmation })
    }

    function PresetAction({ sessionId, descriptor, busy, run, label, renderAsk }) {
      const disabled = !descriptor?.allowed
      if (descriptor?.mode === 'reopen') {
        return h(ConfirmButton, {
          sessionId, label, disabled, busy, renderAsk,
          confirmLabel: '确认改档并重开需求分析',
          question: h(react.Fragment, null,
            '此操作会重开需求分析，需要重新提交并确认阶段产物。',
            descriptor.effects?.length ? h('ul', null, descriptor.effects.map((effect) => h('li', { key: effect }, effect))) : null),
          confirmation: { ...descriptor.payload, confirmed: true },
          onConfirm: async (confirmation) => {
            let stale = false
            const ok = await runViewAction(descriptor, (action, payload) => run(action, payload, () => { stale = true }), confirmation)
            return ok || stale
          },
        })
      }
      const choose = () => { void runViewAction(descriptor, run) }
      return renderAsk ? renderAsk(choose, disabled || busy) : h(Btn, { disabled: disabled || busy, onClick: choose }, label)
    }

    function PresetPicker({ sessionId, view, busy, setBusy }) {
      const presets = view.presets || {}
      const keys = Object.keys(presets)
      const recommended = view.doc?.recommendedPreset
      // 换档位失败必须说出来：这个按钮点下去界面几乎不变（当前档位标记要等下一次轮询），
      // 不提示的话用户只会觉得「点了没反应」（G15）。
      const [error, setError] = useState(null)
      const run = (action, payload, onStale) => {
        setError(null)
        return runAction(setBusy, setError, () => act(sessionId, action, payload, onStale))
      }
      return h('div', { className: 'fg-list' },
        h('div', { className: 'fg-sec-title' }, '执行档位'),
        h('div', { className: 'fg-preset-options' }, keys.map((key) => h(PresetAction, {
          key: 'preset-' + key, sessionId, descriptor: view.actions?.preset?.[key], busy, run,
          renderAsk: (onClick, disabled) => h('button', {
            type: 'button', className: 'fg-opt' + (view.preset === key ? ' rec' : ''),
            'aria-pressed': view.preset === key, disabled, onClick,
          }, h('span', { className: 'fg-opt-label' },
            h('span', null, presets[key]?.label ?? key),
            view.preset === key ? h(Badge, { tone: 'ok' }, '当前') : (key === recommended ? h(Badge, { tone: 'info' }, '推荐') : null)),
          h('span', { className: 'fg-opt-tradeoff' }, presets[key]?.summary ?? '')),
        }))),
        view.doc?.reason ? h('div', { className: 'fg-tiny' }, '推荐理由：' + view.doc.reason) : null,
        error ? h('div', { className: 'fg-err', role: 'alert' }, error) : null)
    }

    function RetainedDoc({ html }) {
      const [expanded, setExpanded] = useState(false)
      const contentId = useRef(null)
      if (!contentId.current) contentId.current = 'fg-retained-doc-' + (++dialogSeq)
      return h('div', { className: 'fg-list' },
        h(Btn, { tone: 'quiet', expanded, controls: contentId.current,
          onClick: () => setExpanded((value) => !value) }, expanded ? '收起完整留痕文档' : '查看完整留痕文档（附录）'),
        h('div', { id: contentId.current, hidden: !expanded }, expanded
          ? h('div', { className: 'fg-doc' },
              h('iframe', { title: '完整留痕文档预览', sandbox: '', srcDoc: html }))
          : null))
    }

    // 必答面名称与宿主端 S1_INTAKE 一致。客户端工厂独立运行，不能导入本地模块。
    const S1_INTAKE_LABEL = {
      goal: '目标与成功标准',
      not_doing: RESTATEMENT_LABEL.not_doing,
      done: RESTATEMENT_LABEL.done_when,
      commands: '命令与文件从哪来',
      boundary: '边界与失败后果',
      external: '外部依赖与权限',
    }

    function DocAlignment({ alignment }) {
      if (!alignment) return null
      const { assumptions, intake, decisionCount } = alignment
      const intakeLabels = (keys) => keys.map((key) => S1_INTAKE_LABEL[key]).join('、') || '无'
      return h('section', { className: 'fg-requirement', 'aria-label': '追问覆盖与假设' },
        h('h3', { className: 'fg-sec-title' }, '追问覆盖与假设'),
        h('div', null, '已记录追问：' + intakeLabels(intake.asked)),
        h('div', null, '未记录追问：' + intakeLabels(intake.missing)),
        h('div', null, '决策记录：' + decisionCount + ' 项'),
        h('div', { className: 'fg-sec-title' }, 'Agent 自行补全的假设（未经用户确认）'),
        assumptions.length
          ? h('ul', null, assumptions.map((assumption, index) =>
              h('li', { key: index, className: 'fg-requirement-text' }, assumption)))
          : h('div', null, '无'))
    }

    function DocContent({ view, readOnly, onTrim }) {
      const doc = view.doc
      if (!doc?.html) return null
      const restatement = typeof doc.restatement === 'string' ? doc.restatement : view.brief
      // R7：三节齐全时按节摆开。用户要核对的是「做什么 / 不做什么 / 怎么算做完」三件事，
      // 揉成一段就只能整份同意或整份打回，说不出「第二段写错了」。
      const parts = doc.restatementParts && typeof doc.restatementParts === 'object' ? doc.restatementParts : null
      const declined = Array.isArray(doc.revisionTargets) ? doc.revisionTargets : []
      const pending = doc.pendingScope || (!readOnly && doc.pending && !view.scope?.frozen)
      return h('div', { className: 'fg-list' },
        parts
          ? h('div', { className: 'fg-requirement', 'aria-label': '需求复述（分节）' },
              h('h3', { className: 'fg-sec-title' }, '需求复述'),
              RESTATEMENT_SECTIONS.filter(([key]) => parts[key]).map(([key, label]) => h('div', { key: 'part-' + key, className: 'fg-requirement-part' },
                h('div', { className: 'fg-sec-title' }, label),
                h('p', { className: 'fg-requirement-text' }, parts[key]),
                declined.includes(key)
                  ? h('div', { className: 'fg-tiny' }, '你上次对这一节提了修改意见；Agent 改完会重新提交。')
                  : null)))
          : (restatement ? h('div', { className: 'fg-requirement' },
              h('h3', { className: 'fg-sec-title' }, '需求复述'),
              h('p', { className: 'fg-requirement-text' }, restatement)) : null),
        h(DocAlignment, { alignment: doc.alignment }),
        pending ? h(ScopeBlock, { pending: true, readOnly, declined, onTrim, newFileCommandSources: doc.newFileCommandSources, scope: {
          ...doc.pendingScope,
          droppedScopeEntries: doc.droppedScopeEntries,
          pendingScopeRisks: doc.pendingScopeRisks,
          // 阻塞项与零验收豁免都挂在视图顶层、不在 pendingScope 里：不显式传下去，
          // 待冻结 scope 卡就永远看不到它们（FG-01A 当时只在 DocGate 卡上显示）。
          pendingScopeBlockers: view.doc?.pendingScopeBlockers ?? doc.pendingScopeBlockers,
          noAcceptance: view.noAcceptance,
        } }) : (view.scope ? h(ScopeBlock, { scope: view.scope, declined, onTrim }) : null),
        h(RetainedDoc, { key: view.id + ':' + (doc.at || ''), html: doc.html }))
    }

    function DocCard({ sessionId, view, readOnly, onTrim }) {
      const [busy, setBusy] = useSessionAction(sessionId)
      const doc = view.doc || {}
      return h(Card, { title: '对齐确认' },
        h(DocContent, { view, readOnly, onTrim }),
        h('div', { className: 'fg-hr' }),
        // 历史记录里的文档只能看：换预设与批准都会发请求，而请求只认 sessionId。
        readOnly
          ? h('div', { className: 'fg-tiny' }, '历史记录：对齐确认只可查看，不能再批准、修改或换预设。')
          : h(react.Fragment, null,
              h(PresetPicker, { sessionId, view, busy, setBusy }),
              h('div', { className: 'fg-hr' }),
              // R3：自动通过被阻塞项拦下时，请求已登记、等待器从来没有——
              // 它和「调用被中断」在判据里同形，但两句话正好相反，必须先分。
              Array.isArray(view.autoBlocked?.items) && view.autoBlocked.items.length
                ? h(AutoBlockedNote, { view })
                : null,
              // 提交它的那次调用可能已经被中断；文档还在就说明还能确认。
              doc.interrupted && doc.pending
                ? h('div', { className: 'fg-tiny' }, gateInterruptedText(view))
                : null,
              h(DocGate, { sessionId, view, pending: doc.pending === true, busy, setBusy }),
              // R9：批准是 S1 唯一的推进方式，这一行写清它到底放行了什么。
              continueConsequence(view)
                ? h('div', { className: 'fg-tiny', 'aria-label': '继续的含义' }, continueConsequence(view))
                : null,
              h('div', { className: 'fg-tiny' },
                '「批准并冻结 scope」= S1 出口门禁通过。对齐确认没有跳过通道：范围没被人看过就冻结，等于替你签掉一张你还没见过的清单。',
                ' 复述分了三节时，可以只对某一节提意见：Agent 会收到节名，知道该改哪一段。')))
    }

    // -----------------------------------------------------------------------
    // S2：开发
    // -----------------------------------------------------------------------

    /**
     * 冻结 scope 与「待冻结 scope」共用一套渲染。
     * S1 批准前必须看到 Agent 自报的白名单（P0-4）：用户点「批准并冻结 scope」时，
     * 真正被放行的就是这里列出的文件，看不到就等于盲签。
     */
    const AC_TEXT = { pending: '待验证', pass: '通过', fail: '未通过', uncovered: '未覆盖', excluded: '环境受限' }

    function acceptanceCounts(view) {
      const items = Array.isArray(view.acceptance?.items) ? view.acceptance.items : []
      const counts = { total: items.length, pending: 0, pass: 0, fail: 0, uncovered: 0, excluded: 0 }
      for (const item of items) counts[Object.hasOwn(AC_TEXT, item.status) ? item.status : 'pending'] += 1
      return view.acceptance?.counts || counts
    }

    /**
     * 缺口判定与按钮文案分开：判定仍是三种情况，文案统一成一个短词。
     * 「接受未通过项并结束」「接受未覆盖并结束」这类句子按钮上放不下，
     * 缺口细节本来就该写在旁边的账本行里，不该塞进按钮。
     */
    function unsignedManualAcs(view) {
      const ids = view.closureDecision?.unsignedManual
      return Array.isArray(ids) ? ids : []
    }

    function gateHasExceptions(view) {
      if (view.closureDecision) return view.closureDecision.kind === 'accepted_with_gaps' || unsignedManualAcs(view).length > 0
      const counts = acceptanceCounts(view)
      const points = (view.test?.directions || []).flatMap((direction) => direction.points || [])
      return counts.fail > 0 || counts.pending > 0 || counts.uncovered > 0 || (counts.excluded ?? 0) > 0 || points.some((point) => point.result !== 'pass')
    }

    /**
     * 两套账分开数：验收标准（AC）与测试要点。
     * 「测试要点失败 0 项」曾经被当成好消息，而同一份报告里 AC 可能一条都没通过——
     * 把两套数字摆在一起，才看得出缺口到底在哪儿。
     */
    function useClosureConfirmation(view, ready) {
      const key = ready && !view.finished && view.stage === 'S4' && gateHasExceptions(view)
        ? JSON.stringify([
          // 票据随轮询续签，确认状态只跟对应的门禁、报告、快照和验收项走。
          view.id, view.instanceId, gateIdOf(view.gate?.request), view.closureDecision?.testId ?? view.test?.id,
          view.snapshot?.id, unsignedManualAcs(view), gapLedger(view),
        ])
        : null
      const [opened, setOpened] = useState(null)
      useEffect(() => { setOpened(null) }, [key])
      return {
        open: () => setOpened(key),
        close: () => setOpened(null),
        key: opened === key ? key : null,
      }
    }

    function closureConfirmationPayload(view, manualAcs) {
      const decision = view.closureDecision
      const gateId = gateIdOf(view.gate?.request)
      if (!decision) return { gateId, acceptUncovered: true, acceptExcluded: true }
      return {
        gateId,
        // 服务端渲染这份视图时签发的凭据：绑死门禁、报告与缺口集合。
        // 客户端只能原样带回，造不出来——「谁同意」由服务端判，不由这里声明。
        ...(view.gapTicket ? { gapTicket: view.gapTicket } : {}),
        testId: decision.testId,
        ...(decision.requiresUncovered ? { acceptUncovered: true } : {}),
        ...(decision.requiresExcluded ? { acceptExcluded: true } : {}),
        ...(unsignedManualAcs(view).length ? {
          manualSignoffTicket: view.manualSignoffTicket,
          manualAcs,
          ...(manualAcs.length < unsignedManualAcs(view).length ? { acceptUnsignedManual: true } : {}),
        } : {}),
      }
    }

    function missingEvidence(view) {
      return (view.evidenceState ?? []).filter((item) => item.status === 'missing')
    }

    /**
     * 缺口说明的最低字素长度：与 lib/flow.js 的 GAP_DETAIL_MIN 同值。
     * 留空或原样采用系统判定都不算「生产信息」——用户只需核对它是否属实；
     * 一旦改写，就必须写出缺的是什么，否则「退了很多次了」这类话会直接进账本。
     */
    const GAP_DETAIL_MIN = 12 // G59

    function gapDetailOk(item, value) {
      const system = typeof item.reason === 'string' ? item.reason.trim() : ''
      const given = typeof value === 'string' ? value.trim() : ''
      if (!given) return Boolean(system)
      if (given === system) return true
      return Array.from(given).length >= GAP_DETAIL_MIN
    }

    function uncoveredReasonsReady(view, reasons) {
      return missingEvidence(view).every((item) => gapDetailOk(item, Object.hasOwn(reasons, item.id) ? reasons[item.id] : ''))
    }

    function UncoveredReasonFields({ view, reasons, setReasons, busy }) {
      return missingEvidence(view).map((item, index) => {
        const { id, reason } = item
        const value = Object.hasOwn(reasons, id) ? reasons[id] : ''
        const bad = !gapDetailOk(item, value)
        return h('label', { key: index, className: 'fg-item' },
          h('strong', null, id + ' · 记为未覆盖'),
          h('div', { className: 'fg-tiny' }, reason),
          h('input', { className: 'fg-input', maxLength: 400, disabled: busy,
            'aria-label': id + ' 未覆盖原因',
            placeholder: '留空即采用上面的系统判定；要改写请写清缺的是什么（至少 ' + GAP_DETAIL_MIN + ' 字）',
            value,
            onChange: (event) => {
              const next = event.target.value
              setReasons((current) => ({ ...current, [id]: next }))
            } }),
          bad
            ? h('div', { className: 'fg-tiny' }, '这句话说不清为什么没有覆盖：写明缺的是环境、数据、时间还是已知限制，或者留空采用系统判定。')
            : null)
      })
    }

    function ClosureConfirmation({ view, busy, disabled, compact, onConfirm, onCancel }) {
      const [selected, setSelected] = useState([])
      const [reasons, setReasons] = useState({})
      const ids = unsignedManualAcs(view)
      const manualAcs = ids.filter((id) => selected.includes(id))
      const remaining = ids.length - manualAcs.length
      const items = new Map((view.acceptance?.items ?? []).map((item) => [item.id, item]))
      const { acGaps, pointGaps } = gapLedger(view)
      const hasOtherGaps = acGaps.length > 0 || pointGaps.length > 0
        || view.closureDecision?.requiresUncovered || view.closureDecision?.requiresExcluded
      const canConfirm = !busy && !disabled && (!ids.length || Boolean(view.manualSignoffTicket))
        && uncoveredReasonsReady(view, reasons)
      const button = (label, tone, disabled, onClick) => compact
        ? h('button', { type: 'button', className: 'fg-hint-btn' + (tone ? ' fg-hint-btn-' + tone : ''), disabled, onClick }, label)
        : h(Btn, { tone, disabled, onClick }, label)
      return h('div', { className: compact ? 'fg-quick-panel' : 'fg-list', 'aria-label': ids.length ? '人工验收确认' : '例外结项确认' },
        ids.length ? h('div', { className: 'fg-list' },
          h('strong', null, '请逐条勾选你已核对并确认通过的人工验收项'),
          ids.map((id) => {
            const item = items.get(id)
            const summary = [[item?.when, item?.then].filter(Boolean).join(' → '), item?.summary].filter(Boolean).join(' · ') || item?.text
            return h('label', { className: 'fg-check', key: id },
              h('input', { type: 'checkbox', checked: manualAcs.includes(id), disabled: busy || disabled,
                onChange: (event) => {
                  const checked = event.target.checked
                  setSelected((current) => checked ? [...current, id] : current.filter((value) => value !== id))
                } }),
              h('span', null, id + (summary ? ' · ' + summary : '')))
          }),
          h('div', { className: 'fg-tiny', role: 'status' }, remaining
            ? '还有 ' + remaining + ' 条人工验收项未勾选。带缺口结束后，这些项目会以未签收状态保留在账本里。'
            : '所有人工验收项均已勾选。'),
          !view.manualSignoffTicket ? h('div', { className: 'fg-warn' }, '暂未取得人工验收确认凭据，请刷新后再试。') : null) : null,
        hasOtherGaps ? h('div', { className: 'fg-warn' }, '这些项目不会被标记为通过。确认后流程以「带缺口结束」收尾，缺口原样保留在账本里。') : null,
        acGaps.length ? h('div', null, h('strong', null, '未通过或环境受限的验收标准（' + acGaps.length + ' 条）：'),
          h('ul', null, acGaps.map((gap) => h('li', { key: 'ac-' + gap.id }, gap.id + ' · ' + (AC_TEXT[gap.status] || '待验证') + (gap.text ? '：' + gap.text : ''))))) : null,
        pointGaps.length ? h('div', null, h('strong', null, '未通过的测试要点（' + pointGaps.length + ' 个）：'),
          h('ul', null, pointGaps.map((gap, index) => h('li', { key: 'pt-' + index }, gap.direction + ' · ' + (gap.point || '未命名要点') + '（' + (gap.status === 'fail' ? '失败' : gap.status === 'excluded' ? '环境受限' : '未覆盖') + '）')))) : null,
        h(UncoveredReasonFields, { view, reasons, setReasons, busy }),
        h('div', { className: 'fg-row' },
          button(remaining ? '确认带缺口结束' : '确认结束流程', 'primary', !canConfirm, () => {
            if (canConfirm) void onConfirm({ ...closureConfirmationPayload(view, manualAcs), uncoveredReasons: reasons })
          }),
          button('取消', null, busy, onCancel)))
    }

    function gapLedger(view) {
      const counts = acceptanceCounts(view)
      const pointCounts = { total: 0, pass: 0, fail: 0, uncovered: 0, excluded: 0 }
      const acGaps = []
      const pointGaps = []
      const unsigned = new Set(unsignedManualAcs(view))
      for (const item of Array.isArray(view.acceptance?.items) ? view.acceptance.items : []) {
        if (item?.status === 'pass' || unsigned.has(item?.id)) continue
        acGaps.push({ id: item?.id || '?', text: [item?.when, item?.then].filter(Boolean).join(' → ') || item?.text || '', status: item?.status || 'pending' })
      }
      for (const direction of view.test?.directions || []) {
        for (const point of direction?.points || []) {
          pointCounts.total += 1
          if (point?.result === 'pass') pointCounts.pass += 1
          else if (point?.result === 'fail') pointCounts.fail += 1
          else if (point?.result === 'excluded') pointCounts.excluded += 1
          else pointCounts.uncovered += 1
          if (point?.result !== 'pass') {
            pointGaps.push({ direction: direction?.name || direction?.id || '?', point: point?.point || point?.name || '', status: point?.result || 'uncovered' })
          }
        }
      }
      return { counts, pointCounts, acGaps, pointGaps }
    }

    /**
     * 卡住提示：S4 反复退回同一批验收标准时，把「卡在哪几条、第几轮」摆到门禁卡上。
     *
     * 只说「退回开发修复」等于把用户留在同一个循环里；说到第 3 轮会改道 S1，
     * 用户才知道再点一次会发生什么，而不是被系统悄悄换掉阶段（G20）。
     */
    function stallNotice(view) {
      const stall = view?.testStall
      const gaps = Array.isArray(stall?.gaps) ? stall.gaps.filter(Boolean) : []
      if (!gaps.length) return null
      const streak = Number.isSafeInteger(stall.streak) ? stall.streak : 1
      const detail = gaps.map((id) => id + '（' + (AC_TEXT[stall.statuses?.[id]] || '未通过') + '）').join('、')
      return h('div', { className: 'fg-tiny', 'aria-label': '退回卡住说明' },
        '这些验收标准已连续 ' + streak + ' 轮退回仍没通过：' + detail + '。'
        + (streak + 1 >= TEST_STALL_MAX
          ? '下一轮退回还是同一批，就会改道 S1 重新调 scope——改代码这条路已经证明走不通了。'
          : '还剩 ' + (TEST_STALL_MAX - streak) + ' 轮；同一批缺口一直不变就会改道 S1。'))
    }

    /**
     * 改道说明：被扔回 S1 时，最要紧的是「为什么回来」。
     *
     * 回到 S1 只看见文档卡，用户会以为流程正常往回走了一格——其实是同一批 AC 卡了三轮、
     * 改代码这条路已经证明走不通。不说清就会照着原样重交一遍，然后再撞一次。
     */
    function redirectNotice(view) {
      const stall = view?.testStall
      const redirects = Number.isSafeInteger(stall?.redirects) ? stall.redirects : 0
      if (view?.stage !== 'S1' || redirects <= 0) return null
      const gaps = Array.isArray(stall?.gaps) ? stall.gaps.filter(Boolean) : []
      if (!gaps.length) return null
      const detail = gaps.map((id) => id + '（' + (AC_TEXT[stall.statuses?.[id]] || '未通过') + '）').join('、')
      return h('div', { className: 'fg-tiny', 'aria-label': '改道说明' },
        '这条流程已从测试阶段改道回需求分析 ' + redirects + ' 次：' + detail
        + ' 连续没通过，改代码修不好。换一种能量测的验收办法会重新计轮次；照原样重交，退回几次就又会改道。')
    }

    /** 退回原因的界面说法：与宿主 lib/rollback.js 的 ROLLBACK_REASON_TEXT 同义，客户端不 import 宿主模块。 */
    const ROLLBACK_TEXT = {
      user: '用户手动退回',
      'test-rejected': '测试未通过',
      'review-rejected': '评审未通过',
      'upgrade-after-review': '升档后重做评审',
      'upgrade-scope-overflow': '升档后发现超出范围',
      'scope-commands-missing': '命令清单缺命令',
    }

    /**
     * 谁发起的这次退回。与原因分开看：以前命令被拒之后的人工退回也记成「用户手动退回」，
     * 统计「评审侧退回占比」必然算错（G28）。
     */
    const ROLLBACK_TRIGGER_TEXT = {
      user: '用户退回',
      review: '评审退回',
      test: '测试退回',
      upgrade: '升档退回',
      'command-denied': '补命令退回',
    }

    /** 修复清单条目的三个机器码：状态、严重度、来源。查不到就留空，绝不把英文码甩给用户。 */
    const REMEDIATION_STATUS_TEXT = { fail: '未通过', uncovered: '未覆盖', pending: '待验证', pass: '已通过', resolved: '已修复' }
    const REMEDIATION_SEVERITY_TEXT = { CRITICAL: '严重', MAJOR: '重要', MINOR: '次要' }
    const REMEDIATION_SOURCE_TEXT = { acceptance: '验收标准', review: '评审发现' }

    /** 一张退回单说成人话：编号、谁发起、为什么、补了什么说明、依据什么。 */
    function rollbackLastLine(counts) {
      const last = counts?.last
      if (!last || !last.to) return ''
      const who = ROLLBACK_TRIGGER_TEXT[last.trigger] || '退回'
      const why = ROLLBACK_TEXT[last.reason] || ''
      const head = '最近一次' + (last.id ? '（' + last.id + '）' : '') + '：' + who + (why && why !== who ? ' · ' + why : '') + '，退到 ' + last.to + '。'
      const note = last.note ? last.note + (/[。！？.!?]$/.test(last.note) ? '' : '。') : ''
      const evidence = Array.isArray(last.evidence) && last.evidence.length
        ? '依据：' + last.evidence.slice(0, 3).join('；') + (last.evidence.length > 3 ? ' 等 ' + last.evidence.length + ' 条' : '') + '。'
        : ''
      return head + note + evidence
    }

    /**
     * 退回累计账说成人话：先按「谁发起」拆，再补最近一张单的说明与依据。
     * testStall 只说「同一批卡了几轮」，但复盘时更想知道「一共被退回几次、每次是谁为什么」。
     * 一次都没退过时返回 null，不占版面。
     */
    /** 被拦产物与决定方式说成人话：英文码不上界面（与 lib/blocks.js 同一张表的界面副本，本文件单闭包不能 import）。 */
    const BLOCK_KIND_TEXT = { align: '对齐确认', 'dev-summary': '开发交付', review: '评审报告', test: '测试报告' }
    const BLOCK_DECISION_TEXT = { 'needs-revision': '要求补证据后重提', halt: '自动模式拦下' }

    /**
     * 交件被拦说成人话：被打回几次、哪一份产物、最近一次为什么。
     * 与「已退回 N 次」分开念——被拦不换阶段，混进退回次数会让「退回占比」跟着算错。
     */
    function blockNoticeLine(blocks) {
      const total = Number.isSafeInteger(blocks?.total) ? blocks.total : 0
      if (total <= 0) return ''
      const byKind = blocks?.byKind && typeof blocks.byKind === 'object' ? blocks.byKind : {}
      const parts = Object.entries(byKind)
        .filter(([, n]) => Number.isSafeInteger(n) && n > 0)
        .sort((a, b) => b[1] - a[1])
        .map(([kind, n]) => (BLOCK_KIND_TEXT[kind] || '其他产物') + ' ' + n + ' 次')
      const last = blocks?.last
      const tail = last && last.stage
        ? '最近一次' + (last.id ? '（' + last.id + '）' : '') + '：' + last.stage + ' 的' +
          (BLOCK_KIND_TEXT[last.kind] || '产物') + '，' + (BLOCK_DECISION_TEXT[last.decision] || '被拦下') +
          (Number.isSafeInteger(last.reasons) && last.reasons > 0 ? '，' + last.reasons + ' 条原因' : '') +
          (last.first ? '。第一条：' + last.first : '。')
        : ''
      return '交件被拦 ' + total + ' 次' + (parts.length ? '（' + parts.join('、') + '）' : '') + '。' + tail
    }

    function rollbackNotice(view) {
      const counts = view?.rollbacks
      const total = Number.isSafeInteger(counts?.total) ? counts.total : 0
      const blockLine = blockNoticeLine(view?.blocks)
      // 一次都没退过、却被打回过：过去这里直接返回 null，界面只剩一句「一切顺利」。
      if (total <= 0) {
        return blockLine ? h('div', { className: 'fg-tiny', 'aria-label': '交件被拦说明' }, blockLine) : null
      }
      const byTrigger = counts.byTrigger ?? {}
      const useTrigger = Object.keys(byTrigger).length > 0
      const source = useTrigger ? byTrigger : (counts.byReason ?? {})
      const label = useTrigger ? ROLLBACK_TRIGGER_TEXT : ROLLBACK_TEXT
      // 不认识的键不能把英文码甩给用户（坏快照留下的键名）：归到「其他」并保留条数，
      // 合计仍与「已退回 N 次」对得上，不会出现「分项加起来比总数少」。
      const named = []
      let others = 0
      for (const [key, n] of Object.entries(source)) {
        if (!Number.isSafeInteger(n) || n <= 0) continue
        if (label[key]) named.push([label[key], n])
        else others += n
      }
      const parts = named.sort((a, b) => b[1] - a[1]).map(([name, n]) => name + ' ' + n + ' 次')
      if (others > 0) parts.push('其他 ' + others + ' 次')
      return h('div', { className: 'fg-tiny', 'aria-label': '退回累计说明' },
        '本流程已退回 ' + total + ' 次' + (parts.length ? '：' + parts.join('、') : '') + '。' + rollbackLastLine(counts) +
        (blockLine ? ' ' + blockLine : ''))
    }

    /** 流程结束方式说成人话：服务端给什么就说什么，未结束就是 null。 */
    function ReviewOverrideDetails({ record, text }) {
      if (!record || !text) return null
      const rows = [
        ['阻塞发现', record.blockingFindingIds],
        ['证据未核实的角度', record.unverifiedAngles],
        ['未核实的轻微缺陷', record.unverifiedDefectIds],
        ['严重发现缺证据字段的角度', record.droppedAngles],
        ['未覆盖的角度', record.coverageAngles],
        ['发现全部因缺字段被丢弃的角度', record.rejectedAngles],
      ]
      return h('details', { className: 'fg-list' },
        h('summary', null, '评审越过：' + text),
        record.reason ? h('div', { className: 'fg-tiny' }, '接受原因：' + record.reason) : null,
        ...rows.filter(([, ids]) => ids?.length).map(([label, ids]) =>
          h('div', { key: label, className: 'fg-tiny' }, label + '：' + ids.join('、'))))
    }

    const CLOSURE_TEXT = { passed: '全部验收通过', accepted_with_gaps: '带缺口结束', skipped: '跳过验收门禁', timed_out: '门禁等待超时' }
    function closureOf(view) {
      return view.closure?.kind ? view.closure : null
    }

    // 弹窗正文按 4000 字符切段：命令输出动辄上百 KB，一次铺进 DOM 会让弹窗卡死。
    const OUTPUT_CHUNK = 4000

    function outputChunksOf(value) {
      const text = typeof value === 'string' ? value : ''
      const chunks = []
      for (let start = 0; start < text.length; start += OUTPUT_CHUNK) chunks.push(text.slice(start, start + OUTPUT_CHUNK))
      return chunks.length ? chunks : ['']
    }

    // 「起止字节」按真实字节报：中文一个字三字节，拿字符下标当字节会骗人。
    function outputByteOffsets(chunks) {
      const encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null
      const offsets = [0]
      for (const chunk of chunks) offsets.push(offsets[offsets.length - 1] + (encoder ? encoder.encode(chunk).length : chunk.length))
      return offsets
    }

    /**
     * 命令原始输出弹窗。
     *
     * 账本里只有字节数、段数和是否截断，正文要按 id 现取，
     * 所以加载中与读取失败都得如实显示：拿空正文冒充读到的输出，等于告诉用户「命令什么都没打印」。
     */
    function CommandOutputDialog({ workspaceId, flowId, output, onClose }) {
      const titleId = useRef(null)
      if (!titleId.current) titleId.current = 'fg-flow-output-' + (++dialogSeq)
      const closeRef = useRef(null)
      const [state, setState] = useState({ status: 'loading' })
      useEffect(() => {
        let live = true
        postJson('/hub/flow/output', { workspaceId, flowId, id: output.id })
          .then((data) => { if (live) setState({ status: 'ready', text: typeof data?.text === 'string' ? data.text : '' }) })
          .catch((error) => { if (live) setState({ status: 'failed', message: error?.message || '读取原始输出失败' }) })
        // 弹窗可能在请求途中被关掉：回来的结果不再往已经卸下的组件里写。
        return () => { live = false }
      }, [workspaceId, flowId, output.id])
      const metaParts = []
      if (typeof output.bytes === 'number') metaParts.push(output.bytes + ' 字节')
      if (typeof output.chunks === 'number') metaParts.push(output.chunks + ' 段')
      if (output.truncated) metaParts.push('已截断')
      const body = () => {
        if (state.status === 'loading') return h('div', { className: 'fg-tiny' }, '正在读取…')
        if (state.status === 'failed') return h('div', { className: 'fg-tiny fg-ac-failed' }, state.message)
        const chunks = outputChunksOf(state.text)
        const offsets = outputByteOffsets(chunks)
        return h('div', { className: 'fg-output-view' }, chunks.map((chunk, index) => index === 0
          ? h('pre', { key: 0 }, chunk)
          : h('details', { key: index },
            h('summary', null, '第 ' + (index + 1) + ' 段 · ' + offsets[index] + '–' + offsets[index + 1] + ' 字节'),
            h('pre', null, chunk))))
      }
      return h(Modal, { labelledBy: titleId.current, onClose, initialFocusRef: closeRef },
        h('div', { className: 'fg-modal-head' },
          h('div', { className: 'fg-modal-heading' },
            h('h2', { id: titleId.current, className: 'fg-card-title' }, '命令原始输出'),
            metaParts.length ? h('div', { className: 'fg-tiny' }, metaParts.join(' · ')) : null),
          h(Btn, { buttonRef: closeRef, onClick: onClose }, '关闭')),
        h('div', { className: 'fg-modal-plain' }, body()))
    }

    function AcceptanceCard({ view, workspaceId }) {
      const acceptance = view.acceptance
      // 账本里点开的是「某一条 AC 的命令输出」，所以弹窗状态挂在卡片上：一次只开一个。
      const [outputView, setOutputView] = useState(null)
      if (!acceptance) return null
      const evidenceState = view.evidenceState
      const items = Array.isArray(acceptance.items) ? acceptance.items : []
      const counts = acceptanceCounts(view)
      // 账本里能直接给的先给：断言计数与失败行是「这条验收为什么没通过」的第一现场。
      // 完整输出要再点一次才取——命令输出可能上百 KB，铺进表里会把整张表压垮。
      const observedRows = (item) => {
        const observed = item?.observed
        if (!observed) return []
        const rows = []
        if (observed.assertions) {
          const count = (value) => (typeof value === 'number' ? String(value) : '—')
          const failed = observed.assertions.failed
          rows.push(h('div', {
            key: 'assertions',
            className: 'fg-mono' + (typeof failed === 'number' && failed > 0 ? ' fg-ac-failed' : ''),
          }, '断言：通过 ' + count(observed.assertions.passed) + ' · 失败 ' + count(failed)))
        }
        const failedLines = (Array.isArray(observed.failedLines) ? observed.failedLines : [])
          .filter((line) => typeof line === 'string' && line)
          .slice(0, 3)
        failedLines.forEach((line, index) => rows.push(h('div', {
          key: 'failed-' + index,
          className: 'fg-mono fg-ac-failed',
        }, (index === 0 ? '失败行：' : '') + line)))
        // 结项后的账本是归档件，再取一次输出只会读到同一份东西；没有工作区 id 时也一样：
        // 宁可少一个入口，也不发一次注定被拒的请求。
        if (observed.output && view.finished !== true && workspaceId && view.id) {
          rows.push(h(Btn, {
            key: 'output',
            onClick: () => setOutputView({ workspaceId, flowId: view.id, output: observed.output }),
          }, '查看原始输出'))
        }
        return rows
      }
      // 每条 AC 在计划里必须有一个要点（FG-E04）：先在「来自 scope」的计划方向里找，
      // 再找已提交报告里的结果。交件前显示「待验证」，交件后才轮到 pass/fail/未覆盖。
      const scopedPoints = (view.directions || [])
        .filter((direction) => direction?.source === 'scope')
        .flatMap((direction) => direction.pointPlan || [])
      const submittedPoints = (view.test?.directions || []).flatMap((direction) => direction?.points || [])
      const acKey = (value) => String(value ?? '').trim().toUpperCase()
      const acPoint = (id) => {
        const key = acKey(id)
        if (!key) return null
        const done = submittedPoints.find((point) => acKey(point?.id) === key)
        const planned = scopedPoints.find((point) => acKey(point?.id) === key)
        if (done) return { result: done.result, detail: String(done.detail ?? ''), point: String(done.point ?? planned?.point ?? ''), submitted: true }
        if (planned) return { result: '', detail: '', point: String(planned.point ?? ''), submitted: false }
        return null
      }
      const POINT_RESULT_TEXT = { pass: '通过', fail: '失败', uncovered: '未覆盖', excluded: '环境受限' }
      const pointCell = (item) => {
        const point = acPoint(item.id)
        if (!point) return h('div', { className: 'fg-tiny' }, '—')
        const badge = point.submitted
          ? h(Badge, { tone: { pass: 'ok', fail: 'bad', uncovered: 'warn' }[point.result] || '' }, POINT_RESULT_TEXT[point.result] || '待验证')
          : h(Badge, { tone: 'warn' }, '待验证')
        return h('div', null, badge,
          point.point ? h('div', { className: 'fg-tiny fg-prewrap' }, point.point) : null,
          point.submitted && point.detail ? h('div', { className: 'fg-tiny' }, point.detail) : null)
      }
      const awaitingManual = items.filter((item) => item.signed === false).length
      const card = h(Card, { title: '验收标准与证据' },
        h('div', { className: 'fg-tiny' }, '共 ' + counts.total + ' 项 · 通过 ' + (counts.pass - awaitingManual) + (awaitingManual ? ' · 人工待确认 ' + awaitingManual : '') + ' · 未通过 ' + counts.fail + ' · 未覆盖 ' + counts.uncovered + ' · 待验证 ' + counts.pending),
        h('div', { className: 'fg-ac-scroll' }, h('table', { className: 'fg-ac-table' },
          h('thead', null, h('tr', null, ['验收标准', '验证方法与步骤', '状态', '测试要点结果', '证据与产物', ...(evidenceState ? ['证据状态'] : [])].map((label) => h('th', { key: label, scope: 'col' }, label)))),
          h('tbody', null, items.map((item, index) => h('tr', { key: item.id || index },
            h('td', { 'data-label': '验收标准' }, h('strong', null, item.id), h('div', null, '当 ' + (String(item.when ?? '').trim() || '未填写')), h('div', null, '则 ' + (String(item.then ?? '').trim() || '未填写'))),
            h('td', { 'data-label': '验证方法与步骤' }, h('div', null, item.method || '未声明验证方法'), h('div', { className: 'fg-prewrap' }, item.procedure || '未声明验证步骤')),
            h('td', { 'data-label': '状态' }, item.signed === false
              ? h(Badge, { tone: 'warn' }, '待确认')
              : h(Badge, { tone: { pass: 'ok', fail: 'bad', uncovered: 'warn' }[item.status] || '' }, AC_TEXT[item.status] || '待验证'), item.reason ? h('div', { className: 'fg-tiny' }, item.reason) : null),
            h('td', { 'data-label': '测试要点结果' }, pointCell(item)),
            h('td', { 'data-label': '证据与产物' },
              item.command ? h('div', { className: 'fg-mono' }, '命令：' + item.command + ' · 退出码 ' + String(item.exitCode)) : null,
              ...observedRows(item),
              Array.isArray(item.citations) && item.citations.length
                ? h('ul', { className: 'fg-tiny' }, item.citations.map((citation, index) => h('li', { key: index },
                  (citation.file || '') + ':' + String(citation.line ?? '') + ' · ' + (citation.anchor || ''))))
                : null,
              item.summary ? h('div', { className: 'fg-prewrap' }, item.summary) : null,
              item.artifact ? h('div', { className: 'fg-mono' }, '产物：' + item.artifact) : null),
            evidenceState ? h('td', { 'data-label': '证据状态' },
              h(Badge, { tone: evidenceState[index]?.status === 'verified' ? 'ok' : 'warn' },
                { verified: '证据已核验', missing: '缺少证据', excluded: '环境受限', unsigned: '待你确认' }[evidenceState[index]?.status] || '缺少证据'),
              evidenceState[index]?.reason ? h('div', { className: 'fg-tiny' }, evidenceState[index].reason) : null) : null))))))
      return h(react.Fragment, null, card, outputView ? h(CommandOutputDialog, {
        workspaceId: outputView.workspaceId,
        flowId: outputView.flowId,
        output: outputView.output,
        onClose: () => setOutputView(null),
      }) : null)
    }

    function SummaryCard({ view }) {
      const summary = view.stageSummary
      if (!summary && !view.runtime && !view.snapshot) return null
      const counts = summary?.verification || acceptanceCounts(view)
      const awaitingManual = (view.acceptance?.items ?? []).filter((item) => item.signed === false).length
      const stateText = { complete: '已完成', completed: '已完成', partial: '部分完成', pending: '待完成', verified: '已核对', mismatch: '版本不一致', unverified: '未核对', running: '执行中', idle: '空闲', failed: '失败', pass: '通过', fail: '未通过', uncovered: '未覆盖' }
      const line = (label, item, fallback) => h('div', { className: 'fg-item', key: label }, h('strong', null, label + '：'), item?.text || stateText[item?.status] || fallback)
      const run = view.runtime
      return h(Card, { title: '阶段摘要' },
        h('div', { className: 'fg-list' },
          line('实现', summary?.implementation, '尚无实现摘要'),
          h('div', { className: 'fg-item' }, h('strong', null, '验证：'), '通过 ' + (counts.pass - awaitingManual) + ' / ' + counts.total + (awaitingManual ? ' · 人工待确认 ' + awaitingManual : '') + ' · 未通过 ' + counts.fail + ' · 未覆盖 ' + counts.uncovered + ' · 待验证 ' + counts.pending),
          line('生效', summary?.runtime, run ? stateText[run.status] || '未核对' : '未核对'),
          line('执行', summary?.execution, '尚无执行记录')),
        summary?.review ? h('div', { className: 'fg-tiny' }, '评审：' + summary.review.total + ' 个角度') : null,
        summary?.test ? h('div', { className: 'fg-tiny' }, '测试：' + summary.test.total + ' 个方向') : null,
        view.snapshot ? h('div', { className: 'fg-tiny' }, view.snapshot.complete ? '范围文件快照已完整采集。' : '范围文件快照采集不完整。', (view.snapshot.errors || []).map((error) => typeof error === 'string' ? error : error.message || JSON.stringify(error)).join('；')) : null,
        h('details', { className: 'fg-disclosure fg-diagnostics' }, h('summary', null, '技术诊断'),
          h('div', { className: 'fg-disclosure-body' },
            h('pre', { className: 'fg-prewrap' }, JSON.stringify({ runtime: run, snapshot: view.snapshot, acceptanceVersion: view.acceptance?.version }, null, 2)))))
    }

    /**
     * 退回说明与修复清单。以前只在 S2 显示、而且把 reason 原始码直接念给用户看，
     * 退回 S1 时连说明都看不到；现在哪一档都显示，并且念中文（G28）。
     */
    function RemediationCard({ view }) {
      const remediation = view.remediation
      if (!remediation) return null
      const historical = view.finished === true || view.cancelled === true
      const items = Array.isArray(remediation.items) ? remediation.items : []
      // 空账契约：last 永远是对象，空记录是 {}。判「有没有单据」只能看单据自己的字段，
      // 不能只看对象真假——{} 会被当成一张没有字段的退回单，界面上就多出一条空说明。
      const rawLast = view.rollbacks?.last
      const last = rawLast && typeof rawLast === 'object' && !Array.isArray(rawLast)
        && ((typeof rawLast.id === 'string' && rawLast.id !== '') || typeof rawLast.trigger === 'string')
        ? rawLast
        : null
      const who = last ? (ROLLBACK_TRIGGER_TEXT[last.trigger] || '退回') : ''
      // remediation.reason 有时是机器码（'test-rejected'），有时本来就是一句人话（'验收未覆盖'）：
      // 认识的翻中文，不认识的原样显示，别把已经说清楚的说明换成一句笼统的默认文案。
      const why = ROLLBACK_TEXT[remediation.reason] || remediation.reason || ROLLBACK_TEXT[last?.reason] || ''
      const note = remediation.note || last?.note || ''
      const evidence = Array.isArray(last?.evidence) ? last.evidence : []
      const headline = (who ? who + (why && why !== who ? ' · ' + why : '') : (why || (historical ? '上次退回记录' : '依据评审与验收结果修复')))
        + (last?.id ? '（' + last.id + '）' : '')
      return h(Card, { title: historical ? '退回记录（历史）' : view.stage === 'S2' ? '本轮修复清单' : '退回说明' },
        h('div', { className: 'fg-muted' }, headline),
        note ? h('div', { className: 'fg-prewrap' }, note) : null,
        evidence.length
          ? h('div', { className: 'fg-tiny' }, '依据：' + evidence.slice(0, 6).join('；') + (evidence.length > 6 ? ' 等 ' + evidence.length + ' 条' : ''))
          : null,
        items.length ? h('div', { className: 'fg-list' }, items.map((item, index) => h('div', { className: 'fg-item', key: index },
          h(Badge, { tone: item.status === 'pass' || item.status === 'resolved' ? 'ok' : 'warn' }, historical && item.status === 'pending' ? '当时未验证' : REMEDIATION_STATUS_TEXT[item.status] || (historical ? '状态未记录' : '待修复')),
          h('strong', null, item.ac || '验收项'),
          // 状态、严重度、来源都是机器码：退回说明本身已经说人话，修复清单没理由在最后一行破功。
          h('div', { className: 'fg-tiny' },
            [REMEDIATION_SEVERITY_TEXT[item.severity], REMEDIATION_SOURCE_TEXT[item.source]].filter(Boolean).join(' · ')),
          h('div', null, item.summary)))) : h(Empty, null, historical ? '这次退回未记录具体条目。' : view.stage === 'S2' ? '没有自动生成的修复项，可补充退回说明。' : '这次退回没有可列出的修复项，按上面的说明处理。'),
        remediation.advisories?.length ? h('div', { className: 'fg-tiny' }, '另有 ' + remediation.advisories.length + (historical ? ' 条建议，当时不计入修复要求。' : ' 条建议，不计入修复要求。')) : null)
    }

    /**
     * 清单条目末尾的目录后缀：`npm run build [packages/web]` → 'packages/web'。
     *
     * 没有后缀返回 null（不显示提示）：裸条目的语义是「只认流程根目录」，
     * 界面上不用对每一条都重复一遍，但带目录的必须显式说出来——
     * 同一条命令换个目录跑的是另一个程序，用户要知道自己批准的是哪一处。
     *
     * 后缀格式的唯一事实来源是宿主 lib/index.js 的 SCOPE_DIR_SUFFIX
     * （`\s+\[([^\[\]]*)\]\s*$`）与 normalizeScopeDir：客户端跑在浏览器里，
     * 没法 import 宿主模块，只能复制一份。改后缀规则时必须两处一起改，
     * 否则判定侧已经按新规则收紧，界面还会照着旧规则显示「仅限 … 目录」——
     * 用户看到的授权范围和实际生效的不是同一个。
     */
    function scopeEntryDir(item) {
      const match = /\s+\[([^\[\]]*)\]\s*$/u.exec(String(item ?? ''))
      return match ? (match[1].trim() || '.') : null
    }

    /**
     * 待补队列条目的展示文本：队列里存的是「命令 + 目录」两个字段，
     * 界面要把它还原成和清单条目同一种写法（`npm run build [packages/web]`），
     * 否则用户看到的待补项和批准后进清单的那条对不上。
     */
    function scopeCommandLabel(entry) {
      const command = String(entry?.command ?? '')
      const dir = typeof entry?.dir === 'string' ? entry.dir : '.'
      return dir === '.' ? command : command + ' [' + dir + ']'
    }

    function fileSupplementProofs(acceptance) {
      if (!Array.isArray(acceptance)) return []
      return acceptance
        .filter((item) => item?.file && Array.isArray(item.acs) && item.acs.length)
        .map((item) => item.acs.join('、') + ' → ' + String(item.file))
    }

    /**
     * 「最近一次 scope 补录」的来源说明（R13）。
     *
     * 补录是扩大授权范围的通道：只落盘不显示，用户看到的是「清单变长了」，
     * 却看不出是谁让它变长的、凭什么——那等于记了账不给看。
     * 命令侧早就有「用户补的 / Agent 申请」分档，文件侧照着同一套说话。
     */
    function supplementSourceText(entry) {
      // R22：三档，不是两档。第 2 代之前的记录没有 by，迁移表把它补成 'unknown'；
      // 那一档必须单独说「来源未记录」，不能落到「用户点」那一支——把 Agent 的扩权
      // 申请显示成用户自己点的，方向正好反了。
      const source = entry.by === 'agent' ? 'Agent 申请'
        : entry.by === 'user' ? '用户点「补进 scope」'
          : '来源未记录（这一条记于还没有区分批准方的版本）'
      const at = entry.at ? entry.at.replace('T', ' ').slice(0, 19) : ''
      const proofs = fileSupplementProofs(entry.acceptance)
      return '来源：' + source + (at ? '，' + at : '') +
        (proofs.length
          ? '；作证的验收标准：' + proofs.join('；')
          : (entry.by === 'user' ? '（用户补录不需要 AC 举证）' : ''))
    }

    /**
     * 文件待补队列（R11）：越界写被拒时系统记下的那几次请求，逐条问用户补不补。
     *
     * 以前这里是两个空输入框：用户得自己记住被拒的路径、再手打一遍。
     * 手打的路径没有任何一次真实请求作依据——那等于让「补范围」变成凭记忆重写清单，
     * 用户批的与系统记的从此不是同一份。现在入口只在有待补项时出现，
     * 勾中的只能是系统记过的那几条。
     */
    function ScopeSupplement({ sessionId, view }) {
      const [busy, setBusy] = useSessionAction(sessionId)
      const [error, setError] = useState(null)
      const pending = Array.isArray(view?.pendingFiles) ? view.pendingFiles : []
      const keyOf = (entry) => entry.selectionKey ?? String(entry.path ?? '')
      const signature = pending.map(keyOf).join('\n')
      const [chosen, setChosen] = useState(() => pending.map(keyOf))
      const [confirmDecline, setConfirmDecline] = useState(false)
      // 队列变了就重置勾选与确认态：留着上一次的选择会让人以为「怎么没生效」。
      useEffect(() => {
        setChosen(pending.map(keyOf))
        setConfirmDecline(false)
      }, [signature])
      if (!pending.length) return null
      const toggle = (key) => setChosen((list) => (list.includes(key) ? list.filter((one) => one !== key) : [...list, key]))
      const submit = async (action, files) => {
        setError(null)
        await runAction(setBusy, setError, () => act(sessionId, action, { files }))
      }
      return h('div', { className: 'fg-list', role: 'group', 'aria-label': '待补文件' },
        h('div', { className: 'fg-sec-title' }, '有 ' + pending.length + ' 个路径不在冻结 scope 里'),
        h('div', { className: 'fg-tiny' },
          '批准后，选中的路径会追加到冻结 scope，流程留在 S2 继续开发。'
          + '未补录的路径仍会被拒。'),
        h('div', { className: 'fg-list' }, pending.map((entry, index) => {
          const agentRequest = entry.request?.by === 'agent'
          const proofs = agentRequest ? fileSupplementProofs(entry.request.acceptance) : []
          return h('label', { key: 'file-' + index, className: 'fg-item fg-check' },
            h('input', { type: 'checkbox', checked: chosen.includes(keyOf(entry)), disabled: busy,
              onChange: () => toggle(keyOf(entry)) }),
            h('span', { className: 'fg-mono' }, String(entry.path ?? entry.requested ?? '')),
            h('span', { className: 'fg-tiny' }, '（' + (entry.stage ?? '?') + ' 阶段被拒）'),
            entry.reason ? h('span', { className: 'fg-tiny' }, String(entry.reason)) : null,
            agentRequest ? h('span', { className: 'fg-tiny' }, 'Agent 申请') : null,
            proofs.length ? h('span', { className: 'fg-tiny' }, '作证的验收标准：' + proofs.join('；')) : null)
        })),
        error ? h('div', { className: 'fg-err', role: 'alert' }, error) : null,
        confirmDecline
          ? h('div', { className: 'fg-list' },
              h('div', { className: 'fg-warn' }, '不补之后这些路径仍然会被拒绝，依赖它们的改动只能走「回到需求分析调整 scope」。'),
              h('div', { className: 'fg-row' },
                h(Btn, { tone: 'danger', disabled: busy || !chosen.length,
                  onClick: () => { void submit('decline-scope-files', chosen) } }, '确认不补'),
                h(Btn, { disabled: busy, onClick: () => setConfirmDecline(false) }, '再想想')))
          : h('div', { className: 'fg-row' },
              h(Btn, { tone: 'primary', disabled: busy || !chosen.length,
                onClick: () => { void submit('supplement-scope', chosen) } },
                chosen.length === pending.length ? '补进 scope' : '补进 scope（' + chosen.length + ' 条）'),
              h(Btn, { disabled: busy, onClick: () => setConfirmDecline(true) }, '不补，继续')))
    }

    /** 文件清单按路径拼成树：目录各占一行，文件挂在它下面。 */
    function fileTreeRows(files) {
      const roots = []
      const index = new Map()
      for (const file of files) {
        const parts = String(file ?? '').split('/')
        let level = roots
        let prefix = ''
        for (let depth = 0; depth < parts.length; depth += 1) {
          const name = parts[depth]
          if (!name) continue
          prefix = prefix + '/' + name
          let node = index.get(prefix)
          if (!node) {
            node = { key: prefix, name, depth, children: [] }
            index.set(prefix, node)
            level.push(node)
          }
          level = node.children
        }
      }
      const rows = []
      const walk = (nodes) => {
        for (const node of nodes) {
          rows.push(node)
          walk(node.children)
        }
      }
      walk(roots)
      return rows
    }

    /** 命令清单的使用规则：说清「批准了什么」。长句只写一份，别再散在各处。 */
    const COMMAND_RULES = "清单内的命令在 S2 / S4 直接执行，没有别的开关；npm run * 和 pnpm run * 只覆盖一个明确的脚本名。脚本参数写在 -- 之后，包管理器选项须把具体命令单独列入清单。方括号后缀是执行目录（npm run build [packages/web]），没有后缀的条目只认流程根目录——同一条命令换个目录跑的是另一个程序，所以目录也一起批准。用 && 连接的多段命令，每一段都单独判定：要么整条写进清单，要么每一段各自在清单里。;、||、|、& 连接的组合一律不接受（它们会在前一段失败后接着跑、或换掉执行体）。"

    /**
     * 这次要做成的事：S1 门禁上用户真正要核的那一屏。
     *
     * 以前这一屏是 Agent 写的一段自由 HTML（塞在 iframe 里，点不动、引不了、没法只打回第二条），
     * 而文件与命令清单反倒被逐条结构化、逐条体检。核对的力气花在实现细节上，
     * 「这是不是我要的东西」反而没人问。现在反过来：功能在前，验收标准挂在每条功能上，
     * 文件与命令收进技术细节。
     */
    /**
     * 每个文件、每条命令各为哪条验收标准服务。
     *
     * 这两份清单本来就该从验收标准推导出来，而不是让用户逐条审：他判断不了
     * 「该不该改 src/auth/store.ts」，但判断得了「这条功能是不是我要的」。
     * 所以归属要一眼可见——不是给用户多一项要审的东西，而是让「没人认领」的条目自己露出来。
     */
    function scopeServesOf(criteria) {
      const files = new Map()
      const commands = new Map()
      const push = (map, key, id) => {
        const text = String(key ?? '').trim().replace(/\\/g, '/')
        if (!text) return
        if (!map.has(text)) map.set(text, [])
        if (!map.get(text).includes(id)) map.get(text).push(id)
      }
      for (const item of criteria ?? []) {
        const id = item?.id ?? '（无 id）'
        const verification = item?.verification ?? {}
        const declaredFiles = Array.isArray(verification.files) ? verification.files : (Array.isArray(item?.files) ? item.files : [])
        const declaredCommands = Array.isArray(verification.commands) ? verification.commands : (Array.isArray(item?.commands) ? item.commands : [])
        for (const file of declaredFiles) push(files, file, id)
        for (const command of declaredCommands) push(commands, command, id)
      }
      return { files, commands }
    }

    function FeatureList({ features, criteria, declined }) {
      const known = new Set((criteria ?? []).map((item) => item?.id))
      const serves = scopeServesOf(criteria)
      const refused = Array.isArray(declined) ? declined : []
      return h('div', { className: 'fg-list', 'aria-label': '这次要做成的事' },
        h('h3', { className: 'fg-sec-title' }, '这次要做成的事'),
        features.map((feature) => {
          // 这条功能牵动多少文件、多少命令：把两个抽象数字挂到功能上，用户才知道
          // 「这一条值不值得批」，而不是对着一整页路径猜。
          const acs = new Set(Array.isArray(feature?.acs) ? feature.acs : [])
          const served = (map) => [...map.values()].filter((ids) => ids.some((id) => acs.has(id))).length
          const fileCount = served(serves.files)
          const commandCount = served(serves.commands)
          return h('div', { key: 'feature-' + feature.id, className: 'fg-item fg-feature' },
          h('div', { className: 'fg-row' },
            h(Badge, { tone: 'info' }, feature.id),
            h('strong', null, feature.what)),
          feature.why ? h('div', { className: 'fg-tiny' }, '为什么：' + feature.why) : null,
          feature.done_when ? h('div', null, '怎么算做完：' + feature.done_when) : null,
          feature.not_doing ? h('div', { className: 'fg-tiny' }, '这一条不做：' + feature.not_doing) : null,
          Array.isArray(feature.acs) && feature.acs.length
            ? h('div', { className: 'fg-tiny' }, '验收：' + feature.acs.map((id) => (known.has(id) ? id : id + '（没有这条验收标准）')).join('、'))
            : h('div', { className: 'fg-tiny' }, '没有挂验收标准：S4 不会为它产出证据，做没做成只能靠人看。'),
          fileCount || commandCount
            ? h('div', { className: 'fg-tiny' }, '这条要用到 ' + fileCount + ' 个文件、' + commandCount + ' 条命令（展开下面的技术细节可见）。')
            : h('div', { className: 'fg-tiny' }, '这一条没有声明要动哪些文件、跑哪些命令：做完之后没人能说清改动落在哪。'),
          refused.includes(feature.id)
            ? h('div', { className: 'fg-tiny' }, '你上次对这一条提了修改意见；Agent 改完会重新提交。')
            : null)
        }),
        h('div', { className: 'fg-tiny' }, '这一屏是你真正要核的：这几件事是不是你要的。文件与命令是它们的实现细节，收在下面的「技术细节」里。'))
    }

    /** 文件、命令、影响面：机器要用的东西，默认收起。 */
    function TechAppendix({ files, commands, sources, contracts, pending, hint, criteria, onTrim }) {
      const [open, setOpen] = useState(false)
      const serves = scopeServesOf(criteria)
      const rows = fileTreeRows(files)
      const commandDirs = commands
        .map((item) => ({ text: String(item ?? ''), dir: scopeEntryDir(item) }))
        .filter((entry) => entry.dir && entry.dir !== '.')
      return h('div', { className: 'fg-list', 'aria-label': '技术细节' },
        h(Btn, { tone: 'quiet', expanded: open, onClick: () => setOpen((value) => !value) },
          (open ? '收起技术细节' : '技术细节') + '：' + files.length + ' 个文件、' + commands.length + ' 条命令、' + contracts.length + ' 条共用契约'),
        open ? h('div', { className: 'fg-list' },
          h('div', { className: 'fg-sec-title' }, '允许改动的文件'),
          files.length
            ? h('div', { className: 'fg-tree', role: 'tree', 'aria-label': '允许改动的文件' },
                rows.map((node) => h('div', {
                  key: 'tree-' + node.key,
                  role: 'treeitem',
                  className: 'fg-tree-row' + (node.children.length ? ' fg-tree-dir' : ''),
                  style: { paddingInlineStart: (node.depth * 14) + 'px' },
                  // 树里只显示这一段的名字，完整路径靠 title 兜底：用户悬停能看到
                  // 「到底是 src 下还是 packages 下的这个文件」，缩进本身只表达层级。
                  title: node.key.replace(/^\//, ''),
                }, (node.children.length ? '▸ ' : '· ') + node.name
                  // 文件自己说不出「为哪条验收标准服务」，它就是一份没人能说明用途的授权。
                  // 这里不拦，只让它露出来——同一条判据在 S1 体检里会进「验收方案缺口」。
                  + (node.children.length
                    ? ''
                    : ' · ' + (serves.files.get(node.key.replace(/^\//, '')) ?? ['没有验收标准认领']).join('、')))))
            : h(Empty, null, '未声明文件白名单——任何写操作都会被阻断。'),
          h('div', { className: 'fg-sec-title' }, '允许直接执行的命令'),
          commands.length
            ? h('div', null,
                h('pre', { className: 'fg-code', 'aria-label': '允许直接执行的命令' }, commands.join('\n')),
                // 带目录后缀的条目要把「在哪个目录跑」写出来：只显示命令原文，
                // 用户会以为它和别的条目一样在流程根执行——同一条命令换个目录跑的是另一个程序。
                commandDirs.length
                  ? h('div', { className: 'fg-list', 'aria-label': '命令的执行目录' }, commandDirs.map((entry, index) => h('div', { key: 'cd-' + index, className: 'fg-tiny' },
                      '「' + entry.text + '」仅限 ' + entry.dir + ' 目录内执行')))
                  : null,
                // 命令与验收标准的归属逐条写出来：用户判断的是功能，命令为谁服务要一眼看得见。
                commands.length
                  ? h('div', { className: 'fg-list', 'aria-label': '命令的归属' }, commands.map((entry, index) => {
                      const label = String(entry ?? '')
                      const acs = serves.commands.get(label.trim().replace(/\\/g, '/')) ?? []
                      // 收回入口只给「没有任何验收标准依赖它」的那条：判据由服务端按冻结 scope
                      // 里的验收标准自己算，界面不替它判，只把入口摆在这条命令旁边。
                      return h('div', { key: 'ca-' + index, className: 'fg-tiny fg-row' },
                        h('span', null, '「' + label + '」 · ' + (acs.length ? [...new Set(acs)].join('、') : '没有验收标准认领')),
                        !acs.length && onTrim
                          ? h(Btn, { tone: 'quiet', onClick: () => onTrim(label) }, '去掉这条命令的授权')
                          : null)
                    }))
                  : null,
                sources.length
                  ? h('div', { className: 'fg-tiny' }, '来源：' + sources.map((entry) => (entry?.command ?? '') + ' ← ' + (entry?.from || '未标注')).join('；'))
                  : null,
                pending && !sources.length
                  ? h('div', { className: 'fg-tiny' }, '这些命令没有标注来源：没法核对它们是照着 package.json 的 scripts 写的，还是凭印象编的。')
                  : null,
                h('div', { className: 'fg-tiny' }, COMMAND_RULES + hint))
            : h('div', { className: 'fg-tiny' }, '未列出可执行命令：S2 跑构建、S4 跑测试时只能执行只读命令。' + hint),
          h('div', { className: 'fg-sec-title' }, '本次会动的共用契约与已知约束'),
          contracts.length
            ? h('div', null,
                h('div', { className: 'fg-list' }, contracts.map((item, index) => h('div', { key: 'k-' + index, className: 'fg-item' }, item))),
                h('div', { className: 'fg-tiny' }, '评审发现的归属据此判定：挂不上这里之外的验收标准、或落在上面文件白名单之外的发现，只作提示、不进重做清单。'))
            : h('div', { className: 'fg-tiny' }, '未声明影响面。评审只能按文件白名单猜边界，出现范围外发现时容易变成无休止的返工。'))
          : null)
    }
    function ScopeBlock({ scope, pending, readOnly, supplement, declined, onTrim, newFileCommandSources }) {
      const frozen = scope?.frozen === true
      const files = (pending ? scope?.files_expected_to_change : scope?.files) ?? []
      const commands = scope?.commands ?? []
      const features = scope?.features ?? []
      const contracts = (pending ? scope?.shared_contracts : scope?.sharedContracts) ?? []
      const outOfScope = (pending ? scope?.out_of_scope_explicitly : scope?.outOfScope) ?? []
      const criteria = (pending ? scope?.acceptance_criteria : scope?.acceptance) ?? []
      const dropped = pending && Array.isArray(scope?.droppedScopeEntries) ? scope.droppedScopeEntries : []
      // 命令来源只存在于待冻结的提交里：批准前要看得见「这条命令是从哪读出来的」，
      // 否则清单就是一堆不知真假的字符串，用户只能盲信。
      const verifiedSources = Array.isArray(newFileCommandSources) ? newFileCommandSources : []
      const sources = pending && Array.isArray(scope?.command_sources) ? scope.command_sources.map((entry) => {
        const from = entry?.from
        // 仅靠声明前缀可能误标未通过核验的来源，按宿主确认的命令与来源配对确认。
        if (typeof from === 'string' && from.startsWith('new-file:') &&
            verifiedSources.some((source) => source?.command === entry.command && source?.from === from)) {
          return { ...entry, from: '本轮新建 · ' + from.slice('new-file:'.length) }
        }
        return entry
      }) : []
      // 验收方案缺口：待冻结时来自提交时的体检，冻结后来自用户接受时留下的凭据。
      const acceptedRisks = Array.isArray(scope?.scopeRisks?.risks) ? scope.scopeRisks : null
      const risks = acceptedRisks ? acceptedRisks.risks : (Array.isArray(scope?.pendingScopeRisks) ? scope.pendingScopeRisks : [])
      // 阻塞项只在待冻结时存在：冻结意味着它们已经被补齐，留着会变成永远消不掉的告警。
      const blockers = pending && Array.isArray(scope?.pendingScopeBlockers) ? scope.pendingScopeBlockers : []
      // 零验收项的豁免理由：有验收标准时它没有意义，只有 0 条时才读，
      // 否则一条验收标准都没有的块会整段消失，看起来像清单漏了。
      const noAcceptance = !criteria.length && scope?.noAcceptance && typeof scope.noAcceptance === 'object'
        ? scope.noAcceptance : null
      const shown = (value) => (typeof value === 'string' && value.trim() ? value : '未填写')
      // R11：补录分两条路——文件在本卡上逐条问（原地追加，留 S2），
      // 命令只能退回需求分析重新批准（它要重新过一遍验收标准）。
      const commandGapHint = '清单外的变更性命令一律拒绝，须补进清单后才能执行。' +
        (supplement || pending ? '文件越界会在本卡上逐条问你要不要补；命令补录须退回 S1 重新批准。' : '')
      return h(Card, { title: [pending ? '待冻结 scope' : '冻结 scope', frozen
        ? h(Badge, { key: 'f', tone: 'ok' }, '已冻结')
        : h(Badge, { key: 'f', tone: 'warn' }, pending && !readOnly ? '批准后生效' : '未冻结')] },
        scope?.withoutDocApproval ? h('div', { className: 'fg-tiny' }, '注意：scope 是在对齐确认未获批准的情况下冻结的。') : null,
        pending && !readOnly ? h('div', { className: 'fg-tiny' }, '这份清单由 Agent 随对齐确认一并提交。点「批准并冻结 scope」后，开发阶段只允许改动下面列出的文件；项目根之外的路径与绝对路径会被插件剔除，不参与放行。') : null,
        // 被剔除的越界条目不能静默消失：用户批准前要知道 Agent 曾经报过什么。
        pending && (dropped.length
          ? h('div', null,
              h('div', { className: 'fg-sec-title' }, '已剔除的越界条目'),
              h('div', { className: 'fg-list' }, dropped.map((entry, index) => h('div', { key: 'x-' + index, className: 'fg-item fg-mono' }, entry))),
              h('div', { className: 'fg-tiny' }, '这些条目在项目根之外或不是合法相对路径，已被拒绝，不会放行任何写入。'))
          : null),
        supplement,
        scope?.lastSupplement ? h('div', { className: 'fg-list', role: 'group', 'aria-label': '最近一次 scope 补录' },
          h('div', { className: 'fg-sec-title' }, '最近一次 scope 补录'),
          h('div', { className: 'fg-tiny' }, supplementSourceText(scope.lastSupplement)),
          ...scope.lastSupplement.files.map((file, index) => h('div', { key: 'file-' + index, className: 'fg-item fg-mono' }, '文件：' + file)),
          ...scope.lastSupplement.commands.map((command, index) => h('div', { key: 'command-' + index, className: 'fg-item fg-mono' }, '命令：' + command))) : null,
        features.length
          ? h(FeatureList, { features, criteria, declined })
          : h('div', { className: 'fg-tiny', role: 'alert' }, '这份 scope 没有功能清单：用户没有可核的东西，只能批准一堆文件和命令。'),
        outOfScope.length ? h('div', { className: 'fg-sec-title' }, '明确不做') : null,
        outOfScope.length ? h('div', { className: 'fg-list' }, outOfScope.map((item, index) => h('div', { key: 'o-' + index, className: 'fg-item' }, item))) : null,
        // 零验收项时规则允许「这次不验」，但界面必须把这句理由摆出来：
        // 不摆，S4 账本上那个 0 就没法解释，用户只能猜是漏了还是故意。
        noAcceptance
          ? h('div', { 'aria-label': '本次不设验收项' },
              h('div', { className: 'fg-sec-title' }, '本次不设验收项'),
              noAcceptance.state === 'declared'
                ? h('div', { className: 'fg-item' }, '理由：' + noAcceptance.reason)
                : h('div', { className: 'fg-warn', role: 'alert' }, noAcceptance.state === 'blank'
                  ? '声明了不设验收项，但只写了标题、没写理由：' + (noAcceptance.entry || '（空条目）')
                  : '没有写明「本次为什么不设验收项」。'),
              h('div', { className: 'fg-tiny' }, 'S4 不会产出任何验收证据，结项时账本是 0 条。'))
          : null,
        // 阻塞项不提供「接受」：它们不是取舍，是缺了就没法核对。
        blockers.length
          ? h('div', { 'aria-label': '验收方案阻塞项' },
              h('div', { className: 'fg-sec-title' }, '验收方案阻塞项（批准前必须补齐）'),
              h('div', { className: 'fg-list' }, blockers.map((item, index) => h('div', { key: 'blk-' + index, className: 'fg-item' },
                h(Badge, { tone: 'bad' }, (item.acs || []).join('、') || '验收方案'),
                h('div', null, item.message)))),
              h('div', { className: 'fg-tiny' }, '这些不是「可以接受的风险」：缺了就没法在 S4 核对，补齐后这里会自动消失。'))
          : null,
        // 缺口要一直摆在这儿：冻结前是「还没补」，冻结后是「用户明确接受了」。
        risks.length
          ? h('div', { 'aria-label': '验收方案缺口' },
              h('div', { className: 'fg-sec-title' }, pending ? '验收方案缺口（批准前需确认）' : '验收方案缺口（用户已接受）'),
              h('div', { className: 'fg-list' }, risks.map((risk, index) => h('div', { key: 'risk-' + index, className: 'fg-item' },
                h(Badge, { tone: 'warn' }, (risk.acs || []).join('、') || '验收方案'),
                h('div', null, risk.message)))),
              acceptedRisks?.note
                ? h('div', { className: 'fg-tiny' }, '用户补充的接受原因：' + acceptedRisks.note)
                : null,
              // 接受缺口不等于接受「随便什么证据」：这句话在冻结前后都成立，两处都留着。
              h('div', { className: 'fg-tiny' }, 'S4 仍然按每条 AC 声明的方法核验证据：缺口不会被当成通过，unit 证据也顶不了 integration。'))
          : null,
        criteria.length ? h('div', { className: 'fg-sec-title' }, '验收标准') : null,
        criteria.length ? h('div', { className: 'fg-list', 'aria-label': '验收标准' }, criteria.map((item, index) => h('div', { key: 'a-' + index, className: 'fg-item' },
          h('div', null,
            h('div', { className: 'fg-mono' }, item?.id ?? 'AC-' + (index + 1)),
            // 空值写「未填写」而不是留白：一片空白看起来像排版问题，
            // 用户看不出这条 AC 本来就缺触发条件——那正是 S4 会记未覆盖的原因。
            h('div', null, '当 ' + shown(item?.when)),
            h('div', null, '则 ' + shown(item?.then)),
            h('div', null, '验证方法：' + (item?.method || '未声明')),
            h('div', { className: 'fg-prewrap' }, '验证步骤：' + (item?.procedure || '未声明')))))) : null,
        h(TechAppendix, { files, commands, sources, contracts, pending, hint: commandGapHint, criteria, onTrim }))
    }

    /** PRD 4.5：开发规则在 S2 里是结构化检查清单，S3 会逐条核对。 */
    function RuleCard({ view }) {
      const rules = Array.isArray(view.rules) ? view.rules : []
      return h(Card, { title: ['开发规则检查清单', h(Badge, { key: 's', tone: 'info' }, 'S2 开发')] },
        rules.length
          ? h('div', { className: 'fg-list' }, rules.map((rule, index) => h('div', { key: 'r-' + index, className: 'fg-item fg-rule' },
              h('strong', null, rule.name),
              (rule.points ?? []).length
                ? h('div', { className: 'fg-tiny' }, (rule.points ?? []).join('；'))
                : null)))
          : h(Empty, null, '当前没有启用的开发规则。可以在右侧「阶段设置 → 开发规则」里勾选或追加。'),
        h('div', { className: 'fg-tiny' }, 'S3 的正确性与风格角度会逐条核对这些规则，未遵守的会出现在评审发现里。'))
    }

    /**
     * R3：自动通过被阻塞项拦下时的说明。
     *
     * 它和「等待已中断」是两件相反的事：中断是系统出了状况（宿主重启、等满上限），
     * 这里是系统按规则替你停下了——清单本身就是它停下的理由。两件事用同一句话讲，
     * 用户会去刷新、去对话里补一句「继续」，而真正该做的是看这几条、决定要不要切回
     * 「每步确认」或者直接点按钮。
     */
    function AutoBlockedNote({ view, lead }) {
      const items = Array.isArray(view.autoBlocked?.items) ? view.autoBlocked.items : []
      const steps = Array.isArray(view.autoBlocked?.nextSteps) ? view.autoBlocked.nextSteps : []
      if (!items.length) return null
      return h('div', { 'aria-label': '这一关为什么停下来等你' },
        h('div', { className: 'fg-tiny' }, lead ?? ('这一关有 ' + items.length + ' 条阻塞项，等你判断：')),
        h('div', { className: 'fg-list' }, items.map((item, index) => {
          // 与 items 同序同长（写侧保证）：空串不渲染，不拿上一条的动作凑数。
          const step = typeof steps[index] === 'string' ? steps[index] : ''
          return h('div', { key: 'ablk-' + index, className: 'fg-item' },
            h('div', null, item),
            step ? h('div', { className: 'fg-tiny' }, '可以这样处理：' + step) : null)
        })),
        h('div', { className: 'fg-tiny' }, '这几条不是错误，是自动通过替你判断不了的地方：觉得可以先不管就直接点下面的按钮，要每关都停下来确认就把门禁模式切成「每步确认」。'))
    }
    /**
     * R19 的另一面：自动通过也要出声。
     *
     * autoPassed 一直进快照、进事件、进视图投影，但界面从来没有渲染过它——于是
     * 「这一关是谁批的」只有翻库才知道。fast 档默认自动通过，用户可能一次按钮都没点过
     * 就走到结项，看到的却和逐关点过一模一样。这里把每关当时核过的判据逐条摆出来：
     * 不信任「系统看过」这句话的人，可以直接对账。
     */
    function AutoPassedNote({ view }) {
      const passed = view.autoPassed && typeof view.autoPassed === 'object' ? view.autoPassed : null
      if (!passed) return null
      // 没有判据的自动放行不渲染：autoPassed 一定是写侧带着 checks 落的（R19），
      // 读不到只可能是坏数据，替它编一句「这一关是旧版本放行的」等于给坏数据背书。
      const stages = ['S1', 'S2', 'S3', 'S4'].filter((stage) =>
        Array.isArray(passed[stage]?.checks) && passed[stage].checks.length)
      if (!stages.length) return null
      return h('div', { 'aria-label': '这几关是系统自动放行的' },
        h('div', { className: 'fg-tiny' }, '下面这 ' + stages.length + ' 关没有人为你点过按钮，是系统按规则放行的。每关当时核过的东西逐条列在这里：'),
        stages.map((stage) => {
          const entry = passed[stage] ?? {}
          const checks = Array.isArray(entry.checks) ? entry.checks : []
          return h('div', { key: 'apass-' + stage },
            h('div', { className: 'fg-sec-title' }, stage + '（第 ' + (entry.round ?? 1) + ' 轮）'),
            h('div', { className: 'fg-list' }, checks.map((item, index) => h('div', { key: 'apass-' + stage + '-' + index, className: 'fg-item' }, item))))
        }),
        h('div', { className: 'fg-tiny' }, '判据里有你没想到的内容，就把门禁模式切成「每步确认」：下一关会停下来等你。'))
    }

    // 门禁模式：auto 没有阻塞项就直接放行，manual 每关都等确认。随时可切。
    // 开关放在门禁卡里，因为人往往就是被卡住的那一刻才想起来要切。
    function GateModeToggle({ sessionId, view }) {
      const [busy, setBusy] = useState(false)
      // 切模式失败同样要说话：按钮的选中态来自轮询，失败时它不会变，
      // 用户看到的只有「点了没反应」（G15）。
      const [error, setError] = useState(null)
      const auto = view.gateMode === 'auto'
      // R3：读 autoBlocked（与 gateBlockers 同一个字段，语义更明确）。
      const blockers = Array.isArray(view.autoBlocked?.items) ? view.autoBlocked.items : []
      const change = async (mode) => {
        setError(null)
        await runAction(setBusy, setError, () => act(sessionId, 'setGateMode', { mode }))
      }
      return h('div', { className: 'fg-mode', 'aria-label': '门禁模式' },
        h('div', { className: 'fg-row' },
          h('span', { className: 'fg-sec-title' }, '门禁模式'),
          h(Btn, { tone: auto ? 'primary' : null, disabled: busy || auto, onClick: () => { void change('auto') } }, '自动通过'),
          h(Btn, { tone: auto ? null : 'primary', disabled: busy || !auto, onClick: () => { void change('manual') } }, '每步确认')),
        h('div', { className: 'fg-tiny' }, auto
          ? '没有阻塞项就直接进入下一阶段，有阻塞项时才停下来等你。自动通过不放开任何权限：命令仍只按冻结 scope 的清单放行。'
          : '每个阶段出口都停下来等你点通过。切成自动通过后，没有阻塞项的关卡会自己往下走，随时可以切回来。'),
        auto && blockers.length
          ? h(AutoBlockedNote, { view, lead: '这一关没有自动通过，因为：' })
          : null,
        error ? h('div', { className: 'fg-err', role: 'alert' }, error) : null)
    }

    const AUTO_COMMAND_GAP_NOTE = '命令仍会被拒绝。自动档单有待补命令不阻塞门禁，其他实际阻塞项照常生效。'
    const DECLINE_COMMAND_GAP_NOTE = '不补时命令仍会被拒绝。验收按实际证据判断，缺少有效证据的验收项通过原渠道记录。'

    // 待补命令的二选一：补，或者不补。两个按钮都在门禁上，一处决定、一处生效。
    //
    // 原来这里是「点【查看】→ 再点【只补这条命令】」，那条路任何阶段都能走，
    // 于是清单可以在 Agent 干活干到一半时被悄悄加长——用户既不知道加的是什么时机，
    // 也没机会说不。现在命令一旦被拒就进队列，只在门禁出口问一次。
    //
    // 勾选默认全选：被拒的命令通常是一批，逐条点开是多余的劳动；
    // 但每一条都摊在眼前，用户能去掉自己不想授权的那条。
    function CommandGapDecision({ sessionId, view, busy, setBusy, setError }) {
      const pending = Array.isArray(view.pendingCommands) ? view.pendingCommands : []
      const keyOf = (entry) => entry.selectionKey ?? scopeCommandLabel(entry)
      const signature = pending.map((entry) => keyOf(entry)).join('\n')
      const [chosen, setChosen] = useState(() => pending.map(keyOf))
      const [confirmDecline, setConfirmDecline] = useState(false)
      // 队列变了就重置勾选与确认态：留着上一次的选择会让人以为「怎么没生效」。
      useEffect(() => {
        setChosen(pending.map(keyOf))
        setConfirmDecline(false)
      }, [signature])
      if (!pending.length) return null
      const toggle = (command) => setChosen((list) => (list.includes(command) ? list.filter((one) => one !== command) : [...list, command]))
      const eligible = pending.filter((entry) => entry.canSupplement !== false && chosen.includes(keyOf(entry)))
      const eligibleCount = new Set(eligible.map((entry) => entry.supplementEntry ?? keyOf(entry))).size
      const capacity = pending[0].supplementCapacity
      const overCapacity = Number.isInteger(capacity) && eligibleCount > capacity
      const submit = async (action, commands) => {
        setError(null)
        await runAction(setBusy, setError, () => act(sessionId, action, { commands }))
      }
      const [first] = pending
      const supplementNote = first.supplementConsequence ?? '补录会退回需求分析重新批准范围，本轮评审与测试需要重跑。命令在批准前仍会被拒绝。'
      const declineNote = first.declineConsequence ?? DECLINE_COMMAND_GAP_NOTE
      return h('div', { className: 'fg-command-gap', 'aria-label': '待补命令' },
        h('div', { className: 'fg-sec-title' }, '有 ' + pending.length + ' 条命令不在冻结 scope 清单里'),
        view.gateMode === 'auto' ? h('div', { className: 'fg-tiny' }, AUTO_COMMAND_GAP_NOTE) : null,
        h('div', { className: 'fg-tiny' }, supplementNote + declineNote),
        h('div', { className: 'fg-list' }, pending.map((entry, index) => h('label', { key: 'pend-' + index, className: 'fg-item fg-check' },
          h('input', {
            type: 'checkbox',
            checked: chosen.includes(keyOf(entry)),
            disabled: busy,
            onChange: () => toggle(keyOf(entry)),
          }),
          h('span', { className: 'fg-mono' }, scopeCommandLabel(entry)),
          h('span', { className: 'fg-tiny' }, '（' + (entry.stage ?? '?') + ' 阶段被拒）'),
          entry.canSupplement === false
            ? h('span', { className: 'fg-tiny' }, entry.supplementIssue?.message ?? ('无法补录。' + (entry.directoryError ?? '命令或目录无法完整写入清单。')))
            : null))),
        confirmDecline
          ? h('div', { className: 'fg-list' },
              h('div', { className: 'fg-warn' }, declineNote),
              h('div', { className: 'fg-row' },
                h(Btn, { tone: 'danger', disabled: busy || !chosen.length, onClick: () => { void submit('declineScopeCommands', chosen) } }, '确认不补'),
                h(Btn, { disabled: busy, onClick: () => setConfirmDecline(false) }, '再想想')))
          : h(react.Fragment, null,
              overCapacity ? h('div', { className: 'fg-warn' }, '命令清单最多还能补 ' + capacity + ' 条，请减少勾选。') : null,
              h('div', { className: 'fg-row' },
                h(Btn, { tone: 'primary', disabled: busy || !eligibleCount || overCapacity, onClick: () => { void submit('reopenScopeForCommands', eligible.map(keyOf)) } },
                  eligibleCount === pending.length ? '补进清单并重新批准' : '补进清单（' + eligibleCount + ' 条）并重新批准'),
                h(Btn, { disabled: busy, onClick: () => setConfirmDecline(true) }, '不补，继续'))))
    }

    /** 申请单上的时间：deniedAt 是 ISO 串，addedAt 是毫秒数，两种都认。 */
    function requestTimeText(entry) {
      const raw = entry?.deniedAt ?? entry?.addedAt
      if (raw === null || raw === undefined || raw === '') return ''
      const date = typeof raw === 'number' ? new Date(raw) : new Date(String(raw))
      return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN', { hour12: false })
    }

    // 补录申请单（G41）：补进清单的命令，连同被拒时的现场一起摊在 S1 上。
    // 与「待补命令」那张卡分工不同：那张是给用户做决定的，这张是给 Agent 交代的——
    // 用户在这里要看的只有一件事：我批进来的命令，Agent 有没有说清它们证明哪一条验收标准。
    // R6：补录有两个来源（门禁按钮 by='user'、Agent 用 flowgate_commands 申请 by='agent'），
    // 界面必须按事实分开说。一律写成「你补的」，用户会以为是自己干的事。
    function ScopeRequestList({ view }) {
      const requests = Array.isArray(view.scopeRequests) ? view.scopeRequests : []
      if (!requests.length) return null
      const unattested = requests.filter((entry) => !entry.setup && !(Array.isArray(entry.attestedBy) && entry.attestedBy.length))
      const agentCount = requests.filter((entry) => entry?.by === 'agent').length
      const userCount = requests.length - agentCount
      const title = agentCount
        ? '清单里新加了 ' + requests.length + ' 条命令'
        : '你补进清单的 ' + requests.length + ' 条命令'
      const lead = agentCount
        ? (userCount
          ? '其中 ' + userCount + ' 条是你在门禁上补的，' + agentCount + ' 条是 Agent 主动申请的。'
            + 'Agent 只能申请「真的被拒过一次」的命令，清单里没有的东西它补不进去——要不要放行仍然由你决定。'
          : '这 ' + agentCount + ' 条都是 Agent 主动申请的：它当时被这些命令拒过，现在把它们摆到你面前。'
            + '它加不进清单里没有的东西，但要不要放行仍然由你决定。')
        : '这些命令是你在门禁上补进来的，现在等着重新批准 scope。'
      return h('div', { className: 'fg-request-list', 'aria-label': '补录申请单' },
        h('div', { className: 'fg-sec-title' }, title),
        h('div', { className: 'fg-tiny' },
          lead + '验收命令须写进对应验收标准的 verification.commands。前置命令随清单审批。'),
        unattested.length
          ? h('div', { className: 'fg-warn' }, '其中 ' + unattested.length + ' 条还没有验收标准为它作证：补上之前这份 scope 冻结不了。')
          : null,
        h('div', { className: 'fg-list' }, requests.map((entry, index) => {
          const attested = Array.isArray(entry.attestedBy) ? entry.attestedBy : []
          const when = requestTimeText(entry)
          const where = entry.deniedStage ? entry.deniedStage + ' 阶段被拒' : '被拒阶段未知'
          const source = entry?.by === 'agent' ? 'Agent 申请' : '你补的'
          return h('div', { key: 'req-' + index, className: 'fg-request-item' },
            h('div', { className: 'fg-mono' }, entry.entry ?? scopeCommandLabel(entry)),
            h('div', { className: 'fg-tiny' }, source + ' · ' + where + (entry.context ? '，当时在：' + entry.context : '') + (when ? '，' + when : '')),
            entry.deniedBecause ? h('div', { className: 'fg-tiny' }, '被拒原因：' + entry.deniedBecause) : null,
            h('div', { className: 'fg-tiny' }, entry.setup ? '前置命令，随清单审批' : attested.length
              ? '已由 ' + attested.join('、') + ' 作证'
              : '还没有验收标准为它作证'))
        })))
    }

    // 命令放行没有开关：唯一通道是 S1 批准过的 scope 清单，清单内的命令在 S2 / S4 直接执行。
    // 这里只做展示——补与不补都在门禁上决定，这张卡不提供任何入口。
    function CommandAccess({ view }) {
      const commands = view.scope?.commands ?? []
      const pending = Array.isArray(view.pendingCommands) ? view.pendingCommands : []
      const declined = Array.isArray(view.declinedCommands) ? view.declinedCommands : []
      return h(react.Fragment, null,
        h('div', { className: 'fg-tiny' }, '命令只按对齐确认里批准过的 scope 清单放行：清单内的命令在开发与测试阶段直接执行，不需要在这里勾选任何开关。'),
        commands.length
          ? h('div', { className: 'fg-list' }, commands.map((item, index) => {
              const dir = scopeEntryDir(item)
              return h('div', { key: 'cmd-' + index, className: 'fg-item fg-mono' }, item,
                dir ? h('span', { className: 'fg-tiny' }, '· 仅限 ' + (dir === '.' ? '流程根目录' : dir + ' 目录') + '内执行') : null)
            }))
          : h('div', { className: 'fg-tiny' }, 'scope 清单里没有命令：现在只能跑只读命令。' + (view.stage === 'S2' ? '需要跑构建或测试时可在冻结 scope 卡补录。' : '需要跑构建或测试时回需求分析补清单。')),
        pending.length
          ? h('div', { 'aria-label': '待补的命令' },
              h('div', { className: 'fg-sec-title' }, '有 ' + pending.length + ' 条命令被拒绝，等你决定'),
              h('div', { className: 'fg-list' }, pending.map((entry, index) => {
                const dir = scopeEntryDir(scopeCommandLabel(entry))
                return h('div', { key: 'pd-' + index, className: 'fg-item fg-mono' }, scopeCommandLabel(entry),
                  dir ? h('span', { className: 'fg-tiny' }, '· 仅限 ' + (dir === '.' ? '流程根目录' : dir + ' 目录') + '内执行') : null)
              })),
              h('div', { className: 'fg-tiny' }, '可在右侧门禁卡选择补录或不补。' + (view.gateMode === 'auto' ? AUTO_COMMAND_GAP_NOTE : '')))
          : null,
        declined.length
          ? h('div', { 'aria-label': '已明确不补的命令' },
              h('div', { className: 'fg-sec-title' }, '已明确不补的 ' + declined.length + ' 条命令'),
              h('div', { className: 'fg-list' }, declined.map((entry, index) => {
                const dir = scopeEntryDir(scopeCommandLabel(entry))
                return h('div', { key: 'dc-' + index, className: 'fg-item fg-mono' }, scopeCommandLabel(entry),
                  dir ? h('span', { className: 'fg-tiny' }, '· 仅限 ' + (dir === '.' ? '流程根目录' : dir + ' 目录') + '内执行') : null)
              })),
              h('div', { className: 'fg-tiny' }, DECLINE_COMMAND_GAP_NOTE))
          : null)
    }

    /** 按采集结论展示冻结清单与本轮改动的对应关系。 */
    function ReconcileNote({ reconcile }) {
      if (!reconcile || !reconcile.scopeFiles) return null
      const listOf = (key) => Array.isArray(reconcile[key]) ? reconcile[key] : []
      const hasAttribution = ['absent', 'unknown', 'preexisting'].every((key) => Array.isArray(reconcile[key]))
      const untouched = listOf('untouched')
      const unlisted = listOf('unlisted')
      const paths = (list, tag) => {
        const shown = list.slice(0, 12)
        return [
          h('div', { className: 'fg-list' }, shown.map((path) => h('div', { key: tag + path, className: 'fg-mono fg-item' }, path))),
          list.length > shown.length ? h('div', { className: 'fg-tiny' }, '还有 ' + (list.length - shown.length) + ' 个没列出来。') : null,
        ]
      }
      const group = (label, list, tag, heading) => list.length
        ? h('div', { 'aria-label': label },
            h('div', { className: 'fg-tiny' }, heading ?? (label + '（' + list.length + ' 个）')),
            ...paths(list, tag))
        : null
      return h('div', { 'aria-label': '清单对账' },
        h('div', { className: 'fg-tiny' },
          '冻结清单点了 ' + reconcile.scopeFiles + ' 个文件，' +
          (hasAttribution ? '本轮采集到 ' : '旧摘要记录了 ') + reconcile.changed + ' 个改动。'),
        group('存在但未采到改动', hasAttribution ? untouched : [], 'u'),
        group('采集时不存在', listOf('absent'), 'a'),
        group('本轮改动归属待确认', hasAttribution ? listOf('unknown') : untouched, 'k'),
        group('开发前已存在的未跟踪文件', listOf('preexisting'), 'p'),
        group('清单外的改动', unlisted, 'o', '另有 ' + unlisted.length + ' 个改动不在冻结清单里。'))
    }

    function DevCard({ view, readOnly = false }) {
      const changes = view.devChanges
      const reconcile = changes?.error ? null : changes?.reconcile
      // 旧摘要只有全局行数和文件列表，逐文件的意图、行数和范围未知。
      const files = Array.isArray(changes?.files) ? changes.files : []
      const untracked = new Set(Array.isArray(changes?.untracked) ? changes.untracked : [])
      const rows = Array.isArray(changes?.rows) ? changes.rows : files.map((path) => ({ path, isNew: untracked.has(path) }))
      const outside = rows.filter((row) => row.inScope === false)
      const insideOrUnknown = rows.filter((row) => row.inScope !== false)
      const newCount = rows.filter((row) => row.isNew).length
      return h(Card, { title: ['开发变更', h(Badge, { key: 's', tone: 'info' }, 'S2 开发')] },
        changes
          ? h('div', null,
              h('div', { className: 'fg-row' },
                h(Badge, { tone: 'info' }, rows.length + ' 个文件'),
                !Array.isArray(changes.rows) && changes.added != null ? h(Badge, { tone: 'ok' }, '+' + changes.added) : null,
                !Array.isArray(changes.rows) && changes.removed != null ? h(Badge, { tone: 'bad' }, '-' + changes.removed) : null,
                newCount ? h(Badge, { tone: 'warn' }, newCount + ' 个新增') : null),
              h(ReconcileNote, { reconcile }),
              rows.length
                ? h('div', { className: 'fg-dev-table-scroll' },
                    h('table', { className: 'fg-dev-table', 'aria-label': '开发文件变更' },
                      h('thead', null, h('tr', null,
                        h('th', { scope: 'col' }, '文件'),
                        h('th', { scope: 'col' }, '改动意图'),
                        h('th', { scope: 'col' }, '新增行'),
                        h('th', { scope: 'col' }, '删除行'))),
                      h('tbody', null, [...outside, ...insideOrUnknown].map((row) =>
                        h('tr', { key: row.path, className: row.inScope === false ? 'fg-dev-out-of-scope' : undefined },
                          h('td', null,
                            h('span', { className: 'fg-mono' }, row.path),
                            row.inScope === false || row.isNew
                              ? h('div', { className: 'fg-dev-file-labels' },
                                  row.inScope === false ? h(Badge, { tone: 'bad' }, '范围外') : null,
                                  row.isNew ? h(Badge, { tone: 'warn' }, '新增') : null)
                              : null),
                          h('td', null, row.intent || '—'),
                          h('td', null, row.added ?? '—'),
                          h('td', null, row.removed ?? '—'))))))
                : changes.error ? null : h('div', { className: 'fg-tiny' }, 'git 未报告任何改动。'),
              // 采集不到不等于没有变更：把宿主给的原因原样显示，别让空摘要看起来像「什么都没改」。
              changes.error ? h('div', { className: 'fg-err' }, changes.error) : null)
          : h(Empty, null, '完成开发后生成变更摘要。'),
        readOnly ? null : h(react.Fragment, null,
          h('div', { className: 'fg-hr' }),
          h(CommandAccess, { view }),
          h('div', { className: 'fg-tiny' }, '代码写工具始终只允许修改 scope 内的文件。')))
    }

    // -----------------------------------------------------------------------
    // S3：评审
    // -----------------------------------------------------------------------

    /**
     * 发现自带的证据行。这里只把评审写下的字段摊开，不做任何推导：
     * 用户要判断的正是「这条结论有没有被核对过」，界面替他补全反而看不出差别。
     */
    function findingEvidenceLines(finding) {
      const lines = []
      const evidence = finding?.evidence
      if (typeof evidence === 'string' && evidence.trim()) lines.push('位置证据：' + evidence)
      if (finding?.unverified === true && finding?.unverifiedReason) lines.push('未核实原因：' + finding.unverifiedReason)
      const repro = finding?.repro
      if (repro) {
        lines.push('复现：' + [repro.when, '期望 ' + (repro.expected ?? '—'), '实际 ' + (repro.actual ?? '—')]
          .filter(Boolean).join(' → '))
      }
      const basis = finding?.basis
      if (basis?.quote || basis?.conflict) {
        lines.push('设计依据：' + [basis?.quote ? '「' + basis.quote + '」' : '', basis?.conflict].filter(Boolean).join(' 与 '))
      }
      if (finding?.counter?.attempt) lines.push('自我反驳：' + finding.counter.attempt)
      return lines
    }

    function FindingList({ angle, compact }) {
      const findings = Array.isArray(angle?.findings) ? angle.findings : []
      const row = (finding, index) => {
        const basis = findingEvidenceLines(finding)
        return h('div', { key: 'fi-' + index, className: 'fg-item fg-finding' },
          h(Badge, { tone: SEV_TONE[finding?.severity] ?? '' }, finding?.severity ?? 'MINOR'),
          finding?.acMatched ? h(Badge, { tone: 'info' }, finding.ac) : null,
          h('span', { className: 'fg-mono' }, (finding?.file ?? '') + (finding?.line ? ':' + finding.line : '')),
          finding?.acMatched === false ? h(Badge, { tone: 'warn' }, '未归属验收标准') : null,
          finding?.acMatched && finding?.fileInScope === false ? h(Badge, { tone: 'warn' }, 'scope 外文件') : null,
          finding?.unverified === true ? h(Badge, { tone: 'warn' }, '未核实') : null,
          h('span', { className: 'fg-finding-summary' }, finding?.summary ?? ''),
          basis.length
            ? h('details', { className: 'fg-disclosure fg-finding-basis' }, h('summary', null, '依据'),
              h('div', { className: 'fg-disclosure-body' },
                basis.map((line, lineIndex) => h('div', { key: 'b-' + lineIndex, className: 'fg-tiny' }, line))))
            : null)
      }
      const visible = compact ? findings.slice(0, 3) : findings
      const remaining = compact ? findings.slice(3) : []
      const omitted = angle?.omittedCounts
      return h('div', { className: 'fg-list' },
        findings.length ? visible.map(row) : h('div', { className: 'fg-tiny' }, '该角度没有发现。'),
        remaining.length ? h('details', { className: 'fg-disclosure fg-findings-more' }, h('summary', null, '展开其余 ' + remaining.length + ' 条发现'),
          h('div', { className: 'fg-disclosure-body fg-list' }, remaining.map(row))) : null,
        omitted?.total > 0 ? h('div', { className: 'fg-tiny' }, '另有 ' + omitted.total + ' 条发现超过保存上限，统计仍已计入：CRITICAL ' + (omitted.critical || 0) + ' · MAJOR ' + (omitted.major || 0) + ' · MINOR ' + (omitted.minor || 0)) : null)
    }

    // 连退趋势：单轮数字看不出是在收敛还是在发散，最近几轮的阻塞数才是判断依据。
    // 与宿主侧 observeStall 同一口径：streak 是「同一批已经退过几轮」，limit 由 view 给出。
    function reviewStallLine(view) {
      const ledger = view.reviewLedger
      const stall = ledger?.stall ?? null
      const history = Array.isArray(ledger?.history) ? ledger.history.slice(-5) : []
      if (!stall && history.length < 2) return null
      const limit = Number.isSafeInteger(stall?.limit) ? stall.limit : 3
      const parts = []
      if (stall && Number.isSafeInteger(stall.streak) && stall.streak > 1) {
        parts.push('同一批阻塞发现已连续退回 ' + stall.streak + ' 轮，再退 ' + Math.max(1, limit - stall.streak) + ' 轮就会改道 S1：该改验收方案，而不是继续改同一处代码')
      }
      if (stall && Number.isSafeInteger(stall.redirects) && stall.redirects > 0) parts.push('已改道 ' + stall.redirects + ' 次')
      const trend = history.map((entry) => '第 ' + entry.round + ' 轮 阻塞 ' + (entry.blocking ?? 0) + ' · 建议 ' + (entry.advisories ?? 0))
      return h('div', { className: 'fg-tiny' },
        (parts.length ? parts.join('；') + '。' : '') + (trend.length ? '每轮趋势：' + trend.join(' → ') : ''))
    }
    function ReviewCard({ view }) {
      const review = view.review
      if (!review) {
        return h(Card, { title: ['评审报告', h(Badge, { key: 'r', tone: 'info' }, 'S3 评审')] },
          view.actions?.skipReview
            ? h('div', { className: 'fg-warn', role: 'alert' }, '本次评审一条启用角度的结论都没交。')
            : h(Empty, null, view.reviewOverrides?.by === 'skip' ? '本轮评审已跳过。' : '等待提交评审报告。'))
      }
      const angles = Array.isArray(review.angles) ? review.angles : []

      const findings = angles.flatMap((angle) => Array.isArray(angle?.findings) ? angle.findings : [])
      // 兜底口径必须与 lib/provenance.js 的 findingCounts 同义：快照里没有 counts 时才走这里，
      // 少算一个键会让「未核实」在一部分流程里静默变成 0。
      const fallbackCounts = { total: findings.length, critical: findings.filter((item) => item.severity === 'CRITICAL').length, major: findings.filter((item) => item.severity === 'MAJOR').length, minor: findings.filter((item) => item.severity === 'MINOR').length, blocking: review.blocking || 0, advisories: review.advisories || 0, unscoped: findings.filter((item) => item.acMatched === false || item.fileInScope === false).length, unverified: findings.filter((item) => item.unverified === true).length, unverifiedSevere: findings.filter((item) => item.unverified === true && item.severity !== 'MINOR').length }
      // 按键合并而不是整体替换：快照里的 counts 可能缺后来才加的键，
      // 整体替换会让汇总行直接拼出「未归属 undefined」。缺失或非法的键回落到本地算出的值。
      const counts = {}
      for (const [key, value] of Object.entries(fallbackCounts)) {
        const stored = review.counts?.[key]
        counts[key] = Number.isSafeInteger(stored) && stored >= 0 ? stored : value
      }
      const verification = acceptanceCounts(view)
      const missingAngles = Array.isArray(review.missingAngles) ? review.missingAngles : []
      const missingNames = missingAngles.map((item) => item?.name || item?.id).filter(Boolean).join('、')

      return h(Card, { title: ['评审报告', h(Badge, { key: 'r', tone: 'info' }, 'S3 评审'),
        angles.length === 0 ? h(Badge, { key: 'b', tone: 'warn' }, '未交评审结论')
          : counts.blocking > 0 ? h(Badge, { key: 'b', tone: 'bad' }, counts.blocking + ' 个阻塞项') : h(Badge, { key: 'b', tone: 'ok' }, '无阻塞项'),
        counts.advisories > 0 ? h(Badge, { key: 'n', tone: 'warn' }, counts.advisories + ' 条仅提示') : null] },
        // 未核实单独报数：它和 severity 正交（一条 MAJOR 也可能没核实），
        // 并进 CRITICAL/MAJOR 计数会让「有几条真问题」和「有几条没核对过」混成一个数。
        h('div', { className: 'fg-tiny' }, '共 ' + counts.total + ' 条发现 · CRITICAL ' + counts.critical + ' · MAJOR ' + counts.major + ' · MINOR ' + counts.minor + ' · 未归属 ' + counts.unscoped
          + (counts.unverified > 0 ? ' · 未核实 ' + counts.unverified + (counts.unverifiedSevere > 0 ? '（其中 CRITICAL/MAJOR ' + counts.unverifiedSevere + '）' : '') : '')),
        // 本轮启用了几个角度、报告里报了几个，必须能对账：只报一个就往下走时，
        // 界面要说出「还有哪几个没结论」，否则「评过」和「没评」在屏幕上长得一样（REV-01）。
        h('div', { className: angles.length ? 'fg-tiny' : 'fg-warn' },
          angles.length ? '共 ' + angles.length + ' 个角度' : '本次评审一条角度结论都没交',
          missingNames ? '；没交结论的是：' + missingNames : ''),
        // 评审报告里顺带交的验收证据可能没站住（引用错 AC、缺 citations）。它们不挡
        // 评审签收——评审的产出是发现与结论，验收账在 S4——但一句不说就等于静默丢弃，
        // 交的人以为证据已经生效了。这里只报条数，理由在账本与报告弹层里逐条看。
        (() => {
          const entries = Array.isArray(view.review?.acceptance) ? view.review.acceptance : []
          const rejected = entries.filter((entry) => entry && entry.rejection)
          if (!rejected.length) return null
          return h('div', { className: 'fg-tiny' }, '报告里带的验收证据有 ' + rejected.length + ' / ' + entries.length
            + ' 条没有站住（' + rejected.map((entry) => String(entry?.ac ?? '')).filter(Boolean).join('、')
            + '）：它们不算验收结果，验收账以 S4 测试报告为准。')
        })(),
        // 多报的角度不在本轮启用集合里：它没有读取记录，也无法核对必读文件，
        // 所以它的结论只能当参考，不能算「这一轮评审过了」。
        Array.isArray(view.review?.unknownAngles) && view.review.unknownAngles.length
          ? h('div', { className: 'fg-tiny' }, '报告里有本轮没启用的角度：' + view.review.unknownAngles.join('、')
            + '；这些角度的结论没有读取记录可核对，只作参考。')
          : null,
        view.acceptance ? h('div', { className: 'fg-tiny' }, '验收标准：未通过 ' + verification.fail + ' · 未覆盖 ' + verification.uncovered + ' · 待验证 ' + verification.pending) : null,
        reviewStallLine(view),

        // 挡在重做清单外的发现照样列出，但要标清楚：它们不会成为返工要求。
        h('div', { className: 'fg-tiny' }, '只有已核实、严重度为 CRITICAL/MAJOR、挂得上冻结 scope 验收标准（ac）且文件在 scope 内的发现计入重做清单；其余只作提示。'),
        angles.map((angle, index) => h('section', { key: 'ang-' + index, className: 'fg-report-group' },
          h('div', { className: 'fg-row' },
            h('strong', null, angle?.name ?? '角度 ' + (index + 1)),
            h(Badge, { tone: VERDICT_TONE[angle?.verdict] ?? '' }, VERDICT_TEXT[angle?.verdict] ?? String(angle?.verdict ?? '')),
            // 主徽标永远是按发现推导出的结论；子代理自己声称的结论与推导不一致时，
            // 不覆盖也不吞掉，而是把它作为可查信号挂在旁边。
            angle?.verdictConflict ? h(Badge, { tone: 'warn' }, '声称 ' + (VERDICT_TEXT[angle.verdictConflict.declared] ?? String(angle.verdictConflict.declared ?? ''))) : null,

            // 声明写成 'Uncovered'、' uncovered ' 这类不规范写法时，判定仍按未覆盖走，
            // 但把原文挂出来：否则「它明明写了」和「系统当成没写」永远对不上账（REV-02）。
            angle?.coverageRaw ? h('span', { className: 'fg-tiny' }, '未覆盖声明写作「' + angle.coverageRaw + '」') : null,
            angle?.suggestUpgrade ? h(Badge, { tone: 'warn' }, '建议升档') : null),
          h(FindingList, { angle, compact: view.preset === 'fast' }),
          // 缺证据被丢弃的条目单独一段：它们不进重做清单、不算阻塞项，
          // 但也不能从界面上消失——丢弃要是无声的，编造就没有成本了。
          (Array.isArray(angle?.rejectedFindings) && angle.rejectedFindings.length)
            ? h('div', { className: 'fg-warn' },
              '另有 ' + angle.rejectedFindings.length + ' 条发现因缺少证据字段被丢弃（不计入阻塞项，也不进重做清单）：',
              h('div', { className: 'fg-list' }, angle.rejectedFindings.map((item, index) => h('div', { key: 'rj-' + index, className: 'fg-tiny' },
                '第 ' + (Number.isSafeInteger(item?.index) && item.index >= 0 ? item.index + 1 : index + 1) + ' 条 · ' + String(item?.severity ?? 'MINOR')
                + ' · 缺 ' + (Array.isArray(item?.missing) && item.missing.length ? item.missing.join('、') : '证据字段')))))
            : null)),
        // D4：升档只改执行深度不改范围。发现落在 scope 外时，重做 S2 也修不了，得回 S1。
        (Array.isArray(view.reviewOutsideScope) && view.reviewOutsideScope.length)
          ? h('div', { className: 'fg-err' },
              '有 ' + view.reviewOutsideScope.length + ' 条发现落在冻结 scope 之外（' +
              view.reviewOutsideScope.map((item) => item.file).join('、') +
              '）。重做开发修不了它们：要先回到需求分析阶段更新 scope.json 并重新批准。')
          : null)
    }

    // -----------------------------------------------------------------------
    // S4：测试
    // -----------------------------------------------------------------------

    function TestCard({ view }) {
      const test = view.test
      if (!test) {
        return h(Card, { title: ['测试报告', h(Badge, { key: 't', tone: 'info' }, 'S4 测试')] },
          h(Empty, null, '等待提交测试报告。'))
      }
      const directions = Array.isArray(test.directions) ? test.directions : []

      // 环境受限的点单独计数：它们不算失败，但也不该混进「全部通过」。
      const excludedCount = directions.reduce(
        (sum, direction) => sum + (Array.isArray(direction?.points) ? direction.points : []).filter((point) => point?.result === 'excluded').length,
        0,
      )

      return h(Card, { title: ['测试报告', h(Badge, { key: 't', tone: 'info' }, 'S4 测试'),
        excludedCount ? h(Badge, { key: 'e', tone: '' }, excludedCount + ' 项环境受限') : null] },
        h('div', { className: 'fg-tiny' }, '共 ' + directions.length + ' 个方向'),
        directions.map((direction, index) => {
          const points = Array.isArray(direction?.points) ? direction.points : []
          const failed = points.filter((point) => point?.result === 'fail').length
          const excluded = points.filter((point) => point?.result === 'excluded').length
          const passed = points.filter((point) => point?.result === 'pass').length
          const uncovered = points.filter((point) => point?.result === 'uncovered').length
          return h('section', { key: 'dir-' + index, className: 'fg-report-group' },
            h('div', { className: 'fg-row' },
              h('strong', null, direction?.name ?? '方向 ' + (index + 1)),

              failed > 0 ? h(Badge, { tone: 'bad' }, failed + ' 项失败')
                : uncovered > 0 ? h(Badge, { tone: 'warn' }, passed + ' 项通过 / ' + uncovered + ' 项未覆盖' + (excluded ? ' / ' + excluded + ' 项环境受限' : ''))
                  : excluded > 0 ? h(Badge, { tone: '' }, passed + ' 项通过 / ' + excluded + ' 项环境受限')
                    : points.length ? h(Badge, { tone: 'ok' }, '全部通过') : h(Badge, { tone: '' }, '尚无验证要点')),
            h('div', { className: 'fg-list' }, points.map((point, pIndex) => h('div', { key: 'p-' + pIndex, className: 'fg-item fg-test-point' },
              h(Badge, { tone: RESULT_TONE[point?.result] ?? '' }, RESULT_TEXT[point?.result] ?? String(point?.result ?? '')),
              h('span', null, point?.point ?? ''),
              point?.detail ? h('span', { className: 'fg-tiny' }, point.detail) : null,
              point?.result === 'excluded' && point?.excludeReason
                ? h('span', { className: 'fg-tiny' }, '环境限制：' + point.excludeReason)
                : null))))
        }))
    }

    // -----------------------------------------------------------------------
    // 左侧阶段导航（不可点击：阶段之间没有自由导航）
    // -----------------------------------------------------------------------

    function StageNav({ view }) {
      const stages = Array.isArray(view.stages) ? view.stages : []
      return h('nav', { className: 'fg-nav', 'aria-label': '流程阶段' },
        h('div', { className: 'fg-nav-heading' },
          h('div', { className: 'fg-sec-title' }, '流程阶段')),
        h('ol', { className: 'fg-stage-list' }, stages.map((stage, index) => {
          const status = stage?.status ?? 'pending'
          const tone = STAGE_TONE[status] ?? ''
          return h('li', {
            key: 'nav-' + index,
            className: 'fg-stage ' + status + (status === 'active' ? ' on' : ''),
            'aria-current': status === 'active' ? 'step' : undefined,
            'aria-label': (stage?.label ?? '') + ' · ' + (STAGE_TEXT[status] ?? status),
            title: '阶段之间没有自由导航，只能通过门禁推进或回退',
          },
            h('div', { className: 'fg-stage-top' },
              h('span', { className: 'fg-stage-idx' }, status === 'passed' ? h(Icon, { name: 'check' }) : stage?.id ?? 'S' + (index + 1)),
              h('span', { className: 'fg-stage-name' }, stage?.label ?? '')),
            h('div', { className: 'fg-stage-out' }, stage?.output ?? ''),
            status === 'active' || status === 'pending' ? null : h('div', { className: 'fg-stage-status' }, h(Badge, { tone }, STAGE_TEXT[status] ?? status),
               stage?.id === 'S3' && view.reviewOverrideText ? h('div', { className: 'fg-tiny' }, '评审越过：' + view.reviewOverrideText) : null,
               stage?.riskAcceptance?.reason ? h('div', { className: 'fg-tiny' }, '接受原因：' + stage.riskAcceptance.reason) : null,
               stage?.advisoryAcceptance?.advisoryIds?.length ? h('div', { className: 'fg-tiny' }, '接受建议：' + stage.advisoryAcceptance.advisoryIds.length + ' 条') : null))
        })))
    }

    // -----------------------------------------------------------------------
    // 右侧：阶段设置
    // -----------------------------------------------------------------------

    function CheckRow({ checked, name, points, onChange }) {
      return h('label', { className: 'fg-check' },
        // aria-label 让勾选框对辅助技术和自动化测试都可定位（同一面板里有多个同类勾选框）。
        h('input', { type: 'checkbox', checked, 'aria-label': name, onChange: (event) => onChange(event.target.checked) }),
        h('span', null,
          h('div', null, name),
          Array.isArray(points) && points.length
            ? h('div', { className: 'fg-tiny' }, points.join(' · '))
            : null))
    }

    // -----------------------------------------------------------------------
    // 设置弹窗：四组配置各自成面板，弹窗内切换，避免侧栏里一路往下滚
    // -----------------------------------------------------------------------

    // 分组顺序即弹窗左侧导航顺序；stage 用来决定打开时落在哪一组。
    const SETTING_GROUPS = [
      { id: 'preset', label: '执行档位', stage: 'S1' },
      { id: 'rules', label: '开发规则', stage: 'S2' },
      { id: 'angles', label: '评审角度', stage: 'S3' },
      { id: 'directions', label: '测试方向', stage: 'S4' },
      // 门禁等待上限是工作区级：等多久算「没人来」，直接决定 Agent 会不会被永久挂住。
      { id: 'gate', label: '门禁等待', stage: null },
      // 插件不认识的只读工具默认被拒；这一组是用户声明的出口。
      { id: 'allowlist', label: '只读豁免', stage: null },
    ]

    const SETTING_GROUP_BY_STAGE = { S1: 'preset', S2: 'rules', S3: 'angles', S4: 'directions' }

    // 导航里的计数用短标签，避免长档位名把分组栏撑开。
    const PRESET_SHORT = { fast: '快速', strict: '严格' }

    function settingGroupOfStage(stage) {
      return SETTING_GROUP_BY_STAGE[stage] ?? 'preset'
    }

    // 侧栏摘要与弹窗分组栏用同一口径的「已选 n/m」，避免两处各算一遍。
    function settingCounts(view) {
      const ruleIds = Array.isArray(view.ruleIds) ? view.ruleIds : (view.rules || []).map((rule) => rule.id)
      return {
        angles: (view.angles || []).length + '/' + (view.angleCatalog || []).length,
        directions: (view.directions || []).filter((direction) => direction?.source !== 'scope').length + '/' + (view.directionCatalog || []).length,
        rules: new Set(ruleIds).size + '/' + (view.ruleCatalog || []).length,
        // 门禁等待只有一项配置：显示成「10 分」比「1/1」更能回答「等多久」。
        gate: (view.gateWait?.minutes ?? view.gateWait?.fallback ?? 10) + ' 分',
        allowlist: (view.toolAllowlist || []).length,
      }
    }

    /**
     * 模态外壳：遮罩 + 居中对话框。Esc 与点遮罩都能关，打开时锁背景滚动，
     * 关闭由调用方负责把焦点还给触发按钮。测试环境的 document 是极简替身，
     * 所以这里对 body / addEventListener 都做存在性判断。
     * Tab 在卡片内首尾循环：没有这条，键盘用户会顺着背景页面跑出弹窗。
     */
    const FOCUSABLE_SELECTOR = 'button, input, select, textarea, a[href], details > summary:first-of-type:not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])'
    let dialogSeq = 0
    // 滚动锁是计数，不是「记上一个值再还原」：两个弹窗叠着开时，
    // 先关「先打开的那个」会把还开着的那个的锁提前解掉。计数到零才真解锁。
    let modalLocks = 0
    let modalOverflow

    function Modal({ labelledBy, onClose, children, initialFocusRef, topLayer = false }) {
      const overlayRef = useRef(null)
      const cardRef = useRef(null)
      const closeRef = useRef(onClose)
      closeRef.current = onClose

      const trapTab = (event) => {
        if (event.key !== 'Tab') return
        // 真实浏览器里 cardRef 一定在；currentTarget 只是测试环境（无 DOM 宿主）的兜底，
        // 两条路径不等价，别把它当成可以去掉 ref 的理由。
        const card = cardRef.current ?? event.currentTarget
        if (!card || typeof card.querySelectorAll !== 'function') return
        const focusables = Array.from(card.querySelectorAll(FOCUSABLE_SELECTOR))
          .filter((node) => node && node.disabled !== true)
        // 保存期间控件可能全部禁用；仍将 Tab 留在模态框内，避免落到背景。
        if (focusables.length <= 1) {
          event.preventDefault()
          if (focusables.length === 1) focusables[0].focus()
          else card.focus?.()
          return
        }
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        if (event.shiftKey) {
          // 卡片本身（tabIndex=-1）不在列表里，Shift+Tab 从它出发会退到背景。
          if (event.target === first || event.target === card) {
            event.preventDefault()
            last.focus()
          }
          return
        }
        if (event.target === last) {
          event.preventDefault()
          first.focus()
        }
      }

      useEffect(() => {
        // 快捷弹窗进入浏览器顶层，避免被输入区的裁剪或层叠上下文限制。
        const overlay = overlayRef.current
        if (topLayer && typeof overlay?.showModal === 'function' && !overlay.open) overlay.showModal()
        const card = cardRef.current
        if (card && typeof card.focus === 'function') card.focus()
        initialFocusRef?.current?.focus()
        if (typeof document === 'undefined') return undefined
        const onKeyDown = (event) => { if (event.key === 'Escape') closeRef.current?.() }
        const canListen = typeof document.addEventListener === 'function'
        if (canListen) document.addEventListener('keydown', onKeyDown)
        const body = document.body
        if (body?.style) {
          // 只有第一个弹窗负责记住原始值；后面的只是把计数加一。
          if (modalLocks === 0) modalOverflow = body.style.overflow
          modalLocks += 1
          body.style.overflow = 'hidden'
        }
        return () => {
          if (canListen) document.removeEventListener('keydown', onKeyDown)
          if (body?.style) {
            modalLocks = Math.max(0, modalLocks - 1)
            if (modalLocks === 0) body.style.overflow = modalOverflow === undefined ? '' : modalOverflow
          }
        }
      }, [])

      return h(topLayer ? 'dialog' : 'div', {
        className: 'fg-modal',
        ref: overlayRef,
        role: topLayer ? 'dialog' : undefined,
        'aria-modal': topLayer ? 'true' : undefined,
        'aria-labelledby': topLayer ? labelledBy : undefined,
        onKeyDown: topLayer ? trapTab : undefined,
        onCancel: topLayer ? (event) => { event.preventDefault(); closeRef.current?.() } : undefined,
        onClick: (event) => { if (event.target === event.currentTarget) closeRef.current?.() },
      }, h('div', {
        className: 'fg-modal-card',
        role: topLayer ? undefined : 'dialog',
        'aria-modal': topLayer ? undefined : 'true',
        'aria-labelledby': topLayer ? undefined : labelledBy,
        tabIndex: -1,
        ref: cardRef,
        onKeyDown: topLayer ? undefined : trapTab,
      }, children))
    }

    function SettingsDialog({ sessionId, view, onClose }) {
      const [busy, setBusy] = useSessionAction(sessionId)
      const [error, setError] = useState(null)
      const [adding, setAdding] = useState(null)
      const [adoption, setAdoption] = useState(null)
      const [name, setName] = useState('')
      const [points, setPoints] = useState('')
      // 只读豁免名单：一行一个工具名，保存时整份覆盖。
      const [allowText, setAllowText] = useState((view.toolAllowlist || []).join('\n'))
      const [group, setGroup] = useState(() => settingGroupOfStage(view.stage))
      // 门禁等待上限（分钟）：输入框留成字符串，保存时才解析——边输入边纠正会让人打不出「60」。
      // 生效值单独取一份：输入框装的是「用户想填的值」，被拒时要能拉回真正生效的那个数。
      const effectiveWaitMinutes = String(view.gateWait?.minutes ?? view.gateWait?.fallback ?? 10)
      const [waitMinutes, setWaitMinutes] = useState(effectiveWaitMinutes)
      // 每个弹窗实例用独立标题 id，多实例同屏时 aria-labelledby 不会撞；计数刻意不回退。
      const titleIdRef = useRef(null)
      if (titleIdRef.current === null) {
        dialogSeq += 1
        titleIdRef.current = 'fg-settings-title-' + dialogSeq
      }
      const titleId = titleIdRef.current

      // 服务端恒返回四阶段；视图没有 stageConfigs 时按空目录渲染，不回退到别处凑数。
      const configs = view.stageConfigs || {}
      const analysisCatalog = configs.S1?.catalog ?? []
      const analysisIds = new Set(configs.S1?.ids ?? [])
      const angleIds = new Set(configs.S3?.ids ?? [])
      const directionIds = new Set(configs.S4?.ids ?? [])
      const angleCatalog = configs.S3?.catalog ?? []
      const directionCatalog = configs.S4?.catalog ?? []
      const ruleCatalog = configs.S2?.catalog ?? []
      const ruleIds = new Set(configs.S2?.ids ?? [])

      const counts = { preset: PRESET_SHORT[view.preset] ?? view.preset ?? '', ...settingCounts(view) }
      // 规则来源必须显式：用户改的到底是「本次」还是「以后每次」，不能靠猜。
      const wsRules = view.workspaceRules || {}
      const ruleSource = configs.S2?.source || view.ruleSource
      const sourceLabels = { flow: '本次流程临时调整', workspace: '已采用的工作区默认', default: '内置默认' }
      const sourceLabel = sourceLabels[ruleSource] || '内置默认'
      const runDefaultAction = async (action, payload = {}, onStale) => {
        setError(null)
        return await runAction(setBusy, setError, () => act(sessionId, action, payload, onStale))
      }

      // 保存上限被拒时把输入框拉回仍然生效的值：留着用户填的非法值，
      // 下一次点「保存上限」还是同一条错误，而界面上的「当前生效」已经写着真值。
      const saveWaitMinutes = async () => {
        const saved = await runDefaultAction('setGateWaitMinutes', { minutes: Number(waitMinutes) })
        if (!saved) setWaitMinutes(effectiveWaitMinutes)
      }

      const stageSource = (stage) => h('div', { className: 'fg-ws-rules' },
        h('div', { className: 'fg-row' }, h('span', { className: 'fg-sec-title' }, '当前来源'),
          h(Badge, { tone: 'info' }, sourceLabels[configs[stage]?.source] || '内置默认'),
          configs[stage]?.source === 'flow' ? h(Btn, { disabled: busy, onClick: () => { void runDefaultAction('followStageDefaults', { stage }) } }, '恢复已采用的默认') : null),
        h('div', { className: 'fg-tiny' }, '勾选与追加仅影响本次流程。'))
      const toggle = async (action, id, enabled) => {
        setError(null)
        await runAction(setBusy, setError, () => act(sessionId, action, { id, enabled }))
      }

      const resetForm = () => {
        setAdding(null)
        setName('')
        setPoints('')
      }

      const submit = async () => {
        if (!name.trim()) return
        const list = points.split('\n').map((line) => line.trim()).filter(Boolean)
        const payload = { name: name.trim(), points: list }
        setError(null)
        const ok = await runAction(setBusy, setError, () => act(sessionId, adding === 'analysis' ? 'addAnalysisRule' : adding === 'angle' ? 'addAngle' : adding === 'rule' ? 'addRule' : 'addDirection', payload))
        if (ok) resetForm()
      }

      const upgrade = view.actions?.upgrade

      const saveAllowlist = async () => {
        const tools = allowText.split('\n').map((line) => line.trim()).filter(Boolean)
        await runDefaultAction('setToolAllowlist', { tools })
      }

      // G67：本流程被默认拒绝拦下过的工具。界面必须主动列出来——用户看不到
      // 「有东西被拦过」，Agent 就只能一遍遍重试，或者在报告里记一条未覆盖。
      const toolDenials = view.toolDenials || []
      const decideTool = async (name, choice) => {
        await runDefaultAction('decideToolAllowlist', { name, choice })
      }

      // 追加表单与触发按钮都固定在列表上方：列表再长，入口也不会被挤到屏幕外。
      const addArea = (kind, labels) => adding === kind
        ? h('div', { className: 'fg-list fg-form fg-modal-form' },
            h('label', { className: 'fg-field' },
              h('span', { className: 'fg-sec-title' }, labels.name),
              h('input', { className: 'fg-input', placeholder: labels.name, value: name, onChange: (event) => setName(event.target.value) })),
            h('label', { className: 'fg-field' },
              h('span', { className: 'fg-sec-title' }, labels.points),
              h('textarea', { className: 'fg-textarea', placeholder: labels.points, value: points, onChange: (event) => setPoints(event.target.value) })),
            h('div', { className: 'fg-row' },
              h(Btn, { tone: 'primary', disabled: busy || !name.trim(), onClick: () => { void submit() } }, '追加'),
              h(Btn, { disabled: busy, onClick: resetForm }, '取消')))
        : h('div', { className: 'fg-modal-actions' }, h(Btn, { disabled: busy, onClick: () => setAdding(kind) }, labels.add))

      const paneHead = (title, note) => h('div', { className: 'fg-modal-pane-head' },
        h('h3', null, title),
        note ? h('div', { className: 'fg-tiny' }, note) : null)

      const panes = {
        preset: h('div', { className: 'fg-modal-pane' },
          paneHead('执行档位', '档位决定各阶段的参数强度。'),
          h('div', { className: 'fg-row' },
            h(Badge, { tone: 'info' }, view.presetInfo?.label ?? view.preset ?? ''),
            upgrade?.allowed ? h(PresetAction, { sessionId, descriptor: upgrade, busy, run: runDefaultAction,
              label: upgrade.mode === 'reopen' ? '升档并重开需求分析' : '升档到大需求严格执行',
            }) : null),
          paneHead('需求规则', 'S1 按这些规则明确需求与验收标准。'),
          stageSource('S1'),
          addArea('analysis', { name: '规则名称', points: '检查要点，每行一条', add: '追加自定义需求规则' }),
          h('div', { className: 'fg-modal-list' }, analysisCatalog.map((rule) => h(CheckRow, {
            key: 'analysis-' + rule.id, checked: analysisIds.has(rule.id), name: rule.name, points: rule.points,
            onChange: (enabled) => { void toggle('toggleAnalysisRule', rule.id, enabled) },
          })))),
        rules: h('div', { className: 'fg-modal-pane' },
          paneHead('开发规则', 'S2 按这些规则开发，S3 的正确性与风格角度会逐条核对。'),
          h('div', { className: 'fg-ws-rules', title: '规则配置：.dsh-flowgate/config.json' },
            h('div', { className: 'fg-row' },
              h('span', { className: 'fg-sec-title' }, '当前来源'),
              h(Badge, { tone: ruleSource === 'workspace' ? 'ok' : 'info' }, sourceLabel)),
            h('div', { className: 'fg-tiny' }, '勾选与追加只影响本次流程；保存后，这个工作区里的新流程会自动继承同一套规则。'),
            h('div', { className: 'fg-row' },
              ruleSource === 'flow' ? h(Btn, { disabled: busy, onClick: () => { void runDefaultAction('followStageDefaults', { stage: 'S2' }) } }, '恢复已采用的默认') : null,
              h(Btn, { disabled: busy, onClick: () => { void runDefaultAction('saveRuleDefaults') } }, '保存为工作区默认'),
              wsRules.configured
                ? h(Btn, { disabled: busy, onClick: () => { void runDefaultAction('clearRuleDefaults') } }, '清除工作区默认')
                : null),
            h('div', { className: 'fg-tiny' },
              wsRules.configured
                ? '已保存 ' + (wsRules.ruleIds || []).length + ' 条规则到 ' + (wsRules.file || '.dsh-flowgate/config.json') + '。'
                : '工作区目前未保存默认规则。')),
          error ? h('div', { className: 'fg-tiny' }, '操作失败：' + error) : null,
          addArea('rule', { name: '规则名称', points: '检查要点，每行一条', add: '追加自定义开发规则' }),
          h('div', { className: 'fg-modal-list' }, ruleCatalog.map((rule) => h(CheckRow, {
            key: 'rule-' + rule.id,
            checked: ruleIds.has(rule.id),
            name: rule.name,
            points: rule.points,
            onChange: (enabled) => { void toggle('toggleRule', rule.id, enabled) },
          })))),
        angles: h('div', { className: 'fg-modal-pane' },
          paneHead('评审角度', 'S3 按选中的角度评审，未选中的角度不参与本轮。'),
          stageSource('S3'),
          addArea('angle', { name: '角度名称', points: '检查要点，每行一条', add: '追加自定义角度' }),
          h('div', { className: 'fg-modal-list' }, angleCatalog.map((angle) => h(CheckRow, {
            key: 'angle-' + angle.id,
            checked: angleIds.has(angle.id),
            name: angle.name,
            points: angle.points,
            onChange: (enabled) => { void toggle('toggleAngle', angle.id, enabled) },
          })))),
        directions: h('div', { className: 'fg-modal-pane' },
          paneHead('测试方向', 'S4 按选中的方向验证；子代理能执行哪些命令，由对齐确认里批准的 scope 清单决定。'),
          stageSource('S4'),
          addArea('direction', { name: '方向名称', points: '验证要点，每行一条', add: '追加自定义方向' }),
          h('div', { className: 'fg-modal-list' }, directionCatalog.map((direction) => h(CheckRow, {
            key: 'dir-' + direction.id,
            checked: directionIds.has(direction.id),
            name: direction.name,
            points: direction.points,
            onChange: (enabled) => { void toggle('toggleDirection', direction.id, enabled) },
          }))),
          h('div', { className: 'fg-tiny' }, '测试方向只决定验证什么，不决定能执行什么：子代理始终只能跑 scope 清单里的命令，代码写工具一律拒绝。清单写漏时由用户退回 S1 补清单，这里没有可勾选的授权。')),
        gate: h('div', { className: 'fg-modal-pane' },
          paneHead('门禁等待上限', 'Agent 停在门禁上最多等多久。等满上限就返回「等待超时」，而不是永久挂住。'),
          h('div', { className: 'fg-list fg-form' },
            h('label', { className: 'fg-field' },
              h('span', { className: 'fg-sec-title' }, '上限（分钟，' + (view.gateWait?.min ?? 1) + '–' + (view.gateWait?.max ?? 60) + '）'),
              h('div', { className: 'fg-tiny' }, '当前生效：' + effectiveWaitMinutes + ' 分钟'),
              h('input', {
                className: 'fg-input',
                type: 'number',
                min: view.gateWait?.min ?? 1,
                max: view.gateWait?.max ?? 60,
                step: 1,
                value: waitMinutes,
                onChange: (event) => setWaitMinutes(event.target.value),
              })),
            h('div', { className: 'fg-row' },
              h(Btn, {
                tone: 'primary',
                disabled: busy,
                onClick: () => { void saveWaitMinutes() },
              }, '保存上限'),
              h(Btn, {
                disabled: busy,
                onClick: () => { setWaitMinutes(String(view.gateWait?.fallback ?? 10)); void runDefaultAction('setGateWaitMinutes', { minutes: view.gateWait?.fallback ?? 10 }) },
              }, '恢复默认（' + (view.gateWait?.fallback ?? 10) + ' 分钟）'))),
          h('div', { className: 'fg-tiny' },
            '这是工作区级设置，改了对进行中的流程立即生效（已经挂着的等待器保持它自己的计时）。' +
            '不能设成 0：不超时正是「发布重启之后永久悬挂」这个缺陷的来路。' +
            '保存到 ' + (view.gateWait?.file || '.dsh-flowgate/config.json') + '。'),
          error ? h('div', { className: 'fg-err', role: 'alert' }, error) : null),
        allowlist: h('div', { className: 'fg-modal-pane' },
          paneHead('只读豁免', '只有插件已登记的只读刷新入口可以在当前流程获准使用，调用须为空参数。'),
          view.toolAllowlistPruned?.length ? h('div', { className: 'fg-tiny' },
            '升级后已撤销未登记的豁免：' + view.toolAllowlistPruned.join('、')) : null,
          toolDenials.length
            ? h('div', { className: 'fg-list' },
              h('div', { className: 'fg-sec-title' }, '本流程被默认拒绝拦下过 ' + toolDenials.length + ' 个工具'),
              ...toolDenials.map((item) => h('div', { className: 'fg-item', key: item.name },
                h('div', { className: 'fg-row' },
                  h('strong', null, item.name),
                  h(Badge, {
                    tone: item.allowlisted ? 'ok' : (item.decision === 'deny' ? 'info' : 'warn'),
                  }, item.allowlisted ? '已放行' : (item.decision === 'deny' ? '已维持拒绝' : item.eligible ? '待决定' : '不可豁免'))),
                h('div', { className: 'fg-tiny' },
                  '被拦 ' + item.count + ' 次 · 最近一次在 ' + (item.stage || '?') +
                  (item.decisionReason ? ' · 上次的决定理由：' + item.decisionReason : '')),
                item.reason ? h('div', { className: 'fg-tiny' }, 'Agent 的理由：' + item.reason) : null,
                item.allowlisted || item.decision === 'deny' ? null : h('div', { className: 'fg-row' },
                  item.eligible ? h(Btn, { tone: 'primary', disabled: busy, onClick: () => { void decideTool(item.name, 'allow') } }, '放行') : null,
                  h(Btn, { disabled: busy, onClick: () => { void decideTool(item.name, 'deny') } }, '维持拒绝')))))
            : null,
          h('div', { className: 'fg-list fg-form' },
            h('label', { className: 'fg-field' },
              h('span', { className: 'fg-sec-title' }, '已登记的只读工具（一行一个）'),
              h('textarea', {
                className: 'fg-textarea',
                placeholder: '例如 unlag_refresh',
                value: allowText,
                onChange: (event) => setAllowText(event.target.value),
              })),
            h('div', { className: 'fg-row' },
              h(Btn, { tone: 'primary', disabled: busy, onClick: () => { void saveAllowlist() } }, '保存豁免名单'))),
          h('div', { className: 'fg-tiny' },
            '写工具、shell 与流程自身的状态工具不能靠这里豁免。豁免只对 Agent 主会话生效，评审 / 测试子代理仍然只能读文件。'),
          error ? h('div', { className: 'fg-err', role: 'alert' }, error) : null),
      }

      return h(Modal, { labelledBy: titleId, onClose },
        h('div', { className: 'fg-modal-head' },
          h('div', { className: 'fg-modal-heading' },
            h('h2', { id: titleId, className: 'fg-card-title' }, '阶段设置'),
            h('div', { className: 'fg-tiny' }, '按分组配置，改动即时生效；Esc 或点遮罩关闭。')),
          h(Btn, { onClick: onClose, title: '关闭设置' }, '关闭')),
        error ? h('div', { className: 'fg-err', role: 'alert' }, error) : null,
        view.ruleConfig?.revision ? h('div', { className: 'fg-ws-rules' },
        view.ruleConfig?.revision ? h('div', { className: 'fg-tiny', title: view.ruleConfig.revision },
          '已采用版本 ' + view.ruleConfig.revision.slice(0, 12)) : null,
        view.ruleConfig?.adoption && !adoption ? h(Btn, { disabled: busy, onClick: () => setAdoption(view.ruleConfig.adoption) }, '采用工作区的新版本') : null,
        adoption ? h('div', { className: 'fg-list', role: 'group', 'aria-label': '确认采用工作区规则' },
          h('p', null, '采用版本 ' + adoption.revision.slice(0, 12) + ' 将重开需求分析，当前产物需重新提交。'),
          h('div', { className: 'fg-row' },
            h(Btn, { disabled: busy, tone: 'primary', onClick: async () => {
              await runDefaultAction('adoptWorkspaceConfig', adoption)
              setAdoption(null)
            } }, '确认采用并重开'),
            h(Btn, { disabled: busy, onClick: () => setAdoption(null) }, '取消'))) : null) : null,
        h('div', { className: 'fg-modal-body' },
          h('nav', { className: 'fg-modal-nav', 'aria-label': '设置分组' },
            SETTING_GROUPS.map((item) => h('button', {
              key: item.id,
              type: 'button',
              className: 'fg-modal-tab' + (group === item.id ? ' on' : ''),
              'aria-current': group === item.id ? 'true' : undefined,
              onClick: () => { resetForm(); setGroup(item.id) },
            }, h('span', null, item.label), h('span', { className: 'fg-modal-tab-count' }, counts[item.id])))),
          panes[group] ?? panes.preset))
    }

    function SettingsPanel({ sessionId, view }) {
      const [open, setOpen] = useState(false)
      const triggerRef = useRef(null)

      const counts = settingCounts(view)

      // 关闭后把焦点交给触发按钮，键盘用户可以接着操作。
      const close = () => {
        setOpen(false)
        const trigger = triggerRef.current
        if (trigger && typeof trigger.focus === 'function') trigger.focus()
      }

      return h('section', { className: 'fg-settings', 'aria-label': '阶段设置' },
        h('div', { className: 'fg-settings-heading' },
          h('h2', { className: 'fg-card-title' }, '阶段设置')),
        h('div', { className: 'fg-settings-summary' },
          h('div', { className: 'fg-tiny' }, '评审角度 ' + counts.angles + ' · 测试方向 ' + counts.directions + ' · 开发规则 ' + counts.rules),
          h(Btn, {
            buttonRef: triggerRef,
            expanded: open,
            title: '打开设置弹窗，按分组配置角度、方向与规则',
            onClick: () => setOpen(true),
          }, '配置角度与规则')),
        open ? h(SettingsDialog, { sessionId, view, onClose: close }) : null)
    }

    // -----------------------------------------------------------------------
    // 右侧：门禁
    // -----------------------------------------------------------------------

    /**
     * 「门禁还开着，但等待器没了」的说明：三种来路不能混成一句话。
     * 用户真正要知道的是「我现在点按钮会发生什么」——重启过和等满上限之后，
     * 按钮只记录决定、不会叫醒 Agent，所以必须显式让他去对话里补一句「继续」。
     */
    function gateInterruptedText(view) {
      // S1 的门禁产物是对齐确认：那个阶段 `gate.pending` 恒为 false，等待记录与原因
      // 落在 doc 段。两段合起来读，界面才不会在 S1 退回一句笼统的「请求被中断了」。
      const recovered = view.gate?.recovered ?? view.doc?.recovered ?? null
      const reason = view.gate?.waitReason ?? view.doc?.waitReason ?? null
      const minutes = view.gateWait?.minutes
      const id = view.gate?.request?.id || view.doc?.request?.id || recovered?.gateId || ''
      const idText = id ? '（门禁 id ' + id + '）' : ''
      // 按钮不是摆设：applyAction 在决策落盘后会补一条 followup 消息，等待器还在时更是直接送达。
      // 所以这里说清「点了会发生什么」，而不是让用户以为必须回对话里再补一句。
      const wakeHint = '现在点按钮仍然有效：决定会立刻生效，并给 Agent 补一条消息——如果它这一轮还在跑，这条消息会排在这一轮结束后送到，不需要你再发一句「继续」。'
      if (recovered) {
        return '宿主重启过：门禁仍在等待' + idText + '，但原来的等待器随进程一起没了。' + wakeHint
      }
      if (reason === 'timeout') {
        return 'Agent 的等待已经等满上限' + (minutes ? '（' + minutes + ' 分钟）' : '') + '就返回了' + idText + '，门禁仍然开着。' + wakeHint
      }
      if (reason === 'superseded') {
        return 'Agent 换成了新的等待，这次门禁请求已被取代' + idText + '，门禁仍然开着。' + wakeHint
      }
      if (reason === 'aborted') {
        return 'Agent 这次等待被取消了' + idText + '，门禁仍然开着。' + wakeHint
      }
      return 'Agent 已停下等你确认：上次的门禁请求被中断了（工具调用超时或宿主重启）。现在点按钮不会和它抢着推进。'
    }

    /**
     * 决定落地后的确认句。
     *
     * 有等待器时 Agent 正卡在这次门禁上，唤醒是同步送达；没有等待器（中断 / 重启 / 被取代）
     * 时走的是补发消息，而 followup 的语义就是「排进下一轮」——Agent 正在跑的话，
     * 用户看到按钮点了、界面却像没反应。把这件事提前说清，比让他猜「是不是没生效」便宜得多。
     */
    function gateDoneText(waiting) {
      return waiting
        ? '决定已生效，Agent 正在等这条门禁，已经直接收到。'
        : '决定已生效，按钮不用再点。已经给 Agent 补了一条消息：如果它这一轮还在跑，这条消息会排在这一轮结束后送到。'
    }

    /**
     * N11（方案 D）：S3/S4 的主按钮在门禁没开时是灰的，可界面以前只说「准备中」。
     * 用户看不出到底是报告被交件拦下了、还是 Agent 还没交、还是上次的等待器断了——
     * 这三种情况的下一步完全不同，所以这里按「最该先解决的那件事」给一句原因。
     * 只产出一句说明，按钮本身的 disabled 语义一个字都不动。
     */
    function gateBlockedReason(view, ready) {
      if (ready) return null
      if (view.stage !== 'S3' && view.stage !== 'S4') return null
      if (reportDefectsOf(view)) return '报告被拦下，门禁没有打开'
      // R3：自动通过被阻塞项拦下不是中断——这一关本来就该停下来等人判断，
      // 说成「等待已中断」会让用户去刷新，而不是去看那几条阻塞项。
      const autoItems = Array.isArray(view.autoBlocked?.items) ? view.autoBlocked.items : []
      if (autoItems.length) return '自动通过没有放行：这一关有 ' + autoItems.length + ' 条阻塞项等你判断'
      // 等待器没了但产物已交：刷新一次就能重新点，比「门禁还没打开」具体得多。
      if (view.gate?.interrupted) return '上次的门禁等待已中断，刷新后可重新点'
      const missing = view.stage === 'S3' ? !view.review : !view.test
      return missing ? 'Agent 还没提交本阶段结果' : '门禁还没打开'
    }

    /**
     * R21：门禁卡只读 view.gate.blocked 这一处，服务端只构造一次。
     */
    function reportDefectsOf(view) {
      const defects = view.gate?.blocked
      return Array.isArray(defects?.items) && defects.items.length ? defects : null
    }

    /**
     * N11：重提按钮的文案要带上「已经请求过几次」，否则用户重复点也看不出有没有记上。
     * R17：出路按产物种类分（`kind`），阶段不参与判定，与 `lib/decisions.js`
     * 的 `revisionActionText` 同一张表。
     */
    function revisionActionText(kind) {
      if (kind === 'test') return '请补齐测试证据后重提'
      if (kind === 'dev-summary') return '补齐开发交付后重新交件'
      if (kind === 'align') return '请补齐对齐确认后重提'
      return '请评审补证据后重提'
    }

    function revisionButtonLabel(revision) {
      const attempts = Number(revision.attempts) || 0
      const label = revisionActionText(revision?.kind)
      return attempts > 0 ? label + '（已请求 ' + attempts + ' 次）' : label
    }

    /**
     * N11：两条补充说明都只在「已经试过但没成」时出现。
     * 请求到第 3 次仍未补齐，说明补证据这条路走不通了，该给用户换出口；
     * lastRequest.ok === false 表示消息根本没送到 Agent，光等没用，得回对话里说一句。
     */
    function revisionHints(revision, key) {
      const nodes = []
      const attempts = Number(revision.attempts) || 0
      if (attempts >= 3) {
        nodes.push(h('div', { key: key + '-many', className: 'fg-tiny fg-warn' },
          '已经请求 ' + attempts + ' 次仍未补齐：可以考虑退回开发修复，或回 S1 调整 scope 与验收标准。'))
      }
      const last = revision.lastRequest
      if (last && last.ok === false) {
        nodes.push(h('div', { key: key + '-wake', className: 'fg-tiny fg-warn' },
          '没能自动唤醒 Agent（' + (last.reason || '宿主没有返回原因') + '）。可以在对话里发一句「请按门禁上的原因补齐证据后重新提交」。'))
      }
      return nodes
    }

    /**
     * N11：报告被拦下时把原因原样摊开。
     * 以前这里只有「等待 Agent 提交本阶段结果」，用户能看到的唯一出路是「退回开发修复」——
     * 那会清空整份报告、重走一整轮，代价和「让评审补一句证据」差得远。
     * className 由调用方给：工作台用 fg-tiny，快捷栏要进 fg-hint-note 的汇总区。
     */
    /**
     * R16：一句话之外，再给出这条缺陷指着的具体位置。
     *
     * 「AC-1 的证据引用对不上」这句话本身不告诉人错在哪一行，用户只能去问 Agent，
     * Agent 也只能把整份报告重读一遍。服务端已经算出 ac / file / line / anchor，
     * 界面照读就行——不重算，也不从人话里再解析一遍（两处解析必然分叉）。
     */
    function revisionSpotText(detail) {
      if (!detail || typeof detail !== 'object') return ''
      const parts = []
      if (detail.ac) parts.push(String(detail.ac))
      if (detail.file) parts.push(String(detail.file) + (Number.isSafeInteger(detail.line) ? ':' + detail.line : ''))
      if (detail.anchor) parts.push('anchor「' + String(detail.anchor) + '」')
      return parts.length ? '定位：' + parts.join(' · ') : ''
    }

    function revisionNoteNode(revision, key, className) {
      const details = Array.isArray(revision.details) ? revision.details : []
      return h('div', { className: className || 'fg-tiny', key },
        // R21：这一句要回答「现在在等谁」。被拦下不是门禁散了，是它在等 Agent 补齐再交一次。
        h('div', null, '这一关被拦下了，门禁没有打开——现在等 Agent 补齐后重新交件。'),
        h('div', { className: 'fg-list' },
          revision.items.map((item, index) => {
            const spot = revisionSpotText(details[index])
            return h('div', { key: 'rev-item-' + index, className: 'fg-tiny' },
              '· ' + item,
              spot ? h('span', { className: 'fg-muted' }, '（' + spot + '）') : null)
          })),
        h('div', null, '点下面的按钮让评审补证据后重提；不要退回开发修复——那会清空整份报告、重走一整轮。'))
    }

    function useReviewDefects(view) {
      const defects = view.stage === 'S2' && !view.finished && Array.isArray(view.reviewDefects) ? view.reviewDefects : []
      const round = view.reviewDefectRound
      const key = defects.length ? JSON.stringify([view.id, round]) : null
      const [selection, setSelection] = useState({ key, ids: [] })
      // 轮次切换时立即清掉旧勾选，即使新一轮复用了同一个问题 ID。
      if (selection.key !== key) setSelection({ key, ids: [] })
      const selected = selection.key === key ? selection.ids : []
      const remaining = defects.filter(({ id }) => !selected.includes(id)).length
      const toggle = (id, checked) => setSelection((previous) => {
        const ids = previous.key === key ? previous.ids : []
        return { key, ids: checked ? [...new Set([...ids, id])] : ids.filter((value) => value !== id) }
      })
      return {
        defects, selected, remaining, toggle,
        payload: defects.length ? {
          resolvedReviewDefectIds: defects.filter(({ id }) => selected.includes(id)).map(({ id }) => id),
          reviewDefectRound: round,
        } : {},
      }
    }

    function ReviewDefectChecklist({ reviewDefects, busy, compact = false }) {
      const { defects, selected, remaining, toggle } = reviewDefects
      if (!defects.length) return null
      return h('section', { className: compact ? 'fg-quick-panel' : 'fg-list', 'aria-label': '评审退回问题' },
        h('div', { className: 'fg-sec-title' }, '评审退回问题'),
        h('div', { className: 'fg-tiny', role: 'status' }, '剩余 ' + remaining + ' 项待确认，修复后逐项勾选。'),
        defects.map(({ id, file, line, severity, ac, summary }) => h('label', { className: 'fg-check', key: id },
          h('input', { type: 'checkbox', checked: selected.includes(id), disabled: busy,
            onChange: (event) => toggle(id, event.target.checked) }),
          h('span', null,
            h('span', { className: 'fg-row' }, h('span', null, id),
              h(Badge, { tone: SEV_TONE[severity] || '' }, severity),
              ac ? h(Badge, { tone: 'info' }, ac) : null),
            h('span', { className: 'fg-tiny' }, [file && (file + (line ? ':' + line : '')), summary].filter(Boolean).join(' · '))))))
    }

    function GatePanel({ sessionId, view }) {
      const [busy, setBusy] = useSessionAction(sessionId)
      const [error, setError] = useState(null)
      // 点完按钮就地给一句「发生了什么」：门禁卡上的状态要等下一次轮询才变，
      // 中间这几秒里用户唯一能确认「点生效了」的就是这句话。
      const [done, setDone] = useState('')
      const reviewDefects = useReviewDefects(view)
      const hasExceptions = view.stage === 'S4' && gateHasExceptions(view)
      const gaps = gapLedger(view)
      const closure = closureOf(view)
      const reviewBlocked = view.stage === 'S3' && view.review?.blocking > 0

      const waiting = Boolean(view.waiting)
      // 门禁请求被中断后等待器就没了，但只要产物已交，按钮仍然该能点。
      const gatePending = Boolean(view.gate?.pending)
      // N12：被拦下的产物还有一条出路——带风险越过。能不能越过由服务端判（它亲自试跑过 gateValidation），
      // 这里只照读；界面再算一遍，就是「按钮能点、点下去才报错」的第二次分叉。
      const revision = reportDefectsOf(view)
      const override = revision?.override?.allowed === true ? revision.override : null
      // 能越过时门禁就该是可点的：主出口是「带风险进入测试」，不再等 waiting / gatePending——
      // 有缺陷的产物上这两样永远为假，等它们就是永远点不动（N12 的原始形态）。
      const ready = waiting || gatePending || Boolean(override)
      const confirmation = useClosureConfirmation(view, ready)
      // extra 透传退回单的 trigger / reason / note / evidence：只声明两个形参时，
      // 下面四处「回到需求分析」「退回开发修复」写的 trigger 会被静默丢掉，
      // 服务端只能按阶段差兜底——兜底分不清「用户改范围」与「补命令退回」（G28）。
      const gate = async (decision, to, extra, onRollbackStale) => {
        setError(null)
        setDone('')
        const payload = { decision, to, gateId: gateIdOf(view.gate?.request), ...(extra || {}) }
        // 退回原因由服务端按未通过的验收标准自动生成（remediationList）：
        // 让用户再写一段说明，等于让他重述系统已经知道的事。
        if (decision === 'accept-risk') payload.reviewId = view.review?.id
        if (view.stage === 'S4' && ['pass', 'skip'].includes(decision) && view.closureDecision?.testId) payload.testId = view.closureDecision.testId
        // 有缺口时不直接提交：先把缺口摊开，看到清单后点第二次才算接受。
        if (decision === 'pass' && hasExceptions && !extra) {
          confirmation.open()
          return true
        }
        return runAction(setBusy, setError, async () => {
          const failure = await act(sessionId, 'gate', payload, onRollbackStale)
          if (!failure) setDone(gateDoneText(waiting))
          return failure
        })
      }
      // N11：报告被交件拦下时，唯一不丢报告的出路是让 Agent 补证据重提。
      // 门禁本来就没开，所以这个按钮只受 busy 限制——不受 ready 限制正是它存在的意义。
      // 服务端 10 秒内重复点击只记事件、不重复唤醒，这里不必自己防抖。
      const requestRevision = () => view.actions?.requestRevision?.allowed && runAction(setBusy, setError, async () => {
        const descriptor = view.actions?.requestRevision
        const failure = await act(sessionId, descriptor.action, { ...descriptor.payload, requestId: newRequestId() })
        if (!failure) setDone('已经请评审补齐证据：Agent 收到消息后会重新提交本阶段产物，报告不会被清空。')
        return failure
      })
      // 「回到需求分析调整 scope」在有待补命令时其实是补命令退回：队列里躺着被拒的命令，
      // 用户这时改 scope 多半是为了把它们批进来。声明成 user 会让 byTrigger 少计一次
      // command-denied，与 scope 面板的同一个出口记法不一致（G28）。
      const pendingForBack = Array.isArray(view.pendingCommands) ? view.pendingCommands : []
      const backExtra = (trigger) => (trigger === 'user' ? backToScopeExtra(view) : { trigger })
      const finishedKind = view.finished && !view.cancelled ? closure?.kind : null
      const head = h('div', { className: 'fg-gate-heading' },
        h('h2', { className: 'fg-card-title' }, h(Icon, { name: 'lock' }), '出口门禁'),
        h(Badge, {
          // N11：报告被拦下时门禁没开，徽标不能还写「准备中」——那是「Agent 在干活」的意思。
          tone: view.cancelled ? 'warn' : finishedKind ? (finishedKind === 'passed' ? 'ok' : 'warn') : ready ? 'info' : revision ? 'warn' : '',
        }, view.cancelled ? '已放弃'
          : finishedKind === 'timed_out' ? '已超时'
            : finishedKind ? (finishedKind === 'passed' ? '已完成' : '带缺口结束')
            : view.finished ? '已完成' : ready ? '等待确认' : revision ? '待补证据' : '准备中'))
      // 模式开关在每条分支里都跟着 head 走：被门禁卡住时最先想看的就是「为什么又要我点」。
      const modeBar = view.finished ? null : h(GateModeToggle, { key: 'gate-mode', sessionId, view })

      if (view.finished) {
        return h('section', { className: 'fg-gate', 'aria-label': '出口门禁' },
          head,
          h('div', { className: 'fg-row' },
            view.cancelled
              ? h(Badge, { tone: 'warn' }, '流程已放弃')
              : h(Badge, { tone: finishedKind === 'passed' && !view.reviewOverrides ? 'ok' : 'warn' },
                finishedKind === 'passed' && view.reviewOverrides ? '验收通过（评审有越过记录）'
                  : finishedKind ? CLOSURE_TEXT[finishedKind] || '流程已结束' : '流程已结束（结束方式未记录）')),
          h(ReviewOverrideDetails, { record: view.reviewOverrides, text: view.reviewOverrideText }),
          view.cancelled
            ? h('div', { className: 'fg-tiny' }, '流程已放弃，scope 已解冻。' + (view.cancelReason ? ' 原因：' + view.cancelReason : ''))
            : h('div', { className: 'fg-tiny' }, finishedKind === 'timed_out'
              ? '流程已结束，范围约束已解除。'
              : '产物和确认记录已保存。'),
          // 带缺口结束时把缺口原样留在门禁卡上：用户下次打开这条流程，
          // 第一眼看到的是「哪些没做到」，而不是一个绿色的「已完成」。
          !view.cancelled && finishedKind === 'accepted_with_gaps'
            ? h('div', { className: 'fg-list', 'aria-label': '带缺口结束的明细' },
              h('div', { className: 'fg-tiny' }, '验收标准 ' + (closure?.counts?.pass ?? 0) + ' 通过 / ' + (closure?.counts?.fail ?? 0) + ' 未通过 / ' + (closure?.counts?.uncovered ?? 0) + ' 未覆盖（共 ' + (closure?.counts?.total ?? 0) + ' 条），测试要点 ' + (closure?.pointCounts?.fail ?? 0) + ' 失败 / ' + (closure?.pointCounts?.uncovered ?? 0) + ' 未覆盖（共 ' + (closure?.pointCounts?.total ?? 0) + ' 个）。'),
              closure?.note ? h('div', { className: 'fg-tiny' }, '用户补充的接受原因：' + closure.note) : null)
            : null)
      }

      // 界面启动后 Agent 可能没被唤醒：这时别让用户干等，直接告诉他去对话里补一句。
      const wakeFailed = Boolean(view.nudge) && view.nudge.ok === false
      // N11：被拦下时这段说明是整个界面唯一解释「为什么点不了」的地方，
      // 所以它排在 wakeFailed 之前：先说清报告被拦下的原因，再谈唤醒。
      const note = ready
        ? null
        : revision
          ? revisionNoteNode(revision, 'gate-note')
          : h('div', { className: 'fg-tiny', key: 'gate-note' }, wakeFailed
            ? '没能自动唤醒 Agent（' + (view.nudge.reason || '宿主没有返回这个会话的 Agent') + '）。再点一次「开始需求分析」会重试；也可以回到对话里发一句「继续」，Agent 收到后就会接着做需求分析。'
            : '等待 Agent 提交本阶段结果。')

      // 等待器没了但产物还在：那次请求被中断了。
      // Agent 收到的是「停下来等确认」，所以这里说清它已经停了，不是还在后台干活。
      // 只在「本阶段真请求过门禁」时提示：view.gate.interrupted 已把范围绑到本次请求的 gateId 上，
      // 阶段推进后从没请求过门禁的新阶段不会再被上一轮的中断文案误伤。
      // R3：同一件事的两种来路要分开说。阻塞项是系统按规则停下的，
      // 中断是等待器断了——前者该看清单，后者才该去刷新或补一句「继续」。
      const autoBlockedNote = !waiting && Array.isArray(view.autoBlocked?.items) && view.autoBlocked.items.length
        ? h(AutoBlockedNote, { view, key: 'gate-auto-blocked' })
        : null
      const interruptedNote = !waiting && Boolean(view.gate?.interrupted)
        ? h('div', { className: 'fg-tiny', key: 'gate-interrupted' }, gateInterruptedText(view))
        : null

      // 随时可以放弃：不必等门禁就绪，也不受阶段限制。
      const abandon = h('div', { className: 'fg-abandon', key: 'gate-abandon' },
        h(ConfirmButton, {
          sessionId,
          label: '放弃这次流程',
          confirmLabel: '确认放弃',
          question: '放弃后这次流程的阶段记录与门禁结果都会作废，确定吗？',
          busy,
          confirmation: cancelConfirmation(view),
          onConfirm: (confirmation) => requestCancel(sessionId, setBusy, setError, confirmation),
        }))

      // 自动放行过的关要摆在门禁上：没有这一行，全自动走完的流程与逐关点过的长得一样。
      const autoPassedNote = h(AutoPassedNote, { view, key: 'gate-auto-passed' })
      const foot = [
        error ? h('div', { className: 'fg-err', role: 'alert', key: 'gate-error' }, error) : null,
        done ? h('div', { className: 'fg-tiny', role: 'status', key: 'gate-done' }, done) : null,
        note, autoBlockedNote, autoPassedNote, interruptedNote, abandon,
      ]

      // 在各阶段门禁展示待补命令，自动档单有待补命令不会挡住流转。
      // 放这里而不是塞进某个阶段分支，是因为队列跨阶段残留——
      // 用户在 S4 被拒的命令，回 S1 重新批准时同样要看见。
      const commandGap = view.finished ? null : h(CommandGapDecision, { key: 'cmd-gap', sessionId, view, busy, setBusy, setError })

      if (view.stage === 'S1') {
        return h('section', { className: 'fg-gate' + (ready && !view.finished ? ' ready' : ''), 'aria-label': '出口门禁' },
          head, modeBar, commandGap,
          redirectNotice(view),
          // 申请单排在文档卡之前：它决定这份 scope 能不能冻结，是批准的前提而不是附注。
          h(ScopeRequestList, { key: 'scope-requests', view }),
          h(DocGate, { sessionId, view, pending: Boolean(view.doc?.pending), busy, setBusy }), foot)
      }

      if (view.stage === 'S2') {
        return h('section', { className: 'fg-gate' + (ready && !view.finished ? ' ready' : ''), 'aria-label': '出口门禁' },
          head, h(ReviewDefectChecklist, { reviewDefects, busy }),
          h(ReviewAdvisoryPanel, { advisories: view.returnedReviewAdvisories, returned: true }), modeBar, commandGap,
          // R12：服务端只在本阶段给出 passDev；它说不行就是不行，不再让按钮亮着等报错。
          h(Btn, { tone: 'primary',
            disabled: busy || !ready || reviewDefects.remaining > 0 || view.actions?.passDev?.allowed === false,
            title: view.actions?.passDev?.reason, onClick: () => {
              if (ready && reviewDefects.remaining === 0) void gate('pass', undefined, reviewDefects.payload)
            } }, '完成开发'),
          // 开发阶段自己要走回需求分析：这是用户主动改范围，与命令被拒无关。
          h(ConfirmButton, {
            sessionId,
            label: '回到需求分析调整 scope',
            confirmLabel: '确认退回需求分析',
            question: BACK_TO_SCOPE_QUESTION,
            tone: 'danger',
            disabled: !view.rollbackRevision,
            busy,
            confirmation: backToScopeConfirmation(view),
            onConfirm: (confirmation) => requestBackToScope(confirmation, gate),
          }),
          foot)
      }

      if (view.stage === 'S3') {
        // D4：发现落在 scope 外时，退回开发修不了——这时把回 S1 的入口放到修复之前。
        const { label, descriptor } = continueDecisionOf(view)
        const blockedReason = gateBlockedReason(view, ready) || (!descriptor?.allowed && descriptor?.reason)
        const overflow = Array.isArray(view.reviewOutsideScope) ? view.reviewOutsideScope : []
        return h('section', { className: 'fg-gate' + (ready && !view.finished ? ' ready' : ''), 'aria-label': '出口门禁' },
          head,
          blockedReason ? h('div', { className: 'fg-tiny', key: 'gate-blocked' }, blockedReason) : null,
          modeBar, commandGap,
          reviewBlocked ? h('div', { className: 'fg-tiny' }, '当前评审有 ' + view.review.blocking + ' 条阻塞发现，评审未通过。') : null,
          h(ReviewAdvisoryPanel, { advisories: view.reviewAdvisories }),
          // N11：报告被拦下时主按钮是灰的，先给「让评审补证据重提」这条不丢报告的出路；
          // 它排在「通过评审」之前，因为门禁没开时点主按钮什么也不会发生。
          revision ? h('div', { key: 'gate-revision' },
            h('div', { className: 'fg-row' },
              h(Btn, { disabled: busy || !view.actions?.requestRevision?.allowed, onClick: () => { void requestRevision() } }, revisionButtonLabel(revision))),
            ...revisionHints(revision, 'gate-revision')) : null,
          h(Btn, { tone: 'primary', disabled: busy || !descriptor?.allowed, title: descriptor?.reason,
            onClick: () => { void runViewAction(descriptor, (action, payload) => runAction(setBusy, setError, async () => {
              const failure = await act(sessionId, action, payload)
              if (!failure) setDone(gateDoneText(waiting))
              return failure
            })) },
          }, label),
          // R9：继续按钮下面常驻一行「这一下承认了什么」——按钮只剩一个，全靠这行说清代价。
          continueConsequence(view)
            ? h('div', { className: 'fg-tiny', key: 'gate-consequence', 'aria-label': '继续的含义' }, continueConsequence(view))
            : null,
          // N12：带风险越过不是「没事了」。越过的那部分必须当场说清，否则事后读流程记录
          // 会以为这是一次干净的通过——被越过的未核实角度在记录里留名，界面也得留话。
          override
            ? h('div', { className: 'fg-tiny', key: 'gate-override' }, '评审没通过：报告里有未核实的角度、发现或覆盖不全。可以点「请评审补证据后重提」补齐，也可以带风险进入测试——越过的那几项会写进流程记录。')
            : null,
          overflow.length
            ? h('div', { className: 'fg-tiny' }, '评审有 ' + overflow.length + ' 条发现落在冻结 scope 之外：退回开发修复也改不到它们，要先调 scope。')
            : null,
          // 评审没过才退回开发：发起方是评审，不是用户随手点的。
          h(Btn, { disabled: busy || !ready, onClick: () => { void gate('back', 'S2', backExtra('review')) } }, '退回开发修复'),
          h('details', { className: 'fg-disclosure fg-gate-more' },
            h('summary', null, '更多操作'),
            h('div', { className: 'fg-disclosure-body fg-list' },
              h(ConfirmButton, {
                sessionId,
                label: '回到需求分析调整 scope',
                confirmLabel: '确认退回需求分析',
                question: BACK_TO_SCOPE_QUESTION,
                tone: 'danger',
                disabled: !ready || !view.rollbackRevision,
                busy,
                confirmation: backToScopeConfirmation(view),
                onConfirm: (confirmation) => requestBackToScope(confirmation, gate),
              }))),
          foot)
      }

      // 两套数字始终并排：只报「测试要点失败 0 项」会让 0 通过 / 3 未覆盖看起来像没事。
      const stallLine = stallNotice(view)
      const rollbackLine = rollbackNotice(view)
      const blockedReason = gateBlockedReason(view, ready) || (view.actions?.passTest?.allowed === false && view.actions.passTest.reason)
      // 零验收项时只说「共 0 条」等于什么都没说：补上声明过的理由，
      // 读的人才能分清「这次不需要验」与「清单漏了」。
      const noAcceptanceNote = gaps.counts.total === 0 && view.noAcceptance && typeof view.noAcceptance === 'object'
        ? '；本次流程不设验收项：' + (view.noAcceptance.reason || '未填写理由')
        : ''
      const ledgerLine = h('div', { className: 'fg-tiny', 'aria-label': '验收账本' },
        '验收标准：通过 ' + (gaps.counts.pass - unsignedManualAcs(view).length)
        + (unsignedManualAcs(view).length ? ' · 人工待确认 ' + unsignedManualAcs(view).length : '') + ' · 未通过 ' + gaps.counts.fail + ' · 未覆盖 ' + gaps.counts.uncovered + ' · 环境受限 ' + (gaps.counts.excluded ?? 0) + ' · 待验证 ' + gaps.counts.pending + '（共 ' + gaps.counts.total + ' 条）' + noAcceptanceNote + '；'
        + '测试要点：通过 ' + gaps.pointCounts.pass + ' · 失败 ' + gaps.pointCounts.fail + ' · 未覆盖 ' + gaps.pointCounts.uncovered + ' · 环境受限 ' + gaps.pointCounts.excluded + '（共 ' + gaps.pointCounts.total + ' 个）')
      const gapList = confirmation.key ? h(ClosureConfirmation, {
        key: confirmation.key, view, busy, disabled: view.actions?.passTest?.allowed === false,
        onConfirm: async (payload) => { if (await gate('pass', undefined, payload)) confirmation.close() },
        onCancel: () => { confirmation.close(); setError(null) },
      }) : null

      return h('section', { className: 'fg-gate' + (ready && !view.finished ? ' ready' : ''), 'aria-label': '出口门禁' },
        head,
        blockedReason ? h('div', { className: 'fg-tiny', key: 'gate-blocked' }, blockedReason) : null,
        modeBar, commandGap,
        ledgerLine,
        h(ReviewAdvisoryPanel, { advisories: view.reviewAdvisories }),
        stallLine,
        rollbackLine,
        hasExceptions && !unsignedManualAcs(view).length ? h('div', { className: 'fg-tiny' }, '仍有验收项未通过或未覆盖：结束后这些项目保留原状态，流程记为「带缺口结束」，不等于全部验收通过。') : null,
        gapList,
        // N11：同 S3，重提按钮排在「结束流程」之前——门禁没开时它才是能推进的那一个。
        revision ? h('div', { key: 'gate-revision' },
          h('div', { className: 'fg-row' },
            h(Btn, { disabled: busy || !view.actions?.requestRevision?.allowed, onClick: () => { void requestRevision() } }, revisionButtonLabel(revision))),
          ...revisionHints(revision, 'gate-revision')) : null,
        // R9：按钮只留「结束流程」。有缺口时它不再改文案（「需确认」三种字在同一位置反复出现，
        // 用户得盯着文案判断这次会不会弹确认区）——点下去照样先展开缺口清单，看清后再点「确认结束流程」。
        // R12：同 S2——本阶段服务端给出的是 passTest，照读它的判据。
        h(Btn, { tone: hasExceptions ? null : 'primary',
          disabled: busy || !ready || view.actions?.passTest?.allowed === false,
          title: view.actions?.passTest?.reason, onClick: () => { void gate('pass') } }, '结束流程'),
        continueConsequence(view)
          ? h('div', { className: 'fg-tiny', key: 'gate-consequence', 'aria-label': '继续的含义' }, continueConsequence(view))
          : null,
        hasExceptions || hasActionableReviewAdvisories(view)
          ? h(Btn, { disabled: busy || !ready, onClick: () => { void gate('back', 'S2', backExtra('test')) } }, '退回开发修复') : null,
        // R9：改范围不是收尾路径上的常规一步，和 S3 一样收进「更多操作」。
        h('details', { className: 'fg-disclosure fg-gate-more' },
          h('summary', null, '更多操作'),
          h('div', { className: 'fg-disclosure-body fg-list' },
            h(ConfirmButton, {
              sessionId,
              label: '回到需求分析调整 scope',
              confirmLabel: '确认退回需求分析',
              question: BACK_TO_SCOPE_QUESTION,
              tone: 'danger',
              disabled: !ready || !view.rollbackRevision,
              busy,
              confirmation: backToScopeConfirmation(view),
              onConfirm: (confirmation) => requestBackToScope(confirmation, gate),
            }))),
        foot)
    }

    // -----------------------------------------------------------------------
    // 工作台主视图
    // -----------------------------------------------------------------------

    function stageIndex(stages, id) {
      const found = (stages || []).findIndex((stage) => stage?.id === id)
      return found < 0 ? 0 : found
    }

    function StageIntro({ view, stages, currentIndex, readOnly }) {
      const descriptions = {
        S1: '明确关键决策，确认需求与本次开发的范围。',
        S2: '对照冻结范围与开发规则，完成本次代码变更。',
        S3: '查看各个角度的评审发现，确认结果后进入测试。',
        S4: '逐项核对测试结果，确认本次交付达到验收标准。',
      }
      const closureKind = closureOf(view)?.kind
      const endedWithWarning = closureKind === 'accepted_with_gaps' || closureKind === 'timed_out'
      return h('div', { className: 'fg-main-intro' },
        h('div', null,
          h('div', { className: 'fg-tiny' }, '第 ' + (currentIndex + 1) + ' / 4 阶段'),
          h('h1', null, stages[currentIndex]?.label ?? '当前阶段'),
          h('p', { className: 'fg-muted' }, descriptions[view.endedStage ?? view.stage] ?? '')),
        h(Badge, { tone: view.finished ? (endedWithWarning ? 'warn' : 'ok') : readOnly ? '' : view.pause ? 'warn' : view.waiting ? 'info' : '' },
          view.finished
            ? (endedWithWarning ? CLOSURE_TEXT[closureKind] : '流程已结束')
            : readOnly ? '只读历史' : view.pause ? '已暂停' : view.waiting ? '等待你的确认' : '进行中'))
    }

    /**
     * 一键启动：标题可选、档位可选，点一下就能进 S1。
     * 客户端只把 sessionId 交给宿主，工作目录由宿主从会话里解析。
     * 左侧栏面板不绑定会话，所以传 resolveSession：点开始时才去宿主那里要（或建）一个会话；
     * 会话视图里则直接传 sessionId。
     */
    const DEFAULT_START_PRESET = 'fast'
    const PRESET_FALLBACK = {
      fast: { label: '小功能快速开发', summary: '小范围修改、简单功能' },
      strict: { label: '大需求严格执行', summary: '多模块变更、需要更充分的检查' },
    }

    // 与宿主 lib/requirements.js 的 sanitizeTitle 同一口径：本地兜底不能比模型松，
    // 否则模型失败时列表里会突然出现带标点、超长的首行截断。
    // 与宿主 lib/limits.js 手工对齐：界面侧各写一份常量，由 test/client.test.mjs 比对。
    const TITLE_MAX_CHARS = 24
    const MAX_BRIEF_CHARS = 20000
    /**
     * 按字素切：按 UTF-16 码元切会把一个 emoji 切成半个代理对，标题里留下一个替换符。
     * 界面跑在浏览器里，Intl.Segmenter 一般都有；没有就退回 Array.from（至少不切代理对）。
     */
    let graphemeSegmenter = null
    try { graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' }) } catch { graphemeSegmenter = null }
    function clipGraphemes(text, limit) {
      const value = typeof text === 'string' ? text : String(text ?? '')
      if (!value || limit <= 0) return ''
      if (!graphemeSegmenter) return Array.from(value).slice(0, limit).join('')
      let kept = 0
      let end = 0
      for (const part of graphemeSegmenter.segment(value)) {
        if (kept >= limit) break
        kept += 1
        end = part.index + part.segment.length
      }
      return value.slice(0, end)
    }
    function graphemeLength(text) {
      const value = typeof text === 'string' ? text : String(text ?? '')
      if (!value) return 0
      if (!graphemeSegmenter) return Array.from(value).length
      let count = 0
      for (const _part of graphemeSegmenter.segment(value)) count += 1
      return count
    }
    function deriveTitle(brief) {
      // 分行口径与宿主 sanitizeTitle 保持一致（split(/[\r\n]+/)）：孤立 \r 也要断开，
      // 否则同一段原文在两端会派生出不同的标题。
      const first = String(brief || '').split(/[\r\n]+/).map((line) => line.trim()).find(Boolean) || ''
      const cleaned = first
        .replace(/^[#>*\-\u2013\u2014\s]+/, '')
        .replace(/["'`“”‘’「」『』《》【】]/g, '')
        .replace(/[。；;，,、！!？?：:…]+$/, '')
        .replace(/\s+/g, ' ')
        .trim()
      // 截断按字素算：与宿主 sanitizeTitle 同一把尺子，两端派生出的标题才一致。
      return cleaned.length > TITLE_MAX_CHARS ? clipGraphemes(cleaned, TITLE_MAX_CHARS) : cleaned
    }
    function RequirementSummary({ brief }) {
      const text = brief || ''
      const [expanded, setExpanded] = useState(false)
      const contentId = useRef(null)
      if (!contentId.current) contentId.current = 'fg-requirement-' + (++dialogSeq)
      useEffect(() => { setExpanded(false) }, [text])
      if (!text && !brief) return null
      const long = text.length > 480 || text.split('\n').length > 6
      const preview = long ? text.split('\n').slice(0, 3).join('\n').slice(0, 240).trimEnd() + '…' : text
      return h('div', { className: 'fg-requirement', 'aria-label': '需求内容' },
        h('p', { id: contentId.current, className: 'fg-requirement-text' }, long && !expanded ? preview : text),
        long ? h('div', { className: 'fg-row' }, h(Btn, { tone: 'quiet', expanded, controls: contentId.current,
          onClick: () => setExpanded((value) => !value) }, expanded ? '收起' : '展开全文')) : null)
    }
    /**
     * 标题在点了「开始需求分析」之后才生成：生成和启动是同一次等待，表单里不出现预览。
     * 会话视图用 sessionId、工作区视图用 path 请求标题；宿主不可用或超时才回落。
     */
    // 比宿主端（lib/requirements.js 的 6000ms）多留 3 秒：让宿主先自己收网并给出降级结果，
    // 客户端只兜住彻底没有响应的情况。
    const PREPARE_TIMEOUT_MS = 9000
    async function prepareGenerated(brief, workspaceId, sessionId, options) {
      const local = { title: deriveTitle(brief) }
      if (!workspaceId && !sessionId) return { ...local, degraded: 'unavailable' }
      const controller = typeof AbortController === 'function' ? new AbortController() : null
      // 调用方（比如换不到会话）可以提前收网，不必白等一次模型；这种情况必须与真超时区分开。
      const outer = options?.signal
      let cancelled = false
      const relay = outer && controller ? () => { cancelled = true; controller.abort() } : null
      if (relay) { if (outer.aborted) relay(); else outer.addEventListener('abort', relay, { once: true }) }
      const timer = controller ? after(PREPARE_TIMEOUT_MS, () => controller.abort()) : null
      try {
        const data = await postJson('/hub/prepare', { ...(workspaceId ? { workspaceId } : { sessionId }), brief }, controller ? { signal: controller.signal } : undefined)
        // 模型可能给回空标题：用本地派生的那个，不把空标题交给流程。
        return {
          title: typeof data?.title === 'string' && data.title.trim() ? data.title : local.title,
          degraded: data?.status === 'fallback' ? 'model-fallback' : null,
        }
      } catch (err) {
        // 静默降级是产品行为（绝不打断启动）；原因交给调用方写进诊断日志。
        return { ...local, degraded: cancelled ? 'cancelled' : err?.name === 'AbortError' ? 'timeout' : 'unavailable' }
      } finally {
        cancel(timer)
        if (relay) outer.removeEventListener('abort', relay)
      }
    }

    function StartPanel({ sessionId, workspaceId, presets, resolveSession, onStarted, compact = false, draft, onDraftChange, blockedReason, onBusyChange, inputRef, externallyBusy = false, startError, onStartError }) {
      // 标题提交后才生成。档位由草稿携带，无需先展开高级选项。
      const [localDraft, setLocalDraft] = useState({ brief: '' })
      const state = { ...(draft || localDraft) }
      const { brief = '' } = state
      const preset = state.preset ?? DEFAULT_START_PRESET
      const latest = useRef(state)
      latest.current = state
      const updateDraft = (patch) => {
        const next = { ...latest.current, ...patch }
        latest.current = next
        if (typeof onDraftChange === 'function') onDraftChange(next)
        else setLocalDraft(next)
      }
      const changeBrief = (value) => updateDraft({ brief: value })
      const [localBusy, setBusy] = useState(false)
      const busy = localBusy || externallyBusy
      const sending = useRef(false)
      const [error, setError] = useState(null)
      const keys = Object.keys(presets || {})
      const options = keys.length ? keys : ['fast', 'strict']
      const presetInfo = (key) => presets?.[key] || PRESET_FALLBACK[key] || { label: key, summary: '' }
      const begin = async () => {
        if (sending.current || externallyBusy || blockedReason) return
        const value = latest.current
        if (!value.brief.trim()) { setError('先写一句这次要做什么，再开始流程。'); return }
        // 上限按字素算：一个 emoji 在用户眼里是一个字，不该按两个码元算。
        if (value.brief.length > MAX_BRIEF_CHARS && graphemeLength(value.brief) > MAX_BRIEF_CHARS) { setError('需求描述最多支持 ' + MAX_BRIEF_CHARS + ' 个字符，请缩短后再开始。'); return }
        sending.current = true
        setError(null)
        onStartError?.(null)
        onBusyChange?.(true)
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        // 这次启动不会发生（换不到会话，或中途抛错）时，把还在飞的整理请求一并收掉，别白占一次模型。
        const cancelPreparing = (pending) => { if (controller) controller.abort(); void pending }
        let preparing = null
        try {
          await runBusy(setBusy, async () => {
            // 找会话和生成标题同时进行：两步互不空等，点击后只等最慢的一步。
            preparing = prepareGenerated(value.brief, workspaceId, sessionId, controller ? { signal: controller.signal } : undefined)
            // 找会话也要有截止时间：宿主卡在建会话那一步时，按钮会永远停在「正在启动…」。
            const target = sessionId || (typeof resolveSession === 'function'
              ? await withTimeout(resolveSession(), SESSION_RESOLVE_TIMEOUT_MS, '宿主端 5 秒内没有给出可用的会话，请稍后重试。')
              : '')
            if (!target) {
              cancelPreparing(preparing)
              setError('宿主没有可用的会话，没法在这里启动流程。')
              return
            }
            const generated = await preparing
            if (generated.degraded && generated.degraded !== 'cancelled') {
              // 降级照常启动，但原因要留下：否则「模型为什么没生效」在界面上永远无法诊断。
              console.warn('[dsh-flowgate] 自动生成标题回落到原文派生：' + generated.degraded)
            }
            const message = await act(target, 'start', { title: generated.title, preset: value.preset ?? DEFAULT_START_PRESET, brief: value.brief })
            setError(message)
            onStartError?.(message)
            if (!message && typeof onStarted === 'function') onStarted(target)
          })
        } catch (err) {
          if (preparing) cancelPreparing(preparing)
          const message = err?.message ?? String(err)
          setError(message); onStartError?.(message)
        }
        finally { sending.current = false; onBusyChange?.(false) }
      }
      return h(Card, { title: compact ? null : '开始一次新流程' },
        h('label', { className: 'fg-field' },
          h('span', { className: 'fg-sec-title' }, '需求描述 ', h('span', { className: 'fg-required', 'aria-hidden': true }, '*')),
          h('textarea', { className: 'fg-textarea fg-start-brief', rows: 3, required: true, 'aria-required': true, 'aria-label': '需求原文',
            autoFocus: !inputRef && !busy && !blockedReason, disabled: busy, ref: inputRef,
            value: brief, placeholder: '描述目标、预期效果或需要解决的问题…', onChange: (event) => changeBrief(event.target.value),
            onKeyDown: (event) => {
              if (event.key !== 'Enter' || event.isComposing || event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229) return
              if (event.shiftKey && !event.ctrlKey && !event.metaKey) return
              event.preventDefault()
              void begin()
            } })),
        h('div', { className: 'fg-tiny' }, 'Enter 开始 · Shift + Enter 换行'),
        // 先用码元数做粗筛（码元数一定不小于字素数），只有超了才算精确值：正常输入零开销。
        brief.length > MAX_BRIEF_CHARS && graphemeLength(brief) > MAX_BRIEF_CHARS
          ? h('div', { className: 'fg-err', role: 'alert' }, '需求描述最多支持 ' + MAX_BRIEF_CHARS + ' 个字符，当前 ' + graphemeLength(brief) + ' 个。原文未被截断。')
          : null,
        h('details', { className: 'fg-disclosure fg-start-advanced' },
          h('summary', null, '高级：执行档位', h('span', { className: 'fg-start-preset-current' }, '· ' + presetInfo(preset).label)),
          h('div', { className: 'fg-preset-options' }, options.map((key) => h('button', { key: 'start-preset-' + key, type: 'button',
            className: 'fg-opt' + (preset === key ? ' rec' : ''), 'aria-pressed': preset === key, disabled: busy, onClick: () => updateDraft({ preset: key }) },
            h('span', { className: 'fg-opt-label' }, h(Icon, { name: key === 'fast' ? 'bolt' : 'shield' }), h('span', null, presetInfo(key).label)), h('span', { className: 'fg-opt-tradeoff' }, presetInfo(key).summary))))),
        blockedReason ? h('div', { className: 'fg-tiny', role: 'status' }, blockedReason) : null,
        h('div', { className: 'fg-row' }, h(Btn, { tone: 'primary', icon: 'arrow', disabled: busy || Boolean(blockedReason) || !brief.trim() || (brief.length > MAX_BRIEF_CHARS && graphemeLength(brief) > MAX_BRIEF_CHARS), onClick: () => { void begin() } }, busy ? '正在启动…' : '开始需求分析')),
        (error || startError) ? h('div', { className: 'fg-err', role: 'alert' }, error || startError) : null)
    }
    /** 把毫秒说成人话：进度条右边那一小块。 */
    function elapsedText(ms) {
      const total = Math.max(0, Math.round((Number(ms) || 0) / 1000))
      if (total < 60) return total + ' 秒'
      const minutes = Math.floor(total / 60)
      const seconds = total % 60
      if (minutes < 60) return seconds ? minutes + ' 分 ' + seconds + ' 秒' : minutes + ' 分钟'
      const hours = Math.floor(minutes / 60)
      const rest = minutes % 60
      return rest ? hours + ' 小时 ' + rest + ' 分' : hours + ' 小时'
    }

    /**
     * 头部下方的实时条：阶段进度 + 正在进行的那一步 + 已用时。
     * 数据全部来自宿主视图（每 1.5 秒轮询一次），组件自己不设计时器，
     * 这样界面和宿主说的永远是同一件事。
     */
    function ProgressStrip(props) {
      const view = props?.view
      const progress = view?.progress
      if (!progress || view.finished) return null
      const index = Math.max(0, Math.min(3, Number(progress.stageIndex) || 0))
      const percent = Math.max(0, Math.min(100, Math.round(Number(progress.percent) || 0)))
      const label = progress.label || ''
      const paused = Boolean(view.pause)
      const waiting = Boolean(view.waiting)
      const doing = paused ? '已暂停'
        : waiting ? '门禁等你确认'
        : view.activity?.text ? '正在' + view.activity.text
        : '等待 Agent 下一步'
      return h('div', { className: 'fg-progress', role: 'status', 'aria-live': 'polite', 'aria-label': '流程进度' },
        h('span', { className: 'fg-live' },
          waiting || paused ? null : h('span', { className: 'fg-live-dot' }),
          h('span', { className: 'fg-live-text' }, 'S' + (index + 1) + ' ' + label + ' · ' + doing)),
        h('div', { className: 'fg-track', title: '已完成 ' + percent + '%' },
          h('div', { className: 'fg-fill', style: { width: percent + '%' } })),
        h('span', { className: 'fg-pct' }, percent + '%'),
        h('span', { className: 'fg-elapsed' }, '已用 ' + elapsedText(view.elapsedMs)))
    }

    /** 门禁停在 S1 需求确认与文档冻结时，要用户点的那个主按钮。 */
    const WAITING_ACTION = {
      answer: '等你回答上面的问题',
      doc: '等你点「批准并冻结 scope」',
    }

    /** 其余三个阶段的出口主按钮，文案与面板里的一字不差。 */
    const GATE_ACTION = {
      S1: '等你点「批准并冻结 scope」',
      S2: '等你点「完成开发」',
      S3: '等你点「通过评审，进入测试」',
      S4: '等你点「结束流程」',
    }

    /**
     * 门禁在等什么：宿主给的 waitingKind 最准，取不到时按阶段回退到出口按钮。
     * 两处都没有就只说「等你确认」，不编一个不存在的按钮名。
     */
    function waitingAction(kind, stage, flow) {
      if (kind && WAITING_ACTION[kind]) return WAITING_ACTION[kind]
      if (stage === 'S3' && flow?.review?.blocking > 0) return '等你点「带风险进入测试」或「退回开发修复」'
      return GATE_ACTION[stage] || '等你确认后继续'
    }

    /**
     * 停住时补一句去哪里继续：dock 上能直接作答的就指向这里，其余仍指向工作台。
     */
    function waitingWhy(kind, answerable, native) {
      // R24：原生提问只是投影过来，工作台上点不动——指过去只会让人找不到按钮。
      if (kind === 'answer' && native) return '回会话回答：这道题 Agent 正在会话里问你'
      if (kind === 'answer' && answerable) return '点上面的快捷答案，或到「流程工作台」回答'
      if (kind === 'answer') return '到左侧栏「流程工作台」回答这个问题'
      return '在左侧栏「流程工作台」确认后才继续'
    }

    /**
     * 挡住我的那条流程在我的哪一侧（G69）。
     *
     * 只用于把「为什么不能启动」说清楚：同目录、上级目录、子目录，下一步该做什么完全不同——
     * 同目录要去那个会话继续，上级目录要么上去继续要么等它结束，子目录同理。
     * 它不参与任何阶段渲染：阶段只认 `flow`（G07）。
     */
    function relationLabel(relation) {
      if (relation === 'ancestor') return '在你的上级目录'
      if (relation === 'descendant') return '在你的子目录'
      return '和你同一个目录'
    }

    function snapshotNote({ snapshotKind, snapshotVersion }) {
      const version = Number.isSafeInteger(snapshotVersion) && snapshotVersion > 0 ? '第 ' + snapshotVersion + ' 代' : ''
      if (snapshotKind === 'stale') return {
        label: '旧代遗留',
        guidance: (version ? version + '快照。' : '') + '在此记录所属目录的会话里运行 flowgate_cleanup() 预览，核对清单后再确认。清理只作用于该目录。',
      }
      if (snapshotKind === 'future') return {
        label: '较新版本的快照',
        guidance: (version ? version + '快照。' : '') + '请在记录所属目录使用支持该代快照的插件版本查看或处理。',
      }
      if (snapshotKind === 'unknown') return {
        label: '快照版本无法识别',
        guidance: '请保留记录，先备份流程库，再检查记录所属目录的快照版本。',
      }
      return null
    }

    function snapshotBlockerText(blocker) {
      const note = snapshotNote(blocker)
      return note ? note.label + '「' + (blocker.title || '未命名需求') + '」' + relationLabel(blocker.relation)
        + (blocker.cwd ? '（' + blocker.cwd + '）' : '') + '。' + note.guidance : ''
    }

    /** 快捷栏与工作台使用相同的答题状态和提交逻辑。 */
    function HintAnswer({ sessionId, pending, stage }) {
      const answer = useAnswer(sessionId, pending)
      const draftRef = useRef(null)
      useEffect(() => { if (answer.drafting) draftRef.current?.focus?.() }, [answer.drafting])
      const question = typeof pending.question === 'string' ? pending.question.trim() : ''
      const context = typeof pending.context === 'string' ? pending.context.trim() : ''
      // R24：原生提问投影过来的题目不能在这里作答——答案要回会话里给。
      const readOnly = nativeAskOnly(pending)
      const choices = answer.options.map((option, index) => (readOnly
        // 投影过来的选项仍然画成按钮的形状，但 disabled：点不动，也不该点。
        ? h('button', {
          key: 'opt-' + index, type: 'button', disabled: true,
          className: 'fg-hint-btn fg-hint-answer-opt fg-hint-answer-opt-static',
        },
          h(AnswerOptionHeading, { option, index, labelClass: 'fg-hint-answer-opt-label' }),
          option?.tradeoff ? h('span', { className: 'fg-hint-answer-opt-note' }, option.tradeoff) : null)
        : h('button', {
          key: 'opt-' + index, type: 'button', className: 'fg-hint-btn fg-hint-answer-opt',
          'aria-pressed': answer.multiSelect ? answer.selected.includes(option?.label) : undefined,
          disabled: answer.busy, onClick: () => answer.choose(option?.label),
        },
          h(AnswerOptionHeading, { option, index, labelClass: 'fg-hint-answer-opt-label' }),
          option?.tradeoff ? h('span', { className: 'fg-hint-answer-opt-note' }, option.tradeoff) : null)))
      return h('div', { className: 'fg-hint-answer', role: 'group', 'aria-label': '待回答的决策问题' },
        h('div', { className: 'fg-hint-answer-head' },
          h('span', { className: 'fg-hint-answer-q' }, question ? '问：' + question : '有一个决策问题待回答'),
          stage ? h(Badge, { tone: 'info' }, stage) : null,
          answer.busy ? h('span', { className: 'fg-hint-answer-state', role: 'status' }, '提交中…') : null,
          context ? h('span', { className: 'fg-hint-answer-ctx' }, context) : null),
        readOnly ? h('div', { className: 'fg-hint-answer-state' }, '回会话回答：这道题 Agent 正在会话里问你。') : null,
        h('div', { className: 'fg-hint-answer-choice-row' },
          h('div', { className: 'fg-hint-answer-opts' + (answer.multiSelect ? ' fg-hint-answer-opts-multi' : '') }, choices),
          !readOnly && answer.multiSelect && !answer.drafting ? h('button', {
            type: 'button', className: 'fg-hint-btn fg-hint-btn-primary fg-hint-answer-send',
            disabled: answer.busy || !answer.selected.length, onClick: answer.sendSelected,
          }, '提交（' + answer.selected.length + '）') : null),
        readOnly ? null
          : answer.canCustom
          ? answer.drafting
            ? h('div', { className: 'fg-hint-answer-custom' },
              h('textarea', {
                className: 'fg-hint-answer-input', rows: 2, ref: draftRef, value: answer.custom, disabled: answer.busy,
                'aria-label': '自定义答案', placeholder: '写清你的方案或补充意见，Ctrl / ⌘ + Enter 提交',
                onChange: (event) => answer.setCustom(event.target.value), onKeyDown: answer.customKeys,
              }),
              h('button', { type: 'button', className: 'fg-hint-btn fg-hint-btn-primary',
                disabled: answer.busy || !answer.trimmed, onClick: answer.sendCustom }, answer.busy ? '提交中…' : '提交答案'),
              h('button', { type: 'button', className: 'fg-hint-btn', disabled: answer.busy, onClick: answer.closeCustom }, '取消'))
            : h('div', { className: 'fg-hint-answer-custom' },
              h('button', { type: 'button', className: 'fg-hint-btn', disabled: answer.busy,
                'aria-expanded': false, onClick: answer.openCustom }, '其他答案…'))
          : null,
        readOnly ? null : answer.error ? h('div', { className: 'fg-hint-err', role: 'alert' }, answer.error) : null)
    }

    // 草稿只留在当前页面内存中，按会话隔离；提交成功才清除。
    // 会话退休（forgetSession）时一并清掉：草稿只对那个会话有意义，
    // 会话都不再看了，留着就是只增不减。
    const quickDrafts = new Map()
    // 提交锁与草稿一样按会话保存；切走后回来也不能启动第二次。
    const quickStarts = new Map()

    /**
     * dock 上的阶段流转按钮：文案与置灰条件跟工作台门禁同源，点下去投递同一个 act。
     * 只在本会话拿得到完整视图时渲染——跨会话摘要没有 doc / gate 字段，判断不了门禁是否就绪。
     */
    function testDecisionReady(view) {
      return Boolean(view.test && (view.gate?.pending || (view.waiting && view.waitingKind !== 'answer')))
    }

    function HintActions({ sessionId, view }) {
      const [busy, setBusy] = useSessionAction(sessionId)
      const [error, setError] = useState(null)
      const [done, setDone] = useState('')
      const [reportOpen, setReportOpen] = useState(null)
      // 与工作台 DocGate 同口径：修改需求必须带走一句话，缺口必须先摊开再接受。
      const [revising, setRevising] = useState(false)
      const [revisionNote, setRevisionNote] = useState('')
      const [confirmRisks, setConfirmRisks] = useState(false)
      // S2 的 scope 类问题收在一个「查看」里：退出方式有两种，摆成一排按钮没人分得清差别。
      const [scopeOpen, setScopeOpen] = useState(false)
      const [reviewDefectsOpen, setReviewDefectsOpen] = useState(false)
      const reviewDefects = useReviewDefects(view)
      const confirmation = useClosureConfirmation(view, testDecisionReady(view))
      const reportTrigger = useRef(null)
      const reportId = useRef(null)
      if (!reportId.current) reportId.current = 'fg-report-title-' + (++dialogSeq)
      const wasReportOpen = useRef(false)
      useEffect(() => {
        if (!reportOpen && wasReportOpen.current) reportTrigger.current?.focus?.()
        wasReportOpen.current = Boolean(reportOpen)
      }, [reportOpen])
      const closeReport = () => setReportOpen(null)
      // 与 GatePanel 同源：宿主正在等，或门禁产物已交、只差人点。
      // N12：同 GatePanel——能不能带风险越过由服务端判，这里只照读。
      const revision = reportDefectsOf(view)
      const override = revision?.override?.allowed === true ? revision.override : null
      // 与 GatePanel 同源：宿主正在等，或门禁产物已交、只差人点，或产物被拦下但还能带风险越过。
      const ready = Boolean(view.waiting) || Boolean(view.gate?.pending) || Boolean(override)
      // 返回值是「有没有成功」：确认按钮与「提交成功后收起输入框」都靠它。
      const run = async (action, payload, onRollbackStale) => {
        setError(null)
        setDone('')
        return runAction(setBusy, setError, async () => {
          const failure = await act(sessionId, action, payload, onRollbackStale)
          // 快捷入口与工作台门禁同一套语义：点完必须给一句「发生了什么」，
          // 否则 Agent 正忙、消息排队时，用户看到的是按钮点了没反应。
          if (!failure && (action === 'gate' || action === 'doc')) {
            const label = view.stage === 'S4' ? (payload.decision === 'back' ? '退回开发修复' : '结束流程') + '：' : ''
            setDone(label + gateDoneText(Boolean(view.waiting)))
          }
          return failure
        })
      }
      // N11：报告被拦下时，快捷栏也要有「让评审补证据重提」——它不受 ready 限制，
      // 因为门禁本来就没开；只有 busy 能挡住它，防止连点。
      const requestRevision = () => view.actions?.requestRevision?.allowed && runAction(setBusy, setError, async () => {
        const descriptor = view.actions?.requestRevision
        const failure = await act(sessionId, descriptor.action, { ...descriptor.payload, requestId: newRequestId() })
        if (!failure) setDone('已经请评审补齐证据：Agent 收到消息后会重新提交本阶段产物，报告不会被清空。')
        return failure
      })
      // 与 GatePanel 同源：「回到需求分析调整 scope」在有待补命令时是补命令退回，
      // 不是用户随手改范围——两边记法必须一致，否则同一个出口在两种界面上记成两种事（G28）。
      const backExtra = (trigger) => (trigger === 'user' ? backToScopeExtra(view) : { trigger })
      // 与 GatePanel 同源：缺口不在这里自动接受，先摊开清单，再点一次才算接受。
      const gate = (decision, to, extra, onRollbackStale) => {
        const payload = { decision, to, gateId: gateIdOf(view.gate?.request), ...(extra || {}) }
        if (decision === 'accept-risk') payload.reviewId = view.review?.id
        if (view.stage === 'S4' && ['pass', 'skip'].includes(decision) && view.closureDecision?.testId) payload.testId = view.closureDecision.testId
        return run('gate', payload, onRollbackStale)
      }
      const docRisks = Array.isArray(view.doc?.pendingScopeRisks) ? view.doc.pendingScopeRisks : []
      const docBlockers = Array.isArray(view.doc?.pendingScopeBlockers) ? view.doc.pendingScopeBlockers : []
      const docRun = (decision, extra) => {
        // 阻塞项不接受：点下去服务端一定拒，前端先说清为什么，省一轮往返。
        if (decision !== 'revise' && docBlockers.length) {
          setError('scope 里还有 ' + docBlockers.length + ' 项验收标准不完整（缺 when / then 或验证方法），补齐前不能批准。')
          return Promise.resolve(true)
        }
        // 缺口确认只针对「带着缺口往下走」；修改需求本来就不冻结 scope。
        if (decision !== 'revise' && docRisks.length && !extra) {
          setConfirmRisks({ gateId: gateIdOf(view.doc?.request) })
          setError(null)
          return Promise.resolve(true)
        }
        return run('doc', { decision, gateId: gateIdOf(view.doc?.request), ...(extra || {}) })
      }
      // 空意见不提交：没有内容时 Agent 只能反问，等于白走一轮门禁。
      const submitRevision = async () => {
        const note = revisionNote.trim()
        if (!note) {
          setError('请先写清楚要改什么，再提交修改意见。')
          return
        }
        if (note.length > REVISION_NOTE_MAX) {
          setError('修改意见最多 ' + REVISION_NOTE_MAX + ' 字，请删减后再提交。')
          return
        }
        const ok = await docRun('revise', { revisionNote: note, gateId: revising.gateId })
        if (ok) {
          setRevising(false)
          setRevisionNote('')
        }
      }
      const item = (key, label, tone, disabled, onClick, expanded) => h('button', {
        key,
        type: 'button',
        className: 'fg-hint-btn' + (tone ? ' fg-hint-btn-' + tone : '') + (expanded !== undefined ? ' fg-disclosure-toggle' : ''),
        'aria-expanded': expanded,
        disabled,
        onClick,
      }, label)
      const gated = (key, label, tone, onClick) => item(key, label, tone, busy || !ready, onClick)
      const overflow = Array.isArray(view.reviewOutsideScope) ? view.reviewOutsideScope : []
      const actions = [h(PauseControl, { key: 'pause', sessionId, view, compact: true })]
      // N11：说明块走 message 汇总区（fg-hint-note 是那条通道），按钮留在按钮组里。
      const revisionNotice = revision ? revisionNoteNode(revision, 'revision-note', 'fg-hint-note') : null
      // N11：门禁没开时，先摆「让评审补证据重提」，再谈通过 / 退回——主按钮这时点不动。
      const pushRevision = () => {
        if (!revision) return
        if (revisionNotice) actions.push(revisionNotice)
        actions.push(item('gate-revision', revisionButtonLabel(revision), null, busy || !view.actions?.requestRevision?.allowed, () => { void requestRevision() }))
        for (const node of revisionHints(revision, 'gate-revision-hint')) actions.push(node)
      }
      if (view.stage === 'S1') {
        // 改道回来的第一条信息：为什么在这里，而不是在测试阶段。
        const redirect = redirectNotice(view)
        if (redirect) actions.push(h('div', { key: 'redirect-note' }, redirect))
        // 文档没交或已裁决时工作台也不给按钮，这里保持一致。
        if (view.doc?.pending) {
          actions.push(item('doc-approve', docRisks.length ? '批准并冻结 scope（需确认缺口）' : '批准并冻结 scope', 'primary', busy, () => { void docRun('approve') }))
          actions.push(item('doc-revise', '修改需求', null, busy, () => { setRevising((value) => value ? false : { gateId: gateIdOf(view.doc?.request) }); setError(null) }, Boolean(revising)))
        }
      } else if (view.stage === 'S2') {
        actions.push(item('gate-pass', '完成开发', 'primary',
          busy || !ready || reviewDefects.remaining > 0 || view.actions?.passDev?.allowed === false, () => {
            if (ready && reviewDefects.remaining === 0) void gate('pass', undefined, reviewDefects.payload)
          }))
        if (reviewDefects.defects.length) actions.push(item('gate-review-defects', '评审退回问题（剩余 ' + reviewDefects.remaining + ' 项）',
          null, false, () => setReviewDefectsOpen((value) => !value), reviewDefectsOpen))
        // 查看不该等门禁就绪：它只是把原因摊开，不推进任何阶段。
        actions.push(item('gate-scope-view', scopeOpen ? '收起 scope 问题' : '查看 scope 问题', null, busy, () => { setScopeOpen((value) => !value); setError(null) }, scopeOpen))
      } else if (view.stage === 'S3') {
        // N11：重提按钮排在「通过评审」之前。
        pushRevision()
        const { label, descriptor } = continueDecisionOf(view)
        actions.push(item('gate-exit', label, 'primary', busy || !descriptor?.allowed, () => { void runViewAction(descriptor, run) }))
        // R9：继续按钮旁边常驻「这一下承认了什么」，快捷栏与工作台说的是同一句话。
        if (continueConsequence(view)) {
          actions.push(h('div', { key: 'gate-consequence', className: 'fg-hint-note', 'aria-label': '继续的含义' }, continueConsequence(view)))
        }
        // N11（方案 D）：灰按钮旁写清为什么灰——快捷栏同样需要，否则用户只会反复点它。
        if (gateBlockedReason(view, ready)) {
          actions.push(h('div', { key: 'gate-blocked', className: 'fg-hint-note' }, gateBlockedReason(view, ready)))
        }
        // N12：越过的那部分要说清，否则记录里看着像一次干净通过。
        if (override) {
          actions.push(h('div', { key: 'gate-override', className: 'fg-hint-note' }, '评审没通过：报告里有未核实的角度、发现或覆盖不全。可以点「请评审补证据后重提」补齐，也可以带风险进入测试——越过的那几项会写进流程记录。'))
        }
        // 有发现落在冻结 scope 之外时，退回开发也改不到，要先调 scope——说明与顺序都照工作台。
        if (overflow.length) actions.push(h('div', { key: 'scope-note', className: 'fg-hint-note' }, '评审有 ' + overflow.length + ' 条发现落在冻结 scope 之外：退回开发修复也改不到它们，要先调 scope。'))
        actions.push(gated('gate-back', '退回开发修复', null, () => gate('back', 'S2', backExtra('review'))))
        actions.push(h('details', { key: 'gate-more', className: 'fg-disclosure fg-hint-more' },
          h('summary', null, '更多操作'),
          h('div', { className: 'fg-disclosure-body fg-list' },
            h(ConfirmButton, {
              onConfirm: (confirmation) => requestBackToScope(confirmation, gate),
              sessionId,
              key: 'gate-scope',
              variant: 'hint',
              label: '回到需求分析调整 scope',
              confirmLabel: '确认退回需求分析',
              question: BACK_TO_SCOPE_QUESTION,
              tone: 'danger',
              disabled: !ready || !view.rollbackRevision,
              busy,
              confirmation: backToScopeConfirmation(view),
            }),
            h(ConfirmButton, {
              sessionId,
              key: 'cancel',
              variant: 'hint',
              label: '放弃这次流程',
              confirmLabel: '确认放弃',
              question: '放弃后阶段记录与门禁结果都会作废，确定吗？',
              tone: 'danger',
              busy,
              confirmation: cancelConfirmation(view),
              onConfirm: (confirmation) => requestCancel(sessionId, setBusy, setError, confirmation),
            }))))
      } else if (view.stage === 'S4') {
        pushRevision()
        const hasGaps = gateHasExceptions(view)
        const passBlocked = busy || view.actions?.passTest?.allowed === false
        if (testDecisionReady(view)) {
          actions.push(hasGaps
            ? item('gate-pass', unsignedManualAcs(view).length ? '确认人工验收…' : '带缺口结束…', 'primary', passBlocked, () => { confirmation.open(); setError(null) })
            : item('gate-pass', '确认验收并结束', 'primary', passBlocked, () => gate('pass')))
          if (hasGaps || hasActionableReviewAdvisories(view)) {
            actions.push(item('gate-back', '退回开发修复', null, busy, () => gate('back', 'S2', backExtra('test'))))
          }
        }
      } else {
        actions.push(gated('gate-pass', '结束流程', 'primary', () => gate('pass')))
      }
      const testStage = view.stage === 'S4'
      const testExtras = []
      const pendingCommands = Array.isArray(view.pendingCommands) ? view.pendingCommands : []
      if (pendingCommands.length && testStage) {
        testExtras.push(item('gate-scope-view', scopeOpen ? '收起 scope 问题' : '查看 scope 问题', null, busy, () => { setScopeOpen((value) => !value); setError(null) }, scopeOpen))
      }
      // 随时可以放弃：不必等门禁就绪，也不受阶段限制。
      if (view.stage !== 'S3') {
        const target = testStage ? testExtras : actions
        target.push(h(ConfirmButton, {
          sessionId,
          key: 'cancel',
          variant: 'hint',
          label: '放弃这次流程',
          confirmLabel: '确认放弃',
          question: '放弃后阶段记录与门禁结果都会作废，确定吗？',
          tone: 'danger',
          busy,
          confirmation: cancelConfirmation(view),
          onConfirm: (confirmation) => requestCancel(sessionId, setBusy, setError, confirmation),
        }))
      }
      const findings = (view.review?.angles || []).flatMap((angle) => angle?.findings || [])
      // 被丢弃的条目不在 findings 里，只按 findings 统计的弹窗会把「普通通过被拒」的原因藏起来，
      // 只剩两个「没有」——用户看不出到底卡在哪。这里连同角度名一起摊开。
      const rejected = (view.review?.angles || []).flatMap((angle) => (Array.isArray(angle?.rejectedFindings) ? angle.rejectedFindings : [])
        .map((item) => ({ ...item, angle: angle?.name || angle?.id || '未命名角度' })))
      const blocking = findings.filter((finding) => finding?.blocking === true)
      const advisories = findings.filter((finding) => finding?.blocking !== true)
      const points = (view.test?.directions || []).flatMap((direction) => (direction?.points || []).map((point) => ({ ...point, direction: direction?.name })))
      const groups = [
        ['fail', '未通过', 'bad'], ['uncovered', '未覆盖', 'warn'], ['excluded', '环境受限', ''],
      ]
      const entries = []
      const entry = (key, text) => h('button', { key, type: 'button', className: 'fg-hint-btn', 'aria-haspopup': 'dialog',
        'aria-expanded': reportOpen === key, onClick: (event) => { reportTrigger.current = event.currentTarget; setReportOpen(key) } }, text)
      if (view.doc?.html) entries.push(entry('doc', '对齐确认'))
      // 报告按钮只写名字：数字交给旁边的账本行，按钮上留出以后加按钮的地方。
      if (view.review) entries.push(entry('review', '评审报告'))
      if (view.test) entries.push(entry('test', '测试报告'))
      const message = actions.filter((node) => node?.props?.className === 'fg-hint-note')
      if (error) message.push(h('span', { key: 'error', className: 'fg-hint-err', role: 'alert' }, error))
      if (done && !testStage) message.push(h('span', { key: 'done', className: 'fg-hint-note', role: 'status' }, done))
      const actionButtons = actions.filter((node) => node?.props?.className !== 'fg-hint-note')
      const testBlock = testStage && (view.actions?.passTest?.reason || (view.test && gateBlockedReason(view, testDecisionReady(view))))
      const testDetails = testStage ? h('details', { className: 'fg-hint-test-details' },
        h('summary', null, '查看执行详情'),
        h('div', { className: 'fg-hint-test-details-body' },
          view.activity?.text ? h('div', { className: 'fg-prewrap' }, '正在' + view.activity.text) : null,
          rollbackNotice(view), stallNotice(view),
          ...Object.entries({ 验收标准: acceptanceCounts(view), 测试要点: gapLedger(view).pointCounts }).map(([label, counts]) =>
            h('div', { key: label }, label + '共 ' + counts.total + ' 项')),
          h('div', { className: 'fg-tiny' }, '每条验收标准至少对应一个测试要点；验收账本另按证据逐条核对。'),
          testBlock ? h('div', null, testBlock) : null,
          done ? h('div', { role: 'status' }, done) : null,
          h('div', { className: 'fg-row' }, testExtras))) : null
      // 以下是「就地展开」的几个区：快捷入口摆不下一排按钮，但摊开清单是它该有的能力——
      // 用户愿不愿意看缺口是他的选择，能不能看到不该由入口决定。
      const riskBadge = (risk) => (risk.acs || []).join('、') || '验收方案'
      const revisePanel = view.stage === 'S1' && revising
        ? h('div', { key: 'revise-panel', className: 'fg-quick-panel', 'aria-label': '修改需求' },
            h('div', { className: 'fg-sec-title' }, '要改哪里？'),
            h('textarea', {
              className: 'fg-textarea',
              rows: 3,
              'aria-label': '修改意见',
              maxLength: REVISION_NOTE_MAX,
              placeholder: '写清楚要改什么，这句话会原样交给 Agent，改完再重新提交文档。',
              value: revisionNote,
              disabled: busy,
              onChange: (event) => setRevisionNote(event.target.value),
            }),
            h('div', { className: 'fg-tiny' }, '最多 ' + REVISION_NOTE_MAX + ' 字。'),
            h('div', { className: 'fg-row' },
              item('revise-submit', '提交修改意见', 'primary', busy, () => { void submitRevision() }),
              item('revise-cancel', '取消', null, busy, () => { setRevising(false); setError(null) })))
        : null
      const riskPanel = view.stage === 'S1' && confirmRisks && docRisks.length
        ? h('div', { key: 'risk-panel', className: 'fg-quick-panel fg-warn', 'aria-label': '验收方案缺口确认' },
            h('div', { className: 'fg-sec-title' }, '这份 scope 有 ' + docRisks.length + ' 条验收方案缺口'),
            h('div', { className: 'fg-list' }, docRisks.map((risk, index) => h('div', { key: 'risk-' + index, className: 'fg-item' },
              h(Badge, { tone: 'warn' }, riskBadge(risk)),
              h('div', null, risk.message)))),
            h('div', { className: 'fg-tiny' }, '现在补 scope 最省事：补测试命令、测试文件或写明测量方式，重新提交文档即可。带着缺口推进时，S4 仍然严格按每条 AC 声明的方法核验证据，缺口不会被当成通过。'),
            h('div', { className: 'fg-row' },
              item('risk-accept', '确认接受缺口并冻结 scope', 'primary', busy,
                () => { void docRun('approve', { acceptScopeRisks: true, gateId: confirmRisks.gateId }) }),
              item('risk-cancel', '取消', null, busy, () => { setConfirmRisks(false); setError(null) })))
        : null
      // scope 类问题只有一个入口：原因摊开，出口按原因给。两个动作的代价不同，得让人自己选。
      const scopePanel = scopeOpen
        ? h('div', { key: 'scope-panel', className: 'fg-quick-panel', 'aria-label': 'scope 问题' },
            h('div', { className: 'fg-sec-title' }, 'scope 问题'),
            pendingCommands.length
              ? h('div', { className: 'fg-list' },
                  h('div', { className: 'fg-item' }, h(Badge, { tone: 'warn' }, '有 ' + pendingCommands.length + ' 条命令不在清单里'),
                    h('div', null, view.gateMode === 'auto' ? AUTO_COMMAND_GAP_NOTE : '这些命令曾被拒绝，可在门禁卡选择是否补录。')),
                  pendingCommands.map((entry, index) => h('div', { key: 'sp-' + index, className: 'fg-item fg-mono' }, entry.command)),
                  h('div', { className: 'fg-tiny' }, '请在门禁卡片决定是否补录命令。补录会退回需求分析重新批准 scope。'))
              : h('div', { className: 'fg-tiny' }, view.scope?.frozen
                ? '当前没有命令被拒。冻结的 scope 允许改 ' + (view.scope.files ?? []).length + ' 个文件、跑 ' + (view.scope.commands ?? []).length + ' 条命令。'
                : '当前没有命令被拒。'),
            h('div', { className: 'fg-tiny' }, view.stage === 'S2' && view.scope?.frozen
              ? '在工作台的冻结 scope 卡可追加文件或命令。修改验收标准或调整既有范围须回到需求分析重做文档：那会清掉现有文档，Agent 需要重新提交。'
              : '如果问题不止这几条命令（比如验收标准、文件清单也要改），就得回到需求分析重做文档：那会清掉现有文档，Agent 需要重新提交。'),
            h('div', { className: 'fg-row' },
              h('button', {
                key: 'scope-gate', type: 'button', className: 'fg-hint-btn', disabled: busy,
                'aria-haspopup': 'dialog', 'aria-expanded': reportOpen === 'gate',
                onClick: (event) => { reportTrigger.current = event?.currentTarget; setReportOpen('gate') },
              }, '查看门禁卡片'),
              item('scope-close', '收起', null, busy, () => { setScopeOpen(false); setError(null) })))
        : null
      const gapsPanel = confirmation.key ? h(ClosureConfirmation, {
        key: confirmation.key, view, busy, compact: true, disabled: view.actions?.passTest?.allowed === false,
        onConfirm: async (payload) => { if (await gate('pass', undefined, payload)) confirmation.close() },
        onCancel: () => { confirmation.close(); setError(null) },
      }) : null
      const acIssues = (view.acceptance?.items || []).filter((item) => item.status === 'fail' || item.status === 'uncovered' || item.status === 'excluded')
      const findingRow = (finding, index) => {
        const basis = findingEvidenceLines(finding)
        return h('div', { key: 'f-' + index, className: 'fg-item' },
          h(Badge, { tone: SEV_TONE[finding.severity] || '' }, finding.severity || 'MINOR'),
          h('span', null, (finding.file || '') + (finding.line ? ':' + finding.line : '') + ' · ' + (finding.summary || '')),
          finding.ac ? h(Badge, { tone: 'info' }, finding.ac) : null,
          finding.unverified === true ? h(Badge, { tone: 'warn' }, '未核实') : null,
          basis.length
            ? h('details', { className: 'fg-disclosure fg-finding-basis' }, h('summary', null, '依据'),
              h('div', { className: 'fg-disclosure-body' },
                basis.map((line, lineIndex) => h('div', { key: 'b-' + lineIndex, className: 'fg-tiny' }, line))))
            : null)
      }
      const reportTitle = { doc: '对齐确认', review: '评审未通过与建议', test: '测试未通过与未覆盖', gate: '门禁卡片' }[reportOpen]
      return h(react.Fragment, null,
        testStage ? h('div', { className: 'fg-hint-test-actions' },
          h('div', { className: 'fg-hint-actions', role: 'group', 'aria-label': '阶段流转操作' }, actionButtons),
          entries.length ? h('div', { className: 'fg-hint-actions', role: 'group', 'aria-label': '查看材料' }, entries) : null)
          : h('div', { className: 'fg-hint-actions', role: 'group', 'aria-label': '阶段流转操作' }, entries.concat(actionButtons)),
        testDetails,
        testStage ? h(ReviewAdvisoryPanel, { advisories: view.reviewAdvisories }) : null,
        view.stage === 'S2' ? h(ReviewAdvisoryPanel, { advisories: view.returnedReviewAdvisories, returned: true }) : null,
        // 回答区独占一行，阶段门禁按钮保留在上一行。
        view.grill?.pending ? h(HintAnswer, { key: answerKey(sessionId, view), sessionId, pending: view.grill.pending, stage: answerStage(view) }) : null,
        reviewDefectsOpen ? h(ReviewDefectChecklist, { reviewDefects, busy, compact: true }) : null,
        revisePanel, riskPanel, scopePanel, gapsPanel,
        message.length ? h('div', { className: 'fg-hint-message' }, message) : null,
        reportOpen && reportTitle ? h('div', { className: 'fg-root fg-quick-shell', ref: styleRoot },
          h(Modal, { labelledBy: reportId.current, onClose: closeReport, topLayer: true },
            h('div', { className: 'fg-modal-head' },
              h('h2', { id: reportId.current, className: 'fg-card-title' }, reportTitle),
              h(Btn, { 'aria-label': '关闭' + reportTitle, onClick: closeReport }, '关闭')),
            h('div', { className: 'fg-quick-report' },
              reportOpen === 'gate' ? h(GatePanel, { sessionId, view }) : null,
              reportOpen === 'doc' ? h(DocContent, { view, readOnly: true }) : null,
              reportOpen === 'review' ? h(react.Fragment, null,
                h('h3', null, '阻塞项 · ' + (view.review.counts?.blocking ?? blocking.length)),
                blocking.length ? blocking.map(findingRow) : h('p', null, '没有阻塞项'),
                h('h3', null, '建议项 · ' + (view.review.counts?.advisories ?? advisories.length)),
                advisories.length ? advisories.map(findingRow) : h('p', null, '没有建议项'),
                rejected.length
                  ? h(react.Fragment, null,
                      h('h3', null, '因缺少证据被丢弃 · ' + rejected.length),
                      rejected.map((item, index) => h('div', { key: 'rj-' + index, className: 'fg-item' },
                        h(Badge, { tone: 'warn' }, String(item?.severity ?? 'MINOR')),
                        h('span', null, item.angle + ' · 第 ' + (Number.isSafeInteger(item?.index) ? item.index + 1 : index + 1) + ' 条'),
                        h('span', { className: 'fg-tiny' }, '缺 ' + (Array.isArray(item?.missing) && item.missing.length ? item.missing.join('、') : '证据字段')))),
                      h('p', { className: 'fg-tiny' }, '这些条目不计入阻塞项与重做清单；但严重度为 CRITICAL/MAJOR 时仍会拦住普通通过，先补证据再提交评审。'))
                  : null,
                view.review.angles?.some((angle) => angle.omittedCounts?.total > 0)
                  ? h('p', { className: 'fg-tiny' }, '还有超出保存上限的发现，请在工作台查看完整统计。') : null) : null,
              reportOpen === 'test' ? h(react.Fragment, null,
                groups.map(([result, label, tone]) => {
                  const selected = points.filter((point) => point.result === result)
                  const ac = acIssues.filter((item) => item.status === result)
                  return h('section', { key: result }, h('h3', null, label + ' · ' + (selected.length + ac.length)),
                    selected.length || ac.length ? h(react.Fragment, null,
                      selected.map((point, index) => h('div', { key: 'point-' + index, className: 'fg-item' },
                        h(Badge, { tone }, label), h('span', null, (point.direction ? point.direction + ' · ' : '') + (point.point || '')),
                        point.detail ? h('span', null, point.detail) : null,
                        point.excludeReason ? h('span', null, '环境限制：' + point.excludeReason) : null)),
                      ac.map((item, index) => h('div', { key: 'ac-' + index, className: 'fg-item' },
                        h(Badge, { tone }, item.id || '验收标准'), h('span', null, item.reason || item.summary || item.then || '未提供说明'),
                        item.probe ? h('span', { className: 'fg-tiny' }, '探测：' + item.probe.command + ' → 退出码 ' + item.probe.exitCode + ' · ' + item.probe.failure) : null)))
                      : h('p', null, '没有' + label + '项'))
                })) : null))) : null)
    }

    function StageHint(props) {
      const sessionId = props?.session?.sessionId || props?.sessionId || null
      return sessionId ? h(SessionStageHint, { key: sessionId, sessionId }) : null
    }

    function SessionStageHint({ sessionId }) {
      const entry = useEntry(sessionId)
      const view = entry?.view
      const [open, setOpen] = useState(false)
      const draft = quickDrafts.get(sessionId) || { brief: '' }
      const operation = quickStarts.get(sessionId) || { busy: false, completed: 0 }
      const busy = operation.busy
      const completed = useRef(operation.completed)
      const wasOpen = useRef(false)
      const triggerRef = useRef(null)
      const inputRef = useRef(null)
      const titleId = useRef(null)
      if (!titleId.current) titleId.current = 'fg-quick-title-' + (++dialogSeq)
      useEffect(() => {
        if (!open && wasOpen.current) triggerRef.current?.focus()
        wasOpen.current = open
      }, [open])
      useEffect(() => {
        if (completed.current !== operation.completed) {
          completed.current = operation.completed
          setOpen(false)
        }
      }, [operation.completed])
      const close = () => {
        if (quickStarts.get(sessionId)?.busy) return
        setOpen(false)
      }
      const started = () => {
        quickDrafts.delete(sessionId)
        const previous = quickStarts.get(sessionId) || { busy: false, completed: 0 }
        quickStarts.set(sessionId, { ...previous, completed: previous.completed + 1 })
        emit(sessionId)
        setOpen(false)
      }
      // 工作区摘要可能指向本会话；核对归属后才用完整视图渲染操作。
      const hasWorkspace = Object.prototype.hasOwnProperty.call(view || {}, 'workspace')
      const summaryFlow = hasWorkspace ? view.workspace?.flow : null
      const liveFlow = Boolean(view?.active && !view.finished && !view.cancelled) &&
        (!hasWorkspace || (typeof summaryFlow?.sessionId === 'string' && summaryFlow.sessionId === sessionId))
      const flow = liveFlow ? view : summaryFlow
      // 同一片目录（含父子目录）上别人的流程：只说明「这片目录里还有一条在跑」，不接管本会话的阶段与门禁。
      // 目录回答不了这条流程属于谁，所以它**永远不能变成 flow**；但「这片目录现在还能不能再开一条」
      // 本来就是目录层面的事实（G69），blockedBy 只决定启动闸，不参与阶段渲染——两件事分开写。
      const neighbors = hasWorkspace && Array.isArray(view.workspace?.neighbors) ? view.workspace.neighbors : []
      const neighbor = flow ? null : neighbors[0] || null
      // 服务端已经按「同目录 → 上级 → 子目录」挑好了那一条；界面不再自己挑，免得两边排序口径分叉。
      const blockedBy = flow || !hasWorkspace ? null : view.workspace?.blockedBy || null
      const snapshotBlocker = blockedBy && snapshotBlockerText(blockedBy)
      const snapshotNeighbor = neighbor && snapshotBlockerText(neighbor)
      const staleLive = view?.staleLive || view?.workspace?.staleLive
      const blockedReason = flow
        ? '当前会话已经有一条进行中的流程（' + (flow.title || '未命名需求') + '，' + (flow.stage || '') + '）。要开始新的一条，请先结束或放弃它。你可以先在这里填写需求草稿。'
        : snapshotBlocker || (blockedBy
          ? '这片目录上已经有一条进行中的流程（' + (blockedBy.title || '未命名需求') + '，' + [blockedBy.stage, blockedBy.label].filter(Boolean).join(' ') + '），' + relationLabel(blockedBy.relation) + '。同一片目录同一时刻只允许一条流程：请先在那个会话里继续或放弃它，或者换一个不相干的目录再开始。'
        // 只认「连不上宿主」这一类：上一次操作失败说明状态是拿到了的，不该反过来禁止提交。
        : entry?.connError ? '暂时无法确认流程状态，请稍后重试：' + entry.connError
          : !view ? '正在读取流程状态，请稍后再提交。'
            : hasWorkspace && (!view.workspace || !Object.prototype.hasOwnProperty.call(view.workspace, 'flow'))
              ? '暂时无法确认工作区流程状态，请稍后重试。' : '')
      const progress = liveFlow ? flow?.progress || null : flow
      const raw = progress ? progress.stageIndex : ['S1', 'S2', 'S3', 'S4'].indexOf(flow?.stage)
      const index = Math.max(0, Math.min(3, Number(raw) || 0))
      const label = (progress && progress.label) || (liveFlow && flow?.stages?.[index]?.label) || ''
      const paused = Boolean(flow?.pause)
      const waiting = !paused && Boolean(flow?.waiting)
      const activity = flow?.activity?.text
      const testStage = liveFlow && view.stage === 'S4'
      const testReady = testStage && testDecisionReady(view)
      const testTodo = testReady ? (view.actions?.passTest?.allowed === false ? '测试报告已提交 · 当前无法结束' : '测试报告已提交 · 等你验收')
        : testStage && reportDefectsOf(view) ? '测试报告待补正'
          : testStage && waiting && view.waitingKind === 'answer' ? '等你回答'
            : view?.test ? '测试报告已提交 · 等待 AI 下一步'
          : activity ? '测试进行中 · 等待测试报告' : '等待测试报告'
      let testSummary = null
      if (testStage && !paused) {
        const ledger = gapLedger(view)
        const summarize = (counts, labels) => Object.entries(labels)
          .filter(([key]) => counts[key] > 0).map(([key, text]) => counts[key] + ' 条' + text).join(' · ')
        const acceptance = summarize(ledger.counts, AC_TEXT)
        const points = summarize(ledger.pointCounts, { pass: '通过', fail: '失败', uncovered: '未覆盖', excluded: '环境受限' })
        testSummary = (acceptance ? '验收标准 ' + acceptance : '无验收标准') + ' / ' + (points ? '测试要点 ' + points : '暂无测试要点')
      }
      // 等待器没了、门禁还开着：这不是「Agent 在干活」，提示条上要如实说，
      // 否则用户看到「等待 Agent 下一步」会一直等下去——那正是 G40 要消掉的表现。
      const gateStalled = !waiting && Boolean(flow?.gate?.pending) && Boolean(flow?.gate?.recovered || flow?.gate?.waitReason)
      const todo = paused
        ? flow.pause.pauseReason === 'storage'
          ? '已暂停：状态写盘失败，先确认存储可用再恢复'
          : flow.pause.pauseReason === 'ask-timeout'
            ? '已暂停：追问等到上限没有回应，点「恢复」后重新问这道题'
            : flow.pause.pauseReason === 'open-question'
              ? '已暂停：这一项你两次都说「先不定」，点「恢复」后 Agent 会再问一次'
              : '已暂停。恢复后先做：' + flow.pause.resumeHint
        : waiting ? waitingAction(flow.waitingKind, flow.stage, flow)
        : gateStalled ? '门禁仍在等待，但等待器已中断' : activity ? '正在' + activity : '等待 Agent 下一步'
      return h(react.Fragment, null,
        h('div', {
          className: 'fg-hint' + (waiting ? ' is-waiting' : ''),
          'data-fg-session-id': flow?.sessionId || sessionId,
          ref: styleRoot,
          'aria-label': '流程阶段提示',
        },
          h('div', { className: 'fg-hint-content' },
            h('div', { className: 'fg-hint-head' },
              flow ? h('span', { className: 'fg-hint-title', title: flow.title || '未命名需求' }, flow.title || '未命名需求') : null,
              // 时长是辅助信息，随轮询更新，不反复播报。
              flow && Number(flow.elapsedMs) > 0
                ? h('span', { className: 'fg-hint-elapsed', 'aria-hidden': 'true' }, '已用 ' + elapsedText(flow.elapsedMs))
                : null),
            h('div', { className: 'fg-hint-info', role: 'status', 'aria-live': 'polite' },
              flow ? h(react.Fragment, null,
                h('span', { className: 'fg-hint-stage' },
                  h(Icon, { name: ['spark', 'bolt', 'shield', 'check'][index] }),
                  label ? 'S' + (index + 1) + ' ' + label : 'S' + (index + 1)),
                h('span', { className: 'fg-hint-todo' }, testStage && !paused ? testTodo : todo),
                waiting && !testStage ? h('span', { className: 'fg-hint-why' }, waitingWhy(flow.waitingKind, liveFlow && view?.grill?.pending?.answerable === true, liveFlow && view?.grill?.pending?.source === 'native')) : null)
                : h(react.Fragment, null,
                   h('span', { className: 'fg-hint-todo' }, snapshotBlocker ? '暂时无法开始新流程' : '从需求分析开始新流程'),
                   snapshotBlocker || snapshotNeighbor
                     ? h('span', { className: 'fg-hint-why' }, snapshotBlocker || snapshotNeighbor)
                     : neighbor
                       ? h('span', { className: 'fg-hint-why' },
                           '另有流程：' + (neighbor.title || '未命名需求')
                           + '（' + [neighbor.stage, neighbor.label].filter(Boolean).join(' ')
                           + '，' + relationLabel(neighbor.relation) + '，属于别的会话）')
                       : null),
              staleLive?.count > 0 && staleLive.message
                ? h('span', { className: 'fg-hint-why' }, staleLive.message)
                : null),
            testSummary ? h('div', { className: 'fg-hint-test-summary', 'aria-label': '验收进度' }, testSummary) : null),
          // 流程已经开跑：启动入口必须消失，dock 上只留这条流程自己的流转按钮。
          // 跨会话摘要（有 workspace 但没有 doc / gate）既开不了新流程、也判不了门禁就绪，那里不给按钮。
          liveFlow
            ? paused
              ? h('div', { className: 'fg-hint-actions', role: 'group', 'aria-label': '阶段流转操作' },
                  h(PauseControl, { sessionId, view, compact: true }))
              : h(HintActions, { key: flow.id + ':' + flow.stage, sessionId, view })
            : flow || blockedBy
              ? null
              : h('button', { type: 'button', className: 'fg-hint-start', ref: triggerRef, 'aria-haspopup': 'dialog', 'aria-expanded': open,
                onClick: () => setOpen(true) }, '开始需求分析')),
        open ? h('div', { className: 'fg-root fg-quick-shell', ref: styleRoot, 'data-fg-session-id': sessionId },
          h(Modal, { labelledBy: titleId.current, onClose: close, initialFocusRef: inputRef, topLayer: true },
            h('div', { className: 'fg-modal-head' },
              h('div', { className: 'fg-modal-heading' },
                h('h2', { id: titleId.current, className: 'fg-card-title' }, '开始需求分析'),
                h('span', { className: 'fg-tiny' }, '填写本次需求，Ctrl / ⌘ + Enter 快捷提交。关闭后保留草稿。')),
              h(Btn, { disabled: busy, 'aria-label': '关闭需求输入', onClick: close }, '关闭')),
            h('div', { className: 'fg-quick-content' },
              h(StartPanel, { sessionId, presets: view?.presets, compact: true, draft, blockedReason, inputRef, externallyBusy: busy,
                startError: operation.error,
                onStartError: (error) => {
                  const previous = quickStarts.get(sessionId) || { busy: false, completed: 0 }
                  quickStarts.set(sessionId, { ...previous, error }); emit(sessionId)
                },
                onDraftChange: (next) => { quickDrafts.set(sessionId, next); emit(sessionId) },
                onBusyChange: (value) => {
                  const previous = quickStarts.get(sessionId) || { completed: 0 }
                  quickStarts.set(sessionId, { ...previous, busy: value }); emit(sessionId)
                }, onStarted: started })))) : null)
    }

    // -----------------------------------------------------------------------
    // 详情视图：点开一条流程之后看到的那一屏（阶段导航 + 当前阶段正文 + 快捷栏）
    //
    // 同一个组件既渲染在左侧栏面板里，也通过 exports.components.FlowDetail 给
    // 单测直接渲染；阶段正文按 S1..S4 分派，快捷栏负责「开始需求分析」这类
    // 不进入门禁的轻操作。
    // -----------------------------------------------------------------------

    function FlowReport({ sessionId, workspaceId, view }) {
      const preview = useRef(null)
      const downloading = useRef(false)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const entries = view.reportEntries
      const download = async () => {
        if (downloading.current) return
        downloading.current = true
        try {
          await runAction(setBusy, setError, async () => {
            setError(null)
            try {
              if (!preview.current) throw new Error('报告预览尚未渲染，请重试。')
              // 读取已挂载的记录，而不是把待渲染的数组长度回传给宿主。
              const previewEntryIds = Array.from(preview.current.querySelectorAll('[data-report-entry-id]'),
                (node) => node.getAttribute('data-report-entry-id'))
              const report = await postJson('/action', {
                sessionId,
                action: 'export-report',
                payload: { flowId: view.id, stage: view.endedStage ?? view.stage, workspaceId, reportRevision: view.reportRevision, previewEntryIds },
              })
              if (typeof report?.content !== 'string' || typeof report?.filename !== 'string' || !report.filename) {
                throw new Error('宿主未返回完整报告，请重试。')
              }
              const link = document.createElement('a')
              const url = URL.createObjectURL(new Blob([report.content], { type: 'text/markdown;charset=utf-8' }))
              try {
                link.href = url
                link.download = report.filename
                document.body.appendChild(link)
                link.click()
              } finally {
                link.remove()
                setTimeout(() => URL.revokeObjectURL(url), 0)
              }
              return null
            } catch (cause) {
              return cause?.message || String(cause)
            }
          })
        } finally {
          downloading.current = false
        }
      }
      return h(Card, { title: '流程报告', extra: h(Btn, { onClick: download, disabled: busy }, busy ? '正在导出…' : '导出报告') },
        error ? h('div', { className: 'fg-err', role: 'alert' }, error) : null,
        h('details', { open: true },
          h('summary', null, '报告预览（' + entries.length + ' 条）'),
          h('ol', { ref: preview, 'aria-label': '报告预览条目' }, entries.map(({ id, title, text }) =>
            h('li', { key: id, 'data-report-entry-id': id },
              h('strong', null, title), h('div', { className: 'fg-prewrap' }, text))))))
    }

    function FlowDetail(props) {
      const sessionId = props?.sessionId
      // 历史详情按 flowId 打开：opened 里本来就有流程 id，别再只拿 sessionId 去问。
      const flowId = typeof props?.flowId === 'string' && props.flowId ? props.flowId : null
      const entry = useEntry(sessionId)
      const [refreshing, setRefreshing] = useState(false)
      const [history, setHistory] = useState(null)
      const [historyError, setHistoryError] = useState(null)
      const liveView = entry.view
      // 是不是历史详情由入口说明：列表里点开的是历史，主区的「继续流程」是当前这条。
      // 不拿 id 去比：会话摘要里的 id 与视图里的 id 来源不同，比错了会把当前流程当历史锁死。
      const readOnly = Boolean(props?.history) && Boolean(sessionId) && Boolean(flowId)
      useEffect(() => {
        if (!readOnly) {
          setHistory(null)
          setHistoryError(null)
          return undefined
        }
        let alive = true
        pullFlow(sessionId, flowId, props?.workspaceId)
          .then((data) => { if (alive) { setHistory(data); setHistoryError(null) } })
          .catch((error) => { if (alive) { setHistory(null); setHistoryError(error?.message ?? String(error)) } })
        return () => { alive = false }
      }, [sessionId, flowId, readOnly, props?.workspaceId])
      const view = readOnly ? history : liveView
      const sideFirstEligible = Boolean(view && (readOnly || (!view.pause && !view.finished && !view.cancelled && (view.stage === 'S3' || view.stage === 'S4'))))
      const detailRef = useRef(null)
      const [narrow, setNarrow] = useState(true)
      useEffect(() => {
        if (!sideFirstEligible) return undefined
        const container = detailRef.current?.closest('.fg-hub')
        if (!container || typeof ResizeObserver !== 'function') return undefined
        // 与 CSS 容器查询测量同一个内容盒，宿主拖动面板时也更新实际 DOM 顺序。
        const observer = new ResizeObserver(([entry]) => {
          if (entry) setNarrow(entry.contentRect.width < HUB_COLUMNS_MIN_WIDTH)
        })
        observer.observe(container)
        return () => observer.disconnect()
      }, [sideFirstEligible])
      const viewError = readOnly ? historyError : entry.error
      const refresh = async () => {
        setRefreshing(true)
        if (readOnly) {
          try {
            setHistory(await pullFlow(sessionId, flowId, props?.workspaceId))
            setHistoryError(null)
          } catch (error) {
            setHistoryError(error?.message ?? String(error))
          }
        } else {
          // 用户主动点刷新：即便有操作在飞也立刻拉一次，这是他能做的最后一步。
          await pull(sessionId, { force: true })
        }
        setRefreshing(false)
      }
      // 收回命令授权：判据（这条命令有没有验收标准依赖）在服务端算，界面只负责给入口。
      // 收回不退回、不作废产物，所以它和「批准/退回」不是同一量级的操作，不进门禁。
      const [trimBusy, setTrimBusy] = useState(false)
      // 收回不退回、不作废产物，所以它和「批准 / 退回」不是同一量级的操作：不进门禁，
      // 但仍要走 runBusy——直接 await act 会漏掉失败路径上的按钮复位。
      const trimCommand = (command) => {
        if (readOnly || trimBusy || !command) return
        void runBusy(setTrimBusy, () => act(sessionId, 'trim-scope-command', { commands: [String(command)] }))
      }

      if (!sessionId) return null

      if (!view) {
        // 连不上时不能只写「正在连接」：那会让用户一直等，而这个页面原本没有任何出口。
        const connError = readOnly ? historyError : entry?.connError
        const retryInMs = Number(entry?.retryInMs) || 0
        return h('div', { className: 'fg-hub-flow' },
          connError
            ? h('div', { className: 'fg-err', role: 'alert' }, readOnly ? connError : '连不上宿主端：' + connError)
            : h('div', { className: 'fg-muted fg-empty', role: 'status' }, readOnly ? '正在读取这条历史流程…' : '正在连接宿主端…'),
          !readOnly && connError && retryInMs > 0
            ? h('div', { className: 'fg-tiny' }, '已自动重试 ' + (Number(entry?.retryCount) || 0) + ' 次，' + Math.ceil(retryInMs / 1000) + ' 秒后再试。')
            : null,
          readOnly ? null : h('div', { className: 'fg-row' },
            h(Btn, { onClick: () => retryPull(sessionId) }, '立即重试')))
      }

      // 这个会话还没有流程：直接把启动入口放在详情里。
      // 结束态的入口在下面 view.finished 的分支（宿主 start() 遇到已结束的旧流程会新建一条）。
      // R1：流程结束后 active 为 false，但这里不是「还没有流程」——
      // 结束横幅与重启入口在下面的 view.finished 分支里，别被提前拦掉。
      if (!view.active && !view.finished && !view.cancelled) {
        return h('div', { className: 'fg-hub-flow' },
          viewError ? h('div', { className: 'fg-err', role: 'alert' }, viewError) : null,
          h('div', { className: 'fg-tiny' }, readOnly ? '这条流程已经没有可读的状态' : '当前会话还没有流程'),
          props?.allowStart === false || readOnly ? null : h(StartPanel, { sessionId, presets: view.presets }))
      }

      const stages = Array.isArray(view.stages) ? view.stages : []
      // R1：结束态 stage 为 null，进度条按真实停下的阶段画（endedStage）。
      const currentIndex = stageIndex(stages, view.endedStage ?? view.stage)

      const main = [h(SummaryCard, { key: 'summary', view }), h(RemediationCard, { key: 'remediation', view }), h(AcceptanceCard, { key: 'acceptance', view, workspaceId: props?.workspaceId ?? view.workspace })]
      const pendingAnswer = !readOnly && !view.pause && !view.finished && !view.cancelled && view.grill?.pending
      if (pendingAnswer) {
        main.push(h(GrillCard, { key: answerKey(sessionId, view), sessionId, pending: pendingAnswer, awaiting: view.grill.awaiting, stage: answerStage(view), wording: view.grill.wording ?? null }))
        if (view.grill.answeredCount) {
          main.push(h('div', { key: 'grill-count', className: 'fg-tiny' }, '已回答 ' + view.grill.answeredCount + ' 个决策问题'))
        }
      }
      if (readOnly || view.pause) {
        // 历史或暂停期间保留可读内容，隐藏可能改动流程的操作。
        // 历史详情的 sessionId 可能已对应另一条流程，任何写入操作都不能用它。
        if (view.doc?.html) main.push(h(DocCard, { key: 'doc', sessionId, view, readOnly: true }))
        else if (view.scope) main.push(h(ScopeBlock, { key: 'scope', scope: view.scope }))
        if (view.devChanges) main.push(h(DevCard, { key: 'dev', view, readOnly: true }))
        if (view.review) main.push(h(ReviewCard, { key: 'review', view }))
        if (view.test) main.push(h(TestCard, { key: 'test', view }))
        main.push(h(RuleCard, { key: 'rules', view }))
      } else if (view.stage === 'S1') {
        if (!pendingAnswer && view.doc?.html) {
          main.push(h(DocCard, { key: 'doc', sessionId, view, onTrim: trimCommand }))
        } else if (!pendingAnswer) main.push(h(Card, { key: 'wait', title: ['需求分析', h(Badge, { key: 'w', tone: 'info' }, 'S1')] },
          h(Empty, null, view.doc?.revisedAt
            ? '你点了「修改需求」。补齐未决项后，Agent 会重新提交对齐确认供你批准。'
            : 'Agent 正在分析需求…'),
          view.grill?.answeredCount ? h('div', { className: 'fg-tiny' }, '已回答 ' + view.grill.answeredCount + ' 个决策问题') : null))
      } else if (view.stage === 'S2') {
        main.push(h(DevCard, { key: 'dev', view }))
        main.push(h(RuleCard, { key: 'rules', view }))
        // R11：补录入口只在有待补文件时出现——常驻一个「补录 scope」按钮
        // 等于随时给一条「顺手加一条」的旁路，而那正是这次要收掉的东西。
        main.push(h(ScopeBlock, { key: 'scope', scope: view.scope, onTrim: trimCommand,
          supplement: !view.finished && !view.cancelled && view.scope?.frozen === true
            && Array.isArray(view.pendingFiles) && view.pendingFiles.length
            ? h(ScopeSupplement, { key: JSON.stringify([sessionId, view.id, view.pendingFiles.length]), sessionId, view }) : null }))
      } else if (view.stage === 'S3') {
        main.push(h(ReviewCard, { key: 'review', view }))
        main.push(h(ScopeBlock, { key: 'scope', scope: view.scope, onTrim: trimCommand }))
      } else if (view.stage === 'S4') {
        main.push(h(TestCard, { key: 'test', view }))
        // 跑测试命令是写盘操作，默认被只读白名单挡住：清单在这里同屏可见，写漏了就退回 S1 补。
        main.push(h(Card, { key: 'grant', title: ['测试命令', h(Badge, { key: 'g', tone: 'info' }, 'S4 测试')] },
          h(CommandAccess, { key: 'access', sessionId, view })))
      }

      if (Array.isArray(view.reportEntries) && view.reportEntries.length && view.reportRevision) {
        main.push(h(FlowReport, { key: 'report:' + view.id + ':' + view.stage, sessionId, workspaceId: props?.workspaceId, view }))
      }

      if (view.finished && props?.allowStart !== false) {
        main.push(h('div', { key: 'restart' },
          h('div', { className: 'fg-tiny' }, view.cancelled
            ? '这次流程已放弃，下面可以直接开始新流程。'
            : '这次流程已结束，下面可以直接开始新流程。'),
          h(StartPanel, { sessionId, presets: view.presets })))
      }

      const sideFirst = sideFirstEligible && narrow
      const introduction = h('div', { key: 'intro', className: 'fg-content' },
        h('section', { className: 'fg-flow-requirement', 'aria-label': '流程需求' }, h('h2', null, view.title || '未命名需求'),
          h(RequirementSummary, { brief: view.brief })),
        h(StageIntro, { view, stages, currentIndex, readOnly }))
      const materials = h('main', { key: 'materials', className: 'fg-main', 'aria-label': '当前阶段内容' },
        sideFirst ? null : introduction,
        h('div', { className: 'fg-content', key: 'reports' }, main))
      // 历史详情不提供写操作。暂停时，唯一的流程操作是工具栏里的恢复入口。
      const side = view.pause && !readOnly ? null : h('aside', { key: 'actions', className: 'fg-hub-side', 'aria-label': readOnly ? '历史说明' : '阶段操作' },
        readOnly
          ? h(Card, { title: '历史记录' },
              h('div', { className: 'fg-tiny' }, '这条流程已不在当前会话上，只能查看，不能操作门禁或改设置。要处理进行中的流程，请回到它所属的会话。'))
          : [h(GatePanel, { key: 'gate', sessionId, view }), h(SettingsPanel, { key: 'settings', sessionId, view })])

      return h('div', { className: 'fg-hub-flow', ref: detailRef },
        h('div', { className: 'fg-toolbar' },
          h(Badge, { tone: 'info' }, 'S' + (currentIndex + 1) + '/4 · ' + (stages[currentIndex]?.label ?? '')),
          view.skippedCount > 0 ? h(Badge, { tone: 'warn' }, '本流程有 ' + view.skippedCount + ' 个阶段被跳过') : null,
          Number.isSafeInteger(view.rollbacks?.total) && view.rollbacks.total > 0
            ? h(Badge, { tone: 'warn' }, '已退回 ' + view.rollbacks.total + ' 次')
            : null,
          // 交件被拦与「退回」分开显示：一个换了阶段、一个没换，合成一个数界面就在撒谎。
          Number.isSafeInteger(view.blocks?.total) && view.blocks.total > 0
            ? h(Badge, { tone: 'warn' }, '交件被拦 ' + view.blocks.total + ' 次')
            : null,
          readOnly ? null : h(PauseControl, { sessionId, view }),
          h(Btn, {
            tone: 'quiet',
            disabled: refreshing,
            title: '立即从宿主端拉取最新状态',
            onClick: refresh,
          }, h(Icon, { name: 'refresh' }), '刷新')),
        readOnly ? null : h(ProgressStrip, { key: 'progress', view }),
        !readOnly && view.pause ? h('div', { className: 'fg-banner', role: 'status' },
          h('div', { className: 'fg-warn' },
            // 存储失败导致的暂停：先别恢复，先看存储。只说「恢复后先做」会把人往错的方向推。
            view.pause.pauseReason === 'storage'
              ? '流程已暂停：状态写盘失败，当前进度可能没存上。先确认存储可用（磁盘空间 / 权限 / 另一个宿主是否卡住），再恢复。'
              : view.pause.pauseReason === 'ask-timeout'
                ? '流程已暂停：这道追问等到上限也没人应答（你当时不在）。点「恢复」后 Agent 会把这道题重新问一遍。'
                : view.pause.pauseReason === 'open-question'
                  ? '流程已暂停：这一项你两次都说「先不定」。点「恢复」后 Agent 会再问一次——这一项不定，流程就停在这。'
                  : '流程已暂停。恢复后先做：' + view.pause.resumeHint)) : null,
        viewError ? h('div', { className: 'fg-banner' }, h('div', { className: 'fg-err', role: 'alert' }, viewError)) : null,
        // 落盘失败会让冷恢复退回旧快照：状态看起来正常、实际没存下来，必须显式提示。
        view.persistError
          ? h('div', { key: 'persist-error', className: 'fg-banner' },
              h('div', { className: 'fg-err', role: 'alert' },
                '状态写盘失败：' + (view.persistError.message || '未知原因') + '。当前进度只存在内存里，重启 DSH 会退回上一次成功保存的状态。'))
          : null,
        // 写侧超限：这次根本没写盘。不说的话用户会以为进度已经存好了。
        view.persistProblem
          ? h('div', { key: 'persist-problem', className: 'fg-banner' },
              h('div', { className: 'fg-err', role: 'alert' },
                '状态太大，这次没有保存：' + (view.persistProblem.message || '未知原因')))
          : null,
        // 裁剪留痕：丢了什么、丢了多少，必须写出来，否则「少了几条」永远查不到。
        view.persistTrimmed
          ? h('div', { key: 'persist-trimmed', className: 'fg-banner' },
              h('div', { className: 'fg-warn', role: 'status' },
                '状态快照做过裁剪：' + (view.persistTrimmed.message || '部分事件副本没有保存')))
          : null,
        // 有快照没载入：它们没有消失，只是这次没读进来——不能让人以为流程从没启动过。
        (view.loadProblems ?? []).length
          ? h('div', { key: 'load-problems', className: 'fg-banner' },
              h('div', { className: 'fg-err', role: 'alert' },
                '有 ' + view.loadProblems.length + ' 个流程快照没有载入（数据还在盘上，没有删除）：',
                h('ul', null, view.loadProblems.slice(0, 5).map((item) => h('li', { key: item.file }, item.message)))))
          : null,
        // 审计流水断过行：状态还在，但这段流水不能当完整证据用。
        (view.auditFailures?.count ?? 0) > 0
          ? h('div', { key: 'audit-degraded', className: 'fg-banner' },
              h('div', { className: 'fg-warn', role: 'status' },
                '审计流水有缺口，曾有 ' + view.auditFailures.count + ' 次写盘失败（最近一次 ' +
                (view.auditFailures.lastAt || '时间未知') + '）。流程状态本身没受影响，但这段流水不能当完整记录用。'))
          : null,
        // 崩溃残留的草稿：告诉用户「这里曾经崩过、已经替你清了」，别让它变成没人敢动的垃圾。
        (view.staleDrafts?.count ?? 0) > 0
          ? h('div', { key: 'stale-drafts', className: 'fg-banner' },
              h('div', { className: 'fg-warn', role: 'status' },
                '清理了 ' + view.staleDrafts.count + ' 个崩溃残留的临时文件（保存是「先写临时文件再改名」，改名之前崩掉就会留下它们）。'))
          : null,
        h(StageNav, { view }),
        sideFirst ? introduction : null,
        sideFirst ? [side, materials] : [materials, side])
    }

    // -----------------------------------------------------------------------
    // 左侧栏全局面板：先选工作区，再看这个工作区的流程
    // -----------------------------------------------------------------------

    /** 面板根节点：不复用会话视图的滚动契约（那套只对 conversation 生效）。 */
    const HUB_ROOT_PROPS = { className: 'fg-root fg-hub', ref: styleRoot }

    function HubWorkspaceTab(props) {
      return h('button', {
        type: 'button',
        className: 'fg-ws-row',
        onClick: props.onClick,
        title: props.path,
      },
        h('span', { className: 'fg-ws-symbol' }, h(Icon, { name: 'folder' })),
        h('span', { className: 'fg-ws-arrow' }, h(Icon, { name: 'arrow' })),
        h('span', { className: 'fg-ws-name' }, props.name),
        h('span', { className: 'fg-ws-path' }, props.path),
        h('span', { className: 'fg-tiny' }, props.hint || '进入工作区'))
    }

    function HubFlowRow(props) {
      const flow = props.flow
      const note = snapshotNote(flow)
      if (note) {
        return h('div', { className: 'fg-flow-row is-static' },
          h('div', { className: 'fg-flow-row-main is-static' },
            h('span', { className: 'fg-flow-title' }, flow.title || '未命名需求'),
            h('span', { className: 'fg-tiny' }, note.guidance)),
          h(Badge, { tone: 'warn' }, note.label))
      }
      const tone = flow.waiting ? 'warn' : flow.cancelled ? 'bad' : flow.finished ? 'ok' : 'info'
      const state = flow.waiting
        ? '等你确认'
        : flow.cancelled
          ? '已放弃'
          : flow.finished
            ? '已结束'
            : '进行中'
      const terminal = flow.finished === true || flow.cancelled === true
      const title = flow.title || '未命名需求'
      return h('div', { className: 'fg-flow-row' },
        h('button', {
          type: 'button',
          className: 'fg-flow-row-main',
          onClick: props.onClick,
          title: flow.brief || flow.title,
        },
          h('span', { className: 'fg-flow-title' }, title),
          flow.brief ? h('span', { className: 'fg-flow-summary' }, flow.brief) : null,
          h('span', { className: 'fg-tiny' },
            'S' + (Number(String(flow.stage).replace('S', '')) || 1) + ' ' + (flow.stageLabel || '') +
            ' · ' + (flow.percent || 0) + '%' +
            (flow.skippedCount > 0 ? ' · 跳过 ' + flow.skippedCount + ' 个阶段' : '') +
            (Number.isSafeInteger(flow.rollbacks?.total) && flow.rollbacks.total > 0 ? ' · 退回 ' + flow.rollbacks.total + ' 次' : '') +
            (Number.isSafeInteger(flow.blocks?.total) && flow.blocks.total > 0 ? ' · 被拦 ' + flow.blocks.total + ' 次' : ''))),
        h('span', { className: 'fg-badge ' + tone }, state),
        // 只有结束的流程才给删除入口：进行中的流程必须走完或取消，删除不能成为跳过门禁的捷径。
        terminal && props.onDelete ? h('button', {
          type: 'button',
          className: 'fg-flow-row-delete',
          title: '删除这条流程',
          'aria-label': '删除流程：' + title,
          onClick: props.onDelete,
        }, '删除') : null)
    }

    /**
     * 删除确认框。
     *
     * 删除不可撤销，所以先说清删掉的是哪些东西，再把默认焦点放在「取消」上：
     * 回车与误触都不该把一条流程删掉。
     */
    function HubFlowDeleteDialog(props) {
      const titleId = useRef(null)
      if (!titleId.current) titleId.current = 'fg-flow-delete-' + (++dialogSeq)
      const cancelRef = useRef(null)
      const title = props.flow.title || '未命名需求'
      return h(Modal, { labelledBy: titleId.current, onClose: props.onCancel, initialFocusRef: cancelRef },
        h('div', { className: 'fg-modal-head' },
          h('div', { className: 'fg-modal-heading' },
            h('h2', { id: titleId.current, className: 'fg-card-title' }, '删除流程'),
            h('div', { className: 'fg-tiny' }, title)),
          h(Btn, { disabled: props.busy, onClick: props.onCancel, title: '不删除，关闭' }, '关闭')),
        h('div', { className: 'fg-modal-plain' },
          h('p', { className: 'fg-muted' },
            '这条流程的范围凭据、对齐确认、评审报告、测试结果、结项证据和审计流水会一起删除，无法恢复。'),
          h('p', { className: 'fg-tiny' },
            '要留档，请先用 flowgate_evidence 读出结项证据；工作区当前的 scope.json 不受影响。'),
          h('div', { className: 'fg-row' },
            h(Btn, { buttonRef: cancelRef, disabled: props.busy, onClick: props.onCancel }, '取消'),
            h(Btn, { tone: 'danger', disabled: props.busy, onClick: props.onConfirm }, props.busy ? '正在删除…' : '删除这条流程'))))
    }

    /**
     * 面板不属于任何会话，所以拿不到 props.sessionId。
     * 它管的是「用户添加过的工作区」这份名单：
     *   名单为空 → 只给两个入口（添加工作区 / 添加目录），不把宿主的工作区全摊开；
     *   添加之后 → 宿主顺手把这个目录已有的任务与规则读回来，不用再挑；
     *   名单非空 → 点进去看那个目录的任务与规则。
     * 门禁确认、改规则、追加范围仍按会话投递，所以详情里给一个「打开会话」。
     */
    const RULE_STAGES = [
      { id: 'S1', label: '需求分析' }, { id: 'S2', label: '开发规则' },
      { id: 'S3', label: '评审角度' }, { id: 'S4', label: '测试方向' },
    ]
    const copyEntries = (entries = []) => entries.map((entry) => ({ ...entry, points: [...(entry.points || [])] }))
    // 服务端返回完整的四阶段目录与原始内置项；这里只补 label 与空值。
    function workspaceStages(rules) {
      return Object.fromEntries(RULE_STAGES.map(({ id, label }) => {
        const value = rules?.stages?.[id] ?? {}
        const builtin = value.builtin ?? []
        const custom = value.custom ?? []
        return [id, { label, ...value, builtin, custom, edits: value.edits ?? [], ids: value.ids ?? [],
          selection: value.selection ?? null,
          defaults: value.defaults ?? { fast: builtin.map((entry) => entry.id), strict: builtin.map((entry) => entry.id) } }]
      }))
    }
    function WorkspaceRulesCard({ workspaceId, missing, revision, onSaved }) {
      const [rules, setRules] = useState(null)
      const [loading, setLoading] = useState(true)
      const [error, setError] = useState(null)
      const [draft, setDraft] = useState(null)
      const [group, setGroup] = useState('S1')
      const [previewPreset, setPreviewPreset] = useState('fast')
      const [form, setForm] = useState(null)
      const [busy, setBusy] = useState(false)
      const sending = useRef(false)
      const trigger = useRef(null)
      const titleId = useRef(null)
      if (!titleId.current) titleId.current = 'fg-workspace-rules-' + (++dialogSeq)
      useEffect(() => {
        let alive = true
        if (missing) { setLoading(false); return undefined }
        setLoading(true)
        postJson('/hub/rules', { workspaceId })
          .then((data) => { if (alive) { setRules(data.rules); setError(null) } })
          .catch((err) => { if (alive) setError(err?.message ?? String(err)) })
          .finally(() => { if (alive) setLoading(false) })
        return () => { alive = false }
      }, [workspaceId, missing, revision])
      const stages = workspaceStages(rules)
      const close = () => {
        if (sending.current) return
        setDraft(null); setForm(null); setError(null)
        trigger.current?.focus?.()
      }
      const open = (event) => {
        trigger.current = event?.currentTarget
        setDraft(Object.fromEntries(RULE_STAGES.map(({ id }) => [id, stages[id].configured
          ? { ids: stages[id].selection === null ? null : [...stages[id].selection], custom: copyEntries(stages[id].custom), edits: copyEntries(stages[id].edits) }
          : null])))
        setGroup('S1'); setPreviewPreset('fast'); setForm(null); setError(null)
      }
      const cfg = draft?.[group] || { ids: null, custom: [], edits: [] }
      const builtin = stages[group].builtin
      const selected = cfg.ids === null ? stages[group].defaults[previewPreset] || [] : cfg.ids
      const catalog = builtin.map((entry) => cfg.edits.find((edit) => edit.id === entry.id) || entry).concat(cfg.custom)
      const update = (patch) => setDraft((value) => ({ ...value, [group]: { ...cfg, ...patch } }))
      const addRule = () => {
        if (!form?.name.trim()) return
        const id = form.id || 'workspace-' + (globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2))
        const rule = { id, name: form.name.trim(), points: form.points.split('\n').map((point) => point.trim()).filter(Boolean) }
        const field = builtin.some((entry) => entry.id === id) ? 'edits' : 'custom'
        update({ [field]: cfg[field].filter((entry) => entry.id !== id).concat([rule]), ids: form.id ? cfg.ids : [...selected, id] })
        setForm(null)
      }
      const save = async () => {
        if (sending.current || !draft || form) return
        sending.current = true
        setError(null)
        try {
          await runBusy(setBusy, async () => {
            const data = await postJson('/hub/rules', { workspaceId, stages: draft })
            setRules(data.rules); setDraft(null); setForm(null)
            onSaved?.(); trigger.current?.focus?.()
          })
        } catch (err) { setError(err?.message ?? String(err)) }
        finally { sending.current = false }
      }
      return h('section', { className: 'fg-hub-section fg-workspace-card fg-workspace-rules', 'aria-label': '工作区规则' },
        h('div', { className: 'fg-section-head' },
          h('div', null, h('h2', null, h(Icon, { name: 'settings' }), '工作区规则'), h('div', { className: 'fg-tiny' }, missing ? '目录不可用' : loading ? '正在读取…' : rules ? '新流程启动时继承。已有流程保留已采用的规则。' : '规则读取失败')),
          h(Btn, { disabled: missing || loading || !rules, onClick: open }, '编辑规则')),
        rules ? h('div', { className: 'fg-stage-rule-summary' }, RULE_STAGES.map(({ id, label }) => {
          const stage = stages[id]
          const fast = stage.defaults.fast.length, strict = stage.defaults.strict.length
          const count = stage.selection === null ? '随档位 · ' + (fast === strict ? fast + ' 条' : '快速 ' + fast + ' / 严格 ' + strict + ' 条') : stage.ids.length + ' 条'
          return h('div', { className: 'fg-section-head', key: id }, h('span', null, id + ' · ' + label),
            h('span', { className: 'fg-tiny' }, (stage.configured ? '工作区默认' : '内置默认') + ' · ' + count))
        })) : null,
        error && !draft ? h('div', { className: 'fg-err', role: 'alert' }, error) : null,
        draft ? h(Modal, { labelledBy: titleId.current, onClose: close },
          h('div', { className: 'fg-modal-head' },
            h('div', { className: 'fg-modal-heading' }, h('h2', { id: titleId.current, className: 'fg-card-title' }, '工作区规则'),
              h('div', { className: 'fg-tiny' }, '四阶段改动统一保存，取消会丢弃全部未保存改动。')),
            h(Btn, { disabled: busy, onClick: close, title: '关闭工作区规则' }, '关闭')),
          h('div', { className: 'fg-modal-body' },
            h('nav', { className: 'fg-modal-nav', 'aria-label': '工作区规则分组' }, RULE_STAGES.map(({ id, label }) => h('button', {
              key: id, type: 'button', className: 'fg-modal-tab' + (group === id ? ' on' : ''), 'aria-current': group === id ? 'true' : undefined,
              disabled: busy || Boolean(form), onClick: () => setGroup(id),
            }, id + ' · ' + label))),
            h('div', { className: 'fg-modal-pane fg-workspace-rule-body' },
              error ? h('div', { className: 'fg-err', role: 'alert' }, error) : null,
              h('div', { className: 'fg-section-head' }, h('h3', null, group + ' · ' + stages[group].label),
                h('label', { className: 'fg-rule-preset' }, '预览档位 ', h('select', { className: 'fg-input', value: previewPreset, disabled: busy || Boolean(form), onChange: (event) => setPreviewPreset(event.target.value) },
                  h('option', { value: 'fast' }, '快速'), h('option', { value: 'strict' }, '严格')))),
              h('div', { className: 'fg-tiny' }, draft[group] === null ? '内置默认 · 按执行档位启用。' : cfg.ids === null ? '工作区内容自定义 · 启用项跟随执行档位。' : '工作区默认 · 已固定本阶段启用项。'),
              h('div', { className: 'fg-section-head' }, h('span', { className: 'fg-sec-title' }, '已启用 ' + selected.length + ' / ' + catalog.length),
                h(Btn, { disabled: busy || Boolean(form), onClick: () => setForm({ name: '', points: '' }) }, h(Icon, { name: 'plus' }), '添加规则')),
              form ? h('div', { className: 'fg-list fg-form fg-modal-form' },
                h('label', { className: 'fg-field' }, h('span', { className: 'fg-sec-title' }, '规则名称 ', h('span', { className: 'fg-required', 'aria-hidden': true }, '*')),
                  h('input', { className: 'fg-input', required: true, disabled: busy, placeholder: '规则名称', value: form.name, onChange: (event) => setForm({ ...form, name: event.target.value }) })),
                h('label', { className: 'fg-field' }, h('span', { className: 'fg-sec-title' }, '检查要点'),
                  h('textarea', { className: 'fg-textarea', disabled: busy, placeholder: '检查要点，每行一条', value: form.points, onChange: (event) => setForm({ ...form, points: event.target.value }) })),
                h('div', { className: 'fg-row' }, h(Btn, { disabled: busy || !form.name.trim(), onClick: addRule }, form.id ? '更新规则' : '加入列表'),
                  h(Btn, { disabled: busy, onClick: () => setForm(null) }, '取消编辑'))) : null,
              h('div', { className: 'fg-modal-list' }, catalog.map((rule) => {
                const original = builtin.find((entry) => entry.id === rule.id)
                const edited = cfg.edits.some((entry) => entry.id === rule.id)
                return h('div', { className: 'fg-workspace-rule-item', key: rule.id },
                  h('div', { className: 'fg-workspace-rule-row' },
                    h('label', { className: 'fg-check' }, h('input', { type: 'checkbox', disabled: busy || Boolean(form), checked: selected.includes(rule.id),
                      onChange: (event) => update({ ids: event.target.checked ? [...selected, rule.id] : selected.filter((id) => id !== rule.id) }) }),
                      h('span', null, h('div', null, rule.name), h(Badge, { tone: edited ? 'info' : undefined }, original ? edited ? '已自定义内置' : '内置' : '新增自定义'),
                        rule.points?.length ? h('div', { className: 'fg-tiny' }, rule.points.join(' · ')) : null)),
                    h('div', { className: 'fg-row' },
                      h(Btn, { tone: 'quiet', disabled: busy || Boolean(form), 'aria-label': '编辑规则：' + rule.name, onClick: () => setForm({ ...rule, points: rule.points.join('\n') }) }, '编辑'),
                      original ? edited ? h(Btn, { tone: 'quiet', disabled: busy || Boolean(form), 'aria-label': '恢复内置规则：' + rule.name,
                        onClick: () => update({ edits: cfg.edits.filter((entry) => entry.id !== rule.id) }) }, '恢复内置') : null
                      : h(Btn, { tone: 'quiet', disabled: busy || Boolean(form), 'aria-label': '移除规则：' + rule.name,
                        onClick: () => update({ ids: selected.filter((id) => id !== rule.id), custom: cfg.custom.filter((entry) => entry.id !== rule.id) }) }, '移除'))),
                  original ? h('details', { className: 'fg-disclosure fg-rule-original' }, h('summary', null, '查看内置原文'),
                    h('div', { className: 'fg-disclosure-body' }, original.name !== rule.name ? h('strong', null, original.name) : null,
                      h('ul', null, original.points.map((point, index) => h('li', { key: index }, point))))) : null)
              })))),
          h('div', { className: 'fg-workspace-rule-footer' },
            h('div', { className: 'fg-row' }, h(Btn, { disabled: busy || Boolean(form), onClick: () => setDraft((value) => ({ ...value, [group]: null })) }, '恢复本阶段内置默认'),
              h(Btn, { disabled: busy || Boolean(form) || cfg.ids === null, onClick: () => update({ ids: null }) }, '启用项跟随档位')),
            h('div', { className: 'fg-row' }, h(Btn, { disabled: busy, onClick: close }, '取消'),
              h(Btn, { tone: 'primary', disabled: busy || Boolean(form), onClick: () => { void save() } }, busy ? '保存中…' : '保存规则')))) : null)
    }

    // 工作台的页面记忆：切到别的会话再点进来，要回到上次停留的页面而不是首页。
    // 只存界面偏好（哪个工作区、哪条流程、第几页），不跟着流程快照走；存储不可用时静默失效。
    const HUB_MEMORY_KEY = 'dsh-flowgate.hub.memory.v1'

    function hubMemoryStore() {
      try {
        const store = globalThis.localStorage ?? globalThis.window?.localStorage
        return store && typeof store.getItem === 'function' && typeof store.setItem === 'function' ? store : null
      } catch {
        // 隐私模式或被策略禁用时访问 localStorage 会抛：当作没有记忆，不影响工作台。
        return null
      }
    }

    function readHubMemory() {
      const store = hubMemoryStore()
      if (!store) return null
      try {
        const raw = store.getItem(HUB_MEMORY_KEY)
        if (!raw) return null
        const value = JSON.parse(raw)
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null
        return {
          workspace: typeof value.workspace === 'string' && value.workspace ? value.workspace : null,
          sessionId: typeof value.sessionId === 'string' && value.sessionId ? value.sessionId : null,
          page: Number.isSafeInteger(value.page) && value.page > 0 ? value.page : 1,
        }
      } catch {
        // 存的是坏数据或被手改过的内容：当作没有记忆，下一次写回会覆盖掉。
        return null
      }
    }

    function writeHubMemory(next) {
      const store = hubMemoryStore()
      if (!store) return
      try {
        store.setItem(HUB_MEMORY_KEY, JSON.stringify(next))
      } catch {
        // 配额满或被禁用：记忆失效不影响工作台本身。
      }
    }

    function HubPanel(props) {
      const useHubWorkspaces = props?.useHubWorkspaces
      // selector 返回整个快照：引用稳定，避免每次渲染都换一个新数组。
      const snapshot = useHubWorkspaces ? useHubWorkspaces((value) => value) : null
      const hostWorkspaces = Array.isArray(snapshot?.items) ? snapshot.items : []
      const hubActions = props?.hubActions || null

      const [members, setMembers] = useState([])
      const [registryRevision, setRegistryRevision] = useState(null)
      const [registryError, setRegistryError] = useState(null)
      const [loading, setLoading] = useState(true)
      const [error, setError] = useState(null)
      const [notice, setNotice] = useState(null)
      const [tick, setTick] = useState(0)
      const [picking, setPicking] = useState(false)
      const [adding, setAdding] = useState(false)
      const [busyPath, setBusyPath] = useState(null)
      // 只在挂载时读一次记忆：之后一律以组件状态为准，别的窗口改写时不会来回跳。
      const [memory] = useState(() => readHubMemory())
      // 页面记忆和导航绑定登记 ID。
      const [selected, setSelected] = useState(() => memory?.workspace ?? null)
      const [opened, setOpened] = useState(null)
      const [page, setPage] = useState({ workspaceId: memory?.workspace ?? null, number: memory?.page ?? 1 })
      // 详情要等流程数据到位才能重建：先记住待恢复的 sessionId，命中或放弃后置空。
      const pendingDetail = useRef(memory?.sessionId ?? null)
      const [pageData, setPageData] = useState(null)
      // 读盘刷新会暂时卸载启动表单；按目录保留未提交草稿，成功启动后再清空。
      const [startDrafts, setStartDrafts] = useState({})
      const [flowLoading, setFlowLoading] = useState(false)
      const [flowError, setFlowError] = useState(null)
      // 待确认删除的流程与删除中的忙碌态：确认框打开时不能用别处的「关闭」把它悄悄收掉。
      const [deleting, setDeleting] = useState(null)
      const [deletingBusy, setDeletingBusy] = useState(false)
      const pageNumber = page.workspaceId === selected ? page.number : 1
      const selectedMember = members.find((item) => item.id === selected)
      const missingSelected = selectedMember?.missing === true

      useEffect(() => {
        let alive = true
        if (!selected || missingSelected) {
          setFlowLoading(false)
          return undefined
        }
        setFlowLoading(true)
        setFlowError(null)
        postJson('/hub/flows', { workspaceId: selected, page: pageNumber, pageSize: 10 })
          .then((data) => {
            if (!Object.prototype.hasOwnProperty.call(data || {}, 'currentFlow')) {
              throw new Error('流程数据不完整，请更新并重启宿主后重试')
            }
            if (alive) setPageData({ ...data, workspaceId: selected, requested: pageNumber })
          })
          .catch((err) => { if (alive) setFlowError(err?.message ?? String(err)) })
          .finally(() => { if (alive) setFlowLoading(false) })
        return () => { alive = false }
      }, [selected, pageNumber, tick, missingSelected, Boolean(selectedMember)])

      useEffect(() => {
        let alive = true
        setLoading(true)
        pullMembers()
          .then((value) => {
            if (!alive) return
            setMembers(value.members)
            setRegistryRevision(value.revision)
            setRegistryError(null)
          })
          .catch((err) => {
            if (!alive) return
            setRegistryRevision(null)
            setRegistryError(err?.message ?? String(err))
          })
          .finally(() => { if (alive) setLoading(false) })
        return () => { alive = false }
      }, [tick])

      // 记忆里的工作区可能已经被移除或不在名单里：回退到首页，别一进来就是「目录不可用」。
      useEffect(() => {
        if (loading || !selected) return
        if (members.some((item) => item.id === selected)) return
        setSelected(null)
        setOpened(null)
      }, [loading, members, selected])

      // 记忆里的详情：等这个工作区的流程数据到位后按 sessionId 找回来。
      // 找不到（流程被删或不在当前页）就停在列表页，不报错也不清空工作区。
      useEffect(() => {
        const pending = pendingDetail.current
        if (!pending) return
        if (!selected || missingSelected) {
          pendingDetail.current = null
          return
        }
        if (!pageData || pageData.workspaceId !== selected) return
        pendingDetail.current = null
        const pool = [pageData.currentFlow].concat(Array.isArray(pageData.flows) ? pageData.flows : []).filter(Boolean)
        const hit = pool.find((flow) => flow.sessionId === pending)
        if (hit) setOpened({ ...hit, workspace: selected })
      }, [pageData, selected, missingSelected])

      // 停留页面一变就记一次；详情还在等数据时先不写，否则会把要恢复的 sessionId 冲掉。
      useEffect(() => {
        if (pendingDetail.current && selected && !opened) return
        writeHubMemory({
          workspace: selected || null,
          sessionId: opened?.sessionId || null,
          page: selected && page.workspaceId === selected ? page.number : 1,
        })
      }, [selected, opened, page])

      /** 添加一个目录：先确保它是宿主的工作区，再登记进名单。 */
      const add = async (path, ensureWorkspace) => {
        if (!path || busyPath || !registryRevision) return
        setBusyPath(path)
        setError(null)
        setNotice(null)
        try {
          if (ensureWorkspace) {
            if (!hubActions) throw new Error('宿主没有工作区服务，无法登记这个目录')
            await hubActions.createWorkspace(path)
          }
          const data = await addMember(path, registryRevision)
          const member = data?.member
          if (!member?.id) throw new Error('宿主未返回工作区登记 ID')
          setRegistryRevision(data.revision)
          setMembers((prev) => prev.filter((item) => item.id !== member.id).concat([member]))
          const imported = data?.imported || {}
          const flows = Number(imported.flows ?? (member ? member.flowCount : 0)) || 0
          const rules = Number(imported.rules ?? 0) || 0
          const custom = Number(imported.customRules ?? 0) || 0
          setAdding(false)
          setSelected(member.id)
          setPage({ workspaceId: member.id, number: 1 })
          setOpened(null)
          // 「顺手导入」要说得出来：加了几条任务、几条规则。
          setNotice(data.created === false ? '该目录已登记，已打开现有工作区。' : '已添加：导入 ' + flows + ' 条任务、' + rules + ' 条规则' + (custom > 0 ? '（含自定义 ' + custom + ' 条）' : ''))
        } catch (err) {
          if (err?.code === 'hub-registry-conflict') setTick((value) => value + 1)
          setError(err?.message ?? String(err))
        } finally {
          setBusyPath(null)
        }
      }

      /** 调宿主的目录选择器；选中的目录即使还不是工作区也会被登记。 */
      const pick = async () => {
        if (picking || !hubActions) return
        setPicking(true)
        setError(null)
        try {
          const path = await hubActions.pickDirectory()
          if (!path) return
          await add(path, true)
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setPicking(false)
        }
      }

      /** 只从名单里拿掉；目录里的库与 config.json 一个字节都不动。 */
      const remove = async (workspaceId) => {
        if (busyPath || !registryRevision) return
        setBusyPath(workspaceId)
        setError(null)
        setNotice(null)
        try {
          const data = await removeMember(workspaceId, registryRevision)
          setRegistryRevision(data.revision)
          setMembers((prev) => prev.filter((item) => item.id !== workspaceId))
          setSelected(null)
          setOpened(null)
        } catch (err) {
          if (err?.code === 'hub-registry-conflict') setTick((value) => value + 1)
          setError(err?.message ?? String(err))
        } finally {
          setBusyPath(null)
        }
      }

      const errorLine = registryError
        ? h('div', { className: 'fg-err', role: 'alert' }, registryError,
          h(Btn, { disabled: loading, onClick: () => setTick((value) => value + 1) }, '重试读取名单'))
        : error ? h('div', { className: 'fg-err', role: 'alert' }, error) : null

      if (!selected) {
        const known = new Set(members.map((item) => item.path))
        const candidates = hostWorkspaces.filter((item) => item.path && !known.has(item.path))
        return h('div', HUB_ROOT_PROPS,
          h('header', { className: 'fg-head' },
            h('span', { className: 'fg-brand-mark' }, h(Icon, { name: 'workbench' })),
            h('div', { className: 'fg-heading' },
              h('div', { className: 'fg-tiny' }, '流程工作台'),
              h('h1', null, '工作区'),
              h('p', { className: 'fg-muted' },
                members.length > 0
                  ? members.length + ' 个工作区'
                  : '添加工作区，开始管理开发流程。'))),
          h('div', { className: 'fg-main' },
            h('div', { className: 'fg-content' },
              h('section', { className: 'fg-hub-section fg-hub-home', 'aria-label': '工作区列表' },
                h('div', { className: 'fg-hub-pick' },
                  h('div', { className: 'fg-hub-pick-row' },
                    h(Btn, { tone: 'primary', icon: 'plus', disabled: Boolean(busyPath) || picking || !hubActions || !registryRevision, onClick: () => { void pick() } },
                      picking ? '正在打开…' : '添加目录…'),
                    h(Btn, { tone: 'quiet', expanded: adding, disabled: Boolean(busyPath), onClick: () => setAdding((value) => !value) },
                      adding ? '收起列表' : '添加工作区')),
                  !hubActions ? h('div', { className: 'fg-tiny' }, '目录选择暂不可用，请添加已有工作区。') : null,
                  adding
                    ? h('div', { className: 'fg-hub-ws' },
                      candidates.length === 0
                        ? h('div', { className: 'fg-muted fg-empty' }, '没有可添加的工作区')
                        : candidates.map((item) => h(HubWorkspaceTab, {
                          key: item.workspaceId || item.path,
                          name: item.title || item.path,
                          path: item.path,
                          hint: busyPath === item.path ? '正在添加…' : '添加',
                          onClick: () => { void add(item.path, false) },
                        })))
                    : null,
                  errorLine),
                members.length > 0 ? h('h2', null, '已添加的工作区') : null,
                loading && members.length === 0
                  ? h('div', { className: 'fg-muted fg-empty', role: 'status' }, '正在读取…')
                  : members.length === 0
                    ? registryError ? null : h('div', { className: 'fg-muted fg-empty' },
                      '添加第一个工作区，集中查看需求、进度与待办。')
                    : h('div', { className: 'fg-hub-ws' }, members.map((item) => h(HubWorkspaceTab, {
                      key: item.id,
                      name: item.name || item.path,
                      path: item.path,
                      hint: item.missing
                        ? '登记目录不可用'
                        : (item.waitingCount > 0
                          ? item.flowCount + ' 条 · ' + item.waitingCount + ' 条待确认'
                          : item.flowCount + ' 条任务'),
                      onClick: () => { setSelected(item.id); setPage({ workspaceId: item.id, number: 1 }); setOpened(null); setNotice(null); setError(null) },
                    })))))))
      }

      const member = selectedMember || null
      const workspaceData = pageData?.workspaceId === selected ? pageData : null
      const currentPage = workspaceData?.requested === pageNumber ? workspaceData : null
      const currentFlow = workspaceData?.currentFlow?.snapshotKind ? null : workspaceData?.currentFlow || null
      const flows = currentPage?.flows || []
      const total = currentPage?.total ?? member?.flowCount ?? 0
      const pageCount = currentPage?.totalPages || 1
      const displayedPage = currentPage?.page || 1
      const changePage = (number) => { setOpened(null); setPage({ workspaceId: selected, number }) }
      // 删除一条已结束的流程。宿主把它的审计流水与凭据历史一起删掉，目录级凭据不动。
      // 删掉的是本页最后一条时回退一页：否则会停在一个空页上，看起来像整片记录都没了。
      const forget = async (flow) => {
        if (!flow || deletingBusy) return
        setDeletingBusy(true)
        setError(null)
        setNotice(null)
        try {
          await postJson('/hub/flow/delete', { workspaceId: flow.workspace ?? selected, flowId: flow.id })
          setDeleting(null)
          setOpened((current) => (current?.id === flow.id ? null : current))
          setNotice('已删除「' + (flow.title || '未命名需求') + '」，它的审计流水已一并删除。')
          if (flows.length <= 1 && displayedPage > 1) setPage({ workspaceId: selected, number: displayedPage - 1 })
          else setTick((value) => value + 1)
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setDeletingBusy(false)
        }
      }
      const name = member ? (member.name || member.path) : '工作区'

      const header = h('header', { className: 'fg-head' },
        h('span', { className: 'fg-brand-mark' }, h(Icon, { name: 'folder' })),
        h('div', { className: 'fg-heading' },
          h('div', { className: 'fg-tiny' }, member?.path),
          h('h1', null, name),
          h('p', { className: 'fg-muted' },
            member && member.missing
              ? '目录不可用，可从列表移除。'
              : !member && loading
                ? '正在读取…'
                : member && member.activeCount > 0
                  ? '进行中 ' + member.activeCount + ' 条' + (member.waitingCount > 0 ? '，其中 ' + member.waitingCount + ' 条在等你确认' : '')
                  : '暂无进行中的流程')),
        h('div', { className: 'fg-toolbar' },
          h(Btn, { tone: 'quiet', icon: 'back', onClick: () => { setSelected(null); setOpened(null); setError(null); setNotice(null) } }, '工作区列表'),
          h(Btn, { tone: 'quiet', disabled: loading || flowLoading, title: '重新读盘', onClick: () => setTick((value) => value + 1) },
            h(Icon, { name: 'refresh' }), '刷新'),
          h(Btn, { tone: 'quiet', disabled: Boolean(busyPath) || !registryRevision, onClick: () => { void remove(selected) } }, '移除')))

      const body = []
      if (notice) {
        body.push(h('div', { key: 'notice', className: 'fg-tiny fg-hub-notice', role: 'status' }, notice))
      }
      if (errorLine) body.push(h('div', { key: 'error' }, errorLine))
      const history = h('details', { key: 'history-' + selected, className: 'fg-workspace-card fg-flow-history', open: false },
        h('summary', { className: 'fg-section-head' },
          h('h2', null, h(Icon, { name: 'history' }), '流程记录'), h(Badge, null, total + ' 条')),
        member?.missing
          ? h('div', { className: 'fg-muted fg-empty' }, '目录不可用')
          : flowError
            ? h('div', { className: 'fg-err', role: 'alert' }, flowError,
                h(Btn, { onClick: () => setTick((value) => value + 1) }, '重试'))
            : flowLoading || !currentPage
              ? h('div', { className: 'fg-muted fg-empty', role: 'status' }, '正在读取…')
              : flows.length === 0
                ? h('div', { className: 'fg-muted fg-empty' }, '暂无流程记录')
                : h('div', { className: 'fg-flow-list' }, flows.map((flow) => h(HubFlowRow, {
                    key: flow.id,
                    flow,
                    onClick: () => setOpened(opened && opened.id === flow.id ? null : { ...flow, workspace: selected, history: true }),
                    onDelete: () => setDeleting({ ...flow, workspace: selected }),
                  }))),
        total > 0 && !member?.missing ? h('nav', { className: 'fg-pagination', 'aria-label': '流程记录分页' },
          h('span', { className: 'fg-tiny', role: 'status', 'aria-live': 'polite' }, '第 ' + displayedPage + ' / ' + pageCount + ' 页 · 每页 10 条'),
          h('div', { className: 'fg-row' },
            h(Btn, { disabled: flowLoading || !currentPage || displayedPage <= 1, onClick: () => changePage(displayedPage - 1) }, '上一页'),
            h(Btn, { disabled: flowLoading || !currentPage || displayedPage >= pageCount, onClick: () => changePage(displayedPage + 1) }, '下一页'))) : null)

      const start = h('section', { key: 'start-' + selected, className: 'fg-hub-section fg-workspace-card fg-start-section', 'aria-label': '开始新流程' },
        h('div', { className: 'fg-section-head' }, h('h2', null, h(Icon, { name: 'spark' }), '开始新流程')),
        h('p', { className: 'fg-muted' }, '写下这次要完成的需求，从需求分析开始。'),
        h(StartPanel, {
          workspaceId: selected,
          presets: null,
          compact: true,
          draft: startDrafts[selected],
          onDraftChange: (draft) => setStartDrafts((prev) => ({ ...prev, [selected]: draft })),
          resolveSession: member && !member.missing && hubActions?.sessionForWorkspace
            ? () => hubActions.sessionForWorkspace(member.path)
            : null,
          onStarted: () => {
            setNotice('流程已启动')
            setStartDrafts((prev) => {
              const next = { ...prev }
              delete next[selected]
              return next
            })
            setPageData(null)
            setOpened(null)
            setPage({ workspaceId: selected, number: 1 })
            setTick((value) => value + 1)
          },
        }))
      let primary
      if (member?.missing || (!member && !loading)) {
        primary = h('div', { className: 'fg-workspace-card fg-muted', role: 'status' }, member?.directoryMessage || '登记目录不可用。可移除记录后重新登记。')
      } else if (flowError) {
        primary = h('div', { className: 'fg-workspace-card fg-err', role: 'alert' }, flowError,
          h(Btn, { onClick: () => setTick((value) => value + 1) }, '重试'))
      } else if (currentFlow) {
        primary = h('section', { className: 'fg-hub-section fg-workspace-card fg-current-flow', 'aria-label': '当前流程' },
          h('div', { className: 'fg-section-head' },
            h('h2', null, h(Icon, { name: 'bolt' }), '当前流程'),
            h(Badge, { tone: currentFlow.waiting ? 'warn' : 'info' }, currentFlow.waiting ? '等你确认' : '进行中')),
          h('h3', null, currentFlow.title || '未命名需求'),
          h('div', { className: 'fg-tiny' }, currentFlow.stage + ' · ' + currentFlow.stageLabel),
          h(RequirementSummary, { brief: currentFlow.brief }),
          h('div', { className: 'fg-row' }, h(Btn, {
            tone: 'primary', icon: 'arrow',
            onClick: () => setOpened({ ...currentFlow, workspace: selected }),
          }, '继续流程')))
      } else if (flowLoading || !workspaceData || !member) {
        primary = h('div', { className: 'fg-workspace-card fg-muted', role: 'status' }, '正在读取当前流程…')
      } else {
        primary = start
      }
      body.push(h('div', { key: 'overview', className: 'fg-workspace-overview' },
        h('div', { className: 'fg-workspace-primary' }, primary),
        h('aside', { className: 'fg-workspace-tools', 'aria-label': '工作区配置' },
          h(WorkspaceRulesCard, { key: selected, workspaceId: selected, missing: member?.missing, revision: tick, onSaved: () => { setNotice('工作区规则已保存'); setTick((value) => value + 1) } }))))

      if (opened?.workspace === selected && !member?.missing) {
        // 详情里直接放完整工作台：门禁确认、改规则、看文档与评审结果都在这里做，
        // 会话里不再有单独的「本次流程」入口，所以这里必须能做完一件事。
        body.push(h('section', { key: 'detail', className: 'fg-hub-section' },
          h('div', { className: 'fg-section-head' },
            h('h2', null, h(Icon, { name: 'workbench' }), '流程详情'),
            h('div', { className: 'fg-row' },
            h(Btn, {
              tone: 'quiet',
              disabled: !hubActions,
              title: '在会话里打开这条流程（需要和 Agent 对话时用）',
              onClick: () => {
                if (!hubActions) return
                try {
                  hubActions.openSession(opened.sessionId)
                } catch (err) {
                  setError(err?.message ?? String(err))
                }
              },
            }, '打开会话'),
            h(Btn, { tone: 'quiet', onClick: () => setOpened(null) }, '收起'))),
          h(FlowDetail, { sessionId: opened.sessionId, flowId: opened.id, workspaceId: selected, history: opened.history === true, allowStart: false })))
      }
      body.push(history)

      return h('div', HUB_ROOT_PROPS,
        header,
        deleting ? h(HubFlowDeleteDialog, {
          flow: deleting,
          busy: deletingBusy,
          onCancel: () => { if (!deletingBusy) setDeleting(null) },
          onConfirm: () => { void forget(deleting) },
        }) : null,
        h('div', { className: 'fg-main' },
          h('div', { className: 'fg-content' }, body)))
    }

    /** 侧栏图标：和宿主 panellist 其它条目一样只画字形，按钮外壳由侧栏提供。 */
    function HubPanelIcon(props) {
      const size = Number(props?.size) || 20
      return h(Icon, { name: 'workbench', size })
    }



    // -----------------------------------------------------------------------
    // 插件入口
    // -----------------------------------------------------------------------

    /** 侧栏条目 id 与 main 的 key 必须同名：点条目就是打开这个 key 的面板。 */
    const PANEL_ID = 'flowgate-hub'

    /**
     * 宿主服务软取。用 ctx.get 而不是写进 exports.inject：
     * 宿主没装 ui-workspace 时面板必须照常能用，
     * 只是退化成「只能从已有工作区里挑」。
     * 每次现取（不缓存）——本插件可能先于 ui-workspace 激活。
     */
    function service(ctx, name) {
      if (typeof ctx.get === 'function') return ctx.get(name)
      return ctx[name]
    }

    function apply(ctx) {
      ensureStyles()
      // 面板能做的三件宿主动作：挑目录、把目录登记成工作区、跳到某个会话。
      // 全部包成普通函数交给面板，面板自己不碰服务查找。
      const hubActions = {
        // 取消返回 null，调用方据此什么都不做。
        pickDirectory: () => {
          const ui = service(ctx, 'uiWorkspace')
          return ui?.pickDirectory ? ui.pickDirectory() : Promise.resolve(null)
        },
        // 宿主的工作区 create 是幂等的：目录已经是工作区就原样返回，不会重复登记。
        createWorkspace: (path) => {
          const workspaces = service(ctx, 'workspaces')
          if (!workspaces?.create) return Promise.reject(new Error('宿主没有工作区服务，无法登记这个目录'))
          return workspaces.create({ path })
        },
        openSession: (sessionId) => {
          const ui = service(ctx, 'uiWorkspace')
          if (!ui?.openSession) throw new Error('宿主没有会话导航服务，请从左侧栏进入那个会话')
          ui.openSession(sessionId)
        },
        // 面板没有会话，开流程时要先落到一个会话上：连着这个工作区的那个（没有就新建一个 blank）。
        // 会话本身不弹出切换，用户留在面板里继续看流程。
        sessionForWorkspace: async (path) => {
          const ui = service(ctx, 'uiWorkspace')
          if (!ui?.connectWorkspace) throw new Error('宿主没有会话服务，没法在这里启动流程')
          const workspaces = service(ctx, 'workspaces')
          let workspaceId
          try {
            const snapshot = workspaces?.list?.getSnapshot?.()
            const hit = (snapshot?.items || []).find((item) => item.path === path)
            workspaceId = hit?.workspaceId
          } catch (err) {
            workspaceId = undefined
          }
          if (!workspaceId) throw new Error('这个目录还不是宿主的工作区，先从工作区列表里重新添加一次')
          return await ui.connectWorkspace(workspaceId)
        },
      }
      // inject factory 是惰性的：挂载时才跑，那时 ui-workspace 已经激活。
      // 拿到 list 就缓存一份，免得每次渲染都换一个 hooks 对象。
      let hooks = null
      const faceOf = () => {
        if (!hooks) {
          const workspaces = service(ctx, 'workspaces')
          if (workspaces?.list) hooks = { hubWorkspaces: workspaces.list }
        }
        return { hooks: hooks || {}, hubActions }
      }
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 20,
        label: () => '流程工作台',
      }, HubPanelIcon));
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        inject: faceOf,
      }, HubPanel));
      // 会话输入框卡片上方的阶段提示与快捷入口。与任务条(0)、目标条(10)、排队消息(20)
      // 同一个座位，order 30 让提示排在这些条目之后、最靠近输入框。
      ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
        name: 'conversation.input.dock',
        id: PANEL_ID + '-stage-hint',
        order: 30,
      }, StageHint));
    }

    exports.name = 'dsh-flowgate'
    exports.inject = ['slots']
    exports.apply = apply
    // 面板里的流程详情是被 HubPanel 当普通组件内嵌的，没有独立插槽可供外部取用；
    // 一并导出来，单测才能直接渲染它（面板入口要点两次才到得了）。
    // Modal 同理：它是闭包里的局部组件，`<dialog>` 那条路（showModal / cancel）
    // 在 react-test-renderer 的替身里根本走不到，只能拿真 DOM 测。
    exports.components = { FlowDetail, Modal }
    // 单测按生产值设定时钟，而不是在用例里硬写一个魔法毫秒数。
    exports.constants = {
      prepareTimeoutMs: PREPARE_TIMEOUT_MS,
      pollMs: POLL_MS,
      pollTimeoutMs: POLL_TIMEOUT_MS,
      actionTimeoutMs: ACTION_TIMEOUT_MS,
      postTimeoutMs: POST_TIMEOUT_MS,
      flowTimeoutMs: FLOW_TIMEOUT_MS,
      sessionResolveTimeoutMs: SESSION_RESOLVE_TIMEOUT_MS,
      backoffMs: BACKOFF_MS,
      sessionRetireMs: SESSION_RETIRE_MS,
      maxCachedSessions: MAX_CACHED_SESSIONS,
    }
    return module.exports
}
/* flowgate-factory:end */
window.__ModuleLoader__.load({ id: 'dsh-flowgate', factory: flowgateFactory })
