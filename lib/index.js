/**
 * dsh-flowgate · host
 *
 * 四阶段流程约束开发工作台。宿主端负责：
 *   - 四阶段状态机（S1 需求分析 → S2 开发 → S3 评审 → S4 测试）
 *   - scope.json 的冻结与守卫、只读子代理的最终工具守卫
 *   - 门禁等待（工具挂起，等用户在工作台点按钮）
 *   - SQLite 事件日志与流程快照
 *   - 给客户端用的 /api/flowgate 路由
 *
 * 设计原则见 README：门禁软跳过、硬顺序；评审工具层只读；scope 先冻结；
 * 所有确认都是按钮。
 */

import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync, renameSync, readdirSync, unlinkSync, lstatSync, statSync, realpathSync, openSync, closeSync } from 'node:fs'
import { basename, join, resolve, relative, isAbsolute, sep, dirname } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { RESTATEMENT_SECTION_LABEL, deriveTitle, minimalDocHtml, missingRestatementSections, normalizeRestatementParts, prepareRequirement, restatementTextOf, sanitizeTitle } from './requirements.js'
// 长度上限与字素切分：上限只有一份（lib/limits.js），截断只按「看得见的字」算（lib/text.js）。
import { CITATION_ENTRY_LIMIT, FINDINGS_LIMIT, FINDING_SUMMARY_LIMIT, GIT_COLLECT_TIMEOUT_MS, MEASUREMENT_LIMIT, POINT_LIMIT, REPORT_ENTRY_LIMIT, REVIEW_ROUND_CAP, REVISION_NOTE_LIMIT, clampText } from './limits.js'
import { graphemeLength } from './text.js'
import { captureSnapshot, sameSnapshot, findingCounts } from './provenance.js'
import { S1_INTAKE, S1_INTAKE_KEYS, alignmentOf, assertEvidenceShape, commandUsableIssue, evidenceSignalOf, normalizeCriteria, acceptanceLedger, annotateEvidenceRejections, evidenceStateOf, grillReadiness, intakeCoverage, noAcceptanceDeclarationOf, noAcceptanceReasonOf, remediationList, scopeOwnership, scopeReadiness, stageSummary, testStall } from './acceptance.js'
// 命令的词法层单独一个模块：切段、段内逃逸、清单条目解析、命令比对都在那里，
// 执行侧与清单录入侧必须用同一套词法，否则「写得进去但永远跑不了」会反复出现（G34）。
import { SCOPE_DIR_SUFFIX, SHELL_MULTILINE, broadCommandIssue, chainCoveredBy, commandCoveredBy, normalizeCommand, normalizeScopeDir, readonlyCommandOk, splitCommandChain, segmentEscape } from './shellchain.js'
import { DATA_DIR, SCOPE_COMMAND_LIMIT, SCOPE_COMMAND_MAX, SCOPE_CONTRACT_LIMIT, SCOPE_CONTRACT_MAX, SCOPE_FILE_MAX, assessCommandSupplement, commandDirKey, commandSupplementContext, compareKey, describeScopeCommand, directoriesOverlap, executionDirectory, frozenTermsOf, isInsideDataDir, isOutsideFlowRoot, isToolExemptionEligible, normalizePendingScope, normalizeScopeEntry, emptyScopeCycle, overlapRelationOf, parseScopeCommand, pendingScopeFromFrozen, queuedCommandKey, queuedFileKey, scopeCommandCoveredInDirectory, scopeCommandEntry, scopeViewOf, uncoveredScopeCommands, uncoveredScopeFiles, validatedPendingScope } from './scope.js'
import { hostState, clientState, describeRuntime, runtimeFields, moduleRevisions, expectedClientRevisionOf, packageVersion, pickRuntime, STATUS_RUNTIME_KEYS } from './runtime.js'
import { registerModuleRevision } from './revisions.js'
import { EVENT, summarizeEventLines } from './events.js'
import { EVENT_LIMIT, TMP_DIR, appendEvent, appendWorkspaceEvent, dataRoot, deleteCleanupSnapshots, ensureDir, fileSignature, listCleanupSnapshots, readEvents, readLiveStoredFlows, sweepDrafts, tmpDirOf, writeJsonAtomic } from './store.js'
import { FLOW_SNAPSHOT_VERSION, admitSnapshot, classifySnapshotVersion, readSnapshot, readSnapshots } from './snapshot.js'
// 状态变化的唯一出口：事件流水与快照落盘都在 lib/write.js，调用方只描述「发生了什么」。
import { applyBestEffort, commitFlowChange, commitStrict } from './write.js'
import { BUILTIN_ANALYSIS_RULES, BUILTIN_ANGLES, BUILTIN_DIRECTIONS, BUILTIN_RULES, DEFAULT_RULE_IDS, GATE_WAIT_DEFAULT_MINUTES, GATE_WAIT_MAX_MINUTES, GATE_WAIT_MIN_MINUTES, PRESETS, RULE_SOURCE_LABEL, STAGES, STAGE_KEYS, STAGE_LABEL, STAGE_OUTPUT, TERMINAL_LABEL, isClosed } from './stages.js'
import { activityOf, progressOf } from './progress.js'
import { SHELL_TOOLS, REVIEW_READ_MISS_LIMIT, auditAskResult, auditAskStart, auditEscalation, auditEscalationOutcome, auditReviewReadResult, auditShell, auditShellResult, escalationTarget, isToolAllowlisted, isUnregisteredTool, normalizeTarget, normalizeToolAllowlist, readonlyDenial, recordReadAttempts, recordShellReads, sandboxModeOf, scopeCommandMatches, scopeDenial, shellDenial, shellDirectory, shellWorkdir, supplementedCommandList, unregisteredToolDenial } from './guard.js'
import { GateHub } from './gate-hub.js'
import { WORKSPACE_CONFIG_VERSION, builtinStageItems, captureRuleConfig, gateWaitTimeoutMs, loadWorkspaceConfig, normalizeGateWaitMinutes, normalizeRuleEntry, normalizeWorkspaceStage, saveWorkspaceConfig, stageConfig, stageDefaultIds, workspaceConfigFile, workspaceConfigLabel, workspaceStage } from './workspace.js'
import { reviewAdvisoriesOf, reviewAdvisoryLines, reviewOverridesOf } from './advisories.js'
import { findingId, ledgerSummary, observeStall, reconcileLedger, STALL_LIMIT, visibleEntries, waiveFindings } from './ledger.js'
// 退回单：trigger / reason / note / evidence 四维分开记，不再靠「阶段差」反推是谁发起的（G28）。
import { emptyRollbacks, noteRollback as noteRollbackOrder, repairRollbacks, rollbacksView, summaryLine as rollbackSummaryText } from './rollback.js'
// 交件被拦账：与退回账分开记（被拦不换阶段），落库后可按目录跨流程复盘（lib/blocks.js）。
import { blocksSummaryLine, blocksView, emptyBlocks, noteBlock } from './blocks.js'
import { closureSentence, reviewOverrideSentence, POINT_AUDIT_FIELDS, pointAuditSentence, reviewStallKeys, testStallNote, reviewStallNote } from './notes.js'
import { CANDIDATE_MESSAGE_LIMIT, commandCandidates, sourceVerdicts } from './candidates.js'
import { projectProfile, projectSummary } from './profile.js'
// 流程模型：一条流程是什么、坏了怎么修、门禁能不能过，判定只有这一份（lib/flow.js）。
import { FINDING_IDENTIFIER, acceptanceOf, activeAngles, activeDirections, activeRules, angleCatalog, artifactDefects, autoBlockedOf, closureDecisionOf, createFlow, currentSnapshot, directionCatalog, emptyStage, evidenceCitations, findingSource, gateBlockers, gateRequestOf, gateValidation, grillReaskHint, grillWordingOf, nextGrillWording, nextScopeEpoch, pendingFileBlocker, repairFlow, reaskMarkerOf, resolveAngles, resolveDirections, resolveRules, reviewAngleIssue, ruleCatalog, ruleSourceOf, runtimeOf, sameCode, signGapTicket, skippedCount, stageRoundOf, isCurrentStageRound, isLive, testReportId, terminalEvidenceOf } from './flow.js'
// 门禁决策与唤醒协议：用户点了按钮之后流程变成什么样、Agent 醒来看到什么，只有这一份（lib/decisions.js）。
import { RESIGNALS, adoptWorkspaceConfig, appendFindingLedger, applyFindingGate, assertExclusions, awaitGate, cancelFlow, declineScopeCommands, declineScopeFiles, supplementScopeEntries, countExcluded, gateArtifactReady, gateNoArtifactNote, gateStaleNote, gateAutoBlockedPayload, gateWaitPayload, normalizeWake, gateReceiptOf, requireRunning, FLOW_PAUSED_MESSAGE, reviewFindingsOutsideScope, revisionActionText, revisionResult, rollbackSummaryLine, scopeRiskMessage, requestToolAllowlist, sameSubmission, stageArtifactLine, submitGate, submissionPayload, gateSubmissionOf, supplementScopeCommands, assignSupplementCommands, remainingSupplementCommands, trimScopeCommands } from './decisions.js'
import { ACCEPTANCE_SCHEMA, QUOTE_RULE, acceptanceRejections, assertAcceptanceLimits, assertFindingLimits, normalizeAcceptance, normalizeSubmittedAngles, normalizeSubmittedDirections, reportAcceptance } from './findings.js'
import { abortChildRun, bindSubmittedTestPoints, collectChildReports, reviewTargetPlan, runAngle, runDirection, subagentCapability, unreadAngleGaps } from './subagents.js'
import { getService, setService } from './service.js'
// 会话上下文：这次调用属于哪个会话、工作目录是哪个，只有这一份（lib/session.js）。
import { cwdOfSession, flowRootOf, rootMismatchMessage, sameDirectory, sessionHeaderOf, sessionIdOf, sessionOf } from './session.js'
// HTTP 入口与按钮动作：只负责解析请求 → 调决策 → 包视图（lib/routes.js）。
import { reportEntriesOf, reportRevisionOf, rollbackRevisionOf, routes, workbenchDevChangesOf, workbenchEvidenceOf, workbenchReviewDefectsOf, workbenchScopeOf, workspaceActionsOf } from './routes.js'

export const FLOWGATE_MODULE_REVISION = 'fdb83365839c4e02e33a2e99bf1283571ae146eb2af96820d0763e7bef9271b2'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

const PLUGIN = 'dsh-flowgate'

/**
 * 交件工具（doc / gate / review / test）的 decision 取值。
 *
 * 交件与等签收拆开之后，交件这一步根本不等：产物落盘、门禁打开、立刻返回。
 * 于是「这次交成没有」不再需要靠返回值去猜——它只有 submitted 和 stale 两种。
 * needs-revision 是第三种：产物交上去了，但它自己没站住，门禁没开（N10）。
 */
const SUBMIT_DECISION_DESC =
  'submitted：本阶段产物已经提交并保存，门禁已经打开，工具立即返回、不在这里等。' +
  '接下来调用 flowgate_wait 等签收；不要重复提交这份产物，也不要先做下一阶段的工作。' +
  'approve / pass（自动通过模式）：这一关没有阻塞项，交件当场就放行了，autoPassed=true、next 是新的阶段。' +
  '这时不要再调用 flowgate_wait——没有人在点按钮，直接开始当前阶段的工作。' +
  'halt：自动通过模式下这一关有阻塞项，没有自动通过、也没有进入等待，阻塞项见 blockers。' +
  '把每一条解决掉再重新交件；用户在工作台上照样能点按钮。' +
  'needs-revision：产物已经保存，但里面有些东西自己没站住（例如某个评审角度的发现全部未核实、' +
  '有 CRITICAL/MAJOR 发现因缺证据字段被丢弃、角度还有目标文件没读完），门禁没有打开。' +
  '逐条原因见 revisions。按原因补齐后重新提交本阶段产物；这时调用 flowgate_wait 只会等一个不会来的签名。' +
  'stale：本阶段没有可交的产物，或者阶段已经变了——先读 flowgate_status，按提示做。'

/**
 * 交件返回 revisions 的说明：needs-revision 时逐条给出「这份产物为什么自己站不住」。
 * 只收提交方当场能修的东西——外部条件（评审后代码变了、验收缺口要用户拍板）不在这里。
 */
const REVISIONS_DESC =
  'needs-revision 时逐条给出「这份产物自己为什么站不住」；每一条都是提交方当场能修的东西，' +
  '修好后重新提交本阶段产物，不要调用 flowgate_wait。'

/**
 * flowgate_wait 的 decision 取值。
 *
 * 只有这里会挂起，也就只有这里会被中断。中断一律返回 halt 并附 submitted 回执：
 * 产物在等待之前就已经保存，Agent 没有「这次没交成」的解释空间。
 */
const WAIT_DECISION_DESC =
  'halt：这次等待被中断（等满上限 / 被新的等待取代 / 调用被取消），或者自动模式下这一关有阻塞项、当场返回而没有进入等待（waitReason=auto-blocked，阻塞项见 blockers），工具已经返回；' +
  '本阶段产物在等待之前就已经保存，不要重新提交，停下来等用户在工作台点按钮。' +
  'approve / revise / pass / skip / back / reject / accept-advisories / accept-risk / cancelled / reopened：已记录的门禁决定，按 next 继续。' +
  'needs-revision：产物交了，但它自己没站住（原因见 revisions），门禁没有打开，所以这里不挂起。' +
  '按 revisions 补齐后重新交件，再回来等签收。' +
  'stale：该编号没有可读取的决定，也不是当前可签收的门禁，或本阶段尚未交件。'

/**
 * *_run 的 decision 取值。
 *
 * 这两个入口把「跑子代理、落盘、等签收」放在同一次调用里，所以它们没有 submitted：
 * 落盘之后就地挂起，返回的是等待的结果；被中断时是 halt 并附 submitted 回执。
 */
const RUN_DECISION_DESC =
  'halt：这次等待被中断（等满上限 / 被新的等待取代 / 调用被取消），工具已经返回；' +
  '本阶段产物在等待之前就已经保存，不要重新提交，停下来等用户在工作台点按钮。' +
  'pass / reject / skip / cancelled / reopened / stale：用户已经点了按钮或门禁已收尾，按 next 继续。' +
  'needs-revision：子代理产出的报告自己没站住（原因见 revisions），门禁没有打开，所以这里不挂起——' +
  '按 revisions 补齐后再跑一次。'

/** 中断返回的「产物已落盘」回执形状，四个工具共用。 */
const POINT_AUDIT_SCHEMA = {
  type: 'object',
  description: '测试要点的计划、提交、入账、未入账、缺交与计划外数量。',
  properties: Object.fromEntries(POINT_AUDIT_FIELDS.map((key) => [key, { type: 'integer', minimum: 0 }])),
  required: POINT_AUDIT_FIELDS,
  additionalProperties: false,
}

const ALIGNMENT_SCHEMA = {
  description: 'S1 对齐确认记录。尚未交件时为空。',
  properties: {
    assumptions: { type: 'array', items: { type: 'string' } },
    intake: {
      type: 'object',
      properties: {
        asked: { type: 'array', items: { type: 'string', enum: S1_INTAKE_KEYS } },
        missing: { type: 'array', items: { type: 'string', enum: S1_INTAKE_KEYS } },
      },
      required: ['asked', 'missing'], additionalProperties: false,
    },
    decisionCount: { type: 'integer' },
    approval: {
      description: '该文档的实际批准记录。尚未批准时为空。',
      properties: { by: { type: 'string', enum: ['auto', 'user'] }, at: { type: 'string' } },
      required: ['by', 'at'], additionalProperties: false,
    },
  },
  required: ['assumptions', 'intake', 'decisionCount', 'approval'], additionalProperties: false,
}

const SUBMITTED_SCHEMA = {
  type: 'object',
  description: '本阶段产物已经保存的凭据：已经交过了，不要再交一次。',
  properties: {
    kind: { type: 'string' },
    label: { type: 'string', description: '产物名称，如「评审报告」。' },
    id: { type: 'string', description: '产物 id（报告 id 或快照 id）；对齐确认用提交时间。' },
    detail: { type: 'string' },
  },
  required: ['kind', 'label', 'id', 'detail'],
  additionalProperties: false,
}

/**
 * 门禁自动拦截回执的形状，五个工具共用（doc / gate / review / test / wait）。
 *
 * 这五个字段是同一个语义的一套：没有 blockers 就没有「下一步」，而 nextSteps 之所以单独
 * 存在，是因为 Agent 拿到一串阻塞项之后不会自己拆散文去推断该做什么（FG-17）。
 *
 * 为什么要抽成一份而不是各写各的：同一份说明书抄五个地方，漏一处不会报错，只会让宿主的
 * additionalProperties:false 把整份回执拒掉——运行时明明返回了 nextSteps，Agent 却只看到
 * invalid output，而副作用（产物已落盘、门禁已登记）早就发生了。抄一份，就不存在「五处漂移」。
 */
const GATE_HALT_SCHEMA = {
  blockers: {
    type: 'array',
    items: { type: 'string' },
    description: 'waitReason=auto-blocked 时逐条给出「这一关为什么没有自动通过」。',
  },
  nextSteps: {
    type: 'array',
    items: { type: 'string' },
    description: '与 blockers 同序同长：每一条阻塞项对应的下一步动作（含可以照抄的调用）。',
  },
  waitReason: {
    type: 'string',
    description: 'halt 的原因：timeout（等满上限）/ superseded（被新的等待取代）/ aborted（调用被取消）'
      + '/ auto-blocked（自动模式下这一关有阻塞项，当场返回、没有进入等待）。只有等待中断或自动拦截时才有值。',
  },
  willWake: {
    type: 'boolean',
    description: '现在是否还有等待器：false 表示用户点按钮只会记录决定，不会唤醒你。',
  },
  gateId: {
    type: 'string',
    description: '这次等待的门禁 id（落盘的请求记录里读回，重启后仍然有效）。',
  },
}

/**
 * 只读 / 无磁盘副作用的工具：显式登记，登记过才跳过 scope 判定。
 *
 * 这里原来是「写工具黑名单」，黑名单的问题是宿主新增一个写工具就静默放行——
 * 漏登记等于开后门。翻成白名单后，漏登记的后果是「被拒绝」，逼着维护者补登记。
 */
// 修改意见的长度上限：客户端与宿主共用同一口径，超出的部分在事件里留 truncated 痕迹。
/**
 * 同一批 scope 缺口连续被退回多少次，就把流程停在 S1、把决定权交回给人。
 *
 * 缺口在 S1 就该补齐，不该端给用户去接受；但 Agent 可能陷在「改一点、还差一点」的循环里。
 * 到上限**不判死**：这个信号会误杀（换了一批 AC、缺口类型没变），也会漏杀（每轮只修一条），
 * 而结束一条做了一半的流程代价太大。停在原地让人在「继续改 / 清零重来 / 放弃」里选更划算。
 */
const SCOPE_RISK_STRIKE_LIMIT = 3
const nowIso = () => new Date().toISOString()
const clone = (value) => JSON.parse(JSON.stringify(value))


/**
 * fast 档位下单个角度最多保留的发现条数。
 *
 * 小功能快速开发这一档的意义是「别把一次小改动拖成一场评审马拉松」：
 * 一个角度列 20 条建议，用户点「退回」时无法逐条取舍，只能整轮重来。
 * 上限按严重度取最重要的几条，被截掉的条数单独留痕，不静默丢掉。
 */
const FAST_FINDING_CAP = 3

/** 同一处发现在账本里连续出现这么多轮，就不再靠改代码解决，改道 S1 重定范围。 */
/** 单次 diff 采集最多保留的 patch 行数：摘要要能表达「哪几行」，但不能撑爆快照。 */
const DIFF_PATCH_LINE_LIMIT = 1600
/** 未跟踪文件按整文件新增处理时，最多预览的行数。 */
const UNTRACKED_PREVIEW_LINE_LIMIT = 300






/**
 * 读库失败的登记项：界面横幅、flowgate_status 与开发日志念的是同一句。
 *
 * 三个要素缺一不可：哪个目录（否则不知道该去修什么）、盘上的数据还在（否则会以为流程
 * 没了、重来一遍）、修好自动重试（否则会以为必须重启 DSH）。
 */
function storageReadProblem(cwd, error) {
  return {
    file: 'flowgate.sqlite',
    reason: 'read-error',
    message: '无法读取流程存储（' + cwd + '）：' + String(error?.message ?? error).slice(0, 180)
      + '。盘上的流程没有丢；修好这个目录（写权限、磁盘空间、或 DSH_FLOWGATE_HOME 指到了文件上）之后会自动重试，不必重启。',
  }
}

class WorkbenchService {
  constructor(ctx) {
    this.ctx = ctx
    this.flows = new Map()
    this.cleanupPreviews = new Map()
    this.gates = new GateHub()
    this.loaded = new Set()
    /** 界面启动的唤醒结果：只放内存，不写进快照（重启后不该还提示上次的失败）。 */
    this.nudges = new Map()
    /** 子代理会话 → 拥有它的流程会话。评审/测试子代理在这里登记为只读。 */
    this.childOwner = new Map()
    this.childRuns = new Map()
    this.readonlyGuardReady = false
    /** 会话 → 最近一次工具动作：只放内存，给工作台显示「正在做什么」。 */
    this.activity = new Map()
    /** 会话 → 页面版本上报：两种形态——可信上报（clientRevision/pageId/viewport）与「参与了但读不懂」（reported 或 rejected）。只放内存，不跨宿主重启复用。 */
    this.runtimeClients = new Map()
    /**
     * 门禁等待上限的毫秒级注入点：只有测试会写它（真实配置是分钟粒度，
     * 让测试等一分钟才能验证「超时」等于不验证）。生产路径永远是 null，走工作区配置。
     */
    this.gateWaitOverrideMs = null
    /** cwd → 工作区配置（null 表示这份工作区没有 config.json）。 */
    this.workspaces = new Map()
    this.workspaceSignatures = new Map()
    /**
     * cwd → 冷恢复时被跳过的快照（超大 / 坏 JSON）。
     *
     * 这些流程不在 this.flows 里，所以没有任何流程视图能承载这条告警；
     * 必须单独存一份，由工作台横幅与 flowgate_status 直接念出来。
     */
    this.loadProblems = new Map()
    /** cwd → 最近一次草稿箱清理结果（只在真的删了文件时才有记录）。 */
    this.draftSweeps = new Map()
    /**
     * 视图修订号：每次生成视图领一个，客户端拿它判新旧。
     *
     * 判新旧只能用这个号，不能用「回包到达顺序」——两个操作并发时，网络完全可以让
     * 后处理的先回包。号由服务端在生成视图时分配，因为只有服务端知道谁先被处理。
     */
    this.viewRevisionCounter = 0
    /**
     * 本次服务实例的身份。
     *
     * 修订号从 0 重新数，宿主重启或插件重载之后新号会小于客户端记着的旧号。
     * 客户端靠这个身份认出「换了一个实例」，把比较基准清零，否则会永远拒收。
     */
    this.instanceId = randomUUID()
    /**
     * 结项凭据的签名密钥。
     *
     * 只在进程内存在：它证明的是「这张凭据由本实例的服务端渲染出来」，
     * 重启后旧凭据一起失效——用户刷新工作台就会拿到新的，没人需要持久化它。
     */
    this.gapTicketKey = randomBytes(32).toString('hex')
  }

  /** 登记冷恢复时跳过的快照；同一文件只记一条。 */
  scanSnapshots(cwd, { throwOnError = false } = {}) {
    const problems = []
    let snapshots = []
    try {
      snapshots = readSnapshots(cwd, problems)
    } catch (error) {
      problems.push(storageReadProblem(cwd, error))
      if (throwOnError) {
        this.recordLoadProblems(cwd, problems)
        throw error
      }
    }
    this.recordLoadProblems(cwd, problems)
    return snapshots
  }

  recordLoadProblems(cwd, problems) {
    if (!Array.isArray(problems)) return
    const key = resolve(cwd)
    if (!problems.length) { this.loadProblems.delete(key); return }


    this.loadProblems.set(key, problems.slice(0, 50))
  }

  /** 当前目录下没载入的快照清单；空数组表示全都读进来了。 */
  loadProblemsFor(cwd) {
    if (typeof cwd !== 'string' || !cwd) return []
    this.scanSnapshots(cwd)
    return this.loadProblems.get(resolve(cwd)) ?? []
  }

  /**
   * 清理草稿箱并留下记录。
   *
   * 草稿目录里只有两种东西：正在写的（毫秒级就消失）和崩溃留下的。不清的后果是
   * 目录里越积越多的 .draft 文件，谁也不知道能不能删；静默清掉的后果是「曾经崩过」
   * 这件事没人知道。所以既清也念。
   */
  sweepDraftsFor(cwd) {
    if (typeof cwd !== 'string' || !cwd) return null
    const removed = []
    for (const dir of [join(dataRoot(cwd), TMP_DIR)]) {
      try {
        removed.push(...sweepDrafts(dir))
      } catch {
        // 目录不可读不影响流程加载。
      }
    }
    if (!removed.length) return null
    const record = { at: nowIso(), count: removed.length, files: removed.slice(0, 10) }
    this.draftSweeps.set(resolve(cwd), record)
    return record
  }

  /** 当前目录最近一次草稿清理结果；null 表示这次没有崩溃残留。 */
  draftSweepFor(cwd) {
    return typeof cwd === 'string' && cwd ? this.draftSweeps.get(resolve(cwd)) ?? null : null
  }

  /**
   * 门禁等待上限：唯一解析点。配置改了立刻对下一次等待生效；
   * 注入值只给测试用（真实上限是分钟粒度，测超时不能真等十分钟）。
   */
  gateWaitMs(flow) {
    if (Number.isFinite(this.gateWaitOverrideMs) && this.gateWaitOverrideMs > 0) return this.gateWaitOverrideMs
    return gateWaitTimeoutMs(this.workspaceOf(flow?.cwd))
  }

  /** 登记一个只读子代理会话；能跑哪些命令由所属流程的 scope 清单实时决定。 */
  registerChild(parentSessionId, childSessionId, policy) {
    this.childOwner.set(childSessionId, {
      parent: parentSessionId,
      flowId: policy?.flowId,
      directionId: policy?.directionId,
      readAttempts: policy?.readAttempts,
      signal: policy?.signal,
    })
  }

  executionDenial(exec, final = false) {
    const sessionId = sessionIdOf(exec)
    if (!sessionId) return null
    if (this.childPolicyOf(sessionId)) return this.childDenial(exec, final)
    const header = exec.agent.session.header
    const flow = flowForExec(this, exec)
    // 归属查不到时要分清两种人：普通会话（G07，另开一个是正常用法）与
    // 自称子代理却凑不出父链的会话（R8，放行等于发一张空白授权）。
    if (!flow) return attributionProblemOf(header)
    const cwd = typeof header.cwd === 'string' && isAbsolute(header.cwd) ? header.cwd : flow.cwd
    const denial = scopeDenial(flow, exec.name, exec.arguments, cwd, sandboxModeOf(exec))
    // 放行回执是「主 Agent 真的读过这个文件」唯一的事实来源：报告是它自己写的，
    // 而这里记下的是守卫看过的那次调用。被拒的调用不算读，所以只记 denial 为空的。
    if (!denial && flow.stage === 'S3') this.noteReviewReads(flow, exec)
    // 未登记工具的拒绝要记账（G67）：它的出口只掌握在用户手里，用户看不见这件事，
    // Agent 就只能一条条试。越界不记——那条有 scope 与补录通道，Agent 自己爬得起来。
    if (denial && isUnregisteredTool(exec.name)) this.noteToolDenial(flow, exec.name)
    if (!denial && isLive(flow) && isToolAllowlisted(flow, exec.name)) {
      appendEvent(flow.cwd, flow, EVENT.flow_tool_exemption_allowed, { name: exec.name, stage: flow.stage })
    }
    return denial
  }

  /**
   * 记下一次「未登记工具被默认拒绝」（G67）。
   *
   * 与评审读取痕迹同理，只改内存不写盘：守卫在每次工具调用上都会跑。区别是它必须
   * 尽快出现在界面上——用户要看到「有东西被拦下」才能决定放不放行，所以第一次
   * 拒绝时顺手补一条审计事件，之后的重复拒绝只加计数，避免一次循环刷满流水。
   */
  noteToolDenial(flow, name) {
    const list = Array.isArray(flow.toolDenials) ? flow.toolDenials : []
    const now = nowIso()
    const entry = list.find((item) => item.name === name)
    if (entry) {
      // 重复拒绝只改内存：一次卡壳会连着重试十几次，每次都落盘会把流水淹掉。
      // 计数照样进状态，下一次任何写盘都会把它一起带出去。
      entry.count = (Number(entry.count) || 0) + 1
      entry.lastAt = now
      entry.stage = flow.stage
      flow.toolDenials = list
      return
    }
    // 只记第一次：流水要能回答「这个工具什么时候第一次被拦下」，重复次数看状态里的 count。
    applyBestEffort(flow, (next, emit) => {
      const entries = Array.isArray(next.toolDenials) ? next.toolDenials : []
      entries.push({ name, stage: next.stage, firstAt: now, lastAt: now, count: 1 })
      next.toolDenials = entries
      emit({
        event: EVENT.flow_tool_denied,
        detail: { name, stage: next.stage, allowlisted: isToolAllowlisted(next, name) },
      })
    }, '工具拒绝计数只是观测，重复拒绝会补上')
  }

  /**
   * 把这次放行的读取记进本轮评审的痕迹里（G63）。
   *
   * 只改内存不写盘：守卫在每次工具调用上都会跑，这里若提交事务，一次评审要写几十次盘。
   * S3 交件本身一定会落盘，痕迹随那一笔一起出去——重启后丢掉的痕迹只会让 Agent
   * 重读一遍文件，不会让谁少做一次核对。
   */
  noteReviewReads(flow, exec) {
    const reads = new Set(Array.isArray(flow.reviewReads) ? flow.reviewReads : [])
    const before = reads.size
    const misses = Array.isArray(flow.reviewReadMisses) ? flow.reviewReadMisses.slice() : []
    const missedBefore = misses.length
    recordReadAttempts(reads, flow, exec.name, exec.arguments, misses)
    if (SHELL_TOOLS.has(exec.name)) {
      const command = typeof exec.arguments?.command === 'string' ? exec.arguments.command : ''
      if (command) recordShellReads(reads, flow, command)
    }
    if (reads.size !== before) flow.reviewReads = [...reads]
    // 没算的读取也要留痕：交件被拦时，工作台要能说清「只看了属性」「读的是别处的同名文件」（G68）。
    if (misses.length !== missedBefore) flow.reviewReadMisses = misses.slice(-REVIEW_READ_MISS_LIMIT)
  }

  /** 放弃/回退后仍保护未释放的子会话。 */
  childDenial(exec, final = false) {
    const policy = this.childPolicyOf(sessionIdOf(exec))
    if (!policy) return null
    const flow = this.get(policy.parent)
    // 每次调用都重新读流程：流程结束、被放弃、换了流程之后，旧子代理立即失去清单权限。
    const live = flow && !policy.signal?.aborted && !flow.finished && flow.id === policy.flowId
    // 子代理通道与主 Agent 同一套 cwd 规则：闭包把这次调用的执行目录带进去，
    // 否则子代理换个目录跑同名命令，清单授权照样命中——那正是这次要堵的后门。
    const headerCwd = exec?.agent?.session?.header?.cwd
    const childCwd = typeof headerCwd === 'string' && isAbsolute(headerCwd) ? headerCwd : flow?.cwd
    // 闭包多接一个 workdir：子代理也可能用 `ops_bash({ command, workdir })` 换目录，
    // 只按 header.cwd 判定等于给子代理留了同一条旁路。
    const scopeShell = live && (flow.stage === 'S2' || flow.stage === 'S4')
      ? (segments, workdir) => scopeCommandMatches(flow, segments, shellDirectory(flow.cwd, childCwd, workdir))
      : null
    const denial = readonlyDenial(exec.name, exec.arguments, scopeShell)
    // 前置拒绝会结束调用。其余 shell 调用由最终守卫记录一次。
    if (live && SHELL_TOOLS.has(exec.name) && (denial || final)) {
      const args = exec.arguments
      const command = typeof args?.command === 'string' ? args.command : ''
      const directory = shellDirectory(flow.cwd, childCwd, shellWorkdir(args))
      auditShell(flow, command, denial ? 'denied' : 'allowed', denial ?? '子代理最终守卫', directory, sandboxModeOf(exec))
    }
    if (!denial && policy.readAttempts && flow) {
      recordReadAttempts(policy.readAttempts, flow, exec.name, exec.arguments)
    }
    return denial
  }

  unregisterChild(childSessionId) {
    this.childOwner.delete(childSessionId)
  }

  /** 子代理会话的归属与权限；不是子会话时返回 null。 */
  childPolicyOf(sessionId) {
    return this.childOwner.get(sessionId) ?? null
  }

  /** 记下这个会话最近一次工具动作；阶段一起存，好让界面只显示当前阶段的动作。 */
  noteActivity(sessionId, exec, stage) {
    this.activity.set(sessionId, { ...activityOf(exec), stage })
  }

  /** Agent 空闲或流程结束时清掉：留着「正在执行命令」会让人以为还在跑。 */
  clearActivity(sessionId) {
    this.activity.delete(sessionId)
  }

  /** 会话 → 它所属的流程会话（子代理会话归到父流程）。 */
  ownerOf(sessionId) {
    return this.childOwner.get(sessionId)?.parent ?? sessionId
  }

  /** 按宿主会话身份找流程；目录只定位冷恢复快照，不能证明归属。 */
  flowForSession(header) {
    const visited = new Set()
    const snapshots = new Map()
    while (typeof header?.id === 'string' && header.id && !visited.has(header.id)) {
      visited.add(header.id)
      const ownerId = this.ownerOf(header.id)
      let flow = this.get(ownerId)
      if (!flow && typeof header.cwd === 'string' && isAbsolute(header.cwd)) {
        try {
          // hydrate 已经试过读这个目录：它自己登记了问题、退了冷却，这里没必要再读一遍。
          // 读不了就判不了归属，按约定放行（启动入口仍显式报错并禁止抢占）。
          if (!this.hydrate(header.cwd)) return null
          flow = this.get(ownerId)
          if (!flow) {
            // hydrate 只恢复活动流程；归属查询还要识别最近已结束的身份边界。
            // 只缓存本次追溯读到的快照，不建立会话索引或改变恢复语义。
            if (!snapshots.has(header.cwd)) {
              const problems = []
              snapshots.set(header.cwd, readSnapshots(header.cwd, problems))
              this.recordLoadProblems(header.cwd, problems)
            }
            // 归属检查先归一再判断：raw.finished 可能是脏值，直接读原值会把
            // 「修得好好的流程」误判成「身份未结束」。
            if (snapshots.get(header.cwd).some((raw) => {
              if (raw?.sessionId !== ownerId) return false
              const repaired = repairFlow(raw)
              return repaired != null && isClosed(repaired)
            })) return null
          }
        } catch {
          // 快照不可读时无法确认归属，按约定放行；启动入口仍显式报错并禁止抢占。
          return null
        }
      }
      // 最近的流程已经结束时，不再套用更远祖先的流程。
      if (flow) return isLive(flow) ? flow : null
      if (!Number.isSafeInteger(header.delegationDepth) || header.delegationDepth <= 0
        || header.origin !== 'subagent' || typeof header.parentSession !== 'string' || !header.parentSession
        || visited.has(header.parentSession)) return null
      const parentId = header.parentSession
      // 直接父会话的 ID 已足够证明归属，即使父会话尚未加载。
      flow = this.get(this.ownerOf(parentId))
      if (flow) return isLive(flow) ? flow : null
      header = sessionHeaderOf(this, parentId)
    }
    return null
  }

  /**
   * 按目录列出进行中的流程：同一片目录（同目录，或一者在另一者的子树里）。
   *
   * 这个名单有且只有两个用途：界面显示「这片目录里还有谁在跑」，以及启动前那一道闸
   * （同一片目录同一时刻只允许一条流程，G69）。它**不是**授权来源：一个会话能改哪些文件，
   * 只由它自己的流程清单决定，别人的流程管不着你（G07）。
   *
   * 所以这里返回数组而不是「挑一条」，每条带 relation（站在调用方这一侧看：同目录 / 上级 /
   * 子目录）。调用方一旦拿它渲染「你现在处于 S2」，或者拿它当当前流程，就越界了——
   * 那会用目录反推身份，正是 G07/G09 的成因。
   */
  flowsUnder(cwd) {
    if (typeof cwd !== 'string' || !cwd) return []
    const out = []
    for (const flow of this.flows.values()) {
      if (flow.finished || flow.cancelled) continue
      if (!directoriesOverlap(flow.cwd, cwd)) continue
      out.push({ flow, relation: overlapRelationOf(flow.cwd, cwd) })
    }
    // 排序：同目录最该被看见，其次是上级（在父项目里启动、子项目里正跑着一条，最常见），最后是子目录。
    const rank = { same: 0, ancestor: 1, descendant: 2 }
    out.sort((left, right) => (rank[left.relation] ?? 3) - (rank[right.relation] ?? 3))
    return out
  }

  /**
   * 「这片目录上还有谁在跑」：内存里的，加上库里还没读进来的。
   *
   * 只翻内存会漏——内存只装当前这一个目录（hydrate 按 cwd 惰性读），宿主重启后父目录
   * 的流程在子目录里看不见，反过来也一样（W2b-3）。所以这里再按 live 列查一次库。
   *
   * 查到的流程**不塞进 this.flows**：它没经过 repairFlow，塞进去等于让一条没修过的流程
   * 冒充「已载入」；而 loaded 是按目录记的，放错目录还会让那个目录再也不重读。
   *
   * 返回值与 flowsUnder 同形（flow + relation），多一个 stored 标记：库里那条不在内存、
   * 没有视图可读，调用方得按标记决定摘要怎么取。
   */
  directoryOccupancy(cwd) {
    if (typeof cwd !== 'string' || !cwd) return { blockers: [], staleLive: null }
    const entries = this.flowsUnder(cwd)
    const known = new Set(entries.map(({ flow }) => flow.id))
    const stale = []
    // G77：仅能确认身份和代数的旧代活记录退出启动互斥。
    for (const row of readLiveStoredFlows((storedCwd) => directoriesOverlap(storedCwd, cwd))) {
      if (known.has(row.id)) continue
      const kind = row.valid ? classifySnapshotVersion(row.schemaVersion) : 'unknown'
      if (kind === 'stale') {
        stale.push(row)
        continue
      }
      if (kind === 'current' && (row.finished === true || row.cancelled === true)) continue
      const relation = overlapRelationOf(row.cwd, cwd)
      const flow = kind === 'current' ? row : { ...row, snapshotKind: kind, snapshotVersion: row.schemaVersion }
      entries.push({ flow, relation, stored: true })
    }
    // 与 flowsUnder 同一套排序：同目录最该被看见，其次上级，最后子目录。
    const rank = { same: 0, ancestor: 1, descendant: 2 }
    entries.sort((left, right) => (rank[left.relation] ?? 3) - (rank[right.relation] ?? 3))
    const staleLive = stale.length ? {
      count: stale.length,
      ids: stale.map(({ id }) => id).sort(),
      blocking: false,
      message: '这片目录有 ' + stale.length + ' 条旧代遗留快照，当时的流程尚未结束。这些快照不占用目录。需要删除时，请在记录所属工作区运行 flowgate_cleanup 预览并确认。',
    } : null
    return { blockers: entries, staleLive }
  }

  /**
   * 库里那条流程给提示条看的摘要。
   *
   * 它不在内存里，没有视图可读：flowSummary 走的 view() 对它返回空视图，硬拼
   * view.progress.stageIndex 会直接抛错。所以只给提示条真正读的那几个字段，进度、
   * 活动、验收台账一律不给——那些对一条没载入的流程本来就没有答案。
   */
  storedSummary(row) {
    return {
      sessionId: row.sessionId,
      title: row.title || '',
      cwd: row.cwd,
      stage: row.stage,
      label: STAGE_LABEL[row.stage] ?? '',
      ...snapshotBlockFields(row),
    }
  }

  /** 惰性恢复快照；权限不落在流程里，冷恢复不涉及任何重新授权。 */
  hydrate(cwd) {
    if (this.loaded.has(cwd)) return true
    const problems = []
    let snapshots
    try {
      // 冷恢复只收活流程：下面循环里终态行会被立刻跳过，没必要把历史结项快照的 body 也读出来——
      // 一条结项快照带着验收账本与 diff 摘要，几百 KB 起步，而 hydrate 在每个工具入口都要跑一次。
      snapshots = readSnapshots(cwd, problems, { liveOnly: true })
    } catch (error) {
      // 不外抛：hydrate 在每个工具入口都会调一次，读失败一次不该让整片工作区哑掉——
      // 那会连 flowgate_status 都读不出来，用户根本问不到「为什么不能用」。
      // 失败按「这次没读到」处理：错误进 loadProblems（界面横幅与 status 都念），
      // 且**不**打「已载入」印记：下一次调用会自动重试，修好之后不用重启。
      this.recordLoadProblems(cwd, [storageReadProblem(cwd, error)])
      return false
    }
    for (const saved of snapshots) {
      // 拒载要可见：repairFlow 修不了的快照不能悄悄消失，至少要在载入问题里点名为什么。
      const repairs = []
      const flow = repairFlow(saved, repairs)
      if (!flow) {
        const fatal = repairs.find((entry) => entry.fatal)
        if (fatal) {
          this.recordLoadProblems(cwd, [{
            file: 'flowgate.sqlite',
            reason: 'rejected-field',
            message: '流程 ' + String(saved.id ?? '(没有 id)') + ' 无法载入：' + fatal.message,
          }])
        }
        continue
      }
      // 修复痕迹进审计流水：只在真正载入这一刻记一次——repairFlow 还会被只读路径
      // 反复调用（viewOf、归属检查），在那里写事件会让同一份修复重复落盘。
      const fixes = repairs.filter((entry) => !entry.fatal)
      if (fixes.length) appendEvent(cwd, flow, EVENT.snapshot_repaired, { repairs: fixes.slice(-20) })
      const prunedTools = fixes.some((entry) => entry.field === 'toolAllowlist')
      if (prunedTools && flow.toolAllowlistPruned.length) {
        appendEvent(cwd, flow, EVENT.flow_tool_allowlist_pruned, { names: flow.toolAllowlistPruned })
      }
      if (isClosed(flow) || this.flows.has(flow.sessionId)) continue
      const needsRuleConfig = flow.ruleConfig === null
      if (needsRuleConfig) flow.ruleConfig = captureRuleConfig(this.workspaceOf(flow.cwd))
      const interrupted = flow.execution?.status === 'running'
      if (interrupted) {
        flow.execution = { ...flow.execution, status: 'failed', text: '宿主重启后没有可确认的最终执行结果，不能按任务 ID 认为已经完成。', at: nowIso() }
      }
      const recovered = this.recoverGateRequest(flow)
      // 已提交门禁恢复时，执行中断与旧授权清理也随候选快照提交。
      // 冷恢复修补只能尽力而为：这里抛错会让整个工作区起不来，用户连 status 都读不到，
      // 而修补内容（规则配置回填、执行中断标记、旧授权清理）丢一次不影响流程能否继续。
      if (!recovered && (prunedTools || needsRuleConfig || interrupted || 'shellGrant' in saved || 'writeGrants' in saved || 'directionWriteDeclared' in saved)) {
        applyBestEffort(flow, null, '冷恢复修补：这里抛错会让整个工作区起不来')
      }
      this.flows.set(flow.sessionId, flow)
    }
    this.loaded.add(cwd)
    this.recordLoadProblems(cwd, problems)
    // 崩溃残留的草稿：正常写入毫秒级就 rename 掉了，留在这里的都是崩在 rename 之前的。
    this.sweepDraftsFor(cwd)
    // 成功也要显式给真值：调用方用 `if (!this.hydrate(cwd))` 判断「这次读到了没有」。
    // 只靠末尾自然返回 undefined 会被一律当成失败——冷启动守卫会把该拦的会话放行。
    return true
  }

  /**
   * 冷恢复时补写「门禁还开着，但宿主重启过」。
   *
   * 等待器只活在进程内存里，重启后必然为空：所以「gateRequested 有、endedAt 空、waiters 里没有」
   * 就是「上次那个门禁还在等，只是没人接得住它了」。这件事必须留痕，
   * 否则 Agent 与用户都只能看到「门禁 pending」，分不清是刚提交还是等了半天没人点。
   *
   * 只在惰性 hydrate 里写，不引入启动扫目录：谁先碰这个工作区，谁就把这条记录补上。
   */
  recoverGateRequest(flow) {
    if (!flow || flow.finished || flow.cancelled) return false
    const record = flow.stages[flow.stage]
    if (!record || record.gate !== 'pending') return false
    const request = gateRequestOf(record)
    if (!request || request.endedAt) return false
    if (this.gates.has(flow.sessionId)) return false
    // 同一次请求只写一条：hydrate 是按目录去重的，但同一目录可能被多次查询。
    if (flow.gateRecovered?.gateId === request.id) return false
    // 这条记录是装饰（重启后多一句「上次门禁还在等」），不是判断依据，所以写不进去也只记账
    // 不外抛——紧跟在它后面的冷恢复修补本来就用这个取舍，两者原先一个抛一个吞。
    applyBestEffort(flow, (next, record) => {
      next.gateRecovered = { gateId: request.id, kind: request.kind, stage: next.stage, at: nowIso() }
      next.gateWaitReason = 'restart'
      record({ event: EVENT.flow_gate_recovered, detail: { gateId: request.id, kind: request.kind, stage: next.stage } })
    }, '门禁恢复留痕：写不进去最多是重启后少一条提示，不该让整个工作区起不来')
    return flow.gateRecovered?.gateId === request.id
  }

  get(sessionId) {
    return this.flows.get(sessionId) ?? null
  }

  require(sessionId) {
    const flow = this.flows.get(sessionId)
    if (!flow) throw new Error('当前会话还没有流程。先调用 flowgate_start 启动四阶段流程。')
    return flow
  }

  /**
   * 一条流程给提示条看的摘要：自己的流程与同目录邻居共用同一份字段。
   *
   * `title` 与 `cwd` 必须在这里给：提示条要说清「挡住你的是哪一条、在哪」。缺标题时界面只能
   * 显示「未命名需求」，缺目录时说不清它在哪一层——两者都会让「为什么不能启动」变成一句空话。
   */
  flowSummary(flow) {
    const view = this.view(flow.sessionId)
    return {
      sessionId: flow.sessionId,
      title: flow.title || '',
      cwd: flow.cwd,
      stage: view.stage,
      stageIndex: view.progress.stageIndex,
      label: view.progress.label,
      waiting: view.waiting,
      waitingKind: view.waitingKind,
      activity: view.activity,
      elapsedMs: view.elapsedMs,
      updatedAt: view.updatedAt,
      acceptance: { counts: view.acceptance.counts },
      test: view.test ? { directions: view.test.directions.map((direction) => ({ points: (direction.points ?? []).map((point) => ({ result: point.result })) })) } : null,
    }
  }

  /**
   * 界面提示条用的工作区摘要。三个字段，各管一件事，混用就会出 0.1.23 那类误伤：
   *
   * - `flow`：**这个会话自己**的流程。身份来自会话（G07），别人的流程永远进不来——
   *   一旦拿它渲染「你现在处于 S2」，B 会话就会对着 A 的流程发门禁请求。
   * - `neighbors`：同一片目录里还有谁在跑，只读。每条带 relation（同目录 / 上级 / 子目录），
   *   界面据此说清「是谁、在哪个阶段、和我的目录什么关系」。
   * - `active`：这个会话有没有自己的活流程。它不表示「这片目录被托管了」——
   *   同一片目录只允许一条流程（G69），但那是启动闸的事，不是谁被谁管着。
   * - `blockedBy`：**这片目录现在还能不能再开一条**。本会话没有活流程、而目录上有别人在跑时，
   *   它是挡路那一条的精简版（`sessionId / title / stage / label / relation / cwd`）；否则为 `null`。
   *   它**只决定「开始需求分析」给不给**，永远不许参与阶段渲染——那是 `flow` 的事（G07）。
   *   0.1.23 那次误伤就是拿同一个字段兼管两件事，这里把分工写死在字段上。
   */
  workspaceHint(sessionId) {
    const cwd = cwdOfSession(this, sessionId) || this.get(sessionId)?.cwd
    if (!cwd) return null
    this.hydrate(cwd)
    const own = this.get(sessionId)
    const mine = own && !own.finished && !own.cancelled ? own : null
    const { blockers, staleLive } = this.directoryOccupancy(cwd)
    const others = blockers.filter((entry) => entry.stored || entry.flow.sessionId !== sessionId)
    const neighbors = others.map((entry) => ({
      // 库里的那条没有视图可读，摘要只能自己构造；内存里的照旧走 flowSummary。
      ...(entry.stored ? this.storedSummary(entry.flow) : this.flowSummary(entry.flow)),
      relation: entry.relation,
    }))
    // 已经按「同目录 → 上级 → 子目录」排过序：最近的那一条才是该说的那一条。
    const blocker = mine ? null : others[0] ?? null
    return {
      path: cwd,
      active: Boolean(mine),
      flow: mine ? this.flowSummary(mine) : null,
      neighbors,
      blockedBy: blocker ? workspaceBlockerOf(blocker.flow, blocker.relation) : null,
      ...(staleLive ? { staleLive } : {}),
    }
  }

  /**
   * 启动被按目录拒下时留痕。
   *
   * 此刻还没有本条流程的对象可挂事件，也不该借挡住你的那条 flow 写一笔（那是把别人的流水
   * 弄脏）。所以走工作区级入口：只落审计表，flow_id 留空，sessionId 记发起方，detail 带 cwd。
   * 写在抛出之前，是为了让「为什么这次没启动起来」在流水里有据可查——只在返回值里说一次的话，
   * 用户回头看工作台只会发现少了一条流程，不知道为什么。
   */
  auditStartBlocked(cwd, sessionId, blocker, relation) {
    appendWorkspaceEvent(cwd, {
      sessionId,
      type: EVENT.flow_start_blocked,
      detail: {
        cwd,
        blockedBy: { sessionId: blocker.sessionId, title: blocker.title || '', stage: blocker.stage, cwd: blocker.cwd, ...snapshotBlockFields(blocker) },
        relation,
      },
    })
  }

  start(sessionId, cwd, title, preset, brief, rootUnverified) {
    // 先把这个工作区的快照读进来：读不出来就不知道这个会话是不是已有流程，
    // 那时候凭空新建会把一条看不见的旧流程顶掉。读盘失败照原样抛给上层，不在这里吞。
    // hydrate 自己不再抛（读失败会让整片工作区哑掉），但「开工」是判断类动作：
    // 判不了这片目录上还有没有别人在跑，就不能凭空新建。
    if (!this.hydrate(cwd)) {
      const readFailure = this.loadProblemsFor(cwd).find((item) => item?.reason === 'read-error')
      throw new Error('流程库现在读不了，先别开工：' + (readFailure?.message ?? '无法读取流程存储（' + cwd + '）。'))
    }
    // 两道闸，判据不同，理由也不同：
    //   1. 这个会话已经有一条活流程——按会话拒。身份来自会话（G07），同一会话再 start 会把上一条顶掉。
    //   2. 这片目录已经有一条活流程——按目录拒（G69）。这不是「目录成了身份」，恰恰相反：
    //      它限制的是**同时动手的条数**，不限制谁能动手。两条流程各有一份清单，同时改同一片文件之后，
    //      「这次批准了什么」就不再有任何唯一答案，验收时谁也说不清算谁的范围。
    const existing = this.get(sessionId)
    if (existing && !existing.finished) {
      const error = new Error('当前会话已经有一条进行中的流程（' + (existing.title || '未命名需求') + '，' + existing.stage + '）。要开始新的一条，请先结束或放弃它。')
      // 两种拒绝必须能被区分：一个是「你自己还有一条没结束」，一个是「这片目录上有别人在跑」。
      // 只靠中文文案区分，界面就只能拿正则去猜；给码之后两边各说各的，文案怎么改都不影响判定。
      error.code = 'session-busy'
      throw error
    }
    const { blockers } = this.directoryOccupancy(cwd)
    if (blockers.length) {
      const { flow: blocker, relation } = blockers[0]
      this.auditStartBlocked(cwd, sessionId, blocker, relation)
      throw workspaceBusyError(blocker, relation, cwd)
    }
    const flow = createFlow({ sessionId, cwd, title, preset, brief, workspace: this.workspaceOf(cwd), rootUnverified })
    flow.stages.S1.status = 'active'
    // 先落盘、再进内存：写不进去时这条流程压根不存在——用户看到的是「没启动」，
    // 而不是一条重启就消失的幽灵流程。反过来的顺序会让 status 说「已启动」、盘上却没有。
    commitStrict(flow, (next, record) => {
      record({ event: EVENT.flow_started, detail: { preset: next.preset, title: next.title } })
    }, '启动流程')
    this.flows.set(sessionId, flow)
    return flow
  }

  /** 配置只在签名变化时重新解析。 */
  workspaceOf(cwd) {
    if (!cwd) return null
    cwd = resolve(cwd)
    const signature = fileSignature(workspaceConfigFile(cwd))
    if (!this.workspaces.has(cwd) || this.workspaceSignatures.get(cwd) !== signature) {
      this.workspaces.set(cwd, loadWorkspaceConfig(cwd))
      this.workspaceSignatures.set(cwd, signature)
    }
    return this.workspaces.get(cwd)
  }

  adoptWorkspaceConfig(flow, expected) {
    if (!flow || this.get(flow.sessionId) !== flow) throw new Error('该流程已不在当前会话中。')
    return adoptWorkspaceConfig(this, flow, expected)
  }

  /** 四阶段作为一个整体原子落盘；只有全部恢复内置才删除配置文件。 */
  setWorkspaceStages(cwd, value, extra = {}) {
    cwd = resolve(cwd)
    const current = this.workspaceOf(cwd)
    const stages = Object.fromEntries(STAGES.map((stage) => [stage, normalizeWorkspaceStage(value[stage], stage)]))
    // 等待上限与阶段条目共用同一份文件：改一个不能把另一个抹掉。
    const gateWaitMinutes = normalizeGateWaitMinutes(
      extra.gateWaitMinutes !== undefined ? extra.gateWaitMinutes : current?.gateWaitMinutes,
    )
    if (STAGES.every((stage) => stages[stage] === null) && gateWaitMinutes === GATE_WAIT_DEFAULT_MINUTES) {
      try {
        unlinkSync(workspaceConfigFile(cwd))
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
      this.workspaces.set(cwd, null)
      this.workspaceSignatures.set(cwd, null)
      return null
    }
    const config = saveWorkspaceConfig(cwd, { version: WORKSPACE_CONFIG_VERSION, updatedAt: nowIso(), stages, gateWaitMinutes })
    config.gateWaitMinutes = gateWaitMinutes
    this.workspaces.set(cwd, config)
    this.workspaceSignatures.set(cwd, fileSignature(workspaceConfigFile(cwd)))
    return config
  }

  /**
   * 门禁等待上限：工作区级默认，改了对当前进行中的流程立即生效。
   *
   * 越界（含 0）不静默接受：0 会让永久悬挂这个缺陷重新打开。
   * 被拒时**不写盘**，返回当前仍然生效的值加 saved:false——先写回默认值再报错是
   * 「部分成功」：用户重试会看到不同的结果，磁盘上还会留下一个他从没填过的数。
   * 怎么把这件事告诉用户，由调用方（动作分支 / 设置面板）决定。
   */
  setWorkspaceGateWaitMinutes(cwd, value) {
    const current = this.workspaceOf(cwd)
    const stages = Object.fromEntries(STAGES.map((stage) => [stage, workspaceStage(current, stage)]))
    // 先按类型取数再交给 normalize：布尔 true / 空串 / 非数字串不能先被 Number() 变成 1 或 0，
    // 否则「写错了」会静默变成「上限被设成能接受的最小值」，而写错的人以为自己在用默认值。
    const requested = typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : Number.NaN
    const rejected = !Number.isFinite(requested)
      || Math.round(requested) < GATE_WAIT_MIN_MINUTES
      || Math.round(requested) > GATE_WAIT_MAX_MINUTES
    // 非法值不写盘。先写回默认值再报错是「部分成功」：用户重试会看到不同的结果，
    // 磁盘上还会留下一个他从没填过的数。这里只回报当前生效值，怎么告诉用户由调用方决定。
    if (rejected) {
      return { minutes: normalizeGateWaitMinutes(current?.gateWaitMinutes), rejected: true, saved: false }
    }
    const accepted = normalizeGateWaitMinutes(requested)
    this.setWorkspaceStages(cwd, stages, { gateWaitMinutes: accepted })
    return { minutes: accepted, rejected: false, saved: true }
  }

  /** 工具和工作台共用同一暂停事务，确认回执随状态与审计一起提交。 */
  setPaused(flow, pause, { hint, onCommit, reason = 'user' } = {}) {
    if (flow.finished) throw new Error('流程已经结束。')
    const paused = Boolean(flow.pausedAt)
    const existingHint = flow.resumeHint ?? resumeHintOf(flow)
    if (pause === paused) {
      const message = paused ? pausedSummary(flow, existingHint) + '\n恢复：只能由用户在工作台点「恢复」' : '当前流程正在进行。'
      return { changed: false, paused, flowId: flow.id, message }
    }
    const pausedAt = pause ? nowIso() : flow.pausedAt
    const resumeHint = pause && typeof hint === 'string'
      ? hint.replace(/\s+/g, ' ').trim().slice(0, 300) || existingHint : existingHint
    const saved = commitFlowChange(flow, (next, record) => {
      next.pausedAt = pause ? pausedAt : null
      next.pauseRevision = randomUUID()
      next.resumeHint = pause ? resumeHint : null
      // 为什么暂停要落盘：重启之后「用户主动暂停」和「写盘失败自保」该给完全不同的提示，
      // 只记一个 pausedAt 的话，恢复时没法把话说准。
      next.pauseReason = pause ? reason : null
      onCommit?.(next)
      record({ event: pause ? EVENT.flow_paused : EVENT.flow_resumed,
        detail: { stage: next.stage, round: stageRoundOf(next), pausedAt, resumeHint, reason: pause ? reason : null } })
    })
    if (!saved.ok) throw new Error('流程状态保存失败：' + saved.message)
    const message = pause ? pausedSummary(flow, resumeHint) + '\n恢复：只能由用户在工作台点「恢复」' : '已恢复，先做：' + resumeHint
    return { changed: true, paused: pause, flowId: flow.id, message }
  }

  /**
   * 写盘失败之后的收尾：把流程停下来，并把「为什么停」说清楚。
   *
   * 调用点只负责抛 storage-failed，暂停统一在这里做。33 个调用点各写一遍迟早会漏一处，
   * 而漏掉的那一处就变成「报错了、流程却还在往前跑」——比不报错更糟。
   */
  pauseAfterStorageFailure(error, flow) {
    if (error?.code !== 'storage-failed') return error
    const target = flow ?? null
    if (!target || target.finished || target.pausedAt) return error
    // 并发冲突不是磁盘问题：暂停只会让人以为「等存储恢复」，而真正该做的是把手上这份
    // 换成库里那一份。这里当场重读并原地刷新，用户重做这一步时基准就是最新版，
    // 否则每重试一次都撞同一堵墙。
    if (error.storageCode === 'storage-conflict') {
      const reloaded = this.reloadFlow(target)
      error.message += reloaded
        ? '\n已按库里的最新版本重新载入这条流程：现在看到的状态就是别人改完的样子，请对照之后再重做这一步。'
        : '\n这条流程没能自动重新载入：请让用户在工作台重新载入这个工作区，再重做这一步。'
      return error
    }
    const what = typeof error.what === 'string' && error.what ? error.what : '这一步'
    try {
      this.setPaused(target, true, { reason: 'storage', hint: '先重做刚才没存上的那一步：' + what + '。' })
      error.message += '\n流程已暂停：状态写不进去，继续做只会让内存与磁盘越差越远。确认存储可用（磁盘空间 / 权限 / 另一个宿主是否卡住）后，请用户在工作台点「恢复」。'
    } catch (pauseError) {
      // 暂停位写不进盘，但流程必须现在停下：只报错不暂停等于「报错了、流程还在往前跑」，
      // 用户会以为那一步没生效于是重试，而内存里已经改了一半。这里已经没有第二次写盘机会，
      // 能做的只有让「停下」这件事立刻成立——代价是它撑不过重启，所以文案必须直说。
      target.pausedAt = nowIso()
      target.pauseReason = 'storage'
      target.resumeHint = target.resumeHint ?? ('先重做刚才没存上的那一步：' + what + '。')
      error.message += '\n流程已在内存里暂停，但这个暂停也没能写盘（' + String(pauseError?.message ?? pauseError).slice(0, 200) + '）：重启 DSH 后这条流程会回到未暂停状态，届时它仍会以为自己能继续跑。'
    }
    return error
  }

  /**
   * 把内存里的流程换成库里的最新版本。
   *
   * 只用于「另一个宿主抢先写过」：内存那份已经落后，继续用它会一直撞版本冲突；
   * 而直接丢掉这条流程（等下次 hydrate 重读）会把活会话上的门禁挂起一并弄没。
   * 所以原地刷新——对象身份不变，Map、闭包与界面引用都还指着它。
   *
   * 读不到（已被清理、读坏了）时返回 false：让调用方把话说清楚，而不是假装刷新成功。
   */
  reloadFlow(flow) {
    if (!flow || typeof flow.id !== 'string' || typeof flow.cwd !== 'string') return false
    let fresh
    try {
      fresh = repairFlow(readSnapshot(flow.cwd, flow.id))
    } catch {
      return false
    }
    if (!fresh) return false
    for (const key of Object.keys(flow)) delete flow[key]
    Object.assign(flow, fresh)
    return true
  }

  /** 客户端可见的视图（不含内部等待器等）。 */
  view(sessionId) {
    return this.viewOf(this.flows.get(sessionId), sessionId, true)
  }

  /**
   * 给一条流程对象生成客户端视图。
   *
   * `attached` 表示这条流程绑在一个活会话上：只有活会话才查得到等待器、
   * 活动行与「门禁还在等」的语义。历史快照（流程已结束，或被同会话的新流程
   * 顶掉）没有活会话可绑，这些一律为空——那不是「没人点」，而是本来就不该有按钮。
   */
  viewOf(flow, sessionId, attached) {
    const runtime = runtimeOf(flow ?? { sessionId })
    // 领号必须在生成视图的这一刻：它代表「服务端处理到这个状态的顺序」，
    // 与这份视图什么时候回到浏览器无关。
    const revision = ++this.viewRevisionCounter
    if (!flow) {
      return { active: false, revision, instanceId: this.instanceId, presets: PRESETS, builtinAngles: BUILTIN_ANGLES, builtinDirections: BUILTIN_DIRECTIONS, runtime }
    }
    // 门禁同样与等待器解耦：产物已交、还没决策就可确认，中断也不影响按钮。
    // N11：被产物缺陷拦下的那次交件不算「已交」——门禁没有登记、点了只会 409。
    // 不排掉它，界面会显示「等待确认」+ 一排可点按钮，点下去才报错。
    const gatePending =
      !flow.finished && !flow.reviewDefects && !pendingFileBlocker(flow)
      && gateArtifactReady(flow) && flow.stages[flow.stage]?.gate === 'pending'
    // 请求记录统一在这里读一次：形状不对就按「没请求过」处理，不猜它原本想表达什么。
    const gateRequest = gateRequestOf(flow.stages[flow.stage])
    // R3：自动通过被阻塞项拦下时，请求已登记、等待器从来没有——在「有没有等待器」的
    // 判据里与超时/重启同形。先算出这一关是不是那种情况，下面两处 interrupted 都要用它排除。
    const autoBlocked = autoBlockedOf(flow)
    const pending = flow.grill.pending
    const activeQuestion = pending && isCurrentStageRound(flow, pending.stage, pending.round) ? pending : null
    const workspace = this.workspaceOf(flow.cwd)
    const snapshot = currentSnapshot(flow)
    const acceptance = acceptanceLedger(flow, snapshot, runtime)
    const scope = workbenchScopeOf(flow)
    const reportEntries = reportEntriesOf(flow, acceptance)
    // 缺口清单只在这一关真的能签的时候才算数：门禁开着、报告是当前这份、确有缺口。
    const closureDecision = flow.stage === 'S4' && !flow.finished && flow.test ? closureDecisionOf(flow, acceptance) : null
    const manualIds = attached && gatePending && gateRequest?.id && snapshot.complete
      ? closureDecision?.unsignedManual ?? [] : []
    const gapIds = attached && gatePending && closureDecision?.requiresUncovered
      ? evidenceStateOf(flow, acceptance).filter((item) => item.status === 'missing').map((item) => item.id)
      : []
    /**
     * R21：交件被拦下时的账。视图的 artifactDefects 与门禁卡的 gate.blocked
     * 都从这里取，服务端只构造一次——分两处各算一遍，迟早会一处改了另一处没改。
     */
    const artifactDefectsView = flow.finished ? null : (flow.reviewDefects ? {
      stage: flow.reviewDefects.stage,
      kind: flow.reviewDefects.kind,
      items: flow.reviewDefects.items,
      // R16：与 items 一一对齐的结构化定位（code / ac / file / line / anchor）。
      // 界面逐条展开时用它，不必从人话里再解析一遍。
      details: flow.reviewDefects.details,
      at: flow.reviewDefects.at ?? null,
      attempts: flow.reviewDefects.attempts,
      repeats: flow.reviewDefects.repeats,
      lastAt: flow.reviewDefects.lastAt ?? null,
      lastRequest: flow.reviewDefects.lastRequest ?? null,
      // N12：被拦下的产物还剩哪条出路，由服务端一次判清（gateValidation 亲自试跑过）。
      // 界面不自己猜——猜错了就是「按钮能点、点下去才报错」。
      override: flow.reviewDefects.override ?? null,
    } : null)
    const reviewOverrides = reviewOverridesOf(flow)
    return {
      // R1：active 必须从流程状态算，不能写死。结束（通过/放弃/超时）之后
      // 这条流程就不该再自称「进行中」——A4/A5/A11 三个场景撞的都是这一行。
      active: isLive(flow),
      revision, instanceId: this.instanceId,
      snapshot, acceptance, runtime,
      reportEntries, reportRevision: reportRevisionOf(reportEntries),
      ...workbenchEvidenceOf(flow, acceptance),
      remediation: flow.remediation ?? null,
      stageSummary: stageSummary(flow, acceptance, runtime),
      acceptanceDecision: flow.acceptanceDecision ?? null,
      // 结束方式单独给一份：acceptanceDecision 只在 S4 有值，
      // 而「这条流程是不是全部验收通过」在别的阶段结束（放弃、跳过）时同样要说得清。
      closure: flow.closure ?? null,
      closureDecision,
      ...(manualIds.length ? { manualSignoffTicket: signGapTicket(this.gapTicketKey, {
        gateId: gateRequest.id, testId: closureDecision.testId, gaps: manualIds,
        manual: { flowId: flow.id, snapshotId: snapshot.id },
      }) } : {}),
      // 凭据只发给「现在就能签」的这份视图：它绑死门禁号、报告号与缺口集合，
      // 少了任何一条都签不成——这正是「同意由服务端签发、不能自报」的落点（E2E-05）。
      ...(gapIds.length
        ? { gapTicket: signGapTicket(this.gapTicketKey, { gateId: gateRequest?.id ?? null, testId: closureDecision.testId, gaps: gapIds }) }
        : {}),
      id: flow.id,
      title: flow.title,
      brief: flow.brief ?? '',
      // R1：结束后 stage 不再输出进行中语义（null），真实阶段留在 endedStage。
      // 保留 flow.stage 本身不动：导出报告靠它校验目标阶段（lib/routes.js:1099）。
      stage: isLive(flow) ? flow.stage : null,
      endedStage: isLive(flow) ? null : flow.stage,
      rollbackRevision: rollbackRevisionOf(flow),
      actions: workspaceActionsOf(flow, workspace, attached),
      pause: flow.pausedAt ? { pausedAt: flow.pausedAt, resumeHint: flow.resumeHint ?? resumeHintOf(flow), pauseReason: flow.pauseReason ?? 'user' } : null,
      finished: flow.finished,
      preset: flow.preset,
      presetInfo: PRESETS[flow.preset],
      presets: PRESETS,
      stages: STAGES.map((s) => ({
        id: s,
        label: STAGE_LABEL[s],
        output: STAGE_OUTPUT[s],
        status: flow.stages[s].status,
        skipped: flow.stages[s].skipped,
        riskAcceptance: flow.stages[s].riskAcceptance ?? null,
        ...(s === 'S3' ? { reviewOverrides } : {}),
        advisoryAcceptance: flow.stages[s].advisoryAcceptance ?? null,
      })),
      skippedCount: skippedCount(flow),
      scope,
      // 「这次不设验收项」的三态判定（absent / blank / declared）：零验收项的流程在 S4
      // 账本上是 0 条，界面要能说清这是声明过的豁免还是清单漏了。未完成时看草稿
      // （批准前看到的就该是待冻结那份），结束后看冻结的那份。
      noAcceptance: noAcceptanceDeclarationOf(
        isLive(flow) && flow.scopeCycle?.draft ? flow.scopeCycle.draft : (flow.scope?.data ?? {}),
      ),
      // S4 退回卡住的批次：界面要能说清「卡在哪几条 AC、卡了几轮」，而不是只给一句「退回了」。
      // 挂在顶层而不是 doc 段：它描述的是测试门禁，与对齐确认无关。
      testStall: flow.finished ? null : flow.testStall ?? null,
      // 退回累计账：结束后也保留，复盘时「这条流程退了几次」比只看当前阶段有用。
      rollbacks: rollbacksView(flow.rollbacks),
      // 交件被拦账：与上面那本分开。界面要能说清「退回过」与「交件被打回」不是同一件事。
      blocks: blocksView(flow.blocks),
      // 冻结时用户明确接受的验收方案缺口（含原因）：结束后也要能追溯。
      scopeRisksAccepted: scope.scopeRisks,
      // 文档已提交且流程未结束就是待批准：不再取决于某次工具调用是否还挂在内存里。
      // 界面靠 pending 决定显示按钮，靠 interrupted 说明「入口曾中断但仍可确认」。
      doc: {
        html: flow.doc?.html ?? null,
        grill: flow.doc?.grill ?? null,
        decision: flow.doc?.decision ?? null,
        at: flow.doc?.at ?? null,
        revisedAt: flow.doc?.revisedAt ?? null,
        revisionNote: flow.doc?.revisionNote ?? null,
        revisionTargets: flow.doc?.revisionTargets ?? null,
        recommendedPreset: flow.doc?.recommendedPreset ?? null,
        reason: flow.doc?.reason ?? null,
        restatement: flow.doc?.html ? (flow.doc.restatement ?? flow.brief) : null,
        // R7：结构化复述原样给到界面：它要按节渲染，并把「哪一节被驳回」记下去。
        restatementParts: flow.doc?.restatementParts ?? null,
        pending: !flow.finished && Boolean(flow.doc?.html) && !flow.doc?.decision,
        // 与 gate.interrupted 同一套判据：要求这一轮确实请求过门禁。
        // 否则文档刚写完、还没进 awaitGate 的那个瞬间也会被标成「已中断」，把提示说早一步。
        // R3：自动通过被阻塞项拦下不算中断——那是系统按规则主动停下来等你，不是等待器断了。
        interrupted:
          !flow.finished && Boolean(flow.doc?.html) && !(attached && this.gates.hasWaiter(sessionId, 'doc')) && Boolean(gateRequest) && !autoBlocked,
        // 门禁请求本身（id / 时间 / 怎么结束的）：界面与 flowgate_status 都靠它说清「上次等的是哪一关」。
        request: gateRequest,
        // 标记必须绑定到「本阶段这一次请求」：阶段推进后上一轮的恢复标记还留在 flow 上，
        // 不校验 id 就会让从没请求过门禁的新阶段显示「宿主重启过」。
        recovered:
          !flow.finished && gateRequest && flow.gateRecovered?.gateId === gateRequest.id
            ? flow.gateRecovered
            : null,
        // S1 的门禁产物是对齐确认，`gate.pending` 在这个阶段永远是 false，
        // 界面靠 doc 这一段显示按钮：等待原因也必须一并给到，否则 S1 超时后
        // 界面只会说「请求被中断了」，说不出是等满了上限还是宿主重启过。
        waitReason: gateRequest ? flow.gateWaitReason ?? null : null,
        // 批准前用户必须能看到「这次将允许改哪些文件」，否则等于盲签（P0-4）。
        pendingScope: flow.finished ? null : flow.scopeCycle.draft ?? null,
        newFileCommandSources: !flow.finished && flow.stage === 'S1' && flow.scopeCycle.draft
          ? commandSourceVerdicts(flow).newFile : [],
        // 提交时被剔除的越界条目：批准前给用户看，别让它们静默消失。
        droppedScopeEntries: flow.finished ? [] : flow.scopeCycle.dropped ?? [],
        // 验收方案缺口：批准前必须看见。非空时界面不能一键批准，要先看清清单再确认接受。
        pendingScopeRisks: flow.finished ? [] : flow.scopeCycle.risks ?? [],
        // 阻塞项与缺口分开给：缺口可以「明确接受」，阻塞项不行——混在一起会让用户
        // 以为点一下接受就能继续，批准时照样被拒。
        pendingScopeBlockers: flow.finished ? [] : flow.scopeCycle.blockers ?? [],
        // 上一次提交因缺口被退回时的缺口原文与累计次数：界面要能回答「为什么还没到批准这一步」。
        scopeRiskLast: flow.finished ? [] : currentScopeRiskLast(flow),
        scopeRiskStrikes: flow.finished ? null : flow.scopeCycle.strikes ?? null,
        // S1 交件被拦的原因：没有它，界面只能说「等待 Agent 提交对齐确认」，
        // 而 Agent 其实已经交了、是被拦下来了——用户看不出这两种情况的差别。
        docBlocked: flow.finished ? null : flow.docBlocked ?? null,
        // 必答面缺口：批准前用户有权知道哪几项根本没问过，而不是等结项才发现需求是猜的。
        alignment: alignmentOf(flow),
        // S1 增补轮：补录之后只剩「指认 AC + 批准」两步，界面要说得出还差哪几条没人认领。
        supplement: flow.finished ? null : supplementView(flow),
      },
      // 门禁模式：auto 没有阻塞项就自动放行，manual 每一步都等确认；任何阶段都能切。
      gateMode: flow.gateMode ?? 'manual',
      /** 上次自动判定为什么没放行，与 autoBlocked 同一份数据。 */
      gateBlockers: flow.gateBlockers ?? null,
      /** R3：这一关没有自动通过的原因（stage 与轮次已校验）。 */
      autoBlocked,
      /** N11：交件被拦下的原因，与 gate.blocked 同源——服务端只构造一次。 */
      artifactDefects: artifactDefectsView,
      // 自动放行过哪几关：结束后回溯时「谁批准的这一关」必须说得清。
      autoPassed: flow.autoPassed ?? null,
      /**
       * 被拒、等用户决定补不补的命令。
       *
       * 界面只读它：补与不补都是用户在门禁上的一次显式选择，
       * 没有「顺手把这条加进去」这种旁路——那正是原来那套乱象的来源。
       */
      pendingCommands: pendingCommandsOf(flow),
      /** 用户已明确不补的命令：账本与评审要能解释「这条为什么没跑成」。 */
      declinedCommands: flow.finished ? [] : uncoveredScopeCommands(flow.scopeCycle.declinedCommands, flow.scope?.data),
      /**
       * 待补的文件路径（R11）：越界写被拒时系统记下的那几次请求。
       *
       * 与 pendingCommands 同形：界面逐条列出来让用户勾，勾中的才进 scope。
       * 以前这里什么都没有——用户得自己记住被拒的路径、再手打一遍，
       * 那等于让「补范围」变成凭记忆重写一份清单。
       */
      pendingFiles: pendingFileList(flow),
      /** 用户已明确不补的文件路径：拒绝照样生效，只是不再重复入队。 */
      declinedFiles: flow.finished ? [] : uncoveredScopeFiles(flow.scopeCycle.declinedFiles, flow.scope?.data).map((entry) => ({
        ...entry,
        selectionKey: queuedFileKey(entry),
      })),
      /**
       * 补录申请单：用户补进清单的每条命令，带着被拒时的现场。
       *
       * 界面在 S1 上把它摊开，逐条标出「有没有验收标准为它作证」——
       * 这是 S1 能独立判断的唯一依据，不能只显示「清单多了三行」。
       */
      scopeRequests: flow.finished ? [] : (flow.scopeCycle.requests ?? []).map((entry) => {
        const setup = !evidenceSignalOf(entry.entry).ok
        const criteria = flow.scopeCycle.draft?.acceptance_criteria ?? []
        const attestedBy = setup ? [] : criteria
          .filter((item) => item && ['unit', 'integration'].includes(item.verification?.method))
          .filter((item) => commandCoveredBy((item.verification.commands ?? []).filter((command) => evidenceSignalOf(command).ok), entry.entry))
          .map((item) => item.id ?? '（无 id）')
        return { ...entry, setup, attestedBy }
      }),
      // 落盘失败会让冷恢复退回旧快照，用户必须能看到这条，而不是以为一切正常。
      persistError: flow.persistError ?? null,
      /** 写侧超限、本次没有写盘：和 persistError 一样，属于「进度可能丢」的告警。 */
      persistProblem: flow.persistProblem ?? null,
      /** 写侧主动裁掉的事件副本条数：裁剪本身必须留痕。 */
      persistTrimmed: flow.persistTrimmed ?? null,
      /** 冷恢复时被跳过的快照：它们没有消失，只是这次没读进来。 */
      loadProblems: this.loadProblemsFor(flow.cwd),
      /** 审计流水断行账：空对象表示流水完整；非空表示这段流水不能当完整记录用。 */
      auditFailures: flow.auditFailures ?? {},
      /** 凭据归档失败账：空对象表示历史表完整；非空表示有一版凭据没留下副本。 */
      wardFailures: flow.wardFailures ?? {},
      /** 这次加载工作区时清掉的崩溃残留草稿：空对象表示没有残留。 */
      staleDrafts: this.draftSweepFor(flow.cwd) ?? {},
      gate: {
        pending: gatePending,
        // R3：同上——自动通过被阻塞项拦下时，这一关是「系统替你停下」，不是「等待断了」。
        interrupted:
          gatePending && !(attached && this.gates.hasWaiter(sessionId, gateRequest?.kind)) && Boolean(gateRequest) && !autoBlocked,
        // 请求记录与「重启过」标记：界面据此区分「刚提交」与「提交了但没人点」。
        request: gateRequest,
        // 同上：上一阶段的「重启过」与「等待原因」不能借用新阶段的门禁显示出来。
        recovered:
          !flow.finished && gateRequest && flow.gateRecovered?.gateId === gateRequest.id
            ? flow.gateRecovered
            : null,
        waitReason: gateRequest ? flow.gateWaitReason ?? null : null,
        /**
         * R21：这一关被拦下了，在等 Agent 补齐后重新交件。
         *
         * 与 pending 并列、互斥：pending 是「产物交了，等用户点」，
         * blocked 是「产物交了，但被门禁拦住，等 Agent 补」。
         * 以前这里什么都没有，门禁卡在状态上是空的，用户只能从别的字段推断，
         * 读出来的结论是「门禁散了」——而它其实一直在等同一件事。
         */
        blocked: artifactDefectsView
          ? {
            stage: artifactDefectsView.stage,
            kind: artifactDefectsView.kind,
            items: artifactDefectsView.items,
            details: artifactDefectsView.details,
            since: artifactDefectsView.at,
            attempts: artifactDefectsView.attempts,
            repeats: artifactDefectsView.repeats,
            override: artifactDefectsView.override,
          }
          : null,
      },
      grill: {
        // R24：pending 有两种来源——工作台卡片（可作答）与会话里的原生提问（只投影、
        // 不可作答）。两个字段必须显式给：界面靠 source 决定渲染哪种卡片，靠 answerable
        // 决定给不给点选按钮；缺省值会让原生提问长成一张可点的卡片。
        pending: activeQuestion
          ? {
            ...activeQuestion,
            source: activeQuestion.source === 'native' ? 'native' : 'card',
            answerable: activeQuestion.answerable !== false,
          }
          : null,
        answeredCount: flow.grill.answered.length,
        // 用户说「先不定」的那一项：卡片收起了，但这一项还悬着。不投影出来，
        // 界面只能看见「没有卡片」，分不清「问完了」和「还差一项没定」。
        reask: flow.finished || !flow.grill?.reask
          ? null
          : {
            question: flow.grill.reask.question,
            options: flow.grill.reask.options,
            multiSelect: flow.grill.reask.multiSelect === true,
            topic: flow.grill.reask.topic ?? null,
            at: flow.grill.reask.at,
          },
        // FG-E05：本轮追问失败几次、最近一次是哪道题——界面据此在问题卡下提醒。
        wording: (() => {
          const wording = flow.finished || flow.cancelled ? null : grillWordingOf(flow)
          return wording ? { count: wording.count, question: wording.question, at: wording.at } : null
        })(),
        awaiting: attached && Boolean(activeQuestion && this.gates.hasWaiter(sessionId, 'answer', activeQuestion.id)),
      },
      ruleConfig: (() => {
        const workspaceRevision = captureRuleConfig(workspace, null).revision
        const { revision = null, capturedAt = null } = flow.ruleConfig ?? {}
        return {
          revision,
          capturedAt,
          workspaceRevision,
          adoption: attached && !flow.finished && !flow.cancelled && revision !== workspaceRevision
            ? { flowId: flow.id, stage: flow.stage, round: stageRoundOf(flow), revision: workspaceRevision }
            : null,
        }
      })(),
      stageConfigs: Object.fromEntries(STAGES.map((stage) => [stage, stageConfig(flow, stage, workspace)])),
      angles: resolveAngles(flow, workspace),
      angleCatalog: angleCatalog(flow, workspace),
      // PRD 4.5：开发规则清单，S2 主区与设置面板都读这两项。
      rules: resolveRules(flow, workspace),
      ruleIds: activeRules(flow, workspace),
      ruleCatalog: ruleCatalog(flow, workspace),
      /** 规则从哪来：本次流程临时改过 / 跟工作区默认 / 内置默认（界面必须标出来）。 */
      ruleSource: ruleSourceOf(flow, workspace),
      /** 工作区默认规则：路径、是否已配置、保存的是哪一套（null 表示没有 ids 覆盖）。 */
      workspaceRules: {
        file: workspaceConfigLabel(),
        configured: Boolean(workspaceStage(workspace, 'S2')),
        ruleIds: workspaceStage(workspace, 'S2')?.ids ?? null,
        customCount: (workspaceStage(workspace, 'S2')?.custom ?? []).length,
        updatedAt: workspace?.updatedAt ?? null,
      },
      /**
       * 门禁等待上限：工作区级配置，改了对进行中的流程立即生效。
       * 0 不允许（那会把「永久悬挂」这个缺陷重新打开），所以界面上只给 1–60 的输入框。
       */
      gateWait: {
        minutes: normalizeGateWaitMinutes(workspace?.gateWaitMinutes),
        min: GATE_WAIT_MIN_MINUTES,
        max: GATE_WAIT_MAX_MINUTES,
        fallback: GATE_WAIT_DEFAULT_MINUTES,
        file: workspaceConfigLabel(),
      },
      directions: resolveDirections(flow, workspace),
      directionCatalog: directionCatalog(flow, workspace),
      /** 用户声明的额外只读工具：界面据此显示与编辑。 */
      toolAllowlist: (flow.toolAllowlist ?? []).slice(),
      toolAllowlistPruned: (flow.toolAllowlistPruned ?? []).slice(),
      /**
       * 被默认拒绝拦下过的工具（G67）：界面据此列出「本流程被拦过什么」，
       * 用户一次点击就能放行。未决的排前面——那是还需要人做决定的那批。
       */
      toolDenials: (flow.toolDenials ?? []).slice().sort((a, b) => {
        const rank = (item) => (item.decision ? 1 : 0)
        return rank(a) - rank(b) || String(a.name).localeCompare(String(b.name))
      }).map((item) => ({
        ...item,
        allowlisted: isToolAllowlisted(flow, item.name),
        eligible: isToolExemptionEligible(item.name),
        reason: (flow.toolAllowRequests ?? []).find((request) => request.name === item.name)?.reason ?? null,
      })),
      /** Agent 递交、等用户确认的只读申请：与 toolDenials 分开，一个是事实一个是请求。 */
      toolAllowRequests: (flow.toolAllowRequests ?? []).slice(),
      review: flow.review ? { ...flow.review, overrides: reviewOverrides, counts: findingCounts(flow.review.angles ?? []) } : null,
      reviewOverrides,
      reviewOverrideText: reviewOverrides ? reviewOverrideSentence(reviewOverrides) : null,
      reviewAdvisories: reviewAdvisoriesOf(flow),
      returnedReviewAdvisories: flow.stage === 'S2' ? flow.stages.S2.reviewAdvisories ?? null : null,
      /** 发现账本：界面显示「持续第 N 轮」、建议明细与「接受建议」按钮都读它。 */
      reviewLedger: {
        round: flow.reviewRound ?? 0,
        ...(flow.reviewQuality ?? ledgerSummary(flow.findings ?? [])),
        waivers: (flow.waivers ?? []).slice(-5),
        /** 每轮阻塞/建议条数，界面据此画趋势：连退几轮时能看出是在收敛还是在发散。 */
        history: (flow.reviewHistory ?? []).slice(-5),
        /** 评审侧的卡住记录：卡了几轮、改道过几次、卡的是哪几条发现。 */
        stall: flow.reviewStall
          ? { streak: flow.reviewStall.streak, reached: flow.reviewStall.reached ?? flow.reviewStall.streak, redirects: flow.reviewStall.redirects ?? 0, redirectedAt: flow.reviewStall.redirectedAt ?? null, limit: STALL_LIMIT, findings: (flow.reviewStall.keys ?? []).slice() }
          : null,
      },
      // 评审发现里落在 scope 外的部分：客户端据此提示「这些得回 S1 调 scope」。
      reviewOutsideScope: flow.review ? reviewFindingsOutsideScope(flow) : [],
      test: flow.test ? { ...flow.test, id: testReportId(flow.test) } : null,
      devChanges: workbenchDevChangesOf(flow),
      ...workbenchReviewDefectsOf(flow),

      waiting: attached && this.gates.has(sessionId),
      waitingKind: attached ? this.gates.kindOf(sessionId) : null,
      /** 界面启动时是否成功把需求投递给 Agent；null 表示不是界面启动。 */
      nudge: attached ? this.nudges.get(sessionId) ?? null : null,
      cancelled: Boolean(flow.cancelled),
      cancelledAt: flow.cancelledAt ?? null,
      cancelReason: flow.cancelReason ?? null,
      canSpawn: subagentCapability(this.ctx, this.readonlyGuardReady).available,
      // 阶段进度 + 正在进行的那一步：客户端每 1.5 秒拉一次，不用额外的推送通道。
      progress: progressOf(flow),
      activity: (() => {
        const live = attached ? this.activity.get(sessionId) : null
        if (!live || flow.finished || live.stage !== flow.stage) return null
        return { tool: live.tool, text: live.text, elapsedMs: Math.max(0, Date.now() - live.at) }
      })(),
      /** 从启动到现在的时间：界面用它显示「已用 1 分 20 秒」。 */
      elapsedMs: (() => {
        const started = Date.parse(flow.createdAt)
        return Number.isFinite(started) ? Math.max(0, Date.now() - started) : 0
      })(),
      createdAt: flow.createdAt,
      updatedAt: flow.updatedAt,
    }
  }

  /**
   * 按 flowId 取只读视图（历史详情用）。
   *
   * 会话只能回答「这个会话现在这条」，回答不了「当初那条」：同一个会话开了新流程，
   * 旧条目就被顶掉，再按 sessionId 取只会看到新的那份。所以历史必须按流程自己的 id 找：
   * 内存里有就用内存（还活着的），否则读这个工作区盘上的快照。
   */
  flowView(flowId, cwd) {
    if (typeof flowId !== 'string' || !flowId) return null
    for (const flow of this.flows.values()) {
      if (flow.id === flowId) return this.viewOf(flow, flow.sessionId, true)
    }
    if (typeof cwd !== 'string' || !cwd) return null
    const problems = []
    // 按 id 读一条：主键命中，不再把整片历史读进来再筛。
    const saved = readSnapshot(cwd, flowId, problems)
    if (!saved) return null
    const flow = repairFlow(saved)
    if (!flow) return null
    // 历史快照不绑活会话：没有等待器，也没有可点的门禁。
    return this.viewOf(flow, flow.sessionId, false)
  }
}
// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

/** 工具返回值只有一种形状；收成一个函数，省得每处都拼一遍数组。 */
const textOut = (text) => [{ type: 'text', text }]

/** 重叠位置的说法：站在被挡住的那个会话这一侧看，那条流程在我的哪儿。 */
// 拼在「它在你」后面读通：它在你所在的目录 / 它在你上级目录 / 它在你子目录。
// 拼在「它就在你」后面读通：它就在你所在的目录 / 它就在你上级目录 / 它就在你子目录。
const RELATION_LABEL = Object.freeze({ same: '所在的目录', ancestor: '的上级目录', descendant: '的子目录' })

/**
 * 同一片目录上已经有一条流程时的拒绝。
 *
 * 三个信息缺一不可，少一个 Agent 就只能猜：
 *   1. 挡住你的是**哪一条**（标题 + 阶段 + 它的目录）——否则它会以为是自己这个会话的旧流程；
 *   2. 它在你的**哪一侧**（同目录 / 上级 / 子目录）——「子目录里有一条」和「我自己目录里有一条」，
 *      下一步该做什么完全不同；
 *   3. **下一步怎么办**（去那个会话继续或放弃它，或者换一个目录）——只说不许做什么，
 *      等于把 Agent 卡在原地反复重试。
 *
 * `code` 让界面按码渲染，而不是去正则匹配这句中文。`blockedBy` 是同一个事实的结构化形态，
 * 供提示条与审计使用；文案与结构分开，改写文案不会动判定。
 */
function snapshotBlockFields(flow) {
  return flow.snapshotKind ? { id: flow.id, snapshotKind: flow.snapshotKind, snapshotVersion: flow.snapshotVersion } : {}
}

function workspaceBlockerOf(flow, relation) {
  return {
    sessionId: flow.sessionId, title: flow.title || '', stage: flow.stage,
    label: STAGE_LABEL[flow.stage] ?? '', relation, cwd: flow.cwd,
    ...snapshotBlockFields(flow),
  }
}

function snapshotBlockAdvice(flow) {
  return flow.snapshotKind === 'future'
    ? '请升级到支持第 ' + flow.snapshotVersion + ' 代快照的插件版本。'
    : '请备份插件数据目录，再检查流程库记录。该记录需要人工处理。'
}

function workspaceBusyError(blocker, relation, cwd) {
  if (blocker.snapshotKind) {
    const error = new Error('这片目录被当前无法载入的流程记录占用（' + blocker.id + '，目录 ' + blocker.cwd + '）。' + snapshotBlockAdvice(blocker))
    error.code = 'workspace-busy'
    error.blockedBy = workspaceBlockerOf(blocker, relation)
    return error
  }
  const error = new Error(
    '这片目录上已经有一条进行中的流程（' + (blocker.title || '未命名需求') + '，' + blocker.stage + '，目录 ' + blocker.cwd + '），'
    + '它就在你' + (RELATION_LABEL[relation] ?? '所在的目录') + '。同一片目录同一时刻只允许一条流程：'
    + '请先在那个会话里继续或放弃它，或者换一个不相干的目录再开始。'
    + '（本次请求的目录：' + cwd + '）',
  )
  error.code = 'workspace-busy'
  // 形状与 `workspaceHint().blockedBy` 逐字段对齐：界面只认一种结构，不必两处兼容。
  error.blockedBy = workspaceBlockerOf(blocker, relation)
  return error
}

// status 的版本字段名单与挑选函数都在 lib/runtime.js：名单只有一份，这里只消费它
// （required 展开、两个分支的返回值挑选），不再自己维护第二份。

/**
 * 冷恢复跳过的快照必须念出来。
 *
 * 这些流程不在内存里，所以没有任何流程视图能承载这条信息；不念的后果是
 * 用户以为流程没启动过，而数据其实还躺在库的流程表里。
 */
function loadProblemLines(problems) {
  if (!Array.isArray(problems) || !problems.length) return []
  return [
    '有 ' + problems.length + ' 个流程快照没有载入（数据还在盘上，只是这次没读进来）：',
    ...problems.slice(0, 5).map((item) => '- ' + item.message),
    ...(problems.length > 5 ? ['- 另有 ' + (problems.length - 5) + ' 个'] : []),
    '流程库记录会保留，请按各条诊断处理。',
  ]
}

/**
 * 审计流水断过行、或者这次清理了崩溃残留：两件事都不影响流程本身，但都是「事后查不到」的隐患。
 *
 * 只在真的发生过时念：每条 status 都挂一段噪音，读的人很快就学会跳过它了。
 */
function auditNoticeLines(flow, staleDrafts) {
  const lines = []
  const failures = flow?.auditFailures
  if (failures && Number.isSafeInteger(failures.count) && failures.count > 0) {
    lines.push('审计流水有 ' + failures.count + ' 次写盘失败（最近一次 ' + (failures.lastAt ?? '时间未知') +
      '，原因：' + (failures.message ?? '未知') + '）。状态快照本身没受影响，但这段流水断了行，事后不能只凭 jsonl 复现发生了什么。')
  }
  const wardFailures = flow?.wardFailures
  if (wardFailures && Number.isSafeInteger(wardFailures.count) && wardFailures.count > 0) {
    // 与审计断行分开念：丢的是「这个目录上一个版本批过什么」，不是流水行。
    // 不念的代价是用户以为凭据历史是连续的，而中间其实缺了一段。
    lines.push('托管凭据历史有 ' + wardFailures.count + ' 次没存上（最近一次 ' + (wardFailures.lastAt ?? '时间未知') +
      '，原因：' + (wardFailures.message ?? '未知') + '，动作：' + (wardFailures.action ?? '归档') +
      '）。已发出的授权不受影响，但那一版凭据在历史表里缺了一行。')
  }
  if (staleDrafts && Number.isSafeInteger(staleDrafts.count) && staleDrafts.count > 0) {
    const files = Array.isArray(staleDrafts.files) ? staleDrafts.files : []
    lines.push('草稿箱：清理了 ' + staleDrafts.count + ' 个崩溃残留的临时文件（正常写入毫秒级就 rename 掉了，留下的都是崩在中途的）：' +
      files.slice(0, 3).join('、') + (files.length > 3 ? ' 等' : '') + '。')
  }
  return lines
}

/**
 * FG-08：brief 是输入，不是状态。
 *
 * 摘要把需求原文整段念出来，等于每次都要重读一遍输入；而「这条流程在做什么」
 * 一句话（标题）就够。原文仍然完整留在 brief 子对象里，需要时读它。
 */
function briefView(flow) {
  if (!flow) return null
  const text = typeof flow.brief === 'string' ? flow.brief : ''
  const title = typeof flow.title === 'string' && flow.title ? flow.title : '未命名任务'
  return { title, text }
}

/**
 * FG-08：诊断分组成 health。
 *
 * 这四项都回答同一个问题「这台机器上的数据还完整吗」，与「流程走到哪」无关。
 * 正常时它们一个字都不该占首屏；异常时必须能被一眼看到，所以分组而不是散落。
 */
function healthOf(flow, { loadProblems, staleDrafts, staleLive } = {}) {
  return {
    loadProblems: Array.isArray(loadProblems) ? loadProblems : [],
    auditFailures: flow?.auditFailures ?? {},
    wardFailures: flow?.wardFailures ?? {},
    staleDrafts: staleDrafts ?? {},
    ...(staleLive ? { staleLive } : {}),
  }
}

/**
 * FG-08：健康只在异常时占一行，且必须排在四行结论之后（G19 的未载入例要求它在第 6 行）。
 *
 * 正常流程念「一切正常」是纯噪音——读的人第二次就学会跳过这一行，
 * 等它真的变成异常时也一起被跳过。明细文案仍由 loadProblemLines / auditNoticeLines 原样给出。
 */
function healthLines(health) {
  const problems = health.loadProblems.length
  const audit = Number.isSafeInteger(health.auditFailures?.count) ? health.auditFailures.count : 0
  const ward = Number.isSafeInteger(health.wardFailures?.count) ? health.wardFailures.count : 0
  const drafts = Number.isSafeInteger(health.staleDrafts?.count) ? health.staleDrafts.count : 0
  const parts = []
  if (problems) parts.push('快照未载入 ' + problems)
  if (health.staleLive) parts.push('旧代遗留活记录 ' + health.staleLive.count)
  if (audit) parts.push('审计断行 ' + audit)
  if (ward) parts.push('凭据归档缺失 ' + ward)
  if (drafts) parts.push('崩溃残留 ' + drafts)
  if (!parts.length) return []
  // 不笼统说「数据都还在盘上」：审计断行与凭据归档缺失是写失败，不是「还在盘上」。
  return ['健康：' + parts.join(' · ') + '（逐条明细与处理方式见下方）']
}

/**
 * 结论第一行：在哪、这一关的请求有没有人在等。
 *
 * 两条说的是同一个局面：离开阶段谈门禁、离开门禁谈阶段，都答不出「现在该谁动」。
 * 所以门禁结论作为阶段行的尾段，行首标签仍是「阶段」，首屏不会因此多占一行。
 */
function statusStageLine(flow, options) {
  const { terminal, pause } = options
  let head = '未启动'
  if (flow) {
    if (pause) head = flow.stage + '（' + STAGE_LABEL[flow.stage] + '）第 ' + stageRoundOf(flow) + ' 轮 · 已暂停'
    else if (!isLive(flow)) head = '已结束 · ' + (terminal.kind === 'passed' && terminal.label === STATUS_TERMINAL_LABELS.passed ? TERMINAL_LABEL.done : terminal.label)
    else {
      head = flow.stage + '（' + STAGE_LABEL[flow.stage] + '）第 ' + stageRoundOf(flow) + ' 轮 · '
        + (flow.gateMode === 'auto' ? '自动通过' : '每步确认')
    }
  }
  return '阶段：' + head + ' · ' + statusGateLine(flow, options)
}

/** 结论第二行：谁在等。等待器只在进程内存里，所以「请求还在」与「有人接」必须分开念。 */
function statusGateLine(flow, { pause, gateRequest, waiterLive, autoBlocked }) {
  if (!flow) return '门禁：无（当前会话还没有流程）'
  if (pause) return '门禁：已暂停，恢复只能由用户在工作台点「恢复」'
  if (!isLive(flow)) return '门禁：无（流程已结项）'
  if ((autoBlocked?.items ?? []).length) {
    return '门禁：自动通过被拦下 ' + autoBlocked.items.length + ' 条（原因与动作见下方明细）'
  }
  if (!gateRequest) return '门禁：本阶段还没有请求过门禁'
  if (!gateRequest.endedAt) {
    return waiterLive
      ? '门禁：等用户签收（' + (gateRequest.kind ?? '未知种类') + '，' + (gateRequest.at ?? '时间未知') + ' 起）'
      : '门禁：请求还在，但没有等待器——用户点按钮只会记录决定，不会唤醒 Agent'
  }
  return '门禁：上次请求已收尾（' + (gateRequest.endKind === 'timeout' ? '等满上限超时' : '被中断') + '），门禁仍开着'
}

/**
 * 结论第二、三行：谁在等、下一步做什么。
 *
 * 两行必须成对推导：分成两套分支迟早会出现「在等签收」却让人「去交件」的自相矛盾。
 * 只给一个真实可用出口（判据 4）：写盘异常、暂停、增补轮、当前阻塞与签收优先。
 */
export function statusWaitAndNext(flow, { pause, gateRequest, waiterLive, supplement, autoBlocked }) {
  if (!flow) {
    return { wait: '用户启动流程', next: '调用 flowgate_start 启动四阶段流程（需求分析 → 开发 → 评审 → 测试）。' }
  }
  // 写盘异常优先：状态只存在内存里时，任何「继续开发」的建议都可能是白做。
  if (flow.persistError || flow.persistProblem) {
    return { wait: '状态写盘恢复', next: '先处理下方「状态写盘失败 / 状态超限」明细，确认进度能落盘后再继续本阶段。' }
  }
  if (pause) return { wait: '用户在工作台点「恢复」', next: '恢复后先做：' + pause.resumeHint }
  if (!isLive(flow)) return { wait: '无（流程已结项）', next: '没有可推进的阶段，新任务请调用 flowgate_start。' }
  if (supplement) return { wait: 'S1 增补轮的门禁判定', next: supplementNextStep(flow, supplement) }
  const files = pendingFileBlocker(flow)
  if (files) return { wait: '待补文件的处理结果', next: files.step }
  const autoSteps = Array.isArray(autoBlocked?.nextSteps) ? autoBlocked.nextSteps.filter((step) => step) : []
  if (autoSteps.length) return { wait: '阻塞项处理', next: autoSteps[0] }
  if (flow.stages[flow.stage]?.gate === 'pending' && gateRequest && !gateRequest.endedAt) {
    // 产物已提交过就别再说「去交件」：重复交件会覆盖上一份并白烧一轮。
    // S1 的产物是对齐确认文档，不走 gateArtifactReady（那个判的是 S2/S3/S4 的开发摘要/评审/测试报告）。
    if (flow.stage === 'S1' ? Boolean(flow.doc?.at) : gateArtifactReady(flow)) {
      return waiterLive
        ? { wait: '用户签收', next: '用 flowgate_wait 等这张门禁的决定（本阶段产物已提交，不要重复交件）。' }
        : { wait: '用户签收', next: '产物已提交、门禁仍开着但没有等待器——重新调用 flowgate_wait 接上它，不要重复交件。' }
    }
    return { wait: '本阶段产物', next: resumeHintOf(flow) }
  }
  return { wait: '无', next: resumeHintOf(flow) }
}

/** 结论第四行：有什么待决。没有就明写「无」——空着会让人以为这一行没实现。 */
function statusTodoLine(flow, { autoBlocked, pendingCommands, pendingFiles, visibleAdvisories, alignment }) {
  if (!flow) return '待决：无（当前会话还没有流程）'
  const parts = []
  if ((autoBlocked?.items ?? []).length) parts.push('自动通过阻塞 ' + autoBlocked.items.length + ' 条')
  if (pendingCommands.length) parts.push('待补命令 ' + pendingCommands.length + ' 条（不阻塞门禁）')
  if (pendingFiles.length) parts.push('待补文件 ' + pendingFiles.length + ' 个' + (pendingFileBlocker(flow) ? '' : '（不阻塞当前门禁）'))
  if (visibleAdvisories?.open) parts.push('未处置评审建议 ' + visibleAdvisories.open + ' 条')
  if (!flow.finished && flow.stage === 'S1' && alignment && !alignment.approval) parts.push('S1 对齐确认未批准')
  if (flow.persistError || flow.persistProblem) parts.push('状态写盘异常待处理')
  return '待决：' + (parts.length ? parts.join(' · ') : '无')
}

function cleanupTime(flow) {
  for (const value of [flow.closure?.at, flow.updatedAt, flow.createdAt]) {
    if (typeof value !== 'string') continue
    const timestamp = Date.parse(value)
    if (Number.isFinite(timestamp)) return new Date(timestamp).toISOString()
  }
  return ''
}

const cleanupVersionPolicy = { snapshotVersion: FLOW_SNAPSHOT_VERSION }

function cleanupPreview(service, cwd) {
  const { entries, skipped: unreadable } = listCleanupSnapshots(cwd, cleanupVersionPolicy)
  const candidates = []
  let skipped = unreadable
  const liveIds = new Set([...service.flows.values()].filter(isLive).map(({ id }) => id))
  for (const entry of entries) {
    const kind = classifySnapshotVersion(entry.flow.schemaVersion)
    const old = kind === 'stale'
    const raw = kind === 'current' ? admitSnapshot(entry.flow)?.flow : null
    const flow = old ? entry.flow : raw && repairFlow(raw)
    if (!flow || liveIds.has(flow.id) || (!old && isLive(flow))) {
      skipped++
      continue
    }
    candidates.push({ entry, flow, old, time: cleanupTime(entry.flow) })
  }
  candidates.sort((a, b) => a.time.localeCompare(b.time) || a.flow.id.localeCompare(b.flow.id))
  const times = candidates.filter((candidate) => candidate.time)
  const stats = {
    count: candidates.length,
    bytes: candidates.reduce((sum, candidate) => sum + candidate.entry.bytes, 0),
    earliest: times[0]?.time ?? '',
    latest: times.at(-1)?.time ?? '',
    titles: candidates.slice(0, 10).map(({ flow, old }) => (old ? '【旧代遗留】' : '') + cleanTitleForCleanup(flow.title)),
    staleLiveCount: candidates.filter(({ flow, old }) => old && isLive(flow)).length,
    skipped,
  }
  const digest = createHash('sha256')
    .update(JSON.stringify(candidates.map(({ entry, flow }) => [flow.id, entry.identity])))
    .digest('hex')
  return { candidates, stats, digest }
}

function cleanTitleForCleanup(title) {
  return sanitizeTitle(String(title ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ')) || '未命名流程'
}

function cleanupSummary({ count, bytes, earliest, latest, titles, staleLiveCount, skipped }) {
  const lines = [
    '可清理的流程：' + count + ' 条，共 ' + bytes + ' 字节。其中旧代遗留的进行中流程 ' + staleLiveCount + ' 条。',
    '清单时间范围：' + (earliest || '无') + ' 至 ' + (latest || '无') + '。',
  ]
  for (const [index, title] of titles.entries()) lines.push((index + 1) + '. ' + title)
  if (count > titles.length) lines.push('仅列前 ' + titles.length + ' 条，共 ' + count + ' 条。')
  if (skipped) lines.push('另有 ' + skipped + ' 条记录无法安全确认，予以保留。')
  return lines.join('\n')
}

function cleanupTool() {
  return {
    name: 'flowgate_cleanup',
    description: '预览当前工作区已结束流程与旧代遗留记录的清理清单。向用户展示清单并取得明确确认后，才可传入本次预览返回的 confirmation 删除对应记录。审计流水、命令原始输出、凭据历史与结项证据都随流程一起删除，无法恢复。需要留档请先备份流程库。',
    parameters: {
      type: 'object', properties: { confirmation: { type: 'string', description: '用户确认后填写刚才预览返回的令牌。省略时只预览。' } },
      required: [], additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['preview', 'deleted', 'stale', 'error'] },
          message: { type: 'string' }, count: { type: 'number' }, bytes: { type: 'number' },
          earliest: { type: 'string' }, latest: { type: 'string' },
          staleLiveCount: { type: 'number' }, skipped: { type: 'number' },
          titles: { type: 'array', items: { type: 'string' } }, deleted: { type: 'number' },
          confirmation: { type: 'string' },
        },
        required: ['status', 'message', 'count', 'bytes', 'earliest', 'latest', 'titles', 'staleLiveCount', 'skipped', 'deleted', 'confirmation'],
        additionalProperties: false,
      },
      render(_args, value) { return textOut(value.message) },
    },
    execute(args, exec) {
      const service = SERVICE
      const sessionId = sessionIdOf(exec)
      const header = exec?.agent?.session?.header
      const workspace = header?.cwd
      let stats = { count: 0, bytes: 0, earliest: '', latest: '', titles: [], staleLiveCount: 0, skipped: 0 }
      const result = (status, message, deleted = 0, confirmation = '') => ({ status, message, ...stats, deleted, confirmation })
      if (!sessionId || !service || service.ownerOf(sessionId) !== sessionId || header.delegationDepth > 0
        || typeof workspace !== 'string' || !isAbsolute(workspace)) {
        return result('error', '请在有工作目录的主会话运行清理命令。')
      }
      try {
        const cwd = realpathSync(workspace)
        const { candidates, stats: current, digest } = cleanupPreview(service, cwd)
        stats = current
        const summary = cleanupSummary(stats)
        const hasConfirmation = args?.confirmation !== undefined
        if (!hasConfirmation) {
          service.cleanupPreviews.delete(sessionId)
          if (!stats.count) return result('preview', summary)
          const token = randomUUID()
          service.cleanupPreviews.set(sessionId, { cwd, digest, token })
          return result('preview', summary + '\n请确认以上清单，再调用 flowgate_cleanup，参数为 {"confirmation":"' + token + '"}。', 0, token)
        }
        const previous = service.cleanupPreviews.get(sessionId)
        if (!previous || args.confirmation !== previous.token || previous.cwd !== cwd || previous.digest !== digest) {
          return result('stale', summary + '\n确认与当前清单不匹配。请重新预览并确认。')
        }
        service.cleanupPreviews.delete(sessionId)
        // 证据随流程行一起删（用户拍板）：清理前不再补写，也就没有「补不上就一条都删不掉」这种整批失败。
        const deleted = deleteCleanupSnapshots(cwd, candidates.map(({ entry }) => entry), cleanupVersionPolicy)
        for (const { flow } of candidates) {
          const cached = service.get(flow.sessionId)
          if (cached?.id === flow.id && !isLive(cached)) service.flows.delete(flow.sessionId)
        }
        return result('deleted', summary + '\n已删除 ' + deleted + ' 条流程。它们的审计流水、命令原始输出、凭据历史与结项证据已一并删除。', deleted)
      } catch (error) {
        return result('error', '清理未完成，一条都没有删除。原因：' + error.message + ' 请检查流程库所在磁盘的剩余空间与写入权限，处理好之后再预览一次。', 0)
      }
    },
  }
}

/**
 * 读回一条已结项流程的结项证据。
 *
 * 证据随流程状态一起落盘（见 lib/evidence.js），所以读的时候必须核验指纹：
 * 库里那一份有没有被悄悄改过，是这条证据唯一的凭据。核验不过就照实说，
 * 不重算、不覆盖——重算出来的是「现在的判定」，不是「当时签收的判定」。
 *
 * 这个工具不写文件：要留档就把 evidence 交给 write，让文件守卫去判能不能写。
 * 自己写盘会绕过守卫，等于多出一条不受范围约束的写路径。
 */
function evidenceTool() {
  return {
    name: 'flowgate_evidence',
    description: '读回并核验一条已结项流程的结项证据：验收账本、改动摘要、结项方式与指纹。证据随流程一起删除，需要留档就在清理前读出来另存。',
    parameters: {
      type: 'object',
      properties: {
        flowId: { type: 'string', description: '要读哪条流程的证据。省略时读当前会话这条流程。' },
      },
      required: [], additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['ok', 'missing', 'unverified', 'error'] },
          message: { type: 'string' }, flowId: { type: 'string' }, title: { type: 'string' },
          stage: { type: 'string' }, terminal: { type: 'string' },
          finished: { type: 'boolean' }, cancelled: { type: 'boolean' },
          verified: { type: 'boolean' }, reason: { type: 'string' },
          sha256: { type: 'string' }, bytes: { type: 'number' },
          acceptance: { type: 'object', additionalProperties: true },
          diff: { type: 'object', additionalProperties: true },
          evidence: { type: 'object', additionalProperties: true },
        },
        required: ['status', 'message', 'flowId', 'title', 'stage', 'terminal', 'finished', 'cancelled',
          'verified', 'reason', 'sha256', 'bytes', 'acceptance', 'diff', 'evidence'],
        additionalProperties: false,
      },
      render(_args, value) { return textOut(value.message) },
    },
    execute(args, exec) {
      const service = SERVICE
      const sessionId = sessionIdOf(exec)
      const workspace = exec?.agent?.session?.header?.cwd
      const blank = (status, message, extra = {}) => ({
        status, message, flowId: '', title: '', stage: '', terminal: '',
        finished: false, cancelled: false, verified: false, reason: '',
        sha256: '', bytes: 0, acceptance: {}, diff: {}, evidence: {}, ...extra,
      })
      if (!sessionId || !service || typeof workspace !== 'string' || !isAbsolute(workspace)) {
        return blank('error', '请在有工作目录的会话里读取结项证据。')
      }
      const wanted = typeof args?.flowId === 'string' ? args.flowId.trim() : ''
      try {
        const cwd = realpathSync(workspace)
        service.hydrate(cwd)
        let flow = null
        if (wanted) {
          // 按 id 读时一律回库：内存里只留活流程，已结项的流程重启后不再载入。
          flow = readSnapshot(cwd, wanted)
        } else {
          const viaParent = parentLinkOf(service, exec)
          flow = viaParent ? service.get(viaParent.owner) : service.get(sessionId)
        }
        if (!flow) {
          return blank('missing', wanted
            ? '这个工作区里没有流程 ' + wanted + '。它可能已被清理——清理会连同结项证据一起删除。'
            : '当前会话没有流程。要读某条具体流程，请传 flowId。')
        }
        const outcome = terminalEvidenceOf(flow)
        const identity = { flowId: flow.id, title: flow.title ?? '', stage: flow.stage ?? '', finished: flow.finished === true, cancelled: flow.cancelled === true }
        if (!outcome.ok) {
          return blank('unverified', '流程「' + (flow.title || flow.id) + '」没有可核验的结项证据：' + outcome.reason, { ...identity, reason: outcome.reason })
        }
        const data = outcome.data
        // 核验返回的 data 已经剥掉 sha256 / bytes：指纹本身不参与指纹计算。要展示它们，回原始那份取。
        const raw = flow.terminalEvidence
        const counts = data.acceptance?.counts ?? {}
        const diff = data.diff ?? {}
        const lines = [
          '流程「' + (data.title || flow.title || flow.id) + '」的结项证据，指纹已核验：',
          '结项方式：' + (data.terminal?.kind ?? '未知') + (data.terminal?.at ? '，' + data.terminal.at : ''),
          '验收：共 ' + (counts.total ?? 0) + ' 条，通过 ' + (counts.pass ?? 0) + '，失败 ' + (counts.fail ?? 0)
            + '，未覆盖 ' + (counts.uncovered ?? 0) + (counts.excluded ? '，排除 ' + counts.excluded : ''),
          '改动：' + (Array.isArray(diff.files) ? diff.files.length : 0) + ' 个文件，+' + (diff.added ?? 0) + ' −' + (diff.removed ?? 0)
            + (diff.diffTruncated ? '（摘要已截断）' : ''),
          ...(data.review?.open > 0 ? ['评审建议未处置 ' + data.review.open + ' 条，明细见结项证据。'
            + (data.review.omitted ? '明细另有 ' + data.review.omitted + ' 条未收录。' : '')] : []),
          ...(data.closure?.overrides ? ['评审越过：' + reviewOverrideSentence(data.closure.overrides)] : []),
          '指纹：' + String(raw.sha256).slice(0, 16) + '…，共 ' + raw.bytes + ' 字节',
          '要留档就把 evidence 原样交给 write 存成文件；它是这份证据的唯一副本。',
        ]
        return {
          status: 'ok', message: lines.join('\n'),
          flowId: data.flowId, title: data.title ?? '', stage: data.stage ?? '',
          terminal: data.terminal?.kind ?? '', finished: flow.finished === true, cancelled: flow.cancelled === true,
          verified: true, reason: '', sha256: raw.sha256, bytes: raw.bytes,
          acceptance: data.acceptance ?? {}, diff, evidence: raw,
        }
      } catch (error) {
        return blank('error', '读取结项证据失败：' + String(error?.message ?? error))
      }
    },
  }
}
// 输出 schema 只用宿主接受的那套子集：additionalProperties 只能是布尔，写成
// `{ type: 'number' }` 会让注册整个失败（G43，检查在 scripts/verify-tool-schema.mjs）。
/**
 * 这次调用真正属于哪条流程（R8）。
 *
 * 「这个会话属于哪条流程」原来有两份答案：守卫走 flowForSession（认祖先链），
 * 而所有 flowgate_* 工具只认 sessionId（service.require）。于是同一个子会话
 * 越界写被守卫拒绝、问 flowgate_status 却被回答「你没有流程」——两句话互相矛盾，
 * Agent 只能猜自己到底受不受约束。
 *
 * 归属的事实只有两个来源，都不由调用方声明：
 * 1. childOwner 登记表：插件自己 spawn 的只读子代理，激活时登记、释放时删除；
 * 2. 宿主会话注册表：flowForSession 沿 header 的父链找，结论来自宿主填的字段。
 * 两者的优先级写在 flowForSession 里（先 ownerOf，再 header 父链）。
 */
function flowForExec(service, exec) {
  const sessionId = sessionIdOf(exec)
  if (sessionId) {
    // 登记表优先：它随激活/释放变化，且由插件自己写，调用方改不了。
    const owner = service.ownerOf(sessionId)
    if (owner !== sessionId) {
      const flow = service.get(owner)
      return flow && isLive(flow) ? flow : null
    }
  }
  const header = exec?.agent?.session?.header
  return header ? service.flowForSession(header) : null
}

/**
 * 这个会话是不是在替父会话干活（R8）：是就返回 { sessionId, owner }，否则 null。
 *
 * 判据是「查到的流程属于别人」，不是 header 自报：插件 spawn 的子代理靠登记表，
 * 宿主 spawn 的子代理靠父链，两条都会落成同一个事实——流程的 sessionId 不是我的。
 */
function parentLinkOf(service, exec) {
  const sessionId = sessionIdOf(exec)
  if (!sessionId) return null
  const flow = flowForExec(service, exec)
  if (!flow || flow.sessionId === sessionId) return null
  return { sessionId, owner: flow.sessionId }
}

/**
 * 只许流程的主人调用（R8）：start / cancel 这类改身份的动作不接受子代理代办。
 *
 * 子代理的生命周期比流程短得多：它退出之后这条流程仍要有人管，而门禁、冻结的 scope
 * 与验收账本都还挂在那里。让子代理开流程等于留下一份没人认领的授权。
 */
function requireOwnSession(service, exec) {
  const link = parentLinkOf(service, exec)
  if (!link) return
  throw new Error(
    '这个会话是子代理（' + link.sessionId + '），属于流程 ' + link.owner + '：这类动作只能由流程的主人调用。' +
    '流程身份挂在主会话上，子代理退出后没人接管它——所以启动、放弃、暂停都要回主会话做；' +
    '子代理能做的只有读状态与推进当前阶段。',
  )
}

/** 工具入口统一取流程：拿到不属于自己的流程就当场说清，别让调用方去猜。 */
/**
 * 判断类入口的共用前闸：库读不了时说「读不到」，不许说成「没有流程」。
 *
 * 两句话指向两条完全相反的出路——前者去修那个目录或改 DSH_FLOWGATE_HOME，后者去重新开工。
 * 各入口各写一句，用户就会在不同工具上得到互相矛盾的答案；所以只留这一份。
 */
function requireStorageReadable(service, cwd) {
  const failure = typeof cwd === 'string' && cwd
    ? (service.loadProblemsFor(cwd) ?? []).find((item) => item?.reason === 'read-error')
    : null
  if (!failure) return
  throw new Error('流程库现在读不了，所以确认不了这个会话有没有流程——不是「没有流程」：' + failure.message)
}

function requireFlowFor(service, exec) {
  const sessionId = sessionIdOf(exec)
  // 自己的流程优先，且结束态也照原样返回：调用方随后的 requireRunning 会说清
  // 「流程已放弃 / 已结束」，而「你还没有流程」是另一件事——把前者说成后者，
  // Agent 会重新 flowgate_start，在一份已经结项的账本旁边另开一条。
  const own = sessionId ? service.get(sessionId) : null
  if (own) return own
  const flow = flowForExec(service, exec)
  if (flow) return flow
  requireStorageReadable(service, exec?.agent?.session?.header?.cwd)
  const owner = sessionId ? service.ownerOf(sessionId) : sessionId
  throw new Error(owner && owner !== sessionId
    ? '这个会话所属的流程（' + owner + '）已经结束或不存在：流程身份挂在主会话上，子代理不能替它推进。回到主会话调用，或让它重新用 flowgate_start 启动一条。'
    : '当前会话还没有流程。先调用 flowgate_start 启动四阶段流程。')
}

/**
 * 这个 header 自称是子代理，却凑不出可核实的归属（R8）。
 *
 * origin / parentSession / delegationDepth 三项是宿主填的。缺任何一项，flowForSession
 * 只能当作「没有父流程」——而「没有父流程」的语义是完全自由。于是「少填一项」
 * 就成了拿到全部权限的路径，比越界写省事得多。
 *
 * 判据只有一条：header 有没有任何子会话迹象。三项齐全的交给 flowForSession
 * （父流程结束、父会话没流程、循环引用都在那里判），普通会话（三项全无）照样放行——
 * 那是 G07：同一目录里另开一个会话是正常用法，按目录硬拒只会误伤别人。
 */
function attributionProblemOf(header) {
  if (!header) return null
  const parent = header.parentSession
  const depth = header.delegationDepth
  const complete = header.origin === 'subagent'
    && typeof parent === 'string' && parent !== ''
    && Number.isSafeInteger(depth) && depth > 0
  if (complete) return null
  const claimsChild = header.origin === 'subagent'
    || (typeof parent === 'string' && parent !== '')
    || parent != null
    || (depth != null && depth !== 0)
  if (!claimsChild) return null
  return [
    '无法确认这个会话属于哪条流程，已按最严处理拒绝本次调用：',
    '这个会话的 header 声称自己是子代理，但 origin / parentSession / delegationDepth 没有凑齐' +
      '（origin 必须是 subagent、parentSession 必须是非空会话 ID、delegationDepth 必须是正整数），' +
      '所以查不到它继承的是哪条流程的 scope。',
    '归属无法确认时不能放行：放行等于给一个身份不明的会话全部权限，而且账本上什么都看不出来。',
    '两条出路：让宿主按协议补全这三项（它本来就是宿主填的）；如果这个会话根本不属于任何流程，' +
      '去掉这三项再调用——普通会话不受流程约束。',
  ].join('\n')
}
const STATUS_TERMINAL_LABELS = {
  none: '未启动',
  pending: '进行中',
  passed: '全部验收通过',
  skipped: '跳过验收门禁',
  accepted_with_gaps: '带缺口结束',
  timed_out: '门禁等待超时',
  cancelled: TERMINAL_LABEL.cancelled,
  finished: '流程已结束（结束方式未记录）',
}
const POINT_COUNT_KEYS = ['total', 'pass', 'fail', 'uncovered', 'excluded']
const ACCEPTANCE_COUNT_KEYS = [...POINT_COUNT_KEYS, 'pending']

function terminalCountsSchema(keys) {
  return {
    type: 'object',
    properties: Object.fromEntries(keys.map((key) => [key, { type: 'number' }])),
    required: keys,
    additionalProperties: false,
  }
}

function recordedTerminalCounts(counts, keys) {
  if (!keys.every((key) => Number.isSafeInteger(counts?.[key]) && counts[key] >= 0)) return undefined
  if (counts.total !== keys.filter((key) => key !== 'total').reduce((sum, key) => sum + counts[key], 0)) return undefined
  return Object.fromEntries(keys.map((key) => [key, counts[key]]))
}

function statusTerminalOf(flow) {
  if (!flow) return { kind: 'none', label: STATUS_TERMINAL_LABELS.none }
  if (isLive(flow)) return { kind: 'pending', label: STATUS_TERMINAL_LABELS.pending }

  // 预判 closureDecision 只供签收前使用。这里先确认流程已结束，计数仅从核验过的归档读取。
  const outcome = terminalEvidenceOf(flow)
  const evidence = outcome.ok ? outcome.data : null
  const closure = flow.closure
  const kindRecorded = flow.cancelled === true ? 'cancelled'
    : evidence?.terminal?.kind ?? closure?.kind
  const kind = kindRecorded !== 'none' && kindRecorded !== 'pending' && Object.hasOwn(STATUS_TERMINAL_LABELS, kindRecorded)
    ? kindRecorded : 'finished'
  const at = evidence?.terminal?.at ?? (flow.cancelled === true ? flow.cancelledAt : closure?.at ?? flow.stages?.[flow.stage]?.decidedAt)
  const counts = recordedTerminalCounts(evidence?.acceptance?.counts, ACCEPTANCE_COUNT_KEYS)
  const pointCounts = recordedTerminalCounts(evidence?.points?.pointCounts, POINT_COUNT_KEYS)
  return {
    kind,
    label: kind === 'passed' && reviewOverridesOf(flow) ? '验收通过（评审有越过记录）' : STATUS_TERMINAL_LABELS[kind],
    ...(typeof at === 'string' && at ? { at } : {}),
    ...(counts ? { counts } : {}),
    ...(pointCounts ? { pointCounts } : {}),
  }
}

function statusTool(scoped) {
  return {
    name: 'flowgate_status',
    description: [
      '读取当前会话的四阶段流程状态：阶段、门禁、预设档位、冻结的 scope、评审/测试进度。',
      '每次接手任务、或被门禁拒绝后，先调用它确认自己处于哪个阶段。',
    ].join(''),
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
    output: {
      schema: {
        type: 'object',
        properties: {
          active: { type: 'boolean' },
          stage: { type: 'string' },
          stageLabel: { type: 'string' },
          finished: { type: 'boolean' },
          candidates: {
            type: 'object',
            description: 'S1 仓库候选命令全表，候选本身不授予执行权限。',
            properties: {
              total: { type: 'number' },
              items: { type: 'array', items: {
                type: 'object',
                properties: { command: { type: 'string' }, from: { type: 'string' }, body: { type: 'string' } },
                required: ['command', 'from', 'body'],
                additionalProperties: false,
              } },
            },
            required: ['total', 'items'],
            additionalProperties: false,
          },
          terminal: {
            type: 'object',
            description: '当前会话的结项状态：none 表示无可读流程，pending 表示流程仍活动。计数仅在可核验的结项证据实际记录时提供。',
            properties: {
              kind: { type: 'string', enum: Object.keys(STATUS_TERMINAL_LABELS) },
              at: { type: 'string', description: '已记录的结项时间。' },
              label: { type: 'string' },
              counts: terminalCountsSchema(ACCEPTANCE_COUNT_KEYS),
              pointCounts: terminalCountsSchema(POINT_COUNT_KEYS),
            },
            required: ['kind', 'label'],
            additionalProperties: false,
          },
          preset: { type: 'string' },
          scopeFrozen: { type: 'boolean' },
          skippedCount: { type: 'number' },
          rollbacks: {
            type: 'object',
            properties: {
              total: { type: 'number', description: '本流程被退回的总次数（只增不减，流程结束后仍保留）。' },
              byTrigger: {
                type: 'object',
                additionalProperties: true,
                description: '按发起方分的退回次数：user / review / test / upgrade / command-denied。要算「评审侧退回占比」看这一项。',
              },
              byReason: {
                type: 'object',
                additionalProperties: true,
                description: '按原因分的退回次数：user / test-rejected / review-rejected / upgrade-after-review / upgrade-scope-overflow / scope-commands-missing。',
              },
              skipped: { type: 'number', description: '被幂等拦下的重复退回次数（10 秒内同目标同原因，状态没动）。' },
              last: {
                type: 'object',
                properties: {
                  id: { type: 'string', description: '退回单编号，如 RB-3，与审计流水里的 flow.rollback 事件一一对应。' },
                  at: { type: 'string' },
                  from: { type: 'string', description: '退回前所在阶段。' },
                  requestedTo: { type: 'string', description: '调用方要求的阶段；连退改道时与 to 不同。' },
                  to: { type: 'string', description: '实际退到的阶段。' },
                  trigger: { type: 'string', description: '谁发起的这次退回。' },
                  reason: { type: 'string', description: '为什么退回。' },
                  note: { type: 'string', description: '一句话说明（截断 200 字）。' },
                  evidence: { type: 'array', items: { type: 'string' }, description: '依据：被拒命令原文、阻塞发现、未通过的验收项。' },
                  redirected: { type: 'boolean', description: '是否因连续退回上限改道回 S1。' },
                },
                required: [],
                additionalProperties: false,
              },
              log: { type: 'array', items: { type: 'object' }, description: '最近 20 张退回单，形状同 last。' },
            },
            required: ['total', 'byTrigger', 'byReason', 'skipped', 'last', 'log'],
            additionalProperties: false,
            description: '回退累计账：回答「这条流程被退回几次、每次是谁为什么、依据什么」。',
          },
          blocks: {
            type: 'object',
            properties: {
              total: { type: 'number', description: '本流程交件被拦的总次数（只增不减，交件成功也不清，流程结束后仍保留）。与 rollbacks 分开：被拦不换阶段。' },
              byStage: {
                type: 'object',
                additionalProperties: true,
                description: '按阶段分的被拦次数：S1 / S2 / S3 / S4。',
              },
              byKind: {
                type: 'object',
                additionalProperties: true,
                description: '按产物分的被拦次数：align / dev-summary / review / test。',
              },
              byDecision: {
                type: 'object',
                additionalProperties: true,
                description: '按决定方式分的被拦次数：needs-revision（要求补证据后重提）/ halt（自动模式拦下）。',
              },
              last: {
                type: 'object',
                properties: {
                  id: { type: 'string', description: '被拦单编号，如 BL-2。' },
                  at: { type: 'string' },
                  stage: { type: 'string', description: '在哪一关被拦下。' },
                  round: { type: 'number', description: '该阶段当时的轮次。' },
                  kind: { type: 'string', description: '被拦的是哪一份产物。' },
                  decision: { type: 'string', description: 'needs-revision / halt。' },
                  reasons: { type: 'number', description: '拦了几条原因。' },
                  first: { type: 'string', description: '第一条原因（截断 200 字）。' },
                },
                required: [],
                additionalProperties: false,
              },
              log: { type: 'array', items: { type: 'object' }, description: '最近 20 条被拦明细，形状同 last。' },
            },
            required: ['total', 'byStage', 'byKind', 'byDecision', 'last', 'log'],
            additionalProperties: false,
            description: '交件被拦账：回答「这条流程交件被打回几次、在哪一关、哪一份产物、为什么」。',
          },
          cwd: { type: 'string', description: '流程根目录的绝对路径（没有流程时是当前会话绑定目录）。scope、证据与 .dsh-flowgate 数据都落在这里。' },
          summary: { type: 'string' },
          alignment: ALIGNMENT_SCHEMA,
          viaParent: {
            type: 'object',
            properties: { sessionId: { type: 'string' }, owner: { type: 'string' } },
            required: ['sessionId', 'owner'],
            additionalProperties: false,
            description: '这个会话是子代理：读到的状态属于 owner 那条流程。流程身份挂在主会话上，推进仍要回主会话。',
          },
          pausedAt: { type: 'string' },
          resumeHint: { type: 'string' },
          resumeAction: { type: 'string' },
          pauseReason: { type: 'string', description: '为什么暂停：user（用户主动）、storage（状态写盘失败）、ask-timeout（追问等到上限没有回应）或 open-question（用户对同一项两次说「先不定」）。storage 要先确认存储可用再恢复；ask-timeout 与 open-question 恢复后 Agent 会把那道题重新问一遍。' },
          persistError: {
            type: 'object',
            properties: {
              at: { type: 'string', description: '失败时间（ISO 时间戳）。' },
              message: { type: 'string', description: '原始报错（截断 200 字）。' },
              code: { type: 'string', description: 'storage-busy（稍等可重试）或 storage-conflict（必须重新载入）。' },
            },
            required: [],
            additionalProperties: false,
            description: '最近一次写盘失败。非空表示当前进度只存在内存里，重启 DSH 会退回上一次成功保存的状态。',
          },
          persistProblem: {
            type: 'object',
            properties: {
              at: { type: 'string' },
              kind: { type: 'string' },
              bytes: { type: 'number' },
              limit: { type: 'number' },
              message: { type: 'string' },
            },
            required: [],
            additionalProperties: false,
            description: '状态超限、本次没有写盘。与 persistError 一样属于「进度可能丢」。',
          },
          version: { type: 'string' },
          moduleRevision: { type: 'string' },
          diskModuleRevision: { type: 'string' },
          runtimeStatus: { type: 'string' },
          clientRevision: { type: 'string' },
          clientStatus: { type: 'string' },
          staleModules: { type: 'array', items: { type: 'string' } },
          pointAudit: POINT_AUDIT_SCHEMA,
          reviewAdvisories: { type: 'object', description: '评审建议及处置状态，含未处置缺陷数（openDefects）和当前待核实轻微缺陷数（needsEvidence）。' },
          reviewOverrides: { type: 'object', description: '本轮评审的跳过或风险签收记录。' },
          returnedReviewAdvisories: { type: 'object', description: '退回开发时保留的非阻塞评审建议。' },
          pendingCommands: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                command: { type: 'string' },
                selectionKey: { type: 'string', description: '用于 flowgate_commands 选择具体条目。' },
                dir: { description: '执行目录，点号是流程根目录。旧记录可能缺失目录。' },
                stage: { type: 'string', description: '命令被拒时的阶段。' },
                canSupplement: { type: 'boolean' },
                supplementConsequence: { type: 'string' },
                declineConsequence: { type: 'string' },
              },
              required: ['command', 'selectionKey', 'canSupplement', 'supplementConsequence', 'declineConsequence'],
            },
            description: '与工作台一致的待补命令。命令仍被拒绝，两种门禁模式均可按当前阶段规则推进。',
          },
          declinedCommands: {
            type: 'array',
            description: '已明确不补且仍被拒绝的命令，以及直接关联的验收项。验收结果以实际证据为准。',
            items: {
              type: 'object',
              properties: {
                command: { type: 'string' },
                dir: { type: 'string', description: '执行目录无法核对时为空串。' },
                stage: { type: 'string', description: '命令被拒时的阶段。' },
                selectionKey: { type: 'string', description: '用于核对同一条拒绝记录。' },
                uncoveredAcs: { type: 'array', items: { type: 'string' }, description: '与该拒绝直接关联的验收项编号。以实际证据判断覆盖。' },
              },
              required: ['command', 'dir', 'stage', 'selectionKey', 'uncoveredAcs'],
              additionalProperties: false,
            },
          },
          pendingFiles: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                path: { type: 'string', description: '相对流程根目录的文件路径。' },
                stage: { type: 'string', description: '文件写入被拒时的阶段。' },
                selectionKey: { type: 'string', description: '用于 flowgate_files 的选择值。' },
                request: {
                  type: 'object',
                  description: '已登记的补录申请。没有申请时省略。',
                  properties: {
                    by: { type: 'string', description: '申请方。' },
                    at: { type: 'string', description: '申请登记时间。' },
                  },
                },
              },
              required: ['path', 'selectionKey'],
            },
            description: '被拒后仍待处理的文件，每项带 selectionKey，可用于 flowgate_files。',
          },
          waiting: {
            type: 'object',
            properties: {
              gateId: { type: 'string', description: '这次等待的门禁 id（落盘的请求记录里读回，重启后仍然读得到）。' },
              kind: { type: 'string', description: '等待的种类：doc（S1 对齐确认的等待通道）/ gate（阶段门禁）/ answer（追问卡片）。' },
              since: { type: 'string', description: '这次等待开始的时间（ISO 时间戳）。' },
            },
            required: [],
            additionalProperties: false,
            description: '当前还没收尾的门禁等待请求（从落盘记录读回，宿主重启后仍读得到）。空对象表示门禁没在等，或这次等待已经收尾：这时用户点按钮只会记录决定，不会唤醒你。',
          },
          testPlan: {
            type: 'array', description: 'S4 启用测试方向的稳定要点 ID，用于手工交件。',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' }, name: { type: 'string' },
                // 'scope' = 由本次冻结 scope 的验收标准派生；缺省 = 内置或用户自建方向。
                source: { type: 'string', description: '方向来源：scope 表示派生自本次验收标准，缺省表示内置或自定义。' },
                pointPlan: {
                  type: 'array', items: {
                    type: 'object', properties: { id: { type: 'string' }, point: { type: 'string' } },
                    required: ['id', 'point'], additionalProperties: false,
                  },
                },
              },
              required: ['id', 'name', 'pointPlan'], additionalProperties: false,
            },
          },
          // 这一关为什么没自动通过：与 view.autoBlocked 同一个字段。回执里已经逐条给了
          // 动作，status 不给就变成「Agent 被中断后只剩散文可读」。
          autoBlocked: {
            type: 'object',
            properties: {
              stage: { type: 'string', description: '判定发生在哪个阶段。' },
              round: { type: 'number', description: '该阶段第几轮。' },
              items: { type: 'array', items: { type: 'string' }, description: '这一关没有自动通过的原因，逐条。' },
              nextSteps: { type: 'array', items: { type: 'string' }, description: '与 items 同序同长：每条原因对应的下一步动作。' },
            },
            required: ['stage', 'items', 'nextSteps'],
            additionalProperties: false,
            description: '这一关没有自动通过的原因与对应动作（stage 与轮次已校验）。缺这个键表示这一关没有阻塞。',
          },
          // FG-08：需求原文折叠到这里。摘要是状态回执，brief 是输入——原文只在这个子对象里出现一次。
          brief: {
            type: 'object',
            properties: {
              title: { type: 'string', description: '需求标题（摘要里念的就是这一句）。' },
              text: { type: 'string', description: '需求原文全文。' },
            },
            required: ['title', 'text'],
            additionalProperties: false,
            description: '需求原文（输入），不是状态。摘要只念标题，全文在这里；没有流程时缺这个键。',
          },
          // FG-08：诊断与流程阶段无关，正常时不占首屏。
          health: {
            type: 'object',
            properties: {
              staleLive: {
                type: 'object',
                properties: { count: { type: 'number' }, ids: { type: 'array', items: { type: 'string' } }, blocking: { type: 'boolean', const: false }, message: { type: 'string' } },
                required: ['count', 'ids', 'blocking', 'message'],
                additionalProperties: false,
              },
              loadProblems: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    file: { type: 'string' },
                    bytes: { type: 'number' },
                    from: { type: 'number' },
                    limit: { type: 'number' },
                    reason: { type: 'string' },
                    message: { type: 'string' },
                  },
                  required: ['file', 'reason', 'message'],
                  additionalProperties: true, // G79：新增诊断明细不应使整份状态回执失效。
                },
                description: '冷恢复时被跳过的快照。非空表示有流程没载入：它们没有消失，只是这次没读进来——不要当成「用户没启动过流程」。',
              },
              auditFailures: {
                type: 'object',
                properties: {
                  count: { type: 'number' },
                  lastAt: { type: 'string' },
                  message: { type: 'string' },
                },
                required: [],
                additionalProperties: false,
                description: '独立审计事件写入失败的累计记录。非空表示流水有缺口。门禁等事务事件写入失败时，相关状态变更也会回滚。',
              },
              wardFailures: {
                type: 'object',
                properties: {
                  count: { type: 'number' },
                  lastAt: { type: 'string' },
                  message: { type: 'string' },
                  action: { type: 'string' },
                },
                required: [],
                additionalProperties: false,
                description: '托管凭据归档失败的累计记录。非空表示有一版凭据没有留在历史表里；已发出的授权不受影响，但这一段历史缺了一行。',
              },
              staleDrafts: {
                type: 'object',
                properties: {
                  at: { type: 'string' },
                  count: { type: 'number' },
                  files: { type: 'array', items: { type: 'string' } },
                },
                required: [],
                additionalProperties: false,
                description: '这次加载工作区时清理掉的崩溃残留草稿（.dsh-flowgate/tmp 下超过 1 小时的临时文件）。空对象表示没有残留。',
              },
            },
            required: ['loadProblems', 'auditFailures', 'wardFailures', 'staleDrafts'],
            additionalProperties: false,
            description: '诊断分组：快照未载入、审计断行、凭据归档失败、崩溃残留。没有流程时也照样给。',
          },
        },
        required: ['active', 'stage', 'stageLabel', 'finished', 'terminal', 'alignment', 'preset', 'scopeFrozen', 'skippedCount', 'rollbacks', 'blocks', 'cwd', 'summary', 'waiting', 'health', 'pendingCommands', 'declinedCommands', ...STATUS_RUNTIME_KEYS],
        additionalProperties: false,
      },
      render(_args, value) {
        return textOut(value.summary)
      },
    },
    async execute(_args, exec) {
      const root = await flowRootOf(scoped, exec)
      const { sessionId, cwd } = root
      SERVICE.hydrate(cwd)
      // R8：子会话看父流程的状态，而不是被回答「你没有流程」。
      // 归属与守卫走同一个判定（parentLinkOf → flowForExec），所以「越界写被拒」
      // 与「状态说没流程」不会同时成立——那是同一个事实的两份答案。
      // 主会话这一支仍按自己的 sessionId 取：已结束的流程必须还能读到（念「已结项」），
      // 而 flowForExec 只返回活流程，直接拿它会把结项后的状态说成「没有流程」。
      const viaParent = parentLinkOf(SERVICE, exec)
      const flow = viaParent ? SERVICE.get(viaParent.owner) : SERVICE.get(sessionId)
      const terminal = statusTerminalOf(flow)
      const alignment = alignmentOf(flow)
      const workspace = SERVICE.workspaceOf(cwd)
      // 没载入的快照在任何分支都要能看见：恰恰是没有流程时最容易被误判成「从没启动过」。
      const loadProblems = SERVICE.loadProblemsFor(cwd)
      const readFailed = loadProblems.some(({ reason }) => reason === 'read-error')
      const occupancy = readFailed ? null : SERVICE.directoryOccupancy(cwd)
      const staleLive = occupancy?.staleLive
      const blocker = occupancy?.blockers[0]?.flow
      // 草稿箱清理结果：崩溃残留不是错误，但必须让人知道「这里曾经崩过、我替你清了」。
      const staleDrafts = SERVICE.draftSweepFor(cwd) ?? {}
      if (!flow) {
        // G38：没有流程也要念出版本——Agent 接手任务的第一件事就是确认验的是哪一版。
        const host = hostState(moduleRevisions())
        const fields = runtimeFields(packageVersion(), host, { status: 'absent', clientRevision: '', expectedClientRevision: '', reason: '', expired: false })
        let noFlowWaitAndNext = statusWaitAndNext(null, {})
        if (blocker?.snapshotKind) {
          noFlowWaitAndNext = { wait: '未载入的快照占用目录', next: snapshotBlockAdvice(blocker) }
        } else if (blocker) {
          noFlowWaitAndNext = { wait: '已有流程占用目录', next: '请先在归属会话结束或放弃已有流程。' }
        } else if (readFailed) {
          noFlowWaitAndNext = { wait: '流程库无法读取', next: '请按下方诊断恢复流程库访问，再启动新流程。' }
        } else if (staleLive) {
          noFlowWaitAndNext = { wait: '当前会话无流程', next: '旧代遗留记录不占用目录。可以启动新流程，或用 flowgate_cleanup 预览清理。' }
        }
        const health = healthOf(null, { loadProblems, staleDrafts, staleLive })
        return {
          active: false,
          cwd: root.cwd,
          stage: '-',
          stageLabel: '未启动',
          finished: false,
          terminal,
          alignment: null,
          preset: '-',
          scopeFrozen: false,
          skippedCount: 0,
          // 没有流程时也给一个空账：字段缺一块会让读它的客户端各自猜默认值。
          rollbacks: emptyRollbacks(),
          // 没有流程时也要给空账：schema 把 blocks 列进 required，缺一块整条 flowgate_status 会被宿主判成非法输出。
          blocks: emptyBlocks(),
          pendingCommands: [],
          declinedCommands: [],
          // G38：没有流程时 summary 首行也必须念出运行版本——接手任务的那一刻往往还没启动流程。
          // FG-08：没有流程也要结论先行，四行标签与有流程时一致，读的人不用换一套读法。
          summary: [
            describeRuntime(fields).split('\n')[0],
            statusStageLine(null, {}),
            '在等：' + noFlowWaitAndNext.wait,
            '下一步：' + noFlowWaitAndNext.next,
            loadProblems.length
              ? '待决：未载入快照 ' + loadProblems.length + ' 个'
              : statusTodoLine(null, {}),
            ...healthLines(health),
            ...describeRuntime(fields).split('\n').slice(1),
            ...loadProblemLines(loadProblems),
            ...(staleLive ? [staleLive.message] : []),
            ...auditNoticeLines(null, staleDrafts),
            blocker?.snapshotKind ? '约束当前：目录被未载入的流程记录占用'
              : blocker ? '约束当前：目录有进行中的流程'
                : readFailed ? '约束当前：流程库无法读取，无法确认目录占用'
                  : '约束当前：已解除（当前会话无流程）',
            '流程根目录（会话绑定）：' + root.cwd,
            ...(loadProblems.length ? [] : ['当前会话还没有流程。']),
          ].join('\n'),
          waiting: {},
          // 没有流程也给 health，方便客户端显示存储诊断。
          // 工具输出的存储诊断集中在 health。
          health,
          ...pickRuntime(fields),
        }
      }
      const runtimeInfo = runtimeOf(flow)
      // 等待器只在进程内存里：重启后必然为空，所以「有没有等待器」和「有没有请求记录」要分开念。
      const gateRequest = gateRequestOf(flow.stages[flow.stage])
      // waiting 说的是「门禁还开着、这次请求也没收尾」，不是「内存里有等待器」：
      // 等待器只在进程内存里，重启后必然为空，而那时恰恰是 Agent 最需要这份信息的时候。
      // 有没有活体等待器由 summary 那行分开念。
      const waiting = !flow.finished && flow.stages[flow.stage]?.gate === 'pending' && gateRequest && !gateRequest.endedAt
        ? { gateId: gateRequest.id ?? '', kind: gateRequest.kind ?? '', since: gateRequest.at ?? '' }
        : {}
      // R14：不再给 resumeAction。这个字段唯一的用途是告诉 Agent「去调哪个工具恢复」，
      // 而那条路已经封了；留着它只会让 Agent 照着调用一个必然失败的工具。
      const pause = flow.pausedAt ? { pausedAt: flow.pausedAt, resumeHint: flow.resumeHint ?? resumeHintOf(flow) } : null
      const scopeFrozen = isLive(flow) && flow.scope.frozen === true
      // R3：与界面读同一个判据。Agent 与用户看到的阻塞项清单必须是同一份——
      // 各读各的字段，就会出现「工具说这一关没自动通过、界面说等待已中断」。
      const autoBlocked = autoBlockedOf(flow)
      const releaseReason = { cancelled: '流程已放弃', timeout: '门禁等待超时', reopened: '返回需求分析重新审批', finished: '流程已结项' }[flow.scopeReleaseReason]
        ?? '范围尚未批准'
      const s1Profile = flow.stage === 'S1' && !flow.finished ? projectProfile(flow.cwd) : null
      const candidates = s1Profile ? allCommandCandidates(s1Profile) : null
      // FG-08：结论要用的待决项先算出来——四行结论必须能当场念出「有什么待决」。
      const pendingCommands = pendingCommandsOf(flow)
      const declinedCommands = declinedCommandStatusOf(flow)
      const pendingFiles = pendingFileList(flow)
      const reviewAdvisories = reviewAdvisoriesOf(flow)
      const reviewOverrides = reviewOverridesOf(flow)
      const returnedReviewAdvisories = flow.stage === 'S2' ? flow.stages.S2.reviewAdvisories : null
      const visibleAdvisories = returnedReviewAdvisories ?? reviewAdvisories
      const supplement = supplementView(flow)
      const brief = briefView(flow)
      // 活体等待器只在进程内存里：重启后必然为空，所以它与「有没有请求记录」要分开念。
      const waiterLive = Boolean(waiting.gateId && SERVICE.gates.hasWaiter(viaParent?.owner ?? sessionId, waiting.kind))
      const health = healthOf(flow, { loadProblems, staleDrafts, staleLive })
      const runtimeLines = describeRuntime(runtimeInfo).split('\n')
      // 在等 / 下一步成对推导：两行分开写分支迟早会互相矛盾。
      const waitAndNext = statusWaitAndNext(flow, {
        pause, gateRequest, waiterLive, supplement, autoBlocked,
      })
      const lines = [
        // G38：任何分支的第一行都是运行版本。暂停、写盘失败这些一律排在它后面。
        // 宿主 mismatch 时首行已带「验证结论不可用」，未重新盖章的模块清单挪到健康行之后，
        // 免得它把前五行结论顶下去（describeRuntime 自带换行，直接摊开会打散固定四行）。
        runtimeLines[0],
        // FG-08：结论先行——四行固定标签回答「在哪（含门禁）、谁在等、下一步做什么、有什么待决」。
        statusStageLine(flow, { terminal, pause, gateRequest, waiterLive, autoBlocked }),
        '在等：' + waitAndNext.wait,
        '下一步：' + waitAndNext.next.replace(/[\r\n]+/g, ' '),
        statusTodoLine(flow, { autoBlocked, pendingCommands, pendingFiles, visibleAdvisories, alignment }),
        // 诊断只在异常时占一行：正常时首屏只有版本与四行结论，明细全部排在后面。
        ...healthLines(health),
        ...runtimeLines.slice(1),
        // —— 以下是明细：既有文案逐条保留，只是不再抢在前五。 ——
        ...(pause ? [pausedSummary(flow, pause.resumeHint), '恢复：只能由用户在工作台点「恢复」'] : []),
        // 写盘失败必须念出来：只写在视图字段里，Agent 不会去翻，用户也只会看到「进度还在」。
        ...(flow.persistError ? ['状态写盘失败：' + flow.persistError.message + '（' + flow.persistError.at + '）。' +
          '当前进度只存在内存里，重启 DSH 会退回上一次成功保存的状态。' +
          (flow.persistError.code === 'storage-busy' ? '这次是流程库被另一个连接占着，稍等重试一次通常就好。' : '')] : []),
        ...(flow.persistProblem ? ['状态超限、这次没有写盘：' + flow.persistProblem.message] : []),
        ...loadProblemLines(loadProblems),
        ...(staleLive ? [staleLive.message] : []),
        ...auditNoticeLines(flow, staleDrafts),
        ...(flow.toolAllowlistPruned?.length ? ['只读豁免已撤销（未登记）：' + flow.toolAllowlistPruned.join('、')] : []),
        '流程：' + flow.title,
        // G54：流程根必须念出来。换过目录之后，这一行是 Agent 唯一能自查「证据会落在哪」的地方；
        // 分叉时还要说清两个路径各是什么，否则它只会看到 S4 全未覆盖却不知道该往哪查。
        '流程根目录：' + flow.cwd,
        // G64：启动时没探到工作目录，这条流程的根就只是「会话绑定值」，不是核对过的事实。
        ...(flow.rootUnverified
          ? ['注意：启动时没能确认你的实际工作目录，流程根沿用会话绑定目录——两者是否一致未经核验。若你换过目录，先用 working_directory 切回去；结项证据会记下这次未核验。']
          : []),
        ...(sameDirectory(flow.cwd, root.cwd) && !root.mismatch
          ? []
          : ['注意：流程根目录是 ' + flow.cwd + '，而' + (root.mismatch
            ? '当前工作目录是 ' + root.actualCwd
            : '当前会话绑定目录是 ' + root.cwd)
            + '——两者不是同一个位置。S4 会拿实际目录里的文件去核对流程根下的证据，结论会对不上；先用 working_directory 切回流程根目录再继续。']),
        // FG-08：brief 是输入不是状态——摘要只留标题，原文只在 brief 字段里，不重复念。
        ...(brief ? ['需求：' + brief.title] : []),
        ...(alignment ? [
          'S1 对齐确认：' + (alignment.approval ? (alignment.approval.by === 'auto' ? '系统自动批准' : '用户批准') : '尚未批准')
            + ' · Agent 假设 ' + alignment.assumptions.length + ' 条（明细见 alignment）',
          ...(alignment.intake.missing.length ? ['必答面未记录带主题的追问：' + S1_INTAKE
            .filter(({ key }) => alignment.intake.missing.includes(key)).map(({ label }) => label).join('、')] : []),
        ] : []),
        isLive(flow)
          ? '当前阶段：' + flow.stage + '（' + STAGE_LABEL[flow.stage] + '） · 未结项'
          : '状态：' + (terminal.kind === 'accepted_with_gaps' && terminal.counts && terminal.pointCounts
            ? closureSentence({ closure: { ...flow.closure, ...terminal } }).replace(/^流程已结束：/u, '')
            : terminal.kind === 'passed' && !reviewOverrides ? TERMINAL_LABEL.done : terminal.label),
        ...(reviewOverrides ? ['评审越过：' + reviewOverrideSentence(reviewOverrides)] : []),
        // 必答面要在问之前就交到 Agent 手里：等到交件被拦才发现漏问，它只会回去改措辞。
        ...(flow.stage === 'S1' && !flow.finished ? intakeLines(flow) : []),
        // 能跑什么要在写清单之前给：系统在批准时用来判命令的那份事实，不能只用在判卷那一步。
        ...(candidates ? candidateLines(candidates) : []),
        ...(s1Profile ? sourceLines(flow, s1Profile) : []),
        ...(flow.stage === 'S1' && !flow.finished ? ownershipLines(flow) : []),
        '档位：' + PRESETS[flow.preset].label,
        // 模式必须念出来：auto 下门禁会自己往下走，Agent 不能还以为有人在盯每一关。
        // 结项后已经没有「下一阶段」：照原话念就是在描述一个不存在的门禁。
        flow.finished
          ? '门禁模式：' + (flow.gateMode === 'auto' ? '自动通过' : '每步确认') + '（流程已结束，不再有门禁）'
          : '门禁模式：' + (flow.gateMode === 'auto' ? '自动通过（没有阻塞项就进入下一阶段）' : '每步确认（每个阶段出口都等用户点通过）'),
        ...((autoBlocked?.items ?? []).length
          ? ['这一关没有自动通过，因为：',
            ...autoBlocked.items.map((item, index) => {
              // 动作跟在原因后面念：只说「没通过」等于让 Agent 去猜该改什么。
              const step = Array.isArray(autoBlocked.nextSteps) ? autoBlocked.nextSteps[index] : ''
              return '- ' + item + (step ? ' → ' + step : '')
            })]
          : []),
        // N11：被拦下的产物原因也要念给 Agent 听。它不在界面上就等于没有：
        // Agent 以为门禁开着去等签收，用户以为 Agent 还在干活，两边一起干等。
        ...((flow.reviewDefects?.items ?? []).length
          ? ['上一次交件被拦下，门禁没有打开，原因：',
            ...flow.reviewDefects.items.map((item) => '- ' + item),
            '用户可以在工作台点「' + revisionActionText(flow.reviewDefects?.kind) + '」把这几条发给你；补齐后重新交件即可，不要退回开发、不要重跑全部角度。']
          : []),
        '约束当前：' + (scopeFrozen ? '生效中' : '已解除（' + releaseReason + '）'),
        'scope：' + (scopeFrozen
          ? '已冻结（' + (flow.scope.data?.in_scope?.files_expected_to_change ?? []).length + ' 个文件、' +
            (flow.scope.data?.in_scope?.commands ?? []).length + ' 条可执行命令、' +
            (flow.scope.data?.in_scope?.shared_contracts ?? []).length + ' 条影响面）'
          : '未冻结'),
      ]
      if (scopeFrozen) {
        for (const command of flow.scope.data?.in_scope?.commands ?? []) {
          const issue = broadCommandIssue(command)
          if (issue) lines.push('已冻结的命令范围过宽：「' + command + '」的' + issue + ' 该条目已失效，执行侧不再用它放行命令。回到需求分析后须修正并重新批准。')
        }
      }
      // 缺口不能只留在界面里：Agent 也要知道自己是在什么限制下推进，别把缺口当成「已经通过」。
      const acceptedRisks = flow.scope?.data?.scope_risks
      if (acceptedRisks?.risks?.length) {
        lines.push('验收方案缺口（用户已明确接受 ' + acceptedRisks.risks.length + ' 条）：')
        for (const risk of acceptedRisks.risks) lines.push('- ' + scopeRiskMessage(risk))
        if (acceptedRisks.note) lines.push('用户补充的接受原因：' + acceptedRisks.note)
        lines.push('S4 仍严格按每条验收标准声明的方法核验证据：缺口不会被当成通过。')
      }
      if (!flow.finished && (flow.scopeCycle.risks ?? []).length) {
        lines.push('待批准的 scope 有 ' + flow.scopeCycle.risks.length + ' 条验收方案缺口，用户批准时需要明确确认接受。')
      }
      // 缺口在 S1 就该补齐，不该留给用户接受：被退回的次数要念出来，Agent 才知道自己卡在哪。
      const currentRisks = currentScopeRiskLast(flow)
      const showRiskRetry = !flow.finished && flow.scopeCycle.strikes?.count && currentRisks.length
      if (showRiskRetry) {
        const strikes = flow.scopeCycle.strikes
        lines.push(
          strikes.stalled
            ? '同一批验收方案缺口已经连续 ' + strikes.count + ' 次没补齐，流程停在 S1 等用户决定（继续改、补命令清零后重来，或放弃重开）：'
            : '上一次提交的 scope 有 ' + currentRisks.length + ' 条验收方案缺口，已被退回（第 ' + strikes.count
              + '/' + SCOPE_RISK_STRIKE_LIMIT + ' 次）；同一批缺口再出现一次，这条流程会停在 S1 等你决定：',
        )
        for (const risk of currentRisks) lines.push('- ' + scopeRiskMessage(risk))
      }
      // 交件被拦的原因：Agent 被中断后最容易误判成「已经交上去了」，用户在工作台看到的也是同一句话。
      if (!flow.finished && !showRiskRetry) lines.push(...docBlockedLines(flow))
      // 增补轮要单独念：这时文档已经交过了、门禁也开着，只说「等 S1」会让人以为要重写文档。
      if (!flow.finished) lines.push(...supplementLines(flow))
      if (pendingCommands.length) {
        lines.push('待补命令（' + pendingCommands.length + ' 条，命令仍被拒绝）：')
        for (const entry of pendingCommands) {
          lines.push('- ' + JSON.stringify(entry.command) + '（目录：' + (entry.dir ?? '未知') + '，被拒阶段：' + (entry.stage ?? '未知') + '，'
            + (entry.canSupplement ? '可补录' : '不可补录' + (entry.supplementIssue?.message ? '：' + entry.supplementIssue.message : ''))
            + '），selectionKey：' + entry.selectionKey)
        }
        lines.push('用 flowgate_commands 按 selectionKey 选择补或不补。')
        const [first] = pendingCommands
        lines.push(first.supplementConsequence, first.declineConsequence)
        lines.push(flow.gateMode === 'auto'
          ? '待补命令不阻塞自动通过，当前阶段的其他阻塞项照常生效。'
          : '待补命令不阻塞门禁签收，每步确认仍由用户签收。')
      }
      if (declinedCommands.length) {
        lines.push('已明确不补的命令（仍被拒绝）：')
        for (const entry of declinedCommands) {
          const affected = entry.uncoveredAcs.length ? '，关联验收项：' + entry.uncoveredAcs.join('、') : ''
          lines.push('- ' + JSON.stringify(entry.command) + '（目录：' + (entry.dir || '未知') + affected + '）')
        }
        lines.push('验收结果以实际证据为准。')
      }
      if (pendingFiles.length) {
        lines.push('待补文件：' + pendingFiles.map((entry) => entry.selectionKey + (entry.request ? '（已申请）' : '')).join('、'))
        lines.push('确实需要修改时用 flowgate_files 申请补录，属于误写时用同一工具选择不补。')
      }
      // 影响面必须逐个念出来：评审要据此判断发现是否属于本次范围，Agent 也得知道自己承诺动过什么。
      const contracts = flow.scope?.frozen ? (flow.scope.data?.in_scope?.shared_contracts ?? []) : []
      if (contracts.length) {
        lines.push('本次会动的共用契约与已知约束（影响面）：')
        for (const entry of contracts) lines.push('- ' + entry)
      }
      // 产物交了没有必须能自查：中断之后 Agent 最先怀疑的就是「是不是没提交成功」。
      const artifactLine = stageArtifactLine(flow)
      if (artifactLine) lines.push(artifactLine)
      // 门禁等待状态必须能自查：Agent 被中断后只能靠这里回答「上次等的是哪一关、现在还开不开」。
      if (!flow.finished) {
        const record = flow.stages[flow.stage]
        if (gateRequest && record?.gate === 'pending') {
          const endText = gateRequest.endedAt
            ? '这次等待已经结束（' + (gateRequest.endKind === 'timeout' ? '等满上限超时' : '被中断') + '），但门禁仍然开着：' +
              '用户点按钮只会记录决定，不会唤醒你。'
            : waiterLive
              ? '等待器还挂着：用户点按钮会当场唤醒你。'
              : '没有等待器接着这个门禁：用户点按钮只会记录决定，不会唤醒你。'
          lines.push('门禁等待：id ' + (gateRequest.id ?? '（没有 id）') + '，种类 ' + (gateRequest.kind ?? '未知') +
            '，从 ' + (gateRequest.at ?? '未知时间') + ' 开始；' + endText)
        } else if (record?.gate === 'pending') {
          lines.push('门禁等待：本阶段还没有请求过门禁。')
        }
        // 宿主重启过：这条要单独念，否则「门禁 pending」会被当成「刚提交」。
        // 只念属于本阶段那次请求的那一条：阶段推进后上一轮的恢复标记还留在 flow 上，
        // 直接看它会把「新阶段从没请求过门禁」说成「宿主重启过」。
        if (gateRequest && flow.gateRecovered?.gateId === gateRequest.id) {
          lines.push('宿主重启过：门禁仍在等待，但原来的等待器随进程一起没了（gateId ' + (flow.gateRecovered.gateId ?? '无') + '，' + flow.gateRecovered.at + ' 发现）。')
        }
      }
      // 终态上面已经念过一次：再念一遍会让摘要里出现两条「状态：」，其中一条还多一个冒号。
      const skipped = skippedCount(flow)
      if (skipped > 0) lines.push('本流程有 ' + skipped + ' 个阶段被用户跳过')
      // 退回次数念进摘要：Agent 接手时最先想知道的就是「这条流程已经耗掉多少轮」。
      const rollbackLine = rollbackSummaryLine(flow)
      if (rollbackLine) lines.push(rollbackLine)
      // 交件被拦与「退回」分开念：只退过一次却被打回五次的流程，过去在摘要里看起来一切顺利。
      if (visibleAdvisories.open) {
        lines.push('评审建议未处置 ' + visibleAdvisories.open + ' 条，其中具体缺陷 ' + visibleAdvisories.openDefects
          + ' 条，当前待核实 ' + visibleAdvisories.needsEvidence + ' 条：', ...reviewAdvisoryLines(visibleAdvisories))
      }
      const blockLine = blocksSummaryLine(flow.blocks)
      if (blockLine) lines.push(blockLine)
      const checklist = (stage, label) => {
        const config = stageConfig(flow, stage, workspace)
        const source = RULE_SOURCE_LABEL[config.source]
        lines.push(label + '（来源：' + source + '）：')
        for (const item of config.items) {
          lines.push('- [' + item.id + '] ' + item.name + '（来源：' + source + '）：' + (item.points ?? []).join('；'))
        }
        if (!config.items.length) lines.push('未启用条目。')
      }
      if (flow.stage === 'S1') checklist('S1', '需求分析规则')
      if (flow.stage === 'S2') checklist('S2', '开发规则检查清单（逐条遵守，S3 会逐条核对）')
      if (flow.stage === 'S3') {
        checklist('S3', '评审角度')
        checklist('S2', '开发规则检查清单（评审时逐条核对）')
        lines.push('评审发现的归属：每条 finding 必须带 ac（冻结 scope 里的验收标准 id）；' +
          '对不上 ac 或落在 scope 文件之外的发现只作提示，不计入重做清单。')
      }
      const testPlan = flow.stage === 'S4'
        // source 要带上：没有它，读的人分不出「内置默认方向」与「由 scope 验收标准派生」，
        // 而后者恰恰是要按 AC 编号逐条核对的那一份。
        ? resolveDirections(flow, workspace).map(({ id, name, source, pointPlan }) => ({
          id, name, ...(source ? { source } : {}), pointPlan,
        }))
        : undefined
      if (flow.test?.pointAudit) lines.push(pointAuditSentence(flow.test.pointAudit))
      if (testPlan) {
        checklist('S4', '测试方向')
        // 派生方向不进 stageConfig，只在这里补一行：否则「测试方向」段说 1 个方向、
        // 下面「测试要点」段却有 2 组，读的人会以为哪一边漏了。
        const derivedDirections = testPlan.filter((direction) => direction.source === 'scope')
        if (derivedDirections.length) {
          lines.push('测试方向（来源：本次 scope 的验收标准，派生自 ' + derivedDirections.length + ' 组）：')
          for (const direction of derivedDirections) {
            lines.push('- [' + direction.id + '] ' + direction.name + '：' + direction.pointPlan.length + ' 条要点（编号就是 scope 里的验收标准 id）')
          }
        }
        for (const direction of testPlan) {
          lines.push('测试要点（' + direction.name + ' / ' + direction.id + '）：')
          for (const { id, point } of direction.pointPlan) lines.push('- [' + id + '] ' + point)
        }
      }

      return {
        // R1：与 viewOf 同一份判定，两个出口不许各说各话。
        active: isLive(flow),
        cwd: flow.cwd,
        stage: isLive(flow) ? flow.stage : '-',
        stageLabel: isLive(flow)
          ? STAGE_LABEL[flow.stage]
          : terminal.kind === 'cancelled' ? '已放弃' : terminal.kind === 'timed_out' ? '已超时' : '已结束',
        finished: flow.finished,
        terminal,
        alignment,
        ...(candidates ? { candidates } : {}),
        preset: flow.preset,
        scopeFrozen,
        skippedCount: skipped,
        rollbacks: rollbacksView(flow.rollbacks),
        blocks: blocksView(flow.blocks),
        pendingCommands,
        declinedCommands,
        pendingFiles,
        ...(reviewAdvisories.total ? { reviewAdvisories } : {}),
        ...(reviewOverrides ? { reviewOverrides } : {}),
        ...(returnedReviewAdvisories ? { returnedReviewAdvisories } : {}),
        ...(testPlan ? { testPlan } : {}),
        ...(flow.test?.pointAudit ? { pointAudit: flow.test.pointAudit } : {}),
        // 原因与动作一起给：只给 items 时 Agent 得自己从散文里拆句子找动作。
        ...(autoBlocked
          ? {
            autoBlocked: {
              stage: autoBlocked.stage,
              round: autoBlocked.round,
              items: Array.isArray(autoBlocked.items) ? autoBlocked.items : [],
              nextSteps: Array.isArray(autoBlocked.nextSteps) ? autoBlocked.nextSteps : [],
            },
          }
          : {}),
        ...pause,
        ...(flow.pausedAt ? { pauseReason: flow.pauseReason ?? 'user' } : {}),
        ...(flow.persistError ? { persistError: flow.persistError } : {}),
        ...(flow.persistProblem ? { persistProblem: flow.persistProblem } : {}),
        summary: lines.join('\n'),
        // FG-08：brief 折叠成子对象——摘要只念标题，原文按需读这里。
        ...(brief ? { brief } : {}),
        // FG-08：四项诊断统一通过 health 返回。
        health,
        ...(viaParent ? { viaParent } : {}),
        // 空对象 = 没有等待器：用户点按钮只会记录决定，不会唤醒 Agent。
        waiting,
        ...pickRuntime(runtimeInfo),
      }
    },
  }
}

function startTool(scoped) {
  return {
    name: 'flowgate_start',
    description: [
      '启动四阶段流程约束工作台：需求分析 → 开发 → 评审 → 测试。',
      '启动后由用户在工作台里点按钮推进门禁；开发阶段只能修改 scope.json 声明的文件。',
      '用户也可以在工作台界面直接一键启动，这时不需要调用本工具。',
      '只给需求原文即可启动，执行档位随时可在工作台修改。',
    ].join(''),
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '这次任务的简短标题，可省略。界面启动时自动生成；省略时由需求描述派生，再退化为「未命名任务」。' },
        brief: {
          type: 'string',
          description: '用户的需求描述原文。界面一键启动时由用户填写；Agent 代启动时可以转述用户的原话。',
        },
        preset: {
          type: 'string',
          enum: ['fast', 'strict'],
          description: '执行档位：fast=小功能快速开发（默认），strict=大需求严格执行。',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          flowId: { type: 'string' },
          stage: { type: 'string' },
          preset: { type: 'string' },
          cwd: { type: 'string', description: '流程根目录的绝对路径：scope、证据与 .dsh-flowgate 数据都落在这里，必须等于 Agent 实际工作目录。' },
          message: { type: 'string' },
        },
        required: ['flowId', 'stage', 'preset', 'cwd', 'message'],
        additionalProperties: false,
      },
      render(_args, value) {
        return textOut(value.message)
      },
    },
    async execute(args, exec) {
      const root = await flowRootOf(scoped, exec)
      // R8：流程身份挂在主会话上。子代理替父会话开新流程，退出后没人接管这条流程，
      // 而 scope 已经冻结、门禁已经打开——等于留下一份没人认领的授权。
      requireOwnSession(SERVICE, exec)
      // G54：流程根必须等于 Agent 此刻真正干活的目录。不一致就拒绝启动，
      // 否则 scope 与证据落在另一个仓库，S4 核对时必然对不上。
      if (root.mismatch) throw new Error(rootMismatchMessage(root.cwd, root.actualCwd))
      const flow = SERVICE.start(root.sessionId, root.cwd, args.title, args.preset ?? 'fast', args.brief, root.rootUnverified)
      // R25：追问要贴合项目，Agent 得先知道项目是什么。读不到就不提，不留空行。
      const projectLine = projectSummary(flow.cwd)
      // 候选命令表要在这里就给：等到交件被拦才看到「这个仓库能跑什么」，
      // 它只会回去改措辞，而不会重读一遍仓库。
      const candidates = candidateLines(allCommandCandidates(projectProfile(flow.cwd)))
      return {
        flowId: flow.id,
        stage: flow.stage,
        preset: flow.preset,
        cwd: flow.cwd,
        message:
          '流程已启动（' + PRESETS[flow.preset].label + '），当前 S1 需求分析。' +
          '流程根目录：' + flow.cwd + '（scope、证据与数据都落在这里，必须等于你的实际工作目录；换过目录后重新调用本工具会被拒绝，先切回去）。' +
          (projectLine ? projectLine : '') +
          (candidates.length ? '\n' + candidates.join('\n') + '\n' : '') +
          (flow.rootUnverified
            ? '注意：这次没能确认你此刻的工作目录，流程根沿用会话绑定目录，两者是否一致未经核验——如果你换过目录，先用 working_directory 切回它再继续；结项证据会如实记下这次未核验。'
            : '') +
          '接下来问决策问题，一次只问一个：用户正在会话里对话时用宿主原生的 ask_user_question，用户在会话里直接就能点选；' +
          '只有需要跨会话保留、等待中断后仍要能作答的卡片时才用 flowgate_ask。问完后用 flowgate_doc 提交对齐确认与 scope。' +
          'S1 只是这条流程的起点：对齐确认获批后直接继续 S2 开发，不要在阶段交界处停下来等用户再说一句。' +
          '自动通过省去门禁签收。清单外命令保持拒绝，待补命令不阻塞门禁，补录须重新批准范围。' +
          '追问一次只解决一个分歧，答完接着问下一个，直到能写出可验收的需求或只剩用户能拍板的事。',
      }
    },
  }
}

function askTool(scoped) {
  return {
    name: 'flowgate_ask',
    description: [
      '需要工作台卡片时用：跨会话可点选、等待中断后仍可恢复。用户正在会话里对话时优先用宿主原生的 ask_user_question——它就在会话里，用户不必切到工作台。',
      '原生提问没有 is_recommended 字段，推荐项在 label 末尾追加「（推荐）」，答案里的后缀由插件剥离；本工具的选项用 is_recommended 字段表达推荐。',
      '纪律：一次只问一个问题；只问代码或已有资料回答不了的问题。',
      '2–4 个选项，每个都带一句权衡说明。默认单选；需要允许同时选择多个选项时设置 multi_select。用户也可以点「自定义」输入。',
      '选项 label 只写标签文本，不要自己加「（推荐）」：推荐由选项的 is_recommended 字段表达，界面按它统一追加一次。',
      '问题的写法：写成一句用户能直接回答的完整问句，不出现类名、函数名、文件路径、协议名；术语非用不可时在同一句里解释。自检一遍——完全没看过这个仓库的人，光看问题那一行能不能作答，答不出就重写。',
      '反例：「workspaceActionsOf 返回的 allowed 字段要不要在 S1 也投影？」这是替用户选实现，他答不了。正例：「流程结束后再点『撤回』，你希望它直接报错，还是把流程重开一条？」选项是用户说了算的行为。',
      'S1 的需求追问要问到共识，不是问一句就收工：先问目标与关键取舍，再从答案里找下一个模糊点（隐含假设、边界情况、失败的后果），一个问题只解决一个分歧。',
      '用户答完一个就接着问下一个，直到你要么能写出可验收的需求，要么剩下的分歧只有用户能拍板；没把握的地方写进 flowgate_doc 的 assumptions。',
      'S1 必答面：目标与成功标准、明确不做什么、怎么算做完、命令与文件从哪来、边界与失败后果、外部依赖与权限。用 topic 标记追问对应的事项，交件时保存覆盖记录。未记录的事项可来自会话确认或假设，请分别写入 decisions 或 assumptions。',
      '用户说「先不定」会以 waitReason=deferred 返回：把它原样写进 open_questions，交件会被退回要求再问一次；再问还是不定，流程会暂停等他回来，恢复后再问。用户点「就按推荐定」时 by=recommended，答案照用，但要照实记进 decisions。',
    ].join(''),
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '问题本身，一句话。' },
        context: { type: 'string', description: '为什么需要问：一句话说明这个决策影响什么。' },
        options: {
          type: 'array',
          description: '2–4 个选项，标签不得重复。',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: '选项标题：只写标签文本，不要自己加「（推荐）」——推荐由选项的 is_recommended 字段表达，界面按它统一追加。' },
              tradeoff: { type: 'string', description: '一句权衡说明。' },
              is_recommended: { type: 'boolean', description: '是否推荐这个选项。' },
            },
            required: ['label', 'tradeoff'],
            additionalProperties: false,
          },
        },
        multi_select: { type: 'boolean', default: false, description: '是否允许多选，默认 false。' },
        allowCustom: { type: 'boolean', description: '是否允许用户自定义输入，默认 true。' },
        topic: { type: 'string', enum: S1_INTAKE_KEYS, description: '这一问对应 S1 必答面的哪一项。交件时保存带 topic 的追问覆盖记录。' },
      },
      required: ['question', 'options'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          answers: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                question: { type: 'string' },
                selected: { type: 'array', items: { type: 'string' } },
                custom: { type: 'string' },
                by: { type: 'string', description: 'user（用户自己点选或打字）或 recommended（用户点「就按推荐定」）。' },
                reask: { type: 'string', description: '用户反问时的要求文案：只在追问失败时出现，提醒换大白话重问或改用推荐项。' },
                reaskCount: { type: 'number', description: '本轮第几次被反问；只在追问失败时出现。' },
              },
              required: ['id', 'question', 'selected', 'custom'],
              additionalProperties: false,
            },
          },
          // 追问也走同一个等待上限：超时后要能让调用方分清「没回答」与「等超时了」。
          waitReason: { type: 'string' },
        },
        required: ['answers', 'waitReason'],
        additionalProperties: false,
      },
      render(_args, value) {
        const [answer] = value.answers
        if (!answer) {
          const reason = {
            timeout: '等待超时：用户当时不在。流程已经暂停，那道题还留着——用户在工作台点「恢复」后会重新问一遍。',
            aborted: '等待被中断。追问卡片仍留在工作台，用户作答后会记录并唤醒你。',
            superseded: '追问已被新问题替换，请读取当前卡片。',
            deferred: '用户说这一项先不定。把它原样写进 open_questions——交件会被退回要求再问一次；再问还是不定，流程会暂停等他回来。这一项不定，流程就停在这。',
            stale: '追问已失效，请读取当前阶段状态。',
            cancelled: '用户放弃了这次流程，追问作废。',
          }[value.waitReason] ?? '等待已结束，请读取当前阶段状态。'
          return textOut(reason + '不要自行假设答案。')
        }
        const via = answer.by === 'recommended' ? '（用户点的是「就按推荐定」）' : ''
        // FG-E05：用户反问时追问失败必须跟着回执一起回到 Agent 面前，不能只留在流程状态里。
        const reask = typeof answer.reask === 'string' && answer.reask ? String.fromCharCode(10) + answer.reask : ''
        return textOut('用户回答了「' + answer.question + '」：' + (answer.custom || answer.selected.join('、')) + via + reask)
      },
    },
    async execute(args, exec) {
      const { sessionId, cwd } = await sessionOf(scoped, exec)
      const service = SERVICE
      service.hydrate(cwd)
      const flow = requireFlowFor(service, exec)
      requireRunning(flow)
      // 追问内容会进快照并每次全量写盘：不设上限，一段长文本就能把流程拖慢。
      const question = typeof args.question === 'string' ? args.question.trim() : ''
      if (!question) throw new Error('追问内容不能为空。')
      if (question.length > 500) throw new Error('追问内容不能超过 500 字符（当前 ' + question.length + '）。')
      const context = typeof args.context === 'string' ? args.context.trim() : ''
      if (context.length > 1000) throw new Error('追问的背景说明不能超过 1000 字符（当前 ' + context.length + '）。')
      const options = (Array.isArray(args.options) ? args.options : [])
        .slice(0, 4)
        .map((option) => ({
          is_recommended: option?.is_recommended === true,
          label: typeof option?.label === 'string' ? option.label.trim().slice(0, 120) : '',
          tradeoff: typeof option?.tradeoff === 'string' ? option.tradeoff.trim().slice(0, 300) : '',
        }))
        .filter((option) => option.label.length > 0)
      if (options.length < 2) throw new Error('至少给出 2 个选项。')
      if (new Set(options.map((option) => option.label)).size !== options.length) throw new Error('追问选项的标签不能重复。')
      // 同一时刻只允许一道没答的问题。新问题直接把旧的顶掉，等于让没答的那道自行跳过，
      // 用户手上那道题的上下文也跟着没了，而且他根本不知道发生过。
      // 只有「同一阶段同一轮、问题一字不差」放行：那是恢复后 Agent 原样重问的正常动作。
      const open = flow.grill.pending
      if (open && !(open.stage === flow.stage && open.round === stageRoundOf(flow) && open.question === question)) {
        throw new Error('还有一道题没答：「' + open.question + '」。先把那道答了再问下一道——新问题不会把没答的那道挤掉。')
      }
      // topic 是必答面的坐标：没有它，交件时就分不清「问了很多」与「问到了该问的」。
      const topic = typeof args.topic === 'string' ? args.topic.trim() : ''
      if (topic && !S1_INTAKE_KEYS.includes(topic)) throw new Error('topic 只能是 S1 必答面的一项：' + S1_INTAKE_KEYS.join('、') + '。')
      const pending = {
        id: 'q_' + randomUUID().slice(0, 8), stage: flow.stage, round: stageRoundOf(flow),
        question,
        context,
        options,
        multiSelect: args.multi_select === true,
        allowCustom: args.allowCustom !== false,
        ...(topic ? { topic } : {}),
        at: nowIso(),
      }
      const saved = commitFlowChange(flow, (next, record) => {
        next.grill.pending = pending
        record({ event: EVENT.grill_asked, detail: { questionId: pending.id, question: pending.question, stage: pending.stage, round: pending.round, multiSelect: pending.multiSelect } })
      })
      if (!saved.ok) throw new Error('追问未保存：' + saved.message)

      // 追问用同一个上限：共用入口，不另写一个数字。
      // 第五个参数是这一问的身份：别的题目的答案不会被当成对这一问的回答。
      // 切门禁模式、待补命令被处理这类信号会让追问的等待提前醒来：
      // 它们不是「这一问有答案了」，重挂一次继续等——否则用户看着卡片，
      // Agent 却被告知「等待被中断」，两边对同一件事的判断就分叉了。
      let wake = null
      for (;;) {
        const outcome = await service.gates.wait(sessionId, 'answer', service.gateWaitMs(flow), exec.signal, pending.id)
        wake = normalizeWake(outcome, 'answer')
        const receipt = flow.grill.answered.find((answer) => answer.questionId === pending.id && answer.round === pending.round)
        if (receipt) {
          // 「先不定」也是一次作答，但它不是答案：单列一个 waitReason，
          // 让 Agent 知道这一项还悬着，而不是拿着空 selected 去猜用户什么意思。
          if (receipt.deferred === true) return { answers: [], waitReason: 'deferred' }
          const { questionId: id, question, selected, custom, by } = receipt
          const answer = { id, question, selected, custom, by: by === 'recommended' ? 'recommended' : 'user' }
          // FG-E05：用户反问就是一次追问失败。记进流程（status、交件提示、工作台共用这份事实），
          // 回执里直接给出下一步：第 1 次换大白话重问，第 2 次起改用推荐项。
          const marker = reaskMarkerOf(custom)
          if (marker) {
            const wording = nextGrillWording(flow, question)
            commitFlowChange(flow, (next) => { next.grill.wording = wording })
            answer.reask = grillReaskHint(marker, wording.count)
            answer.reaskCount = wording.count
          }
          return { answers: [answer], waitReason: '' }
        }
        if (wake.kind !== 'cancelled' && !isCurrentStageRound(flow, pending.stage, pending.round)) {
          return { answers: [], waitReason: 'stale' }
        }
        if (flow.grill.pending?.id !== pending.id && wake.kind !== 'cancelled') {
          return { answers: [], waitReason: 'superseded' }
        }
        if (RESIGNALS.has(wake.kind)) continue
        break
      }
      // 等满上限还没有答案：把流程停下来，别让 Agent 在没答案的情况下接着猜。
      if (wake.kind === 'timeout') pauseForUnansweredAsk(service, flow, pending)
      // 答案通知只用来唤醒等待，已提交回执才是回答的事实来源。
      return { answers: [], waitReason: wake.kind === 'answer' ? 'stale' : wake.kind }
    },
  }
}

/**
 * 追问等到上限没有回应：把流程停下来，而不是把 Agent 放出去猜。
 *
 * 超时只说明「这一轮等待结束了」，不说明「用户不打算答」。放 Agent 继续跑，
 * 它会先写草稿、先扫仓库，行为全建立在对自己那一问的猜测上；再调一次
 * flowgate_ask 还会把旧卡片顶掉，用户手上那道题的上下文就没了。停下来，等人回来。
 *
 * 暂停写不进去不该盖掉「超时」这个事实：Agent 至少要知道自己没等到答案，
 * 所以这里不抛错，只把失败记进 persistError 让 status 念出来。
 */
function pauseForUnansweredAsk(service, flow, pending) {
  // 已经结束的流程没什么可暂停的：用户可能正好在超时那一刻放弃了这次流程。
  if (flow.finished || flow.cancelled) return
  try {
    service.setPaused(flow, true, {
      reason: 'ask-timeout',
      hint: '等你回来回答的追问：' + pending.question,
    })
  } catch (error) {
    flow.persistError = {
      at: nowIso(),
      message: ('追问超时后没能暂停流程：' + String(error?.message ?? error)).slice(0, 200),
    }
  }
}

/** 三份追问清单各自要回答什么：被拦下时逐条念给用户，他才知道该等 Agent 补哪一份。 */
const GRILL_FORMAT_HINT = '三份追问清单都要提交。decisions 示例：[{"question":"是否保留旧入口？","answer":"保留"}]，只接受 question 和 answer 两个字符串字段。assumptions 和 open_questions 都是字符串数组，每项写一句话，没有条目时写 []。'
const GRILL_FIELD_HINT = Object.freeze({
  decisions: '已经问定的事项，每条写清问了什么、定了什么',
  assumptions: '没问、由你自己补全的前提',
  open_questions: '还没问清的问题',
})

/**
 * S1 交件被拦时，把原因写进流程状态。
 *
 * 拦截只回给调用方时，用户在工作台看到的还是「等待 Agent 提交对齐确认」——
 * 和「Agent 还没干活」长得一模一样：他没法知道交没交、被谁挡住、该等谁。
 * 所以拦截本身要成为状态，界面照着念，而不是靠 Agent 转述。
 *
 * 尽力写盘：这里紧接着就要返回或抛出拦截原因，写盘失败不该把它盖掉。
 * 写不进去时 status 会念 persistError，不会静默。
 */
/**
 * 确认文档里的验收清单：批准前要能逐条看到「这次按什么验」，没有验收项时要看到为什么没有。
 *
 * 自带 HTML 的提交也要补这一段：清单只写在正文里的话，批准时看到的是描述，
 * 冻结后 S4 对着的是结构化的那几条，两边对不上。
 */
export function acceptanceManifestHtml(scope, noAcceptanceReason, { includeList = false } = {}) {
  const criteria = Array.isArray(scope?.acceptance_criteria) ? scope.acceptance_criteria : []
  const reason = typeof noAcceptanceReason === 'string' ? noAcceptanceReason.trim() : ''
  const esc = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
  if (!criteria.length) {
    // 零验收项时这一节是批准前唯一能回答「为什么这次不验」的地方：理由为空不能返回
    // 空字符串（整节会消失，看起来像文档漏写了一段），要明说没写。
    return '<h2>本次不设验收项</h2><p>' + esc(reason || '未填写理由') + '</p>'
  }
  if (!includeList) return ''
  const rows = criteria.map((entry) => '<tr>'
    + '<td>' + esc(entry?.id) + '</td>'
    + '<td>' + esc(entry?.when) + '</td>'
    + '<td>' + esc(entry?.then) + '</td>'
    + '<td>' + esc(entry?.verification?.method) + '</td>'
    + '<td>' + esc(entry?.verification?.procedure) + '</td>'
    + '</tr>').join('')
  return '<h2>本次生效的验收标准（' + criteria.length + ' 条）</h2>'
    + '<table><thead><tr><th>ID</th><th>条件</th><th>预期</th><th>方法</th><th>步骤</th></tr></thead><tbody>'
    + rows + '</tbody></table>'
}

/** 把一段 HTML 接在文档末尾；没有 body 收尾标签时直接追加。 */
function appendHtmlSection(html, section) {
  if (!section) return html
  const base = typeof html === 'string' ? html : ''
  return /<\/body>/i.test(base) ? base.replace(/<\/body>/i, section + '</body>') : base + section
}

function scopeRiskRetry(flow, risks) {
  // 签名带 AC 身份，避免把不同 AC 上的同类风险当成同一批。
  const signature = risks
    .flatMap((item) => ((item.acs ?? []).length ? item.acs.map((ac) => ac + ':' + item.code) : [item.code]))
    .sort().join('+')
  const previous = flow.scopeCycle.strikes
  const count = Math.min(previous?.signature === signature ? (previous.count ?? 0) + 1 : 1, SCOPE_RISK_STRIKE_LIMIT)
  return { signature, count, at: nowIso(), ...(count === SCOPE_RISK_STRIKE_LIMIT ? { stalled: true } : {}) }
}

function docRevisionResult(flow, { blockers, risks }) {
  const retry = blockers.length ? null : scopeRiskRetry(flow, risks)
  const scopeRisks = risks.map(scopeRiskMessage)
  const revisions = [...blockers.map((item) => item.message), ...scopeRisks]
  const reason = blockers.length ? 'scope-unverifiable' : 'scope-risks'
  const titles = blockers.length ? ['scope 的验收标准无法核验'] : []
  if (risks.length) titles.push('这份 scope 有 ' + risks.length + ' 条验收方案缺口')
  const title = titles.join('；')
  let retryNote = '本次交件没有保存，请按以下原因补齐后重新提交。'
  if (retry?.stalled) {
    retryNote = '同一批 scope 缺口连续 ' + retry.count + ' 次没能补齐，提交仍被退回。'
      + '这条流程停在 S1：既不自动结束，也不再自动重试，请让用户在工作台选一条路：'
      + '\n- 让 Agent 继续改 scope 后重新提交；'
      + '\n- 在工作台补一条被拒的命令，清零重试次数；'
      + '\n- 放弃这条流程，重新梳理需求后再启动。'
  } else if (retry) {
    retryNote = '提交被退回（第 ' + retry.count + '/' + SCOPE_RISK_STRIKE_LIMIT + ' 次）。请自己补 scope 后重新提交，不要让用户来接受这些缺口。'
    if (retry.count === SCOPE_RISK_STRIKE_LIMIT - 1) {
      retryNote += '\n注意：同一批缺口再出现一次，这条流程会停在 S1 等你决定，不会自动结束。'
    }
  }
  noteDocBlocked(flow, reason, title, revisions, retry, risks)
  return {
    decision: 'needs-revision',
    revisions,
    scopeRisks,
    preset: flow.preset,
    frozen: false,
    message: title + '\n' + retryNote + '\n- ' + revisions.join('\n- '),
  }
}

function noteDocBlocked(flow, reason, title, revisions = [], retry, risks) {
  const record = (next) => {
    const round = (next.docBlocked?.round ?? 0) + 1
    next.docBlocked = { reason, title, detail: revisions, at: nowIso(), round }
    // 每次提交只记一笔。原因个数及首条原因与结构化回执中的明细对齐。
    next.blocks = noteBlock(next.blocks, { stage: 'S1', round, kind: 'align', decision: 'needs-revision', reasons: revisions })
    if (retry) {
      // 保持退回计数和诊断原子落盘。失败的草稿不能进待批准状态。
      next.scopeCycle.strikes = retry
      next.scopeCycle.riskLast = risks
      next.scopeCycle.risks = []
      next.scopeCycle.draft = null
      next.scopeCycle.dropped = []
    }
  }
  if (retry) commitStrict(flow, record, '记录 scope 缺口计数和 S1 交件退回')
  else applyBestEffort(flow, record, '记录 S1 交件被拦的原因')
}

// 硬缺口后来被拦时，显示最新交件原因，保留之前的风险重试计数。
function currentScopeRiskLast(flow) {
  if (flow.docBlocked && flow.docBlocked.reason !== 'scope-risks') return []
  return flow.scopeCycle.riskLast ?? []
}

/** 上一次 S1 交件被拦的原因，逐行念出来。没有拦截记录时返回空数组。 */
function docBlockedLines(flow) {
  const blocked = flow?.docBlocked
  if (!blocked?.title) return []
  const lines = ['上一次 S1 交件被拦（第 ' + (blocked.round ?? 1) + ' 次）：' + blocked.title]
  for (const item of blocked.detail ?? []) lines.push('- ' + item)
  lines.push('本次提交没有打开新的门禁。请补齐后重新提交对齐确认。')
  return lines
}

function docTool(scoped) {
  return {
    name: 'flowgate_doc',
    description: [
      '提交 S1 的四项产出：需求复述、具体文件清单、命令清单和验收项。',
      '交件立即返回（decision=submitted）：产物落盘、门禁打开，然后调用 flowgate_wait 等用户点「批准并冻结 scope」。',
      '门禁模式是自动通过时，交件会当场判定：没有阻塞项就立刻放行（decision 是 approve / pass、autoPassed=true、next 是新阶段，不要再调用 flowgate_wait）；有阻塞项就当场返回 halt 与 blockers。',
      '不要重复提交同一份对齐确认：重跑会覆盖上一份并白烧一轮。',
      'html 可省略，宿主会根据复述和清单生成最小留痕文档。如需自定义留痕，可传入自包含 HTML（内联样式、无外链）。',
      'restatement_parts 是结构化复述：doing（这次要做什么）、not_doing（明确不做什么）、done_when（怎么算做完）。' +
        'not_doing 与 done_when 必填——缺了它们，用户看不出范围边界与验收口径，这次提交会被退回且不落盘。给了它就不必再给 restatement。',
      '每条 acceptance_criteria 都要声明 verification.method 与 procedure。人工核验须由用户在 S4 结项区逐条确认。视觉宽度和对齐验收必须实际测量真实宿主元素，CSS字符串断言不能证明视觉通过；无接入时记录未覆盖。' +
        '声明 unit / integration 的验收标准还必须写 verification.commands：它能被清单里的哪几条命令证明——覆盖关系在 AC 这侧声明，命令侧不再自报。',
        '验收标准涉及改动文件时，用 verification.files 列出。S1 会与 scope.files_expected_to_change 对账，并提示对不上的条目。' +
        '文件清单里一条验收标准都没认领的文件会在 S1 被列成缺口——那等于一份没人能说明用途的授权。只读来核对结果的文件不要写进去。',
      '涉及共用契约时，在 scope 里写 shared_contracts：为实现这个需求要动的共用契约、共用基础设施与已知约束。' +
        '评审会据此判断一条发现是否落在本次开发范围内，没写就等于让评审去猜。',
      // 清单驱动的前提是「清单是读出来的」：凭印象编的命令会在 S2 第一次跑构建时当场失败。
      'commands 优先从系统读出来的候选表里选：flowgate_start 回执与 flowgate_status 会列出这个仓库' +
        '（含 monorepo 子包）确实能跑的命令与出处。表外的命令也能写，但每条都要在 command_sources 里标清' +
        '你是在哪个文件/配置里读到的——凭印象编的命令会在 S2 第一次跑构建时当场失败。' +
        '把真正要跑的命令逐条写进来（只标来源，不标它能证明谁）。' +
        '清单是用户唯一的授权范围：写全了，S2/S4 跑构建与测试就一路放行；写漏了，那条命令会被直接拒绝，' +
        '用户只能退回 S1 补清单再批准一次——没有「临时授权」这种后门。',
      '用户在门禁上补录命令后，scope 会退回 S1 重新批准。用 flowgate_supplement 指认证据命令，再调用 flowgate_wait。' +
        '纯准备命令保留在清单，随同一门禁重新批准，不能写入 verification.commands。重新提交时也必须保留所有补录命令。',
      // 清单里的命令能不能跑，S1 就能验：版本探测属于只读白名单，任何阶段都放行。
      // 这一步补的是静态体检查不到的那半：文件在不在能查，跑起来报不报错只有跑一次才知道。
      '提交 scope 前先对清单里每个工具跑一次版本探测（node --version、npm --version、php --version 等）：' +
        '这类命令是只读的，S1 直接放行，跑一次就知道它在不在、能不能用。' +
        '探测跑不通就把绝对路径或替代方案写进清单，不要带着一条跑不了的命令去批准 scope——' +
        '批准之后 S2 第一次构建就会当场失败，而那时候用户已经批过了。' +
        '注意绝对路径的探测（C:/…/node.exe --version）不在只读白名单里，S1 会被拒；' +
        '所以用裸名探测，报「找不到」恰好说明该把绝对路径写进清单，交给 S2 按清单放行。',
      '自动通过模式下，S1 只有在体检没有阻塞项与缺口时才会自动冻结：验收方案缺口（缺测试命令、验证步骤点名 scope 外文件、视觉验收没写测量方式）会让它停下来等人确认。',
      '预览是视口内渲染，宽度会自适应桌面与平板：用相对宽度（百分比 / max-width）排版，不要写死像素宽度。',
      '预览区域是透明底，会跟随用户的明暗主题：文档自己写死白底会在深色主题下变成刺眼白块，建议用 color-scheme: light dark 并同时给出深色配色，或干脆不写背景色。',
      GRILL_FORMAT_HINT,
      'decisions 记录已确认的事项，assumptions 记录自行补全的前提，open_questions 记录用户说「先不定」的事项。',
      '追问要问到共识，不是问一句就收工：每条模糊表述、每个隐含假设、每个关键取舍都该摊开，问出的东西写进 decisions 或 assumptions。',
      'open_questions 非空时这次交件会被退回，不会打开门禁：用 flowgate_ask 把那几项重新问一遍——用户这次可能就定了。再问还是不定，流程会暂停等他回来；这一项不定，流程就停在这。别把没问清的改写成 decisions 蒙混过去：用户批的是他看见的那份文档。',
    ].join(''),
    parameters: {
      type: 'object',
      properties: {
        restatement: { type: 'string', description: '一段需求复述。省略 html 时必填。' },
        // R7：结构化复述。三节各自成参数，而不是让宿主 schema 区分字符串与对象——
        // schema 不支持 union，用 required 卡只会让 Agent 收到一句英文 schema 报错，
        // 拿不到「缺的是哪一节」。必填在 execute 里判，退回时能原样点名。
        restatement_parts: {
          type: 'object',
          description:
            '结构化需求复述：doing（这次要做什么）、not_doing（明确不做什么）、done_when（怎么算做完）。' +
            'not_doing 与 done_when 必填：缺一节就没法判断范围边界或验收口径，提交会被退回。',
          properties: {
            doing: { type: 'string' },
            not_doing: { type: 'string' },
            done_when: { type: 'string' },
          },
          additionalProperties: false,
        },
        html: { type: 'string', description: '可选的自包含 HTML 留痕文档（内联样式、无外链、相对宽度自适应）。' },
        recommendedPreset: {
          type: 'string',
          enum: ['fast', 'strict'],
          description: '推荐档位。',
        },
        reason: { type: 'string', description: '一句话说明为什么推荐这个档位。' },
        decisions: {
          type: 'array',
          description:
            '已经和用户问定的事项：每条写清问了什么（question）、定成什么（answer）。' +
            '有实际追问时记录用户确认的决策。',
          items: {
            type: 'object',
            properties: {
              question: { type: 'string', description: '问用户的原问题。' },
              answer: { type: 'string', description: '用户拍板的结论，写具体，别写「已确认」。' },
            },
            required: ['question', 'answer'],
            additionalProperties: false,
          },
        },
        assumptions: {
          type: 'array',
          items: { type: 'string' },
          description: '没问、由你自己补全的前提，一条一句。写成可被推翻的断言，别写「假设一切正常」。',
        },
        open_questions: {
          type: 'array',
          items: { type: 'string' },
          description: '还没问清的问题。非空说明共识还没达成，宿主会拒绝这次提交——先回去把这些问掉：会话里用原生 ask_user_question，需要卡片时用 flowgate_ask。',
        },
        scope: {
          type: 'object',
          description: 'scope.json 等价内容。',
          properties: {
            files_expected_to_change: {
              type: 'array',
              items: { type: 'string' },
              description: '开发阶段允许修改的文件（相对项目根，posix 路径）。',
            },
            commands: {
              type: 'array',
              items: { type: 'string' },
              description:
                '用户批准后可以直接执行的命令清单（如 npm test、node --check *）。' +
                'S2 / S4 里命中清单的命令直接放行，这是变更性命令的唯一通道；' +
                '仅 npm run * 和 pnpm run * 可通配一个明确的脚本名。脚本参数写在 -- 之后，包管理器选项须列出具体命令。' +
                '清单外的命令会被拒绝，用户只能退回 S1 补清单——写漏一条就要重跑一轮评审与测试。',
            },
            command_sources: {
              type: 'array',
              description:
                '命令清单的来源标注（可选，不进冻结的 scope.json）：每条命令是从哪读出来的。' +
                'S1 的候选命令表已经把这个仓库的 scripts、测试框架、tsconfig、Makefile 读成了一份可抄的清单（见 flowgate_start 回执或 flowgate_status）；' +
                '优先从候选表挑选。引用本轮新建且列入文件清单的脚本时填写 new-file:<路径>，外部来源填写 manual:<说明>。' +
                '标注的作用是让用户批准前看懂「这条命令为什么在这里」。' +
                '哪条命令证明哪条验收标准不写在这里：那件事由 acceptance_criteria 的 verification.commands 声明。',
              items: {
                type: 'object',
                properties: {
                  command: { type: 'string', description: '与 commands 里某一条完全一致。' },
                  from: { type: 'string', description: '来源，照抄候选项的 from（如 package.json:scripts.test）；表外的命令写你读到的文件名。' },
                },
                required: ['command', 'from'],
                additionalProperties: false,
              },
            },
            features: {
              type: 'array',
              description:
                '这次要做成的事，一条一件。这是用户在门禁上真正要核的那一屏——' +
                '用产品经理看得懂的话写「做完之后用户能做什么」，不要写技术实现（「加一个 lock 字段」不是功能，' +
                '「令牌过期后能自动续期」才是）。' +
                '每条的 acs 挂上对应的验收标准 id：挂错的会被拦下，一条不挂的 S4 不会为它产出证据。',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string', description: '短标识，例如 F-1。用户提修改意见时会点名它。' },
                  what: { type: 'string', description: '一句人话：做完之后用户能做什么。' },
                  why: { type: 'string', description: '可选：现在为什么做不到，痛点是什么。' },
                  done_when: { type: 'string', description: '怎么算做完，也是人话：用户能观察到什么。不要写成命令。' },
                  not_doing: { type: 'string', description: '可选：这一条的边界，这次明确不做什么。' },
                  acs: {
                    type: 'array',
                    items: { type: 'string' },
                    description: '对应的验收标准 id（例如 AC-1）。挂不上的功能，S4 没有证据能证明它做成了。',
                  },
                },
                required: ['id', 'what', 'done_when'],
                additionalProperties: false,
              },
            },
            shared_contracts: {
              type: 'array',
              items: { type: 'string' },
              description:
                '本次会动的共用契约与已知约束（影响面）：为实现需求要改的共用函数 / 接口 / 入参约定、' +
                '被牵动的既有行为、以及必须遵守的约束。一条一句，写具体位置与受影响方，' +
                '例如「postJson 入参只接受 signal，调用方传错也覆盖不掉请求语义（lib/client.js）」。' +
                '评审用它判断一条发现是否属于本次开发范围。',
            },
            out_of_scope_explicitly: { type: 'array', items: { type: 'string' } },
            acceptance_criteria: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  when: { type: 'string' },
                  then: { type: 'string' },
                  verification: {
                    type: 'object',
                    properties: {
                      method: { type: 'string', enum: ['unit', 'integration', 'visual', 'manual'] },
                      procedure: { type: 'string', description: '具体步骤与预期证据；视觉对齐须测真实宿主元素左右边缘并核对页面版本。' },
                      tolerancePx: { type: 'number', minimum: 0, maximum: 10 },
                      commands: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'method 为 unit / integration 时必填：能产出这条验收标准证据的命令，必须与 scope.commands 里某几条完全一致。逐条列全，不要笼统写「跑测试」。',
                      },
                      files: {
                        type: 'array',
                        items: { type: 'string' },
                        description: '这条验收标准要改哪些文件。S1 按文件或目录归属与 scope.files_expected_to_change 对账，在 scopeRisks 逐条提示对不上的验收标准和文件。'
                          + 'S1 有 scope 草稿时，flowgate_status 还会提示哪些文件没有验收标准认领。',
                      },
                    },
                    required: ['method', 'procedure'], additionalProperties: false,
                  },
                },
                required: ['id', 'when', 'then', 'verification'],
                additionalProperties: false,
              },
            },
          },
          required: ['features', 'files_expected_to_change', 'commands', 'acceptance_criteria'],
          additionalProperties: false,
        },
      },
      required: ['scope'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          decision: { type: 'string', description: SUBMIT_DECISION_DESC },
          revisions: { type: 'array', items: { type: 'string' }, description: REVISIONS_DESC },
          submitted: SUBMITTED_SCHEMA,
          preset: { type: 'string' },
          frozen: { type: 'boolean' },
          alignment: ALIGNMENT_SCHEMA,
          // R2：自动通过模式放行时这里给新阶段——与等待路口的回执同一个形状。
          next: { type: 'string' },
          message: { type: 'string' },
          autoPassed: {
            type: 'boolean',
            description: 'true 表示这一关是自动通过模式放行的（用户没有点过按钮）。decision 与用户亲手点的值相同，出处看这里。',
          },
          scopeRisks: {
            type: 'array',
            items: { type: 'string' },
            description: '批准前静态体检出的验收方案缺口（每条一句）。空数组表示没有发现缺口。',
          },
          ...GATE_HALT_SCHEMA,
        },
        required: ['decision', 'preset', 'frozen', 'message'],
        additionalProperties: false,
      },
      render(_args, value) {
        return textOut(value.message)
      },
    },
    async execute(args, exec) {
      const { sessionId, cwd } = await sessionOf(scoped, exec)
      const service = SERVICE
      service.hydrate(cwd)
      const flow = requireFlowFor(service, exec)
      requireRunning(flow)
      if (flow.stage !== 'S1') throw new Error('对齐确认只在 S1 阶段提交，当前阶段是 ' + flow.stage + '。')
      // 文档与 scope 都会原样进快照并每次全量写盘：体积不设上限，一次提交就能让流程卡死。
      const customHtml = args.html !== undefined
      const suppliedHtml = typeof args.html === 'string' ? args.html : ''
      if (customHtml && !suppliedHtml.trim()) throw new Error('留痕文档 HTML 不能为空。')
      // R7：复述可以先按节交。缺节时不落盘也不开门禁——用户批准前要核对的正是这三件事，
      // 少一节，文档就只剩一句愿景，批准等于把范围边界与验收口径交给 Agent 自己解释。
      const restatementParts = normalizeRestatementParts(args.restatement_parts)
      if (restatementParts) {
        const missing = missingRestatementSections(restatementParts)
        if (missing.length) {
          noteDocBlocked(flow, 'restatement-incomplete',
            '需求复述缺了 ' + missing.map((key) => '「' + RESTATEMENT_SECTION_LABEL[key] + '」').join('、'),
            missing.map((key) => '补上「' + RESTATEMENT_SECTION_LABEL[key] + '」这一节：用户批准前要核对的正是这三件事——这次做什么、明确不做什么、怎么算做完。'))
          return {
            decision: 'needs-revision',
            revisions: missing.map((key) => '需求复述缺少「' + RESTATEMENT_SECTION_LABEL[key] + '」这一节。'),
            preset: flow.preset,
            frozen: false,
            message:
              '需求复述缺了 ' + missing.map((key) => '「' + RESTATEMENT_SECTION_LABEL[key] + '」').join('、') +
              '，文档没有落盘、门禁也没有打开：补上这一节后重新提交。' + String.fromCharCode(10) +
              '用户批准前要核对的正是三件事——这次做什么、明确不做什么、怎么算做完；缺一节他就没法判断范围边界或验收口径。',
          }
        }
      }
      const restatement = typeof args.restatement === 'string' ? args.restatement.trim() : ''
      if (!customHtml && !restatement && !restatementParts) throw new Error('省略 html 时必须提交需求复述（restatement 或 restatement_parts）。')
      if (restatement.length > 40000) throw new Error('需求复述超过 40000 字符，请精简后再提交。')
      const summary = restatement || restatementTextOf(restatementParts, flow.brief)
      if (suppliedHtml.length > 400000) {
        throw new Error('留痕文档 HTML 超过 400000 字符（当前 ' + suppliedHtml.length + '），请精简后再提交。')
      }
      const scopeSize = JSON.stringify(args.scope ?? {}).length
      if (scopeSize > 40000) {
        throw new Error('scope 参数超过 40000 字符（当前 ' + scopeSize + '），请精简条目后再提交。')
      }

      if (flow.grill.pending) {
        noteDocBlocked(flow, 'grill-pending', '还有正在等待回答的未决问题',
          ['先把工作台上的问题答完再交件：带着没答完的问题提交，等于让用户替 Agent 拍板。'])
        throw new Error('还有正在等待回答的未决问题，请答复后再提交。')
      }
      // 三份清单永远必填。原来「用复述且一次都没追问过」可以只交空数组——
      // 那等于不问就不用交代，正好奖励了偷懒。
      const missingGrill = ['decisions', 'assumptions', 'open_questions']
        .filter((key) => !Array.isArray(args[key]))
      if (missingGrill.length) {
        noteDocBlocked(flow, 'grill-missing', '三份追问清单没带全：' + missingGrill.join('、'),
          missingGrill.map((key) => '补上 ' + key + '：' + GRILL_FIELD_HINT[key] + '。'))
        throw new Error('提交对齐确认必须同时带上三份追问清单：decisions（已确认决策）、assumptions（隐含假设）、open_questions（未决问题）；缺少 ' + missingGrill.join('、') + '。' + GRILL_FORMAT_HINT)
      }
      // 追问纪律不能只写在提示词里：Agent 想说「差不多了」的时候，没有东西拦得住。
      // 用户说过「先不定」的那一项还悬着：卡片已经收起，但这一项没定。
      // 交件必须过不去——否则 Agent 只要不把这件事写进 open_questions，就能当作没发生。
      if (flow.grill.reask) {
        const pendingQuestion = flow.grill.reask.question
        noteDocBlocked(flow, 'grill-deferred', '还有一项用户说过「先不定」，还没定下来',
          ['「' + pendingQuestion + '」——这一项不定，流程就停在这。用 flowgate_ask 再问一次，用户定了才往下走。'])
        return {
          decision: 'needs-revision',
          revisions: ['「' + pendingQuestion + '」用户说过先不定，还没定下来：再问一次。'],
          preset: flow.preset,
          frozen: false,
          message: '还有一项用户说过「先不定」：「' + pendingQuestion + '」。这一项不定，流程就停在这——用 flowgate_ask 再问一次，他定了才能继续。',
        }
      }
      // 必答面：系统只认「带 topic 的追问问过哪几项」，但那是计数，不是事实。
      // 会话里的原生提问同样问到了用户，只是没有 topic 可用——硬拦会把它误判成「没问」，
      // 而把计数当成「问没问」的证据，本来就撑不起一道硬闸。
      // 所以这里只把缺口记下来：用户批准前看得见，Agent 也看得见；要不要退回由用户定。
      const coverage = intakeCoverage(flow.grill.answered)
      const grill = grillReadiness(args.decisions, args.assumptions, args.open_questions)
      if (grill.blockers.length) {
        noteDocBlocked(flow, 'grill-unresolved', '对齐确认有 ' + grill.blockers.length + ' 项校验问题',
          grill.blockers.map((item) => item.message))
        throw new Error('对齐确认未通过校验：\n- ' + grill.blockers.map((item) => item.message).join('\n- '))
      }
      // 用户「先不定」的项不是错误，是「还没定」：退回要求再问一次，门禁不开。
      // 不抛错，是因为照着抛错去改措辞也过不了——它该做的是回去问。
      if (grill.deferred.length) {
        // 数量只在这里按真实条数报一次：acceptance 的 deferred 只讲问题本身。
        // 主回执、退回明细、被拦记录三处各说一次、彼此一致，不再「还有 N 项：还有 N 项：…」。
        const pending = Array.isArray(grill.openQuestions) ? grill.openQuestions : []
        const pendingCount = pending.length || grill.deferred.length
        const pendingDetail = pending.length
          ? pending.map((item) => '「' + item + '」用户说过先不定，还没定下来：再问一次。')
          : grill.deferred.map((item) => item.message)
        const pendingList = pending.length
          ? '：' + pending.map((item) => '「' + item + '」').join('；')
          : '：' + grill.deferred.map((item) => item.message).join('；')
        noteDocBlocked(flow, 'grill-deferred', '还有 ' + pendingCount + ' 项用户先不定，要再问一次', pendingDetail)
        return {
          decision: 'needs-revision',
          revisions: pendingDetail,
          preset: flow.preset,
          frozen: false,
          message:
            '还有 ' + pendingCount + ' 项用户先不定' + pendingList +
            String.fromCharCode(10) + '按规矩要再问一次——用 flowgate_ask 把这些项重新问一遍，用户这次可能就定了。' +
            String.fromCharCode(10) + '他要是还不定，流程会暂停等他回来；这一项不定，流程就停在这。',
        }
      }

      const normalizedScope = validatedPendingScope(cwd, args.scope)
      // S1 是唯一能低成本改 scope 的阶段：验收方法跟命令 / 文件清单对不上时，这里就要说清，
      // 别等 S4 才发现「声明 integration，却只有 unit 证据」——那时只能带缺口结项或整轮退回。
      const readiness = scopeReadiness(
        args.scope?.acceptance_criteria,
        normalizedScope.scope.commands,
        normalizedScope.scope.files_expected_to_change,
        {
          commandSources: normalizedScope.scope.command_sources,
          features: normalizedScope.scope.features,
          project: projectProfile(cwd),
          supplementedCommands: supplementedCommandList(flow),
          noAcceptanceDeclaration: noAcceptanceDeclarationOf(args.scope),
          enforceAcceptanceDeclaration: true,
        },
      )
      // 一次体检同时给出硬缺口和风险。硬缺口退回不消耗同批风险的重试次数。
      if (readiness.blockers.length || readiness.risks.length) return docRevisionResult(flow, readiness)
      // 缺口补齐了：上一轮的退回计数与缺口原文都作废，否则状态摘要会一直念旧账。
      // 文档与 scope 一起落盘：半份文档（有 draft 没 doc）比没有更糟，界面会摆出一个点不动的批准按钮。
      // 用户批准前看到的就是这份文档：验收清单必须逐条出现，没有验收项时必须写清为什么没有。
      // 自带 HTML 的提交也要补上这一段，否则清单只活在正文描述里，冻结后 S4 对着的是另一份结构。
      const manifest = acceptanceManifestHtml(normalizedScope.scope, noAcceptanceReasonOf(args.scope))
      const baseHtml = customHtml ? suppliedHtml : minimalDocHtml({ restatement: summary, restatementParts, scope: normalizedScope.scope })
      const docHtml = appendHtmlSection(baseHtml, manifest)
      commitStrict(flow, (next, emit) => {
        next.scopeCycle.strikes = null
        next.scopeCycle.riskLast = []
        // 交件成立了：上一次被拦的原因作废，否则界面会一直念旧账。
        next.docBlocked = null
        next.doc = {
          html: docHtml,
          restatement: summary,
          // 结构化的三节单独留着：界面按节渲染并允许逐节打回，字符串那份只服务导出与旧调用方。
          restatementParts,
          // 追问结果随文档一起落盘：用户批准前能看到「到底问了什么、定了什么」。
          grill,
          // 必答面的覆盖情况同批落盘：批准那一刻没问到的项，事后再也补不回来。
          intake: { asked: coverage.asked.map((item) => item.key), missing: coverage.missing.map((item) => item.key) },
          recommendedPreset: args.recommendedPreset ?? next.preset,
          reason: args.reason ?? '',
          at: nowIso(),
          // 用户决策后写在这里：工具调用中断也不影响这份文档还能被确认。
          decision: null,
        }
        // scope 是 Agent 自报的：先规范化再存，绝对路径与项目根之外的条目一律剔除。
        // 理由不进冻结的 scope.json（那是授权条款），但要跟着草稿走：
        // 自动确认与补录后的重新体检都靠它判断「没有验收项」合不合法。
        next.scopeCycle.draft = normalizedScope.scope
        // 增补轮里又重交了文档：用户补的那几条命令还在，但指认是挂在旧 AC 上的，作废重来——
        // 留着它，界面会说「已认领」，而新文档的 AC 里可能根本没引用这条命令。
        if (next.scopeCycle.supplement) next.scopeCycle.supplement = { ...next.scopeCycle.supplement, assigned: [] }
        // 被剔除的越界条目要留痕：用户批准前有权知道 Agent 报了哪些越界路径。
        next.scopeCycle.dropped = normalizedScope.dropped
        // 风险随 scope 一起留在流程里：界面按它决定批准前要不要走确认区。
        next.scopeCycle.risks = readiness.risks
        // 交件能走到这里说明 blockers 已清空：写回空数组而不是留着上一轮，
        // 否则 Agent 补完重交后，界面还在喊旧缺口。
        next.scopeCycle.blockers = []
        emit({ event: EVENT.doc_submitted, detail: {
          decisions: grill.decisions.length,
          assumptions: grill.assumptions.length,
          recommendedPreset: next.doc.recommendedPreset,
          files: normalizedScope.scope.files_expected_to_change,
          commands: normalizedScope.scope.commands,
          droppedScopeEntries: normalizedScope.dropped,
          scopeRisks: readiness.risks.map((item) => item.code),
        } })
      }, '记录对齐确认')

      // 交件到此为止：产物落盘 + 门禁打开，然后立刻返回。等签收是 flowgate_wait 的事。
      // 产物描述只从 gateSubmissionOf 取一次：kind / label / detail 三处硬编码
      // 曾是「同一个种类写两遍」的第三个副本，界面按它分派就会说错话。
      const submitted = submitGate(flow, 'doc', {
        ...gateSubmissionOf(flow),
        tool: 'flowgate_doc',
      }, { preset: flow.preset, frozen: false }, { service, sessionId })
      // 来源标注的核验结论只交回 Agent：它才是改得动的人。用户这一屏核的是功能，
      // 不是命令；把这条塞进 risks 会把它变成一道门禁，而写错出处不该拦批准。
      const docNotes = [...sourceLines(flow), ...ownershipLines(flow)]
      // FG-E05：本轮被反问过几次要带进交件回执——措辞失败不拦交件（它不是交件错误），
      // 但必须让 Agent 在 decisions / open_questions 里照实交代这一项最后怎么定的。
      const wording = grillWordingOf(flow)
      if (wording) {
        docNotes.unshift(wording.count >= 2
          ? '本轮追问失败 ' + wording.count + ' 次：用户多次反问（最近一次「' + wording.question + '」）。请在 assumptions 或 open_questions 里照实交代这一项最后怎么定的；别再换问法。'
          : '本轮追问失败 ' + wording.count + ' 次：用户反问「' + wording.question + '」。请在 decisions / assumptions / open_questions 里照实交代这一项最后怎么定的。')
      }
      if (!docNotes.length) return submitted
      return { ...submitted, message: String(submitted?.message ?? '') + '\n' + docNotes.join('\n') }
    },
  }
}

/** 读取决定回执，或为这次被中断的等待返回 halt。 */
async function waitForGate(service, flow, sessionId, exec, gateId, stage) {
  const outcome = await awaitGate(service, flow, sessionId, stage === 'S1' ? 'doc' : 'gate', exec, stage, gateId)
  if (outcome.receipt) return outcome.receipt
  if (outcome.kind === 'stale') {
    return { decision: 'stale', stage, next: flow.stage, ...(gateId ? { gateId } : {}), message: gateStaleNote(flow) }
  }
  // 自动模式遇到阻塞项：没有自动通过，也没有挂起。这是当场判定，不是中断，
  // 所以它不经过 gateWaitPayload（那里只收 timeout / aborted / superseded）。
  if (outcome.autoBlocked) {
    const auto = gateAutoBlockedPayload(outcome.autoBlocked, outcome.autoBlocked.request?.submitted)
    return {
      decision: 'halt',
      stage,
      next: stage,
      ...(stage === 'S1' ? { preset: flow.preset, frozen: false } : {}),
      ...(stage === 'S3' ? { blocking: flow.review?.blocking ?? 0 } : {}),
      ...(stage === 'S4' ? { failed: flow.test?.failed ?? 0 } : {}),
      waitReason: auto.waitReason,
      willWake: auto.willWake,
      gateId: auto.gateId,
      blockers: auto.blockers,
      nextSteps: auto.nextSteps,
      ...(auto.submitted ? { submitted: auto.submitted } : {}),
      message: auto.note,
    }
  }
  const toolsByStage = { S1: 'flowgate_doc', S2: 'flowgate_gate', S3: 'flowgate_review', S4: 'flowgate_test' }
  const wait = gateWaitPayload(outcome, { ...outcome.self.submitted, tool: toolsByStage[stage] })
  return {
    decision: 'halt',
    stage,
    next: stage,
    ...(stage === 'S1' ? { preset: flow.preset, frozen: false } : {}),
    ...(stage === 'S3' ? { blocking: flow.review?.blocking ?? 0 } : {}),
    ...(stage === 'S4' ? { failed: flow.test?.failed ?? 0 } : {}),
    waitReason: wait.waitReason,
    willWake: wait.willWake,
    gateId: wait.gateId,
    ...(wait.submitted ? { submitted: wait.submitted } : {}),
    message: wait.note,
  }
}



function gateTool(scoped) {
  return {
    name: 'flowgate_gate',
    description: [
      '提交 S2 开发摘要：交件立即返回（decision=submitted），门禁随之打开。',
      '门禁模式是自动通过时，交件会当场判定：没有阻塞项就立刻放行（decision 是 approve / pass、autoPassed=true、next 是新阶段，不要再调用 flowgate_wait）；有阻塞项就当场返回 halt 与 blockers。',
      '可以通过 fileIntents 声明每个文件的改动意图，路径相对于工作区。',
      '交完调用 flowgate_wait 等用户点「完成开发」或「跳过」。',
      'S3 / S4 的产物分别由 flowgate_review / flowgate_test 交件，本工具在这两个阶段只回 stale。',
    ].join(''),
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: '给用户看的一句话：本阶段做了什么，门禁在等什么。' },
        fileIntents: {
          type: 'array', description: '逐文件声明改动意图。',
          items: {
            type: 'object',
            properties: { path: { type: 'string' }, intent: { type: 'string' } },
            required: ['path', 'intent'],
            additionalProperties: false,
          },
        },
      },
      required: [],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          decision: { type: 'string', description: SUBMIT_DECISION_DESC },
          revisions: { type: 'array', items: { type: 'string' }, description: REVISIONS_DESC },
          submitted: SUBMITTED_SCHEMA,
          stage: { type: 'string' },
          next: { type: 'string' },
          message: { type: 'string' },
          autoPassed: {
            type: 'boolean',
            description: 'true 表示这一关是自动通过模式放行的（用户没有点过按钮）。decision 与用户亲手点的值相同，出处看这里。',
          },
          ...GATE_HALT_SCHEMA,
        },
        required: ['decision', 'stage', 'next', 'message'],
        additionalProperties: false,
      },
      render(_args, value) {
        return textOut(value.message)
      },
    },
    async execute(args, exec) {
      const { sessionId, cwd } = await sessionOf(scoped, exec)
      const service = SERVICE
      service.hydrate(cwd)
      const flow = requireFlowFor(service, exec)
      requireRunning(flow)
      const stage = flow.stage

      if (stage === 'S2') {
        const round = stageRoundOf(flow, stage)
        const changes = await collectChanges(scoped, flow, args.fileIntents)
        if (flow.pausedAt) throw new Error(FLOW_PAUSED_MESSAGE)
        // 回退会替换阶段记录，即使用户已回到 S2，旧轮次的采集也不能交件。
        // 流程结束后同样不能再写入采集结果。
        if (!isCurrentStageRound(flow, stage, round)) {
          return {
            decision: 'stale',
            stage,
            next: flow.stage,
            message:
              (flow.stage === stage
                ? '开发轮次已结束或变化。'
                : '用户已经在本阶段门禁上确认过了，阶段已推进到 ' + flow.stage + '（' + STAGE_LABEL[flow.stage] + '）。') +
              '这次开发摘要没有写入：读取 flowgate_status 看最新状态，直接开始当前阶段的工作。',
          }
        }
        commitStrict(flow, (next, emit) => {
          next.devChanges = changes
          next.snapshot = currentSnapshot(next)
          emit({ event: EVENT.dev_summary, detail: { ...changes, snapshot: next.snapshot.id, complete: next.snapshot.complete } })
        }, '记录开发摘要')
      }
      if (stage === 'S2' && args.summary) flow.gateNote = args.summary

      // S3 / S4 的产物由评审、测试工具交件，本工具在这两个阶段没有可交的东西。
      // 它以前在这里顺手挂起等签收，正是「交件」与「等签收」混在一起的那一半。
      if (stage !== 'S2') {
        return {
          decision: 'stale',
          stage,
          next: stage,
          message: gateArtifactReady(flow)
            ? '当前在 ' + stage + '（' + STAGE_LABEL[stage] + '）：本阶段的门禁已经由 ' +
              (stage === 'S3' ? 'flowgate_review' : 'flowgate_test') + ' 交件时打开。' +
              '要等用户点按钮，调用 flowgate_wait；不要用 flowgate_gate 代替，也不要重复提交产物。'
            : gateNoArtifactNote(flow),
        }
      }

      // 本阶段还没有产物就挂起，等的是一个按钮永远不会出现的门禁。
      if (!gateArtifactReady(flow)) {
        return { decision: 'stale', stage, next: stage, message: gateNoArtifactNote(flow) }
      }

      // 交件到此为止：开发摘要已落盘，开闸后立刻返回，等签收交给 flowgate_wait。
      const submitted = submitGate(flow, 'gate', {
        kind: 'dev-summary',
        label: '开发摘要',
        id: flow.snapshot?.id ?? '',
        tool: 'flowgate_gate',
      }, { stage, next: stage }, { service, sessionId })
      // 清单对账的结论随回执一起交回去：这一轮结束后，唯一还能据此把下一轮清单写准的是 Agent。
      const reconcileNote = reconcileLines(flow)
      return reconcileNote.length
        ? { ...submitted, message: String(submitted?.message ?? '') + '\n' + reconcileNote.join('\n') }
        : submitted
    },
  }
}



const CAPTURE_LIMIT = 4 * 1024 * 1024

/**
 * 跑一条只读命令，把 stdout 收成字符串；退出码非 0 或派生失败都抛错。
 *
 * 为什么不用 execFile：受限沙箱拒绝的是「用管道 stdio 派生进程」（spawn EPERM），
 * 不是派生本身——同一个子进程把输出指向真实文件描述符就能正常退出并写满输出。
 * 所以优先走临时文件，临时文件打不开才回落到管道；普通宿主上两条路结果一样。
 */
function captureCommand(command, args, options = {}) {
  const { cwd, timeoutMs = 10000, limit = CAPTURE_LIMIT } = options
  const base = { cwd, windowsHide: true, timeout: timeoutMs }
  const readCapped = (file) => {
    try {
      const text = readFileSync(file, 'utf8')
      return text.length > limit ? text.slice(0, limit) : text
    } catch {
      return ''
    }
  }
  const failed = (status, stderr) =>
    new Error(command + ' 退出码 ' + status + (stderr ? '：' + stderr.trim().slice(0, 200) : ''))
  const pipe = () =>
    new Promise((resolve, reject) => {
      const child = spawn(command, args, base)
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk) => {
        if (stdout.length < limit) stdout += String(chunk)
      })
      child.stderr.on('data', (chunk) => {
        if (stderr.length < limit) stderr += String(chunk)
      })
      child.on('error', reject)
      child.on('close', (status) => {
        if (status === 0) resolve(stdout)
        else reject(failed(status, stderr))
      })
    })
  const stamp = process.pid + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
  const dirs = cwd ? [tmpdir(), cwd] : [tmpdir()]
  const attempt = (index) => {
    if (index >= dirs.length) return pipe()
    const outPath = join(dirs[index], '.tmp-flowgate-capture-' + stamp + '.out.log')
    const errPath = join(dirs[index], '.tmp-flowgate-capture-' + stamp + '.err.log')
    let outFd
    let errFd
    try {
      outFd = openSync(outPath, 'w')
      errFd = openSync(errPath, 'w')
    } catch {
      for (const fd of [outFd, errFd]) {
        try {
          if (typeof fd === 'number') closeSync(fd)
        } catch {}
      }
      return attempt(index + 1)
    }
    return new Promise((resolve, reject) => {
      let settled = false
      // 先把文件读回来再清理：清理会删掉这两个文件。Windows 上也删不掉还开着的文件，先关。
      const finish = (failure, status) => {
        if (settled) return
        settled = true
        const stdout = readCapped(outPath)
        const stderr = readCapped(errPath)
        for (const fd of [outFd, errFd]) {
          try {
            closeSync(fd)
          } catch {}
        }
        for (const file of [outPath, errPath]) {
          try {
            unlinkSync(file)
          } catch {}
        }
        if (failure) reject(failure)
        else if (status === 0) resolve(stdout)
        else reject(failed(status, stderr))
      }
      const child = spawn(command, args, { ...base, stdio: ['ignore', outFd, errFd] })
      child.on('error', (error) => finish(error))
      child.on('close', (status) => finish(null, status))
    })
  }
  return attempt(0)
}

/**
 * 用 node:child_process 直接跑只读 git 命令。
 * 有些 profile 装的是替代 shell 插件（例如 dsh-ops 提供 ops_bash 并退掉官方的 shell 行），
 * 宿主就没有 'shell' 服务可用——这时不能直接放弃采集。
 */
async function gitSummaryText(cwd) {
  const status = await captureCommand('git', ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '--untracked-files=all'], { cwd })
  const numstat = await captureCommand('git', ['diff', '--numstat'], { cwd })
  // 评审的对象是「这一轮改了什么」，不是整仓：patch 段给 hunk，numstat 只给行数。
  const patch = await captureCommand('git', ['-c', 'core.quotepath=false', 'diff', '-U3', '--no-color'], { cwd })
  return String(status) + '\n---numstat---\n' + String(numstat) + '\n---patch---\n' + String(patch)
}

/** porcelain 里合法的 XY 状态码；别的字符只可能来自 stderr 混入或非仓库目录。 */
const PORCELAIN_CODES = new Set([' ', 'M', 'A', 'D', 'R', 'C', 'U', '?', '!'])

/**
 * git 对含特殊字符的路径会加引号，例如 \"a b.js\"。
 * 不去掉引号，hunk 的 file 与 scope 里的路径就永远对不上。
 */
function unquoteGitPath(value) {
  const text = String(value ?? '').trim()
  return text.startsWith('\"') && text.endsWith('\"') ? text.slice(1, -1) : text
}

function decodeChangePath(value) {
  const path = unquoteGitPath(value)
  if (value === path) return path
  // numstat 默认以八进制字节转义非 ASCII 路径。
  return path.replace(/(?:\\[0-7]{3})+|\\[\\"abfnrtv]/gu, (match) => {
    if (match.length === 2) return ({ a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' })[match[1]] ?? match[1]
    return Buffer.from(match.slice(1).split('\\').map((byte) => Number.parseInt(byte, 8))).toString('utf8')
  })
}

/** 解析 git status --porcelain=v1、git diff --numstat 与 git diff -U3 的输出。 */
export function parseChanges(text, at) {
  const files = []
  const untracked = []
  const fileChanges = new Map()
  let added = 0
  let removed = 0
  let section = 'status'
  let patch = ''
  for (const raw of String(text).split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (section !== 'patch' && line === '---numstat---') { section = 'numstat'; continue }
    if (section !== 'patch' && line === '---patch---') { section = 'patch'; continue }
    if (section === 'patch') { patch += line + '\n'; continue }
    if (section === 'numstat') {
      const numstat = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line)
      if (numstat) {
        const additions = numstat[1] === '-' ? null : Number(numstat[1])
        const deletions = numstat[2] === '-' ? null : Number(numstat[2])
        added += additions ?? 0
        removed += deletions ?? 0
        const path = decodeChangePath(numstat[3])
        const renamed = path.replace(/\{[^{}]* => ([^{}]*)\}/u, '$1').split(' => ').at(-1)
        const entry = fileChanges.get(path) ?? fileChanges.get(renamed)
        if (entry) Object.assign(entry, { added: additions, removed: deletions })
      }
      continue
    }
    // porcelain：XY path。未跟踪是 '??'，新文件在开发阶段很常见。
    const status = line.slice(0, 2)
    // 目录不是 git 仓库时，stderr 的 "fatal: not a git repository" 会被当成一行
    // porcelain（'fa' + 路径），评审就会看到一条根本不存在的改动文件。状态码不合法就丢掉。
    if (status.length < 2 || !PORCELAIN_CODES.has(status[0]) || !PORCELAIN_CODES.has(status[1])) continue
    const path = line.slice(3).trim()
    if (!path) continue
    if (status === '??') untracked.push(path)
    else files.push(path)
    const isNew = status === '??' || status.includes('A')
    const rename = /[RC]/u.test(status) ? /^(?:"(?:\\.|[^"\\])*"|.*?) -> (.*)$/u.exec(path) : null
    const target = decodeChangePath(rename?.[1] ?? path)
    fileChanges.set(target, { path: target, isNew, added: null, removed: isNew ? 0 : null })
  }
  const parsed = parseHunks(patch)
  const changes = { files: files.concat(untracked), tracked: files, untracked, added, removed, fileChanges: [...fileChanges.values()], hunks: parsed.hunks, diffTruncated: parsed.truncated, at }
  // 一整个分隔行都没见到，说明第一条 git 命令就没跑成（非仓库、git 不在 PATH）：
  // 空摘要会让评审以为「没有改动」，必须把这一点说出来。
  if (section === 'status') {
    const first = String(text).split('\n').map((line) => line.trim()).filter(Boolean)[0] ?? ''
    changes.error = '变更摘要可能不完整：git 没有正常返回' + (first ? '（' + first.slice(0, 160) + '）' : '') + '。评审时需要人工确认改动范围。'
  }
  return changes
}

/**
 * 解析 unified diff 的 hunk：评审要知道「改的是哪几行」，不能只拿文件列表。
 * -U3 的上下文行原样保留——它们给出函数边界，也让「这行被这轮改动覆盖过」可判定。
 * 超过行数上限就截断并记 truncated：宁可少说，也不让摘要撑爆快照。
 */
export function parseHunks(text, limit = DIFF_PATCH_LINE_LIMIT) {
  const hunks = []
  let file = null
  let current = null
  let kept = 0
  let truncated = false
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (line.startsWith('diff --git ')) { file = null; current = null; continue }
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (header) {
      if (!file || kept >= limit) { current = null; if (kept >= limit) truncated = true; continue }
      current = { file, start: Number(header[1]), lines: [] }
      hunks.push(current)
      continue
    }
    if (!current) {
      if (line.startsWith('+++ ')) {
        const target = decodeChangePath(line.slice(4).trim())
        file = target === '/dev/null' ? null : target.replace(/^b\//, '')
      }
      continue
    }
    const kind = line[0] === '+' ? 'add' : line[0] === '-' ? 'del' : line[0] === ' ' ? 'ctx' : null
    if (!kind) { current = null; continue }
    if (kept >= limit) { truncated = true; current = null; continue }
    current.lines.push({ kind, text: line.slice(1) })
    kept += 1
  }
  return { hunks, truncated }
}

/** 未跟踪文件没有 HEAD 对照。两种时间都早于开工才剔除，取不到证据就保留。 */
export function markPreexistingChanges(changes, since, metadataOf) {
  const preexisting = []
  const retained = []
  const excluded = new Set()
  for (const raw of changes.untracked) {
    const path = decodeChangePath(raw)
    const metadata = metadataOf(path)
    if (metadata?.kind === 'file' && Number.isFinite(metadata.mtimeMs) && Number.isFinite(metadata.ctimeMs)
        && Math.max(metadata.mtimeMs, metadata.ctimeMs) < since) {
      preexisting.push(path)
      excluded.add(path)
    } else {
      retained.push(path)
    }
  }
  return {
    ...changes,
    files: changes.tracked.concat(retained),
    untracked: retained,
    fileChanges: changes.fileChanges.filter(({ path }) => !excluded.has(path)),
    hunks: changes.hunks.filter(({ file }) => !excluded.has(file)),
    preexisting,
  }
}

function changeMetadata(cwd, root, path) {
  if (!root || !normalizeScopeEntry(cwd, path)) return { kind: 'unknown' }
  const target = resolve(cwd, path)
  try {
    // 校验真实位置，再读取元数据。链接目标出界或悬空不算文件缺席。
    const entry = lstatSync(target)
    if (entry.isSymbolicLink() || !entry.isFile() || !normalizeScopeEntry(root, realpathSync(target))) {
      return { kind: 'unknown' }
    }
    return { kind: 'file', mtimeMs: entry.mtimeMs, ctimeMs: entry.ctimeMs }
  } catch (error) {
    if (error?.code !== 'ENOENT') return { kind: 'unknown' }
    // 没有叶子时，找到首个存在的祖先并核验它仍在项目内。
    let parent = dirname(target)
    while (parent === cwd || normalizeScopeEntry(cwd, parent)) {
      try {
        const entry = lstatSync(parent)
        const actual = realpathSync(parent)
        return { kind: entry.isDirectory() && (actual === root || normalizeScopeEntry(root, actual)) ? 'absent' : 'unknown' }
      } catch (failure) {
        if (failure?.code !== 'ENOENT' || parent === cwd) break
        parent = dirname(parent)
      }
    }
    return { kind: 'unknown' }
  }
}

/**
 * 采集 S2 的变更摘要（文件列表 + 行数），作为门禁凭据。
 * 优先用宿主 shell 服务（走沙箱策略）；没有就走 child_process 直接跑 git。
 * 两条路都拿不到就把原因写进摘要——采集不到不等于没有变更，不能让评审误以为没改动。
 */
async function collectChanges(scoped, flow, fileIntents) {
  const pathKey = (path) => {
    const normalized = normalizeScopeEntry(flow.cwd, path)
    return normalized ? compareKey(normalized) : null
  }
  const approvedPositions = new Map()
  if (flow.scope?.frozen) {
    scopeViewOf(flow).files.forEach((path, index) => approvedPositions.set(pathKey(path), index + 1))
  }
  const declared = new Map()
  for (const entry of Array.isArray(fileIntents) ? fileIntents : []) {
    const key = pathKey(entry?.path)
    const intent = typeof entry?.intent === 'string' ? clampText(entry.intent.trim(), REVISION_NOTE_LIMIT) : ''
    if (key && intent) declared.set(key, intent)
  }
  const intentOf = (path) => {
    const key = pathKey(path)
    const position = key && approvedPositions.get(key)
    return declared.get(key) ?? (position ? '冻结范围第 ' + position + ' 项' : '未声明')
  }
  const at = nowIso()
  const empty = { files: [], added: 0, removed: 0, untracked: [], at }
  const shell = scoped.get('shell')
  let text = null
  let shellError = null
  if (shell && typeof shell.run === 'function' && typeof shell.resolve === 'function') {
    try {
      const result = await shell.run(shell.resolve({
        command: 'git -c core.quotepath=false status --porcelain=v1 --untracked-files=all && echo "---numstat---" && git diff --numstat && echo "---patch---" && git -c core.quotepath=false diff -U3 --no-color',
        workdir: flow.cwd,
        timeoutMs: GIT_COLLECT_TIMEOUT_MS,
      }))
      text = typeof result === 'string' ? result : result?.stdout?.text ?? ''
    } catch (error) {
      shellError = error?.message ?? String(error)
    }
  }
  if (text === null) {
    try {
      text = await gitSummaryText(flow.cwd)
    } catch (error) {
      const reason = error?.message ?? String(error)
      return {
        ...empty,
        error:
          '无法自动采集变更摘要：' + reason +
          (shellError ? '（宿主 shell 服务同样不可用：' + shellError + '）' : '') +
          '。评审时需要人工确认改动范围。',
      }
    }
  }
  const parsed = parseChanges(text, at)
  if (parsed.error) return parsed
  let root
  try { root = realpathSync(flow.cwd) } catch {}
  const metadataOf = (path) => changeMetadata(flow.cwd, root, path)
  const { preexisting, ...changes } = markPreexistingChanges(parsed, Date.parse(flow.createdAt), metadataOf)
  const attribution = { preexisting, present: [], absent: [], unknown: [] }
  const changedKeys = new Set(changes.fileChanges.map(({ path }) => pathKey(path)))
  for (const path of scopeViewOf(flow).files) {
    if (changedKeys.has(pathKey(path))) continue
    const { kind } = metadataOf(path)
    const field = kind === 'file' ? 'present' : kind
    attribution[field].push(path)
  }
  // 未跟踪文件不在 git diff 里：不补的话，「新建文件」这种最常见的改动反而没有改动行，
  // 评审又会退回「整文件枚举」。按整文件新增处理，并限制预览行数。
  const hunks = changes.hunks.slice()
  const byPath = new Map(changes.fileChanges.map((entry) => [entry.path, entry]))
  let remaining = UNTRACKED_PREVIEW_LINE_LIMIT
  for (const path of changes.untracked) {
    if (remaining <= 0) break
    if (metadataOf(path).kind !== 'file') continue
    let content = ''
    try {
      content = readFileSync(resolve(flow.cwd, path), 'utf8')
    } catch {
      continue
    }
    // 二进制文件（含 NUL）不适合逐行审阅，跳过。
    if (content.includes('\u0000')) continue
    const sourceLines = content.split(/\r?\n/u)
    const entry = byPath.get(path)
    // 末尾的换行结束当前行；空文件和末尾的空分段都不算新增行。
    if (entry) entry.added = sourceLines.length - Number(sourceLines.at(-1) === '')
    const lines = sourceLines.slice(0, remaining).map((line) => ({ kind: 'add', text: line.slice(0, 400) }))
    if (!lines.length) continue
    remaining -= lines.length
    hunks.push({ file: path, start: 1, lines })
  }
  for (const entry of changes.fileChanges) entry.intent = intentOf(entry.path)
  for (const hunk of hunks) hunk.intent = intentOf(hunk.file)
  return { ...changes, attribution, hunks, via: shell && !shellError ? 'shell' : 'child_process' }
}

/**
 * 清单点名 vs 实际改动：交件后把对账结论交回 Agent。
 *
 * 这不是判定，是一句只有系统算得出来的事实。清单估宽了不犯法——计划要改三个文件、
 * 后来只动了一个，是正常开发；但这一轮结束后，唯一还能据此把下一轮清单写准的人是 Agent，
 * 用户看到的只是一张改动表。所以结论回到它手里，而不是变成一道门禁。
 */
function reconcileLines(flow) {
  const reconcile = workbenchDevChangesOf(flow)?.reconcile
  if (!reconcile || !reconcile.scopeFiles) return []
  const measured = Array.isArray(reconcile.absent)
  const lines = [measured
    ? '冻结清单点了 ' + reconcile.scopeFiles + ' 个文件，本轮采到 ' + reconcile.changed + ' 个改动文件。'
    : '冻结清单点了 ' + reconcile.scopeFiles + ' 个文件，历史摘要记录了 ' + reconcile.changed + ' 个改动文件。']
  const list = (items, label) => {
    if (items?.length) lines.push(label + '（' + items.length + ' 个）：' + briefList(items) + '。')
  }
  if (measured) {
    list(reconcile.untouched, '清单中存在但未采到改动的文件')
    list(reconcile.absent, '清单中在采集时不存在的文件')
    list(reconcile.unknown, '清单中状态待确认的文件')
    list(reconcile.preexisting, '开工前已有、未计入本轮的未跟踪文件')
  } else {
    list(reconcile.untouched, '历史摘要中状态待确认的清单条目')
  }
  list(reconcile.unlisted, measured ? '本轮改动不在冻结清单里的文件' : '历史摘要记录的清单外改动')
  return lines
}

/** 念一串路径时别把回执撑成一份文件清单。 */
function briefList(items, limit = 8) {
  const list = Array.isArray(items) ? items : []
  const shown = list.slice(0, limit).join('、')
  return list.length > limit ? shown + ' 等 ' + list.length + ' 个' : shown
}



const ACCEPTANCE_DIAGNOSTICS_SCHEMA = {
  acceptanceRejections: { type: 'array', items: { type: 'object', additionalProperties: true } },
  acceptanceConflicts: { type: 'array', items: { type: 'object', additionalProperties: true } },
}

// 内部证据记录用 undefined 表示缺席。工具输出要求无损 JSON，公开诊断时省略这些可选字段。
function omitUndefinedDiagnosticFields(value) {
  if (Array.isArray(value)) return value.map(omitUndefinedDiagnosticFields)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value)
    .filter(([, field]) => field !== undefined)
    .map(([key, field]) => [key, omitUndefinedDiagnosticFields(field)]))
}

function acceptanceDiagnostics(flow, records, snapshot) {
  const rejections = acceptanceRejections(records).map(omitUndefinedDiagnosticFields)
  const conflicts = acceptanceOf(flow, snapshot).items
    .filter((item) => item.conflict?.length)
    .map(({ id, status, reason, conflict }) => omitUndefinedDiagnosticFields({ id, status, reason, conflict }))
  return {
    ...(rejections.length ? { acceptanceRejections: rejections } : {}),
    ...(conflicts.length ? { acceptanceConflicts: conflicts } : {}),
  }
}

/**
 * 「零发现的角度没读过必读文件」这条拦截的话（G63）。
 *
 * 必须给出两条可执行的出路：补读，或者如实声明未覆盖。只说「你没读」会让 Agent
 * 去猜到底该读多少——清单是流程根自己算出来的，念出来它才知道。
 */
/** 缺读原因的说明文案：每条都要说清「为什么没算」，而不是只说「没读」（G68）。 */
const READ_GAP_REASON = {
  'not-read': '这一轮没有读过',
  'open-failed': '读取失败，打不开',
  'stat-only': '只看了文件属性，没有读内容',
  'wrong-workspace': '读的是别处的同名文件',
  unrecognized: '用的是一种工作台还没认出来的读取方式',
  'stale-round': '只在上一轮读过，这一轮没有读',
}

/** 一条缺读记录里的文件与原因；没带 reasons 的记录只列文件。 */
function readGapTargetText(item) {
  const files = Array.isArray(item?.targets) ? item.targets : Array.isArray(item?.unread) ? item.unread : []
  const reasons = new Map((Array.isArray(item?.reasons) ? item.reasons : []).map((row) => [row?.file, row?.reason]))
  return files.map((file) => {
    const text = READ_GAP_REASON[reasons.get(file)]
    return text ? file + '（' + text + '）' : file
  }).join('、')
}

function unreadGapMessage(gaps, unknownEntries = []) {
  return '这些评审角度判了「没问题」，但本轮 S3 里没有任何一次读取它们的必读文件：'
    + gaps.map((gap) => gap.id + '（' + gap.name + '）→ ' + readGapTargetText(gap)).join('；')
    + '。零发现的角度只能靠「真的打开过」来支撑：先用读取工具（read / ops_read_files / ops_inspect_local_file，或 cat 这类只读 shell）看过这些文件，再重交这份报告；'
    + '确实不打算读，就把这个角度按 coverage: "uncovered" 显式记为未覆盖并写清原因——那是一条诚实的记录，不会挡住门禁。'
    + (unknownEntries.length
      ? ' 另：这一轮出现过工作台还没认出来的读取方式（' + unknownEntries.join('、') + '），它读到的内容目前不算数，换成上面列出的入口再读一次。'
      : '')
}

/** 交件回执单独陈述部分读取的缺口。 */
function unreadPartialNote(partial) {
  return '\n读取覆盖说明（不构成放行依据）：以下必读文件缺少本轮读取记录——'
    + partial.map((item) => item.id + '（' + item.name + '）→ ' + readGapTargetText(item)).join('；')
    + '。如需对这些文件下结论，请先读取对应内容。'
}

function rejectEmptyReview(flow, issue, extra) {
  const message = issue + (!flow.review ? ' 也可以在工作台选择「跳过评审，进入测试」。' : '')
  return revisionResult({ kind: 'review', label: '评审报告' }, extra, [message], flow, 'review',
    [{ code: 'empty-angles', message }], { saved: false })
}

function reviewTool(scoped) {
  return {
    name: 'flowgate_review',
    description: [
      '提交 S3 评审报告：交件立即返回（decision=submitted），门禁随之打开；交完调用 flowgate_wait 等用户点「通过评审」或「退回开发修复」。',
      '门禁模式是自动通过时，交件会当场判定：没有阻塞项就立刻放行（decision 是 approve / pass、autoPassed=true、next 是新阶段，不要再调用 flowgate_wait）；有阻塞项就当场返回 halt 与 blockers。',
      '内容与上一份完全相同时不覆盖、不重跑，直接返回已提交。',
      '至少提交一个本轮启用角度的结论。空报告会被退回，工作台可显式跳过。每条发现必须带 file:line 与 severity（CRITICAL/MAJOR/MINOR）。',
      '每条发现还要带 ac：把它挂到冻结 scope 里已声明的验收标准 id 上（如 AC-3）。',
      '对不上任何验收标准的发现、以及落在冻结 scope 文件之外的发现，都会被降级成建议、不进重做清单——照实写，但别把它们当阻塞项。',
      'fast 档位只缩减默认评审角度；每角度按原始发现数计算上限 200 条，任一角度超限即拒绝整份报告，请缩减后重新提交。MINOR 仍计入发现和建议总数。',
      '可用 acceptance 逐条记录 AC 的缺陷或未覆盖；通过评审不能替代实际执行验证。accepted 证据的 version 可省略，省略时工具自动填当前内容快照 id。',
      '只有真的没评审完某个角度（目标文件没读完、读取失败）时才填 coverage=uncovered 并写清 executionError；发现了问题但证据对不上不要填它，照实写 findings 即可。',
      '判 pass 的角度必须在本轮 S3 里真的读过它的必读文件（read / ops_read_files / cat 这类只读命令都算）：一个都没读到时这份报告会被退回，直到你补读或把它如实记为 uncovered。',
      '每个角度先按边界矩阵对被改函数全量枚举，再一次性提交全部发现，不要发现一个报一个。',
      '矩阵至少覆盖：输入形态（带引号引用 / 普通引用 / 未引用）、字符集（ASCII / Unicode）、路径形态（正斜杠 / 反斜杠 / UNC / 盘根 / 相对路径）、长度（空串 / 正好上限 / 上限 + 1 / 超长）与其他边界。',
    ].join(''),
    parameters: {
      type: 'object',
      properties: {
        angles: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              verdict: { type: 'string', enum: ['pass', 'blocking', 'advisory'] },
              suggestUpgrade: { type: 'boolean' },
              coverage: {
                type: 'string',
                enum: ['uncovered'],
                description:
                  '只有真的没评审完这个角度时才填 uncovered（目标文件没读完、读取失败、工具不可用）。' +
                  '填了它，这个角度会被判成未覆盖，S3 门禁拒绝通过评审——这是如实上报的通道，不是免责声明。' +
                  '发现了问题但证据对不上时不要填它：照实写 findings，宿主会把对不上的条目标成未核实并单独拦下。',
              },
              executionError: {
                type: 'string',
                description: 'coverage=uncovered 时说明具体原因（哪个文件没读到、哪一步失败），会原样念给用户与 Agent。',
              },
              findings: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    file: { type: 'string' },
                    line: { type: 'number' },
                    severity: { type: 'string', description: '必填：CRITICAL、MAJOR 或 MINOR；非法值由逐条校验记录。' },
                    kind: {
                      type: 'string',
                      description:
                        '缺陷类型，决定还要写哪些证据：defect 是「代码没做到声明的行为」，必须给 line 与 repro；' +
                        'design 是「做到了，但与约定冲突」，必须给 basis。两类要求不同，不要混写。',
                    },
                    ac: {
                      type: 'string',
                      description:
                        '这条发现对应的验收标准 id（冻结 scope 的 acceptance_criteria 里声明过的，如 AC-1）。' +
                        '对不上任何验收标准的发现会被降级成建议、不计入重做清单。',
                    },
                    summary: { type: 'string' },
                    evidence: {
                      type: 'string',
                      description:
                        '你读到的那个标识符原文：必须是 file 里真实出现的一个函数名 / 变量名（逐字符照抄，可用 Unicode）。' +
                        '宿主会到该文件里核对它是否存在，对不上就把这条降为「未核实」、不进重做清单。' +
                        '写「已检查过相关逻辑」这类描述不算证据。',
                    },
                    repro: {
                      type: 'object',
                      description: 'kind=defect 必填：怎么复现。expected 与 actual 不能是同一句话。',
                      properties: {
                        when: { type: 'string', description: '触发它的输入 / 命令 / 操作序列。' },
                        expected: { type: 'string', description: '按声明的行为应该发生什么。' },
                        actual: { type: 'string', description: '实际发生了什么（含报错原文）。' },
                      },
                      additionalProperties: false,
                    },
                    basis: {
                      type: 'object',
                      description: 'kind=design 必填：现状与约定的冲突点。',
                      properties: {
                        quote: { type: 'string', description: '现状那一行的原文，必须是该文件里真实存在的一行：' + QUOTE_RULE + '。' },
                        conflict: { type: 'string', description: '它违反了哪条约定 / 规则 id / 需求条目。' },
                      },
                      additionalProperties: false,
                    },
                    counter: {
                      type: 'object',
                      description: 'severity 为 CRITICAL / MAJOR 时必填：上报前先反驳自己一次。',
                      properties: {
                        attempt: { type: 'string', description: '「我尝试这样反驳自己：……」写清反驳路径。' },
                        survived: {
                          type: 'boolean',
                          description: '必须填 true：反驳没能推翻这条发现；填 false 会由逐条校验丢弃。',
                        },
                      },
                      additionalProperties: false,
                    },
                  },
                  // 缺字段必须到达 execute，才能逐条记录 rejectedFindings 并保留合格同伴。
                  // 必填和条件必填由 normalizeSubmittedAngles 的 checkFinding 统一执行。
                  additionalProperties: false,
                },
              },
            },
            required: ['id', 'name', 'verdict', 'findings'],
            additionalProperties: false,
          },
        },
        acceptance: ACCEPTANCE_SCHEMA,

      },
      required: ['angles'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          decision: { type: 'string', description: SUBMIT_DECISION_DESC },
          revisions: { type: 'array', items: { type: 'string' }, description: REVISIONS_DESC },
          submitted: SUBMITTED_SCHEMA,
          next: { type: 'string' },
          blocking: { type: 'number' },
          message: { type: 'string' },
          autoPassed: {
            type: 'boolean',
            description: 'true 表示这一关是自动通过模式放行的（用户没有点过按钮）。decision 与用户亲手点的值相同，出处看这里。',
          },
          ...GATE_HALT_SCHEMA,
          ...ACCEPTANCE_DIAGNOSTICS_SCHEMA,
        },
        required: ['decision', 'next', 'blocking', 'message'],
        additionalProperties: false,
      },
      render(_args, value) {
        return textOut(value.message)
      },
    },
    async execute(args, exec) {
      const { sessionId, cwd } = await sessionOf(scoped, exec)
      const service = SERVICE
      service.hydrate(cwd)
      const flow = requireFlowFor(service, exec)
      requireRunning(flow)
      if (flow.stage !== 'S3') throw new Error('评审报告只在 S3 阶段提交，当前阶段是 ' + flow.stage + '。')

      const submitted = normalizeSubmittedAngles(flow, args.angles)
      // 报告覆盖了本轮启用的哪些角度、多报了哪些不在范围内的角度：两个方向都要落盘。
      // 不在这里硬拦，是因为「只报关心的角度」是既有且合理的用法（只改一处样式时
      // 没必要把安全评审也跑一遍）。真正防「没评审却报通过」的是下面 G63 那条读取
      // 痕迹校验：零发现的角度必须在本轮读过必读文件，否则这句话没有外部依据。
      // 这里判出来的是「覆盖度」——少了谁、多了谁，界面照实说，别让人以为全都评过了。
      const enabled = resolveAngles(flow, service.workspaceOf(flow.cwd))
      const issue = reviewAngleIssue(enabled, submitted)
      if (issue) return rejectEmptyReview(flow, issue, { next: flow.stage, blocking: 0 })
      const reportedIds = new Set(submitted.map((angle) => String(angle.id ?? '')))
      const missingAngles = enabled.length
        ? enabled.filter((angle) => !reportedIds.has(String(angle.id))).map((angle) => ({ id: angle.id, name: angle.name }))
        : []
      const unknownAngles = enabled.length
        ? submitted.filter((angle) => !enabled.some((item) => String(item.id) === String(angle.id)))
          .map((angle) => String(angle.id ?? '（无 id）'))
        : []
      // 一个角度说「没问题」，可它连必读文件都没打开过，这句话就没有外部依据（G63）。
      // 判据只有一条事实：本轮 S3 里守卫放行过这个文件的读取。拦住时要给出两条出路。
      const unread = unreadAngleGaps(flow, submitted, flow.reviewReads)
      if (unread.gaps.length) {
        return revisionResult(
          { kind: 'review', label: '评审报告', id: flow.review?.id ?? '', detail: '零发现的角度还没读过必读文件' },
          { next: flow.stage, blocking: 0 },
          [unreadGapMessage(unread.gaps, unread.unknownEntries ?? [])],
          flow,
        )
      }
      const gated = applyFindingGate(flow, submitted)
      // 对账放在归类之后：先按当前 scope 判归属，再把结果记进跨轮账本。
      const tabled = appendFindingLedger(flow, gated)
      const angles = tabled.angles
      const blocking = tabled.blocking
      // 内容完全相同的重提：不覆盖、不换 id，直接告诉 Agent「这份已经交过了」。
      // 报告是整体赋值，放过去就会把上一轮账本的对账基础顶掉。
      const snapshot = currentSnapshot(flow)
      const acceptance = reportAcceptance(flow, angles, args.acceptance, snapshot)
      const previousReview = flow.review
      if (previousReview && previousReview.blocking === blocking && previousReview.snapshot?.id === snapshot.id
        && sameSubmission(previousReview.angles, angles) && sameSubmission(previousReview.acceptance, acceptance)) {
        const diagnostics = acceptanceDiagnostics(flow, acceptance, snapshot)
        // 内容一样的重提也要先问一遍产物自身：门禁从来没开过时，「门禁还开着」
        // 是最坏的一句谎话——它让 Agent 去等一个不存在的签名（N10）。
        const repeatedDefects = artifactDefects(flow, flow.stage)
        if (repeatedDefects.length) {
          return revisionResult(
            { kind: 'review', label: '评审报告', id: previousReview.id, detail: '阻塞 ' + blocking + ' 条' },
            { next: flow.stage, blocking, ...diagnostics },
            repeatedDefects,
            flow,
          )
        }
        const openRequest = gateRequestOf(flow.stages[flow.stage])
        return {
          decision: 'submitted',
          next: flow.stage,
          blocking,
          ...diagnostics,
          submitted: submissionPayload({ kind: 'review', label: '评审报告', id: previousReview.id, detail: '阻塞 ' + blocking + ' 条' }),
          ...(openRequest?.id ? { gateId: openRequest.id } : {}),
          message: '这份评审报告已经提交过（id ' + previousReview.id + '），内容和这次完全相同：本次没有重复提交，也没有覆盖上一份。'
            + '门禁还开着——调用 flowgate_wait 等用户点按钮，不要继续做 S4 的工作。',
        }
      }
      // 读取痕迹随报告一起落盘：事后要回答「这个 pass 是怎么来的」，靠的就是这两项。
      commitStrict(flow, (next, emit) => {
        next.review = { id: randomUUID(), angles, blocking, advisories: tabled.advisories, counts: tabled.counts, round: tabled.round, snapshot, acceptance, missingAngles, unknownAngles, readTrace: { reads: (next.reviewReads ?? []).length, partial: unread.partial }, at: nowIso() }
        next.execution = { status: 'completed', text: '手工评审报告已接收；实际执行证据见验收账本。', stage: 'S3', at: nowIso() }
        emit({ event: EVENT.review_submitted, detail: { angles: angles.length, blocking, advisories: tabled.advisories, round: tabled.round, added: tabled.added, persisting: tabled.persisting, waived: tabled.waived.length } })
      }, '记录评审报告')

      // 交件到此为止：评审报告已落盘，开闸后立刻返回，等签收交给 flowgate_wait。
      const gate = submitGate(flow, 'gate', {
        kind: 'review',
        label: '评审报告',
        id: flow.review?.id ?? '',
        detail: '阻塞 ' + blocking + ' 条',
        tool: 'flowgate_review',
      }, { next: flow.stage, blocking, ...acceptanceDiagnostics(flow, acceptance, snapshot) }, { service, sessionId })
      // 自动通过模式放行时 decision 是 pass/approve，不是 submitted——判断要看「交件这一步成立没有」。
      if (unread.partial.length && gate?.decision !== 'needs-revision' && gate?.decision !== 'stale' && typeof gate.message === 'string') {
        gate.message += unreadPartialNote(unread.partial)
      }
      return gate
    },
  }
}


function testTool(scoped) {
  return {
    name: 'flowgate_test',
    description: [
      '提交 S4 测试报告：交件立即返回（decision=submitted），门禁随之打开；交完调用 flowgate_wait 等用户点「验收通过」或「退回开发修复」。',
      '门禁模式是自动通过时，交件会当场判定：没有阻塞项就立刻放行（decision 是 approve / pass、autoPassed=true、next 是新阶段，不要再调用 flowgate_wait）；有阻塞项就当场返回 halt 与 blockers。',
      '内容与上一份完全相同时不覆盖、不重跑，直接返回已提交。',
      '按测试方向分组，每个验证要点给出 通过 / 失败 / 未覆盖（写在 result 字段：pass / fail / uncovered / excluded）。'
      + '测试要点写 points: [{ id: …, result: "pass" }]，验收项写 acceptance: [{ ac: …, status: "pass", … }]。两个字段不通用，写串了整份报告会被拒绝。',
      '还须提交 acceptance，逐条说明 AC 的 method、status；填 pass 时要给 citations（文件 + 行号 + 该行关键片段），unit/integration 还要给 command 与 exitCode，宿主会核对文件引用与本流程中同命令、同执行目录的最近一次真实结果，静默成功也有效。请按实际执行原文填写命令，子目录使用目录后缀。证据缺失或对不上时请重新运行并提交，或如实记录未覆盖。记为 uncovered 时用 summary 写明原因。version 可省略，省略时工具自动填当前内容快照 id。没有可核对的证据不能填 pass。人工核验结论提交后待用户在工作台确认。',
      '视觉对齐需真实宿主矩形、实际加载的 hostRevision/clientRevision 和视口；静态 CSS 断言不能代替。桌面接入不可用或未认证时如实记 uncovered，不索要不存在的启动链接。',
    ].join(''),
    parameters: {
      type: 'object',
      properties: {
        directions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              points: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string', description: 'flowgate_status 的 testPlan 提供稳定要点 ID。' },
                    point: { type: 'string', description: '没有 id 时按方向内唯一的要点文本匹配。' },
                    result: { type: 'string', enum: ['pass', 'fail', 'uncovered', 'excluded'] },
                    detail: { type: 'string' },
                    excludeReason: { type: 'string', description: 'result=excluded 时必填：环境限制的具体原因（缺依赖、需要网络或特权、需要特定系统、只读沙箱不允许执行）。' },
                  },
                  required: ['result'],
                  anyOf: [{ required: ['id'] }, { required: ['point'] }],
                  additionalProperties: false,
                },
              },
            },
            required: ['id', 'name', 'points'],
            additionalProperties: false,
          },
        },
        acceptance: ACCEPTANCE_SCHEMA,

      },
      required: ['directions'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          decision: { type: 'string', description: SUBMIT_DECISION_DESC },
          revisions: { type: 'array', items: { type: 'string' }, description: REVISIONS_DESC },
          submitted: SUBMITTED_SCHEMA,
          next: { type: 'string' },
          failed: { type: 'number' },
          pointAudit: POINT_AUDIT_SCHEMA,
          message: { type: 'string' },
          autoPassed: {
            type: 'boolean',
            description: 'true 表示这一关是自动通过模式放行的（用户没有点过按钮）。decision 与用户亲手点的值相同，出处看这里。',
          },
          ...GATE_HALT_SCHEMA,
          ...ACCEPTANCE_DIAGNOSTICS_SCHEMA,
        },
        required: ['decision', 'next', 'failed', 'message'],
        additionalProperties: false,
      },
      render(_args, value) {
        return textOut(value.message)
      },
    },
    async execute(args, exec) {
      const { sessionId, cwd } = await sessionOf(scoped, exec)
      const service = SERVICE
      service.hydrate(cwd)
      const flow = requireFlowFor(service, exec)
      requireRunning(flow)
      if (flow.stage !== 'S4') throw new Error('测试报告只在 S4 阶段提交，当前阶段是 ' + flow.stage + '。')

      assertAcceptanceLimits(args.acceptance)
      // 形状坏了当场退回：字段类型错提交方立刻能改，落盘只会留下一条查不清的未覆盖（FD-05）。
      assertEvidenceShape(args.acceptance)
      // R4：证据缺口不再「拦下就 return」。那条路上报告留在盘上却没有任何标记，
      // 门禁没开、工作台一片空白，签收侧只能自己重算一遍判据——于是同一份报告
      // 在两处得到两个结论（交件说缺证据、账本说未覆盖）。现在照常落盘并打标记。
      const submitted = normalizeSubmittedDirections(args.directions)
      // 环境受限的点必须写明原因：不然「排除」只是把未覆盖换了个名字。
      assertExclusions(submitted, args.directions)
      const plan = resolveDirections(flow, service.workspaceOf(flow.cwd))
      const { directions, pointAudit, problems } = bindSubmittedTestPoints(plan, submitted)
      const pointSummary = pointAuditSentence(pointAudit)
      if (problems.length) {
        const listed = problems.slice(0, 12)
        throw new Error([pointSummary, ...listed,
          ...(problems.length > listed.length ? ['另有 ' + (problems.length - listed.length) + ' 处问题。'] : []),
          '本次报告未保存。请查看 flowgate_status 的 testPlan，修正后重新提交。'].join('\n'))
      }
      const failed = directions.reduce(
        (sum, d) => sum + (d.points ?? []).filter((p) => p.result === 'fail').length,
        0,
      )
      const excluded = countExcluded(directions)
      // 与 S3 同理：内容一样就不覆盖，避免中断后的重跑把上一份测试结论顶掉。
      const snapshot = currentSnapshot(flow)
      // 判据与打标是同一件事：不合格的条目带上 rejection，随报告一起落盘。
      // submitGate 随后读 artifactDefects（S4 分支读这个标记）→ 门禁不开。
      // R16：引用对不上与退出码矛盾同一严重度，都在交件期判。判之前要按这次交上来的
      // citations 现读一次源文件——只读盘上的旧报告，新引用永远查不到，每条都会被误判成「不在可核对范围」。
      const records = reportAcceptance(flow, directions, args.acceptance, snapshot)
      const acceptance = annotateEvidenceRejections(flow, records, runtimeOf(flow, records))
      const previousTest = flow.test
      if (previousTest && previousTest.snapshot?.id === snapshot.id
        && sameSubmission(previousTest.directions, directions) && sameSubmission(previousTest.acceptance, acceptance)
        && sameSubmission(previousTest.pointAudit, pointAudit)) {
        const diagnostics = acceptanceDiagnostics(flow, acceptance, snapshot)
        const repeatedDefects = artifactDefects(flow, flow.stage)
        if (repeatedDefects.length) {
          return revisionResult(
            { kind: 'test', label: '测试报告', id: testReportId(previousTest) ?? '', detail: '失败 ' + failed + ' 条' },
            { next: flow.stage, failed, pointAudit, ...diagnostics },
            repeatedDefects,
            flow,
          )
        }
        const openRequest = gateRequestOf(flow.stages[flow.stage])
        return {
          decision: 'submitted',
          next: flow.stage,
          failed,
          pointAudit,
          ...diagnostics,
          submitted: submissionPayload({ kind: 'test', label: '测试报告', id: testReportId(previousTest) ?? '', detail: '失败 ' + failed + ' 条' }),
          ...(openRequest?.id ? { gateId: openRequest.id } : {}),
          message: '这份测试报告已经提交过（快照 ' + (previousTest.snapshot?.id ?? '未知') + '），内容和这次完全相同：本次没有重复提交，也没有覆盖上一份。'
            + '门禁还开着——调用 flowgate_wait 等用户点按钮。' + pointSummary,
        }
      }
      commitStrict(flow, (next, emit) => {
        next.test = { id: randomUUID(), directions, failed, excluded, snapshot, acceptance, pointAudit, at: nowIso() }
        next.execution = { status: 'completed', text: '手工测试报告已接收；实际执行证据见验收账本。', stage: 'S4', at: nowIso() }
        emit({ event: EVENT.test_submitted, detail: { directions: directions.length, failed, excluded } })
      }, '记录测试报告')

      // 交件到此为止：测试报告已落盘，开闸后立刻返回，等签收交给 flowgate_wait。
      const receipt = submitGate(flow, 'gate', {
        kind: 'test',
        label: '测试报告',
        id: testReportId(flow.test) ?? '',
        detail: '失败 ' + failed + ' 条',
        tool: 'flowgate_test',
      }, { next: flow.stage, failed, pointAudit, ...acceptanceDiagnostics(flow, acceptance, snapshot) }, { service, sessionId })
      return receipt.message.includes(pointSummary) ? receipt : { ...receipt, message: pointSummary + '\n' + receipt.message }
    },
  }
}

/**
 * 签收：门禁已经由交件工具打开，这里只负责挂起等用户点按钮。
 *
 * 与四个交件工具的分工是这次拆分的全部意义：交件不等，所以交件不会中断、也不会被重跑；
 * 只有这里会中断，而中断时返回的 submitted 回执说明产物早就交上去了。
 */
function waitTool(scoped) {
  return {
    name: 'flowgate_wait',
    description: [
      '等用户在当前阶段的门禁上点按钮，并把决定带回来。',
      '交件工具（flowgate_doc / flowgate_gate / flowgate_review / flowgate_test）会立即返回「已提交」，交完必须调用本工具，否则流程停在这里没人往下走。',
      '调用前不要重复提交产物：产物已经落盘，重跑只会覆盖它并白烧一轮。',
      '传入交件时返回的 gateId 等待对应门禁。若已签收，则直接返回该门禁的决定回执。省略时只处理当前阶段的门禁。',
      '自动模式下，普通交件已经当场判定，无需再调用本工具。S1 命令增补轮认领完毕后调用本工具获取当场判定，省略旧门禁的 gateId。',
    ].join(''),
    parameters: {
      type: 'object',
      properties: {
        gateId: {
          type: 'string',
          description: '交件时返回的门禁 id：确认等的是同一张闸，而不是被别的等待顶掉。',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          decision: { type: 'string', description: WAIT_DECISION_DESC },
          alignment: ALIGNMENT_SCHEMA,
          advisoryAcceptance: ADVISORY_ACCEPTANCE_SCHEMA,
          revisions: { type: 'array', items: { type: 'string' }, description: REVISIONS_DESC },
          submitted: SUBMITTED_SCHEMA,
          stage: { type: 'string' },
          next: { type: 'string' },
          preset: { type: 'string' },
          frozen: { type: 'boolean' },
          blocking: { type: 'number' },
          failed: { type: 'number' },
          scopeRisks: {
            type: 'array',
            items: { type: 'string' },
            description: 'S1 批准前静态体检出的验收方案缺口（每条一句）。空数组表示没有发现缺口。',
          },
          message: { type: 'string' },
          ...GATE_HALT_SCHEMA,
        },
        required: ['decision', 'message'],
        additionalProperties: false,
      },
      render(_args, value) {
        return textOut(value.message)
      },
    },
    async execute(args, exec) {
      const { sessionId, cwd } = await sessionOf(scoped, exec)
      const service = SERVICE
      service.hydrate(cwd)
      const flow = requireFlowFor(service, exec)
      const stage = flow.stage
      const gateId = typeof args.gateId === 'string' && args.gateId ? args.gateId : undefined
      const receipt = gateReceiptOf(flow, gateId)
      if (receipt) return receipt
      if (flow.pausedAt) throw new Error(FLOW_PAUSED_MESSAGE)
      const current = gateRequestOf(flow.stages[stage])
      if (flow.finished || (gateId && (gateId !== current?.id || current.endKind === 'blocked' || current.endKind === 'decided'))) {
        return { decision: 'stale', stage, next: flow.finished ? 'done' : stage, ...(gateId ? { gateId } : {}),
          message: '这张门禁没有可读取的决定，也不是当前可签收的门禁。请读取 flowgate_status 核对当前阶段。' }
      }

      // 没有产物就挂起，等的是一个永远不会出现的按钮：当场说清，别让 Agent 卡到超时。
      const ready = stage === 'S1' ? Boolean(flow.doc?.html && !flow.doc?.decision) : gateArtifactReady(flow)
      if (!ready) {
        return {
          decision: 'stale',
          stage,
          message: (stage === 'S1' ? docBlockedLines(flow).join('\n') : '')
            || (stage === 'S1'
              ? '当前在 S1（需求分析），还没有提交对齐确认（flowgate_doc）。先交件，再调用 flowgate_wait。'
              : gateNoArtifactNote(flow)),
        }
      }

      // 产物自己没站住时不能等：门禁根本没开，等的是一个不会来的签名（N10）。
      // 放在 ready 之后判：「没交」与「交了但没站住」对 Agent 是两件事，
      // 前者该先交件，后者该先修产物。
      const defects = stage === 'S1' ? [] : artifactDefects(flow, stage)
      if (defects.length) {
        return {
          decision: 'needs-revision',
          stage,
          revisions: defects,
          message: '本阶段产物已经保存，但它自己还没有站住，门禁没有打开：'
            + defects.map((item, index) => '（' + (index + 1) + '）' + item).join(' ')
            + ' 这里不挂起——先把上面的问题补齐并重新交件，再回来等签收。',
        }
      }

      return waitForGate(service, flow, sessionId, exec, gateId ?? current?.id, stage)
    },
  }
}



/**
 * 放弃当前流程。用户在工作台点「放弃这次流程」，或 Agent 判断需求已被取消时调用。
 * 宿主会把挂起的门禁工具一起叫醒，所以不会有人等一个永远不会来的按钮。
 */
/** S1 增补轮：刚补进清单、还没批准的那批命令，以及它们被谁认领了。 */
function supplementView(flow) {
  const supplement = flow?.scopeCycle?.supplement
  const commands = Array.isArray(supplement?.commands) ? supplement.commands : []
  if (!commands.length) return null
  const setup = commands.filter((command) => !evidenceSignalOf(command).ok)
  const assigned = Array.isArray(supplement.assigned) ? supplement.assigned : []
  return {
    commands,
    setup,
    assigned: assigned.filter((item) => evidenceSignalOf(item.command).ok)
      .map((item) => ({ command: item.command, acs: item.acs ?? [], at: item.at ?? null })),
    remaining: remainingSupplementCommands(supplement),
    by: supplement.by ?? 'user',
    at: supplement.at ?? null,
  }
}

function supplementNextStep(flow, view) {
  const wait = flow.gateMode === 'auto'
    ? '调用 flowgate_wait 获取 S1 当场判定结果。'
    : '调用 flowgate_wait 等 S1 门禁，由用户重新批准。'
  if (view?.remaining.length) {
    return '还有 ' + view.remaining.length + ' 条没人认领：' + view.remaining.join('、') + '。'
      + '先用 flowgate_supplement 指认这些证据命令，再' + wait
      + (flow.gateMode === 'manual' ? '由用户点「批准并冻结 scope」。' : '')
  }
  const ready = view?.assigned.length ? '需指认的补录命令都有人作证了。' : ''
  return ready + wait + '沿用已提交的对齐确认。'
}

function supplementSetupNote(view) {
  return view?.setup.length ? '纯准备命令随 S1 重新批准，无需指认：' + view.setup.join('、') + '。' : ''
}

function supplementLines(flow) {
  const view = supplementView(flow)
  if (!view) return []
  const approval = flow.gateMode === 'auto' ? 'S1 门禁会当场判定' : '等用户重新批准'
  return [
    'S1 增补轮：命令清单刚补了 ' + view.commands.length + ' 条，' + approval + '；不重写对齐确认，也不重跑追问。',
    supplementSetupNote(view),
    supplementNextStep(flow, view),
  ].filter(Boolean)
}

function allCommandCandidates(profile) {
  const { items, total } = commandCandidates(profile, { limit: Number.MAX_SAFE_INTEGER })
  return { total, items: items.map(({ command, from, body }) => ({ command, from, body })) }
}

function candidateLines({ items, total }) {
  if (!total) return []
  const lines = ['这个仓库里能跑的命令（系统读出来的，不是猜的）：可以直接抄进 scope.commands；清单外的也能写，但要标清出处。']
  for (const item of items.slice(0, CANDIDATE_MESSAGE_LIMIT)) {
    lines.push('- ' + item.command + '（出处：' + item.from + (item.body ? '；脚本：' + item.body : '') + '）')
  }
  if (total > CANDIDATE_MESSAGE_LIMIT) lines.push('完整 ' + total + ' 条见 flowgate_status 的 candidates 字段。')
  return lines
}

// 候选表的另一半：Agent 写的出处系统认不认。不拦批准，只把结论交回给它——
// 写错出处不会让命令跑不起来，但会让后来的人查不到它从哪来。
function commandSourceVerdicts(flow, profile = projectProfile(flow.cwd)) {
  const draft = flow.scopeCycle.draft
  const declaredNewFiles = draft.command_sources?.some(({ from }) => from?.startsWith('new-file:'))
  let root
  if (declaredNewFiles) {
    try { root = realpathSync(flow.cwd) } catch { /* 未能核验工作区，不把任何文件判为新建。 */ }
  }
  const newFiles = root ? draft.files_expected_to_change.filter((path) => changeMetadata(flow.cwd, root, path).kind === 'absent') : []
  return sourceVerdicts(draft.commands, draft.command_sources, profile, { newFiles, scopeFiles: draft.files_expected_to_change })
}

function sourceLines(flow, profile) {
  if (!flow.scopeCycle?.draft) return []
  const verdicts = commandSourceVerdicts(flow, profile)
  if (!verdicts.unverified.length) return []
  return [
    '这些命令标的出处对不上系统读出来的候选表：'
      + verdicts.unverified.map((item) => item.command + '（标的是 ' + (item.from || '空')
        + (item.reason ? '，' + item.reason : '') + '）').join('；')
      + '。请按实际出处填写：仓库已有的命令照抄候选表出处，本轮新建且列入文件清单的脚本填 new-file:<路径>，确实来自外部资料时填 manual:<说明>。',
  ]
}

function ownershipLines(flow) {
  const draft = flow.scopeCycle?.draft
  if (!draft) return []
  const { orphanFiles } = scopeOwnership(draft.acceptance_criteria, draft.files_expected_to_change, [])
  const lines = []
  if (orphanFiles.length) {
    lines.push('这几份文件没有任何验收标准说要改它：' + orphanFiles.join('、')
      + '。一个文件如果连「为哪条验收标准服务」都答不上来，它就是一份没人能说明用途的授权。'
      + '确实要改就把路径写进对应验收标准的 verification.files；只是读来核对结果的话，从清单里去掉。')
  }
  return lines
}

function intakeLines(flow) {
  const coverage = intakeCoverage(flow.grill.answered)
  const lines = ['S1 必答面：以下是带 topic 的追问覆盖记录，供需求核对。缺少记录本身不阻塞交件。']
  for (const item of S1_INTAKE) {
    const asked = coverage.asked.some((entry) => entry.key === item.key)
    lines.push('- ' + (asked ? '已记录：' : '未记录：') + item.label + '（' + item.hint + '）')
  }
  lines.push('已确认的事项写进 decisions，自行补全的前提写进 assumptions，用户「先不定」的事项写进 open_questions。', GRILL_FORMAT_HINT)
  // FG-E05：本轮追问失败过几次要先说在前面——问题里出现用户没见过的说法，他自己会反问。
  const wording = grillWordingOf(flow)
  if (wording) {
    lines.push(wording.count >= 2
      ? '本轮追问失败 ' + wording.count + ' 次：用户多次反问（最近一次「' + wording.question + '」）。这一项别再换问法，把推荐项摊给用户（按推荐定 / 先不定）。'
      : '本轮追问失败 ' + wording.count + ' 次：用户反问「' + wording.question + '」。下一问用大白话——不出现类名、函数名、文件路径、协议名；术语非用不可时在同一句里解释。')
  }
  return lines
}

function resumeHintOf(flow) {
  // 两种待答都要算：pending 是卡片还开着，reask 是用户说过「先不定」、卡片已收起但这一项没定。
  if (flow.stage === 'S1' && (flow.grill?.pending || flow.grill?.reask)) return '处理待回答的需求问题。'
  if (flow.stages[flow.stage]?.gate === 'pending' && gateArtifactReady(flow)) return '查看当前门禁，并用 flowgate_wait 等待签收。'
  return {
    S1: '梳理需求并提交对齐确认（flowgate_doc）。',
    S2: '继续当前轮开发，完成后提交开发摘要（flowgate_gate）。',
    S3: '继续当前轮评审并提交评审报告（flowgate_review）。',
    S4: '继续当前轮测试并提交测试报告（flowgate_test）。',
  }[flow.stage]
}

function pausedSummary(flow, hint) {
  const head = '已暂停于 ' + flow.stage + ' 第 ' + stageRoundOf(flow) + ' 轮'
  // 存储失败导致的暂停不能只说「恢复后先做」：那时进度可能根本没存上，
  // 先恢复等于让 Agent 踩在内存里的状态上继续往前跑。
  if (flow.pauseReason === 'storage') {
    return head + '：状态写盘失败，当前进度可能没存上。先确认存储可用（磁盘空间 / 权限 / 另一个宿主是否卡住），再恢复。' +
      '恢复后先做：' + hint
  }
  // 追问超时的暂停不是用户踩的刹车，是流程在等人：那道题没清，恢复后要接着问。
  if (flow.pauseReason === 'ask-timeout') {
    return head + '：这道追问等到上限也没人应答（你当时不在），流程停下来等你。那道题还留着，恢复后会重新问你一遍。' +
      '恢复后先做：' + hint
  }
  // 同一项两次「先不定」：不是出错，是这件事只有用户能定。停下来，别绕过去。
  if (flow.pauseReason === 'open-question') {
    return head + '：同一项你两次都说「先不定」，流程停在这——这一项不定，流程就停在这。' +
      '恢复后 Agent 会再问一次，你这次定下来它才能往下走。' +
      '恢复后先做：' + hint
  }
  return head + '，恢复后先做：' + hint
}

function pauseTool(scoped) {
  return pauseControlTool(scoped, true)
}

function resumeTool(scoped) {
  return pauseControlTool(scoped, false)
}

function pauseControlTool(scoped, pause) {
  return {
    name: pause ? 'flowgate_pause' : 'flowgate_resume',
    description: pause
      ? '主动暂停当前流程，可记下一步。暂停期间交件和推进都要等用户在工作台点「恢复」。'
      // R14：恢复是用户的动作，不是 Agent 的。工具留着不是为了能用，是为了让 Agent
      // 一眼看到边界：调它只会拿到一句拒绝，不会改流程状态。
      : '不会恢复流程：暂停只能由用户在工作台门禁上点「恢复」解除，Agent 不能自己松开刹车。调用本工具一律失败并说明原因，不要重试。',
    parameters: {
      type: 'object',
      properties: pause ? { resumeHint: { type: 'string', description: '恢复后第一步，留空则按当前阶段生成。' } } : {},
      required: [],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          changed: { type: 'boolean' }, paused: { type: 'boolean' },
          flowId: { type: 'string' }, message: { type: 'string' },
        },
        required: ['changed', 'paused', 'flowId', 'message'],
        additionalProperties: false,
      },
      render(_args, value) { return textOut(value.message) },
    },
    async execute(args, exec) {
      const { cwd } = await sessionOf(scoped, exec)
      const service = SERVICE
      service.hydrate(cwd)
      const flow = requireFlowFor(service, exec)
      // R14：恢复方向是单向的——用户按下暂停，只有用户能松开。
      //
      // 不做「恢复要带 expected」那一版：pauseControl.payload.expected 本来就是投影给界面
      // 按钮的，Agent 走 state 接口一样读得到，凭据防的是重放与过期确认，不是防越权。
      // 所以恢复通道对 Agent 直接关闭，只留一句说清为什么的话。
      if (!pause) {
        throw new Error('恢复只能由用户在工作台门禁上点「恢复」：暂停是用户踩的刹车，Agent 不能自己松开。'
          + '这条工具留着是为了让你一眼看到这一点——调用它不会恢复流程，也不要重试；'
          + '需要用户恢复时，直接在会话里用原生 ask_user_question 问（用户就在会话里），需要卡片时才用 flowgate_ask。')
      }
      return service.setPaused(flow, true, { hint: args?.resumeHint })
    },
  }
}

/**
 * 被拒命令的表态工具。
 *
 * 门禁上「补 / 不补」本来是用户的一次显式选择，但用户不在时 Agent 只能干等：
 * 它既不能替用户批准，也没有办法承认「这条命令我确实不该用」。
 * 结果是同一个缺口在每个阶段重问一遍，或者 Agent 反复重试同一条被拒命令。
 *
 * 这里给 Agent 一个表态入口，两种动作都不越权：
 * - supplement 只是把命令补进清单，scope 立刻解冻、退回 S1，仍需用户批准；
 * - decline 记录不补，命令仍然被拒，验收状态由提交的证据决定。
 * 两条都写进审计事件，by 记 'agent'，与用户点按钮分得开（G58）。
 */
/**
 * S1 增补轮（G61）：把补进清单的命令挂到具体验收标准上。
 *
 * 补录仍然要回 S1 重新批准——授权边界必须重新过一遍——但不重走对齐确认与追问：
 * 文档原文、三份追问清单、必答面覆盖都还在，只有清单变了。这个工具只做一件事：
 * 声明「这条命令证明哪一条验收标准」；举证由系统核对，不采信 Agent 自报的结论。
 */
function supplementTool(scoped) {
  return {
    name: 'flowgate_supplement',
    description: [
      '把刚补进 scope 清单、还没批准的证据命令挂到具体验收标准上（assignments: [{ command, acs }]）。',
      '补录之后流程回到 S1，但不重走对齐确认与追问：文档原文、三份追问清单、必答面覆盖都还在，只有清单变了。',
      '纯准备命令随 S1 重新批准，禁止指认为验收证据。包含准备命令的指认请求会整批拒绝。',
      '待指认的证据命令可在 flowgate_status 检查。完成指认后调用 flowgate_wait，只补录准备命令时可直接调用 flowgate_wait。',
      '证据命令只能挂到 unit / integration 的验收标准上。',
      '全部指认完之后调用 flowgate_wait。自动模式当场判定，手动模式由用户重新批准。不要重写对齐确认——flowgate_doc 会重算整份 scope，等于白走这一轮。',
    ].join(''),
    parameters: {
      type: 'object',
      properties: {
        assignments: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              command: { type: 'string', description: '这次补进清单的命令原文（与清单里一致，可带目录后缀）。' },
              acs: { type: 'array', items: { type: 'string' }, description: '这条命令证明的验收标准 id，至少一条。' },
            },
            required: ['command', 'acs'],
            additionalProperties: false,
          },
          description: '每条补录的证据命令挂到哪几条验收标准上。',
        },
      },
      required: ['assignments'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          changed: { type: 'boolean' },
          assigned: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                command: { type: 'string' },
                acs: { type: 'array', items: { type: 'string' } },
              },
              required: ['command', 'acs'],
              additionalProperties: false,
            },
          },
          remaining: { type: 'array', items: { type: 'string' } },
          message: { type: 'string' },
        },
        required: ['changed', 'assigned', 'remaining', 'message'],
        additionalProperties: false,
      },
      render(_args, value) { return textOut(value.message) },
    },
    async execute(args, exec) {
      const { cwd } = await sessionOf(scoped, exec)
      const service = SERVICE
      service.hydrate(cwd)
      const flow = requireFlowFor(service, exec)
      requireRunning(flow)
      const assignments = Array.isArray(args?.assignments) ? args.assignments : null
      if (!assignments) throw new Error('assignments 必须是数组：每条写 command 与 acs。')
      const result = assignSupplementCommands(flow, assignments)
      const lines = ['已把 ' + result.assigned.length + ' 条命令挂到验收标准上：']
      for (const item of result.assigned) lines.push('- ' + item.command + ' → ' + item.acs.join('、'))
      const view = supplementView(flow)
      if (view?.setup.length) lines.push(supplementSetupNote(view))
      lines.push(supplementNextStep(flow, view))
      return { changed: true, assigned: result.assigned, remaining: result.remaining, message: lines.join('\n') }
    },
  }
}

/** 工作台和状态工具共用同一份待补视图。 */
function pendingCommandsOf(flow) {
  if (flow.finished) return []
  const queued = uncoveredScopeCommands(flow.scopeCycle?.pendingCommands, flow.scope?.data)
  if (!queued.length) return []
  const context = commandSupplementContext(flow)
  // 有效性校验要读仓库（scripts / PATH），整批共用一次。
  context.project = projectProfile(flow.cwd)
  const supplementConsequence = (flow.stage === 'S1' ? '补录后需重新批准范围。' : '补录会退回需求分析重新批准范围，本轮评审与测试需要重跑。')
    + '命令在批准前仍会被拒绝。'
  const declineConsequence = '不补时命令仍会被拒绝。验收按实际证据判断，缺少有效证据的验收项通过原渠道记录。'
  return queued.map((entry) => {
    const supplement = assessCommandSupplement(flow.cwd, entry, context)
    // 能否实际执行只影响补录按钮，跑不起来的命令依然可见。
    const unusable = supplement.ok ? commandUsableIssue(supplement.text, context.project) : null
    return {
      ...entry, selectionKey: queuedCommandKey(entry),
      canSupplement: supplement.ok && !unusable,
      supplementEntry: supplement.ok ? supplement.text : null,
      supplementIssue: supplement.ok ? unusable : { code: supplement.code, message: supplement.message },
      supplementCapacity: context.remaining,
      supplementConsequence,
      declineConsequence,
    }
  })
}

function declinedCommandStatusOf(flow) {
  if (!isLive(flow)) return []
  const scope = flow.scope?.data
  const criteria = normalizeCriteria(scope?.acceptance_criteria)
  return uncoveredScopeCommands(flow.scopeCycle?.declinedCommands, scope).map((entry) => {
    const dir = entry.dir ?? null
    const uncoveredAcs = dir !== null && !entry.directoryError && !entry.truncated
      ? criteria.filter(({ verification }) => scopeCommandCoveredInDirectory(verification.commands ?? [], entry.command, dir))
        .map(({ id }) => id).filter(Boolean)
      : []
    return {
      command: entry.command,
      dir: dir ?? '',
      stage: entry.deniedStage ?? entry.stage,
      selectionKey: queuedCommandKey(entry),
      uncoveredAcs: [...new Set(uncoveredAcs)],
    }
  })
}

function pendingFileList(flow) {
  if (flow.finished) return []
  return uncoveredScopeFiles(flow.scopeCycle?.pendingFiles, flow.scope?.data)
    .map((entry) => ({ ...entry, selectionKey: queuedFileKey(entry) }))
}

const PENDING_FILE_LOOKUP = '可从拒绝回执或 flowgate_status.pendingFiles 复制 selectionKey。'

function pendingFileInputHint(keys = []) {
  const example = JSON.stringify({ action: 'decline', files: [keys[0] ?? 'src/example.js'] })
  return 'files 必须是非空的 selectionKey 字符串数组。例如 ' + example + '。' + PENDING_FILE_LOOKUP
    + (keys.length ? ' 当前可选 selectionKey：' + JSON.stringify(keys) : '')
}

function filesTool(scoped) {
  const strings = { type: 'array', items: { type: 'string' } }
  return {
    name: 'flowgate_files',
    description: [
      '处理真实被拒的待补文件。用 flowgate_status 的 pendingFiles 查看 selectionKey。',
      'supplement 须点名已冻结的验收标准。自动模式举证通过后原地补入 S2，每步确认模式登记申请等用户批准，期间可继续已有授权内的工作。',
      'decline 表示不补，文件仍然不可写。',
    ].join(''),
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['supplement', 'decline'] },
        files: { ...strings, minItems: 1, description: pendingFileInputHint() },
        acceptance: { ...strings, description: '申请补录时关联的已冻结验收标准 ID，例如 ["AC-1"]。' },
      },
      required: ['action', 'files'], additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          action: { type: 'string' }, changed: { type: 'boolean' }, files: strings, requested: strings,
          remaining: strings, awaiting: { type: 'string', enum: ['user', 'none'] },
          approvedBy: { type: 'string', enum: ['auto'] },
          basis: { type: 'array', items: {
            type: 'object', properties: { file: { type: 'string' }, acs: strings },
            required: ['file', 'acs'], additionalProperties: false,
          } },
          message: { type: 'string' },
        },
        required: ['action', 'changed', 'files', 'requested', 'remaining', 'awaiting', 'message'],
        additionalProperties: false,
      },
      render(_args, value) { return textOut(value.message) },
    },
    async execute(args, exec) {
      const { cwd } = await sessionOf(scoped, exec)
      const service = SERVICE
      service.hydrate(cwd)
      const flow = requireFlowFor(service, exec)
      requireRunning(flow)
      const { action, files, acceptance } = args
      const keys = pendingFileList(flow).map((entry) => entry.selectionKey)
      if (!Array.isArray(files) || !files.length || files.some((key) => typeof key !== 'string' || !key.trim())) {
        throw new Error(pendingFileInputHint(keys))
      }
      const allowed = new Set(keys)
      if (files.some((key) => !allowed.has(key))) {
        throw new Error('只能选择待补清单里已有的 selectionKey。' + pendingFileInputHint(keys))
      }
      if (action !== 'decline' && action !== 'supplement') throw new Error('不支持的文件补录动作。')
      const result = action === 'decline'
        ? declineScopeFiles(service, flow, flow.sessionId, files, 'agent')
        : supplementScopeEntries(service, flow, flow.sessionId, files, 'agent', acceptance)
      const affected = result.files ?? result.declined ?? []
      const requested = result.requested ?? []
      const remaining = pendingFileList(requireFlowFor(service, exec)).map((entry) => entry.selectionKey)
      const message = action === 'decline'
        ? '已记录不补：' + affected.join('、') + '。这些路径仍不可写。'
        : requested.length
          ? '补录申请已登记：' + requested.join('、') + '。用户在 S2 批准后才可写，期间可继续已授权的工作。'
          : affected.length
            ? '已在 S2 自动批准补录：' + affected.join('、') + '。批准依据：'
              + (result.acceptance ?? []).map((proof) => proof.file + ' → ' + proof.acs.join('、')).join('；') + '。'
            : '待补队列已与冻结清单对齐。'
      return {
        action, changed: result.changed ?? Boolean(affected.length || requested.length), files: affected,
        requested, remaining, awaiting: requested.length ? 'user' : 'none', message,
        ...(action === 'supplement' && affected.length ? { approvedBy: 'auto', basis: result.acceptance ?? [] } : {}),
      }
    },
  }
}

function commandsTool(scoped) {
  return {
    name: 'flowgate_commands',
    description: [
      '对被拒的变更性命令表态：action=supplement 补进 scope 清单，action=decline 明确不补。',
      '命令被拒后进入待补清单，flowgate_status 的 pendingCommands 里能查到（每条带 selectionKey）。',
      '待补清单里有命令时，你可以主动提交补录申请。补录只能针对真的被拒过一次的命令：清单里没有的东西补不进去。',
      '补录会解冻 scope 并回到 S1 重新判定，冻结前这些命令仍然不能用。界面会标记「Agent 申请」或用户补录。',
      'S1 增补轮沿用对齐确认。用 flowgate_supplement 指认补录的证据命令，再调用 flowgate_wait。只补录纯准备命令时可直接调用 flowgate_wait。自动模式当场判定，手动模式由用户重新批准。',
      'decline 记录不补，命令仍然被拒。S4 拒收清单外命令提供的通过证据，请使用已授权且能证明该验收项的命令。',
      'action=trim 收回一条没人依赖的命令授权：清单写宽了、某条命令没有任何验收标准引用，可以就地删掉，不用退回 S1、也不作废已有产物。被验收标准引用的命令删不掉——那是需求变更，先改那条验收标准。',
      'commands 省略表示待补清单里的全部命令；每条写 selectionKey 或命令原文都可以。',
    ].join(''),
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['supplement', 'decline', 'trim'],
          description: 'supplement：把待补清单里的命令补进清单（scope 解冻、退回 S1 等用户批准，界面会标成「Agent 申请」）。decline：明确不补（之后仍然被拒）。trim：收回清单里没人依赖的命令（不退回、不作废产物；被验收标准引用的删不掉）。',
        },
        commands: {
          type: 'array',
          items: { type: 'string' },
          description: '要处理的命令：selectionKey 或命令原文。省略表示待补清单里的全部命令（trim 时表示清单里的全部命令）。',
        },
        reason: { type: 'string', description: 'decline 时说明为什么不补（写进返回的 message，便于向用户交代）。' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          action: { type: 'string' },
          changed: { type: 'boolean' },
          commands: { type: 'array', items: { type: 'string' } },
          remaining: { type: 'number' },
          rolledBack: { type: 'boolean' },
          pending: { type: 'array', items: { type: 'string' } },
          message: { type: 'string' },
        },
        required: ['action', 'changed', 'commands', 'remaining', 'message'],
        additionalProperties: false,
      },
      render(_args, value) { return textOut(value.message) },
    },
    async execute(args, exec) {
      const { sessionId, cwd } = await sessionOf(scoped, exec)
      const service = SERVICE
      service.hydrate(cwd)
      const flow = requireFlowFor(service, exec)
      requireRunning(flow)
      const action = args?.action
      if (action !== 'supplement' && action !== 'decline' && action !== 'trim') {
        throw new Error('action 只能是 supplement（补进清单）、decline（明确不补）或 trim（收回没人依赖的命令）。')
      }
      const wanted = Array.isArray(args?.commands)
        ? args.commands.map((item) => String(item ?? '').trim()).filter(Boolean)
        : null
      if (wanted && !wanted.length) throw new Error('commands 传了空数组：要么省略表示全部，要么至少写一条。')
      const before = flow.stage
      if (action === 'supplement') {
        const result = supplementScopeCommands(service, flow, sessionId, wanted, 'agent')
        const next = requireFlowFor(service, exec)
        const pending = pendingCommandList(next)
        const rolledBack = before !== 'S1'
        const view = supplementView(next)
        const message = '已把 ' + result.commands.length + ' 条命令补进 scope 清单：' + result.commands.join('、') + '。'
          + (rolledBack ? '流程退回 S1。' : '清单回到未批准状态。')
          + '批准前这些命令仍然不能用。' + supplementSetupNote(view) + supplementNextStep(next, view)
          + (pending.length ? '待补清单还剩 ' + pending.length + ' 条：' + pending.join('、') + '。' : '待补清单已清空。')
        return { action, changed: true, commands: result.commands, remaining: pending.length, rolledBack, pending, message }
      }
      if (action === 'trim') {
        const trimmed = trimScopeCommands(service, flow, sessionId, wanted)
        const left = trimmed.remaining
        const message = '已收回 ' + trimmed.commands.length + ' 条命令的授权：' + trimmed.commands.join('、') + '。'
          + 'scope 就地重新冻结，流程不用退回 S1，已有产物也不作废；这些命令之后会被拒绝。'
          + (left.length ? '清单还剩 ' + left.length + ' 条：' + left.join('、') + '。' : '清单里已经没有命令了。')
        return { action, changed: true, commands: trimmed.commands, remaining: left.length, pending: pendingCommandList(requireFlowFor(service, exec)), message }
      }
      const result = declineScopeCommands(service, flow, sessionId, wanted, 'agent')
      const next = requireFlowFor(service, exec)
      const pending = pendingCommandList(next)
      const reason = typeof args?.reason === 'string' && args.reason.trim()
        ? '（理由：' + args.reason.trim() + '）'
        : ''
      const message = '已明确不补 ' + result.declined.length + ' 条命令' + reason + '：' + result.declined.join('、') + '。'
        + '它们之后仍然会被拒绝。如果 S4 把它们作为通过证据，会因命令不在授权清单内而拒收这条证据。请使用已授权且能证明该验收项的命令。'
        + (pending.length ? '待补清单还剩 ' + pending.length + ' 条：' + pending.join('、') + '。' : '待补清单已清空。')
      return { action, changed: true, commands: result.declined, remaining: pending.length, pending, message }
    },
  }
}

/**
 * 未登记工具的表态通道（G67）。
 *
 * 默认拒绝本身不改：插件不认识一个工具，就没有证据说明它不会写盘。但 Agent 侧
 * 原来只有一句「你可以去改源码」，用户侧看不到「这条流程被什么拦过」。这个工具
 * 只做一件事——把工具名与理由交给用户，放行仍然只能由用户在只读豁免里做出。
 */
function allowTool(scoped) {
  return {
    name: 'flowgate_allow_tool',
    description: [
      '为已登记的可豁免只读工具提交申请，由用户在工作台「阶段设置 → 只读豁免」确认。',
      '这不是放行：请求只落成一条待确认记录，用户确认之前这个工具仍然被拒。',
      '被拒的工具名可以在 flowgate_status 的 toolDenials 里查到；同一个工具不要反复重试，重试不会改变结果。',
      '写工具、shell 与流程自身的状态工具不接受这种豁免——那条路走不通，请改用已登记写工具并按 scope 声明文件。',
    ].join(''),
    parameters: {
      type: 'object',
      properties: {
        tools: {
          type: 'array',
          items: { type: 'string' },
          description: '要声明的工具名（就是被拒时文案里点名的那个），一次最多 12 个。',
        },
        reason: { type: 'string', description: '为什么认为它只读：用户要凭这句话做决定，不能空着。' },
      },
      required: ['tools', 'reason'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          changed: { type: 'boolean' },
          requested: { type: 'array', items: { type: 'string' } },
          pending: { type: 'array', items: { type: 'string' } },
          message: { type: 'string' },
        },
        required: ['changed', 'requested', 'pending', 'message'],
        additionalProperties: false,
      },
      render(_args, value) { return textOut(value.message) },
    },
    async execute(args, exec) {
      const { sessionId, cwd } = await sessionOf(scoped, exec)
      const service = SERVICE
      service.hydrate(cwd)
      const flow = requireFlowFor(service, exec)
      requireRunning(flow)
      const wanted = Array.isArray(args?.tools)
        ? args.tools.map((item) => String(item ?? '').trim()).filter(Boolean)
        : []
      if (!wanted.length) throw new Error('tools 不能为空：请写清被默认拒绝的那个工具名。')
      const reason = String(args?.reason ?? '').trim()
      if (!reason) throw new Error('reason 不能为空：用户要凭这句话判断这个工具会不会写盘。')
      const result = requestToolAllowlist(service, flow, sessionId, wanted, reason)
      const message = result.requested.length
        ? '已把 ' + result.requested.join('、') + ' 的只读申请交给用户，理由：' + reason + '。'
          + '用户在「工作台 → 阶段设置 → 只读豁免」确认后才生效；在那之前它仍然被默认拒绝，'
          + '请不要重复重试，也不要换个写法绕过。'
        : '这些工具已经在豁免名单里了，不需要再申请：' + result.pending.join('、') + '。'
      return { changed: result.requested.length > 0, requested: result.requested, pending: result.pending, message }
    },
  }
}

/**
 * 待补清单的可读写法：命令原文 + 目录后缀，与 flowgate_status 的 pendingCommands 对齐。
 */
function pendingCommandList(flow) {
  return uncoveredScopeCommands(flow.scopeCycle?.pendingCommands, flow.scope?.data)
    .map((entry) => entry.command + (entry.dir && entry.dir !== '.' ? ' [' + entry.dir + ']' : ''))
}
function cancelTool(scoped) {
  return {
    name: 'flowgate_cancel',
    description: [
      '放弃当前会话里正在进行的四阶段流程。',
      '流程标记为已放弃、解冻 scope、写一条 flow.cancelled 审计事件；之后可以重新启动新流程。',
      '用户在工作台门禁面板点「放弃这次流程」时不需要调用本工具，那是同一件事的界面入口。',
    ].join(''),
    parameters: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: '放弃的原因；会写入审计流水。' },
      },
      required: [],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          cancelled: { type: 'boolean' },
          flowId: { type: 'string' },
          message: { type: 'string' },
        },
        required: ['cancelled', 'flowId', 'message'],
        additionalProperties: false,
      },
      render(_args, value) {
        return textOut(value.message)
      },
    },
    async execute(args, exec) {
      const { sessionId, cwd } = await sessionOf(scoped, exec)
      const service = SERVICE
      service.hydrate(cwd)
      // 放弃也走同一句前闸：库读不了时说「读不到」，别让用户以为这条流程不存在、转头去开新的。
      requireStorageReadable(service, cwd)
      const flow = service.get(sessionId)
      if (!flow) throw new Error('当前会话没有流程。')
      if (flow.finished) {
        return { cancelled: false, flowId: flow.id, message: '流程已经结束，不需要再放弃。' }
      }
      requireRunning(flow)
      // R8：放弃流程是主会话的决定。子代理退出后流程会僵在这里没人管，
      // 所以它只能读状态、不能替主会话收尾。
      requireOwnSession(service, exec)
      cancelFlow(flow, args.reason)
      // 与界面按钮走同一条收尾路径：叫醒所有挂起的工具。
      // 这里显式传 null（任意等待器）：放弃流程要连追问卡片一起作废，
      // 所以不能只发给门禁——这是全库唯一一处「谁在等都算」的地方。
      service.gates.notify(sessionId, { type: 'signal', signal: 'cancelled' }, null)
      return {
        cancelled: true,
        flowId: flow.id,
        message: '已放弃流程 ' + flow.id + '。scope 已解冻，可以重新启动新流程。',
      }
    },
  }
}

const ADVISORY_ACCEPTANCE_SCHEMA = {
  type: 'object',
  properties: {
    reviewId: { type: 'string' },
    advisoryIds: { type: 'array', items: { type: 'string' } },
    version: { type: 'string' },
    at: { type: 'string' },
  },
  required: ['reviewId', 'advisoryIds', 'version', 'at'],
  additionalProperties: false,
}

function reviewRunTool(scoped) {
  return {
    name: 'flowgate_review_run',
    description: [
      'S3 评审的宿主驱动版本：宿主为每个启用的评审角度 spawn 一个只读子代理，',
      '收集结构化报告后聚合，落盘后在同一次调用里挂起等签收（与 flowgate_review + flowgate_wait 分两步不同）；',
      '等待被中断时返回 decision: halt 与 submitted 回执——产物已经保存，不要重新提交这份报告。',
      '在启动前登记真实子会话，由 tools.guard 最终守卫拒绝未授权能力。',
      '如果宿主没有 subagents 服务，改用 flowgate_review 由主会话自行组织只读评审。',

    ].join(''),
    parameters: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          decision: { type: 'string', description: RUN_DECISION_DESC },
          revisions: { type: 'array', items: { type: 'string' }, description: REVISIONS_DESC },
          submitted: SUBMITTED_SCHEMA,
          next: { type: 'string' },
          blocking: { type: 'number' },
          angles: { type: 'number' },
          stage: { type: 'string' },
          advisoryAcceptance: ADVISORY_ACCEPTANCE_SCHEMA,
          message: { type: 'string' },
          ...GATE_HALT_SCHEMA,
          ...ACCEPTANCE_DIAGNOSTICS_SCHEMA,
        },
        required: ['decision', 'next', 'blocking', 'angles', 'message'],
        additionalProperties: false,
      },
      render(_args, value) {
        return textOut(value.message)
      },
    },
    async execute(args, exec) {
      const { sessionId, cwd } = await sessionOf(scoped, exec)
      const service = SERVICE
      service.hydrate(cwd)
      const flow = requireFlowFor(service, exec)
      requireRunning(flow)
      if (flow.stage !== 'S3') {
        throw new Error('评审子代理只在 S3 阶段运行，当前阶段是 ' + flow.stage + '。')
      }
      const angles = resolveAngles(flow, service.workspaceOf(flow.cwd))
      if (!angles.length) return rejectEmptyReview(flow, reviewAngleIssue(angles, []), { next: flow.stage, blocking: 0, angles: 0 })

      const snapshot = currentSnapshot(flow)
      // 目标集合只在这里算一次：提示与校验共用，避免同轮各算一份而漂（G45）。
      const plan = reviewTargetPlan(flow)
      const round = stageRoundOf(flow, 'S3')
      const reports = await collectChildReports(scoped, service, flow, exec, angles, runAngle, plan)
      if (flow.pausedAt) throw new Error(FLOW_PAUSED_MESSAGE)
      if (!isCurrentStageRound(flow, 'S3', round)) return { decision: 'stale', next: flow.stage, message: '评审轮次已结束，旧结果未写入。请读取 flowgate_status。' }
      // 按启用顺序归位：子代理返回顺序不保证与角度清单一致。
      const order = new Map(angles.map((angle, index) => [angle.id, index]))
      reports.sort((left, right) => (order.get(left.id) ?? 0) - (order.get(right.id) ?? 0))
      const gated = applyFindingGate(flow, reports)
      const tabled = appendFindingLedger(flow, gated)
      const blocking = tabled.blocking
      const acceptance = reportAcceptance(flow, reports, undefined, snapshot)
      commitStrict(flow, (next, emit) => {
        next.review = { id: randomUUID(), angles: tabled.angles, blocking, advisories: tabled.advisories, counts: tabled.counts, round: tabled.round, snapshot, acceptance, at: nowIso(), by: 'subagents' }
        emit({ event: EVENT.review_submitted, detail: { angles: reports.length, blocking, advisories: tabled.advisories, by: 'subagents', round: tabled.round, added: tabled.added, persisting: tabled.persisting, waived: tabled.waived.length } })
      }, '记录评审报告')

      // 报告自己没站住时不能挂起：门禁根本没开，等的是一个不会来的签名（N10）。
      const defects = artifactDefects(flow, flow.stage)
      if (defects.length) {
        return revisionResult(
          { kind: 'review', label: '评审报告', id: flow.review.id, detail: '阻塞 ' + blocking + ' 条' },
          { next: flow.stage, blocking, angles: reports.length, ...acceptanceDiagnostics(flow, acceptance, snapshot) },
          defects,
          flow,
        )
      }

      // 第六位才是 blocking：第五位是 gateId 复用，这里没有交件动作可复用。
      const diagnostics = acceptanceDiagnostics(flow, acceptance, snapshot)
      const outcome = await waitForGate(service, flow, sessionId, exec, undefined, 'S3')
      return { ...outcome, angles: reports.length, ...diagnostics }
    },
  }
}

function testRunTool(scoped) {
  return {
    name: 'flowgate_test_run',
    description: [
      'S4 测试的宿主驱动版本：宿主为每个启用的测试方向 spawn 一个只读子代理，',
      '收集「方向 × 要点」的结构化结果后聚合，落盘后在同一次调用里挂起等签收（与 flowgate_test + flowgate_wait 分两步不同）；',
      '等待被中断时返回 decision: halt 与 submitted 回执——产物已经保存，不要重新提交这份报告。',
      '子代理只能执行只读 shell。如果宿主没有 subagents 服务，改用 flowgate_test。',

    ].join(''),
    parameters: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          decision: { type: 'string', description: RUN_DECISION_DESC },
          revisions: { type: 'array', items: { type: 'string' }, description: REVISIONS_DESC },
          submitted: SUBMITTED_SCHEMA,
          next: { type: 'string' },
          failed: { type: 'number' },
          directions: { type: 'number' },
          pointAudit: POINT_AUDIT_SCHEMA,
          message: { type: 'string' },
          ...GATE_HALT_SCHEMA,
          ...ACCEPTANCE_DIAGNOSTICS_SCHEMA,
        },
        required: ['decision', 'next', 'failed', 'directions', 'message'],
        additionalProperties: false,
      },
      render(_args, value) {
        return textOut(value.message)
      },
    },
    async execute(args, exec) {
      const { sessionId, cwd } = await sessionOf(scoped, exec)
      const service = SERVICE
      service.hydrate(cwd)
      const flow = requireFlowFor(service, exec)
      requireRunning(flow)
      if (flow.stage !== 'S4') {
        throw new Error('测试子代理只在 S4 阶段运行，当前阶段是 ' + flow.stage + '。')
      }
      const directions = resolveDirections(flow, service.workspaceOf(flow.cwd))
      if (!directions.length) throw new Error('当前没有启用的测试方向，先在阶段设置里勾选至少一个。')

      const snapshot = currentSnapshot(flow)
      const round = stageRoundOf(flow, 'S4')
      const results = await collectChildReports(scoped, service, flow, exec, directions, runDirection)
      if (flow.pausedAt) throw new Error(FLOW_PAUSED_MESSAGE)
      if (!isCurrentStageRound(flow, 'S4', round)) return { decision: 'stale', next: flow.stage, message: '测试轮次已结束，旧结果未写入。请读取 flowgate_status。' }
      const order = new Map(directions.map((direction, index) => [direction.id, index]))
      results.sort((left, right) => (order.get(left.id) ?? 0) - (order.get(right.id) ?? 0))
      const pointAudit = Object.fromEntries(POINT_AUDIT_FIELDS.map((key) => [key,
        results.reduce((sum, direction) => sum + direction.pointAudit[key], 0),
      ]))
      const failed = results.reduce(
        (sum, direction) => sum + direction.points.filter((point) => point.result === 'fail').length,
        0,
      )
      const excluded = results.reduce(
        (sum, direction) => sum + direction.points.filter((point) => point.result === 'excluded').length,
        0,
      )
      // R4：子代理回报的 pass 此前只过格式校验（normalizeAcceptance），于是
      // 「exitCode: 1 却标成通过」能一路进账本，靠签收侧降级成未覆盖兜底。
      // 现在两条入口用同一份判据打同一个标记。
      const records = reportAcceptance(flow, results, undefined, snapshot)
      const acceptance = annotateEvidenceRejections(flow, records, runtimeOf(flow, records))
      commitStrict(flow, (next, emit) => {
        next.test = { id: randomUUID(), directions: results, failed, excluded, snapshot, acceptance, pointAudit, at: nowIso(), by: 'subagents' }
        emit({ event: EVENT.test_submitted, detail: { directions: results.length, failed, excluded, by: 'subagents' } })
      }, '记录测试报告')

      const defects = artifactDefects(flow, flow.stage)
      if (defects.length) {
        return revisionResult(
          { kind: 'test', label: '测试报告', id: testReportId(flow.test) ?? '', detail: '失败 ' + failed + ' 条' },
          { next: flow.stage, failed, directions: results.length, pointAudit, ...acceptanceDiagnostics(flow, acceptance, snapshot) },
          defects,
          flow,
        )
      }

      const diagnostics = acceptanceDiagnostics(flow, acceptance, snapshot)
      const outcome = await waitForGate(service, flow, sessionId, exec, undefined, 'S4')
      return { ...outcome, directions: results.length, pointAudit, ...diagnostics,
        message: outcome.message.includes(pointAuditSentence(pointAudit)) ? outcome.message : pointAuditSentence(pointAudit) + '\n' + outcome.message }
    },
  }
}

// 当前挂载的宿主服务：工具层与 currentService() 都读它，写入只在 apply / dispose 两处。
let SERVICE = null

// ---------------------------------------------------------------------------
// 插件入口
// ---------------------------------------------------------------------------

// Cordis 用插件的 name 做诊断与依赖解析（示例插件 dsh-workspace-rules 同样导出 name）。
export const name = 'dsh-flowgate'

/**
 * @param {object} ctx - 宿主上下文。
 */
export function apply(ctx) {
  ctx.inject(['connection', 'tools'], (scoped) => {
    const service = new WorkbenchService(scoped)
    SERVICE = service
    setService(service)
    scoped.effect(() => () => {
      for (const controller of service.childRuns.values()) controller.abort()
      service.gates.clear()
      if (SERVICE === service) {
        SERVICE = null
        setService(null)
      }
    }, 'flowgate: workbench service')

    // 门禁路由：客户端只做「拉数据 + 渲染 + 按钮回调」，流程逻辑全在宿主。
    const register = (routePath, methods, handler) => {
      scoped.effect(
        () => scoped.connection.fetch.register({
          path: routePath,
          methods,
          requestBody: 'buffered',
          fetch: handler,
        }),
        'flowgate: ' + methods.join(',') + ' ' + routePath,
      )
    }
    routes(scoped, register, service)

    // 最终拒绝在可扩展 pre-execute 之后执行，不能被其他插件的 allow 覆盖。
    scoped.effect(() => {
      if (typeof scoped.tools.guard !== 'function') return () => {}
      const remove = scoped.tools.guard((exec) => service.executionDenial(exec, true) ?? undefined)
      service.readonlyGuardReady = true
      return () => {
        service.readonlyGuardReady = false
        remove()
      }
    }, 'flowgate: final execution guard')

    // scope 守卫：开发阶段只能碰 scope 声明的文件；其余阶段的写操作被拒。
    scoped.effect(
      () => scoped.on('tools/pre-execute', async (exec, next) => {
        const sessionId = sessionIdOf(exec)
        if (!sessionId) return next()
        // 权限模式在这一次调用上取一次：判定与提权申请记的是同一时刻的宿主状态。
        const mode = sandboxModeOf(exec)
        // 提权申请先记账。审批发生在 flowgate 看不见的地方（宿主审批服务），
        // 「模型带上 sandbox_permissions 重试」是唯一能证明它想升到哪一档的时刻。
        // 主 Agent 与子代理都记：被驳回的申请同样要留痕，否则事后看不出它试过。
        if (escalationTarget(exec.arguments)) {
          const escalationFlow = service.flowForSession(exec.agent.session.header)
          if (escalationFlow) auditEscalation(escalationFlow, exec, mode)
        }
        if (exec.name === 'ask_user_question') {
          // R24：原生提问在流程里没有落点，工作台就只能显示「Agent 在执行下一步」。
          // 记账失败不能让这次提问变成异常——用户要的是问题本身，不是一次快照写入。
          try {
            const askFlow = service.flowForSession(exec.agent.session.header)
            if (askFlow) auditAskStart(askFlow, exec)
          } catch {
            // 投影失败只影响可见性，不影响提问本身。
          }
        }
        if (!service.childPolicyOf(sessionId)) {
          const flow = service.flowForSession(exec.agent.session.header)
          if (flow) service.noteActivity(flow.sessionId, exec, flow.stage)
        }
        // 宿主支持最终守卫时只在那里授权，避免重复审计或入队。
        if (service.readonlyGuardReady) return next()
        const denial = service.executionDenial(exec)
        return denial ? { kind: 'deny', reason: denial } : next()
      }),
      'flowgate: scope guard',
    )

    // 执行结果：tools/result 是宿主给出「这次调用最终怎么了」的唯一出口。
    // pre-execute 只能记「判定放行」，退出码与真正生效的权限模式只有结果里才有；
    // 只记判定的话，「放行了」与「跑成功了」在流水里长得一模一样。
    scoped.effect(
      () => scoped.on('tools/result', (exec, result) => {
        try {
          if (!sessionIdOf(exec)) return
          const flow = service.flowForSession(exec.agent.session.header)
          if (!flow) return
          if (SHELL_TOOLS.has(exec.name)) auditShellResult(flow, exec, result)
          auditReviewReadResult(flow, exec, result)
          auditEscalationOutcome(flow, exec, result)
          // 会话里的原生提问由宿主弹卡片，插件只能在结果里把答案收回来（C6）。
          if (exec.name === 'ask_user_question') auditAskResult(flow, exec, result)
        } catch {
          // 记账失败不能反过来把一次正常调用变成异常：宿主已经执行完了，
          // 这里抛错只会让工具结果变成报错。
        }
      }),
      'flowgate: shell result audit',
    )

    // Agent 一停下来，上一条「正在执行命令」就过期了：清掉它，界面回到「等待下一步」。
    // 宿主没这个事件也不影响流程推进，实时进度只是锦上添花。
    scoped.effect(
      () => scoped.on('agent/status', (payload) => {
        try {
          if (payload?.status !== 'idle') return
          const id = payload?.agent?.session?.header?.id
          if (typeof id !== 'string') return
          const flow = service.flowForSession(payload.agent.session.header)
          service.clearActivity(flow?.sessionId ?? service.ownerOf(id))
        } catch {
          // 事件形状变了就跳过，不要让界面细节拖累流程。
        }
      }),
      'flowgate: activity cleanup',
    )

    const builds = [
      statusTool, startTool, askTool, docTool, gateTool, cancelTool, pauseTool, resumeTool, cleanupTool,
      reviewTool, reviewRunTool, testTool, testRunTool, waitTool,
      commandsTool, filesTool, supplementTool, allowTool, evidenceTool,
    ]
    for (const build of builds) {
      scoped.effect(
        () => scoped.tools.register(withStoragePause(service, build(scoped))),
        'flowgate: ' + build.name,
      )
    }
  })
}

/**
 * 工具入口的统一收尾：storage-failed 一律先暂停、再把原因补进文案。
 *
 * 放在注册这一层而不是每个工具里：暂停是「这次调用没存上」的后果，与具体哪个工具无关。
 * 逐个工具写，早晚有一个漏掉——那一处就成了「报错了、流程还在往前跑」。
 */
function withStoragePause(service, tool) {
  const execute = tool.execute
  if (typeof execute !== 'function') return tool
  return {
    ...tool,
    async execute(args, exec) {
      try {
        return await execute.call(tool, args, exec)
      } catch (error) {
        const flow = service.flowForSession(exec?.agent?.session?.header)
        throw service.pauseAfterStorageFailure(error, flow)
      }
    },
  }
}

/** 当前挂载的宿主服务；供集成测试与宿主内其他插件读取。未装载时为 null。 */
export function currentService() {
  return SERVICE
}

export { WorkbenchService, describeScopeCommand, scopeDenial, shellDenial, summarizeEventLines }
