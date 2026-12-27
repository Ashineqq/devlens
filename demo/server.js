/**
 * DevLens demo site — zero dependencies.
 *
 *   /       Slow first screen: big blocking JS bundle, uncompressed script, late hero
 *           image, slow + failing APIs, console errors, an uncaught exception and a
 *           late-inserted banner that causes layout shift.
 *   /fast   Optimized variant: inline critical CSS, tiny JS, no errors, fast API.
 *
 * Run:  node demo/server.js   (PORT env, default 4173)
 */
import http from 'node:http';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
function token(rand, n) {
  let s = '';
  for (let i = 0; i < n; i++) s += ALPHABET[Math.floor(rand() * ALPHABET.length)];
  return s;
}

function makeVendorJs(bytes = 380 * 1024) {
  const rand = mulberry32(20240607);
  const parts = ['/* DevLens demo vendor bundle — generated padding to simulate a heavy dependency */\n(function(){var V=[];window.__demoVendor=V;\n'];
  let size = parts[0].length;
  let i = 0;
  while (size < bytes) {
    const line = `V.push("${token(rand, 40)}");/*${token(rand, 12)}*/\n`;
    parts.push(line);
    size += line.length;
    i++;
  }
  parts.push('})();\n');
  return parts.join('');
}

function makeAppJs() {
  const core = `(function () {
  'use strict';
  window.__demo = { log: [] };
  function padCpu(ms) {
    var end = performance.now() + ms, acc = 0;
    while (performance.now() < end) { acc += Math.sqrt(acc + 1) % 7; }
    return acc;
  }

  // 同步重计算：阻塞主线程约 420ms（模拟首屏脚本里的重初始化逻辑）
  padCpu(420);

  function renderList(el, items) {
    var html = '';
    for (var i = 0; i < items.length; i++) {
      html += '<article class="p-card"><div class="thumb" style="background:' + items[i].color + '"></div><h3>' + items[i].name + '</h3><p>¥' + items[i].price + '</p></article>';
    }
    el.innerHTML = html;
  }

  document.addEventListener('DOMContentLoaded', function () {
    var productEl = document.getElementById('product-list');
    fetch('/api/product')
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (data) { renderList(productEl, data.items); })
      .catch(function (err) { console.error('商品列表加载失败:', err); });

    var recEl = document.getElementById('recommend-list');
    fetch('/api/recommendations')
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (data) { renderList(recEl, data.items); })
      .catch(function (err) { console.warn('推荐模块降级:', err.message); });

    fetch('/api/ads')
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function () { console.log('ads loaded'); })
      .catch(function (err) { console.error('Recommendation widget failed to initialize:', err); });

    // 第二个长任务（模拟图片解码/埋点初始化）
    setTimeout(function () { padCpu(180); }, 250);

    // 延迟插入促销横幅：没有预留空间，导致首屏布局偏移
    setTimeout(function () {
      var main = document.getElementById('main');
      var banner = document.createElement('div');
      banner.className = 'promo-banner';
      banner.innerHTML = '<strong>限时特惠</strong> 全场满 300 减 50，仅限今日！';
      main.insertBefore(banner, main.firstChild);
      console.warn('Deprecated API: legacy.banner.mount() is deprecated, use banner.mountAsync() instead');
    }, 1200);

    // 未捕获异常：cartStore 未定义
    setTimeout(function () {
      window.cartStore.track('view');
    }, 700);
  });
})();`;
  const rand = mulberry32(777);
  const parts = ['/* DevLens demo app bundle — includes generated padding */\n', core, '\n/* padding\n'];
  let size = core.length;
  while (size < 56 * 1024) {
    const line = `${token(rand, 80)}${token(rand, 40)}\n`;
    parts.push(line);
    size += line.length;
  }
  parts.push('*/\n');
  return parts.join('');
}

function makeCss() {
  const base = `*{box-sizing:border-box}
body{margin:0;font:15px/1.6 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#1f2937;background:#f8fafc}
.topbar{height:56px;display:flex;align-items:center;justify-content:space-between;padding:0 28px;background:#0f172a;color:#fff}
.topbar .logo{font-weight:700;font-size:18px;letter-spacing:.02em}
.topbar nav a{color:#cbd5e1;text-decoration:none;margin-left:20px;font-size:14px}
main{max-width:1180px;margin:0 auto;padding:24px 20px 60px}
.hero{background:#fff;border-radius:16px;padding:24px;text-align:center;box-shadow:0 1px 3px rgba(15,23,42,.08)}
.hero img{display:block;width:100%;max-width:1200px;height:auto;border-radius:12px;margin:0 auto 16px}
.hero h1{font-size:30px;margin:0 0 6px}
.hero p{color:#64748b;margin:0}
section{margin-top:28px}
section h2{font-size:20px;margin:0 0 14px}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:16px;min-height:180px}
.p-card{background:#fff;border-radius:12px;padding:12px;box-shadow:0 1px 3px rgba(15,23,42,.08)}
.p-card .thumb{height:120px;border-radius:8px;margin-bottom:10px}
.p-card h3{font-size:15px;margin:0 0 6px}
.p-card p{margin:0;color:#dc2626;font-weight:650}
.promo-banner{background:linear-gradient(90deg,#f97316,#ef4444);color:#fff;border-radius:12px;min-height:300px;display:flex;align-items:center;justify-content:center;text-align:center;padding:24px;margin-bottom:24px;font-size:26px}
.empty{color:#94a3b8;padding:24px;text-align:center;background:#fff;border-radius:12px}
footer{text-align:center;color:#94a3b8;font-size:13px;padding:20px 0 40px}
@media (max-width:800px){.grid{grid-template-columns:repeat(2,1fr)}}`;
  const rand = mulberry32(4242);
  const parts = [base, '\n/* generated utility classes */\n'];
  let size = base.length;
  while (size < 92 * 1024) {
    const cls = token(rand, 6);
    const prop = ['color', 'background', 'border-color', 'outline-color', 'fill'][Math.floor(rand() * 5)];
    const val = '#' + token(rand, 6).replace(/[^0-9a-fA-F]/g, 'a').slice(0, 6).padEnd(6, '0');
    const line = `.u-${cls}{${prop}:${val}}\n`;
    parts.push(line);
    size += line.length;
  }
  return parts.join('');
}

function makeHeroSvg() {
  const rand = mulberry32(9001);
  const pad = [];
  for (let i = 0; i < 3600; i++) pad.push(`<!--${token(rand, 68)}-->`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="520" viewBox="0 0 1200 520">
<defs>
<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4f46e5"/><stop offset="0.55" stop-color="#7c3aed"/><stop offset="1" stop-color="#db2777"/></linearGradient>
</defs>
<rect width="1200" height="520" fill="url(#g)"/>
<circle cx="980" cy="110" r="150" fill="rgba(255,255,255,0.12)"/>
<circle cx="180" cy="430" r="190" fill="rgba(255,255,255,0.08)"/>
<text x="600" y="255" text-anchor="middle" font-family="Arial, sans-serif" font-size="82" font-weight="700" fill="#ffffff">SUMMER SALE</text>
<text x="600" y="320" text-anchor="middle" font-family="Arial, sans-serif" font-size="30" fill="rgba(255,255,255,0.85)">Up to 50% OFF · New Arrivals 2026</text>
${pad.join('\n')}
</svg>`;
}

const HERO_SMALL_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" rx="20" fill="#4f46e5"/><text x="48" y="60" text-anchor="middle" font-family="Arial" font-size="34" font-weight="700" fill="#fff">S</text></svg>`;

const PRODUCTS = [
  { name: '轻量防晒外套', price: 199, color: '#a5b4fc' },
  { name: '冰丝速干 T 恤', price: 89, color: '#67e8f9' },
  { name: '透气跑步鞋', price: 329, color: '#fca5a5' },
  { name: '便携冷萃杯', price: 59, color: '#86efac' },
  { name: '海风草编包', price: 149, color: '#fcd34d' },
  { name: '夏日香氛喷雾', price: 79, color: '#f0abfc' },
  { name: '轻薄遮阳帽', price: 69, color: '#93c5fd' },
  { name: '纯棉沙滩巾', price: 99, color: '#fdba74' },
];

function htmlSlow() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DevLens 演示商城 — 慢速首屏</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/static/main.css">
<script src="/static/vendor.js"></script>
<script src="/static/app.js" defer></script>
</head>
<body>
<header class="topbar"><div class="logo">DevLens Shop</div><nav><a href="/">首页</a><a href="/fast">优化版</a></nav></header>
<main id="main">
  <section class="hero">
    <img id="hero-img" src="/img/hero.svg" width="1200" height="520" alt="夏季新品">
    <h1>夏季新品上市</h1>
    <p>轻盈透气的新一季单品，陪你度过整个夏天。</p>
  </section>
  <section class="products">
    <h2>为你推荐</h2>
    <div id="product-list" class="grid"><div class="empty">加载中…</div></div>
  </section>
  <section class="recommend">
    <h2>猜你喜欢</h2>
    <div id="recommend-list" class="grid"><div class="empty">加载中…</div></div>
  </section>
  <img src="/img/missing.png" width="1" height="1" alt="">
</main>
<footer>DevLens demo · 故意做得慢的首屏，用来演示性能诊断</footer>
</body>
</html>`;
}

function productCards(items) {
  return items.map((p) => `<article class="p-card"><div class="thumb" style="background:${p.color}"></div><h3>${p.name}</h3><p>¥${p.price}</p></article>`).join('');
}

function htmlFast() {
  const first = PRODUCTS.slice(0, 4);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DevLens 演示商城 — 优化后首屏</title>
<link rel="icon" href="data:,">
<style>
*{box-sizing:border-box}body{margin:0;font:15px/1.6 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#1f2937;background:#f8fafc}
.topbar{height:56px;display:flex;align-items:center;justify-content:space-between;padding:0 28px;background:#0f172a;color:#fff}
.topbar .logo{font-weight:700;font-size:18px}.topbar nav a{color:#cbd5e1;text-decoration:none;margin-left:20px;font-size:14px}
main{max-width:1180px;margin:0 auto;padding:24px 20px 60px}
.hero{display:flex;align-items:center;gap:18px;background:#fff;border-radius:16px;padding:22px 24px;box-shadow:0 1px 3px rgba(15,23,42,.08)}
.hero img{border-radius:14px}.hero h1{font-size:28px;margin:0 0 4px}.hero p{color:#64748b;margin:0}
section{margin-top:24px}section h2{font-size:20px;margin:0 0 14px}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:16px}
.p-card{background:#fff;border-radius:12px;padding:12px;box-shadow:0 1px 3px rgba(15,23,42,.08)}
.p-card .thumb{height:100px;border-radius:8px;margin-bottom:10px}
.p-card h3{font-size:15px;margin:0 0 6px}.p-card p{margin:0;color:#dc2626;font-weight:650}
footer{text-align:center;color:#94a3b8;font-size:13px;padding:20px 0 40px}
@media (max-width:800px){.grid{grid-template-columns:repeat(2,1fr)}}
</style>
</head>
<body>
<header class="topbar"><div class="logo">DevLens Shop</div><nav><a href="/">慢速版</a><a href="/fast">优化版</a></nav></header>
<main id="main">
  <section class="hero">
    <img src="/img/hero-small.svg" width="96" height="96" alt="">
    <div><h1>夏季新品上市</h1><p>轻盈透气的新一季单品，陪你度过整个夏天。</p></div>
  </section>
  <section class="products">
    <h2>为你推荐</h2>
    <div id="product-list" class="grid">${productCards(first)}</div>
  </section>
</main>
<footer>DevLens demo · 优化后的首屏：内联关键 CSS、小体积 JS、无报错</footer>
<script>
fetch('/api/product-fast').then(function (r) { return r.json(); }).then(function (data) {
  var el = document.getElementById('product-list');
  if (el && data.items && data.items.length) {
    el.innerHTML = data.items.map(function (p) { return '<article class="p-card"><div class="thumb" style="background:' + p.color + '"></div><h3>' + p.name + '</h3><p>¥' + p.price + '</p></article>'; }).join('');
  }
}).catch(function () {});
</script>
</body>
</html>`;
}

export function createDemoServer() {
  const vendorJs = makeVendorJs();
  const appJs = makeAppJs();
  const css = makeCss();
  const heroSvg = makeHeroSvg();
  const slowHtml = htmlSlow();
  const fastHtml = htmlFast();

  const routeTable = (() => {
    const r = new Map();
    const add = (path, opts) => {
      const body = opts.body;
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
      const gzip = opts.gzip ? zlib.gzipSync(buf) : null;
      r.set(path, { ...opts, buf, gzip });
    };
    add('/', { status: 200, type: 'text/html; charset=utf-8', body: slowHtml, gzip: true, delay: 900, cache: 'no-cache' });
    add('/fast', { status: 200, type: 'text/html; charset=utf-8', body: fastHtml, gzip: true, delay: 0, cache: 'no-cache' });
    add('/static/main.css', { status: 200, type: 'text/css; charset=utf-8', body: css, gzip: true, delay: 250, cache: 'public, max-age=31536000, immutable' });
    add('/static/vendor.js', { status: 200, type: 'application/javascript; charset=utf-8', body: vendorJs, gzip: true, delay: 300, cache: 'public, max-age=31536000, immutable' });
    // Deliberately uncompressed to demo the "missing compression" finding.
    add('/static/app.js', { status: 200, type: 'application/javascript; charset=utf-8', body: appJs, gzip: false, delay: 60, cache: 'public, max-age=31536000, immutable' });
    add('/img/hero.svg', { status: 200, type: 'image/svg+xml', body: heroSvg, gzip: false, delay: 2000, cache: 'public, max-age=31536000, immutable' });
    add('/img/hero-small.svg', { status: 200, type: 'image/svg+xml', body: HERO_SMALL_SVG, gzip: false, delay: 0, cache: 'public, max-age=31536000, immutable' });
    add('/img/missing.png', { status: 404, type: 'text/plain; charset=utf-8', body: 'not found', gzip: false, delay: 0, cache: 'no-store' });
    add('/api/product', { status: 200, type: 'application/json; charset=utf-8', body: { items: PRODUCTS }, gzip: true, delay: 300, cache: 'no-store' });
    add('/api/recommendations', { status: 200, type: 'application/json; charset=utf-8', body: { items: PRODUCTS.slice(4) }, gzip: true, delay: 1200, cache: 'no-store' });
    add('/api/ads', { status: 500, type: 'application/json; charset=utf-8', body: { error: 'ads service unavailable' }, gzip: false, delay: 80, cache: 'no-store' });
    add('/api/product-fast', { status: 200, type: 'application/json; charset=utf-8', body: { items: PRODUCTS.slice(0, 4) }, gzip: true, delay: 30, cache: 'no-store' });
    return r;
  })();

  return http.createServer((req, res) => {
    let pathname = '/';
    try { pathname = new URL(req.url, 'http://localhost').pathname; } catch { /* default */ }
    if (pathname === '/__health') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
      return;
    }
    const route = routeTable.get(pathname);
    if (!route) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const send = () => {
      if (res.writableEnded || res.destroyed) return;
      const useGzip = !!route.gzip && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
      const payload = useGzip ? route.gzip : route.buf;
      const headers = {
        'content-type': route.type,
        'content-length': payload.length,
        'cache-control': route.cache || 'no-store',
        'x-content-type-options': 'nosniff',
      };
      if (useGzip) headers['content-encoding'] = 'gzip';
      res.writeHead(route.status || 200, headers);
      res.end(payload);
    };
    if (route.delay > 0) setTimeout(send, route.delay);
    else send();
  });
}

const isMain = (() => {
  try { return process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]; } catch { return false; }
})();

if (isMain) {
  const port = Number(process.env.PORT) || 4173;
  const server = createDemoServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`DevLens demo site listening on http://127.0.0.1:${port}`);
    console.log(`  slow page:  http://127.0.0.1:${port}/`);
    console.log(`  fast page:  http://127.0.0.1:${port}/fast`);
  });
}
