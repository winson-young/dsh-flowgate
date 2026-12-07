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

## T1 没有真实 DOM 下的组件测试

**现在有什么。** 组件测试跑在 `react-test-renderer` 上，`document` 是手写的桩：
`TestRenderer.create(h(stageHint, …), { createNodeMock: mock })` 里的 `mock` 自己实现
`focus()`、`open`、`showModal()`、`querySelectorAll()`（[test/client.test.mjs](../test/client.test.mjs#L900)）。
断言的是「焦点落在哪个节点」「`showModal` 被调了几次」，不是「弹窗真的开在浏览器顶层」。

**缺什么。** 仓库里没有 jsdom、happy-dom、playwright。而真实 DOM 的差异恰好是这类组件最容易出错的地方：
`showModal()` 在非 `<dialog>` 元素上抛错、`<dialog>` 自带的焦点陷阱、`:modal` 伪类、
打开时的滚动锁定——桩里全都不存在，写错了桩也不会红。

**为什么暂时不补。** 引 playwright 会把测试从 55 秒拉到几分钟，还要维护浏览器下载；
把整套组件测试迁到 jsdom 是一次大改，收益不如先把 T2 与 T4 补上。

**真要补。** 只补 `<dialog>` 那一个组件，用 jsdom（纯 JS、不下载浏览器），
断言 `open` 属性、`close` 事件、以及关闭后焦点回到触发按钮。不要把整套组件测试搬过去。

## T2 流程状态写盘与结项证据归档的失败路径

**现在有什么。** 写盘失败只覆盖了工作区配置的保存：`test/host.test.mjs` 注入
`fs.writeFileSync` 抛 EACCES（覆盖到原子写的 `.draft` 路径，否则「写失败」根本没发生、用例会假绿）
与 `fs.unlinkSync` 抛 EACCES，用例「Hub 保存或清除失败显式返回500且缓存保留原规则」；
另注入 `fs.renameSync` 抛 EACCES，用例「四阶段原子重命名失败显式报错，盘与缓存继续保持旧配置」。

**已经补上的。** `commitStrict` 写盘失败由 `test/host.test.mjs` 的 W2b-0c-2 钉住：
往 `flows` 表挂 `BEFORE INSERT` 触发器抛 ABORT，断言 409 + `storage-failed`、
内存里流程当场停下且文案直说撑不过重启；`storage-busy` 由
`test/n08-persist-cache.test.mjs` 的「锁一直被占」钉住（耗时在 1000–2000ms 之间、
`diskFinished` 仍为 false）。结项证据在 0.3.49 起随流程状态入库，
「结项成功、证据写失败」这个窗口不再存在。`storage-conflict` 在 0.3.49 被误删过
一次（连同 expected 比对），0.3.53 按「比库里的版本号」重新立了起来——
由 `test/snapshot.test.mjs` 与 `test/n08-persist-cache.test.mjs` 各钉一条。

`verifyTerminalEvidence` 的六条拒绝分支也已经在 0.3.49 钉住：
`test/snapshot.test.mjs` 的「结项证据跟着流程行走」把库里那份逐项篡改，
断言版本不符、缺流程标识、不属于这条流程、验收账本缺失、改动摘要缺失、
指纹不匹配各自给出对应理由——读路径上每一句「不行」都被真的走到过。
同一条用例还钉住了「证据随流程行一起删、审计不动」，以及
`flowgate_evidence` 读回时的核验（`test/host.test.mjs`）。

**最后补上的一条。** [lib/write.js](../lib/write.js#L99) 的 `applyBestEffort` 在 0.3.52 补上了注入失败：
`test/n08-persist-cache.test.mjs` 的「带改动的尽力写盘失败：克隆里的改动不能渗进内存，也不留下那条事件」
用触发器让写盘失败，断言 `persistError` 登记了、`finished` / `title` / `stages.S4.status` 全都没变、
失败那次 `emit` 的事件没留下、盘上仍是旧状态，恢复后 `persistError` 清空。
原来几条只测了不传 `mutate` 的写法——那种情况本来就没东西可改，测不到真正的风险：
回调拿到的是克隆，改它不该渗进内存。

T2 至此收口。历史复盘见[验证记录](verification.md)的写盘失败一节。

## 不在本文范围

- **真实桌面端布局取证**：依赖运行中的宿主与调试连接，不属于 `npm test` 能覆盖的范围，
  已经单列成人工流程，见[真实桌面端布局取证](development.md#真实桌面端布局取证)与[验证记录](verification.md)。
- **发布链路**：`scripts/publish.mjs` 的自测与安装核对有自己的入口（`npm run test:install`），
  不在本文重复。

本文与[理念与判据](principles.md)的关系：这些缺口基本都是判据 2 说的
「让某个结论在缺证据时也能显示为通过」的温床——没有测试钉住的行为，改坏了也不会有人知道。
