import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../scripts/verify-invariants.mjs', import.meta.url))
const serviceModule = new URL('../lib/index.js', import.meta.url).href

function runWithViewMutation(field, transform) {
  // 预加载只在子进程里改动真实视图的输出。校验入口、投影和冻结数据仍走正常路径。
  const preload = `import { WorkbenchService } from ${JSON.stringify(serviceModule)}
const viewOf = WorkbenchService.prototype.view
WorkbenchService.prototype.view = function (sessionId) {
  const view = viewOf.call(this, sessionId)
  const field = ${JSON.stringify(field)}
  const transform = ${transform}
  return { ...view, scope: { ...view.scope, [field]: transform(view.scope[field]) } }
}`
  return spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload), cli], {
    encoding: 'utf8',
    timeout: 15_000,
  })
}

test('G53：真实 CLI 拒绝服务视图多报已存在的文件', () => {
  const result = runWithViewMutation('files', '(files) => [...files, files[0]]')
  assert.ifError(result.error)
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /\[scope-extra\] service\.view\.scope\.files 多出 "src\/入口\.js" ×1/u)
})

test('G53：真实 CLI 拒绝服务视图少报一条重复命令', () => {
  const result = runWithViewMutation('commands', '(commands) => commands.slice(1)')
  assert.ifError(result.error)
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /\[scope-missing\] service\.view\.scope\.commands 缺少 "npm run check" ×1/u)
})
