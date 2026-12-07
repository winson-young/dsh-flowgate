/**
 * 另一个宿主：一个真正独立的 Node 进程，拿着自己的快照写同一个库。
 *
 * 为什么必须跨进程：SQLite 的写锁是进程之间的东西。同一个进程里用
 * `UPDATE flows SET revision = revision + 1` 伪造「别人写过」，测的是对账算式，
 * 测不到「两个进程同时 BEGIN IMMEDIATE 时，到底谁等谁、等多久、什么时候认输」。
 *
 * 用法：node another-host.mjs '<JSON>'
 *   { action: 'save' | 'hold' | 'delete',
 *     cwd, id, title?, revision?, holdMs?, ready, go, locked? }
 *
 * 约定：
 *   - 动作开始前先写 ready 文件；随后同步等到 go 文件出现才动手。
 *     父进程靠这两个文件让两个子进程在同一毫秒量级内撞上去，不用 sleep 赌时序。
 *   - 结果只往 stdout 打一行：RESULT <JSON>。父进程按前缀取，不会被警告行串味。
 *   - 退出码永远是 0：失败也是一种结果，由父进程断言，不该让 spawn 报错。
 */
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { readSnapshot } from '../../lib/snapshot.js'
import { saveFlow, storeRoot } from '../../lib/sqlite-store.js'
import { deleteCleanupSnapshots, listCleanupSnapshots } from '../../lib/store.js'

const config = JSON.parse(process.argv[2] ?? '{}')

/** 同步睡眠：这里不许用 await 让出事件循环，栅栏必须卡在同一个点上。 */
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

function waitForGo(file) {
  const deadline = Date.now() + 15000
  while (!existsSync(file)) {
    if (Date.now() > deadline) throw new Error('等不到放行信号：' + file)
    nap(2)
  }
}

/** 写盘：拿着父进程指定的版本号去撞，撞不上就如实报告撞成了什么。 */
function runSave() {
  const flow = readSnapshot(config.cwd, config.id)
  if (!flow) throw new Error('库里读不到这条流程：' + config.id)
  if (typeof config.revision === 'number') flow.storageRevision = config.revision
  const next = structuredClone(flow)
  next.title = config.title ?? flow.title
  const startedAt = Date.now()
  saveFlow(flow, next, [])
  return { revision: next.storageRevision, elapsed: Date.now() - startedAt, title: next.title }
}

/** 持锁：真拿到写锁之后才通知父进程，然后按毫秒数卡住不放。 */
function runHold() {
  const db = new DatabaseSync(join(storeRoot(), 'flowgate.sqlite'))
  db.exec('PRAGMA busy_timeout=5000')
  db.exec('BEGIN IMMEDIATE')
  writeFileSync(config.locked, '1')
  nap(config.holdMs ?? 0)
  db.exec('COMMIT')
  db.close()
  return { held: config.holdMs ?? 0 }
}

/** 新建：库里本来没有这条，直接落一行新的。 */
function runCreate() {
  const next = structuredClone(config.flow)
  delete next.storageRevision
  const startedAt = Date.now()
  saveFlow(null, next, [])
  return { revision: next.storageRevision, elapsed: Date.now() - startedAt }
}

/**
 * 删除：按工作台的真实顺序走——先在列表里看到这条（拿到身份），用户点删除，
 * 这时才按当初那份身份去删。
 *
 * listFirst 把这两步拆开并卡在中间：中间那段时间正是「用户在确认框上停留的几秒」，
 * 也是另一个窗口改这条流程的窗口。不拆开的话，重新扫描会把刚写进去的新版本当成
 * 现状，CAS 永远对得上，那条拒绝分支就永远走不到。
 */
function runDelete() {
  const pick = () => {
    const { entries } = listCleanupSnapshots(config.cwd)
    return entries.find((item) => item.flow.id === config.id) ?? null
  }
  let entry = pick()
  if (!entry) return { deleted: 0, missing: true }
  if (config.listFirst) {
    // 先告诉父进程「我已经看到这条了」，然后等它放行——这中间别人可以改。
    writeFileSync(config.listed, JSON.stringify({ revision: entry.identity.revision }))
    waitForGo(config.goAfterList)
  }
  return { deleted: deleteCleanupSnapshots(config.cwd, [entry]), revision: entry.identity.revision }
}

let payload
try {
  writeFileSync(config.ready, '1')
  // listFirst 的删除自己控制放行点（它要先把身份拿到手），其余动作在这里等。
  if (!config.listFirst) waitForGo(config.go)
  const action = config.action === 'hold' ? runHold
    : config.action === 'delete' ? runDelete
    : config.action === 'create' ? runCreate
    : runSave
  payload = { ok: true, ...action() }
} catch (error) {
  payload = {
    ok: false,
    code: typeof error?.code === 'string' ? error.code : null,
    message: String(error?.message ?? error).slice(0, 300),
  }
}
process.stdout.write('RESULT ' + JSON.stringify(payload) + '\n')
