/** Human/AI readable text rendering of snapshots and analysis reports. */
import { fmtBytes, fmtMs, shortUrl, truncate, SEVERITY_ICON, SEVERITY_LABEL } from './util.js';

const RATING_LABEL = { good: '🟢 良好', warning: '🟠 需改进', critical: '🔴 差', null: '➖ 未采集' };

function pad(s, width) {
  s = String(s ?? '');
  // CJK characters occupy roughly two columns in monospace terminals.
  return s + ' '.repeat(Math.max(0, width - dispLen(s)));
}

function dispLen(s) {
  let w = 0;
  for (const ch of String(s)) w += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1;
  return w;
}

function table(headers, rows) {
  const widths = headers.map((h, i) => Math.max(dispLen(h), ...rows.map((r) => dispLen(r[i] ?? ''))));
  const line = (cells) => '| ' + cells.map((c, i) => pad(c ?? '', widths[i])).join(' | ') + ' |';
  return [line(headers), '|' + widths.map((w) => '-'.repeat(w + 2)).join('|') + '|', ...rows.map(line)].join('\n');
}

function statusLabel(r) {
  if (r.failed) return r.canceled ? '取消' : (r.errorText ? truncate(r.errorText, 14) : 'ERR');
  if (r.status == null) return r.pending ? '…' : '—';
  if (r.fromCache) return `${r.status} 缓存`;
  return String(r.status);
}

function shortPath(u, max = 64) {
  const p = shortUrl(u, max);
  return p;
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export function filterRequests(requests, opts = {}) {
  let out = requests.slice();
  if (opts.type) {
    const types = String(opts.type).toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
    out = out.filter((r) => types.includes(String(r.type).toLowerCase()));
  }
  if (opts.domain) out = out.filter((r) => String(r.url).includes(opts.domain));
  if (opts.failedOnly) out = out.filter((r) => r.failed || (r.status != null && r.status >= 400));
  if (opts.status) {
    const s = String(opts.status);
    if (s === 'error') out = out.filter((r) => r.failed || (r.status != null && r.status >= 400));
    else if (s === 'ok') out = out.filter((r) => !r.failed && r.status != null && r.status < 400);
    else out = out.filter((r) => String(r.status) === s);
  }
  if (opts.minSizeBytes != null) out = out.filter((r) => (r.transferSize || 0) >= Number(opts.minSizeBytes));
  if (opts.search) out = out.filter((r) => String(r.url).toLowerCase().includes(String(opts.search).toLowerCase()));
  const sortBy = opts.sortBy || 'time';
  if (sortBy === 'size') out.sort((a, b) => (b.transferSize || 0) - (a.transferSize || 0));
  else if (sortBy === 'duration') out.sort((a, b) => (b.duration ?? -1) - (a.duration ?? -1));
  else if (sortBy === 'status') out.sort((a, b) => (b.status ?? 0) - (a.status ?? 0));
  else out.sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0));
  return out;
}

export function renderRequests(snapshot, opts = {}) {
  const all = snapshot?.requests || [];
  const filtered = filterRequests(all, opts);
  const limit = Math.min(Math.max(1, Number(opts.limit) || 60), 500);
  const offset = Math.max(0, Number(opts.offset) || 0);
  const page = filtered.slice(offset, offset + limit);
  if (all.length === 0) return '当前快照没有网络请求记录。（如果只是 attach 了一个已加载完成的页面，请使用 attach_page 并 reload=true 重新采集。）';

  const totals = { transfer: 0, decoded: 0 };
  for (const r of filtered) { totals.transfer += r.transferSize || 0; totals.decoded += r.decodedSize || 0; }

  const rows = page.map((r, i) => [
    String(offset + i + 1),
    statusLabel(r),
    r.type,
    fmtBytes(r.transferSize || 0),
    r.duration != null ? fmtMs(r.duration) : '进行中',
    r.startTime != null ? `${Math.round(r.startTime)}ms` : '—',
    truncate(r.url, 110),
  ]);
  const head = `共 ${all.length} 个请求，筛选后 ${filtered.length} 个（传输合计 ${fmtBytes(totals.transfer)}，解压后 ${fmtBytes(totals.decoded)}），按 ${opts.sortBy || 'time'} 排序，显示 ${page.length} 条：`;
  const body = table(['#', '状态', '类型', '传输', '耗时', '开始', 'URL'], rows);
  const more = offset + page.length < filtered.length ? `\n…还有 ${filtered.length - offset - page.length} 条，可用 offset=${offset + page.length} 继续查看。` : '';
  return `${head}\n${body}${more}`;
}

// ---------------------------------------------------------------------------
// Console
// ---------------------------------------------------------------------------

const LEVEL_LABEL = { error: 'error', warning: 'warning', info: 'info', log: 'log', debug: 'debug' };

export function filterConsole(entries, { level = 'all', search = '' } = {}) {
  let out = entries.slice();
  if (level && level !== 'all') {
    if (level === 'error') out = out.filter((e) => e.level === 'error');
    else if (level === 'warning' || level === 'warn') out = out.filter((e) => e.level === 'warning');
    else if (level === 'log') out = out.filter((e) => e.level === 'log');
    else if (level === 'info') out = out.filter((e) => e.level === 'info');
    else if (level === 'debug') out = out.filter((e) => e.level === 'debug');
  }
  if (search) {
    const q = String(search).toLowerCase();
    out = out.filter((e) => String(e.text).toLowerCase().includes(q) || String(e.url || '').toLowerCase().includes(q));
  }
  return out.sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
}

function locText(e) {
  if (!e.url) return '';
  return `（${shortUrl(e.url, 55)}${e.line != null ? `:${e.line}${e.column != null ? `:${e.column}` : ''}` : ''}）`;
}

export function renderConsole(snapshot, opts = {}) {
  const all = snapshot?.console || [];
  const level = opts.level || 'all';
  const limit = Math.min(Math.max(1, Number(opts.limit) || 100), 500);
  const entries = filterConsole(all, { level, search: opts.search || '' });

  const exceptions = entries.filter((e) => e.kind === 'exception');
  const consoleErrors = entries.filter((e) => e.kind === 'console' && e.level === 'error');
  const consoleWarnings = entries.filter((e) => e.kind === 'console' && e.level === 'warning');
  const consoleInfo = entries.filter((e) => e.kind === 'console' && ['info', 'log'].includes(e.level));
  const consoleDebug = entries.filter((e) => e.kind === 'console' && e.level === 'debug');
  const browserErrors = entries.filter((e) => e.kind === 'log' && e.level === 'error');
  const browserOther = entries.filter((e) => e.kind === 'log' && e.level !== 'error');

  const sections = [];
  const pushSection = (title, list, fmt) => {
    if (!list.length) return;
    sections.push(`### ${title}（${list.length}）`);
    for (const e of list.slice(0, limit)) sections.push(`- ${fmt(e)}`);
    if (list.length > limit) sections.push(`- …还有 ${list.length - limit} 条未显示`);
  };

  pushSection('未捕获异常 ❌', exceptions, (e) => {
    const stack = (e.stack || []).slice(1, 3).map((f) => `    at ${f.functionName} (${shortUrl(f.url, 50)}:${f.line})`).join('\n');
    return `[t=${Math.round(e.time ?? 0)}ms] ${e.message || e.text}${locText(e)}${stack ? `\n${stack}` : ''}`;
  });
  pushSection('console.error ❌', consoleErrors, (e) => `[t=${Math.round(e.time ?? 0)}ms] ${truncate(e.text, 600)}${locText(e)}`);
  pushSection('console.warn ⚠️', consoleWarnings, (e) => `[t=${Math.round(e.time ?? 0)}ms] ${truncate(e.text, 600)}${locText(e)}`);
  pushSection('浏览器/网络错误 🌐', browserErrors, (e) => `[t=${Math.round(e.time ?? 0)}ms] [${e.source}] ${truncate(e.text, 600)}${locText(e)}`);
  pushSection('console.info / log ℹ️', consoleInfo, (e) => `[t=${Math.round(e.time ?? 0)}ms] ${truncate(e.text, 400)}${locText(e)}`);
  pushSection('console.debug 🔍', consoleDebug, (e) => `[t=${Math.round(e.time ?? 0)}ms] ${truncate(e.text, 400)}${locText(e)}`);
  pushSection('其他浏览器日志 🔵', browserOther, (e) => `[t=${Math.round(e.time ?? 0)}ms] [${e.source}/${e.level}] ${truncate(e.text, 400)}${locText(e)}`);

  const counts = `控制台汇总：未捕获异常 ${all.filter((e) => e.kind === 'exception').length} 个 · console.error ${all.filter((e) => e.kind === 'console' && e.level === 'error').length} 条 · console.warn ${all.filter((e) => e.kind === 'console' && e.level === 'warning').length} 条 · 浏览器错误日志 ${all.filter((e) => e.kind === 'log' && e.level === 'error').length} 条 · 其他消息 ${all.filter((e) => (e.kind === 'console' && !['error', 'warning'].includes(e.level)) || (e.kind === 'log' && e.level !== 'error')).length} 条`;
  if (entries.length === 0) {
    return `${counts}\n（${level === 'all' ? '页面没有产生任何控制台输出。' : `没有 level=${level} 的记录。`}）`;
  }
  return `${counts}\n筛选 level=${level} 后共 ${entries.length} 条（按时间排序）：\n\n${sections.join('\n')}`;
}

export function renderConsoleBrief(snapshot, max = 3) {
  const all = snapshot?.console || [];
  const errors = all.filter((e) => e.level === 'error');
  if (!errors.length) return '';
  const lines = [`控制台错误（共 ${errors.length} 条，仅显示前 ${Math.min(max, errors.length)} 条）：`];
  for (const e of errors.slice(0, max)) {
    const prefix = e.kind === 'exception' ? '未捕获异常' : e.kind === 'log' ? `[${e.source}]` : 'console.error';
    lines.push(`- [t=${Math.round(e.time ?? 0)}ms] ${prefix}: ${truncate(e.message || e.text, 160)}${locText(e)}`);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Performance
// ---------------------------------------------------------------------------

export function renderPerformance(snapshot, report = null) {
  const v = snapshot?.vitals || {};
  const page = snapshot?.page || null;
  const m = snapshot?.metrics || null;
  const reqs = snapshot?.requests || [];
  const rep = report || null;
  const ratings = rep?.ratings || {};
  const lines = [];

  lines.push('## 首屏性能指标');
  lines.push(`页面: ${snapshot?.meta?.title || '(无标题)'} — ${snapshot?.meta?.url || ''}`);
  lines.push(`采集: ${snapshot?.meta?.capturedAt || ''} · ${snapshot?.meta?.browser?.name || 'Chromium'} ${snapshot?.meta?.browser?.version || ''} · 缓存${snapshot?.meta?.ignoreCache ? '已禁用（冷启动）' : '启用（可能命中缓存）'} · 等待 ${snapshot?.meta?.waitedMs ?? 0}ms${snapshot?.meta?.timedOut ? '（等待超时，页面可能仍在加载）' : ''}`);
  if (snapshot?.meta?.emulation && Object.keys(snapshot.meta.emulation).length) {
    lines.push(`环境模拟: ${JSON.stringify(snapshot.meta.emulation)}`);
  }

  const vitalsRows = [
    ['TTFB', fmtMs(v.ttfb), RATING_LABEL[ratings.ttfb ?? null], '≤ 800ms'],
    ['FCP (首次内容绘制)', fmtMs(v.fcp), RATING_LABEL[ratings.fcp ?? null], '≤ 1.8s'],
    ['LCP (最大内容绘制)', fmtMs(v.lcp), RATING_LABEL[ratings.lcp ?? null], '≤ 2.5s'],
    ['CLS (布局偏移)', v.cls != null ? String(v.cls) : '—', RATING_LABEL[ratings.cls ?? null], '≤ 0.1'],
    ['TBT (总阻塞时间)', fmtMs(v.tbt), RATING_LABEL[ratings.tbt ?? null], '≤ 200ms'],
    ['DOMContentLoaded', fmtMs(v.dcl), '—', ''],
    ['Load', fmtMs(v.load), '—', ''],
  ];
  lines.push(table(['指标', '数值', '评级', '良好阈值'], vitalsRows));

  if (v.lcpElement && (v.lcpElement.tag || v.lcpElement.url)) {
    lines.push(`LCP 元素: ${v.lcpElement.tag || '?'}${v.lcpElement.url ? ` ${shortUrl(v.lcpElement.url, 70)}` : ''}`);
  }
  const timeline = [
    v.ttfb != null ? `TTFB ${fmtMs(v.ttfb)}` : null,
    v.fcp != null ? `FCP ${fmtMs(v.fcp)}` : null,
    v.lcp != null ? `LCP ${fmtMs(v.lcp)}` : null,
    v.dcl != null ? `DCL ${fmtMs(v.dcl)}` : null,
    v.load != null ? `Load ${fmtMs(v.load)}` : null,
  ].filter(Boolean);
  if (timeline.length) lines.push(`时间线: ${timeline.join(' → ')}`);
  if (page?.dom) lines.push(`页面结构: DOM 节点 ${page.dom.nodes} · script ${page.dom.scripts} 个 · stylesheet ${page.dom.stylesheets} 个 · 视口 ${page.viewport ? `${page.viewport.width}×${page.viewport.height} @${page.viewport.dpr}x` : '—'}`);
  if (m) lines.push(`主线程累计: 脚本执行 ${fmtMs(m.scriptDurationMs)} · 布局 ${fmtMs(m.layoutDurationMs)} · 样式计算 ${fmtMs(m.recalcStyleDurationMs)} · 任务总计 ${fmtMs(m.taskDurationMs)} · JS 堆 ${fmtBytes(m.jsHeapUsedBytes)}${page?.memory ? `（页面自报 ${fmtBytes(page.memory.usedJSHeapSize)}）` : ''}`);

  if (page?.longtasks?.length) {
    const topLt = page.longtasks.slice().sort((a, b) => b.duration - a.duration).slice(0, 5);
    lines.push(`长任务: 共 ${page.longtasks.length} 个，最长 ${Math.round(Math.max(...page.longtasks.map((t) => t.duration)))}ms；最大几个: ${topLt.map((t) => `t=${Math.round(t.start)}ms 持续 ${Math.round(t.duration)}ms`).join('，')}`);
  } else if (page && !page.observer) {
    lines.push('长任务/CLS 观测器: 未注入（attach 已有页面且未 reload），CLS/TBT 可能不完整。');
  }

  if (rep) {
    const t = rep.totals;
    lines.push('');
    lines.push('## 资源构成');
    lines.push(`请求 ${t.requests} 个 · 总传输 ${fmtBytes(t.transferSize)} · 解压后 ${fmtBytes(t.decodedSize)} · 首屏加载阶段传输 ${fmtBytes(t.initialTransferSize)}`);
    lines.push(`JS ${t.js.count} 个 / ${fmtBytes(t.js.transferSize)}（首屏 ${t.js.initialCount} 个 / ${fmtBytes(t.js.initialTransferSize)}，原始 ${fmtBytes(t.js.initialDecodedSize)}）· CSS ${t.css.count} 个 / ${fmtBytes(t.css.transferSize)} · 图片 ${t.images.count} 个 / ${fmtBytes(t.images.transferSize)} · 字体 ${t.fonts.count} 个 / ${fmtBytes(t.fonts.transferSize)} · 第三方 ${t.thirdParty.count} 个 / ${fmtBytes(t.thirdParty.transferSize)}`);
    if (rep.breakdown.byType.length) {
      lines.push('');
      lines.push(table(['类型', '数量', '传输', '解压后'], rep.breakdown.byType.map((b) => [b.type, String(b.count), fmtBytes(b.transferSize), fmtBytes(b.decodedSize)])));
    }
    if (rep.breakdown.byDomain.length > 1) {
      lines.push('');
      lines.push('按域名（Top）:');
      lines.push(table(['域名', '数量', '传输', '第三方'], rep.breakdown.byDomain.slice(0, 6).map((b) => [b.domain, String(b.count), fmtBytes(b.transferSize), b.thirdParty ? '是' : '否'])));
    }
    if (rep.top.largest.length) {
      lines.push(`最大资源: ${rep.top.largest.slice(0, 3).map((r) => `${shortUrl(r.url, 45)}（${fmtBytes(r.transferSize)}）`).join('，')}`);
      lines.push(`最慢请求: ${rep.top.slowest.slice(0, 3).map((r) => `${shortUrl(r.url, 45)}（${fmtMs(r.duration)}）`).join('，')}`);
    }
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

function ratingBadge(r) {
  if (r === 'good') return '🟢';
  if (r === 'warning') return '🟠';
  if (r === 'critical') return '🔴';
  return '➖';
}

export function renderAnalysis(report, snapshot = null) {
  const v = report.vitals;
  const s = report.summary;
  const lines = [];
  lines.push('# 首屏性能诊断报告');
  lines.push(`页面: ${report.meta.title || '(无标题)'} — ${report.meta.url}`);
  lines.push(`采集: ${report.meta.capturedAt || '—'}${report.meta.ignoreCache ? ' · 冷启动（缓存已禁用）' : ''}${report.meta.timedOut ? ' · ⚠️ 等待超时，数据可能不完整' : ''}`);
  if (report.meta.emulation && Object.keys(report.meta.emulation).length) lines.push(`环境模拟: ${JSON.stringify(report.meta.emulation)}`);
  if (report.meta.navError) lines.push(`⚠️ 页面导航失败: ${report.meta.navError}`);
  lines.push('');
  const t = report.totals;
  lines.push(`## 评分: ${report.score}/100（${report.grade}）`);
  lines.push(`🔴 严重 ${s.critical} · 🟠 警告 ${s.warning} · 🔵 提示 ${s.info}`);
  lines.push(`核心指标: TTFB ${fmtMs(v.ttfb)}${ratingBadge(report.ratings.ttfb)} · FCP ${fmtMs(v.fcp)}${ratingBadge(report.ratings.fcp)} · LCP ${fmtMs(v.lcp)}${ratingBadge(report.ratings.lcp)} · CLS ${v.cls ?? '—'}${ratingBadge(report.ratings.cls)} · TBT ${fmtMs(v.tbt)}${ratingBadge(report.ratings.tbt)}`);
  lines.push(`加载概况: 请求 ${t.requests} 个（失败 ${t.failed}）· 总传输 ${fmtBytes(t.transferSize)} · 首屏 JS ${fmtBytes(t.js.initialTransferSize)} · 控制台错误 ${t.consoleErrors} 条 · 未捕获异常 ${t.exceptions} 个`);
  if (s.bottlenecks.length) {
    lines.push('');
    lines.push('**主要瓶颈**:');
    s.bottlenecks.forEach((b, i) => lines.push(`${i + 1}. ${b}`));
  }
  lines.push('');
  lines.push('## 问题清单（按严重程度排序）');
  if (report.findings.length === 0) lines.push('（无）');
  report.findings.forEach((f, i) => {
    lines.push(`### ${SEVERITY_ICON[f.severity]} ${i + 1}. ${f.title}  [${SEVERITY_LABEL[f.severity]}]`);
    if (f.detail) lines.push(f.detail);
    if (f.evidence?.length) {
      lines.push('证据:');
      for (const e of f.evidence) lines.push(`  - ${e}`);
    }
    if (f.suggestion) lines.push(`建议: ${f.suggestion}`);
    lines.push('');
  });

  lines.push('## 下一步可用的排查动作');
  lines.push('- `get_requests`：查看全部请求明细，可按 type（如 script/stylesheet/image/xhr/fetch）、sortBy=size/duration、failedOnly 过滤');
  lines.push('- `get_console`：查看完整控制台（level=error/warning/all）');
  lines.push('- `get_performance`：查看 Core Web Vitals、资源构成与长任务明细');
  lines.push('- `evaluate`：在页面里执行任意 JS 做进一步探测');
  return lines.join('\n');
}

export function renderSnapshotSummary(snapshot, report) {
  const brief = renderConsoleBrief(snapshot, 3);
  return `${renderAnalysis(report)}\n${brief ? brief + '\n' : ''}`;
}
