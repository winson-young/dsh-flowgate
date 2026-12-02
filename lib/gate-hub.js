/**
 * 门禁等待：把「工具挂起、等用户点按钮」这件事收成一个只活在内存里的等待器。
 *
 * 它原来和流程状态机、工具实现一起写在 lib/index.js 的「门禁等待」分区里。
 * 抽出来的理由不是行数，而是它有一条独立的失败模式：同一会话最多挂起一个阶段签收和一个追问，
 * 唤醒必须显式说明「叫醒哪一种等待器」，认错人比叫不醒更糟（G04）。
 * 这条口径现在只在这一个文件里成立，改动它的人只需要读这一处。
 *
 * 它不写盘、不记事件、不碰流程快照——宿主重启后所有等待都消失，这是设计而非缺陷：
 * 工具调用的生命周期本来就不跨进程。
 */
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '23822c5c7618f3bcc283a91cd4729850f72d3d23bdf66e33d74ca19fbe29ff04'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

export class GateHub {
  constructor() {
    /** @type {Map<string, {resolve: Function, reject: Function, timer: any, kind: string, tag: string|null}>} */
    this.waiters = new Map()
    this.answerWaiters = new Map()
  }

  /**
   * tag 是这一次等待的身份（追问用 questionId）：notify 带着 tag 来时只唤醒对得上的那一条，
   * 否则「用户答的是上一问」会变成「答对了这一问」。
   */
  wait(sessionId, kind, timeoutMs, signal, tag = null) {
    // 同类等待才互相替换：签收阶段产物与回答追问可以独立在途。
    const waiters = kind === 'answer' ? this.answerWaiters : this.waiters
    const previous = waiters.get(sessionId)
    if (previous) previous.resolve({ kind: 'superseded', detail: '被新的门禁等待取代' })
    return new Promise((resolvePromise, rejectPromise) => {
      let timer = null
      let onAbort = null
      /** 只认自己那一条：旧调用的中断不许删掉后来居上的新等待。 */
      const own = () => waiters.get(sessionId) === entry
      /** 结算后立刻摘掉计时器与 abort 监听，避免旧信号继续影响后续等待。 */
      const detach = () => {
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        if (onAbort && signal) {
          signal.removeEventListener('abort', onAbort)
          onAbort = null
        }
      }
      const finish = (value) => {
        if (!own()) return
        waiters.delete(sessionId)
        detach()
        resolvePromise(value)
      }
      const entry = { resolve: finish, reject: rejectPromise, kind, tag, timer: null }
      // 先进表，下面的计时器与 abort 回调都靠它判断自己是否仍是当前等待。
      waiters.set(sessionId, entry)
      if (timeoutMs > 0) {
        timer = setTimeout(() => finish({ kind: 'timeout', detail: '等待用户操作超时' }), timeoutMs)
        if (typeof timer.unref === 'function') timer.unref()
        entry.timer = timer
      }
      if (signal) {
        onAbort = () => finish({ kind: 'aborted', detail: '调用被取消' })
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
    })
  }

  /**
   * 客户端点击按钮时唤醒挂起的工具。
   *
   * 返回三态而不是布尔：false 原来同时表示「没人在等」与「在等的不是这一种」，
   * 调用方无从区分——于是「送不出去」被当成「没人要」，本地照样推进，
   * 而挂着的那个工具永远收不到结果（G04 情况三）。
   *
   * expectKind 必须显式给：要发给「任意等待器」时传 null，并在调用点写明为什么。
   * 省略参数不再等于「谁在等都行」——那正是广播叫错人的入口。
   */
  notify(sessionId, value, expectKind, tag) {
    if (expectKind !== null && expectKind !== 'doc' && expectKind !== 'gate' && expectKind !== 'answer') {
      throw new Error('notify 必须显式说明唤醒哪一种等待器（doc / gate / answer）；需要发给任意等待器时传 null。收到的是 ' + String(expectKind) + '。')
    }
    const stageWaiter = this.waiters.get(sessionId)
    const answerWaiter = this.answerWaiters.get(sessionId)
    if (expectKind === null) {
      const entries = [stageWaiter, answerWaiter].filter((entry) => entry && (tag === undefined || entry.tag === tag))
      for (const entry of entries) entry.resolve(value)
      return entries.length ? 'delivered' : this.has(sessionId) ? 'kind-mismatch' : 'no-waiter'
    }
    const entry = expectKind === 'answer' ? answerWaiter : stageWaiter
    if (!entry) return 'no-waiter'
    if (entry.kind !== expectKind || (tag !== undefined && entry.tag !== tag)) return 'kind-mismatch'
    entry.resolve(value)
    return 'delivered'
  }

  has(sessionId) {
    return this.waiters.has(sessionId) || this.answerWaiters.has(sessionId)
  }

  hasWaiter(sessionId, kind, tag) {
    const entry = (kind === 'answer' ? this.answerWaiters : this.waiters).get(sessionId)
    return Boolean(entry && entry.kind === kind && (tag === undefined || entry.tag === tag))
  }

  /** 对外状态优先显示阶段签收；追问的实时状态可按题号查询。 */
  kindOf(sessionId) {
    return this.waiters.get(sessionId)?.kind ?? this.answerWaiters.get(sessionId)?.kind ?? null
  }

  clear() {
    for (const entry of this.waiters.values()) entry.resolve({ kind: 'aborted' })
    for (const entry of this.answerWaiters.values()) entry.resolve({ kind: 'aborted' })
  }
}
