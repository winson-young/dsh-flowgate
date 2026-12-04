/**
 * 托管凭据：<cwd>/.dsh-flowgate/scope.json 的读写器。
 *
 * 这份文件是「用户在某个目录上批准过什么」的唯一落盘证据。以前它只写不读——
 * lib/decisions.js 的 commitFrozenScope 是唯一碰它的地方，而判定读的是流程快照
 * flow.scope.data。于是授权跟着流程对象一起生灭：流程一结束，盘上那份文件就成了无人看的留档。
 *
 * 本模块只负责「照实读出来」与「照实写回去」，它不参与任何判定。判定留给下一层，
 * 理由是读盘失败的语义必须只有一份：守卫路径上抛异常等于放行，而每个调用方各自
 * try/catch 的下场是同一件事在不同地方得到不同答案（有的当没签过字放行，有的当拒绝），
 * 用户看到的就是随机性——比完全不托管更糟，因为无法解释、无法预期。
 *
 * 三个失败原因的分工，是本模块最要紧的约定：
 *   missing     文件不存在。这个目录从来没被批准过——「没有凭据」不等于「凭据坏了」，
 *               两者必须分开，否则第一次使用就会被判成损坏。
 *   corrupt     文件在，但内容不是托管凭据（坏 JSON、非对象、缺 warded 标记）。
 *               这是「有凭据但读不懂」，只能拒绝，不能猜。
 *   unreadable  文件在，但读不动（权限、目录、符号链接环、超过上限）。这是环境问题，
 *               与损坏不同：修好权限再试就该通过。
 * 调用方按这三种分开处理，才不会把「环境没配好」和「有人动过凭据」混为一谈。
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { dataRoot, readJsonFile, writeJsonAtomic } from './store.js'
import { stable } from './provenance.js'
import { frozenTermsOf } from './scope.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '9db71b4b9371288fd8338624c41917027d61d566a8431af3095d180b3bc35130'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/** 凭据文件名：与 lib/decisions.js 的落盘形态共用同一个名字。 */
export const WARD_FILENAME = 'scope.json'

/** 格式判别位：只有带这一位的文件才是托管凭据。它是「这份文件长什么样」，不是「现在托管中」。 */
export const WARD_FORMAT_MARK = 'warded'

/** 解除原因的字数上限：够写清「为什么解除」，又不至于让凭据被一段日志撑大。 */
export const RELEASE_REASON_LIMIT = 200

/** 凭据路径：数据目录由 lib/store.js 决定，这里不再抄一遍 .dsh-flowgate。 */
export function wardFile(cwd) {
  return join(dataRoot(cwd), WARD_FILENAME)
}

/** 是不是一颗「托管凭据」的文档形态。判形态不判状态：状态只由 released_at 表达。 */
function isWardDocument(doc) {
  return Boolean(doc) && typeof doc === 'object' && !Array.isArray(doc) && doc[WARD_FORMAT_MARK] === true
}

/**
 * 读回凭据。任何情况都不抛：返回的 ok 为 false 时，reason 说明理由、message 说明现场。
 *
 * 为什么把 errno 翻译成三种原因，而不是原样交给调用方：判定层要回答的是
 * 「这个目录现在受不受约束」，它不该知道 EACCES 与 ELOOP 的区别；而缺凭据与
 * 凭据损坏的区别它必须知道——前者是「这里从来没被批准过」，后者是「有人动过它」。
 */
export function readWard(cwd) {
  const file = wardFile(cwd)
  const read = readJsonFile(file)
  if (!read.ok) {
    const code = read.error?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { ok: false, reason: 'missing', message: WARD_FILENAME + ' 不存在：这个目录还没有被批准过范围。', error: code }
    }
    if (code === 'PARSE') {
      return { ok: false, reason: 'corrupt', message: read.error.message + '。凭据已损坏，无法据此判定范围。', error: code }
    }
    return { ok: false, reason: 'unreadable', message: read.error?.message ?? WARD_FILENAME + ' 读取失败', error: code }
  }
  if (!isWardDocument(read.value)) {
    return {
      ok: false,
      reason: 'corrupt',
      message: WARD_FILENAME + ' 不是托管凭据（缺少 ' + WARD_FORMAT_MARK + ' 标记或形态不对），无法据此判定范围。',
      error: 'FORMAT',
    }
  }
  return { ok: true, doc: read.value, error: null }
}

/**
 * 写回凭据：整体覆盖，走与流程快照同一套原子写。
 *
 * 不做字段合并：凭据是一份完整决定（批准了什么、放弃了什么），合并两份决定会得到
 * 一份谁都没批准过的东西。追加条款走 lib/decisions.js 的补录通道，那里会重新冻结。
 */
export function writeWard(cwd, doc) {
  if (!isWardDocument(doc)) {
    throw new Error('只能写入带 ' + WARD_FORMAT_MARK + ': true 的托管凭据。')
  }
  writeJsonAtomic(wardFile(cwd), doc)
  return doc
}

/**
 * 解除托管：只置解除时刻与原因，条款一个字都不删。
 *
 * 删掉条款的代价是「当初批过什么」永远查不到了，而事后要判断「这个目录能不能信任」
 * 恰恰靠这一份。所以解除是给凭据盖一枚章，不是把它撕掉。
 *
 * 幂等：已经解除过的凭据保留第一次的解除时刻与原因。解除是「一次真实执行」的证据，
 * 后来者再次调用不能把那个时刻改成现在——那等于允许后来者伪造证据时间。
 * 原因必填且不能是空白：半年后看到「这个目录被解除过」，唯一能回答「当时为什么」的就是它。
 */
export function releaseWard(cwd, { reason, at } = {}) {
  const text = typeof reason === 'string' ? reason.trim() : ''
  if (!text) throw new Error('解除托管必须写明原因：这条原因是将来判断「这个目录能不能信任」的依据。')
  const read = readWard(cwd)
  if (!read.ok) return read
  const doc = read.doc
  if (typeof doc.released_at === 'string' && doc.released_at) {
    return { ok: true, doc, alreadyReleased: true }
  }
  const releasedAt = typeof at === 'string' && at ? at : new Date().toISOString()
  const trimmed = text.length > RELEASE_REASON_LIMIT ? text.slice(0, RELEASE_REASON_LIMIT) + '…（超长已截断）' : text
  const next = { ...doc, released_at: releasedAt, release_reason: trimmed }
  writeWard(cwd, next)
  return { ok: true, doc: next, alreadyReleased: false }
}

/**
 * 条款指纹：只盖用户批准过的条款，不盖任何「什么时候」。
 *
 * 剥壳照 lib/scope.js 的 frozenTermsOf，与 flow.scope.data 共用同一份口径——
 * 两处各写一份「哪些字段算元数据」的下场是：某天加固指纹时改了一处，另一处继续
 * 把时间戳算进去，同一份凭据在两处得到两个指纹，然后没有人知道该信哪个（G23）。
 *
 * 读不出、形态不对、含不可序列化的值时抛错：调用方要的是「这份条款的指纹」，
 * 拿不到就不该得到一个能蒙混过关的值。
 */
export function wardDigest(doc) {
  if (!isWardDocument(doc)) throw new Error('只能对托管凭据计算指纹。')
  return createHash('sha256').update(JSON.stringify(stable(frozenTermsOf(doc)))).digest('hex')
}

/** 凭据是否仍然在托管中：只看 released_at，不看有没有条款（解除后条款仍在）。 */
export function wardActive(doc) {
  return isWardDocument(doc) && !(typeof doc.released_at === 'string' && doc.released_at)
}
