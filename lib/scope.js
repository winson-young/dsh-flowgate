/**
 * scope 的授权口径：命令清单条目怎么拆、执行目录怎么算、提交时怎么规范化。
 *
 * 这些函数原来都在 lib/index.js 里，与工具实现、HTTP 路由、工作台名单混在一个 9000 行的文件里。
 * 它们共同的形状是「只读入参、只算结果」——没有 IO、没有流程状态、没有宿主服务，
 * 所以能整体搬出来单独测，也让 index.js 只剩「把判定接到工具与路由上」。
 *
 * 这里不重复命令词法：切段、逃逸检查、归一写法、只读白名单都在 lib/shellchain.js（G34）。
 * 本模块只决定「清单里存什么形状、按什么目录匹配」，是授权口径而不是词法。
 */
import { lstatSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { noAcceptanceDeclarationOf, normalizeCriteria } from './acceptance.js'
import { SCOPE_DIR_SUFFIX, SHELL_MULTILINE, broadSegmentIssue, chainCoveredBy, commandCoveredBy, escapingCommandKind, normalizeCommand, normalizeScopeDir, segmentEscape, splitCommandChain } from './shellchain.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = 'f40bf7b973b3c9e3266c2af16bcb26e766fb9ba8249a9b4caeb01417ffb41b88'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/** 执行拒绝与清单体检共用下一步提示。 */
export function inlineCommandGuidance() {
  return [
    '内联命令本身在任何阶段都不会执行，也无法补录到 scope.commands。',
    '核对逻辑可读源码（read / ops_read_files / ops_grep）。只检查 JavaScript 语法可用 `node --check <文件>`。',
    '语法检查不执行代码，按 G44 不能代替验收所需的实际运行证据。',
    '需要执行验证时，优先使用仓库里已有、可审查的测试脚本，在 S1 对齐确认中列出运行命令。',
    '如需新增或修改脚本，同时把脚本列入「本次会动的文件」。批准后在 S2 用文件工具编写，再于 S2 / S4 执行已批准的命令。',
  ]
}

function entryEscapeExit(kind) {
  if (kind === 'output') return '（`--output` 不能补录。需要保存内容时，使用按冻结 scope 核对目标的文件工具。）'
  return '\n' + inlineCommandGuidance().join('\n')
}

/** 插件自己的数据目录名：工具层一律不许写（见 index.js 的 targetDenial）。 */
export const DATA_DIR = '.dsh-flowgate'

/** 已知的宿主只读刷新入口仍需本流程用户确认。 */
export function isToolExemptionEligible(name) {
  return name === 'unlag_refresh'
}

/** scope 命令清单的上限：单条长度与条数。清单是要用户逐个过目的，不能变成一堵墙。 */
export const SCOPE_COMMAND_LIMIT = 300
export const SCOPE_COMMAND_MAX = 20
/**
 * 待补文件队列的上限。
 *
 * 与命令队列同一个量级：门禁上要能一次问完，又不能变成一堵墙。
 * 到顶之后新条目不再入队，只留审计——队列是给用户做决定的，不是日志。
 */
export const SCOPE_FILE_MAX = 20
/** scope 影响面清单（本次会动的共用契约）的上限：单条长度与条数。 */
export const SCOPE_CONTRACT_LIMIT = 400
export const SCOPE_CONTRACT_MAX = 12
/**
 * 功能清单的上限：条数与单条文本长度。
 *
 * 它和命令清单、文件清单不是一回事——那两份是给机器判的（守卫按文件白名单放行、
 * 体检按命令清单核对），用户只需批准；这一份反过来，是用户在门禁上真正要读的那一屏。
 * 所以条数比命令清单紧（12 对 20）：一屏读不完的清单，用户会直接滑过去。
 */
export const SCOPE_FEATURE_MAX = 12
export const SCOPE_FEATURE_TEXT_LIMIT = 400

/** 只留字符串元素的数组：scope 里的每个清单都可能被 Agent 填成别的类型。 */
const strings = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [])

/**
 * 拆一条清单条目：`{command, dir, explicitDir}`。
 * 目录后缀非法（绝对路径、含 ..、空方括号）时返回 null——这种条目不能被当成一条普通命令存下来。
 */
export function parseScopeCommand(entry) {
  const text = typeof entry === 'string' ? entry.trim() : ''
  if (!text) return null
  const match = SCOPE_DIR_SUFFIX.exec(text)
  if (!match) return { command: text, dir: '.', explicitDir: false }
  const dir = normalizeScopeDir(match[1])
  if (!dir) return null
  const command = text.slice(0, match.index).trim()
  if (!command) return null
  // 一个条目只能声明一个执行目录。剥掉末尾后缀后还剩一个方括号后缀，说明作者写了两个目录：
  // 留着它会被当成「在目录 b 里跑 `npm run build [a]`」，命令和目录都错位，所以判无效。
  if (SCOPE_DIR_SUFFIX.test(command)) return null
  return { command, dir, explicitDir: true }
}

/** 把目录后缀拼回条目：根目录不带后缀，与「默认只认流程根」是同一个意思。 */
export function scopeCommandEntry(command, dir) {
  const normalized = normalizeScopeDir(dir)
  if (normalized === null || normalized !== dir) return null
  const text = normalized === '.' ? command : command + ' [' + normalized + ']'
  const parsed = parseScopeCommand(text)
  return parsed?.command === command && parsed.dir === normalized && text.length <= SCOPE_COMMAND_LIMIT ? text : null
}

/**
 * 把一条清单条目说成「命令 + 在哪跑」两件事。
 *
 * 清单里存的是 `npm run build [packages/web]`：方括号是给人看的执行目录标记，
 * 不属于命令本体。把这串原文直接拼进提示词，Agent 会连方括号一起执行，
 * 「照抄清单」就变成了一条对不上的新命令——正是 G25 里那种同一条命令三种口径。
 */
export function describeScopeCommand(entry) {
  const parsed = parseScopeCommand(entry)
  if (!parsed) return entry
  return parsed.dir === '.' ? parsed.command : parsed.command + '（在 ' + parsed.dir + ' 目录执行）'
}

/**
 * 一次命令判定的执行目录，相对流程根（根为 `.`）。
 *
 * 清单条目里的目录后缀与 files_expected_to_change 用的是同一个基准（flow.cwd），
 * 不是 git 仓库根：同一份 scope 里两套基准会让「这条命令在哪个目录跑」出现两种答案。
 */
export function commandDirKey(root, cwd) {
  const base = typeof root === 'string' && root ? root : process.cwd()
  const actual = typeof cwd === 'string' && cwd ? cwd : base
  const rel = relative(resolve(base), resolve(actual))
  if (!rel) return '.'
  return rel.replaceAll(sep, '/')
}

/**
 * 相对路径的第一个路径段是不是「..」——只认整段，不认字符前缀。
 *
 * 项目里确实可以有叫 `..notes.txt` 的文件、叫 `..缓存` 的目录：它们的第一段是
 * `..notes.txt`，不是 `..`。按字符前缀判会把这类合法条目当成越界剔除，scope 永远
 * 收不进这个文件，写操作也永远被拒——而且报错还写着「该文件不在冻结 scope 内」，
 * 与 scope 里明明声明了它自相矛盾（N09 / G52）。
 */
export function isOutsideRelative(rel) {
  if (!rel) return false
  return String(rel).split(/[\\/]/u)[0] === '..'
}

/** 流程根之外（含另一盘符）的目录不可能被任何条目覆盖，单列出来好写拒绝文案。 */
export function isOutsideFlowRoot(dirKey) {
  return isOutsideRelative(dirKey) || isAbsolute(dirKey) || /^[A-Za-z]:/u.test(dirKey)
}

/**
 * 把请求的执行目录落到流程根之内，并给出两个坐标：请求写法（requestedDir）与实际位置（dir）。
 *
 * 越界与「目录不存在」是拒绝理由；两种写法指向同一目录（链接、junction、8.3 短名、
 * 盘符大小写）不是拒绝理由，只是需要事后能对上账的差异（G65）。
 */
export function executionDirectory(root, requested) {
  const absolute = resolve(root, requested ?? root)
  const requestedDir = commandDirKey(root, absolute)
  let realRoot, cwd
  try {
    realRoot = realpathSync.native(root)
    cwd = realpathSync.native(absolute)
    if (!statSync(cwd).isDirectory()) throw new Error('目标不是目录')
  } catch (error) {
    // G56：路径本身可能不存在，realRoot 也就取不到：这时照样把流程根念出来，用调用方
    // 传进来的 root。Agent 要凭这两个路径判断是自己写错了目录，还是流程根本身
    // 根本不是它以为的那个仓库（E2E-01 那种情形下后者才是真因）。
    return {
      cwd: absolute,
      dir: requestedDir,
      requestedDir,
      alias: null,
      error: '无法确认执行目录（' + (error.code ?? error.message) + '）：请求 ' + absolute + '，流程根 ' + root,
    }
  }
  const dir = commandDirKey(realRoot, cwd)
  if (isOutsideFlowRoot(requestedDir) || isOutsideFlowRoot(dir)) {
    return { cwd, dir, requestedDir, alias: null, error: '执行目录不在流程根目录之内：请求 ' + absolute + '，流程根 ' + realRoot }
  }
  /**
   * 同一个目录可以有两种写法：符号链接、junction、Windows 8.3 短名、盘符大小写。
   * 以前「请求的写法 ≠ 实际位置」直接当错误拒绝，于是 packages/link 这种别名目录里的
   * 命令永远跑不了，而它其实就在流程根之内（G65）。
   *
   * 越界仍由上面那道 isOutsideFlowRoot 判——判据是「实际落在哪」，不是「怎么写的」；
   * 这里只把两种写法的差异如实记下来，由审计与回执念出来，供事后核对。
   */
  const alias = compareKey(requestedDir) === compareKey(dir)
    ? null
    : '执行目录经链接或别名解析到流程根内的另一位置：请求 ' + absolute + '，实际 ' + cwd + '，流程根 ' + realRoot
  return { cwd, dir, requestedDir, alias, error: null }
}

/** Windows 路径大小写不敏感，比较 scope 时必须统一大小写，否则 scope 内的文件会被误拒。 */
export const compareKey = (value) => (process.platform === 'win32' ? String(value).toLowerCase() : String(value))

/**
 * 两片目录算不算「同一片活儿」：同一个目录，或一者在另一者的子树里。
 *
 * 判据必须是路径段，不能是字符前缀——`/repo` 与 `/repo2` 只差一个字符，
 * 却是两个互不相干的项目。裸 `startsWith` 会把它们判成重叠，与 G52 是同一类错误：
 * 把排版当内容。所以比较前都过 `compareKey(resolve(...))`，拼前缀时补上分隔符。
 *
 * 这个函数只回答「位置有没有交叉」，不回答「谁有权动这些文件」——后者永远是会话与当前
 * 流程的清单（G07）。两件事分开写，下一次改动才不会把它们混在一起。
 */
export function directoriesOverlap(a, b) {
  const left = directoryKeyOf(a)
  const right = directoryKeyOf(b)
  if (!left || !right) return false
  return left === right || isUnderPath(left, right) || isUnderPath(right, left)
}

/**
 * `inner` 落在 `outer` 的子树里（不含相等）。两边都必须是 directoryKeyOf 的产物。
 *
 * 补分隔符这一步不能省：`/repo` 加 `/` 才是 `/repo/`，否则 `/repo2/x` 会被判成它的后代。
 */
export function isUnderPath(inner, outer) {
  if (!inner || !outer) return false
  const prefix = outer.endsWith(sep) ? outer : outer + sep
  return inner.startsWith(prefix)
}

/** 目录的比较键：绝对化 + 平台大小写折叠。空值返回空串，调用方据此判「不知道」。 */
export function directoryKeyOf(value) {
  if (typeof value !== 'string' || !value) return ''
  return compareKey(resolve(value))
}

/**
 * `child` 相对 `parent` 的位置：同目录 / 上层 / 下层 / 不相干。
 *
 * 名字站在「谁来看」这一侧：`relationOf(流程目录, 我这个会话的目录)` 得到 'ancestor'，
 * 意思是那条流程在我的上级目录。界面按它说「上级目录 / 子目录 / 同目录」。
 */
export function overlapRelationOf(child, parent) {
  const inner = directoryKeyOf(child)
  const outer = directoryKeyOf(parent)
  if (!inner || !outer) return 'none'
  if (inner === outer) return 'same'
  if (isUnderPath(outer, inner)) return 'ancestor'
  if (isUnderPath(inner, outer)) return 'descendant'
  return 'none'
}

/** 待补命令必须按执行目录精确核对，不能拿别的目录里的同名命令抵账。 */
export function scopeCommandCoveredInDirectory(commands, command, dir) {
  const chain = splitCommandChain(command)
  if (!chain.ok) return false
  const allowed = commands.map(parseScopeCommand).filter((entry) => entry && compareKey(entry.dir) === compareKey(dir))
  return chainCoveredBy(chain.segments, allowed.map((entry) => entry.command))
}

/** 仅清掉已被新冻结 scope 覆盖且现场完整的命令。 */
export function uncoveredScopeCommands(entries, frozen) {
  const commands = Array.isArray(frozen?.in_scope?.commands) ? frozen.in_scope.commands : []
  return (entries ?? []).filter((entry) => {
    if (!entry?.command || entry.directoryError || entry.truncated) return true
    return !scopeCommandCoveredInDirectory(commands, entry.command, entry.dir ?? '.')
  })
}

/** 入队、工作台投影和实际补录共用同一条校验路径。 */
export function validateCommandSupplement(root, entry) {
  const invalid = (code, reason) => ({ ok: false, code, message: reason })
  const { command, dir, cwd, directoryError, truncated } = entry ?? {}
  if (directoryError) return invalid('invalid-directory', '无法补录执行目录 ' + (dir ?? '未知') + ' 的命令。' + directoryError + '。')
  const invalidDirectory = (reason) => invalid('invalid-directory', '无法补录执行目录 ' + (dir ?? '未知') + ' 的命令。' + reason)
  if (typeof dir !== 'string' || normalizeScopeDir(dir) !== dir) return invalidDirectory('执行目录无法写入清单。')
  const directory = executionDirectory(root, resolve(root, dir))
  if (directory.error) return invalidDirectory(directory.error + '。')
  if (cwd && compareKey(directory.cwd) !== compareKey(cwd)) return invalidDirectory('目录已变更。')
  if (truncated) return invalid('entry-too-long', '命令原文不完整，不能补进清单。')
  if (typeof command !== 'string' || !command.trim()) return invalid('empty-command', '空命令不能补进清单。')
  const chain = splitCommandChain(command)
  if (!chain.ok) return invalid('invalid-command', '命令不能补进清单：' + chain.reason)
  const blocked = chain.segments.find((segment) => segmentEscape(segment))
  if (blocked) {
    return invalid('invalid-command', '命令不能补进清单：' + segmentEscape(blocked) + '。' + entryEscapeExit(escapingCommandKind(blocked)))
  }
  const broad = broadSegmentIssue(chain.segments)
  if (broad) return invalid('over-broad-command', '命令不能补进清单：' + broad)
  const canonical = normalizeCommand(command)
  if (!canonical) return invalid('empty-command', '这条被拒命令只有输出收尾，没有可执行的命令本体，不能补进清单。')
  const text = scopeCommandEntry(canonical, dir)
  if (!text) return invalid('invalid-entry', '命令无法完整写入清单。条目最多 ' + SCOPE_COMMAND_LIMIT + ' 字（含目录后缀），且命令末尾不能与目录标记混淆。')
  return { ok: true, text, canonical, dir }
}
export function commandSupplementContext(flow) {
  const fromFrozen = () => flow.scope?.data ? pendingScopeFromFrozen(flow.scope.data) : null
  const draft = flow.scope?.frozen ? fromFrozen() : (flow.scopeCycle?.draft ?? fromFrozen())
  const commands = Array.isArray(draft?.commands) ? draft.commands : []
  return { draft, commands, remaining: Math.max(0, SCOPE_COMMAND_MAX - commands.length) }
}

export const commandSupplementCapacityMessage = '命令清单最多 ' + SCOPE_COMMAND_MAX + ' 条，请先删掉不再需要的条目。'

export function assessCommandSupplement(root, entry, context) {
  const candidate = validateCommandSupplement(root, entry)
  if (!candidate.ok) return candidate
  if (!context.draft) return { ok: false, code: 'missing-scope', message: '当前还没有 scope 草稿，先让 Agent 提交对齐确认与 scope。' }
  if (scopeCommandCoveredInDirectory(context.commands, candidate.canonical, candidate.dir)) {
    return { ok: false, code: 'already-covered', message: '这条命令及其执行目录已在 scope 清单里，不需要再补。' }
  }
  if (!context.remaining) return { ok: false, code: 'scope-full', message: commandSupplementCapacityMessage }
  return candidate
}

/**
 * 功能清单：用户在门禁上真正要核的那一屏。
 *
 * 规范化以「别把 Agent 的话改掉」为先：只去空白、裁长度，不合并、不排序、不重写。
 * 写法不合法时报错退回而不是静默丢弃——丢掉一条功能的后果是用户根本看不见它，
 * 而它可能正是这次需求的核心。这与文件清单不同：越界文件剔掉是「这条授权不生效」，
 * 用户仍然看得见被剔的那一行；功能条目被丢是无声的。
 */
function normalizeFeatures(source) {
  const list = Array.isArray(source) ? source : []
  const features = []
  const errors = []
  const ids = new Set()
  const text = (value) => (typeof value === 'string' ? value.trim().slice(0, SCOPE_FEATURE_TEXT_LIMIT) : '')
  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push('功能清单里有一条不是对象：' + String(entry).slice(0, 60))
      continue
    }
    const id = typeof entry.id === 'string' ? entry.id.trim().slice(0, 40) : ''
    const what = text(entry.what)
    if (!id) {
      errors.push('功能清单里有一条没有 id：' + (what || '（也没写做什么）').slice(0, 60))
      continue
    }
    if (!what) {
      errors.push('功能 ' + id + ' 没写「做完之后用户能做什么」')
      continue
    }
    if (ids.has(id)) {
      errors.push('功能 id 重复：' + id + '——用户提意见时会点名这个 id，重号等于指错人')
      continue
    }
    if (features.length >= SCOPE_FEATURE_MAX) {
      errors.push('共 ' + list.length + ' 条功能，超过上限 ' + SCOPE_FEATURE_MAX + ' 条')
      break
    }
    ids.add(id)
    const acs = []
    for (const item of strings(entry.acs)) {
      const ac = item.trim()
      if (ac && !acs.includes(ac)) acs.push(ac)
    }
    features.push({
      id,
      what,
      ...(text(entry.why) ? { why: text(entry.why) } : {}),
      done_when: text(entry.done_when),
      ...(text(entry.not_doing) ? { not_doing: text(entry.not_doing) } : {}),
      acs,
    })
  }
  return { features, errors }
}

/**
 * 提交时规范化 scope：文件白名单转成项目内相对路径，越界条目剔除并回报。
 * 越界条目不能静默丢弃——要让 Agent 和用户都看见「你声明的这条不算数」。
 */
export function normalizePendingScope(cwd, scope) {
  const source = scope && typeof scope === 'object' ? scope : {}
  const files = []
  const dropped = []
  for (const entry of Array.isArray(source.files_expected_to_change) ? source.files_expected_to_change : []) {
    const normalized = normalizeScopeEntry(cwd, entry)
    if (normalized === null) dropped.push(String(entry))
    else {
      const result = scopeFileDeclaration(cwd, entry, normalized)
      if (!result.ok) dropped.push(String(entry) + '（' + result.message + '）')
      else if (!files.includes(result.file)) files.push(result.file)
    }
  }
  // 「本次会动的共用契约与已知约束」：S1 必须显式声明影响面。
  // 缺了它，评审只能猜「这条发现算不算本次开发范围内的」，最终就退化成照 diff 挑刺。
  const contracts = []
  for (const entry of strings(source.shared_contracts)) {
    const text = entry.trim().slice(0, SCOPE_CONTRACT_LIMIT)
    if (!text || contracts.includes(text) || contracts.length >= SCOPE_CONTRACT_MAX) continue
    contracts.push(text)
  }
  // 命令清单是用户逐条过目的授权：无效条目不能静默剔掉。
  // 原来 `node -e *` 这种永远不可能被放行的条目会被安静存下来——界面显示有这条，
  // 实际每次都被逃逸检查拦掉，用户与 Agent 都以为「已经授权过了」。
  const commands = []
  const commandErrors = []
  for (const entry of strings(source.commands)) {
    if (SHELL_MULTILINE.test(entry)) {
      commandErrors.push('这条命令含换行：换行是命令分隔符：' + entry.slice(0, 60))
      continue
    }
    const text = entry.trim()
    if (!text) {
      commandErrors.push('有一条空命令条目')
      continue
    }
    if (text.length > SCOPE_COMMAND_LIMIT) {
      commandErrors.push('这条命令超过 ' + SCOPE_COMMAND_LIMIT + ' 字：' + text.slice(0, 60) + '…')
      continue
    }
    // 条目可能带目录后缀（`npm run build [packages/web]`）：后缀不是要执行的命令，
    // 逃逸检查必须只看剥掉后缀的那一段，否则 `[.]` 里的字符会干扰判定；
    // 反过来，后缀本身非法（绝对路径、含 ..、空方括号）时这条条目根本没法生效，必须报错而不是存下来。
    const parsed = parseScopeCommand(text)
    if (!parsed) {
      commandErrors.push('这条命令的目录后缀无效（只能是流程根之内的相对目录，不要用绝对路径或 ..）：' + text)
      continue
    }
    // 判定与真实放行同源：用执行侧同一个切分器，按段报错，别让用户对着整条命令猜是哪一段坏了。
    const chain = splitCommandChain(parsed.command)
    if (!chain.ok) {
      commandErrors.push('这条命令永远不会被放行（' + chain.reason + '）：' + text)
      continue
    }
    const escaped = chain.segments
      .map((segment, index) => ({ index, escape: segmentEscape(segment), segment }))
      .find((hit) => hit.escape)
    if (escaped) {
      commandErrors.push('这条命令的第 ' + (escaped.index + 1) + ' 段含' + escaped.escape +
        '，永远不会被放行：' + text + entryEscapeExit(escapingCommandKind(escaped.segment)))
      continue
    }
    // 清单里存规范写法，不存原文里的噪音：用户批准 `npm test 2>&1 | tail -20`，
    // 存进来的是 `npm test`。门禁上显示什么、提示词给 Agent 什么、执行与体检比什么，
    // 从此都是同一串——用户不需要理解「原文」与「身份」的区别，也就抄不错。
    const canonical = normalizeCommand(parsed.command)
    if (!canonical) {
      commandErrors.push('这条命令只有输出收尾（例如 2>&1、| tail -20），剥掉后没有实际命令：' + text)
      continue
    }
    const stored = scopeCommandEntry(canonical, parsed.dir)
    if (!stored) {
      commandErrors.push('这条命令规范化后无法作为清单条目：' + text)
      continue
    }
    if (commands.includes(stored)) continue
    commands.push(stored)
  }
  if (commands.length > SCOPE_COMMAND_MAX) {
    commandErrors.push('共 ' + commands.length + ' 条命令，超过上限 ' + SCOPE_COMMAND_MAX + ' 条')
  }
  // 来源标注只服务体检与界面解释，不进冻结的 scope.json：
  // 它是「怎么想出来的」过程记录，不是这份授权的条款，混进冻结结构会让每次推导变化都像改了授权。
  const commandSources = []
  for (const entry of Array.isArray(source.command_sources) ? source.command_sources : []) {
    if (!entry || typeof entry !== 'object') continue
    const command = typeof entry.command === 'string' ? entry.command.trim() : ''
    if (!command) continue
    // Agent 自填的来源命令是原文（可能带 2>&1 | tail -20，也可能连方括号目录一起照抄），
    // 清单里存的却是归一后的条目。按严格相等比，来源标注会被静默丢掉；
    // 存的时候也直接存命中的那条清单条目，界面按同一条串比对才显示得出来。
    const stored = commands.find((item) => commandCoveredBy([item], command))
    if (!stored) continue
    if (commandSources.some((item) => item.command === stored)) continue
    commandSources.push({
      command: stored,
      from: typeof entry.from === 'string' ? entry.from.trim().slice(0, 200) : '',
    })
  }
  const featureResult = normalizeFeatures(source.features)
  return {
    scope: {
      files_expected_to_change: files,
      // 允许直接执行的命令清单：用户批准 scope 时一并过目，S2/S4 命中即放行。
      commands,
      command_sources: commandSources,
      // 这次要做成的事：用户判断「是不是我要的东西」的唯一依据。
      features: featureResult.features,
      shared_contracts: contracts,
      out_of_scope_explicitly: strings(source.out_of_scope_explicitly),
      acceptance_criteria: normalizeCriteria(source.acceptance_criteria),
    },
    dropped,
    commandErrors,
    featureErrors: featureResult.errors,
  }
}

/**
 * 冻结 scope 反推成可编辑草稿。
 *
 * 退回 S1 补命令清单时用它把原来批准过的那份 scope 抄回来：
 * 用户要补的是一条命令，不是从零重写文件清单与验收标准。
 */
export function pendingScopeFromFrozen(frozen) {
  const inScope = frozen?.in_scope ?? {}
  return {
    files_expected_to_change: strings(inScope.files_expected_to_change),
    commands: strings(inScope.commands),
    command_sources: [],
    features: Array.isArray(inScope.features) ? inScope.features.slice() : [],
    shared_contracts: Array.isArray(inScope.shared_contracts) ? inScope.shared_contracts.slice() : [],
    out_of_scope_explicitly: strings(frozen?.out_of_scope_explicitly),
    acceptance_criteria: Array.isArray(frozen?.acceptance_criteria) ? frozen.acceptance_criteria.slice() : [],
  }
}

/** G76：文件授权按真实位置匹配。新文件从最近存在的目录推导计划落点。 */
export function inspectScopeFile(cwd, path, { realpath = realpathSync.native, lstat = lstatSync } = {}) {
  const reject = (reason, message) => ({ ok: false, reason, message })
  if (typeof path !== 'string' || !path.trim() || /[\u0000-\u001f\u007f]/u.test(path)) {
    return reject('invalid', '文件路径必须明确，不能包含控制字符。')
  }
  if (sep === '\\' && (/^[A-Za-z]:(?![\\/])/u.test(path) ||
      path.replace(/^[A-Za-z]:/u, '').split(/[\\/]/u).some((part) =>
        part.includes(':') || (part !== '.' && part !== '..' && /[. ]$/u.test(part))))) {
    return reject('invalid', '文件路径使用了不明确的 Windows 路径写法。')
  }
  if (path.endsWith('/') || (sep === '\\' && path.endsWith('\\'))) {
    return reject('directory', 'scope 只允许精确文件目标，不接受目录。')
  }
  const root = resolve(cwd)
  const requested = resolve(root, path)
  const logical = normalizeScopeEntry(root, requested)
  if (!logical) return reject('outside-root', '文件目标不在流程根目录内，或指向流程根目录本身。')
  if (isInsideDataDir(logical)) return reject('data-dir', '流程数据目录由插件自身维护，不接受工具写入。')
  const unverified = () => reject('unverified', '无法确认文件目标的真实位置。')
  try {
    const realRoot = realpath(root)
    // 父目录段只可折叠已知真实目录，避免目录别名改变它的含义。
    const spelling = sep === '\\' ? path.replaceAll('\\', '/') : path
    for (const segment of spelling.matchAll(/(?:^|\/)\.\.(?=\/|$)/gu)) {
      const prefix = resolve(root, spelling.slice(0, segment.index))
      const key = commandDirKey(root, prefix)
      if (isOutsideFlowRoot(key) || isInsideDataDir(key)) return unverified()
      const actual = realpath(prefix)
      if (compareKey(actual) !== compareKey(resolve(realRoot, key)) || !lstat(actual).isDirectory()) return unverified()
    }
    let ancestor = requested
    while (ancestor !== root) {
      let entry
      try {
        entry = lstat(ancestor)
      } catch (error) {
        if (error?.code !== 'ENOENT') return unverified()
        ancestor = dirname(ancestor)
        continue
      }
      // 叶子链接的文件工具语义不统一，有些工具操作的是链接条目本身。
      if (ancestor === requested && entry.isSymbolicLink()) {
        return reject('unverified', '文件目标本身是符号链接，请声明并操作真实文件。')
      }
      const actual = realpath(ancestor)
      const file = normalizeScopeEntry(realRoot, resolve(actual, relative(ancestor, requested)))
      if (!file) return reject('outside-root', '文件目标的真实位置不在流程根目录内。')
      if (isInsideDataDir(file)) return reject('data-dir', '文件目标的真实位置在流程数据目录内，不接受工具写入。')
      if (ancestor === requested) {
        if (entry.isDirectory()) return reject('directory', 'scope 只允许精确文件目标，不接受目录。')
        if (!entry.isFile()) return unverified()
      } else if (!lstat(actual).isDirectory()) return unverified()
      return { ok: true, file }
    }
    return { ok: true, file: logical }
  } catch {
    return unverified()
  }
}

function scopeFileDeclaration(cwd, path, file) {
  const result = inspectScopeFile(cwd, path)
  if (result.ok && compareKey(file) !== compareKey(result.file)) {
    return { ok: false, message: '请声明真实文件路径「' + result.file + '」。' }
  }
  return result
}

/** 只追加文件和命令，沿用已冻结条款，生成一份独立的待批 scope。 */
export function appendScopeEntries(frozen, entries, cwd = process.cwd()) {
  if (!frozen?.in_scope || !Array.isArray(frozen.in_scope.files_expected_to_change)) {
    throw new Error('没有已冻结的 scope 可供追加。')
  }
  if (!entries || typeof entries !== 'object' || Array.isArray(entries) ||
    Reflect.ownKeys(entries).some((key) => key !== 'files' && key !== 'commands') ||
    (Object.hasOwn(entries, 'files') && !Array.isArray(entries.files)) ||
    (Object.hasOwn(entries, 'commands') && !Array.isArray(entries.commands))) {
    throw new Error('scope 追加只接受 files 和 commands 数组，禁止删除或替换已冻结条款。')
  }
  const draft = structuredClone(pendingScopeFromFrozen(frozen))
  for (const entry of Object.hasOwn(entries, 'files') ? entries.files : []) {
    const path = typeof entry === 'string' ? entry.replaceAll('\\', '/') : ''
    const file = normalizeScopeEntry(cwd, path)
    if (!file || isOutsideFlowRoot(file) || /[\u0000-\u001f\u007f]/u.test(path) ||
      /^[A-Za-z]:(?!\/)/u.test(path) || /\/$/u.test(path) || isInsideDataDir(file)) {
      throw new Error('scope 文件必须是项目根内可授权的路径：' + (path || '（空或无效）'))
    }
    const result = scopeFileDeclaration(cwd, path, file)
    if (!result.ok) throw new Error('scope 文件必须是项目根内可授权的路径：' + path + '（' + result.message + '）')
    if (!draft.files_expected_to_change.includes(result.file)) draft.files_expected_to_change.push(result.file)
  }
  for (const entry of Object.hasOwn(entries, 'commands') ? entries.commands : []) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
      Reflect.ownKeys(entry).some((key) => key !== 'command' && key !== 'dir') ||
      !Object.hasOwn(entry, 'command') || typeof entry.command !== 'string' ||
      (Object.hasOwn(entry, 'dir') && typeof entry.dir !== 'string')) {
      throw new Error('每条追加命令必须声明 command，并可另填执行目录 dir。')
    }
    const { command, dir: inputDir = '.' } = entry
    if (SHELL_MULTILINE.test(command) || SCOPE_DIR_SUFFIX.test(command.trim())) {
      throw new Error('追加命令不能包含换行或目录后缀，请在 dir 中单独声明执行目录。')
    }
    const dir = normalizeScopeDir(inputDir)
    const normalizedEntry = dir === null ? null : scopeCommandEntry(command.trim(), dir)
    if (!normalizedEntry || /[\u0000-\u001f\u007f]/u.test(inputDir)) {
      throw new Error('追加命令或执行目录无效，条目最多 ' + SCOPE_COMMAND_LIMIT + ' 字（含目录后缀）。')
    }
    const candidate = validateCommandSupplement(cwd, { command, dir })
    if (!candidate.ok) throw new Error(candidate.message)
    // 只去掉完全相同的清单条目，不能用通配或分段覆盖关系吃掉用户显式追加的命令。
    if (!draft.commands.includes(candidate.text)) {
      if (draft.commands.length >= SCOPE_COMMAND_MAX) throw new Error(commandSupplementCapacityMessage)
      draft.commands.push(candidate.text)
    }
  }
  return draft
}

// 指纹只盖「用户批准过的条款」：冻结时刻、托管格式位、解除时刻与「何时接受缺口」
// 都属于元数据，留在落盘副本里（scope.json 是给人看的凭据），不进 flow.scope.data。
// 这样 lib/provenance.js 的 stable 才能全量序列化，不必按字段名猜哪些该跳过。
//
// 这里必须一直是「剥壳」而不是「挑字段」：漏剥一个元数据字段，指纹就会跟着时钟变；
// 多剥一个条款字段，取消一个约束就不需要重新批准——两个方向都是判据 1 的破口。
export function frozenTermsOf(frozen) {
  const {
    frozen_at: _frozenAt,
    warded: _warded,
    released_at: _releasedAt,
    release_reason: _releaseReason,
    ...terms
  } = frozen
  if (terms.scope_risks) {
    const { at: _acceptedAt, ...risks } = terms.scope_risks
    terms.scope_risks = risks
  }
  return terms
}

// 按批准时的顺序呈现原始条目，授权与工作台直接共享这份投影。
export function scopeViewOf(flow) {
  const { data, frozenAt = null } = flow?.scope ?? {}
  const list = (entries) => Array.isArray(entries) ? entries.slice() : []
  return {
    files: list(data?.in_scope?.files_expected_to_change),
    commands: list(data?.in_scope?.commands),
    // 功能清单随授权一起投影：工作台在 S2 之后仍要能回答「这次是为了做成哪几件事」。
    features: list(data?.in_scope?.features),
    outOfScope: list(data?.out_of_scope_explicitly),
    acceptance: list(data?.acceptance_criteria),
    // 零验收项的豁免理由随授权一起投影：冻结之后账本是 0 条，界面要能回答
    // 「为什么这次不验」，而不是让用户以为清单漏了。
    noAcceptance: noAcceptanceDeclarationOf(data ?? {}),
    frozenAt,
  }
}
/**
 * 清单对账：清单点了哪些文件、这一轮实际动了哪些。
 *
 * 正向（改动是否在清单内）由调用方的逐行视图表达；反向这一半一直没有，于是
 * 「清单估宽了」这件事从头到尾没人看得见。它是这个系统里唯一能算出来的
 * 「清单准不准」的客观信号。
 *
 * 只陈述不判定：一个文件没动可能完全合法（计划要改、后来发现不用改）。判「空跑」
 * 与「改动全在清单外」是 flow.js 的 judgmentGaps 的事——那两条不是「估宽」，
 * 是开发摘要与 git 事实对不上。
 */
export function reconcileScopeFiles(flow, changes) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) || changes.error) return null
  // scope 还没冻结就没有「那份清单」可对：返回 null，而不是一份 scopeFiles 为 0 的空对账，
  // 否则界面会说「点了 0 个文件，动的全在清单外」——那是在拿不存在的前提下结论。
  if (!flow?.scope?.frozen) return null
  const keyOf = (path) => {
    const normalized = normalizeScopeEntry(flow.cwd, path)
    return normalized ? compareKey(normalized) : null
  }
  const approved = new Map()
  if (flow?.scope?.frozen) {
    scopeViewOf(flow).files.forEach((path, index) => {
      const key = keyOf(path)
      if (key) approved.set(key, { key, position: index + 1, rel: normalizeScopeEntry(flow.cwd, path) })
    })
  }
  const paths = Array.isArray(changes.fileChanges) && changes.fileChanges.length
    ? changes.fileChanges.map((file) => file?.path)
    : [...new Set(Array.isArray(changes.files) ? changes.files : [])]
  const rows = paths
    .filter((path) => typeof path === 'string' && path.trim())
    .map((path) => {
      const key = keyOf(path)
      return { path, key, entry: key ? approved.get(key) : undefined }
    })
  const touched = new Set(rows.filter((row) => row.entry).map((row) => row.key))
  const attribution = changes.attribution
  const attributed = attribution && typeof attribution === 'object' && !Array.isArray(attribution)
    ? {
        absent: Array.isArray(attribution.absent) ? attribution.absent : [],
        unknown: Array.isArray(attribution.unknown) ? attribution.unknown : [],
        preexisting: Array.isArray(attribution.preexisting) ? attribution.preexisting : [],
      }
    : null
  const otherPaths = new Set(attributed ? Object.values(attributed).flat().map(keyOf) : [])
  const sampledPresent = Array.isArray(attribution?.present) ? new Set(attribution.present.map(keyOf)) : null
  const untouched = []
  const unsampled = []
  for (const { key, rel } of approved.values()) {
    if (touched.has(key) || otherPaths.has(key)) continue
    // 清单可能在采集之后补录。未参与当时采样的路径归属待确认。
    if (sampledPresent && !sampledPresent.has(key)) unsampled.push(rel ?? key)
    else untouched.push(rel ?? key)
  }
  return {
    scopeFiles: approved.size,
    changed: rows.length,
    // 老摘要保留 untouched 的历史形状，展示方须在有归因时才将它解释为已确认未改。
    untouched,
    unlisted: rows.filter((row) => !row.entry).map((row) => row.path),
    ...(attributed && { ...attributed, unknown: [...attributed.unknown, ...unsampled] }),
    approved,
  }
}

export function validatedPendingScope(cwd, scope) {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope) || !Array.isArray(scope.files_expected_to_change)) {
    throw new Error('scope.files_expected_to_change 必须在 scope 根层声明为文件数组（不要放在 in_scope 中）。')
  }
  if (!Array.isArray(scope.commands)) {
    throw new Error('scope.commands 必须在 scope 根层声明为命令数组；无需执行命令时请填写 []。')
  }
  const normalized = normalizePendingScope(cwd, scope)
  if (!normalized.scope.files_expected_to_change.length) {
    throw new Error('scope.files_expected_to_change 没有有效的项目内文件，不能提交或冻结空文件清单。' +
      (normalized.dropped.length ? '\n- ' + normalized.dropped.join('\n- ') : ''))
  }
  // 功能条目非法同样当场报错：它不出现在「被剔除」的清单里，用户看不到自己被丢了什么。
  if (normalized.featureErrors.length) {
    throw new Error(
      'scope.features 有无法作为功能清单提交的条目，请先修正再提交：\n- ' +
      normalized.featureErrors.join('\n- ') +
      '\n功能清单是用户在门禁上真正要核的那一屏，所以这里不接受「写进去了但看不见」的形态。',
    )
  }
  // 无效命令条目在这里就报错：静默剔除会让用户以为授权已经生效。
  if (normalized.commandErrors.length) {
    throw new Error(
      'scope.commands 有无法生效的条目，请先修正再提交：\n- ' +
      normalized.commandErrors.join('\n- ') +
      '\n命令清单里的条目会被用户在批准 scope 时逐条过目，所以这里不接受「存下来但永远不生效」的写法。',
    )
  }
  return normalized
}

/** 把任意路径规范成相对 cwd 的 posix 形式，便于与 scope 声明比较。 */
export function normalizeTarget(cwd, target) {
  const absolute = isAbsolute(target) ? target : resolve(cwd, target)
  const rel = relative(cwd, absolute)
  if (isOutsideRelative(rel)) return absolute.replaceAll(sep, '/')
  return rel.replaceAll(sep, '/')
}

/** S1 逐项核对尚待重新批准的补录申请。其条目在重新冻结前独立于授权清单。 */
export function supplementedCommandList(flow) {
  return (Array.isArray(flow?.scopeCycle?.requests) ? flow.scopeCycle.requests : []).map((entry) => entry.entry).filter(Boolean)
}

export function isInsideDataDir(relOrAbs) {
  const key = compareKey(String(relOrAbs).replaceAll('\\', '/'))
  const marker = compareKey(DATA_DIR)
  // 相对形式是「.dsh-flowgate/…」；越界或绝对形式是「../.dsh-flowgate/…」「D:/x/.dsh-flowgate/…」。
  // 只看前缀会把后两种漏掉：子代理的 cwd 可能不在项目根，绝对路径照样能写进来。
  return key === marker || key.startsWith(marker + '/') ||
    key.includes('/' + marker + '/') || key.endsWith('/' + marker)
}

/**
 * 把 scope 条目规范化成项目内的相对路径。项目根之外的条目返回 null（调用方负责剔除并告知）。
 * 这条是 P0-4 的根因：原来绝对路径条目会被 normalizeTarget 原样返回，等于给任意文件开通行证。
 */
export function normalizeScopeEntry(cwd, entry) {
  if (typeof entry !== 'string' || !entry.trim()) return null
  // 用 relative 判定越界：越界会得到以 .. 开头或另一个盘符的绝对路径。
  const absolute = isAbsolute(entry) ? entry : resolve(cwd, entry)
  const rel = relative(cwd, absolute)
  if (!rel || isOutsideRelative(rel) || isAbsolute(rel)) return null
  return rel.replaceAll(sep, '/')
}

/**
 * 「一轮 scope 作业」的全部易失状态，整体生成、整体丢弃。
 *
 * 这些字段的共同点是：含义只在**同一次 scope 作业**内成立。退回 S1 意味着重写方案，
 * 也就是换了一轮——上一轮的待补命令、已拒命令、缺口记录、连续退回次数都不再描述任何
 * 正在发生的事。留着只会让新方案背着旧账：门禁追问一条早就不存在问题的命令，
 * 连续退回计数还会把新方案直接判成「AI 卡死」。
 *
 * 所以不按字段清单清零（漏一个就是一个 G21），而是让「换一轮」等于换掉整个对象：
 * epoch 递增，其余回到初值。清理只发生在 create / rollback / cancel / repair 四处，
 * 而这四处都只替换这一个属性。
 */
export function emptyScopeCycle(epoch = 1) {
  return {
    /** 第几轮 scope 作业；退回 S1 时递增。纯诊断用，也方便日志分辨「这是新的一轮」。 */
    epoch,
    /** 对齐确认随附、尚未冻结的 scope；批准前展示给用户核对。 */
    draft: null,
    /** 提交时被剔除的越界条目，批准前一并展示。 */
    dropped: [],
    /**
     * S1 静态体检出的「验收方案缺口」：声明要跑测试却没有测试命令、集成验收却没有测试文件等。
     * 不拦截提交，但批准 scope 前必须让用户看见并明确接受。
     */
    risks: [],
    /**
     * 上一次提交因验收方案缺口被退回时的缺口原文：界面要能回答「为什么还没让我批准」。
     * 与 risks 分开：后者是「待批准且需确认」，前者是「已被退回」。
     */
    riskLast: [],
    /**
     * 同一批缺口连续被退回的计数：{ signature, count }，null 表示还没被退过。
     * 到 SCOPE_RISK_STRIKE_LIMIT 时不再判死流程，而是停 S1 把选择权交回给人。
     */
    strikes: null,
    /**
     * 补录申请单（G41）：用户把被拒的命令补进清单时，把「现场」一并留在流程里。
     * 举证由 Agent 在重新提交时用 AC 的 verification.commands 补上，不另造自报字段。
     * 作用期就是「退回 S1 到重新批准」这一段，所以随轮次一起作废。
     */
    requests: [],
    /**
     * S1 增补轮（G61）：命令刚补进清单、还没批准的那一段。
     *
     * 补录仍然要回 S1 重新批准——授权边界必须重新过一遍——但不重走对齐确认与追问：
     * 文档原文、三份追问清单、必答面覆盖都还在，只有清单变了。这一轮只剩两步：
     * Agent 把新命令挂到具体验收标准上（flowgate_supplement），用户批准。
     *
     * 与 requests 同寿命：批准之后这批命令就进了冻结清单，指认进度随之作废。
     */
    supplement: null,
    /**
     * 被拒、但用户还没决定补不补的变更性命令。
     *
     * 队列而不是单值：开发期间连拒三条命令，门禁上要能一次问清楚。
     * 出队有三条路——用户点「补」进清单、点「不补」记进 declinedCommands、
     * 或冻结时发现它已经在新清单里（对账出队）。
     */
    pendingCommands: [],
    /**
     * 用户明确放弃授权的命令：不再重复弹窗，但仍然会被拒绝——「不补」只代表知情。
     *
     * 这一条跨轮保留：清掉的话，用户改主意后连「再问一次」的入口都没了。
     * 它在冻结时同样参与对账——命令既然进了新清单，这个「不补」也就过期了。
     */
    declinedCommands: [],
    /**
     * 被拒、但用户还没决定补不补的文件路径（R11）。
     *
     * 与 pendingCommands 同一个形状、同一个位置，因为它们是同一件事的两半：
     * 越界写被拒之后，用户下次到门禁要能看见「有哪些文件被拒过」并逐条决定。
     * 以前文件侧什么都不留，用户只能自己记住路径再手打进补录框——
     * 写错一个字就是补了一条不存在的路径，而系统不会因此拦他。
     */
    pendingFiles: [],
    /**
     * 用户明确放弃授权的文件路径：不再重复入队，但仍然会被拒绝。
     *
     * 「不补」只代表知情，不代表放行——与 declinedCommands 同一条边界。
     */
    declinedFiles: [],
  }
}

/**
 * 待补路径条目的身份：归一化后的路径。
 *
 * 与 queuedCommandKey 不同，这里只按路径去重：同一个文件在 S2 被拒三次，
 * 门禁上应该是一条，不是三条。请求时的原样写法留在 requested 里供人核对。
 */
export function queuedFileKey(entry) {
  return String(entry?.path ?? '')
}

/** 仅清掉已被新冻结 scope 覆盖的待补路径。 */
export function uncoveredScopeFiles(entries, frozen) {
  const files = Array.isArray(frozen?.in_scope?.files_expected_to_change) ? frozen.in_scope.files_expected_to_change : []
  const allowed = new Set(files.map((entry) => String(entry).replaceAll('\\', '/')))
  return (entries ?? []).filter((entry) => !entry?.path || !allowed.has(entry.path))
}

/**
 * 队列条目的身份：命令原文 + 目录 + 失败现场。
 *
 * 任何一项不同都算另一条命令——只按命令文本去重，会把「同一条命令在两个目录下被拒」
 * 合并成一条，用户补录时就会有一条永远补不进去。
 */
export function queuedCommandKey(entry) {
  return JSON.stringify([entry.command, compareKey(entry.dir ?? '.'), entry.cwd ?? null, entry.directoryError ?? null, entry.truncated === true])
}
