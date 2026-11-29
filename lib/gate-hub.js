/**
 * 门禁等待：把「工具挂起、等用户点按钮」这件事收成一个只活在内存里的等待器。
 *
 * 它原来和流程状态机、工具实现一起写在 lib/index.js 的「门禁等待」分区里。
 * 抽出来的理由不是行数，而是它有一条独立的失败模式：同一会话只允许一个挂起门禁，
 * 唤醒必须显式说明「叫醒哪一种等待器」，认错人比叫不醒更糟（G04）。
 * 这条口径现在只在这一个文件里成立，改动它的人只需要读这一处。
 *
 * 它不写盘、不记事件、不碰流程快照——宿主重启后所有等待都消失，这是设计而非缺陷：
 * 工具调用的生命周期本来就不跨进程。
 */
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '2cff14931980654ca156b480f1293f9337c2c222f3344a0eeeda3128116959db'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

export class GateHub {
  constructor() {
    /** @type {Map<string, {resolve: Function, reject: Function, timer: any, kind: string, tag: string|null}>} */
    this.waiters = new Map()
  }

  /**
   * tag 是这一次等待的身份（追问用 questionId）：notify 带着 tag 来时只唤醒对得上的那一条，
   * 否则「用户答的是上一问」会变成「答对了这一问」。
   */
  wait(sessionId, kind, timeoutMs, signal, tag = null) {
    // 同一会话只允许一个挂起门禁：新的等待先唤醒旧的，否则旧的会永久悬挂。
    const previous = this.waiters.get(sessionId)
    if (previous) previous.resolve({ kind: 'superseded', detail: '被新的门禁等待取代' })
    return new Promise((resolvePromise, rejectPromise) => {
      let timer = null
      let onAbort = null
      /** 只认自己那一条：旧调用的中断不许删掉后来居上的新等待。 */
      const own = () => this.waiters.get(sessionId) === entry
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
        this.waiters.delete(sessionId)
        detach()
        resolvePromise(value)
      }
      const entry = { resolve: finish, reject: rejectPromise, kind, tag, timer: null }
      // 先进表，下面的计时器与 abort 回调都靠它判断自己是否仍是当前等待。
      this.waiters.set(sessionId, entry)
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
    const entry = this.waiters.get(sessionId)
    if (!entry) return 'no-waiter'
    // kind 不匹配时保持挂起：用户点错面板不该把工具唤醒成别的门禁结果。
    if (expectKind !== null && entry.kind !== expectKind) return 'kind-mismatch'
    // tag 不匹配同理：这不是它在等的那一问，就当没人在等（调用方会走迟到落盘那条路）。
    if (tag !== undefined && entry.tag !== tag) return 'kind-mismatch'
    entry.resolve(value)
    return 'delivered'
  }

  has(sessionId) {
    return this.waiters.has(sessionId)
  }

  /** 当前挂起的门禁类型（'answer' | 'doc' | 'gate'），没有则 null。 */
  kindOf(sessionId) {
    return this.waiters.get(sessionId)?.kind ?? null
  }
}
