import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import {
  FLOW_PAUSED_MESSAGE,
  isToolAllowlisted,
  normalizeTarget,
  normalizeToolAllowlist,
  parseParallelCalls,
  parseSingleToolCall,
  readonlyDenial,
  runCodeDenial,
  scopeCommandMatches,
  scopeDenial,
  shellDenial,
  shellDirectory,
  shellWorkdir,
  unsafeReadonlyArguments,
} from '../lib/guard.js'
import { parseToolForwarding } from '../lib/tool-forwarding.js'
import { bareCodeOf, ioTraceOf } from '../lib/run-code-io.js'
import { SCOPE_FILE_MAX, appendScopeEntries, inspectScopeFile, normalizeScopeEntry, queuedFileKey, validatedPendingScope } from '../lib/scope.js'

const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'flowgate-guard-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return realpathSync.native(dir)
}

/** 最小流程对象：只带守卫判定真正会读的字段。 */
const flowAt = (cwd, over = {}) => ({
  id: 'f_guard',
  cwd,
  stage: 'S2',
  finished: false,
  scope: { frozen: true, data: { in_scope: { files_expected_to_change: [], commands: [] } } },
  ...over,
})

test('目标路径归一：项目内转相对、越界保留绝对', () => {
  const cwd = join(tmpdir(), 'proj')
  assert.equal(normalizeTarget(cwd, 'src/a.js'), 'src/a.js')
  assert.equal(normalizeTarget(cwd, resolve(cwd, 'src', 'b.js')), 'src/b.js')
  // 越界不能返回 .. 开头的相对路径，否则后续比较会把它当成项目内的文件。
  const outside = normalizeTarget(cwd, '../outside/x.js')
  assert.ok(!outside.startsWith('..'), outside)
  assert.ok(outside.includes('outside'), outside)
})

test('双点前缀的合法文件名不算越界：只认 .. 这一整段', (t) => {
  const cwd = temp(t)
  mkdirSync(join(cwd, '..缓存'), { recursive: true })
  writeFileSync(join(cwd, '..notes.txt'), 'x')
  writeFileSync(join(cwd, '..缓存', '说明.txt'), 'x')
  // 第一段是 '..notes.txt' / '..缓存'，不是 '..'：它们是项目内的合法条目。
  assert.equal(normalizeScopeEntry(cwd, '..notes.txt'), '..notes.txt')
  assert.equal(normalizeScopeEntry(cwd, '..缓存/说明.txt'), '..缓存/说明.txt')
  assert.equal(normalizeTarget(cwd, '..notes.txt'), '..notes.txt')
  // 真正的父目录路径段照旧拒绝，也不能靠字符前缀逃逸出去。
  assert.equal(normalizeScopeEntry(cwd, '../outside.js'), null)
  assert.equal(normalizeScopeEntry(cwd, '../../x'), null)
  assert.ok(!normalizeTarget(cwd, '../outside.js').startsWith('..'))
  // 守卫端到端：scope 里声明了 ..notes.txt 就能写；没声明的照旧拒。
  const flow = flowAt(cwd, {
    scope: { frozen: true, data: { in_scope: { files_expected_to_change: ['..notes.txt'], commands: [] } } },
  })
  assert.equal(scopeDenial(flow, 'write', { file_path: '..notes.txt' }), null)
  assert.ok(scopeDenial(flow, 'write', { file_path: '..缓存/说明.txt' }))
  assert.ok(scopeDenial(flow, 'write', { file_path: '../outside.js' }))
})

test('FG-14 路径检查分类和真实相对路径（模拟文件系统）', () => {
  const cwd = resolve(tmpdir(), 'flowgate-inspect-fixture')
  const abs = (file) => resolve(cwd, file)
  const nodes = new Map([
    [cwd, { kind: 'dir', real: cwd }],
    [abs('src'), { kind: 'dir', real: abs('src') }],
    [abs('src/existing.js'), { kind: 'file', real: abs('src/existing.js') }],
    [abs('alias'), { kind: 'link', real: abs('src') }],
    [abs('alias/existing.js'), { kind: 'file', real: abs('src/existing.js') }],
    [abs('file-link.js'), { kind: 'link', real: abs('src/existing.js') }],
    [abs('dangling'), { kind: 'link' }],
    [abs('unreadable'), { error: 'EACCES' }],
    [abs('external'), { kind: 'link', real: abs('../another-fixture') }],
    [abs('.dsh-flowgate'), { kind: 'dir', real: abs('.dsh-flowgate') }],
    [abs('data-alias'), { kind: 'link', real: abs('.dsh-flowgate') }],
  ])
  const fail = (code) => { throw Object.assign(new Error(code), { code }) }
  const lookup = (path) => {
    const node = nodes.get(path)
    if (!node || node.error) fail(node?.error ?? 'ENOENT')
    return node
  }
  const io = {
    realpath: (path) => lookup(path).real ?? fail('ENOENT'),
    lstat: (path) => {
      const { kind } = lookup(path)
      return {
        isDirectory: () => kind === 'dir',
        isSymbolicLink: () => kind === 'link',
        isFile: () => kind === 'file',
      }
    },
  }

  for (const [requested, file] of [
    ['src/existing.js', 'src/existing.js'],
    ['src/new.js', 'src/new.js'],
    ['src/missing/sub/new.js', 'src/missing/sub/new.js'],
    ['alias/existing.js', 'src/existing.js'],
    ['alias/missing/new.js', 'src/missing/new.js'],
  ]) {
    assert.deepEqual(inspectScopeFile(cwd, requested, io), { ok: true, file }, requested)
  }

  for (const [requested, reason] of [
    ['dangling/new.js', 'unverified'],
    ['unreadable/new.js', 'unverified'],
    ['external/new.js', 'outside-root'],
    ['data-alias/new.json', 'data-dir'],
    ['src', 'directory'],
    ['', 'invalid'],
  ]) {
    const result = inspectScopeFile(cwd, requested, io)
    assert.equal(result.ok, false, requested)
    assert.equal(result.reason, reason, requested)
    assert.ok(result.message, requested)
  }
  for (const requested of ['file-link.js', 'dangling']) {
    const result = inspectScopeFile(cwd, requested, io)
    assert.equal(result.ok, false, requested)
    assert.equal(result.reason, 'unverified', requested)
    assert.ok(result.message, requested)
  }
})

test('FG-14 S1 声明实际文件路径，S2 以真实批准路径匹配根内目录别名', (t) => {
  const cwd = temp(t)
  const real = join(cwd, 'src')
  const alias = join(cwd, 'alias')
  mkdirSync(real)
  writeFileSync(join(real, 'existing.js'), '')
  symlinkSync(real, alias, process.platform === 'win32' ? 'junction' : 'dir')
  try {
    const files = ['src/existing.js', 'src/new/sub/file.js']
    const { scope } = validatedPendingScope(cwd, { files_expected_to_change: files, commands: [] })
    assert.deepEqual(scope.files_expected_to_change, files)
    assert.throws(
      () => validatedPendingScope(cwd, { files_expected_to_change: ['alias/existing.js'], commands: [] }),
      /声明真实文件路径.*src\/existing\.js/u,
    )

    const flow = cmdFlow(cwd, 'S2', [], scope.files_expected_to_change)
    const frozen = flow.scope.data
    const added = appendScopeEntries(frozen, { files: ['src/new/sub/added.js'] }, cwd)
    assert.deepEqual(added.files_expected_to_change, [...files, 'src/new/sub/added.js'])
    assert.throws(() => appendScopeEntries(frozen, { files: ['alias/existing.js'] }, cwd), /src\/existing\.js/u)

    for (const file_path of [...files, 'alias/existing.js', 'alias/new/sub/file.js']) {
      assert.equal(scopeDenial(flow, 'write', { file_path }), null, file_path)
    }
    const legacy = cmdFlow(cwd, 'S2', [], ['alias/existing.js'])
    assert.match(scopeDenial(legacy, 'write', { file_path: 'alias/existing.js' }), /不在冻结 scope 内/u)
  } finally {
    if (process.platform === 'win32') rmdirSync(alias)
    else unlinkSync(alias)
  }
})

test('只读豁免名单只接受已登记的 unlag_refresh', () => {
  assert.deepEqual(normalizeToolAllowlist(['unlag_refresh', 'unlag_refresh', '']), ['unlag_refresh'])
  assert.deepEqual(normalizeToolAllowlist(undefined), [])
  for (const name of ['future_reader', 'UNLAG_REFRESH', 'unlag_refresh_extra', 'run_code', 'flowgate_doc', 'read', 'write']) {
    assert.throws(() => normalizeToolAllowlist([name]), /不能声明为只读/u, name)
  }
  assert.throws(() => normalizeToolAllowlist(['bad name']), /不合法/u)
})

test('旧豁免名单不改变未知工具和未登记状态工具的默认拒绝', () => {
  const names = ['future_reader', 'UNLAG_REFRESH', 'unlag_refresh_extra', 'flowgate_unknown_state']
  const flow = flowAt(join(tmpdir(), 'proj'), { toolAllowlist: ['unlag_refresh', ...names] })
  assert.equal(isToolAllowlisted(flow, 'unlag_refresh'), true)
  assert.equal(isToolAllowlisted({}, 'unlag_refresh'), false)
  for (const name of names) {
    assert.equal(isToolAllowlisted(flow, name), false, name)
    const denial = scopeDenial(flow, name, {})
    assert.match(denial, /默认拒绝/u, name)
    assert.doesNotMatch(denial, /flowgate_allow_tool/u, name)
  }
  assert.match(scopeDenial(flow, 'flowgate_unknown_state', {}), /自己.*流程通道/u)
})

test('单调用解析允许前置注释与静态未加引号键', () => {
  const parsed = parseSingleToolCall('// plan: 读取\nreturn await tools.read({"file_path":"a.js"})')
  assert.deepEqual(parsed, { name: 'read', args: { file_path: 'a.js' } })
  assert.deepEqual(parseSingleToolCall('return await tools.read({file_path: "a.js",})'), parsed)
  assert.equal(parseSingleToolCall("return await tools.read({file_path: 'a.js'})"), null)
  assert.equal(parseSingleToolCall('return await tools.run_code({"code":"x"})'), null)
  assert.equal(parseSingleToolCall('const r = await tools.read({"file_path":"a.js"})'), null)
})

test('并行解析：只认 Promise.all 里的纯工具调用', () => {
  const code = 'return await Promise.all([tools.read({"file_path":"a"}), tools.grep({"pattern":"b"})])'
  assert.deepEqual(parseParallelCalls(code), [
    { name: 'read', args: { file_path: 'a' } },
    { name: 'grep', args: { pattern: 'b' } },
  ])
  assert.equal(parseParallelCalls('return await Promise.all([tools.run_code({"code":"x"})])'), null)
  assert.deepEqual(parseParallelCalls('return await Promise.all([tools.read({file_path: "a",}),]);'), [
    { name: 'read', args: { file_path: 'a' } },
  ])
})

test('主流程和只读子代理共用受限转发语法', () => {
  const cwd = join(tmpdir(), 'proj')
  const flow = flowAt(cwd)
  const checks = [
    [false, '   '],
    [false, 'const value = `' + '$' + '{1 + 1}`; return value'],
    [false, 'return await tools.read({"file_path":' + '`file`' + '})'],
    [false, 'return await tools.read({"file_path":"a"}); return 1'],
    [false, 'return await tools.read({"__proto__":{},"file_path":"a"})'],
    [false, 'return\nawait tools.read({"file_path":"a"})'],
    [true, '// 写入只是注释\nreturn await tools.read({"file_path":"writeFile/rmdir.txt"})'],
    [true, 'return await Promise.all([tools.read({"file_path":"a,b"}), tools.read({"file_path":"c"})])'],
  ]
  for (const [allowed, code] of checks) {
    assert.equal(runCodeDenial(flow, { code }, cwd) === null, allowed, code)
    assert.equal(readonlyDenial('run_code', { code }) === null, allowed, code)
  }
})

test('FG-09 顺序静态查询允许绑定结果并返回数组，拒绝动态语法', () => {
  const cwd = join(tmpdir(), 'proj')
  const flow = flowAt(cwd)
  const accepted = [
    'await tools.ops_stat({path: "a",}); await tools.ops_grep({pattern: "b",});',
    "return await tools.ops_stat({'path': \"a\"});",
    'const a = await tools.ops_stat({path: "a",}); const b = await tools.ops_read_files({files: [{path: "b",},],}); return [a, b,];',
    'return await Promise.all([tools.ops_stat({path: "a",}), tools.ops_grep({pattern: "b",}),]);',
  ]
  const rejected = [
    'const a = await tools.ops_stat({path: "a"}); return [a.path];',
    'const a = await tools.ops_stat({path: "a"}); return [undeclared];',
    'const a = await tools.ops_stat({path: "a"}); await tools.ops_stat({path: a});',
    'await tools.ops_stat({path: "a"}); await tools.ops_stat({["path"]: "b"});',
    'await tools.ops_stat({path: "a"}); await tools.ops_stat({...options});',
    'await tools.ops_stat({path: "a"}); await tools.ops_stat({get path() { return "b"; }});',
    'await tools.ops_stat({path: "a"}); await tools.ops_stat({path: "b", path: "c"});',
    'await tools.ops_stat({path: "a"}); await tools["ops_stat"]({path: "b"});',
    'await tools.ops_stat({path: "a"}); return Math.max(1, 2);',
  ]
  for (const code of accepted) {
    assert.equal(runCodeDenial(flow, { code }, cwd), null, code)
    assert.equal(readonlyDenial('run_code', { code }), null, code)
  }
  for (const code of rejected) {
    assert.equal(parseToolForwarding(code), null, code)
    assert.ok(runCodeDenial(flow, { code }, cwd), code)
    assert.ok(readonlyDenial('run_code', { code }), code)
  }
  const unsafe = 'await tools.ops_stat({path: "a"}); await tools.ops_stat({constructor: {}, path: "b"});'
  assert.match(runCodeDenial(flow, { code: unsafe }, cwd), /仅允许已登记的只读查询/u)
  assert.match(readonlyDenial('run_code', { code: unsafe }), /仅允许已登记的只读查询/u)
})

test('FG-09 混合转发不能利用单写授权，单次写入仍按原作用域判定', (t) => {
  const cwd = temp(t)
  const flow = flowAt(cwd, {
    scope: { frozen: true, data: { in_scope: { files_expected_to_change: ['allowed.js'], commands: [] } } },
  })
  const read = 'tools.ops_inspect_local_file({path: "missing.js"})'
  const write = 'tools.write({file_path: "allowed.js", content: "x"})'
  assert.equal(runCodeDenial(flow, { code: 'return await ' + write }, cwd), null)
  assert.match(runCodeDenial(flow, { code: 'return await tools.write({file_path: "outside.js", content: "x"})' }, cwd), /不在冻结 scope 内/u)
  assert.ok(readonlyDenial('run_code', { code: 'return await ' + write }))
  for (const code of [
    'await ' + read + '; await ' + write + ';',
    'await ' + write + '; await ' + read + ';',
    'return await Promise.all([' + read + ', ' + write + ']);',
    'return await Promise.all([' + write + ', ' + read + ']);',
    'return await Promise.all([' + write + ']);',
  ]) {
    assert.match(runCodeDenial(flow, { code }, cwd), /仅允许已登记的只读查询/u, code)
    assert.match(readonlyDenial('run_code', { code }), /仅允许已登记的只读查询/u, code)
  }
})

test('G66：解析失败时念出位置、那一行原文与改法，不回一句通用骨架', () => {
  const cwd = join(tmpdir(), 'proj')
  const flow = flowAt(cwd)
  const nl = String.fromCharCode(10)
  const backtick = String.fromCharCode(96)
  const cases = [
    ['newline-in-string', 'return await tools.read({"file_path":"第一行' + nl + '第二行"})', /JSON 字符串里不能有真实换行/u],
    ['single-quote-key', String.raw`return await tools.read({'file_\u0070ath': "a"})`, /单引号.*键/u],
    ['unquoted-key', 'return await tools.read({路径: "a"})', /键.*双引号/u],
    ['template-literal', 'return await tools.read({"file_path": ' + backtick + 'a' + backtick + '})', /反引号/u],
    ['not-a-forwarding-statement', 'const x = 1' + nl + 'return await tools.read({"file_path":"a"})', /前面还有别的语句/u],
    ['return-not-await', 'return /* c */ await tools.read({"file_path":"a"})', /不在同一行/u],
    ['args-not-object', 'return await tools.read(payload)', /不是一个 JSON 对象字面量/u],
    ['forwarding-run-code', 'return await tools.run_code({"code":"x"})', /不能转发 run_code/u],
    ['missing-tools-prefix', 'return await read({"file_path":"a"})', /tools\. 前缀/u],
    ['trailing-code', 'return await tools.read({"file_path":"a"})' + nl + 'console.log(1)', /后面还有别的代码/u],
  ]
  for (const [code, source, hint] of cases) {
    const denial = runCodeDenial(flow, { code: source }, cwd)
    assert.ok(denial, code)
    // 三件事缺一不可：为什么被拒、在哪（行 + 列）、怎么改。
    assert.match(denial, new RegExp('第 \\d+ 行第 \\d+ 列（诊断码 ' + code + '）', 'u'), code)
    assert.match(denial, hint, code)
    assert.match(denial, /改法：/u, code)
    assert.match(denial, /^ {2}.*$/mu, code)
  }
  // 合法的那一条只在真的能解析时才说，且要指出行号。
  const trailing = runCodeDenial(flow, { code: 'const a = 1' + nl + 'return await tools.read({"file_path":"a"})' + nl + 'console.log(a)' }, cwd)
  assert.match(trailing, /第 2 行本身已经是一条合法的转发语句/u)
  const spanned = runCodeDenial(flow, { code: 'const a = 1' + nl + 'return await tools.read({' + nl + '  "file_path": "a"' + nl + '})' }, cwd)
  assert.match(spanned, /第 2 行起已经是一条合法的转发语句/u)
  // 源码里没有任何一条能单独通过时，不给这句提示（不猜）。
  assert.doesNotMatch(runCodeDenial(flow, { code: 'const a = 1' }, cwd), /已经是一条合法的转发语句/u)
})

test('G66：诊断只解释失败原因，判定结果与原来一致', () => {
  const cwd = join(tmpdir(), 'proj')
  const flow = flowAt(cwd)
  // 原来能过的仍然过，原来不过的仍然不过——诊断不改变判定。
  assert.equal(runCodeDenial(flow, { code: '// plan: 读' + String.fromCharCode(10) + 'return await tools.read({"file_path":"a.js"})' }, cwd), null)
  assert.equal(runCodeDenial(flow, { code: 'return await tools.read({"file_path":"a.js"});' }, cwd), null)
  assert.equal(parseSingleToolCall('return await tools.read({"file_path":"a.js"})')?.name, 'read')
  assert.equal(parseToolForwarding(''), null)
  assert.equal(parseToolForwarding({ code: 'x' }), null)
})

test('T5：模板字面量只剥静态段，插值里的 IO 痕迹照样抓得到', () => {
  const bt = String.fromCharCode(96)
  // 插值是真实会执行的代码，不能跟着静态段一起被抹掉。
  assert.equal(bareCodeOf(bt + 'a' + '$' + '{b}c' + bt).trim(), 'b')
  assert.match(bareCodeOf(bt + 'a' + '$' + '{require("fs")}c' + bt), /require/u)
  assert.match(bareCodeOf(bt + '$' + '{fs.writeFileSync("x","y")}' + bt), /fs\s*\./u)
  // 字符串、注释、正则字面量里的同名文字不算痕迹。
  assert.doesNotMatch(bareCodeOf("'require(fs)'"), /require/u)
  assert.doesNotMatch(bareCodeOf('// require("fs")' + String.fromCharCode(10) + 'x'), /require/u)
  assert.doesNotMatch(bareCodeOf('/* require("fs") */x'), /require/u)
  assert.doesNotMatch(bareCodeOf('const r = /require\\(x/'), /require/u)
  assert.match(bareCodeOf('/* a */x'), /x/u)
  assert.equal(ioTraceOf('return await tools.read({"file_path":"a.js"})'), null)
  assert.equal(ioTraceOf(bt + '$' + '{require("fs")}' + bt).label, 'require(...)')
})

test('T5：run_code 里的 Node IO 写法点名拒绝，不再说成格式错误', () => {
  const cwd = join(tmpdir(), 'proj')
  const flow = flowAt(cwd)
  const cases = [
    ['import(...)', "const fs = await import('node:fs')"],
    ['import(...)', "await import('node:fs')"],
    ['require(...)', "const fs = require('fs')"],
    ['fs.', "fs.writeFileSync('a', 'b')"],
    ['child_process', 'child_process.execSync("x")'],
    ['process.binding / dlopen / mainModule', "process.binding('fs')"],
    ['Function(...)', "Function('return 1')()"],
    ['eval(...)', "eval('1')"],
    ['globalThis', 'globalThis.process'],
  ]
  for (const [label, code] of cases) {
    const denial = runCodeDenial(flow, { code }, cwd)
    assert.ok(denial, code)
    assert.match(denial, /不允许直接使用 Node IO/u, code)
    assert.match(denial, /诊断码 node-io/u, code)
    assert.ok(denial.includes('命中 ' + label), code)
    // 位置、那一行原文、改法三件事仍然齐全。
    assert.match(denial, /位置：第 \d+ 行第 \d+ 列/u, code)
    assert.match(denial, /改法：/u, code)
  }

  // 历史 bug 回归：0.2.0 的剥离器把整个模板字面量替换成空串，
  // 插值里的 IO 因此整段消失、痕迹表什么也看不到。
  const bt = String.fromCharCode(96)
  for (const code of [
    bt + '$' + '{require("fs")}' + bt,
    bt + 'a' + '$' + '{fs.writeFileSync("x","y")}' + bt,
    bt + '$' + '{globalThis.x}' + bt,
  ]) {
    assert.match(runCodeDenial(flow, { code }, cwd) ?? '', /诊断码 node-io/u, code)
  }

  // 放行回归：正常调用不能被痕迹表误伤。这几条比上面的拒绝更重要——
  // 它们防的是「修一个漏洞、误伤一片正常调用」。
  const nl = String.fromCharCode(10)
  for (const code of [
    '// 写入只是注释' + nl + 'return await tools.read({"file_path":"writeFile/rmdir.txt"})',
    '/* require("fs") 只是注释 */' + nl + 'return await tools.read({"file_path":"a.js"})',
    '// plan: 读' + nl + 'return await tools.read({"file_path":"a.js"})',
    'return await tools.read({"file_path":"a.js"})',
  ]) {
    assert.equal(runCodeDenial(flow, { code }, cwd), null, code)
  }

  // shell 命令文本里的 rmdir 不算 Node IO：痕迹表扫的是可执行代码，字符串已被剥掉。
  assert.equal(ioTraceOf('return await tools.ops_bash({"command":"rmdir .tmp-x"})'), null)

  // 没有 IO 痕迹的格式错误仍报原来的诊断码，不被吞成 node-io。
  const plain = runCodeDenial(flow, { code: 'const x = 1' + nl + 'return await tools.read({"file_path":"a"})' }, cwd) ?? ''
  assert.match(plain, /诊断码 not-a-forwarding-statement/u)
})

test('只读子代理判定：未知能力默认拒绝', () => {
  assert.equal(readonlyDenial('read', { file_path: 'a.js' }), null)
  assert.match(readonlyDenial('write', { file_path: 'a.js' }), /只读的/u)
  assert.equal(readonlyDenial('ops_result', { action: 'page', ref: 'r1' }), null)
  assert.match(readonlyDenial('ops_result', { action: 'run', ref: 'r1' }), /只读的/u)
  assert.equal(readonlyDenial('working_directory', {}), null)
  assert.match(readonlyDenial('working_directory', { cd: 'src' }), /只读的/u)
  assert.equal(readonlyDenial('bash', { command: 'pwd' }), null)
  assert.match(readonlyDenial('bash', { command: 'pwd', run_in_background: true }), /后台任务/u)
  assert.match(readonlyDenial('bash', { command: 'pwd > out.txt' }), /重定向|管道|子 shell|解释器/u)
})

test('只读子代理的 run_code 放行静态读取并拒绝一般求值', () => {
  assert.equal(readonlyDenial('run_code', { code: 'return await tools.read({"file_path":"a.js"})' }), null)
  const parallel = 'return await Promise.all([tools.read({"file_path":"a"}), tools.grep({"pattern":"b"})])'
  assert.equal(readonlyDenial('run_code', { code: parallel }), null)
  assert.match(readonlyDenial('run_code', { code: 'return Math.max(1, 2)' }), /仅允许/u)
  assert.match(readonlyDenial('run_code', { code: 'const a = 1; return a' }), /仅允许/u)
})

test('原型与提权参数一律拒绝', () => {
  assert.equal(unsafeReadonlyArguments({ a: 1 }), false)
  assert.equal(unsafeReadonlyArguments(null), false)
  assert.equal(unsafeReadonlyArguments({ a: { sandbox_permissions: 'workspace-write' } }), true)
  assert.equal(unsafeReadonlyArguments({ a: { b: { constructor: 'x' } } }), true)
  assert.match(readonlyDenial('read', { file_path: 'a.js', sandbox_permissions: 'x' }), /提权参数/u)
})

test('G61：scope 判定（阶段、数据目录、冻结清单三条闸），越界文案念出请求目标与流程根', (t) => {
  const cwd = temp(t)
  assert.equal(scopeDenial(null, 'write', { file_path: 'a.js' }), null)
  assert.equal(scopeDenial(flowAt(cwd, { finished: true }), 'write', { file_path: 'a.js' }), null)
  assert.equal(scopeDenial(flowAt(cwd), 'read', { file_path: 'a.js' }), null)
  assert.match(scopeDenial(flowAt(cwd, { stage: 'S1' }), 'write', { file_path: 'a.js' }), /不能修改业务代码/u)
  assert.match(
    scopeDenial(flowAt(cwd), 'write', { file_path: '.dsh-flowgate/flows/f1.json' }),
    /由插件自身维护/u,
  )
  const scoped = flowAt(cwd, {
    scope: { frozen: true, data: { in_scope: { files_expected_to_change: ['src/a.js'], commands: [] } } },
  })
  assert.equal(scopeDenial(scoped, 'write', { file_path: 'src/a.js' }), null)
  assert.match(scopeDenial(scoped, 'write', { file_path: 'src/b.js' }), /不在冻结 scope 内/u)
  // 拒绝文案要能自我纠正：同一个文件在两句里以不同写法出现时，根才是问题，不是写法。
  const otherName = scopeDenial(scoped, 'write', { file_path: 'src/b.js' })
  assert.match(otherName, /你请求的目标：src\/b\.js/u)
  assert.ok(otherName.includes('流程根目录：' + cwd.replaceAll('\\', '/')), otherName)
  assert.doesNotMatch(otherName, /流程根不是你预期的仓库/u)
  const drifted = scopeDenial(scoped, 'write', { file_path: join(tmpdir(), 'other-proj', 'src', 'a.js') })
  assert.match(drifted, /流程根不是你预期的仓库/u)
  assert.match(drifted, /先读 flowgate_status 的 cwd 核对/u)
  assert.match(scopeDenial(flowAt(cwd, { scope: { frozen: false } }), 'write', { file_path: 'a.js' }), /尚未冻结/u)
  // 目录目标不能借规范化后的相等路径获得整棵树权限。
  assert.match(scopeDenial(scoped, 'write', { file_path: 'src/' }), /只允许精确文件目标/u)
})

test('shell 工作目录：相对流程根解析，越界给出理由', (t) => {
  const root = temp(t)
  assert.equal(shellWorkdir({ workdir: 'sub' }), 'sub')
  assert.equal(shellWorkdir({ cwd: 'sub' }), 'sub')
  assert.equal(shellWorkdir({}), '')
  assert.equal(shellDirectory(root, root, '').error, null)
  assert.match(shellDirectory(root, root, '..').error, /不在流程根目录之内/u)
})

// ---------------------------------------------------------------------------
// 以下六组从 test/host.test.mjs 迁来：它们只喂假流程对象、只调判定函数，
// 与宿主服务、工具注册、路由都无关。搬到这里之后判定面能单独跑，
// host 那边只留「接线对不对」的用例——这是测试重组的分工线。
// ---------------------------------------------------------------------------

/** 阶段闸门用的临时工作区：带 packages/web/sub 三级目录，目录后缀判定才有东西可比。 */
const stageRoot = (t) => {
  const dir = temp(t)
  mkdirSync(join(dir, 'packages', 'web', 'sub'), { recursive: true })
  return dir
}

/** 一条「已冻结、清单里写着 commands」的流程；判定只读这几个字段。 */
const cmdFlow = (cwd, stage, commands, files = ['src/a.ts']) => ({
  id: 'f_cmd_stage',
  sessionId: 'sess_cmd_stage',
  cwd,
  finished: false,
  stage,
  events: [],
  scope: { frozen: true, data: { in_scope: { files_expected_to_change: files, commands, features: [] } } },
  scopeCycle: { epoch: 1, draft: null, dropped: [], risks: [], riskLast: [], strikes: null, requests: [], pendingCommands: [], declinedCommands: [] },
})

test('暂停期间只允许读取和恢复，范围写入与命令补录均被拦截', (t) => {
  const cwd = stageRoot(t)
  const flow = { ...cmdFlow(cwd, 'S2', ['npm test']), pausedAt: '2026-12-02T00:00:00.000Z' }
  assert.equal(scopeDenial(flow, 'flowgate_pause', {}), null)
  assert.equal(scopeDenial(flow, 'flowgate_resume', {}), null)
  assert.match(readonlyDenial('flowgate_resume', {}), /只读/u)
  assert.equal(scopeDenial(flow, 'read', { file_path: 'src/a.ts' }), null)
  assert.equal(scopeDenial(flow, 'ops_bash', { command: 'git status' }), null)
  // R14：暂停文案不再教 Agent 去调 flowgate_resume（那条路已经封了），只说这件事要等用户点「恢复」。
  assert.match(scopeDenial(flow, 'write', { file_path: 'src/a.ts' }), /点「恢复」/u)
  assert.match(scopeDenial(flow, 'ops_bash', { command: 'npm test' }), /点「恢复」/u)
  assert.match(scopeDenial(flow, 'ops_bash', { command: 'npm run build' }), /点「恢复」/u)
  assert.deepEqual(flow.scopeCycle.requests, [])
  assert.equal(flow.stage, 'S2')
})

test('R5 暂停中的越界先说越界，再把暂停作为附加句', (t) => {
  const cwd = stageRoot(t)
  const paused = { ...cmdFlow(cwd, 'S2', ['npm test']), pausedAt: '2026-12-02T00:00:00.000Z' }
  const note = '另外：流程当前处于暂停状态'

  // 越界写：根因（不在冻结 scope 内 + 文件名 + 清单）在前，暂停附加句在后。
  const write = scopeDenial(paused, 'write', { file_path: 'src/outside.ts' })
  assert.match(write, /不在冻结 scope 内/u)
  assert.match(write, /src\/outside\.ts/u)
  assert.ok(write.includes(note), '越界写要带暂停附加句')
  assert.ok(write.indexOf('不在冻结 scope 内') < write.indexOf('另外：'), '根因必须排在暂停之前')

  // 越界命令：同一形状。
  const shell = shellDenial(paused, { command: 'npm run build' })
  assert.match(shell, /未获授权/u)
  assert.ok(shell.includes(note))
  assert.ok(shell.indexOf('未获授权') < shell.indexOf('另外：'))

  // 阶段闸门：根因是阶段，不是暂停。
  const staged = shellDenial({ ...cmdFlow(cwd, 'S1', ['npm test']), pausedAt: '2026-12-02T00:00:00.000Z' }, { command: 'npm test' })
  assert.match(staged, /只允许只读/u)
  assert.ok(staged.includes(note + '（S1，需求分析）'), '阶段闸门的附加句要念对阶段')
  assert.ok(staged.indexOf('只允许只读') < staged.indexOf('另外：'))

  // run_code 经 forwardingDenial 递归回 scopeDenial，跟着改，不需要单独实现。
  const forwarded = runCodeDenial(paused, { code: 'return await tools.write({"file_path":"src/outside.ts","content":"x"})' }, cwd)
  assert.match(forwarded, /不在冻结 scope 内/u)
  assert.ok(forwarded.includes(note))
})

test('R5 暂停只是附加状态：合法操作只回一句，恢复后判定逐字不变', (t) => {
  const cwd = stageRoot(t)
  const live = cmdFlow(cwd, 'S2', ['npm test'])
  const paused = { ...live, pausedAt: '2026-12-02T00:00:00.000Z' }

  // 目标在 scope 内、命令已获授权：暂停才是唯一原因，不掺附加句。
  assert.equal(scopeDenial(paused, 'write', { file_path: 'src/a.ts' }), FLOW_PAUSED_MESSAGE)
  assert.equal(shellDenial(paused, { command: 'npm test' }), FLOW_PAUSED_MESSAGE)
  // 只读操作照旧放行。
  assert.equal(scopeDenial(paused, 'ops_bash', { command: 'git status' }), null)
  assert.equal(scopeDenial(paused, 'read', { file_path: 'src/a.ts' }), null)

  // 恢复之后重试同一越界操作：剥掉附加句，与暂停前逐字相同。
  // 这两条都刻意选「不写盘」的形态：根外路径补不进 scope，带重定向的命令在核对
  // scope 之前就被拒。入队要真写库，而假流程对象的两个副本各自写库会互相推高
  // 版本号——那是「另一个宿主抢先写过」的另一种情形，不是这条用例要测的东西
  // （入队本身由 R11 与 integration 的 C3 覆盖）。
  const strip = (text) => String(text).split('\n另外：流程当前处于暂停状态')[0]
  const outside = join(tmpdir(), 'other-proj', 'src', 'a.js')
  const pairs = [
    [scopeDenial(live, 'write', { file_path: outside }), scopeDenial(paused, 'write', { file_path: outside })],
    [shellDenial(live, { command: 'npm run build > out.log' }), shellDenial(paused, { command: 'npm run build > out.log' })],
  ]
  for (const [before, after] of pairs) {
    assert.ok(before && after)
    assert.equal(strip(after), before, '附加句之外一个字都不该变')
  }
})

test('R11 回执仅为成功入队或已在清单里的路径提供选择键', (t) => {
  const cwd = stageRoot(t)
  const fresh = () => {
    const flow = cmdFlow(cwd, 'S2', ['npm test'], ['src/a.ts'])
    flow.scopeCycle.pendingFiles = []
    flow.scopeCycle.declinedFiles = []
    return flow
  }

  // 流程根之外的路径：拒绝照样成立，但它补不进 scope（清单只收根内相对路径），
  // 入队只会让门禁问一个用户答不了的问题。
  const outside = fresh()
  const outsideText = scopeDenial(outside, 'write', { file_path: '../outside.ts' })
  assert.match(outsideText, /不在冻结 scope 内/u)
  assert.match(outsideText, /不在流程根之内/u)
  assert.deepEqual(outside.scopeCycle.pendingFiles, [], '根外路径不进待补清单')

  // 用户点过「不补」的路径：不再入队，也不再说「会问用户」。
  const declinedFlow = fresh()
  declinedFlow.scopeCycle.declinedFiles = [{ path: 'src/outside.ts', stage: 'S2', at: Date.now() }]
  const declined = scopeDenial(declinedFlow, 'write', { file_path: 'src/outside.ts' })
  assert.match(declined, /已决定不补/u)
  assert.deepEqual(declinedFlow.scopeCycle.pendingFiles, [])

  // 已经在清单里的路径：换个写法（反斜杠）算同一条，不重复入队。
  const pendingFlow = fresh()
  const pendingEntry = { path: 'src/待补 文件.ts', stage: 'S2', at: Date.now() }
  pendingFlow.scopeCycle.pendingFiles = [pendingEntry]
  const selectionKey = queuedFileKey(pendingEntry)
  const pendingDenial = () => scopeDenial(pendingFlow, 'write', { file_path: 'src\\待补 文件.ts' })
  const assertReceipt = (text) => {
    const rows = text.split('\n')
    assert.ok(rows.includes('selectionKey：' + JSON.stringify(selectionKey)))
    assert.deepEqual(JSON.parse(rows.find((line) => line.startsWith('{"files":'))), { files: [selectionKey] })
    assert.match(text, /S2 工作台的「待补文件」中点「补进 scope」/u)
  }
  const again = pendingDenial()
  assert.match(again, /已经在文件待补清单里/u)
  assert.match(again, /直接传给 flowgate_files/u)
  assertReceipt(again)

  pendingEntry.request = { by: 'agent' }
  const requested = pendingDenial()
  assert.match(requested, /已申请补录.*flowgate_status.*避免重复申请/u)
  assert.doesNotMatch(requested, /直接传给 flowgate_files/u)
  assertReceipt(requested)
  assert.equal(pendingFlow.scopeCycle.pendingFiles.length, 1, '去重按归一化路径')

  // 清单满：不再入队，文案说清「等用户处理掉几条」。
  const fullFlow = fresh()
  fullFlow.scopeCycle.pendingFiles = Array.from({ length: SCOPE_FILE_MAX }, (_, i) => ({ path: 'src/full-' + i + '.ts', stage: 'S2', at: Date.now() }))
  const full = scopeDenial(fullFlow, 'write', { file_path: 'src/outside.ts' })
  assert.match(full, /文件待补清单已满/u)
  assert.equal(fullFlow.scopeCycle.pendingFiles.length, SCOPE_FILE_MAX)

  const queuedFlow = fresh()
  const queued = scopeDenial(queuedFlow, 'write', { file_path: pendingEntry.path })
  assert.match(queued, /已经记进文件待补清单/u)
  assertReceipt(queued)
  assert.equal(queuedFileKey(queuedFlow.scopeCycle.pendingFiles[0]), selectionKey)

  for (const text of [outsideText, declined, full]) {
    assert.doesNotMatch(text, /selectionKey：|^\{"files":/mu)
  }
})

test('R11 只有「scope 少了一个文件」才入队：阶段、冻结、目录、数据目录都不入', (t) => {
  const cwd = stageRoot(t)
  const fresh = (over = {}) => {
    const flow = { ...cmdFlow(cwd, 'S2', ['npm test'], ['src/a.ts']), ...over }
    flow.scopeCycle.pendingFiles = []
    flow.scopeCycle.declinedFiles = []
    return flow
  }

  // S1 阶段闸门：拒绝原因是阶段，不是清单。
  const s1 = fresh({ stage: 'S1' })
  assert.match(scopeDenial(s1, 'write', { file_path: 'src/outside.ts' }), /不能修改业务代码/u)
  // scope 未冻结。
  const unfrozen = fresh({ scope: { frozen: false, data: { in_scope: { files_expected_to_change: [], commands: [] } } } })
  assert.match(scopeDenial(unfrozen, 'write', { file_path: 'src/outside.ts' }), /scope 尚未冻结/u)
  // 目录目标：scope 只授权精确文件，补一条目录等于补一整棵树。
  const directory = fresh()
  assert.match(scopeDenial(directory, 'write', { file_path: 'src/packages/' }), /不接受目录/u)
  // 数据目录即使被写进历史清单，也不能成为可写范围或生成待补文件。
  mkdirSync(join(cwd, '.dsh-flowgate'), { recursive: true })
  writeFileSync(join(cwd, '.dsh-flowgate', 'scope.json'), '{}')
  const dataDir = fresh()
  dataDir.scope.data.in_scope.files_expected_to_change.push('.dsh-flowgate/scope.json')
  assert.match(scopeDenial(dataDir, 'write', { file_path: '.dsh-flowgate/scope.json' }), /数据目录/u)

  for (const flow of [s1, unfrozen, directory, dataDir]) {
    assert.deepEqual(flow.scopeCycle.pendingFiles ?? [], [], '这些拒绝不该产生待补条目')
  }
})

test('结束流程放行普通写入，历史冻结 scope 不再授权命令', (t) => {
  const cwd = stageRoot(t)
  const live = cmdFlow(cwd, 'S2', ['npm test'])
  const finished = { ...live, finished: true }
  const write = { file_path: 'src/outside.ts' }
  const directory = shellDirectory(cwd, cwd, '')
  const segments = [{ base: 'npm test' }]

  assert.match(scopeDenial(live, 'write', write), /不在冻结 scope 内/u)
  assert.equal(scopeCommandMatches(live, segments, directory), true)
  assert.equal(scopeDenial(finished, 'write', write), null)
  assert.equal(scopeCommandMatches(finished, segments, directory), false)
})

test('清单命中只在 S2 / S4 放行，S1 与 S3 照样拒；前缀通配只认开头', (t) => {
  const cwd = stageRoot(t)
  const s1 = cmdFlow(cwd, 'S1', ['npm test'])
  const s3 = cmdFlow(cwd, 'S3', ['npm test', 'npm run *'])
  const s4 = cmdFlow(cwd, 'S4', ['npm test', 'npm run *'])
  assert.ok(shellDenial(s1, { command: 'npm test' }), 'S1 不该被清单放过')
  assert.ok(shellDenial(s3, { command: 'npm test' }), 'S3 不该被清单放过')
  assert.equal(shellDenial(s4, { command: 'npm test' }), null)
  assert.equal(shellDenial(s4, { command: 'npm run build' }), null)
  assert.ok(shellDenial(s4, { command: 'docker npm run build' }))
  assert.ok(shellDenial(cmdFlow(cwd, 'S4', ['   ']), { command: 'npm test' }))
})

test('无害输出后缀不算逃逸，剥掉后缀后仍按原命令判定', (t) => {
  const s4 = cmdFlow(stageRoot(t), 'S4', ['npm test', 'npm run *'])
  assert.equal(shellDenial(s4, { command: 'npm test 2>&1' }), null)
  assert.equal(shellDenial(s4, { command: 'npm test | tail -n 20' }), null)
  assert.equal(shellDenial(s4, { command: 'npm test > /dev/null' }), null)
  assert.ok(shellDenial(s4, { command: 'npm publish 2>&1' }), '换了命令体照样拒')
  assert.ok(shellDenial(s4, { command: 'npm test | rm -rf src' }), '管道接写命令照样拒')
  assert.ok(shellDenial(s4, { command: 'npm test 2>&1; touch x' }), '分号拼接照样拒')
})

test('AC-1 含换行的命令在任何阶段都被拒，理由指认换行', (t) => {
  const cwd = stageRoot(t)
  for (const stage of ['S1', 'S2', 'S3', 'S4']) {
    const denial = shellDenial(cmdFlow(cwd, stage, ['npm test']), { command: 'pwd\nrm -rf src' })
    assert.ok(denial, stage + ' 不该放过多行命令')
    assert.match(denial, /多行.*换行/)
    for (const command of ['\npwd', 'pwd\r\n', '\n']) {
      assert.match(shellDenial(cmdFlow(cwd, stage, []), { command }), /多行.*换行/)
    }
  }
  // 清单里原样写着这条也不行：入口断言先于清单匹配。
  const listed = cmdFlow(cwd, 'S2', ['npm run build\nrm -rf src'])
  assert.ok(shellDenial(listed, { command: 'npm run build\nrm -rf src' }))
  // 单独的 \r 同样是分隔符：只加 \n 会留下 CR 这条缝。
  assert.ok(shellDenial(cmdFlow(cwd, 'S2', ['npm test']), { command: 'npm test\rrm -rf src' }))
})

test('G34 && 链：两段只读在四个阶段都放行，一段不合法就整条拒', (t) => {
  const cwd = stageRoot(t)
  for (const stage of ['S1', 'S2', 'S3', 'S4']) {
    const flow = cmdFlow(cwd, stage, [])
    assert.equal(shellDenial(flow, { command: 'git status && git log --oneline -3' }), null, stage)
    assert.equal(shellDenial(flow, { command: 'ls && pwd' }), null, stage)
    assert.equal(shellDenial(flow, { command: 'git status && git diff' }), null, stage)
  }
  // 无害收尾可以落在中间那一段：先切段再剥后缀，不能因为段里有 | 就把整条链判成管道。
  assert.equal(shellDenial(cmdFlow(cwd, 'S2', []), { command: 'git status && git log | head -5' }), null)
  // 引号里的 && / | 是参数，不是分隔符。
  assert.equal(shellDenial(cmdFlow(cwd, 'S1', []), { command: 'git status "&& rm -rf x"' }), null)
  assert.equal(shellDenial(cmdFlow(cwd, 'S1', []), { command: 'git log --grep="fix|bug"' }), null)

  const listed = cmdFlow(cwd, 'S2', ['npm test'])
  const second = shellDenial(listed, { command: 'npm test && rm -rf src' })
  assert.ok(second)
  assert.match(second, /第 2 段/)
  // 清单里有 npm test，不等于批准了「npm test 后面再接任意一条」。
  assert.ok(shellDenial(listed, { command: 'npm test && npm run lint' }), '部分覆盖不能放行')
  // 每段各自被批准过才放行。
  assert.equal(shellDenial(cmdFlow(cwd, 'S2', ['npm test', 'npm run lint']), { command: 'npm test && npm run lint' }), null)
  // 整条链作为一条条目写进清单也算批准过：用户看到的就是这一整行。
  assert.equal(shellDenial(cmdFlow(cwd, 'S2', ['npm test && npm run lint']), { command: 'npm test && npm run lint' }), null)
  // 多出第三段就不算了：覆盖必须正好对得上。
  assert.ok(shellDenial(cmdFlow(cwd, 'S2', ['npm test', 'npm run lint']), { command: 'npm test && npm run lint && npm publish' }))
  // 只读与清单可以混着来：第一段只读、第二段在清单里。
  assert.equal(shellDenial(cmdFlow(cwd, 'S2', ['npm run lint']), { command: 'git status && npm run lint' }), null)
  // S1 / S3 没有清单通道，第二段是变更性命令照样拒。
  assert.ok(shellDenial(cmdFlow(cwd, 'S1', ['npm run lint']), { command: 'git status && npm run lint' }))
})

test('G34 只放开 &&：其余分隔符各有专属理由，段数有上限', (t) => {
  const cwd = stageRoot(t)
  const flow = cmdFlow(cwd, 'S2', ['npm test'])
  for (const [command, pattern] of [
    ['git status || true', /\|\|/],
    ['git status; git log', /无条件接着跑/],
    ['git status &', /后台/],
    ['git status | cat', /把输出交给另一个程序/],
    ['git status &&', /两边都必须是完整命令|空段/],
    ['&& git status', /两边都必须是完整命令|空段/],
    ['git status && node -e "process.exit(0)"', /第 2 段含解释器内联/],
    ['git status && git diff --output=evil.patch', /第 2 段含把输出写进文件/],
  ]) {
    const denial = shellDenial(flow, { command })
    assert.ok(denial, command + ' 不该被放过')
    assert.match(denial, pattern, command)
  }
  // 不设上限等于把一次调用变成一整个脚本。
  const long = shellDenial(flow, { command: 'pwd && pwd && pwd && pwd && pwd' })
  assert.ok(long)
  assert.match(long, /最多.*4 段/)
  // 未闭合引号不能靠「后面还有一段」蒙过去：切分直接失败。
  assert.ok(shellDenial(flow, { command: 'git status && git log --grep="x' }))
})

test('G34 反斜杠与引号拼接也拼不回一个逃逸选项', (t) => {
  const cwd = stageRoot(t)
  // shell 会把 \X 还原成 X、把相邻的引号片段拼成一个参数：--outp\ut 与 --out"put" 交给 git
  // 的都是 --output。只按「抹白副本」判的话两者都看不见，等于给出两条绕过通道。
  for (const command of ['git diff --outp\\ut=/tmp/x', "git diff --outp''ut=/tmp/x", 'git diff --out"put"=x']) {
    const denied = shellDenial(cmdFlow(cwd, 'S1', []), { command })
    assert.ok(denied, command)
    assert.match(denied, /把输出写进文件/, command)
  }
  assert.equal(shellDenial(cmdFlow(cwd, 'S1', []), { command: 'git log --grep="a\\|b"' }), null)

  for (const command of [
    'git diff "--output=evil.patch"',
    'git log "--output=evil.patch"',
    'git status && git diff "--output=evil.patch"',
  ]) {
    const denial = shellDenial(cmdFlow(cwd, 'S1', []), { command })
    assert.ok(denial, command + ' 不该被放过')
    assert.match(denial, /把输出写进文件/, command)
  }
  for (const command of ['bash -c "rm -rf src"', 'node "-e" "process.exit(0)"', 'git status && pwsh -Command "Remove-Item src"']) {
    const denial = shellDenial(cmdFlow(cwd, 'S1', []), { command })
    assert.ok(denial, command + ' 不该被放过')
    assert.match(denial, /解释器内联执行/, command)
  }
  // 反过来不能误伤：引号里的普通文字既不是选项也不是分隔符。
  for (const command of ['git log --grep="fix|bug"', 'git log --oneline --grep="-e"', 'git status "&& rm -rf x"']) {
    assert.equal(shellDenial(cmdFlow(cwd, 'S1', []), { command }), null, command)
  }
})

test('AC-2 / AC-4 / AC-5 目录后缀与 workdir 决定执行目录', (t) => {
  const cwd = stageRoot(t)
  const dir = join(cwd, 'packages', 'web')
  // AC-2：条目带目录后缀时，剥掉后缀剩下的命令仍然按前缀通配匹配。
  assert.equal(shellDenial(cmdFlow(cwd, 'S2', ['npm run *']), { command: 'npm run build' }), null)
  const listed = cmdFlow(cwd, 'S2', ['npm run * [packages/web]'])
  assert.equal(shellDenial(listed, { command: 'npm run build' }, dir), null)
  assert.ok(shellDenial(listed, { command: 'npm run build' }), '流程根不在授权目录内')
  assert.ok(shellDenial(listed, { command: 'npm publish' }, dir), '前缀不符照样拒')

  // AC-4：不带目录后缀的条目只认流程根。子目录里同名的 build 脚本做的是另一件事。
  const rootOnly = cmdFlow(cwd, 'S2', ['npm run build'])
  assert.equal(shellDenial(rootOnly, { command: 'npm run build' }), null)
  assert.equal(shellDenial(rootOnly, { command: 'npm run build' }, cwd), null)
  assert.match(shellDenial(rootOnly, { command: 'npm run build' }, dir), /执行目录：packages\/web/)

  // AC-5：带 [packages/web] 的条目只在那一个目录精确匹配，父子目录都不算。
  const scopedDir = cmdFlow(cwd, 'S2', ['npm run build [packages/web]'])
  assert.equal(shellDenial(scopedDir, { command: 'npm run build' }, dir), null)
  assert.ok(shellDenial(scopedDir, { command: 'npm run build' }, join(dir, 'sub')), '子目录要另写一条')
  assert.ok(shellDenial(scopedDir, { command: 'npm run build' }, join(cwd, 'packages')), '父目录不匹配')
  assert.ok(shellDenial(scopedDir, { command: 'npm run build' }, tmpdir()), '流程根之外')

  // E2E-03：越界时文案必须同时念出「流程根是 X，你请求的是 Y」。
  // 只给一个相对路径（`../other`）时，Agent 判断不出是目录写错了，还是流程根
  // 根本不是它以为的那个仓库——它想显式指定正确目录自救，却只读到一句「不在流程根之内」。
  const outside = shellDenial(rootOnly, { command: 'npm run build', workdir: tmpdir() })
  assert.ok(outside.includes('流程根 ' + realpathSync.native(cwd)), outside)
  assert.ok(outside.includes('请求 ' + tmpdir()), outside)

  // AC-4 / AC-7：ops_bash 的 workdir 才是真正决定跑哪个程序的东西。
  // 只看会话 header.cwd 等于把目录绑定交回给调用方。
  assert.equal(shellDenial(rootOnly, { command: 'npm run build', workdir: '.' }), null)
  assert.equal(shellDenial(rootOnly, { command: 'npm run build', workdir: cwd }), null)
  // E2E-03：显式传流程根自己的绝对路径必须放行——换目录本身是被允许的，只有真的越界才拒。
  // 尾随分隔符与 `.` 这类写法要能归一化，否则「指定正确目录自救」会被路径写法挡掉。
  assert.equal(shellDenial(rootOnly, { command: 'npm run build', workdir: cwd + sep }), null)
  assert.equal(shellDenial(rootOnly, { command: 'npm run build', workdir: join(cwd, '.') }), null)
  assert.ok(shellDenial(rootOnly, { command: 'npm run build', workdir: dir }), '带 workdir 换到子目录必须按子目录判定')
  assert.ok(shellDenial(rootOnly, { command: 'npm run build', workdir: 'packages/web' }), '相对 workdir 一样')
  // 审计流水要能自己说清「到底在哪儿跑的」：detail 同时记相对目录与绝对路径。
  const audited = rootOnly.events.filter((event) => event.type === 'shell.denied' && event.detail?.command === 'npm run build')
  assert.equal(audited.at(-1).detail.dir, 'packages/web', '审计要记 workdir 决定的执行目录')
  assert.equal(audited.at(-1).detail.cwd, dir, '审计还要记绝对路径，流水才自足')
  assert.ok(shellDenial(rootOnly, { command: 'npm run build', workdir: tmpdir() }), '流程根之外更不行')
  // 反过来：条目声明了子目录，只带 workdir 不带 cwd 也要命中；不带 workdir 就是流程根。
  const scoped = cmdFlow(cwd, 'S2', ['npm run build [packages/web]'])
  assert.equal(shellDenial(scoped, { command: 'npm run build', workdir: dir }), null)
  assert.ok(shellDenial(scoped, { command: 'npm run build' }), '不带 workdir 就是流程根，不该命中子目录条目')
})

test('AC-6 working_directory 只能在流程根之内换目录', (t) => {
  const cwd = stageRoot(t)
  for (const stage of ['S2', 'S4']) {
    const flow = cmdFlow(cwd, stage, [])
    assert.equal(scopeDenial(flow, 'working_directory', {}), null, stage + '：不带 cd 只查看当前目录')
    assert.equal(scopeDenial(flow, 'working_directory', { cd: join(cwd, 'packages') }), null, stage + '：绝对子目录')
    assert.equal(scopeDenial(flow, 'working_directory', { cd: 'packages/web' }), null, stage + '：相对子目录')
    assert.ok(scopeDenial(flow, 'working_directory', { cd: tmpdir() }), stage + '：根外必须拒')
    assert.ok(scopeDenial(flow, 'working_directory', { cd: '..' }), stage + '：父目录必须拒')
    assert.ok(scopeDenial(flow, 'working_directory', { cd: '   ' }), stage + '：空目标必须拒')
    assert.match(scopeDenial(flow, 'working_directory', { cd: 'packages/missing' }), /无法确认执行目录/)
  }
  // S1 / S3 本来就不放行变更性命令：换目录在那里不构成新的授权通道，维持原样。
  for (const stage of ['S1', 'S3']) {
    assert.equal(scopeDenial(cmdFlow(cwd, stage, []), 'working_directory', { cd: tmpdir() }), null, stage)
  }
})

test('AC-5 / AC-6 / G65 目录别名指向流程根内的同一目录，按实际落点判定', (t) => {
  const cwd = stageRoot(t)
  const alias = join(cwd, 'packages', 'alias')
  const real = join(cwd, 'packages', 'web')
  symlinkSync(real, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const drop = (path) => {
    if (process.platform === 'win32') rmdirSync(path)
    else unlinkSync(path)
  }
  try {
    for (const stage of ['S2', 'S4']) {
      // 链接、junction、8.3 短名、盘符大小写都是同一个目录的写法。清单里写哪一种都算命中：
      // 以前按「请求写法 ≠ 实际位置」直接拒，别名目录里的命令永远跑不了（G65）。
      for (const listed of ['packages/alias', 'packages/web']) {
        const flow = cmdFlow(cwd, stage, ['npm run build [' + listed + ']'])
        assert.equal(scopeDenial(flow, 'working_directory', { cd: alias }), null, stage + '：换到别名目录不算越界')
        assert.equal(shellDenial(flow, { command: 'npm run build', workdir: alias }), null, stage + '：别名目录里执行清单内命令')
        const allowed = flow.events.filter((event) => event.type === 'shell.allowed').at(-1)
        assert.equal(allowed.detail.dir, 'packages/web', '审计记实际位置，事后追责要能定位到真实目录')
        assert.equal(allowed.detail.requestedDir, 'packages/alias', '审计同时记请求写法，两种写法才对得上账')
        assert.match(allowed.detail.directoryAlias, /经链接或别名解析/)
      }
      // 差异不是拒绝理由，但清单外命令照样拒；拒绝回执要把两种写法都念出来。
      const flow = cmdFlow(cwd, stage, ['npm run build [packages/alias]'])
      const denial = shellDenial(flow, { command: 'npm publish', workdir: alias })
      assert.ok(denial, stage + '：清单外命令照样拒')
      assert.match(denial, /执行目录：packages\/web/)
      assert.match(denial, /经链接或别名解析/)
    }
    // 越界仍按「实际落在哪」判：别名指向流程根之外时，请求写法看着在根内也不算数。
    const escape = join(cwd, 'packages', 'escape')
    symlinkSync(tmpdir(), escape, process.platform === 'win32' ? 'junction' : 'dir')
    try {
      const flow = cmdFlow(cwd, 'S2', ['npm run build [packages/escape]'])
      const outside = shellDenial(flow, { command: 'npm run build', workdir: escape })
      assert.match(outside, /执行目录不在流程根目录之内/, '别名指向根外必须拒')
    } finally {
      drop(escape)
    }
  } finally {
    drop(alias)
  }
})

test('已登记刷新经用户确认后只放行空普通对象；写工具与 shell 保持各自的守卫', (t) => {
  const cwd = stageRoot(t)
  const base = cmdFlow(cwd, 'S2', ['npm test'])
  const denial = scopeDenial(base, 'unlag_refresh', {})
  assert.match(denial, /已按默认拒绝拦下/)
  assert.match(denial, /flowgate_allow_tool/)
  const allowed = { ...base, toolAllowlist: ['unlag_refresh'] }
  assert.equal(scopeDenial(allowed, 'unlag_refresh', {}), null)
  for (const args of [undefined, null, [], '', 42, { option: true }, new Date(0), Object.create({ option: true })]) {
    assert.ok(scopeDenial(allowed, 'unlag_refresh', args), Object.prototype.toString.call(args))
  }
  assert.ok(scopeDenial({ ...base, toolAllowlist: ['write'] }, 'write', { file_path: 'src/b.ts' }))
  assert.ok(scopeDenial({ ...cmdFlow(cwd, 'S1', []), toolAllowlist: ['str_replace_editor'] }, 'str_replace_editor', { path: 'src/a.ts' }))
  assert.ok(scopeDenial({ ...base, toolAllowlist: ['ops_bash'] }, 'ops_bash', { command: 'npm publish' }))
})

