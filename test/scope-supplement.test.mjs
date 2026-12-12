/**
 * G69：补录闭环里四处「自己把路堵住」的缺陷。
 *
 * 现场：用户点批准，报「这些命令补进清单了，但没有任何验收标准引用它们」，
 * 提示说「用 flowgate_supplement 把它们挂上去」——而那个工具本身被守卫当成未登记工具拒了。
 * 换成改写对齐确认又被判「验证步骤要改 scope 外的脚本」。两条路都走不通，流程只能放弃。
 *
 * 这里把纯判定固定下来：
 * - flowgate 自己的通道不能再被漏登记拦下，漏登记时的文案也不能教 Agent 去申请只读豁免；
 * - 验证步骤里「用某个脚本核对结果」不算「要改那个脚本」。
 * 需要真实流程存储的两条（不补清申请单、未冻结时收回命令）在 host.test.mjs 里验。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { scopeDenial, unregisteredToolDenial } from '../lib/guard.js'
import { scopeReadiness } from '../lib/acceptance.js'
import { assessCommandSupplement, commandSupplementContext, executionDirectory } from '../lib/scope.js'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const flowAt = (over = {}) => ({
  id: 'f_g69',
  cwd: 'D:/Projects/demo',
  stage: 'S1',
  finished: false,
  scope: { frozen: false, data: null },
  ...over,
})

test('G69：flowgate_supplement 是流程自己的通道，守卫必须放行而不是按未登记工具拒', () => {
  const flow = flowAt()
  assert.equal(scopeDenial(flow, 'flowgate_supplement', {}), null)
  // 同一批补录闭环里的其它通道本来就在登记表里，一起钉住：漏一个就断一条路。
  for (const name of ['flowgate_commands', 'flowgate_allow_tool', 'flowgate_doc', 'flowgate_wait']) {
    assert.equal(scopeDenial(flow, name, {}), null, name)
  }
})

test('G69：flowgate 通道漏登记时的文案说明是插件缺口，不教 Agent 去申请只读豁免', () => {
  const denial = scopeDenial(flowAt(), 'flowgate_not_registered', {})
  assert.ok(denial, '未登记的 flowgate 工具仍按默认拒绝拦下')
  assert.match(denial, /插件漏了一条登记/)
  assert.match(denial, /不要反复重试/)
  // 关键：flowgate 工具改的是流程状态，不接受只读豁免，文案不能把 Agent 引到那条死路。
  assert.doesNotMatch(denial, /flowgate_allow_tool/)
  assert.doesNotMatch(denial, /只读豁免/)
  // 普通未登记工具的文案保持原样：那里申请豁免是正路。
  assert.match(unregisteredToolDenial('unlag_refresh'), /flowgate_allow_tool/)
})

test('G69：验证步骤里「用脚本核对结果」不算要改那个脚本，「改那个脚本」才算', () => {
  const ac = (procedure) => [{
    id: 'AC-1',
    when: '改完模块',
    then: '指纹与源码一致',
    verification: { method: 'unit', procedure, commands: ['npm test'] },
  }]
  const riskOf = (procedure, files = ['lib/guard.js']) => scopeReadiness(ac(procedure), ['npm test'], files)
    .risks.find((item) => item.code === 'procedure-file-outside-scope')
  // 现场那句原话：路径在「用」之后、「重打」之前，最近的是执行动词。
  assert.equal(riskOf('改了 lib 模块之后先用 node scripts/stamp-revisions.mjs 重打模块指纹'), undefined)
  // 换成要改它，仍要报缺口——这条规则不能被放松成「提到脚本就放过」。
  const changing = riskOf('更新 scripts/stamp-revisions.mjs 里的指纹常量')
  assert.ok(changing, '写着要改脚本时必须报缺口')
  assert.deepEqual(changing.files, ['scripts/stamp-revisions.mjs'])
  // 一条分句里既有改又有跑：路径各自归最近的动词。
  assert.equal(riskOf('先跑 node scripts/build.mjs 看输出，再改 lib/guard.js'), undefined)
  assert.equal(riskOf('改 lib/guard.js，再用 node scripts/build.mjs 看输出'), undefined)
  // 反例：路径紧跟在变更动词后面（中间只隔一个 scope 内文件），仍要报它。
  assert.ok(riskOf('改 scripts/stamp-revisions.mjs 之后跑 npm test'))
})

test('G78 命令补录在真实子目录拒绝超宽权限并接收具体命令', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'flowgate-g78-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const subdir = join(root, 'web app')
  mkdirSync(subdir)
  const flow = flowAt({ cwd: root, scopeCycle: { draft: { commands: [] } } })
  const context = commandSupplementContext(flow)
  const directory = executionDirectory(root, subdir)

  const bare = assessCommandSupplement(root, { ...directory, command: '*' }, context)
  assert.equal(bare.ok, false)
  assert.equal(bare.code, 'over-broad-command')
  assert.match(bare.message, /任意命令/)

  const broad = assessCommandSupplement(root, { ...directory, command: 'npm test && npm *' }, context)
  assert.equal(broad.ok, false)
  assert.equal(broad.code, 'over-broad-command')

  const specific = assessCommandSupplement(root, { ...directory, command: 'npm test' }, context)
  assert.equal(specific.ok, true)
  assert.equal(specific.text, 'npm test [web app]')
})
