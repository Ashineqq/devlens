/**
 * DevLens MCP server (stdio transport, newline-delimited JSON-RPC 2.0).
 *
 * Exposes the browser DevTools data — network requests, console output, uncaught
 * exceptions, Core Web Vitals and a ranked first-screen diagnosis — as MCP tools so
 * any MCP-capable AI client can read the console the same way a developer would.
 */
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DevLens } from './index.js';
import { analyze } from './analyze.js';
import { renderRequests, renderConsole, renderPerformance, renderAnalysis, renderSnapshotSummary } from './format.js';
import { reportsDir } from './paths.js';
import { fmtBytes, truncate } from './util.js';

export const SERVER_INFO = { name: 'devlens', version: '0.1.0' };
const KNOWN_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_PROTOCOL = '2025-06-18';

const INSTRUCTIONS = `DevLens 让 AI 直接读取浏览器 DevTools 里的数据：网络请求、控制台报错、未捕获异常、Core Web Vitals 和首屏性能瓶颈诊断。

典型流程：
1. open_page(url) —— 在受控 Chrome 中打开页面并录制整次加载，直接返回首屏诊断报告（评分、问题清单、证据、建议）。也可以先用 list_pages 看已打开的标签页，再用 attach_page 附加到正在调试的页面。
2. 按报告里的问题继续深挖：get_requests（过滤大文件 / 慢请求 / 失败请求）、get_console（完整日志）、get_performance（指标、资源构成、长任务）、evaluate（执行自定义 JS 探测）。
3. 修改代码后 reload_page 重新采集，或再次 open_page；analyze_page 可随时重新生成诊断。
4. generate_report 生成 HTML 报告（瀑布图 + 全部明细）；emulate 可模拟移动端视口 / 慢网络 / 降速 CPU 后再采集。

说明：DevLens 会用独立 profile（~/.devlens/profile）启动一个专用 Chrome/Edge，不影响你日常的浏览器；默认禁用缓存模拟冷启动，等待页面 load + 网络空闲后返回。`;

const textResult = (text) => ({ content: [{ type: 'text', text }] });
const errorResult = (text) => ({ content: [{ type: 'text', text }], isError: true });

function jsonResult(obj) {
  return textResult(JSON.stringify(obj, null, 2));
}

function pagesText(pages) {
  if (!pages.length) return '浏览器里没有打开的页面。';
  return pages.map((p, i) => `${i + 1}. ${p.current ? '▶ ' : ''}${p.title || '(无标题)'}\n   targetId: ${p.targetId}\n   url: ${p.url}`).join('\n');
}

function formatEvalValue(value) {
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return truncate(value, 20000);
  try { return truncate(JSON.stringify(value, null, 2), 20000); } catch { return String(value); }
}

export function buildTools(dl) {
  return [
    {
      name: 'open_page',
      description: '在受控浏览器标签页中打开 URL，录制整次页面加载（全部网络请求、控制台输出、未捕获异常、Core Web Vitals、长任务、布局偏移），等待加载稳定后返回首屏性能诊断报告（评分、按严重程度排序的问题清单、证据与优化建议）。分析首屏加载慢的首选入口。',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '要打开的完整 URL，例如 http://localhost:5173/' },
          ignoreCache: { type: 'boolean', description: '禁用浏览器缓存以模拟首次访问（默认 true）' },
          newTab: { type: 'boolean', description: '在新标签页中打开（默认复用当前受控标签页）' },
          waitUntil: { type: 'string', enum: ['load', 'domcontentloaded', 'networkidle', 'commit'], description: '等待到哪个阶段后再采集（默认 load，并额外等待网络空闲）' },
          timeoutMs: { type: 'number', description: '等待加载稳定的超时时间（默认 20000ms）' },
          settleMs: { type: 'number', description: 'load 之后至少再观察多久（毫秒，默认 800）' },
          emulate: {
            type: 'object',
            description: '本次采集使用的环境模拟，例如 {"cpuRate":4,"network":"slow3g","viewport":{"width":390,"height":844,"mobile":true,"deviceScaleFactor":3}}',
            properties: {
              cpuRate: { type: 'number', description: 'CPU 降速倍数，1 为不降速，4 约等于中端手机' },
              network: { type: 'string', enum: ['slow3g', 'fast3g', '4g', 'none'] },
              viewport: { type: 'object', properties: { width: { type: 'number' }, height: { type: 'number' }, deviceScaleFactor: { type: 'number' }, mobile: { type: 'boolean' } } },
            },
          },
        },
        required: ['url'],
      },
      async handler(args) {
        const snapshot = await dl.open(args.url, {
          ignoreCache: args.ignoreCache,
          newTab: args.newTab,
          waitUntil: args.waitUntil,
          timeoutMs: args.timeoutMs,
          settleMs: args.settleMs,
          emulate: args.emulate,
        });
        const report = analyze(snapshot);
        return textResult(`${renderSnapshotSummary(snapshot, report)}\n\n提示：快照已记录，可继续调用 get_requests / get_console / get_performance / evaluate / generate_report 深入排查。`);
      },
    },
    {
      name: 'attach_page',
      description: '附加到浏览器里已经打开的标签页（例如正在调试的本地开发页面）。默认会重新加载一次页面以完整录制首屏加载，然后返回诊断报告。可用 list_pages 查看所有标签页，用 targetId 或 urlContains 指定目标；reload=false 时只附加不刷新（只能拿到之后的实时事件和页面 Resource Timing 数据，历史控制台输出不可回溯）。',
      inputSchema: {
        type: 'object',
        properties: {
          targetId: { type: 'string', description: '标签页 targetId（来自 list_pages）' },
          urlContains: { type: 'string', description: '按 URL 或标题子串匹配标签页' },
          reload: { type: 'boolean', description: '附加后是否重新加载页面以完整录制（默认 true）' },
          ignoreCache: { type: 'boolean', description: '重载时禁用缓存（默认 true）' },
          timeoutMs: { type: 'number' },
          settleMs: { type: 'number' },
        },
      },
      async handler(args) {
        const snapshot = await dl.attach(args);
        const report = analyze(snapshot);
        let head = '';
        if (args.reload === false) {
          head = '⚠️ 未重新加载页面：网络请求来自页面 Resource Timing（可能缺少大小/状态），控制台仅包含附加之后产生的事件，CLS/TBT 可能不完整。建议使用 reload=true 重新采集。\n\n';
        }
        return textResult(`${head}${renderSnapshotSummary(snapshot, report)}`);
      },
    },
    {
      name: 'list_pages',
      description: '列出受控浏览器中当前打开的所有标签页（targetId、标题、URL），并标记当前正在采集的页面。',
      inputSchema: { type: 'object', properties: {} },
      async handler() {
        return textResult(pagesText(await dl.pages()));
      },
    },
    {
      name: 'get_requests',
      description: '列出当前页面录制到的网络请求（序号、状态、类型、传输/解压体积、耗时、开始时间、URL），支持按类型/域名/失败/体积过滤与排序。用于定位体积最大的文件、最慢的请求、失败的请求，或验证优化后某个资源是否消失。',
      inputSchema: {
        type: 'object',
        properties: {
          type: { type: 'string', description: '按类型过滤，可逗号分隔：document, script, stylesheet, image, font, xhr, fetch, media, other' },
          domain: { type: 'string', description: '按 URL 子串过滤（如 cdn.example.com）' },
          failedOnly: { type: 'boolean', description: '只显示失败请求（网络失败或 HTTP ≥ 400）' },
          minSizeBytes: { type: 'number', description: '只显示传输体积不小于该值的请求（字节）' },
          search: { type: 'string', description: '按 URL 关键字过滤' },
          sortBy: { type: 'string', enum: ['time', 'size', 'duration', 'status'], description: '排序方式（默认 time：按发起时间）' },
          limit: { type: 'number', description: '最多显示条数（默认 60，最大 500）' },
          offset: { type: 'number', description: '分页偏移' },
        },
      },
      async handler(args) {
        const snapshot = await dl.currentSnapshot();
        return textResult(renderRequests(snapshot, args));
      },
    },
    {
      name: 'get_console',
      description: '查看控制台输出：未捕获异常（含堆栈）、console.error / warn / info / log / debug、浏览器与网络错误日志（如 404/500 资源加载失败、CORS、安全告警），按时间排序并附带源码位置。',
      inputSchema: {
        type: 'object',
        properties: {
          level: { type: 'string', enum: ['all', 'error', 'warning', 'log', 'info', 'debug'], description: '按级别过滤（默认 all）' },
          search: { type: 'string', description: '按消息文本或 URL 关键字过滤' },
          limit: { type: 'number', description: '每类最多显示条数（默认 100）' },
        },
      },
      async handler(args) {
        const snapshot = await dl.currentSnapshot();
        return textResult(renderConsole(snapshot, args));
      },
    },
    {
      name: 'get_performance',
      description: '返回首屏性能详情：Core Web Vitals（TTFB / FCP / LCP / CLS / TBT）及评级、导航时间线、主线程耗时（脚本/布局/样式）、长任务列表、资源类型与域名构成、最大资源与最慢请求。',
      inputSchema: { type: 'object', properties: {} },
      async handler() {
        const snapshot = await dl.currentSnapshot();
        const report = analyze(snapshot);
        return textResult(renderPerformance(snapshot, report));
      },
    },
    {
      name: 'analyze_page',
      description: '对当前录制结果生成完整的首屏性能诊断报告：百分制评分、按严重程度排序的问题清单（每条含证据与优化建议）、主要瓶颈。可在 open_page / attach_page 之后复查，或页面状态变化后重新分析。format=json 返回结构化报告。',
      inputSchema: {
        type: 'object',
        properties: {
          format: { type: 'string', enum: ['text', 'json'], description: '输出格式：text（默认，可读报告）或 json（结构化数据）' },
        },
      },
      async handler(args) {
        const { report } = await dl.analyze();
        if (args.format === 'json') return jsonResult(report);
        return textResult(renderAnalysis(report));
      },
    },
    {
      name: 'reload_page',
      description: '重新加载当前受控标签页并重新录制（例如修改代码后、或设置 emulate 之后），返回最新诊断报告。若当前没有活动页面，会尝试复用上一次采集的标签页。',
      inputSchema: {
        type: 'object',
        properties: {
          ignoreCache: { type: 'boolean', description: '禁用缓存（默认 true）' },
          timeoutMs: { type: 'number' },
          settleMs: { type: 'number' },
        },
      },
      async handler(args) {
        const snapshot = await dl.reload({ ignoreCache: args.ignoreCache, timeoutMs: args.timeoutMs, settleMs: args.settleMs });
        const report = analyze(snapshot);
        return textResult(renderSnapshotSummary(snapshot, report));
      },
    },
    {
      name: 'evaluate',
      description: '在当前页面上下文中执行 JavaScript 表达式并返回结果（支持 Promise）。用于自定义探测：统计资源、检查 DOM/全局变量、读取接口返回、在页面里触发交互后再用 analyze_page 重新采集。',
      inputSchema: {
        type: 'object',
        properties: {
          expression: { type: 'string', description: '要执行的 JS 表达式，例如 document.querySelectorAll("script").length' },
          awaitPromise: { type: 'boolean', description: '等待 Promise 结果（默认 true）' },
        },
        required: ['expression'],
      },
      async handler(args) {
        if (typeof args.expression !== 'string' || !args.expression.trim()) throw new Error('缺少必填参数 expression（要执行的 JS 表达式）');
        const value = await dl.evaluate(args.expression, { awaitPromise: args.awaitPromise !== false });
        return textResult(`结果：\n${formatEvalValue(value)}`);
      },
    },
    {
      name: 'screenshot',
      description: '对当前页面截图（PNG），保存到 ~/.devlens/reports/（或 savePath 指定路径）并在结果中内联返回图片，便于直观确认页面渲染效果。',
      inputSchema: {
        type: 'object',
        properties: {
          fullPage: { type: 'boolean', description: '截取整页（默认 false，仅当前视口）' },
          savePath: { type: 'string', description: '保存路径（可选，绝对路径或相对当前目录）' },
          inline: { type: 'boolean', description: '是否内联返回图片数据（默认 true）' },
        },
      },
      async handler(args) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const outPath = args.savePath || path.join(reportsDir(), `shot-${stamp}.png`);
        const shot = await dl.screenshot({ path: outPath, fullPage: !!args.fullPage });
        const content = [{ type: 'text', text: `截图已保存: ${shot.path}（${fmtBytes(shot.bytes)}）` }];
        if (args.inline !== false && shot.bytes <= 2.5 * 1024 * 1024) {
          content.push({ type: 'image', data: shot.buffer.toString('base64'), mimeType: 'image/png' });
        }
        return { content };
      },
    },
    {
      name: 'emulate',
      description: '设置受控页面的运行环境：CPU 降速（如 4 模拟中端手机）、网络限速（slow3g / fast3g / 4g / none）、设备视口（移动端 390x844）。设置会保留并在之后每次 open_page / reload_page 生效；设置后请调用 reload_page 或 open_page 重新采集。传 reset=true 清除全部模拟。',
      inputSchema: {
        type: 'object',
        properties: {
          cpuRate: { type: 'number', description: 'CPU 降速倍数（1 = 不降速，上限 20）' },
          network: { type: 'string', enum: ['slow3g', 'fast3g', '4g', 'none'], description: '网络预设' },
          viewport: {
            type: 'object',
            description: '视口设置，例如 {"width":390,"height":844,"mobile":true,"deviceScaleFactor":3}',
            properties: { width: { type: 'number' }, height: { type: 'number' }, deviceScaleFactor: { type: 'number' }, mobile: { type: 'boolean' } },
          },
          reset: { type: 'boolean', description: '清除所有环境模拟' },
        },
      },
      async handler(args) {
        const applied = await dl.emulate(args);
        if (args.reset) return textResult('已清除所有环境模拟（CPU 降速、网络限速、视口）。');
        return textResult(`已设置模拟环境: ${JSON.stringify(applied)}\n提示：现在调用 reload_page 或 open_page(url) 重新采集即可得到该环境下的首屏表现。`);
      },
    },
    {
      name: 'generate_report',
      description: '生成自包含的 HTML 首屏性能报告（评分、指标卡片、问题清单、瀑布图、控制台输出、完整请求表），返回文件路径，可直接用浏览器打开或分享给团队。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '输出 HTML 路径（可选，默认保存到 ~/.devlens/reports/report-<时间>.html）' },
        },
      },
      async handler(args) {
        const { path: outPath, bytes, report } = await dl.report({ path: args.path || null });
        return textResult(`HTML 报告已生成: ${outPath}（${fmtBytes(bytes)}）\n评分: ${report.score}/100（${report.grade}）· 严重 ${report.summary.critical} · 警告 ${report.summary.warning} · 提示 ${report.summary.info}\n可直接用浏览器打开该文件查看瀑布图与完整明细。`);
      },
    },
    {
      name: 'close_browser',
      description: '关闭受控标签页（默认）或整个被 DevLens 控制的浏览器实例（all=true）。不会影响用户日常使用的浏览器。',
      inputSchema: {
        type: 'object',
        properties: { all: { type: 'boolean', description: 'true 关闭整个被控浏览器，false/省略只关闭当前受控标签页' } },
      },
      async handler(args) {
        const res = await dl.close({ all: !!args.all });
        return textResult(args.all ? '已关闭被控浏览器实例。' : res.closed === 'tab' ? '已关闭当前受控标签页。' : '没有需要关闭的标签页。');
      },
    },
  ];
}

export function createMcpServer({ dl = new DevLens(), log = () => {} } = {}) {
  const tools = buildTools(dl);
  const toolMap = new Map(tools.map((t) => [t.name, t]));

  function ok(id, result) { return { jsonrpc: '2.0', id, result }; }
  function fail(id, code, message, data) { return { jsonrpc: '2.0', id, error: { code, message, ...(data !== undefined ? { data } : {}) } }; }

  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return fail(msg?.id ?? null, -32600, 'Invalid Request');
    }
    const isNotification = msg.id === undefined || msg.id === null;
    try {
      switch (msg.method) {
        case 'initialize': {
          const requested = msg.params?.protocolVersion;
          const protocolVersion = KNOWN_PROTOCOLS.includes(requested) ? requested : DEFAULT_PROTOCOL;
          return ok(msg.id, {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: SERVER_INFO,
            instructions: INSTRUCTIONS,
          });
        }
        case 'notifications/initialized':
        case 'notifications/cancelled':
        case 'notifications/roots/list_changed':
          return null;
        case 'ping':
          return ok(msg.id, {});
        case 'tools/list':
          return ok(msg.id, { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
        case 'tools/call': {
          const name = msg.params?.name;
          const tool = toolMap.get(name);
          if (!tool) return fail(msg.id, -32602, `Unknown tool: ${name}`);
          const args = msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {};
          try {
            const result = await tool.handler(args);
            return ok(msg.id, result);
          } catch (err) {
            log(`tool ${name} failed: ${err?.stack || err}`);
            return ok(msg.id, errorResult(`❌ ${name} 执行失败: ${err?.message || err}`));
          }
        }
        case 'resources/list':
          return ok(msg.id, { resources: [] });
        case 'prompts/list':
          return ok(msg.id, { prompts: [] });
        default:
          if (isNotification) return null;
          return fail(msg.id, -32601, `Method not found: ${msg.method}`);
      }
    } catch (err) {
      log(`handler error: ${err?.stack || err}`);
      return isNotification ? null : fail(msg.id, -32603, `Internal error: ${err?.message || err}`);
    }
  }

  async function handleLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return fail(null, -32700, 'Parse error: invalid JSON');
    }
    if (Array.isArray(msg)) {
      const results = [];
      for (const m of msg) {
        const r = await handleMessage(m);
        if (r) results.push(r);
      }
      return results.length ? results : null;
    }
    return handleMessage(msg);
  }

  return { tools, toolMap, handleMessage, handleLine, dl };
}

export function startStdioServer({ dl = new DevLens(), input = process.stdin, output = process.stdout, log = (m) => process.stderr.write(`[devlens] ${m}\n`) } = {}) {
  const server = createMcpServer({ dl, log });
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  const write = (obj) => {
    if (!obj) return;
    const payload = Array.isArray(obj) ? obj.map((o) => JSON.stringify(o)).join('\n') : JSON.stringify(obj);
    output.write(payload + '\n');
  };
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    // Process messages in arrival order.
    queue = queue.then(async () => {
      const res = await server.handleLine(trimmed);
      write(res);
    }).catch((err) => log(`unexpected queue error: ${err?.stack || err}`));
  });
  rl.on('close', () => {
    queue = queue.then(async () => {
      try { await dl.dispose(); } catch { /* ignore */ }
      process.exit(0);
    });
  });
  return server;
}

let queue = Promise.resolve();

const isMain = (() => {
  try { return process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]); } catch { return false; }
})();

if (isMain) {
  startStdioServer();
}
