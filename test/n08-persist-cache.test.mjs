import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyBestEffort } from '../lib/write.js'
import { EVENT } from '../lib/events.js'
import { hubFlows } from '../lib/hub.js'
import { Worker } from 'node:worker_threads'
import { storeRoot } from '../lib/store.js'
import { readSnapshots } from '../lib/snapshot.js'

// ---------------------------------------------------------------------------
// N08：写盘失败之后，左侧栏的历史列表不能把「没落盘的内存状态」当成磁盘摘要。
//
// Hub 的历史摘要只能反映已提交的数据库记录。
// 事务失败时旧 revision 与快照内容一起保留，当前服务仍可用内存覆盖展示。
//
// 这里只用真实的 persist / hubFlows，不搭宿主：判定发生在写入层与列表层，
// 与门禁、阶段都无关。六条用例对应报告里的六种情形。
// ---------------------------------------------------------------------------

let passed = 0
const failures = []

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log('  ok   ' + name)
  } catch (error) {
    failures.push({ name, error })
    console.log('  FAIL ' + name + '\n       ' + (error?.message ?? error))
  }
}

/** 每个用例一个独立工作区：hub 的读盘缓存按 cwd 分桶，共用会互相串味。 */
function freshCwd(label) {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-n08-' + label + '-'))
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** 最小服务桩：hubFlows 只用到 flows / gates / get / recordLoadProblems。 */
function fakeService(flows = new Map()) {
  return {
    flows,
    gates: { has: () => false, kindOf: () => null },
    get: () => undefined,
    recordLoadProblems: () => {},
  }
}

function makeFlow(cwd, id, overrides = {}) {
  const now = new Date().toISOString()
  return {
    id, cwd, sessionId: 'sess-' + id, title: 'N08 ' + id, brief: '写盘失败后的列表一致性',
    preset: 'fast', stage: 'S4',
    stages: {
      S1: { status: 'passed' }, S2: { status: 'passed' },
      S3: { status: 'passed', reviewOverrides: null }, S4: { status: 'running' },
    },
    finished: false, cancelled: false,
    createdAt: now, updatedAt: now, events: [], rollbacks: {},
    ...overrides,
  }
}

/**
 * 先让列表读过一次盘：缓存桶只有在「看过列表」之后才存在，
 * 没建立缓存就制造写失败，等于绕开这条链路去验证它（反向验证会全绿）。
 */
const primeHub = (cwd) => hubFlows(fakeService(), cwd)

/**
 * 测试里的「尽力落盘」。
 *
 * 生产代码已经不再有这种调用（写盘失败必须抛错并暂停），但这套用例验证的恰恰是
 * 「失败之后列表与磁盘还对不对」——所以这里必须允许失败，并把 persistError 留在流程上。
 */
const persist = (flow) => applyBestEffort(flow, null, 'N08：验证写盘失败之后的列表与磁盘一致性')

/** 库里这条记录的版本号：写成功的唯一凭据。 */
const storedRevision = (cwd, id) => {
  const db = new DatabaseSync(join(storeRoot(), 'flowgate.sqlite'))
  try { return db.prepare('SELECT revision FROM main.flows WHERE id=?').get(id)?.revision ?? 0 } finally { db.close() }
}
const diskSnapshot = (flow) => readSnapshots(flow.cwd).find(({ id }) => id === flow.id)
const diskFinished = (flow) => diskSnapshot(flow).finished
const diskExists = (flow) => Boolean(diskSnapshot(flow))
const hubFinished = (service, cwd, id) => hubFlows(service, cwd).find((item) => item.id === id)?.finished ?? null

/** 让已初始化数据库的下一次快照写入失败，同时保留读能力。 */
function breakWrites(cwd) {
  const db = new DatabaseSync(join(storeRoot(), 'flowgate.sqlite'))
  db.exec("CREATE TRIGGER block_flow_write BEFORE INSERT ON flows BEGIN SELECT RAISE(ABORT, 'flow write blocked'); END")
  return () => {
    db.exec('DROP TRIGGER block_flow_write')
    db.close()
  }
}
// ---------------------------------------------------------------------------

await check('写盘成功：Hub 摘要与磁盘一致', async () => {
  const cwd = freshCwd('ok')
  const flow = makeFlow(cwd, 'flow-ok')
  persist(flow)
  assert.equal(flow.persistError, null, '正常写盘不该留下 persistError：' + JSON.stringify(flow.persistError))
  assert.equal(diskFinished(flow), false)
  assert.equal(hubFinished(fakeService(), cwd, flow.id), false)
  assert.ok(storedRevision(cwd, flow.id) > 0, '写成功后库里应有这条记录')
})

await check('另一个宿主抢先写过：这一写被拦下，库里仍是别人那一版', async () => {
  const cwd = freshCwd('conflict')
  const flow = makeFlow(cwd, 'flow-conflict')
  persist(flow)
  assert.equal(flow.persistError, null)
  const mine = storedRevision(cwd, flow.id)
  // 另一个宿主在同一个库上写了一次：库里的版本号往前走了，内存这份却还停在 mine。
  const db = new DatabaseSync(join(storeRoot(), 'flowgate.sqlite'))
  try {
    db.prepare('UPDATE flows SET revision = revision + 1 WHERE id=?').run(flow.id)
  } finally { db.close() }
  applyBestEffort(flow, (next) => { next.title = '我这边的改动' }, 'N08：验证并发冲突被拦下')
  // 被拦下时抛的是 storage-conflict，不是 storage-busy：它不该被当成「等一下能过」
  // 去重试——重试多少次都会撞同一版。也不该被当成写坏数据，因为盘好好的。
  assert.ok(flow.persistError, '必须当场拒绝，而不是把别人的改动盖掉')
  assert.equal(flow.persistError.code, 'storage-conflict')
  assert.match(flow.persistError.message, /另一个宿主更新/)
  assert.equal(flow.title, 'N08 flow-conflict', '被拦下的改动不能渗进内存')
  assert.equal(flow.storageRevision, mine, '内存这份的版本号仍停在它读到的那一版')
  assert.equal(storedRevision(cwd, flow.id), mine + 1, '被拦下的一次不能动库里的版本号')
  assert.equal(diskSnapshot(flow).title, 'N08 flow-conflict', '库里那份标题不能被我这一版盖掉')
})

await check('写盘失败但旧快照还在：空内存服务的列表必须反映磁盘，连查两次都一样', async () => {
  const cwd = freshCwd('fail')
  const flow = makeFlow(cwd, 'flow-fail')
  persist(flow)
  const before = diskSnapshot(flow)

  assert.equal(primeHub(cwd).find((item) => item.id === flow.id)?.finished, false, '列表先读到的是磁盘状态')

  flow.finished = true
  const restore = breakWrites(cwd)
  try {
    persist(flow)
    assert.ok(flow.persistError, '写盘失败必须登记进快照：' + JSON.stringify(flow.persistError))
    assert.equal(diskFinished(flow), false, '写盘失败时磁盘应当还是旧快照')
    assert.deepEqual(diskSnapshot(flow), before, '失败的写不应改动快照或记录版本')

    const service = fakeService()
    assert.equal(hubFinished(service, cwd, flow.id), false, '没有内存覆盖时必须读盘')
    assert.equal(hubFinished(service, cwd, flow.id), false, '重复查询仍然应反映已提交的旧版本')
  } finally {
    restore()
  }
})

await check('首次写盘就失败：列表里不能凭空多出一条从未落盘的摘要', async () => {
  const cwd = freshCwd('first')
  const flow = makeFlow(cwd, 'flow-first', { finished: true })
  persist(makeFlow(cwd, 'flow-seed'))
  assert.deepEqual(primeHub(cwd).map(({ id }) => id), ['flow-seed'])
  const restore = breakWrites(cwd)
  try {
    persist(flow)
    assert.ok(flow.persistError, '写盘失败必须登记：' + JSON.stringify(flow.persistError))
    assert.equal(diskExists(flow), false, '盘上不该有这份快照')
    assert.equal(hubFinished(fakeService(), cwd, flow.id), null, '盘上没有的文件不能出现在列表里')
  } finally {
    restore()
  }
})

await check('快照超限不写盘：列表同样不能显示那份只在内存里的状态', async () => {
  const cwd = freshCwd('oversize')
  const flow = makeFlow(cwd, 'flow-big')
  persist(flow)
  assert.equal(primeHub(cwd).find((item) => item.id === flow.id)?.finished, false, '列表先读到的是磁盘状态')

  flow.finished = true
  // 裁无可裁：events 之外没有可裁的东西，于是这一份不会落盘。
  flow.blob = 'x'.repeat(9 * 1024 * 1024)
  persist(flow)
  assert.equal(flow.persistProblem?.kind, 'oversize', '应当登记成超限：' + JSON.stringify(flow.persistProblem))
  assert.equal(diskFinished(flow), false, '超限时磁盘应当还是旧快照')
  assert.equal(hubFinished(fakeService(), cwd, flow.id), false, '没有落盘就不能显示成已完成')
})

await check('当前服务还持有该流程：以内存为准（写盘失败也要看得见最新进度）', async () => {
  const cwd = freshCwd('live')
  const flow = makeFlow(cwd, 'flow-live')
  persist(flow)

  flow.finished = true
  const restore = breakWrites(cwd)
  try {
    persist(flow)
    const service = fakeService(new Map([[flow.id, flow]]))
    assert.equal(hubFinished(service, cwd, flow.id), true, '内存覆盖是有意的：落盘失败不回滚状态机')
    assert.equal(diskFinished(flow), false)
  } finally {
    restore()
  }
})

await check('写盘恢复后：列表立刻跟上真实磁盘，不留旧缓存', async () => {
  const cwd = freshCwd('recover')
  const flow = makeFlow(cwd, 'flow-recover')
  persist(flow)

  assert.equal(primeHub(cwd).find((item) => item.id === flow.id)?.finished, false, '列表先读到的是磁盘状态')

  flow.finished = true
  const restore = breakWrites(cwd)
  try {
    persist(flow)
    assert.equal(hubFinished(fakeService(), cwd, flow.id), false)
  } finally {
    restore()
  }
  persist(flow)
  assert.equal(flow.persistError, null, '恢复后不该残留 persistError：' + JSON.stringify(flow.persistError))
  assert.equal(diskFinished(flow), true)
  assert.equal(hubFinished(fakeService(), cwd, flow.id), true, '成功写盘之后列表必须立刻反映新状态')
})

// 上面几条用的都是 persist(flow) 这个不传 mutate 的写法——它失败时本来就没东西可改，
// 测不到「尽力写盘」真正的风险：mutate 拿到的是克隆，改它不该影响内存里的那份。
// 真实调用点（冷恢复补记门禁、门禁被拒的账、子代理结果）都传了回调，所以这一层要单独钉。
await check('带改动的尽力写盘失败：克隆里的改动不能渗进内存，也不留下那条事件', async () => {
  const cwd = freshCwd('mutate')
  const flow = makeFlow(cwd, 'flow-mutate')
  persist(flow)
  const before = {
    finished: flow.finished, title: flow.title,
    s4: flow.stages.S4.status, events: flow.events.length,
  }

  const restore = breakWrites(cwd)
  try {
    applyBestEffort(flow, (next, emit) => {
      next.finished = true
      next.title = '不该留下的标题'
      next.stages.S4.status = 'passed'
      emit({ event: EVENT.flow_finished, detail: { by: 'n08' } })
    }, 'N08：验证尽力写盘失败时内存不被半截改动污染')

    assert.ok(flow.persistError, '写盘失败必须登记：' + JSON.stringify(flow.persistError))
    assert.equal(flow.finished, before.finished, '写盘失败时 finished 不能留在内存里')
    assert.equal(flow.title, before.title, 'mutate 改过的标题不能渗进内存')
    assert.equal(flow.stages.S4.status, before.s4, 'mutate 改过的阶段状态不能渗进内存')
    assert.equal(flow.events.length, before.events, '失败那次 emit 的事件不该留下')
    assert.equal(diskFinished(flow), false, '盘上也必须还是旧状态')
  } finally {
    restore()
  }
  persist(flow)
  assert.equal(flow.persistError, null, '恢复后不该残留 persistError：' + JSON.stringify(flow.persistError))
})

// ---------------------------------------------------------------------------
// 0c-1：等锁与重试。
//
// 这几条必须用真连接持锁：SQLite 的忙错误只在另一个连接真的持有写锁时出现，
// 用触发器伪造的报错不会走 busy handler，测不到「等一会儿就过去了」。
// 用 worker 而不是子进程：worker 与主线程共享内存，能精确等到「锁已拿到」再放行主线程，
// 而主线程在 saveFlow 里是同步阻塞的——这期间只有独立线程还能把锁放开。
// ---------------------------------------------------------------------------

const LOCK_HOLDER = `
import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync(workerData.file)
db.exec('BEGIN IMMEDIATE')
Atomics.store(workerData.signal, 0, 1)
Atomics.notify(workerData.signal, 0)
Atomics.wait(workerData.signal, 1, 0, workerData.holdMs)
db.exec('COMMIT')
db.close()
parentPort.postMessage('released')
`

/** 起一个 worker 拿住写锁 holdMs 毫秒；返回的 Promise 在它退出时兑现。 */
function holdLock(holdMs) {
  const signal = new Int32Array(new SharedArrayBuffer(8))
  const worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(LOCK_HOLDER)), {
    workerData: { file: join(storeRoot(), 'flowgate.sqlite'), signal, holdMs },
  })
  const done = new Promise((resolve) => {
    worker.once('error', resolve)
    worker.once('exit', resolve)
  })
  // 同步等到锁真的到手再返回：否则主线程先跑 saveFlow，测的就不是等锁了。
  Atomics.wait(signal, 0, 0, 5000)
  return done
}

await check('锁被占住但很快放开：等到就成过去，不留 persistError', async () => {
  const cwd = freshCwd('busy-short')
  const flow = makeFlow(cwd, 'flow-busy-short')
  persist(flow)
  flow.title = '占锁期间改的标题'
  const done = holdLock(400)
  try {
    persist(flow)
    assert.equal(flow.persistError, null, '等到锁就不该登记失败：' + JSON.stringify(flow.persistError))
    assert.equal(diskSnapshot(flow).title, '占锁期间改的标题', '写成功之后磁盘必须跟上')
  } finally {
    await done
  }
})

await check('第一次没抢到、第二次抢到：重试窗口内成过去', async () => {
  const cwd = freshCwd('busy-retry')
  const flow = makeFlow(cwd, 'flow-busy-retry')
  persist(flow)
  flow.title = '第二次抢到的标题'
  // 1150ms 刚好越过第一次 busy_timeout（1000）又落在总预算（1200）之内：
  // 没有重试的话这一条必然失败，所以它证明的是重试本身。
  const done = holdLock(1150)
  try {
    persist(flow)
    assert.equal(flow.persistError, null, '重试应当救回来：' + JSON.stringify(flow.persistError))
    assert.equal(diskSnapshot(flow).title, '第二次抢到的标题')
  } finally {
    await done
  }
})

await check('锁一直被占：抛 storage-busy，耗时不超过界面轮询一个来回', async () => {
  const cwd = freshCwd('busy-long')
  const flow = makeFlow(cwd, 'flow-busy-long')
  persist(flow)
  flow.finished = true
  const done = holdLock(3000)
  const startedAt = Date.now()
  try {
    persist(flow)
    const elapsed = Date.now() - startedAt
    assert.equal(flow.persistError?.code, 'storage-busy', '应当登记成忙：' + JSON.stringify(flow.persistError))
    assert.ok(elapsed >= 1000, '至少等满一次 busy_timeout：' + elapsed)
    assert.ok(elapsed < 2000, '不能把宿主按住两秒以上：' + elapsed)
    assert.equal(diskFinished(flow), false, '没写进去就不能显示成已完成')
  } finally {
    await done
  }
})

// ---------------------------------------------------------------------------

if (failures.length) {
  console.log('\n失败 ' + failures.length + ' 项：')
  for (const item of failures) console.log('  - ' + item.name + '\n    ' + (item.error?.stack ?? item.error))
  process.exitCode = 1
} else {
  console.log('\n全部通过：' + passed + ' 项')
}
