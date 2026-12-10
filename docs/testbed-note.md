# 实机测试记录：四阶段流程演练（f_5d01fd73-bcc）

本文档是 flowgate 一次真实流程的自测记录，边走边写。

## S1 需求分析

- flowgate_start 正常启动，回执带系统读出的候选命令表（出处标注到 package.json）。
- 第一次提交被 needs-revision 拦下：验收标准挂在顶层字段不识别，必须放在 scope.acceptance_criteria；拦截信息逐条可读、可修，本次交件未保存（不留半份产物）。
- 第二次被拦：integration 验收但文件清单里没有测试文件（验收方案缺口 scopeRisks 提前警告）。
- 第三次通过：scope 冻结（1 文件 / 3 命令 / 4 AC），自动放行（gateMode=auto），并提示命令出处格式与「命令无 AC 依赖」两条非阻塞警告。

## S2 开发

### 范围可证实测

- 范围内写 docs/testbed-note.md：成功。
- 越界写 docs/rogue-file.md：真实拒绝，文案点名「待补文件」与补录/回 S1 两条路径，并自动记入 pendingFiles（带 selectionKey、stage、round、context、reason）。
- 越界变更性命令 npm run test:ledger：拒绝，说明「S2 可执行只读命令和已批准的 scope.commands」，并记入待补清单。
- 只读命令 git status --short：被放行——与「S2 可执行只读命令」口径一致，是白名单设计而非漏拦。
- flowgate_files 参数形状：files 必须是 selectionKey 字符串数组（lib/index.js:4833-4838），传对象数组报「请逐项选择待补文件」，错误文案未说明期望形状（可改进点）。
- decline 生效：docs/rogue-file.md 记录不补，路径仍不可写，队列清空。

### S1 校验器行为补充

- acceptance_criteria 必须放在 scope 内且用 when/then/verification 形状；顶层提交被拦三次（BL-1..BL-3 全部留痕，flowgate_status.blocks 可回放）。

## S3 评审

- 评审报告要求每条发现带 file:line + severity + ac 归属；对不上验收标准的发现会被降级为建议。
- 提交 3 个角度（范围一致 / 内容质量 / 验收覆盖），含 1 条 MINOR（行号引用漂移风险，附 self-rebuttal）与 AC-3 如实记 uncovered（S4 才执行），全部自动放行。
- 放行判据回执念出：快照一致、阻塞 0、读取留痕、无未核实严重发现——判据可回放。

## S4 测试

- 授权命令 npm test 实测退出码 0，68 套件全 PASS（revisions/contract/guard/ward/publish/runner 等）。
- stderr 有既有噪音（事件登记表自检失败文案、EventEmitter 警告），属测试自身预期输出，不影响判定。
- 第一版报告被拦：AC-3 的证据方法 integration 与 S1 声明的 manual 不一致被拒收；AC-4 的 method 写错位置报「验收证据方法无效」。校验器强制证据与声明一致——证据可核的实机体现。
- S4 阶段连 scope 内文件也不能写（测试阶段禁写业务文件），结论章节只能在结项、约束释放后补写。

## 结论

两条性质均实测成立：

- 范围可证：越界写/变更性命令被真实拒绝、进待补队列、decline 生效；被拒命令若在 S4 当作证会被拒收；未批命令在 S2 门禁上先表态才放行。
- 证据可核：无证据不能标 pass；S3 的 AC-3 只能如实 uncovered；S4 以真实退出码作证；证据方法与 S1 声明不一致会被拒收。

改进点：flowgate_files 参数形状错误提示不指明期望格式（files 应为 selectionKey 字符串数组）。
