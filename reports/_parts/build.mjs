
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const REF = join(root, 'reports', 'dsh-flowgate-合并核验报告-2026-12-01.html')
const OUT = join(root, 'reports', 'flowgate-产品优化研究报告-2026-12-01.html')
const ref = readFileSync(REF, 'utf8')

// ---- 1. 抽取参考报告的 style 段 ----
const styles = [...ref.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1])
if (styles.length < 1) throw new Error('style 段抽取失败：' + styles.length)

// ---- 2. 抽取参考报告主脚本（无 type 的最后一个 script） ----
const scripts = [...ref.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
const refJsRaw = scripts[scripts.length - 1]
if (!refJsRaw || refJsRaw.length < 5000) throw new Error('主脚本抽取失败：' + (refJsRaw ? refJsRaw.length : 0))
// 默认打开「完整报告」：本文件是研究报告，问题库是证据附录
const refJs = refJsRaw
  .replace("let tab='issues'", "let tab='full'")
  .replace('filter();if(location.hash)jump();', "filter();if(location.hash)jump();else show('full');")

// ---- 3. 读取问题数据 ----
const dataDir = join(here, 'data')
const issues = []
for (const f of readdirSync(dataDir).filter((x) => x.endsWith('.json')).sort()) {
  const arr = JSON.parse(readFileSync(join(dataDir, f), 'utf8'))
  for (const it of arr) issues.push(it)
}
issues.sort((a, b) => a.id.localeCompare(b.id))
const byId = new Map(issues.map((i) => [i.id, i]))

const FAMILY = {
  A: '架构与模块边界',
  B: '设计与协议契约',
  C: '实用与工作流',
  D: '合理性与判据',
  E: '便捷性与界面',
  F: '自动化与效率',
  G: '安全与正确性'
}
const STATE = { open: '待修复', planned: '已列入下一阶段', refuted: '评估后不采纳', fixed: '已在 0.2.25 修复' }

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escAttr = (s) => esc(s).replace(/"/g, '&quot;')

function locLinks(it) {
  return (it.locations ?? [])
    .map(([file, line]) => '<a href="../' + file + '#L' + line + '">' + file + ':' + line + '</a>')
    .join(' · ')
}

function card(it) {
  const fam = FAMILY[it.family] ?? it.family
  const st = it.state ?? 'open'
  const src = locLinks(it)
  const body = [
    '<h3>判定与影响</h3><p>' + (it.judge ?? '') + '</p>',
    '<h3>源码位置</h3><p>' + (src || '（见正文）') + '</p>',
    '<h3>触发 / 预期 / 实际</h3><p>触发：' + (it.trigger ?? '') + '</p><p>预期：' + (it.expected ?? '') + '</p><p>实际：' + (it.actual ?? '') + '</p>',
    '<h3>根因与代码证据</h3><p>' + (it.mechanism ?? '') + '</p><pre><code>' + esc(it.code ?? '') + '</code></pre>',
    '<h3>反证检查</h3><p>' + (it.counter ?? '') + '</p>',
    '<h3>验证记录</h3><p>' + (it.validation ?? '') + '</p><p>原验证命令或记录：' + (it.output ?? '') + '</p>',
    '<h3>修复建议与回归要求</h3><p>' + (it.fix ?? '') + '</p><p>' + (it.regression ?? '') + '</p>'
  ].join('')
  return [
    '<article class="issue" id="' + it.id + '" data-state="' + st + '">',
    '<div class="cardhead"><div class="meta"><span class="id">' + it.id + '</span><span class="badge ' + it.priority.toLowerCase() + '">' + it.priority + '</span><span class="badge">' + it.family + ' 族 · ' + esc(fam) + '</span><span class="badge ' + st + '">' + STATE[st] + '</span></div>',
    '<div class="cardacts"><button class="primary" data-copy="' + it.id + '" aria-label="复制 ' + it.id + ' 完整正文">复制正文</button><button class="ghost" data-demand="' + it.id + '" aria-label="把 ' + it.id + ' 转成需求稿">复制需求稿</button></div></div>',
    '<h2>' + esc(it.title) + '</h2>',
    '<div class="summary" data-plain="1"><strong>大白话：</strong>' + (it.plain ?? '') + '</div>',
    '<div class="summary" data-plain="1"><strong>改完什么样：</strong>' + (it.after ?? '') + '</div>',
    '<div class="summary">' + (it.tech ?? '') + '</div>',
    '<div class="source">' + (src ? src + '<br>' : '') + '「复制正文」包含完整证据与可选引用附录；「复制为需求稿」按 S1 输入重组并剥离行号。</div>',
    '<p><strong>' + (it.statusLine ?? STATE[st]) + '</strong>。' + (it.statusNote ?? '') + '</p>',
    '<details id="details-' + it.id + '"><summary>展开完整正文 / 证据 / 建议</summary><div class="body">' + body + '</div></details>',
    '</article>'
  ].join('')
}

// ---- 4. 卡片区 ----
const cardsHtml = issues.map(card).join('\n')

// ---- 5. 侧栏编号（最新在前） ----
const navHtml = [...issues].reverse().map((it) =>
  '<a href="#' + it.id + '" data-nav="' + it.id + '" title="' + escAttr(it.priority + ' · ' + it.title) + '">' + it.id + '</a>'
).join('')

// ---- 6. 修复顺序（梯队） ----
const LADDERS = JSON.parse(readFileSync(join(here, 'ladders.json'), 'utf8'))
let orderHtml = '<section id="order" class="body" hidden><h2>修复顺序 · 先修哪条</h2><p>顺序按「入口站得住 → 出口能拿走 → 判据站得住 → 契约补齐 → 界面顺手」排。它和全文第 12 章的三步走是同一件事的两种粒度：前三梯队决定这套方案能不能成立，后两梯队决定它稳不稳、顺不顺。入口不通，后面都是空的；出口拿不走，用户还是要盯着中间过程；判据不可信，出口就是假的。</p>'
let seq = 0
for (const lad of LADDERS) {
  orderHtml += '<h3>' + esc(lad.title) + '</h3><p>' + lad.intro + '</p><div class="tablewrap"><table><thead><tr><th>顺序</th><th>编号</th><th>问题</th><th>级别</th></tr></thead><tbody>'
  for (const id of lad.ids) {
    const it = byId.get(id)
    if (!it) throw new Error('梯队引用了不存在的编号：' + id)
    seq += 1
    orderHtml += '<tr><td>' + seq + '</td><td><a href="#' + id + '" data-jump="' + id + '">' + id + '</a> <span class="badge ' + (it.state ?? 'open') + '">' + STATE[it.state ?? 'open'] + '</span></td><td>' + esc(it.title) + '</td><td>' + it.priority + '</td></tr>'
  }
  orderHtml += '</tbody></table></div>'
}
orderHtml += '</section>'

// ---- 7. 全文区 ----
const fullRaw = readdirSync(here).filter(f => /^full-\d+\.html$/.test(f)).sort()
  .map(f => readFileSync(join(here, f), 'utf8')).join('\n')
const fullHtml = '<section id="full" class="body">' + fullRaw + '</section>'

// ---- 8. report-data ----
const plainOf = (html) => String(html ?? '').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim()

function copyOf(it) {
  const L = []
  L.push('【' + it.id + '】' + it.title + '（' + it.priority + ' · ' + it.family + ' 族 · ' + (FAMILY[it.family] ?? '') + ' · ' + STATE[it.state ?? 'open'] + '）')
  L.push('')
  L.push('大白话：' + plainOf(it.plain))
  L.push('改完什么样：' + plainOf(it.after))
  L.push('技术摘要：' + plainOf(it.tech))
  L.push('')
  L.push('源码位置：' + (it.locations ?? []).map(([f, l]) => f + ':' + l).join('、'))
  L.push('')
  L.push('判定与影响：' + plainOf(it.judge))
  L.push('')
  L.push('触发：' + plainOf(it.trigger))
  L.push('预期：' + plainOf(it.expected))
  L.push('实际：' + plainOf(it.actual))
  L.push('')
  L.push('根因与代码证据：')
  L.push(it.code ?? '')
  L.push('')
  L.push('反证检查：' + plainOf(it.counter))
  L.push('验证记录：' + plainOf(it.validation))
  L.push('原验证命令或记录：' + plainOf(it.output))
  L.push('')
  L.push('修复建议：' + plainOf(it.fix))
  L.push('回归要求：' + plainOf(it.regression))
  return L.join('\n')
}

const data = {
  title: 'Flowgate 下一阶段产品优化研究报告',
  date: '2026-12-01',
  commit: 'c9e3c13',
  version: '0.2.25',
  families: FAMILY,
  order: LADDERS.map((l) => ({ title: l.title, ids: l.ids, why: l.intro })),
  issues: issues.map((it) => ({
    id: it.id,
    priority: it.priority,
    family: it.family,
    state: it.state ?? 'open',
    title: it.title,
    plain: plainOf(it.plain),
    locations: it.locations ?? [],
    trigger: plainOf(it.trigger),
    expected: plainOf(it.expected),
    actual: plainOf(it.actual),
    mechanism: plainOf(it.mechanism),
    code: it.code ?? '',
    impact: plainOf(it.judge),
    counter: plainOf(it.counter),
    validation: plainOf(it.validation),
    output: plainOf(it.output),
    fix: plainOf(it.fix),
    regression: plainOf(it.regression),
    copy: copyOf(it),
    seeAlso: it.seeAlso ?? []
  })),
  source: plainOf(fullRaw)
}

// ---- 9. source-data（真实源码快照） ----
const wanted = new Map()
for (const it of issues) for (const [file, line] of it.locations ?? []) {
  if (!wanted.has(file)) wanted.set(file, new Set())
  wanted.get(file).add(line)
}
const sourceData = []
for (const [file, lines] of wanted) {
  const abs = join(root, file)
  if (!existsSync(abs)) continue
  const text = readFileSync(abs, 'utf8').split(/\r?\n/)
  for (const line of [...lines].sort((a, b) => a - b)) {
    const start = Math.max(1, line - 8)
    const end = Math.min(text.length, line + 8)
    const rows = []
    for (let n = start; n <= end; n += 1) rows.push({ line: n, text: text[n - 1] })
    sourceData.push({ href: '../' + file + '#L' + line, path: file, line, rows })
  }
}

// ---- 10. 组装 ----
const counts = {}
for (const it of issues) counts[it.priority] = (counts[it.priority] ?? 0) + 1
const famCounts = {}
for (const it of issues) famCounts[it.family] = (famCounts[it.family] ?? 0) + 1
const famLine = Object.keys(FAMILY).filter((k) => famCounts[k]).map((k) => k + ' 族 ' + famCounts[k] + ' 项').join(' / ')
const prioLine = ['P0', 'P1', 'P2', 'P3'].filter((k) => counts[k]).map((k) => k + ' ' + counts[k] + ' 项').join(' / ')

const header = [
  '<header>',
  '<h1>Flowgate 下一阶段<br>产品优化研究报告</h1>',
  '<p>' + issues.length + ' 项记录 / ' + issues[0].id + '–' + issues[issues.length - 1].id + ' · ' + prioLine + ' · ' + famLine + ' · 2026-12-01</p>',
  '<p>代码基线 0.2.25 / c9e3c13 · 只读审读 lib/ 全部 35 个模块 + docs/ 三份不变量与验证文档 + 上一轮合并核验报告（N01–N22 已修复，不重复收录） · 含同类工具对比与用户真实需求证据</p>',
  '<p><strong>这是一份研究报告，不是缺陷清单。</strong>全文 13 章：产品形态的三次偏移、一次任务要付多少成本、用户真正想要什么、同类工具怎么解同一个问题、三条互斥路线与取舍、目标形态的一条链路、七项变化逐条对照、落到代码改哪几处、还没定的四件事、这套东西可能错在哪、三步走与五梯队。后面那 82 条记录是支撑这些结论的<strong>证据附录</strong>，每条带源码位置、触发条件、根因、反证检查与修复建议，可单独复制成 S1 需求稿。</p>',
  '</header>'
].join('')

const toolbar = [
  '<div class="toolbar"><div class="controls" id="filters">',
  '<input id="search" type="search" placeholder="搜索编号、标题、代码位置、关键词" aria-label="搜索编号和问题正文">',
  '<select id="priority" aria-label="严重度"><option value="">全部严重度</option><option>P0</option><option>P1</option><option>P2</option><option>P3</option></select>',
  '<select id="family" aria-label="维度"><option value="">全部维度</option>',
  ...Object.keys(FAMILY).map((k) => '<option value="' + k + '">' + k + ' · ' + FAMILY[k] + '</option>'),
  '</select>',
  '<select id="state" aria-label="状态"><option value="">全部状态</option><option value="open">待修复</option><option value="planned">已列入下一阶段</option><option value="fixed">已在 0.2.25 修复</option><option value="refuted">评估后不采纳</option></select>',
  '<label style="display:flex;align-items:center;gap:6px;font-size:13px;white-space:nowrap"><input type="checkbox" id="withRefs" checked>复制时附加被引用条目</label>',
  '<button id="reset">重置筛选</button>',
  '</div></div>'
].join('')

const layoutOpen = [
  '<div class="layout"><aside><h2>问题编号 · 最新在前</h2>',
  '<nav id="nav" class="navgrid" aria-label="问题编号">' + navHtml + '</nav>',
  '<p class="helper">编号 N01–N82 按发现顺序排列；「修复顺序」页签按「入口 → 出口 → 判据 → 契约 → 界面」重排，两处是同一批条目。点编号跳转，点卡片右上角可复制正文或转成需求稿。</p></aside>',
  '<main><div class="tabs"><button id="fullTab" aria-pressed="true">研究报告 · 全文阅读</button><button id="issuesTab">问题库 · 82 条证据</button><button id="orderTab">修复顺序 · 先修哪条</button><button id="expand">全部展开</button><button id="collapse">全部折叠</button></div>',
  '<p id="count" class="count"></p>',
  '<section id="cards" hidden>'
].join('')

const layoutMid = [
  '</section><div id="empty" class="empty" hidden>没有匹配的问题，试试清空筛选或换关键词。</div>',
  fullHtml,
  orderHtml,
  '</main></div>'
].join('')

const dialogs = [
  '<div class="toast" id="toast" role="status" aria-live="polite" hidden></div>',
  '<dialog id="manualDialog" aria-labelledby="manualTitle"><h2 id="manualTitle">手动复制</h2><p>浏览器未允许自动复制，可全选后按 Ctrl+C / ⌘C。</p><textarea id="manualText" readonly aria-label="待复制正文"></textarea><div class="dialogactions"><button id="selectText">全选正文</button><button id="closeDialog">关闭</button></div></dialog>',
  '<dialog id="sourceDialog" aria-labelledby="sourceTitle"><h2 id="sourceTitle">源码上下文</h2><p id="sourceNote"></p><pre id="sourceCode"></pre><div class="dialogactions"><button id="closeSource">关闭源码</button></div></dialog>',
  '<noscript><p class="note">本页的筛选、复制与源码定位需要 JavaScript。关闭脚本后仍可通读全部正文与卡片。</p></noscript>'
].join('')

const patchCss = [
  '<style>',
  '.badge.open{background:#fff1dd;color:#96520b}',
  '.badge.planned{background:#e8eefc;color:#2a4f9c}',
  'article.issue[data-state="open"] .badge.open,article.issue[data-state="planned"] .badge.planned{font-weight:600}',
  '.tablewrap table td:first-child{white-space:nowrap}',
  '</style>'
].join('\n')

const html = [
  '<!DOCTYPE html>',
  '<html lang="zh-CN">',
  '<head>',
  '<meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<title>Flowgate 下一阶段产品优化研究报告 · 2026-12-01</title>',
  styles.map((s) => '<style>' + s + '</style>').join('\n'),
  patchCss,
  '</head><body>',
  header,
  toolbar,
  layoutOpen,
  cardsHtml,
  layoutMid,
  dialogs,
  '<script type="application/json" id="report-data">' + JSON.stringify(data) + '</script>',
  '<script type="application/json" id="source-data">' + JSON.stringify(sourceData) + '</script>',
  '<script>' + refJs + '</script>',
  '</body></html>'
].join('\n')

writeFileSync(OUT, html, 'utf8')

// --selftest：把 selftest.html 注入临时副本，供 headless 渲染断言（不影响交付文件）
if (process.argv.includes('--selftest')) {
  const snippet = readFileSync(join(here, 'selftest.html'), 'utf8')
  const testHtml = html.replace('</body></html>', snippet + '\n</body></html>')
  const testOut = join(here, '..', '_selftest-report.html')
  writeFileSync(testOut, testHtml, 'utf8')
  console.log('selftest -> ' + testOut)
}

console.log(JSON.stringify({
  out: OUT,
  issues: issues.length,
  bytes: Buffer.byteLength(html, 'utf8'),
  lines: html.split('\n').length,
  sourceEntries: sourceData.length,
  prio: counts,
  fam: famCounts
}, null, 2))
