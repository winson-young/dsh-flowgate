import { createHash } from 'node:crypto'
import { posix, win32 } from 'node:path'
import { sameSnapshot } from './provenance.js'
import { registerModuleRevision } from './revisions.js'
import { TEST_COMMAND, ecosystemsFor, executableName, isBoundedCommandWildcard, needsOf } from './ecosystems.js'
// 卡住判定只有一套实现（lib/ledger.js 的 observeStall）：测试侧与评审侧各自记一套，
// 重置规则、改道后计数、可见性就会分叉，修了一侧另一侧照旧（G29）。
import { observeStall, STALL_LIMIT } from './ledger.js'// 命令清单的比对原语与执行侧共用一套：验收说「这条命令被授权过」和执行说「这条命令能跑」，
// 必须是同一个判定，否则会出现「跑得起来但不认账」或反过来的分叉（G34）。
import { SCOPE_DIR_SUFFIX, broadCommandIssue, commandCoveredBy, localNodeScript, normalizeScopeDir, readonlyCommandOk, scopeEntryCommand, splitCommandChain, stripHarmlessSuffixes } from './shellchain.js'

export const FLOWGATE_MODULE_REVISION = '7cf42998fbebbc80e01cedb4aed4e7bb3c21545ef03fb852d573fad51ef6f789'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

const METHODS = new Set(['unit', 'integration', 'visual', 'manual'])
// excluded 是独立状态，不是 uncovered 的马甲：它说的是「这个环境测不了」，
// 而不是「还没测」。混进 uncovered 会让环境受限项每次都阻塞门禁——重测多少轮都还是它。
const STATUSES = new Set(['pass', 'fail', 'uncovered', 'excluded'])
const text = (value) => typeof value === 'string' ? value.trim() : ''
const list = (value) => Array.isArray(value) ? value : []
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const validId = (value) => typeof value === 'string' && Boolean(value.trim()) && !/[\s\u0000-\u001f\u007f]/u.test(value.trim())

/** 验收账本与报告入口都按这个键关联声明。显示仍使用 scope 原写法。 */
export function normalizeAc(value) {
  return validId(value) ? text(value).toUpperCase() : ''
}

/**
 * 验收证据里的命令算不算「用户批准过」。
 *
 * 与执行侧共用同一套判定（lib/shellchain.js 的切分器、只读白名单与覆盖规则）：
 * 一条 `&&` 链要么整条写在清单里，要么每一段各自在清单里；每一段都是只读命令时
 * 根本不需要清单——执行侧从来不看清单就放行 `git status`，记账侧要是要求它在清单里，
 * 就会出现「跑得起来但永远不认账」，整套验收卡死（G34）。
 *
 * 只比命令、不比目录：执行目录是执行时才知道的（`workdir`），验收证据里没有这个字段。
 * 按流程根去过滤清单条目，会让「在子目录里跑、按子目录授权」的合法执行反过来不认账，
 * 只是把同一种分叉换个方向。清单条目的目录绑定由执行侧负责，记账侧不重复判定。
 */
function commandAuthorized(command, allowedCommands) {
  const chain = splitCommandChain(text(command))
  if (!chain.ok) return false
  if (chain.segments.every((segment) => readonlyCommandOk(segment.baseMasked))) return true
  // 覆盖规则只有一套（shellchain.js 的 scopeCovers）：切段、剥无害输出后缀、空白归一、
  // 可执行名归一、整链或分段授权，全在执行侧与体检侧之间共用。
  return commandCoveredBy(allowedCommands, command)
}

/**
 * 这条命令能不能证明这条验收标准——与「能不能执行」是两件事。
 *
 * commandAuthorized 回答的是权限：这条命令用户批准过没有。只读命令从来不进清单
 * （执行侧从不看清单就放行 `git status`），所以它永远「被授权」。
 * 如果拿权限当「能证明什么」，一条 `git status` 就能给任意验收标准当通过证据：
 * 只读、永远被授权、于是永远通过。执行侧的宽松是对的，记账侧照抄就错了。
 *
 * 覆盖关系只有一个来源：AC 自己写的 verification.commands（S1 的 ac-without-command
 * 就按这个口径拦）。命令在清单里只说明「它被批准执行」，不说明「它证明哪一条」。
 * 把权限当证明的后果不是「可能误判」，而是稳定误判：只读命令永远被授权，于是永远通过（G44）。
 */
function commandProves(command, criterion, allowedCommands) {
  if (!commandAuthorized(command, allowedCommands)) return false
  return commandCoveredBy(list(criterion?.verification?.commands), command)
}

/** 命令不被这条 AC 声明时的说明：要让人知道该改哪一边，而不是只被告知「不行」。 */
function notDeclaredReason(kind, command, criterion) {
  const declared = list(criterion?.verification?.commands).map(text).filter(Boolean)
  return kind + '不是这条验收标准声明的命令：' + command
    + '（AC 声明的命令：' + (declared.length ? declared.join('、') : '（没写）') + '）'
    + '。覆盖关系只看 AC 侧的 verification.commands：在清单里只说明它能执行，不说明它证明哪一条。'
}

/** 命令的第一个 token：体检用它判断「这条命令靠哪个可执行体跑」。 */
const firstToken = (command) => {
  const match = /^("[^"]*"|'[^']*'|\S+)/u.exec(String(command ?? '').trim())
  return match ? match[1].replace(/^["']|["']$/gu, '') : ''
}

const PREPARATION_HEADS = new Set(['mkdir', 'md', 'touch', 'rmdir', 'rm', 'del', 'cp', 'mv',
  'chmod', 'chown', 'export', 'set', 'unset', 'cd', 'source'])
const PREPARATION_GIT = new Set(['init', 'add', 'commit', 'checkout', 'reset'])
const PREPARATION_STASH = new Set(['push', 'save', 'pop', 'apply', 'drop', 'clear', 'branch', 'store', 'create'])
// 仅接受静态文件目标紧跟在 > / >> 后。目标后的额外参数、管道或动态展开留给原切段器。
const ECHO_OUTPUT_TARGET = /^>>?[ \t]*(?:"(?:[^"$\u0000-\u001f`%!\\]|\\[^"$\u0000-\u001f`%!])+"|'[^'\u0000-\u001f%!]+'|[^ \u0000-\u001f<>&|;`$(){}"'%!*?\[\]\\#^~]+)(?=[ \t]*(?:&&|$))/u

function preparationHead(segment) {
  const match = /^(?:"([A-Za-z]+)"|'([A-Za-z]+)'|([A-Za-z]+))(?=[ \t]|$)/u.exec(segment.base)
  return match ? (match[1] ?? match[2] ?? match[3]).toLowerCase() : ''
}

function preparationSegment(segment) {
  const head = preparationHead(segment)
  if (PREPARATION_HEADS.has(head)) return true
  if (head !== 'git') return false
  const [subcommand, ...args] = segment.baseEffective.split(/[ \t]+/u).slice(1)
  if (PREPARATION_GIT.has(subcommand)) return true
  if (subcommand === 'stash') return !args.length || PREPARATION_STASH.has(args[0])
  if (subcommand !== 'config') return false
  // git config 也能查询。只认明确的写入选项、写入子命令及旧式 key value。
  const rest = args.filter((arg) => !['--local', '--global', '--system', '--worktree'].includes(arg))
  if (['--add', '--replace-all', '--unset', '--unset-all', '--rename-section', '--remove-section', '--edit', '-e',
    'set', 'unset', 'rename-section', 'remove-section', 'edit'].includes(rest[0])) return true
  return /^(?:git|"git"|'git')[ \t]+config[ \t]+(?:(?:--local|--global|--system|--worktree)[ \t]+)*[A-Za-z][\w-]*\.[\w.-]+[ \t]+[^ \t#-]/u.test(segment.base)
}

/** 只排除可确认的纯准备命令。未知命令仍按既有授权与 AC 覆盖规则核验。 */
export function evidenceSignalOf(command) {
  const original = scopeEntryCommand(command)
  let candidate = original
  const redirectedEchoes = new Set()
  let chain = splitCommandChain(candidate)
  // 普通写盘重定向被执行侧切段器拒绝。只在证据信号的判定副本里逐个消去已确认的 echo 写入，
  // 再复用切段器识别整链。原命令和独立授权守卫仍看到未改动的输入。
  while (!chain.ok && chain.code === 'redirect' && !redirectedEchoes.has(chain.segment)) {
    const prefix = candidate.slice(0, chain.at)
    const before = splitCommandChain(prefix)
    if (!before.ok || preparationHead(before.segments.at(-1)) !== 'echo') break
    // 紧贴 > 的数字可能是文件描述符。只接受常见的 stdout 写入形式。
    if (/(?:^|[ \t])\d+$/u.test(prefix)) break
    const target = ECHO_OUTPUT_TARGET.exec(candidate.slice(chain.at))
    if (!target) break
    redirectedEchoes.add(chain.segment)
    candidate = prefix + candidate.slice(chain.at + target[0].length)
    chain = splitCommandChain(candidate)
  }
  if (!chain.ok || !chain.segments.every((segment, index) => redirectedEchoes.has(index) || preparationSegment(segment))) {
    return { ok: true }
  }
  return { ok: false, code: 'no-evidence-signal', reason: '命令仅包含准备步骤，不能作为验收证据：' + text(command) }
}

const scopeCommandDir = (entry) => normalizeScopeDir((SCOPE_DIR_SUFFIX.exec(entry) ?? [])[1] ?? '.')

function commandCoveredInScopeDir(commands, command) {
  const dir = scopeCommandDir(command)
  return dir !== null && commandCoveredBy(commands.filter((entry) => scopeCommandDir(entry) === dir), command)
}

// G41 核对的是补录项是否保留。准备命令也须留在原批准目录；对写入形式仅认清单原文或既有覆盖。
function preparationRetainedInScope(commands, command) {
  const dir = scopeCommandDir(command)
  if (dir === null) return false
  const sameDir = commands.filter((entry) => scopeCommandDir(entry) === dir)
  return sameDir.some((entry) => scopeEntryCommand(entry) === scopeEntryCommand(command)) || commandCoveredBy(sameDir, command)
}

// 脚本体里点名的路径，返回第一个查不到的（都查得到返回空串）。
// 只解析第一段命令：追 && 链、展开环境变量、递归子脚本等于重写一个 shell，
// 边界比覆盖重要——这里多猜一层，就多一类「正确命令被判错」的误报。
// 首个 token 不是登记的解释器就整个跳过：`vitest run user` 的参数是筛选器不是路径。
const SCRIPT_INTERPRETERS = new Set(['node', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'bunx', 'deno', 'tsx', 'ts-node', 'tsc', 'python', 'python3', 'py', 'bash', 'sh', 'pwsh', 'powershell', 'php', 'ruby', 'perl', 'go', 'cargo', 'make', 'dotnet', 'java', 'mvn', 'gradle', 'eslint', 'prettier'])
// 首参数是子命令/目标名而不是文件的工具：`cargo build` 的 build 要在 cargo 的子命令里
// 找，不在仓库里找；`npx jest --config jest.config.js` 的 jest 同理。
const SUBCOMMAND_TOOLS = new Set(['npm', 'npx', 'pnpm', 'yarn', 'bun', 'bunx', 'deno', 'go', 'cargo', 'make', 'dotnet', 'java', 'mvn', 'gradle'])
function missingScriptPath(body, hasPath, dir) {
  const first = String(body ?? '').split('&&')[0].trim()
  if (!first) return ''
  const tokens = first.split(/\s+/u).filter(Boolean)
  if (!tokens.length) return ''
  const tool = executableName(tokens[0])
  if (!SCRIPT_INTERPRETERS.has(tool)) return ''
  // 首参数的语义按工具分两类，混着判会各错一边：
  // - 语句解释器与检查器（node、tsc、eslint、python……）的首参数就是它要执行/检查的
  //   文件，必须核——这正是一条「脚本名对得上、文件没了」的命令坏掉的地方。
  // - 包管理器与构建器（npm、cargo、make……）的首参数是子命令或目标名（`tsc` vs
  //   `cargo build`），不是路径；跳过它，核后面的操作数。
  // 两者都只认「像路径的」参数：带分隔符或扩展名。`node .` `eslint --fix src` 里的
  // 目录不在核对范围——那是运行期解析的事，静态体检多猜一层就多一类误报。
  const args = tokens.slice(1).map((token) => token.replace(/^["']|["']$/gu, ''))
  const start = SUBCOMMAND_TOOLS.has(tool) ? args.findIndex((arg) => !arg.startsWith('-')) + 1 : 0
  for (const raw of args.slice(Math.max(0, start))) {
    // 开关、环境变量、通配符、URL、`--flag=value` 都不是「一个该在的路径」。
    if (!raw || raw.startsWith('-') || raw.startsWith('$')) continue
    if (/[*?[\]{}~=$]/u.test(raw)) continue
    // Go 的包模式（`go build ./...`）：省略号是模式不是文件名。
    if (raw.includes('...')) continue
    if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(raw)) continue
    if (!/[\\/]|\.[A-Za-z0-9]{1,8}$/u.test(raw)) continue
    if (/^\.{1,2}\/?$/u.test(raw)) continue
    if (!hasPath(raw, dir)) return raw
  }
  return ''
}

/**
 * 正文里的布局措辞只用来在 S1 提醒人，不参与任何判定。
 *
 * 原来的做法是「when / then 出现 width、align 就强制把 method 改判成 visual」，
 * 于是一条「接口返回体包含 width 字段」这种与界面无关的验收被塞进视觉通道，
 * 永远拿不到像素证据，门禁卡死。方法由 AC 自己的 verification.method 声明决定。
 */
function needsMeasurements(criterion) {
  return /宽度|等宽|同宽|对齐|齐平|左右边界|边缘一致|\bwidth\b|\balign(?:ed|ment)?\b|\bsame[ -]width\b|\bequal[ -]width\b/i.test(
    [criterion?.when, criterion?.then].filter((value) => typeof value === 'string').join(' '),
  )
}

/** Preserve one entry per declared criterion: malformed or duplicate IDs stay visible. */
export function normalizeCriteria(criteria) {
  return list(criteria).map((entry) => {
    const source = object(entry) ? entry : {}
    const verification = object(source.verification) ? source.verification : {}
    // 方法只认声明：缺失就留空，不替人猜。criterionGaps 会把缺声明报成 ac-without-method
    // 硬阻塞，账本据此记「未覆盖」——静默降级成 manual 会让缺口在账本上消失。
    const method = METHODS.has(verification.method) ? verification.method : ''
    // 证据由哪条命令产出，声明在验收标准自己身上：让命令反过来声称
    // 「我能测 AC-1…AC-12」等于让被测方给自己判卷，写几个 id 就能显示全覆盖。
    const commands = [...new Set(list(verification.commands).map((item) => text(item)).filter(Boolean))].slice(0, 20)
    // 文件侧与命令侧对称：这条验收标准要改哪些文件，由它自己声明。
    // 只靠 procedure 的自然语言反推会漏抽，而漏抽的代价是那个文件进不了清单、写盘被拒。
    const files = [...new Set(list(verification.files).map((item) => text(item)).filter(Boolean))].slice(0, 20)
    const normalized = {
      id: text(source.id),
      when: typeof source.when === 'string' ? source.when : '',
      then: typeof source.then === 'string' ? source.then : '',
      verification: {
        method,
        procedure: text(verification.procedure),
        ...(commands.length ? { commands } : {}),
        ...(files.length ? { files } : {}),
      },
    }
    if (method === 'visual') {
      normalized.verification.tolerancePx = typeof verification.tolerancePx === 'number'
        && Number.isFinite(verification.tolerancePx) && verification.tolerancePx >= 0
        ? verification.tolerancePx : 1
    }
    return normalized
  })
}

/**
 * 一条验收标准能不能在 S4 被核对。
 *
 * 这是「可核对」的唯一判定：S1 交件、自动确认复核、冻结前重算、S4 账本都调它。
 * 只读原始字段，不读 normalizeCriteria 的结果：判定必须发生在规范化之前，
 * 否则「规范化时补一句 procedure」会让「缺 procedure」变成「填全了」，S1 又回到「什么都合格」。
 *
 * 返回逐项缺口而不是一句布尔：调用方要能点名「哪条 AC、缺在哪个字段」，
 * 用户才对得上号，Agent 也才改得动。
 */
export function criterionGaps(entry, index = 0) {
  const source = object(entry) ? entry : {}
  const verification = object(source.verification) ? source.verification : {}
  const id = text(source.id)
  const label = id || ('第 ' + (index + 1) + ' 条')
  const path = (field) => 'acceptance_criteria[' + index + '].' + field
  const gaps = []
  if (!id) gaps.push({ code: 'missing-id', ac: '', label, path: path('id'), message: label + ' 没有 id：S4 无法把执行证据关联到它，它永远是未覆盖。' })
  // 空白字符串与缺失是同一件事：`"   "` 在界面上看起来「填了」，在账本里等于没写。
  if (!text(source.when)) gaps.push({ code: 'ac-without-when', ac: id, label, path: path('when'), message: label + ' 没有写触发条件（when）：S4 不知道在什么情况下执行这条验收，账本只能记未覆盖。' })
  if (!text(source.then)) gaps.push({ code: 'ac-without-then', ac: id, label, path: path('then'), message: label + ' 没有写预期结果（then）：S4 不知道看到什么算通过，账本只能记未覆盖。' })
  if (!METHODS.has(verification.method)) gaps.push({ code: 'ac-without-method', ac: id, label, path: path('verification.method'), message: label + ' 没有声明 verification.method（unit / integration / visual / manual）。' })
  // 方法都没声明时不重复报步骤：那时该补的是方法，补了步骤也还是不知道该交什么证据。
  if (METHODS.has(verification.method) && !text(verification.procedure)) gaps.push({ code: 'ac-without-procedure', ac: id, label, path: path('verification.procedure'), message: label + ' 没有声明 verification.procedure：请写明具体核验步骤。' })
  return gaps
}

/**
 * S1 冻结前的验收方案体检。
 *
 * 验收账本只在 S4 才发现「方法与证据不匹配」——那时候开发做完、评审过了，用户只能
 * 带缺口结项或整轮退回。能在 S1 静态确认的矛盾（id 缺失或重复）直接拒绝；只能推断的
 * 风险（声明要跑测试却没有测试命令、集成验收却没有测试文件、视觉验收没写怎么测）
 * 不拦截，但必须让用户在批准 scope 前看见并明确接受。
 */
const TEST_FILE = /(?:^|\/)(?:[^/]*\.(?:test|spec)\.[^/]*|__tests__\/|tests?\/)/i
// 测试命令识别由解释器登记表派生（lib/ecosystems.js 的 TEST_COMMAND）：新增生态只改那一处，
// 不会再出现「登记了 php 却漏了 phpunit」这种只漏一行的缺口。
const MEASURE_HINT = /getBoundingClientRect|测量|实测|左右边界|左右边缘|像素|\bpx\b|measure/i
// 验证步骤里点名的文件（带目录的相对路径，例如 test/fixtures/session.ts）。
const PATH_HINT = /[A-Za-z0-9_@.-]+(?:\/[A-Za-z0-9_@.-]+)+\.[A-Za-z0-9]+/g
// 只读核对与改动在同一句话里长得几乎一样：「运行 npm test 并检查 test/x.test.js」与
// 「先改 test/fixtures/session.ts，再跑 npm test」。区分它们不能靠文件名（测试文件同样会被改），
// 只能靠这个分句里的动词。漏判的代价是把只读核对当成要扩权（G62 就是被这条逼出来的），
// 误判的代价只是多问一句——所以这里宁可收窄到「明确的变更动词」。
const CHANGE_VERB = /改|重写|更新|新增|添加|创建|补充|补进|调整|移动|删除|移除|重命名|替换|写入|覆盖|\badd\b|\bupdate\b|\bedit\b|\bmodify\b|\bcreate\b|\bremove\b|\bdelete\b|\brename\b|\bmove\b|\bwrite\b|\brewrite\b|\bpatch\b|\binsert\b|\bappend\b|\breplace\b|\brefactor\b/iu
// 「不改动 test/fixtures/」「无需修改 src/a.ts」说的是别动它，不是要动它。
const NOT_CHANGE = /不改|不动|无需改|无需修改|不用改|不用修改|勿改|别改/u
// 执行类动词：出现在路径附近时，说明这个路径是被跑、被检查的对象，不是要改的目标（G69）。
// 「用 node scripts/x.mjs 重打」里的脚本是工具；只有「把 scripts/x.mjs 改成…」才是要改它。
// 只收明确的执行动词，不用裸「用」——验证步骤里「用户点击」太常见，裸字会把判定带偏。
const EXEC_VERB = /跑|执行|运行|调用|检查|核对|查看|读取|打印|重打|重跑|复跑|用\s*[A-Za-z0-9_./-]/gu
const CLAUSE_SPLIT = /[。；;，,、\n]+/u

/**
 * 把验证步骤切成「一句一个动作」。
 * 只按标点切，不解析语义：路径里的 `/` 与 `.` 必须留在分句内，所以不能用句点切。
 */
function procedureClauses(procedure) {
  return String(procedure ?? '').split(CLAUSE_SPLIT).map((part) => part.trim()).filter(Boolean)
}

function scopeCovers(files, target) {
  const want = target.toLowerCase()
  return files.some((file) => {
    const have = file.toLowerCase().replace(/\/+$/, '')
    return have === want || want.startsWith(have + '/')
  })
}

/**
 * 验证步骤里点名要改、但冻结范围里没有的文件。
 * 这是 S1 唯一能静态抓到的「scope 与验证方案不相容」：AC 写着要动跨模块夹具，
 * 文件清单却只有主机测试——评审时才发现，只能整轮退回重来。
 *
 * 只看 procedure，且只收含变更动词的分句（G62）。以前把 when / then 一起拼进来、
 * 见到路径就算缺口，于是「运行 npm test 并检查 test/slugify.test.js」被判成要改测试文件；
 * 而 S1 的缺口会直接退回提交，Agent 面前只剩「把测试文件塞进 files_expected_to_change」
 * 一条路——为了过体检而扩大写权限，和 scope 的用意正好相反。when / then 是行为描述
 * （给定…则…），里面出现的路径几乎不可能是要改的文件，本来就不该参与这条判定。
 */
/**
 * 分句里离这个位置最近的动词是「要改」还是「要跑」。
 *
 * G69：以前只判「这个分句里有没有变更动词」，于是
 * 「改了 lib 模块之后先用 node scripts/stamp-revisions.mjs 重打模块指纹」
 * 被判成要改那个脚本——脚本只是被用来核对结果。
 * 归属看距离：路径前后哪个动词更近，就算哪个。
 */
function nearestVerbKind(clause, index) {
  let best = null
  const verbs = [
    { kind: 'change', re: new RegExp(CHANGE_VERB.source, 'giu') },
    { kind: 'exec', re: EXEC_VERB },
  ]
  for (const verb of verbs) {
    verb.re.lastIndex = 0
    for (const hit of clause.matchAll(verb.re)) {
      const start = hit.index ?? 0
      const end = start + hit[0].length
      const distance = index < start ? start - index : index > end ? index - end : 0
      if (!best || distance < best.distance) best = { kind: verb.kind, distance }
    }
  }
  return best?.kind ?? null
}

function procedureOutsideScope(item, files) {
  const found = new Map()
  for (const clause of procedureClauses(item.verification.procedure)) {
    if (NOT_CHANGE.test(clause)) continue
    for (const hit of clause.matchAll(PATH_HINT)) {
      const path = hit[0]
      if (scopeCovers(files, path)) continue
      // 只收「最近动词是要改」的路径：这一步比「分句里有改字」更接近用户的原意。
      if (nearestVerbKind(clause, hit.index ?? 0) !== 'change') continue
      if (!found.has(path)) found.set(path, clause)
    }
  }
  return [...found].map(([path, clause]) => ({ path, clause }))
}

/**
 * 两个路径说的是不是同一个目标（R13）。
 *
 * 只做「相等或一方包含另一方」的判断：`src/a.js` 与 `./src/a.js` 是同一个文件，
 * `src` 与 `src/a.js` 也算（procedure 里常写成目录）。不做大小写归一之外的模糊匹配——
 * 猜错一次，补录就凭一条不相干的 AC 过关了。
 */
export function sameScopeTarget(left, right) {
  const a = text(left).replace(/^(\.\/)+/u, '').toLowerCase()
  const b = text(right).replace(/^(\.\/)+/u, '').toLowerCase()
  if (!a || !b) return false
  return a === b || scopeCovers([a], b) || scopeCovers([b], a)
}

/**
 * 哪些验收标准的验证步骤为这些文件作证（R13）。
 *
 * 补录文件是「扩大 Agent 能改的范围」的一条路，和命令补录一样必须能回答「凭什么」。
 * 命令侧的举证是 AC 的 verification.commands 引用了这条命令；文件侧的对应物就是
 * AC 的 verification.procedure 里写着要改这个文件——判定直接复用 procedureOutsideScope，
 * 不另造一套匹配规则。同一句话在两处被解释成两个答案，就是下一次「S1 体检说没事、
 * S3 评审说有鬼」。
 *
 * 返回的 acs 由系统自己算，不采信调用方自报：让申请方自己列「我能测 AC-1…AC-12」，
 * 等于让被测方给自己判卷，写几个 id 就能显示全覆盖。
 *
 * @returns {{ attested: {file: string, acs: string[]}[], unattested: string[] }}
 */
export function fileAttestationOf(criteria, files) {
  const wanted = list(files).map(text).filter(Boolean)
  const attested = []
  const unattested = []
  for (const file of wanted) {
    const acs = []
    for (const item of list(criteria)) {
      if (!object(item)) continue
      const id = text(item.id)
      if (!id || acs.includes(id)) continue
      // 两条线索：验收标准显式声明要改它（结构化，与 commands 对称），或者验证步骤里写着要改它（自然语言，会漏）。
      const declared = list(item.verification?.files).map(text).some((entry) => entry && sameScopeTarget(entry, file))
      if (declared) { acs.push(id); continue }
      const hits = procedureOutsideScope({ verification: { procedure: text(item.verification?.procedure) } }, [])
      if (hits.some((hit) => sameScopeTarget(hit.path, file))) acs.push(id)
    }
    if (acs.length) attested.push({ file, acs })
    else unattested.push(file)
  }
  return { attested, unattested }
}

/**
 * 清单里哪些条目答不上「为哪条验收标准服务」。
 *
 * 刻意不做成 risks：S1 的 risks 是「批准前必须二选一」的清单（接受缺口，或者退回去改），
 * 而「这条文件/命令没人认领」不需要用户拍板——用户核的是功能，这件事该由 Agent 自己改。
 * 所以结论交回 Agent（见 lib/index.js 的 ownershipLines），界面上只做归属陈列。
 *
 * @returns {{ orphanFiles: string[], idleCommands: string[] }}
 */
export function scopeOwnership(criteria, files, commands) {
  const items = list(criteria)
  const fileList = list(files).map(text).filter(Boolean)
  const commandList = list(commands).map(text).filter(Boolean)
  const { unattested } = fileAttestationOf(items, fileList)
  // 测试文件豁免：它是验收标准的执行载体，被 verification.commands 引用就已经说明用途了，
  // 再要求它单独挂一条验收标准，只是让清单读起来更长，不会让任何一条授权更清楚。
  const orphanFiles = unattested.filter((file) => !TEST_FILE.test(file))
  const referenced = []
  for (const item of items) {
    for (const command of list(item.verification?.commands ?? item.commands)) {
      const label = text(command)
      if (label) referenced.push(label)
    }
  }
  const idleCommands = commandList.filter((command) => !commandCoveredBy(referenced, command))
  return { orphanFiles, idleCommands }
}

/**
 * S1 的必答面。
 *
 * 「Agent 偷懒没问」不能等交件时才发现：那时它已经把清单编好了，拦下来只是让它改一遍措辞。
 * 所以这份清单要在问之前就交到它手里——每一项都是一道该问用户的问题，由它组织成
 * flowgate_ask 一道一道问，用户点选或打字答。topic 标的就是它问的是哪一项，
 * 交件时据此判断必答面有没有被漏掉。
 */
export const S1_INTAKE = Object.freeze([
  { key: 'goal', label: '目标与成功标准', hint: '这次要达成什么，做成什么样算成功' },
  { key: 'not_doing', label: '明确不做什么', hint: '范围边界：这次不碰的东西，免得范围悄悄长出去' },
  { key: 'done', label: '怎么算做完', hint: '验收口径：拿什么证明它做完了，谁来验' },
  { key: 'commands', label: '命令与文件从哪来', hint: '要跑的命令、要改的文件，以及为什么是这些' },
  { key: 'boundary', label: '边界与失败后果', hint: '出错时会发生什么，谁受影响，能不能回退' },
  { key: 'external', label: '外部依赖与权限', hint: '依赖的服务、数据、账号与权限，缺了会怎样' },
])

export const S1_INTAKE_KEYS = Object.freeze(S1_INTAKE.map((item) => item.key))

/**
 * 必答面问到哪了。
 *
 * 只认 topic：一道题标了哪一项就算问过哪一项，没标的一律不算——「问了很多问题」
 * 不等于「问到了该问的」，两者混在一起，交件时的拦就没有意义了。
 */
export function intakeCoverage(answered) {
  const seen = new Set((Array.isArray(answered) ? answered : [])
    .map((entry) => (object(entry) ? entry.topic : null))
    .filter((key) => S1_INTAKE_KEYS.includes(key)))
  return {
    asked: S1_INTAKE.filter((item) => seen.has(item.key)),
    missing: S1_INTAKE.filter((item) => !seen.has(item.key)),
  }
}

/** 各出口使用交件时保存的覆盖和假设，以及该文档的批准记录。 */
export function alignmentOf(flow) {
  const doc = flow?.doc
  if (!doc?.intake) return null
  return {
    assumptions: doc.grill.assumptions,
    intake: doc.intake,
    decisionCount: doc.grill.decisions.length,
    approval: doc.decision?.kind === 'approve' && ['auto', 'user'].includes(doc.decision.by)
      && typeof doc.decision.at === 'string' && doc.decision.at.trim()
      ? { by: doc.decision.by, at: doc.decision.at }
      : null,
  }
}

/**
 * S1 提交对齐确认前的追问体检。
 *
 * 「问得更深」不能只写在提示词里：Agent 想说「差不多了」的时候，没有任何东西拦得住。
 * 这里把三份清单变成提交的必要条件——决策与假设同时为空说明根本没澄清过，直接拒绝提交；
 * 未决问题非空则是另一种情况：用户明确说过「先不定」，那不是 Agent 偷懒，
 * 而是「还没定」本身要有个去处，所以单独返回 deferred，由交件方退回要求再问一次，
 * 而不是当成错误。
 */
export function grillReadiness(decisions, assumptions, openQuestions, { requireClarification = true } = {}) {
  const blockers = []
  const deferred = []
  const decisionProblems = []
  const decisionList = list(decisions).map((entry, index) => {
    const source = object(entry) ? entry : {}
    const decision = { question: text(source.question), answer: text(source.answer) }
    const missing = Object.keys(decision).filter((key) => !decision[key])
    const hasExtraFields = Object.keys(source).some((key) => !Object.hasOwn(decision, key))
    if (missing.length || hasExtraFields) {
      const details = []
      if (missing.length) details.push('缺 ' + missing.join('、') + ' 或字段不是非空字符串')
      if (hasExtraFields) details.push('包含额外字段')
      decisionProblems.push('第 ' + (index + 1) + ' 条' + details.join('，'))
    }
    return decision
  })
  const stringList = (key, values) => {
    const entries = list(values)
    const invalid = entries.flatMap((entry, index) => typeof entry === 'string' ? [] : [index + 1])
    if (invalid.length) {
      blockers.push({
        code: 'non-string-clarification',
        message: key + ' 只接受字符串数组：第 ' + invalid.slice(0, 3).join('、') + ' 条不是字符串'
          + (invalid.length > 3 ? '，另有 ' + (invalid.length - 3) + ' 条' : '')
          + '。每项写成一句字符串。',
      })
    }
    return entries.map(text).filter(Boolean)
  }
  const assumptionList = stringList('assumptions', assumptions)
  const beforeOpen = blockers.length
  const openList = stringList('open_questions', openQuestions)
  const openHasShapeError = blockers.length !== beforeOpen

  if (list(openQuestions).length && !openHasShapeError) {
    // 数量不在这里拼：组装层要按真实的 open_questions 条数报一次，
    // 这里再写一遍前缀，主回执与退回明细就会各带一遍（FG-18 的重复前缀）。
    deferred.push({
      code: 'open-questions-remain',
      message: '未决问题还没定下来：' + openList.join('；')
        + '。再问一次——这一项不定，流程就停在这。',
    })
  }
  if (decisionProblems.length) {
    blockers.push({
      code: 'incomplete-decision',
      message: '已确认决策格式有误（缺 question 或 answer、字段为空或含额外字段）：'
        + decisionProblems.slice(0, 3).join('；')
        + (decisionProblems.length > 3 ? '；另有 ' + (decisionProblems.length - 3) + ' 条' : '')
        + "。每条写成 {question: '…', answer: '…'}。",
    })
  }
  if (requireClarification && !blockers.length && !decisionList.length && !assumptionList.length) {
    blockers.push({
      code: 'nothing-clarified',
      message: 'decisions 与 assumptions 都是空的：说明这次没有澄清任何东西。'
        + '至少问掉一个关键决策写进 decisions；确实无需追问时，把自行补全的前提写进 assumptions。',
    })
  }
  return { blockers, deferred, decisions: decisionList, assumptions: assumptionList, openQuestions: openList }
}

export const METHOD_LABEL = { unit: '单元测试', integration: '集成测试', visual: '视觉测量', manual: '人工核验' }

function uniqueMethods(items) {
  return [...new Set(items.map((item) => item.verification.method))].map((method) => METHOD_LABEL[method] ?? method).join('、')
}

/**
 * 清单里的命令在当前仓库、当前机器上跑得起来吗。
 *
 * 三件事各查一层：脚本名在不在、脚本本体点名的路径还在不在、可执行体在 PATH 上吗。
 * 抽成独立函数是因为两个调用点必须同源：S1 批准时的体检（scopeReadiness）与增补轮
 * 当场核查（flowgate_supplement）。只在批准时查，用户就得在「接受缺口」和「重写文档」
 * 之间二选一；只在补录时查，批准时又可能放过旧问题。
 *
 * 三类的严重级别由调用方定：S1 体检把它们记成 risks（可接受），增补轮当场拒绝。
 *
 * @param {string[]} commands 命令清单（可带目录后缀）
 * @param {object|null} project projectProfile(cwd) 的结果
 * @param {string[]|null} plannedFiles S1 文件清单，补录入口不传
 * @returns {{code: string, acs: string[], commands: string[], message: string}[]}
 */
export function commandFeasibility(commands, project, plannedFiles = null) {
  const commandList = list(commands).map(text).filter(Boolean)
  const issues = []
  // 「脚本名在不在」与「脚本指向的文件在不在」共用这张表。
  const scripted = []
  if (project && project.hasPackageJson === true) {
    const scripts = object(project.scripts) ? project.scripts : {}
    const readScripts = typeof project.readScripts === 'function' ? project.readScripts : null
    const builtin = new Set(['install', 'i', 'ci', 'exec', 'x', 'dlx', 'create', 'init', 'publish', 'pack', 'link', 'update', 'add', 'remove'])
    const inapplicable = []
    for (const entry of commandList) {
      // 目录后缀说明这条命令在哪个目录跑（`npm run build [packages/web]`）：那个目录的
      // scripts 才是它真正会解析到的东西。只读根 package.json 会把 monorepo 里一条完全
      // 正确的命令判成「脚本不存在」——误报的代价是反复退回 S1，而 Agent 无从反驳。
      const command = scopeEntryCommand(entry)
      if (isBoundedCommandWildcard(stripHarmlessSuffixes(command))) continue
      const dir = normalizeScopeDir((SCOPE_DIR_SUFFIX.exec(entry) ?? [])[1] ?? '.') ?? '.'
      const match = /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?([A-Za-z0-9:_.-]+)\b/.exec(command)
      if (!match) continue
      const name = match[1]
      if (builtin.has(name)) continue
      const table = dir === '.' ? { found: true, scripts } : (readScripts ? readScripts(dir) : null)
      // 子目录里没有 package.json：无从判断这条命令在那里会解析到哪份 scripts，不猜。
      // 误报一条正确命令的代价比漏报高——它会把 Agent 反复退回 S1，而它无从反驳。
      if (!table || !table.found) continue
      if (!Object.prototype.hasOwnProperty.call(table.scripts, name)) {
        inapplicable.push(entry)
        continue
      }
      scripted.push({ command: entry, name, dir, body: table.scripts[name] })
    }
    if (inapplicable.length) {
      issues.push({
        code: 'command-not-applicable',
        acs: [],
        commands: inapplicable,
        message: '这些命令在这个仓库里跑不起来：' + inapplicable.join('、')
          + '（package.json 的 scripts 里没有对应的脚本）。S2 跑构建、S4 跑测试时会直接失败。',
      })
    }
  }
  // 脚本名对上了只证明「这个键存在」，不证明「它指向的东西还在」。
  // `test: "node scripts/run-tests.mjs"`，那个文件被删了或改了名，静态体检全绿，
  // S2 第一次跑才炸——那时 Agent 已经按「这条命令能跑」承诺过 scope 了。
  const hasPath = typeof project?.hasPath === 'function' ? project.hasPath : null
  if (hasPath && scripted.length) {
    const unresolved = []
    for (const entry of scripted) {
      const gone = missingScriptPath(entry.body, hasPath, entry.dir)
      if (gone) unresolved.push({ command: entry.command, name: entry.name, gone })
    }
    if (unresolved.length) {
      issues.push({
        code: 'command-script-unresolved',
        acs: [],
        commands: unresolved.map((item) => item.command),
        message: '这些命令的脚本本体点名的路径在仓库里找不到：'
          + unresolved.map((item) => item.command + '（' + item.name + ' → ' + item.gone + ' 不存在）').join('、')
          + '。脚本名是对的，但真正执行的那一步会当场失败——S2 跑构建、S4 跑测试时会直接报错。'
          + '请核对脚本里的路径，或先把缺的文件补上。',
      })
    }
  }
  // S1 可以批准之后才创建的直接 Node 脚本。这里仅宽限清单逐项声明的文件，
  // 不从目录范围推断，也不把文件清单当成执行授权。补录入口没带文件清单，仍按原规则判断。
  if (hasPath && Array.isArray(plannedFiles)) {
    const planned = new Set(plannedFiles)
    const missing = []
    for (const entry of commandList) {
      const script = localNodeScript(stripHarmlessSuffixes(scopeEntryCommand(entry)))
      const dir = normalizeScopeDir((SCOPE_DIR_SUFFIX.exec(entry) ?? [])[1] ?? '.')
      if (!script || dir === null || hasPath(script.path, dir)) continue
      const path = dir === '.' ? script.path : dir + '/' + script.path
      if (!planned.has(path)) missing.push({ entry, path })
    }
    if (missing.length) {
      issues.push({
        code: 'command-script-unresolved',
        acs: [],
        commands: missing.map(({ entry }) => entry),
        message: '这些 Node 命令点名的脚本目前不存在：'
          + missing.map(({ entry, path }) => entry + '（' + path + '）').join('、')
          + '。请核对脚本路径。确实会新建的脚本，请在 files_expected_to_change 逐项列出，命令仍须单独授权。',
      })
    }
  }
  // 命令里的可执行体必须在这台机器上真的存在：清单写对了、PATH 上没有，S2/S4 照样 127。
  // 直接 Node 脚本的执行需求明确。其他命令仍只核对仓库声明的生态，避免替用户猜环境。
  const resolver = typeof project?.resolveExecutable === 'function' ? project.resolveExecutable : null
  if (project && resolver) {
    const declared = new Set(list(project.ecosystems))
    // 记下「差在哪」：没有这个名字、同名的是文件夹、还是有文件但没有执行位，修法完全不同。
    const missing = []
    // 第二层：工具自己在了，还要看它依赖的解释器在不在（npm 是 node 程序，composer 是 php 程序）。
    const missingDeps = []
    for (const command of commandList) {
      const token = firstToken(command)
      if (!token) continue
      const owners = ecosystemsFor(token)
      if (!owners.length) continue
      const directNode = Array.isArray(plannedFiles) && localNodeScript(stripHarmlessSuffixes(scopeEntryCommand(command)))
      if (!directNode && !owners.some((id) => declared.has(id))) continue
      const resolved = resolver(token)
      if (!resolved.found) {
        if (!missing.some((item) => item.command === command)) {
          missing.push({ command, name: executableName(token), reason: resolved.reason ?? 'missing' })
        }
        continue
      }
      // 候选写法是「任一存在即通过」（python / python3 / py 是同一个东西的三种叫法），
      // 不是「每个都得在」——否则 Windows 上只有 py 启动器的机器会被判成缺依赖。
      const deps = needsOf(token)
      // 没有登记依赖就不查这一层；有依赖时要求候选里至少有一个在。
      const gone = deps.length > 0 && !deps.some((dep) => resolver(dep).found) ? deps : []
      if (gone.length) missingDeps.push({ command, name: executableName(token), deps: gone })
    }
    if (missing.length || missingDeps.length) {
      // 两层分开说：「npm 不在」和「npm 在、但它需要的 node 不在」是完全不同的修法。
      // 第一层再按原因分三种：没有这个名字、同名的是文件夹、有文件但没有执行位。
      const parts = []
      const byReason = new Map([['missing', []], ['directory', []], ['not-executable', []]])
      for (const item of missing) (byReason.get(item.reason) ?? byReason.get('missing')).push(item)
      const namesOf = (items) => [...new Set(items.map((item) => item.name))].join('、')
      const described = {
        missing: (items) => items.map((item) => item.command).join('、') + '（命令本身找不到：' + namesOf(items) + '）',
        directory: (items) => items.map((item) => item.command).join('、') + '（' + namesOf(items) + ' 是个文件夹，不是可执行文件）',
        'not-executable': (items) => items.map((item) => item.command).join('、') + '（' + namesOf(items) + ' 没有执行权限，POSIX 下要 chmod +x）',
      }
      for (const [reason, items] of byReason) if (items.length) parts.push(described[reason](items))
      for (const item of missingDeps) {
        parts.push(item.command + '（' + item.name + ' 在，但它需要的 ' + item.deps.join(' 或 ') + ' 不在）')
      }
      issues.push({
        code: 'command-runtime-missing',
        acs: [],
        commands: [...missing.map((item) => item.command), ...missingDeps.map((item) => item.command)],
        message: '这些命令用到的可执行体在这台机器上找不到：' + parts.join('；')
          + '。清单本身没写错，但当前环境跑不起来——'
          + 'S2 跑构建、S4 跑测试时会直接失败。请把可执行体的绝对路径写进清单，或者先在环境里装好它。',
      })
    }
  }
  return issues
}

/**
 * 一条命令补录进清单之前，先在这个仓库里试一次：跑不起来就别写进去。
 *
 * 与 S1 批准体检共用 commandFeasibility——同一件事两处判，口径必须同源。但它不并进
 * assessCommandSupplement：那个函数同时是「入队」的门槛，而入队只是记账。一条被拒过的
 * 命令不该因为此刻 PATH 里没有 npm 就整条丢掉——用户就再也看不到它、也就没有「补进清单」
 * 这个按钮可点。记账要全，拦住只发生在真的往清单里写的那一刻。
 *
 * project 必须由调用方给（projectProfile(cwd)）：这个模块不认识文件系统，也不想认识。
 * 漏传时直接报错而不是静默跳过——静默跳过等于让有效性这一层凭空消失。
 *
 * @param {string} text 一条命令（可带目录后缀）
 * @param {object} project projectProfile(cwd) 的结果
 * @returns {{code: string, message: string}|null}
 */
export function commandUsableIssue(text, project) {
  if (!object(project)) throw new Error('commandUsableIssue 需要 projectProfile(cwd) 的结果：没有它就只能猜这个仓库能跑什么。')
  const [issue] = commandFeasibility([text], project)
  // 后缀写在这里而不是各个调用点：界面与工具必须说同一句话，否则用户点按钮看到的
  // 与工具报回来的会像两件不同的事。
  return issue ? { code: 'command-unusable', message: issue.message + '（补录当场就核对它在这个仓库里跑不跑得起来，不等批准时才发现。）' } : null
}
/**
 * 「这次不需要验收项」的理由写在 scope.out_of_scope_explicitly 里：
 * 它是 scope 本来就有的字段，会随清单一起冻结、S4 也读得到，不需要为一句理由再改一次对外契约。
 * 认的写法：条目以「不需要验收项 / 不设验收项 / 无需验收项」开头，分隔符后面是理由。
 * 放在这里而不是宿主里：提交时的体检、自动确认前的复核、S4 的账本都要读同一份判定。
 */
// 动词收「不需要 / 不设 / 无需 / 不用 / 不做 / 免 / 无」：它们说的是同一件事，只是措辞不同。
// 只认「验收项」或「验收」后面的内容，避免把「不做数据库迁移」这类正常条目当成豁免声明。
const NO_ACCEPTANCE_HEAD = /^\s*(?:(?:本次|这次|本条|本项目)\s*)?(?:不需要|不设|无需|不用|不做|免|无)\s*验收项?/u
// 分隔符是「标题」与「理由」之间唯一的分界线：冒号（半角 / 全角）、破折号（一个或两个）。
const NO_ACCEPTANCE_SEPARATOR = /^\s*(?:[:：]|—+|–+|-{1,2})\s*/u

/**
 * 「这次不设验收项」的三态判定：absent（没写）、blank（写了标题没写内容）、declared（写了理由）。
 *
 * 以前这里只有一个布尔式的问题——「提取出来的字符串是不是空的」，于是两个方向同时出错：
 *   - 只写标题时（「无需验收项」「不需要验收项：」）正则吃掉前缀后回退到原句，
 *     标题自己成了理由，一条什么都不说的声明被当成「写清了为什么」放行；
 *   - 换个说法时（「这次不需要验收项：…」「无验收项：…」）认不出来，明明写了理由
 *     反而被判成「也没写理由」，用户和 Agent 都不知道该改成什么样。
 * 两个方向是同一个毛病：把「有没有这句话」和「这句话说清了没有」压成了一个布尔。
 *
 * 无分隔符一律算 blank：标题不是理由。宁可让 Agent 补一个冒号，也不让一句空话
 * 换来 S4 一条证据都没有的流程。
 */
export function noAcceptanceDeclarationOf(scope) {
  const entries = Array.isArray(scope?.out_of_scope_explicitly) ? scope.out_of_scope_explicitly : []
  let firstBlank = null
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    if (typeof entry !== 'string' || !NO_ACCEPTANCE_HEAD.test(entry)) continue
    const rest = entry.replace(NO_ACCEPTANCE_HEAD, '')
    const separator = NO_ACCEPTANCE_SEPARATOR.exec(rest)
    // 多条目时取第一条真的写了理由的：Agent 追加一条更完整的说明，不该被前面那条空话挡住。
    if (separator) {
      const reason = rest.slice(separator[0].length).trim()
      if (reason) return { state: 'declared', entry: entry.trim(), index, reason }
    }
    if (!firstBlank) firstBlank = { state: 'blank', entry: entry.trim(), index, reason: '' }
  }
  return firstBlank ?? { state: 'absent', entry: '', index: -1, reason: '' }
}

/** 只要理由本身。空字符串涵盖 absent 与 blank 两种「没有可用的理由」。 */
export function noAcceptanceReasonOf(scope) {
  return noAcceptanceDeclarationOf(scope).reason
}

// FG-05：只识别可枚举的时序陈述。裸「结项」「closure」也可指按钮、字段或功能名。
const CURRENT_FLOW = /(?:本次|此次|当前|本)(?:这条|这次)?(?:的)?(?:工作)?流程|这(?:条|个|次)流程|\b(?:this|(?:the )?current) (?:flow|workflow)\b/iu
const OTHER_FLOW = /(?:另(?:一|外)?(?:条|个)?|其他|历史|旧|示例|待测|夹具|模拟|样例|独立|测试用)(?:的|一条|一个|一轮|测试)*流程|(?:新建|创建|启动|构造|加载)(?:一条|一个|一轮|新的|独立|测试|模拟|临时)*流程|\b(?:another|fixture|historical|mock|sample|separate|test) (?:flow|workflow)\b/iu
const FLOW_NOUN = /(?:流程|\b(?:flow|workflow)\b)/iu
const CLOSURE_TIME = /(?:结项|关单)(?:之后|以后|成功后|完成后|后(?!续))|(?:完成|通过|通过了|签收|结束)\s*(?:S4|最终验收)(?:之后|以后|后(?!续))|\b(?:after|once)\b[^,;]{0,72}\b(?:closed|has ended|has finished|completes S4)\b/iu
const COMPLETED_FLOW = /(?:流程\s*(?:已经|已成功|已)(?:结项|关单)|(?:流程)?结项完成|\b(?:flow|workflow)\s+(?:is|has been)\s+(?:closed|completed)\b)(?:\s*$|[（(：:]|\s*(?:时|以后|之后|后|并|且|，|,))/iu
const FINAL_RESULT = /(?:核验|查验|验证|核对|检查|确认|断言|查看|读取|获取|读回|读到|看到|显示|展示|返回|生成|记录|写入|出现|应有|包含|存在|持有|可读).{0,48}(?:结项方式|结项结果|结项时间|结项回执|结项证据|最终结项状态|终态回执)(?!字段|按钮|入口|标签|标题|文案|说明)|\b(?:assert|verify|read|shows?|returns?|contains?)\b.{0,60}\b(?:closure evidence|closure kind|terminal result)\b/iu
const FINAL_VALUE = /(?:\b(?:terminal|closure(?:\.kind)?)\b|结项状态|结项方式)\s*(?:["']?(?:\s*(?:={1,3}|:|：|为|是|等于|变为|显示为|返回))\s*)["']?\s*(?:\b(?:passed|skipped|timed_out|accepted_with_gaps|cancelled)\b|已结项|已完成|通过结项|带缺口结项)/iu

// 结项前的缺省值、缺失或禁用状态本身可以核验。
const PRE_CLOSURE_RESULT = /(?:未结项|尚未结项|结项前|结项之前|尚未生成|未生成|尚未写入|未写入|不可用|禁用|隐藏|不(?:应)?(?:存在|显示|返回|展示|可见|可读)|为空|\b(?:pending|null|undefined|unavailable|disabled|hidden|absent)\b)/iu

function closureDependencyOf(criterion) {
  const fields = [
    ['when', criterion.when], ['then', criterion.then], ['verification.procedure', criterion.verification.procedure],
  ]
  const clauses = fields.flatMap(([field, value]) => text(value).replace(/\x60/gu, '')
    .split(/[，,；;。！？!?\n]|\.\s+/u).filter(Boolean).map((clause) => ({ field, clause })))
  const otherFlow = clauses.some(({ clause }) => OTHER_FLOW.test(clause))
  const currentFlow = clauses.some(({ clause }) => CURRENT_FLOW.test(clause) && !OTHER_FLOW.test(clause))
  const dependency = clauses.find(({ field, clause }) => {
    if (OTHER_FLOW.test(clause)) return false
    const namedCurrent = CURRENT_FLOW.test(clause)
    if (otherFlow && !namedCurrent) return false
    const scopedToCurrent = namedCurrent || currentFlow
    if ((scopedToCurrent || field === 'when') && CLOSURE_TIME.test(clause)) return true
    if ((scopedToCurrent || field === 'when' || FLOW_NOUN.test(clause)) && COMPLETED_FLOW.test(clause)) return true
    if (!scopedToCurrent) return false
    if (FINAL_VALUE.test(clause)) return true
    return field !== 'when' && FINAL_RESULT.test(clause) && !PRE_CLOSURE_RESULT.test(clause)
  })
  if (!dependency) return null
  return {
    field: dependency.field,
    reason: '这条验收标准依赖本流程结项后的状态或证据。S4 必须在结项前完成，请改为核验结项前可观测的结果，或用独立测试流程验证结项行为。',
  }
}

export function scopeReadiness(criteria, commands, files, options = {}) {
  const items = normalizeCriteria(criteria)
  const commandList = list(commands).map(text).filter(Boolean)
  const fileList = list(files).map(text).filter(Boolean)
  const blockers = []
  const notes = []
  // 验收要求写进了功能描述、acceptance_criteria 却是空的：这不是「没有验收项」，是填错了位置。
  // 以前这里一条都不报，自动确认会照放行，用户批准前看到的清单是空白。
  // 三态判定只有一处来源：调用方传 declaration（能区分「没写」与「写了标题没写内容」）。
  const declaration = object(options.noAcceptanceDeclaration)
    ? options.noAcceptanceDeclaration
    : { state: 'absent', reason: '', entry: '', index: -1 }
  const noAcceptanceReason = declaration.state === 'declared' ? text(declaration.reason) : ''
  // 「一条验收标准都没有」要不要拦，取决于这一步是不是在替用户拍板。
  // 提交与自动确认两条路要拦（ENFORCE）；冻结那一刻的重算不拦——那时清单早就定下、
  // 理由也已经写进确认文档，重算再拦一次只会让「写了理由」的流程永远批不下来。
  const declareAcceptance = options.enforceAcceptanceDeclaration === true
  const featureList = list(options.features).filter((feature) => feature && typeof feature === 'object')
  const ids = new Map()
  for (const item of items) {
    if (!item.id) {
      blockers.push({ code: 'missing-id', message: '有一条验收标准没有 id：S4 无法把执行证据关联到它，它永远是未覆盖。' })
      continue
    }
    ids.set(item.id, (ids.get(item.id) || 0) + 1)
  }
  for (const [id, count] of ids) {
    if (count > 1) blockers.push({ code: 'duplicate-id', id, message: '验收标准 id 重复：' + id + '（' + count + ' 条），S4 无法唯一关联执行证据。' })
  }
  if (!items.length) {
    // 功能描述里带着验收口吻，说明验收要求被写错了位置：它该逐条进 acceptance_criteria。
    const ACCEPTANCE_HINT = /AC[-_]?\d|验收|断言|退出码|测试通过|跑绿|全绿/
    const carrying = featureList.filter((feature) => ACCEPTANCE_HINT.test(text(feature.what) + ' ' + text(feature.done_when)))
    if (declareAcceptance && carrying.length) {
      blockers.push({
        code: 'feature-carries-acceptance',
        features: carrying.map((feature) => text(feature.id) || '（无 id）'),
        message: '验收要求写在了功能描述里，acceptance_criteria 却是空的：'
          + carrying.map((feature) => (text(feature.id) || '（无 id）') + '（' + text(feature.what) + '）').join('、')
          + ' 的说明里带着验收口吻，却一条验收标准都没列。请把这些要求逐条搬进 acceptance_criteria（每条带 id、when、then、verification）：'
          + '留在功能描述里，S4 收不到任何证据，用户批准前看到的清单会是空白。',
      })
    }
    if (declareAcceptance && !noAcceptanceReason) {
      blockers.push({
        code: 'no-ac-without-reason',
        // 状态一并给出：界面与工具要能说清「没写」和「写了标题没写内容」的差别，
        // 因为这两种情况的补法完全不同——一个要从无到有，一个只要在标题后面补一句。
        state: declaration.state,
        fields: [declaration.state === 'blank'
          ? 'out_of_scope_explicitly[' + declaration.index + ']'
          : 'out_of_scope_explicitly'],
        message: declaration.state === 'blank'
          ? '这份 scope 一条验收标准都没有，声明「不设验收项」的那一条只写了标题、没写理由（out_of_scope_explicitly['
            + declaration.index + ']：' + declaration.entry + '）：标题本身不是理由。'
            + '请把理由写在分隔符后面，例如「不需要验收项：这次只改文档，没有可执行行为」。'
            + 'S4 不会产出任何验收证据，用户批准前要看到为什么这次可以没有。'
          : '这份 scope 一条验收标准都没有，也没有写不需要验收项的理由：'
            + (carrying.length ? '先把上面那些写在功能描述里的验收要求搬进 acceptance_criteria；' : '要么逐条写 acceptance_criteria，')
            + '要么在 scope.out_of_scope_explicitly 里加一条以「不需要验收项：」开头的说明，写清这次为什么不需要——这段理由会出现在用户批准前的确认文档里。'
            + '没写理由按缺口拦住：空白清单看起来像「都验过了」，S4 会一条证据都没有。',
      })
    }
  } else if (noAcceptanceReason) {
    notes.push('这份 scope 声明了不需要验收项，但同时也列了 ' + items.length + ' 条验收标准：理由不生效，验收以清单为准。')
  }
  // 一条验收标准「算不算可核对」只有这一个判定：S1 交件、自动确认复核、冻结前重算、
  // S4 账本都调它。以前 when / then 只在 S4 账本里被读，S1 的体检从头到尾没看过它们，
  // 于是缺触发条件或预期结果的条目能一路批到开发，直到收货才被标成未覆盖（G70）。
  const declared = list(criteria)
  const gapRows = items.map((item, index) => ({ item, gaps: criterionGaps(declared[index] ?? item, index) }))
  const rowsWith = (code) => gapRows.filter((row) => row.gaps.some((gap) => gap.code === code))
  const acsOf = (rows) => rows.map((row) => row.item.id || '（无 id）')
  const pathsOf = (rows, code) => rows.flatMap((row) => row.gaps.filter((gap) => gap.code === code).map((gap) => gap.path))
  // 方法缺失是硬阻塞：它决定 S4 要交什么证据。以前这里静默降级成 manual，
  // 等于替用户选了最宽松的一条路；现在要求显式声明，不在正文措辞里猜。
  const missingMethodRows = rowsWith('ac-without-method')
  const missingMethod = acsOf(missingMethodRows)
  if (missingMethod.length) {
    blockers.push({
      code: 'ac-without-method',
      acs: missingMethod,
      fields: pathsOf(missingMethodRows, 'ac-without-method'),
      message: '这些验收标准没有声明 verification.method（unit / integration / visual / manual）：'
        + missingMethod.join('、') + '。方法决定 S4 要交什么证据，系统不会按正文措辞替它猜。',
    })
  }
  // 触发条件与预期结果是「可核对」的骨架：只有方法、没有 when / then 的条目，
  // S4 根本不知道该在什么情况下执行、看到什么算通过。以前这两项只由账本兜底，
  // 结果就是「S1 全绿、S4 一片未覆盖」——用户到收货才知道这条没法验。
  const missingWhenRows = rowsWith('ac-without-when')
  if (missingWhenRows.length) {
    blockers.push({
      code: 'ac-without-when',
      acs: acsOf(missingWhenRows),
      fields: pathsOf(missingWhenRows, 'ac-without-when'),
      message: '这些验收标准没有写触发条件（when）：'
        + missingWhenRows.map((row) => (row.item.id || '（无 id）') + '（' + pathsOf([row], 'ac-without-when')[0] + '）').join('、')
        + '。S4 账本会按「缺少触发条件或预期结果」把它们记成未覆盖；'
        + '请写清「做什么操作」，批准前补齐——现在补只是改一句话，收货时补要整轮退回。',
    })
  }
  const missingThenRows = rowsWith('ac-without-then')
  if (missingThenRows.length) {
    blockers.push({
      code: 'ac-without-then',
      acs: acsOf(missingThenRows),
      fields: pathsOf(missingThenRows, 'ac-without-then'),
      message: '这些验收标准没有写预期结果（then）：'
        + missingThenRows.map((row) => (row.item.id || '（无 id）') + '（' + pathsOf([row], 'ac-without-then')[0] + '）').join('、')
        + '。S4 账本会按「缺少触发条件或预期结果」把它们记成未覆盖；'
        + '请写清「看到什么算通过」，批准前补齐——现在补只是改一句话，收货时补要整轮退回。',
    })
  }
  const idList = (subset) => subset.map((item) => item.id || '（无 id）')
  const missingProcedureRows = rowsWith('ac-without-procedure')
  if (missingProcedureRows.length) {
    const acs = acsOf(missingProcedureRows)
    blockers.push({
      code: 'ac-without-procedure',
      acs,
      fields: pathsOf(missingProcedureRows, 'ac-without-procedure'),
      message: '这些验收标准没有声明 verification.procedure：' + acs.join('、') + '。请写明具体核验步骤。',
    })
  }
  const executable = items.filter((item) => item.verification.method === 'unit' || item.verification.method === 'integration')
  const integration = items.filter((item) => item.verification.method === 'integration')
  const visual = items.filter((item) => item.verification.method === 'visual' && !MEASURE_HINT.test(item.verification.procedure))
  const verificationCommands = executable.flatMap((item) => item.verification.commands)
  const declaredScripts = new Set()
  const testCommands = commandList.filter((command) => {
    const script = localNodeScript(stripHarmlessSuffixes(scopeEntryCommand(command)))
    if (script && verificationCommands.some((declared) => commandCoveredBy([command], declared))) {
      const dir = normalizeScopeDir((SCOPE_DIR_SUFFIX.exec(command) ?? [])[1] ?? '.')
      const file = dir === null ? '' : dir === '.' ? script.path : dir + '/' + script.path
      if (fileList.includes(file)) {
        declaredScripts.add(file)
        return true
      }
    }
    return TEST_COMMAND.test(command)
  })
  const testFiles = fileList.filter((file) => TEST_FILE.test(file) || declaredScripts.has(file))
  const risks = []
  const closureDependent = items.flatMap((item, index) => {
    const dependency = closureDependencyOf(item)
    return dependency ? [{ id: item.id || '（无 id）', path: 'acceptance_criteria[' + index + '].' + dependency.field, reason: dependency.reason }] : []
  })
  if (closureDependent.length) {
    risks.push({
      code: 'closure-dependent-ac',
      acs: closureDependent.map(({ id }) => id),
      fields: closureDependent.map(({ path }) => path),
      message: closureDependent.map(({ id, path }) => id + '（' + path + '）').join('、')
        + '：' + closureDependent[0].reason,
    })
  }
  if (executable.length && !testCommands.length) {
    risks.push({
      code: 'no-test-command',
      acs: idList(executable),
      message: '这些验收标准声明了可执行验证（' + uniqueMethods(executable) + '），但命令清单里没有能识别的测试命令'
        + (commandList.length ? '（现有 ' + commandList.length + ' 条都不是测试命令）' : '（清单为空）')
        + '：S4 默认跑不起来，它们只能记未覆盖。',
    })
  }
  if (integration.length && !testFiles.length) {
    risks.push({
      code: 'integration-without-test-file',
      acs: idList(integration),
      message: '这些验收标准声明用集成测试验证，但文件清单里没有任何测试文件：集成验收通常要改跨模块夹具；夹具若在 scope 外，S3 评审会要求回 S1 调 scope，这一轮就白做了。',
    })
  }
  // 验证步骤点名要改的文件必须在 scope 内：否则 S3 评审会判「范围外发现」，S4 也改不了。
  // 只算含变更动词的分句（G62）：读一个文件来核对结果不是改动范围，不该逼着人扩权。
  const outside = items
    .filter((item) => item.verification.method !== 'manual')
    .map((item) => ({ id: item.id, files: procedureOutsideScope(item, fileList) }))
    .filter((entry) => entry.files.length)
  if (outside.length) {
    risks.push({
      code: 'procedure-file-outside-scope',
      acs: outside.map((entry) => entry.id),
      files: [...new Set(outside.flatMap((entry) => entry.files.map((file) => file.path)))],
      message: '这些验收标准的验证步骤写着要改 scope 之外的文件：'
        + outside.map((entry) => entry.id + ' → ' + entry.files.map((file) => file.path + '（原句「' + file.clause + '」）').join('、')).join('；')
        + '。开发阶段改不了它们，评审也会把相关发现判成范围外。只是读它来核对结果的话，'
        + '把步骤里的「改」「更新」换成「检查」「查看」或「核对」；确实要改，就把文件补进 files_expected_to_change。',
    })
  }
  // G83：结构化的改动文件声明也要与批准清单对账。
  const declaredOutside = items.map(({ id, verification }) => ({
    id,
    files: list(verification.files).filter((file) => !fileList.some((target) => sameScopeTarget(file, target))),
  })).filter(({ files }) => files.length)
  if (declaredOutside.length) {
    risks.push({
      code: 'ac-file-outside-scope',
      acs: declaredOutside.map(({ id }) => id),
      files: [...new Set(declaredOutside.flatMap(({ files }) => files))],
      message: '这些验收标准在 verification.files 中声明了文件清单之外的改动：'
        + declaredOutside.map(({ id, files }) => (id || '（无 id）') + ' → ' + files.join('、')).join('；')
        + '。确实要改的文件请加入 files_expected_to_change，否则请修正验收标准的文件声明。',
    })
  }
  if (visual.length) {
    risks.push({
      code: 'visual-without-measurement',
      acs: idList(visual),
      message: '这些验收标准声明了视觉验收，但 procedure 没写怎么量（getBoundingClientRect / 左右边界 / 像素容差）。'
        + '本系统的自动视觉采集只支持左右边界测量：颜色、字号、间距这类请把 method 改成 manual，并在 procedure 里写清人工核对方式；'
        + '确实要量宽度或对齐的，请写清测量对象与容差。',
    })
  }
  // 正文读起来像视觉结果、却声明成可执行验证：只提醒，不改判。
  // 猜错的代价从「门禁卡死」降成「多看一眼」。
  const suspected = items.filter((item) => (item.verification.method === 'unit' || item.verification.method === 'integration')
    && needsMeasurements(item))
  if (suspected.length) {
    risks.push({
      code: 'layout-method-suspicion',
      acs: idList(suspected),
      message: '这些验收标准读起来像视觉结果（宽度 / 对齐），却声明为可执行验证：'
        + '如果它们真是视觉验收，unit / integration 证据不算数。请确认方法；'
        + '确实是布局要求的，把 method 改成 visual 并在 procedure 里写清怎么量。',
    })
  }
  // 清单要「合适」：过少和过多都是问题，只是过少的后果更晚才暴露。
  // 覆盖关系只有一个来源：AC 侧写的 verification.commands。命令来源标注只解释
  // 「这条命令从哪读出来的」，不再参与判定——它同样是 Agent 自填的字符串。
  const sources = list(options.commandSources)
    .map((entry) => ({ command: text(entry?.command), from: text(entry?.from) }))
    .filter((entry) => entry.command)
  // 来源标注核不核，判定权不在这一层：它只是 Agent 自报的一句解释，
  // 核对结论要回到 Agent 手里它才改得动（见 lib/index.js 的 sourceLines）。
  // 放进 risks 会把它变成一道门禁，而用户这一屏核的是功能，不是命令。
  // 没写命令的 AC 不是「风险」，是硬缺口：S4 根本不知道该跑什么，只能记未覆盖。
  const missingCommand = executable.filter((item) => !list(item.verification.commands).length)
  if (missingCommand.length) {
    blockers.push({
      code: 'ac-without-command',
      acs: idList(missingCommand),
      message: '这些验收标准声明了可执行验证，但没写 verification.commands：S4 不知道该跑哪条命令产出证据。'
        + '请在每条 AC 上写明命令，并把它一并写进 scope.commands。',
    })
  }
  const unauthorized = []
  for (const item of executable) {
    for (const command of list(item.verification.commands)) {
      const signal = evidenceSignalOf(command)
      if (!signal.ok) {
        blockers.push({ code: signal.code, acs: [item.id], commands: [command], message: item.id + '：' + signal.reason
          + '。请把准备命令留在批准清单内，verification.commands 只填写实际验证命令或包含实际验证的命令链。' })
      }
      // 严格字符串相等会让「执行放行、体检不认账」：清单存的是用户批准时的原文
      // （`npm test 2>&1 | tail -20`），AC 写的是 `npm test`，两者是同一条命令。
      // 这里不用 commandAuthorized：它对只读命令直接放行，于是 AC 可以引用一条清单里
      // 根本没有的命令（`git status`）——用户批准时从没见过它，S4 却拿它当证据。
      // 执行侧不问清单是对的（只读命令一直能跑），记账侧必须问「谁批准过」。
      if (!commandCoveredBy(commandList, command)) unauthorized.push(item.id + ' → ' + command)
    }
  }
  if (unauthorized.length) {
    blockers.push({
      code: 'ac-command-not-authorized',
      acs: [...new Set(unauthorized.map((entry) => entry.split(' → ')[0]))],
      message: '这些验收标准引用了命令清单之外的命令：' + unauthorized.join('；')
        + '。清单是用户批准的唯一授权范围，AC 不能引用一条没被批准的命令；'
        + '要么把命令补进 scope.commands，要么照抄清单里已有的命令（含执行目录后缀）。',
    })
  }
  // 功能清单与验收标准的对应：功能是用户核的，验收标准是系统验的。
  // 只拦一种情况——挂了一个不存在的 AC id。那不是缺口，是错：S4 只按验收标准产出证据，
  // 挂错了等于这条功能被当成「已经有人管了」，从此没人验。
  // 反过来，一条功能一个 AC 都没挂，不算错（有的功能就是靠人看），只在界面上提示。
  const knownAcs = new Set(items.map((item) => item.id).filter(Boolean))
  for (const feature of list(options.features)) {
    const unknown = list(feature?.acs).map(text).filter((id) => id && !knownAcs.has(id))
    if (!unknown.length) continue
    blockers.push({
      code: 'feature-unknown-ac',
      feature: String(feature?.id ?? ''),
      acs: unknown,
      message: '功能 ' + (feature?.id ?? '（无 id）') + '（' + text(feature?.what) + '）挂的验收标准不存在：'
        + unknown.join('、') + '。挂错了等于这条功能没人验——S4 只按验收标准产出证据。',
    })
  }
  // 普通清单和补录都反查证据归属。补录还要保留原授权，并提供专用的补录指认路径（G41）。
  // 整链确实能在声明目录执行时，各段的独立授权也有了用途。只登记单段，避免把分开的段重新拼成别的链。
  const declaredSegments = verificationCommands.flatMap((command) => {
    const chain = splitCommandChain(scopeEntryCommand(command))
    if (!chain.ok || chain.segments.length < 2 || !commandCoveredInScopeDir(commandList, command)) return []
    const dir = scopeCommandDir(command)
    return chain.segments.map(({ base }) => base + ' [' + dir + ']')
  })
  const hasEvidenceOwner = (command) => {
    if (commandCoveredInScopeDir(verificationCommands, command)) return true
    const chain = splitCommandChain(scopeEntryCommand(command))
    if (!chain.ok) return false
    // G80：通配是清单条目。验收标准应当声明它实际覆盖的具体命令。
    if (chain.segments.some(({ base }) => isBoundedCommandWildcard(base))) {
      const declared = chain.segments.length === 1 ? [...verificationCommands, ...declaredSegments] : verificationCommands
      return declared.some((candidate) => commandCoveredInScopeDir([command], candidate))
    }
    return chain.segments.length === 1 && commandCoveredInScopeDir(declaredSegments, command)
  }
  const supplemented = list(options.supplementedCommands).map(text).filter(Boolean)
  const unattestedSupplements = []
  if (supplemented.length) {
    const preparation = new Set(supplemented.filter((command) => !evidenceSignalOf(command).ok))
    const dropped = supplemented.filter((command) => preparation.has(command)
      ? !preparationRetainedInScope(commandList, command)
      : !commandCoveredBy(commandList, command))
    if (dropped.length) {
      blockers.push({
        code: 'supplemented-command-dropped',
        commands: dropped,
        message: '用户补进清单的命令在新提交里不见了：' + dropped.join('；')
          + '。补录是用户在门禁上做过的决定，重新提交时不能静默删掉；'
          + '确实不需要了，请让用户重新走一次「不补」的选择，不要自己把它撤掉。',
      })
    }
    // 「有人作证」也按同一套覆盖规则判：AC 里写 `npm test`、补录的是 `npm test 2>&1`，
    // 那就是同一条命令，不该再报「没人引用」。
    unattestedSupplements.push(...supplemented.filter((command) => !preparation.has(command)
      && commandCoveredBy(commandList, command) && !hasEvidenceOwner(command)))
    if (unattestedSupplements.length) {
      blockers.push({
        code: 'supplemented-command-without-ac',
        commands: unattestedSupplements,
        message: '这些命令是补进清单的，但没有任何 unit / integration 验收标准在 verification.commands 里引用它们：'
          + unattestedSupplements.join('；')
          + '。S4 不会为它们产出证据，它们只是一份额外授权。'
          + '请把它们写进对应验收标准的 verification.commands（说明它证明哪一条），或者从清单里去掉。'
          + '（S1 增补轮里不用重写对齐确认：用 flowgate_supplement 把它们挂到对应的验收标准上。）',
      })
    }
  }
  // 同一条未认领命令只保留补录专门诊断。双向覆盖避免一条宽泛的补录误豁免其他清单项。
  const alreadyReported = (command) => unattestedSupplements.some((supplement) =>
    commandCoveredInScopeDir([supplement], command) && commandCoveredInScopeDir([command], supplement))
  const unattestedCommands = commandList.filter((command) => evidenceSignalOf(command).ok
    && !hasEvidenceOwner(command) && !alreadyReported(command))
  if (unattestedCommands.length) {
    blockers.push({
      code: 'command-without-ac',
      commands: unattestedCommands,
      message: '这些证据命令没有任何 unit / integration 验收标准在 verification.commands 里引用：'
        + unattestedCommands.join('；')
        + '。请把它们写进对应验收标准的 verification.commands，或者从命令清单移除。',
    })
  }
  const broad = commandList.map((command) => ({ command, issue: broadCommandIssue(command) })).filter(({ issue }) => issue)
  if (broad.length) {
    blockers.push({
      code: 'over-broad-command',
      acs: [],
      commands: broad.map(({ command }) => command),
      message: '这些命令的放行范围过宽：' + broad.map(({ command, issue }) => '「' + command + '」的' + issue).join(' '),
    })
  }
  // 逐条认领检查与清单的规模限制是两个独立的约束。
  if (commandList.length > Math.max(8, executable.length * 2)) {
    blockers.push({
      code: 'over-broad-command',
      acs: [],
      commands: [],
      message: '命令清单有 ' + commandList.length + ' 条，可执行验收标准只有 ' + executable.length
        + ' 条：清单比它能证明的东西多得多，批准它等于批准了一堆用不上的权限。请只留下真正要跑的命令。',
    })
  }
  // 清单里的命令必须在当前仓库里真的能跑：写错脚本名等于 S2/S4 当场卡住（G60）。
  risks.push(...commandFeasibility(commandList, object(options.project) ? options.project : null, fileList))
  return { blockers, risks, notes, items, testCommands, testFiles, sources }
}

function currentReport(report, snapshot) {
  return sameSnapshot(report?.snapshot, snapshot)
}

function visualResult(criterion, entry, runtime) {
  if (runtime?.status !== 'verified') return { status: 'uncovered', reason: '运行中的宿主与客户端版本尚未验证' }
  const measuredRuntime = entry.runtime
  if (!text(runtime.hostRevision) || !text(runtime.clientRevision)
    || !object(measuredRuntime) || measuredRuntime.hostRevision !== runtime.hostRevision
    || measuredRuntime.clientRevision !== runtime.clientRevision
    || !text(runtime.pageId) || measuredRuntime.pageId !== runtime.pageId) {
    return { status: 'uncovered', reason: '视觉证据与当前宿主或客户端版本不一致' }
  }
  const viewport = measuredRuntime.viewport
  if (!object(viewport) || !Number.isFinite(viewport.width) || viewport.width <= 0
    || !Number.isFinite(viewport.height) || viewport.height <= 0) {
    return { status: 'uncovered', reason: '视觉证据缺少有效视口尺寸' }
  }
  if (!object(runtime.viewport) || runtime.viewport.width !== viewport.width || runtime.viewport.height !== viewport.height) {
    return { status: 'uncovered', reason: '视觉证据的视口与当前验证环境不一致' }
  }
  const measurements = list(entry.measurements)
  if (!measurements.length) {
    return { status: 'uncovered', reason: '声明为视觉验收但没有提交实际边界测量：请用 inspectLayout 采集真实 DOM 的左右边界，截图与 CSS 字符串不能作为通过证据' }
  }
  for (const measurement of measurements) {
    if (!object(measurement) || !text(measurement.element) || !text(measurement.reference)
      || !['left', 'right', 'referenceLeft', 'referenceRight'].every((key) => Number.isFinite(measurement[key]))
      || measurement.right <= measurement.left || measurement.referenceRight <= measurement.referenceLeft) {
      return { status: 'uncovered', reason: '视觉测量缺少具名元素、参考元素或有效矩形边界' }
    }
  }
  const receipt = list(runtime.layoutEvidence).find((item) => text(entry.evidenceId) && item?.id === entry.evidenceId)
  const keys = ['element', 'reference', 'left', 'right', 'referenceLeft', 'referenceRight']
  if (!receipt || receipt.version !== entry.version || receipt.pageId !== runtime.pageId
    || receipt.hostRevision !== runtime.hostRevision || receipt.clientRevision !== runtime.clientRevision
    || receipt.viewport?.width !== viewport.width || receipt.viewport?.height !== viewport.height
    || !Array.isArray(receipt.measurements) || receipt.measurements.length !== measurements.length
    || measurements.some((measurement, index) => keys.some((key) => measurement[key] !== receipt.measurements[index]?.[key]))) {
    return { status: 'uncovered', reason: '缺少与当前版本、页面、视口及测量一致的真实布局采集回执' }
  }
  const tolerance = criterion.verification.tolerancePx
  if (measurements.some((measurement) => Math.abs(measurement.left - measurement.referenceLeft) > tolerance
    || Math.abs(measurement.right - measurement.referenceRight) > tolerance)) {
    return { status: 'fail', reason: '实际左右边界测量超出 ' + tolerance + 'px 容差' }
  }
  return { status: 'pass', reason: '实际左右边界测量均在 ' + tolerance + 'px 容差内' }
}

/** anchor 是主键，line 只是定位提示：允许 ±3 行，避免插几行就整条引用失效。 */
const ANCHOR_WINDOW = 3
const CITATION_LIMIT = 20

/** 引用的文件由宿主预读后放在 runtime.evidenceSources 里；这里只查表，不碰文件系统。 */
function citationSources(runtime) {
  const sources = new Map()
  for (const item of list(runtime?.evidenceSources)) {
    const file = text(item?.file)
    if (file && !sources.has(file)) sources.set(file, item)
  }
  return sources
}

/** 引用文件必须在冻结 scope 内，或是测试文件：证据不能指向一份没人审过的文件。 */
function citationInScope(citation, runtime) {
  const file = text(citation?.file).replace(/^(\.\/)+/u, '')
  if (/^test\//u.test(file)) return true
  const target = normalizedFile(text(runtime?.cwd), file)
  for (const entry of list(runtime?.scopeFiles)) {
    const declared = text(entry)
    if (!declared) continue
    const base = normalizedFile(text(runtime?.cwd), declared)
    if (target === base) return true
    // scope 可以列目录：`test/` 覆盖其下所有文件，与 S1 体检的口径一致。
    if (target.startsWith(base.endsWith('/') ? base : base + '/')) return true
  }
  return false
}

/** 一条引用对不上就退未覆盖：文件不在、行号越界、anchor 不在窗口里，都算对不上。 */
function citationProblem(citation, runtime, sources) {
  const file = text(citation?.file)
  if (!file) return '引用缺少文件路径'
  const line = citation?.line
  if (!Number.isSafeInteger(line) || line < 1) return file + ' 的行号必须是从 1 开始的整数'
  const anchor = text(citation?.anchor)
  if (!anchor) return file + ':' + line + ' 缺少 anchor：行号会漂，必须写该行里的关键片段'
  const source = sources.get(file)
  if (!source) return '引用的文件不在本次可核对范围：' + file
  if (source.error) return '引用的文件无法核对：' + file + '（' + text(source.error) + '）'
  if (line > source.lineCount) return file + ' 只有 ' + source.lineCount + ' 行，引用的是第 ' + line + ' 行'
  const start = Math.max(1, line - ANCHOR_WINDOW)
  const end = Math.min(source.lineCount, line + ANCHOR_WINDOW)
  for (let index = start; index <= end; index += 1) {
    if (String(source.lines?.[index - 1] ?? '').includes(anchor)) return ''
  }
  return file + ' 第 ' + start + '–' + end + ' 行里找不到 anchor「' + anchor + '」'
}

/**
 * R16：引用对不上等于「这条证据不存在」，和「说通过但实际失败」是同一性质。
 *
 * 以前这条判据只在签收期跑（evidenceProof），交件期放过：同一份报告交件回
 * submitted、账本却把 AC 记成 uncovered。用户看到亮着的门禁按钮，点下去就把
 * 一条从没被验证过的 AC 记成「已接受缺口」——门禁该挡的正是这一刻。
 *
 * 没有预读源码（runtime.evidenceSources 缺席）时不判：预读是按本次要交的记录
 * 现读的，读不到就把每一条都判成「对不上」，比放过更糟。
 */
function citationDefectOf(entry, runtime) {
  if (!Array.isArray(runtime?.evidenceSources)) return null
  const citations = list(entry?.citations)
  if (!citations.length) return null
  if (citations.length > CITATION_LIMIT) {
    return { code: 'citation-limit', reason: '引用条数超过上限 ' + CITATION_LIMIT + '，请只保留关键位置' }
  }
  const sources = citationSources(runtime)
  for (const citation of citations) {
    const spot = {
      file: text(citation?.file),
      line: Number.isSafeInteger(citation?.line) ? citation.line : null,
      anchor: text(citation?.anchor),
    }
    const problem = citationProblem(citation, runtime, sources)
    if (problem) return { code: 'citation-mismatch', reason: '证据引用对不上：' + problem, ...spot }
    if (!citationInScope(citation, runtime)) {
      return { code: 'citation-outside-scope', reason: '证据引用落在冻结 scope 之外且不是测试文件：' + spot.file, ...spot }
    }
  }
  return null
}


/** G81：按原文和执行目录找最近一次可核对的完成记录，包括失败和静默退出。 */
function shellObservationOf(flow, command) {
  const wanted = scopeEntryCommand(command)
  const directory = scopeCommandDir(command)
  if (!wanted || directory === null) return null
  const events = list(flow?.events)
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    const detail = event?.detail
    if (event?.type !== 'shell.result' || !object(detail)) continue
    if (detail.directoryError || !text(detail.dir) || normalizeScopeDir(detail.dir) !== directory) continue
    const sameCommand = detail.truncated === true
      ? detail.commandSha256 === createHash('sha256').update(wanted).digest('hex')
      : text(detail.command) === wanted
    if (!sameCommand) continue
    return detail
  }
  return null
}

function shellPassIssue(observed, command) {
  const retry = '请用相同命令和执行目录重新运行后再提交。'
  if (!observed) return '本流程可见的执行记录中没有这条命令的结果：' + command + '。' + retry
  if (observed.timedOut === true) return '最近一次执行超时。' + retry
  if (observed.sandboxDenied === true) return '最近一次执行被宿主沙箱拒绝。' + retry
  if (observed.background === true) return '最近一次执行转入后台，插件没有可核验的退出结果。' + retry
  if (text(observed.signal)) return '最近一次执行收到终止信号 ' + observed.signal + '。' + retry
  if (Number.isSafeInteger(observed.exitCode) && observed.exitCode !== 0) {
    return '最近一次执行的实际退出码是 ' + observed.exitCode + '。' + retry
  }
  if (observed.failed === true || observed.exitCode !== 0) return '最近一次执行没有可核验的成功退出结果。' + retry
  const failed = observed.assertions?.failed
  if (Number.isSafeInteger(failed) && failed > 0) {
    return '命令自报 ' + failed + ' 条断言失败，退出码却是 0。请检查执行方式后重跑，或如实把这条验收标准标成未通过。'
  }
  return ''
}

/** 观测里要随账本一起给界面看的部分：不搬整条事件，只搬断言、失败行与输出去处。 */
function observedView(observed) {
  if (!observed) return null
  const view = {}
  // 命令原文要跟着走：账本说「这条 AC 追到了那次执行」时，用户得能看见追的是哪一条命令。
  // 只给断言计数不够——同一轮里跑过好几条命令，认不出是哪一次的观测等于没认。
  if (text(observed.command)) view.command = text(observed.command)
  if (object(observed.assertions)) view.assertions = observed.assertions
  if (list(observed.failedLines).length) view.failedLines = list(observed.failedLines)
  if (object(observed.output)) view.output = observed.output
  return Object.keys(view).length ? view : null
}
/** 通过结论的机器核对：引用真实存在 + 命令被这条 AC 声明、被授权，且真的成功。 */
function evidenceProof(entry, criterion, runtime, allowedCommands, observed) {
  const citations = list(entry?.citations)
  if (!citations.length) return { status: 'uncovered', reason: '通过结论缺少引用：必须给出文件、行号与该行的关键片段' }
  if (citations.length > CITATION_LIMIT) {
    return { status: 'uncovered', reason: '引用条数超过上限 ' + CITATION_LIMIT + '，请只保留关键位置' }
  }
  const sources = citationSources(runtime)
  for (const citation of citations) {
    const problem = citationProblem(citation, runtime, sources)
    if (problem) return { status: 'uncovered', reason: '证据引用对不上：' + problem }
    if (!citationInScope(citation, runtime)) {
      return { status: 'uncovered', reason: '证据引用落在冻结 scope 之外且不是测试文件：' + text(citation?.file) }
    }
  }
  // 人工核验与视觉验收的引用不绑定自动化命令，视觉回执另外验证。
  if (entry.method === 'manual' || entry.method === 'visual') return null
  const command = text(entry?.command)
  if (!command) return { status: 'uncovered', reason: '自动化验收缺少实际执行的命令' }
  const signal = evidenceSignalOf(command)
  if (!signal.ok) return { status: 'uncovered', reason: signal.reason }
  if (!commandAuthorized(command, allowedCommands)) {
    return { status: 'uncovered', reason: '执行命令不在授权命令清单内：' + command + '。请按清单填写实际命令，子目录须带目录后缀。' }
  }
  if (!commandProves(command, criterion, allowedCommands)) {
    return { status: 'uncovered', reason: notDeclaredReason('执行命令', command, criterion) }
  }
  if (entry?.exitCode !== 0) return { status: 'uncovered', reason: '执行命令的退出码不是 0：' + String(entry?.exitCode) }
  const issue = shellPassIssue(observed, command)
  return issue ? { status: 'uncovered', reason: issue } : null
}

/** 方法对不上时说清两边各是什么：只说「不匹配」等于让人猜该改哪边。 */
function methodMismatch(entry, criterion) {
  const submitted = METHODS.has(entry?.method) ? entry.method : String(entry?.method ?? '空')
  return '证据方法 ' + submitted + ' 与 AC 声明的方法 ' + criterion.verification.method
    + ' 不一致：请按声明的方法交证据，或回 S1 改声明'
}

function evaluate(criterion, entry, report, snapshot, runtime, source, allowedCommands, observed = null) {
  const base = {
    source, origin: entry.origin, index: entry.index, method: entry.method,
    ...(entry.evidenceId ? { evidenceId: entry.evidenceId, runtime: entry.runtime, measurements: entry.measurements } : {}),
    summary: text(entry?.summary),
    citations: list(entry?.citations).map((item) => ({
      file: text(item?.file), line: item?.line, anchor: text(item?.anchor),
    })),
    command: text(entry?.command), exitCode: entry?.exitCode,
    artifact: text(entry?.artifact), version: text(entry?.version),
    // 插件自己看见的：断言计数、失败行、原始输出去处。Agent 填不了这一段。
    ...(observedView(observed) ? { observed: observedView(observed) } : {}),
  }
  const result = (status, reason) => ({ ...base, status, reason })
  if (!currentReport(report, snapshot)) return result('uncovered', '报告快照不完整或与当前代码版本不一致')
  if (entry?.version !== snapshot.id) return result('uncovered', '验收证据版本与当前代码版本不一致')
  if (!STATUSES.has(entry?.status)) return result('uncovered', '验收证据状态无效')
  // 环境受限不是「写一句理由就免检」：判定输入只能来自系统看到的事实——
  // 测试阶段提交、方法与 AC 声明一致、一条被授权的命令、非零退出码、失败原文齐全。
  // 缺任何一项就退回未覆盖，否则想通过的人只要学会填 excludeReason 就不必真的做事。
  if (entry.status === 'excluded') {
    if (source !== 'test') return result('uncovered', '评审阶段不能把验收标准标记为环境受限，只有测试阶段能声明')
    const reason = text(entry.excludeReason)
    if (!reason) return result('uncovered', '标记为环境受限但没写明原因，不能算作已声明')
    if (entry.method !== criterion.verification.method) return result('uncovered', methodMismatch(entry, criterion))
    const probe = object(entry.probe) ? entry.probe : null
    if (!probe) return result('uncovered', '环境受限必须附探测记录：跑了哪条命令、退出码多少、报错原文是什么')
    const command = text(probe.command)
    if (!command) return result('uncovered', '探测记录缺少命令：没执行过就不能声称是环境限制')
    const signal = evidenceSignalOf(command)
    if (!signal.ok) return result('uncovered', signal.reason)
    if (!commandAuthorized(command, allowedCommands)) return result('uncovered', '探测命令不在授权命令清单内：' + command)
    // 探测命令也要归属这条 AC：否则「环境受限」成了绕过覆盖关系的后门——
    // 随便跑一条被授权的命令失败，就能把任意验收标准记成 excluded 结项。
    if (!commandProves(command, criterion, allowedCommands)) {
      return result('uncovered', notDeclaredReason('探测命令', command, criterion))
    }
    const exitCode = probe.exitCode
    if (!Number.isSafeInteger(exitCode) || exitCode === 0) {
      return result('uncovered', '探测记录的退出码无效：环境受限必须是命令真的失败了（exitCode 为非零整数）')
    }
    const failure = text(probe.failure)
    if (!failure) return result('uncovered', '探测记录缺少失败原文：只有退出码无法区分环境限制与代码错误')
    if (!base.summary) return result('uncovered', '环境受限缺少非空说明')
    return { ...base, status: 'excluded', excludeReason: reason, probe: { command, exitCode, failure }, reason: '环境受限，无法验证：' + reason }
  }
  if (entry.status === 'fail' && entry.method !== criterion.verification.method) return result('uncovered', methodMismatch(entry, criterion))
  if (entry.status !== 'pass') return result(entry.status, entry.status === 'fail' ? '已报告该验收标准未通过' : base.summary || '该验收标准尚未被验证')
  if (source !== 'test') return result('uncovered', '评审通过不能替代实际执行验证')
  if (entry.method !== criterion.verification.method) return result('uncovered', methodMismatch(entry, criterion))
  const proof = evidenceProof(entry, criterion, runtime, allowedCommands, observed)
  if (proof) return { ...base, status: proof.status, reason: proof.reason }
  if (criterion.verification.method === 'visual') return { ...base, ...visualResult(criterion, entry, runtime) }
  return result('pass', '当前代码版本的执行证据已核验')
}

export function acceptanceRejections(records) {
  return list(records).filter((entry) => entry?.rejection)
}

/** 每次从当前验收账本投影证据状态。 */
export function evidenceStateOf(flow, ledger = acceptanceLedger(flow, flow?.test?.snapshot)) {
  return ledger.items.map(({ id, status, signed, reason }) => {
    if (status === 'pass') return { id, status: signed === false ? 'unsigned' : 'verified', reason }
    return { id, status: status === 'excluded' ? 'excluded' : 'missing', reason }
  })
}

/** 每条 AC 声明了哪种核验方式：判「证据够不够」要先知道该要哪些字段。 */
function evidenceMethodsOf(flow) {
  return new Map(normalizeCriteria(flow?.scope?.data?.acceptance_criteria)
    .map(({ id, verification }) => [normalizeAc(id), verification.method]))
}

/**
 * 一条验收证据自己站不站得住：缺字段，或者字段之间自相矛盾。返回原因，站得住返回 null。
 *
 * 判据只有这一份：交件期用它打标记（annotateEvidenceRejections），签收侧读标记。
 * 以前交件期只把原因拼进一条消息就 return，报告留在盘上却没有标记，于是签收侧
 * 只能重算一遍——两边一旦分叉，就会出现「交件说被拦了、账本却说未覆盖」（R4）。
 */
function evidenceGapOf(methods, entry, runtime, observed = null) {
  if (entry?.rejection) return null
  const ac = text(entry?.ac) || '未指定 AC'
  const status = text(entry?.status).toLowerCase()
  const fields = []
  // 方法与 AC 声明不一致：以前只有账本 evaluate 会判，交件期一声不响地把门禁打开，
  // 用户点下去才在账本上看到「未覆盖」，而他要的可能是「通过」（TST-07）。
  const declaredMethod = methods.get(normalizeAc(entry?.ac))
  const submittedMethod = text(entry?.method).toLowerCase()
  if (declaredMethod && submittedMethod && submittedMethod !== declaredMethod) {
    return {
      code: 'evidence-incomplete', ac,
      reason: ac + ' 的证据方法 ' + submittedMethod + ' 与 AC 声明的方法 ' + declaredMethod
        + ' 不一致：请按声明的方法交证据，或回 S1 改声明。',
    }
  }
  // 环境受限不是「写一句理由就免检」：缺哪一项都退回未覆盖。以前这个分支整个不存在，
  // 于是 status='excluded' 而 excludeReason 为空、probe 缺失时交件期零提示（TST-03），
  // 直到账本才判成未覆盖——用户看到的是「未覆盖」而不是「环境受限」，
  // acceptUncovered 与 acceptExcluded 的选择依据被偷换。
  if (status === 'excluded') {
    if (text(entry?.source) && text(entry.source) !== 'test') {
      fields.push('source（只有测试阶段能声明环境受限，评审阶段不行）')
    }
    if (!text(entry.excludeReason)) fields.push('excludeReason（环境限制原因）')
    const probe = object(entry.probe) ? entry.probe : null
    if (!probe) fields.push('probe（探测记录：命令、退出码、报错原文）')
    else {
      if (!text(probe.command)) fields.push('probe.command')
      else {
        const signal = evidenceSignalOf(probe.command)
        if (!signal.ok) return { code: signal.code, ac, reason: ac + '：' + signal.reason }
      }
      if (!Number.isSafeInteger(probe.exitCode) || probe.exitCode === 0) fields.push('probe.exitCode（失败的非零整数）')
      if (!text(probe.failure)) fields.push('probe.failure（报错原文）')
    }
  }
  if (status === 'pass') {
    // 退出码非 0 却标成通过：报告自己跟自己打架，比「缺字段」更硬。
    // 签收侧原本把它降级成未覆盖（evidenceProof），「通过」被悄悄改成「未覆盖」，
    // 交件的人根本不知道自己写错了。这里当场说清，让它二选一改掉。
    const code = entry.exitCode
    if (typeof code === 'number' && Number.isSafeInteger(code) && code !== 0) {
      return {
        code: 'evidence-incomplete', ac,
        reason: ac + ' 的退出码是 ' + code + '，却标成通过：要么把它改成未通过并写明失败原文，要么把命令跑通、拿新的退出码重新提交。',
      }
    }

    if (!list(entry.citations).length) fields.push('citations')
    else {
      // R16：引用要真的指向存在的文件、存在的行号、那一行里确实有这段片段。
      const defect = citationDefectOf(entry, runtime)
      if (defect) return { ...defect, ac, reason: ac + ' ' + defect.reason }
    }
    const method = methods.get(normalizeAc(entry.ac)) ?? text(entry.method).toLowerCase()
    if (method === 'unit' || method === 'integration') {
      if (!text(entry.command)) fields.push('command')
      else {
        const signal = evidenceSignalOf(entry.command)
        if (!signal.ok) return { code: signal.code, ac, reason: ac + '：' + signal.reason }
      }
      if (entry.exitCode == null) fields.push('exitCode')
      if (text(entry.command) && entry.exitCode === 0) {
        const issue = shellPassIssue(observed, text(entry.command))
        if (issue) return { code: 'evidence-incomplete', ac, reason: ac + '：' + issue }
      }
    }
  }
  if (status === 'uncovered' && !text(entry.summary)) fields.push('summary（未覆盖原因）')
  return fields.length ? { code: 'evidence-incomplete', ac, reason: ac + ' 缺少 ' + fields.join('、') } : null
}

/**
 * 验收证据的字段形状问题：只看「这一条自己写得对不对」，不比对账本。
 *
 * 这些判据以前只在账本 evaluate 里跑，于是交件当场零提示、门禁照开，用户点下去才在
 * 账本上看到「未覆盖」。形状错和证据不足是两件事：前者提交方当场就能改，后者要回去做事。
 * 分开之后，交件期拦的是「你写坏了」，账本判的是「你还不够」。
 */
export function evidenceShapeProblems(acceptance) {
  const problems = []
  list(acceptance).forEach((entry, index) => {
    const ac = text(entry?.ac) || '第 ' + (index + 1) + ' 条证据'
    const at = 'acceptance[' + index + ']'
    const probe = object(entry?.probe) ? entry.probe : null
    if (text(entry?.status).toLowerCase() === 'excluded' && probe
      && probe.exitCode !== undefined && probe.exitCode !== null
      && (!Number.isSafeInteger(probe.exitCode) || probe.exitCode === 0)) {
      problems.push({ path: at + '.probe.exitCode',
        message: ac + ' 的探测记录 exitCode 必须是命令真的失败时的非零整数，现在是 ' + JSON.stringify(probe.exitCode) + '。' })
    }
    list(entry?.citations).forEach((citation, citationIndex) => {
      const line = citation?.line
      if (line !== undefined && line !== null && (!Number.isSafeInteger(line) || line < 1)) {
        problems.push({ path: at + '.citations[' + citationIndex + '].line',
          message: ac + ' 第 ' + (citationIndex + 1) + ' 条引用的 line 必须是从 1 开始的整数，现在是 ' + JSON.stringify(line) + '。' })
      }
    })
    const bounds = ['left', 'right', 'referenceLeft', 'referenceRight']
    list(entry?.measurements).forEach((measurement, measurementIndex) => {
      const where = at + '.measurements[' + measurementIndex + ']'
      if (!object(measurement)) {
        problems.push({ path: where, message: ac + ' 第 ' + (measurementIndex + 1) + ' 条测量不是对象。' })
        return
      }
      const missing = bounds.filter((key) => !Number.isFinite(measurement[key]))
      if (missing.length) {
        problems.push({ path: where, message: ac + ' 第 ' + (measurementIndex + 1) + ' 条测量的 ' + missing.join('、') + ' 不是数字。' })
        return
      }
      if (measurement.right <= measurement.left || measurement.referenceRight <= measurement.referenceLeft) {
        problems.push({ path: where,
          message: ac + ' 第 ' + (measurementIndex + 1) + ' 条测量的右边界不大于左边界：left/right 要按屏幕坐标填，right 必须大于 left。' })
      }
    })
    const runtime = object(entry?.runtime) ? entry.runtime : null
    const viewport = runtime ? runtime.viewport : null
    if (viewport !== undefined && viewport !== null
      && (!object(viewport) || !Number.isFinite(viewport.width) || viewport.width <= 0
        || !Number.isFinite(viewport.height) || viewport.height <= 0)) {
      problems.push({ path: at + '.runtime.viewport', message: ac + ' 的视口尺寸无效：width 与 height 必须是正数。' })
    }
  })
  return problems
}

/** 形状坏了的证据整份拒绝：字段类型错提交方能当场改，落盘只会留下一条查不清的未覆盖。 */
export function assertEvidenceShape(acceptance) {
  const problems = evidenceShapeProblems(acceptance)
  if (!problems.length) return
  const listed = problems.slice(0, 8).map((item) => item.message + '（' + item.path + '）')
  if (problems.length > 8) listed.push('另有 ' + (problems.length - 8) + ' 处')
  // 本模块的分层白名单里没有 limits.js（ALLOWED_EDGES），截断用本地 slice：
  // 这份文案最多 8 条，长度可控，不需要字素级裁剪。
  throw new Error(('验收证据的字段有 ' + problems.length + ' 处不合法：' + listed.join('；')
    + '。改好后重新提交整份报告。').slice(0, 2000))
}

/** S4 报告字段不全时先退回，保留上一次已提交的报告及门禁。 */
export function testEvidenceRevisions(flow, records, runtime) {
  const methods = evidenceMethodsOf(flow)
  return list(records).flatMap((entry) => {
    const gap = evidenceGapOf(methods, entry, runtime, shellObservationOf(flow, entry?.command))
    return gap ? [gap.reason] : []
  })
}

/**
 * 把「这条证据自己站不住」写进条目本身，随报告一起落盘。
 *
 * 落这个标记是 R4 的全部要点：签收侧（artifactSignals）读标记、账本（acceptanceLedger）
 * 直接采用 rejection.reason 当理由，于是「交件被拦下的那几条」和「账本上显示的那几条」
 * 是同一份判据的同一个结论，不会一处说证据不全、另一处说未覆盖。
 */
export function annotateEvidenceRejections(flow, records, runtime) {
  const methods = evidenceMethodsOf(flow)
  return list(records).map((entry) => {
    const gap = evidenceGapOf(methods, entry, runtime, shellObservationOf(flow, entry?.command))
    return gap ? { ...entry, rejection: gap } : entry
  })
}

export function testReportId(report) {
  if (!report) return null
  return report.id ?? (report.at && report.snapshot?.id ? report.at + ':' + report.snapshot.id : null)
}

/** Pure evidence ledger. Aggregate test totals and review passes never prove an AC. */
export function acceptanceLedger(flow, snapshot, runtime = {}) {
  const rejectedByAc = new Map()
  for (const { ac, rejection } of acceptanceRejections(flow?.test?.acceptance)) {
    const key = normalizeAc(ac)
    if (key && !rejectedByAc.has(key)) rejectedByAc.set(key, rejection.reason)
  }
  const criteria = normalizeCriteria(flow?.scope?.data?.acceptance_criteria)
  const idCounts = new Map()
  for (const criterion of criteria) {
    const key = normalizeAc(criterion.id)
    idCounts.set(key, (idCounts.get(key) || 0) + 1)
  }
  const test = flow?.test
  const review = flow?.review
  // 探测命令必须在用户批准过的清单里：清单之外跑的东西不能被用来解释「环境不允许」。
  const scopeData = flow?.scope?.data
  const allowedCommands = list(scopeData?.in_scope?.commands ?? scopeData?.commands).map(text).filter(Boolean)
  const items = criteria.map((criterion, index) => {
    const base = {
      id: criterion.id, when: criterion.when, then: criterion.then,
      method: criterion.verification.method, procedure: criterion.verification.procedure,
      status: test ? 'uncovered' : 'pending', summary: '', citations: [], command: '', exitCode: null, artifact: '', version: '',
      reason: test ? '已提交测试，但没有该验收标准的执行证据' : '尚未提交该验收标准的执行验证',
    }
    const key = normalizeAc(criterion.id)
    if (!key) return { ...base, status: 'uncovered', reason: '验收标准 ID 无效，无法关联执行证据' }
    if (idCounts.get(key) !== 1) return { ...base, status: 'uncovered', reason: '验收标准 ID 重复，无法唯一关联执行证据' }
    // 与 S1 的体检共用同一个判定：这里只负责把「缺哪一项、在原清单的哪个位置」说清楚。
    // 两处各写一套的话，S1 说合格、S4 说未覆盖，用户批准的东西和最后能验的东西对不上（G70）。
    const conditionGap = criterionGaps(criterion, index)
      .find((gap) => gap.code === 'ac-without-when' || gap.code === 'ac-without-then')
    if (conditionGap) return { ...base, status: 'uncovered', reason: '验收标准缺少触发条件或预期结果（' + conditionGap.path + '）：' + conditionGap.message }
    // 结项在 S4 证据之后发生。即便后来读取已结项的快照，也不能追认旧证据。
    const closureDependency = closureDependencyOf(criterion)
    if (closureDependency) return { ...base, status: 'uncovered', reason: closureDependency.reason }
    const matches = (entry) => !entry?.rejection && normalizeAc(entry?.ac) === key
    const testEntries = list(test?.acceptance).filter(matches)
    const reviewEntries = list(review?.acceptance).filter((entry) => matches(entry) && entry.status !== 'pass')
    const evaluated = testEntries.map((entry) => evaluate(
      criterion, entry, test, snapshot, runtime, 'test', allowedCommands, shellObservationOf(flow, entry?.command),
    ))
    const reviewResults = reviewEntries.map((entry) => evaluate(
      criterion, entry, review, snapshot, runtime, 'review', allowedCommands, shellObservationOf(flow, entry?.command),
    ))
    const passes = evaluated.filter((entry) => entry.status === 'pass')
    const failures = [...evaluated, ...reviewResults].filter((entry) => entry.status === 'fail')
    if (failures.length) {
      const failed = { ...base, ...failures[0] }
      if (!passes.length) return failed
      return { ...failed, reason: '当前版本的验收证据互相冲突，按失败计入', conflict: [...passes, ...failures] }
    }
    // 实际执行可关闭评审缺口；已提交的各方向执行证据必须分别有效。
    const gap = evaluated.find((entry) => entry.status === 'uncovered')
    if (gap) return { ...base, ...gap }
    if (passes.length && evaluated.some((entry) => entry.status === 'excluded')) {
      return { ...base, status: 'uncovered', reason: '测试方向对是否已验证的结论不同', conflict: evaluated }
    }
    const result = evaluated[0] ?? reviewResults.find((entry) => entry.status === 'uncovered')
    if (result?.status === 'pass' && result.method === 'manual') {
      const signoff = flow?.manualSignoff
      const reportId = testReportId(test)
      const signed = Boolean(reportId) && signoff?.by === 'user'
        && signoff.reportId === reportId && signoff.snapshotId === snapshot.id
        && list(signoff.acs).some((id) => normalizeAc(id) === key)
      const reason = signed ? '用户已确认当前代码版本的人工验收' : '当前代码版本的人工验收证据已核验，待用户确认'
      return { ...base, ...result, signed, reason }
    }
    if (result) return { ...base, ...result }
    const rejected = rejectedByAc.get(key)
    return rejected ? { ...base, status: 'uncovered', reason: rejected } : base
  })
  const counts = { total: items.length, pending: 0, pass: 0, fail: 0, uncovered: 0, excluded: 0 }
  for (const item of items) counts[item.status] += 1
  // 零验收项的豁免理由跟着账本一起走：结项证据里只写「0 条」，读的人分不清
  // 这是「声明过这次不需要验」还是「清单漏了」。只有真的写了理由才带上，
  // 没写的不补一个空壳——那会让证据看起来像有豁免，其实什么都没有。
  const exemption = noAcceptanceDeclarationOf({ out_of_scope_explicitly: scopeData?.out_of_scope_explicitly })
  return {
    version: text(snapshot?.id), items, counts,
    ...(exemption.state === 'declared' ? { exemption: { state: exemption.state, reason: exemption.reason } } : {}),
  }
}

/**
 * S4 退回时的「卡住」判定：同一批验收标准连续几轮都没通过，说明改代码这条路走不通。
 *
 * 判据只有一条——这一轮没通过的 AC 和上一轮是不是同一批。状态不参与计数：
 * 早先按「AC + 状态」拼签名来数，签名取的是条目上根本不存在的字段，于是
 * 「换了一批缺口」和「同一批缺口」分不开，「状态抖一下」又把计数洗回 1（G20）。
 * 只认 id 集合：换一批就重数，同一批就累加，全部通过就清空。
 */
export const TEST_STALL_LIMIT = STALL_LIMIT

/**
 * 缺口身份：id + 验收方法 + procedure。
 *
 * 只认 id 是不够的。改道 S1 的用意就是「换一种验收办法」——用户改的往往正是 procedure
 * （把测不了的换成本地能测的），id 却一个字没变。只看 id，系统会认定「还是同一批」，
 * 改完再退一次就又把整条流程扔回 S1，等于补救路径没生效。
 * 改了 method 或 procedure 就是新的一批：新办法值得从头数起。
 */
function gapKey(gap) {
  return [gap.id, gap.method, gap.procedure].map((part) => text(part).replaceAll('\n', ' ').trim()).join('\u0000')
}

/** 没通过的 AC：留 id、状态与验收办法，按 id 排序，顺序不参与判定。 */
function stallGaps(ledger) {
  return list(ledger?.items)
    .filter((item) => item?.status !== 'pass')
    .map((item) => ({
      id: text(item.id),
      status: text(item.status),
      method: text(item.method),
      procedure: text(item.procedure),
    }))
    .filter((gap) => gap.id)
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
}

/**
 * 记一次「S4 退回」时的缺口快照。
 *
 * 返回 null 表示这一轮没有缺口（全部通过），调用方应当把记录清掉。
 * 记录本身是给人看的：界面要能说清「卡在哪几条 AC 上、卡了几轮」，
 * 而不是把一串拼起来的签名念给用户听。
 */
export function testStall(ledger, previous, at = null) {
  const gaps = stallGaps(ledger)
  const ids = gaps.map((gap) => gap.id)
  if (!ids.length) return null
  const statuses = {}
  for (const gap of gaps) statuses[gap.id] = gap.status
  const stall = observeStall({ keys: gaps.map(gapKey), previous, at })
  return { gaps: ids, statuses, ...stall }
}

function normalizedFile(cwd, file) {
  const windows = /^[a-z]:[\\/]|^\\\\/i.test(cwd || '') || /^[a-z]:[\\/]|^\\\\/i.test(file || '')
  const paths = windows ? win32 : posix
  const result = paths.resolve(cwd || '.', file || '').replaceAll('\\', '/')
  return windows ? result.toLowerCase() : result
}

/** Build before clearing reports. The caller owns persistence of this return value. */
export function remediationList(flow, ledger, options = {}) {
  const items = []
  const advisories = []
  const declared = new Map(list(ledger?.items).map((item) => [item.id, item]))
  for (const item of list(ledger?.items)) {
    if (!['fail', 'uncovered', 'pending'].includes(item.status)) continue
    items.push({ ac: item.id, summary: item.reason || item.then || '该验收标准需要重新验证', source: 'acceptance', severity: item.status === 'fail' ? 'MAJOR' : 'MINOR', status: item.status })
  }
  const scope = flow?.scope?.data
  const allowed = new Set(list(scope?.in_scope?.files_expected_to_change ?? scope?.files_expected_to_change)
    .filter((file) => typeof file === 'string' && text(file))
    .map((file) => normalizedFile(flow?.cwd, file)))
  for (const angle of list(flow?.review?.angles)) {
    for (const finding of list(angle?.findings)) {
      const ac = text(finding?.ac)
      const known = validId(ac) && declared.has(ac) && list(ledger?.items).filter((item) => item.id === ac).length === 1
      // 范围判定只认系统实际读到的路径：resolvedFile 由 checkFinding 的读取结果写入，
      // 不是评审子代理自填的字符串。读不到文件的发现没有可信位置，按范围外处理。
      const target = text(finding?.resolvedFile)
      const inScope = Boolean(target) && allowed.has(normalizedFile(flow?.cwd, target))
      const severity = ['CRITICAL', 'MAJOR', 'MINOR'].includes(finding?.severity) ? finding.severity : 'MINOR'
      // 未核实的发现（证据标识符不在文件里、行号越界、basis.quote 对不上）不配进重做清单：
      // 重做清单是「去改哪里」的作业单，一条位置与描述对不上的条目会把执行者引到错的地方。
      const verified = finding?.unverified !== true
      const entry = {
        ac, summary: text(finding?.summary) || '评审发现需要复核',
        source: 'review', severity, status: known ? declared.get(ac).status : 'uncovered',
        ...(verified ? {} : { unverified: true }),
      }
      if (known && inScope && severity !== 'MINOR' && verified) items.push(entry)
      else advisories.push(entry)
    }
  }
  const rank = { fail: 0, uncovered: 1, pending: 2, pass: 3 }
  const severityRank = { CRITICAL: 0, MAJOR: 1, MINOR: 2 }
  items.sort((a, b) => (rank[a.status] ?? 4) - (rank[b.status] ?? 4) || severityRank[a.severity] - severityRank[b.severity])
  return { reason: options.reason, note: options.note, at: options.at || new Date().toISOString(), items, advisories }
}

function reportCounts(report, key) {
  return { total: list(report?.[key]).length }
}

/** Implementation, verification, runtime, and process execution are independent states. */
export function stageSummary(flow, ledger, runtime = {}) {
  const submitted = Boolean(flow?.devChanges)
  const changes = flow?.devChanges || {}
  const files = [...new Set([...list(changes.files), ...list(changes.untracked)]
    .map((file) => typeof file === 'string' ? file : file?.path).filter((file) => typeof file === 'string'))]
  const execution = object(flow?.execution) ? flow.execution : {}
  const status = flow?.cancelled ? 'cancelled' : ['running', 'completed', 'failed', 'cancelled'].includes(execution.status) ? execution.status : 'pending'
  const executionText = { pending: '尚无已确认的执行状态', running: '执行仍在进行，等待最终结果', completed: '执行已完成；验收结果请逐条查看验证状态', failed: '执行失败', cancelled: '执行或流程已取消' }
  const runtimeStatus = text(runtime.status) || 'unverified'
  return {
    implementation: { status: submitted ? 'submitted' : 'pending', text: submitted ? text(flow?.gateNote) || '开发结果已提交，等待逐条验收验证' : '开发结果尚未提交', files },
    verification: { total: 0, pending: 0, pass: 0, fail: 0, uncovered: 0, ...ledger?.counts },
    runtime: { status: runtimeStatus, text: text(runtime.reason) || text(runtime.text) || (runtimeStatus === 'verified' ? '运行中的宿主与客户端版本已验证' : '运行中的宿主与客户端版本尚未验证') },
    execution: { status, text: status === 'cancelled' ? executionText.cancelled : text(execution.text) || executionText[status] },
    review: reportCounts(flow?.review, 'angles'),
    test: reportCounts(flow?.test, 'directions'),
  }
}
