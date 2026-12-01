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

export const FLOWGATE_MODULE_REVISION = '2d0b7a704beffe3ad1a94851fb2e653c14299ee5a7f6d856b42f59dae4d59ed9'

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
