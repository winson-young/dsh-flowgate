// 测试流程库的隔离只有这一份实现：单套件、全量、并发三种跑法共用同一段代码。
//
// 为什么必须只有一份：以前 scripts/node-test.mjs 与 scripts/run-tests.mjs 各写了一遍
// 「分配 / 注入 / 清理」，改一处另一处不会跟着动；而第三个入口——直接 node test/x.mjs——
// 一份都没有。库是整机一个（~/<DATA_DIR>/flowgate.sqlite），于是十七个套件在单跑时
// 把流程行写进了真实 home，也就是用户日常那台工作台。写入失败时表现为
// 「启动流程没有保存：attempt to write a readonly database」，看起来像测试坏了。
//
// 约定：调用方显式给了 DSH_FLOWGATE_HOME 的，那个目录归调用方所有——不分配、不清理。
// 排障要留材料，测试不能替人删掉他指定的目录。lib/sqlite-store.js 的 storeRoot()
// 仍然只认这一个变量，生产代码不需要知道自己「在测试里」。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 前缀统一成 flowgate-suite-：以前每个套件各写一个（flowgate-store-、
// flowgate-host-store-、flowgate-gatemode-…），排障时认不出临时目录是谁留下的。
const PREFIX = 'flowgate-suite-'

/**
 * 给一个套件分配独立的流程库目录。
 * 返回 { env, home }：home 为 null 表示调用方已显式指定，不需要清理。
 */
export function allocateSuiteHome(base = process.env) {
  if (base.DSH_FLOWGATE_HOME) return { env: base, home: null }
  const home = mkdtempSync(join(tmpdir(), PREFIX))
  return { env: { ...base, DSH_FLOWGATE_HOME: home }, home }
}

/** 只清理自己分配的那个目录。 */
export function releaseSuiteHome(home) {
  if (!home) return
  rmSync(home, { recursive: true, force: true })
}

/**
 * 进程级入口：在当前进程里就地注入，退出时清理。
 * 给「整个套件跑在一个进程里」的测试用（test/*.test.mjs 直跑时的兜底）。
 * 返回分配的目录，null 表示调用方已显式指定。
 */
export function enterSuiteHome(base = process.env) {
  const { env, home } = allocateSuiteHome(base)
  if (!home) return null
  base.DSH_FLOWGATE_HOME = env.DSH_FLOWGATE_HOME
  process.on('exit', () => releaseSuiteHome(home))
  return home
}
