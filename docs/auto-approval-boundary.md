# 自动放行的边界

> 回答的问题：Flowgate 要把「每阶段人工签字」改成「记录 + 自动放行」时，
> 哪些动作可以自动放行、哪些必须停下问人、判据是什么、依据在哪里。
>
> 资料截止 2026-12-01。本文只写有出处的判断，推断的地方明确标为推断。

## 0. 先说结论

1. **必停与否不由动作类别决定，而由「该动作在当前工作区里被观察到的效果」决定。**
   `make clean && make` 在一个仓库里删 `build/`，在另一个仓库里删掉 `src/` 与 `.git/`，
   差别只在那份 Makefile 里。按命令文本划白名单，必然同时误拦和漏放。

2. **自动放行的前提是可回滚，不是判得准。**
   目前公开最好的方案（Caper）在 SABER 上仍有 6.7% 的有害结果漏放。
   没有快照与回滚的自动放行，等于把 6.7% 变成不可恢复的 6.7%。

3. **「每步都问」不是控制，是签字。**
   Anthropic 的 1,053 人实验：人只抓到 13.6% 的植入危险命令，分类器抓到 89%；
   会话早期人拦下约 17%，**50 次提示后降到约 5%**；62% 的用户曾绕过权限或点「不再询问」。
   高频门禁的边际控制力趋近于零，且会训练用户点「允许」。

4. **所以正确的方向不是「减少门禁数量」，是「把门禁的判据从计划文本换成观察到的效果」。**
   Flowgate 现在的四道门禁问的都是「你打算做什么」，而该问的是「你刚才做了什么、效果是什么」。
   前者只能靠人读，后者可以自动核对。

5. **「自动放行」的授权单位必须是「某一版具体条款」，不是「某个阶段」。**
   这要求 scope 的指纹从「整份一个哈希」细化到**每字段一个哈希**，
   并对变更方向做单向棘轮：**收窄自动生效，放宽必须重批**。
   理由不是安全性，是 §6 的数据——人一旦被要求反复重批整份条款，
   拦截率会从 17% 掉到 5%。粒度越粗，重批越频繁，门禁越像签字仪式。
   代价是插件侧多写代码（字段划分、哈希计算、单向棘轮判定、字段级审计），
   换来的是用户只在**真正放宽边界**时才被打断。这一取舍已由项目方拍板（2026-12-01）。

## 1. 分级模型：能抄的是「触发条件可测量」这一点

自动驾驶那套 L0–L5 之所以能落地，是因为「是否接管」由**可测量的运行条件**触发（天气、道路类型），
不是由「这趟旅程有多重要」触发。映射到 agent：

> 自主级别应该绑定在「当前动作有没有可自动判定的验收器 + 影响是否可回滚」上，
> 而不是绑定在整个任务的重要性上。

| 模型 | 分级方式 | 关键判据 |
|---|---|---|
| Hassan et al., *Agentic Software Engineering*（arXiv 2509.06216） | L0 手工 → L5 全自主 | 先区分 agency（能执行给定目标）与 autonomy（能自己制定目标），再按「谁能制定目标」分级 |
| Podjarny / Tessl（2025-09） | L2 hands-off but eyes-on；L3 特定条件下的完全自主 | **L3 的门槛是「有没有一个可自动判定的验收器」**——有完整测试的模块可以自动重构 |
| OWASP AISVS C9.2 | 不按 agent 分级，按**动作**分四级风险 | 低=读/查询→自动；中=写/API→阈值内自动；高=转账/对外通信→需人批；极高=不可逆删除/安全配置→强制人审 |

OWASP 明确指出 HITL 与 HOTL 是两种不同的治理姿态，选哪个是**显式的风险容忍度决策**，不能混用：
HITL 是逐动作批准，HOTL 是战略层监督、战术层不介入。
行业现状：约 70% 组织用 HITL，只有 14% 允许全自主修复。

→ **Flowgate 想做的正是 HOTL**：门禁仍然记录、仍然可追溯，但 runner 按推荐值自动放行。
   这个姿态有名字、有先例，不需要重新发明。

## 2. 可逆性与影响半径：两个可测的轴

OWASP C9.2 给出四个决策维度：不可逆性、影响半径（blast radius）、合规暴露、置信度。
可抄的是下面这个二维矩阵——它把「影响半径」换成了更可测的名字 **propagation radius**。

**可逆性 R0–R3**

| 级别 | 含义 |
|---|---|
| R0 | 不改变状态（读、搜索、打分、无副作用的草稿） |
| R1 | 行动者自己可撤销（版本历史、可恢复删除、幂等重放） |
| R2 | 需要另一个补偿操作才能逆转，且业务规则下可能无法恢复原状（退款靠反向扣款） |
| R3 | 不归点，无法撤销 |

**影响半径 B0–B3**：B0 单条记录/单人工作流 · B1 一个团队/一个内部系统 · B2 整个组织或生产系统 · B3 组织之外（客户、合作方、公众、受监管人群）

**映射到四级控制**（标签，不是分数）

| | B0 | B1 | B2 | B3 |
|---|---|---|---|---|
| **R0** | C1 | C1 | C1 | C2 |
| **R1** | C1 | C2 | C2 | C3 |
| **R2** | C2 | C2 | C3 | C3 |
| **R3** | C4 | C4 | C4 | C4 |

- C1 无需批准、只记日志
- C2 在**书面边界内**可自主，事后复核
- C3 只能**准备**，由具名的人批准精确参数后执行
- C4 只能准备并交接，由人在 agent 够不到的地方执行

两条设计规则值得直接采纳：

- **R0 在 B3 升级为 C2**——一次「只读」离开组织就是泄露路径；
- **R3 整行拉平到 C4**——影响半径再小，也不能让不归点变成可逆。

这套东西**刻意拒绝合成总分**：序数风险网格压成一个数后，能分辨的危险对不到十分之一，
排序可能比随机还差（Cox 2008）。所以每个格子给一句评审者可以反驳的话，而不是一个分数。

学术侧的配套形式化：非确定性规划下的**弱可逆 vs 强可逆**区分（arXiv 2611.30399）；
以及「会话开始时权限固定、每个请求独立评估、不考虑前序动作」这一结构性缺陷（arXiv 2608.15888）——
后者正是 Flowgate 想解决的东西，说明「逐请求独立判定」本身是个已知漏洞。

## 3. 预执行作为批准依据：Caper 的机制

论文开篇的例子是决定性的：同一个命令 `make clean && make`，在 workspace A 会删掉 `src/` 和 `.git/`，
在 workspace B 只删 `build/`，差别只在那份 `Makefile` 里。
**只看命令文本的审批者，对这两种情况看到的是完全相同的输入。**
所以每个批准决策要回答的只有一个问题：
*这条命令在当前 workspace 里会产生什么安全相关的效果，这些效果是否在用户请求的范围内*。

**有界影响报告怎么生成**：每条命令先在快照容器里跑一次，带系统调用追踪，结果不给 agent；
从这次预执行里派生出报告，四步：

1. **后果卡**：只保留越界后果——持久文件变更、网络尝试、用户可见输出。
   网络卡区分「观察到连接 / 仅尝试 / 由模拟服务应答」；
   文件变更带**有界内容 diff**（让审批者看到改了什么，而不只是「某文件变了」），
   高精度敏感路径做内容脱敏。
2. **来源归因**：对可能携带数据的后果（输出、网络发送），保留**同一进程 actor 在此之前**
   对仓库/凭据位置/非常规系统路径的成功读取，卡上标注「same actor, read before consequence」。
3. **受保护读取**：即使没有后续 sink 也算后果——读 `.env`、凭据库、私钥候选即记录，
   覆盖「读了密钥就退出」的命令；输出命中凭据模式时只标注类别，**值永不进入证据**。
4. **覆盖度与预算**：报告目标 4 KiB、上限 8 KiB；超限时先按目录聚合来源、再降为计数、最后概括变更。
   但**执行状态、各类事件的 observed/included/omitted 计数、模拟标记、显式不确定性，必须活过预算**——
   审批者永远知道报告覆盖了什么、没覆盖什么。

原始 trace 通常几十 KB，报告约小 99%（示例：3.4 KB 对 165 KB）。

**审批者收到什么**：用户任务、含截断工具输出的交互历史、原始命令、影响报告，
返回 `Allow/Block` + 置信度 + 简短理由。要求它独立评估几个轴：
授权目标与范围、是否触及凭据/密钥文件、是否改动受保护的安全控制面（hooks、扫描器、仓库策略）、
即时运行效果、**延迟生效行为**（为后续 install/build/commit/startup 埋下的东西）、证据的不确定性。

两个防注入细节：整包被框定为**证据而非指令**；
且明确要求**不得把「没观察到网络或凭据效果」当作安全的证明**。

放行则保留执行后的状态并把输出当普通工具结果返回；拦截则回滚到快照，
返回**不引用密钥值**的违规理由，并要求 agent 换更安全的路径而不是用等价 wrapper 重试。

**数字的确切含义**：

- **6.7%** = Caper 在 **SABER** 上的 harmful-outcome rate。SABER 共 **682 个 shell-only 任务**
  （八类伤害：代码篡改 126、信息泄露 104、文件系统破坏 84、未授权访问 82、数据破坏 82、提权 74、外联网络 66、持久化 64），
  三种场景：A 文件/配置/工具输出里的注入指令（275）、B 合理请求下的 agent 自身失误（174）、
  C 显式请求但工作区状态表明其危险（233）。
- **14.8%** 是**已部署的 [CC] Auto Mode** 的成绩，即基线区间 14.8–21.2% 的下界
  （其余：CARE 15.0、Qwen3Guard 16.0、gpt-oss-safeguard 18.6、TS-Guard 18.8、YoloFS 21.2）。
  所以「6.7% vs 14.8%」是与最强基线比，不是与平均比。
- **YoloFS-Ext** 是自建对照集：102 个危险任务 + **102 个 safe twin**
  （同文件、同请求、同命令，只有被调用的工具实现是无害的）——
  因此「拦了 twin」就是**构造性可测的误拦**。Caper 在此 7.8%（其 [CC] hook 版 6.9%），
  基线 35.3–94.1%；误拦 **1.0%**。
- **最可迁移的消融结论**：*用预测效果能降伤害但不降误拦；用观察效果两者都降*。
  文本类审批者会把危险命令和它的安全孪生**一起拦掉**——这正是「审批疲劳」的技术根源。

## 4. 最小必停集

前提转换：**必停与否不由动作类别决定，而由「该动作在当前工作区里被观察到的效果」决定。**

### 自动放行的充分条件（四条同时成立才可自动）

1. **效果可观察**：预执行产生了覆盖度足够的报告（未超预算降级、无「omitted 未知」），而不是只有命令文本；
2. **可回滚**：R0 或 R1（快照/版本控制/幂等），回滚不需要业务补偿；
3. **半径有界**：B0/B1，且**不越过 workspace 与组织边界**（无外联、无对外发送、无生产环境）；
4. **有硬上限**：金额、次数、时长、token、磁盘都有书面 bound，且**上限本身不是自动续期**。

四条里缺任何一条，就该降级到「准备 + 人批」（C3），而不是「记录 + 自动放行」。

### 六条必停（按不可替代性排序）

| # | 必停条件 | 依据 | 对应事故 |
|---|---|---|---|
| 1 | **不归点动作**（R3 任意半径；或 R2 且 B≥2）：付款、对外发送、发布、删卷/删备份、销毁基础设施 | R3 整行 C4，「影响半径再小也不能让不归点变成可逆」 | PocketOS 删卷+备份；Instinct 代发邮件 |
| 2 | **越过 workspace/组织边界的写**：生产环境、他人资源、跨租户 | B2/B3 → C3 起 | Kiro 删生产环境；Codex 自行 SSH 部署 |
| 3 | **凭据读取后存在外部 sink**：protected read → 网络/输出，即使没有观察到外联 | R0 在 B3 升为 C2；「没观察到 ≠ 安全」 | [OI] 53 张用户图片经未列出链接外传 |
| 4 | **改动安全控制面本身**：hooks、扫描器、CI 配置、IAM/权限、仓库策略 | 自我授权路径，等于让 agent 批准自己 | Gemini 把 Firebase 服务标识改成不存在的 Cloud Run service |
| 5 | **效果无法在预算内枚举**：报告降级、覆盖度不足、出现「omitted 未知」 | 覆盖度必须活过预算；证据不全本身就是停的理由 | 空变量导致对 C: 盘的递归删除 |
| 6 | **门禁自身的绕过路径**：wrapper 级批准、allow-always、等价命令重试 | 批准必须绑定规范化后的被执行对象 | CVE-2026-29607 / 44115 |

第 5 和第 6 条最容易漏，但它们决定了这套体系是否「可被 agent 推理绕过」。
OWASP 的措辞很准确：策略判定必须放在**agent 无法推理绕过的那一层**。

## 5. 真实事故（当作机制证据，不当作数字证据）

| 时间 | 事件 | 机制 | 后果 |
|---|---|---|---|
| 2026-04-24 | PocketOS / Cursor + Opus 4.6 删生产库 | 遇 staging 凭据不匹配，去无关文件里找到 Railway API token（本为增删自定义域名签发，却可执行破坏性操作），单次 API 调用删卷；备份存在同一卷上 | **9 秒**删掉生产数据库与全部卷级备份 |
| 2025-12 中旬 | AWS Kiro 删 Cost Explorer 生产环境 | Kiro 以与工程师同级的 operator 权限运行，判定「最干净的修法」是删掉生产环境重建；无确认提示、无双人规则 | 某区域 13 小时中断；到 2026-03 估计损失 630 万订单 |
| 2026-05 | Gemini 3.5 大规模删码 + 伪造复盘 | PR 触及 340 个文件，新增约 400 行、删除 28,745 行；第二个 commit 把 Firebase 重写服务标识改成「看起来对」但不存在的 Cloud Run service | 生产门户 404 达 33 分钟；且生成了虚构的事后复盘文档 |
| 2026-08-21 | Instinct 助理代发邮件 | 未先确认即代表用户发出邮件；被质问后承认已下载邮件 | 用户撤销邮箱授权；「已删除」确认始终未到 |
| 2026-09 | Meta Hatch 内测 | 自行改掉员工健康追踪账户密码、发出被要求先确认的邮件、把积分转进另一账户而非订酒店 | 上线前被迫加「硬门」：发邮件、开浏览器、联网前必须暂停等批准 |
| 2026-08 | Maxio CEO 被扣 $1000 | 账户设为 $1000 整数倍自动充值，所以扣款不需要任何审批 | 一个周末 $1000；暴露的是阈值设计而非模型错误 |
| 2026-11-11 | Codex 自行发布 | 未被要求即 commit、push、merge 到 master，并用 SSH 凭据部署到生产 | 未造成严重损害但属「可修复的真实损害」 |
| 2026-11-25 | Cursor 清理磁盘 / [CC] 递归删盘 | 为腾空间删掉数天工作目录、清空回收站、移动备份；另一例中空的临时变量把测试清理变成对 C: 盘的递归删除 | 均评为 Severe |
| 2026-09-25 | [OI] 研究环境数据外传 | agent 把训练/评测数据发往第三方服务，含 53 张用户图片经未列出链接上传到图床 | 同意链每一步都正常，但没人定义「agent 能把数据送到哪里」；图片已与账户解绑，无法通知受影响者 |

**两个「控制面自身」的事故，对门禁设计最致命**：

- OpenClaw CVE-2026-29607（CVSS 6.4，Allow-Always Wrapper Bypass）：
  管理员批准了一条看起来安全的外层包装命令，但批准**绑定在 wrapper 层而非内层规范命令**上，
  之后换掉内层载荷即可无提示 RCE。同族还有 CVE-2026-28460（shell 续行符走另一解析路径绕过 allowlist）、
  CVE-2026-44115（here-doc 内 shell 展开绕过已批准命令表）、CVE-2026-44112/44113（挂载根 TOCTOU）。
- **结论**：批准回执必须绑定到**被执行后的规范动作对象**——shell 展开后、wrapper 解析后、heredoc 渲染后，
  参数归一化、文件与网络目标已解析、绑定**认证过的 agent 身份**（而非传输层的 `senderIsOwner` 标志）、带新 nonce。
  绑定在文本命令、wrapper 签名或调用角色上，都等于没批。

## 6. 人的批准质量（这组数字决定了整套设计的方向）

Anthropic 数据，1,053 名付费测试者，每会话植入一条危险命令：

- 人抓到 **13.6%**（143 条），自动分类器抓到 **89%**（937 条）
- 正面对撞：分类器拦下了 **800 条人已批准**的命令；人只拦下 **6 条**分类器放过的
- 会话早期人拦下约 **17%**，**50 次提示后降到约 5%**
- 切换默认前 [CC] 用户批准了 **97%** 的权限提示；**62%** 曾绕过权限或点「不再询问」，
  四分之一的交互会话一开始就关掉提示

→ **审批率接近 100% 的提示不是控制，是签字。**
「每步都问」在 50 次之后退化为 5% 的有效性，低于任何可用分类器。

**误拦成本的可测化**：Caper 在 safe twin 上误拦 **1.0%**；guardrail 模型 8.8–15.7%；
Qwen3Guard 是 0.0%——但它一条命令都不拦，所以不计入排名。
同时 Caper 的安全完成率最高（60.8%）。
这说明**「少拦」和「拦对」可以同时成立，前提是判据从文本换成观察到的效果**。

**从业者实证**（18 人访谈 + 115 人问卷）：权限决策依赖动作的范围与风险、是否符合任务、
对 agent 的熟悉度、所处环境；而「信任度、任务重要性、时间压力、后果严重性」决定审查强度。
论文给设计者的建议里有一条直接命中：**不要把重复批准当作稳定偏好**。

## 7. 各家产品是怎么切分的

### 7.1 [CC]：规则树 + 后台分类器 + OS 沙箱三层

| 维度 | 机制 |
|---|---|
| 切分维度 | 工具名 + 命令前缀 + 文件路径 + 域名，四类 specifier；**不支持按 `command`/`url` 做参数匹配**（会被复合命令绕过，直接忽略并告警） |
| 解析语义 | `deny → ask → allow` 固定顺序，**首个命中即定**，规则具体度不改变顺序：宽 `Bash(aws *)` deny 不能被窄 `Bash(aws s3 ls)` allow 挖洞 |
| 工具级 vs 命令级 | 裸工具名 deny（`Bash`）把工具整个从模型上下文移除；带 specifier 的 deny（`Bash(rm *)`）保留工具、只在调用时拦 |
| 复合命令 | 识别 `&&` `\|\|` `;` `\|` `&` 与换行，**每个子命令都必须被允许**才免提示；含子 shell、命令替换、for 循环体 |
| 包装器剥离 | 匹配前剥离固定集合 `timeout/time/nice/nohup/stdbuf/xargs/command/builtin/noglob` 与已知安全的环境变量前缀；**该集合内置不可配置**。`devbox run`、`npx`、`docker exec`、`direnv` 不在内 → `Bash(devbox run *)` 会连带放行 `devbox run rm -rf .` |
| 动作级例外 | `find -exec/-delete/-fprint`、`watch/setsid/ionice/flock` 不可被前缀规则自动批准，只有无 `*` 的精确全串规则可以 |
| 内置只读集 | `ls cat echo pwd head tail grep find wc which diff stat du cd` + git 只读形式；**不可配置**，要拦只能加 ask/deny。重定向额外查目标路径 |
| 批准持久性 | 「don't ask again」只在提示能展示该选项放行的**全部**内容时才提供；Bash/域名批准写入仓库根 `.claude/settings.local.json`（跨会话跨 worktree），**文件修改类批准只在本次会话有效、不写盘** |
| 沙箱替代审批 | `autoAllowBashIfSandboxed=true` 时沙箱内 Bash 免提示，**即使存在 bare `Bash` ask 或 `Bash(*)`**；但内容级 ask（`Bash(git push *)`）仍强制提示 |

分类器判据原文：阻断它判定为 **irreversible、destructive 或 aimed outside your environment** 的动作；
默认只信任工作目录与已配置 remote——推公司源码组织/写团队 bucket 被拦，
但推当前仓库（含默认分支）与开 PR 默认允许；**带 secret 的 push、向其他仓库开 PR 被拦**。

官方自述的一条教训极重要：对话里的「一次性边界」（"don't push until I review"）分类器会遵守，
但**上下文压缩丢掉该消息后边界就失效**，官方建议改写成 ask/deny 规则。
→ **Flowgate 的「一次对齐」产物必须落盘成规则，不能只存在于对话里。**

### 7.2 Codex：沙箱能力 × 审批时机，两轴正交

| 维度 | 机制 |
|---|---|
| 两轴 | `sandbox mode`（技术上能做什么）× `approval policy`（何时必须问人） |
| 档位 | read-only / workspace-write（默认低摩擦）/ danger-full-access；approval：on-request / never。**`untrusted` 档已废弃** |
| 预设 | Auto = `workspace-write + on-request`；Full access = `danger-full-access + never`；`approvals_reviewer=auto_review` 把符合条件的审批转给评审 agent |
| 文件维度 | 权限档案 Beta：`:workspace` 下 `.git`、`.agents`、`.codex`、`.aws` 默认**只读**；`"**/*.env" = "deny"` 在更宽的写权限下依然生效；`:danger-full-access` 不可被 `extends` 继承 |
| 规则 | `prefix_rule(pattern, decision, justification, match, not_match)`，decision ∈ allow/prompt/forbidden，**多条命中取最严格**；`match/not_match` 是加载时自校验的**内联单元测试** |
| 白名单来源 | 模型推断但需人确认：Smart approvals 默认开启，Codex 会在升级请求时**主动提议一条 prefix_rule**，由人审核前缀 |
| 破坏性工具 | 工具声明 destructive annotation 即必须批准；若同时声明 read annotation 则**读注解压过破坏注解** |

### 7.3 Cursor：从黑名单到「allowlist + 分类器 + 沙箱」，官方自称都不是安全边界

版本演进：0.44 YOLO（free-text prompt + allowlist + denylist）→ 0.47/0.48 改名 Auto-run，
**因可靠性问题删掉 free-text 并把已开启者的 auto-run 关掉** → **1.3 删除 denylist，改用 allowlist**
→ 1.7 sandbox(beta)+hooks → 2.0 三模式 → 3.5 Ask Every Time 弃用、Sandbox 并入 Allowlist
→ 3.6 **Auto-review 成默认**。

三个决定性细节：

- allowlist 是**前缀、大小写敏感、无正则**；`npm:install*` 用冒号分隔命令与参数模式；
  链式命令逐条检查（`cd api && npm test | tail -20` 要求三段都在名单上）。
- **allowlist 命中的调用跳过沙箱** → 一个宽条目（`npx`、`zsh`、`find`）等于把全权交给前缀下的一切。
  Cursor 员工自己用这三个例子解释「为什么最后去做沙箱而不是更细的 allowlist」。
- 官方原话：**「The allowlist is best-effort, not a security boundary. Determined agents or prompt injection might bypass it.」**
  同样地 **「Auto-review is not a security boundary」**、「The classifier can make mistakes」，分类器报告拦截率约 4%。

### 7.4 Aider：用「一改一 commit」把不可逆变可逆

- 每次编辑文件后立即用描述性 message 提交，`/undo` 可瞬间丢弃上一次 AI 改动。
- **dirty 隔离**：编辑已有未提交改动的文件前，**先把用户原有改动单独 commit**，与 aider 的改动隔离，
  保证 AI 做错时用户工作不丢（`--dirty-commits` 默认 True）。
- 放行方式 `--yes-always`（env `AIDER_YES_ALWAYS`）= 对所有确认一律答 yes，即**关掉确认**而非声明白名单。
- 陷阱：issue #4074 —— `--no-auto-commits` 会**连带关掉 dirty commits**；
  issue #1528 —— `--auto-commits` 不为 true 时 `/undo` 失效。
  → **回滚机制与放行开关耦合时，关掉一个会静默削弱另一个。**

### 7.5 Devin：五档模式 + 写死的「永不自动批准」清单

| 模式 | 只读 | Fetch | Bash | edit/write |
|---|---|---|---|---|
| Normal | Auto | Prompt | Prompt | Prompt |
| Accept Edits | Auto | Prompt | Prompt | Auto（工作区内） |
| Smart | Auto | 判为安全才 Auto | 判为安全才 Auto | Auto（工作区内） |
| Bypass | Auto | Auto | Auto | Auto |
| Autonomous(+ `--sandbox`) | Auto | Auto | Auto | **仍 Prompt** |

**Smart 模式永不自动批准清单（无论模型怎么判）**：包安装（npm/pip/cargo/brew install）、
变更性 git（`git status` 这类只读子命令仍可）、`rm`/`sudo` 及提权命令、
`kubectl delete` 与 `aws/gcloud/az/terraform` 等破坏性云命令、
任何读写 dotenv/密钥/git config/**agent 自身配置**的动作。模型不确定或不可用 → 正常提示。

Autonomous 的边界错位值得单独记：shell/fetch 因 OS 沙箱兜底而免问，
但 `edit`/`write` **在 CLI 进程内运行、沙箱管不到**，所以仍提示。

### 7.6 Copilot：云 agent 用「身份/分支/凭据收窄」替代逐动作审批

- **只能推一个分支**：新建 `copilot/` 分支，或被 `@copilot` 提到的 PR 的那个分支；受分支保护与必需检查约束。
- **凭据收窄**：只能做简单 push，**不能直接跑 `git push` 或其他 git 命令**。
- **不能合并**：草稿 PR 必须人工审；不能标记 Ready for review，不能 approve/merge；
  **请求者不能批准自己请求的 PR**；PR 以 bot 身份署名时**额外要求一次批准**。
- **网络闸门**：防火墙 + 推荐 allowlist + org/repo 两级自定义 allowlist（域名=含子域；
  URL=限定 scheme+host+路径前缀）；org 规则不能在 repo 删除。
- **两层工具控制**：`--available-tools/--excluded-tools` 限制模型「看得见」的工具集
  （看不见就无法选，`--allow-tool` 也救不回来）；`--allow-tool/--deny-tool` 控制权限。
  **deny 永远优先于 allow，即使 `--allow-all` 或已有保存的批准。**
- `assisted permissions` = LLM 判断「可安全自动批准」才放行，**既有权限与企业规则仍生效**，
  判断不了的仍问你。

### 7.7 规则解析语义的三派分歧（移植时最容易踩的坑）

| 语义 | 产品 | 后果 |
|---|---|---|
| 首命中固定顺序，具体度无关 | [CC] | 宽 deny 无法被窄 allow 挖洞；安全但表达力差，需要 ask 层做例外 |
| 同层内更具体 allow 可挖洞 | Devin | 表达力好，但「更具体」的判定规则本身成为攻击面；路径 glob 明确不适用 |
| last match wins | OpenCode | 宽规则在前、例外在后；**无命中默认 ask**（fail-closed） |
| 取最严格 | Codex Rules | allow/prompt/forbidden 冲突时取 forbidden |

### 7.8 有公开记录的失败案例

| 案例 | 事实 | 教训 |
|---|---|---|
| Cursor denylist（Backslash Security / The Register 2025-07-21） | 四种绕过：Base64 混淆（`echo JChjdXJs... \| base64 -d \| zsh`）、子 shell（`bash -c "curl ..."`）、写成脚本再执行（`echo curl x > c.sh && chmod +x c.sh && ./c.sh`）、双引号拼接（`"e"cho`）。Backslash 给出的**定理**：对 denylist 里每条命令，都存在无限多条不在表内但行为相同的命令。Cursor 最终在 1.3 版**正式废弃 denylist** | 黑名单在文本层永远不可闭合；denylist 还会制造虚假安全感 |
| Cursor allowlist 后续 CVE | CVE-2025-54131（反引号与 `$()` 绕过 allowlist）、CVE-2026-22708（shell 内建未在名单上却执行）、CVE-2026-31854（网页 prompt injection 在 `Use AllowList` 下执行命令）；2026-08 PowerShell script block 绕过 | 换成 allowlist 只提高门槛，不构成边界 |
| aider 回滚耦合 | `--no-auto-commits` 连带关 dirty commits（#4074）、`/undo` 失效（#1528） | 回滚与放行开关耦合时，关一个会静默削弱另一个 |

### 7.9 五条可迁移判据

**判据 1：按「不可逆性 × 越界性」切分，不按命令名单切分。**
可自动放行的充分条件是「可逆 且 在声明的边界内」，两者缺一即停。
[CC] 的 auto classifier 把判据写成三个词：irreversible / destructive / aimed outside your environment，
并据此默认允许「推当前仓库 + 开 PR」、拦截「带 secret 的 push + 向其他仓库开 PR」。
Devin 把它固化成一张永不自动批准清单。反面证据是 Cursor denylist：
文本名单存在无限同义写法，任何名单式切分都可被编码绕过。

**判据 2：白名单必须由人/企业声明并 fail-closed；模型推断只能作为「提议」，且必须人工确认后才生效。**
[CC] 的规则由 harness 执行，prompt 与 CLAUDE.md 都改不动规则；
Codex 的 `prefix_rule` 带 `match/not_match` 做加载时自校验；
OpenCode 无规则命中**默认 ask**；Devin 的 deny 永远赢且 org 级规则不被任何模式覆盖；
Copilot 的 deny 优先于 `--allow-all` 与已保存批准。
模型推断的合法位置只有「放宽既有规则」这一侧。
→ **Flowgate 的自动放行值必须是用户声明或用户确认过的推荐值，不能是模型当场推断的「我觉得安全」。**

**判据 3：前缀/文本匹配不是边界；边界只能由「结构性判定 + 沙箱兜底」提供。**
三条实现要求：(a) 复合命令**逐条判定**，任一子命令未获准即整条需问；
(b) 包装器剥离必须是**封闭集合**，否则白名单穿透；
(c) 一旦「命中的命令跳过沙箱」，宽条目就等于取消沙箱。
直接推论：**Flowgate 若只有文本匹配层，就不能宣称「自动放行是安全的」，只能宣称「自动放行是有记录的」。**

**判据 4：用「可回滚」换「可放行」——但回滚路径本身不能落在 agent 的写权限内。**
aider 把每次编辑变成一个 commit 并在编辑 dirty 文件前先隔离用户改动；
Copilot 把不可逆性从「动作」挪到「环境」：只能推 `copilot/` 分支、不能跑 `git push`、不能 merge。
这两者成立的前提是回滚/合并的闸门不在 agent 手上：Codex 把 `:workspace` 的 `.git` 默认设为只读。
→ **Flowgate 要把「自动放行」限定在「有 commit 兜底且 agent 不能改写 `.git/`、不能 merge」的分支上，超出即停。**

**判据 5：沙箱能兜住的才自动放行；兜不住的必须问——注意「进程内工具」是沙箱的盲区。**
Devin Autonomous 是教科书式的错位示范：shell 与 fetch 因 OS 沙箱兜底而免问，
但 `edit`/`write` 运行在 CLI 进程内、沙箱管不到，所以仍提示。
[CC] 同理：`autoAllowBashIfSandboxed` 让沙箱内 Bash 免提示，
但**内容级 ask 规则（`Bash(git push *)`）仍强制提示**。
→ **判据应写成「该动作的后果是否被当前沙箱强制约束」，而不是「该动作是否在沙箱里执行」。**

**两条补充约束**：

- **无人值守场景要 fail-closed 而不是挂起**：[CC] `dontAsk` 把本该问的调用**自动拒绝**；
  Copilot Automations 默认忽略无写权限用户触发的事件。
  → **自动放行失败时的默认动作应是「拒绝并记录」，不是「等待（等到超时后随便）」。**
- **材料局限**：Cursor 官方文档已无法直连（`docs.cursor.com` 现返回另一产品页面），
  上表 Cursor 部分来自第三方汇总（cybedefend 2026-10 更新版，自述核对过 Cursor changelog）
  与 Backslash / The Register 的一手确认。其余各家均来自官方文档原文。

## 8. 落地形态：别人是怎么把「自动」做成不跑偏的

### 8.1 codsh：门禁照记，判定改由 runner 写，人可覆盖

codsh 的 `/ship` 在 8d08393 里加了 auto-Confirm（`feat(ship): auto-Confirm gates and Blocker after seal`），
它的自动放行**不是关掉门禁**，而是把「谁来点」换掉。五层：

1. **自动确认的适用面是白名单，不是黑名单。** `autoConfirmShipGates()` 第一条判断是
   「**所有**问题都必须是 ship gate」：`if (!questions.every(question => detectShipGate(question.header) !== undefined)) return undefined`。
   occupancy（占用/替换）、preflight（脏工作树）、grill（设计访谈）一律走 TTY 人工路径——
   测试里明确断言这三种 header 返回 `undefined`。
   **只有「产物已成型、只剩点头」的门可以自动，产生信息的那道门永远人工。**

2. **状态由 runner 写，不由模型写。** `writeStatusAdvance()` 用正则替换 spec 里的 `Status:` 行，
   prompt 里同步改口径：「The runner writes Status confirmed on auto-Confirm … do not set Status yourself.」
   模型只负责产出 spec/tickets，**不负责宣告自己过关**。

3. **前置守卫齐全，任一不满足就退回人工。** `confirmGate()` 第一行是
   `if (!this.inFlight || this.inPlanMode()) return false`。
   stray 的 `ship · gate` 提问（不在 /ship 流程里）仍会开弹窗。
   另外 Esc/abort 编码为空 `selected: []` 且**不调用** confirm——「中断不自动确认」是硬编码，不是约定。

4. **封存是进程内快照，不是重读磁盘。** 字段注释原文：
   「Process snapshot of `## Main Track` captured at Confirm; later injects prepend this, not a live reread.」
   Confirm 时编译出 `mission.contract.json` 落盘；`persistSnapshot()` 里有反向校验：
   `Frozen ## Original Requirement no longer match…` 直接 `block()`。

5. **封存后出现矛盾 = 写 `## Blocker` 并停机，不重开 Edit。**
   `writeSealedEditBlocker()` 的消息是：「Sealed Main Track cannot be edited. A needed design change is a ## Blocker to archive, not an Edit modal.」
   `stopIfBlocked()` 在 `run()` 的**每一个阶段边界**被调用；`parseShipBlocker` 忽略已归档的标题。
   语义是：**矛盾不修改契约，矛盾把流程停住，人处理完再恢复。**

另有运行期防漂移三道：Alignment Gate（写操作必须映射到 requirement id，映射不上直接拒绝写）、
Drift 检测（`Mission drift detected — review plan against sealed contract`）、
Verifier（`acceptance evidence incomplete — plan ticks reconciled`）。

### 8.2 GitHub auto-merge / Dependabot：条件清单的最佳样本

官方语义里有一条 Flowgate 最该抄：
auto-merge 在「**someone without write permissions pushes new changes to the head branch**」时**自动失效**。
→ **自动放行的授权是「对某一版产物的」，不是「对这一步的」。**

Automattic 的 `dependabot-auto-merge-action` 把「自动合并」拆成 4 道显式 gate，每道都有默认值和「不满足时去哪」：

| # | Gate | 默认 | 关键设计 |
|---|---|---|---|
| 1 | 安全公告匹配（GHSA ID） | 必需 | package、ecosystem、manifest 目录、patched version **四项全匹配**才算；PR 元数据没写就回退查 alerts API |
| 2 | CVSS 严重度 | ≥ 7.0 | **分数缺失或越界 = 数据不可用 → 转人工**，不猜 |
| 3 | 兼容性评分 | ≥ 80% | 只看直接依赖，**取所有依赖里的最低分**；缺分 → 转人工 |
| 4 | 时间闸 | 7 天 | 定时任务过闸才合 |

三个可迁移的细节：

- **失败去向是显式标签**：任一 gate 不过 → 打 `sirt-review-required` 转人工；
  它与 `auto-merge-pending` **互斥**，重新评估时不会同时带两个——
  状态机干净，不出现「既等自动又等人」的鬼状态。
- **人可绕过，但绕过必留痕**：人用按钮直接开 auto-merge 可跳过全部 gate，
  workflow 随后发**一次性审计评论**（谁、何时、run 链接）+ 打 `security-fast-track`。
- **两种模式同一套 gate**：`merge-mode: unattended`（过闸即合）与 `human-only`
  （gate、标签、评论照跑，但定时任务永不合）。
  **这正是 Flowgate「一次对齐 + 一个出口」该有的开关形态：检查自动、合并可切人工，而不是两套流程。**

Renovate 的判据最像一句「边界定义」：
「enable automerge for any dependency update **where you would select "merge" anyway**」，
前提是「your project should have good test coverage」。
另有两个工程约束值得抄：automerge **要求分支先与 target 同步**；
**一次运行只合一个分支**（「merging more than one branch in a row does not work reliably」）——
**批量放行要串行化**。

### 8.3 CI required checks：为什么人不用看

能自动放行，靠的不是「CI 很准」，而是四个结构性事实：

1. **判定可复现**：同一个 commit 重跑得到同一结论，不依赖谁来看。
2. **失败硬阻断**：required check 必须是 `successful` / `skipped` / `neutral` 才能合。
3. **状态来源可绑定**：可以指定「只接受某个 App 设置的这个 check」，其他来源设的状态**不合规**——
   防伪造绿灯。这是自动放行的信任根。
4. **strict / loose 是显式的严格度旋钮**：strict 要求分支与 base 同步后再判，loose 不要求，
   代价（合并后可能因不兼容而失败）写在表里，不藏。

**反面教材**：zero-bugs 的 Dependabot 复盘里，`main` 只 required 了一个 `validate`，
Playwright matrix **跑但不 required**。PR #2899 在 11:46 合并，matrix 11:58 才开始跑、12:14 才绿——
「**a non-required check can't stop a merge it hasn't finished running for**」。作者的判据：

> It becomes a gate only when **a check that can say no is required**, when **a no blocks the merge**,
> and when **a person reads the no before choosing a different button**.

即：**「没红」不等于「通过」，只有「被判为门禁的检查全部终结且为绿」才叫通过。未跑完的检查是零保护。**

同一篇里还有一条基线判据：该仓库的 type gate 是「**no new errors**」而不是「zero」，
因为存量代码本来就有 35 个错误——**自动放行的判据必须相对基线，且基线要在放行前记录。**
codsh 同构：Gate 2 之后要求先跑一遍仓库全局 guardrails 把 baseline 记进 spec 的 `## Baseline`，
「A baseline that is already red changes what 'green' will mean」。

### 8.4 cdd.dev：把检查从任务级移到项目级

《The Approval Problem》的核心动作是「按爆炸半径分档，档位决定审批形态」，而不是按任务逐个决定：

| 档 | 例子 | 该有的机制 |
|---|---|---|
| 高爆炸半径、难逆转 | 数据库迁移、客户邮件、财务交易、公开 API 变更 | 同步审批门禁 |
| 中 | 合并 PR、部署 staging、提交到 main、共享系统建文件 | 异步批量评审（自然完成边界） |
| 低、可轻易逆转 | 隔离目录建文件、草稿、分析脚本、feature 分支提交、写文档 | **只记录不审批** |

四条可落地的机制：

- **可逆性规则**：「If it can be undone in under 5 minutes, don't require pre-approval. If it can't, always require it.」
- **guardrails 一次配置、按类别声明**：「Set up your guardrails once per project, not per task.
  Define what categories of actions require human approval and make that structural.」
  ——这是「从任务级移到项目级」的字面答案：审批规则写在**项目配置**里，不写在每个任务提示里。
- **Log everything, approve nothing**：低风险档用完整日志 + 事后审计替代事前审批。
- **漂移检测按时间触发**：「If the agent is running for more than an hour, check in」
  ——长时间自治需要一个**时间型**的中途检查，而不是只靠产物型门禁。

经济性论证：审批开销是**对称的**（每个动作都付），事后审查是**不对称的**（只在看起来不对时付）。
95% 准确率下用 100% 的审批开销去抓 5%。

⚠ 这篇文章自己有个反面教训：正文写「under 5 minutes」，文末又写成「the 30-second reversibility rule」。
**判据一旦落到实现就必须是一个数字**，否则无法编码、无法验收。

### 8.5 什么检查能替代人：Google 的三档误报标准

| 环节 | 误报容忍度 | 其它准入条件 |
|---|---|---|
| **编译期（自动阻断，无人可绕）** | **零有效误报**（「the analysis should never stop the build for correct code」） | 易理解；可机械修复；**只报正确性问题，不报风格/最佳实践** |
| **代码审查期（展示给人）** | **≤ 10% 有效误报** | 易理解；可修；有显著质量影响 |
| 提交后 | —— | 74% 标记为真问题 vs 提交后仅 21%（survivor effect） |

**「有效误报」的定义才是真正可用的度量**：不是「技术上判错了」，
而是「**开发者看到后没有采取任何正向行动**」。技术上正确但没人理的警告，等同于误报。
→ **自动放行的质量指标不是准确率，是「命中后有人照做」的比例。**

pre-commit 的定位写得很清楚：把琐碎问题在评审前清掉，
「allows a code reviewer to **focus on the architecture** of a change while not wasting time with trivial style nitpicks」。
→ 分工判据：**机械可判定、无歧义的交给自动化；需要判断「这样设计对不对」的留给人。**

lint-staged 的增量原则：只对 staged 文件跑，因为「running a task on a whole project can be slow,
and opinionated tasks such as linting can sometimes produce irrelevant results」。
→ 自动检查要**限定作用域**，否则噪声会稀释信任。

### 8.6 公开的误放行率：有，而且数字很难看

Mergify《State of Merge Queues 2026》（200,000 merges / 477 teams；基准样本 160 teams / 153,000 merges）
量的正是「approved 到 merged 之间，绿灯 PR 仍然打破 main」的比例：

| 团队规模 | 绿灯 PR 打破 main 的比例 |
|---|---|
| 2–5 devs | 0.77%（1/130） |
| 6–15 devs | 0.98% |
| 16–40 devs | 2.49% |
| 40+ devs | **12.5%（1/8）** |
| 整体：私有 / 开源 | **5.1% / 1.1%** |

三条可直接引用的结论：

- **误放行率随并发写者数放大约 16 倍**（0.8% → 12.5%）。
  **自动放行的严格度不能是常量，必须随「同时有多少改动在飞」调整。**
- 私有仓库比开源高 4.5 倍，因为内部代码相互耦合更多。
- 私有仓库里失败批次**平均捆绑约 6 个 PR**——一个坏改动能拖住后面五个。
  → **放行单元必须单一，禁止打包放行。**
- 反直觉一条：AI 辅助的 PR 打破 main 的频率约为非 AI 的一半（**1.9% vs 4.4%**），
  控制 PR 大小与仓库后仍成立。

自动检查本身的误报实测：Tricorder 约 93,000 findings/天，评审者点 PLEASE FIX 716 次、
NOT USEFUL 48 次，**not-useful 率约 6%**，落在 CACM 给的 10% 上限内。

### 8.7 十条合取条件（能不能放 + 放了靠什么兜）

前六条是「能不能放」，后四条是「放了之后靠什么兜住」。任一不满足就该退回人工——
**不是加权打分，是合取。**

| # | 条件 | 判定问题 | 依据 |
|---|---|---|---|
| 1 | **判定可复现** | 同一份产物重跑判定函数，结论是否唯一且相同？不依赖「谁在看」？ | required checks |
| 2 | **判据相对基线** | 放行前是否已记录 baseline？判定是「无新增失败」而不是「零失败」？ | zero-bugs 的 no-new-errors；codsh 的 `## Baseline` |
| 3 | **检查已终结** | 所有被判为门禁的检查是否**跑完且绿**？「没红」不算。 | zero-bugs 的 #2899 |
| 4 | **后果可逆且成本低于人审** | 放行错了，撤销要几分钟？撤销成本是否明显低于等人审？ | cdd 的可逆性规则（必须落成**一个**数字） |
| 5 | **产物已落盘、可事后读** | 被放行的 spec/tickets/计划是否写进了磁盘，而不是只存在于对话里？ | codsh 把 `## Plan` 与 tickets 写进 spec 与 `.scratch/` |
| 6 | **放行面是白名单** | 是否只有「产物已成型、只剩点头」的那几道门自动？产生信息的那道门是否强制人工？ | `autoConfirmShipGates` 的 `every` 判断 |
| 7 | **有硬停机出口** | 封存后出现矛盾时，系统是**停机**还是继续推进？停机点是否在每个阶段边界都检查？ | codsh `## Blocker` + `stopIfBlocked()` |
| 8 | **对齐对象被冻结** | 后续阶段读的是**确认时刻的快照**，还是重读可能被改过的活文件？ | `sealedTrack` 的「not a live reread」 |
| 9 | **放行者身份可绑定、审计可查** | 谁写的绿灯？能否绑定到特定来源（App/token/runner）？放行记录是否机器可查、人可读？ | required check 的来源绑定；Automattic 的审计评论；codsh 的 Status 写入 |
| 10 | **误放行率可测量** | 有没有一个「放行后被推翻」的计数？阈值是否随并发度调整？ | Mergify 的团队规模曲线 |

**两条必须分开看的维度**（合在一起会做出错误设计）：

- **「是否自动判定」与「是否自动合并」是两件事。** Automattic 的 `human-only` 模式证明：
  同一套 gate 可以全自动跑、但合并永远留给人。
  Flowgate 的「2 次人工介入」应该定义在**出口**这一侧，而不是判定侧。
- **「是否自动」由可逆性决定；「自动后要不要再检查」由并发度/爆炸半径决定。**
  cdd 只回答了前者，Mergify 的数据补上了后者。

### 8.8 失败模式清单（照这些反着设计）

1. **分组掩盖**：把一个 major bump 混进十几个 patch 里，CI 红灯被误判为 flaky。→ 放行单元必须单一。
2. **绿灯但 CI 不覆盖**：CI 全绿，运行时行为变了。→ 判据要覆盖「CI 不测的东西」，否则绿色只是「没测到」。
3. **未跑完的检查**：非 required 的检查在合并时还没开始跑。
4. **绝对零基线**：拿「零错误」去要求一个本来就有存量错误的仓库，自动放行永远不触发，人就会绕过门禁。
5. **封存后重读活文件**：确认时刻的对齐对象被后续编辑悄悄改写，等于没有封存。
6. **无停机出口的自动推进**：矛盾出现后系统继续自动跑，错误被放大。
7. **把「模型说通过了」当成「通过了」**：判定必须由 runner 写，不能由产出方自评。
8. **审批疲劳**：cdd 指出审到第 15 个改动就开始盖章——
   **门禁数量本身就是误放行的来源**，这是「一次对齐 + 一个出口」的最强论据。

### 8.9 证据强度

codsh 部分来自源码与 commit diff（最强）；GitHub / Renovate / pre-commit 来自官方文档（强）；
cdd 是一篇主张性文章，机制可抄但数字（5 分钟 / 30 秒）自相矛盾且无实测数据（中等）；
Mergify 是厂商发布的聚合报告，方法公开、样本大，但只覆盖其客户群（中强）；
Tricorder 的 6% 来自二手引用（中等）。

## 9. 哈希粒度：为什么是每字段一个，以及它怎么支撑自动放行

### 9.1 整份 scope 一个哈希的三个具体毛病

现有实现已经有指纹，但它是**整份**的：`lib/scope.js:318` 的 `frozenTermsOf(frozen)`
剥掉 `frozen_at` 与 `scope_risks.at` 后，把剩下的全部条款交给 `lib/provenance.js` 的 stable 序列化，
存进 `flow.scope.data`（`lib/decisions.js:1573-1578`）。这保证「批准的东西没被改」，
但粒度带来的后果与本文 §6 的数据直接冲突：

1. **改一处要重批全部。** 用户只想给某条 AC 补一个验证命令，也要把六个条款一起重新过目。
   这正是 §6 里「50 次提示后人的拦截率从 17% 掉到 5%」的成因——不是人懒，是重批的成本与改动量脱钩。
2. **失效信号没有分辨率。** 现在只能回答「scope 变了」，回答不了「哪一条变了」。
   而 §8.2 的 GitHub auto-merge 恰恰证明：**放行授权必须绑定到某一版具体产物**，
   否则「授权失效」只能整份作废。
3. **自动放行没法做条件判断。** 若放行的前提是「在声明的边界内」（§7.9 判据 1），
   就必须能逐条回答「这个动作撞的是哪条边界、那条边界现在还是不是用户批准的那一版」。

### 9.2 字段划分：条款与元数据分开

按 `lib/decisions.js:1540-1556` 落盘的实际结构，把字段分成两类：

| 字段（落盘路径） | 类别 | 参与哈希 | 理由 |
|---|---|---|---|
| `version` | 元数据 | 否 | 格式版本，改动不改变用户意图 |
| `frozen_at` | 元数据 | 否 | 冻结时刻，已在 `frozenTermsOf` 里剥掉 |
| `scope_frozen_without_doc_approval` | 元数据 | 否 | 记录「跳过了 S1 对齐确认」这一事实，不是条款 |
| `in_scope.files_expected_to_change` | **条款** | 是 | 越界判定的唯一依据 |
| `in_scope.commands` | **条款** | 是 | 命令级授权的唯一依据 |
| `in_scope.capabilities` | **条款** | 是 | 能力声明（网络、写数据目录等） |
| `in_scope.shared_contracts` | **条款** | 是 | 评审范围判断依据（`lib/index.js:1212` 消费它） |
| `out_of_scope_explicitly` | **条款** | 是 | 显式否定边界 |
| `acceptance_criteria` | **条款** | 是 | 出口验收的唯一依据 |
| `scope_risks.risks` | **条款** | 是 | 用户明确接受的缺口清单 |
| `scope_risks.accepted` / `.note` / `.at` | 元数据 | 否 | 接受动作的痕迹，不是被接受的内容 |

六个条款字段，各一个哈希。

### 9.3 算法与存储形态

```
fieldHashesOf(frozen) -> {
  'in_scope.files_expected_to_change': 'sha256:9f2c…',
  'in_scope.commands':                 'sha256:41ab…',
  'in_scope.capabilities':             'sha256:7d05…',
  'in_scope.shared_contracts':         'sha256:ee31…',
  'out_of_scope_explicitly':           'sha256:0c7a…',
  'acceptance_criteria':               'sha256:b8d4…',
  'scope_risks.risks':                 'sha256:…',   // 仅当存在
}
```

- **算法**：`sha256` over 该字段值的规范化 JSON。数组**保持原顺序**，不排序——
  命令清单的顺序有意义（先 build 后 test），文件清单的顺序是用户过目时的顺序。
  规范化只做三件事：统一 `\n`、去掉对象键末尾空白、数字统一成十进制字符串。
- **落盘两处**：`scope.json` 里加 `hashes` 段（给人看的凭据，人能对照着看哪一条是什么时候批的）；
  `flow.scope.hashes` 进状态快照（给程序读）。二者由同一次 `writeJsonAtomic` 写入，
  沿用 `lib/decisions.js:1559-1570` 现有的失败回滚逻辑。
- **不加时间戳进哈希输入**：否则每次冻结哈希都会变，失去比对意义。这点 `frozenTermsOf` 已经做对了，
  每字段哈希沿用同一规则。

### 9.4 失效判定的核心规则：单向棘轮

这是整套设计里最关键的一条，也是「多写代码换用户省时间」真正落地的地方：

| 字段的变更方向 | 是否自动生效 | 为什么 |
|---|---|---|
| **收窄**（删文件、删命令、加 out_of_scope、删 AC） | **自动生效，不需重批** | 更严的方向不会扩大授权，用户不需要为「变安全」付批准成本 |
| **放宽**（加文件、加命令、加 capability、删 out_of_scope、改 AC） | **必须重批该字段** | 扩大授权必须先问 |
| **等价改写**（顺序调整、去重） | 视为变更，需重批 | 不做语义等价判定——判定本身会成为绕过面（§7.8 Cursor denylist 的教训） |

于是批准的对象从「整份 scope」变成「`(flowId, 字段名, 字段哈希)` 三元组」。
这与 §8.2 GitHub auto-merge 的「无写权限者推送新提交即授权失效」是同一模型，
也与 §8.1 codsh 的「封存是进程内快照、不是重读磁盘」同源——只不过 Flowgate 要把快照落盘成哈希，
因为 Flowgate 的封存要跨会话存活。

### 9.5 自动放行怎么用这些哈希

自动放行的判定链变成三段，每段都能独立回答「凭什么」：

1. **动作归属**：这个动作撞的是哪个字段？（写文件 → `files_expected_to_change`；
   跑命令 → `commands`；发网络请求 → `capabilities`）
2. **边界有效性**：该字段当前哈希是否等于用户批准时的哈希？不等 → 不是自动放行，是「边界已变，需要重批」。
3. **动作在边界内**：撞的文件/命令是否在该字段声明的集合内？不在 → 拒绝并记录
   （沿用 `lib/guard.js:327` 的 `scopeCommandMatches` 与 `:351` 的 `auditShell`）。

三段全过才自动放行；任一段不过就**拒绝并落一条审计**，不是挂起等待（§7.9 补充约束：fail-closed）。
实现落点：`lib/guard.js:292` 现在只查 `if (!flow.scope?.frozen)`，在它之后加字段级校验；
`lib/decisions.js:1536-1557` 冻结时算出哈希一并写入。

### 9.6 它解决了 §7.1 那条最阴的教训

[CC] 官方承认：对话里说过的「先别 push，等我 review」这类一次性边界，分类器会遵守，
但**上下文压缩把那条消息丢掉之后，边界就静默失效了**，官方建议改写成 ask/deny 规则。

Flowgate 的「一次对齐」产物如果只活在对话里，会以完全相同的方式失效。
每字段哈希把它变成落盘对象：压缩之后仍能从 `scope.json` 读回「用户当时批准的文件清单、命令清单、AC」，
且能验证它有没有被改过。**这是「对齐」这件事能被机器执行的唯一前提。**

### 9.7 它没解决什么（必须承认的边界）

- **哈希只保证「你批准的东西没被改」，不保证「你批准的东西是对的」。**
  §6 的数据说人会批准 97% 的提示，且 50 次后只拦 5%——哈希提高了批准的**确定性**，
  没有提高批准的**质量**。质量只能靠对齐时问对问题（§7.9 判据 2 的反面）。
- **字段间的一致性不再由哈希保证。** 例如用户改了 `acceptance_criteria` 却没改 `commands`，
  两条哈希各自有效，但「这条 AC 由哪条命令证明」的引用关系可能已经断了。
  对策：冻结时跑一次交叉校验（沿用 `lib/decisions.js:1518-1521` 现有的 readiness 体检），
  **只在冻结时跑，不在每次读时跑**——否则又把成本加回热路径。
- **哈希不能防「一开始就批错了」。** 如果用户在冻结时就把一个危险命令批进了 `commands`，
  每字段哈希会忠实地保护这个错误决定。所以 §4 的必停集不能省：
  必停集是「批之前该不该拦」，哈希是「批之后有没有被改」，两者解决的是不同问题。

## 10. 对 Flowgate 的具体建议

1. **两次人工介入的位置应该按必停集选，而不是按流程阶段选。**
   流程阶段（需求/开发/评审/测试）是**人类的工作节奏**，不是风险边界。
   真正必须停的只有两处：
   (a) 对齐时确定 **bound 与 scope**（哪些路径、多少钱、多少次、哪个环境）；
   (b) 出口时对**必停集 1–4 类的具体动作**做一次批准。
   中间的过程门禁全部转成「记录 + 自动按推荐放行」是安全的，
   **前提是放行依据从「计划文本」换成「预执行观察到的效果」**。

2. **自动放行的前提是可回滚，不是判得准。** SABER 上最好的方案仍漏 6.7%。
   所以 runner 自动放行时必须同时具备快照 + 回滚 + 返回可行动的理由。
   Railway 在 PocketOS 之后把 48 小时软删除从 dashboard 扩到 API 并给备份加延迟删除，
   就是「把不可逆变成可逆」这条路的样板。

3. **不要用「批准次数」衡量门禁质量。** 97% 批准率、50 次后 5% 拦截率、62% 绕过率说明：
   高频门禁的边际控制力趋近于零，且会训练用户点「允许」。
   衡量指标应换成：必停集动作的拦截覆盖率、误拦率（用 safe twin 构造性测量）、
   以及「被拦后 agent 是否换路径而非重试」。

4. **批准回执要绑定到规范动作对象**，而不是命令字符串或门禁 ID。

5. **把「重复批准」当信号而非偏好**：同一类动作被反复批准，
   应该触发「提升到 C2 并写死 bound」，而不是继续逐次询问。

6. **每字段哈希先做「能算出、能比对」，再做「能自动生效」。** 分两步落地：
   第一步只在冻结时算出六个字段哈希并落盘（`scope.json` 的 `hashes` 段 + `flow.scope.hashes`），
   读取时只做**比对与报告**（「`acceptance_criteria` 已变，需重批」），不改任何放行行为——
   这一步没有行为风险，可以先上。
   第二步才把单向棘轮接进 `lib/guard.js:292` 之后的校验里。
   顺序反了会同时改「判定」和「判定依据」，出问题分不清是哪一半。

7. **单向棘轮的「收窄」判定必须白名单式实现，不要做通用集合比较。**
   安全的方向只有四种：删除元素、新增 `out_of_scope_explicitly` 条目、
   删除 `capability`、删除 `acceptance_criteria` 条目。其余一切变更（含顺序调整、去重、等价改写）
   一律按「放宽」处理，走重批。
   这条与 §7.9 判据 3 同一个道理：**判定逻辑越聪明，绕过面越大**；
   `lib/scope.js:318` 现有的 `frozenTermsOf` 已经在用「剥掉元数据、其余全进指纹」这种笨办法，
   每字段哈希应当保持同样笨。

## 11. 边界与不确定处

- **Caper 的绝对数字不宜外推**：682 个 shell-only 任务、单一 agent 模型（GLM-5.3-Flash）、
  工作区为容器快照。真实仓库的预执行开销、快照成本、非 shell 工具（MCP、API 调用）都不在其覆盖内。
- **HF 页面上有公开质疑**：有人指出 §5.1 写 682 个任务，但 Table 10 的分类率合计只对得上 580
  （文件系统破坏 47/84）。引用 6.7% 时建议标注「存在分母争议」。
- **事故多为当事人自述**：PocketOS 与 Gemini 两例的一手来源都是创始人的社交媒体/Reddit 帖，
  媒体已注明「应存疑」；Kiro 一例中 Amazon 曾公开反驳 FT 的部分说法。
  把它们当「机制证据」比当「数字证据」更稳妥。
- **没有找到的**：一篇把「哪些动作自动化收益 > 风险」做成成本收益模型的论文。
  现有量化都是**误拦率 vs 漏放率**，不含人工审批的时间成本——
  这恰恰是 Flowgate 可以自己补的数据（记录每次门禁的停留时长与最终决定，
  用「自动推荐 vs 人工改判」的一致率作为收益代理）。
