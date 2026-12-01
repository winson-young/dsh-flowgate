import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { persist } from '../lib/write.js'
import { hubFlows } from '../lib/hub.js'
import { dataRoot } from '../lib/store.js'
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
      S3: { status: 'passed' }, S4: { status: 'running' },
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

const diskSnapshot = (flow) => readSnapshots(flow.cwd).find(({ id }) => id === flow.id)
const diskFinished = (flow) => diskSnapshot(flow).finished
const diskExists = (flow) => Boolean(diskSnapshot(flow))
const hubFinished = (service, cwd, id) => hubFlows(service, cwd).find((item) => item.id === id)?.finished ?? null

/** 让已初始化数据库的下一次快照写入失败，同时保留读能力。 */
function breakWrites(cwd) {
  const db = new DatabaseSync(join(dataRoot(cwd), 'flowgate.sqlite'))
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
  assert.ok(diskSnapshot(flow).storageRevision > 0, '写成功后应有数据库记录版本')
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

// ---------------------------------------------------------------------------

if (failures.length) {
  console.log('\n失败 ' + failures.length + ' 项：')
  for (const item of failures) console.log('  - ' + item.name + '\n    ' + (item.error?.stack ?? item.error))
  process.exitCode = 1
} else {
  console.log('\n全部通过：' + passed + ' 项')
}
