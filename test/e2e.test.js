/**
 * End-to-end test: real headless Chrome + the DevLens demo site.
 * Verifies that network requests, console output, uncaught exceptions, Core Web Vitals
 * and the diagnosis findings are really captured from a live page load.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { createDemoServer } from '../demo/server.js';

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devlens-e2e-'));
process.env.DEVLENS_HOME = tmpHome;
process.env.DEVLENS_HEADLESS = '1';
process.env.DEVLENS_PORT = String(await freePort());

const { DevLens } = await import('../src/index.js');
const { analyze } = await import('../src/analyze.js');
const { renderRequests, renderConsole, renderPerformance, renderAnalysis } = await import('../src/format.js');

const server = createDemoServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const dl = new DevLens();
let slowSnap;
let slowReport;
let fastSnap;
let fastReport;

const byPath = (snap) => new Map(snap.requests.map((r) => [new URL(r.url).pathname, r]));

test('slow demo page: requests are captured with realistic sizes, timings and status codes', async () => {
  slowSnap = await dl.open(`${base}/`);
  assert.match(slowSnap.meta.title, /慢速首屏/);
  assert.equal(slowSnap.meta.url, `${base}/`);
  assert.equal(slowSnap.meta.navError, null);
  assert.equal(slowSnap.meta.timedOut, false);
  assert.equal(slowSnap.meta.observer, true);
  assert.ok(slowSnap.requests.length >= 9, `expected >= 9 requests, got ${slowSnap.requests.length}`);

  const routes = byPath(slowSnap);
  for (const p of ['/', '/static/main.css', '/static/vendor.js', '/static/app.js', '/img/hero.svg', '/img/missing.png', '/api/product', '/api/recommendations', '/api/ads']) {
    assert.ok(routes.has(p), `missing captured request for ${p}`);
  }

  const doc = routes.get('/');
  assert.equal(doc.type, 'document');
  assert.equal(doc.status, 200);
  assert.ok(doc.ttfb > 700, `document ttfb should reflect the 900ms server delay, got ${doc.ttfb}`);

  const vendor = routes.get('/static/vendor.js');
  assert.equal(vendor.type, 'script');
  assert.equal(vendor.status, 200);
  assert.ok(vendor.transferSize > 200 * 1024, `vendor.js transfer should be large, got ${vendor.transferSize}`);
  assert.ok(vendor.decodedSize > 300 * 1024, `vendor.js decoded size should come from Resource Timing, got ${vendor.decodedSize}`);
  assert.ok(vendor.decodedSize > vendor.transferSize, 'vendor.js is gzipped so decoded > transfer');
  assert.equal(vendor.renderBlocking, 'blocking');
  assert.equal(vendor.responseHeaders['content-encoding'], 'gzip');

  const app = routes.get('/static/app.js');
  assert.equal(app.type, 'script');
  assert.ok(app.transferSize > 40 * 1024);
  assert.equal(app.responseHeaders['content-encoding'], undefined, 'app.js is deliberately served uncompressed');
  assert.notEqual(app.renderBlocking, 'blocking');

  const css = routes.get('/static/main.css');
  assert.equal(css.type, 'stylesheet');
  assert.equal(css.renderBlocking, 'blocking');
  assert.ok(css.decodedSize > css.transferSize);

  const hero = routes.get('/img/hero.svg');
  assert.equal(hero.type, 'image');
  assert.equal(hero.status, 200);
  assert.ok(hero.transferSize > 200 * 1024);
  assert.ok(hero.duration > 1500, `hero image should reflect its 2s delay, got ${hero.duration}`);

  const missing = routes.get('/img/missing.png');
  assert.equal(missing.status, 404);
  assert.equal(missing.type, 'image');

  const ads = routes.get('/api/ads');
  assert.equal(ads.type, 'fetch');
  assert.equal(ads.status, 500);
  assert.ok(ads.duration != null && ads.duration < 1000, `unread response body must not produce a bogus duration, got ${ads.duration}`);

  const recs = routes.get('/api/recommendations');
  assert.equal(recs.type, 'fetch');
  assert.ok(recs.duration > 900, `recommendations should be slow, got ${recs.duration}`);

  // Timing sanity: relative to navigation start, monotonic, non-negative.
  for (const r of slowSnap.requests) {
    assert.ok(r.startTime >= -20 && r.startTime < 6000, `weird startTime ${r.startTime} for ${r.url}`);
    assert.ok(r.endTime >= r.startTime, `endTime before startTime for ${r.url}`);
    assert.ok(r.duration >= 0 && r.duration < 15000, `weird duration ${r.duration} for ${r.url}`);
  }
  assert.ok(ads.startTime > doc.startTime && ads.startTime > 1000, 'API calls should start after the document loaded');
});

test('slow demo page: Core Web Vitals and long tasks are measured', async () => {
  const v = slowSnap.vitals;
  assert.ok(v.ttfb > 700 && v.ttfb < 2500, `ttfb=${v.ttfb}`);
  assert.ok(v.fcp > 400 && v.fcp < 3000, `fcp=${v.fcp}`);
  assert.ok(v.lcp > 2200 && v.lcp < 6000, `lcp=${v.lcp}`);
  assert.ok(v.cls > 0.09, `cls=${v.cls} (late banner must cause layout shift)`);
  assert.ok(v.tbt > 250, `tbt=${v.tbt}`);
  assert.ok(v.longTaskCount >= 2, `longTaskCount=${v.longTaskCount}`);
  assert.ok(v.longestTask >= 300, `longestTask=${v.longestTask}`);
  assert.ok(v.dcl > 1000 && v.load > 2000, `dcl=${v.dcl} load=${v.load}`);
  assert.ok(v.lcpElement && /img/.test(v.lcpElement.tag || ''), `lcp element: ${JSON.stringify(v.lcpElement)}`);
  assert.match(v.lcpElement.url, /hero\.svg$/);
  assert.ok(slowSnap.page.shifts.length >= 1);
  assert.ok(slowSnap.metrics.scriptDurationMs >= 300, `script duration=${slowSnap.metrics.scriptDurationMs}`);
  assert.ok(slowSnap.metrics.taskDurationMs >= 400);
});

test('slow demo page: console errors, warnings, exceptions and browser logs are captured', async () => {
  const entries = slowSnap.console;
  const exceptions = entries.filter((e) => e.kind === 'exception');
  assert.equal(exceptions.length, 1);
  assert.match(exceptions[0].message, /Cannot read properties of undefined \(reading 'track'\)/);
  assert.match(exceptions[0].url, /\/static\/app\.js$/);
  assert.ok(exceptions[0].line >= 50);
  assert.ok(exceptions[0].time > 1500 && exceptions[0].time < 5000, `exception time=${exceptions[0].time}`);

  const consoleErrors = entries.filter((e) => e.kind === 'console' && e.level === 'error');
  assert.equal(consoleErrors.length, 1);
  assert.match(consoleErrors[0].text, /Recommendation widget failed to initialize: Error: HTTP 500/);
  assert.match(consoleErrors[0].url, /\/static\/app\.js$/);

  const warnings = entries.filter((e) => e.kind === 'console' && e.level === 'warning');
  assert.ok(warnings.some((w) => w.text.includes('Deprecated API: legacy.banner.mount()')));

  const networkLogs = entries.filter((e) => e.kind === 'log' && e.source === 'network' && e.level === 'error');
  assert.ok(networkLogs.some((l) => l.url.endsWith('/img/missing.png') && /404/.test(l.text)), '404 resource error should appear in browser logs');
  assert.ok(networkLogs.some((l) => l.url.endsWith('/api/ads') && /500/.test(l.text)), '500 resource error should appear in browser logs');

  const consoleText = renderConsole(slowSnap, {});
  assert.match(consoleText, /未捕获异常 ❌/);
  assert.match(consoleText, /Deprecated API/);
});

test('slow demo page: diagnosis names the real bottlenecks', async () => {
  slowReport = analyze(slowSnap);
  const ids = slowReport.findings.map((f) => f.id);
  for (const id of ['failed-requests', 'uncaught-exceptions', 'slow-ttfb', 'slow-lcp', 'high-cls', 'high-tbt', 'large-script', 'large-bundle', 'large-lcp-image', 'render-blocking', 'uncompressed', 'slow-requests', 'console-errors']) {
    assert.ok(ids.includes(id), `expected finding ${id}, got: ${ids.join(', ')}`);
  }
  assert.ok(slowReport.score < 40, `score should be low, got ${slowReport.score}`);
  assert.ok(['D', 'F'].includes(slowReport.grade));
  assert.ok(slowReport.summary.critical >= 2);
  assert.ok(slowReport.summary.warning >= 8);
  const large = slowReport.findings.find((f) => f.id === 'large-bundle');
  assert.ok(large.evidence.some((e) => e.includes('vendor.js')));
  const failed = slowReport.findings.find((f) => f.id === 'failed-requests');
  assert.ok(failed.evidence.some((e) => e.includes('missing.png')));
  assert.ok(failed.evidence.some((e) => e.includes('/api/ads')));

  // AI-readable renderings work on real data.
  const reqText = renderRequests(slowSnap, { type: 'script', sortBy: 'size' });
  assert.match(reqText, /vendor\.js/);
  assert.ok(reqText.indexOf('vendor.js') < reqText.indexOf('app.js'), 'sorted by size: vendor.js first');
  const perfText = renderPerformance(slowSnap, slowReport);
  assert.match(perfText, /LCP \(最大内容绘制\)/);
  assert.match(perfText, /资源构成/);
  const analysisText = renderAnalysis(slowReport);
  assert.match(analysisText, /评分: \d+\/100（[A-F]）/);
  assert.match(analysisText, /主要瓶颈/);
});

test('fast demo page: scores A with no performance problems', async () => {
  fastSnap = await dl.open(`${base}/fast`);
  assert.match(fastSnap.meta.title, /优化后首屏/);
  assert.equal(fastSnap.meta.targetId, slowSnap.meta.targetId, 'the controlled tab is reused by default');
  assert.ok(fastSnap.requests.length >= 2 && fastSnap.requests.length <= 5, `requests=${fastSnap.requests.length}`);
  assert.ok(fastSnap.vitals.lcp != null && fastSnap.vitals.lcp < 1500, `lcp=${fastSnap.vitals.lcp}`);
  assert.ok(fastSnap.vitals.ttfb != null && fastSnap.vitals.ttfb < 500, `ttfb=${fastSnap.vitals.ttfb}`);
  assert.ok(fastSnap.vitals.cls != null && fastSnap.vitals.cls <= 0.02, `cls=${fastSnap.vitals.cls}`);
  assert.ok(fastSnap.vitals.tbt != null && fastSnap.vitals.tbt < 100, `tbt=${fastSnap.vitals.tbt}`);
  assert.equal(fastSnap.console.filter((e) => e.level === 'error').length, 0);
  assert.equal(fastSnap.console.filter((e) => e.kind === 'exception').length, 0);

  fastReport = analyze(fastSnap);
  assert.ok(fastReport.score >= 90, `score=${fastReport.score}`);
  assert.equal(fastReport.grade, 'A');
  assert.equal(fastReport.summary.critical, 0);
  assert.equal(fastReport.summary.warning, 0);
  assert.equal(fastReport.findings[0].id, 'all-good');
  assert.equal(fastReport.totals.failed, 0);
});

test('evaluate, screenshot, live re-collect and HTML report work on the current page', async () => {
  const title = await dl.evaluate('document.title');
  assert.match(title, /优化后首屏/);
  const cards = await dl.evaluate('document.querySelectorAll(".p-card").length');
  assert.ok(cards >= 4, `cards=${cards}`);

  const shot = await dl.screenshot({ fullPage: true });
  assert.ok(shot.bytes > 2000, `screenshot bytes=${shot.bytes}`);
  assert.deepEqual([...shot.buffer.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'screenshot must be a PNG');

  const live = await dl.collect();
  assert.equal(live.meta.url, `${base}/fast`);
  assert.ok(live.requests.length >= 2, 'live re-collect keeps the recorded requests');

  const out = path.join(tmpHome, 'report.html');
  const { path: reportPath, bytes } = await dl.report({ path: out });
  assert.equal(reportPath, out);
  assert.ok(bytes > 5000);
  const html = fs.readFileSync(out, 'utf8');
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /首屏瀑布图/);
  assert.match(html, /问题清单/);
  assert.match(html, /class="score A"/);
});

test('emulate applies CPU/network/viewport settings and can be reset', async () => {
  const emuSnap = await dl.open(`${base}/fast`, { emulate: { cpuRate: 4, viewport: { width: 390, height: 844, mobile: true, deviceScaleFactor: 2 } } });
  assert.equal(emuSnap.meta.emulation.cpuRate, 4);
  assert.equal(emuSnap.meta.emulation.viewport.mobile, true);
  assert.equal(emuSnap.page.viewport.width, 390);
  assert.equal(emuSnap.page.viewport.height, 844);

  await dl.emulate({ reset: true });
  const plain = await dl.open(`${base}/fast`);
  assert.equal(plain.meta.emulation.cpuRate, undefined);
  assert.equal(plain.meta.emulation.viewport, undefined);
  assert.ok(plain.page.viewport.width > 500, `viewport should be restored, got ${plain.page.viewport.width}`);
});

test('attach records an existing tab via targetId and reports ambiguous matches', async () => {
  const tabA = await dl.open(`${base}/`, { newTab: true });
  assert.notEqual(tabA.meta.targetId, fastSnap.meta.targetId);
  const attached = await dl.attach({ targetId: tabA.meta.targetId });
  assert.equal(attached.meta.attached, true);
  assert.equal(attached.meta.targetId, tabA.meta.targetId);
  assert.ok(attached.requests.length >= 9, `attach+reload should record the full load, got ${attached.requests.length}`);
  assert.ok(byPath(attached).has('/static/vendor.js'));
  assert.ok(attached.vitals.lcp > 2000);

  // A second tab on the same site makes a substring match ambiguous.
  await dl.open(`${base}/`, { newTab: true });
  await assert.rejects(() => dl.attach({ urlContains: '127.0.0.1' }), /匹配到 \d+ 个页面/);

  // Attaching without reload still yields Resource Timing based requests + live console.
  const pages = await dl.pages();
  const tab = pages.find((p) => p.url === `${base}/` || p.url === `${base}`);
  assert.ok(tab, 'demo tab should be listed');
  const noReload = await dl.attach({ targetId: tab.targetId, reload: false });
  assert.ok(noReload.requests.length >= 5, `resource-timing fallback should list assets, got ${noReload.requests.length}`);
  assert.ok(noReload.requests.some((r) => r.source === 'resource-timing' && r.url.endsWith('vendor.js')));
  assert.ok(noReload.requests.some((r) => r.url.endsWith('vendor.js') && r.transferSize > 200 * 1024));
});

test('a navigation error is reported clearly with score 0 instead of a fake healthy page', async () => {
  const snap = await dl.open('http://127.0.0.1:1/');
  assert.ok(snap.meta.navError, 'navigation error should be recorded');
  const report = analyze(snap);
  assert.equal(report.score, 0);
  assert.equal(report.grade, 'F');
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].id, 'navigation-failed');
});

after(async () => {
  try { await dl.close({ all: true }); } catch { /* ignore */ }
  try { await dl.dispose(); } catch { /* ignore */ }
  await new Promise((resolve) => server.close(resolve));
  await new Promise((resolve) => setTimeout(resolve, 300));
  try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch { /* Chrome may still hold profile files on Windows */ }
});
