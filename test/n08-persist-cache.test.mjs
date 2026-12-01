import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { persist } from '../lib/write.js'
import { hubFlows } from '../lib/hub.js'
import { dataRoot, fileSignature, flowFile } from '../lib/store.js'

// ---------------------------------------------------------------------------
// N08：写盘失败之后，左侧栏的历史列表不能把「没落盘的内存状态」当成磁盘摘要。
//
// 这条链路是跨模块的：persist() 落盘 → notePersisted() 通知 → hub 的读盘缓存。
// 通知一旦不受写盘结果约束，缓存就会用上一份快照的签名认领新内容，
// 此后签名不变、列表永远跳过读盘，于是一份从未落盘的 finished=true 一直显示在列表里，
// 而冷恢复读出来的仍是 finished=false（G51）。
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
  mkdirSync(dir, { recursive: true })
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

const diskFinished = (flow) => JSON.parse(readFileSync(flowFile(flow.cwd, flow.id), 'utf8')).finished
const diskExists = (flow) => {
  try { return JSON.parse(readFileSync(flowFile(flow.cwd, flow.id), 'utf8')).id === flow.id } catch { return false }
}
const hubFinished = (service, cwd, id) => hubFlows(service, cwd).find((item) => item.id === id)?.finished ?? null

/** 让下一次写盘必然失败：把草稿箱目录换成同名文件（原子写建不出 tmp/）。 */
function breakWrites(cwd) {
  const draft = join(dataRoot(cwd), 'flows', 'tmp')
  rmSync(draft, { recursive: true, force: true })
  writeFileSync(draft, 'not a directory')
  return () => rmSync(draft, { force: true })
}

// ---------------------------------------------------------------------------

await check('写盘成功：Hub 摘要与磁盘一致', async () => {
  const cwd = freshCwd('ok')
  const flow = makeFlow(cwd, 'flow-ok')
  persist(flow)
  assert.equal(flow.persistError, null, '正常写盘不该留下 persistError：' + JSON.stringify(flow.persistError))
  assert.equal(diskFinished(flow), false)
  assert.equal(hubFinished(fakeService(), cwd, flow.id), false)
  assert.ok(fileSignature(flowFile(cwd, flow.id)), '写成功后应当有磁盘签名')
})

await check('写盘失败但旧快照还在：空内存服务的列表必须反映磁盘，连查两次都一样', async () => {
  const cwd = freshCwd('fail')
  const flow = makeFlow(cwd, 'flow-fail')
  persist(flow)
  const before = fileSignature(flowFile(cwd, flow.id))

  assert.equal(primeHub(cwd).find((item) => item.id === flow.id)?.finished, false, '列表先读到的是磁盘状态')

  flow.finished = true
  const restore = breakWrites(cwd)
  try {
    persist(flow)
    assert.ok(flow.persistError, '写盘失败必须登记进快照：' + JSON.stringify(flow.persistError))
    assert.equal(diskFinished(flow), false, '写盘失败时磁盘应当还是旧快照')
    assert.equal(fileSignature(flowFile(cwd, flow.id)), before, '失败的写不该改动磁盘签名')

    const service = fakeService()
    assert.equal(hubFinished(service, cwd, flow.id), false, '没有内存覆盖时必须读盘')
    assert.equal(hubFinished(service, cwd, flow.id), false, '第二次查询不能改口：缓存已按旧签名认领未落盘状态')
  } finally {
    restore()
  }
})

await check('首次写盘就失败：列表里不能凭空多出一条从未落盘的摘要', async () => {
  const cwd = freshCwd('first')
  const flow = makeFlow(cwd, 'flow-first', { finished: true })
  mkdirSync(join(dataRoot(cwd), 'flows'), { recursive: true })
  assert.deepEqual(primeHub(cwd), [], '列表先读到的是空目录')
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
