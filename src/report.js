const labels = { failed: '执行失败', passed: '已通过', partial: '部分执行' }
const reasons = {
  limit: '超出执行范围', 'screenshots-disabled': '按配置关闭截图',
  'previous-failure': '前一步失败', 'connection-failed': '未能连接',
  'report-preflight': '无法创建报告目录',
}

function escape(value) {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

function data(value) {
  return '<pre>' + escape(JSON.stringify(value, null, 2)) + '</pre>'
}

function evidence(step) {
  const image = encodeURIComponent(step.image)
  return `<figure>
    <a href="${image}"><img loading="lazy" src="${image}" alt="步骤 ${step.number} 截图"></a>
    <figcaption>第 ${step.number} 步 · ${escape(step.label ?? step.op)}
    <p>${step.ok ? '已截图，视觉效果待查看' : '失败现场'}</p></figcaption>
  </figure>`
}

function stepRow(entry) {
  const status = entry.skip ? 'skipped' : entry.ok ? 'ok' : 'bad'
  const info = entry.skip ? reasons[entry.skip] : entry.ok ? '通过' : entry.error.code
  const timing = entry.skip ? '' : entry.durationMs + ' ms'
  const summary = `<span class="number">${entry.number}</span>
    <b>${escape(entry.label ?? entry.op)}</b>
    <span class="${status}">${escape(info)}</span><span>${timing}</span>`
  if (entry.skip) return `<div class="row skipped">${summary}</div>`
  return `<details${entry.ok ? '' : ' open'}><summary class="row">${summary}</summary>
    ${entry.error ? `<p>${escape(entry.error.message)} · ${escape(entry.next)}</p>` : ''}
    ${data({ step: entry.step, result: entry.result, error: entry.error, trace: entry.trace })}
  </details>`
}

export function renderReport(report) {
  const entries = [...report.steps, ...report.skipped].sort((a, b) => a.number - b.number)
  const passed = report.steps.filter(step => step.ok).length
  const images = report.steps.filter(step => step.image)
  const session = report.session
  const failure = report.steps.find(step => !step.ok)
  const failedAt = failure ? `第 ${failure.number} 步 · ${failure.trace.phase}` : '运行环境'
  const context = session ? [session.project ?? '仅端口观察', session.port, session.identity?.source].filter(Boolean).join(' · ') : ''
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(report.name)} · mp-e2e</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f5f6f2;color:#172924;font:15px/1.65 "Segoe UI","Microsoft YaHei",sans-serif;overflow-wrap:anywhere}
main{width:min(1100px,92%);margin:24px auto 48px}
header,.headline{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
header{padding-bottom:12px;border-bottom:1px solid #cedbd4;color:#53685f}
header b{font:700 20px Consolas,monospace;color:#14543e}
h1{font-size:clamp(24px,4vw,38px);margin:18px 0 4px}
h2{margin:24px 0 10px;font-size:20px}
p{margin:6px 0 16px;color:#51635d}
.metrics,.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}
.metrics{background:#173f34;color:white;padding:20px;border-radius:12px}
.metrics b{display:block;font-size:clamp(17px,3vw,30px)}
.cards{grid-template-columns:repeat(auto-fit,minmax(min(280px,100%),1fr))}
figure,.steps,.warning,.panel{margin:0;background:white;border:1px solid #d4dfd9;border-radius:12px;overflow:hidden}
figure{display:flex;align-items:center;gap:16px;padding:18px}
figure a{width:46%;flex-shrink:0}
figure img{display:block;max-height:375px;max-width:100%;border:1px solid #cbd7d2;border-radius:6px;cursor:zoom-in}
.headline strong{font-size:17px}
.ok,.passed,.number{color:#176345}
.bad,.failed{color:#aa2920}
.partial{color:#86520c}
.skipped{color:#6a736f}
.warning{padding:16px;border-left:5px solid #bb422a;margin-top:18px}
.row{display:grid;align-items:center;grid-template-columns:36px 1fr minmax(88px,30%) 86px;gap:10px;padding:12px 18px}
.row span:last-child{text-align:right;font-variant-numeric:tabular-nums}
summary{cursor:pointer}
summary b:after{content:' ＋';color:#57836b}
details[open] summary b:after{content:' −'}
.steps>*+*,.panel{border-top:1px solid #d4dfd9}
summary:hover,details[open] summary{background:#edf5ef}
details p,.panel summary{padding:12px 18px;margin:0}
pre{margin:0;padding:14px 18px;background:#f1f5f2;white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.55 Consolas,monospace}
.panel{margin-top:14px}
dialog{border:0;border-radius:12px;max-width:94vw}
dialog::backdrop{background:#10231fc9}
dialog img{display:block;width:min(75vw,50vh);max-height:76vh;object-fit:contain}
button{width:100%;margin-top:10px;border:0;border-radius:6px;background:#163f33;color:white;font:inherit;cursor:pointer;padding:8px}
@media(max-width:600px){
  body{font-size:14px}
  .metrics{padding:12px;gap:8px;font-size:12px}
  .row{grid-template-columns:22px 1fr 76px;gap:5px;padding:10px}
  .row span:nth-child(3){grid-column:2/4;grid-row:2}
}
</style></head><body><main>
<header><b>mp-e2e</b>${escape(report.createdAt)}</header>
<div class="headline"><h1>${escape(report.name)}</h1><strong class="${report.status}">${labels[report.status]}</strong></div>
<p>${escape(context)}</p>
<div class="metrics">
<div>通过 / 总步数<b>${passed} / ${report.total}</b></div>
<div>运行耗时<b>${(report.durationMs / 1000).toFixed(3)} s</b></div>
<div>步骤耗时<b>${(report.timings.steps / 1000).toFixed(3)} s</b></div>
</div>
<p>计划执行前 ${report.throughStep} 步，实际执行 ${report.steps.length} 步，跳过 ${report.skipped.length} 步。${report.scope?.stopBefore ? '已设置在「' + escape(report.scope.stopBefore) + '」前停止。' : ''}运行耗时统计至生成报告前。</p>
${report.error ? `<div class="warning"><b>${escape(failedAt)} · ${escape(report.error.code)}</b>
<p>${escape(report.error.message)}</p>${escape(report.next)}</div>` : ''}
${images.length ? `<h2>关键画面</h2><div class="cards">${images.map(evidence).join('')}</div>` : ''}
<h2>执行过程</h2><div class="steps">${entries.map(stepRow).join('')}</div>
<details class="panel"><summary>连接、计时与错误详情</summary>${data({
    session, scope: report.scope, timingsMs: report.timings, failure: report.error, cleanup: report.cleanupError,
    restored: report.restored, reportError: report.reportError,
    screenshotError: report.failureScreenshotError,
  })}</details>
${report.diagnostics ? `<details class="panel"><summary>运行诊断</summary>${data(report.diagnostics)}</details>` : ''}
</main><dialog><img alt="放大查看"><form method="dialog"><button>关闭</button></form></dialog>
<script>
const viewer = document.querySelector('dialog')
for (const link of document.querySelectorAll('figure a')) {
  link.addEventListener('click', event => {
    event.preventDefault()
    viewer.querySelector('img').src = link.href
    viewer.showModal()
  })
}
</script></body></html>`
}
