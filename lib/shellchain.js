/**
 * 命令链的词法层：把一条命令行拆成 shell 真正会逐段执行的单元。
 *
 * 为什么要单独一层：判定原来只看整条字符串，「两段都只读」和「一段危险」在正则层面
 * 长得一模一样，只能一律拒绝——于是 `git status && git log --oneline -3` 这种纯查看的
 * 组合在四个阶段里都做不到，连写进授权清单都不可能（录入用的是同一道检查）。
 *
 * 拆到段之后，每段单独过白名单：`git status && git log --oneline -3` 能过，
 * `npm test && rm -rf src` 仍然过不去，因为它第二段不合法。
 *
 * 只放开 `&&`。其它分隔符各有各的语义，逐段判定覆盖不了：
 * `;` 无条件继续、`||` 前一段失败后继续、`&` 丢到后台、`|` 换执行体。
 *
 * 引号与反斜杠也在这一层处理掉：`git status "&& rm -rf x"` 里的 `&&` 是参数，
 * 不是分隔符；单引号里的一切都是字面量，双引号里只有 `$(` 与反引号会真的执行。
 *
 * 但「引号里是字面量」不等于「引号里的东西无害」：引号只改变写法，不改变参数含义。
 * `git diff "--output=evil.patch"` 与 `git diff --output=evil.patch` 对 git 是同一件事。
 * 所以每段同时保留两份视图——`masked`（元字符检查用，引号内容抹白）与
 * `effective`（参数含义检查用，引号去掉、转义还原），逃逸检查看后者。
 */
import { isAbsolute } from 'node:path'
import { INLINE_EXEC, PARSE_ONLY, READONLY_QUERY, READONLY_VERSION, executableName, isBoundedCommandWildcard, isRegisteredExecutable } from './ecosystems.js'
import { registerModuleRevision } from './revisions.js'

// 这一层是放行判定的本体：改了它必须让「页面/宿主版本不一致」检查看得见，
// 否则放宽一条白名单可以在 revision 不变的情况下悄悄生效。
export const FLOWGATE_MODULE_REVISION = '55cce6eefa2859cb192dfd319cbd579c247cc515b45f70d40af140f6abcb90c0'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/** 换行是 shell 的命令分隔符，与 `;` 同类。入口单独断言一次，文案才能指认它。 */
export const SHELL_MULTILINE = /[\r\n]/u

/** 一条命令最多允许几段。不设上限等于把一次调用变成一整个脚本。 */
export const CHAIN_SEGMENT_MAX = 4

/**
 * 无害的输出收尾：`2>&1`、`> /dev/null`、`| tail -n 20`、`| head -50`。
 *
 * 这些既不写盘也不换执行体，但原来的逃逸检查把它们和真正的管道一视同仁，
 * 结果是已授权的测试命令 `npm test 2>&1 | tail -20` 永远跑不了。
 * 只剥末尾，且每段形状固定：`npm test | tee out` 剥不动，照旧被拒。
 */
const SHELL_HARMLESS_SUFFIX = /(?:\s*\|\s*(?:head|tail)(?:\s+-n\s*\d+|\s+-\d+)?|\s*[12]?\s*>\s*\/dev\/null|\s*[12]?\s*>&\s*[12])\s*$/u

/** 反复剥到稳定：`npm test 2>&1 | tail -5` 要两层都剥掉。 */
export function stripHarmlessSuffixes(command) {
  let base = command
  for (let guard = 0; guard < 8; guard += 1) {
    const next = base.replace(SHELL_HARMLESS_SUFFIX, '').trim()
    if (next === base) break
    base = next
  }
  return base
}

/**
 * 段内任意位置都无害的重定向：`npm test 2>&1 && npm run lint` 中间那个 `2>&1`。
 *
 * 只在判定副本上抹成空格，段原文保持不动——清单比对与审计要的是用户批准过的原文。
 * 不抹的话，它的 `&` 会被当成后台符号，整条合法命令被误拒。
 */
const HARMLESS_REDIRECT = /(?:\s*[12]?\s*>\s*\/dev\/null)|(?:\s*[12]?\s*>&\s*[12])/gu

/**
 * 段尾的无害管道：`| head`、`| tail -n 20`。
 *
 * 它可能出现在段中间（`git log | head -5 && pwd` 的第一段），
 * 不能只靠 stripHarmlessSuffixes 在段尾剥——那要等切完段才看得到。
 * 前瞻要求后面只剩空白或 `&&`：`| head -5 x` 这种带尾巴的照旧拒。
 */
const HARMLESS_PIPE = /\|\s*(?:head|tail)(?:\s+-n\s*\d+|\s+-\d+)?(?=\s*(?:&&|$))/gu

/**
 * 引号外的分隔符与元字符。命中即拒，但每条都有专属理由：
 * 笼统说一句「可能写盘」对用户是错的，他看到的只是一条查看命令。
 */
const CHAIN_BREAKERS = new Map([
  [';', { code: 'semicolon', label: '`;`', why: '`;` 是无条件接着跑：前一段失败也照样执行下一段，逐段判定管不住它' }],
  ['|', { code: 'pipe', label: '`|`', why: '`|` 把输出交给另一个程序执行；只允许 `| head` / `| tail` 这种纯收尾' }],
  ['&', { code: 'background', label: '`&`', why: '`&` 会把命令丢到后台，调用方拿不到它的结果' }],
  ['`', { code: 'substitution', label: '反引号', why: '反引号会先执行里面的命令' }],
  ['$', { code: 'expansion', label: '`$`', why: '`$(` / `${…}` 会先展开并执行里面的内容' }],
  ['<', { code: 'redirect', label: '`<`', why: '`<` 是输入重定向，会读清单外的文件' }],
  ['>', { code: 'redirect', label: '`>`', why: '`>` 是输出重定向，会把内容写进文件' }],
  ['(', { code: 'subshell', label: '`(`', why: '子 shell 会把里面的一整串当一条命令执行' }],
  [')', { code: 'subshell', label: '`)`', why: '子 shell 会把里面的一整串当一条命令执行' }],
  ['{', { code: 'group', label: '`{`', why: '命令组会把里面的一整串当一条命令执行' }],
  ['}', { code: 'group', label: '`}`', why: '命令组会把里面的一整串当一条命令执行' }],
])

/**
 * 把命令复制一份「判定副本」：引号内与反斜杠转义的内容一律抹成空格。
 *
 * 目的只有一个：让元字符检查只看语法骨架。`git log --grep="fix|bug"` 里的 `|`
 * 是参数的一部分，不是管道；按整条原文判会把它当成逃逸拒掉（彻底版顺带修掉的老毛病）。
 *
 * 单引号里的一切都是字面量，可以整段抹掉。双引号里只有命令替换会真的执行，
 * 所以先查 `$(` 与反引号，其余抹掉。
 */
function maskCommand(command) {
  const chars = command.split('')
  let quote = null
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index]
    if (quote === "'") {
      if (char === "'") quote = null
      else chars[index] = ' '
      continue
    }
    if (quote === '"') {
      if (char === '\\') {
        chars[index] = ' '
        if (index + 1 < chars.length) {
          chars[index + 1] = ' '
          index += 1
        }
        continue
      }
      if (char === '"') {
        quote = null
        continue
      }
      if (char === '`') return { error: CHAIN_BREAKERS.get('`') }
      if (char === '$' && chars[index + 1] === '(') return { error: CHAIN_BREAKERS.get('$') }
      chars[index] = ' '
      continue
    }
    if (char === '\\') {
      chars[index] = ' '
      if (index + 1 < chars.length) {
        chars[index + 1] = ' '
        index += 1
      }
      continue
    }
    if (char === "'" || char === '"') quote = char
  }
  if (quote) {
    return { error: { code: 'unclosed', label: '引号', why: '引号没有闭合，无法确定这条命令的边界' } }
  }
  return { masked: chars.join('') }
}

/**
 * 「shell 真正交给程序的那串参数」：去掉引号、还原反斜杠转义。
 *
 * 判定副本 `masked` 把引号与转义都抹成空白，只适合看「有没有元字符」；
 * 看「程序收到的是什么选项」必须用这一份。反斜杠在 shell 里是转义符，
 * `--outp\ut=x` 交给 git 的仍是 `--output=x`——只抹白不还原的话，
 * 逃逸检查会把选项看成两半，而它照样写盘。
 *
 * 双引号里只有 `$`、反引号、`"`、`\\` 与换行前的反斜杠真的起转义作用，
 * 其余反斜杠原样保留（`git log --grep="a\|b"` 里的 \ 属于正则）。
 */
export function effectiveArguments(command) {
  const text = String(command ?? '')
  const out = []
  let quote = null
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quote === "'") {
      if (char === "'") quote = null
      else out.push(char)
      continue
    }
    if (quote === '"') {
      if (char === '"') {
        quote = null
        continue
      }
      if (char === '\\') {
        const next = text[index + 1]
        if (next !== undefined && '$\`"\\\n'.includes(next)) {
          if (next !== '\n') out.push(next)
          index += 1
          continue
        }
        out.push(char)
        continue
      }
      out.push(char)
      continue
    }
    if (char === '\\') {
      const next = text[index + 1]
      if (next !== undefined) {
        if (next !== '\n') out.push(next)
        index += 1
      }
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      continue
    }
    out.push(char)
  }
  return out.join('')
}

/**
 * 把一条命令行拆成若干段简单命令。
 *
 * 返回的每一段同时给出几样东西：
 * - `text`：用户写的原文，清单比对与审计用；
 * - `base`：原文剥掉无害收尾后的样子，清单比对用；
 * - `masked` / `baseMasked`：判定副本，白名单与元字符检查用；
 * - `effective` / `baseEffective`：参数还原副本（去引号、还原反斜杠），逃逸检查用。
 *
 * @returns {{ok: true, segments: Array<{text: string, masked: string, effective: string, base: string, baseMasked: string, baseEffective: string}>}
 *   | {ok: false, code: string, reason: string, segment?: number}}
 */
export function splitCommandChain(command) {
  const text = String(command ?? '')
  if (SHELL_MULTILINE.test(text)) {
    return { ok: false, code: 'multiline', reason: '多行命令被拒绝：换行是 shell 命令分隔符。请每次提交一条单行命令。' }
  }
  const masked = maskCommand(text)
  if (masked.error) {
    return { ok: false, code: masked.error.code, reason: masked.error.why }
  }
  const chars = masked.masked.split('')
  const blank = (pattern) => {
    for (const match of masked.masked.matchAll(pattern)) {
      for (let index = match.index; index < match.index + match[0].length; index += 1) {
        chars[index] = ' '
      }
    }
  }
  blank(HARMLESS_REDIRECT)
  blank(HARMLESS_PIPE)
  const view = chars.join('')
  const bounds = []
  let start = 0
  for (let index = 0; index < view.length; index += 1) {
    const char = view[index]
    // `&&` 是唯一放行的连接符：前一段成功才跑下一段，语义上可以逐段核对。
    if (char === '&' && view[index + 1] === '&') {
      bounds.push([start, index])
      index += 1
      start = index + 1
      continue
    }
    // `||` 与 `|` 分开说：一个是「前一段失败就换一条跑」，一个是「换执行体」。
    if (char === '|' && view[index + 1] === '|') {
      return {
        ok: false,
        code: 'or',
        reason: '`||` 会在前一段失败后接着跑下一段：那一段永远不会被逐段判定看到',
        at: index,
        segment: bounds.length,
      }
    }
    const breaker = CHAIN_BREAKERS.get(char)
    if (breaker) {
      return { ok: false, code: breaker.code, reason: breaker.why, at: index, segment: bounds.length }
    }
  }
  bounds.push([start, view.length])
  const segments = []
  for (const [from, to] of bounds) {
    const segmentText = text.slice(from, to).trim()
    if (!segmentText) {
      return { ok: false, code: 'empty', reason: '`&&` 两边都必须是完整命令，不能有空段' }
    }
    const segmentMasked = view.slice(from, to).trim()
    const segmentEffective = effectiveArguments(segmentText)
    segments.push({
      text: segmentText,
      masked: segmentMasked,
      effective: segmentEffective,
      base: stripHarmlessSuffixes(segmentText),
      baseMasked: stripHarmlessSuffixes(segmentMasked),
      baseEffective: stripHarmlessSuffixes(effectiveArguments(stripHarmlessSuffixes(segmentText))),
    })
  }
  if (segments.length > CHAIN_SEGMENT_MAX) {
    return {
      ok: false,
      code: 'too-long',
      reason: '一条命令最多用 `&&` 连 ' + CHAIN_SEGMENT_MAX + ' 段，这条有 ' + segments.length + ' 段',
    }
  }
  return { ok: true, segments }
}

/**
 * 只读 shell 白名单。不看阶段，任何时候都放行。
 *
 * 判定单元是「一段简单命令」（已剥无害输出后缀、已抹掉引号内容），所以这里的正则
 * 不需要再操心整条命令行里有没有 `&&`——那是切分器的事。
 * 放在这一层是因为它有三个调用方：主 Agent 的 shellDenial、子代理的 readonlyDenial、
 * 验收记账的 commandAuthorized。三处各写一份，迟早出现「执行放行、记账不认」的分叉（G34）。
 */
export const SHELL_READONLY = /^(?:pwd|ls|cat|head|tail|wc|echo|git\s+(?:status|diff|log|show|rev-parse|ls-files))(?:[ \t]+[^\r\n|;&`$<>]*)?$/u

/**
 * git branch 单独收紧。通用白名单允许尾部带任意参数，于是
 * `git branch -a --delete main` 能借 -a 通过白名单，再把分支删掉。
 * 这里只允许一个只读选项，外加一个不以 - 开头的分支名过滤模式（`git branch --list 'feat*'`）。
 */
export const SHELL_GIT_BRANCH = /^git[ \t]+branch(?:[ \t]*|[ \t]+(?:--list|-a|-v|--show-current)(?:[ \t]+(?!-)[^\r\n|;&`$<>]*)?[ \t]*)$/u

/**
 * 一段简单命令是否属于只读白名单：通用只读、只读 --version、git branch 收紧版、纯解析、
 * 包管理查询子命令。
 *
 * 最后一项（`npm ls` / `npm view` / `pnpm list`）只读依赖树与 registry 元数据，不写盘、
 * 不执行项目代码，属于「先看一眼」而不是「申请一条授权」。它登记在 lib/ecosystems.js 的
 * 生态表里：包管理器的查询子命令是生态知识，塞进上面那张通用命令表会让它混进 npm 这类
 * 特定工具的名字。判定仍然只在这一处，三个调用方一起变（G34）。
 */
export function readonlyCommandOk(command) {
  return SHELL_READONLY.test(command) || READONLY_VERSION.test(command) ||
    SHELL_GIT_BRANCH.test(command) || PARSE_ONLY.test(command) || READONLY_QUERY.test(command)
}

/**
 * 清单条目末尾的目录后缀：`npm run build [packages/web]`。
 *
 * 方括号前必须至少一个空白，避免把 `node --check a[0].js` 这类参数当后缀。
 * 后缀本身不是要执行的命令，剥掉它剩下的才是匹配对象；执行时用的永远是剥掉后的原文。
 * 放在这一层是因为「条目里的命令」与「执行时的命令」必须用同一套词法去读——
 * 各写一份正则，迟早出现一边认得出后缀、另一边把后缀当成命令的一部分。
 */
export const SCOPE_DIR_SUFFIX = /\s+\[([^[\]]*)\]\s*$/u

/** 目录后缀归一：相对流程根、posix 分隔符、根写作 `.`；越界或绝对路径返回 null。 */
export function normalizeScopeDir(value) {
  const raw = String(value ?? '').trim().replaceAll('\\', '/')
  if (!raw) return null
  // 控制字符（换行、制表符、NUL）一律判无效：trim 只去掉首尾空白，`[a\nb]` 这种后缀会把
  // 换行留在目录名中间存进清单。commandDirKey 算出来的是真实路径，带换行的目录名和任何
  // 真实 cwd 都比不上，条目看着在清单里、实际永不生效——和「含换行的命令」是同一类问题：
  // 用户以为授权过了，执行侧永远拒。
  if (/[\u0000-\u001f\u007f]/u.test(raw)) return null
  if (raw === '.' || raw === './') return '.'
  if (isAbsolute(raw) || /^[A-Za-z]:/u.test(raw)) return null
  const parts = []
  for (const segment of raw.split('/')) {
    if (!segment || segment === '.') continue
    // 目录后缀只认流程根之内：`..` 等于把授权范围交回给执行时的 cwd。
    if (segment === '..') return null
    parts.push(segment)
  }
  return parts.length ? parts.join('/') : '.'
}

/** 条目里的命令部分：剥掉目录后缀。后缀本身合法与否由调用方判定（那要看流程根）。 */
export function scopeEntryCommand(entry) {
  const text = String(entry ?? '').trim()
  const match = SCOPE_DIR_SUFFIX.exec(text)
  return match ? text.slice(0, match.index).trim() : text
}

/** G78：按执行侧命令段检查清单。保留对紧贴命令的旧式目录标记的体检。 */
export function broadCommandIssue(command) {
  const text = String(command ?? '').replace(/[ \t]*\[[^\[\]]*\][ \t]*$/u, '').trim()
  const chain = splitCommandChain(text)
  return broadSegmentIssue(chain.ok ? chain.segments : [{ base: text }])
}

export function isBroadCommand(command) {
  return Boolean(broadCommandIssue(command))
}

export function broadSegmentIssue(segments) {
  for (const [index, { base }] of segments.entries()) {
    const pattern = base.trim().replace(/\s+/gu, ' ')
    if (!pattern.endsWith('*') || isBoundedCommandWildcard(pattern)) continue
    const scope = pattern === '*' ? '裸星号会授权任意命令' : '通配会授权整组前缀匹配的命令'
    return '第 ' + (index + 1) + ' 段「' + pattern + '」' + scope + '。请列出具体要运行的命令。'
  }
  return ''
}

// 只解析静态字面量。前导 ./ 和整词引号不会改变这个相对路径的含义。
// 绝对路径、反斜杠、嵌套的点路径与其他选项保持现有的精确写法。
const NODE_SCRIPT_WORD = /^(?:[A-Za-z0-9_@.-][A-Za-z0-9_@. -]*\/)*[A-Za-z0-9_@.-][A-Za-z0-9_@. -]*\.(?:cjs|mjs|js)$/u

export function localNodeScript(command) {
  const match = /^node[ \t]+(?:(--test)[ \t]+)?(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^ \t\r\n]+))$/u.exec(command)
  if (!match) return null
  const path = (match[2] ?? match[3] ?? match[4]).replace(/^\.\//u, '')
  if (!NODE_SCRIPT_WORD.test(path) || path.startsWith('-')) return null
  if (path.split('/').some((part) => part === '.' || part === '..' || part.endsWith(' ') || part.endsWith('.'))) return null
  return { mode: match[1] ? 'test' : 'run', path }
}

/**
 * 把一条命令拆成「可执行体身份 + 参数」。
 *
 * 清单里写 `node test/x.mjs`，实际执行时常常是 `C:\...\node.exe test/x.mjs`：
 * 同一个解释器、同一条命令，只因为路径写法不同就被判成「清单外」。
 */
function nodeScriptIdentity(command) {
  const match = /^("[^"]*"|'[^']*'|[^ \t]+)[ \t]+(.+)$/u.exec(command)
  if (!match || executableName(match[1]) !== 'node') return null
  const script = localNodeScript('node ' + match[2])
  return script ? { head: match[1], rest: match[2], script } : null
}

export function commandIdentity(command) {
  const trimmed = String(command ?? '').trim().replace(/\s+/gu, ' ')
  const match = /^("[^"]*"|'[^']*'|\S+)([\s\S]*)$/u.exec(trimmed)
  if (!match) return null
  const head = match[1].replace(/^["']|["']$/gu, '')
  return {
    head,
    name: executableName(head),
    rest: match[2].trim(),
    registered: isRegisteredExecutable(head),
  }
}

/**
 * 一条命令的规范写法：全系统只认这一个长相。
 *
 * 用户批准时看到的是原文（`npm test 2>&1 | tail -20`），执行时拼出来的又是另一种写法
 * （`C:\...\node.exe test/x.mjs`），验收证据里 Agent 可能写成第三种。原来三处各比各的，
 * 于是同一条命令「执行放行、验收不认账」。这个函数把三种写法压成同一串：
 *
 * 1. 空白归一——`npm  test` 与 `npm test` 是同一条；
 * 2. 剥无害输出收尾——`2>&1`、`| tail -20` 不改变命令做什么，不该成为身份的一部分；
 * 3. 可执行名归一——`C:\...\node.exe test.mjs` 与 `node test.mjs` 是同一条。
 *
 * 只对登记过的可执行体做第 3 步（commandIdentity 负责），否则任意同名脚本都能借用授权。
 * 返回空串表示这条命令剥完什么也不剩（例如只有 `2>&1`），调用方应当报错而不是存下来。
 *
 * @param {string} command 命令原文，不含目录后缀
 * @returns {string} 规范写法
 */
export function normalizeCommand(command) {
  const raw = String(command ?? '').trim()
  const base = stripHarmlessSuffixes(raw)
  const chain = splitCommandChain(base)
  if (chain.ok && chain.segments.some((segment) => nodeScriptIdentity(segment.base))) return base
  const compact = raw.replace(/\s+/gu, ' ')
  if (!compact) return ''
  const stripped = stripHarmlessSuffixes(compact).trim().replace(/\s+/gu, ' ')
  if (!stripped) return ''
  const identity = commandIdentity(stripped)
  // 未登记的可执行体保持原文：归一解释器路径等于让任意同名脚本借用清单里的授权。
  if (!identity?.registered) return stripped
  return identity.rest ? identity.name + ' ' + identity.rest : identity.name
}

const BOUNDED_RUN = /^(npm|pnpm)[ \t]+run[ \t]+([A-Za-z0-9_][A-Za-z0-9_.:-]*)(?:[ \t]+--(?:[ \t]+[^\r\n]*?)?)?[ \t]*$/u

/** G80：通配只代替一个字面脚本名。包管理器选项须作为具体命令单独审批。 */
function boundedWildcardMatch(pattern, command) {
  const invocation = BOUNDED_RUN.exec(command.trim())
  return Boolean(invocation && pattern.toLowerCase().startsWith(invocation[1] + ' '))
}

/** 拒绝时提示如何把请求改成已批准的脚本形式。 */
export function boundedRunHint(command) {
  if (!/^(?:npm|pnpm)[ \t]+(?:[^ \t]+[ \t]+)*run(?:[ \t]|$)/u.test(command) || BOUNDED_RUN.test(command)) return ''
  return '脚本通配只接受一个明确的脚本名，脚本参数请放在 -- 之后。包管理器选项须写成具体命令单独审批。'
}

/**
 * 两条命令是不是「同一条」：空白归一、有界脚本通配、可执行名归一。
 *
 * `pattern` 来自清单（用户批准过的那一条），`command` 来自实际执行。
 * 解释器身份归一化只对登记表里的可执行名生效：没登记的名字仍按原文精确比较，
 * 否则任意同名脚本都能借用清单里的授权。
 */
export function sameCommand(pattern, command) {
  const localPattern = nodeScriptIdentity(pattern)
  const localCommand = nodeScriptIdentity(command)
  if (localPattern && localCommand) {
    // 绝对解释器仍可使用旧的同名比较，参数原文必须一致。只有裸 node 可叠加新路径等价。
    if (localPattern.rest === localCommand.rest) return true
    if (localPattern.head !== 'node' || localCommand.head !== 'node') return false
    // 含空格、@ 或单引号的词只能按字面写法比较，避免跨 shell 扩张其语义。
    const unambiguous = ({ rest, script }) => !/[ @]/u.test(script.path) && !rest.includes("'")
    return unambiguous(localPattern) && unambiguous(localCommand)
      && localPattern.script.mode === localCommand.script.mode && localPattern.script.path === localCommand.script.path
  }
  const patternText = String(pattern ?? '').trim().replace(/\s+/gu, ' ')
  if (!patternText) return false
  const rawCommand = String(command ?? '')
  if (patternText.endsWith('*')) {
    return isBoundedCommandWildcard(patternText) && boundedWildcardMatch(patternText, rawCommand)
  }
  const wantText = rawCommand.trim().replace(/\s+/gu, ' ')
  if (patternText === wantText) return true
  const want = commandIdentity(wantText)
  if (!want?.registered) return false
  const have = commandIdentity(patternText)
  if (!have?.registered || have.name !== want.name) return false
  return have.rest === want.rest
}

/**
 * 一条链是否被清单覆盖。
 *
 * 两种形状都算：
 * ① 整条链作为一条条目被批准过（`git status && git log --oneline -3` 原文写进清单）；
 * ② 每一段各自被单独批准过（清单里分别有 `npm test` 与 `npm run lint`）。
 *
 * 不认「清单里有一条 `npm test`，于是 `npm test && npm run lint` 也算过」这种部分覆盖：
 * 用户批准的是那一条命令，不是「以它开头的任意组合」。
 *
 * @param {Array<{base: string}>} segments 已切分的段
 * @param {string[]} allowed 已按目录筛过的清单条目命令
 */
export function chainCoveredBy(segments, allowed) {
  const want = (Array.isArray(segments) ? segments : []).map((segment) => segment.base)
  if (!want.length) return false
  const entries = []
  for (const command of Array.isArray(allowed) ? allowed : []) {
    const parsed = splitCommandChain(command)
    if (parsed.ok && !broadSegmentIssue(parsed.segments)) entries.push(parsed.segments.map((segment) => segment.base))
  }
  if (!entries.length) return false
  if (entries.some((entry) => entry.length === want.length && entry.every((command, index) => sameCommand(command, want[index])))) {
    return true
  }
  return want.every((command) => entries.some((entry) => entry.length === 1 && sameCommand(entry[0], command)))
}

/**
 * 一条命令是否被清单覆盖——「清单里有没有这条」的唯一判定。
 *
 * 验收体检原来用 `commandList.includes(command)` 做严格字符串相等，于是清单里存的是
 * `npm test 2>&1 | tail -20`、验收证据写 `npm test` 时，执行侧放行、体检侧报
 * 「引用了清单之外的命令」，scope 卡在 S1 批不了。同一个问题在执行侧早已用覆盖规则解决，
 * 这里只是把同一套规则暴露成体检能直接调的入口。
 *
 * @param {string[]} commands 清单条目（可带目录后缀）
 * @param {string} command 待判定的命令
 */
export function commandCoveredBy(commands, command) {
  const raw = String(command ?? '').trim()
  const splitEntry = (value) => {
    const text = String(value ?? '').trim()
    const suffix = SCOPE_DIR_SUFFIX.exec(text)
    return { command: scopeEntryCommand(text), dir: suffix ? normalizeScopeDir(suffix[1]) : '.' }
  }
  const wanted = splitEntry(raw)
  const chain = splitCommandChain(wanted.command)
  const local = chain.ok && chain.segments.some((segment) => nodeScriptIdentity(segment.base))
  const allowed = (Array.isArray(commands) ? commands : [])
    .map(splitEntry)
    .filter((entry) => !local || (wanted.dir !== null && entry.dir === wanted.dir))
    .map((entry) => entry.command)
    .filter(Boolean)
  if (!allowed.length) return false
  if (local) return chainCoveredBy(chain.segments, allowed)
  // 待判定的这一侧也可能是「清单条目形态」：验收标准里的 verification.commands 按约定要
  // 连目录后缀一起照抄（`npm run build [packages/web]`），执行侧传进来的则是真实命令。
  // 两种形态都要认：先按原文判，再按剥掉后缀的形态判一次。
  const candidates = [raw]
  const withoutDir = scopeEntryCommand(raw)
  if (withoutDir && withoutDir !== raw) candidates.push(withoutDir)
  for (const candidate of candidates) {
    const parsed = splitCommandChain(candidate)
    if (parsed.ok && chainCoveredBy(parsed.segments, allowed.map(normalizeCommand))) return true
  }
  return false
}

/**
 * 段内自己就能写盘或执行任意代码的痕迹。
 *
 * 链式分隔符已经由切分拦掉了，这里只剩两类：
 * `--output`（把内容写进任意文件）与解释器内联（`-e` / `-c` / `-Command`）。
 *
 * 看的是 `effective`（引号去掉、转义还原之后的那串参数），不是 `masked`：
 * `git diff "--output=evil.patch"` 与 `git diff --output=evil.patch` 对 git 是同一件事，
 * 只查抹白副本会看不见引号里的选项，等于给出「加一对引号就绕过」的通道。
 * 引号里的普通文字（`--grep="fix|bug"`）不会命中这两条，因为这里只找选项本身。
 *
 * @returns {string|null} 命中时的中文说明，未命中返回 null
 */
export function segmentEscape(segment) {
  const view = segment.baseEffective ?? segment.baseMasked ?? ''
  if (/(?:^|\s)--output(?:=|\s)/u.test(view)) return '把输出写进文件的选项（--output），等价于写盘或执行任意代码'
  if (INLINE_EXEC.test(view)) return '解释器内联执行（-e / -c / -Command 这类），等价于执行任意代码'
  return null
}

/**
 * 这一段的逃逸属于哪一类。
 *
 * 光有 `segmentEscape` 那句中文不够用：两个调用方要说的话完全不同。执行侧讲「现在还能做什么」，
 * 录入侧讲「清单条目的规则」，把同一句说明塞进两边，只能得到一句放之四海皆准、于是谁都用不上的话。
 * 所以这里只回答分类，措辞留给各自的调用方——与本文件其余判定一样，事实留在一处（G34）。
 *
 * 为什么不按「危险等级」分：两类都是任意代码执行，分等级只会让人以为有一类比较安全（G68）。
 * 分开的唯一理由是**出路不同**：内联执行有只读等价物（读取工具与 `node --check`），
 * 写文件选项没有——它要达成的效果本身就是写盘，而降级成写盘只会让越界发生在文件工具那条本该被拒的路上。
 */
export function escapingCommandKind(segment) {
  const view = segment?.baseEffective ?? segment?.baseMasked ?? ''
  if (/(?:^|\s)--output(?:=|\s)/u.test(view)) return 'output'
  if (INLINE_EXEC.test(view)) return 'inline'
  return null
}
