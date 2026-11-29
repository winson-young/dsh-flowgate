import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply } from '../lib/index.js'

// 工具 schema 的宿主子集校验。
//
// 背景：0.2.0 的 flowgate_status 在 output.schema 里用了
// `additionalProperties: { type: 'number' }`（对象形式）。宿主 dsh-tools 的
// assertSupportedJsonSchema 只接受布尔，注册该工具时抛 JsonSchemaError；异常发生在
// ctx.inject 回调内，cordis 会连同此前注册的 9 条 /api/flowgate 路由一起回滚。
// 结果是插件「装上了、组合树里也在、apply 也跑了」，但客户端拿到宿主兜底的 404，
// 面板报「宿主返回 HTTP 404」，而宿主 stderr 一行都不打。
//
// 这里把宿主的那套子集规则在本地重放一遍：任何工具的 parameters / output.schema
// 一旦用到宿主不认的写法，check 阶段就失败，而不是等到用户点开工作区才发现。

const SCHEMA_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])

// 宿主只在这些类型上接受对应关键字；写在别的类型上是违规。
const TYPE_ONLY_KEYWORDS = {
  properties: ['object'],
  required: ['object'],
  additionalProperties: ['object'],
  items: ['array'],
}

// 注释性关键字：宿主只做透传，不参与校验。
const ANNOTATION_KEYS = new Set([
  'description', 'title', 'default', 'examples', 'deprecated', '$comment',
  'readOnly', 'writeOnly', 'format', 'pattern', 'minimum', 'maximum',
  'minLength', 'maxLength', 'minItems', 'maxItems', 'uniqueItems', 'multipleOf',
])

// 与宿主一致：`additionalProperties` 只能是布尔。
function checkSchemaNode(node, path, violations) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    violations.push(path + ' 不是 schema 对象')
    return
  }
  if (node.type !== undefined && !SCHEMA_TYPES.has(node.type)) {
    violations.push(path + '.type 不是受支持的类型：' + JSON.stringify(node.type))
  }
  for (const [key, types] of Object.entries(TYPE_ONLY_KEYWORDS)) {
    if (Object.hasOwn(node, key) && node.type !== undefined && !types.includes(node.type)) {
      violations.push(path + '.' + key + ' 不能出现在 type "' + node.type + '" 上')
    }
  }
  if (Object.hasOwn(node, 'additionalProperties') && typeof node.additionalProperties !== 'boolean') {
    violations.push(path + '.additionalProperties 必须是布尔，实际是 ' + JSON.stringify(node.additionalProperties))
  }
  if (Object.hasOwn(node, 'required')) {
    if (!Array.isArray(node.required) || node.required.some((entry) => typeof entry !== 'string')) {
      violations.push(path + '.required 必须是字符串数组')
    } else if (node.properties && typeof node.properties === 'object') {
      for (const key of node.required) {
        if (!Object.hasOwn(node.properties, key)) violations.push(path + '.required 里的 "' + key + '" 不在 properties 中')
      }
    }
  }
  if (Object.hasOwn(node, 'enum') && (!Array.isArray(node.enum) || node.enum.length === 0)) {
    violations.push(path + '.enum 必须是非空数组')
  }
  if (node.properties !== undefined) {
    if (!node.properties || typeof node.properties !== 'object' || Array.isArray(node.properties)) {
      violations.push(path + '.properties 必须是 schema 对象表')
    } else {
      for (const [name, child] of Object.entries(node.properties)) checkSchemaNode(child, path + '.properties.' + name, violations)
    }
  }
  if (node.items !== undefined) checkSchemaNode(node.items, path + '.items', violations)
}

// 只实现插件实际用到的 ctx 成员：注册阶段不会执行任何工具，够用即可。
function collectRegistrations() {
  const tools = []
  const routes = []
  const scoped = {
    effect(fn) {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    on() {
      return () => {}
    },
    get() {
      return undefined
    },
    tools: {
      register(definition) {
        tools.push(definition)
        return () => {}
      },
      guard() {
        return () => {}
      },
    },
    connection: {
      fetch: {
        register(spec) {
          routes.push(spec)
          return () => {}
        },
      },
    },
  }
  const ctx = {
    inject(_services, callback) {
      callback(scoped)
    },
    effect(fn) {
      return scoped.effect(fn)
    },
    on() {
      return () => {}
    },
    get() {
      return undefined
    },
  }
  apply(ctx)
  return { tools, routes }
}

/**
 * 逐个工具按宿主子集规则体检，返回违规文案（空数组即全部通过）。
 * test/contract-baseline.test.mjs 也调它：规则只有一份，不会两处各写一遍慢慢对不上（G43）。
 */
export function checkToolSchemas(definitions) {
  const violations = []
  for (const definition of definitions) {
    const label = definition?.name ?? '(未命名工具)'
    checkSchemaNode(definition.parameters, label + '.parameters', violations)
    const output = definition.output?.schema
    if (output !== undefined) checkSchemaNode(output, label + '.output.schema', violations)
  }
  return violations
}

function main() {
  const { tools, routes } = collectRegistrations()
  const violations = checkToolSchemas(tools)
  if (!tools.length) violations.push('apply 没有注册任何工具，收集逻辑可能已失效')
  if (!routes.length) violations.push('apply 没有注册任何路由，收集逻辑可能已失效')
  if (violations.length) {
    for (const violation of violations) console.error('  FAIL ' + violation)
    console.error('工具 schema 用了宿主不认的写法：' + violations.length + ' 处（' + tools.length + ' 个工具、' + routes.length + ' 条路由）')
    return 1
  }
  console.log('tool schemas verified (' + tools.length + ' tools, ' + routes.length + ' routes).')
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main()
}
