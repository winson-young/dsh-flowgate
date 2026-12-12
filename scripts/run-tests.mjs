import { existsSync, readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { resolve } from 'node:path'
import { capture as captureAsync, captureSync } from './capture-child.mjs'
import { allocateSuiteHome, releaseSuiteHome } from './test-env.mjs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
// 套件命令直接写在下表里，不再从 package.json 的 test:<name> 读：npm 脚本现在反过来
// 调用本文件（--only <name>），若命令也从那里读，run-tests 就会自己调自己。
// flowgateTestSuites 是给元测试用的注入点——它要在只复制了 scripts/ 与 lib/ 的假项目里
// 跑全套，那些 test/*.test.mjs 根本不存在，只能把命令换掉。
const suiteCommands = manifest.flowgateTestSuites ?? {}
const tap = /^# tests ([1-9]\d*)\s*$/m
const directNodeTest = /^(?:#|ℹ) tests [1-9]\d*\s*$/m
const completed = /^全部通过：([1-9]\d*) 项\s*$/m

// 工作副本里没有的测试文件不接入，但要记账：汇总前单列出来，免得「少跑了一套」
// 在输出里表现为「那一行根本不存在」。打印位置必须在「=== 测试汇总 ===」之前——
// test/test-runner.test.mjs 对汇总末尾做逐行比对，追加在汇总之后会打红它。
const notWired = []
const conditional = (file, entry) => {
  if (existsSync(root + file)) return [entry]
  notWired.push(entry[0])
  return []
}

const testSuites = [
  // 契约基线：十一个工具与九条路由的对外形状。搬迁/拆分期间这一套负责证明
  // 「对外契约没变」，它比任何单条路径的用例都更早发现 schema 漂移。
  // 按文件存在与否接入：runner 的夹具只复制 scripts/ 与 lib/、没有 test/，
  // 硬接会让那个回归测试的汇总多出一套必挂的 contract。
  ...conditional('test/contract-baseline.test.mjs', ['contract', 'node scripts/node-test.mjs test/contract-baseline.test.mjs', tap]),
  ...conditional('test/ask.test.mjs', ['ask', 'node scripts/node-test.mjs test/ask.test.mjs', tap]),
  // 会话内原生提问：宿主弹卡片、插件只在 tools/result 里收回答案，两条路径归一化。
  ...conditional('test/ask-native.test.mjs', ['ask-native', 'node scripts/node-test.mjs test/ask-native.test.mjs', tap]),
  ['provenance', 'node scripts/node-test.mjs test/provenance.test.mjs', tap],
  ['acceptance', 'node scripts/node-test.mjs test/acceptance.test.mjs', tap],
  // 命令身份口径：录入、执行、验收体检三处共用同一个覆盖判定，防止再次分叉。
  ...conditional('test/command-identity.test.mjs', ['identity', 'node scripts/node-test.mjs test/command-identity.test.mjs test/fg07.test.mjs', tap]),
  ...conditional('test/ledger.test.mjs', ['ledger', 'node scripts/node-test.mjs test/ledger.test.mjs', tap]),
  // 退回单是纯函数模块：谁发起的、为什么退、依据什么，各字段的边界在这里钉死（G28）。
  ...conditional('test/rollback.test.mjs', ['rollback', 'node scripts/node-test.mjs test/rollback.test.mjs', tap]),
  // 事件名登记表：写侧守卫、读取侧三态与静态自检（G30）。
  ...conditional('test/events.test.mjs', ['events', 'node scripts/node-test.mjs test/events.test.mjs', tap]),
  // 命令原始输出：切段、自报断言与失败行的认法，以及「删流程连带删输出」。
  ...conditional('test/output.test.mjs', ['output', 'node scripts/node-test.mjs test/output.test.mjs', tap]),
  // 快照代数：旧代与未来代为什么都不读——读侧只有代数这一张表。
  // 产物种类：阶段→kind/标签的唯一枚举，迁移侧与业务侧必须同源。
  ...conditional('test/artifact.test.mjs', ['artifact', 'node scripts/node-test.mjs test/artifact.test.mjs', tap]),
  ...conditional('test/snapshot.test.mjs', ['snapshot', 'node scripts/node-test.mjs test/snapshot.test.mjs', tap]),
  // 跨进程并发：两个真子进程用栅栏文件对齐到同一瞬间，验的是 SQLite 写锁与版本对账
  // 在真竞态下的行为——同进程伪造 revision 只能验算式，验不了等锁。
  ...conditional('test/concurrency.test.mjs', ['concurrency', 'node scripts/node-test.mjs test/concurrency.test.mjs', /^全部通过：[1-9]\d* 项\s*$/m]),
  // scope 守卫的纯函数面：三条通道（主 Agent shell、run_code 的 Node IO、只读子代理）
  // 必须给出同一个答案，这里逐条钉住判定与拒绝文案。
  ...conditional('test/guard.test.mjs', ['guard', 'node scripts/node-test.mjs test/guard.test.mjs test/scope-append.test.mjs', tap]),
  // 命令行的语义矩阵（parse 尾参、解释器隔离选项、清单覆盖）：只喂假流程对象，
  // 与宿主接线无关，所以不进 host 那一套。
  ...conditional('test/shellchain.test.mjs', ['shellchain', 'node scripts/node-test.mjs test/shellchain.test.mjs', tap]),
  // 文本计量：按字素切、按字素数上限，宿主与工作台共用同一份常量（G26）。
  ...conditional('test/text.test.mjs', ['text', 'node scripts/node-test.mjs test/text.test.mjs', tap]),
  // 候选命令表：系统在批准时用来判命令的那些事实（scripts、测试框架、子包），
  // 要先在动手之前交给 Agent，否则「机器读候选」只是一句叮嘱。
  ...conditional('test/candidates.test.mjs', ['candidates', 'node scripts/node-test.mjs test/candidates.test.mjs', tap]),
  ...conditional('test/reconcile.test.mjs', ['reconcile', 'node scripts/node-test.mjs test/reconcile.test.mjs', tap]),
  ['runtime', 'node test/runtime.test.mjs', /^Runtime: [1-9]\d* checks passed\s*$/m],
  ['host', 'node test/host.test.mjs', /^(?:全部通过：|通过：)[1-9]\d* 项\s*$/m],
  ['gatemode', 'node test/gatemode.test.mjs', completed],
  // 等待上限：整条「路由 → 动作分支 → service → 磁盘」链路。N02 的裸函数调用
  // 之所以能躲过所有用例，是因为原来只有直接调 service 的用例，从没走过动作分派。
  ...conditional('test/wait-setting.test.mjs', ['wait', 'node test/wait-setting.test.mjs', completed]),
  // N11：产物被拦下之后的出口。交件侧不登记门禁、视图要说出原因、重提不能清空报告——
  // 这三件事各自都能静默退化，所以单独一套钉住，别混进 host 那一大套里找不到。
  ...conditional('test/n11-revision.test.mjs', ['n11', 'node test/n11-revision.test.mjs', completed]),
  // N12：被拦下的产物要有一条「带风险继续」的出口。判定只有一份、越过要留名、
  // 被拦下与门禁开着互斥——三件事都能静默退化，所以与 n11 分开钉。
  ...conditional('test/n12-accept-risk.test.mjs', ['n12', 'node test/n12-accept-risk.test.mjs', completed]),
  // R1：结束（通过/放弃/超时）之后，active 与 stage 必须跟着结束。
  // 两个产出点（viewOf 与 status 工具）以前各写一个 active: true 字面量，
  // 谁改了其中一个另一个都会静默留在旧语义里，所以两处一起钉。
  ...conditional('test/r1-terminal.test.mjs', ['r1', 'node test/r1-terminal.test.mjs', completed]),
  // 评审目标集合：提示列出的必读文件与校验要求的集合必须是同一份，
  // 多文件 scope 只改其一时才暴露（G45）。纯函数套，不搭宿主。
  ...conditional('test/review-plan.test.mjs', ['plan', 'node scripts/node-test.mjs test/review-plan.test.mjs', tap]),
  // 引文口径：行首行尾空白不参与比较、其余逐字、只写一行（G46）。纯函数套，不搭宿主。
  ...conditional('test/quote-match.test.mjs', ['quote', 'node scripts/node-test.mjs test/quote-match.test.mjs', tap]),
  // 评审读取入口：单独打开一个文件、一次打开一批、只读 shell 打印，三种入口必须同一判据；
  // 缺口要能逐条说清缺在哪一步。这套只喂守卫与判缺口的纯函数，不搭宿主（G68）。
  ...conditional('test/review-read-entry.test.mjs', ['read-entry', 'node scripts/node-test.mjs test/review-read-entry.test.mjs', tap]),
  // REV-06：评审发现的 ac 归属与验收证据同一条 normalizeAc 口径；顺带钉 canEnter 死代码已删。
  ...conditional('test/rev06-ac-ownership.test.mjs', ['rev06', 'node scripts/node-test.mjs test/rev06-ac-ownership.test.mjs', tap]),
  // 补录闭环：命令被拒之后的补录通道不能被守卫自己拦下，未登记的流程工具不能教人去申请
  // 只读豁免，验证步骤里提到脚本不能被判成要改脚本（G69）。
  ...conditional('test/scope-supplement.test.mjs', ['supplement', 'node scripts/node-test.mjs test/scope-supplement.test.mjs', tap]),
  // subagents 用例是顶层 `await test(...)` 顺序执行的：Node 26 的 --experimental-test-isolation=none
  // 配上顶层 await 会挂死（最小复现三行即可，EXIT=124），所以这一套直跑。
  // 直跑报告格式由 Node 决定：22.13.0 输出 TAP，较新版本通常输出 spec。
  ['subagents', 'node test/subagents.test.mjs', directNodeTest],
  // subagents 一套 65 秒，成了整条链路的瓶颈：并行度再高也只能等它跑完。
  // 三份共享同一个 test/helpers/subagent-host.mjs，按主题拆开之后各自 22-37 秒，
  // 四条能同时跑，关键路径从「最慢那一套」降成「三份里最慢的那一份」。
  ...conditional('test/subagents-guard.test.mjs', ['subagents-guard', 'node test/subagents-guard.test.mjs', directNodeTest]),
  ...conditional('test/subagents-test.test.mjs', ['subagents-test', 'node test/subagents-test.test.mjs', directNodeTest]),
  ['integration', 'node test/integration.test.mjs', completed],
  ...conditional('test/hub-registry.test.mjs', ['hub-registry', 'node scripts/node-test.mjs test/hub-registry.test.mjs', directNodeTest]),
  ...conditional('test/flow-config.test.mjs', ['flow-config', 'node scripts/node-test.mjs test/flow-config.test.mjs', directNodeTest]),
  // client 一套原本 7000 多行、约 40 秒，同样卡在关键路径上。共享环境抽进
  // test/helpers/client-host.mjs 之后按主题拆成两份（门禁与弹窗 / 工作台面板），
  // 两份可以并行跑。
  ['client', 'node test/client.test.mjs', completed],
  ...conditional('test/client-hub.test.mjs', ['client-hub', 'node test/client-hub.test.mjs', completed]),
  // 真 DOM 下的组件测试：`<dialog>` 的 showModal / cancel 在 react-test-renderer
  // 的替身里走不到，只能另起一份（自带 happy-dom，不与上面那套的 document 替身共存）。
  ...conditional('test/client-dom.test.mjs', ['client-dom', 'node scripts/node-test.mjs test/client-dom.test.mjs', tap]),
  ['install', 'node test/install.test.mjs --fixture', completed],
  ['layout', 'node docs/verify-layout.mjs --self-test', /"checks": 25\s*}/m],
  // check 契约扫描器：它守的是「用例名后面真的有断言」。同样按存在与否接入——
  // 隔离夹具只复制 scripts/ 与 lib/，没有 test/ 目录，硬接会让夹具汇总多出一套 NOT_RUN。
  ...conditional('test/host.test.mjs', ['checks', 'node scripts/verify-checks.mjs', /^check contracts verified \([1-9]\d* calls in [1-9]\d* files\)\.$/m]),
  // 工具 schema 的宿主子集：宿主的 assertSupportedJsonSchema 只接受布尔 additionalProperties。
  // 违规时注册工具会抛错，异常发生在 ctx.inject 回调里，cordis 连同已注册的路由一起回滚——
  // 插件「装上了、apply 也跑了」，客户端却只拿到宿主兜底的 404。这一套在本地重放那条规则。
  ...conditional('scripts/verify-tool-schema.mjs', ['schema', 'node scripts/verify-tool-schema.mjs', /^tool schemas verified \(\d+ tools, \d+ routes\)\.$/m]),
  // 裸引用静态检查：N02 那处 setWorkspaceGateWaitMinutes(...) 没有导入也没有声明，
  // 却能一路跑到运行时才抛 ReferenceError。语法检查看不出来，用例也未必覆盖那条分支，
  // 所以补一层「每个调用点的标识符都得有出处」的静态扫描。夹具只复制三个 scripts 文件，
  // 这里同样按存在与否接入，不会给元测试的汇总多出一套。
  ...conditional('scripts/verify-references.mjs', ['references', 'node scripts/verify-references.mjs', /^references verified \(\d+ files, \d+ calls\)\.$/m]),
  // 真实 spawn 探针单独一套：受限环境跑不了时它自己报 SKIP，不会连累 host 整套。
  ...conditional('test/spawn.test.mjs', ['spawn', 'node test/spawn.test.mjs', /^(?:全部通过：[1-9]\d* 项|未执行：宿主禁止 spawn 子进程（[A-Z]+）)\s*$/m]),
  // 发布脚本与聚合器元测试的用例接在这里。但只有工作副本里真有那个测试文件时才接：
  // test/test-runner.test.mjs 的 fixture 只复制 scripts/ 与 lib/，不复制 test/，
  // 按存在与否决定接入，才不会把那个 fixture 的汇总行数与顺序打乱。
  // 元测试自己也在其中：聚合器的判定与清单从此有回归保护，改坏了默认链路直接红。
  // N08：写盘失败之后，列表缓存不能把没落盘的状态当成磁盘摘要（G51）。
  // 纯函数套：真实的 persist 与 hubFlows，不搭宿主，所以独立一套而不是塞进 host。
  ...conditional('test/n08-persist-cache.test.mjs', ['n08', 'node test/n08-persist-cache.test.mjs', completed]),
  // 托管凭据的读写器：读不出来要能分类（没有 / 坏了 / 读不动），解除是盖章不是撕条款。
  // 这一套只碰字节，不搭宿主；W2 之后守卫路径会开始读它，形状必须先钉死。
  ...conditional('test/ward.test.mjs', ['ward', 'node scripts/node-test.mjs test/ward.test.mjs', tap]),
  // R12：门禁动作按阶段裁剪。纯函数套，只喂 flow 对象看这一屏有哪些决策，不搭宿主。
  ...conditional('test/stage-actions.test.mjs', ['stage-actions', 'node scripts/node-test.mjs test/stage-actions.test.mjs', tap]),
  // FG-E01：S1 的「本阶段产物」行只认 doc.at 这个提交证据，占位 doc 不再冒充「已提交」。
  // 纯函数套：只喂 flow 对象看状态行说什么，不搭宿主。
  ...conditional('test/status-line.test.mjs', ['status-line', 'node scripts/node-test.mjs test/status-line.test.mjs', tap]),
  // FG-E02：S3 退回回执按「角度 × 第几条」逐条定位。纯函数套：只喂伪造 flow 看
  // rejectedOnly 分类与 details 明细，不搭宿主。
  ...conditional('test/fg-e02-review-feedback.test.mjs', ['fg-e02', 'node scripts/node-test.mjs test/fg-e02-review-feedback.test.mjs', tap]),
  // FG-E04：S4 计划里出现「来自 scope 的验收标准」方向。纯函数套：只喂伪造 flow 看
  // resolveDirections 的派生方向与归档层的漏交文案，不搭宿主。
  ...conditional('test/fg-e04-ac-directions.test.mjs', ['fg-e04', 'node scripts/node-test.mjs test/fg-e04-ac-directions.test.mjs', tap]),
  // FG-E05：追问失败不静默——用户反问时回执带重问要求，流程里记一次失败，status 与交件提示都能看见。
  // 是集成套件：自己搭最小宿主，反问走工作台答复与原生提问两条通道。
  ...conditional('test/fg-e05-reask-wording.test.mjs', ['fg-e05', 'node scripts/node-test.mjs test/fg-e05-reask-wording.test.mjs', tap]),
  // FG-E06：自动模式被拦下时，回执不只说「为什么没放行」，还逐条给「接下来做什么」
  // （与 blockers 同序的 nextSteps）。纯函数套：只喂伪造 flow 看计划与回执拼装，不搭宿主。
  ...conditional('test/fg-e06-gate-next-step.test.mjs', ['fg-e06', 'node scripts/node-test.mjs test/fg-e06-gate-next-step.test.mjs', tap]),
  // FG-E07：结项态只写「已退回 0 次」不再成立——交件被拦单独记一本账，落库可跨流程复盘。
  // 集成套件：自己搭最小宿主，真跑 S1 硬阻塞与 S2 自动拦下，并核对库里那几行。
  ...conditional('test/fg-e07-blocks.test.mjs', ['fg-e07', 'node scripts/node-test.mjs test/fg-e07-blocks.test.mjs', tap]),
  // FG-E08：回执字段必须都在工具 output.schema 里。自动阻塞回执带着 nextSteps，而 S3/S4
  // 两个工具的 schema 没声明它，宿主的 additionalProperties:false 会把整份回执拒掉——
  // 产物已落盘、门禁已登记，Agent 却只看到 invalid output（FG-17）。静态扫七处 halt 声明，
  // 再真跑 S3/S4 的自动拦截，核对回执与 schema 对得上。
  ...conditional('test/fg-e08-receipt-schema.test.mjs', ['fg-e08', 'node scripts/node-test.mjs test/fg-e08-receipt-schema.test.mjs', tap]),
  ...conditional('test/status-wait.test.mjs', ['status-wait', 'node scripts/node-test.mjs test/status-wait.test.mjs', tap]),
  ...conditional('test/fg-e09-deferred-receipt.test.mjs', ['fg-e09', 'node scripts/node-test.mjs test/fg-e09-deferred-receipt.test.mjs', tap]),
  // R16：引用对不上与退出码矛盾同一严重度。交件期就要拦下假引用，
  // 否则同一份报告交件回 submitted、签收期才降级成未覆盖（门禁亮着、点下去才拒）。
  ...conditional('test/r16-citation.test.mjs', ['r16', 'node test/r16-citation.test.mjs', completed]),
  // R17：缺陷记录只用一个口径说产物种类。三条出路由 kind 决定，stage 只回答阶段，
  // 所以这里真跑 S2/S3/S4 三次被拦，看同一字段有没有再说回门禁种类。
  ...conditional('test/r17-kind.test.mjs', ['r17', 'node test/r17-kind.test.mjs', completed]),
  // R18：点名不存在的节不能静默变成「整份打回」。真跑一次非法节名，
  // 看它有没有被拒、流程状态有没有被改，再跑一次合法的看分节驳回有没有回退。
  ...conditional('test/r18-sections.test.mjs', ['r18', 'node test/r18-sections.test.mjs', completed]),
  // R19：自动放行要留下逐条判据。跑一遍 fast 档四关，看每关 checks 是否非空、
  // 是否与事件一致，再把一条判据做坏，确认它不再放行。
  ...conditional('test/r19-auto-checks.test.mjs', ['r19', 'node test/r19-auto-checks.test.mjs', completed]),
  ...conditional('test/r20-readonly.test.mjs', ['r20', 'node test/r20-readonly.test.mjs', completed]),
  ...conditional('test/r21-gate-blocked.test.mjs', ['r21', 'node test/r21-gate-blocked.test.mjs', completed]),
  // R23：宿主 inject 作用域对未注入服务读属性即抛。跑一遍「没有 workingDirectory 的
  // 严格作用域」，确认探测返回 null 而不是崩，再真起一条流程看 rootUnverified 有没有
  // 如实落到状态与文案里。
  ...conditional('test/r23-soft-inject.test.mjs', ['r23', 'node test/r23-soft-inject.test.mjs', completed]),
  // R24：会话里的原生提问要投影到工作台（否则用户看不到 Agent 在等什么），但投影
  // 不能变成第二个作答入口。跑一遍投影与收回，再确认工作台的 answer 动作对 native
  // pending 会拒绝。
  ...conditional('test/r24-native-ask.test.mjs', ['r24', 'node test/r24-native-ask.test.mjs', completed]),
  // R25：S1 追问的口径。问题问得对不对没有自动判据，所以钉的是「规则里写了、
  // 工具描述里写了、启动与唤醒文案带上了项目背景」这三件可核对的事。
  // 这一套用 node:test 直跑（输出 `ℹ tests N`），不是自打印汇总，完成标记随之换掉。
  ...conditional('test/grill-wording.test.mjs', ['grill-wording', 'node test/grill-wording.test.mjs', directNodeTest]),
  ...conditional('test/publish.test.mjs', ['publish', 'node scripts/node-test.mjs test/publish.test.mjs', tap]),
  ...conditional('test/test-runner.test.mjs', ['runner', 'node scripts/node-test.mjs test/test-runner.test.mjs', tap]),
].map(([name, command, completion]) => ({
  name,
  command: suiteCommands[name] ?? command,
  completion,
  // 入口文件：命令跑不起来时用它点名，比别名好认。
  script: command.split(' ').slice(1).join(' '),
}))

export const suites = [
  {
    name: 'revisions',
    script: 'scripts/stamp-revisions.mjs',
    command: 'node scripts/stamp-revisions.mjs --check',
    completion: /^Module revisions verified \([1-9]\d* modules\)\.$/m,
  },
  ...testSuites,
]

// 捕获走 captureSync：受限沙箱里管道 stdio 会 EPERM，文件描述符不会。
// 并发跑全量时走异步版：spawnSync 会把整个进程按住，一条也并发不起来。
function runCaptured(args, { cwd, env }) {
  return captureSync(process.execPath, args, { cwd, env, timeout: 180_000, killSignal: 'SIGKILL' })
}

function runCapturedAsync(args, { cwd, env }) {
  return captureAsync(process.execPath, args, { cwd, env, timeout: 180_000, killSignal: 'SIGKILL' })
}

// Suite commands are simple Node invocations. Run them without a shell or npm.cmd.
const SUITE_COMMAND = /^node(?: [\w./:=\-]+)+$/

function suiteArgs(suite) {
  return SUITE_COMMAND.test(suite.command ?? '') ? suite.command.split(' ').slice(1) : null
}

function missingEntry(suite) {
  return { status: 'NOT_RUN', reason: `缺少有效的 ${suite.script} Node 入口`, child: null }
}

// 判定只写一份：串行与并发只是「怎么拿到子进程结果」不同，PASS / FAIL / NOT_RUN / SKIP
// 怎么算必须完全一致，否则同一套件会在两种并发度下给出不同结论。
// 这里不写输出——输出由调用方按清单顺序整块吐出（见 runSuites 的 title / emit）。
function judge(suite, child) {
  const { completion } = suite
  const reasons = []
  const skipMarker = 'FLOWGATE_TEST_SKIP'
  let invalidSkip = false
  for (const line of (child.stdout ?? '').split(/\r?\n/)) {
    if (line === skipMarker || line.startsWith(skipMarker + ' ')) {
      try {
        const { reason } = JSON.parse(line.slice(skipMarker.length))
        if (typeof reason === 'string' && reason.trim()) reasons.push(reason.trim())
        else invalidSkip = true
      } catch {
        invalidSkip = true
      }
    } else if ((completion === tap || completion === directNodeTest) && /^[ \t]*(?:not )?ok \d+ .* # (?:SKIP|TODO)\b/i.test(line)) {
      reasons.push(line.trim())
    }
  }
  if (invalidSkip) reasons.push('跳过记录格式无效')
  const withSkips = (reason) => [reason, ...reasons].join('；')
  if (child.error) {
    return { status: child.pid ? 'FAIL' : 'NOT_RUN', reason: withSkips(child.error.code ?? child.error.message) }
  }
  if (child.status !== 0) {
    return { status: 'FAIL', reason: withSkips(child.signal ? `信号 ${child.signal}` : `退出码 ${child.status}`) }
  }
  if (invalidSkip) return { status: 'FAIL', reason: reasons.join('；') }
  if (!completion.test(child.stdout ?? '')) {
    return { status: 'NOT_RUN', reason: withSkips('退出 0，但缺少完成记录') }
  }
  if (reasons.length) return { status: 'SKIP', reason: reasons.join('；') }
  return { status: 'PASS' }
}

/**
 * 流程库是整机一个（~/<DATA_DIR>/flowgate.sqlite），所以每个套件都必须拿到
 * 自己的 DSH_FLOWGATE_HOME——否则三十来个用 mkdtemp 隔离 cwd 的套件会一起写真实的 home，
 * 并发跑时还会互相看见对方的流程行。
 *
 * 显式带 DSH_FLOWGATE_HOME 的调用方（少数套件自己设）保持原样：注入只是默认值。
 * 每个套件一个目录，不是整轮一个——并发四路时共用一个库，「库里有 N 行」这类断言会互相踩。
 */
function suiteEnvironment(options) {
  return allocateSuiteHome(options.env ?? process.env)
}

function resultFor(suite, options) {
  const args = suiteArgs(suite)
  if (!args) return missingEntry(suite)
  const { env, home } = suiteEnvironment(options)
  try {
    const child = runCaptured(args, { cwd: options.cwd ?? root, env })
    return { ...judge(suite, child), child }
  } finally {
    releaseSuiteHome(home)
  }
}

async function resultForAsync(suite, options) {
  const args = suiteArgs(suite)
  if (!args) return missingEntry(suite)
  const { env, home } = suiteEnvironment(options)
  try {
    const child = await runCapturedAsync(args, { cwd: options.cwd ?? root, env })
    return { ...judge(suite, child), child }
  } finally {
    releaseSuiteHome(home)
  }
}

// 并发度：默认按核数取 2–4 路。实测四件大活（subagents / host / client / integration）
// 四路并发总耗时 94.7 s → 40.9 s，单套耗时几乎不变（client 41.1 s → 40.9 s）；
// 再多路数收益递减、争抢反而明显。FLOWGATE_TEST_CONCURRENCY 可显式指定，设 1 就是串行。
function concurrencyFor(entries, options) {
  const requested = Number(options.concurrency ?? process.env.FLOWGATE_TEST_CONCURRENCY ?? '')
  if (Number.isSafeInteger(requested) && requested > 0) return Math.min(requested, entries.length)
  if (entries.length < 2) return 1
  return Math.max(1, Math.min(entries.length, Math.min(4, availableParallelism())))
}

export async function runSuites(entries = suites, options = {}) {
  // 子进程输出默认直接写进程 stdout；需要接管这条通道的调用方传 options.write。
  // 元测试要在 node --test 下跑，那里 stdout 会被测试运行器当 TAP 解析，
  // 所以接管是显式参数，缺省路径保持逐字节不变。
  const writeStdout = typeof options.write === 'function' ? options.write : (chunk) => process.stdout.write(chunk)
  const writeStderr = typeof options.stderr === 'function' ? options.stderr : (chunk) => process.stderr.write(chunk)
  const results = new Array(entries.length)
  const title = (index) => console.log(`\n=== ${entries[index].name} ===`)
  const emit = (index, outcome) => {
    if (outcome.child?.stdout) writeStdout(outcome.child.stdout)
    if (outcome.child?.stderr) writeStderr(outcome.child.stderr)
    results[index] = { name: entries[index].name, status: outcome.status, reason: outcome.reason }
  }

  const limit = concurrencyFor(entries, options)
  if (limit <= 1) {
    for (let index = 0; index < entries.length; index += 1) {
      // 串行时先把标题打出去：跑得慢的套件要让人看见「现在卡在哪一套」。
      title(index)
      emit(index, resultFor(entries[index], options))
    }
  } else {
    // 并发时输出顺序恒等于清单顺序：先跑完的套件不抢跑，等前面几套都写完再整块吐出。
    // 元测试对「=== 标题 ===」与子进程输出逐行交替做比对，顺序一乱就红。
    const slots = new Array(entries.length)
    let flushed = 0
    const flush = () => {
      while (flushed < entries.length && slots[flushed]) {
        title(flushed)
        emit(flushed, slots[flushed])
        flushed += 1
      }
    }
    let next = 0
    const worker = async () => {
      while (next < entries.length) {
        const index = next
        next += 1
        slots[index] = await resultForAsync(entries[index], options)
        flush()
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, entries.length) }, worker))
  }

  if (notWired.length) console.log('本环境未接入：' + notWired.join('、') + '（对应测试文件不存在）')
  console.log('\n=== 测试汇总 ===')
  for (const { name, status, reason } of results) {
    console.log(`${name}=${status}${reason ? ' (' + reason.replace(/[\r\n]+/g, ' ') + ')' : ''}`)
  }
  return results.some(({ status }) => status === 'FAIL' || status === 'NOT_RUN') ? 1 : 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // 单套件不再另起一条路：--only 只是把清单筛一下，环境、判定、输出、退出码、并发
  // 全部与全量同一份代码。以前 npm run test:gatemode 是直连套件，绕过了隔离。
  // 不用顶层 await：这个模块也会被测试以 import 方式加载，模块级 await 在
  // --experimental-test-isolation=none 下会挂死（node-test.mjs 顶部有记录）。
  const argv = process.argv.slice(2)
  const onlyAt = argv.indexOf('--only')
  const only = onlyAt < 0
    ? []
    : String(argv[onlyAt + 1] ?? '').split(',').map((name) => name.trim()).filter(Boolean)
  if (argv.includes('--list')) {
    for (const suite of suites) console.log(suite.name)
  } else {
    const unknown = only.filter((name) => !suites.some((suite) => suite.name === name))
    if (unknown.length) {
      // 拼错名字不能静默跑零套然后退出 0：那看起来就像「通过了」。
      console.error('未知套件：' + unknown.join('、') + '。用 --list 看有哪些。')
      process.exitCode = 2
    } else {
      runSuites(only.length ? suites.filter((suite) => only.includes(suite.name)) : suites).then((code) => {
        process.exitCode = code
      })
    }
  }
}
