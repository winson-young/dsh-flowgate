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
 *   1. 运行时守卫：`appendEvent` 只认这里登记过的名字，写错当场抛错；
 *   2. 静态自检：`scripts/verify-events.mjs` 正反两向核对（源码里出现的名字都在表里，
 *      表里每个名字都至少有一个写入点）；
 *   3. 文档：`scripts/gen-events-doc.mjs` 把表渲染进 `docs/development.md` 的标记块，
 *      不手工抄——手工维护的清单一定会漂移，G11 就是现成的例子。
 *
 * 表里只有现在还会写的事件：本项目不考虑旧数据，写侧删掉的事件名直接出表，
 * 读流水时遇到表里没有的名字就如实报成「未登记」，不为它保留一条「已下线」的墓碑——
 * 墓碑是给需要长期解释历史的人看的，而这里的旧记录本来就不需要解释（G72）。
 */
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '07ddf98af93caa875b766fc1547ea827ca253c41d88137aff95241c3ceb25cac'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

const ENTRY = (name, when, detail) => Object.freeze({ name, when, detail: Object.freeze(detail) })

/**
 * 登记表本体。每一条回答三个问题：叫什么、什么时候写、detail 里有什么。
 *
 * `detail` 是字段名数组，末尾带 `?` 的是可选字段；`...名字` 表示这里展开了一个
 * 外部对象（静态读不出字段名，如实标注，不编造）。
 * 顺序按事件在一条流程里的出现顺序排，读起来像一条时间线。
 */
export const EVENT_TABLE = Object.freeze([
  ENTRY('flow.start_blocked', '同一片目录上已经有一条进行中的流程，这次启动被拒', ['cwd', 'blockedBy', 'relation']),
  ENTRY('flow.started', '一条流程被创建，进入 S1', ['preset', 'title']),
  ENTRY('flow.paused', '暂停当前流程，记录继续提示', ['stage', 'round', 'pausedAt', 'resumeHint', 'reason']),
  ENTRY('flow.resumed', '恢复暂停的流程，记录恢复前的暂停信息', ['stage', 'round', 'pausedAt', 'resumeHint', 'reason']),
  ENTRY('flow.finished', '最后一个阶段通过，流程结束', ['skipped', 'closure', 'counts?', 'pointCounts?']),
  ENTRY('flow.cancelled', '用户取消流程', ['stage', 'reason']),
  ENTRY('flow.rollback', '阶段被退回（正常退回，带完整退回单）', ['from', 'requestedTo', 'to', 'trigger', 'reason', 'note', 'evidence', 'redirected']),
  ENTRY('flow.rollback.redirected', '同一处问题反复出现，退回改道回 S1 重定范围', ['from', 'to', 'repeats', 'gaps?', 'findings?']),
  ENTRY('flow.rollback.skipped', '收到退回请求但没有可退的阶段（流程已结束或阶段已变）', ['from', 'requestedTo', 'to', 'trigger', 'reason', 'note', 'evidence']),
  ENTRY('flow.gate.recovered', '服务重启后发现挂起的门禁请求已失效，补一次收尾', ['gateId', 'kind', 'stage']),
  ENTRY('snapshot.repaired', '冷恢复发现快照里的坏值并按固定方向修正', ['repairs']),

  ENTRY('gate.passed', '用户点了「通过」', ['stage']),
  ENTRY('gate.skipped', '用户点了「跳过」', ['stage', 'overrides?']),
  ENTRY('gate.risk_accepted', '用户明确接受评审阻塞风险后继续', ['stage', '...riskAcceptance', 'overrides']),
  ENTRY('gate.advisories_accepted', '用户确认并豁免当前评审的指定非阻塞建议', ['stage', 'reviewId', 'advisoryIds', 'version', 'at']),
  ENTRY('gate.accepted_with_gaps', 'S4 带着未覆盖的验收项结束', ['stage', '...gapAcceptance']),
  ENTRY('gate.auto_passed', '门禁模式是 auto 且没有阻塞项，自动通过', ['stage', 'checks']),
  ENTRY('gate.auto_blocked', '自动模式下这一关有阻塞项，没有自动通过，也没有进入等待', ['stage', 'items', 'pending']),
  ENTRY('gate.timeout', '门禁等待超时，始终没人来点', ['gateId', 'kind', 'stage', 'endKind']),
  ENTRY('gate.interrupted', '门禁等待被中断（不是超时）', ['gateId', 'kind', 'stage', 'endKind']),
  ENTRY('gate.mode.changed', '用户切换门禁模式 auto / manual', ['mode', 'stage']),
  ENTRY('gate.wait.changed', '用户改门禁等待上限（分钟）', ['minutes', 'rejected']),
  // N11：以下三条是「产物交上来、门禁却没开」这一段的完整账。
  // 以前这段只有一个工具返回值，流程状态与流水里都没有痕迹——界面说不出原因，
  // Agent 也没被叫醒，用户只能退回开发修复（清空整份报告、重走一轮）。
  ENTRY('gate.artifact_blocked', '交件被产物自身的缺陷拦下，门禁没有打开', ['stage', 'kind', 'items', 'auto']),
  ENTRY('gate.revision.requested', '用户点「请评审补证据后重提」（S4 是「请补齐测试证据后重提」），要求 Agent 补齐证据重新交件', ['stage', 'attempts', 'items', 'repeat', 'delivered', 'reason']),
  ENTRY('gate.rejected', '用户点了门禁但校验没过，这次点击没有生效', ['stage', 'decision', 'reason', 'kind']),

  ENTRY('scope.frozen', '对齐确认被批准，scope 冻结', ['withoutDocApproval', 'files', 'commands', 'droppedScopeEntries', 'scopeRisks', 'supplemented']),
  ENTRY('scope.file_supplement_requested', 'Agent 在 S2 登记文件补录申请，等待用户批准', ['files', 'by', 'acceptance', 'at']),
  ENTRY('scope.supplemented', 'S2 文件补录已生效，scope 就地重新冻结', ['files', 'commands', 'by?', 'at?', 'acceptance?']),
  ENTRY('scope.risks_accepted', '用户明确接受了验收方案缺口', ['codes', 'acs', 'note?', 'decision']),
  ENTRY('scope.command_supplemented', '用户在门禁上补授权了被拒的命令', ['commands', 'from', 'risksAfter', 'requests', 'auto', 'by']),
  // G61：补录之后的增补轮。补进来的命令要有人认领（挂到具体验收标准上）才算有证据，
  // 这一条记的就是「谁把哪条命令挂到了哪几条 AC 上」——S4 认的作证就是这个引用关系。
  ENTRY('scope.command_assigned', '补录命令被挂到验收标准上，S4 才有证据可产出', ['commands', 'acs', 'remaining']),
  // 收回授权与扩大授权分开记：前者不退回、不作废任何产物，后者要做到退 S1 重批。
  // 合成一条，事后就看不出这份清单是被收紧过还是被放宽过。
  ENTRY('scope.command_trimmed', '用户收回了一条没人依赖的命令授权，scope 就地重新冻结', ['commands', 'by', 'remaining']),
  ENTRY('scope.command_gap_decided', '用户对「命令不在清单里」的缺口做了决定：补或不补', ['choice', 'commands', 'stage', 'auto']),
  // R11：文件侧与命令侧各记一条。合并不行——用户要能分开回答「我拒绝过哪些文件」与
  // 「我拒绝过哪些命令」，它们的代价不同：文件补录留在 S2，命令补录退回 S1 重批。
  ENTRY('scope.file_gap_decided', '用户对「文件不在冻结 scope 里」的缺口做了决定：补或不补', ['choice', 'files', 'stage', 'by']),
  // G67：未登记工具被默认拒绝，以及 Agent 就此表态。两条分开记：
  // 前者证明「有东西被拦过」，后者证明「Agent 递交过请求」，而放行仍然只能由用户做出。
  ENTRY('flow.tool_exemption_allowed', '守卫按本流程的只读豁免放行一次工具调用', ['name', 'stage']),
  ENTRY('flow.tool_allowlist_pruned', '载入时撤销旧名单中未登记的只读豁免', ['names']),
  ENTRY('flow.tool_denied', '未登记工具按默认拒绝拦下，记下工具名与阶段', ['name', 'stage', 'allowlisted']),
  ENTRY('flow.tool_allow_requested', 'Agent 请求把某个未登记工具声明为只读，等待用户确认', ['name', 'reason', 'stage', 'by']),
  ENTRY('flow.tool_denial_decided', '用户对被默认拒绝的工具做了决定：放行或维持拒绝', ['name', 'choice', 'by']),

  ENTRY('doc.submitted', 'S1 对齐确认交件', ['decisions', 'assumptions', 'recommendedPreset', 'files', 'commands', 'droppedScopeEntries', 'scopeRisks']),
  ENTRY('doc.revised', '用户打回对齐确认要求改', ['note?', 'truncated?', 'noteLength?', 'targets?']),

  ENTRY('dev.summary', 'S2 交件时采集到的代码变更摘要', ['...changes', 'snapshot', 'complete']),
  ENTRY('review.submitted', 'S3 评审报告交件', ['angles', 'blocking', 'advisories', 'round', 'added', 'persisting', 'waived', 'by?']),
  ENTRY('test.submitted', 'S4 测试报告交件', ['directions', 'failed', 'excluded', 'by?']),
  ENTRY('acceptance.decided', 'S4 验收结果落盘', ['status', 'version', 'counts', 'unpassedPoints', 'pointCounts', 'note', 'at', 'manualSignoff?', 'unsignedManual?']),

  ENTRY('grill.asked', '追问卡片发出', ['questionId', 'question', 'stage', 'round', 'multiSelect', 'source?', 'deferred?', 'topic?']),
  ENTRY('grill.answered', '用户回答了追问', ['questionId', 'stage', 'round', 'selected', 'custom', 'source?', 'skipped?', 'late?', 'deferred?', 'by?']),

  ENTRY('shell.allowed', 'shell 命令通过判定，即将执行', ['command', 'truncated', 'outcome', 'reason', 'dir', 'cwd', 'mode', 'directoryError?']),
  ENTRY('shell.denied', 'shell 命令被判定拒绝，没有执行', ['command', 'truncated', 'outcome', 'reason', 'dir', 'cwd', 'mode', 'directoryError?']),
  ENTRY('shell.result', '命令执行完毕（或跑挂、或转后台）之后的独立记录', ['command', 'truncated', 'commandSha256?', 'dir?', 'directoryError?', 'requestedDir?', 'exitCode', 'signal', 'timedOut', 'background', 'mode', 'sandboxDenied?', 'failed?', 'output?', 'assertions?', 'failedLines?']),
  ENTRY('sandbox.escalated', '工具申请提权（申请本身，不管批没批）', ['tool', 'command?', 'truncated?', 'from', 'to', 'justification']),
  ENTRY('sandbox.approved', '提权申请实际生效', ['tool', 'from', 'to', 'effective']),
  ENTRY('sandbox.denied', '提权申请没有生效', ['tool', 'from', 'to', 'effective', 'reason?']),

  ENTRY('preset.set', '用户切换流程预设', ['preset']),
  ENTRY('preset.upgraded', '流程预设被升档', ['from', 'to', 'stage']),
  ENTRY('stage.defaults.followed', '阶段条目跟回默认清单', ['stage']),
  ENTRY('tools.allowlist', '用户改了只读工具豁免清单', ['added', 'removed']),

  ENTRY('analysis.rules.changed', 'S1 需求分析条目开关（注意与 S3 的 rules.changed 分属两个阶段）', ['id', 'enabled']),
  ENTRY('analysis.rule.added', 'S1 新增自定义需求分析条目', ['name']),
  ENTRY('rules.changed', 'S3 评审规则开关（注意与 S1 的 analysis.rules.changed 分属两个阶段）', ['id', 'enabled']),
  ENTRY('rule.added', 'S3 新增自定义评审规则', ['name']),
  ENTRY('rules.saved', 'S3 评审规则整份保存', ['count', 'custom']),
  ENTRY('rules.cleared', 'S3 评审规则清空，回到默认', []),
  ENTRY('angles.changed', 'S3 评审角度开关', ['id', 'enabled']),
  ENTRY('directions.changed', 'S4 测试方向开关', ['id', 'enabled']),
  ENTRY('angle.added', '新增自定义评审角度', ['name']),
  ENTRY('direction.added', '新增自定义测试方向', ['name']),
  ENTRY('audit.degraded', '审计流水写库失败，已降级记进状态快照', ['count', 'message']),
  // 凭据侧的降级与审计流水分开记：一个说「流水断了行」，一个说「这段授权历史没存上」，
  // 混成一个名字之后，事后分不清丢的是哪一份证据。
  ENTRY('ward.degraded', '托管凭据的归档或盖章失败，已降级记进状态快照', ['count', 'message', 'action']),
])

/**
 * 写侧用的常量：`EVENT.shell_allowed` 就是 `'shell.allowed'`。
 *
 * 为什么要多这一层：`appendEvent(..., 'shell.allowed', ...)` 里的字符串没法被
 * 「拼写检查」——写成 `'shell.allowd'` 也照样落盘，直到有人去查流水才发现多了一种事件。
 * 常量名由事件名机械生成（点换下划线），拼错就是 undefined，守卫当场报错。
 */
export const EVENT = Object.freeze(Object.fromEntries(
  EVENT_TABLE.map((entry) => [entry.name.replace(/\./gu, '_'), entry.name]),
))

const BY_NAME = new Map(EVENT_TABLE.map((entry) => [entry.name, entry]))

/** 查一条登记；没登记返回 null。 */
export function eventEntry(name) {
  return BY_NAME.get(String(name)) ?? null
}

/** 全部登记名，按表的顺序。 */
export function eventNames() {
  return EVENT_TABLE.map((entry) => entry.name)
}

/**
 * 写侧守卫：名字必须在表里。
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
  return entry
}

/**
 * 给每条流水记录补上登记状态。唯一的读取侧入口，调用方把记录序列化成行喂进来
 * （lib/store.js 从库里读审计，一行一条）。
 *
 * 读取侧原来直接把 `type` 当字符串用，于是表里没有的名字会被当成正常事件静默念出来。
 * 这里把两态分出来：
 *   - active：现在的代码还会写，正常；
 *   - unknown：表里没有，说明写侧绕过了守卫或数据来自别的版本，必须显式报出来。
 */
export function summarizeEventLines(lines) {
  const summary = { events: [], unknown: [], malformed: 0 }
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
    summary.events.push({
      ...record,
      status: entry ? 'active' : 'unknown',
      label: entry ? entry.when : '未登记的事件名（写侧没在登记表里声明）',
    })
  }
  summary.unknown = Array.from(unknown)
  return summary
}
