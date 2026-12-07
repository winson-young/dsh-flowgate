/**
 * 实时进度：把「正在做什么」和「做到哪一步」翻译成工作台能直接显示的两组字段。
 *
 * 这两件事原来都在 lib/index.js 的「实时进度」分区里，紧贴服务类实现。它们的形状相同：
 * 只读流程快照与工具执行参数，不写状态、不碰磁盘、不记日志。搬成独立模块后，
 * 服务层只管「什么时候算」，本模块只管「怎么算」，进度口径只有一份。
 */
import { STAGES, STAGE_LABEL } from './stages.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '477c4e9d659f0abc312cf635ab93490e7a895ea08a361da4edfee17aed6451a5'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/**
 * 工具名 → 一句用户能看懂的「正在做什么」。
 * 只翻译常见的读写与流程工具，未知工具退化成工具名本身。
 */
const TOOL_ACTIVITY = {
  read: '读取文件',
  read_files: '读取文件',
  ops_read_files: '读取文件',
  ops_inspect_local_file: '查看文件',
  write: '写入文件',
  write_file: '写入文件',
  edit: '修改文件',
  edit_file: '修改文件',
  str_replace_editor: '修改文件',
  ops_edit_file: '修改文件',
  grep: '搜索代码',
  ops_grep: '搜索代码',
  glob: '查找文件',
  ops_glob: '查找文件',
  ops_bash: '执行命令',
  bash: '执行命令',
  run_code: '运行脚本',
  dispatch: '分派任务',
  task: '分派任务',
  flowgate_ask: '整理决策问题',
  flowgate_doc: '撰写对齐确认',
  flowgate_gate: '请求阶段门禁',
  flowgate_review: '评审代码',
  flowgate_review_run: '评审代码',
  flowgate_test: '验证测试',
  flowgate_test_run: '验证测试',
}

/** 取第一个非空字符串参数。 */
function pickText() {
  for (let i = 0; i < arguments.length; i += 1) {
    const value = arguments[i]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

/** 长路径只留末两段，避免把整条绝对路径塞进一行小字。 */
function shortDetail(text, max) {
  const flat = String(text).replace(/\s+/g, ' ')
  const parts = flat.split(/[\\/]/).filter(Boolean)
  const tail = parts.length > 2 ? parts.slice(-2).join('/') : flat
  return tail.length > max ? tail.slice(0, max - 1) + '…' : tail
}

/**
 * 把一次工具执行翻译成工作台能直接显示的「正在进行」摘要。
 * 参数只取路径 / 命令 / 关键字这类可读字段，不上报整段内容。
 */
export function activityOf(exec) {
  const name = typeof exec?.name === 'string' ? exec.name : ''
  const args = exec?.arguments && typeof exec.arguments === 'object' ? exec.arguments : {}
  const label = TOOL_ACTIVITY[name] ?? (name ? '调用 ' + name : '调用工具')
  const detail = pickText(args.path, args.file_path, args.filePath, args.command, args.pattern, args.query, args.title)
  return {
    tool: name,
    text: detail ? label + '：' + shortDetail(detail, 52) : label,
    at: Date.now(),
  }
}

/** 每个阶段在总进度里的权重：四段等分，读起来最直观。 */
const STAGE_WEIGHT = 25

/**
 * 当前阶段的内部完成度。只看已经发生的事实（对齐确认交没交、代码动没动），
 * 不按时间瞎猜比例——进度条宁可粗一点，也不要骗人。
 */
function stageFraction(flow, stage) {
  if (stage === 'S1') {
    if (flow.doc?.html) return 0.9
    return Math.min(0.75, 0.15 + (flow.grill?.answered?.length ?? 0) * 0.15)
  }
  if (stage === 'S2') return flow.devChanges ? 0.8 : 0.15
  if (stage === 'S3') return flow.review ? 0.85 : 0.1
  if (stage === 'S4') return flow.test ? 0.85 : 0.1
  return 0
}

/** 用户跳过过的阶段数：清单里要能看出「这条流程是被人推着走的」。 */
export function skippedCount(flow) {
  return STAGES.filter((s) => flow.stages[s].status === 'skipped_by_user').length
}

/** 阶段级进度：已完成阶段满格，当前阶段按内部事实给部分进度。 */
export function progressOf(flow) {
  const settled = (s) => ['passed', 'skipped_by_user', 'accepted_with_risk', 'accepted_with_advisories'].includes(flow.stages[s].status)
  let percent = 0
  const steps = STAGES.map((s) => {
    if (settled(s)) {
      percent += STAGE_WEIGHT
      return { id: s, label: STAGE_LABEL[s], status: 'done', percent: 100 }
    }
    if (s === flow.stage && !flow.finished) {
      const fraction = stageFraction(flow, s)
      percent += STAGE_WEIGHT * fraction
      return { id: s, label: STAGE_LABEL[s], status: 'active', percent: Math.round(fraction * 100) }
    }
    return { id: s, label: STAGE_LABEL[s], status: 'pending', percent: 0 }
  })
  return {
    // 结束的流程不该停在 99%：正常收尾直接给满，放弃则保留实际进度。
    percent: flow.cancelled ? Math.round(percent) : flow.finished ? 100 : Math.max(0, Math.min(99, Math.round(percent))),
    stageIndex: Math.max(0, STAGES.indexOf(flow.stage)),
    label: STAGE_LABEL[flow.stage] ?? '',
    steps,
  }
}
