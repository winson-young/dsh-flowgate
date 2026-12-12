#!/usr/bin/env node
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const NAME = 'dsh-flowgate'
const ROOT_MANIFEST = fileURLToPath(new URL('../package.json', import.meta.url))

function readManifest(path, optional = false) {
  try {
    const data = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('需要 JSON 对象')
    return data
  } catch (error) {
    if (optional && error.code === 'ENOENT') return null
    throw new Error(`无法读取 ${path}（${error.code ?? error.message}）`)
  }
}

function versionOf(path) {
  const { name, version } = readManifest(path)
  if ((name !== undefined && name !== NAME) || typeof version !== 'string' || !version.trim()) {
    throw new Error(`${path} 的插件包名或版本无效`)
  }
  return version
}

function check(profileDir, expected) {
  const profilePath = join(profileDir, 'package.json')
  const profile = readManifest(profilePath, true)
  if (!profile) return { status: 'SKIP', message: `缺少 profile 清单 ${profilePath}` }
  const deps = profile.dependencies
  if (deps !== undefined && (!deps || typeof deps !== 'object' || Array.isArray(deps))) {
    throw new Error(`${profilePath} 的 dependencies 必须是对象`)
  }
  if (!Object.hasOwn(deps ?? {}, NAME)) return { status: 'SKIP', message: `profile 未声明 ${NAME}（${profilePath}）` }
  const spec = deps[NAME]
  if (typeof spec !== 'string' || !spec.trim()) throw new Error(`${profilePath} 的 ${NAME} 依赖声明无效`)
  const local = /^(file|link):(.+)$/.exec(spec)
  if (!local) {
    if (/^(file|link):/.test(spec)) throw new Error(`${profilePath} 的 ${NAME} 本地依赖缺少路径`)
    return { status: 'SKIP', message: `profile 使用非本地依赖 ${spec}（${profilePath}）` }
  }
  const installedPath = join(profileDir, 'node_modules', NAME, 'package.json')
  try {
    const actual = versionOf(installedPath)
    return {
      status: actual === expected ? 'PASS' : 'FAIL',
      message: `仓库版本 ${expected}，已安装版本 ${actual}（${installedPath}）`, spec, kind: local[1],
    }
  } catch (error) {
    return { status: 'FAIL', message: `仓库版本 ${expected}。${error.message}`, spec, kind: local[1] }
  }
}

function printRepair(profileDir, kind) {
  const windows = process.platform === 'win32'
  const quote = (value) => `'${value.replaceAll("'", windows ? "''" : "'\"'\"'")}'`
  if (kind === 'file') {
    const pkgDir = resolve(process.env.FLOWGATE_PKG_DIR || (windows ? 'D:/Plugins/flowgate-pkg' : join(homedir(), '.dsh', 'flowgate-pkg')))
    console.error('从仓库根目录运行发布脚本，生成新包并更新 profile 依赖声明。')
    if (windows) {
      console.error(`  $env:FLOWGATE_PROFILE_DIR = ${quote(profileDir)}`)
      console.error(`  $env:FLOWGATE_PKG_DIR = ${quote(pkgDir)}`)
      console.error('  node scripts/publish.mjs')
    } else {
      console.error(`  FLOWGATE_PROFILE_DIR=${quote(profileDir)} FLOWGATE_PKG_DIR=${quote(pkgDir)} node scripts/publish.mjs`)
    }
    console.error('发布成功后再安装。')
  } else {
    console.error('确认 link: 指向当前仓库，再刷新 profile 的本地链接。')
  }
  console.error(`  pnpm --dir ${quote(profileDir)} install`)
  console.error('安装后重跑检查，完全退出并重启 DSH，然后用 flowgate_status 核对运行态。')
}

function selfTest() {
  const fixture = mkdtempSync(join(tmpdir(), 'flowgate-install-drift-'))
  try {
    const profile = join(fixture, 'package.json')
    const installed = join(fixture, 'node_modules', NAME, 'package.json')
    const probe = () => check(fixture, '2.0.0')
    assert.equal(probe().status, 'SKIP')
    writeFileSync(profile, '{}')
    assert.equal(probe().status, 'SKIP')
    writeFileSync(profile, '{')
    assert.throws(probe, /无法读取/)
    for (const spec of ['file:D:/Plugins/flowgate-pkg/dsh-flowgate-2.0.0.tgz', 'link:../checkout']) {
      writeFileSync(profile, JSON.stringify({ dependencies: { [NAME]: spec } }))
      assert.equal(probe().status, 'FAIL')
      mkdirSync(join(fixture, 'node_modules', NAME), { recursive: true })
      writeFileSync(installed, '{')
      assert.equal(probe().status, 'FAIL')
      writeFileSync(installed, JSON.stringify({ name: NAME, version: '1.0.0' }))
      assert.match(probe().message, /仓库版本 2\.0\.0，已安装版本 1\.0\.0/)
      assert.equal(probe().status, 'FAIL')
      writeFileSync(installed, JSON.stringify({ name: NAME, version: '2.0.0' }))
      assert.equal(probe().status, 'PASS')
      rmSync(installed)
    }
    console.log('PASS 安装漂移自测（file: tgz、link:、缺失、损坏及版本不一致）')
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
}

function main(args) {
  if (args.length === 1 && args[0] === '--self-test') return selfTest()
  if (args.length) throw new Error('用法：node scripts/verify-install-drift.mjs [--self-test]')
  const profileDir = resolve(process.env.FLOWGATE_PROFILE_DIR || join(homedir(), '.dsh', 'profiles', 'desktop'))
  const report = check(profileDir, versionOf(ROOT_MANIFEST))
  const log = report.status === 'FAIL' ? console.error : console.log
  log(`${report.status} ${report.message}`)
  if (report.spec) {
    log(`profile 依赖：${report.spec}`)
    log('检查结果仅反映磁盘上的安装版本。通过 flowgate_status 核对 DSH 已加载的运行态。')
  }
  if (report.status === 'FAIL') {
    printRepair(profileDir, report.kind)
    process.exitCode = 1
  }
}

try {
  main(process.argv.slice(2))
} catch (error) {
  console.error(`FAIL ${error.message}`)
  process.exitCode = 1
}
