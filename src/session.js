/**
 * PageSession: attaches to one browser tab through a flattened CDP session and records
 * network activity, console output, uncaught exceptions and performance signals.
 */
import { computeVitals } from './analyze.js';

export const OBSERVER_SCRIPT = `(() => {
  if (window.__devlens) return;
  var d = { lcp: null, cls: 0, shifts: [], longtasks: [], version: 1 };
  try { Object.defineProperty(window, '__devlens', { value: d, configurable: true }); } catch (e) { window.__devlens = d; }
  function describeEl(el) {
    if (!el || !el.tagName) return null;
    var s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    else if (typeof el.className === 'string' && el.className.trim()) { var c = el.className.trim().split(/\\s+/).slice(0, 2); if (c[0]) s += '.' + c.join('.'); }
    return s;
  }
  try {
    new PerformanceObserver(function (list) {
      var es = list.getEntries();
      for (var i = 0; i < es.length; i++) {
        var e = es[i];
        d.lcp = { startTime: e.startTime, renderTime: e.renderTime || 0, loadTime: e.loadTime || 0, size: e.size || 0, url: e.url || null, element: describeEl(e.element) };
      }
    }).observe({ type: 'largest-contentful-paint', buffered: true });
  } catch (e) {}
  try {
    new PerformanceObserver(function (list) {
      var es = list.getEntries();
      for (var i = 0; i < es.length; i++) {
        var e = es[i];
        if (e.hadRecentInput) continue;
        d.cls += e.value;
        d.shifts.push({ value: e.value, startTime: e.startTime, nodes: (e.sources || []).map(function (s) { return s.node ? describeEl(s.node) : null; }).filter(Boolean).slice(0, 3) });
      }
    }).observe({ type: 'layout-shift', buffered: true });
  } catch (e) {}
  try {
    new PerformanceObserver(function (list) {
      var es = list.getEntries();
      for (var i = 0; i < es.length; i++) { d.longtasks.push({ start: es[i].startTime, duration: es[i].duration }); }
    }).observe({ type: 'longtask', buffered: true });
  } catch (e) {}
})();`;

export const PAGE_DATA_SCRIPT = `(() => {
  var nav = null;
  var n = performance.getEntriesByType('navigation')[0];
  if (n) {
    var keys = ['startTime','fetchStart','domainLookupStart','domainLookupEnd','connectStart','connectEnd','secureConnectionStart','requestStart','responseStart','responseEnd','domInteractive','domContentLoadedEventStart','domContentLoadedEventEnd','loadEventStart','loadEventEnd','duration','transferSize','encodedBodySize','decodedBodySize','nextHopProtocol','redirectCount','activationStart','workerStart','firstInterimResponseStart'];
    nav = {};
    for (var i = 0; i < keys.length; i++) { var k = keys[i]; if (typeof n[k] === 'number') nav[k] = n[k]; }
  }
  var paints = {};
  var ps = performance.getEntriesByType('paint');
  for (var j = 0; j < ps.length; j++) paints[ps[j].name] = ps[j].startTime;
  var resources = [];
  var rs = performance.getEntriesByType('resource');
  for (var r = 0; r < rs.length; r++) {
    var e = rs[r];
    resources.push({ name: e.name, initiatorType: e.initiatorType || 'other', startTime: e.startTime, duration: e.duration, transferSize: e.transferSize || 0, encodedBodySize: e.encodedBodySize || 0, decodedBodySize: e.decodedBodySize || 0, renderBlockingStatus: e.renderBlockingStatus || null, nextHopProtocol: e.nextHopProtocol || null, deliveryType: e.deliveryType || null });
  }
  var d = window.__devlens || null;
  var lcp = d && d.lcp ? d.lcp : null;
  if (!lcp) {
    var lcps = performance.getEntriesByType('largest-contentful-paint');
    if (lcps.length) { var last = lcps[lcps.length - 1]; lcp = { startTime: last.startTime, renderTime: last.renderTime || 0, loadTime: last.loadTime || 0, size: last.size || 0, url: last.url || null, element: last.element && last.element.tagName ? last.element.tagName.toLowerCase() : null }; }
  }
  var mem = null;
  if (performance.memory) mem = { usedJSHeapSize: performance.memory.usedJSHeapSize, totalJSHeapSize: performance.memory.totalJSHeapSize };
  var lt = d && d.longtasks ? d.longtasks : [];
  return {
    url: location.href, title: document.title, readyState: document.readyState, timeOrigin: performance.timeOrigin,
    userAgent: navigator.userAgent,
    nav: nav, paints: paints,
    lcp: lcp, cls: d ? d.cls : null, shifts: d && d.shifts ? d.shifts : [], longtasks: lt,
    resources: resources, memory: mem, observer: !!d,
    viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
    dom: { nodes: document.getElementsByTagName('*').length, scripts: document.scripts.length, stylesheets: document.styleSheets.length }
  };
})()`;

const TYPE_MAP = {
  Document: 'document', Stylesheet: 'stylesheet', Image: 'image', Media: 'media', Font: 'font',
  Script: 'script', TextTrack: 'other', XHR: 'xhr', Fetch: 'fetch', Prefetch: 'other',
  EventSource: 'other', WebSocket: 'other', Manifest: 'other', SignedExchange: 'other', Ping: 'other',
  CSPViolationReport: 'other', Other: 'other',
};

const INITIATOR_TYPE_MAP = {
  script: 'script', css: 'stylesheet', link: 'stylesheet', img: 'image', image: 'image',
  fetch: 'fetch', xmlhttprequest: 'xhr', navigation: 'document', beacon: 'other', video: 'media',
  audio: 'media', iframe: 'document', input: 'other', body: 'other', other: 'other',
};

function normType(type) {
  return TYPE_MAP[type] || (type ? String(type).toLowerCase() : 'other');
}

function rtType(initiatorType) {
  return INITIATOR_TYPE_MAP[initiatorType] || 'other';
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function truncate(s, n) {
  s = String(s ?? '');
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function describeRemoteObject(obj) {
  if (!obj) return '';
  if (obj.type === 'string') return truncate(obj.value ?? '', 2000);
  if (obj.type === 'undefined') return 'undefined';
  if (obj.type === 'object' && obj.subtype === 'null') return 'null';
  if (obj.unserializableValue !== undefined) return String(obj.unserializableValue);
  if (obj.type !== 'object' && obj.type !== 'function' && obj.value !== undefined) {
    try { return typeof obj.value === 'object' ? JSON.stringify(obj.value) : String(obj.value); } catch { return String(obj.value); }
  }
  if (obj.subtype === 'error' && obj.description) return truncate(obj.description, 2000);
  if (obj.preview && Array.isArray(obj.preview.properties)) {
    const props = obj.preview.properties.slice(0, 12)
      .map((p) => `${p.name}: ${p.type === 'string' ? JSON.stringify(p.value) : (p.value ?? p.type)}`);
    const more = obj.preview.overflow ? ', …' : '';
    return truncate(`${obj.description || obj.className || 'Object'} { ${props.join(', ')}${more} }`, 1500);
  }
  return truncate(obj.description || obj.className || obj.type || 'unknown', 1500);
}

function formatConsoleArgs(args) {
  return truncate((args || []).map(describeRemoteObject).join(' '), 3000);
}

function formatFrames(stackTrace, max = 3) {
  const frames = stackTrace?.callFrames || [];
  return frames.slice(0, max).map((f) => ({
    functionName: f.functionName || '(anonymous)',
    url: f.url || null,
    line: typeof f.lineNumber === 'number' ? f.lineNumber + 1 : null,
    column: typeof f.columnNumber === 'number' ? f.columnNumber + 1 : null,
  }));
}

function describeInitiator(initiator) {
  if (!initiator) return { type: 'other' };
  const out = { type: initiator.type || 'other' };
  if (initiator.url) out.url = initiator.url;
  if (typeof initiator.lineNumber === 'number') out.line = initiator.lineNumber + 1;
  if (typeof initiator.columnNumber === 'number') out.column = initiator.columnNumber + 1;
  const frame = initiator.stack?.callFrames?.[0] || initiator.stack?.parent?.callFrames?.[0];
  if (frame) {
    if (!out.url && frame.url) out.url = frame.url;
    if (out.line == null && typeof frame.lineNumber === 'number') out.line = frame.lineNumber + 1;
    if (frame.functionName) out.functionName = frame.functionName;
  }
  if (initiator.requestId) out.requestId = initiator.requestId;
  return out;
}

const RESPONSE_HEADER_KEYS = ['content-type', 'content-encoding', 'cache-control', 'content-length', 'expires', 'etag', 'age', 'server', 'cross-origin-resource-policy', 'timing-allow-origin'];

function pickResponseHeaders(headers) {
  const out = {};
  if (!headers) return out;
  for (const [k, v] of Object.entries(headers)) {
    if (RESPONSE_HEADER_KEYS.includes(k.toLowerCase())) out[k.toLowerCase()] = truncate(String(v), 160);
  }
  return out;
}

function normalizeLevel(type) {
  if (type === 'warning' || type === 'warn') return 'warning';
  if (type === 'error' || type === 'assert') return 'error';
  if (type === 'debug' || type === 'trace' || type === 'verbose') return 'debug';
  if (type === 'info') return 'info';
  return 'log';
}

const RUNNING_TYPES = new Set(['xhr', 'fetch', 'document', 'script', 'stylesheet', 'image', 'font', 'media']);

export class PageSession {
  constructor(browser, targetId, sessionId) {
    this.browser = browser;
    this.cdp = browser.cdp;
    this.targetId = targetId;
    this.sessionId = sessionId;
    this.disposed = false;
    this._unsubs = [];
    this._injectScriptId = null;
    this.mainFrameId = null;
    this.emulation = {};
    this.resetRecording();
    this._listen();
  }

  send(method, params = {}, timeoutMs = 30000) {
    return this.cdp.send(method, params, this.sessionId, timeoutMs);
  }

  resetRecording() {
    this.requests = new Map(); // requestId -> raw record
    this.order = [];
    this.console = [];
    this.exceptions = [];
    this.logs = [];
    this.lifecycle = {};
    this.loadMono = null;
    this.dclMono = null;
    this.navError = null;
    this.navStartMono = null;
    this.navWallTime = null;
    this.navDocumentRequestId = null;
    this._inflight = new Map(); // requestId -> startMono
    this._lastMono = 0;
    this._lastEventAt = Date.now();
    this.ignoreCache = true;
    this.recordStartAt = Date.now();
    this.waitedMs = 0;
    this.timedOut = false;
    this.lastRequestedUrl = null;
  }

  _listen() {
    const mine = (fn) => (params, sessionId) => { if (sessionId === this.sessionId && !this.disposed) fn(params); };
    const on = (method, fn) => this._unsubs.push(this.cdp.on(method, mine(fn)));

    on('Network.requestWillBeSent', (p) => this._onRequest(p));
    on('Network.responseReceived', (p) => this._onResponse(p));
    on('Network.dataReceived', (p) => {
      const rec = this.requests.get(p.requestId);
      if (rec) {
        rec.bytesReceived = (rec.bytesReceived || 0) + (p.dataLength || 0);
        if (typeof p.timestamp === 'number') rec.lastEvtMono = p.timestamp;
      }
      this._touch(typeof p.timestamp === 'number' ? p.timestamp : undefined);
    });
    on('Network.loadingFinished', (p) => this._onFinished(p));
    on('Network.loadingFailed', (p) => this._onFailed(p));
    on('Network.requestServedFromCache', (p) => { const rec = this.requests.get(p.requestId); if (rec) rec.fromCache = true; });
    on('Network.resourceChangedPriority', (p) => { const rec = this.requests.get(p.requestId); if (rec) rec.priority = p.newPriority; });

    on('Runtime.consoleAPICalled', (p) => {
      const args = p.args || [];
      this.console.push({
        kind: 'console',
        level: normalizeLevel(p.type),
        type: p.type,
        text: formatConsoleArgs(args),
        rawTs: p.timestamp,
        stack: formatFrames(p.stackTrace, 2),
      });
      this._touch();
    });

    on('Runtime.exceptionThrown', (p) => {
      const details = p.exceptionDetails || {};
      const ex = details.exception || {};
      const description = ex.description || details.text || 'Uncaught exception';
      this.exceptions.push({
        kind: 'exception',
        level: 'error',
        text: truncate(description, 3000),
        message: truncate(String(description).split('\n')[0], 500),
        url: details.url || ex.fileName || null,
        line: typeof details.lineNumber === 'number' ? details.lineNumber + 1 : null,
        column: typeof details.columnNumber === 'number' ? details.columnNumber + 1 : null,
        rawTs: p.timestamp,
        stack: formatFrames(details.stackTrace, 5),
      });
      this._touch();
    });

    on('Log.entryAdded', (p) => {
      const e = p.entry || {};
      this.logs.push({
        kind: 'log',
        level: normalizeLevel(e.level),
        source: e.source || 'other',
        text: truncate(e.text || '', 2000),
        url: e.url || null,
        line: typeof e.lineNumber === 'number' ? e.lineNumber + 1 : null,
        rawTs: e.timestamp,
        networkRequestId: e.networkRequestId || null,
      });
      this._touch();
    });

    on('Page.lifecycleEvent', (p) => {
      if (!(p.name in this.lifecycle)) this.lifecycle[p.name] = p.timestamp;
      if (p.name === 'load' && this.loadMono == null) this.loadMono = p.timestamp;
      if (p.name === 'DOMContentLoaded' && this.dclMono == null) this.dclMono = p.timestamp;
      if (p.name === 'init' && this.mainFrameId == null) this.mainFrameId = p.frameId;
      this._touch(p.timestamp);
    });
    on('Page.loadEventFired', (p) => { if (this.loadMono == null) this.loadMono = p.timestamp; this._touch(p.timestamp); });
    on('Page.domContentEventFired', (p) => { if (this.dclMono == null) this.dclMono = p.timestamp; this._touch(p.timestamp); });
    on('Page.frameNavigated', (p) => {
      const frame = p.frame || {};
      if (frame.parentId) return;
      this.mainFrameId = frame.id || this.mainFrameId;
    });
    on('Inspector.targetCrashed', () => { this.navError = '页面渲染进程崩溃 (target crashed)'; });
  }

  _touch(mono) {
    this._lastEventAt = Date.now();
    if (typeof mono === 'number' && mono > this._lastMono) this._lastMono = mono;
  }

  _onRequest(p) {
    this._touch(p.timestamp);
    const { requestId, timestamp, wallTime, type, request, initiator, redirectResponse, frameId } = p;
    const url = String(request?.url || '');
    let rec = this.requests.get(requestId);
    if (rec && redirectResponse) {
      rec.redirects.push({ url: rec.url, status: redirectResponse.status });
      rec.status = null;
      return;
    }
    if (rec) return;
    if (url.startsWith('data:')) return;
    let t = normType(type);
    if (t === 'other') {
      if (url.startsWith('ws://') || url.startsWith('wss://')) t = 'websocket';
      else if (url.startsWith('blob:')) t = 'blob';
    }
    rec = {
      id: requestId, url, method: request?.method || 'GET', type: t,
      status: null, statusText: null, mimeType: null, protocol: null, remoteIPAddress: null,
      startMono: timestamp, endMono: null, ttfb: null,
      transferSize: null, transferSizeSoFar: null, decodedSize: null, bytesReceived: 0,
      fromCache: false, fromServiceWorker: false, finished: false, failed: false, canceled: false,
      errorText: null, blockedReason: null, priority: request?.initialPriority || null,
      initiator: describeInitiator(initiator), redirects: [], responseHeaders: {},
      hasPostData: !!request?.hasPostData, postDataSize: request?.postData ? request.postData.length : 0,
      frameId: frameId || null, renderBlocking: null, source: 'cdp',
      rawType: type || null,
    };
    this.requests.set(requestId, rec);
    this.order.push(requestId);
    if (this.navStartMono == null && t === 'document') {
      // The first document request is treated as the navigation start; sub-frame documents come later.
      this.navStartMono = timestamp;
      this.navWallTime = wallTime ?? null;
      this.navDocumentRequestId = requestId;
    }
    if (RUNNING_TYPES.has(t)) this._inflight.set(requestId, timestamp);
  }

  _onResponse(p) {
    this._touch(p.timestamp);
    const { requestId, timestamp, type, response } = p;
    const rec = this.requests.get(requestId);
    if (!rec || !response) return;
    const t = normType(type);
    if (t && t !== 'other') rec.type = t;
    else if (rec.type === 'other' && response.mimeType) {
      const mime = response.mimeType;
      rec.type = mime.includes('javascript') ? 'script' : mime.includes('css') ? 'stylesheet' : mime.startsWith('image/') ? 'image' : mime.startsWith('font/') || mime.includes('font') ? 'font' : mime.startsWith('text/html') ? 'document' : rec.type;
    }
    rec.status = response.status;
    rec.statusText = response.statusText || '';
    rec.mimeType = response.mimeType || null;
    rec.protocol = response.protocol || null;
    rec.remoteIPAddress = response.remoteIPAddress || null;
    rec.fromCache = !!(response.fromDiskCache || response.fromPrefetchCache);
    rec.fromServiceWorker = !!response.fromServiceWorker;
    if (typeof response.encodedDataLength === 'number') rec.transferSizeSoFar = response.encodedDataLength;
    rec.ttfb = Math.max(0, (timestamp - rec.startMono) * 1000);
    rec.lastEvtMono = timestamp;
    rec.responseHeaders = pickResponseHeaders(response.headers);
    if (response.securityDetails) rec.secure = true;
  }

  _onFinished(p) {
    this._touch(p.timestamp);
    const rec = this.requests.get(p.requestId);
    this._inflight.delete(p.requestId);
    if (!rec) return;
    rec.finished = true;
    rec.endMono = p.timestamp;
    rec.lastEvtMono = p.timestamp;
    if (typeof p.encodedDataLength === 'number') { rec.transferSize = p.encodedDataLength; }
    if (typeof p.decodedBodyLength === 'number') { rec.decodedSize = p.decodedBodyLength; }
  }

  _onFailed(p) {
    this._touch(p.timestamp);
    const rec = this.requests.get(p.requestId);
    this._inflight.delete(p.requestId);
    if (!rec) return;
    rec.failed = true;
    rec.endMono = p.timestamp;
    rec.lastEvtMono = p.timestamp;
    rec.errorText = p.errorText || 'failed';
    rec.blockedReason = p.blockedReason || (p.corsErrorStatus ? 'cors' : null);
    rec.canceled = !!p.canceled;
    if (rec.transferSize == null) rec.transferSize = rec.transferSizeSoFar ?? 0;
    if (rec.decodedSize == null) rec.decodedSize = 0;
  }

  async start() {
    await this.send('Page.enable');
    await this.send('Network.enable', { maxPostDataSize: 65536 });
    await this.send('Runtime.enable');
    await this.send('Log.enable');
    await this.send('Performance.enable', { timeDomain: 'timeTicks' });
    await this.send('Page.setLifecycleEventsEnabled', { enabled: true });
    await this._injectObserver();
  }

  async _injectObserver() {
    if (this._injectScriptId) return;
    try {
      const { identifier } = await this.send('Page.addScriptToEvaluateOnNewDocument', { source: OBSERVER_SCRIPT });
      this._injectScriptId = identifier || 'injected';
    } catch { /* observer is best-effort */ }
  }

  _activeInflight() {
    const now = this._lastMono || Infinity;
    let n = 0;
    for (const [, startMono] of this._inflight) {
      // Requests stuck for > 5s (long-polling, streaming) stop blocking "settled".
      if (now === Infinity || now - startMono < 5) n++;
    }
    return n;
  }

  async waitForSettle({ waitUntil = 'load', timeoutMs = 20000, settleMs = 800, idleMs = 500 } = {}) {
    const start = Date.now();
    const reached = () => {
      if (this.navError) return true;
      if (waitUntil === 'commit') return true;
      if (waitUntil === 'domcontentloaded') return this.dclMono != null;
      if (waitUntil === 'networkidle') return this.loadMono != null && this._activeInflight() === 0;
      return this.loadMono != null;
    };
    let doneAt = null;
    while (Date.now() - start < timeoutMs) {
      await new Promise((r) => setTimeout(r, 100));
      if (!doneAt && reached()) doneAt = Date.now();
      if (doneAt) {
        const now = Date.now();
        const quietFor = now - Math.max(doneAt, this._lastEventAt);
        if (quietFor >= idleMs && now - doneAt >= settleMs) {
          return { timedOut: false, waitedMs: now - start };
        }
      }
    }
    return { timedOut: true, waitedMs: Date.now() - start };
  }

  async navigate(url, { ignoreCache = true, waitUntil = 'load', timeoutMs = 20000, settleMs = 800, idleMs = 500 } = {}) {
    this.resetRecording();
    this.lastRequestedUrl = url;
    this.ignoreCache = !!ignoreCache;
    await this.send('Network.setCacheDisabled', { cacheDisabled: !!ignoreCache });
    const res = await this.send('Page.navigate', { url }, Math.max(30000, timeoutMs));
    if (res.errorText) {
      this.navError = res.errorText;
      this.waitedMs = 0;
      return this.collect();
    }
    const settled = await this.waitForSettle({ waitUntil, timeoutMs, settleMs, idleMs });
    this.timedOut = settled.timedOut;
    this.waitedMs = settled.waitedMs;
    return this.collect();
  }

  async reload({ ignoreCache = true, waitUntil = 'load', timeoutMs = 20000, settleMs = 800, idleMs = 500 } = {}) {
    this.resetRecording();
    this.ignoreCache = !!ignoreCache;
    await this.send('Network.setCacheDisabled', { cacheDisabled: !!ignoreCache });
    await this._injectObserver();
    await this.send('Page.reload', { ignoreCache: !!ignoreCache });
    const settled = await this.waitForSettle({ waitUntil, timeoutMs, settleMs, idleMs });
    this.timedOut = settled.timedOut;
    this.waitedMs = settled.waitedMs;
    return this.collect();
  }

  async evaluate(expression, { awaitPromise = true, returnByValue = true, timeoutMs = 15000 } = {}) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise, returnByValue, userGesture: true, timeout: timeoutMs }, timeoutMs + 2000);
    if (res.exceptionDetails) {
      const details = res.exceptionDetails;
      const text = details.exception?.description || details.text || 'evaluation failed';
      throw new Error(text);
    }
    return res.result?.value;
  }

  async evaluateJson(expression) {
    try {
      const res = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, 12000);
      if (res.exceptionDetails) return null;
      return res.result?.value ?? null;
    } catch {
      return null;
    }
  }

  async metrics() {
    try {
      const { metrics } = await this.send('Performance.getMetrics', {}, 5000);
      const raw = {};
      for (const m of metrics || []) raw[m.name] = m.value;
      return {
        scriptDurationMs: round1((raw.ScriptDuration || 0) * 1000),
        layoutDurationMs: round1((raw.LayoutDuration || 0) * 1000),
        recalcStyleDurationMs: round1((raw.RecalcStyleDuration || 0) * 1000),
        taskDurationMs: round1((raw.TaskDuration || 0) * 1000),
        jsHeapUsedBytes: raw.JSHeapUsedSize ?? null,
        jsHeapTotalBytes: raw.JSHeapTotalSize ?? null,
        nodes: raw.Nodes ?? null,
        jsEventListeners: raw.JSEventListeners ?? null,
        layoutCount: raw.LayoutCount ?? null,
        recalcStyleCount: raw.RecalcStyleCount ?? null,
      };
    } catch {
      return null;
    }
  }

  async emulate(spec = {}) {
    const next = { ...this.emulation, ...spec };
    if (spec.reset) {
      this.emulation = {};
      await this.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
      await this.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {});
      await this.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }).catch(() => {});
      return {};
    }
    if (spec.cpuRate != null) {
      const rate = Math.max(1, Math.min(20, Number(spec.cpuRate) || 1));
      await this.send('Emulation.setCPUThrottlingRate', { rate });
      next.cpuRate = rate;
    }
    if (spec.network != null) {
      const profiles = {
        slow3g: { latency: 400, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 },
        fast3g: { latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 },
        '4g': { latency: 40, downloadThroughput: (4 * 1024 * 1024) / 8, uploadThroughput: (3 * 1024 * 1024) / 8 },
        none: { latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
      };
      const profile = profiles[spec.network];
      if (!profile) throw new Error(`未知的网络预设 "${spec.network}"，可选: slow3g, fast3g, 4g, none`);
      await this.send('Network.emulateNetworkConditions', { offline: false, ...profile });
      next.network = spec.network;
      next.networkProfile = profile;
    }
    if (spec.viewport) {
      const v = spec.viewport;
      const width = Number(v.width) || 390;
      const height = Number(v.height) || 844;
      const deviceScaleFactor = Number(v.deviceScaleFactor) || 1;
      const mobile = v.mobile ?? false;
      await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile });
      if (mobile) await this.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }).catch(() => {});
      next.viewport = { width, height, deviceScaleFactor, mobile };
    }
    this.emulation = next;
    return next;
  }

  async screenshot({ fullPage = false, format = 'png' } = {}) {
    const params = { format, fromSurface: true };
    if (format === 'jpeg') params.quality = 80;
    if (fullPage) params.captureBeyondViewport = true;
    const { data } = await this.send('Page.captureScreenshot', params, 20000);
    return Buffer.from(data, 'base64');
  }

  _finalizeRequest(rec, rel) {
    const startTime = Math.max(0, rel(rec.startMono) ?? 0);
    let endMono = rec.endMono ?? rec.lastEvtMono ?? null;
    let pending = false;
    if (endMono == null && this._lastMono > rec.startMono) {
      endMono = this._lastMono;
      pending = true;
    }
    const endTime = endMono != null ? Math.max(startTime, rel(endMono) ?? startTime) : null;
    let transferSize = rec.transferSize;
    if (transferSize == null) transferSize = rec.transferSizeSoFar ?? rec.bytesReceived ?? 0;
    const decodedSize = rec.decodedSize;
    return {
      id: rec.id,
      url: rec.url,
      method: rec.method,
      type: rec.type,
      status: rec.status,
      statusText: rec.statusText,
      mimeType: rec.mimeType,
      protocol: rec.protocol,
      remoteAddress: rec.remoteIPAddress,
      startTime: round1(startTime),
      endTime: endTime != null ? round1(endTime) : null,
      duration: endTime != null ? round1(Math.max(0, endTime - startTime)) : null,
      ttfb: rec.ttfb != null ? round1(rec.ttfb) : null,
      transferSize: Math.max(0, Math.round(transferSize || 0)),
      decodedSize: decodedSize != null ? Math.max(0, Math.round(decodedSize)) : null,
      fromCache: rec.fromCache,
      fromServiceWorker: rec.fromServiceWorker,
      failed: rec.failed,
      canceled: rec.canceled,
      pending,
      errorText: rec.errorText || null,
      blockedReason: rec.blockedReason || null,
      priority: rec.priority || null,
      initiator: rec.initiator,
      redirects: rec.redirects,
      renderBlocking: rec.renderBlocking || null,
      responseHeaders: rec.responseHeaders,
      source: rec.source || 'cdp',
    };
  }

  _mergeResourceTiming(requests, rt) {
    if (!Array.isArray(rt) || rt.length === 0) return requests;
    const cdpByUrl = new Map();
    for (const r of requests) {
      if (r.source !== 'cdp') continue;
      const list = cdpByUrl.get(r.url) || [];
      list.push(r);
      cdpByUrl.set(r.url, list);
    }
    const synthesized = [];
    for (const e of rt) {
      if (!e || !e.name || e.name.startsWith('data:') || e.name.startsWith('blob:')) continue;
      const list = cdpByUrl.get(e.name);
      if (list && list.length) {
        // Pair with the closest unmatched CDP record for the same URL.
        let best = null;
        let bestIdx = -1;
        for (let i = 0; i < list.length; i++) {
          if (list[i]._rtMatched) continue;
          const diff = Math.abs((list[i].startTime ?? 0) - e.startTime);
          if (best == null || diff < best) { best = diff; bestIdx = i; }
        }
        if (bestIdx >= 0) {
          const rec = list[bestIdx];
          rec._rtMatched = true;
          if (!rec.renderBlocking && e.renderBlockingStatus) rec.renderBlocking = e.renderBlockingStatus;
          if ((rec.decodedSize == null || rec.decodedSize === 0) && e.decodedBodySize) rec.decodedSize = Math.round(e.decodedBodySize);
          if ((!rec.transferSize || rec.transferSize === 0) && e.transferSize) rec.transferSize = Math.round(e.transferSize);
          continue;
        }
      }
      const start = round1(Math.max(0, e.startTime || 0));
      const duration = round1(Math.max(0, e.duration || 0));
      synthesized.push({
        id: `rt-${synthesized.length + 1}`,
        url: e.name,
        method: 'GET',
        type: rtType(e.initiatorType),
        status: null,
        statusText: '',
        mimeType: null,
        protocol: e.nextHopProtocol || null,
        remoteAddress: null,
        startTime: start,
        endTime: round1(start + duration),
        duration,
        ttfb: null,
        transferSize: Math.max(0, Math.round(e.transferSize || 0)),
        decodedSize: Math.max(0, Math.round(e.decodedBodySize || e.encodedBodySize || 0)),
        fromCache: !e.transferSize && !!e.decodedBodySize,
        fromServiceWorker: false,
        failed: false,
        canceled: false,
        pending: false,
        errorText: null,
        blockedReason: null,
        priority: null,
        initiator: { type: e.initiatorType || 'other' },
        redirects: [],
        renderBlocking: e.renderBlockingStatus || null,
        responseHeaders: {},
        source: 'resource-timing',
      });
    }
    for (const r of requests) delete r._rtMatched;
    return [...requests, ...synthesized].sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0));
  }

  async collect(existingPageData) {
    const page = existingPageData !== undefined ? existingPageData : await this.evaluateJson(PAGE_DATA_SCRIPT);
    const metrics = await this.metrics();
    const timeOrigin = page?.timeOrigin ?? null;

    // Align CDP monotonic timestamps with the page's timeOrigin so that request times are
    // directly comparable to PerformanceNavigationTiming / paint / LCP numbers.
    let originMono = this.navStartMono;
    if (originMono != null && timeOrigin != null && this.navWallTime != null) {
      originMono = this.navStartMono - (this.navWallTime * 1000 - timeOrigin) / 1000;
    }
    const rel = (ts) => {
      if (ts == null) return null;
      if (originMono == null) return null;
      return (ts - originMono) * 1000;
    };
    // Console timestamps come in different time bases depending on the domain; sniff the magnitude.
    const relToPage = (rawTs) => {
      if (rawTs == null) return null;
      if (rawTs > 1e11) return timeOrigin != null ? Math.max(0, rawTs - timeOrigin) : null; // epoch ms
      if (rawTs > 1e9) return timeOrigin != null ? Math.max(0, rawTs * 1000 - timeOrigin) : null; // epoch seconds
      const ms = rel(rawTs);
      return ms != null ? Math.max(0, ms) : null;
    };

    let requests = this.order.map((id) => this._finalizeRequest(this.requests.get(id), rel)).filter(Boolean);
    requests = this._mergeResourceTiming(requests, page?.resources);

    const consoleMessages = this.console.map((c) => ({
      kind: 'console',
      level: c.level,
      type: c.type,
      text: c.text,
      time: round1(relToPage(c.rawTs) ?? 0),
      stack: c.stack,
      url: c.stack?.[0]?.url || null,
      line: c.stack?.[0]?.line ?? null,
      column: c.stack?.[0]?.column ?? null,
    }));
    const exceptions = this.exceptions.map((e) => ({
      kind: 'exception', level: 'error', text: e.text, message: e.message,
      time: round1(relToPage(e.rawTs) ?? 0), url: e.url, line: e.line, column: e.column, stack: e.stack,
    }));
    const logs = this.logs.map((l) => ({
      kind: 'log', level: l.level, source: l.source, text: l.text,
      time: round1(relToPage(l.rawTs) ?? 0), url: l.url, line: l.line,
      networkRequestId: l.networkRequestId,
    }));

    const snapshot = {
      version: 1,
      meta: {
        url: page?.url || '',
        requestedUrl: this.lastRequestedUrl || null,
        title: page?.title || '',
        capturedAt: new Date().toISOString(),
        browser: { name: this.browser.browserName, version: this.browser.browserVersion, port: this.browser.port },
        targetId: this.targetId,
        ignoreCache: this.ignoreCache,
        emulation: this.emulation,
        waitedMs: this.waitedMs,
        timedOut: this.timedOut,
        navError: this.navError,
        userAgent: page?.userAgent || null,
        observer: !!page?.observer,
      },
      page: page ? {
        readyState: page.readyState,
        nav: page.nav,
        paints: page.paints || {},
        lcp: page.lcp || null,
        cls: page.cls,
        shifts: page.shifts || [],
        longtasks: page.longtasks || [],
        memory: page.memory || null,
        viewport: page.viewport || null,
        dom: page.dom || null,
        observer: !!page.observer,
      } : null,
      metrics,
      requests,
      console: [...consoleMessages, ...exceptions, ...logs],
    };
    snapshot.vitals = computeVitals(snapshot);
    return snapshot;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const unsub of this._unsubs) { try { unsub(); } catch { /* ignore */ } }
    this._unsubs = [];
    if (this._injectScriptId) {
      this.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: this._injectScriptId }).catch(() => {});
    }
    this.browser.detach(this.sessionId).catch(() => {});
  }
}
