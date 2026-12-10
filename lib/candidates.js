/**
 * dsh-flowgate · 候选命令表
 *
 * 把 `projectProfile(cwd)` 读到的 scripts、测试框架与 monorepo 子包投影成一份
 * 「这个仓库里确实能跑起来的命令」清单，每条都指得出磁盘上的出处；
 * 再用这份清单核对 Agent 标的 `command_sources` 到底对不对得上。
 *
 * 为什么单独成模块：`profile.js` 读盘（文件系统层），`acceptance.js` 判卷（口径层），
 * 而「仓库里能跑什么」是两边都要用的事实。放在任一侧，另一侧要么跨层，要么自己再算一遍。
 * 这里是纯函数层：输入就是 `projectProfile(cwd)` 的结果，两个调用点因此必然同源。
 */
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '6ea8d69b7c83dc6a09139259a09827c9c99c63fe847d5876429f6aafac7abf2f'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/** 候选表最多给几条：再多就不是「可抄的事实」，而是一份没人读的清单。 */
export const CANDIDATE_LIMIT = 40
/** 回执正文里最多念几条：剩下的让它调 flowgate_status 看全。 */
export const CANDIDATE_MESSAGE_LIMIT = 12
/** 单条脚本预览的长度上限，包含省略提示。 */
const CANDIDATE_BODY_LIMIT = 120
/** 子包里只列这些脚本名：五个包的开发脚本全列出来会撑成五十条。 */
const WORKSPACE_SCRIPT = /^(?:test|lint|build|check|typecheck|e2e|dev|start)$/u
/**
 * npm 的生命周期钩子：它们由 npm 自己触发，没人会把 `npm run preinstall`
 * 写进授权清单，列出来只会把候选表撑长、把真正要跑的命令挤下去。
 */
const SCRIPT_HOOK = new Set([
  'install', 'uninstall', 'publish', 'publishOnly', 'pack', 'prepare', 'shrinkwrap',
  'version', 'link', 'unlink', 'restart', 'stop',
])
/** 各测试框架「跑全量并退出」的写法。故意不带 watch：清单里一条永不退出的命令等于没有。 */
const RUNNER_COMMANDS = Object.freeze({
  vitest: 'npx vitest run',
  jest: 'npx jest',
  playwright: 'npx playwright test',
  mocha: 'npx mocha',
  karma: 'npx karma start --single-run',
  pytest: 'pytest',
  go: 'go test ./...',
  cargo: 'cargo test',
})

/** 手写来源的逃生口：`manual:照着运维手册写的`。系统核不了，但不该因此当成编的。 */
const MANUAL_SOURCE = /^manual:\s*\S/u

const objectOf = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {})

/** 名字是不是生命周期钩子（`preinstall` / `posttest` / `prepare` …）。 */
function isScriptHook(name) {
  const text = String(name ?? '')
  if (SCRIPT_HOOK.has(text)) return true
  const stripped = text.replace(/^(?:pre|post)/u, '')
  return stripped !== text && (SCRIPT_HOOK.has(stripped) || stripped === 'test' || stripped === 'start')
}

/** 排序权重：先能证明做过什么的（test/lint/check），再跑测试的直跑形态，最后其余。 */
function candidateWeight(item) {
  if (item.kind === 'runner') return 1
  const name = item.from.slice(item.from.lastIndexOf('.') + 1)
  if (/^(?:test|lint|check|typecheck|e2e)$/u.test(name)) return 0
  if (name === 'build') return 2
  return 3
}

// 长脚本只预览由普通单词和 && 组成的命令链。逐段验证整条链，带引号、
// 转义、替换、管道或控制结构时直接省略，避免把其中的 && 当成分隔符。
const PLAIN_CHAIN_SEGMENT = /^[ \t]*([A-Za-z0-9][A-Za-z0-9_./:-]*)(?:[ \t]+[A-Za-z0-9_./:-]+)*[ \t]*$/u
const SHELL_KEYWORD = /^(?:if|then|elif|else|fi|for|while|until|do|done|case|esac|in|select|function|time|coproc|rem)$/iu
const BODY_OMITTED = '…（脚本省略，见出处）'
const BODY_REMAINDER = ' …（其余脚本省略，见出处）'

function scriptPreview(body) {
  const text = String(body ?? '')
  // 换行既可能分隔命令，也可能续行或属于参数，折叠为空格会改变读法。
  if (/[\r\n\u0085\u2028\u2029]/u.test(text)) return '…（多行脚本省略，见出处）'
  if (text.length <= CANDIDATE_BODY_LIMIT) return text

  const parts = text.split('&&')
  if (parts.length < 2 || parts.some((part) => {
    const match = PLAIN_CHAIN_SEGMENT.exec(part)
    return !match || SHELL_KEYWORD.test(match[1])
  })) return BODY_OMITTED

  let previewEnd = 0
  let segmentEnd = 0
  for (const part of parts) {
    segmentEnd += part.length
    if (segmentEnd + BODY_REMAINDER.length > CANDIDATE_BODY_LIMIT) break
    previewEnd = segmentEnd
    segmentEnd += '&&'.length
  }
  return previewEnd ? text.slice(0, previewEnd).trimEnd() + BODY_REMAINDER : BODY_OMITTED
}

/**
 * 候选命令表：这个仓库里「确实能跑起来」的命令，每条都指得出磁盘上的出处。
 *
 * 它产出的不是授权，是事实：清单仍然由 Agent 写、用户批准。之所以要有它，
 * 是因为 `projectProfile` 一直是只给批准那一侧用的校验器——系统在用户点批准时
 * 判 Agent 写得对不对，却从不把答案在写之前告诉它。于是 Agent 只能凭印象编，
 * 编错了走一轮退回，编对了还可能被判成「脚本不存在」。
 *
 * 纯函数，不读盘：输入就是 `projectProfile(cwd)` 的结果，两个调用点因此必然同源。
 *
 * @param {object} profile projectProfile(cwd) 的返回值
 * @param {{ limit?: number }} [options]
 * @returns {{ items: Array<{ command: string, from: string, kind: string, dir: string, body: string }>, total: number, truncated: boolean }}
 */
export function commandCandidates(profile, options = {}) {
  const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : CANDIDATE_LIMIT
  const items = []
  const seen = new Set()
  const push = (command, from, kind, dir = '.', body = '') => {
    const text = String(command ?? '').trim()
    if (!text || seen.has(text)) return
    seen.add(text)
    items.push({ command: text, from, kind, dir, body: scriptPreview(body) })
  }
  // 根 package.json 的 scripts 是仓库自己写下的入口，比任何猜出来的命令都可靠。
  for (const [name, body] of Object.entries(objectOf(profile?.scripts))) {
    if (isScriptHook(name)) continue
    const command = name === 'test' || name === 'start' ? 'npm ' + name : 'npm run ' + name
    push(command, 'package.json:scripts.' + name, 'script', '.', body)
  }
  for (const dir of Array.isArray(profile?.workspaceDirs) ? profile.workspaceDirs : []) {
    const table = typeof profile?.readScripts === 'function' ? profile.readScripts(dir) : null
    for (const [name, body] of Object.entries(objectOf(table?.scripts))) {
      if (!WORKSPACE_SCRIPT.test(name)) continue
      push('npm run ' + name + ' [' + dir + ']', dir + '/package.json:scripts.' + name, 'script', dir, body)
    }
  }
  // 配置文件在，说明这个仓库确实用这套框架跑测试；命令写法是各框架跑全量的形态。
  for (const runner of Array.isArray(profile?.testRunners) ? profile.testRunners : []) {
    const command = RUNNER_COMMANDS[runner]
    if (!command) continue
    const file = profile?.testRunnerFiles?.[runner]
    push(command, file ? file : '测试框架配置', 'runner', '.', '')
  }
  const ordered = items.sort((a, b) => candidateWeight(a) - candidateWeight(b))
  const total = ordered.length
  const kept = ordered.slice(0, limit)
  return { items: kept, total, truncated: total > kept.length }
}

/**
 * 核对每条命令标的来源。
 *
 * 只回答一个问题：「这条命令和它标的出处，系统自己在仓库里读到过吗」。
 * 不回答「这条命令对不对」——那是可执行性检查的事。
 *
 * 三档结论：
 *  - verified：命令与出处都在候选表里，系统自己能复现这个判断；
 *  - manual：出处写成 `manual:<说明>`，系统核不了，但这是明说的，不算编；
 *  - unverified：出处对不上任何候选——要么写错了，要么这条命令是凭印象编的。
 * 另有 missing：清单里一条命令根本没标来源。
 *
 * @param {string[]} commands scope.commands
 * @param {Array<{ command?: string, from?: string }>} sources scope.command_sources
 * @param {object} profile projectProfile(cwd) 的返回值
 */
export function sourceVerdicts(commands, sources, profile) {
  const empty = { verified: [], manual: [], unverified: [], missing: [] }
  // 没读到仓库就不下结论：空 profile 会让每条命令都变成「对不上」，那是误报而不是发现。
  if (!profile || typeof profile !== 'object') return empty
  const known = new Set()
  for (const item of commandCandidates(profile, { limit: Number.MAX_SAFE_INTEGER }).items) {
    known.add(item.command + '\u0000' + item.from)
  }
  const declared = new Map()
  for (const entry of Array.isArray(sources) ? sources : []) {
    const command = String(entry?.command ?? '').trim()
    if (!command || declared.has(command)) continue
    declared.set(command, String(entry?.from ?? '').trim())
  }
  const verdicts = { verified: [], manual: [], unverified: [], missing: [] }
  for (const raw of Array.isArray(commands) ? commands : []) {
    const command = String(raw ?? '').trim()
    if (!command) continue
    if (!declared.has(command)) { verdicts.missing.push(command); continue }
    const from = declared.get(command)
    const item = { command, from }
    if (MANUAL_SOURCE.test(from)) verdicts.manual.push(item)
    else if (known.has(command + '\u0000' + from)) verdicts.verified.push(item)
    else verdicts.unverified.push(item)
  }
  return verdicts
}
