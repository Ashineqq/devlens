/**
 * DevLens facade: one object that owns the browser connection, the active page session,
 * snapshot capture, diagnosis and report generation. Used by both the MCP server and the CLI.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ensureBrowser } from './browser.js';
import { PageSession } from './session.js';
import { analyze, computeVitals } from './analyze.js';
import { buildHtmlReport } from './report.js';
import { reportsDir, updateState, readState, writeLastSnapshot, readLastSnapshot } from './paths.js';

const DEFAULTS = {
  ignoreCache: true,
  waitUntil: 'load',
  timeoutMs: 20000,
  settleMs: 800,
  idleMs: 500,
};

export class DevLens {
  constructor(options = {}) {
    this.options = options;
    this.browser = null;
    this.session = null;
    this.pendingEmulation = {};
    this.lastSnapshot = null;
  }

  async ensureBrowser() {
    if (this.browser && !this.browser.cdp.closed) return this.browser;
    const { browser } = await ensureBrowser({
      port: this.options.port,
      cdpUrl: this.options.cdpUrl,
      chrome: this.options.chrome,
      headless: this.options.headless,
      profileDir: this.options.profileDir,
      launchTimeoutMs: this.options.launchTimeoutMs,
    });
    this.browser = browser;
    browser.cdp.onClose(() => {
      if (this.browser === browser) this.browser = null;
    });
    return browser;
  }

  _disposeSession() {
    if (this.session) {
      try { this.session.dispose(); } catch { /* ignore */ }
      this.session = null;
    }
  }

  async _targetAlive(targetId) {
    try {
      const pages = await this.browser.pages();
      return pages.some((p) => p.targetId === targetId);
    } catch {
      return false;
    }
  }

  /** Attach a fresh PageSession to an existing target. Returns null when attaching fails. */
  async _attachSession(browser, targetId) {
    let sessionId;
    try {
      sessionId = await browser.attach(targetId);
    } catch {
      return null;
    }
    const session = new PageSession(browser, targetId, sessionId);
    try {
      await session.start();
    } catch {
      session.dispose();
      return null;
    }
    return session;
  }

  /** Make sure a session exists for the last captured tab (no navigation). Returns true when ready. */
  async _attachLastIfNeeded() {
    if (this.session && !this.session.disposed) return true;
    const targetId = this.lastSnapshot?.meta?.targetId || readState().lastTargetId;
    if (!targetId) return false;
    const browser = await this.ensureBrowser();
    if (!(await this._targetAlive(targetId))) return false;
    this._disposeSession();
    const session = await this._attachSession(browser, targetId);
    if (!session) return false;
    this.session = session;
    return true;
  }

  async _ensureSession({ newTab = false } = {}) {
    const browser = await this.ensureBrowser();
    if (this.session && !this.session.disposed && !newTab) {
      if (await this._targetAlive(this.session.targetId)) return this.session;
    }
    this._disposeSession();
    // Reuse the tab captured last time (across CLI invocations / MCP calls) instead of piling up tabs.
    if (!newTab) {
      const lastTargetId = this.lastSnapshot?.meta?.targetId || readState().lastTargetId;
      if (lastTargetId && (await this._targetAlive(lastTargetId))) {
        const reused = await this._attachSession(browser, lastTargetId);
        if (reused) {
          this.session = reused;
          if (Object.keys(this.pendingEmulation).length) await reused.emulate(this.pendingEmulation).catch(() => {});
          return reused;
        }
      }
    }
    const targetId = await browser.newTarget('about:blank');
    const sessionId = await browser.attach(targetId);
    const session = new PageSession(browser, targetId, sessionId);
    try {
      await session.start();
    } catch (err) {
      session.dispose();
      throw err;
    }
    this.session = session;
    if (Object.keys(this.pendingEmulation).length) {
      await session.emulate(this.pendingEmulation).catch(() => {});
    }
    return session;
  }

  async _afterCapture(snapshot) {
    this.lastSnapshot = snapshot;
    writeLastSnapshot(snapshot);
    updateState({
      lastTargetId: snapshot.meta.targetId || null,
      lastUrl: snapshot.meta.url || snapshot.meta.requestedUrl || null,
      lastCapturedAt: snapshot.meta.capturedAt || null,
      lastScore: null,
    });
    return snapshot;
  }

  _navOpts(opts = {}) {
    return {
      ignoreCache: opts.ignoreCache ?? DEFAULTS.ignoreCache,
      waitUntil: opts.waitUntil || DEFAULTS.waitUntil,
      timeoutMs: Number.isFinite(Number(opts.timeoutMs)) ? Number(opts.timeoutMs) : DEFAULTS.timeoutMs,
      settleMs: Number.isFinite(Number(opts.settleMs)) ? Number(opts.settleMs) : DEFAULTS.settleMs,
      idleMs: Number.isFinite(Number(opts.idleMs)) ? Number(opts.idleMs) : DEFAULTS.idleMs,
    };
  }

  /** Open a URL in the controlled tab, record the page load, and return a snapshot. */
  async open(url, opts = {}) {
    if (!url) throw new Error('open 需要提供 url');
    const session = await this._ensureSession({ newTab: !!opts.newTab });
    const emulation = { ...this.pendingEmulation, ...(opts.emulate || {}) };
    if (Object.keys(emulation).length) await session.emulate(emulation);
    let snapshot;
    try {
      snapshot = await session.navigate(url, this._navOpts(opts));
    } catch (err) {
      if (/closed|No session|Target|not found/i.test(err.message || '')) this._disposeSession();
      throw err;
    }
    return this._afterCapture(snapshot);
  }

  /** Reload the current tab and record again. Falls back to the last captured tab when needed. */
  async reload(opts = {}) {
    if (!this.session || this.session.disposed) {
      const lastTargetId = this.lastSnapshot?.meta?.targetId || readState().lastTargetId;
      if (lastTargetId) return this.attach({ targetId: lastTargetId, reload: true, ignoreCache: opts.ignoreCache, waitUntil: opts.waitUntil, timeoutMs: opts.timeoutMs, settleMs: opts.settleMs, idleMs: opts.idleMs });
      throw new Error('当前没有活动页面，请先调用 open_page');
    }
    const snapshot = await this.session.reload(this._navOpts(opts));
    return this._afterCapture(snapshot);
  }

  /** Attach to an existing tab (optionally reload it to record a full page load). */
  async attach(opts = {}) {
    const browser = await this.ensureBrowser();
    const pages = await browser.pages();
    if (!pages.length) throw new Error('浏览器里没有可附加的页面');
    let page = null;
    if (opts.targetId) {
      page = pages.find((p) => p.targetId === opts.targetId);
      if (!page) throw new Error(`找不到 targetId=${opts.targetId} 的页面。可用 list_pages 查看。`);
    } else if (opts.urlContains) {
      const q = String(opts.urlContains).toLowerCase();
      const matches = pages.filter((p) => `${p.url} ${p.title}`.toLowerCase().includes(q));
      if (!matches.length) throw new Error(`没有 URL/标题包含 "${opts.urlContains}" 的页面。当前页面:\n${pages.map((p) => `- ${p.targetId} ${p.title} — ${p.url}`).join('\n')}`);
      if (matches.length > 1) throw new Error(`匹配到 ${matches.length} 个页面，请用 targetId 指定其中之一:\n${matches.map((p) => `- ${p.targetId} ${p.title} — ${p.url}`).join('\n')}`);
      page = matches[0];
    } else {
      const preferred = pages.filter((p) => !p.url.startsWith('about:') && !p.url.startsWith('chrome://') && !p.url.startsWith('devtools://'));
      page = preferred[0] || pages[0];
    }

    this._disposeSession();
    const sessionId = await browser.attach(page.targetId);
    const session = new PageSession(browser, page.targetId, sessionId);
    try {
      await session.start();
    } catch (err) {
      session.dispose();
      throw err;
    }
    this.session = session;
    const reload = opts.reload !== false;
    let snapshot;
    if (reload) {
      snapshot = await session.reload(this._navOpts(opts));
    } else {
      snapshot = await session.collect();
      snapshot.meta.timedOut = false;
    }
    snapshot.meta.attached = true;
    return this._afterCapture(snapshot);
  }

  /** Capture a fresh snapshot of the current page (re-reads live performance data). */
  async collect() {
    if (!this.session || this.session.disposed) throw new Error('当前没有活动页面，请先 open_page 或 attach_page');
    const snapshot = await this.session.collect();
    return this._afterCapture(snapshot);
  }

  /** Fresh snapshot when a session exists, otherwise the last saved snapshot (CLI usage). */
  async currentSnapshot() {
    if (this.session && !this.session.disposed) {
      try { return await this.collect(); } catch { /* fall back to last saved */ }
    }
    if (this.lastSnapshot) return this.lastSnapshot;
    const last = readLastSnapshot();
    if (last) { this.lastSnapshot = last; return last; }
    throw new Error('还没有采集数据：请先 open_page(url) 或 attach_page()');
  }

  async analyze(opts = {}) {
    let snapshot;
    if (opts.snapshot) snapshot = opts.snapshot;
    else if (opts.fresh === false) snapshot = this.lastSnapshot || readLastSnapshot() || await this.currentSnapshot();
    else snapshot = await this.currentSnapshot();
    const report = analyze(snapshot);
    return { snapshot, report };
  }

  async evaluate(expression, opts = {}) {
    if (!this.session || this.session.disposed) {
      const ok = await this._attachLastIfNeeded();
      if (!ok) throw new Error('当前没有活动页面，请先 open_page 或 attach_page');
    }
    return this.session.evaluate(expression, opts);
  }

  async pages() {
    const browser = await this.ensureBrowser();
    const pages = await browser.pages();
    return pages.map((p) => ({ ...p, current: !!this.session && this.session.targetId === p.targetId }));
  }

  async screenshot({ path: outPath = null, fullPage = false } = {}) {
    if (!this.session || this.session.disposed) {
      const ok = await this._attachLastIfNeeded();
      if (!ok) throw new Error('当前没有活动页面，请先 open_page 或 attach_page');
    }
    const buffer = await this.session.screenshot({ fullPage });
    let savedPath = null;
    if (outPath) {
      savedPath = path.resolve(outPath);
      fs.mkdirSync(path.dirname(savedPath), { recursive: true });
      fs.writeFileSync(savedPath, buffer);
    }
    return { buffer, path: savedPath, bytes: buffer.length };
  }

  async emulate(spec = {}) {
    if (spec.reset) {
      this.pendingEmulation = {};
      if (this.session && !this.session.disposed) await this.session.emulate({ reset: true });
      return {};
    }
    const next = { ...this.pendingEmulation, ...spec };
    if (this.session && !this.session.disposed) {
      const applied = await this.session.emulate(spec);
      this.pendingEmulation = { ...applied };
      return applied;
    }
    this.pendingEmulation = next;
    return next;
  }

  async report({ path: outPath = null, snapshot = null, report = null } = {}) {
    const snap = snapshot || await this.currentSnapshot();
    const rep = report || analyze(snap);
    const html = buildHtmlReport(snap, rep);
    const target = outPath ? path.resolve(outPath) : path.join(reportsDir(), `report-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.html`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, html);
    return { path: target, bytes: Buffer.byteLength(html), report: rep };
  }

  async close({ all = false } = {}) {
    if (all) {
      if (this.session) this._disposeSession();
      const browser = this.browser || await this.ensureBrowser().catch(() => null);
      if (browser) await browser.closeBrowser();
      this.browser = null;
      updateState({ baseUrl: null, port: null, pid: null, lastTargetId: null });
      return { closed: 'browser' };
    }
    if (this.session) {
      const targetId = this.session.targetId;
      const browser = this.browser;
      this._disposeSession();
      if (browser) await browser.closeTarget(targetId);
      return { closed: 'tab', targetId };
    }
    return { closed: 'nothing' };
  }

  /** Release the active tab and close the CDP connection (the browser process keeps running). */
  async dispose() {
    this._disposeSession();
    if (this.browser) {
      await new Promise((r) => setTimeout(r, 60));
      try { this.browser.cdp.close(); } catch { /* ignore */ }
      this.browser = null;
    }
  }
}

export { analyze, computeVitals };
export { PageSession } from './session.js';
export { ensureBrowser, findChrome } from './browser.js';
export * from './format.js';
export { buildHtmlReport } from './report.js';
