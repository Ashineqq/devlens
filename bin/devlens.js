#!/usr/bin/env node
/**
 * DevLens CLI — inspect a page's requests, console output and first-screen performance.
 * For AI agents use the MCP server instead (src/mcp.js / `devlens mcp`).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DevLens, analyze } from '../src/index.js';
import { renderRequests, renderConsole, renderPerformance, renderAnalysis, renderSnapshotSummary, filterRequests } from '../src/format.js';
import { findChrome, probeCdp } from '../src/browser.js';
import { homeDir, readState, readLastSnapshot, readJson } from '../src/paths.js';
import { fmtBytes } from '../src/util.js';

const PKG = readJson(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), { version: '0.0.0' });

const HELP = `DevLens ${PKG.version} — AI 时代的浏览器控制台 / 首屏性能诊断工具

用法:
  devlens open <url> [选项]        打开页面并录制，输出首屏诊断报告（最常用）
  devlens attach [选项]            附加到已打开的标签页并录制
  devlens reload [选项]            重新加载当前受控页面并重新采集
  devlens requests [选项]          查看网络请求明细
  devlens console [选项]           查看控制台输出与报错
  devlens perf [--json]            查看 Core Web Vitals 与资源构成
  devlens analyze [--json]         重新生成诊断报告（基于上次采集）
  devlens report [file]            生成自包含 HTML 报告（瀑布图 + 明细）
  devlens pages                    列出受控浏览器中的标签页
  devlens eval "<表达式>"          在当前页面执行 JS
  devlens screenshot [file] [--full]  截取当前页面截图
  devlens emulate [选项]           在模拟环境中重新采集（CPU 降速 / 慢网络 / 移动端视口）
  devlens close [--all]            关闭受控标签页 / 整个受控浏览器实例
  devlens doctor                   检查环境（Node、浏览器、数据目录、CDP 状态）
  devlens mcp                      以 MCP stdio 服务器模式运行（给 AI 客户端用）

open / attach / reload / emulate 选项:
  --warm               使用缓存（默认禁用缓存，模拟冷启动）
  --mobile             使用移动端视口 390x844 @3x
  --cpu <n>            CPU 降速倍数（如 4）
  --network <preset>   网络限速: slow3g | fast3g | 4g | none
  --viewport <WxH>     自定义视口，例如 1280x800
  --timeout <ms>       等待加载稳定的超时（默认 20000）
  --settle <ms>        load 之后至少再观察的时长（默认 800）
  --new-tab            在新标签页打开
  --report [file]      同时生成 HTML 报告
  --json               输出 JSON

requests 选项:
  --type <t>           类型过滤，逗号分隔: document,script,stylesheet,image,font,xhr,fetch
  --domain <s>         URL 子串过滤
  --failed             只看失败请求（网络错误或 HTTP >= 400）
  --min-size <KB>      只看传输体积 >= 该值的请求
  --search <s>         URL 关键字
  --sort <k>           time | size | duration | status
  --limit <n>          最多显示条数（默认 60）
  --offset <n>         分页偏移

console 选项:
  --level <l>          all | error | warning | log | info | debug
  --search <s>         关键字
  --limit <n>          每类最多显示条数（默认 100）

环境变量:
  DEVLENS_CHROME       指定浏览器可执行文件路径
  DEVLENS_HEADLESS=1   无头模式启动浏览器
  DEVLENS_HOME         数据目录（默认 ~/.devlens）
  DEVLENS_PORT         指定 CDP 端口
  DEVLENS_CDP_URL      连接已有的 CDP 端点（如 http://127.0.0.1:9222）

示例:
  devlens open http://localhost:5173/
  devlens open http://localhost:5173/ --mobile --cpu 4 --network slow3g --report
  devlens requests --type script --sort size --limit 10
  devlens requests --failed
  devlens console --level error
  devlens attach --match localhost:3000
`;

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { positional.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      let key, value;
      if (eq >= 0) { key = a.slice(2, eq); value = a.slice(eq + 1); }
      else {
        key = a.slice(2);
        if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) value = argv[++i];
        else value = true;
      }
      flags[key] = value;
    } else if (a.startsWith('-') && a.length > 1) {
      const map = { '-h': 'help', '-v': 'version', '-j': 'json' };
      const key = map[a] || a.slice(1);
      flags[key] = true;
    } else {
      positional.push(a);
    }
  }
  return { flags, positional };
}

function toNum(v) {
  if (v === undefined || v === true || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function emulateFromFlags(flags) {
  const emu = {};
  if (flags.mobile) emu.viewport = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };
  if (flags.viewport && typeof flags.viewport === 'string') {
    const m = flags.viewport.match(/^(\d+)x(\d+)$/i);
    if (!m) throw new Error(`--viewport 格式应为 WxH，例如 1280x800（收到 ${flags.viewport}）`);
    emu.viewport = { ...(emu.viewport || {}), width: Number(m[1]), height: Number(m[2]), mobile: emu.viewport?.mobile ?? false };
  }
  if (flags.cpu !== undefined) emu.cpuRate = toNum(flags.cpu);
  if (flags.network !== undefined) emu.network = String(flags.network);
  return emu;
}

function navFromFlags(flags) {
  return {
    ignoreCache: !flags.warm,
    newTab: !!flags['new-tab'],
    waitUntil: typeof flags['wait-until'] === 'string' ? flags['wait-until'] : undefined,
    timeoutMs: toNum(flags.timeout),
    settleMs: toNum(flags.settle),
  };
}

function printJson(value) {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
}

async function maybeReport(dl, flags, snapshot, report) {
  if (flags.report === undefined) return;
  const outPath = typeof flags.report === 'string' ? flags.report : null;
  const { path: p, bytes } = await dl.report({ path: outPath, snapshot, report });
  process.stderr.write(`HTML 报告已生成: ${p}（${fmtBytes(bytes)}）\n`);
}

function pagesText(pages) {
  if (!pages.length) return '浏览器里没有打开的页面。';
  return pages.map((p, i) => `${i + 1}. ${p.current ? '▶ ' : '  '}${p.title || '(无标题)'}\n    targetId: ${p.targetId}\n    url: ${p.url}`).join('\n');
}

async function cmdDoctor() {
  const lines = [];
  const major = Number(process.versions.node.split('.')[0]);
  lines.push(`DevLens doctor (v${PKG.version})`);
  lines.push(`Node: ${process.version} ${major >= 22 ? '✓' : '✗ 需要 Node >= 22（内置 WebSocket）'}`);
  const chrome = findChrome();
  lines.push(`浏览器: ${chrome ? `✓ ${chrome}` : '✗ 未找到 Chrome/Edge，可设置 DEVLENS_CHROME 指定'}`);
  lines.push(`数据目录: ${homeDir()}`);
  const state = readState();
  let online = null;
  if (state.baseUrl) online = await probeCdp(state.baseUrl, 1200);
  if (online) lines.push(`CDP 端点: ✓ ${state.baseUrl} 在线（${online.Browser}，pid ${state.pid ?? '?'}，${state.headless ? 'headless' : '有窗口'}）`);
  else lines.push('CDP 端点: - 当前没有运行中的受控浏览器（下次 open 会自动启动）');
  const last = readLastSnapshot();
  if (last?.meta) lines.push(`上次采集: ${last.meta.capturedAt} · ${last.meta.url} · ${last.requests?.length ?? 0} 个请求`);
  else lines.push('上次采集: - 还没有采集记录，试试 devlens open <url>');
  lines.push(`演示站点: node demo/server.js  →  http://127.0.0.1:4173/`);
  console.log(lines.join('\n'));
}

async function main() {
  const { flags, positional } = parseArgs(process.argv.slice(2));
  const cmd = positional[0];

  if (!cmd || cmd === 'help' || flags.help) { console.log(HELP); return; }
  if (cmd === 'version' || flags.version) { console.log(PKG.version); return; }
  if (cmd === 'mcp') {
    const { startStdioServer } = await import('../src/mcp.js');
    startStdioServer();
    return;
  }
  if (cmd === 'doctor') { await cmdDoctor(); return; }

  const dl = new DevLens({ headless: process.env.DEVLENS_HEADLESS === '1' || process.env.DEVLENS_HEADLESS === 'true' });
  try {
    switch (cmd) {
      case 'open': {
        const url = positional[1];
        if (!url) throw new Error('用法: devlens open <url>');
        const emulate = emulateFromFlags(flags);
        const snapshot = await dl.open(url, { ...navFromFlags(flags), emulate: Object.keys(emulate).length ? emulate : undefined });
        const report = analyze(snapshot);
        if (flags.json) printJson({ snapshot, report });
        else console.log(renderSnapshotSummary(snapshot, report));
        await maybeReport(dl, flags, snapshot, report);
        break;
      }
      case 'attach': {
        const snapshot = await dl.attach({
          targetId: typeof flags.id === 'string' ? flags.id : undefined,
          urlContains: typeof flags.match === 'string' ? flags.match : (typeof flags['url-contains'] === 'string' ? flags['url-contains'] : undefined),
          reload: !flags['no-reload'],
          ignoreCache: !flags.warm,
          timeoutMs: toNum(flags.timeout),
          settleMs: toNum(flags.settle),
        });
        const report = analyze(snapshot);
        if (flags.json) printJson({ snapshot, report });
        else console.log(renderSnapshotSummary(snapshot, report));
        await maybeReport(dl, flags, snapshot, report);
        break;
      }
      case 'reload': {
        const snapshot = await dl.reload(navFromFlags(flags));
        const report = analyze(snapshot);
        if (flags.json) printJson({ snapshot, report });
        else console.log(renderSnapshotSummary(snapshot, report));
        await maybeReport(dl, flags, snapshot, report);
        break;
      }
      case 'requests': {
        const snapshot = await dl.currentSnapshot();
        const opts = {
          type: typeof flags.type === 'string' ? flags.type : undefined,
          domain: typeof flags.domain === 'string' ? flags.domain : undefined,
          failedOnly: !!flags.failed,
          minSizeBytes: flags['min-size'] !== undefined ? (toNum(flags['min-size']) ?? 0) * 1024 : undefined,
          search: typeof flags.search === 'string' ? flags.search : undefined,
          sortBy: typeof flags.sort === 'string' ? flags.sort : (typeof flags.sortBy === 'string' ? flags.sortBy : undefined),
          limit: toNum(flags.limit),
          offset: toNum(flags.offset),
        };
        if (flags.json) printJson(filterRequests(snapshot.requests || [], opts));
        else console.log(renderRequests(snapshot, opts));
        break;
      }
      case 'console': {
        const snapshot = await dl.currentSnapshot();
        const opts = { level: typeof flags.level === 'string' ? flags.level : 'all', search: typeof flags.search === 'string' ? flags.search : '', limit: toNum(flags.limit) };
        if (flags.json) {
          const entries = (snapshot.console || []).filter((e) => opts.level === 'all' || e.level === opts.level || (opts.level === 'warn' && e.level === 'warning'));
          printJson(entries);
        } else console.log(renderConsole(snapshot, opts));
        break;
      }
      case 'perf': {
        const snapshot = await dl.currentSnapshot();
        const report = analyze(snapshot);
        if (flags.json) printJson({ vitals: report.vitals, ratings: report.ratings, totals: report.totals, breakdown: report.breakdown, top: report.top });
        else console.log(renderPerformance(snapshot, report));
        break;
      }
      case 'analyze': {
        const { snapshot, report } = await dl.analyze();
        if (flags.json) printJson(report);
        else console.log(renderAnalysis(report));
        await maybeReport(dl, flags, snapshot, report);
        break;
      }
      case 'report': {
        const { report, ...res } = await dl.report({ path: positional[1] ? path.resolve(positional[1]) : null });
        if (flags.json) printJson({ path: res.path, bytes: res.bytes, score: report.score, grade: report.grade });
        else console.log(`HTML 报告已生成: ${res.path}（${fmtBytes(res.bytes)}）\n评分: ${report.score}/100（${report.grade}）`);
        break;
      }
      case 'pages': {
        const pages = await dl.pages();
        if (flags.json) printJson(pages);
        else console.log(pagesText(pages));
        break;
      }
      case 'eval': {
        const expr = positional.slice(1).join(' ');
        if (!expr) throw new Error('用法: devlens eval "<JS 表达式>"');
        const value = await dl.evaluate(expr);
        if (typeof value === 'string') console.log(value);
        else console.log(JSON.stringify(value, null, 2) ?? 'undefined');
        break;
      }
      case 'screenshot': {
        const outPath = positional[1] ? path.resolve(positional[1]) : null;
        const shot = await dl.screenshot({ path: outPath, fullPage: !!flags.full });
        if (flags.json) printJson({ path: shot.path, bytes: shot.bytes });
        else console.log(`截图已保存: ${shot.path}（${fmtBytes(shot.bytes)}）`);
        break;
      }
      case 'emulate': {
        const emulate = emulateFromFlags(flags);
        const last = readLastSnapshot();
        const url = typeof flags.url === 'string' ? flags.url : last?.meta?.url || last?.meta?.requestedUrl;
        if (!url) throw new Error('还没有可重新采集的页面：请使用 devlens emulate --url <url> 或先执行 devlens open <url>');
        if (flags.reset && !Object.keys(emulate).length) {
          const snapshot = await dl.open(url, { ...navFromFlags(flags), emulate: { reset: true } });
          const report = analyze(snapshot);
          console.log(renderSnapshotSummary(snapshot, report));
          break;
        }
        if (!Object.keys(emulate).length) throw new Error('请至少指定 --cpu、--network、--mobile 或 --viewport 之一');
        const snapshot = await dl.open(url, { ...navFromFlags(flags), emulate });
        const report = analyze(snapshot);
        if (flags.json) printJson({ snapshot, report });
        else console.log(renderSnapshotSummary(snapshot, report));
        await maybeReport(dl, flags, snapshot, report);
        break;
      }
      case 'close': {
        const res = await dl.close({ all: !!flags.all });
        console.log(res.closed === 'browser' ? '已关闭受控浏览器实例。' : res.closed === 'tab' ? '已关闭当前受控标签页。' : '没有需要关闭的标签页。');
        break;
      }
      default:
        console.error(`未知命令: ${cmd}\n`);
        console.log(HELP);
        process.exitCode = 1;
    }
  } finally {
    await dl.dispose().catch(() => {});
  }
}

main().catch((err) => {
  console.error(`✗ ${err?.message || err}`);
  process.exitCode = 1;
});
