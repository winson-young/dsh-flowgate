# Changelog

## 0.3.45

- S1 的追问改成问用户能拍板的事，用项目的说法问（R25）。约束 Agent 追问的六句话全在讲数量——一次一个问题、未决问题清零、把模糊表述逼出来——没有一句讲问题该长什么样，`flowgate_ask` 对问题本身只校验 500 字符。于是 Agent 会问出「`workspaceActionsOf` 返回的 `allowed` 字段要不要在 S1 也投影」这种替用户选实现的问题，用户只能点「自定义」写一句「你看着办」，追问退化成形式。第二层缺口在 `lib/profile.js`：项目体检读 scripts、测试框架、生态，唯独不读 `package.json` 的 name / description 与 README 标题，Agent 不知道这个仓库是干什么的，只能拿通用技术词问通用问题。
  - `lib/stages.js`：`clarify-goal` 与 `grill-until-agreed` 各补问题形态句——只问用户说了算的事（要什么、给谁用、什么算做完、能接受什么代价），怎么实现是自己的决定，写进 assumptions 不拿去问用户；用户答不上来说明问错了，换成「上次遇到这种情况你们是怎么处理的」再问；用用户的话问，不出现类名、函数名、文件路径、协议名；每个问题都要落到「什么情况下、做了什么、看到什么」这三格，填不出三格的问题不是用户能拍板的。原「一次一个问题」「未决问题清零」逐字保留。
  - `lib/profile.js` 新增 `projectSummary(cwd)`：只读 `package.json` 的 name / description 与 README 第一个一级标题，都没有返回 `null`（那一行整行不出现，不写一句空话）。`flowgate_start` 回执在「流程根目录」之后插入这一行，`lib/routes.js` 的 `wakeMessage` 接同一份文本。
  - 测试：新增 `test/grill-wording.test.mjs` 4 例（新句进了规则、旧句还在、项目背景有与没有两种输入、回执里这一行的位置）。
  - **没有做**：保存时提醒（正则只认技术词，认不出「一个技术词都没有、但问的是实现」那种更常见的毛病，误判代价高）；问题数量硬上限（会让 Agent 被拒，等于扩大拦截面）；问题质量打分；禁止技术词；不动原生 `ask_user_question` 通道与 S1 交件硬校验。
  - 真机验收（0.3.45）：发布 `dsh-flowgate-0.3.45-20261206T2158.tgz`（1744 KB，sha256 `f3ad5a9a181a48730bd98c883b40df68bbf435deaf629d28177fa3c6e467bb5c`）+ profile 目录 `pnpm install` + 完全重启 DSH 之后：`projectSummary('D:\\Projects\\dsh-flowgate')` 返回「项目背景：这个仓库是「dsh-flowgate」——四阶段流程约束开发工作台：需求分析 → 开发 → 评审 → 测试，以代码级门禁控制阶段流转。追问时用这个项目的说法——不要用类名、函数名、文件路径这类只有翻过代码的人才懂的词。」，空目录返回 `null`；`flowgate_start` 回执里这一行确实出现在「流程根目录」之后；`flowgate_status` 的「需求分析规则」逐条念出新句。第一问实测问出「以后 Agent 再问出你答不上来的问题，你希望它怎么做？」——整句没有类名、函数名、路径、协议名。**用户未作答**（等待 120 秒超时），所以这一栏只证到「问题形态改对了」，证不到「用户能否顺畅作答」。
## 0.3.44

- 把最慢的两套测试按主题拆开，全量并发从 88 s 降到 55.6 s。卡点只有两处：`subagents` 一套 65 s、`client` 一套约 40 s；这两处不拆，其余套件并行度再高也只能等它们。这一版只动测试结构，插件行为与判据一个字节没改。
  - `subagents`：1–366 行的共享夹具抽成 `test/helpers/subagent-host.mjs`（12 个符号导出），65 条用例按主题拆成 `subagents`（评审 42 项）、`subagents-guard`（守卫 29 项）、`subagents-test`（S4 方向 22 项）。
  - `client`：1–536 行共享环境抽成 `test/helpers/client-host.mjs`，模块级可变状态收进一个 `state` 对象（绕开 ESM import 绑定只读），317 条用例按主题拆成 `client`（门禁、弹窗、阶段提示，192 项）与 `client-hub`（工作台面板、验收表、追问卡，129 项）。
  - runner 元测试不再为了验证「没有 Git 时退出 0」去重跑整份 `host.test.mjs`：改用桩套件直接验证 SKIP 判定；顺带删掉一条只为测临时目录的 12.6 s 用例。`integration` 补一条断言：夹具的流程库落在自己的临时目录里，不再只靠注释承诺。
  - 实测（同一台机器，51 套全 PASS）：单套 `client` 21.5 s、`client-hub` 33 s；四路并发 55.6 s（原 88 s），`FLOWGATE_TEST_CONCURRENCY=8` 时 37.6 s。默认并发度不变（2–4 路），八路只在核数够的机器上按需开。**用例一条没删**：317 条仍是 317 条，`subagents` 65 条仍是 65 条。
## 0.3.43

- 会话里的原生提问也落到工作台，但作答入口只能有一个（R24）。两层叠起来让原生通道虽通却没人走。一是插件自己把 Agent 推走：`flowgate_start` 回执、`flowgate_ask` 的 description 首句、`open_questions` 与 `resume` 的报错、`lib/routes.js` 两处唤醒文案，五处一律说「用 `flowgate_ask`」，原生只是附注。二是结构性缺口：原生路径没有等待器、没有 pending、也不投影到工作台卡片，用户在工作台上看不出 Agent 在等什么，只剩一句「Agent 正在工作」。设计要的「一个对象，两个投影」于是落成了「两套实现」。
  - `lib/guard.js` 新增 `auditAskStart(flow, exec)`：原生提问写进 `flow.grill.pending`，标 `source: 'native'` 与 `answerable: false`，一次问多个只投影第一个，选项剥掉「（推荐）」后缀。新增 `clearNativeAsk(next)`：答案回来与宿主报错两条路都清投影，不留幽灵等待。
  - `lib/index.js` 在 `tools/pre-execute` 里调它，整体 try/catch 吞异常——投影失败只影响可见性，不能把正常提问变成异常。`viewOf` 的 grill 投影显式给出 `source` / `answerable`。
  - `lib/routes.js` 的 answer 动作对 `source === 'native'` 显式 409「请回到会话里回答」；`lib/client.js` 新增 `nativeAskOnly`，`GrillCard` 与 `HintAnswer` 在不可答时渲染成静态选项（虚线边框、不可点）、隐藏提交与自定义输入、顶部写「Agent 正在会话里问你，请回到会话回答」。五处文案改向。
  - **没有做**：不改原生通道本身的接线（它本来就是对的）；不把工作台卡片做成「也能答」——那样同一道题有两次作答机会，正是判据 ④ 要防的那一侧；不给原生提问造等待器（等待归宿主，再造一个会让同一次等待有两个唤醒源）。
  - 测试：新增 `test/r24-native-ask.test.mjs` 8 例（投影形状、工作台 answer 被拒且 `answered` 不增长、答案回来清空、宿主报错清空、卡片路径仍是 `card` + `answerable:true`、一次问多个只投影第一个、流程结束后不投影）。全量 47 套 PASS。
  - 真机验收（0.3.43）：重启后在本会话真实调一次 `ask_user_question`（3 选项、首个 label 带「（推荐）」）→ 返回 `{"answers":[{"id":"r24-live-check","selected":["能看到，且卡片点不动（推荐）"]}]}`；用户当场确认工作台上出现了这张卡片、写着「Agent 正在会话里问你」、选项点不动，作答只在会话里完成。
## 0.3.42

- 宿主没注入目录服务时要「问不到」而不是崩，降级路径真的走得到（R23）。`lib/session.js` 把服务探测写在 `try` 之外，而真宿主的作用域对象是代理，读未注入的属性直接抛 `cannot get property "workingDirectory" without inject`——抛点在条件求值里，紧跟其后的 catch 根本轮不到，本来存在的降级路径（探测失败返回 `null` → `rootUnverified: true` → 结项证据如实标未核验）永远走不到。`flowgate_status` 的第一句 `flowRootOf` 与 `flowgate_start` 因此在真实会话里必崩；走 `sessionOf` 且有 `header.cwd` 的 ask / doc / gate / review / test 因为短路活着，分界线正是「要不要探测真实目录」。离线测试全绿是因为夹具是普通对象，读未声明属性得 `undefined`。
  - `lib/session.js` 新增 `softService(scoped, name)`：先 `scoped.get(name)` 再退到 `scoped[name]`，两处各自 try/catch。只认 `get` 会让属性挂法的老夹具探测不到目录、把正常流程标成未核验——那是换个地方说谎。`sessionOf` 与 `workingDirectoryOf` 改用它，取不到一律当 `null`。
  - **没有做**：不动「启动与 status 时比对实际目录与流程根」这个设计（G54 / G64 的落点）；不把 `workingDirectory` 写进 `ctx.inject` 名单（宿主缺该服务时插件可能整个不激活，代价比一次探测失败大得多）；不把「读不到」记成「不一致」。
  - 测试：新增 `test/r23-soft-inject.test.mjs` 12 例，用 Proxy 复刻真机作用域（未声明属性读取即抛）。全量 46 套 PASS。
  - 实测：`.live-e2e/soft-inject-probe.mjs` 五个场景，修复前 `flowgate_status` 与 `flowgate_start` 都返回那句 inject 报错；修复后 `status` 返回 `{"active":false,"stage":"-","stageLabel":"未启动"}`、`start` 返回 `{"flowId":"f_3b13e39a-24a","stage":"S1","preset":"fast"}`，而「`header.cwd` 为空且探测不到」从 inject 报错变成显式拒绝「无法确定当前会话的工作目录，流程无法启动。」——问不到就说问不到，不再整条崩掉。
  - 真机验收（0.3.43）：发布 + `pnpm install`（0.3.30 → 0.3.43）+ 完全重启之后，真实调用 `flowgate_status` → `{active:false, stageLabel:'未启动', cwd:'D:\\Projects\\dsh-flowgate', runtimeStatus:'verified'}`；`flowgate_start` → `{flowId:'f_06c2128d-07a', stage:'S1', preset:'fast', cwd:'D:\\Projects\\dsh-flowgate'}`。崩溃消失，且 cwd 是真读出来的——**说明真宿主确实注入了 `workingDirectory`，之前那次崩正是「裸读作用域代理属性」这个动作本身，不是服务缺失**。这一条推翻了施工期「宿主没注入该服务」的推断。
## 0.3.41

- 旧数据在迁移表里升成新形状，消费点不再替它猜谁批准的（R22）。R13 / R16 / R19 / R21 落地的字段都是新的，但读取侧为了「老记录也能读」各自留了兜底，而这些兜底全都在替旧数据猜一个对用户有利的值：`lastSupplement` 没有 `by` 时界面把 Agent 的扩权申请显示成「用户点「补进 scope」」，正好是判据 ① 要防的那一侧；`supplementScopeEntries` 的 `by = 'user'` 默认参数把「没传」翻译成「用户批准」；`submission?.kind ?? kind` 把写侧漏传静默翻译成门禁种类，与 R17 要消灭的「一个字段两种含义」相悖；`recordAutoPass` 的老记录没有 checks，事后翻旧账读到的仍是「系统按规则判的」，正是 R19 要消灭的那句话。这个插件不需要兼容旧数据，这些兜底只剩副作用。
  - `lib/snapshot.js`：`FLOW_SNAPSHOT_VERSION` 1 → 2，`STEPS` 末尾新增 `v1ToV2` 纯函数——`scope.lastSupplement` 补 `by: 'unknown'` / `at: null` / `acceptance: []`；`reviewDefects` 的 `kind === 'gate'` 按阶段改名为产物口径并补齐其余字段；`autoPassed` 每关补 `checks`，旧记录填 `null` 而不是 `[]`——`null` 读作「没留下判据」，`[]` 会被读成「判据零条所以没问题」。新增 `ARTIFACT_KIND_BY_STAGE` 与 `artifactKindOfStage`，注释说明不从 `lib/flow.js` 导入是为了让迁移步骤保持纯函数、避免与 flow.js 成环。
  - `lib/decisions.js` 删掉 `by = 'user'` / `declared = []` 默认值，`submission?.kind ?? kind` 改为 `submission.kind`，`recordAutoPass` 的 checks 不再给默认空数组。`lib/client.js` 的 `supplementSourceText` 改三档：`agent` →「Agent 申请」、`user` →「用户点「补进 scope」」、其余 →「来源未记录（这一条记于还没有区分批准方的版本）」。`lib/index.js` 的 `artifactDefectsView` 六处删掉 `?? null` / `?? ''` / `?? 0` / `?? 1` 与 `Array.isArray` 三元；`at` / `lastAt` / `lastRequest` / `override` 的 `?? null` 保留——新记录里本来就允许为空。
  - **没有做**：不判断迁移出来的值是否可信（那是 `repairFlow` 的活，它按阶段与轮次把对不上的诊断丢掉）；不做「旧字段名也认」的兼容读取——那正是这一单要删的东西；不加回滚到第 1 代的路径。
  - 测试：新增 `test/r22-migrate.test.mjs` 7 例 + `client` 的「旧记录显示来源未记录」用例。全量 45 套 PASS。实测（冷恢复）：往 store 里种一条第 1 代快照再冷启动读回，`lastSupplement` = `{ files:['src/extra.js'], commands:[], by:'unknown', at:null, acceptance:[] }`，「冒充用户批准」为 false；`artifactDefects.kind` 已是 `'test'` 而非 `'gate'`；`autoPassed` 的 checks 是 `null`、snapshot 原样保留。
## 0.3.40

- 交件被拦后门禁留在 blocked 态，界面与 Agent 一处就能读到在等谁（R21）。被拦下时 `submitGate` 先把请求以 `'blocked'` 撤掉，原因只留在 `flow.reviewDefects` 上。于是 `view.gate` 读起来是「没有等待中的门禁」：`pending: false`、`request: null`、`waiting: false`。同一件事有两种读法——`pending` 是「等用户点」，`blocked` 是「等 Agent 补」——服务端只提供了一种，界面就只能把「等 Agent 补」显示成「没有等待中的门禁」。
  - `lib/index.js` 把原来内联的 artifactDefects 抽成局部变量 `artifactDefectsView`，`artifactDefects` 与 `view.gate.blocked` 都从它取（服务端只构造一次，两种读法不会分叉）。`gate.blocked` 形状是 `{ stage, kind, items, details, since, attempts, repeats, override }`，与 `pending` 并列且互斥。
  - `lib/client.js` 的 `reportDefectsOf` 改读 `view.gate?.blocked`（界面只认一处），`revisionNoteNode` 首句改为「这一关被拦下了，门禁没有打开——现在等 Agent 补齐后重新交件。」
  - **没有做**：不改 needs-revision 的判定逻辑（该拦的都拦住了，是对的）；没有另起一个 blocked 态请求登记进 `gateRequestOf`——那会让 `gate.request` 同时表示「用户可签收的请求」和「Agent 要补的账」，正是 R17 修掉的同一种毛病。
  - 测试：新增 `test/r21-gate-blocked.test.mjs` 6 例。全量 44 套 PASS。实测：S4 被拦后 `view.gate` 的键变成 `['pending','interrupted','request','recovered','waitReason','blocked']`，`gate.blocked` 与 `artifactDefects` 同源同值（`since` 就是 `at`）；点「请补齐测试证据后重提」→ 200，之后 blocked 仍在、`attempts` 从 0 变 1、`waiting` 仍为 `false`。
## 0.3.39

- 包管理查询命令进只读白名单，看一眼不该逼人去申请授权（R20）。只读白名单是一张手写正则，只认 `pwd` / `ls` / `cat` / `head` / `tail` / `wc` / `echo` / `git status|diff|log|show|rev-parse|ls-files`，一个包管理器都没有。Agent 想「先看一眼装了什么」——`npm ls`——被拒，而同样不写工作区、不改历史的 `git status` 放行。拒绝一条纯读取的命令，换来的是换个写法重试，或者干脆不看；代价落在每一轮开发里。另一半问题在结构上：生态相关规则（`node --version` 只读、`node --check` 纯解析、内联执行名单、测试命令识别）本来都登记在 `lib/ecosystems.js` 那张表里由表派生，唯独「查询子命令」这一类没有入口，只能往 `shellchain.js` 里再手写一条正则——那正是这张表想避免的分叉。
  - `lib/ecosystems.js`：node 生态块新增 `query` 字段登记查询子命令（npm 的 `ls/list/view/info/why/explain/outdated/pkg get/config get`、pnpm 的 `ls/list/why/view/info/outdated/config get`、yarn 的 `list/why/info/outdated/config get`、bun 的 `pm ls/pm list`），新增 `queryRule` 把子命令按词边界拼成规则——`npm lsinstall` 不算命中，`npm install` 也进不来；尾参比通用表多排除一个冒号，挡掉 `npm view lodash --registry=http://…` 这种「查询顺手改配置」。导出 `READONLY_QUERY`。
  - `lib/shellchain.js`：`readonlyCommandOk` 的返回式加 `|| READONLY_QUERY.test(command)`，注释写明「登记在生态表、判定仍只在这一处、三个调用方一起变」。`lib/guard.js` 的拒绝文案补上 `npm ls` / `npm view` 举例，否则文案教人走的路与白名单不一致。
  - **没有做**：不放宽 `node -e` / `python -c` / `npx`（内联执行本来就有明确的拒绝理由）；不动 `git diff --stat`——查证后发现它已被 `git diff` 分支覆盖（尾参任意），本单只在测试里把它钉住，避免以后收紧时无声回退。判定逻辑没有第二份：`readonlyCommandOk` 仍是唯一入口，主 Agent 的 `shellDenial`、子代理的 `readonlyDenial`、验收记账的 `commandAuthorized` 三处共用。
  - 测试：新增 `test/r20-readonly.test.mjs` 7 例（只读清单全真、变更性命令全假、词边界不误放行、冒号尾参被拒、`npm ls && rm -rf src` 不因第一段只读就整条放行、主通道与子代理通道逐条同答案、记账通道里只读命令不必写进批准清单而 `npm install` 作证据仍退回未覆盖）。全量 43 套 PASS。
  - 实测：19 条命令只读 11 条全 allowed（含新增的 `npm ls --depth=0` / `npm view lodash version` / `pnpm list` / `git diff --stat`）、写命令 8 条全 denied；`npm ls && rm -rf src` 的拒绝文案点名「第 2 段「rm -rf src」不在白名单、也不在 scope 清单」，第一段只读没有把整条链带过去；同一批命令再走子代理通道（`delegationDepth: 1` 的 `ops_bash`）逐条对照，`same: true`、`diff: []`——三处通道确实是同一份判定。
## 0.3.38

- 自动放行留下逐条判据，事后能回答凭什么放它过去（R19）。`recordAutoPass` 只写 `{ at, round, snapshot }`。快照回答的是「按哪份代码放行的」，不回答「凭什么放行」；四关的 snapshot 还是同一个哈希（脚本没改代码），所以 `view.autoPassed` 事后读起来等于一句「系统看过」，与文案「这次放行是系统按规则判的」互相印证同一件没有信息量的事。判据本身一直都在（`gateBlockers` / `artifactSignals` / 验收账本），能走到自动放行就说明它们当时一条都没报错——只是没人把它写下来。
  - `lib/flow.js` 新增导出 `autoPassChecks(flow, stage, snapshot)`：按阶段把当时真核过的东西陈述成字符串数组——S1 逐条 AC 的验证方式与步骤 + 文件/命令清单条数 + 无缺口与不全人工核验；S2 快照完整性与开发摘要改动数；S3 评审快照一致、角度数与阻塞发现数、读取痕迹、无未核实/被丢弃/未覆盖；S4 逐条 pass 的 AC 的 citation 与退出码、测试要点与验收账本计数。账本不存在时返回空数组，不臆造。
  - `lib/decisions.js` 的 `autoDecide` 在放行之前取判据（放行会推进阶段），经 `autoChecks` 传给 `decideDoc` / `passGate`；`recordAutoPass(flow, record, checks)` 写进 `autoPassed[stage].checks` 与 `gate.auto_passed` 事件；自动放行的交件文案改为「这次放行是系统按规则判的，判据是：」逐条列出。`lib/acceptance.js` 的 `METHOD_LABEL` 改为导出，供 S1 判据翻译验证方式。
  - **没有做**：不加 `checks[].ok`——「没有阻塞项」本身就是结论，再补一套布尔就是两套判据，迟早分叉；被拦下时由 `autoBlocked.items` 承担（同源于 `gateBlockers`）；不加工作台「判据」面板（客户端本就不读 `autoPassed`）；不改 auto 档语义、不改 `gateBlockers`、不动 snapshot 字段。
  - 测试：新增 `test/r19-auto-checks.test.mjs` 4 例（四关 checks 非空且对得上 AC-1 / citation / 退出码；事件与视图一致；anchor 做坏时不再自动放行；空账本返回空数组）。全量 42 套 PASS。
  - 实测：四关自动放行后每关都带 checks——S1 4 条（含「AC-1 的验证方式是 单元测试，步骤：跑 node --test test/app.test.mjs」）、S2 2 条、S3 4 条、S4 3 条（含「AC-1 有 citation：src/app.js:1 anchor「value」，退出码 0」），四关 snapshot 仍同为 `1302c3296854…`——快照回答「按哪份代码」，checks 回答「凭什么」，两件事现在分开记。把 anchor 写成 `NOPE-ANCHOR` 再走 fast 档：S4 交件 `decision: 'needs-revision'`、`autoPassed` 只到 S3、`artifactDefects.details[0].code: 'citation-mismatch'`——判据做坏时这一关根本走不到自动放行。
## 0.3.37

- 点名了不存在的节就报错，不再静默升级成整份打回（R18）。`decideDoc` 的 revise 分支把「用户点名的节」当成建议——`options.revisionTargets.filter((key) => RESTATEMENT_SECTIONS.includes(key))` 把认不出的值直接丢掉，丢空之后又写成 `null`，而 `null` 的既有语义是「整份打回」。于是 `['bogus']` 这样一次拼错，会让三节全部被打回：用户以为只否掉一节，Agent 收到的唤醒消息却是整份重写，事件里也只留下「整份打回」，事后无法查证他到底点了哪一节——范围被悄悄放宽，用户还得再核一遍。
  - `lib/decisions.js` 新增私有 `revisionTargetsOf(value)`，在 `commitGateDecision` 之前校验：非数组仍返回 `[]`（不带节名 = 整份，R7 的约定不改）；逐项 trim，空串跳过，不在三节之内的收进 unknown，非空即抛 `code: 'revision-target-unknown'`，文案列出 doing（这次要做什么） / not_doing（明确不做什么） / done_when（怎么算做完）与收到的值。`lib/routes.js` 的注释写明非法节名以该 code 由错误映射回 409；路由层仍不复制节名白名单，只透传。
  - **为什么不选「容忍 + 记 revisionTargetsIgnored」**：那条路要永久加一个 view 字段、一处门禁文案、一套测试，只服务一次手滑；而且它把「你以为驳回一节、其实驳回三节」从「当场被拒」降级成「事后读到一句解释」。判据 ④ 要的是让门禁更容易被核对，不是更容易被点过。
  - **没有做**：不改 `revisionTargets` 存 `null` 表示「整份」的约定（R7）；不改客户端「按节提意见」入口（它只发三个合法 key，非法值只可能来自手打脚本或 Agent）。
  - 测试：新增 `test/r18-sections.test.mjs` 5 例；`host` 原「编的节名被丢掉」用例改成先验 409 + 无 `doc.revised` 事件，再验合法分节驳回照旧。全量 41 套 PASS。实测：只给 doing → `needs-revision` 并点名缺两节；`revisionTargets: ['done_when']` → 200、`view.doc.revisionTargets` 为 `['done_when']`、stage 仍 S1（只打回一节，不回退）；`['bogus']` → 409、文案「「修改需求」只能点名这几节：doing（这次要做什么） / not_doing（明确不做什么） / done_when（怎么算做完）。收到的是 bogus。这一节不存在——按整份打回会变成你没有点过的决定，所以这次没有生效。」，状态一个字节没动。
## 0.3.36

- 缺陷记录只用一个口径说产物种类，阶段交给 stage（R17）。`view.artifactDefects` 的 `kind` 装的是门禁种类（`submitGate` 第 2 参传入，S3/S4 恒为 `'gate'`），而界面与摘要要读的是产物种类（`submission.kind`，`'review'` | `'test'` | `'dev-summary'`）。同一个字段名回答两个问题，判定只能写成 `kind === 'test' || stage === 'S4'`——一处按种类、一处按阶段，两边迟早分叉；S2 的开发交付还会被念成「请评审补证据后重提」，而那个位置根本没有这个按钮。
  - `lib/decisions.js` 删掉私有 `revisionButtonText(submission)`，新增导出 `revisionActionText(kind)` 一张三值表：`test` →「请补齐测试证据后重提」、`dev-summary` →「补齐开发交付后重新交件」、其余 →「请评审补证据后重提」。`submitGate` 第 5 参改传 `submission?.kind ?? kind`，`recordArtifactBlocked` 注释写明 `kind` 只装产物种类、阶段看 `stage`。
  - `lib/index.js` 的 Agent 摘要、`lib/routes.js` 的 `revisionWakeText` 按钮名都取自 kind（补完调哪个工具仍按 stage）；`lib/client.js` 的 `revisionButtonLabel` 拆出本地 `revisionActionText(kind)` 副本，不再用 stage 兜底。
  - **按纯 kind、不兜底**：曾评估「kind 认得就用、认不得回落 stage」，但老记录的 kind 恒为 `'gate'`（非空），所谓「优先 + 兜底」的兜底是死代码；回落分支只会掩盖写侧传错。代价是升级瞬间正卡着的那条 S4 旧记录会念错一次（下次交件重写即自愈），已记在台账。
  - **没有做**：不改 `revisionResult` 的默认参数签名；不动 `lib/routes.js` 只对 S2 投影 `reviewDefects` 的另一处字段（那是 S2 评审退回的问题清单，与 artifactDefects 不同字段）；`recordGateRejected` 里的 `kind: 'gate'` 语义本来就对（那是门禁被拒的账），不改。
  - 测试：新增 `test/r17-kind.test.mjs` 5 例（S2/S3/S4 三次真被拦 + kind 不再是 `'gate'` + 一张表三值）。全量 40 套 PASS。实测：S4 交件被拦后 `artifactDefects.kind` 已是 `'test'`、`actions.requestRevision.allowed: true`、无 `passReview`；S3 被拦时 `kind: 'review'`、S2 被拦时 `kind: 'dev-summary'` 由新增用例覆盖。
## 0.3.35

- 引用对不上与退出码矛盾走同一严重度，假引用在交件那一刻就被退回（R16）。同一个 S4 交件里两种「证据不成立」被分到两条严重度上：`exitCode: 1` 却标 `status: 'pass'` 走 `evidenceGapOf` 判成 `evidence-incomplete`，进 `artifactDefects`，交件当场 `needs-revision` 退回；而 citations 的 anchor 对不上只在同一条证据链里被记成 AC 未覆盖的 reason，交件照样 `submitted`、门禁照开。两件事摆在同一张验收账本上，用户读到的结论是「一条退回、一条通过」，于是把假引用当成「问题不大」。实际上引用对不上等于这条证据根本不存在，和「说通过但实际失败」是同一性质；放行的代价是用户在 S4 之后才发现要重跑一整轮。
  - `lib/acceptance.js` 新增 `citationDefectOf(entry, runtime)`：按 `runtime.evidenceSources` 预读到的文件内容核 citations——条数超 `CITATION_LIMIT`、`citationProblem` 非空、`citationInScope` 为假，分别产出 `citation-limit` / `citation-mismatch` / `citation-outside-scope` 三种码并带 ac / file / line / anchor 定位；没有预读内容时返回 `null`，不做无依据的判定。`evidenceGapOf` 改为返回结构化对象 `{ code, ac, reason, file?, line?, anchor? }`，两种毛病走同一个返回形状。
  - `lib/flow.js` 新增 `runtimeOf(flow, extraAcceptance)`，把交件期的 `runtime.evidenceSources` 扩成「已提交证据 + 本次提交的 citations」；`artifactSignals` 内部产出 `details` 数组，`artifactDefects` 改成 `details.map(message)`，新增导出 `artifactDefectDetails`。`lib/decisions.js` 的 `recordArtifactBlocked` / `revisionResult` 透传 details，被拦下的产物多记一份按 message 对齐的 details。`lib/index.js` 四处交件点（S3 手工 / S4 手工 / S3 子代理 / S4 子代理）统一传 `runtimeOf(flow, records)`，`view.artifactDefects` 投影加 details。`lib/client.js` 新增 `revisionSpotText`，每条退回理由后面追加「定位：AC-1 · src/app.js:1 · anchor「X」」。
  - **没有做**：不改 `ANCHOR_WINDOW = 3` 与 `CITATION_LIMIT = 20`（窗口容差本来就合理）；不动缺陷记录的 kind 语义（留给 R17）；不放宽签收侧——S4 通过仍要证据站得住。
  - 测试：新增 `test/r16-citation.test.mjs` 6 例。全量 40 套 PASS。
  - 实测：C4 三行（`exitCode=1` 却 pass / anchor 不存在 / 无 citations）全部 `decision: 'needs-revision'`，`artifactDefects` 都是 items=1，details 码依次 `evidence-incomplete` / `citation-mismatch` / `evidence-incomplete`；anchor 那行的 revisions[0] 是「AC-1 证据引用对不上：src/app.js 第 1–2 行里找不到 anchor「NOPE-ANCHOR」」，三行的 AC-1 status 都是 uncovered。
## 0.3.34

- 缺凭据的报错点名缺什么，不再让调用方去刷新一份没变的视图（R15）。四种缺失被压成两句没有信息量的话——暂停不带 expected 报「流程状态已变化。请查看当前工作台后重试。」（状态根本没变，缺的是凭据）、切档不带 expected 报「流程、档位或交件已变化，请刷新后重新确认切换档位」、接受缺口缺 testId 报「测试报告已更新或缺少报告 ID」、缺 gateId 报「请刷新工作台后重新点确认结束流程」。调用方（尤其是工作台之外的客户端）只能靠猜：是重放旧凭据，还是漏带了字段；文案把它们说成同一件事，还可能把人送回去刷新一份没变的视图。
  - `lib/flow.js` 新增 `credentialDiff(expected, target)` 返回 `{ kind: 'missing' | 'mismatch' | null, fields, changed }`，字段清单由 `Object.keys(target)` 算出而不手写；新增 `credentialProblem(expected, target, label)`——缺字段说「这一项没有带：需要在请求里给出 …（从当前工作台视图里原样取那一份，不要自己拼）」，对不上说「哪一项变了，说明这份确认是在状态改变之前拿到的」。新增 `gapTicketProblem(payload, { gateId, testId, gaps })` 逐项判断，`gapTicketMatches` 改为它的空串判定；`gateValidation` 的 testId 分支拆成「没有带测试报告 ID」与「报告已更新：你确认时那份是 X、当前是 Y」。
  - `lib/routes.js` 的暂停 / 恢复分支拆成四支：没有流程 / 已结项 / 重复暂停 / 没有可恢复状态，最后一支才用 `credentialProblem` 校验 `pauseTarget(flow)`；doc 与 gate 确认同样改用 `credentialProblem(payload?.expected, actionTarget(flow))`。`lib/decisions.js` 的 `gapSignatureSource` 先判 `options.gateId == null` 再核对票——不先判漏带就会误报「门禁已经换过一轮」；`changePreset` 的 expected 校验拆成「没有带」与「哪几项变了」。
  - **没有做**：不动凭据有效期与绑定关系（绑定当前门禁 + 当前报告 + 当前缺口清单这一层是对的），这一单只改怎么说话。
  - 测试：`test/integration.test.mjs` 按新文案逐条改（23 行）。全量 38 套 PASS。
  - 实测：B29 只缺 gateId → 409「接受缺口需要工作台签发的确认凭据。这次确认没有带门禁号（gateId）：请把工作台视图里这一场的门禁号原样带上再确认。」，三件套齐全 → 200、`finished: true`、`closureKind: accepted_with_gaps`、AC-1 仍 uncovered；D5 不带凭据暂停 → 409「expected 这次没有带：需要在请求里给出 flowId、stage、revision、pauseRevision（从当前工作台视图里原样取那一份，不要自己拼）。」；C12 不带 expected 切档 → 409 点名 `flowId、stage、round、preset、marker`。三处都不再出现「已变化 / 请刷新工作台」。
## 0.3.33

- 暂停只有用户能解除，Agent 手里那条恢复通道改成只解释不生效（R14）。暂停是用户踩刹车，但松开刹车的通道对两边不对称——用户在门禁上点暂停 / 恢复都要带 expected（不带就 409），Agent 调 `flowgate_resume({})` 却直接 200 且不带任何凭据；暂停中的拒绝文案还明写「请先调用 `flowgate_resume` 恢复」，等于拒绝之后再递给它一把钥匙。`flowgate_status` 的 `resumeAction: 'flowgate_resume'` 与 summary 里的「恢复动作：」行是同一件事的两处投影，都在教 Agent 自己松闸。
  - `lib/index.js`：`pauseControlTool.execute` 在 `pause === false` 时直接抛错并说明「恢复只能由用户在工作台门禁上点「恢复」」；恢复工具的 description 改成「不会恢复流程：暂停只能由用户在工作台门禁上点「恢复」解除，Agent 不能自己松开刹车」；`setPaused` 两处与 `pauseAfterStorageFailure` 一处的文案改口径；`statusTool` 删掉 `resumeAction` 投影与 summary 里的「恢复动作」行。`lib/guard.js` 的 `FLOW_PAUSED_MESSAGE` 与 `pausedNote` 不再指向 resume 工具。
  - **没有采用「只在 pause === true 时注册工具」**：那样 Agent 侧根本看不到这条边界，也没法在被拦时得到一句解释；保留工具但一律拒绝，既不改守卫白名单与契约基线，又让 Agent 一眼看到「这条路不通，用 `flowgate_ask` 说清你在等什么」。
  - 同步：`docs/development.md` 工具表、`test/fixtures/contract-baseline.json` 的 `descriptionHead`。
  - 测试：暂停用例改为「用户经动作路由带 expected 恢复」，并新增「Agent 调 resume 必失败且不改状态」断言；gatemode / host 三处存储失败恢复改走 HTTP；guard 文案断言放宽为「点恢复」。全量 38 套 PASS。
  - 实测：D5 暂停后 `view.pause = { pausedAt, resumeHint: '回来看门禁', pauseReason: 'user' }`；Agent 调 `flowgate_resume({})` → `refused: true`，错误原文「恢复只能由用户在工作台门禁上点「恢复」：暂停是用户踩的刹车，Agent 不能自己松开。…需要用户恢复时，用 `flowgate_ask` 说清你在等什么。」且 `pauseKept: true`（状态没被改动）；用户带 expected 恢复 → 200、`view.pause = null`、随后写 scope 内文件 allowed。C8 三处拒绝文案分别落在「越界主因 / 未获授权主因 / 暂停」上，暂停那句已改为「流程恢复要等用户在门禁上点「恢复」」。
## 0.3.32

- 文件补录补齐 by 与 AC 举证，和命令补录同一套纪律（R13）。`supplementScopeEntries` 的 `lastSupplement` 只有 `{ files, commands }`——补录是「扩大 Agent 能改的范围」的路，却答不出谁批准、什么时候、凭什么；动作层 `supplement-scope` 也只认 sessionId，不带任何身份字段就 200。待补文件条目的七个字段里没有拒绝原因，用户看不出该补还是该改。
  - `lib/acceptance.js` 新增 `sameScopeTarget` / `fileAttestationOf`：按 AC 的 `verification.procedure` 里的变更动词与路径，由系统算出哪个文件被哪条 AC 作证——**不采信申请方自报**。
  - `lib/decisions.js`：`supplementScopeEntries(service, flow, sessionId, wanted, by, declared)` 加身份与举证两个参数，新增 `requireAgentAttestation`，`lastSupplement` 扩成 `{ files, commands: [], by, at, acceptance }`。`lib/routes.js` 按 `sessionHeaderOf` 的 `origin` / `delegationDepth` 推出 by，**不读 payload**；补录申请可由子会话提出，其余动作仍只认流程所属会话。`lib/guard.js` 的 `rememberDeniedFile` 补 `reason`。`lib/client.js` 的 `supplementSourceText` 显示来源与作证 AC，待补条目显示 reason。
  - 测试：`test/integration.test.mjs` 新增 1 例，旧断言改逐字段。全量 38 套 PASS（integration 52 项）。
  - 实测：D6 补录后 `lastSupplement = { files: ['src/other.js'], commands: [], by: 'user', at: '2026-12-06T06:29:39.950Z', acceptance: [] }`；D3 待补条目含 `reason: '目标路径不在冻结 scope 的 files_expected_to_change 里：src/other.js'`；D6A 子会话不带 AC → 409「你点名的是 （一条都没有），但它们的验证步骤里都没有这个文件；能作证的是 AC-2」、点错 AC-1 → 409 同样点名、点名 AC-2 → 200 且 `by: 'agent'`、`acceptance: [{ file: 'src/other.js', acs: ['AC-2'] }]`；两次被拒后 `scope.files` 与 `lastSupplement` 均未变（拒绝不是部分补录）；主会话手打不在队列的路径仍 409「没有「顺手加一条」的旁路」。
## 0.3.31

- 门禁动作按阶段裁剪，按钮位只放此刻能做的决策（R12）。`workspaceActionsOf` 无条件返回同一批七个键，缺件文案固定用 S3 那句，`canRevise` 只看 `reviewDefects`——于是 S1 能读到「通过评审」、S2 能读到「接受风险」、S4 有测试缺陷时 `requestRevision` 仍是 false。按钮位的键数不等于决策数量，等于「曾经有过多少种决策」；用户与 Agent 都得先学会「哪几个此刻不算数」才敢点，点错了还得靠 409 兜。
  - `lib/routes.js` 按 `flow.stage` 组装：S1 给 `docApprove` / `docRevise` + 档位 + 暂停；S2 给 `passDev` + 档位 + 暂停；S3 保留 `passReview` / `acceptAdvisories` / `acceptRisk` / `requestRevision` + 档位 + 暂停；S4 给 `passTest` / `requestRevision` + 档位 + 暂停；结束态给空对象。缺件文案按阶段分开（`missingArtifactReason`）。`canRevise` 改取「未结项缺陷」——S4 的测试缺陷也写在 `flow.reviewDefects` 里，按阶段放宽即可，不必另造字段。
  - `lib/client.js` 的 `docApprove` / `docRevise` / `passDev` / `passTest` 一律读 `allowed` 并兜底 `=== false`：视图里没有这个键就是不能点，不猜。
  - **没有做**：不改按钮文案；不动 R9 定下的「出口只有一个推进按钮」；不动 `lib/flow.js` 的 `gateValidation`（服务端仍按阶段拒，客户端只是不再摆出点不动的按钮）。
  - 测试：新增 `test/stage-actions.test.mjs` 9 例，逐阶段断言键集合。全量 38 套 PASS。
  - 实测：C11 的 S1 `view.actions` 只剩 `docApprove` / `docRevise` / `preset` / `upgrade` / `pauseControl`，`docApprove.allowed: false` 理由「当前没有待确认的需求文档。」；S2 只剩 `passDev`（「当前没有可确认的开发交付：门禁还没开。」），发 `requestRevision` 得 409「当前没有被拦下的产物，不需要请求重提。」；S4 被拦后 `requestRevision.allowed: true`、键集合里没有 `passReview`；结项后 `actions` 为 `{}`（n:0）、`stage: null`、`finished: true`。
## 0.3.30

- 需求复述拆成三节，可以只驳回一节（R7）。复述原来是一段散文，用户在门禁上只有「批准」与「整份打回」两个动作。一段散文写三件事——要做什么、不做什么、怎么算做完——用户不同意其中一件，只能把三件一起退回去，Agent 也不知道该改哪一件，下一轮改错地方的概率与整份重写差不多。
  - `lib/requirements.js` 定下三节 `RESTATEMENT_SECTIONS = ['doing', 'not_doing', 'done_when']`，其中 `not_doing` 与 `done_when` 必填（`RESTATEMENT_REQUIRED_SECTIONS`）。缺了在交件期回 `needs-revision` 并说缺哪节，不落盘也不开门禁。
  - `lib/decisions.js` 的 `decideDoc` 接受 `revisionTargets`，落进 `flow.doc.revisionTargets` 与 `doc.revised` 事件的 targets，唤醒文案点名那一节。界面按节渲染，每节一个「这一段不同意」。
  - **保留 `restatement` 字符串**给报告导出与旧调用方；三节是新的权威形状，字符串是它的渲染结果。
  - 测试：`test/host.test.mjs` 73 行（C7 段整段改写）、`test/client.test.mjs` 49 行，契约基线同步。全量 38 套 PASS。
  - 实测：缺节被逐条点名；`revisionTargets: ['done_when']` 只打回那一节，stage 仍停在 S1（不回退）。
## 0.3.29

- 命令补录只有一个入口，Agent 主动申请也要走同一条路（R6）。补录原来有两条路：用户在工作台的待补提醒里勾选，和 `supplementScopeEntries` 收一份手打的 files + commands。后一条绕过了「补清单只能从门禁上的待补提醒进入」这条自我约束——Agent 想改什么，自己写一条进去就行；队列空着的时候报错文案又写着「只能从门禁上的待补提醒进入」，与代码里的实际能力不符。
  - 承认 Agent 可以主动申请补录：工具描述写清边界（只能针对真的被拒过一次的命令）与后果（解冻 scope、退回 S1 重新批准、界面标成「Agent 申请」）。队列空的报错改成说真边界。
  - 补录申请单记 `by`，界面按来源分档说话：有 Agent 申请时说「清单里新加了 N 条」，逐条标「你补的」/「Agent 申请」。
  - `docs/principles.md`：第三条推论的现状段按 R11 落地改写，补一段说明 Agent 申请补录为什么不算旁路——它不是绕过门禁，而是**多一道必须由用户重新批准的门**（解冻 + 退回 S1）。
  - 测试：host 三处 by 断言、client 两条分档用例。全量 38 套 PASS。
  - 实测：B8 的 `pendingCommands` 带 `supplementEntry` / `canSupplement`；`reopenScopeForCommands` 可用并退回 S1。
## 0.3.28

- S4 证据链三段校验归位，交件期与签收侧不再各算一遍（R4）。交件期只把「这条证据缺什么」拼进一条消息就 `return`，报告留在盘上却没有标记；签收侧只能自己重算一遍——两边一旦分叉，就会出现「交件说被拦了、账本却说未覆盖」。更硬的一处是退出码：`exitCode: 1` 却标 `status: 'pass'` 的报告自己跟自己打架，签收侧把它降级成未覆盖，「通过」被悄悄改成「未覆盖」，交件的人根本不知道自己写错了。
  - `lib/acceptance.js` 抽出 `evidenceMethodsOf(flow)`（每条 AC 声明了哪种核验方式，判「证据够不够」要先知道该要哪些字段）与 `evidenceGapOf(methods, entry)`（一条证据自己站不站得住，返回原因或 null）；退出码非 0 却标 pass 当场返回「要么把它改成未通过并写明失败原文，要么把命令跑通、拿新的退出码重新提交」。`testEvidenceRevisions` 改为调它。
  - 新增 `annotateEvidenceRejections(flow, records)`：把「这条证据自己站不住」写进条目本身（`rejection: { code: 'evidence-incomplete', reason }`），随报告一起落盘。签收侧（`artifactSignals`）读标记、账本（`acceptanceLedger`）直接采用 `rejection.reason` 当理由——于是「交件被拦下的那几条」和「账本上显示的那几条」是同一份判据的同一个结论。
  - 测试：`test/host.test.mjs` 42 行、`test/client.test.mjs` 10 行、`test/subagents.test.mjs` 20 行。全量 38 套 PASS。
  - 实测：C4 里退出码矛盾与缺 citations 都当场退回；假 anchor 当时只记账，这一条由 R16 补齐（0.3.35）。
## 0.3.27

- 子代理归属不靠调用方自报（R8）。归属原来有两份答案：守卫走 `flowForSession`（认祖先链），12 处 `flowgate_*` 工具入口走 `service.require(sessionId)`（只认本会话登记的流程）。于是同一个子会话越界写被 denied，紧接着 `flowgate_status` 却回 `active: false`——同一个身份两个结论，Agent 会以为「我没有流程」而去重新 `flowgate_start`。更根本的一条在归属判据：header 的 `origin` / `parentSession` / `delegationDepth` 缺任何一项就被当成「没有父流程」，而「没有父流程」的语义是完全自由——「少填一项」于是成了拿到全部权限的路径，比越界写省事，账本上还什么都看不出来。
  - 新增 `flowForExec`（登记表优先、父链兜底）、`parentLinkOf`、`requireOwnSession`、`requireFlowFor`、`attributionProblemOf`；12 处工具入口统一换成 `requireFlowFor`；子会话调 `flowgate_status` 返回父流程视图并附 `viaParent`；启动 / 放弃 / 暂停拒绝子代理代办。
  - **判据只认 header 迹象，不按目录判归属**（G07）：同一个仓库里跑两个流程是允许的，按 cwd 归属会把并行的两条流程搅在一起。
  - 测试：`test/host.test.mjs` 34 行、`test/integration.test.mjs` 40 行，契约基线同步。全量 38 套 PASS。
  - 实测：C10 子会话（`origin: 'subagent'` + `parentSession`）越界写仍被拒，`flowgate_status` 回的是父流程。
## 0.3.26

- 文件越界要留下可核对的东西（R11）。命令被拒会进待补队列，用户下次到门禁逐条勾选；文件被拒只返回一段文案，一个字节都不留——用户得自己记得 Agent 想改哪个路径，再手打进补录输入框，写错一个字就是补了一条不存在的路径，系统还不会拦他。更根本的一条：`supplementScopeEntries` 收手打的 files + commands，绕过了「补清单只能从门禁上的待补提醒进入」这条自我约束。
  - `lib/guard.js` 新增 `rememberDeniedFile`：越界写按归一化路径入队 `scopeCycle.pendingFiles`，含阶段、轮次与执行目录；同一路径只一条；用户说过「不补」的不再入队；清单满、写盘失败、根外路径各有说真话的文案（根外路径补不进 scope，不入队，只说明该核对 cwd）。
  - `lib/decisions.js` 的 `supplementScopeEntries` 只认队列，`resolveChosenFiles` 拒绝手打路径；新增 `declineScopeFiles` 记下「不补」。`lib/routes.js` 的 `supplement-scope` 只收 files，新增 `decline-scope-files`。
  - `lib/client.js` 的补录卡改成逐条勾选待补文件，删掉手打输入框；待补清单为空时整卡不渲染。`lib/scope.js` / `lib/flow.js` / `lib/index.js` / `lib/events.js` 补队列字段、冷恢复、视图投影与 `scope.file_gap_decided` 事件。
  - 测试：guard 30 项、client 315 项、integration 50 项（C3 改成真越界写触发入队，并补「不补」段）。全量 38 套 PASS。
  - 实测：C2 / B28 / D3 的越界文案给出目标 / 根目录 / scope 清单三段对照，待补队列可用。条目缺 reason 这一处由 R13 补上（0.3.32）。
## 0.3.25

- 暂停时先说清是哪一条被拒（R5）。暂停是附加状态，不是被拒的根因——越界、未批命令、阶段闸门在暂停之前就已经成立，恢复流程之后它们照样拦。但 `scopeDenial` 与 `shellDenialResult` 都先判暂停：Agent 撞上的是「流程已暂停，请先调用 `flowgate_resume` 恢复」。用户照着恢复，再被同一条拒一次，中间那一轮白跑；更糟的是它把「暂停」说成了原因，而真正的原因（这条路径不在冻结 scope 里）一直没说。
  - `lib/guard.js` 新增 `pausedNote(flow)`：暂停只作末尾补充，并且明说「恢复之后这个操作仍然会被拒绝——暂停不是它被拒的原因，先解决上面那一条」。`scopeDenial` 改成先判越界再判暂停，越界成立时返回 `denial + '\n' + pausedNote(flow)`；目标都在 scope 里时才只回暂停那一句，不掺别的。
  - `shellDenialResult` 把暂停判定移到「授权成立」之后：只读命令在暂停时照旧放行，只有变更性命令被暂停挡住；未获授权那条路的文案末尾追加 `pausedNote`。
  - 顺带修掉一处把用户挡住的话：`scopeDenialText` 原来写「请由用户在 S2 工作台点击「补录范围」」，而按钮叫「补录 scope」——用户拿着提示去工作台找不到。改成点名真按钮，并把两条路的代价写明：「补录 scope」留在 S2、不重走文档评审；「回到需求分析调整 scope」会清掉现有文档、重新冻结一次。
  - `lib/decisions.js` 的同一句文案同步改成「补录 scope」。测试：`test/guard.test.mjs` 55 行。全量 38 套 PASS。
  - 实测：C8 / D1 暂停中越界写仍给完整越界原因；未批命令仍给「未获授权」主因，暂停只作末尾补充。
## 0.3.24

- 冻结凭据写一半失败要留下可读现场（R10）。`commitFrozenScope` 先写盘上的 `scope.json`、再提交流程状态。状态写不进去时它把 `scope.json` 恢复成 `previousScope`；恢复也失败时抛 `AggregateError`——那个错误没有 `code`，而 `pauseAfterStorageFailure` 第一行就按 code 判定，于是 R2 刚接好的「写盘失败即暂停」恰好在最需要它的那条路上不生效，流程带着「盘上一份没生效的凭据 + 内存里没冻结」继续跑。盘上那份还会被 `settleReopenedWard` 与下一次冻结当成「上一版批过什么」归档，账本记下一件没发生的事。同一段还有一处反向误报：`previousScope` 读不出来（非 ENOENT）会被外层 catch 包成「scope.json 无法写入」，把「读坏了」说成「写不进」。
  - 读盘与写盘拆成两段。读失败单独报「scope.json 读不出来，这次冻结没有开始（盘上那份一个字节都没动）」，不再被包成写入失败。
  - 新增 `rollbackScopeFile`：先写回原内容，写不回去就删掉那份没生效的凭据，两条都失败才报错。盘上干净了，下一次冻结与 `settleReopenedWard` 就不会把它当上一版。
  - 新增 `frozenScopeRestoreError`：挂 `code: 'storage-failed'` / `what: '冻结 scope 凭据'`，交给既有暂停路径；文案分三段说清哪一步没存上、盘上那份收不回去、下一步做什么。
  - 测试：`test/ward.test.mjs` 28/28（含 4 条回滚用例）、`test/gatemode.test.mjs` 29 项（含 2 条真链路：坏 JSON 报读不出来且原文件字节不变；状态写盘失败后盘上凭据被收回、重试成功才留下凭据且归档里没有 supplement / reapproved）。全量 38 套 PASS。
  - 实测：这一轮没有制造磁盘写失败，未复测——施工单第 5 节如实记为未覆盖，由上面两条真链路用例承担。
## 0.3.23

- auto 档交件当场判定，放行失败即暂停（R2）。`fast` 档的判据与 `manual` 档是同一份，但交件时的行为不一致：`submitGate` 在 auto 档下登记完门禁就等——用户看到的是「交件成功」，真正的判定要等他下一次刷新，而 auto 档的语义本来是「系统当场判」。放行之后还有一处假成功：`decideDoc` 的幂等分支可能回一句「已放行」而阶段没动。
  - `submitGate` 在 auto 档下登记完门禁立刻判定：没有阻塞项当场放行（`decision` 是 `approve` / `pass`、`autoPassed: true`、`next` 是新阶段），有阻塞项当场返回 `halt` 与 `blockers`。交件文案不再在 auto 档说「用户现在就能点按钮」，`doc.interrupted` 也不再在自动交件之后误报「等待已中断」。
  - 放行后**强制取回执**，取不到就抛——挡住上面那种「回一句放行、阶段没动」的假成功。`commitGateDecision` 改走 `commitStrict`，写盘失败带 `storage-failed`，交给既有的暂停路径：状态没写进库就暂停流程并说明原因，不带着「内存过了、盘上没过」的状态继续往下跑。
  - `flowgate_doc` 的 `output.schema` 补 `next`（原先没有，auto 放行会报 `value.next is not allowed`），四份交件 schema 补 `autoPassed` / `blockers`，contract 基线重新生成。
  - 测试：`test/gatemode.test.mjs` 27 行、`test/integration.test.mjs` 17 行，契约基线重新生成。全量 38 套 PASS。
  - 实测：C6 / D8 四关全部 `autoPassed: true`，交件即返回 `decision`，无需 `flowgate_wait`。
## 0.3.22

- 门禁按钮只留决策，不留状态排列（R9）。S3 出口对同一个位置、同一个后果（都进 S4）给了三个近义文案——「带风险进入测试」/「接受 N 条建议并进入测试」/「通过评审，进入测试」。用户要先学会系统的记账规则才敢点，挑错也不报错，账本静默改掉。S1 的「跳过评审，直接开发」是另一个方向的同一种病：后果与批准完全相同（照样体检、照样冻结 scope、照样进 S2），只让快照少一句「这个范围被人看过」，等于替用户删证据。
  - `lib/client.js`：`reviewExitOf` → `continueDecisionOf`，三种记账合成一个推进按钮；新增 `continueConsequence`，在 S1 / S3 / S4 五处常驻一行「这次继续意味着」；删 S1 的 skip 入口与 `pendingDecision`；S3 / S4 的重提块收进「退回开发修复」；S4 的「结束流程（需确认）」统一成「结束流程」，缺口仍靠点下去先摊开清单；快捷栏同步删 `doc-skip` / `gate-skip`。
  - `lib/decisions.js` 的 `WAKE_DECISIONS.doc` 收成 `approve` / `revise`，`decideDoc` 的 `skipped` 钉成 false（字段与老快照读取保留）。`lib/routes.js` 的 doc 白名单收成 `approve` / `revise`，`docWakeText` 去掉跳过分支。
  - 测试：client 17 处、host 的 AC-2 整段重写（skip 被拒 + 改走批准后 S1 记 passed、`skippedCount` 为 0、`scope_frozen_without_doc_approval` 为 false）。全量 38 套 PASS。`localStorage` 键 v4 → v5（旧键里存着已删按钮的折叠状态）。
  - 实测：C11 里 doc 的 skip 已被拒——「decision 必须是 approve / revise」。按钮位的键数当时仍是 7，这一条由 R12 收掉（0.3.31）。
## 0.3.21

- 自动放行被拦不再说成「等待中断」（R3）。`interrupted` 的判据只有两条：这一关请求过门禁、此刻没有等待器。auto 档遇阻塞项时 `awaitGate` 是主动不挂起——请求登记了，等待器从来没有。于是「系统主动没挂」与「有人接过又走了」在判据眼里完全同形，界面照着后者说话：A13 里 `doc.interrupted = true`，界面渲染「上次的门禁等待已中断，刷新后可重新点」，而那一刻 HTTP `act(doc, { approve })` 仍是 200、直接进 S2。用户被劝去刷新，刷完发现门禁本来就开着。
  - `lib/flow.js` 新增 `autoBlockedOf(flow)`，实现即 `gateDiagnosticOf(flow, flow.gateBlockers)`，与阶段、轮次对齐。**刻意不重读 `flow.gateMode`**——用户随时可切，切回 manual 后清单还在，按它判断会让界面改口。
  - `lib/index.js` 的 `doc.interrupted` 与 `gate.interrupted` 各加 `&& !autoBlocked`，`viewOf` 顶层新增 `autoBlocked`（与 `gateBlockers` 同一对象），`statusTool` 改读 `autoBlockedOf`——Agent 与界面同源。`lib/client.js` 新增 `AutoBlockedNote`，`GateModeToggle` / `DocCard` / `gateBlockedReason` / 门禁页脚四处统一读 `view.autoBlocked`。
  - **真中断不动**：auto 档根本不走 `gates.wait`，不可能出现 timeout / superseded / aborted；manual 档下 `gateBlockers` 从不被写，`autoBlockedOf` 恒 null，判据与今天完全一致。
  - 测试：`test/gatemode.test.mjs` 新增 2 条（阻塞不算中断，且 `autoBlocked.items` 与 wait 返回的 blockers 逐条相等、阻塞态下仍能批准进 S2；手动取消仍报中断），gatemode 27 项全通过。全量 38 套 PASS。
  - 实测：C5 / D7 角度声明 `coverage: 'uncovered'` 却判 pass → `needs-revision`；退出码矛盾同样被拦。
## 0.3.20

- 结束之后状态跟着结束（R1）。结束态只释放了守卫，没释放状态：`view()` 与 `viewOf()` 把 `active` 写死 true，那个字段真实含义只是「本会话有流程对象」，于是 A4 走完仍 `active: true`，A5 放弃后 `active: true` 与 `stage: 'S2'`、`finished: true` 三个字段互相打架。Agent 读到 `active: true` 会以为自己还有一条流程在跑，用户在工作台上看到的是「还在 S2」。
  - `view()` / `viewOf()` / `status` 的 `active` 一律由 `isLive(flow)` 计算。结束后 `view.stage` 输出 `null`，真实阶段留在新增的 `endedStage`；导出报告按 `endedStage ?? stage` 取，别拿 `null` 去撞 routes 的阶段校验。`status` 的 stage 输出 `'-'`，`stageLabel` 区分「已放弃 / 已超时 / 已结束」。
  - `lib/client.js`：空流程分支区分结束态，阶段条与阶段说明取 `endedStage`。
  - 测试：新增 `test/r1-terminal.test.mjs`（通过 / 放弃 / 超时 / 重开四条真跑链路），接入 `scripts/run-tests.mjs`；host / integration 五处旧断言按新语义改并写明原因。全量 38 套 PASS。
  - 实测：C1 / C2 结项与放弃后 `view.stage` 为 `null`、`finished: true`、`flowgate_status` 读 `active: false`、`stage: '-'`。
## 0.3.19

- 冷恢复也能看见重叠目录的活流程（W2b-3）。0.3.16 把库搬成整机一个，为的是让「这片目录上有没有别人在跑」有个确定的地方可问；但两道闸（启动闸与提示条）问的仍是 `this.flows`——宿主重启后内存是空的，父目录那条流程只要还没被 `hydrate` 进内存，子目录就能照常启动，反方向同理。这一版把这道缝补上：不再沿祖先链逐层扫目录，而是按 `live=1` 问一次库。
  - `lib/sqlite-store.js` 新增 `readLiveStoredFlows()`：`SELECT id, cwd, session_id, json_extract(body,'$.title'), json_extract(body,'$.stage') FROM flows WHERE live=1`。**不取 `body`**——一条快照可能几百 KB，而界面每 1.5 秒（`POLL_MS`）问一次。`json_extract` 遇坏 JSON 会直接报错，所以先用 `json_valid` 挡一道：坏行按「不知道」返回 null，一条读不出来的流程不该让目录闸整个失灵。
  - 新增索引 `flows_live ON flows(live)`。`WHERE live=1` 没有 `cwd_key` 前缀，用不上 `flows_cwd(cwd_key, live)`。`live` 只有两档，这个索引之所以值得建，是因为活流程本来就少（通常 0–3 条）——它筛的是「极少数」这件事，不是「一半」。
  - `lib/index.js` 新增 `blockersUnder(cwd)`：先取内存里的 `flowsUnder(cwd)`，再补库里 `directoriesOverlap` 命中且 id 不在内存的那些，按 id 去重后仍按「同目录 → 上级 → 子目录」排序。`workspaceHint` 与 `start` 都换成它。
  - **查到的流程不塞进 `this.flows`**：它们没经过 `repairFlow`，而 `loaded` 是按目录记的，塞进去等于把一条半修复的流程冒充成「已载入」。代价是它没有视图可读——`flowSummary` 走 `this.view()`，对不在内存的流程返回空视图，硬拼 `view.progress.stageIndex` 会直接抛错。所以另给一条 `storedSummary(row)`，只出 `sessionId` / `title` / `cwd` / `stage` / `label`；活动与验收台账一律不给，那些对一条没载入的流程本来就没有答案。
  - 界面一个字节没改。`blockedBy` 非空时「开始需求分析」按钮本来就不渲染（W2b-2 落地时就是这样），冷恢复后拿到的 `blockedBy` 与热态同形，于是「给了按钮、点了被拒」这条裂缝在重启后也不出现。
  - 测试：`host` 套件补三条——重启后子目录仍看得见父目录那条（`neighbors[0].relation === 'ancestor'`、`blockedBy` 同时出现）、重启后子目录启动仍被挡（409 + `workspace-busy`）、反方向父目录也看得见子目录那条。
  - **诚实代价**：每轮询多一次带索引的轻查询；库不存在时 `withDatabase` 的读路径直接返回 `null`，连库都不建。另外库里 `live=1` 但会话已经打不开的流程会一直占着这片目录——`live` 只在正常结束或 `flowgate_cancel` 时置 0，而放弃必须在原会话里操作。本单不做自动清理：自动判「这条死了」比挡住用户更危险；出路是界面上的放弃按钮，或者换一个不相干的目录。
  - 顺带修了一批用例的夹具：目录闸跨目录生效之后，用例块之间不能再共享同一个祖先目录——上一块留下的活流程会挡住下一块在它的子目录里启动。新增 `workspace(label)`，每个块拿一个独立临时目录、`process.on('exit')` 统一清；`G07 已结束最近流程的持久化边界` 的 `endedCwd` 也挪到 `ws` 之外（它原来刻意开在活流程的子目录里，正是旧行为允许、新行为该拒的那种）。全量 37 套 PASS，`host` 519 项。
## 0.3.18

- 写不进去就不算做完（W2b-0c-2）。0.3.17 补的是「等一等、把话说清」，这一版动的是顺序本身：以前 40 个调用点里有 23 处先改内存再去落盘，落盘失败时内存带着没存上的进度继续跑，重启才发现在哪个点上丢的；剩下 17 处顺序没错，但失败也只写一条 `persistError` 就继续往下走。现在统一成一条规矩——**先落盘、再进内存，落不下去就抛错并暂停流程**。
  - 23 处逐条搬进候选副本（`mutate(next, ...)` 里只碰 `next`）：`decisions.js` 3 处、`flow.js` 3 处、`index.js` 7 处、`routes.js` 7 处、`subagents.js` 3 处。改完 `applyChange` 这个名字在 `lib/` 下彻底消失。
  - 新增 `commitStrict(flow, mutate, what)`：失败抛 `storage-failed`，`what` **必填且不给默认值**。给不出「哪一步没存上」这句话，说明这个调用点自己也没想清这次写盘意味着什么——留个默认值，下一个调用点只会照着抄一句空话。
  - `applyChange` 改名 `applyBestEffort(flow, mutate, why)`，第三参同样必填，只留 7 处：`decisions.js` 4 处（门禁回执、被拦下的产物、门禁被拒的账、评审缺陷清理）、`index.js` 2 处（工具拒绝计数、冷恢复修补）、`subagents.js` 1 处。两处最危险的写了长注释——`index.js` 的 hydrate 里抛错会让整个工作区起不来（用户连 `status` 都读不到），`subagents.js` 的 catch 里抛错会顶掉真正的原始错误（子代理崩了 / 被取消 / 超时才是用户要知道的那一条）。
  - 启动顺序改成先盘后内存：`createFlow` → `commitStrict`（发 `flow_started`）→ 成功才 `this.flows.set`。写不进去时这条流程压根不存在，用户看到的是「没启动」，而不是一条重启就消失的幽灵流程。
  - 失败之后的收尾统一在一处：`pauseAfterStorageFailure` 只认 `storage-failed`，把流程停下来（`pauseReason: 'storage'`）并把「哪一步没存上」补进文案。工具入口由 `withStoragePause` 包一层、HTTP 动作入口在 `routes.js` 的 catch 里接同一套——33 个调用点各写一遍暂停，迟早漏一处，而漏掉的那一处就变成「报错了、流程却还在往前跑」，比不报错更糟。
  - 暂停位本身也写不进去时，**内存里直接置位**：只报错不暂停等于让流程继续跑，用户会以为那一步没生效于是重试，而内存里已经改了一半。代价是它撑不过重启，所以文案直说「重启 DSH 后这条流程会回到未暂停状态」。
  - 落盘失败时不再往 `status` 上挂 `persistError`：这一笔的错误已经当场抛给调用方，再挂一份就成了永远读不完的旧账。`persistError` 从此只服务「允许丢」的那 7 处。
  - **诚实代价**：`appendFindingLedger` 与 `reportAcceptance` 仍在 `commitStrict` 之前改 `flow`——它们属于「写报告时顺手记账」，这一单没动，写盘失败时那部分账会留在内存里。真正的修法是让它们也产出候选副本，那要改 `lib/findings.js` 的签名，留到下一单。另外同步落盘意味着一次真故障会让这次工具调用阻塞到重试预算用完（0.3.17 的 1200 毫秒），这段时间里界面轮询也拿不到新状态。
  - 测试：`n08` 的 `persist` 换成显式的 `applyBestEffort(..., 'N08：验证写盘失败之后的列表与磁盘一致性')`（这套用例验证的正是「失败之后列表与磁盘还对不对」，所以它必须允许失败）；`flow-config` 的 `applyChange` 改 `commitStrict`；`host` 那条写盘失败用例按新语义重写——从「返回 200 并记一笔 `persistError`」反转成「409 + `storage-failed` + 流程当场停下 + 恢复后账要清干净」。全量 37 套 PASS，`host` 516 项。
## 0.3.17

- 写不进去的时候先等一等，再把话说清（W2b-0c-1）。0.3.16 把流程库搬成整机一个之后，多写者成了常态；而这一层以前是「等 250 毫秒，抢不到就抛 `database is locked`」，用户和 Agent 都只看到一句实现细节。这一版补上通道与可见性，**不改任何一笔改动的落盘顺序**——那是 0.3.18（W2b-0c-2）。
  - 三处 `busy_timeout` 从 250 提到 **1000**：`lib/sqlite-store.js` 的写路径与清理路径、`lib/hub.js` 的名单锁。以前名单等 250、流程库等 250，而它们挨着写；现在一起改，等锁的耐心不该一个样。1000 这个数的依据是它仍在界面轮询周期（`POLL_MS = 1500`）之内——覆盖一次正常争用，又不让一次真故障把界面挂住两秒以上。
  - `saveFlow` 只对 `SQLITE_BUSY` 重试三次（50 / 150 / 300 毫秒，总预算 1200 毫秒），并且**只包 `BEGIN IMMEDIATE` 那一段**：抢不到锁时事务根本没开，重来是安全的；把整段包进去，回滚语句会在没有事务的情况下再抛一次，把真正的忙错误盖成「不能回滚」。落盘链是同步的，重试用 `Atomics.wait` 睡，不把同步 API 改成 async——那要动四十多处调用链。
  - **版本冲突绝不重试**。乐观锁不匹配意味着「另一个宿主已经改过」，再试三次还是旧版本，只会把「请重新载入」拖后一秒。两个错误码因此分开：锁占满仍失败是 `storage-busy`（稍等再试），版本不匹配是 `storage-conflict`（必须重新载入）。
  - 码只透传自家的两个。Node 的 sqlite 会给每个错误挂 `err.code = 'ERR_SQLITE_ERROR'`，那是实现细节；直接往外传，「code 是流程存储的语义标签」这条契约就废了——调用方没法靠它分支。`lib/write.js` 加了一份两元素的白名单。
  - 暂停开始记原因：`flow.pauseReason`（`user` / `storage`）。`pausedSummary`、界面暂停横幅、阶段提示三处按原因分岔——用户主动暂停仍是「恢复后先做：X」，存储失败改成「状态写盘失败，当前进度可能没存上。先确认存储可用（磁盘空间 / 权限 / 另一个宿主是否卡住），再恢复」。同一句「恢复后先做」用在两种场景上，等于让用户在不知道出了什么事的时候继续往前走。
  - `flowgate_status` 补 `pauseReason` / `persistError` / `persistProblem` 三个**可选**字段，并在 `summary` 里有值时多念一行。报告 N05 说的就是这件事：`viewOf` 早就在算 `persistError`，但 output schema 不收，Agent 读不到——「当前进度只存在内存里，重启会退回上一次成功保存的状态」这句话，以前只有界面看得到。三个字段都不进 `required`：没有告警时伪造一个空对象，等于教 Agent 去读一个永远为空的信号。
  - 测试用 worker 线程持锁，不是子进程：主线程在 `saveFlow` 里同步阻塞，只有独立线程还能把锁放掉。四条实测——占 400 毫秒 → 等到即成、不留 `persistError`；占 1150 毫秒 → 越过第一次 `busy_timeout` 又落在总预算内，证明重试真的生效（这一条是重试逻辑唯一的直接证据）；占 3000 毫秒 → `storage-busy` 且耗时落在 1000–2000 毫秒之间；版本冲突 → `storage-conflict` 且 500 毫秒内返回。宿主套件另补三条：主动暂停的原因是 `user`、写盘失败进 `summary`、恢复后不留下上次的暂停原因。
  - **诚实代价**：1200 毫秒的重试预算意味着一次真故障会让界面卡住一个轮询周期多一点。这是同步存储的固有代价，写在这里而不是藏起来。另外重试只覆盖「锁被占」，磁盘满、权限错、库损坏仍然一次就失败——它们重试也不会好。
## 0.3.16

- 流程数据不再跟着项目目录走（W2b-0b）。0.3.15 把读侧收成一套，但那一套仍写在每个项目的 `.dsh-flowgate/` 里——于是「这片目录上有没有别人在跑」只能靠翻文件夹猜，子目录这一半从机制上查不到。这一版把库搬到整机一个位置：`storeRoot() = DSH_FLOWGATE_HOME || ~/.dsh-flowgate`，`hub.json` 与 `flowgate.sqlite` 同处一室。
  - 三张表都补 `cwd` / `cwd_key` / `session_id` 与索引：`flows` 加 `flows_cwd(cwd_key, live)`，`audit` 加 `audit_cwd(cwd_key, seq)`，`ward_history` 加 `ward_history_cwd(cwd_key)`。`cwd_key = compareKey(resolve(cwd))`（Windows 上大小写折叠），逻辑隔离靠它，不靠目录结构。
  - `live` 做成**真实列**而不是读的时候现算：`finished === true || cancelled === true ? 0 : 1`。它只用来筛候选集、不裁决任何事——裁决仍然读 `body`。做成一列是为了让 `flows_cwd` 这个索引真的能挡住全表扫。
  - `cleanupStoredRows` / `deleteCleanupStoredRow` 补目录过滤，这是**硬伤修复**：单库之后全表扫会把别的项目的终态流程一起删掉。那个硬伤在「一个库只装一个项目」时看不出来，正是搬库把它照出来的。
  - `lib/sqlite-store.js` 整份重写，且**不新增任何本地 import**：`scripts/verify-layers.mjs` 的 `ALLOWED_EDGES` 只允许它依赖 `revisions.js`，所以 `DATA_DIR = '.dsh-flowgate'` 在文件里自己写一份字面量，注释写明为什么不从 `store.js` 引。分层白名单不是形式主义——存储层一旦能读配置，它就会开始替判定做决定。
  - `lib/hub.js` 的 `hubRootDir()` 改为复用 `storeRoot()`，`hubSnapshotSignature()` 不再把 `flows/` 目录拼进签名。名单和流程库挨着放，两处各自算根只会算出两个答案。
  - 目录不可写时明确报错，**绝不回落项目目录**：`EACCES` / `EPERM` / `EROFS` / `ENOTDIR` / `EEXIST` / `SQLITE_CANTOPEN` 一律转成「无法创建流程库目录 X：请检查该目录是否可写，或设置 DSH_FLOWGATE_HOME 指向可写目录。」回落会让用户以为数据存上了，而它其实散在某个项目里。
  - `scripts/run-tests.mjs` 与 `scripts/node-test.mjs` 给每个套件注入独立的 `DSH_FLOWGATE_HOME`（`mkdtempSync`，跑完删）：单库之后所有套件共用一个真实 home，测试数据会互相污染，还会往用户自己的 `~/.dsh-flowgate` 里写。
  - **诚实代价**：整机只有一个库，就只有一个坏了全家都没了的地方，备份要按这个位置做而不是按项目做；旧数据不自动接管，此前散在各项目 `.dsh-flowgate/` 里的流程不会出现在界面上。这是「不做迁移、不做水位表」的同一个决定——现在只有封闭开发阶段的一份数据，为它写一套迁移是把复杂度永久留在代码里。
## 0.3.15

- 盘上只留一套流程数据来源（W2b-0a）。库已经把快照与审计都收下了，但读侧还留着两条旧路：`flows/*.json` 一份、`flows.jsonl` 一份，读的时候要和库合并、按 id 去重、再决定信哪一份。**这两条旧路的写侧早就没了**——`flowFile()` 只剩清理里一处调用，`appendFileSync` 只剩一个没人用的 import。也就是说，那一层「两份说法不一致怎么办」的代码，防守的是一件不会再发生的事。这一版把它整个删掉：净减 142 行，行为零变化。
  - 删三个读函数：`lib/store.js` 的 `loadFlowsFromDisk`（扫 `flows/*.json`）、`lib/events.js` 的 `readEventLog`（读 `flows.jsonl`）、`lib/store.js` 的 `readCleanupLegacy`。`lib/store.js` 的 `flowFile` 与 `cleanupFileSignature` 跟着一起走。
  - `readSnapshots(cwd, problems)` 收成单源：一次 `readStoredFlows`，再逐条 `migrateSnapshot`。**`migrateSnapshot` 保留**——它管的是快照代数（`STEPS`），不是旧文件格式，未来还要用。`readEvents(cwd)` 同样收成单源：库里的审计行序列化后交给 `summarizeEventLines`。
  - `summarizeEventLines(lines)` 留下并升级为读取侧唯一入口：它按 `EVENT_TABLE` 给每条记录补 `status` 与 `label`，是能力不是兼容层。以前它只服务「文件里读出来的行」，现在谁把行喂进来都行——数据从哪来不再是它的事，它只回答「这条记录现在还算不算数」。
  - 清理路径的三条 legacy 分支一起删：`scanCleanupSnapshots` 不再走 legacy / alias / blocked 三支，只列本目录库里的行；`deleteCleanupSnapshots` 去掉 unlink 旧文件的分支与「部分成功」的记账（`deletedLegacyFiles` / `deletedLegacyOnlyFlows` 两个字段随之消失）。只剩一个后端之后，删除要么全落在同一个事务里、要么一行都没动，调用方也就不必再念「本次已移除 N 个旧快照文件」。
  - 边角收干净：`hubSnapshotSignature` 不再把 `flows/` 目录拼进签名（旧 JSON 不再被读，算进去只会白触发重扫）；`sweepDrafts` 只扫 `.dsh-flowgate/tmp`，`flows/tmp` 那条路径已经没人写；`lib/index.js` 的导出面用 `summarizeEventLines` 顶替 `readEventLog`。
  - 文档与注释里「flows.jsonl / flows/*.json 保留只读兼容」这类说法一并改掉。旧文件插件**既不读也不删**——留在磁盘上等用户自己决定；「不再使用」比「顺手清理」少一次误删的机会。
  - 测试全部改写，没有一条被删除或跳过：`test/events.test.mjs` 两条改测 `summarizeEventLines(lines)`，直接把行数组喂进去（能力一点不少）；`test/snapshot.test.mjs` 三条改成往库里种同样三份残缺/未来版本/坏 JSON 的行，「冷恢复只读旧 JSON 和 JSONL」整条反转成「旧格式躺着也不读、不删、不建库」，「清理保留未知影子」反转成「清理只认本目录库里的终态行」；`test/host.test.mjs` 的 hub 用例全部改走库（24 条库里行 + 2 个旧 JSON 影子只证明它们不被读），AC6 残缺快照改往库里种，G26-2 的草稿箱路径改到 `dataRoot/tmp`。
  - **诚实代价**：旧数据不会被自动接管。装了这一版之后，此前只写在 `flows/*.json` 里的流程不会出现在界面上——它们在冻结之前也没有可读的库记录。这是 W2b-0b「不做迁移、不做水位表」的同一个决定，理由也一样：现在只有封闭开发阶段的一份数据，为它写一套迁移是把复杂度永久留在代码里。
  - 下一单 W2b-0b 把这个库从「每个项目目录一个」搬到整机一个（`cwd` / `cwd_key` 列 + 索引），顺带修 `cleanupStoredRows` 全表扫的硬伤——那个硬伤今天看不出来，正是因为一个库只装一个项目。
## 0.3.14

- 界面在动手之前就把话说清楚（W2b-2，可见层）。0.3.13 守住了「同一片目录只许一条活流程」，但只有服务端知道：用户在同一个项目里另开一个会话，照样看得到「开始需求分析」，填完需求点提交才被 409 弹回来——拦是拦住了，可用户是撞上墙才知道有墙，提示条还写着「从需求分析开始新流程」，等于鼓励他去做一件注定被拒的事。
  - `workspaceHint()` 新增 `blockedBy`：本会话没有活流程、而这片目录上有别人在跑时，它是挡路那一条的精简版（`sessionId / title / stage / label / relation / cwd`），否则为 `null`。挑哪一条由服务端决定——`flowsUnder` 已经按「同目录 → 上级 → 子目录」排过序，界面不再自己挑，免得两边口径分叉。
  - `flowSummary()` 补 `title` 与 `cwd`。以前摘要里没有标题，提示条只能显示「未命名需求」；也没有目录，说不清它到底在哪一层。两样都缺时，「为什么不能启动」就是一句空话。
  - `workspaceBusyError` 的 `blockedBy` 补 `label`，与 `workspaceHint().blockedBy` **逐字段同形**：界面只认一种结构，不必两处兼容。同一条事实两副面孔，迟早有一处忘了跟。
  - `lib/client.js`：`blockedBy` 存在时不渲染启动入口（点了也是 409，不如不给）；`blockedReason` 多一档，把「谁挡的、在哪个阶段、和我的目录什么关系、下一步怎么办」一次说完，`StartPanel` 因此把提交按钮置灰并给出原因；提示条那句「同目录另有流程」按 `relation` 改写成「和你同一个目录 / 在你的上级目录 / 在你的子目录」。
  - 分工写死在字段上，不再靠注释自律：`flow` 只认本会话（G07 不许动），`blockedBy` **只决定启动闸**，永远不许参与阶段渲染。0.1.23 那次的误伤就是拿同一个字段兼管两件事——同一个 `flow` 既渲染阶段又决定按钮，B 会话于是看到 A 的阶段。这一版把两件事拆成两个字段，各自只有一个用途。
  - **不做**：`lib/guard.js` 一个字节没改；`workspaceHint.flow` 的归属规则没动；不做冷恢复。另外 0.3.13 里说「`flowgate_start` 的 output schema 补 `blockedBy`」——复查后决定**不加**：启动被拒走的是抛错路径，output schema 约束不到错误，Agent 从错误文案里已经读到标题、阶段与目录；给返回值加一个永远为空的字段，只是多一处要维护的假接口。
  - 测试侧一处必然的反转：`test/client.test.mjs` 的「邻居不挡这个会话开自己的流程」在新口径下是错的，改成「挡住启动入口、提示条说清关系」；另补三条——关系三档文案、`blockedBy` 为空时按钮照给且不念邻居、`blockedBy` 存在时对话框提交按钮置灰。`test/host.test.mjs` 补 `blockedBy` 与 `neighbors` 的标题/目录断言。没有用例被删除或跳过。
  - **诚实代价**：界面靠轮询（`POLL_MS = 1500`），别人刚启动的那一秒半里按钮还在，点了仍会被服务端拒——从「撞墙」变成「极短窗口内撞墙」。另外 `blockedBy` 只看已 hydrate 的流程，父目录那条若还没读进来，界面还是给按钮，仍靠服务端兜住——W2b-3（0.3.15）。
## 0.3.13

- 同一片目录同一时刻只允许一条活流程（W2b-1，G69）。以前 `start` 只按会话拒绝：同一个项目里另开一个会话再启动，两条流程各拿一份清单同时改同一片文件，验收时谁也说不清「这次批准了什么」。现在启动有两道闸，判据不同、说法也不同：会话里已有一条活流程是 `session-busy`，这片目录上已有一条活流程是 `workspace-busy`。
  - `lib/scope.js` 新增四个纯函数：`directoriesOverlap(a, b)` 判两片目录是否交叉，`isUnderPath(inner, outer)` 补上分隔符再比前缀，`directoryKeyOf(value)` 做绝对化与平台大小写折叠，`overlapRelationOf(child, parent)` 回答 `same` / `ancestor` / `descendant`。**不能裸用 `startsWith`**：`/repo` 与 `/repo2` 只差一个字符却是两个项目，这与 G52 是同一类错误——把排版当内容。
  - `lib/index.js` 的 `flowsUnder(cwd)` 从「精确相等」换成 `directoriesOverlap`，每条带 `relation`，并按同目录 → 上级 → 子目录排序。它仍然返回数组，仍然**不是授权来源**：一个会话能改哪些文件只由它自己的清单决定（G07）。名字叫「按目录列流程」，用途只有两个——界面提示与启动闸。
  - `start` 在会话检查之后加目录检查，抛出的错误带 `code: 'workspace-busy'` 与 `blockedBy`（对方的 sessionId / 标题 / 阶段 / 目录 / 重叠关系）。文案必须同时给出「哪条流程」和「下一步怎么办」，只说「不许」等于让 Agent 卡在原地反复重试。
  - `lib/routes.js` 删掉 `action==='start'` 分支里复写的拒绝文案，改由 `service.start` 一处抛出；新增一条透出分支把 `code` 与 `blockedBy` 一起带给界面（409）。同一句拒绝以前有两处能说，改一处不改另一处就会出现两种说法。
  - 被拒时落一条**工作区级**事件 `flow.start_blocked`（`lib/store.js` 的 `appendWorkspaceEvent`：`flow_id` 留空、`sessionId` 记发起方、detail 带 `cwd` / `blockedBy` / `relation`）。不能借挡住你的那条 flow 写——那是把别人的流水弄脏。写盘失败只吞掉这一条审计，不把「为什么不能启动」变成「启动时报错」。
  - `docs/invariants.md`：G07 与 G09 按新口径改写（身份按会话、条数按目录，两件事分开守），新增 G69。
  - **诚实代价写在明处**：这一版只做判定层。界面还不知道 `blockedBy`——同目录有邻居时，「开始需求分析」按钮仍然会显示，点了才被拒；`flowgate_start` 的 output schema 也还没加 `blockedBy`。这些是 W2b-2（0.3.14）。另外 `start` 只看内存里已 hydrate 的流程，父目录里的流程如果还没被读进来就挡不住子目录启动——W2b-3（0.3.15）沿祖先链只读扫描补这一段。
  - 测试侧有一处必然的连带：同一进程里的用例大量依赖「同一个临时目录里连续开好几条流程」，G69 之后这不再成立。integration 与 flow-config 各自补了让出目录的步骤（前者走用户的放弃出口，后者把「采用新版规则层」的那条流程挪到独立目录）。host 的邻居用例按三类分开改写：语义不变的只补 `relation`，子目录隔离类反转成「看得到并因此被拒」，同目录双流程类反转成拒绝并补「前一条放弃后立刻能起」。没有用例被删除或跳过。
## 0.3.12

- 托管凭据的生命周期（W3）：冻结时盖章、退回时作废，而**结项、放弃、超时一个字节都不写盘**。W1 让 `scope.json` 可读；这一版回答它「什么时候失效」，并且保证**失效这件事本身留下证据**。
  - 退回 S1 时旧凭据被盖章：`released_at` 与 `release_reason: 'reopened'`。新凭据一冻结会整份覆盖旧文件（`writeJsonAtomic` 是整体替换，不做字段合并），所以盖章的有效期只是「退回 → 重新批准」这一段，重批之后旧条款只剩历史。盘上永远只有一份有效凭据——两份并存没人说得清哪份算数。
  - 盖章点在事务提交**之后**，不在 `commitFlowChange` 的回调里：四个退回入口（切档、采纳工作区规则、补录命令、门禁点退回，含连退三轮自动改道）全部汇到 `lib/decisions.js` 的 `settleReopenedWard`。写在回调内会出现「凭据已作废、流程还在原阶段」。
  - 覆盖之前先把旧凭据整份落库：新表 `ward_history`（`<cwd>/.dsh-flowgate/flowgate.sqlite`，列 `cwd / flow_id / digest / kind / frozen_at / released_at / release_reason / at / doc`，`cwd` 上有索引）。**必须是表，不能塞进 `audit`**：审计表只能按 `flow_id` + 事件名筛，而「这个目录以前批过什么」要按目录查；`detail` 字段还受 `scripts/verify-events.mjs` 的字段校验约束，塞大 JSON 等于让校验形同虚设。
  - 一条规则管两条路径：凡要覆盖一份尚未盖章的凭据，先归档。所以补录范围（`supplementScopeEntries`）也走这里——它同样整份覆盖 `scope.json`，以前旧条款就那么没了。归档 `kind` 分三种：`supplement`（补录覆盖）、`reopened`（退回作废）、`reapproved`（已盖章的旧版被新批准替换）。追加不去重：同一份清单批两次本身就是事实。
  - **归档失败不影响新凭据建立**：归档是尽力而为，独立写入、不进事务、绝不抛出。但失败必须可见（判据 2）——记进 `flow.wardFailures`、首次落一条 `ward.degraded` 审计、由 `flowgate_status` 念出来，写明「已发出的授权不受影响，但那一版凭据在历史表里缺了一行」。诚实代价：归档失败时旧条款真的没了，只剩 `scope.frozen` 事件里的 `files` / `commands`。
  - 落盘位置刻意分层：`lib/sqlite-store.js` 只做纯存取（白名单只认 `revisions`），「该不该归档、算哪种 kind」留在 `lib/decisions.js`；`lib/ward.js` 也不碰归档——`scripts/verify-layers.mjs` 限定它只依赖 `provenance / revisions / scope / store`，读写器一旦认识判定，就会替判定做决定。
  - 结项 / 放弃 / 超时三条路径**照旧只调 `releaseScope` 改内存快照**，盘上凭据原样留着：那是 W4「结束托管」的活，也是这一版最重要的「不做」。`repairFlow` 冷恢复同理——内存态要对，但不能因此写盘改凭据，否则重启前后行为不一致。
## 0.3.11

- 落一块地基，先不接判定：托管凭据的读写器（W1）。这一版**没有改变任何一条授权判定**——`lib/guard.js` 的 `scopeDenial`、`lib/index.js` 的 `executionDenial` 一行没动，今天的行为与 0.3.10 完全一致。它做的是一件事：让 `.dsh-flowgate/scope.json` 从「写出去就不再看」的留档，变成**可被读回、可被分类、可被核验**的凭据。以前这份文件全目录只有一份、写入是整体覆盖、读完即弃；流程一结束、放弃或超时，护栏连同授权一起消失。要让授权跟着目录而不是跟着会话走，第一步是有人能读懂这份文件——而「读不懂怎么办」只能有一个答案，不能由每个调用点各自决定。
  - 新增 `lib/ward.js`：`wardFile(cwd)` 收敛路径出处（写侧 `lib/decisions.js` 的 `commitFrozenScope` 也改成调它，不再自己拼一遍 `.dsh-flowgate`）；`readWard(cwd)` 返回 `{ok, doc}` 或 `{ok:false, reason}`，reason 分三种：`missing`（没有凭据）、`corrupt`（文件在但读不出凭据：坏 JSON、或缺 `warded` 格式位）、`unreadable`（权限、被目录占位、过大）。**三种必须分开**：第一次用这个目录不能被判成「凭据损坏」，而「读不出来」也不等于「没人写过」——把两者混成一个 has/not 布尔，就是让「不知道」悄悄变成「没问题」。
  - `lib/store.js` 补 `readJsonFile(file, limit)`：先 `statSync` 查大小再读，超限返 `TOO_LARGE`。守卫路径上卡死比拒绝更糟，所以读侧有上限；错误按 errno 分类透出，不再每次调用点各写一份 try/catch。
  - 落盘形态加三个字段：`warded: true`（格式位，不是状态位）、`released_at`、`release_reason`。三者都必须被 `frozenTermsOf` 剥掉、不进 `flow.scope.data`——指纹只盖用户批准过的条款（G23）。这里保持「剥壳」而不是「挑字段」：漏剥元数据会让指纹随时钟漂，多剥条款则等于取消约束不需要重新批准，两个方向都是判据 1 的破口。
  - `releaseWard(cwd, {reason, at})`：解除托管只盖章、不删条款，`files` 与 `commands` 一个字都不动——事后要判断这个目录能不能信任，靠的就是这一份。原因为空拒绝执行（解除是给未来的人看的，没理由的解除不是证据）；重复解除幂等，不改已记下的时刻。
  - `wardDigest(doc)` 复用 `lib/provenance.js` 的 `stable` 做稳定序列化后取 sha256，只盖条款。
  - 诚实代价写在明处：这一版单看**没有任何用户可感知的变化**，这是刻意的——它保证的是后面八张单子（W2 起真正按目录生效）不会各自解释「读不出来」，从而把授权分叉成随机性。另有一处必然的代价：改造之前落下的 `scope.json` 没有 `warded` 位，W2 上线后会被判成「不是托管凭据」，需要重新批准一次 scope。这不是兼容债，是不替用户补签一次字。

## 0.3.10

- 修复：内联执行与 `--output` 被拒之后，不再只有一句「请改用读取工具」（G68）。这一条属于**体验**，不属于方向——判定一个字没动，「解释器内联与 `--output` 在任何阶段、任何授权下都不会被放行，也永远录不进 `scope.commands`」这条边界照旧，改的只是被拒之后 Agent 读到的内容。以前 `node -e` / `python -c` 撞上的是同一条判定，读到的却只有一句「请改用读取工具（read / ops_grep / ops_stat）」：它说清了「不行」，没说清「不用跑也能得到结论」，于是 Agent 只知道自己被拒，然后换个写法再试一遍——实测里这条与 `run_code` 解析失败是同一类耗时项。现在两类逃逸分开措辞，理由不是危险等级不同（两类都是任意代码执行），而是出路不同：
  - 内联执行：先说清「先确认这一段是不是真的需要跑」——核对返回值读源码就够，语法检查用 `node --check <文件>`（它在只读白名单里，四个阶段都放行）；再说清即使跑起来，这里得到的结论也当不了验收证据（只读命令永远被授权，按 G44 不构成证明），S1 / S3 求值的收益是零、代价是把任意代码执行权交出去；确实要跑就写进 `scope.commands`，由用户批准 scope 时一并过目，到 S2 / S4 执行。
  - `--output`：说清这一段的目的是留下文件内容而不是执行这条命令，出路是 read 与 edit / write——它们按冻结 scope 逐个目标核对，而 `--output` 绕过的正是那道核对。
  - 四处出口共用同一份说法：主 Agent 的 `shellDenial`、只读子代理通道、`flowgate_commands` 的补录校验、以及清单条目在提交时的体检。以前补录与体检只能回半句「永远不会被放行」，用户看不出「换个写法也没用」与「不做这件事也有路可走」其实是两件事。
  - 诚实代价写在明处：文案变长不等于 Agent 会照做，它仍可能再试一次；这条改动保证的是「拒绝给的是可核对的坐标而不是一句缩写」（判据 4），不是「Agent 一定不再走弯路」。

## 0.3.9

- 修复：未登记工具被默认拒绝之后，这件事用户看得见，Agent 也有话可说（G67）。以前遇到不认识工具的 Agent 只拿到一句「只读工具请登记进 `lib/index.js` 的 `PASSIVE_TOOLS`」——那个常量在 `lib/guard.js`，而且 Agent 本来就不能改插件源码，等于让它去撞一堵墙；同一句还把一个出口（工作台 → 阶段设置 → 只读豁免）说成了两条路。现在：
  - 拒绝文案只说现在能做的事：这是默认拒绝、不是越界（scope 没问题），换参数与重试都没用，唯一的出口是把工具名与理由交给用户。
  - 每次拒绝记进 `flow.toolDenials` 并在 `flowgate_status` 露出；首次落一条 `flow.tool_denied` 审计，重复被拒只累加次数，不刷流水。
  - 工作台「只读豁免」按未决优先列出本流程被拦过的工具、次数与 Agent 的理由，一次点击就能「放行」或「维持拒绝」。
  - Agent 用 `flowgate_allow_tool` 递交名字与理由（落 `flow.toolAllowRequests`），这只算表态：`toolAllowlist` 只在用户点按钮时被写入（`decideToolAllowlist`）。与 G58 同一条边界。
  - 默认拒绝本身没有放宽：插件不认识一个工具，就没有证据说明它不会写盘——把它直接放行才是扩大 Agent 的能力面。
  - 另外把 `flowgate_commands` 与 `flowgate_allow_tool` 补进只读登记表：这两个是 Agent 侧的表态通道，通道自己先被默认拒绝拦下过一次。
## 0.3.8

- 修复：转发语句解析失败时，报错不再只有一句通用骨架（G66）。`run_code` 只接受 `await tools.x(严格 JSON)` 或 `Promise.all` 并行形状，但解析器十来处失败路径全是裸 `return null`，守卫于是只能回一句「仅允许……其他操作请直接调用已登记的工具」。这句话对「单引号键」「字符串里带了真实换行」「前面多了一句赋值」一视同仁，Agent 只能逐条换写法试——实测里这是最耗时的项，而且与业务无关。现在每条失败路径带诊断码与偏移量，拒绝文案给出四件事：为什么（哪一类写法）、在哪（第几行第几列 + 那一行原文 + 插入符）、这一类怎么写才合法、以及允许形状总述；兜底分支原样带 JSON 解析器的报错位置，不做猜测。源码里另有一行本身能通过解析时，附一句「第 N 行已经合法，把它单独放进 code」——只在候选真的能解析时才说，避免照着错话改。判定一个字没变：能放行的照样放行，被拒的照样拒，诊断只解释原因。

## 0.3.7

- 修复：同一目录的两种写法不再被当成两个目录（G65）。链接、junction、Windows 8.3 短名与盘符大小写都能指向同一个位置，而 `executionDirectory` 以前把「请求的写法 ≠ 实际位置」直接判成错误，于是 `packages/alias` 这种别名目录里的命令永远跑不了——它明明就在流程根之内，Agent 却只读到一句「实际位置与请求的路径不一致」。现在越界仍只按「实际落在哪」判（别名指向根外照样拒），写法差异降级为可核对的痕迹：审计同时记 `dir`（实际位置）与 `requestedDir`（请求写法）并附一句说明，拒绝回执把两种写法都念出来；命令清单的目录后缀两种写法都算命中，因为 realpath 已经证明它们是同一个目录。这不是放宽授权——`[packages]` 不覆盖 `packages/web` 那条边界照旧，两个 key 指向同一目录时本就不存在多授权。

## 0.3.6

- 修复：探测不到工作目录时，流程根不再假装被核验过（G64）。G54 要求流程根等于 Agent 的实际工作目录，可这个比对要问宿主；问不到时（宿主抖动、通道缺失）代码只能把它当成「不知道」，然后照旧用会话绑定目录启动——回执、状态与结项证据里看不出这一条流程的根到底核没核过。现在把这一位记在流程上：启动回执与 `flowgate_status` 明说「这次没能确认你的工作目录，两者是否一致未经核验」并给出切回去的动作，结项证据里写 `rootUnverified: true`。没有把它改成拒绝启动：探测失败是宿主的状况，不是 Agent 做错了什么，把「不知道」判成「有罪」会让人在宿主抖一下时丢掉整条流程。代价写在明处——这一位证明的是「没核验过」，不是「核验过没问题」，真正保证一致仍要靠 G54 的那次比对。

## 0.3.5

- 修复：判「没问题」的评审角度必须有本轮读取痕迹（G63）。评审报告是 Agent 自己写的，「真读过、确实没问题」与「一个文件都没打开就报没问题」在账本上曾经是同一行——而手工评审又是无人值守时唯一会走的那条路。现在 S3 阶段每次被守卫放行的读取（`read` / `ops_read_files`，以及 `cat`、`head`、`tail`、`wc` 的位置参数）都记进本轮评审的痕迹，交件时一个必读文件都没读到的 pass 角度会被退回，并给两条出路：先补读，或按 `coverage: "uncovered"` 如实记为未覆盖。只判 pass 的角度——已声明未覆盖的、报了发现的、`blocking` / `advisory` 的都不追痕迹；读到一部分只附一句提示，不拦门禁。痕迹只取放行的调用，被拒的读取不算；进入 S3 与退回重来时清空，上一轮的痕迹不能替这一轮免检。诚实代价写在明处：痕迹证明的是「打开过」，不是「读懂了」，为了过体检而翻一遍同样能留下痕迹——它挡住的是零成本的口头通过，不是刻意的敷衍。

## 0.3.4

- 修复：验收步骤里点名文件不再一律算「要改」（G62）。以前 `when` / `then` / `procedure` 三段拼起来、见到带斜杠的路径就算 scope 缺口，于是「运行 npm test 并检查 test/slugify.test.js」被判成要改测试文件。S1 的缺口会直接退回提交，Agent 面前只剩两条路：改措辞，或把测试文件塞进 `files_expected_to_change`——后者正是为了过体检而扩大写权限，和 scope 的初衷相反。现在只从 `procedure` 取路径，按标点切分句，只收含变更动词的分句（「不改动 test/x」这类否定说法不算），`when` / `then` 是行为描述，不再参与判定。缺口文案同时念出触发它的原句，并说清两条出路：只是读来核对结果就换成「检查」「查看」「核对」；确实要改就补进 `files_expected_to_change`。判定的诚实代价写在明处——它押在 procedure 措辞上，把「改夹具」写成「检查夹具」能绕过这条体检，但绕不过实际权限：S2 写 scope 外文件照样被拒，只是发现从 S1 推迟到 S2。

## 0.3.3

- 修复：写工具被 scope 拒绝时，理由从「一句话 + 清单」变成能自我纠正的坐标（G61）。以前越界目标经归一化会以绝对路径出现，而 scope 条目是相对流程根的，于是同一个文件在相邻两行里写成两种样子——「不在冻结 scope 内：D:/Projects/x/src/slugify.js」与「scope 声明的文件：src/slugify.js」——看起来像两个文件，Agent 只会换个写法再试一次，而真因往往是流程根根本不是它以为的那个仓库（G54）。现在拒绝理由同时念出「你请求的目标」原样与「流程根目录」绝对路径，scope 里有同名条目时点破它相对流程根落在别处，并指向 `flowgate_status` 的 `cwd` 去核对。判定结果一个字没变：越界仍然拒绝，越界目标仍然以绝对路径呈现（P0-4），没有把权限放宽成「按文件名匹配」。

## 0.3.2

- 修复：命令清单的「这条命令能跑吗」不再只看脚本名（G60）。`npm run build [packages/web]` 以前只读根 `package.json`，monorepo 里一条完全正确的命令会被判成「脚本不存在」并退回 S1，而 Agent 无从反驳——它写的是对的。脚本名对得上时也不看它指向什么：`test: "node scripts/run-tests.mjs"` 里的文件被删了，静态体检照样全绿，S2 第一次跑才炸。现在按条目自带的目录后缀读对应目录的 `package.json`，并核对脚本体第一段命令点名的路径是否存在；只解析首段、只认登记过的解释器，不追 `&&` 链也不展开环境变量——边界比覆盖重要，多猜一层就多一类把正确命令判错的误报。S1/S3 拒绝变更性命令时同时补上出口：说明静态体检已经核对过什么、现在还能只读核对什么、确实要跑该走哪条路，不再让 Agent 靠换一条命令重试。

## 0.3.1

- 修复：接受缺口结项改为「有人真的看过」才成立（G59）。以前 `/api/flowgate/action` 只要带上 `acceptUncovered: true` 就能以例外结项，任何本地进程都能替用户签下「已明确接受当前报告的缺口」；缺口理由也只判非空，「退了很多次了」同样能进账本，而那本账是这条流程唯一的事后复盘凭据。现在：
  - 视图渲染缺口确认区时签发一次性票据，绑定当前门禁号、当前测试报告号与当前缺口集合，任一变化即失效；服务端校验通过才把签署来源记为 `workbench`，没有凭据的请求直接拒绝。
  - 缺口理由留空即采用系统判定（那条判定来自执行事实），一旦改写就必须说清缺的是环境、数据、时间还是已知限制；理由与系统判定分字段落盘，导出报告里并排列出「系统判定」与「签署说明」。
  - 回执按签署来源分句：只有凭据核验通过才说「用户已明确接受当前报告的缺口」，否则如实写「签署来源没有留下可核对的凭据」。
  - 与 G58 同一条边界：Agent 能表态、不能自己批准；判定在服务端，不由调用方声明。

- 新增：被拒的变更性命令，Agent 有了表态入口（G58）。以前待补队列只有工作台上的「补录 / 放弃」两个按钮：自动模式下没人点，`flowgate_gate` 就挂到超时，Agent 拿到 `decision=halt` 之后仍然不知道该做什么——报告里那次 120 秒的等待就是这么来的。现在多一个 `flowgate_commands` 工具，两个动作：`supplement` 把命令补进清单并退回 S1（仍需用户在批准 scope 时过目，批准前照样不能用），`decline` 把命令记成「不补」（之后仍然被拒，相关验收标准在 S3 / S4 的账本里按未覆盖记）。两条都写 `scope.command_gap_decided` 审计事件并记 `by: "agent"`、`auto: false`，与用户点按钮分得开——Agent 能表态，不能自己批准；举证仍要它在重新提交时用 AC 的 `verification.commands` 补上。

- 修复：自动模式遇到阻塞项时当场返回，不再挂到超时（G57）。自动模式的初衷是替用户省点击，可门禁上那一关真要人判断时，`awaitGate` 仍然进 `gates.wait` 等一个不会有人点的按钮——`flowgate_gate` 挂到超时，Agent 拿到 `decision: halt` 却不知道卡在哪，用户回来只看到「等待中」，两边都以为是对方卡住了。现在自动模式算出阻塞项就写 `gateBlockers`、记 `gate.auto_blocked` 事件，直接返回 `autoBlocked`（带阶段、请求、阻塞项原文与待补命令）；`flowgate_wait` 把它翻成 `decision: halt`、`waitReason: auto-blocked` 与 `blockers` 原文，待补命令再指向 `flowgate_commands` 的 supplement / decline 两条动作。手动模式一个字没变：门禁按钮照样可点，自动模式只是不再替用户假装在等。

- 修复：拒绝执行目录时同时念出流程根与请求目录两个绝对路径（G56）。只给相对路径（`../other`）时，Agent 判断不出是自己写错了 workdir，还是流程根根本不是它以为的那个仓库；与流程根漂移叠加时，它本想显式指定正确目录自救，却只读到一句「不在流程根之内」，最后只能删掉 workdir 在错的根里跑。现在三条拒绝分支都带「请求 X，流程根 Y」，`realRoot` 取不到时用调用方传入的 root 照样念出；显式传流程根自己的绝对路径（含尾随分隔符、`./` 写法）一律放行。判定没有变：真的越界照样拒。

- 修复：评审角度的「未覆盖」只能来自显式声明（G55）。以前「提交的发现全都没核实」会被推成整个角度未覆盖，于是一条位置对得上、只差一个字段的 MINOR 就能让整份报告交不上去，提交方唯一收得了尾的形态是零发现——可「发现不可信」与「角度没评审」本来是两件事，混成一件，代价全落在愿意如实报一条小问题的人身上。现在 uncovered 只来自显式声明（`coverage: "uncovered"` 或 `executionError`，以及子代理产出缺字段），发现不可信由 `artifactSignals.unverified` 单独判并带出 `unverifiedReason`；`flowgate_review` 的 schema 补上这两个字段。零发现的角度仍判 pass——「没发现问题」与「没认真评审」分不分得开，由后来 G63 的读取痕迹负责。

- 修复：流程根目录按 Agent 实际工作目录核对（G54）。会话头里的 `cwd` 是会话创建时的绑定值，Agent 换过目录之后它不会变；流程继续跟着它走，会把 scope、证据与 `.dsh-flowgate` 落到另一个仓库，而 S4 是拿实际目录里的文件去核对，于是「门禁说通过、账本说全未覆盖」。现在 `flowgate_start` 在两者不一致时直接拒绝并念出两个路径，`flowgate_status` 回显流程根并在漂移时指出后果。

## 0.3.0

- C6：会话里可直接用宿主原生的 `ask_user_question` 提问，插件在工具结果里收回答案并归一到同一条追问记录；推荐项以 label 末尾「（推荐）」标记，落盘前剥离，工作台卡片路径照旧。
- C5：S1–S4 均可提问。工作台与会话快捷栏共用推荐标记和答案契约，单选即时提交，多选确认后按选项原顺序记录。
- C1：输入需求原文后按 Enter 即可启动需求分析。输入框随内容增高，执行档位收在高级选项中，默认采用快速档。
- C2：S1 可用需求复述、文件清单、命令清单和验收项提交。门禁卡直接展示这四项，并提供查看自动生成或自定义留痕文档的入口。
- C3：S2 可就地追加文件和命令并重新冻结范围，保留当前阶段、轮次和已有开发记录。
- C4：工作台范围展示与守卫读取同一份冻结范围，文件和命令条目一致。
- E1：S2 按文件展示改动意图、新增行和删除行，范围外改动置顶并突出显示。
- E2：S4 逐条展示验收证据状态，缺证据项只能填写原因并记为未覆盖。Agent 提交缺证据的 `pass` 时，后端拒收并指明验收项编号。
- E3：S3 以结构化清单展示评审发现。退回 S2 后可逐项核对重做清单，全部确认后才能完成开发。
- E4：流程报告预览与导出共用报告条目，导出时核对预览条目是否齐全。
- R1：工作台提供暂停与恢复入口，暂停时显示所在阶段、轮次及恢复后的第一步，恢复后接续原阶段与轮次。
- R2：暂停期间保留冻结范围约束。正常结项、放弃或运行中的当前门禁等待超时会解除约束，重开需求分析须重新批准范围。
- R3：`flowgate_cleanup` 先展示终态快照统计和最多前 10 个流程标题。用户确认后使用本轮预览令牌清理，保留证据文件和审计事件。

## 0.2.25

- N13：确认按钮绑定当前目标，工作台和快捷栏共用请求锁。关键操作回执随流程提交，重复请求可以安全重放。
- N14：独立处理普通通过、接受当前报告的建议、带风险继续与请求补证据。
- N15：未交件的 S1 可原地切档，其余活动阶段须确认重开 S1，并在事务提交后通知。

## 0.2.24

- N08 / N09：Hub 工作区详情、规则和历史按登记 ID 访问。目录身份用于判重与失联检测，登记更新校验名单版本。
- N10：流程启动时固定规则版本，执行与详情共用解析。显式采用新版规则时重开需求分析。

## 0.2.23

- N11：工作区加载告警随本次扫描刷新，已恢复的记录即时移出告警。
- N12：流程状态、问答及门禁决定和相应审计写入 SQLite，事务成功后才发布。最低运行版本为 Node.js 22.13.0。
- N19：退回时开始新的阶段轮次，旧诊断和追问不带入新轮，历史门禁回执仍可按编号查询。

## 0.2.22

- 修复 N16：S2 尚未交件时也可从门禁卡确认退回 S1。服务端拒绝过期确认，界面刷新到当前流程状态。
- 交件、等待和签收沿用同一个门禁编号。决定和回执一起落盘，支持先签收后等待、重复查询和重启后读取。

## 0.2.21

- N06：退回 S2 后必须提交本轮开发摘要并生成完整快照。自动和手动签收采用相同判定，丢弃上一轮迟到的采集结果。

## 0.2.20

- N07：状态排序号与交件缺陷使用独立字段，客户端按宿主序号丢弃迟到的旧状态。

## 0.2.19

- N03：评审角度与门禁共用严重发现的证据缺项裁决。
- N04、N05：统一验收证据归集和逐条校验，保留已接收证据与被拒原因。
- N17、N18：子代理优先提交结构化报告，文本回退要求唯一有效候选，测试要点使用稳定 ID 匹配。
- N20：测试结项预览、确认和完成状态共用服务端裁决，确认绑定所见报告。

## 0.2.18

- N02：待补命令首次入队即保存流程快照。补录回退与出队一次提交，保存成功后才通知门禁。

## 0.2.17

- N01：冻结流程与只读子代理共用严格的工具转发语法。最终守卫逐项核对所调用工具及其参数。
- N21：命令拒绝区分阶段限制和缺少 scope 授权，并提供对应的下一步。
- N22：候选命令在入队、展示和提交时共用可补录判定，复用冻结 scope 的命令校验。

## 0.2.16

本版修掉「合法的 `..` 前缀文件名被当成项目外路径」：`..notes.txt` 这类文件现在能进 scope，也能正常写入。

**以前判越界看的是字符前缀。** `normalizeScopeEntry` 写的是 `rel.startsWith('..')`，`normalizeTarget` 同样如此。项目里叫 `..notes.txt` 的文件、叫 `..缓存` 的目录，第一段是 `..notes.txt` / `..缓存`，不是 `..`——但按字符前缀判，它们全被当成越界：scope 提交时静默剔除进 `dropped`，写操作时又被归成项目外绝对路径，永远匹配不上，拒绝理由还写着「该文件不在冻结 scope 内」，与 scope 里明明声明了它自相矛盾（N09）。

- ① **只认路径段**：新增 `isOutsideRelative(rel)`（`lib/scope.js`），按 `/` 与 `\\` 切段，第一段等于 `..` 才算越界；`isOutsideFlowRoot` 也改用它。
- ② **两处判定同源**：`normalizeScopeEntry` 与 `normalizeTarget` 都改调这个函数，scope 提交与写操作核对不再各判一套。
- ③ **边界不变**：`..`、`../x`、`../../x`、跨盘绝对路径照旧拒绝；`..notes.txt`、`..缓存/说明.txt` 正常纳入。
- ④ **回归**：`test/guard.test.mjs` 新增「双点前缀的合法文件名不算越界：只认 .. 这一整段」，同时守住「真正的父目录路径段照旧拒」；反向验证时把两处改回字符前缀，恰好这一条变红。
- ⑤ **不变量**：新增 G52「『是不是流程根之外』只认路径段，不认字符前缀」。

    验证：`npm test` 三十二套全 `PASS`；`npm run check` 退出 0。

## 0.2.15

本版修掉「保存失败之后，左侧栏还显示已完成」：写盘没成功的状态不再被当成磁盘摘要缓存起来。

**以前写盘失败也会通知列表刷新缓存。** `persist()` 里 `writeJsonAtomic` 抛错只登记 `persistError`，紧接着照样调 `notePersisted`。观察者拿「磁盘签名 + 内存摘要」写缓存，而写失败时签名还是上一份快照的——缓存于是用旧签名认领了没落盘的新内容；此后签名不变，列表永远跳过读盘，一直显示那份从未落盘的状态，冷恢复读出来的却是另一份（N08）。快照超限不写盘那条路径同样如此。

- ① **通知受写盘结果约束**：`persist()` 记 `persisted` 标志，只有 `writeJsonAtomic` 真的成功才调 `notePersisted`；序列化失败与超限不写同样不通知（`lib/write.js`）。
- ② **缓存条目不凭空登记**：`rememberPersistedFlow` 拿不到磁盘签名（文件已不在）时直接返回，不留下一条永远对不上的条目（`lib/hub.js`）。
- ③ **内存覆盖照旧**：`hubFlows` 末尾「活跃流程以本服务内存为准」不动——写盘失败不回滚状态机，当前服务仍要看得见最新进度；这与「假装落盘成功」是两件事。
- ④ **回归**：新增 `test/n08-persist-cache.test.mjs`（6 项：成功写盘一致、写失败旧快照、首次写失败不凭空造条目、超限不写、内存覆盖、恢复后立刻跟上）。用例先让列表读过一次盘再注入写盘失败——缓存桶没建立就注入，等于绕开整条链路（反向验证时会全绿）。
- ⑤ **不变量**：新增 G51「『刚写了一份快照』的通知必须以写盘真的成功为前提」。

    验证：`npm test` 三十二套全 `PASS`；`npm run check` 退出 0。

## 0.2.14

本版修掉发现账本里的一处对账错位：开发改了那一行、评审又说没改好时，同一处问题会被当成新开的一案。

**以前这种情况轮数永远从 1 重新数。** 每轮对账分两步：先按本轮 hunk 判「改过的地方算修好了」，再看本轮评审还报不报。第二步读到的 `state` 已经被第一步改成 `fixed`，于是落进「上轮已 fixed、这轮又出现 → 当新案」的分支，`firstSeenRound` 被覆盖成本轮、`rounds` 归 1，还进 `added`（N07）。而这恰恰是最该看「同一处已经反复了几轮」的时刻：「（持续第 N 轮）」不显示，趋势图看着像一直在冒新问题，最要紧的是「它第一次出现在第几轮」被直接覆盖，事后复盘查不回来。

- ① **区分两种 fixed**：对账时记下「本轮因 hunk 判死」的 id 集合（`fixedThisRound`），第二步只在「历史轮次判死」时才当新案重开；本轮刚判死、同轮又被报出来的按 `persisting` 处理，`rounds` 加一、`firstSeenRound` 保留（`lib/ledger.js`）。
- ② **不留陈旧标记**：恢复成 `persisting` 时删掉 `fixedRound`，否则下一轮读账本的人会以为它上轮就修好了。
- ③ **不改的两条语义**：hunk 覆盖且本轮不再上报，照旧判 `fixed`；上轮（或更早）已 `fixed`、这轮重新出现，照旧当新案重开——一次误判不能把 `rounds` 永久钉在高位。
- ④ **改道判据不受影响**：`reviewStallKeys` 读的是本轮可见条目的 id 集合，id 由文件 + 函数名 + 归一化摘要算出、不含行号，所以重置与否不影响连退计数；账本只供复盘与展示。
- ⑤ **回归**：`test/ledger.test.mjs` 新增「本轮改动覆盖了它、同轮又报出来：算持续，轮数累加而不是重开一案」（含连续多轮累加、不进 `added`、`fixedRound` 已清）。
- ⑥ **不变量**：新增 G50「hunk 对账与重报同时发生时以重报为准：算持续、轮数累加、首次轮次不可被覆盖」。

    验证：`npm test` 三十一套全 `PASS`；`npm run check` 退出 0。

## 0.2.13

本版补上「产物被拦下之后，另一条能走下去的路」：除了补证据重提，还可以带风险越过，越过了什么逐条留名。

**以前被拦下只剩「重提」一条路。** 0.2.12 给了重提出口，但用户手上的报告如果就是这么一份（某个角度确实核不动），界面只催他补证据；想继续只能「退回开发修复」，那会清空整份报告、重走一整轮 S3（N12）。带风险继续本来就有（`accept-risk`），只是被同一套校验顺手拦掉了——「要不要拦」和「能不能越过」被写成了同一句话。

- ① **语义归位**：`gateValidation` 只在 `pass` 时拦「未核实 / 丢弃 / 覆盖不全」这三条；`accept-risk` 本身就是出口，不再连带被拦（`lib/decisions.js`）。
- ② **判定只留一份**：新增 `riskOverrideOf(flow)`，直接复用 `gateValidation` 判「这份被拦下的产物还能不能越过」，不另写规则——「按钮能点、点下去才报错」正是两套判据分叉的产物（N10 与 N12 都出在这个缝里）。视图投影成 `view.revision.override`（`allowed` / `reason`）。
- ③ **界面给出第二条路**：被拦下时主按钮是「带风险进入测试」，旁边保留「请评审补证据后重提」，并写明越过的哪几项会写进流程记录；门禁面板与 dock 快捷栏两处同步（`lib/client.js`）。
- ④ **越过要留名**：`accept-risk` 之后写 `flow.review.riskAcceptedUnverified`（被越过的角度 id）与 `riskAcceptance.overriddenUnverified / overriddenDropped / overriddenCoverage`，与 `skip` 的 `skippedUnverified` 对称。否则「带着未核实角度进了测试」和「评审真的通过了」在事后读起来一样干净。
- ⑤ **被拦下与门禁开着互斥**：新产物被拦下时，先把上一份产物留下的门禁请求收尾（`endGateRequest(flow, 'blocked')`，写 `gate.interrupted`）。以前两件事能同时成立：界面说「被拦下」，记录说「还在等」。
- ⑥ **越过之后不再催重提**：`passGate` 收尾时清掉 `reviewDefects`，进入 S4 后界面不会继续显示上一阶段的「待补证据」。
- ⑦ **回归**：新增 `test/n12-accept-risk.test.mjs`（6 项：越出口判定、越过进 S4 且留名、审计 `gate.risk_accepted`、旧闸收尾、站得住时没有越出口、`riskOverrideOf` 边界）。
- ⑧ **不变量**：新增 G49「带风险继续能不能点只判一次；越过的角度必须逐个留名；被拦下的产物与开着的门禁互斥」。

    验证：`npm test` 三十一套全 `PASS`；`npm run check` 退出 0。

## 0.2.12

本版补上「产物被拦下之后，谁来把它推回去」：门禁上多一个重提出口，点不动的失败也要说清原因。

**以前拦下就是死路。** 交件被产物缺陷拦下（0.2.11 的判据）时，Agent 拿到 `needs-revision` 就停了，而门禁上没有「让评审补证据重提」的按钮——只剩「退回开发修复」，退回又会清空评审、重走一整轮 S3。用户照着提示想补证据，界面上没有可点的东西；点了别的按钮，409 只回到浏览器，Agent 那边一直睡着。

- ① **重提按钮**：S3 / S4 门禁上新增「请评审补证据后重提」，点它把「重新提交 + 具体缺什么」回传给 Agent，**不清空已有报告**（`lib/client.js` 的 `requestRevision`）。
- ② **拦下时记账**：视图新增 `view.revision`（`stage` / `items` / `at` / `attempts` / `lastAt` / `lastRequest`），工作台徽标显示「待补证据」；`gate.artifact_blocked` 与 `gate.revision.requested` 两条事件分别记「为什么被拦下」与「谁按了几次、有没有真的叫醒」。
- ③ **点不动不再静默**：`decideGate` 校验失败先写一条 `gate.rejected`（阶段、决定、原因），路由层据 `error.flowgate.gateRejected` 叫醒 Agent——按钮点击与等待器续体两条路径都覆盖。
- ④ **被拦下的交件不算「已交」**：`gatePending` 加 `!flow.reviewDefects`。以前界面会显示「等待确认」并给出可点按钮，点下去才 409——看着能办，实际办不了。
- ⑤ **连点不重复叫醒**：10 秒内再点一次仍然 200、`attempts` 照常 +1，但不再投递第二条消息（`repeat` 与 `delivered` 分开记，事后能核对到底叫醒过几次）。
- ⑥ **回归**：新增 `test/n11-revision.test.mjs`（7 项：交件被拦下不开闸、视图记账、重提不清空报告、连点、没有可重提产物时 409、签收被拒回传 Agent、审计事件）。`test/integration.test.mjs` 里「被拒点击不推进阶段」的断言从「事件数不变」改成「恰好 +1 且那条是 `gate.rejected`」——它要证明的仍然是阶段没动。
- ⑦ **不变量**：新增 G48「门禁点不动要留原因并叫醒 Agent；被拦下的产物必须有一个不清空它的重提出口」。

    验证：`npm test` 三十套全 `PASS`；`npm run check` 退出 0。

## 0.2.11

本版修复「交件时说成功、点按钮才拒绝」：产物能不能签收，交件那一刻就判一次。

**把「先交、后拒」改成「交的时候就说」。** 以前 Agent 交评审报告拿到 `submitted` + `blocking: 0`，用户点「通过」才 409「这些评审角度的发现全部未核实」，而那个角度又没有重提出口——Agent 不知道，用户点不动，流程原地卡死。

- ① **判据只留一份**：`lib/flow.js` 新增 `artifactSignals` 与 `artifactDefects`，`gateValidation` 改为消费同一份，原有报错优先级一字不动。
- ② **交件侧也判**：`submitGate` 在登记门禁请求之前先问一遍，有缺陷返回 `needs-revision` + `revisions`；产物照常落盘（Agent 要能看到哪条对不上），门禁不开。
- ③ **等签收不再挂起**：`flowgate_wait` 与两个 `_run` 入口遇缺陷只复述同一份缺口就返回，不去等一个不会来的签名。
- ④ **自动模式留原因**：`gateMode === 'auto'` 时缺陷写进 `flow.gateBlockers`，与 `awaitGate` 停下来时写的那份同形。
- ⑤ **不判什么**：评审后代码已变、验收缺口不进交件侧——前者交件那一刻还不知道，后者要用户拍板，把它们变成硬拒是另一种卡死。
- ⑥ **连带修掉的一处**：`gateValidation` 返回的 `unverifiedAngleIds` 原来对字符串 id 再取一次 `.id`，得到空串后被 `filter(Boolean)` 清空，跳过评审时「记了哪些未核实角度」一直是空的。
- ⑦ **回归**：交件当场 needs-revision 且门禁不开、`flowgate_wait` 不挂起、混合证据照常开闸、200/201 条上限两条路径分别验过。

    验证：`npm test` 三十套全 `PASS`；`npm run check` 退出 0。

## 0.2.10

本版把全量测试改成默认并发跑：输出顺序不变，总耗时从 145.4 s 降到 44.0 s（二十九套，同一台机器）。

**改的是「怎么等」，不是「怎么判」**。全量链路是二十九个独立子进程，串行跑完要两分半，改一行代码验证一次的成本高到让人不想跑。并发化只动聚合器的调度层：判定逻辑原样抽成 `judge(suite, child)` 一处，串行与并发两条路径共用，不会出现「并发下判定变松」。

- ① **默认并发、输出顺序不变**：并发时先跑完的套件不抢跑，等它前面几套都写完再整块吐出（`slots` + `flushed` 指针）。元测试对「`=== 标题 ===`」与子进程输出逐行交替做比对，顺序一乱就红——所以并发只改变「什么时候拿到结果」，不改变结果与顺序。
- ② **判定与调度分离**：`resultFor` / `resultForAsync` 只负责「用同步或异步捕获拿到子进程」，结论一律由 `judge` 算。`PASS` / `FAIL` / `SKIP` / `NOT_RUN` 四种状态的算法因此只有一份。
- ③ **并发度可调、能一键退回串行**：默认按 CPU 核数取 2–4 路（`availableParallelism`），`FLOWGATE_TEST_CONCURRENCY` 可显式指定，设 `1` 就是原来的串行行为——排障时要看「现在卡在哪一套」，串行会先把标题打出去。
- ④ **不用顶层 await**：`scripts/run-tests.mjs` 会被元测试以 import 方式加载，模块级 await 在 `--experimental-test-isolation=none` 下会挂死，直跑入口改成 `runSuites().then(...)`。
- ⑤ **元测试适配**：`test/test-runner.test.mjs` 的 `capture` 改 async，七条用例跟着改 async，断言内容一字未动——这次改的是运行方式，不该改规格。
- ⑥ **实测数字**：四件大活（`subagents` / `host` / `client` / `integration`）四路并发 94.7 s → 40.9 s，单套耗时几乎不变（client 41.1 s → 40.9 s）；全量二十九套 145.4 s → 44.0 s。再多路数收益递减、争抢反而明显，所以上限锁在 4。
- ⑦ **顺带**：`.gitignore` 收进 `.idea/`（编辑器本机配置不进仓库）。

    验证：`npm test` 二十九套全 `PASS`（并发 44.0 s、`FLOWGATE_TEST_CONCURRENCY=1` 串行 145.4 s，两者结论一致）；`npm run check` 退出 0。

## 0.2.9

本版修复「引文少写行首缩进就判这行不存在」：引文与源码行的比较只看字，不看首尾排版。

**修复「内容抄对了，仍被判没核实」**。现象是评审子代理引用源码某一行作证据，只是没把行首缩进一起抄回来（模型交 JSON 时最常丢的就是这个），`basis.quote` 被判「不是该文件中真实存在的一行」，整条角度全部未核实，`gateValidation` 硬拒、门禁点不动。根因是判据把排版当成了内容：`lib/findings.js` 用 `source.lines.includes(quote)` 整行逐字节相等，而 `source.lines` 只去 `\r`、不做空白归一。

- ① **比较口径只留一处**：新增 `quoteMatchesLine(quote, line)` 与 `QUOTE_RULE`，行首行尾空白（空格、制表符、全角空格、`\r`）不参与比较，行内字符仍逐字一致，含换行或空串直接判不上。
- ② **判据与文案同源**：工具 schema（`lib/index.js`）与评审提示（`lib/subagents.js`）都从 `QUOTE_RULE` 取口径，不再各写一套「逐字照抄」。
- ③ **失败文案说清怎么改**：报错带上口径原文，用户看到的是「行首行尾空白不参与比较，其余字符必须逐字一致，且只能写一行」，而不是干巴巴的「不是真实存在的一行」。
- ④ **行内空白仍逐字比**：`const a = b` 与 `const a=b` 是两种写法，行内一变就说明引的不是同一行——这一维不跟着放宽。
- ⑤ **改掉锁定旧行为的断言**：`test/host.test.mjs` 原来明文要求「去缩进必须判未核实」，改为「去缩进已核实、行内多一个空格未核实」；这是本次唯一动规格的地方，理由如上。
- ⑥ **为什么之前查不出来**：那条旧断言把「整行逐字节相等」写成了规格，任何少写空格的输入都被它固定成失败；而这条规格来自一次有意的收紧（防整行代码冒充锚点），收紧时没区分排版与内容。
- ⑦ **补上回归**：新建 `test/quote-match.test.mjs`（四条：首尾空白不参与比较、行内逐字、只许一行、`checkFinding` 端到端含 CRLF 源码），接入 `scripts/run-tests.mjs` 与 `npm run test:quote`，套数断言 27 → 28。`docs/invariants.md` 新增 G46。

    验证：引文口径套件 4 项、宿主套件 469 项、其余套件全部通过；`npm run check` 退出 0。

## 0.2.8

本版修复「多文件 scope 只改其中一个文件时，评审角度整片判未覆盖」：评审该读哪些文件只算一次，提示与校验共用同一份。

**修复「按提示做对了仍被判没做完」**。现象是 scope 声明了两个文件，本轮 hunk 只触及其中一个；评审子代理按提示只读了这个文件、给出了首尾证据，另一个文件按轮转审计规则报了 0 条，整角度却仍是 `uncovered`，执行错误写着「目标文件未完成读取或缺少有效内容证据：…b.txt」。根因不是检查写错了，而是提示与校验各自推导了一份目标集合：`anglePrompt` 用 `reviewTargetPlan(flow).targets`（hunk 触及的文件）当必读、用 `plan.audit` 当「读到即可」的审计文件；`runAngle` 却用 `reviewTargets(flow)`（整个 scope）当必读，把审计文件一并要求 `checkedFiles`、读取记录和恰好一条首尾内容证据。只要 scope 文件数大于 1 且 hunk 只涉及其中一部分，这个角度必然过不去，而且理由是错的。

- ① **目标集合只在评审入口算一次**：`lib/index.js` 的评审入口调用 `reviewTargetPlan(flow)`，作为参数经 `collectChildReports` 透传给每个角度；`anglePrompt(flow, angle, workspace, plan)` 不再自己重算，`runAngle(..., plan)` 直接消费同一份。
- ② **校验抽出纯函数**：新增 `reviewReadGaps(flow, plan, report, readAttempts)`，必读按 `plan.targets` 判四项齐全（进 `checkedFiles`、有读取记录、恰好一条 `readEvidence`、首尾内容匹配），审计按 `plan.audit` 只判「读到过」。判据一处写清，注释点名旧实现的分叉。
- ③ **审计没读单独报错**：`auditMissed` 不再混进必读的报错文案，改成「轮转审计文件没有读取记录：…（本轮保底覆盖未完成）」，让人一眼看出该补的是审计读取，不是证据。
- ④ **审计池只收存在的文件**：`auditPool` 过滤 `existsSync`。声明了但磁盘上没有的文件排进轮转，这一轮就永远「没读完」，而提示里还写着「没有就报 0 条」。
- ⑤ **越界改动单独标注**：hunk 触及 scope 外的文件时放进 `plan.outOfScope`，提示里说明「同样要读，但发现要写进 findings 而不是当作 scope 内缺陷」——既不静默忽略，也不把越界改动算成 scope 内缺陷。
- ⑥ **为什么之前查不出来**：`test/subagents.test.mjs` 的 `advance()` 把 `scope.files_expected_to_change` 硬编码成单文件 `['src/auth/session.ts']`。单文件 scope 下两份集合天然重合，这个洞在夹具里根本不可能暴露——不是断言写松了，是夹具的形状比被测逻辑窄。
- ⑦ **补上回归**：新建 `test/review-plan.test.mjs`（七条纯函数用例：必读只剩触及文件、按提示做完算完成、审计只要读到过、必读四项缺一即未完成、无 hunk 回退全 scope、审计池只收存在的文件、越界文件单独标注），接入 `scripts/run-tests.mjs` 与 `npm run test:plan`，套数断言 26 → 27。红检把校验改回全 scope 后，恰好是「多文件 scope 只改其一」的两条失败。`docs/invariants.md` 新增 G45。

    验证：评审目标集合套件 7 项、宿主套件 469 项、子代理套件全部通过；`npm run check` 退出 0。

## 0.2.7

本版修复「验收证据的覆盖关系缺了一维」：一条命令能不能跑、与它能证明哪条验收标准，是两件事。

**修复「没声明过的命令也能给任意验收标准背书」**。现象是需求文档里某条验收标准明明只声明了一条命令，测试阶段却提交了另一条（甚至一条 `git status`）的执行证据，账本照样记成通过，S4 门禁照样放行。根因是 `lib/acceptance.js` 的 `evidenceProof` 只问「这条命令在不在全局清单里」，而清单回答的是**能不能跑**；「能证明哪一条」写在 AC 自己的 `verification.commands` 里，这个参数根本没传进判定函数——`evaluate` 的作用域里有 `criterion`，调用点却没带上。

- ① **判定接上 AC 这一维**：新增 `commandProves(command, criterion, allowedCommands)`，先过权限、再过「这条 AC 声明了它没有」；`evidenceProof` 收 `criterion`，`evaluate` 的调用点补传。用两个函数而不是一个，是因为「批准过」与「能证明」本来就该分开回答。

- ② **拒绝时念清是哪一条**：新增 `notDeclaredReason`，reason 里带上这条 AC 声明过的命令清单，没写就明说「（没写）」，而不是笼统一句「不在授权命令清单内」——后者会让人去改清单，而该改的是 AC。

- ③ **只读命令不再能背书**：`commandAuthorized` 对只读命令直接放行（只读链不需要批准），这对「能不能执行」是对的，对「能证明什么」是错的，而且错得稳定——只读命令永远被授权，于是永远能给任意 AC 背书。`commandProves` 里只读命令同样要过「AC 声明过」这一关。

- ④ **`excluded` 走同一条路**：环境受限的 `probe.command` 也要归属当前 AC，否则「环境受限」成了绕过覆盖关系的后门——随便跑一条被授权的命令失败，就能把任意验收标准记成 excluded 结项。

- ⑤ **S1 同步收紧**：体检里的 unauthorized 检查从 `commandAuthorized` 改成 `commandCoveredBy(commandList, command)`。只改 S4 会造出新的分叉——S1 放行一条只读命令、S4 又拒它，同一份 scope 在两边得到不同结论。

- ⑥ **为什么之前查不出来**：既有用例「只读命令不写进清单也能记账」测的是执行通道，被顺手当成了证明通道的规格；夹具里的 `unit` 常量不带 `verification.commands`，于是所有用例都跑在「AC 没声明命令」这条最宽松的路上，怎么测都绿。

- ⑦ **补上回归**：`test/acceptance.test.mjs` 把原用例整条换成「G44：能执行不等于能证明，清单里授权过的别的命令与只读命令都不能给这条 AC 当证据」（声明 A / 证据 B → 未覆盖、声明 A / 证据 A → 通过、只读命令 → 未覆盖、AC 没写命令 → 未覆盖、探测命令 → 未覆盖），`test/command-identity.test.mjs` 新增「G44：S1 体检里只读命令没进清单也是越权」。`docs/invariants.md` 新增 G44。

    验证：验收套件 49 项、命令归属套件 25 项、宿主套件 469 项、集成套件 45 项全部通过；`npm run check` 退出 0。

## 0.2.6

本版修复「两个操作并发时，晚到的旧结果会把界面退回旧状态」：视图的新旧改由宿主在生成视图时领的修订号决定，不再按回包到达顺序判定。

**修复「并发操作后界面退回旧状态」**。现象是两个动作几乎同时发出时（例如在两处点了不同按钮，或连点两个会改状态的按钮），界面先短暂显示新状态，随后又跳回旧状态——旧状态里那个按钮还在，用户以为刚才那一下没生效，再点一次。根因是客户端判新旧用的是「本机请求号」，而 `act` 故意在**回包到手之后**才领号，注释写着「操作结果代表宿主处理完之后的状态，一定比任何在飞的轮询快照新」。这句话在单操作时成立，两个操作并发时不成立：宿主先处理 A、后处理 B，网络却可以让 B 的回包先到、A 的后到，于是晚到的 A 领到更大的号，按「号大者赢」把 B 的结果覆盖掉。判新旧这件事，只有宿主知道谁先被处理。

- ① **号改由宿主发**：`lib/index.js` 的 `WorkbenchService` 新增 `viewRevision` 计数器，`viewOf` 在**生成视图那一刻**领号并随视图下发（`revision` 字段）。号落在「处理顺序」上，与网络到达顺序无关。

- ② **客户端按修订号收视图**：`applyUpdate` 看到带视图的更新就比较 `view.revision < state.viewRevision`，号小的整条丢弃。本机的 `seqCounter` 保留，但只排错误文案、重试计数这类「本机第几次请求」的先后；带视图的更新落地时把 `appliedSeq` 一并前推，避免一次更早发出的请求失败后按旧号把连接状态写回去。

- ③ **换实例时清零基准**：修订号从 0 重新数，宿主重启或插件重载后新号会小于客户端记着的旧号，照规则收就会永远拒收、界面卡在最后一次成功的那份视图上。视图里因此多带一个 `instanceId`（`randomUUID()`），实例变了就先清零比较基准再比。

- ④ **老宿主仍有退路**：视图里没有 `revision`（旧宿主、测试替身）时退回按本机序号判，行为与之前一致，不会因为宿主没升级就整块状态收不进来。

- ⑤ **为什么之前查不出来**：既有 G10 用例只覆盖「轮询迟到 vs 操作」，而这条组合恰好被原机制挡住了——`pull` 在发出前领号，动作回包后领号，号序与真实顺序一致。没有一条用例覆盖「动作 vs 动作」，而并发点两个按钮在真实使用里并不罕见。

- ⑥ **旧视图不连坐本机事实**：判旧的粒度原本是「整条 patch」，把同一个 patch 里的 `connError`、`actionError`、重试计数一起丢了。后果是两种假象：一次成功的拉取因为带来的视图更旧而清不掉「连不上」，一次成功的操作清不掉上一次的失败提示。现在只丢 `view` 本身，本机事实仍按本机序号落地（`appliedSeq` 照常前推）。

- ⑦ **补上四条回归**：`test/client.test.mjs` 新增「两个操作并发时，先处理但迟到的结果不会盖掉后处理的新状态」（同一会话挂两个面板，先放行「跳过」、后放行「批准」，断言界面停在「跳过后的状态」）、「宿主换实例后修订号从 0 重数，客户端不能卡在旧视图上」（换 `instanceId` 后更小的号必须接受，同实例内更小的号照样拒收）、「视图被判旧时，连不上与操作失败的提示仍按本机事实更新」与「操作成功但回包的视图更旧时，上一次的失败提示照样收起」。把 `applyUpdate` 的修订号分支临时短路后重跑，后两条按预期失败（`2 / 292 项失败`）。

    验证：客户端套件 292 项全部通过；宿主套件 469 项全部通过；`npm run check` 退出 0。

## 0.2.5

本版修复「请求超时只包住响应头，正文停滞时界面永久转圈」：一次请求收敛成单一出口，期限覆盖发起、读正文与解析全过程。

**修复「正文停滞时请求永远不结束」**。现象是宿主先把响应头返回来、正文却迟迟不到，页面一直停在「正在连接宿主端…」或按钮的忙碌态，点刷新、点重试都等不到结果。根因是 `Response` 在响应头到达时就 resolve，而旧 `fetchWithTimeout` 在 `fetch` 返回后的 `finally` 里立刻取消了计时器——调用方随后 `await res.json()` 的这段等待没有任何期限兜底。轮询卡在这里就不再安排下一轮（`pulling` 永远为 `true`），写动作卡在这里按钮就永远变灰。

- ① **收敛成唯一出口 `fetchJson`**：发起、读正文、解析全部圈在同一次截止时间里，`finally` 只在最后取消计时器。以前每个调用点各自决定要不要设期限、怎么读正文，改一个漏两个。

- ② **到点用 `Promise.race` 给结论，abort 只负责尽力停传输**：能否真正打断正文取决于宿主 `fetch` 的实现，界面能不能恢复不该押在这上面。两件都做：race 保证一定收口，abort 尽力让传输停下，并给还在跑的 promise 挂一个吞掉的处理器，免得稍后抛错变成 unhandled rejection。

- ③ **顺手修掉一个隐藏的失效分支**：旧实现在 `AbortSignal.any` 不可用时会整个丢掉超时信号，那条路径其实没有超时。现在改成把调用方的 abort 转发给 `controller`，永远只有一个 signal，两个中断源都生效。

- ④ **补上两处根本没有期限的请求**：历史详情（`pullFlow`）与布局采集回执的保存原本是裸 `fetch`，宿主卡住就永远等下去。新增 `FLOW_TIMEOUT_MS`（15 秒）接上，并在 `plugin.constants` 里导出。

- ⑤ **不再把「读不到正文」当成「没有数据」**：`act` 与 `postJson` 原来是 `res.json().catch(() => null)`，正文读失败被吞成 `null`；`act` 拿到 `null` 时 HTTP 仍是 2xx，于是补拉一次就按成功收尾、按钮复位——用户看到的是「办好了」，实际什么都没确认。现在三种情况分开说：HTTP 非 2xx 报状态码，正文读不到报「宿主没有返回操作结果，无法确认是否成功」，正文解析失败报「宿主返回的正文无法解析」。

- ⑥ **补上「请求不许绕过唯一出口」的静态检查**：`scripts/verify-references.mjs` 增加出口守卫——`lib/client.js` 里对 `fetch` 的裸调用只能出现在 `fetchJson` 函数体内，并给出该函数体的区间判定（注释、字符串、模板静态部分照旧先做词法剥离）。注入一处裸 `fetch` 后按 `lib/client.js:5226` 报出并退出 1，还原后 sha256 与注入前一致；自检从 45 例增到 55 例。

- ⑦ **为什么之前查不出来**：现有超时用例都是「宿主一直不回」，也就是 `fetch` 本身不 resolve 的那种卡法。没有一条覆盖「响应头已经到了、正文不来」——而真实网络里这恰恰是最常见的一种挂起。报告给出的 `remainingTimers: 0 / signalAborted: false / pulling: true` 正是这个缺口的指纹。

    验证：客户端套件 288 项全部通过（新增 6 条 N03 用例）；把 `lib/client.js` 换回 0.2.4 的版本重跑，其中 5 条按预期失败，说明这些用例确实盯着这条缺陷而不是陪跑。

## 0.2.4

本版修复「设置门禁等待上限必定报错」（动作分支调用了不存在的函数），并补上一层静态检查守住这类「少接一根线」的缺陷。

**修复「设置门禁等待上限必定报错」**。现象是在设置面板里保存等待时长，无论填什么合法值都回「setWorkspaceGateWaitMinutes is not defined」，设置存不下来。根因是配置能力从 `lib/index.js` 迁到 service 实例之后，`/action` 的 `setGateWaitMinutes` 分支还留着迁移前的裸函数调用——那个名字在当前模块既没有定义也没有导入，每次进分支都抛 `ReferenceError`，被路由的 `try/catch` 包成 HTTP 409 的「路由冲突」。更糟的是分支先写盘再抛错，是「保存了又报错」的部分成功：盘上值变了，界面拿到失败提示，下一次等待读到的却是新值。

- ① **改走 service 实例**：`lib/routes.js` 的分支改成 `service.setWorkspaceGateWaitMinutes(flow.cwd, payload?.minutes)`，与其它配置动作同一个入口，不再有第二份实现。

- ② **配置入口语义改成「拒绝就不写盘」**：`lib/index.js` 的 `setWorkspaceGateWaitMinutes` 先判范围，越界直接返回 `{ minutes: 当前生效值, rejected: true, saved: false }` 且不碰盘；接受才写回并返回 `saved: true`。原实现是先把越界值归一成默认 10 分钟写进盘、再在路由里报错，两个副作用互相打脸。被拒的请求仍写一条 `gate.wait.changed` 事件，`detail.minutes` 记的是「仍然生效的那个值」而不是用户填的非法值——流水要能回答「那一刻生效的是多少」。

- ③ **错误分层：契约拒绝与程序缺陷不再同一个状态码**：新增 `ActionError`（带 `status` 与 `code`），动作分支的合法拒绝走它，响应带 `code: 'gate-wait-rejected'`；`ReferenceError` / `TypeError` / `RangeError` / `SyntaxError` 这类只可能是代码写错的异常改回 HTTP 500 + `code: 'internal'`。以前两者都是 409「路由冲突」，程序缺陷被当成用户输入有问题，这条缺陷正是这么藏了一个版本。

- ④ **为什么之前查不出来**：`test/host.test.mjs` 的 G40 用例一直直接调 `service.setWorkspaceGateWaitMinutes`，从没走过 `/action` 那条分支。被测面比真实调用链短了一截，分支里写错什么都测不出来——与 0.2.1 那次「假宿主不校验 schema」是同一条缝。

- ⑤ **补上按真实路由的回归**：新增 `test/wait-setting.test.mjs`，用 `apply({ inject })` 注册生产路由、再喂一个假 service，验证合法值经路由落盘并能被 `gateWaitMs` 读到、七个非法输入（`0`、负数、超上限、`'abc'`、`null`、`true`）全部被拒且盘上不变、被拒请求的事件内容、`/api/flowgate/state` 的 `gateWait` 视图、以及 service 抛 `ReferenceError` 时回 500 + `internal`。G40 的断言跟着改成 `saved` 字段。

- ⑥ **补上「调用点的名字有没有出处」的静态检查**：新增 `scripts/verify-references.mjs`，扫 `HOST_MODULES` 里每个模块，报出「紧跟左括号、却既没导入也没在本文件声明、也不是内置」的名字，接进 `npm run check` 与聚合器（`references` 套件）。它抓的正是这条缺陷的形状——语法检查看不出、用例未必覆盖、只在运行到那一行才炸。模块清单从 `lib/runtime.js` 读而不另抄一份；扫描前先做词法剥离（注释、字符串、正则字面量、模板静态部分换成空格，插值表达式照常参与），所以正则里的引号不会吞掉后文、行号也不漂。属性访问不查：`service.foo()` 的方法在不在对象上属于运行时契约。当前扫 32 个模块、1538 个调用点，零误报；注入一处裸调用后按 `lib/routes.js:905` 报出并退出 1，还原后文件 sha256 与注入前一致。

    验证：`node scripts/run-tests.mjs` 全部套件 PASS；`npm run check` 退出 0（含 `references verified (32 files, 1538 calls).`）；客户端套件 282 项全部通过。

## 0.2.3

本版修复：查询状态被宿主拒收（`rollbacks.last` 不是对象）。

**修复「查询状态报 value.rollbacks.last must be an object」**。现象是刚接手一个尚未启动流程的会话，调一次 `flowgate_status` 就被宿主拒收（`tool flowgate_status returned invalid output: 'value.rollbacks.last' must be an object`），状态读不到，连「有没有流程」都问不出来。根因是空回退记录与工具输出 schema 没有共享同一套可空约定：`emptyRollbacks()` 返回 `last: null`，而 `output.schema` 把 `last` 声明为 `object`；`rollbackSummary()` 的无记录分支也返回 `null`，所以只修无流程那条分支不够。

- ① **统一空记录契约：`last` 永远是对象，空记录是 `{}`**。`lib/rollback.js` 的 `emptyRollbacks()` 与 `repairRollbacks()` 的脏值分支都改成 `{}`，新增 `rollbacksView(value)` 作唯一入口：非对象、数组、`last` 缺失或不是对象一律归成空账。`flowgate_status` 的 `viewOf` 与有流程分支、以及全局清单 `hubFlowSummary` 都改走它——清单只念退回次数，但老快照的 `last: null` 不该在那里留一个形状不同的值。选 `{}` 而不是 `null`，是因为 schema 与 `required` 一字不改、契约基线 diff 为空、注册风险为零；代价是判「有没有单据」只能看单据自己的字段。

- ② **客户端跟着改判据**。`lib/client.js` 的修复卡原来只判 `last` 真假，`{}` 会被当成一张没有字段的退回单，凭空多出一条「退回 · …」的空说明。现在要求 `id` 是非空字符串或 `trigger` 是字符串，才认作有一张单子。

- ③ **为什么之前查不出来**。`test/host.test.mjs` 的假 `tools.register` 只把定义塞进 Map，`runTool` 把返回值直接交给调用方，从不按 `output.schema` 校验；返回值违反 schema 时套件全绿，只有真实宿主会拒收（与 0.2.1 那次 404 是同一条缝）。

- ④ **补上按真实返回值校验的防线**。`scripts/verify-tool-schema.mjs` 新增 `checkValue` / `checkToolOutput` 与 `collectToolDefinitions`，校验规则与 schema 体检共用同一份实现；假宿主注册时包一层，所有工具的返回值都过一遍 `output.schema`，违规报成与宿主同形的错误。

- ⑤ **回归覆盖五种空账来源**。无流程（`rollbacksView(null)`，与有流程的零回退不是同一个来源）、新流程零回退、已有回退、缺阶段字段的退回单、坏快照修复后空账，用同一份 `flowgate_status` 的 `rollbacks` schema 逐份校验，并显式断言零回退的 `log` 是空数组；客户端另有「`{}` 不冒充退回单」与「真单据照常显示」两条断言。

## 0.2.2

- 修复输入框上方快捷栏展开 scope 清单时只占一列的问题；展开面板跨两列占满可用宽度，并补布局回归断言。
- 重新组织 README 为安装、启动、四阶段操作及常见问题，更新流程示意图以反映命令清单、共享契约、自动门禁与例外结项。
- 组件预览与截图脚本增加自动门禁、验收账本和例外结项场景；脚本只使用新建专用标签，不再导航已有页面。当前环境无法启动独立 CDP 浏览器，界面截图尚未重拍，旧图已明确标注，不能作为新版验证证据。

## 0.2.1

**修复「打开工作区报 宿主返回 HTTP 404」**。现象是面板能出现、点开工作区就报 404，重启宿主无效。根因不在安装、不在版本兼容、也不在 bundle 组合：`flowgate_status` 的 `output.schema` 里两处 `additionalProperties` 写成了 `{ type: 'number' }`，宿主的 `assertSupportedJsonSchema` 只接受布尔，`Proxy.register` 抛 `JsonSchemaError`；异常发生在 `ctx.inject(['connection', 'tools'], …)` 的回调里，cordis 把整个 scoped fiber 回滚，同一次注入里已注册的 9 条 `/api/flowgate` 路由一起被撤销，宿主 HTTP 层于是兜底 404。客户端只在这份响应没有 `error` 字段时才显示「宿主返回 HTTP N」，所以看到的是裸 404。

- ① **两处改布尔**：`lib/index.js` 的 `rollbacks.byTrigger` 与 `rollbacks.byReason` 改成 `additionalProperties: true`。原意是「值是数字」，宿主接受的子集表达不了，只能放宽；`rollbacks` 的字段本身仍由 `properties` 收口，不会放进来别的东西。
- ② **为什么之前查不出来**：宿主对插件加载失败一行 stderr 都不打，`plugin-operations/operations.jsonl` 里也没有记录；`test/host.test.mjs` 的假 `tools.register` 只把定义塞进 Map，不做任何 schema 校验，所以套件全绿而真实宿主注册失败。
- ③ **补上能提前发现它的检查**：新增 `scripts/verify-tool-schema.mjs`，用假 ctx 跑一遍 `apply`，把 11 个工具与 9 条路由按宿主子集规则体检（`additionalProperties` 必须是布尔、`type` 合法、`required` 必须是 `properties` 的子集、`enum` 非空、`properties` / `items` 的类型约束），接进 `npm run check` 与聚合器（`schema` 套件）；`test/contract-baseline.test.mjs` 另加 G43 用例复用同一份规则，规则只有一处实现。
- ④ **契约基线随之更新**：`test/fixtures/contract-baseline.json` 里 `byTrigger` / `byReason` 的 `additionalProperties` 由对象变 `true`。这是有意的放宽——对象形式宿主本来就拒绝，描述的是一个注册不了的形状。
- ⑤ **排障表订正**：`docs/development.md` 里「404 检查宿主插件加载日志」是误导（没有这类日志），改成指向 `npm run test:schema`。

  验证：`node scripts/run-tests.mjs` 二十五套全 PASS；`npm run check` 退出 0，其中 `tool schemas verified (11 tools, 9 routes).`。负向验证是把一处改回对象形式后 `npm run test:schema` 退出 1，并点名 `flowgate_status.output.schema.properties.rollbacks.properties.byTrigger.additionalProperties`。

## 0.2.0

**为什么是 0.2.0 而不是 0.1.51**：对外契约一字未变（11 个工具、9 条路由的形状与首句描述由 `test/fixtures/contract-baseline.json` 逐字节比对），变的是内部结构与盘上数据的代数——`lib/index.js` 从 9350 行拆成 32 个模块、快照新增 `schemaVersion` 字段、新增四套测试（契约基线、快照迁移、scope 守卫、命令行语义）与两项自动检查（分层校验、不变量索引）。按 semver 这属于「内部结构与数据格式有实质变化」，所以升 minor 而不是 patch。升级无需迁移动作：旧快照经 `migrateSnapshot` 自动打标，工具与路由的调用方不受影响。

- **架构整理：把 9350 行的单文件拆成按层归位的模块，行为一字未改**。`lib/index.js` 原来一个文件装下持久化、流程模型、门禁决策、scope 守卫、工具、路由、工作台七件事，改动任何一处都要在 500KB 里找位置。这次按「只搬不改」拆成三十二个模块，`lib/index.js` 只剩装配与工具层。判定标准是三条自动检查，不是人眼：契约基线（11 个工具 + 9 条路由的形状与首句描述）逐字节比对、全量测试二十四套、分层校验。
  - ① **先钉契约再搬代码**。新增 `test/contract-baseline.test.mjs` 与 `scripts/collect-contract.mjs`：用假宿主跑一遍注册，只取工具的 name/首句描述/参数形状与路由的方法/路径，存成 `test/fixtures/contract-baseline.json`。之后每搬一块，`contract=PASS` 就是「对外没变」的证明。
  - ② **地基与结构层**：`scope.js`（scope 授权口径与命令解析）、`shellchain.js` 之外新增 `store.js`（原子写、草稿清扫、事件流水、快照读写）、`write.js`（`persist` 与 `applyChange`）、`snapshot.js`（快照代数与迁移链）、`stages.js` / `workspace.js`（阶段与工作区配置）、`limits.js`、`service.js`（当前服务实例）、`session.js`。
  - ③ **判定层**：`guard.js` 收全部 scope 守卫（主 Agent shell、`run_code` 里的 Node IO、只读子代理工具层三条通道共用一份实现，G34 才成立）；`decisions.js` 收唤醒协议与门禁决策（工作台按钮、工具调用、自动门禁三条路径同一份实现）；`flow.js` 收流程模型；`notes.js` / `profile.js` 分走文案与外部体检。
  - ④ **编排层**：`subagents.js`（只读子代理）、`hub.js`（全局面板与成员名单）、`routes.js`（9 条路由与唤醒投递）。
  - ⑤ **写入收口**：43 处 `persist(flow)` 与 41 处 `appendEvent(...)` 合并成一次 `applyChange(flow, { event, detail })`。顺序刻意「流水先写」——反过来的话写盘失败会留下「快照里有、流水里没有」的无来源状态跳变。落盘层不再认识面板层：`store.js` 提供 `onPersisted` 登记表，`hub.js` 自己登记缓存刷新。
  - ⑥ **快照版本化**：`flows/*.json` 增加 `schemaVersion`，旧快照经 `migrateSnapshot` 的迁移表升级；高于当前代的快照**不载入**并单独登记原因（降级读一次会把不认识的字段丢掉再写回盘，等于用一次运行真删数据）。`repairFlow` 仍负责脏值清洗，两者分工写进 `lib/snapshot.js` 头注释。
  - ⑦ **分层由检查守住**：新增 `scripts/verify-layers.mjs`，守四件事——模块清单与 `lib/runtime.js` 的 `HOST_MODULES` 双向一致、除 `index.js` 外无人反向依赖它、每个模块都有修订戳、基础/结构/判定层的依赖不出白名单，另找依赖环。首次实跑就抓到两个真实问题：`ledger.js` 与 `rollback.js` 一直没盖章、`workspace.js` 依赖 `stages.js` 却没在白名单里。
  - ⑧ **客户端只划边界不拆文件**：`lib/client.js` 的 factory 必须是单文件自包含（加载器与指纹校验都依赖这一点），所以按「样式 / 会话缓存 / 原子组件 / 阶段卡片 / 工作台外壳 / 详情视图 / 工作台面板」七个分区重排并加标题，函数体一字未动。
  - ⑨ **文档跟上代码**：`docs/development.md` 新增「代码结构与分层」与「客户端产物：单文件、单闭包，整理靠分区不靠拆文件」两章；模块清单只在 `HOST_MODULES` 一处定义，文档不再手抄。
  - ⑩ **测试按被测面重组**：判定面从 `test/host.test.mjs` 拆出来单独成两套——`test/guard.test.mjs`（scope 三条通道的判定与拒绝文案）与 `test/shellchain.test.mjs`（命令行语义矩阵：`node --check` 尾参、解释器隔离选项、清单覆盖）。它们只喂假流程对象、只调判定函数，与宿主接线无关；`host.test.mjs` 从此只剩「宿主怎么接线」的用例，判定面可以单独跑。
  - ⑪ **同一事实只写一次**：`status` 的七个版本字段名单原来在 `lib/index.js` 与 `lib/runtime.js` 各写一份（两处都靠注释提醒「加字段要改三处」），现在只有 `lib/runtime.js` 的 `STATUS_RUNTIME_KEYS` 一处，`test/runtime.test.mjs` 把名单、`runtimeFields` 的返回值与 `output.schema` 的 `required` / `properties` 对起来——`required` 由名单展开，不再手抄。需求原文的上限与「超限就拒绝」这句话收进 `lib/limits.js` 的 `assertBriefSize`，路由的 prepare 前置检查与 `createFlow` 共用一份；原来流程创建那处按 UTF-16 码元算，两万个 emoji 会被当成四万个拒掉，而同一个请求走路由却能过。`test/text.test.mjs` 顺带扫 `lib/` 全部源码，宿主模块里再出现一个裸 `20000` 就红（`lib/client.js` 的界面常量是唯一例外，它 import 不了宿主模块）。
  - ⑫ **不变量编号有了索引**：G 编号原来只写在注释里（`（G34）`、`G38：…`），全仓库 27 个编号、77 处引用，问「这条不变量由谁守」只能全文搜索再自己判断。新增 [docs/invariants.md](docs/invariants.md)：一个编号一行，写清不变量本身、落点模块、守它的检查。`scripts/verify-invariants.mjs` 双向对账——`lib/` 与 `test/` 里出现的编号必须在表里，表里的编号也必须在代码里还出现，另核对落点模块与检查文件是否还在。落点只写模块名不写函数名：函数会被搬，模块名有分层校验守着。

  验证：`node scripts/run-tests.mjs` 二十四套全 PASS（含新增的 `contract`、`snapshot`、`guard` 与 `shellchain`），`contract=PASS` 证明 11 个工具与 9 条路由的对外形状未变；`pnpm run check` 退出 0（含分层校验 32 个模块、148 条本地依赖，与不变量索引 27 个编号的双向对账）。

## 0.1.49

- **G15 复核订正：退回 S1 之前也要问一次**。上一轮 G15 只修好一半：放弃流程走了 `ConfirmButton` 的二次确认，退回 S1 没有。`requestBackToScope` 整个函数体只有一行 `return gate('back', 'S1', backToScopeExtra(view))`，四个调用点（S2 门禁卡、S3 门禁卡「更多操作」、快捷栏 S3、scope 面板「重做文档（回 S1）」）全部直接接在 `onClick` 上，单击即发。宿主端在 `stage === 'S1'` 时会把 `flow.scope` 重置成空、并清空 `flow.doc`，所以这一下点下去，已批准的 scope 与需求文档一起没了，而且撤销不回来。更麻烦的是测试把「单击即发」钉住了：原「D4 点回 S1 发出 gate/back 且 to=S1」点一次就断言请求已发出；CHANGELOG 上一版 ④ 写的确认文案「已批准的 scope 和需求文档会清空，Agent 需要重新提交」在 `lib/client.js` 里根本不存在——文案写了，代码没做。
  - ① **确认文案落到常量**：新增 `BACK_TO_SCOPE_QUESTION`，一句话念清后果（「退回需求分析会清空已批准的 scope 和需求文档，Agent 需要重新提交。确定吗？」），四个入口共用同一句，不再各写各的。
  - ② **四处入口全部改成确认按钮**：`h(ConfirmButton, { onConfirm: () => requestBackToScope(view, gate) })`；快捷栏两处用 `variant: 'hint'` 保持原样式。点第一下只把按钮换成确认，点第二下才真的退回；失败时确认态留着，和放弃流程一个规矩。
  - ③ **静态检查加第 6 条规则**：`requestCancel(...)` 与 `requestBackToScope(...)` 的调用点必须落在某个 `h(ConfirmButton, { onConfirm: ... })` 的 `onConfirm` 范围里。前五条只能证明「入口收敛」，证明不了「有人点了两次」——正是这个空档让「单击即发」活到了复核。自检样例从 6 条加到 7 条，其中一条专门钉住「调用点挂在 `onClick` 上会被抓到」。
  - ④ **测试改成两段式**：原 D4 用例拆成「点一次只是二次确认，不会立刻退回」（断言此时没有请求、界面出现「确认退回需求分析」与后果文案）与「确认后发出 gate/back 且 to=S1」；另加「G15：退回 S1 失败时说出原因，且不收起确认态」。

  验证：`test/client.test.mjs` 280 项全通过；全量 `node scripts/run-tests.mjs` 二十套 PASS（revisions / provenance / acceptance / identity / ledger / rollback / events / text / runtime / host / gatemode / subagents / integration / client / install / layout / checks / spawn / publish / runner）；`npm run check` 全绿（模块指纹 11 个、语法 46 文件、布局 25 项、事件名自检 5 例 + 49 个 active 事件、事件表 52 个、写操作契约元验证 7 样例 + 15 处 act + 1 处 setBusy + 2 处破坏性调用 + 7 处入口调用、check 契约 776 处调用 17 文件、frozen 不变量 14 文件）。本次只改 `lib/client.js`（不在 `HOST_MODULES` 指纹范围内）、`scripts/verify-busy.mjs`、测试与文档，宿主模块指纹未变。版本 0.1.49。
## 0.1.48

- **G17 客户端资源只登记不释放**。工作台的内存里有三张按会话存的表（`entries` 存完整 `view`、`states` 存内部态、`listeners` 存订阅者），原来**一个 `delete` 都没有**：组件卸载时退订只是把函数从集合里拿走，键还留着；会话切走了，它那份 `view` 一直躺在内存里。`view` 里带着需求文档全文、评审报告、测试报告，所以页面越用越沉，而且不会自行恢复。另外 `quickStarts` 全文件没有删除路径、`quickDrafts` 只在启动成功时删；弹窗的背景滚动锁用「记住上一个值再还原」，两个弹窗叠着开时先关「先打开的那个」会提前解锁。报告的另一半（弹窗滚动锁残留）在 0.1.47 上已经修好，`Modal` 的清理函数同时摘监听与恢复 `overflow`。
  - ① **时间闸**：最后一个订阅者离开后冷藏 60 秒（`SESSION_RETIRE_MS`），期间切回来直接复活（`reviveSession` 清倒计时），界面不会闪一下「正在连接宿主端…」再重拉；到点仍没人回来才真删（`forgetSession`）。
  - ② **总量闸**：最多留 12 个（`MAX_CACHED_SESSIONS`）。`publish` 改成先 `delete` 再 `set`，Map 的插入顺序就把「最近被写入」排到最后，淘汰从表头挑即是「最久没被看过」，LRU 不用另建结构。
  - ③ **有活不删**：`hasWorkInFlight` 判 `pulling` 或 `actions > 0`；删掉正在跑的会话，回包一到又会被重建。到点碰到这种情况改 5 秒后再看（`SESSION_RETIRE_RECHECK_MS`），不硬删。
  - ④ **淘汰与遗忘分开**：`evictSession` 只丢视图、状态、订阅、定时器，`forgetSession` 在此之上再清草稿与提交锁。缓存太满不该顺手抹掉用户刚打的字——那是用户的东西，等冷藏到点再清。
  - ⑤ **滚动锁改计数**：`modalLocks` 到零才真解锁，第一个弹窗负责记住原始值；直接 `unmount` 的路径同样复原，不依赖「点关闭」这条路。
  - ⑥ **只读诊断口**：`window.__DSH_FLOWGATE_DIAGNOSTICS__.cachedSessions()` 返回缓存的会话、各自的订阅者数、是否在冷藏，测试靠它断言「不涨回去」。

  验证：`test/client.test.mjs` 新增八条 G17 用例并 278 项全通过——「会话缓存的两个闸是 60 秒冷藏与最多 12 个」「看着的时候会话在缓存里，并且记着有几个人在看」「离开后先冷藏，倒计时到点才真的划掉」「冷藏期没到就切回来，不闪「正在连接宿主端…」也不重拉一次」「缓存超过上限时，最久没被看的先走，最新的一定留着」「还有请求在飞时不回收，等它落地再判断」「直接卸载弹窗也把滚动锁与 Esc 监听一起还回去」「两个弹窗叠着开，先关一个不会把另一个的滚动锁解开」。全量 `node scripts/run-tests.mjs` 二十套 PASS（revisions / provenance / acceptance / identity / ledger / rollback / events / text / runtime / host / gatemode / subagents / integration / client / install / layout / checks / spawn / publish / runner）；`npm run check` 全绿（模块指纹 11 个、语法 46 文件、布局 25 项、事件名自检 5 例 + 49 个 active 事件、事件表 52 个、写操作契约元验证 6 样例 + 15 处 act + 1 处 setBusy + 2 处破坏性调用、check 契约 774 处调用 17 文件、frozen 不变量 14 文件）。本次只改 `lib/client.js`（不在 `HOST_MODULES` 指纹范围内）、测试与文档，宿主模块指纹未变。版本 0.1.48。
## 0.1.47

- **G15 写操作：不看返回值、失败不提示、破坏性操作不确认**。工作台里会改状态的按钮，按下后都走 `act(...)`，它失败时返回一条文案。原来 15 处调用里有一半把返回值丢了：放弃流程的门禁卡写完 `await act(...)` 直接关掉确认框，失败也关；换档位、切门禁模式、设置面板升档三处连「错在哪显示」的位置都没有，点了没反应。破坏性操作（放弃流程、退回需求分析）两边行为还相反：门禁卡失败照样关框，快捷栏失败不关框。复核另发现两点报告没提的：报告点名的「历史/流程删除类入口」在代码里并不存在（历史列表只读）；退回 S1 会重置 `flow.scope` 并清空 `flow.doc`，破坏力比报告估计的大，确认文案却没提。
  - ① **一个出口管三件事**：`runAction(setBusy, report, fn)` 负责置位、`finally` 复位、把失败交给 `report`，返回值表示成败。`runBusy` 降为它的薄包装，只留给启动面板标题生成与工作区规则保存这两处「自己 try/catch 接错」的场景。
  - ② **确认态组件化**：新增 `ConfirmButton`，`onConfirm` 返回 `true` 才收起确认态——**失败不收起**。关框等于说「办好了」，失败还关框就是撒谎。门禁卡与快捷栏的放弃块都换成它。
  - ③ **提示跟着卡片走**：`PresetPicker` 与 `GateModeToggle` 各加 `error` 态与 `role="alert"` 渲染，换档位失败、切门禁模式失败都在原地说明原因，选中态不变也不装作成功。
  - ④ **破坏性操作只剩两个入口**：`requestCancel` 与 `requestBackToScope`（顺手把两份重复的 `backExtra` 合成 `backToScopeExtra`）。退回 S1 的确认文案改为念出后果：「已批准的 scope 和需求文档会清空，Agent 需要重新提交」。
  - ⑤ **静态检查扩到两件事**：`scripts/verify-busy.mjs` 从三条规则扩到五条——`setBusy(true)` 只能在 `runAction` 内、`act(...)` 必须在 `runAction` / `runBusy` 实参内、`runAction` 必须有 `finally` 复位、`runBusy` 必须是薄包装、`act(sessionId, 'cancel', ...)` 与 `gate('back', 'S1', ...)` 只能出现在两个入口里。自检用例 6 条。`codeMask` 改为同时返回 `code` 与 `comment` 两张掩码——破坏性扫描要看见字符串里的 `'cancel'`，但注释里的写法不能算数。

  验证：`test/client.test.mjs` 新增三条 G15 用例并 270 项全通过——「放弃流程失败时说出原因，且不收起确认态」（`/action` 返回 503，错误文案出现、确认按钮仍在、只发一次请求）、「换档位失败时卡片里给出提示，不是点了没反应」、「切门禁模式失败时说明原因，选中态不变也不装作成功」。全量 `node scripts/run-tests.mjs` 二十套 PASS（revisions / provenance / acceptance / identity / ledger / rollback / events / text / runtime / host / gatemode / subagents / integration / client / install / layout / checks / spawn / publish / runner）；`npm run check` 全绿（模块指纹 11 个、语法 46 文件、布局 25 项、事件名自检 5 例 + 49 个 active 事件、事件表 52 个、写操作契约元验证 6 样例 + 15 处 act + 1 处 setBusy + 2 处破坏性调用、check 契约 766 处调用 17 文件、frozen 不变量 14 文件）。本次只改 `lib/client.js`（不在 `HOST_MODULES` 指纹范围内）、一个脚本、测试与文档，宿主模块指纹未变。版本 0.1.47。
## 0.1.46

- **G16 忙碌标记：按钮会永久停在「处理中」**。工作台里每个会改变状态的按钮，按下后先把自己锁住（变灰、文案换「提交中…」），结果回来再解锁。这套置位与复位原来在 15 处 `act` 调用点各手写一遍：`setBusy(true)` / `try` / `finally { setBusy(false) }`。只要有一处忘了 `finally`，那个按钮就永久停在灰态——请求早已结束，界面还在「处理中」，用户唯一能做的是刷新页面。这类缺陷不报错、不崩、不留日志，只会某天有人发现某个按钮点不动。复核时另发现两处报告没提的同类问题：`postJson` 与 `resolveSession` 都没有期限，宿主不回应时请求可以一直挂着；`fetchWithTimeout` 的超时错误若换成普通 `Error`，`prepareGenerated` 里靠 `err.name === 'AbortError'` 的分类会全部落进 `unavailable`，降级原因静默错判。
  - ① **一个出口 `runBusy(setBusy, fn)`**：置位、跑完、`finally` 必定复位。全文件 `setBusy(true)` 只剩 `runBusy` 内部一处（`lib/client.js:1042`），15 处 `act` 全部写成 `runBusy(setBusy, () => act(...))`。换题时的 `setBusy(false)` 保留为「重置」而不塞进 `runBusy`——那是把上一题的状态丢掉，不是一次操作的收尾，包进去反而变成没有主体的操作。
  - ② **宿主 API 也加期限**：`postJson` 15 秒（`POST_TIMEOUT_MS`）、找会话 5 秒（`SESSION_RESOLVE_TIMEOUT_MS`）。新增 `withTimeout(promise, ms, message)` 专治「不是 fetch 的 promise」——`resolveSession` 这类调用没有 `AbortController` 可挂，只能靠计时器收口。`fetchWithTimeout` 改为合并调用方 signal 与超时 signal（`AbortSignal.any`，不支持时取调用方的），并**保留 `reason.name = 'AbortError'`**。
  - ③ **失败路径不再漏复位**：`emit` 给每个订阅者回调包 try/catch（`publish` 是所有写路径的必经之地，它一抛，调用方的复位就断了），`act` 的 catch 里再包一层，保证契约「返回文案，绝不抛」成立，`runBusy` 的 `finally` 一定跑到。
  - ④ **静态检查 `scripts/verify-busy.mjs`**：三条规则——`setBusy(true)` 只能在 `runBusy` 内、`act(...)` 必须落在某个 `runBusy` 的实参范围内、`runBusy` 体内必须有 `finally` 且含 `setBusy(false)`。带 4 条自检用例，接进 `npm run check` 与 `npm run test:busy`。
  - ⑤ **修掉扫描器的静默漏检**：`verify-busy` 与 `verify-checks` 共用的 `codeMask` 在代码态遇到标点时把「前一个词」整个清空，于是 `(`、`,`、`=`、`:` 这些前缀永远不命中，`/["'“”]/g` 这类正则字面量被当成除号，引号把后文整段吞进字符串态——第一版因此只数出 12 处 `act`，漏了 3 处。标点现在保留在 `lastWord` 里。**静态检查失效的方式不是报错，而是漏检。**

  验证：`test/client.test.mjs` 新增三条 G16 用例并 267 项全通过——「拍板卡换题时，上一题的提交态与回包都不继承」（挂住 `/action`，换题后按钮可用，放行旧回包也不在新题上报错）、「操作抛错时按钮复位并给出提示，不停在处理中」（`fetch` 直接抛「网络断了」，界面出文案且按钮可用）、「宿主 API 15 秒没有响应时收口，规则保存的按钮不会永久变灰」（断言 `postTimeoutMs` 15000、`sessionResolveTimeoutMs` 5000，`ruleHandler` 永不 settle 并监听 `init.signal`，超时后 abort 一次、提示「宿主端 15 秒没有响应」、按钮复位）。全量 `node scripts/run-tests.mjs` 二十套 PASS（revisions / provenance / acceptance / identity / ledger / rollback / events / text / runtime / host / gatemode / subagents / integration / client / install / layout / checks / spawn / publish / runner）；`npm run check` 全绿（模块指纹 11 个、语法 46 文件、布局 25 项、事件名自检 5 例 + 49 个 active 事件、事件表 52 个、忙碌标记元验证 4 样例 + 15 处 act + 1 处 setBusy、check 契约 763 处调用 17 文件、frozen 不变量 14 文件）。本次只改 `lib/client.js`（不在 `HOST_MODULES` 指纹范围内）、新增一个脚本与测试、文档，宿主模块指纹未变。版本 0.1.46。
## 0.1.45

- **G10 状态同步：没有序号、没有超时，失败提示被下一次刷新冲掉**。工作台每 1.5 秒向宿主端拉一次状态，回包按到达顺序直接覆盖，谁最后到谁赢；请求没有超时，卡住的连接可以一直挂着；「连不上」与「操作失败」共用一个 `error` 字段，操作刚报的错被紧接着的拉取成功清掉。复核时两条都成立，报告第三处与事实不符：连接页（`view` 为空且 `error` 为空的分支）只渲染一句「正在连接宿主端…」，**那块没有重试按钮**，不是灰的，是没有。另发现报告没提的一处：拉取失败的提示只活 1.5 秒，下一轮成功即清空。
  - ① **每个请求发号，只接受更新的**：`pull` 与 `act` 共用自增的 `seqCounter`，回包到手走 `applyUpdate(sessionId, seq, patch)`，遇 `seq < appliedSeq` 直接丢弃。**序号只挡迟到的回包，不用来暂停轮询**——初版曾在 `pull` 里按 `state.actions > 0` 跳过拉取，导致操作在飞时 Agent 换了问题、界面看不到，被用例「换问题不继承上一条的提交态与回包」当场抓住。`act` 也**不沿用发出时的号**：操作结果代表「宿主处理完之后」的状态，一定比任何在飞的轮询快照新，等结果到手再领一个新号，免得被路上那个更新的号挡掉。
  - ② **错误拆两个抽屉**：内部态拆 `connError`（连不上宿主端）与 `actionError`（操作被拒），对外快照的 `error` 取 `actionError ?? connError`，并同时暴露两者与 `retryCount` / `retryInMs`。拉取成功只清 `connError`，不碰 `actionError`——上一次操作失败说明状态是拿到了的，不该反过来禁止提交，也不该被下一轮刷新冲掉。门禁按钮的禁用判据与布局诊断守卫都改为只认 `connError`（否则「延迟失败后重试」那条用例的按钮会被锁死）。
  - ③ **每请求带超时**：`fetchWithTimeout` 用 `AbortController` 加定时器，拉取 8 秒（`POLL_TIMEOUT_MS`）、操作 15 秒（`ACTION_TIMEOUT_MS`）收口，`AbortError` 转成「宿主端 N 秒没有响应」。定时器统一走 `after` / `cancel` 两个小函数，因为工作台在测试里跑在没有 `setTimeout` 的 vm 沙箱里，直接调用会抛 `ReferenceError`；全文件裸调 `setTimeout` / `clearTimeout` / `setInterval` 已清零。
  - ④ **退避与可点的重试**：拉取失败按 `BACKOFF_MS` = 1.5 / 3 / 6 / 12 / 30 秒退避（`backoffOf(retryCount)`），`retryInMs` 变化才发布快照，界面显示「已自动重试 N 次，M 秒后再试。」；连接页新增可点的「立即重试」，`retryPull` 清退避并立刻强制拉一次。请求在飞时点「刷新」或「立即重试」不再被 `pulling` 守卫吞掉：记一位 `forcePending`，当前请求一结束立刻补拉——卡住的请求还要等好几秒，点下去毫无反应会被当成坏掉，这正是 G10 要消灭的现象。
  - ⑤ **去重与暂停**：在飞的拉取不叠加第二个请求（结束时负责排下一轮）；`subscribe` 首个订阅者立即拉一次，退订清掉定时器；无订阅者不排期。

  验证：`test/client.test.mjs` 新增五条 G10 用例并 264 项全通过——「连不上宿主端时说出原因、重试次数与倒计时，并给一个真能点的立即重试」（`fetch` 对 `/state` 抛「连接被拒绝」，断言「已自动重试 1 次，2 秒后再试。」，恢复后点重试流程标题出现）、「迟到的旧快照不会盖掉刚操作完的新状态」（挂住一次 `/state` 固定返回「旧标题」，`/action` 返回「新标题」，放行后仍是新标题）、「操作失败的提示不会被紧接着的拉取成功冲掉」（`/action` 返回 503，错误横幅与门禁按钮都在）、「拉取 8 秒收口，重试间隔依次为 1.5 / 3 / 6 / 12 / 30 秒」、「请求在飞时点「立即重试」不会被吞掉，回包一到立刻补拉一次」（按 `sessionId` 限定拦截，点重试后请求数仍为 1，放行后变 2）。全量 `node scripts/run-tests.mjs` 二十套 PASS（revisions / provenance / acceptance / identity / ledger / rollback / events / text / runtime / host / gatemode / subagents / integration / client / install / layout / checks / spawn / publish / runner）；`npm run check` 全绿（模块指纹 11 个、语法 45 文件、布局 25 项、事件名自检 5 例 + 49 个 active 事件、事件表 52 个、check 契约 756 处调用 17 文件、frozen 不变量 14 文件）。本次只改 `lib/client.js`（工作台产物，不在 `HOST_MODULES` 指纹范围内）与测试、文档，宿主模块指纹未变。版本 0.1.45。

## 0.1.44

- **G26 落盘与审计的三处沉默：草稿没人清、流水断了不吭声、截断切在半个字符上**。三处都不会当场报错，各自留下一类「事后查不出来」的残留：崩溃后目录里越积越多的临时文件；`flows.jsonl` 写失败时审计链路断行而状态看起来正常；按 UTF-16 码元截断会把一个 emoji 切成半个，日志里出现替换符，按字符边界做的搜索随之漏命中。复核时报告四条里三条仍成立，`.tmp-ui/` 一条已消解（那是 Chrome profile 噪声，且 `.gitignore` 早有 `.tmp-*`）；第四条「文案硬编码」的真实问题不是文案，而是同一个上限散在四处。
  - ① **临时文件改走草稿箱**：`writeJsonAtomic`（`lib/index.js`）不再写 `file + '.tmp-' + process.pid + '-' + randomUUID().slice(0,8)`，改写 `<目录>/tmp/<文件名>.<pid>-<uuid8>.draft`，并用 `try/finally` 包住「写 + 改名」，正常路径下草稿立刻删除。崩溃残骸由新增的 `sweepDrafts(dir)` 在加载流程时清理：只删 mtime 超过一小时（`TMP_DRAFT_TTL_MS`）的，因为目录里可能同时有别的进程正在写的草稿；结果记进 `draftSweeps`。同盘 `rename` 仍原子，换目录不改变这一点。
  - ② **审计失败从静默改成记账**：`appendEvent` 的 `catch` 改调新增的 `noteAuditFailure(flow, error)`，把 `{ count, lastAt, message }` 累加进 `flow.auditFailures`，**只在第一次**补一条 `audit.degraded` 事件（登记进 `EVENT_TABLE`，`detail` 为 `{ count, message }`），随快照落盘。不重试——磁盘满、权限错这类故障重试只会重演；也不把这次失败写进 `flows.jsonl`——那正是失败的动作，会自己套自己。计数只增不减：恢复写盘后数字仍在，因为「这段时间的流水有断口」本身要保留。`flowgate_status` 的 `summary` 与工作台横幅把它念成人话，不是只留一个数字。
  - ③ **按字素截断**：新增 `lib/text.js`，`graphemes` / `graphemeLength` / `clipGraphemes`（返回 `{ text, truncated, kept, total }`）基于 `Intl.Segmenter(undefined, { granularity: 'grapheme' })`，环境不支持时退回 `Array.from`。实测家庭 emoji `👨‍👩‍👧‍👦` 是 11 码元 / 7 码点 / 1 字素：`Array.from` 切成 10 片，`slice` 切在代理对中间（`'😀😀😀😀'.slice(0,1)` 得到 `"\ud83d"`），只有字素是「用户眼里的一格」。`sanitizeTitle`、`clampText`、`clampProof`、工作台的 `deriveTitle` 全部改走它；`randomUUID().slice(0, 8)` 这类机器标识符不动。
  - ④ **上限单一来源**：新增 `lib/limits.js` 导出 `MAX_INPUT_CHARS`（20000）与 `MAX_TITLE_CHARS`（24）；`lib/requirements.js` 改为转出这两个常量，`RangeError` 文案由常量插值生成（「需求描述最多 20000 个字符，当前 20001 个。」）并带 `code: 'BRIEF_TOO_LONG'` / `statusCode: 400` / `limit` / `actual`；路由里写死的 `20000` 换成按字素判定的 `MAX_INPUT_CHARS`。工作台是独立产物、不能 import 宿主模块，`lib/client.js` 各留一份常量——这是唯一允许的重复，`test/text.test.mjs` 读两份源码比对，改一边忘另一边当场红。

  验证：新增 `test/text.test.mjs` 7 项（字素与码元口径不同、`clipGraphemes` 不产出孤立代理对、非法 `limit` 按不截断、`sanitizeTitle` 按字素截断、`prepareRequirement` 超限的四个字段、客户端常量与 `lib/limits.js` 一致且除常量定义行外不出现 `20000`）；`test/host.test.mjs` 补 G26 五条（快照写完草稿箱为空、加载时只清够老的并念出来、写盘失败计数累加且 `audit.degraded` 只一条、恢复后计数不归零、`status` 把断掉的流水念出来），宿主测试 485 项全绿；同时修了既有用例 `test/host.test.mjs` 的 `fs.writeFileSync` 补丁——原子写现在先落 `flows/tmp` 草稿，原来只拦 `configFile` 全等会让「写入失败」根本不发生、用例假绿。全量 `node scripts/run-tests.mjs` 二十套 PASS（revisions / provenance / acceptance / identity / ledger / rollback / events / text / runtime / host / gatemode / subagents / integration / client / install / layout / checks / spawn / publish / runner）；`npm run check` 全绿（模块指纹 11 个、语法 45 文件、布局 25 项、事件名自检 5 例 + 49 个 active 事件全部有写入点、事件表 52 个、check 契约 751 处调用 17 文件、frozen 不变量 14 文件）。`lib/index.js`、`lib/runtime.js`、`lib/requirements.js`、`lib/events.js`、`lib/limits.js`、`lib/text.js` 已重新盖章。版本 0.1.44。
## 0.1.43

- **G23 内容指纹取样范围不对：该变的没变**。两处指纹都只取了内容的一部分，失真方向单一——永远不会误报「变了」，只会漏报「没变」，而「没变」正是「可以复用」的唯一依据：方案指纹不变，评审结论被复用；页面指纹不变，`runtimeState` 报 `verified`，用户以为看到的是最新界面。
  - ① **`stable()` 不再按字段名跳过任何键**：`lib/provenance.js` 删掉 `TIMESTAMPS` 集合与 `omitTimestamps` 参数，签名从 `stable(value, omitTimestamps = false, ancestors = new Set())` 收敛为 `stable(value, ancestors = new Set())`，`captureSnapshot` 里的 `stable(scope, true)` 改为 `stable(scope)`。原来那句 `if (omitTimestamps && TIMESTAMPS.has(key)) continue` 在任意层级生效，scope 里任何叫 `at` / `createdAt` / `updatedAt` 的业务字段改了都不重算——本意是忽略记录时间，代价是把判据交给了字段名。
  - ② **时间戳搬出指纹输入，而不是让哈希函数猜**：新增 `frozenTermsOf(frozen)`（`lib/index.js:557`）在冻结时剥掉 `frozen_at` 与 `scope_risks.at`，`flow.scope.data` 从此只含条款；冻结时刻改挂 `flow.scope.frozenAt`（`lib/index.js:3161`），界面与门禁照旧读得到；落盘的 `.dsh-flowgate/scope.json` 不变，仍是带时间戳的完整凭据（`lib/index.js:3155`）。判据因此收敛成一句：**用户批准过什么，指纹就盖什么**——想给指纹加豁免，做法是把字段搬出 `flow.scope.data`，而不是给哈希函数加 `omitXxx` 参数。
  - ③ **复核订正：页面侧那条在当前代码里已不存在**：`clientFactoryRevision`（`lib/runtime.js:48-57`）截取的 `flowgate-factory` 标记区间，恰好等于整个 `flowgateFactory` 函数源码——标记外只剩第 4640 行一句 `window.__ModuleLoader__.load(...)` 注册。页面自算指纹用的是 `flowgateFactory.toString()`（`lib/client.js:898`），两端哈希的是同一段文本，所以「卡片怎么画、按钮怎么响应不进指纹」已经不成立。报告描述的是标记曾延伸到第 4016 行的旧版。`test/client.test.mjs:4732` 的同源断言（标记区间 trim 后的 sha256 必须等于函数源码的 sha256）把这条锁住，谁在标记外加顶层代码都会红。
  - ④ **测试钉住漏报方向**：`test/provenance.test.mjs` 把原用例改写为「报告内容与捕获时刻不影响 id，但叫时间戳的条款影响 id」，并新增「任意层级的 `at` / `createdAt` 条款都在指纹里」与「新增普通业务字段会改 id」两条正面证据；`test/client.test.mjs` 三处 fixture 删掉已不会出现在 `flow.scope.data` 里的 `frozen_at`；`test/host.test.mjs` 新增一条 check，同时断言 `scope.data` 的键集不含时间戳元数据、落盘 `scope.json` 仍保留顶层 `frozen_at`。子代理用旧规则复算同一组嵌套改动得到 `id UNCHANGED`，证明护栏钉的是真缺陷而不是空转。

  验证：`test/provenance.test.mjs` 25 项、`test/client.test.mjs` 259 项、`test/host.test.mjs` 480 项全部通过；全量 `node scripts/run-tests.mjs` 十九套 PASS（revisions / provenance / acceptance / identity / ledger / rollback / events / runtime / host / gatemode / subagents / integration / client / install / layout / checks / spawn / publish / runner）；`npm run check` 全绿（模块指纹 9 个、语法 42 文件、布局 25 项、事件名自检 5 例 + 48 个 active 事件、事件表 51 个、check 契约 746 处调用 16 文件、frozen 不变量 12 文件）。`lib/provenance.js` 与 `lib/index.js` 已重新盖章。版本 0.1.43。

## 0.1.42

- **G30 审计事件名与实现脱节：`shell.granted` 这类「没人写、也查不到出处」的事件**。事件名原来只是散落在写侧代码里的字符串字面量（46 处 `appendEvent(...)`，约 40 个名字），没有任何登记处：功能一删，写侧那行跟着消失，读侧却完全不知道——`.dsh-flowgate/flows.jsonl` 里于是留下 3 种孤儿名字。复核时发现的不止报告点名的 `shell.granted`（历史 5 条）：`write.declared`（7 条，声明通道已删）与 `scope.reopened`（1 条，已改名 `scope.command_supplemented`）同样没有写入点。报告自身的数字也已漂移（说 9 条实为 5 条，`CHANGELOG.md:99` 实为 391 行）。
  - ① **立唯一登记处 `lib/events.js`**：51 条登记（48 active + 3 retired），每条回答四个问题——叫什么、什么时候写（一句人话）、`detail` 有哪些字段、状态。`detail` 是字段名数组，`?` 结尾为可选，`...名字` 表示展开的外部对象（静态读不出字段名就如实标注，不编造）。顺序按一条流程里的出现顺序排，读起来像时间线。
  - ② **写侧守卫 `assertEventName`**：`appendEvent` 入口先过表，未登记直接抛「先在 EVENT_TABLE 里加一条……否则 flows.jsonl 里会多出一种谁都查不到出处的事件」；`retired` 的名字不能再写，报错里说清它是什么、为什么没了、要恢复就改回 active。同时 46 处字面量全部改成 `EVENT.<键>` 常量（名字点换下划线机械生成，拼错就是 `undefined`，当场报错而不是静默落盘）。
  - ③ **静态自检 `scripts/verify-events.mjs`**：正反两向——源码里出现的字面量必须在表里且是 active；表里每个 active 名字必须至少有一个写入点。挂在 `npm run check` 上，带 5 条自检用例（注释里的调用不算写入点、字符串里的斜杠不当注释、嵌套对象里的逗号不切参数等）。删功能时忘了改表，check 当场红。
  - ④ **文档不手工抄 `scripts/gen-events-doc.mjs`**：把表渲染进 `docs/development.md` 的标记块，`--check` 也进 `npm run check`。手工维护的清单一定会漂移（G11 就是现成的例子），所以这张表只允许由代码生成。
  - ⑤ **读取侧分三态 `readEvents(cwd)`**：`readEventLog` 给每条记录补 `status` 与 `label`——`active` 正常；`retired` 标成「已下线（旧版本）：……」，不再与现役事件长得一样；表里没有的名字进 `unknown` 单独列出，坏行计入 `malformed`。历史 13 条孤儿记录**不改文件、不改格式**，只在读取侧标注（比删掉更诚实）。

  验证：新增 `test/events.test.mjs` 8 条（登记表完整性与名字唯一、`EVENT` 常量与表一一对应、守卫放行 active 并拒绝 retired 与未登记、读取侧三态与坏行计数、流水不存在时返回空摘要、仓库上静态自检通过且 docs 表未过期、字面量写入点被抓、写入点被删光时自检失败），接入默认链路（`package.json` 增 `test:events` 与 `docs:events`，`scripts/run-tests.mjs` 增 `events` 套件，`test/test-runner.test.mjs` 的套件数断言 17 → 18）；`lib/runtime.js` 的 `HOST_MODULES` 增 `events.js`（八个 → 九个宿主模块）。`npm run check` 全绿（模块指纹 9 个、语法 43 文件、布局 25 项、事件名自检 5 例 + 48 个 active 事件全部有写入点且 0 处字面量写入点、事件表与代码一致 51 个、check 契约 745 处调用 16 文件）。版本 0.1.42。

## 0.1.41

- **G28 退回单：谁发起的、为什么退、依据什么，各占一个字段**。此前 `rollbackTo(flow, stage, reason, note)` 收下了 `note` 却只把它塞进内存里的 `flow.remediation`（下一轮重建就丢），落盘的 `flow.rollback` 事件只有 `{ to, reason }`；而「命令被拒之后的人工退回」与「用户主动点退回」用的是同一个 `reason: 'user'`，界面与统计都分不开。2026-11-26 的全局复核订正了一半：`user` 确实对应「用户主动点 back」，缺的是拒绝原因与后续人工退回之间的关联——命令被拒只进队列、不再自动退回，但那条「重做文档（回 S1）」的人工退回仍然什么都没带。
  - ① **新增 `lib/rollback.js`（纯函数）**：`trigger`（`user` / `review` / `test` / `upgrade` / `command-denied`）与 `reason`（六种）正交，`makeOrder(input)` 校验不过就在入口抛错；`note` 截断 200 字、`evidence` 去重后最多 8 条各 200 字。退回是状态机里最贵的一步，记错比记不上更糟。
  - ② **`rollbackTo` 改收退回单对象**：六个调用点全部改成 `{ trigger, reason, note, evidence }`；`flow.rollback` 事件 `detail` 变成 `{ from, requestedTo, to, trigger, reason, note, evidence, redirected }`，与界面看到的是同一份——不存在「界面有、流水没有」。
  - ③ **发起方由界面声明**：门禁决策 payload（`/api/flowgate/action` 的 `gate` 分支）新增 `trigger` / `reason` / `evidence` 三个字段，工作台与快捷面板的 4 处退回按钮各自显式声明。同时修掉一个「声明了却发不出去」的坑：工作台 `GatePanel` 的 `gate(decision, to)` 只声明两个形参，`extra` 被静默丢弃，那 4 处写的 `trigger` 从未发出——服务端只能按阶段差兜底，一旦按钮语义偏离阶段差就会记错且无人报错。scope 面板「重做文档（回 S1）」在有待补命令时带 `command-denied` 与被拒命令原文。未声明 `trigger` 的老客户端由 `fallbackTrigger(stage, to)` 兜底；兜底分不清「用户主动」与「补命令」，所以新代码一律显式声明。非法 `trigger` 与非法 `reason` 一样在入口抛错（同一张单不能一个兜底一个报错）；只有**没声明** `trigger` 时才走 `fallbackTrigger`。
  - ④ **累计账加维度与明细**：`flow.rollbacks` 从 `{ total, byReason, skipped, last }` 变成 `{ total, byTrigger, byReason, skipped, last, log }`，`log` 留最近 20 张单，每张带编号 `RB-N` 与 `from` / `requestedTo` / `redirected`；summary 一行改按「谁发起」分档（「用户退回 2 · 评审退回 1」）。
  - ⑤ **界面**：门禁卡的退回说明念最近一张单的「编号 · 谁 · 为什么 · 说明 · 依据」；「退回说明」卡不再限定 S2（退回 S1 时也能看到），并把原来的 reason 原始码换成中文。

  验证：新增 `test/rollback.test.mjs` 13 条（纯函数：`makeOrder` 的 trigger/reason 封闭枚举与「`reason=user` 不得被别的发起方借用」、`note` 截 200 字与 `evidence` 去重去空截断、`fallbackTrigger` 三档、`noteRollback` 的 byTrigger/byReason/log 上限与改道落点、`repairRollbacks` 坏形状按空账、`emptyRollbacks` 每次新对象）；`test/host.test.mjs` 补 G28 端到端五条：说明进流水、累计账按发起方分档、命令被拒后的退回记成 `command-denied` 而非 `user`、两种退回各记各的账、`flowgate_status` 摘要念「谁在退」。接入默认链路：`package.json` 增 `test:rollback`，`scripts/run-tests.mjs` 增 `rollback` 套件，`test/test-runner.test.mjs` 的套件数断言 16 → 17，`test/runtime.test.mjs` 与 `test/test-runner.test.mjs` 的冷加载夹具补复制 `lib/rollback.js`。全量 `node scripts/run-tests.mjs` 十八套 PASS（revisions / provenance / acceptance / identity / ledger / rollback / runtime / host / gatemode / subagents / integration / client / install / layout / checks / spawn / publish / runner），`npm run check` 全绿（模块指纹 8 个、语法 38 文件、布局 25 项、check 契约 745 处调用）。版本 0.1.41。

## 0.1.40

- **G25 同一条命令在录入、执行、验收体检三处用了三套口径**。清单允许保存 `npm test 2>&1 | tail -20` 的原文，执行时先 `stripHarmlessSuffixes` 剥成 `npm test` 再比对，验收体检却拿清单原文与 AC 里写的命令做严格字符串相等——于是「执行能跑、验收不认账」，一条 `ac-command-not-authorized` 把 scope 卡在 S1 批不下来。`lib/acceptance.js` 顶部注释早已写明要避免这种分叉，实际没修到。
  - ① **立唯一出口**：`lib/shellchain.js` 新增 `normalizeCommand(command)`（空白归一 → 剥无害收尾 → 再归一 → `commandIdentity`）与 `commandCoveredBy(commands, command)`。后者把清单条目先 `scopeEntryCommand` 剥目录后缀、再 `normalizeCommand` 归一，交给已有的 `chainCoveredBy` 判定；待判定的一侧先按原文判，再按剥掉目录后缀的形态判一次，因为 AC 的 `verification.commands` 按约定要连目录后缀一起照抄。
  - ② **录入时存规范化写法**：`lib/index.js` 的清单录入循环先算 `canonical = normalizeCommand(parsed.command)`，为空（只写了 `2>&1` 这类收尾）就当场报「这条命令只有输出收尾」，否则按 `scopeCommandEntry(canonical, parsed.dir)` 入库。清单从此只有一种写法，用户抄哪条都一样。
  - ③ **体检侧全部换成覆盖判定**：`lib/acceptance.js` 的 `commandAuthorized` 改为 `commandCoveredBy`；`scopeReadiness` 里 `commandList.includes(command)` 的严格相等换成 `!commandAuthorized(command, commandList)`；`supplementedCommands` 的删条核对与补录作证核对一并改掉，`attested` 从 Set 换成数组以便按同一判定比对。
  - ④ **补录侧与队列侧也收口**：`supplementScopeCommands` 的补录映射同样先 `normalizeCommand` 再 `scopeCommandEntry`（只写了 `2>&1` 这类收尾时当场报「没有可执行的命令本体」），去重从 `commands.includes` 改为 `commandCoveredBy`；申请单的 `entry` 存归一写法；`reconcileScopeQueues` 的出队判定与 `resolveChosenCommands` 的选择匹配、`scopeRequests` 的 `attestedBy` 核对一并改走同一判定。此前清单入库已归一，但补录进来的仍是 Agent 拼出来的原文，队列清不掉、门禁反复追问。
  - ⑤ **来源标注与「不补」文案同样归一**：`command_sources` 的匹配原本是 `commands.includes(command)`（归一后的清单 vs Agent 自填原文），写法一差来源标注就被静默丢掉；改成 `commandCoveredBy` 命中后直接存那条清单条目，界面按同一条串比对才显示得出来。用户点「不补」时带出的 `declinedCommands` 也先 `normalizeCommand`，唤醒载荷与 `scope.command_gap_decided` 事件里不再出现 `2>&1 | tail -20` 这类收尾。
  - ⑥ **提示词只说命令本体**：新增 `describeScopeCommand`，把 `npm run build [packages/web]` 说成 `npm run build（在 packages/web 目录执行）`。`directionPrompt`（测试子代理提示词）与 `reopenedMessage`（补录后退回 S1 的说明）不再把带方括号的清单原文直接拼进去，并明确 AC 的 `verification.commands` 写命令本体、输出收尾不必照抄。旧文案教 Agent「照抄含目录后缀的原文」，Agent 连方括号一起执行，就变成一条对不上的新命令。

  验证：新增 `test/command-identity.test.mjs` 24 条（`normalizeCommand` 三种、`commandCoveredBy` 十种正反向、S1 体检五组、补录核对两条、`describeScopeCommand` 四种、来源标注覆盖匹配一条、剥壳行为不变），并接入默认链路（`package.json` 增 `test:identity`，`scripts/run-tests.mjs` 增 `identity` 套件，`test/test-runner.test.mjs` 的套件数断言 15 → 16）。全量 `node scripts/run-tests.mjs` 十七套 PASS（revisions / provenance / acceptance / identity / ledger / runtime / host / gatemode / subagents / integration / client / install / layout / checks / spawn / publish / runner）。版本 0.1.40。

## 0.1.39

- **G34 只读命令用 \`&&\` 串成一条就被整条拒绝，连写进清单都不可能**。判定单元是「整条命令行」：\`SHELL_ESCAPE_HINTS\` 的字符类里有 \`&\`，命中即拒且不看阶段，于是 \`git status && git log --oneline -3\` 在 S1–S4 全被拒，清单录入又跑同一道检查，预先授权这条路也堵死。方向与越权相反：合法的只读组合取不到信息，S1 最吃亏。
  - ① **判定单元拆到每段简单命令**：新增 \`lib/shellchain.js\` 的单遍词法扫描器 \`splitCommandChain\`，引号与反斜杠感知，只在引号外把 \`&&\` 当分隔符；段数上限 4；每段各自 \`stripHarmlessSuffixes\`、各自查逃逸选项、各自过只读白名单/清单，全部命中才放行，任一段不命中就指出是第几段。顺序必须是「先切段再逐段剥后缀」，否则 \`npm test 2>&1 && npm run lint\` 中间那段的 \`2>&1\` 剥不到。
  - ② **只放开 \`&&\`**：\`;\`（无条件接着跑）、\`||\`（前一段失败后继续）、单 \`&\`（丢后台）、\`|\`（换执行体，只保留 \`| head\` / \`| tail\` 收尾）、\`(\` \`)\` \`{\` \`}\`、反引号与 \`$(\` 全部保持拒绝，并各给一句专属理由，不再是笼统一句「可能写盘或执行任意代码」。空段、超 4 段、未闭合引号也各有文案。
  - ③ **四处判定同源**：执行侧 \`shellDenial\`、子代理只读通道 \`readonlyDenial\`、清单录入 \`normalizePendingScope\`、验收记账 \`commandAuthorized\` 共用同一套切分与 \`readonlyCommandOk\` / \`chainCoveredBy\`。\`SHELL_READONLY\` / \`SHELL_GIT_BRANCH\` / \`readonlyCommandOk\` / \`normalizeScopeDir\` 从 \`lib/index.js\` 下沉到 \`lib/shellchain.js\`，避免各写一份又出现分叉。
  - ④ **参数还原视图**：抹白副本之外新增 \`effectiveArguments\`（去引号、按 shell 规则还原反斜杠），修掉 \`git diff --outp\ut=/tmp/x\` 与 \`git diff "--outp\ut=/tmp/x"\` 两条绕过——旧实现把 \`\X\` 连同下一个字符抹成空格，逃逸检查看不见 \`--output\`，而 git 真的写了盘。
  - ⑤ **验收记账对齐执行侧**：\`commandAuthorized\` 先看只读白名单，再按段比对清单；只比命令不比目录（执行目录要到执行时才知道，验收证据里没有这个字段）。
  - ⑥ **界面文案**：命令清单说明写明「用 && 连接的多段命令，每一段都单独判定：要么整条写进清单，要么每一段各自在清单里」。

  验证：\`test/host.test.mjs\` 新增三组 G34 用例（四阶段放行 \`git status && git log --oneline -3\` / \`ls && pwd\` / \`git status && git diff\`、段内无害收尾 \`git status && git log | head -5\`、引号里的 \`&&\` 与 \`|\` 当参数；一段不合法整条拒并指出段号、部分覆盖不放行、只读+清单混合放行；\`||\` \`;\` \`&\` \`| cat\` 空段 5 段 未闭合引号全部拒，反斜杠/引号拼接仍被识别）。\`test/acceptance.test.mjs\` 新增只读命令记账用例。全量 \`node scripts/run-tests.mjs\` 16 套 PASS。版本 0.1.39。

## 0.1.38

- **G18 体检判定不准：危险写法认不出，程序在不在也只看名字**。两处方向相反的错判都出在体检侧字段上，而体检结论直接进入 scope 评审与 S4 验收，判错会让整套风险提示失去意义。
  - ① **超宽命令只认「管理器名 + 单个星号」**：`BROAD_COMMAND` 是 `^(?:名字)\s+\*$|^\*$`，实测 `npm *` 命中、`npm exec *` 与 `pnpm dlx *` 不命中，而执行侧 `scopeCommandMatches` 对 `xxx*` 是前缀放行——于是 `npm exec *`（等于授权安装并运行任意第三方包）在体检里一声不响，到 S2 却真的放行。改法不是枚举危险子命令（`exec`/`dlx`/`publish` 只覆盖想得到的那几个，`npm x *`、`uv run *` 换个写法就漏），而是把判据收成与执行侧同一条：**以 `*` 结尾就算超宽**，唯一例外是登记表里声明了有界写法的 `npm run *` / `pnpm run *`（只能在 `package.json` scripts 里选）；`yarn run *` 与 `bun run *` 不算有界（yarn 1 会回退到 `node_modules/.bin` 里的任意可执行，`bun run` 能直接跑文件）。`BROAD_COMMAND` 换成 `isBroadCommand(entry)`，先剥 `[目录]` 后缀再判；顺带删掉 16 个生态条目里无人读取的 `broad` 字段，换成真正被读取的 `bounded`。
  - ② **可执行性体检只问名字**：`resolveExecutable` 两处判定都是裸 `existsSync`，于是同名目录、没有执行位的文件都被判「找到了」，真到 S2 执行时才 126/127。改成 `statSync` 后区分三种原因（`missing` / `directory` / `not-executable`，POSIX 下判 `mode & 0o111`，Windows 的可执行性写在 PATHEXT 上故不判权限位），`reason` 一并带回返回值；PATH 上撞到同名目录会继续往后找，而不是直接判死。
  - ③ **文案与档位跟着改**：`command-runtime-missing` 按三种原因分桶说话（「命令本身找不到：X」/「X 是个文件夹，不是可执行文件」/「X 没有执行权限，POSIX 下要 chmod +x」），修法各不相同；`over-broad-command` 从 `risks` 升为 `blockers`——清单写 `npm *` 等于授权执行任意命令，不该由用户点「接受」拍板。

  验证：`test/acceptance.test.mjs` 补 `npm exec *`、`npm exec --package *`、`npm x *`、`pnpm dlx *`、`yarn dlx *`、`bun x *`、`uvx *`、`uv run *`、`pipx run *`、`cargo install *`、`go install *`、`docker run *`、`composer global require *` 判超宽并断言以 `blockers` 拦下提交，`npm run *` / `npm run * [packages/web]` 仍不超宽；新增「可执行性体检不只看名字」用临时目录造同名目录、无执行位文件与正常可执行文件，断言 `reason` 分别为 `directory` / `not-executable` / 空。并发重跑 `test/acceptance.test.mjs`（48）、`test/host.test.mjs`（469）、`test/integration.test.mjs`（45）、`test/runtime.test.mjs`（25）、`test/client.test.mjs`、`docs/verify-layout.mjs --self-test`（25）、`scripts/verify-checks.mjs`（735 calls in 13 files）全通过。版本 0.1.38。

## 0.1.37

- **G29 连续退回没有收敛判据：改道只认测试、评审历史不留、退回清单把「必须修」和「可以商量」一起发给 Agent**。四道缺口合起来就是「改 → 评 → 退」这个循环没有出口：评审可以无限打回，改道保护只覆盖测试侧，次数记不下来，历史留不下来，建议还在不断派活。本轮把判据收成一条、历史留成账、清单分成两份。
  - ① **判据收口**：测试侧的 `testStall` 与评审侧各写一套的连退判定合并为 `lib/ledger.js` 的纯函数 `observeStall({ keys, previous, limit })`，返回 `{ keys, streak, reached, redirects, history, redirect }`；两侧只是 key 不同（测试侧是未通过 AC 的 `gapKey`，评审侧是本轮阻塞发现的 id）。`testStall` 保留为薄包装，原 5 组用例不变。顺带修掉一条死分支：`decideGate` 从 S3 点「退回开发修复」时 reason 记成 `'user'`，`rollbackTo` 里 `reason === 'review-rejected'` 的判定在真实点击路径上永远不成立——评审侧改道是只有测试才走得到的路。现在 S3 退回记 `review-rejected`。
  - ② **换方案不背旧账**：真改道回 S1 时把连退轮数 `streak` 置 1，旧账（`flow.findings`）继续留着供复盘。判据刻意不读账本的 `rounds`：`rounds` 跨改道累加，改道后第一次退回又是第 3 轮，等于换方案零次机会。也刻意不按「第几轮方案」隔离账本条目：换方案后同一处问题通常仍会被重新报出来，隔离会让它在新一轮里变成另一条，连退判据永远从 1 开始、再也到不了上限。
  - ③ **作业单与提示分开**：退回清单拆成 `agentNote`（只序列化 `items`，建议仅报条数并注明「不计入修复要求、不要主动改」）与界面侧的明细清单。此前 `advisories` 与阻塞项混在同一条 JSON 里发出去，Agent 会全修，于是每轮都修出新发现。
  - ④ **改道要讲人话**：新增 `redirectNote`，退回文案念出「卡在哪几条 AC / 哪几处发现、为什么改道、这是第几次改道」；`flow.lastRedirect` 只在真改道时置位，升档之类别的原因退回 S1 不会被说成改道。
  - ⑤ **评审历史轻量留档**：`flow.reviewHistory[]` 每轮记 `{ round, blocking, advisories, at }`（最多 5 条），工作台在评审卡上加趋势行（「同一批阻塞发现已连续退回 N 轮…」「每轮趋势：第 N 轮 阻塞 x · 建议 y」）。

  验证：`test/host.test.mjs` 新增「G29 评审连退」5 条（前两轮留在 S2 且逐轮记账、第三轮改道 S1 且 `streak` 归 1、`flow.rollback.redirected` 恰 1 条且带 `findings` 不带 `gaps`、文案含「已改道 S1」与发现位置摘要及「这是第 1 次改道」、退回清单只发 `items` 并把建议降为条数）；`test/client.test.mjs` 新增 2 条趋势行用例（连退两轮画出「每轮趋势」与「再退 1 轮就会改道」；只有一轮时不画趋势）；`test/ledger.test.mjs` 新增 2 条纯函数用例（同一批累加 / 换批重置 / 到上限改道并留档、改道后从第一轮重新数与改道次数跨轮累加）。`npm test` 十六套全 PASS。版本 0.1.37。
## 0.1.36

- **移除「整轮复用」机制**：`flowgate_review` / `flowgate_test` 的 `reusedAngles` / `reusedDirections` 参数、`flowgate_review_run` / `flowgate_test_run` 的 `reuse` 参数、`flow.carryOver` 与视图里的 `carryOver`、回退时的 `carryOverOf` / `carryOverAdvice` / `reusePlan` / `mergeReusedAngles` / `mergeReusedDirections`、客户端评审与测试卡片上的「复用上轮」徽标和提示，全部删除。
- 理由是它已经不干活：判定条件是「整仓内容快照一字不差」才复用，而回退到 S2 后必然有改动，四轮实测 `reused` 恒为 `[]`；0.1.35 的发现账本接管了跨轮记忆，账本按 `file:line` 是否被本轮 hunk 覆盖来判 `fixed` / `persisting`，比「整仓相同」精确得多。留着只会让代码里有两条记忆路径，读者分不清哪条算数。
- 副作用：阶段摘要里的评审 / 测试规模只剩 `total`（不再有本轮 / 复用拆分）；仅验证复用的三组测试（host 的部分重跑与快照变化、subagents 的全量复用）删除，新增的账本用例覆盖跨轮记忆。
## 0.1.35

- **G42 评审每一轮都在整仓重新采样：连退三轮 17 条意见按行号零重叠，按主题只有四类各被提了三次**。根因不在 Agent 偷懒，而在评审的输入与输出两侧都没有「增量」这个概念：`collectChanges` 只记文件与增删行数，于是 `BOUNDARY_ENUMERATION` 第 1 条要求「把该文件的每个导出函数都算作被改函数」，8 个文件 × 六维矩阵的下限就是几百格；回退时 `rollbackTo` 又把 `flow.review = null` 清空，`carryOver` 只外露 `{id, name, reusable}`，复用判据是整仓快照相等——而 S2 每轮必然改文件，四轮实测 `reused` 全是 `[]`。本轮把三件事一起换掉。① **输入换成 diff**：`gitSummaryText` 与 S2 的采集命令增加 `git diff -U3`，新增 `parseHunks` 解析成 `devChanges.hunks`（文件、起始行、逐行 add/del/ctx，超限截断并记 `diffTruncated`）；评审目标改为 hunk 覆盖的文件，`BOUNDARY_ENUMERATION` 第 1 条改成「只枚举 hunk 前后各 3 行内出现的函数，hunk 之外的导出函数不是本轮改动」，只有拿不到 hunk 时才退回整份 scope 并在提示里注明这是降级路径。② **产出变成追加账本**：新增纯函数模块 `lib/ledger.js`，`flow.findings[]` 每条有稳定 id（文件 + 括号内函数名 + 归一化摘要的 sha1，换行号仍是同一案）、`firstSeenRound` / `lastSeenRound` / `rounds` / `state`（open / persisting / fixed / waived / refuted）；每轮评审先按本轮 hunk 对账上一轮的 `open` 条目，覆盖到的判 `fixed`，再报的判 `persisting` 并把 `rounds` 加一，报告里只出现本轮新增与必须继续上报的持续项，界面前缀「（持续第 N 轮）」。③ **建议有了出口**：`blocking === 0` 时门禁主按钮变成「接受 N 条建议并进入测试」，服务端把本轮可见条目标 `waived` 并写 `flow.waivers[]`，此后同一 id 不再上报；`accept-risk` 不再因为「没有阻塞发现」被 409 拒绝，卡片上的建议明细也从「另有 N 条」变成可展开的清单。配套四件：单轮 findings 上限 8 条（超出的只在 `coverage` 记总数，`FINDINGS_LIMIT` 仍是保存上限）、提示词里「对不上 AC 会被降级成建议」这句明示的「多报无妨」改成计入本角度误报统计、每轮额外交给评审一个非改动文件做轮转审计（`reviewAuditCursor`，n 轮覆盖全仓）、同一处持续 3 轮（`REVIEW_STALL_LIMIT`）即触发 `flow.rollback.redirected` 改道回 S1——此前改道只认 `test-rejected`，评审退回时 stage 是 S3，签名恒为空，所以连退三轮也从未改道。

  验证：新增 `test/ledger.test.mjs` 8 项（id 与行号/标点无关、hunk 区间不给删除行分行号、两轮 persisting、hunk 覆盖判 fixed、fixed 后再报重置、waived 不回流、visibleEntries 只给本轮）；`test/host.test.mjs` 新增「没有阻塞发现时仍记录建议与账本轮次」与「接受建议后进入 S4 并留下 waiver」；`test/subagents.test.mjs` 的提示词断言从「全量枚举 / 发现一个报一个」改成「增量枚举 / 单轮最多输出 8 条」；`test/runtime.test.mjs` 与 `test/test-runner.test.mjs` 的 fixture 复制清单补上 `lib/ledger.js`，套件总数 15→16。`npm test` 十六套全 PASS。版本 0.1.35。

## 0.1.34

- **G21 收尾三处：界面还在念「会被自动结束」、文档还写着旧判死、改需求不清计数**。① `lib/client.js` 的 S1 退回说明不读 `strikes.stalled`，第三次退回后仍说「同一批缺口再出现一次，这条流程会被自动结束」——宿主早就改成停在 S1 了，这句是假消息，而且流程停住时界面不给任何「请选一条路」的提示。现在分两支：未到上限说「下一次会停在 S1 等你决定，不会自动结束」，到上限说「已经停在 S1：不会自动结束，也不会再自动重试」，并按实际可用的出路编号列出（没有待补命令时不提那条无处可点的路）。② `docs/development.md` 仍写「缺口签名 = code 拼串、三次就 `cancelFlow`、字段在 `flow.scopeRiskStrikes`」，三处都与现状不符；改为带 AC 身份的签名、停在 S1 三选一、`flow.scopeCycle.strikes` / `.riskLast`，并补上 `scopeCycle` 的结构与换轮语义（`docs/` 里此前一个字都没有）。③ 点「修改需求」只清 `draft` / `dropped` / `risks` / `requests`，没清 `strikes` / `riskLast`——用户主动改需求是最明确的「scope 内容要变」，Agent 改完重交时只要签名碰巧一样，计数就从 2 跳到 3，刚改完就被判卡住；现在一起清零。
- **S1 门禁不再把上一轮的命令摆在工作最前面**：`gateBlockers` 对所有阶段都把待补命令加在阻塞项首位，回 S1 重写方案时用户第一眼看到的是上一轮被拒的命令，容易以为不处理它交不了件。S1 这一关改为把命令提示挪到末尾并注明「上一轮遗留、与这份 scope 无关，可以先不管；进 S2 前会再问一次」；其他阶段照旧先问。两个队列本身仍然跨轮保留（它们是用户诉求，不是方案作业状态）。

  验证：`test/client.test.mjs` 新增两条界面用例（退回 S1 不再出现「会被自动结束」；连续三次后退回列出可选的两条路、编号随实际条数走）；`test/host.test.mjs` 的「文档在途时点修改需求」用例注入上一轮缺口计数，断言 `revise` 后 `scopeRiskStrikes === null`、`scopeRiskLast` 为空；`npm test` 十五套全 PASS。版本 0.1.34。

## 0.1.33

- **G21 退回 S1 不清 scope 作业状态：新方案背着旧账，还可能一上来就被判「AI 卡死」**：`rollbackTo(flow,'S1')` 只清 `scope` / `doc` / 草稿 / 丢弃清单，另外六个字段原样留着——`pendingCommands`（门禁追问上一轮待补的命令，点「补」还会撞上「这条命令已经在清单里了」）、`declinedCommands`、`scopeRiskStrikes`（连续退回计数，到 3 次直接 `cancelFlow`，新一轮只剩 1–2 次机会）、`scopeRiskLast`（Agent 摘要读到的是上一轮的缺口）、`pendingScopeRisks`（草稿已清空、门禁却说「待批准的方案有 N 条缺口」）、`scopeRequests`（报告没提；S1 反向核对会拿它判「申请单被丢弃」，Agent 在新一轮合理删命令时被拒）。

  改法三层。① **结构层：收进一个值对象，换轮就整块换掉**。新增 `emptyScopeCycle(epoch)`，把上述六个字段连同 `draft` / `dropped` 收进 `flow.scopeCycle`；`createFlow` 用它初始化，`rollbackTo('S1')` 改成整块替换（`pendingCommands` / `declinedCommands` 跨轮保留，其余归零，`epoch` 递增），`repairFlow` 只认「整块可信」或「整块作废」（`repairScopeCycle`），不做逐字段抢救；冷恢复顺带 `delete` 旧顶层八个字段，避免 `{ ...base, ...raw }` 把它们带回成两份真相。以后加字段也不必每处补齐零清单。

  ② **语义层：两个队列不清，改成冻结时对账出队**。`pendingCommands` / `declinedCommands` 记的是用户想补的、拒绝过的命令，属于跨轮的用户诉求；清掉等于把用户的决定一起删了（「不补」只影响要不要再问，不拦放行）。它们跨轮保留，但 scope 冻结时按新 `commands` 清单过滤，已写进清单的自动出队——这堵死了「S4 被拒 → 回 S1 写进清单 → 队列还在 → 点补报错」的死锁。

  ③ **惩罚层：第 3 次不再判死，停在 S1 交回决定权**。同一个信号两头都不准：换了一批 AC、缺口类型没变时签名不变，误杀；Agent 每轮只修一条时签名每轮都变，上限永远到不了。改成到上限只拒绝提交、照常禁止自动通过，但流程停在 S1，门禁给出三选一（自己改 scope / 补一条被拒命令清零重来 / 放弃流程），与「改道不是判死，是把决定权交回给人」保持一致。顺带修 G20 在 scope 侧的同款问题：缺口签名从只取 `item.code` 改成带 AC 身份（`item.acs` 排序后拼 `ac:code`），同一批缺口不再因状态抖动或换 AC 而失真。

  视图层字段名保持不变（`pendingScope` / `pendingScopeRisks` / `scopeRiskStrikes` / `pendingCommands` 等），`lib/client.js` 不用改。

  验证：`test/host.test.mjs` 新增两组用例（同一批缺口连交三次停在 S1、第四次仍不结束；回 S1 后 `epoch+1`、`strikes===null`、`riskLast` / `risks` / `requests` 归零、队列按新清单出队），手工构造的 flow 夹具补 `scopeCycle`，`test/integration.test.mjs` / `test/provenance.test.mjs` 改读 `scopeCycle.draft`；`npm test` 十五套全 PASS。版本 0.1.33。

## 0.1.32

- **改道 S1 之后「同一批」只认 AC id，用户改完验收办法再退一次又被扔回 S1**：`testStall` 比对的是未通过 AC 的 id 集合，而改道 S1 的用意正是换一种能量测的验收办法——用户改的往往就是 `procedure`（甚至 `method`），id 一个字没变。于是回 S1 改完、重新交件、S4 再退一次，判据照样判成「同一批」，`streak` 从 3 累到 4 立刻又改道，补救路径等于只给一次机会；同时 `flow.testStall` 原样保留 streak=3，改道这个动作本身也没在任何地方留下痕迹。

  改法两条并做：① 判据升级成 **AC 身份**：新增私有 `gapKey(gap)`（`lib/acceptance.js`），把 `id` / `method` / `procedure` 三段各自折叠换行、`trim()` 后用 `\u0000` 拼成键；`stallGaps` 返回 `{ id, status, method, procedure }`，`testStall` 比对 `previous.keys` 而不是 `previous.gaps`。换了验证方法或验收步骤就是新的一批，从头数起——这才是「改道」应有的效果。② 改道当场重置计数：`flow.testStall` 置为 `{ ...stall, streak: 1, redirects: 前值 + 1, redirectedAt: nowIso() }` 再进 S1，`repairFlow` 对 `keys` / `redirects` 的坏形状按空数组与 0 兜底。两条缺一不可：只改判据不重置，用户什么都没改就重交一次仍会立刻再改道；只重置不改判据，改完 procedure 也白改。

  回到 S1 要说明白为什么回来：新增 `redirectNotice(view)`（`lib/client.js`），条件 `stage === 'S1' && redirects > 0 && gaps.length`，文案写「这条流程已从测试阶段改道回需求分析 N 次：AC-1（未覆盖）连续没通过，改代码修不好。换一种能量测的验收办法会重新计轮次；照原样重交，退回几次就又会改道。」接入主门禁卡与工作台门禁卡两处——不然用户只看到阶段突然变成 S1，不知道自己是被请回来的。

  验证：`test/acceptance.test.mjs` 新增「改了验收办法就是新的一批：procedure 变了不再算原地打转」（同 procedure 累加 1→2、换 procedure 重置 1、换 method 也重置 1），47 项全过；`test/host.test.mjs` 的 G20 第三条断言改为 `streak === 1` / `redirects === 1` / `redirectedAt` 是字符串，472 项全过；`npm run check` 全绿，`npm test` 十五套全 PASS。`docs/development.md` 的「打回预算」段同步补上身份判据、改道重置与 S1 的说明。版本 0.1.32。

- **「还剩 N 轮」倒计时少算一轮**：`stallNotice`（`lib/client.js`）算的是 `TEST_STALL_MAX - streak - 1`，而改道条件是 `streak >= TEST_STALL_LIMIT`（3）。`streak` 为 1 时明明还能再退 2 次才改道，界面却说「还剩 1 轮」——把最后一个安全轮次说没了，用户会以为下一轮就改道，而实际上再退一次仍然留在 S2。改成 `TEST_STALL_MAX - streak`。

  验证：随上一条的 host 断言一并覆盖（第三轮才改道、第二轮之后 streak 为 2 且仍在 S2），472 项全过；`npm test` 十五套全 PASS。版本 0.1.32。

## 0.1.31

- **G20 判死判据取错字段：签名用 `item.ac`，账本条目字段却是 `id`**：`lib/index.js` 的 `gapSignature` 拼的是 `.map((item) => item.ac + ':' + item.status)`，而账本条目身份是 `id`（`lib/acceptance.js` 的 `evaluate()` 返回体只有 summary/citations/command/exitCode/artifact/version/status/reason，根本没有 `ac`）。签名于是恒为 `undefined:状态`，不含任何 AC 身份，两头都判不准：换一批完全不同的问题只要数量与状态组合相同就算「同一批」（误改道 S1），真在原地打转时状态抖一下签名就变、计数归零（判死永远不到）。

  改法：删掉 `gapSignature`，新增 `testStall(ledger, previous)`（`lib/acceptance.js`）直接比对**未通过的 AC id 集合**——集合相同才 `streak + 1`，换一批（多/少/换一条）重置为 1，状态抖动不算新缺口，顺序不参与比对，全部通过则清空。阈值 `TEST_STALL_LIMIT = 3`。`rollbackTo` 记 `flow.testStall = { gaps, statuses, streak, at }`，第三次仍是同一批就改道 S1 并解冻 scope。

  顺带修掉两个报告里没提到的真实缺陷：① `view.testStall` 最初落在 `view.doc` 段，界面读不到（`undefined`）——已移到 view 顶层；② 点击侧退回走的是 `rollbackTo(..., 'user', ...)`，reason 是 `'user'` 而不是 `'test-rejected'`，`stage === 'S2' && reason === 'test-rejected'` 的判定永不成立、`testStall` 恒为 null——已按实际阶段推断 reason（`const reason = stage === 'S4' && to !== 'S1' ? 'test-rejected' : 'user'`），并加 `flow.stage === 'S4'` 兜底，调用方少给一次 reason 也不让整条判定失效。

  改道必须可解释可见：退回文案从「用户退回到 S2 修复。」改成「已改道 S1：这些验收标准已连续 3 轮退回仍没通过：AC-1（未覆盖）。改代码这条路走不通，请改验收方案或接受缺口。」，状态码翻成中文（`stallStatusText`）；工作台 S4 门禁卡加 `stallNotice`，给出「还剩 N 轮」的倒计时，最后一轮明说「下一轮退回还是同一批，就会改道 S1 重新调 scope」。

  验证：`test/acceptance.test.mjs` 新增 4 个纯函数用例覆盖判据本身（同一批累加 1→2→3、状态抖动不算新缺口、换一批/多一条/少一条重置为 1、全部通过清空且空账本返回 null），46 项全过；`test/host.test.mjs` 新增 G20 端到端一组 6 条，真实跑三轮退回，断言前两轮留在 S2 且 streak 1→2、第三轮改道 S1 且 scope 未冻结、审计流恰好 1 条 `flow.rollback.redirected`；host 472 项全过；`npm run check` 全绿，`npm test` 十五套全 PASS。版本 0.1.31。

- **退回累计账：`rollbacks` 只增不减，且三处可见**：此前退回次数只留在 `lastRollback` 里（只记最后一次）与审计流里，工作台与 `flowgate_status` 都看不到「这条流程已经退了几次」。现在 `flow.rollbacks = { total, byReason, skipped, last }`：`byReason` 按 `user` / `test-rejected` / `review-rejected` / `scope-commands-missing` 分档，`skipped` 记被幂等拦下的重复退回（不计入 `total`——状态没动，算进去会虚增）。与 `testStall` 分工不同：后者判「是不是在原地打转」、会重置；前者跨回退累积，回 S1 清 scope、清产物也不清零。三处可见：`flowgate_status` 的 `rollbacks` 字段与 summary 一行「本流程已退回 N 次（测试未通过 2 · 评审未通过 1）」、工作台门禁卡的退回说明、全局清单行尾的「退回 N 次」。`repairFlow` 对坏形状按「还没退过」处理。

  验证：`test/acceptance.test.mjs` 新增 4 个纯函数用例（46 项全过）；`test/host.test.mjs` 新增 G20 端到端一组 6 条（真实跑三轮退回，断言 streak 1→2→3、第三轮改道 S1 且 scope 未冻结、审计流恰好 1 条 `flow.rollback.redirected`、`rollbacks.total` 3 且改道不清零、summary 念出「本流程已退回 3 次（测试未通过 3）」、退回文案含「AC-1（未覆盖）」），host 472 项全过；`npm run check` 全绿，`npm test` 十五套全 PASS。版本 0.1.31。

- **G35 回执补齐：`*_run` 与 `flowgate_wait` 的中断分支真正带上 `submitted`**：0.1.29 给 `flowgate_review_run` / `flowgate_test_run` 的 output schema 声明了 `submitted`，描述也写着「等待被中断时返回 `halt` 与 `submitted` 回执」；但四个 `halt` 分支里只有 `waitDocGate`（`lib/index.js:5335`）与 `waitDevGate`（`lib/index.js:5514`）把回执 spread 出去，`waitReviewGate`（`lib/index.js:6341` 起）与 `waitTestGate`（`lib/index.js:6650` 起）的同一分支没有这一行——S3/S4 两个入口中断时永远拿不到回执，schema 里那个字段是空的。`flowgate_wait` 的 output schema 也漏了 `submitted`，而它在 S1/S2 的中断分支同样会返回这个字段，`additionalProperties: false` 会把它挡在输出校验处。改法：两处 `halt` 分支各补 `...(wait.submitted ? { submitted: wait.submitted } : {})`，`flowgate_wait` 的 schema 补 `submitted: SUBMITTED_SCHEMA`。测试：`test/host.test.mjs` 的 S3 专项补「等签收被中断仍带回评审报告回执」，`test/integration.test.mjs` 的被取代用例补回执断言，`test/subagents.test.mjs` 新增「`review_run` 等签收被中断时返回 `submitted`」。

  验证：`node scripts/run-tests.mjs` 十五套全 PASS、退出码 0（host 466 项、subagents 88 项、client 255 项、integration 45 项）；`npm run check` 全绿。版本 0.1.30。
- **G35 描述订正：`*_run` 的 description 与 output schema 回到实现**：0.1.28 把 `flowgate_review_run` / `flowgate_test_run` 的 `description` 写成了「交件立即返回（decision=submitted），交完调用 `flowgate_wait`」，但实现里这两个入口仍然是「跑子代理 + 落盘 + 挂起等签收」同一次调用（`await waitReviewGate` / `await waitTestGate`，没有走 `submitGate`）。照描述办事的 Agent 会在调用返回后以为门禁已经开了，再去 `flowgate_wait` 接一张不存在的闸；而这两个入口在中断时返回的 `halt` 与 `submitted` / `waitReason` / `willWake` / `gateId`，又因为 `additionalProperties: false` 的 schema 里没有这些字段，会在输出校验处被挡掉。改法：`description` 改回「落盘后在同一次调用里挂起等签收，中断时返回 `halt` 与 `submitted` 回执」；新增 `RUN_DECISION_DESC` 说明这两个入口的 `decision` 取值里没有 `submitted`；两个 output schema 补上 `submitted` / `waitReason` / `willWake` / `gateId`。`docs/development.md` 的工具索引与「交件与等签收是两个工具」一节同步改成「四个交件工具 + 两个例外」。

  验证：`node scripts/run-tests.mjs` 十五套全 PASS、退出码 0；`npm run check` 全绿（`Module revisions verified (7 modules).`、`Syntax verified (32 files).`、`check contracts verified (721 calls in 12 files).`）。版本 0.1.29。

- **G35 第四层：交件与等签收拆成两个工具**：前三层只让中断返回的那句话带上回执，可中断仍然落在「交件 + 等签收」同一次调用上——Agent 只要不信任那句回执，或者干脆没读到，重跑一遍 `flowgate_review` 依然完全合法：新一轮报告整体覆盖上一份，上一轮的结论不保留，还白烧一轮子代理。话术能缓解，不能从结构上排除。

  改法是一条原则：**交件与等签收各有自己的工具，中断只能落在后者**。① 四个交件工具落盘后立即返回：`flowgate_doc` / `flowgate_gate` / `flowgate_review` / `flowgate_test` 写完盘就 `return submitGate(...)`，返回 `decision: 'submitted'`、`submitted` 回执（`{ kind, label, id, detail }`）与 `gateId`，门禁随之打开、调用立即结束；提示里写清「接下来调用 `flowgate_wait` 等签收：不要重复提交这份产物，也不要先做下一阶段的工作」。② 新增第 11 个工具 `flowgate_wait`：唯一的挂起入口，`gateId` 可选（用来接上一次交件开的那张闸），按阶段分派到 `waitDocGate` / `waitDevGate` / `waitReviewGate` / `waitTestGate`；挂起前先看本阶段有没有产物，没有就当场返回 `stale` 并说清该先交什么。③ `markGateRequested` 收第三个参数 `existing`：交件开闸时记下 `gateId`，`flowgate_wait` 带着它回来就复用同一张闸，不再新开一张。④ `flowgate_gate` 在 S3 / S4 只回 `stale` 并在文案里指路——那两个阶段的产物由 `flowgate_review` / `flowgate_test` 交件、由 `flowgate_wait` 等签收，不要用 `flowgate_gate` 代替。⑤ 重复提交拦截的返回值从 `halt` 改为 `submitted`：内容相同的第二次提交不覆盖、不重跑，直接回「门禁还开着——调用 `flowgate_wait` 等用户点按钮」。⑥ `flowgate_wait` 必须登记进 `PASSIVE_TOOLS`，否则 scope 守卫会以「没有在只读登记表里」拒掉它——漏登记的后果是被拒绝，这正是白名单想要的。⑦ `flowgate_review_run` / `flowgate_test_run` 的 `description` 一度被写成「交件立即返回（decision=submitted），交完调用 `flowgate_wait`」——那是把四个交件工具的语义错套到这两个入口上，实现里它们仍然是「跑子代理 + 挂起等签收」同一次调用。现在描述改回与实现一致（落盘后在同一次调用里挂起，中断时返回 `halt` 与 `submitted` 回执），并给两个 output schema 补上 `submitted` / `waitReason` / `willWake` / `gateId`——中断时这些字段本来就会返回，schema 缺它们会让回执在输出校验处被挡掉。

  代价与防线：拆分带进一个新失败模式「交完忘了调 `flowgate_wait`」，此时门禁开着却没有等待器；用户点按钮仍然生效（`applyAction` 本地推进并补发消息），只是 Agent 要等下一轮才知道。四处测试宿主（`test/host.test.mjs`、`test/integration.test.mjs`、`test/gatemode.test.mjs`、`test/subagents.test.mjs`）统一加了 `chainWait`：交件返回 `submitted` 时自动用 `gateId` 调 `flowgate_wait`，原有两百多处调用不用逐个改。`test/host.test.mjs` 新增「交件与等签收拆开」一组专项——交件立即返回且不挂起、交件后视图 `doc.pending` 为真而 `waiting` 为假（门禁开着、没有等待器）、忘调 wait 时用户点按钮仍生效、`flowgate_wait` 被 abort 时返回 `halt` + `dev-summary` 回执并点名不要再调 `flowgate_gate`、相同内容重交返回同一 `submitted.id`。`test/integration.test.mjs` 的工具清单断言从 10 个改为 11 个。`docs/development.md` 的工具索引补 `flowgate_wait`，并新增「交件与等签收是两个工具」一节。两个 `*_run` 在工具索引里的用途也补上「交件立即返回」。

  验证：`node scripts/run-tests.mjs` 十五套全 PASS、退出码 0（host 465 项、subagents 87 项、client 255 项、integration 45 项）；`npm run check` 全绿（`Module revisions verified (7 modules).`、`Syntax verified (32 files).`、`check contracts verified (721 calls in 12 files).`）。版本 0.1.28。

- **G35 门禁被中断后，Agent 分不清「没提交」和「提交了但没人点」**：Agent 交完评审报告就停下等用户点按钮。这次等待被中断（工具调用超时、宿主重启）时，插件返回的那句话只说「门禁请求被中断了，现在停下来等确认」，从不提「报告已经存好了」——Agent 于是以为没交上，重跑一遍评审：新一轮报告是整体赋值，上一轮的结论被覆盖，还白烧一轮 token；而用户此时点按钮，因为 Agent 正忙，消息只能排进队列，界面上表现为「排队发送」，看起来像按钮失效。

  改法是一条原则：**交件与等签收是两件事，中断只中断后者**。① 中断返回值带提交回执：`gateWaitPayload(outcome, submission)` 新增 `submitted`（`{ kind, label, id, detail }`），四个门禁工具（`flowgate_doc` / `flowgate_gate` / `flowgate_review` / `flowgate_test`）各自传入「这份产物是什么、它的 id、以及一句结果摘要」，中断提示由 `submissionSentence` 拼出「本阶段的X已经提交并保存（id …）……这次不需要重新提交，也不要再调用 flowgate_xxx——重跑会覆盖这份产物，并白烧一轮」。② 中断不再复用「等」这个决策：`decision` 从 `'wait'` / `'pending'` 两种说法统一成 `'halt'`（必须停、不要重试），四个 output schema 的 `decision` 补上 description 说明 `'halt'` 的含义与「不要重新提交」，消除 Agent 的「这次没成功」的解释空间。③ 提交幂等：`flowgate_review` / `flowgate_test` 在写盘前比对上一份产物（`sameSubmission`），内容完全相同就直接返回「已经提交过、本次没有重复提交也没有覆盖」，不再整体覆盖。④ 用户侧：门禁卡与快捷入口点完给一句回音——「决定已生效，Agent 正在等这条门禁，已经直接收到」或「决定已生效，Agent 正在运行，消息排在这一轮结束后送到」；中断场景的说明也从「现在点按钮只会记录决定，不会叫醒 Agent」改成「现在点按钮仍然有效」，因为 `applyAction` 在 `delivered` 为假时本来就会补发一条消息，旧文案把一个有效动作说成了无效。⑤ `flowgate_status` 的 summary 补一行「本阶段产物」，让人不看门禁卡也知道东西已经交上来了。

  防线：`test/host.test.mjs` 的 8 处断言从 `'wait'` / `'pending'` 改为 `'halt'`，中断用例新增「文案里有『已经提交并保存』『不要再调用 flowgate_doc』」与 `submitted.kind === 'doc'`；`test/integration.test.mjs` 的取代用例同步；`test/client.test.mjs` 新增「门禁按钮点完给回音」两组（有人等 / 没人在等）与中断场景回音断言，并把 G40 用例里「不会叫醒 Agent」的断言反转为「现在点按钮仍然有效」+「排在这一轮结束后送到」。

  验证：`node scripts/run-tests.mjs` 十五套全 PASS、退出码 0（host 457 项、client 255 项）；`npm run check` 全绿。版本 0.1.26。

- **G41 补命令退回 S1 只说了「补了哪几条」，没说「拿什么证明它该在清单里」**：用户在门禁上点「补进清单」之后，流程退回 S1，Agent 拿到的只是「用户补了这几条命令」。它有两种同样省事的走法：把命令塞进 `scope.commands` 就交回来，或者干脆不交、等用户自己再点一次。前一种让一份没人验证过的授权直接冻结——命令进了清单，却没有任何验收标准说明它证明哪一条，等于用户批准了一条「跑起来也不知道算不算过」的命令；后一种让用户卡在 S1 上反复点。两头都不是「用户做的决定被认真对待」，而是「决定被当成了一个字段」。

  改法是一条原则：**补录只给入场券，入场要举证**。① 补录时把这批命令记成申请单 `flow.scopeRequests`（命令原文、被拒阶段、当时的现场、被拒原因、时间），S1 的文档卡之前摆出这张单子，写清「每条都要有验收标准在 `verification.commands` 里引用它——没人作证这份 scope 批不了，悄悄删掉同样批不了」。② 举证要求不另造字段：AC 的 `verification.commands` 本来就是「这条命令证明哪条验收标准」的唯一出处，`scopeReadiness` 新增 `supplementedCommands` 输入，补进来却没有 unit / integration 验收标准引用它，就在提交时直接拒绝（`没有任何 unit / integration 验收标准在 verification.commands 里引用它们`），并逐条列出没人作证的命令。③ 撤销补录只能由用户做：重新提交时把补录命令从清单里静默删掉会被拒（`补进清单的命令在新提交里不见了`）——补录是用户在门禁上做过的决定，Agent 替用户抹掉它，事后从记录里看不出来。④ 申请单有明确的作用期：`revise` 清空（用户改的是需求本身，范围要重新谈）、冻结成功后清空，这次补录以 `supplemented` 记进 `scope.frozen` 事件，事后可查。⑤ 三个门禁工具拿到 `scope-reopened` 时返回同一套说明（`reopenedMessage`）：先讲用户补了哪几条，再讲「本阶段的门禁与产物作废，现在停下来」，最后讲清每条补录命令都要写进对应 AC 的 `verification.commands`、原样删掉同样批不了。⑥ 自动模式不是「补录免检」：没人作证时 `scopeReadiness` 在补录当场就报缺口，scope 不会自动冻结。

  防线：`test/host.test.mjs` 新增 G41 一组 8 项——补录后申请单留下命令原文与被拒现场；重新提交时静默删掉补录命令被拒（并断言被拒的提交不能把申请单一起清掉）；补录命令进了清单但没有任何 AC 引用它同样被拒；重新提交取代上一次挂着的等待、旧调用拿到 `pending` + `superseded` 而不是某个决策；申请单在 S1 上标出为它作证的验收标准（`attestedBy: ['AC-1']`）；冻结后申请单清空且 `scope.frozen` 事件里留下这次补录；改需求把申请单一起作废；自动模式下没人作证的补录命令不会自动冻结（scope 未冻结、仍在 S1、申请单还在）。`docs/development.md` 在「命令清单是唯一的执行权限」补一节说明申请单、举证要求与三种拒绝。

  验证：`node scripts/run-tests.mjs` 十五套全 PASS、退出码 0（host 457 项）；`npm run check` 全绿。版本 0.1.25。

- **G04 唤醒协议没有收口：广播式唤醒、被取代无分支、投递结果没传回调用方**：系统在关键节点要「叫醒正在等结果的东西」，但叫醒这件事有三处没管好。① `GateHub.notify` 的 `expectKind` 省略即「谁在等都行」——`supplementScopeCommands` 结尾就是 `notify(sessionId, { kind: 'scope-reopened' }, undefined)`，于是 S1 上正等需求文档批准的工具被这条广播叫醒，`docTool` 再把 `'scope-reopened'` 原样透传进 `decideDoc`，而 `decideDoc` 只认 `'revise'`、其余一律走「批准并冻结」——用户只是补了两条命令，scope 却被冻结、流程进了 S2，同一时刻界面返回的还是 `frozen: false`。② 唤醒值只有 `{ kind }` 一个自由字段，消费端靠 `if/else` 猜，四个门禁工具末尾都留着一句 `message: '门禁结果：' + decision` 的兜底透传，升档发来的 `decision: 'interrupted'` 就这样原样交给了 Agent，它无从判断下一步。③ `notify` 只回一个 `boolean`，「没人等」与「有人等但类型不符」混成同一个 `false`，`decideGate` 在 `false` 时既本地推进又让工具继续挂着，两边状态各自合法却对不上。

  改法是一条原则：**叫醒必须说清「叫谁」与「说了什么」，醒来只认盘上的事实**。① `notify` 的第二个参数改成必填：`'doc'` / `'gate'` / `'answer'`，需要「任意等待器」时显式传 `null` 并在调用点写明意图，传 `undefined` 直接抛「notify 必须显式说明唤醒哪一种等待器（doc / gate / answer）；需要发给任意等待器时传 null。」；返回值拆成三态 `'delivered'` / `'no-waiter'` / `'kind-mismatch'`，只有前者允许调用方本地推进，后两者必须报冲突或走迟到落盘。② 唤醒值收成两种形状：`{ type: 'decision', decision }` 与 `{ type: 'signal', signal }`，`normalizeWake` 按等待器种类对 `WAKE_DECISIONS` / `WAKE_SIGNALS` 白名单逐项校验，不认识就抛「唤醒值不是合法形状」，**安全方向从「看不懂就当批准」反转为「看不懂就报错」**。③ 决策类唤醒不带内容：`docTool` 醒来读盘上的 `flow.doc.decision.kind`、`gateTool` 读 `flow.stages[阶段].gate`，唤醒值只用来确认「哪一类决定来了」——接错线最坏也只是读回用户真点过的那个决定（`decideDoc` / `decideGate` 另有封闭枚举校验，越界值直接抛错而不是被当成通过）。④ 重判类信号（`mode-changed` / `commands-decided`）收进 `awaitGate` 一处分流后 `continue`；`scope-reopened` 对文档等待器是「文档已保留、scope 未批准，原地继续等」，对门禁等待器则带着说明交回调用方。⑤ 「补命令」与「不补」都同时通知 `gate` 与 `doc` 两种等待器（原来补是广播、不补只发 gate，同一张卡片两条路不对称），并把 `supplemented` / `declined` 的命令原文随结果交出去，Agent 不必再猜用户到底补了哪几条。⑥ `decideGate` 改成先落盘再通知，通知撞上类型不符就抛冲突而不是本地推进；`superseded` 沿用 `gateWaitPayload` 的明确指令（报自己的 `gateId`、要求重新调用门禁工具）。⑦ 升档导致的退回不再单独造一个 `interrupted` 决策值：对 Agent 来说它与「退回开发修复」是同一件事，统一走 `back`，评审工具照常返回 `reject`。

  防线：`test/host.test.mjs` 新增 G04 唤醒协议一组 8 项——`notify` 不说明唤醒对象就抛错；唤醒对象说错返回 `kind-mismatch` 且等待器保持挂着；正确送达 `delivered`、等待器消失后 `no-waiter`；投递无 `type` 的旧形状后工具抛「合法形状只有…」且 scope 没有被冻结（这条直接复现了原来的事故）；补命令后门禁工具返回 `reopened`、`next: 'S1'`、消息里带命令原文与「退回 S1 重新批准」，且流程确实停在 S1、scope 未冻结；不补命令时文档等待器继续原地等、scope 仍未批准；放弃流程才叫醒文档等待并如实说是被放弃的。原 G40-19 / G08 的三处 `=== true` / `=== false` 断言改为三态值，D4 与 AC1 两条升档用例的断言由 `interrupted` 改为 `reject`。

  验证：`node scripts/run-tests.mjs` 十五套全 PASS、退出码 0（host 449 项、gatemode 18 项）；`npm run check` 全绿（`Module revisions verified (7 modules).`、`Syntax verified (32 files).`、`check contracts verified (706 calls in 12 files).`）。`docs/development.md` 补一节「唤醒协议」说明两种形状与三态返回值。版本 0.1.24。
- **G07 / G09 流程定位改用会话与流程身份，目录不再充当身份**：两处「用错键」其实是同一个病根——`cwd` 只能回答「东西放在哪」，却被拿去回答「这条流程属于谁」和「这是哪一条」。G07 的残留有三处：`workspaceFlow(cwd)` 按目录 find 出第一条未结束流程下发给所有会话（别人在你的项目里开会话，提示条显示的是你的阶段）；`start()` 与 `applyAction` 的 `start` 分支按 `cwd` 硬拒，抛出「该工作区已有流程在进行」，同目录第二个会话连自己的流程都开不了；冷恢复只按 `header.cwd` 定位快照。G09 是另一头：`/state` 只认 `sessionId`，同一会话先放弃再开新流程后，点历史条目看到的是**当前**那条（`flows` 以 sessionId 为键，新流程直接覆盖旧项），用户以为在翻旧账、看的却是今天的。

  改法是一条原则：**sessionId 说「谁」，flowId 说「哪一条」，cwd 只说「东西放在哪」，三者单向使用，目录永远不能反推身份**。① 删掉 `activeFlowByCwd`（它按 `Map` 插入序返回最旧的一条，全仓已无调用者），换成只读的 `flowsUnder(cwd)`：返回数组、只认 `compareKey(resolve(flow.cwd)) === compareKey(resolve(cwd))` 的精确同目录（子目录里的流程属于它自己的目录），并且**不进任何授权判定**。② `workspaceHint(sessionId)` 改成「我自己的流程 + 同目录邻居摘要」：`flow` 只取自 `this.get(sessionId)`，邻居走 `flowsUnder(cwd)` 过滤掉自己后逐个 `flowSummary()`，返回 `{ path, active, flow, neighbors }`。别人的流程只作为一句告知存在，不再冒充本会话的阶段、也不再给按钮。③ 启动互斥从目录改成会话：`start()` 先 `this.hydrate(cwd)`（冷恢复快照也能被认出来，读盘失败照原样抛、不吞），再按 `this.get(sessionId)` 拒绝，文案改成「当前会话已经有一条进行中的流程（标题，阶段）。要开始新的一条，请先结束或放弃它。」——同目录另开会话不再被挡，同一会话重复启动仍然拒绝。④ 历史详情按 flowId：`view(sessionId)` 拆成 `viewOf(flow, sessionId, attached)`，`attached` 表示流程绑在活会话上；历史快照传 `false`，此时 `waiting` / `waitingKind` / `nudge` / `activity` 一律为空，`doc.interrupted` / `gate.interrupted` / `grill.awaiting` 也不再从活会话的等待器上「借」状态。新增 `flowView(flowId, cwd)`：先查内存里的流程，再 `loadFlowsFromDisk` 找磁盘快照，`repairFlow` 后以只读身份渲染。`/state` 接受可选 `flowId` 与 `cwd`，找不到返回 404「找不到这条流程，可能已经被清理。」。⑤ 客户端 `pullFlow(sessionId, flowId, cwd)` 单独请求历史、**不写进 `entries` 缓存**（缓存键只有 sessionId，塞历史会挤掉当前视图）；`FlowDetail` 新增 `flowId` / `history`，只读时 `DocCard` 只渲染 iframe 并写明「历史记录：需求文档只可查看」，`aside` 换成「这条流程已不在当前会话上，只能查看，不能操作门禁或改设置」，门禁面板与 StartPanel 都不出现；历史行入口传 `{ ...flow, history: true }`，主区「继续流程」仍走实时视图。⑥ `SessionStageHint` 把两种情况分开说：自己有流程时只说自己的阶段；只有邻居时说「同目录另有流程：标题（S2 开发，属于别的会话）」，不再出现「该工作区已有流程在进行」。

  防线：`test/host.test.mjs` 把原「工作区提示与启动限制共用同一条活动流程」整块重写为按会话归属——同目录邻居的 `workspace.active === false`、`flow === null`、`neighbors[0].sessionId === 'owner'`，自己的流程 `neighbors` 为空，子目录与相邻目录邻居为空，冷恢复后邻居仍在但不挡启动，同目录另一会话可启动且两条互不顶替，同会话再启动仍 409，Windows 大小写别名共享目录但归属各算各的；新增「G09 历史详情」用例块，断言放弃后再开新流程时 `/state?flowId=<第一条>` 取回的仍是第一条（标题、`cancelled`、`preset` 全对）、历史视图的 `waiting` / `gate.pending` / `doc.interrupted` / `activity` / `nudge` 全为空、`flowId=f_不存在` 返回 404、已结束的流程仍可读回。`test/integration.test.mjs` 同步改成「流程归属按会话判定」，并覆盖同目录第二个会话启动后两条互不顶替。`test/client.test.mjs` 新增三条：邻居流程只说一句且不冒充本会话阶段、自己有流程时不念邻居、历史详情按 flowId 取且只读（不出现出口门禁、无「批准并冻结 scope」按钮），另加一条「当前流程的详情仍可操作门禁」防止只读改造误伤正常入口。

  验证：`node scripts/run-tests.mjs` 十五套全 PASS、退出码 0（host 441 项、client 253 项、integration 45 项）；`npm run check` 全绿（`Module revisions verified (7 modules).`、`Syntax verified (32 files).`、`check contracts verified (699 calls in 12 files).`）。`docs/development.md:268` 的「工作区已有流程」同步改为「当前会话已有流程」。版本 0.1.23。

- **G08 待答问题没有身份标识：答案会被当成下一题的回答，旧调用的收尾还会清掉新卡片**：上一轮只做到「pending 带 id、超时不清卡片」，答案提交与校验两头仍然没有题号。界面是 1.5 秒轮询刷新的，用户点下去那一刻卡片可能已经换成下一题，而提交的载荷只有 `{ choiceIndex, customText }`——宿主无从判断这是答哪一问，于是旧答案落到新问题上；更糟的是 `choiceIndex` 越界时用 `options[choiceIndex]?.label ?? ''` 兜成空字符串，记录里出现「已答，但答案是空」。并发追问还有第二处：`GateHub.wait` 让新等待直接顶掉旧等待，被顶掉的旧 `askTool` 收尾时无条件 `flow.grill.pending = null`，把后发起的那张卡片一起清掉，用户看到卡片凭空消失、另一个提问继续挂着。

  改法是一条原则：**答案必须说明自己回答的是哪一问，收尾只能收自己那一份**。① 客户端两层都带上题号：`GrillCard` 与 `HintAnswer` 提交 `{ questionId, choiceIndex, customText }`；`GrillCard` 补上与 `HintAnswer` 一致的防迟到保护（`asking` ref 记下当前题号，`pending.id` 变化时一并重置草稿、展开态、报错与提交态，回包晚到而题目已换就丢弃，不拿上一题的结果改这一道的状态）。② 宿主 `case 'answer'` 先核身份再校验其余：缺 `questionId` 抛「答案缺少 questionId：请刷新页面后重新点选当前卡片」，题号与 `pending.id` 不符抛「这道题已经换掉了：你答的是上一问，请以工作台上当前的卡片为准」，两种都保持当前卡片不动、不写记录。③ 补齐三个原先没校验的边界：`choiceIndex >= options.length` 抛「选项超出范围：这道题只有 N 个选项，收到的是第 M 个」，`allowCustom === false` 时 `-1` 抛「这道题不接受自定义答案，请点上面的选项」，选了选项又填自定义文本抛「已经选了选项，就不能再填自定义内容」。④ `GateHub` 的等待器带 `tag`（这里就是题号），`notify` 第四参比对 tag，不匹配就当没人在等、返回 `false`，答案走已有的迟到落盘路径；`askTool` 的等待把 `pending.id` 传进去，别的题目的答案叫不醒它。⑤ `askTool` 收尾只清自己那一份：`cancelled` 与 `answered` 两个分支都先比对 `flow.grill.pending?.id === pending.id`，被取代的旧调用不再动后来发起的新卡片。

  防线：`test/host.test.mjs` 新增 15 项用例，覆盖缺题号、题号对不上（并断言当前卡片与追问记录都没被改动）、下标越界、选项与自定义并存、题号匹配时正常落盘、等待器按题号唤醒、`allowCustom: false` 时 `-1` 被拒；并发追问单独一组用例让两个真实 `flowgate_ask` 撞在一起，断言旧调用报 `superseded` 且不清新卡片、拿旧题号回答被拒、新题号正常作答、新调用拿到的是自己那一问的答案；另有 `notify` 带错题号不唤醒、带对题号才唤醒两条。`test/client.test.mjs` 五处 payload 断言改为带 `questionId`，`test/integration.test.mjs` 的作答请求从状态里取当前题号。`docs/development.md:266` 的行为描述同步更新。

  验证：`node scripts/run-tests.mjs` 十五套全 PASS、退出码 0；`npm run check` 全绿（`Module revisions verified (7 modules).`、`Syntax verified (32 files).`、`check contracts verified (688 calls in 12 files).`）。改 `lib/index.js` 后已跑 `node scripts/stamp-revisions.mjs`（`Updated module revisions: 0/7.`，因为本轮先按 `lib/runtime.js` 的 `moduleSourceRevision` 手工写回过 `FLOWGATE_MODULE_REVISION`）。版本 0.1.22。

- **G22 正文出现 width / align 就被强制判成视觉验收**：`lib/acceptance.js:25-29` 的 `needsMeasurements` 拿 `/宽度|对齐|\bwidth\b|\balign(?:ed|ment)?\b/iu` 扫 when + then 全文，`lib/acceptance.js:36` 一命中就把 `verification.method` 改判成 `visual` 并补上 `tolerancePx: 1`。于是一条「接口返回体包含 width 字段」这种与界面无关的验收被塞进视觉通道，S4 永远拿不到 `getBoundingClientRect` 回执，判 `uncovered`，门禁卡死；更糟的是 S1 与 S4 用的是两把尺——S1 的 `visual-without-measurement` 看 `procedure` 里有没有测量语境（`MEASURE_HINT`），S4 的 `lib/acceptance.js:346` 又看 when / then，两处口径互相矛盾，S1 体检干净的东西到 S4 照样过不去。实测三条普通 AC（`method: unit` 且正文含「width 字段」、`method: manual` 且正文含「左对齐」、`method: unit` 且正文含 `alignment` 字段）全部被改成 `visual`，`scopeReadiness` 只报一条 `visual-without-measurement` 风险、不阻塞，用户照常能批准 scope，然后整轮白做。

  改法是一条原则：**验证方法只由 AC 自己声明的 `verification.method` 决定，系统不再从正文措辞里猜**，把「替你改判」换成「提醒你没说清」+「核对证据和声明是否一致」。① `normalizeCriteria` 只认声明（`METHODS.has(verification.method)`），缺失时降级 `manual` 仅作兜底；真正拦住它的是 S1 新增的硬阻塞 `ac-without-method`（`lib/acceptance.js:167-184`，由 `scopeReadiness` 统一产出，S1 提交与冻结前两处 throw 直接拒绝），文案写明「方法决定 S4 要交什么证据，系统不会按正文措辞替它猜」。② `needsMeasurements` 保留但退成提示：声明 `visual` 却在 `procedure` 里没写怎么测，仍报 `visual-without-measurement`，文案改成直白版——自动视觉采集只支持左右边界测量，颜色 / 字号 / 间距请改 `manual`。③ 反过来，正文读起来像布局却声明 `unit` / `integration`，新增**非阻塞**风险 `layout-method-suspicion`，S1 摆给用户看，但不再替人改判。④ 删掉 `lib/acceptance.js:346` 的 `!needsMeasurements` 分支：声明 `visual` 就必须交 `measurements` + 当前宿主回执，跟正文措辞无关；没有测量时的理由改成「请用 `inspectLayout` 采集真实 DOM 的左右边界，截图与 CSS 字符串不能作为通过证据」。⑤ 方法不匹配的理由补上具体对比（`methodMismatch`：「证据方法 manual 与 AC 声明的方法 unit 不一致：请按声明的方法交证据，或回 S1 改声明」），不再是笼统的「不匹配」。

  防线：`test/acceptance.test.mjs` 的「规范化只认声明」钉住 `unit` 声明不会被正文里的「宽度相同」改成 `visual`；「布局 AC 声明 unit 时只提示不改判；声明 visual 就必须交真实测量」同时守两头——声明 `unit` 时 `scopeReadiness` 的 blockers 为空、risks 恰好是 `layout-method-suspicion`、unit 证据能 `pass`；声明 `visual` 时交 `unit` / `integration` / `manual` 证据一律 `uncovered`，缺 `measurements` 也 `uncovered`，只有真实测量才 `pass`。原来那条「布局 AC 误标 unit…也不能用 CSS 断言绕过」的守门职责没有丢：它守的是「声明 visual 就得量」，而不是「正文像布局就必须量」。

  验证：`node test/acceptance.test.mjs` 42 项全过；`npm run check` 全绿（`Module revisions verified (7 modules).`、`Syntax verified (32 files).`、`check contracts verified (673 calls in 12 files).`）。本轮 `node scripts/stamp-revisions.mjs` 在本机被沙箱拦成 `EPERM`（bash 写 `lib/` 一律拒绝），改用手工按 `lib/runtime.js:21-26` 的 `moduleSourceRevision` 算摘要再写回 `lib/index.js` 与 `lib/acceptance.js` 的 `FLOWGATE_MODULE_REVISION`，`--check` 已回到 0。文档 `docs/development.md:191-205` 的风险码表补 `ac-without-method` 与 `layout-method-suspicion` 两行。

- **G19 数据超限时静默丢弃，丢掉的可能正是结论本身**：三处「装不下就悄悄扔一部分，然后当没这回事」，丢的都是会改变结论的数据。① **报告先截断再统计**：`normalizeSubmittedDirections` 把方向截到 40 个、每个方向的要点截到 200 条，`flowgate_test` 再拿截断后的数组数 `fail`——排在后面的失败根本没被数过，一次大报告里 3 条 `fail` 排在 200 条之后，门禁就判「0 失败」直接放行。② **快照可以写到 8 MiB 以上，读的时候静默跳过**：写入侧只 catch 写盘异常，不检查体积；`loadFlowsFromDisk` 遇到 `size > SNAPSHOT_LIMIT` 直接 `continue`，没有诊断也没有告警，重启后流程凭空消失，而数据其实还在盘上。③ **视觉回执按时间滚动淘汰**：`[...(flow.layoutEvidence ?? []).slice(-19), receipt]` 只留最近 20 张，第 21 张进来时最早那张被扔掉，而它还挂在某条已通过的 AC 的 `evidenceId` 上——下次核算按 id 找不到回执，已经通过的视觉验收倒退回「未覆盖」。

  总规则改成一条：**任何丢弃都必须先于判定发生，并且把丢弃这件事本身写进返回体**。具体三处——① 参与判定的输入超限时直接抛错拒绝，不再截断：新增 `assertDirectionLimits`（方向 > 40、单方向要点 > 200）、`assertAcceptanceLimits`（验收证据 > 160）、`assertAngleLimits`（评审角度 > 40），文案写明「宿主没有截断后再统计」「宿主不会替你丢掉排在后面的证据」；`normalizeSubmittedDirections` / `normalizeSubmittedAngles` / `normalizeAcceptance` 里的 `.slice(` 全部删掉。② 读侧绝不静默：`loadFlowsFromDisk` 跳过超限文件时记进 `loadProblems`（`{ file, reason: 'oversize', message }`），`view` 与 `flowgate_status` 都带出这份清单，工作台直接显示「没有载入，但数据还在盘上」；`persist` 侧同样登记 `persistProblem` / `persistTrimmed`。③ 视觉回执改成**引用保护**：`referencedEvidenceIds(flow)` 收集 `test.acceptance` 与 `review.acceptance` 里还挂着的 `evidenceId`，被引用的回执永不淘汰，其余按时间淘汰，返回体带上 `layoutEvidenceEvicted` / `layoutEvidenceKept` / `layoutEvidenceLimit`。上限同时从 20 提到 200（`LAYOUT_EVIDENCE_LIMIT`），与 `MEASUREMENT_LIMIT` 分开。

  排查中还揪出一个更隐蔽的同类 bug：引用保护的初版写的是 `spare.slice(spare.length - room)`，而 `room`（198）在未到上限时大于 `spare.length`（约 100），`spare.length - room` 是负数，`Array.prototype.slice(-98)` 从末尾倒数取——于是**每加一张回执就丢一张**，总数卡在 101，比原来的滚动淘汰还难发现。改成 `const keepFrom = Math.max(0, spare.length - room)`，并用集成用例把「采集 200 张回执后第一张仍在」钉住。

  防线：`scripts/verify-checks.mjs` 新增「静默截断」静态规则（`scanSilentTruncation`，4 条自检）——三个规范化函数体里出现 `.slice(` 即 FAIL（超限应当抛错拒绝），源码里出现 `.slice(-19)` 即 FAIL（按时间滚动淘汰证据）；找不到这三个函数也报错，防止改名后规则悄悄失效。规则刻意做得窄，只盯这三处，避免被白名单绕过。

  验证是可证伪的：三条反例测试分别钉住三处——`test/host.test.mjs` 里「G19 情况一」提交 41 个方向与单方向 201 条要点都必须被拒绝、恰好 40 个方向且第 40 条是 `fail` 时 `failed === 1`；「G19 情况二」往快照里注入 9 MiB padding 后冷恢复，断言 `active === false`、`loadProblems` 一条且 `reason === 'oversize'`、文件仍在盘上；`test/integration.test.mjs` 里「视觉回执按引用保护」采集超过上限也不让已通过的验收倒退回未覆盖。`node scripts/run-tests.mjs` 十五套全 PASS、退出码 0；`npm run check` 全绿（`Module revisions verified (7 modules).`、`Syntax verified (32 files).`、`静默截断自检通过：4 个用例`、`check contracts verified (673 calls in 12 files).`）。版本 0.1.20。

- **版本号补齐：0.1.17 与 0.1.18 两次提交只改了标题，`package.json` 一直停在 0.1.16**：`17a3970`（G05）与 `a919065`（G36）的提交标题分别写着「升 0.1.17」「升 0.1.18」，但两次提交里的 `package.json` 第 3 行仍然是 `"version": "0.1.16"`。发布脚本的版本闸门按 `package.json` 比对，于是打出来的包叫 `dsh-flowgate-0.1.16-<时间戳>.tgz`，内容却已经包含 G05 与 G36 两轮改动——包名与实际内容对不上，回退时按文件名判断会误判。本轮把 `version` 补到 0.1.19：高于发布目录里的最大版本 0.1.16，也高于 CHANGELOG 里已标注的 0.1.18，闸门能正常放行。下面两条末尾的「版本 0.1.17」「版本 0.1.18」是当时提交标题里的说法，这两轮改动实际随 0.1.19 一起发出。
- **G36 验收证据从「一段文字」改成「可核对的引用」**：S4 的 AC 之前只判 `evidence` 非空——引用写得再离谱、行号早漂了，只要有字就记 pass。现在证据改为结构化字段：`summary`（人读说明，不参与判定）、`citations: [{ file, line, anchor }]`（`anchor` 逐字符照抄被引用行的片段，是主键；`line` 只是定位提示）、`command` / `exitCode`。宿主在提交时读文件核对四件事：文件在项目内且属于 scope（`test/` 下豁免）、行号在 `1..lineCount` 内、`anchor` 在以 `line` 为中心的 ±3 行窗口里真实出现、命令在 AC 的授权清单内且退出码为 0；任一不成立降级为 `uncovered` 并写明具体理由（不判 `fail`，避免让人去改本来正确的代码）。`manual` 只要引用，`visual` 仍走 `evidenceId` + `measurements` + `runtime` 回执，`excluded` 走 G05 的探测记录。`lib/acceptance.js` 新增 `citationSources` / `citationInScope` / `citationProblem` / `evidenceProof`，`lib/index.js` 的 `runtimeOf` 注入 `cwd`、`evidenceSources`、`scopeFiles`（复用 `findingSource` 的 realpath 边界），`ACCEPTANCE_SCHEMA` 与 `normalizeAcceptance` 换字段，界面验收表显示引用列表与命令退出码。文档里 `test/xxx.test.mjs:行号` 形式的硬编码引用同步清零，改写成用例名与断言文本——行号会漂，`anchor` 不会。

  验证：`node test/acceptance.test.mjs` 42 项、`node test/client.test.mjs` 249 项、`node test/host.test.mjs` 413 项、`node test/subagents.test.mjs` 87 项、`node test/integration.test.mjs` 44 项全过；坏例覆盖引用缺失、`anchor` 为空、`anchor` 对不上、行号越界、文件不存在、scope 外文件、命令为空、命令未授权、退出码非 0、方法不匹配、旧版本证据。`node scripts/run-tests.mjs` 十五套全 PASS、退出码 0；`npm run check` 全绿。改 `lib/*.js` 后已跑 `node scripts/stamp-revisions.mjs`（`Updated module revisions: 2/7.`）。版本 0.1.18。
- **G05 三处「判定采信被测方自报」改掉了**：原来的三处判定各有一句话就能免检的通道，现在判定输入只剩系统自己看到的事实和用户在门禁上点的决定。① `excluded`（环境受限）不再提前返回：`lib/acceptance.js:384-401` 要求它来自 S4 的测试报告（评审阶段声明一律退回未覆盖）、`method` 与 AC 的 `verification.method` 一致、附非空 `excludeReason` 与非空 `evidence`，并且必须带 `probe { command, exitCode, failure }`——命令在用户批准的 `scope.commands` 内、退出码是非零整数、失败原文非空，缺任何一项判未覆盖。② `excluded` 重新计入缺口：`lib/index.js:1389-1401` 的 `gaps` 不再减掉它，接受它要单独传 `acceptExcluded: true`，与 `acceptUncovered` 分开两问。③ 评审发现的范围判定只认 `finding.resolvedFile`（`lib/acceptance.js:477`，由 `checkFinding` 读取文件后写入），删掉回退到自填 `finding.file` 的分支；`file` 仍是必填，「scope 外」照旧单独回报给界面而不是判阻塞。④ 逐 AC 覆盖关系只由 AC 侧的 `verification.commands` 声明（`lib/acceptance.js:210-233`）：`command_sources` 只解释命令从哪读出来、`acs` 字段不再参与判定；声明了可执行验证却没写命令、或引用了清单外的命令，都是硬阻塞（`ac-without-command` / `ac-command-not-authorized`）；命令清单超过 `max(8, 可执行 AC 数 × 2)` 也从风险升成阻塞。⑤ `lib/client.js:3118` 的台账行补「环境受限」计数，未验证的 AC 不再在两套账之间消失。

  验证是可证伪的：`node test/acceptance.test.mjs` 42 项全过，其中新增「环境受限不是写句理由就免检」覆盖缺 `probe`、命令为空、命令不在清单内、`exitCode` 为 0、失败原文为空、`method` 不匹配、`evidence` 为空、`excludeReason` 为空、评审阶段声明这九种退路，每项断言回到 `uncovered` 并带对应理由；「重做清单」与「Windows 路径」两条夹具补 `resolvedFile` 后仍各自 1 条真阻塞 + 1 条建议。`node test/host.test.mjs` 413 项全过（两处 unit AC 补 `verification.commands`，G40 夹具去掉 `command_sources.acs`）；`node test/gatemode.test.mjs` 18 项、`node test/integration.test.mjs` 44 项、`node test/client.test.mjs` 249 项全过；`node scripts/run-tests.mjs` 十五套全 PASS、退出码 0；`npm run check` 全绿（`check contracts verified (668 calls in 12 files)`）。改 `lib/*.js` 后已跑 `node scripts/stamp-revisions.mjs`（`Updated module revisions: 1/7.`）。版本 0.1.17。
- **G31 的尾巴：受限环境里「没跑」不再长得像「通过」**：真实 spawn 探针原先嵌在 `test/host.test.mjs` 里——起不了子进程时只打一行 `跳过`、两条用例直接不注册，而套件末尾照样打印「全部通过」，于是「环境不允许」与「用例通过」在输出里完全同形。改动分四处：① 探针搬进独立的 `test/spawn.test.mjs`（`package.json` 新增 `test:spawn`），跑得动就 `全部通过：2 项`，跑不动就打 `未执行：宿主禁止 spawn 子进程（CODE）` 加 `FLOWGATE_TEST_SKIP` 标记；`host.test.mjs` 只保留守卫对 parse 尾参与 preload 的字符串判定，并删掉三条依赖真进程产物的 check（两条真实 spawn、一条 marker 断言；`全部通过` 现为 413 项）。② `scripts/node-test.mjs` 在 `child.error` 属 `EPERM`/`EACCES` 时打 SKIP 并退出 0——进程根本没起来不是测试失败；真跑过但失败的 `child.status` 仍原样传出。③ `scripts/run-tests.mjs` 把三处 `existsSync` 的静默展开改成 `conditional()` 记账，汇总前单列「本环境未接入：…（对应测试文件不存在）」，位置在「=== 测试汇总 ===」之前（元测试对汇总末尾逐行比对，追加在后面会打红它）。④ `scripts/check-syntax.mjs` 的降级说明补上文件数与「只解析、不判 ESM 语义」；`scripts/publish.mjs` 的自测说明补一句「SKIP 表示该方向未在当前环境执行、不计失败，发版前请在可信环境补跑」，不拦发布。

  验证是可证伪的：`node scripts/run-tests.mjs` 十五套全 PASS、退出码 0；`node test/host.test.mjs` 413 项全过、`node test/spawn.test.mjs` 2 项全过；把探针里的 `process.execPath` 换成一个不存在的路径伪造 ENOENT，输出 `未执行…` + SKIP 标记、聚合器判 `spawn=SKIP` 且退出码仍为 0；造一个断言失败的临时测试跑 `node-test.mjs`，退出码仍是 1（跳过判别没有放宽到失败）；临时移走 `test/publish.test.mjs`，聚合器多打印「本环境未接入：publish」、其余套件照常 PASS；`npm run check` 全绿（`check contracts verified (667 calls in 12 files)`）。`test/test-runner.test.mjs:268` 的套件计数由 13 改成 14。版本 0.1.16。

- **发布日志里出现「Stale module revisions」「Usage:」像是在报错，其实是测试夹具**：`test/runtime.test.mjs` 有一条用例故意把模块改陈旧、再故意传错参数，验证 `scripts/stamp-revisions.mjs` 的退出码 1 / 2（`test/runtime.test.mjs:236-252`）；它用 `stdio: 'inherit'` 派生子进程，而 `scripts/publish.mjs:123` 的自测又是 `stdio: 'inherit'`，于是这两行「故意失败」的 stderr 直接进了发布终端，前后没有任何标记。功能一直是对的（发布退出码 0、十四套 PASS、包也打对了），但发布是用户要看懂结果的动作，长得像失败的字样会直接误导。改法：把这类只验退出码的派生改成 `captureSync`（`--check` 与 `--unknown` 两处），并在 `[2/4] 自测` 前打印一句「Stale / Usage 属预期，结论看汇总与退出码」。验证：`node test/runtime.test.mjs` 的 stdout / stderr 不再出现这两行、25 项全过；`node scripts/run-tests.mjs` 十四套全 PASS。

- **G06 stale 分支问的是「有没有 scope」，不是「冻没冻」**：`docTool` 在阶段被并发推进后走 stale 分支，返回 `frozen: Boolean(flow.scope)`——只要方案对象还在就答「已冻结」，与同一文件 `scopeStatus`（lib/index.js:2193）和正常返回（lib/index.js:2263）里的 `flow.scope?.frozen === true` 不一致。本轮复核未能复现误报：入口 lib/index.js:4453 要求阶段必须是 S1，而 `rollbackTo` 退回 S1 时会清空阶段（lib/index.js:2025-2029，门禁回到 `pending`）并解冻 scope（lib/index.js:2040-2042），两者互斥；唯一可达的 stale 来自 `mode-changed` / `commands-decided` 触发的重判竞态（lib/index.js:1570），那时 `decideDoc` 已在 lib/index.js:2357-2362 冻结过 scope。所以这次修的是「同一判定两种写法」的隐患，不是已发生的误报。

  顺手把同一返回里的 `decision` 默认值从 `'approve'` 改成 `'pending'`（lib/index.js:4561）：`docTool` 在 lib/index.js:4529 刚把 `flow.doc.decision` 置空，真走进 stale 时旧写法会把「没读到决策」报成「用户批准」，而用户点的可能是「跳过」。验证：`node scripts/run-tests.mjs` 十四套全 PASS、退出码 0（改 lib/index.js 后先跑 `node scripts/stamp-revisions.mjs`，输出 `Updated module revisions: 1/7.`）；stale 分支本身仍没有夹具覆盖，这里如实记下，不假装有回归测试——不过写回会被源码扫描兜住：`scripts/verify-checks.mjs` 对 `lib/*.js` 逐行匹配行首的 `frozen: Boolean(...)`，命中即 FAIL 并给出文件行号（实测把 `lib/index.js:4563` 改回该写法，退出码 1、报 `lib/index.js:4563`；恢复后输出 `frozen invariants verified (8 files)`、退出码 0）。这条规则只认行首属性写法，内联对象里的同形表达式不在覆盖范围，如实记下。

- **受限沙箱里「一条命令跑全量」是假的：十四套全部 NOT_RUN，退出码 1**：`npm test` 在本机会话里长期只打印十四行 `xxx=NOT_RUN (EPERM)`。看起来像测试坏了，实际是沙箱拒绝**用管道 stdio 派生进程**——`spawn` 本身没问题。同一个子进程换 `stdio: 'pipe'` 直接 `EPERM`，把 stdout/stderr 指向真实文件描述符（`fs.openSync`）却能正常退出并写满输出。`node --test` 恰恰为每个测试文件派生子进程并用管道收输出，于是整套测试在沙箱里集体消失。

  新增 `scripts/capture-child.mjs`：`captureSync(command, args, options)` 与异步版 `capture(...)` 都先开临时文件、把子进程输出指过去、读回、再删（Windows 上删不掉开着的文件，所以先 `closeSync` 后 `rmSync`）；临时文件打不开才回落管道，普通宿主行为不变。返回值与 `spawnSync` 同形，`stdout`/`stderr` 一律是字符串。

  调用点逐个换掉：`test/host.test.mjs` 的 git 探测与 `git(args)` 包装、`node --check` 自检；`test/test-runner.test.mjs` 里「同时跑两个子进程」改用异步 `capture`；`scripts/run-tests.mjs` 自己经 `spawnSync` 收子进程输出，一并改走捕获。两处夹具（`test/test-runner.test.mjs` 的复制列表、`test/publish.test.mjs` 的 `run-tests.mjs` 复制循环）必须同步复制 `capture-child.mjs`，否则夹具报 `ERR_MODULE_NOT_FOUND`。

  生产代码同样中招：`lib/index.js` 的 `gitSummaryText` 原先用 `promisify(execFile)`——宿主没有 shell 服务（例如 dsh-ops 退掉了 shell 行）时，兜底采集在沙箱里会 `spawn EPERM`，变更摘要变成「无法自动采集」。改成 `captureCommand`：同样的文件描述符捕获、同样的 `cwd`/`timeout`/`4MB` 上限，非 0 退出码仍然抛错（错误文案从 Node 的 `Command failed` 改成 `git 退出码 N：stderr`）。

  另外两个连带问题：① `npm pack` 在沙箱里退 1，因为 npm 打包前要往 `%LOCALAPPDATA%\npm-cache\_logs` 写日志，而那个目录被判不可写——`test/publish.test.mjs` 因此给夹具一个临时 `npm_config_cache`（`loglevel=silent` 不管用，实测仍退 1）。② `test/subagents.test.mjs` 是顶层 `await test(...)` 顺序执行的，配上 `--experimental-test-isolation=none` 在 Node 26.13.1 下会**挂死**（三行最小复现即可复现，超时退出 124），所以这一套改回直跑，完成标记从 TAP 的 `# tests N` 换成直跑的 `ℹ tests N`。

  验证是可证伪的：`node scripts/run-tests.mjs` 从「十四套全 NOT_RUN、EXIT=1」变成十四套全 PASS、`EXIT=0`、89 秒；`test/host.test.mjs` 从 414 项变成 417 项，多出来的正是原先被跳过的那三条「没有 shell 服务时改用 child_process 采集变更摘要」。

- **「check 传空函数」这类退化只能靠人眼发现：G13 那五处修完了，同类问题没有防线**：`test/host.test.mjs` 里五处 `check(名称, () => {})` 已经改掉（见下一条），但改掉的是结果，不是成因。成因是「用例名」与「断言」之间只靠一条约定连着——`check` 只负责跑回调、记名字、打印 `ok`，它无法判断回调里到底有没有断言。于是三种退化都长得像通过：回调是空函数、回调里只有 `assert.ok(true)` 这类恒真占位、回调里断言自己等于自己。`test/host.test.mjs` 就还有五处 `check(名称, () => assert.ok(true))`（`G07 异常元数据、循环、断链、服务异常与已结束最近流程安全终止`、`G07 冷启动先恢复再核对身份：本人和完整后代受限，无关及缺失链放行`、`G07 后代相对目标按执行目录解析，嵌套调用和批量 root 不得绕出 scope`、`G07 已结束最近流程的持久化边界在冷热态一致，不套用更远祖先`，以及按 `kind` 循环生成的那条 `G07 ...失败不打断无关或归属无法确认的普通操作，不污染进度`）：断言确实写在 `check` 之前的语句里，但 `check` 里挂的是一个恒真占位——前面那段断言一旦被删，名字照旧打印 `ok`。这类问题靠评审看不出来，靠人记性也守不住，只能交给扫描。

  新增 `scripts/verify-checks.mjs`：对 `test/*.test.mjs` 做一次手写词法扫描，把「代码态」和「注释 / 字符串 / 模板 / 正则」分开——`codeMask` 是一个逐字符状态机，处理转义、模板 `${}` 嵌套（`templateStack`）、正则字面量（靠前一个代码字符是否属于 `REGEX_PREFIX` 判断），产出只保留代码结构的骨架；`skeleton` 把非代码字符换成空格。不用正则直接匹配 `check(`，是因为注释里、字符串里、模板里都会出现这个形状（`test/client.test.mjs` 就有），正则分不清。`findCalls` 只认裸调用（前一个字符不是 `[\w$.]`），跳过 `function check` 定义，并用一条规则排掉对象/类方法简写——右括号之后跳空白若遇到 `{` 就当作定义（`test/subagents.test.mjs:233` 的 `check(name, args = {}, id = sessionId, finalOnly = false) {` 正是这种，第一版把它误报成违约）。`splitArguments` 按顶层逗号切参数，`classify` 只看第二参数：裸标识符（转调）跳过不计，其余判空回调、恒真占位、自己等于自己三类违约。

  扫描器自己也要被证明「判定在判定」：`SELF_TESTS` 18 例走与真实扫描完全相同的 `scanSource`，覆盖空回调（含带空格与 `async` 形态）、只有注释的回调、`assert.ok(true)`（表达式体与块体两种）、`assert.equal(a, a)`，以及全部该放行的形态（正常断言、块体多语句、异步块体）和全部不该误报的形态（字符串、模板、行注释、块注释、正则字面量里的 `check(`、`function check` 定义处、转调）。默认行为改成先自检再扫描——聚合器只能靠 stdout 的完成标记判断成败，两条路共用一个入口才不会漏掉「判定本身坏了」这种情形。命令行支持 `--root`（与 `scripts/check-syntax.mjs` 同形），扫不到测试文件或一处调用都没扫到都返回 1，不假装通过。

  接入两处：`npm run check` 链尾追加 `node scripts/verify-checks.mjs`（现为 `stamp-revisions.mjs --check && check-syntax.mjs && verify-layout.mjs --self-test && verify-checks.mjs`）；`scripts/run-tests.mjs` 的 `testSuites` 在 `layout` 之后按 `existsSync(root + 'test/host.test.mjs')` 接入 `['checks', 'test:checks', /^check contracts verified \([1-9]\d* calls in [1-9]\d* files\)\.$/m]`——与 `publish` / `runner` 同款存在性判断，因为元测试第一个用例的隔离夹具只复制 `scripts/` 与 `lib/`、没有 `test/` 目录，硬接会让夹具汇总凭空多出 `NOT_RUN`。`package.json` 新增 `"test:checks"`，`test/test-runner.test.mjs:260` 的套件计数从 `12` 改成 `13`。

  同时把 `test/host.test.mjs` 那五处 `assert.ok(true)` 改成了真正的断言：新增 `checkAsync(label, fn)` 异步入口（同步 `check` 拿不住 `await`——它在断言跑完之前就记了通过，失败也带不上用例名），五处一律改成 `await checkAsync('<原名>', async () => { ... })`，把原先写在 `check` 之前的断言整段搬进回调，一条断言都没放宽。

  验证是可证伪的：`node scripts/verify-checks.mjs` 输出 `check 契约自检通过：18 个用例` 与 `check contracts verified (668 calls in 11 files).`，退出码 0；临时夹具里放空回调、`assert.ok(true)`、`assert.equal(1, 1)` 三条，扫描器逐条报 `回调是空函数` / `回调里只有 assert.ok(true)` / `回调里只有自己等于自己的断言` 并返回 1；把 `test/host.test.mjs` 第一处搬进回调的断言期望从 `'allow'` 改成 `'deny'`，`node test/host.test.mjs` 立刻打印 `FAIL G07 异常元数据、循环、断链、服务异常与已结束最近流程安全终止 -> Expected values to be strictly equal` 并非零退出，说明用例名重新绑上了失败；改回后仍是 414 项全过。`node --check` 与 `node scripts/stamp-revisions.mjs --check` 通过，`node scripts/check-syntax.mjs` 输出 `Syntax verified (29 files)`。`npm test` 这套聚合器当时在本机会话里各套全报 `NOT_RUN (EPERM)`（宿主禁止测试进程再起子进程），`test/test-runner.test.mjs` 直接跑同样报 `spawn EPERM`，只能逐套直跑；这一限制已在本条上方的「受限沙箱」条目里修掉，现在十四套全 PASS。
- **五条 Hub 用例把断言写在 check 之前，空回调谁都守不住**：`test/host.test.mjs` 里有五处 `check(名称, () => {})`，真正的断言全写在上一行——非法页码/未登记/相对/文件路径/非法请求体，外部快照新增删除损坏修复，规则 ID 重复未知冲突，内存状态优先与取消计数，成员移除与目录消失。断言照常执行、失败照常抛错，所以它们不是「永远绿」；坏在归因与覆盖：断言抛出时 `check` 那一行根本没进去，既不打印 `FAIL <用例名>` 也不进 `passed`，读日志的人只看到一个不带名字的 `AssertionError`；反过来，有人把断言删掉或改成恒真时，这五个名字照样打印 `ok` 并计进「全部通过」——名字说「这组行为有人守着」，实际什么都没守。

  改法是把断言搬进回调：先把每次请求的响应收进局部变量（`invalidPages` / `invalidPaths` / `invalidBodies` / `pageAfterAdd` / `membersAfterRemove` / `pageAfterCorrupt` / `readsAfterPaging` / `pageAfterRepair` / `invalidStatuses` / `afterInvalidRules` / `activeBefore` / `afterCancelPage` / `rulesAfterRemove` / `flowsAfterGone` / `rulesAfterGone` / `membersAfterGone`），再在 `check` 里断言，一条断言都没有放宽。验证方式是可证伪的：把第一处 `invalidPages` 的期望改成 8，`node test/host.test.mjs` 立刻输出 `FAIL Hub 拒绝非法页码、未登记/相对/文件路径与非法请求体 -> Expected values to be strictly deep-equal` 并以非零码退出，说明名字重新绑上了失败；改回后 414 项全过（项数没有变化——这五条此前也计过数，这次修的是归因和覆盖，不是计数）。`npm run check` 的语法自检通过。`npm test` 这套聚合器当时在本机会话里十三套全报 `NOT_RUN (EPERM)`（宿主禁止测试进程再起子进程），只能逐套直跑 `node test/host.test.mjs`；管道捕获已在本条上方「受限沙箱」条目里修掉，现在全量十四套 PASS。

- **语法自检的名单、文档里的模块数量与测试项数都是手抄的，已经对不上**：`check` 脚本用 `node --check` 逐个列文件，`lib/requirements.js` 从没进过名单——它是生产模块，`lib/runtime.js` 的 `HOST_MODULES` 七个之一，被 `test/host.test.mjs` 直接 import，语法错误要等到运行期才暴露；`docs/probe-stage-width.mjs`、`scripts/stamp-revisions.mjs` 同样缺席，而 G12 修复新增的 `scripts/run-tests.mjs` 与 `test/test-runner.test.mjs` 也没进去，手工清单必漏这件事在同一处当场复发了第二次。文档侧是同一类漂移：`docs/development.md` 与 `docs/verification.md` 有三处按「六个宿主模块」写，实际是七个（漏了 `ecosystems.js`）；测试项数在 `docs/verification.md`、`CHANGELOG.md` 里并存 758 / 760 / 763 / 799 等几套互不相容的数字，同一个文件里集成 33 对 41、子代理 82 对 75；`docs/verification.md` 的 30 处 `test/xxx.test.mjs:行号` 引用里有一半已经指向无关代码行或空行；`README.md` 的 `#开发规则` 锚点在 `docs/development.md` 里并不存在。

  自检改为按目录展开。新增 `scripts/check-syntax.mjs`：`TARGETS` 声明 `lib/*.js`、`docs/*.mjs`、`scripts/*.mjs`、`test/*.mjs` 四个目录，`readdirSync` 展开后逐个 `node --check`，新增文件自动纳入，不必再改 `package.json`；`--root` 可指向别处，目录缺失则跳过。宿主沙箱禁止测试进程再起 Node 子进程（`spawn` 与 `execFileSync` 都报 `EPERM`），这时退化为进程内 `stripTypeScriptTypes` 解析并在输出里注明「宿主禁止子进程，已退化为进程内解析」——**EPERM 不是语法错误**，不区分的话全部文件都会被误报成 `Syntax error`（第一版实现就踩了这个坑，已修）。`check` 同时把此前没有任何自动化入口的 `docs/verify-layout.mjs --self-test`（25 项纯函数断言）接进来，最终为 `stamp-revisions.mjs --check && node scripts/check-syntax.mjs && node docs/verify-layout.mjs --self-test`。`stripTypeScriptTypes` 只在真要降级时才 `require`，能起子进程的环境根本碰不到它；它那一条实验性警告走 Node 的默认打印、不经过 `'warning'` 事件，所以在 `process.emitWarning` 这一层精确过滤掉，其余警告原样转发——不用给调用方加 `--no-warnings`，那样会连真正的警告一起吞掉。

  文档改成「不写会漂的数字」。`docs/verification.md` 文件头新增「怎么读这份记录」：每节是时间点快照，项数逐节变大不是矛盾；「六个模块」是 `ecosystems.js` 加入前的说法，现在唯一来源是 `HOST_MODULES`；**引用测试位置一律用用例标题，不写行号**。30 处行号引用全部改成「`test/xxx.test.mjs` + 用例标题」，全文件 `.test.mjs:数字` 命中数归零；「九个入口」与「八个入口」加「当时的」限定；`docs/development.md` 的「六个宿主模块」改为七个，`README.md` 的失效锚点改指 `docs/development.md` 的「规则跟工作区走」；2026-11-21 那节补一段说明 AC-1 的方向级写权限声明（`shellGrant` / `writeGrants` / `needsWrite` / `directionWriteDeclared` 与三个 `toggle*` / `declareDirectionWrite` 动作）已整体移除，那一节只是当时的记录。

  测试：`npm run check` 退出码 0，输出 `Module revisions verified (7 modules).`、`Syntax verified (28 files)` 与布局自检的 `{"status":"pass","checks":25}`，无实验性警告噪音（28 = lib 8 + docs 3 + scripts 6（含本脚本自身）+ test 11）。同步升到 0.1.12。逐套直跑：客户端 249、宿主 414、集成 44、子代理与 provenance / acceptance / runtime / gatemode / install 全通过；`publish` 与 `test-runner` 两套当时在本机宿主沙箱内因禁止子进程（`spawnSync` → `EPERM`）失败，属环境限制，与本次改动无关；管道捕获落地后这两套已能跑通，见上方「受限沙箱」条目。

- **审计流水只记「允许 / 拒绝」：权限模式、退出码与提权申请一概不落盘**：起因是 `auditShell` 的 `detail` 只有命令原文、`outcome`、`reason` 与执行目录。一次 `shell.allowed` 说不清它是在 `workspace-write` 下跑的还是 `danger-full-access` 下跑的，也说不清跑完到底成功没有——`exitCode` 不在事件里，失败与成功在流水上长得一模一样；提权更是完全不落盘：模型重试时带 `sandbox_permissions` + `justification`，判定侧只会照常写一条 `shell.allowed`，事后既看不出「这次执行是在申请放宽权限」，也看不出「放宽有没有真的生效」。三件事叠在一起，事后追责只能回到对话记录里翻，而 `flows.jsonl` 本来就是为了不依赖对话记录而存在的。

  修法分三处。`auditShell(flow, command, outcome, reason, directory, mode = 'unknown')` 新增 `mode` 字段并一路穿到底：`scopeDenial` / `shellDenial` / `runCodeDenial` 各加一个 `mode` 形参（默认 `'unknown'`），pre-execute 入口用 `sandboxModeOf(exec)` 取一次再往下传，`childDenial` 那条审计也补上同一取值。取不到时（宿主没装 `sandboxPolicy`、`resolve` 抛错、返回值不在 `read-only` / `workspace-write` / `danger-full-access` 之内）一律写字符串 `'unknown'`，不省略这个键——省略会让「这次确实没有权限信息」和「这是老版本写下的事件」变成同一种形状，读流水的人没法区分。

  执行结果另起一条事件。新增 `tools/result` 监听（effect 名 `flowgate: shell result audit`），对 `SHELL_TOOLS` 里的工具写 `shell.result`，`detail` 带 `command` / `truncated` / `exitCode`（非整数写 `null`，后台任务与超时都是这个形状）/ `signal` / `timedOut` / `background`（`value.kind === 'background'` 或 `value.jobId` 是字符串）/ `mode`（优先取结果里的 `value.sandbox.mode`，取不到回落到 `sandboxModeOf(exec)`），另有 `sandboxDenied` 与 `failed` 两个只在成立时出现的键。判定与结果是两条事件，不合并：判定发生在执行前、结果发生在执行后，中间可能隔着一次提权重试，合成一条会丢掉「这一轮被判了两次」这个事实。

  提权拆成申请与结论两条。`sandbox_permissions` 落在 `SANDBOX_MODES` 之内时，pre-execute 在判定之前先写 `sandbox.escalated`（`tool` / `command`（shell 工具才带，截断到 200 字）/ `from` / `to` / `justification`），主 Agent 与子代理都记；`tools/result` 里再按结果写结论——结果里实际生效的 `value.sandbox.mode` 等于目标就写 `sandbox.approved`，否则写 `sandbox.denied` 并在 `detail.reason` 写明「提权未生效」。宿主没有可监听的独立提权事件，结论只能从「请求的目标」与「实际生效的模式」两边比对得出，而这两个值现在都落进了流水。

  测试：`test/integration.test.mjs` 新增「审计流水记录权限模式、退出码与提权申请」，断言放行事件的 `detail.mode` 是 `'unknown'`（夹具宿主没有 `sandboxPolicy`，取不到就该写这个字面量）、`tools/result` 监听已注册、`exitCode: 3` 的结果事件、后台任务那条 `exitCode` 为 `null` 且 `background === true`、带 `sandbox_permissions` 的调用写出 `sandbox.escalated` 且 `from` 与 `to` 分别是 `'unknown'` 与目标模式、同一窗口内判定侧照旧有一条 `shell.allowed`（两条事件可以分别过滤），以及 `effective` 命中与未命中分别落成 `sandbox.approved` / `sandbox.denied`。既有断言一条没放宽：`test/subagents.test.mjs:418-421` 的 `deepEqual` 只映射 `[type, detail.dir, detail.cwd]`，新增字段不影响它。`node --check lib/index.js`、`npm run check`（七个模块修订通过）与 `npm test` 十三套全 PASS。同步升到 0.1.11。
- **默认链路「接入即红」：元测试那条「没有 Git 时宿主退出 0」和 publish 的顺序断言同时失效**：`npm test` 里 `runner=FAIL`、`publish=FAIL`，而这两个套件各自单独跑又能过——红的是链路，不是断言。两处根因摞在一起：其一，用例原本把 `PATH` 换成空的临时目录来模拟「没有 Git」，`npm` 跟着一起消失，宿主套件里带 `commands: ['npm test']` 的 scope 提交时体检报「命令本身找不到：npm」，`lib/index.js` 在提交路径上抛出未捕获错误、宿主以 1 退出，剧本从「无 Git 就 SKIP」变成「无 Git 顺带崩」；其二，宿主套件 G40-20 的第二个 `flowgate_doc` 用生产默认上限真实等待 10 分钟，`runSuites` 的 180 秒上限到点直接 `SIGKILL`——只修 `PATH` 的话仍然超时，所以两处必须一起改。

  用例现在只从 `PATH` 里摘掉含 `git` 可执行文件的目录段，`node` 与 `npm` 所在目录原样保留；`node` 目录本身含 git 时，把 `node` 与 `npm` 复制进一个干净的临时目录顶到最前。构造完先用 `spawnSync('git', ['--version'])` 断言 `error.code === 'ENOENT'`，证明「Git 确实不可见」再跑聚合器，断言没有被放宽。G40-20 改为注入 `service.gateWaitOverrideMs = 60`，并在 `finally` 里恢复；顺带修正 `currentService()` 的取值时机（必须在 `makeHost` 之后，否则模拟宿主还没装好，`service.get(sid)` 返回 null）。`test/publish.test.mjs` 的「接入汇总」用例同步到新顺序：`publish` 在 `runner` 之前，`runner` 才是最后一套。

  文档：`docs/development.md` 的 `npm test` 行从「十二套起」改成「全量十三套；`publish` 与 `runner` 按测试文件是否存在接入」，与 CHANGELOG 口径一致。

  测试：`node --test test/test-runner.test.mjs` 与直跑入口都是 15/15，宿主 417 项、publish 26 项全过，`node scripts/run-tests.mjs` 十三套全 PASS、退出码 0；`node test/host.test.mjs` 从十分钟挂起回到秒级。

- **聚合器的元测试自己不在链路上，用 `node --test` 跑还会假失败**：起因是 `scripts/run-tests.mjs` 的默认链路就是 `suites` 这一个常量——`revisions` 套件加 `...testSuites` 十套，里面没有 `runner`，所以 `test/test-runner.test.mjs` 只靠人记得手工跑：谁改坏了 `resultFor` 或 `suites` 都不会有人发现，而改坏的典型形态恰恰是「汇总器开始骗人」，正是当初加 G12 / G14 要解决的那个问题以更难发现的方式回来。三处缺陷是同一条链上的：元测试不在链路里；要接进去得先给聚合器留一条输出通道，否则元测试的 `capture` 只替换 `console.log`，子进程 stdout 会直接写穿到真实标准输出、混进 `node --test` 的 TAP 流；而 `node --test test/test-runner.test.mjs` 本身会假失败——测试运行器给子进程设了 `NODE_TEST_CONTEXT`，元测试 spawn 出来的 `node scripts/run-tests.mjs` 继承它之后按子测试协议自报，父进程看到的是一份伪造的测试结果。

  `runSuites` 的 `options.write` 成为唯一输出通道：缺省仍是 `process.stdout.write`，`resultFor` 在 `spawnSync` 之后按「是不是函数」决定写哪里，既有调用点一行都不用改；`suites` 末尾按 `existsSync(root + 'test/test-runner.test.mjs')` 接入 `['runner', 'test:runner', tap]`，与 `publish` 同款存在性判断——元测试第一个用例的临时夹具只复制 `scripts/` 与 `lib/`、不复制 `test/`，那里仍是 `revisions` 加十套，所以这条接入不会自己套自己。`package.json` 新增 `"test:runner": "node --test --test-reporter=tap test/test-runner.test.mjs"`，与其它 `test:*` 同形。

  元测试自己建输出通道并清洗环境：`capture(callback)` 现在把两个 sink（`write` 与 `console.log`）一起交给回调，调用点写成 `capture((sink) => runSuites([...], { cwd, env: childEnv(), ...sink }))`；`childEnv()` 浅拷贝 `process.env` 后删掉 `NODE_TEST_CONTEXT`，`run`、`runFixture`、两进程并发那组子进程全部改走它。

  测试：`test/test-runner.test.mjs` 新增三条用例——默认链路把元测试自己接在最后并复用 `provenance` 的 TAP 完成标记（断言 `suiteFor('runner')` 存在、command 等于 `package.json` 的 `test:runner`、`suites[0]` 仍是 `revisions`、条数按 `publish` 是否存在算）、接上输出通道时子进程输出不进汇总通道、`NODE_TEST_CONTEXT` 下子进程不继承测试协议；原有 11 条断言一条未放宽。

  文档：`docs/development.md` 的测试章节把默认链路的套数改成「十三套」，`npm run test:runner` 与直跑入口分成两行并说明二者对同一缺陷给同一个结论，另补一段讲接入条件、夹具为何不会自套、以及 `options.write` 与 `NODE_TEST_CONTEXT` 两处机制。

- **门禁等待器只活在进程内存里、还不设超时：发布重启之后 Agent 永久悬挂**：起因是 `GateHub` 的 `this.waiters` 是一个纯内存 `Map`，而 `awaitGate` 调 `service.gates.wait(sessionId, kind, 0, exec.signal)` 时把超时写死成 0——`GateHub.wait` 里 `if (timeoutMs > 0)` 才装 `setTimeout`，0 就是不装。于是「改代码 → 发布 → 重启 → 验证」这条路上每一次重启都会把正在等的门禁等待器一起杀掉，Agent 侧表现为工具调用永久挂起（只有宿主自己的工具超时或用户手动中断才结束）；恢复之后它只知道「停下来等确认」，不知道上次等的是哪一个门禁，也分不清「没提交」与「提交了但没人点」，而 `flowgate_status` 同样查不回这个 id，只能重跑一遍。修 G38、G39 都要走这条路，所以它是「用 flowgate 修 flowgate」唯一会直接阻断的条目。
  门禁请求现在落盘成对象。`markGateRequested(flow, kind)` 写 `{ id: 'gate_' + randomUUID().slice(0, 8), at, kind, endedAt: null, endKind: null }` 到 `flow.stages[stage].gateRequested`，`emptyStage()` 的默认值由 `false` 改为 `null`；旧快照里那个布尔 `true` 由 `gateRequestOf(record)` 兼容成「id / at / kind 都是 null、也没收尾」的五字段对象——`repairFlow` 的 `{ ...emptyStage(), ...saved }` 会把旧布尔原样带回，读 `=== true` 的地方（`doc.interrupted`、`gate.interrupted`）必须同时改，否则重启后旧流程会被判成「没请求过门禁」。
  超时上限默认 10 分钟，工作台可配。`GATE_WAIT_DEFAULT_MINUTES = 10`、`GATE_WAIT_MIN_MINUTES = 1`、`GATE_WAIT_MAX_MINUTES = 60`，`normalizeGateWaitMinutes` 把非有限数、0、负数与越界值一律改回 10——它只接受数字与非空数字字符串，布尔 `true` 不会被解释成 1 分钟（那样「配置写错了」会静默变成「上限被设成最小值」，而写错的人以为自己在用默认值），`gateWaitTimeoutMs(workspace)` 换算成毫秒；`awaitGate` 与 `flowgate_ask` 都改走 `service.gateWaitMs(flow)` 这个唯一解析点（测试用 `gateWaitOverrideMs` 注入毫秒级上限，生产路径永远 null）。0 在配置层明确不接受：不超时正是这条缺陷的来路，界面上写的是「不能设成 0」，服务端遇到越界值会保存默认值并抛一条说明。上限是工作区级的（`config.json` 的 `gateWaitMinutes`，随 `setWorkspaceStages` 一并写回），改了对进行中的流程立即生效，已经挂着的等待器保持它自己的计时。
  等待收尾有记录。被取代时返回值里的 `gateId` 指向「这一次等待自己」的请求：`awaitGate` 在 `gates.wait` 返回前把请求记录附在 `outcome.self` 上（唯一写入点），`gateWaitPayload` 优先从这里取（唯一消费点）——这时盘上的 `gateRequested` 已经是取代者的新请求，读盘会拿错 id、误报 `willWake`。这是一条显式契约，两处注释互相指认。
  等待收尾有记录。`endGateRequest(flow, endKind, gateId)` 写 `endedAt` / `endKind`，把 `flow.gateWaitReason` 设成同一个值，`appendEvent` 记 `gate.timeout` 或 `gate.interrupted`，然后 persist；第三个参数 `gateId` 是守卫——被新的等待取代时新请求已经写了自己的 id，旧调用晚一步回来绝不能把新请求标成「已结束」。`gateRequested` 本身不清：它的含义是「本阶段确实请求过门禁」，不是「有等待器挂着」；清掉会让界面回到「pending 且未中断」，正好把要区分的两种情况合回一种。四个门禁工具与 `flowgate_ask` 的中断分支都带 `waitReason`（`timeout` / `superseded` / `aborted` / `restart`）、`willWake`、`gateId` 三个字段，`decision` 的取值一个没动（`flowgate_doc` 仍是 `pending`、`flowgate_gate` 仍是 `wait`），既有测试与文档不用跟着改。`gateWaitNote` 按 `willWake` 分岔：内存里还有等待器时才说「点了按钮你会收到唤醒消息」，否则明说「现在没有等待器挂着：用户点了按钮只会记录决定，不会叫醒你」，并要求停下来等用户发消息或查 `flowgate_status` 的 `waiting` 字段——原来那句话在这种情况下是假的。
  `flowgate_ask` 超时不再把卡片作废。只有 `cancelled` 才清 `flow.grill.pending`；`timeout` / `superseded` / `aborted` 一律保留，否则用户正看着的卡片会凭空消失。光保留还不够：`applyAction` 的 `case 'answer'` 原来在 `gates.notify` 落空时直接抛「当前没有等待中的追问卡片」，那样做出来的就是「点了就报错」的卡片，所以它现在改为把答案落进 `flow.grill.answered`（事件 detail 记 `late: true`）、清掉 pending，再经 `service.nudges` 与 `wakeAfterAnswer` 唤醒 Agent。视图语义因此分开：`grill.awaiting` 读实时等待器，`grill.pending` 读落盘字段，超时之后是「pending 有、awaiting 无」。不选「超时自动重挂」——追问 id 每轮 `randomUUID`，重挂会把用户正在看的卡片悄悄替换掉。
  重启之后能读回来。`hydrate(cwd)` 里调 `recoverGateRequest(flow)`，判据是「门禁仍 pending、请求没有 `endedAt`、内存里没有这个会话的等待器、这条 id 还没恢复过」，命中就写 `flow.gateRecovered = { gateId, kind, stage, at }` 与 `flow.gateWaitReason = 'restart'`，并 `appendEvent` 一条 `flow.gate.recovered`。不引入 `bootId`：`hydrate` 早有「持久化说 running、进程里没有活体」的先例，而 `waiters` 本来就是纯内存，重启必为空。也不做启动扫全量目录、不引入工作区登记表——第一次有人碰这个目录时补写一次即可。
  `flowgate_status` 的 `waiting` 字段按落盘记录判定（门禁 pending 且这次请求没 `endedAt`），空对象表示门禁没在等或这次等待已经收尾；`summary` 里另起一行把三种情况分开念：「等待器还挂着」「这次等待已经结束，但门禁仍然开着」「没有等待器接着这个门禁」，重启过的再补一句「原来的等待器随进程一起没了」。`view()` 的 gate 段新增 `request` / `recovered` / `waitReason`，`doc.interrupted` 与 `gate.interrupted` 改用 `gateRequestOf`。这两个标记都绑定到「本阶段这一次请求」：`recovered` 要求 `flow.gateRecovered.gateId === gateRequest.id`，`waitReason` 在 `gateRequest` 为空时一律给 `null`。不校验 id 的话，阶段推进之后上一轮的标记还留在 `flow` 上，从没请求过门禁的新阶段会显示「宿主重启过」或「等待已超时」，而它的 `gateRequest` 根本没有 id 可念；`statusTool` 里那行「宿主重启过」同样按 id 比对，不然旧历史会被一直念下去。
  界面不再一句话打发。`gateInterruptedText(view)` 按重启过、等满上限、被取代、被取消分别说明来路，并统一补一句「现在点按钮只会记录决定，不会叫醒 Agent；要让它接着做，请在对话里发一句「继续」」；提示条在「等待器没了、门禁还开着」时不再显示「等待 Agent 下一步」（用户会一直等下去，那正是这条缺陷的表现）；追问卡片在 `awaiting` 为假时说明点选仍会记录答案并叫醒 Agent；设置面板新增「门禁等待」组，输入框限 1–60 分钟、默认 10，附「恢复默认」与保存路径说明。S1 要单独照顾：那个阶段的门禁产物是需求文档，`gateArtifactReady` 对 S1 恒为 false，`gate.pending` 也就恒为 false，等待记录与原因全落在 `doc` 段——`view().doc` 因此同样带 `waitReason`，`gateInterruptedText` 把 `gate` 与 `doc` 两段合起来读，`DocCard` 的中断提示也改用同一句，否则 S1 超时后界面只会说「请求被中断了（工具调用超时或宿主重启）」，说不出到底是等满了上限还是重启过。
  测试：`test/host.test.mjs` 新增 G40-1 ~ G40-17（`gateId` 落盘与 `status.waiting`、超时返回 `waitReason: 'timeout'` / `willWake: false` / 同 `gateId` 且门禁仍 pending、`gate.timeout` 事件、收尾后 `waiting` 为空、冷恢复只写一次 `flow.gate.recovered`、追问超时后点选仍落盘并唤醒、重复点选 409；G40-13 ~ G40-17 专门钉住上限的真源是工作区配置——默认 10 分钟、`setWorkspaceGateWaitMinutes` 的 1 / 25 / 60 三档、`0` / 负数 / 越界一律回落、布尔与空串与非数字串不冒充最小值、`view.gateWait` 的四个字段。没有这一组，把 `gateWaitMs` 里读配置那行换成固定 `60000`，前两组照样全绿），`test/client.test.mjs` 新增 7 项（三种来路文案、提示条、追问卡片、设置面板保存与恢复默认），`test/integration.test.mjs` 的配置键断言补上 `gateWaitMinutes`。
  后续收紧：`gateWaitPayload` 只认 `outcome.self`——`gates.wait` 的每个工具侧结果由 `awaitGate` 统一附上「自己那一次」的请求，`gateWaitPayload` 是唯一消费点；它不再回退读盘上的 `gateRequested`（被新等待取代时盘上写的已是取代者的请求，读盘会把新 id 报给旧调用、还会误报 `willWake`），`self` 缺失或 id 非字符串直接抛显式错误，`willWake` 在中断分支恒为 `false`（这次等待已收尾，等待器即使挂着也属于取代者），`kind` 不是 timeout/aborted/superseded 也直接抛——四条工具侧调用路径只有这三类会走进中断分支，别的 `kind` 深进去只会产出说假话的文案。配套用例：`test/host.test.mjs` 的 G40-18 ~ G40-20 用宿主路径把两次 `flowgate_doc` 撞在一起，断言旧调用收到 `decision: 'pending'`、`waitReason: 'superseded'`、`willWake: false`、`gateId` 是自己那次的 id（与盘上新请求的 id 不同）、文案说明「被新的等待取代」且「不会叫醒你」。

- **发布脚本没有版本闸门：忘了升 `version` 会生成同名 tgz，静默验证旧代码**：起因是 `scripts/publish.mjs` 唯一的防线是一句收尾提醒——「下次改代码后要重新发布，记得先把 package.json 的 version 往上加，否则文件名不变，pnpm 会认为没有变化而跳过解压」。它靠人记住，而忘了不会有任何报错：`npm pack` 照常生成 `dsh-flowgate-<version>.tgz`，同名文件被直接覆盖，脚本退出码 0、输出一切正常、profile 也被改成了新路径，于是「装上了」与「还是旧内容」在日志里长得一模一样。这和运行版本不可观测是同一个循环的两端：一边看不出跑的是哪一版，一边让「发布」这个动作本身可能什么也没做，两者叠加时任何「已验证通过」的结论都不可信。
  新增 `scripts/publish-gate.mjs`（纯函数模块，无 IO 副作用）承载判定：`parseVersion` / `compareVersions` 按数值而非字典序比较（`0.1.10` 高于 `0.1.9`，prerelease 小于同号正式版），`parsePackageFileName` 同时认旧式 `<name>-0.1.7.tgz` 与带戳 `<name>-0.1.7-20261126T1000.tgz`（可带 `-2` 序号），scoped 包名按 `npm pack` 的写法也认（`@scope/pkg` 写成 `scope-pkg-<version>.tgz`）——只认 `package.json` 里的原文的话，scoped 仓库里闸门永远匹配不上，每次都判首发放行，`maxExistingVersion` 只从文件名解析、不看 mtime，`evaluateVersionGate` 给出 `first-release` / `bumped` / `forced` / `not-bumped` / `invalid-version` 五种结论。`formatTimestamp` 精确到分钟且重复加戳不叠加，`uniqueFileName` 在同一分钟重复发布时追加 `-2`、`-3`，`sha256File` / `fingerprintLines` 出指纹。
  `scripts/publish.mjs` 从三步变四步：`[1/4]` 版本闸门、`[2/4]` 自测、`[3/4]` 打包到发布目录、`[4/4]` 更新 profile 依赖声明。闸门排在自测**之前**——忘了升版本时在第一步就停下并 `exit(1)`，不会先花几分钟跑完测试再生成一个和上次同名的包。放行分支分别打印「按首发放行」「X 高于已有最大版本 Y，放行」「`--force`：跳过版本递增检查，仍然继续」（`--force` 跳过的是「必须递增」这条检查，版本本来就更新的场合也会走到这里，所以文案不能写死「不高于」），中止分支打印「版本未递增，已中止发布：package.json 是 X，发布目录里已有最大版本 Y」并要求确需重发时加 `--force`。打包后把 `npm pack` 的产物改名为带时间戳的新名字（冲突时追加序号，旧包原样保留）：先复制成 `<文件名>.incoming` 再 `renameSync` 到位，中途失败只留一个 `.incoming` 临时文件（`finally` 里清掉），不会在发布目录留下「文件名合法、内容不完整」的半包——闸门与 profile 都只认文件名，半包一旦留在那里就会被下次发布当成已有最大版本，而它恰恰是唯一的回退路径。随后打印本次包的 sha256 供人工核对——指纹只作对照，不参与「要不要重发」的判断。`--skip-test` 跳不过闸门，`--no-profile`、`FLOWGATE_PKG_DIR`、`FLOWGATE_PROFILE_DIR` 的既有契约不变。错误路径也都给了显式文案：profile 的 `package.json` 读不了或顶层不是对象时报「读不了 <路径>」并 `exit(1)`，同时打出已打好的包路径与手动接法，不甩 `SyntaxError` 裸栈；发布目录指向普通文件时报「读不了发布目录」，不甩 `ENOTDIR`；版本本来就高于已有最大版本时再加 `--force`，会多打一句「这次没派上用场」——否则这个参数是被接受还是被忽略，两次输出一字不差。`--no-profile` 与「找不到 profile」两种情况下 profile 一个字都没改，收尾就不再叫人 `cd` 进 profile 跑 `pnpm install`（依赖声明还指着旧包，照做只会装回旧版），改为明说「profile 没有改动」。参数这一层也不猜：拼错的 flag（比如少一个字母的 `--no-profil`）直接报「不认识的参数」并列出可用参数后 `exit(1)`——静默忽略的话脚本会照默认去改写 profile，而用户以为只是打了个「只打包」的命令。profile 的 `dependencies` 必须是普通对象：是数组时赋值不报错、但 `JSON.stringify` 只序列化索引项，写回去的文件里根本没有这条依赖，脚本却会打印「old -> spec」并叫你去 `pnpm install`，所以这里也显式中止并报「dependencies 不是对象」。收尾列包是第二次读发布目录，同样包了显式文案，不会在包已打好、profile 可能已改完之后甩一句 `ENOENT` 裸栈让人以为整次发布失败。`dsh.profile.bundles` 只在确实是数组时才谈得上「含不含」：写成字符串时 `includes` 会做子串匹配，`other,dsh-flowgate` 或 `dsh-flowgate-extra` 都会让这条检查静默通过，所以这里按「不是数组」明说无法确认，不靠子串蒙混。
  测试：新增 `test/publish.test.mjs`，26 项覆盖版本解析与比较、新旧两种包名、最大版本不看 mtime、首次 / 递增 / 未递增 / `--force` 四种放行结论、时间戳精确到分钟与重复加戳不叠加、版本号自带时间戳形 prerelease 时不被当成上一轮加的时间戳剥掉、同分钟追加序号，以及九个端到端用例（版本未递增时退出码非 0 且发布目录与 profile 一字未动、`--skip-test` 跳不过闸门、`--force` 成功时新包名匹配 `<version>-YYYYMMDDTHHMM.tgz` 且 profile 指向新包、发布目录指向普通文件时恰以 1 退出且不甩调用栈、拼错的参数与 `dependencies` 非对象时显式中止、版本本来就高于已有最大版本时再加 `--force` 会多打一句「这次没派上用场」而版本没变时不打、profile 目录里没有 `package.json` 时跳过而不是失败且不叫人去 `pnpm install`、`--force` 把版本降到比发布目录最大版本更低时照放行但明说 profile 会被指向一个更旧的包、发布目录建不出来时报「建不了发布目录」而不甩 `EACCES` / `ENOTDIR` 裸栈）。指纹那一条不只断言「输出里有个 64 位十六进制串」，而是拿这个包的 `sha256File` 结果去比对——否则把摘要换成任何常量，用例照样全过。该套件已接进 `npm test` 的汇总：`scripts/run-tests.mjs` 末尾按「`test/publish.test.mjs` 是否存在」条件接入 publish 套件——真实工作副本里它存在，汇总里就多一行 `publish=PASS`；`test/test-runner.test.mjs` 的 fixture 只复制 `scripts/` 与 `lib/`、不复制 `test/`，那里仍是原来十套，汇总行数与顺序不受影响。这条条件本身也有用例钉住（真实汇总里有 publish、fixture 里没有）。
  文档：`docs/development.md` 的「发布到 `file:` 安装」整节重写，补上四条命令（默认、`--skip-test`、`--no-profile`、`--force`）、闸门排在自测之前的理由，以及必须记住的八点（版本不递增就发布不了、确需重发加 `--force`、包名带时间戳、sha256 只供人工核对、`--no-profile` 时 profile 一个字都不动、出错时说清是哪个文件、旧包即回退路径、流程数据不在插件目录）；安装方式对照表与发布示例的 tgz 文件名同步改成带时间戳的形式。同步升到 0.1.7。

- **`test/host.test.mjs` 的版本断言不再钉死具体版本号**：它曾写死 `assert.equal(status0.version, '0.1.5')`，而同一个用例的上一行已经在跟 `package.json` 的 `version` 比——升到 `0.1.6` 之后这两条互相矛盾，host 套件从此一直红着，每次跑全套都要多花一次人工判断「这是不是本次改动弄坏的」。钉死版本号的断言本身也是错的：它把「读到了旧版本」和「根本没读盘」一起断言成通过，还逼着每次升版本都去改测试。现在只跟 `package.json` 比，再校验形状（`^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$`），升版本不用再跟着改测试。

- **评审发现必须带证据，「核实过」与「没核实」在重做清单里分开**：起因是评审报告里的发现只有一句结论、没有任何可核对的东西，于是「核实过」和「没核实」在重做清单里长得一模一样——评审就退化成有概率编造的第二个意见，而「评审通过了」还会被当成事实。发现现在必须写 `kind`（`defect` / `design`）和 `evidence`（该文件源码里真实出现的标识符，不是自由描述）；缺陷另需正整数 `line` 与 `repro.when/expected/actual`（期望与实际必须不同），设计问题另需 `basis.quote`（源码里逐字存在的一行）与 `basis.conflict`；`CRITICAL` / `MAJOR` 另需 `counter.attempt` 与 `counter.survived: true`，写明尝试反驳后仍成立。
  `reviewTool` 的 schema 用 `allOf` + `if/then` 表达条件必填，但容许单条发现先不完整地进入执行阶段——否则一份混着合格与不合格发现的报告会被宿主整体拒绝，合格条目跟着一起丢掉。完整性由 `checkFinding` 逐条执行，`flowgate_review` 与子代理 `flowgate_review_run` 共用这一个校验器；缺字段的条目单独存进 `angle.rejectedFindings`（只记索引、严重度与缺项，不回显原文），同角度的合格条目照常保留。
  文件读不到、标识符不在源码里、行号越界或引文对不上时，发现保留原严重度但标 `unverified`，并给出 `unverifiedReason`。未核实项计入 `counts.unverified` / `counts.unverifiedSevere`，不算阻断项、不进重做清单、只作提示。角度内所有发现都未核实、或有 `CRITICAL` / `MAJOR` 因缺字段被丢弃时，门禁拒绝普通通过；`skip` 全未核实角度会记录 `flow.review.skippedUnverified`。
  子代理自己写的 `verdict` 不再被覆盖：`angle.verdict` 存按已核实发现推导的值，声明值与推导值不一致时用 `angle.verdictConflict` 并列保存两者、界面同时显示，复用角度不重复报告旧冲突。
  界面：发现条目下可折叠查看依据（kind、证据位置、复现三件套或设计依据、反驳记录），未核实与冲突各有徽标，门禁的评审快捷报告新增「因缺少证据被丢弃」一节。`counts` 新增两个键后老快照会缺键，渲染改为逐键兜底合并，避免汇总行拼出「未归属 undefined」。
  测试：`test/provenance.test.mjs` 覆盖未核实与阻断分离计数，`test/subagents.test.mjs` 覆盖手工与子代理两条路径给出相同缺项清单，`test/gatemode.test.mjs` 覆盖全未核实 / 部分未核实 / 严重项被丢弃的门禁行为，`test/host.test.mjs` 覆盖非字符串嵌套字段不写入快照。同步升到 0.1.5。

- **插件代码与运行插件隔离：改用 `file:` 装打包好的 tgz，发布交给 `scripts/publish.mjs`**：起因是排查一次耗时 4 小时的流程——用户报的原话是「用有 bug 的守卫去修这个守卫，这个确实是个问题，那有没有办法代码和插件隔离开呢？等我需要安装的时候才安装过来」。desktop profile 原本用 `link:D:/Projects/dsh-flowgate`，开发目录就是运行目录，保存即生效；而那次流程本身就在改命令判定与 scope 规则，于是改动一边落地一边生效，改错时正常调用也被自己的半成品规则拦下（`node --version && npm --version`、`npm run test:subagents 2>&1 | grep ...`、`git -c core.whitespace=cr-at-eol diff --check HEAD` 三次被拒，理由都是「重定向 / 管道 / 解释器内联」）。
  新增 `scripts/publish.mjs`：跑 `npm test`、`npm pack --pack-destination` 直接生成到发布目录（默认 `D:/Plugins/flowgate-pkg`）、把 profile 的 `dependencies["dsh-flowgate"]` 改成 `file:<tgz 绝对路径>`，并列出发布目录里最近的几个包作为回退选项。它**不执行 `pnpm install`、不重启 DSH**——安装时机留给用户，避免「测完就自动换掉运行版本」。支持 `--skip-test`、`--no-profile`，目录可用 `FLOWGATE_PKG_DIR` / `FLOWGATE_PROFILE_DIR` 覆盖。
  `test/install.test.mjs` 放宽为同时接受 `link:` 与 `file:`：原「profile 的 dependencies 用 link: 指向本仓库」断言（`spec.startsWith('link:')` 加 `realpathSync` 相等）与「node_modules 里已链到本仓库」（`realpathSync(linkedDir) === realpathSync(ROOT)`）把「不隔离」写成了硬约束，换安装方式必然失败。现在改为核对「依赖 spec 以 `link:` 或 `file:` 开头且指向的路径存在」与「安装目录里 package.json 存在」。同时把该测试的检查对象统一到**安装副本**（`installedDir`）：原先 `lib/index.js` 与 `cordis.patch.yml` 读的是 `ROOT`，与其余读安装副本的断言混在一起，两份内容分家后会产生「项目是新的、装的是旧的」这类看起来像代码缺陷的报错，而它其实只是还没发布。工作副本与安装副本版本不一致时只打印一句提示，不参与判定——否则 S4 的 `npm test` 会因为发布节奏失败，正好再造一个死循环。
  文档：`README.md` 安装节补一句开发本插件时为何用 `file:`，`docs/development.md` 的「修改代码后如何生效」改成两种安装方式的对照表并新增「发布到 `file:` 安装」一节（含版本号必须先加、旧包即回退路径、流程数据不在插件目录三点）。

- **命令判定看到的必须是完整命令：换行算分隔符，清单条目还要绑执行目录**：用户报的原话是「命令判定看到的不是完整命令：漏了换行，也不看它在哪个目录下跑」。两处缺陷。一是换行没被当成命令分隔符：`SHELL_ESCAPE_HINTS` 的字符类里只有 `|;&`$<>`，没有 `\r` / `\n`，而 shell 把换行当命令分隔；`stripHarmlessSuffixes` 之后只剥输出收尾，第二条命令原样跟着走；前缀通配 `pattern.endsWith('*')` 只比开头，后面的换行与第二条命令完全不参与判断；`normalizePendingScope` 用同一个正则校验清单条目，所以带换行的条目甚至能被写进清单。二是命令授权不绑工作目录：`shellDenial` 只取 `args.command`，`scopeCommandMatches` 只比 `head.name` 与 `rest`，`working_directory` 挂在 `PASSIVE_TOOLS` 里任何阶段都能 `cd` 到任意目录，`cd` 拦截只存在于子代理通道。合起来就是「清单里批准 `npm run *`，`npm run build` + 换行 + `rm -rf src` 一次调用完成，审计流水只记一条」，而撤销授权与事后追责都依赖这条绑定。
  换行在入口单独判。`shellDenial` 拿到命令先看有没有换行或回车，命中就写一条 `multiline` 审计事件并直接拒绝，理由点名换行而不是混进「重定向 / 管道」里——理由指错分隔符，用户会以为去掉管道就能过。子代理通道的 `readonlyDenial` 用同一条断言，`normalizePendingScope` 也给含换行的条目单独报错文案。`SHELL_ESCAPE_HINTS` 的字符类同时补上 `\r\n`，让 `SHELL_READONLY` / `SHELL_GIT_BRANCH` / `SHELL_PARSE_ONLY` 这几条尾部只接受空格与制表符的白名单也真正只认单行。
  执行目录进清单。条目可以带方括号后缀 `npm run build [packages/web]`，`parseScopeCommand` 拆出命令与目录（`normalizeScopeDir` 只接受流程根之内的相对目录，绝对路径、盘符、`..` 一律判无效），`scopeCommandEntry` 负责拼回原样；没带后缀的条目等价于 `[.]`，只认流程根。`scopeCommandMatches` 新增 `cwd` 参数，先算 `commandDirKey(flow.cwd, cwd)` 再逐条比目录，**精确匹配**——子目录要另写一条，不给「目录前缀覆盖」留口子。`exec.cwd` 从 `pre-execute` 一路传进 `scopeDenial`、`shellDenial`、`scopeCommandMatches`，子代理通道的 `childDenial` 闭包捕获子会话 `header.cwd`，与主 Agent 同一套规则。判定用的目录还要看 shell 工具自己的参数：`shellWorkdir` 取 `workdir` / `cwd` 里第一个非空值（`dir` 不认——它在不同工具里不保证是执行目录，认它会让「按一个实际不生效的目录命中条目」变成误放），相对会话目录解析成 `execCwd`，`shellDenial` 的换行、逃逸、只读白名单、清单命中与审计全部改用这个目录——`ops_bash({ command, workdir })` 里真正决定跑哪个程序的是 `workdir`，只看 `header.cwd` 等于把目录绑定原样交回给调用方。子代理通道同样接上：`childDenial` 的 `scopeShell` 闭包多接一个 `workdir`，`readonlyDenial` 把 `shellWorkdir(args)` 传进去。测试另补 `test/host.test.mjs` 的 workdir 用例（`.`, 流程根、`packages/web`、绝对子目录、`tmpdir()`）、`test/subagents.test.mjs` 子会话 `ops_bash({ command, workdir })` 用例，以及 `test/integration.test.mjs` 的 workdir 审计断言。审计事件 `detail.dir` 与待补队列条目 `dir` 都记下执行目录；补进清单时按 `scopeCommandEntry` 拼回后缀，用户看到的就是「在哪个目录跑什么」。`working_directory` 从 `PASSIVE_TOOLS` 的放行里单独摘出来：S2 / S4 的 `cd` 目标必须仍在流程根之内（含子目录），根外直接拒，S1 / S3 维持原样。
  界面把目录一起摆出来：清单、待补、已明确不补三处渲染统一走 `scopeEntryDir`，带后缀的条目补一句「仅限 packages/web 目录内执行」，说明文案改成「没有后缀的条目只认流程根目录——同一条命令换个目录跑的是另一个程序，所以目录也一起批准」。`BROAD_COMMAND` 先剥后缀再判，`node * [.]` 洗不成合规条目。
  测试：`test/host.test.mjs` 新增 AC-1 ~ AC-6（换行命令四阶段全拒、带后缀条目剥后缀后仍按前缀通配、S1 提交含换行的条目被拒、无后缀条目只在流程根放行、带 `[packages/web]` 只在该目录精确匹配、S2 / S4 的 `working_directory` 只能在流程根内换目录），`test/integration.test.mjs` 新增审计流水与待补队列都记执行目录、命令带 `workdir` 时按 `workdir` 判定且两次审计分别记子目录与流程根、补进清单自动带后缀三项，`test/subagents.test.mjs` 新增子代理与主 Agent 同一套目录规则（含子会话带 `workdir` 的两向断言），`test/client.test.mjs` 新增带目录条目补一句执行目录，`test/acceptance.test.mjs` 补 `npm * [.]`、`node * [packages/web]`、`* [packages/web]` 仍算超宽。文档同步 `docs/development.md` 五处、`docs/verification.md` 新增一节、`README.md` 一句。

- **桌面端能自己开 CDP 了，界面验证不再只能靠手工点**：用户问「这个插件做测试经常遇到实机没办法走，或者 ui 没办法实测，这种有办法解决吗？我应该装什么插件或者做什么设置能解决呢？」。查下来卡点不是缺工具，而是**开不出调试端口**：给 `[DSH].exe` 传 `--remote-debugging-port` 会报 `bad option` 后秒退。扫二进制确认这个字符串来自 Node 解释器的参数解析（邻近 `node.cc:260`），而环境里正好有 `ELECTRON_RUN_AS_NODE=1`——它让 Electron 二进制退化成纯 Node 进程，调试端口参数于是成了非法参数。启动子进程前删掉该变量（连同 `DSH_NODE_EXECUTABLE`、`ELECTRON_NO_ATTACH_CONSOLE`）就能正常起。
  新增 `scripts/start-cdp.mjs`：`--port`（默认 9222）/ `--exe` / `--profile`（默认 `.dsh-flowgate/cdp-profile`）/ `--timeout` / `--dry-run` / `--help`，全中文帮助。可执行文件按 `.exe` 后缀加排除 `uninstall` 查找——安装目录里的文件名带方括号，用通配符拼路径会被 shell 当 glob 解析。端口已就绪时只探测报告、不重复启动，所以它同时是个「CDP 在不在」的探针。`package.json` 加了 `npm run cdp`。
  `docs/capture-ui.mjs` 支持复用模式。Electron 不支持 `Target.createTarget`，`PUT /json/new` 返回 HTTP 500 / `Not supported`，原实现直接抛错退出，所以这个脚本在桌面端从来没跑通过。现在优先新建标签，失败则复用已有 page target 并记下原地址，结束时导航回去；关闭标签只在真的新建过时执行。复用会丢掉那个窗口里未保存的输入，脚本头注释与 `docs/development.md` 都写明要指向 `start-cdp.mjs` 起的临时实例。`package.json` 加了 `npm run ui` 与 `npm run ui:verify`，`check` 里补上两个新脚本的 `node --check`。
  顺带修掉三处早就过时的断言（与本次改造无关，是改组件时漏改的）：启动请求已不带 `summary`（整理稿由宿主在启动时生成）、「当前流程」卡片显示原文且没有 `fg-requirement-original` 节点、规则弹窗里已没有新增表单的复选框。修之前两处必错（`Cannot read properties of undefined (reading 'startsWith')`、`Cannot read properties of null (reading 'click')`），修之后 Electron（复用）与 headless Chrome 157（新建标签）两条路径都是 130 个场景 / 260 次布局快照 / 652 项检查，无脚本异常、无横向溢出、无布局失败，原有标签保持不变。
  验证：`node docs/verify-layout.mjs` 连真实桌面端页面返回 `runtime.status: "verified"`，`hostRevision` 与磁盘一致、`clientRevision` 与期望一致，viewport 1280×820，退出码 0——**版本核对链路第一次在真机上跑通**。`npm run check` 与 `npm test`（九套 763 项）全通过。真实门禁元素的视觉取证仍未执行：当前没有未完成流程，取不到门禁元素，`inspectLayout` 在无 sessionId 时按设计返回 `uncovered`。

- **补命令清单从「随时能加一条」改成「门禁上二选一」**：用户报的原话是「开发过程发现有命令清单需要加，会有一个【查看】按钮，点进去看到命令之后再点击单独加这个命令到这个清单，但是好像任何时候都可以加这个命令进去清单」。根因是补清单被做成了「点一下按钮就把这条命令塞进草稿」的随手操作：`reopenScopeForCommands` 接受任意命令原文，快捷条和「开发变更」「测试命令」卡片都挂着入口，于是「哪条命令该不该授权」这个本该由用户在有上下文时决定的事，退化成 Agent 说一句、用户点一下。同一件事还会被点很多次：`flow.lastDeniedCommand` 是单值字段，开发期间连拒三条命令只能记住最后一条。
  现在被拒的命令先入队，不直接进清单。`shellDenial` 只在 S2 / S4 且命令确实被拒时调 `rememberDeniedCommand`，写进 `flow.pendingCommands`（`{ command, reason, stage, at }`，去重、按 `SCOPE_COMMAND_MAX` 封顶、跨阶段保留，直到用户决定）；单值的 `flow.lastDeniedCommand` 与视图字段 `deniedCommand` 一并删除，`repairFlow` 清洗旧快照里的残留。拒绝文案也换了口径：说明「已记进待补清单」，并明确要求 Agent 在用户决定前不要换别的写法再试一次——那只会多出一条待补命令，不会让这条命令跑起来。
  决定发生在门禁出口，只给两个按钮。`gateBlockers` 拆成两层：外层在待补队列非空时往最前面插一条阻塞项（所以 S1 / S2 / S3 / S4 四个出口都会停下来），内层 `stageGateBlockers` 保持原有三阶段逻辑不变。工作台门禁卡新增 `CommandGapDecision`：逐条列出被拒命令、默认全选、可去掉不想授权的那条，然后「补进清单并重新批准」或「不补，继续」（后者还要二次确认，因为它会写进结项账本）。补走 `supplementScopeCommands`：只接受队列里的命令原文（`resolveChosenCommands` 逐条核对，传队列外命令直接拒），追加进草稿、退回 S1、按新清单重算验收方案缺口；auto 档位下「补」不会把用户选的模式悄悄改回 manual——重算后无缺口就当场冻结并记 `auto: true`，有缺口则自然挂在 S1 门禁上。不补走新增的 `declineScopeCommands`：记进 `flow.declinedCommands`（同一条不再重复弹窗）、清空队列、照常推进，这些命令之后仍然被拒，依赖它们的验收标准在 S3 / S4 账本里记成未覆盖。
  界面随之收口：`CommandAccess` 变成只读展示（清单原文 + 待补列表 + 已明确不补的列表，并说明「补不补在右侧门禁卡上决定」），「查看 scope 问题」里的「只补这条命令」按钮删除，只留「重做文档（回 S1）」与待补命令的说明。`awaitGate` 把 `commands-decided` 也当作「继续重判」的信号——队列空了阻塞项就没了，auto 该当场放行。
  测试：`test/host.test.mjs` 的「变更性 shell 在 S2 被拒」改断言「已记进待补清单」与「不要换别的写法再试一次」，新增「被拒命令进待补队列，供门禁二选一」（断言队列内容与 `stage`、且 `deniedCommand` 字段已不存在），S4 与清单外命令两处文案断言同步改写，「流程结束后视图不再有授权字段」补上两个队列为空，验收方案缺口组改成先让命令真的被拒再补；`test/client.test.mjs` 把「被拒命令给出退回 S1 补清单的入口」整段换成三项——「被拒命令在门禁上给出补 / 不补二选一」（断言命令原文、补的代价、不补的后果，点「补进清单并重新批准」提交 `reopenScopeForCommands` 且 `payload.commands` 只含被拒的那条）、「点「不补」先要确认，确认后才提交 declineScopeCommands」、「取消勾选后只补剩下的那条，按钮文案跟着变」。九套测试 763 项全通过（内容快照 20 / 验收账本 35 / 运行版本 18 / 宿主 319 / 门禁模式 10 / 子代理 74 / 集成 33 / 客户端 237 / 安装 17），`stamp-revisions.mjs --check` 输出 `Module revisions verified (7 modules).`。文档同步：`README.md` 两处、`docs/development.md` 四处把「只补这条命令」「退回 S1 补命令清单」改成门禁二选一。

- **快捷入口要能做完工作台能做的事；S1 的验收方案缺口不再让用户点「接受」**：用户报的原话是「点【批准并冻结 scope】，下方提示我这份 scope 有 2 条验收方案缺口，除此以外毫无动静，我是不是没法进行下去了？」。根因不在按钮失灵，而在缺口被放在了错误的位置：`flowgate_doc` 的 `scopeReadiness` 只把 `blockers` 当拒收条件，`risks` 写进 `pendingScopeRisks` 后照常挂门禁，于是「缺测试命令」「验证步骤点名 scope 外文件」这类该由 Agent 补齐的返工，变成了要用户点「确认接受缺口」才能往前走的一步。用户要的是「快捷入口能看缺口」而不是「用户替 Agent 接受缺口」。
  提交侧现在把 `risks` 也当场退回，文案明确要求 Agent 自己补 scope，不要拿给用户。退回按缺口签名（缺口 `code` 去重排序拼接）计数，同一批缺口连续三次就 `cancelFlow` 结束流程——不这么做，Agent 会一遍遍重交同一份 scope，用户等一个永远不来的按钮。计数与上一轮的缺口原文存在 `flow.scopeRiskStrikes` / `flow.scopeRiskLast`，视图对应 `doc.scopeRiskStrikes` / `doc.scopeRiskLast`，提交成功或从冻结态退回补命令清单时一起归零；`decideDoc` 的 `acceptScopeRisks` 路径保留（冷恢复与旧客户端仍可用），但正常流程走不到了。
  按钮层面按用户逐条要求改：S2 删「跳过门禁直接评审」——`gateValidation` 对 S2 不校验产物，跳过与通过只差一个阶段标记，留着只让人以为省掉了什么；S2 的「回到需求分析调整 scope」改成「查看 scope 问题」并就地展开，与命令被拒的提示合进同一个框，按原因给「只补这条命令」（保留文档、追加命令、按新清单重算缺口）与「重做文档（回 S1）」两个出口；S3 与 S4 删掉「退回说明」输入框——`rollbackTo` 的 `remediationList` 早就按未通过项生成了修复清单，让用户再打一段字既非必填也无处消费；S4 无缺口时只留「结束流程」，有缺口时给「结束流程（需确认）」与「退回开发修复」，前者就地摊开缺口清单再确认，「跳过测试门禁」整条删除（它照样要过缺口校验，结果还比「结束流程」更差，记为 `closure.kind = 'skipped'`）。
  dock 快捷条补上工作台已有的能力：修改需求的意见输入、缺口确认区、scope 问题框、S4 的账本行与缺口清单，全部就地展开，不再因为「那一排按钮摆不下」把能力留在工作台里。
  测试：`test/host.test.mjs` 的缺口组重写为「提交即退回」并新增 `sess-scope-strike` 三振组（三次提交的文案、`finished`、`cancelReason`、两个字段归零）；`test/client.test.mjs` 的 S2/S4 按钮集合、置灰断言、带缺口结束文案、「退回开发不再要求用户写说明」全部按新语义改写；`test/gatemode.test.mjs` 三条依赖「缺口停在门禁卡」的用例改用全人工核验的 AC 造阻塞；`test/integration.test.mjs` 的 `sess-proof` 用例补上测试命令与测试文件。九套测试 758 项全通过（内容快照 20 / 验收账本 35 / 运行版本 18 / 宿主 318 / 门禁模式 10 / 子代理 74 / 集成 33 / 客户端 233 / 安装 17），`stamp-revisions.mjs --check` 输出 `Module revisions verified (7 modules).`。
  `lib/index.js`、`test/host.test.mjs`、`test/integration.test.mjs` 是历史混合行尾（CRLF 与 LF 并存），这次改到的段落被编辑器写成 CRLF，所以这三个文件的 diff 行数比逻辑改动多出一截；仓库没有 `.gitattributes`，`core.autocrlf` 未设置，行尾不参与校验。

- **门禁按钮可点，不等于 Agent 还在等**：门禁等待挂在工具调用上，工具超时、宿主重启或被新的等待取代时等待器就没了（`GateHub.wait` 收到 abort 会 `finish({ kind: 'aborted' })`），而产物已经落地，所以按钮继续可点。这个解耦本身是对的——不然一次工具超时就永久剥夺了用户的批准权。错的是配套的两半都没做到位。
  一半在 Agent 侧：中断时 `flowgate_doc` 返回的原话是「用户仍可在工作台点『批准并冻结 scope』；确认后读取 flowgate_status 就能看到最新阶段」，等于告诉它「你不用停，用户会自己批，之后读状态跟上就行」；`flowgate_gate` 只说了句「门禁还在等待用户操作」。于是出现用户描述的那个场景：按钮已经亮了，Agent 还在自顾自往下做，用户一边批、它一边推进。现在两个工具的中断返回统一成「停下来等确认」，明确要求不要继续做后续阶段的工作、也不要假设已经通过；用户点按钮后宿主补一条唤醒消息，Agent 从 `flowgate_status` 接着走。
  另一半在宿主侧，是四处会真正卡死的地方。一是 `awaitGate` 挂起前不看本阶段门禁是否已经决策，用户如果在中断窗口里点过，它仍会挂到一个按钮永远不会再出现的阶段上——`timeoutMs = 0`，没有超时，Agent 会一直卡到工具调用结束。现在挂起前核对 `expectedStage` 与 `record.gate !== 'pending'`，发现已经推进或已决策就返回 `stale`。二是 `gateTool` 的 S2 分支：`collectChanges` 最长有 10 秒的 await 窗口，返回后照写 `flow.devChanges` 与 `flow.snapshot` 并照常挂门禁，不重新看阶段；用户在窗口里点「完成开发」会把阶段推进到 S3，于是 Agent 以 S3 身份挂起、而 S3 的门禁按钮要等评审报告才出现——同样卡死。现在采集回来先比对阶段，变了就丢弃这次摘要并返回 `stale`。三是 `doc.interrupted` 的判据少了 `gateRequested === true`，与 `gate.interrupted` 不一致，文档刚写完、还没进 `awaitGate` 的瞬间也会被标成「已中断」。四是 `gateTool` 既没有阶段保护，也不看本阶段有没有产物：站在 S3 还没交评审报告、或 S4 还没交测试报告时调用它，它照样挂起——而这两个阶段的门禁按钮要等报告交上来才出现，Agent 又卡在一个不会来的按钮上。现在挂起前先看 `gateArtifactReady`，没有产物就当场返回 `stale`，并说清该先去交哪份报告。
  界面上那行提示也从「上次的门禁请求被中断，仍可直接确认」改成「Agent 已停下等你确认：上次的门禁请求被中断了……现在点按钮不会和它抢着推进」——说清按钮可点的理由，而不是让人以为 Agent 还在后台跑。
  测试：`test/host.test.mjs` 新增「采集窗口里点门禁：阶段照常推进到 S3」「采集回来发现阶段已经变了：返回 stale，不再挂到一个没有按钮的阶段上」「撞车后停在 S3，开发摘要仍是上一轮那份」「撞车不写第二条 dev.summary」「本阶段还没有产物就调用门禁：当场返回 stale，不挂起」五项（用可挂起的 shell 替身把采集停住，真实复现撞车），并把「门禁调用中断后返回 wait」扩写成同时断言「停下来等确认」且不再出现旧的「门禁还在等待用户操作」；`test/client.test.mjs` 的门禁中断用例补断言「Agent 已停下等你确认」。

- **批准被拒之后，缺口清单要立刻出现在界面上**：验收方案缺口不是「拦一下就完」的东西——它得让用户看见、看见之后能确认接受。此前这条路会在两个地方断掉。一是 `decideDoc` 冻结前会重算一遍体检（草稿可能来自旧版本或冷恢复），算出缺口后只把它写进 409 的报错文本，没有写回 `flow.pendingScopeRisks`；而工作台是否弹确认区只看这个字段，于是服务端一直说有缺口、界面一直显示没有，用户反复点「批准」只看到红字，那个能确认缺口的按钮永远不出现。现在拒绝之前先把这次的重算结果写回状态并落盘，任何路径造成的不一致都会在下一次拒绝时被纠正。二是「退回 S1 补命令清单」把 `pendingScopeRisks` 直接清成空数组，但文档还挂着、`pending` 仍为真，界面于是认为没缺口、直接发批准请求，服务端又重算又拒——死循环的另外半边。现在改成按新清单重算：清单变了旧结论作废，但作废不等于归零，补一条无关命令不会让「验证步骤点名 scope 外文件」这类缺口消失。第三处补在客户端：`act` 失败后除了留下错误文案，还补拉一次 `/state`，否则服务端已经写回的状态要等用户手动刷新页面才能看见。
  测试：`test/host.test.mjs` 在验收方案缺口用例块里补「被拒之后界面能拿到缺口清单」「退回 S1 补命令后缺口按新清单重算，不会凭空清空」与「缺口补掉后补命令，重算不会凭空造出缺口」三项；`test/client.test.mjs` 新增「被拒之后自动补拉状态，按钮改口提示要确认缺口」与「补拉之后点一次就能展开确认区」（断言宿主拒绝后确实多发了一次状态请求、按钮文案变成带确认提示的版本、展开确认区不再发请求）。

- **体检顺着一层依赖往下查，S1 就把跑不起来的命令挑出来**：上一版补了 `command-runtime-missing`，但只看清单里每条命令的首个 token。`npm` 本身就是个 node 程序、`composer` 是个 php 程序、`prove` 是个 perl 程序——包管理器在、解释器不在的机器上，首 token 查得到，命令照样跑不起来，而用户此时已经批过 scope 了。
  登记表每条生态现在多一个 `needs` 字段，写清「这个名字必须先有谁才能跑起来」：`npm` / `pnpm` / `yarn` / `npx` / `corepack` → `node`，`composer` → `php`，`pip` / `pip3` / `poetry` / `uv` / `pipenv` / `hatch` / `pdm` → `python` / `python3` / `py`，`bundle` / `bundler` / `gem` / `rake` → `ruby`，`mvn` / `gradle` / `gradlew` / `mvnw` → `java`，`prove` / `cpanm` / `carton` → `perl`，`luarocks` → `lua`，`cargo` → `rustc`，`mix` → `elixir`；`go`、`dotnet`、`deno`、shell、PowerShell、`cmd`、`make` 自包含，留空。体检顺着查一层，缺了并进同一条缺口，文案点名缺的是哪一层：「`npm` 在，但它需要的 `node` 不在」。依赖写成候选列表（`python` / `python3` / `py`、`lua` / `luajit`），任一存在即通过——Windows 上只有 `py` 启动器的机器不该被判成缺依赖，候选列表里漏了 `py` 就会把它判成缺依赖。未登记的名字返回空列表，不猜。
  同一处还修了带目录写法的解析：`./gradlew`、`tools/node` 这类相对路径此前按宿主进程的 cwd 查，而 cwd 不一定是仓库根，于是清单里明明写对的相对路径被报成「找不到」。现在相对路径相对仓库根解析（`resolveExecutable` 接受调用方传入的 `cwd`，`projectProfile` 把仓库根传下去），绝对路径仍原样 `existsSync`。
  静态体检管不到的那半交给 S1 的版本探测：`node --version`、`php --version` 这类命令属于只读白名单，任何阶段都放行，`flowgate_doc` 的工具描述现在要求提交 scope 前对清单里每个工具跑一次，跑不通就把绝对路径或替代方案写进清单，别带着一条跑不了的命令去批准——批准之后 S2 第一次构建就当场失败，而那时候用户已经批过了。绝对路径的探测（`C:/…/node.exe --version`）不在只读白名单里，S1 会被拒；所以探测用裸名，报「找不到」恰好说明该把绝对路径写进清单，交给 S2 按清单放行。
  测试：`test/acceptance.test.mjs` 新增「每个生态都登记了「它靠谁才能跑」：包管理器指向解释器，自包含的留空」（逐条核对 16 个生态的 `needs`、`corepack` 归到 `node`、`python` 三候选、正斜杠与反斜杠与带引号三种写法的归一化、未登记名字返回空）、「带目录的写法相对仓库根解析：宿主进程 cwd 不是仓库根时也不误报」（相对路径按传入 cwd 解析、换 cwd 就找不到、绝对路径不走 cwd、空 token 不猜）与「工具在、它依赖的解释器不在时照样报缺口，并点名缺的是哪一层」（只产出一条缺口、`npm` 缺 `node` 与 `uv` 缺三候选 `python` 的文案、候选任一存在即通过、首 token 也不在时不再顺依赖查且命令不重复记、未声明生态跳过）；`test/host.test.mjs` 的追问纪律用例补上 `flowgate_doc` 描述里版本探测要求的断言（含「跑不通就把绝对路径或替代方案写进清单」）。

- **命令能不能跑，不再靠四份各自为政的名单猜**：此前「这个解释器叫什么、能不能内联执行、算不算测试命令」分散在四段写死的正则里——`SHELL_READONLY` 只认 `node --version` / `npm --version`，`SHELL_PARSE_ONLY` 只认 `node --check` / `tsc --noEmit`，逃逸检查的内联名单是 16 个名字，验收体检的 `TEST_COMMAND` / `BROAD_COMMAND` 又是一份。加一个语言要改四处，改漏一处不会有任何报错：实测 `php -r 'unlink(...)'` 能执行任意代码，却因为 php 根本不在名单里而一路放行；非 JS 项目在 S1 连 `php --version` 都跑不了。
  现在收敛成一张登记表 `lib/ecosystems.js`，每条生态记录解释器名、包管理器名、标志文件、内联标志、纯解析标志、版本探测参数与测试命令片段，上面四处名单全部从它派生。已登记 Node.js、Deno、Python、PHP、Go、Rust、Java、.NET、Ruby、Elixir、Perl、Lua、Shell、PowerShell、Windows 命令解释器、Make / CMake。新增生态只改这一处，由插件代码维护，不暴露成用户配置项——用户判断不了「本项目的解释器算不算登记过」，让他勾选只会变成另一种照勾。`PARSE_ONLY` 刻意不含 `perl -c` / `ruby -c`：`-c` 同时是内联标志，逃逸检查先于它执行，放进来也不会生效，只会让规则看起来自相矛盾。
  同时补上**可执行性体检** `command-runtime-missing`：S1 提交 scope 时对每条命令取首个 token，若该名字属于登记表、且仓库里确实声明了对应生态（`markers` 命中），就用宿主进程的 PATH 与 `PATHEXT` 解析它是否存在，绝对路径则直接 `existsSync`。找不到就记一条缺口，提示把绝对路径写进清单或先装好它。这条针对的是实测踩到的坑：裸 `node test/x.mjs` 通过了 S1 体检、在门禁上被批准，到 S2 才被 shell 自己以 127 拒绝——两次都发生在用户已经批过 scope 之后。刻意收窄两处：只核对仓库里声明过的生态（空目录里写 `node test/x.mjs` 无从判断，跳过比误报有用），只取首个 token（`npm` 在而它拉起的 `node` 不在仍查不出来）。用风险码而不是阻塞项，是因为它不该拦住流程；但 `fast` 档的自动通过会把风险一起算进门禁项，所以它一定会停在门禁卡上被看见一次。
  另一处实测踩坑是**清单与执行的可执行体写法不一致**：清单里写 `node test/host.test.mjs`，机器上跑的是 `C:\...\node.exe test/host.test.mjs`，同一条命令只因为路径写法不同就被判成「清单外」，测试一条都放行不了。`scopeCommandMatches` 现在按登记过的可执行名归一化后再比参数；没登记的名字仍按原文精确比较，否则任意同名脚本都能借用清单里的授权。
  测试：新增 `test/acceptance.test.mjs` 的「清单写对了但机器上没有这个可执行体时给出缺口，仓库没声明该生态就不误报」（含找得到时不报、不传 `project` 时整条检查不参与的对照）；`test/host.test.mjs` 新增「版本探测与语法检查按生态放行，内联执行一律拒」（`php --version`、`python --version`、`command -v php`、`php -l`、`bash -n` 放行，`php -r`、`pwsh -Command` 拒绝），并把「S2 清单内命令不需要开关就放行」扩写成含解释器身份归一化的断言（清单写裸 `node`、实际跑带盘符的 `node.exe` 放行，换参数则拒）。九套测试（provenance 20 / acceptance 32 / runtime 18 / host 315 / gatemode 10 / subagents 74 / integration 33 / client 231 / install 17）全部通过，`stamp-revisions.mjs --check` 与各模块语法检查通过。

- **需求分析不能问一句就收工：追问纪律从提示词变成提交门槛**：此前 S1 的追问是「建议」——`flowgate_ask` 的描述只说「一次只问一个问题」，`flowgate_doc` 对「到底问出了什么」一无所知，于是 Agent 问一个不痛不痒的问题就能提交需求文档，模糊表述、隐含假设和关键取舍全部原样进入开发，直到 S3 评审或 S4 测试才炸。
  现在 `flowgate_doc` 的参数契约加了三份必填清单：`decisions`（已经问定的事项，每条 `{ question, answer }`）、`assumptions`（没问、由 Agent 自行补全的前提）、`open_questions`（还没问清的问题），三者与 `html`、`scope` 并列进入 `required`，`additionalProperties` 仍为 `false`——旧调用方不补齐会在参数校验层直接报错，而不是被静默当成「没追问也算过」。提交前由新增的 `grillReadiness(decisions, assumptions, openQuestions)` 硬校验，三条阻塞各自点名：`open-questions-remain`（未决问题非空，逐条列出并说明「需求文档不是记录待定的地方」）、`incomplete-decision`（某条决策缺 `question` 或 `answer`，看不出问了什么定了什么）、`nothing-clarified`（`decisions` 与 `assumptions` 同时为空，说明这次根本没澄清）。三条都是拒绝提交，不是记一条风险放行——风险提示挡不住「差不多了」的判断。
  提示词侧同步收口：`BUILTIN_ANALYSIS_RULES` 新增 `grill-until-agreed`（「追问到共识再动手」），`fast` 档的 `analysisRules` 显式加入该 id（它是显式列表，不加就不生效；`strict` 走全量 `map` 自动包含）；`flowgate_ask` 的描述改为一次解决一个分歧、答完接着问下一个，明确「没把握的写进 `assumptions`，问不清的留 `open_questions` 继续问」；`flowgate_start` 的返回消息与 S1 唤醒消息都补上「问一句就收工不算做完 S1」。三份清单随文档一起落进 `flow.doc.grill`，`doc.submitted` 事件记录决策与假设条数。
  测试：`test/host.test.mjs`、`test/integration.test.mjs`、`test/gatemode.test.mjs` 的夹具统一在 `flowgate_doc` 调用处注入一份默认追问清单（`withGrill` / `GRILL`），`test/subagents.test.mjs` 的黑盒调用内联补齐，避免 55 处调用点逐个改写；`test/acceptance.test.mjs` 新增 `grillReadiness` 的三条阻塞与通过路径用例，`test/host.test.mjs` 在 S1 段新增三条拒绝文案与 `flow.doc.grill` 落盘的用例。

- **权限不再由用户勾选：命令清单是唯一通道**：此前要跑构建或测试，用户得在 S2「开发变更」或 S4「测试命令」卡片里勾「允许执行构建/测试命令」，测试方向还要先「声明需要写权限」、再在 S4 逐个方向勾「授权执行变更性命令」。三处勾选全是空转：用户不知道自己要什么权限，Agent 说一句「需要授权」他就会照勾，勾完的责任却落在他身上。而 S1 批准 `scope.commands` 时，清单和验收标准是摆在一起看的——那一次才是真正有上下文的授权。
  现在放行只有一个来源：需求文档里那份已批准的 `scope.commands`。`shellGrant`、`writeGrants`、`needsWrite`、`directionWriteDeclared` 四个字段从数据模型删除，`toggleShellGrant`、`toggleWriteGrant`、`declareDirectionWrite` 三个 hub 动作一并移除（调用会得到「未知操作」），`repairFlow` 负责清洗旧快照里的残留字段，`hydrate` 再把清洗结果写回磁盘——否则文件里一直留着 `shellGrant: true`，读的人分不清它还算不算数。冷恢复因此不再涉及任何「重新授权」。
  清单写漏时唯一的出口是补清单，不是临时放行：`shellDenial` 拒绝时把命令原文记进 `flow.lastDeniedCommand`（截断到 300 字），视图新增 `deniedCommand`，工作台在「开发变更」「测试命令」卡片和快捷入口里显示被拒命令，并给出「退回 S1 补命令清单」按钮；它调新增的 `reopenScopeForCommands`，带着那条命令退回 S1、预填进清单草稿，用户确认后重新批准，代价是本轮评审与测试要重跑。界面把这条代价写在按钮旁边。
  界面随之退场：`ShellGrantToggle` 换成 `CommandAccess`（只列清单原文、被拒命令与补清单入口，没有任何勾选框）；测试方向面板删掉整段写权限分支，改为一句「测试方向只决定验证什么，不决定能执行什么」；追加自定义方向表单与工作区规则 S4 组里的写权限勾选框一并删除。测试子代理的 `childDenial` 改用当前流程的 `scope.commands` 判定，`registerChild` 不再携带任何权限位。
  测试：`test/client.test.mjs` 的写权限用例整段换成「S2 不再提供命令授权勾选框，只说明清单放行」「S4 命令入口只列 scope 清单，不给勾选」「被拒命令给出退回 S1 补清单的入口」「测试方向面板不再出现写权限声明与授权」；`test/host.test.mjs` 把授权开关的放行/撤销/跨阶段持久用例换成「清单外的构建命令被拒，没有可勾选的授权通道」「旧快照里的授权字段冷恢复后被清洗」；`test/subagents.test.mjs` 把方向级写权限例外换成「S4 子代理只看 scope 清单：清单内放行、清单外一律拒」。九套测试（provenance 20 / acceptance 30 / runtime 18 / host 310 / gatemode 10 / subagents 74 / integration 33 / client 231 / install 17）全部通过，`stamp-revisions.mjs --check` 与各模块语法检查通过。
- **「0 个问题」却点不了通过：证据版本被环境算进快照 id**：实测一次流程在 S4 显示 15 个测试要点全通过，界面上却没有任何通过按钮，用户最后只能「放弃这次流程」。根因是三处叠加：
  一是**快照 id 把运行环境也算进了内容指纹**。`currentSnapshot` 把 `hostRevision` / `diskHostRevision` 塞进 `rules`，`captureSnapshot` 再把 `rules` 一起 digest——重载插件、重新生成模块 revision 这类与代码无关的动作都会换掉快照 id，而两份快照里 11 个文件的内容哈希一字未变。现在 `lib/provenance.js` 的快照格式升到 `version: 2`，运行环境不参与 digest；宿主可信度仍由 `runtimeState()` 经 `runtime.status` 单独报告，不参与内容比对。
  二是**提交测试时不校验 AC 证据的 `version`**。`flowgate_test` 自己算出内容快照却不回传 id，schema 只让 Agent「抄 state.snapshot.id」；抄到的旧评审快照 id（`99655dc8…`）与测试时的快照（`99ac5244…`）不一致，12 条 `pass` 被 `acceptanceLedger` 静默判成 `uncovered`。现在 `version` 改为可选：留空由工具在提交时刻盖当前快照 id；显式写了别的版本则原样保留，绝不替它补盖——把「对着旧代码测的」改写成「对着新代码测的」是伪造证据，照实记旧版本，账本据此判未覆盖并给出原因。
  三是**规则变化被当成代码变化**。S4 里勾一个测试方向会让快照 id 变，于是评审被判「已变化」，用户只能退回 S2 重做一遍评审，而代码一行没动。新增 `sameCode` 只比文件路径与哈希，S4 检查评审是否失效时改用它；报错文案相应改为「评审后代码已变化」。快照不完整（文件读不到）时仍然拦。
  门禁口径另有两处纠偏：**`skip` 不再是免检通道**（`gateValidation` 里 S4 的 `skip` 原本直接 `return null`，于是「跳过测试门禁」比「验收通过」还容易过，有缺口时前者一点就走、后者反被拦）；现在跳过与通过共用一套校验，缺口必须同样由 `acceptUncovered: true` 显式接受，`waitTestGate` / `waitReviewGate` 也把 `outcome` 透传给 `passGate`，阶段记录成 `skipped`、缺口原样留账本。**放弃流程不再抹掉 `scope.data`**（原本重置成 `data: null`，`acceptance_criteria` 随之消失，账本归零后反而显示「0 条 · 验收通过」），现在只清 `frozen` 等授权字段。
  界面随之收口：结项按钮文案统一成一个短词「结束流程」（原为「验收通过，结束流程」/「接受未覆盖并结束」/「接受未通过项并结束」三种长句，按钮上放不下，缺口细节本来就该写在旁边的账本行里），确认按钮改为「确认结束流程」；有缺口时门禁面板不再显示「跳过测试门禁」，快捷入口那排也不再生成一键结束。快捷入口的提示行改为**始终并排显示两本账**（「验收标准：通过 X · 未通过 Y · 未覆盖 Z · 待验证 W；测试要点：通过 A · 失败 B · 未覆盖 C · 环境受限 D」）——此前那行只数测试要点，15 个要点全 `pass` 就显示「0 失败 / 0 未覆盖 / 0 受限」，而同一份报告里 12 条 AC 一条没通过，正是这次「看起来 0 个问题却点不了通过」的直接来源。报告入口按钮只写名字：「评审报告」「测试报告」，数字交给旁边的账本行，给以后的按钮留位置。
  测试：`test/subagents.test.mjs` 的降级夹具与 `test/host.test.mjs` 的跳门禁用例改为显式接受缺口，新增「S4 只加测试方向不算代码变化，已通过的评审仍然有效」取代原来的「规则改变后评审快照失效」，并在已冻结 scope 的放弃用例里补上「取消已冻结的流程后验收标准仍在账本里，不归零」（原先那条 `scope.data === null` 的断言用的是没冻结过 scope 的流程，没有区分力）；`test/client.test.mjs` 的按钮与提示行断言同步到新文案。九套测试（provenance / acceptance / runtime / host / gatemode / subagents / integration / client / install）全部通过，`stamp-revisions.mjs --check` 与各模块语法检查通过。

- **只整理标题，取消需求描述整理**：此前的 `/hub/prepare` 一次生成标题与「需求整理稿」两份文本，整理稿还要逐条做「数字、URL、路径、错误码必须全部出自原文」的保真校验，任一不满足就整次调用失败，连标题一起丢掉、退化成原文首行截断——用户看到的标题几乎总是首行前 40 字，等于没整理。现在只生成标题：`lib/requirements.js` 删掉 `formatRequirement`、`MAX_SUMMARY_CHARS`、`assertLiteralFidelity` 及其路径扫描辅助函数，`SYSTEM_PROMPT` 改为「会话标题生成器」口径（4 到 12 字名词短语、单行、不超过 24 字、不复述首句、不出现「需求」「整理」等元词），模型只被要求输出一个 `title` 字段，返回后统一经 `sanitizeTitle` 收口（去 Markdown 前缀与引号书名号、去句末标点、折叠空白、超长截断）。数据模型同步收窄：`createFlow` 不再接受 `summary`，快照与 `/hub/flows`、`flowgate_status`、`/hub/prepare` 响应都只带 `brief` 与 `title`，旧快照里残留的 `summary` 在读盘时直接丢弃。标题期限收紧到宿主 6 秒、客户端 9 秒，超时或失败静默回落到原文首个非空行派生的标题，照常启动。**原文保真改由数据模型保证**：`brief` 逐字保存用户输入，`title` 只是界面短名，S1 到 S4 的分析只读 `brief`，两者不一致时一律以原文为准。`flowgate_start` 的参数 schema 同时删掉 `summary` 并维持 `additionalProperties: false`：旧调用方仍传 `summary` 会在参数校验层直接报错，而不是被静默忽略——`createFlow` 自身会忽略多余字段，两层口径不同，接入方需删掉该参数。
- **「修改需求」先填意见再提交**：工作台的「修改需求」此前点一下就提交，`doc.revised` 事件的 detail 是空的，唤醒消息却写着「按用户意见改」——意见从来没被采集过，Agent 只能反问用户想改什么。现在按钮先展开一个修改意见输入框（`aria-label` 为「修改意见」），空意见不提交并就地提示「请先写清楚要改什么，再提交修改意见。」；提交后备注原文随 `doc` 动作的 `revisionNote` 送到宿主，落进 `flow.doc.revisionNote` 与 `doc.revised` 事件的 `detail.note`，并原样写进唤醒消息（没填则明确告知 Agent 先问清楚，不要自己猜）。修改需求不冻结 scope，因此不再被「验收方案缺口」的二次确认拦住。
- **会话内快捷开始需求分析**：所有有效会话的输入框上方流程提示卡常驻「开始需求分析」按钮，点击打开原文与档位输入弹窗，支持 Ctrl/Cmd+Enter。草稿、提交锁及失败原因按会话保留，成功后清空；已有工作区流程时仅允许编辑草稿并提示，不替换原流程。弹窗使用浏览器顶层、焦点约束与随视口收缩的内部滚动布局；真实页面视觉测量需另行取证。
- **内容变化使整轮旧结论失效**：回退后比较内容哈希；内容变化、缺少指纹或采集不完整时整轮重评重测，替代下文历史的文件名集合及 finding 文件启发式复用。
- **逐 AC 保存验证证据**：每条验收标准记录 `method / procedure / status / evidence / version`，实现完成、验证完成和运行生效分别说明；MINOR 完整计数与 AC 状态独立，零阻断不再等同于逐 AC 通过。
- **快速档不再截断前三条发现**：仅默认角度/方向较少，界面可折叠前三条；每角度 200 条存储安全上限之外的收到计数由 `omittedCounts` 单独保留严重度与阻断合计。此条替代下文旧的 `FAST_FINDING_CAP` 行为。
- **退回携带修复输入**：保存并传递本轮发现的位置、严重度、AC 与问题描述，以及失败、未覆盖和环境受限的验证要点，避免退回后丢失修复清单。
- **运行生效需要版本证据**：实际具名客户端工厂 `factory.toString()` 的 SHA256 与宿主磁盘工厂字串对比；宿主已加载模块版本与磁盘版本另行对比。任何缺失、未核对或不匹配均不能宣称生效。宿主已加载模块使用各自登记的 `FLOWGATE_MODULE_REVISION` 字面量，修改模块后运行 `node scripts/stamp-revisions.mjs` 更新，再用 `--check` 只读核验；不能以磁盘扫描冒充已加载版本。
- **新增现有桌面端布局取证脚本**：[verify-layout.mjs](docs/verify-layout.mjs) 要求显式提供已有 CDP、真实页面和真实任务条/目标条选择器，只调用异步布局诊断 API 并输出 JSON，可用 `--out` 保存证据。仅此维护脚本要求 Node >=22，无新增依赖；不启动窗口、服务或绕过认证。缺少认证接入的真实视觉校验为未覆盖，显式接受例外也不改成通过。文件预览与脚本自检不证明真实 GUI 已验证。

以下较早条目保留开发历史；涉及发现截断与复用策略时，以上述新契约为准。

- **评审发现按验收标准归口，scope 显式声明影响面**：此前评审把一轮开发里所有能挑出来的问题平铺进重做清单，实测同一轮评出 22 条发现，其中一条改的是 scope 外的文件、根本不在这次允许动的范围里，却照样被列进「重做输入」，退回 S2 也修不掉，回退就成了无底洞。现在分三处收口：
  一是 **scope 新增 `shared_contracts`**（本次会动的共用契约与已知约束，也就是影响面），随需求文档一起给用户过目、一起批准、一起冻结进 `scope.json`，`flowgate_status` 里逐条列出，界面上与文件白名单并排展示——没有它，评审只能按文件白名单猜边界，越界发现自然泛滥。
  二是 **发现必须挂上验收标准**（`ac` 字段指向 `acceptance_criteria` 里的 id）：只有「严重度非 `MINOR` + 挂得上验收标准 + 文件在 `in_scope.files_expected_to_change` 内」三条同时成立才计入 `blocking`，其余降级成 advisory 只作提示，不进重做清单；`flowgate_review` 与 `flowgate_review_run` 都按这条判定，门禁文案与评审卡片都会点明「另有 N 条只作提示」。scope 外发现仍然单独回报，且照样算「范围没划够」——升级档位时它会把你送回 S1 调 scope，而不是回 S2 白重做一轮。
  三是 **`fast` 档单角度最多 3 条发现**（`FAST_FINDING_CAP`），按 `CRITICAL` > `MAJOR` > `MINOR` 取最重要的几条，被截掉的条数写一条 `MINOR` 留痕，避免一个角度刷出几十条把报告注满。`strict` 档维持原上限。
  评审子代理的提示词也一并改了：明确 `in_scope.shared_contracts` 就是本次允许触及的影响面，要求在 JSON 里带上 `ac`，并说明不设无限条数的理由。`test/host.test.mjs` 新增 7 条断言（影响面随 scope 进待批准清单、冻结进 `scope.json` 并写进状态摘要、`fast` 档截断与留痕、归属口径、scope 外发现单独回报、退回文案、子代理提示词）；`test/client.test.mjs` 新增 2 条（S2 展示影响面、S3 展示归属徽标与仅提示条数）。

- **自动生成标题与整理改为点击启动时一次生成**：此前启动表单在输入停下 800ms 后就请求 `/hub/prepare`，把模型结果渲染成只读标题、可折叠的「查看整理稿预览」、一个「重新生成标题与整理稿」按钮和「已自动生成 / 本地整理」状态行，用户填需求时视线被这些与需求无关的生成内容反复打断。现在表单只剩需求原文与档位：输入过程中不发任何整理请求，也不展示标题、预览、重新生成按钮或状态文案；点击「开始需求分析」时才用 15 秒期限调用一次 `/hub/prepare`（比宿主自身的 12 秒多留余量，让宿主先自己收网并给出降级结果），把返回的标题与整理稿直接放进 `start` 请求，由进入流程后的详情页与工作区当前流程卡片展示。整理超时或失败时静默回落到需求原文派生的标题与排版，照常启动、不报错、按钮不卡；请求带可中止的 `signal`，换不到会话时立即收掉在飞的整理请求，不再白占一次模型。重复点击仍靠在途标记幂等，超 20000 字符照旧禁用启动且不发请求。`test/client.test.mjs` 相应调整：新增输入期不发请求、点击后结果进 payload、失败静默回落三条；`docs/capture-ui.mjs` 的截图流程改为填需求后直接启动并断言 prepare 请求带原始原文。

- **命令授权只在该勾的时候勾**：此前所有变更性 shell 都只有一个开关——「允许执行构建/测试命令」，于是每轮都要先勾一次授权才能跑构建或测试（两轮实测里 fast 等了 11 分 47 秒、strict 等了 12 分 49 秒，且用户往往不知道该不该勾）。现在分三层收口：
  一是**纯解析命令**（`node --check`、`tsc --noEmit`）进 `SHELL_PARSE_ONLY`，它们不执行仓库代码，任何阶段都放行、不需要授权；
  二是 scope 新增 `commands` 字段（`in_scope.commands`），随需求文档一起给用户过目、一起批准，`S2` / `S4` 里命中即放行，末尾 `*` 做前缀通配；
  三是阶段授权开关降级为**清单外的兜底**，界面文案在 scope 列过命令时直接说明「这些命令不需要这个开关」。
  阶段闸门不变：`S1` 与 `S3` 即使清单命中也不放行任何变更性命令。命令清单本身也要收敛——提交时去空白、去重、单条截断 300 字、最多 20 条，太长就等于空白授权。
  同时补上**shell 审计**：每条判定都写 `shell.allowed` / `shell.denied` 事件到 `flows.jsonl`，`detail` 带命令原文（截断 200 字并标 `truncated`）、`outcome`（`allowed` / `denied` / `escape`）与 `reason`。此前流水里只有开关本身的 `shell.granted` / `shell.revoked`，没有任何一条命令原文，出问题查不到这一轮跑了什么——放宽白名单之前必须先有这张账。
  `test/host.test.mjs` 新增 6 条断言（A 档放行与夹带逃逸、清单规范化、S2 清单放行与清单外拒绝、审计流水、S1/S3 闸门、前缀通配边界）；`test/client.test.mjs` 新增 3 条（批准前展示命令清单、无清单时说明仍需授权、S4 开关说明清单内命令不需要它）。

- **命令授权在流程内持久**：此前「允许执行构建/测试命令」的授权只在当阶段有效，阶段推进、回退都会清掉，于是从 S2 进 S4 要重勾一次、S4 退回 S2 又要重勾一次，实测一次 fast 流程里光是等用户重新授权就花了 11 分 47 秒。现在一次授权在本次流程内一直有效：`passGate` 只在流程结束时清 `shellGrant`（不再在每次推进后无条件清零），`rollbackTo` 只清 `writeGrants`、保留 `shellGrant`。放行仍然按阶段判定，`shellDenial` 的 `(S2 || S4) && shellGrant` 是唯一放行条件——S1 与 S3 里即使授权为真也只接受只读命令，评审阶段不会因为带着 S2 的授权就跑起构建。清除路径收敛到四条：用户主动取消勾选、放弃流程、验收通过结束流程、冷恢复（`hydrate` / `repairFlow`）。界面文案同步改掉「只在当前阶段有效」的说法，「测试方向写权限」那句也不再提「重启 DSH 后需重新授权」以外的失效条件。`test/host.test.mjs` 相应调整：`离开 S2 后命令授权自动失效` 改成 AC1（进 S3 仍为 true）、补 AC2（带授权进 S4 直接放行）、AC3（回退保留 shellGrant 但 `writeGrants` 仍清空）、AC4（授权为真在 S3 仍拒）、AC6（放弃 / 流程结束两路清除）、AC7（源码里不再出现旧文案）。

- **启动表单只填需求原文**：此前启动流程要填「任务标题」和「需求整理稿」两个框，用户得先自己想标题、再手改整理稿，
  而这两项本来就能由需求原文派生。现在表单只保留「需求描述」一个必填框，标题与整理稿在输入时自动生成、只读展示
  （`fg-start-title` 与可折叠的「查看整理稿预览」），并保留「重新生成标题与整理稿」按钮。自动生成只影响显示：
  S1 唤醒消息、`flowgate_status` 输出与 `flowgate_start` 的工具描述都明确写出「需求分析以需求原文为唯一依据，
  整理稿不替代原文，两者不一致时以原文为准」。去掉了 `titleManual` / `summaryManual` 那层「手改后锁定」逻辑，
  迟到响应仍不能覆盖更新的原文；`createFlow` 在 `summary` 为空白时按 `brief` 重新整理。
  `test/client.test.mjs` 相应调整：断言表单只有一个 textarea、不存在标题输入框，乱序用例改为验证迟到的旧响应不覆盖新稿、
  重新生成会让在途响应失效并同时刷新两个字段。
- **工作台页面记忆**：此前切到别的会话再点侧栏进入「流程工作台」，面板重新挂载、状态全部重置，总是回到首页。
  现在面板把位置记在 `localStorage` 的 `dsh-flowgate.hub.memory.v1`：当前工作区目录、展开的流程 `sessionId`、
  以及流程记录分页，重新挂载时据此恢复——先按目录进工作区页，再在列表（含「继续流程」那条）里按 `sessionId` 找回详情。
  记忆里的目录已从名单移除时回首页，不会停在「目录不可用」；主动点「工作区列表」后记忆也跟着回到首页。
  存储不可用（隐私模式、被策略禁用、配额满）时读写都静默失效，面板照常工作，异常不冒到界面。
  `test/client.test.mjs` 增加三组用例：详情/工作区页/列表页三级恢复、目录失效回首页、存储抛错时照常显示。

- **退回只回退一次**：点「退回开发修复」时退回有两条通道——门禁工具自己的返回值，以及工具被中断后宿主补发的排队 user 消息。两者同时到达时，Agent 跑完当前轮又收到一次退回，把刚重做的产物清掉，用户看到的就是「输入框上方排队发送的退回语句，跑完又退回一次」。现在两层收口：
  一是 `rollbackTo` 幂等，同一目标阶段在 10 秒内重复触发只记一条 `flow.rollback.skipped` 事件并直接返回，不再二次重置阶段产物；判定必须同时满足 `flow.stage === stage`，否则推进到后续阶段后的正常回退会被误挡。
  二是补发消息改成状态通知：`gateWakeText` 明确写出「决策已经落地，不要再次回退，也不要重新提交上一个门禁的产物」，退回分支文案由「用户退回到 X 重做」改为「退回已经生效，当前在 X 重做」，避免 Agent 把它读成新的回退指令。
  `test/host.test.mjs` 增加断言：等待器在场时不补发排队消息（`cx.delivered` 长度不变）、退回后 `decision` 为 `reject`、重复退回只留 `flow.rollback.skipped` 事件。

- **需求整理保真校验补上单反斜杠盘根路径**：`\资料\测试.md` 这类以单个反斜杠开头的 Windows 盘根相对路径此前完全不被识别——
  `isPath` 的绝对路径分支要求 `\\`（UNC）或正斜杠，未加引号扫描的两个 pattern 同样只认 `\\` 与 `/`。
  结果是原文写了该路径、模型整理稿把它丢掉或换成别的路径时，`assertLiteralFidelity` 根本没有可比的路径，
  校验通过、不回退，用户拿到的是残缺整理稿。现在补第三分支：单个反斜杠开头、后接至少一段、以扩展名结尾
  （`\资料\测试.md`、`\测试.md`）；`\\` 仍按 UNC 处理，`\d+` 这类正则转义不会误判为路径。
  归一化沿用现有规则，`\资料\测试.md` 与 `/资料/测试.md` 视为等价；丢掉开头反斜杠（`资料\测试.md`）会降级回原文。
  `test/host.test.mjs` 增加 6 条对应用例，覆盖删除、替换、原样保留、丢开头反斜杠、与正斜杠等价以及带引号的单段盘根文件。

- **回退支持部分重跑**：此前回退到 S2 会把 S3/S4 的结论一并清空，改动只碰了一处也要整轮重评重测（实测每次 20 分钟以上）。现在回退时把上一轮结论存进 `flow.carryOver`，状态里按本轮改动文件逐条判定「可复用 / 需重跑」：角度看 finding 的 `file` 是否被本轮改到，测试方向按改动文件集合是否与上一轮一致整体判定。复用入口三处——`flowgate_review` 的 `reusedAngles`、`flowgate_test` 的 `reusedDirections`，以及 `flowgate_review_run` / `flowgate_test_run` 的默认自动复用（传 `reuse: false` 强制全量）。复用后该条从清单摘除，同一轮既复用又重报会直接报错，避免重复计入。界面在评审/测试卡片上标「N 项复用上轮」。
- **测试要点支持显式排除环境受限项**：`flowgate_test` 的结果新增 `excluded`，必须配 `excludeReason`；只标 excluded 不给原因按 `uncovered` 处理。此前这类要点永远停在未覆盖，看起来像漏测。`test/host.test.mjs` 覆盖回退后可复用清单、`reusedAngles` 复用、缺 `excludeReason` 报错与带原因计数四项。

- **S3 评审改为一次性全量边界枚举**：此前评审子代理只写「边界条件与错误路径」，实际容易发现一处就报一处，
  同一函数里其余没被覆盖的分支留在报告外。现在 `anglePrompt` 统一追加「全量枚举协议」：先从变更摘要列出被改函数
  （摘要只有文件时按文件内全部导出函数算），再按固定矩阵逐格判定——输入形态（带引号引用 / 普通引用 / 未引用）、
  字符集（ASCII / Unicode）、路径形态（正斜杠 / 反斜杠 / UNC / 盘根 / 相对路径 / 混合分隔符）、长度（空串 / 单字符 /
  典型值 / 正好上限 / 上限 + 1 / 远超上限）与 null、空白、尾随分隔符、`.` / `..`、大小写等边界；每格标
  covered / missing / n/a 并给 file:line，输出前自检格子总数守恒。全部 missing 一次性写进 findings，
  一条一个分支，summary 以 `[函数 · 分支]` 开头；findings 不设条数上限，禁止合并、省略或按严重度分批。
  `flowgate_review` 的工具描述同步要求手动提交也遵守同一协议。
  `test/subagents.test.mjs` 增加断言：正确性角度的提示词必须包含全量枚举、三种引用形态、Unicode、UNC、盘根与长度上限。

- **四阶段工作区规则统一编辑**：需求分析、开发规则、评审角度、测试方向共用一个草稿弹窗。区分内置、已自定义内置与新增条目，可对照内置原文、逐项或逐阶段恢复；保存时原子提交全部修改，取消不落盘。配置版本 2 兼容原有 S2 默认，部分恢复保留其他阶段；状态、分析提示与评审/测试执行统一使用有效配置，测试写权限仍单独授权；方向停用、删除或改为只读时撤销旧授权，重启后需重新勾选。
- **需求自动生成标题与整理稿**：输入后先提供基础标题与排版，停止输入后复用现有模型整理目标和要求；手动修改、过期响应与跨工作区草稿均有保护。整理失败可重试或直接启动。原文独立保留，进行中、详情与历史以整理稿展示，旧记录继续兼容。长中文需求的路径保真检查按完整候选扫描；模型准备、流读取与结果校验共用 12 秒期限，超期中止并回退本地稿。

- **兼容 DSH 0.2.2-rc.5：`engines.dsh` 改成版本范围**：原来写死精确版本 `0.2.2-rc.3`，宿主升到 rc.5 后准入判定不满足，preflight 把插件行标成 `disabled`，只在 stderr 留一句 `disabling profile plugin ...`——界面与工具全部消失，看起来像插件坏了。现在声明 `>=0.2.2-rc.3 <0.3.0-0`：接受 0.2.2 全系（含 rc.3、rc.5 与后续 0.2.x），挡住 0.1.x 与 0.3.0。下界保留 prerelease、上界写成 `-0` 都是必须的，否则会分别拒绝 rc 版本、放行 0.3.0-rc。
  `dsh.compatibility.dsh` 同步为同一范围，`dshReleases` 补记 rc.5。已按 rc.5 官方源码逐个核对用到的契约：`subagents.startActivation` / `getProvider` / `prepareContinuable` / `delivery`、`tools.guard`、`tools/pre-execute`、`agents.get` 与 `agent.followup`、`sidebar.panellist` 与 `main` 插槽、`uiWorkspace`（`pickDirectory` / `openSession` / `connectWorkspace`）、`workspaces.create({ path })` —— 签名与 rc.3 一致，无需改调用方式。
  `lib/index.js` 的子代理能力探测不再把宿主版本号写进报错，改为指出缺少哪个接口。`test/install.test.mjs` 内置一份最小 semver 判定，与宿主的 `semver.satisfies(..., { includePrerelease: true })` 同规则，把「必须是范围」「覆盖 0.2.2 全系」「挡住 0.1.x 与 0.3.0」「商城口径与引擎声明一致」钉成 4 项断言，防止以后又改回精确版本。

- **新增左侧栏「流程工作台」，从空名单起步**：此前只能进到某个会话里看那条流程，跨项目的情况得挨个会话翻。
  现在左侧图标列多一个入口，第一次打开是**空的**——面板不替你把磁盘上的项目翻一遍，只认你自己加过的那些。
  两个添加入口：**「添加目录…」** 调起宿主目录选择器（`ctx.uiWorkspace.pickDirectory()`），选中的目录若还不是工作区就用
  `workspaces.create({ path })` 自动登记（宿主侧幂等，重复选同一目录不会重复登记）；**「添加工作区」** 列出宿主里已有但还没加进名单的，点一个即可。
  添加的那一刻顺手把这个工作区的任务与规则读出来：**已添加：导入 3 条任务、2 条规则（含自定义 1 条）**。
  规则与任务仍留在各自工作区的 `.dsh-flowgate/`，面板只读来展示，**不复制、不改写**。
  名单是用户级的（不属于任何工作区），存 `<DSH_FLOWGATE_HOME | ~/.dsh-flowgate>/hub.json`，只记 `path` 与 `addedAt`；
  「移除」只从名单拿掉，不删任何流程或配置。
  新增三条路由：`POST /api/flowgate/hub/members`（读名单 + 每个成员的摘要）、`POST /hub/add`（校验绝对路径与存在性后登记）、
  `POST /hub/remove`；原有的 `POST /api/flowgate/hub`（body `{ paths: [dir] }`，按绝对路径去重、非法条目丢弃）改为详情态单目录使用。
  面板仍是**全局面板**，不绑定会话，但每条流程都带着 `sessionId`（来自磁盘快照），所以门禁确认、退回修复、改规则、追加范围这些按会话投递的动作
  面板自己就能发；要看对话本身时点 **「打开会话」**，调 `ctx.uiWorkspace.openSession(sessionId)` 跳过去。
  上一版曾在文档里断言「宿主没有跨插件打开会话的公共 API、`UiWorkspaceService` 是内部局部常量」，那是错的：
  `UiWorkspaceService` 构造函数里 `super(ctx, 'uiWorkspace')`，是公开的 cordis 服务，相关文档已更正。
  服务全部用 `ctx.get` 软取，不写进 `exports.inject`：本插件可能先于 `ui-workspace` 激活；缺 `workspaces` 时「添加工作区」没有候选（只剩「添加目录…」可用），
  缺 `uiWorkspace` 时选目录不弹、打开会话提示从左侧栏进入，插件其余部分照常工作。`workspaces.list` 改为在 `main` 的 inject factory
  首次运行时取（面板挂载时），避免 apply 阶段拿到空值。

  `test/client.test.mjs` 的面板测试按新交互重写（18 项）：空名单时工作台为空且不把宿主工作区摊出来、两个添加入口、
  「添加工作区」只列还没加过的、选中后登记进名单、添加后顺手导入任务与规则、详情列出任务并说明规则跟工作区走、
  展开详情、「打开会话」带上正确 sessionId、面板内写需求并启动、换不到会话时不发请求、选目录先登记成工作区再进名单、
  取消不登记、移除只改名单、名单读取失败有提示。
  `test/integration.test.mjs` 增加 3 项 hub 用例（拒绝非法路径、按工作区返回摘要、重复路径去重），路由断言改为 6 条。

- **入口收敛到左侧栏，会话区不再重复**：会话视图的「本次流程」标签与输入框上方的常驻状态条都已删除，`apply` 现在只注册
  `sidebar.panellist`（图标）与 `main`（面板本体）两个插槽。流程的全部操作（看产物、确认门禁、退回修复、改规则、开始新流程）搬进
  面板详情内嵌的同一个工作台组件——会话视图那个 `WorkbenchView` 改名为 `FlowDetail` 并去掉标题头与侧栏折叠，通过
  `exports.components.FlowDetail` 导出供单测直接渲染（面板里由 `HubPanel` 内嵌，不再有独立插槽）。
  宿主侧栏只有 264–420px，`.fg-hub-flow` 把原来三列（阶段导航 / 产物 / 门禁设置）压成单列：阶段导航横排、阶段名缩到 11px、
  门禁与设置依次向下，进度条加边框独立成块。同时删掉 `.fg-dock`、`.fg-welcome` 两组样式与对应的 dock 测试块。
  面板不属于任何会话，但**第一条流程也能在面板里开**：详情态把 `StartPanel` 的 `sessionId` 换成 `resolveSession`，
  点开始时才走 `hubActions.sessionForWorkspace(path)`——按 `path` 从 `workspaces.list` 找到 `workspaceId`，
  再用 `ctx.uiWorkspace.connectWorkspace(workspaceId)` 复用或新建该工作区的会话，拿到 `sessionId` 才发 `start`。
  换不到会话时只在面板里显示原因，不发请求；`connectWorkspace` 不做界面导航，用户留在面板里。
  测试：`test/client.test.mjs` 模块契约改为「只注册两个插槽」并新增「两个旧入口都不再注册」，删除滚动归属与 dock 两块共 6 项，
  全局把 `WorkbenchView` 换成 `FlowDetail`；面板详情断言改为「点任务展开详情，详情里就是完整工作台」（含闸门与阶段设置），
  并新增 5 项覆盖面板内启动：能写需求、先换会话再 `start`、`brief` 原文透传、成功后提示看列表、换不到会话时不发请求。

- **开发规则可跟工作区走**：此前每次新流程都回到内置五条，用户按项目定制的规则（例如「日志用结构化字段」）
  每条流程都要手动重勾一遍。现在设置面板新增「保存为工作区默认」/「清除工作区默认」，把当前生效的规则写进
  `<工作区>/.dsh-flowgate/config.json`；之后同工作区的新流程自动继承，顺序是内置默认 → 工作区默认 → 本次流程临时调整。
  `view` 新增 `ruleSource`（`flow` / `workspace` / `default`）与 `workspaceRules`（文件路径、是否已配置、保存的 id 与自定义条数），
  设置面板据此标出来源，避免用户误以为勾选已经持久化。保存后本次流程改为跟随默认，来源标签与行为一致。
  工作区配置只存规则（`rules.ids` + `rules.custom`），**不存 `writeGrants`、scope 或门禁决策**——这些是一次性授权与流程内状态，
  跨流程复用等于让授权永久有效；`config.json` 可提交，`flows/` 与 `flows.jsonl` 仍是本机运行记录。
  同时修掉两处与规则继承冲突的地方：`preset` 动作此前把 `overrides` 重置成 `{angles, directions}`，切档会静默丢掉用户勾选的规则
  （`upgrade` 早已保留，两处现在一致）；`toggleRule` / `addRule` 此前以 `DEFAULT_RULE_IDS` 为起点，改为以当前生效的一套为起点，
  否则在工作区默认之上取消一条规则会退回内置默认，把工作区里关掉的规则又打开。
  `test/host.test.mjs` 增加 9 项覆盖：来源默认值、只改本次不落盘、切档保留勾选、保存后 `config.json` 内容、配置里没有写权限、
  新宿主实例继承、自定义规则随工作区存下、新流程带出自定义规则、清除后回到内置默认。

- **适配新版子代理协议**：使用 `startActivation` / `getProvider('spawn')`、预留 `childId` 与 `delivery: 'caller'`，
  在执行前登记会话归属；移除对旧 `start` / `list` 和非协议字段 `toolFilter` 的依赖。当时兼容声明收窄到已核对源码的 DSH `0.2.2-rc.3`，现已改为版本范围（见上方 rc.5 条目）。
- **子代理只读由最终工具守卫执行**：通过 `tools.guard` 拒绝写工具和未知变更工具；默认 shell 仅允许精确的 `pwd`，Git 默认拒绝，
  `script_path`、解释器及包测试脚本无法证明只读时拒绝。S4 仅在方向 `needsWrite` 与用户 `writeGrants` 同时满足时允许变更性 shell，代码写工具仍拒绝。
- **取消释放已发布的 activation**：取消、超时和放弃时调用 `dispose`，停止后续角度 / 方向并拒收迟到聚合；启动无回执或清理失败时保留只读隔离、撤销写授权并报告子会话 ID。
  用户自行启动的其他任务仍需自行停止。能力探测区分服务、接口、provider、预留 ID 与最终守卫缺失；降级评审为 `advisory` / `MINOR`，测试为 `uncovered`。
- 子代理测试加入 `npm test`，验证记录区分官方源码核对、测试替身和重启后的实机验证；历史 `by: 'subagents'` 或聚合通过不再作为真实子代理成功的证据。
  本轮 `pnpm test` 275 项通过，另 1 个原有变更摘要用例因环境禁止 spawn git 跳过；语法与补丁检查通过。重启后的实机验证未执行；宿主代码通过现有 `link:` 安装加载，无需重装，需完全重启 DSH 才生效。

- **退回开发后旧产物不再自动作数**：退回 S2 / S3 会清掉被覆盖阶段留下的变更摘要、评审报告与测试结果，
  否则旧内容会让门禁提前变成可点，用户可能在 Agent 重做之前就把「完成开发」点掉。升档触发回退时，
  「发现落在 scope 之外」的结论仍随响应带出，界面照旧能解释为什么回到 S1；「上次的请求被中断」提示也改为
  只在这一轮确实请求过门禁之后才出现，产物刚落地、Agent 还没请求的窗口不再误报。

- **需求文档确认不再依赖 Agent 的那次调用**：此前「文档待批准」只存在 `GateHub` 的内存等待器里，`flowgate_doc` 一旦被中断
  （工具调用超时、宿主重启、用户打断），等待器就没了，界面退回「门禁未就绪：等 Agent 提交需求文档后……」——
  文档明明还在，却点不了「批准并冻结 scope」，用户只能放弃这次流程。现在待决状态改由持久化的 `flow.doc.pending` 表达：
  工具被中断时保留文档并返回 `decision: 'pending'`，`view.doc` 带上 `pending` / `interrupted`；界面在 `pending` 为真时
  照旧渲染三个按钮，并提示「上次的确认请求被中断……文档已保存，仍然可以直接确认」，门禁 action 走统一的文档决策
  （`approve` / `revise` / `skip`），有等待器时再通知它，重启后从快照恢复也照样能批准；已决策、已放弃的文档只作查看。
  等待器同时校验 entry 身份，结算时移除 `abort` 监听并清掉计时器，修掉新等待被旧 signal 误删、Promise 永不结算的问题。

- **S2 / S3 / S4 的门禁按钮同样与等待器解耦**：文档那条修好后，同一类问题在出口门禁上还在——`flowgate_gate` 的等待被中断后
  `view.waiting` 变 false，「完成开发」「通过评审」「验收通过」全部置灰，用户只能放弃流程。现在 `view.gate` 给出
  `pending`（产物已交、还没决策）与 `interrupted`（等待器已经不在了），客户端按 `pending` 启停按钮，中断时提示
  「你的决定仍然有效，点一下就会推进」；`gate` 动作统一走 `decideGate`，有等待器就通知它、没有就直接推进状态机，
  产物还没交时拒绝提前确认，同一阶段重复点击也不会跳过下一阶段。
- **状态条移到输入框正上方**：常驻条与宿主的【任务】【目标】条注册在同一个 `conversation.input.dock` 槽，
  槽内按 `order` 升序自上而下排（任务条 `0`、目标条 `10`、排队消息 `20`）。此前取 `order: 5`，
  于是有【任务】和【目标】时正好夹在两者中间。现在改为 `order: 15`，落在目标条之下、排队消息与输入框之上，
  视觉上紧贴输入框。

- **工作台实时显示进度**：此前提交需求后只有一个静止页面，看不出 Agent 在做什么。现在 `view` 新增三个字段：
`progress`（四阶段等权，`percent` 只由已发生的事实推出——文档交没交、`devChanges` 有没有、`review` / `test` 有没有）、
`activity`（最近一次工具动作，例如「正在读取文件：lib/client.js」）、`elapsedMs`。客户端沿用 1.5 秒轮询，在头部渲染成
「S2 开发 · 正在写入文件：lib/client.js」+ 进度条 + 百分比 + 已用时间；轮到你确认门禁时改成「门禁等你确认」。
活动摘要只放内存，阶段切换、Agent 空闲（订阅 `agent/status`）、流程结束或放弃后自动清掉，不会残留上一阶段那句「正在写入」。
- **流程结束后能直接开新流程**：结束或放弃后 `view` 仍是 `active: true`，而 dock 与工作台都用 `view.active` 判断空态，
  于是界面上只剩「流程已结束」，没有任何启动入口，用户只能去对话里叫 Agent。现在 dock 在 `view.finished` 时也走启动形态
  （保留阶段与跳过计数，右侧照旧给「开始需求分析」），工作台在已结束 / 已放弃的内容区底部追加一块「开始一次新流程」，
  复用 `StartPanel`，需求描述同样必填。宿主 `start()` 遇到已结束的旧流程本来就会新建，所以这里点下去是新的一条，不是续跑。
  门禁面板的结束态文案也随之改成指向这个入口。
- **需求描述改成必填，没写就先去填**：输入框上方的「开始需求分析」原来不带需求描述（`FlowgateDock` 只发 `{ preset }`），
  唤醒消息一边写「用户这次没有填写需求描述」一边仍要求「接着做 S1」，Agent 于是照着四个字自己编需求。
  现在 dock 未启动时点按钮不再直接建流程，而是就地展开需求输入框（Ctrl / Cmd + Enter 提交），填了才发 `start`；
  空描述时按钮禁用，`StartPanel` 同样拦住空描述并提示「先写一句这次要做什么」。
  唤醒消息也按有无 `brief` 分两支：有原文才附「需求原文：」并要求「已写清的不重复问」；没有时改为「用 `flowgate_ask` 只问一个问题：
  这次要做什么，不要自己假设目标、不要直接产出需求文档、不要写代码」，兜住 `flowgate_start` 等绕开界面的入口。
- **放弃流程后 Agent 不再继续追问**：此前只有 `flowgate_gate` 检查过 `flow.finished`，`flowgate_ask`、`flowgate_doc`、
  `flowgate_review`、`flowgate_test` 只校验阶段，于是用户点了「放弃这次流程」之后，Agent 仍能弹出新的追问卡片、
  继续提交文档，看起来像流程没结束。现在四个工具统一走 `requireRunning(flow)`，结束或放弃后直接报错，
  错误信息里带上放弃原因并提示「请让用户在工作台重新启动一条流程」。
  同时 `cancelFlow` 清空未答完的 `grill.pending`，`view` 在流程结束时不再渲染追问卡片与文档门禁。
- **界面启动会真正唤醒 Agent**：此前点「开始需求分析」只创建流程状态，Agent 毫不知情，S1 会一直停在「进行中」，
  用户必须自己在对话里再说一句才动。现在启动后宿主用 `ctx.get('agents')` 取到该会话的 live agent，
  通过 `followup` 投递一条 user 消息（档位 + 需求原文 + 「先 `flowgate_status`，再 `flowgate_ask` 一次一问，
  最后 `flowgate_doc` 提交」）。取不到 Agent 时启动照常成功，视图里带 `nudge` 失败原因，门禁面板直接提示
  「再点一次开始会重试，也可以回到对话发一句继续」。唤醒结果只放内存，不写进快照，重启后不会残留上次的失败提示。
- **唤醒失败可以重试**：重复点「开始需求分析」仍然幂等、不新建流程，但上次 `nudge.ok` 为 false 时会再唤醒一次，
  不必让用户以为按钮坏了。宿主用例补了「第一次拿不到、第二次拿得到」的路径。
- 修复主按钮悬停时普通按钮样式覆盖底色、导致文字与背景难以区分的问题；主按钮使用主题专用悬停色，普通按钮保留淡底色并加强边框，危险操作保留红色提示。

- 界面一键启动：空态直接给标题输入（可留空）+ 档位选择 + 「开始需求分析」，输入框上方的状态条在未启动时也提供启动按钮，不再必须先让 Agent 调 `flowgate_start`。
- `flowgate_start` 的 `title` 改为可选；界面启动由宿主用 `ctx.get('sessions')` 反查会话工作目录，重复点击是幂等的。
- 调整工作台标题栏、阶段导航和卡片层级，统一字号、间距、边框与状态徽标。
- 将出口门禁移到侧栏顶部；按工作台实际容器宽度切换三栏、双栏或单列布局，窄屏优先显示门禁操作。
- 评审发现和测试结果分行排版，长文件路径自动换行；设置分组并为自定义表单补齐可见标签。
- 改善连接提示、未启动状态、键盘焦点与减少动态效果适配，配色继续跟随 DSH 明暗主题。
- 输入框上方的状态条改成与输入框等宽：照 DSH 输入卡片的几何（列宽减去两侧 clearance，上限 `--dsh-composer-card-max-width`）计算，不再独占整行。
- 保持宿主状态机、接口请求、按钮操作与权限规则不变。
- **D1 变更摘要兜底采集**：`dsh-ops` 这类 profile 会退掉官方 `shell` 行（`retiredLegacyRow(ctx, 'shell')`），
  宿主内 `ctx.get('shell')` 为空，S2 的 `dev.summary` 只剩一条 error。改为优先 shell 服务、缺失时用
  `node:child_process` 直接跑 git（摘要带 `via` 字段），两条路都失败才写 `error`。
- **不再「切到工作台就被滚到最下面」**：根节点声明 `data-conversation-composer-overlay`，让 DSH 对话骨架
  把 `.viewArea` 收成 `flex: 1 1 0` 并把输入框改成浮层，滚动交给工作台自己；底部留白改读
  `--dsh-composer-height`，最后一张卡片滚到底不会被输入框遮住。窄屏下滚动容器是 `.fg-body`，留白同样按它算。
- **可以放弃流程了**：门禁面板底部提供「放弃这次流程」（二次确认才生效），没有挂起门禁时也能用。
  放弃会把流程标成已结束 + 已放弃、解冻 scope、清空写权限授权、写一条 `flow.cancelled` 审计事件，
  并唤醒所有挂起的门禁工具让它们立刻返回 `cancelled` 而不是等到超时；新增 `flowgate_cancel` 工具，
  语义与界面按钮一致。放弃 ≠ 跳过：跳过着眼于本阶段，放弃是整条流程作废。
- **空态换成需求描述输入框**：不再是「只能填一个标题」。填写的原文作为 `brief` 随启动提交，
  宿主用它派生标题（第一行、去 markdown 前缀与句末标点、超 40 字截断），`flowgate_status` 摘要里带上原文，
  Agent 在 S1 直接读需求提问而不用用户复述；`flowgate_start` 增加可选 `brief` 参数。
- 337 项测试：宿主状态机（128）、子代理协议（46）、假宿主集成（28）、客户端真渲染点击（118）、安装就绪度（17）。
- 实机验证 D4 的另一半：评审发现落在冻结 scope 外时点升档，实测回退到 S1（`upgrade-scope-overflow`）、
  scope 解冻（`scope.data: null`），重新批准时把越界文件补进 scope 后才继续开发。

## 0.1.0

首个版本。

- 四阶段状态机（S1 需求分析 → S2 开发 → S3 评审 → S4 测试），门禁软跳过、顺序硬约束。
- `scope.json` 冻结与越界守卫：`tools/pre-execute` 拦截白名单外的写工具调用。
- 按钮化 grill-me 追问卡片（2–4 个带权衡说明的选项 + 自定义输入）。
- 单文件 HTML 需求文档预览（`srcDoc` 沙箱 iframe）。
- 两档预设（小功能快速开发 / 大需求严格执行）与自定义角度、方向追加。
- S3 升档 + 评审发现问题时按发现落在哪决定回退深度：全在 scope 内 → 回退 S2 重做；
  有 CRITICAL / MAJOR 落在 scope 外 → 回退 S1 先调 scope（D4，两种情况 scope 都不自动扩充）。
- `flows.jsonl` 事件日志与跳过计数。
- 宿主驱动入口：`flowgate_review_run` / `flowgate_test_run` 为每个角度 / 方向 spawn 子代理并确定性聚合。
- 会话归属：评审、测试子代理的会话映射到父流程，写工具在工具层被拒绝。
- D2 写权限例外：测试方向可声明 `needsWrite`，用户在 S4 显式勾选后该方向的子代理才可跑变更性 shell；
  代码写工具仍硬拒绝，回退时授权自动清空（新增 `toggleWriteGrant` action）。
- 开发规则（PRD 4.5）：内置五条结构化规则，S2 作为检查清单、S3 的正确性与风格角度逐条核对；
  用户可通过 `toggleRule` / `addRule` 勾选或追加，内置规则不可删除。
- 追问卡片的「跳过」不推进不放行，只在卡片上说明必须做出选择；点「修改需求」后 S1 空态说明下一步。
- 回退到 S1 时解冻 scope：旧白名单不再放行，用户必须重新批准；落盘 scope.json 带
  `scope_frozen_without_doc_approval`（PRD 4.1.2 的跳过标记）。
- S3 门禁在存在 scope 外发现时显示「回到需求分析调整 scope」按钮（D4 的回退入口）。
- 升档回退的提示文案跟随实际回退目标（此前写死 S2，回退到 S1 时会误导 Agent 去改代码）。
- README 补「改客户端半 / 宿主半的生效范围」：客户端存盘自动 reload，宿主半必须重启进程。
- **界面颜色改为跟随 DSH 主题**：此前客户端用的 `--dsw-alias-text-primary` / `--dsw-alias-border-default` / `--dsw-alias-accent-primary` 等名字在 ui-theme 里并不存在，`var()` 取不到值就落到写死的 fallback，界面实际是固定色、完全不跟明暗主题。现全部换成 ui-theme 真实 token（`label-*` / `bg-layer-*` / `border-l*` / `brand-primary` / `state-*`），并删掉所有颜色字面量（状态徽标改用 `state-*` 语义色，主按钮前景改用 `label-primary-inverted`）。
- 集成测试补齐 AC-4：评审 / 测试子代理会话的写工具在工具层被拒绝，解绑后回到父流程判定。
- 安装就绪度检查：按 DSH 客户端模块扫描规则复核 profile 清单、软链、`dsh.client` 形状、bundle id 与宿主导出。
- 修正 S2 变更摘要采集：改用 `shell.run(shell.resolve({ workdir }))`，与 `ShellExecRequest` 的实际字段和
  `ShellExecutor` 的实际接口一致（此前用不存在的 `shell.exec({ cwd })`，采集会静默失败）。
- 变更摘要支持未跟踪文件：`git status --porcelain=v1` 的 `??` 行进 `untracked`，采集失败时把原因写进
  `error` 字段（采集不到不等于没有变更）。
- 实机验证发现并修复：变更性 shell 在 S2 被放行（`rm -rf` 真的执行了）。现在 S2 也拒绝，并指引改用
  `write` / `edit`；shell 工具名不再硬编码 `bash`，改为 `SHELL_TOOLS` 集合，`ops_bash` 等别名同样受管。
- 136 项测试：宿主状态机（51）、假宿主集成（23）、客户端真渲染点击（49）、安装就绪度（13）。
- 实机验证（桌面端 0.2.2-rc.3）：五条流程跑通 AC-1…AC-8，期间修掉三个真实缺陷——
  S2 放行变更性 shell、shell 工具名硬编码 `bash`、升档清空用户勾选的开发规则。
