# 生态调研：有没有人做出「一次对齐 + 一个出口」

结论先给：**没有。** 但比「没有人做」更有用的是——这一代插件留下的实测数据恰好支持你的判断，
并且给出了几个具体到能照抄的零件，以及几个必须避开的坑。

这份文档只做一件事：把别人的设计理念与实测证据，翻译成对 `docs/refactor-plan.md` 的修订。
它不是竞品介绍，也不是提示词抄录。

## 一、市场共识与我们的方向相反

| 产品 | 形态 | 人工介入点 | 是否档位化 |
| --- | --- | --- | --- |
| codsh（`/ship`） | 7 段状态机，spec 文件即状态 | 2 道 gate（Gate 1 封存 Main Track、Gate 2 批 ticket）+ grill 多轮问答 | 无（但 gate 由 runner 自动确认） |
| kaze-spec | 5 道 gate，引擎真跑校验 | requirements / design / tasks / execute / done 各一次 | 有：`/vibe` `/spec-quick` `/spec` `/spec-flow` `/spec-bugfix` `/spec-explore` |
| teamflow | 7 段流水线 | 5 节点（澄清→开发→审查→测试→人工确认），每节点 Judge 核验 | 有：full / medium / lite / tech / patch 五档 |
| specify-lite | 6 步，单 session | 每次写入前「先读、再提议、再确认」 | 无（流程本身短） |
| hua 工作流 | 串行团队 5 节点 | 每节点 Judge：ACCEPT / REJECT / NEED_CONTEXT | 无（模板可选） |

所有产品都在**加**门禁，没有人**减**门禁。你是反共识的。

但支撑「加门禁」的证据并不存在，支撑「减门禁」的证据有三条硬的，见下节。

## 二、六条被数据支持或推翻的判断

### 1. 门禁的边际价值 ≈ 需求书的歧义存量（teamflow 盲测）

teamflow 做过一次对照：把需求书里的陷阱全部写死之后，同一批 23 个盲测点，
流水线 23/23 与原生 agent 23/23 **平局**——门禁零增益。它据此给出的优化方向是
「改需求书」而非「加门禁」，并量化上限：只改需求书最多影响 12/23 ≈ 52%。

> 原文：流水线质量门禁的边际价值 ≈ 需求书的歧义存量。

这正是我们要论证的东西，而且它有实测。**门禁不产生信息，它只是把「信息不足」拦下来。**

### 2. 门禁密度会摧毁判断力（93% 批准率）

arXiv 2610.40753 复述 Anthropic 的报告：频繁提示导致 approval fatigue，
**用户批准了 93% 的权限提示**。密度一高，批准退化成橡皮图章，安全收益归零。

我们自己的 S1 门禁单次 8–12 次点击、S4 6–15 次点击，落在这个区间里。
「用户点了通过」不能作为「用户认为通过」的证据。

### 3. 审阅负担才是真成本（Spec Kit 实测）

Scott Logic 用 Spec Kit 重建一个真实功能：spec 生成 6 分钟、review 调整 15 分钟、
产出 230 行 Markdown；plan 阶段 8 分钟产出 **444 行 module contract**（比真正实现的模块长 4 倍）
与 395 行 data model。结论是「a sea of markdown documents」，但同时承认生成代码质量「just fine」。

**问题不在质量，在审阅负担。** 这直接命中我们 S1 要求用户写自包含 HTML 需求文档的设计。

另一份汇总把 33 分 30 秒的 agent 时间对应到约 3.5 小时 review；
InfoQ 报道的 5 人评审试点里，拿到 spec 的评审者约 48 分钟、只看代码的 27 分钟，
发现问题数量持平，只是 81% 的发现能挂到具体条款。

### 4. 小需求上流水线是负收益

teamflow r14 实测：流水线 47 min / 393 次调用 / 17.48M token，
原生 28 min / 120 次 / 9.69M——多花 44% token、慢 40%，其中 96%（16.8M）是缓存重放，
真实思考仅 0.83M。

它的 patch 档承担了 22% 的 run，中位 2 stages / 2 min / 25 calls；
而 full 档 9 stages / 25 min / 175 calls。

### 5. 打回闭环吃掉 61% 的调用

teamflow 一次 full run（`tf-mu2ioilr-95l4th`）：起 10 个子代理、718 次调用 / 59 分钟，
其中首轮 QA + 2 轮打回 + 2 轮复验 = **440 次（61%）**，最终仍因一个 P2 走到复验超限、验收被跳过。

### 6. 「多轮打回」的直觉也是错的

同一份 TODO：52 个历史 run 中打回 7/52、触达上限 1/52、验收未跑 1/52
⇒ **真正需要第 3 轮修复的情况从未发生**。

我们对「多轮往返」的恐惧，和它对「多轮打回」的期待，是同一个错误的两个方向：
**往返次数本身不决定质量，往返里有没有新信息才决定。**

## 三、五个可迁移零件

### 零件 1：门禁自动确认，而不是等人点（codsh）

codsh 的两道 gate 用 `ask_user_question` 呈现（header 精确为 `ship · gate 1/2`），
选项固定 `Confirm (recommended, first) / Edit / Abort`，
但 **runner 会自动 Confirm 并写 Status，不等点击**（"do not wait for a click"）。
Ctrl-C 中止则不自动确认。

这解决了我在第 3 轮方案里提出的那个矛盾：**门禁是审计流水的主要来源，砍掉三道之后追溯记录会稀疏。**
答案是：门禁照记，只是不再阻塞。人在场可以改，不在场就按推荐值放行。

### 零件 2：批准绑定内容哈希 + 规划者不能自我批准（kaze-spec）

- "A gate approval is tied to the document hashes it approved." 改完文档，批准立即失效，必须重新 gate。
- `state.json` 记 session id：**创建 spec 的那个 session 不能推进到 execute / done**，
  验收与 FTA 记录必须由读了文件的新上下文做。

第一句可以直接移植：我们的 scope 冻结目前只冻结字段，不冻结内容。
**批准后改 scope 内容，批准仍然有效**——这是当前实现的一个真实漏洞。

### 零件 3：复述要覆盖机器推断项（dsh-bot）

dsh-bot 接手守护任务时复述四项：**目标 / 类型（standing 还是 one-shot）/ 节奏（cron）/ 预算**。
后两项是它自己推断的，不是用户填的——**人复核的正是推断，而不是输入**。

确认是纯自然语言，没有卡片；演习在确认之后，理由三条：演习要调 `runTask` 必须先有 Bot 与目标
（否则会出现「建了 Bot 没目标」的中间态）、演习本身计费而确认不花钱、演习要以「接手什么」为对照物。

对我们的修订：复述三要素里的 `doing` 不能只回读用户原话，
要把 **Agent 推断出来的东西**（改哪些文件、跑哪条命令、什么算完）摊开给人看。

### 零件 4：一次问一层，且必带推荐答案（codsh grill）

五条不变量里最关键的两条：

- **One Question Round per Turn**：把整个未阻塞前沿批量放进一次 `ask_user_question`，
  禁止串行单问（"never interrogate with one-off dribble"、"do not serialize independent frontier questions across separate calls"）。
- **Autonomous Fact Extraction**：代码、系统、文件事实自己查，**绝不问用户能通过检查得知的事**。

推荐答案的约束是 "Mandatory Concrete Recommendations — every question carries a definitive recommended answer"，
形态要求是「推荐项放第一，并在描述里说明它是推荐」。落地靠 `recommendedFlags()` 扫 label + description
里是否含 `recommend(ed)|推荐`，**不是 schema 强制**——模型漏写就退化为默认第一项。

停止条件是 Verified Exhaustion Gate：前沿为空 **且** 用户显式确认最终共识，
且要用一次提问把统一后的决策契约做「简明综合」请人确认。

对我们的修订：宿主的 `flowgate_ask` 是单问题契约，**批量只能由插件自己的门禁卡承载**。
这条不是改一行能解决的，但它决定了 S1 的形态——一次问一层，而不是一次问一个。

### 零件 5：证据块要写全三项（teamflow）

dev / QA 回复末尾强制 `[Verification evidence]`：**命令 + 退出码 + 断言计数 + 失败行引用**，
或显式 N/A；host 提取存证，逐条重跑即可核对。

我们的第 4 轮出口设计是「AC → 命令 → 退出码」，**缺断言计数**。
一条只打印 `ok` 的命令退出码也是 0。加上断言数，「通过」才有内容。

### 零件 6（可选）：状态是推导出来的，不是存下来的（specify-lite）

它明确删掉了 `status.json`："Completed checkboxes and JSON verification records in tasks.md
determine derived stages: not-started, specified, planned, tasked, in-progress, complete."

理由：状态文件是第二真相源，必然与产物漂移。去掉它，等于永久消灭一整类
「状态说完成、产物没完成」的不一致。

我们的 `flowgate_status` 读的是状态机字段而非产物。这条优先级最低（改动面大），
但方向上值得记一笔：**能从产物算出来的，就不要单独存。**

## 四、对五轮方案的具体修订

| 轮次 | 原方案 | 修订 | 依据 |
| --- | --- | --- | --- |
| 第 1 轮 | `flowgate_ask` 上限 500→2000 字 | 增加「一次一层」的批量提问能力（插件侧门禁卡承载，不依赖宿主单问题契约） | codsh One Question Round per Turn |
| 第 2 轮 | 复述三要素 doing / not_doing / done_when | `doing` 必须包含 **Agent 推断出的落点**（文件、命令），而不只是回读用户原话 | dsh-bot 复述机器推断项 |
| 第 2 轮 | scope 从 not_doing 派生 | 追加：scope 冻结时**记录内容哈希**，改内容即失效、需重新确认 | kaze 批准绑定文档哈希 |
| 第 3 轮 | `gateKind()` 返回 null 时直接放行 | 改为：门禁仍然记录，但**自动按推荐值放行**，人在场可改 | codsh runner 自动 Confirm |
| 第 3 轮 | 风险：flows/ 追溯记录会稀疏 | 该风险消失（门禁照记） | 同上 |
| 第 4 轮 | AC → 命令 → 退出码 | 增加**断言计数**与失败行引用 | teamflow `[Verification evidence]` |
| 全局 | 无档位 | 暂不加档位；若第 2 轮后仍需要来回五六次，再考虑按改动规模裁剪 S1 | teamflow 五档 / kaze 六入口 |

三条止损条件不变。

## 五、必须避开的坑（teamflow 的实锤）

它留下了 5 个被绕过或误判的具体案例，都有 runId，全部对我们有直接意义：

1. **验证脚本与实现「同构伪造」**——能力探测用 `setItem/getItem`、适配器内部调 `store.set/get`，
   fake 与实现同构使测试全绿，真实浏览器持久化静默失效。原文称这是「新的盲区」。
   → 我们的 AC 命令若由 Agent 自己写，同样会写出同构的假绿。
2. **缺陷解析正则失效 = 静默放行**——旧正则 `(P[0-3])\s*\|` 要求严重级紧跟管道符，
   QA 写 `| **P1** |` 导致缺陷 0 条、静默进 pending-acceptance。
   → 解析失败必须报错，不能当「没有问题」。
3. **把如实汇报当拒绝**——子代理如实说「用例无法执行」被判未交付，停线 16 分钟。
4. **反向误判**——已写 4894 字节 PRD 并 present，却因回复只有 284 字符被判未交付而熔断转人工。
5. **提交面污染**——裸 `git add -A` 把 208 个日志（占 92%）扫进提交。

以及它自己作废的四条「假优化」（方法论价值最高）：

- 共享已读文件全文（注入 = 前缀全价重放，自读走 cacheRead ≈ 1/10 价）
- 拆任务存在性预检（≈ 0.2%）
- 测试任务合并（合并后 cacheRead 18.8M vs 分开 7.9M，**分开便宜 58%**）
- 护栏强制削减（17 条 warn 零削减——护栏只是仪表盘不是刹车）

它还撤回了一条自己发过的收益宣称（「lite 省 64% 时间 / 88% token」——单样本、无 runId）。
**在讲收益之前先讲样本量**，这条纪律我们要照做。

## 六、还没答案的问题

1. **一次一层提问在插件里怎么落**：宿主 `flowgate_ask` 单问题契约下，
   批量要么自建门禁卡 UI，要么在 S1 里用一个「澄清账本」承载多条未决问题。前者工作量大，后者要改语义。
2. **自动放行的边界**：codsh 只对两道 gate 自动确认，且它在封存后不允许再改 Main Track。
   我们的 S2/S3 若也自动放行，「越界即停」靠什么保证——需要单独设计，不能只靠推荐值。
3. **哈希绑定冻结内容的粒度**：整个 scope.json 一个哈希，还是每个字段一个？
   前者一改就全失效（太吵），后者能精确定位改了什么（但要写更多代码）。
4. **没有找到**「给推荐答案 → 采纳率上升」的量化证据。93% 是权限批准率，不能外推。
   写进设计理由时应表述为「降低回答成本、让沉默可作答」，而不是「提高采纳率」。

## 来源

- codsh：`github.com/Blackman99/codsh`（`packages/bundle/src/ship.ts` `prompt.ts` `plan.ts` `questions.ts` `frontier-card.ts` `ship-graph.ts` `ship-answers.ts`，`docs/specs/`）
- kaze-spec：`github.com/MLX/dsh-kaze-spec-plugin`
- teamflow：`github.com/MichaelShii/dsh-plugin-teamflow`（`docs/adr/` `docs/benchmarks/` `docs/anchors/` `docs/TODO.md` `docs/devlog.md`）
- specify-lite：`github.com/MarcSierszen/dsh-specify-lite`
- dsh-spec：`github.com/rongyishuaige7/dsh-spec`
- hua 工作流：`github.com/huaComPj/dsh-workflow-plugin`
- dsh-bot：`github.com/HAN102300/dsh-bot`
- Scott Logic《Putting Spec Kit Through Its Paces》2025-11-26
- `brokenrobot.xyz`《Spec-driven development: promised benefits, measured costs》
- arXiv 2610.40753《Shall We Approve?》
- `cdd.dev`《The Approval Problem》
- `menuagentic.com`《Clarifying Questions》
- `tianpan.co`《AI Clarification Dialogues That Actually Converge》
