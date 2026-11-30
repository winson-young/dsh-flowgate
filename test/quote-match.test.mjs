/**
 * G46：引文与源码行的比较口径——行首行尾的空白不参与比较，其余字符逐字一致，且只写一行。
 *
 * 这套用例只喂纯函数（quoteMatchesLine）与最小流程对象（checkFinding），不搭宿主。
 * 缺陷本身就是「把排版当内容」：模型交回 JSON 时最常丢行首缩进，而旧判据是整行
 * 逐字节相等，于是少两个空格就被判成「这行不存在」，整条角度作废、门禁点不动（N13）。
 *
 * 反过来也必须钉住：行内空白一变就说明引的不是同一行，这一维不能跟着放宽。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { QUOTE_RULE, checkFinding, quoteMatchesLine } from '../lib/findings.js'

const INDENTED = '  const indented = response'
const TABBED = '\tconst tabbed = response'
const TRAILING = 'const trailing = response   '

test('G46：行首缩进、制表符、全角空格与行尾空白都不参与比较', () => {
  // 原文带两个空格：少写、多写、换成制表符、换成全角空格，都还是同一行。
  assert.equal(quoteMatchesLine(INDENTED, INDENTED), true)
  assert.equal(quoteMatchesLine('const indented = response', INDENTED), true)
  assert.equal(quoteMatchesLine('      const indented = response', INDENTED), true)
  assert.equal(quoteMatchesLine('\tconst indented = response', INDENTED), true)
  assert.equal(quoteMatchesLine('\u3000const indented = response', INDENTED), true)
  // 行尾空白同理：源码行尾有三个空格，引文不写也要对得上。
  assert.equal(quoteMatchesLine('const trailing = response', TRAILING), true)
  assert.equal(quoteMatchesLine('const trailing = response\t\t', TRAILING), true)
  // 源码行本身以制表符缩进时，写成空格也要对得上。
  assert.equal(quoteMatchesLine('const tabbed = response', TABBED), true)
})

test('G46：行内空白与字符必须逐字一致，写成另一行照样判不上', () => {
  assert.equal(quoteMatchesLine('const  indented = response', INDENTED), false)
  assert.equal(quoteMatchesLine('const indented  = response', INDENTED), false)
  assert.equal(quoteMatchesLine('const indented=response', INDENTED), false)
  assert.equal(quoteMatchesLine('const other = response', INDENTED), false)
  // 大小写不同也是另一行。
  assert.equal(quoteMatchesLine('Const indented = response', INDENTED), false)
})

test('G46：引文只许写一行，换行与空白引文一律不算对上', () => {
  assert.equal(quoteMatchesLine('  const indented = response\n  const tabbed = response', INDENTED), false)
  assert.equal(quoteMatchesLine('  const indented = response\r', INDENTED), false)
  assert.equal(quoteMatchesLine('', INDENTED), false)
  assert.equal(quoteMatchesLine('   ', INDENTED), false)
  assert.equal(quoteMatchesLine('\t', INDENTED), false)
  assert.equal(quoteMatchesLine(null, INDENTED), false)
  assert.equal(quoteMatchesLine(42, INDENTED), false)
})

test('G46：checkFinding 用同一口径判定 design 的 basis.quote', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'flowgate-g46-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const file = 'src/session.mjs'
  const path = resolve(cwd, file)
  mkdirSync(dirname(path), { recursive: true })
  // 故意写 CRLF：真实源码多半是这个行尾，比较口径不能因为它失效。
  writeFileSync(path, ['export const response = () => 401', INDENTED, 'const done = 1'].join('\r\n') + '\r\n')
  const flow = { cwd }
  const design = (quote) => ({
    file, line: 1, severity: 'MAJOR', kind: 'design',
    summary: '缩进丢了也要能对上', evidence: 'indented',
    basis: { quote, conflict: '与约定冲突' },
    counter: { attempt: '尝试检查其他路径', survived: true },
  })
  // 少写缩进：判为已核实，不再是未核实。
  const dropped = checkFinding(flow, design('const indented = response'), new Map())
  assert.deepEqual(dropped.missing, [])
  assert.deepEqual(dropped.unverified, [])
  // 行内多一个空格：仍是另一行，并且报错要说清口径。
  const spaced = checkFinding(flow, design('const  indented = response'), new Map())
  assert.deepEqual(spaced.missing, [])
  assert.equal(spaced.unverified.length, 1)
  assert.match(spaced.unverified[0], /basis\.quote 不是 src\/session\.mjs 中真实存在的一行/)
  assert.ok(spaced.unverified[0].includes(QUOTE_RULE), '报错必须带上口径原文：' + spaced.unverified[0])
})
