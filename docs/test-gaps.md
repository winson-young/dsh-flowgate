# 测试缺口

> 回答的问题：哪些行为现在只有人手工跑过一次、或者只在真机上偶然验证过，
> 还没有自动化测试钉住？改动碰到这些地方时，没有任何检查会拦住你。

[验证记录](verification.md) 记的是**验证过什么**，本文记的是**还没钉住什么**。
那边是证据，这边是欠账。补上一条就从这里删一行，并把证据记进验证记录。

## 怎么用

- 判断一条该不该进本文：**「把它删掉之后，有没有任何一个 `npm test` 会变红？」** 答案是否，就该在这里。
- 改到本文点名的模块之前，先读对应的一条，知道自己会走进无人看守的区域。
- 补上测试之后：证据写进[验证记录](verification.md)，然后从本文删掉这一条。本文不记已完成的测试。

## 清单

| 编号 | 缺口 | 现在的替代品 | 风险 |
| --- | --- | --- | --- |
| T1 | 没有真实 DOM 下的组件测试 | `react-test-renderer` 加手写 `createNodeMock` | 中 |
| T2 | 流程状态写盘、结项证据归档写盘的失败路径 | 只有工作区配置的 EACCES 注入 | 高 |
| T3 | 宿主进程重启后的状态恢复 | 只有「放弃后重开一条新流程」 | 高 |
| T4 | Agent 交件与用户点按钮同时发生 | 只有子代理、追问与 Hub 修订的并发 | 中 |
| T5 | `run_code` 里 Node IO 写法被拒 | 只有合法转发与非法语法形态 | 中 |

## T1 没有真实 DOM 下的组件测试

**现在有什么。** 组件测试跑在 `react-test-renderer` 上，`document` 是手写的桩：
`TestRenderer.create(h(stageHint, …), { createNodeMock: mock })` 里的 `mock` 自己实现
`focus()`、`open`、`showModal()`、`querySelectorAll()`（[test/client.test.mjs](../test/client.test.mjs#L900)）。
断言的是「焦点落在哪个节点」「`showModal` 被调了几次」，不是「弹窗真的开在浏览器顶层」。

**缺什么。** 仓库里没有 jsdom、happy-dom、playwright。而真实 DOM 的差异恰好是这类组件最容易出错的地方：
`showModal()` 在非 `<dialog>` 元素上抛错、`<dialog>` 自带的焦点陷阱、`:modal` 伪类、
打开时的滚动锁定——桩里全都不存在，写错了桩也不会红。

**为什么暂时不补。** 引 playwright 会把测试从 55 秒拉到几分钟，还要维护浏览器下载；
把整套组件测试迁到 jsdom 是一次大改，收益不如先把 T2–T4 补上。

**真要补。** 只补 `<dialog>` 那一个组件，用 jsdom（纯 JS、不下载浏览器），
断言 `open` 属性、`close` 事件、以及关闭后焦点回到触发按钮。不要把整套组件测试搬过去。

## T2 流程状态写盘与结项证据归档的失败路径

**现在有什么。** 写盘失败只覆盖了工作区配置的保存：`test/host.test.mjs` 注入
`fs.writeFileSync` 抛 EACCES（覆盖到原子写的 `.draft` 路径，否则「写失败」根本没发生、用例会假绿）
与 `fs.unlinkSync` 抛 EACCES，用例「Hub 保存或清除失败显式返回500且缓存保留原规则」；
另注入 `fs.renameSync` 抛 EACCES，用例「四阶段原子重命名失败显式报错，盘与缓存继续保持旧配置」。

**缺什么。** 流程状态写盘（[lib/write.js](../lib/write.js#L44) 的 `commitFlowChange`、
[lib/write.js](../lib/write.js#L77) 的 `commitStrict`、[lib/write.js](../lib/write.js#L99) 的 `applyBestEffort`）
与结项证据归档（[lib/evidence.js](../lib/evidence.js#L150) 的 `writeTerminalEvidence`）
从来没有被注入过失败。ENOSPC（磁盘满）与 EACCES 在这两处的后果不同：
`commitStrict` 失败要保证「状态没变」，`writeTerminalEvidence` 失败要保证「报告不显示为已归档」。

**为什么重要。** [lib/write.js](../lib/write.js#L41) 的 `STORAGE_CODES` 里留着
`storage-busy` 与 `storage-conflict` 两个码，[:55](../lib/write.js#L55) 的注释写明
「码要留着：调用方靠它分辨「等一下能过」与「必须重新载入」」——但没有任何测试钉住这两个码真的被区分处理。

**真要补。** 在 host.test.mjs 既有的桩上再加一段：对流程状态文件注入 ENOSPC，
断言 `commitStrict` 抛错后内存状态与磁盘状态都还是旧的；再对证据归档注入失败，
断言报告里不出现「已归档」。历史复盘见[验证记录](verification.md)的写盘失败一节。

## T3 宿主进程重启后的状态恢复

**现在有什么。** `test/host.test.mjs` 里名字带 restart 的那段其实是
「放弃后重新启动一条干净的新流程」（用例「放弃后可以重新启动一条干净的新流程」），不是进程重启；
`test/r22-migrate.test.mjs` 测的是数据格式从 v1 升到 v2。

**缺什么。** 真正的重启是「进程退出、模块缓存清空、再从磁盘把流程读回来」。
这条路径上有一个真踩过的坑：0.3.43 发布时磁盘文件已经换成新版，但运行中的进程仍加载旧模块，
`flowgate_status` 继续报旧版的错误，直到完全退出 DSH 才恢复——发布流程本身没有拦住它，
是重启后人工发现的。恢复入口是 [lib/index.js](../lib/index.js#L546) 的 `hydrate(cwd)`，
每个工具调用开头都会调一次（例如 [lib/index.js](../lib/index.js#L2472)）。

**真要补。** 不需要真的起进程：在测试里丢掉 service 实例、重新构造一个，
让它只从磁盘 hydrate，断言流程状态、门禁等待、冻结 scope 都回来。
这能覆盖「进程内缓存与磁盘不一致」这一类问题，成本比端到端重启低得多。

## T4 Agent 交件与用户点按钮同时发生

**现在有什么。** 并发覆盖了子代理与追问：`test/subagents.test.mjs` 的
「异步 result：第一子代理未完成时不提前聚合或启动下一角度」与「并行读取也算读过」；
`test/host.test.mjs` 的 G08 并发追问四条；`test/hub-registry.test.mjs` 的
「Hub 并发修订拒绝覆盖并释放写锁」；`test/client-hub.test.mjs` 里晚到的旧视图不覆盖新状态。

**缺什么。** Agent 交件与用户点按钮同时发生。真实场景：Agent 正在提交 S2 开发摘要，
用户同时点了「通过开发」。两条路径都会写流程状态，谁后写谁赢，
而 `commitFlowChange` 只有一个修订号，没有版本比对。

**真要补。** 在 host.test.mjs 里让两个请求同时进入，断言其中一个拿到明确的拒绝，而不是静默覆盖。
如果现在做不到「拒绝」，那说明这条缺口比预想的大——需要先有版本号才能补测试，
那就先记在这里，不要写一条假绿的用例。

## T5 `run_code` 里 Node IO 写法被拒

**现在有什么。** [lib/guard.js](../lib/guard.js#L1043) 的 `FORWARDING_ONLY` 常量写明
只允许 `await tools.<工具名>(<严格 JSON 对象>)` 或 `Promise.all` 形式。
`test/guard.test.mjs` 的「主流程和只读子代理共用受限转发语法」覆盖 8 条合法/非法形态，
「G66：解析失败时念出位置、那一行原文与改法」覆盖 10 个诊断码
（`newline-in-string`、`single-quote-key`、`unquoted-key`、`template-literal`、
`not-a-forwarding-statement`、`return-not-await`、`args-not-object`、`forwarding-run-code`、
`missing-tools-prefix`、`trailing-code`）。

**缺什么。** 没有任何一条断言 `import('node:fs')`、`require('fs')`、`writeFileSync`、
`child_process` 这类写法被拒。它们现在确实被拒——因为整条语句不是合法的转发形式，
会落到 `not-a-forwarding-statement`——但那是**顺带被拒**，不是**按意图被拒**。
一旦解析器放宽（例如将来支持多语句），它们就会静默放行，而不会有任何测试变红。

**真要补。** 在 `test/guard.test.mjs` 的 checks 表里加几行，把「Node IO 写法必须被拒」
写成显式用例，并在 `FORWARDING_ONLY` 旁边留一句注释指向它们。

## 不在本文范围

- **真实桌面端布局取证**：依赖运行中的宿主与调试连接，不属于 `npm test` 能覆盖的范围，
  已经单列成人工流程，见[真实桌面端布局取证](development.md#真实桌面端布局取证)与[验证记录](verification.md)。
- **发布链路**：`scripts/publish.mjs` 的自测与安装核对有自己的入口（`npm run test:install`），
  不在本文重复。

本文与[理念与判据](principles.md)的关系：这些缺口基本都是判据 2 说的
「让某个结论在缺证据时也能显示为通过」的温床——没有测试钉住的行为，改坏了也不会有人知道。
