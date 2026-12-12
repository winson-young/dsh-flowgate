import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { HOST_MODULES } from '../lib/runtime.js'
import { captureSync } from '../scripts/capture-child.mjs'
import { runSuites, suites } from '../scripts/run-tests.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const options = { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 90000 }
const suiteFor = (name) => suites.find((entry) => entry.name === name)

// node --test 会给自己起的子进程塞 NODE_TEST_CONTEXT，让子进程按测试协议输出。
// 这套件断言的是子进程的普通 stdout，所以起子进程前统一洗掉它：直跑与 node --test
// 两个入口因此走同一条输出通道，同一条断言不会一边绿一边红。
const TEST_CONTEXT_ENV = ['NODE_TEST_CONTEXT']
function childEnv(env = process.env) {
  const next = { ...env }
  for (const key of TEST_CONTEXT_ENV) delete next[key]
  return next
}

function run(args, env = process.env) {
  // 捕获走 captureSync：受限沙箱拒绝管道 stdio（spawn EPERM），文件描述符不拒绝。
  const result = captureSync(process.execPath, args, { ...options, env: childEnv(env) })
  assert.ifError(result.error)
  return result
}

// capture 把两条输出通道分开：汇总行仍走 console.log，子进程 stdout 走 sink。
// 不分开的话，node --test 下子进程输出会混进测试运行器要解析的 TAP 流。
async function capture(callback) {
  const messages = []
  const child = []
  const original = console.log
  try {
    console.log = (message) => messages.push(message)
    const status = await callback({ write: (chunk) => child.push(String(chunk)) })
    return { status, output: messages.join(String.fromCharCode(10)), child: child.join('') }
  } finally {
    console.log = original
  }
}

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-runner-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('默认测试汇总过期指纹，继续运行其余十套且不改写模块', (t) => {
  const cwd = join(temp(t), 'test project')
  for (const dir of ['lib', 'scripts']) mkdirSync(join(cwd, dir), { recursive: true })
  // capture-child.mjs 是 run-tests.mjs 的直接依赖（受限沙箱里靠它捕获子进程输出），夹具必须一起复制。
  // test-env.mjs 是 run-tests.mjs 的直接依赖（隔离只有那一份实现），夹具必须一起复制。
  for (const file of ['scripts/run-tests.mjs', 'scripts/stamp-revisions.mjs', 'scripts/capture-child.mjs', 'scripts/test-env.mjs', ...HOST_MODULES.map((name) => 'lib/' + name), 'lib/ledger.js', 'lib/rollback.js']) {
    copyFileSync(join(root, file), join(cwd, file))
  }
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const fixtureSuites = [
    ['provenance', '# tests 1'],
    ['acceptance', '# tests 1'],
    ['runtime', 'Runtime: 1 checks passed'],
    ['host', '通过：1 项'],
    ['gatemode', '全部通过：1 项'],
    // subagents 直跑（顶层 await test 与 --experimental-test-isolation=none 在 Node 26 下会挂死），
    // 这里用 spec 完成记录，TAP 完成记录由独立元测试覆盖。
    ['subagents', 'ℹ tests 1'],
    ['integration', '全部通过：1 项'],
    ['client', '全部通过：1 项'],
    ['install', '全部通过：1 项'],
    ['layout', '{"checks": 25}'],
  ]
  // 套件命令写在 run-tests.mjs 里，假项目用 flowgateTestSuites 换掉：这些 test/*.test.mjs
  // 在假项目里根本不存在，只能把命令指向本地的假脚本。npm 的 test:<名字> 不参与这件事——
  // 它现在反过来调用 run-tests，改它只会绕成自己调自己。
  for (const [name, completion] of fixtureSuites) {
    manifest.flowgateTestSuites = { ...(manifest.flowgateTestSuites ?? {}), [name]: 'node ' + name + '.mjs' }
    writeFileSync(join(cwd, name + '.mjs'), 'console.log(' + JSON.stringify(completion) + ')')
  }
  writeFileSync(join(cwd, 'package.json'), JSON.stringify(manifest))

  const runFixture = (command) => {
    const [node, ...args] = command.split(' ')
    assert.equal(node, 'node')
    const path = join(cwd, 'runner.log')
    const fd = openSync(path, 'w')
    let result
    try {
      result = spawnSync(process.execPath, args, { ...options, cwd, env: childEnv(), stdio: ['ignore', fd, fd] })
    } finally {
      closeSync(fd)
    }
    assert.ifError(result.error)
    return { status: result.status, output: readFileSync(path, 'utf8') }
  }
  const stamp = () => {
    const result = runFixture(manifest.scripts.stamp)
    assert.equal(result.status, 0, result.output)
  }
  const assertSummary = (fingerprintLine, output) => {
    const expected = ['=== 测试汇总 ===', fingerprintLine, ...fixtureSuites.map(([name]) => name + '=PASS')]
    assert.deepEqual(output.trimEnd().split(/\r?\n/).slice(-expected.length), expected)
  }
  const verifyClean = () => {
    const result = runFixture(manifest.scripts.test)
    assert.equal(result.status, 0, result.output)
    assert.match(result.output, /^Module revisions verified \([1-9]\d* modules\)\.$/m)
    assertSummary('revisions=PASS', result.output)
  }

  stamp()
  verifyClean()
  const target = join(cwd, 'lib', 'acceptance.js')
  const stale = Buffer.concat([readFileSync(target), Buffer.from('\n// unstamped fixture edit\n')])
  writeFileSync(target, stale)
  const result = runFixture(manifest.scripts.test)
  assert.equal(result.status, 1, result.output)
  const events = result.output.trim().split(/\r?\n/).filter(Boolean)
  assert.deepEqual(events.slice(0, 2), ['=== revisions ===', 'Stale module revisions: acceptance.js'])
  assert.deepEqual(events.slice(2, 2 + fixtureSuites.length * 2),
    fixtureSuites.flatMap(([name, completion]) => ['=== ' + name + ' ===', completion]))
  assertSummary('revisions=FAIL (退出码 1)', result.output)
  assert.deepEqual(readFileSync(target), stale)
  stamp()
  verifyClean()
})

test('失败后继续，汇总四种状态并返回真实退出码', async (t) => {
  const cwd = temp(t)
  const fixture = (name, lines, code = 0) => {
    const source = 'for (const line of ' + JSON.stringify(lines) + ') console.log(line); process.exitCode = ' + code
    writeFileSync(join(cwd, name + '.mjs'), source)
    return { name, command: 'node ' + name + '.mjs', completion: /^complete$/m }
  }
  const failure = fixture('first', ['complete'], 7)
  const early = fixture('early', [])
  const skip = fixture('skip', ['FLOWGATE_TEST_SKIP ' + JSON.stringify({ reason: 'Git missing' }), 'complete'])
  const later = fixture('later', ['complete'])
  const missing = { name: 'missing', script: 'test:missing' }
  const mixed = await capture(async (sink) => runSuites([failure, early, skip, missing, later], { cwd, env: childEnv(), ...sink }))
  assert.equal(mixed.status, 1)
  assert.match(mixed.output, /first=FAIL .*退出码 7/)
  assert.match(mixed.output, /early=NOT_RUN .*缺少完成记录/)
  assert.match(mixed.output, /skip=SKIP .*Git missing/)
  assert.match(mixed.output, /missing=NOT_RUN .*test:missing/)
  assert.match(mixed.output, /later=PASS/)
  assert.equal((await capture(async (sink) => runSuites([skip, later], { cwd, env: childEnv(), ...sink }))).status, 0)
  assert.equal((await capture(async (sink) => runSuites([early], { cwd, env: childEnv(), ...sink }))).status, 1)
})

test('子代理套件直跑识别 TAP 和 spec 完成记录', async (t) => {
  const cwd = temp(t)
  const fixture = (name, lines) => {
    writeFileSync(join(cwd, name + '.mjs'), 'for (const line of ' + JSON.stringify(lines) + ') console.log(line)')
    return { ...suiteFor('subagents'), name, command: 'node ' + name + '.mjs' }
  }
  const result = await capture(async (sink) => runSuites([
    fixture('tap', ['TAP version 13', '# tests 1']),
    fixture('spec', ['ℹ tests 1']),
    fixture('tap-skip', ['ok 1 - child # SKIP fixture unavailable', '# tests 1']),
    fixture('empty', ['# tests 0', 'ℹ tests 0']),
  ], { cwd, env: childEnv(), ...sink }))
  assert.equal(result.status, 1)
  assert.match(result.output, /^tap=PASS$/m)
  assert.match(result.output, /^spec=PASS$/m)
  assert.match(result.output, /^tap-skip=SKIP .*fixture unavailable/m)
  assert.match(result.output, /^empty=NOT_RUN .*缺少完成记录/m)
})

test('缺少有效跳过原因时判为失败', async (t) => {
  const cwd = temp(t)
  const command = 'node invalid.mjs'
  for (const payload of ['', '{', '{}', 'null', '{"reason":" "}', '{"reason":1}']) {
    const marker = 'FLOWGATE_TEST_SKIP' + (payload ? ' ' + payload : '')
    writeFileSync(join(cwd, 'invalid.mjs'), 'console.log(' + JSON.stringify(marker) + '); console.log("complete")')
    const result = await capture(async (sink) => runSuites([{ name: 'invalid', command, completion: /^complete$/m }], { cwd, env: childEnv(), ...sink }))
    assert.equal(result.status, 1, payload)
    assert.match(result.output, /invalid=FAIL .*跳过记录格式无效/)
  }
})

test('真实 TAP 子进程的嵌套跳过计入套件汇总', async (t) => {
  const cwd = temp(t)
  writeFileSync(join(cwd, 'nested.mjs'), `
    import { test } from 'node:test'
    test('parent', async (t) => {
      await t.test('child', { skip: 'fixture unavailable' }, () => {
        throw new Error('skipped test ran')
      })
    })
  `)
  // 走 node-test.mjs 包装：受限沙箱里 `node --test` 自己派生子进程会用管道，直接 EPERM。
  const wrapper = join(root, 'scripts', 'node-test.mjs').split('\\').join('/')
  const suite = { ...suiteFor('provenance'), name: 'nested', command: 'node ' + wrapper + ' nested.mjs' }
  const result = await capture(async (sink) => runSuites([suite], { cwd, env: childEnv(), ...sink }))
  assert.equal(result.status, 0)
  assert.match(result.output, /nested=SKIP .*fixture unavailable/)
})

test('默认安装夹具忽略覆盖路径，真实入口读取覆盖路径', (t) => {
  const missing = join(temp(t), 'missing profile')
  const env = { ...process.env, FLOWGATE_PROFILE_DIR: missing }
  const fixture = run(suiteFor('install').command.split(' ').slice(1), env)
  assert.equal(fixture.status, 0, fixture.stderr + fixture.stdout)
  assert.match(fixture.stdout, /全部通过：17 项/)
  assert.ok(!fixture.stdout.includes(missing))
  const installed = run(['test/install.test.mjs'], env)
  assert.equal(installed.status, 1)
  assert.ok(installed.stdout.includes(missing))
})

// 这条用例验的是聚合器自己的判定：子进程打出 FLOWGATE_TEST_SKIP 之后，套件必须记成 SKIP
// 而不是 PASS，退出码也不能跟着变成 1。真实宿主在没有 git 时会不会打出这条记录，由
// test/host.test.mjs 自己那段探测负责（它在无 git 的机器上同样打 FLOWGATE_TEST_SKIP），
// 这里不再为一句文案把整套宿主重跑一遍。
test('没有 Git 时宿主退出 0，汇总标记 SKIP 并显示原因', async (t) => {
  const cwd = temp(t)
  const marker = 'FLOWGATE_TEST_SKIP ' + JSON.stringify({ reason: '宿主无 shell 时的 Git 子进程用例未执行：Git 不可用（ENOENT）' })
  writeFileSync(join(cwd, 'skip-git.mjs'), 'console.log(' + JSON.stringify(marker) + '); console.log("complete")')
  const suite = { name: 'host', command: 'node skip-git.mjs', completion: /^complete$/m }
  const result = await capture(async (sink) => runSuites([suite], { cwd, env: childEnv(), ...sink }))
  assert.equal(result.status, 0)
  assert.match(result.output, /host=SKIP .*Git 不可用（ENOENT）/)
})

test('默认链路把元测试自己接在最后，并复用同一份 TAP 完成标记', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const runner = suiteFor('runner')
  assert.ok(runner, '默认链路应当包含 runner 套件')
  // 单跑入口与套件命令是两条命令，各管一件事：前者负责隔离与判定（run-tests --only），
  // 后者负责「受限沙箱里不派生隔离子进程」（node-test.mjs 包装）。让它们相等就等于
  // 让 run-tests 调自己。
  assert.equal(manifest.scripts['test:runner'], 'node scripts/run-tests.mjs --only runner')
  assert.equal(runner.command, 'node scripts/node-test.mjs test/test-runner.test.mjs')
  assert.equal(runner.completion, suiteFor('provenance').completion)
  assert.equal(suites[0].name, 'revisions')
  assert.equal(suites[suites.length - 1].name, 'runner')
  // 23 是不含 publish 的基础套数；schema 接入后 24，等待上限（wait）与
  // 裸引用检查（references）接入后 26，评审目标集合（plan）接入后 27，引文口径（quote）接入后 28，
  // N11 的重提回归（n11）接入后 29，N12 的带风险越过（n12）接入后 30，N08 的列表缓存（n08）接入后 31，
  // C6 的会话内原生提问（ask-native）接入后 35，托管凭据读写器（ward）接入后 36，
  // R1 的结束态回归（r1）接入后 37，R12 的门禁动作裁剪（stage-actions）接入后 38，
  // R16 的引用核对（r16）接入后 39；R17 的产物种类（r17）接入后 40；
  // R18 的非法节名（r18）接入后 41；R19 的自动放行判据（r19）接入后 42；
  // R20 的只读查询白名单（r20）接入后 43；R21 的门禁 blocked 态（r21）接入后 44；
  // R23 的注入软取（r23）接入后 46；
  // R24 的原生提问投影（r24）接入后 47；subagents 按主题拆成三份（subagents-guard、
  // subagents-test）之后接入 49；client 拆成两份（client-hub）之后接入 50；
// R25 的追问口径（grill-wording）之后接入 51；命令原始输出（output）接入后 52；
// 产物种类唯一枚举（artifact）接入后 53；跨进程并发（concurrency）接入后 54；
// 命令候选（candidates）接入后 55；S2 清单对账（reconcile）接入后 56；
// 真 DOM 组件测试（client-dom）接入后 57；评审读取入口（read-entry）与补录闭环（supplement）接入后 59；
// REV-06 的 ac 归属口径（rev06）接入后 60；FG-E01 的 S1 状态行（status-line）接入后 61；
// FG-E02 的评审退回明细（fg-e02）接入后 62；FG-E04 的验收标准方向（fg-e04）接入后 63；
// FG-E05 的追问失败提醒（fg-e05）接入后 64；FG-E06 的阻塞项下一步（fg-e06）接入后 65；
// FG-E07 的交件被拦账（fg-e07）接入后 66；FG-E08 的回执字段对账（fg-e08）接入后 67；FG-E09 的未决问题回执（fg-e09）接入后 68。
  // 这几套都是「按文件存在与否接入」的，工作副本里都在，所以基数按它们存在时算。
  assert.ok(suiteFor('hub-registry'), '默认链路应当包含登记专项')
  assert.ok(suiteFor('flow-config'), '默认链路应当包含规则快照专项')
  assert.ok(suiteFor('ask'), '默认链路应当包含追问专项')
  assert.ok(suiteFor('ask-native'), '默认链路应当包含原生提问专项')
  // 每个 test:* 都指向 run-tests --only：单跑与全量共用一条入口，隔离才只有一份实现。
  assert.equal(manifest.scripts['test:ask'], 'node scripts/run-tests.mjs --only ask')
  assert.equal(manifest.scripts['test:ask-native'], 'node scripts/run-tests.mjs --only ask-native')
  assert.ok(suiteFor('status-wait'), '默认链路应当包含状态等待项回归')
  assert.equal(suites.length, 68 + (existsSync(join(root, 'test/publish.test.mjs')) ? 1 : 0))
})

test('--only 只跑点名的套件，拼错名字不静默通过', () => {
  // 单跑以前是直连套件（node test/x.test.mjs），绕过了隔离，于是十七个套件在单跑时
  // 往真实 home 里写流程行（G73）。现在单跑就是全量筛一下。这里验两件事：筛出来确实只有那一套；
  // 名字拼错时不能跑零套还退出 0——那看起来和「通过了」一模一样。
  const listed = run(['scripts/run-tests.mjs', '--list'])
  assert.equal(listed.status, 0, listed.stderr)
  assert.deepEqual(listed.stdout.trim().split(/\r?\n/), suites.map((suite) => suite.name))

  const single = run(['scripts/run-tests.mjs', '--only', 'text'])
  assert.equal(single.status, 0, single.stderr + single.stdout)
  assert.match(single.stdout, /^=== text ===$/m)
  assert.match(single.stdout, /text=PASS/)
  assert.ok(!single.stdout.includes('acceptance=PASS'), single.stdout)

  const typo = run(['scripts/run-tests.mjs', '--only', 'textt'])
  assert.equal(typo.status, 2)
  assert.match(typo.stderr, /未知套件：textt/)
})

test('接上输出通道时子进程输出不进汇总通道', async (t) => {
  const cwd = temp(t)
  writeFileSync(join(cwd, 'echo.mjs'), 'console.log("child stdout line")')
  const suite = { name: 'echo', command: 'node echo.mjs', completion: /^child stdout line$/m }
  const result = await capture(async (sink) => runSuites([suite], { cwd, env: childEnv(), ...sink }))
  assert.equal(result.status, 0)
  assert.match(result.child, /child stdout line/)
  assert.match(result.output, /echo=PASS/)
  assert.ok(!result.output.includes('child stdout line'), result.output)
})

test('测试运行器上下文下子进程不继承测试协议', async (t) => {
  // 先直接钉住清洗本身：直跑时父进程本来就没有 NODE_TEST_CONTEXT，
  // 只靠下面那条子进程观察对「清洗被删掉」没有区分力（直跑仍绿）。
  const polluted = childEnv({ ...process.env, NODE_TEST_CONTEXT: 'child' })
  for (const key of TEST_CONTEXT_ENV) assert.equal(key in polluted, false, key)
  const cwd = temp(t)
  writeFileSync(join(cwd, 'context.mjs'), 'console.log("context=" + String(process.env.NODE_TEST_CONTEXT === undefined))')
  const suite = { name: 'context', command: 'node context.mjs', completion: /^context=true$/m }
  const result = await capture(async (sink) => runSuites([suite], { cwd, env: childEnv(), ...sink }))
  assert.equal(result.status, 0, result.output)
})

test('不接管输出通道时子进程输出仍写进程 stdout', async (t) => {
  const cwd = temp(t)
  writeFileSync(join(cwd, 'plain.mjs'), 'console.log("default channel line")')
  const suite = { name: 'plain', command: 'node plain.mjs', completion: /^default channel line$/m }
  const events = []
  const originalWrite = process.stdout.write
  const originalLog = console.log
  try {
    console.log = (message) => events.push({ from: 'log', text: String(message) })
    process.stdout.write = (chunk) => {
      events.push({ from: 'child', text: String(chunk) })
      return true
    }
    assert.equal(await runSuites([suite], { cwd, env: childEnv() }), 0)
  } finally {
    process.stdout.write = originalWrite
    console.log = originalLog
  }
  const texts = events.map((event) => event.text)
  const title = texts.findIndex((text) => text.includes('=== plain ==='))
  const child = texts.findIndex((text) => text.includes('default channel line'))
  const summary = texts.findIndex((text) => text.includes('plain=PASS'))
  assert.ok(title >= 0, '缺省通道应打出套件标题')
  assert.ok(child > title, '子进程输出应排在套件标题之后')
  assert.ok(summary > child, '汇总行应排在子进程输出之后')
})

for (const name of ['provenance', 'acceptance', 'runtime', 'layout']) {
  test(name + ' 的独立入口执行并报告完成', () => {
    const suite = suiteFor(name)
    const result = run(suite.command.split(' ').slice(1))
    assert.equal(result.status, 0, result.stderr + result.stdout)
    assert.match(result.stdout, suite.completion)
  })
}
