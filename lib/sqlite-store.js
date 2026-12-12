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
import { isUtf8 } from 'node:buffer'
import { lstatSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { isClosed } from './lifecycle.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = 'ba4a08b0a490c82f5fa325046f000247f8cb54f42e02a896e7e090de2ea92009'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

export const DATABASE_NAME = 'flowgate.sqlite'

/** 超限快照既不参与恢复，也不能认定其身份后删除或按旧代处理。 */
export const SNAPSHOT_LIMIT = 8 * 1024 * 1024

export function storedSnapshotVersion(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0
}

/**
 * 同步等锁的上限。这个数被两件事同时约束：
 * 一是要盖住一次正常并发——库搬成整机一个之后，多个项目同时写是常态；
 * 二是不能让一次真故障把界面挂住两秒以上，界面轮询间隔是 POLL_MS = 1500（lib/client.js）。
 * 取 1000：留出 500ms 给这一轮其余工作，够用又不至于让人以为页面死了。
 */
const BUSY_TIMEOUT = 1000

/**
 * 忙时重试的间隔（毫秒）。只在 BEGIN IMMEDIATE 上重试，总预算 BUSY_BUDGET。
 * 为什么不直接「重试 3 次、每次等满 BUSY_TIMEOUT」：那是 4 秒多的同步阻塞，
 * 界面每 1.5 秒轮询一次，用户会先看到页面卡死、再看到报错。预算收敛之后，
 * 真故障最多按住宿主约 1.2 秒，与一次正常的等锁耗时同量级。
 */
const BUSY_RETRY_DELAYS = [50, 150, 300]
const BUSY_BUDGET = 1200

/**
 * 同步小睡。整条落盘链是同步的（DatabaseSync），重试不能改成 await——
 * 那样调用方会在「还没写完」的状态下继续往下跑，而这正是 W2b-0c-2 要消灭的东西。
 */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** node:sqlite 的忙错误：SQLITE_BUSY 的 errcode 是 5，文案是 database is locked。 */
const busyFailure = (error) => error?.errcode === 5 || /SQLITE_BUSY|database is locked/i.test(String(error?.message ?? ''))

/** 带码的存储错误：调用方靠 code 分辨「等一下能过」和「必须重新载入」。 */
function storageError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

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

function withDatabase(write, operation, busyTimeout = BUSY_TIMEOUT) {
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
    // 同步等锁会按住宿主事件循环，所以上限由 BUSY_TIMEOUT 统一管，见它的注释。
    db.exec('PRAGMA busy_timeout=' + busyTimeout + '; PRAGMA foreign_keys=ON')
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
        // 冷恢复要问「全机还有哪些活流程」，那一条没有 cwd_key 前缀，用不上 flows_cwd。
        'CREATE INDEX IF NOT EXISTS flows_live ON flows(live);' +
        'CREATE TABLE IF NOT EXISTS audit (' +
        'seq INTEGER PRIMARY KEY, cwd TEXT NOT NULL, cwd_key TEXT NOT NULL, flow_id TEXT NOT NULL, body TEXT NOT NULL);' +
        'CREATE INDEX IF NOT EXISTS audit_cwd ON audit(cwd_key, seq);' +
        // 删除一条流程要按 flow_id 找它的流水；没有这条索引，删一条就得把全库扫一遍。
        'CREATE INDEX IF NOT EXISTS audit_flow ON audit(flow_id);' +
        // 凭据历史：每被新版本取代一份就记一行。审计表只能按流程翻，「这个目录批过哪些版本」
        // 需要按目录查，所以单独一张表——它是登记簿，不是事件流。
        'CREATE TABLE IF NOT EXISTS ward_history (seq INTEGER PRIMARY KEY, cwd TEXT NOT NULL, ' +
        'cwd_key TEXT NOT NULL, flow_id TEXT, digest TEXT, kind TEXT NOT NULL, frozen_at TEXT, ' +
        'released_at TEXT, release_reason TEXT, at TEXT NOT NULL, doc TEXT NOT NULL);' +
        'CREATE INDEX IF NOT EXISTS ward_history_cwd ON ward_history(cwd_key);' +
        // 同上：删流程时按 flow_id 回收它的凭据历史。
        'CREATE INDEX IF NOT EXISTS ward_history_flow ON ward_history(flow_id);' +
        // 命令的原始输出：一条命令一段一行，按 flow_id + id 归堆。
        // 不塞进 flows.body 是因为实测一次 npm test 就 168KB，必撞 8MB 快照上限。
        'CREATE TABLE IF NOT EXISTS audit_output (' +
        'seq INTEGER PRIMARY KEY, id TEXT NOT NULL, cwd TEXT NOT NULL, cwd_key TEXT NOT NULL, ' +
        'flow_id TEXT NOT NULL, chunk INTEGER NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL);' +
        'CREATE INDEX IF NOT EXISTS audit_output_flow ON audit_output(cwd_key, flow_id);' +
        'CREATE INDEX IF NOT EXISTS audit_output_id ON audit_output(id);' +
        // 交件被拦账：一行一次「被打回来」，与 flows.body 里的 blocks 账本同源。
        // 单独成表是为了跨流程复盘（按目录/阶段聚合），快照里只留最近 20 条明细。
        // 与 audit / ward_history 同一条回收路径：删流程时一起删，不留孤儿行。
        'CREATE TABLE IF NOT EXISTS blocks (' +
        'seq INTEGER PRIMARY KEY, cwd TEXT NOT NULL, cwd_key TEXT NOT NULL, flow_id TEXT NOT NULL, ' +
        'block_id TEXT NOT NULL, stage TEXT NOT NULL, round INTEGER NOT NULL, kind TEXT NOT NULL, ' +
        'decision TEXT NOT NULL, reasons INTEGER NOT NULL, first TEXT NOT NULL, at TEXT NOT NULL);' +
        // 同一次被拦只该有一行：写侧按账本投影时用 INSERT OR IGNORE 幂等。
        'CREATE UNIQUE INDEX IF NOT EXISTS blocks_entry ON blocks(flow_id, block_id);' +
        'CREATE INDEX IF NOT EXISTS blocks_cwd ON blocks(cwd_key, at);' +
        'CREATE INDEX IF NOT EXISTS blocks_flow ON blocks(flow_id);',
      )
    }
    return operation(db)
  } finally {
    db.close()
  }
}

/** 终态行不参与「这片目录有没有别人在跑」的筛选，live 列因此跟着快照一起写。 */
// 判据只有一份（lib/lifecycle.js）：终态的定义改在那里，这里跟着变。
const liveOf = (flow) => (isClosed(flow) ? 0 : 1)

export function saveFlow(original, next, records) {
  // 落库前必须已经带代数（lib/write.js 的 prepareSnapshot 负责盖）。读侧只认当前代，
  // 这里不拦的话，漏盖的调用方会写出一行自己都读不回来的数据——流程凭空消失，还没有报错（G72）。
  if (!Number.isInteger(next.schemaVersion) || next.schemaVersion < 1) {
    throw storageError('storage-invalid',
      '这条流程没有带快照代数（schemaVersion），落库后读不回来。写盘前请先经过 lib/write.js 的 prepareSnapshot。')
  }
  const cwd = next.cwd
  const cwdKey = cwdKeyOf(cwd)
  const startedAt = Date.now()
  // 只重试抢锁这一步：事务还没开，重来是安全的。写坏数据不在这里面。
  for (let attempt = 0; ; attempt += 1) {
    const remaining = Math.max(1, Math.min(BUSY_TIMEOUT, BUSY_BUDGET - (Date.now() - startedAt)))
    try {
      const revision = withDatabase(true, (db) => {
        // BEGIN 放在 try 外：抢不到锁时事务根本没开，去 ROLLBACK 一个不存在的事务
        // 只会用「no transaction is active」把真正的忙错误盖掉。
        db.exec('BEGIN IMMEDIATE')
        try {
          // revision 以库为准，不按内存里的值递增：冷恢复、另一宿主写过、内存被 clone 过，
          // 都会让内存里的版本落后。按内存递增会让版本号回退，而清理用的 identity.revision
          // 必须单调递增，才判得出「这行在确认之后又被改过」。
          const current = db.prepare('SELECT revision FROM flows WHERE id=?').get(next.id)
          // 有人抢先写过：手上这份看到的还是旧版本，直接写就是拿旧状态盖掉别人的新状态。
          // 比的是库里那一行的 revision，不是内存自己数的数——冷恢复、克隆、另一个宿主写过，
          // 都会让内存落后于库，只有跟库对账才判得出来。
          const observed = original?.storageRevision
          if (typeof observed === 'number' && current && current.revision !== observed) {
            throw storageError('storage-conflict',
              '流程已被另一个宿主更新：你手上是第 ' + observed + ' 版，库里已经是第 ' + current.revision + ' 版。' +
              '这次改动没有保存——先重新载入这条流程，看清别人改了什么，再重做这一步。')
          }
          const revision = (current?.revision ?? 0) + 1
          // 版本号随快照一起存：下一次写盘要拿它对账。放 body 里而不是内存里的记账表，
          // 是因为 repairFlow 与 structuredClone 都会造新对象，挂在对象上的记账会跟丢。
          next.storageRevision = revision
          const body = JSON.stringify(next)
          db.prepare(
            'INSERT INTO flows(id, revision, cwd, cwd_key, session_id, live, body) VALUES (?, ?, ?, ?, ?, ?, ?) ' +
            'ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, cwd=excluded.cwd, cwd_key=excluded.cwd_key, ' +
            'session_id=excluded.session_id, live=excluded.live, body=excluded.body',
          ).run(next.id, revision, cwd, cwdKey, next.sessionId ?? null, liveOf(next), body)
          // 被拦账按快照投影进表：flow.blocks 是唯一事实源，表只是它的可查询副本。
          // 与快照在同一条事务里写，界面念出的次数与库里真有的行数不可能对不上。
          // INSERT OR IGNORE 按 (flow_id, block_id) 幂等：同一次被拦重写不会多出一行。
          const blocks = Array.isArray(next.blocks?.log) ? next.blocks.log : []
          if (blocks.length) {
            const appendBlock = db.prepare(
              'INSERT OR IGNORE INTO blocks(cwd, cwd_key, flow_id, block_id, stage, round, kind, decision, reasons, first, at) ' +
              'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            )
            for (const entry of blocks) {
              appendBlock.run(cwd, cwdKey, next.id, entry.id, entry.stage, entry.round,
                entry.kind, entry.decision, entry.reasons, entry.first, entry.at)
            }
          }
          const append = db.prepare('INSERT INTO audit(cwd, cwd_key, flow_id, body) VALUES (?, ?, ?, ?)')
          for (const record of records) append.run(cwd, cwdKey, next.id, JSON.stringify(record))
          db.exec('COMMIT')
          return revision
        } catch (error) {
          // COMMIT 自己失败时事务可能已经被 SQLite 回滚，裸 ROLLBACK 会盖掉原始错误。
          try { db.exec('ROLLBACK') } catch {}
          throw error
        }
      }, remaining)
      return
    } catch (error) {
      if (!busyFailure(error)) throw error
      const left = BUSY_BUDGET - (Date.now() - startedAt)
      if (attempt >= BUSY_RETRY_DELAYS.length || left <= 0) {
        throw storageError('storage-busy',
          '流程库正被另一个连接占用，等了约 ' + BUSY_BUDGET + ' 毫秒仍写不进去。' +
          '稍等再试；如果一直这样，看看是不是另一个宿主卡在写盘上。')
      }
      sleepSync(BUSY_RETRY_DELAYS[attempt])
    }
  }
}

/**
 * 只读本目录的行：库是整机的，取数必须带 cwd_key，否则会读到别人的流程。
 *
 * liveOnly 只给冷恢复用：hydrate 收下快照后第一件事就是跳过终态流程
 * （lib/index.js 的 hydrate），所以它没必要把历史结项快照的 body 也读出来再丢掉——
 * 一条结项快照带着验收账本、diff 摘要与事件流水，几百 KB 起步，而 hydrate
 * 在每个工具入口都要跑一次。其它调用方（历史详情、清理预览、工作台列表）
 * 要看终态行，保持默认 false。
 */
export function readStoredFlows(cwd, limit, problems, seen = null, { liveOnly = false } = {}) {
  const cwdKey = cwdKeyOf(cwd)
  return withDatabase(false, (db) => {
    const rows = db.prepare(
      'SELECT id, revision, length(CAST(body AS BLOB)) AS bytes, ' +
      'CASE WHEN length(CAST(body AS BLOB)) <= ? THEN body END AS body ' +
      'FROM flows WHERE cwd_key=?' + (liveOnly ? ' AND live=1' : '') + ' ORDER BY id',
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
        flows.push(flow)
      } catch {
        problems?.push({ file: id, bytes, limit, reason: 'bad-json', message: '流程 ' + id + ' 的存储记录不可解析，本次未载入。' })
      }
    }
    return flows
  }) ?? []
}

/**
 * 按 id 读一行。
 *
 * 历史详情与结项证据都只要「那一条」：走全表读再 find，代价与历史条数成正比，
 * 而这里是主键命中。找不到返回 null——「没有这条」不是错误，调用方要自己说清。
 */
export function readStoredFlow(cwd, id, limit, problems = null) {
  const cwdKey = cwdKeyOf(cwd)
  return withDatabase(false, (db) => {
    const row = db.prepare(
      'SELECT id, length(CAST(body AS BLOB)) AS bytes, ' +
      'CASE WHEN length(CAST(body AS BLOB)) <= ? THEN body END AS body ' +
      'FROM flows WHERE id=? AND cwd_key=?',
    ).get(limit, id, cwdKey)
    if (!row) return null
    if (row.bytes > limit) {
      problems?.push({ file: id, bytes: row.bytes, limit, reason: 'oversize', message: '流程 ' + id + ' 超过存储读取上限，本次未载入。' })
      return null
    }
    try {
      const flow = JSON.parse(row.body)
      if (flow?.id !== row.id || typeof flow.sessionId !== 'string') throw new Error('流程标识无效')
      return flow
    } catch {
      problems?.push({ file: id, bytes: row.bytes, limit, reason: 'bad-json', message: '流程 ' + id + ' 的存储记录不可解析，本次未载入。' })
      return null
    }
  })
}

/**
 * 本目录全部行的列表摘要，不读完整 body。
 *
 * 工作台清单每 1.5 秒轮询一次，而一条结项快照带着验收账本、diff 摘要与事件流水，
 * 几百 KB 起步。清单只需要十几个小字段，用 json_extract 就地投影，
 * 读盘量从「整份 body」降到「十几个字段」。
 *
 * 坏行不进货架：与 readSnapshots 一个口径——读不出来的流程不进内存、也不进清单，
 * 否则清单上会多出一条点开什么都没有的行，计数也跟着虚高。传 problems 时把它们登记下来，
 * 界面横幅才有话可说。json_extract 遇到坏 JSON 会直接报错，所以每条表达式仍用 json_valid 挡一道。
 * 布尔列在这里是 0/1（SQLite 没有布尔），调用方要显式按 === 1 转真值。
 */
/**
 * 「这一行能不能当成一条流程读出来」的判据，与 repairFlow 同口径：
 * body 必须可解析，且自带与主键一致的 id、非空的 sessionId。
 * 缺了这些的行读进来只会得到一条点开什么都没有的幽灵流程，所以清单里直接不出现。
 */
const SUMMARY_READABLE =
  "CASE WHEN json_valid(body) THEN COALESCE(json_type(body, '$.id') = 'text' AND json_extract(body, '$.id') = id " +
  "AND json_type(body, '$.sessionId') = 'text'" +
  // stage 必须是认识的阶段（S1–S4，与 lib/stages.js 的 STAGES 同一张单）：
  // repairFlow 载入时会归一，但清单投影直接读库里的 body，不再过 repair——
  // 手改过的脏 stage 在这里读不出标签，界面就会多出一行名字空白的幽灵流程。
  " AND json_extract(body, '$.stage') IN ('S1', 'S2', 'S3', 'S4'), 0) ELSE 0 END"

export function readStoredSummaries(cwd, problems = null) {
  const cwdKey = cwdKeyOf(cwd)
  const at = (path) => "CASE WHEN json_valid(body) THEN json_extract(body, '" + path + "') END"
  const has = (path, kind) => "CASE WHEN json_valid(body) AND json_type(body, '" + path + "')='" + kind + "' THEN 1 ELSE 0 END"
  return withDatabase(false, (db) => {
    const rows = db.prepare(
      'SELECT id, session_id, ' + [
        at('$.title') + ' AS title',
        // brief 不在这里截：SQLite 的 substr 按码点、JS 的 slice 按码元，含代理对时截断点会差一个字符，
        // 清单与详情就会对不上。截断统一留给调用方，口径只有一处。
        at('$.brief') + ' AS brief',
        at('$.preset') + ' AS preset',
        at('$.stage') + ' AS stage',
        "CASE WHEN json_valid(body) AND json_type(body, '$.schemaVersion') IN ('integer', 'real') "
          + "THEN CAST(json_extract(body, '$.schemaVersion') AS REAL) END AS schemaVersion",
        at('$.finished') + ' AS finished',
        at('$.cancelled') + ' AS cancelled',
        at('$.closure') + ' AS closure',
        at('$.rollbacks') + ' AS rollbacks',
        // 被拦账也要进清单：跨流程复盘要能直接看到「这条流程被打回过几次」。
        at('$.blocks') + ' AS blocks',
        at('$.createdAt') + ' AS created_at',
        at('$.updatedAt') + ' AS updated_at',
        at('$.stages.S1.status') + ' AS s1',
        at('$.stages.S2.status') + ' AS s2',
        at('$.stages.S3.status') + ' AS s3',
        at('$.stages.S4.status') + ' AS s4',
        has('$.doc.html', 'text') + ' AS has_doc',
        'CASE WHEN json_valid(body) AND json_type(body, ' + "'$.grill.answered'" + ")='array' THEN json_array_length(body, " + "'$.grill.answered'" + ') ELSE 0 END AS answered',
        has('$.devChanges', 'object') + ' AS has_dev',
        has('$.review', 'object') + ' AS has_review',
        has('$.test', 'object') + ' AS has_test',
      ].join(', ') + ' FROM flows WHERE cwd_key=? AND ' + SUMMARY_READABLE,
    ).all(cwdKey)
    if (problems) {
      const corrupt = db.prepare('SELECT id FROM flows WHERE cwd_key=? AND NOT (' + SUMMARY_READABLE + ')').all(cwdKey)
      for (const row of corrupt) {
        problems.push({ file: row.id, reason: 'bad-json', message: '流程 ' + row.id + ' 的存储记录不可解析或缺少流程标识，本次未载入。' })
      }
    }
    return rows.map((row) => ({ ...row, schemaVersion: storedSnapshotVersion(row.schemaVersion) }))
  }) ?? []
}

/**
 * 全机的活流程：只取「这片目录上还有谁在跑」需要的那几列。
 *
 * 先按 live 索引逐行读取目录和主键，再为命中目录读取有界正文。
 * 目录筛选和正文查询共用一个 SQLite 读事务，避免两次查询看到不同版本的行。
 */
export function readLiveStoredFlows(acceptsCwd = null) {
  return withDatabase(false, (db) => {
    db.exec('BEGIN')
    const rows = db.prepare('SELECT id, cwd FROM main.flows WHERE live=1').iterate()
    const read = db.prepare('SELECT ' + SNAPSHOT_COLUMNS + ' FROM main.flows WHERE id=?')
    const out = []
    for (const { id, cwd } of rows) {
      if (acceptsCwd && !acceptsCwd(cwd)) continue
      const row = read.get(SNAPSHOT_LIMIT, id)
      const { flow, valid } = inspectStoredSnapshot(row)
      out.push({
        id,
        cwd,
        sessionId: row.session_id,
        title: typeof flow?.title === 'string' ? flow.title : '',
        stage: typeof flow?.stage === 'string' ? flow.stage : null,
        schemaVersion: storedSnapshotVersion(flow?.schemaVersion),
        finished: typeof flow?.finished === 'boolean' ? flow.finished : null,
        cancelled: typeof flow?.cancelled === 'boolean' ? flow.cancelled : null,
        valid,
      })
    }
    db.exec('COMMIT')
    return out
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
    db.exec('PRAGMA busy_timeout=' + BUSY_TIMEOUT + '; PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE')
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

// 整型 revision 超出 JS 安全整数时直接投影为 NULL，避免一条坏行使整次遍历报错。
const SNAPSHOT_COLUMNS = 'id, cwd, cwd_key, session_id, '
  + "CASE WHEN typeof(revision) = 'integer' AND revision BETWEEN 1 AND 9007199254740991 THEN revision END AS revision, "
  + 'length(CAST(body AS BLOB)) AS bytes, '
  + "CASE WHEN typeof(body) = 'text' AND length(CAST(body AS BLOB)) <= ? THEN CAST(body AS BLOB) END AS body"

/** 对占位与清理使用同一份存储判据，仍向占位投影提供可读的字段。 */
export function inspectStoredSnapshot(row) {
  if (!row.body || row.body.byteLength !== row.bytes || !isUtf8(row.body)) return { flow: null, valid: false }
  let flow
  try { flow = JSON.parse(Buffer.from(row.body).toString('utf8')) }
  catch { return { flow: null, valid: false } }
  if (!flow || typeof flow !== 'object' || Array.isArray(flow)) return { flow: null, valid: false }

  const valid = Number.isSafeInteger(row.revision) && row.revision > 0
    && typeof row.id === 'string' && !!row.id && flow.id === row.id
    && typeof row.cwd === 'string' && !!row.cwd && flow.cwd === row.cwd && cwdKeyOf(row.cwd) === row.cwd_key
    && typeof row.session_id === 'string' && !!row.session_id && flow.sessionId === row.session_id
    && ['finished', 'cancelled'].every((field) => !Object.hasOwn(flow, field) || typeof flow[field] === 'boolean')
  return { flow, valid }
}

/**
 * 本目录可清理的行。
 *
 * cwd_key 过滤是硬要求：库是整机一个，不带目录的 SELECT 会把别的项目的流程
 * 一起列进清理清单，用户一点确认就删掉了别人的历史。
 */
export function cleanupStoredRows(db, cwdKey, limit) {
  return db?.prepare(
    'SELECT ' + SNAPSHOT_COLUMNS + ' FROM main.flows WHERE cwd_key=? ORDER BY id',
  ).iterate(limit, cwdKey) ?? []
}

export function deleteCleanupStoredRow(db, cwdKey, id, revision) {
  const { changes } = db.prepare('DELETE FROM main.flows WHERE id=? AND revision=? AND cwd_key=?').run(id, revision, cwdKey)
  if (changes !== 1) throw new Error('流程快照在确认清理后发生变化。')
}

/**
 * 删除一条流程的全部落盘记录：快照行、它的审计流水、命令原始输出、它的凭据历史。
 *
 * 四处必须同生同死。只删快照会留下一堆指向不存在流程的审计行——工作台的记录列表里
 * 看不见它们，库却一天天变大，事后也没人能对上号；只删审计又会让「这条流程删干净了吗」
 * 变成一句空话。所以这一步由调用方放进同一个事务，调用方负责 revision 复查。
 *
 * ward_history 的 flow_id 可以为 NULL（不属于任何流程的登记），按 flow_id=? 删不会碰到它们。
 *
 * audit_output 是 0.3.60 加的：既然确认框对用户说「测试结果一起删」，原始输出就不能
 * 留在库里当孤儿，否则那句「无法恢复」是假的。
 */
export function deleteFlowRecords(db, cwdKey, id, revision) {
  deleteCleanupStoredRow(db, cwdKey, id, revision)
  db.prepare('DELETE FROM main.audit WHERE flow_id=? AND cwd_key=?').run(id, cwdKey)
  db.prepare('DELETE FROM main.audit_output WHERE flow_id=? AND cwd_key=?').run(id, cwdKey)
  db.prepare('DELETE FROM main.ward_history WHERE flow_id=? AND cwd_key=?').run(id, cwdKey)
  db.prepare('DELETE FROM main.blocks WHERE flow_id=? AND cwd_key=?').run(id, cwdKey)
}

/**
 * 存一条命令的原始输出。
 *
 * 分段写（每段约 4KB）：一是单行 SQLite 字符串不宜过大，二是界面按段懒加载时
 * 不必一次把 256KB 全搬进浏览器。整条命令一个事务——写到一半失败还留下半截输出，
 * 事后读出来就是被腰斩的日志，比没有更坏。
 */
export function appendStoredOutput(cwd, record) {
  const cwdKey = cwdKeyOf(cwd)
  withDatabase(true, (db) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      // 同一个 (流程, 输出 id) 只该有一份：重写时先清掉旧的，免得两遍段号交错拼出乱码。
      db.prepare('DELETE FROM audit_output WHERE cwd_key=? AND flow_id=? AND id=?').run(cwdKey, record.flowId, record.id)
      const insert = db.prepare(
        'INSERT INTO audit_output(cwd, cwd_key, flow_id, id, chunk, text, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      record.chunks.forEach((text, index) => {
        insert.run(cwd, cwdKey, record.flowId, record.id, index + 1, text, record.at)
      })
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  })
}

/** 读回一条命令的原始输出；没存过返回 null。 */
export function readStoredOutput(cwd, flowId, id) {
  const cwdKey = cwdKeyOf(cwd)
  return withDatabase(false, (db) => {
    const rows = db.prepare(
      'SELECT chunk, text, at FROM audit_output WHERE cwd_key=? AND flow_id=? AND id=? ORDER BY chunk',
    ).all(cwdKey, flowId, id)
    if (!rows.length) return null
    return { id, flowId, chunks: rows.length, text: rows.map((row) => row.text).join(''), at: rows[0].at }
  }) ?? null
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
