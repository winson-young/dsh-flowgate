import { apply } from '../lib/index.js'

// ---------------------------------------------------------------------------
// 对外契约的采集器
// ---------------------------------------------------------------------------
// 单独成文件是为了让「采集」和「比对」分开：
//   - test/contract-baseline.test.mjs 用它在测试里比对基线；
//   - 维护基线时也用它生成 JSON（见该测试文件顶部的 --update 说明）。
// 两处共用一份采集逻辑，基线才不会因为「两边各写一遍」而慢慢对不上。

// 宿主 ctx 只实现插件真正用到的成员。effect(fn) 立刻执行并接管返回的 disposer，
// 这样注册逻辑（包括 routes() 里的每一次 register）都会真实跑一遍。
function fakeScoped(tools, routes) {
  return {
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
        tools.set(definition.name, definition)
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
}

/** 只注册、不执行任何工具，拿到工具定义表与路由表。 */
export function collectContract() {
  const tools = new Map()
  const routes = []
  const scoped = fakeScoped(tools, routes)
  apply({ inject: (_names, callback) => callback(scoped) })
  return { tools, routes }
}

// 形状提取：只留 type / required / additionalProperties / properties 的键，
// 外加 items 的递归形状。字段的 description、默认值、枚举一律不进基线。
export function schemaShape(schema) {
  if (!schema || typeof schema !== 'object') return null
  const shape = { type: schema.type ?? null }
  if (Array.isArray(schema.required) && schema.required.length) {
    shape.required = [...schema.required].sort()
  }
  if (schema.additionalProperties !== undefined) {
    shape.additionalProperties = schema.additionalProperties
  }
  if (schema.items) shape.items = schemaShape(schema.items)
  if (schema.properties) {
    shape.properties = {}
    for (const key of Object.keys(schema.properties).sort()) {
      shape.properties[key] = schemaShape(schema.properties[key])
    }
  }
  return shape
}

// 工具文案只记第一句：它足以说明「这个工具是干什么的」，又不至于把后续打磨锁死。
export function descriptionHead(description) {
  const text = String(description ?? '').trim()
  const stop = text.indexOf('。')
  return stop === -1 ? text : text.slice(0, stop + 1)
}

export function toolEntry(definition) {
  return {
    name: definition.name,
    descriptionHead: descriptionHead(definition.description),
    parameters: schemaShape(definition.parameters),
    output: schemaShape(definition.output?.schema),
  }
}

export function routeEntry(spec) {
  return { path: spec.path, methods: [...spec.methods].sort() }
}

/** 当前代码的对外契约快照：工具按名字排序，路由按路径排序。 */
export function buildBaseline() {
  const { tools, routes } = collectContract()
  return {
    tools: [...tools.keys()].sort().map((name) => toolEntry(tools.get(name))),
    routes: routes.map(routeEntry).sort((a, b) => a.path.localeCompare(b.path)),
  }
}
