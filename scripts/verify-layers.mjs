/**
 * 分层校验：把「谁可以依赖谁」从注释里的约定变成一条会红的检查。
 *
 * 拆分 lib/index.js 之后，模块边界是真的了，但边界能被随时跨回去：只要在
 * lib/store.js 顶部加一行 import './hub.js'，落盘层就又开始认识面板层了，而
 * 一切照常运行、测试照常全绿——依赖方向的腐坏从来不会自己报错。
 *
 * 这里守四件事：
 *   1. lib/ 里的每个 .js 都在 lib/runtime.js 的 HOST_MODULES 里，反之亦然；
 *   2. 除 index.js 之外没有模块反向 import index.js（它是装配层，只能被外部引用）；
 *   3. 每个模块都导出并登记 FLOWGATE_MODULE_REVISION；
 *   4. 基础层与结构层（revisions 到 guard 这一批）只允许依赖各自声明的那几个模块。
 *      上层（flow / decisions / routes / hub / index）不设白名单——它们是编排，
 *      本来就要横向调动很多东西，真正需要钉死的是「底层不许往上长」。
 *
 * 另外顺带查依赖图有没有环：环意味着两个模块其实是一个，只是被拆成了两个文件。
 *
 * 模块清单只有一处出处——lib/runtime.js 的 HOST_MODULES。这个脚本从源码里读它，
 * 不在脚本里再抄一份（抄一份的下场是拆模块时忘了改这里，检查就变成假通过）。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const libDir = join(root, 'lib')

/** 基础层与结构层的依赖白名单：模块名 -> 允许依赖的模块名（不含自身）。 */
const ALLOWED_EDGES = {
  'revisions.js': [],
  // 生死判定只有一份：只认字段的纯函数，谁都能依赖，不必拖上整条上层依赖。
  'lifecycle.js': ['revisions'],
  'text.js': ['revisions'],
  'events.js': ['revisions'],
  'limits.js': ['revisions', 'text'],
  'ecosystems.js': ['revisions'],
  'candidates.js': ['revisions'],
  'shellchain.js': ['ecosystems', 'revisions'],
  'ledger.js': ['revisions'],
  'advisories.js': ['ledger', 'limits', 'revisions', 'scope'],
  'rollback.js': ['revisions'],
  // 交件被拦账：纯账本，只登记修订号。它不认识流程判定，也不知道门禁怎么走——
  // 记账与判定分开，账本才能被 status / 界面 / 跨流程复盘三处各读各的。
  'blocks.js': ['revisions'],
  'provenance.js': ['revisions'],
  'acceptance.js': ['candidates', 'ecosystems', 'ledger', 'provenance', 'revisions', 'shellchain'],
  'scope.js': ['acceptance', 'revisions', 'shellchain'],
  'stages.js': ['lifecycle', 'revisions', 'scope'],
  'store.js': ['events', 'lifecycle', 'revisions', 'scope', 'sqlite-store'],
  'evidence.js': ['acceptance', 'advisories', 'notes', 'revisions', 'scope', 'store'],
  'sqlite-store.js': ['lifecycle', 'revisions'],
  'workspace.js': ['revisions', 'scope', 'stages', 'store'],
  // 产物种类唯一来源：纯表，不认识流程，也不会反向依赖业务侧。
  'artifact.js': ['revisions'],
  'snapshot.js': ['advisories', 'artifact', 'revisions', 'sqlite-store', 'store'],
  'write.js': ['revisions', 'snapshot', 'sqlite-store', 'store'],
  'tool-forwarding.js': ['revisions'],
  // run_code 的 Node IO 痕迹识别：纯词法，只登记修订号，不认识任何判定。
  'run-code-io.js': ['revisions'],
  // 命令自报的断言摘要：只认文本里的成绩单行，不认识流程、不认识判定。
  'output-summary.js': ['revisions'],
  'guard.js': ['events', 'flow', 'output-summary', 'revisions', 'run-code-io', 'scope', 'shellchain', 'stages', 'store', 'tool-forwarding', 'write'],
  // 托管凭据读写器：只碰字节（store）、条款剥壳（scope）与稳定序列化（provenance）。
  // 它不 import guard / flow / decisions——读写器一旦认识判定，就会开始替判定决定，
  // 「读不出来怎么办」也会跟着分叉成两处答案。
  'ward.js': ['provenance', 'revisions', 'scope', 'store'],
}

/** 从源码里抓 `from './x.js'` 形式的本地依赖。 */
function importsOf(source) {
  const out = new Set()
  const pattern = /from '\.\/([a-z0-9-]+)\.js'/g
  let match
  while ((match = pattern.exec(source)) !== null) out.add(match[1] + '.js')
  return [...out].sort()
}

/** 从 lib/runtime.js 抓 HOST_MODULES，作为模块清单的唯一出处。 */
function hostModulesOf(runtimeSource) {
  const match = /export const HOST_MODULES = Object\.freeze\(\[([\s\S]*?)\]\)/.exec(runtimeSource)
  if (!match) return null
  return [...match[1].matchAll(/'([a-z0-9-]+\.js)'/g)].map((item) => item[1])
}

/** 纯函数：给定「清单 + 每个模块的事实」，返回问题清单。自检直接喂假数据。 */
export function analyze({ hostModules, modules }) {
  const problems = []
  const names = Object.keys(modules).sort()
  if (!hostModules) {
    problems.push({ code: 'no-manifest', message: 'lib/runtime.js 里找不到 HOST_MODULES' })
    return problems
  }
  for (const name of names) {
    if (!hostModules.includes(name)) {
      problems.push({ code: 'unlisted', message: name + ' 存在于 lib/ 却没有登记进 lib/runtime.js 的 HOST_MODULES' })
    }
  }
  for (const name of hostModules) {
    if (!modules[name]) {
      problems.push({ code: 'missing', message: 'HOST_MODULES 登记了 ' + name + '，lib/ 里却没有这个文件' })
    }
  }
  for (const name of names) {
    const entry = modules[name]
    for (const dep of entry.imports) {
      if (!modules[dep]) problems.push({ code: 'unknown-dep', message: name + " 依赖的 './" + dep + "' 不存在" })
    }
    if (name !== 'index.js' && entry.imports.includes('index.js')) {
      problems.push({ code: 'reverse', message: name + " 反向依赖了 './index.js'：装配层只能被外部引用" })
    }
    if (!entry.hasRevision) problems.push({ code: 'no-revision', message: name + ' 没有导出 FLOWGATE_MODULE_REVISION' })
    if (!entry.hasRegister) problems.push({ code: 'no-register', message: name + ' 没有调用 registerModuleRevision(import.meta.url, …)' })
    const allowed = ALLOWED_EDGES[name]
    if (allowed) {
      for (const dep of entry.imports) {
        const bare = dep.replace(/\.js$/, '')
        if (!allowed.includes(bare)) {
          problems.push({
            code: 'edge',
            message: name + ' 依赖了 ' + dep + '，但它只允许依赖 [' + (allowed.length ? allowed.join(', ') : '无') + ']',
          })
        }
      }
    }
  }
  // 环：从每个节点做一次深度优先，遇到正在栈上的节点就是环。
  const state = new Map()
  const walk = (name, trail) => {
    const current = state.get(name)
    if (current === 'done') return
    if (current === 'open') {
      problems.push({ code: 'cycle', message: '依赖成环：' + [...trail, name].join(' -> ') })
      return
    }
    state.set(name, 'open')
    for (const dep of modules[name]?.imports ?? []) {
      if (modules[dep]) walk(dep, [...trail, name])
    }
    state.set(name, 'done')
  }
  for (const name of names) walk(name, [])
  return problems
}

/** 读盘：把每个 lib/*.js 变成 analyze 要的事实。client.js 是页面产物，不参与。 */
function readModules() {
  const names = readdirSync(libDir).filter((name) => name.endsWith('.js') && name !== 'client.js').sort()
  const modules = {}
  for (const name of names) {
    const source = readFileSync(join(libDir, name), 'utf8')
    modules[name] = {
      imports: importsOf(source),
      hasRevision: /export const FLOWGATE_MODULE_REVISION = '[a-f0-9]{64}'/.test(source),
      hasRegister: /registerModuleRevision\(import\.meta\.url/.test(source),
    }
  }
  return { modules, hostModules: hostModulesOf(readFileSync(join(libDir, 'runtime.js'), 'utf8')) }
}

/** 自检：四条规则各喂一份假数据，必须各自报出对应的问题码。 */
function selfTest() {
  const ok = {
    hostModules: ['a.js', 'b.js'],
    modules: {
      'a.js': { imports: [], hasRevision: true, hasRegister: true },
      'b.js': { imports: ['a.js'], hasRevision: true, hasRegister: true },
    },
  }
  const cases = [
    ['干净的两模块', ok, []],
    ['未登记进 HOST_MODULES', { hostModules: ['a.js'], modules: ok.modules }, ['unlisted']],
    ['HOST_MODULES 里有不存在的文件', { hostModules: ['a.js', 'b.js', 'c.js'], modules: ok.modules }, ['missing']],
    ['反向依赖 index.js', {
      hostModules: ['a.js', 'index.js'],
      modules: {
        'a.js': { imports: ['index.js'], hasRevision: true, hasRegister: true },
        'index.js': { imports: ['a.js'], hasRevision: true, hasRegister: true },
      },
    }, ['reverse']],
    ['缺少修订戳', {
      hostModules: ['a.js'],
      modules: { 'a.js': { imports: [], hasRevision: false, hasRegister: true } },
    }, ['no-revision']],
    ['缺少登记调用', {
      hostModules: ['a.js'],
      modules: { 'a.js': { imports: [], hasRevision: true, hasRegister: false } },
    }, ['no-register']],
    ['依赖成环', {
      hostModules: ['a.js', 'b.js'],
      modules: {
        'a.js': { imports: ['b.js'], hasRevision: true, hasRegister: true },
        'b.js': { imports: ['a.js'], hasRevision: true, hasRegister: true },
      },
    }, ['cycle']],
    ['越出白名单的边', {
      hostModules: ['store.js', 'hub.js', 'events.js', 'revisions.js', 'scope.js'],
      modules: {
        'store.js': { imports: ['hub.js'], hasRevision: true, hasRegister: true },
        'hub.js': { imports: [], hasRevision: true, hasRegister: true },
        'events.js': { imports: [], hasRevision: true, hasRegister: true },
        'revisions.js': { imports: [], hasRevision: true, hasRegister: true },
        'scope.js': { imports: [], hasRevision: true, hasRegister: true },
      },
    }, ['edge']],
  ]
  let failed = 0
  for (const [title, input, expected] of cases) {
    const codes = analyze(input).map((problem) => problem.code)
    const missing = expected.filter((code) => !codes.includes(code))
    if (missing.length) {
      failed += 1
      console.error('自检失败：' + title + ' 应报 ' + expected.join('/') + '，实际 ' + (codes.join('/') || '无'))
    }
  }
  if (failed) process.exit(1)
  console.log('分层自检通过：' + cases.length + ' 个用例。')
}

if (process.argv.includes('--self-test')) {
  selfTest()
} else {
  const { modules, hostModules } = readModules()
  const problems = analyze({ hostModules, modules })
  if (problems.length) {
    for (const problem of problems) console.error('[' + problem.code + '] ' + problem.message)
    console.error('分层校验失败：' + problems.length + ' 处。')
    process.exit(1)
  }
  const edges = Object.values(modules).reduce((sum, entry) => sum + entry.imports.length, 0)
  console.log('分层校验通过：' + Object.keys(modules).length + ' 个模块、' + edges + ' 条本地依赖。')
}
