/**
 * dsh-flowgate · 项目体检
 *
 * 只读地看一眼仓库：有没有 package.json、有哪些脚本、跑哪种测试框架、登记了哪些生态，
 * 以及「这个可执行文件在这台机器上到底解析得到吗」。
 *
 * 之所以单独成模块：这里每一行都在读外部世界（磁盘、PATH），
 * 与流程状态机毫无关系，混在一起会让「流程怎么推进」与「机器上装了什么」互相干扰。
 * 它只读，绝不写盘。
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { declaredEcosystems, resolveExecutable } from './ecosystems.js'
import { README_HEAD_BYTES } from './limits.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '92824780060531ed1cc0fb5c2bbd4d69f0d8ad8bd070fce3530f6fa15056234c'

registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

export function projectProfile(cwd) {
  const profile = { hasPackageJson: false, scripts: {}, testRunners: [], hasTsConfig: false, hasMakefile: false, ecosystems: [], resolveExecutable: null }
  const readJson = (name) => {
    try {
      const raw = JSON.parse(readFileSync(join(cwd, name), 'utf8'))
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null
    } catch {
      return null
    }
  }
  const pkg = readJson('package.json')
  if (pkg) {
    profile.hasPackageJson = true
    const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {}
    for (const [name, value] of Object.entries(scripts)) {
      if (typeof value === 'string') profile.scripts[name] = value.slice(0, 200)
    }
  }
  const has = (name) => existsSync(join(cwd, name))
  profile.hasTsConfig = has('tsconfig.json')
  profile.hasMakefile = has('Makefile') || has('makefile')
  const runners = [
    ['vitest', ['vitest.config.ts', 'vitest.config.js', 'vitest.config.mts']],
    ['jest', ['jest.config.js', 'jest.config.ts', 'jest.config.mjs', 'jest.config.cjs']],
    ['playwright', ['playwright.config.ts', 'playwright.config.js']],
    ['mocha', ['.mocharc.json', '.mocharc.yml', '.mocharc.yaml', '.mocharc.js']],
    ['karma', ['karma.conf.js']],
    ['pytest', ['pytest.ini', 'pyproject.toml', 'tox.ini']],
    ['go', ['go.mod']],
    ['cargo', ['Cargo.toml']],
  ]
  profile.testRunnerFiles = {}
  for (const [name, files] of runners) {
    const hit = files.find(has)
    if (hit) {
      profile.testRunners.push(name)
      profile.testRunnerFiles[name] = hit
    }
  }
  // 生态登记：仓库里出现了哪个生态的标志文件，体检才去核对它的可执行文件。
  // 空目录里写 `node test/x.mjs` 本来就无从判断，跳过比误报更有用。
  let entries = []
  try { entries = readdirSync(cwd) } catch { entries = [] }
  profile.ecosystems = declaredEcosystems(entries)
  // PATH 就是 shell 子进程继承的那一份：宿主进程能解析到的可执行文件，shell 里才跑得起来。
  // 这是本轮踩坑的根因——原来的体检只问「这个 npm script 名存在吗」，
  // 从不问「这个可执行文件在这台机器上有没有」，于是裸 node 一路通过 S1，到 S2 才 127。
  const pathDirs = String(process.env.PATH ?? process.env.Path ?? '').split(delimiter).filter(Boolean)
  const pathext = String(process.env.PATHEXT ?? '').split(';').filter(Boolean)
  const resolved = new Map()
  profile.resolveExecutable = (token) => {
    const key = String(token ?? '').trim()
    // cwd 一起传：清单里的 `./gradlew` 这类相对路径要相对仓库根解析，不能按宿主进程 cwd。
    if (!resolved.has(key)) resolved.set(key, resolveExecutable(key, { cwd, platform: process.platform, pathDirs, pathext }))
    return resolved.get(key)
  }
  // 清单条目的目录后缀（`npm run build [packages/web]`）说明它要在哪个目录跑（G60），
  // 那个目录的 scripts 才是它真正会执行的东西。只读根 package.json 会把 monorepo 里
  // 一条完全正确的命令判成「脚本不存在」——误报的代价是反复退回 S1，而 Agent 无从反驳：
  // 它写的是对的，系统说不对。
  const scriptCache = new Map()
  profile.readScripts = (dir) => {
    const key = String(dir ?? '.').trim() || '.'
    if (scriptCache.has(key)) return scriptCache.get(key)
    // 目录后缀只认流程根之内（normalizeScopeDir 已挡一次），这里再挡一次：
    // 体检读的是「这份 scope 会碰到的仓库」，不能变成任意路径探测器。
    const base = key === '.' ? '' : key
    let result = { found: false, scripts: {} }
    if (!base.split('/').includes('..')) {
      const pkg = readJson(base ? join(base, 'package.json') : 'package.json')
      if (pkg) {
        const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {}
        const copy = {}
        for (const [name, value] of Object.entries(scripts)) {
          if (typeof value === 'string') copy[name] = value.slice(0, 200)
        }
        result = { found: true, scripts: copy }
      }
    }
    scriptCache.set(key, result)
    return result
  }
  // 脚本体里点名的相对路径在不在。只回答「这个路径存不存在」，不判断它是不是
  // 脚本该有的样子——那是运行期的事；目录也算存在（`node --test test/` 是合法写法）。
  // dir 是命令的执行目录：`packages/web` 里 package.json 的 `node build.mjs`
  // 指的是 `packages/web/build.mjs`，按流程根去查会稳定误报。
  profile.hasPath = (relPath, dir = '.') => {
    const raw = String(relPath ?? '').trim()
    if (!raw || raw.includes('\0')) return false
    const normalized = raw.replaceAll('\\', '/')
    if (normalized.startsWith('/') || /^[A-Za-z]:/u.test(normalized)) return false
    const baseParts = String(dir ?? '.').split('/').filter((part) => part && part !== '.')
    const relParts = normalized.split('/').filter((part) => part && part !== '.')
    const all = [...baseParts, ...relParts]
    if (!relParts.length || all.includes('..')) return false
    try {
      statSync(join(cwd, ...all))
      return true
    } catch {
      return false
    }
  }
  // 工作区子包（monorepo）：清单里的 `npm run build [packages/web]` 属于子包。
  // 候选表不覆盖子包，就等于在最容易写错的那一类命令上不覆盖——根目录的
  // scripts 里找不到 build，Agent 只能凭印象编一个。
  // 只认精确目录与 `dir/*` 一层通配：`**` 展开的规模不受控，而候选表要能一屏读完。
  profile.workspaceDirs = []
  try {
    const raw = pkg && pkg.workspaces
    const patterns = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.packages) ? raw.packages : [])
    const picks = []
    for (const pattern of patterns.slice(0, 20)) {
      const text = String(pattern ?? '').replaceAll('\\', '/').replace(/\/+$/u, '').trim()
      if (!text) continue
      if (text.endsWith('/*')) {
        const base = text.slice(0, -2)
        let names = []
        try { names = readdirSync(join(cwd, base)) } catch { names = [] }
        for (const name of names.slice(0, 50)) {
          const dir = base + '/' + name
          if (has(join(dir, 'package.json'))) picks.push(dir)
        }
      } else if (!text.includes('*') && has(join(text, 'package.json'))) {
        picks.push(text)
      }
    }
    profile.workspaceDirs = [...new Set(picks)].slice(0, 20)
  } catch { profile.workspaceDirs = [] }
  return profile
}

/**
 * 这个仓库到底是干什么的（R25）。
 *
 * 追问要贴合项目，Agent 得先知道项目是什么。仓库自己写下的两处最靠谱：
 * package.json 的 name / description、README 的一级标题。只读这两处，不猜，
 * 也不拿目录名编一个出来——编错的项目背景会让 Agent 问得比没有还偏。
 *
 * 返回值是能直接插进给 Agent 的话里的一整行；什么都没读到就返回 null，
 * 调用方按 null 跳过，不要留一行空的项目背景。
 */
export function projectSummary(cwd) {
  const readJson = (name) => {
    try {
      const raw = JSON.parse(readFileSync(join(cwd, name), 'utf8'))
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null
    } catch {
      return null
    }
  }
  const pkg = readJson('package.json')
  const name = pkg && typeof pkg.name === 'string' ? clip(pkg.name.trim(), 60) : ''
  const describe = pkg && typeof pkg.description === 'string' ? clip(pkg.description.trim(), 200) : ''
  const heading = readmeHeading(cwd)
  // README 一级标题常常就是项目名本身，与 name 重复时不再当描述用。
  const label = describe || (heading && heading !== name ? heading : '')
  let intro = ''
  if (name && label) intro = '这个仓库是「' + name + '」——' + label + '。'
  else if (name) intro = '这个仓库叫「' + name + '」。'
  else if (label) intro = '这个仓库：' + label + '。'
  if (!intro) return null
  return '项目背景：' + intro + '追问时用这个项目的说法——不要用类名、函数名、文件路径这类只有翻过代码的人才懂的词。'
}

/** 截断到 max 个字符，超出补省略号；空值原样返回空串。 */
function clip(value, max) {
  if (!value || value.length <= max) return value ?? ''
  return value.slice(0, max - 1) + '…'
}

/** README 的一级标题：仓库最想让人先读到的那一行。前 40 行找不到就放弃。 */
function readmeHeading(cwd) {
  let entries = []
  try { entries = readdirSync(cwd) } catch { return '' }
  const file = entries.find((entry) => /^readme(?:\.[a-z]+)?$/iu.test(entry))
  if (!file) return ''
  let text = ''
  try { text = readFileSync(join(cwd, file), 'utf8').slice(0, README_HEAD_BYTES) } catch { return '' }
  for (const line of text.replace(/^\uFEFF/u, '').split(/\r?\n/u).slice(0, 40)) {
    const match = /^#\s+(.+?)\s*#*$/u.exec(line.trim())
    if (match) return clip(match[1].trim(), 80)
  }
  return ''
}

