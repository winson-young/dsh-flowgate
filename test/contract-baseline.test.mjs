import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { buildBaseline, collectContract } from '../scripts/collect-contract.mjs'
import { checkToolSchemas } from '../scripts/verify-tool-schema.mjs'

// ---------------------------------------------------------------------------
// 契约基线
// ---------------------------------------------------------------------------
// 这套用例守的不是「某个功能对不对」，而是「插件对外承诺的形状有没有变」：
// 十一个工具的名字、输入/输出 schema 的结构，十三条路由的路径与方法。
//
// 为什么需要它：后面要把 lib/index.js 按分区拆成模块。搬迁期间最容易出的错不是逻辑错，
// 而是「某个 schema 少了一个字段」「某条路由的 methods 从 GET 变成 GET,POST」——
// 这类漂移现有用例大多抓不到（它们只走自己关心的那条路径），却会直接改掉模型看到的契约
// 和工作台的请求方式。有了这份快照，搬迁的判定标准就变成「diff 为空」而不是「我觉得没动」。
//
// 只锁结构，不锁文案：description 只留第一句，字段的 description 一律不记。
// 文案是可以继续打磨的，形状不行。要更新基线就跑
//   node test/contract-baseline.test.mjs --update
// 然后逐行 review 那份 diff——它就是你这次改动对外契约的真实影响。

const root = fileURLToPath(new URL('../', import.meta.url))
const FIXTURE = join(root, 'test', 'fixtures', 'contract-baseline.json')
const update = process.argv.includes('--update')

const actual = buildBaseline()

// --update 只负责把当前形状写回基线。目录一般已经在仓库里；受限沙箱下 mkdir 可能被拒
// （EPERM），这时把 JSON 打到 stdout 由调用方落盘——维护命令不该因为写不了目录就直接崩。
// 更新完不提前退出：后面的断言用的是刚写下的基线，跑通即代表这份基线自洽。
if (update) {
  const json = JSON.stringify(actual, null, 2) + '\n'
  try {
    mkdirSync(dirname(FIXTURE), { recursive: true })
    writeFileSync(FIXTURE, json)
    console.log('基线已更新：' + FIXTURE + '（' + actual.tools.length + ' 个工具 / ' + actual.routes.length + ' 条路由）')
  } catch (error) {
    console.error('写基线失败（' + error.code + '），改为打印到 stdout：')
    console.log(json)
  }
}

const baseline = existsSync(FIXTURE) ? JSON.parse(readFileSync(FIXTURE, 'utf8')) : null
const { tools, routes } = collectContract()

// ---------------------------------------------------------------------------
// 不变量：不依赖基线文件也能成立的结构约束
// ---------------------------------------------------------------------------
// 这些断言单独存在，是因为它们描述的是「宿主会拒绝什么」而不是「历史形状是什么」：
// additionalProperties:false 的 schema 只要 required 里有一个 properties 里没有的键，
// 这个工具的输出就永远过不了校验——和有没有基线无关。

test('每个工具的输出 schema 在 additionalProperties:false 下自洽', () => {
  for (const [name, definition] of tools) {
    const schema = definition.output?.schema
    assert.ok(schema, name + ' 缺少 output.schema')
    assert.equal(schema.type, 'object', name + ' 的 output.schema 必须是对象')
    assert.equal(schema.additionalProperties, false, name + ' 的 output.schema 必须关掉 additionalProperties')
    const properties = Object.keys(schema.properties ?? {})
    for (const key of schema.required ?? []) {
      assert.ok(properties.includes(key), name + ' 的 required 里有 properties 未声明的键：' + key)
    }
    // 输入侧同理：parameters 收紧了 additionalProperties 时，required 不能指向不存在的键。
    const parameters = definition.parameters ?? {}
    if (parameters.additionalProperties === false) {
      const declared = Object.keys(parameters.properties ?? {})
      for (const key of parameters.required ?? []) {
        assert.ok(declared.includes(key), name + ' 的入参 required 里有未声明的键：' + key)
      }
    }
  }
})

// G43：宿主的 assertSupportedJsonSchema 只接受布尔 additionalProperties，写了对象形式的
// schema 会让该工具注册抛错，异常发生在 ctx.inject 回调里，cordis 连同已注册的路由一起回滚——
// 插件「装上了、apply 也跑了」，客户端却只拿到宿主兜底的 404。规则与 check 链共用一份。
test('G43：工具 schema 落在宿主接受的子集内', () => {
  assert.deepEqual(checkToolSchemas([...tools.values()]), [])
})

test('工具与路由的名字不重复', () => {
  const paths = routes.map((spec) => spec.path)
  assert.equal(new Set(paths).size, paths.length, '有重复注册的路由路径：' + paths.join(', '))
  for (const spec of routes) {
    assert.ok(Array.isArray(spec.methods) && spec.methods.length, spec.path + ' 没声明 methods')
    assert.equal(typeof spec.fetch, 'function', spec.path + ' 没绑定 fetch 处理器')
  }
})

// ---------------------------------------------------------------------------
// 快照比对：拆分/搬迁之后这里必须逐字节相同
// ---------------------------------------------------------------------------
test('工具契约与基线一致', () => {
  assert.ok(baseline, '缺少 test/fixtures/contract-baseline.json，先跑一次 --update 生成基线')
  assert.deepEqual(actual.tools, baseline.tools)
})

test('路由契约与基线一致', () => {
  assert.ok(baseline, '缺少 test/fixtures/contract-baseline.json，先跑一次 --update 生成基线')
  assert.deepEqual(actual.routes, baseline.routes)
})
