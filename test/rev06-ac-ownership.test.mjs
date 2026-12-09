import assert from 'node:assert/strict'
import test from 'node:test'
import { acceptanceIds, classifyFinding } from '../lib/decisions.js'

// REV-06：评审发现的 ac 归属要与验收证据同一条 normalizeAc 口径——
// 大小写漂移不改变归属，「对不上任何标准」的降级只留给真没挂上的。
const flowOf = (ids) => ({
  cwd: 'D:/proj',
  scope: { data: {
    acceptance_criteria: ids.map((id) => ({ id })),
    in_scope: { files_expected_to_change: ['src/ui.js'] },
  } },
})

test('评审发现的 ac 编号大小写写错仍挂得上验收标准', () => {
  const flow = flowOf(['AC-1', 'AC-2'])
  assert.deepEqual([...acceptanceIds(flow)].sort(), ['AC-1', 'AC-2'], '集合本身存归一后的 id')
  for (const written of ['AC-1', 'ac-1', ' ac-1 ', 'Ac-1']) {
    const verdict = classifyFinding(flow, { ac: written, file: 'src/ui.js', severity: 'MAJOR' })
    assert.equal(verdict.ac, 'AC-1', '写法 ' + JSON.stringify(written) + ' 归一成 AC-1')
    assert.equal(verdict.acMatched, true, '写法 ' + JSON.stringify(written) + ' 挂得上')
    assert.equal(verdict.blocking, true, '挂上 + 在 scope 内 + 非 MINOR = 进重做清单')
  }
})

test('真没挂上的 ac 仍降级成建议，不因归一放宽而放水', () => {
  const flow = flowOf(['AC-1'])
  const verdict = classifyFinding(flow, { ac: 'AC-9', file: 'src/ui.js', severity: 'MAJOR' })
  assert.equal(verdict.ac, 'AC-9')
  assert.equal(verdict.acMatched, false)
  assert.equal(verdict.blocking, false, '没挂上标准就不进重做清单，这条语义不变')
  const blank = classifyFinding(flow, { ac: '', file: 'src/ui.js', severity: 'MAJOR' })
  assert.equal(blank.acMatched, false)
  assert.equal(blank.blocking, false)
})

// FLW-18 收尾：canEnter 是死代码已删——「查无此人」不该被 import 回来。
test('canEnter 已从流程模型里删除，import 会失败', async () => {
  const mod = await import('../lib/flow.js')
  assert.equal(mod.canEnter, undefined, '带病的阶段推进判定不许再被引用')
})
