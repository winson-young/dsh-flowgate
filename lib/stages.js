/**
 * 四阶段的静态定义与默认值：阶段顺序、展示文案、内置清单、两档预设、门禁等待上限。
 *
 * 这些表原来散在 lib/index.js 顶部（常量区）与「工作区配置」分区里。它们共同的形状是
 * 「被别处读、自己不读别人」——没有 IO、没有流程状态，所以搬成独立模块后依赖方向是单向的：
 * 流程模型、工具、路由都从这里取默认值，本模块不反向依赖任何一层。
 *
 * 内置清单必须留在这里而不是写进工作区配置：用户可以在 config.json 里改内容、加条目，
 * 但「内置了哪几条」是产品定义，不能随某个仓库的配置漂移。
 */
import { DATA_DIR } from './scope.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '48ee60f21156e06ae7827e2f47dd42c982c640de741e0284607af6b06ba2c2a1'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/** 阶段顺序固定，不可增删、不可调序。 */
export const STAGES = ['S1', 'S2', 'S3', 'S4']
export const STAGE_LABEL = { S1: '需求分析', S2: '开发', S3: '评审', S4: '测试' }
export const STAGE_OUTPUT = {
  S1: '对齐确认 + scope.json',
  S2: '代码变更（对照 scope）',
  S3: '评审报告',
  S4: '测试报告',
}
export const NEXT_STAGE = { S1: 'S2', S2: 'S3', S3: 'S4', S4: null }

/** 流程结束方式的说人话版本：三条消费端只读这一份，不各自拼「done（）」。 */
export const TERMINAL_LABEL = {
  done: '流程已结束（全部验收通过）',
  cancelled: '流程已放弃',
}

/** 需求分析规则可配置；阶段顺序、scope 冻结及门禁仍由宿主强制执行。 */
export const BUILTIN_ANALYSIS_RULES = [
  {
    id: 'clarify-goal',
    name: '明确目标与约束',
    points: [
      '从需求原文确认目标、预期行为与必要约束',
      '只追问现有信息无法回答的关键决策，一次一个问题',
      '只问用户说了算的事：要什么、给谁用、什么算做完、能接受什么代价',
      '怎么实现是你自己的决定——技术选型、命名、文件结构、协议、并发模型写进 assumptions，不拿去问用户',
      '用户答不上来的问题说明问错了：换成「上次遇到这种情况你们是怎么处理的」再问',
    ],
  },
  {
    id: 'grill-until-agreed',
    name: '追问到共识再动手',
    points: [
      '每次只问一个关键决策，把模糊表述、隐含假设和关键取舍逼出来',
      '用用户的话问：不出现类名、函数名、文件路径、协议名；术语非用不可时在同一句里解释',
      '每个问题都落到看得见的东西——什么情况下、做了什么、看到什么；填不出这三格的问题不是用户能拍板的',
      '不要问「这样设计好不好」这类态度问题，要问上一次具体发生了什么',
      '模糊形容词（快、稳、友好、差不多）没有量化指标时，必须问成具体数字或具体场景',
      '答完接着问下一个，不提前把后面的问题摆出来',
      '未决问题清零、双方认可同一结论后才提交对齐确认',
    ],
  },
  { id: 'define-scope', name: '界定实施范围', points: ['列出允许修改的具体文件与不在范围内的事项', '说明方案、依赖与风险，等待用户批准 scope 后开发'] },
  { id: 'acceptance-evidence', name: '明确验收证据', points: ['给出可观察、可验证的验收标准', '覆盖必要的边界、异常和相邻功能影响'] },
]

/** 内置评审角度。工作区可修改内容，原始定义保留用于对照。 */
export const BUILTIN_ANGLES = [
  {
    id: 'security',
    name: '安全',
    points: ['凭据与敏感数据的读取/落盘路径', '注入、越权、路径穿越', '依赖与配置的暴露面'],
  },
  {
    id: 'correctness',
    name: '正确性',
    points: ['实现是否覆盖 scope 声明的能力', '边界条件与错误路径', '是否逐条遵守用户定义的开发规则'],
  },
  {
    id: 'tests',
    name: '测试质量',
    points: ['是否覆盖验收标准', '断言是否真的会失败', '是否存在不可验证的测试'],
  },
  {
    id: 'style',
    name: '风格',
    points: ['与既有代码风格一致', '命名与分层', '注释是否解释「为什么」而非复述代码'],
  },
]

/** 内置测试方向。自定义方向只能追加。 */
export const BUILTIN_DIRECTIONS = [
  { id: 'smoke', name: '冒烟验证', points: ['主路径可运行', '无启动期错误'] },
  {
    id: 'functional',
    name: '功能正确性',
    points: ['逐条验证 acceptance_criteria', '返回结构与状态码符合声明'],
  },
  {
    id: 'boundary',
    name: '边界与异常',
    points: ['空/超长/非法输入', '并发与超时', '失败后状态可恢复'],
  },
  { id: 'regression', name: '回归影响', points: ['受影响的相邻模块', '公共接口契约未被破坏'] },
]

/**
 * 内置开发规则。PRD 4.5：开发规则是结构化条目，S2 里作为检查清单存在，
 * S3 的正确性 / 风格角度会逐条核对。自定义规则只能追加，不能删掉内置规则。
 */
export const BUILTIN_RULES = [
  { id: 'scope-only', name: '只改 scope 内的文件', points: ['不新增 scope 之外的文件', '不顺手重构无关代码'] },
  { id: 'no-new-dep', name: '不引入未声明的依赖', points: ['不新增 package.json 依赖', '不 import 未声明的包'] },
  { id: 'explicit-errors', name: '错误路径显式处理', points: ['不吞异常', '失败时返回可诊断的信息'] },
  { id: 'no-debug-leftovers', name: '不留调试残留', points: ['不留 console.log / debugger', '不留注释掉的死代码'] },
  { id: 'match-style', name: '与既有代码风格一致', points: ['命名习惯一致', '目录与分层一致'] },
]

/** 规则默认全开；工作区默认与流程覆盖都没有时用它。 */
export const DEFAULT_RULE_IDS = BUILTIN_RULES.map((rule) => rule.id)

/** 规则来源的中文说明：状态摘要与界面共用，避免两处各写一份。 */
export const RULE_SOURCE_LABEL = {
  flow: '本次流程临时调整',
  workspace: '工作区默认（' + DATA_DIR + '/config.json）',
  default: '内置默认',
}

/** 两档预设：同一引擎的两组参数，不是独立流程。 */
export const PRESETS = {
  fast: {
    id: 'fast',
    label: '小功能快速开发',
    summary: '两个评审角度、一个测试方向，追问只走核心决策点。',
    analysisRules: ['clarify-goal', 'grill-until-agreed', 'define-scope'],
    angles: ['correctness', 'tests'],
    directions: ['smoke'],
    grillDepth: 'shallow',
  },
  strict: {
    id: 'strict',
    label: '大需求严格执行',
    summary: '四个评审角度、三个测试方向，追问走完决策树各分支。',
    analysisRules: BUILTIN_ANALYSIS_RULES.map((rule) => rule.id),
    angles: ['security', 'correctness', 'tests', 'style'],
    directions: ['functional', 'boundary', 'regression'],
    grillDepth: 'deep',
  },
}

export const STAGE_KEYS = { S1: 'analysisRules', S2: 'rules', S3: 'angles', S4: 'directions' }
export const STAGE_CUSTOM_KEYS = { S1: 'customAnalysisRules', S2: 'customRules', S3: 'customAngles', S4: 'customDirections' }

/**
 * 门禁等待的默认上限（分钟）。
 *
 * 原来这里没有上限：等待器只活在进程内存里，宿主重启后工具调用就永久悬挂，
 * Agent 既不知道等的是哪个门禁，也无法自救（G40）。0 或负数仍表示「不超时」，
 * 但配置层与调用方都不许传 0——那等于把这个缺陷重新打开。
 */
export const GATE_WAIT_DEFAULT_MINUTES = 10
export const GATE_WAIT_MIN_MINUTES = 1
export const GATE_WAIT_MAX_MINUTES = 60

/**
 * 流程状态的形状表：阶段状态、门禁状态、结束方式、档位模式。
 *
 * 这几个概念原来各有 3-5 份手写白名单散在 canEnter、进度统计、门禁判定与
 * 冷恢复里——写侧新增一个取值（accepted_with_gaps）时只改了写它的那处，
 * 读它的三处不认识，于是「带缺口收尾」的流程在别人眼里永远没落地。
 * 现在全部收进这张表：写侧从这里取值，读侧从这里判断，冷恢复从这里归一。
 */
export const STAGE_STATUSES = ['pending', 'active', 'passed', 'skipped_by_user', 'accepted_with_risk', 'accepted_with_advisories', 'accepted_with_gaps']
export const GATE_STATES = ['pending', 'passed', 'skipped', 'risk_accepted', 'advisories_accepted', 'accepted_with_gaps']
export const CLOSURE_KINDS = ['passed', 'skipped', 'accepted_with_gaps', 'timed_out', 'cancelled']
export const GATE_MODES = ['auto', 'manual']

/**
 * 门禁决定与请求的形状表（FD-06）：写侧 decideDoc / decideGate 已经封闭枚举，
 * 读侧 gateValidation 对白名单外的决定返回 null——「值不认识」与「阶段不对」
 * 混成同一个返回值，前者被当成免检放行。现在这两个枚举也从这里出，
 * 读侧认不出就报错，与写侧同口径。
 */
export const GATE_DECISIONS = ['pass', 'skip', 'accept-risk', 'accept-advisories']
export const DOC_DECISIONS = ['approve', 'revise']
export const GATE_REQUEST_KINDS = ['doc', 'gate']
export const GATE_END_KINDS = ['decided', 'blocked', 'timeout', 'aborted', 'superseded', 'unknown']

/** 阶段已经落定（不再变化）的状态：前序阶段必须是这些值之一，后续阶段才进得去。 */
export const SETTLED_STATUSES = STAGE_STATUSES.filter((status) => status !== 'pending' && status !== 'active')
/** 门禁已经做出决定的状态：重复点击同一扇门时用它识别「这次不用再走一遍」。 */
export const GATE_DECIDED = GATE_STATES.filter((state) => state !== 'pending')

/**
 * 这条流程是否已经结束（正常收尾或被放弃）。
 *
 * 「活 / 结束」这个判断原来有三份写法：isLive 用真值判断、sqlite-store 与
 * 结项证据用严格 ===true——同一个字段在两处给出相反的答案。现在只有这一份：
 * 只认严格 true，其余一律不算结束（读侧先经过 repairFlow 归一，不会见到脏值）。
 * sqlite-store 与 evidence.js 因分层约束不能 import 本模块，各自保留同判据的
 * 本地实现——改动这里时必须同步那两处，test/snapshot.test.mjs 有源码断言盯着。
 */
export function isClosed(flow) {
  return Boolean(flow) && (flow.finished === true || flow.cancelled === true)
}

