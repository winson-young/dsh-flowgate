/**
 * 一条命令跑真实浏览器里的界面断言：docs/capture-ui.mjs 需要一个能新建标签页的
 * Chromium 调试端点，而 DSH 桌面端（Electron）不支持 PUT /json/new，所以这里
 * 拉起一个独立的 headless Chrome/Edge，用完再关掉。
 *
 * 已就绪的端点会被直接复用，不会被关闭：连接别人启动的浏览器时，脚本只做只读操作。
 *
 * 用法：node scripts/run-ui.mjs [--verify-only|--questions-only] [其他 capture-ui 参数]
 *   --cdp <HTTP地址>    直接复用已就绪的 CDP 端点，例如 http://127.0.0.1:9229
 *   --browser <可执行>  指定 Chromium 系浏览器，默认依次查找 Chrome、Edge
 *   --port <端口>       CDP 端口，默认 9229
 *   --profile <目录>    用户数据目录，默认 <项目>/.dsh-flowgate/ui-profile
 *   --clean             跑完后删除用户数据目录
 *   --help              显示本帮助
 *
 * 退出码与 capture-ui.mjs 一致：断言有失败或异常时为 1。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const argv = process.argv.slice(2)
const valueOf = name => {
  const index = argv.indexOf(name)
  if (index < 0) return undefined
  const value = argv[index + 1]
  return value && !value.startsWith('--') ? value : undefined
}
const owned = new Set(['--cdp', '--browser', '--port', '--profile'])
const passthrough = argv.filter((arg, index) => !owned.has(arg) && !owned.has(argv[index - 1]))

if (argv.includes('--help')) {
  console.log(`用法：node scripts/run-ui.mjs [参数]

在真实 Chromium 里跑 docs/capture-ui.mjs 的界面断言：探测或启动一个带 CDP 调试端口的
浏览器，跑完把本次拉起的实例关掉。连接已有实例时不会关闭它。

  --cdp <HTTP地址>    复用已就绪的 CDP 端点，例如 http://127.0.0.1:9229
  --browser <可执行>  指定 Chromium 系浏览器，默认依次查找 Chrome、Edge
  --port <端口>       CDP 端口，默认 9229
  --profile <目录>    用户数据目录，默认 <项目>/.dsh-flowgate/ui-profile
  --clean             跑完后删除用户数据目录
  --help              显示本帮助

其余参数原样传给 docs/capture-ui.mjs，例如 --verify-only（不出图，只跑断言）
或 --questions-only（只跑提问相关场景）。

示例：
  npm run test:ui
  node scripts/run-ui.mjs --verify-only --clean`)
  process.exit(0)
}

const port = Number(valueOf('--port') ?? 9229)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('--port 必须是 1 到 65535 之间的整数：' + valueOf('--port'))
const profileDir = path.resolve(valueOf('--profile') ?? path.join(projectRoot, '.dsh-flowgate', 'ui-profile'))
const explicitEndpoints = [valueOf('--cdp')].filter(Boolean)
const endpoints = explicitEndpoints.length ? explicitEndpoints : ['http://127.0.0.1:' + port]

const probe = async endpoint => {
  try {
    const response = await fetch(endpoint + '/json/version', { signal: AbortSignal.timeout(2000) })
    return response.ok ? await response.json() : null
  } catch {
    return null
  }
}
const locateBrowser = () => {
  const explicit = valueOf('--browser') ?? process.env.FLOWGATE_BROWSER
  if (explicit) {
    if (!existsSync(explicit)) throw Error('浏览器不存在：' + explicit)
    return explicit
  }
  const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)
  const relatives = [
    'Google/Chrome/Application/chrome.exe',
    'Microsoft/Edge/Application/msedge.exe',
  ]
  for (const root of roots) for (const relative of relatives) {
    const candidate = path.join(root, relative)
    if (existsSync(candidate)) return candidate
  }
  throw Error('找不到 Chrome 或 Edge。请用 --browser 指定可执行文件，或设置 FLOWGATE_BROWSER；也可以用 --cdp 复用已启动的浏览器。')
}

// 复用已有实例：不启动、不关闭，只借用调试端点。
let running = null
let endpoint = endpoints[0]
for (const candidate of endpoints) {
  const version = await probe(candidate)
  if (version) { running = version; endpoint = candidate; break }
}
if (running) {
  console.log('复用已就绪的 CDP 端点：' + endpoint + '（浏览器：' + (running.Browser ?? '未知') + '），跑完不会关闭它。')
}

let child = null
if (!running) {
  const browser = locateBrowser()
  if (existsSync(profileDir) === false) mkdirSync(profileDir, { recursive: true })
  const launchArgs = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--allow-file-access-from-files',
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + profileDir,
    'about:blank',
  ]
  console.log('浏览器：' + browser)
  console.log('启动参数：' + launchArgs.join(' '))
  child = spawn(browser, launchArgs, { stdio: 'ignore' })
  child.on('error', error => { console.error('启动浏览器失败：' + error.message); process.exit(1) })
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 400))
    const version = await probe(endpoint)
    if (version) { running = version; break }
  }
  if (!running) {
    child?.kill()
    throw Error('等待 30 秒后 ' + endpoint + ' 仍不可用。常见原因：端口被占用、浏览器拒绝无头模式、或该浏览器不是 Chromium 系。')
  }
  console.log('CDP 就绪：' + endpoint + '（浏览器：' + (running.Browser ?? '未知') + '）')
}

const child_env = { ...process.env, FLOWGATE_CDP: endpoint }
const capture = path.join(projectRoot, 'docs', 'capture-ui.mjs')
const runner = spawn(process.execPath, [capture, ...passthrough], { cwd: projectRoot, stdio: 'inherit', env: child_env })
const exitCode = await new Promise(resolve => runner.on('close', code => resolve(code ?? 1)))

if (child) {
  child.kill()
  if (argv.includes('--clean')) {
    try { rmSync(profileDir, { recursive: true, force: true }) } catch (error) { console.error('清理用户数据目录失败：' + error.message) }
  }
}
process.exit(exitCode)
