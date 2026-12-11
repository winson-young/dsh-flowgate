# 开发与维护

[返回使用指南](../README.md) · [验证记录](verification.md)

## 桌面端安装

桌面端由 Electron 管理 `desktop` profile，原有 CLI 安装命令不适用于这个 profile。先完全退出桌面端，备份 `%USERPROFILE%\.dsh\profiles\desktop\package.json`，再在已有配置中**合并**下面两项，保留其他条目：

```jsonc
{
  "dsh": {
    "profile": {
      "bundles": [ /* 保留原有条目，在末尾追加 */ "dsh-flowgate" ]
    }
  },
  "dependencies": {
    /* 保留原有依赖，二选一 */
    "dsh-flowgate": "link:D:/Projects/dsh-flowgate"
    /* 或装打包好的发布版： */
    /* "dsh-flowgate": "file:D:/Plugins/flowgate-pkg/dsh-flowgate-0.1.1.tgz" */
  }
}
```

将路径换成本项目的实际位置。`link:` 保存即生效，适合热调试；`file:` 装的是打包快照，改代码不影响运行版本，适合在本项目上开发插件本身（理由见[修改代码后如何生效](#修改代码后如何生效)）。在 Bash / Git Bash 中执行：

```bash
cd "$USERPROFILE/.dsh/profiles/desktop"
pnpm install --prefer-offline
```

重新启动桌面端。在本项目目录运行 `npm run test:install`，核对 profile 清单、依赖来源、安装副本完整性与 bundle 契约。该检查需对应的 profile 已安装插件，详见下方测试说明。

## 修改范围与只读边界

**流程根目录不等于会话头里的 `cwd`。** 会话头里的值只在会话创建时写过一次，Agent 用 `working_directory` 换过目录之后它不会跟着变。流程根目录决定 scope、证据和 `.dsh-flowgate` 落在哪个仓库，而 S4 是拿 Agent 实际目录里的文件去核对证据——两者分叉时门禁照常说通过，账本却把每条 AC 记成未覆盖（G54）。所以 `flowgate_start` 启动前比对两个来源，不一致直接拒绝并念出「会话绑定目录（header.cwd）」与「Agent 当前工作目录」各是什么；`flowgate_status` 回显流程根，漂移时在摘要里指出后果。

S1 批准或跳过文档批准后，宿主冻结 scope。S2 对写入 / 编辑 / 删除 / 移动 / 复制 / 批量这类会落盘的工具，按 `in_scope.files_expected_to_change` 核对路径；名单使用相对项目根的具体文件路径，按精确路径匹配，不支持目录或 glob 授权。

**「越界」判的是路径段，不是字符前缀。** `..notes.txt` 是一个合法的项目内文件名，`..缓存/说明.txt` 也是合法的项目内路径——它们的第一段是 `..notes.txt` / `..缓存`，不是 `..`。原来的写法 `rel.startsWith('..')` 把字符前缀当成了路径段边界，这类条目会在 `normalizePendingScope` 里被静默剔除（只是列进 `dropped`），而 `normalizeTarget` 又会把同一个文件归成项目外绝对路径，于是 scope 里明明声明了它、写操作却永远被拒，拒绝理由还写着「该文件不在冻结 scope 内」（N09）。现在两边共用 `isOutsideRelative`：按 `/` 与 `\\` 切段，第一段等于 `..` 才算越界，`..`、`../x`、`../../x` 照旧拒，`..notes.txt` 放行（G52）。`ops_replace` 也必须显式提供与清单文件精确相等的 `path`，不能用目录、`.` 或清单文件的后代路径替代；批量替换应拆为逐文件调用。越界时返回调整 scope 的指引。运行中的授权只能通过工作台更新。

S2 工作台的「补录 scope」只接受被拒的待补文件。Agent 通过 `flowgate_files` 为每个文件点名已冻结的验收标准。每步确认模式登记申请，用户选中并批准后才更新 `scope.json`，期间可继续已有授权内的工作。自动模式核对举证后直接使用同一条应用路径。切换门禁模式保留已登记的申请及当前授权。用户可以明确选择「不补」，文件依旧不可写。两种模式的 S2 交件都在待补文件处理完后开门禁。成功补录会写入 `scope.supplemented` 并保留阶段、轮次和开发摘要。

**命令补录退回 S1 之后是「增补轮」，不重写对齐确认。** 授权边界必须由用户重新批准，这一点不能让——但重走一遍完整 S1 是另一回事：`rollbackTo` 回 S1 会把 `flow.doc` 整块换成空壳（只救回 html 四个字段），三份追问清单、必答面覆盖、复述结构全丢；重新批准时体检又报「这条命令没人作证」，Agent 的唯一出路是重调 `flowgate_doc`——重写 HTML、重答三份清单、重算必答面。补一条命令的代价成了重写需求。现在补录时把这一批写进 `flow.scopeCycle.supplement = { commands, from, by, at, assigned }`，S1 这一轮只等两件事：Agent 用 `flowgate_supplement` 把验收命令挂到对应验收标准上，纯前置命令直接随清单核对（`assignSupplementCommands` 核对 AC id 真实存在、方法为 `unit` 或 `integration`、每条 AC 的 `verification.commands` 不超 20 条、命令确实在这批补录单里），用户核对完点「批准并冻结 scope」。`supplement` 与 `requests` 同寿命，冻结时一起作废；重交对齐确认时 `assigned` 清空（指认挂在旧 AC 上，留着会让界面说「已认领」而新文档根本没引用它）。

**有效性层必须在补录当场判，不能等批准。** 增补轮没有「重新提交文档」这一趟，等到批准时才在 risks 里报「这条命令在这个仓库里跑不起来」，用户又只剩「接受缺口」或「重写文档」两条路——那正是增补轮要消掉的坑。所以 `scopeReadiness` 里那三层检查（脚本键不存在 / 脚本本体路径不存在 / 可执行体不在 PATH）抽成了 `commandFeasibility(commands, project)`，批准体检与补录当场共用同一份判定，只在严重级别上不同：体检记 risks，补录当场直接拒绝并说清为什么。它**不并进** `assessCommandSupplement`——那个函数同时是「被拒命令入队」的门槛，而入队只是记账：一条被拒过的命令不该因为此刻 PATH 里没有 npm 就整条丢掉，否则用户再也看不到它、也没有「补进清单」按钮可点。记账要全，拦住只发生在真的往清单里写的那一刻。

冻结前还有一道**验收方案体检**（`scopeReadiness`）：能在静态确认的矛盾直接拒收，只能推断的风险则必须让用户看见。硬阻塞两种——验收标准缺 `id`（S4 无法把执行证据挂到它身上，它永远是未覆盖）、`id` 重复（同一条证据能同时顶两条 AC）。风险四种——声明了可执行验证（`unit` / `integration`）却没有能识别的测试命令、集成验收但 scope 里没有任何测试文件、验证步骤点名了 scope 之外的文件（目录级覆盖也算覆盖，`manual` 方法不检查）、视觉验收没写测量方式。风险不拦流程，但也不留给用户替 Agent 收拾：`flowgate_doc` 的体检未通过时返回 `needs-revision`，在 `revisions` 一次列出已查出的硬缺口和风险。这次交件记入 `flowgate_status.blocks`，门禁保持关闭。退回按缺口签名计数：签名是每条缺口的 AC 身份与缺口代码（`ac:code`）去重排序后拼成的串，同一批缺口连续出现三次就不再自动重试——流程停在 S1 交给用户选路（让 Agent 改 scope 后重交 / 补一条被拒的命令清零计数 / 放弃流程），不替用户判死，也不再 `cancelFlow`。计数与上一轮的缺口原文分别存在 `flow.scopeCycle.strikes` / `flow.scopeCycle.riskLast`，视图对应 `doc.scopeRiskStrikes` / `doc.scopeRiskLast`，工作台与 dock 都能就地摊开看；提交成功、点「修改需求」、或从冻结态退回 S1 补命令清单时，两者一起归零。`flow.scopeCycle` 是这一轮 scope 作业的全部易失状态：`{ epoch, draft, dropped, risks, riskLast, strikes, requests, pendingCommands, declinedCommands }`；退回 S1 时整块换成 `emptyScopeCycle(epoch + 1)`，只有 `pendingCommands` / `declinedCommands` 跨轮保留（它们记的是用户想补、拒绝过的命令，与方案内容无关），并在 scope 冻结时按新清单对账出队。视图字段仍是拍平的 `doc.pendingScope` / `doc.scopeRiskStrikes` 等，名字不变。`decideDoc` 仍保留 `acceptScopeRisks: true` 这条显式接受的路径（冻结落盘写 `scope.data.scope_risks` 与 `scope.risks_accepted` 事件），但正常流程走不到它：缺口在提交时就已经退回去了。接受缺口只表示「知道方法对不上、仍然先走」，不表示缺口算通过：S4 仍按每条 AC 声明的方法核验证据，`unit` 证据顶不了 `integration`。体检放在冻结前而不是 S4，是因为方法对不上证据到 S4 才发现，只剩带缺口结项或整轮退回两条路。缺口清单一律以服务端重算结果为准，界面不自己推断；客户端在操作失败后补拉一次 `/state`，避免服务端已经改口而界面还摆着旧结论。

守卫按**只读白名单**工作。已登记的写工具与命令按冻结 scope 核对，未知工具默认拒绝。只读豁免仅对源码明确登记的只读刷新入口生效，还需用户确认，且调用参数必须为空对象。旧名单中的未知条目会在恢复时撤销，并在回执与工作台显示。

被拒的工具仍记入 `flow.toolDenials`（G67）。只有具备豁免资格的工具可以用 `flowgate_allow_tool` 提交申请，或在工作台被用户放行。申请与授权分开记录。每次实际按豁免放行都会写审计事件。

目标表 `TOOL_TARGETS` 逐项声明正式参数名、是否必填、能否枚举。`write` / `edit` 只取 `file_path`，`str_replace_editor` 与 OPS 单文件工具只取 `path`，移动和复制必须同时提供 `path` / `to`，不猜测 `dest`、`file`、`filename`、`source` 等别名（宿主实测：`ops_copy` / `ops_move` 的 schema 只接受 `path` / `to` / `expectedRevision`，传 `source` / `from` 直接返回 `INVALID_ARGUMENT: unknown field`——别名不是本插件少认的名字，而是宿主本身不收的写法）。结果分为明确无写入、完整目标列表和无法核对；缺目标、空白、错误类型不能用空数组冒充无写入，必须明确拒绝。

五条额外边界：

- **scope 条目在提交时规范化**：`flowgate_doc` 收到的 `files_expected_to_change` 里，绝对路径与项目根之外的条目会被剔除，剔除结果通过 `droppedScopeEntries` 回给界面，并在工作台「待冻结 scope」卡片里列出。批准前用户看到的就是最终放行的清单。`commands` 清单同样在提交时收敛：去空白、去重；空条目、超过 300 字、含重定向 / 管道 / 解释器内联（这类条目在判定顺序上永远排不到放行）、含换行、方括号目录后缀不是流程根之内的相对目录、总条数超过 20 条，都直接报错拒收而不是安静存下——清单长到没人逐条看，或者存着一条永远不生效的命令，都等于又一个空白授权。
- **流程数据目录不对外开放**：`.dsh-flowgate/` 由插件自身维护，任何工具对它的写入都被拒绝（含 S2）。判断按路径段匹配，`../.dsh-flowgate/x` 与 `D:/任何目录/.dsh-flowgate/x` 同样命中；否则 Agent 可以改写自己的 scope 与规则。
- **`run_code` 只转发工具调用**：程序里出现 `import(`、`require(`、`node:fs`、`child_process`、`fs.`、`writeFile`、`eval(`、`Function(` 等痕迹即拒绝，拒绝文案带诊断码 `node-io` 并点名命中的是哪一种写法——只说「格式不合法」时，调用方读到的是「改改写法再来」，于是会去改格式，而不会意识到这条路整个禁止（T5，实现在 `lib/run-code-io.js`）。判定发生在转发解析**失败之后**：合法转发根本不经过痕迹表，所以剥离器即使误判，最坏也只是「一段本来就要被拒的代码，理由说得不够准」，不会误伤正常调用。剥离规则：字符串、注释、正则字面量换成空格；模板字面量的静态段换成空格，但插值原样保留——插值是真实会执行的代码，0.2.16 及以前那版剥离器（`stripCodeNoise`）把整个模板字面量替换成空串，插值里的 `require('fs').writeFileSync(...)` 因此整段消失、痕迹表什么也看不到（旧核验报告里记着这个实测）。剥掉字符串与注释也是为了让 `ops_bash({ command: 'rmdir .tmp-x' })` 这种正常清理命令、以及 `// 清理 rmdir 残留` 这种说明文字不被 `\brmdir` 误判成 Node IO（0.2.0 实机踩到过）。痕迹表逐条沿用 0.2.0 那张表、一个字不改：它是实机验证过的（`fs.writeFileSync` 在 S1 阶段真的写出过文件），收紧或放宽都该有新的实测撑腰；解析失败时拒绝文案给出「为什么、第几行第几列、那一行原文、这一类写法怎么改」四段（诊断码是封闭集合，兜底分支始终带 JSON 解析器的原话）；源码里若另有一行起就是合法转发语句，附一句「第 N 行起已经合法，把它单独放进 code」——这句只在候选真的能通过解析时才说，不做模式猜测（G66）。主代理使用单条 `await tools.x({ ... })` 或 `return await tools.x({ ... })` 时，原权限规则核对被转发的工具和参数。开头和结尾允许注释，包括 `// plan: …`。
- **执行批量操作必须内联**：`ops_batch` 的 `action: 'run'` 必须显式提供 `operations`，每项声明 `op: 'copy' | 'move' | 'remove'` 及完整正式目标；`root` 参与所有目标的路径解析（`root: 'D:/'` + `path: 'evil.txt'` 不会被当成项目内文件）。显式空数组表示无文件变更；`action: 'plan'` 仅生成无效应审计计划，走专用只读判定。`resume` 的历史计划及执行时的 `operationsRef` 无法静态核对，直接拒绝。
- **带写盘的上下文工具同样过守卫**：`decompress` 省略 `toFile` 的普通上下文恢复、`imageRef: 'list'` 可以只读放行；显式提供的 `toFile` 必须是有效且获批的精确路径。恢复具体图片会自行选择落盘路径，无法静态核对，拒绝执行。

流程内可用分号串联静态只读转发，也可使用 `return await Promise.all([tools.x({ ... }), tools.y({ ... })])`。参数只接受字面量。对象键可写成双引号字符串、不带转义的单引号字符串或 ASCII 裸标识符，数组和对象允许尾逗号。字符串值使用双引号。计算键、变量参数、展开和模板字符串均拒绝。可用 `const` 接住结果，最后 `return` 一个绑定或绑定数组。

```js
const first = await tools.read({ file_path: "package.json", });
const second = await tools.read({ file_path: "CHANGELOG.md", });
return [first, second,];
```

守卫在执行前核对组合里的每一项。任意位置出现变更即拒绝整段。OPS 调用正常返回 `status: "error"` 等失败对象时，`await` 仍会返回该对象，调用方需要检查结果状态。

S2 的 shell 默认只允许只读命令（`pwd`、`ls`、`cat`、`git status/diff/log/branch --list` 等），重定向、管道、子 shell、`--output` 与解释器内联执行（`node -e`、`python -c`、`npx`）在任何阶段都拒绝——授权之后也拒绝，因为这类命令的写目标是运行时算出来的。唯一放开的组合符是 `&&`：一次取回两块信息（`git status && git log --oneline -3`）是日常需求，拒掉它只让人多跑一轮，于是判定单元从整条命令行拆到每一段。`lib/shellchain.js` 的 `splitCommandChain` 单遍词法扫描，认单双引号与反斜杠转义，只在引号外切 `&&`，最多 4 段；每段各自剥无害后缀、各自做逃逸检查、各自过只读白名单或 scope 清单，全部命中才放行，任一段不命中就整条拒并点名是第几段。`;`（无条件接着跑）、`||`（前一段失败后接着跑）、单个 `&`（丢到后台）、`|`（换执行体，只留 `| head` / `| tail` 收尾）、反引号与 `$(`（子 shell 替换）、`<` / `>` 各有专属拒绝文案，不再一律说成「写盘或执行任意代码」。逃逸被拒后的文案按替代方式区分（G68）。解释器内联在任何阶段都拒绝，无法录入或补录 `scope.commands`。读源码可核对返回值，白名单内的 `node --check` 可做纯语法检查，这两种静态核对均不能充当运行证据（G44）。需要运行验证时，优先使用已有、经审查的仓库测试脚本，其运行命令仍须按 S1 清单获批。确需新增或修改脚本时，在 S1 文件清单和命令清单分别声明脚本路径和运行命令，经批准后在 S2 用文件工具编辑，再在 S2 / S4 运行获批命令。`--output` 的目的是留下文件内容，改用文件工具读取和写入。主 Agent、只读子代理、命令补录与清单体检共用这一份指引。引号只改变写法、不改变参数含义：每段保留两份视图，`masked` 把引号内抹白供元字符检查，`effective` 保留引号内的真实参数供 `--output` 与内联执行检查——否则 `git diff "--output=evil.patch"` 加一对引号就能绕过。判定前会先剥掉尾部纯收尾的输出后缀：`2>&1`、`> /dev/null`、`| tail -n 20`、`| head -50`，可以多层叠加（`npm test 2>&1 | tail -5`）。它们既不写盘也不换执行体，卡住它们只会让已授权的测试命令永远跑不了。**剥壳只发生在一处**：录入清单时 `normalizeCommand` 就把命令收成一种写法，执行侧、子代理通道与验收体检（`scopeReadiness` 的 `commandAuthorized`）共用 `commandCoveredBy` 做覆盖判定，不再有「一边剥壳、一边拿原文严格相等」的分叉——那会让执行能跑的命令在体检里报 `ac-command-not-authorized`，把 scope 卡在 S1。同一判定也覆盖补录链路：被拒命令补进清单时先归一再入库，待补队列的出队、用户选择匹配、AC 作证核对都用 `commandCoveredBy`，否则清单里存的是归一写法、队列里存的是被拒原文，门禁会把同一条命令反复问一遍。提示词侧统一用 `describeScopeCommand` 把条目说成「命令本体 + 在哪个目录执行」，方括号只解释执行目录，不教 Agent 连方括号一起执行。只剥末尾且形状固定：`npm test | tee out.txt`、`npm test | rm -rf src` 剥不动，照旧拒绝。命令必须单行，这一条在入口单独判：`shellDenial` 拿到命令后先看有没有换行或回车，命中就直接拒绝并写一条 `multiline` 审计事件——换行与 `;`、`|` 一样是命令分隔符，审查只看到第一行、shell 执行全部内容，所以不能等它落到后面的分支再判。只读白名单的尾部同样只接受空格与制表符，两层都不放过换行夹带：`pwd\nrm -rf src` 既不会被当成 `pwd`，也不会被当成 `pwd` 加一个无害收尾。子代理通道的 `readonlyDenial` 用同一条断言，理由文案也点名换行。需要跑构建或测试时只有一条通道：把命令写进对齐确认的 `scope.commands` 清单，由用户在 S1 批准 scope 时一并过目。清单命中的命令在 S2 / S4 直接执行，没有别的开关。放行仍按阶段判定——S1 与 S3 里即使命令在清单中也只接受只读命令。`shellDenial` 的判定顺序是：换行（进入下面这条顺序之前先判）→ 切段（`&&` 按未被引号包裹的位置切开，其余分隔符当场拒并说明它为什么不行）→ 每段的逃逸痕迹（重定向 / 管道 / 解释器内联）→ 每段的只读白名单 → 每段的纯解析命令（仅生态表逐条声明的安全固定参数与位置文件；例如 `node --check` 后接一个明确文件，任何阶段都可免授权）→ scope 命令清单（整条命中，或每一段各自命中；清单条目也按同一套切分录入，写进去与跑起来用的是同一把尺）（`in_scope.commands`，随对齐确认一起批准，`S2` / `S4` 命中即放行，末尾 `*` 只做前缀通配）。清单命中还要对上**执行目录**：条目可以带方括号后缀 `npm run build [packages/web]`，没带后缀的等价于 `[.]`，只认流程根，子目录要另写一条（精确匹配，不给目录前缀覆盖留口子）。判定用的目录取自 shell 工具自己的 `workdir`（`ops_bash({ command, workdir })`），缺省才回落到会话 `header.cwd`——只看 `header.cwd` 等于把目录绑定交回给调用方，带一个 `workdir` 就能在子目录里跑另一个同名程序。清单匹配与 S2 / S4 的换目录请求都会核对文件系统中的真实目录，拒绝根外路径、无法确认的目录和实际位置与请求不一致的目录链接。审计事件和待补条目都写入相对目录 `dir` 与绝对路径 `cwd`——只记相对路径的话，事后还得翻流程快照里的 `flow.cwd` 才能还原到底在哪儿跑的；补进清单时按 `dir` 拼回后缀。这是唯一通道，清单外的变更性命令一律拒绝；S2 / S4 中，被拒的清单候选按命令和执行目录记进待补队列。用户可以选中可补录的条目，退回 S1 预填后重新审批。补录会复核目录，无法确认时工作台显示原因。每条 shell 判定都写进 `flows.jsonl` 的 `shell.allowed` / `shell.denied` 事件，`detail` 带命令原文（截断到 200 字并标 `truncated`）、`outcome`、`reason` 与宿主当前的沙箱模式 `mode`（`read-only` / `workspace-write` / `danger-full-access`，取不到写字符串 `'unknown'` 且不省略这个键——省略会让「这次没有权限信息」与「老版本写下的事件」混成一种形状），事后能查这一轮到底跑了哪些命令、依据哪条规则、在什么权限下跑的。判定之后另有一条 `shell.result`（由 `tools/result` 监听写入）：`exitCode`（非整数写 `null`，后台任务与超时都是这个形状）、`signal`、`timedOut`、`background`、`mode`，以及只在成立时出现的 `sandboxDenied` 与 `failed`。判定与结果分成两条事件：中间可能夹着一次提权重试，合成一条会丢掉「这一轮被判了两次」这个事实。提权另起两条——`sandbox.escalated` 记申请（`tool`、shell 工具才带的 `command`、`from`、`to`、`justification`），结论按「结果里实际生效的 `sandbox.mode` 是否等于目标」写成 `sandbox.approved` 或 `sandbox.denied`，因为宿主没有可监听的独立提权事件，两个值都落盘之后才能比对。守卫按已知工具名称、参数及命令分类工作，覆盖范围以[宿主实现](../lib/index.js)为准，不能代替文件系统沙箱。

评审与默认测试子代理在执行前按预留的 `childId` 登记到父流程，并由 `tools.guard` 最终工具守卫强制只读。写入 / 编辑工具及未知的变更工具默认拒绝；shell 走同一套只读白名单：`pwd`、`ls`、`cat`、`git status/diff/log/show/rev-parse/ls-files`、`git branch --list` 与严格纯解析形式放行。只读 Git 是特意开的——子代理核不了 diff 时，评审只能按文件正文猜改了什么，测试也查不出工作区多出多余改动。`git push`、`git commit`、`git checkout` 这类改变仓库状态的命令仍然拒绝，管道与解释器内联同样拒绝，换行也在入口单独拒掉（理由文案点名换行，不混进「重定向 / 管道」里）。`&&` 与主 Agent 共用同一套段级判定：子代理可以一次跑 `git status && git diff` 取回两块信息，每段各自过白名单或清单。执行目录同样受限：子代理通道的 `childDenial` 把子会话的 `header.cwd` 一并带进 `scopeCommandMatches`，并且同样读 shell 工具自己的 `workdir`——与主 Agent 走同一套 cwd 规则，清单条目没带 `[目录]` 后缀就只认流程根，换个目录（`cd` 过去或带 `workdir`）跑同名命令一样被拒。子代理的直接 shell 调用由前置拒绝或最终守卫写入目录审计。`script_path`、解释器和包测试脚本默认拒绝。读取通过结构化工具完成。子代理可以通过 `run_code` 单次转发、并行只读查询或顺序执行静态只读步骤。需要修复代码时，回退到 S2 由开发阶段处理；这层守卫仍需配合宿主文件系统沙箱。

评审沿用单次转发和原单次 `Promise.all` 的读取记账口径。顺序组合的外层调用不预记其中列出的文件，读取痕迹取自实际触发的读取入口。该路径的 S3 实机覆盖仍待复测。子代理需要核对实际读取结果。目标文件缺读取痕迹、读取失败，或者报告里的首尾行与磁盘内容对不上时，该角度标为未覆盖，S3 门禁拒绝通过评审。提示词让子代理优先用默认可用的 `read`，并写明 `ops_*` 系列默认没有加载、需要时先调 `ops_load_sdk({"tools":["read_files"]})` 下一轮才能用——否则子代理会照提示直接调用未加载的 `tools.ops_read_files`，报 `not a function`，然后在没读到源码的情况下交一份空 findings 的「通过」。

纯解析、版本探测和内联执行分别声明边界，不能共享任意尾参或跨解释器标志并集。`node --check` 的文件前后都不能夹带 `--require`、`--import`、`--loader`；`php -l -r`、`bash -n -c`、`bash -n +n` 不属于免授权纯解析。`tsc --noEmit` / `deno check` 可能隐式读取配置或写缓存，统一要求 S2 / S4 匹配批准命令。版本通道只允许逐条声明的完整安全参数。`mvnw` / `gradlew` 是项目提供的包装脚本，版本查询也要走批准清单。`python -E` 是忽略环境变量，可作为普通命令批准执行；`perl -E` 是内联执行，仍拒绝。守卫字段从严匹配，体检的测试命令、生态及依赖识别继续采用各自的宽松字段。

### 清理已结束流程

在当前工作区的主会话调用 `flowgate_cleanup {}` 预览可清理的已结束流程。预览列出条数、快照字节数、最早和最晚结项时间，以及前十条标题。用户确认清单后，再按输出使用本次 `confirmation` 令牌调用。令牌绑定本会话、本工作区和本次快照集合。候选变化或宿主重启后需重新预览。

结项证据（验收账本与已提交的 diff 摘要）保存在流程状态里，与 `finished` / `closure` 同一次事务写进流程库：要么一起在，要么一起不在。清理已结束流程时证据随流程行一起删除，审计事件继续保留。

### 命令清单是唯一的执行权限

冻结范围在流程存活期间生效。正常结项、主动放弃或未暂停的当前门禁等满既有上限时，范围约束随流程结束立即解除，历史条款仍用于查看产物和验收账本。回到 S1 重审时，旧范围解除，后续需重新批准。主动暂停期间，原等待超时只收尾这次等待，恢复后仍可确认原门禁。

测试可能需要跑构建、迁移、回滚等变更性命令。它们只有一条通道：写进对齐确认的 `scope.commands` 清单，由用户在 S1 批准 scope 时一并过目。清单命中的命令在 S2 / S4 直接执行；清单外的变更性命令一律拒绝，没有「本次授权」「方向级写权限」之类的补丁开关。

用户不该被要求勾选权限：勾选框摆在开发卡或测试卡上，用户看不懂该勾什么，Agent 说一句「需要授权」他也会照勾，勾完的责任却落在他身上。批准 scope 是一次真正的、有上下文的授权——那时清单和验收标准摆在一起，用户能判断这些命令要不要跑。所以权限只在那一次批准里产生。

写漏了怎么办：拒绝时宿主把命令原文记进 `flow.pendingCommands` 队列（去重、按 `SCOPE_COMMAND_MAX` 封顶、跨阶段保留），到门禁时二选一——「补进清单并重新批准」或「不补，继续」。补会退回 S1、把被拒的命令预填进清单草稿、按新清单重算验收方案缺口，用户重新批准 scope 后从 S2 继续；代价是本轮评审与测试要重跑，这句写在按钮旁边，不能让人以为只是补个字段。不补则记进 `flow.declinedCommands`、清空队列、照常推进，这些命令之后仍然被拒，依赖它们的验收标准在 S3/S4 账本里记成未覆盖。

补清单没有旁路：`reopenScopeForCommands` 只接受待补队列里的命令原文（`resolveChosenCommands` 逐条核对），传一条队列里没有的命令会被拒。开发或测试途中「顺手往清单里加一条」的路已经删掉——那正是原来任何阶段都能加、加了也不经用户过目的来源。auto 档位下「补」不会把用户的选择悄悄改回 manual：命令照旧追加进 `pendingScope`，若重算后没有缺口就直接冻结并记 `auto: true`，有缺口则自然挂在 S1 门禁上等用户。

**补进来只是拿到入场券，还得有人为它作证。** 用户点「补进清单」时，宿主把这批命令记成一份申请单（`flow.scopeRequests`）：命令原文、哪一阶段被拒、当时在做什么、被拒原因、时间都留在上面，工作台在 S1 的文档卡之前摆出这张单子。申请单不是「已批准」，它说明的是「用户同意让这条命令进入待议范围」，而不是「这条命令已经可以跑」。

**验收命令须由 unit / integration 验收标准在 `verification.commands` 中认领。** 只执行已识别的准备动作的命令（如 `mkdir`、`cp` 或 `rm`）随 `scope.commands` 重新审批，S4 会拒收仅由这些命令提供的证据。含验证步骤的命令链仍按原规则核对，适用同样的命令授权和退出码检查。重新提交时，纯前置命令与验收命令都受补录清单对账约束。

**「能跑」与「能证明」是两个判定。** 上面这条规则只保证命令有出处；真正判定一条证据算不算数时，还要看它是不是**这一条**验收标准声明过的。两者不能合并成一个检查：清单回答「这条命令被批准执行了吗」，`verification.commands` 回答「这条命令能证明哪条验收标准」。尤其注意只读命令——它们不进清单也永远被授权，如果拿权限当证明，一条 `git status` 就能给任意验收标准背书。所以 `lib/acceptance.js` 里分成两个函数：`commandAuthorized` 管权限、`commandProves` 管归属，验收证据与 `excluded` 的探测命令都必须过后者（G44）。

为什么要拦「悄悄删掉」：补录是用户在门禁上做过的决定，撤销它只能由用户再走一次「不补」。Agent 自己把命令从清单里抹掉，等于替用户改了一次决定，而且事后从记录里看不出来——申请单就是那个对账凭据。改需求（`revise`）则相反：用户改的是需求本身，范围要重新谈，申请单随之清空；scope 冻结成功后申请单也清空，这次补录以 `supplemented` 记进 `scope.frozen` 事件，事后可查。

这条规则也管住自动模式：`scopeReadiness` 在补录当场就把「还没人作证」报成缺口，于是没人作证的补录命令不会因为 auto 档位而自动冻结——自动通过放行的是「用户已经看过、并且每条命令都有出处」的 scope，不是「用户点过一次补」的 scope。

权限不落在流程里：`shellGrant`、`writeGrants`、`needsWrite`、`directionWriteDeclared` 这些字段已从数据模型删除。快照里若残留这些字段，读盘时由 `repairFlow` 清洗，`hydrate` 再把清洗结果写回磁盘，避免文件里留着 `shellGrant: true` 让人分不清它还算不算数。因此冷恢复不涉及任何「重新授权」：能跑什么，始终只由那份已批准的清单决定。

测试子代理受同一套约束：它按预留的 `childId` 登记到父流程，`childDenial` 用当前流程的 `scope.commands` 判定 shell，写工具与未知变更工具一律拒绝。方向配置被改动、子代理执行失败、无法确认已停止时，一律回到只读隔离，不会因为某个方向「声明过需要写权限」而放宽。

## 报告交件与证据

手工交件和子代理交件按冻结的验收标准归集证据。提交中引用了未知标准或证据格式无效时，回执指出对应条目与原因，同批有效证据仍可入账。同一标准可以由多个方向验证，账本基于当前快照判定，有效失败优先。

子代理优先使用结构化报告。文本中只有一份符合报告契约的候选时可以接收，出现多份有效候选时需要重交。测试计划为每个要点提供稳定 ID，报告使用该 ID 归档，同名要点各自有结果。 手工交件通过 `flowgate_status` 的 `testPlan` 取得 ID。采用 ID 交件时，遗漏的计划要点仍会列为未覆盖。已有的纯文本手工交件可按唯一归一化文本匹配，也可提交自定义方向。

### S3 评审越过

S3 带风险继续（`accept-risk`）和跳过评审（`skip`）都写入 `stages.S3.reviewOverrides`。字段记录决定方式（`risk` 或 `skip`）、决定时间、报告及快照标识、阻塞数，以及当时越过的未核实缺陷、覆盖缺口等事实。无报告跳过时仍保留决定，报告及快照标识为空。快照、门禁回执和审计事件在同一事务内提交。

当前状态和工作台从同一条有效记录投影。报告或阶段变动导致该记录失效时，当前视图停止引用，历史审计仍保留当时的决定及明细。S4 回执分别说明测试验收结果与 S3 评审越过。第 7 版结项证据始终写入 `closure.overrides`，没有有效越过时写 `null`。有越过时保留原始计数和省略计数，明细受证据体积限制。`review.blockingOverridden` 与越过的阻塞数一致，建议仍独立计数。

## 结项方式

S4 出口门禁有三种结束方式，状态、事件与界面文案各不相同，不能互相顶替：

| 结束方式 | 触发条件 | 阶段记录 | 事件 | `flow.closure.kind` |
| :--- | :--- | :--- | :--- | :--- |
| 全部验收通过 | AC 与测试要点全部 `pass` | `status: 'passed'`、`gate: 'passed'` | `gate.passed` | `passed` |
| 带缺口结束 | 存在未通过 / 未覆盖 / 环境受限项，用户显式接受 | `status: 'accepted_with_gaps'`、`gate: 'accepted_with_gaps'`、`gapAcceptance` | `gate.accepted_with_gaps` | `accepted_with_gaps` |
| 跳过验收门禁 | 用户选 `skip` | `status: 'skipped_by_user'`、`gate: 'skipped'` | `gate.skipped` | `skipped` |

`skip` 不是免检通道：S4 的跳过和通过走同一套 `gateValidation`，有缺口时同样要求 `acceptUncovered: true`，只是阶段记录成 `skipped_by_user`、缺口原样留在账本里。此前跳过反而比通过更容易过，点一下就绕开了缺口确认。

带缺口结束前，服务端返回 `closureDecision`，其中 `testId` 标识当前测试报告，`requiresUncovered` 和 `requiresExcluded` 表示需要确认的缺口类别。提交确认时需带回 `testId` 及相应的 `acceptUncovered` 或 `acceptExcluded`。报告重交后，旧确认失效，需要按新预览再次确认。`acceptanceNote` 可选。结项记录保留验收证据的原判定。

三套数字分别统计、分别展示：测试要点失败数（`fail`，只数 `result === 'fail'`）、AC 通过 / 未通过 / 未覆盖 / 环境受限数、测试要点通过 / 失败 / 未覆盖 / 环境受限数。`failed: 0` 只说明没有测试要点判失败，不代表 AC 通过了——AC 一条没过而测试要点零失败是完全可能的组合，界面上两套账并排显示。 只有环境受限项时也需要确认，结项保留缺口状态。

界面上带缺口结束不是一键操作：出口门禁先展开缺口清单（逐条列出未通过的 AC 与测试要点），看清之后才出现「确认结束流程」，点它即接受，不再要求填说明。dock 快捷入口同样不给人盲签：有缺口时给「结束流程（需确认）」与「退回开发修复」，点前者在提示条下方就地摊开逐条缺口，看清后再确认才提交 `acceptUncovered: true`；没有缺口时只留「结束流程」——没有要修的东西，退回开发修复只会多绕一圈。结束后的状态徽标是橙色「带缺口结束」，不是绿色「已完成」；`flowgate_status` 的摘要与 hub 摘要都走 `closureSentence()`，读作「流程已结束：带缺口结束（用户明确接受未通过/未覆盖项）——验收标准 … 测试要点 …」，用户补过原因时追加「；用户补充的接受原因：…」。

放弃流程是终态，但**不抹掉验收账本**：`cancelFlow` 只清 `frozen`、`frozenAt`、`withoutDocApproval` 与各项授权，保留 `scope.data`。原因是一旦连 `scope.data` 一起重置成 `null`，`acceptance_criteria` 随之消失，`acceptanceLedger` 按零条计数，一条「12 项全未覆盖」的流程在放弃后反而显示成「0 条 · 验收通过」。账本反映的是这条流程做过什么，放弃不等于没发生过。

## 升档与回退

升档调整检查深度，不自动扩大 scope。S3 升档时，回退位置取决于已有评审结果：

| 情况 | 结果 |
| :--- | :--- |
| 没有阻断发现 | 使用严格档继续当前流程 |
| 有阻断发现，但没有落在 scope 外的 CRITICAL / MAJOR | 回到 S2 修复 |
| 有 CRITICAL / MAJOR 落在 scope 外 | 回到 S1，先更新范围并重新批准 |

「阻断发现」的口径收在冻结 scope 上：一条发现要同时满足四条才算——严重度不是 `MINOR`、挂得上 `acceptance_criteria` 里的某个验收标准 id（`ac` 字段）、文件在 `in_scope.files_expected_to_change` 内，且已核实。挂不上验收标准或落在 scope 外的发现照样列在评审报告里，但只作提示、不进 S2 的重做清单（它们证明的是范围没划够，不是这一次开发做错了）。这条口径同时约束 `flowgate_review` 与 `flowgate_review_run`，界面上对应的徽标是「未归属验收标准」与「scope 外文件」。`fast` 档只减少默认评审角度与测试方向，界面可折叠展示前三条，底层普通发现不按三条截断。每角度仍有 200 条存储安全上限；超出时 `omittedCounts` 单独保留收到的完整严重度与阻断计数，不能伪造一条 MINOR 代替多条原始发现。`MINOR` 的完整计数与 AC 结果独立：仅有 MINOR 不自动令 AC 失败，零阻断也不能自动令 AC 通过。未核实项保留原严重度，计入 `counts.unverified` / `counts.unverifiedSevere`，但不算阻断且只进入重做建议。

**超限一律拒绝，不做「先截断再判定」**：报告、快照、视觉回执这三处曾经各自「装不下就悄悄扔一部分」，而丢掉的正是会改变结论的数据，所以现在的规则统一成一句——**丢弃必须先于判定发生，并且把丢弃这件事写进返回体**。提交侧不再截断：方向超过 40 个、单个方向的要点超过 200 条、验收证据超过 160 条、评审角度超过 40 个，一律抛错退回，文案明说「宿主没有截断后再统计」「不会替你丢掉排在后面的证据」；`normalizeSubmittedDirections` / `normalizeSubmittedAngles` / `normalizeAcceptance` 里不允许出现 `.slice(`，由 `scripts/verify-checks.mjs` 的「静默截断」规则扫描守住（三个函数改名也会报错，避免规则悄悄失效）。读取侧不再静默：流程快照超过 8 MiB 时照样跳过，但会登记成 `loadProblems`（`reason: 'oversize'`）随 `view` 与 `flowgate_status` 一起返回，工作台写明「没有载入，数据还在盘上」——让用户知道该去处理文件，而不是以为流程丢了。视觉回执从「按时间滚动淘汰 20 张」改成**引用保护**：还挂在 `test.acceptance` 或 `review.acceptance` 的 `evidenceId` 上的回执永不淘汰，其余才按时间淘汰，上限提到 200，返回体带 `layoutEvidenceEvicted` / `layoutEvidenceKept` / `layoutEvidenceLimit`。这样已经通过的视觉验收不会因为又采集了一张回执就倒退回「未覆盖」。

发现契约由 `reviewTool` 的 schema、`normalizeSubmittedAngles` 的 `checkFinding` 与子代理 `runAngle` 共用：参数 schema 容许部分填写的发现，以免宿主先拒整份混合报告；完整性必填规则在 `checkFinding` 逐条执行，子代理也走同一校验器。必填 `kind`（`defect` / `design`）、`file`、`severity`、`summary`、`evidence`（文件里真实出现的 1–64 字符标识符）。缺陷需正整数 `line` 与非空 `repro.when/expected/actual`，期望和实际不能相同；设计问题需 `basis.quote`（源码里逐字存在的一行）与 `basis.conflict`；严重度为 `CRITICAL` 或 `MAJOR` 时需 `counter.attempt` 和 `counter.survived: true`。缺字段的条目存 `angle.rejectedFindings`（只存索引、严重度与缺项），同角度合格发现照常保留；文件读取、标识符、行号或引用不符的合格条目则标 `unverified` 和 `unverifiedReason`。**「未覆盖」只来自显式声明**（G55）：提交方填 `coverage: uncovered` 并写 `executionError`，或子代理产出的报告缺必填字段，该角度才标未覆盖并挡住 S3 门禁。手工交件里「发现缺字段」只进 `rejectedFindings`，不再连带把整个角度判成没评审——否则一条位置对得上、只差一个字段的 MINOR 就能让整份报告交不上去，提交方唯一能过的形态是零发现。全未核实角度或严重发现被丢弃时，门禁拒绝普通通过；跳过评审时，`stages.S3.reviewOverrides` 记录未核实角度及其余评审缺口。子代理的声明结论与按已核实发现推导的结论不符时，`angle.verdict` 保存推导值并用 `angle.verdictConflict` 保存 `declared` 和 `derived`；复用时不重复报告旧冲突。

工作区默认规则记录在 `.dsh-flowgate/config.json`，与流程快照分开；规则继承顺序见[四阶段规则](#四阶段规则)。

回退会重置目标阶段及后续门禁；已有代码保留，不会恢复 Git 状态。回到 S1 另清除当前有效范围和对齐确认，需要重新提交并批准。升档重置评审角度和测试方向，保留开发规则选择。回退到 S2 时清空本轮报告，但不作废发现账本：上一轮说过什么、用户豁免过什么，都跨轮保留。审批链路里没有「整轮复用」这条捷径——评审只看本轮 hunk，账本按 hunk 对账出 `fixed` / `persisting`，所以每轮都必须真的按本轮改动重新下结论，而不是把旧报告搬过来。回到 S1 时账本同样保留，但改动摘要、scope 与规则的前提都变了，下一轮会从新的 diff 重新采集。

S2 的「回到需求分析调整 scope」可以在提交开发摘要前发起。工作台门禁卡负责二次确认，聊天快捷区的 scope 说明可定位到该卡片。确认框会固定打开时看到的流程、阶段和 `rollbackRevision`。服务端发现所依据的状态已经变化时返回 HTTP 409，用户刷新后重新确认。

评审侧另有一本跨轮的发现账本 `flow.findings[]`：每条有稳定 id（文件 + 函数名 + 归一化摘要的哈希，不含行号）、`firstSeenRound` / `lastSeenRound` / `rounds` / `state`（`open` / `persisting` / `fixed` / `waived` / `refuted`）。回退只清这一轮的报告 `flow.review` 与可复用结论，账本与 `flow.waivers[]` 不跟着退。下一轮评审先按本轮 `devChanges.hunks` 对账：hunk 覆盖到的旧条目判 `fixed`，仍被上报的判 `persisting` 且 `rounds` 加一；两件事同时发生时以「仍被上报」为准（`fixedThisRound` 只用来区分「本轮刚判死」与「历史已判死」），否则改过又没改好的问题会被当成新开的一案、轮数永远从 1 重新数（N07）；报告里只出现本轮新增与必须继续上报的持续项，界面前缀「（持续第 N 轮）」。id 不含行号，所以「同一处问题换一个行号再来一次」在结构上不会发生。无阻塞且报告证据完整时，用户可用 `accept-advisories` 确认本轮已核实的指定建议。服务端校验 `reviewId` 与 `advisoryIds`，把选中的账本项标为 `waived` 并写入 `flow.waivers[]`。后来以相同 ID 上报的阻塞发现或未核实发现会重新进入账本。同一批阻塞发现持续 `STALL_LIMIT`（3）轮触发 `flow.rollback.redirected` 改道回 S1（判据与测试侧共用 `lib/ledger.js` 的 `observeStall`，见[打回预算](#打回预算)）。轮转审计每轮额外交给评审一个非改动文件（`reviewAuditCursor` 递增），n 轮覆盖整个 scope。

**「能不能签收」在交件时就要判一次。** 以前只有点按钮时才跑门禁校验：Agent 交完拿到 `decision: 'submitted'` 与 `blocking: 0`，用户一点「通过」才 409「这些评审角度的发现全部未核实」——Agent 不知道，用户点不动，流程原地卡死（N10）。

**拦下之后还得有人把它推回去。** 判据对了不等于路通了：0.2.11 只做到「不再假装成功」，被拦下的产物在界面上没有任何出口，用户手上唯一能点的「退回开发修复」会清空整份报告、重走一整轮 S3（N11）。现在两条路都补齐：

- **补证据重提**：S3 / S4 门禁与 dock 快捷入口都有「请评审补证据后重提」（`requestRevision`）。它只做一件事——把「缺什么」发给 Agent 并记账，**不动 `flow.review`**：重提的前提就是报告还在，只是证据要补。被拦下时 `submitGate` 写 `flow.reviewDefects`（`stage` / `kind` / `items` / `at` / `attempts` / `repeats` / `lastAt` / `lastRequest`），视图投影成 `view.artifactDefects`，门禁徽标显示「待补证据」。
- **点不动要留原因**：`decideGate` 校验失败先写一条 `gate.rejected`（阶段、决定、原因）再抛错，错误对象带 `flowgate.gateRejected`，路由层据此叫醒 Agent——按钮点击与等待器续体两条路径都覆盖。以前 409 只回到浏览器，Agent 那边一直睡着。
- **被拦下的交件不算「已交」**：`gatePending` 加 `!flow.reviewDefects`。否则界面显示「等待确认」并给出可点按钮，点下去才 409——看着能办，实际办不了。
- **连点不重复叫醒**：`attempts` 数的是「用户请求了几次」（按钮上写的就是它，连点也加），有没有真的投递由 `repeat` 与 `lastRequest.ok` 单独记。两件事混成一个数，就再也分不清「用户点了三次」和「Agent 被叫了三次」（G48）。现在 `artifactDefects` 是唯一判据，交件侧与签收侧共用同一份：交件时有缺陷就返回 `needs-revision` + `revisions` 数组，产物照常落盘（Agent 要能看到是哪一条对不上），但门禁请求不登记、`flowgate_wait` 也不挂起。交件时**不判**的只有两类：评审后代码已变（外部条件，交件那一刻还不知道）与验收缺口（要不要带缺口通过得用户拍板）。

**「被拦下」不等于「只能补证据」。** 0.2.12 把重提的路打通了，但还有一半没答：如果某个角度就是核不动，用户手上的报告永远补不齐证据，界面上只剩「重提」与「退回开发」两条路，后者会清空整份报告、重走一整轮 S3（N12）。带风险继续（`accept-risk`）本来就有，只是被 `gateValidation` 顺手拦掉了——`decision !== 'skip'` 把「pass 要拦」扩大成了「accept-risk 也要拦」，于是一个出口被自己的校验堵死。现在校验只对 `pass` 生效；`accept-risk` 是用户明确拍板的越过，拦它等于取消这个决定。

`accept-advisories` 使用独立的 `accepted_with_advisories` 阶段状态与 `gate.advisories_accepted` 审计事件。建议签收会更新豁免计数，验收标准仍保留原状态。

能不能越过由 `riskOverrideOf(flow)` 判，它调的就是 `gateValidation(flow, 'accept-risk', …)`——界面按钮、Agent 读到的说明、真正点下去的那一刻，用的是同一份判据。为什么不在界面里写「有缺陷就给按钮」：那样按钮能点、点下去 409，又回到 N10 的老问题。签收后，`stages.S3.reviewOverrides` 记录报告身份、阻塞发现及越过的评审缺口。带风险继续和跳过评审的审计事件均保存对应记录（G49）。

还有一处必须互斥：`submitGate` 被缺陷拦下时，如果上一份产物已经把门禁请求登记上了，要先 `endGateRequest(flow, 'blocked')` 收尾。否则界面显示「被拦下」、记录显示「还在等」，两个都合法，用户与 Agent 各信一边。

**「该读哪些文件」只能算一次。** 评审的必读清单与校验清单必须来自同一份 `reviewTargetPlan`：提示里写「必须全读」的文件，就是校验时逐项核对 `checkedFiles`、读取记录与首尾证据的那批；提示里写「读到即可」的轮转审计文件，校验时就不能要求它写进 `checkedFiles` 或给证据。这不是洁癖——只要校验在子代理跑完之后自己重新推导一次「应该读什么」，两份清单就会各自漂移，而漂移的方向几乎总是更严：`runAngle` 曾经用整个 scope 当必读集合，于是多文件 scope 只改了其中一个文件时，用户按提示做对了，角度仍被判未覆盖，报错还指向提示里从没要求读的文件（G45）。所以 `reviewTargetPlan(flow)` 在评审入口调用一次，随 `collectChildReports` 透传给每个角度，`anglePrompt` 与 `reviewReadGaps` 都只消费这一份；审计池也只收磁盘上真实存在的文件，否则排进一个不存在的文件会让这一轮永远「没读完」。hunk 触及 scope 外的文件单独标 `outOfScope`，提示里明说「不是 scope 内缺陷」，既不静默放过也不当成 scope 内的错。

**「排版不是内容，但行内空白是。」** 评审的 `basis.quote` 与源码行比较时，只忽略行首行尾空白（空格、制表符、全角空格、`\r`），行内字符必须逐字一致，且只写一行——判据只有一处 `quoteMatchesLine`，口径文案只有一处 `QUOTE_RULE`，工具 schema 与评审提示都从它取，免得「文档写逐字照抄、判据却已放宽」这种反向漂移（G46）。为什么放宽首尾：子代理交回的是 JSON，模型最常丢的就是行首缩进，少两个空格不说明它抄错代码，只说明它没把排版抄回来；旧判据是整行逐字节相等，于是丢缩进被判「这行不存在」，整条角度全部未核实、门禁点不动（N13）。为什么守住行内：`const a = b` 与 `const a=b` 是两种写法，行内一变就说明引的不是同一行。代价是同一段代码的不同缩进不再可区分——定位本来就靠 `file` 与 `evidence` 标识符，不靠缩进。

工作台会记住上次停留的位置：切到别的会话再点侧栏进入时，面板按 `localStorage` 里的 `dsh-flowgate.hub.memory.v1` 恢复到上次的工作区目录、展开的流程详情与流程记录分页。
恢复顺序是先按目录进工作区页，再在列表里按 `sessionId` 找回那条流程；记忆里的目录已经从名单移除时回首页，避免停在「目录不可用」；主动点「工作区列表」时记忆一并清到首页。
存储不可用（隐私模式、被策略禁用、配额已满）时读写都静默失效，面板照常显示，只是不再记忆。

退回只生效一次：同一目标阶段在 10 秒内重复触发时只记一条 `flow.rollback.skipped` 事件，不再二次重置刚重做的阶段产物——门禁工具被中断后宿主补发的排队消息与工具自身返回值可能各带回一次退回，第二次不应把 Agent 刚改好的东西清掉。判定同时要求当前阶段已在目标阶段，推进到后续阶段后的正常回退不受影响。补发消息是状态通知而非新指令：明确当前阶段，并要求不要再次回退、不要重新提交上一个门禁的产物。退回前先保存本轮修复清单，退回返回值和唤醒消息携带同一份重做输入：评审位置、严重度、AC 与问题描述，以及测试失败、未覆盖或环境受限的要点及原因。只作建议的发现与阻断修复分开说明，不能把 scope 外事项偷偷变成开发授权。

S3 与 S4 的「更多操作」里都有「回到需求分析调整 scope」，点它直接退到 S1（服务端按 `to === 'S1' ? 'S1' : 'S2'` 映射，不经 S2 中转），代价是本轮评审与测试全部作废。只想补被拒的命令时不用点这个：命令被拒的那一刻已进待补队列，门禁卡上会给出二选一，选「补」同样保留已写好的文档，只把命令追加进清单再重新批准。

## 四阶段规则

工作区规则统一包含 S1 分析检查项、S2 开发规则、S3 评审角度、S4 测试方向。S2 仍保留五条内置规则：只改 scope 内文件、不引入未声明依赖、显式处理错误路径、不留调试残留、遵循既有代码风格。

工作区页的「工作区规则 → 编辑规则」无需需求或会话。四阶段导航保留各自草稿；内置条目可启停、自定义内容、对照原文与恢复，新增条目可增删改。预览档位只决定默认启用项，内容自定义与条目启用分别保存。全部修改在点击「保存规则」时一次落盘，取消、Esc 或关闭不保存；单项恢复与阶段恢复也只修改草稿。

各阶段在状态、界面清单与实际执行时使用同一份有效配置：S1 注入分析提示，S2 展示开发清单，S3/S4 按启用角度或方向组织子代理；主会话降级执行时，状态清单也逐项提供有效条目的 ID、名称、检查要点与来源。S3 的状态清单同时提供有效开发规则，供主会话正确性与风格评审逐条核对。除修改范围守卫外，规则依靠检查与评审执行，不代表每一条都有独立的自动阻断机制。测试方向只决定验证什么，不决定能执行什么：测试子代理始终只能跑 scope 清单里的命令，代码写工具一律拒绝，方向级没有单独的权限开关。S3 评审子代理还会按固定边界矩阵（输入形态、字符集、路径形态、长度、其他边界）对被改函数逐维度枚举，一次性报全全部 missing 分支，summary 带「[函数 · 分支]」前缀，不按发现顺序增量上报。测试要点除 `pass` / `fail` / `uncovered` 外还可标 `excluded`：当前环境确实测不了（例如需要真实网络或宿主能力），必须同时给出 `excludeReason`；只标 excluded 不给原因按未覆盖处理。`excluded` 是带原因的环境受限记录，必须与失败、未覆盖分别展示；用户显式接受例外也不把该验证变成 `pass`。缺少已认证的真实桌面端接入时，视觉验证应记录为未覆盖，并说明缺少哪项接入证据。

每条冻结 AC 都维护 `method`、`procedure`、`status`、`citations`、`command`、`exitCode`、`version`：方法说明用自动化、人工或真实视觉校验，步骤必须可复现，状态反映实际验证结果；`citations` 指向证据真正所在的位置（文件 + 行号 + 该行里逐字符照抄的关键片段），宿主会读文件核对——文件须在冻结 scope 内或是 `test/` 下的测试文件、行号须在文件范围内、关键片段须在行号 ±3 行窗口内真实出现，对不上按未覆盖计，行号漂了也不会误判；自动化通过还须给出 scope 命令清单内实际执行的 `command` 与必须为 0 的 `exitCode`；版本标明实际验证的内容指纹（由工具在提交时盖戳）。运行版本可信度由 `runtime.status` 单独报告，刻意不参与内容指纹：重载插件、重新生成模块 revision 这些与代码无关的动作不该让全部证据判成版本不一致。方法或步骤空缺、无证据或版本未核对时，不得从零阻断、MINOR 数量、门禁已走完推导出 AC 通过。实现完成、验证完成和运行生效是三项独立结论，交付记录逐项写明。

### 规则跟工作区走

工作区页保存的默认规则写入下列文件。流程内单独调整则保存在流程快照中；选择「保存为工作区默认」后，该流程也恢复跟随默认。未单独设置规则的流程（包括已有流程）会使用当前工作区默认：

```text
<工作区>/.dsh-flowgate/config.json
```

生效顺序是三层，后者覆盖前者：

| 层 | 存在哪里 | 何时失效 |
| :--- | :--- | :--- |
| 内置默认 | 插件代码 | 不会 |
| 工作区默认 | `.dsh-flowgate/config.json` | 保存恢复后的内置默认，或在流程设置中清除默认 |
| 本次流程临时调整 | 流程快照中的阶段选择与自定义条目 | 当前阶段选择恢复跟随默认，或 S2 保存为工作区默认；不用于其他流程 |

工作区配置版本为 `2`，`stages.S1` 至 `stages.S4` 各保存 `null` 或 `{ ids, custom, edits }`：`null` 跟随内置，`ids: null` 按当前档位选择，空数组明确禁用全部；`custom` 保存新增条目，`edits` 保存同 ID 内置条目的内容替换，内置原文始终保留。旧版本的 `rules` 仍映射为 S2，兼容写入也只更新 S2；恢复某阶段不会删除其他阶段配置。

工作区默认**不存 scope、不存门禁决策**。这些都是一次性授权或流程内状态。规则配置可提交进版本库；流程快照、事件日志与冻结范围属于运行记录，应当忽略。

界面会明确标出当前来源（内置默认 / 工作区默认 / 本次流程临时调整），保存后本次流程也改为跟随默认，不会出现「标签说跟随默认、实际还是旧配置」的不一致。切换档位只重置评审角度与测试方向，不动规则选择。

## 门禁模式：自动通过 / 每步确认

流程级字段 `gateMode` 决定每个阶段出口是自动放行还是等用户点按钮，**任何阶段都能切**，切换立即生效：

| 模式 | 行为 | 默认 |
| :--- | :--- | :--- |
| `auto` 自动通过 | 体检没有阻塞项就直接进入下一阶段；有阻塞项就停下来，并在门禁卡上列出原因 | fast 档 |
| `manual` 每步确认 | 每个阶段出口都等用户点按钮，与旧行为一致 | strict 档 |

自动通过**不放开任何权限**：它只跳过「点通过」这个动作，不代替用户批准 scope 命令清单、不代替用户接受验收方案缺口。判定口径与手动通过完全一致（S3/S4 直接复用 `gateValidation`），所以自动通过不可能放过手动通过不允许的东西。

各阶段的阻塞条件：

| 阶段 | 自动放行的条件 |
| :--- | :--- |
| S1 | scope 体检的 `blockers` 与 `risks` 都为空。判据逐条记录验证方法与步骤，包括人工核验 |
| S2 | 开发快照完整（`snapshot.complete`），且没有待决定补录的文件 |
| S3 | `gateValidation` 通过：无阻塞发现、角度均已覆盖、快照一致 |
| S4 | `gateValidation` 通过，测试要点无失败且验收账本无缺口（`excluded` 不算缺口）。人工核验通过项列出当期可核对的证据位置 |

自动放行会记进流程：`autoPassed[阶段] = { at, snapshot }`，并写 `gate.auto_passed` 事件；没自动放行时把原因写进 `gateBlockers`，界面据此回答「这一关为什么没自动过」。自动模式遇到阻塞项时不挂起：`awaitGate` 当场返回阻塞项（`waitReason: auto-blocked` + `blockers`），门禁按钮照样可点（G57）——挂到超时的那段时间里 Agent 既做不了下一阶段的事，也不知道该修什么。模式切换写 `gate.mode.changed`，并唤醒正在等待的门禁重新判定——所以手动模式挂起时切到自动通过会当场放行。

**按钮可点 ≠ Agent 还在等。** 门禁等待挂在工具调用上，工具超时、宿主重启或被新的等待取代时等待器就没了（`GateHub.wait` 收到 abort 会 `finish({ kind: 'aborted' })`），但产物已经落地，所以按钮继续可点、`gate.interrupted` 为真——这是为了不剥夺用户的批准权，不是允许 Agent 自己往下做。两边必须同时成立：

- **Agent 侧**：中断只可能发生在 `flowgate_wait` 上——交件工具早已把产物写完并返回了（`flowgate_review_run` / `flowgate_test_run` 两个宿主驱动入口除外：它们把跑子代理、落盘、等签收放在同一次调用里，中断落在自己身上，见本节末尾）。`flowgate_wait` 中断时返回 `decision: 'halt'`，并带一份 `submitted` 回执（`{ kind, label, id, detail }`），提示里写清「本阶段的X已经提交并保存（id …）、这次不需要重新提交，也不要再调用 flowgate_xxx」——重跑一遍评审只会覆盖上一份结论、白烧一轮 token。同一个 `halt` 明确要求不要继续做后续阶段的工作、也不要假设已经通过；用户点按钮后宿主补一条唤醒消息，Agent 从 `flowgate_status` 接着走。`flowgate_status` 的摘要里也有一行「本阶段产物」，不看门禁卡也能确认东西已经交上来了。
- **提交幂等**：`flowgate_review` / `flowgate_test` 在写盘前比对上一份产物（`sameSubmission`），内容完全相同就返回「已经提交过、本次没有重复提交也没有覆盖」，不再整体覆盖——重复提交在协议上是允许的（只查阶段），所以幂等要由工具自己兜。
- **点完要有回音**：门禁卡与快捷入口在提交成功后给出「决定已生效」的一句，并按当时有没有等待器分成「已经直接收到」与「排在这一轮结束后送到」两种说法。旧文案「点按钮叫不醒 Agent」与事实相反：`applyAction` 在 `delivered` 为假时本来就会补发一条消息。
- **宿主侧**：交件生成稳定的 `gateId`，等待重挂沿用原编号。签收把决定和回执一并保存，写盘成功后通知等待器。`flowgate_wait({ gateId })` 先查这张门禁的回执，先签收后等待、重复查询及重启后均可取回。编号没有回执且已失效时返回 `stale`。未交件时会提示先交件。

少了任何一边都会变成「用户自顾自批准、Agent 自顾自干活」。

**交件与等签收是两个工具。** `flowgate_doc` / `flowgate_gate` / `flowgate_review` / `flowgate_test` 写完盘就返回（`decision: 'submitted'`、`submitted` 回执、`gateId`），门禁随之打开；`flowgate_wait` 才挂起。这样中断只可能落在「等签收」上，Agent 没有「这次没交上」的解释空间。代价是多出一个失败模式：交完忘了调 `flowgate_wait`，门禁开着却没有等待器——用户这时点按钮仍然生效（`applyAction` 会本地推进并补发消息），只是 Agent 要等到下一轮才知道，所以交件工具的提示与 `description` 都点名「接下来调用 `flowgate_wait`」。`flowgate_review_run` / `flowgate_test_run` 是这条原则的例外：它们把「跑子代理、落盘、等签收」放在同一次调用里，落盘后直接挂起，中断时返回 `decision: 'halt'` 与 `submitted` 回执。描述与 output schema 都按这个行为写——schema 缺 `submitted` / `waitReason` / `willWake` / `gateId` 时，中断回执会在输出校验处被挡掉。

**唤醒值只有两种形状。** 门禁的唤醒不再是「一个随手可变的 `kind` 字段」，而是协议：`{ type: 'decision', decision }` 与 `{ type: 'signal', signal }`，消费端穷尽分支，遇到不认识的值直接抛错——安全方向是「看不懂就报错」，不是「看不懂就当通过」。

- **叫谁必须说清**：`GateHub.notify` 的第二个参数必填，取值 `'doc'` / `'gate'` / `'answer'`；需要发给任意等待器时显式传 `null`，省略不再等于「谁在等都行」。返回值是三态 `'delivered'` / `'no-waiter'` / `'kind-mismatch'`：只有 `'delivered'` 允许调用方本地推进，另外两种必须报冲突或走迟到落盘——「送不出去」与「没人等」是两件不同的事。
- **决策类唤醒只传信号**：等待工具按 `gateId` 读取已保存的决定和交件信息。`decideDoc` / `decideGate` 校验决定。自动通过也保存回执，再返回下一阶段。
- **重判类信号在 `awaitGate` 一处消化**：`mode-changed` / `commands-decided` 收下后继续等；`scope-reopened` 对文档等待器是「文档已保留、scope 未批准，原地继续等」，对门禁等待器则带着「用户补了哪几条命令」交回调用方。补与不补都要同时通知 `gate` 与 `doc` 两种等待器，并把命令原文随结果交出去。
- **升档退回就是退回**：不另造一个 `interrupted` 决策值，统一走 `back`，评审工具照常返回 `reject`。

## 命令清单要「合适」

`scope.commands` 是 S2 构建、S4 测试的唯一放行依据：命中清单的命令直接执行，界面上没有任何别的开关。清单为空等于把执行范围收窄到只读命令，跑到一半才发现命令没批准，就只能等门禁上的待补决定。因此 S1 提交 scope 时要求：

- **命令从项目读出来**：`package.json` 的 `scripts`、测试框架配置、`tsconfig`、`Makefile`。凭印象编的脚本名会在 S2 第一次跑构建时炸。
- **标注来源与对应 AC**：`command_sources: [{ command, from, acs }]`。它不进冻结的 `scope.json`，只用于界面标注和体检依据。
- **不要过少也不要过多**：过少 → 执行时被拒、门禁上多一道待补决定；过多 → 批准了一堆用不上的权限。

运行 Node 验证脚本时，清单、验收命令和实际执行要使用同一种运行方式与执行目录。`node scripts/verify.mjs` 直接执行脚本，`node --test scripts/verify.test.mjs` 使用 Node 的测试运行器。要使用两种运行方式，就分别把命令列进清单。文件清单批准的是改动范围，执行脚本仍需把命令列进 `scope.commands`。 S4 自动模式还会核对宿主采到的实际执行记录。请让验证脚本输出断言或可核对的结果，并在报告里填写实际命令、退出码和证据引用。

新建验证脚本时，在改动清单中逐项列出该文件，并把具体命令同时列入 `scope.commands` 与对应 `unit` 或 `integration` 验收项的 `verification.commands`。优先使用相对执行目录、以正斜杠分隔的 `.js`、`.cjs` 或 `.mjs` 单文件路径。在子目录执行时，为两处命令声明写相同的 `[目录]` 后缀。S4 提交实际运行的命令、退出码和证据引用。

`scopeReadiness` 现在同时检查过少与过多，风险码如下（另有三条硬阻塞：`missing-id`、`duplicate-id`、`ac-without-method`——验收标准必须显式声明 `verification.method`，系统不会按正文措辞替它猜）：

| 风险码 | 含义 | 后果 |
| :--- | :--- | :--- |
| `no-test-command` | 有可执行验收标准，但清单里没有测试命令 | 缺口，需显式接受 |
| `ac-without-command` | 某条可执行 AC 没有任何命令对应（需 `command_sources` 才逐条判） | 缺口，需显式接受 |
| `integration-without-test-file` | 声明集成验证但没有测试文件 | 缺口，需显式接受 |
| `procedure-file-outside-scope` | 验证步骤里写着要改 scope 之外的文件（只按含变更动词的分句判：只读核对同一个文件不算，`when` / `then` 里的路径不参与） | 缺口，需显式接受 |
| `visual-without-measurement` | 声明 `visual` 却没在 procedure 里写怎么量（自动采集只支持左右边界） | 缺口，需显式接受 |
| `layout-method-suspicion` | 正文读起来像视觉结果（出现 width / 对齐等），却声明为 `unit` / `integration` | 只提示，不阻塞；方法仍由声明决定 |
| `over-broad-command` | 出现 `npm *`、`node *`、`npm exec *`、`pnpm dlx *` 这类以 `*` 结尾的通配（带 `[目录]` 后缀的同样算：`isBroadCommand` 先剥后缀再判，加个目录洗不成合规条目），或条目数超过 `max(8, 可执行 AC 数 × 2)` | 阻塞，提交时就退回 |
| `command-not-applicable` | `npm run <script>` 的脚本在「它真正执行的目录」里不存在：带 `[dir]` 后缀的条目读 `dir/package.json`，没有后缀才读根；子目录里没有 `package.json` 时不猜也不报 | 缺口，需显式接受 |
| `command-script-unresolved` | 脚本名对得上，但脚本体第一段命令点名的路径在仓库里找不到（`test: "node scripts/run-tests.mjs"` 而该文件已删） | 缺口，需显式接受 |
| `command-runtime-missing` | 命令用到的可执行体在这台机器上跑不起来：名字找不到、同名的是文件夹、有文件但没有执行位（POSIX 下缺 `chmod +x`），或者它本身在、它依赖的解释器不在（`npm` 在而 `node` 不在） | 缺口，需显式接受 |
| `command-without-ac` | 命令没挂任何 AC（可能用于构建或静态检查） | 只提示，不阻塞 |

`npm run *`（以及 `pnpm run *`）不算超宽：它只能在 `package.json` 的 `scripts` 里选，范围本身有限，插件一直支持这种前缀通配。这是登记表里唯一声明了有界写法（`bounded`）的通配，其余一律按「以 `*` 结尾就是超宽」判。`yarn run *` 与 `bun run *` 不在其中：yarn 1 的 `run` 找不到同名 script 会回退到 `node_modules/.bin` 里的任意可执行，`bun run` 能直接执行任意文件——两者都等于「任意代码」，不是「一份 scripts 清单」。

判据与执行侧共用一条：`scopeCommandMatches` 对 `xxx*` 是前缀放行，所以 `npm exec *`、`pnpm dlx *`、`docker run *` 与 `npm *` 是同一个洞——等于授权安装并运行任意第三方包。这里刻意不枚举危险子命令（`exec`、`dlx`、`publish`…）：枚举只覆盖想得到的那几个，`npm x *`、`uv run *` 换个写法就漏了。

### 解释器与生态登记表

`lib/ecosystems.js` 是宿主判定 shell 命令时唯一的事实来源。它把此前各自为政的四份名单收成一张表：只读白名单、纯解析命令、逃逸检查里的解释器内联名单、验收体检里的测试命令识别与超宽判定。表里每条生态记录解释器名（`runtimes`）、包管理器名（`managers`）、标志文件（`markers`）、内联执行标志（`inline`）、纯解析标志（`parse`）、版本探测参数（`version`）与测试命令正则片段（`test`）。

为什么要收敛：这四份名单原本是四段写死的正则，加一个语言要改四处，改漏一处不会有任何报错。实测就是这样——`php -r 'unlink(...)'` 能执行任意代码，却因为 php 根本不在名单里而一路放行。现在新增生态只改 `lib/ecosystems.js` 一处，由插件代码维护，不暴露成用户配置项：用户不知道「本项目的解释器该不该算登记过」，让他勾选只会变成另一种照勾。

表里已登记 Node.js、Deno、Python、PHP、Go、Rust、Java、.NET、Ruby、Elixir、Perl、Lua、Shell、PowerShell、Windows 命令解释器、Make / CMake。任何一项写错只会收紧或放宽「识别」，不会放宽「写盘检查」：逃逸字符那部分与这张表无关。

两条派生规则值得单独说明：

- **只读命令不再只认 node**。`node --version` 之外，登记过的生态都能跑自己的版本探测（`php --version`、`python -V`、`cargo --version`），也能跑纯解析命令（`node --check`、`php -l`、`bash -n`、`tsc --noEmit`）。非 JS 项目在 S1 连 `php --version` 都跑不了的日子结束了。
- **解释器身份归一化**。清单里写 `node test/host.test.mjs`、实际执行时是 `C:\...\node.exe test/host.test.mjs`，这是同一条命令，只因为路径写法不同不该被判成「清单外」。`scopeCommandMatches` 按登记过的可执行名归一化后再比参数；没登记的名字仍按原文精确比较，否则任意同名脚本都能借用清单里的授权。

### 可执行性体检

清单写对不等于跑得起来。`projectProfile` 会读 `package.json` 的 `scripts`、`tsconfig`、`Makefile` 与各测试框架配置，据此判断命令「该不该存在」；但很长一段时间里，没有任何一处判断这个可执行文件「这台机器上有没有」。于是裸 `node test/x.mjs` 一路通过 S1 体检、在 S1 门禁上被批准，到 S2 才被 shell 自己以 127 拒绝——那时用户已经批过 scope 了。

现在 S1 提交 scope 时多一道 `command-runtime-missing`：对清单里每条命令取首个 token，若该名字属于登记表、且仓库里确实声明了对应生态（`markers` 命中），就用宿主进程的 PATH 与 `PATHEXT` 解析它是否存在（带目录的写法直接 `existsSync`：绝对路径原样查，`./gradlew`、`tools/node` 这类相对路径相对仓库根解析，不按宿主进程的 cwd）。找不到就记一条缺口，提示把绝对路径写进清单或先装好它。

只查第一个 token 有个明显的洞：`npm` 本身就是个 node 程序，`composer` 是个 php 程序，`prove` 是个 perl 程序——包管理器在、解释器不在的机器上，首 token 查得到，命令照样跑不起来。所以登记表每条生态多一个 `needs` 字段，写清「这个名字必须先有谁才能跑起来」（`npm` / `pnpm` / `yarn` / `npx` / `corepack` → `node`，`composer` → `php`，`pip` 家族 → `python` / `python3` / `py`，`bundle` 家族 → `ruby`，`mvn` 家族 → `java`，`prove` / `cpanm` / `carton` → `perl`，`luarocks` → `lua`，`cargo` → `rustc`，`mix` → `elixir`；`go`、`dotnet`、`deno`、shell、PowerShell、`cmd`、`make` 是自包含的，留空）。体检顺着查一层，缺了就并进同一条缺口，并在文案里点名缺的是哪一层：「`npm` 在，但它需要的 `node` 不在」。

依赖写成候选列表而不是单一名字，是因为同一个东西有多个叫法：`python` / `python3` / `py`、`lua` / `luajit`。**任一存在即算通过**——Windows 上只有 `py` 启动器的机器不该被判成缺依赖。未登记的名字一律返回空列表，不猜。

刻意收窄的两处：只核对「仓库里声明了这个生态」的命令，空目录里写 `node test/x.mjs` 无从判断，跳过比误报有用；只往下查一层依赖，`npm` 拉起的 `node` 里再 `require` 了什么、`mvn` 要的 JDK 版本够不够，静态都看不出来。

静态体检管不到的那半，交给 S1 的版本探测：`node --version`、`php --version` 这类命令属于只读白名单，任何阶段都放行，提交 scope 前对清单里每个工具跑一次，跑不通就把绝对路径或替代方案写进清单。这一步是 `flowgate_doc` 工具描述里的硬要求，不是可选建议——文件在不在能查，跑起来报不报错只有真跑一次才知道。绝对路径的探测（`C:/…/node.exe --version`）不在只读白名单里，S1 会被拒；所以探测要用裸名，报「找不到」恰好说明该把绝对路径写进清单，交给 S2 按清单放行。

用风险码而不是阻塞项，是因为它不该由用户拍板接受：缺命令、缺测试文件、步骤越界都是 Agent 该补齐的东西，让用户点「接受」等于把返工责任转给不懂的人。所以风险在提交时就退回，两种档位一致——`fast` 档不再把它算进门禁项停在门禁卡上，因为它根本走不到门禁。

## 打回预算

S4 退回只有 S2 一个目标，所以「AC 本身测不了」的缺口回 S2 改代码永远修不好；评审侧同理——同一处发现在 S2 改不动（判据有争议，或这条 AC 本身不成立）时，再退一轮只是把同一段代码重采样一遍。两侧因此共用一条判据（`lib/ledger.js` 的 `observeStall`）：同一批 key 连续退回 `STALL_LIMIT`（3）轮时，`rollbackTo` 把目标改成 S1（写 `flow.rollback.redirected` 事件，测试侧带 `gaps`、评审侧带 `findings`）：要么改 scope 换验证方式，要么显式接受缺口。改道后从第一轮重新数起：`streak` 置 1、`redirects` 加一、记下 `redirectedAt`。不重置的话，用户回 S1 改完 scope 再退一次就是第 4 轮，立刻又被扔回 S1——补救路径等于只给一次机会。

判据是**未通过 AC 的身份集合**，不是「id + 状态」拼出来的签名（`lib/acceptance.js` 的 `testStall` 与 `gapKey`）。身份由 id、验证方法（`method`）、验收步骤（`procedure`）三者一起构成：改道 S1 的用意就是换一种能量测的验收办法，而用户改的往往正是 `procedure`，id 一个字没变。只认 id 的话，改完再退一次又被判成原地打转，改道等于没生效。所以身份集合相同才累加，换一批（多一条、少一条、换一条、换了验证方法或步骤）就重置为 1；状态抖动（`fail` → `uncovered`）不算新缺口；顺序不参与比对。写成「id + 状态」两头都判不准：换一批不同的问题只要数量与状态组合相同就被当成原地打转，真在原地打转时状态一变又数不出来。

改道必须可见：退回文案念出「卡在哪几条 AC、各是什么状态、连续几轮」，工作台门禁卡给出「还剩 N 轮」的倒计时，最后一轮明说「下一轮退回还是同一批就会改道 S1」。倒计时的轮数按「同一批还能再退几次」算，不是再减一：`TEST_STALL_MAX - streak`，streak 为 1 时是还剩 2 轮。回到 S1 后换一张说法（`redirectNotice`）：已从测试阶段改道几次、卡在哪几条 AC、以及「换一种能量测的验收办法会重新计轮次，照原样重交就又会改道」——不然用户只看到阶段突然变成 S1，不知道自己是被请回来的。

评审侧的卡住记录是 `flow.reviewStall`（`{ keys, streak, reached, redirects, history, redirectedAt }`），key 是**本轮仍上报的阻塞发现 id**（`reviewStallKeys`，排序后比对）：id 由文件 + 摘要里的符号 + 归一化摘要算出、不含行号，改完换个行号仍落回同一条，所以「换个位置提同一件事」不会让计数归零；本轮一条阻塞都不剩时清空记录，下次从头数。这里刻意不读账本的 `rounds`：`rounds` 跨改道累加，改道后第一次退回又是第 3 轮，等于换方案零次机会。

`flow.lastRedirect` 只在真的因连退上限改道时置位（`side: 'test' | 'review'`），退回文案据此区分「连退改道」与「升档之类别的原因退回 S1」——把后者也说成改道，用户会以为系统判定他改不动代码。

`flow.reviewHistory[]` 每轮记 `{ round, blocking, advisories, at }`（最多 5 条），工作台在评审卡上画「每轮阻塞 / 建议」趋势：单轮数字看不出是在收敛还是在发散，连退几轮时这几行才是判断依据。

退回清单有**两份说法**：`remediationList` 已经把条目分成 `items`（必须修）与 `advisories`（可商量），发给 Agent 的却只有 `items`（`agentNote`），建议只报条数并注明「不计入修复要求、不要主动改」；界面另给一份含明细的清单（可展开、可一键接受）。混成一条消息发出去的话 Agent 会全修，于是每轮都修出新发现，又回到同一个循环。

## 退回单与退回累计账

一次「退回」要回答四个问题，各占一个字段，谁也不能顶替谁（`lib/rollback.js` 是这套结构的唯一出处，纯函数、可单测）：

| 字段 | 回答 | 例 |
| --- | --- | --- |
| `trigger` | 谁发起的 | `user` / `review` / `test` / `upgrade` / `command-denied` |
| `reason` | 为什么退 | `review-rejected` / `test-rejected` / `scope-commands-missing` … |
| `evidence` | 依据什么 | 被拒命令原文、阻塞发现、没过的验收项 |
| `note` | 一句话补充 | 「命令清单缺少：npm test、node scripts/x.mjs」 |

以前这几件事挤在 `reason` 一个字符串里：命令被拒之后的人工退回也记成 `'user'`，与用户主动点退回长得一模一样，按 reason 做的任何统计都会算错（G28）。现在 `trigger` 说「这条路是谁走的」，`reason` 说「为什么走」，两者正交；`rollbackTo(flow, stage, order)` 只收对象，`makeOrder` 校验不过就在入口抛错——退回是状态机里最贵的一步，记错比记不上更糟。

发起方由**界面声明**，服务端不再从阶段差反推：同一个「退回」按钮在不同阶段是不同的事，只有点它的人知道自己是「改范围」「补命令」还是「退回修复」。`lib/client.js` 里工作台与快捷面板各 4 处退回按钮全部显式声明 `trigger`（`gate(decision, to, extra)` 的 `extra` 原样并入 payload——早先工作台那版只声明两个形参，`extra` 会被静默丢掉，声明了等于没声明）；scope 面板的「重做文档（回 S1）」在有 `pendingCommands` 时带 `trigger: 'command-denied'` 与命令原文，那条路径正是「命令被拒 → 退回」的出口。未声明 `trigger` 的老客户端由 `fallbackTrigger(stage, to)` 兜底（S4→非 S1 为 test、S3→非 S1 为 review、其余 user）。**声明了但取值不合法**与非法 `reason` 一样在入口抛错——同一张单不能一个兜底一个报错，否则「记错了」会被兜底悄悄藏起来。

`flow.rollbacks` 记「这条流程一共被退回几次」：`{ total, byTrigger, byReason, skipped, last, log }`。与 `testStall` 分工不同——`testStall` 判「是不是在原地打转」，会重置也会清零；`rollbacks` 只增不减，跨回退累积，回到 S1 清 scope、清产物也不清零，因为「被退回几次」是流程级事实。`log` 只留最近 20 张退回单（`ROLLBACK_LOG_LIMIT`），复盘要看的是「这次为什么退」，不是全部历史。`last` 永远是对象，空记录是 `{}`（N01）：`output.schema` 把 `last` 声明为 `object`，`null` 会被宿主按 `value.rollbacks.last must be an object` 拒收；构造（`emptyRollbacks`）、修复（`repairRollbacks`）、状态工具与全局清单（都走 `rollbacksView`）、客户端读同一套约定，判「有没有单据」只能看单据自己的字段（`id` / `trigger`），不能只看对象真假。

`byTrigger` 与 `byReason` 同时维护：前者回答「评审侧退回占几次」，后者回答「测试没过占几次」，任何一档都不再混着两种事。被幂等拦下的重复退回（已经在目标阶段、10 秒内又一次退向同一目标）不计入 `total`，只累加 `skipped`——状态没动，算进去会虚增次数。判据刻意**不比原因**：连点两下、或门禁工具被中断后补发的排队消息，reason 往往与第一次不同，按原因判会漏拦，而漏拦的代价是刚重做的产物被清掉。

每张退回单有编号 `RB-N`，与流水里那条 `flow.rollback` 事件一一对应，事件 `detail` 原样落盘 `{ from, requestedTo, to, trigger, reason, note, evidence, redirected }`——界面上看到的说明与流水里记的说明是同一份，不存在「界面有、流水没有」。

可见处：`flowgate_status` 的 `rollbacks` 字段与 summary 一行「本流程已退回 N 次（用户退回 2 · 评审退回 1）」、工作台门禁卡的退回说明与最近一张单的说明 / 依据、主视图的「退回说明」卡（各阶段都显示，以前只在 S2）、全局清单行尾的「退回 N 次」。流程结束后仍保留，复盘时比只看当前阶段有用。

## 左侧栏面板（先选工作区）

插件注册三个插槽：`sidebar.panellist` 放一个图标入口、`main` 放对应面板，两者的 id 都必须是 `flowgate-hub`（侧栏条目 id 与 `main` 的 key 同名才会打开面板，这是宿主的导航约定）；第三个是会话输入框卡片上方的 `conversation.input.dock`，见本节末尾。

面板是**全局面板**，不绑定会话，因此拿不到 `sessionId`。它维护的是一份**用户自己添加的成员名单**，不是宿主工作区全集——没加过任何东西时面板是空的。名单存在用户级目录，不在任何工作区里：

```text
<DSH_FLOWGATE_HOME | ~/.dsh-flowgate>/hub.json
  { version, updatedAt, members: [{ path, addedAt }] }
```

只存绝对路径与添加时间。流程库 `flowgate.sqlite` 就在同一个目录下，所以名单与流程数据共用一处根：换 `DSH_FLOWGATE_HOME` 等于换一台机器的视角，两边一起搬。任务与规则仍留在各自工作区的 `.dsh-flowgate/`，添加时按需读出展示，**不复制、不改写**——那个工作区里改了规则，面板下次读就跟着变。面板有三态：

- **空名单**：读取用户级名单后，显示 **「添加目录…」** 与 **「添加工作区」** 两个入口。
- **成员列表**：`POST /api/flowgate/hub/members` 只返回工作区摘要（流程总数、进行中 / 待确认计数、规则概况与目录状态），不返回全量 `flows`。
- **详情**：工作区概览主列优先显示开始或继续流程的入口。没有进行中流程时，「开始新流程」是直接展开的 `section`；有进行中流程时，主列仅显示当前标题、阶段和「继续流程」按钮。「工作区规则」位于 `aside`，窄屏依次排列；「流程记录」在概览与所选流程详情之后，以默认收起的 `details` 展示，仍按更新时间倒序、每页 10 条请求。头部可返回工作区列表或移除名单条目，移除不删磁盘记录。

分页减少响应中的流程数量，不代表不查库；统计与排序仍要一次 `cwd_key` 索引查询，但那一次查询只投影清单要用的十几个小字段（`readStoredSummaries`），不把整份 body 读进来——一条结项快照带着验收账本、改动摘要与事件流水，几百 KB 起步，而面板每 1.5 秒就会问一次。点开某条流程时再按 id 主键读那一条的完整状态。兼容接口 `POST /api/flowgate/hub`（`{ paths: [dir] }`）保留流程与规则概况。

点开某条流程后内嵌 `FlowDetail`（`lib/client.js` 里那个完整工作台，同时从 `exports.components.FlowDetail` 导出供单测直接渲染）：它在面板里用 `useEntry(sessionId)` 按 1.5 秒轮询取实时状态，门禁确认、退回修复、改规则、追加范围都在面板内完成。宿主侧栏只有 264–420px，`.fg-hub-flow` 把会话页的三列布局压成单列（阶段导航横排、门禁与设置依次向下）。

**输入框上方的阶段提示**是第三个插槽 `conversation.input.dock`：宿主把这一行留给任务条、目标条、排队消息这类独占整行、带散文的内容（order 0 / 10 / 20），插件取 30，落在排队消息之下、输入框之上。`StageHint` 显示 `S{序号} {阶段名}`、当前该做什么、为什么停着与已用时长；`waitingKind` 为 `answer` / `doc` 时用对应文案，为 `gate` 时按阶段回退到出口按钮名（文案与面板按钮一字不差），两处都没有才说「等你确认后继续」。所有有效会话都显示「开始需求分析」按钮，包括没有流程、已结束或已放弃的状态；没有有效会话 ID 时返回 `null`。点击按钮打开浏览器顶层快捷弹窗，填写需求原文与执行档位，支持按钮或 Ctrl/Cmd+Enter 提交。弹窗复用现有 `StartPanel` 与启动协议，不新增门禁通道，阶段确认仍在工作台里完成；数据与面板共用同一份 `useEntry` 订阅，不新增轮询。宿主版本没有这个座位时注册静默不生效，面板不受影响。

**在 dock 或工作台回答当前阶段的追问**。两处都显示 `pending.options`，按 `option.is_recommended` 加推荐徽标。单选点击选项即提交 `selected: [label]`。多选先切换选中项，再确认提交。自定义答案提交 `selected: []` 和 `customText`，与选择选项互斥。宿主先校验 `questionId`，再校验答案，并按选项原顺序记录去重后的标签。换题时两处都会清空草稿和选中状态，旧请求的回包不会修改新题状态。 快捷栏保留选项下方的取舍说明，单选纵向排列，多选横向滚动，提交按钮独立于滚动区。自定义输入支持 Ctrl / ⌘ + Enter 提交和 Esc 关闭。提交时锁定当前卡片，失败原因在卡片内显示。跨会话摘要只显示流程状态，答题入口只显示在当前会话。

快捷弹窗的草稿、提交锁和启动失败原因在当前页面内按会话隔离保存；关闭或切换会话不丢草稿，成功启动后清空。当前会话已有流程或状态尚未确认时可先编辑需求，但不能提交或替换原流程；需求原文保留 20000 字符上限，超长不截断。弹窗打开后聚焦原文，Tab 在弹窗内循环，Esc、关闭按钮或遮罩可关闭并将焦点返回入口；提交等待期间禁用关闭和重复提交。提示条可换行，弹窗随视口收缩并内部滚动；真实宿主的版本、遮挡与宽窄屏测量仍需独立执行下文的布局取证。

阶段提示条宽度沿用宿主任务条和目标条的契约：`width = 100% - 2 × --dsh-composer-side-clearance - 4 × --dsh-composer-dock-inset`，`max-width = --dsh-composer-card-max-width - 4 × --dsh-composer-dock-inset`，配合 `margin: 0 auto` 与 `flex: none` 居中。宿主插槽本身不收窄条目，因此只设 `width: 100%` 无法对齐。变量缺失时两种留白回退为零、卡片上限回退为可用宽度，保持旧宿主兼容；不写死屏幕宽度。参考同版本 [conversation 构件](https://unpkg.com/@deepseek-ai/dsh-client-ui-conversation@0.2.2-rc.5/lib/client.js) 的任务条和 [goal 构件](https://unpkg.com/@deepseek-ai/dsh-client-ui-goal@0.2.2-rc.5/lib/client.js) 的目标条；这是布局契约核对，不代表当前 GUI 的实测通过。

[只读定位脚本](probe-stage-width.mjs) 可通过 `--resources <现有GUI地址>` 检查可访问构件，或通过 `--cdp <现有CDP地址> --page-url <已有页面完整URL>` 查看阶段提示与祖先的矩形。其普通 DOM 输出只辅助定位，验收仍使用下文 `inspectLayout` 的真实宿主测量及回执。当前环境直接请求现有 GUI 返回 HTTP 401，已有默认 CDP 地址连接被拒绝；未取得真实页面版本和边界时，左右对齐及宽窄窗口长内容验证必须记为未覆盖。

**面板里也能开第一条流程**：面板没有 `sessionId`，所以工作区主区域的「开始新流程」把 `StartPanel` 的 `sessionId` 换成 `resolveSession`——点「开始需求分析」时才向宿主换会话，链路由 `hubActions.sessionForWorkspace(path)` 提供。入口由 `/hub/flows` 的 `currentFlow` 决定，不从当前历史页推断：完成或放弃后返回 `null`，即恢复新流程表单。内嵌 `FlowDetail` 禁用重新开始入口，避免历史详情出现第二张新需求表单。

新需求草稿在当前工作台面板内按目录保留原始需求、自动生成的标题、执行档位；保存规则、历史翻页、数据刷新或返回列表后仍可继续编辑，成功启动时只清空对应目录的草稿。宿主重启后，详情接口会按会话目录恢复进行中流程，无需先调用状态工具。流程目录、文件签名或快照读取发生权限等 I/O 错误时返回失败，客户端保留重试入口并隐藏新建表单；已确认损坏的 JSON 仍按原约定跳过。

**启动表单只要求填需求原文**：表单里只有需求原文与执行档位，标题在点击「开始需求分析」时才生成，输入过程中不发标题请求、也不展示标题、预览、重新生成按钮或状态文案。生成结果直接随 `start` 请求提交，由进入流程后的详情页与工作区当前流程卡片展示。标题按 DSH 会话标题的口径生成：模型只输出一个 `title` 字段，提示词要求写成 4 到 12 字的名词短语（如「会话过期检测」「导出报表」），单行、不超过 24 字、不带标点引号编号，不复述首句；模型返回后统一经 `sanitizeTitle` 收口（去 Markdown 前缀与引号书名号、去句末标点、折叠空白、超长截断）。标题只为了让列表和详情读起来更友好，**S1 到 S4 的分析始终以 `brief` 原文为唯一依据**，标题既不替代原文，也不得据它增删目标、约束或验收标准，两者不一致时一律以原文为准（这条同时写进了 S1 唤醒消息和 `flowgate_status` 的输出）。生成走 6 秒期限的一次 `/hub/prepare` 调用（宿主端 `lib/requirements.js` 的 `TIMEOUT_MS`），客户端等待 9 秒（多留 3 秒让宿主先自己收网并给出降级结果），请求带可中止的 `signal`，换不到会话时立刻收掉在飞请求；超时或失败时静默回落到需求原文首个非空行派生的标题，照常启动、不报错、按钮不卡，降级原因只写进 `console.warn` 便于排查。模型调用只复用现有服务，不增加凭据或依赖、不开放工具调用。快照只保存 `brief` 原文与 `title`；旧记录里残留的 `summary` 字段在读盘时一律丢弃，界面只展示需求原文，正文以纯文本渲染。

启动链路：

1. 从 `ctx.get('workspaces').list.getSnapshot().items` 里按 `path` 找到 `workspaceId`；
2. `ctx.uiWorkspace.connectWorkspace(workspaceId)` 复用该工作区已连接的会话，没有就新建一个 blank 会话，返回其 `sessionId`；
3. 用这个 `sessionId` 发 `POST /api/flowgate/action` 的 `start`，成功后 `onStarted` 递增 tick，面板重新读盘就能看到新流程。

任一步失败（目录已不是宿主的 workspace、宿主缺 `uiWorkspace`）都在面板里就地显示原因，**不发 `start`**——宁可不启动，也不要落到别的目录上。换会话不会把用户从面板拽走：`connectWorkspace` 不在 UI 上做导航。

**工作区接口**（均在 `routes()` 中，不要求 `sessionId`）：

| 路由 | body | 行为 |
| :--- | :--- | :--- |
| `POST /api/flowgate/hub/members` | — | 返回 `{ members, file }`，成员含路径、名称、目录状态、流程计数、更新时间与规则概况，不含 `flows`。 |
| `POST /api/flowgate/hub/flows` | `{ path, page, pageSize }` | 返回 `{ flows, currentFlow, total, page, pageSize, totalPages }`；`currentFlow` 从全量摘要按当前排序返回第一条满足 `!finished && !cancelled` 的流程摘要，没有则为 `null`，独立于当前历史页，并附完整 `brief`；历史行仍保留 200 字符摘要，详情读完整视图。默认每页 10 条，上限 50，按更新时间倒序，越界页归到最后一页。 |
| `POST /api/flowgate/hub/rules` | `{ path }` 或 `{ path, stages }` | 读取或原子保存四阶段配置；返回 `{ rules }`，其中 `stages` 包含内置目录、内容替换、新增条目、保存选择与两档默认。旧 `{ path, rules }` 只更新 S2，`rules: null` 也只恢复 S2。 |
| `POST /api/flowgate/hub/prepare` | `{ path, brief }` | 不创建会话；读取已有会话或默认模型，返回 `{ title, status, message? }`，标题只用于界面显示。缺能力、超时或无效结果均返回可启动的原文派生标题。 |
| `POST /api/flowgate/hub/add` | `{ path }` | 路径必须是现存的绝对目录（否则 400 `需要一个绝对目录路径` / `工作区必须是现存目录：<path>`）；已登记则不重复写。返回 `{ member, created, imported }`，`imported` 是这次「顺手导入」的数量（`flows` / `rules` / `customRules`）。 |
| `POST /api/flowgate/hub/remove` | `{ path }` | 只从名单移除，返回 `{ removed, path }`。不删任何流程或配置。 |

**标题期限与形式收口**：以单调时钟记录一次 6 秒的总期限（`lib/requirements.js` 的 `TIMEOUT_MS`），覆盖本地标题准备、模型准备、流读取与 JSON 解析；各阶段前后检查绝对期限，超期中止请求并返回本地派生的标题。模型只被要求输出一个 `title` 字段，返回后统一经 `sanitizeTitle` 收口：取首个非空行、去掉 Markdown 前缀与引号书名号、去掉句末标点、折叠空白，超过 24 字截断；结果为空、含控制字符或含「整理稿」字样时按无效结果处理，回落到本地标题。这里不再对标题做「用词必须出自原文」的抽取式保真校验：长需求里往往没有现成的短名词短语，抽取式校验会频繁降级回原文首行截断，反而退化成没有整理。原文保真由数据模型保证——`brief` 逐字保存用户输入，标题另存 `title`，分析只读 `brief`。

**「修改需求」必须带走一句话**：门禁面板上点「修改需求」只展开意见输入框，不直接提交；意见为空时拦下并提示，超过 2000 字（`REVISION_NOTE_MAX` / 宿主的 `REVISION_NOTE_LIMIT`）时提示删减，textarea 本身带 `maxLength`。提交后 `POST /api/flowgate/action` 的 `doc` 动作多带一个 `revisionNote`，宿主用 `clampText(payload.revisionNote, 2000)` 收口后写进 `flow.doc.revisionNote`，`doc.revised` 事件的 `detail.note` 存同一份原文（超限时另留 `truncated: true` 与 `noteLength`）。两种返回路径都要带上原文：工具正在挂起时直接把备注拼进 `flowgate_doc` 的返回值；工具已被打断时由唤醒消息（`docWakeText`）带出。没有备注时两边都明说「用户这次没有填写修改意见」，让 Agent 先问清要改什么，而不是自己猜。

**目录自动登记**：在面板里点 **「添加目录…」** 走 `ctx.uiWorkspace.pickDirectory()`（原生对话框或应用内浏览，取决于装了哪个 directory-picker 实现），取消返回 `null` 就什么都不做；选中后先 `ctx.get('workspaces').create({ path })` 把它登记成工作区（宿主侧幂等，重复选同一目录不会重复登记），再 `POST /hub/add` 加进名单。`create` 失败时把 `WorkspaceCreateError` 的 message 显示在面板里，不加入名单。

**门禁是会话级的工具调用，但不必回会话去点**：门禁本质是一个会话级工具调用在等待（`GateHub` 按 `sessionId` 索引），`/api/flowgate/action` 也要求 `sessionId`。面板本身不绑定会话，但详情里每条流程都带着 `sessionId`（来自磁盘上的流程快照），所以面板能自己发 `/action`：确认、退回、改规则、追加范围都在面板里做完，数据和原来会话视图里那套是同一份。只有要看对话本身时才点 **「打开会话」**，调 `ctx.uiWorkspace.openSession(sessionId)`。`UiWorkspaceService` 是公开的 cordis 服务（构造函数里 `super(ctx, 'uiWorkspace')`），可以直接用。

服务一律 `ctx.get(name)` 软取，不写进 `exports.inject`：本插件可能先于 `ui-workspace` 激活，且缺服务时插件其余部分必须照常工作。缺 `workspaces` 时「添加工作区」没有候选（只剩「添加目录…」可用）、登记会报错；缺 `uiWorkspace` 时目录选择器不弹（返回 `null`）、「打开会话」提示从左侧栏进入。`workspaces.list` 传给面板的时机也推迟到 `main` 的 inject factory 首次运行（面板挂载时），避免在插件 apply 阶段拿到 `undefined`。

## 内容指纹：复用判据只看条款

评审结论与验收证据能不能沿用，只取决于「代码与判据是不是同一份」。这件事由内容指纹判定：`captureSnapshot()`（`lib/provenance.js:113`）把三样东西稳定序列化后取 sha256（`lib/provenance.js:175`）——

- **条款**：`flow.scope.data`（冻结后的 scope 内容），未冻结时退回草稿 `flow.scopeCycle.draft`；
- **实际内容**：每个声明文件的哈希与存在状态（`files`）；
- **判据**：本次生效的四阶段规则与执行档位（`rules`）。

`sameSnapshot()`（`lib/provenance.js:184`）只认「两边都完整且 id 相等」，所以指纹一旦漏算，结论的方向永远是「没变、可以复用」——不会误报变了，只会漏报。

**边界由数据模型划，不由哈希函数猜。** `stable()` 早先带一个 `omitTimestamps` 开关，在任意层级跳过名字叫 `at` / `createdAt` / `updatedAt` 的键。本意是忽略「记录时间」，代价却是 scope 里任何一层叫这些名字的业务字段改了也不重算。现在 `stable(value, ancestors = new Set())`（`lib/provenance.js:21`）只做稳定序列化（键排序、循环与非 JSON 检测），不按名字丢弃任何键；时间戳在进入指纹之前就已经不在数据里：

- 冻结时 `flow.scope.data = frozenTermsOf(frozen)`（`lib/index.js:557`、`:3163`）剥掉 `frozen_at` 与 `scope_risks.at`；
- 冻结时刻改挂 `flow.scope.frozenAt`（`lib/index.js:3161`），界面与门禁照旧读得到；
- 落盘的 `.dsh-flowgate/scope.json` 仍是带时间戳的完整凭据（`lib/index.js:3155`），外部工具与人看到的内容不变。

于是两件事被分开：**什么时候冻的**是元数据，改了不影响「批准了什么」；**冻了什么**是条款，任意一层改了都必须重新批准。想给指纹加豁免，做法是把字段搬出 `flow.scope.data`；需要给哈希函数加 `omitXxx` 参数时，说明有东西混进了数据模型。
## 运行版本可观测

插件在运行时算两套指纹，`flowgate_status` 每次调用都把它们念出来，Agent 不必相信「已经重启过了」。

- **宿主侧**：`moduleRevisions()` 读出 `HOST_MODULES` 里每个模块已加载的 `name:revision` 拼起来再取 sha256，同时按磁盘源码独立算一遍 `diskHostRevision`。`hostState()` 只按这两者判定——相等且 `stale` 为空是 `verified`，不等或有模块没重新盖章是 `mismatch`，读不到完整指纹或模块未登记是 `unverified`。
- **页面侧**：`client.js` 里 `flowgate-factory` 起止标记之间的源码算出的指纹是页面实际执行的那一份，页面上报后宿主按 30 秒 TTL 验收。`clientState()` 分四态：`verified`、`mismatch`、`absent`（没有上报，含上报过期）、`unverified`（期望指纹读不到，或页面参与了轮询却没有指纹可报，或上报被拒）。三种 unverified 的文案各不相同：标记缺失念「页面源码标记缺失」，页面上报被拒念「上报被拒」。
- **过期判定排在所有记录形态之前**：TTL 检查必须早于 `rejected` 与 `reported` 两支。排在后面时，页面关掉之后那条旧记录会一直把 `clientStatus` 钉在 `unverified`——`absent` 与 `unverified` 的分界变成「历史上报过垃圾」而不是「现在有没有在跑」，Agent 会去查一个根本没在跑的页面。过期后一律返回 `absent`，原记录的原因降为结构化字段 `rejectedReason` / `reportedWithoutRevision` 留着排查，由 `describeRuntime` 的 `expiredNote()` 在文案末尾补一句；不再往 `reason` 里拼「；另：上报被拒（…）」，也不再从 `reason` 里正则捞。`clientState` 返回的 `expired` 同样是结构化标记——改文案就断的判定不算判定，一半结构化一半拼串同样算断。
- **TTL 只在一处判定**：`clientState()` 判过期，`runtimeOf()` 不再用 `Date.now() - page.reportedAt <= CLIENT_REPORT_TTL` 判第二遍。两处各比一次时，阈值一旦漂移，页面层与合并层就会对「过期」给出不同结论，而 G38 的全部价值就在这两层结论可互相核对。合并层因此只看 `client.status`：`verified` 即没过期，`verified` 却缺 pageId / 视口时按「页面实例不全」念，不借用「已核对」的文案。
- **两侧互不拖累**：期望指纹的读取从宿主层判据里移出去了。`client.js` 的 factory 标记损坏只会让 `clientStatus` 变成 `unverified`，`runtimeStatus` 照旧按模块指纹给结论——混在一起时，一行页面源码就能把 Agent 引去查模块加载和重启。
- **保留合并态**：`runtimeState()` 仍然返回合并后的 `status`，`lib/index.js` 的 `runtimeOf`、`lib/client.js` 的视觉采集前置核对、`lib/acceptance.js` 的 `visualResult` 三处继续读它。新代码优先用 `hostState` / `clientState`，需要一句话文案时用 `describeRuntime`。
- **上报被拒与没参与不是一件事**：`/state` 收到不合法上报时写入 `{ rejected: true, reason, clientRevision, reportedAt }` 而不是删记录，也不保留旧的可信记录。删记录会让「上报了垃圾」与「根本没参与」在输出里同值，而这两件事的排查方向完全相反。只有参数存在且格式非法时才记 rejected。`clientRevision` 落内存前截到 64 字符；`pageId` 干脆不记——这张表的 `pageId` 只在可信上报分支被 `view()` 读（且要求 `status` 为 `verified`），rejected 记录永远读不到，哪个参数不合法已经写在 `reasons` 里。
- **「没有指纹」与「指纹非法」也要分开**：factory 标记损坏时 client.js 压根没有指纹可报，但它仍会带着 pageId 和视口来轮询。这种情况写入 reported 标记，clientState() 念成「页面参与了轮询但没有可上报的指纹，页面源码标记缺失」——念成「上报被拒」会把 Agent 引去查上报参数，而真正要查的是构建期标记。当期望指纹本身读不到时，「标记缺失」是主因，被拒原因留在结构化的 `rejectedReason` 里，不进 `reason` 拼串。
- **版本字段只有一处产出**：`runtimeFields(version, host, client)` 统一算七个字段，`flowgate_status` 的两个分支、`summary` 首行、`view()` 的 `runtime` 都从它取；`STATUS_RUNTIME_KEYS` 定名单，`pickRuntime` 按名单挑字段返回。`describeRuntime` 只认对外名 `moduleRevision` / `diskModuleRevision`，删掉了 `diskModuleRevision ?? diskHostRevision` 的兜底。`hostRevision` / `diskHostRevision` 只作内部别名，留给 scope 外仍读旧名的布局证据链路（`lib/acceptance.js`、`lib/client.js`），不进 `status` 输出。加第八个版本字段要动三处：`STATUS_RUNTIME_KEYS`（名单）、`runtimeFields` 的返回值（取值）、以及 `output.schema` 的 `properties`（`required` 由名单展开，不用手改）——`properties` 是手写的，`additionalProperties` 为 `false` 时漏写就被宿主直接拒掉。三处漏一处的代价一样：前两处漏了，字段算出来却挑不出去；`properties` 漏了，宿主直接拒绝整条结果。`test/runtime.test.mjs` 的「status 的版本字段名单与 output.schema 一致」把这三处对起来——名单里的每一项都必须在 `runtimeFields` 的返回值、`required` 与 `properties` 里同时存在，反过来 `properties` 里也不许有名单外的版本字段，所以这条不变式不再靠注释提醒。`test/host.test.mjs` 有一组独立断言证明内部字段（`clientReason`、`clientExpired`、`hostRevision` 等十二个）既不进 `properties` 也不进返回值，`pickRuntime` 的剔除名单才不是自证。
- **status 的七个版本字段**：`version`、`moduleRevision`、`diskModuleRevision`、`runtimeStatus`、`clientRevision`、`clientStatus`、`staleModules`，全部在 `required` 里，`additionalProperties` 仍是 `false`。没有流程时也带齐（此时 `clientStatus` 为 `absent`）。`summary` 首行固定是 `运行版本：<version> / host <前 8 位>（…） / client <前 8 位>（…）`。随后四行依次给出阶段与门禁模式、等待对象、下一步、待决事项。宿主 `mismatch` 时仍提示验证结论不可用，未重新盖章的模块通过摘要明细与 `staleModules` 查阅。
- **需求与健康明细**：流程标题与需求原文在 `brief.title` 和 `brief.text` 中查阅。`health` 聚合 `loadProblems`、`auditFailures`、`wardFailures`、`staleDrafts`，有记录时摘要在结论后给出健康提示。
- **两个前提仍要人做**：改完 `lib/*.js` 必须跑盖章命令，重新加载插件才会生效。`status` 能证明的是「加载的这一份与磁盘是不是同一份」，不能代替重新加载。

## 事件登记表

审计流水里的 `type` 以前只是写侧散落的字符串：功能删掉之后写侧没了，读侧还留着查不到出处的记录。现在 `lib/events.js` 的 `EVENT_TABLE` 是唯一登记处，每条事件记三列：名字、什么时候写、`detail` 有哪些字段。表里只放现在还会写的事件——本项目不考虑旧数据，写侧删掉的名字直接出表，不留「已下线」的墓碑。

三道闸门保证表与代码不脱节：

- **写侧**：`appendEvent()` 只认登记过的名字，写未登记的名字当场抛错（`assertEventName`）。源码里一律用 `EVENT.shell_allowed` 这类常量，不再手写字符串。
- **静态自检**：`scripts/verify-events.mjs` 正向查「代码里的事件名都在表里」，反向查「表里每个 active 事件都有写入点」，挂在 `npm run check` 上。
- **读取侧**：`summarizeEventLines(lines)` 给每条记录补 `status`（`active` / `unknown`），表里没有的名字如实报成未登记，不当成正常事件。行从哪来由调用方决定——`lib/store.js` 从库的审计表读出来，一行一条喂进去。

下面这张表由 `npm run docs:events` 从 `EVENT_TABLE` 生成，`npm run check` 会核对它有没有过期——手改会被 `--check` 拦下：

<!-- BEGIN EVENT TABLE（由 npm run docs:events 生成，勿手改） -->
| 事件名 | 什么时候写 | detail 字段 |
| --- | --- | --- |
| `flow.start_blocked` | 同一片目录上已经有一条进行中的流程，这次启动被拒 | `cwd`、`blockedBy`、`relation` |
| `flow.started` | 一条流程被创建，进入 S1 | `preset`、`title` |
| `flow.paused` | 暂停当前流程，记录继续提示 | `stage`、`round`、`pausedAt`、`resumeHint`、`reason` |
| `flow.resumed` | 恢复暂停的流程，记录恢复前的暂停信息 | `stage`、`round`、`pausedAt`、`resumeHint`、`reason` |
| `flow.finished` | 最后一个阶段通过，流程结束 | `skipped`、`closure`、`counts?`、`pointCounts?` |
| `flow.cancelled` | 用户取消流程 | `stage`、`reason` |
| `flow.rollback` | 阶段被退回（正常退回，带完整退回单） | `from`、`requestedTo`、`to`、`trigger`、`reason`、`note`、`evidence`、`redirected` |
| `flow.rollback.redirected` | 同一处问题反复出现，退回改道回 S1 重定范围 | `from`、`to`、`repeats`、`gaps?`、`findings?` |
| `flow.rollback.skipped` | 收到退回请求但没有可退的阶段（流程已结束或阶段已变） | `from`、`requestedTo`、`to`、`trigger`、`reason`、`note`、`evidence` |
| `flow.gate.recovered` | 服务重启后发现挂起的门禁请求已失效，补一次收尾 | `gateId`、`kind`、`stage` |
| `snapshot.repaired` | 冷恢复发现快照里的坏值并按固定方向修正 | `repairs` |
| `gate.passed` | 用户点了「通过」 | `stage` |
| `gate.skipped` | 用户点了「跳过」 | `stage`、`overrides?` |
| `gate.risk_accepted` | 用户明确接受评审阻塞风险后继续 | `stage`、`...riskAcceptance`、`overrides` |
| `gate.advisories_accepted` | 用户确认并豁免当前评审的指定非阻塞建议 | `stage`、`reviewId`、`advisoryIds`、`version`、`at` |
| `gate.accepted_with_gaps` | S4 带着未覆盖的验收项结束 | `stage`、`...gapAcceptance` |
| `gate.auto_passed` | 门禁模式是 auto 且没有阻塞项，自动通过 | `stage`、`checks` |
| `gate.auto_blocked` | 自动模式下这一关有阻塞项，没有自动通过，也没有进入等待 | `stage`、`items`、`pending` |
| `gate.timeout` | 门禁等待超时，始终没人来点 | `gateId`、`kind`、`stage`、`endKind` |
| `gate.interrupted` | 门禁等待被中断（不是超时） | `gateId`、`kind`、`stage`、`endKind` |
| `gate.mode.changed` | 用户切换门禁模式 auto / manual | `mode`、`stage` |
| `gate.wait.changed` | 用户改门禁等待上限（分钟） | `minutes`、`rejected` |
| `gate.artifact_blocked` | 交件被产物自身的缺陷拦下，门禁没有打开 | `stage`、`kind`、`items`、`auto` |
| `gate.revision.requested` | 用户点「请评审补证据后重提」（S4 是「请补齐测试证据后重提」），要求 Agent 补齐证据重新交件 | `stage`、`attempts`、`items`、`repeat`、`delivered`、`reason` |
| `gate.rejected` | 用户点了门禁但校验没过，这次点击没有生效 | `stage`、`decision`、`reason`、`kind` |
| `scope.frozen` | 对齐确认被批准，scope 冻结 | `withoutDocApproval`、`files`、`commands`、`droppedScopeEntries`、`scopeRisks`、`supplemented` |
| `scope.file_supplement_requested` | Agent 在 S2 登记文件补录申请，等待用户批准 | `files`、`by`、`acceptance`、`at` |
| `scope.supplemented` | S2 文件补录已生效，scope 就地重新冻结 | `files`、`commands`、`by?`、`at?`、`acceptance?` |
| `scope.risks_accepted` | 用户明确接受了验收方案缺口 | `codes`、`acs`、`note?`、`decision` |
| `scope.command_supplemented` | 用户在门禁上补授权了被拒的命令 | `commands`、`from`、`risksAfter`、`requests`、`auto`、`by` |
| `scope.command_assigned` | 补录命令被挂到验收标准上，S4 才有证据可产出 | `commands`、`acs`、`remaining` |
| `scope.command_trimmed` | 用户收回了一条没人依赖的命令授权，scope 就地重新冻结 | `commands`、`by`、`remaining` |
| `scope.command_gap_decided` | 用户对「命令不在清单里」的缺口做了决定：补或不补 | `choice`、`commands`、`stage`、`auto` |
| `scope.file_gap_decided` | 用户对「文件不在冻结 scope 里」的缺口做了决定：补或不补 | `choice`、`files`、`stage`、`by` |
| `flow.tool_exemption_allowed` | 守卫按本流程的只读豁免放行一次工具调用 | `name`、`stage` |
| `flow.tool_allowlist_pruned` | 载入时撤销旧名单中未登记的只读豁免 | `names` |
| `flow.tool_denied` | 未登记工具按默认拒绝拦下，记下工具名与阶段 | `name`、`stage`、`allowlisted` |
| `flow.tool_allow_requested` | Agent 请求把某个未登记工具声明为只读，等待用户确认 | `name`、`reason`、`stage`、`by` |
| `flow.tool_denial_decided` | 用户对被默认拒绝的工具做了决定：放行或维持拒绝 | `name`、`choice`、`by` |
| `doc.submitted` | S1 对齐确认交件 | `decisions`、`assumptions`、`recommendedPreset`、`files`、`commands`、`droppedScopeEntries`、`scopeRisks` |
| `doc.revised` | 用户打回对齐确认要求改 | `note?`、`truncated?`、`noteLength?`、`targets?` |
| `dev.summary` | S2 交件时采集到的代码变更摘要 | `...changes`、`snapshot`、`complete` |
| `review.submitted` | S3 评审报告交件 | `angles`、`blocking`、`advisories`、`round`、`added`、`persisting`、`waived`、`by?` |
| `test.submitted` | S4 测试报告交件 | `directions`、`failed`、`excluded`、`by?` |
| `acceptance.decided` | S4 验收结果落盘 | `status`、`version`、`counts`、`unpassedPoints`、`pointCounts`、`note`、`at` |
| `grill.asked` | 追问卡片发出 | `questionId`、`question`、`stage`、`round`、`multiSelect`、`source?`、`deferred?`、`topic?` |
| `grill.answered` | 用户回答了追问 | `questionId`、`stage`、`round`、`selected`、`custom`、`source?`、`skipped?`、`late?`、`deferred?`、`by?` |
| `shell.allowed` | shell 命令通过判定，即将执行 | `command`、`truncated`、`outcome`、`reason`、`dir`、`cwd`、`mode`、`directoryError?` |
| `shell.denied` | shell 命令被判定拒绝，没有执行 | `command`、`truncated`、`outcome`、`reason`、`dir`、`cwd`、`mode`、`directoryError?` |
| `shell.result` | 命令执行完毕（或跑挂、或转后台）之后的独立记录 | `command`、`truncated`、`dir?`、`directoryError?`、`requestedDir?`、`exitCode`、`signal`、`timedOut`、`background`、`mode`、`sandboxDenied?`、`failed?`、`output?`、`assertions?`、`failedLines?` |
| `sandbox.escalated` | 工具申请提权（申请本身，不管批没批） | `tool`、`command?`、`truncated?`、`from`、`to`、`justification` |
| `sandbox.approved` | 提权申请实际生效 | `tool`、`from`、`to`、`effective` |
| `sandbox.denied` | 提权申请没有生效 | `tool`、`from`、`to`、`effective`、`reason?` |
| `preset.set` | 用户切换流程预设 | `preset` |
| `preset.upgraded` | 流程预设被升档 | `from`、`to`、`stage` |
| `stage.defaults.followed` | 阶段条目跟回默认清单 | `stage` |
| `tools.allowlist` | 用户改了只读工具豁免清单 | `added`、`removed` |
| `analysis.rules.changed` | S1 需求分析条目开关（注意与 S3 的 rules.changed 分属两个阶段） | `id`、`enabled` |
| `analysis.rule.added` | S1 新增自定义需求分析条目 | `name` |
| `rules.changed` | S3 评审规则开关（注意与 S1 的 analysis.rules.changed 分属两个阶段） | `id`、`enabled` |
| `rule.added` | S3 新增自定义评审规则 | `name` |
| `rules.saved` | S3 评审规则整份保存 | `count`、`custom` |
| `rules.cleared` | S3 评审规则清空，回到默认 | （无字段） |
| `angles.changed` | S3 评审角度开关 | `id`、`enabled` |
| `directions.changed` | S4 测试方向开关 | `id`、`enabled` |
| `angle.added` | 新增自定义评审角度 | `name` |
| `direction.added` | 新增自定义测试方向 | `name` |
| `audit.degraded` | 审计流水写库失败，已降级记进状态快照 | `count`、`message` |
| `ward.degraded` | 托管凭据的归档或盖章失败，已降级记进状态快照 | `count`、`message`、`action` |
<!-- END EVENT TABLE -->

## 落盘与审计的收尾：草稿箱、降级记账、按字素截断

流程快照、领域审计与凭据历史存入**整机一个库** `<DSH_FLOWGATE_HOME | ~/.dsh-flowgate>/flowgate.sqlite`，与工作台名单 `hub.json` 同目录；表里带 `cwd_key` 列做逻辑隔离，读、清理、审计回读都按它过滤。库跟着人走、不跟着目录走，是因为「这片目录有没有别人在跑」必须有一个不随目录分裂的答案：库跟着目录时，子目录打开的是它自己那份空库，父目录那条流程在物理上就看不见。工作区目录里的 `.dsh-flowgate/` 仍然存在，但只放工作区事实——`config.json`、`scope.json`、`evidence/`、`ward.json`、`tmp/`。独立产物仍沿用临时文件和原子改名。旧版的 `flows/*.json` 快照与 `flows.jsonl` 审计已经不在读取路径上——插件既不读也不删，留在磁盘上等用户自己决定；项目目录里的旧库同理，不迁移、不接管。

- **草稿箱**：临时文件不再与正式文件挤在同一个目录，而是落到 `<目录>/tmp/` 下，名字是 `<文件名>.<pid>-<uuid8>.draft`。`writeJsonAtomic` 用 `try/finally` 包住「写 + 改名」，无论成败都删草稿——正常路径下草稿连一毫秒都活不到。真正需要兜底的是崩溃：`sweepDrafts(dir)` 在加载流程时扫一遍工作区的 `.dsh-flowgate/tmp`，删掉 mtime 超过一小时（`TMP_DRAFT_TTL_MS`）的草稿，清理结果记进 `draftSweeps` 并出现在 `flowgate_status` 的 `health.staleDrafts` 与工作台横幅里。留一小时而不是立刻清，是因为目录里可能同时有别的进程正在写的草稿；同盘 rename 仍然原子，换个目录不改变这一点。
- **审计失败处理**：门禁和追问的状态、回执与领域事件在同一事务中提交。写入失败时，事务回滚，调用方收到失败并可重试。独立的观察性审计仍通过 `appendEvent` 追加。后者写入失败时，由 `noteAuditFailure(flow, error)` 记录次数与最近一次失败，供状态摘要和工作台显示。
- **按字素截断**：`lib/text.js` 提供 `graphemes(value)`、`graphemeLength(value)`、`clipGraphemes(value, limit)`（返回 `{ text, truncated, kept, total }`），底层是 `Intl.Segmenter(undefined, { granularity: 'grapheme' })`，环境不支持时退回 `Array.from`。用字素而不是码点，是因为家庭 emoji（`👨‍👩‍👧‍👦`）由七个码点、四个表情加连接符组成，`Array.from` 会把它切成十片；用码元（`String.prototype.slice`）则可能切在代理对中间，产出半个字符。截断的单位是「用户眼里的一格」。`sanitizeTitle`、`clampText`、`clampProof`、工作台的 `deriveTitle` 都走这条路；机器标识符（`randomUUID().slice(0, 8)`）不在此列，它只需要稳定唯一，不需要好看。
- **上限单一来源**：`lib/limits.js` 导出 `MAX_INPUT_CHARS`（20000）与 `MAX_TITLE_CHARS`（24），宿主与 `lib/requirements.js` 从这里取；报错文案由常量插值生成（「需求描述最多 20000 个字符，当前 20001 个。」），改上限不会再出现文案与判定打架。工作台是独立产物、不能 import 宿主模块，所以 `lib/client.js` 各自留一份常量——这是唯一允许的重复，`test/text.test.mjs` 会读两份源码比对，改一边忘另一边当场红。超限判定也按字素算：一个家庭 emoji 记 1 个字符，不记 11 个。
- **「超限就拒绝」这句话也只有一处**：`assertBriefSize(text)` 同时定上限、定计数口径、定文案，路由的 prepare 前置检查与 `createFlow` 都调它。原来两处各写一个 `if`，而且流程创建那处按 UTF-16 码元算——两万个 emoji 会被当成四万个拒掉，而同一个请求走路由却能过。同一份 `test/text.test.mjs` 还会扫 `lib/` 全部源码：除 `lib/client.js` 的界面常量之外，宿主模块里再出现一个裸 `20000` 就红。

## 状态同步：请求序号、超时、两个抽屉

工作台每隔 1.5 秒向宿主端拉一次状态。原来这套「拉」没有任何防抖：回包按到达顺序直接覆盖，谁最后到谁赢；请求没有超时，一个卡住的连接可以一直挂着；失败提示和成功刷新共用一个 `error` 字段，操作刚报的错会被下一次拉取的成功结果立刻清掉——用户看到错误一闪而过，然后界面看起来一切正常。更糟的是拉取失败时那个提示只活 1.5 秒：下一轮成功就把它清了，于是「网络刚才抖了一下」这件事永远没人知道。

这一节记的是现在怎么处理。四条改动各自解决一类「看得见但说不清」的问题。

- **视图新旧由宿主的修订号说了算，本机号只管本机事实**：宿主每次生成视图时领一个号（`lib/index.js` 的 `viewOf` 开头 `const revision = ++this.viewRevision`），随视图一起下发；客户端的 `applyUpdate` 看到带视图的更新就比 `view.revision < state.viewRevision`，号小的整条丢弃、返回 `false`。**判新旧不能用回包到达顺序**：两个操作并发时，网络完全可以让「后处理的」先回包、「先处理的」后回包，谁最后到达并不代表谁更新。这里原来是「`act` 等结果到手再领一个本机号」，理由是「操作结果一定比在飞的轮询快照新」——这句话在单操作时成立，两个操作并发时不成立：晚到的旧结果反而领到更大的号，界面退回旧状态。本机的 `seqCounter` 留着，只排错误文案、重试计数这类「本机第几次请求」的先后；带视图的更新落地时把 `appliedSeq` 一并前推，免得一次更早发出的请求失败后按旧号把连接状态写回去。**序号只用来挡迟到的回包，不用来暂停轮询**——操作在飞时如果停掉拉取，Agent 那边换了问题、界面就看不到，这是实测踩过的坑。宿主换实例（重启 / 插件重载）时号从 0 重新数，新号会小于客户端记着的旧号，所以视图里还带一个 `instanceId`：实例变了就先清零比较基准，否则界面会永远停在最后一次成功的那份视图上。
- **每请求带超时**：`fetchWithTimeout` 用 `AbortController` 加定时器，拉取 8 秒（`POLL_TIMEOUT_MS`）、操作 15 秒（`ACTION_TIMEOUT_MS`）收口，`AbortError` 转成「宿主端 N 秒没有响应」。定时器统一走 `after` / `cancel` 两个小函数，因为工作台在测试里跑在没有 `setTimeout` 的 vm 沙箱里，直接调用会抛 `ReferenceError`。
- **错误拆两个抽屉**：`connError`（连不上宿主端）与 `actionError`（操作被拒）分开存，对外快照里的 `error` 取 `actionError ?? connError`。拉取成功只清 `connError`，不碰 `actionError`——上一次操作失败说明状态是拿到了的，不该反过来禁止提交，也不该被下一轮刷新冲掉。门禁按钮的禁用判据同样只认 `connError`。
- **退避与可点的重试**：拉取失败按 `BACKOFF_MS` = 1.5 / 3 / 6 / 12 / 30 秒退避，`retryInMs` 变化时发布快照，界面据此显示「已自动重试 N 次，M 秒后再试。」。连接页原来只有一句「正在连接宿主端…」，那块**没有**重试按钮（不是灰的，是没有），现在给一个可点的「立即重试」，`retryPull` 清掉退避并立刻强制拉一次。请求在飞时点「刷新」或「立即重试」不会被吞掉：记一笔 `forcePending`，当前那次一结束立刻补一次——否则卡住的请求还要等好几秒，点下去毫无反应会被当成坏掉。

## 写操作：忙碌标记与失败提示只有一个出口

工作台里每个会改变状态的按钮，按下后都要办两件事：先「锁住自己」——按钮变灰、文案换成「提交中…」，等结果回来再解锁；再把结果说出来——成功就收起，失败就报错。原来这两件事都是每处手写的：置位与复位是 `setBusy(true)` / `try` / `finally { setBusy(false) }` 三件套，失败提示是 `const failure = await act(...); if (failure) setError(failure)`。前者漏一处 `finally`，按钮就永久停在灰态；后者漏一处判断，失败就静默——界面看起来什么都没发生，用户分不清是被拒了还是坏了。两者都不报错、不崩、不留日志，只会某天有人发现某个按钮点不动、某次点击没反应。

现在只有一条路：

- **`runAction(setBusy, report, fn)` 是唯一出口**：置位、跑完、必定复位，并负责把失败交给 `report`。`setBusy(true)` 在全文件只剩它内部一处，15 处 `act` 全部写成 `runAction(setBusy, setError, () => act(...))` 这一形。返回值是「这次成没成」——确认按钮靠它决定收不收起确认态，「提交成功后清空输入框」也靠它。`report` 是「失败写到哪里」，多数传 `setError`，让提示跟着操作所在的那张卡片走，而不是统一弹到页面顶部：用户刚点的是哪张卡，就在哪张卡里看到原因。
- **`runBusy(setBusy, fn)` 是它的薄包装**（`report` 传 `null`），只留给「操作自己 try/catch 接错」的两处：启动面板的标题生成、工作区规则保存。它们要的是「跑完没跑完」，不是一条文案。**不要在别处再复制一份置位与复位**，两份迟早各自漂移。
- **换题时的清零不走它**：拍板卡与阶段提示在问题被换掉时直接调 `setBusy(false)`——那是「重置」，不是「一次操作的收尾」，包进 `runBusy` 反而会变成一次没有主体的操作。
- **`act` 的契约是「返回文案，绝不抛」**：失败路径上的 `applyUpdate` 与补拉各自包了 try/catch，保证 `runAction` 的 `finally` 一定跑到。订阅者回调同样隔离，一个坏订阅者不该把整条写路径拖垮。
- **破坏性操作只有两个入口**：`requestCancel(sessionId, setBusy, report)` 与 `requestBackToScope(view, gate)`。二次确认统一用声明式组件 `ConfirmButton`：`onConfirm` 返回 `true` 才收起确认态——**失败不收起**。关框等于告诉用户「办好了」，失败还关框就是撒谎，这正是原来门禁卡与快捷栏给出相反答案的那处。退回 S1 的确认文案必须念出后果：「已批准的 scope 和对齐确认会清空，Agent 需要重新提交」——宿主端在 `stage === 'S1'` 时确实会把 `flow.scope` 重置成空、并清空 `flow.doc`，所以这不是吓唬。
- **宿主 API 也要有期限**：`postJson` 走 15 秒（`POST_TIMEOUT_MS`），找会话 5 秒（`SESSION_RESOLVE_TIMEOUT_MS`）。`withTimeout` 是给「不是 fetch 的 promise」用的——`resolveSession` 这类调用没有 `AbortController` 可挂，只能靠计时器收口。`fetchWithTimeout` 合并调用方 signal 与超时 signal 时用 `AbortSignal.any`，并**保留 `reason.name = 'AbortError'`**：上层靠 name 区分「超时」与「不可用」，换成普通 Error 会让降级原因静默错判（实测踩过）。
- **静态检查 `scripts/verify-busy.mjs` 管两件事**：忙碌标记，以及失败提示与破坏性入口。六条规则——`setBusy(true)` 只能在 `runAction` 内；`act(...)` 必须落在某个 `runAction` 或 `runBusy` 的实参范围内；`runAction` 体内必须有 `finally` 且含 `setBusy(false)`；`runBusy` 必须是 `runAction` 的薄包装；`act(sessionId, 'cancel', ...)` 只能出现在 `requestCancel` 内、`gate('back', 'S1', ...)` 只能出现在 `requestBackToScope` 内；**`requestCancel(...)` 与 `requestBackToScope(...)` 的调用点必须落在某个 `h(ConfirmButton, { onConfirm: ... })` 的 `onConfirm` 范围里**。挂在 `npm run check` 上，带 7 条自检用例（合规写法不报错、手写置位与裸 `act` 都抓到、缺 `finally` 抓到、`runBusy` 自己复制置位复位抓到、破坏性操作绕开入口抓到、入口调用没挂在确认按钮上抓到、注释与字符串里的写法不算数）。破坏性调用的扫描要看见字符串里的 `'cancel'` 却看不见注释里的写法，所以 `codeMask` 现在返回 `{ code, comment }` 两张掩码。

第 5 条与第 6 条是一对，缺一条就会被绕过去：只查「`gate('back','S1')` 写在 `requestBackToScope` 里」只能证明入口收敛，证明不了有人点了两次——四个调用点照样可以写 `onClick: () => requestBackToScope(...)`，一键清空已批准的 scope。第 6 条补的正是这一段：调用点必须挂在 `ConfirmButton` 的 `onConfirm` 上。这条规则是用户复核时抓出来的，第一版五条规则漏了它，实测「单击即发」的用例还一直绿着。

还有一处踩坑值得记下来：这个扫描器第一版静默漏检了 3 处 `act`。它在代码态遇到标点时把「前一个词」整个清空，于是 `(`、`,`、`=`、`:` 这些前缀永远不命中，`/["'“”]/g` 这类正则字面量被当成除号，引号把后文整段吞进字符串态。**静态检查失效的方式不是报错，而是漏检**，所以 `scripts/verify-checks.mjs` 里同款的 `codeMask` 一并修了：标点要保留在 `lastWord` 里。
## 会话缓存与弹窗资源：登记了就要划掉

工作台的内存里有一张「会话登记簿」：每看一个会话，就把它的完整状态存一份（`entries`），再记一份内部态（`states`）与订阅者名单（`listeners`）。这三张表原来只有写、没有删——组件卸载时退订只是把函数从集合里拿走，键还留着；会话切走了，它那份 `view` 一直躺在内存里。对齐确认全文、评审报告、测试报告都在 `view` 里，所以页面越用越沉，而且不会自行恢复：用户唯一的办法是刷新页面。同一类问题还有两处小的：快捷需求的草稿表与提交锁表按会话保存，同样没有清理路径；弹窗的背景滚动锁用「记住上一个值再还原」的写法，两个弹窗叠着开时，先关「先打开的那个」会把还开着的那个的锁提前解掉。

现在两道闸，各管一种「涨」：

- **时间闸：离开后冷藏 60 秒（`SESSION_RETIRE_MS`）**。最后一个订阅者走了才开始走表，期间切回来直接复活（`reviveSession` 清掉倒计时），界面不会闪一下「正在连接宿主端…」再重拉。到点仍没人回来才真删（`forgetSession`）。用户常常是切出去瞄一眼再切回来，立刻删是最容易踩到的那个体验坑。
- **总量闸：最多留 12 个（`MAX_CACHED_SESSIONS`）**。光有时间闸不够——一分钟内连开三十个会话照样涨。`publish` 里改成先 `delete` 再 `set`，Map 的插入顺序就把「最近一次被写入」排到最后，淘汰时从表头挑就是「最久没被看过的那个」，LRU 不用另建结构。`evictOverflow` 跳过还有人在看的、还有活没干完的。
- **有活不删**：`hasWorkInFlight` 判 `pulling` 或 `actions > 0`。删掉正在跑的会话，回包一到又会被重建，白删一场；到点碰到这种情况就隔 5 秒再看（`SESSION_RETIRE_RECHECK_MS`），而不是硬删。
- **淘汰只丢「重」的那部分**：`evictSession` 清视图、状态、订阅、定时器，`forgetSession` 在此之上再清草稿与提交锁。缓存太满不该顺手抹掉用户刚打的字——那是用户的东西，等冷藏到点、确认没人再要了才清。
- **诊断口只读**：`window.__DSH_FLOWGATE_DIAGNOSTICS__.cachedSessions()` 返回「现在缓存了哪些会话、各被几个组件看着、是否在冷藏」。测试靠它断言「不涨回去」，不用去摸内部表。
- **滚动锁改成计数**：`modalLocks` 到零才真解锁，第一个弹窗负责记住原始值。直接 `unmount` 的路径同样复原，不依赖「点关闭」这条路——用户关浏览器标签页不会走任何按钮。

**这一节最容易写错的地方**：把「缓存」和「用户输入」当成一回事。淘汰是「内存不够了，先忘掉视图」，用户还能重新拉回来；草稿与提交锁忘掉就是数据丢失。两者分开清，是这两道闸能同时成立的前提。

## 客户端产物：单文件、单闭包，整理靠分区不靠拆文件

`lib/client.js` 不能被拆成多个文件，这不是风格偏好而是加载契约：宿主从 `flowgate-factory` 起止标记之间取出**那一个函数**的源码算指纹（`lib/runtime.js` 的 `clientFactoryRevision`），页面再用 `window.__ModuleLoader__.load` 直接执行它。没有打包步骤，也没有第二个文件可被加载——多出来的 `import` 在页面里根本解析不了。测试同时钉住两头：标记各只出现一次，且标记之间的内容 sha256 必须等于 `clientFactory.toString()` 的 sha256。

所以这个文件的「结构」只有一种整理方式：**调顺序、划边界、加标题，不拆文件**。文件开头有一段导览，列出七个分区与各自放什么；每个分区前有一行横线标题，与 `lib/index.js` 的写法一致。分区是：

| 分区 | 放什么 |
| :--- | :--- |
| 样式 | `CSS_TEXT`、注入、根节点、视口测量。内联的理由与单文件约束同源——页面没有资源目录可放 `.css` |
| 数据层 | 拉取、发号、退避、订阅、会话缓存与退休 |
| 原子组件 | `Icon` / `Badge` / `Btn` / `Card` / `Empty` 这类没有业务含义的零件 |
| 阶段卡片 | S1 追问与对齐确认、S2 开发、S3 评审、S4 测试 |
| 工作台外壳 | 左侧阶段导航、右侧阶段设置与门禁、设置弹窗 |
| 详情视图 | `FlowDetail` 与其内部快捷栏、开始表单、进度条 |
| 全局面板 | 左侧栏的工作区与流程列表，以及插件入口 `service` / `apply` |

搬动函数时只改位置、不改函数体，这样 diff 里只剩位置变化，可用「`clientFactory` 指纹变了但 280 项客户端用例全过」判断搬动是否干净。两个约束不能破：`CSS_TEXT` 仍在最前（它在 `ensureStyles` 之前被引用），两条 factory 标记之间仍然是整份 factory（标记不能落进任何函数体内）。

## 工具索引

普通使用只需操作工作台，以下供 Agent 集成和开发时查阅：

| 工具 | 用途 |
| :--- | :--- |
| `flowgate_start` | 启动流程；`brief` 是分析依据，`title` 可省略且只用于界面显示，`preset` 选择档位 |
| `flowgate_status` | 读取阶段、范围、规则、等待状态和运行版本（`version` / `moduleRevision` / `diskModuleRevision` / `runtimeStatus` / `clientRevision` / `clientStatus` / `staleModules`） |
| `flowgate_ask` | 在 S1–S4 提出一道问题，支持推荐项、单选、多选和自定义答案，返回 `answers` 与 `waitReason` |
| `flowgate_doc` | 提交需求 HTML、scope 和档位建议，交件立即返回；`commands` 要从项目里读出来并配 `command_sources` |
| `flowgate_gate` | 提交 S2 开发摘要，交件立即返回；S3 / S4 的产物分别由 `flowgate_review` / `flowgate_test` 交件 |
| `flowgate_wait` | 等签收：挂起直到用户确认、退回、跳过或放弃，中断时返回 `halt` 与提交回执 |
| `flowgate_review_run` | 宿主按评审角度启动只读子代理并汇总报告，随后在同一次调用里挂起等签收（中断时返回 `halt` 与提交回执） |
| `flowgate_review` | 当前 Agent 提交结构化评审报告，交件立即返回 |
| `flowgate_test_run` | 宿主按测试方向启动子代理并汇总结果，随后在同一次调用里挂起等签收（中断时返回 `halt` 与提交回执） |
| `flowgate_test` | 当前 Agent 提交结构化测试报告，交件立即返回 |
| `flowgate_cancel` | 放弃流程、解冻 scope、记录事件并通知当前等待门禁 |
| `flowgate_pause` | 暂停当前流程，可用 `resumeHint` 记录恢复后的下一步 |
| `flowgate_resume` | 不会恢复流程：暂停只能由用户在工作台门禁上解除，调用它一律失败并说明原因（R14） |
| `flowgate_cleanup` | 预览当前工作区已结束流程，确认后删除快照；结项证据随流程一起删除，审计事件保留 |
| `flowgate_evidence` | 读回并核验一条已结项流程的结项证据（验收账本、改动摘要、结项方式与指纹）；省略 `flowId` 时读当前会话这条流程 |
| `flowgate_commands` | 对被拒的变更性命令表态：`supplement` 补进清单（解冻 scope、退回 S1 等批准），`decline` 明确不补（之后仍然被拒） |

**暂停有四种来由，界面必须分开念。** `pauseReason` 是 `user`（用户在工作台点的）、`storage`（状态写盘失败，进度可能没存上）、`ask-timeout`（追问等满上限没人回应）或 `open-question`（同一项需求用户两次说「先不定」）。前两种的恢复提示是「先确认存储可用」，后两种是「Agent 会把那道题重新问一遍」——把四种混成一句「流程已暂停」，用户就不知道该先去修磁盘、先去点恢复还是先去回答。

追问超时之所以要停下来，是因为超时只说明「这一轮等待结束了」，不说明「用户不打算答」。把 Agent 放回去，它会先写草稿、先扫仓库，行为全建立在对自己那一问的猜测上；再调一次 `flowgate_ask` 还会把旧卡片顶掉，用户手上那道题的上下文就没了。所以 `askTool` 等满上限后调 `setPaused` 把流程停下，卡片留在 `grill.pending` 里；用户点「恢复」时 `pauseControl` 排一条唤醒消息，要求 Agent 用 `flowgate_ask` 把那一问原样重问一遍（问题与选项不要改写）。答案不预填进唤醒消息——替用户选等于替用户答。暂停期间工作台不渲染追问卡片（`pendingAnswer` 里带 `!view.pause`），那道题靠暂停横幅的 `resumeHint`（`等你回来回答的追问：<问题原文>`）念给用户，恢复后卡片才重新出现。

**S1 的一项没定下来，流程就停在这。** 需求里用户说「先不定」的那些项，以前只有一条出路：Agent 把它们从 `open_questions` 里删掉才能交件——于是它把没问清的塞进 `assumptions` 或改写成 `decisions`，规则惩罚诚实、奖励装懂。现在的处理分三段：追问卡片上「先不定」记一条 `deferred: true` 的答题记录（不带选项、不带自定义），这道题原样存进 `flow.grill.reask` 而不是丢掉；交件时 `open_questions` 非空返回 `needs-revision`（流程停 S1、门禁不开），Agent 回去再问一次；同一项第二次说「先不定」，答题分支当场 `setPaused(flow, true, { reason: 'open-question' })`，恢复按钮交给用户。不设次数上限——这件事只有用户能定，问他几次都合理。

有标推荐项、且不是多选的题多一个「就按推荐定」：用户把决定权交出来了，答案照用，但记录里记 `by: 'recommended'`，与他自己点的 `by: 'user'` 分开——「这是系统帮选的」必须留在账上，否则结项证据里分不清哪些决定是人做的。

**问没问到，靠 `topic` 记，不靠「问了多少题」。** `S1_INTAKE` 六项（目标与成功标准 / 不做什么 / 怎么算做完 / 命令与文件从哪来 / 边界与失败后果 / 外部依赖与权限）是需求的地基，`flowgate_ask` 的 `topic` 枚举就是这六项。`intakeCoverage` 只认带 `topic` 的答题记录：一道题标了哪一项才算问过哪一项。交件时把 `asked` / `missing` 写进 `flow.doc.intake` 随文档落盘，工作台在用户批准前念出缺口——但它是**提醒不是硬闸**：会话原生提问同样问到了用户却没有 `topic` 可标，把「带标记的追问问过几条」当成「问没问」的证据，撑不起一道阻止交件的闸。`intakeView` 读 `flow.doc.intake` 而不是实时统计，因为用户批的是那一版文档，其后的追问不能反过来把旧账抹平。

**同一时刻只允许一道没答的题。** `askTool` 在挂新卡片前先看 `flow.grill.pending`，还有一道没答就拒绝——新问题顶掉旧的，等于让没答的那道自行跳过，用户手上的上下文也跟着没了，而且他根本不知道发生过。唯一放行的是「同一阶段同一轮、问题一字不差」，也就是用户点「恢复」之后 Agent 该做的原样重问。会话原生提问（`ask_user_question` 的投影）走的是另一条：它本来就在工作台点不动（`answerable: false`），所以不覆盖 `grill.pending`，只记一条 `grill.asked` 事件（`deferred: true`）留痕，工作台继续显示用户真正该答的那道。

**门禁上用户核的是功能清单，不是文件与命令。** S1 批准那一屏的主体是 `in_scope.features`：每条带 id、要做什么（`what`）、为什么（`why`）、怎么算做完（`done_when`）、这一条不做什么（`not_doing`）与挂的验收标准（`acs`）。`what` 与 `done_when` 用产品经理看得懂的话写「做完之后用户能做什么」，不写技术实现——「加一个 lock 字段」不是功能，「令牌过期后能自动续期」才是。条数上限 12（`SCOPE_FEATURE_MAX`）比命令清单的 20 紧，因为一屏读不完的清单用户会直接滑过去。

功能条目非法是**报错退回**，不是静默丢弃：文件清单越界剔掉时用户还看得见被剔的那一行，功能被丢是无声的——「写进去了但看不见」这一屏就没法核。`feature-unknown-ac` 是硬阻塞（挂的 AC id 必须真实存在，挂错等于这条功能没人验，S4 只按验收标准产出证据），但一条功能一个 AC 都不挂不算错，只在界面提示。

文件与命令退到默认折叠的「技术细节：N 个文件、M 条命令、K 条共用契约」：命令合成一个代码块（带目录后缀的条目在块下方单独说明执行目录），文件走树形（完整路径挂在 `title` 上，缩进只表达层级——树上只渲染 `node.name`，三层目录就是三行）。这不是把命令清单降级：它仍然要过体检与增补轮，只是**不再要求用户逐条审它**，正当性来自「这些命令是为了做这几件事」加上机器验过。
**判卷的那份事实要发回给 Agent，而不是只在批准时用来判它。** S1 的 `scopeReadiness` 会拿 `projectProfile(cwd)` 判每条命令在这个仓库里跑不跑得起来（脚本键在不在、脚本体点名的相对路径在不在、可执行体在不在 PATH、是不是已经声明的生态），但这份事实以前只用来判卷：Agent 手里只有工具描述里一句「`commands` 必须从项目里读出来」。它读得对不对，要到批准那一刻才知道，代价是退回重写整份 scope。`lib/candidates.js` 的 `commandCandidates` 把同一份 profile 投影成候选命令表（每条带可核验的 `from`，如 `package.json:scripts.test`、`vitest.config.ts`），由 `flowgate_start` 的回执与 `flowgate_status` 的 S1 段念给 Agent；`flowgate_doc` 的描述改为「优先从候选表里挑」。表只陈述、不判卷——真判定仍是 `commandFeasibility`，两处读的是同一份 `projectProfile`，所以不存在「发卷一套题、判卷另一套题」。候选表不落盘：仓库随时会变，存下来的表会把「表里没有」误读成「跑不了」。

**来源标注写了什么，结论只交回 Agent。** `sourceVerdicts` 拿 `command_sources` 与候选表对一遍，分三档：系统在仓库里读到过它 / 标了 `manual:<说明>` / 对不上。第一版把第三档写进 `scopeReadiness` 的 risks，等于给它加了一道门禁——而 `command_sources` 本是可选字段，写错出处只该影响「后来的人查不查得到它从哪来」，不该拦住批准；更何况用户那一屏核的是功能（见上）。现在这档结论由 `sourceLines` 在 S1 状态里念一遍、并在 `flowgate_doc` 交件回执末尾补一句，Agent 看到就能自己改。**判定只有一处，呈现分两处**：`scopeReadiness` 不读它，谁也没有第二套判据。
**清单对账只陈述，不判定。** S2 的开发摘要以前只回答一半：改了什么、在不在清单内（`inScope`）。反向那一半——清单点了却没动——没有出口，于是「清单估宽了」没人看得见。`lib/routes.js` 的 `workbenchDevChangesOf` 现在多返回一份 `reconcile`：`scopeFiles` / `changed` / `untouched` / `unlisted`，数据还是 `collectChanges` 已经采到的那份 git 变更，不新增采集。它**不进任何门禁**：计划要改、后来发现不用改是正常开发，它说明的是清单估宽了，不是这一轮做错了。结论两头各念一次——界面念给用户（`ReconcileNote`），S2 交件回执念给 Agent（`reconcileLines`）：这一轮结束后，只有 Agent 还能据此把下一轮清单写准。匹配沿用 guard 的精确口径（`pathKey` 精确相等），不引入目录前缀语义——界面若按前缀算，就会出现「界面说没动、写的时候却被拦」的自相矛盾。

**清单不该让用户审宽窄，该让验收标准决定它长什么样。** 文件清单与命令清单是这条流程的授权范围，可用户审不了它们：他看得出「这个功能做没做到」，看不出「改 12 个文件是不是改多了」——他自己就说过「谁会管文件改多少、命令用多少」。所以清单要能从验收标准长出来，而不是让他逐条点头。系统早就会按验收标准反查这两份清单（`fileAttestationOf` 从 procedure 里抽路径、`ac-command-not-authorized` 拦清单外的命令），只是从来没反过来用它**生成**清单，只用来事后审 Agent。

现在验收标准有 `verification.files`（与 `verification.commands` 对称）：这条标准要改哪些文件，由它自己声明。[lib/acceptance.js](../lib/acceptance.js) 的 `fileAttestationOf` 先看声明，再回落到 procedure 的自然语言匹配——`procedureOutsideScope` 只认含变更动词的分句，漏抽是常态，所以声明是主路，反推只当线索。`scopeOwnership(criteria, files, commands)` 列出答不上「为哪条验收标准服务」的文件与命令（测试文件豁免：它是验收标准的执行载体，已经出现在 `verification.commands` 里）。

**这套结论刻意不进 risks。** S1 的 risks 是「接受缺口，还是退回去改」的二选一清单，而「这条文件/命令没人认领」不需要用户拍板——它该由 Agent 自己改。第一版做成 risks，15 套测试当场打红：每一份老夹具都多出一条缺口，交件被退回。结论改由 `ownershipLines` 走 `flowgate_status` 与交件回执交回 Agent，与 0.3.65 的来源核验同构；界面上只做归属陈列——功能卡说「这条要用到 N 个文件、M 条命令」，文件树每行末尾标 `· AC-1` 或「· 没有验收标准认领」，命令代码块下方逐条列归属（代码块本身保持纯净可复制）。

**收回授权与扩大授权的代价不同，所以是两条路。**

命令清单此前只增不减：`flowgate_commands` 只有补录与拒绝，`appendScopeEntries` 明写「禁止删除或替换已冻结条款」。清单写宽了（S2 才发现某条命令用不上）只能退回 S1 重写整份需求文档，而命令数还有硬天花板 `Math.max(8, 可执行验收标准数 × 2)`，只加不减迟早顶到。

补上的是 `trimScopeCommands`，它只做一件窄事：收回「没有任何验收标准的 `verification.commands` 引用它」的命令。判据由系统按冻结 scope 自己算（与 `fileAttestationOf` 同一条规矩：不采信申请方自报），走 `commitFrozenScope` 就地重写条款、归档上一版凭据，**不退回、不作废任何产物**。被引用的命令删不掉——删了那条验收标准就没有实测输出可归档，要删得先改验收标准，那是需求变更，本来就该回 S1。

这与 0.3.69 的「不给用户删掉这一项的按钮」不矛盾。那条说的是别让用户判「清单宽了还是窄了」——他判不了，也不该判；这里判的是「有没有验收标准依赖它」，系统算出来的可测量事实，用户只是确认。

事件分两条记（`scope.command_trimmed` 与 `scope.command_assigned`）：合成一条，事后就看不出这份清单是被收紧过还是被放宽过。

**自动通过是在替用户认下一个范围，认之前先确认系统真的看过。** `judgmentGaps(flow, stage)`（[lib/flow.js](../lib/flow.js#L1213)）只问一件事：这一关该看的，系统看到了没有。四种「检查员没到岗」的情况一律挡住自动通过，由 `stageGateBlockers` 加在所有阻塞项之前——S1 命令清单有内容，但仓库里既没有 `package.json` 也没有系统认得的工程配置（那一层整个没判）；S2 变更采集没跑完（`devChanges.error`）；S3 评审读取痕迹标了 `partial`；S4 通过项是 unit / integration，却只有报告里自报的退出码、没有实测输出。**只在自动模式下生效**：手动模式下用户自己就是那个看的人，再拦一次等于替他做决定。

S2 另有两条进判据、但 `untouched` 不进：这一轮一个文件都没动却交了开发摘要，是「替你认下一个没有发生的改动」；动的全在冻结清单之外，是「替你认下一份没人授权过的改动」。`untouched`（清单点了却没动）只说明授权范围比实际需要大，那不该拦住一次本来正确的开发。对账口径只有一份——[lib/scope.js](../lib/scope.js) 的 `reconcileScopeFiles`——判据与界面读同一个结果，避免「界面说没动、判据说动了」。

**全自动走完的流程，结项后要能回答「谁批的」。** 自动放行以前只写在 `flow.autoPassed` 里，结项证据不带它，于是全自动走完的流程与用户逐关点过的流程在证据里一模一样。[lib/evidence.js](../lib/evidence.js) 的 `buildTerminalEvidence` 新增 `approvals`：按 S1→S4 逐关记 `by: 'auto'`（附当时逐条判据 `checks`）或 `by: 'user'`（附用户的决定）。界面同时补上 `AutoPassedNote`：此前只有「没通过」才说话（`AutoBlockedNote`），通过了就当没这回事，用户连自己被放行过几关都不知道。

`*_run` 入口要求宿主具备下述协议与守卫能力；条件不满足时返回带原因的降级结果，也可由当前 Agent 使用直接提交报告的工具。四个交件工具（`flowgate_doc` / `flowgate_gate` / `flowgate_review` / `flowgate_test`）落盘后立即返回 `decision: 'submitted'` 与 `gateId`，真正挂起的是 `flowgate_wait`，它等到用户在工作台确认、退回、跳过或放弃才返回。`flowgate_review_run` / `flowgate_test_run` 是例外：它们把「跑子代理、落盘、等签收」放在同一次调用里，落盘后直接挂起，中断时返回 `decision: 'halt'` 与 `submitted` 回执。

## 代码结构与分层

`lib/index.js` 原本是九千多行的单文件，里面用「分区注释」划出持久化、流程模型、门禁决策、scope 守卫等区域。注释不是边界：任何一处代码都能随手调用隔壁分区的函数，改一个门禁判定要在同一个文件里跳两千行。现在这些分区各自成了真实模块，`lib/index.js` 只剩装配——它认识所有人，没有人认识它。

### 模块地图

依赖方向自上而下，箭头表示「A 用 B」：

| 层 | 模块 | 职责 |
| :--- | :--- | :--- |
| 地基 | `revisions.js` `text.js` `limits.js` `events.js` `ecosystems.js` `service.js` `session.js` `gate-hub.js` | 修订戳、字素计量、上限常量、事件登记表、生态白名单、当前服务句柄、会话解析、门禁等待表。互不依赖（`limits` 用 `text`） |
| 结构 | `shellchain.js` `ledger.js` `provenance.js` `acceptance.js` `scope.js` `stages.js` `store.js` `workspace.js` `snapshot.js` `rollback.js` | 命令链解析、发现账本、内容指纹、验收判据、scope 口径、阶段常量、落盘、工作区配置、快照代数、退回单 |
| 判定与写入 | `guard.js` `write.js` | 一次调用能不能碰项目外（三条通道共用一份实现）、一次状态变化的唯一出口 |
| 领域 | `flow.js` `progress.js` `notes.js` `profile.js` `findings.js` `subagents.js` | 流程是什么、坏了怎么修、进度怎么算、文案怎么说、体检报告、只读子代理 |
| 编排 | `decisions.js` `hub.js` `routes.js` | 用户点下去之后流程变成什么、左侧栏面板怎么读盘、8 条 HTTP 路由 |
| 装配 | `index.js` | 注册 13 个工具、8 条路由、插件生命周期。唯一的「认识所有人」的模块 |
| 页面产物 | `client.js` | 单文件单闭包，不在 `HOST_MODULES` 里，独立用 factory 指纹核对 |

### 分层由检查守住，不靠自觉

`node scripts/verify-layers.mjs` 已接进 `pnpm run check`，守四件事：

1. **清单一致**：`lib/` 里每个 `.js` 都在 `lib/runtime.js` 的 `HOST_MODULES` 里，反之亦然。加模块忘了登记、删文件忘了除名，都会红。
2. **不许反向依赖**：除 `index.js` 外没有模块可以 `import './index.js'`。装配层只能被外部引用。
3. **每人都有戳**：每个模块导出并登记 `FLOWGATE_MODULE_REVISION`。漏了就是「这个模块改了但页面看不出」。
4. **底层不许往上长**：地基、结构、判定与写入这三层的依赖是白名单制——`store.js` 只能依赖 `events` / `revisions` / `scope`，`guard.js` 只能依赖 `events` / `revisions` / `scope` / `shellchain` / `stages` / `store`，诸如此类。上层（`flow` / `decisions` / `routes` / `hub` / `index`）不设白名单，它们是编排，本来就要横向调动很多东西。

白名单是这次整理的一个具体产物，也是它最容易被绕过的地方——加一行 `import` 就能跨回去，而运行、测试全都照常绿。所以这条检查必须留在 `check` 里，而不是写在文档里当口号。

**工作台摘要以持久化存储为源**。数据库与 WAL 的签名变化时重新扫描。当前宿主的内存状态只用于覆盖本次视图，写盘失败时不会污染共享摘要。清单读的是摘要投影，不是完整快照：`readStoredSummaries` 用 `json_extract` 就地取字段，读不出来的行（坏 JSON、缺 `id` / `sessionId`）不进货架、只登记 `problems`，与 `readSnapshots` 一个口径——清单上多一条点开什么都没有的幽灵流程，比少一条更难解释。

**读侧三条路径，各有各的范围**。冷恢复 `readSnapshots(cwd, problems, { liveOnly: true })` 只要活流程：`hydrate` 收下快照后立刻跳过终态行，把历史结项快照的 body 读出来再丢掉是白读。详情与 `flowgate_evidence` 走 `readSnapshot(cwd, id)`，主键命中一条，不再把整片历史读进来再 `.find()`。清理预览与工作台清单要终态行，走默认的全量读或摘要投影。三条路径共用快照版本准入、坏行登记与体积上限判断。FG-12 将快照代数从 2 升到 3，并将独立的结项证据格式从 6 升到 7。旧代快照拒载，旧格式证据拒验，旧数据保留物理记录，无迁移。

**SQLite 事务边界**。`commitFlowChange()` 提交候选快照、回执和领域事件，成功后才更新内存和唤醒等待器。读侧只有一处来源：库。旧 JSON 快照与 JSONL 审计不再参与任何读取。

**版本号随快照存，写盘时跟库对账**。`saveFlow()` 在 `BEGIN IMMEDIATE` 之后读出库里那一行的 `revision`，与 `original.storageRevision` 比对：不相等说明手上这份已经落后（另一宿主写过、或冷恢复时读到的旧版本），直接抛 `storage-conflict`，不写。版本号本身写进 `body` 里的 `storageRevision`，不放在进程内的记账表——`repairFlow` 与 `structuredClone` 都会造新对象，挂在对象上的记账会跟丢。冲突与 `storage-busy` 是两种出路：busy 是「等一下能过」，宿主把流程暂停等人处理；conflict 是「你手上这份过期了」，宿主读回最新版覆盖内存后让 Agent 重做那一步，不暂停。

### 调用点由静态扫描守住

`node scripts/verify-references.mjs` 已接进 `pnpm run check`，守的是「每个调用点的名字在本文件里有出处」：名字紧跟左括号，却既没有 `import` 绑定、也没有 `function` / `class` / `const` / 形参 / `catch` / `for-of` 这类声明，也不是语言或平台内置——这就是一个只在运行到那一行时才炸的 `ReferenceError`。

这条检查来自一次真实事故：`setWorkspaceGateWaitMinutes` 从 `lib/index.js` 搬到 service 实例之后，`lib/routes.js` 的 `setGateWaitMinutes` 分支仍写成裸函数调用。语法检查看不出问题，用例全绿（G40 直接调 service，从不走那条分支），用户点保存只拿到 `setWorkspaceGateWaitMinutes is not defined`，还被路由的 `try/catch` 包成 409「路由冲突」。

实现上有三个刻意的选择：

1. **模块清单从 `lib/runtime.js` 的 `HOST_MODULES` 读**，脚本里不另抄一份。抄一份的下场是拆模块时忘了改这里，检查变成假通过。
2. **先做词法剥离再扫描**：注释、字符串、正则字面量、模板字符串的静态部分换成空格，模板插值里的表达式照常参与。剥离在字符状态机上做，不靠逐行正则——正则字面量里的引号不会把后文吞进字符串态。剥离后行号不漂，报错能直接定位。
3. **不查属性访问**：`service.foo()` 的方法在不在那个对象上属于运行时契约，静态无从判断。同理不覆盖 `eval` / `new Function` 拼出的代码、`with`、不带括号的裸引用（`typeof foo`）、作用域遮蔽与 TDZ、跨文件 re-export 链。

同一个脚本还守另一件事：**同一个动作只能有一个出口**。`lib/client.js` 里对 `fetch` 的裸调用只允许出现在 `fetchJson` 函数体内（`EXIT_GUARDS` 表，先定位函数体的花括号区间再判调用点落在哪）。理由与上一条相反却又相通：那边查的是「名字没有出处」，这边查的是「出口不止一个」。一次请求原来有轮询、写动作、面板三个出口，各自决定要不要设期限、要不要读正文，改一个漏两个——正文停滞导致的永久转圈就是这么漏出来的。收敛之后唯一会复发的地方，是新加一条请求时顺手写一句 `await fetch(...)`，所以用检查把它堵住。

自检用例在脚本里（`--self-test`），含「裸调用被抓」「注释与字符串里的名字不查」「模板插值表达式里照抓」「正则与除号不吞后文」「行号精确」等 55 例，其中 10 例专测出口守卫（函数体内放行、体外被抓、属性访问不算、嵌套函数仍在范围内、不 await 也算）。检查链里它是最后一道，跑在 `verify-invariants` 之后。

### 加一个新模块的顺序

1. 在 `lib/` 建文件，头部写清「这个模块回答什么问题、不回答什么」，导出 `FLOWGATE_MODULE_REVISION` 并调用 `registerModuleRevision`；
2. 把文件名加进 `lib/runtime.js` 的 `HOST_MODULES`（模块清单只有这一处出处）；
3. 如果是地基/结构/判定与写入层的模块，在 `scripts/verify-layers.mjs` 的 `ALLOWED_EDGES` 里声明它允许依赖谁；
4. `node scripts/stamp-revisions.mjs` 盖章，再 `pnpm run check` 全绿；
5. 对外形状变了才需要动 `test/fixtures/contract-baseline.json`——工具与路由的契约由那一套独立守着。

### 不变量编号：索引在 `docs/invariants.md`

代码注释里的 `（G34）`、用例名里的 `G10：…`、提交说明里的编号，指的都是 [docs/invariants.md](invariants.md) 表里的一行。这张表是编号的唯一出处，每个编号一行：不变量本身、落点模块、守它的检查。

编号只写在注释里有两个失效方向，而且都不会自己报错：新加一条不变量、代码里引用了 `G43`，索引里没有——半年后没人知道 G43 是什么；删掉一段实现、引用它的注释与用例一起没了，索引里那一行变成没有所指的符号。所以 `scripts/verify-invariants.mjs` 做双向核对：`lib/` 与 `test/` 里出现的编号必须在表里（缺了报 `unlisted`），表里的编号也必须在代码里还出现（缺了报 `unused`）。它同时核对两列事实还成立——落点模块在不在 `lib/`、检查文件在不在仓库里。

三条写表规矩：

1. **落点写模块名，不写函数名**。函数会被搬（这个仓库刚搬过一轮），模块名有 `verify-layers` 守着改名；写函数名的话，表会在下一次搬迁后静默失效。
2. **退役的编号不删行**，在「不变量」那一格开头写「（已退役）」，并从代码里删掉引用。`docs/verification.md` 按编号记录每次修复的来龙去脉，删了行就断了链。
3. **先加行再引用**。顺序反了会被 `unlisted` 拦下——这条检查的意义就是让「先写代码后补文档」变成一次失败。

### 宿主子代理协议

已按 DSH `0.2.2-rc.5` 官方源码核对契约，`startActivation` / `getProvider` / `prepareContinuable` / `delivery` / `dispose` 的签名与 rc.3 一致。使用 `subagents.startActivation` 与 `getProvider('spawn')`，不再支持旧的 `start` / `list`。启动前预留 `childId` 并登记会话归属和只读限制，使用 `delivery: 'caller'`；返回值为 `{ childId, name, messageId, result, dispose }`。新版协议没有 `toolFilter` 字段，不能依靠它剥离写工具。

能力探测区分服务缺失、接口不匹配、`spawn` provider 缺失、不支持预留 `childId`、`tools.guard` 最终守卫缺失；任一条件不满足时，`canSpawn` 为 `false`，启动入口报告具体原因并且不启动子代理。执行失败或报告无效同样保留原因，评审降级为 `advisory` / `MINOR`，测试记为 `uncovered`。`by: 'subagents'` 仅表示调用路径，不能证明子代理执行或报告成功。

启动信号只控制 activation 发布前的取消；已发布的 activation 在取消、超时或放弃时必须调用 `dispose` 停止并释放。取消后不再启动后续角度或方向，也不写入迟到的聚合结果。确认 `dispose` 成功后才解除子会话守卫；启动无回执或释放失败时，错误包含子会话 ID，并保留只读隔离、撤销变更命令权限。宿主的启动 reject 可能发生在消息已经投递之后，不能当作未执行的证明。用户自行启动的其他任务仍需自行停止。

### DSH 版本兼容声明

`engines.dsh` 是宿主唯一读取的准入字段：宿主 preflight 一旦发现它存在，就**只**按它判定，`peerDependencies` 被忽略；判定方式是 `semver.satisfies(运行时版本, 范围, { includePrerelease: true })`。

因此 `engines.dsh` 必须写成**范围**，不能写精确版本。写成 `0.2.2-rc.3` 的后果不是「提示版本不符」，而是宿主在启动时把这一行标成 `disabled`，只在 stderr 留一句 `disabling profile plugin ...`：插件界面和工具全部消失，看起来像插件坏了。

当前声明为 `>=0.2.2-rc.3 <0.3.0-0`，要点两条：

- 下界必须带 prerelease（`>=0.2.2-rc.3`）。写成 `>=0.2.2` 会拒绝 rc.3、rc.5 这些预发布版本。
- 上界必须写 `<0.3.0-0`。写成 `<0.3.0` 仍会放行 `0.3.0-rc.1` 这类预发布版本。

`dsh.compatibility.*` 只是商城口径，宿主不读，但必须与 `engines.dsh` 保持一致，否则商城显示与实际准入会打架。`dshReleases` 逐版本记录已核对源码的宿主版本。

`test/install.test.mjs` 内置一份最小 semver 判定，把「`engines.dsh` 是范围」「范围接受 0.2.2 全系、拒绝 0.1.x 与 0.3.0」「商城口径与之一致」钉成断言。以后升级 DSH 时：核对新版本契约 → 在 `dshReleases` 补一条 → 确认断言里的版本清单仍然成立。

## 修改代码后如何生效

安装方式决定「改代码」与「运行版本」之间隔了几步。两种都支持：

| 安装方式 | 改代码之后 |
| :--- | :--- |
| `link:D:/Projects/dsh-flowgate` | 保存即生效（重启 DSH 后）。开发期方便，但**运行中的插件就是正在改的这份代码**，改坏了没有退路 |
| `file:D:/Plugins/flowgate-pkg/dsh-flowgate-x.y.z-YYYYMMDDTHHMM.tgz` | 不生效。要跑 `node scripts/publish.mjs` 重新打包并 `pnpm install` 才换上 |

`file:` 安装是复制内容，不会同步源码改动。插件本身在有 bug 的版本上开发插件，会踩到「用有 bug 的守卫修这个守卫」——判定规则一边改一边生效，改错时连正确的调用都可能被自己的半成品规则拦下。所以**改插件自己的代码时推荐 `file:` 安装**，用 `link:` 只在你确实需要热调试时临时改回去。

| 修改位置 | 生效方式 |
| :--- | :--- |
| [客户端](../lib/client.js) | 确认同一 DSH checkout 的 `pnpm run dev:web` 构建监听器在运行，才可依赖客户端重建与热更新；否则需按宿主方式重建 Web 产物并刷新 |
| [宿主端](../lib/index.js) | 完全重启 DSH 进程，清除模块导入缓存 |
| 包中的客户端声明或导出 | 重启 DSH，重新加载 bundle 元数据 |

desktop profile 使用 `link:D:/Projects/dsh-flowgate` 时会直接指向本项目，此时仅修改宿主 JavaScript 无需重新安装，但必须完全退出并重启 DSH 才加载新模块；使用 `file:` 安装时还必须先重新打包再安装，见下节。之后刷新原有 GUI 地址，客户端产物也需按上表重建。只刷新浏览器不会更新宿主模块。不要仅凭源码、预览或单测已更新就认定当前运行的 DSH 已加载新代码。

### 发布到 `file:` 安装

`node scripts/publish.mjs` 做四件事：先比版本、跑一遍 `npm test`、把当前工作副本打包到发布目录（文件名带时间戳）、把 profile 的依赖声明指向新包。它**不执行 `pnpm install`，也不重启 DSH**——什么时候真正换上，由你决定。

```bash
node scripts/publish.mjs                # 版本闸门 + 自测 + 打包 + 改 profile 依赖
node scripts/publish.mjs --skip-test    # 跳过自测（跳不过版本闸门）
node scripts/publish.mjs --no-profile   # 只打包，不动 profile
node scripts/publish.mjs --force        # 确需重发同一版本时放行
```

发布目录默认 `D:/Plugins/flowgate-pkg`，profile 默认 `~/.dsh/profiles/desktop`，可用 `FLOWGATE_PKG_DIR` / `FLOWGATE_PROFILE_DIR` 覆盖。脚本结束后仍需两步才生效：在 profile 目录跑 `pnpm install`，再完全退出并重启 DSH。

四步的顺序是有意的：**版本闸门排在自测之前**。忘了升 `version` 时脚本在第一步就停下，不会先花几分钟跑完测试、再生成一个和上次同名的包。

必须记住的几点：

- **版本不递增就发布不了**。第一步扫描发布目录里同名包的版本，`package.json` 的 `version` 不高于已有最大版本就中止并报错（退出码 1，不是警告）——包名虽然带时间戳、旧包也不会被覆盖，但装上的仍是同一个版本号，pnpm 判为「没有变化」而跳过解压，看起来装上了其实是旧内容。比较的是版本号本身，`0.1.10` 高于 `0.1.9`，与文件名字典序无关。scoped 包名也认：`npm pack` 会把 `@scope/pkg` 写成 `scope-pkg-<version>.tgz`，闸门按这个写法匹配，所以 scoped 仓库里同样能判出「没升版本」。
- **确需重发同一版本时加 `--force`**。它跳过的是「必须递增」这条检查，放行时打印 `--force：跳过版本递增检查（…），仍然继续。`；若发布目录里已有同版本包，紧跟着还会打印 `发布目录里已有 N 个 <version> 的包，这次生成带时间戳的新文件，不覆盖它们。`——旧包始终留着，`--force` 只是让这次「同版本再发一次」在日志里看得见。版本比发布目录里的最大版本**更低**时 `--force` 也放行，但那是降级不是重发：放行文案换成 `--force：package.json 的 X 比发布目录里的最大版本 Y 更低，仍然继续——这次发布会让 profile 指向一个更旧的包。`，后面再多打一句 `注意：这一版比发布目录里的最大版本低，profile 会被指向一个更旧的包。`——两种情况共用一句话的话，从日志里就看不出自己刚把 profile 降级了。
- **包名带时间戳**。打包后文件名是 `dsh-flowgate-<version>-<YYYYMMDDTHHMM>.tgz`，同一分钟内重复发布再追加 `-2`、`-3` 序号，所以每次发布都是新文件名，不会互相覆盖；旧包原样留在发布目录里。加时间戳之前会先看包名末尾是不是正好等于 `package.json` 的 `version`：版本号自己就可能带一个形如 `1.0.0-20261126T1000` 的 prerelease，那串字符是版本的一部分、不是上一轮发布加的时间戳，剥掉会让包名与 `version` 对不上号，而闸门正是按文件名解析版本的——这种情况原样保留。
- **发布结束打印本次包的 sha256**。它只供人工核对，不参与「要不要重发」的判断——那由版本闸门决定，指纹是留给人对照的。
- **`--no-profile` 时 profile 一个字都不动**。spec 只打印在日志里，要生效得自己抄进 profile 的 `dependencies`；所以这种情况下收尾不会再让你 `cd` 进 profile 跑 `pnpm install`——依赖声明还指着旧包，照做只会装回旧版。
- **出错时说清是哪个文件、包打好没有**。profile 的 `package.json` 读不了或顶层不是对象，报「读不了 <路径>」并退出，同时打出已打好的包路径与手动接法；`FLOWGATE_PKG_DIR` 指向一个普通文件时报「读不了发布目录 <路径>」；发布目录建不出来（只读磁盘、没有写权限、父路径是个文件）时报「建不了发布目录 <路径>」，并说明版本闸门与自测都已经通过、只差一个可写的目录。这几种情况都不甩 Node 的裸调用栈。profile 的 `dependencies` 必须是普通对象（是数组时 `JSON.stringify` 只序列化索引项，写回去的文件里根本没有这条依赖），`dsh.profile.bundles` 只在确实是数组时才谈得上「含不含」——写成字符串时 `includes` 会做子串匹配，`other,dsh-flowgate` 也会让检查静默通过，所以这种情况下明说「无法确认」，不靠子串蒙混。
- **发布目录里留旧包就是回退路径**。新版有问题时把 profile 的依赖指回上一个 `tgz`，再 `pnpm install` 并重启即可，不要删历史包。
- **流程数据不在插件目录**。`.dsh-flowgate/` 在流程所在工作区下，换安装方式不影响已有流程快照。

`test/install.test.mjs` 只核对**安装副本自身**是否完整可加载，不跟工作副本比版本——「改了代码还没发布」不会让它失败，否则 S4 的 `npm test` 会因为发布节奏而非代码问题报错。版本不一致时它只打印一句提示。

### 运行版本核对

客户端版本使用实际执行的**具名 factory** 的 `factory.toString()` 字串计算 SHA256，与宿主从磁盘读取的同一具名工厂字串 SHA256 对比；宿主版本另比较模块加载时的 SHA256 与当前磁盘宿主版本。四个值都需提供完整 64 位十六进制摘要。构建改写函数、宿主尚未重启、客户端尚未加载或任一摘要缺失，都不能仅凭文件时间或版本标签宣称已生效。

运行信息包含 `hostRevision`、`diskHostRevision`、`expectedClientRevision`、`clientRevision`，以及 `status: verified | mismatch | unverified` 和 `reason`。只有运行宿主等于磁盘宿主、执行工厂等于磁盘工厂且所有版本均已核对，才是 `verified`；不匹配与未核对都不能报告运行生效。

宿主已加载模块不是通过当前磁盘扫描来冒充：每个宿主模块各自导出 `FLOWGATE_MODULE_REVISION` 的 64hex 字面量，加载时登记该字面量；内容摘要统一 LF 并排除标记自身。模块清单只有一处定义——`lib/runtime.js:10` 的 `HOST_MODULES`，改这个常量即可，别在文档或脚本里再抄一份（抄一份的下场是每次拆模块都要回来改这段，改漏了这里就变成假清单）。修改其中任何一个后，在项目根先运行 `node scripts/stamp-revisions.mjs` 更新指纹，再运行 `node scripts/stamp-revisions.mjs --check` 只读核验，之后才按宿主方式重载插件并由当前页上报实际工厂指纹。未 stamp、旧 ESM 缓存或运行/磁盘不一致时不可报告 `verified`。维护工具的 `--root` 仅用于隔离 fixture 核验。

### 真实桌面端布局取证

[布局取证脚本](verify-layout.mjs) 复用[截图脚本](capture-ui.mjs) 的 CDP 连接及异步求值基础，只连接用户明确提供的**已有、已认证 DSH 桌面端页面**。脚本要求 Node >=22 的内置 WebSocket；插件运行要求 Node >=22.13.0，使用内置 SQLite，无额外依赖。请从该桌面端现有开发者工具取得实际调试地址、完整页面 URL、会话 ID、任务条与目标条的唯一真实选择器，不要求另行启动 `dsh web` 或提供不存在的启动链接。

调试地址通常得自己开。桌面端默认不监听 CDP，用[启动脚本](../scripts/start-cdp.mjs)起一个带调试端口的独立实例（独立用户目录，不影响日常窗口）：

```bash
node scripts/start-cdp.mjs --port 9222
```

脚本会先探测端口，已就绪就只报告不重复启动。关键一步是启动子进程前**删掉 `ELECTRON_RUN_AS_NODE`**：该变量一旦存在，Electron 二进制会退化成纯 Node 解释器，`--remote-debugging-port` 被当成 Node 的非法参数，进程报 `bad option` 后立刻退出。脚本同时清掉 `DSH_NODE_EXECUTABLE` 与 `ELECTRON_NO_ATTACH_CONSOLE`。安装目录里可执行文件名带方括号，脚本按 `.exe` 后缀加排除 `uninstall` 的方式查找，不要用通配符直接拼路径。

先运行 `node docs/verify-layout.mjs --help` 查看中文参数说明，再使用实际值替换以下占位符：

```bash
node docs/verify-layout.mjs --cdp '<已有CDP HTTP(S)地址>' --page-url '<已有真实页面完整URL>' --session-id '<会话ID>' --task-selector '<真实任务条CSS选择器>' --goal-selector '<真实目标条CSS选择器>' --out '<JSON证据输出文件>'
```

`--element` 默认 `.fg-hint`，可显式提供当前会话提示条的唯一选择器；`--tolerance-px` 默认 1 CSS 像素。任务条与目标条参数必填，脚本不猜私有类。脚本只从 CDP `/json/list` 选择 URL 精确匹配的唯一已有 page target，不新建窗口、不导航、不刷新、不修改视口或样式，也不提供认证绕过。`file:` 配图预览不能作为真实验证。

已有客户端 API 为异步调用：

```js
await window.__DSH_FLOWGATE_DIAGNOSTICS__.inspectLayout({
  sessionId,
  element: '.fg-hint',
  references: [{ name: '任务条', selector: taskSelector }, { name: '目标条', selector: goalSelector }],
  tolerancePx: 1,
})
```

返回 `{ pageId, evidenceId, version, clientRevision, runtime, viewport, measurements, status, reason }`，其中 `viewport = { width, height }`；每条 measurement 是 `{ element, reference, left, right, referenceLeft, referenceRight }`，`reference` 保留参照的 `name`。`runtime` 使用上一节的版本结构；布局 `status` 为 `pass | fail | uncovered`。诊断 API 统一核对元素挂载根、会话归属与可见性，脚本再检查两个参照的左右边界与完整版本证据，版本不符绝不能 `pass`。`runtime.pageId` 与 `runtime.viewport` 也必须存在；脚本在本次页面读取只读 `api.pageId` 和实际 `window.innerWidth / innerHeight`，记录为 `pageEvidence`，要求顶层与运行时页面身份一致、实际/测量/运行时视口宽高一致，取证过程中不能切页或改变视口。任何身份或视口缺失、不一致均为 `uncovered`，JSON 保留这些原始证据。API 将已核对的实测结果通过 `action: layout-evidence` 登记到宿主，提交 `{ version, pageId, clientRevision, viewport, measurements }`；只有宿主返回绑定该内容版本和页面的回执，结果才带有 `evidenceId` 与 `version`。脚本要求有效 `pass / fail` 都有这两个字段并原样保留；回执失败或缺失只能记 `uncovered`。

JSON 默认输出到标准输出，`--out` 可额外写入指定文件。没有 CDP、认证、插件 API、唯一可见元素或有效版本证据时为 `uncovered`，表示当前取证未覆盖，不等于代码修改失败；版本未核对或不匹配同样为 `uncovered`，仅在版本已核对的情况下测得边界超容差才为 `fail`。退出码 0 表示布局通过（或帮助/脚本自检完成），1 表示测得不符，2 表示未覆盖或取证参数错误。`--self-test` 只检查参数、target 选择及证据判定，不连接真实 GUI。

当前自动视觉采集器只证明左右边界对齐；颜色、主题等其它视觉要求缺少对应可信采集器时保持 `uncovered`，非空截图路径字符串不能据此变成 `pass`。布局回执只关联本机受支持客户端的采集链路，不能宣称它能够抵抗有权限主动伪造 HTTP 请求或脚本的行为，也不能把该关联当作安全证明。

### 维护说明插图

README 的界面图来自真实插件组件与示例数据；[预览页](ui-preview.html) 以 `file:` 加载组件，不代表真实 DSH 已部署或加载新代码。[截图脚本](capture-ui.mjs) 通过独立 CDP 浏览器更新 README 所用的界面图，并生成 [自动门禁](images/gate-mode.png)和[带缺口结项](images/closure.png)示例。验收证据见[工作台截图](images/workbench.png)，暂停状态见[恢复入口](images/paused.png)。使用现有开发依赖与 Node 22 或更新版本（需要内置 WebSocket）：

1. 浏览器由[一键运行脚本](../scripts/run-ui.mjs)自动准备：它先探测 9229 是否已有可用的 CDP，没有才拉起一个 headless Chrome/Edge（默认依次找 Chrome、Edge，可用 `--browser` 或 `FLOWGATE_BROWSER` 指定），跑完关掉本次拉起的实例，复用他人实例时只读、不关闭。**桌面端 Electron 做不到这一步**：它的 `PUT /json/new` 返回 HTTP 500，而[截图脚本](capture-ui.mjs)靠专用标签隔离，拿不到新标签就安全退出，所以不要直接对着 DSH 桌面端跑截图脚本。
2. 在项目根运行 `npm run test:ui`（等于 `node scripts/run-ui.mjs --verify-only`，只跑断言不产图）；要更新 README 图片时运行 `npm run ui`。如只更新追问配图，运行 `npm run ui -- --questions-only`，可与 `--verify-only` 一起使用。如只更新追问配图，运行 `npm run ui -- --questions-only`，可与 `--verify-only` 一起使用。它覆盖 S1 单选、S2 工作台多选和 S2 会话快捷栏多选。调试地址通过 `FLOWGATE_CDP` 覆盖（默认 `http://127.0.0.1:9229`）。脚本必须通过 `PUT /json/new` 创建专用标签，完成后关闭；若浏览器不支持新建标签（例如 Electron 返回 HTTP 500 / `Not supported`），立即退出，不导航或覆盖已有页面。请使用独立临时用户目录启动 Chrome/Edge，切勿指向日常浏览器配置。整套用例接近 5 分钟，前台运行容易撞上工具超时，长跑请放到后台。
3. 脚本在 264 / 320 / 390 / 768 / 1280 像素、明暗主题下检查空闲但有已结束历史、进行中、完成后与放弃后的布局，同时验证历史展开/收起、每页 10 条分页，以及键盘启动、继续和历史操作。预览可用 `?stage=workspace&state=idle|active|finished|cancelled&theme=light|dark` 切换；`?stage=S2` 展示自动门禁，`?stage=S4` 展示验收缺口，`?stage=paused` 展示恢复入口，`?stage=closed` 展示带缺口结项。进行中样例位于历史第三页，用于检查主入口独立于分页。
4. 同时验证四阶段规则切换、默认原文对照、恢复与统一保存、Esc 取消，以及标题和整理稿自动生成、迟到响应隔离与失败重试。人工核对生成的组件预览图；真实 DSH 仍需按宿主方式构建并刷新其原有 GUI 地址，再单独验证。

**历史回归验证**（非本轮重跑）：源码语法检查及宿主、子代理、集成、客户端、安装五套测试全部通过。新增覆盖无工具预热的宿主重启恢复、目录扫描/文件签名/快照读取错误的连续重试与恢复，以及规则保存、分页、刷新、目录切换后的需求草稿保留和成功启动清理。

**主入口改造验证记录**：使用 Node 24.21.0、Chrome 157.0.8103.51，78 个场景、138 次布局快照、296 项检查全部通过，无脚本异常、横向溢出或布局检查失败。覆盖 1280 / 768 / 390 像素与明暗主题，包含空闲但有已结束历史、进行中、完成后、放弃后，以及其他既有页面；验证了键盘启动与继续、历史 Enter/Space 开合、每页 10 条分页、历史详情无重启表单、完成或放弃后恢复主表单。仅更新 [工作区截图](images/workspace.png)，原有浏览器标签与页面保持不变。

以上结果来自 `file:` 预览加载源码组件与模拟接口，不证明真实 DSH 已加载改动。对 [原有 GUI](http://127.0.0.1:52902) 的只读检查返回 `dsh web authentication required`；独立浏览器会话没有原会话认证信息，因此真实 GUI 的部署加载、运行宿主的新接口与实际门禁交互未覆盖，需另行验证。

**四阶段规则与需求整理的界面验证记录**：本轮使用 Node 24.21.0 和 Chrome 157.0.8103.51，运行更新后的真实组件预览：78 个场景、156 次布局快照、404 项检查全部通过，无脚本异常、横向溢出或失败检查。覆盖 390 / 768 / 1280 像素、明暗主题、四阶段草稿、内置原文对照、单项与阶段恢复、统一保存与保存期间的焦点隔离、Esc 取消、标题与整理稿自动生成、手工编辑保护、迟到响应、失败重试及键盘启动。已更新 [工作区截图](images/workspace.png) 与 [规则截图](images/rules.png)，专用预览标签已关闭，原有标签保持不变。早先的 Windows `OpenProcess` 与浏览器配置目录访问拒绝，在运行策略更新后通过独立临时浏览器重试解决。上述结果来自 `file:` 预览和模拟接口；对[本轮原有 GUI](http://127.0.0.1:53164) 的只读请求仍返回 `401 Unauthorized`，未替用户重启 DSH，真实宿主新接口、真实模型请求和实际门禁交互仍需加载新版本后验证。

最终冻结版自动化验证使用捆绑的 Node 24.21.0 绝对路径，按包脚本原有顺序执行五套入口，整组退出码为 0：宿主 202 项、子代理 58 项、集成 29 项、客户端 143 项、安装 17 项，共 449 项通过。除普通引用句中的 URL、ASCII 与 Unicode 路径保真、双侧歧义降级、原子配置失败及授权生命周期回归外，新增五条长中文/多目录引用路径性能用例、八条统一期限边界和六条未知冒号路径用例。假模型立即返回时，五条性能用例整次调用实测约 2.33 / 1.41 / 2.30 / 2.44 / 0.44ms，均严格检查成功、完整整理稿及低于2000ms；这些数字不代表真实模型耗时。逻辑期限用例通过阶段事件推进单调时钟，在定时器不执行的情况下验证11999ms成功、12000ms准备/流创建/片段/结束/JSON成功或抛错/保真校验均超时回退，并恢复所有全局替身。运行策略更新后，原先因禁止 `spawn git` 跳过的真实 Git 子进程采集场景也已实际通过。宿主、客户端、需求整理模块、截图脚本语法检查及 `git diff --check` 均通过；真实GUI加载和真实模型请求仍以上一段的未覆盖范围为准。

**布局优化验证记录**：本轮保持业务逻辑与交互入口一致，调整工作台密度、快捷台主次、窄容器验收表与固定弹窗的响应方式。`npm test`、`npm run check` 与最终客户端 237 项回归均通过；Chrome 157.0.8103.79 下的组件预览覆盖 264 / 320 / 390 / 768 / 1280 像素、明暗主题，共 130 个场景、260 次布局快照、692 项检查，无失败、脚本异常或横向溢出；隔离复核确认原有浏览器标签与页面保持不变。历史分页新增真实矩形与滚动可达性检查；另外 47 项快捷台、窄宿主验收表、弹窗和历史滚动检查通过。已更新 [工作区截图](images/workspace.png)、[规则截图](images/rules.png)，并补充 [快捷台截图](images/quick-panel.png)。以上为源码组件与模拟接口验证；对[本轮原有 GUI](http://127.0.0.1:60160) 的只读请求返回 `401 Unauthorized`，真实宿主加载版本与实际门禁交互未覆盖。

**折叠控件现代化验证记录**：统一内置原文、技术诊断、其余发现、更多操作、流程记录及按钮式展开入口的视觉反馈与内容间距，保留原生开合和既有业务行为。客户端 237 项回归与 `npm run check` 通过；Chrome 157.0.8103.79 下的组件预览覆盖 264 / 320 / 390 / 768 / 1280 像素和明暗主题，130 个场景、260 次布局快照、712 项检查通过，无失败、脚本异常或横向溢出，原有浏览器标签保持不变。另 140 项专项检查验证诊断长文本、其余发现、全文开合、快捷台 scope / 修改需求状态、向上浮层与减少动画偏好；修复了 264px 下更多操作按钮换行后菜单向左越界的问题。截图前将展开原文滚入可视区域，便于查看标题与正文。验证使用源码组件和模拟接口，真实宿主加载及实际门禁交互仍未覆盖。

**轻量折叠改版验证记录**：根据轻量融入正文的方向，移除普通展开入口的整行边框与底色，使用左侧小箭头、紧凑文字和正文细竖线；原名未变时不重复显示标题，改名后仍保留内置原名。首轮五种宽度与明暗主题检查覆盖 130 个场景、260 次布局快照、712 项检查，均通过；随后专项发现长评审说明被原双列布局挤压，改成可换行的无框正文列表。最终客户端 237 项、折叠专项 140 项、语法与版本检查全部通过。更新 [规则截图](images/rules.png)，新增 [正常鼠标状态的展开近景](images/disclosure.png)。测试来自源码组件与模拟接口，不代表真实宿主已经加载。

**README 配图更新（2026-12-02）**。使用独立的 Chrome 158.0.8127.88 加载当前插件组件和示例数据，重拍 README 所用截图并加入暂停状态。真实宿主的界面验证见[验证记录](verification.md)。

流程示意图由 [render_images.py](render_images.py) 单独生成。安装 Python 3 和 Pillow 后运行 `python docs/render_images.py`；默认使用 Windows 微软雅黑，其他系统可用 `FLOWGATE_DOC_FONT` 和 `FLOWGATE_DOC_FONT_BOLD` 指定字体。该脚本不会覆盖界面截图。

### 界面主题与布局

界面颜色来自 DSH 的 `--dsw-alias-*` 主题变量，跟随明暗主题。正文用 `label-primary` 等文字变量，背景用 `bg-base` / `bg-layer-1`，主按钮用 `brand-primary`，状态用 `state-*`。客户端测试会检查颜色字面量和未知变量名。

工作台根节点声明 `data-conversation-composer-overlay`，由自身容器滚动；底部使用 `--dsh-composer-height` 为输入框留白。修改布局时保留这一契约，避免切换标签后滚动位置异常或内容被遮挡。

左侧栏面板没有浮层输入框，由 `.fg-hub > .fg-main` 覆盖为常规内边距，不沿用会话页那段留白。该元素始终保持可滚动，窄屏展开历史列表后仍能到达分页按钮。

工作台采用紧凑间距，需求、规则与历史保持清晰分组；会话快捷台优先展示当前待办，流程标题与计时作为辅助信息。快捷答案维持全宽竖排，并完整展示选项取舍。固定规则弹窗按浏览器视口切换导航布局；验收表按自身容器宽度切换为带字段标签的纵向列表，因此窄侧栏与窄浏览器视口可以分别适配。

折叠区域使用专用 `.fg-disclosure` / `.fg-disclosure-body` 样式，保留原生 `details` / `summary` 的键盘与开合语义。普通入口采用小字与左侧箭头，不铺满边框或底色；展开内容以留白和左侧细竖线组织，内置名称与当前名称相同时省略重复标题，改过名称时保留原名称供对照。流程记录沿用区块标题，快捷菜单保留浮层边界与向上定位。按钮式展开入口通过 `aria-expanded` 同步箭头状态；全文保留 `aria-controls`。快捷台不在 `.fg-root` 内，相关样式需同时覆盖。减少动画偏好下关闭箭头过渡。

## 测试

在项目目录安装开发依赖后运行：

```bash
pnpm install --frozen-lockfile
npm run check             # 模块指纹核验 + 全量语法检查（lib/、docs/、scripts/、test/ 按目录展开）+ 布局脚本 25 项纯函数自检 + check 契约扫描 + 工具 schema 体检 + 分层校验 + 不变量索引 + 测试入口校验
npm test                  # 并发执行默认链路（默认按核数取 2–4 路，FLOWGATE_TEST_CONCURRENCY 可调，设 1 回退串行；全量五十余套（准确套数以 `scripts/run-tests.mjs` 的 `testSuites` 为准）；contract、checks、schema、identity、ledger、rollback、events、snapshot、guard、shellchain、text、publish 与 runner 按测试文件是否存在接入）
npm run test:provenance    # 取证范围、链接处理与夹具清理
npm run test:rollback      # 退回单：四字段校验、截断、累计账与坏快照修复（纯函数）
npm run test:snapshot      # 快照代数：只认当前代，低代与未来版本为什么都不读
npm run test:guard         # scope 守卫的纯函数面：三条通道（shell、run_code 的 Node IO、只读子代理）必须给出同一个答案
npm run test:shellchain    # 命令行语义矩阵：node --check 尾参、解释器隔离选项、清单覆盖
npm run test:acceptance    # 验收标准与证据判定
npm run test:text          # 字素计量、截断不切半个字符、上限单一来源
npm run test:identity      # 命令身份归一与清单覆盖判定（执行侧与验收体检同一口径）
npm run test:runtime       # 运行时验证
npm run test:host          # 状态机、scope 守卫、规则与门禁流转
npm run test:gatemode      # 门禁模式：自动通过、随时切换、阻塞原因
npm run test:subagents     # 新版 activation、最终守卫、取消与降级的测试替身
npm run test:integration   # 假宿主运行真实 apply()，检查工具、路由与挂起唤醒
npm run test:client        # React 渲染与按钮行为、布局契约、主题变量（门禁、弹窗与阶段提示）
npm run test:client-hub    # 左侧栏工作台面板、验收表、结项与追问卡
npm run test:client-dom    # 真 DOM 下的 <dialog>：showModal、原生 cancel、焦点、滚动锁（happy-dom）
npm run test:install:fixture # 使用临时 profile 检查安装契约
npm run test:layout        # 单独跑 25 项布局脚本自检（check 里也会跑一次）
npm run test:checks        # check 契约扫描：用例名后面必须真有断言
npm run test:schema        # 工具 schema 体检：按宿主接受的子集核对 18 个工具与 10 条路由（additionalProperties 只收布尔，见 G43）
npm run test:layers        # 分层校验：模块清单一致、无反向依赖、每人有修订戳、底层依赖不出白名单、依赖无环
npm run test:invariants    # 不变量索引：lib/ 与 test/ 里出现的 G 编号、docs/invariants.md 里登记的，双向对账
npm run test:busy          # 写操作静态检查：act 必须在 runAction / runBusy 内，setBusy(true) 只有一个出口，放弃与退回只能走两个入口，且入口调用必须挂在确认按钮上
npm run test:install       # 检查真实 profile 的安装就绪度
npm run test:runner        # 聚合器元测试（单跑与全量同一条入口）
node test/test-runner.test.mjs # 排障用：不经 run-tests 直跑，不注入隔离（这套自己不碰流程库）
```

`npm test` 会在单套失败后继续执行，并汇总 `PASS`、`FAIL`、`SKIP` 和 `NOT_RUN`。子进程无法启动或在退出 0 时缺少完成记录会报 `NOT_RUN`。任何 `FAIL` 或 `NOT_RUN` 都使总退出码为 1。只有通过或显式跳过时返回 0，跳过会附上原因，例如宿主测试找不到 Git。

**单跑与全量走同一条入口。** 每条 `test:<名字>` 都是 `node scripts/run-tests.mjs --only <名字>`：`--only` 只是把套件清单筛一下，隔离、判定、输出、退出码、并发全部与 `npm test` 共用同一份代码。这条规则是补出来的——在此之前 52 条 `test:*` 里 26 条直连套件（`node test/x.test.mjs`），而那些入口不注入 `DSH_FLOWGATE_HOME`；把 HOME 指到空目录逐个单跑 22 套，有十七套在真实 home 里建出了 `flowgate.sqlite`，也就是把流程行写进了用户日常那台工作台。库是整机一个，写进去不报错，只会在某天表现为「启动流程没有保存：attempt to write a readonly database」。现在隔离只有一份实现（`scripts/test-env.mjs` 的 `allocateSuiteHome` / `releaseSuiteHome` / `enterSuiteHome`），全量、单跑、并发三条路都从它拿目录，临时目录前缀统一成 `flowgate-suite-`。显式给了 `DSH_FLOWGATE_HOME` 的调用方，目录归调用方所有——不分配、不清理，排障要留材料。`--list` 列出套件名；`--only` 写错名字时退出码 2 并打印「未知套件：…」，不跑零套然后退出 0（那看起来和「通过了」一模一样）。这套约定由 `scripts/verify-test-entry.mjs` 守着，接在 `npm run check` 里：`test:*` 必须经 run-tests（豁免表只收不碰流程库的静态检查与必须裸跑的那一条）、`--only` 的名字必须是真实套件名、套件名与单跑入口双向对齐、`test/*.test.mjs` 里不许再有「没注入就自己造一个」的兜底块。

聚合器的元测试自己也在链路里（`runner` 套件，排在最后）：`scripts/run-tests.mjs` 的 `suites` 按 `test/test-runner.test.mjs` 是否存在决定接入，与 `publish` 同款判断——元测试第一个用例的临时夹具只复制 `scripts/` 与 `lib/`，那里仍是 `revisions` 加十套，所以这条接入不会自己套自己。`npm run test:runner` 与 `node test/test-runner.test.mjs` 跑的是同一套断言、对同一缺陷给同一个结论；元测试自己建输出通道接子进程 stdout（`runSuites` 的 `options.write`，缺省仍是 `process.stdout.write`），并给所有子进程清洗 `NODE_TEST_CONTEXT`，因此在 `node --test` 下不会把子进程输出混进 TAP 流。这条套件内部会把约十一个子套件再跑一遍，`npm test` 的总耗时因此明显上升；首次接入后请人工跑一次确认 `runner=PASS`，它超时时原因会写成 `ETIMEDOUT`。

默认并发跑，输出仍按清单顺序整块吐出：先跑完的套件不抢跑，等它前面的几套都写完再一起打印，元测试对「`=== 标题 ===`」与子进程输出的逐行交替比对因此不受影响——并发只改变「什么时候拿到结果」，不改变结果与顺序。并发度默认按 CPU 核数取 2–4 路，`FLOWGATE_TEST_CONCURRENCY` 可显式指定，设 `1` 就回到原来的串行行为（排障时想看「现在卡在哪一套」用它）。判定逻辑抽在 `judge(suite, child)` 一处，串行与并发两条路径共用，不会出现「并发下判定变松」。`subagents`（65 s）与 `client`（约 40 s）曾是两处瓶颈：前者按主题拆成 `subagents` / `subagents-guard` / `subagents-test`（约 37 / 25 / 22 s），后者把共享环境抽进 `test/helpers/client-host.mjs` 后拆成 `client` / `client-hub`（约 22 / 33 s），关键路径于是从「最慢那一套」降成「三份里最慢的那一份」。拆分后全量五十套在同一台机器上四路并发 55.6 s，`FLOWGATE_TEST_CONCURRENCY=8` 再降到 37.6 s；`FLOWGATE_TEST_CONCURRENCY=1` 仍回退串行、结论一致。默认仍是 2–4 路：机器核数少时八路会互相争抢，收益要自己按机器量。

受限沙箱里子进程的捕获走 [scripts/capture-child.mjs](../scripts/capture-child.mjs)：沙箱拒绝的是「用管道 stdio 派生进程」（`spawn EPERM`），不是派生本身，所以捕获先把子进程输出指向临时文件描述符、读回、再删，临时文件打不开才回落管道。`test/subagents.test.mjs` 是顶层 `await test(...)` 顺序执行的，配上 `--experimental-test-isolation=none` 在 Node 26 下会挂死，因此这一套直跑而不是经 `scripts/node-test.mjs`。

**`<dialog>` 那条路只有 `test/client-dom.test.mjs` 在看。** 其余组件测试跑在 `react-test-renderer` 上、`document` 是手写替身：`showModal()` 之后 `open` 是测试自己赋的 `true`，`focus()` 只记「谁被调了」，`body.style` 是个空对象。所以弹窗「真的开在顶层」「Esc 走 `<dialog>` 的取消语义」「滚动锁真的生效」这三件事，在替身上写错了也不会红。改 `lib/client.js` 的 `Modal` 之前先跑这一套。

它用的是 `happy-dom` 而不是 `jsdom`：jsdom 至今只给了 `HTMLDialogElement` 空壳（`showModal` / `show` / `close` 全是 `undefined`，[jsdom PR #3890](https://github.com/jsdom/jsdom/pull/3890) 未合），照 `docs/test-gaps.md` 原来那条「用 jsdom」的建议做会卡在第一步。**但 `happy-dom` 不是浏览器**：没有 `::backdrop`、没有 `:modal` 伪类、没有浏览器级焦点陷阱、也没有真的滚动锁定。这一套证明的是「代码调的是真 API、元素是真的、状态翻转是对的」，不能证明「浏览器的模态行为」——那仍然只有实机点一次才算数。也正因为需要真 `document`，它必须单开一份：`test/helpers/client-host.mjs` 在模块顶层就把 `globalThis.document` 换成了替身，两者不能共存于同一个进程。

默认安装套件使用临时 profile。真实安装检查 `test:install` 默认读取 `~/.dsh/profiles/desktop`，可通过 `FLOWGATE_PROFILE_DIR` 指定绝对路径。布局自检无需打开 DSH，真实页面的布局取证请按上面的 CDP 步骤执行。子代理测试使用测试替身，入口、门禁按钮和回退可在真实 DSH 中进一步确认。

## 排障

| 现象 | 先检查什么 |
| :--- | :--- |
| 没有「流程工作台」标签 | 当前 profile 是否安装；是否完全重启 DSH；运行 `test:install` |
| 标签出现但加载失败 | 在开发者工具查看 `/api/flowgate/state`：401 检查桌面端鉴权；404 通常是注入回调抛错把已注册的路由一起回滚了，先跑 `npm run test:schema`（宿主不认的 schema 就是这个症状，且宿主 stderr 一行不打） |
| 门禁按钮不可用 | 是否已提交当前阶段产物，并请求对应门禁 |
| 点击后等待工具仍未返回 | 是否操作了工具正在等待的那类门禁；问题卡片和阶段门禁不是同一个入口 |
| 开发摘要为空 | 区分没有变更和采集失败；检查摘要中的 `error`，以及工作目录是否为 Git 仓库 |
| 门禁全部通过但 S4 每条 AC 都「证据引用对不上」 | 看 `flowgate_status` 回显的流程根是否等于当前工作目录；换过目录的会话会沿用旧的会话绑定目录，scope 与证据落在另一个仓库（G54） |
| 修改源码后仍是旧行为 | 宿主端重启；客户端检查构建监听器及实际加载产物 |

变更摘要在 Agent 请求 S2 门禁时采集，早于用户点击「完成开发」。优先用宿主 shell 服务，缺失时用 Node 子进程；采集来源记在 `via`，失败原因记在 `error`。文件列表来自整个工作区的 `git status`，行数来自 `git diff --numstat`，不含暂存区和未跟踪文件的增删行数，因此只作检查线索。
