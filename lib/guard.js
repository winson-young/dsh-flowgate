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
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { EVENT } from './events.js'
import { appendEvent, isDirectory } from './store.js'
import { registerModuleRevision } from './revisions.js'
import { STAGE_LABEL } from './stages.js'
import { SHELL_MULTILINE, chainCoveredBy, readonlyCommandOk, segmentEscape, splitCommandChain } from './shellchain.js'
import { DATA_DIR, SCOPE_COMMAND_LIMIT, SCOPE_COMMAND_MAX, compareKey, describeScopeCommand, emptyScopeCycle, executionDirectory, isInsideDataDir, isOutsideRelative, normalizeScopeEntry, parseScopeCommand, queuedCommandKey } from './scope.js'

export const FLOWGATE_MODULE_REVISION = '7df67161541d69cb79f3aab7384670233de4119733b1c49c8d31f7f2429f8f65'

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
  'flowgate_wait',
])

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


/**
 * run_code 里能绕过工具层的 Node IO 痕迹。
 * run_code 是 PTC：程序里直接 await import('node:fs') 就能写盘，pre-execute 完全看不到。
 * 实测在 S1 阶段用 fs.writeFileSync 成功写出文件，所以这里必须拦。
 */
const RUN_CODE_IO_HINTS = /(?:\bimport\s*\(|\brequire\s*\(|node:fs|node:child_process|node:net|node:http|\bchild_process\b|\bprocess\.(?:binding|dlopen|mainModule)|\bglobalThis\b|\bDeno\b|\bBun\b|\bfs\s*\.|\bwriteFile|\bappendFile|\bunlink|\brmdir|\brenameSync|\bmkdirSync|\bcopyFile|\bcreateWriteStream|\bFunction\s*\(|\beval\s*\(|\bconstructor\s*[.[])/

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

/** 把任意路径规范成相对 cwd 的 posix 形式，便于与 scope 声明比较。 */
export function normalizeTarget(cwd, target) {
  const absolute = isAbsolute(target) ? target : resolve(cwd, target)
  const rel = relative(cwd, absolute)
  if (isOutsideRelative(rel)) return absolute.replaceAll(sep, '/')
  return rel.replaceAll(sep, '/')
}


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
  'flowgate_doc', 'flowgate_gate', 'flowgate_start', 'flowgate_cancel',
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
  return directory.error ? '换目录被拒绝：目标 ' + target + '。' + directory.error + '。' : null
}

export function scopeDenial(flow, name, args, cwd = flow?.cwd, mode = 'unknown') {
  if (!flow || flow.finished) return null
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
    return (
      '工具 ' + name + ' 没有在 flowgate 的只读登记表里，无法核对它是否会改动磁盘，已拒绝。\n' +
      '只读工具请登记进 lib/index.js 的 PASSIVE_TOOLS；写工具请按 scope 声明要改的文件。\n' +
      '如果你确认这个工具只读，可以在工作台「阶段设置 → 只读豁免」里声明它，' +
      '或让用户在那里声明；写工具与 shell 不接受这种豁免。'
    )
  }
  if (result.kind === 'unknown') return result.reason
  if (result.kind === 'none') return null
  for (const target of result.targets) {
    const denial = targetDenial(flow, target, cwd)
    if (denial) return denial
  }
  return null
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
    return (
      '当前处于 ' + flow.stage + '（' + STAGE_LABEL[flow.stage] + '）阶段，不能修改业务代码。' +
      '要先通过 S1 门禁（批准并冻结 scope）进入开发阶段，写操作才会被允许。'
    )
  }
  if (!flow.scope?.frozen) {
    return 'scope 尚未冻结，开发阶段的写操作被拒绝。请先回到需求分析阶段点击「批准并冻结 scope」。'
  }
  // scope 只授权具体文件；已存在的目录不能借规范化后的相等路径获得整棵树权限。
  if (/[\\/]$/u.test(target.path) || isDirectory(resolve(cwd, target.path))) {
    return 'scope 只允许精确文件目标，不接受目录：' + normalized
  }
  const allowed = flow.scope.data?.in_scope?.files_expected_to_change ?? []
  const targetKey = compareKey(normalized)
  const matched = allowed.some((entry) => {
    const normalizedEntry = normalizeScopeEntry(flow.cwd, entry)
    if (!normalizedEntry) return false
    const entryKey = compareKey(normalizedEntry)
    return targetKey === entryKey
  })
  if (!matched) {
    return (
      '该文件不在冻结 scope 内：' + normalized + '\n' +
      'scope 声明的文件：' + (allowed.length ? allowed.join('、') : '（空）') + '\n' +
      '要修改它，必须先回到需求分析阶段更新 scope.json 并重新批准。'
    )
  }
  return null
}

/**
 * scope 命令清单匹配。
 *
 * 清单是用户在批准需求文档时一并过目的，所以它的粒度是「具体命令」而不是「阶段授权」。
 * 判定单元是「段」：一条 `&&` 链要么整条写进清单，要么每一段各自被批准过。
 * 末尾的 `*` 只做前缀通配，例如 `node --check *`；它不会跨过逃逸字符，
 * 因为分隔符与元字符在切段时就被拒了（lib/shellchain.js）。
 *
 * @param {Array<{base: string}>} segments 已切分的段
 */
export function scopeCommandMatches(flow, segments, directory) {
  const list = flow.scope?.data?.in_scope?.commands
  if (directory.error || !Array.isArray(list) || list.length === 0) return false
  const dirKey = compareKey(directory.dir)
  const allowed = []
  for (const entry of list) {
    // 条目可能带目录后缀，剥掉后缀剩下的才是要比较的命令；后缀就是这条授权的目录边界。
    const parsed = parseScopeCommand(entry)
    if (!parsed) continue
    // 目录精确相等才算命中：条目只认它声明的那个目录，子目录要另写一条。
    // 放宽成「子目录也算」等于让 [packages] 覆盖 packages/web 下的另一套 npm 脚本——
    // 同名的 build 脚本做的是完全不同的事。
    if (compareKey(parsed.dir) !== dirKey) continue
    allowed.push(parsed.command)
  }
  return chainCoveredBy(segments, allowed)
}
/**
 * 每条 shell 命令都进审计流水。
 *
 * 判定结果只留在返回值里的话，事后没人能回答「这一轮到底跑了哪些命令」——
 * flows.jsonl 里原来只有「开关被点过」这种记录，没有命令原文。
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
  appendEvent(flow.cwd, flow, EVENT.shell_result, {
    command: command.slice(0, SHELL_AUDIT_LIMIT),
    truncated: command.length > SHELL_AUDIT_LIMIT,
    exitCode: Number.isInteger(value.exitCode) ? value.exitCode : null,
    signal: typeof value.signal === 'string' ? value.signal : null,
    timedOut: value.timedOut === true,
    // 后台任务没有退出码，只有 jobId：把它标出来，免得被当成「跑完且成功」。
    background: value.kind === 'background' || typeof value.jobId === 'string',
    mode,
    ...(sandbox.denied === true ? { sandboxDenied: true } : {}),
    ...(result?.isError === true ? { failed: true } : {}),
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
  const rawCommand = typeof args?.command === 'string' ? args.command : ''
  const directory = shellDirectory(flow.cwd, cwd, shellWorkdir(args))
  // 检查原始命令，避免 trim 隐去首尾的换行。
  if (SHELL_MULTILINE.test(rawCommand)) {
    auditShell(flow, rawCommand, 'multiline', '多行命令', directory, mode)
    return '多行命令被拒绝：换行是 shell 命令分隔符。请每次提交一条单行命令。'
  }
  const command = rawCommand.trim()
  if (!command) {
    auditShell(flow, rawCommand, 'empty', '空命令', directory, mode)
    return '空 shell 命令被拒绝。'
  }
  // 拆不开时直接说切分器的理由：`;` 是无条件继续、`||` 是失败后继续、`&` 是丢后台……
  // 笼统说一句「这条命令可能写盘」对一条查看命令是错的，用户从界面看不出差别。
  const chain = splitCommandChain(command)
  if (!chain.ok) {
    auditShell(flow, command, chain.code === 'multiline' ? 'multiline' : 'escape', chain.reason, directory, mode)
    return chain.reason + '\n' +
      '这条命令无法核对冻结 scope，已拒绝：' + command.slice(0, 120) + '\n' +
      (chain.code === 'too-long'
        ? '拆成几条更短的命令分别提交即可，每条都在只读白名单或 scope 清单里就行。'
        : '想一次跑两条查看命令请用 `&&` 连接；其余分隔符一律不接受。')
  }
  const segments = chain.segments
  // 段内自己就能写盘或执行任意代码的痕迹：`--output`、解释器内联。
  for (const [index, segment] of segments.entries()) {
    const escape = segmentEscape(segment)
    if (escape) {
      auditShell(flow, command, 'escape', escape, directory, mode)
      return '第 ' + (index + 1) + ' 段含' + escape + '，无法核对冻结 scope，已拒绝：' +
        segment.text.slice(0, 120) + '\n' +
        (segments.length > 1 ? '整条命令：' + command.slice(0, 120) + '\n' : '') +
        '请改用读取工具（read / ops_grep / ops_stat）。'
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
    const basis = readonly.every(Boolean)
      ? '只读白名单'
      : readonly.some(Boolean) ? '只读白名单 + scope 命令清单' : 'scope 命令清单'
    auditShell(flow, command, 'allowed', basis + note, directory, mode)
    return null
  }
  const failed = perSegment.findIndex((ok) => !ok)
  auditShell(flow, command, 'denied', directory.error ?? '不在白名单、不在 scope 清单', directory, mode)
  // 只有 S2 / S4 被拒才算「清单写漏」：S1 还没批准 scope、S3 是评审阶段，
  // 这两处跑变更性命令本身就是阶段违规，把命令塞进清单等于替这次越界背书。
  const supplementable = flow.stage === 'S2' || flow.stage === 'S4'
  if (supplementable) rememberDeniedCommand(flow, command, '不在 scope 命令清单', directory)
  return (
    '当前处于 ' + flow.stage + '（' + STAGE_LABEL[flow.stage] + '）阶段，只允许只读 shell 命令：' +
    (segments.length > 1
      ? '第 ' + (failed + 1) + ' 段「' + segments[failed].base.slice(0, 80) + '」不在白名单、也不在 scope 清单\n整条命令：'
      : '') +
    command.slice(0, 120) + '\n' +
    '变更性命令只有一条通道：在需求文档的 scope.commands 里列出它，由用户在批准 scope 时一并过目。' +
    (supplementable
      ? '执行目录：' + directory.dir + '。' + (directory.error ? directory.error + '。' : '') +
        '这条命令已记进待补清单，用户下次到门禁时会看到它并决定补不补。在补上之前不要换别的写法再试一次：' +
        '那只会多出一条待补命令，不会让这条命令跑起来。'
      : '这里没有别的授权开关。')
  )
}

/** 补录申请单里的清单条目原文：S1 的两道反向核对要按它逐条比对。 */
export function supplementedCommandList(flow) {
  return (Array.isArray(flow?.scopeCycle?.requests) ? flow.scopeCycle.requests : []).map((entry) => entry.entry).filter(Boolean)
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

/**
 * 补命令把流程退回 S1 之后，三个工具（gate / review / test）共用的说明。
 *
 * 只说三件事：哪几条被补进来了、眼下这份东西作废了、重新走 S1 时要拿什么来换。
 * 第三件是 G41 的核心：补录不是「用户点头就完事」，Agent 必须回来为每条命令说明
 * 它证明哪一条验收标准——否则这些命令进了清单也产不出证据。
 */
export function reopenedMessage(supplemented, what) {
  const list = Array.isArray(supplemented) ? supplemented : []
  return '用户把这几条命令补进了 scope 清单：' + (list.length ? list.map(describeScopeCommand).join('、') : '（清单里没有命令原文）') +
    '。scope 已退回 S1 重新批准，' + what + '作废。' +
    '现在停下来。重新走 S1 时，每条补录命令都要有验收标准为它作证：' +
    '把命令本体照抄进对应 AC 的 verification.commands，说明它证明哪一条。' +
    '清单里的方括号只说明这条命令在哪个目录跑（例如 npm run build（在 packages/web 目录执行）），' +
    'verification.commands 里要写命令本身，不要连方括号一起写；' +
    '命令的收尾（重定向、管道截取）也不必照抄，比对时会统一归一。' +
    '说明它证明哪一条。没人作证的命令会让这份 scope 批不了；原样删掉它同样批不了——' +
    '补录是用户在门禁上做过的决定，只能由用户再走一次「不补」来撤销。' +
    '等用户重新批准 scope，再按 flowgate_status 给出的阶段开始工作。'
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
  if (!flow) return
  // 防御式补齐：手工拼出来的 flow（测试夹具、迁移前的旧快照）可能没有这一层。
  // 缺它就会崩在「读 pendingCommands」上，比记不下这条被拒命令更糟。
  if (!flow.scopeCycle) flow.scopeCycle = emptyScopeCycle()
  const text = command.slice(0, SCOPE_COMMAND_LIMIT)
  const { cwd, dir, error } = directory
  if (!Array.isArray(flow.scopeCycle.pendingCommands)) flow.scopeCycle.pendingCommands = []
  if (!Array.isArray(flow.scopeCycle.declinedCommands)) flow.scopeCycle.declinedCommands = []
  const pending = {
    command: text, dir, cwd, reason, stage: flow.stage, at: Date.now(),
    // 被拒那一刻「正在做什么」：补录申请单上要能看出这条命令是为哪一轮工作拼出来的。
    // 只记系统看得见的事实（阶段与已交产物），不猜 Agent 的意图——
    // 意图只能由它在重新提交时用 AC 引用说明，自报一段理由不构成证据。
    context: stageWorkContext(flow),
    directoryError: error, truncated: command.length > SCOPE_COMMAND_LIMIT,
  }
  const key = queuedCommandKey(pending)
  if (flow.scopeCycle.declinedCommands.some((entry) => queuedCommandKey(entry) === key)) return
  if (flow.scopeCycle.pendingCommands.some((entry) => queuedCommandKey(entry) === key)) return
  // 队列不是无限账本：清单本身就装不下超过 SCOPE_COMMAND_MAX 条，
  // 再往队列里堆只会让用户在门禁上看一屏补不进去的命令。
  if (flow.scopeCycle.pendingCommands.length >= SCOPE_COMMAND_MAX) return
  flow.scopeCycle.pendingCommands.push(pending)
}

/**
 * 去掉注释与字符串字面量，只留可执行代码。
 *
 * 检测 Node IO 时不能直接扫原文：命令文本、文件路径在字符串里，说明文字在注释里，
 * `tools.ops_bash({ command: 'rmdir .tmp-x' })` 与 `// 清理 rmdir 残留` 都会被
 * \brmdir 误判成 Node IO，一条正常的清理命令就整条被拒（实机踩到）。
 * 真正的 IO 痕迹（import(、require(、fs.writeFileSync、globalThis[...]）都出现在
 * 字面量与注释之外，剥掉它们不会漏判。
 */
export function stripCodeNoise(code) {
  const noStrings = String(code).replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/gu, "''")
  return noStrings
    .replace(/\/\*[\s\S]*?\*\//gu, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/gu, '$1')
}

/**
 * 严格 JSON 单调用：`return await tools.<名字>({...})`。
 *
 * 开头与结尾允许注释：batching-guidance 这类插件要求程序第一行写 `// plan: …`。
 * 不认前置注释的话，Agent 照报错提示改成单调用也永远解析不出来，一律退化成
 * 「提到工具名就拒绝」——提示与行为自相矛盾（实机踩到）。
 */
const SINGLE_CALL = /^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*(?:return\s+)?await\s+tools\.([A-Za-z_][A-Za-z0-9_]*)\(([\s\S]*)\)\s*;?(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*$/u

/** run_code 判定：拦住绕过工具层的 Node IO / 子进程（P0-5）。 */
export function runCodeDenial(flow, args, cwd, mode = 'unknown') {
  const code = typeof args?.code === 'string' ? args.code : ''
  if (!code.trim()) return '空 run_code 程序被拒绝。'
  const bare = stripCodeNoise(code)
  if (RUN_CODE_IO_HINTS.test(bare)) {
    return (
      'run_code 里不允许直接使用 Node IO / 子进程：它会绕过 scope 守卫（实测可以直接写出任意文件）。\n' +
      '请改用 read / ops_grep / ops_stat / write / edit 这类工具调用，' +
      '它们在流程运行期间会被 scope 守卫逐条核对。'
    )
  }
  // 单调用形式（await tools.x(严格 JSON)）能静态解析，就把参数也判一遍。
  const parsed = parseSingleToolCall(code)
  if (parsed) return scopeDenial(flow, parsed.name, parsed.args, cwd, mode)

  // 多语句程序解析不出参数。这里不能直接放行：`const r = await tools.ops_remove({...})`
  // 的写操作会从这条缝里漏过去。退一步按「程序里提到了哪些工具」判：
  // 出现任何一个没登记成只读的工具名，就拒绝。
  const mentioned = new Set()
  // 点访问在剥过字面量的代码里找；括号访问的工具名本身就是字符串，
  // 只能回原文找——只扫 bare 会让 tools['ops_remove'] 变成 tools[''] 而漏判。
  for (const match of bare.matchAll(/tools\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)/gu)) mentioned.add(match[1])
  for (const match of code.matchAll(/tools\s*\[\s*['"`]([A-Za-z_][A-Za-z0-9_]*)['"`]\s*\]/gu)) mentioned.add(match[1])
  // shell 工具在这里不算「无法核对」：它自己的命令文本会由嵌套调用的 pre-execute 再判一次
  // （实测 run_code 里 await tools.ops_bash(...) 仍会触发守卫），这里再拦一遍只是把
  // 正常的「先跑只读命令、再读结果」程序整段拒掉。
  const risky = Array.from(mentioned).filter((name) => !PASSIVE_TOOLS.has(name) && name !== 'run_code' && !SHELL_TOOLS.has(name))
  if (risky.length > 0) {
    return (
      'run_code 程序里用到了需要核对 scope 的工具：' + risky.join('、') + '\n' +
      '多语句程序无法静态取出参数，也就无法核对它要改哪个文件。\n' +
      '请拆成单次调用 `return await tools.<名字>(<严格 JSON 参数>)`，或改用独立的 write / edit 调用。'
    )
  }
  return null
}

/**
 * 并行只读：`return await Promise.all([tools.a({...}), tools.b({...})])`。
 *
 * 评审要一次核对十几个文件，逐个单调用转发既慢又容易超出步数上限。
 * 只放行这一种并行形状：每个元素仍是「工具名 + 严格 JSON 参数」，
 * 逐个过同一套只读判定，不解释任何其他 JavaScript。
 */
const PARALLEL_CALL = /^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*return\s+await\s+Promise\.all\(\s*\[([\s\S]*)\]\s*\)\s*;?(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*$/u
const PARALLEL_ELEMENT = /^tools\.([A-Za-z_][A-Za-z0-9_]*)\(([\s\S]*)\)$/u

/** 按顶层逗号切分：JSON 里的逗号、字符串里的逗号都不能切。 */
export function splitTopLevel(text) {
  const parts = []
  let depth = 0
  let quote = null
  let current = ''
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quote) {
      current += char
      if (char === '\\') {
        current += text[index + 1] ?? ''
        index += 1
      } else if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char
      current += char
      continue
    }
    if (char === '{' || char === '[' || char === '(') depth += 1
    if (char === '}' || char === ']' || char === ')') depth -= 1
    if (char === ',' && depth === 0) {
      parts.push(current)
      current = ''
      continue
    }
    current += char
  }
  if (current.trim()) parts.push(current)
  return parts
}

/** 解析并行只读调用；形状不对返回 null。 */
export function parseParallelCalls(code) {
  const match = PARALLEL_CALL.exec(code)
  if (!match) return null
  const parts = splitTopLevel(match[1])
  if (!parts.length) return null
  const calls = []
  for (const part of parts) {
    const element = PARALLEL_ELEMENT.exec(part.trim())
    if (!element || element[1] === 'run_code') return null
    try {
      const args = JSON.parse(element[2])
      if (!args || typeof args !== 'object' || Array.isArray(args)) return null
      calls.push({ name: element[1], args })
    } catch {
      return null
    }
  }
  return calls
}

/** 解析 return await tools.<名字>(<严格 JSON>)；解析不出来返回 null。 */
export function parseSingleToolCall(code) {
  const match = SINGLE_CALL.exec(code)
  if (!match || match[1] === 'run_code') return null
  try {
    const args = JSON.parse(match[2])
    if (!args || typeof args !== 'object' || Array.isArray(args)) return null
    return { name: match[1], args }
  } catch {
    return null
  }
}

/**
 * 记下子代理这次调用真正读过哪些文件。
 *
 * 评审要求每个目标文件都有读取痕迹（readAttempts），缺一条就把该角度判成未覆盖。
 * 所以这里的形状识别必须和守卫放行的形状完全一致：单调用与 Promise.all 并行调用都算。
 * 只认单调用会让「并行读三个文件」被判成没读——而并行恰恰是我们鼓励的写法。
 */
export function recordReadAttempts(attempts, flow, name, args) {
  let calls
  if (name === 'run_code') {
    calls = parseParallelCalls(args?.code)
    if (!calls) {
      const single = parseSingleToolCall(args?.code)
      calls = single ? [single] : []
    }
  } else {
    calls = [{ name, args }]
  }
  for (const call of calls) {
    if (call.name !== 'read' && call.name !== 'ops_read_files') continue
    const paths = call.name === 'read'
      ? [call.args?.file_path]
      : Array.isArray(call.args?.files) ? call.args.files.map((file) => file?.path)
        : Array.isArray(call.args?.paths) ? call.args.paths : [call.args?.path]
    for (const path of paths) {
      if (typeof path === 'string' && path) attempts.add(normalizeTarget(flow.cwd, path))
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
    // PTC 的任意 JS 可直接 import Node，不能只检查嵌套 tools.*。
    // 只接收两种形状：单个工具调用，或 Promise.all 里的一批只读调用；
    // 参数必须是严格 JSON，不执行/解释其他代码。
    const code = typeof args?.code === 'string' ? args.code : ''
    const parallel = parseParallelCalls(code)
    if (parallel) {
      for (const call of parallel) {
        const denial = readonlyDenial(call.name, call.args, scopeShell)
        if (denial) return denial
      }
      return null
    }
    const match = SINGLE_CALL.exec(code)
    if (!match || match[1] === 'run_code') {
      return denied + ' 仅允许 return await tools.<工具名>(<JSON 参数>) 或 return await Promise.all([tools.<工具名>(<JSON 参数>), …])。'
    }
    try {
      const parameters = JSON.parse(match[2])
      if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) return denied
      return readonlyDenial(match[1], parameters, scopeShell)
    } catch {
      return denied + ' 工具参数必须是严格 JSON，不能包含其他 JavaScript。'
    }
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
        return denied + ' 第 ' + (index + 1) + ' 段含' + escape +
          '，不允许重定向、管道、子 shell 或解释器内联。'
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
      '只有需求文档 scope.commands 里列出过的命令才能执行；' +
      '不在清单里时请改用只读命令（pwd / ls / cat / git diff / git status / git log / node --check），' +
      '并把该验证要点标为未覆盖，不要反复尝试。'
  }
  return denied
}
