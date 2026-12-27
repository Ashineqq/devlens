import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, computeVitals } from '../src/analyze.js';
import { renderRequests, renderConsole, renderPerformance, renderAnalysis, renderSnapshotSummary, filterRequests, filterConsole } from '../src/format.js';
import { buildHtmlReport } from '../src/report.js';
import { fmtBytes, fmtMs, shortUrl, esc, originOf, hostOf } from '../src/util.js';

const BASE = 'https://shop.example.com/';

function healthySnapshot() {
  return {
    version: 1,
    meta: {
      url: BASE, requestedUrl: BASE, title: 'Fast Shop', capturedAt: '2026-01-01T00:00:00.000Z',
      browser: { name: 'Chrome', version: '130' }, ignoreCache: true, emulation: {}, navError: null, timedOut: false,
    },
    page: {
      nav: { responseStart: 120, domInteractive: 300, domContentLoadedEventEnd: 320, loadEventEnd: 700 },
      paints: { 'first-paint': 200, 'first-contentful-paint': 250 },
      lcp: { startTime: 600, size: 50000, url: null, element: 'h1', loadTime: 0, renderTime: 600 },
      cls: 0.02, shifts: [], longtasks: [{ start: 100, duration: 60 }], observer: true,
      dom: { nodes: 50, scripts: 1, stylesheets: 1 }, viewport: { width: 390, height: 844, dpr: 3 }, memory: null,
    },
    metrics: { scriptDurationMs: 90, layoutDurationMs: 10, recalcStyleDurationMs: 2, taskDurationMs: 150, jsHeapUsedBytes: 1048576 },
    requests: [
      { id: '1', url: BASE, method: 'GET', type: 'document', status: 200, startTime: 0, endTime: 130, duration: 130, ttfb: 120, transferSize: 1000, decodedSize: 3000, fromCache: false, failed: false, source: 'cdp', responseHeaders: {} },
      { id: '2', url: `${BASE}assets/app.js`, method: 'GET', type: 'script', status: 200, startTime: 140, endTime: 260, duration: 120, transferSize: 60 * 1024, decodedSize: 180 * 1024, fromCache: false, failed: false, source: 'cdp', renderBlocking: null, responseHeaders: { 'content-encoding': 'gzip', 'cache-control': 'public, max-age=31536000', 'content-type': 'application/javascript' } },
      { id: '3', url: `${BASE}assets/app.css`, method: 'GET', type: 'stylesheet', status: 200, startTime: 140, endTime: 230, duration: 90, transferSize: 12 * 1024, decodedSize: 30 * 1024, fromCache: false, failed: false, source: 'cdp', renderBlocking: 'blocking', responseHeaders: { 'content-encoding': 'gzip', 'cache-control': 'public, max-age=31536000' } },
      { id: '4', url: `${BASE}api/feed`, method: 'GET', type: 'fetch', status: 200, startTime: 400, endTime: 520, duration: 120, transferSize: 800, decodedSize: 2400, fromCache: false, failed: false, source: 'cdp', responseHeaders: { 'cache-control': 'no-store' } },
    ],
    console: [],
  };
}

function badRequest(over = {}) {
  return {
    id: Math.random().toString(36).slice(2), url: `${BASE}assets/x.js`, method: 'GET', type: 'script', status: 200,
    startTime: 100, endTime: 600, duration: 500, ttfb: 50, transferSize: 20 * 1024, decodedSize: 60 * 1024,
    fromCache: false, failed: false, canceled: false, pending: false, errorText: null, blockedReason: null,
    initiator: { type: 'parser' }, redirects: [], renderBlocking: null,
    responseHeaders: { 'content-encoding': 'gzip', 'cache-control': 'public, max-age=31536000' }, source: 'cdp', ...over,
  };
}

function badSnapshot() {
  const requests = [
    { id: 'doc', url: BASE, method: 'GET', type: 'document', status: 200, startTime: 0, endTime: 1500, duration: 1500, ttfb: 1500, transferSize: 2000, decodedSize: 6000, fromCache: false, failed: false, source: 'cdp', responseHeaders: { 'content-encoding': 'gzip' } },
    // 900 KB blocking, uncompressed script without cache headers
    badRequest({ id: 'vendor', url: `${BASE}assets/vendor.js`, startTime: 100, endTime: 2100, duration: 2000, transferSize: 900 * 1024, decodedSize: 2400 * 1024, renderBlocking: 'blocking', responseHeaders: {} }),
    // gzip + cache, non-blocking
    badRequest({ id: 'app', url: `${BASE}assets/app.js`, startTime: 110, endTime: 900, duration: 790, transferSize: 80 * 1024, decodedSize: 250 * 1024 }),
    // 120 KB blocking stylesheet without cache headers
    badRequest({ id: 'style', url: `${BASE}assets/main.css`, type: 'stylesheet', startTime: 120, endTime: 700, duration: 580, transferSize: 120 * 1024, decodedSize: 300 * 1024, renderBlocking: 'blocking', responseHeaders: { 'content-encoding': 'gzip' } }),
    // LCP hero image (400 KB) finished late
    badRequest({ id: 'hero', url: 'https://cdn.example.com/img/hero.png', type: 'image', startTime: 2500, endTime: 4000, duration: 1500, ttfb: 40, transferSize: 400 * 1024, decodedSize: 400 * 1024, responseHeaders: {} }),
    badRequest({ id: 'img2', url: `${BASE}img/card.jpg`, type: 'image', startTime: 300, endTime: 800, duration: 500, transferSize: 300 * 1024, decodedSize: 300 * 1024, responseHeaders: { 'cache-control': 'public, max-age=86400' } }),
    // 3rd-party analytics: 3 MB, discovered late
    badRequest({ id: 'analytics', url: 'https://cdn.thirdparty.com/analytics.js', startTime: 4000, endTime: 5200, duration: 1200, transferSize: 3 * 1024 * 1024, decodedSize: 3 * 1024 * 1024 }),
    // slow API (3.5s)
    badRequest({ id: 'slow', url: `${BASE}api/slow`, type: 'fetch', status: 200, startTime: 700, endTime: 4200, duration: 3500, ttfb: 3400, transferSize: 1200, decodedSize: 4000, responseHeaders: { 'cache-control': 'no-store' } }),
    // failed requests
    badRequest({ id: 'fail500', url: `${BASE}api/ads`, type: 'fetch', status: 500, startTime: 800, endTime: 900, duration: 100, transferSize: 300, decodedSize: 100, responseHeaders: { 'cache-control': 'no-store' } }),
    badRequest({ id: 'missing', url: `${BASE}img/missing.png`, type: 'image', status: 404, startTime: 300, endTime: 400, duration: 100, transferSize: 200, decodedSize: 50 }),
    // late resources after DCL (3000ms)
    badRequest({ id: 'late1', url: `${BASE}api/late-1`, type: 'fetch', startTime: 3300, endTime: 3500, duration: 200, transferSize: 500, decodedSize: 1000, responseHeaders: { 'cache-control': 'no-store' } }),
    badRequest({ id: 'late2', url: `${BASE}api/late-2`, type: 'fetch', startTime: 3400, endTime: 3600, duration: 200, transferSize: 500, decodedSize: 1000, responseHeaders: { 'cache-control': 'no-store' } }),
  ];
  // push the request count over the "many requests" threshold (80)
  for (let i = 0; i < 70; i++) {
    requests.push(badRequest({ id: `tiny-${i}`, url: `${BASE}beacon/${i}.gif`, type: 'other', startTime: 500 + i, endTime: 520 + i, duration: 20, transferSize: 400, decodedSize: 400, responseHeaders: { 'cache-control': 'public, max-age=60' } }));
  }
  return {
    version: 1,
    meta: { url: BASE, requestedUrl: BASE, title: 'Slow Shop', capturedAt: '2026-01-01T00:00:00.000Z', browser: { name: 'Chrome', version: '130' }, ignoreCache: true, emulation: {}, navError: null, timedOut: false },
    page: {
      nav: { responseStart: 1500, domInteractive: 2900, domContentLoadedEventEnd: 3000, loadEventEnd: 7000 },
      paints: { 'first-paint': 3100, 'first-contentful-paint': 3200 },
      lcp: { startTime: 5200, size: 520000, url: 'https://cdn.example.com/img/hero.png', element: 'img#hero', loadTime: 4000, renderTime: 5200 },
      cls: 0.3, shifts: [{ value: 0.3, startTime: 4600, nodes: ['div#main', 'section.hero'] }],
      longtasks: [{ start: 1200, duration: 400 }, { start: 2200, duration: 250 }, { start: 4400, duration: 80 }],
      observer: true, dom: { nodes: 400, scripts: 3, stylesheets: 2 }, viewport: { width: 1440, height: 900, dpr: 1 }, memory: null,
    },
    metrics: { scriptDurationMs: 800, layoutDurationMs: 40, recalcStyleDurationMs: 5, taskDurationMs: 900, jsHeapUsedBytes: 20 * 1024 * 1024 },
    requests,
    console: [
      { kind: 'exception', level: 'error', text: "Uncaught TypeError: Cannot read properties of undefined (reading 'track')\n    at app.js:55:24", message: "Uncaught TypeError: Cannot read properties of undefined (reading 'track')", url: `${BASE}assets/app.js`, line: 55, column: 24, time: 2500, stack: [] },
      { kind: 'console', level: 'error', type: 'error', text: 'Recommendation widget failed to initialize: Error: HTTP 500', url: `${BASE}assets/app.js`, line: 38, column: 39, time: 1900, stack: [] },
      { kind: 'console', level: 'warning', type: 'warning', text: 'Deprecated API: legacy.banner.mount()', url: `${BASE}assets/app.js`, line: 50, column: 1, time: 4600, stack: [] },
      { kind: 'console', level: 'log', type: 'log', text: 'app booted', url: `${BASE}assets/app.js`, line: 1, column: 1, time: 900, stack: [] },
      { kind: 'log', level: 'error', source: 'network', text: 'Failed to load resource: the server responded with a status of 500 (Internal Server Error)', url: `${BASE}api/ads`, line: null, time: 1900 },
    ],
  };
}

test('fmt helpers', () => {
  assert.equal(fmtBytes(0), '0 B');
  assert.equal(fmtBytes(1024), '1.0 KB');
  assert.equal(fmtBytes(1536), '1.5 KB');
  assert.equal(fmtBytes(3 * 1024 * 1024), '3.00 MB');
  assert.equal(fmtMs(950), '950ms');
  assert.equal(fmtMs(2500), '2.50s');
  assert.equal(fmtMs(null), '—');
  assert.equal(shortUrl('https://a.com/x/y?q=1', 50), '/x/y?q=1');
  assert.equal(originOf('https://a.com:8443/x'), 'https://a.com:8443');
  assert.equal(hostOf('https://a.com/x'), 'a.com');
  assert.equal(originOf('not a url'), null);
  assert.equal(esc('<a href="x">&'), '&lt;a href=&quot;x&quot;&gt;&amp;');
});

test('computeVitals derives Core Web Vitals from page data', () => {
  const v = computeVitals(healthySnapshot());
  assert.equal(v.ttfb, 120);
  assert.equal(v.fcp, 250);
  assert.equal(v.lcp, 600);
  assert.equal(v.cls, 0.02);
  assert.equal(v.tbt, 10); // 60ms task blocks for 10ms
  assert.equal(v.dcl, 320);
  assert.equal(v.load, 700);
  assert.equal(v.longTaskCount, 1);
  assert.equal(v.lcpElement.tag, 'h1');

  const bad = computeVitals(badSnapshot());
  assert.equal(bad.ttfb, 1500);
  assert.equal(bad.tbt, 350 + 200 + 30);
  assert.equal(bad.longestTask, 400);
  assert.equal(bad.cls, 0.3);
});

test('computeVitals falls back to document ttfb and handles missing page data', () => {
  const snap = healthySnapshot();
  snap.page = null;
  snap.requests = [{ ...snap.requests[0], startTime: 2, ttfb: 98 }];
  const v = computeVitals(snap);
  assert.equal(v.ttfb, 100);
  assert.equal(v.fcp, null);
  assert.equal(v.cls, null);
  assert.equal(v.tbt, null);
});

test('healthy page scores A with only a positive finding', () => {
  const snap = healthySnapshot();
  const report = analyze(snap);
  assert.equal(report.score, 100);
  assert.equal(report.grade, 'A');
  assert.equal(report.summary.critical, 0);
  assert.equal(report.summary.warning, 0);
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].id, 'all-good');
  assert.equal(report.findings[0].severity, 'good');
  assert.equal(report.totals.requests, 4);
  assert.equal(report.totals.js.initialCount, 1);
  assert.equal(report.totals.thirdParty.count, 0);
});

test('slow page triggers the expected ranked findings with evidence and suggestions', () => {
  const report = analyze(badSnapshot());
  const ids = report.findings.map((f) => f.id);
  const expected = [
    'slow-ttfb', 'slow-fcp', 'slow-lcp', 'high-cls', 'high-tbt',
    'large-script', 'large-bundle', 'heavy-css', 'large-lcp-image', 'large-images',
    'render-blocking', 'uncompressed', 'third-party-heavy', 'many-requests',
    'slow-requests', 'failed-requests', 'console-errors', 'uncaught-exceptions',
    'late-resources', 'cache-headers',
  ];
  for (const id of expected) assert.ok(ids.includes(id), `missing finding: ${id} (got: ${ids.join(', ')})`);

  const byId = Object.fromEntries(report.findings.map((f) => [f.id, f]));
  assert.equal(byId['slow-ttfb'].severity, 'warning');
  assert.equal(byId['slow-fcp'].severity, 'critical');
  assert.equal(byId['slow-lcp'].severity, 'critical');
  assert.equal(byId['high-cls'].severity, 'critical');
  assert.equal(byId['high-tbt'].severity, 'warning');
  assert.equal(byId['large-script'].severity, 'critical');
  assert.equal(byId['large-bundle'].severity, 'critical');
  assert.equal(byId['large-lcp-image'].severity, 'critical');
  assert.equal(byId['failed-requests'].severity, 'critical');
  assert.equal(byId['uncaught-exceptions'].severity, 'critical');
  assert.equal(byId['late-resources'].severity, 'info');
  assert.equal(byId['cache-headers'].severity, 'info');

  // Every finding carries actionable content.
  for (const f of report.findings) {
    assert.ok(f.title && f.detail, `finding ${f.id} lacks title/detail`);
    assert.ok(Array.isArray(f.evidence) && f.evidence.length > 0, `finding ${f.id} lacks evidence`);
    assert.ok(f.suggestion, `finding ${f.id} lacks suggestion`);
  }

  // LCP evidence names the element and the resource.
  assert.ok(byId['slow-lcp'].evidence.some((e) => e.includes('img#hero')));
  // Failed requests list both the 404 and the 500.
  assert.ok(byId['failed-requests'].evidence.some((e) => e.includes('404')));
  assert.ok(byId['failed-requests'].evidence.some((e) => e.includes('500')));
  // Uncompressed lists the vendor bundle.
  assert.ok(byId['uncompressed'].evidence.some((e) => e.includes('vendor.js')));

  // Sorted by severity: critical before warning before info.
  const weight = { critical: 4, warning: 3, info: 2, good: 1 };
  for (let i = 1; i < report.findings.length; i++) {
    assert.ok(weight[report.findings[i - 1].severity] >= weight[report.findings[i].severity], 'findings must be sorted by severity');
  }
  assert.ok(report.score < 20, `expected a very low score, got ${report.score}`);
  assert.ok(['D', 'F'].includes(report.grade));
  assert.ok(report.summary.bottlenecks.length >= 1 && report.summary.bottlenecks.length <= 3);
  assert.equal(report.totals.failed, 2);
  assert.equal(report.totals.consoleErrors, 1);
  assert.equal(report.totals.exceptions, 1);
  assert.equal(report.breakdown.byType[0].type, 'script');
  assert.ok(report.top.largest[0].transferSize >= report.top.largest[1].transferSize);
  assert.ok(report.top.slowest[0].duration >= report.top.slowest[1].duration);
});

test('failed navigation produces a single critical finding and a zero score', () => {
  const snap = healthySnapshot();
  snap.meta.navError = 'net::ERR_CONNECTION_REFUSED';
  snap.requests = [];
  const report = analyze(snap);
  assert.equal(report.score, 0);
  assert.equal(report.grade, 'F');
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].id, 'navigation-failed');
  assert.equal(report.findings[0].severity, 'critical');
  assert.match(report.findings[0].title, /ERR_CONNECTION_REFUSED/);
});

test('filterRequests supports type, failed, domain, size and sorting', () => {
  const reqs = badSnapshot().requests;
  const scripts = filterRequests(reqs, { type: 'script' });
  assert.ok(scripts.length >= 3 && scripts.every((r) => r.type === 'script'));
  const failed = filterRequests(reqs, { failedOnly: true });
  assert.deepEqual(failed.map((r) => r.status).sort(), [404, 500]);
  const big = filterRequests(reqs, { minSizeBytes: 500 * 1024 });
  assert.ok(big.every((r) => r.transferSize >= 500 * 1024));
  const bySize = filterRequests(reqs, { sortBy: 'size' });
  assert.ok(bySize[0].transferSize >= bySize[1].transferSize);
  const byDuration = filterRequests(reqs, { sortBy: 'duration', type: 'fetch' });
  assert.equal(byDuration[0].url, `${BASE}api/slow`);
  const cdn = filterRequests(reqs, { domain: 'thirdparty' });
  assert.equal(cdn.length, 1);
  const combo = filterRequests(reqs, { type: 'fetch,script', failedOnly: true });
  assert.equal(combo.length, 1);
  assert.equal(combo[0].status, 500);
});

test('renderRequests prints a readable table with filtering and pagination', () => {
  const snap = badSnapshot();
  const all = renderRequests(snap, { limit: 5 });
  assert.match(all, /共 82 个请求/);
  assert.match(all, /还有 77 条/);
  const scripts = renderRequests(snap, { type: 'script', sortBy: 'size' });
  assert.match(scripts, /vendor\.js/);
  assert.match(scripts, /筛选后 3 个/);
  const failed = renderRequests(snap, { failedOnly: true });
  assert.match(failed, /404/);
  assert.match(failed, /500/);
  assert.match(renderRequests({ requests: [] }), /没有网络请求记录/);
});

test('renderConsole groups by severity and honours level filters', () => {
  const snap = badSnapshot();
  const all = renderConsole(snap, {});
  assert.match(all, /未捕获异常 ❌（1）/);
  assert.match(all, /console\.error ❌（1）/);
  assert.match(all, /console\.warn ⚠️（1）/);
  assert.match(all, /浏览器\/网络错误 🌐（1）/);
  assert.match(all, /Recommendation widget/);
  assert.match(all, /Deprecated API/);
  const errors = renderConsole(snap, { level: 'error' });
  assert.match(errors, /TypeError/);
  assert.match(errors, /Failed to load resource/);
  assert.doesNotMatch(errors, /Deprecated API/);
  assert.equal(filterConsole(snap.console, { level: 'warning' }).length, 1);
  assert.equal(filterConsole(snap.console, { search: 'widget' }).length, 1);
  const empty = renderConsole({ console: [] }, {});
  assert.match(empty, /没有产生任何控制台输出/);
});

test('renderPerformance and renderAnalysis expose vitals, breakdown and findings', () => {
  const snap = badSnapshot();
  const report = analyze(snap);
  const perf = renderPerformance(snap, report);
  assert.match(perf, /TTFB/);
  assert.match(perf, /LCP \(最大内容绘制\)/);
  assert.match(perf, /资源构成/);
  assert.match(perf, /script/);
  assert.match(perf, /长任务/);
  const analysis = renderAnalysis(report);
  assert.match(analysis, /首屏性能诊断报告/);
  assert.match(analysis, /评分: \d+\/100/);
  assert.match(analysis, /主要瓶颈/);
  assert.match(analysis, /最大内容绘制（LCP）偏慢/);
  assert.match(analysis, /下一步可用的排查动作/);
  const summary = renderSnapshotSummary(snap, report);
  assert.match(summary, /控制台错误/);
});

test('buildHtmlReport is self-contained and escapes untrusted content', () => {
  const snap = badSnapshot();
  snap.meta.title = '<script>alert("xss")</script> & "quoted"';
  const report = analyze(snap);
  const html = buildHtmlReport(snap, report);
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /<style>/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.ok(html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));
  assert.match(html, /首屏瀑布图/);
  assert.match(html, /wf-marker/);
  assert.match(html, /wf-row/);
  assert.match(html, /问题清单/);
  assert.match(html, /全部请求（82）/);
  assert.match(html, /控制台输出/);
  assert.ok(!/<link[^>]+href=["']https?:/.test(html), 'report must not load external resources');
  assert.ok(!/<script\s+src=/.test(html), 'report must not load external scripts');
});
