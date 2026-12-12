# 不变量索引

这份表是 G 编号的唯一出处。代码注释、测试用例名、提交说明里出现的 `（G34）`、`G38：…`，
指的都是这里的一行。

## 为什么要有索引

编号散在注释里时，它只能回答「写这句话的人在指什么」。等到有人问「这条不变量由谁守」，
就只能全文搜索，然后自己判断哪几条命中的是同一件事。更糟的是反过来：
删掉一段代码之后，引用它的注释、用例、文档都不会报错，编号就变成了没有所指的符号。

所以这里做两件事：

1. 每个编号一行，写清**不变量本身**、**落点模块**、**守它的检查**；
2. `scripts/verify-invariants.mjs` 双向核对——`lib/` 与 `test/` 里出现的编号必须在表里，
   表里的编号也必须在代码里还出现。两边只要有一边缺，`npm run check` 就红。
3. `npm run test:invariants` 和 `npm run check` 都会从冻结流程生成实际的 scope 投影和服务视图，并逐项核对文件与命令。顺序可以变化，每项的出现次数必须一致。

编号是历史锚点，不是编号体系。**退役的编号不删行**，把状态写进「不变量」那一格的开头
（如「（已退役）」），并从代码里删掉引用——脚本看到代码里没有它，就不会再报 `[unused]`。
保留一行的理由：`docs/verification.md` 按编号记录每次修复的来龙去脉，删了行就断了链。

## 怎么用

- **写注释之前**：先来这里读一遍编号对应的那句话。措辞与这里不一致时，先改这里——同一件事
  在代码里写一种说法、在索引里写另一种，等于又造了一份会漂移的清单。
- **加一条新不变量**：先在表里加一行（编号接着往下排，跳号没关系），再在代码或测试里引用它。
  顺序反了会被 `[unlisted]` 拦下。
- **落点写模块名，不写函数名**：函数会被搬（这个仓库刚搬过一轮），模块名由
  `scripts/verify-layers.mjs` 守着改名。写函数名的话，表会在下一次搬迁后静默失效。
- **守它的检查写文件路径**：脚本会核对文件是否还在，删掉检查文件时会红。

| 编号 | 不变量 | 落点（lib 模块） | 守它的检查 |
| --- | --- | --- | --- |
| G01 | status 里「没参与」与「参与了但读不懂」必须分开（absent ≠ unverified）；非法上报要留痕，不能删掉了事 | runtime.js | test/runtime.test.mjs |
| G04 | 同一会话只允许一个挂起门禁；唤醒必须显式声明叫醒哪一种等待器——认错人比叫不醒更糟 | gate-hub.js、decisions.js | test/gatemode.test.mjs |
| G07 | 流程身份来自会话，不能从目录反推：同一目录下的两个会话各拿各的身份，谁也不能接管对方的阶段、门禁与清单。以前这条后面还跟着一句「同一目录下可以同时存在多条互不相干的流程」——那句话是身份层面的正确推论，落到「同时能开几条」就成了错的：同一片目录同一时刻只许一条活流程（G69）。身份按会话、条数按目录，两件事分开守 | index.js | test/host.test.mjs |
| G08 | 追问答案必须自带题号；缺题号、题号对不上、下标越界、选项与自定义并存，四种都拒 | index.js | test/host.test.mjs |
| G09 | 按目录列流程返回数组，只有两个用途：界面提示（谁在这片目录里、跑到哪一步、和我的目录什么关系）与启动前那道闸（G69）。一旦「挑一条」当当前流程，就是 G07 的误伤——B 会话会对着 A 的流程发门禁请求。名单里每条带 relation（same / ancestor / descendant），因为「子目录里有一条」和「我自己目录里有一条」下一步该做什么完全不同 | index.js | test/host.test.mjs |
| G10 | 状态同步三条硬规矩：旧快照不覆盖新状态（按宿主修订号判新旧，不按回包到达顺序）、旧视图不连坐本机事实（连接状态与失败提示照常更新）、超时与退避有定值 | client.js、index.js | test/client-hub.test.mjs |
| G11 | 事件名清单不手工抄，由 lib/events.js 的表生成文档——手工维护的清单一定会漂移 | events.js | scripts/verify-events.mjs、scripts/gen-events-doc.mjs |
| G13 | 断言必须写进 check 回调：写在回调外时失败不带用例名，用例计数照旧算通过 | — | scripts/verify-checks.mjs |
| G15 | 破坏性操作失败要说出原因，且不收起确认态——收起确认态等于告诉用户「办好了」 | client.js | test/client-hub.test.mjs |
| G16 | 忙碌标记只有一个出口 runBusy，任何一条失败路径都不该把按钮永久锁死 | client.js | scripts/verify-busy.mjs、test/client-hub.test.mjs |
| G17 | 会话缓存两道闸：离开后 60 秒冷藏、最多 12 个；还有请求在飞时不回收 | client.js | test/client-hub.test.mjs |
| G18 | 版本与上报字段不能把「没参与」与「读不懂」压成同一个值——压成同值就再也分不出页面没开还是上报了垃圾 | runtime.js | test/runtime.test.mjs |
| G19 | 数据超限时整份拒绝或如实记账，不能截断后当成完整数据参与判定 | limits.js、store.js、snapshot.js | test/text.test.mjs、test/host.test.mjs |
| G20 | 缺口判据是「这一轮没通过的 AC 集合」，不是「AC + 状态」拼出来的签名 | acceptance.js、decisions.js | test/acceptance.test.mjs |
| G21 | scope 作业状态整块可信或整块作废，不逐字段抢救——抢救出来的半套状态正是病根 | scope.js、flow.js | test/host.test.mjs |
| G23 | 指纹只盖用户批准过的条款：冻结时刻与「何时接受缺口」属元数据，不进 scope.data | acceptance.js、routes.js | test/host.test.mjs |
| G25 | 清单条目先归一再比对，同一条命令只有一种口径，否则「写得进去但永远跑不了」 | scope.js、decisions.js、shellchain.js | test/host.test.mjs |
| G26 | 崩溃残留草稿与审计流水断行这两件「不报错但事后查不到」的事，必须念出来 | store.js、index.js | test/host.test.mjs |
| G28 | 退回单必须显式声明 trigger，不从阶段差反推——反推出来的 user 同时表示「主动退回」与「原因不明」 | rollback.js、decisions.js、routes.js、client.js | test/rollback.test.mjs、test/client.test.mjs |
| G29 | 卡住判定只有一套实现（observeStall），评审侧与测试侧共用；改道后的重置规则也只有一条 | ledger.js、acceptance.js、flow.js | test/ledger.test.mjs、test/acceptance.test.mjs |
| G30 | 事件名必须先登记在 lib/events.js，写侧与读侧都从表里取 | events.js | scripts/verify-events.mjs、test/events.test.mjs |
| G34 | 三条通道（主 Agent shell、run_code 里的 Node IO、只读子代理）必须给出同一份 scope 判定 | guard.js、shellchain.js、scope.js | test/guard.test.mjs、test/shellchain.test.mjs |
| G35 | 「交件」与「等签收」是两种失败语义，不能承诺一条永远不会来的唤醒消息 | decisions.js | test/gatemode.test.mjs、test/host.test.mjs |
| G38 | status 在任何分支（包括没有流程时）都要念出运行版本——接手任务第一件事就是确认验的是哪一版 | runtime.js、index.js | test/runtime.test.mjs、test/host.test.mjs |
| G40 | 等待器随进程消失后要如实说明，并区分「等满超时」「被中断」「没有等待器」三种来路 | stages.js、gate-hub.js、flow.js、client.js | test/gatemode.test.mjs、test/client.test.mjs |
| G41 | 补录的验收命令必须用 AC 指认。纯前置命令随清单审批，S4 拒收以其提供的验收证据 | decisions.js、acceptance.js、guard.js、client.js | test/host.test.mjs、test/acceptance.test.mjs |
| G42 | 增量枚举只报 hunk 触及的函数，且单轮有硬上限，不整仓重采样 | subagents.js | test/subagents.test.mjs |
| G44 | 「这条命令被授权执行」与「这条命令能证明这条 AC」是两件事：验收证据与探测命令都必须由该 AC 的 verification.commands 声明，只读白名单不算授权 | acceptance.js、shellchain.js | test/acceptance.test.mjs、test/command-identity.test.mjs |
| G45 | 同一轮评审里「该读哪些文件」只产生一次：提示列出的必读集合必须恒等于校验要求的集合；轮转审计文件的最低条件（读到过即可）也必须与提示一致 | subagents.js、index.js | test/review-plan.test.mjs |
| G46 | 引文与源码行的比较只忽略行首行尾空白，行内字符必须逐字一致且只写一行——把排版当内容会让整条评审角度作废、门禁点不动（N13） | findings.js、index.js、subagents.js | test/quote-match.test.mjs、test/host.test.mjs |
| G47 | 「这份产物能不能签收」只判一次：交件侧拒开闸的理由必须与签收侧硬拒的理由同源（同一份 artifactDefects），交件时不判的只能是外部条件（评审后代码已变）与需要用户拍板的验收缺口 | flow.js、decisions.js、index.js | test/host.test.mjs、test/gatemode.test.mjs、test/subagents.test.mjs |
| G48 | 门禁点不动时必须留下原因并叫醒 Agent；被拦下的产物要有一个「只补证据、不清空已有结果」的重提出口 | decisions.js、routes.js、client.js | test/n11-revision.test.mjs、test/integration.test.mjs |
| G43 | 工具 schema 只能落在宿主接受的子集内：`additionalProperties` 只收布尔，写了对象形式会让注册抛错、把同一次注入里已注册的路由一起回滚 | index.js | scripts/verify-tool-schema.mjs、test/contract-baseline.test.mjs |
| G49 | 「带风险继续」能不能点只判一次（`riskOverrideOf` 复用 `gateValidation`，不另写一套规则）；带风险继续和跳过 S3 均保存决定方式和当时越过的评审事实，阶段快照、门禁回执与历史审计一并入库。当前投影随评审依据失效，历史审计保留原决定。S4 回执和结项证据同时表达验收结果与评审越过。「被拦下的产物」与「还开着的门禁」互斥 | decisions.js、flow.js、client.js | test/n12-accept-risk.test.mjs、test/integration.test.mjs |
| G50 | 账本对账里「hunk 判 fixed」与「本轮又重报」同时发生时以重报为准：算 `persisting`、`rounds` 累加、`firstSeenRound` 不被覆盖——否则「持续第 N 轮」永远从 1 开始，历史首次轮次永久丢失（N07） | ledger.js | test/ledger.test.mjs |
| G52 | 「是不是流程根之外」只认路径段，不认字符前缀：第一段等于 `..` 才是越界，`..notes.txt`、`..缓存/说明.txt` 都是项目内的合法条目。按 `startsWith('..')` 判会把它们静默剔除，scope 收不进这个文件、写操作永远被拒，而拒绝理由还写着「不在冻结 scope 内」——与 scope 里明明声明了它自相矛盾（N09） | scope.js、guard.js | test/guard.test.mjs |
| G51 | 「刚写了一份快照」的通知必须以写盘真的成功为前提：写失败（含超限不写）时不许通知观察者，否则列表缓存会用上一份快照的签名认领没落盘的内容，此后签名不变、永远跳过读盘——内存覆盖与磁盘摘要是两件事，前者只在当前服务持有该流程时生效（N08） | write.js、store.js、hub.js | test/n08-persist-cache.test.mjs |
| G53 | 冻结 scope 后，`scopeViewOf` 和 `service.view` 给出的文件与命令都与 `scope.data.in_scope` 双向一致，忽略顺序并保留重复个数 | scope.js、index.js | scripts/verify-invariants.mjs、test/verify-invariants.test.mjs |
| G57 | 自动模式遇到阻塞项必须当场返回，不能挂到超时：这一关需要人判断时，`awaitGate` 写 `gateBlockers` 后立即把阻塞项交回调用方（`decision: halt` + `waitReason: auto-blocked` + `blockers`）。无声挂起的那段时间里 Agent 做不了下一阶段的事，也不知道该修什么，用户回来只看到「等待中」，最后两边都以为是对方卡住了 | decisions.js、index.js | test/gatemode.test.mjs |
| G59 | 「接受缺口结项」要有服务端签发的凭据：视图渲染缺口确认区时签发一次性票据，绑定当前门禁号、当前测试报告号与当前缺口集合，`/action` 原样带回、服务端校验通过才记为 `workbench`。缺口理由也不再只判非空——留空表示采用系统判定（那条判定来自执行事实），一旦改写就必须说清缺的是环境、数据、时间还是已知限制。理由与签署来源分开落盘，回执按来源分句：没有凭据就不说「用户已明确接受」 | flow.js、decisions.js、index.js | test/integration.test.mjs |
| G58 | Agent 对被拒命令的表态不越权：`flowgate_commands` 的 `supplement` 只把命令补进清单并解冻 scope（退回 S1，仍需用户批准，批准前仍然不能用），`decline` 只把命令记成「不补」（之后仍然被拒，验收状态由证据决定，S4 拒收清单外命令提供的通过证据）。两条都写审计事件且 `by` 记 `agent`，与用户点按钮分得开——Agent 能表态，但不能自己批准 | decisions.js、index.js | test/host.test.mjs |
| G55 | 评审角度的「未覆盖」只能来自显式声明（提交方填 `coverage: uncovered`，或子代理产出缺字段），不能由「提交的发现都没核实」推出：发现不可信与角度没评审是两件事，混成一件会让「报了一条能对上的 MINOR」被判成整份报告没做完 | findings.js、flow.js | test/host.test.mjs |
| G54 | 流程根目录必须等于 Agent 实际工作目录：会话头里的 `cwd` 是会话创建时的绑定值，Agent 换过目录之后它只是历史。流程若继续跟着它走，scope 与证据会落到另一个仓库，而 S4 是拿实际目录里的文件去核对——门禁说通过、账本说全未覆盖。目录不一致时 `flowgate_start` 拒绝启动并念出两个路径各是什么，`flowgate_status` 回显流程根并在漂移时指出后果 | session.js、index.js | test/host.test.mjs |
| G67 | 未登记工具始终默认拒绝，并向用户显示该拒绝。不从工具名或参数推断能力。只读豁免只适用于插件明确登记的入口和参数，经本流程用户确认才生效。Agent 只能申请。快照恢复撤销未登记的历史授权。申请、决定和每次豁免放行均留审计。检查 `test/guard.test.mjs`、`test/host.test.mjs`、`test/client.test.mjs`。 |
| G66 | 解析转发语句失败时必须说清「为什么、在哪、怎么改」，不能只回一句允许形状。`parseToolForwarding` 以前十来处失败路径全部 `return null`，守卫拿到布尔值只能对调用方说「不行」，被拒的 Agent 只能换一种写法再试——实测里最耗时的一项。现在解析器每条失败路径都抛带诊断码与偏移量的失败，由 `explainToolForwarding` 交给守卫渲染成「原因 + 第几行第几列 + 那一行原文 + 插入符 + 这一类怎么写才合法」，兜底分支始终带 JSON 解析器的原话而不猜测；源码里另有一行本身能通过解析时，附一句「第 N 行已经合法」——这句只在候选复验通过时才说。FG-09 的静态语法包含分号分隔的转发、接结果的 `const`、返回绑定或绑定数组，以及双引号键、不带转义的单引号键、ASCII 裸标识符键和尾逗号。变量参数和带转义的单引号键均拒绝。顺序和并行组合都只允许已登记的只读查询。OPS 可以正常返回失败对象，因此整个组合在执行前核对，任一变更即拒绝整段。主代理的单条变更仍由原工具门禁判定 | tool-forwarding.js、guard.js | test/guard.test.mjs |
| G65 | 同一个目录的两种写法不是越界：链接、junction、Windows 8.3 短名与盘符大小写都能指向同一位置，`executionDirectory` 以前把「请求写法 ≠ 实际位置」直接当错误拒绝，别名目录里的命令于是永远跑不了，而它就在流程根之内。现在越界只按「实际落在哪」判（`isOutsideFlowRoot` 用 realpath 后的那一侧），写法差异降级为可核对的痕迹：审计同时记 `dir` 与 `requestedDir` 并附说明，拒绝回执念出两种写法；命令清单的目录后缀两种写法都算命中——realpath 已证明是同一目录，`[packages]` 不覆盖 `packages/web` 的边界照旧 | scope.js、guard.js | test/guard.test.mjs |
| G64 | 探测不到 Agent 的工作目录时，流程根只是会话绑定值，不能装成核验过：G54 靠「会话绑定目录 = 实际目录」保证流程根没跑偏，可这一步要问宿主，问不到时只能当「不知道」。不知道不是一致——启动照常放行（宿主抖一下不该卡住整条流程），但启动回执、`flowgate_status` 与结项证据都要写明这次未核验，否则事后复盘会以为这条流程的根被核对过。只有明确记过 true 才算未核验，旧快照不因缺字段被一并标上 | session.js、flow.js、index.js、evidence.js | test/host.test.mjs |
| G63 | 判 pass 的评审角度必须在本轮 S3 里留下读取痕迹：报告是 Agent 自己写的，「真读了三遍确实没问题」与「一条都没读直接报没问题」在账本上曾经是同一行。痕迹只取守卫放行的调用（read / ops_read_files，以及 cat、head、tail、wc 的位置参数），被拒的调用不算。原单次与原单次 `Promise.all` 沿用现有口径。顺序组合的外层不预记读取，读取痕迹取自实际触发的读取入口，S3 实机覆盖待复测。一个必读文件都没读到时交件即退回并给出两条出路（补读，或按 coverage=uncovered 如实声明），读到一部分只提示不阻塞；有已核实发现的角度不判——file:line 与标识符原文已经过宿主核对，那是更强的外部事实。痕迹随阶段切换与退回清空，不跨轮免检 | index.js、subagents.js、guard.js、flow.js、decisions.js | test/host.test.mjs |
| G60 | 「这条命令能跑吗」按它真正执行的目录与脚本体核对：带 `[dir]` 后缀的条目读 `dir/package.json` 的 scripts（只读根会把 monorepo 里一条正确的命令判错），脚本名对上还要看脚本体第一段命令点名的路径在不在（只看键名会把「文件已删」的命令判成能跑）。只解析首段、只认登记过的解释器，不追 `&&` 链、不展开环境变量——边界比覆盖重要，多猜一层就多一类把正确命令判错的误报 | acceptance.js、profile.js | test/acceptance.test.mjs |
| G62 | 验证步骤里点名文件只按「含变更动词的分句」判缺口，只读核对不算：以前把 when / then 一起拼进来、见到路径就算要改，于是「运行 npm test 并检查 test/slugify.test.js」被判成要改测试文件，而 S1 的缺口会直接退回提交——Agent 面前只剩「把测试文件塞进 files_expected_to_change」一条路，为了过体检而扩大写权限，和 scope 的用意正好相反。只看 procedure、按标点切分句、只收含变更动词的分句（「不改动」这类否定说法不算），缺口文案念出触发它的原句并给出两条出路 | acceptance.js | test/acceptance.test.mjs |
| G61 | 越界目标的拒绝文案必须念出「你请求的目标」与「流程根目录」两条绝对坐标，scope 条目有同名时点破它相对流程根落在别处：越界目标经 `normalizeTarget` 会以绝对路径出现（P0-4，越界不能伪装成项目内相对路径），scope 条目却是相对流程根的，于是同一个文件在两句话里写成两种样子，看着像两个文件。Agent 于是只换个写法再试一遍，而真因往往在流程根不是它以为的仓库（G54）。判定结果不变，只补坐标 | guard.js | test/guard.test.mjs |
| G56 | 拒绝执行目录时文案必须同时念出流程根与请求目录两个绝对路径：只给相对路径（`../other`）时，Agent 判断不出是自己写错了 workdir，还是流程根本身不是它以为的仓库——与流程根漂移叠加时它想显式指定正确目录自救，却只读到一句「不在流程根之内」，只能删掉 workdir 在错的根里跑。显式传流程根自己的绝对路径（含尾随分隔符、`./` 写法）必须放行 | scope.js、guard.js | test/guard.test.mjs |
| G68 | 段内逃逸被拒时，文案须针对被拒命令给出可用的替代方式。`--output` 与解释器内联（`-e` / `-c` / `-Command`）按命令形状判定，在任何阶段及授权下都拒绝，永远不能录入或补录 `scope.commands`。内联拒绝文案指向静态核对或仓库脚本。可读源码核对返回值，或用白名单中的 `node --check` 做纯语法检查，两者均不能充当运行证据（G44）。需要运行验证时，优先使用已有、经审查的仓库测试脚本。确需新增或修改脚本时，在 S1 的文件清单和命令清单分别声明脚本路径和运行命令，经批准后在 S2 用文件工具编辑，再在 S2 / S4 运行获批命令。`--output` 用于留下文件内容，对应出路是按冻结 scope 逐目标核对的文件工具。主通道、只读子代理通道、命令补录与录入期体检共用这一份说法 | shellchain.js、guard.js、scope.js | test/shellchain.test.mjs、test/guard.test.mjs |
| G69 | 同一片目录（同一个目录，或一者在另一者的子树里）同一时刻只允许一条进行中的流程：这不是「目录成了身份」，恰恰相反——限制的是**同时动手的条数**，不是谁能动手。两条流程各有一份清单同时改同一片文件，「这次批准了什么」就不再有任何唯一答案，验收时谁也说不清算谁的范围。判定用 `directoriesOverlap`（双向前缀，`/repo` 与 `/repo2` 是邻居不是包含）而不是字符串相等；被拒的一方拿到结构化 `blockedBy`（哪一条、哪个阶段、哪个目录）与 `relation`，并落一条工作区级 `flow.start_blocked` 审计——没有流程可挂的时刻，也要能事后回答「为什么这次没启动起来」。**这道闸必须在动手之前就说清楚**：`workspaceHint` 把它作为 `blockedBy` 交给界面，界面据此不渲染启动入口——被拒之后才解释等于让用户撞墙；而 `blockedBy` 只决定启动闸，不许参与阶段渲染（G07）。内存中的实际活流程始终参与互斥。落盘活跃行只有在快照代数可确认为正整数旧代时才退出互斥，未来代及不可辨认的活跃行仍阻挡启动（G77） | scope.js、index.js、store.js、client.js | test/host.test.mjs、test/integration.test.mjs、test/client.test.mjs |
| G70 | 验收标准的「触发条件 / 预期结果」必须在 S1 就被当作硬缺口拦下，不能只靠 S4 账本事后标未覆盖：判定要读原始字段、在 `normalizeCriteria` 用 when/then 拼 procedure 兜底之前，否则缺字段的条目会被洗成「有步骤」，连 ac-without-procedure 都不报。同一个判定（`criterionGaps`）要供四处消费——S1 交件、自动确认复核、冻结前重算、S4 账本，任何一处另写一套都会让「批准的东西」与「能验的东西」对不上。补录命令后的重算不阻断，但 blockers 必须一并写回并拦在冻结之前 | acceptance.js、decisions.js、index.js、client.js | test/acceptance.test.mjs |
| G71 | 交件报告的字段形状（枚举、类型、结构）要在交件期整份拒绝，不能靠归档层降级成「未覆盖」：枚举写错（`status` 当成 `result`、`Pass` / `passed` / `ok`）、类型写错（`findings` 写成对象、`line` 写成字符串）、结构不全（`excluded` 缺探测记录、`citations` 行号为 0）这几种，格式错提交方自己就能改；放行落盘只会在账本里留下一条假的「未覆盖」，逼用户为一个不存在的缺口做带缺口验收，或者把真实失败记成没测。归一与判定共用一份口径（`normalizeEnum` 做大小写与空白收口），落盘一律白名单构造、不裸展开提交对象——多余字段以前会原样进快照，而快照有体积上限 | text.js、findings.js、acceptance.js、subagents.js、decisions.js、flow.js | test/acceptance.test.mjs |
| G72 | 快照只认当前代（低代与未来版本都拒载并说明原因），结项证据只验当前格式，事件登记表只放现役事件。FG-12 将快照代数从 2 升到 3，证据格式从 6 升到 7。FG-14 将快照代数升到 4，证据格式仍为 7。旧数据按读取准入拒绝，无迁移，确认清理按 G77 判定 | snapshot.js、events.js、evidence.js、guard.js、flow.js | test/snapshot.test.mjs、test/events.test.mjs |
| G73 | 测试的单跑、全量、并发三条路必须共用同一个入口与同一份隔离实现：每条 `test:<名字>` 都是 `run-tests.mjs --only <名字>`，隔离目录只从 `test-env.mjs` 分配（`DSH_FLOWGATE_HOME` 是唯一覆盖点，调用方显式给了就归调用方所有、不分配也不清理），`test/*.test.mjs` 里不许再有「没注入就自己造一个」的兜底。理由是库整机一个：绕过入口的单跑会把流程行写进用户真实 home，写进去不报错，只在某天表现为「启动流程没有保存」；十七个套件这样写过。名字拼错必须退出 2 而不是跑零套退出 0（那看起来和通过一模一样），套件名与单跑入口双向对齐，由 `verify-test-entry.mjs` 接在 `npm run check` 里守 | — | test/test-runner.test.mjs |
| G74 | 快照字段的形状判定只能有一份出处（`stages.js` 的形状表），其他文件判枚举必须 import、不许再抄字面量数组；`repairFlow` 对每类字段按固定方向归一——大小写写错就地规范、真值类往严落、档位与结束方式认不出整份拒载（不能替用户猜）、阶段认不出时产物整块作废；拒载的快照必须进载入问题列表而不是悄悄消失，修复留痕进审计流水（`snapshot.repaired`）；「流程是否已结束」只认 `isClosed`（严格 true），不再各写各的判法 | stages.js、flow.js、progress.js、decisions.js、sqlite-store.js、index.js、client.js | test/snapshot.test.mjs |
| G75 | 评审发现挂在哪条验收标准上，判定只有一份口径：`decisions.js` 的 `acceptanceIds` / `classifyFinding` 与验收证据同走 `normalizeAc`（合法 + 大写化），编号大小写漂移不改变归属，「对不上标准就降级成建议」只留给真没挂上的；没有调用点又带着错误分支的死代码（如 `canEnter`）直接删除，不从 git 历史捞回 | decisions.js、flow.js、acceptance.js | test/rev06-ac-ownership.test.mjs |
| G76 | S1 文件清单、文件补录和 S2 写入共用真实位置校验。S1 和补录只接受真实相对路径，根内目录别名在 S2 解析到同一实际文件时才命中精确授权。叶子符号链接、越界、不可核验或位于插件数据目录的目标均拒绝 | scope.js、guard.js、snapshot.js | test/guard.test.mjs、test/scope-append.test.mjs、test/snapshot.test.mjs |
| G77 | 快照的恢复、启动互斥和清理各自判定准入。清理在同目录预览并确认后，仅处理当前代终态和明确旧代记录。未来代及不可辨认的记录在任何生命周期都保留，同 ID 的内存活流程始终受保护。确认时重新核对候选和快照身份 | index.js、snapshot.js、store.js、sqlite-store.js | test/snapshot.test.mjs、test/integration.test.mjs |
| G78 | S1 命令体检与命令补录共用执行侧的切分器，逐段校验命令授权。任一段超宽即硬拒。输出收尾和合法目录后缀不影响判定，有界通配仍可用。已冻结旧范围在状态回执中标注，实际运行授权另按 G80 判定 | scope.js、shellchain.js、index.js | test/command-identity.test.mjs、test/host.test.mjs |
| G79 | `status.health.loadProblems.items` 允许附加诊断字段。`file`、`reason`、`message` 必须存在且为字符串，已声明的字段仍按类型校验，其他 schema 层级仍按各自规则校验 | index.js、snapshot.js、sqlite-store.js | test/host.test.mjs、test/fg-e08-receipt-schema.test.mjs、scripts/verify-tool-schema.mjs、scripts/verify-install-drift.mjs |
| G80 | 脚本通配只覆盖单个符合保守规则的字面脚本名，允许在 `--` 后传递脚本参数，带包管理器选项的调用不能命中脚本通配。其他超宽通配在运行期失效，包括已冻结的旧条目 | shellchain.js、guard.js、scope.js | test/command-identity.test.mjs、test/guard.test.mjs |
| G81 | `unit` / `integration` 验收填 `pass` 时，除 G44 的命令声明要求外，必须在最近 500 条事件内匹配同命令、同执行目录的最近一次真实执行。该次执行退出码须为 0，且不能有失败断言。无匹配记录、最近一次失败或退出码为 0 但有失败断言时不能通过，即使窗口内有较早的成功记录。静默成功可作证。缺记录时可重跑。`manual` / `visual` / `excluded` 仍按各自规则核验 | acceptance.js | test/acceptance.test.mjs |
| G82 | S3 评审通过须有包含至少一个本轮已启用角度的报告。部分角度仍可交件，已提交角度按现有证据与覆盖规则核验。用户明确跳过评审时，按 G49 保留跳过决定和审计记录 | flow.js | test/n11-revision.test.mjs |
| G83 | S1 对每项 `verification.files` 声明使用 `sameScopeTarget` 与 `files_expected_to_change` 双向匹配。越界声明以 `ac-file-outside-scope` 列入 `scopeRisks`，告知涉及的验收标准和路径。手动和自动模式均退回有风险的交件，修正后方可推进。省略或留空 `verification.files` 不产生该风险 | acceptance.js、flow.js、index.js | test/acceptance.test.mjs |
| G84 | <a id="g84"></a>待补命令在手动与自动模式都保持拒绝并列为待决，单有待补命令不阻塞门禁。待补文件只在 S2 阻塞门禁。状态首屏优先显示实际阻塞及其可用的下一步。`flowgate_status` 通过 `declinedCommands` 列出明确不补的命令，并提示潜在关联的验收项。关联仅供核对，实际证据覆盖按 G44、G81 和验收账本判定。参见 [FG-22](<../reports/flowgate-实机复测施工单-2026-12-11.html#FG-22>) | index.js、flow.js | test/status-wait.test.mjs、test/fg-e08-receipt-schema.test.mjs |
| G85 | <a id="g85"></a>S4 的 `manual` 验收由用户在结项区逐项确认。每项确认绑定当前测试报告和代码快照，任一依据变化后须重新确认。即使报告中的人工证据核对通过，未签认的项目也不得计为通过，自动模式同样不得据此认定全部通过。跳过测试独立记录。`unit` / `integration` 的命令执行证据和 `visual` 的实测证据规则沿用原口径。参见 [FG-23](<../reports/flowgate-实机复测施工单-2026-12-11.html#FG-23>) | acceptance.js、flow.js、decisions.js、client.js | test/acceptance.test.mjs、test/gatemode.test.mjs、test/client.test.mjs |
