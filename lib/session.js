/**
 * dsh-flowgate · 会话上下文
 *
 * 「这次调用属于哪个会话、这个会话的工作目录是哪个、该用哪个已有会话的模型选择」——
 * 工具前置守卫、按钮动作、只读子代理三条路径问的是同一件事，答案也只能有一份。
 *
 * 依赖方向：session 只读宿主上下文（service.ctx），不 import 任何业务模块。
 */

import { resolve } from 'node:path'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '8eef06519f188ae9da3b07d16d1eab483eb5fccc8b34f01c9dba2e587e6d188d'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

export function sessionIdOf(exec) {
  const header = exec?.agent?.session?.header ?? null
  return header && typeof header.id === 'string' ? header.id : null
}

/** 只读取宿主已加载的会话；缺失或正在释放的祖先不按目录猜归属。 */
export function sessionHeaderOf(service, sessionId) {
  const ctx = service.ctx
  try {
    const sessions = ctx?.sessions ?? ctx?.get?.('sessions')
    const header = sessions?.get?.(sessionId)?.header
    if (header?.id === sessionId) return header
  } catch { /* 会话服务可能尚未就绪，继续尝试 live agent。 */ }
  try {
    const agents = ctx?.agents ?? ctx?.get?.('agents')
    const header = agents?.get?.(sessionId)?.session?.header
    if (header?.id === sessionId) return header
  } catch { /* 没有可核实的父链时放行，不阻塞其他会话。 */ }
  return null
}

/**
 * 从宿主会话反查工作目录。界面一键启动时客户端只带 sessionId（客户端快照里没有 cwd），
 * 工作目录由宿主自己解析。拿不到时返回 null，由调用方决定怎么提示。
 */
export function cwdOfSession(service, sessionId) {
  const ctx = service?.ctx
  const sessions = ctx && typeof ctx.get === 'function' ? ctx.get('sessions') : null
  if (!sessions || typeof sessions.get !== 'function') return null
  let session = null
  try {
    session = sessions.get(sessionId)
  } catch {
    return null
  }
  const cwd = session?.header?.cwd
  return typeof cwd === 'string' && cwd.length > 0 ? cwd : null
}

/** 只借用已有工作区会话的模型选择，不能为整理草稿创建/恢复会话。 */
export function sessionIdForWorkspace(service, path, matchesCwd = (cwd, target) => resolve(cwd) === target) {
  try {
    const ctx = service.ctx
    const sessions = ctx?.sessions ?? ctx?.get?.('sessions')
    const agents = ctx?.agents ?? ctx?.get?.('agents')
    const candidates = []
    for (const flow of service.flows.values()) {
      if (!flow.finished && typeof flow.cwd === 'string' && matchesCwd(flow.cwd, path)) candidates.push(flow.sessionId)
    }
    const live = typeof sessions?.list === 'function' ? sessions.list() : []
    for (const session of Array.isArray(live) ? live.slice().reverse() : []) {
      if (typeof session?.header?.cwd !== 'string' || !matchesCwd(session.header.cwd, path) || session.header.delegationDepth > 0) continue
      const id = session.header.id
      if (typeof id === 'string' && service.ownerOf(id) === id && !candidates.includes(id)) candidates.push(id)
    }
    for (const id of candidates) {
      try {
        const selected = agents?.get?.(id)?.model?.current?.()
        if (selected?.provider && selected?.model) return id
      } catch { /* 会话可能正在释放，继续检查其他已有会话。 */ }
    }
    return candidates[0]
  } catch {
    return undefined
  }
}

/**
 * 这次工具调用所在的会话与工作目录。
 *
 * 工作目录优先取会话头，缺失时才向宿主 ensure（会真的创建目录），因此顺序不能颠倒：
 * 先问会改盘，先读只是查询。
 */
export async function sessionOf(scoped, exec) {
  const agent = exec?.agent ?? null
  const header = agent?.session?.header ?? null
  let cwd = header && typeof header.cwd === 'string' ? header.cwd : null
  if (!cwd && agent && scoped.workingDirectory) {
    try {
      cwd = await scoped.workingDirectory.ensure(agent, exec.signal)
    } catch {
      cwd = null
    }
  }
  if (typeof cwd !== 'string' || cwd.length === 0) {
    throw new Error('无法确定当前会话的工作目录，流程无法启动。')
  }
  const sessionId = header && typeof header.id === 'string' ? header.id : null
  if (!sessionId) {
    throw new Error('当前会话没有 id，流程无法绑定。')
  }
  return { agent, header, sessionId, cwd }
}

/**
 * Agent 此刻真实的工作目录。
 *
 * 会话头里的 cwd 是「会话创建时绑定的目录」：Agent 一旦调用 working_directory 换过目录，
 * 它就只是历史值了。流程根若继续跟着它走，scope 与证据会落到另一个仓库，而 S4 是拿
 * 实际目录里的文件去核对——门禁说通过、账本说全未覆盖（G54）。
 *
 * ensure 会真的创建目录，所以只在需要比对时调用；探测失败返回 null，
 * 由调用方当成「不知道」而不是「不一致」——拿不到事实不能变成拒绝启动的理由。
 */
export async function workingDirectoryOf(scoped, agent, signal) {
  if (!agent || !scoped || !scoped.workingDirectory) return null
  try {
    const actual = await scoped.workingDirectory.ensure(agent, signal)
    return typeof actual === 'string' && actual.length > 0 ? actual : null
  } catch {
    return null
  }
}

/**
 * 两个目录写法是否指同一个位置。
 *
 * 只做「同一个字符串口径」的归一：绝对化、去掉尾部分隔符、Windows 下忽略大小写。
 * 不解析符号链接与 8.3 短名：那两种口径一旦判错就是「拒绝启动」，
 * 而放过一次最多只是回到旧行为——误判成不一致的代价比放过一次大得多。
 */
export function sameDirectory(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length === 0 || right.length === 0) return false
  const normalize = (value) => {
    const absolute = resolve(value)
    const trimmed = absolute.length > 1 ? absolute.replace(/[\\/]+$/u, '') : absolute
    return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed
  }
  return normalize(left) === normalize(right)
}

/**
 * 流程根目录的解析结果：cwd 是流程真正会用的根（会话绑定目录），
 * actualCwd 是 Agent 此刻的工作目录，mismatch 说明两者不是同一个位置（G54）。
 *
 * 启动侧据此拒绝，status 侧据此把两者都念出来——判定只有这一份，两处不各写一套。
 */
export async function flowRootOf(scoped, exec) {
  const session = await sessionOf(scoped, exec)
  const actualCwd = await workingDirectoryOf(scoped, session.agent, exec?.signal)
  return {
    ...session,
    actualCwd,
    mismatch: actualCwd !== null && !sameDirectory(session.cwd, actualCwd),
    // 探测不到就不能声称一致：这一位交给流程与结项证据如实记下「未核验」（G64）。
    rootUnverified: actualCwd === null,
  }
}

/**
 * 流程根与会话绑定目录分叉时的拒绝文案：两个路径各是什么、为什么必须一致、怎么补救。
 * 只说「不一致」不够——Agent 得知道该在新会话里重开，还是把工作目录切回去。
 */
export function rootMismatchMessage(sessionCwd, actualCwd) {
  return [
    '流程根目录与当前工作目录不一致，已拒绝启动流程：',
    '- 会话绑定目录（header.cwd）：' + sessionCwd,
    '- Agent 当前工作目录：' + actualCwd,
    'scope、证据与 .dsh-flowgate 数据都落在流程根目录下。两者不一致时，S4 会拿实际目录里的文件去核对另一个目录里的流程，证据全部对不上：门禁说通过，账本说全未覆盖。',
    '两条出路：在新会话里以目标目录启动流程；或用 working_directory 把工作目录切回会话绑定目录后重试。',
  ].join('\n')
}
