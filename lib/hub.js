/**
 * dsh-flowgate · 全局工作台
 *
 * 左侧栏面板不属于任何会话：它列出「用户添加过哪些工作区、每个工作区里有哪些流程」。
 * 这里因此有两套不同的存储口径：
 *   - 流程清单只读盘上的快照（flows/ 目录），不触发任何状态机——看列表不该改变状态；
 *   - 成员名单落在用户级目录（~/<DATA_DIR>/hub.json），因为「添加过哪些工作区」这件事
 *     不属于任何一个工作区，写进某个仓库的 .dsh-flowgate/ 就等于把全局事实塞进局部。
 *
 * 规则与任务仍然留在各自工作区里，添加成员时按需读出来展示：既不复制，也不改写。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { DATA_DIR } from './scope.js'
import { DEFAULT_RULE_IDS, STAGES, STAGE_LABEL } from './stages.js'
import { builtinStageItems, normalizeRuleEntry, stageConfig, stageDefaultIds, workspaceStage } from './workspace.js'
import { SNAPSHOT_LIMIT, dataRoot, ensureDir, fileSignature, formatBytes, isDirectory, onPersisted, writeJsonAtomic } from './store.js'
import { progressOf, skippedCount } from './progress.js'
import { rollbacksView } from './rollback.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '6d2a7eef3c44d1492a34397e91f22b26471f3033fa6f148deb90f1f52a3e54bb'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/** 工作台最多登记的工作目录数：每次打开面板都要逐个目录读快照。 */
export const HUB_MEMBER_LIMIT = 50

// 缓存列表摘要与进行中需求文本，不保留 events、scope、报告等完整快照；工作区按 LRU 限定数量。
const HUB_CACHE_LIMIT = 64
const hubFlowCache = new Map()

export function hubFlows(service, cwd) {
  const key = resolve(cwd)
  let cached = hubFlowCache.get(key)
  if (!cached) cached = new Map()
  hubFlowCache.delete(key)
  hubFlowCache.set(key, cached)
  if (hubFlowCache.size > HUB_CACHE_LIMIT) hubFlowCache.delete(hubFlowCache.keys().next().value)
  const dir = join(dataRoot(cwd), 'flows')
  let names = []
  try {
    names = readdirSync(dir).filter((name) => name.endsWith('.json'))
  } catch (error) {
    if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error
  }
  const present = new Set(names)
  for (const name of cached.keys()) if (!present.has(name)) cached.delete(name)
  for (const name of names) {
    let signature, raw
    try {
      const file = join(dir, name)
      signature = fileSignature(file)
      if (cached.has(name) && cached.get(name).signature === signature) continue
      // 跨会话列表也守同一条上限：超限快照照样登记成「未载入」，
      // 否则卡片会安静地少一条，用户只看到「历史记录不见了」。
      const size = statSync(file).size
      if (size > SNAPSHOT_LIMIT) {
        service.recordLoadProblems(cwd, [{
          file: name, bytes: size, limit: SNAPSHOT_LIMIT, reason: 'oversize',
          message: name + ' 有 ' + formatBytes(size) + '，超过快照上限 ' + formatBytes(SNAPSHOT_LIMIT) + '，本次未载入',
        }])
        cached.set(name, { signature, summary: null, requirement: null })
        continue
      }
      raw = readFileSync(file, 'utf8')
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error
      cached.delete(name)
      continue
    }
    let summary = null, requirement = null
    try {
      const flow = JSON.parse(raw)
      if (flow && typeof flow.id === 'string' && typeof flow.sessionId === 'string') {
        summary = hubFlowSummary(null, flow)
        requirement = activeRequirement(flow)
      }
    } catch (error) {
      // 坏 JSON 记住签名（避免每帧重解析），同时登记成「未载入」：
      // 静默跳过的坏文件在界面上看起来就是「这条流程从来没存在过」。
      service.recordLoadProblems(cwd, [{
        file: name, bytes: null, limit: SNAPSHOT_LIMIT, reason: 'bad-json',
        message: name + ' 不是合法 JSON，本次未载入（'
          + (error?.message ? String(error.message).slice(0, 120) : '解析失败') + '）',
      }])
    }
    cached.set(name, { signature, summary, requirement })
  }
  const byId = new Map()
  for (const { summary } of cached.values()) if (summary) byId.set(summary.id, summary)
  // 活跃流程的门禁与落盘失败后的状态以本服务内存为准。
  for (const flow of service.flows.values()) {
    if (resolve(flow.cwd) === key) byId.set(flow.id, hubFlowSummary(service, flow))
  }
  return [...byId.values()].map((summary) => ({
    ...summary,
    waiting: service.get(summary.sessionId)?.id === summary.id && service.gates.has(summary.sessionId),
    waitingKind: service.get(summary.sessionId)?.id === summary.id ? service.gates.kindOf(summary.sessionId) : null,
  })).sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) || a.id.localeCompare(b.id))
}

/** 只有进行中卡片需要全文；历史列表继续保留短摘要。 */
function activeRequirement(flow) {
  if (flow.finished || flow.cancelled) return null
  return { brief: String(flow.brief ?? '') }
}

export function hubCurrentFlow(service, cwd, current) {
  if (!current) return null
  const live = service.get(current.sessionId)
  const requirement = live?.id === current.id
    ? activeRequirement(live)
    : [...(hubFlowCache.get(resolve(cwd))?.values() ?? [])].find((entry) => entry.summary?.id === current.id)?.requirement
  return { ...current, ...requirement }
}

/**
 * 写盘成功后刷新这份读盘缓存。
 *
 * 原来这段直接写在 persist() 里，于是「谁在维护缓存」散在落盘与列表两处。
 * 收口成一个函数之后，落盘只管落盘，缓存怎么变只在这个文件里说得清。
 * 缓存永远不能反过来影响状态机：这里出任何问题都吞掉。
 */
export function rememberPersistedFlow(flow, file) {
  const cached = hubFlowCache.get(resolve(flow.cwd))
  if (!cached) return
  try {
    // 缓存条目记的是「这份磁盘文件的摘要」：签名拿不到说明文件已经不在了，
    // 登记进去只会留下一条永远对不上的条目，交给下次读盘更准（G51）。
    const signature = fileSignature(file)
    if (signature === null) return
    cached.set(flow.id + '.json', { signature, summary: hubFlowSummary(null, flow), requirement: activeRequirement(flow) })
  } catch {
    // Hub 的读盘缓存不能影响状态机；内存流程仍会覆盖列表里的磁盘摘要。
  }
}

// 注册给落盘层：每次 persist 成功后由 store 的 notePersisted 回调到这里。
// 注册而不是被 import，方向才是「面板层认识落盘层」而不是反过来。
onPersisted(rememberPersistedFlow)

/**
 * 全局面板的工作区视图：把若干工作目录下的流程摊成一份跨会话清单。
 * 面板不属于任何会话，拿不到 sessionId，所以这里只读盘上的快照，
 * 不触发流程状态机——看列表这件事本身不会改变任何状态。
 */
export function hubFlowSummary(service, flow) {
  return {
    id: flow.id,
    sessionId: flow.sessionId,
    title: flow.title || '未命名需求',
    brief: String(flow.brief ?? '').slice(0, 200),
    preset: flow.preset,
    stage: flow.stage,
    stageLabel: STAGE_LABEL[flow.stage] ?? '',
    finished: Boolean(flow.finished),
    cancelled: Boolean(flow.cancelled),
    // 清单里也要能分辨「全部通过」和「带缺口结束」：
    // 只给 finished 一个布尔值，两种收尾在列表里长得一模一样。
    closure: flow.closure ?? null,
    // 门禁在内存里：这份清单正好能看出哪条流程正卡着等用户点击。
    waiting: service?.gates.has(flow.sessionId) ?? false,
    waitingKind: service?.gates.kindOf(flow.sessionId) ?? null,
    skippedCount: skippedCount(flow),
    // 全局清单里一眼看出哪条流程在反复打转：退回次数比当前阶段更能说明状态。
    rollbacks: rollbacksView(flow.rollbacks),
    percent: progressPercent(flow),
    createdAt: flow.createdAt ?? null,
    updatedAt: flow.updatedAt ?? null,
  }
}

/** 进度百分比；坏快照不该让整个清单打不开。 */
function progressPercent(flow) {
  try {
    return progressOf(flow).percent
  } catch {
    return 0
  }
}

export function hubSnapshot(service, paths) {
  const seen = new Set()
  const workspaces = []
  for (const raw of Array.isArray(paths) ? paths : []) {
    // 只认绝对路径：cwd 会拼进 .dsh-flowgate，相对路径会被解释到别处。
    if (typeof raw !== 'string' || !raw || !isAbsolute(raw) || seen.has(raw)) continue
    seen.add(raw)
    workspaces.push(hubMemberSummary(service, { path: raw }, true))
  }
  // 有活跃流程的工作区排前面，其次按最近改动：面板打开第一眼就是「在做的那些」。
  workspaces.sort((a, b) => (b.activeCount - a.activeCount) || String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
  return { workspaces }
}

/**
 * 左侧栏面板是全局的，不属于任何会话，所以「用户添加过哪些工作区」这份名单
 * 没法放在某个工作区里——它只能落在用户级目录。
 * 名单只记路径与添加时间；规则和任务仍然留在各自工作区的 .dsh-flowgate/ 下，
 * 添加时按需读出来展示：既不复制，也不改写。
 */
const HUB_REGISTRY_VERSION = 1

/** 测试要能隔离：否则会写进真实的 home 目录。 */
export function hubRootDir() {
  return process.env.DSH_FLOWGATE_HOME || join(homedir(), DATA_DIR)
}

export function hubRegistryFile() {
  return join(hubRootDir(), 'hub.json')
}

export function hubRegistryLabel() {
  return '~/' + DATA_DIR + '/hub.json'
}

function normalizeHubMember(item) {
  if (!item || typeof item !== 'object') return null
  const path = typeof item.path === 'string' ? item.path.trim() : ''
  if (!path || !isAbsolute(path)) return null
  return { path, addedAt: typeof item.addedAt === 'string' ? item.addedAt : null }
}

export function loadHubRegistry() {
  const file = hubRegistryFile()
  if (!existsSync(file)) return { version: HUB_REGISTRY_VERSION, workspaces: [] }
  let raw
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    // 名单坏了当空处理：最多让用户重新添加一次，不该整块面板打不开。
    return { version: HUB_REGISTRY_VERSION, workspaces: [] }
  }
  const list = Array.isArray(raw?.workspaces) ? raw.workspaces : []
  const seen = new Set()
  const workspaces = []
  for (const item of list) {
    const member = normalizeHubMember(item)
    if (!member || seen.has(member.path)) continue
    seen.add(member.path)
    workspaces.push(member)
  }
  return { version: HUB_REGISTRY_VERSION, workspaces }
}

export function saveHubRegistry(registry) {
  const file = hubRegistryFile()
  ensureDir(dirname(file))
  writeJsonAtomic(file, {
    version: HUB_REGISTRY_VERSION,
    updatedAt: new Date().toISOString(),
    workspaces: registry.workspaces,
  })
  return registry
}

export function workspaceNameOf(path) {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
}

/**
 * 一个成员的读盘摘要：任务来自 flows/，规则来自 config.json。
 * 这就是「添加时顺手导入」的内容——读出来而已，没有搬移。
 */
export function hubRules(service, path) {
  const config = service.workspaceOf(path)
  const stages = Object.fromEntries(STAGES.map((stage) => {
    const saved = workspaceStage(config, stage)
    const effective = stageConfig({ preset: 'fast' }, stage, config)
    return [stage, {
      label: STAGE_LABEL[stage], configured: Boolean(saved), selection: saved?.ids ?? null,
      ids: effective.ids,
      defaults: { fast: stageDefaultIds(stage, 'fast'), strict: stageDefaultIds(stage, 'strict') },
      builtin: builtinStageItems(stage), custom: saved?.custom ?? [], edits: saved?.edits ?? [], catalog: effective.catalog,
    }]
  }))
  const rules = stages.S2
  return { configured: rules.configured, ids: rules.ids, custom: rules.custom, customCount: rules.custom.length, catalog: rules.catalog, stages }
}

/** 写接口严格校验；自定义条目与内置编辑分开，原始内置定义保持不变。 */
export function validateHubStage(value, stage) {
  if (value === null) return null
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      (value.ids !== null && !Array.isArray(value.ids)) || !Array.isArray(value.custom) || !Array.isArray(value.edits)) {
    throw new Error(stage + ' 必须是 { ids: null|string[], custom: Entry[], edits: Entry[] } 或 null')
  }
  const builtin = new Set(builtinStageItems(stage).map((entry) => entry.id))
  const known = new Set(builtin)
  const entryOf = (item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.id !== 'string' || !item.id.trim() ||
        typeof item.name !== 'string' || !item.name.trim() || !Array.isArray(item.points) ||
        item.points.some((point) => typeof point !== 'string')) {
      throw new Error(stage + ' 条目需要非空 id、名称及字符串数组 points')
    }
    return normalizeRuleEntry(item, stage)
  }
  const custom = value.custom.map((item) => {
    const entry = entryOf(item)
    if (known.has(entry.id)) throw new Error('自定义条目 id 重复或与内置条目冲突：' + entry.id)
    known.add(entry.id)
    return entry
  })
  const edited = new Set()
  const edits = value.edits.map((item) => {
    const entry = entryOf(item)
    if (!builtin.has(entry.id)) throw new Error('只能编辑同阶段的内置条目：' + entry.id)
    if (edited.has(entry.id)) throw new Error('内置编辑 id 重复：' + entry.id)
    edited.add(entry.id)
    return entry
  })
  const selected = new Set()
  const ids = value.ids === null ? null : value.ids.map((raw) => {
    if (typeof raw !== 'string' || !raw.trim()) throw new Error(stage + '.ids 只能包含非空字符串')
    const id = raw.trim()
    if (selected.has(id)) throw new Error('启用条目 id 重复：' + id)
    if (!known.has(id)) throw new Error('未知条目 id：' + id)
    selected.add(id)
    return id
  })
  return { ids, custom, edits }
}

export function validateHubStages(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== STAGES.length || STAGES.some((stage) => !Object.prototype.hasOwnProperty.call(value, stage))) {
    throw new Error('stages 必须包含 S1、S2、S3、S4 四个阶段，整体保存')
  }
  return Object.fromEntries(STAGES.map((stage) => [stage, validateHubStage(value[stage], stage)]))
}

export function validateHubRules(value) {
  if (value === null) return null
  if (!value || !Array.isArray(value.ids)) throw new Error('rules.ids 必须是字符串数组')
  return validateHubStage({ ...value, edits: value.edits ?? [] }, 'S2')
}

// 目录判定属于文件系统层，实现已收口到 lib/store.js；这里转出去，调用方仍从 hub 取。
export { isDirectory }

export function requireHubPath(value) {
  const path = typeof value === 'string' ? value.trim() : ''
  if (!path || !isAbsolute(path)) throw new Error('需要一个绝对目录路径')
  const normalized = resolve(path)
  if (!loadHubRegistry().workspaces.some((member) => resolve(member.path) === normalized)) throw new Error('这个目录尚未添加到工作台')
  if (!isDirectory(normalized)) throw new Error('工作区必须是现存目录')
  return normalized
}

export function hubMemberSummary(service, member, includeFlows = false) {
  const path = member.path
  const present = isDirectory(path)
  const flows = present ? hubFlows(service, path) : []
  const rules = present ? hubRules(service, path) : { configured: false, ids: DEFAULT_RULE_IDS, customCount: 0 }
  return {
    path,
    name: workspaceNameOf(path),
    addedAt: member.addedAt ?? null,
    missing: !present,
    ...(includeFlows ? { flows } : {}),
    flowCount: flows.length,
    activeCount: flows.filter((flow) => !flow.finished && !flow.cancelled).length,
    waitingCount: flows.filter((flow) => flow.waiting).length,
    updatedAt: flows[0]?.updatedAt ?? null,
    rules: { configured: rules.configured, ids: rules.ids, customCount: rules.customCount },
  }
}
