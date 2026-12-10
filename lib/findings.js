/**
 * dsh-flowgate · 评审/测试报告的形状
 *
 * 子代理交回来的报告是外部输入：字段可能缺、枚举可能错、条数可能超。
 * 这里只做一件事——把「外部交来的东西」判成一个确定的形状，并给出可读的拒绝理由。
 * 判定不落盘、不发事件，所以它是纯的；宿主工具与只读子代理两条路都走这一份，
 * 否则「手工提交能过、子代理提交被拒」这种分裂迟早出现。
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { CITATION_ENTRY_LIMIT, FINDINGS_LIMIT, FINDING_SUMMARY_LIMIT, MEASUREMENT_LIMIT, POINT_LIMIT, REPORT_ENTRY_LIMIT, clampText } from './limits.js'
import { clipGraphemes, normalizeEnum } from './text.js'
import { FINDING_IDENTIFIER, findingSource } from './flow.js'
import { normalizeAc } from './acceptance.js'
import { registerModuleRevision } from './revisions.js'

export { acceptanceRejections } from './acceptance.js'

export const FLOWGATE_MODULE_REVISION = '4964c00b081f120998a8dd106b73611d4f044e56da98547109ecbb591d3999dc'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

export const FINDING_KINDS = ['defect', 'design']
/** 评审角度的三种结论；别的写法先归一，认不出就只作诊断、不参与判定。 */
export const ANGLE_VERDICTS = ['pass', 'blocking', 'advisory']
/** 测试要点的四种结果：与 acceptance[].status 同一个枚举，字段名不同。 */
export const POINT_RESULTS = ['pass', 'fail', 'uncovered', 'excluded']

/**
 * 只认真正的布尔：'true' / 1 算真，'false' / 0 算假，其余写法当作没写（false）。
 *
 * 以前一律用 `=== true` 判，写字符串 'true' 会被静默读成 false——一个标记字段
 * 少了一条信息，谁也不会发现（REV-10）。
 */
function strictBoolean(value) {
  if (value === true || value === 1) return true
  if (value === false || value === 0) return false
  const normalized = normalizeEnum(value, ['true', 'false'])
  return normalized.ok ? normalized.value === 'true' : false
}
export const FINDING_EVIDENCE_LIMIT = 64
export const FINDING_TEXT_LIMIT = 300
export const FINDING_SHORT_LIMIT = 200
/**
 * 引文与源码行的比较口径（G46）：行首行尾的空白不参与比较，其余字符逐字一致，且只写一行。
 *
 * 为什么归一：子代理交回的是 JSON，模型最常丢的就是行首缩进。少两个空格并不说明它抄错了
 * 代码，只说明它没把排版一起抄回来；按整行逐字节比，这种丢缩进会把整条角度判成未核实，
 * 进而卡住门禁（N13）。
 *
 * 为什么只归一「首尾」：行内空白一变就说明引的不是同一行（const a = b 与 const a=b 是两种
 * 写法），这一维必须继续逐字比，否则引错写法也能过。
 */
export const QUOTE_RULE = '行首行尾的空白不参与比较，其余字符（含行内空格）必须逐字一致，且只能写一行'
export function quoteMatchesLine(quote, line) {
  if (typeof quote !== 'string') return false
  if (/[\r\n]/u.test(quote)) return false
  const target = quote.trim()
  if (!target) return false
  return target === String(line ?? '').trim()
}
/**
 * 一条发现的完整性判定，返回 { missing, unverified } 两组字段名。
 *
 * missing 是形状问题（字段缺失、枚举外、expected 等于 actual），unverified 是内容
 * 对不上（要读文件才知道）。两者处置不同：前者逐条丢弃，后者保留原严重度降级成
 * 建议——内容对不上就整条丢掉，会把「这里可能有问题」这个最该人看一眼的信号一起丢。
 */
export function checkFinding(flow, finding, sources) {
  const missing = []
  const unverified = []
  // 字段写了但内容不合格（目前只有 evidence）：它和「漏写」一样要丢弃这条发现，
  // 但回执必须说清是哪一种——否则 Agent 会去补一个已经填过的字段，然后撞同一堵墙。
  const invalid = []
  const asText = (value) => (typeof value === 'string' ? value.trim() : '')
  const file = asText(finding?.file)
  if (!file) missing.push('file')
  if (!['CRITICAL', 'MAJOR', 'MINOR'].includes(finding?.severity)) missing.push('severity')
  if (!asText(finding?.summary)) missing.push('summary')
  const kind = FINDING_KINDS.includes(finding?.kind) ? finding.kind : null
  if (!kind) missing.push('kind')
  const evidence = asText(finding?.evidence)
  if (!evidence) missing.push('evidence')
  else if (!FINDING_IDENTIFIER.test(evidence)) {
    // 整行源码、一句话描述都进这里：字段在，但它不是一个「文件里真实出现的标识符」。
    missing.push('evidence')
    invalid.push({ field: 'evidence', why: '不是文件里真实出现的标识符：整行源码、一句话描述、超长串都不算' })
  }
  if (kind === 'defect') {
    if (!Number.isInteger(finding?.line) || finding.line < 1) missing.push('line')
    const repro = finding?.repro ?? {}
    const expected = asText(repro.expected)
    const actual = asText(repro.actual)
    if (!asText(repro.when)) missing.push('repro.when')
    if (!expected) missing.push('repro.expected')
    if (!actual) missing.push('repro.actual')
    // 期望与实际写成同一句话等于没写复现：这条发现自己证明了自己不成立。
    if (expected && expected === actual) missing.push('repro.actual')
  }
  if (kind === 'design') {
    const basis = finding?.basis ?? {}
    if (!asText(basis.quote)) missing.push('basis.quote')
    if (!asText(basis.conflict)) missing.push('basis.conflict')
  }
  if (finding?.severity !== 'MINOR') {
    const counter = finding?.counter ?? {}
    if (!asText(counter.attempt)) missing.push('counter.attempt')
    if (counter.survived !== true) missing.push('counter.survived')
  }
  // 形状不全时不读文件：先补字段，别让「文件里找不到」掩盖「根本没写」。
  if (missing.length) return { missing, unverified, invalid }
  const source = findingSource(flow, file, sources)
  if (!source) {
    unverified.push('无法读取 ' + file + '（文件不存在或不在项目内）')
    return { missing, unverified, invalid }
  }
  if (!source.words.has(evidence)) unverified.push('evidence 标识符 ' + evidence + ' 不在 ' + file + ' 中')
  if (kind === 'defect' && finding.line > source.lineCount) {
    unverified.push('line ' + finding.line + ' 超出 ' + file + ' 的 ' + source.lineCount + ' 行')
  }
  if (kind === 'design') {
    const quote = finding?.basis?.quote
    if (typeof quote === 'string' && !source.lines.some((line) => quoteMatchesLine(quote, line))) unverified.push('basis.quote 不是 ' + file + ' 中真实存在的一行（' + QUOTE_RULE + '）')
  }
  // 位置以实际读到的文件为凭：后续判断「这条发现是否在 scope 内」只用这个值，
  // 不再相信子代理自填的 file 字符串。
  return { missing, unverified, invalid, resolvedFile: source.path }
}

/** 发现字段一律按上限裁剪：新字段和老字段走同一套，超长原文不能借新字段进快照。 */
export function clampFinding(finding) {
  const item = finding && typeof finding === 'object' ? finding : {}
  // 非字符串一律丢弃：子代理入口不经 schema，原样保留对象就能把任意大的嵌套值写进快照，
  // 而超过 8 MiB 的快照在冷恢复时会被整条跳过——一条伪造的额外字段足以让流程重启后消失。
  const clip = (value, limit) => (typeof value === 'string' ? clampText(value, limit) : undefined)
  // 长文本按原文核实后再裁剪；指纹让不同的期望/实际在快照里仍可区分。
  const clipProof = (value, limit) => typeof value !== 'string' ? undefined
    : clipGraphemes(value, limit).truncated
      ? clipGraphemes(value, limit).text + '…（超长已截断，SHA-256 ' + createHash('sha256').update(value).digest('hex').slice(0, 16) + '）'
      : value
  const normalized = {
    kind: item.kind,
    // 行号只认正整数：design 分支不要求 line，但「写了」就得是个真行号——原样透传
    // 会让 'abc' 与 -1 进快照，界面再把它当「第几行」念出来（REV-07）。
    line: Number.isSafeInteger(item.line) && item.line > 0 ? item.line : undefined,
    severity: item.severity,
    file: clampText(item.file, 400),
    ac: typeof item.ac === 'string' ? clampText(item.ac, 64) : undefined,
    summary: clampText(item.summary, FINDING_SUMMARY_LIMIT),
    evidence: clip(item.evidence, FINDING_EVIDENCE_LIMIT),
  }
  if (item.repro !== undefined) {
    normalized.repro = item.repro && typeof item.repro === 'object'
      ? { when: clip(item.repro.when, FINDING_SHORT_LIMIT), expected: clipProof(item.repro.expected, FINDING_SHORT_LIMIT), actual: clipProof(item.repro.actual, FINDING_SHORT_LIMIT) }
      : undefined
  }
  if (item.basis !== undefined) {
    normalized.basis = item.basis && typeof item.basis === 'object'
      ? { quote: clipProof(item.basis.quote, FINDING_TEXT_LIMIT), conflict: clip(item.basis.conflict, FINDING_TEXT_LIMIT) }
      : undefined
  }
  if (item.counter !== undefined) {
    normalized.counter = item.counter && typeof item.counter === 'object'
      ? { attempt: clip(item.counter.attempt, FINDING_TEXT_LIMIT), survived: item.counter.survived }
      : undefined
  }
  return normalized
}

/** 两条评审入口共用原始数量检查，禁止未校验的超限项补入计数。 */
export function assertFindingLimits(angles) {
  const exceeded = (Array.isArray(angles) ? angles : [])
    .filter((angle) => Array.isArray(angle?.findings) && angle.findings.length > FINDINGS_LIMIT)
  if (!exceeded.length) return
  const listed = exceeded.slice(0, 10).map((angle) => {
    const name = (typeof angle?.name === 'string' ? angle.name.trim() : '')
      || (typeof angle?.id === 'string' ? angle.id.trim() : '') || '未命名角度'
    const end = name.length > 120 && /[\uD800-\uDBFF]/.test(name[119]) ? 119 : 120
    return clampText(name, end) + ' ' + angle.findings.length + ' 条'
  })
  if (exceeded.length > 10) listed.push('另有 ' + (exceeded.length - 10) + ' 个角度超限')
  throw new RangeError(clampText('这些评审角度的发现超过单角度上限 ' + FINDINGS_LIMIT + ' 条：'
    + listed.join('、') + '；请缩减到上限以内后重新提交整份报告。', 2000))
}

/**
 * 测试方向与验证要点的条数上限：手工提交超限整份拒绝。
 *
 * 这里曾经是 slice(0, REPORT_ENTRY_LIMIT) 之后再统计 failed：第 41 个方向里的
 * 失败条目从账本里凭空消失，门禁于是报告「0 失败」并放行。裁剪要么发生在判定
 * 之后、并且把丢了多少写进返回体，要么干脆不发生——手工报告选了后者：提交方
 * 自己能缩减，就不该由宿主替它决定哪条失败不重要。
 */
export function assertDirectionLimits(directions) {
  const items = Array.isArray(directions) ? directions : []
  const problems = []
  if (items.length > REPORT_ENTRY_LIMIT) {
    problems.push('测试方向 ' + items.length + ' 条（上限 ' + REPORT_ENTRY_LIMIT + ' 条）')
  }
  const wide = []
  items.forEach((direction, index) => {
    const count = Array.isArray(direction?.points) ? direction.points.length : 0
    if (count <= POINT_LIMIT) return
    const name = (typeof direction?.name === 'string' ? direction.name.trim() : '')
      || (typeof direction?.id === 'string' ? direction.id.trim() : '') || '第 ' + (index + 1) + ' 个方向'
    wide.push(clampText(name, 120) + ' ' + count + ' 条')
  })
  if (wide.length) {
    const listed = wide.slice(0, 10)
    if (wide.length > 10) listed.push('另有 ' + (wide.length - 10) + ' 个方向超限')
    problems.push('单个方向的验证要点超过上限 ' + POINT_LIMIT + ' 条：' + listed.join('、'))
  }
  if (!problems.length) return
  throw new RangeError(clampText('测试报告超过条数上限，宿主没有截断后再统计：' + problems.join('；')
    + '。请缩减到上限以内后重新提交整份报告——被截掉的失败条目会从账本里消失。', 2000))
}

/** 验收证据条数上限：同样整份拒绝，不替提交方挑哪条证据不重要。 */
export function assertAcceptanceLimits(records) {
  const count = Array.isArray(records) ? records.length : 0
  const limit = REPORT_ENTRY_LIMIT * 4
  if (count <= limit) return
  throw new RangeError(clampText('验收证据 ' + count + ' 条，超过单次提交上限 ' + limit
    + ' 条；请缩减后重新提交，宿主不会替你丢掉排在后面的证据。', 2000))
}

/** 评审角度条数上限：超限整份拒绝，别让后面的角度连账本都进不去。 */
export function assertAngleLimits(angles) {
  const count = Array.isArray(angles) ? angles.length : 0
  if (count <= REPORT_ENTRY_LIMIT) return
  throw new RangeError(clampText('评审角度 ' + count + ' 个，超过单次提交上限 ' + REPORT_ENTRY_LIMIT
    + ' 个；请合并或缩减后重新提交整份报告。', 2000))
}

export function deriveAngleVerdict(findings, rejectedFindings = [], coverage) {
  if (findings.some((item) => item.severity !== 'MINOR' && item.unverified !== true)) return 'blocking'
  // 未覆盖只能来自显式声明。以前「提交的发现全部未核实」也算未覆盖，于是
  // 「一条位置对得上、只是缺个字段的 MINOR」会把整个角度判成没评审过，报告当场
  // 被拦成 needs-revision——提交方唯一能过的形态变成零发现，等于逼它说没发现问题。
  // 「这条发现不可信」由 artifactSignals.unverified 单独判，不必借未覆盖来表达。
  // 认不出的写法一律按未覆盖处理：'Uncovered'、' uncovered '、拼错的都算有人声明过
  // 「这个角度我没看完」。反方向（当 pass）是 fail-open，最危险的一类——错得越离谱，
  // 看起来越合格。
  if (coverage === true) return 'uncovered'
  if (typeof coverage === 'string' && coverage.trim() !== '') return 'uncovered'
  // 被丢弃的发现仍算「这个角度有内容」：写成 pass 等于把一次格式错误洗成通过。
  return findings.length || rejectedFindings.length ? 'advisory' : 'pass'
}

export function normalizeSubmittedAngles(flow, angles) {
  assertFindingLimits(angles)
  assertAngleLimits(angles)
  const sources = new Map()
  const rank = { CRITICAL: 0, MAJOR: 1, MINOR: 2 }
  // 条数已由 assertAngleLimits 挡在上限内：这里不再 slice，避免静默丢掉整个角度。
  return (Array.isArray(angles) ? angles : []).map((angle, angleIndex) => {
    // findings 不是数组时整份拒绝，不静默清空：清空等于把一个「写错格式的角度」判成
    // 零发现 pass——错得越离谱看起来越合格（REV-05）。缺这个键仍按零发现处理，
    // 因为「没发现问题」本身就是合法结论。
    if (angle?.findings !== undefined && angle?.findings !== null && !Array.isArray(angle.findings)) {
      throw new RangeError(clampText('第 ' + (angleIndex + 1) + ' 个角度的 findings 必须是数组，现在是 '
        + (typeof angle.findings) + '。没有发现就写空数组 []。', 2000))
    }
    // 先按提交顺序编号再排序截断：报错要能指回提交者实际写下的第几条。
    const pairs = (Array.isArray(angle?.findings) ? angle.findings : [])
      .map((raw, index) => ({ raw, finding: clampFinding(raw), index }))
    pairs.sort((left, right) => (rank[left.finding?.severity] ?? 3) - (rank[right.finding?.severity] ?? 3))
    const rejectedFindings = []
    const findings = []
    for (const { raw, finding, index } of pairs) {
      const verdict = checkFinding(flow, raw, sources)
      if (verdict.missing.length) {
        // 只留定位与缺失字段：不把非法值或原文带进快照。
        rejectedFindings.push({
          index,
          severity: ['CRITICAL', 'MAJOR', 'MINOR'].includes(finding.severity) ? finding.severity : 'INVALID',
          missing: verdict.missing,
          // 内容不合格与漏写分开记：回执对这两种给的措辞不同，字段名却可能相同。
          ...(verdict.invalid?.length ? { invalid: verdict.invalid } : {}),
        })
        continue
      }
      // resolvedFile 由 checkFinding 的读取结果写入，不是提交字段：clampFinding 不会保留
      // 提交者自填的同名值，这里再覆盖一次。
      const positioned = verdict.resolvedFile ? { ...finding, resolvedFile: clampText(verdict.resolvedFile, 400) } : finding
      // FG-E02：unverified 只发生在排序后的循环里，退回回执要报「提交时的第几条」，
      // 所以排序前的提交序号必须随条目存下来，否则回执序号会跟着 severity 排序漂移。
      findings.push(verdict.unverified.length ? { ...positioned, unverified: true, unverifiedReason: clampText(verdict.unverified.join('；'), FINDING_SUMMARY_LIMIT), submittedIndex: index } : positioned)
    }
    const derived = deriveAngleVerdict(findings, rejectedFindings, angle?.coverage)
    const normalized = { id: clampText(angle?.id, 64), name: clampText(angle?.name, 120),
      verdict: derived, suggestUpgrade: strictBoolean(angle?.suggestUpgrade), findings }
    // 提交方自填的 verdict 只作诊断：判定一律由发现推导，声明值不参与、也不进判定字段。
    // 以前把原值原样写进 verdictConflict，等于让任意长度的脏值借诊断字段进快照。
    const declared = normalizeEnum(angle?.verdict, ANGLE_VERDICTS)
    if (declared.raw && declared.value !== derived) {
      normalized.verdictConflict = { declared: clampText(declared.raw, 32), derived }
    }
    // 写错不等于没写：coverage 只要给了一个非空字符串（或 true），就按「声明未覆盖」处理。
    // 声明值本身留一份原文，界面据此说清「它写的是 Uncovered」而不是悄悄改写成 uncovered。
    const coverage = angle?.coverage
    const declaredCoverage = coverage === true ? 'true' : typeof coverage === 'string' ? clampText(coverage, 64) : ''
    if (derived === 'uncovered' && declaredCoverage && declaredCoverage !== 'uncovered') {
      normalized.coverageRaw = declaredCoverage
    }
    // 未覆盖只由显式声明带出：默认文案不再替提交方编一个「发现均未通过证据核对」，
    // 那句话把「没读完文件」和「发现缺字段」混成一种，正是 N14 里读不出来的那部分。
    if (derived === 'uncovered') {
      normalized.coverage = 'uncovered'
      // 原因不能因为「声明写得不够规范」而丢：它是这条记录唯一能解释「为什么没看完」的东西。
      normalized.executionError = clampText(angle?.executionError, 1000) || '该角度声明为未覆盖（目标文件没读完或读取失败）'
    }
    // 没有丢弃项时不写这个键：字段存在就代表「有发现没进来」。
    if (rejectedFindings.length) normalized.rejectedFindings = rejectedFindings
    return normalized
  })
}

export const ACCEPTANCE_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      ac: { type: 'string' }, status: { type: 'string', enum: ['pass', 'fail', 'uncovered', 'excluded'] },
      excludeReason: { type: 'string', description: 'status=excluded 时必填：这条验收标准为什么在当前环境无法验证（缺依赖、需要网络或特权、需要特定系统）。只写原因不算数：必须同时提交 probe，否则按未覆盖处理。' },
      probe: {
        type: 'object',
        description: 'status=excluded 时必填：真的跑过那条命令的探测记录。command 必须在 scope.commands 清单内，exitCode 必须是非零整数，failure 写报错原文。',
        properties: {
          command: { type: 'string' }, exitCode: { type: 'integer' }, failure: { type: 'string' },
        },
        required: ['command', 'exitCode', 'failure'], additionalProperties: false,
      },
      method: { type: 'string', enum: ['unit', 'integration', 'visual', 'manual'] },
      summary: { type: 'string', description: '可选：一句话说明是怎么验证的，不参与判定。不要在这里写「文件:行号」冒充证据——要写就写进 citations。' },
      version: { type: 'string', description: '可省略：省略时由工具自动填当前内容快照 id。仅当证据确实对应另一份代码（例如重跑旧版本）时才显式填写；与当前快照不一致的证据不会被补盖当前版本，会按未覆盖计入账本。' },
      citations: {
        type: 'array',
        description: '通过结论必须给出实际证据位置：文件、行号与该行里的关键片段。宿主会读文件核对，对不上按未覆盖处理。',
        items: {
          type: 'object',
          properties: {
            file: { type: 'string', description: '项目内相对路径；必须在冻结 scope 内或是 test/ 下的测试文件。' },
            line: { type: 'integer', description: '行号，从 1 开始。' },
            anchor: { type: 'string', description: '该行里真实出现的关键片段（逐字符照抄）；行号会漂，anchor 才是核对依据，允许 ±3 行。' },
          },
          required: ['file', 'line', 'anchor'],
          additionalProperties: false,
        },
      },
      command: { type: 'string', description: 'unit/integration 通过时必填：实际执行的命令，必须在 scope 的命令清单内。人工核验（manual）不需要。' },
      exitCode: { type: 'integer', description: 'command 的退出码，必须为 0。' },
      artifact: { type: 'string' }, evidenceId: { type: 'string', description: '真实页面 inspectLayout 采集后返回的布局证据回执 ID。' },
      runtime: {
        type: 'object', properties: {
          hostRevision: { type: 'string' }, clientRevision: { type: 'string' }, pageId: { type: 'string' },
          viewport: { type: 'object', properties: { width: { type: 'number' }, height: { type: 'number' } }, required: ['width', 'height'], additionalProperties: false },
        }, required: ['hostRevision', 'clientRevision', 'viewport'], additionalProperties: false,
      },
      measurements: { type: 'array', items: {
        type: 'object', properties: {
          element: { type: 'string' }, reference: { type: 'string' },
          left: { type: 'number' }, right: { type: 'number' }, referenceLeft: { type: 'number' }, referenceRight: { type: 'number' },
        }, required: ['element', 'reference', 'left', 'right', 'referenceLeft', 'referenceRight'], additionalProperties: false,
      } },
    }, required: ['ac', 'status', 'method'], additionalProperties: false,
  },
}

/**
 * 验收证据的 version 由提交时刻统一盖戳。
 *
 * 工具自己算出内容快照却不回传 id，让 Agent 去别处抄，抄错了只会静默把证据
 * 判成「版本不一致」——一份 12 条全 pass 的报告一夜之间全变未覆盖就是这么来的。
 * 现在：留空即由工具填当前快照 id；Agent 显式写了别的版本则原样保留，
 * 绝不替它补盖当前版本——那会把「对着旧代码测的」改写成「对着新代码测的」，
 * 是伪造证据。写了旧版本就照实记旧版本，账本据此判未覆盖并给出原因。
 */
export function stampAcceptanceVersions(records, snapshot) {
  const id = typeof snapshot?.id === 'string' ? snapshot.id : ''
  return (Array.isArray(records) ? records : []).map((entry) => {
    if (entry?.rejection) return entry
    const declared = typeof entry?.version === 'string' ? entry.version.trim() : ''
    return { ...entry, version: declared || id }
  })
}

/** Keep current-version AC evidence when a top-level manual report is reused automatically. */
export function reportAcceptance(flow, reports, submitted, snapshot) {
  const records = submitted != null
    ? normalizeAcceptance(flow, submitted)
    : reports.flatMap((report) => {
      const raw = Array.isArray(report.acceptance) ? report.acceptance : []
      const normalized = normalizeAcceptance(flow, raw, report)
      // 子代理入口已逐项校验。汇总时保留当时的拒收原因和位置。
      return normalized.map((entry, index) => {
        const previous = raw[index]?.rejection
        if (!previous) return entry
        return { ac: entry.ac, index, origin: entry.origin, rejection: {
          code: clampText(previous.code, 64), reason: clampText(previous.reason, 1000),
        } }
      })
    })
  return stampAcceptanceVersions(records, snapshot)
}

export function normalizeAcceptance(flow, records, source) {
  const criteria = new Map()
  for (const item of flow.scope?.data?.acceptance_criteria ?? []) {
    const key = normalizeAc(item?.id)
    if (key) criteria.set(key, criteria.has(key) ? null : item.id.trim())
  }
  const origin = source ? { id: clampText(source.id, 64), name: clampText(source.name, 120) } : undefined
  // 整份报告条数限制由入口检查。这里给每条坏证据留下拒收原因和提交位置。
  return (Array.isArray(records) ? records : []).map((entry, index) => {
    const key = normalizeAc(entry?.ac)
    const ac = criteria.get(key)
    const reject = (code, reason) => ({
      ac: ac ?? (typeof entry?.ac === 'string' ? clampText(entry.ac, 64) : ''), index, origin,
      rejection: { code, reason },
    })
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return reject('invalid-record', '验收证据必须是对象')
    if (!key) return reject('invalid-ac', '验收证据缺少有效的 AC 引用')
    if (ac === null) return reject('ambiguous-ac', '验收标准 ID 重复，无法唯一关联执行证据')
    if (ac === undefined) return reject('unknown-ac', '验收证据引用了未声明的标准：' + clampText(entry.ac, 64))
    const status = typeof entry.status === 'string' ? entry.status.trim().toLowerCase() : ''
    const method = typeof entry.method === 'string' ? entry.method.trim().toLowerCase() : ''
    if (!['pass', 'fail', 'uncovered', 'excluded'].includes(status)) return reject('invalid-status', '验收证据状态无效')
    if (!['unit', 'integration', 'visual', 'manual'].includes(method)) return reject('invalid-method', '验收证据方法无效')
    // 单条证据内部的测量与引用同样不截断：少一条测量会让账本比对失败，
    // 少一条引用会让「引用过的文件」凭空消失。超限就拒绝，让提交方自己缩减。
    if (entry.measurements != null && !Array.isArray(entry.measurements)) return reject('invalid-measurements', '视觉测量必须是数组')
    if (entry.citations != null && !Array.isArray(entry.citations)) return reject('invalid-citations', '文件引用必须是数组')
    const rawMeasurements = Array.isArray(entry.measurements) ? entry.measurements : []
    if (rawMeasurements.length > MEASUREMENT_LIMIT) {
      return reject('measurement-limit', '验收证据 ' + ac + ' 带了 ' + rawMeasurements.length
        + ' 条视觉测量，超过单条上限 ' + MEASUREMENT_LIMIT + ' 条；宿主不会替你丢掉后面的测量，请缩减后重新提交。')
    }
    const rawCitations = Array.isArray(entry?.citations) ? entry.citations : []
    if (rawCitations.length > CITATION_ENTRY_LIMIT) {
      return reject('citation-limit', '验收证据 ' + ac + ' 带了 ' + rawCitations.length
        + ' 条文件引用，超过单条上限 ' + CITATION_ENTRY_LIMIT + ' 条；宿主不会替你丢掉后面的引用，请缩减后重新提交。')
    }
    const measurements = rawMeasurements.map((item) => ({
      element: clampText(item?.element, 400), reference: clampText(item?.reference, 400),
      left: item?.left, right: item?.right, referenceLeft: item?.referenceLeft, referenceRight: item?.referenceRight,
    }))
    // probe 是环境受限的唯一可信凭据：命令、退出码、失败原文都由执行方留下，
    // 少了它，excludeReason 又变回「一句理由就免验」。
    const probe = entry?.probe && typeof entry.probe === 'object'
      ? { command: clampText(entry.probe.command, 400), exitCode: entry.probe.exitCode, failure: clampText(entry.probe.failure, 4000) }
      : undefined
    return {
      ac, status, method, index, origin, excludeReason: clampText(entry.excludeReason, 400), probe,
      summary: clampText(entry.summary, 1000), version: clampText(entry.version, 64), artifact: clampText(entry.artifact, 1000),
      citations: rawCitations.map((item) => ({
        file: clampText(item?.file, 400), line: item?.line, anchor: clampText(item?.anchor, 1000),
      })),
      command: clampText(entry.command, 1000), exitCode: entry.exitCode,
      evidenceId: clampText(entry.evidenceId, 64),
      runtime: entry.runtime ? { hostRevision: entry.runtime.hostRevision, clientRevision: entry.runtime.clientRevision, pageId: entry.runtime.pageId, viewport: entry.runtime.viewport } : undefined,
      measurements,
    }
  })
}

/**
 * 报告里「填错位置」的行：带了编号，却对不上计划里的任何一项。
 *
 * 这类行以前会被静默丢掉——按编号匹配不到它，按要点文本找又被当成「有编号」排除掉，
 * 于是同一个方向下的要点一起显示「未覆盖」。填错位置和没测是两件事：
 * 前者能按要点内容归位，只有后者才是真的没测到。
 */
export function misplacedPointRows(rows, plan) {
  const planned = new Set((Array.isArray(plan) ? plan : []).map((point) => point?.id))
  return (Array.isArray(rows) ? rows : []).filter((item) => item?.id !== undefined && !planned.has(item.id))
}

/**
 * 每个测试要点的结果字段本身是否可用。
 *
 * 同一份 flowgate_test 交件里，points[] 用 result、acceptance[] 用 status——两个相邻
 * 数组两个名字，写串了是很自然的事。写串之后归档层只认 result 的四值，认不出就降级
 * 「未覆盖」，于是 status:'fail' 也变成「没测」，真实失败被记成缺口（FG-01C / TST-01）。
 *
 * 判定放在交件期、整份拒绝：格式错提交方自己就能改；放行落盘只会在账本里留下一条假
 * 未覆盖，逼用户为一个不存在的缺口做带缺口验收。
 */
function collectPointResultProblems(directions) {
  const problems = []
  const rows = Array.isArray(directions) ? directions : []
  rows.forEach((direction, directionIndex) => {
    const points = Array.isArray(direction?.points) ? direction.points : []
    points.forEach((point, pointIndex) => {
      const where = '第 ' + (directionIndex + 1) + ' 个测试方向的第 ' + (pointIndex + 1) + ' 个要点'
      const label = clampText(point?.id ?? point?.point ?? '', 80)
      const named = label ? '「' + label + '」' : ''
      const add = (reason) => problems.push({ direction, message: where + named + reason })
      const raw = point?.result
      if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
        const strayStatus = point?.status
        if (strayStatus !== undefined && strayStatus !== null && String(strayStatus).trim() !== '') {
          add('把结果写在了 status 字段（现在是「' + clampText(strayStatus, 40) + '」）。'
            + '测试要点用 result，acceptance 里的验收标准才用 status，两个字段不通用。')
        } else {
          add('没有 result 字段。每个要点都要写 result：pass / fail / uncovered / excluded。')
        }
        return
      }
      const normalized = normalizeEnum(raw, POINT_RESULTS)
      if (!normalized.ok) {
        add('的 result 写成了「' + clampText(raw, 40) + '」，只认 pass / fail / uncovered / excluded。')
      }
    })
  })
  return problems
}

export function pointResultProblems(directions) {
  return collectPointResultProblems(directions).map(({ message }) => message)
}

/** 结果字段不合法时整份拒绝；与 assertDirectionLimits 同一立场（写侧一次说清，不落半份）。 */
export function assertPointResults(directions) {
  const problems = collectPointResultProblems(directions)
  if (!problems.length) return
  const note = '这份报告没有落盘，改好后重新提交整份。'
  if (problems.length === 1) throw new RangeError(clampText(problems[0].message + ' ' + note, 2000))

  const footer = (listed) => listed < problems.length
    ? '另有 ' + (problems.length - listed) + ' 处问题未列出。\n' + note
    : note
  const lines = []
  let length = 0
  for (const { direction, message } of problems.slice(0, 10)) {
    const directionId = clampText(direction?.id, 64)
    const location = directionId ? '测试方向「' + directionId + '」：' : ''
    // 动态字段里的换行也写成可见文本，避免一条诊断被拆成多行。
    const line = ('- ' + location + message).replace(/\r\n|[\r\n\u0085\u2028\u2029]/gu, '\\n')
    const nextLength = length + line.length + 1
    if (nextLength + footer(lines.length + 1).length > 2000) break
    length = nextLength
    lines.push(line)
  }
  throw new RangeError([...lines, footer(lines.length)].join('\n'))
}

export function normalizeSubmittedDirections(directions) {
  assertDirectionLimits(directions)
  // 这里不判 result 的写法：子代理报告已经跑完，降级成「未覆盖」并写明原因才是可行动的结果
  // （archiveDirectionPoints 负责）。手工交件才整份拒绝——那是 Agent 当场能改的东西，
  // 判定放在 flowgate_test 的入口（assertExclusions → assertPointResults）。
  return (Array.isArray(directions) ? directions : []).map((direction) => ({
    ...direction,
    id: clampText(direction?.id, 64),
    name: clampText(direction?.name, 120),
    // 逐字段白名单构造，不再 `...point` 裸展开：多余字段以前原样落盘，而快照有
    // 8 MiB 上限，一条伪造的额外字段足以让整份报告提交失败（FD-05）。
    points: (Array.isArray(direction?.points) ? direction.points : []).map((point) => {
      const normalized = normalizeEnum(point?.result, POINT_RESULTS)
      const id = clampText(point?.id, 64)
      const detail = clampText(point?.detail, 2000)
      const excludeReason = clampText(point?.excludeReason, 400)
      return {
        // 缺 id 与 id 为空串是两件事：前者是「按要点文本归位」的手工交件，后者会让
        // usesPointIds 误判成「用了稳定编号」，于是走严格归位、自定义要点全成未覆盖。
        ...(id ? { id } : {}),
        point: clampText(point?.point, 400),
        // 认得出就落规范写法：' PASS ' 与 'pass' 落到账本是同一个值。
        result: normalized.ok ? normalized.value : clampText(point?.result, 40),
        // detail / excludeReason 恒写键（可为空串）：手工交件的 points 形状是「这几个
        // 字段总在」，下游比对与界面都按这个形状读（N18 的用例锁的就是它）。
        detail,
        excludeReason,
      }
    }),
  }))
}

