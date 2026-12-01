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
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { DATA_DIR } from './scope.js'
import { DEFAULT_RULE_IDS, STAGES, STAGE_LABEL } from './stages.js'
import { builtinStageItems, normalizeRuleEntry, stageConfig, stageDefaultIds, workspaceStage } from './workspace.js'
import { dataRoot, ensureDir, fileSignature, isDirectory, writeJsonAtomic } from './store.js'
import { readSnapshots } from './snapshot.js'
import { repairFlow } from './flow.js'
import { progressOf, skippedCount } from './progress.js'
import { rollbacksView } from './rollback.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '0ca82fa9a6dec4660b7b0147a680d2277b93a4dfb331c68bc99d532759903f0b'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/** 工作台最多登记的工作目录数：每次打开面板都要逐个目录读快照。 */
export const HUB_MEMBER_LIMIT = 50

const hubCache = new Map()

function hubSnapshotSignature(cwd) {
  const root = dataRoot(cwd)
  const dir = join(root, 'flows')
  const paths = [join(root, 'flowgate.sqlite'), join(root, 'flowgate.sqlite-wal')]
  try {
    for (const name of readdirSync(dir).filter((name) => name.endsWith('.json')).sort()) paths.push(join(dir, name))
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
  }
  return JSON.stringify(paths.map((path) => [path, fileSignature(path)]))
}

function hubSnapshots(service, cwd) {
  const key = resolve(cwd)
  const signature = hubSnapshotSignature(cwd)
  let cached = hubCache.get(key)
  if (cached?.signature !== signature || cached.service !== service) {
    const snapshots = typeof service.scanSnapshots === 'function'
      ? service.scanSnapshots(cwd, { throwOnError: true })
      : readSnapshots(cwd)
    const flows = snapshots.map(repairFlow).filter(Boolean)
    // G51：共享摘要只从已落盘的快照派生，当前宿主的内存覆盖留在 hubFlows。
    cached = {
      service, signature,
      entries: new Map(flows.map((flow) => [flow.id, { summary: hubFlowSummary(null, flow), requirement: activeRequirement(flow) }])),
    }
  }
  hubCache.delete(key)
  hubCache.set(key, cached)
  if (hubCache.size > 64) hubCache.delete(hubCache.keys().next().value)
  return cached.entries
}

export function hubWorkspaceMatcher(cwd) {
  const key = resolve(cwd)
  let identity
  const matched = new Map([[key, true]])
  return (path) => {
    if (typeof path !== 'string' || !isAbsolute(path)) return false
    const candidate = resolve(path)
    if (!matched.has(candidate)) {
      identity ??= directoryIdentity(key)?.identity ?? ''
      matched.set(candidate, Boolean(identity && directoryIdentity(candidate)?.identity === identity))
    }
    return matched.get(candidate)
  }
}

export function hubFlows(service, cwd) {
  const belongs = hubWorkspaceMatcher(cwd)
  const summaries = new Map([...hubSnapshots(service, cwd)].map(([id, entry]) => [id, entry.summary]))
  for (const flow of service.flows.values()) {
    if (belongs(flow.cwd)) {
      summaries.set(flow.id, hubFlowSummary(service, flow))
    }
  }
  return [...summaries.values()].map((summary) => ({
    ...summary,
    waiting: service.get(summary.sessionId)?.id === summary.id && service.gates.has(summary.sessionId),
    waitingKind: service.get(summary.sessionId)?.id === summary.id ? service.gates.kindOf(summary.sessionId) : null,
  })).sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) || a.id.localeCompare(b.id))
}

export function hubFlowForWorkspace(service, cwd, flowId) {
  const belongs = hubWorkspaceMatcher(cwd)
  for (const flow of service.flows.values()) {
    if (flow.id === flowId && belongs(flow.cwd)) return { flow: { ...flow, cwd }, live: true }
  }
  const snapshots = typeof service.scanSnapshots === 'function'
    ? service.scanSnapshots(cwd, { throwOnError: true })
    : readSnapshots(cwd)
  const flow = repairFlow(snapshots.find((snapshot) => snapshot?.id === flowId))
  return flow ? { flow: { ...flow, cwd }, live: false } : null
}

function activeRequirement(flow) {
  if (!flow || flow.finished || flow.cancelled) return null
  return { brief: String(flow.brief ?? '') }
}

export function hubCurrentFlow(service, cwd, current) {
  if (!current) return null
  const live = service.get(current.sessionId)
  const requirement = live?.id === current.id ? activeRequirement(live) : hubSnapshots(service, cwd).get(current.id)?.requirement
  return { ...current, ...requirement }
}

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

const HUB_REGISTRY_VERSION = 2
const hash = (value) => createHash('sha256').update(value).digest('hex')
const EMPTY_REGISTRY_REVISION = hash('hub-registry:absent')
const workspaceIdPattern = /^w_(?:[a-f0-9]{64}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/

export class HubError extends Error {
  constructor(status, code, message, options) {
    super(message, options)
    this.status = status
    this.code = code
  }
}

function unavailable(message, cause) {
  return new HubError(500, 'hub-registry-unavailable', message, { cause })
}

function registryConflict() {
  return new HubError(409, 'hub-registry-conflict', '工作台名单已更新，请重新载入后再试。')
}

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

function normalizeHubMember(item, version) {
  const path = item?.path
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) throw new Error('无效的工作区路径')
  const addedAt = typeof item.addedAt === 'string' ? item.addedAt : null
  // 旧注册表只存路径。按原路径派生稳定 ID，读取注册表时无需访问工作区。
  if (version === 1) return { id: 'w_' + hash(resolve(path)), path: resolve(path), addedAt, identity: null }
  if (typeof item.id !== 'string' || !workspaceIdPattern.test(item.id) ||
      (item.identity !== null && (typeof item.identity !== 'string' || !item.identity))) {
    throw new Error('无效的工作区身份')
  }
  return { id: item.id, path, addedAt, identity: item.identity }
}

export function loadHubRegistry(file = hubRegistryFile()) {
  let bytes
  try {
    bytes = readFileSync(file)
  } catch (error) {
    if (error.code === 'ENOENT') {
      // 失效链接仍是一份需要修复的注册表文件。
      try { lstatSync(file) }
      catch (lookupError) {
        if (lookupError.code === 'ENOENT') return { revision: EMPTY_REGISTRY_REVISION, workspaces: [] }
        throw unavailable('无法读取工作台注册表。', lookupError)
      }
    }
    throw unavailable('无法读取工作台注册表。', error)
  }
  try {
    const raw = JSON.parse(bytes.toString('utf8'))
    if ((raw?.version !== 1 && raw?.version !== HUB_REGISTRY_VERSION) || !Array.isArray(raw.workspaces)) {
      throw new Error('不支持的注册表格式')
    }
    const byId = new Map()
    for (const item of raw.workspaces) {
      const member = normalizeHubMember(item, raw.version)
      if (byId.has(member.id)) {
        if (raw.version === 1) continue
        throw new Error('重复的工作区 ID')
      }
      byId.set(member.id, member)
    }
    return { revision: hash(bytes), workspaces: [...byId.values()] }
  } catch (error) {
    throw unavailable('工作台注册表格式无效。', error)
  }
}

function directoryIdentity(path) {
  try {
    const canonicalPath = realpathSync.native(path)
    const stat = statSync(canonicalPath, { bigint: true })
    if (!stat.isDirectory()) return null
    // 文件系统支持时使用真实目录的设备号和 inode。缺少 inode 时保留系统解析后的路径。
    const identity = stat.ino === 0n ? 'path:' + canonicalPath : 'stat:' + stat.dev + ':' + stat.ino + ':' + stat.birthtimeNs
    return { path: canonicalPath, identity }
  } catch {
    return null
  }
}

function memberDirectory(member) {
  const directory = directoryIdentity(member.path)
  return directory && (member.identity === null || member.identity === directory.identity) ? directory : null
}

function distinctMembers(workspaces) {
  const seen = new Set()
  return workspaces.flatMap((member) => {
    const directory = memberDirectory(member)
    if (!directory) return [member]
    if (seen.has(directory.identity)) return []
    seen.add(directory.identity)
    return [{ ...member, ...directory }]
  })
}

export function hubRegistrySummaries(service, registry) {
  return distinctMembers(registry.workspaces).map((member) => hubMemberSummary(service, member))
}

function updateHubRegistry(expectedRevision, update) {
  if (typeof expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(expectedRevision)) {
    throw new HubError(400, 'hub-revision-required', '需要有效的工作台名单修订号。')
  }
  const file = hubRegistryFile()
  let lock
  try {
    ensureDir(dirname(file))
    // 宿主之间用 SQLite 写锁串行化 JSON 的读、比较和原子替换。进程退出时系统释放锁。
    lock = new DatabaseSync(file + '.lock.sqlite')
    lock.exec('PRAGMA busy_timeout=250; BEGIN IMMEDIATE')
    const registry = loadHubRegistry(file)
    if (registry.revision !== expectedRevision) throw registryConflict()
    const { workspaces, ...result } = update(registry.workspaces)
    if (!workspaces) return { ...result, revision: registry.revision }
    const next = { version: HUB_REGISTRY_VERSION, generation: randomUUID(), updatedAt: new Date().toISOString(), workspaces }
    writeJsonAtomic(file, next)
    return { ...result, revision: hash(JSON.stringify(next, null, 2)) }
  } catch (error) {
    if (error instanceof HubError) throw error
    if (error.code === 'ERR_SQLITE_ERROR' && (error.errcode & 0xff) === 5) throw registryConflict()
    throw unavailable('无法更新工作台注册表。', error)
  } finally {
    // 数据仍保存在 hub.json，关闭连接会结束只用于锁的 SQLite 事务。
    lock?.close()
  }
}

export function registerHubMember(value, revision) {
  const path = typeof value === 'string' ? value.trim() : ''
  if (!path || !isAbsolute(path) || path.includes('\0')) {
    throw new HubError(400, 'hub-invalid-path', '需要一个绝对目录路径。')
  }
  return updateHubRegistry(revision, (workspaces) => {
    const directory = directoryIdentity(path)
    if (!directory) throw new HubError(400, 'hub-invalid-path', '工作区必须是现存且可访问的目录。')
    const normalized = distinctMembers(workspaces)
    const known = normalized.find((member) => member.identity === directory.identity && memberDirectory(member))
    if (known) return { member: known, created: false }
    if (normalized.length >= HUB_MEMBER_LIMIT) {
      throw new HubError(400, 'hub-member-limit', '工作台最多登记 ' + HUB_MEMBER_LIMIT + ' 个目录，请先移除不用的。')
    }
    const member = { ...directory, id: 'w_' + randomUUID(), addedAt: new Date().toISOString() }
    return { member, created: true, workspaces: [...normalized, member] }
  })
}

function requireWorkspaceId(workspaceId) {
  if (typeof workspaceId !== 'string' || !workspaceIdPattern.test(workspaceId)) {
    throw new HubError(400, 'hub-workspace-id-required', '需要有效的工作区 ID。')
  }
}

export function removeHubMember(workspaceId, revision) {
  requireWorkspaceId(workspaceId)
  return updateHubRegistry(revision, (workspaces) => {
    const member = workspaces.find(({ id }) => id === workspaceId)
    if (!member) return { removed: false, workspaceId }
    const directory = workspaces.some((entry) => entry.id !== workspaceId && entry.identity === null) ? memberDirectory(member) : null
    const remaining = workspaces.filter((entry) => entry.id !== workspaceId &&
      !(entry.identity === null && directory && memberDirectory(entry)?.identity === directory.identity))
    return { removed: true, workspaceId, workspaces: remaining }
  })
}

export function workspaceNameOf(path) {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
}

/**
 * 一个成员的读盘摘要：任务来自 flows/，规则来自 config.json。
 * 这就是「添加时顺手导入」的内容——读出来而已，没有搬移。
 */
export function hubRules(service, path, flow) {
  const config = flow?.ruleConfig ?? service.workspaceOf(path)
  const stages = Object.fromEntries(STAGES.map((stage) => {
    const saved = workspaceStage(config, stage)
    const effective = stageConfig(flow ?? { preset: 'fast' }, stage, config)
    return [stage, {
      label: STAGE_LABEL[stage], configured: Boolean(saved), selection: saved?.ids ?? null,
      ids: effective.ids, source: effective.source,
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

export function requireHubWorkspacePath(workspaceId) {
  requireWorkspaceId(workspaceId)
  const member = loadHubRegistry().workspaces.find(({ id }) => id === workspaceId)
  if (!member) throw new HubError(404, 'hub-workspace-not-found', '这个工作区尚未添加到工作台。')
  const directory = memberDirectory(member)
  if (!directory) throw new HubError(410, 'hub-workspace-missing', '这个工作区目录已失联。')
  return directory.path
}

export function hubMemberSummary(service, member) {
  const directory = memberDirectory(member)
  const path = directory?.path ?? member.path
  const flows = directory ? hubFlows(service, path) : []
  const rules = directory ? hubRules(service, path) : { configured: false, ids: DEFAULT_RULE_IDS, customCount: 0 }
  return {
    id: member.id,
    path,
    name: workspaceNameOf(path),
    addedAt: member.addedAt ?? null,
    missing: !directory,
    flowCount: flows.length,
    activeCount: flows.filter((flow) => !flow.finished && !flow.cancelled).length,
    waitingCount: flows.filter((flow) => flow.waiting).length,
    updatedAt: flows[0]?.updatedAt ?? null,
    rules: { configured: rules.configured, ids: rules.ids, customCount: rules.customCount },
  }
}
