# Changelog

0.3.0 之前的记录（0.1.x / 0.2.x）已归档到 [CHANGELOG-legacy.md](<CHANGELOG-legacy.md>)。

## 0.3.131

- 修复 FG-23，新增 G85。S4 人工核验由用户在结项区逐项确认，确认绑定当前测试报告和代码快照。未签认项不能计为通过，自动模式也不能据此结为全部通过。跳过测试独立记录。`unit` / `integration` 与 `visual` 沿用原证据口径。待实机复测。见 [FG-23](<reports/flowgate-实机复测施工单-2026-12-11.html#FG-23>) 和 [G85](<docs/invariants.md#g85>)。

## 0.3.130

- 修复 FG-03 复测派生的 [FG-22](<reports/flowgate-实机复测施工单-2026-12-11.html#FG-22>)，新增 [G84](<docs/invariants.md#L103>)。待补命令在手动与自动模式均保持拒绝并列为待决，单有待补命令不阻塞推进。待补文件仅在 S2 阻塞门禁，状态首屏优先显示实际阻塞及下一步。`flowgate_status` 新增 `declinedCommands`，并提示潜在关联的验收项，实际证据状态仍由验收账本判定。待实机复测。

## 0.3.129

- 修复 FG-21，新增不变量 G83。S1 使用 `sameScopeTarget` 双向匹配 `verification.files` 与 `files_expected_to_change`。越界声明列入 `scopeRisks`，手动和自动模式均退回有风险的交件。修正后按各自模式推进。`verification.files` 可省略或留空。实机复测待完成。

## 0.3.128

- 修复 FG-20，新增不变量 G82。S3 评审通过至少需要一份包含一个本轮已启用角度的报告，部分角度的报告仍按原有证据规则校验。空报告不能通过评审。用户明确跳过时，保留跳过决定和审计记录。实机复测待完成。

## 0.3.127

- 修复 FG-19，新增不变量 G81。`unit` / `integration` 要记为 `pass`，须在最近 500 条事件中找到同命令、同执行目录的最近一次真实执行，且该次执行退出码为 0、无失败断言。无记录、最近一次失败、退出码为 0 但有失败断言均不能通过，静默成功可用。缺记录时可重跑。`manual` / `visual` / `excluded` 仍按各自规则核验。实机复测待完成。

## 0.3.126

- 修复本轮 FG-18，新增不变量 G80。脚本通配只覆盖单个符合保守规则的字面脚本名，允许在 `--` 后传递脚本参数，并拒绝带包管理器选项的调用。其他超宽通配在运行期失效，包括已冻结的旧条目。实机复测待完成。

## 0.3.125

- 修复 FG-17。有冷恢复诊断时，`flowgate_status` 允许 `health.loadProblems` 的数组项携带扩展诊断字段。`file`、`reason` 和 `message` 仍是必填字符串，已声明的扩展字段仍按类型校验。补充六种线上诊断形态的回执校验和本地安装副本漂移检查。实机复测待完成。

## 0.3.124

- 修复 FG-16（P1 建议）。S1 命令体检和命令补录共用执行侧的切分器，逐段校验命令授权，硬拒任一段的超宽授权。输出收尾和合法目录后缀不改变判定，有界通配仍可使用。已冻结的旧命令范围仅在状态回执中标注。实机复测待完成。

## 0.3.123

- 修复本轮 FG-15。明确旧代快照的活跃标记不再阻挡目录重叠的启动，未来代与不可辨认的活跃记录仍阻挡。当前代终态与明确旧代记录可在同目录预览并确认清理。未来代与不可辨认记录在任何生命周期均保留，内存中的实际活流程始终受保护。
- 流程快照仍为第 4 代，结项证据仍使用第 7 版格式。实机复测待完成。

## 0.3.122

- 修复 FG-14。S1 文件清单、文件补录与 S2 写入统一核验真实位置。S1 和补录只批准精确的真实相对路径。S2 通过根内目录别名请求写入时，解析结果须精确命中获批文件。拒绝叶子符号链接，以及位置不可核验、越界或落入插件数据目录的目标。
- 流程快照代数从 3 升至 4，旧代快照拒载，无迁移。结项证据仍使用第 7 版格式。实机复测待完成。

## 0.3.121

- 修复本轮 FG-13（P2）。更正解释器内联执行被拒后的指引。内联命令仍永久拒绝，不能录入或补录。需要运行验证时优先使用已有、经审查的仓库测试脚本。确需新增或修改脚本时，先在 S1 声明文件和命令，经批准后在 S2 用文件工具编辑，在 S2 或 S4 运行获批命令。读源码和纯语法检查只提供静态核对结果。`--output` 仍改用文件工具。实机复测待完成。

## 0.3.120

- 修复本轮 FG-12。S3 带风险继续和跳过评审时，在同一事务中保存门禁决定、越过的评审事实及审计。S4 回执和结项证据分别记录验收结果及评审越过，当前记录失效后仍可查历史审计。
- 结项证据格式 6 → 7，流程快照代数 2 → 3。旧数据保留物理记录，读取按版本准入拒绝，无迁移。实机复测待完成。

## 0.3.119

- 修复本轮 FG-11。只读豁免仅适用于已登记且经用户确认的刷新工具。历史豁免名单撤销，面板和审计记录均可核对。实机复测待完成。

## 0.3.118

- 修复本轮 FG-09。流程内 `run_code` 支持用分号串联静态只读转发，用 `const` 接住结果并返回单个绑定或绑定数组。静态对象键可省略引号，数组和对象允许尾逗号。组合中的变更一律拒绝，主代理的单条变更仍走现有门禁。S3 只读转发的读取覆盖待实机复测。

## 0.3.117

- 修复本轮 FG-08。状态回执结论先行：版本行之后固定四行回答「阶段 / 在等 / 下一步 / 待决」，需求原文折叠进 `brief` 子对象，运行诊断归入 `health` 分组且只在异常时占一行。

## 0.3.116

- 修复本轮 FG-10。工作台、批准回执、状态和结项证据共用 S1 对齐记录，展示 Agent 提出的假设、必答面追问覆盖和实际批准来源。

## 0.3.115

- 修复本轮 FG-07。越界写入的拒绝回执附带真实待补文件选择值，文件补录工具为错误参数提供调用示例和当前可选项。

## 0.3.114

- 修复本轮 FG-06。状态回执提供完整候选命令表，待冻结范围标出本轮新建的脚本，S1 退回未关联验收标准的证据命令。

## 0.3.113

- 修复本轮 FG-05。状态回执展示结项结果，依赖当前流程结项的验收项在需求分析阶段提示，并在验收账本中记为未覆盖。

## 0.3.112

- 修复本轮 FG-03。自动门禁按各阶段判据推进，待补命令保持拒绝。工作台与状态回执共用待补清单，结项证据记录命令的处置结果。 首屏及手动模式的复测残留见 [FG-22](<reports/flowgate-实机复测施工单-2026-12-11.html#FG-22>)。

## 0.3.111

- 修复本轮 FG-04。S3 会拦下当前报告中证据未核实的轻微缺陷。补齐证据可按正常门禁继续，用户也可在工作台带风险签收，结项证据保留未核实与签收记录。

## 0.3.110

- 修复本轮 FG-02。S4 按测试计划保留应验要点，空交件和错位要点在归档前退回，漏交项按未覆盖处理。测试回执、状态和新版结项证据记录相同的要点交件统计。

## 0.3.109

- 收口本轮 FG-01。评审页统一使用评审建议清单，结项证据必须包含该清单，即使没有建议也要记录空清单。

## 0.3.108

- 修复本轮 FG-01。评审和测试阶段的拒写提示指向当前返工入口。测试无缺口但仍有已核实的范围内代码缺陷时，可退回开发处理。退回时保留评审建议，结项证据列出未处置项。

## 0.3.107

- 修复 FG-18。S1 因 open_questions 退回时，「还有 N 项用户先不定」被组装层和明细消息各拼一次；数量改由交件层按真实条数只报一次，退回明细逐条只讲问题本身，状态侧的退回标题与明细同步一致。

## 0.3.106

- 修复 FG-17。S3/S4 交件被自动门禁拦下时，回执里的 nextSteps 因输出 schema 未声明而被宿主整份拒掉；七个工具的 halt 字段改由同一份 schema 片段产出，并新增回执与声明对账的回归套件 fg-e08。

## 0.3.105

- 修复 FG-15。S1 在工具说明和状态摘要中给出三份追问清单的统一格式，交件校验定位格式错误的条目。

## 0.3.104

- 修复 FG-11。建目录、复制和删除等纯前置命令随清单审批。S1 指认与 S4 证据核对共用前置命令判定。

## 0.3.103

- 修复 FG-10。S3 在交件回执中单独列出缺少读取记录的评审目标，部分读取可按原有门禁条件放行。

## 0.3.102

- 修复 FG-14。S4 在一次报错中列出多条结果字段错误，逐条定位测试方向和要点，超限时注明剩余数量。
- 修复 FG-16。S1 显示完整的候选命令和出处，过长或多行的脚本原文明确省略。

## 0.3.101

- 修复 FG-12。命令「不补」回执说明授权与证据核对的实际结果，验收账本依据提交的证据判定。
- 修复 FG-13。S1 字段说明指向草稿的文件归属提示，并说明 `scopeRisks` 的用途。

## 0.3.100

- 修复 FG-09。流程结束后，通知与工作台将退回修复项归入历史，保留原始记录和验收状态。
- 回归覆盖工作台放弃流程后的通知，以及已结束流程的历史卡片。

## 0.3.99

- 修复 FG-04。Agent 可申请补录或放弃待补文件。自动批准和用户批准共用 S2 补录逻辑，手动等待期间可继续已授权的开发。
- 修复 FG-06。S1 将六项必答面显示为追问覆盖记录，说明缺少记录本身不阻塞交件。
- 修复 FG-08。纯人工核验可通过 S1，S4 保留验收证据核对并标明人工核验来源。

## 0.3.98

- 修复 FG-03。S2 将开工前已有的未跟踪文件单列，回执和工作台分别显示未采到改动、采集时不存在和状态待确认的清单项。
- 回归覆盖前存文件、新增文件、清单缺项与自动门禁对账。

## 0.3.97

- 修复 FG-05。S1 交件退回时一次列出命中的硬缺口与风险，返回结构化回执。每次被拦记一笔，原因数与回执对齐，省略空括号。
- 修复 FG-07。S1 可声明拟新增的 Node 验证脚本，S2 和 S4 依冻结命令执行。直接执行和测试运行器分别授权。
- 回归覆盖复合缺口、被拦账以及 Node 验证命令的声明与授权边界。

## 0.3.96

- 修复 FG-02。自动模式的补录回执提示先把命令挂到验收标准，再通过 `flowgate_wait` 获取 S1 当场判定结果。
- 回归覆盖补录退回、部分认领、自动门禁拦截和通过，以及人工门禁等待。

## 0.3.95

- 修复 FG-01。S4 交件被拦时，工具回执会带回报告凭据、退回原因和证据定位。共享验收诊断在输出时省略值为 `undefined` 的可选字段。
- 回归覆盖 S4 错误引用、相同报告重提和 S3 拒收回执，核对完整回执能否无损经过 JSON 往返。

## 0.3.94

- 改：**7 条工单逐条实机复测，把复测里撞出来的四处「事实有、话没说对」补齐（FG-E02 / FG-E03 / FG-E04 / FG-E06）**。四处的共同点：判定早就有了，Agent 与用户手上那一句没跟上。
  - FG-E02（措辞把「没填」和「填了不合格」混成一件事）：`evidence` 写成整行源码时，退回回执念「缺少字段：evidence」——Agent 照着补「字段」补不出来，因为它其实填了。`checkFinding`（lib/findings.js:73）新增 `invalid` 清单，把「不是文件里真实出现的标识符」单独标出来；回执改念「evidence 不合格（不是文件里真实出现的标识符：整行源码、一句话描述、超长串都不算）」（lib/flow.js:963 的 `missingFieldParts` / `missingFieldText` / `findingFieldLine` 三个 helper 统一措辞）。`missing` 里的字段名仍是 `evidence`——改的是怎么说，不是判什么。
  - FG-E03（结项一句话盖住四种结束方式）：带缺口结束、用户跳过验收、门禁超时、主动放弃以前都念「流程已结束（全部验收通过）」。状态行（lib/index.js:2213）改为按 `closure.kind` 分开念：放弃 → 「流程已放弃」、超时 → 「已超时」、跳过与带缺口 → 用 `closureSentence` 的原文（「用户跳过验收门禁」/ 缺口说明），只有真的全通过才是「全部验收通过」；门禁模式行（lib/index.js:2229）结项后补「（流程已结束，不再有门禁）」；删掉一条重复的状态行。
  - FG-E04（测试计划里看不出要点从哪来）：`flowgate_status` 的 `testPlan` 每个方向多一个 `source`（`scope` = 由本次验收标准派生，缺省 = 内置或自定义），摘要里派生方向单独成段并写明「编号就是 scope 里的验收标准 id」（lib/index.js:2340 / 2350）。内置方向全部关掉时，读的人也能看出这些要点是从哪来的、该按哪套编号核对。
  - FG-E06（动作只在散文里，回执里没有）：0.3.91 只给 `flowgate_wait` 通道补了 `nextSteps`，`flowgate_doc` / `flowgate_gate` 交件被拦时 schema 里声明了字段、返回体里没填——Agent 仍然得从 message 里拆句子找动作。交件入口（lib/decisions.js:825）补 `nextSteps: auto.nextSteps`；`flowgate_status` 输出新增 `autoBlocked`（`stage` / `round` / `items` / `nextSteps`，可选字段，不进 required），摘要念成「- 原因 → 动作」，与工作台显示同一份事实。
- 测试：`test/fg-e02-review-feedback.test.mjs` 新增一例「evidence 写了但不是标识符：回执说『不合格』而不是『缺 evidence』」（断言 `missing` 仍是 `['evidence']`、`invalid[0].field === 'evidence'`、两条回执文案都带「不合格」且不再出现「缺少字段：evidence」）；`test/fg-e07-blocks.test.mjs` 的自动拦截用例补 FG-E06 契约回归（交件回执 `nextSteps` 与 `blockers` 同长、每项非空、`status.autoBlocked.nextSteps` 与 `items` 同长、摘要含「→」）；`test/host.test.mjs` 的 G38 可选键集合两处放行 `autoBlocked`，「缺字段逐条丢弃」用例改为允许 `invalid` 键并断言那条 why 文案。
- 验证：`npm test` 全量 66 套 PASS（host 558 项）；`npm run check` 通过（41 模块 / 66 suites / 70 npm scripts / 979 calls in 63 files）；`node scripts/stamp-revisions.mjs` 重写模块指纹；契约基线更新（`flowgate_status` 输出多 `autoBlocked`、`testPlan` 多 `source`）。

## 0.3.93

- 改：**「当前会话还没有流程」时 `flowgate_status` 不再整条报错（0.3.92 的实机回归）**。
  - 现象（实机复测第一句就撞上）：调 `flowgate_status` 直接失败，宿主原文 `tool "flowgate_status" returned invalid output: missing required property "value.blocks"`——工具确实返回了，但返回体缺 `blocks`，被 output.schema 判成非法输出，Agent 连「有没有流程」都问不到。
  - 根因：0.3.92 把 `blocks` 列进 `flowgate_status` 输出 schema 的 required，有流程分支（`viewOf` / status 返回体）都投影了 `blocksView(flow.blocks)`，**只有 `if (!flow)` 的无流程分支漏了这一块**。而「刚接手任务、还没启动流程」正是最常见的一次调用。
  - 修法：`lib/index.js` 的 import 补 `emptyBlocks`，无流程分支在 `rollbacks: emptyRollbacks()` 之后给 `blocks: emptyBlocks()`——与 `rollbacks` 同一个空账口径，界面 0 次不占版面。
- 测试：`test/host.test.mjs` 在「mock 宿主拒收 last 为 null」之前新增一项——无流程时 `status0.blocks` 深等于 `{ total: 0, byStage: {}, byKind: {}, byDecision: {}, last: {}, log: [] }`，并把它再走一遍 `assertToolOutput` 的真实 schema 校验。只断言字段存在不够：这次就是「字段在 schema 里、返回里没有」才漏过去的，必须让 mock 宿主按同一份 schema 判一次。
- 验证：`npm test` 全量 66 套 PASS（host 558 项）；`npm run check` 通过；`node scripts/stamp-revisions.mjs` 重写 1 模块指纹。

## 0.3.92

- 改：**交件被拦单独记一本账并落库：结项后不再只写「已退回 0 次」而看不出这条路被打回过几次（FG-E07）**。
  - `lib/blocks.js`（新增）：纯账本模块，只有 `revisions.js` 一个依赖。一次「被打回来」记四个字段——`stage`（S1–S4）、`kind`（align / dev-summary / review / test，与 `lib/artifact.js` 同一口径）、`decision`（needs-revision / halt）、`reasons`（条数 + 第一条截 200 字）；账本记 `{ total, byStage, byKind, byDecision, last, log }`，明细只留最近 20 条，全量在库里。`repairBlocks` 把坏快照归一（认不出的条目剔除，total 取「声明值 / 最大编号 / 分档合计」三下界最大，避免念出「被拦 20 次（评审 50）」这种自相矛盾）。
  - 为什么不塞进 `rollbacks`：退回是「换了阶段」，被拦是「没换阶段、原地补齐再交」。合成一个数之后「退回占比」与「同一批卡住改道 S1」都会跟着算错，界面也会把「评审没过」与「报告没交成」念成同一件事。`rollbacks` 的计数口径一个字节都没动。
  - 三个记账入口覆盖所有被拦：`lib/decisions.js` 的 `revisionResult`（S2–S4 交件被拦的唯一出口）、`autoDecide`（自动模式 halt，同轮同关重判不重复记）、`lib/index.js` 的 `noteDocBlocked`（S1 对齐确认被拦）。交件成功不清账——「被拦过几次」是流程级事实，与当前那一轮的 `reviewDefects` / `docBlocked` 便签各管各的。
  - 落库：`lib/sqlite-store.js` 新增 `blocks` 表（`flow_id + block_id` 唯一索引、`cwd_key` 与 `flow_id` 各一条），`saveFlow` 在同一条 `BEGIN IMMEDIATE` 里按 `flow.blocks.log` 投影（`INSERT OR IGNORE` 幂等），`deleteFlowRecords` 与 `audit` / `ward_history` 同一条回收路径一起删。**不迁移旧数据**：`flows` 表结构不动，只 `CREATE TABLE IF NOT EXISTS`；老流程读出来是空账，界面 0 次不占版面，也不按历史流水回溯补算（与 `lib/sqlite-store.js:131`「一次定全，不做迁移」、`lib/events.js:17`「本项目不考虑旧数据」同立场）。
  - 三处界面 + 一处名单：流程工具栏 `已退回 N 次` 旁多一个 `交件被拦 M 次`；退回累计说明后接「交件被拦 2 次（评审报告 2 次）。最近一次（BL-2）：S3 的评审报告，要求补证据后重提，3 条原因。第一条：…」（一次没退过却被打回过时也会单独显示，不再直接返回 null）；`flowgate_status` 摘要与结项记录多一句「本流程交件被拦 N 次」；工作台流程名单每条后多「· 被拦 M 次」（`readStoredSummaries` 顺手 `json_extract`，不读整份 body）。
  - `flowgate_status` 输出新增 `blocks`（`additionalProperties:false`，required 里同步加上），工作台视图与 hub 名单摘要各自投影一份。
- 测试：新增 `test/fg-e07-blocks.test.mjs` 7 项（编号递增与三档分账、只留 20 条明细且 total 继续涨、坏快照归一并取三下界最大、摘要行按产物分档、S1 硬阻塞记一笔且落库一行且重复保存不长第二行、自动模式 S2 halt 记一笔且同轮重判不重复且交件成功不清账、删流程时被拦账一起删）；套件 `fg-e07` 接入 run-tests 清单与 `test:fg-e07` 单跑入口；`test/test-runner.test.mjs` 套数基数 64 → 65；契约基线更新（`flowgate_status` 输出多 `blocks`）。
- 其他：`lib/blocks.js` 登记进 `HOST_MODULES` 与分层白名单（纯账本，只许依赖 `revisions`）——不登记会让 runtime 冷加载直接失败，也会被 `verify-layers` 判成 unlisted。
- 验证：`npm test` 全量 66 套 PASS；`npm run check` 通过（41 模块 / 66 suites / 70 npm scripts / 分层 41 模块 188 条依赖）；`node scripts/stamp-revisions.mjs` 重写 5 模块指纹。

## 0.3.91

- 改：**自动通过被拦下时不再只说「为什么没放行」，每条阻塞项都给出「接下来做什么」（FG-E06）**。
  - `lib/flow.js`：`gateBlockers` 拆成 `gateBlockerPlan(flow, stage)`——返回 `{ items, steps }`，两个数组同序同长；`gateBlockers` 保留旧签名只取 items，旧的调用方不受影响。判据缺口与阶段阻塞项各自带动作：S1 没交对齐确认 → 点名 `flowgate_doc`；S1 scope 缺口 → 补进草稿再交件；S2 采集失败 → 先确认 git 或切「每步确认」；S2 清单外改动 → 撤回或回 S1 重写 scope（不承诺不存在的补文件入口）；S3 有文件没读完 → 读完再交评审；S4 命令没被观测到 → 走插件 shell 真跑一遍或切手动；S3/S4 校验不过 → 改完重新交对应工具。
  - 待补命令单独成条：文案给出可直接照抄的 `flowgate_commands({ action: "decline" / "supplement", commands: [...] })`，命令原文进调用参数，Agent 不必再去找 selectionKey；S1 时它排在最后并说明「上一轮遗留，可以先不管」，其余阶段排在前面（跨阶段残留，任何出口都要问一次）。
  - `lib/decisions.js` 的 `gateAutoBlockedPayload`：回执新增 `nextSteps`（与 `blockers` 同序同长，缺位补空串，不让第 3 条的动作错位贴到第 2 条上），note 逐条念「（n）阻塞项 → 动作」；`autoDecide` 把 `plan.steps` 同时写进 `flow.gateBlockers.nextSteps`，`gateDiagnosticOf` 原样透传，工作台视图自然带上。
  - `lib/index.js`：`flowgate_doc` / `flowgate_gate` / `flowgate_wait` 的输出 schema 加 `nextSteps`（`additionalProperties:false`，不加会被宿主判成非法输出），halt 回执把它透传出去。
  - `lib/client.js`：自动拦截说明里每条阻塞项下面加「可以这样处理：…」，用户不必再凭一句话猜 Agent 该改什么。
- 测试：新增 `test/fg-e06-gate-next-step.test.mjs` 7 项（S2 待补命令的下一步含可直接照抄的调用、S1 没交件点名 flowgate_doc、S1 待补命令排最后、无待补命令时不再出现 flowgate_commands、S3/S4 拦下时点名对应工具、gateBlockers 旧形状不变、回执 nextSteps 同长且 note 逐条带动作）；套件 `fg-e06` 接入 run-tests 清单与 `test:fg-e06` 单跑入口；`test/test-runner.test.mjs` 套数基数 63 → 64；契约基线更新（三个工具输出多 `nextSteps`）。
- 验证：`npm test` 全量 65 套 PASS；`npm run check` 通过；`node scripts/stamp-revisions.mjs` 重写 3 模块指纹。

## 0.3.90

- 改：**追问失败不再静默：用户反问（「slugify 是什么」）时下一问换大白话重问，第 2 次仍反问就改用推荐项；回执、S1 status、工作台题面与交件提示读同一份事实（FG-E05）**。
  - `lib/flow.js`：新增 `REASK_MARKERS` 反问词表与 `reaskMarkerOf(text)`——不枚举技术词，反问就是最准的检测器；`flow.grill.wording` 记 `{ round, count, question, at }`，同一轮累加、退回 S1 重新审批后从 1 重记（上一轮的失败不跟着压下一轮）；`grillReaskHint(marker, count)` 两档要求：第 1 次「换大白话重问」，第 2 次起「按推荐定 / 先不定」，同一次追问最多重来一次。
  - `lib/index.js`：`flowgate_ask` 只在反问答里追加 `reask` / `reaskCount`（正常答案回执字段不变，原有契约断言不受影响），render 文字把这条要求带回给 Agent；`flowgate_status` 的 S1 必答面末尾念「本轮追问失败 N 次」与下一问口径；`view.grill.wording` 投影给工作台；`flowgate_doc` 交件回执带软提示（追问措辞失败不拦交件，但要在 decisions / assumptions / open_questions 里交代这一项怎么定的）。
  - `lib/guard.js`：宿主原生提问的回执文字插件改不了，但反问就是一次追问失败——原生通道同样记进 `flow.grill.wording`，status 与工作台照样看得见。
  - `lib/client.js`：追问卡题面下新增提示行（本轮失败次数、最近一次反问的是哪道题、下一步是重问还是按推荐定），Agent 看不到用户的感受，工作台替它显示。
- 测试：新增 `test/fg-e05-reask-wording.test.mjs` 6 项（词表只认反问不误伤正常回答、同轮累加与换轮重置、回执与 render 带要求、第 2 次改推荐项、正常答案不计数不乱加字段、原生通道复用同一份判定）；套件 `fg-e05` 接入 run-tests 清单与 `test:fg-e05` 单跑入口；`test/test-runner.test.mjs` 套数基数 62 → 63；契约基线更新（`flowgate_ask` 输出多 `reask` / `reaskCount` 两个可选字段）。
- 验证：`npm test` 全量 64 套 PASS；`npm run check` 通过（40 模块 / 64 suites / 68 npm scripts）；`node scripts/stamp-revisions.mjs` 重写 3 模块指纹。

## 0.3.89

- 改：**S4 的测试计划里必须出现 scope 的验收标准：每条 AC 是一个带编号的要点，和内置方向合成同一份计划（FG-E04）**。
  - `lib/flow.js` 的 `resolveDirections`：scope 冻结且 `acceptance_criteria` 非空时，追加一个 `source: 'scope'` 的方向「验收标准（来自本次 scope）」；每条 AC 一个要点，编号直接用 AC 编号（大写规范化），正文 = 「when → then」+ 证明方式（unit/integration 附「（命令：…）」、manual「（人工核验）」、visual「（视觉对齐）」）。
  - 派生方向刻意不过 `stageConfig`：验收标准是 scope 事实，不是可勾选的目录条目——内置方向全部关掉（`overrides.directions = []`）时 S4 不再报「没有启用的测试方向」，计划里仍有全部 AC；自定义方向占用 `acceptance` 时让位为 `acceptance-scope`。
  - `lib/subagents.js` 的 `archiveDirectionPoints`：漏交的验收标准要点补记未覆盖时明确点名「这条验收标准没有提交测试要点结果」，不再只给一句通用的「没有唯一有效结果」。
  - `lib/client.js`：验收账本每行新增「测试要点结果」列（按 AC 编号关联计划要点与已提交结果，交件前显示「待验证」）；阶段设置的方向计数与勾选集合过滤 `source === 'scope'` 的方向；两本账下方注明「每条验收标准至少对应一个测试要点；验收账本另按证据逐条核对」。
  - `lib/routes.js`：派生方向不是目录条目，`toggleDirection` 收到它的 id 时静默忽略——它随 scope 存在，勾不掉也关不闭。
- 测试：新增 `test/fg-e04-ac-directions.test.mjs` 8 项（方向全关仍出派生方向、内置在前追加在后、缺 when/then 回落 procedure、无 scope 不造方向、编号与账本互引、漏交补记点名 AC、pass 按编号归位、编号稳定）；套件 `fg-e04` 接入 run-tests 清单与 `test:fg-e04` 单跑入口；`test/test-runner.test.mjs` 套数基数 61 → 62；三套子代理夹具（subagents / subagents-guard / subagents-test）改为按方向计划逐条收报告——子代理串行执行，派生方向让计划多一条，只等一个 receipt 会卡死。
- 验证：`npm test` 全量 63 套 PASS；`npm run check` 通过；`node scripts/stamp-revisions.mjs` 重写模块指纹。

## 0.3.88

- 改：**结项文案统一：终态时回执与摘要都说「流程已结束（全部验收通过）」，不再出现「现在在 done（）」与「当前阶段：S4」并存的矛盾（FG-E03）**。
  - `lib/stages.js`：新增共享映射 `TERMINAL_LABEL`（done → 「流程已结束（全部验收通过）」、cancelled → 「流程已放弃」），回执、状态摘要与工作台三条消费端只读这一份，不再各拼各的。
  - `lib/decisions.js` 的自动放行消息：终态优先——done/cancelled 直接念 `TERMINAL_LABEL`，不再拼出「现在在 done（）」；终态尾句改为「流程已经结束，没有下一阶段的工作，不要再调用 flowgate_wait。」；认不出的 next 如实说「终态未知」，不兜底美化。
  - `lib/index.js` 的 summary：`flow.finished` 时「当前阶段：S4（测试）」行换成「状态：流程已结束（全部验收通过）」（放弃 →「已放弃」、超时 →「已超时」），结束方式与状态从同一处判读。
- 测试：`test/gatemode.test.mjs` 新增「自动通过模式走完全程：终态回执与摘要统一念『流程已结束』」——终态回执不含 `done（`、summary 不含「当前阶段：」且含「状态：流程已结束（全部验收通过）」、终态视图 `stage=null`/`endedStage='S4'`/`closure.kind='passed'`。
- 验证：`npm test` 全量 62 套 PASS；`npm run check` 通过；`node scripts/stamp-revisions.mjs` 重写模块指纹。

## 0.3.87

- 改：**S3 的评审退回逐条定位到「哪个角度、第几条、缺什么」，不再只给一句总括（FG-E02）**。
  - `lib/findings.js` 的 `normalizeSubmittedAngles`：未核实发现记录 `submittedIndex`（提交顺序）。发现按 severity 排序后序号会漂移，回执必须指回提交者实际写下的第几条。
  - `lib/flow.js` 的 `artifactSignals`：退回明细从「一句总括（位置与描述对不上）」改为逐条 details——每条带角度名、提交序号、严重度与病因。未核实说「evidence 标识符 xxx 不在 …」；缺字段说「缺少字段：kind、counter.attempt」，不再把两种病因混成同一句。
  - 纯缺字段的角度（一条有效发现都没有）单独分类成 rejectedOnly，不再冒充「未核实（位置与描述对不上）」——Agent 照旧文案去补证据，实际该补的是字段。交件退回（`artifactDefectDetails` → revisions）逐条列出，pass 与 accept-risk 同样拦下（overridden 账本加 `overriddenRejected`）。
- 测试：新增 `test/fg-e02-review-feedback.test.mjs` 5 项（缺字段逐条、未核实逐条序号不随排序漂移、dropped 与 rejectedOnly 不重复报、details 顺序、normalizeSubmittedAngles 记录提交序号）；套件 `fg-e02` 接入 run-tests 清单与 `test:fg-e02` 单跑入口；`test/gatemode.test.mjs` 缺字段角度的 skip 口径与回执断言适配；`test/host.test.mjs` 退回回执断言改逐条匹配；`test/test-runner.test.mjs` 套数基数 60 → 61。
- 验证：`npm test` 全量 62 套 PASS；`npm run check` 通过；`node scripts/stamp-revisions.mjs` 重写 3 模块指纹。

## 0.3.86

- 改：**S1 的「本阶段产物」行只认真实交件时间，占位对象不再冒充「对齐确认已提交」（FG-E01）**。
  - `lib/decisions.js` 的 `stageArtifactLine`：`flow.doc` 在创建流程时就是 `{ at: null }` 的占位对象，旧判据 `if (!flow.doc)` 永远成立，从未交件的流程也会念出「对齐确认已提交（时间未知）」。改判 `flow.doc?.at`：未交件（新建，或被「修改需求」打回后 `at` 清空）如实说「本阶段还没有交对齐确认。」，交件后才输出真实时间与 scope 冻结状态。
  - S2–S4 的产物判据已核过：S2 认 `devChanges && snapshot`，S3 / S4 初值为 `null`，无同类空壳。
- 测试：新增 `test/status-line.test.mjs` 6 项（占位 doc、无 doc、已交件、被打回、已冻结、S2–S4 空行）；套件 `status-line` 接入 run-tests 清单与 `test:status-line` 单跑入口；`test/test-runner.test.mjs` 套数基数 59 → 60。
- 验证：`npm test` 全量 61 套 PASS；`npm run check` 通过（40 模块 / 61 suites / 65 npm scripts）。

## 0.3.85

- 改：**测试报告的归位路径与手工路径对同一字段用同一份裁剪上限（FD-07 / TST-08 / TST-09 收尾）**。
  - `lib/subagents.js` 的 `archiveDirectionPoints` 归位路径：`detail` 经 `clampText(…, 2000)`、`excludeReason` 经 `clampText(…, 400)` 落盘，与 `normalizeSubmittedDirections` 的白名单构造同限；归位前缀先拼再裁，总长与手工路径一致。此前 50000 字的执行日志原样进快照，多条累积可顶穿 `SNAPSHOT_LIMIT`，下一次保存报 `storage-failed` 且不指明罪魁。
  - `test/subagents.test.mjs` 新增「两条路径同一份上限」用例。
- 测试：`npm run test:subagents` 43 项全过；全量 `npm test` 与 `npm run check` 通过。
- 验证：探针回归四行（50000 字 detail 落盘 2008 含截断标记、excludeReason 2000 字落盘 ≤408、excluded 空白原因仍降级 uncovered、非字符串 detail 仍为 undefined），见 docs/verification.md。

## 0.3.84

- 改：**门禁决定的枚举口径收进形状表，脏值不再冒充「无需校验」放行（FD-06）**。
  - `lib/stages.js` 形状表补四张单：`GATE_DECISIONS`（pass / skip / accept-risk / accept-advisories）、`DOC_DECISIONS`（approve / revise）、`GATE_REQUEST_KINDS`（doc / gate）、`GATE_END_KINDS`（decided / blocked / timeout / aborted / superseded / unknown）。
  - `lib/flow.js` 的 `gateValidation`：白名单外的决定从 `return null`（被 `passGate` 当成通过）改成人话报错；`back` 是退回单，trigger / reason 由 `decideGate` 另行校验，这里放行。FLW-08。
  - `lib/flow.js` 的 `gateRequestOf` 与 `repairFlow`：`gateRequested.kind / endKind`、`doc.decision.kind`、`lastRollback.at` 全部归一——脏 kind 不再流进等待复用比对与中断文案分派（FLW-11/12/13），脏时间戳不再让 10 秒防重复退回的幂等判重算出 NaN（FLW-17）。
  - `lib/rollback.js`：退回单的 `trigger` 认不出整条剔除、`reason` 认不出落该 trigger 的默认原因——摘要不再念出一串看不懂的词，「已退回 N 次」的分档不再多出无名分档（FLW-09/10）。
  - `lib/sqlite-store.js`：清单投影 `SUMMARY_READABLE` 加 stage ∈ S1–S4 校验，手改过的脏 stage 不再多出一行名字空白的幽灵流程（FLW-16）。
  - 已随 0.3.82 消失：`stages[*].skipped` 归一（FLW-14）、`accepted_with_gaps` 白名单漂移（FLW-19）。
- 测试：`test/snapshot.test.mjs` 归一表补 5 行（doc.decision / lastRollback / gateRequested）；`test/rollback.test.mjs` 补脏单据剔除与默认原因用例；`test/flow-config.test.mjs` 补 `gateValidation` 抛错与 back 放行用例。
- 验证：探针 9 项全过（gateMode 脏值、doc.decision 三态、lastRollback、gateValidation 三分支、repairRollbacks 摘要对账）；`npm test` 全量 PASS；`npm run check` 通过。

## 0.3.83

- 改：**评审发现的 AC 归属与验收证据并成同一句判词（FD-04 / REV-06）**。
  - `lib/decisions.js` 的 `acceptanceIds` / `classifyFinding` 改走 `normalizeAc`（与验收证据同一条口径）：评审报告里把 `AC-1` 写成 `ac-1` 不再被当成「没挂上任何标准」降级成建议，该进重做清单的一条不少；「对不上标准」的降级只留给真没挂上的。
  - 归一后发现上的 `ac` 返回规范写法（`AC-1`）：写法漂移不改变归属，也不保留漂移本身。
  - `lib/flow.js` 删除 `canEnter`：全库没有调用点（死代码），且它的 `index <= 0` 分支会把「查无此人」当成起点放行（FLW-18）。真要恢复阶段推进判定时从形状表重写，不从 git 历史捞回带病版本。
  - FLW-19（`accepted_with_gaps` 在白名单间漂移）已随 0.3.82 的形状表消失，无需另修。
- 测试：新增 `test/rev06-ac-ownership.test.mjs`（大小写写法同判、真没挂上仍降级、canEnter 不可再 import）；套件 `rev06` 接入 run-tests 清单与 `test:rev06` 单跑入口；`test/subagents.test.mjs` N04/N05 适配新口径（发现文件移出 scope 保住 skip 路径、ac 断言改归一后的值）。
- 验证：`npm test` 全量 60 套 PASS；`npm run check` 通过（40 模块 / 58 个不变量编号 / 64 scripts / 60 suites）。

## 0.3.82

- 改：**快照字段形状归一收进一处（FD-01）**。冷恢复不再对坏值睁一只眼闭一只眼：枚举全部收进 `lib/stages.js` 的形状表（`STAGE_STATUSES` / `GATE_STATES` / `CLOSURE_KINDS` / `GATE_MODES`），其他文件判枚举一律 import、不许再抄字面量数组；`repairFlow` 表驱动归一——大小写写错就地规范、真值类（finished / cancelled / scope.frozen）往严落、档位与结束方式认不出整份拒载（不替用户猜）、阶段认不出时产物整块作废回到 S1。
  - 拒载的快照进载入问题列表（`recordLoadProblems`），不再悄悄消失；修复留痕进审计流水（新事件 `snapshot.repaired`）。
  - 「流程是否已结束」统一走 `isClosed`（严格 true），`isLive` / `sqlite-store.liveOf` / 进度与门禁判定不再各写各的判法（FLW-01 的三处口径分叉收拢）。
  - `canEnter` / 进度 settled / `decideGate` 改用形状表派生的 `SETTLED_STATUSES` / `GATE_DECIDED`；`client.js` 的阶段徽标补上 `accepted_with_gaps`（此前显示成空白）。
- 测试：`test/snapshot.test.mjs` 新增 17 行表驱动归一用例与「枚举唯一字面量出处」静态守门；全量 ${'58'} 套 PASS。
- 验证：`npm run check` 通过（40 模块 / 59 个不变量编号 / 66 个事件）。

## 0.3.81

- 改：**测试的单跑与全量合并成同一条入口，隔离只剩一份实现**。此前 52 条 `test:*` 里 26 条直连套件（`node test/x.test.mjs`），这些入口不注入 `DSH_FLOWGATE_HOME`；把 HOME 指到空目录逐个单跑 22 套，有十七套在真实 home 里建出了 `flowgate.sqlite`——流程行被写进用户日常那台工作台，写进去不报错，只在某天表现为「启动流程没有保存：attempt to write a readonly database」。
  - `scripts/test-env.mjs`（新）：隔离的唯一实现，`allocateSuiteHome` / `releaseSuiteHome` / `enterSuiteHome`。临时目录前缀统一成 `flowgate-suite-`；显式给了 `DSH_FLOWGATE_HOME` 的调用方，目录归调用方所有，不分配也不清理（排障要留材料）。
  - `scripts/run-tests.mjs`：套件命令直接写在清单里，不再从 `package.json` 的 `test:<名字>` 读（脚本现在反过来调用它，读那里会自己调自己）；新增 `--only <名字>[,<名字>]` 与 `--list`，`--only` 只是筛一下清单，隔离、判定、输出、退出码、并发全部与全量共用同一份代码；名字拼错退出 2 并打印「未知套件」，不跑零套然后退出 0。隔离改调 `test-env.mjs`，顺带清掉 `r22-migrate` 残留。
  - `scripts/node-test.mjs`：删掉自己那份 `mkdtemp` 分配与清理，改调 `test-env.mjs`。
  - `package.json`：58 条 `test:*` 统一改成 `node scripts/run-tests.mjs --only <名字>`。`test:layers` / `test:invariants` / `test:busy` / `test:ui` / `test:install` 留在豁免表里（前四条不碰流程库，最后一条验的正是真实入口怎么读覆盖路径，注入会抹掉被测行为）。
  - `scripts/verify-test-entry.mjs`（新，接进 `npm run check`）：`test:*` 必须经 run-tests、`--only` 的名字必须是真实套件名、套件名与单跑入口双向对齐、`test/*.test.mjs` 里不许再有「没注入就自己造一个」的兜底块。
  - `test/host.test.mjs` / `test/output.test.mjs` / `test/snapshot.test.mjs`：删掉三处自补隔离块，入口已保证注入。
- 测试：`test/test-runner.test.mjs` 的夹具改用 `flowgateTestSuites` 注入套件命令（假项目里没有 `test/*.test.mjs`）、复制 `scripts/test-env.mjs` 进夹具、`runner` 与 `ask` 的断言改成「单跑入口走 run-tests、套件命令走 node-test 包装」两条各自独立；新增一条用例验 `--list` 与 `--only`（含拼错名字退出 2）。
- 验证：`npm test` 全量 59 套 PASS；`npm run check` 通过（40 模块 / 58 个不变量编号 / 测试入口校验）；探针把 HOME 指到空目录逐个单跑 gatemode、text、acceptance、host、output、snapshot 六套，真实 home 一个文件都没多；显式指定的目录跑完仍在。

## 0.3.80

- 改：**删掉全部「为旧数据保留」的兼容层**。本项目不要求向后兼容，而每一层兼容都要读取侧多回答一次「这是旧格式没有，还是写坏了」——猜错的方向永远是把坏值抹平成正常值。
  - `lib/snapshot.js`：删 `STEPS` 迁移链（`v0ToV1` / `v1ToV2`）。`migrateSnapshot` 只认当前代：低代报 `stale-version`、高代报 `future-version`，文案直说「本项目不兼容旧数据；需要留档请先备份该文件」。
  - `lib/events.js`：删事件表的 retired 三态。表里只有现在还会写的事件，三条下线事件（`shell.granted` / `write.declared` / `scope.reopened`）出表；`assertEventName` 只回答「有没有登记」；读取侧把表里没有的名字统一标 `unknown`。`scripts/verify-events.mjs` 与 `scripts/gen-events-doc.mjs` 同步改三列。
  - `lib/guard.js`：删 `readRuleVersion` 读取规则版本。评审读取入口只剩一套判据（单文件读取 / 批量读取 / 只读 shell 打印），`readRuleVersionOf` 随之删除，`decisions.js` 的 S3 入口与 rollback 不再按版本分叉。
  - `lib/evidence.js`：`FORMAT_VERSION` 1 → 2。旧结项证据不再通过验签，`verifyTerminalEvidence` 直接回「证据格式版本不匹配」。
  - `lib/flow.js` / `lib/client.js` / `lib/rollback.js` / `lib/findings.js`：冷恢复与门禁里「旧快照」「旧版本放行」的兜底分支与措辞一并清掉。
  - `lib/sqlite-store.js`：`saveFlow` 落库前要求已带 `schemaVersion`，否则抛 `storage-invalid`。读侧只认当前代之后，漏盖代数的调用方会写出一行自己都读不回来的数据——流程凭空消失且没有报错，这一条把它变成当场失败。
- 测试：删 `test/r22-migrate.test.mjs` 与 `npm run test:r22`；`test/snapshot.test.mjs` 冷恢复用例改为「只认当前代」；`test/events.test.mjs` 改三态为两态（`active` / `unknown`）；`test/review-read-entry.test.mjs` 与 `test/review-plan.test.mjs` 去掉规则版本夹具；`test/test-runner.test.mjs` 套数基数 59 → 58。
- 验证：`npm test` 全量 59 套 PASS，`npm run check` 通过（40 模块 / 56 个不变量编号）。
## 0.3.79

- 改：**交件报告的字段形状在交件期就整份拒绝，不再在归档层悄悄降级**。此前测试要点把结果写在 `status` 字段（`result` 其实是 `acceptance` 的邻居字段名）、评审角度把 `coverage` 写成 `Uncovered`、`findings` 写成对象、验收证据的 `viewport` 写成 0×0，全都没有交件期校验：轻则被静默清空当成零发现通过，重则降级成「未覆盖」，用户看到的是「这条没测」，而不是「这条填错了」。
  - `lib/text.js` 新增 `normalizeEnum(value, allowed)`：全库唯一的枚举归一（trim + 小写查表），同时返回原始写法，供判定层与提示层共用一份口径。
  - `lib/findings.js` 新增 `pointResultProblems` / `assertPointResults`：结果写进 `status`、漏写 `result`、`result` 不在枚举，三种情况整份拒绝并点名写法；`normalizeSubmittedDirections` 改白名单构造（不再 `...point` 裸展开，快照有 8 MiB 上限）；`normalizeSubmittedAngles` 对 `findings` 非数组整份拒绝、`coverage` 判定改 fail-closed（非规范写法也认未覆盖并留原文 `coverageRaw`）、`suggestUpgrade` 只认真布尔、`verdict` 声明值与推导值不一致时记 `verdictConflict`；`clampFinding` 的 `line` 只保留正整数。
  - `lib/acceptance.js` 新增 `evidenceShapeProblems` / `assertEvidenceShape`：`excluded` 的 `probe.exitCode` 必须是失败退出码、`citations[].line` 从 1 起、`measurements` 要 `right > left`、`runtime.viewport` 要正数，交件期一次报全（前 8 条 + 其余计数）；`evidenceGapOf` 补「证据方法与 AC 声明不一致」与 `excluded` 的必填项；`flowgate_test` 入口调用它。
  - `lib/subagents.js`：归档层把「报告里没有这个要点的结果」与「提交了但 `result` 字段不可用」拆成两种说明；`preserveUnmatchedLegacy` 分支逐行归一，`'Pass'` 不再一路进账本被记成未覆盖；`runDirection` 补 `validateRaw`（此前只有评审子代理有）；子代理没产出报告时不再合成一条假发现。
  - `lib/index.js`：`flowgate_test` 工具描述写明「要点用 `result`、验收标准用 `status`，两者不通用」；`flowgate_review` 把「本轮启用但没交结论的角度」与「交了但本轮没启用的角度」写进 `review`（不阻断，界面提示，防止把只报一部分当全覆盖）。
  - `lib/flow.js`：S4 测试报告里若一条验收证据都没站住，交件侧直接说清并要求重交；S3 的 `acceptance[]` 是预交材料，不阻断评审签收。
  - 界面：S3 角度区显示未覆盖声明的原文写法、缺失角度、未启用角度、被拒收的证据条数。
- 测试：`test/acceptance.test.mjs` 新增 5 条（`status` 误用整份拒绝、原值点名、`coverage` 大小写留痕、`findings` 非数组拒绝、证据形状四条路径），验收 79 项；`test/subagents-test.test.mjs` 与 `test/subagents.test.mjs` 同步调整。
- 验证：`npm test` 全量 PASS，`npm run check` 通过（40 模块 / 184 条本地依赖 / 56 个不变量编号 / 3104 处引用）。真实桌面复测待执行。

## 0.3.78

- 改：**「本次不设验收项」只写标题，不再被当成写了理由**。此前识别出标题后整段剥掉、剥空了就回退到原句，于是「无需验收项」「不需要验收项：」这类标题自己成了理由，S1 体检、自动确认复核、确认文档都把它当「写清了为什么」放行，一路到 S4 一条证据都没有；反方向同样错——「这次不需要验收项：…」「无验收项：…」认不出来，明明写了理由却报「也没写理由」，用户不知道该怎么改。
  - `lib/acceptance.js` 新增 `noAcceptanceDeclarationOf(scope)`：absent（没写）/ blank（只写标题）/ declared（写了理由）三态；无分隔符一律算 blank（标题不是理由），多条目取第一条写了理由的；`noAcceptanceReasonOf` 变薄封装，六处下游的 `if (!noAcceptanceReason)` 不动就自动开始拦。`no-ac-without-reason` 阻塞项带 `state` 与 `fields`，blank 时点名 `out_of_scope_explicitly[N]`。
  - 消费点并到同一判定：S1 交件（`lib/index.js`）、自动确认复核与自动放行前检查（`lib/flow.js`）、补录后重算与冻结前重算（`lib/decisions.js`）。补录不阻断，但结论要写回，界面与冻结前看到的是同一份判定。
  - 账本与结项证据：`acceptanceLedger` 在有豁免时返回 `exemption`，`buildTerminalEvidence` 写进 `acceptance.exemption`；不升 FORMAT_VERSION，旧证据照常验签。
  - 界面：待冻结 scope 卡新增「本次不设验收项」区块（blank 明说「只写了标题、没写理由」，absent 说「没有写理由」）；修掉 FG-01A 的漏——待冻结卡此前没把 `pendingScopeBlockers` 传进 ScopeBlock，阻塞项只在门禁卡上显示；S4 账本 0 条时补「本次流程不设验收项：<理由>」；确认文档理由为空时显示「未填写理由」，不再整节消失。
- 测试：`test/acceptance.test.mjs` 新增 3 条（三态表、S1 拦截并点名条目、账本与确认文档），`test/client.test.mjs` 新增 2 条（理由展示、只写标题按缺口处理）；验收 74 项、客户端 200 项通过。
- 验证：`npm test` 全量 PASS；`npm run check` 通过（40 模块 / 119 文件 / 18 tools 10 routes）。真实桌面复测待执行。

## 0.3.77

- 改：**验收标准缺「触发条件 / 预期结果」在 S1 就拦下，不再拖到收货才暴露**。此前 S1 体检只查 id 缺失或重复、验证方法、核验步骤，`when` / `then` 只在 S4 账本里被读；而 `normalizeCriteria` 又会拿 `when` / `then` 拼出 `procedure` 兜底，于是缺字段的条目连「没写步骤」都不报，一路批到开发，直到 S4 才被标未覆盖。
  - `lib/acceptance.js` 新增 `criterionGaps(entry, index)`：可核对性的唯一判定，只读原始字段（发生在规范化之前），逐项返回 code / AC / 字段路径。`scopeReadiness` 改用它，新增 `ac-without-when` 与 `ac-without-then` 两个硬阻塞，阻塞项带 `acs` 与 `fields`，能点名「哪条 AC、缺在哪个字段」。
  - `acceptanceLedger` 改调同一个判定：S1 说合格、S4 说未覆盖的矛盾消失（G70）。历史快照不回填，S4 照旧标未覆盖并给出字段路径。
  - `lib/decisions.js`：补录命令后的重算把 blockers 一并写回（不阻断补录本身），冻结前重算 blockers 非空则拒绝冻结并把缺口带回草稿，冻结成功时清空。
  - `lib/index.js`：视图新增 `pendingScopeBlockers`；交件成功时清空上一轮的阻塞项。
  - `lib/client.js`：门禁卡片新增「验收方案阻塞项」区，阻塞项未清时不提供接受按钮，批准按钮前置拦截并说明原因；预览清单与 S4 验收表把空字段显示成「未填写」而不是空白。
  - `lib/requirements.js`：确认文档表格同样把空值写成「未填写」。
- 测试：`test/acceptance.test.mjs` 新增 2 条（缺 when / then 或只填空白的条目在 S1 就是硬阻塞；S4 账本与 S1 体检用同一个判定），验收套件 71 项通过。
- 验证：`npm test` 60 套全部 PASS；`npm run check` 通过（40 模块 / 119 文件 / 18 tools 10 routes）；不变量索引新增 G70。真实桌面复测待执行。

## 0.3.76

- 窄屏工作台将评审和测试操作区移到报告前，键盘顺序随布局更新。宽屏继续在报告右侧显示操作区。
- 门禁受阻时在卡片顶部说明原因。暂停时显示恢复入口，释放宽屏阅读空间。历史详情保持只读。
- 客户端和工作台回归共 334 项通过，静态检查通过。真实桌面长报告、键盘操作和宽窄屏显示待复测。

## 0.3.75

- 整理测试阶段快捷栏：报告提交前显示待验证进度，执行命令与退回记录可展开查看。报告可验收后，分开显示确认验收和带缺口结束，后者先展示缺口再确认。
- 验证：客户端回归与 Chrome 宽窄窗预览通过。桌面实机复测待执行。

## 0.3.74

- 改：**问答超时后换到原生问答，答完工作台旧卡不再挂着**。超时会把流程停下并留着那道题（卡片还在工作台），此时 Agent 可能改用会话里的原生问答重问同一题；此前原生答案只收起原生那张卡，超时留下的旧卡一直显示待答，用户答完还要再答一次。
  - `lib/guard.js` 新增 `sameQuestionText`：比较题面时压平空白，措辞不同则视为另一道题。
  - `auditAskStart`：工作台还有待答卡片时，若这次原生提问处于同阶段同轮且题面一致，在旧卡上记 `resumedByNative`（接续标记），卡片先不收起——答案还没回来；`grill_asked` 事件带上 `resumes`。
  - `auditAskResult`：答案保存成功且命中接续标记时，一并收起旧卡，并把旧卡那道题也写进 `grill.answered`（带 `resolvedBy`），避免只清卡片不记账。
  - 不接续的情形保持不变：问了另一道题、题面措辞不同、原生问答报错、答案为空或保存失败，旧卡都继续待答。
- 测试：`test/r24-native-ask.test.mjs` 新增 5 条（接续后收起、另一题不接续、措辞不同不接续、报错保留旧卡、旧卡已答过不重复记账），全套 14 项通过。
- 验证：`npm run check` 通过（40 模块 / 119 文件 / 18 tools 10 routes）；`test:guard`、`test:ask`、`test:ask-native`、`test:host`（557 项）、`test:r19` 全部通过。未执行真实桌面交互复测。

## 0.3.73

- 评审读取识别：单文件读取入口计入本轮读取痕迹，与批量读取、只读 shell 打印同一判据；此前只认批量读取，单独打开一个必读文件会被判成没读过。
- 缺口原因：报告被退回时逐条写清每个必读文件缺在哪一步——这一轮没读过、打不开、只看了文件属性、读到的是别处的同名文件、只在上一轮读过、读取方式还没被认出；认不出的新入口另外提示一句。
- 老流程兼容：规则按流程创建时写入的标记分支，升级前已在跑的流程判定与提示保持原样。
- 测试：新增读取入口回归用例，覆盖三种入口等价、打不开、只看属性、读错工作区、上一轮记录、未认出入口与老流程不变；评审计划用例补充规则版本 2 的缺口原因断言。
- 改：**命令被拒之后补进 scope 这条路，此前有四处走不通，全部修好**。四处都在同一条「命令被拒 → 补录 → 批准」的路径上，任意一处卡住，用户点批准就只会反复看到同一条报错。
  - 补录通道自己被拦：`flowgate_supplement` 没登记在守卫的被动工具表里，一调用就被判成未登记工具拒掉；而「补进来的命令没人作证」那条提示偏偏只教人用它。补上登记。
  - 未登记的流程工具提示指错方向：文案让 Agent 去申请只读豁免，可 flowgate 自己的流程工具本来就不接受豁免。现在改为一句话说明是插件漏登记、让用户升级或修复，并明确不要重试、不要绕路。
  - 点了「不补」缺口还在：只把命令移出待补清单，没摘补录申请单，下一轮体检又从申请单读出这条命令——在清单里报「没人作证」，不在清单里报「补进来的命令不见了」，再点一次也清不掉。现在连同申请单一起摘掉，与「收回命令」的清理保持一致。
  - 提示给了走不通的出路：缺口文案写着「或者从清单里去掉」，但收回命令要求 scope 已冻结，而退回 S1 时 scope 恰好解冻，那条路必抛「没有可收回的命令授权」。现在解冻态改为收回待批准草稿里的命令。
  - 验证步骤提到脚本被当成要改脚本：判定只看分句里有没有变更动词，于是「改了 lib 模块之后先跑某个脚本重打指纹」被判成要改那个脚本而退回。现在按路径与动词的远近判归属，执行类动词（跑、检查、核对、重打…）不再算变更。
- 测试：新增补录闭环用例，覆盖通道放行、未登记流程工具的提示不再教人申请只读豁免、「不补」连申请单一起清空、解冻态收回命令改的是草稿清单、以及验证步骤里动词归属的多种写法。
- 验证：`npm run check` 通过，40 个模块指纹一致。`npm test` 除 `output` 与 `concurrency` 两套外全部通过；这两套在本机因沙箱禁止起子进程（`spawn EPERM`）失败，与本轮改动无关。重点套件：`test:host` 全过（含新增的补录闭环两条）、`test:guard` 37 项、`test:plan` 10 项、读取入口 8 项、补录闭环 3 项、验收体检 69 项。未执行本轮真实桌面交互复测。

## 0.3.72

- 需求校验：提交需求及自动批准前，检查空验收清单；未说明理由时阻止放行，指出功能描述里可能放错位置的验收要求。不设验收项的理由写入确认文档。
- 测试报告：对计划内编号互换且要点文字唯一匹配的结果按内容归位，并保留原编号说明；对不上计划的编号返回具体提示。
- 执行证据：验收账本保留实际观察到的命令原文，便于核对证据来源。
- 测试：补充验收声明、无需验收的理由、逐条执行证据和测试要点错位的回归用例。
- 文档：施工单新增 S4 测试快捷栏整理事项，记录状态提示、操作分组和缺口确认的验收要求；该界面事项仍待实现。

- 验证：`npm run check` 通过，40 个模块指纹一致。完整回归 57 套通过，DOM 套件最初因本机缺少已声明的 `happy-dom` 未启动；按锁文件安装依赖后，`npm run test:client-dom` 8 项全部通过。未执行本轮真实桌面交互复测。

## 0.3.71

- 改：**界面断言一条命令就能跑完，不用再手工起浏览器**。`docs/capture-ui.mjs` 靠 CDP 的 `PUT /json/new` 建专用标签（不导航用户已有页面），而 DSH 桌面端是 Electron，该接口返回 HTTP 500，于是「对着桌面端点跑截图脚本」必然安全退出，跑一次界面验证得先照文档手工拉一个 Chrome。
  - 新增 `scripts/run-ui.mjs`：先探测 CDP 端点（默认 `http://127.0.0.1:9229`），已就绪就复用且**跑完不关闭**（那是别人的实例，只做只读）；未就绪则按 Chrome → Edge 顺序定位浏览器（`--browser` 或 `FLOWGATE_BROWSER` 可指定），用独立用户目录 `.dsh-flowgate/ui-profile` 拉起 headless 实例，跑完只关自己拉起的那个。另有 `--cdp` 直接复用、`--clean` 跑完删用户目录，其余参数原样透传给 `capture-ui.mjs`。
  - `npm run test:ui` = `node scripts/run-ui.mjs --verify-only`；要更新 README 图片仍是 `npm run ui`。
  - 修：`openAndInspectDetail` 把焦点打到 `.fg-flow-row`，可这个节点早已是容器——`lib/client.js` 写明「整行不再是按钮：左边打开详情、右边的删除是另一个动作」，可聚焦的是内层 `.fg-flow-row-main`。修正前 1280 / 768 宽度下 30 个 workspace 场景全部抛 `Error: Focus failed`，键盘入口实际从未被验证过。
  - 文档：`docs/development.md` 的插图步骤不再让人手工起浏览器，改为指向一键脚本并说明 Electron 做不到新建标签；`docs/capture-ui.mjs` 头注释同步；`docs/verification.md` 新增本轮的核验小节与限制。
- 验证：`node scripts/run-ui.mjs --verify-only` → 180 个场景、310 次布局快照、824 项检查，`failedChecks` / `errors` / `overflows` / `layoutIssues` 全为空，`originalTabsPreserved: true`，退出码 0（Node v24.22.3、Chrome 158.0.8127.108）；`npm test` 58 套全 PASS；`npm run check` EXIT=0（40 模块 / 117 文件 / 18 tools 10 routes）。
- 设计上不做：不把 `playwright-core` 加进依赖——实测 `connectOverCDP` 既能截图也能量矩形，确实能绕开 Electron，但为此在零依赖的仓库里引入一个浏览器自动化框架，只省掉「找一个 Chromium」这一步，代价不对等；也不去适配 Electron 的新建标签，那是宿主不给的接口。仍不覆盖「在真实门禁上点按钮走完四阶段」——那是下一步，不是加一个启动脚本能解决的。

## 0.3.70

- 改：**清单写宽了，没人依赖的那条命令可以就地收回，不用退回 S1 重批**（判据 ① 的第四段）。命令清单此前只增不减：`flowgate_commands` 只有 `supplement` / `decline` 两个动作，`appendScopeEntries` 明写「禁止删除或替换已冻结条款」。于是 S2 才发现某条命令用不上时，Agent 只剩一条路——把整份需求文档重写一遍换一份更窄的清单。命令数还有硬天花板（`over-broad-command`：`Math.max(8, 可执行验收标准数 × 2)`），只加不减的清单迟早顶到它，顶到就只能退 S1。
  - 新增 `trimScopeCommands`（`lib/decisions.js`）：**判据由系统算，不采信申请方自报**——只接受落在 `scopeOwnership` 的 `idleCommands` 里的命令，也就是「没有任何验收标准的 `verification.commands` 引用它」。这与 `fileAttestationOf` 同一条规矩：让被测方给自己判卷，等于没判。
  - **不退回 S1**：走现成的 `commitFrozenScope` 重写 scope.json、归档上一版凭据、`frozenAt` 用 `Math.max(Date.now(), previousAt + 1)` 保持单调递增。流程停在原阶段，S2/S3/S4 已有产物一件不作废。
  - 被验收标准引用的命令拒绝收回，报「AC-1 靠它产出证据，删掉它们 S4 就没有实测输出可归档」。要收回得先改那条验收标准的 `verification.commands`——那是需求变更，本来就该回 S1。
  - 被收回的命令同步从 `scopeCycle.requests` 与 `pendingCommands` 里清掉，否则 `supplemented-command-dropped` 会误报「补进来的命令不见了」。
  - 新事件 `scope.command_trimmed`（detail 带 `commands` / `by` / `remaining`），与 `scope.command_assigned` 分开记：前者不退回、不作废产物，后者要退 S1 重批。合成一条，事后就看不出这份清单是被收紧过还是被放宽过。
  - 界面：冻结 scope 卡的技术细节里，「命令的归属」那一行只有「没有验收标准认领」的命令旁边出现「去掉这条命令的授权」。**这不违反 0.3.69 的「不给用户删掉这一项的按钮」**：那条说的是别让用户判「宽了还是窄了」——他判不了；这里判的是「有没有验收标准依赖它」，系统按冻结 scope 算出来的可测量事实，用户只是确认，不是判断。
  - `lib/routes.js` 新增 `trim-scope-command` 路由，`by` 由会话 header 推（与补录同一口径）；`flowgate_commands` 的 `action` 扩到 `['supplement', 'decline', 'trim']`。
- 测试：`test/integration.test.mjs` 新增一条端到端用例（删被引用的那条被拒且清单不变 → 删没人依赖的那条成功 → 流程停在 S2、`frozenAt` 递增、事件与盘上 scope.json 都跟着变）；`test/client.test.mjs` 补界面断言（只有没人认领的那条命令给出收回入口，点下去发的是 `trim-scope-command`）。
- 验证：`node scripts/node-test.mjs test/integration.test.mjs` → 54 项全通过；`node --test test/client.test.mjs` → 195 项全通过；`npm test` 58 套全 PASS；`npm run check` EXIT=0（40 模块 / 182 条本地依赖 / 18 tools 10 routes / 68 事件）。
- 设计上不做：不引入字段级指纹与单向棘轮（甲组② 的原方案）——它的前提是「收窄总是安全的、可以自动生效」，而 S2 自动放行判据是 `reconcile.unlisted.length === reconcile.changed`：清单批得越宽 `unlisted` 越少、判据越松，让 Agent 自己收窄等于让它调低自己的门槛。收回这件事必须由用户点，而且只点系统算得出「没人依赖」的那些；不碰文件清单（多授权一个文件写不了什么，多授权一条命令能跑任意脚本）。

## 0.3.69

- 改：**文件清单与命令清单改由验收标准推导，不再让用户逐条审**（判据 ① 的第三段）。0.3.58 把用户要核的那一屏换成了功能清单，但「改哪些文件、跑哪些命令」仍是两份平铺清单：用户既看不出某一项为哪条验收标准服务，也判不了它宽了还是窄了——他自己上一轮就说过「谁会管文件改多少、命令用多少」。而系统本来就会按验收标准反查这两份清单（`fileAttestationOf` 从 procedure 里抽路径、`ac-command-not-authorized` 拦清单外的命令），只是从来没用它**生成**清单，只用来事后审 Agent。
  - `lib/acceptance.js` 的 `normalizeCriteria` 支持 `verification.files`（与 `verification.commands` 对称）：这条验收标准要改哪些文件，由它自己声明。`fileAttestationOf` 先看显式声明，再回落到 procedure 的自然语言匹配——`procedureOutsideScope` 只认含变更动词的分句，漏抽是常态，所以声明是主路，反推只当线索。
  - 新增 `scopeOwnership(criteria, files, commands)`，返回 `{ orphanFiles, idleCommands }`：答不上「为哪条验收标准服务」的文件、以及没有任何验收标准说要跑的命令。测试文件豁免——它是验收标准的执行载体，已经出现在 `verification.commands` 里，不必再单独挂一条验收标准。
  - **刻意不做成 risks**：S1 的 risks 是「接受缺口，还是退回去改」的二选一清单，而「这条文件/命令没人认领」不需要用户拍板——用户核的是功能，这件事该由 Agent 自己改。第一版做成 risks，15 套测试当场打红：每一份老夹具都多出一条缺口，交件被退回。结论改成由 `lib/index.js` 的 `ownershipLines` 交回 Agent（`flowgate_status` 的 S1 段 + `flowgate_doc` 交件回执），与 0.3.65 的来源核验同构。
  - 界面：`FeatureList` 每条功能加一句「这条要用到 N 个文件、M 条命令」，没有声明时直接说「这一条没有声明要动哪些文件、跑哪些命令」；`TechAppendix` 的文件树每行末尾标出归属（`· AC-1`）或「· 没有验收标准认领」，命令代码块下方逐条列「「npm test」 · AC-1」。代码块本身保持纯净可复制，归属另起一行。
  - `flowgate_doc` 的描述与 schema 补上 `verification.files` 的要求：写在这里才算有人认领，只读来核对结果的文件不要写。
- 测试：`test/acceptance.test.mjs` 新增两条（没人认领的文件 / 没人认领的命令，均断言测试文件豁免与「认领之后列不出东西」）；`test/client.test.mjs` 补归属与计数的界面断言；`test/fixtures/contract-baseline.json` 因 schema 增加 `verification.files` 重生成。
- 验证：`node scripts/node-test.mjs test/acceptance.test.mjs` → 61 项全通过；`node scripts/node-test.mjs test/client.test.mjs` → 195 项全通过；`npm test` 58 套全 PASS；`npm run check` EXIT=0（40 模块 / 182 条本地依赖 / 18 tools 10 routes / references 2942 calls）。
- 设计上不做：不从 `procedure` 纯推导清单（自然语言启发式漏抽的代价是那个文件进不了清单、写盘被拒，比多填一条贵得多）；不给用户「删掉这一项」的按钮（他判不了宽窄，该问的是系统为什么这一项在清单里）。

## 0.3.68

- 改：**补上真实 DOM 下的组件测试**（测试缺口 T1）。组件测试一直跑在 `react-test-renderer` 上，`document` 是手写的桩：`showModal()` 只是测试自己把 `open` 赋成 `true`，`focus()` 只记「谁调了」，`body.style` 是个空对象。于是「弹窗真的开在顶层」「Esc 走 `<dialog>` 的取消语义」「焦点真的回到元素上」「滚动锁真的生效」这四件事，桩里写错了也不会红。
  - 新增 `test/client-dom.test.mjs`（八项）：自带 `happy-dom` 环境，用 `react-dom/client` 的 `createRoot` 渲染到真实容器，只覆盖 `<dialog>` 那一个组件（`Modal` 的 `topLayer` 分支）。断言：真的 `<dialog>` 且 `showModal()` 之后 `open === true`、原生 `cancel` 事件走到 `onClose` 且被 `preventDefault`、`initialFocusRef` 赢过卡片壳的 `focus()`、点遮罩关而点卡片内部不关、末位按 Tab 循环回第一个、两窗叠开时先关一个锁不解、`topLayer: false` 不碰 `<dialog>`（对照组）。
  - `lib/client.js` 把 `Modal` 一并导出（`exports.components = { FlowDetail, Modal }`）：它是闭包里的局部组件，不导出外部拿不到，理由与 `FlowDetail` 相同。
  - 新增开发依赖 `happy-dom ^21.0.4`（纯 JS，安装 14 个包、约 30 秒，不下载浏览器）。
  - **不用 jsdom**：实测 jsdom 31.0.1 只给了 `HTMLDialogElement` 空壳，`showModal` / `show` / `close` 全是 `undefined`（[jsdom PR #3890](https://github.com/jsdom/jsdom/pull/3890) 至今未合）。`docs/test-gaps.md` 里「用 jsdom 测 `<dialog>`」这条建议是当初没验证就写下的，照做会卡在第一步。
  - 单开一份而不是并进 `test/client.test.mjs`：那套 helper 在模块顶层就把 `globalThis.document` 换成手写替身、几十个用例共用，两者不能共存于同一个进程。分开之后既有 195 项一行没动。
- 测试：新套件 `client-dom` 接入默认链路（`scripts/run-tests.mjs` 与 `package.json` 的 `test:client-dom`），`test/test-runner.test.mjs` 套数 56 → 57。
- 验证：`node scripts/node-test.mjs test/client-dom.test.mjs` → 8 项全通过；`node scripts/node-test.mjs test/test-runner.test.mjs` → 15 项全通过；`npm test` 57 套全 PASS；`npm run check` EXIT=0。
- 边界（写清楚，免得后来的人把结论读大）：happy-dom 不是浏览器。它给了 `showModal` / `close` 的开关语义，但没有 `::backdrop`、没有 `:modal` 伪类、没有浏览器级焦点陷阱、也没有真的滚动锁定。这套测试证明的是「代码调的是真 API、元素是真的、状态翻转是对的」，**不能**证明「浏览器的模态行为」。

## 0.3.67

- 改：**自动放行前先确认「系统真的看过」**（判据 ② / ④）。自动通过是在替用户认下一个范围，可此前的判据只问产物内部自洽，不问系统看没看到：`commandFeasibility` 在仓库读不出工程配置时直接 `continue`（那一层整个没判）、`devChanges.error` 写了没人读、`readTrace.partial` 只被陈述、S4 的通过项在没有实测输出时回落到报告里自报的退出码。检查员没到岗，报告却写着「一切正常」。
  - `lib/flow.js` 新增 `judgmentGaps(flow, stage)`：四种「该看的没看到」一律挡住自动通过，由 `stageGateBlockers` 加在所有阻塞项之前，且只在 `gateMode === 'auto'` 时生效——手动模式下用户自己就是那个看的人，再拦一次等于替他做决定。
  - S2 另补两条进判据：这一轮一个文件都没动却交了开发摘要（「替你认下一个没有发生的改动」）、动的全在冻结清单之外（「替你认下一份没人授权过的改动」）。`untouched`（清单点了却没动）仍不进判据：授权范围估宽不说明这一轮做错了。
  - 对账口径收敛到 `lib/scope.js` 的 `reconcileScopeFiles`：`lib/routes.js` 的 `workbenchDevChangesOf` 与 `lib/flow.js` 的判据读同一份结果，不再各算一遍。顺带修掉它未冻结时返回空对账（`scopeFiles: 0`）的老毛病——那会让界面说「点了 0 个文件，动的全在清单外」。
  - 结项证据新增 `approvals`：逐关 `by: 'auto'`（附当时逐条判据 `checks`）或 `by: 'user'`（附用户的决定）。此前全自动走完的流程与用户逐关点过的流程，在证据里一模一样。
  - 界面新增 `AutoPassedNote`：「这几关是系统自动放行的」+ 逐关判据 + 「没有人为你点过按钮」，并指向切换按钮。此前只有没通过才说话（`AutoBlockedNote`），通过了就当没这回事。
- 测试：`test/gatemode.test.mjs` 新增三条（S1 读不到工程配置 / S2 一个文件都没动 / S2 改动全在清单外），夹具 `freshCwd()` 补一份 `package.json`——没有它，S1 判据会把 9 条旧用例一起打红；`test/snapshot.test.mjs` 核对 `approvals` 的逐关来源；`test/client.test.mjs` 新增两条（有 / 无自动放行）；`test/r19-auto-checks.test.mjs` 补一条模拟 `shell.result`（该夹具有自己的 shell、不经过守卫）；`test/test-runner.test.mjs` 套数 54 → 56。
- 验证：`node scripts/node-test.mjs test/gatemode.test.mjs` → 32 项全通过；`node --test test/snapshot.test.mjs` → 17 项全通过；`node --test test/client.test.mjs` → 195 项全通过；`node scripts/node-test.mjs test/r19-auto-checks.test.mjs` → 4 项全通过；`npm test` 57 套全 PASS；`npm run check` EXIT=0（40 模块 / 182 条本地依赖 / 18 tools 10 routes / references 2930 calls）。
- 设计上不做：判据只覆盖「系统有没有看到」，不判断「看到的内容够不够」——只写了 `npm test` 而仓库里还有 `npm run e2e`，不会因此停下。S3 也只拦 `readTrace.partial === true`，痕迹为 0 不拦：痕迹只在评审期间记，把 0 次读成「没看」是拿机制的边界当结论。

## 0.3.66
- 改：**S2 按真实 git 变更对账「清单点了但一个字节没动」**（判据 ①）。清单决定的是这条流程的授权范围，但这一屏以前只回答一半：改了什么、在不在清单内（`inScope`）。反向那一半——清单点了、实际一个字节没动——从来没有出口，于是「清单估宽了」这件事从头到尾没人看得见。`collectChanges` 明明已经拿到真实 git 变更，`approvedPositions` 却只用来给 intent 起名「冻结范围第 N 项」。
  - `lib/routes.js` 的 `workbenchDevChangesOf` 里 `approved` 的 value 从 `index + 1` 换成 `{ key, position, rel }`，同时留下比大小写用的 key 与念给用户看的归一化路径；新增 `reconcile = { scopeFiles, changed, untouched, unlisted }`，`untouched` 是清单里点名却没动的，`unlisted` 是动了但不在清单里的。不新增采集——用的就是 `devChanges.fileChanges`。
  - **只陈述、不判定**：`untouched` 不进 blockers 也不进 risks，`devChanges` 本体不动。计划要改、后来发现不用改是正常开发；它说明的是清单估宽了，不是这一轮做错了。做成缺口，等于因为「授权范围比实际需要的大」拦住一次本来正确的开发。
  - 结论两头各念一次，因为能改的人不同：界面由 `ReconcileNote` 念给用户（`aria-label` 为「清单对账」），S2 交件回执末尾由 `reconcileLines` 念给 Agent——这一轮结束后，唯一还能据此把下一轮清单写准的就是它。
  - 匹配沿用 guard 的精确口径（`pathKey` 精确相等，不引入目录前缀语义）：界面若按前缀算，会出现「界面说没动、写的时候却被拦」这种自相矛盾。
  - `test/reconcile.test.mjs`（六项）：全对上 / 清单估宽 / 清单外改动（范围外仍置顶）/ 未冻结不对账 / 老摘要只有 `files` 没有 `fileChanges` 照样对账 / 没有开发摘要时不凭空造一份。
- 验证：`node scripts/node-test.mjs test/reconcile.test.mjs` → 6 项全通过；`node --test test/client.test.mjs` → 193 项全通过；`node --test test/integration.test.mjs` → 53 项全通过；`npm test` 56 套全 PASS。
- 设计上不做的：对账结果不落盘，每次按当前 scope 现算——补录会立刻改变 `untouched`（补进来的文件自然「还没动」），存下来的旧结论会与当前授权范围对不上。

## 0.3.65

- 改：**命令候选由机器读出来，发给 Agent 选**（判据 ①）。系统在批准时用来判 Agent 的那份事实——package.json 的 `scripts`、测试框架配置、monorepo 子包、PATH 里的可执行体——从来没回过给 Agent。「`commands` 必须从项目里读出来」这句话只写在工具描述里，读得对不对要到批准那一刻由 `commandFeasibility` 判。判卷的不发卷，于是「读错了」的代价是退回重写整份 scope。
  - 新增 `lib/candidates.js`：`commandCandidates(profile, { limit })` 把 `projectProfile` 的结果投影成候选命令表，每条带 `command` / `from` / `kind` / `dir` / `body`。`from` 是可核验的出处（`package.json:scripts.test`、`packages/web/package.json:scripts.build`、`vitest.config.ts`），不是一句「我认为该这么跑」。根脚本 `test` / `start` 写成 `npm test` / `npm start`，子包写成 `npm run build [packages/web]`——与 scope 命令条目同一套写法，`parseScopeCommand` 能直接解析。上限 40 条，排序让 test / lint / check 排在 build 之前：清单读得完才有用。
  - `lib/profile.js` 只留读盘：新增 `testRunnerFiles`（哪个配置文件命中了哪个 runner，候选表的出处用它）与 `workspaceDirs`（读根 `package.json` 的 `workspaces`，只认精确目录与一层 `dir/*`，`**` 跳过——猜错目录比不猜更糟）。
  - 发卷的两个时机：`flowgate_start` 的回执与 `flowgate_status` 的 S1 段都由 `candidateLines` 念一遍「这个仓库里能跑的命令（系统读出来的，不是猜的）」；`flowgate_doc` 的描述从「先看 package.json 的 scripts、测试框架配置、tsconfig、Makefile」改成「优先从候选表里挑，表外的命令也能写，但每条都要标清出处」。
  - **来源核验只交回 Agent，不进 risks**：`sourceVerdicts` 判「写的出处系统认不认」，结论由 `sourceLines` 在 S1 状态里念、并在交件回执末尾补一句。第一版把它塞进 `scopeReadiness` 的 risks，结果所有老夹具的 `package.json scripts.test`（空格形态）全被判成对不上，每一份 scope 都多一条缺口，交件当场被退回；更根本的是这违背 0.3.58 定下的分工——用户那一屏核的是功能，不是命令，写错出处不该拦批准。该版已撤销，`lib/acceptance.js` 与 `lib/client.js` 回到原样。
  - 允许 `from: 'manual:<说明>'` 作为逃生口：命令确实来自外部脚本或运维手册时，说清它来自哪，而不是被逼着编一个仓库里的出处。
  - 候选表**不落盘**进流程快照，每次现场算：仓库随时会变，存下来的表会把「表里没有」误读成「跑不了」。
- 验证：`node --test test/candidates.test.mjs` → 11 项全通过；`npm test` 55 套全 PASS；`npm run check` EXIT=0（40 模块 / 182 条本地依赖 / 18 tools 10 routes / check contracts verified 962 calls in 53 files）；`node scripts/stamp-revisions.mjs --check` → 40 modules verified。
- 没做：`docs/principles.md` 那条的另一半——S2 按真实 git 变更对账「清单点了但一个字节没动」——留到下一版。
## 0.3.64

- 改：**并发保护第一次在真并发下被验证**（判据 ② / ④）。保护本身早就写在代码里：`lib/sqlite-store.js:183-219` 的 `saveFlow` 在 `BEGIN IMMEDIATE` 事务里把内存的 `storageRevision` 与库里的 `revision` 对账，不等就抛 `storage-conflict`；删除走 `DELETE … AND revision=?` 的 CAS；抢锁失败走 `storage-busy` 重试。但**验证是假的**：`test/n08-persist-cache.test.mjs:123` 与 `test/snapshot.test.mjs:430` 都在同一个进程里执行 `UPDATE flows SET revision = revision + 1` 假装「另一个宿主写过」。这只证明对账算式算得对，证不了两个进程真抢锁时的行为——而 SQLite 的写锁与 busy handler 恰恰是跨进程的。插件按工作区目录存库，同一个人开两个窗口是正常用法，这条通道是真实存在的。
  - 新增 `test/helpers/another-host.mjs`：真子进程写入器，`import` 生产代码的 `saveFlow` / `deleteCleanupSnapshots` / `readSnapshot`，支持写、持锁、删、新建四种动作，结果只往 stdout 打一行 `RESULT`。
  - 新增 `test/concurrency.test.mjs`：用 `ready` / `go` 栅栏文件把两个子进程对齐到同一瞬间（`Atomics.wait` 轮询，不靠 `sleep` 赌时序），六条用例——双写同一版本、持锁很快放开、持锁超预算、删除窗口内被改过、删除窗口内没人动、双新建不同流程。
  - 删除那两条把 CAS 窗口用栅栏撑开：先 `list` 拿到身份、写 `listed`、等放行、再删。第一版合并成一条「一边写一边删」，实测即使把「连坐删审计」那行删掉也照样全绿——走的是「删成了」那条分支，连坐断言根本没被执行。
  - 三组变异验证用例真有牙齿：关掉版本对账 → 用例 1 红；删除不连坐审计 → 用例 5 红；去掉删除前的身份复查 → 用例 4 红。三组都还原，`git diff` 为空。
  - 接进 `scripts/run-tests.mjs` 与 `test/test-runner.test.mjs`（54 → 55 套），`package.json` 加 `test:concurrency`。
- 文档：`docs/test-gaps.md` 删掉早已收口的 T2 那一行与整节（正文第 69 行写着「T2 至此收口」，表没同步），补一节 T3 指针；`docs/verification.md` 新增 T3 一节记录这次实测。
- 没有改 `busy_timeout=1000` 与 `BUSY_BUDGET=1200`：实测证明站得住（持锁 1150ms 时重试救回来、4000ms 时认输且不把宿主按超过 3 秒）。
- 验证：`node scripts/node-test.mjs test/concurrency.test.mjs` → 全部通过：6 项，连跑三遍 exit 0；`npm test` 55 套全 PASS；`npm run check` EXIT=0（39 模块 / 180 条本地依赖 / 18 tools 10 routes / check contracts verified (962 calls in 52 files)）。

## 0.3.63

- 改：**S1 门禁产物全站只叫「对齐确认」**（0.3.62 的接续，判据 ① / ④）。0.3.62 只改了界面标题与产物种类，代码里还有二十多处叫「需求文档」、十几处叫「文档评审」：Agent 调工具时看到「用 flowgate_doc 提交需求文档」，用户在工作台时间线看到「需求文档被批准」，开发文档写「不重写需求文档」——同一件东西三套说法。Agent 按旧名理解，就会把「对齐确认」当成另一样东西重写一遍；用户看到两套名字，也判断不了界面上这两个词说的是不是同一件事。
  - 统一规则两条：指「S1 门禁产物及其提交 / 批准 / 修改动作」→ 说「对齐确认」；指「那份 HTML 正文本身」（非空校验、400000 字符上限）→ 说「留痕文档」。
  - `lib/index.js`（工具描述、错误文案、等待通道说明）、`lib/routes.js`（唤醒与跟进文案）、`lib/decisions.js`（门禁文案与注释）、`lib/guard.js`（拒绝文案）、`lib/acceptance.js`、`lib/stages.js`（阶段标签）、`lib/progress.js`、`lib/scope.js`、`lib/subagents.js`、`lib/client.js`（界面文案与注释）、`scripts/verify-busy.mjs` 一并改口；`lib/events.js` 三条事件描述跟着改，`docs/development.md` 的事件表由 `npm run docs:events` 重生成。
  - 内部标识一律不动：工具名 `flowgate_doc`、事件名 `doc.submitted` / `doc.revised` / `scope_frozen_without_doc_approval`、等待器 `kind: 'doc'`、路由 `action: 'doc'`、`reportTitle.doc`、`docHtml` / `hasDoc` / `pendingDoc` 等字段名——改它们会动契约与旧快照。
  - 已知副作用（施工单也记了一笔）：事件描述是表驱动，历史时间线里的旧事件会跟着显示新名字。
- 文档：`docs/principles.md` 的「文档评审不能跳过」整节改名「对齐确认不能跳过」并注明 R9 时代的叫法；`docs/auto-approval-boundary.md`、`docs/development.md` 手写段同步；施工单新增卡片 R29。历史档案（CHANGELOG 旧条目、`docs/verification.md`、`docs/ecosystem-research.md`、`docs/refactor-plan.md`）不动——那是在记录当时的说法。
- 测试：`test/` 目录的用例名、夹具正文、断言正则与注释同改，新增 `test/copywording.test.mjs` 钉住「lib/ 与 test/ 不再出现旧称」，并保留允许出现的白名单（历史档案与内部标识说明）。
- 验证：`npm test` 54 套全 PASS（0 FAIL）；`npm run check` EXIT=0（39 模块 / 180 条本地依赖 / 18 tools 10 routes / 956 calls in 51 files / 2886 references）；`grep -rn "需求文档\|文档评审" lib test` 零命中。

## 0.3.62

- 改：**S1 的门禁产物叫对了名字，产物种类只剩一张表说了算**（判据 ① / ②）。这一屏的主体自 0.3.58 起已经是功能清单，门禁产物却还叫 `doc`、标签还写「需求文档」；更麻烦的是产物种类有两份独立枚举（`lib/decisions.js` 的 `gateSubmissionOf` 与 `lib/snapshot.js` 的 `ARTIFACT_KIND_BY_STAGE`），没有测试钉住「必须同源」——R17 修的「退回按钮按 kind 说错话」正是按这张表分派的，漂一处界面就会把 S1 的产物当成测试报告。两份枚举各写各的，迟早分叉。
  - 新增 `lib/artifact.js`：阶段→产物种类 / 标签的唯一来源（`ARTIFACT_KIND_BY_STAGE` / `ARTIFACT_LABEL_BY_STAGE` / `artifactKindOfStage` / `artifactLabelOfStage`），S1 从 `doc` 改为 `align`、标签「对齐确认」。
  - `lib/decisions.js` 的 `gateSubmissionOf` 改从该表取 `kind` 与 `label` 并导出；S1 的 `detail` 从「包含 N 条验收标准」改为复述摘要（复述首句 +「（N 件功能 / M 条验收标准）」）。
  - `lib/index.js` 的 `flowgate_doc` 交件改为展开 `gateSubmissionOf(flow)`，删掉第三份硬编码的 kind / label / detail。
  - `lib/snapshot.js` 删掉本地 `ARTIFACT_KIND_BY_STAGE`，改为 import `lib/artifact.js`；迁移侧与业务侧从此同一张表。
  - `lib/client.js`：S1 卡片主标题、iframe 标题、快捷入口、历史只读提示、`revisionActionText` 全部改说「对齐确认」；内部通道名 `doc` 保持不变。
- 测试：新增 `test/artifact.test.mjs`，钉住「两处枚举必须同源」与 S1 迁移结果。
- 验证：`npm test` 54 套全 PASS（新增 `artifact` 套）；`npm run check` EXIT=0（39 模块 / 180 条本地依赖 / 18 tools 10 routes / 956 calls / 2886 references）。
## 0.3.61

- 改：**断言识别不再只认 TAP**，node --test 默认输出与 pytest / vitest / jest / mocha / cargo / RSpec / deno 的成绩单都读得出（0.3.60 的接续，判据 ②）。0.3.60 立的规矩是「插件自己从命令输出算断言」，但认法只有行首 `# pass N` / `# fail N`——那是 TAP reporter 的形状；node --test 22 以后默认 reporter 是 spec，打的是 `ℹ pass 4` / `ℹ fail 0`。结果这个功能在本项目自己的 `npm test` 上等于空转：实测 `node --test test/quote-match.test.mjs` 十条 `ℹ` 摘要一条都认不出，只有加 `--test-reporter=tap` 才吐 `# pass 4`。真挂了、退出码又被管道吞成 0 时，插件照样读不出失败，只能退回「Agent 说绿了就绿」。0.3.60 的测试样本是手打的 TAP，等于出题人按答案写题，全绿也照不出这件事。
  - 新建 `lib/output-summary.js`（第 38 个宿主模块，只依赖 `revisions`），`assertionsOf` / `failedLinesOf` 从 `lib/guard.js` 搬过来，`guard` 改为再导出，对外签名不变。
  - 分账式三族（TAP / node spec / mocha）：缺一行就是 `null`，不补 0——`# pass 3` 没有 `# fail` 时，说不出「0 条失败」。
  - 一行式摘要六家：整行形状必须完整，缺项按 0。防伪是重点：pytest 必须带 `in 0.12s` 耗时或等号框（否则日志正文里的 `12 passed` 会被当成成绩单）；mocha 必须带前导缩进与耗时括号；vitest 的 `Tests` 前 6 个对齐空格、jest 的 `Tests:` 后 7 个空格按官方输出对齐。
  - 入口先剥 ANSI 转义：`FORCE_COLOR` 下 vitest 会把对齐空格包进粗体片段，不剥就整行认不出。同一份输出里出现多份摘要时取最后一份——重跑过的日志不会停在第一轮的数字上。
  - `scripts/verify-layers.mjs` 的分层表与 `lib/runtime.js` 的 `HOST_MODULES` 登记新模块。
- 测试：`test/output.test.mjs` 从 5 例扩到 8 例，新增六框架官方原文样本、日志正文防伪（`all tests passed` / `12 passed` / `see # pass 12 in the log` 一律 `null`）与**真流水用例**——起子进程真跑 `node --test`，通过时 `{passed:2,failed:0}`、失败时 `{passed:1,failed:1}` 且 `failedLinesOf` 抓到 `✖` 那条。
- 验证：`npm test` 53 套全 PASS；`npm run check` EXIT=0（38 模块 / 177 条本地依赖 / 2881 calls）。
## 0.3.60

- 改：**验收出口记下命令自报的断言计数与失败行**，命令自己说「有失败」而退出码是 0 的验收标准判未覆盖（甲组「出口未记录断言计数与失败行引用」，判据 ②）。此前退出码 0 是唯一判据：`npm test | tail` 这种管道会把上游的退出码吞成 `tail` 的 0，测试挂了也照样签收通过——「缺证据也算通过」正是判据 ② 要拦的。现在插件自己读命令输出，不要求 Agent 在报告里再填一份（那是判据 ③ 的反面：给用户增加要生产的信息却没增加可校验的信息）。
  - 采集：`lib/guard.js` 的 `auditShellResult` 在每次命令结束后把 stdout 与 stderr 切段写进新表 `audit_output`（4KB 一段，单条命令硬上限 256KB，超了记 `truncated`），`shell.result` 事件带 `output { id, bytes, chunks, truncated }`、`assertions`、`failedLines`。只认 TAP 摘要（行首 `# pass N` / `# fail N`），认不出就留空、不猜；同一条输出里出现多段摘要时取最后一份；失败行最多 3 条、每条 200 字。
  - 判定：`lib/acceptance.js` 新增 `shellObservationOf`（按归一化命令找回那条命令的观测），`evidenceProof` / `evaluate` / `evidenceGapOf` 三处共用同一份判断——自报失败大于 0 而 `exitCode === 0` 判 `uncovered`，理由点名「多半是管道把上游的退出码吞掉了」。交件期与签收期看到的是同一个结论。
  - 展示：`lib/client.js` 的验收账本「证据与产物」列多出「断言 N 通过 / M 失败」与失败行（等宽红字），未结项的流程多一个「查看原始输出」按钮（按 4KB 分段懒加载，弹窗里逐段折叠）；结项后只留计数与失败行、原文不再可点——证据包只记字节数与去处。
  - 归档：`lib/evidence.js` 的结项证据每条 AC 多 `observed`（`assertions` / `failedLines` / `output` 元数据），预算不够时跟 `detailsOmitted` 一起降级；**原始输出不进证据包**：256KB 上限与 sha256 复核会被一起撑破。
  - 删除：`lib/sqlite-store.js` 的 `deleteFlowRecords` 一个事务里连 `audit_output` 一起删（0.3.59 的三表连坐变四表），`appendStoredOutput` 对同一个（流程, 输出 id）是覆盖而不是追加；`flowgate_cleanup` 的描述与成功文案补上「命令原始输出」。
  - 新路由 `POST /api/flowgate/hub/flow/output` 按 `{ workspaceId, flowId, id }` 把正文读回来，跨工作区、不存在的 id 与已删流程分别给 404。
- 测试：新建 `test/output.test.mjs` 5 例（切段不切出半个汉字、size 小于一个字符时不死循环、TAP 认法含多段取最后、存取往返与覆盖、删流程连带删输出）；`test/acceptance.test.mjs` 加 3 例（自报 1 条失败判未覆盖、0 失败照常通过且保留计数、只认同一条命令）；`test/client-hub.test.mjs` 加 5 例（断言行、失败行只首行带标签且最多三行、原始输出弹窗、结项后无入口、没有工作区 id 时不发请求）；`test/integration.test.mjs` 路由 9→10；`test/test-runner.test.mjs` 套数 51→52。
- 验证：`npm test` 53 套全 PASS；`npm run check` EXIT=0（37 模块 / 175 条本地依赖 / 18 tools 10 routes / 956 calls / 2872 references）。
## 0.3.59

- 改：**工作台可以删除已结束的流程**，删除按流程连坐，审计流水与凭据历史一起删（推翻 0.3.49 立的「审计事件保留」）。结束的流程原本只能看、不能删：批量入口 `flowgate_cleanup` 要先预览再拿令牌，是给 Agent 用的通道，用户想清掉一条自己点错的流程得绕一圈；而且它只删流程行与结项证据，`audit` 与 `ward_history` 两张表只增不删——「删了」与「没删干净」在用户眼里是同一件事。用户 2026-12-07 拍板：结束的流程可以删，删就三处一起删。
  - `lib/sqlite-store.js` 新增 `deleteFlowRecords(db, cwdKey, id, revision)`：一个事务里删 `flows` 行、按 `flow_id` 删 `audit` 与 `ward_history`；`audit` 与 `ward_history` 各补一条 `flow_id` 索引（此前只有 `cwd_key` 索引，按流程删是全表扫）。`ward_history.flow_id` 可为 NULL，不会被误伤。
  - `lib/store.js` 的 `deleteCleanupSnapshots` 改调它，「重新扫描 + `revision`/`digest` 复查」原样保留：确认之后有人动过就一条都不删。目录级的 `scope.json` 是当前凭据、不属于任何一条流程，不动。
  - `lib/routes.js` 新增 `POST /api/flowgate/hub/flow/delete`：只认终态（`finished` 或 `cancelled`），进行中 409、别的目录的流程 404、复查不过 409 并提示刷新；删完把内存里的流程缓存一起摘掉。
  - `lib/client.js` 的流程行从「整行一个按钮」改成容器 + 主按钮 + 删除按钮：内嵌按钮在 HTML 里非法。删除按钮只对终态出现，点开是原生确认框，写明「范围凭据、需求文档、评审报告、测试结果、结项证据和审计流水会一起删除，无法恢复」，并提示要留档先用 `flowgate_evidence` 读出来；默认焦点在「取消」。删掉当页最后一条时页码退回上一页，不把用户留在空白页上。
  - `flowgate_cleanup` 的 tool 描述与成功文案从「审计事件保留」改成「审计流水、凭据历史与结项证据都随流程一起删除」，否则工具自己还在教用户「删了也能查」。
- 测试：`test/snapshot.test.mjs` 的清理用例扩展成三表连坐（预置 12 条 `ward_history`，删后只剩活跃那条），失败回滚用例保持「一行都不删、审计也不动」；`test/client-hub.test.mjs` 新增「只有结束的流程才显示删除入口」「二次确认取消不删、确认后列表少一条并说明审计已删」；`test/host.test.mjs` 新增 E1–E3 路由用例（进行中 409、缺 flowId 与不存在 404、删后列表与审计同时消失、重复删 404）；`test/integration.test.mjs` 路由数 8→9；契约基线重生成。
- 验证：`npm test` 52 套全 PASS；`npm run check` EXIT=0（37 模块 / 175 条本地依赖 / 18 tools 9 routes）。
## 0.3.58

- 改：需求文档的主体从「文件 / 命令清单」换成**功能清单**（甲组① 第一件）。原来的结构是颠倒的：用户真正要核的是「这几件事是不是我要的」，而 `capabilities` 只是一串纯文本（没有 id、没有「怎么算做完」、挂不上验收标准），文件和命令清单反倒有三层体检、逐条核对、增补轮。**核对强度最弱的那一屏，恰好是最该由人拍板的那一屏。**
  - scope 新增必填 `features: [{ id, what, why, done_when, not_doing, acs }]`，替换掉自由文本 `capabilities`。`what` 与 `done_when` 要求用产品经理看得懂的话写「做完之后用户能做什么」，不写技术实现（「加一个 lock 字段」不是功能，「令牌过期后能自动续期」才是）。上限 `SCOPE_FEATURE_MAX = 12` 条、单条 `SCOPE_FEATURE_TEXT_LIMIT = 400` 字——条数比命令清单（20）紧，一屏读不完的清单用户会直接滑过去。
  - 功能条目非法**报错退回**而不是静默丢弃：文件清单越界剔掉时用户还看得见被剔的那一行，功能被丢是无声的——「写进去了但看不见」这一屏就没法核了。`normalizeFeatures` 逐条查 id / what 非空、id 不重号（用户提意见要点名这个 id，重号等于指错人）。
  - 新增硬阻塞 `feature-unknown-ac`：功能挂的 AC id 必须真实存在。挂错了等于这条功能从此没人验——S4 只按验收标准产出证据。反过来一条功能一个 AC 都不挂不算错（有的功能就是靠人看），只在界面提示「没有挂验收标准」。
  - 功能清单随 scope 一起冻结进 `in_scope.features`：评审据此判「这条发现算不算本次范围内」，结项后也能回答「当初答应做成哪几件事」。
  - 退回可以**按功能条点名**：`revisionTargetsOf(value, featureIds)` 的白名单从三节扩成「三节 + 当前 draft 的功能 id」，认不出的照样报错、不静默变成整份打回。
- 界面主体反转（`lib/client.js`）：门禁主屏第一眼是「这次要做成的事」（`FeatureList`，逐条 id + 要做什么 + 为什么 + 怎么算做完 + 挂的验收标准），下面才是验收标准、明确不做、验收方案缺口；文件与命令收进默认折叠的「技术细节：N 个文件、M 条命令、K 条共用契约」。HTML 留痕文档降为附录（文案改「查看完整留痕文档（附录）」）。
- 样式按用户要求重做：命令清单**合并在一个代码块**里（`.fg-code`，不再一条一个 item），带目录后缀的条目在代码块下方单独说明「「X」仅限 Y 目录内执行」；文件清单走**文件树**（`.fg-tree`，按 `/` 建层级、目录用次要色、完整路径挂在 `title` 上）。技术细节里写明「这一屏是你真正要核的：这几件事是不是你要的。文件与命令是它们的实现细节，收在下面的「技术细节」里」。
- 门禁上可以直接按功能条提意见：`DocGate` 在「按节提意见」之外新增「按功能条提意见」一行，按钮文案带功能 id 与前 12 个字；被点名的那条在下一版里会带一句「你上次对这一条提了修改意见」。
- 没有功能清单的旧 scope 不会崩：`ScopeBlock` 念一句「这份 scope 没有功能清单：用户没有可核的东西，只能批准一堆文件和命令」——这句提醒本身就是退化路径的证据，不静默通过。
- 测试：`test/client.test.mjs`（192 项）与 `test/client-hub.test.mjs`（129 项）覆盖功能清单主体、技术细节折叠、文件树完整路径、命令目录说明；`test/acceptance.test.mjs` 覆盖 `feature-unknown-ac`；`test/integration.test.mjs`、`test/scope-append.test.mjs`、`test/gatemode.test.mjs`、`test/guard.test.mjs` 与 `test/helpers/client-host.mjs` / `test/helpers/subagent-host.mjs` 同步到 `features` 形状；`test/fixtures/contract-baseline.json` 重生成。## 0.3.57

- 改：命令补录退回 S1 之后是**增补轮**，不再重写整份需求文档（甲组① 的第三件）。原来补一条命令的代价是重走一遍 S1：`rollbackTo` 把 `flow.doc` 整块换成空壳（只救回 html 四个字段），三份追问清单、必答面覆盖、复述结构全丢；重新批准时体检又报「这条命令没人作证」，于是 Agent 唯一出路是重调 `flowgate_doc`——重写 HTML、重答三份清单、重算必答面。补一条命令等于重写需求。
  - 新增第 18 个工具 `flowgate_supplement({ assignments: [{ command, acs }] })`：Agent 只声明「这条命令挂到哪条验收标准」，系统核对 AC id 真实存在、方法不是 `manual`、每条 AC 的 `verification.commands` 不超过 20 条、命令确实在这批补录单里，然后把命令写进对应 AC 的 `verification.commands`。**不采信 Agent 自报「这条命令证明了什么」的结论**，只接受「挂到哪条」这个动作——与文件侧 `fileAttestationOf` 同一套口径（让申请方给自己判卷等于没判）。
  - `scopeCycle` 新增 `supplement = { commands, from, by, at, assigned }`：补录时写入，批准冻结时作废；重交文档时 `assigned` 清空（指认挂在旧 AC 上，留着会让界面说「已认领」而新文档根本没引用它）。视图投影 `doc.supplement`（含 `remaining` 未认领清单），工作台在必答面缺口之后渲染「S1 增补轮」块，逐条标「已认领 / 还没人认领」。
  - **有效性层提到补录当场**：把 `scopeReadiness` 里「命令跑不跑得起来」的三层检查（`command-not-applicable` / `command-script-unresolved` / `command-runtime-missing`）原样抽成 `commandFeasibility(commands, project)`，S1 批准体检与增补轮共用同一份判定。增补轮没有「重新提交文档」这一趟，等到批准时才在 risks 里报「这条命令跑不起来」，用户又只剩「接受缺口」或「重写文档」两条路——那正是这一轮要消掉的坑。现在补录当场拒绝，并说清它在这个仓库里为什么跑不起来。
  - 有效性**不并进 `assessCommandSupplement`**：那个函数同时是「被拒命令入队」的门槛，而入队只是记账。一条被拒过的命令不该因为此刻 PATH 里没有 npm 就整条丢掉——用户就再也看不到它、也没有「补进清单」按钮可点。记账要全，拦住只发生在真的往清单里写的那一刻（`commandUsableIssue` 单独一个函数，三个调用点共用：补录申请、门禁待补按钮、工具执行）。
  - 保住 `scopeCycle.requests`：`supplemented-command-dropped` 与 `supplemented-command-without-ac` 两条硬缺口都靠它撑着，增补轮里它在 `rollbackTo` 之后写回，顺序不能反（先写后换等于自己把现场清掉）。
  - 新增事件 `scope.command_assigned`（补录命令被挂到验收标准上），`scope.command_supplemented` 的 detail 补 `by`。
  - 测试：`test/host.test.mjs` 新增 G61 五个 check 覆盖「跑不起来的命令当场被拒 → 补录退回 S1 文档原样留着 → 没人作证就批准被拦 → 指认到 AC → 批准后命令真正可用」整条链；`test/integration.test.mjs` 工具数 17→18。夹具 `g40Workspace` 与 `startCommandGapHost` 的 package.json 补 `build` / `lint` 脚本与脚本本体——补录现在会当场核对命令跑不跑得起来，夹具里挂不上的命令会让用例在有效性层翻车。
## 0.3.56

- 改：S1 的未决问题不再一票否决，改成三段式——先问、问不定就退回再问、还定不下来才暂停等用户。原来 `open_questions` 非空是硬拒绝（`lib/acceptance.js` 的 `open-questions-remain`），只有「问完」一个合法出口：Agent 想交件就只能把没问清的东西塞进 `assumptions` 或改写成 `decisions`，**惩罚诚实、奖励装懂**。用户给出的规矩是「先不定要先定之后这个流程才算完成，不定就最后问题再问一次，还不定就暂停，等用户自己恢复」。
  - 追问卡片多两个出口。「先不定」记一条 `deferred: true` 的答题记录（不带选项、不带自定义），`flowgate_ask` 返回 `waitReason: 'deferred'` 而不是空答案；同时把这道题原样存进 `flow.grill.reask`——卡片收起了，但这一项还悬着。有标推荐项且非多选时还会多一个「就按推荐定」：用户把决定权交出来了，答案照用，但 `grill.answered` 里记 `by: 'recommended'`，与用户自己点的 `by: 'user'` 分开，状态摘要与结项证据都看得到是系统帮选的。
  - 交件时 `open_questions` 非空不再抛错，返回 `needs-revision`：流程停在 S1、门禁不开，直说「这一项不定，流程就停在这」。Agent 回去再问一次；同一项第二次说「先不定」，`lib/routes.js` 的答题分支当场 `setPaused(flow, true, { reason: 'open-question' })`，恢复按钮交给用户，恢复后 `resumeWakeText` 让 Agent 把那道题再问一遍。允许无限循环，不设次数上限。
  - 新增第四种暂停原因 `open-question`（原有 `user` / `storage` / `ask-timeout`）：`pausedSummary`、`resumeHintOf`、`lib/client.js` 的待办行与暂停横幅各自单独念一句。四种混成「流程已暂停」，用户不知道该修磁盘、该点恢复还是该回答问题。
  - 前置补全：宿主给出 S1 必答面 `S1_INTAKE` 六项（目标与成功标准 / 不做什么 / 怎么算做完 / 命令与文件从哪来 / 边界与失败后果 / 外部依赖与权限），`flowgate_ask` 的 `topic` 枚举就是这六项，Agent 按项组织成卡片一题一题问。`intakeCoverage` 只认带 `topic` 的答题记录，「问了很多问题」不等于「问到了该问的」。
  - 覆盖统计的用法定在**落盘提醒**上，不是硬闸：交件时把 `asked` / `missing` 写进 `flow.doc.intake`，工作台在用户批准前把缺口念出来（「这六项是需求的地基：没问过的部分，文档里写的是 Agent 自己的推断」），用户可以选择退回补问，也可以带着缺口批准——缺口随文档留在记录里。不设硬闸的理由：会话原生提问同样问到了用户但没有 `topic` 可标，硬拦会误判；把「带标记的追问问过几条」当成「问没问」的证据，撑不起一道阻止交件的闸。`intakeView` 读的是 `flow.doc.intake` 而不是实时统计——用户批的是那一版文档，其后的追问不能反过来把旧账抹平。
  - `flowgate_doc` / `flowgate_ask` 的工具描述同步改准（原来写着「一项都没问过就交件会被拦下」，硬拦已改成落盘提醒），`docs/principles.md` 的「已知偏离」里 `open_questions` 那条标为已落地。
  - 测试：`test/acceptance.test.mjs` 那条断言 `blockers` 里有 `open-questions-remain`，现在它进 `deferred`，用例随语义重写；`test/host.test.mjs` 新增七个 check 覆盖「先不定 → 卡片收起 → 交件被退回 → 就按推荐定 → 用户自选 → 必答面覆盖落盘 → 二次不定暂停在 S1」整条链；`answers` 的深比较全部补 `by` 字段。
  - 顺带修一处接口过严：`lib/routes.js` 的答题分支在接受 `selected` 之前就要求它必须是字符串数组，而「先不定」与「就按推荐定」本来就不带选项。客户端总会带一个空数组所以真机没露出来，但接口不该替调用方规定「必须显式给个空数组」——现在缺省视为空，给了就必须是字符串数组。
- 验证：`npm test` 52 套全 PASS；`node scripts/stamp-revisions.mjs` 报 0/37；`npm run check` EXIT=0。
## 0.3.55

- 改：同一时刻只允许一道没答的追问，新问题不许把没答的那道顶掉。0.3.54 让「等满上限」不再把 Agent 放回去猜，但还有一个洞没堵：它随时可以再调一次 `flowgate_ask`，而那一行是直接 `next.grill.pending = pending`——工作台上那张还没人答的卡片当场被换掉，`questionId` 失效，用户手上的上下文没了，而且他根本不知道发生过。换个问法重问等于替用户把没答的那道自行跳过，这不该由 Agent 决定。
  - `lib/index.js` 的 `askTool` 在组装新 pending 之前先看 `flow.grill.pending`：还有一道没答就拒绝，报「还有一道题没答：「…」。先把那道答了再问下一道——新问题不会把没答的那道挤掉。」放行的只有一种情形——同一阶段同一轮、问题一字不差，也就是用户点了「恢复」之后 Agent 该做的原样重问。
  - `lib/guard.js` 的 `auditAskStart`（会话原生提问 `ask_user_question` 的投影）同一条规矩，但处理方式不同：原生提问在工作台本来就点不动（`answerable: false`），把用户真正该答的那道盖掉毫无道理，所以它**不覆盖** `grill.pending`，只记一条 `grill.asked` 事件留痕（`deferred: true`），工作台继续显示卡片那道题。`lib/events.js` 的 `grill.asked` 登记表补 `deferred?` 字段。
  - 文案改准：`ask-timeout` 的暂停提示与恢复提示里，「没答完」全部改成「没答」——0.3.54 之后不存在「答了一半」，只有「没等到人」。`lib/index.js` 的 `pauseForUnansweredAsk`（hint 改为「等你回来回答的追问：」）、`pausedSummary` 与 render 的 timeout 文案、`lib/routes.js` 的 `resumeWakeText`、`lib/client.js` 的暂停横幅、`lib/decisions.js` 放弃流程处的注释同步。
  - 测试：`test/host.test.mjs` 的「用例 B2」重写——原来断言「后发起的第二问取代第一问、旧调用收到 `superseded`」，那正是要禁掉的行为；现在断言第二问被拒、第一问的卡片与问题原文原样还在、`grill.answered` 为空，再断言「原样重问同一题」放行（换新卡片、旧调用收到 `superseded`）、旧题号作答被拒、重问那次拿到自己那一问的答案。`test/r24-native-ask.test.mjs` 新增「工作台上还有没答的题：原生提问不覆盖它，只留一条 deferred 事件」。
- 验证：`npm test` 52 套全 PASS；`node scripts/stamp-revisions.mjs --check` 通过（37 modules）；`npm run check` EXIT=0。
## 0.3.54

- 改：追问等满上限之后不再把 Agent 放回去猜，而是把流程暂停，等用户点「恢复」后由 Agent 把那道题原样重问一遍。追问本来就有等待上限（`gateWaitMinutes`，默认 10 分钟），到点之后原来的行为是返回 `waitReason: 'timeout'` 让 Agent 继续跑——可超时只说明「这一轮等待结束了」，不说明用户不打算答。Agent 被放出来之后可以先写草稿、先扫仓库，行为全建立在对自己那一问的猜测上；再调一次 `flowgate_ask` 还会把旧卡片顶掉（那一行是直接 `next.grill.pending = pending`，不检查上一问有没有人答），用户手上那道题的上下文就没了。两条都只靠工具描述里那句「不要自行假设答案」约束。
  - `lib/index.js` 的 `askTool` 在等待循环结束后遇到 `timeout` 调 `pauseForUnansweredAsk`：`setPaused(flow, true, { reason: 'ask-timeout', hint: '重新回答没答完的追问：' + pending.question })`。写盘失败不抛错，只记 `persistError`——「没等到答案」这个事实比「暂停没存上」更要紧，后者 status 会念出来。已结束或已放弃的流程直接跳过：用户可能正好在超时那一刻放弃了这次流程。
  - `lib/routes.js` 的 `pauseControl` 在「用户点了恢复」且还有 `grill.pending` 时排一条唤醒消息（`wakeAfterResume`）：说明流程已恢复、还有一道没答完的追问、问题原文与选项列表，并要求 Agent 用 `flowgate_ask` 原样重问（问题与选项不要改写）。答案不预填——替用户选等于替用户答。
  - 新增第三种暂停原因 `ask-timeout`（原有 `user` 与 `storage`）：`pausedSummary` 与 `resumeHintOf` 各自给出对应说法，`lib/client.js` 的待办行与暂停横幅也分开念——`storage` 是「先确认磁盘」，`ask-timeout` 是「点恢复后重新问这道题」。三种混成一句「流程已暂停」，用户不知道该先去修磁盘还是先去点恢复。
  - 暂停期间工作台不渲染追问卡片（`pendingAnswer` 里带 `!view.pause`），那道题靠暂停横幅的 `resumeHint` 念出来（`重新回答没答完的追问：<问题原文>`），恢复后卡片才重新出现。`lib/routes.js` 里 `askWakeText` 那段注释同步改准：等满上限走的是暂停 + `wakeAfterResume`，不是「卡片还在、点选照样算数」；后者只剩「等待被中断」一种情形。
  - `lib/events.js` 的 `flow.paused` / `flow.resumed` 补登记 `reason` 字段：`setPaused` 一直在写它，登记表里没有，事件表与代码对不上（`npm run docs:events` 重新生成）。
  - 测试：`test/host.test.mjs` 的 G40 追问用例重写成五段——超时返回空 `answers` 且 render 说「流程已经暂停」；`pause.pauseReason === 'ask-timeout'`、`resumeHint` 带着那道题、`pausedAt` 是 ISO 时间；暂停期间点卡片被 `requireRunning` 拦下（409、`grill.answered` 为空、`grill.pending` 还在）；点「恢复」后收到一条唤醒消息，里面带着原问题与两个选项；Agent 重问一次之后再答才落盘，这次有等待器接着，所以不再补发「用户回答了你的追问」。原来 G40-10/11 断言「超时后点选照样落盘」，那是旧语义。
  - 文档：`docs/development.md` 补「暂停有三种来由，界面必须分开念」与「追问超时为什么要停下来」两段；`docs/verification.md` 新增本节记录。
- 验证：`npm test` 52 套全 PASS；`node scripts/stamp-revisions.mjs` 报 0/37；`npm run check` EXIT=0。

## 0.3.53

- 改：恢复「另一个宿主抢先写过」的拦截，这次比的是库里的版本号。流程库是整机一份（`~/dsh-flowgate/flowgate.sqlite`），同一片目录开两个窗口看到的就是同一条流程：用户 A 点「通过评审」、B 同时点「退回开发」，B 后落盘而 A 的界面仍显示已通过。**报错是拒绝服务，静默覆盖是伪造记录**——前者只是这次没成，后者让两个人各自看着一份互不相同、都自称最终状态的历史。
  - 这条缺口在 0.3.49 被改坏过一次：那一版为了修「版本号要单调递增」，把 `expected` 比对整段删了，于是「后写覆盖前写」从理论缺口变成了默认行为。删掉的是「依赖内存记账」的那一套，不是这个判断本身。
  - `lib/sqlite-store.js` 的 `saveFlow` 在 `BEGIN IMMEDIATE` 之后读出库里那一行的 `revision`，与 `original.storageRevision` 对账，不等就抛 `storage-conflict`，不写。版本号本身写进 `body` 里的 `storageRevision`——放 `body` 而不是进程内记账表，因为 `repairFlow` 与 `structuredClone` 都会造新对象，挂在对象上的记账会跟丢。
  - `lib/write.js` 的 `STORAGE_CODES` 重新放行 `storage-conflict`：`storage-busy` 是「等一下能过」，`storage-conflict` 是「你手上这份已经落后了，得重新载入」。
  - `lib/index.js` 新增 `reloadFlow(flow)`：按 id 从库里读回最新版，清空旧字段后整体覆盖内存。`pauseAfterStorageFailure` 里冲突**不暂停**——磁盘坏了才要停下来等人修，别人抢先写过只是「你手上这份过期了」；读回成功就告诉 Agent「现在看到的就是别人改完的样子，请对照之后再重做这一步」，读不回来才让用户重开工作区。
  - 测试：`test/snapshot.test.mjs` 的「两个独立读取副本先后提交：后一份被拦下，库里仍是先提交那一份」；`test/n08-persist-cache.test.mjs` 的「另一个宿主抢先写过：这一写被拦下，库里仍是别人那一版」（用 `UPDATE flows SET revision = revision + 1` 模拟另一宿主，断言 `applyBestEffort` 只把冲突记进 `persistError`，内存里的标题与 `storageRevision` 一个字都没动）。
  - `test/guard.test.mjs` 的 R5 用例改喂不写盘的两种形态（根外路径、带重定向的命令）：原来那条让两个假流程副本各自写库、互相推高版本号，测的已经不是「暂停只是附加状态」。
  - 文档：`docs/test-gaps.md` 删除 T4 行与整节（六条里第四条收口）；`docs/verification.md` 新增 T4 节；`docs/development.md` 的「SQLite 事务边界」补版本对账与两种冲突的出路；施工单 4.3 增补本行、6.3 把 T4 标为已补并修正 0.3.49「删掉 storage-conflict 全套」的过头说法。
- 验证：`npm test` 52 套全 PASS；`node scripts/stamp-revisions.mjs` 报 0/37；`npm run check` EXIT=0（37 模块 / 175 条本地依赖 / 17 tools 8 routes / 2760 calls / 54 编号）。

## 0.3.52

- 测：`applyBestEffort` 补上注入失败的用例，T2（流程状态写盘与结项证据归档的失败路径）至此收口。它是这条缺口最后剩下的部分：该函数承诺「写不进去也不抛」，而这条承诺一直没有测试。
  - 新增 `test/n08-persist-cache.test.mjs` 的「带改动的尽力写盘失败：克隆里的改动不能渗进内存，也不留下那条事件」：用触发器让写盘失败，断言 `persistError` 已登记、`finished` / `title` / `stages.S4.status` 一个都没变、失败那次 `emit` 的事件没留下、盘上仍是旧状态，恢复后 `persistError` 清空。
  - 为什么原来没测到：此前几条都走 `persist(flow)` 这个不传 `mutate` 的写法——那种情况本来就没东西可改。真实调用点（冷恢复补记门禁、门禁被拒的账、子代理结果、S1 交件被拦的记账）都传了回调，而回调拿到的是 `structuredClone` 出来的副本，改它不该渗进内存。
  - 文档：`docs/test-gaps.md` 的 T2 节把「缺什么」改为「最后补上的一条」并标明收口；`docs/verification.md` 的 T2 节同步。
- 验证：`npm test` 52 套全 PASS；`npm run check` EXIT=0。

## 0.3.51

- 改：S1 交件被拦的原因不再只回给调用方，而是写进流程状态，工作台照着念。原来四种拦截里只有 scope 软缺口留痕（`scopeCycle.riskLast` 与 `strikes`，还带按次数退回），复述缺节只回 `needs-revision`、追问没问完与验收方案硬缺口直接抛错——三处都不写状态，用户在工作台看到的永远是「等待 Agent 提交需求文档」，与「Agent 还没干活」分不开。
  - `lib/index.js` 新增 `noteDocBlocked(flow, reason, title, detail)`，把 `{ reason, title, detail, at, round }` 写进 `flow.docBlocked`；`round` 按次数累加，界面能说「已经第三次」。用 `applyBestEffort` 而非 `commitStrict`：这里紧接着就要抛错或返回拦截原因，写盘失败不该把它盖掉；写不进去时 status 会念 `persistError`。
  - 四处拦截接上它：`restatement-incomplete`（复述缺节）、`grill-pending` / `grill-missing` / `grill-unresolved`（追问没问完）、`scope-unverifiable`（验收方案硬缺口）。交件成功时在同一个 `commitStrict` 里 `next.docBlocked = null`，不留下一次残留。
  - 出口三处一起念：状态视图新增 `docBlocked` 投影、`flowgate_status` 文案加 `docBlockedLines`、`flowgate_wait` 的 S1 无产物分支优先念它——原来那句「还没有提交需求文档（flowgate_doc）」会把「交了但被拦」也说成「还没交」。
  - 工作台：`DocGate` 未挂起分支渲染拦截说明，标题带次数与原因，逐条列 detail，并写明「门禁没有打开：现在等 Agent 补齐后重新提交，你不需要点任何按钮」。
  - 测试：`test/host.test.mjs` 两条（复述缺节、追问三类连打三次断言 `round` 累加到 3）、`test/gatemode.test.mjs` 一条（硬阻塞 `scope-unverifiable` 同样留痕且不占缺口退回次数）。
  - 文档：`docs/principles.md` 的「已知偏离」把这条标为已落地；`docs/verification.md` 新增本节记录。
- 验证：`npm test` 53 套全 PASS；`npm run check` EXIT=0。

## 0.3.50

- 改：流程库的读侧分成三条路径，各自只读自己要用的范围。原来每个工具入口的 `hydrate` 都把整片历史读进来再筛，详情与 `flowgate_evidence` 按 id 找一条也要全表读，工作台清单每 1.5 秒问一次更要把每条流程的完整 body（结项快照带着验收账本、改动摘要与事件流水，几百 KB 起步）全读出来只为取十几个小字段。
  - `lib/sqlite-store.js` 与 `lib/snapshot.js`：`readStoredFlows` / `readSnapshots` 新增 `{ liveOnly }` 选项，SQL 加 `AND live=1`。`hydrate` 传 true——它收下快照后紧接着就 `if (!flow || flow.finished || this.flows.has(flow.sessionId)) continue`，终态行的 body 读出来纯属白读。`live` 列本来就在 `saveFlow` 的同一条 UPSERT 里与 body 一起写，索引 `flows_cwd(cwd_key, live)` 也早就建好，只是一直没用上。
  - 新增 `readStoredFlow(cwd, id, limit, problems)` 与 `readSnapshot(cwd, id, problems)`：按主键取一条。`flowView(flowId)` 与 `flowgate_evidence` 改走它，不再 `readSnapshots(cwd).find(...)`。超限、坏 JSON、缺标识的登记口径与全量读完全一致。
  - 新增 `readStoredSummaries(cwd, problems)`：用 `json_extract` 就地投影清单要用的十九个小字段，不读 body。`lib/hub.js` 的 `hubSnapshots` 改名 `hubSummaries` 并改读它；`hubFlowForWorkspace` 改走 `readSnapshot`。读不出来的行（坏 JSON、缺 `id` / `sessionId`）不进货架、只登记 `problems`，与 `readSnapshots` 一个口径——否则清单上会多出点开什么都没有的幽灵流程，计数也跟着虚高。
  - 两个踩到的坑：① brief 不能在 SQL 里截——SQLite 的 `substr` 按码点、JS 的 `slice` 按码元，含代理对时截断点差一个字符，清单与详情就对不上；截断统一留给调用方。② 「当前流程」那一栏的 brief 要完整原文，截断等于改需求，所以 `requirementFromRow` 单独算，不复用清单里那份截到 200 字的摘要。
  - 文档：`docs/development.md` 补上「读侧三条路径，各有各的范围」与清单只读摘要投影的说明；`lib/snapshot.js` 里「数据来源只有一处——`<cwd>/.dsh-flowgate` 下的库」这句过时注释改正（库早在整机 `~/dsh-flowgate`，`.dsh-flowgate/` 只剩 config / scope / ward / tmp）。
  - `npm test` 53 套全 PASS，`npm run check` 退出码 0（37 模块 / 175 条本地依赖 / 17 tools 8 routes / 2749 calls）。
## 0.3.49

- 改：结项证据不再写独立文件，改为存进流程状态，与 `finished` / `closure` 同一次事务落盘；新增第 17 个工具 `flowgate_evidence` 供清理前读回（T2）。原来结项分两步走：`commitStrict` 先把 `finished = true` 写进库，随后 `persistTerminalEvidence` 另写一份 `.dsh-flowgate/evidence/<id>.json`。第二步失败时只把 `flow.terminalEvidenceError` 挂进内存，**没有任何 saveFlow**，于是「证据没存上」这件事宿主一重启就消失，而 `hydrate` 又不把已结项流程读回内存，用户再也看不到这句警告；更糟的是清理会先尝试补写证据、失败就整批不删——磁盘满的时候恰好一条都清理不掉。
  - `lib/evidence.js` 重写（213 → 149 行）：删掉全部文件系统代码（`safeDirectory` / `safeFile` / `hasEvidence` / 草稿 `openSync(…,'wx')` / `fsyncSync` / `renameSync` / 读回核验 sha256）与 `dataRoot` 依赖，只留纯函数 `compactTerminalAcceptance` / `diffSummary` / `terminalIdentity` / `checksum`；新增 `EVIDENCE_LIMIT = 256 * 1024`、`buildTerminalEvidence(flow, ledger)` 与 `verifyTerminalEvidence(evidence, flow)`。
  - `lib/flow.js`：`captureTerminalAcceptance` / `ensureTerminalEvidence` / `persistTerminalEvidence` 三个函数合并成 `captureTerminalEvidence(flow, ledger)`，证据正文直接挂在 `flow.terminalEvidence` 上，跟着同一次 `commitStrict` 进库；读侧统一走 `terminalEvidenceOf(flow)`。
  - `lib/decisions.js`：结项与放弃两条路径都在 `finished` / `cancelled` 置位**之后**调 `captureTerminalEvidence`。这里踩过一个坑——最初把它写在 `if (flow.stage === 'S4')` 块内，那时 `finished` 还是 false，撞上 `buildTerminalEvidence` 的前置断言「只有已结项流程可以归档证据」，gatemode / subagents / host 三套一起红。
  - `lib/index.js`：清理不再补写证据（证据随流程行一起删），catch 文案从「请重新预览当前剩余记录」改成「一条都没有删除……请检查流程库所在磁盘的剩余空间与写入权限」——原来那句话在写失败时是错的，重试还是失败。
  - 新增 `flowgate_evidence`（`lib/index.js` 的 `evidenceTool`）：按 `flowId` 或当前会话读回结项证据并重算指纹。它必须回库读而不是读内存——已结项流程重启后根本不进 `this.flows`。返回里的 `sha256` / `bytes` 取自 `flow.terminalEvidence` 原文，不能取 `verifyTerminalEvidence` 的 `data`（那里把这两个字段剥掉了，宿主 schema 会当场报 `"value.sha256" is required`）。
  - `lib/write.js` 与 `lib/sqlite-store.js`：`STORAGE_CODES` 只剩 `storage-busy`；`storage-conflict` 连同 `revisions` WeakMap、`storageRevision` 属性、saveFlow 里的 expected 比对一并删除，版本号改为以库为准递增（按内存递增会让版本号回退，而清理用的 `identity.revision` 必须单调递增）。
  - 测试：`test/snapshot.test.mjs` 新增「结项证据跟着流程行走」——用生产函数组装证据、逐项篡改钉住 `verifyTerminalEvidence` 六条拒绝分支，并断言清理后证据随流程行一起消失、审计不动；`test/host.test.mjs` 新增三条 `flowgate_evidence` 用例（读回核验 / 按 id 读重启后的流程 / 读不存在时直说可能已被清理），原「结项时生成独立证据文件」改写为从库里读证据断言；`test/n08-persist-cache.test.mjs` 删掉版本冲突那条。
  - 文档：`docs/development.md` 的清理与证据说明按新结构重写，`docs/test-gaps.md` 的 T2 节把「已补上」与「仍缺」重新划界——只剩 `applyBestEffort` 一个真缺口。
  - `npm test` 53 套全 PASS，`npm run check` 退出码 0。

## 0.3.48

- 修：进程重启后的状态恢复补上测试钉住（T3），顺带修掉「流程库读不了时整个工作区哑掉」这个真缺口。`hydrate(cwd)` 是每个工具入口的第一句，它把 `readSnapshots` 的异常照原样往上传：库里读不出来时连 `flowgate_status` 都会在自己那句 `SERVICE.hydrate(cwd)` 上炸掉，用户问不到「为什么不能用」；抛点还在 `this.loaded.add(cwd)` 之前，于是这个目录永远不进「已载入」，每次调用都重来、都炸，只能重启宿主。同一个文件里对「读盘/写盘失败」本来有五套不同取舍，其中 `recoverGateRequest` 直接抛错、紧跟其后的冷恢复修补却用 `applyBestEffort` 并注明「这里抛错会让整个工作区起不来」——同一件事两种人格，且没有用例钉住任何一侧。
  - 统一的规则写进注释：判断类用途要抛（答不出「有没有这条流程」就不能猜，见 `start`）、装饰类用途只记账（重启后少一句提示不影响继续，见 `recoverGateRequest` 与冷恢复修补）、`hydrate` 本身不做判断。
  - `lib/index.js`：`hydrate` 的 catch 改走已有但不被它使用的降级路径——`recordLoadProblems(cwd, [storageReadProblem(cwd, error)])` + `return false`，不打「已载入」印记，修好目录后下一次调用自动重试、不必重启；成功分支末尾显式 `return true`（只靠自然返回 `undefined` 会被调用方的 `if (!this.hydrate(...))` 一律当成失败，冷启动守卫会把该拦的会话全放行）；新增 `storageReadProblem(cwd, error)` 统一文案，写明路径、盘上的流程没丢、修好之后不必重启；`recoverGateRequest` 改用 `applyBestEffort`；新增 `requireStorageReadable(service, cwd)`，接到 `requireFlowFor` 与 `flowgate_cancel`——`flowgate_cancel` 原来走 `service.get(sessionId)` 绕开了那道前闸，库读不了时会答「当前会话没有流程」，把「读不了」说成「没有流程」，用户转头就去开工；status 的 `loadProblems` 里 `reason` 描述补上 `read-error`。
  - `test/host.test.mjs` 新增五条用例：T3 两条（丢 `service` 实例、用同一份磁盘重新构造宿主再读——同一条流程 id、同一阶段、`scopeFrozen:true`、`scope.frozenAt` 等于 `scope.json` 的 `frozen_at`、文件清单逐条一致；再换第三个全新宿主确认读到的不是内存残留）、C1 两条（库读不了时 `flowgate_status` 仍回答并说清盘上没丢、此时不许把「读不了」说成「没有流程」）、C2 一条（冷恢复补记门禁时写不进去只记账、不抛，状态与门禁仍读得到）。
  - **没有做**：不加读失败重试冷却——实测证伪，冷却会让「权限恢复后立刻能读到」的既有用例失败，而冷却与「每次调用都重试」二者不可兼得，取后者；不改 `start()` 的行为（读盘失败照原样抛给上层），启动新流程仍要求库可读；不给 `hydrate` 加启动扫目录，仍是「谁先碰这个工作区谁就把它补上」；不把 `flowgate.sqlite` 换成内存兜底——环境坏了就如实说坏，不假装还能用。
  - 证据记进 `docs/verification.md` 的「T3 宿主进程重启后的状态恢复」，`docs/test-gaps.md` 里 T3 那一行与整节已删除，施工单第 5 节与 6.3 同步（T3 转 done、台账补一条）。
  - `npm test` 52 套全 PASS，`npm run check` 退出码 0（37 模块 / 176 条本地依赖）。

## 0.3.47

- 修：`run_code` 里的 Node IO 重新变成一条会被拦的通道，拒绝理由不再说成格式错误（T5）。`run_code` 是唯一一条守卫看不见目标的通道：`await import('node:fs')` 之后写哪个文件是运行时算出来的，pre-execute 拿不到参数。0.2.16 及以前用正则扫源码拦过，0.2.17（N01 重写工具转发语法，7f45718）把 `RUN_CODE_IO_HINTS` 与 `stripCodeNoise` 整块删了，拦截只剩「转发语法足够严格」这个巧合——解析器一放宽就静默放行，而且没有任何一条测试会变红；同时 `docs/development.md` 还在描述这道已经不存在的防线。
  - 新增 `lib/run-code-io.js`（第 37 个模块）：`bareCodeOf` 把可执行代码从源码里取出来（字符串、注释、正则字面量换空格），`ioTraceOf` 拿痕迹表扫一遍并回出 `{ label, index, line, column, text }`。痕迹表逐条沿用 0.2.0 那张表、一个字不改——它是实机验证过的（`fs.writeFileSync` 在 S1 阶段真的写出过文件），收紧或放宽都该有新的实测撑腰。
  - 剥离器重写：模板字面量只抹静态段，`${...}` 插值原样保留。0.2.0 那版把整个模板字面量替换成空串，插值里的 `require('fs').writeFileSync(...)` 跟着一起消失、痕迹表什么也看不到（旧核验报告里记着这个实测）。返回串与输入等长、换行位置不变，命中位置因此能直接换算回行列。
  - 判定顺序刻意放在转发解析**失败之后**：合法转发根本不经过痕迹表，所以剥离器即使误判，最坏也只是「一段本来就要被拒的代码，理由说得不够准」，不会误伤正常调用；反过来放到最前面，就得保证剥离器零误报，那是做不到的。
  - 拒绝文案单列一支 `nodeIoRejection`：明说「run_code 里不允许直接使用 Node IO / 子进程——它会绕过 scope 守卫（实测可以直接写出任意文件）」，给出位置、那一行原文、插入符与改法（改用 `read` / `ops_grep` / `ops_stat` / `write` / `edit`），诊断码 `node-io`，并点名命中的是哪一种写法。原来的说法是「开头不是 await 或 return await，前面还有别的语句」，调用方读到的是「改改写法再来」，于是会去改格式，甚至被引导着把 `require` 挪到别处再试。
  - `lib/guard.js` 的 `forwardingRejection` 在 `explainToolForwarding` 报错后先问 `ioTraceOf`，命中就走 `nodeIoRejection`，否则维持原来的四段式（诊断码是封闭集合）；`lib/runtime.js` 的 `HOST_MODULES` 与 `scripts/verify-layers.mjs` 的 `ALLOWED_EDGES` 同步登记新模块（`run-code-io` 只依赖 `revisions`）。
  - `test/guard.test.mjs` 新增两套：剥离器用例（插值里的 `require` / `fs.` 抓得到；字符串、注释、正则里的同名文字抓不到）与判定用例（九种写法逐一拒绝并核对诊断码、命中标签、位置与改法；三条历史 bug 回归——插值里的 IO 不许消失；四条放行回归——注释里的 `rmdir`、`// plan:` 首行说明、正常单调用不许被误伤；`ops_bash` 的 `rmdir` 命令文本不算痕迹）。放行回归比拒绝更重要，它们防的是「修一个漏洞、误伤一片正常调用」。
  - `docs/development.md` 的 `run_code` 段按实现重写：判定时机、剥离规则、插值保留的原因、痕迹表为什么一个字不改，以及 `node-io` 诊断码。
  - `npm test` 52 套全 PASS（`guard` 32/32），`npm run check` 退出码 0（37 模块 / 176 条本地依赖 / 2758 处引用）。
## 0.3.46

- 修：README 扫描上限并入 `lib/limits.js`，text 套件转绿（R25 遗留）。0.3.45 新增的 `readmeHeading` 在 `lib/profile.js` 里裸写了一个 20000，撞上 0.1.44 立的规则「宿主模块不许再写一份上限」，`test/text.test.mjs` 当场红；那一次没跑全量，于是红着发了一个版本。功能没坏（这条规则只是静态检查），但「全量测试绿」在 0.3.45 上不成立，而且两个 20000 分属两把尺子——一个是「用户能输入多少个字素」，一个是「我们愿意读多少字节来找 README 标题」——今天碰巧相等，调了一个另一个不会跟着动。
  - `lib/limits.js` 新增 `README_HEAD_BYTES = 20_000`，注释写明它与 `MAX_INPUT_CHARS` 数值相同纯属巧合、是两把不同的尺子，放在一起只为「宿主侧的魔法数字只在一个文件里」。
  - `lib/profile.js` 改为 `import { README_HEAD_BYTES } from './limits.js'`，`readmeHeading` 用 `slice(0, README_HEAD_BYTES)`。分层检查不受影响：`profile.js` 不在 `scripts/verify-layers.mjs` 的 `ALLOWED_EDGES` 表里，`limits.js` 也只依赖 `revisions` 与 `text`，不成环。
  - `test/text.test.mjs` 补三条断言：`profile.js` 必须从 `lib/limits.js` 导入 `README_HEAD_BYTES`、必须用常量截取而不是写死数字、常量是正整数——防止下一次再长回来。
  - `npm test` 52 套全 PASS（此前 51 PASS + `text` FAIL），`npm run check` 退出码 0。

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

