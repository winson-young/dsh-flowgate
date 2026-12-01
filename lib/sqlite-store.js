import { mkdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = 'b6d5a66b8231e3f23581ab0e80b869b6921e9b60b40d8fab5a30eaab62f670b2'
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
        'CREATE TABLE IF NOT EXISTS audit (seq INTEGER PRIMARY KEY, flow_id TEXT NOT NULL, body TEXT NOT NULL);',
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

export function appendStoredAudit(root, record) {
  withDatabase(root, true, (db) => {
    db.prepare('INSERT INTO audit(flow_id, body) VALUES (?, ?)').run(record.flowId, JSON.stringify(record))
  })
}

export function readStoredAudit(root) {
  return withDatabase(root, false, (db) => db.prepare('SELECT body FROM audit ORDER BY seq').all().map(({ body }) => JSON.parse(body))) ?? []
}
