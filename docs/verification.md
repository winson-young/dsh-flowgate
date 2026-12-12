# 验证记录

[返回使用指南](../README.md) · [开发与维护](development.md#测试)

每节记录对应核验时的实际环境与结果。早期条目迁自原使用说明，表中的 AC / D 编号沿用当时验收项编号。当前操作方法以[使用指南](../README.md)为准，测试命令见[开发与维护](development.md#测试)。

**怎么读这份记录。** 每一节是一个时间点的快照，节内数字只对那一刻成立：测试套数与项数随用例增补逐节变大（758、760、763、799 …），彼此不同不是矛盾；「六个模块」是 `lib/ecosystems.js` 加入之前的说法，现在是七个，唯一来源是 `lib/runtime.js` 的 `HOST_MODULES`，不要照抄本节数字。**引用测试位置一律用用例标题，不写行号**——行号随用例增补必漂，标题不会；早期出现过的 `test/xxx.test.mjs:行号` 已按当前文件改成标题引用。要看当前值请直接跑 `npm test` 与 `npm run check`。

历史记录中的 `by: 'subagents'` 仅表明调用了子代理聚合入口；聚合报告通过、`blocking: 0` 或流程走完，均不能证明真实子代理成功执行并返回有效报告。下文原有结论保留，其证据范围受此限定。

## FG-23 S4 人工核验逐项确认（0.3.131，实机复测待完成）

下表是实机复测判据。请记录宿主和客户端实际加载的版本、对应的流程、报告、代码快照及结项回执。

| 核对场景 | 预期结果 |
| --- | --- |
| 手动与自动模式下提交含两条以上有效人工核验证据的 S4 报告 | 零项或部分签认时，未签认项不计通过，流程不能以「全部验收通过」结项。用户在结项区逐项确认后，账本才计入相应通过项，其余已有门禁判据仍须满足。 |
| 签认后重交不同的报告，或代码快照变化 | 两种情况下旧确认均不计入当前结项。用户须按当前报告及代码快照重新确认。 |
| 用户明确跳过测试 | 跳过独立记录为 `skipped`，未签认项保留原状。 |
| `unit` / `integration` 与 `visual` 对照 | 自动化验收仍按真实命令执行证据判定，视觉验收仍按真实宿主的测量证据判定，两类均无需逐项人工签认。 |

实机步骤与跟踪状态见 [FG-23](<../reports/flowgate-实机复测施工单-2026-12-11.html#FG-23>)。

## FG-12 评审越过记账（0.3.120，实机复测待完成）

| 核对场景 | 预期结果 |
| --- | --- |
| S3 带风险继续，或有报告及无报告时跳过 S3 | 快照、回执和审计随决定原子入库。带风险记 `by: 'risk'`，跳过记 `by: 'skip'`。记录当时的阻塞数和越过的具体评审事实。无报告跳过的 `reviewId` 与 `version` 为空。 |
| S4 通过、带缺口结项或跳过 | S4 回执并列报告验收结果与 S3 越过。第 7 版结项证据的 `closure.overrides` 保留 S3 越过事实，无越过时为 `null`。`review.blockingOverridden` 与越过的阻塞数一致。 |
| 宿主重启，或退回后提交新报告 | 重启后仍可读到合法的当前记录。评审依据失效后，当前状态、回执和证据停止引用旧决定，历史审计保留原决定。 |
| 第 2 代流程快照或第 6 版结项证据 | 当前快照为第 3 代、证据为第 7 版。旧快照拒载，旧证据拒验，原数据保留物理记录，无迁移。 |

实机步骤与跟踪状态见 [FG-12 工单](<../reports/flowgate-实机复测施工单-2026-12-11.html#FG-12>)。

## 测试报告的归位路径不再漏裁超长说明（2026-12-09）

对应修复提交：`ae31a1f`（0.3.85）。

**要证的问题。** `archiveDirectionPoints` 的正常归位路径对 `detail` / `excludeReason` 原样透传（TST-08 / TST-09 的后半）：50000 字的执行日志原样进快照，多条累积可顶穿 `SNAPSHOT_LIMIT`，下一次任何保存都报「状态体积超过存储上限」，不指明是哪一条；`excludeReason` 2000 字落盘，与手工路径的 400 字上限两套口径。

**怎么证。** 直接调 `archiveDirectionPoints`（0.3.85 探针）：

| 输入 | 修复前 | 修复后 |
| --- | --- | --- |
| result: pass，detail 50000 字 | 落盘 50000 字 | 落盘 2008 字（正文 2000 + 截断标记） |
| result: pass，excludeReason 2000 字 | 落盘 2000 字 | 不落（非环境受限要点没有该键） |
| result: excluded，excludeReason 2000 字 | 落盘 2000 字 | 落盘 ≤408 字 |
| result: pass，detail 传数字 | undefined | undefined（原有守卫不回归） |

**结论与范围。** 两条交件路径（手工白名单构造 / 子代理归位）对同一字段同一上限；`clampText` 语义为「正文 ≤ 上限 + 8 字截断标记」。只动归档层落盘口，不回溯改写存量快照；routes 与 supplement 入口经核查已有写侧校验，不再叠加。

## 门禁决定的枚举口径：脏值不再冒充「无需校验」放行（2026-12-09）

对应修复提交：`74789b1`（0.3.84）。

**要证的问题。** `gateValidation` 对白名单外的决定 `return null`，`passGate` 拿到 null 走 else 分支把阶段写成 passed——一个拼错的按钮值等于万能钥匙（FLW-08）；退回单 `trigger` 只查「是不是字符串」，脏值被摘要念出来（FLW-09）；`doc.decision.kind` 脏值让 decideDoc 幂等分支把脏值原样带回，S1 卡死（FLW-13）；`lastRollback.at` 是字符串时 `Date.now() - 'x'` 得 NaN，10 秒防重复退回失效（FLW-17）。

**怎么证。** 探针逐项喂脏值（`.dsh-flowgate/probe-fd06.mjs`，跑完即删）：

| 喂进去的 | 期望 | 实测 |
| --- | --- | --- |
| `gateMode: 'yolo'` | repairFlow 落 `manual` | 一致 |
| `doc.decision.kind: 'who-knows'` | 归一成 `null`（重新走批准） | 一致 |
| `doc.decision.kind: 'approve'` | 保留 | 一致 |
| `lastRollback.at: 'x'` | 整块置空 | 一致 |
| `lastRollback` 合法条目 | 保留 | 一致 |
| `gateValidation(S4, 'bogus')` | 抛「未知的门禁决定：bogus。只接受 pass / skip / accept-risk / accept-advisories。」 | 一致 |
| `gateValidation(S4, 'back')` | 放行（退回单另有校验） | 一致 |
| `gateValidation(S2, 'pass')` | 报「还没有提交开发摘要」 | 一致 |
| 退回单 trigger 'who-knows' | 整条剔除；reason 'made-up' 落默认 'user'；摘要「已退回 2 次」 | 一致 |

**结论与范围。** 门禁与退回的枚举全部收进 `lib/stages.js` 形状表（`GATE_DECISIONS` / `DOC_DECISIONS` / `GATE_REQUEST_KINDS` / `GATE_END_KINDS`）；读侧归一（`gateRequestOf` / `repairFlow` / `repairRollbacks` / `isEntry`），写侧不改；清单投影 `SUMMARY_READABLE` 加 stage 过滤。覆盖 FLW-08/09/10/11/12/13/16/17；FLW-14 与 FLW-19 已随 0.3.82 消失。

## 评审发现的 AC 归属：大小写漂移不再改变重做清单（2026-12-09）

对应修复提交：`b3b6005`（0.3.83）。

**要证的问题。** `decisions.js` 的 `classifyFinding` 用 `trim()` 后逐字符比对 AC 编号，`acceptance.js` 的 `normalizeAc` 是「合法 + 大写化」——同一个编号，写 `AC-1` 挂得上、写 `ac-1` 静默降级成建议，该进重做清单的缺陷从清单里消失。同批还核实 `canEnter` 全库零调用点（死代码）且其 `index <= 0` 分支把未知阶段放行（FLW-18）。

**怎么证。** 探针逐写法喂 `classifyFinding`（夹具：AC-1 / AC-2 声明在 scope，发现指向 scope 内文件）：

| 喂进去的写法 | 期望 | 实测 |
| --- | --- | --- |
| `ac: 'AC-1'` | 挂上，进重做清单 | 一致 |
| `ac: 'ac-1'` | 同上（大小写不改变归属） | 一致 |
| `ac: ' ac-1 '` | 同上（空白由 normalizeAc 收口） | 一致 |
| `ac: 'Ac-1'` | 同上 | 一致 |
| `ac: 'AC-9'`（未声明） | 仍降级成建议，不放水 | 一致 |
| `ac: ''` | 降级成建议 | 一致 |
| `canEnter` 导出 | 已删除，import 得 undefined | 一致 |

**结论与范围。** AC 归属判定全库只有一条口径（`normalizeAc`），两个入口（评审归属、验收证据）说同一句话；死代码连分支一起删除。落点 `lib/decisions.js`、`lib/flow.js`，检查 `test/rev06-ac-ownership.test.mjs`。不改变「对不上标准就降级建议」的既有语义，也没有把 AC 编号塞进阶段形状表。

## 快照字段形状归一：坏值不再悄悄进内存（2026-12-09）

对应修复提交：`bb8bfc4`（0.3.82）。

**要证的问题。** 冷恢复（`repairFlow`）过去只归一四个字段，`cancelled`、阶段状态、门禁状态、`scope.frozen`、`closure.kind` 原样进内存：脏值能造出「已结束但仍占位」的死锁、让门禁判定失明；枚举判断散在五个文件里各写各的字面量。

**怎么证。** 探针逐字段喂脏值，断言归一方向与拒载行为（`repairFlow(raw, repairs)` 第二参收集修复痕迹）：

| 喂进去的脏值 | 期望行为 | 实测 |
| --- | --- | --- |
| `preset: 'Strict'` | 就地规范成 `strict`，记 normalized | 一致 |
| `preset: 'turbo'` | 整份拒载（null），repairs 带 fatal | 一致 |
| `preset` 缺失 | 落 `fast` | 一致 |
| `gateMode: 'AUTO'` | 往严落 `manual` | 一致 |
| `cancelled: 'true'` | 规范成 `true`，走结项路径释放 scope | 一致 |
| `cancelled: 'yes'` / `finished: 1` | 整份拒载 | 一致 |
| `stage: 's2'` | 就地规范成 `S2`，产物不动 | 一致 |
| `stage: 'S9'` | 复位 S1，devChanges / snapshot / review / test / closure 全部作废 | 一致 |
| 阶段 `status: 'PASSED'` | 规范成 `passed` | 一致 |
| 阶段 `status: 'done'` / `gate: 'ok'` | 落 `pending`（往严：门禁重新确认） | 一致 |
| `accepted_with_gaps` | 在形状表里，不被洗掉 | 一致 |
| `scope.frozen: 1` | 落 `false` | 一致 |
| `closure.kind: 'PASSED'` / `'somehow'` | 前者规范、后者拒载 | 一致 |
| 干净快照 | 零修复痕迹 | 一致 |

另两条：静态守门断言「枚举字面量数组只许出现在 stages.js」（`test/snapshot.test.mjs`）；`test/snapshot.test.mjs` 19 项全过、全量套件全 PASS、`npm run check` 通过。

**结论与范围。** 存量已落库的坏值在下次冷恢复时被就地修正并留下 `snapshot.repaired` 审计痕迹；修不好的整份拒载并在载入问题里点名。FG-T01 教训的延续：单跑测试务必走 `npm run test:<名字>`——本轮直跑 \`node test/snapshot.test.mjs\` 曾把测试残留的 trigger 写进真实 home 的库（已清理）。

## 测试的单跑与全量走同一条入口：十七套套件曾往真实 home 写库（2026-12-09）

对应修复提交：`88ad014`（0.3.81）。

### 要证的问题

测试用的流程库整机只有一个（`lib/sqlite-store.js` 的 `storeRoot()` 只认 `DSH_FLOWGATE_HOME`），而入口有三条：全量 `npm test`、单跑 `npm run test:<名字>`、并发 `test:concurrency`。此前 52 条 `test:*` 里 26 条直连套件（`node test/x.test.mjs`），这些入口不注入隔离目录；隔离逻辑还在 `scripts/run-tests.mjs` 与 `scripts/node-test.mjs` 各写了一份，直跑这一条路一份都没有。

要证三件事：单跑不再碰真实 home；隔离只剩一份实现；入口分裂被守门检查钉死，不再回潮。

### 怎么证

先把 HOME 与 USERPROFILE 指到一个空目录、清空 `DSH_FLOWGATE_HOME`，逐个单跑 22 个直连套件，看谁在那个空目录之外建出了 `flowgate.sqlite`；改完之后用同样的方法复跑，再逐套核对真实 home 有没有多出文件。

### 实跑

| 检查 | 结果 |
| --- | --- |
| 改之前逐个单跑 22 个直连套件 | 十七套在真实 home 里建出 `flowgate.sqlite`：gatemode / subagents / subagents-test / n08 / n11 / n12 / r1 / r16 / r17 / r18 / r19 / r20 / r21 / r24 / wait-setting / grill-wording 等 |
| 自补隔离块的套件 | 7 个套件写了 5 种「没注入就自己造一个」的写法（host / output / snapshot / hub-registry / integration / subagents-guard / r23-soft-inject） |
| `scripts/test-env.mjs` | 新增：`allocateSuiteHome` / `releaseSuiteHome` / `enterSuiteHome`，隔离的唯一实现，临时目录前缀 `flowgate-suite-` |
| `scripts/run-tests.mjs` | 套件命令直接写在清单里；新增 `--only <名字>` 与 `--list`，`--only` 只筛清单，隔离与判定与全量共用同一份代码；名字拼错退出 2 |
| `scripts/node-test.mjs` | 删掉自己那份分配与清理，改调 `test-env.mjs` |
| `package.json` | 58 条 `test:*` 统一改成 `node scripts/run-tests.mjs --only <名字>` |
| `scripts/verify-test-entry.mjs` | 新增并接进 `npm run check`：`test:*` 必须经 run-tests、`--only` 名字必须是真实套件、套件与单跑入口双向对齐、`test/*.test.mjs` 不许有自补隔离块；自检 4 种反例全部抓到 |
| 改之后单跑 gatemode / text / acceptance / host / output / snapshot | 六套全部 exit 0，各自分配的目录跑完即删，真实 home 一个文件都没多 |
| 显式指定 `DSH_FLOWGATE_HOME` 单跑 | exit 0，该目录保留（调用方显式给的目录归调用方所有，排障要留材料） |
| `--only textt` | exit 2，stderr 为「未知套件：textt。用 --list 看有哪些。」 |
| `npm test` | 59 套全部 PASS |
| `npm run check` | 通过：40 模块 / 183 条本地依赖 / 58 个不变量编号 / 63 条 npm 脚本 / 59 个套件 |

### 结论与范围

- 结论：单跑、全量、并发三条路共用同一个入口与同一份隔离实现；「拼错名字」不再等于「零套通过」。测试不会再往用户日常那台工作台里写流程行。
- 范围：只收口入口与隔离，不动套件内部的 cwd 隔离与 `judge()` 的判定口径；`docs/verification.md` 里历史条目的命令记录保持当时原样。
- 新增不变量 G73 把这条口径钉住：`test:*` 必须走 run-tests，隔离目录只从 `test-env.mjs` 分配。

## 删掉旧数据兼容层：只认当前代，不留墓碑（2026-12-09）

对应修复提交：`838c0ad`（0.3.80）。

### 要证的问题

项目口径已经明确「不需要兼容旧数据」，但代码里还留着四处为旧数据准备的翻译层：`lib/snapshot.js` 的 `STEPS` 迁移链（`v0ToV1` / `v1ToV2`）、`lib/events.js` 的 retired 三态（48 现役 + 3 下线）、`lib/guard.js` 的 `readRuleVersion` 读取规则版本、以及 `lib/evidence.js` 的旧格式结项证据。这些层的共同代价是：每个新字段都要在读取侧多回答一次「这是旧格式没有，还是写坏了」，而猜错的方向永远是把坏值抹平成正常值。

要证三件事：删掉之后当前代数据照常读写；旧代数据被明确拒绝且说得清原因；没有残留的兼容分支在别处偷偷兜底。

### 怎么证

逐个模块核对代码与消费点，再用既有测试套件回归。迁移链的删除由 `test/snapshot.test.mjs` 的「冷恢复只认当前代」用例锁定：种一条没有版本号的旧快照、一条当前代、一条未来版本、一条坏 JSON，只有当前代被载入，其余三条进 `problems`。

### 实跑

| 检查 | 结果 |
| --- | --- |
| `lib/snapshot.js` 迁移链 | 已删；`migrateSnapshot` 只比对代数，低代报 `stale-version`、高代报 `future-version`，文案说明「本项目不兼容旧数据」 |
| `test/snapshot.test.mjs` | 17 项通过；冷恢复只载入当前代那一条，`problems` 里依次是 `bad-json` / `future-version` / `stale-version` |
| `lib/events.js` retired 三态 | 已删；65 条登记全部为现役，`assertEventName` 只回答「有没有登记」 |
| `node scripts/verify-events.mjs` | 通过：65 个事件全部有写入点，源码里出现的名字全部在表里 |
| `test/events.test.mjs` | 8 项通过；读取侧遇到表外名字标 `unknown`，不再有 `retired` 态 |
| `lib/guard.js` 读取规则版本 | 已删；评审读取入口只剩一套判据（单文件读取 / 批量读取 / 只读 shell 打印） |
| `test/review-read-entry.test.mjs` | 7 项通过；三种入口给出同一个答案 |
| `lib/evidence.js` 格式版本 | 1 → 2；旧证据验签直接回「证据格式版本不匹配」 |
| `test/host.test.mjs` 残缺快照用例 | 夹具补上 `schemaVersion: 2`（不带版本号即不载入），557 项全部通过 |
| `test/concurrency.test.mjs` 夹具 | 同样补 `schemaVersion: 2`；此前直接 `saveFlow` 写出的行没有代数，改完读侧后子进程读不到，专项 11 项报错——这是夹具缺代数，不是并发逻辑坏了 |
| `lib/sqlite-store.js` 写侧防御 | `saveFlow` 落库前校验 `schemaVersion` 为整数，缺失抛 `storage-invalid`：读侧严格之后，漏盖代数的写会变成「写进去、读不回来」的静默消失，这条把它前移到写侧当场失败 |
| `npm test` | 59 套全部 PASS（删掉 `r22` 迁移套件后基数 58 + publish） |
| `npm run check` | 通过：40 模块 / 183 条本地依赖 / 57 个不变量编号 |

### 结论与范围

- 结论：全库只剩一套数据形状。旧代快照、下线事件名、旧格式证据一律拒绝并说明原因，不静默降级；`repairFlow` 仍是唯一的脏值清洗点，但它清的是「坏值」，不再假装那些值是「旧格式」。
- 范围：本次不涉及存量数据迁移（口径本来就不需要）；盘上已有的旧代快照会从列表里消失并登记在 `problems` 里，需要留档的请先备份。
- 新增不变量 G72 把这条口径钉住：不保留旧数据兼容层。
## 交件报告的字段形状：写错字段名的后果从「静默未覆盖」改成「当场退回」（2026-12-09）

对应修复提交 `45fb14b`（0.3.79）。

### 要证的问题

「判定 / 交付 / 流转」三链路上凡是需要枚举的字段，此前只有宿主的 JSON schema 挡在门口，插件自己一处都不查：测试要点把结果写进 `status`（那是旁边 `acceptance` 数组的字段名）、评审角度把 `coverage` 写成 `Uncovered`、`findings` 写成对象、验收证据的 `viewport` 写成 0×0 —— 这些都走完了交件，被归档层换成「未覆盖」或静默清空，用户看到的是「这条没测」，而不是「这条填错了」。要证的是：形状错误在交件期整份拒绝、说清哪个字段哪种写法，且判定在归一之前读原始值。

### 怎么证

用探针直接调用判定层与归一函数（绕过宿主 schema，证明插件自己不再依赖 schema 兜底），逐条比对返回的拒绝原因与人话文案。探针在 `.dsh-flowgate/probe-fd.mjs`，跑完即删，不提交。

### 实跑

| 输入 | 结果 |
| --- | --- |
| `points[]: { status: 'pass' }`（该写 result） | 整份拒绝：`把结果写在了 status 字段（现在是「pass」）…测试要点用 result` |
| `points[]: { point: '…' }`（漏 result） | 整份拒绝：`没有 result 字段。每个要点都要写 result：pass / fail / uncovered / excluded。` |
| `points[]: { result: 'ok' }` | 整份拒绝并回显原值：`的 result 写成了「ok」，只认 pass / fail / uncovered / excluded。` |
| `points[]: { result: ' PASS ', extra: { deep: 'y' } }` | 归一为 `result: 'pass'`，`extra` 不再落盘（白名单构造） |
| `angles[]: { coverage: 'Uncovered' }` | 判定仍是 `uncovered`，`coverageRaw: 'Uncovered'` 留痕，`executionError` 保留 |
| `angles[]: { findings: 'nope' }` | 整份拒绝：`第 1 个角度的 findings 必须是数组，现在是 string。没有发现就写空数组 []。` |
| `angles[]: { suggestUpgrade: 'true', verdict: 'Blocking' }` | `suggestUpgrade: true`；`verdictConflict: { declared: 'Blocking', derived: 'pass' }` |
| `findings[]: { line: 'abc' }` | `line` 落盘为 `undefined`，不再以字符串进快照 |
| `acceptance[]`：`probe.exitCode: 0`、`citations[].line: 0`、`measurements[0].right < left`、`viewport: { width: 0 }` | 交件期报四条：`acceptance[0].probe.exitCode`、`acceptance[1].citations[0].line`、`acceptance[1].measurements[0]`、`acceptance[1].runtime.viewport` |
| 干净输入 | `evidenceShapeProblems` 返回 `[]` |
| `excluded` 缺 `excludeReason` 与 `probe` | `AC-1 缺少 excludeReason（环境限制原因）、probe（探测记录：命令、退出码、报错原文）` |
| AC 声明 unit、证据交 manual | `AC-1 的证据方法 manual 与 AC 声明的方法 unit 不一致` |
| 评审阶段（S3）交 `excluded` 证据 | 明确报「只有测试阶段能声明环境受限」 |

### 结论与范围

- 结论：测试要点、评审角度、验收证据三处的形状错误都在交件期整份拒绝并点名写法；归一与判定共用 `normalizeEnum` 一份口径；归档层仍保留降级能力，但「没测」与「填错」的说明已分开。
- 范围：只覆盖 `flowgate_review` / `flowgate_test` 的 `execute` 入口与子代理聚合入口；宿主 schema 是否执行 `additionalProperties` 仍未实测，本方案不依赖它。存量报告不回溯改写、不重新冻结，只在展示层提示原文写法。
- 验证：`npm test` 全量 PASS，`npm run check` 通过（40 模块 / 184 条本地依赖 / 56 个不变量编号 / 3104 处引用）；`test/acceptance.test.mjs` 新增 5 条用例，验收 79 项；`test/client.test.mjs` 200 项。

## 「本次不设验收项」写没写清，体检、复核与账本说的是同一句话（2026-12-09）

对应修复提交 `3608917`（0.3.78）。

### 要证的问题

0.3.77 的工作区里，零验收项的流程只要在 `out_of_scope_explicitly` 里写一句「无需验收项」，就能通过 S1 体检：`noAcceptanceReasonOf` 把识别到的标题整段剥掉，剥空了就回退到原句，于是标题自己成了理由，返回 `blockers=[]`；自动确认复核与确认文档读的是同一个函数，也跟着放行。到了 S4 账本是 0 条，没人能解释这次为什么不需要验。反方向同时出错：写全了「这次不需要验收项：只改文档」反而报「也没写理由」，因为识别式不认这几种说法。

要证的是三件事：只写标题必须被拦、换几种常见说法要认得出来、以及同一份判定要贯穿 S1 / 自动复核 / 补录重算 / 冻结前重算 / S4 账本五处。

### 怎么证

- 判定只有一处：`noAcceptanceDeclarationOf`（[lib/acceptance.js:636](../lib/acceptance.js#L636)）把「有没有这句话」与「这句话说清了没有」拆成三态；无分隔符一律 blank。`noAcceptanceReasonOf` 只是它的薄封装（[lib/acceptance.js:655](../lib/acceptance.js#L655)），所以六处下游不改判断式也会跟着变严。
- 消费点：S1 交件与自动确认用同一份声明（[lib/flow.js:1303](../lib/flow.js#L1303)）；补录后重算把结论写回但不阻断（[lib/decisions.js:2165](../lib/decisions.js#L2165)）；冻结前重算再判一次（[lib/decisions.js:2585](../lib/decisions.js#L2585)）；账本把豁免带进结项证据（[lib/acceptance.js:1319](../lib/acceptance.js#L1319)、[lib/evidence.js:149](../lib/evidence.js#L149)）。
- 展示层回答「为什么 0 条」：待冻结卡新增区块，理由为空时明说没写（[lib/client.js:3326](../lib/client.js#L3326)）；S4 账本 0 条时补一句豁免理由；确认文档不再把空理由渲染成空段落（[lib/index.js:2566](../lib/index.js#L2566)）。

### 实跑

探针（0.3.78 工作区，直接调用 `noAcceptanceDeclarationOf` 与 `scopeReadiness`，enforce 打开、命令与文件清单为空）：

| 输入条目 | 三态 | S1 体检 |
| --- | --- | --- |
| （没有这条声明） | absent | 拦：`no-ac-without-reason`，fields=`out_of_scope_explicitly` |
| 无需验收项 | blank | 拦，fields=`out_of_scope_explicitly[0]` |
| 无需验收项： / 不需要验收项：（空白）/ 本次不设验收项：（全角空格）/ 不设验收项:  / 不用验收项： | blank | 拦，同上 |
| 无需验收项（只改文档） | blank | 拦：括号里的内容不算理由，提示补分隔符 |
| 这次不需要验收项：只改文档 | declared，reason=只改文档 | 放行 |
| 不需要验收：只改文档 | declared | 放行 |
| 无验收项：只改文档 | declared | 放行 |
| 本条不需要验收项：只改文档 | declared | 放行 |
| 不需要验收项：这次只改文档，没有可执行行为 | declared | 放行 |
| 两条：第一条只写标题、第二条写了理由 | declared（取第二条） | 放行 |
| 两条都只写标题 | blank（点名第一条） | 拦 |

- `npm run test:acceptance` → 74 项通过（新增三态表、S1 拦截并点名、账本与确认文档三条用例）。
- `node test/client.test.mjs` → 200 项通过（新增两条：待冻结卡展示理由；只写标题按缺口处理且不渲染成「理由：」）。
- `npm test` → 全量 PASS；`npm run check` → 通过（40 模块 / 119 文件 / 18 tools 10 routes）。

### 结论与范围

三态判定把两个方向的错都收进同一处：空话不再换得到一条没有证据的流程，换说法也不再被判成没写。范围限定在零验收项的豁免声明；有验收标准时这条理由不生效（体检只留一条 note，验收以清单为准）。存量流程不回溯改写、不重新冻结，界面只在展示层标注当时有没有写理由。真实桌面走查（S1 批准拦截 → 补齐后放行 → S4 账本 → 结项证据）尚未执行。

## 验收标准缺 when / then 在 S1 就拦下，S1 与 S4 并到同一个判定（2026-12-09）

### 要证的问题

0.3.76 的工作区里，一条只声明了验证方法、没写触发条件（`when`）或预期结果（`then`）的验收标准，S1 交件返回 `blockers=[]` 与 `risks=[]`，能一路批准到开发，直到 S4 账本才被标成未覆盖。同一份清单在「批准」和「收货」两处得到不同结论——要证的是这两处现在说的是同一句话，而且缺口在批准前就能点名到「哪条 AC、缺在哪个字段」。

根因有两层：`scopeReadiness` 只查 id 缺失或重复、验证方法、核验步骤，从没读过 `when` / `then`；而 `normalizeCriteria` 会拿 `when` / `then` 拼出 `procedure` 兜底，于是缺字段的条目连 `ac-without-procedure` 都不报——体检看到的是「填全了」。

### 怎么证

- 判定只有一处：`criterionGaps`（[lib/acceptance.js:176](../lib/acceptance.js#L176)）读原始字段，且发生在 `normalizeCriteria` 之前。先规范化再判会把「缺 when」洗成「有步骤」，这是这次必须绕开的顺序陷阱。
- 四个消费点并到同一判定：S1 交件与自动确认复核走 `scopeReadiness`（[lib/acceptance.js:627](../lib/acceptance.js#L627)）；补录命令后的重算把 `blockers` 一并写回但不阻断补录本身（[lib/decisions.js:2165](../lib/decisions.js#L2165)）；冻结前重算 `blockers` 非空则拒绝冻结并把缺口带回草稿，冻结成功时清空（[lib/decisions.js:2585](../lib/decisions.js#L2585)、[lib/decisions.js:2628](../lib/decisions.js#L2628)）；S4 账本（[lib/acceptance.js:1300](../lib/acceptance.js#L1300)）。
- 阻塞项带 `acs` 与 `fields`，用户看到的不是「有几处问题」，而是「AC-3 的 `acceptance_criteria[2].when` 没写」。
- 展示层不再留白：门禁卡片新增「验收方案阻塞项」区且未清时不提供接受按钮（[lib/client.js:2264](../lib/client.js#L2264)、[lib/client.js:3328](../lib/client.js#L3328)）；预览清单与 S4 验收表把空字段写成「未填写」；确认文档表格同样（[lib/requirements.js:96](../lib/requirements.js#L96)）。

### 实跑

探针（0.3.77 工作区，直接调用 `scopeReadiness`，命令清单为空）：

| 输入 | blockers | 点名字段 |
| --- | --- | --- |
| 完整对照（when / then / method / procedure 齐全） | 无 | — |
| 删 `when` | `ac-without-when` | `acceptance_criteria[0].when` |
| 删 `then` | `ac-without-then` | `acceptance_criteria[0].then` |
| `when` 填三个空格 | `ac-without-when` | `acceptance_criteria[0].when` |
| `then` 填制表符加空格 | `ac-without-then` | `acceptance_criteria[0].then` |
| `when` / `then` 都缺、也没写 procedure | `ac-without-when`、`ac-without-then`、`ac-without-procedure` | 三个字段各一条 |
| `when` / `then` 齐全、只缺 procedure | `ac-without-procedure` | `acceptance_criteria[0].verification.procedure` |

- `npm run test:acceptance` → 71 项通过（新增两条用例：缺 when / then 或只填空白的条目在 S1 就是硬阻塞；S4 账本与 S1 体检用同一个判定）。
- `npm test` → 60 套全部 PASS（含 `host` 557 项、`client` 198 项、`client-dom`、`integration` 54 项、`gatemode` 32 项）。
- `npm run check` → 退出 0：40 个模块指纹一致、119 个文件语法通过、18 tools / 10 routes、不变量索引 55 个编号全部登记。

### 结论与范围

S1 批准前与 S4 收货时对「这条验收能不能核对」用的是同一个判定，缺口在批准前就能点名到字段，且只填空白不算填了。修复提交 `754f818`（0.3.77）。

范围限制：以上是源码与自动化验证。真实桌面里「阻塞项区在门禁卡片上的实际显示、接受按钮确实不可点、补齐后能正常批准」尚未实机复测，留待下一轮桌面验收。历史快照不回填——升级前已冻结的流程里，缺字段的条目仍按 S4 账本标未覆盖并给出字段路径，不追溯拦批准。

## 补录闭环四处断点修复，评审读取入口并入口径（2026-12-09）

### 要证的问题

一次真实桌面流程（0.3.72，严格档）在 S1 增补轮反复点批准都失败，报「这些命令是补进清单的，但没有任何 unit / integration 验收标准在 verification.commands 里引用它们」，并且提示用 `flowgate_supplement` 挂上去。照做时这一步自己被守卫拒掉；改用重写对齐确认，又被判「验证步骤写着要改 scope 之外的文件」。四条断点串在同一条「命令被拒 → 补录 → 批准」的路径上，任意一条没修，用户点批准都只会看到同一条报错。

要证的是：这条路径上每一环都真的能走通，而且走不通时给出的提示指向的路本身可执行。

### 怎么证

- 通道登记：`flowgate_supplement` 与 `flowgate_commands`、`flowgate_allow_tool` 同列进 `PASSIVE_TOOLS`（[lib/guard.js](../lib/guard.js)）。它只改流程状态、不碰项目磁盘，是否生效仍由用户在门禁上决定。
- 提示指错方向：`unregisteredToolDenial` 对 `flowgate_` 前缀的未登记工具改说「插件漏了一条登记，让用户升级或修复，不要重试、不要绕路」，不再教 Agent 去申请只读豁免——流程工具本来就不接受豁免。
- 「不补」是终态：`declineScopeCommands` 在移出 `pendingCommands` 的同时摘掉 `scopeCycle.requests` 里的同名项（两种写法都认），与 `trimScopeCommands` 的清理口径一致。不摘的话下一轮体检仍从申请单读出这条命令：在清单里报「没人作证」，不在清单里报「补进来的命令不见了」，再点一次「不补」也清不掉。
- 解冻态也能收回：`trimScopeCommands` 在 scope 未冻结时改走 `trimDraftCommands`，收回待批准草稿里的命令，不再抛「scope 还没冻结」。缺口不在收回时重算——批准那一刻会按新清单重新体检，两处口径分叉更糟。
- 动词归属：`procedureOutsideScope` 先判否定句，再按「路径到动词的字符距离」取最近的一个动词判归属。执行类动词（跑、执行、检查、核对、重打…）不再算变更，于是「改了 lib 模块之后先用某脚本重打指纹」不会被判成要改那个脚本。

### 实跑

- `npm run check` → 退出 0，40 个模块指纹一致。
- `npm test` → 60 套中 58 套 PASS。`output` 与 `concurrency` 两套 FAIL，均为本机沙箱禁止起子进程（`spawn EPERM`）：`output` 的「真流水」用例要真跑一次 `node --test` 读它自己的输出，`concurrency` 的六条要两个真子进程用栅栏文件对齐。两条都与本轮改动无关，在允许 spawn 的环境里应重跑。
- 新增 [test/review-read-entry.test.mjs](../test/review-read-entry.test.mjs)（8 项）与 [test/scope-supplement.test.mjs](../test/scope-supplement.test.mjs)（3 项），接入默认链路为 `read-entry` 与 `supplement` 两套；`test/host.test.mjs` 新增 G69-1、G69-2 两条（「不补」连申请单一起清空、解冻态收回改草稿清单）；`test/review-plan.test.mjs` 新增 G68（规则版本 2 的缺口带原因，老流程形状不变）。
- 评审读取入口：单文件读取、批量读取、只读 shell 打印三种入口同一判据，此前只认后两者。缺口逐条写明缺在哪一步：这一轮没读过、打不开、只看了文件属性、读到的是别处的同名文件、只在上一轮读过、读取方式还没被认出。规则按流程创建时的 `readRuleVersion` 分支，升级前已在跑的流程判定与提示保持原样。

### 剩下什么

- 未做真实桌面交互复测：上面证的是代码与回归层，不证明在真实门禁上点批准能一次过。
- `output` 与 `concurrency` 两套在本机跑不了，属环境限制，不是结论。
- 补录闭环的修复由代码核对定位（`declineScopeCommands` 那条尤甚），复现证据记在[施工单](../reports/flowgate-实机实测施工单-2026-12-08.html)的 FG-04 至 FG-07。

## 界面断言一键可跑，历史详情行的键盘入口修正（2026-12-08）

对应修复提交 `151cea3`（0.3.71）。

### 要证的问题

[截图脚本](capture-ui.mjs) 需要能新建标签页的 CDP 浏览器，DSH 桌面端（Electron）的 `PUT /json/new` 返回 HTTP 500，于是「跑一次界面断言」长期要靠人手起浏览器。同时脚本里 `openAndInspectDetail` 仍把焦点打到 `.fg-flow-row`，而该节点早已改成容器（`lib/client.js` 的注释写明「整行不再是按钮」），可聚焦的是里面的 `.fg-flow-row-main`。

### 结果

| 项 | 结论 | 证据 |
| :--- | :--- | :--- |
| 一键运行脚本 | 已落地 | 新增 [run-ui.mjs](../scripts/run-ui.mjs)：探测 9229，空闲则拉起 headless Chrome/Edge，跑完关掉本次实例；复用他人实例时只读不关。默认依次找 Chrome、Edge，可用 `--browser` / `FLOWGATE_BROWSER` 指定，`--cdp` 直接复用已有端点，`--clean` 跑完删用户数据目录 |
| 旧断言修正 | 已修正 | `docs/capture-ui.mjs` 的 `openAndInspectDetail` 由 `.fg-flow-row` 改为 `.fg-flow-row-main`；修正前 30 个 workspace 场景全部抛 `Error: Focus failed` |
| 全量断言 | 通过 | `node scripts/run-ui.mjs --verify-only`：180 个场景、310 次布局快照、824 项检查，`failedChecks` / `errors` / `overflows` / `layoutIssues` 全为空，`originalTabsPreserved: true`，退出码 0。环境 Node v24.22.3、Chrome 158.0.8127.108 |
| 原有检查 | 通过 | `node scripts/check-syntax.mjs`（117 个文件）、`node docs/verify-layout.mjs --self-test`（25 项）、`node scripts/stamp-revisions.mjs --check`（40 个模块）均退出 0 |

### 限制

以上仍是 `file:` 预览加载源码组件与模拟接口，不证明真实 DSH 已加载改动；本轮的自动化也不覆盖「在真实门禁上点按钮走完四阶段」。市面上面向 dsh 的测试插件（如 DSH-Test-Plugin、dsh-plugin-browser）测的是 `dsh web` 页面，对桌面端 `dsh-app://app/` 窗口不适用。

## 没人依赖的命令可以就地收回（2026-12-08）

### 要证的问题

命令清单此前只增不减：`flowgate_commands` 只有 `supplement` / `decline`，`appendScopeEntries` 明写「禁止删除或替换已冻结条款」。S2 才发现某条命令用不上时，Agent 只剩一条路——退回 S1 把整份需求文档重写一遍换一份更窄的清单，S2/S3/S4 已有产物一起作废。命令数还有硬天花板 `over-broad-command`（`Math.max(8, 可执行验收标准数 × 2)`），只加不减的清单迟早顶到它。

要证的是：收回一条没人依赖的命令，能不能不走需求分析那一趟，同时不削弱「授权只能由用户给」这条底线。

### 怎么证

- 判据由系统算：`trimScopeCommands`（[lib/decisions.js](../lib/decisions.js)）只接受落在 `scopeOwnership` 的 `idleCommands` 里的命令，也就是「没有任何验收标准的 `verification.commands` 引用它」。申请方自报的一律不采信，与 `fileAttestationOf` 同一条规矩。
- 被引用的命令删不掉：逐条 `commandOwnersOf(criteria, command)` 找出谁在引用它，有就整批拒绝，报「AC-1 靠它产出证据」。要收回得先改那条验收标准的 `verification.commands`——那是需求变更，本来就该回 S1。
- 不退回、不作废产物：走 `commitFrozenScope` 重写 scope.json、归档上一版凭据、`frozenAt` 用 `Math.max(Date.now(), previousAt + 1)` 保持单调递增，流程停在原阶段。
- 被收回的命令同步从 `scopeCycle.requests` 与 `pendingCommands` 里清掉，否则 `supplemented-command-dropped` 会误报「补进来的命令不见了」。
- 事件分两条：`scope.command_trimmed`（detail 带 `commands` / `by` / `remaining`）与 `scope.command_assigned`。合成一条，事后就看不出这份清单是被收紧过还是被放宽过。

### 实跑

- `node scripts/node-test.mjs test/integration.test.mjs` → 54 项全通过。新增的用例「收回一条没人依赖的命令授权：就地重新冻结，不退回 S1」走完整链路：批准冻结 → 删被引用的那条被拒且清单不变 → 删没人依赖的那条成功 → 阶段仍 S2、`frozenAt` 递增、事件与盘上 `scope.json` 都跟着变。
- `node --test test/client.test.mjs` → 195 项全通过。「只有没人认领的那条命令给出收回入口」这条断言界面上确实只有一个按钮，点下去发的是 `trim-scope-command` 且只带那条命令。
- `npm test` → 58 套全 PASS；`npm run check` → EXIT=0（40 模块 / 182 条本地依赖 / 18 tools 10 routes / 68 事件）。

### 剩下什么

- 只做命令侧。文件清单没有收回通道：多授权一个文件写不了什么，多授权一条命令能跑任意脚本，两者的风险不对称。
- 判据是「有没有验收标准引用它」，不是「这条命令还有没有用」。一条被引用的命令即使实际不再需要，也删不掉——要先改那条验收标准。
- 甲组② 的字段级指纹与单向棘轮仍然不做，理由已写进 [原则表](principles.md)：它的前提（收窄总是安全的）被 S2 自动放行判据证伪了。

## 清单从验收标准长出来（2026-12-08）

### 要证的问题

0.3.58 把用户要核的那一屏换成了功能清单，但「改哪些文件、跑哪些命令」仍是两份平铺清单。用户既看不出某一项为哪条验收标准服务，也判不了它宽了还是窄了——他上一轮的原话是「谁会管文件改多少、命令用多少」。于是这两份清单事实上没有人审：Agent 写多宽，用户就批多宽。

要证的是：这两份清单能不能从验收标准推导出来，让「没人认领」的条目自己露出来，而不是让用户逐条判断。

### 怎么证

- `lib/acceptance.js` 的 `normalizeCriteria` 支持 `verification.files`（与 `verification.commands` 对称），`fileAttestationOf` 先看声明、再回落到 procedure 的自然语言匹配。
- `scopeOwnership(criteria, files, commands)` 返回 `{ orphanFiles, idleCommands }`：答不上「为哪条验收标准服务」的文件与命令。测试文件豁免——它是验收标准的执行载体，已经出现在 `verification.commands` 里。
- 结论**不进 risks**：S1 的 risks 是「接受缺口，还是退回去改」的二选一，而这件事该由 Agent 自己改。第一版做成 risks，15 套测试当场打红（每份老夹具多一条缺口、交件被退回）。改由 `ownershipLines` 交回 Agent：`flowgate_status` 的 S1 段与 `flowgate_doc` 交件回执各念一次。

用例：

- `test/acceptance.test.mjs` 的「文件清单里没人认领的文件被单独列出来，测试文件豁免」与「命令清单里没人认领的命令被单独列出来」。
- `test/client.test.mjs` 的「S1 文档卡默认展示复述和文件、命令、验收清单……」与「快捷文档：弹窗先展示复述和清单，再展开技术细节里的文件与命令」里的归属与计数断言。

### 实跑

- `node scripts/node-test.mjs test/acceptance.test.mjs` → 61 项，0 失败。
- `node scripts/node-test.mjs test/client.test.mjs` → 195 项全通过。
- `npm test` → 58 套全 PASS；`npm run check` → EXIT=0（40 模块 / 182 条本地依赖 / 18 tools 10 routes / references 2942 calls）。

### 剩下什么

- `verification.files` 是 Agent 声明的，系统只核「有没有人认领」，不核「声明得对不对」：一条验收标准说要改 `src/a.ts`、实际要改的是 `src/b.ts`，系统看不出来——它只知道这两个文件各自有没有主人。
- procedure 的自然语言反推仍然会漏抽，所以声明是主路；不声明就等于没人认领，会被交回 Agent。
- 不给用户「删掉这一项」的按钮：他判不了宽窄，该问的是系统为什么这一项在清单里。

## 真实 DOM 下的组件测试（2026-12-08）

[测试缺口](test-gaps.md) 里 T1 是清单表上最后一条：「没有真实 DOM 下的组件测试」。组件测试跑在 `react-test-renderer` 上，`document` 是手写的桩，于是「弹窗真的开在浏览器顶层」这件事从来没有被任何检查看过。本节是补上它的证据，也是**这条结论的边界**。

### 要证的问题

桩能证的只有「代码调了某个名字的方法」：`showModal()` 之后 `open` 是测试自己赋的 `true`，`focus()` 只记下「谁被调了」，`body.style` 是个空对象。可真实 DOM 的差异恰好是这类组件最容易写错的地方——`showModal()` 在非 `<dialog>` 元素上会抛错、`<dialog>` 自带取消语义、打开时要锁背景滚动、Tab 要在弹窗内循环。这些在桩里全都不存在，写错了桩也不会红。

### 怎么证

`test/client-dom.test.mjs` 八项，自带 `happy-dom` 环境，用 `react-dom/client` 的 `createRoot` 渲染到真实容器，只测 `Modal` 的 `topLayer` 分支：

| 用例 | 证明什么 |
| --- | --- |
| 顶层弹窗是真的 `<dialog>` | `showModal()` 之后 `open === true`，`aria-modal` / `aria-labelledby` 落在元素上 |
| Esc：原生 `cancel` 事件 | 走到 `onClose`，且事件被 `preventDefault`（关由 React 来关，不是让浏览器直接收掉） |
| Esc 的另一条路 | `document` 上的 `keydown` 监听也能关（无 `<dialog>` 语义时的兜底） |
| `initialFocusRef` | 打开后焦点落在指定元素上，而不是停在卡片壳 |
| 点遮罩关闭 | 点 `<dialog>` 本身关、点卡片内部不关 |
| Tab 焦点陷阱 | 末位按 Tab 被拦下并循环回第一个 |
| 两窗叠开 | 先关一个仍锁背景滚动，全关才还原（计数锁的意义） |
| `topLayer: false` | 不渲染 `<dialog>`、无障碍属性落在内层卡片——对照组，证明差异确实来自 `topLayer` |

**为什么不是 jsdom。** `test-gaps.md` 原来写的是「用 jsdom」，那条建议写的时候没验证过。实测 jsdom 31.0.1：`HTMLDialogElement` 存在，但 `showModal` / `show` / `close` 全是 `undefined`，`showModal()` 直接抛 `TypeError`，`matches(':modal')` 恒为 `false`。happy-dom 21.0.4 三个方法都在、`open` 会真的翻转。装 happy-dom 只多 14 个包、约 30 秒，纯 JS，不下载浏览器。

**为什么单开一份。** `test/helpers/client-host.mjs` 在模块顶层就把 `globalThis.document` 换成手写替身，几十个用例共用；这里需要真 `document`，两者不能共存于同一个进程。分开之后既有 195 项一行没动，也不互相污染。

### 实跑

`node scripts/node-test.mjs test/client-dom.test.mjs` → 8 项全通过；`node scripts/node-test.mjs test/test-runner.test.mjs` → 15 项全通过（套数 56 → 57）；`npm test` → 57 套全 PASS；`npm run check` → exit 0。

### 剩下什么（这条结论的边界）

- **happy-dom 不是浏览器。** 它给了 `showModal` / `close` 的开关语义，但没有 `::backdrop`、没有 `:modal` 伪类、没有浏览器级焦点陷阱、也没有真的滚动锁定。所以这套测试证明的是「代码调的是真 API、元素是真的、状态翻转是对的」；**不能**证明「浏览器的模态行为」——那仍然只有实机点一次才算数。
- **只覆盖 `<dialog>` 那一个组件。** 其余 `Modal` 调用点（`topLayer` 默认 `false`）仍跑在替身上，它们渲染的是普通 `div`，替身与真 DOM 的差异小得多，没有搬过去的价值。
- **焦点回归仍由调用方负责。** `Modal` 的注释一直写着「关闭由调用方负责把焦点还给触发按钮」，这里只证了「真 DOM 的 `focus()` 能把焦点落到元素上」，没证「每个调用方都还了」——那是八处调用点各自的账，不属于这一套。

## 自动放行前先确认「系统真的看过」（2026-12-08）

[施工单](../reports/flowgate-实机实测施工单-2026-12-06.html) 与 [理念与实现的偏离](principles.md) 里「自动放行判据是产物内部自洽」那一行长期标着「部分」。本节记录把它推进到「先确认系统真的看过」之前，那些「检查员没到岗却照样放行」的入口，以及「这一关是谁批的」怎么进了结项证据。

### 要证的问题

自动通过是替用户认下一个范围。可此前 `gateBlockers` 只判产物内部自洽，四种采集失败被静默跳过：`commandFeasibility` 在仓库读不出工程配置时直接 `continue`；`devChanges.error` 写了没人读；`readTrace.partial` 只被陈述；S4 的通过项在没有实测输出时回落到报告里自报的退出码。于是一份「一个文件都没动」的开发摘要也能自动过——系统没看到，仍写着「一切正常」。

### 怎么证

`test/gatemode.test.mjs` 新增三条，全部断言 `waitReason === 'auto-blocked'` 且阶段不前进：S1 读不到工程配置（删掉夹具的 `package.json`）、S2 一个文件都没动（`gitStatus` 只给分隔行）、S2 改动全在清单之外（` M lib/other.js`）。夹具 `freshCwd()` 补了一份 `package.json`：没有它，S1 判据会把 9 条旧用例一起打红——这本身也说明判据真的在跑。

`test/snapshot.test.mjs` 的结项证据用例注入 `autoPassed` 与 `gateReceipts`，核对 `approvals` 是 `S1 by auto`（带 `checks`）与 `S2 by user`（带 `decision`）。`test/client.test.mjs` 新增两条：有自动放行时门禁上念出逐关判据，没有时不渲染这块说明。`test/r19-auto-checks.test.mjs` 的夹具补一条模拟的 `shell.result`——这个夹具有自己的 shell、不经过守卫，不补就过不了 S4 的新判据；它同时证明那条判据真的在查实测输出。

### 实跑

`node scripts/node-test.mjs test/gatemode.test.mjs` → 32 项全通过；`node --test test/snapshot.test.mjs` → 17 项全通过；`node --test test/client.test.mjs` → 195 项全通过；`node scripts/node-test.mjs test/r19-auto-checks.test.mjs` → 4 项全通过；`npm test` → 57 套全 PASS；`npm run check` → exit 0（40 模块 / 182 条本地依赖 / 18 tools 10 routes）。

### 剩下什么

- 判据只覆盖「系统有没有看到」，不判断「看到的内容够不够」：命令清单只写了 `npm test`，而仓库里还有 `npm run e2e`，自动通过不会因此停下。
- S3 只拦 `readTrace.partial === true`：读取痕迹为 0 不拦，因为痕迹只在评审期间记，Agent 完全可能在进入 S3 之前就读完了代码——把 0 次读成「没看」，是拿机制的边界当结论。
- 自动通过仍不等于「检查过产物」：它只保证该看的都看到了，判断仍是那几条规则。

## 命令候选由机器读出来，发给 Agent 选（2026-12-08）

[施工单](../reports/flowgate-实机实测施工单-2026-12-06.html) 与 [理念与实现的偏离](principles.md) 里「文件 / 命令清单仍由用户手填且为必填」那一行记着两件未做的事：机器读候选、S2 文件对账。0.3.65 落地第一件，本节是证据。

### 要证的问题

插件在 S1 批准时已经读过仓库：`projectProfile(cwd)` 给出 `scripts`、测试框架配置、monorepo 子包、PATH 里的可执行体，`scopeReadiness` 的 `commandFeasibility` 用它判每条命令跑不跑得起来。但这份事实以前只用来判卷——Agent 手里只有一句「`commands` 必须从项目里读出来」。要证的是：**同一份事实能不能发回给 Agent**，而且是可核验的形态（每条命令指得出磁盘出处），不是又一段自由文本。

### 怎么证

`test/candidates.test.mjs` 十一项，分两组。

候选表（七项，原 `test/profile.test.mjs` 迁来）：根 `scripts` 只出白名单键、钩子（`preinstall` / `prepare` / `publish` 等）一个都不进；识别出 vitest 时给的是 `npx vitest run` 而不是 `npm run`；monorepo 子包出 `npm run build [packages/web]` 且只认白名单脚本名；`limit` 截断时 `total` 仍是全量；每条候选的写法能被 `lib/scope.js` 的 `parseScopeCommand` 原样解析（候选表与 scope 用同一套写法，抄进去不改字）；`projectProfile` 能从根 `package.json` 的 `workspaces` 读出目录；空目录一条都不编。

来源核验（四项）：`from` 照抄候选表时三档判定都对；出处写错时进 `unverified` 而不是 `verified`；`manual:<说明>` 进 `manual`、没标注的出 `missing`；**没有 profile 时四项全空**——不把每条都判成对不上，那是误报，不是发现。

### 为什么来源核验没做成门禁

第一版把它写进 `scopeReadiness` 的 risks。全量 `npm test` 当场红：十几份老夹具的 `from` 写成空格形态 `package.json scripts.test`，对不上候选表的冒号形态，于是每一份 scope 都多一条缺口，交件被退回，报错原文「这些命令标的来源对不上系统读到的候选表：npm test（标的是 package.json scripts.test）」。

更根本的理由不是夹具难改：`command_sources` 本来就是可选字段，写错出处只会让后来的人查不到这条命令从哪来；而 0.3.58 已经定下 S1 那一屏用户核的是功能清单，不是命令。把它塞进 risks 等于让一道与用户关切无关的门槛拦住批准。于是只保留函数与它的四条单测，结论改由 `sourceLines` 在 S1 状态与交件回执里念给 Agent——改得动的是它。

### 实跑

- `node --test test/candidates.test.mjs` → `pass 11` / `fail 0`。
- `npm test` → 55 套全 `PASS`。
- `npm run check` → exit 0（40 模块 / 182 条本地依赖 / 18 tools 10 routes / check contracts verified 962 calls in 53 files）。
- `node scripts/stamp-revisions.mjs --check` → `40 modules verified`。

### 剩下什么

- **S2 文件对账没做**：`collectChanges` 已经拿到真实 git 变更，`approvedPositions` 只用来给 intent 起名「冻结范围第 N 项」，从不核对「清单点名了但一个字节没动」。这是 `docs/principles.md` 那一行剩下的另一半。
- **候选表只覆盖 package.json 与已识别的测试框架**：Makefile 目标、`justfile`、`tox`、`nox` 都没投影。目录空着时不编命令，但「有、没读到」在界面上分不开。
- **`commandFeasibility` 与候选表读的是同一份 profile，判定的是两件事**：前者判「这条命令能不能跑」，后者答「这个仓库里有哪些命令」。两边都新增生态时要同步，目前靠同一处 `projectProfile` 兜住。
## S2 清单对账：点名了却没动的文件（2026-12-08）

[施工单](../reports/flowgate-实机实测施工单-2026-12-06.html) 与 [理念与实现的偏离](principles.md) 里「文件 / 命令清单仍由用户手填且为必填」那一行记着两件未做的事：机器读候选、S2 文件对账。0.3.65 落地第一件，本节是第二件的证据。

### 要证的问题

清单决定的是这条流程的授权范围，但 S2 那一屏以前只回答一半：改了什么、在不在清单内（`inScope`）。反向那一半——**清单点了、实际一个字节没动**——没有出口。`collectChanges` 明明已经拿到真实 git 变更，`approvedPositions` 却只用来给 intent 起名「冻结范围第 N 项」。要证的是：把这一半算出来念给人听，而且**不把它变成一道门禁**。

### 怎么证

`lib/routes.js` 的 `workbenchDevChangesOf` 在原有 rows 之外多返回一份 `reconcile = { scopeFiles, changed, untouched, unlisted }`：`untouched` 是清单里点名却没动的（拿 `pathKey` 精确比对，与 guard 判越界用同一套口径），`unlisted` 是动了但不在清单里的。数据来源是 `devChanges.fileChanges`，**不新增采集**。

念两次，因为能改的人不同：界面由 `ReconcileNote` 念给用户（`aria-label` 为「清单对账」），S2 交件回执末尾由 `reconcileLines` 念给 Agent。后者是关键——这一轮结束后，唯一还能据此把下一轮清单写准的就是它。

### 为什么不判定

`untouched` 不进 blockers、不进 risks、也不改 `devChanges` 本体。计划要改、后来发现不用改，是正常开发；它说明的是清单估宽了，不是这一轮做错了。把它做成缺口，等于因为「授权范围比实际需要的大」而拦住一次本来正确的开发。

### 实跑

- `node scripts/node-test.mjs test/reconcile.test.mjs` → `6 项全通过`。
- `node --test test/client.test.mjs` → `193 项全通过`（新增一条：对账段念出「冻结清单点了 5 个文件，实际动了 4 个，其中 1 个一个字节没动」）。
- `node --test test/integration.test.mjs` → `53 项全通过`；其中 R1 那条断言 S2 交件回执里有「冻结清单点了 1 个文件，实际动了 1 个，清单里点的每一个都动过」。
- `npm test` → 56 套全 `PASS`。

### 剩下什么

- **对账结果不落盘**：每次按当前 scope 现算。补录会立刻改变 `untouched`（补进来的文件自然「还没动」），存下来的旧结论会与当前授权范围对不上。`test/integration.test.mjs` 的 R11 那段把这件事钉住了：补录后 `devChanges` 本体不变，只有 `reconcile` 变成 `{ scopeFiles: 2, changed: 1, untouched: ['src/auth/c3-added.ts'] }`。
- **只按精确路径比**：清单不接受目录目标（guard 就拒），所以对账也不做前缀展开。要支持目录级授权得先改 guard 的匹配口径，两处必须一起动。
- **不判断「该改却没改」**：`untouched` 只说「清单点了、实际没动」，说不了「这条功能因此没做成」。后者要靠验收标准，不是靠清单。

## T3 跨进程并发写同一个流程库（2026-12-07）

[测试缺口](test-gaps.md) 原先记着 T3：两个宿主进程同时写同一个流程库时，等锁与认输的行为没有任何测试钉住；现有的「另一个宿主抢先写过」是同进程执行 `UPDATE flows SET revision = revision + 1` 伪造出来的。0.3.64 补上这一条，本节是证据。

编号说明：本文另有一节「T3 宿主进程重启后的状态恢复」（0.3.48 收口），那是旧清单的编号；本节按当前清单的 T3，指跨进程并发写同一个流程库。

### 要证的问题

SQLite 的写锁与 busy handler 是跨进程的。同进程伪造测的是「版本号对不上就报冲突」这条对账算式，测不到另一个进程真的持有 `BEGIN IMMEDIATE` 时本进程会等多久、重试几次、什么时候认输。要证的是并发保护在真进程下成立：冲突判得出来、锁等得住、认输认得干脆、删除与写入不会互相踩。

### 怎么证

`test/concurrency.test.mjs` 起两个真子进程，子进程入口是 `test/helpers/another-host.mjs`：它 `import` 生产代码的 `saveFlow` / `deleteCleanupSnapshots` / `readSnapshot`，不是另写一份假实现。时序用一对栅栏文件对齐：两边各写好自己的 `ready`，再等 `go` 出现；父进程看到两个 `ready` 才写 `go`，于是两边同一瞬间开写。不用 sleep 赌时序——sleep 短了测不到并发，长了只是把测试拖慢。

### 五条用例各自断言什么

- 两个进程拿同一版本同时写：恰好一个成功、另一个 `storage-conflict`（文案「流程已被另一个宿主更新」）；库里版本只 +1；存的是赢家的内容。
- 另一个进程持锁 1150ms：写盘重试把这次写救回来，不报忙，耗时 ≥1000ms。
- 另一个进程持锁 4000ms：认输 `storage-busy`，耗时落在 1000–3000ms，库里仍是旧版本。
- 一边写一边删：两种结果都算通过——要么删成（行与审计都没了），要么删除认出「流程快照在确认清理后发生变化。」而写盘赢；不允许的是删了一半、或者两边都自称成功却各留一份。
- 两个进程同时各建一条新流程：都落库、版本都是 1、互不覆盖。

### 实跑

`node scripts/node-test.mjs test/concurrency.test.mjs` → 全部通过：5 项，连跑三遍 exit 0，单套约 5.7 秒。

### 结论

并发保护在真进程下成立：冲突比对、等锁重试、认输边界、清理与写入的互斥都在真进程里走到过。0.3.64 没有发现需要修的缺陷。

### 剩下什么

跨机共享库不在支持范围（流程库是整机一份，网络文件系统上的锁语义没有承诺）；两个进程同时新建同一个 flow id 不存在这个场景——id 是新建时生成的，用例覆盖的是同时各建一条。

## 需求文档的主体换成功能清单（2026-12-07）

问题不是「文件清单要不要体检」——要，而且早就有。问题是**结构颠倒**：用户真正要核的是「这几件事是不是我要的」，而 `capabilities` 只是一串纯文本（没有 id、没有「怎么算做完」、挂不上验收标准），文件和命令清单反倒有三层体检、逐条核对、增补轮。核对强度最弱的那一屏，恰好是最该由人拍板的那一屏。

改法：`in_scope` 的 `capabilities` 换成必填的 `features: [{ id, what, why, done_when, not_doing, acs }]`；门禁主屏第一眼是功能清单与验收标准，文件与命令收进默认折叠的技术细节；HTML 留痕文档降为附录。

### 三个决定

- **功能条目非法报错退回，不静默丢弃**：文件清单越界剔掉时用户看得见被剔的那一行，功能被丢是无声的。`normalizeFeatures` 逐条查 id / what 非空、id 不重号（用户提意见要点名这个 id，重号等于指错人），`validatedPendingScope` 把错误攒成一句话退回。
- **`feature-unknown-ac` 是硬阻塞，一条功能不挂 AC 不是**：挂了不存在的 AC 是错——S4 只按验收标准产出证据，挂错等于这条功能从此没人验；一条功能一个 AC 都不挂是缺口，有的功能就是靠人看，界面提示「没有挂验收标准」即可。
- **文件树靠 `title` 承载完整路径**：树上只渲染 `node.name`（`src` / `auth` / `session.ts` 三层），完整路径挂在 `title` 上，缩进只表达层级。用例断言读 `props.title` 而不是文本——这是把「视觉层级」与「可核对路径」分开，否则要么树退化成一列全路径，要么路径在界面上根本不存在。

### 用例与实测

- `test/client.test.mjs`（192 项）：快捷文档、S1 文档卡、P0-4 白名单、S2 冻结 scope 四处都改成「展开技术细节后断言」；文件树断言 `treeitem` 的 `title` 深比较 `['src','src/auth','src/auth/session.ts','src/auth/store.ts']`。
- `test/client-hub.test.mjs`（129 项）：历史详情仍只读渲染，主体改断言「这次要做成的事 / 会话过期检测」，技术细节展开后再核对文件树。
- `test/acceptance.test.mjs`（56 项）：`feature-unknown-ac` 进 blockers。
- `test/integration.test.mjs`（53 项）、`test/scope-append.test.mjs`、`test/gatemode.test.mjs`、`test/guard.test.mjs` 与 `test/helpers/client-host.mjs` / `test/helpers/subagent-host.mjs` 同步到 `features` 形状；`test/fixtures/contract-baseline.json` 重生成。
- 全量 `npm test` 52 套全 PASS；`npm run check` EXIT=0（37 模块 / 175 条本地依赖 / 2809 calls / 18 tools 8 routes）。

### 剩下什么

`capabilities` 到 `features` 是破坏性变更，旧快照里的 `capabilities` 读不出来——按用户「不考虑旧数据」的口径直接改，没有写迁移。`ScopeBlock` 在 `features` 为空时念一句「这份 scope 没有功能清单：用户没有可核的东西，只能批准一堆文件和命令」，这句提醒就是退化路径的证据，不静默通过。机器读候选命令（甲组① 第一件的另一半）与 S2 文件对账（第二件）仍未做。
## 命令补录退回 S1 之后是增补轮，不是重写需求（2026-12-07）

问题不是「补录该不该重新批准」——授权边界必须由用户重新点头，这一点不能让。问题是**重新批准的代价被做成了重写需求**：`rollbackTo` 回 S1 会把 `flow.doc` 整块换成空壳（只救回 html 四个字段），三份追问清单、必答面覆盖、复述结构一起没了；重新批准时 `scopeReadiness` 又报 `supplemented-command-without-ac`（补进来的命令没有任何 unit / integration 验收标准引用它），Agent 的唯一出路是重调 `flowgate_doc`——重写 HTML、重答三份清单、重算必答面。**补一条命令等于重写一份需求文档。**

### 增量核查放在补录当场，而不是批准时

一开始的方案只讲了流程形态（「S1 增补轮」），没讲这一轮怎么核查新补进来的命令。这是真缺口：增补轮没有「重新提交文档」这一趟，如果有效性还是等到批准时才在 risks 里报，用户又回到原来的二选一——接受缺口，或者重写文档。所以核查必须在补录那一刻做完，分四层：

| 层 | 查什么 | 失败后果 |
| --- | --- | --- |
| 安全 | 逃逸、长度、目录后缀合法、可执行本体存在（`validateCommandSupplement`） | 拒绝，不入口 |
| 有效性 | 脚本键存在、脚本本体路径存在、可执行体在 PATH（`commandFeasibility`） | 拒绝，并说清它在这个仓库里为什么跑不起来 |
| 授权 | 已被现有清单覆盖、清单未满 20 条（`assessCommandSupplement`） | 拒绝 |
| 作证 | 系统拿命令去匹配 AC 的 `verification.commands`（`assignSupplementCommands`） | 批准时拦下，Agent 必须指认 AC |

有效性这一层是抽出来的：`scopeReadiness` 里原本内联的三层检查（`command-not-applicable` / `command-script-unresolved` / `command-runtime-missing`）原样抽成 `commandFeasibility(commands, project)`，批准体检与补录当场共用同一份判定，只在严重级别上不同——体检记 risks（不拦流程），补录当场直接拒绝。两个调用点必须同源：只在批准时查，用户就得二选一；只在补录时查，旧问题会漏。

它**没有**并进 `assessCommandSupplement`，这是刻意的：那个函数同时是「被拒命令入队」的门槛（`rememberDeniedCommand`），而入队只是记账。一条被拒过的命令不该因为此刻 PATH 里没有 npm 就整条丢掉——用户就再也看不到它、也没有「补进清单」按钮可点。**记账要全，拦住只发生在真的往清单里写的那一刻。**

### 举证由系统算，不采信申请方自报

`flowgate_supplement({ assignments: [{ command, acs }] })` 里 Agent 只声明「这条命令挂到哪条验收标准」，系统核对：AC id 真实存在、验证方法不是 `manual`、追加后不超每条 AC 的 20 条命令上限、命令确实在这批补录单里。**不接受 Agent 自报「这条命令证明了什么」的结论**，只接受「挂到哪条」这个动作。这与文件侧的 `fileAttestationOf` 同一套口径：让申请方给自己判卷等于没判。

### 用例与实测

`test/host.test.mjs` 新增 G61 五个 check，把整条链串起来跑：

- 「G61-1 跑不起来的命令在补录当场就被拒，不等批准时才发现」——`npm run deploy` 被拒后进待补清单，`canSupplement === false`、`supplementIssue.code === 'command-unusable'`，工具直调也被同一句话拒绝。
- 「G61-2 补录退回 S1：文档原样留着，这一轮等的是重新批准」——`stage === 'S1'`、`doc.pending === true`、`doc.supplement.commands === ['npm run build']`、`assigned === []`。
- 「G61-3 没人作证就批准：拦下来说清是哪条命令」——错误文案同时提到「S4 不会为它们产出证据」与 `flowgate_supplement`，`scope.frozen` 仍是 false。
- 「G61-4 指认到 AC：命令挂上去，S4 才有证据可产出」——命令进入 `AC-1` 的 `verification.commands`，`remaining` 清零，事件 `scope.command_assigned` 的 `commands` / `acs` 对得上。
- 「G61-5 指认完再批准：scope 冻结，补进来的命令不再被拒」——`scopeCycle.supplement === null`，守卫对 `npm run build` 判 `allow`。

夹具也跟着改了：`g40Workspace` 与 `startCommandGapHost` 的 `package.json` 补上 `build` / `lint` 脚本与脚本本体。补录现在会当场核对命令跑不跑得起来，夹具里挂不上的命令会让既有用例在有效性层翻车——这是这层提前带来的副作用，也是它真的在起作用的证据。

`npm test` 52 套全 `PASS`；`npm run check` 退出码 0（18 个工具、8 条路由）；`node scripts/stamp-revisions.mjs --check` 报 37 个模块全部核过。

### 剩下什么

`commandFeasibility` 只核对 `project.ecosystems` 声明过的生态，且「脚本本体路径存在」只认像路径的参数（带分隔符或扩展名）。一个脚本内部转调别的脚本、或者参数里藏了不存在的路径，静态看不到——S2 / S4 真跑的时候才会失败。这一层是「别让明显跑不起来的命令混进授权」，不是「保证命令一定跑得通」。
## S1 的「先不定」：三段式，而不是一票否决（2026-12-07）

问题不是「未决问题该不该拦」，而是**原来只有一条合法出路**。`open_questions` 非空就硬拒绝交件（`lib/acceptance.js` 的 `open-questions-remain`），Agent 想往下走只能把没问清的东西塞进 `assumptions`、或者改写成一条 `decisions`。规则看起来在守质量，实际在教 Agent 撒谎：诚实写下「这个还没定」的反而被拦，装作已经问清的顺利通过。

### 三段，每一段对应一种处境

**还能问的时候先问。** 宿主给出 `S1_INTAKE` 六项必答面，`flowgate_ask` 的 `topic` 枚举就是这六项，Agent 按项组织成卡片一题一题问。这时用户答了就往下走，「先不定」才进入下一段。

**说了「先不定」就退回再问一次。** 卡片上「先不定」记一条 `deferred: true` 的答题记录（`selected` 为空、`custom` 为空），`flowgate_ask` 返回 `waitReason: 'deferred'`；这道题原样存进 `flow.grill.reask`——卡片收起了，但这一项还悬着，问的是哪一项、选项是什么都在。交件时 `open_questions` 非空不再抛错，返回 `needs-revision`：流程停 S1、门禁不开，直说「这一项不定，流程就停在这」。

**还定不下来就停下来等人。** 同一项第二次说「先不定」，`lib/routes.js` 的答题分支当场 `setPaused(flow, true, { reason: 'open-question' })`；恢复仍然只有用户能点，恢复后 `resumeWakeText` 让 Agent 把那道题再问一遍。不设次数上限——这件事只有用户能定，问他几次都合理，用户拍板的就是「允许循环」。

### 「看着办」是回答，但要留下是谁决定的

有标推荐项且不是多选的题多一个「就按推荐定」。用户点它，答案照用（取 `is_recommended` 那项），但 `grill.answered` 里记 `by: 'recommended'`，与用户自己点或打字的 `by: 'user'` 分开。结项证据里的验收账本会带上这个标记，评审和一键导出都看得到哪些决定是人做的、哪些是系统按推荐代选的——「这是系统帮选的」不留在账上，事后就分不清。

### 必答面的覆盖是提醒，不是闸

`intakeCoverage` 只认带 `topic` 的答题记录。「问了很多问题」不等于「问到了该问的」，所以按项统计而不是按条计数。交件时把 `asked` / `missing` 写进 `flow.doc.intake` 随文档落盘，工作台在用户批准前念出缺口（「没问过的部分，文档里写的是 Agent 自己的推断」），用户可以选择退回补问，也可以带着缺口批准——缺口随文档留在记录里，事后查得到。

没有把它做成第二道硬闸，是刻意的：会话原生提问同样问到了用户，但没有 `topic` 可标，硬拦会把真的问过的判成没问。把「带标记的追问问过几条」当成「问没问」的证据，撑不起一道阻止交件的闸——误判的代价是逼 Agent 在 `topic` 上凑数，比缺口本身更坏。`intakeView` 读的是落盘的 `flow.doc.intake` 而不是实时统计：用户批的是那一版文档，其后的追问不能反过来把旧账抹平。

### 用例与实测

`test/host.test.mjs` 新增一整块用例，把三段式串起来跑：① 用户点「先不定」，卡片收起，`flowgate_ask` 拿到的是 `waitReason: 'deferred'` 而不是空答案；② 这一项进 `grill.reask`、`grill.pending` 为空；③ 此时交件被退回 `needs-revision`，门禁不开，message 里带着问题原文；④ Agent 重问后用户点「就按推荐定」，`answers[0].by === 'recommended'` 且 `selected` 正是推荐项；⑤ 用户自己点的记 `by: 'user'`；⑥ 交件成功后 `doc.intake.asked` 与 `missing` 都落了盘、`labels` 与 `missing` 等长；⑦ 同一项再点一次「先不定」，流程暂停在 S1（`pauseReason === 'open-question'`）且 `reask` 还在。

`test/acceptance.test.mjs` 那条断言 `blockers` 含 `open-questions-remain` 的用例随语义重写：现在断言 `blockers` 为空、`deferred` 里有它、文案匹配「这一项不定，流程就停在这」。`test/integration.test.mjs` 里原来 `assert.rejects` 未决问题的两处改为断言 `needs-revision`，直调 `flowgate_doc` 的夹具补上三份清单。

### 剩下什么

「先不定」只在 S1 有出口，其他阶段没有对应概念——那是有意的：S2–S4 的决定是「这份产物行不行」，没有「先不定」这种中间态。另外 `reask` 只保留**最后一项**：用户连着几项都说「先不定」，`grill.reask` 会被后一项覆盖，前面的项靠 `open_questions` 留在文档里，靠 `grill.answered` 的 `deferred` 记录留在账上——恢复后 Agent 该问哪一项，取决于它自己读 `open_questions`，而不是这段记忆。
## 追问等待超时后暂停流程，以及「没答的题不许被顶掉」（2026-12-07）

追问本来就有等待上限（`gateWaitMinutes`，默认 10 分钟）。上限到了之后原来的行为是「返回 `waitReason: 'timeout'`，把 Agent 放回去」——卡片留在 `grill.pending` 里，用户回来点选仍然算数。卡片那半是对的，放 Agent 回去那半不对。

### 超时只说明这一轮等待结束了

它不说明用户不打算答。Agent 拿到超时之后可以先写草稿、先扫仓库、先整理 scope，这些动作都建立在它对自己那一问的猜测上；它还可以再调一次 `flowgate_ask`，而那一行是直接 `next.grill.pending = pending`，不检查上一问有没有人答——旧卡片的 `questionId` 当场失效，用户手上那道题的上下文就没了。这两条都只靠工具描述里那句「不要自行假设答案」约束。

### 改成停下来等人

`askTool` 的等待循环遇到 `timeout` 就调 `pauseForUnansweredAsk`：`setPaused(flow, true, { reason: 'ask-timeout', hint: '等你回来回答的追问：' + pending.question })`。写盘失败不抛错，只记进 `persistError`——「没等到答案」这个事实比「暂停没存上」更要紧，后者 status 会念出来。已结束或已放弃的流程直接跳过：用户可能正好在超时那一刻放弃了这次流程。

恢复仍然只有用户能做（`flowgate_resume` 一律失败）。`pauseControl` 在恢复成功且还有 `grill.pending` 时排一条唤醒消息：说明流程已恢复、还有一道追问在等你回答、问题原文与选项列表，并要求 Agent 用 `flowgate_ask` 原样重问（问题与选项不要改写）。答案不预填——替用户选等于替用户答。

### 没答的题不许被顶掉

超时那一半解决之后还剩一个洞：Agent 随时可以再调一次 `flowgate_ask`，而那一行是直接 `next.grill.pending = pending`——工作台上那张还没人答的卡片当场被换掉，`questionId` 失效，用户手上的上下文没了，而且他根本不知道发生过。换个问法重问，等于替用户把没答的那道自行跳过；这不该由 Agent 决定，也不该悄悄发生。

所以 `askTool` 在组装新 pending 之前先看 `flow.grill.pending`：还有一道没答就拒绝。放行的只有一种情形——同一阶段同一轮、问题一字不差，也就是用户点了「恢复」之后 Agent 该做的原样重问（`resumeWakeText` 明确要求「问题与选项不要改写」，这条守卫就是那句话的执行面）。

会话原生提问（`ask_user_question` 的投影）同一条规矩，处理方式不同：它在工作台本来就点不动（`answerable: false`），把用户真正该答的那道盖掉毫无道理，所以 `lib/guard.js` 的 `auditAskStart` **不覆盖** `grill.pending`，只记一条 `grill.asked` 事件（`deferred: true`）留痕，工作台继续显示卡片那道题。

### 用例与实测

`test/host.test.mjs` 的 G40 追问用例（`gateWaitOverrideMs = 60`）重写成五段：超时返回空 `answers` 且 render 说「流程已经暂停」；`pause.pauseReason === 'ask-timeout'`、`resumeHint` 带着那道题、`pausedAt` 是 ISO 时间；暂停期间点卡片被 `requireRunning` 拦下（409、`grill.answered` 为空、`grill.pending` 还在）；点「恢复」后收到一条唤醒消息，里面带着原问题与两个选项；Agent 重问一次之后再答才落盘，这次有等待器接着，所以不再补发「用户回答了你的追问」。原来 G40-10/11 断言「超时后点选照样落盘」，那是旧语义，已随改动重写。

「用例 B2」在 0.3.55 重写：它原来断言「后发起的第二问取代第一问、旧调用收到 `superseded`」——那正是要禁掉的行为，守卫落地之后这条用例必然红。现在断言第二问被拒、第一问的卡片与问题原文原样还在、`grill.answered` 为空；再断言「原样重问同一题」放行（换新卡片、旧调用收到 `superseded`）、旧题号作答被拒、重问那次拿到自己那一问的答案。把放行条件删掉，第三条立刻红。`test/r24-native-ask.test.mjs` 新增「工作台上还有没答的题：原生提问不覆盖它，只留一条 deferred 事件」。

### 剩下什么

暂停与恢复都只在宿主进程活着时有效：等待器不落盘（`lib/gate-hub.js` 的注释写明「宿主重启后所有等待都消失，这是设计而非缺陷」）。所以「恢复后 Agent 会重新问一遍」这句话依赖那条唤醒消息真的送出去——`deliverToAgent` 取不到 Agent 时只记 `nudge.reason`，界面在 `nudge.ok === false` 时降级提示，用户仍可手动再调一次。

## T4 另一个宿主抢先写过（2026-12-07）

[测试缺口](test-gaps.md) 原先记着 T4：Agent 交件与用户点按钮同时发生时，谁后写谁赢，没有版本比对。查下来这条缺口在 0.3.49 被改坏过一次——那一版为了让版本号单调递增，把比对整段删了，于是「后写覆盖前写」从理论缺口变成了默认行为。

### 为什么非拦不可

流程库是整机一份（`~/dsh-flowgate/flowgate.sqlite`），同一片目录开两个窗口看到的就是同一条流程。用户 A 点了「通过评审」，B 同时点了「退回开发」：B 后落盘，A 的界面却仍然显示已通过。**报错是拒绝服务，静默覆盖是伪造记录**——前者只是这次操作没成，后者让两个人各自看着一份互不相同、都自称是最终状态的历史。

### 怎么拦

版本号随快照一起存进 `body`（`saveFlow` 里 `next.storageRevision = revision`），写盘时拿它跟库里那一行的 `revision` 对账，不等就抛 `storage-conflict`。放在 `body` 而不是进程内的记账表，是因为 `repairFlow` 与 `structuredClone` 都会造新对象，挂在对象上的记账会跟丢。

冲突不暂停流程（`pauseAfterStorageFailure` 里 conflict 直接返回）：磁盘坏了要停下来等人修，别人抢先写过则是「你手上这份过期了」，该做的是重新载入再看一眼。宿主能读回库里的最新版就直接 `reloadFlow` 覆盖内存并告诉 Agent「现在看到的就是别人改完的样子」，读不回来才让用户重开工作区。

### 用例与实测

`test/snapshot.test.mjs` 的「两个独立读取副本先后提交：后一份被拦下，库里仍是先提交那一份」：两份读到同一个 `revision`，第一份写成功后第二份必须 `code === 'storage-conflict'`、库里 `revision` 不变、`title` 与事件流水都只有先提交那一份。`test/n08-persist-cache.test.mjs` 的「另一个宿主抢先写过：这一写被拦下，库里仍是别人那一版」用 `UPDATE flows SET revision = revision + 1` 直接模拟另一宿主，断言 `applyBestEffort` 只把冲突记进 `persistError`，内存里的标题与 `storageRevision` 一个字都没动。

### 剩下什么

拦的是「已知落后」。两个写入方在同一个 `BEGIN IMMEDIATE` 之间读到同一个版本号仍然可能先后成功——那需要库级的乐观锁或 CAS，现在靠的是 SQLite 的写锁与冲突比对两道，覆盖的是真实场景里「窗口 A 与窗口 B 各改各的」，不是恶意竞速。

## S1 交件被拦的原因（2026-12-07）

[设计原则](principles.md) 的「已知偏离」里原先记着一条：S1 交件被拦时用户在工作台看不到原因。查下来比记录的更糟——四种拦截里只有 scope 软缺口留痕（写进 `scopeCycle.riskLast` 与 `strikes`，还会按次数退回），另外三种（复述缺节、追问没问完、验收方案硬缺口）都只回给调用方，一处流程状态都不写。

### 为什么必须落成状态

Agent 交件被拦之后，界面能显示的只有「等待 Agent 提交需求文档」。这句话与「Agent 还没干活」一模一样：用户既不知道交没交，也不知道被谁挡住、该等谁。靠 Agent 在对话里转述也不行——转述不进状态，刷新一下就没了，而且 Agent 完全可能只说「我再改改」。所以拦截本身要成为状态，界面照着念。

写盘用 `applyBestEffort` 而不是 `commitStrict`：这里紧接着就要抛出或返回拦截原因，写盘失败不该把它盖掉；写不进去时 status 会念 `persistError`，不会静默丢掉。

### 用例与实测

`test/host.test.mjs` 的「R7 被退回的原因落进流程状态：用户看得到，Agent 也自查得到」钉住复述缺节：`docBlocked.reason` 为 `restatement-incomplete`、`round` 为 1、标题点名缺了「明确不做什么」与「怎么算做完」。同一文件的「追问没问到共识的原因落进流程状态，并按次数累计」连打三次不同的未问清形态，断言 `round` 累加到 3——用户要知道「已经第三次」，否则会以为只错了一回。`test/gatemode.test.mjs` 的「硬阻塞项当场拒绝提交，不占缺口退回次数」补上 `scope-unverifiable`：硬阻塞被拒之后同样留痕，同时不占缺口退回次数。

### 剩下什么

这一条只解决「用户看不看得见」。`this.flows` 只增不减（进程内流程对象除了 `flowgate_cleanup` 没有出口）是另一件事，仍待定。
## T2 结项证据的落盘位置与写失败路径（2026-12-07）

[测试缺口](test-gaps.md) 原先记着 T2：流程状态写盘与结项证据归档从来没被注入过失败。查下来三条里两条已经过时——`commitStrict` 写盘失败由 W2b-0c-2 的触发器桩钉住，`storage-busy` 由 n08 的「锁一直被占」钉住——真正没被走到的是**结项证据**这条路，而且它的问题不是缺用例，是结构错了。

### 为什么不能只补用例

结项原本分两步：`commitStrict` 把 `finished = true` 写进库，随后 `persistTerminalEvidence` 另写一份 `.dsh-flowgate/evidence/<id>.json`。第二步失败时只做一件事——`flow.terminalEvidenceError = { at, message }`，**没有任何 saveFlow**。于是「证据没存上」这件事只活在当前进程的内存里：宿主一重启就没了，而 `hydrate` 里 `if (!flow || flow.finished || this.flows.has(flow.sessionId)) continue` 让已结项流程根本不进内存，用户再也看不到那句警告。更糟的是清理：它先尝试补写证据、失败就整批不删，磁盘满的时候恰好一条都清理不掉，而那时用户最需要清理。

给它补一条注入失败的用例，只能证明「这句警告在当次进程里会出现」，证明不了证据最终能存上。所以改的是结构：证据正文直接进 `flow.terminalEvidence`，与 `finished` / `closure` 同一次 `commitStrict` 落盘——要么一起在，要么一起不在，「结项成功、证据失败」这个窗口不存在了。

### 用例与实测

`test/snapshot.test.mjs` 的「结项证据跟着流程行走：库里能核验，清理时随流程行一起删，审计还在」用生产函数 `captureTerminalEvidence(archived)` 组装证据（不手写形状），落盘后断言 `terminalEvidenceOf` 通过、`acceptance.source === 'closure'`；再逐项篡改库里那份，钉住 `verifyTerminalEvidence` 的六条拒绝分支，理由分别是「证据不存在或格式无效」「证据格式版本不匹配」「证据缺少流程标识」「证据不属于这条流程」「证据缺少验收账本」「证据缺少改动摘要」「证据指纹不匹配，内容已被改动」。清理之后 `readSnapshots(cwd)` 为空、`readEvents(cwd)` 不变、`SELECT count(*) FROM flows WHERE id=?` 为 0——证据没有第二张表可留，确实跟着流程行一起走了。

`test/host.test.mjs` 新增三条 `flowgate_evidence` 用例：读回结项证据并核验指纹（`sha256` 与库里相等、文案念出验收条数）；按 `flowId` 读一条重启后不在内存里的流程仍然读得到；读不存在的 id 时回 `status: 'missing'` 并直说「可能已被清理」，不假装成功。

### 剩下什么

0.3.52 补上了最后一条：`lib/write.js` 的 `applyBestEffort` 现在有注入失败的用例
（`test/n08-persist-cache.test.mjs` 的「带改动的尽力写盘失败：克隆里的改动不能渗进内存，也不留下那条事件」）。
原来几条只测不传 `mutate` 的写法，那种情况本来就没东西可改，测不到真正的风险——回调拿到的是克隆，
改它不该渗进内存，失败那次 `emit` 的事件也不该留下。T2 至此收口，详见 [测试缺口](test-gaps.md) 的 T2 节。

## T3 宿主进程重启后的状态恢复（2026-12-07）

[测试缺口](test-gaps.md) 原先记着 T3：宿主进程重启后的状态恢复从来没有被钉住，名字带 restart 的那段用例其实是「放弃后重新启动一条干净的新流程」。0.3.48 补上这一条，本节是证据。

补它的入口不是「写一条用例」，而是查一个真缺口：`hydrate(cwd)` 是每个工具入口的第一句，它把 `readSnapshots` 的异常照原样往上传。库里读不出来时，`flowgate_status` 也在自己那句 `SERVICE.hydrate(cwd)` 上炸掉——用户连「为什么不能用」都问不到；抛点还在 `this.loaded.add(cwd)` 之前，于是这个目录永远不进「已载入」，每次调用都重来、都炸，只能重启宿主。同一个文件里对「读盘/写盘失败」本来有五套不同取舍，其中 `recoverGateRequest` 直接抛错、紧跟其后的冷恢复修补却用 `applyBestEffort` 并注明「这里抛错会让整个工作区起不来」——同一件事两种人格。统一后的规则：判断类用途要抛（答不出「有没有这条流程」就不能猜）、装饰类用途只记账（重启后少一句提示不影响继续）、`hydrate` 本身不做判断——记进 `loadProblems`、不打「已载入」印记、修好目录后下一次调用自动重试。

### 为什么不能真起进程

真起进程要过 DSH 的插件加载与工具注册链路，成本高、且失败时说不清是插件问题还是夹具问题。这里用的是等价物：丢掉 `service` 实例、用同一份磁盘重新构造宿主，让它只能从磁盘 hydrate。它覆盖的正是「进程内缓存与磁盘不一致」这一类问题——0.3.43 发布时踩过的那个坑（磁盘已换新版、运行中的进程仍加载旧模块，`flowgate_status` 继续报旧版错误）就属于这一类。没覆盖的是模块缓存与宿主注册链路本身，已在施工单第 5 节第 6 点另记。

### 用例与实测

`test/host.test.mjs` 新增五条：T3 两条（冷启动读回、第三个全新宿主读到同一条）、C1 两条（库读不了时 `flowgate_status` 仍能回答并说清盘上没丢；此时不许把「读不了」说成「没有流程」）、C2 一条（冷恢复补记门禁时写不进去只记账、不抛，流程与门禁都还读得到）。

冷启动：同一条流程 `id`、同一阶段、`scopeFrozen:true`、`scope.frozenAt` 等于 `scope.json` 里的 `frozen_at`、文件清单逐条一致。库读不出来时（`fs.statSync` 抛 `EPERM` 或文件写成 not-a-database）：`flowgate_status` 仍回答 `active:false`，`loadProblems[0]` 是 `{ file: 'flowgate.sqlite', reason: 'read-error', message }`，message 里带工作区路径并写明「盘上的流程没有丢」与「不必重启」；`flowgate_cancel` 不再答「当前会话没有流程」。冷恢复写不进去时（`fs.mkdirSync` 对库根抛 `EACCES`）：`active:true`、`stage:'S1'`、`waiting.gateId` 仍读得到，`summary` 同时念出「状态写盘失败」与「无法创建流程库目录」。

补上之后，`docs/test-gaps.md` 里 T3（宿主进程重启后的状态恢复）那一行与整节已删除。

## T5 `run_code` 里的 Node IO 判定（2026-12-06）

[测试缺口](test-gaps.md) 原先记着 T5：`run_code` 里的 Node IO 写法只被「顺带拒绝」——整条语句不是合法的转发形式，落到 `not-a-forwarding-statement`，不是按意图拒绝；解析器一旦放宽就会静默放行，而且不会有任何测试变红。0.3.47 把这条补上，本节是证据。

判定层新增第 37 个模块 `lib/run-code-io.js`：`bareCodeOf` 把可执行代码从源码里取出来（字符串、注释、正则字面量换空格），`ioTraceOf` 用痕迹表扫一遍并回出 `{ label, index, line, column, text }`。剥离器只抹模板字面量的静态段，`${...}` 插值原样保留——0.2.16 那版把整个模板字面量换成空串，插值里的 `require('fs').writeFileSync(...)` 跟着一起消失。`lib/guard.js` 的 `forwardingRejection` 在 `explainToolForwarding` 报错之后才问 `ioTraceOf`：合法转发根本不经过痕迹表，所以剥离器即使误判，最坏也只是把一段本来就要被拒的代码的理由说得不够准。命中时走 `nodeIoRejection`，诊断码 `node-io`。

`node test/guard.test.mjs` → `tests 32 / pass 32 / fail 0`（原有 8 条合法/非法形态之外，新增剥离器 8 条断言、九种写法逐条拒绝、三条历史 bug 回归、四条放行回归）。`npm test` → 52 套全 `PASS`；`npm run check` → exit 0（37 模块 176 条本地依赖、`references` 37 files / 2758 calls）。

真机端到端：宿主重启到 0.3.47（`runtimeStatus: verified`、host 指纹 `542a7535` 与磁盘一致）后起一条 S1 流程，在流程激活状态下于 `run_code` 里发 `const fs = await import("node:fs")`，被当场拦下、程序未执行；文案带诊断码 `node-io`、命中的标签、行列位置与改法，读起来指向「改用登记的工具」而不是「改格式」。插值形式（`${(await import("node:fs")).readdirSync(".").length}` 写在模板字面量里）同样被拦，位置落在插值那一列；注释与字符串里的同名文字、以及正常工具调用都不受影响。

补上之后，`docs/test-gaps.md` 里 T5 那一行与整节已删除——那份文档只记还没钉住的东西，补完就删。

## C5 追问配图与核验（2026-12-02）

使用 Windows、Node.js `v26.13.1` 和独立 Chrome `158.0.8127.37` 运行 `npm run ui -- --questions-only`。覆盖 264 / 320 / 390 / 768 / 1280 像素及明暗主题，共 30 个场景、30 次布局快照、62 项检查，全部通过。两种 S2 答题入口均验证了键盘选中、空选禁用提交、选中时不发送请求，以及确认后一次发送两项。图像来自源码组件与模拟接口。

`npm run test:ask` 的 7 项测试全部通过，包含宿主将多选答案按原选项顺序写入工具结果、流程记录和事件的检查。`npm run check` 通过。

## C6 会话原生问答核验（2026-12-02）

`npm run test:ask-native` 的 7 项测试通过。重新采集的三张追问配图覆盖插件工作台卡片和快捷栏，同一套组件预览的 62 项检查通过。当前 GUI 的直接请求返回 HTTP 401，桌面调试端口不可用，实际 DSH 会话中的原生问答卡截图仍待补充。

## C1–C4、E1–E4、R1–R3 发布前核验（2026-12-02）

| 工单 | 实现提交 | 核验范围 |
| --- | --- | --- |
| C1–C4 | `e3e8507`、`74b8cb2`、`25388e4`、`7e1251a` | 一句话启动、S1 最小交件、S2 就地补录、冻结范围展示和守卫。 |
| E1–E4 | `f8a4a10` | 开发变更与意图对照、S4 逐条证据和缺口处理、开发门禁问题确认、完整报告与导出校验。 |
| R1–R3 | `f8a4a10`、`35867d6` | 工作台与快捷栏暂停和恢复、约束释放、结项证据与两步清理。 |

验证环境为 Windows，Node.js `v24.22.3`。验证时的包版本为 `0.2.25`，相关变更收入 [0.3.0 更新记录](../CHANGELOG.md#030)。

| 命令 | 退出码 | 结果 |
| --- | ---: | --- |
| `npm test` | 0 | 34 套全部通过，包括客户端与宿主 HTTP 集成回归。 |
| `npm run check` | 0 | 模块指纹、语法、事件、写操作契约、分层及范围约束等静态检查全部通过。 |
| `git -c core.whitespace=cr-at-eol diff --check` | 0 | 差异格式检查通过。 |
| `npm run test:gatemode` | 0 | 当时在允许启动子进程的终端执行，25 项通过，含 N06 和 N07。 |
| `npm run test:acceptance` | 0 | 53 项通过。 |
| `npm run test:provenance` | 0 | 25 项通过。 |
| `npm run test:ledger` | 0 | 12 项通过。 |
| `npm run test:events` | 0 | 8 项通过。 |
| `npm run test:snapshot` | 0 | 16 项通过。 |

旧版在禁止启动子进程的沙箱中可能报 `spawnSync C:\nvm4w\nodejs\node.exe EPERM`。N06 和 N07 经正式动作路由执行，覆盖严格档的报告交件、回退与重交、持续发现轮次和结项。

后续复核（`0a7d67a`）将 N06、N07 的验收夹具改为由 `node:test` 在当前进程执行。`npm run test:gatemode` 与 `node --permission --allow-fs-read="*" --allow-fs-write="*" test/gatemode.test.mjs` 均退出 0，分别通过 25 项。后一个命令显式启用 Node 权限模型且未授权子进程，用于验证这套用例可直接运行。该模式同时禁用 `fsync`，结项证据文件的写入由正常模式的测试覆盖。[严格档回归](../test/gatemode.test.mjs)

真实 GUI 未覆盖。浏览器调试端口 9229 无法连接，现有宿主的状态接口对未认证请求返回 HTTP 401。[客户端交互测试](../test/client.test.mjs)覆盖主卡与快捷栏共用忙碌状态，以及失败后重复使用同一请求。[宿主路由集成测试](../test/integration.test.mjs)覆盖旧操作失效、工作区与会话校验、重复请求回执，以及恢复后沿用原门禁。

## 合法的 `..` 前缀文件名被当成项目外路径（2026-12-01）

需求：用户提交审计发现 N09——基线 0.2.2 / 37a2fecc，`lib/scope.js:299`、`:304`、`lib/guard.js:122`、`:125`。项目里名为 `..notes.txt` 的文件、名为 `..缓存` 的目录，会被当成越界，无法正常纳入 scope。

复核结论：缺陷真实存在。根因是**把字符前缀当成了路径段边界**：`normalizeScopeEntry` 写 `if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null`，`normalizeTarget` 写 `if (rel.startsWith('..')) return absolute...`。`relative()` 只会对真正的父目录路径段产出以 `..` 开头的相对路径，但 `..notes.txt` 的第一段是 `..notes.txt`，同样以两个点开头。

后果是两处判定一起错，而且错得互相印证：scope 提交时这类条目被静默剔除进 `dropped`（用户与 Agent 都看得见「你声明的这条不算数」）；写操作时 `normalizeTarget` 又把同一个文件归成项目外绝对路径，与 `allowed` 里的相对条目永远匹配不上，拒绝理由写的是「该文件不在冻结 scope 内」——与 scope 里明明声明了它自相矛盾。

复现（临时目录里真实建出 `..notes.txt`、`..缓存/说明.txt` 两个条目）：

| 条目 | 修前 scope | 修后 scope | 修前 target | 修后 target |
| --- | --- | --- | --- | --- |
| `src/a.js` | `src/a.js` | `src/a.js` | `src/a.js` | `src/a.js` |
| `..notes.txt` | `null`（剔除） | `..notes.txt` | `<cwd>/..notes.txt` | `..notes.txt` |
| `..缓存/说明.txt` | `null`（剔除） | `..缓存/说明.txt` | `<cwd>/..缓存/说明.txt` | `..缓存/说明.txt` |
| `../outside.js` | `null` | `null` | `C:/…/outside.js` | `C:/…/outside.js` |

修前 `dropped` 有三条（含两个合法条目），`targetDenial` 对 `..notes.txt` 返回「该文件不在冻结 scope 内」；修后 `dropped` 只剩 `../outside.js`，`targetDenial` 返回 `null`。

| 落地 | 做法 |
| --- | --- |
| 只认路径段 | 新增 `isOutsideRelative(rel)`：按 `/` 与 `\\` 切段，第一段等于 `..` 才算越界 |
| 判定同源 | `normalizeScopeEntry`、`normalizeTarget`、`isOutsideFlowRoot` 三处都改调它，不再各写一套前缀判断 |
| 边界不变 | `..`、`../x`、`../../x`、跨盘绝对路径照旧拒绝（`normalizeTarget` 仍返回项目外绝对路径，便于与 scope 比较时天然不相等） |
| 回归 | `test/guard.test.mjs` 新增一条，覆盖纯函数与 `scopeDenial` 端到端；反向验证把两处改回字符前缀，恰好这一条变红 |
| 不变量 | 新增 G52「『是不是流程根之外』只认路径段，不认字符前缀」 |

## 写盘失败后列表缓存把「没落盘的状态」当成磁盘摘要（2026-12-01）

需求：用户提交审计发现 N08——基线 0.2.2 / 37a2fecc，`lib/write.js:83`、`:91`、`lib/hub.js:55`、`:130`。一次更新遇到暂时性写盘失败后，历史列表一直显示「已完成」，而实际恢复出来仍是「未完成」，反复刷新列表也不纠正。

复核结论：缺陷真实存在，而且触发面比报告写的更宽——除了 `writeJsonAtomic` 抛错，**快照超限不写盘**那条路径同样会通知观察者。根因是通知没有受写盘结果约束：`persist()` 在 catch 之后照样调 `notePersisted(flow, file)`，观察者 `rememberPersistedFlow` 于是用 `fileSignature(file)`（此时还是上一份快照的签名）搭配 `hubFlowSummary(null, flow)`（此时是没落盘的内存摘要）写进缓存。之后磁盘签名不变，`hubFlows` 那句 `cached.get(name).signature === signature` 成立就 `continue`，永远不再读盘。

复现（真实 `persist` + 真实 `hubFlows`，把 `flows/tmp` 换成同名文件注入写盘失败）：

```json
{"persistError":"EEXIST: ... mkdir ...flows\\tmp","diskFinished":false,"hubFinished":true,"repeatedHubFinished":true}
```

同一个探针还暴露了同根因的第二处：`{"persistProblem":"oversize","diskFinished":false,"hubFinished":true}`——超限不写盘时列表照样显示那份只在内存里的状态。

影响面：同进程内历史列表与冷恢复读到的状态不一致，活动计数可能偏离实际；进程退出后模块缓存清空，所以没有跨进程持久化证据。是「显示与磁盘不符」，不是数据丢失——内存状态本身没有回滚，流水也照常写。

| 落地 | 做法 |
| --- | --- |
| 通知受写盘结果约束 | `persist()` 记一个 `persisted` 标志，只有 `writeJsonAtomic` 真的成功才 `notePersisted` |
| 超限同一条路径 | `body === null`（序列化失败 / 超限不写）时同样不通知 |
| 缓存条目不凭空登记 | `rememberPersistedFlow` 拿不到签名（文件已不在）时直接返回，不留一条永远对不上的条目 |
| 内存覆盖保留 | `hubFlows` 末尾那段「活跃流程以本服务内存为准」不动：那是看得见最新进度，与「假装落盘成功」是两件事 |
| 回归 | 新增 `test/n08-persist-cache.test.mjs`（6 项：成功写盘、写失败旧快照、首次写失败、超限不写、内存覆盖、恢复后跟上）；先让列表读过一次盘再注入失败，否则缓存桶还没建立、等于绕开这条链路 |
| 不变量 | 新增 G51「通知必须以写盘真的成功为前提」 |

## 发现账本把「改了还报」当成新问题：轮数永远从 1 开始（2026-12-01）

需求：用户提交审计发现 N07——基线 0.2.2 / 37a2fecc，`lib/ledger.js:89`、`:106`、`:129`。同轮既改动又重报同一发现时，持续轮数被重置；预期 `firstSeenRound: 1` / `rounds: 3` / `persisting`，实际 `firstSeenRound: 3` / `rounds: 1` / `open` 并进 `added`。

复核结论：缺陷真实存在。根因不是「少判一次」，而是同一个函数里两处逻辑按顺序执行、后者读到的状态已被前者改写：预处理先把 hunk 命中的条目就地改成 `state: "fixed"`，等处理本轮 `submitted` 时，`existing.state !== "fixed"` 这条判据无法区分「本轮刚判死」与「历史已判死」，两者被压成同一个状态值。`:104` 那句注释的本意是对的，代码看到的却是另一个东西。

复现（`reconcileLedger` 纯函数，hunk 覆盖第 8–15 行、发现落在第 12 行）：

```json
第1轮 新增        {"firstSeenRound":1,"rounds":1,"state":"open"}        // added
第2轮 持续        {"firstSeenRound":1,"rounds":2,"state":"persisting"}
第3轮 hunk+重报    {"firstSeenRound":3,"rounds":1,"state":"open"}        // added ← 缺陷
第3轮 hunk 不重报  {"firstSeenRound":1,"rounds":2,"state":"fixed"}       // 语义正确
第4轮 fixed后重开  {"firstSeenRound":4,"rounds":1,"state":"open"}        // 语义正确
```

影响面：`rounds` 只有三处消费——界面的「（持续第 N 轮）」、报告回填、`ledgerSummary.worstStreak`（只被 `flow.reviewQuality` 与一条测试读）。改道判据是另一套：`reviewStallKeys` 读本轮可见条目的 id 集合，id 不含行号，重置与否不影响连退计数；`testStall` 走验收缺口。所以这是记录与统计失真，不是死锁——但「它第一次出现在第几轮」被直接覆盖，复盘时查不回来，而人判断「该不该换方案」看的正是这份账本。

| 落地 | 做法 |
| --- | --- |
| 区分两种 fixed | 预处理记下本轮因 hunk 判死的 id（`fixedThisRound`），第二步只在「历史判死」时当新案重开 |
| 同轮重报算持续 | `revived` 命中时走 `persisting` 分支：`rounds` 加一、`firstSeenRound` 保留、不进 `added` |
| 清掉陈旧标记 | 恢复成 `persisting` 时删 `fixedRound`，避免下一轮被误读成「上轮就修好了」 |
| 守住另两条语义 | hunk 覆盖且不再上报仍判 `fixed`；历史 `fixed` 后再出现仍当新案重开 |

## 产物被拦下之后没有出口：用户照提示想补证据，界面无按钮可点（2026-11-30）

需求：用户提交审计发现 N11——基线 0.2.3 / 工作区未提交，`lib/client.js:3300`、`lib/decisions.js:743`。N10 触发后报错让评审补证据重提，可门禁上只有「通过」「接受建议」「退回开发修复」三个动作；退回会清空评审、重走一整轮 S3。预期门禁上有重提动作，或至少把失败原因写进事件并唤醒 Agent。

复核结论：缺陷真实存在，而且是**N10 只修了一半**留下的空洞。0.2.11 让交件侧也跑一遍 `artifactDefects`，`needs-revision` 正确返回了，但只做了「不再假装成功」这一半：被拦下的产物没有任何界面出口，Agent 收到 `needs-revision` 之后也不会自己再交一次。用户手上唯一能点的「退回开发修复」代价最大——它清空 `flow.review` 并要求重走整轮 S3。另一半是反向的：用户去点别的按钮时，409 只回到浏览器，`decideGate` 抛错前不写任何东西，Agent 那边一直睡着。

复现（假宿主走真实 apply，S3 交一份 `basis.quote` 对不上的 design 发现）：

```json
交件返回： {"decision":"needs-revision","revisions":["评审角度「正确性」的发现全部未核实（位置与描述对不上）：请补上能对上的证据后重新提交"]}
点「通过评审」： {"status":409,"error":"这些评审角度的发现全部未核实…"}   // flows.jsonl 无新增，Agent 无消息
视图按钮： ["退回开发修复"]                                          // 没有重提，退回会清空这份报告
```

| 落地 | 做法 |
| --- | --- |
| 重提出口 | `lib/client.js` 的 `requestRevision`：S3 / S4 门禁与 dock 快捷入口都给出「请评审补证据后重提」，只发消息、只记账，**不动 `flow.review`**——重提的前提就是报告还在 |
| 拦下时记账 | `submitGate` 被拦下时写 `flow.reviewDefects`（`stage` / `kind` / `items` / `at` / `attempts` / `repeats` / `lastAt` / `lastRequest`），视图投影成 `view.artifactDefects`，徽标显示「待补证据」 |
| 被拦下不算已交 | `gatePending` 加 `!flow.reviewDefects`：以前界面显示「等待确认」并给出可点按钮，点下去才 409——看着能办，实际办不了 |
| 点不动要留原因 | `decideGate` 校验失败先 `recordGateRejected` 写一条 `gate.rejected`（阶段、决定、原因），再抛错；错误对象带 `flowgate.gateRejected`，路由层据此叫醒 Agent，按钮点击与等待器续体两条路径都覆盖 |
| 连点不重复叫醒 | `attempts` 数「用户请求了几次」（按钮上写的就是它，连点也加），`repeat` / `lastRequest.ok` 单独记有没有真的投递——两件事混成一个数就再也分不清「用户点了三次」和「Agent 被叫了三次」 |

为什么之前查不出来：N10 的修复被验收成「交件返回 `needs-revision` 且门禁不开」，到此为止；没有一条用例问「那用户现在能点什么」。`requestRevision` 这个动作在服务端与界面两侧都不存在，所以既没有回归可跑，也没有按钮可点——缺的是入口，不是判据。

限制：重提只把「补什么」发给 Agent，报告原样留着；Agent 补完证据要重新交件，新报告才会替换旧报告（旧报告仍在盘上，直到被替换）。10 秒内连点只记账不重复投递，用户看到的次数照常增长。签收侧被拒（例如评审后代码已变）不产生重提出口——那不是补证据能解决的问题，它写 `gate.rejected` 并叫醒 Agent，原因留在界面的错误条里。

验证：新增 `test/n11-revision.test.mjs` 7 项（交件被拦下不开闸、`view.revision` 记账、重提不清空报告且 Agent 收到点名角度的消息、10 秒内连点、没有可重提产物时 409、签收被拒回传 Agent、审计写 `gate.artifact_blocked` 与 `gate.revision.requested`）；`test/integration.test.mjs` 里「被拒点击不推进阶段」的断言从「事件数不变」改成「恰好 +1 且那条是 `gate.rejected`」；`npm test` 三十套全 `PASS`，`npm run check` 退出 0。

## 交件时说成功、点按钮才拒绝：Agent 与用户一起卡在同一个缺口上（2026-11-30）

需求：用户提交审计发现 N10——报告提交时返回 `submitted`、`blocking: 0`，用户点「通过」才抛「这些评审角度的发现全部未核实（位置与描述对不上）：正确性」。预期交件时就告诉 Agent 签收不过。

复核结论：缺陷真实存在，复现成功，而且根因比报告描述更广——不是「少调一个函数」，而是**这份产物能不能签收，交件侧从来没问过一次**。`submitGate`（`lib/decisions.js`）只负责落盘、登记门禁请求、拼返回值；校验只在三处发生：用户点按钮的 HTTP 路径、`passGate`、自动模式的 `gateBlockers`。前两者太晚，第三者只在自动模式跑。

复现（`.tmp-audit-2026-11-30/n10/probe-n10.mjs`，假宿主走真实 apply，评审只带一条 `basis.quote` 对不上的 design 发现）：

```json
交件返回： {"decision":"submitted","blocking":0,"next":"S3"}
落盘角度： {"发现数":1,"未核实":1,"blocking":0,"gate":{"pending":true,"interrupted":false,"request":null}}
点「通过评审」： {"status":409,"error":"这些评审角度的发现全部未核实（位置与描述对不上）：正确性；请让评审补上能对上的证据后重新提交。"}
点「跳过评审」： {"status":200,"error":null}
```

| 落地 | 做法 |
| --- | --- |
| 判据只留一份 | `lib/flow.js` 新增 `artifactSignals` / `artifactDefects`：快照失效、S3 的全未核实角度、被丢弃的严重发现、角度未覆盖；`gateValidation` 改为消费同一份，报错优先级一字不动 |
| 交件侧也判 | `submitGate` 在登记门禁请求之前先问一遍，有缺陷就返回 `needs-revision` + `revisions`：产物照常落盘，门禁不开 |
| 等签收也要一致 | `flowgate_wait` 与两个 `_run` 入口遇缺陷不挂起，只把同一份缺口复述一遍 |
| 自动模式留原因 | `gateMode === 'auto'` 时把缺陷写进 `flow.gateBlockers`，界面能回答「这次为什么没自动过」 |
| 不判什么 | 评审后代码已变（外部条件）与验收缺口（要用户拍板）不进交件侧：把「合法但时机不对」变成硬拒，是另一种卡死 |

为什么之前查不出来：`submitGate` 不校验是按设计拆出来的（G35：交件立即返回、不中断、可重跑），校验自然被留在签收那一侧；而**跳过评审**对一份没站住的报告仍然合法，所以「跳过能过、通过不能过」这件事看着像用户的选择，不像缺陷。回归原本也只测「门禁开着时点按钮被拦」，没有测「门禁根本没开」。

限制：`needs-revision` 只挡「通过」，不挡「跳过」（跳过的缺口照实记进 `flow.review.skippedUnverified`）；界面上按钮仍在，`needs-revision` 体现为门禁请求不登记，不是按钮消失。

验证：`test/host.test.mjs` 473 项、`test/gatemode.test.mjs` 18 项、`test/subagents.test.mjs` 81 项全通过；`npm run check` 退出 0。

## 引文少写行首缩进就判「这行不存在」：整条评审角度作废（2026-11-30）

需求：用户提交审计发现 N13——基线 0.2.3 / 工作区未提交，`lib/findings.js:76` 用整行逐字节相等核对 `basis.quote`，去掉行首缩进即判未核实，进而触发 N10/N11 的死锁：交件时不跑门禁校验、签收时才硬拒，而未核实角度又没有「重提评审」出口。

复核结论：缺陷真实存在，而且是**测试明文锁定的规格**，不是漏写。`lib/findings.js:76` 原文是 `if (typeof quote === 'string' && !source.lines.includes(quote))`，`source.lines` 由 `lib/flow.js:687` 生成，只去 `\r`、不做空白归一；`test/host.test.mjs` 里同时钉着「带缩进通过」与「去缩进必须判未核实」两条断言。

复现（`checkFinding` 纯内存输入，文件里那行是 `  const indented = response`）：

```json
{"label":"带行首缩进的原文","unverified":[]}
{"label":"去掉行首缩进","unverified":["basis.quote 不是 src/session.mjs 中真实存在的一行"]}
{"label":"制表符 / 行尾空格 / 行内空白不同 / 不存在的行","unverified":["…"]}
```

同一角度两条 design 发现都只丢缩进时，整角度全部未核实，`gateValidation` 抛「这些评审角度的发现全部未核实（位置与描述对不上）」。

方案与落地：

| 改动 | 落在哪 | 怎么验证 |
| :--- | :--- | :--- |
| 新增 `quoteMatchesLine(quote, line)`：两侧去空白后逐字相等，含换行或空串直接 false | `lib/findings.js` | `test/quote-match.test.mjs` 三条纯函数用例 |
| `checkFinding` 的 design 分支改用它，失败文案带上口径原文 | `lib/findings.js` | 报错里出现 `QUOTE_RULE` |
| 口径文案只有一处 `QUOTE_RULE`，工具 schema 与评审提示都从它取 | `lib/index.js`、`lib/subagents.js` | 三处文案同源，改一处即三处一致 |
| 改掉锁定旧行为的断言，补「行内多一个空格仍判未核实」 | `test/host.test.mjs` | 五条发现里第三条（去缩进）已核实、第四条（行内多空格）未核实 |
| 新套件接入 `scripts/run-tests.mjs` 与 `npm run test:quote` | `scripts/run-tests.mjs`、`package.json` | 套数断言 27 → 28 |

**为什么之前查不出来**：旧用例把「去缩进必须判未核实」当成正确行为写进了断言，于是任何少写空格的输入都被这套规格固定为失败；而这条规格本身来自一次有意的收紧（防「整行代码当锚点蒙混」），收紧时没区分「排版差异」与「内容差异」。

限制：只忽略行首行尾空白，行内空白仍逐字比；同一段代码的不同缩进不再可区分（定位靠 `file` 与 `evidence`，不靠缩进）；已经落盘的报告不会重判——`unverified` 在归一阶段就写进快照，判据改了也不会回头重算，卡住的流程仍需重提一轮评审。本次核查基于磁盘源码与自建夹具，真实 GUI 与运行宿主未与本次提交同版验证。

## 评审的必读清单与校验清单不是同一份：多文件 scope 只改其一时整角度判未覆盖（2026-11-30）

需求：用户提交审计发现 N05——基线 0.2.2，scope 声明了两个文件 A、B，本轮 hunk 只触及 A；子代理为 A 给出了完整有效读取证据，B 按轮转审计规则处理，预期两侧按同一个 `reviewTargetPlan` 校验，实际整角度判 `uncovered`，报错「目标文件未完成读取或缺少有效内容证据：…b.txt」。

复核结论：缺陷真实存在，而且**校验比提示更严**——轮转审计文件 B 连「报 0 条老问题」都不算完成，必须读出首尾内容证据。问题不在「检查写错了」，而在提示与校验各自推导了一份目标集合：

| | 提示（`anglePrompt`） | 校验（`runAngle`） |
| :--- | :--- | :--- |
| 必读 | `plan.targets` = hunk 触及的文件 | `reviewTargets(flow)` = 整个 scope |
| 轮转审计文件 | `plan.audit`，明写「不要求 readEvidence」 | 被并进必读集合，要求 `checkedFiles` + `readAttempts` + 恰好一条首尾证据 |

于是只要 scope 文件数大于 1 且本轮 hunk 只触及其中一部分，这个角度必然被判未覆盖，报错还会指向提示里从没要求读的文件——**用户按提示做对了，仍然被判没做完**。这不是放过问题，而是让评审门禁永远过不去，且给出的理由是错的。

复现（`reviewTargetPlan` + `reviewReadGaps` 纯函数输入，scope 声明 `a.txt`/`b.txt`，hunk 只改 `a.txt`，报告只给 `a.txt` 的证据）：

```json
{"case":"hunk 只涉及 A，子代理按提示只读 A 并给出有效证据",
 "提示要求必读":["a.txt"],"轮转审计":["b.txt"],"校验用的目标集合":["a.txt","b.txt"],
 "coverage":"uncovered","executionError":"目标文件未完成读取或缺少有效内容证据：b.txt"}
{"case":"没有 hunks：退回全 scope","提示要求必读":["a.txt","b.txt"],"fallback":true,"coverage":"covered"}
```

方案与落地：

| 改动 | 落在哪 | 怎么验证 |
| :--- | :--- | :--- |
| 目标集合只在评审入口算一次，随这一轮透传给每个角度；提示与校验共用同一份 `plan` | `lib/index.js`、`lib/subagents.js` | `anglePrompt` 的必读清单恒等于 `plan.targets` |
| 新增 `reviewReadGaps(flow, plan, report, readAttempts)`：必读按 `plan.targets` 判四项齐全，审计按 `plan.audit` 只判「读到过」 | `lib/subagents.js` | 只读审计文件不写 `checkedFiles`/不给证据 → 仍算完成 |
| 审计文件没读到时报一条单独的错，不与必读混在一起 | `lib/subagents.js` | 无读取记录 → 「轮转审计文件没有读取记录」 |
| 审计池只收磁盘上真实存在的文件 | `lib/subagents.js` | 声明了但不存在的文件不进 `plan.audit` |
| hunk 触及 scope 外的文件单独标 `outOfScope`，提示里说明「不是 scope 内缺陷」 | `lib/subagents.js` | `plan.outOfScope` 含该文件且提示里出现说明 |

**为什么之前查不出来**：`test/subagents.test.mjs` 的 `advance()` 把 `scope.files_expected_to_change` 硬编码成单文件 `['src/auth/session.ts']`。单文件 scope 下 `plan.targets` 恰好等于 `reviewTargets(flow)`，两份集合天然重合，这个洞在夹具里根本不可能暴露——不是断言写松了，是夹具的形状比被测逻辑窄。

限制：目录后缀沿用「只比命令、不比目录」的既有口径，本节不扩契约；`fallback`（采集不到 hunk）时全 scope 都要完整读取，这是降级路径的代价，提示里已明说「未拿到 diff」。多文件 scope 下审计文件每轮只轮一个，n 轮才覆盖整个 scope，这一点未变。

验证：`test/review-plan.test.mjs` 七条（必读只剩触及文件、按提示做完算完成、审计只要读到过、必读四项缺一即未完成、无 hunk 回退、审计池只收存在的文件、越界文件单独标注）；红检把校验改回全 scope 后恰好是其中两条失败（多文件 scope 只改其一的两种形态），还原后全绿。`docs/invariants.md` 新增 G45。

## 验收证据的覆盖关系缺了一维：AC 没声明过的命令也能给这条 AC 背书（2026-11-30）

需求：用户提交审计发现 N06——基线 0.2.2，AC-1 在 `verification.commands` 里只声明了命令 A，全局清单里有 A 与 B，提交 B 的执行证据仍被判 `pass`；并追问「这个问题呢」，随后授权「都改，命令也改」。

复核结论：缺陷真实存在，而且比报告描述的更广——不是「检查写错了」，是**这一维根本没进判定函数**。`lib/acceptance.js` 的 `evaluate` 作用域里有 `criterion`，但调用 `evidenceProof(entry, runtime, allowedCommands)` 时没传；`evidenceProof` 只问 `commandAuthorized(command, allowedCommands)`，即「这条命令在不在全局清单里」。清单回答的是「能不能跑」，而 AC 的 `verification.commands` 回答的是「能证明什么」，两件事被合成了一件。

同一份源码里，S1 已经在用正确的口径：体检时 `attested` 收集的就是 `executable` 的 `verification.commands`，`unattested = supplemented.filter((command) => commandCoveredBy(commandList, command) && !commandCoveredBy(attested, command))`。也就是说 **S1 接上了 AC 这一维、S4 没接**，于是「S1 判它没出处、S4 判它通过」的分叉一直存在。

用纯内存 `acceptanceLedger` 输入实测四个洞：

| 输入 | 实际 | 应该 |
| :--- | :--- | :--- |
| AC 声明 `node test/a.mjs`，证据 `node test/b.mjs`（B 也在清单里） | `pass` | `uncovered` |
| AC 完全没写 `commands`，证据 `node test/b.mjs` | `pass` | `uncovered` |
| AC 声明 `a.mjs`，证据 `git status`（只读命令） | `pass` | `uncovered` |
| 镜像对照：AC 声明 `b.mjs`、证据 `a.mjs` | `pass` | `uncovered` |

第四行是关键：换过来也通过，说明判据里真的没有 AC 这一维，不是「某条命令恰好在清单里」。

只读命令这一支是同一个病根的另一面。`commandAuthorized` 对只读命令直接放行（`readonlyCommandOk`，只读链永远被授权），这对「能不能执行」是对的——只读命令不需要批准；但对「能证明什么」是错的，而且错得稳定：**只读命令永远被授权，于是永远能给任意 AC 背书**。所以一条 `git status` 就能把任意一条验收标准记成通过。

方案与落地：

| 改动 | 落在哪 | 怎么验证 |
| :--- | :--- | :--- |
| 新增 `commandProves(command, criterion, allowedCommands)`：先过权限、再过「这条 AC 声明了它没有」 | `lib/acceptance.js` | 声明 A 证据 B → `uncovered`；声明 A 证据 A → `pass` |
| `evidenceProof` 收 `criterion`，`evaluate` 的调用点补传 | `lib/acceptance.js` | 同上 |
| 拒绝时念清是哪一条：`notDeclaredReason` 带上 AC 声明的命令清单，没写就写「（没写）」 | `lib/acceptance.js` | 断言 reason 里出现「不是这条验收标准声明的命令」与声明清单 |
| `excluded` 分支的 `probe.command` 同样要归属当前 AC | `lib/acceptance.js` | 探测命令改成 `git status` → `uncovered` |
| S1 体检的 unauthorized 检查从 `commandAuthorized` 改成 `commandCoveredBy(commandList, command)` | `lib/acceptance.js` | `codesOf(['npm test'], 'git status')` 含 `ac-command-not-authorized` |
| 目录后缀沿用「只比命令、不比目录」的既有口径，不扩契约 | 文档 | 边界写进本节限制 |

为什么 S1 也要改：只改 S4 会造出新的分叉——S1 放行一条只读命令、S4 又拒它，同一份 scope 在两边得到不同结论。两边必须用同一个口径，即「AC 声明过」。

**为什么之前查不出来**：既有用例 `只读命令不写进清单也能记账，与执行侧的只读通道同源` 把「只读命令能被授权」写成了正确行为，而它当时测的是执行通道，被顺手当成了证明通道的规格。夹具里的 `unit` 常量不带 `verification.commands`，于是所有用例都跑在「AC 没声明命令」这条路上——而这恰好是判据最宽松的情形，怎么测都绿。

限制：只比命令、不比目录——执行目录（`workdir`）是执行时才知道的，验收证据里没有这个字段，所以「同一条命令在不同目录跑」在当前契约下无法区分。要区分就得给证据加 `workdir` 字段，那是扩契约，不在本次范围。只读命令现在不能再给任何 AC 背书，如果某条验收标准确实要靠只读命令证明（例如「仓库里没有未跟踪文件」），它必须把这条命令写进自己的 `verification.commands`——写进去就同时进了清单，用户批准时看得见。本次核查基于磁盘源码与自建夹具，真实 GUI、真实网络故障及运行宿主未与本次提交同版验证。

改动范围：`lib/acceptance.js`、`test/acceptance.test.mjs`、`test/command-identity.test.mjs`、`docs/invariants.md`（新增 G44）、`docs/development.md`、`docs/verification.md`、`CHANGELOG.md`、`package.json`。

验证：`node test/acceptance.test.mjs` 49 项全部通过；`node test/command-identity.test.mjs` 25 项全部通过；`node test/host.test.mjs` 469 项全部通过；`node test/integration.test.mjs` 45 项全部通过；`npm run check` 退出 0。

## 并发操作时晚到的旧结果会退回旧状态：判新旧改由宿主修订号决定（2026-11-30）

需求：用户提交审计发现 N04——两个动作并发时，新响应先到、旧响应后到，晚到的旧响应重新领号后覆盖了更新的状态；并追问「这个问题呢」，随后授权「改吧」。

复核结论：缺陷真实存在，但边界比报告窄。机制成立且原因是一句**写在注释里的设计判断**，不是笔误：`lib/client.js` 的 `act` 在回包到手后才 `nextSeq`，注释原文「操作结果代表宿主处理完之后的状态，一定比任何在飞的轮询快照新」。单操作时成立；两个动作并发时不成立——宿主先处理 A、后处理 B，网络可以让 B 先回包、A 后回包，晚到的 A 领到更大的号，按「号大者赢」把 B 的结果覆盖掉。用 `vm` 跑生产客户端、按 action 名受控放行回包复现：`{"case":"concurrent-actions-out-of-order","先接收":"newer-state","后接收":"older-state","最终界面":"older-state","回退":true}`；顺序到达时无回退。另一条对照探针（轮询与动作交错）显示这条常见组合**已被原机制挡住**——`pull` 在发出前领号、`act` 在回包后领号，号序与真实顺序一致——所以报告的 P2 而非 P1 判断成立，但缺陷不是理论问题。

方案调研：为什么不能用服务端现成的量当判据。`viewOf` 里有两个「每次请求都变」的派生值——`elapsedMs` 与 `activity.elapsedMs`（都基于 `Date.now()`），所以整份视图的哈希不可用；`flow.updatedAt` 只在落盘时刷新，同毫秒可相等且不反映读取，也不可用；事件流水没有序号字段。结论：号必须**专门为「视图代数」新造一个**，并且由服务端在生成视图那一刻领。

方案与落地：

| 改动 | 落在哪 | 怎么验证 |
| :--- | :--- | :--- |
| 新增 `viewRevision` 计数器，`viewOf` 在生成视图那一刻领号并随视图下发 | `lib/index.js` 的 `WorkbenchService.constructor` 与 `viewOf` | 两个动作乱序回包时界面停在「后处理」的那份 |
| 新增 `instanceId`（`randomUUID()`）：换实例时号从 0 重数，不认实例就会永远拒收 | 同上 | 换 `instanceId` 后更小的号必须接受；同实例内更小的号照样拒收 |
| `applyUpdate` 见带视图的更新就比 `view.revision < state.viewRevision`，号小整条丢弃；落地时把 `appliedSeq` 前推，避免更早发出的请求失败后按旧号写回连接状态 | `lib/client.js` 的 `revisionOf` / `applyUpdate` | 既有 G10 四条与新增两条全部通过 |
| 本机 `seqCounter` 降级为「只排本机事实」（错误文案、重试计数） | `lib/client.js` 的 `nextSeq` 注释与两个调用点 | 失败提示不被冲掉的用例仍通过 |
| 视图被判旧时不连坐本机事实：同一个 patch 里的 `connError` / `actionError` / 重试计数仍按本机序号落地，只丢 `view` 本身 | `lib/client.js` 的 `applyUpdate` 的 `revision < state.viewRevision` 分支 | 两条用例：一次成功拉取带着更旧视图时「连不上」要收起；一次成功操作带着更旧视图时上一次的失败提示要收起 |
| 老宿主 / 测试替身没有 `revision` 时退回按本机序号判 | `lib/client.js` 的 `applyUpdate` 的 `revision === null` 分支 | 夹具未带 `revision` 的既有用例全部通过 |

**为什么之前查不出来**：既有 G10 用例只覆盖「轮询迟到 vs 动作」，而这条组合恰好被原机制挡住；没有一条覆盖「动作 vs 动作」。`docs/development.md` 的「状态同步」节当时把「`act` 不沿用发出时的号」当成结论写了进去，等于把这个错误判断固化成了设计文档——这次一并改写。

限制：判新旧的前提是「同一个会话只有一个宿主实例在发号」，多标签页各自缓存视图仍以最后一次收到的最大号为准（与原来一致，未扩大）。修订号只解决视图新旧，不解决「两个动作谁该赢」的业务语义——两个动作在宿主端仍按到达顺序串行处理。老宿主下发的视图没有 `revision`，此时行为与 0.2.5 完全一致，也就是说升级宿主才真正修好这条缺陷。本次核查基于磁盘源码与自建夹具，真实 GUI 与运行宿主未与本次提交同版验证。

改动范围：`lib/index.js`、`lib/client.js`、`test/client.test.mjs`（G10 四条新用例）、`docs/development.md`、`docs/invariants.md`、`docs/verification.md`、`CHANGELOG.md`、`package.json`。

验证：`node test/client.test.mjs` 292 项全部通过；`node test/host.test.mjs` 469 项全部通过；`npm run check` 退出 0。把 `applyUpdate` 的修订号分支临时短路后重跑客户端套件，新增的四条里两条按预期失败（`2 / 292 项失败`）。为什么只有两条：短路点在「号更旧就整块丢弃」这一支里，而「两个操作并发」用例本来就要拒收晚到的旧视图（短路后仍然通过），「换实例」用例走的是先清零基准再比（不经过这一支）；只有「本机事实不被连坐」的两条直接命中这个短路点。

## 请求超时只包住响应头，正文停滞时界面永久转圈（2026-11-30）

需求：用户提交审计发现 N03——宿主先返回响应头、正文迟迟不到时，页面可能一直转圈，后续刷新与按钮复位也等不到；并追问「这问题呢？」。

复核结论：缺陷真实存在，且比报告描述的更严重。报告说的核心机制成立：`Response` 在响应头到达时就 resolve，旧 `fetchWithTimeout` 在 `fetch` 返回后的 `finally` 里立刻 `cancel(timer)`，调用方随后 `await res.json()` 的等待没有任何期限兜底。用 `vm` 跑生产客户端复现，得到与报告一致的指纹：轮询 `{"pollSettled":false,"remainingTimers":0,"signalAborted":false,"pulling":true}`，写动作 `{"actSettled":false,"remainingTimers":0,"actions":1}`，放行正文后两条路径都能收尾——证明卡点就是正文本身。真实网络实验（`node:http` 先 `writeHead` + `res.write` 后不 `end`，400ms 后 abort）显示 `AbortError` 确实能打断正文读取，缺的只是计时器的存活时间。

另外查明了报告没提的两处缺口：① `pullFlow`（历史详情）与 `inspectLayout` 的布局回执保存连超时都没有，是裸 `fetch`；② `act` 与 `postJson` 都用 `await res.json().catch(() => null)`，正文读不到被吞成 `null`，`act` 拿到 `null` 时 HTTP 仍是 2xx，于是补拉一次就按成功收尾、按钮复位——用户看到「办好了」，实际什么都没确认。

方案与落地：

| 改动 | 落在哪 | 怎么验证 |
| :--- | :--- | :--- |
| 一次请求收敛成唯一出口 `fetchJson(url, init, timeoutMs)`，返回 `{ ok, status, data }`，非 2xx 不抛；发起、读正文、解析全在同一次截止时间内，`finally` 只在最后取消计时器 | `lib/client.js` 的 `fetchJson` | 正文停滞时按 8 秒 / 15 秒期限收口；合法慢响应不被误判 |
| 到点用 `Promise.race` 给结论，abort 只尽力停传输；给仍在跑的 promise 挂吞掉的处理器 | 同上 | 宿主 fetch 不认 abort 时界面照样恢复，且不产生 unhandled rejection |
| 调用方 signal 与超时合并：把调用方的 abort 转发给 `controller`，不再依赖 `AbortSignal.any` | 同上 | 「调用方取消与真超时分开说话」用例：取消记成 `cancelled` 而不是 `timeout` |
| 补上两处没有期限的请求：历史详情用新增的 `FLOW_TIMEOUT_MS`（15 秒），布局回执用 `POST_TIMEOUT_MS` | `lib/client.js` 的 `pullFlow` / `inspectLayout`，`plugin.constants.flowTimeoutMs` | `assert.equal(plugin.constants.flowTimeoutMs, 15000)` |
| 去掉 `.catch(() => null)`：HTTP 非 2xx 报状态码，正文读不到报「宿主没有返回操作结果，无法确认是否成功」，解析失败报「宿主返回的正文无法解析」 | `lib/client.js` 的 `act` / `postJson` / `fetchJson` | 「正文被截断时说成解析失败，不拿空数据糊过去」与写动作版本两条用例 |
| 静态守卫：`lib/client.js` 里对 `fetch` 的裸调用只能出现在 `fetchJson` 函数体内 | `scripts/verify-references.mjs` 的 `EXIT_GUARDS` / `scanExits` | 自检 10 例；注入裸 `fetch` 后按 `lib/client.js:5226` 报出并退出 1，还原后 sha256 与注入前一致 |
| 补回归：正文停滞（轮询 / 写动作）、正文截断（轮询 / 写动作）、合法慢响应、调用方取消 | `test/client.test.mjs` 的六条 N03 用例 | 客户端套件 288 项全部通过 |

**为什么之前查不出来**：现有超时用例（「G16：宿主 API 15 秒没有响应时收口」等）都是「宿主一直不回」，也就是 `fetch` 本身不 resolve 的那种卡法；没有一条覆盖「响应头已经到了、正文不来」。报告给出的 `remainingTimers: 0 / signalAborted: false / pulling: true` 正是这个缺口的指纹——计时器已经取消、请求没有被中止、轮询还标记着在飞。

限制：本次核查基于当前磁盘源码与自建夹具（`vm` 内跑生产客户端、`node:http` 起本地服务）；真实 GUI、真实网络故障与运行宿主未与本次提交同版验证。出口守卫只查裸调用，`globalThis.fetch(...)` 这类属性访问不查——那是另一个名字，一眼能看出来。

改动范围：`lib/client.js`、`scripts/verify-references.mjs`、`test/client.test.mjs`、`docs/development.md`、`CHANGELOG.md`、`package.json`。

验证：`node test/client.test.mjs` 288 项全部通过；`npm run check` 退出 0（含 `references self-test passed (55 cases).` 与 `references verified (32 files, 1538 calls).`）；把 `lib/client.js` 换回 0.2.4 的版本重跑客户端套件，6 条 N03 用例中 5 条按预期失败（`5 / 288 项失败`），说明这些用例确实盯着这条缺陷而不是陪跑。

## 设置门禁等待上限必定报错：动作分支调了一个不存在的函数（2026-11-30）

需求：用户提交审计发现 N02——在已有流程的会话里保存门禁等待时长，无论填什么合法值都回 `setWorkspaceGateWaitMinutes is not defined`，设置存不下来；并追问「不考虑旧数据兼容，全局眼光该用什么方案彻底解决」。

复核结论：缺陷真实存在，且是当前唯一同类点。`lib/routes.js` 的 `setGateWaitMinutes` 分支写成裸函数调用 `setWorkspaceGateWaitMinutes(flow.cwd, payload?.minutes)`，这个名字既不在该文件的 import 里，文件内也没有定义——真实实现在 `lib/index.js` 的 service 方法上。每次进分支抛 `ReferenceError`，被 `/action` 的 `try/catch` 包成 HTTP 409「路由冲突」。更糟的是分支先 `applyChange` 写盘再抛错，属于「保存了又报错」的部分成功：盘上值变了，界面拿到失败提示，下一次等待读到的却是新值。静态差集扫描（未导入且未在文件内声明的调用标识符）在 `lib/routes.js` 只命中这一处。

方案与落地：

| 改动 | 落在哪 | 怎么验证 |
| :--- | :--- | :--- |
| 动作分支改走 service 实例，不再有第二份实现 | `lib/routes.js` 的 `service.setWorkspaceGateWaitMinutes(flow.cwd, payload?.minutes)` | 假 service 提供同名方法并计数，请求后 `serviceMethodCalls` 为 1 |
| 配置入口改成「拒绝就不写盘」：越界返回 `{ minutes: 当前生效值, rejected: true, saved: false }`，接受才写回并返回 `saved: true` | `lib/index.js` 的 `setWorkspaceGateWaitMinutes` | 七个非法输入全部 409 且盘上不变；合法值落盘后 `gateWaitMs` 读到 `25 * 60000` |
| 被拒请求仍写 `gate.wait.changed`，`detail.minutes` 记「仍然生效的那个值」而不是用户填的非法值 | `lib/routes.js` 的分支 | 被拒后读事件流水，`detail` 为 `{ minutes: 25, rejected: true }` |
| 错误分层：新增 `ActionError`（带 `status` 与 `code`），合法拒绝走它；`ReferenceError` / `TypeError` / `RangeError` / `SyntaxError` 改回 500 + `code: 'internal'` | `lib/routes.js` | 假 service 抛 `ReferenceError` 时回 500 且 `error` 含「内部错误」，不再冒充 409 |
| 客户端：被拒后输入框回到仍然生效的值，并在输入框上方写出「当前生效：N 分钟」 | `lib/client.js` 的 `saveWaitMinutes` / `effectiveWaitMinutes` | 客户端用例「门禁等待上限被拒后输入框回到生效值」 |
| 补「路由 → 动作分支 → service → 磁盘」整条链的回归 | `test/wait-setting.test.mjs`（新增五条） | 聚合器里 `wait=PASS` |
| 补静态检查：调用点的名字必须有出处 | `scripts/verify-references.mjs`（新增），接进 `check` 与聚合器 `references` 套件 | `references verified (32 files, 1538 calls).`；注入一处裸调用后按 `lib/routes.js:905` 报出并退出 1 |

**为什么之前查不出来**：`test/host.test.mjs` 的 G40 用例一直直接调 `service.setWorkspaceGateWaitMinutes`，从没走过 `/action` 那条分支——被测面比真实调用链短了一截，分支里写错什么都测不出来。这与 0.2.1 那次「假宿主不校验 schema」是同一条缝：测试替身替掉了真正会出错的那一段。

限制：本次核查基于当前磁盘源码与自建夹具；真实 GUI、真实网络故障与运行宿主未与本次提交同版验证。静态引用检查不覆盖属性访问（`service.foo()` 的方法在不在对象上属于运行时契约）、`eval` / `new Function` 拼出的代码、`with`、不带括号的裸引用（`typeof foo`）与跨文件 re-export 链；作用域遮蔽与 TDZ 也不判。它只回答「这个名字在本文件里有没有出处」。

改动范围：`lib/routes.js`、`lib/index.js`、`lib/client.js`、`package.json`、`scripts/run-tests.mjs`、`scripts/verify-references.mjs`（新增）、`test/wait-setting.test.mjs`（新增）、`test/host.test.mjs`、`test/client.test.mjs`、`test/test-runner.test.mjs`、`docs/development.md`、`CHANGELOG.md`。

验证：`node scripts/run-tests.mjs` 二十七套全 PASS；`npm run check` 退出 0（含 `references verified (32 files, 1538 calls).`、`check contracts verified (771 calls in 22 files).`）；客户端套件 282 项全部通过。

## 工具 schema 用了宿主不认的写法，注册抛错把路由一起带走（2026-11-30）

需求：用户报告「打开工作区的时候报错：宿主返回 HTTP 404」(m00001)，且此前已按上一轮建议完全重启过宿主，仍未恢复。

复核结论：安装缺失、`engines.dsh` 不兼容、bundle 清单、`cordis.patch.yml` 形态、客户端导出全部排除——`dsh --dump-config` 的组合树里 `- id: flowgate / name: dsh-flowgate` 位置正常，profile 目录下 `import('dsh-flowgate')` 也成功。真因在 `lib/index.js` 的 `flowgate_status` 输出 schema：`rollbacks.byTrigger` 与 `rollbacks.byReason` 的 `additionalProperties` 写成 `{ type: 'number' }`，宿主的 `assertSupportedJsonSchema` 只接受布尔，`Proxy.register` 抛 `JsonSchemaError`；异常发生在 `ctx.inject(['connection', 'tools'], …)` 的回调里，cordis 回滚整个 scoped fiber，同一次注入中已注册的 9 条路由全部撤销，HTTP 层兜底 404。客户端只在这份响应没有 `error` 字段时才显示「宿主返回 HTTP N」，所以看到的是裸 404；宿主对这一类失败一行 stderr 都不打。

方案与落地：

| 改动 | 落在哪 | 怎么验证 |
| :--- | :--- | :--- |
| 两处 `additionalProperties` 改成布尔 `true` | `lib/index.js` 的 `statusTool` 输出 schema | 装到 profile 后真实宿主里 9 条路由全部命中业务逻辑（`GET /api/flowgate/state` 返回 400 `sessionId 必填`，而不是 404） |
| 新增 schema 体检脚本，按宿主子集规则核对 11 个工具与 9 条路由 | `scripts/verify-tool-schema.mjs`，导出 `checkToolSchemas` | 正常代码退出 0 输出 `tool schemas verified (11 tools, 9 routes).`；把一处改回对象形式后退出 1 并点名具体路径 |
| 体检接进 check 链与聚合器 | `package.json` 的 `test:schema` 与 `check`、`scripts/run-tests.mjs` 的 `schema` 套件 | `npm run check` 与 `node scripts/run-tests.mjs` 都能看到它 |
| 契约套件复用同一份规则，另立不变量 G43 | `test/contract-baseline.test.mjs`、`docs/invariants.md` | 用例「G43：工具 schema 落在宿主接受的子集内」；不变量索引双向对账 28 个编号 |
| 契约基线随放宽更新 | `test/fixtures/contract-baseline.json` | `contract=PASS`，差异仅 `byTrigger` / `byReason` 的 `additionalProperties` |
| 排障表订正「404 查宿主插件加载日志」 | `docs/development.md` 排障一节 | 指向 `npm run test:schema`，不再指向不存在的日志 |

限制：宿主接受的子集是它的私有实现，随宿主版本可能再变，体检脚本抄的是 0.2.2-rc.5 的规则；它只能覆盖 `apply` 里静态注册的形状，运行期拼出来的 schema 覆盖不到；宿主对插件失败静默这件事本插件改不了，只能靠自查补位。

改动范围：`lib/index.js`、`scripts/verify-tool-schema.mjs`（新增）、`package.json`、`scripts/run-tests.mjs`、`test/contract-baseline.test.mjs`、`test/fixtures/contract-baseline.json`、`test/test-runner.test.mjs`、`docs/invariants.md`、`docs/development.md`、`CHANGELOG.md`。

验证：`node scripts/run-tests.mjs` 二十五套全 PASS；`npm run check` 退出 0（`tool schemas verified (11 tools, 9 routes).`、不变量索引 28 个编号双向对账通过）。

## 会话缓存与弹窗资源：登记了就要划掉（2026-11-29）

需求：用户就 G17「客户端资源只登记不释放」议题要求核对是否仍存在，并给出通俗易懂的修复方案，随后指示「动手吧」。

复核结论：报告两条里一条已修、一条成立且范围更大。弹窗滚动锁（情况一）在 0.1.47 上已经会复原——`Modal` 的清理函数同时摘掉 `keydown` 监听与恢复 `previousOverflow`，用例「Esc 关闭弹窗并释放背景滚动」也钉住了；与议题抬头的「2026-11-26 复核订正：撤销滚动锁泄漏」一致。但留下两个边角：滚动锁不是栈，两个弹窗叠开时先关「先打开的那个」会提前解锁；直接 `unmount` 的路径没有专门用例。会话缓存（情况二）成立，且不止 `entries`：`entries`、`states`、`listeners` 三张表在 0.1.47 上**一个 `delete` 都没有**，只有 `timers` 有四处清理；`quickStarts` 全文件无删除路径，`quickDrafts` 只在启动成功时删。增长来源也不止切会话——阶段提示与流程详情都按 `sessionId` 订阅，每个瞄过一眼的会话都留一份完整 `view`。

方案与落地：

| 改动 | 落在哪 | 怎么验证 |
| :--- | :--- | :--- |
| 时间闸：最后一个订阅者离开后冷藏 60 秒，期间切回来直接复活 | `lib/client.js` 的 `scheduleRetire` / `reviveSession`，退订闭包里调用 | 用例「离开后先冷藏，倒计时到点才真的划掉」「冷藏期没到就切回来，不闪「正在连接宿主端…」也不重拉一次」 |
| 总量闸：最多 12 个，按最久没被看淘汰（Map 先删再设保 LRU 顺序） | `publish` 与 `evictOverflow`，常量 `MAX_CACHED_SESSIONS` | 用例「缓存超过上限时，最久没被看的先走，最新的一定留着」 |
| 有活不删：`pulling` 或 `actions > 0` 时改到 5 秒后再看，不硬删 | `hasWorkInFlight` 与 `scheduleRetire` 的复查分支 | 用例「还有请求在飞时不回收，等它落地再判断」 |
| 淘汰与遗忘分开：`evictSession` 只丢视图，`forgetSession` 才清草稿与提交锁 | `lib/client.js` 两个函数，淘汰走前者、冷藏到点走后者 | 既有「快捷需求：关闭保留草稿和档位，切会话关闭并隔离草稿」等两条用例回归 |
| 只读诊断口 `cachedSessions()`，暴露到 `window.__DSH_FLOWGATE_DIAGNOSTICS__` | `lib/client.js` 的 `cachedSessions` 与诊断导出 | 三条 G17 用例都靠它断言缓存不再增长 |
| 滚动锁改成计数，`modalLocks` 到零才解锁 | `lib/client.js` 的 `Modal` | 用例「直接卸载弹窗也把滚动锁与 Esc 监听一起还回去」「两个弹窗叠着开，先关一个不会把另一个的滚动锁解开」 |

限制：冷藏期是 60 秒、上限是 12 个，都是拍的常数，不按内存或设备调整；多个浏览器标签页各自缓存，互不知情；`cachedSessions()` 是只读快照，不能用来主动清理；被淘汰的会话若重新进入，会重新拉一次状态，网络差时仍有可见的等待。

改动范围：`lib/client.js`（工作台产物，不在 `HOST_MODULES` 指纹范围内，改它不用盖章）、`test/client.test.mjs`（八条 G17 用例）。

验证：`test/client.test.mjs` 278 项全通过；全量 `node scripts/run-tests.mjs` 二十套 PASS；`npm run check` 全绿（模块指纹 11 个、语法 46 文件、布局 25 项、事件名自检 5 例 + 49 个 active 事件、事件表 52 个、写操作契约元验证 6 样例 + 15 处 act + 1 处 setBusy + 2 处破坏性调用、check 契约 774 处调用 17 文件、frozen 不变量 14 文件）。

## 写操作的结果只有一个出口（2026-11-29）

需求：用户就 G15「客户端写操作没走完流程」议题要求「全做」。三层：① 写操作必须看返回值，失败要说出原因；② 破坏性操作统一二次确认，且失败不收起确认态；③ 静态检查拦住「下次又手写一遍」的退路。

复核结论：三条情况里两条成立、一条部分成立。放弃流程（门禁卡）确实丢弃 `act` 的返回值，失败也照样关框；换档位、切门禁模式、设置面板升档三处同样丢弃，且所在组件连放错误的位置都没有；「成功后不判 `data.active`」已在 G10 修掉。报告点名的「历史/流程删除类入口」在代码里不存在（历史列表只读），实际需要确认的是四处退回 S1 的入口。另外发现两点报告没提的：门禁卡与快捷栏对「取消失败」给出相反行为；退回 S1 会重置 `flow.scope` 并清空 `flow.doc`，破坏力比报告估计的大。

方案与落地：

| 改动 | 落在哪 | 怎么验证 |
| :--- | :--- | :--- |
| `runAction(setBusy, report, fn)` 成为置位、复位、失败提示的唯一出口，返回值表示成败 | `lib/client.js` 的 `runAction`，15 处 `act` 调用点全部改写 | `test/client.test.mjs` 三条 G15 用例 |
| `runBusy` 降为薄包装，只留两处「自己接错」的场景 | `lib/client.js` 的 `runBusy`（启动面板、工作区规则保存） | 全量客户端套件；静态检查第 4 条规则 |
| 确认态组件化：`ConfirmButton` 的 `onConfirm` 返回 `true` 才收起 | `lib/client.js` 的 `ConfirmButton`，门禁卡与快捷栏的放弃块 | 用例「放弃流程失败时说出原因，且不收起确认态」 |
| 换档位、切门禁模式的失败在卡片内显示，不再「点了没反应」 | `PresetPicker`、`GateModeToggle` 各加 `error` 态与 `role="alert"` 渲染 | 两条对应用例断言提示出现且选中态不变 |
| 破坏性操作只剩两个入口：`requestCancel` 与 `requestBackToScope` | `lib/client.js` 两个公共函数，四处调用点改写 | 静态检查第 5 条规则（2 处破坏性调用） |
| 静态检查 `scripts/verify-busy.mjs` 扩到五条规则 + 6 条自检 | 既有文件重写，仍挂在 `npm run check` | `npm run check` 报「15 处 act 全部在 runAction / runBusy 内，1 处 setBusy(true) 只有 runAction 一个出口，2 处破坏性调用全部走两个入口」 |

限制：静态检查只认 `act`、`setBusy`、`cancel`、`gate('back','S1')` 这几个写法，新写的写操作若换个名字或换个入口函数名，扫描器看不见；确认态只存在本地组件里，浏览器刷新会丢；退回 S1 的破坏性无法撤销，文案只能尽量把后果说清。

改动范围：`lib/client.js`（工作台产物，不在 `HOST_MODULES` 指纹范围内，改它不用盖章）、`scripts/verify-busy.mjs`（重写）、`test/client.test.mjs`（三条 G15 用例 + 夹具新增 `actionHandler`）。

验证：`test/client.test.mjs` 270 项全通过；全量 `node scripts/run-tests.mjs` 二十套 PASS；`npm run check` 全绿（模块指纹 11 个、语法 46 文件、布局 25 项、事件名自检 5 例 + 49 个 active 事件、事件表 52 个、写操作契约元验证 6 样例 + 15 处 act + 1 处 setBusy + 2 处破坏性调用、check 契约 766 处调用 17 文件、frozen 不变量 14 文件）。
**复核订正（2026-11-29，用户核验后补修）**：上一轮的 G15 只修好一半。用户逐条核对后确认：情况一（放弃流程失败仍关框）已修、情况二（三处设置面板丢返回值）已修、静态检查从三条扩到五条也成立；但情况三只做了「放弃流程」，「退回 S1」四个入口仍是一键执行——`requestBackToScope` 整个函数体只有一行 `return gate('back', 'S1', backToScopeExtra(view))`，没有任何确认步骤，调用点直接接在 `onClick` 上。更糟的是测试把它钉住了：`test/client.test.mjs` 里「D4 点回 S1 发出 gate/back 且 to=S1」直接点一次就断言请求已发出，与放弃流程那条「要点两次才真的放弃」正好相反。CHANGELOG ④ 写的确认文案「已批准的 scope 和需求文档会清空，Agent 需要重新提交」在 `lib/client.js` 里也不存在，全仓只命中两处文档——文案写了，代码没做，静态检查也看不出来：第 5 条只查「`gate('back','S1')` 只能出现在 `requestBackToScope` 内」，于是「入口收敛」被当成了「二次确认已做」。

补修四条：

| 补修 | 落在哪 | 怎么验证 |
| :--- | :--- | :--- |
| 新增常量 `BACK_TO_SCOPE_QUESTION`，把后果写成一句话 | `lib/client.js` 紧跟 `SCOPE_RISK_STRIKE_MAX` 之前 | 用例断言界面出现「清空已批准的 scope 和需求文档」 |
| 四处调用点全部改成 `h(ConfirmButton, { onConfirm: () => requestBackToScope(view, gate) })`：S2 门禁卡、S3 门禁卡「更多操作」、快捷栏 S3、scope 面板「重做文档（回 S1）」 | `lib/client.js`，快捷栏两处用 `variant: 'hint'` | 用例「D4 点回 S1 只是二次确认，不会立刻退回」「D4 确认后发出 gate/back 且 to=S1」 |
| `requestBackToScope` 的注释写清「这里只管怎么发，不管要不要问」 | `lib/client.js` 入口函数上方 | 读代码时不会被当成已带确认 |
| 静态检查加第 6 条规则：入口调用必须落在 `h(ConfirmButton, { onConfirm: ... })` 的 `onConfirm` 范围内，带 7 条自检 | `scripts/verify-busy.mjs` 新增 `attributeRanges`、`ownerIsConfirmButton`、`GUARDED_ENTRY_CALLS` | `npm run check` 报「7 处入口调用全部挂在确认按钮上」 |

订正后的验证：`test/client.test.mjs` 280 项全通过（原 278 项 + 拆开的 D4 两步 + 新增「G15：退回 S1 失败时说出原因，且不收起确认态」）；全量 `node scripts/run-tests.mjs` 二十套 PASS；`npm run check` 全绿（写操作契约元验证 7 样例 + 15 处 act + 1 处 setBusy + 2 处破坏性调用 + 7 处入口调用，check 契约 776 处调用 17 文件）。

## 忙碌标记：一个出口、一个期限（2026-11-29）

需求：用户就 G16「按钮会永久停在处理中」议题要求「动手」。此前选定的方案是「`runBusy` 收口为主、静态检查打底」——先让忙碌标记只有一条合法的置位与复位路径，再用静态检查拦住「下次又手写一遍」的退路。

复核结论：报告描述的现象成立。工作台 15 处 `act` 调用各自手写 `setBusy(true)` / `try` / `finally { setBusy(false) }`，任何一处漏掉 `finally`，按钮就永久停在灰态；`postJson` 与 `resolveSession` 没有期限，宿主不回应时请求可以一直挂着。另外发现一处报告没提的隐患：`fetchWithTimeout` 的超时错误如果换成普通 `Error`，`prepareGenerated` 里靠 `err.name === 'AbortError'` 的分类会全部落进 `unavailable`，降级原因静默错判。

方案与落地：

| 改动 | 落在哪 | 怎么验证 |
| :--- | :--- | :--- |
| 忙碌标记只有 `runBusy(setBusy, fn)` 一个出口，置位、跑完、`finally` 必定复位 | `lib/client.js` 的 `runBusy`，15 处 `act` 调用点全部改写 | `test/client.test.mjs` 两条 G16 用例：换题不继承提交态、操作抛错后按钮复位 |
| 换题时的清零保留为「重置」，不塞进 `runBusy` | `lib/client.js` 两处换题 effect 的 `setBusy(false)` | 同上第一条用例（旧请求在飞时换题，新题按钮可用） |
| 宿主 API 加期限：`postJson` 15 秒、找会话 5 秒 | `lib/client.js` 的 `POST_TIMEOUT_MS` / `SESSION_RESOLVE_TIMEOUT_MS` / `withTimeout` | 用例「宿主 API 15 秒没有响应时收口，规则保存的按钮不会永久变灰」断言 abort 一次、提示「宿主端 15 秒没有响应」、按钮复位 |
| 超时错误保留 `name = 'AbortError'`，`fetchWithTimeout` 合并调用方 signal | `lib/client.js` | 既有「标题生成超时被中止后照常启动」用例仍断言降级原因是 `timeout` 而非 `unavailable` |
| `emit` 隔离订阅者、`act` 的 catch 再包一层 | `lib/client.js` | 全量客户端套件；`act` 契约「返回文案，绝不抛」 |
| 静态检查 `scripts/verify-busy.mjs` 三条规则 + 4 条自检 | 新增文件，接入 `npm run check` 与 `npm run test:busy` | `npm run check` 报「15 处 act 调用全部在 runBusy 内，1 处 setBusy(true) 只有 runBusy 一个出口」 |

限制：静态检查只认 `act` 与 `setBusy` 这两个名字，新写的异步操作若自己发明一个置位函数，扫描器看不见；退避与超时都是客户端单侧的期限，宿主端真卡死时用户仍需手动刷新；`runBusy` 不管并发，同一个按钮被连点时后一次会覆盖前一次的忙碌态，靠按钮 `disabled` 兜住。

改动范围：`lib/client.js`（工作台产物，不在 `HOST_MODULES` 指纹范围内，改它不用盖章）、新增 `scripts/verify-busy.mjs`、`package.json`（`test:busy` 与 `check` 链）、`test/client.test.mjs`（三条 G16 用例 + 夹具让 `ruleHandler` 拿到 `init`）。

验证：`test/client.test.mjs` 267 项全通过；全量 `node scripts/run-tests.mjs` 二十套 PASS；`npm run check` 全绿（模块指纹 11 个、语法 46 文件、布局 25 项、事件名自检 5 例 + 49 个 active 事件、事件表 52 个、忙碌标记元验证 4 样例 + 15 处 act + 1 处 setBusy、check 契约 763 处调用 17 文件、frozen 不变量 14 文件）。
## 状态同步：请求序号、超时、两个抽屉（2026-11-29）

需求：用户原文「状态同步没有序号也没有超时，失败提示会被紧接着的刷新冲掉……」，随后授权「修吧，开发和测试能并发改就并发改」。

复核结论：两条都成立，且报告点名的第三处与事实不符。`pull`（[lib/client.js](../lib/client.js)）成功后 `setEntry({ view, error: null })`、失败 `setEntry({ view: prev.view, error })`，一律无条件覆盖，没有任何序号判断；`act` 同样直接覆盖，`catch` 里先写错误再 `void pull(sessionId)`，于是刚设的错误会被这次拉取的成功结果冲掉。全文件唯一带超时的是需求整理（`PREPARE_TIMEOUT_MS` = 9000），状态同步沿用的是裸 `fetch`。报告称「永远停在正在连接宿主端…，重试按钮是灰的」——连接页（`view` 为空且 `error` 为空的分支）其实只渲染那一行文字，**没有重试按钮**，不是灰的，是没有。另外复核发现一处报告没提的：拉取失败写的 `error` 下一轮成功即被清空，网络抖动的提示只活 1.5 秒。

方案：一句话——让每个请求带号带表，让「连不上」与「操作失败」各住一个抽屉，让每次请求都有收口时间。

- **请求序号**：`pull` 与 `act` 共用自增的 `seqCounter`，`applyUpdate(sessionId, seq, patch)` 遇 `seq < appliedSeq` 直接返回 `false`。序号只挡迟到回包，**不用于暂停轮询**（初版曾在 `pull` 里按 `state.actions > 0` 直接跳过拉取，导致操作在飞时 Agent 换了问题界面看不到，被用例「换问题不继承上一条的提交态与回包」当场抓住）；`act` 在结果到手时领新号，不沿用发出时的号。
- **两个抽屉**：内部态拆 `connError` / `actionError`，`publish` 合成 `error = actionError ?? connError` 并同时暴露两者与 `retryCount` / `retryInMs`；拉取成功只清 `connError`。门禁禁用判据与布局诊断守卫都改为只认 `connError`。
- **超时**：`fetchWithTimeout(url, init, timeoutMs)` 用 `AbortController` + `after` 定时器，`POLL_TIMEOUT_MS` = 8000、`ACTION_TIMEOUT_MS` = 15000，`AbortError` 转成「宿主端 N 秒没有响应」。`after` / `cancel` 兼容层让代码在无定时器的 vm 沙箱里也不崩。
- **退避与重试**：`BACKOFF_MS` = `[POLL_MS, 3000, 6000, 12000, 30000]`，`backoffOf(retryCount)` 取第 N 档；`schedulePull` 无订阅者不排期、`retryInMs` 变化才发布；连接页新增可点的「立即重试」（`retryPull` 清退避 + 强制拉取）。请求在飞时点强制刷新记进 `forcePending`，当前请求结束立刻补拉，不再被 `pulling` 守卫吞掉。

| 验收项 | 状态 | 证据与限制 |
| --- | --- | --- |
| 连不上时说出原因、次数、倒计时，且能手动重试 | 通过 | 「G10：连不上宿主端时说出原因、重试次数与倒计时，并给一个真能点的立即重试」：`fetch` 对 `/state` 抛「连接被拒绝」，断言文案含「连不上宿主端：连接被拒绝」与「已自动重试 1 次，2 秒后再试。」；恢复后点「立即重试」，流程标题出现、按钮消失 |
| 迟到的旧快照不覆盖新状态 | 通过 | 「G10：迟到的旧快照不会盖掉刚操作完的新状态」：挂住一次 `/state` 并固定其响应为「旧标题」，`/action` 返回「新标题」；放行旧回包后界面仍是「新标题」 |
| 操作失败提示不被拉取冲掉 | 通过 | 「G10：操作失败的提示不会被紧接着的拉取成功冲掉」：`/action` 返回 503，`/state` 正常；错误横幅仍在，门禁按钮仍可见 |
| 超时与退避档位 | 通过 | 「G10：拉取 8 秒收口，重试间隔依次为 1.5 / 3 / 6 / 12 / 30 秒」：断言 `constants.pollTimeoutMs`、`actionTimeoutMs`、`backoffMs` |
| 在飞时的强制刷新不被吞 | 通过 | 「G10：请求在飞时点「立即重试」不会被吞掉，回包一到立刻补拉一次」：按 `sessionId` 限定拦截，点重试后请求数仍为 1，放行后变 2 |

限制：序号只解决「同一会话内的乱序」，不解决多标签页同时操作——两个标签页各发各的号，最终仍以宿主端状态为准。退避封顶 30 秒，不是指数无限增长；连不上时界面每 30 秒才试一次，属有意为之。`forcePending` 只保留「要不要补一次」这一位，连点多次也只补一次，因为补拉拿到的是最新快照，补两次没有额外信息。

改动范围：[lib/client.js](../lib/client.js)（数据层重写：`states` / `publish` / `nextSeq` / `applyUpdate` / `fetchWithTimeout` / `backoffOf` / `schedulePull` / `retryPull` / `forcePending`，连接页与门禁判据，`exports.constants`）、[test/client.test.mjs](../test/client.test.mjs)（G10 五条）、[docs/development.md](development.md)（新增「状态同步」节）、`CHANGELOG.md`、`docs/verification.md`。

## 落盘与审计的收尾：草稿箱、降级记账、按字素截断（2026-11-29）

需求：用户原文「G26 存储与审计的收尾细节：临时文件、静默失败的流水、切在半个字符上的截断……这个问题还存在吗？如果存在，不考虑兼容旧数据的情况，只考虑用户体验、架构设计的话，你建议的修复方案是什么，尽量通俗易懂」，随后授权「全做，开发和测试的时候能并发就并发」。

复核结论：报告四条里三条仍成立，一条已消解。成立的三条：`writeJsonAtomic`（[lib/index.js](../lib/index.js)）用 `file + '.tmp-' + process.pid + '-' + randomUUID().slice(0, 8)` 命名临时文件，`writeFileSync` 之后直接 `renameSync`，既没有 `try/finally` 也没有启动清扫，进程在改名之前崩掉就必然留下一个没人认领的 `.tmp-*`；`appendEvent` 写 `flows.jsonl` 的 `catch` 是空的（注释写着「日志失败不影响流程本身」），而 `flow.events.push` 在 `try` 之前，于是内存里有一条、磁盘上没有，事后翻流水看不到任何断口；`sanitizeTitle`（[lib/requirements.js](../lib/requirements.js)）用 `cleaned.slice(0, MAX_TITLE_CHARS)` 按 UTF-16 码元切，`'😀😀😀😀'.slice(0, 1)` 实测得到 `"\ud83d"`——半个代理对，落进日志就是替换符。已消解的一条：`.tmp-ui/` 是无关的 Chrome profile 噪声，且 `.gitignore` 里早有 `.tmp-*`，根目录的临时脚本不会入库。第四条（`RangeError('brief must not exceed 20000 characters')` 硬编码）成立，但真正的问题不是文案而是**同一个上限散在四处**：`MAX_INPUT_CHARS` 在 [lib/requirements.js](../lib/requirements.js) 里未导出、路由里另写了一个 `20000`、[lib/client.js](../lib/client.js) 里还有两处。

方案：一句话——让三处「沉默」各自变成可核对的状态，把「一个字符」的定义收回到一处。

- **草稿箱**：临时文件改落 `<目录>/tmp/`，名字 `<文件名>.<pid>-<uuid8>.draft`；`writeJsonAtomic` 用 `try/finally` 包住写与改名，正常路径下草稿立刻消失。崩溃留下的残骸由 `sweepDrafts(dir)` 在加载流程时清掉——只删 mtime 超过一小时的（`TMP_DRAFT_TTL_MS`），因为目录里可能有别的进程正在写的草稿。清理结果进 `draftSweeps`，由 `flowgate_status` 的 `staleDrafts` 与工作台横幅念出来。
- **审计降级记账**：`appendEvent` 的 `catch` 改调 `noteAuditFailure(flow, error)`，把 `{ count, lastAt, message }` 累加进 `flow.auditFailures`，只在第一次补一条 `audit.degraded` 事件（登记进 `EVENT_TABLE`），随快照落盘。不重试（磁盘满、权限错重试只会重演），也不把这次失败写进 `flows.jsonl`（那正是失败的动作，会自己套自己）。计数只增不减：恢复写盘后数字仍在，因为「这段时间的流水有断口」本身就是需要保留的事实。
- **按字素截断**：新增 [lib/text.js](../lib/text.js)，`graphemes` / `graphemeLength` / `clipGraphemes` 基于 `Intl.Segmenter(undefined, { granularity: 'grapheme' })`，环境不支持时退回 `Array.from`。实测家庭 emoji `👨‍👩‍👧‍👦` 是 11 个码元、7 个码点、1 个字素——`Array.from` 会切成 10 片，`slice` 会切在代理对中间，只有字素是「用户眼里的一格」。`sanitizeTitle`、`clampText`、`clampProof`、`deriveTitle` 全部改走它；`randomUUID().slice(0, 8)` 这类机器标识符不动。
- **上限单一来源**：新增 [lib/limits.js](../lib/limits.js) 导出 `MAX_INPUT_CHARS`（20000）与 `MAX_TITLE_CHARS`（24），报错文案由常量插值生成并带 `code` / `statusCode` / `limit` / `actual`。工作台不能 import 宿主模块，`lib/client.js` 里各留一份，由 `test/text.test.mjs` 读两份源码比对——这是唯一允许的重复，改一边忘另一边当场红。超限判定也按字素算。

| 验收项 | 状态 | 证据与限制 |
| --- | --- | --- |
| 正常写盘不留草稿 | 通过 | `test/host.test.mjs`「G26-1 快照写完后草稿箱是空的，快照目录里只剩 .json」：按 `withFileTypes` 过滤 `isFile()`，因为 `flows/tmp` 子目录本身也在 `flows` 下 |
| 崩溃残骸会被清掉，且只清够老的 | 通过 | 「G26-2 加载时清掉崩溃残留的草稿，只清足够老的，并且念出来」：`utimesSync` 造两小时前的 stale 与刚写的 fresh，重新加载后 stale 被删、fresh 保留，`status.staleDrafts.count === 1` 且摘要含「草稿箱：清理了 1 个」 |
| 写盘失败不再静默 | 通过 | 「G26-3 写盘失败不再静默：计数累加，首次只补一条 audit.degraded」：补丁 `appendFileSync` 抛 `EIO`，`events` 里 `audit.degraded` 只有一条且 `detail.count === 1`；「G26-4 恢复写盘后计数不归零，快照里带着这份记账」 |
| 断口能被念出来 | 通过 | 「G26-5 status 把断掉的审计流水念出来，而不是只留一个数字」：摘要匹配「审计流水：flows.jsonl 有 N 次写盘失败」与「事后不能只凭 jsonl 复现」 |
| 截断不切半个字符 | 通过 | `test/text.test.mjs` 七条：`'😀'` 重复三次是 3 字素 6 码元；家庭 emoji 1 字素；`👍🏽` 与 `e` 加组合符各 1；`clipGraphemes` 结果不匹配孤立代理对正则；非法 `limit`（`-1`、`1.5`）按不截断处理 |
| 上限只有一个来源 | 通过 | 同套「上限只有一个来源：提示词与界面常量都和 lib/limits.js 一致」：正则抓出 `lib/client.js` 的 `TITLE_MAX_CHARS` 与 `MAX_BRIEF_CHARS` 与 `lib/limits.js` 比对，并要求除常量定义行外客户端不出现 `20000` |

限制：`Intl.Segmenter` 在 Node 20 起默认可用，但退化路径（`Array.from`）只在没有 ICU 的环境才走，那条路径切不了组合 emoji——本仓的 `engines.node` 是 `>=20`，实际不会走到。`sweepDrafts` 只清 `tmp/` 下超过一小时的文件，正在被别的进程写的草稿靠时间窗保护，不是锁；两个进程同时写同一个状态文件仍由 `rename` 的原子性兜底，不是互斥。`auditFailures` 只记「写了但没写成」，不记「根本没走到写」——事件被守卫拒绝（未登记名）时抛错，不进这个计数。

改动范围：新增 [lib/limits.js](../lib/limits.js)、[lib/text.js](../lib/text.js)、[test/text.test.mjs](../test/text.test.mjs)；`lib/index.js`（草稿箱与清扫、`noteAuditFailure`、`clampText` / `clampProof`、路由上限、`flowgate_status` 的 `auditFailures` 与 `staleDrafts`、`repairFlow`、`viewOf`）、`lib/requirements.js`（`sanitizeTitle` 与 `prepareRequirement`）、`lib/client.js`（`deriveTitle`、两处超限提示、两条横幅）、`lib/runtime.js`（`HOST_MODULES` 九项 → 十一项）、`lib/events.js`（登记 `audit.degraded`）、`package.json`（`test:text`）、`scripts/run-tests.mjs`（`text` 套件）、`test/test-runner.test.mjs`（套件数 18 → 19）、`test/host.test.mjs`（G26 五条 + 修 `writeFileSync` 补丁的拦截条件）、[docs/development.md](development.md)（新增「落盘与审计的收尾」节）、`CHANGELOG.md`、`docs/verification.md`。
## 审计事件登记表：让每个事件名都有出处（2026-11-29）

需求：用户原文「G30 审计事件名与实现脱节：`shell.granted` 在代码里已无写入点……这个问题还存在吗？如果存在，不考虑兼容旧数据的情况，只考虑用户体验、架构设计的话，你建议的修复方案是什么，尽量通俗易懂」，随后授权「全部按你的来做，注意开发时间，回归测试和开发能用并发用并发」。

复核结论：问题仍在，而且孤儿事件不止一个。`lib/` 全仓零 `shell.granted` 写入点（只在 `CHANGELOG.md:391` 的历史说明里出现），但同类问题一共 3 个名字：`shell.granted`（历史 5 条）、`write.declared`（7 条，声明通道已删）、`scope.reopened`（1 条，已改名 `scope.command_supplemented`）。报告给的数字也漂了——说 9 条实为 5 条，说 `lib/index.js:1955-1960` 实为 2903。根因不是某个名字写错，而是**事件名没有登记处**：46 处 `appendEvent(...)` 里的名字都是散落的字符串字面量，删功能时写侧消失，读侧无从得知，也查不到 `detail` 里本该有哪些字段。

方案：一句话——把「事件名」从散落字符串变成**一处登记、三面派生**。

- **登记处**：[lib/events.js](../lib/events.js) 的 `EVENT_TABLE`，51 条（48 active + 3 retired）。每条四列：名字、什么时候写（一句人话）、`detail` 有哪些字段、状态。`detail` 是字段名数组，`?` 结尾为可选，`...名字` 表示展开的外部对象——静态读不出字段名就如实标注，不编造。顺序按一条流程里的出现顺序排，读起来像时间线。
- **写侧守卫**：`appendEvent` 入口先 `assertEventName(type)`。未登记的名字当场抛错，报错文案直接给出下一步（「先在 EVENT_TABLE 里加一条……否则 flows.jsonl 里会多出一种谁都查不到出处的事件」）；retired 的名字拒绝写入，并说明它是什么、为什么没了、要恢复就改回 active。46 处字面量同时改成 `EVENT.<键>` 常量（名字点换下划线机械生成），拼错即 `undefined`。
- **静态自检**：[scripts/verify-events.mjs](../scripts/verify-events.mjs) 正反两向——源码里出现的字面量必须在表里且是 active；表里每个 active 名字必须至少有一个写入点。挂进 `npm run check`。方向二是关键：删功能时忘了改表，check 当场红，而不是等到有人翻流水才发现少了一种事件。
- **文档生成**：[scripts/gen-events-doc.mjs](../scripts/gen-events-doc.mjs) 把表渲染进 [docs/development.md](development.md) 的标记块，`--check` 同样进 check。手工维护的清单必然漂移（G11 就是现成例子），所以这张表只允许由代码生成。
- **读取侧分三态**：[lib/index.js](../lib/index.js) 新增 `readEvents(cwd)`，底层 `readEventLog` 给每条记录补 `status` 与 `label`：`active` 正常；`retired` 标成「已下线（旧版本）：……」；表里没有的名字进 `unknown` 单独列出；坏行计入 `malformed` 而不是当成事件。

| 验收项 | 状态 | 证据与限制 |
| --- | --- | --- |
| 登记表本身站得住 | 通过 | `test/events.test.mjs`「登记表每条都有名字、时机、字段与状态，名字不重复」：名字格式、无重复、`when` 非空、`detail` 必须是数组（`rules.cleared` 确实没有字段，如实登记成空数组，不为凑字段编造） |
| 写侧从常量取名字 | 通过 | 「EVENT 常量与登记表一一对应」断言 `Object.values(EVENT)` 与 `activeEventNames()` 集合相等，且每个键就是名字点换下划线 |
| 守卫拦得住 | 通过 | 「assertEventName 放行现役事件，拒绝下线与未登记事件」：未登记报「没有登记」且文案指向 `EVENT_TABLE`，retired 报「已经下线」 |
| 读取侧三态 | 通过 | 「读取侧给每条记录标状态」：一条现役、一条 `shell.granted`、一条未登记名字混在一个文件里，断言 `status` 依次为 active / retired / unknown，`retired` 计数 1，`unknown` 为 `['mystery.event']`，坏行计入 `malformed` 且不进 `events` |
| 缺文件不炸 | 通过 | 「流水文件不存在时返回空摘要而不是抛错」 |
| 正反两向自检真的会红 | 通过 | 「静态自检抓得住字面量写入点」往 `lib/` 塞一条 `appendEvent(..., 'no.such.event', ...)` 后退出码 1；「抓得住空壳登记表」删掉唯一写入点文件后 48 个 active 全部报「找不到写入点」，退出码 1 |
| 仓库当前状态干净 | 通过 | `npm run check` 输出「事件名自检通过：48 个 active 事件全部有写入点，0 处字面量写入点已登记」「事件表与代码一致：51 个事件」 |

限制：`verify-events.mjs` 是文本扫描（去注释、切参数、认字面量），不是解析器——它能抓住「名字没登记」「active 名没人写」这两类，但抓不住「写入点写了，`detail` 字段与登记不符」。后者只能靠代码评审：登记表是给人看的契约，不是类型系统。`detail` 里 `...changes` 这类展开字段静态读不出，如实标注为展开，不假装列全。历史 13 条孤儿记录**没有改动**——文件名、格式、行都不动，只在读取侧标注；真要清理，应删这 13 条并补一条 `audit.migrated` 事件，而不是清空 `.dsh-flowgate`。

改动范围：新增 `lib/events.js`、`scripts/verify-events.mjs`、`scripts/gen-events-doc.mjs`、`test/events.test.mjs`；`lib/index.js`（`appendEvent` 守卫、46 处事件名改常量、新增 `readEvents`、导出 `readEventLog`）、`lib/runtime.js`（`HOST_MODULES` 增 `events.js`）、`package.json`（`test:events`、`docs:events`、check 链路增两步）、`scripts/run-tests.mjs`（`events` 套件）、`test/test-runner.test.mjs`（套件数 17 → 18）、[docs/development.md](development.md)（新增「事件登记表」节 + 生成块）、`CHANGELOG.md`、`docs/verification.md`。

## 退回单：谁发起的、为什么退、依据什么（2026-11-29）

需求：用户原文「G28 退回原因在流水里读不出来：说明不入账，命令被拒触发的退回还记成『用户操作』……这个问题还存在吗？如果存在，不考虑兼容旧数据的情况，只考虑用户体验、架构设计的话，你建议的修复方案是什么，尽量通俗易懂」，随后授权「那你改吧，如果可以的话，多开几个子进程或者智能体并发回归测试」。

复核结论：报告的三条里两条成立，一条按 2026-11-26 的订正收窄。成立的：[lib/index.js](../lib/index.js) 的 `rollbackTo(flow, stage, reason, note)` 收下了 `note` 却只塞进内存里的 `flow.remediation`，落盘的 `flow.rollback` 事件只有 `{ to, reason }`；`reason` 全集只有六种，而「命令被拒之后的人工退回」与「用户主动点退回」同值 `'user'`。收窄的：命令被拒本身已不再自动触发退回（只进 `scopeCycle.pendingCommands` 队列），但用户在 scope 面板点「重做文档（回 S1）」时仍然什么都没带——缺的是**拒绝原因与这次人工退回之间的关联**，不是「自动记成用户操作」。按 `reason` 做的任何统计（如「评审侧退回占比」）因此必然算错。

方案：一次退回要回答四个问题，各占一个字段，谁也不顶替谁——`trigger`（谁发起的：`user` / `review` / `test` / `upgrade` / `command-denied`）、`reason`（为什么退，六种）、`evidence`（依据：被拒命令原文、卡住的发现、没过的验收项）、`note`（一句话说明）。`trigger` 与 `reason` 正交：前者说「这条路是谁走的」，后者说「为什么走」。

- **纯函数模块**：[lib/rollback.js](../lib/rollback.js) 只做校验、截断、记账，不碰磁盘。`makeOrder(input)` 在入口抛错而不是记一条读不懂的单；`note` 截 200 字，`evidence` 去重后最多 8 条各 200 字。
- **发起方由界面声明**：门禁决策 payload 新增 `trigger` / `reason` / `evidence`，`lib/client.js` 里工作台与快捷面板各 4 处退回按钮全部显式声明（工作台 `GatePanel` 的 `gate` 原先只声明两个形参，`extra` 被静默丢弃，这 4 处声明其实从未发出——已改为 `gate(decision, to, extra)` 并把 `extra` 并入 payload）；scope 面板「重做文档（回 S1）」在有待补命令时带 `command-denied` 与被拒命令原文。未声明 `trigger` 的老客户端由 `fallbackTrigger(stage, to)` 兜底——兜底只按阶段差推，分不清「用户主动」与「补命令」，所以新代码一律显式声明；**声明了但取值不合法**在入口抛错，不静默回落。
- **流水与界面同源**：`flow.rollback` 事件的 `detail` 变成 `{ from, requestedTo, to, trigger, reason, note, evidence, redirected }`，与界面看到的是同一份，不存在「界面有、流水没有」。
- **累计账加维度与明细**：`flow.rollbacks` 从 `{ total, byReason, skipped, last }` 变成 `{ total, byTrigger, byReason, skipped, last, log }`；`log` 留最近 20 张单，每张带编号 `RB-N` 与 `from` / `requestedTo` / `redirected`，编号与流水一一对应，界面与复盘可直接引用。摘要一行改按「谁发起」分档（「本流程已退回 3 次（测试退回 2 · 评审退回 1）」）。
- **界面念人话**：退回说明念最近一张单的「编号 · 谁 · 为什么 · 说明 · 依据」；「退回说明」卡不再限定 S2（退回 S1 时也看得到），`reason` 原始码换成中文。

| 验收项 | 状态 | 证据与限制 |
| --- | --- | --- |
| 说明进流水 | 通过 | `test/host.test.mjs`「G28-1 退回说明进流水，不再只活在内存里」：退回带 `note: '范围要重写'` 后，`flows.jsonl` 里那条 `flow.rollback` 的 `detail.note` 就是这句，且 `from` / `requestedTo` / `to` / `redirected` 齐全 |
| 补命令退回不冒充用户 | 通过 | 「G28-3 命令被拒触发的退回单独记成补命令，不再冒充用户操作」与「G28-4 两种退回各记各的账」：`byTrigger` 为 `{ user: 1, 'command-denied': 1 }`，`byReason` 里 `scope-commands-missing` 单独计 1 |
| 编号与累计账 | 通过 | 「G28-2」断言 `last.id === 'RB-1'`；`test/rollback.test.mjs` 的「记一笔：账本只留最近 20 张」断言编号连续、旧单被挤出而计数不清零 |
| 摘要念谁在退 | 通过 | 「G28-5 状态摘要念的是谁在退」断言 `flowgate_status` 的 summary 含「本流程已退回 2 次」「补命令退回 1」「用户退回 1」 |
| 退回单边界 | 通过 | `test/rollback.test.mjs` 13 条：缺 `trigger` 与非法 `reason` 直接抛错、`reason=user` 不得被别的发起方借用、`note` 截断与 `evidence` 去重去空、`fallbackTrigger` 三档、`summaryLine` 分档、`repairRollbacks` 坏快照按空账处理 |

限制：`trigger` 由发起方声明，服务端只校验取值是否在封闭枚举内、不再反推——声明错了它不会自己纠正，所以 `makeOrder` 额外拦一条自相矛盾：`reason=user` 只属于 `trigger=user`。`evidence` 目前由界面侧从已有上下文里取（被拒命令、阻塞发现、未覆盖验收项），服务端在调用方没给时用 `rollbackEvidence(flow, trigger)` 兜底，两者都取不到时留空数组，不编造依据。

## 命令身份收口：一处归一，三处共用（2026-11-29）

需求：用户原文「G25『无害输出后缀』在三处用了三种口径，这个问题还存在吗？如果存在，不考虑兼容旧数据的情况，只考虑用户体验、架构设计的话，你建议的修复方案是什么，尽量通俗易懂」，随后授权「按你说的方案修复，多开几个子进程或者智能体并发回归测试」。

复核结论：报告原文的前两处（录入存原文、执行先剥壳）在当前版本成立；第三处「子代理用未剥壳原文判逃逸」已不成立——子代理通道的 `childDenial` 走 `scopeCommandMatches` → `chainCoveredBy`，与执行侧同源。真正的残留是第四处：[lib/acceptance.js](../lib/acceptance.js) 的 `scopeReadiness` 用 `commandList.includes(command)` 做严格字符串相等，而 `commandList` 保留清单原文（含无害收尾与 `[目录]` 后缀），于是执行侧放行的命令在 S1 体检里报 `ac-command-not-authorized` 与 `supplemented-command-dropped`，scope 卡在 S1 批不下来。

| 场景 | 执行侧（修复前） | S1 体检（修复前） | 修复后两侧 |
| :--- | :--- | :--- | :--- |
| 清单 `npm test 2>&1 \| tail -20`，AC 写 `npm test` | 放行 | `ac-command-not-authorized` | 都放行 |
| 清单 `npm test`，AC 写 `npm test 2>&1` | 放行 | `ac-command-not-authorized` | 都放行 |
| 清单 `npm  test`（双空格），AC 写 `npm test` | 放行 | `ac-command-not-authorized` | 都放行 |
| 清单 `npm run build [packages/web]`，AC 照抄带后缀形态 | 放行 | `ac-command-not-authorized` | 都放行 |
| 清单 `npm test` + `npm run lint`，AC 写整链 | 放行 | `ac-command-not-authorized` | 都放行 |
| 清单 `node --check *`，AC 写 `node --check lib/index.js` | 放行 | `ac-command-not-authorized` + `over-broad-command` | 越权项消失，超宽提示保留 |
| 清单 `npm test`，AC 写 `npm test --watch` | 拒绝 | 报阻塞 | 都拒绝（不变） |

方案四步：

- **唯一出口**：`lib/shellchain.js` 新增 `normalizeCommand(command)`（空白归一 → `stripHarmlessSuffixes` → 再归一 → `commandIdentity`）与 `commandCoveredBy(commands, command)`。清单条目先 `scopeEntryCommand` 剥目录后缀再归一，交给 `chainCoveredBy`；待判定命令先按原文判，再按剥掉目录后缀的形态判一次。
- **录入即归一**：`lib/index.js` 清单录入循环先 `normalizeCommand`，为空（只写了收尾）当场报错，否则按 `scopeCommandEntry(canonical, parsed.dir)` 入库。清单从此只有一种写法。
- **体检换成覆盖判定**：`lib/acceptance.js` 的 `commandAuthorized` 改为 `commandCoveredBy`；`scopeReadiness` 的 `commandList.includes(command)`、删条核对、补录作证核对全部改走同一判定，`attested` 由 Set 改数组。
- **补录侧与队列侧收口**：`supplementScopeCommands` 的补录映射先 `normalizeCommand` 再 `scopeCommandEntry`，去重从 `commands.includes` 换成 `commandCoveredBy`；申请单条目存归一写法；`reconcileScopeQueues` 的出队判定、`resolveChosenCommands` 的选择匹配、`scopeRequests` 的 `attestedBy` 核对全部改走同一判定。清单入库早已归一，但补录进来的仍是 Agent 拼出来的原文，队列因此清不掉、门禁反复追问。
- **来源标注与「不补」文案归一**：`command_sources` 的匹配从 `commands.includes(command)` 改为 `commandCoveredBy`，命中后存那条清单条目（界面按同一条串比对）；用户点「不补」时带出的 `declinedCommands` 先 `normalizeCommand`，唤醒载荷与 `scope.command_gap_decided` 事件不再出现输出收尾。
- **文案统一**：新增 `describeScopeCommand`，把 `npm run build [packages/web]` 说成 `npm run build（在 packages/web 目录执行）`。`directionPrompt`（测试子代理提示词）、`reopenedMessage`（补录后退回 S1 的说明）、`wakeNotesText`（等待期间补了/不补的通知）三处不再把带方括号的清单原文直接拼进去，并明确 AC 的 `verification.commands` 写命令本体、输出收尾不必照抄。旧文案教 Agent「照抄含目录后缀的原文」，Agent 连方括号一起执行，就成了一条对不上的新命令。

| 验收项 | 状态 | 证据与限制 |
| --- | --- | --- |
| 归一与覆盖判定的正反向 | 通过 | [test/command-identity.test.mjs](../test/command-identity.test.mjs) 24 条：`normalizeCommand` 三种形态、`commandCoveredBy` 十种正反向（含清单比命令更宽、只覆盖一段、空清单）、`describeScopeCommand` 的四种形态、来源标注的覆盖匹配、剥壳只剥段尾不剥中间真管道 |
| S1 体检不再误报 | 通过 | 同文件五组体检用例断言 `blockers` 为空；清单外命令与更宽的 AC 仍报 `ac-command-not-authorized` |
| 补录核对同源 | 通过 | 「补进清单的命令换了写法不算被删」与「没人作证的补录命令仍然报出来」两条 |
| 新套件进入默认链路 | 通过 | `package.json` 增 `test:identity`；`scripts/run-tests.mjs` 增 `identity` 套件（`conditional`，夹具无 `test/` 时不接入）；`test/test-runner.test.mjs` 的套件数断言 15 → 16 |
| 全量回归 | 通过 | `node scripts/run-tests.mjs` 十七套 PASS：revisions / provenance / acceptance / identity / ledger / runtime / host / gatemode / subagents / integration / client / install / layout / checks / spawn / publish / runner |
| 版本戳 | 通过 | `node scripts/stamp-revisions.mjs --check` 输出 `Module revisions verified (8 modules).` |

限制：以上均为本机自动化验证，未在真实 DSH 宿主里重启后实机点一遍；`test/command-identity.test.mjs` 只覆盖 `lib/shellchain.js` 与 `lib/acceptance.js` 的纯函数层，工具层的放行路径由 `test/host.test.mjs` 与 `test/integration.test.mjs` 覆盖。

## 受限沙箱下的测试链路自证（2026-11-27）

需求：用户原文「这个问题还存在吗？」（承接 G13：五处 `check()` 传空函数），随后授权「做元验证吧」并贴来外部建议「DSH 沙箱拦的是管道 stdio 派生进程，试试文件描述符」。本条同时记录元验证落地与 EPERM 移植两件事。

**元验证（G13 的防线）**：新增 [scripts/verify-checks.mjs](../scripts/verify-checks.mjs)，对 `test/*.test.mjs` 做手写词法扫描——`codeMask` 逐字区分代码态与注释 / 字符串 / 模板 / 正则，`findCalls` 找裸 `check(` 并按括号配平取回调，`classify` 判空回调、只有 `assert.ok(true)`、自己等于自己三类退化。扫描器自带 18 例 `SELF_TESTS`，走与真实扫描相同的 `scanSource`，默认先自检再扫描。`test/host.test.mjs` 五处 `assert.ok(true)` 占位一并换成 `await checkAsync(名称, async () => {...})` 的真断言。

**EPERM 移植**：实证结论是沙箱拦管道不拦 spawn——`stdio: 'pipe'` 报 `EPERM`，`stdio: ['ignore', fd, fd]` 正常退出并写满输出。新增 `scripts/capture-child.mjs`（`captureSync` / `capture`），把 `test/host.test.mjs`、`test/test-runner.test.mjs`、`scripts/run-tests.mjs`、`scripts/publish.mjs`、`scripts/check-syntax.mjs` 的子进程捕获全部改走文件描述符；`lib/index.js` 的 `gitSummaryText` 也从 `promisify(execFile)` 换成同款 `captureCommand`（宿主没有 shell 服务时的兜底采集）。

| 验收项 | 状态 | 证据与限制 |
| --- | --- | --- |
| check 契约扫描能拦住退化 | 通过 | `node scripts/verify-checks.mjs` 输出 `check 契约自检通过：18 个用例` 与 `check contracts verified (668 calls in 11 files).`；临时夹具里放空回调 / `assert.ok(true)` / `assert.equal(1,1)` 三条，脚本逐条报出并退出 1 |
| 占位断言换成真断言且项数不减 | 通过 | `node test/host.test.mjs` 414 项；把其中一处期望值临时改成错的，输出 `FAIL G07 异常元数据…` 且退出 1，证明用例名真的绑上了失败 |
| 沙箱里一条命令跑全量 | 通过 | `node scripts/run-tests.mjs` 从「十四套全 NOT_RUN、EXIT=1」变成 `revisions=PASS … runner=PASS`、`EXIT=0`、91 秒 |
| 兜底采集在沙箱里能跑通 | 通过 | `test/host.test.mjs` 从 414 项变成 417 项，多出的三条正是原先被跳过 / 失败的「没有 shell 服务时改用 child_process 采集变更摘要」 |
| `npm pack` 在沙箱里能跑 | 通过 | `test/publish.test.mjs` 26/26；根因是 npm 要往默认 cache 写日志被判不可写，夹具改为临时 `npm_config_cache`（`loglevel=silent` 实测无效） |

限制：此前各节记的「`npm run test:host` 在本机跑不完（`execFileSync` 抛 `spawnSync ... EPERM`）」与「`npm test` 全 `NOT_RUN`」都是当时快照，现状见上表。

`test/subagents.test.mjs` 只能直跑——顶层 `await test(...)` 与 `--experimental-test-isolation=none` 在 Node 26.13.1 下会挂死（三行最小复现，超时退出 124），聚合器里它的完成标记因此是直跑的 `ℹ tests N`。以上全部在本机会话实测，没有在别的机器或 CI 上复现过。

## 审计流水补权限模式、退出码与提权事件（2026-11-26）

需求：用户原文「审计流水不记录权限提升与退出码」。三件事——`auditShell` 的 `detail` 补宿主当前沙箱模式 `mode`（取不到写 `'unknown'`，不省略）；执行结果补一条独立事件带 `exitCode`；提权申请与批准各写一条独立事件，与 `shell.allowed` 分开。执行目录已在上一轮补上，本次不重复。

方案：

- **模式一路穿到底**：`auditShell` 加第 6 参 `mode = 'unknown'`；`scopeDenial` → `shellDenial` / `runCodeDenial` 各加同名形参并在 6 处 `auditShell` 调用上追加实参；`childDenial` 补 `sandboxModeOf(exec)`。取值只有一个来源 `sandboxModeOf(exec)`（`exec.agent.ctx.get('sandboxPolicy').resolve({ session })`），不在 `SANDBOX_MODES` 内或抛错一律 `'unknown'`——写 `null` 或省略会让「没有权限信息」与「老版本事件」不可区分。
- **结果事件独立**：新增 `tools/result` 监听写 `shell.result`，只对 `SHELL_TOOLS` 生效，`detail` 带 `command` / `truncated` / `exitCode`（非整数 `null`）/ `signal` / `timedOut` / `background` / `mode`，`sandboxDenied` 与 `failed` 只在成立时出现。被 pre-execute 拒绝的调用不产生结果事件，判定事件已经写过一次，不重复记账。
- **提权拆两条**：`sandbox_permissions` 合法时 pre-execute 先写 `sandbox.escalated`（`tool` / `command?` / `from` / `to` / `justification`），`tools/result` 再按「实际生效模式是否等于目标」写 `sandbox.approved` 或 `sandbox.denied`。宿主没有独立提权事件，只能这样两边比对。
- **判定与提权不互斥**：提权申请照旧走一次 `scopeDenial`，因此同一窗口内既有 `sandbox.escalated` 也有 `shell.allowed`。这是有意的——两条事件可以分别过滤，合成一条则丢失「判定本身也发生过」。

改动范围：`lib/index.js`、`test/integration.test.mjs`、`CHANGELOG.md`、`docs/development.md`、`docs/verification.md`、`package.json`。

| 验收项 | 状态 | 证据与限制 |
| :--- | :--- | :--- |
| AC-1 判定事件的 `detail.mode` 是合法模式或 `'unknown'` | 通过 | `test/integration.test.mjs`「审计流水记录权限模式、退出码与提权申请」断言放行事件 `detail.mode === 'unknown'`（夹具宿主未提供 `sandboxPolicy`，取不到就必须是这个字面量，而不是缺键） |
| AC-2 执行结果独立成 `shell.result` 并带 `exitCode` | 通过 | 同一条用例注入 `exitCode: 3` 的结果，断言事件类型与数值；后台任务那条断言 `exitCode === null` 且 `background === true` |
| AC-3 提权申请写 `sandbox.escalated`，与 `shell.allowed` 分开 | 通过 | 同一条用例断言 `tool` / `command` / `from` / `to` / `justification` 五个字段，并断言同一窗口内判定侧仍有一条 `shell.allowed` |
| AC-4 提权结论分别落成 `sandbox.approved` / `sandbox.denied` | 通过 | `effective` 等于目标时 approved、仍是 `workspace-write` 时 denied 且 `detail.reason` 为「提权未生效」 |
| AC-5 既有审计断言未被放宽 | 通过 | `test/subagents.test.mjs` 的 `deepEqual` 只映射 `[type, detail.dir, detail.cwd]`，新增字段不影响；`npm test` 十三套全 PASS |

限制：

- 提权结论只能推断。宿主没有暴露独立的提权 / 审批事件，`sandbox.approved` 的判据是「结果里 `value.sandbox.mode` 等于请求的目标」；结果不携带 `sandbox` 字段时退化为「没有报错就算批准」，这一点在 `auditEscalationOutcome` 的注释里写明，属于推断而非事实记录。
- 只有 `isError === false` 的结果才取 `value`，失败结果没有 `exitCode` 可记，`shell.result` 在这种情况下仍会写一条 `failed: true` 的事件，但不伪造退出码。
- 真实宿主里的模式切换没有在本次验证中实跑（夹具宿主不提供 `sandboxPolicy`），`mode` 的三个合法取值只在单元层面被断言。
## 运行版本可观测：status 念出版本与两侧指纹（2026-11-25）

需求：用户原文「G38 运行版本不可观测：`flowgate_status` 不返回任何版本字段，验的是新版还是旧版无从确认」。插件早已算好两套指纹——宿主实际加载的模块指纹（`moduleRevisions()` 把七个模块的 `name:revision` 拼起来再 sha256）与页面实际执行的客户端指纹（`client.js` 的 factory 标记）——但只在布局证据回执这一条链路上读它。Agent 最常调用的 `flowgate_status` 返回的八个字段里一个版本信息都没有，于是在「改完必须重启才能验证」的循环里，Agent 只能相信「已经重启过了」。

方案（十二轮问答定稿，含用户明确点名的三处取舍）：

- **两侧判据拆开**：`lib/runtime.js` 拆出 `hostState(revisions)` 与 `clientState(reported, expected, now)`，各自只按自己的证据判定，再由 `describeRuntime(state)` 拼文案。原来的 `runtimeState()` 保留并继续返回合并态 `status`：`lib/index.js` 的 `runtimeOf`、`lib/client.js` 的视觉采集前置核对、`lib/acceptance.js` 的 `visualResult` 三处还在读它。
- **`expectedClientRevision` 从宿主层移出**：原判定把「页面期望指纹」混进宿主层，`client.js` 一行 factory 标记损坏就会让宿主层报 `unverified`，把 Agent 引向查模块加载和重启——这条直接决定 G38 是否有效。拆开后它只影响 `clientStatus`。
- **宿主三态**：`verified`（`hostRevision` 与 `diskHostRevision` 相等且 `stale` 为空）；`mismatch`（不等，或有模块未重新盖章）；`unverified`（读不到完整指纹或模块未登记）。
- **页面四态**：`verified` / `mismatch` / `absent`（没有上报，含上报已过期）/ `unverified`（期望指纹读不到，或上报被拒）。`absent` 与 `unverified` 的两种来源各有独立文案，不合并成一句。
- **非法上报记 `rejected` 而不是删除**：`/state` 路由原来对不合法上报直接 `runtimeClients.delete(sessionId)`，于是「上报了垃圾」与「根本没参与」在 status 输出里同值。改为写入 `{ rejected: true, reason, clientRevision, reportedAt }`，且不保留旧的可信记录，否则旧页面能借同会话新页面的已核对状态。`clientRevision` 截到 64 字符；`pageId` 不记（这张表的 `pageId` 只在可信上报分支被 `view()` 读且要求 `verified`，rejected 记录读不到，非法原因已写在 `reasons` 里）。
- **过期归页面层，且排在所有记录形态之前**：`runtimeOf` 先判宿主层再判页面层，过期只在页面层落成 `absent`，不再让 `unverified` 变成三来源混合态。`clientState()` 内部的 TTL 判定也提到了 `rejected` 与 `reported` 两支之前——排在后面时，页面关掉后旧记录会把 `clientStatus` 永久钉在 `unverified`，Agent 会去查一个没在跑的页面。过期时原记录的原因降为结构化字段 `rejectedReason` / `reportedWithoutRevision` 保留，由 `describeRuntime` 的 `expiredNote()` 补在文案末尾。`clientState` 返回的 `expired` 也是结构化标记，`describeRuntime` 不再用 `reason.includes('过期')` 做字符串匹配；`reason` 里也不再拼「；另：上报被拒（…）」，一半结构化一半拼串同样算断。
- **TTL 只在一处判定**：`clientState()` 判过期，`runtimeOf()` 不再用 `Date.now() - page.reportedAt <= CLIENT_REPORT_TTL` 判第二遍。两处各比一次时阈值一旦漂移，页面层与合并层会对「过期」给出不同结论，而 G38 的价值就在这两层可互相核对。合并层因此只看 `client.status`；`verified` 却缺 pageId / 视口时按「页面实例不全」念，不借用「已核对」的文案。
- **版本字段只有一处产出**：新增 `runtimeFields(version, host, client)`，`status` 的两个分支、`summary` 首行、`view()` 的 `runtime` 全部从它取；`STATUS_RUNTIME_KEYS` 定名单、`pickRuntime` 按名单挑字段。`describeRuntime` 只认对外名 `moduleRevision` / `diskModuleRevision`，删掉 `diskModuleRevision ?? diskHostRevision` 兜底；`hostRevision` / `diskHostRevision` 降为内部别名，仅供 scope 外的布局证据链路。加第八个版本字段仍要动三处：`runtimeFields` 的返回值、`STATUS_RUNTIME_KEYS`、以及 `output.schema` 的 `properties` 与 `required`（`properties` 手写，漏了就被 `additionalProperties: false` 拒掉）；`test/host.test.mjs` 另有独立断言证明十二个内部字段既不进 `properties` 也不进返回值，`pickRuntime` 的剔除名单不是自证。
- **status 增七个字段**：`version`（`package.json` 的 `version`，本次提到 0.1.5）、`moduleRevision`、`diskModuleRevision`、`runtimeStatus`、`clientRevision`、`clientStatus`、`staleModules`。全部写进 `required`，`additionalProperties` 仍为 false；无流程分支也一并带齐（`clientStatus` 为 `absent`，`runtimeStatus` 取宿主层实测）。
- **summary 首行就是版本**：`describeRuntime` 的结果插在 `lines[0]`，位于流程标题之前。宿主 `mismatch` 时第二行逐个念出未重新盖章的模块名，并明写「加载的是旧模块，验证结论不可用」；宿主 `unverified` 时明写「无法核对」。

改动范围：`lib/runtime.js`、`lib/index.js`、`package.json`、`test/runtime.test.mjs`、`test/host.test.mjs`、`test/integration.test.mjs`、`docs/verification.md`、`docs/development.md`。

| 验收项 | 状态 | 证据与限制 |
| :--- | :--- | :--- |
| AC-1 status 在两个分支都返回七个版本字段，schema 与返回值同步 | 通过 | `test/host.test.mjs`「G38 无流程时 status 也带齐七个版本字段」断言无流程分支七个字段的类型；同文件新增「G38 status 的 output.schema 把七个版本字段都列为 required」逐键核对 `required` 与 `properties`，并断言 `properties` 的键集合与无流程分支返回值完全一致（`additionalProperties` 为 false，多一个少一个都会当场露出来） |
| AC-2 宿主层不受页面层拖累 | 通过 | `test/runtime.test.mjs`「宿主层只按模块指纹判定，页面侧问题不拖累它」：七个模块全通过、期望指纹为空时，宿主层仍是 `verified`，只有页面层降级为 `unverified` |
| AC-3 页面层四态可区分 | 通过 | `test/runtime.test.mjs`「页面层四态可区分：已核对、不一致、未参与、读不懂」：五种输入依次得到 `verified` / `mismatch` / `absent` / `unverified`（期望读不到）/ `unverified`（带 `rejected` 标记），且后两种 `reason` 文本不同；同文件「被拒或没指纹的旧上报同样会过期，过期后一律 absent」断言 `rejected` 与 `reported` 两条旧记录在 30 秒后都落成 `absent`、`expired` 为 `true`，并断言原因走结构化字段（`rejectedReason` 为「指纹不是 64 位十六进制」、`reportedWithoutRevision` 为 `true`），`describeRuntime` 据此补出「上次记录被拒（…）」，未过期时仍区分 |
| AC-4 非法上报记 `rejected` 且清掉旧可信记录 | 通过 | `test/integration.test.mjs`「非法指纹记 rejected 并清掉旧可信记录，只有完全不带上报才算没参与」：`invalid` 上报后 `clientStatus` 为 `unverified`、`runtimeStatus` 仍为 `verified`、`clientReason` 匹配「上报被拒」；同一会话不带上报再查为 `absent` |
| AC-5 过期归 `absent` 且只判一次 | 通过 | `test/runtime.test.mjs`「上报过期归 absent 且文案写明过期，宿主层判定不受影响」：合法上报在 `1000 + CLIENT_REPORT_TTL` 仍 `verified`、`+1` 变 `absent` 且 `reason` 含「过期」，`hostState` 仍 `verified`；`rejected` / `reported` 两条旧记录同样过期归 `absent`。TTL 只在 `clientState()` 里比一次，`runtimeOf()` 不再比第二遍（`lib/index.js` 已不引用 `CLIENT_REPORT_TTL`） |
| AC-6 summary 首行是运行版本 | 通过 | `test/host.test.mjs`「G38 有流程时 status 首行是运行版本」断言 `summary.split('\n')[0]` 以 `运行版本：` 开头、含 `host xxxxxxxx（与磁盘一致）`；mismatch 与 unverified 两支文案由 `test/runtime.test.mjs` 的文案夹具覆盖，含逐个念出未盖章模块名 |
| AC-7 文案函数可用纯对象断言 | 通过 | `describeRuntime` 只做字符串拼接，`test/runtime.test.mjs` 不启动页面、不加载真实模块，直接传普通对象断言首行 |
| AC-8 version 等于 package.json 且已提升到 0.1.5 | 通过 | `test/runtime.test.mjs`「插件版本号来自 package.json」读盘比对；`test/host.test.mjs` 两个分支都断言 `version` 匹配 `^\d+\.\d+\.\d+$` |
| AC-9 全量测试与盖章校验 | 见限制 | 盖章校验 `--check` 报七个模块通过；全量测试的实测结果与本机两处既有失败见下方限制 |

## 命令判定绑定换行与执行目录（2026-11-24）

需求：用户原文「G02 命令判定看到的不是完整命令：漏了换行，也不看它在哪个目录下跑」。两处缺陷：`SHELL_ESCAPE_HINTS` 的字符类里没有 `\r\n`，而 shell 确实把换行当命令分隔符——审批器可能只认可第一行，执行器却会读取全部输入；`shellDenial` 只取 `args.command`，`scopeCommandMatches` 只比 `head.name` 与 `rest`，没有 cwd 维度，`working_directory` 又在 `PASSIVE_TOOLS` 里任何阶段都能 cd。合起来：批准过的命令与实际执行的命令之间没有绑定关系，而撤销授权、事后追责都依赖这个绑定。

方案（十轮问答定稿）：

- **换行在入口单独判**：`SHELL_ESCAPE_HINTS` 字符类补 `\r\n`；`shellDenial` 对命令原文先应用 `SHELL_MULTILINE`，随后才去除首尾空白，命中即拒并写 `multiline` 审计事件，理由文案点名换行而不混进「重定向 / 管道」；子代理通道 `readonlyDenial` 用同一条断言；清单录入 `normalizePendingScope` 对含换行的条目单独报错，不让人以为去掉管道就能过。
- **清单条目带执行目录**：后缀写法 `[相对目录]`（`npm run build [packages/web]`）。`parseScopeCommand` 拆分，`normalizeScopeDir` 收口（绝对路径、盘符、`..` 一律无效），`scopeCommandEntry` 拼回。没有后缀的条目只认流程根，带后缀的按 `commandDirKey` 精确匹配那一个目录；子目录要另写一条，不做前缀覆盖。
- **cwd 一路传到底**：`scopeDenial` → `shellDenial` → `scopeCommandMatches` 都带 cwd；判定用的目录还要读 shell 工具自己的参数——`shellWorkdir(args)` 取 `workdir` / `cwd` 里第一个非空值（`dir` 刻意不认：它在不同工具里不保证是执行目录，认它等于按一个实际不生效的目录命中条目，变成误放），相对会话目录解析，再核对文件系统中的真实目录。只有路径与实际位置一致、且在流程根内时，才能命中命令清单。`auditShell` 和待补队列同时记录相对目录 `dir` 与绝对路径 `cwd`。无法确认目录的待补条目保留原因，补录时重新核对目录，确认后由 `dir` 生成目录后缀。
- **`working_directory` 在 S2 / S4 受限**：`workingDirectoryDenial` 核对 cd 的实际目标。根外、无法确认以及与请求路径不一致的目录一律拒绝。
- **子代理同一套规则**：`childDenial` 的 `scopeShell` 闭包捕获子会话 `header.cwd`，并多接一个 `workdir` 参数（`readonlyDenial` 把 `shellWorkdir(args)` 传进去）。子代理的直接 shell 调用共用目录校验，前置拒绝或最终守卫会写审计。
- **界面说清目录**：`scopeEntryDir` 取出后缀，清单 / 待补 / 已明确不补三处都补一句「仅限 packages/web 目录内执行」。
- **超宽判定穿透后缀**：`isBroadCommand` 允许末尾 `[目录]`，`npm * [.]` 仍算超宽，加个目录洗不成合规条目。判据与执行侧 `scopeCommandMatches` 的前缀通配共用一条：凡以 `*` 结尾就算超宽，只有登记表 `bounded` 声明过的 `npm run *` / `pnpm run *` 例外（`yarn run *`、`bun run *` 会回退到任意可执行或直接跑文件，仍算超宽）。

改动范围：`lib/index.js`、`lib/ecosystems.js`、`lib/client.js`、`test/host.test.mjs`、`test/integration.test.mjs`、`test/subagents.test.mjs`、`test/client.test.mjs`、`test/acceptance.test.mjs`、`docs/development.md`、`README.md`、`CHANGELOG.md`、本文件。

| 验收项 | 状态 | 证据与限制 |
| :--- | :--- | :--- |
| AC-1 含换行的命令在任何阶段都被拒，理由指认换行 | 通过 | `test/host.test.mjs`「AC-1 含换行的命令在任何阶段都被拒，理由指认换行」覆盖四个阶段、首尾换行、纯换行、`\r` 和 `\r\n`。拒绝理由点明多行命令和换行分隔符 |
| AC-2 带目录后缀的条目剥掉后缀后仍按前缀通配 | 通过 | `test/host.test.mjs`「AC-2 带目录后缀的条目剥掉后缀后仍按前缀通配」验证无后缀通配在流程根放行 `npm run build`。带后缀的通配在 `packages/web` 放行同一命令，在流程根拒绝 |
| AC-3 S1 提交含换行的清单条目被拒并说明换行是分隔符 | 通过 | `test/host.test.mjs`「无法生效的命令条目在提交时就拒绝，不留待批准文档」断言命令体、目录后缀前和条目末尾的换行均导致提交失败，报错指出换行问题 |
| AC-4 不带目录后缀的条目只在流程根放行 | 通过 | `test/host.test.mjs`「AC-4 不带目录后缀的条目只在流程根放行」；无 cwd 与流程根都放行，`packages/web` 拒。另由 `test/host.test.mjs`「AC-4 workdir 参数同样决定执行目录，不能用它绕过目录后缀」覆盖 `ops_bash({ command, workdir })` 这个入口：`workdir: '.'` 与流程根都放行，相对 `packages/web`、绝对子目录、`tmpdir()` 全部拒；反过来条目声明了子目录时只认 `workdir` 指向的那一个目录，不带 `workdir` 仍按流程根判定 |
| AC-5 带 `[packages/web]` 的条目只在该目录精确匹配 | 通过 | `test/host.test.mjs`「AC-5 带 [packages/web] 的条目只在该目录精确匹配」验证目标目录放行，拒绝父目录、子目录和根外目录。同文件「AC-5 / AC-6 按实际目录拒绝不一致的目录别名」验证目录链接指向与声明路径不一致时拒绝授权 |
| AC-6 S2 / S4 的 `working_directory` 只能在流程根内换目录 | 通过 | `test/host.test.mjs`「AC-6 S2 / S4 的 working_directory 只能在流程根之内换目录」经 S2 宿主守卫验证相对子目录放行、根外绝对路径拒绝、查询放行。同文件「AC-5 / AC-6 按实际目录拒绝不一致的目录别名」覆盖 S2 和 S4 的其他路径输入、缺失目录与目录链接 |
| AC-7 每次 shell 判定审计事件带 cwd，待补队列条目带 cwd | 通过 | `test/integration.test.mjs`「AC-7 审计流水与待补队列都记下执行目录」；同一条用例验证审计事件和待补条目都记录 `dir` 与绝对路径 `cwd`。第二个入口由 `test/integration.test.mjs`「AC-7 命令带 workdir 时按 workdir 判定，审计与待补队列都记子目录」覆盖：`ops_bash({ command, workdir: 'packages/web' })` 被拒后待补条目 `dir === 'packages/web'`，同一命令不带 `workdir` 再拒一次，两次审计分别记录子目录与流程根的相对 `dir` 和绝对 `cwd`。「AC-7 空命令拒绝有审计且不进入待补队列」验证空命令拒绝也写审计，且不加入待补队列。`test/subagents.test.mjs` 验证直达守卫的子代理调用各生成一条审计 |
| AC-8 S3 / S4 子代理 shell 与主 Agent 同一套 cwd 规则 | 通过 | `test/subagents.test.mjs`「AC-8 子代理 shell 与主 Agent 同一套目录规则」；子会话在流程根跑 `node --test … [packages/web]` 被拒、`npm test` 放行、含换行命令拒且理由点名换行。同一条用例还覆盖 `workdir` 这个入口：子会话 `header.cwd` 在流程根但带 `workdir: 'packages/web'` 时，指向被批准子目录的命令放行、流程根批准的命令被拒；主 Agent 侧同样两向断言 |
| AC-9 工作台展示带目录后缀条目时补「仅限 packages/web 目录」 | 通过 | `test/client.test.mjs`「AC-9 命令清单里带目录的条目补一句执行目录」；断言含条目原文、`仅限 packages/web 目录内执行`、`方括号后缀是执行目录`、`没有后缀的条目只认流程根目录` |
| AC-10 补进清单自动带上被拒时所在目录的后缀 | 通过 | `test/integration.test.mjs`「AC-10 补进清单时自动带上被拒时的目录后缀」；退回 S1 后 `pendingScope.commands` 深等于 `[command + ' [packages/web]']`，重新批准后冻结清单保留带后缀条目。`test/client.test.mjs`「待补命令按目录单独勾选，无法补录的目录只显示原因」验证无效目录无法补录，同名待补命令按目录独立处理 |
| 超宽判定不被后缀绕过 | 通过 | `test/acceptance.test.mjs`；`npm * [.]`、`node * [packages/web]`、`* [packages/web]`、`PYTHON * [ a/b ]` 仍为 true，`npm run *`、`npm run * [packages/web]` 与 `node test/host.test.mjs [.]` 为 false；`npm exec *`、`pnpm dlx *`、`uv run *`、`docker run *` 为 true 且以 `blockers` 拦下提交 |
| 可执行性体检不只看名字 | 通过 | `test/acceptance.test.mjs`「可执行性体检不只看名字」用临时目录造同名目录、无执行位文件与正常可执行文件，断言 `reason` 分别为 `directory`、`not-executable`、空；`./package.json` 这类普通文件仍算找到 |

限制：

- `npm run test:host` 在本机跑不完。`test/host.test.mjs`「batch root 与执行 cwd 按流程根 scope 隔离」里的 `execFileSync(process.execPath, ['--check', source], options)` 抛 `spawnSync C:\nvm4w\nodejs\node.exe EPERM`（errno -4048），本机沙箱禁止测试进程再起 Node 子进程；该用例在本次改动之前同样失败，与本次改动无关。本轮 360 项输出 `ok`，其中包含 AC-1 至 AC-6 对应断言。
- 当时逐套跑的结果：客户端、集成、子代理、验收体检与门禁各套全部通过（当时记录的项数分别为 239 / 41 / 75 / 39 / 10；用例此后有增补，这组数字不再维护）。`npm run check` 校验七个宿主模块的修订并做全量语法检查。
- 改完 `lib/*.js` 必须跑 `npm run stamp`：本轮两次遇到 `test/integration.test.mjs`「state 只根据真实上报的客户端代码指纹核对页面版本」断言 `runtime.status === 'verified'` 实际为 `mismatch`，都是模块 revision 没重算，stamp 后（`Updated module revisions: 2/7.`）通过。
- 界面部分只做了组件渲染断言（`test/client.test.mjs`），没有在真实宿主里点过带目录后缀的条目；真实门禁交互仍需重载插件后手动确认。
- `npm test` 的首套 `test/provenance.test.mjs` 在本机有一项失败：第 14 项 `external directory junction is rejected before reading its target` 的清理阶段抛 `ENOTEMPTY: directory not empty, rmdir 'C:\\Users\\lonsdor\\AppData\\Local\\Temp\\dsh-Dn98Xt\\flowgate-provenance-gp0y96\\workspace'`（`test/provenance.test.mjs` 的 `fixture` 收尾 `fs.rmSync`）。断言本身在此之前都已通过，失败出在临时目录里那个 Windows junction 的删除上，与本次改动无关——本次没有动 `lib/provenance.js`，也没有动 `test/provenance.test.mjs`（`git status` 里两者都不在改动列表）。因此 `npm test` 的串行链在首套就中断，后八套改为逐条单独跑：`test:host` 受上面的 EPERM 限制，此前逐套运行的其余七套均通过。本轮验收使用上面列出的回归结果。

## CDP 调试通道与界面验证脚本落地（2026-11-23）

需求：用户提问「这个插件做测试经常遇到实机没办法走，或者 ui 没办法实测，这种有办法解决吗？我应该装什么插件或者做什么设置能解决呢？告诉我方案，不改东西」（m00297），随后授权开 CDP 试跑（m00321），再授权「先把现有的代码提交一下，然后固化和改造」（m00477）。

**根因：桌面端默认没有 CDP，而手动加参数会立刻退出。** 直接在命令行给 `[DSH].exe` 传 `--remote-debugging-port` 会报 `bad option` 后秒退。扫二进制确认 `bad option: ` 来自 Node 解释器的参数解析（邻近 `node.cc:260`），不是 Electron 的 switch 表；再查环境发现 `ELECTRON_RUN_AS_NODE=1` 在会话环境里——该变量让 Electron 二进制退化成纯 Node，调试端口参数自然成了非法参数。启动子进程前删掉 `ELECTRON_RUN_AS_NODE`（连同 `DSH_NODE_EXECUTABLE`、`ELECTRON_NO_ATTACH_CONSOLE`）即可正常起调试端口。

**固化：新增 [启动脚本](../scripts/start-cdp.mjs)。** 参数 `--port`（默认 9222）、`--exe`、`--profile`（默认 `.dsh-flowgate/cdp-profile`）、`--timeout`（默认 30）、`--dry-run`、`--help`。可执行文件按 `.exe` 后缀加排除 `uninstall` 查找——安装目录里的文件名带方括号，用通配符拼路径会被 shell 当 glob 解析。端口已就绪时只探测并报告，不重复启动。

**改造：[截图脚本](capture-ui.mjs) 支持复用模式。** Electron 不支持 `Target.createTarget`，`PUT /json/new` 返回 HTTP 500 / `Not supported`，原实现直接抛错退出。现在优先新建标签（`createdTab`），失败则复用已有 page target 并记下 `reusedUrl`，结束时 `Page.navigate` 回原地址；关闭标签只在真的新建过时执行。复用模式会丢弃该窗口未保存的输入，脚本头注释与开发文档都写明了这一点。

**同轮修掉三处过时断言**（与本次改造无关，是此前改组件后没跟着改的）：启动请求不再带 `summary`（整理稿由宿主在启动时生成）；「当前流程」卡片显示需求原文而不是整理稿，且没有 `fg-requirement-original` 节点；规则弹窗里已没有「新增自定义」表单的复选框。

| 验收项 | 状态 | 证据与限制 |
| :--- | :--- | :--- |
| AC-1 桌面端能起 CDP | 通过 | `node scripts/start-cdp.mjs` 后 `http://127.0.0.1:9222/json/version` 返回 `Chrome/152.0.7977.130` / `Electron/44.7.0` / `@deepseek-ai/dsh-desktop/0.2.2-rc.5` |
| AC-2 版本核对链路在真实桌面端成立 | 通过 | `node docs/verify-layout.mjs --cdp http://127.0.0.1:9222 --page-url "dsh-app://app/" …` 退出码 0，`runtime.status: "verified"`，`hostRevision` 与 `diskHostRevision` 同为 `03b67705f8026e59593238035b0cd794a32d018a960d3781ba34e96d0475b3d6`，`clientRevision` 与 `expectedClientRevision` 同为 `a127aa6095ef2531d8d4259fbd259f9c3365f5a5c6bfe9749acbe350f3b4f639`，viewport 1280×820 |
| AC-3 capture-ui 在 Electron 上能跑完 | 通过 | 复用模式：130 个场景、260 次布局快照、652 项检查，`failedChecks` / `errors` / `overflows` / `layoutIssues` 全为空，`originalTabsPreserved: true`，退出码 0 |
| AC-4 capture-ui 在普通 Chrome 上仍走新建标签 | 通过 | headless Chrome 157.0.8103.79（9229）同样 130 / 260 / 652，无异常，退出码 0；该路径下未触发复用分支 |
| AC-5 三处过时断言已修正 | 通过 | 修正前两处必错（`startsWith` of undefined、`null.click`），修正后两处环境 0 失败 |
| AC-6 `npm run check` 覆盖新脚本 | 通过 | 当时在 `package.json` 的 `check` 里追加了 `docs/capture-ui.mjs` 与 `scripts/start-cdp.mjs` 的 `node --check`，输出 `Module revisions verified (7 modules).` 后退出码 0。现在 `check` 已改为按目录展开（`node scripts/check-syntax.mjs` 遍历 `lib/`、`docs/`、`scripts/`、`test/`），新增脚本自动纳入，不再逐条手写 |
| AC-7 真实门禁元素的视觉取证 | 未执行 | 当前 `.dsh-flowgate/flows/` 没有未完成流程，取不到真实门禁元素；`inspectLayout` 在无 sessionId 时按设计返回 `status: uncovered`（reason「必须明确指定真实任务的 sessionId。」）。截图本轮用 `--verify-only`，未覆盖 `docs/images/` 下的既有图片 |

限制：以上界面结果全部来自 `file:` 预览加载源码组件与模拟接口，不证明真实 DSH 已加载本轮改动；`verify-layout` 那次取证用的是已认证的真实桌面端页面，只证明版本核对与布局测量链路可用，不证明门禁交互通过。

## 补命令清单只在门禁上二选一（2026-11-23）

需求：用户原文（m00001）「现在流程还是有混乱的地方，比如开发过程发现有命令清单需要加，会有一个【查看】按钮，点进去看到命令之后再点击单独加这个命令到这个清单，但是好像任何时候都可以加这个命令进去清单，最好是这个阶段一开始就查询有没有需要补的清单，如果有就阻塞等待用户选择，只给两个按钮，一个是补，一个是不补，然后再根据选择情况继续进行流程」。方案经三轮问答定稿后授权改代码（m00085）。

方案：
- **被拒即入队，不进清单**：`shellDenial` 仅在 S2 / S4 且确实拒绝时调 `rememberDeniedCommand`，写进 `flow.pendingCommands`（`{ command, reason, stage, at }`，去重、`SCOPE_COMMAND_MAX` 封顶、跨阶段保留）。单值 `flow.lastDeniedCommand` 与视图 `deniedCommand` 删除，`repairFlow` 清洗残留。拒绝文案改为「已记进待补清单」并禁止 Agent 换写法重试。
- **候选只来自实际拒绝**：静态体检的 `command-not-applicable` / `command-runtime-missing` / `over-broad-command` 不进队列——那是 Agent 自己该修的技术问题，用户没有信息判断，沿用 `flowgate_doc` 提交侧「缺口不交给用户」的口径。用户**有**信息判断的是「这条命令授不授权」。
- **门禁出口二选一**：`gateBlockers` 拆两层，外层在队列非空时最前面插一条阻塞项，四个阶段出口都会停；内层 `stageGateBlockers` 原有逻辑不变。门禁卡新增 `CommandGapDecision`：逐条列命令、默认全选、可取消勾选，两个按钮「补进清单并重新批准」/「不补，继续」（后者二次确认）。
- **补 = 回 S1 重新批准**：`supplementScopeCommands` 只接受队列内命令原文（`resolveChosenCommands` 逐条核对），追加进 `pendingScope`、退回 S1、按新清单重算 `pendingScopeRisks`；auto 档无缺口则当场冻结并记 `auto: true`，有缺口则挂在 S1 门禁等用户，不把用户选的模式悄悄改回 manual。
- **不补 = 记账继续**：`declineScopeCommands` 写 `flow.declinedCommands`（同一条不再弹窗）、清队列、推进门禁；命令之后仍被拒，相关 AC 在 S3 / S4 账本记未覆盖。
- **界面收口**：`CommandAccess` 只读化（清单 + 待补 + 已明确不补），「查看 scope 问题」删「只补这条命令」只留「重做文档（回 S1）」。`awaitGate` 把 `commands-decided` 视为继续重判信号。

改动范围：`lib/index.js`（`createFlow` 两个字段、`repairFlow`、`shellDenial`、`rememberDeniedCommand`、`gateBlockers` / `stageGateBlockers`、视图 `pendingCommands` / `declinedCommands`、新增 `resolveChosenCommands` / `supplementScopeCommands` / `declineScopeCommands`、act 分发 `reopenScopeForCommands` 收窄与新增 `declineScopeCommands`、`awaitGate` 循环条件）、`lib/client.js`（新增 `CommandGapDecision`、`CommandAccess` 只读化、`GatePanel` 四阶段插入、`HintActions` 改用队列、`scopePanel` 删按钮）、`test/host.test.mjs`、`test/client.test.mjs`、`README.md`、`docs/development.md`、`CHANGELOG.md`、本文件。

| 验收项 | 状态 | 证据与限制 |
| :--- | :--- | :--- |
| AC-1 被拒命令进待补队列，不再是单值字段 | 通过 | `test/host.test.mjs`「被拒命令进待补队列，供门禁二选一」断言 `pendingCommands` 含 `git checkout -- src/api/middleware.ts` 且 `stage === 'S2'`，并断言 `'deniedCommand' in body === false` |
| AC-2 拒绝文案指向待补决定，且禁止换写法重试 | 通过 | `test/host.test.mjs` 的「变更性 shell 在 S2 被拒，并指向 scope 清单与待补决定」「S4 清单外的测试命令被拒，只给待补队列」「S2 清单内命令不需要开关就放行，清单外仍然拒」三处断言 /已记进待补清单/；S2 那处另断言 /不要换别的写法再试一次/ |
| AC-3 门禁只给补 / 不补两个按钮 | 通过 | `test/client.test.mjs` 「被拒命令在门禁上给出补 / 不补二选一」断言命令原文、「本轮评审与测试需要重跑」、「这些命令之后仍然会被拒」，点「补进清单并重新批准」提交 `reopenScopeForCommands` 且 `payload.commands === ['npm run build']` |
| AC-4 不补要二次确认，确认后记账继续 | 通过 | `test/client.test.mjs` 「点「不补」先要确认」断言首次点击不发请求、确认区含「依赖它们的验收标准会记成未覆盖」，确认后提交 `declineScopeCommands` |
| AC-5 勾选可去掉某条，只补剩下的 | 通过 | `test/client.test.mjs` 「取消勾选后只补剩下的那条，按钮文案跟着变」：两条待补命令两个勾选框、默认全选，取消第一条后按钮变「补进清单（1 条）并重新批准」，提交只剩第二条 |
| AC-6 补清单没有旁路：队列外的命令加不进去 | 通过 | `supplementScopeCommands` 经 `resolveChosenCommands` 逐条核对，队列外的命令抛「只能补待补清单里的命令」；队列为空时抛「没有「顺手加一条」的旁路」。由 `test/host.test.mjs`「补全 scope 后缺口消失，不需要接受例外就能冻结」那组的改写作前提（先让命令真被拒再补） |
| AC-7 流程结束后视图不再带队列 | 通过 | `test/host.test.mjs`「AC6 流程结束后视图不再有授权字段」断言 `pendingCommands` 与 `declinedCommands` 均为空数组 |
| 实机点击验证 | 未执行 | 需要在运行中的宿主里重载插件后手动走一遍「被拒 → 门禁二选一」；本轮只做自动化验证 |

## 快捷入口与工作台对齐，S1 缺口不再交给用户接受（2026-11-23）

需求：用户原文（m00001）「点【批准并冻结 scope】，下方提示我这份 scope 有 2 条验收方案缺口，除此以外毫无动静，我是不是没法进行下去了？」。追问答疑后确认（m00154）「我只是希望所有在工作台能做的，快捷也能做，至于看不看缺口是用户的事，快捷入口有能看的地方不就行了」，并逐阶段提出（m00178）：S1 有缺口就该当场退回补齐、修改需求要能填意见；S2 的「跳过门禁直接评审」看不懂、「回到需求分析调整 scope」应改成就地展开的「查看 scope 问题」并与「退回 S1 补命令清单」合并说明；S3 的「退回说明」没意义，原因应由系统按未通过项自带；S4 无缺口时不该还有「退回开发修复」与「跳过测试门禁」。「查看 scope 问题」这个名字由用户在 m00277 定下，同一条消息授权直接改代码。

方案：
- **S1 缺口在提交时退回，不摆到批准按钮前**：`flowgate_doc` 的 `scopeReadiness` 原先只拒 `blockers`，`risks` 写进 `pendingScopeRisks` 后照常挂门禁，于是缺口变成「用户点接受」的事。现在 `risks` 也当场退回，文案要求 Agent 自己补 scope。同一批缺口按签名（缺口 `code` 去重排序拼接）计数，连续三次 `cancelFlow` 结束流程，避免 Agent 反复重交同一份 scope 让用户干等。计数与缺口原文存 `flow.scopeRiskStrikes` / `flow.scopeRiskLast`，视图为 `doc.scopeRiskStrikes` / `doc.scopeRiskLast`，提交成功或从冻结态退回补命令清单时一起归零。
- **`decideDoc` 的 `acceptScopeRisks` 路径保留但不再走**：冻结前重算与落盘（`scope.data.scope_risks`、`scope.risks_accepted` 事件）原样保留，供冷恢复或旧客户端调用。
- **S2 删「跳过门禁直接评审」**：`gateValidation` 对 S2 不校验任何产物，`pass` 与 `skip` 只差一个阶段标记，留着只会让人以为跳过省掉了什么。
- **S2 的「回到需求分析调整 scope」收进「查看 scope 问题」**：快捷条与工作台都改成一个按钮，展开后按原因给两个出口——「只补这条命令」（`reopenScopeForCommands`，保留文档、追加命令、按新清单重算缺口）与「重做文档（回 S1）」（会清掉现有文档）。命令被拒的提示条也并进这个框。
- **S3 / S4 删「退回说明」**：`rollbackTo` 的 `remediationList` 已按未通过项生成修复清单，让用户再打一段说明既非必填也无处消费。`GatePanel` 的 `returnNote` 状态与 `payload.note` 拼接一并删除。
- **S4 按钮收窄**：无缺口时只留「结束流程」；有缺口时给「结束流程（需确认）」与「退回开发修复」，前者就地摊开缺口清单再确认。「跳过测试门禁」整条删除——它照样要过缺口校验，结果还比「结束流程」更差（`closure.kind = 'skipped'`）。
- **快捷条补齐工作台的能力**：`HintActions` 补上「修改需求」的意见输入、缺口确认区、scope 问题框、S4 账本行与缺口清单，就地展开，不再因为「一排按钮摆不下」把能力留在工作台里。

改动范围：`lib/index.js`（`SCOPE_RISK_STRIKE_LIMIT`、`createFlow` 两个字段、`repairFlow` 白名单、`flowgate_doc` 提交侧退回与计数、视图 `doc.scopeRiskLast` / `doc.scopeRiskStrikes`、工具提示词、`reopenScopeForCommands` 重置计数）、`lib/client.js`（`SCOPE_RISK_STRIKE_MAX`、`DocGate` 的退回说明区、`GatePanel` 删 `returnNote` 与 S2 跳过键与 S4 跳过键、`HintActions` 四个就地展开面板与按钮分流、`.fg-quick-panel` 样式）、`test/client.test.mjs`、`test/host.test.mjs`、`test/gatemode.test.mjs`、`test/integration.test.mjs`、`README.md`、`docs/development.md`、`CHANGELOG.md`、本文件。

| 验收项 | 状态 | 证据与限制 |
| :--- | :--- | :--- |
| AC-1 提交带缺口 scope 被退回，且不进待批准 | 通过 | `test/host.test.mjs` 缺口组：首次提交抛 `/验收方案缺口/` 与 `/提交被退回（第 1\/3 次）/`，`state.doc.pending === false`、`pendingScopeRisks` 为空、`scopeRiskStrikes.count === 1`、`scopeRiskLast[0].code === 'procedure-file-outside-scope'` |
| AC-2 同一批缺口连续三次自动结束流程 | 通过 | 新增 `sess-scope-strike` 组：三次提交分别匹配 `/第 1\/3 次/`、`/第 2\/3 次/`、`/连续 3 次没能补齐，这条流程已自动结束/`，随后 `state.finished === true`、`cancelReason` 含 `/scope 缺口/`、两个字段归零 |
| AC-3 补齐后直接进入门禁，不残留缺口 | 通过 | 同组：把缺的文件补进 scope 后 `pendingScopeRisks` 空、`scopeRiskStrikes === null`、`approve` 返回 200 且阶段进 S2、`scope.data.scope_risks` 为 `undefined` |
| AC-4 S2 不再有「跳过门禁直接评审」 | 通过 | `test/client.test.mjs` 的 S2 按钮集合断言为 `['完成开发','查看 scope 问题','放弃这次流程']`；`test/gatemode.test.mjs` 与 `test/host.test.mjs` 中依赖该按钮的用例已改写 |
| AC-5 「查看 scope 问题」就地展开两个出口 | 通过（补命令那一半已被上文取代） | `test/client.test.mjs` 断言「查看 scope 问题」不随门禁就绪置灰，展开后含「只补这条命令」与「重做文档（回 S1）」；命令被拒场景由「被拒命令给出退回 S1 补清单的入口」覆盖。这两处按钮与用例现已改成门禁上的补 / 不补二选一，见上文「补命令清单只在门禁上二选一」 |
| AC-6 S3 / S4 不再要求用户写退回说明 | 通过 | 「退回开发不再要求用户写说明，原因由宿主按未通过项生成」遍历 S3 与带失败 AC 的 S4，断言没有「退回说明（可选）」文本框且 `payload.note === undefined` |
| AC-7 S4 无缺口只留「结束流程」，有缺口给确认键 | 通过 | 同文件断言 S4 无缺口时为 `['结束流程','放弃这次流程']`，有缺口时出现「结束流程（需确认）」，文案为「带缺口结束要先看清缺口，再点「结束流程（需确认）」」 |
| AC-8 快捷条能就地确认缺口并接受 | 通过 | `HintActions` 的缺口确认区提交 `acceptUncovered: true`；`test/client.test.mjs` 的 S1 缺口组断言确认按钮可用、区内无 `textarea`、`acceptScopeRisks` 只在 `decideDoc` 路径出现 |
| AC-9 无回归 | 通过 | 九套测试 758 项全通过（内容快照 20、验收账本 35、运行版本 18、宿主 318、门禁模式 10、子代理 74、集成 33、客户端 233、安装 17）；`node scripts/stamp-revisions.mjs --check` 输出 `Module revisions verified (7 modules).`；七个模块 `node --check` 通过 |

### 真实视觉未覆盖

本轮没有已认证的桌面端接入与真实页面 CDP，快捷条的就地展开面板（修改意见、缺口清单、scope 问题框、S4 账本行）只在组件树层面核对文案、禁用态与提交载荷，未在真实工作台里加载测量宽度与折行。

## 权限勾选退场：命令清单是唯一通道（2026-11-22）

需求：用户原文（m00863）「我记得我说过不要让用户来勾选权限，用户不懂要什么权限，开发过程提示要勾选用户也会直接勾选，所以这个是不是有必要换种方式」。追问答疑后确认（m00883、m00906 后的选择）：照做，清单命中就放行、勾选全部退场；清单写漏时不给「临时放行」，唯一出口是「退回 S1 补命令清单」并预填被拒命令；测试方向的「写权限」概念整个删掉。

方案：
- **权限只来自 S1 批准的 `scope.commands`**：`shellDenial` 的判定顺序收成「逃逸痕迹 → 只读白名单 → 纯解析命令 → scope 清单」，删除末位的阶段授权分支；清单外一律拒绝。
- **数据模型删除四个字段**：`shellGrant`、`writeGrants`、`needsWrite`、`directionWriteDeclared`；hub 动作 `toggleShellGrant`、`toggleWriteGrant`、`declareDirectionWrite` 一并移除，调用返回「未知操作」。`repairFlow` 清洗旧快照残留，`hydrate` 把清洗结果写回磁盘。
- **补清单入口**（已被上文「补命令清单只在门禁上二选一」取代：`lastDeniedCommand` 与 `deniedCommand` 已删除，改为 `pendingCommands` 队列 + 门禁二选一，`scope.reopened` 事件改为 `scope.command_supplemented`）：`shellDenial` 拒绝时写 `flow.lastDeniedCommand`（命令截断到 300 字），视图暴露 `deniedCommand`；新增 hub 动作 `reopenScopeForCommands`，带该命令退回 S1 并预填进 `pendingScope.commands`，保留已保存的需求文档、清空待定缺口，写 `scope.reopened` 事件。
- **子代理同口径**：`registerChild` 只记 `flowId` / `directionId` / `readAttempts` / `signal`，`childDenial` 用当前流程的 `scope.commands` 判定 shell；方向级没有任何权限位。
- **界面**：`ShellGrantToggle` 换成 `CommandAccess`（列清单原文、被拒命令与补清单按钮，无勾选框），挂在 S2 开发卡与 S4「测试命令」卡；测试方向面板的写权限分支整段删除；追加自定义方向表单与工作区规则 S4 组的写权限勾选框删除；快捷入口在被拒时给出提示条与「退回 S1 补命令清单」按钮。

改动范围：`lib/index.js`（`shellDenial`、`rememberDeniedCommand`、`readonlyDenial`、`registerChild` / `childDenial`、`spawnReadonlyChild`、`runDirection`、`directionPrompt`、`repairFlow`、`hydrate`、`rollbackTo`、`cancelFlow`、`view`、hub 的 `reopenScopeForCommands` 与三个被删动作）、`lib/client.js`（`CommandAccess`、`Dock` 被拒提示、测试方向面板、方向表单、工作区规则）、`test/host.test.mjs`、`test/client.test.mjs`、`test/subagents.test.mjs`、`README.md`、`docs/development.md`、`docs/capture-ui.mjs`、`CHANGELOG.md`、本文件。

| 验收项 | 状态 | 证据与限制 |
| :--- | :--- | :--- |
| AC-1 变更性命令只有 scope 清单一个来源 | 通过 | `test/host.test.mjs`「变更性 shell 在 S2 被拒，并指向 scope 清单与待补决定」断言拒绝文案含「变更性命令只有一条通道」与「已记进待补清单」，且 `'shellGrant' in body === false`；同文件「清单外的构建命令被拒，没有可勾选的授权通道」断言 `npm run build` 被拒并进待补队列，视图不带可勾选的授权通道 |
| AC-2 授权开关的动作与字段全部消失 | 通过 | `test/host.test.mjs`「命令授权开关已退场，S1 也开不了」断言 `toggleShellGrant` 返回 409「未知操作」；D2 段断言 `toggleWriteGrant` / `declareDirectionWrite` 同样 409，方向对象无 `needsWrite` / `writeGranted`，视图无 `writeGrants` / `directionWriteDeclared` |
| AC-3 被拒命令能一键退回 S1 补清单 | 通过 | `test/client.test.mjs`「被拒命令在门禁上给出补 / 不补二选一」断言提示含命令原文与「本轮评审与测试需要重跑」，点「补进清单」后提交 `action: 'reopenScopeForCommands'` 且 `payload.command` 为被拒命令；服务端侧由 `test/host.test.mjs` 的命令清单用例覆盖 `scope.reopened` 与预填 |
| AC-4 旧快照的授权字段冷恢复后被清洗 | 通过 | `test/host.test.mjs`「旧快照里的授权字段冷恢复后被清洗」手写 `shellGrant: true` / `writeGrants: ['smoke']` / `directionWriteDeclared: ['smoke']` 落盘，新宿主读回后视图与磁盘均无这些字段 |
| AC-5 测试子代理只按清单放行，方向不带权限 | 通过 | `test/subagents.test.mjs`「S4 子代理只看 scope 清单：清单内放行、清单外一律拒，没有方向级写权限」：`npm test` 放行，`touch fixture-output`、`ops_write_file`、未知工具、带 `sandbox_permissions` 的 `pwd` 全部拒绝；同文件另有用例覆盖运行中改方向配置后约束不变 |
| AC-6 界面没有任何权限勾选框 | 通过 | `test/client.test.mjs`「S2 不再提供命令授权勾选框，只说明清单放行」与「S4 命令入口只列 scope 清单，不给勾选」均断言 `checkboxNodes(tree).length === 0` 且不含「允许执行构建/测试命令」；同文件「测试方向面板不再出现写权限声明与授权」断言三处旧文案消失 |
| AC-7 真实界面视觉对齐 | 未覆盖 | 本轮无已认证的桌面端接入与真实页面 CDP，未执行 `docs/verify-layout.mjs`；`docs/capture-ui.mjs:201` 的断言已改为「保存后不含 `needsWrite`」，但脚本本身未运行 |

执行记录（本地，Node 24.21.0）：`node test/provenance.test.mjs`（20 项）、`acceptance`（30 项）、`runtime`（18 checks）、`host`（310 项）、`gatemode`（10 项）、`subagents`（74 项）、`integration`（33 项）、`client`（231 项）、`install`（17 项）全部通过；`node scripts/stamp-revisions.mjs --check` 输出 `Module revisions verified (6 modules).`；`node --check` 对六个模块与 `docs/verify-layout.mjs` 均通过。项数相对上一节下降来自删除的授权用例：host 321→310、subagents 82→74、client 243→231。
## S4 结项与证据版本（2026-11-22）

需求：用户原文（m00001）「我刚才测试显示 0 个问题，但是没有快捷通过的按钮，导致我完成不了测试」。排查发现现场流程 `f_fb3711ee-3dd` 的 15 个测试要点全部 `pass`，但 12 条 AC 全部被判 `uncovered`，界面上既没有「验收通过」也没有一键结束；用户最终「放弃这次流程」。用户确认修法（m00341、m00362）：快捷入口按钮只写「评审报告」「测试报告」，两本账并排放到提示行，结项按钮统一成「结束流程」，其余按七条方案执行。

方案：
- **快照不含运行环境**：`currentSnapshot` 不再把 `hostRevision` / `diskHostRevision` 塞进 `rules`，`lib/provenance.js` 的快照格式升到 `version: 2`。宿主可信度仍由 `runtimeState()` 经 `runtime.status` 单独报告。
- **AC 证据的 `version` 由工具盖戳**：schema 里 `version` 改为可选；留空时填提交时刻的内容快照 id，显式写了别的版本则原样保留（不替陈旧证据补盖当前版本），`acceptanceLedger` 据此判未覆盖并给出原因。
- **规则变化不算代码变化**：新增 `sameCode` 只比文件路径与哈希，S4 检查评审是否失效改用它；规则或测试方向变更不再让评审失效，只有文件内容真的变了才拦。
- **`skip` 不再免检**：`gateValidation` 删除「S4 的 skip 直接放行」，跳过与通过共用一套校验；`waitTestGate` / `waitReviewGate` 把 `outcome` 透传给 `passGate`，阶段记 `skipped`、缺口照实留账本。
- **放弃流程保留 `scope.data`**：只清 `frozen` 与授权字段，避免 `acceptance_criteria` 消失后账本归零、反而算出「验收通过」。
- **界面**：结项按钮统一「结束流程」（含「结束流程（需确认）」与「确认结束流程」），有缺口时门禁卡不再给「跳过测试门禁」；快捷入口始终并排显示两本账，报告按钮只写名字。

改动范围：`lib/index.js`（`currentSnapshot`、`sameCode`、`gateValidation`、`passGate` 两处 `outcome` 透传、`cancelFlow`、`ACCEPTANCE_SCHEMA`、`stampAcceptanceVersions`、`reportAcceptance` 及工具提示文案）、`lib/provenance.js`（快照 `version: 2`）、`lib/client.js`（`gateHasExceptions` 取代 `finalGateLabel`、门禁与 dock 按钮、两本账提示行、报告入口按钮）、`test/client.test.mjs`、`test/host.test.mjs`、`test/subagents.test.mjs`、`README.md`、`docs/development.md`、`docs/render_images.py`、`docs/images/workflow.png`、`CHANGELOG.md`、本文件。

| 验收项 | 状态 | 证据与限制 |
| :--- | :--- | :--- |
| AC-1 与代码无关的动作不再更换快照 id | 通过 | `test/provenance.test.mjs` 断言快照格式 `version: 2` 且 `rules` 不含 `hostRevision`；`test/subagents.test.mjs`「S4 只加测试方向不算代码变化，已通过的评审仍然有效」：新增测试方向后 `snapshot.id` 变化、评审不失效、`complete('pass')` 成功且 `finished === true` |
| AC-2 代码真的变了仍然拦住旧评审 | 通过 | 同文件保留 `sameCode` 分支：文件哈希变化时 `flowgate_gate` 返回 409 且文案匹配 `/评审后代码已变化/` |
| AC-3 证据版本留空由工具盖当前快照 | 通过 | `test/subagents.test.mjs`「子报告传输 AC 证据与原始版本」：隐藏参数不传 `version` 时落库为当前快照 id；显式传旧版本时原样保留（`true` / `false` 两个分支都对） |
| AC-4 跳过测试门禁不再免检 | 通过 | `test/host.test.mjs` 的跳门禁用例改为显式 `acceptUncovered: true` 才 200，未带时 409 且提示「明确接受未通过/未覆盖项」；`test/gatemode.test.mjs` 与 `test/subagents.test.mjs` 的降级夹具同步显式接受缺口 |
| AC-5 放弃流程后账本不再归零 | 通过 | `lib/index.js` `cancelFlow` 只清 `frozen`；`test/host.test.mjs`「取消已冻结的流程后验收标准仍在账本里，不归零」断言 `scope.frozen === false`、`scope.data.acceptance_criteria` 仍为 `['AC-1']`、`acceptance.counts.total === 1` 且 `pending === 1`（已冻结 scope 才具区分力；未冻结的取消用例 `scope.data` 本来就是 `null`，已在原地注明） |
| AC-6 两本账并排、按钮文案收短 | 通过 | `test/client.test.mjs`「阶段提示：放弃要两次确认，S4 带缺口时不提供一键结束」断言提示行含「验收标准：通过 0 · 未通过 1 · 未覆盖 0 · 待验证 0（共 1 条）」与「测试要点：通过 0 · 失败 0 · 未覆盖 0 · 环境受限 0（共 0 个）」，且 dock 无「结束流程」按钮；「S4未全通过时按钮标出需确认」断言主按钮为「结束流程（需确认）」、确认按钮为「确认结束流程」、门禁卡无「跳过测试门禁」；评审与测试入口按钮分别为「评审报告」「测试报告」 |
| AC-7 真实界面视觉对齐 | 未覆盖 | 本轮无已认证的桌面端接入与真实页面 CDP，未执行 `docs/verify-layout.mjs`；按钮与提示行的排版仅由组件渲染树断言覆盖，不代表真实 GUI 已测量 |

执行记录（本地，Node 24.21.0）：`node test/provenance.test.mjs`（20 项）、`acceptance`（30 项）、`runtime`（18 checks）、`host`（321 项）、`gatemode`（10 项）、`subagents`（82 项）、`integration`（33 项）、`client`（243 项）、`install`（17 项）全部通过；`node scripts/stamp-revisions.mjs --check` 输出 `Module revisions verified (6 modules).`；`node --check` 对六个模块与 `docs/verify-layout.mjs` 均通过；`docs/render_images.py` 重新生成 `docs/images/workflow.png`（1600 × 820），S4 卡片按钮文案改为「结束流程」。对照实验：`git archive HEAD` 导出的改动前版本跑 `test/subagents.test.mjs` 为 82 项全过，确认本轮失败均由改动引入而非历史遗留。

## 门禁模式与命令清单（2026-11-21）

需求：用户原文（m00001）「我觉得现在的需求开发的流程有点麻烦了，还要勾选什么权限，这些都不能自动获取权限吗？……最好用户最多点通过就好了」。追问答疑后确认为两部分：门禁能否「没有阻塞项就直接通过」且模式随时可切（m00044）；权限清单应由 S1 分析项目推导，要「适合」而不是过多或过少（m00044）。方案经用户「确认」（m00117）后实施。

方案：
- 流程级字段 `gateMode: 'auto' | 'manual'`，任何阶段可切，fast 档默认 `auto`、strict 档默认 `manual`。自动通过只跳过「点通过」这个动作，**不放开任何权限**：不代替用户勾 shell 授权、不代替用户接受验收方案缺口，判定口径与手动通过共用 `gateValidation`。
- 四处门禁统一走 `awaitGate`（`flowgate_doc` / `flowgate_gate` / `waitReviewGate` / `waitTestGate`）：auto 且 `gateBlockers` 为空则放行并记 `autoPassed`，否则把原因写进 `gateBlockers` 后挂起；挂起期间切模式会以 `mode-changed` 唤醒并重判。
- `scope.commands` 改为从项目推导（`package.json` scripts、测试框架配置、`tsconfig`、`Makefile`），新增可选 `command_sources` 标注来源与对应 AC；`scopeReadiness` 增加过少与过多两侧的检查。
- S4 缺口分类：`excluded`（环境受限）不再算缺口；`rollbackTo` 加打回预算，同一缺口指纹连续退回超过 2 次改回 S1。（2026-11-26 订正：`gapSignature` 后来因取错字段被删除，判据统一到 `lib/ledger.js` 的 `observeStall`，测试侧与评审侧共用；现行行为见 `docs/development.md` 的[打回预算](#打回预算)。）

改动范围：`lib/index.js`（`gateBlockers`、`awaitGate`、`gapSignature`、`projectProfile`、`gateValidation` 的缺口口径、`rollbackTo` 预算、`setGateMode` 接口、`view()` 的 `gateMode` / `gateBlockers` / `autoPassed`、`flowgate_doc` 参数描述与 `flowgate_status` 文案）、`lib/acceptance.js`（`excluded` 状态、`scopeReadiness` 的 `options.commandSources` / `options.project` 与七类风险码）、`lib/client.js`（`GateModeToggle`、门禁卡 `modeBar`、命令来源渲染）、`test/gatemode.test.mjs`（新增 10 条）、`test/host.test.mjs` / `test/integration.test.mjs` / `test/subagents.test.mjs`（夹具改为启动后显式切 manual）、`test/acceptance.test.mjs`（`counts` 补 `excluded`）、`package.json`（`test:gatemode` 并入 `test`）、`docs/development.md`、`docs/verification.md`。

| 验收项 | 状态 | 证据与限制 |
| :--- | :--- | :--- |
| AC-1 fast 档默认自动通过、strict 档默认每步确认 | 通过 | `test/gatemode.test.mjs`「fast 档默认自动通过」断言 `state.gateMode === 'auto'`；「strict 档默认每步确认」断言 `'manual'` |
| AC-2 自动通过下 S1 体检干净直接冻结，不等用户 | 通过 | 同文件「自动通过模式下 S1 体检干净就直接冻结，不等用户」：`flowgate_doc` 直接返回 `decision: 'approve'`、`frozen: true`，`state.stage === 'S2'`、`autoPassed.S1` 存在、`gateBlockers` 为 null |
| AC-3 有阻塞项时停下并说明原因 | 通过 | 同文件「自动通过模式下 S1 有缺口就停下并说明原因」：`commands: []` 时 `gateBlockers.items` 非空且匹配 `/命令\|测试/`，`doc.pending === true`；显式接受缺口后仍可冻结 |
| AC-4 人工核验须在 S4 逐项确认 | 自动化通过 | S1 可自动冻结，S4 收到含有效引用的人工结论后停止自动放行，工作台签认后才可全部通过。见 [FG-23 回归](<#fg-23-s4-人工核验逐项确认03131实机复测待完成>)。 |
| AC-5 自动通过下 S2 快照完整直接进入 S3 | 通过 | 同文件「自动通过模式下 S2 快照完整就直接进入 S3」：`flowgate_gate` 返回 `decision: 'pass'`、`next: 'S3'`，`autoPassed.S2` 存在 |
| AC-6 挂起时切到自动通过当场放行 | 通过 | 同文件「每步确认下挂起，切成自动通过后当场放行」：先切 manual 挂起，`setGateMode auto` 返回 200 后原 `pending` 直接解析为 `frozen: true` |
| AC-7 自动通过因阻塞停下后切回手动仍然等用户 | 通过 | 同文件「自动通过因阻塞项停下后切回每步确认仍然等用户」：切 manual 后 `doc.pending` 仍为 true，用户点批准才冻结 |
| AC-8 非法模式被拒绝、重复设置幂等 | 通过 | 同文件「非法门禁模式被拒绝且不改流程」（409 且模式不变）与「同一模式重复设置是幂等的」 |
| AC-9 缺口口径不再把 excluded 算作缺口 | 通过 | `lib/index.js` 的 `gateValidation` 改为 `unpassedPoints = fail + uncovered`、`gaps = total - pass - excluded`；`lib/acceptance.js` 的 `counts` 增加 `excluded`；`test/acceptance.test.mjs` 断言补 `excluded: 0` |
| AC-10 打回预算生效 | 通过（已演进） | 当轮实现：`lib/index.js` 的 `rollbackTo` 按 `gapSignature` 计数，超过 2 次改写目标阶段并记 `flow.rollback.redirected`；既有「S4 退回」用例仍通过（首次退回仍是 S2）。2026-11-26 订正：`gapSignature` 已删除（它取错字段，见 G20），判据统一为 `lib/ledger.js` 的 `observeStall`，测试侧与评审侧共用、上限 `STALL_LIMIT`（3）；现行行为见 `docs/development.md` 的[打回预算](#打回预算) |
| AC-11 无回归 | 通过 | 逐入口实跑：内容快照 20、验收账本 30、运行版本 18、宿主 349、门禁模式 10、子代理 82、集成 33、客户端 240、安装 17，合计 799 项全通过 |

### 执行环境与方式

本机 `PATH` 里没有 `node` / `npm`，实测用运行时自带可执行文件逐个跑入口：

```
"C:/Users/lenovo/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node.exe" test/<entry>.test.mjs
```

覆盖 `npm test` 当时的全部九个入口（本节是当时的记录，套数以 `npm test` 实际聚合的为准）。`npm run check` 的 `stamp-revisions.mjs --check` 在本机受沙箱限制无法写盘，改为只读计算六个模块的 `moduleSourceRevision`（CRLF→LF 规范化、抹掉 `FLOWGATE_MODULE_REVISION` 字面量后取 sha256）再手工更新字面量，结果与脚本口径一致。

### 已知未通过项

无。过程中修过两处自身写法问题：`test/gatemode.test.mjs` 起初所有用例共用一个工作目录，触发「该工作区已有流程在进行」（这句是当时的旧文案；启动互斥现已改为按会话判定，同目录另开会话不再被挡）；S2 用例的 shell 桩返回空输出，被判定为「git 没正常返回」导致快照不完整、自动通过不生效——补上 `---numstat---` 段后通过。另把 `BROAD_COMMAND` 收窄，`npm run *` 不再算超宽（它只能在 `package.json` scripts 里选，且插件一直支持该前缀通配）。

### 真实视觉未覆盖

`GateModeToggle` 与 `gateBlockers` 原因列表只在客户端渲染断言层面核对（按钮文案、`act('setGateMode')` 载荷、样式字符串），没有在真实 DSH 工作台里加载看过：模式切换条在四个阶段卡片里的实际位置、窄屏换行、阻塞原因多行时的撑高都没在真实宿主里量过。本机没有可用 CDP 接入，按既有约定记为未覆盖。

## 会话内快捷作答 S1 决策问题（2026-11-21）

需求：S1 需求分析阶段 Agent 提问时，会话界面没有快捷回答入口，只能切到左侧栏「流程工作台」的拍板卡片作答。需求原文：「需求分析阶段如果要回答问题，会话界面没有快捷回答的按钮，要加一下，至于怎么加用户体验最好你来决定」。

方案：在 `conversation.input.dock` 的阶段提示里新增 `HintAnswer`，独占整行排在阶段流转按钮下面——点一下选项即提交，需要写自己的答案时展开「其他答案…」，按 `Ctrl/Cmd + Enter` 或「提交答案」提交。按用户确认，点选快捷答案只投递一条 `answer`，不额外发送用户发言（不引入「发送用户消息」依赖，只走既有 `/api/flowgate/action` 通道）。宿主侧协议、`GrillCard` 与门禁语义都不改。

改动范围：`lib/client.js`（新增 `HintAnswer` 与 `waitingWhy`，`HintActions` 尾部挂载回答区，`.fg-hint-answer` 样式系列（任何视口都竖排、选项整行铺满，窄屏不再单独声明），`fg-hint-why` 按 `waitingKind` 分流）、`test/client.test.mjs`（用例 + `grillView` / `answerButtons` 两个辅助）、`docs/development.md`、`README.md`、`docs/verification.md`。

| 验收项 | 状态 | 证据与限制 |
| :--- | :--- | :--- |
| AC-1 dock 渲染回答区，选项与 `pending.options` 一一对应，推荐项用主色并标「（推荐）」 | 通过 | `test/client.test.mjs`「阶段提示：S1 决策问题在 dock 里直接作答，选项与推荐项同源」断言 `.fg-hint-answer` 存在、显示「问：…」与 `context`、两条选项文案带「（推荐）」、`opts[0].props.className` 含 `fg-hint-btn-primary`、`.fg-hint-answer-opt-note` 的文本等于 `tradeoff` 且按钮不再挂 `title`，且 `.fg-hint-actions` 里仍是 `['放弃这次流程']`（既有按钮集合不变）。推荐标记的唯一来源另由「阶段提示：推荐标记只追加一次，标签里不再自带」钉住：夹具标签不带「（推荐）」，断言文案为 `['方案A（推荐）', '方案B']` 且整组文案里「（推荐）」只出现一次；工作台侧对应「工作台拍板卡片：推荐标记是标签后缀，不再是独立徽标」 |
| AC-2 点选项只投递一次 `answer`，载荷为 `{choiceIndex, customText: ''}` | 通过 | 同文件「点一下快捷答案只投递一次 answer」断言 `posted.length === 1`、`action === 'answer'`、`payload` 深等于 `{ choiceIndex: 1, customText: '' }` |
| AC-3 允许自定义时可提交 `{choiceIndex: -1, customText}`，`allowCustom === false` 时完全不出现自定义入口 | 通过 | 同文件「自定义答案 Ctrl+Enter 与按钮同源，禁用时不出现入口」：空草稿时「提交答案」`disabled`，填入后 `Ctrl+Enter` 返回 1 并提交 `{ choiceIndex: -1, customText: '按我的方案来' }`；`allowCustom: false` 时既无「其他答案…」也无 `textarea` |
| AC-4 在飞时按钮置灰显示「提交中…」，失败给出可读报错 | 通过 | 同文件「提交中锁住答案按钮，失败给出可读报错」：`fetch` 替身挂起后 `posted.length` 保持 1、选项与「提交答案」`disabled`、出现「提交中…」；返回 500 `{error: '宿主正忙，请稍后再试'}` 后出现 `.fg-hint-err` 且 `role === 'alert'` |
| AC-5 问题被答掉后回答区随轮询消失，不残留答案按钮 | 通过 | 同文件「问题被答掉后回答区随轮询消失，不残留答案按钮」：把 `grill.pending` 置空并等过一轮 1.5 秒轮询后 `.fg-hint-answer` 为 `null` |
| AC-6 等待说明按 `waitingKind` 分流，`doc` / `gate` 保持原文 | 通过 | 同文件「等待说明按 waitingKind 分流，只有可作答时才指向快捷答案」断言四种文案：可作答的 `answer` 为「点上面的快捷答案，或到「流程工作台」回答」、不可作答的 `answer` 为「到左侧栏「流程工作台」回答这个问题」、`doc` 与 `gate` 仍为「在左侧栏「流程工作台」确认后才继续」 |
| AC-7 回答区选项在任何视口都竖排、整行铺满，不改 dock 宽度契约 | 通过 | 同文件「阶段提示：回答区选项在任何视口都竖排、整行铺满（样式契约）」对样式文本断言 `.fg-hint-answer` 含 `grid-column: 1 / -1`、`display: flex`、`flex-wrap: wrap`，`.fg-hint-answer-opts` 含 `display: flex`、`flex-direction: column`、`width: 100%`，且该规则不含 `flex-wrap: wrap`；`.fg-hint-answer-opts > button` 含 `text-align: left`、`width: 100%`；`.fg-hint-answer-custom` 含 `flex: 1 1 100%`；`@media (max-width: 640px)` 块内不再声明 `.fg-hint-answer-opts`（宽窄屏行为一致）；逐行断言 `.fg-hint-answer*` 规则里没有 `width: <像素>px`；`.fg-hint` 的 `width` / `max-width` calc 公式原样保留 |
| AC-8 无回归 | 通过 | 九个入口逐个实跑：内容快照 20、验收账本 35、运行版本 18、宿主 318、门禁模式 10、子代理 74、集成 33、客户端 235、安装 17，合计 760 项全通过。语法与指纹：`stamp-revisions.mjs --check` 输出 `Module revisions verified (7 modules).`（`lib/index.js` 的 `FLOWGATE_MODULE_REVISION` 已重算为 `cb0d82f7c46e3460f844ad4252ff1632d29304e1c4ecd8df260219f8fe5b1125`），`lib/index.js` 与 `lib/client.js` 的 `node --check` 均通过。既有「阶段提示」用例只改样式契约一条，新增 3 条全通过 |

### 执行环境与方式

本机 `PATH` 里没有 `node` / `npm`，`npm test` 与 `npm run check` 无法直接执行。实测是用运行时自带的可执行文件逐个跑同一批入口：

```
"C:/Users/lenovo/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node.exe" test/<entry>.test.mjs
```

覆盖 `npm test` 当时的全部八个入口，外加 `stamp-revisions.mjs --check` 与七个文件的 `node --check`——这是本节记录时 `npm run check` 的全部内容，现已改为 `scripts/check-syntax.mjs` 按目录展开。命令语义与 npm 脚本一致，但**不是**通过 `npm` 发起的：npm 脚本自己的环境变量与钩子未参与。

### 已知未通过项

无。首次实跑时 AC-3 那条用例失败过一次（`FAIL 阶段提示：自定义答案 Ctrl+Enter 与按钮同源，禁用时不出现入口 → 找不到按钮：其他答案…`）：断言「按钮不存在」时误用了 `buttonByText`，而它在找不到时会自己抛错，于是 `allowCustom: false` 分支永远过不了。改成用 `buttons(tree).some(...) === false` 直接找，重跑后 239 项全通过（之后又补了第 8 条用例，现为 240 项，见下方「评审后修复」）。这是用例本身的写法错误，不是实现缺陷——但它恰好说明测试阶段的价值：S2 / S3 阶段把这一条记成「静态核对无误」时，那个断言其实是错的。

### 真实视觉未覆盖

dock 回答区只在组件树与样式字符串层面核对（文案、`disabled` 状态、提交载荷、CSS 声明），没有在真实 DSH 会话界面里加载量过——整行铺满是否与输入框对齐、窄屏竖排的换行位置、长选项（≤120 字符）与长问题（≤500 字符）的实际折行都没在真实宿主里看过。本机没有可用的 CDP 接入或插件诊断通道，按既有约定记为未覆盖。

### 评审后修复（2026-11-21）

S3 评审留下 6 条非阻塞发现，其中两条是实现缺陷，按用户「直接改」的授权在流程结项后修掉；另外四条是测试写法与既有模式延伸，保持原样。

| 缺陷 | 位置 | 修法 | 验证 |
| :--- | :--- | :--- | :--- |
| 取舍说明只挂在 `title` 上，触屏、键盘与读屏都拿不到，而它正是「点之前判断选哪个」的唯一依据 | `lib/client.js` 选项按钮 | 取舍改成选项按钮里的第二行 `.fg-hint-answer-opt-note`，按钮内部改为 `display: flex; flex-direction: column`，去掉 `title`；推荐项副行用前景色并降透明度 | AC-1 用例改为断言 `.fg-hint-answer-opt-label` / `.fg-hint-answer-opt-note` 的文本，并断言按钮不再挂 `title` |
| 换问题时只重置草稿、展开态与报错，`busy` 与 `sending.current` 不重置；旧问题还在飞时换上新问题，新问题的按钮会被锁死 | `lib/client.js` `HintAnswer` 的 `useEffect([questionId])` | 一并清 `busy` 与 `sending`；另加 `asking` ref，回包晚到而题目已换时直接返回，不拿上一道题的结果改这一道的状态 | 新增用例「阶段提示：换问题不继承上一条的提交态与回包」：旧请求挂在 `fetch` 替身上时把 `pending.id` 换成新问题，断言「提交中…」消失、按钮恢复可点；旧回包随后才到时断言不出现 `.fg-hint-err`、按钮仍可点。`test/client.test.mjs` 240 项全通过 |

修完重跑八个入口，合计 789 项全通过（内容快照 20、验收账本 30、运行版本 18、宿主 349、子代理 82、集成 33、客户端 240、安装 17），`stamp-revisions.mjs --check` 仍输出 `Module revisions verified (6 modules).`。文档同步改了 `docs/development.md`（取舍不再挂 `title`）与 `README.md`（不用悬停也能比较）。

## 冻结前验收方案体检（2026-11-21）

需求：冻结 scope 与验收方法、验证命令之间缺少一致性检查。AC 可以声明「集成测试」而 scope 里既没有测试文件也没有测试命令，验证步骤可以点名 scope 之外的文件，视觉验收可以完全不写怎么量——这些在 S1 都能静态看出苗头，但当时没人拦。等 S4 交证据时才暴露「方法对不上证据」，只剩两条路：带缺口结项，或整轮退回重做。

改动范围：`lib/acceptance.js`（新增 `scopeReadiness` 与 `scopeCovers` / `procedureOutsideScope` 两个内部函数，`TEST_FILE` / `TEST_COMMAND` / `MEASURE_HINT` / `PATH_HINT` 常量）、`lib/index.js`（`flowgate_doc` 提交时体检、`decideDoc` 冻结前重算并要求 `acceptScopeRisks`（原因可选）、`scope.risks_accepted` 事件、视图 `doc.pendingScopeRisks` 与顶层 `scopeRisksAccepted`、`flowgate_status` 摘要、`pendingScopeRisks` 流程字段）、`lib/client.js`（`DocGate` 的缺口确认区与两步批准、`ScopeBlock` 的「验收方案缺口」区块）、`test/acceptance.test.mjs`、`test/host.test.mjs`、`test/client.test.mjs`、`test/integration.test.mjs`、`docs/development.md`。

| 验收项 | 状态 | 证据与限制 |
| :--- | :--- | :--- |
| AC-1 验收标准缺 `id` 或 `id` 重复直接拒收 | 通过 | `test/acceptance.test.mjs`「id 缺失或重复是硬阻塞，不是风险」断言 `blockers` 依次为 `['missing-id','duplicate-id']`；`flowgate_doc` 提交时 `blockers` 非空即抛错，不进入待批准状态 |
| AC-2 声明可执行验证却没有测试命令时给出缺口 | 通过 | 同文件「冻结前的验收方案体检：集成验收缺测试文件与命令时给出缺口，不拦截」断言 `risks` 的 `code` 依次为 `['no-test-command','integration-without-test-file']`；「清单里已经有测试文件时不再报『没有测试文件』」与「补全命令与测试文件后体检无缺口」两条反向用例证明它不会一律报缺口 |
| AC-3 验证步骤点名 scope 之外的文件时给出缺口 | 通过 | 同文件「验证步骤点名 scope 外的文件时给出缺口…」：`procedure` 提到 `test/fixtures/session.ts` 而 scope 只含 `test/host.test.mjs` 时报 `procedure-file-outside-scope`，把 `test/` 加进 scope 后缺口消失；`manual` 方法不被误伤。目录级覆盖算覆盖，所以列了 `test/` 就不再逐文件报 |
| AC-4 视觉验收没写测量方式时给出缺口 | 通过 | 同文件「视觉验收没写测量方式时给出缺口，写了就不再提示」：`method: 'visual'` 且 `procedure` 不含测量类词汇时报 `visual-without-measurement`，写上 `getBoundingClientRect` 后消失 |
| AC-5 有缺口不能一键冻结，必须显式接受 | 通过 | `test/host.test.mjs` 的 `sess-scope-risk` 组：只带 `decision: 'approve'` 返回 409 并匹配 `/验收方案缺口/` 与 `/acceptScopeRisks/`；带 `acceptScopeRisks: true` 后 200（原因改为可选，见本节末尾的后续调整） |
| AC-6 接受结果落盘且可追溯 | 通过 | 同组断言 `scope.data.scope_risks.accepted === true`、`scopeRisksAccepted.accepted === true`、`flows.jsonl` 有 `scope.risks_accepted` 事件（带 `codes` / `acs` / `decision`），`flowgate_status` 摘要含「验收方案缺口（用户已明确接受 1 条）」与「S4 仍严格按每条验收标准声明的方法核验证据」；用户主动写原因时另有「用户补充的接受原因：…」 |
| AC-7 工作台在批准前摊开缺口，不让人盲签 | 通过 | `test/client.test.mjs` 的 S1 组：主按钮变「批准并冻结 scope（需确认缺口）」，点它只展开确认区（`posted.length === 0`），确认按钮直接可用且确认区内没有任何「接受原因」输入框，点它提交 `acceptScopeRisks: true` 且不带 `scopeRiskNote`；取消后回到普通入口且缺口仍摆着。S2 组断言冻结后显示「验收方案缺口（用户已接受）」 |
| AC-8 补上缺口后可以直接冻结，不残留旧缺口 | 通过 | `test/host.test.mjs` 同组最后一条：退回 S1 把 `test/fixtures/session.ts` 加进 scope 后 `pendingScopeRisks` 为空，`decision: 'approve'` 不带任何额外字段即 200，且 `scope_risks` 为 `undefined` |
| AC-9 无回归 | 通过 | 八个测试入口整组通过：内容快照 20、验收账本 30、运行版本 18、宿主 350、子代理 82、集成 33、客户端 232、安装 17，合计 782 项；`scripts/stamp-revisions.mjs --check` 输出 `Module revisions verified (6 modules).` |

### 后续调整：接受原因改为可选（2026-11-21）

按用户要求去掉两处必填的「接受原因」输入框（验收方案缺口确认区、例外结项确认区）：接受靠「看清清单再点确认」这个动作区分，不再靠用户打一段字。后端同步删除两道必填校验（`decideDoc` 的 `scopeRiskNote`、`gateValidation` 的 `acceptanceNote`），`scope.data.scope_risks.note`、`gate.gapAcceptance.note`、`scope.risks_accepted` 事件的 `note` 与 `flow.closure.note` 都改为「用户写了才出现」，不再留「未填写」占位；展示文案统一为「用户补充的接受原因：…」。

验证：`test/client.test.mjs` 两条用例改为断言确认按钮直接可用、确认区内无 `textarea`、提交载荷不带 `scopeRiskNote` / `acceptanceNote`；`test/host.test.mjs` 的 `sess-scope-risk` 组改为「带 `acceptScopeRisks: true` 即 200 且 `note` 为 `undefined`」，并新增「用户主动写的接受原因仍会随缺口一起落盘」；八个入口合计 782 项通过。

### 已知未通过项

无。

### 真实视觉未覆盖

`DocGate` 的缺口确认区、`ScopeBlock` 的缺口区块都只在组件树层面核对（文案、disabled 状态、提交的 payload），没有在真实 DSH 工作台里加载看过。缺口的四种风险各自都有单测与宿主测试，但「真实模型写出一个既有测试文件又有测试命令、验证步骤却不越界的 scope」这条干净路径没有端到端跑过——本机 `.dsh-flowgate/flows` 里没有任何流程记录过 `scope_risks`，因为这条体检是本次新加的，历史数据全在它之前。

## 评审子代理读取口径与并行读取记账（2026-11-21）

需求：核查「评审子代理读取能力与提示不一致」——提示要求子代理直接调用 `tools.ops_read_files`，但该工具在按需 SDK 环境里可能尚未加载；历史评审报告记录过 `TypeError: tools.ops_read_files is not a function`，子代理没读源码却提交 `verdict: pass`、空 findings；测试夹具预置了该工具，没有模拟真实加载。要求提示改用默认可用的读取工具或给出按需加载路径，保持只读守卫边界，读取失败或未检查目标文件时角度必须标未完成 / 未覆盖，不得因 findings 为空判通过。

核查结论：提示与降级路径已由提交 `ad26580`（2026-11-21 01:19）修掉——提示改为「优先直接使用默认可用的 `read`」，`readAttempts` 采集实际读过的路径，`runAngle` 在读取失败、缺痕迹、内容证据对不上时一律降级成 `uncovered`，S3 门禁随之拒绝通过。本轮补的是同一族里的一个残留缺陷：`childDenial` 记录读取痕迹时只调 `parseSingleToolCall`，`Promise.all` 并行读取（提示词明确鼓励的写法）不会被记账，`runAngle` 的 `attempted.has(file)` 校验会把「并行读到了」误判成「没尝试读」，把本该通过的角度降级成未覆盖。

改动范围：`lib/index.js`（新增 `recordReadAttempts`，同时处理单调用与 `Promise.all` 并行调用；`childDenial` 改为调用它；`anglePrompt` / `directionPrompt` 补 `ops_*` 默认未加载与 `ops_load_sdk` 的自救路径；`shellDenial` 与 `runCodeDenial` 的拒绝文案把 `ops_read_files` 改成 `read`）、`test/subagents.test.mjs`、`docs/development.md`。

| 验收项 | 状态 | 证据与限制 |
| :--- | :--- | :--- |
| AC-1 `Promise.all` 并行读取也计入读取痕迹 | 通过 | `test/subagents.test.mjs` 的「并行读取也算读过：Promise.all 读到目标文件后不判未覆盖」：子代理用 `return await Promise.all([tools.read({...session.ts}), tools.read({...other.ts})])` 读取，断言该角度 `coverage !== 'uncovered'` 且评审门禁能推进到 S4。反向验证：把 `recordReadAttempts` 里的 `parseParallelCalls` 分支临时改成 `null`，该用例立刻失败，说明新用例真的卡住了这个缺陷 |
| AC-2 并行读取没碰到目标文件时仍判未覆盖 | 通过 | 同文件「并行读取没碰到目标文件时仍判未覆盖」：并行只读 `other.ts` 与 `third.ts`，报告却声称检查了 `session.ts`，断言角度 `coverage === 'uncovered'` 且 `verdict !== 'pass'`，门禁 `pass` 请求返回 409 并匹配 `/读取失败|未检查/`。记账放宽不等于放水：读过的文件才算读过 |
| AC-3 提示给出按需加载路径 | 通过 | 「初始 SDK 未加载 ops_read_files：默认 read 与按需加载均通过只读守卫」新增两条断言 `/先调 ops_load_sdk/` 与 `/下一轮才能用/`；同一用例还断言 `ops_load_sdk({tools:['write_file']})` 被拒、加载后 `ops_read_files` 可用 |
| AC-4 提示不再要求直接调用未加载的工具 | 通过 | 既有断言 `doesNotMatch(/直接调用 tools\.ops_read_files/)`；`lib/index.js` 全文 grep 不到「直接调用 tools.ops_read_files」，两处拒绝文案也不再点名 `ops_read_files` |
| AC-5 读取失败或未检查目标文件不得生成评审通过 | 通过 | 既有六种失败形态（读取失败、读取失败且报告谎称已读、读取成功但报告遗漏内容证据、未读取目标文件、子代理主动报告未覆盖、报告伪称已读取但无调用）全部断言 `coverage === 'uncovered'` 且 `verdict !== 'pass'`，门禁 `pass` 返回 409 |
| AC-6 初始 SDK 不含 `ops_read_files` 时仍能完成授权读取 | 通过 | `test/integration.test.mjs` 断言 `sdk.ops_read_files === undefined`（初始不预加载）；`test/subagents.test.mjs` 的夹具在未加载时抛 `TypeError('tools.ops_read_files is not a function')`，复现真实失败形态而不是预置成功 |
| AC-7 无回归 | 通过 | 八个测试入口整组通过：内容快照 20、验收账本 24、运行版本 18、宿主 343、子代理 82、集成 33、客户端 226、安装 17，合计 763 项；`scripts/stamp-revisions.mjs --check` 输出 `Module revisions verified (6 modules).` |

### 已知未通过项

无。

### 真实视觉未覆盖

本轮改动集中在提示词与守卫判定，没有界面改动。未在真实模型驱动下端到端跑通「并行读取 → 角度通过 → S3 门禁通过」这条路径，验证只到组件与宿主黑盒层面。本机 `.dsh-flowgate/flows` 里 7 个有评审记录的流程，每个角度的 `checkedFiles` 都是 0，且评审时间全部早于 `ad26580`（2026-11-21 01:19），无法用真实数据证明修复后的读取痕迹确实落盘；唯一一条读取相关痕迹是 `f_b838f9eb-b9a` 的「正确性」角度记录了 `子代理未正常结束（error）`，它被降级成 `advisory` 而没有变成 `pass`，说明降级路径在真实数据里生效过一次。
## 例外结项与正常验收的状态语义分离（2026-11-21）

需求：最近多次流程以「带缺口」方式结束，AC 大量未覆盖、几乎没有通过，但结项逻辑仍然写 `gate.passed` 与 `flow.finished`；工作台门禁按钮与 dock 快捷按钮点击时自动附带 `acceptUncovered: true`，接受说明可以为空；另有流程测试提交 `failed: 0`，而 AC 实际是 0 通过 / 3 未覆盖（`failed` 只统计测试要点里的失败项）。要求把「测试要点失败数」「AC 通过/失败/未覆盖数」「流程结束方式」分开统计与展示，带缺口结项要独立确认、列出缺口、记录接受原因，不得在汇总、按钮或对外状态中等同于全部验收通过，同时保留用户接受风险并结束流程的能力。

改动范围：`lib/index.js`（`gateValidation` 的 `acceptUncovered` 与 `acceptanceNote` 双门槛、新增 `countPointResults` / `gapSentence` / `closureSentence`、`passGate` 的三分阶段记录与 `flow.closure`、`gate.accepted_with_gaps` 事件、视图 `closure` 字段、`flowgate_status` 摘要与 `hubFlowSummary`）、`lib/client.js`（新增 `gapLedger` / `CLOSURE_TEXT` / `closureOf`、门禁卡的验收账本行与「例外结项确认」两步流程、结束态徽标与缺口明细、dock 不再一键结束、`.fg-warn` 样式）、`test/host.test.mjs`、`test/client.test.mjs`、`test/integration.test.mjs`、`test/subagents.test.mjs`、`docs/development.md`。

| 验收项 | 状态 | 证据与限制 |
| :--- | :--- | :--- |
| AC-1 全部通过时仍是一步结束，且不发送例外许可 | 通过 | `test/client.test.mjs` 的「S4全部通过时沿用原按钮且不发送例外许可」：点「验收通过，结束流程」后 `payload.acceptUncovered === undefined`。`test/host.test.mjs` 的既有门禁用例断言 `acceptanceDecision.status === 'passed'`、`gate.passed` 事件、`flow.closure.kind === 'passed'` |
| AC-2 存在未覆盖项时不得读作全部通过 | 通过 | 客户端「S4未全通过时使用明确结束文案，两步确认后才提交例外说明」断言没有「验收通过，结束流程」按钮、主按钮为「接受未覆盖并结束（需确认）」；「流程以带缺口方式结束后，门禁卡显示缺口而不是绿色已完成」断言结束态门禁卡文案不含「流程已结束」与「已完成」，只报「带缺口结束」与缺口明细 |
| AC-3 存在未通过项时缺口逐条列出且原因必填 | 通过 | 「S4 点例外按钮先展开缺口清单，不直接投递」：第一次点击 `posted.length === 0`，展开「这些项目不会被标记为通过」「未通过的测试要点（2 个）」并逐条列出方向 · 要点 · 状态，未填原因时确认按钮 `disabled === true`；「S4 写明接受原因后才提交带缺口结项」断言 `acceptanceNote` 原样提交。宿主侧 `gateValidation` 对空白原因返回 409（`test/host.test.mjs` 的 `acceptanceNote` 相关用例、`test/integration.test.mjs` 的接受例外用例） |
| AC-4 测试要点 `failed: 0` 但 AC 零通过时两套账分别显示 | 通过 | 「测试要点 failed: 0 但 AC 一条没过时，两套账分别显示」：断言「验收标准：通过 0 · 未通过 0 · 未覆盖 3 · 待验证 0（共 3 条）」与「测试要点：通过 0 · 失败 0 · 未覆盖 1 · 环境受限 0（共 1 个）」同时出现，且不提供「验收通过，结束流程」 |
| AC-5 快捷入口不能绕开例外确认 | 通过 | 「阶段提示：放弃要两次确认，S4 带缺口时不提供一键结束」：dock 不渲染「接受未通过项并结束」与「接受未覆盖并结束」，只留「退回开发修复」，并给出「验收标准通过 0 / 1」与「带缺口结束要在『出口门禁』里看清缺口并写明原因」，且不投递任何请求 |
| AC-6 持久化状态与事件区分结束方式 | 通过 | `test/host.test.mjs` 与 `test/integration.test.mjs` 的例外结项用例断言 `acceptanceDecision.status === 'accepted-with-gaps'`、`flow.closure.kind === 'accepted_with_gaps'`、阶段 `gate: 'accepted_with_gaps'` 与 `gate.accepted_with_gaps` 事件；`test/integration.test.mjs` 的 flows.jsonl 事件用例确认事件类型与 `closure` 字段落盘 |
| AC-7 无回归 | 通过 | 八个测试入口整组退出码 0：内容快照 20、验收账本 24、运行版本 18、宿主 343、子代理 80、集成 33、客户端 226、安装 17，合计 761 项；`scripts/stamp-revisions.mjs --check` 输出 `Module revisions verified (6 modules).`，八个文件 `node --check` 通过 |

### 已知未通过项

无。

### 真实视觉未覆盖

门禁卡的「验收账本」行、「例外结项确认」区块与结束态「带缺口结束」徽标只在 `test/client.test.mjs` 的组件树层面核对文案、置灰与提交载荷，未在真实 DSH 工作台加载确认排版（尤其缺口清单较长时的换行与高度）；`.fg-warn` 只用了主题里已定义的 `state-warn-secondary` / `state-warn-label`，实际观感未取色测量。宿主侧的三分结束方式均有直接断言，但未在真实模型驱动的一次完整流程里端到端跑通「展开缺口 → 填原因 → 结束」这条路径。

## 只读边界放宽与例外入口（2026-11-21）

> 本节 AC-1 记录的「方向级写权限声明」已在后续轮次整体移除：`shellGrant` / `writeGrants` / `needsWrite` / `directionWriteDeclared` 四个字段与 `toggleShellGrant` / `toggleWriteGrant` / `declareDirectionWrite` 三个动作都已删除，见下文「权限勾选退场：命令清单是唯一通道（2026-11-22）」。AC-1 保留为当时的记录，不代表现在还能这样做。

需求：把「命令执行范围限制」放宽到不阻碍评审与测试，同时不放弃默认拒绝。六条：内置测试方向可声明写权限；只读子代理可用只读 Git；scope 命令清单的无效条目在 S1 就报错；已授权命令放行 `2>&1` / `| tail` 这类无害收尾；只读子代理的 `run_code` 允许 `Promise.all` 并行只读；未登记的只读工具可由用户声明豁免。

改动范围：`lib/index.js`（`SHELL_HARMLESS_SUFFIX` 与 `stripHarmlessSuffixes`、`SHELL_READONLY` 的 Git 分支、`readonlyDenial` 的 shell 与 `run_code` 分支、`PARALLEL_CALL` / `parseParallelCalls`、`normalizePendingScope` 的 `commandErrors`、`TOOL_ALLOW_*` / `normalizeToolAllowlist` / `isToolAllowlisted`、`declareDirectionWrite` / `setToolAllowlist` 动作与视图字段 `writeDeclared` / `toolAllowlist`）、`lib/client.js`（内置方向的写权限声明与撤销入口、「只读豁免」设置组）、`test/host.test.mjs`、`test/client.test.mjs`、`test/subagents.test.mjs`、`test/integration.test.mjs`、`README.md`、`docs/development.md`。

| 验收项 | 状态 | 证据与限制 |
| :--- | :--- | :--- |
| AC-1 内置方向可声明写权限，撤销时连带撤销授权 | 通过 | `test/host.test.mjs` 的「内置方向也能声明写权限并在撤销时连带撤回授权」：`declareDirectionWrite` 后 `needsWrite === true`，`toggleWriteGrant` 后 `writeGrants` 含该 id，撤销声明后不再包含；未知 id 返回 409。`test/host.test.mjs` 另断言声明同时进入 `stageConfigs.S4.catalog`（设置弹窗读的是这份目录，不是 `directions`，两处不同步时界面看不出声明已生效）。`test/client.test.mjs` 覆盖声明入口是按钮而非勾选框（勾选框的 `checked` 写死会表现为「勾不动」）、点击提交 `enabled: true`、目录滞后时按 `view.directions` 实时状态渲染、面板直接显示流程里的原始声明列表（`directionWriteDeclared`），以及按钮「撤销写权限声明」提交的 `enabled: false` |
| AC-2 只读子代理可用只读 Git，写 Git 仍拒 | 通过 | `test/subagents.test.mjs` 的「最终守卫默认拒绝未知、写入、任意 JS 与后台任务」断言 `git diff --stat` / `git status` / `git log --oneline -5` 放行；`test/integration.test.mjs` 的 AC-4 用例断言 `git push` / `git commit` / `git checkout` / `git diff \| tee out.txt` / `node -e` 仍拒 |
| AC-3 scope 命令清单的无效条目在提交时报错 | 通过 | `test/host.test.mjs` 的「无法生效的命令条目在提交时就拒绝，不留待批准文档」：空条目、超 300 字、含解释器内联、超 20 条四类均 `assert.rejects`，且失败后 `stage === 'S1'`、`doc.pending === false` |
| AC-4 无害输出后缀放行，真管道仍拒 | 通过 | `test/host.test.mjs` 的「无害输出后缀不算逃逸，剥掉后缀后仍按原命令判定」：`npm test 2>&1` / `npm test \| tail -n 20` / `npm test > /dev/null` 放行；`npm publish 2>&1` / `npm test \| rm -rf src` / `npm test 2>&1; touch x` 仍拒 |
| AC-5 子代理 `run_code` 支持 `Promise.all` 并行只读 | 通过 | `test/subagents.test.mjs` 允许单行与多行两种 `Promise.all` 形状；拒绝夹写工具、夹 `run_code`、非严格 JSON、`.then` 链、先赋值再 `return` 五种形状 |
| AC-6 未登记只读工具可由用户声明豁免，写工具与 shell 不可豁免 | 通过 | `test/host.test.mjs` 的「未登记工具默认拒，用户声明只读后放行」：`unlag_refresh` 默认拒、声明后放行；`write` 仍按 scope 判（S2 写 scope 内放行、越界拒）；S1 声明 `str_replace_editor` 仍拒；`ops_bash` 带豁免跑 `npm publish` 仍拒。`setToolAllowlist` 对 `write` / `ops_bash` / `run_code` / 非法名字返回 409，重复项去重后存一条。`test/client.test.mjs` 覆盖「只读豁免」面板的文案、初值与按行提交 |
| AC-7 无回归 | 通过 | 八个测试入口整组退出码 0：内容快照 20、验收账本 24、运行版本 18、宿主 343、子代理 80、集成 33、客户端 226、安装 17，合计 761 项；`scripts/stamp-revisions.mjs --check` 输出 `Module revisions verified (6 modules).`，八个文件 `node --check` 通过 |

### 已知未通过项

无。

### 真实视觉未覆盖

客户端新增的「撤销写权限声明」按钮与「只读豁免」设置组只在 `test/client.test.mjs` 的组件树层面核对文案、初值与提交载荷，未在真实 DSH 工作台加载验证，不构成真实视觉通过证据。宿主侧的六条判定均有直接断言，但未在真实模型驱动的一次完整流程里端到端跑通。

真机反馈一条已修：用户点「声明该方向需要写权限」时看不到任何反应。原因是该入口原本是 `checked: false` 写死的勾选框，提交成功后同一行立刻换成「已声明」状态，视觉上等于勾上就弹回；数据其实已经写入（`directionWriteDeclared` 与 `write.declared` 事件都在）。现改为按钮，并在非 S4 阶段不再摆灰着的「授权执行变更性命令」勾选框，只报「已声明需要写权限」状态。

真机反馈第二条已修（更深的一层）：改完按钮后用户仍报「点了没反应也不消失」。真正原因在读取侧——设置弹窗读的是视图的 `stageConfigs.S4.catalog`，而该字段由裸 `stageConfig` 生成，没有合并 `flow.directionWriteDeclared`；只有 `view.directions` 与 `view.directionCatalog` 走了 `withDirectionWriteDeclared`。于是声明确实写进了流程（`f_08a11e91-55a` 的 `directionWriteDeclared: ["smoke"]` 与 `write.declared` 事件都在），弹窗那一行却永远显示「未声明」。修复：`lib/index.js:2428` 起 S4 的 `catalog` 与 `items` 都套 `withDirectionWriteDeclared`；`lib/client.js` 的目录映射同时合并 `needsWrite` / `writeDeclared`；并在「测试方向」面板顶部直接显示 `directionWriteDeclared` 原始列表，让用户能分清「数据没写进去」与「界面没刷新」。修复后客户端 223 项、全量 758 项通过，仍需用户在重启后的工作台重新点一次确认。

## dock 阶段流转按钮（2026-11-20）

需求：输入框上方那一行（dock）要按当前阶段给出各自的流转按钮，文案与置灰样式跟左侧栏「流程工作台」一致；需求分析（S1）一旦开始，「开始需求分析」入口必须消失；流程开始后常驻的只能是结束入口；四个阶段可查看与可操作的按钮各不相同。

改动范围：`lib/client.js`（新增 `HintActions` 组件与 `.fg-hint-actions` / `.fg-hint-btn` 系列样式，dock 渲染段改为按流程状态分流）、`test/client.test.mjs`（改写与新行为冲突的旧断言，新增五条）。`lib/index.js` 未改：dock 只复用了既有的 `act()` 与 `finalGateLabel()`，没有新增宿主接口。

| 验收项 | 状态 | 证据与限制 |
| :--- | :--- | :--- |
| AC-1 活动流程时不再出现启动入口 | 通过 | `test/client.test.mjs` 的「阶段提示：工作区摘要优先…」断言按钮数 0 且没有「开始需求分析」；「阶段提示：没有流程、已结束或已放弃时仅保留快捷入口」保证无流程时入口仍在 |
| AC-2 S1 只在文档待裁决时给三键 | 通过 | 「阶段提示：dock 给出本阶段的流转按钮，四个阶段各不相同」断言 S1 为「批准并冻结 scope / 修改需求 / 跳过评审，直接开发 / 放弃这次流程」；「S1 未交文档只留放弃」覆盖 `doc.pending` 为假的情形 |
| AC-3 S2 三键与就绪态 | 通过 | 同上用例断言 S2 按钮集合；「流转按钮的置灰与门禁就绪同源」分别覆盖未就绪（disabled 为真）、`waiting` 为真、`gate.pending` 为真三种情形，并断言「回到需求分析调整 scope」带危险色 class、主按钮带主色 class |
| AC-4 S3 有 scope 外发现时先让回需求分析 | 通过 | 「S1 未交文档只留放弃，S3 有 scope 外发现时先让回需求分析」断言追加按钮的位置在「退回开发修复」之前，且同时显示越界原因和数量 |
| AC-5 S4 主按钮取 `finalGateLabel`；有缺口时 dock 不给一键例外结束 | 通过（口径已更新） | 原断言为「点击『接受未通过项并结束』后 `payload.acceptUncovered === true`」。该行为已按「例外结项与正常验收的状态语义分离」改掉：dock 在有缺口时不再提供例外结束按钮，只保留「退回开发修复」并指向出口门禁。现断言见「阶段提示：放弃要两次确认，S4 带缺口时不提供一键结束」 |
| AC-6 结束流程入口常驻且需两次确认 | 通过 | 同一用例断言首次点击不发请求、`再想想` 回到原按钮、确认后投递 `cancel` 且带 `reason`；「投递失败要留下可诊断的错误行」验证 HTTP 500 时出现 `role=alert` 与宿主错误文案 |
| AC-7 四阶段按钮集合两两不同 | 通过 | 「dock 给出本阶段的流转按钮，四个阶段各不相同」用 `Set` 比对四组文案；无效 stage 的按钮兜底与工作台一致 |
| AC-8 新增按钮不破坏 dock 宽度契约 | 未覆盖真实视觉 | `.fg-hint` 的 `width` / `max-width` 公式未改，既有「阶段提示样式：沿用宿主宽度变量和居中规则」仍通过；按钮组自带 `flex-wrap: wrap` 与 `min-width: 0`，文字可换行 |
| AC-9 无回归 | 部分通过 | `node test/client.test.mjs` 203 项全通过；`npm run check`（当时是六模块版本标记 + 七个文件语法检查）退出码 0；`npm test` 在 `test/provenance.test.mjs` 的既有用例 14「external directory junction is rejected before reading its target」上失败，见下 |

### 已知未通过项

`npm test` 三次均在 `test/provenance.test.mjs` 的 junction 用例（`external directory junction is rejected before reading its target`）失败，首轮报错 `ENOTEMPTY: directory not empty, rmdir 'C:\\Users\\lonsdor\\AppData\\Local\\Temp\\dsh-U05QNJ\\flowgate-provenance-jemCK5\\workspace'`，抛出点在该文件 `fixture` 收尾的 `fs.rmSync(home, { recursive: true, force: true })`。该文件与本轮 dock 改动无关（`lib/client.js` 未被它引入），是 junction 用例清理临时目录时的 Windows 竞态；其余 19 项在该文件内通过，后续七组测试因 `npm test` 用 `&&` 串联而未执行。本轮未修该文件（不在冻结 scope 内），如实记为未通过。此后在 Windows + node v26.13.1 环境复测，九套测试逐套通过、`npm test` 退出码 0，本条未复现；报错信息中的用户目录属于旧验证环境。

### 真实视觉未覆盖

当前验证环境没有可用的已认证桌面页面接入或 CDP，无法采集真实参照矩形，未启动浏览器或新服务，也未用 file 预览代替。AC-8 的宽度契约只按静态 CSS 断言与既有用例核对，不构成真实视觉通过证据。

## 本轮证据契约与布局脚本验证（2026-11-19）

本轮分别记录实现、验证、运行生效，不能用其中一项替代另一项。已使用捆绑 Node 的绝对路径执行标准测试清单的全部八组测试：内容快照 20、验收账本 24、运行版本 18、宿主 299、子代理 71、集成 33、客户端 190、安装契约 17，合计 672 项通过；另有七个生产与诊断文件语法检查、六模块版本标记核验及下表脚本自检通过。标准包管理器入口因宿主 Windows 子进程 PATH 找不到 `node` 未能直接运行，以上结果来自同一清单逐组执行，未把启动失败计作通过。最终差异复核补上的硬上限省略项严重度边界回归已纳入宿主 299 项并通过，以下记录布局脚本的具体范围。

| 层次 | 状态 | 证据与限制 |
| :--- | :--- | :--- |
| 文档与取证脚本实现 | 已完成 | 使用指南、开发契约与变更记录说明内容哈希整轮失效、逐 AC 证据、MINOR 独立计数、退回清单、运行版本核对和真实视觉未覆盖口径 |
| 脚本语法 | 通过 | 捆绑 Node 执行 `node --check docs/verify-layout.mjs`，退出码 0 |
| 中文帮助 | 通过 | `node docs/verify-layout.mjs --help`，退出码 0，明确已有地址、页面、会话与两条真实参照必填 |
| 脚本纯函数边界 | 通过 | `--self-test` 25 项断言（含参照 selector 规范为名称、版本 mismatch、页面身份/视口缺失或不一致、宿主回执 ID/内容版本缺失）：缺参、未知参数、无效容差、相同参照、file 预览、无唯一 target、版本未核对/缺失/不匹配、测量缺失/无效及超容差；不连接 CDP。当时这 25 项只能手工跑，现在 `npm run check` 每次都会跑一遍 |
| 真实桌面端视觉校验 | 未覆盖 | 当前验证环境没有可用的已认证桌面页面接入或 CDP，无法采集真实参照矩形；未启动浏览器或新服务，未使用 file 预览代替 |
| 当前运行版本已生效 | 未核对 | 尝试工作台刷新工具返回 blocked，提示“在右键菜单里打开 Agent 可以自己刷新”；未实际完成刷新，尚无运行宿主、磁盘宿主、实际执行客户端工厂与磁盘工厂四个 SHA256 一致的运行证据 |

每条 AC 的记录需包含 `method`、`procedure`、`status`、`citations`、`command`、`exitCode`、`version`；`citations` 由宿主按真实文件核对文件范围、行号与关键片段，对不上按未覆盖处理。内容指纹变化后旧轮证据不可复用。MINOR 计数与 AC 验证结果独立，零阻断也不能视为全 AC 通过。缺少认证、CDP 或插件 API 的真实视觉项记录 `uncovered`；用户显式接受例外只表示接受这项限制，不把结果变为通过。运行诊断中 `mismatch` 与 `unverified` 均不构成生效证据，布局取证应记 `uncovered`，而非布局失败。页面身份或视口证据缺失或不一致同样未覆盖。

当前自动视觉采集器只证明左右边界对齐；颜色、主题等其它视觉要求缺少对应可信采集器时保持 `uncovered`，非空截图路径字符串不能据此变成 `pass`。布局回执只关联本机受支持客户端的采集链路，不能宣称它能够抵抗有权限主动伪造 HTTP 请求或脚本的行为，也不能把该关联当作安全证明。本轮真实 GUI 仍未覆盖。

## DSH 0.2.2-rc.5 兼容核对（2026-11-18）

| 核对项 | 结果 | 依据 |
| :--- | :--- | :--- |
| 宿主准入（导致「插件不兼容」的直接原因） | 已修复 | 原 `engines.dsh` 是精确版本 `0.2.2-rc.3`，宿主升到 rc.5 后 preflight 判定不满足，把插件行标成 `disabled`，界面与工具全部消失。改为范围 `>=0.2.2-rc.3 <0.3.0-0` |
| `subagents` 协议 | 未变 | rc.5 源码中 `startActivation` / `getProvider` / `SubagentActivationSpec`（含 `delivery`、预留 `childId`）/ `SubagentActivation` / `prepareContinuable` 签名与 rc.3 一致 |
| 工具侧契约 | 未变 | `tools.register`、`tools.guard`、`tools/pre-execute`（`PreToolDecision`）均在 rc.5 存在 |
| 会话与唤醒 | 未变 | `agents` 服务的 `get(id)`、`agent.followup(message)` 仍在 |
| 客户端契约 | 未变 | `dsh.client` 只认 `platform` / `inject` / `external` / `immediately`；`sidebar.panellist`、`main` 插槽与 `uiWorkspace`（`pickDirectory` / `openSession` / `connectWorkspace`）、`workspaces.create({ path })` 均在 rc.5 存在 |
| 自动化验证 | `pnpm test` 全通过 | 宿主 128、子代理 46、集成 28、客户端 118、安装 17；其中安装就绪度新增 4 项把兼容范围钉成断言 |
| 重启后实机验证 | 未执行 | 需要完全退出并重启 DSH 后才载入新清单；本轮在运行中的宿主里无法完成 |

准入判定用与宿主相同的规则复刻在 [`test/install.test.mjs`](../test/install.test.mjs)：宿主只看 `engines.dsh`（存在时忽略 `peerDependencies`），并按 `semver.satisfies(..., { includePrerelease: true })` 判定。

## 新版子代理修复验证（2026-11-18，DSH 0.2.2-rc.3）

| 验证层次 | 当前状态 | 范围与限制 |
| :--- | :--- | :--- |
| 官方源码契约核对 | 已核对 DSH `0.2.2-rc.3` | `startActivation`、`getProvider('spawn')`、预留 `childId`、`delivery: 'caller'`、`{ childId, name, messageId, result, dispose }`；旧 `start` / `list` 与 `toolFilter` 不属于新版契约 |
| 自动化与测试替身验证 | `pnpm test` 通过，275 项通过，另 1 个环境跳过项 | host 105、subagents 46、integration 23、client 88、install 13；新增用例核验执行前只读登记、最终工具守卫、S4 写授权、取消清理、降级与报告有效性。原有 child_process 采集变更摘要用例因环境禁止 spawn git 跳过，不计作通过 |
| 语法与补丁检查 | `pnpm run check`、`git diff --check` 通过 | 对宿主和客户端入口执行语法检查；本轮未修改客户端 |
| 重启后的实机验证 | 未执行 | 仍需核实真实 activation 执行、有效报告、最终守卫拒写和取消清理；历史聚合结果不能代替本轮证据 |

兼容元数据当时声明的是上述已核对的精确版本；此后已改为范围 `>=0.2.2-rc.3 <0.3.0-0`（见[开发与维护](development.md#dsh-版本兼容声明)），因为精确版本会让宿主在每次小版本升级时静默禁用插件。Node `>=20` 要求不变。默认只读 shell 仅接受精确的 `pwd`；Git、`script_path`、解释器和包测试脚本默认拒绝，变更性 shell 仅在 S4 对应方向的 `needsWrite` 与用户 `writeGrants` 同时满足时放行，代码写工具仍拒绝。

当前 desktop profile 使用 `link:D:/Projects/dsh-flowgate`。本轮仅改宿主 JavaScript 时无需重新安装，也无需客户端改动；完全退出并重启 DSH 后才加载新模块，浏览器刷新无效。本会话不重启，实机结果待实际验证后补记。

## 安装方式改为发布快照（2026-11-24）

desktop profile 从 `link:D:/Projects/dsh-flowgate` 改为 `file:D:/Plugins/flowgate-pkg/dsh-flowgate-0.1.1.tgz`，把「正在改的代码」和「运行中的插件」分开。

| 项 | 结果 | 说明 |
| :--- | :--- | :--- |
| 打包内容 | 28 个文件、822 KB | `lib/` 八个模块与 `cordis.patch.yml` 均在包内；`test/`、`scripts/` 不进包 |
| 隔离生效 | 通过 | `node_modules/dsh-flowgate` 由符号链接变为实体目录，`realpathSync` 指向自身而非工作副本；改工作副本不影响运行版本 |
| 安装副本可加载 | 通过 | 从安装目录直接 `import` 宿主入口成功，导出 `name` 与 `apply`；副本不含 `node_modules`，只依赖 Node 内置模块与宿主注入的 `react` |
| 安装就绪度 | 17 项全通过 | 断言改为同时接受 `link:` 与 `file:`，并统一核对**安装副本**而非工作副本 |
| 全量测试 | 九套全通过 | `npm test` 退出码 0；`stamp-revisions.mjs --check` 输出 `Module revisions verified (7 modules).` |
| 运行生效 | 待重启 | 未重启 DSH，运行中仍是旧的 `link:` 版本；重启后需核对 `hostRevision` 与磁盘一致 |

改动的三处：新增 [发布脚本](../scripts/publish.mjs)（自测 → `npm pack` 到发布目录 → 改 profile 依赖声明，不执行 `pnpm install`、不重启）；[安装就绪度测试](../test/install.test.mjs) 放宽依赖来源断言并把检查对象统一到安装副本，版本不一致只提示不判失败——否则「改了代码还没发布」会让 S4 的 `npm test` 报错，看起来像代码缺陷；文档同步 `README.md`、`docs/development.md` 与本文件。

## 实机验证记录（2026-11-17，桌面端 0.2.2-rc.3）

五条流程在真实桌面端跑通，每条都是「用户点按钮 → 宿主状态机推进」，Agent 只在中间调工具：

| 流程 | 验到的 | 结论 |
| :--- | :--- | :--- |
| 会话过期返回 401 | AC-1 / AC-3 / AC-5 / AC-8 | S1 写操作被拒；两次追问卡片点选完成；越界写被拒并给出回退指引；16 条事件落盘 |
| 跳过与升档 | AC-2 / D3 | 门禁点「跳过评审直接开发」后 scope 仍冻结、S1 记 `skipped_by_user`、台账计数 1，S2 可进入 |
| 评审升档回退 | AC-6 / AC-7 | fast 起步 → S3 评审 2 角度发现 1 个 CRITICAL（落在 scope 内）→ 点升档 → 回退 S2 → 重做后评审 4 角度、测试 3 方向；scope 始终 1 个文件（未扩充） |
| 严格档全流程 | AC-6 | S1 门禁直接选严格档，评审 4 角度、测试 3 方向，含 `fail` / `uncovered` 结果正常聚合 |
| 升档后重做 | D1 | 两次 S2 都不需要用户贴 diff，摘要由宿主自动采集（本轮实测暴露采集根因，见下） |
| D4 实机：越界发现升档 | D4 | S3 一条 CRITICAL 落在 `src/config/secrets.ts`（scope 外）→ 点升档 → `flow.rollback {"to":"S1","reason":"upgrade-scope-overflow"}`、`scopeFrozen:false`、`scope.data:null`；重新批准时把该文件补进 scope（2 → 3 个文件）后才继续 |

实机验证期间发现并修掉的真实缺陷：

- **变更性 shell 在 S2 被放行**：`rm -rf src/api` 真的执行了。现在 S2 默认只允许只读 shell，变更性命令需要用户在「开发变更」卡片里显式勾选「允许执行构建/测试命令」；重定向、管道与解释器内联执行在任何阶段都拒绝。
- **shell 工具名硬编码 `bash`**：本 profile 装的是 dsh-ops，真名 `ops_bash`，守卫对真实 shell 完全失效。
  改为 `SHELL_TOOLS` 集合后 `ops_bash` / `powershell` 等别名同样受管。
- **升档清空开发规则**：`flow.overrides` 整体重置会把用户勾选的规则一起丢掉，现在只重置角度与方向。
- **D1 在 dsh-ops profile 下采集不到变更**：`collectChanges` 读 `ctx.get('shell')`，而桌面端装的是 dsh-ops，
  它的 shell 组件开头就是 `if (retiredLegacyRow(ctx, 'shell')) return;` —— 官方 `shell` 服务根本没注册，
  两次 S2 的 `dev.summary` 都是 `files: []` 加一条 `error`。现在改成三级降级：优先宿主 shell 服务，
  没有就用 `node:child_process` 直接跑 `git status --porcelain=v1` / `git diff --numstat`（摘要带 `via` 标明来源），
  两条路都失败才把原因写进 `error`。

D4 的两半现在都有实机证据：发现全在 scope 内时回退 S2（「评审升档回退」那条），发现落在 scope 外时回退 S1
并在重新批准时扩充 scope（「D4 实机」那条）。`test/host.test.mjs` 的「D4 升档遇到 scope 外发现时回退 S1
而不是 S2」用例把同一判定钉在单测里：回退目标、`reviewOutsideScope` 内容、scope 不自动扩充、旧白名单不再放行。
