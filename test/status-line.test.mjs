import assert from 'node:assert/strict'
import test from 'node:test'
import { stageArtifactLine } from '../lib/decisions.js'

// ---------------------------------------------------------------------------
// FG-E01：S1 的本阶段产物行曾把「占位对象存在」当成「已经交件」。
//
// flow.doc 在创建流程时就是 { html: null, ..., at: null }（lib/flow.js），旧判断
// if (!flow.doc) 永远走「已提交」分支，于是一条从未交件的流程也会念出
// 「对齐确认已提交（时间未知）」。真正的提交证据是 doc.at：交件时写入，
// 用户点「修改需求」后又清回 null（等待重交）。这一套直接喂纯 flow 对象，
// 把三种状态钉在同一个判据上。
// ---------------------------------------------------------------------------

function s1Flow(patch = {}) {
  return {
    stage: 'S1',
    doc: null,
    scope: null,
    ...patch,
  }
}

test('FG-E01：S1 从未交件时不谎报已提交', () => {
  const placeholder = { html: null, recommendedPreset: null, reason: null, at: null }
  const line = stageArtifactLine(s1Flow({ doc: placeholder }))
  assert.equal(line, '本阶段还没有交对齐确认。')
  assert.doesNotMatch(line, /已提交/)
})

test('FG-E01：S1 没有 doc 对象时同样只报没交', () => {
  assert.equal(stageArtifactLine(s1Flow()), '本阶段还没有交对齐确认。')
})

test('FG-E01：S1 已交件时念出真实交件时间与 scope 状态', () => {
  const at = '2026-12-09T12:34:56.000Z'
  const line = stageArtifactLine(s1Flow({ doc: { html: '<p>对齐确认</p>', at }, scope: { frozen: false } }))
  assert.equal(line, '本阶段产物：对齐确认已提交（' + at + '），scope 未冻结。')
})

test('FG-E01：S1 被「修改需求」打回后不再显示已提交', () => {
  const flow = s1Flow({
    doc: { html: null, at: null, decision: { kind: 'revise', at: '2026-12-09T12:35:00.000Z' } },
    scope: { frozen: false },
  })
  assert.equal(stageArtifactLine(flow), '本阶段还没有交对齐确认。')
})

test('FG-E01：scope 已冻结时交件行如实念出冻结状态', () => {
  const at = '2026-12-09T12:36:00.000Z'
  const line = stageArtifactLine(s1Flow({ doc: { at }, scope: { frozen: true } }))
  assert.equal(line, '本阶段产物：对齐确认已提交（' + at + '），scope 已冻结。')
})

test('FG-E01：其它阶段没有产物时仍返回空行，不冒充 S1 提示', () => {
  for (const stage of ['S2', 'S3', 'S4']) {
    assert.equal(
      stageArtifactLine({ stage, devChanges: null, snapshot: null, review: null, test: null }),
      '',
      stage,
    )
  }
})
