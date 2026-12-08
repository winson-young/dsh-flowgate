/**
 * dsh-flowgate · 审计事件登记表
 *
 * 为什么要有这张表：事件名原来只是散落在写侧代码里的字符串字面量（G30）。
 * 一个功能被删掉之后，写侧那行 `appendEvent(...)` 跟着消失，读侧却完全不知道——
 * 审计流水里于是留下查不到出处的孤儿事件名（`shell.granted`、
 * `write.declared`、`scope.reopened`）。反过来，新加一个事件也没有任何地方登记它
 * 长什么样，读流水的人只能翻源码猜 `detail` 里有哪些字段。
 *
 * 这张表是唯一登记处，三件事都从它派生：
 *   1. 运行时守卫：`appendEvent` 只认这里登记过、且状态是 active 的名字，写错当场抛错；
 *   2. 静态自检：`scripts/verify-events.mjs` 正反两向核对（源码里出现的名字都在表里，
 *      表里每个 active 名字都至少有一个写入点）；
 *   3. 文档：`scripts/gen-events-doc.mjs` 把表渲染进 `docs/development.md` 的标记块，
 *      不手工抄——手工维护的清单一定会漂移，G11 就是现成的例子。
 *
 * 状态只有两种：
 *   - active：现在的代码还会写；
 *   - retired：写侧已经下线，但历史流水里还留着这些记录。保留条目而不是删掉，
 *     是为了让读流水的人能查到「这个名字是什么、为什么没了」，而不是看到一个空白。
 *     retired 的名字不能再被写入——守卫会拦。
 */
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = 'fe2e61e0a842754e4f88bc3f6e24deee58b85d3648a1b7be97581bf2112ac8e3'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/** 现在还会写。 */
export const EVENT_ACTIVE = 'active'
/** 写侧已下线，只留在历史流水里。 */
export const EVENT_RETIRED = 'retired'

const ENTRY = (name, status, when, detail) => Object.freeze({ name, status, when, detail: Object.freeze(detail) })

/**
 * 登记表本体。每一条回答三个问题：叫什么、什么时候写、detail 里有什么。
 *
 * `detail` 是字段名数组，末尾带 `?` 的是可选字段；`...名字` 表示这里展开了一个
 * 外部对象（静态读不出字段名，如实标注，不编造）。
 * 顺序按事件在一条流程里的出现顺序排，读起来像一条时间线。
 */
export const EVENT_TABLE = Object.freeze([
  ENTRY('flow.start_blocked', EVENT_ACTIVE, '同一片目录上已经有一条进行中的流程，这次启动被拒', ['cwd', 'blockedBy', 'relation']),
  ENTRY('flow.started', EVENT_ACTIVE, '一条流程被创建，进入 S1', ['preset', 'title']),
  ENTRY('flow.paused', EVENT_ACTIVE, '暂停当前流程，记录继续提示', ['stage', 'round', 'pausedAt', 'resumeHint', 'reason']),
  ENTRY('flow.resumed', EVENT_ACTIVE, '恢复暂停的流程，记录恢复前的暂停信息', ['stage', 'round', 'pausedAt', 'resumeHint', 'reason']),
  ENTRY('flow.finished', EVENT_ACTIVE, '最后一个阶段通过，流程结束', ['skipped', 'closure', 'counts?', 'pointCounts?']),
  ENTRY('flow.cancelled', EVENT_ACTIVE, '用户取消流程', ['stage', 'reason']),
  ENTRY('flow.rollback', EVENT_ACTIVE, '阶段被退回（正常退回，带完整退回单）', ['from', 'requestedTo', 'to', 'trigger', 'reason', 'note', 'evidence', 'redirected']),
  ENTRY('flow.rollback.redirected', EVENT_ACTIVE, '同一处问题反复出现，退回改道回 S1 重定范围', ['from', 'to', 'repeats', 'gaps?', 'findings?']),
  ENTRY('flow.rollback.skipped', EVENT_ACTIVE, '收到退回请求但没有可退的阶段（流程已结束或阶段已变）', ['from', 'requestedTo', 'to', 'trigger', 'reason', 'note', 'evidence']),
  ENTRY('flow.gate.recovered', EVENT_ACTIVE, '服务重启后发现挂起的门禁请求已失效，补一次收尾', ['gateId', 'kind', 'stage']),

  ENTRY('gate.passed', EVENT_ACTIVE, '用户点了「通过」', ['stage']),
  ENTRY('gate.skipped', EVENT_ACTIVE, '用户点了「跳过」', ['stage']),
  ENTRY('gate.risk_accepted', EVENT_ACTIVE, '用户明确接受评审阻塞风险后继续', ['stage', '...riskAcceptance']),
  ENTRY('gate.advisories_accepted', EVENT_ACTIVE, '用户确认并豁免当前评审的指定非阻塞建议', ['stage', 'reviewId', 'advisoryIds', 'version', 'at']),
  ENTRY('gate.accepted_with_gaps', EVENT_ACTIVE, 'S4 带着未覆盖的验收项结束', ['stage', '...gapAcceptance']),
  ENTRY('gate.auto_passed', EVENT_ACTIVE, '门禁模式是 auto 且没有阻塞项，自动通过', ['stage', 'checks']),
  ENTRY('gate.auto_blocked', EVENT_ACTIVE, '自动模式下这一关有阻塞项，没有自动通过，也没有进入等待', ['stage', 'items', 'pending']),
  ENTRY('gate.timeout', EVENT_ACTIVE, '门禁等待超时，始终没人来点', ['gateId', 'kind', 'stage', 'endKind']),
  ENTRY('gate.interrupted', EVENT_ACTIVE, '门禁等待被中断（不是超时）', ['gateId', 'kind', 'stage', 'endKind']),
  ENTRY('gate.mode.changed', EVENT_ACTIVE, '用户切换门禁模式 auto / manual', ['mode', 'stage']),
  ENTRY('gate.wait.changed', EVENT_ACTIVE, '用户改门禁等待上限（分钟）', ['minutes', 'rejected']),
  // N11：以下三条是「产物交上来、门禁却没开」这一段的完整账。
  // 以前这段只有一个工具返回值，流程状态与流水里都没有痕迹——界面说不出原因，
  // Agent 也没被叫醒，用户只能退回开发修复（清空整份报告、重走一轮）。
  ENTRY('gate.artifact_blocked', EVENT_ACTIVE, '交件被产物自身的缺陷拦下，门禁没有打开', ['stage', 'kind', 'items', 'auto']),
  ENTRY('gate.revision.requested', EVENT_ACTIVE, '用户点「请评审补证据后重提」（S4 是「请补齐测试证据后重提」），要求 Agent 补齐证据重新交件', ['stage', 'attempts', 'items', 'repeat', 'delivered', 'reason']),
  ENTRY('gate.rejected', EVENT_ACTIVE, '用户点了门禁但校验没过，这次点击没有生效', ['stage', 'decision', 'reason', 'kind']),

  ENTRY('scope.frozen', EVENT_ACTIVE, '对齐确认被批准，scope 冻结', ['withoutDocApproval', 'files', 'commands', 'droppedScopeEntries', 'scopeRisks', 'supplemented']),
  ENTRY('scope.supplemented', EVENT_ACTIVE, '用户在 S2 追加条目并就地重新冻结 scope', ['files', 'commands']),
  ENTRY('scope.risks_accepted', EVENT_ACTIVE, '用户明确接受了验收方案缺口', ['codes', 'acs', 'note?', 'decision']),
  ENTRY('scope.command_supplemented', EVENT_ACTIVE, '用户在门禁上补授权了被拒的命令', ['commands', 'from', 'risksAfter', 'requests', 'auto', 'by']),
  // G61：补录之后的增补轮。补进来的命令要有人认领（挂到具体验收标准上）才算有证据，
  // 这一条记的就是「谁把哪条命令挂到了哪几条 AC 上」——S4 认的作证就是这个引用关系。
  ENTRY('scope.command_assigned', EVENT_ACTIVE, '补录命令被挂到验收标准上，S4 才有证据可产出', ['commands', 'acs', 'remaining']),
  // 收回授权与扩大授权分开记：前者不退回、不作废任何产物，后者要做到退 S1 重批。
  // 合成一条，事后就看不出这份清单是被收紧过还是被放宽过。
  ENTRY('scope.command_trimmed', EVENT_ACTIVE, '用户收回了一条没人依赖的命令授权，scope 就地重新冻结', ['commands', 'by', 'remaining']),
  ENTRY('scope.command_gap_decided', EVENT_ACTIVE, '用户对「命令不在清单里」的缺口做了决定：补或不补', ['choice', 'commands', 'stage', 'auto']),
  // R11：文件侧与命令侧各记一条。合并不行——用户要能分开回答「我拒绝过哪些文件」与
  // 「我拒绝过哪些命令」，它们的代价不同：文件补录留在 S2，命令补录退回 S1 重批。
  ENTRY('scope.file_gap_decided', EVENT_ACTIVE, '用户对「文件不在冻结 scope 里」的缺口做了决定：补或不补', ['choice', 'files', 'stage', 'by']),
  // G67：未登记工具被默认拒绝，以及 Agent 就此表态。两条分开记：
  // 前者证明「有东西被拦过」，后者证明「Agent 递交过请求」，而放行仍然只能由用户做出。
  ENTRY('flow.tool_denied', EVENT_ACTIVE, '未登记工具按默认拒绝拦下，记下工具名与阶段', ['name', 'stage', 'allowlisted']),
  ENTRY('flow.tool_allow_requested', EVENT_ACTIVE, 'Agent 请求把某个未登记工具声明为只读，等待用户确认', ['name', 'reason', 'stage', 'by']),
  ENTRY('flow.tool_denial_decided', EVENT_ACTIVE, '用户对被默认拒绝的工具做了决定：放行或维持拒绝', ['name', 'choice', 'by']),

  ENTRY('doc.submitted', EVENT_ACTIVE, 'S1 对齐确认交件', ['decisions', 'assumptions', 'recommendedPreset', 'files', 'commands', 'droppedScopeEntries', 'scopeRisks']),
  ENTRY('doc.revised', EVENT_ACTIVE, '用户打回对齐确认要求改', ['note?', 'truncated?', 'noteLength?', 'targets?']),

  ENTRY('dev.summary', EVENT_ACTIVE, 'S2 交件时采集到的代码变更摘要', ['...changes', 'snapshot', 'complete']),
  ENTRY('review.submitted', EVENT_ACTIVE, 'S3 评审报告交件', ['angles', 'blocking', 'advisories', 'round', 'added', 'persisting', 'waived', 'by?']),
  ENTRY('test.submitted', EVENT_ACTIVE, 'S4 测试报告交件', ['directions', 'failed', 'excluded', 'by?']),
  ENTRY('acceptance.decided', EVENT_ACTIVE, 'S4 验收结果落盘', ['status', 'version', 'counts', 'unpassedPoints', 'pointCounts', 'note', 'at']),

  ENTRY('grill.asked', EVENT_ACTIVE, '追问卡片发出', ['questionId', 'question', 'stage', 'round', 'multiSelect', 'source?', 'deferred?', 'topic?']),
  ENTRY('grill.answered', EVENT_ACTIVE, '用户回答了追问', ['questionId', 'stage', 'round', 'selected', 'custom', 'source?', 'skipped?', 'late?', 'deferred?', 'by?']),

  ENTRY('shell.allowed', EVENT_ACTIVE, 'shell 命令通过判定，即将执行', ['command', 'truncated', 'outcome', 'reason', 'dir', 'cwd', 'mode', 'directoryError?']),
  ENTRY('shell.denied', EVENT_ACTIVE, 'shell 命令被判定拒绝，没有执行', ['command', 'truncated', 'outcome', 'reason', 'dir', 'cwd', 'mode', 'directoryError?']),
  ENTRY('shell.result', EVENT_ACTIVE, '命令执行完毕（或跑挂、或转后台）之后的独立记录', ['command', 'truncated', 'exitCode', 'signal', 'timedOut', 'background', 'mode', 'sandboxDenied?', 'failed?', 'output?', 'assertions?', 'failedLines?']),
  ENTRY('sandbox.escalated', EVENT_ACTIVE, '工具申请提权（申请本身，不管批没批）', ['tool', 'command?', 'truncated?', 'from', 'to', 'justification']),
  ENTRY('sandbox.approved', EVENT_ACTIVE, '提权申请实际生效', ['tool', 'from', 'to', 'effective']),
  ENTRY('sandbox.denied', EVENT_ACTIVE, '提权申请没有生效', ['tool', 'from', 'to', 'effective', 'reason?']),

  ENTRY('preset.set', EVENT_ACTIVE, '用户切换流程预设', ['preset']),
  ENTRY('preset.upgraded', EVENT_ACTIVE, '流程预设被升档', ['from', 'to', 'stage']),
  ENTRY('stage.defaults.followed', EVENT_ACTIVE, '阶段条目跟回默认清单', ['stage']),
  ENTRY('tools.allowlist', EVENT_ACTIVE, '用户改了只读工具豁免清单', ['added', 'removed']),

  ENTRY('analysis.rules.changed', EVENT_ACTIVE, 'S1 需求分析条目开关（注意与 S3 的 rules.changed 分属两个阶段）', ['id', 'enabled']),
  ENTRY('analysis.rule.added', EVENT_ACTIVE, 'S1 新增自定义需求分析条目', ['name']),
  ENTRY('rules.changed', EVENT_ACTIVE, 'S3 评审规则开关（注意与 S1 的 analysis.rules.changed 分属两个阶段）', ['id', 'enabled']),
  ENTRY('rule.added', EVENT_ACTIVE, 'S3 新增自定义评审规则', ['name']),
  ENTRY('rules.saved', EVENT_ACTIVE, 'S3 评审规则整份保存', ['count', 'custom']),
  ENTRY('rules.cleared', EVENT_ACTIVE, 'S3 评审规则清空，回到默认', []),
  ENTRY('angles.changed', EVENT_ACTIVE, 'S3 评审角度开关', ['id', 'enabled']),
  ENTRY('directions.changed', EVENT_ACTIVE, 'S4 测试方向开关', ['id', 'enabled']),
  ENTRY('angle.added', EVENT_ACTIVE, '新增自定义评审角度', ['name']),
  ENTRY('direction.added', EVENT_ACTIVE, '新增自定义测试方向', ['name']),
  ENTRY('audit.degraded', EVENT_ACTIVE, '审计流水写库失败，已降级记进状态快照', ['count', 'message']),
  // 凭据侧的降级与审计流水分开记：一个说「流水断了行」，一个说「这段授权历史没存上」，
  // 混成一个名字之后，事后分不清丢的是哪一份证据。
  ENTRY('ward.degraded', EVENT_ACTIVE, '托管凭据的归档或盖章失败，已降级记进状态快照', ['count', 'message', 'action']),

  ENTRY('shell.granted', EVENT_RETIRED, '早期版本的「命令被授权」，已由 scope.command_supplemented 取代（历史记录 detail 为空对象）', []),
  ENTRY('write.declared', EVENT_RETIRED, '早期版本的「写入声明」，声明通道已删除', []),
  ENTRY('scope.reopened', EVENT_RETIRED, '改名后叫 scope.command_supplemented', []),
])

/**
 * 写侧用的常量：`EVENT.shell_allowed` 就是 `'shell.allowed'`。
 *
 * 为什么要多这一层：`appendEvent(..., 'shell.allowed', ...)` 里的字符串没法被
 * 「拼写检查」——写成 `'shell.allowd'` 也照样落盘，直到有人去查流水才发现多了一种事件。
 * 常量名由事件名机械生成（点换下划线），拼错就是 undefined，守卫当场报错。
 */
export const EVENT = Object.freeze(Object.fromEntries(
  EVENT_TABLE
    .filter((entry) => entry.status === EVENT_ACTIVE)
    .map((entry) => [entry.name.replace(/\./gu, '_'), entry.name]),
))

const BY_NAME = new Map(EVENT_TABLE.map((entry) => [entry.name, entry]))

/** 查一条登记；没登记返回 null。 */
export function eventEntry(name) {
  return BY_NAME.get(String(name)) ?? null
}

/** 全部 active 名字，按表的顺序。 */
export function activeEventNames() {
  return EVENT_TABLE.filter((entry) => entry.status === EVENT_ACTIVE).map((entry) => entry.name)
}

/** 全部 retired 名字，按表的顺序。 */
export function retiredEventNames() {
  return EVENT_TABLE.filter((entry) => entry.status === EVENT_RETIRED).map((entry) => entry.name)
}

/**
 * 写侧守卫：名字必须在表里、且状态是 active。
 *
 * 放在 `appendEvent` 的入口而不是只靠自检，是因为自检只在 `npm run check` 时跑，
 * 而写错事件名的代价（一条查不到出处的流水）是永久落盘的。
 */
export function assertEventName(name) {
  const entry = eventEntry(name)
  if (!entry) {
    throw new Error(
      '事件名「' + String(name) + '」没有登记。先在 lib/events.js 的 EVENT_TABLE 里加一条'
      + '（名字、什么时候写、detail 有哪些字段），再在写侧用 EVENT 常量引用它——'
      + '否则审计流水里会多出一种谁都查不到出处的事件。',
    )
  }
  if (entry.status !== EVENT_ACTIVE) {
    throw new Error(
      '事件名「' + entry.name + '」已经下线（' + entry.when + '），不能再写。'
      + '确实要恢复它，就把 EVENT_TABLE 里的状态改回 active，并在 when 里说明现在由谁写。',
    )
  }
  return entry
}

/**
 * 给每条流水记录补上登记状态。唯一的读取侧入口，调用方把记录序列化成行喂进来
 * （lib/store.js 从库里读审计，一行一条）。
 *
 * 读取侧原来直接把 `type` 当字符串用，于是「旧版本写下、现在没人写」的事件与
 * 「拼错的事件名」在数据里长得一模一样。这里把三态分出来：
 *   - active：现在的代码还会写，正常；
 *   - retired：历史遗留，界面/报告里应当显示成「已下线（旧版本）」而不是当成现役；
 *   - unknown：表里没有，说明数据来自更新版本或有人绕过了守卫，必须显式报出来。
 */
export function summarizeEventLines(lines) {
  const summary = { events: [], retired: 0, unknown: [], malformed: 0 }
  const unknown = new Set()
  for (const line of lines) {
    if (!line.trim()) continue
    let record
    try {
      record = JSON.parse(line)
    } catch {
      summary.malformed += 1
      continue
    }
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      summary.malformed += 1
      continue
    }
    const name = typeof record.type === 'string' ? record.type : ''
    const entry = eventEntry(name)
    if (!entry) unknown.add(name || '(缺少 type)')
    if (entry?.status === EVENT_RETIRED) summary.retired += 1
    summary.events.push({
      ...record,
      status: entry ? entry.status : 'unknown',
      // 下线的名字要一眼看出来是旧版本留下的，不能和现役事件长得一样。
      label: entry
        ? (entry.status === EVENT_RETIRED ? '已下线（旧版本）：' + entry.when : entry.when)
        : '未登记的事件名（可能来自更早或更新的版本）',
    })
  }
  summary.unknown = Array.from(unknown)
  return summary
}
