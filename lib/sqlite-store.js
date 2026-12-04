import { lstatSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '9eb63eafeaf5cd4853e8ce41895cd392a364534cb3c728d9c1d5e119fd828471'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

export const DATABASE_NAME = 'flowgate.sqlite'
const revisions = new WeakMap()

function withDatabase(root, write, operation) {
  const file = join(root, DATABASE_NAME)
  if (write) mkdirSync(dirname(file), { recursive: true })
  else {
    try { statSync(file) }
    catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    }
  }
  const db = new DatabaseSync(file, { readOnly: !write })
  try {
    // Keep synchronous lock waits short because this runs on the host event loop.
    db.exec('PRAGMA busy_timeout=250; PRAGMA foreign_keys=ON')
    if (write) {
      db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
      db.exec(
        'CREATE TABLE IF NOT EXISTS flows (id TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS audit (seq INTEGER PRIMARY KEY, flow_id TEXT NOT NULL, body TEXT NOT NULL);' +
        // 凭据历史：每被新版本取代一份就记一行。审计表只能按流程翻，「这个目录批过哪些版本」
        // 需要按目录查，所以单独一张表——它是登记簿，不是事件流。
        'CREATE TABLE IF NOT EXISTS ward_history (seq INTEGER PRIMARY KEY, cwd TEXT NOT NULL, flow_id TEXT, ' +
        'digest TEXT, kind TEXT NOT NULL, frozen_at TEXT, released_at TEXT, release_reason TEXT, at TEXT NOT NULL, doc TEXT NOT NULL);' +
        'CREATE INDEX IF NOT EXISTS ward_history_cwd ON ward_history(cwd);',
      )
    }
    return operation(db)
  } finally {
    db.close()
  }
}

export function saveFlow(root, original, next, records) {
  const revision = withDatabase(root, true, (db) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const current = db.prepare('SELECT revision FROM flows WHERE id=?').get(next.id)
      const expected = revisions.get(original) ?? original.storageRevision ?? 0
      if ((current?.revision ?? 0) !== expected) throw new Error('流程已由另一个宿主更新，请重新载入后再试。')
      const revision = expected + 1
      const { storageRevision: _revision, ...snapshot } = next
      const body = JSON.stringify(snapshot)
      db.prepare('INSERT INTO flows(id, revision, body) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, body=excluded.body').run(next.id, revision, body)
      const append = db.prepare('INSERT INTO audit(flow_id, body) VALUES (?, ?)')
      for (const record of records) append.run(next.id, JSON.stringify(record))
      db.exec('COMMIT')
      return revision
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  })
  revisions.set(original, revision)
  revisions.set(next, revision)
}

export function readStoredFlows(root, limit, problems, seen = null) {
  return withDatabase(root, false, (db) => {
    const rows = db.prepare('SELECT id, revision, length(CAST(body AS BLOB)) AS bytes, CASE WHEN length(CAST(body AS BLOB)) <= ? THEN body END AS body FROM flows ORDER BY id').all(limit)
    const flows = []
    for (const { id, revision, bytes, body } of rows) {
      seen?.add(id)
      if (bytes > limit) {
        problems?.push({ file: id, bytes, limit, reason: 'oversize', message: '流程 ' + id + ' 超过存储读取上限，本次未载入。' })
        continue
      }
      try {
        const flow = JSON.parse(body)
        if (flow?.id !== id || typeof flow.sessionId !== 'string') throw new Error('流程标识无效')
        Object.defineProperty(flow, 'storageRevision', { value: revision, enumerable: true })
        flows.push(flow)
      } catch {
        problems?.push({ file: id, bytes, limit, reason: 'bad-json', message: '流程 ' + id + ' 的存储记录不可解析，本次未载入。' })
      }
    }
    return flows
  }) ?? []
}

// Cleanup never initializes storage and never uses SQLite sidecars that redirect outside it.
function cleanupDatabaseFile(root) {
  const file = join(root, DATABASE_NAME)
  let main = null
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    let stat
    try { stat = lstatSync(file + suffix, { bigint: true }) }
    catch (error) {
      if (error.code === 'ENOENT') continue
      throw error
    }
    if (!stat.isFile() || stat.nlink !== 1n) throw new Error('存储路径须是普通文件：' + DATABASE_NAME + suffix)
    if (!suffix) main = stat
  }
  return main
}

export function withCleanupDatabase(root, write, operation) {
  const before = cleanupDatabaseFile(root)
  const identity = before ? [before.dev, before.ino].join(':') : null
  const checkDatabase = () => {
    const stat = cleanupDatabaseFile(root)
    if ((stat ? [stat.dev, stat.ino].join(':') : null) !== identity) {
      throw new Error('清理期间 SQLite 文件已更换。')
    }
  }
  if (!before) return operation(null, checkDatabase, identity)
  const db = new DatabaseSync(join(root, DATABASE_NAME), { readOnly: !write })
  try {
    checkDatabase()
    if (!write) return operation(db, checkDatabase, identity)
    db.exec('PRAGMA busy_timeout=250; PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE')
    try {
      // Reject nonstandard delete triggers before touching either backend.
      if (db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='trigger' AND tbl_name='flows' COLLATE NOCASE").get()) {
        throw new Error('SQLite 流程表存在触发器，不能安全清理。')
      }
      const result = operation(db, checkDatabase, identity)
      checkDatabase()
      db.exec('COMMIT')
      return result
    } catch (error) {
      // Preserve the original failure if SQLite already rolled the transaction back.
      try { db.exec('ROLLBACK') } catch {}
      throw error
    }
  } finally {
    db.close()
  }
}

export function cleanupStoredRows(db, limit) {
  return db?.prepare("SELECT id, revision, length(CAST(body AS BLOB)) AS bytes, CASE WHEN typeof(body) = 'text' AND length(CAST(body AS BLOB)) <= ? THEN CAST(body AS BLOB) END AS body FROM main.flows ORDER BY id").iterate(limit) ?? []
}

export function deleteCleanupStoredRow(db, id, revision) {
  const { changes } = db.prepare('DELETE FROM main.flows WHERE id=? AND revision=?').run(id, revision)
  if (changes !== 1) throw new Error('流程快照在确认清理后发生变化。')
}

export function appendStoredAudit(root, record) {
  withDatabase(root, true, (db) => {
    db.prepare('INSERT INTO audit(flow_id, body) VALUES (?, ?)').run(record.flowId, JSON.stringify(record))
  })
}

export function readStoredAudit(root) {
  return withDatabase(root, false, (db) => db.prepare('SELECT body FROM audit ORDER BY seq').all().map(({ body }) => JSON.parse(body))) ?? []
}

/**
 * 追加一份被取代的凭据。
 *
 * 单独一条写入，不与流程快照同事务：归档是「尽力留档」，失败了也不该拖住用户在办的事——
 * 新凭据照写、流程照走，缺的那一份由调用方记账并在状态里念出来。反过来把两者绑在一起，
 * 代价是数据库一次写失败就让用户卡在门禁上，而他要办的事与归档无关。
 */
export function appendWardHistory(root, row) {
  withDatabase(root, true, (db) => {
    db.prepare(
      'INSERT INTO ward_history(cwd, flow_id, digest, kind, frozen_at, released_at, release_reason, at, doc) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      row.cwd, row.flowId ?? null, row.digest ?? null, row.kind, row.frozenAt ?? null,
      row.releasedAt ?? null, row.releaseReason ?? null, row.at, row.doc,
    )
  })
}

/** 按目录读回凭据历史，最早的在先。给「这个目录批过什么」这类问题用。 */
export function readWardHistory(root, cwd) {
  return withDatabase(root, false, (db) => db.prepare(
    'SELECT cwd, flow_id, digest, kind, frozen_at, released_at, release_reason, at, doc FROM ward_history WHERE cwd=? ORDER BY seq',
  ).all(cwd).map((row) => ({ ...row, doc: safeParse(row.doc) }))) ?? []
}

function safeParse(text) {
  try { return JSON.parse(text) } catch { return null }
}
