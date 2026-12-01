/**
 * 工作区配置：<cwd>/.dsh-flowgate/config.json 的读写与规范化。
 *
 * 这份文件是「默认值」而不是「流程状态」——可以提交进版本库，让同一个仓库的所有流程
 * 都从同一套开发规则起步；单条流程的临时调整仍然只写它自己的快照。
 *
 * 规范化一律走宽容读取：坏条目丢掉、越界回默认，绝不把配置字段当成流程授权。
 * 这条口径以前散在 lib/index.js 的「工作区配置」分区里，与状态机、工具实现混在一处。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DATA_DIR } from './scope.js'
import {
  BUILTIN_ANALYSIS_RULES,
  BUILTIN_ANGLES,
  BUILTIN_DIRECTIONS,
  BUILTIN_RULES,
  DEFAULT_RULE_IDS,
  GATE_WAIT_DEFAULT_MINUTES,
  GATE_WAIT_MAX_MINUTES,
  GATE_WAIT_MIN_MINUTES,
  PRESETS,
  STAGES,
  STAGE_CUSTOM_KEYS,
  STAGE_KEYS,
} from './stages.js'
import { dataRoot, ensureDir, writeJsonAtomic } from './store.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '6b5eca6301a2d2418d771c34ca551e5141284d9f5e795d2f91b9a9c0bf7a02ac'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

export const WORKSPACE_CONFIG_VERSION = 2

export function workspaceConfigFile(cwd) {
  return join(dataRoot(cwd), 'config.json')
}

/** 给界面展示的路径：不把机器上的绝对路径泄到工作台里。 */
export function workspaceConfigLabel() {
  return DATA_DIR + '/config.json'
}

export function normalizeRuleEntry(item, stage = 'S2') {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null
  const id = typeof item.id === 'string' ? item.id.trim() : ''
  const name = typeof item.name === 'string' ? item.name.trim() : ''
  if (!id || !name) return null
  const points = Array.isArray(item.points)
    ? item.points.map((point) => String(point).trim()).filter(Boolean)
    : String(item.points ?? '').split('\n').map((point) => point.trim()).filter(Boolean)
  return { id, name, points }
}

export function builtinStageItems(stage) {
  return { S1: BUILTIN_ANALYSIS_RULES, S2: BUILTIN_RULES, S3: BUILTIN_ANGLES, S4: BUILTIN_DIRECTIONS }[stage] ?? []
}

export function stageDefaultIds(stage, preset = 'fast') {
  if (stage === 'S2') return DEFAULT_RULE_IDS.slice()
  return (PRESETS[preset] ?? PRESETS.fast)[STAGE_KEYS[stage]]?.slice() ?? []
}

/** 手写配置宽容读取：无效条目忽略，绝不把配置字段作为流程授权。 */
export function normalizeWorkspaceStage(value, stage) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const builtinIds = new Set(builtinStageItems(stage).map((entry) => entry.id))
  const custom = [], edits = [], customIds = new Set(), editIds = new Set()
  for (const raw of Array.isArray(value.custom) ? value.custom : []) {
    const entry = normalizeRuleEntry(raw, stage)
    if (!entry || builtinIds.has(entry.id) || customIds.has(entry.id)) continue
    customIds.add(entry.id)
    custom.push(entry)
  }
  for (const raw of Array.isArray(value.edits) ? value.edits : []) {
    const entry = normalizeRuleEntry(raw, stage)
    if (!entry || !builtinIds.has(entry.id) || editIds.has(entry.id)) continue
    editIds.add(entry.id)
    edits.push(entry)
  }
  const known = new Set([...builtinIds, ...customIds])
  const ids = Array.isArray(value.ids)
    ? [...new Set(value.ids.filter((id) => typeof id === 'string').map((id) => id.trim()))].filter((id) => known.has(id))
    : null
  return { ids, custom, edits }
}

export function workspaceStage(workspace, stage) {
  if (workspace?.stages && Object.prototype.hasOwnProperty.call(workspace.stages, stage)) return workspace.stages[stage]
  return stage === 'S2' ? workspace?.rules ?? null : null
}

/** 固定工作区规则层。空配置也有独立修订，仍可按当前流程档位解析默认项。 */
export function captureRuleConfig(workspace, capturedAt = new Date().toISOString()) {
  const stages = Object.fromEntries(STAGES.map((stage) => [stage, normalizeWorkspaceStage(workspaceStage(workspace, stage), stage)]))
  const revision = createHash('sha256').update(JSON.stringify(stages)).digest('hex')
  return { revision, capturedAt, stages }
}

export function repairRuleConfig(raw) {
  if (raw === undefined) return null
  // 历史字段缺省才使用兼容路径。已钉住的坏记录按内置默认处理，避免重新跟随外部文件。
  const capturedAt = typeof raw?.capturedAt === 'string' ? raw.capturedAt : null
  return captureRuleConfig(raw, capturedAt)
}

export function loadWorkspaceConfig(cwd) {
  const file = workspaceConfigFile(cwd)
  if (!existsSync(file)) return null
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const stages = Object.fromEntries(STAGES.map((stage) => {
      const value = raw.stages && Object.prototype.hasOwnProperty.call(raw.stages, stage)
        ? raw.stages[stage] : stage === 'S2' ? raw.rules : null
      return [stage, normalizeWorkspaceStage(value, stage)]
    }))
    return {
      version: WORKSPACE_CONFIG_VERSION,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
      stages,
      rules: stages.S2,
      // 门禁等待上限：越界或缺失一律回默认，绝不接受 0——0 等于「永不超时」，
      // 那正是这条流程要修的永久悬挂。
      gateWaitMinutes: normalizeGateWaitMinutes(raw.gateWaitMinutes),
    }
  } catch {
    // 坏文件当没配置；已知旧版 rules 仅迁移到 S2，绝不扩大授权。
    return null
  }
}

/** 配置里的等待上限只接受 [1, 60] 的整数分钟；其余一律回默认 10 分钟。 */
export function normalizeGateWaitMinutes(value) {
  // 只认有限数值（或纯数字字符串）：Number(true) === 1，配置文件手写成布尔值不只是
  // 类型脏，还会把「没写」悄悄解释成「等 1 分钟」。空串同理，它是「缺省」不是 0。
  const typed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
  const minutes = Number(typed)
  if (!Number.isFinite(minutes)) return GATE_WAIT_DEFAULT_MINUTES
  const rounded = Math.round(minutes)
  if (rounded < GATE_WAIT_MIN_MINUTES || rounded > GATE_WAIT_MAX_MINUTES) return GATE_WAIT_DEFAULT_MINUTES
  return rounded
}

/** 等待上限的毫秒值：工作区配置优先，没有配置就用默认 10 分钟。 */
export function gateWaitTimeoutMs(workspace) {
  return normalizeGateWaitMinutes(workspace?.gateWaitMinutes) * 60000
}

export function saveWorkspaceConfig(cwd, config) {
  const file = workspaceConfigFile(cwd)
  ensureDir(dirname(file))
  writeJsonAtomic(file, config)
  return config
}

/**
 * 四阶段使用同一套目录、选择优先级与来源，界面与真实执行保持一致。
 *
 * 三处来源的优先级是固定的：流程快照里的临时调整 > 工作区配置 > 预设默认。
 * 顺序反过来会让「我在这一条流程里改了规则」在下次读盘后悄悄失效。
 */
export function stageConfig(flow, stage, workspace) {
  const saved = workspaceStage(flow?.ruleConfig ?? workspace, stage)
  const edits = new Map((saved?.edits ?? []).map((entry) => [entry.id, entry]))
  const catalog = [], known = new Set()
  const builtins = builtinStageItems(stage).map((entry) => edits.get(entry.id) ?? entry)
  for (const entry of builtins.concat(saved?.custom ?? [], flow?.[STAGE_CUSTOM_KEYS[stage]] ?? [])) {
    if (!entry || typeof entry.id !== 'string' || known.has(entry.id)) continue
    known.add(entry.id)
    catalog.push(entry)
  }
  const override = flow?.overrides?.[STAGE_KEYS[stage]]
  const selection = override ?? saved?.ids ?? stageDefaultIds(stage, flow?.preset)
  const ids = [...new Set(selection)].filter((id) => known.has(id))
  return {
    ids, catalog, items: ids.map((id) => catalog.find((entry) => entry.id === id)),
    source: Array.isArray(override) ? 'flow' : saved ? 'workspace' : 'default',
  }
}

