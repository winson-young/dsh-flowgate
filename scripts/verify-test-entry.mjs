/**
 * 测试入口校验：把「单跑与全量走同一条路」从口头约定变成一条会红的检查。
 *
 * 起因是一次实测：把 HOME 指到空目录、逐个单跑 22 个「裸 node test/xxx」，其中十七个
 * 套件在真实 home 里建出了 flowgate.sqlite，也就是把流程行写进了用户日常那台工作台。
 * 库是整机一个，写进去不会报错，只会在某天表现为「启动流程没有保存」。
 *
 * 三种跑法（全量、单跑、并发）现在都经 scripts/run-tests.mjs，隔离只有一份实现
 * （scripts/test-env.mjs）。这里守四件事：
 *   1. package.json 里每个 test:* 脚本要么是 `run-tests.mjs --only <名字>`，要么在豁免表里
 *      （豁免只给不碰流程库的静态检查，以及必须裸跑才能验「真实入口」的那一条）；
 *   2. --only 的名字必须是真实套件名，拼错不能静默跑零套然后退出 0；
 *   3. 每个套件名都要有单跑入口，反之亦然——两边漏一边，那条路就没人走过了；
 *   4. test/*.test.mjs 里不许再出现「没注入就自己造一个」的兜底块。那种写法是入口
 *      分裂时代的补丁，留着它，入口哪天又断了一个人也发现不了。
 *
 * 名字清单只有一处出处——scripts/run-tests.mjs 的 suites。这个脚本从源码里 import，
 * 不在脚本里再抄一份。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { suites } from './run-tests.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))

// 不碰流程库的静态检查，以及「必须裸跑才能验真入口」的那一条。
// 每条都写清为什么可以不走 run-tests：否则这张表会变成「懒得改」的收纳箱。
const EXEMPT = new Map([
  ['test:layers', '静态依赖图检查，不读写流程库'],
  ['test:invariants', '不变量索引核对 + 一份纯文本解析测试，不读写流程库'],
  ['test:busy', '忙等探针的静态检查，不读写流程库'],
  ['test:ui', '界面布局自测，只读 docs/ 与源码'],
  // install.test.mjs 验的正是「默认安装夹具忽略覆盖路径、真实入口读取覆盖路径」。
  // 给它注入 DSH_FLOWGATE_HOME 就等于把要验的那件事抹掉，所以这一条必须裸跑；
  // 它自己也确认过不建库（探针里是 clean）。
  ['test:install', '验的是真实入口怎么读覆盖路径，注入会抹掉被测行为'],
])

// 单跑入口就是这一条命令形状。允许带多个名字（--only a,b）留给人工组合，但
// package.json 里只写一个：一条脚本对应一套，出错时不用猜是哪一套红的。
const RUN_ONLY = /^node scripts\/run-tests\.mjs --only ([a-z0-9-]+(?:,[a-z0-9-]+)*)$/
// 入口分裂时代留下的兜底块：入口已保证注入，套件不该再自己造目录。
const HOME_FALLBACK = /if\s*\(\s*!\s*process\.env\.DSH_FLOWGATE_HOME\s*\)/

/** 纯判定，self-test 与本体共用。 */
export function audit({ scripts, suiteNames, sources }) {
  const problems = []
  const known = new Set(suiteNames)
  const reachable = new Set()

  for (const [alias, command] of Object.entries(scripts ?? {})) {
    if (!alias.startsWith('test:')) continue
    if (EXEMPT.has(alias)) continue
    const match = String(command ?? '').match(RUN_ONLY)
    if (!match) {
      problems.push({
        code: 'not-wired',
        message: alias + ' 没有经过 scripts/run-tests.mjs：现在跑的是「' + String(command ?? '') + '」。' +
          '单跑必须与全量共用同一条入口，否则隔离、判定、退出码三样都会各走一套。' +
          '改成「node scripts/run-tests.mjs --only <套件名>」；确实不该走这条路的，加进本脚本的豁免表并写明理由。',
      })
      continue
    }
    for (const name of match[1].split(',')) {
      if (!known.has(name)) {
        problems.push({
          code: 'unknown-suite',
          message: alias + ' 指向的套件「' + name + '」不在 suites 里。拼错的名字会跑零套并退出 0，看起来像通过。用 --list 看有哪些。',
        })
        continue
      }
      reachable.add(name)
    }
  }

  for (const name of suiteNames) {
    // revisions 没有 test:revisions：它的单跑入口是 npm run stamp（写指纹）与
    // npm run stamp -- --check（只校验），本来就该是单独一条命令。
    if (name === 'revisions') continue
    if (!reachable.has(name)) {
      problems.push({
        code: 'unreachable',
        message: '套件「' + name + '」没有单跑入口：全量会跑它，但没人能只跑它。' +
          '加一条 "test:' + name + '": "node scripts/run-tests.mjs --only ' + name + '"。',
      })
    }
  }

  for (const source of sources ?? []) {
    if (!HOME_FALLBACK.test(source.text)) continue
    problems.push({
      code: 'home-fallback',
      message: source.path + ' 里还有「没注入就自己造一个数据目录」的兜底块。' +
        '入口已经保证注入（scripts/test-env.mjs），这块留着只会让入口断掉时无人发现。删掉它。',
    })
  }

  return problems
}

function sourcesOfTestDir() {
  return readdirSync(join(root, 'test'))
    .filter((name) => name.endsWith('.test.mjs'))
    .map((name) => ({ path: 'test/' + name, text: readFileSync(join(root, 'test', name), 'utf8') }))
}

function selfTest() {
  const ok = audit({
    scripts: { 'test:a': 'node scripts/run-tests.mjs --only a' },
    suiteNames: ['a'],
    sources: [{ path: 'test/a.test.mjs', text: "console.log('ok')\n" }],
  })
  if (ok.length) throw new Error('干净夹具被判成有问题：' + JSON.stringify(ok))
  const cases = [
    [{ scripts: { 'test:a': 'node test/a.test.mjs' }, suiteNames: ['a'], sources: [] }, 'not-wired'],
    [{ scripts: { 'test:a': 'node scripts/run-tests.mjs --only b' }, suiteNames: ['a'], sources: [] }, 'unknown-suite'],
    [{ scripts: {}, suiteNames: ['a'], sources: [] }, 'unreachable'],
    [{ scripts: {}, suiteNames: [], sources: [{ path: 'test/a.test.mjs', text: 'if (!process.env.DSH_FLOWGATE_HOME) {}\n' }] }, 'home-fallback'],
  ]
  for (const [input, code] of cases) {
    const found = audit(input).map((item) => item.code)
    if (!found.includes(code)) throw new Error('自测没抓到 ' + code + '，实际是 ' + JSON.stringify(found))
  }
  console.log('Test entry checks verified (4 kinds).')
}

const selfTestOnly = process.argv.includes('--self-test')
if (selfTestOnly) {
  selfTest()
} else {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const suiteNames = suites.map((suite) => suite.name)
  const problems = audit({ scripts: manifest.scripts ?? {}, suiteNames, sources: sourcesOfTestDir() })
  if (problems.length) {
    for (const problem of problems) console.error('[' + problem.code + '] ' + problem.message)
    console.error('测试入口校验失败：' + problems.length + ' 处。')
    process.exitCode = 1
  } else {
    const wired = Object.keys(manifest.scripts ?? {}).filter((alias) => alias.startsWith('test:')).length
    console.log('Test entry verified (' + wired + ' npm scripts, ' + suiteNames.length + ' suites).')
  }
}
