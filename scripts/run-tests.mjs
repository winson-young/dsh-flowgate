import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { capture as captureAsync, captureSync } from './capture-child.mjs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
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
  ...conditional('test/contract-baseline.test.mjs', ['contract', 'test:contract', tap]),
  ...conditional('test/ask.test.mjs', ['ask', 'test:ask', tap]),
  // 会话内原生提问：宿主弹卡片、插件只在 tools/result 里收回答案，两条路径归一化。
  ...conditional('test/ask-native.test.mjs', ['ask-native', 'test:ask-native', tap]),
  ['provenance', 'test:provenance', tap],
  ['acceptance', 'test:acceptance', tap],
  // 命令身份口径：录入、执行、验收体检三处共用同一个覆盖判定，防止再次分叉。
  ...conditional('test/command-identity.test.mjs', ['identity', 'test:identity', tap]),
  ...conditional('test/ledger.test.mjs', ['ledger', 'test:ledger', tap]),
  // 退回单是纯函数模块：谁发起的、为什么退、依据什么，各字段的边界在这里钉死（G28）。
  ...conditional('test/rollback.test.mjs', ['rollback', 'test:rollback', tap]),
  // 事件名登记表：写侧守卫、读取侧三态与静态自检（G30）。
  ...conditional('test/events.test.mjs', ['events', 'test:events', tap]),
  // 命令原始输出：切段、自报断言与失败行的认法，以及「删流程连带删输出」。
  ...conditional('test/output.test.mjs', ['output', 'test:output', tap]),
  // 快照代数与迁移链：旧快照怎么升、未来版本的为什么不能读——读侧兼容只有这一张表。
  // 产物种类：阶段→kind/标签的唯一枚举，迁移侧与业务侧必须同源。
  ...conditional('test/artifact.test.mjs', ['artifact', 'test:artifact', tap]),
  ...conditional('test/snapshot.test.mjs', ['snapshot', 'test:snapshot', tap]),
  // 跨进程并发：两个真子进程用栅栏文件对齐到同一瞬间，验的是 SQLite 写锁与版本对账
  // 在真竞态下的行为——同进程伪造 revision 只能验算式，验不了等锁。
  ...conditional('test/concurrency.test.mjs', ['concurrency', 'test:concurrency', /^全部通过：[1-9]\d* 项\s*$/m]),
  // scope 守卫的纯函数面：三条通道（主 Agent shell、run_code 的 Node IO、只读子代理）
  // 必须给出同一个答案，这里逐条钉住判定与拒绝文案。
  ...conditional('test/guard.test.mjs', ['guard', 'test:guard', tap]),
  // 命令行的语义矩阵（parse 尾参、解释器隔离选项、清单覆盖）：只喂假流程对象，
  // 与宿主接线无关，所以不进 host 那一套。
  ...conditional('test/shellchain.test.mjs', ['shellchain', 'test:shellchain', tap]),
  // 文本计量：按字素切、按字素数上限，宿主与工作台共用同一份常量（G26）。
  ...conditional('test/text.test.mjs', ['text', 'test:text', tap]),
  // 候选命令表：系统在批准时用来判命令的那些事实（scripts、测试框架、子包），
  // 要先在动手之前交给 Agent，否则「机器读候选」只是一句叮嘱。
  ...conditional('test/candidates.test.mjs', ['candidates', 'test:candidates', tap]),
  ...conditional('test/reconcile.test.mjs', ['reconcile', 'test:reconcile', tap]),
  ['runtime', 'test:runtime', /^Runtime: [1-9]\d* checks passed\s*$/m],
  ['host', 'test:host', /^(?:全部通过：|通过：)[1-9]\d* 项\s*$/m],
  ['gatemode', 'test:gatemode', completed],
  // 等待上限：整条「路由 → 动作分支 → service → 磁盘」链路。N02 的裸函数调用
  // 之所以能躲过所有用例，是因为原来只有直接调 service 的用例，从没走过动作分派。
  ...conditional('test/wait-setting.test.mjs', ['wait', 'test:wait', completed]),
  // N11：产物被拦下之后的出口。交件侧不登记门禁、视图要说出原因、重提不能清空报告——
  // 这三件事各自都能静默退化，所以单独一套钉住，别混进 host 那一大套里找不到。
  ...conditional('test/n11-revision.test.mjs', ['n11', 'test:n11', completed]),
  // N12：被拦下的产物要有一条「带风险继续」的出口。判定只有一份、越过要留名、
  // 被拦下与门禁开着互斥——三件事都能静默退化，所以与 n11 分开钉。
  ...conditional('test/n12-accept-risk.test.mjs', ['n12', 'test:n12', completed]),
  // R1：结束（通过/放弃/超时）之后，active 与 stage 必须跟着结束。
  // 两个产出点（viewOf 与 status 工具）以前各写一个 active: true 字面量，
  // 谁改了其中一个另一个都会静默留在旧语义里，所以两处一起钉。
  ...conditional('test/r1-terminal.test.mjs', ['r1', 'test:r1', completed]),
  // 评审目标集合：提示列出的必读文件与校验要求的集合必须是同一份，
  // 多文件 scope 只改其一时才暴露（G45）。纯函数套，不搭宿主。
  ...conditional('test/review-plan.test.mjs', ['plan', 'test:plan', tap]),
  // 引文口径：行首行尾空白不参与比较、其余逐字、只写一行（G46）。纯函数套，不搭宿主。
  ...conditional('test/quote-match.test.mjs', ['quote', 'test:quote', tap]),
  // 评审读取入口：单独打开一个文件、一次打开一批、只读 shell 打印，三种入口必须同一判据；
  // 缺口要能逐条说清缺在哪一步。这套只喂守卫与判缺口的纯函数，不搭宿主（G68）。
  ...conditional('test/review-read-entry.test.mjs', ['read-entry', 'test:read-entry', tap]),
  // 补录闭环：命令被拒之后的补录通道不能被守卫自己拦下，未登记的流程工具不能教人去申请
  // 只读豁免，验证步骤里提到脚本不能被判成要改脚本（G69）。
  ...conditional('test/scope-supplement.test.mjs', ['supplement', 'test:supplement', tap]),
  // subagents 用例是顶层 `await test(...)` 顺序执行的：Node 26 的 --experimental-test-isolation=none
  // 配上顶层 await 会挂死（最小复现三行即可，EXIT=124），所以这一套直跑。
  // 直跑报告格式由 Node 决定：22.13.0 输出 TAP，较新版本通常输出 spec。
  ['subagents', 'test:subagents', directNodeTest],
  // subagents 一套 65 秒，成了整条链路的瓶颈：并行度再高也只能等它跑完。
  // 三份共享同一个 test/helpers/subagent-host.mjs，按主题拆开之后各自 22-37 秒，
  // 四条能同时跑，关键路径从「最慢那一套」降成「三份里最慢的那一份」。
  ...conditional('test/subagents-guard.test.mjs', ['subagents-guard', 'test:subagents-guard', directNodeTest]),
  ...conditional('test/subagents-test.test.mjs', ['subagents-test', 'test:subagents-test', directNodeTest]),
  ['integration', 'test:integration', completed],
  ...conditional('test/hub-registry.test.mjs', ['hub-registry', 'test:hub-registry', directNodeTest]),
  ...conditional('test/flow-config.test.mjs', ['flow-config', 'test:flow-config', directNodeTest]),
  // client 一套原本 7000 多行、约 40 秒，同样卡在关键路径上。共享环境抽进
  // test/helpers/client-host.mjs 之后按主题拆成两份（门禁与弹窗 / 工作台面板），
  // 两份可以并行跑。
  ['client', 'test:client', completed],
  ...conditional('test/client-hub.test.mjs', ['client-hub', 'test:client-hub', completed]),
  // 真 DOM 下的组件测试：`<dialog>` 的 showModal / cancel 在 react-test-renderer
  // 的替身里走不到，只能另起一份（自带 happy-dom，不与上面那套的 document 替身共存）。
  ...conditional('test/client-dom.test.mjs', ['client-dom', 'test:client-dom', tap]),
  ['install', 'test:install:fixture', completed],
  ['layout', 'test:layout', /"checks": 25\s*}/m],
  // check 契约扫描器：它守的是「用例名后面真的有断言」。同样按存在与否接入——
  // 隔离夹具只复制 scripts/ 与 lib/，没有 test/ 目录，硬接会让夹具汇总多出一套 NOT_RUN。
  ...conditional('test/host.test.mjs', ['checks', 'test:checks', /^check contracts verified \([1-9]\d* calls in [1-9]\d* files\)\.$/m]),
  // 工具 schema 的宿主子集：宿主的 assertSupportedJsonSchema 只接受布尔 additionalProperties。
  // 违规时注册工具会抛错，异常发生在 ctx.inject 回调里，cordis 连同已注册的路由一起回滚——
  // 插件「装上了、apply 也跑了」，客户端却只拿到宿主兜底的 404。这一套在本地重放那条规则。
  ...conditional('scripts/verify-tool-schema.mjs', ['schema', 'test:schema', /^tool schemas verified \(\d+ tools, \d+ routes\)\.$/m]),
  // 裸引用静态检查：N02 那处 setWorkspaceGateWaitMinutes(...) 没有导入也没有声明，
  // 却能一路跑到运行时才抛 ReferenceError。语法检查看不出来，用例也未必覆盖那条分支，
  // 所以补一层「每个调用点的标识符都得有出处」的静态扫描。夹具只复制三个 scripts 文件，
  // 这里同样按存在与否接入，不会给元测试的汇总多出一套。
  ...conditional('scripts/verify-references.mjs', ['references', 'test:references', /^references verified \(\d+ files, \d+ calls\)\.$/m]),
  // 真实 spawn 探针单独一套：受限环境跑不了时它自己报 SKIP，不会连累 host 整套。
  ...conditional('test/spawn.test.mjs', ['spawn', 'test:spawn', /^(?:全部通过：[1-9]\d* 项|未执行：宿主禁止 spawn 子进程（[A-Z]+）)\s*$/m]),
  // 发布脚本与聚合器元测试的用例接在这里。但只有工作副本里真有那个测试文件时才接：
  // test/test-runner.test.mjs 的 fixture 只复制 scripts/ 与 lib/，不复制 test/，
  // 按存在与否决定接入，才不会把那个 fixture 的汇总行数与顺序打乱。
  // 元测试自己也在其中：聚合器的判定与清单从此有回归保护，改坏了默认链路直接红。
  // N08：写盘失败之后，列表缓存不能把没落盘的状态当成磁盘摘要（G51）。
  // 纯函数套：真实的 persist 与 hubFlows，不搭宿主，所以独立一套而不是塞进 host。
  ...conditional('test/n08-persist-cache.test.mjs', ['n08', 'test:n08', completed]),
  // 托管凭据的读写器：读不出来要能分类（没有 / 坏了 / 读不动），解除是盖章不是撕条款。
  // 这一套只碰字节，不搭宿主；W2 之后守卫路径会开始读它，形状必须先钉死。
  ...conditional('test/ward.test.mjs', ['ward', 'test:ward', tap]),
  // R12：门禁动作按阶段裁剪。纯函数套，只喂 flow 对象看这一屏有哪些决策，不搭宿主。
  ...conditional('test/stage-actions.test.mjs', ['stage-actions', 'test:stage-actions', tap]),
  // R16：引用对不上与退出码矛盾同一严重度。交件期就要拦下假引用，
  // 否则同一份报告交件回 submitted、签收期才降级成未覆盖（门禁亮着、点下去才拒）。
  ...conditional('test/r16-citation.test.mjs', ['r16', 'test:r16', completed]),
  // R17：缺陷记录只用一个口径说产物种类。三条出路由 kind 决定，stage 只回答阶段，
  // 所以这里真跑 S2/S3/S4 三次被拦，看同一字段有没有再说回门禁种类。
  ...conditional('test/r17-kind.test.mjs', ['r17', 'test:r17', completed]),
  // R18：点名不存在的节不能静默变成「整份打回」。真跑一次非法节名，
  // 看它有没有被拒、流程状态有没有被改，再跑一次合法的看分节驳回有没有回退。
  ...conditional('test/r18-sections.test.mjs', ['r18', 'test:r18', completed]),
  // R19：自动放行要留下逐条判据。跑一遍 fast 档四关，看每关 checks 是否非空、
  // 是否与事件一致，再把一条判据做坏，确认它不再放行。
  ...conditional('test/r19-auto-checks.test.mjs', ['r19', 'test:r19', completed]),
  ...conditional('test/r20-readonly.test.mjs', ['r20', 'test:r20', completed]),
  ...conditional('test/r21-gate-blocked.test.mjs', ['r21', 'test:r21', completed]),
  // R22：旧数据在迁移表里升成新形状。跑一条第 1 代快照，看补录来源有没有被补成
  // 'unknown'（而不是冒充 'user'）、缺陷账 kind 有没有按阶段改名、自动放行判据有没有
  // 补成 null；再看新流程写出来就是第 2 代。
  ...conditional('test/r22-migrate.test.mjs', ['r22', 'test:r22', completed]),
  // R23：宿主 inject 作用域对未注入服务读属性即抛。跑一遍「没有 workingDirectory 的
  // 严格作用域」，确认探测返回 null 而不是崩，再真起一条流程看 rootUnverified 有没有
  // 如实落到状态与文案里。
  ...conditional('test/r23-soft-inject.test.mjs', ['r23', 'test:r23', completed]),
  // R24：会话里的原生提问要投影到工作台（否则用户看不到 Agent 在等什么），但投影
  // 不能变成第二个作答入口。跑一遍投影与收回，再确认工作台的 answer 动作对 native
  // pending 会拒绝。
  ...conditional('test/r24-native-ask.test.mjs', ['r24', 'test:r24', completed]),
  // R25：S1 追问的口径。问题问得对不对没有自动判据，所以钉的是「规则里写了、
  // 工具描述里写了、启动与唤醒文案带上了项目背景」这三件可核对的事。
  // 这一套用 node:test 直跑（输出 `ℹ tests N`），不是自打印汇总，完成标记随之换掉。
  ...conditional('test/grill-wording.test.mjs', ['grill-wording', 'test:grill-wording', directNodeTest]),
  ...conditional('test/publish.test.mjs', ['publish', 'test:publish', tap]),
  ...conditional('test/test-runner.test.mjs', ['runner', 'test:runner', tap]),
].map(([name, script, completion]) => ({ name, script, command: scripts[script], completion }))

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
  const base = options.env ?? process.env
  if (base.DSH_FLOWGATE_HOME) return { env: base, home: null }
  const home = mkdtempSync(join(tmpdir(), 'flowgate-store-'))
  return { env: { ...base, DSH_FLOWGATE_HOME: home }, home }
}

function resultFor(suite, options) {
  const args = suiteArgs(suite)
  if (!args) return missingEntry(suite)
  const { env, home } = suiteEnvironment(options)
  try {
    const child = runCaptured(args, { cwd: options.cwd ?? root, env })
    return { ...judge(suite, child), child }
  } finally {
    if (home) rmSync(home, { recursive: true, force: true })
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
    if (home) rmSync(home, { recursive: true, force: true })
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
  // 不用顶层 await：这个模块也会被测试以 import 方式加载，模块级 await 在
  // --experimental-test-isolation=none 下会挂死（node-test.mjs 顶部有记录）。
  runSuites().then((code) => {
    process.exitCode = code
  })
}
