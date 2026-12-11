import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { FLOW_SNAPSHOT_VERSION, readSnapshot } from '../lib/snapshot.js'
import { saveFlow, storeRoot } from '../lib/sqlite-store.js'

// ---------------------------------------------------------------------------
// 并发：两个真进程同时写同一个库。
//
// 为什么不能只留 N08 里那条：那里用 `UPDATE flows SET revision = revision + 1`
// 在同一个进程里把版本号做旧，等于出题人按答案写题面——它证明「对账算式算得对」，
// 证明不了「两个进程同时 BEGIN IMMEDIATE 时，谁等谁、等多久、什么时候认输」。
// SQLite 的写锁与 busy handler 是跨进程的东西，只有真起进程才走得到。
//
// 每条用例都靠两个栅栏文件对齐：子进程先写 ready，父进程等到全部 ready 才写 go。
// 不用 sleep 赌时序——赌输的那一次会变成「有时绿有时红」，比没有测试更糟。
// ---------------------------------------------------------------------------

const HERE = dirname(fileURLToPath(import.meta.url))
const HELPER = join(HERE, 'helpers/another-host.mjs')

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

/** 每个用例一个独立工作区；库由 node-test.mjs 注入的 DSH_FLOWGATE_HOME 隔离。 */
function freshCwd(label) {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-conc-' + label + '-'))
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** 栅栏文件放在工作区之外：它们不是流程数据，别混进 cwd 的统计里。 */
function fence(label) {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-conc-fence-' + label + '-'))
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }))
  return {
    ready: join(dir, 'ready'),
    go: join(dir, 'go'),
    locked: join(dir, 'locked'),
    other: (name) => join(dir, name),
  }
}

function makeFlow(cwd, id, overrides = {}) {
  const now = new Date().toISOString()
  return {
    // 代数必须是当前代：读侧只认当前代，写一条没有版本号的行等于写出一条谁都读不回来的数据（G72）。
    schemaVersion: FLOW_SNAPSHOT_VERSION,
    id, cwd, sessionId: 'sess-' + id, title: '并发 ' + id, brief: '两个进程同时写同一个库',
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

/** 起一个真子进程；结果只认它打出的 RESULT 行。 */
function launch(config) {
  const child = spawn(process.execPath, [HELPER, JSON.stringify(config)], { stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  let err = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk) => { out += chunk })
  child.stderr.on('data', (chunk) => { err += chunk })
  const done = new Promise((resolve) => {
    child.once('close', (code) => {
      const line = out.split('\n').find((item) => item.startsWith('RESULT '))
      resolve({ code, stderr: err, result: line ? JSON.parse(line.slice('RESULT '.length)) : null })
    })
  })
  return { done }
}

async function waitFile(file, timeout = 15000) {
  const deadline = Date.now() + timeout
  while (!existsSync(file)) {
    if (Date.now() > deadline) throw new Error('等不到栅栏文件：' + file)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/** 两个（或更多）子进程都就位之后，同一瞬间放行。 */
async function releaseAll(fences, goFile) {
  await Promise.all(fences.map((item) => waitFile(item.ready)))
  writeFileSync(goFile, '1')
}

function withDb(fn) {
  const db = new DatabaseSync(join(storeRoot(), 'flowgate.sqlite'))
  try { return fn(db) } finally { db.close() }
}

const storedRow = (id) => withDb((db) => db.prepare('SELECT revision FROM main.flows WHERE id=?').get(id) ?? null)
const auditCount = (id) => withDb((db) => db.prepare('SELECT COUNT(*) AS n FROM main.audit WHERE flow_id=?').get(id)?.n ?? 0)

/**
 * 父进程先落一条基线快照，返回它写进库的版本号。
 *
 * 带一条审计事件：删除是连坐的（行、审计、原始输出、凭据历史一起进坟墓），
 * 不带事件的话「删干净了没有」这条断言永远为真，等于没测。
 */
function seed(cwd, id, overrides = {}) {
  const flow = makeFlow(cwd, id, overrides)
  saveFlow(null, flow, [{ at: new Date().toISOString(), event: 'flow.created', detail: { id } }])
  return flow.storageRevision
}

// ---------------------------------------------------------------------------

await check('两个进程拿着同一版本同时写：恰好一个成功，另一个被指认落后', async () => {
  const cwd = freshCwd('double')
  const id = 'flow-double'
  const base = seed(cwd, id)
  const f = fence('double')
  const go = f.other('go')
  const a = launch({ action: 'save', cwd, id, title: 'A 写的标题', revision: base, ready: f.other('ready-a'), go })
  const b = launch({ action: 'save', cwd, id, title: 'B 写的标题', revision: base, ready: f.other('ready-b'), go })
  await Promise.all([waitFile(f.other('ready-a')), waitFile(f.other('ready-b'))])
  writeFileSync(go, '1')
  const [ra, rb] = await Promise.all([a.done, b.done])
  assert.ok(ra.result, 'A 没有交出结果：' + ra.stderr.slice(0, 400))
  assert.ok(rb.result, 'B 没有交出结果：' + rb.stderr.slice(0, 400))
  const winners = [ra.result, rb.result].filter((item) => item.ok)
  const losers = [ra.result, rb.result].filter((item) => !item.ok)
  assert.equal(winners.length, 1, '必须恰好一个写成功：' + JSON.stringify([ra.result, rb.result]))
  assert.equal(losers.length, 1, '另一个必须被拦下：' + JSON.stringify([ra.result, rb.result]))
  assert.equal(losers[0].code, 'storage-conflict', '拦下它的应当是版本冲突，不是别的错：' + JSON.stringify(losers[0]))
  assert.match(losers[0].message, /另一个宿主更新/, '文案要说清是谁落后了：' + losers[0].message)
  assert.equal(winners[0].revision, base + 1, '版本号只能往前走一格：' + winners[0].revision)
  const row = storedRow(id)
  assert.equal(row.revision, base + 1, '库里只能有成功那一次的版本：' + JSON.stringify(row))
  const disk = readSnapshot(cwd, id)
  assert.equal(disk.title, winners[0].title, '库里存的必须是赢家写的内容，不能是输家盖上去的：' + disk.title)
})

await check('锁被另一个进程占着但很快放开：写盘等到就过，不报忙', async () => {
  const cwd = freshCwd('wait')
  const id = 'flow-wait'
  const base = seed(cwd, id)
  const f = fence('wait')
  const holder = launch({ action: 'hold', holdMs: 1150, ready: f.ready, go: f.other('go-hold'), locked: f.locked })
  await waitFile(f.ready)
  writeFileSync(f.other('go-hold'), '1')
  await waitFile(f.locked)
  const startedAt = Date.now()
  const writer = launch({ action: 'save', cwd, id, title: '等锁之后写进去的标题', revision: base, ready: f.other('ready-w'), go: f.other('go-w') })
  await waitFile(f.other('ready-w'))
  writeFileSync(f.other('go-w'), '1')
  const [rw, rh] = await Promise.all([writer.done, holder.done])
  const elapsed = Date.now() - startedAt
  assert.ok(rh.result?.ok, '持锁进程自己也该正常收尾：' + JSON.stringify(rh.result) + ' ' + rh.stderr.slice(0, 300))
  assert.ok(rw.result?.ok, '1150ms 的占锁应当被重试救回来：' + JSON.stringify(rw.result))
  assert.ok(elapsed >= 1000, '必须真的等过第一次 busy_timeout，否则测的不是等锁：' + elapsed)
  assert.equal(storedRow(id).revision, base + 1)
  assert.equal(readSnapshot(cwd, id).title, '等锁之后写进去的标题')
})

await check('锁一直被另一个进程占着：认输报忙，且不把宿主按太久', async () => {
  const cwd = freshCwd('busy')
  const id = 'flow-busy'
  const base = seed(cwd, id)
  const f = fence('busy')
  const holder = launch({ action: 'hold', holdMs: 4000, ready: f.ready, go: f.other('go-hold'), locked: f.locked })
  await waitFile(f.ready)
  writeFileSync(f.other('go-hold'), '1')
  await waitFile(f.locked)
  const startedAt = Date.now()
  const writer = launch({ action: 'save', cwd, id, title: '这一写应该写不进去', revision: base, ready: f.other('ready-w'), go: f.other('go-w') })
  await waitFile(f.other('ready-w'))
  writeFileSync(f.other('go-w'), '1')
  const rw = await writer.done
  const elapsed = Date.now() - startedAt
  assert.equal(rw.result?.ok, false, '锁一直被占时必须认输：' + JSON.stringify(rw.result))
  assert.equal(rw.result.code, 'storage-busy', '认输的码应当是忙：' + JSON.stringify(rw.result))
  assert.ok(elapsed >= 1000, '至少等满一次 busy_timeout：' + elapsed)
  assert.ok(elapsed < 3000, '不能把宿主按住三秒以上：' + elapsed)
  assert.equal(storedRow(id).revision, base, '没写进去就不能留下新版本')
  assert.equal(readSnapshot(cwd, id).title, '并发 ' + id, '库里仍是原来那一版')
  await holder.done
})

// 删除的 CAS 窗口由「用户在确认框上停留」撑开：工作台先列出这条（拿到身份），
// 用户点删除之前，另一个窗口完全可能改它。所以这里把两步拆开、卡在中间放行写盘——
// 不拆开的话重新扫描会把刚写进去的版本当成现状，CAS 永远对得上，拒绝分支永远走不到。
await check('列表看到之后、点删除之前被改过：删除拒绝，行与流水一个都不动', async () => {
  const cwd = freshCwd('race-changed')
  const id = 'flow-race-changed'
  const base = seed(cwd, id, { finished: true, stage: 'S4' })
  const f = fence('race-changed')
  const listed = f.other('listed')
  const remover = launch({
    action: 'delete', cwd, id, listFirst: true,
    ready: f.other('ready-d'), listed, goAfterList: f.other('go-d'),
  })
  await waitFile(listed)
  // 窗口里另一个宿主写了一次：库里的版本往前走了，删除手上还是列出来时那一版。
  const writer = launch({ action: 'save', cwd, id, title: '用户在确认框上停留时改的标题', revision: base, ready: f.other('ready-w'), go: f.other('go-w') })
  await waitFile(f.other('ready-w'))
  writeFileSync(f.other('go-w'), '1')
  const rw = await writer.done
  assert.ok(rw.result?.ok, '窗口里的那次写应当成功：' + JSON.stringify(rw.result))
  // 现在才点删除。
  writeFileSync(f.other('go-d'), '1')
  const rd = await remover.done
  assert.ok(rd.result, '删侧没有交出结果：' + rd.stderr.slice(0, 400))
  assert.equal(rd.result.ok, false, '确认之后被改过就必须删不掉：' + JSON.stringify(rd.result))
  assert.match(rd.result.message, /确认清理后发生变化/, '要说清是被改动过，而不是别的错：' + rd.result.message)
  const row = storedRow(id)
  assert.ok(row, '删不掉的时候行必须还在')
  assert.equal(row.revision, base + 1, '行还是写盘之后那一版：' + JSON.stringify(row))
  assert.equal(auditCount(id), 1, '拒绝删除时审计流水一个都不能少')
  assert.equal(readSnapshot(cwd, id).title, '用户在确认框上停留时改的标题', '内容也应当是刚写进去的那一版')
})

await check('列表看到之后没人动过：删除连坐清干净，行、流水、原始输出一起没了', async () => {
  const cwd = freshCwd('race-clean')
  const id = 'flow-race-clean'
  seed(cwd, id, { finished: true, stage: 'S4' })
  const f = fence('race-clean')
  const listed = f.other('listed')
  const remover = launch({
    action: 'delete', cwd, id, listFirst: true,
    ready: f.other('ready-d'), listed, goAfterList: f.other('go-d'),
  })
  await waitFile(listed)
  writeFileSync(f.other('go-d'), '1')
  const rd = await remover.done
  assert.ok(rd.result?.ok, '没人动过就该删得掉：' + JSON.stringify(rd.result))
  assert.equal(rd.result.deleted, 1, '删掉的条数应当是 1：' + JSON.stringify(rd.result))
  assert.equal(storedRow(id), null, '行必须没了')
  assert.equal(auditCount(id), 0, '审计流水必须跟着走')
  assert.equal(readSnapshot(cwd, id), null, '库里读不出这条流程')
})

await check('两个进程同时各建一条新流程：都落库，互不覆盖', async () => {
  const cwd = freshCwd('create')
  const f = fence('create')
  const go = f.other('go')
  const one = launch({ action: 'create', cwd, flow: makeFlow(cwd, 'flow-new-1'), ready: f.other('ready-1'), go })
  const two = launch({ action: 'create', cwd, flow: makeFlow(cwd, 'flow-new-2'), ready: f.other('ready-2'), go })
  await Promise.all([waitFile(f.other('ready-1')), waitFile(f.other('ready-2'))])
  writeFileSync(go, '1')
  const [r1, r2] = await Promise.all([one.done, two.done])
  assert.ok(r1.result?.ok, '第一条该落库：' + JSON.stringify(r1.result))
  assert.ok(r2.result?.ok, '第二条该落库：' + JSON.stringify(r2.result))
  assert.equal(storedRow('flow-new-1').revision, 1)
  assert.equal(storedRow('flow-new-2').revision, 1)
  assert.equal(readSnapshot(cwd, 'flow-new-1').title, '并发 flow-new-1')
  assert.equal(readSnapshot(cwd, 'flow-new-2').title, '并发 flow-new-2')
})

// ---------------------------------------------------------------------------

if (failures.length) {
  console.log('\n失败 ' + failures.length + ' 项：')
  for (const item of failures) console.log('  - ' + item.name + '\n    ' + (item.error?.stack ?? item.error))
  process.exitCode = 1
} else {
  console.log('\n全部通过：' + passed + ' 项')
}
