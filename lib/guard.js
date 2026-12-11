/**
 * dsh-flowgate · scope 守卫
 *
 * 这里的每一行都在回答同一个问题：这次调用到底能不能碰项目外的世界。
 * 三种调用通道（主 Agent 的 shell、run_code 里的 Node IO、只读子代理的工具层）
 * 必须给出同一个答案——同一串命令在主 Agent 放行、在子代理被拒，
 * 「同一套规则」就只是文档里的一句话（G34）。
 *
 * 因此本模块只做判定、不做执行：它读入参、读 scope 快照，返回 null（放行）
 * 或一句给 Agent 看的拒绝理由。判定所需的词法全部来自 lib/shellchain.js 与 lib/scope.js，
 * 这里不重复实现切段、逃逸或清单比对。
 *
 * 登记表（PASSIVE_TOOLS / READONLY_TOOLS / SHELL_TOOLS / TOOL_TARGETS）集中在这里，
 * 宿主新增工具时只需要改这一处：漏登记一律被拒，这是刻意的默认拒绝。
 */
import { randomUUID } from 'node:crypto'
import { isAbsolute, resolve, sep } from 'node:path'
import { EVENT } from './events.js'
import { isLive, nextGrillWording, reaskMarkerOf, stageRoundOf } from './flow.js'
import { appendEvent, isDirectory, recordShellOutput } from './store.js'
import { commitFlowChange } from './write.js'
import { registerModuleRevision } from './revisions.js'
import { explainToolForwarding, parseToolForwarding } from './tool-forwarding.js'
import { assertionsOf, failedLinesOf } from './output-summary.js'
import { ioTraceOf } from './run-code-io.js'
import { STAGE_LABEL } from './stages.js'
import { SHELL_MULTILINE, chainCoveredBy, escapingCommandKind, localNodeScript, readonlyCommandOk, segmentEscape, splitCommandChain } from './shellchain.js'
import { DATA_DIR, SCOPE_COMMAND_LIMIT, SCOPE_COMMAND_MAX, SCOPE_FILE_MAX, assessCommandSupplement, commandSupplementContext, compareKey, describeScopeCommand, emptyScopeCycle, executionDirectory, isInsideDataDir, normalizeScopeEntry, normalizeTarget, parseScopeCommand, queuedCommandKey, queuedFileKey, scopeViewOf, uncoveredScopeCommands, uncoveredScopeFiles } from './scope.js'

export { normalizeTarget, supplementedCommandList } from './scope.js'

const nowIso = () => new Date().toISOString()

export const FLOWGATE_MODULE_REVISION = '2f5895be372b5570add3f9504e041f2769c7fde892e4e5cfdceab609cdb4d0e3'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

const PASSIVE_TOOLS = new Set([
  // 读取
  'read', 'read_image', 'glob', 'grep',
  'ops_read_files', 'ops_inspect_local_file', 'ops_stat', 'ops_glob', 'ops_grep', 'ops_diff',
  'ops_result', 'ops_load_sdk', 'load_workspace_dependencies', 'working_directory',
  'todo_write', 'present',
  // 会话 / 任务调度
  'job_output', 'job_list', 'job_kill', 'list_agents', 'list_subagent_models',
  'wait_agent', 'send_message', 'interrupt_agent', 'subagent', 'subagent_fork',
  'ask_user_question', 'schedule_list', 'schedule_view', 'schedule_create', 'schedule_edit',
  // 上下文管理
  // 注意 decompress 不在这里：它带 toFile 参数，能把内容写进任意文件，要走写目标判定。
  'compress', 'search_context', 'acp_cache', 'acp_status',
  'acp_read_original_image', 'get_goal', 'update_goal', 'create_goal', 'suggest_workspace_rule',
  // skill 只把说明文本读进上下文，不碰项目磁盘。漏登记会让技能在流程运行期间整体不可用。
  'skill',
  // 网络检索：不碰本地磁盘
  'web_fetch', 'web_search', 'multi_search', 'advanced_search', 'video_search',
  'platform_search', 'domain_search', 'research', 'cache_search', 'free_search_test', 'weather',
  // flowgate 自己的工具：状态变更由插件内部校验，不走文件守卫
  'flowgate_status', 'flowgate_start', 'flowgate_ask', 'flowgate_doc', 'flowgate_gate',
  'flowgate_cancel', 'flowgate_review', 'flowgate_test', 'flowgate_review_run', 'flowgate_test_run',
  'flowgate_wait', 'flowgate_pause', 'flowgate_resume', 'flowgate_cleanup', 'flowgate_evidence',
  // 这两个是 Agent 侧的表态通道（G58 / G67）：它们只改流程状态，且是否生效由用户决定。
  // 漏登记过一次，结果「被拒命令想表态」本身先被默认拒绝拦下——通道必须自己先走得通。
  'flowgate_commands', 'flowgate_allow_tool',
  // flowgate_supplement 是补录闭环的最后一环（G69）：命令补进清单后要挂到验收标准上。
  // 漏登记时，「照缺口文案去做」的第一步就被默认拒绝——文案指的路自己先被锁死。
  'flowgate_supplement', 'flowgate_files',
])

// R14：暂停只能由用户解除，所以文案不能教 Agent 去调 flowgate_resume——那句话以前是
// 拒绝之后再递给它一把钥匙。现在只说「要等用户点」。
export const FLOW_PAUSED_MESSAGE = '流程已暂停，需要用户在工作台点「恢复」后才能继续。'

/**
 * 暂停是附加状态，不是被拒的根因。
 *
 * 越界、未批命令、阶段闸门在暂停之前就已经成立：恢复流程之后它们照样拦。
 * 所以根因那句先说，这里只补一句「现在也做不了」，并且明说暂停不是原因——
 * 否则用户会先恢复、再被同一条拒一次，中间那一轮白跑。
 */
function pausedNote(flow) {
  const label = STAGE_LABEL[flow.stage] ?? flow.stage
  return '另外：流程当前处于暂停状态（' + flow.stage + '，' + label + '）。恢复之后这个操作仍然会被拒绝——'
    + '暂停不是它被拒的原因，先解决上面那一条；流程恢复要等用户在门禁上点「恢复」。'
}

const READONLY_TOOLS = new Set([
  'read', 'read_image', 'glob', 'grep',
  'ops_read_files', 'ops_inspect_local_file', 'ops_stat', 'ops_glob', 'ops_grep', 'ops_diff',
  'job_output',
  'load_workspace_dependencies',
])
const READONLY_OPS_APIS = new Set(['read_files', 'stat', 'glob', 'grep', 'diff', 'result'])

/**
 * shell 类工具的名字。不同 profile 装的 shell 插件不一样（内置 bash、dsh-ops 的
 * ops_bash / ops_pwsh……），只认一个名字等于给自己留后门，所以按名字集合判定。
 */
export const SHELL_TOOLS = new Set(['bash', 'shell', 'exec', 'run_shell', 'terminal', 'ops_bash', 'ops_pwsh', 'ops_powershell', 'powershell', 'pwsh'])

/**
 * 只读白名单与「一段是否只读」的判定都在 lib/shellchain.js：主 Agent 的 shellDenial、
 * 子代理的 readonlyDenial、验收记账三处必须用同一份，否则会出现「执行放行、记账不认」（G34）。
 * 黑名单（原来的 SHELL_WRITE_HINTS）在这个维度上不可能穷举：node -e / python -c /
 * deno eval / npx tsc 都是写通道，实测全部漏网。
 */

/** 审计流水里保留的命令原文上限；超长命令截断并标记，避免一条命令撑爆日志。 */
const SHELL_AUDIT_LIMIT = 200

/**
 * 命令原始输出：每段 4KB，单条命令最多 256KB。
 *
 * 256KB 与结项证据的上限（lib/evidence.js 的 EVIDENCE_LIMIT）同量级，但两者不同源：
 * 这里的上限是「别让一条命令把库撑爆」，证据那份是「别让证据包大到没法复核」。
 */
const OUTPUT_CHUNK = 4 * 1024
const OUTPUT_LIMIT = 256 * 1024

/**
 * 用户声明的「额外只读工具」上限。
 * 宿主新增一个只读工具，插件不认识就一律拒绝——这条默认拒绝本身是对的，
 * 但缺一个用户可控的出口，流程就会被一个刷新入口整段卡死（实机踩到）。
 */
const TOOL_ALLOW_LIMIT = 12
const TOOL_ALLOW_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/u

/**
 * 逃逸检查、无害后缀剥离、多行断言、清单条目后缀、命令比对都在 lib/shellchain.js：
 * 判定单元是「段」而不是「整条串」，这套词法只该有一份实现（G34）。
 * 这里保留的是「哪些命令算只读」与「清单怎么匹配」，都属于授权口径。
 */


/** 正式 SDK 字段逐工具声明；不跨工具猜测参数别名。 */
const TOOL_TARGETS = Object.freeze({
  write: { enumerable: true, fields: [{ name: 'file_path', required: true }] },
  edit: { enumerable: true, fields: [{ name: 'file_path', required: true }] },
  str_replace_editor: { enumerable: true, fields: [{ name: 'path', required: true }] },
  ops_write_file: { enumerable: true, fields: [{ name: 'path', required: true }] },
  ops_edit_file: { enumerable: true, fields: [{ name: 'path', required: true }] },
  ops_remove: { enumerable: true, fields: [{ name: 'path', required: true }] },
  ops_move: { enumerable: true, fields: [{ name: 'path', required: true }, { name: 'to', required: true }] },
  ops_copy: { enumerable: true, fields: [{ name: 'path', required: true }, { name: 'to', required: true }] },
  ops_replace: { enumerable: true, fields: [{ name: 'path', required: true }] },
  decompress: { enumerable: true, fields: [{ name: 'toFile', required: false }] },
  ops_batch: { enumerable: false, mode: 'batch' },
})
const BATCH_TARGETS = Object.freeze({
  copy: TOOL_TARGETS.ops_copy,
  move: TOOL_TARGETS.ops_move,
  remove: TOOL_TARGETS.ops_remove,
})
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const validTargetPath = (value) => typeof value === 'string' && value.trim().length > 0 && !value.includes('\0')

/** 必填字段不可缺失；可选字段只有真正省略时才表示无写入。 */
function targetsFromFields(name, args, declaration) {
  const targets = []
  for (const field of declaration.fields) {
    if (!Object.hasOwn(args, field.name) && !field.required) continue
    if (!validTargetPath(args[field.name])) {
      return { kind: 'unknown', reason: '工具 ' + name + ' 的目标参数 ' + field.name + ' 必须是明确的非空路径，无法核对目标，已拒绝。' }
    }
    targets.push({ path: args[field.name] })
  }
  return targets.length ? { kind: 'targets', targets } : { kind: 'none' }
}

/** null = 未登记；已登记工具明确区分无写入、完整目标与无法核对。 */
function scopeTargetsOf(name, args, cwd) {
  if (!Object.hasOwn(TOOL_TARGETS, name)) return null
  const unknown = (reason) => ({ kind: 'unknown', reason })
  if (!isRecord(args)) return unknown('工具 ' + name + ' 的目标参数格式无效，无法核对目标，已拒绝。')
  const declaration = TOOL_TARGETS[name]
  // 图片恢复会自行选择落盘路径，不能当成普通的无 toFile 上下文恢复。
  if (name === 'decompress' && Object.hasOwn(args, 'imageRef') && args.imageRef !== 'list') {
    return unknown('图片恢复的落盘目标无法静态核对，已拒绝。')
  }
  if (declaration.enumerable) return targetsFromFields(name, args, declaration)

  if (declaration.mode === 'batch') {
    // plan 只创建无效应审计计划；resume 引用的历史计划不能从本次参数证明。
    if (args.action === 'plan') return { kind: 'none' }
    if (Object.hasOwn(args, 'operationsRef')) {
      return unknown('批量操作的分页引用无法静态核对目标路径，已拒绝：请把 operations 直接写进参数再执行。')
    }
    if (args.action !== 'run') return unknown('批量操作的 action 必须是可枚举的 run；历史计划 resume 的目标无法静态核对，已拒绝。')
    if (!Array.isArray(args.operations)) return unknown('批量操作必须显式声明 operations 数组，无法核对目标，已拒绝。')
    if (Object.hasOwn(args, 'root') && !validTargetPath(args.root)) return unknown('批量操作的 root 必须是明确的非空路径，无法核对目标，已拒绝。')
    const targets = []
    for (const operation of args.operations) {
      if (!isRecord(operation) || typeof operation.op !== 'string' || !Object.hasOwn(BATCH_TARGETS, operation.op)) {
        return unknown('批量操作包含未声明的操作类型，无法核对目标，已拒绝。')
      }
      const result = targetsFromFields('ops_batch.' + operation.op, operation, BATCH_TARGETS[operation.op])
      if (result.kind === 'unknown') return result
      for (const target of result.targets) {
        // path/to 相对 root 解析；root 未提供时保持相对实际调用会话的语义。
        targets.push({ path: Object.hasOwn(args, 'root') ? resolve(cwd, args.root, target.path) : target.path })
      }
    }
    return targets.length ? { kind: 'targets', targets } : { kind: 'none' }
  }
  return unknown('工具 ' + name + ' 未声明可核对的目标边界，已拒绝。')
}

// scope 守卫
// ---------------------------------------------------------------------------

/**
 * 不能靠用户声明豁免的工具。
 *
 * 这几类要么能绕过 scope 判定本身（shell / run_code 自己另有一套判定），
 * 要么就是权限开关（flowgate_*、写工具）。把它们排除掉，豁免名单才不会变成
 * 「一句话给自己开后门」。
 */
const TOOL_ALLOW_NEVER = new Set([
  'run_code', 'bash', 'shell', 'exec', 'run_shell', 'terminal', 'ops_bash', 'ops_pwsh',
  'ops_powershell', 'powershell', 'pwsh',
  'write', 'edit', 'ops_write_file', 'ops_edit_file', 'ops_replace', 'ops_move', 'ops_copy',
  'ops_remove', 'ops_batch', 'decompress',
  'flowgate_doc', 'flowgate_gate', 'flowgate_start', 'flowgate_cancel', 'flowgate_pause', 'flowgate_resume', 'flowgate_cleanup',
])

/** 规范化用户的只读豁免名单：名字合法、不重复、不超过上限。 */
export function normalizeToolAllowlist(list) {
  const out = []
  for (const raw of Array.isArray(list) ? list : []) {
    const name = String(raw ?? '').trim()
    if (!name) continue
    if (!TOOL_ALLOW_NAME.test(name)) {
      throw new Error('只读豁免的工具名不合法：' + name + '（只接受字母、数字、下划线、点、连字符）')
    }
    if (TOOL_ALLOW_NEVER.has(name)) {
      throw new Error('工具 ' + name + ' 不能声明为只读：它要么能绕过 scope 判定，要么本身就是权限开关。')
    }
    // 插件已经认识的工具不需要声明：只读的本来就放行，写的有自己的判定，
    // 把它塞进豁免名单只会让「为什么这个能写」变得说不清。
    if (PASSIVE_TOOLS.has(name) || Object.hasOwn(TOOL_TARGETS, name)) {
      throw new Error(
        '工具 ' + name + ' 插件已经认识，不需要声明为只读豁免：' +
        '只读工具本来就会放行，写工具仍要按 scope 声明要改的文件。',
      )
    }
    if (!out.includes(name)) out.push(name)
  }
  if (out.length > TOOL_ALLOW_LIMIT) {
    throw new Error('只读豁免最多 ' + TOOL_ALLOW_LIMIT + ' 条，当前 ' + out.length + ' 条。')
  }
  return out
}

export function isToolAllowlisted(flow, name) {
  return Array.isArray(flow?.toolAllowlist) && flow.toolAllowlist.includes(name)
}

/**
 * 这个工具名是不是「插件根本不认识」的那一类（G67）。
 *
 * 三种拒绝要分得开，否则用户看不出该做什么：
 * - 认识且只读 → PASSIVE_TOOLS，直接放行，不会走到这里；
 * - 认识且要写 → TOOL_TARGETS，按 scope 判定，拒绝时说的是「不在冻结 scope 内」；
 * - 不认识 → 返回 true。这是默认拒绝，不是越界：没有证据说明它会写盘，但同样
 *   没有证据说明它不会，所以拒绝；出口只能由用户在一次可见的决定里打开。
 */
export function isUnregisteredTool(name) {
  return !PASSIVE_TOOLS.has(name)
    && !SHELL_TOOLS.has(name)
    && name !== 'run_code'
    && name !== 'working_directory'
    && !Object.hasOwn(TOOL_TARGETS, name)
}

/**
 * 未登记工具的拒绝文案。
 *
 * 旧文案让 Agent「登记进 lib/index.js 的 PASSIVE_TOOLS」——那个常量在 lib/guard.js，
 * 而且 Agent 不能改插件源码，等于指向一条死路；同一句话里又把「你在工作台声明」与
 * 「让用户在那里声明」说成了两条路。现在只说这件事：这是默认拒绝、不是你越界，
 * 你现在能做的是把工具名与理由交给用户，用户在工作台一次点击就能放行。
 */
export function unregisteredToolDenial(name) {
  // flowgate 自己的工具漏登记是插件侧的缺口，不是 Agent 的写法问题（G69）。
  // 这类工具改的是流程状态、不接受只读豁免，所以文案不能教它去申请豁免。
  if (String(name).startsWith('flowgate_')) {
    return (
      '工具 ' + name + ' 是 flowgate 自己的流程通道，但本流程的守卫还没登记它，已按默认拒绝拦下。\n' +
      '这不是你的写法问题，也不是越界：是插件漏了一条登记，Agent 侧无法自救。\n' +
      '把它原样报给用户，让用户升级或修复 flowgate；不要反复重试，也不要改用其它工具绕路。'
    )
  }
  return (
    '工具 ' + name + ' 不在 flowgate 认识的工具表里，无法核对它会不会改动磁盘，已按默认拒绝拦下。\n' +
    '这不是越界：你的 scope 没有问题，是本流程还没被允许使用这个工具。\n' +
    '写法上没有可自救的地方（换参数、换路径、重试都不行），只能由用户放行：' +
    '调用 flowgate_allow_tool（tools 写工具名，reason 写你为什么认为它只读）把请求交上去，' +
    '用户在「工作台 → 阶段设置 → 只读豁免」里确认后才生效。\n' +
    '确实要改文件请改用已登记写工具，并按 scope 声明要改的文件；写工具与 shell 不接受这种豁免。'
  )
}

/**
 * 判断一次调用是否被允许。
 * @returns {string|null} 拒绝理由；null 表示放行。
 */
/**
 * working_directory：换目录不写盘，但它会把后续命令的执行位置改掉。
 *
 * 命令授权一旦绑定目录，cd 就成了这套绑定的旁路：清单里写的是「在流程根跑 npm run build」，
 * cd 到别处再跑，执行的是另一个同名程序，而判定看到的仍是那条被批准的原文。
 * 所以 S2 / S4 只允许在流程根之内移动；S1 / S3 本来就不放行变更性命令，维持原样。
 */
export function workingDirectoryDenial(flow, args, cwd) {
  if (!args || !Object.hasOwn(args, 'cd')) return null
  if (flow.stage !== 'S2' && flow.stage !== 'S4') return null
  const target = typeof args.cd === 'string' ? args.cd : ''
  if (!target.trim()) return 'working_directory 的 cd 必须是明确目录；只想查看当前目录请不要带 cd 参数。'
  const directory = executionDirectory(flow.cwd, resolve(cwd ?? flow.cwd, target))
  // error 里已经带了「请求 X，流程根 Y」两个绝对路径，这里不再重复 target：
  // 重复一遍反而让真正要看的两个路径被埋进同一个句子。
  return directory.error ? '换目录被拒绝：' + directory.error + '。' : null
}

/**
 * 段内逃逸被拒时要说清的那几件事（E2E-11）。
 *
 * 这里原来只有一句「请改用读取工具（read / ops_grep / ops_stat）」。同一阶段另一处拒绝
 * （下面 `!scopeAllowed` 的 stage-readonly 分支）把三条路都摆出来了：现在能只读核对什么、
 * 静态体检已经替你核了什么、确实要跑该走哪条。两处说的其实是同一件事，Agent 撞上的却是薄
 * 的那一条——于是它读不出「这件事本来就不需要跑」，只知道自己被拒了，然后反复试别的写法。
 *
 * 判定一个字没动：内联执行在任何阶段、任何授权下仍然拒绝，也仍然录不进 scope.commands。
 * 补的只是出路，判据 1（没有扩大 Agent 能做的事）与判据 4（拒绝给的是可核对的坐标而不是一句缩写）
 * 在这条改动上方向相反，所以取后者而不动前者（G68）。
 */
function escapeDenialText(segment, kind) {
  const what = kind === 'output'
    ? '把输出写进文件的选项（--output），等价于写盘或执行任意代码'
    : '解释器内联执行（-e / -c / -Command 这类），等价于执行任意代码'
  const lines = ['含' + what + '，无法核对冻结 scope，已拒绝：' + segment.text.slice(0, 120)]
  if (kind === 'output') {
    lines.push(
      '这一段的目的是留下文件内容，而不是执行这条命令本身：读用 read / ops_read_files / ops_grep，',
      '写用 edit / write ——它们会按冻结 scope 逐个目标核对，而 `--output` 绕过的正是那道核对，',
      '所以在任何阶段都不会被放行。',
    )
  } else {
    lines.push(
      '先确认这一段是不是真的需要跑：核对「这段逻辑会返回什么」读源码就够（read / ops_read_files / ops_grep），',
      '语法对不对用 `node --check <文件>` —— 它在只读白名单里，四个阶段都放行。',
      '即使跑起来，这里得到的结论也不能当验收证据：只读命令永远被授权，按 G44 不构成证明，',
      'S1 / S3 求值的收益是零，代价却是把任意代码执行权交出去。',
      '确实要跑：写进对齐确认的 scope.commands，由用户在批准 scope 时一并过目，到 S2 / S4 执行。',
    )
  }
  return lines
}

export function scopeDenial(flow, name, args, cwd = flow?.cwd, mode = 'unknown') {
  if (!isLive(flow)) return null
  // 换目录先于 PASSIVE_TOOLS 判定：它本身不写盘，但会改掉后面所有命令的执行位置，
  // 当成纯只读工具放行等于把目录绑定又交回给执行时的 cwd。
  if (name === 'working_directory') return workingDirectoryDenial(flow, args, cwd)
  // 显式登记的只读工具直接放行；未登记的工具走下面的默认拒绝。
  if (PASSIVE_TOOLS.has(name)) return null
  if (SHELL_TOOLS.has(name)) return shellDenial(flow, args, cwd, mode)
  if (name === 'run_code') return runCodeDenial(flow, args, cwd, mode)

  const result = scopeTargetsOf(name, args, cwd)
  if (result === null) {
    // 豁免只在这里生效：写工具与 shell 上面已经各自判过，不会走到这一步。
    // 放在这里而不是入口处，是为了让「已知工具」永远按自己的规则判，豁免名单不成为后门。
    if (isToolAllowlisted(flow, name)) return null
    return unregisteredToolDenial(name)
  }
  if (result.kind === 'unknown') return result.reason
  if (result.kind === 'none') return null
  // 先判越界、再判暂停：越界是根因，暂停只是「现在也做不了」。
  // 反过来（先回一句「已暂停」）会让用户以为恢复之后就能改——恢复之后照样被拒，
  // 那时他才第一次看到真正的理由，中间那一轮纯属白跑。
  for (const target of result.targets) {
    const denial = targetDenial(flow, target, cwd)
    if (denial) return flow.pausedAt ? denial + '\n' + pausedNote(flow) : denial
  }
  // 目标都在 scope 里：这时候暂停才是唯一原因，只回那一句，不掺别的。
  if (flow.pausedAt) return FLOW_PAUSED_MESSAGE
  return null
}

/**
 * 越界拒绝的文案：同一个文件为什么会以两种写法出现在两句话里。
 *
 * 越界目标经 normalizeTarget 会以绝对路径出现（P0-4：越界不能伪装成项目内相对路径），
 * scope 条目却是相对流程根的。于是「不在冻结 scope 内：D:/…/src/slugify.js」与
 * 「scope 声明的文件：src/slugify.js」看起来像两个文件，Agent 只会换个写法再试一遍。
 *
 * 真因通常不在写法，而在流程根与 Agent 以为的仓库不是同一个（G61 / G54）。
 * 这里不猜也不改判定，只把三条坐标摆出来：请求的原样写法、流程根的绝对路径、
 * scope 条目相对流程根落在哪里。判断留给 Agent，判定结果一个字没变。
 */
function scopeDenialText(flow, target, normalized, allowed, queued) {
  const root = String(flow.cwd ?? '').replaceAll(sep, '/')
  const tail = (value) => String(value).split('/').pop()
  // 归一化后与请求目标同名的条目：这是最容易被误读成「同一个文件」的情形。
  const sameName = allowed
    .map((entry) => normalizeScopeEntry(flow.cwd, entry))
    .filter((entry) => entry && tail(entry) === tail(normalized))
  const lines = [
    '该文件不在冻结 scope 内：' + normalized,
    '你请求的目标：' + String(target.path ?? ''),
    '流程根目录：' + root,
    'scope 声明的文件：' + (allowed.length ? allowed.join('、') : '（空）'),
  ]
  if (sameName.length) {
    lines.push(
      '注意：scope 里的 ' + sameName.join('、') + ' 是相对流程根 ' + root + ' 解析的，' +
      '和上面那个同名文件不是同一个位置。若你以为它们是同一个文件，说明流程根不是你预期的仓库：' +
      '先读 flowgate_status 的 cwd 核对，再决定是改写法，还是让用户在 S1 重新冻结 scope。',
    )
  }
  // 点名的入口必须是界面上真的有的那一个：以前这里写「补录范围」，而按钮叫「补录 scope」，
  // 用户拿着提示去工作台找不到，等于提示本身把他挡住了。两条路的代价也不同，得写明。
  lines.push(
    // R11：入口从「补录 scope」按钮换成了「待补文件」清单——勾中这一条再点「补进 scope」。' +
    ...(queued.status === 'queued' || queued.status === 'already-pending'
      ? ['用户也可在 S2 工作台的「待补文件」中点「补进 scope」，批准后仍留在 S2。'] : []),
    '如需删改现有条款，只能走门禁上的「回到需求分析调整 scope」——那条路会清掉现有文档、重新冻结一次。',
    // R11：这句是给 Agent 的下一步，所以必须说真话——按入队结果分支。
    // 一律写「已记进清单」会在队列满或存不下时骗它去等一个不会出现的提醒。
    fileQueueNote(normalized, queued),
  )
  return lines.join('\n')
}

/**
 * 越界拒绝的最后一句：这次请求到底有没有进待补清单（R11）。
 *
 * 只有成功入队或已在清单里的条目才能给出可直接使用的选择键。
 */
function fileQueueNote(normalized, { status, selectionKey, requested }) {
  if (status === 'queued' || status === 'already-pending') {
    return [
      status === 'queued'
        ? '这次请求已经记进文件待补清单（' + normalized + '）。'
        : '这个路径已经在文件待补清单里。',
      'selectionKey：' + JSON.stringify(selectionKey),
      JSON.stringify({ files: [selectionKey] }),
      requested
        ? '此条目已申请补录，可用 flowgate_status 查询申请状态，避免重复申请。批准前不要重试写入。'
        : '可将上面的 files 参数直接传给 flowgate_files 申请补录或选择不补。申请补录还须点名已冻结的验收标准。批准前不要重试写入。',
    ].join('\n')
  }
  if (status === 'declined') {
    return '此前已决定不补这个路径：它仍然会被拒绝，反复请求不会改变结果。真的必须改它，只能请用户走「回到需求分析调整 scope」。'
  }
  if (status === 'queue-full') {
    return '文件待补清单已满（' + SCOPE_FILE_MAX + ' 条），这次请求没能入队：用 flowgate_status 查看现有待补项并处理，腾出位置后再重新请求。'
  }
  if (status === 'outside-root') {
    return '这个路径不在流程根之内，补不进 scope（清单只收根内相对路径）：先核对 flowgate_status 的 cwd，'
      + '确认流程根是不是你预期的仓库——如果是写错了位置，改到根内的目标；如果整个流程起错了仓库，只能请用户重新开始。'
  }
  return '这次请求没能记进文件待补清单（状态没存上），拒绝本身不受影响：重试一次这个写入，让待补记录落盘。'
}

/** 单个目标路径的判定：数据目录、阶段、冻结 scope、大小写。 */
export function targetDenial(flow, target, cwd) {
  // 目标相对执行会话解析，清单仍相对流程根目录；后代切换目录不能换出 scope。
  const normalized = normalizeTarget(flow.cwd, resolve(cwd, target.path))
  // 数据目录由插件自己维护。原来是无条件放行，等于让 Agent 自己改自己的 scope 和状态快照。
  if (isInsideDataDir(normalized)) {
    return '流程数据目录 ' + DATA_DIR + '/ 由插件自身维护，不接受工具写入：' + normalized
  }

  if (flow.stage !== 'S2') {
    const stage = '当前处于 ' + flow.stage + '（' + STAGE_LABEL[flow.stage] + '）阶段，不能修改业务代码。'
    if (flow.stage === 'S3' || flow.stage === 'S4') {
      const when = flow.stage === 'S4' ? '测试有缺口或仍有范围内的已核实代码缺陷时，' : ''
      return stage + when + '门禁可用后，由用户点「退回开发修复」回到 S2。'
        + '退回后只能改冻结范围内的文件，改完须重新评审和测试。结项后需要修代码时，请另开流程。'
    }
    return stage + '请先提交对齐确认，用户点「批准并冻结 scope」后进入 S2。'
  }
  if (!flow.scope?.frozen) {
    return 'scope 尚未冻结，开发阶段的写操作被拒绝。请先回到需求分析阶段点击「批准并冻结 scope」。'
  }
  // scope 只授权具体文件；已存在的目录不能借规范化后的相等路径获得整棵树权限。
  if (/[\\/]$/u.test(target.path) || isDirectory(resolve(cwd, target.path))) {
    return 'scope 只允许精确文件目标，不接受目录：' + normalized
  }
  const { files: allowed } = scopeViewOf(flow)
  const targetKey = compareKey(normalized)
  const matched = allowed.some((entry) => {
    const normalizedEntry = normalizeScopeEntry(flow.cwd, entry)
    if (!normalizedEntry) return false
    const entryKey = compareKey(normalizedEntry)
    return targetKey === entryKey
  })
  if (!matched) {
    // R11：越界写被拒之后要留下可核对的东西。以前这里只返回一段文案，
    // 用户得自己记住 Agent 想改哪个文件、再手打进补录框——写错一个字就补了一条
    // 不存在的路径，而系统不会因此拦他。入队是尽力而为：存不下也不改判定，
    // 拒绝照样成立，只是门禁上少问一次。
    const queued = rememberDeniedFile(flow, target, normalized)
    return scopeDenialText(flow, target, normalized, allowed, queued)
  }
  return null
}

/**
 * 记下被拒的越界路径，等用户在门禁上决定补不补（R11）。
 *
 * 只在这一个出口调用：数据目录、阶段闸门、scope 未冻结、目录目标那四种拒绝
 * 不是「scope 少了一个文件」——把它们也塞进待补清单，等于让用户拿补录去绕过
 * 阶段闸门，那是另一回事。
 *
 * 去重按归一化路径：同一个文件被拒三次，门禁上应该是一条。
 * 用户点过「不补」的路径不再入队——同一个问题每关问一遍比不修更烦。
 */
export function rememberDeniedFile(flow, target, normalized) {
  if (!flow) return { status: 'not-queued' }
  // 流程根之外的路径补不进 scope：清单只收根内相对路径，入队只会让门禁问一个
  // 用户答不了的问题（"要不要把 D:/别处/x.ts 加进这个仓库的授权清单"）。
  // 这类拒绝照样成立，只是不留痕——它本来就不是「清单少了一条」。
  const scopePath = normalizeScopeEntry(flow.cwd, normalized)
  if (!scopePath) return { status: 'outside-root' }
  const cycle = flow.scopeCycle ?? emptyScopeCycle()
  const queued = uncoveredScopeFiles(cycle.pendingFiles, flow.scope?.data)
  const declined = uncoveredScopeFiles(cycle.declinedFiles, flow.scope?.data)
  const entry = {
    path: scopePath,
    requested: String(target?.path ?? ''),
    stage: flow.stage,
    round: stageRoundOf(flow),
    at: Date.now(),
    context: stageWorkContext(flow),
    // R13：与命令侧 rememberDeniedCommand 的 reason 同口径。门禁上原来只列一个路径，
    // 用户看到的是「src/other.js 被拒了」，却看不出它是「不在清单里」还是「清单里没有这个目录」；
    // 补录决定要能照着这句核对，而不是凭记忆猜当初为什么被拒。
    reason: '目标路径不在冻结 scope 的 files_expected_to_change 里：' + scopePath,
  }
  const key = queuedFileKey(entry)
  if (declined.some((one) => queuedFileKey(one) === key)) return { status: 'declined' }
  const pending = queued.find((one) => queuedFileKey(one) === key)
  if (pending) return { status: 'already-pending', selectionKey: key, requested: Boolean(pending.request) }
  if (queued.length >= SCOPE_FILE_MAX) return { status: 'queue-full' }
  const saved = commitFlowChange(flow, (next) => {
    next.scopeCycle ??= emptyScopeCycle()
    next.scopeCycle.pendingFiles = [...(next.scopeCycle.pendingFiles ?? []), entry]
  })
  return saved.ok ? { status: 'queued', selectionKey: key } : { status: 'save-failed' }
}

/**
 * scope 命令清单匹配。
 *
 * 清单是用户在批准对齐确认时一并过目的，所以它的粒度是「具体命令」而不是「阶段授权」。
 * 判定单元是「段」：一条 `&&` 链要么整条写进清单，要么每一段各自被批准过。
 * 末尾的 `*` 只做前缀通配，例如 `node --check *`；它不会跨过逃逸字符，
 * 因为分隔符与元字符在切段时就被拒了（lib/shellchain.js）。
 *
 * @param {Array<{base: string}>} segments 已切分的段
 */
export function scopeCommandMatches(flow, segments, directory) {
  if (!isLive(flow)) return false
  const { commands: list } = scopeViewOf(flow)
  if (directory.error || list.length === 0) return false
  // 请求写法与实际位置指向同一目录时（链接、junction、8.3 短名），两种写法都算命中：
  // 清单里的 [packages/link] 与 [packages/real] 指的是同一个执行目录（G65）。
  // 这不放宽任何授权——两个 key 已被 realpath 证明是同一个目录。
  const dirKeys = new Set([compareKey(directory.dir)])
  if (directory.alias && directory.requestedDir) dirKeys.add(compareKey(directory.requestedDir))
  const allowed = []
  for (const entry of list) {
    // 条目可能带目录后缀，剥掉后缀剩下的才是要比较的命令；后缀就是这条授权的目录边界。
    const parsed = parseScopeCommand(entry)
    if (!parsed) continue
    // 目录精确相等才算命中：条目只认它声明的那个目录，子目录要另写一条。
    // 放宽成「子目录也算」等于让 [packages] 覆盖 packages/web 下的另一套 npm 脚本——
    // 同名的 build 脚本做的是完全不同的事。
    if (!dirKeys.has(compareKey(parsed.dir))) continue
    allowed.push(parsed.command)
  }
  return chainCoveredBy(segments, allowed)
}
/**
 * 每条 shell 命令都进审计流水。
 *
 * 判定结果只留在返回值里的话，事后没人能回答「这一轮到底跑了哪些命令」——
 * 审计流水里原来只有「开关被点过」这种记录，没有命令原文。
 * 放宽白名单之前必须先有这张账：出问题时要能定位到具体命令与判定依据。
 */
export function auditShell(flow, command, outcome, reason, directory, mode = 'unknown') {
  appendEvent(flow.cwd, flow, outcome === 'allowed' ? EVENT.shell_allowed : EVENT.shell_denied, {
    command: command.slice(0, SHELL_AUDIT_LIMIT),
    truncated: command.length > SHELL_AUDIT_LIMIT,
    outcome,
    reason: reason ?? null,
    // 执行目录必须进审计：同一条命令在不同目录下跑的是不同的程序，
    // 只记命令原文，事后追责时无法回答「这条授权到底在哪儿被执行了」。
    dir: directory.dir,
    cwd: directory.cwd,
    // 权限模式同样不能省：同一条命令在 read-only 与 danger-full-access 下能做的事完全不同，
    // 只记「放行 / 拒绝」回答不了「它当时到底有没有权限写盘」。
    // 取不到时写 unknown 而不是省略：省略会让「这条事件没有权限信息」和「老版本写的事件」混成一种形状。
    mode,
    ...(directory.error ? { directoryError: directory.error } : {}),
    // 同一个目录被两种写法请求时，只记 dir 会让事后对不上账：Agent 说的路径
    // 与审计里的路径看起来是两个目录（G65）。
    ...(directory.alias ? { requestedDir: directory.requestedDir, directoryAlias: directory.alias } : {}),
  })
}

/**
 * 宿主沙箱模式。插件自己不设策略，只把宿主当前生效的那一档记下来。
 * 取不到（老宿主没有这个服务、只读子代理的 exec 不带 ctx）时返回 unknown：
 * 记成 unknown 表示「不知道」，记成 workspace-write 才是编造。
 */
const SANDBOX_MODES = new Set(['read-only', 'workspace-write', 'danger-full-access'])

export function sandboxModeOf(exec) {
  try {
    const policy = exec?.agent?.ctx?.get?.('sandboxPolicy')
    const resolved = policy?.resolve?.({ session: exec.agent.session })
    return SANDBOX_MODES.has(resolved?.mode) ? resolved.mode : 'unknown'
  } catch {
    return 'unknown'
  }
}

/** 提权目标：模型被沙箱挡住后重试时带上的 sandbox_permissions。 */
export function escalationTarget(args) {
  const target = args?.sandbox_permissions
  return SANDBOX_MODES.has(target) ? target : null
}

export function shellCommandOf(exec) {
  const command = exec?.arguments?.command
  return typeof command === 'string' ? command : ''
}

/**
 * 提权申请：模型带上 sandbox_permissions 重试的那一刻。
 *
 * 审批本身在 flowgate 看不见的地方发生（宿主审批服务），能留下的唯一证据是
 * 「它申请升到哪一档、为什么」。申请与结果必须分开记：只记最终模式的话，
 * 一次被驳回的提权会在流水里彻底消失，事后看不出它试过。
 */
export function auditEscalation(flow, exec, mode) {
  const target = escalationTarget(exec.arguments)
  if (!target) return
  const command = shellCommandOf(exec)
  const justification = exec?.arguments?.justification
  appendEvent(flow.cwd, flow, EVENT.sandbox_escalated, {
    tool: exec.name,
    ...(command
      ? { command: command.slice(0, SHELL_AUDIT_LIMIT), truncated: command.length > SHELL_AUDIT_LIMIT }
      : {}),
    from: mode,
    to: target,
    justification: typeof justification === 'string' ? justification.slice(0, SHELL_AUDIT_LIMIT) : null,
  })
}

/** 取工具结果里的 value 与 sandbox 段；失败结果两者都为空。 */
export function shellResultOf(exec, result) {
  const value = result?.isError === false && result.value && typeof result.value === 'object' ? result.value : {}
  const sandbox = value.sandbox && typeof value.sandbox === 'object' ? value.sandbox : {}
  return { value, sandbox }
}


/** 按 UTF-8 字节数截断，绝不切出半个汉字。 */
function cutToBytes(text, limit) {
  if (Buffer.byteLength(text, 'utf8') <= limit) return text
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (Buffer.byteLength(text.slice(0, mid), 'utf8') <= limit) lo = mid
    else hi = mid - 1
  }
  return text.slice(0, lo)
}

/** 按字节切段；每段都不超过 size，段拼回来等于原文。 */
export function chunkOutput(text, size) {
  const chunks = []
  let rest = text
  while (rest.length) {
    const head = cutToBytes(rest, size)
    // size 小于一个字符时 cutToBytes 会返回空串：退化成按码点切，否则这一行永远前进不了。
    const piece = head || Array.from(rest)[0]
    chunks.push(piece)
    rest = rest.slice(piece.length)
  }
  return chunks
}

/**
 * 从工具结果里取命令打印的正文：stdout 在前、stderr 补在后。
 *
 * 失败结果拿不到 value（宿主把两段都清空），这时退回文本块——不然「跑挂了」
 * 恰恰是最该留证据的那一次，反而一个字都不剩。
 */
export function shellOutputTextOf(exec, result) {
  const { value } = shellResultOf(exec, result)
  const parts = []
  for (const stream of [value.stdout, value.stderr]) {
    if (typeof stream === 'string') parts.push(stream)
    else if (stream && typeof stream === 'object' && typeof stream.text === 'string') parts.push(stream.text)
  }
  if (!parts.length && Array.isArray(result?.content)) {
    for (const block of result.content) {
      if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    }
  }
  return parts.filter(Boolean).join('\n')
}

/**
 * 断言计数与失败行的实现在 lib/output-summary.js（0.3.61 拆出去）。
 *
 * 拆的理由是它要认得七八种测试框架的成绩单，放在守卫里会把「能不能调这个工具」
 * 和「这条命令跑出了什么」混成一个模块；守卫只负责在命令结束时把结果收进来。
 * 对外签名不变，这里的 re-export 让调用方与测试继续从 guard 取。
 */
export { assertionsOf, failedLinesOf }

/**
 * 存下这条命令的输出，并把「插件自己看见的」剥出来。
 *
 * 注意断言与失败行是在全文上算的、存储才用截断后的正文：TAP 的 # pass/# fail
 * 摘要挂在输出最末，先截断再解析等于专门把结论切掉。
 */
function observeShellOutput(flow, raw) {
  if (!raw) return null
  const truncated = Buffer.byteLength(raw, 'utf8') > OUTPUT_LIMIT
  const bounded = cutToBytes(raw, OUTPUT_LIMIT)
  const chunks = chunkOutput(bounded, OUTPUT_CHUNK)
  const id = 'out_' + randomUUID().replace(/-/gu, '').slice(0, 16)
  const stored = recordShellOutput(flow, { id, chunks })
  return {
    output: {
      id,
      bytes: Buffer.byteLength(bounded, 'utf8'),
      chunks: chunks.length,
      truncated,
      ...(stored.stored ? {} : { stored: false }),
    },
    assertions: assertionsOf(raw),
    failedLines: failedLinesOf(raw),
  }
}
/**
 * 执行结果：命令跑完（或跑挂）之后的独立事件。
 *
 * shell.allowed 只说明「判定放行」，不说明它有没有真的执行、成没成。
 * 退出码是这条链上唯一能区分「跑成功了」「跑失败了」「根本没起来」的硬证据，
 * 拿不到时也写 null——省略会被读成成功。
 */
export function auditShellResult(flow, exec, result) {
  const { value, sandbox } = shellResultOf(exec, result)
  const command = shellCommandOf(exec)
  const mode = SANDBOX_MODES.has(sandbox.mode) ? sandbox.mode : sandboxModeOf(exec)
  const observed = observeShellOutput(flow, shellOutputTextOf(exec, result))
  const sessionCwd = exec?.agent?.session?.header?.cwd
  const cwd = typeof sessionCwd === 'string' && isAbsolute(sessionCwd) ? sessionCwd : flow.cwd
  const directory = shellDirectory(flow.cwd, cwd, shellWorkdir(exec?.arguments))
  appendEvent(flow.cwd, flow, EVENT.shell_result, {
    command: command.slice(0, SHELL_AUDIT_LIMIT),
    truncated: command.length > SHELL_AUDIT_LIMIT,
    dir: directory.dir,
    ...(directory.error ? { directoryError: directory.error } : {}),
    ...(directory.alias ? { requestedDir: directory.requestedDir } : {}),
    exitCode: Number.isInteger(value.exitCode) ? value.exitCode : null,
    signal: typeof value.signal === 'string' ? value.signal : null,
    timedOut: value.timedOut === true,
    // 后台任务没有退出码，只有 jobId：把它标出来，免得被当成「跑完且成功」。
    background: value.kind === 'background' || typeof value.jobId === 'string',
    mode,
    ...(sandbox.denied === true ? { sandboxDenied: true } : {}),
    ...(result?.isError === true ? { failed: true } : {}),
    // 原始输出的去处在 detail 里，正文在库里：事件是流水，不能背着一整屏日志走。
    ...(observed ? { output: observed.output } : {}),
    ...(observed?.assertions ? { assertions: observed.assertions } : {}),
    ...(observed && observed.failedLines.length ? { failedLines: observed.failedLines } : {}),
  })
}

/** 提权结果：申请之后实际生效的是哪一档，与申请分开记一条。 */
export function auditEscalationOutcome(flow, exec, result) {
  const target = escalationTarget(exec.arguments)
  if (!target) return
  const { sandbox } = shellResultOf(exec, result)
  const effective = SANDBOX_MODES.has(sandbox.mode) ? sandbox.mode : null
  // 算不算批准，看的是「实际生效的那一档」而不是「调用有没有报错」：
  // 提权批了但命令本身失败，仍然是批准过的提权；结果里没有 sandbox 段时
  // 只能退回「调用成功即视为生效」，因为这时没有更硬的证据。
  const granted = effective ? effective === target : result?.isError !== true
  appendEvent(flow.cwd, flow, granted ? EVENT.sandbox_approved : EVENT.sandbox_denied, {
    tool: exec.name,
    from: sandboxModeOf(exec),
    to: target,
    effective: effective ?? 'unknown',
    ...(granted ? {} : { reason: '提权未生效' }),
  })
}

/**
 * 会话内原生提问（宿主 ask_user_question）的答案归一化。
 *
 * 插件不能替 Agent 调宿主工具：ctx.inject 只给 tools.register / guard / on，
 * 没有 tools.call。所以会话里这张卡片由宿主弹出，插件只能在 tools/result 里
 * 把结果收回来，写成与工作台卡片同形的 flow.grill.answered 记录。
 *
 * 两条路径的差异只有一个：原生提问没有 is_recommended 字段，推荐位只能在
 * label 末尾追加「（推荐）」。这是唯一的编码约定，也是唯一需要剥离的地方；
 * 除它以外不做任何 label 解析——选项原文与用户的自定义输入都原样落盘。
 */
const RECOMMEND_SUFFIX = '（推荐）'

function stripRecommendSuffix(label) {
  if (typeof label !== 'string') return ''
  if (!label.endsWith(RECOMMEND_SUFFIX)) return label
  return label.slice(0, -RECOMMEND_SUFFIX.length).trimEnd()
}

/** 原生答案可能不带 id：补一个短 uuid，别让两条不同的问题共用一个键。 */
function answerKeyOf(id) {
  return typeof id === 'string' && id !== '' ? id : 'q_' + randomUUID().slice(0, 8)
}

/**
 * 两道题是不是同一道。
 *
 * 超时之后 Agent 会「原样重问」：题面是同一句，只是换了个入口（工作台卡片 → 原生问答）。
 * 比较前把空白压平——换个行、多个空格不该让同一道题变成两道；题面本身不归一化，
 * 措辞不同就是另一道题，那是 Agent 改了问题，旧卡该继续留着让用户回来答。
 */
function sameQuestionText(a, b) {
  const normalize = (text) => String(text ?? '').replace(/\s+/gu, ' ').trim()
  const left = normalize(a)
  return left !== '' && left === normalize(b)
}

/**
 * 把原生提问本身记进流程（R24）。
 *
 * 原生提问在流程状态里原来没有落点：用户在会话里看到卡片，工作台却只显示「Agent 正在
 * 执行下一步」，关掉会话就再也看不出它在等什么。这里把问题投影成 pending，标
 * `source:'native'` 与 `answerable:false`——**投影但不许在卡片上作答**：原生卡片与工作台
 * 卡片同时可点，同一道题就有了两次作答机会（判据 ①）。工作台侧 `answer` 动作对
 * native pending 直接拒绝，只让用户看到它在等什么。
 *
 * 只投影第一个问题：宿主一次可以问多个，但工作台是一问一答的形态，投影一条不会
 * 让用户以为剩下的问题已经被问过了。
 */
export function auditAskStart(flow, exec) {
  if (!flow || exec?.name !== 'ask_user_question') return null
  if (!isLive(flow)) return null
  const asked = Array.isArray(exec.arguments?.questions) ? exec.arguments.questions : []
  const first = asked.find((item) => item && typeof item === 'object' && typeof item.question === 'string' && item.question.trim())
  if (!first) return null
  const stage = flow.stage
  const round = stageRoundOf(flow)
  const questionId = answerKeyOf(first.id)
  const options = (Array.isArray(first.options) ? first.options : [])
    .map((option) => ({
      label: stripRecommendSuffix(option?.label),
      tradeoff: typeof option?.description === 'string' ? option.description : '',
    }))
    .filter((option) => option.label !== '')
  const pending = {
    id: questionId,
    stage,
    round,
    question: first.question.trim(),
    context: typeof first.header === 'string' ? first.header.trim() : '',
    options,
    multiSelect: first.multi_select === true,
    // 原生卡片自带自定义输入框；这一项只影响界面，工作台不接受作答。
    allowCustom: true,
    source: 'native',
    answerable: false,
    at: nowIso(),
  }
  // 工作台上还有一道没答的题：这次原生提问不覆盖它。覆盖等于让那道题自行跳过，
  // 用户手上那道题的上下文也跟着没了。只记一条事件留痕（deferred），
  // 工作台继续显示用户真正该答的那道。
  const open = flow.grill.pending
  if (open && open.id !== questionId) {
    // 同一阶段同一轮、题面一致：这次原生提问是来接续超时留下的那张旧卡的。
    // 接续关系记在旧卡上，卡片先不收起——答案还没回来，用户可能正看着它。
    // 真正收起在 auditAskResult：只有原生答案保存成功才算数，报错、没提交都保留旧卡。
    const resumes = open.source !== 'native' && open.stage === stage && open.round === round
      && sameQuestionText(open.question, pending.question)
    return commitFlowChange(flow, (next, record) => {
      if (resumes) next.grill.pending = { ...open, resumedByNative: questionId }
      record({
        event: EVENT.grill_asked,
        detail: { questionId, question: pending.question, stage, round, multiSelect: pending.multiSelect, source: 'native', deferred: true, ...(resumes ? { resumes: open.id } : {}) },
      })
    })
  }
  const saved = commitFlowChange(flow, (next, record) => {
    next.grill.pending = pending
    record({
      event: EVENT.grill_asked,
      detail: { questionId, question: pending.question, stage, round, multiSelect: pending.multiSelect, source: 'native' },
    })
  })
  return saved
}

/**
 * 把原生提问的结果记进流程。
 *
 * 只认宿主给出的三样东西：answers 里的 id / selected / custom，以及 isError。
 * R24 起提问开始时会在 pending 上留一个 native 标记；结果回来就把它清掉——
 * 不清的话工作台会一直显示一道早就答完的题。
 */
/** 结果回来了，工作台那张「Agent 正在会话里问你」的卡片就该收起：只清 native 那一种，卡片路径自己会清。 */
function clearNativeAsk(next) {
  if (next?.grill?.pending?.source === 'native') next.grill.pending = null
}

export function auditAskResult(flow, exec, result) {
  if (!flow || exec?.name !== 'ask_user_question') return null
  const stage = flow.stage
  const round = stageRoundOf(flow)
  // 宿主报错时用户可能什么都没选：只记「这次提问没有答案」，不写一条空答案。
  if (result?.isError === true) {
    const questionId = flow.grill?.pending?.id ?? answerKeyOf('')
    return commitFlowChange(flow, (next, record) => {
      clearNativeAsk(next)
      record({
        event: EVENT.grill_answered,
        detail: { questionId, stage, round, selected: [], custom: '', source: 'native', skipped: true },
      })
    })
  }
  const answers = Array.isArray(result?.value?.answers) ? result.value.answers : []
  const known = new Set((flow.grill?.answered ?? []).map((entry) => entry.questionId))
  const records = []
  for (const answer of answers) {
    if (!answer || typeof answer !== 'object') continue
    const questionId = answerKeyOf(answer.id)
    // 同一次结果里重复的 id、以及已经记过的题都跳过：结果重投一次不该变成两条答案。
    if (known.has(questionId)) continue
    known.add(questionId)
    const selected = (Array.isArray(answer.selected) ? answer.selected : [])
      .map(stripRecommendSuffix)
      .filter((label) => label !== '')
    records.push({
      questionId,
      round,
      question: typeof answer.question === 'string' ? answer.question : '',
      selected,
      custom: typeof answer.custom === 'string' ? answer.custom : '',
      at: nowIso(),
      source: 'native',
      // 原生卡片没有「按推荐定」这一手：推荐项被编码进 label 后缀，点它仍然是用户自己点的。
      by: 'user',
    })
  }
  if (!records.length) return { ok: true, value: [] }
  // FG-E05：原生提问的回执文字由宿主生成，插件改不了——但用户反问就是一次追问失败，
  // 原样记进流程：status、交件提示与工作台都读这同一份事实。
  const reasked = records.find((entry) => reaskMarkerOf(entry.custom))
  // 这张旧卡是超时留下的，这次原生提问接续了它：答案回到流程，旧卡就不能继续挂着。
  // 只认题面与阶段轮次都对上的那一次（标记由 auditAskStart 写入），别的提问不动旧卡。
  const resumedCard = flow.grill?.pending?.resumedByNative ? flow.grill.pending : null
  const resumedAnswer = resumedCard
    ? records.find((entry) => entry.questionId === resumedCard.resumedByNative)
    : null
  return commitFlowChange(flow, (next, record) => {
    // 与工作台路径同一个上限：只留最近 100 条，否则长流程的快照会被答案撑爆。
    clearNativeAsk(next)
    next.grill.answered = [...(next.grill.answered ?? []), ...records].slice(-100)
    if (reasked) next.grill.wording = nextGrillWording(flow, reasked.question)
    // 旧卡那一道题也记成已回答：只清卡片不记账，Agent 与工作台会各按一半事实判断。
    if (resumedCard && resumedAnswer) {
      if (next.grill.pending?.id === resumedCard.id) next.grill.pending = null
      next.grill.answered = [...next.grill.answered, {
        questionId: resumedCard.id,
        round: resumedCard.round,
        question: resumedCard.question,
        selected: resumedAnswer.selected,
        custom: resumedAnswer.custom,
        at: nowIso(),
        source: 'native',
        resolvedBy: resumedAnswer.questionId,
      }].slice(-100)
      record({
        event: EVENT.grill_answered,
        detail: { questionId: resumedCard.id, stage, round, selected: resumedAnswer.selected, custom: resumedAnswer.custom, source: 'native', resolvedBy: resumedAnswer.questionId },
      })
    }
    for (const entry of records) {
      record({
        event: EVENT.grill_answered,
        detail: {
          questionId: entry.questionId,
          stage,
          round,
          selected: entry.selected,
          custom: entry.custom,
          source: 'native',
        },
      })
    }
  })
}

/**
 * shell 工具自带的执行目录参数。
 *
 * `ops_bash({ command: 'npm run build', workdir: 'packages/web' })` 里真正决定「跑的是哪个程序」的是 workdir，
 * 会话 header.cwd 只是默认值。只看 header.cwd 等于把目录绑定原样交回给调用方：
 * 清单里批准的是「在流程根跑 npm run build」，实际却在子目录跑了另一个同名脚本，
 * 审计还会记成流程根——这正是本轮要修的问题换了个入口。
 *
 * 只认 `workdir` / `cwd`：`dir` 在不同工具里语义不保证是执行目录，
 * 拿它判定会让「按一个实际不生效的目录命中条目」变成误放。
 */
export function shellWorkdir(args) {
  for (const field of ['workdir', 'cwd']) {
    const value = args?.[field]
    if (typeof value === 'string' && value !== '') return value
  }
  return ''
}

export function shellDirectory(root, sessionCwd, workdir) {
  const base = resolve(root, sessionCwd ?? root)
  return executionDirectory(root, workdir ? resolve(base, workdir) : base)
}

/**
 * shell 判定：切段 → 每段逃逸痕迹 → 每段只读白名单或 scope 命令清单。
 *
 * 判定单元是「段」而不是「整条命令行」：`git status && git log --oneline -3` 拆成两段各判一次，
 * 两段都只读就放行，第二段不合法就整条拒并指出是哪一段（G34）。
 * 拆不开的分隔符（`;` / `||` / `&` / 管道 / 重定向 / 子 shell）由切分器给出各自的理由。
 * 变更性命令只有一条通道：在 S1 批准过的 scope 清单里。
 */
export function shellDenial(flow, args, cwd, mode = 'unknown') {
  return shellDenialResult(flow, args, cwd, mode)?.message ?? null
}

export function shellDenialResult(flow, args, cwd, mode = 'unknown') {
  const rawCommand = typeof args?.command === 'string' ? args.command : ''
  const directory = shellDirectory(flow.cwd, cwd, shellWorkdir(args))
  const denied = (code, message, queue = null) => ({ code, message, directory, queue })
  // 检查原始命令，避免 trim 隐去首尾的换行。
  if (SHELL_MULTILINE.test(rawCommand)) {
    auditShell(flow, rawCommand, 'multiline', '多行命令', directory, mode)
    return denied('multiline', '多行命令被拒绝：换行是 shell 命令分隔符。请每次提交一条单行命令。')
  }
  const command = rawCommand.trim()
  if (!command) {
    auditShell(flow, rawCommand, 'empty', '空命令', directory, mode)
    return denied('empty', '空 shell 命令被拒绝。')
  }
  // 拆不开时直接说切分器的理由：`;` 是无条件继续、`||` 是失败后继续、`&` 是丢后台……
  // 笼统说一句「这条命令可能写盘」对一条查看命令是错的，用户从界面看不出差别。
  const chain = splitCommandChain(command)
  if (!chain.ok) {
    auditShell(flow, command, chain.code === 'multiline' ? 'multiline' : 'escape', chain.reason, directory, mode)
    return denied(chain.code, chain.reason + '\n' +
      '这条命令无法核对冻结 scope，已拒绝：' + command.slice(0, 120) + '\n' +
      (chain.code === 'too-long'
        ? '拆成几条更短的命令分别提交即可，每条都在只读白名单或 scope 清单里就行。'
        : '想一次跑两条查看命令请用 `&&` 连接；其余分隔符一律不接受。'))
  }
  const segments = chain.segments
  // 段内自己就能写盘或执行任意代码的痕迹：`--output`、解释器内联。
  for (const [index, segment] of segments.entries()) {
    const escape = segmentEscape(segment)
    if (escape) {
      auditShell(flow, command, 'escape', escape, directory, mode)
      const lines = escapeDenialText(segment, escapingCommandKind(segment))
      return denied('escape', '第 ' + (index + 1) + ' 段' + lines[0] + '\n' +
        (segments.length > 1 ? '整条命令：' + command.slice(0, 120) + '\n' : '') +
        lines.slice(1).join('\n'))
    }
  }
  const note = segments.some((segment) => segment.base !== segment.text) ? '（已忽略无害输出后缀）' : ''
  // 逐段过只读白名单：只读命令在任何阶段都放行。
  const readonly = segments.map((segment) => readonlyCommandOk(segment.baseMasked))
  // 变更性命令只有一条通道：S1 批准过的 scope 清单。阶段闸门照旧，S1 / S3 不放行。
  const scopeAllowed = flow.stage === 'S2' || flow.stage === 'S4'
  // 每段各自被批准过（清单里分别有这两条），或整条链作为一条条目被批准过。
  const perSegment = segments.map((segment, index) =>
    readonly[index] || (scopeAllowed && scopeCommandMatches(flow, [segment], directory)))
  const wholeChain = scopeAllowed && scopeCommandMatches(flow, segments, directory)
  if (perSegment.every(Boolean) || wholeChain) {
    // 授权成立之后，暂停才是唯一原因：只读命令仍然照旧放行，只有变更性命令才被暂停挡住。
    if (flow.pausedAt && !readonly.every(Boolean)) return denied('flow-paused', FLOW_PAUSED_MESSAGE)
    const basis = readonly.every(Boolean)
      ? '只读白名单'
      : readonly.some(Boolean) ? '只读白名单 + scope 命令清单' : 'scope 命令清单'
    auditShell(flow, command, 'allowed', basis + note, directory, mode)
    return null
  }
  const failed = perSegment.findIndex((ok) => !ok)
  const stage = '当前处于 ' + flow.stage + '（' + STAGE_LABEL[flow.stage] + '）阶段'
  if (!scopeAllowed) {
    auditShell(flow, command, 'denied', '当前阶段只允许只读 shell 命令', directory, mode)
    // 只说「须在 S2 或 S4 执行」不够：Agent 会以为是自己没找对命令，换一条再试。
    // 这里必须同时回答三件事——现在能只读核对什么、静态体检已经替它核对了什么、
    // 确实要跑该走哪条路。否则它只能靠猜，而猜错一次就多一轮往返。
    return denied('stage-readonly', stage + '，只允许只读 shell 命令，变更性命令须在 S2 或 S4 按已批准的 scope.commands 执行。\n'
      + '这条命令没有执行，也不会进待补清单：' + flow.stage + ' 阶段没有「临时放行」这条通道。\n'
      + '现在能只读核对什么：package.json 的 scripts、测试框架配置、git log / diff、源码本身。'
      + '「这条命令能不能跑」不必靠执行它来确认——提交 scope 时的不执行体检会核对脚本名在不在 scripts 里、'
      + '可执行体在不在 PATH 上、脚本体点名的文件还在不在，有问题当场退回让你补，不会等到 S2 才炸。\n'
      + '确实要跑：把它写进 scope.commands，由用户在批准 scope 时一并过目。'
      + (flow.pausedAt ? '\n' + pausedNote(flow) : ''))
  }
  const queue = rememberDeniedCommand(flow, command, '不在 scope 命令清单', directory)
  auditShell(flow, command, 'denied', queue.status === 'save-failed' ? queue.message : (queue.supplement?.message ?? '不在白名单、不在 scope 清单'), directory, mode)
  return denied(directory.error ? 'invalid-directory' : scopeAllowed ? 'scope-command-missing' : 'stage-readonly',
    stage + '，可以执行只读命令和已批准的 scope.commands。此命令未获授权：\n' +
    (segments.length > 1
      ? '第 ' + (failed + 1) + ' 段「' + segments[failed].base.slice(0, 80) + '」不在白名单、也不在 scope 清单\n整条命令：'
      : '') +
    command.slice(0, 120) + '\n' +
    '变更性命令只有一条通道：在对齐确认的 scope.commands 里列出它，由用户在批准 scope 时一并过目。' +
    (segments.some((segment) => localNodeScript(segment.base))
      ? '请照抄清单里的 Node 命令并使用声明的执行目录。node 与 node --test 分别授权。' : '') +
    // 只念相对路径时，越界就只剩一句「不在流程根之内」：Agent 读不出流程根在哪、
    // 自己请求的是哪，也就没法判断该改 workdir 还是该怀疑流程根本身错了。
    '执行目录：' + directory.dir + '（' + directory.cwd + '）。'
    + (directory.alias ? directory.alias + '。' : '') + queue.message +
    (['queued', 'already-pending'].includes(queue.status) ? '请停止重试，等待用户处理。' : '') +
    (flow.pausedAt ? '\n' + pausedNote(flow) : ''),
    queue,
  )
}

/**
 * 被拒那一刻「正在做什么」：补录申请单上的现场之一。
 *
 * 只取系统已经记下的事实（阶段、返工清单、已交测试方向），不猜 Agent 的意图——
 * 意图只能由它在重新提交时用 AC 的 verification.commands 说明，
 * 自报一段理由不构成证据，反而会让申请单看起来像已经核过。
 */
export function stageWorkContext(flow) {
  const items = Array.isArray(flow.remediation?.items) ? flow.remediation.items.length : 0
  const directions = Array.isArray(flow.test?.directions) ? flow.test.directions.length : 0
  if (flow.stage === 'S2') return 'S2 开发' + (items ? '（按 ' + items + ' 条修复项返工中）' : '')
  if (flow.stage === 'S4') return 'S4 测试' + (directions ? '（已交 ' + directions + ' 个测试方向）' : '')
  return (STAGE_LABEL[flow.stage] ?? flow.stage) + '（' + flow.stage + '）'
}

/** 补录退回 S1 时，按命令用途给出下一步。 */
export function reopenedMessage(supplemented, what, gateMode, isEvidence = () => true) {
  const commands = Array.isArray(supplemented) ? supplemented : []
  const evidence = commands.filter(isEvidence)
  const auto = gateMode === 'auto'
  const named = commands.length ? commands.map(describeScopeCommand).join('、') : '（清单里没有命令原文）'
  const steps = []
  if (evidence.length < commands.length) steps.push('纯准备命令随清单重新批准，无需指认。')
  if (evidence.length) steps.push('先用 flowgate_supplement 把证据命令挂到对应的验收标准。')
  steps.push(auto ? '调用 flowgate_wait 获取 S1 当场判定结果。' : '调用 flowgate_wait 等 S1 门禁，等用户重新批准 scope。')
  return (auto ? '已把这些命令补进 scope 清单：' : '用户把这几条命令补进了 scope 清单：') + named
    + (auto ? '。scope 已退回 S1，' : '。scope 已退回 S1 重新批准，') + what + '作废。清单重新冻结前，这些命令仍然不能用。'
    + steps.join('') + '沿用已提交的对齐确认。'
}

/**
 * 记下被拒的变更性命令，等用户在门禁上决定补不补。
 *
 * 队列而不是「最近一条」：开发期间连着被拒三条，门禁上要能一次问完，
 * 而不是补一条、重跑一轮、又被拒、再补一条——那正是「随时都能加」的乱象。
 *
 * 用户不该自己去抄命令原文：被拒的是 Agent 刚拼出来的长命令，
 * 让用户复述一遍只会抄错。这里只留原文、阶段与时间，不参与任何判定。
 *
 * 已经明确「不补」的命令不再入队：同一个问题每关问一遍比不修更烦。
 * 「不补」只代表用户知情，不代表放行——这条命令照样会被拒。
 */
export function rememberDeniedCommand(flow, command, reason, directory) {
  if (!flow) return { status: 'not-queued', message: '当前没有可记录的流程，命令未进入待补清单。' }
  const cycle = flow.scopeCycle ?? emptyScopeCycle()
  const queued = uncoveredScopeCommands(cycle.pendingCommands, flow.scope?.data)
  const declined = uncoveredScopeCommands(cycle.declinedCommands, flow.scope?.data)
  const text = command.slice(0, SCOPE_COMMAND_LIMIT)
  const { cwd, dir, error } = directory
  const pending = {
    command: text, dir, cwd, reason, stage: flow.stage, at: Date.now(),
    // 被拒那一刻「正在做什么」：补录申请单上要能看出这条命令是为哪一轮工作拼出来的。
    // 只记系统看得见的事实（阶段与已交产物），不猜 Agent 的意图——
    // 意图只能由它在重新提交时用 AC 引用说明，自报一段理由不构成证据。
    context: stageWorkContext(flow),
    directoryError: error, truncated: command.length > SCOPE_COMMAND_LIMIT,
  }
  const key = queuedCommandKey(pending)
  const supplement = assessCommandSupplement(flow.cwd, pending, commandSupplementContext(flow))
  if (!supplement.ok) return { status: 'not-queued', message: supplement.message + '本次命令未入队。', supplement }
  if (declined.some((entry) => queuedCommandKey(entry) === key)) {
    return { status: 'declined', message: '用户此前已决定不补这条命令，本次未重新加入待补清单。', supplement }
  }
  if (queued.some((entry) => queuedCommandKey(entry) === key)) {
    return { status: 'already-pending', message: '这条命令已在待补清单中，本次未重复入队。', supplement }
  }
  // 队列与清单各有容量上限。队列满时只能保留审计结果。
  if (queued.length >= SCOPE_COMMAND_MAX) {
    return { status: 'queue-full', message: '待补清单已满，本次命令未入队。', supplement }
  }
  const saved = commitFlowChange(flow, (next) => {
    next.scopeCycle ??= emptyScopeCycle()
    next.scopeCycle.pendingCommands = [...(next.scopeCycle.pendingCommands ?? []), pending]
  })
  if (!saved.ok) {
    return { status: 'save-failed', message: '待补请求保存失败，本次命令未入队，可重试。' + saved.message, supplement }
  }
  return {
    status: 'queued',
    message: '这条命令已记进待补清单。' + (flow.gateMode === 'auto'
      ? '保持拒绝，待补本身不阻塞自动通过。需要补录时，用 flowgate_status 查清单，再用 flowgate_commands 处理。'
      : '可在工作台的出口门禁查看并决定是否补录，批准前命令仍会被拒。'),
    supplement,
  }
}

const FORWARDING_ONLY = '仅允许单独转发工具调用，或组合已登记的只读查询。顺序调用用分号隔开。'
const FORWARDING_EXAMPLE = 'const first = await tools.ops_stat({"path":"package.json"}); return [first];'
const FORWARDING_SINGLE_EXAMPLE = 'return await tools.ops_stat({"path":"package.json"});'
const COMBINABLE_READS = new Set([
  'read', 'read_image', 'glob', 'grep',
  'ops_read_files', 'ops_inspect_local_file', 'ops_stat', 'ops_glob', 'ops_grep', 'ops_diff',
])

// 解析失败时把「为什么、在哪、怎么改」三件事一次说清（G66）。
// 只回一句通用骨架等于把定位成本全推给调用方：它只能换一种写法再试一次。
function forwardingRejection(source, { error }) {
  // 解析已经失败：先看它是不是在用 Node IO 绕守卫。
  // 顺序是刻意的——合法转发根本不经过这里，所以剥离器即使误判，
  // 最坏也只是「一段本来就要被拒的代码，理由说得不够准」，不会误伤正常调用；
  // 反过来放到最前面，就得保证剥离器零误报，那是做不到的（T5）。
  const trace = ioTraceOf(source)
  if (trace) return nodeIoRejection(trace)
  const { code, reason, fix, at, detail } = error
  const lines = [
    'code 里的转发语句不合法：' + reason,
    '位置：第 ' + at.line + ' 行第 ' + at.column + ' 列（诊断码 ' + code + '）',
    '  ' + at.text,
    '  ' + ' '.repeat(at.caret) + '^',
  ]
  if (detail && code === 'json-syntax') lines.push('JSON 解析器原话：' + detail)
  lines.push('改法：' + fix)
  // 只提示经过复验的候选：拿源码里每一行往后再试一次解析，真的能通过才敢说「把它单独放进来」。
  // 不做模式猜测——猜错会让调用方照着一件错事改。
  if (code === 'not-a-forwarding-statement' || code === 'trailing-code') {
    const candidate = usableForwardingCandidate(source, at.line)
    if (candidate) lines.push(candidate)
  }
  lines.push('可照抄：' + (code === 'not-a-forwarding-statement' || code === 'trailing-code'
    ? FORWARDING_EXAMPLE : FORWARDING_SINGLE_EXAMPLE))
  lines.push(FORWARDING_ONLY)
  return lines.join('\n')
}

/**
 * Node IO 的拒绝文案（T5）。
 *
 * 关键是把它和「格式写错了」分开：只报格式错时，Agent 读到的是「改改写法再来」，
 * 于是会去改格式，而不会意识到这条路整个禁止——甚至可能被引导着把 require 挪到
 * 别处去试。这里直接说清「不允许」与「该用什么」。
 */
function nodeIoRejection(trace) {
  return [
    'code 里的转发语句不合法：run_code 里不允许直接使用 Node IO / 子进程——它会绕过 scope 守卫（实测可以直接写出任意文件）。',
    '位置：第 ' + trace.line + ' 行第 ' + trace.column + ' 列（诊断码 node-io，命中 ' + trace.label + '）',
    '  ' + trace.text,
    '  ' + ' '.repeat(Math.max(0, trace.column - 1)) + '^',
    '改法：改用 read / ops_grep / ops_stat / write / edit 这类工具调用，它们在流程运行期间会被 scope 守卫逐条核对。',
    FORWARDING_ONLY,
  ].join('\n')
}

function usableForwardingCandidate(source, skipLine) {
  if (typeof source !== 'string') return ''
  const rows = source.split(/\r\n|[\r\n\u2028\u2029]/u)
  const usable = (fragment) => (fragment.startsWith('return') || fragment.startsWith('await')) && explainToolForwarding(fragment).ok
  // 先按单行试：多语句里最常见的就是「其中一行本身是完整转发」，指哪一行最精确。
  for (let index = 0; index < rows.length; index += 1) {
    if (index + 1 === skipLine) continue
    if (!usable(rows[index].trim())) continue
    return '这段代码里第 ' + (index + 1) + ' 行本身已经是一条合法的转发语句，把它单独放进 code 即可，其它语句不要带进来。'
  }
  // 再按「从某一行起到末尾」试：语句本身跨多行时只有这样才认得出。
  for (let index = 0; index < rows.length; index += 1) {
    if (index + 1 === skipLine) continue
    if (!usable(rows.slice(index).join('\n').trim())) continue
    return '这段代码里第 ' + (index + 1) + ' 行起已经是一条合法的转发语句，把它单独放进 code 即可，前面那些语句不要带进来。'
  }
  return ''
}

function forwardingDenial(args, authorize) {
  if (escalationTarget(args)) return 'run_code 转发不接受提权参数。'
  const source = args?.code
  const report = explainToolForwarding(source)
  if (!report.ok) return forwardingRejection(source, report)
  const { plan } = report
  // 读取工具也可能正常返回失败结果。组合不能借 await 假定前置读取成功后再变更。
  if (!plan.regularSingle) {
    for (const [index, call] of plan.calls.entries()) {
      if (COMBINABLE_READS.has(call.name) && !unsafeReadonlyArguments(call.args)) continue
      const prefix = source.slice(0, plan.offsets[index]).split(/\r\n|[\r\n\u2028\u2029]/u)
      return '组合转发仅允许已登记的只读查询。第 ' + prefix.length + ' 行第 ' +
        (prefix.at(-1).length + 1) + ' 列的 ' + call.name + ' 不符合组合条件，整段未执行。' +
        '请先核对读取结果，再单独调用该工具，由原权限规则判定。\n可照抄：' + FORWARDING_SINGLE_EXAMPLE
    }
  }
  for (const call of plan.calls) {
    const denial = authorize(call.name, call.args)
    if (denial) return denial
  }
  return null
}

export function runCodeDenial(flow, args, cwd, mode = 'unknown') {
  return forwardingDenial(args, (name, parameters) => scopeDenial(flow, name, parameters, cwd, mode))
}

export function parseParallelCalls(code) {
  const plan = parseToolForwarding(code)
  return plan?.parallel ? plan.calls : null
}

export function parseSingleToolCall(code) {
  const plan = parseToolForwarding(code)
  return plan?.regularSingle ? plan.calls[0] : null
}

/** 读「文件内容」的入口：单文件查看工具也算读到（G68）。 */
const READ_CONTENT_ENTRIES = new Set(['read', 'ops_read_files', 'ops_inspect_local_file'])

/** 只读元信息入口：看到的是属性、路径或匹配行，没有正文。 */
const READ_METADATA_ENTRIES = new Set(['ops_stat', 'ops_glob', 'ops_grep', 'ops_diff'])

/** 各读取入口把「要读哪个文件」放在哪：不认识的入口也靠这些字段猜它想读什么。 */
const READ_PATH_FIELDS = ['file_path', 'path', 'filePath']

/** 本轮「试着读过但没算」的记录上限：它只是解释用的线索，不该长成流水账。 */
export const REVIEW_READ_MISS_LIMIT = 200

function pathsInReadCall(call) {
  const args = call?.args ?? {}
  if (Array.isArray(args.files)) return args.files.map((file) => file?.path)
  if (Array.isArray(args.paths)) return args.paths
  for (const field of READ_PATH_FIELDS) {
    if (typeof args[field] === 'string' && args[field]) return [args[field]]
  }
  return []
}
// 顺序组合仅凭整段源码无法知道哪些步骤已执行。只从独立读取入口或旧的单次并行入口记账。
function reviewReadCalls(name, args) {
  if (name !== 'run_code') return [{ name, args }]
  const plan = parseToolForwarding(args?.code)
  return plan?.regularSingle || plan?.legacyParallel ? plan.calls : []
}

/** 这次调用点名的、按「读内容」入口打开的文件；结果钩子靠它在打不开时撤销痕迹。 */
export function readTargetsOf(flow, name, args) {
  const calls = reviewReadCalls(name, args)
  const known = READ_CONTENT_ENTRIES
  const files = []
  for (const call of calls) {
    if (!known.has(call.name)) continue
    for (const path of pathsInReadCall(call)) {
      if (typeof path === 'string' && path) files.push(normalizeTarget(flow.cwd, path))
    }
  }
  return files
}

/**
 * 记下子代理这次调用真正读过哪些文件。
 *
 * 评审要求每个目标文件都有读取痕迹（readAttempts），缺一条就把该角度判成未覆盖。
 * 单调用与原有的单次 Promise.all 并行调用展开记账。顺序组合由实际触发的读取入口独立记账。
 *
 * 还要回答「为什么没算」：只看了属性、路径在流程根之外、入口还没被认出来，
 * 都记进 misses，交件被拦时才能说清缺的是哪一件（G68）。
 */
export function recordReadAttempts(attempts, flow, name, args, misses = null) {
  const calls = reviewReadCalls(name, args)
  const known = READ_CONTENT_ENTRIES
  const note = (file, reason, tool) => {
    if (!Array.isArray(misses)) return
    if (misses.some((item) => item?.file === file && item?.reason === reason)) return
    misses.push({ file, reason, tool, at: nowIso() })
  }
  for (const call of calls) {
    const paths = pathsInReadCall(call)
    if (known.has(call.name)) {
      for (const path of paths) {
        if (typeof path !== 'string' || !path) continue
        const file = normalizeTarget(flow.cwd, path)
        // 越界路径没有变成相对形式：它读到的是流程根之外的同名文件，那不能算本工作区的事实。
        if (isAbsolute(file)) {
          note(file, 'wrong-workspace', call.name)
          continue
        }
        attempts.add(file)
      }
      continue
    }
    if (!paths.length) continue
    const reason = READ_METADATA_ENTRIES.has(call.name) ? 'stat-only' : 'unrecognized'
    for (const path of paths) {
      if (typeof path === 'string' && path) note(normalizeTarget(flow.cwd, path), reason, call.name)
    }
  }
}

/**
 * 放行不等于读到：文件不存在或权限不足时，工具会带着 isError 回来，刚才记的痕迹必须撤掉（G68）。
 * 不撤的话，点一个打不开的路径就能替这个角度凑够「读过」的事实。
 */
export function auditReviewReadResult(flow, exec, result) {
  if (flow?.stage !== 'S3') return
  if (result?.isError !== true) return
  const files = readTargetsOf(flow, exec?.name, exec?.arguments)
  if (!files.length) return
  const kept = new Set(Array.isArray(flow.reviewReads) ? flow.reviewReads : [])
  const misses = Array.isArray(flow.reviewReadMisses) ? flow.reviewReadMisses.slice() : []
  let changed = false
  for (const file of files) {
    if (kept.delete(file)) changed = true
    if (!misses.some((item) => item?.file === file && item?.reason === 'open-failed')) {
      misses.push({ file, reason: 'open-failed', tool: exec?.name ?? '', at: nowIso() })
      changed = true
    }
  }
  if (!changed) return
  flow.reviewReads = [...kept]
  flow.reviewReadMisses = misses.slice(-REVIEW_READ_MISS_LIMIT)
}

/**
 * 只读命令里点名的文件也算读取痕迹（G63）。
 *
 * 评审阶段 Agent 完全可能用 `cat src/a.js` 看代码：只认 read 工具，
 * 会把「真的读了、只是换了工具」判成没读——正是 G45 那类「照提示做对了仍被判没做完」。
 * 只认白名单里的读取命令，且只取位置参数：选项（-n / --lines）与纯数字不是文件。
 * 管道与重定向在 S3 本来就拆不开、会被拒，所以这里不必考虑 stdin 形态。
 */
export function recordShellReads(attempts, flow, command) {
  const chain = splitCommandChain(command)
  if (!chain.ok) return
  for (const segment of chain.segments) {
    const tokens = segment.baseMasked.split(/\s+/u).filter(Boolean)
    if (!['cat', 'head', 'tail', 'wc'].includes(tokens[0])) continue
    for (const token of tokens.slice(1)) {
      if (token.startsWith('-') || /^\d+$/u.test(token)) continue
      attempts.add(normalizeTarget(flow.cwd, token))
    }
  }
}

/** JSON.parse 与 JavaScript 对象字面量的原型语义必须一致。 */
export function unsafeReadonlyArguments(value) {
  if (!value || typeof value !== 'object') return false
  return Object.entries(value).some(([key, child]) =>
    ['__proto__', 'prototype', 'constructor', 'sandbox_permissions', 'justification',
      'action', 'mode', 'download_path', 'output_path', 'outputPath', 'save_to'].includes(key) ||
    unsafeReadonlyArguments(child),
  )
}

/**
 * 只读子代理默认拒绝未知能力，防止新增工具绕过写工具黑名单。
 *
 * scopeShell 是「这条命令是否在 S1 批准过的 commands 清单里」的判定器；
 * 没有它时子代理只能跑只读命令。以前这里传的是布尔授权位，
 * 勾一下就把整类变更性命令全放行——用户根本不知道自己在放行什么。
 */
export function readonlyDenial(name, args, scopeShell = null) {
  const denied = '评审 / 测试子代理是只读的：' + name + ' 未被允许，已由宿主端拒绝。'
  if (name === 'ops_result') {
    const { action, ...pageArgs } = args ?? {}
    if (action !== 'page') return denied
    return unsafeReadonlyArguments(pageArgs) ? denied : null
  }
  if (unsafeReadonlyArguments(args)) return denied + ' 不允许原型、状态变更或提权参数。'
  if (name === 'run_code') {
    return forwardingDenial(args, (tool, parameters) => readonlyDenial(tool, parameters, scopeShell))
  }
  if (name === 'working_directory') return args && Object.hasOwn(args, 'cd') ? denied : null
  if (name === 'ops_load_sdk') {
    return Array.isArray(args?.tools) && args.tools.every((tool) => READONLY_OPS_APIS.has(tool)) ? null : denied
  }
  if (READONLY_TOOLS.has(name)) return null
  if (SHELL_TOOLS.has(name)) {
    if (args?.run_in_background) return denied + ' 不能创建脱离 activation 生命周期的后台任务。'
    const rawCommand = typeof args?.command === 'string' ? args.command : ''
    if (SHELL_MULTILINE.test(rawCommand)) return denied + ' 命令含换行：换行是命令分隔符，一次只能跑一条单行命令。'
    const command = rawCommand.trim()
    if (args?.script_path || !command) return denied
    // 切段与逐段判定跟 shellDenial 用的是同一个切分器、同一张白名单：
    // 主 Agent 能用 `git status && git log`、子代理却因为同一串被拒，
    // 两条通道的规则就不再是「同一套」，测试子代理会无端少一条已授权的验证手段。
    const chain = splitCommandChain(command)
    if (!chain.ok) return denied + ' ' + chain.reason
    const segments = chain.segments
    for (const [index, segment] of segments.entries()) {
      const escape = segmentEscape(segment)
      if (escape) {
        // 出路与主通道同一份（escapeDenialText）：子代理和主 Agent 撞上的是同一条判定，
        // 只给一句「不允许」会让它以为换个写法就能过。
        return denied + ' 第 ' + (index + 1) + ' 段' + escapeDenialText(segment, escapingCommandKind(segment)).join('\n')
      }
    }
    // 只读命令放行。原来只认精确的 pwd，评审子代理连 git diff 都拿不到，
    // 只能按文件正文猜改了什么；测试方向也核不了工作区有没有多余改动。
    // git status 会刷新索引文件，但既不改工作区内容也不改历史，属于可接受的副作用。
    const readonly = segments.map((segment) => readonlyCommandOk(segment.baseMasked))
    // 变更性命令只认 S1 批准过的清单：没有清单命中的，一律拒绝。
    // workdir 也要带进去：子代理的 header.cwd 只是默认值，`ops_bash({ command, workdir })`
    // 里真正决定跑哪个程序的是 workdir，只按 header.cwd 判定等于把目录绑定交回给调用方。
    const scope = typeof scopeShell === 'function' ? scopeShell : null
    const perSegment = segments.map((segment, index) => readonly[index] || (scope ? scope([segment], shellWorkdir(args)) : false))
    if (perSegment.every(Boolean)) return null
    if (scope && scope(segments, shellWorkdir(args))) return null
    const failed = perSegment.findIndex((ok) => !ok)
    return denied + (segments.length > 1 ? ' 第 ' + (failed + 1) + ' 段「' + segments[failed].base.slice(0, 60) + '」不在清单里。' : '') +
      ' 测试命令、脚本和解释器不能被推定为只读。' +
      '只有对齐确认 scope.commands 里列出过的命令才能执行；' +
      '不在清单里时请改用只读命令（pwd / ls / cat / git diff / git status / git log / npm ls / npm view / node --check），' +
      '并把该验证要点标为未覆盖，不要反复尝试。'
  }
  return denied
}
