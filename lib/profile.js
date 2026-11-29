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

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { declaredEcosystems, resolveExecutable } from './ecosystems.js'
import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '5dab7aad6177a21d0804ea713342cedffec4f7b925d3a3a2b6b0f2d3082df799'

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
  for (const [name, files] of runners) {
    if (files.some(has)) profile.testRunners.push(name)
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
  return profile
}
