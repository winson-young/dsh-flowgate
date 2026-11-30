import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { captureSync } from './capture-child.mjs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const tap = /^# tests ([1-9]\d*)\s*$/m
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
  ['provenance', 'test:provenance', tap],
  ['acceptance', 'test:acceptance', tap],
  // 命令身份口径：录入、执行、验收体检三处共用同一个覆盖判定，防止再次分叉。
  ...conditional('test/command-identity.test.mjs', ['identity', 'test:identity', tap]),
  ...conditional('test/ledger.test.mjs', ['ledger', 'test:ledger', tap]),
  // 退回单是纯函数模块：谁发起的、为什么退、依据什么，各字段的边界在这里钉死（G28）。
  ...conditional('test/rollback.test.mjs', ['rollback', 'test:rollback', tap]),
  // 事件名登记表：写侧守卫、读取侧三态与静态自检（G30）。
  ...conditional('test/events.test.mjs', ['events', 'test:events', tap]),
  // 快照代数与迁移链：旧快照怎么升、未来版本的为什么不能读——读侧兼容只有这一张表。
  ...conditional('test/snapshot.test.mjs', ['snapshot', 'test:snapshot', tap]),
  // scope 守卫的纯函数面：三条通道（主 Agent shell、run_code 的 Node IO、只读子代理）
  // 必须给出同一个答案，这里逐条钉住判定与拒绝文案。
  ...conditional('test/guard.test.mjs', ['guard', 'test:guard', tap]),
  // 命令行的语义矩阵（parse 尾参、解释器隔离选项、清单覆盖）：只喂假流程对象，
  // 与宿主接线无关，所以不进 host 那一套。
  ...conditional('test/shellchain.test.mjs', ['shellchain', 'test:shellchain', tap]),
  // 文本计量：按字素切、按字素数上限，宿主与工作台共用同一份常量（G26）。
  ...conditional('test/text.test.mjs', ['text', 'test:text', tap]),
  ['runtime', 'test:runtime', /^Runtime: [1-9]\d* checks passed\s*$/m],
  ['host', 'test:host', /^(?:全部通过：|通过：)[1-9]\d* 项\s*$/m],
  ['gatemode', 'test:gatemode', completed],
  // 等待上限：整条「路由 → 动作分支 → service → 磁盘」链路。N02 的裸函数调用
  // 之所以能躲过所有用例，是因为原来只有直接调 service 的用例，从没走过动作分派。
  ...conditional('test/wait-setting.test.mjs', ['wait', 'test:wait', completed]),
  // 评审目标集合：提示列出的必读文件与校验要求的集合必须是同一份，
  // 多文件 scope 只改其一时才暴露（G45）。纯函数套，不搭宿主。
  ...conditional('test/review-plan.test.mjs', ['plan', 'test:plan', tap]),
  // 引文口径：行首行尾空白不参与比较、其余逐字、只写一行（G46）。纯函数套，不搭宿主。
  ...conditional('test/quote-match.test.mjs', ['quote', 'test:quote', tap]),
  // subagents 用例是顶层 `await test(...)` 顺序执行的：Node 26 的 --experimental-test-isolation=none
  // 配上顶层 await 会挂死（最小复现三行即可，EXIT=124），所以这一套直跑，完成标记用直跑的汇总行。
  ['subagents', 'test:subagents', /^ℹ tests [1-9]\d*\s*$/m],
  ['integration', 'test:integration', completed],
  ['client', 'test:client', completed],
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
function runCaptured(args, { cwd, env }) {
  return captureSync(process.execPath, args, { cwd, env, timeout: 180_000, killSignal: 'SIGKILL' })
}

function resultFor(suite, options) {
  const { command, completion } = suite
  // Suite commands are simple Node invocations. Run them without a shell or npm.cmd.
  if (!/^node(?: [\w./:=\-]+)+$/.test(command ?? '')) {
    return { status: 'NOT_RUN', reason: `缺少有效的 ${suite.script} Node 入口` }
  }
  const child = runCaptured(command.split(' ').slice(1), {
    cwd: options.cwd ?? root,
    env: options.env ?? process.env,
  })
  // 子进程输出默认直接写进程 stdout；需要接管这条通道的调用方传 options.write。
  // 元测试要在 node --test 下跑，那里 stdout 会被测试运行器当 TAP 解析，
  // 所以接管是显式参数，缺省路径保持逐字节不变。
  const writeStdout = typeof options.write === 'function' ? options.write : (chunk) => process.stdout.write(chunk)
  if (child.stdout) writeStdout(child.stdout)
  if (child.stderr) process.stderr.write(child.stderr)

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
    } else if (completion === tap && /^[ \t]*(?:not )?ok \d+ .* # (?:SKIP|TODO)\b/i.test(line)) {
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

export function runSuites(entries = suites, options = {}) {
  const results = []
  for (const suite of entries) {
    console.log(`\n=== ${suite.name} ===`)
    results.push({ name: suite.name, ...resultFor(suite, options) })
  }
  if (notWired.length) console.log('本环境未接入：' + notWired.join('、') + '（对应测试文件不存在）')
  console.log('\n=== 测试汇总 ===')
  for (const { name, status, reason } of results) {
    console.log(`${name}=${status}${reason ? ' (' + reason.replace(/[\r\n]+/g, ' ') + ')' : ''}`)
  }
  return results.some(({ status }) => status === 'FAIL' || status === 'NOT_RUN') ? 1 : 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = runSuites()
}
