/**
 * First-screen performance analysis.
 *
 * computeVitals(snapshot) -> normalized Core Web Vitals + navigation milestones
 * analyze(snapshot)       -> scored diagnosis report with ranked, evidence-backed findings
 *
 * Everything here is a pure function of a snapshot so the CLI, the MCP server and unit
 * tests all run exactly the same logic.
 */
import { fmtBytes, fmtMs, round, clamp, shortUrl, hostOf, originOf, SEVERITY_WEIGHT } from './util.js';

const KB = 1024;
const MB = 1024 * 1024;

// ---------------------------------------------------------------------------
// Vitals
// ---------------------------------------------------------------------------

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

export function computeVitals(snapshot) {
  const page = snapshot?.page || null;
  const nav = page?.nav || null;
  const paints = page?.paints || {};
  const lcpEntry = page?.lcp || null;
  const observer = !!page?.observer;
  const requests = snapshot?.requests || [];

  const fcp = num(paints['first-contentful-paint']);
  const fp = num(paints['first-paint']);

  let ttfb = nav ? num(nav.responseStart) : null;
  if (ttfb == null) {
    const doc = requests.find((r) => r.type === 'document' && r.ttfb != null && r.startTime != null);
    if (doc) ttfb = doc.startTime + doc.ttfb;
  }
  const dcl = nav ? num(nav.domContentLoadedEventEnd) : null;
  const load = nav ? num(nav.loadEventEnd) : null;
  const domInteractive = nav ? num(nav.domInteractive) : null;

  const longTasks = (page?.longtasks || []).filter((t) => t && typeof t.duration === 'number');
  let tbt = null;
  if (observer || longTasks.length > 0) {
    tbt = Math.round(longTasks.reduce((s, t) => s + Math.max(0, t.duration - 50), 0));
  }
  const longestTask = longTasks.length ? Math.round(Math.max(...longTasks.map((t) => t.duration))) : null;

  const cls = page && page.cls != null ? round(page.cls, 3) : null;

  const lcp = lcpEntry ? num(lcpEntry.startTime) : null;
  const lcpElement = lcpEntry ? {
    tag: lcpEntry.element || null,
    url: lcpEntry.url || null,
    size: lcpEntry.size || null,
    startTime: lcpEntry.startTime || null,
    renderTime: lcpEntry.renderTime || null,
    loadTime: lcpEntry.loadTime || null,
  } : null;

  return {
    ttfb: ttfb != null ? round(ttfb, 1) : null,
    fcp: fcp != null ? round(fcp, 1) : null,
    fp: fp != null ? round(fp, 1) : null,
    lcp: lcp != null ? round(lcp, 1) : null,
    cls,
    tbt,
    longestTask,
    longTaskCount: longTasks.length,
    domInteractive: domInteractive != null ? round(domInteractive, 1) : null,
    dcl: dcl != null ? round(dcl, 1) : null,
    load: load != null ? round(load, 1) : null,
    lcpElement,
    observer,
  };
}

// ---------------------------------------------------------------------------
// Thresholds (Web Vitals "good" / "needs improvement" bounds)
// ---------------------------------------------------------------------------

const THRESHOLDS = {
  ttfb: [800, 1800],
  fcp: [1800, 3000],
  lcp: [2500, 4000],
  cls: [0.1, 0.25],
  tbt: [200, 600],
  jsTotal: [200 * KB, 500 * KB],
  jsSingle: [100 * KB, 250 * KB],
  cssTotal: [100 * KB, 250 * KB],
  imagesTotal: [500 * KB, 1.5 * MB],
  lcpImage: [150 * KB, 300 * KB],
  requests: [80, 150],
  slowRequest: [1000, 3000],
};

export function rateValue(value, thresholds) {
  if (value == null) return null;
  if (value <= thresholds[0]) return 'good';
  if (value <= thresholds[1]) return 'warning';
  return 'critical';
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const sum = (arr, key) => arr.reduce((s, r) => s + (Number(r[key]) || 0), 0);
const bySizeDesc = (key) => (a, b) => (b[key] || 0) - (a[key] || 0);
const byDurationDesc = (a, b) => (b.duration || 0) - (a.duration || 0);

function compactRequest(r) {
  return {
    url: r.url,
    path: shortUrl(r.url, 70),
    type: r.type,
    status: r.status,
    transferSize: r.transferSize || 0,
    decodedSize: r.decodedSize ?? null,
    duration: r.duration,
    startTime: r.startTime,
    method: r.method,
  };
}

function navBreakdown(nav) {
  if (!nav) return [];
  const out = [];
  const dns = nav.domainLookupEnd > 0 && nav.domainLookupStart >= 0 ? nav.domainLookupEnd - nav.domainLookupStart : 0;
  const tcp = nav.connectEnd > 0 && nav.connectStart >= 0 ? nav.connectEnd - nav.connectStart : 0;
  const tls = nav.secureConnectionStart > 0 && nav.connectEnd > 0 ? Math.max(0, nav.connectEnd - nav.secureConnectionStart) : 0;
  const waitBase = nav.requestStart > 0 ? nav.requestStart : (nav.fetchStart >= 0 ? nav.fetchStart : 0);
  const wait = nav.responseStart > 0 ? nav.responseStart - waitBase : 0;
  const download = nav.responseEnd > 0 && nav.responseStart > 0 ? nav.responseEnd - nav.responseStart : 0;
  if (dns >= 1) out.push(`DNS 查询 ${Math.round(dns)}ms`);
  if (tcp >= 1) out.push(`TCP 连接 ${Math.round(tcp)}ms`);
  if (tls >= 1) out.push(`TLS 握手 ${Math.round(tls)}ms`);
  if (wait >= 1) out.push(`等待首字节 ${Math.round(wait)}ms`);
  if (download >= 1) out.push(`文档下载 ${Math.round(download)}ms`);
  if (nav.redirectCount > 0) out.push(`重定向 ${nav.redirectCount} 次`);
  return out;
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

export function analyze(snapshot) {
  const meta = snapshot?.meta || {};
  const page = snapshot?.page || null;
  const reqs = snapshot?.requests || [];
  const consoleAll = snapshot?.console || [];
  const vit = snapshot?.vitals || computeVitals(snapshot);
  const findings = [];
  const add = (f) => findings.push({ evidence: [], suggestion: '', penalty: 0, ...f });

  const pageOrigin = originOf(meta.url || meta.requestedUrl || '');
  const pageHost = hostOf(meta.url || meta.requestedUrl || '');
  const isThirdParty = (u) => {
    const o = originOf(u);
    if (!o || !pageOrigin) return false;
    if (o === pageOrigin || o === 'null') return false;
    return true;
  };

  const loadEnd = vit.load ?? null;
  const isInitial = (r) => loadEnd == null || (r.startTime ?? 0) <= loadEnd + 50;

  const scripts = reqs.filter((r) => r.type === 'script');
  const styles = reqs.filter((r) => r.type === 'stylesheet');
  const images = reqs.filter((r) => r.type === 'image');
  const fonts = reqs.filter((r) => r.type === 'font');
  const xhrs = reqs.filter((r) => r.type === 'xhr' || r.type === 'fetch' || r.type === 'document' && r.initiator?.type !== 'parser');
  const initialScripts = scripts.filter(isInitial);
  const initialStyles = styles.filter(isInitial);

  const totalTransfer = sum(reqs, 'transferSize');
  const totalDecoded = sum(reqs, 'decodedSize');
  const initialTransfer = sum(reqs.filter(isInitial), 'transferSize');
  const jsTransfer = sum(scripts, 'transferSize');
  const jsDecoded = sum(scripts, 'decodedSize');
  const initialJsTransfer = sum(initialScripts, 'transferSize');
  const initialJsDecoded = sum(initialScripts, 'decodedSize');
  const cssTransfer = sum(styles, 'transferSize');
  const initialCssTransfer = sum(initialStyles, 'transferSize');
  const imageTransfer = sum(images, 'transferSize');
  const thirdPartyReqs = reqs.filter((r) => isThirdParty(r.url));
  const thirdPartyTransfer = sum(thirdPartyReqs, 'transferSize');

  const ratings = {
    ttfb: rateValue(vit.ttfb, THRESHOLDS.ttfb),
    fcp: rateValue(vit.fcp, THRESHOLDS.fcp),
    lcp: rateValue(vit.lcp, THRESHOLDS.lcp),
    cls: rateValue(vit.cls, THRESHOLDS.cls),
    tbt: rateValue(vit.tbt, THRESHOLDS.tbt),
  };

  // ----- Core Web Vitals -------------------------------------------------

  if (ratings.ttfb && ratings.ttfb !== 'good') {
    add({
      id: 'slow-ttfb',
      severity: ratings.ttfb,
      penalty: ratings.ttfb === 'critical' ? 15 : 8,
      title: `TTFB 偏慢（${fmtMs(vit.ttfb)}）`,
      detail: `服务器首字节响应耗时 ${fmtMs(vit.ttfb)}，良好标准为 ≤ 800ms。TTFB 是首屏的起点，会直接推迟 FCP 与 LCP。`,
      evidence: [...navBreakdown(page?.nav), `TTFB ${fmtMs(vit.ttfb)}（良好 ≤ 800ms）`],
      suggestion: '优化服务端接口/查询耗时，对页面做 CDN 或服务端缓存，考虑 SSR 流式输出，并检查是否有多余的重定向。',
    });
  }

  if (ratings.fcp && ratings.fcp !== 'good') {
    const blockingCount = reqs.filter((r) => r.renderBlocking === 'blocking').length;
    add({
      id: 'slow-fcp',
      severity: ratings.fcp,
      penalty: ratings.fcp === 'critical' ? 12 : 6,
      title: `首次内容绘制（FCP）偏慢（${fmtMs(vit.fcp)}）`,
      detail: `FCP ${fmtMs(vit.fcp)}，良好标准为 ≤ 1800ms。浏览器在解析完阻塞渲染的 CSS/JS 前不会绘制任何内容。`,
      evidence: [
        `TTFB ${fmtMs(vit.ttfb)} → FCP ${fmtMs(vit.fcp)}（浏览器处理耗时 ${fmtMs(vit.fcp != null && vit.ttfb != null ? vit.fcp - vit.ttfb : null)}）`,
        blockingCount ? `阻塞渲染的资源 ${blockingCount} 个` : null,
        initialStyles.length ? `首屏样式表 ${initialStyles.length} 个，共 ${fmtBytes(initialCssTransfer)}` : null,
        initialScripts.length ? `首屏脚本 ${initialScripts.length} 个，共 ${fmtBytes(initialJsTransfer)}` : null,
      ].filter(Boolean),
      suggestion: '内联关键 CSS、异步加载非关键 CSS；给 <script> 加 defer/async；移除首屏不需要的同步脚本与字体。',
    });
  }

  if (ratings.lcp && ratings.lcp !== 'good') {
    const el = vit.lcpElement || {};
    const gap = vit.fcp != null && vit.lcp != null ? vit.lcp - vit.fcp : null;
    const evidence = [`LCP ${fmtMs(vit.lcp)}（良好 ≤ 2500ms）`];
    const elDesc = [el.tag, el.url ? shortUrl(el.url, 70) : null].filter(Boolean).join(' ');
    if (elDesc) evidence.push(`LCP 元素: ${elDesc}${el.size ? `（面积 ${Math.round(el.size)}px²）` : ''}`);
    if (el.loadTime > 0 || el.renderTime > 0) {
      const parts = [];
      if (el.loadTime > 0) parts.push(`资源加载完成于 ${fmtMs(el.loadTime)}`);
      if (el.renderTime > 0) parts.push(`渲染于 ${fmtMs(el.renderTime)}`);
      if (el.loadTime > 0 && el.renderTime > el.loadTime) parts.push(`加载后渲染延迟 ${fmtMs(el.renderTime - el.loadTime)}`);
      evidence.push(`LCP 元素时间: ${parts.join('，')}`);
    }
    if (gap != null) evidence.push(`FCP → LCP 间隔 ${fmtMs(gap)}`);
    let suggestion = '找出 LCP 元素：若是图片则预加载/压缩/改现代格式；若是文本则减少阻塞渲染的 CSS 与 Web 字体。';
    if (el.tag && /img|image|video/.test(el.tag)) suggestion = 'LCP 图片：添加 <link rel="preload"> 或 fetchpriority="high"，压缩体积并改用 WebP/AVIF，避免被 CSS/JS 延迟发现。';
    else if (gap != null && gap > 1500) suggestion = 'FCP 与 LCP 间隔较大：通常是主线程被长任务阻塞或 LCP 元素被 JS 延迟渲染，优先拆分长任务、把非关键脚本延后。';
    add({
      id: 'slow-lcp',
      severity: ratings.lcp,
      penalty: ratings.lcp === 'critical' ? 18 : 8,
      title: `最大内容绘制（LCP）偏慢（${fmtMs(vit.lcp)}）`,
      detail: `LCP ${fmtMs(vit.lcp)}，良好标准为 ≤ 2500ms。它是用户感知"首屏出来了吗"的核心指标。`,
      evidence,
      suggestion,
    });
  }

  if (ratings.cls && ratings.cls !== 'good') {
    const shifts = (page?.shifts || []).slice().sort((a, b) => (b.value || 0) - (a.value || 0)).slice(0, 3);
    add({
      id: 'high-cls',
      severity: ratings.cls,
      penalty: ratings.cls === 'critical' ? 12 : 6,
      title: `布局偏移（CLS）过大（${vit.cls}）`,
      detail: `累计布局偏移 ${vit.cls}，良好标准为 ≤ 0.1。首屏内容在加载过程中发生跳动，影响阅读与点击。`,
      evidence: shifts.map((s) => `t=${Math.round(s.startTime || 0)}ms 偏移值 ${round(s.value || 0, 3)}${s.nodes?.length ? `，移动元素: ${s.nodes.join(', ')}` : ''}`),
      suggestion: '为图片/视频/广告位/异步插入的横幅预留固定尺寸；字体使用 font-display: optional/swap；不要在已有内容上方动态插入元素。',
    });
  }

  if (ratings.tbt && ratings.tbt !== 'good') {
    const longTasks = (page?.longtasks || []).slice().sort((a, b) => (b.duration || 0) - (a.duration || 0)).slice(0, 3);
    add({
      id: 'high-tbt',
      severity: ratings.tbt,
      penalty: ratings.tbt === 'critical' ? 14 : 6,
      title: `主线程阻塞时间（TBT）过长（${fmtMs(vit.tbt)}）`,
      detail: `总阻塞时间 ${fmtMs(vit.tbt)}（良好 ≤ 200ms），共 ${vit.longTaskCount} 个长任务，最长 ${fmtMs(vit.longestTask)}。长任务期间页面无法响应输入，也会推迟渲染。`,
      evidence: longTasks.map((t) => `t=${Math.round(t.start)}ms 持续 ${Math.round(t.duration)}ms`),
      suggestion: '拆分长任务（setTimeout / scheduler.yield / requestIdleCallback）；首屏只执行必要 JS；延迟或移除第三方脚本；用构建分析定位体积大、执行慢的模块。',
    });
  }

  // ----- JS / CSS bundle size -------------------------------------------

  const largestScript = scripts.slice().sort(bySizeDesc('transferSize'))[0];
  if (largestScript && (largestScript.transferSize || 0) >= THRESHOLDS.jsSingle[0]) {
    const size = largestScript.transferSize || 0;
    const critical = size >= THRESHOLDS.jsSingle[1];
    add({
      id: 'large-script',
      severity: critical ? 'critical' : 'warning',
      penalty: critical ? 10 : 5,
      title: `单个 JS 文件过大（${shortUrl(largestScript.url, 50)}，${fmtBytes(size)}）`,
      detail: `最大的脚本传输体积 ${fmtBytes(size)}（解压后 ${fmtBytes(largestScript.decodedSize ?? size)}），超过 ${critical ? '250KB 严重' : '100KB 建议'}阈值。大脚本同时拉长下载与解析/执行时间。`,
      evidence: scripts.slice().sort(bySizeDesc('transferSize')).slice(0, 3).map((r) => `${shortUrl(r.url, 60)} — 传输 ${fmtBytes(r.transferSize)}${r.decodedSize != null ? ` / 原始 ${fmtBytes(r.decodedSize)}` : ''}`),
      suggestion: '按路由/组件做代码分割（dynamic import）；检查是否全量引入组件库或工具库（如 moment、lodash、图标库）；开启 Tree-shaking 与压缩，并用 rollup-plugin-visualizer 等方式分析产物构成。',
    });
  }

  if (initialJsTransfer >= THRESHOLDS.jsTotal[0]) {
    const critical = initialJsTransfer >= THRESHOLDS.jsTotal[1];
    add({
      id: 'large-bundle',
      severity: critical ? 'critical' : 'warning',
      penalty: critical ? 12 : 8,
      title: `首屏 JS 体积过大（${initialScripts.length} 个文件，共 ${fmtBytes(initialJsTransfer)}）`,
      detail: `首屏加载阶段共下载 JS ${fmtBytes(initialJsTransfer)}（解压后 ${fmtBytes(initialJsDecoded)}），建议预算约 170KB(gzip)。体积越大，解析与执行占用主线程越久。`,
      evidence: [
        `首屏 JS 传输 ${fmtBytes(initialJsTransfer)} / 原始 ${fmtBytes(initialJsDecoded)}，共 ${initialScripts.length} 个文件`,
        `全部 JS 传输 ${fmtBytes(jsTransfer)} / 原始 ${fmtBytes(jsDecoded)}，共 ${scripts.length} 个文件`,
        ...initialScripts.slice().sort(bySizeDesc('transferSize')).slice(0, 5).map((r) => `${shortUrl(r.url, 55)} — ${fmtBytes(r.transferSize)}`),
      ],
      suggestion: '路由级懒加载 + 首屏只加载必要依赖；把非关键脚本改为动态 import 或延迟加载；检查重复打包的依赖；对构建产物做体积预算（bundle budget）。',
    });
  }

  if (initialCssTransfer >= THRESHOLDS.cssTotal[0]) {
    const critical = initialCssTransfer >= THRESHOLDS.cssTotal[1];
    add({
      id: 'heavy-css',
      severity: critical ? 'critical' : 'warning',
      penalty: critical ? 8 : 4,
      title: `首屏 CSS 体积偏大（${fmtBytes(initialCssTransfer)}）`,
      detail: `首屏样式表 ${initialStyles.length} 个，共 ${fmtBytes(initialCssTransfer)}。CSS 会阻塞渲染，体积越大 FCP 越晚。`,
      evidence: initialStyles.slice().sort(bySizeDesc('transferSize')).slice(0, 4).map((r) => `${shortUrl(r.url, 60)} — ${fmtBytes(r.transferSize)}`),
      suggestion: '提取关键 CSS 内联进 HTML，其余异步加载；清理未使用的样式（PurgeCSS 等）；拆分按页面加载的样式文件。',
    });
  }

  const lcpEl = vit.lcpElement || {};
  const lcpIsImage = !!(lcpEl.url && (lcpEl.tag ? /img|image|video|picture/i.test(lcpEl.tag) : true));
  if (lcpIsImage && lcpEl.url) {
    const lcpReq = reqs.find((r) => r.url === lcpEl.url) || null;
    if (lcpReq && (lcpReq.transferSize || 0) >= THRESHOLDS.lcpImage[0]) {
      const critical = (lcpReq.transferSize || 0) >= THRESHOLDS.lcpImage[1];
      add({
        id: 'large-lcp-image',
        severity: critical ? 'critical' : 'warning',
        penalty: critical ? 8 : 5,
        title: `LCP 图片过大（${fmtBytes(lcpReq.transferSize)}）`,
        detail: `首屏最大内容元素是一张 ${fmtBytes(lcpReq.transferSize)} 的图片，其下载完成时间直接决定 LCP。`,
        evidence: [
          `${shortUrl(lcpReq.url, 70)} — ${fmtBytes(lcpReq.transferSize)}`,
          lcpReq.startTime != null ? `发起于 ${fmtMs(lcpReq.startTime)}，耗时 ${fmtMs(lcpReq.duration)}` : null,
        ].filter(Boolean),
        suggestion: '压缩图片并转换为 WebP/AVIF，按展示尺寸生成响应式 srcset；给 LCP 图片加 preload + fetchpriority="high"；不要用 CSS 背景图或 JS 延迟加载它。',
      });
    }
  }

  if (imageTransfer >= THRESHOLDS.imagesTotal[0]) {
    const critical = imageTransfer >= THRESHOLDS.imagesTotal[1];
    add({
      id: 'large-images',
      severity: critical ? 'critical' : 'warning',
      penalty: critical ? 10 : 5,
      title: `图片资源体积过大（共 ${fmtBytes(imageTransfer)}）`,
      detail: `页面图片共 ${images.length} 个，传输 ${fmtBytes(imageTransfer)}。`,
      evidence: images.slice().sort(bySizeDesc('transferSize')).slice(0, 4).map((r) => `${shortUrl(r.url, 60)} — ${fmtBytes(r.transferSize)}`),
      suggestion: '首屏外图片使用 loading="lazy"；压缩并用 WebP/AVIF；按实际展示尺寸裁剪；使用 CDN 图片处理参数。',
    });
  }

  // ----- Rendering path --------------------------------------------------

  const blocking = reqs.filter((r) => r.renderBlocking === 'blocking');
  if (blocking.length >= 2) {
    add({
      id: 'render-blocking',
      severity: 'warning',
      penalty: 5,
      title: `存在 ${blocking.length} 个阻塞渲染的资源`,
      detail: '这些 CSS/JS 未下载解析完成前，浏览器不会绘制页面，直接拖慢 FCP 与 LCP。',
      evidence: blocking.slice().sort(bySizeDesc('transferSize')).slice(0, 5).map((r) => `${r.type} ${shortUrl(r.url, 60)} — ${fmtBytes(r.transferSize)}，耗时 ${fmtMs(r.duration)}`),
      suggestion: '非关键 CSS 改为异步加载（media="print" onload 或 preload），非关键脚本使用 defer/async 或移到交互后按需加载。',
    });
  }

  const staticReqs = reqs.filter((r) => (r.type === 'script' || r.type === 'stylesheet') && r.source === 'cdp' && r.status != null && r.status < 400 && (r.decodedSize ?? r.transferSize ?? 0) > 20 * KB);
  const uncompressed = staticReqs.filter((r) => !r.responseHeaders?.['content-encoding'] && !r.fromCache);
  if (uncompressed.length > 0) {
    add({
      id: 'uncompressed',
      severity: 'warning',
      penalty: 4,
      title: `${uncompressed.length} 个 JS/CSS 未开启压缩`,
      detail: '响应头里没有 content-encoding，文本资源以原始大小传输，白白增加下载时间。',
      evidence: uncompressed.slice().sort(bySizeDesc('decodedSize')).slice(0, 4).map((r) => `${shortUrl(r.url, 55)} — 原始 ${fmtBytes(r.decodedSize ?? r.transferSize)} / 传输 ${fmtBytes(r.transferSize)}`),
      suggestion: '在 Nginx/CDN/构建服务中开启 gzip 或 brotli 压缩（text/html、js、css、json、svg）。',
    });
  }

  // ----- Third party -----------------------------------------------------

  if (totalTransfer > 200 * KB && thirdPartyTransfer / Math.max(1, totalTransfer) > 0.4) {
    const domains = new Map();
    for (const r of thirdPartyReqs) {
      const h = hostOf(r.url) || 'unknown';
      domains.set(h, (domains.get(h) || 0) + (r.transferSize || 0));
    }
    const topDomains = [...domains.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const share = Math.round((thirdPartyTransfer / totalTransfer) * 100);
    add({
      id: 'third-party-heavy',
      severity: 'warning',
      penalty: 4,
      title: `第三方资源占比过高（${share}%）`,
      detail: `第三方请求 ${thirdPartyReqs.length} 个，传输 ${fmtBytes(thirdPartyTransfer)}，占页面总传输量的 ${share}%。`,
      evidence: topDomains.map(([d, s]) => `${d} — ${fmtBytes(s)}`),
      suggestion: '审查统计/广告/客服等第三方脚本，延后到首屏之后加载，或改用更轻量的替代方案。',
    });
  }

  // ----- Requests --------------------------------------------------------

  if (reqs.length >= THRESHOLDS.requests[0]) {
    const critical = reqs.length >= THRESHOLDS.requests[1];
    const types = new Map();
    for (const r of reqs) types.set(r.type, (types.get(r.type) || 0) + 1);
    add({
      id: 'many-requests',
      severity: critical ? 'critical' : 'warning',
      penalty: critical ? 8 : 4,
      title: `请求数量过多（共 ${reqs.length} 个）`,
      detail: `首屏共发起 ${reqs.length} 个请求，过多请求会带来排队与连接开销。`,
      evidence: [[...types.entries()].sort((a, b) => b[1] - a[1]).map(([t, c]) => `${t}: ${c}`).join(' · ')],
      suggestion: '合并小文件、图标改 SVG sprite、字体子集化、按需加载非首屏资源；检查是否有重复或轮询请求。',
    });
  }

  const slowReqs = reqs.filter((r) => r.source === 'cdp' && !r.failed && r.duration != null && r.duration >= THRESHOLDS.slowRequest[0]);
  if (slowReqs.length > 0) {
    const worst = Math.max(...slowReqs.map((r) => r.duration || 0));
    const critical = worst >= THRESHOLDS.slowRequest[1];
    add({
      id: 'slow-requests',
      severity: critical ? 'critical' : 'warning',
      penalty: critical ? 8 : 4,
      title: `存在 ${slowReqs.length} 个慢请求（最长 ${fmtMs(worst)}）`,
      detail: '耗时超过 1 秒的请求会延迟数据展示和后续的脚本执行。',
      evidence: slowReqs.slice().sort(byDurationDesc).slice(0, 5).map((r) => `${r.type} ${r.status ?? ''} ${shortUrl(r.url, 55)} — ${fmtMs(r.duration)}`),
      suggestion: '优先优化最慢的接口/资源：服务端缓存、分页或预聚合、并行请求、提前发起（preconnect/preload）、首屏必要数据直出。',
    });
  }

  const failedReqs = reqs.filter((r) => r.failed || (r.status != null && r.status >= 400));
  if (failedReqs.length > 0) {
    const hasServerOrNetworkError = failedReqs.some((r) => r.failed || r.status >= 500);
    add({
      id: 'failed-requests',
      severity: hasServerOrNetworkError ? 'critical' : 'warning',
      penalty: hasServerOrNetworkError ? 10 : 5,
      title: `存在 ${failedReqs.length} 个失败请求`,
      detail: '失败请求会让对应功能缺失或触发重试，也可能阻塞依赖它们的逻辑。',
      evidence: failedReqs.slice(0, 6).map((r) => `${r.status ?? 'ERR'}${r.errorText ? ` ${r.errorText}` : ''} ${r.type} ${shortUrl(r.url, 60)}`),
      suggestion: '检查接口地址、鉴权与后端状态码；移除无效请求；对非关键请求加上容错与降级。',
    });
  }

  // ----- Console / errors ------------------------------------------------

  const consoleErrors = consoleAll.filter((c) => c.kind === 'console' && c.level === 'error');
  if (consoleErrors.length > 0) {
    add({
      id: 'console-errors',
      severity: 'warning',
      penalty: 4,
      title: `存在 ${consoleErrors.length} 条 console.error`,
      detail: '控制台报错往往意味着某些逻辑或数据请求失败，值得逐条确认。',
      evidence: consoleErrors.slice(0, 4).map((c) => `${c.text}${c.url ? `（${shortUrl(c.url, 45)}:${c.line ?? '?'}）` : ''}`),
      suggestion: '修复报错原因；检查错误处理与降级逻辑；生产环境移除调试输出。',
    });
  }

  const exceptions = consoleAll.filter((c) => c.kind === 'exception');
  if (exceptions.length > 0) {
    add({
      id: 'uncaught-exceptions',
      severity: 'critical',
      penalty: 8,
      title: `存在 ${exceptions.length} 个未捕获异常`,
      detail: '未捕获异常会中断正在执行的脚本，导致依赖它的渲染或交互失效。',
      evidence: exceptions.slice(0, 4).map((e) => `${e.message || e.text}${e.url ? `（${shortUrl(e.url, 45)}:${e.line ?? '?'}）` : ''}`),
      suggestion: '根据堆栈修复根因；补齐 try/catch 与全局错误上报（window.onerror / unhandledrejection），避免单个异常打断整个首屏渲染。',
    });
  }

  // ----- Discovery / loading order --------------------------------------

  if (vit.dcl != null) {
    const late = reqs.filter((r) => r.source === 'cdp' && ['script', 'stylesheet', 'xhr', 'fetch'].includes(r.type) && (r.startTime ?? 0) > vit.dcl + 100);
    if (late.length >= 3) {
      add({
        id: 'late-resources',
        severity: 'info',
        penalty: 0,
        title: `${late.length} 个资源在 DOMContentLoaded 之后才发起`,
        detail: '这些请求只能等 HTML 解析完、JS 执行后才开始，串行拉长了首屏数据与组件的就绪时间。',
        evidence: late.slice().sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0)).slice(0, 5).map((r) => `t=${Math.round(r.startTime)}ms ${r.type} ${shortUrl(r.url, 55)}`),
        suggestion: '在 HTML 中直接声明关键接口的 <link rel="preload" as="fetch"> 或内联首屏数据（SSR / 内联 JSON），减少"先下载 JS 再请求数据"的瀑布链。',
      });
    }
  }

  // ----- Caching hints ---------------------------------------------------

  const cacheCandidates = reqs.filter((r) => (['script', 'stylesheet', 'image', 'font'].includes(r.type)) && r.source === 'cdp' && r.status === 200 && !r.fromCache && (r.transferSize || 0) > 10 * KB);
  const uncached = cacheCandidates.filter((r) => {
    const cc = String(r.responseHeaders?.['cache-control'] || '').toLowerCase();
    return !cc || cc.includes('no-store') || cc.includes('no-cache') || /\bmax-age=0\b/.test(cc);
  });
  if (cacheCandidates.length >= 3 && uncached.length / cacheCandidates.length >= 0.5) {
    add({
      id: 'cache-headers',
      severity: 'info',
      penalty: 0,
      title: `${uncached.length} 个静态资源缺少有效的缓存头`,
      detail: '首次冷启动影响不大，但重复访问时这些资源会重新下载。',
      evidence: uncached.slice(0, 4).map((r) => `${shortUrl(r.url, 55)} — ${r.responseHeaders?.['cache-control'] ? `cache-control: ${r.responseHeaders['cache-control']}` : '无 cache-control'}`),
      suggestion: '对带内容哈希的静态资源设置 Cache-Control: public, max-age=31536000, immutable；HTML 使用 no-cache。',
    });
  }

  // -----------------------------------------------------------------------

  if (meta.navError) {
    // The page itself never loaded: everything else is noise, report the root cause only.
    findings.length = 0;
    findings.push({
      id: 'navigation-failed',
      severity: 'critical',
      penalty: 100,
      title: `页面导航失败：${meta.navError}`,
      detail: '浏览器没有拿到页面内容，请先确认地址可访问、本地开发服务器已启动、协议/端口正确，以及证书是否有效。',
      evidence: [`请求: ${meta.requestedUrl || meta.url || '—'}`, `错误: ${meta.navError}`],
      suggestion: '检查 URL 与服务器状态后重新调用 open_page；如果是自签 HTTPS 证书，可先用 http 或信任证书后再测。',
    });
  }

  findings.sort((a, b) => (SEVERITY_WEIGHT[b.severity] - SEVERITY_WEIGHT[a.severity]) || ((b.penalty || 0) - (a.penalty || 0)));

  const criticalCount = findings.filter((f) => f.severity === 'critical').length;
  const warningCount = findings.filter((f) => f.severity === 'warning').length;
  const infoCount = findings.filter((f) => f.severity === 'info').length;

  if (criticalCount === 0 && warningCount === 0) {
    findings.push({
      id: 'all-good',
      severity: 'good',
      penalty: 0,
      title: '首屏表现良好，未发现明显性能问题',
      detail: '核心指标处于良好区间，请求体积与错误情况正常。',
      evidence: [
        `FCP ${fmtMs(vit.fcp)} · LCP ${fmtMs(vit.lcp)} · CLS ${vit.cls ?? '—'} · TBT ${fmtMs(vit.tbt)}`,
        `请求 ${reqs.length} 个 · 总传输 ${fmtBytes(totalTransfer)} · 首屏 JS ${fmtBytes(initialJsTransfer)}`,
      ],
      suggestion: '继续保持；如需进一步优化，可关注长任务和图片体积。',
    });
  }

  const penalty = findings.reduce((s, f) => s + (f.penalty || 0), 0);
  const score = clamp(100 - penalty, 0, 100);
  const grade = score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 65 ? 'C' : score >= 50 ? 'D' : 'F';
  const bottlenecks = findings.filter((f) => f.severity === 'critical' || f.severity === 'warning').slice(0, 3).map((f) => f.title);

  const breakdownByType = (() => {
    const map = new Map();
    for (const r of reqs) {
      if (!map.has(r.type)) map.set(r.type, { type: r.type, count: 0, transferSize: 0, decodedSize: 0 });
      const b = map.get(r.type);
      b.count += 1;
      b.transferSize += r.transferSize || 0;
      b.decodedSize += r.decodedSize || 0;
    }
    return [...map.values()].sort((a, b) => b.transferSize - a.transferSize);
  })();

  const breakdownByDomain = (() => {
    const map = new Map();
    for (const r of reqs) {
      const host = hostOf(r.url) || 'unknown';
      if (!map.has(host)) map.set(host, { domain: host, count: 0, transferSize: 0, thirdParty: isThirdParty(r.url) });
      const b = map.get(host);
      b.count += 1;
      b.transferSize += r.transferSize || 0;
    }
    return [...map.values()].sort((a, b) => b.transferSize - a.transferSize).slice(0, 12);
  })();

  const report = {
    meta: {
      url: meta.url || meta.requestedUrl || '',
      requestedUrl: meta.requestedUrl || null,
      title: meta.title || '',
      capturedAt: meta.capturedAt || null,
      browser: meta.browser || null,
      emulation: meta.emulation || {},
      ignoreCache: meta.ignoreCache ?? null,
      targetId: meta.targetId || null,
      navError: meta.navError || null,
      timedOut: !!meta.timedOut,
    },
    score,
    grade,
    ratings,
    vitals: {
      ttfb: vit.ttfb, fcp: vit.fcp, lcp: vit.lcp, cls: vit.cls, tbt: vit.tbt,
      domInteractive: vit.domInteractive, dcl: vit.dcl, load: vit.load,
      lcpElement: vit.lcpElement, longTaskCount: vit.longTaskCount, longestTask: vit.longestTask,
    },
    summary: {
      critical: criticalCount,
      warning: warningCount,
      info: infoCount,
      bottlenecks,
    },
    findings,
    totals: {
      requests: reqs.length,
      transferSize: totalTransfer,
      decodedSize: totalDecoded,
      initialTransferSize: initialTransfer,
      js: { count: scripts.length, transferSize: jsTransfer, decodedSize: jsDecoded, initialCount: initialScripts.length, initialTransferSize: initialJsTransfer, initialDecodedSize: initialJsDecoded },
      css: { count: styles.length, transferSize: cssTransfer, initialTransferSize: initialCssTransfer },
      images: { count: images.length, transferSize: imageTransfer },
      fonts: { count: fonts.length, transferSize: sum(fonts, 'transferSize') },
      xhr: { count: xhrs.length, transferSize: sum(xhrs, 'transferSize') },
      thirdParty: { count: thirdPartyReqs.length, transferSize: thirdPartyTransfer },
      failed: failedReqs.length,
      consoleErrors: consoleErrors.length,
      exceptions: exceptions.length,
    },
    breakdown: { byType: breakdownByType, byDomain: breakdownByDomain },
    top: {
      largest: reqs.slice().sort(bySizeDesc('transferSize')).slice(0, 5).map(compactRequest),
      slowest: reqs.filter((r) => r.duration != null).slice().sort(byDurationDesc).slice(0, 5).map(compactRequest),
      longTasks: (page?.longtasks || []).slice().sort((a, b) => (b.duration || 0) - (a.duration || 0)).slice(0, 5).map((t) => ({ start: Math.round(t.start), duration: Math.round(t.duration) })),
    },
  };
  return report;
}
