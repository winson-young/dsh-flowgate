/**
 * 流程库：整机一个 SQLite 文件，按 cwd_key 逻辑隔离。
 *
 * 为什么不再「每个项目一个库」：库跟着目录走的时候，「这片目录有没有别人在跑」
 * 只能靠翻相邻文件夹猜——子目录打开的是它自己那份空库，父目录那条流程在物理上
 * 就看不见。搬成整机一个之后，这件事从「漏扫」变成一条带索引的查询。
 *
 * 位置由 storeRoot() 决定，与工作台名单 hub.json 同目录。项目目录里的
 * .dsh-flowgate/ 仍然存在，但只放工作区事实（config / scope / evidence / ward / tmp），
 * 不再放流程数据——那不是流程，是「这个目录自己的事」。
 *
 * 这一层只认字节与行：不认识阶段、门禁、授权。判定留在 lib/guard.js，
 * 事务语义留在 lib/write.js。
 */
import { lstatSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = 'fde47bc1d16541e7370e1e65a70a2ac829be45d22422173274f32378329ccf47'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

export const DATABASE_NAME = 'flowgate.sqlite'
const revisions = new WeakMap()

/**
 * 插件数据目录名：与 lib/scope.js 的 DATA_DIR 同值。
 *
 * 为什么不直接 import：分层白名单（scripts/verify-layers.mjs）只允许本模块依赖
 * ./revisions.js。库放哪儿是这一层的事，让它认识「清单条款」等于把判定拖下来。
 * 两处字面量由 test/snapshot.test.mjs 的一条断言钉住，改一边忘另一边当场红。
 */
const DATA_DIR = '.dsh-flowgate'

/**
 * 流程库位置：整机一个，不跟着项目目录走。
 *
 * DSH_FLOWGATE_HOME 是唯一的覆盖点，测试靠它把每个套件隔离开。
 * 不可写时**不回落**到项目目录——数据分两处之后，「这里为什么看不到那条流程」
 * 就成了答不上来的问题，宁可当场报错点名这个变量。
 */
export function storeRoot() {
  return process.env.DSH_FLOWGATE_HOME || join(homedir(), DATA_DIR)
}

/**
 * 目录归一：库里的 cwd_key 列用它。
 *
 * 与 lib/scope.js:163 的 compareKey 同一表达式。SQL 的 `=` 是字节比较，Windows 上
 * D:/Repo 与 d:/repo 是同一片目录，不归一就查不到彼此——同一目录只许一条活流程
 * 的那道闸会直接失效。
 */
export const cwdKeyOf = (cwd) => {
  const value = String(resolve(cwd))
  return process.platform === 'win32' ? value.toLowerCase() : value
}

// ENOTDIR：路径中间有一段是文件（用户把 DSH_FLOWGATE_HOME 指到了一个文件上）。
// 这几种都是「这个目录建不出来」，给同一句人话，不要漏出一种让人猜的错误码。
const UNWRITABLE = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOTDIR', 'EEXIST', 'SQLITE_CANTOPEN'])

function unwritable(root) {
  return new Error(
    '无法创建流程库目录 ' + root + '：请检查该目录是否可写，或设置 DSH_FLOWGATE_HOME 指向可写目录。',
  )
}

function withDatabase(write, operation) {
  const root = storeRoot()
  const file = join(root, DATABASE_NAME)
  if (write) {
    try { mkdirSync(dirname(file), { recursive: true }) }
    catch (error) {
      if (!UNWRITABLE.has(error?.code)) throw error
      throw unwritable(root)
    }
  } else {
    try { statSync(file) }
    catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    }
  }
  let db
  try {
    db = new DatabaseSync(file, { readOnly: !write })
  } catch (error) {
    if (!UNWRITABLE.has(error?.code)) throw error
    throw unwritable(root)
  }
  try {
    // Keep synchronous lock waits short because this runs on the host event loop.
    db.exec('PRAGMA busy_timeout=250; PRAGMA foreign_keys=ON')
    if (write) {
      db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
      // 一次定全，不做迁移：旧形状的库（缺 cwd / cwd_key / live）不在这一单的范围内，
      // 真需要迁移时另开一单处理——CREATE TABLE IF NOT EXISTS 不会给已存在的表补列。
      //
      // cwd_key 不是冗余列：见 cwdKeyOf 的注释。
      // live 只筛候选集、不裁决：读回来仍以 body 里的 finished / cancelled 为准，
      // 它与 body 在同一条 UPSERT 里写，物理上不可能不一致。
      db.exec(
        'CREATE TABLE IF NOT EXISTS flows (' +
        'id TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL, cwd TEXT NOT NULL, ' +
        'cwd_key TEXT NOT NULL, session_id TEXT, live INTEGER NOT NULL, body TEXT NOT NULL);' +
        'CREATE INDEX IF NOT EXISTS flows_cwd ON flows(cwd_key, live);' +
        'CREATE TABLE IF NOT EXISTS audit (' +
        'seq INTEGER PRIMARY KEY, cwd TEXT NOT NULL, cwd_key TEXT NOT NULL, flow_id TEXT NOT NULL, body TEXT NOT NULL);' +
        'CREATE INDEX IF NOT EXISTS audit_cwd ON audit(cwd_key, seq);' +
        // 凭据历史：每被新版本取代一份就记一行。审计表只能按流程翻，「这个目录批过哪些版本」
        // 需要按目录查，所以单独一张表——它是登记簿，不是事件流。
        'CREATE TABLE IF NOT EXISTS ward_history (seq INTEGER PRIMARY KEY, cwd TEXT NOT NULL, ' +
        'cwd_key TEXT NOT NULL, flow_id TEXT, digest TEXT, kind TEXT NOT NULL, frozen_at TEXT, ' +
        'released_at TEXT, release_reason TEXT, at TEXT NOT NULL, doc TEXT NOT NULL);' +
        'CREATE INDEX IF NOT EXISTS ward_history_cwd ON ward_history(cwd_key);',
      )
    }
    return operation(db)
  } finally {
    db.close()
  }
}

/** 终态行不参与「这片目录有没有别人在跑」的筛选，live 列因此跟着快照一起写。 */
const liveOf = (flow) => (flow.finished === true || flow.cancelled === true ? 0 : 1)

export function saveFlow(original, next, records) {
  const cwd = next.cwd
  const cwdKey = cwdKeyOf(cwd)
  const revision = withDatabase(true, (db) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const current = db.prepare('SELECT revision FROM flows WHERE id=?').get(next.id)
      const expected = revisions.get(original) ?? original.storageRevision ?? 0
      if ((current?.revision ?? 0) !== expected) throw new Error('流程已由另一个宿主更新，请重新载入后再试。')
      const revision = expected + 1
      const { storageRevision: _revision, ...snapshot } = next
      const body = JSON.stringify(snapshot)
      db.prepare(
        'INSERT INTO flows(id, revision, cwd, cwd_key, session_id, live, body) VALUES (?, ?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, cwd=excluded.cwd, cwd_key=excluded.cwd_key, ' +
        'session_id=excluded.session_id, live=excluded.live, body=excluded.body',
      ).run(next.id, revision, cwd, cwdKey, next.sessionId ?? null, liveOf(next), body)
      const append = db.prepare('INSERT INTO audit(cwd, cwd_key, flow_id, body) VALUES (?, ?, ?, ?)')
      for (const record of records) append.run(cwd, cwdKey, next.id, JSON.stringify(record))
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

/** 只读本目录的行：库是整机的，取数必须带 cwd_key，否则会读到别人的流程。 */
export function readStoredFlows(cwd, limit, problems, seen = null) {
  const cwdKey = cwdKeyOf(cwd)
  return withDatabase(false, (db) => {
    const rows = db.prepare(
      'SELECT id, revision, length(CAST(body AS BLOB)) AS bytes, ' +
      'CASE WHEN length(CAST(body AS BLOB)) <= ? THEN body END AS body ' +
      'FROM flows WHERE cwd_key=? ORDER BY id',
    ).all(limit, cwdKey)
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

export function withCleanupDatabase(write, operation) {
  const root = storeRoot()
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

/**
 * 本目录可清理的行。
 *
 * cwd_key 过滤是硬要求：库是整机一个，不带目录的 SELECT 会把别的项目的流程
 * 一起列进清理清单，用户一点确认就删掉了别人的历史。
 */
export function cleanupStoredRows(db, cwdKey, limit) {
  return db?.prepare(
    "SELECT id, revision, length(CAST(body AS BLOB)) AS bytes, " +
    "CASE WHEN typeof(body) = 'text' AND length(CAST(body AS BLOB)) <= ? THEN CAST(body AS BLOB) END AS body " +
    'FROM main.flows WHERE cwd_key=? ORDER BY id',
  ).iterate(limit, cwdKey) ?? []
}

export function deleteCleanupStoredRow(db, cwdKey, id, revision) {
  const { changes } = db.prepare('DELETE FROM main.flows WHERE id=? AND revision=? AND cwd_key=?').run(id, revision, cwdKey)
  if (changes !== 1) throw new Error('流程快照在确认清理后发生变化。')
}

export function appendStoredAudit(cwd, record) {
  const cwdKey = cwdKeyOf(cwd)
  withDatabase(true, (db) => {
    db.prepare('INSERT INTO audit(cwd, cwd_key, flow_id, body) VALUES (?, ?, ?, ?)')
      .run(cwd, cwdKey, record.flowId, JSON.stringify(record))
  })
}

/** 按目录读回审计：整机一库之后，不带 cwd_key 的 SELECT 会把所有项目的事件混成一条流水。 */
export function readStoredAudit(cwd) {
  const cwdKey = cwdKeyOf(cwd)
  return withDatabase(false, (db) => db.prepare('SELECT body FROM audit WHERE cwd_key=? ORDER BY seq')
    .all(cwdKey).map(({ body }) => JSON.parse(body))) ?? []
}

/**
 * 追加一份被取代的凭据。
 *
 * 单独一条写入，不与流程快照同事务：归档是「尽力留档」，失败了也不该拖住用户在办的事——
 * 新凭据照写、流程照走，缺的那一份由调用方记账并在状态里念出来。反过来把两者绑在一起，
 * 代价是数据库一次写失败就让用户卡在门禁上，而他要办的事与归档无关。
 */
export function appendWardHistory(row) {
  const cwdKey = cwdKeyOf(row.cwd)
  withDatabase(true, (db) => {
    db.prepare(
      'INSERT INTO ward_history(cwd, cwd_key, flow_id, digest, kind, frozen_at, released_at, release_reason, at, doc) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      row.cwd, cwdKey, row.flowId ?? null, row.digest ?? null, row.kind, row.frozenAt ?? null,
      row.releasedAt ?? null, row.releaseReason ?? null, row.at, row.doc,
    )
  })
}

/** 按目录读回凭据历史，最早的在先。给「这个目录批过什么」这类问题用。 */
export function readWardHistory(cwd) {
  const cwdKey = cwdKeyOf(cwd)
  return withDatabase(false, (db) => db.prepare(
    'SELECT cwd, flow_id, digest, kind, frozen_at, released_at, release_reason, at, doc ' +
    'FROM ward_history WHERE cwd_key=? ORDER BY seq',
  ).all(cwdKey).map((row) => ({ ...row, doc: safeParse(row.doc) }))) ?? []
}

function safeParse(text) {
  try { return JSON.parse(text) } catch { return null }
}
