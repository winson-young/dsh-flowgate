import { registerModuleRevision } from './revisions.js'

export const FLOWGATE_MODULE_REVISION = '4b2c7212b5b10beea94428c44d73ad5bae4e2aa79cc606926a78f31f35394163'
registerModuleRevision(import.meta.url, FLOWGATE_MODULE_REVISION)

/**
 * 阶段 → 门禁产物（kind 与标签）的唯一来源。
 *
 * 0.3.62 之前这张表有两份：lib/decisions.js 的 gateSubmissionOf 与
 * lib/snapshot.js 的 ARTIFACT_KIND_BY_STAGE。两处各写各的，没有任何测试钉住
 * 「必须同源」。而 R17 修的「退回按钮按 kind 说错话」正是按这张表分派的：
 * 漂一处，界面就会把 S1 的产物当成测试报告，说「请补齐测试证据」。
 * 现在迁移侧与业务侧都从这里取；谁再自带一份枚举，test/artifact.test.mjs 当场红。
 *
 * S1 的 kind 从 'doc' 改成 'align'（0.3.62）：那一阶段用户在做的事是
 * 「这次要做成这些，对吗」的对齐确认，不是从头读一份文档；HTML 文档
 * 早已降级为可选附录。标签同步改成「对齐确认」。
 *
 * kind 与「等待器种类」不是一回事：等待器仍叫 doc / gate / answer
 * （lib/gate-hub.js:82 的白名单），那是内部通道名，与用户看到的产物无关。
 * 改 kind 不需要动通道名，也不该顺手一起改——那会把一次文案修正
 * 变成几十处内部标识的大迁移，收益为零。
 */
export const ARTIFACT_KIND_BY_STAGE = Object.freeze({
  S1: 'align',
  S2: 'dev-summary',
  S3: 'review',
  S4: 'test',
})

export const ARTIFACT_LABEL_BY_STAGE = Object.freeze({
  S1: '对齐确认',
  S2: '开发摘要',
  S3: '评审报告',
  S4: '测试报告',
})

/** 不认识的阶段返回 null：调用方必须自己决定怎么报错，不能在这里编一个种类。 */
export function artifactKindOfStage(stage) {
  return ARTIFACT_KIND_BY_STAGE[stage] ?? null
}

export function artifactLabelOfStage(stage) {
  return ARTIFACT_LABEL_BY_STAGE[stage] ?? ''
}
