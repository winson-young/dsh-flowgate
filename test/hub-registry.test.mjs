import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { hubRegistryFile } from '../lib/hub.js'
import { routes } from '../lib/routes.js'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'flowgate-hub-registry-'))
  const previousHome = process.env.DSH_FLOWGATE_HOME
  process.env.DSH_FLOWGATE_HOME = join(root, 'home')
  t.after(() => {
    if (previousHome === undefined) delete process.env.DSH_FLOWGATE_HOME
    else process.env.DSH_FLOWGATE_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  })
  const reads = []
  const registered = new Map()
  const service = {
    flows: new Map(),
    gates: { has: () => false, kindOf: () => null },
    get(sessionId) { return this.flows.get(sessionId) },
    viewOf(flow, sessionId, attached) { return { id: flow.id, sessionId, attached, loadProblems: [] } },
    scanSnapshots(path) { reads.push(['snapshots', path]); return [] },
    workspaceOf(path) { reads.push(['rules', path]); return {} },
  }
  routes({}, (path, methods, fetch) => registered.set(path, fetch), service)
  const post = async (name, body = {}) => {
    const url = 'http://host/api/flowgate/hub/' + name
    const response = await registered.get('/api/flowgate/hub/' + name)(new Request(url, { method: 'POST', body: JSON.stringify(body) }))
    return { status: response.status, body: await response.json() }
  }
  return { root, reads, registered, post, service }
}

test('Hub 以真实目录判重，失联成员可按原 ID 移除', async (t) => {
  const { root, reads, registered, post } = fixture(t)
  const path = join(root, 'workspace')
  const alias = join(root, 'alias')
  mkdirSync(path)
  symlinkSync(path, alias, process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal(registered.has('/api/flowgate/hub'), false)
  const empty = await post('members')
  const added = await post('add', { path: alias, revision: empty.body.revision })
  assert.equal(added.status, 200)
  assert.equal(added.body.created, true)
  const duplicate = await post('add', { path, revision: added.body.revision })
  assert.equal(duplicate.status, 200)
  assert.equal(duplicate.body.created, false)
  assert.equal(duplicate.body.member.id, added.body.member.id)
  assert.equal(duplicate.body.revision, added.body.revision)
  const workspaceId = added.body.member.id
  assert.equal((await post('flows', { workspaceId })).status, 200)
  assert.equal((await post('rules', { workspaceId })).status, 200)

  renameSync(path, join(root, 'old-workspace'))
  mkdirSync(path)
  reads.length = 0
  const lost = await post('members')
  assert.equal(lost.body.members[0].missing, true)
  const gone = await post('flows', { workspaceId })
  assert.equal(gone.status, 410)
  assert.equal(gone.body.code, 'hub-workspace-missing')
  const removed = await post('remove', { workspaceId, revision: lost.body.revision })
  assert.equal(removed.body.removed, true)
  assert.equal(removed.body.workspaceId, workspaceId)
  assert.deepEqual(reads, [])
  assert.deepEqual((await post('members')).body.members, [])
})

test('Hub 登记真实目录后可显示在目录别名下启动的同一条流程', async (t) => {
  const { root, registered, post, service } = fixture(t)
  const path = join(root, 'workspace')
  const alias = join(root, 'alias')
  mkdirSync(path)
  symlinkSync(path, alias, process.platform === 'win32' ? 'junction' : 'dir')
  service.flows.set('session', { id: 'f_alias', sessionId: 'session', cwd: alias, preset: 'fast', stage: 'S1', stages: { S1: {}, S2: {}, S3: {}, S4: {} }, brief: '别名下启动的需求' })
  const empty = await post('members')
  const added = await post('add', { path, revision: empty.body.revision })
  assert.equal(added.status, 200, added.body.error)
  const workspaceId = added.body.member.id
  assert.equal(added.body.member.activeCount, 1)
  const listed = await post('flows', { workspaceId })
  assert.equal(listed.body.currentFlow.brief, '别名下启动的需求')
  const read = registered.get('/api/flowgate/state')
  service.runtimeClients = new Map()
  const detail = await read(new Request('http://host/api/flowgate/state?sessionId=session&flowId=f_alias&workspaceId=' + workspaceId))
  assert.equal(detail.status, 200)
  assert.equal((await detail.json()).attached, true)
})

test('Hub 保留旧名单的真实目录别名兼容与稳定 ID', async (t) => {
  const { root, post } = fixture(t)
  const path = join(root, 'workspace')
  const alias = join(root, 'alias')
  mkdirSync(path)
  symlinkSync(path, alias, process.platform === 'win32' ? 'junction' : 'dir')
  mkdirSync(process.env.DSH_FLOWGATE_HOME)
  writeFileSync(hubRegistryFile(), JSON.stringify({ version: 1, workspaces: [{ path: alias }, { path }] }))
  const old = await post('members')
  assert.equal(old.body.members.length, 1)
  assert.equal((await post('members')).body.members[0].id, old.body.members[0].id)
  const next = await post('remove', { workspaceId: old.body.members[0].id, revision: old.body.revision })
  assert.equal(next.status, 200)
  assert.equal(next.body.removed, true)
  assert.deepEqual((await post('members')).body.members, [])
  assert.equal(JSON.parse(readFileSync(hubRegistryFile(), 'utf8')).version, 2)
})

test('Hub 注册表读错可见，写入不会覆盖故障内容', async (t) => {
  const { root, reads, post } = fixture(t)
  const path = join(root, 'workspace')
  mkdirSync(path)
  const empty = await post('members')
  mkdirSync(process.env.DSH_FLOWGATE_HOME)
  for (const bytes of ['{', JSON.stringify({ version: 2, workspaces: 'bad' })]) {
    writeFileSync(hubRegistryFile(), bytes)
    const listed = await post('members')
    const added = await post('add', { path, revision: empty.body.revision })
    assert.equal(listed.status, 500)
    assert.equal(added.status, 500)
    assert.equal(listed.body.code, 'hub-registry-unavailable')
    assert.equal(added.body.code, 'hub-registry-unavailable')
    assert.equal(readFileSync(hubRegistryFile(), 'utf8'), bytes)
    assert.deepEqual(reads, [])
  }
})

test('Hub 并发修订拒绝覆盖并释放写锁', async (t) => {
  const { root, post } = fixture(t)
  const left = join(root, 'left')
  const right = join(root, 'right')
  mkdirSync(left)
  mkdirSync(right)
  const empty = await post('members')
  const [one, two] = await Promise.all([
    post('add', { path: left, revision: empty.body.revision }),
    post('add', { path: right, revision: empty.body.revision }),
  ])
  assert.deepEqual([one.status, two.status].sort(), [200, 409])
  assert.equal((one.status === 409 ? one : two).body.code, 'hub-registry-conflict')
  const listed = await post('members')
  const missingPath = one.status === 409 ? left : right
  const lock = new DatabaseSync(hubRegistryFile() + '.lock.sqlite')
  try {
    lock.exec('BEGIN IMMEDIATE')
    const blocked = await post('add', { path: missingPath, revision: listed.body.revision })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'hub-registry-conflict')
  } finally {
    lock.close()
  }
  const retried = await post('add', { path: missingPath, revision: listed.body.revision })
  assert.equal(retried.status, 200)
  assert.notEqual(retried.body.revision, listed.body.revision)
  const final = await post('members')
  assert.equal(final.body.revision, retried.body.revision)
  assert.equal(final.body.members.length, 2)
})
