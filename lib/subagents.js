/**
 * dsh-flowgate · 只读子代理（S3 评审 / S4 测试）
 *
 * 宿主为每个启用的评审角度 / 测试方向 spawn 一个子代理，让它去读代码、跑只读命令、
 * 把结果写成报告。子代理是外部执行者：它可能崩、可能超时、可能交回一段不是 JSON 的
 * 东西，也可能被用户中途取消。这里的职责是「把它当成不可信输入来处理」：
 * 能力探测（宿主有没有 spawn）、取消传播、报告解析与形状判定，全部收在这一处。
 *
 * 为什么单独成模块：这三件事（能力、生命周期、报告）在旧实现里和路由、工具混在一起，
 * 于是「子代理能不能跑」和「这次能不能提交」两套判定各自演化，漂了之后很难发现。
 * 判定只写一份，调用方只负责决定「什么时候起一个子代理」。
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describeScopeCommand } from './scope.js'
import { currentSnapshot, resolveRules } from './flow.js'
import { normalizeTarget } from './guard.js'
import { POINT_RESULTS, QUOTE_RULE, assertDirectionLimits, assertFindingLimits, misplacedPointRows, normalizeAcceptance, normalizeSubmittedAngles } from './findings.js'
import { FINDINGS_LIMIT, REVIEW_ROUND_CAP, clampText } from './limits.js'
import { applyBestEffort, commitStrict } from './write.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = 'ea1ad8031649e33cb8b8a4d7ddb5a24005dde75e1470acc1dbe502f128839b2c'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

const nowIso = () => new Date().toISOString()

// 只读子代理（S3 评审 / S4 测试）
// ---------------------------------------------------------------------------

/** 新接口与最终守卫缺一不可；同一判定同时服务于视图和实际启动。 */
export function subagentCapability(scoped, guardReady) {
  let subagents
  try {
    subagents = scoped.get('subagents')
  } catch (error) {
    return { available: false, reason: '无法读取宿主 subagents 服务：' + (error?.message ?? String(error)) }
  }
  if (!subagents) return { available: false, reason: '宿主未提供 subagents 服务。' }
  if (typeof subagents.startActivation !== 'function' || typeof subagents.getProvider !== 'function') {
    // 别在这里写死宿主版本号：插件声明的是版本范围，报错只说缺了什么接口。
    const missing = ['startActivation', 'getProvider'].filter((key) => typeof subagents[key] !== 'function')
    return { available: false, reason: '宿主 subagents 接口不匹配，缺少 ' + missing.join(' / ') + '；可以升级 DSH，或改用 flowgate_review / flowgate_test 由主会话自行组织。' }
  }
  let provider
  try {
    provider = subagents.getProvider('spawn')
  } catch (error) {
    return { available: false, reason: '无法查询 spawn provider：' + (error?.message ?? String(error)) }
  }
  if (!provider) return { available: false, reason: '宿主没有注册 spawn 子代理 provider。' }
  if (typeof provider.prepareContinuable !== 'function') {
    return { available: false, reason: 'spawn provider 不支持预留子会话 ID，无法在执行前安装只读保护。' }
  }
  if (!guardReady) return { available: false, reason: '宿主缺少可用的 tools.guard 最终守卫，无法保证子代理只读。' }
  return { available: true, subagents }
}

export const CHILD_RUNS = new WeakMap()

export function childRunCancelled() {
  const error = new Error('只读子代理运行已取消或所属流程阶段已改变。')
  error.name = 'AbortError'
  return error
}

export function abortChildRun(flow) {
  CHILD_RUNS.get(flow)?.abort()
}

export function rethrowChildCancellation(signal, error) {
  if (!signal?.aborted && error?.name !== 'AbortError') return
  const cancelled = childRunCancelled()
  if (error?.name !== 'AbortError') cancelled.message += ' ' + (error?.message ?? String(error))
  throw cancelled
}

/** 取消不是普通失败降级；每次 await 后重新校验流程，拒绝迟到报告。 */
/** plan 只由评审传入：同一轮各角度共用一份目标集合，测试方向不传（多收一个参数会被忽略）。 */
export async function collectChildReports(scoped, service, flow, exec, items, run, plan) {
  if (CHILD_RUNS.has(flow)) throw new Error('这次流程已有只读子代理运行，请等待当前调用完成。')
  const controller = new AbortController()
  const stage = flow.stage
  const record = flow.stages[stage]
  const abort = () => controller.abort()
  const assertCurrent = () => {
    if (exec.signal?.aborted || service.get(flow.sessionId) !== flow || flow.finished ||
        flow.stage !== stage || flow.stages[stage] !== record) controller.abort()
    if (controller.signal.aborted) throw childRunCancelled()
  }
  CHILD_RUNS.set(flow, controller)
  service.childRuns.set(flow, controller)
  // 必须落盘成功才继续：子代理要跑很久，界面上「正在执行」如果只在内存里，
  // 用户重启一次就再也看不到这次运行，而它其实还在后台烧 token。
  commitStrict(flow, (next) => {
    next.execution = { status: 'running', stage, startedAt: nowIso(), text: '只读子代理仍在执行，等待 ' + items.length + ' 份最终报告。' }
  }, '记录子代理开始执行')
  exec.signal?.addEventListener('abort', abort, { once: true })
  try {
    const reports = []
    assertCurrent()
    for (const item of items) {
      assertCurrent()
      reports.push(await run(scoped, service, flow, exec.agent, controller.signal, item, plan))
      assertCurrent()
    }
    const failed = reports.filter((report) => report.executionError).length
    commitStrict(flow, (next) => {
      next.execution = { ...next.execution, status: failed ? 'failed' : 'completed', at: nowIso(), text: failed ? failed + ' 个子代理没有正常产出报告，相关验证仍未覆盖。' : items.length + ' 份子代理最终报告已收到；验收是否通过见逐条账本。' }
    }, '记录子代理执行结果')
    return reports
  } catch (error) {
    // 迟到任务不得覆盖用户已退回/放弃后的新阶段状态。
    if (service.get(flow.sessionId) === flow && flow.stage === stage && flow.stages[stage] === record && !flow.finished) {
      // catch 里不能再抛：写盘失败会把上面那个真正的错误顶掉，调用方看到的就成了「保存失败」，
      // 而原始原因（子代理崩了 / 被取消 / 超时）才是用户需要知道的那一条。
      applyBestEffort(flow, (next) => {
        next.execution = { ...next.execution, status: controller.signal.aborted ? 'cancelled' : 'failed', at: nowIso(), text: error?.message ?? String(error) }
      }, 'catch 里抛错会顶掉原始错误')
    }
    throw error
  } finally {
    exec.signal?.removeEventListener('abort', abort)
    CHILD_RUNS.delete(flow)
    service.childRuns.delete(flow)
  }
}

/** 预留真实会话并先设守卫；signal 仅覆盖发布前，发布后须 dispose。 */
export async function spawnReadonlyChild(scoped, service, flow, parentAgent, signal, spec) {
  if (signal?.aborted) throw childRunCancelled()
  const capability = subagentCapability(scoped, service.readonlyGuardReady)
  if (!capability.available) {
    throw new Error(capability.reason + ' 改用 flowgate_review / flowgate_test 由主会话自行组织评审与测试。')
  }
  const childId = randomUUID()
  const policy = {
    flowId: flow.id,
    directionId: spec.directionId,
    readAttempts: new Set(),
    signal,
  }
  service.registerChild(flow.sessionId, childId, policy)
  let activation
  let disposePromise
  let onAbort
  const quarantine = () => {
    const readonly = { ...policy, flowId: null }
    service.registerChild(flow.sessionId, childId, readonly)
    if (typeof activation?.childId === 'string' && activation.childId !== childId) {
      service.registerChild(flow.sessionId, activation.childId, readonly)
    }
  }
  const dispose = () => {
    if (!disposePromise) disposePromise = Promise.resolve().then(() => activation.dispose())
    return disposePromise
  }
  try {
    activation = await capability.subagents.startActivation({
      provider: 'spawn',
      childId,
      label: spec.label,
      prompt: [{ type: 'text', text: spec.prompt }],
      parent: parentAgent,
      cwd: flow.cwd,
      signal,
      delivery: 'caller',
    })
    if (!activation || typeof activation.dispose !== 'function' || typeof activation.result?.then !== 'function' ||
        activation.childId !== childId) {
      // 失配时也保护宿主实际返回的会话，直到它被确认释放。
      if (activation?.childId) service.registerChild(flow.sessionId, activation.childId, policy)
      throw new Error('宿主返回的 activation 身份或生命周期接口不匹配。')
    }
    const cancelled = new Promise((_resolve, reject) => {
      onAbort = () => {
        dispose().then(() => reject(childRunCancelled()), reject)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      if (signal?.aborted) onAbort()
    })
    const result = await Promise.race([activation.result, cancelled])
    return { ...result, readAttempts: [...policy.readAttempts] }
  } catch (error) {
    if (!activation) {
      // 宿主可在已投递消息后 reject，并仅记录内部释放失败；无回执不等于未执行。
      throw new Error('子代理启动失败且未能确认释放；已保留会话 ' + childId + ' 的只读隔离：' + (error?.message ?? String(error)))
    }
    throw error
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort)
    if (activation) {
      try {
        await dispose()
      } catch (error) {
        // 释放失败不能证明已经停止；连该测试方向原获准的写命令也一并撤销。
        quarantine()
        throw new Error('子代理资源释放失败；已保留会话 ' + childId + ' 的只读隔离：' + (error?.message ?? String(error)))
      }
      service.unregisterChild(childId)
      if (activation.childId !== childId) service.unregisterChild(activation.childId)
    } else {
      quarantine()
    }
  }
}

const isReportObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isReviewReport = (value) => isReportObject(value) && ['pass', 'blocking', 'advisory'].includes(value.verdict) && Array.isArray(value.findings)
const isTestReport = (value) => isReportObject(value) && Array.isArray(value.points)

/** 按整个文本中的唯一顶层契约对象取报告，围栏内外都计入歧义。 */
function parseChildReport(result, matches, contract, validateRaw) {
  if (result.structured !== undefined && result.structured !== null) {
    validateRaw?.(result.structured)
    if (matches(result.structured)) return result.structured
    throw new Error('子代理结构化结果没有返回' + contract)
  }
  const raw = outputText(result.output)
  // 围栏将报告与说明分开，即使说明里留有未配平的括号。
  const fences = new Map([...raw.matchAll(/^[ \t]*(?:`{3,}|~{3,})[^\r\n]*/gmu)]
    .map(({ index, 0: marker }) => [index, marker.length]))
  const stack = []
  let start = 0
  let quoted = false
  let escaped = false
  let candidate
  let candidateLine
  let rawReview
  let reviewObjects = 0
  let failure
  const lineAt = (offset) => raw.slice(0, offset).split(/\r\n?|\n/u).length
  for (let i = 0; i < raw.length; i++) {
    const fenceLength = fences.get(i)
    if (fenceLength) {
      if (stack.length) failure = '第 ' + lineAt(start) + ' 行开始的 JSON 片段未闭合'
      stack.length = 0
      i += fenceLength - 1
      continue
    }
    const char = raw[i]
    if (!stack.length) {
      if (char === '{' || char === '[') {
        start = i
        stack.push(char)
        quoted = escaped = false
      }
      continue
    }
    if (quoted) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quoted = false
      continue
    }
    if (char === '"') quoted = true
    else if (char === '{' || char === '[') stack.push(char)
    else if (char === '}' || char === ']') {
      const open = stack.pop()
      if ((open === '{') !== (char === '}')) {
        failure = '第 ' + lineAt(i) + ' 行括号不配对'
        stack.length = 0
      } else if (!stack.length && open === '{') {
        let value
        try { value = JSON.parse(raw.slice(start, i + 1)) }
        catch { failure = '第 ' + lineAt(start) + ' 行开始的对象不是合法 JSON'; continue }
        if (validateRaw && Array.isArray(value?.findings)) {
          if (++reviewObjects === 1) rawReview = value
        }
        if (!matches(value)) continue
        const line = lineAt(start)
        if (candidate) {
          throw new Error('子代理没有返回唯一的' + contract + '：第 ' + candidateLine + ' 行和第 ' + line + ' 行各有一个匹配对象。')
        }
        candidate = value
        candidateLine = line
      }
    }
  }
  if (stack.length) failure = '第 ' + lineAt(start) + ' 行开始的 JSON 片段未闭合'
  if (candidate) {
    validateRaw?.(candidate)
    return candidate
  }
  if (reviewObjects === 1) validateRaw(rawReview)
  const preview = raw.slice(0, 500)
  throw new Error('子代理没有返回' + contract + '：' + (failure ?? '未找到符合契约的顶层对象') + '。输出前 500 字：' + preview)
}

const outputText = (output) => (Array.isArray(output) ? output : [])
  .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
  .map((block) => block.text)
  .join('\n')

/** 会逐条核对开发规则的角度。 */
export const RULE_CHECKING_ANGLES = new Set(['correctness', 'style'])

/** S3 评审的边界分支矩阵：每个角度都要对被改函数逐格判定，一次报全。 */
export const BOUNDARY_ENUMERATION = [
  '增量枚举协议（只评审本轮改动，一次报全）：',
  '1. 本轮被改函数 = 「本阶段的代码变更摘要」里 hunks 覆盖到的函数：按 hunk 前后各 3 行定位函数边界，只有被 hunks 触及（或含有被改行）的函数才算被改函数。hunk 之外的导出函数不是本轮改动，不要为它枚举、也不要为它报发现。摘要里只有文件、没有 hunks 时，才退回「该文件的导出函数」并注明这是降级评审。',
  '2. 对每个被改函数，按下面的矩阵逐项判定，每个维度都不能留空：',
  '   - 输入形态：带引号引用（如 @"..."）、普通引用（作为引用参数但未加引号）、未引用（裸值 / 裸文本）；',
  '   - 字符集：ASCII、Unicode（CJK、全角标点、emoji、组合字符）；',
  '   - 路径形态：正斜杠 /、反斜杠 \\、UNC（\\\\server\\share）、盘根（C:\\ 与 C:/）、相对路径、混合分隔符；',
  '   - 长度：空串、单字符、典型值、正好上限、上限 + 1、远超上限；',
  '   - 其他边界：null / undefined、纯空白、尾随分隔符、. 与 ..、大小写差异。',
  '   按维度枚举分支；只有分支之间确实存在交互（例如「未引用 + Unicode + UNC」走不同代码路径）时才组合，不要为凑组合重复报同一处问题。',
  '3. 每项标 covered（有实现且有测试证据）/ missing（无处理、会抛错或行为未定义）/ n/a（该函数不处理这一类），并给出 file:line。',
  '4. 输出前自检：枚举总数 = covered + missing + n/a；有未判定的分支就先补判，再输出。',
  '5. 把 missing 一次性写进 findings，一条一个分支，按「函数 → 矩阵顺序」排列；不要合并，也不要把同一处问题拆成多条。单轮总数不得超过 ' + REVIEW_ROUND_CAP + ' 条：超出时只报最严重的 ' + REVIEW_ROUND_CAP + ' 条，其余在 coverage 里写总数。',
  '6. summary 以「[函数名 · 分支标签]」开头，例如「[resolvePath · 未引用·Unicode·UNC] 未做归一化」。',
]

export function acceptancePrompt(flow) {
  const snapshot = currentSnapshot(flow)
  return [
    '当前内容版本（仅对该版本的实际检查有效）：' + snapshot.id + '；完整：' + snapshot.complete + '。',
    '逐条 AC 的 verification.method/procedure 是取证要求；评审通过、通过总数、任务 ID、CSS 字符串都不是实际执行证据。',
    'JSON 可附 acceptance:[{ac,status:"pass|fail|uncovered|excluded",method:"unit|integration|visual|manual",summary,citations:[{file,line,anchor}],command,exitCode,version,artifact,runtime,measurements,probe}]。填 pass 必须给 citations：file 是项目内路径（须在冻结 scope 内或是 test/ 下的测试文件），line 从 1 开始，anchor 是该行里逐字符照抄的关键片段（允许 ±3 行）——宿主会读文件核对，对不上按 uncovered 计。unit/integration 还须给 command（必须在 scope 的命令清单内）与 exitCode（必须为 0）。version 必须是你实际检查的上述内容版本，不要凭当前版本补盖章。',
    '只输出本方向涉及的 AC；不知道或无实际执行证据就标 uncovered 并说明限制，不得伪造命令、测量或截图。',
    'status=excluded 只表示「当前环境确实跑不了」，并且必须同时提交 probe:{command,exitCode,failure}：command 是 scope.commands 清单里你真正跑过的那条，exitCode 是非零整数，failure 是报错原文。缺 probe、命令不在清单内、退出码为 0，都会被按 uncovered 计——一句 excludeReason 不算证据。',
    'excluded 只在测试阶段成立；评审阶段提交的 excluded 一律按 uncovered 处理，评审发现环境限制请写成 uncovered 并说明原因。',
    '视觉宽度/对齐必须测真实宿主中的目标及任务/目标参照元素的 getBoundingClientRect()；每条 measurements 含 element/reference/left/right/referenceLeft/referenceRight，默认容差 1px。',
    '视觉证据还必须含实际已核对的 runtime:{hostRevision,clientRevision,pageId,viewport:{width,height}}；布局验收必须引用真实 inspectLayout 返回的 evidenceId，不能手填相等矩形冒充采集。构建标签、旧截图和独立预览均不足以证明实际页面生效。',
    '无受支持的桌面接入、现有认证页或真实 DOM 时记录 uncovered；401 只说明验证环境未认证，不代表功能失败，不索要不存在的 dsh web 启动链接，不另启替代服务。',
    '只读工具或环境限制导致无法执行验证时，如实记录限制，不把静态阅读当作已执行测试。',
  ].join('\n')
}

/**
 * 本轮评审的目标文件：hunk 触及的文件必须全读；另外抽一个轮转审计文件保底覆盖老代码。
 *
 * 只把「本轮真的改过」的文件交给评审，是让评审收敛的前提：整仓每个文件都读，
 * 就等于每轮重新采样一遍，上一轮改好的位置下一轮还能长出新的意见。
 */
export function reviewTargetPlan(flow) {
  const hunks = Array.isArray(flow.devChanges?.hunks) ? flow.devChanges.hunks : []
  const changed = []
  for (const hunk of hunks) {
    const file = typeof hunk?.file === 'string' ? normalizeTarget(flow.cwd, hunk.file) : ''
    if (file && !changed.includes(file)) changed.push(file)
  }
  const scopeFiles = reviewTargets(flow)
  // 采集不到改动行时不能假装「没有目标」：退回整份 scope，并在 prompt 里说明这是降级。
  const fallback = changed.length === 0
  const targets = fallback ? scopeFiles : changed
  // 审计文件只在「磁盘上真的存在」的文件里轮转：把不存在的文件排进审计池，
  // 子代理读不到它，这一轮就永远算没做完，而提示里又写着「没有就报 0 条」。
  const auditPool = scopeFiles.filter((file) => !targets.includes(file) && existsSync(resolve(flow.cwd, file)))
  const audit = []
  if (auditPool.length) {
    const cursor = Number.isSafeInteger(flow.reviewAuditCursor) ? flow.reviewAuditCursor : 0
    audit.push(auditPool[Math.abs(cursor) % auditPool.length])
  }
  // hunk 触及但 scope 没声明的文件：不是普通必读项，而是 scope 溢出或声明遗漏，提示里要单独说清。
  const outOfScope = targets.filter((file) => !scopeFiles.includes(file))
  return { targets, audit, fallback, scopeFiles, outOfScope }
}

/** scope 里声明要改的全部文件：降级评审与轮转审计的候选池。 */
export function reviewTargets(flow) {
  const files = flow.scope.data?.in_scope?.files_expected_to_change ?? []
  return [...new Set(files.map((file) => normalizeTarget(flow.cwd, file)))]
}

export function matchingReadEvidence(flow, file, proof) {
  if (!proof || normalizeTarget(flow.cwd, proof.file) !== file) return false
  try {
    const lines = readFileSync(resolve(flow.cwd, file), 'utf8').split(/\r?\n/u).map((line) => line.trim()).filter(Boolean)
    return proof.firstLine === (lines[0] ?? '').slice(0, 160) &&
      proof.lastLine === (lines.at(-1) ?? '').slice(0, 160)
  } catch {
    return false
  }
}

/**
 * 本轮读没读完，只在这里判一次（G45）。
 *
 * 必读文件（plan.targets）要四件事齐全：报告里列了它、guard 记到真读过、证据恰好一条、首尾行对得上。
 * 轮转审计文件（plan.audit）只要「读到过」：提示里写的是「没有就报 0 条，不要求 readEvidence」，
 * 校验再要证据就等于让提示说谎——用户按提示做对了，仍然被判没做完。
 *
 * 两件事必须共用同一份 plan：提示由 anglePrompt 生成、校验由这里执行，各算一次就会漂
 * （旧实现正是提示用 plan.targets、校验用整个 scope，多文件 scope 下必然判未覆盖）。
 */
export function reviewReadGaps(flow, plan, report, readAttempts) {
  const attempted = new Set(readAttempts ?? [])
  const checked = Array.isArray(report?.checkedFiles)
    ? new Set(report.checkedFiles.filter((file) => typeof file === 'string').map((file) => normalizeTarget(flow.cwd, file)))
    : new Set()
  const targets = Array.isArray(plan?.targets) ? plan.targets : []
  const audit = Array.isArray(plan?.audit) ? plan.audit : []
  const missing = targets.filter((file) => {
    const proofs = Array.isArray(report?.readEvidence)
      ? report.readEvidence.filter((proof) => typeof proof?.file === 'string' && normalizeTarget(flow.cwd, proof.file) === file)
      : []
    return !checked.has(file) || !attempted.has(file) || proofs.length !== 1 ||
      !matchingReadEvidence(flow, file, proofs[0])
  })
  return { missing, auditMissed: audit.filter((file) => !attempted.has(file)) }
}

/**
 * 手工评审里「零发现」与「没读过」的分界（G63）。
 *
 * 子代理路径有完整的四件事核对（reviewReadGaps）；手工路径此前只能看报告自己怎么说，
 * 于是「真读了三遍确实没问题」与「一条都没读、直接报没问题」在账本上是同一行 pass。
 * 这里用守卫记下的读取痕迹补上那一半事实，但只在「一个目标文件都没读到」时才判：
 * 读了任意一个就说明它确实在 S3 里看过代码，读得够不够是下一个问题（给提示，不阻塞）。
 *
 * 有发现的角度不判：它的 file:line 与标识符原文已经过宿主核对，那是更强的外部事实。
 */
function baseNameOf(target) {
  const text = typeof target === 'string' ? target.replaceAll('\\', '/') : ''
  return text.slice(text.lastIndexOf('/') + 1)
}

/**
 * 缺的这几个文件，各自是因为什么没算（G68）。
 *
 * 「没读过」是最没有信息量的说法：它把「打不开」「只看了属性」「读的是别处的同名文件」
 * 「用的入口工作台不认」全盖住了，Agent 只能一个个试。这里按证据给出最具体的那一条，
 * 实在没有证据才落回 not-read。
 */
export function explainReadGaps(flow, files, attempted) {
  const read = attempted instanceof Set ? attempted : new Set(attempted ?? [])
  const misses = Array.isArray(flow?.reviewReadMisses) ? flow.reviewReadMisses : []
  const previous = new Set(Array.isArray(flow?.reviewReadsPrev) ? flow.reviewReadsPrev : [])
  const reasons = []
  for (const file of Array.isArray(files) ? files : []) {
    if (read.has(file)) continue
    const mine = misses.filter((item) => item?.file === file)
    const has = (reason) => mine.some((item) => item?.reason === reason)
    // 越界路径在痕迹里是绝对形式，跟目标文件不是同一个字符串：只能按文件名认领。
    const sameName = misses.some((item) => item?.reason === 'wrong-workspace' && baseNameOf(item?.file) === baseNameOf(file))
    let reason = 'not-read'
    if (has('open-failed')) reason = 'open-failed'
    else if (has('stat-only')) reason = 'stat-only'
    else if (has('unrecognized')) reason = 'unrecognized'
    else if (has('wrong-workspace') || sameName) reason = 'wrong-workspace'
    else if (previous.has(file)) reason = 'stale-round'
    reasons.push({ file, reason })
  }
  return reasons
}

export function unreadAngleGaps(flow, angles, reads) {
  const plan = reviewTargetPlan(flow)
  const targets = Array.isArray(plan?.targets) ? plan.targets : []
  if (!targets.length) return { gaps: [], partial: [], unknownEntries: [] }
  const attempted = new Set(reads ?? [])
  const read = targets.filter((file) => attempted.has(file))
  const gaps = []
  const partial = []
  for (const angle of Array.isArray(angles) ? angles : []) {
    // 只有「没问题」这个结论需要补事实：未覆盖是显式声明，blocking / advisory 已有内容。
    if (angle?.verdict !== 'pass') continue
    // 已经如实声明未覆盖的角度不再追读取痕迹：它说的正是「我没读完」，再拦一次等于
    // 把诚实上报也判成不合格（G55 那条边界）。
    if (angle?.coverage === 'uncovered' || angle?.executionError) continue
    if (!read.length) {
      const gap = { id: angle.id, name: angle.name, targets }
      // not-read 是默认结论，写出来只是把「什么都没发生」说一遍；只有「打不开、只看了属性」
      // 这类额外信息才值得挂上去。
      const reasons = explainReadGaps(flow, targets, attempted).filter((entry) => entry.reason !== 'not-read')
      if (reasons.length) gap.reasons = reasons
      gaps.push(gap)
    } else if (read.length < targets.length) {
      const unread = targets.filter((file) => !attempted.has(file))
      const item = { id: angle.id, name: angle.name, unread }
      const reasons = explainReadGaps(flow, unread, attempted).filter((entry) => entry.reason !== 'not-read')
      if (reasons.length) item.reasons = reasons
      partial.push(item)
    }
  }
  const missed = Array.isArray(flow?.reviewReadMisses) ? flow.reviewReadMisses : []
  // 只有「认不出这个入口」才值得单独点名：打不开、只看属性这些原因已经写在每个文件后面了，
  // 再把工具名列一遍等于让 Agent 去怀疑一个其实已经认了的入口。
  const unknownEntries = [...new Set(missed
    .filter((item) => item?.reason === 'unrecognized')
    .map((item) => item?.tool)
    .filter((tool) => typeof tool === 'string' && tool))]
  return { gaps, partial, unknownEntries }
}

const READ_FORWARDING_PROMPT =
  "读取文件优先直接使用默认可用的 read({\"file_path\":\"文件路径\"})。run_code 支持单次转发、Promise.all 只读并行和分号分隔的静态只读步骤。可用 const 接住结果，最后 return 一个绑定或绑定数组。参数只接受静态字面量，键可加双引号、单引号（键内无转义），或使用 ASCII 裸标识符，允许尾逗号。字符串值使用双引号，拒绝变量参数和模板字符串。"

export function anglePrompt(flow, angle, workspace, plan = reviewTargetPlan(flow)) {
  const scope = flow.scope.data ?? {}
  const cap = FINDINGS_LIMIT
  const rules = RULE_CHECKING_ANGLES.has(angle.id) ? resolveRules(flow, workspace) : []
  return [
    '你是只读评审子代理，评审角度：' + angle.name + '。',
    '只允许读取工具；shell 仅允许 pwd。Git、写操作、未知工具、脚本和解释器默认拒绝。',
    READ_FORWARDING_PROMPT,
    'S3 优先使用直接读取、单次转发或原单次 Promise.all。顺序组合的读取痕迹来自实际触发的读取入口。逐项检查工具结果，OPS 可能把失败作为普通值返回。当前轮缺读取痕迹时请直接补读，仍读不到就如实标为未覆盖。',
    'ops_* 系列工具默认没有加载，直接调用会报 not a function；确实需要时先调 ops_load_sdk({"tools":["read_files"]})，下一轮才能用。',
    '',
    '检查要点：',
    ...(angle.points ?? []).map((point) => '- ' + point),
    ...(rules.length
      ? ['', '用户定义的开发规则（逐条核对，未遵守的写进 findings）：', ...rules.map((rule) => '- ' + rule.name + '：' + (rule.points ?? []).join('；'))]
      : []),
    '',
    ...BOUNDARY_ENUMERATION,
    '',
    '冻结 scope（开发只允许碰这些文件）：',
    JSON.stringify(scope.in_scope ?? {}, null, 2),
    '显式排除项：' + JSON.stringify(scope.out_of_scope_explicitly ?? []),
    '验收标准：' + JSON.stringify(scope.acceptance_criteria ?? []),
    acceptancePrompt(flow),
    '',
    'in_scope.shared_contracts 就是本次允许触及的影响面：为实现需求要动的共用契约与已知约束。',
    '发现必须能挂到上面某条验收标准（把它的 id 填进 ac），并且落在 in_scope 文件内，才算本次要修的缺陷。',
    '对不上验收标准、或落在 scope 文件之外的观察，照实写但会被降级成建议：它们不进重做清单，还会被计入本角度的误报统计。不要为了「提示一下」而报，拿不准就不报。',
    '',
    '本阶段的代码变更摘要（含 hunks）：' + JSON.stringify(flow.devChanges ?? null),
    '必须逐一读取的目标文件（本轮改动触及，必须全读）：' + JSON.stringify(plan.targets),
    ...(plan.outOfScope.length ? ['其中这些文件不在冻结 scope 内（属于越界改动或声明遗漏，同样要读，但发现要写进 findings 而不是当作 scope 内缺陷）：' + JSON.stringify(plan.outOfScope)] : []),
    'checkedFiles 只列实际成功读取且检查过的目标文件；读取失败或遗漏目标文件时不能声称完成评审。',
    '每个目标文件还须给出 readEvidence：完整读取后，取首尾非空行，去掉两端空白并各截取前 160 字符，填入 firstLine/lastLine；没有非空行时首尾填空字符串；读取失败时不得猜测内容。',
    ...(plan.fallback ? ['没有采集到本轮改动行，只能按整个 scope 逐个文件评审；这是降级路径，请在报告里注明「未拿到 diff」。'] : []),
    ...(plan.audit.length ? ['轮转审计文件（本轮没有改动，只找确定的老问题；必须先读一遍，读到即可，不要求写进 checkedFiles 与 readEvidence；没发现问题就报 0 条）：' + JSON.stringify(plan.audit)] : []),
    '',
    '只输出一个 JSON 对象，不要额外文字：',
    '{"verdict":"pass|blocking|advisory","suggestUpgrade":false,"checkedFiles":["已检查的相对路径"],',
    ' "readEvidence":[{"file":"已检查的相对路径","firstLine":"首个非空行","lastLine":"最后非空行"}],',
    ' "findings":[{"kind":"defect|design","file":"相对路径","line":12,"severity":"CRITICAL|MAJOR|MINOR","ac":"AC-1",',
    '   "summary":"[函数 · 分支] 一句话",',
    '   "evidence":"该文件里真实出现的标识符",',
    '   "repro":{"when":"输入或命令","expected":"期望结果","actual":"实际结果"},',
    '   "basis":{"quote":"该文件里真实存在的一行","conflict":"与哪条约定冲突"},',
    '   "counter":{"attempt":"我尝试这样反驳自己：……","survived":true}}]}',
    'verdict：有已核实的 CRITICAL/MAJOR 用 blocking；只有建议或未核实发现用 advisory；零发现用 pass。目标文件未检查时不得用 pass。',
    '每条发现都要能被核对；缺字段的条目会被丢弃，该角度标为未覆盖，不能通过评审：',
    '- evidence 是 file 指向的源码中真实出现的一个标识符字符串（函数名、变量名、方法名），最长 64 字符；写对象或自由描述会被拒绝。对不上源码会标为未核实，不算阻断。',
    '- kind=defect（实现有缺陷）：必须给 line（1 起算，不能超出该文件行数）和 repro；repro.expected 与 repro.actual 不能写成同一句话。',
    '- kind=design（设计取舍或约定冲突）：必须给 basis.quote，写成该文件里真实存在的一行：' + QUOTE_RULE + '；另加 basis.conflict 说明与哪条约定冲突。',
    '- severity 是 CRITICAL 或 MAJOR 时必须给 counter：写清你怎么反驳自己、为什么没能推翻。反驳不了就降成 MINOR，不要硬报。',
    'findings 先按上面的增量枚举，单轮最多输出 ' + REVIEW_ROUND_CAP + ' 条；超出上限时按严重度取最严重的前 ' + REVIEW_ROUND_CAP + ' 条，其余在 coverage 里写总数。同一处问题只能报一条，不得拆成多条凑数；条数超过保存上限（' + cap + '）会被标为未覆盖。',
    'suggestUpgrade 只在发现 scope 内存在架构性问题时填 true。',
  ].join('\n')
}

export function directionPrompt(flow, direction) {
  const commands = flow.scope?.data?.in_scope?.commands ?? []
  return [
    '你是只读测试子代理，测试方向：' + direction.name + '。',
    '只允许读取工具；shell 只放行只读命令，以及在对齐确认 scope.commands 里列出过的命令（' +
      (commands.length ? commands.map(describeScopeCommand).join(' / ') : '当前清单为空') +
      '）。代码本身不能改：write / edit / str_replace_editor 由宿主端拒绝。' +
      '清单里没有的测试命令不要反复尝试，直接说明该要点未覆盖。',
    READ_FORWARDING_PROMPT,
    'ops_* 系列工具默认没有加载，直接调用会报 not a function；确实需要时先调 ops_load_sdk({"tools":["read_files"]})，下一轮才能用。',
    '',
    '验证要点：',
    ...direction.pointPlan.map(({ id, point }) => '- [' + id + '] ' + point),
    '',
    '验收标准：' + JSON.stringify(flow.scope.data?.acceptance_criteria ?? []),
    acceptancePrompt(flow),
    '',
    '',
    '结果口径（四选一，不能混用）：',
    '- pass：已验证通过，detail 写证据；',
    '- fail：验证失败，detail 写实际行为与期望的差异；',
    '- uncovered：本轮没能验证（时间不够、没跑到这一步），detail 说明缺了什么；',
    '- excluded：当前环境根本测不了（缺依赖或工具链、需要网络或特权、需要特定操作系统、只读沙箱不允许执行），',
    '  必须用 excludeReason 写明具体限制。不许把环境受限的点留在 uncovered——',
    '  uncovered 是「该测没测」，excluded 是「这个环境测不了」，验收时要分开看。',
    '',
    '只输出一个 JSON 对象，不要额外文字：',
    '每个结果必须用 id 引用上面的验证要点。',
    '{"points":[{"id":"要点 ID","point":"验证要点原文","result":"pass|fail|uncovered|excluded","detail":"一句话证据","excludeReason":"result=excluded 时必填"}]}',
  ].join('\n')
}

/** 跑一个评审角度；读取或执行失败时标未覆盖，禁止评审门禁通过。 */
export async function runAngle(scoped, service, flow, parentAgent, signal, angle, plan = reviewTargetPlan(flow)) {
  try {
    const result = await spawnReadonlyChild(scoped, service, flow, parentAgent, signal, {
      label: '评审：' + angle.name,
      prompt: anglePrompt(flow, angle, service.workspaceOf(flow.cwd), plan),
    })
    if (result?.stopReason !== 'completed') {
      throw new Error('子代理未正常结束（' + (result?.stopReason ?? '缺少 stopReason') + '）')
    }
    const report = parseChildReport(result, isReviewReport, '有效的 JSON 评审报告（需要 verdict 和 findings）',
      (raw) => assertFindingLimits([{ ...raw, id: angle.id, name: angle.name }]))
    if (report.coverage === 'uncovered' || report.executionError) {
      throw new Error('子代理报告目标文件未检查或读取失败：' + (report.executionError ?? '未覆盖'))
    }
    // 校验只认提示给过的那份 plan：必读按 plan.targets，保底覆盖按 plan.audit，不再自己重算一遍 scope。
    const gaps = reviewReadGaps(flow, plan, report, result.readAttempts)
    if (!plan.targets.length || gaps.missing.length) {
      throw new Error('目标文件未完成读取或缺少有效内容证据：' + (gaps.missing.length ? gaps.missing.join('、') : '无可核对目标'))
    }
    if (gaps.auditMissed.length) {
      throw new Error('轮转审计文件没有读取记录：' + gaps.auditMissed.join('、') + '（本轮保底覆盖未完成）')
    }
    // 子代理与手工走同一套判定：缺字段只丢那一条（进 rejectedFindings），不连带把整个
    // 角度判成没评审。真没读完的路径在下面 catch 与 reviewReadGaps 里，带的是显式
    // coverage:'uncovered'（G55）——「补一下字段」和「没评审」不该共用一个 verdict。
    const normalized = normalizeSubmittedAngles(flow, [{ ...report, id: angle.id, name: angle.name }])[0]
    return {
      ...normalized,
      acceptance: normalizeAcceptance(flow, report.acceptance, { id: angle.id, name: angle.name }),
    }
  } catch (error) {
    rethrowChildCancellation(signal, error)
    return {
      id: angle.id,
      name: angle.name,
      verdict: 'advisory',
      suggestUpgrade: false, coverage: 'uncovered', executionError: error?.message ?? String(error),
      // 降级留痕：这个角度没产出可解析的报告，界面要能看见「有一条问题」而不只是
      // 一行 executionError。这条发现故意不带 file / line / evidence——下游
      // normalizeSubmittedAngles 会按同一条 checkFinding 判它缺定位证据，标成
      // unverified 并计入 rejectedFindings，与 Agent 手写一条没定位的发现同一待遇。
      findings: error instanceof RangeError ? [] : [{
        file: '',
        severity: 'MINOR',
        summary: '该角度的只读子代理没有产出报告：' + (error?.message ?? String(error)),
      }],
    }
  }
}

const pointKey = (point) => typeof point === 'string'
  ? point.normalize('NFKC').replace(/[\p{P}\s]/gu, '').toLowerCase()
  : ''
const hasPointId = (item) => item?.id !== undefined

function nearestPoints(point, rows) {
  const grams = (text) => {
    const chars = [...pointKey(text)]
    return new Set(chars.map((char, i) => char + (chars[i + 1] ?? '')))
  }
  const expected = grams(point)
  return rows.filter((item) => pointKey(item?.point)).map((item) => {
    const offered = grams(item.point)
    const common = [...offered].filter((gram) => expected.has(gram)).length
    return { point: item.point.trim().slice(0, 160), score: 2 * common / (expected.size + offered.size) }
  }).sort((left, right) => right.score - left.score)
    .map((item) => item.point).filter((text, index, all) => all.indexOf(text) === index).slice(0, 3)
}

/** 子代理结果按计划归档，保留未覆盖说明与填错编号的诊断。 */
export function archiveDirectionPoints(direction, rows) {
  return archivePointRows(direction, rows).points
}

function archivePointRows(direction, rows) {
  const plan = direction.pointPlan
  const unplanned = rows.filter((item) => !hasPointId(item))
  // 编号对不上任何计划要点的行：不是「没测」，是「填错了位置」。
  // 按要点内容能归位的先归位；归不了位的必须说清它对不上哪条，不能再默默算成未覆盖。
  const misplaced = misplacedPointRows(rows, plan)
  const planKeys = new Map()
  for (const { point } of plan) {
    const key = pointKey(point)
    planKeys.set(key, (planKeys.get(key) ?? 0) + 1)
  }
  const plannedIds = new Set(plan.map((point) => String(point?.id ?? '')))
  const uniquePlan = new Map()
  for (const point of plan) {
    const key = pointKey(point.point)
    if (key && planKeys.get(key) === 1) uniquePlan.set(key, point)
  }
  // 「填到另一条要点下」：那条结果的编号是计划里另一个要点的，要点文本却唯一指向这一条。
  // 只有这种才按内容归位。编号根本不在计划里（例如 unknown）是「对不上任何要点」，
  // 不是填错位置，只能按未覆盖记，并把最接近的候选摆出来，逼提交方改编号。
  const crossedTo = new Map()
  const crossed = new Set()
  for (const row of rows) {
    if (!hasPointId(row) || !plannedIds.has(String(row.id))) continue
    const key = pointKey(row?.point)
    const target = key ? uniquePlan.get(key) : null
    if (!target || String(target.id) === String(row.id)) continue
    crossedTo.set(String(target.id), row)
    crossed.add(row)
  }
  let accepted = 0
  const points = plan.map((expected) => {
    const own = rows.filter((item) => item?.id === expected.id && !crossed.has(item))
    const key = pointKey(expected.point)
    const matches = own.length || !key || planKeys.get(key) !== 1
      ? own : unplanned.filter((item) => pointKey(item?.point) === key)
    // 编号写错、要点内容对得上：按内容归位，并记住它原来填在了哪一条下。
    const shifted = matches.length ? null : crossedTo.get(String(expected.id)) ?? null
    const candidates = matches.length ? matches : (shifted ? [shifted] : [])
    const item = candidates[0]
    const from = matches.length ? '' : String(item?.id ?? '')
    if (candidates.length !== 1 || !POINT_RESULTS.includes(item?.result)) {
      // 「没测」和「填错」是两件事：前者要给出最接近的候选要点，后者只说明字段本身不可用。
      // 以前两种都写「没有该验证要点的唯一有效结果」，提交方看不出该改编号还是改字段名，
      // 只能猜（FG-01C / TST-01）。
      const strayResult = item?.result
      if (candidates.length === 1 && strayResult !== undefined && strayResult !== null && String(strayResult).trim() !== '') {
        return { ...expected, result: 'uncovered',
          detail: '该要点的 result 不可用（写的是「' + clampText(strayResult, 40) + '」），按未覆盖处理。'
            + '测试要点用 result：pass / fail / uncovered / excluded；acceptance 里的验收标准才用 status。' }
      }
      const nearest = nearestPoints(expected.point, rows)
      const strays = misplaced.length
        ? ' 报告里有 ' + misplaced.length + ' 条结果的编号对不上计划中的任何要点（'
          + misplaced.map((row) => String(row?.id ?? '（无编号）')).join('、')
          + '）：这不是没测，是填错了位置——请改编号，或把要点文本写成计划里的原文。'
        : ''
      const swapped = rows.filter((row) => row?.id === expected.id && crossed.has(row)).length
        ? ' 编号 ' + String(expected.id) + ' 下填的那条结果，要点写的是另一个验证要点，已经按内容归位到那边——这不是没测，是编号填反了。'
        : ''
      // 「来自 scope」的方向漏交时直接点名是哪条验收标准：账本上那条 AC 还是未覆盖，
      // 报告里只写一句通用话术，Agent 看不出该补哪一条（FG-E04）。
      const missing = direction?.source === 'scope'
        ? '这条验收标准没有提交测试要点结果：S4 报告必须逐条给出每个验收标准的结果（pass / fail / uncovered / excluded），漏交不会自动算通过。'
        : '没有该验证要点的唯一有效结果。'
      return { ...expected, result: 'uncovered', detail: missing + strays + swapped +
        (nearest.length ? ' 最接近的候选：' + nearest.join('、') : '') }
    }
    if (item.result === 'excluded' && (typeof item.excludeReason !== 'string' || !item.excludeReason.trim())) {
      return { ...expected, result: 'uncovered', detail: '该要点标为环境受限但缺少限制原因，按未覆盖处理。' }
    }
    // 与 normalizeSubmittedDirections 的白名单构造同一份上限（FD-07/TST-08）：
    // 快照上限是全局的，归位路径漏裁一样能顶穿 storage-failed。
    // 归位前缀先拼再裁：正文 2000 + 截断标记，总长与手工路径一致。
    const detail = typeof item.detail === 'string' ? item.detail : undefined
    accepted++
    return {
      ...expected,
      result: item.result,
      detail: clampText(from
        ? '这条结果填在了 ' + from + ' 下（编号对不上），已按要点内容归位。' + (detail ?? '')
        : (detail ?? ''), 2000),
      // 同一上限对齐（FD-07/TST-09）：400 字与手工路径一致。
      excludeReason: item.result === 'excluded' ? clampText(item.excludeReason, 400) : undefined,
      ...(from ? { misplacedFrom: from } : {}),
    }
  })
  return { points, accepted }
}

function testPointAudit(planned, submitted, matched, extra = 0) {
  const accepted = matched + extra
  return { planned, submitted, accepted, dropped: submitted - accepted, missing: planned - matched, extra }
}

/** 将手工提交绑定到固定计划。存在任何问题时，调用方须拒收整份报告。 */
export function bindSubmittedTestPoints(plan, submitted) {
  const problems = []
  const expectedDirections = new Map(plan.map((direction) => [direction.id, direction]))
  const bound = new Map()
  const extras = []
  const seen = new Set()
  let matched = 0
  let extra = 0
  for (const [index, direction] of submitted.entries()) {
    const { id, name, points } = direction
    const label = '测试方向「' + (id || name || '第 ' + (index + 1) + ' 个') + '」'
    const key = id ? 'id:' + id : 'name:' + name
    if (seen.has(key)) {
      problems.push(label + '重复提交。')
      continue
    }
    seen.add(key)
    const expected = expectedDirections.get(id)
    if (!expected) {
      if (!points.length || points.some(hasPointId)) {
        problems.push(label + '不在计划中。计划外方向必须提交非空的自定义要点，且不得使用要点 ID。')
        continue
      }
      const seenPoints = new Set()
      const custom = []
      for (const row of points) {
        const key = pointKey(row.point) || row.point
        if (!key || seenPoints.has(key)) {
          problems.push(label + '的自定义要点为空或重复：' + row.point)
          continue
        }
        seenPoints.add(key)
        custom.push(row)
      }
      if (custom.length) {
        extras.push({ id, name, source: 'extra', points: custom })
        extra += custom.length
      }
      continue
    }
    const byId = new Map(expected.pointPlan.map((point) => [point.id, point]))
    const byText = new Map()
    for (const point of expected.pointPlan) {
      const key = pointKey(point.point)
      if (!key) continue
      if (!byText.has(key)) byText.set(key, [])
      byText.get(key).push(point)
    }
    const rows = new Map()
    bound.set(id, rows)
    for (const row of points) {
      const textMatches = byText.get(pointKey(row.point)) ?? []
      const target = hasPointId(row) ? byId.get(row.id) : textMatches.length === 1 ? textMatches[0] : undefined
      if (!target) {
        problems.push(label + '中没有唯一匹配的计划要点：' + (row.id ?? row.point))
        continue
      }
      if (hasPointId(row) && textMatches.length && !textMatches.includes(target)) {
        problems.push(label + '中要点 ID ' + row.id + ' 与要点文本指向的计划要点不一致。')
        continue
      }
      if (rows.has(target.id)) {
        problems.push(label + '中计划要点 ' + target.id + ' 重复提交。')
        continue
      }
      // 归档只接收已确认的计划编号和正文，防止自动归位把结果转到另一条要点。
      rows.set(target.id, { ...row, id: target.id, point: target.point })
      matched++
    }
  }
  const planned = plan.reduce((count, direction) => count + direction.pointPlan.length, 0)
  if (planned && !matched) problems.push('没有任何提交的测试要点匹配当前计划。')
  const directions = plan.map((direction) => ({
    id: direction.id, name: direction.name,
    ...(direction.source ? { source: direction.source } : {}),
    points: archiveDirectionPoints(direction, [...(bound.get(direction.id)?.values() ?? [])]),
  }))
  return {
    directions: directions.concat(extras),
    pointAudit: testPointAudit(planned, submitted.reduce((count, direction) => count + direction.points.length, 0), matched, extra),
    problems,
  }
}

/** 跑一个测试方向；子代理失败时降级为「未覆盖」，不阻塞门禁。 */
export async function runDirection(scoped, service, flow, parentAgent, signal, direction) {
  const points = direction.pointPlan.map((point) => ({ ...point, result: 'uncovered' }))
  let submitted = 0
  try {
    const result = await spawnReadonlyChild(scoped, service, flow, parentAgent, signal, {
      label: '测试：' + direction.name,
      prompt: directionPrompt(flow, direction),
      directionId: direction.id,
    })
    if (result?.stopReason !== 'completed') {
      throw new Error('子代理未正常结束（' + (result?.stopReason ?? '缺少 stopReason') + '）')
    }
    // 与 runAngle 对齐补上 validateRaw：条数超限要在解析阶段就整份拒绝，否则一份
    // 塞了上千要点的报告会一路走到提交，把快照撑爆（TST-01 的另一半）。
    // 单条 result 写错不在这里拦——归档层会保留其余要点并说清是哪一条填错了。
    const report = parseChildReport(result, isTestReport, '有效的 JSON 测试报告（需要 points 数组）',
      (raw) => assertDirectionLimits([{ id: direction.id, points: raw?.points }]))
    submitted = report.points.length
    const { points: resolved, accepted } = archivePointRows(direction, report.points)
    return {
      id: direction.id, name: direction.name, points: resolved,
      pointAudit: testPointAudit(points.length, submitted, accepted),
      acceptance: normalizeAcceptance(flow, report.acceptance, { id: direction.id, name: direction.name }),
    }
  } catch (error) {
    rethrowChildCancellation(signal, error)
    return {
      id: direction.id,
      name: direction.name, executionError: error?.message ?? String(error),
      pointAudit: testPointAudit(points.length, submitted, 0),
      points: points.map((item) => ({
        ...item,
        detail: '只读子代理没有产出结果：' + (error?.message ?? String(error)),
      })),
    }
  }
}

