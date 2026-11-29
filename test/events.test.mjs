import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  EVENT,
  EVENT_ACTIVE,
  EVENT_RETIRED,
  EVENT_TABLE,
  activeEventNames,
  assertEventName,
  eventEntry,
  readEventLog,
  retiredEventNames,
} from '../lib/events.js'
import { main as verifyEvents } from '../scripts/verify-events.mjs'
import { main as genEventsDoc } from '../scripts/gen-events-doc.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))

// 自检脚本会往 stdout 打结论；测试里只关心退出码，把输出收起来免得污染 TAP。
const quiet = async (fn) => {
  const log = console.log
  console.log = () => {}
  try {
    return await fn()
  } finally {
    console.log = log
  }
}

const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-events-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('登记表每条都有名字、时机、字段与状态，名字不重复', () => {
  const seen = new Set()
  for (const entry of EVENT_TABLE) {
    assert.match(entry.name, /^[a-z][a-z0-9._-]*$/, entry.name)
    assert.ok(!seen.has(entry.name), '事件名重复：' + entry.name)
    seen.add(entry.name)
    // 「什么时候写」必须是给人看的一句人话，不能是空串或占位符。
    assert.ok(entry.when.length >= 4, entry.name + ' 缺少「什么时候写」')
    // detail 允许是空数组：确实没有字段的事件（比如 rules.cleared 写的是 {}）要如实登记成空，
    // 不能为了凑一个字段名编造内容。
    assert.ok(Array.isArray(entry.detail), entry.name + ' 的 detail 必须是字段名数组')
    assert.ok([EVENT_ACTIVE, EVENT_RETIRED].includes(entry.status), entry.name + ' 状态非法')
  }
  assert.equal(activeEventNames().length + retiredEventNames().length, EVENT_TABLE.length)
})

test('EVENT 常量与登记表一一对应，写侧从常量取名字', () => {
  const fromTable = new Set(activeEventNames())
  const fromConst = new Set(Object.values(EVENT))
  assert.deepEqual([...fromConst].sort(), [...fromTable].sort())
  for (const [key, name] of Object.entries(EVENT)) {
    assert.equal(key, name.replace(/\./g, '_'), '常量名与事件名不同源：' + key)
  }
})

test('assertEventName 放行现役事件，拒绝下线与未登记事件', () => {
  const active = activeEventNames()[0]
  assert.equal(assertEventName(active).name, active)
  assert.equal(eventEntry(active).status, EVENT_ACTIVE)

  const retired = retiredEventNames()[0]
  assert.throws(() => assertEventName(retired), /已经下线/, '下线事件必须拒绝写入')
  assert.throws(() => assertEventName('no.such.event'), /没有登记/, '未登记事件必须拒绝写入')
  // 守卫的报错要告诉人下一步怎么做，否则只会变成「改完不知道为什么红」。
  assert.throws(() => assertEventName('no.such.event'), /EVENT_TABLE/)
})

test('读取侧给每条记录标状态：现役、已下线、未登记分开', (t) => {
  const dir = temp(t)
  const file = join(dir, 'flows.jsonl')
  const lines = [
    { at: '2026-01-01T00:00:00.000Z', flowId: 'f_1', stage: 'S1', type: EVENT.gate_passed, detail: { stage: 'S1' } },
    { at: '2026-01-02T00:00:00.000Z', flowId: 'f_2', stage: 'S2', type: 'shell.granted', detail: {} },
    { at: '2026-01-03T00:00:00.000Z', flowId: 'f_3', stage: 'S2', type: 'mystery.event', detail: null },
  ]
  writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n') + '\n{ broken json\n', 'utf8')

  const summary = readEventLog(file)
  assert.equal(summary.events.length, 3, '坏行不能当成事件')
  assert.equal(summary.malformed, 1)
  assert.equal(summary.retired, 1)
  assert.deepEqual(summary.unknown, ['mystery.event'])
  assert.deepEqual(summary.events.map((entry) => entry.status), [EVENT_ACTIVE, EVENT_RETIRED, 'unknown'])
  // 已下线的记录要带一句人话，读者才知道那是旧版本留下的。
  assert.match(summary.events[1].label, /下线/)
})

test('流水文件不存在时返回空摘要而不是抛错', (t) => {
  const summary = readEventLog(join(temp(t), 'nothing.jsonl'))
  assert.deepEqual(summary.events, [])
  assert.equal(summary.retired, 0)
  assert.equal(summary.malformed, 0)
  assert.deepEqual(summary.unknown, [])
})

test('静态自检在仓库上通过：现役事件都有写入点', async () => {
  assert.equal(await quiet(() => verifyEvents([])), 0)
  assert.equal(await quiet(() => genEventsDoc(['--check'])), 0, 'docs 里的事件表过期了，跑 npm run docs:events')
})

test('静态自检抓得住字面量写入点：未登记的名字直接报错', async (t) => {
  const dir = temp(t)
  cpSync(join(root, 'lib'), join(dir, 'lib'), { recursive: true })
  writeFileSync(join(dir, 'lib', 'leak.js'), 'appendEvent(cwd, flow, \'no.such.event\', {})\n', 'utf8')
  assert.equal(await quiet(() => verifyEvents(['--root', dir])), 1)
})

test('静态自检抓得住空壳登记表：登记了但没人写也算失败', async (t) => {
  const dir = temp(t)
  cpSync(join(root, 'lib'), join(dir, 'lib'), { recursive: true })
  // 把唯一的写入点文件挪走：表里 48 个现役事件顿时一个写入点都没有。
  for (const file of ['index.js']) rmSync(join(dir, 'lib', file))
  assert.equal(await quiet(() => verifyEvents(['--root', dir])), 1)
})
