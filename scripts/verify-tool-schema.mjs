import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply } from '../lib/index.js'
import { annotateEvidenceRejections } from '../lib/acceptance.js'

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
    if (label === 'flowgate_status') {
      for (const key of ['pendingCommands', 'declinedCommands']) {
        if (output?.properties?.[key]?.type !== 'array' || !output?.required?.includes(key)) {
          violations.push(label + '.output.schema 必须声明必填数组 ' + key + '（G84）')
        }
      }
      const diagnostics = output?.properties?.health?.properties?.loadProblems?.items
      if (diagnostics?.additionalProperties !== true) {
        violations.push(label + '.output.schema.properties.health.properties.loadProblems.items.additionalProperties 必须为 true（G79）')
      }
    }
  }
  return violations
}

const jsonEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** 值的 JSON 类型：integer 是 number 的子集，与宿主一致。 */
function valueKind(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number'
  return typeof value
}

function typeMessage(path, type) {
  return '"' + path + '" must be ' + (type === 'object' || type === 'array' ? 'an ' : 'a ') + type
}

/**
 * 一个真实返回值是否满足 schema 子集：只覆盖插件实际用到的关键字，文案与宿主同形
 * （"value.rollbacks.last" must be an object），mock 宿主与回归测试都靠它做输出校验。
 */
function checkValueNode(node, value, path, violations) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return
  if (node.type !== undefined) {
    const kind = valueKind(value)
    if (kind !== node.type && !(node.type === 'number' && kind === 'integer')) {
      violations.push(typeMessage(path, node.type))
      return
    }
  }
  if (Array.isArray(node.enum) && node.enum.length && !node.enum.some((item) => jsonEqual(item, value))) {
    violations.push('"' + path + '" must be one of ' + JSON.stringify(node.enum))
    return
  }
  if (Array.isArray(value)) {
    if (node.items !== undefined) value.forEach((item, index) => checkValueNode(node.items, item, path + '[' + index + ']', violations))
    return
  }
  if (value && typeof value === 'object') {
    const properties = node.properties && typeof node.properties === 'object' ? node.properties : {}
    for (const key of node.required ?? []) {
      if (!Object.hasOwn(value, key)) violations.push('"' + path + '.' + key + '" is required')
    }
    for (const [key, item] of Object.entries(value)) {
      if (Object.hasOwn(properties, key)) checkValueNode(properties[key], item, path + '.' + key, violations)
      else if (node.additionalProperties === false) violations.push('"' + path + '.' + key + '" is not allowed')
      else if (node.additionalProperties && typeof node.additionalProperties === 'object') checkValueNode(node.additionalProperties, item, path + '.' + key, violations)
    }
  }
}

/** 通用入口：任何 schema 节点 + 任意值，返回违规文案（空数组即通过）。 */
export function checkValue(schema, value, path = 'value') {
  const violations = []
  checkValueNode(schema, value, path, violations)
  return violations
}

/** 工具返回值校验：没有 output.schema 的工具按「不限制」处理。 */
export function checkToolOutput(definition, value) {
  const schema = definition?.output?.schema
  if (!schema) return []
  return checkValue(schema, value, 'value')
}

/** 注册定义表：测试要拿某个工具的 schema 给自己造的值跑校验。 */
export function collectToolDefinitions() {
  return collectRegistrations().tools
}

/** G81：真实结果必须决定自动化通过回执。 */
function checkExecutionEvidence() {
  const command = 'npm test'
  const records = [{ ac: 'AC-1', status: 'pass', method: 'unit', command, exitCode: 0,
    citations: [{ file: 'test/example.mjs', line: 1, anchor: 'test' }] }]
  const event = (exitCode) => ({ type: 'shell.result', detail: { command, dir: '.', exitCode } })
  const cases = [
    { events: [], rejected: true, label: '缺少执行记录' },
    { events: [event(0)], rejected: false, label: '静默成功' },
    { events: [event(0), event(1)], rejected: true, label: '最近一次实际失败' },
  ]
  return cases.filter(({ events, rejected }) =>
    Boolean(annotateEvidenceRejections({ events }, records, {})[0].rejection) !== rejected,
  ).map(({ label }) => '自动化验收执行记录判定不符（G81）：' + label)
}

function main() {
  const { tools, routes } = collectRegistrations()
  const violations = [...checkToolSchemas(tools), ...checkExecutionEvidence()]
  if (!tools.length) violations.push('apply 没有注册任何工具，收集逻辑可能已失效')
  if (!routes.length) violations.push('apply 没有注册任何路由，收集逻辑可能已失效')
  if (violations.length) {
    for (const violation of violations) console.error('  FAIL ' + violation)
    console.error('工具契约检查失败：' + violations.length + ' 处（' + tools.length + ' 个工具、' + routes.length + ' 条路由）')
    return 1
  }
  console.log('tool schemas verified (' + tools.length + ' tools, ' + routes.length + ' routes).')
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main()
}
