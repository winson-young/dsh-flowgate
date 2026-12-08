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

当前为空：没有已知的、`npm test` 覆盖不到的行为。T1 与 T3 已补上，各留一节作指针（本文不记已完成的测试，留指针是为了让改到那两块的人知道那里曾经是无人看守的区域、以及现在的看守范围到哪里为止）。

## T1 没有真实 DOM 下的组件测试

**已补上，留此节作指针。** 0.3.68 用 `happy-dom` + `react-dom/client` 钉住了 `<dialog>` 那条路，
证据在[验证记录](verification.md)的「真实 DOM 下的组件测试」一节，用例在 [test/client-dom.test.mjs](../test/client-dom.test.mjs)。

**原来只有什么。** 组件测试跑在 `react-test-renderer` 上，`document` 是手写的桩：
`TestRenderer.create(h(stageHint, …), { createNodeMock: mock })` 里的 `mock` 自己实现
`focus()`、`open`、`showModal()`、`querySelectorAll()`（[test/client.test.mjs](../test/client.test.mjs#L900)）。
断言的是「焦点落在哪个节点」「`showModal` 被调了几次」，不是「弹窗真的开在浏览器顶层」——
`open` 是测试自己赋的 `true`，`body.style` 是个空对象，写错了桩也不会红。

**现在由什么看守。** 八项用例，只覆盖 `Modal` 的 `topLayer` 分支：真的 `<dialog>` 且
`showModal()` 之后 `open === true`、原生 `cancel` 事件走到 `onClose` 且被 `preventDefault`、
`initialFocusRef` 赢过卡片壳的 `focus()`、点遮罩关而点卡片内部不关、末位 Tab 循环回第一个、
两窗叠开时先关一个锁不解、`topLayer: false` 不碰 `<dialog>`（对照组）。

**这条结论到哪里为止。** `happy-dom` 不是浏览器：它给了 `showModal` / `close` 的开关语义，
但没有 `::backdrop`、没有 `:modal` 伪类、没有浏览器级焦点陷阱、也没有真的滚动锁定。
所以它证明的是「代码调的是真 API、元素是真的、状态翻转是对的」，**不能**证明「浏览器的模态行为」。
另外两件仍不在看守范围内：其余 `Modal` 调用点（`topLayer` 默认 `false`，渲染普通 `div`）仍跑在替身上；
「关闭后焦点回到触发按钮」由各调用方负责，这套测试只证了真 DOM 的 `focus()` 能落到元素上。

**为什么不用 jsdom。** 这里原来写的是「用 jsdom」，那条建议写的时候没验证过。实测 jsdom 31.0.1：
`HTMLDialogElement` 存在，但 `showModal` / `show` / `close` 全是 `undefined`，`showModal()` 直接抛
`TypeError`（[jsdom PR #3890](https://github.com/jsdom/jsdom/pull/3890) 至今未合）。happy-dom 21.0.4 三个方法都在。

## T3 跨进程并发写同一个流程库

**已补上，留此节作指针。** 0.3.64 用两个真子进程钉住了这条，证据在[验证记录](verification.md)的 T3 一节。
清单表里不再占一行——本文开头写着「补上一条就从这里删一行」，T3 已经补上；留这一节是为了让改到写盘与清理的人知道，
这里曾经只有同进程的伪造，现在由 `test/concurrency.test.mjs` 看守。

**原来只有什么。** 跨进程这件事一直靠同进程伪造「别人写过」：`test/n08-persist-cache.test.mjs` 的
「另一个宿主抢先写过」直接执行 `UPDATE flows SET revision = revision + 1`，再让本进程写一次；
`test/snapshot.test.mjs` 的「两个独立读取副本先后提交」用两份读到同一 `revision` 的副本先后提交。
两条都只在同一个进程里排队，没有任何一刻真的有两个进程同时碰同一个库。

**为什么这不够。** SQLite 的写锁与 busy handler 是跨进程的：另一个进程持有 `BEGIN IMMEDIATE` 时，
本进程的写要么等、要么在超时后拿到 `SQLITE_BUSY`。同进程伪造测的是「版本号对不上就报冲突」这条对账算式，
测不到等锁——而等锁的时长、重试几次、什么时候认输（1000–3000ms 那条线），恰恰是用户会感觉到的部分。
伪造还让两个「宿主」共享同一份进程内缓存，真实场景里它们各自有一份。

**0.3.64 补上了什么。** `test/concurrency.test.mjs` 五个用例，配一个真子进程 `test/helpers/another-host.mjs`
（`import` 生产代码的 `saveFlow` / `deleteCleanupSnapshots` / `readSnapshot`，不是另写一份假实现）。
两个子进程用一对栅栏文件（`ready` / `go`）对齐时序：各自写好 `ready` 再等 `go` 出现，父进程看到两个 `ready`
才写 `go`，所以两边是同一瞬间开写，不靠 sleep 赌时序。五条覆盖：① 两个进程拿同一版本同时写——恰好一个成功、
另一个 `storage-conflict`（文案「流程已被另一个宿主更新」）、库里版本只 +1、存的是赢家的内容；
② 另一个进程持锁 1150ms——写盘重试救回来、不报忙、耗时 ≥1000ms；③ 持锁 4000ms——认输 `storage-busy`、
耗时 1000–3000ms、库里仍是旧版本；④ 一边写一边删——要么删成（行与审计都没了），要么删除认出
「流程快照在确认清理后发生变化。」而写盘赢；⑤ 两个进程同时各建一条新流程——都落库、版本都是 1、互不覆盖。

**还没覆盖什么。** 跨机共享库不在支持范围：流程库是整机一份（`~/dsh-flowgate/flowgate.sqlite`），
网络文件系统上的锁语义没有承诺。两个进程同时新建**同一个** flow id 也不存在这个场景——id 是新建时生成的，
两个进程不可能约好同一个 id；用例 ⑤ 覆盖的是「同时各建一条」，不是「同时抢建同一条」。

## 不在本文范围

- **真实桌面端布局取证**：依赖运行中的宿主与调试连接，不属于 `npm test` 能覆盖的范围，
  已经单列成人工流程，见[真实桌面端布局取证](development.md#真实桌面端布局取证)与[验证记录](verification.md)。
- **发布链路**：`scripts/publish.mjs` 的自测与安装核对有自己的入口（`npm run test:install`），
  不在本文重复。

本文与[理念与判据](principles.md)的关系：这些缺口基本都是判据 2 说的
「让某个结论在缺证据时也能显示为通过」的温床——没有测试钉住的行为，改坏了也不会有人知道。
