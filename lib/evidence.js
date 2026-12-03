import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { registerModuleRevision } from './revisions.js'
import { dataRoot } from './store.js'

export const FLOWGATE_MODULE_REVISION = '515533ac39178f2257afec15e616fd142b3eb050e66de3f44f5ab00761e97218'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

const FORMAT_VERSION = 1
const ACCEPTANCE_BUDGET = 96 * 1024
const DIFF_BUDGET = 48 * 1024
const FILE_LIMIT = 8 * 1024 * 1024
const bytesOf = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8')
const asList = (value) => Array.isArray(value) ? value : []
const integer = (value) => Number.isSafeInteger(value) ? value : null

function fitItems(items, budget) {
  const kept = []
  let bytes = 0
  for (const item of items) {
    const size = bytesOf(item) + 1
    if (bytes + size > budget) break
    bytes += size
    kept.push(item)
  }
  return { items: kept, omitted: items.length - kept.length }
}

const excerpt = (text) => typeof text === 'string' ? text.slice(0, 240) : ''

/** 所有 AC 都保留基本结果，长正文、引用及其它证据按总预算留存。 */
export function compactTerminalAcceptance(ledger, source) {
  let remaining = ACCEPTANCE_BUDGET
  let detailsOmitted = 0
  const items = asList(ledger.items).map((item) => {
    const size = bytesOf(item)
    if (size <= remaining) {
      remaining -= size
      return item
    }
    detailsOmitted += 1
    return { id: item.id, when: excerpt(item.when), then: excerpt(item.then), method: item.method,
      status: item.status, reason: excerpt(item.reason), detailsOmitted: true }
  })
  return { version: ledger.version, counts: ledger.counts, items, detailsOmitted, source }
}

function diffSummary(flow) {
  const changes = flow.devChanges
  if (!changes) return null
  const limit = DIFF_BUDGET / 3
  const files = fitItems(asList(changes.files), limit)
  const fileChanges = fitItems(asList(changes.fileChanges).map((file) => ({
    path: file?.path, isNew: file?.isNew === true, added: integer(file?.added), removed: integer(file?.removed),
    ...(file?.intent ? { intent: file.intent } : {}),
  })), limit)
  // 只留改动位置和统计，不归档 patch 原文。
  const hunks = fitItems(asList(changes.hunks).map((hunk) => ({
    file: hunk?.file, start: integer(hunk?.start), lines: asList(hunk?.lines).length,
  })), limit)
  return {
    snapshotId: flow.snapshot?.id ?? null,
    at: changes.at ?? null,
    added: integer(changes.added),
    removed: integer(changes.removed),
    ...(typeof changes.error === 'string' ? { error: changes.error.slice(0, 1000) } : {}),
    files: files.items,
    fileChanges: fileChanges.items,
    hunks: hunks.items,
    omitted: { files: files.omitted, fileChanges: fileChanges.omitted, hunks: hunks.omitted },
    diffTruncated: changes.diffTruncated === true || Boolean(files.omitted || fileChanges.omitted || hunks.omitted),
  }
}

function terminalIdentity(flow) {
  const fallbackAt = flow.updatedAt ?? flow.createdAt ?? null
  if (flow.cancelled === true) return { kind: 'cancelled', at: flow.cancelledAt ?? fallbackAt }
  const decisionKinds = { passed: 'passed', skipped: 'skipped', 'accepted-with-gaps': 'accepted_with_gaps' }
  const kind = flow.closure?.kind ?? decisionKinds[flow.acceptanceDecision?.status]
    ?? (flow.scopeReleaseReason === 'timeout' ? 'timed_out' : 'finished')
  return { kind, at: flow.closure?.at ?? flow.acceptanceDecision?.at ?? flow.stages?.[flow.stage]?.decidedAt ?? fallbackAt }
}

function checksum(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function inspect(path) {
  try { return lstatSync(path, { bigint: true }) }
  catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

const identity = (stat) => stat ? [stat.dev, stat.ino].join(':') : null
const sameFile = (left, right) => identity(left) === identity(right)
  && left?.mtimeNs === right?.mtimeNs && left?.ctimeNs === right?.ctimeNs && left?.size === right?.size

function safeDirectory(path, create = false) {
  let stat = inspect(path)
  if (!stat && create) {
    try { mkdirSync(path) }
    catch (error) { if (error?.code !== 'EEXIST') throw error }
    stat = inspect(path)
  }
  if (!stat?.isDirectory() || stat.isSymbolicLink() || realpathSync(path) !== path) {
    throw new Error('结项证据目录必须位于当前工作区内，且不能为链接。')
  }
  return identity(stat)
}

function safeFile(file) {
  const stat = inspect(file)
  if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || realpathSync(file) !== file)) {
    throw new Error('结项证据目标必须是单链接普通文件。')
  }
  return stat
}

function hasEvidence(file, flowId, terminal) {
  const before = safeFile(file)
  if (!before || before.size > BigInt(FILE_LIMIT)) return false
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    if (!sameFile(before, fstatSync(fd, { bigint: true }))) throw new Error('结项证据文件在读取前发生变化。')
    const buffer = Buffer.alloc(Number(before.size) + 1)
    let bytes = 0
    while (bytes < buffer.length) {
      const read = readSync(fd, buffer, bytes, buffer.length - bytes, null)
      if (!read) break
      bytes += read
    }
    if (BigInt(bytes) !== before.size || !sameFile(before, safeFile(file))
      || !sameFile(before, fstatSync(fd, { bigint: true }))) throw new Error('结项证据文件在读取时发生变化。')
    const { sha256, ...data } = JSON.parse(buffer.subarray(0, bytes).toString('utf8')) ?? {}
    return data.version === FORMAT_VERSION && data.flowId === flowId
      && data.terminal?.kind === terminal.kind && data.terminal?.at === terminal.at
      && Array.isArray(data.acceptance?.items) && Object.hasOwn(data, 'diff') && sha256 === checksum(data)
  } catch (error) {
    if (error instanceof SyntaxError) return false
    throw error
  } finally {
    closeSync(fd)
  }
}

/** 为已提交的终态快照确保独立证据存在；失败必须由上层保留快照后重试。 */
export function writeTerminalEvidence(flow, recoverAcceptance, cwd = flow?.cwd) {
  if (flow?.finished !== true && flow?.cancelled !== true) throw new Error('只有已结项流程可以归档证据。')
  if (typeof flow.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(flow.id)
    || typeof cwd !== 'string' || !isAbsolute(cwd)) throw new Error('无法定位结项证据文件。')
  const root = dataRoot(realpathSync(cwd))
  const dir = join(root, 'evidence')
  const rootId = safeDirectory(root, true)
  const dirId = safeDirectory(dir, true)
  const verifyDirectories = () => {
    if (safeDirectory(root) !== rootId || safeDirectory(dir) !== dirId) throw new Error('结项证据目录在归档时发生变化。')
  }
  const file = join(dir, flow.id + '.json')
  const terminal = terminalIdentity(flow)
  if (hasEvidence(file, flow.id, terminal)) {
    verifyDirectories()
    return file
  }
  const data = {
    version: FORMAT_VERSION,
    flowId: flow.id,
    title: excerpt(flow.title),
    stage: flow.stage,
    terminal,
    ...(flow.closure ? { closure: flow.closure } : {}),
    ...(flow.cancelReason ? { cancelReason: flow.cancelReason } : {}),
    ...(flow.acceptanceDecision ? { acceptanceDecision: flow.acceptanceDecision } : {}),
    acceptance: flow.terminalAcceptance ?? compactTerminalAcceptance(recoverAcceptance(), 'recovered'),
    diff: diffSummary(flow),
    // 流程根有没有被核对过，是这条流程可信度的一部分：探测失败时启动照常放行，
    // 但证据里不能装成「核验过」（G64）。
    ...(flow.rootUnverified === true ? { rootUnverified: true } : {}),
  }
  const payload = JSON.stringify({ ...data, sha256: checksum(data) }) + '\n'
  if (Buffer.byteLength(payload) > FILE_LIMIT) throw new Error('结项证据超出可核验的文件上限。')
  // 在目标目录独占创建草稿，避免跟随外部临时目录或预先存在的草稿。
  const draft = join(dir, '.draft-' + randomUUID())
  let draftId
  verifyDirectories()
  try {
    const fd = openSync(draft, 'wx', 0o600)
    try {
      draftId = identity(fstatSync(fd, { bigint: true }))
      writeFileSync(fd, payload, 'utf8')
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    verifyDirectories()
    if (!hasEvidence(file, flow.id, terminal)) {
      if (identity(safeFile(draft)) !== draftId) throw new Error('结项证据草稿在归档时发生变化。')
      renameSync(draft, file)
    }
    verifyDirectories()
    if (!hasEvidence(file, flow.id, terminal)) throw new Error('结项证据发布后无法核验。')
    return file
  } finally {
    if (draftId) {
      try {
        verifyDirectories()
        if (identity(safeFile(draft)) === draftId) unlinkSync(draft)
      } catch { /* 目录变化时不再操作草稿路径。 */ }
    }
  }
}
