/** Self-contained HTML report (inline CSS, no external assets or scripts). */
import { fmtBytes, fmtMs, shortUrl, esc, truncate, SEVERITY_LABEL } from './util.js';

const TYPE_COLORS = {
  script: '#f59e0b', stylesheet: '#6366f1', image: '#10b981', font: '#ec4899',
  xhr: '#06b6d4', fetch: '#06b6d4', document: '#64748b', media: '#a855f7', other: '#94a3b8',
};

const GRADE_TEXT = { A: '优秀', B: '良好', C: '一般', D: '较差', F: '差' };
const RATING_TEXT = { good: '良好', warning: '需改进', critical: '差', null: '未采集' };

function css() {
  return `
:root{--bg:#f6f7fb;--card:#fff;--ink:#111827;--muted:#6b7280;--line:#e5e7eb;--good:#16a34a;--warn:#d97706;--bad:#dc2626;--info:#2563eb;--accent:#4f46e5;}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.page{max-width:1180px;margin:0 auto;padding:28px 20px 60px}
h1,h2,h3{margin:0;font-weight:650;letter-spacing:-.01em}
h2{font-size:17px;margin-bottom:14px}
a{color:var(--accent)}
code,.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace}
.hero{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;background:linear-gradient(135deg,#1e1b4b,#312e81 55%,#4338ca);color:#fff;border-radius:18px;padding:26px 28px;margin-bottom:18px}
.brand{font-size:12px;letter-spacing:.14em;text-transform:uppercase;opacity:.75;margin-bottom:8px}
.hero h1{font-size:24px;line-height:1.3}
.hero .url{font-size:13px;opacity:.8;word-break:break-all;margin-top:4px}
.hero .meta{font-size:12px;opacity:.72;margin-top:10px}
.score{flex:none;text-align:center;background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.22);border-radius:16px;padding:12px 20px;min-width:128px}
.score-num{font-size:44px;font-weight:750;line-height:1.05}
.score-grade{font-size:13px;opacity:.9;margin-top:2px}
.score.A,.score.B{box-shadow:inset 0 0 0 2px rgba(74,222,128,.65)}
.score.C{box-shadow:inset 0 0 0 2px rgba(251,191,36,.65)}
.score.D,.score.F{box-shadow:inset 0 0 0 2px rgba(248,113,113,.75)}
.vitals{display:grid;grid-template-columns:repeat(6,1fr);gap:12px;margin-bottom:18px}
.vital{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px 14px 12px;position:relative;overflow:hidden}
.vital::before{content:"";position:absolute;left:0;top:0;bottom:0;width:4px;background:#cbd5e1}
.vital.good::before{background:var(--good)}.vital.warning::before{background:var(--warn)}.vital.critical::before{background:var(--bad)}
.vital .label{font-size:12px;color:var(--muted)}
.vital .value{font-size:22px;font-weight:700;margin:2px 0 2px;letter-spacing:-.02em}
.vital .rate{font-size:12px;font-weight:600}
.vital.good .rate{color:var(--good)}.vital.warning .rate{color:var(--warn)}.vital.critical .rate{color:var(--bad)}
.vital .hint{font-size:11px;color:var(--muted)}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:20px 22px;margin-bottom:18px}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:18px}
.grid2>.card{margin-bottom:0}
.grid2{margin-bottom:18px}
.stats{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}
.stat{background:#f8fafc;border:1px solid var(--line);border-radius:10px;padding:9px 12px}
.stat .k{font-size:12px;color:var(--muted)}.stat .v{font-size:16px;font-weight:650}
.bottlenecks{margin:0;padding-left:20px}
.bottlenecks li{margin:4px 0;font-weight:550}
.counts{margin-top:12px;font-size:13px;color:var(--muted)}
.finding{border:1px solid var(--line);border-left-width:4px;border-radius:12px;padding:14px 16px;margin-bottom:12px;background:#fff}
.finding.critical{border-left-color:var(--bad);background:#fff7f7}
.finding.warning{border-left-color:var(--warn);background:#fffbf5}
.finding.info{border-left-color:var(--info)}
.finding.good{border-left-color:var(--good);background:#f6fef9}
.finding .head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.finding .title{font-weight:650;font-size:15px}
.badge{font-size:11px;font-weight:650;padding:1px 8px;border-radius:999px;border:1px solid currentColor}
.badge.critical{color:var(--bad)}.badge.warning{color:var(--warn)}.badge.info{color:var(--info)}.badge.good{color:var(--good)}
.finding .detail{margin:6px 0 0;color:#374151}
.finding ul{margin:8px 0 0;padding-left:18px}
.finding li{color:#374151;word-break:break-all}
.finding .suggest{margin-top:8px;font-size:13px;color:#1f2937;background:rgba(79,70,229,.06);border-radius:8px;padding:8px 10px}
.finding .suggest b{color:var(--accent)}
.legend{display:flex;gap:12px;flex-wrap:wrap;font-size:12px;color:var(--muted);margin-bottom:10px}
.legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:4px;vertical-align:-1px}
.wf{position:relative}
.wf-axis{display:grid;grid-template-columns:300px 1fr;font-size:11px;color:var(--muted);margin-bottom:4px}
.wf-axis .ticks{position:relative;height:14px}
.wf-axis .tick{position:absolute;transform:translateX(-50%)}
.wf-body{position:relative}
.wf-markers{position:absolute;left:300px;right:0;top:0;bottom:0;pointer-events:none;z-index:2}
.wf-marker{position:absolute;top:0;bottom:0;width:0;border-left:1.5px dashed var(--c)}
.wf-marker span{position:absolute;top:-17px;left:3px;font-size:10px;font-weight:650;color:var(--c);white-space:nowrap;background:var(--card);padding:0 3px;border-radius:3px}
.wf-row{display:grid;grid-template-columns:300px 1fr;align-items:center;height:22px}
.wf-row:hover{background:#f1f5f9}
.wf-name{font-size:12px;padding-right:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#374151}
.wf-name .t{display:inline-block;font-size:10px;padding:0 5px;border-radius:4px;color:#fff;margin-right:6px;vertical-align:1px}
.wf-track{position:relative;height:12px;background:repeating-linear-gradient(90deg,#f8fafc 0 39px,#f1f5f9 39px 40px);border-radius:3px}
.wf-bar{position:absolute;top:1px;height:10px;border-radius:3px;min-width:2px;opacity:.92}
.wf-bar.failed{background:var(--bad)!important}
.wf-bar.cached{opacity:.45}
.wf-note{font-size:12px;color:var(--muted);margin-top:8px}
.bars .row{display:grid;grid-template-columns:90px 1fr 130px;align-items:center;gap:10px;margin:7px 0;font-size:13px}
.bars .track{height:10px;background:#f1f5f9;border-radius:5px;overflow:hidden}
.bars .fill{height:100%;border-radius:5px;background:var(--accent)}
.bars .num{text-align:right;color:var(--muted);font-size:12px}
table{width:100%;border-collapse:collapse;font-size:12.5px}
th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600;font-size:11.5px;text-transform:uppercase;letter-spacing:.04em}
td.url{word-break:break-all;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:11.5px}
.num-r{text-align:right;white-space:nowrap}
.st{font-weight:650}.st.ok{color:var(--good)}.st.err{color:var(--bad)}.st.warn{color:var(--warn)}
.console-item{border:1px solid var(--line);border-radius:10px;padding:9px 12px;margin-bottom:8px;background:#fafafa}
.console-item.error{background:#fff7f7;border-color:#fecaca}
.console-item.warning{background:#fffbf5;border-color:#fde68a}
.console-item .tag{font-size:11px;font-weight:650;margin-right:6px;color:var(--muted)}
.console-item .txt{word-break:break-all;white-space:pre-wrap}
.console-item .loc{font-size:11.5px;color:var(--muted);margin-top:2px;word-break:break-all}
details summary{cursor:pointer;list-style:none}
details summary::-webkit-details-marker{display:none}
details summary h2{display:inline;margin:0}
details summary::after{content:" ▸";color:var(--muted)}
details[open] summary::after{content:" ▾"}
.empty{color:var(--muted);font-size:13px}
footer{text-align:center;color:var(--muted);font-size:12px;margin-top:24px}
@media (max-width:860px){.vitals{grid-template-columns:repeat(3,1fr)}.grid2{grid-template-columns:1fr}.wf-axis,.wf-row{grid-template-columns:150px 1fr}.wf-markers{left:150px}}
@media print{body{background:#fff}.hero{background:#312e81!important;-webkit-print-color-adjust:exact}}
`;
}

function ratingClass(r) {
  return r || '';
}

function vitalCard(label, value, rating, hint, rateText = null) {
  return `<div class="vital ${ratingClass(rating)}"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div><div class="rate">${esc(rateText ?? RATING_TEXT[rating ?? null])}</div><div class="hint">${esc(hint)}</div></div>`;
}

function findingHtml(f) {
  const evidence = f.evidence?.length
    ? `<ul>${f.evidence.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : '';
  const suggestion = f.suggestion ? `<div class="suggest"><b>建议</b>：${esc(f.suggestion)}</div>` : '';
  return `<div class="finding ${f.severity}">
  <div class="head"><span class="title">${esc(f.title)}</span><span class="badge ${f.severity}">${esc(SEVERITY_LABEL[f.severity])}</span></div>
  ${f.detail ? `<p class="detail">${esc(f.detail)}</p>` : ''}${evidence}${suggestion}
</div>`;
}

function waterfallHtml(snapshot, vit) {
  const reqs = (snapshot.requests || []).slice().sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0));
  if (!reqs.length) return '<p class="empty">没有请求数据。</p>';
  const maxCandidate = Math.max(
    ...reqs.map((r) => r.endTime ?? r.startTime ?? 0),
    vit.lcp ?? 0, vit.fcp ?? 0, vit.dcl ?? 0, vit.load ?? 0,
    100,
  );
  const maxT = Math.ceil(maxCandidate * 1.06);
  const pct = (t) => Math.max(0, Math.min(100, (t / maxT) * 100));
  const shown = reqs.slice(0, 140);

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => `<span class="tick" style="left:${f * 100}%">${fmtMs(f * maxT)}</span>`).join('');

  const markers = [
    ['FCP', vit.fcp, '#16a34a'],
    ['LCP', vit.lcp, '#dc2626'],
    ['DCL', vit.dcl, '#2563eb'],
    ['Load', vit.load, '#7c3aed'],
  ].filter(([, t]) => t != null && t > 0).map(([label, t, c]) =>
    `<div class="wf-marker" style="left:${pct(t)}%;--c:${c}"><span>${label} ${fmtMs(t)}</span></div>`).join('');

  const rows = shown.map((r) => {
    const start = r.startTime ?? 0;
    const end = r.endTime ?? start;
    const left = pct(start);
    const width = Math.max(0.4, pct(end) - left);
    const color = TYPE_COLORS[r.type] || TYPE_COLORS.other;
    const title = `${r.url}\n状态: ${r.status ?? (r.failed ? '失败' : '—')} · 类型: ${r.type} · 传输: ${fmtBytes(r.transferSize || 0)} · 耗时: ${r.duration != null ? fmtMs(r.duration) : '进行中'} · 开始: ${Math.round(start)}ms`;
    const barClass = `wf-bar${r.failed || (r.status != null && r.status >= 400) ? ' failed' : ''}${r.fromCache ? ' cached' : ''}`;
    return `<div class="wf-row" title="${esc(title)}">
  <div class="wf-name"><span class="t" style="background:${color}">${esc(r.type)}</span>${esc(shortUrl(r.url, 60))}</div>
  <div class="wf-track"><div class="${barClass}" style="left:${left}%;width:${width}%;background:${color}"></div></div>
</div>`;
  }).join('');

  const legend = Object.entries(TYPE_COLORS).filter(([t]) => t !== 'fetch' && t !== 'other').map(([t, c]) => `<span><i style="background:${c}"></i>${t}</span>`).join('') + '<span><i style="background:#dc2626"></i>失败</span>';
  const note = reqs.length > shown.length ? `<div class="wf-note">仅显示前 ${shown.length} 个请求（共 ${reqs.length} 个），完整列表见下方表格。</div>` : '';
  return `<div class="legend">${legend}</div>
<div class="wf">
  <div class="wf-axis"><div>资源（按发起时间）</div><div class="ticks">${ticks}</div></div>
  <div class="wf-body"><div class="wf-markers">${markers}</div>${rows}</div>
</div>${note}`;
}

function requestsTable(reqs) {
  if (!reqs.length) return '<p class="empty">没有请求数据。</p>';
  const rows = reqs.map((r, i) => {
    const ok = !r.failed && r.status != null && r.status < 400;
    const stClass = r.failed || (r.status != null && r.status >= 400) ? 'err' : ok ? 'ok' : '';
    const st = r.failed ? (r.errorText || 'ERR') : (r.status ?? (r.pending ? '进行中' : '—'));
    return `<tr>
  <td class="num-r">${i + 1}</td>
  <td class="st ${stClass}">${esc(st)}</td>
  <td>${esc(r.type)}</td>
  <td>${esc(r.method || 'GET')}</td>
  <td class="num-r">${fmtBytes(r.transferSize || 0)}</td>
  <td class="num-r">${r.decodedSize != null ? fmtBytes(r.decodedSize) : '—'}</td>
  <td class="num-r">${r.duration != null ? fmtMs(r.duration) : '—'}</td>
  <td class="num-r">${r.startTime != null ? `${Math.round(r.startTime)}ms` : '—'}</td>
  <td class="url">${esc(r.url)}${r.fromCache ? ' <span class="badge info">缓存</span>' : ''}${r.renderBlocking === 'blocking' ? ' <span class="badge warning">阻塞渲染</span>' : ''}</td>
</tr>`;
  }).join('');
  return `<div style="overflow-x:auto"><table>
<thead><tr><th class="num-r">#</th><th>状态</th><th>类型</th><th>方法</th><th class="num-r">传输</th><th class="num-r">解压后</th><th class="num-r">耗时</th><th class="num-r">开始</th><th>URL</th></tr></thead>
<tbody>${rows}</tbody></table></div>`;
}

function breakdownHtml(report) {
  const types = report.breakdown.byType;
  const max = Math.max(1, ...types.map((t) => t.transferSize));
  const bars = types.map((t) => `<div class="row"><div>${esc(t.type)} <span style="color:var(--muted)">×${t.count}</span></div><div class="track"><div class="fill" style="width:${(t.transferSize / max) * 100}%;background:${TYPE_COLORS[t.type] || TYPE_COLORS.other}"></div></div><div class="num">${fmtBytes(t.transferSize)}${t.decodedSize ? ` / ${fmtBytes(t.decodedSize)}` : ''}</div></div>`).join('');
  return `<div class="bars">${bars || '<p class="empty">无数据</p>'}</div>`;
}

function consoleHtml(consoleAll) {
  const errors = consoleAll.filter((e) => e.level === 'error');
  const warnings = consoleAll.filter((e) => e.level === 'warning');
  const others = consoleAll.filter((e) => e.level !== 'error' && e.level !== 'warning');
  const item = (e) => {
    const tag = e.kind === 'exception' ? '未捕获异常' : e.kind === 'log' ? `${e.source}` : `console.${e.type || e.level}`;
    const loc = e.url ? `<div class="loc mono">${esc(shortUrl(e.url, 90))}${e.line != null ? `:${e.line}` : ''}${e.column != null ? `:${e.column}` : ''}</div>` : '';
    return `<div class="console-item ${e.level}"><div class="txt"><span class="tag">[${Math.round(e.time ?? 0)}ms] ${esc(tag)}</span>${esc(truncate(e.text, 1200))}</div>${loc}</div>`;
  };
  const section = (title, list, limit = 25) => {
    if (!list.length) return '';
    return `<h3 style="font-size:13px;color:var(--muted);margin:14px 0 8px">${title}（${list.length}）</h3>${list.slice(0, limit).map(item).join('')}${list.length > limit ? `<p class="empty">…还有 ${list.length - limit} 条</p>` : ''}`;
  };
  let html = section('未捕获异常', consoleAll.filter((e) => e.kind === 'exception'));
  html += section('错误', consoleAll.filter((e) => e.level === 'error' && e.kind !== 'exception'));
  html += section('警告', warnings);
  if (others.length) {
    html += `<details style="margin-top:12px"><summary style="font-size:13px;color:var(--muted)">其他日志（${others.length}）</summary><div style="margin-top:10px">${others.slice(0, 40).map(item).join('')}</div></details>`;
  }
  return html || '<p class="empty">页面没有产生任何控制台输出。</p>';
}

export function buildHtmlReport(snapshot, report) {
  const v = report.vitals;
  const t = report.totals;
  const r = report.ratings;
  const m = report.meta;
  const consoles = snapshot?.console || [];
  const errorCount = consoles.filter((e) => e.level === 'error').length;
  const emu = m.emulation && Object.keys(m.emulation).length ? ` · 环境模拟 ${JSON.stringify(m.emulation)}` : '';
  const metaLine = `采集于 ${m.capturedAt || '—'} · ${m.browser?.name || 'Chromium'} ${m.browser?.version || ''} · ${m.ignoreCache ? '冷启动（缓存已禁用）' : '缓存启用'}${emu}${m.timedOut ? ' · ⚠️ 等待超时，数据可能不完整' : ''}`;

  const vitals = [
    vitalCard('TTFB', fmtMs(v.ttfb), r.ttfb, '≤ 800ms'),
    vitalCard('FCP', fmtMs(v.fcp), r.fcp, '≤ 1.8s'),
    vitalCard('LCP', fmtMs(v.lcp), r.lcp, '≤ 2.5s'),
    vitalCard('CLS', v.cls != null ? String(v.cls) : '—', r.cls, '≤ 0.1'),
    vitalCard('TBT', fmtMs(v.tbt), r.tbt, '≤ 200ms'),
    vitalCard('Load', fmtMs(v.load), null, v.dcl != null ? `DCL ${fmtMs(v.dcl)}` : '', '—'),
  ].join('');

  const lcpDesc = v.lcpElement && (v.lcpElement.tag || v.lcpElement.url)
    ? `<p class="empty" style="margin:-6px 0 14px">LCP 元素：<span class="mono">${esc(v.lcpElement.tag || '?')}</span>${v.lcpElement.url ? ` ${esc(shortUrl(v.lcpElement.url, 90))}` : ''}${v.lcpElement.size ? `（面积 ${Math.round(v.lcpElement.size)}px²）` : ''}</p>` : '';

  const bottlenecks = report.summary.bottlenecks.length
    ? `<ol class="bottlenecks">${report.summary.bottlenecks.map((b) => `<li>${esc(b)}</li>`).join('')}</ol>`
    : '<p class="empty">未发现明显瓶颈。</p>';

  const stats = [
    ['请求总数', `${t.requests} 个${t.failed ? `（失败 ${t.failed}）` : ''}`],
    ['总传输量', fmtBytes(t.transferSize)],
    ['首屏阶段传输', fmtBytes(t.initialTransferSize)],
    ['首屏 JS', `${fmtBytes(t.js.initialTransferSize)} / ${t.js.initialCount} 个`],
    ['JavaScript 合计', `${fmtBytes(t.js.transferSize)} / ${t.js.count} 个`],
    ['图片合计', `${fmtBytes(t.images.transferSize)} / ${t.images.count} 个`],
    ['第三方资源', `${fmtBytes(t.thirdParty.transferSize)} / ${t.thirdParty.count} 个`],
    ['控制台', `${errorCount} 错误 · ${t.exceptions} 异常`],
  ].map(([k, val]) => `<div class="stat"><div class="k">${esc(k)}</div><div class="v">${esc(val)}</div></div>`).join('');

  const domains = report.breakdown.byDomain.length
    ? `<table><thead><tr><th>域名</th><th class="num-r">请求</th><th class="num-r">传输</th><th>第三方</th></tr></thead><tbody>${report.breakdown.byDomain.slice(0, 8).map((d) => `<tr><td class="url">${esc(d.domain)}</td><td class="num-r">${d.count}</td><td class="num-r">${fmtBytes(d.transferSize)}</td><td>${d.thirdParty ? '是' : '否'}</td></tr>`).join('')}</tbody></table>`
    : '<p class="empty">无数据</p>';

  const title = m.title || m.url || '页面';
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DevLens 首屏性能诊断 — ${esc(title)}</title>
<style>${css()}</style>
</head>
<body>
<div class="page">
  <header class="hero">
    <div>
      <div class="brand">DevLens · 首屏性能诊断报告</div>
      <h1>${esc(title)}</h1>
      <div class="url mono">${esc(m.url || '')}</div>
      <div class="meta">${esc(metaLine)}</div>
    </div>
    <div class="score ${esc(report.grade)}">
      <div class="score-num">${report.score}</div>
      <div class="score-grade">${esc(report.grade)} · ${esc(GRADE_TEXT[report.grade] || '')}</div>
    </div>
  </header>

  ${m.navError ? `<div class="finding critical"><div class="head"><span class="title">页面导航失败：${esc(m.navError)}</span></div></div>` : ''}

  <section class="vitals">${vitals}</section>
  ${lcpDesc}

  <section class="grid2">
    <div class="card">
      <h2>主要瓶颈</h2>
      ${bottlenecks}
      <div class="counts">🔴 严重 ${report.summary.critical} · 🟠 警告 ${report.summary.warning} · 🔵 提示 ${report.summary.info}</div>
    </div>
    <div class="card">
      <h2>加载概况</h2>
      <div class="stats">${stats}</div>
    </div>
  </section>

  <section class="card">
    <h2>问题清单</h2>
    ${report.findings.map(findingHtml).join('') || '<p class="empty">未发现问题。</p>'}
  </section>

  <section class="card">
    <h2>首屏瀑布图</h2>
    ${waterfallHtml(snapshot, v)}
  </section>

  <section class="grid2">
    <div class="card"><h2>资源类型构成</h2>${breakdownHtml(report)}</div>
    <div class="card"><h2>域名 Top</h2>${domains}</div>
  </section>

  <section class="card">
    <h2>控制台输出</h2>
    ${consoleHtml(consoles)}
  </section>

  <details class="card">
    <summary><h2>全部请求（${(snapshot?.requests || []).length}）</h2></summary>
    <div style="margin-top:14px">${requestsTable((snapshot?.requests || []).slice().sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0)))}</div>
  </details>

  <footer>Generated by DevLens · ${esc(new Date().toISOString())}</footer>
</div>
</body>
</html>`;
}
