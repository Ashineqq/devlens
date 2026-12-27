/**
 * MCP integration test: spawns the real stdio server (src/mcp.js) and drives it with
 * newline-delimited JSON-RPC, exactly like an AI client would.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createDemoServer } from '../demo/server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devlens-mcp-'));
const server = createDemoServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const port = await freePort();

const child = spawn(process.execPath, [path.join(ROOT, 'src', 'mcp.js')], {
  env: { ...process.env, DEVLENS_HOME: tmpHome, DEVLENS_HEADLESS: '1', DEVLENS_PORT: String(port) },
  stdio: ['pipe', 'pipe', 'pipe'],
});
child.stdout.setEncoding('utf8');
child.stderr.setEncoding('utf8');

let buffer = '';
let stderr = '';
let nextId = 1;
const pending = new Map();
const notifications = [];
let exitInfo = null;
const exitPromise = new Promise((resolve) => {
  child.on('exit', (code, signal) => { exitInfo = { code, signal }; resolve(exitInfo); });
});

child.stderr.on('data', (d) => { stderr += d; });
child.stdout.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(Object.assign(new Error(`${msg.error.code}: ${msg.error.message}`), { code: msg.error.code }));
      else p.resolve(msg.result);
    } else {
      notifications.push(msg);
    }
  }
});

function request(method, params, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`MCP request timed out: ${method}\nstderr:\n${stderr}`));
    }, timeoutMs);
    pending.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

function notify(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
}

async function callTool(name, args = {}) {
  const res = await request('tools/call', { name, arguments: args });
  const text = (res.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  return { ...res, text };
}

let slowAnalyze = null;

after(async () => {
  try { if (!exitInfo) child.kill(); } catch { /* ignore */ }
  await new Promise((resolve) => server.close(resolve));
  try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('MCP handshake: initialize, ping, tools/list', async () => {
  const init = await request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'devlens-test', version: '1.0.0' },
  });
  assert.equal(init.protocolVersion, '2025-06-18');
  assert.equal(init.serverInfo.name, 'devlens');
  assert.equal(typeof init.serverInfo.version, 'string');
  assert.ok(init.capabilities.tools);
  assert.match(init.instructions, /open_page/);
  assert.match(init.instructions, /attach_page/);

  notify('notifications/initialized');

  const pong = await request('ping', {});
  assert.deepEqual(pong, {});

  const list = await request('tools/list', {});
  const names = list.tools.map((t) => t.name).sort();
  const expected = [
    'analyze_page', 'attach_page', 'close_browser', 'emulate', 'evaluate', 'generate_report',
    'get_console', 'get_performance', 'get_requests', 'list_pages', 'open_page', 'reload_page', 'screenshot',
  ];
  assert.deepEqual(names, expected);
  for (const tool of list.tools) {
    assert.ok(tool.description && tool.description.length > 30, `${tool.name} needs a useful description`);
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(typeof tool.inputSchema.properties, 'object');
  }
  const openTool = list.tools.find((t) => t.name === 'open_page');
  assert.deepEqual(openTool.inputSchema.required, ['url']);
  const reqTool = list.tools.find((t) => t.name === 'get_requests');
  assert.ok(reqTool.inputSchema.properties.sortBy);
  assert.deepEqual(reqTool.inputSchema.properties.sortBy.enum, ['time', 'size', 'duration', 'status']);
});

test('protocol errors: unknown method and unknown tool are rejected properly', async () => {
  await assert.rejects(() => request('foo/bar', {}), (err) => err.code === -32601);
  await assert.rejects(() => request('tools/call', { name: 'no_such_tool', arguments: {} }), (err) => err.code === -32602);
});

test('tool open_page loads the slow demo page and returns the diagnosis report', async () => {
  const res = await callTool('open_page', { url: `${base}/` });
  assert.ok(!res.isError, res.text);
  assert.match(res.text, /首屏性能诊断报告/);
  assert.match(res.text, /DevLens 演示商城 — 慢速首屏/);
  assert.match(res.text, /## 评分: \d+\/100（[A-F]）/);
  assert.match(res.text, /主要瓶颈/);
  assert.match(res.text, /最大内容绘制（LCP）偏慢/);
  assert.match(res.text, /首屏 JS 体积过大/);
  assert.match(res.text, /布局偏移（CLS）过大/);
  assert.match(res.text, /未捕获异常/);
  assert.match(res.text, /Recommendation widget failed to initialize/);
  assert.match(res.text, /vendor\.js/);
  assert.match(res.text, /get_requests/);
});

test('tool get_requests filters and sorts captured requests', async () => {
  const scripts = await callTool('get_requests', { type: 'script', sortBy: 'size', limit: 10 });
  assert.ok(!scripts.isError);
  assert.match(scripts.text, /筛选后 2 个/);
  assert.match(scripts.text, /vendor\.js/);
  assert.ok(scripts.text.indexOf('vendor.js') < scripts.text.indexOf('app.js'), 'largest script first');
  assert.match(scripts.text, /238\.7 KB/);

  const failed = await callTool('get_requests', { failedOnly: true });
  assert.match(failed.text, /筛选后 2 个/);
  assert.match(failed.text, /404/);
  assert.match(failed.text, /missing\.png/);
  assert.match(failed.text, /500/);
  assert.match(failed.text, /\/api\/ads/);

  const big = await callTool('get_requests', { minSizeBytes: 200 * 1024 });
  assert.match(big.text, /vendor\.js/);
  assert.match(big.text, /hero\.svg/);
  assert.doesNotMatch(big.text, /app\.js/);

  const paged = await callTool('get_requests', { limit: 3, offset: 3 });
  assert.match(paged.text, /显示 3 条/);
  assert.match(paged.text, /offset=6/);

  const slow = await callTool('get_requests', { sortBy: 'duration', limit: 3 });
  assert.ok(slow.text.indexOf('hero.svg') < slow.text.indexOf('/api/recommendations'));
});

test('tool get_console returns exceptions, console errors and browser logs', async () => {
  const errors = await callTool('get_console', { level: 'error' });
  assert.ok(!errors.isError);
  assert.match(errors.text, /未捕获异常 ❌（1）/);
  assert.match(errors.text, /TypeError: Cannot read properties of undefined \(reading 'track'\)/);
  assert.match(errors.text, /app\.js:55/);
  assert.match(errors.text, /console\.error ❌（1）/);
  assert.match(errors.text, /Recommendation widget failed to initialize: Error: HTTP 500/);
  assert.match(errors.text, /浏览器\/网络错误 🌐（2）/);
  assert.match(errors.text, /status of 404/);
  assert.match(errors.text, /status of 500/);
  assert.doesNotMatch(errors.text, /Deprecated API/);

  const all = await callTool('get_console', {});
  assert.match(all.text, /console\.warn ⚠️（1）/);
  assert.match(all.text, /Deprecated API: legacy\.banner\.mount\(\)/);
  assert.match(all.text, /控制台汇总：未捕获异常 1 个 · console\.error 1 条 · console\.warn 1 条/);

  const search = await callTool('get_console', { search: 'banner' });
  assert.match(search.text, /Deprecated API/);
  assert.doesNotMatch(search.text, /TypeError/);
});

test('tool get_performance shows vitals, resource breakdown and long tasks', async () => {
  const res = await callTool('get_performance', {});
  assert.ok(!res.isError);
  assert.match(res.text, /TTFB/);
  assert.match(res.text, /LCP \(最大内容绘制\)/);
  assert.match(res.text, /CLS \(布局偏移\)/);
  assert.match(res.text, /TBT \(总阻塞时间\)/);
  assert.match(res.text, /资源构成/);
  assert.match(res.text, /JS 2 个 \/ 295\.3 KB（首屏 2 个 \/ 295\.3 KB/);
  assert.match(res.text, /长任务: 共 2 个/);
  assert.match(res.text, /LCP 元素: img#hero-img/);
});

test('tool analyze_page returns structured JSON that matches the page problems', async () => {
  const res = await callTool('analyze_page', { format: 'json' });
  assert.ok(!res.isError);
  slowAnalyze = JSON.parse(res.text);
  assert.ok(slowAnalyze.score < 40 && slowAnalyze.score >= 0);
  assert.ok(['D', 'F'].includes(slowAnalyze.grade));
  const ids = slowAnalyze.findings.map((f) => f.id);
  for (const id of ['failed-requests', 'uncaught-exceptions', 'slow-lcp', 'high-cls', 'high-tbt', 'large-bundle', 'large-script']) {
    assert.ok(ids.includes(id), `missing finding ${id}`);
  }
  assert.ok(slowAnalyze.vitals.lcp > 2000);
  assert.ok(slowAnalyze.vitals.cls > 0.09);
  assert.ok(slowAnalyze.vitals.tbt > 250);
  assert.equal(slowAnalyze.totals.requests, 9);
  assert.equal(slowAnalyze.totals.failed, 2);
  assert.equal(slowAnalyze.totals.exceptions, 1);
  assert.equal(slowAnalyze.meta.url, `${base}/`);
  assert.ok(slowAnalyze.meta.targetId);

  const text = await callTool('analyze_page', {});
  assert.match(text.text, /首屏性能诊断报告/);
});

test('tool evaluate runs custom JS probes in the page', async () => {
  const title = await callTool('evaluate', { expression: 'document.title' });
  assert.ok(!title.isError);
  assert.match(title.text, /慢速首屏/);

  const count = await callTool('evaluate', { expression: 'Array.from(document.scripts).map(s => s.src).filter(Boolean).length' });
  assert.match(count.text, /2/);

  const asyncVal = await callTool('evaluate', { expression: 'new Promise(r => setTimeout(() => r({ ok: 42 }), 30))' });
  assert.match(asyncVal.text, /"ok": 42/);

  const obj = await callTool('evaluate', { expression: '({ nodes: document.querySelectorAll("*").length, h1: document.querySelector("h1").textContent })' });
  assert.match(obj.text, /"h1": "夏季新品上市"/);
  assert.match(obj.text, /"nodes": \d+/);

  const boom = await callTool('evaluate', { expression: 'throw new Error("boom-from-eval")' });
  assert.equal(boom.isError, true);
  assert.match(boom.text, /boom-from-eval/);

  const badTool = await callTool('evaluate', {});
  assert.equal(badTool.isError, true);
  assert.match(badTool.text, /expression/);
});

test('tool screenshot saves a PNG and returns it inline', async () => {
  const shotPath = path.join(tmpHome, 'shot.png');
  const res = await callTool('screenshot', { savePath: shotPath });
  assert.ok(!res.isError);
  assert.match(res.text, /截图已保存/);
  const image = (res.content || []).find((c) => c.type === 'image');
  assert.ok(image, 'screenshot result should contain inline image content');
  assert.equal(image.mimeType, 'image/png');
  assert.ok(image.data.length > 1000);
  assert.ok(fs.existsSync(shotPath));
  assert.deepEqual([...fs.readFileSync(shotPath).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});

test('tools emulate + reload_page change the environment and reset it', async () => {
  const emu = await callTool('emulate', { cpuRate: 2, network: '4g', viewport: { width: 390, height: 844, mobile: true, deviceScaleFactor: 2 } });
  assert.ok(!emu.isError);
  assert.match(emu.text, /"cpuRate":2/);
  assert.match(emu.text, /reload_page/);

  const reloaded = await callTool('reload_page', {});
  assert.ok(!reloaded.isError, reloaded.text);
  assert.match(reloaded.text, /首屏性能诊断报告/);
  assert.match(reloaded.text, /环境模拟/);

  const json = JSON.parse((await callTool('analyze_page', { format: 'json' })).text);
  assert.equal(json.meta.emulation.cpuRate, 2);
  assert.equal(json.meta.emulation.network, '4g');
  assert.equal(json.meta.emulation.viewport.width, 390);
  assert.ok(json.vitals.ttfb > 700, 'the 900ms server delay is still present under emulation');

  const reset = await callTool('emulate', { reset: true });
  assert.match(reset.text, /已清除/);
  const plain = await callTool('reload_page', {});
  assert.match(plain.text, /首屏性能诊断报告/);
  const plainJson = JSON.parse((await callTool('analyze_page', { format: 'json' })).text);
  assert.equal(plainJson.meta.emulation.cpuRate, undefined);
  assert.equal(plainJson.meta.emulation.viewport, undefined);
});

test('tool list_pages shows the controlled tab', async () => {
  const res = await callTool('list_pages', {});
  assert.ok(!res.isError);
  assert.match(res.text, /DevLens 演示商城 — 慢速首屏/);
  assert.ok(res.text.includes(slowAnalyze.meta.targetId));
  assert.match(res.text, /▶/);
});

test('tool generate_report writes a self-contained HTML report', async () => {
  const reportPath = path.join(tmpHome, 'report.html');
  const res = await callTool('generate_report', { path: reportPath });
  assert.ok(!res.isError);
  assert.ok(res.text.includes(reportPath));
  assert.match(res.text, /评分: \d+\/100/);
  assert.ok(fs.existsSync(reportPath));
  const html = fs.readFileSync(reportPath, 'utf8');
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /首屏瀑布图/);
  assert.match(html, /wf-marker/);
  assert.match(html, /问题清单/);
  assert.ok(fs.statSync(reportPath).size > 8000);
});

test('tool close_browser shuts the controlled browser down and the server exits cleanly', async () => {
  const res = await callTool('close_browser', { all: true });
  assert.ok(!res.isError);
  assert.match(res.text, /已关闭/);

  child.stdin.end();
  const info = await Promise.race([
    exitPromise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`server did not exit\nstderr:\n${stderr}`)), 8000)),
  ]);
  assert.equal(info.code, 0);
});
