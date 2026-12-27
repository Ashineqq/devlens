import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { CdpConnection } from './cdp.js';
import { ensureDir, profileDir, readState, updateState, writeJson, statePath } from './paths.js';

const DEFAULT_PORT = 9222;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Locate a Chromium-based browser executable. */
export function findChrome() {
  const candidates = [];
  if (process.env.DEVLENS_CHROME) candidates.push(process.env.DEVLENS_CHROME);
  if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
    for (const root of roots) {
      candidates.push(path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      candidates.push(path.join(root, 'Chromium', 'Application', 'chrome.exe'));
      candidates.push(path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    candidates.push('/Applications/Chromium.app/Contents/MacOS/Chromium');
    candidates.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  } else {
    for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge']) {
      for (const dir of (process.env.PATH || '').split(path.delimiter)) {
        if (dir) candidates.push(path.join(dir, name));
      }
    }
  }
  for (const c of candidates) {
    try { if (fs.statSync(c).isFile()) return c; } catch { /* keep looking */ }
  }
  return null;
}

function baseUrlOf(port) {
  return `http://127.0.0.1:${port}`;
}

/** Returns /json/version payload if a CDP endpoint answers, otherwise null. */
export async function probeCdp(baseUrl, timeoutMs = 1500) {
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/json/version`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const info = await res.json();
    if (!info.webSocketDebuggerUrl) return null;
    return info;
  } catch {
    return null;
  }
}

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

export class Browser {
  constructor(cdp, { port, version, launched = false, exe = null }) {
    this.cdp = cdp;
    this.port = port;
    this.version = version;
    this.launched = launched;
    this.exe = exe;
    this._targetListeners = new Set();
    cdp.on('Target.targetDestroyed', ({ targetId }) => this._notify({ type: 'destroyed', targetId }));
    cdp.on('Target.targetInfoChanged', ({ targetInfo }) => this._notify({ type: 'changed', targetInfo }));
    cdp.on('Target.targetCreated', ({ targetInfo }) => this._notify({ type: 'created', targetInfo }));
  }

  _notify(ev) {
    for (const fn of [...this._targetListeners]) { try { fn(ev); } catch { /* ignore */ } }
  }

  onTargetEvent(fn) {
    this._targetListeners.add(fn);
    return () => this._targetListeners.delete(fn);
  }

  get browserName() {
    const ua = String(this.version?.Browser || this.version?.['User-Agent'] || '');
    if (/Edg\//.test(ua)) return 'Edge';
    if (/Chrome\//.test(ua)) return 'Chrome';
    if (/Chromium\//.test(ua)) return 'Chromium';
    return ua.split('/')[0] || 'Chromium';
  }

  get browserVersion() {
    const ua = String(this.version?.Browser || this.version?.['User-Agent'] || '');
    const m = ua.match(/(?:Chrome|Chromium|Edg)\/([\d.]+)/);
    return m ? m[1] : 'unknown';
  }

  /** List page targets (tabs). */
  async pages() {
    const { targetInfos } = await this.cdp.send('Target.getTargets');
    return targetInfos
      .filter((t) => t.type === 'page' && !t.url.startsWith('devtools://'))
      .map((t) => ({ targetId: t.targetId, title: t.title, url: t.url, attached: t.attached, openerId: t.openerId || null }));
  }

  async newTarget(url = 'about:blank') {
    const { targetId } = await this.cdp.send('Target.createTarget', { url });
    return targetId;
  }

  async attach(targetId) {
    const { sessionId } = await this.cdp.send('Target.attachToTarget', { targetId, flatten: true });
    return sessionId;
  }

  async detach(sessionId) {
    try { await this.cdp.send('Target.detachFromTarget', { sessionId }); } catch { /* already gone */ }
  }

  async activateTarget(targetId) {
    await this.cdp.send('Target.activateTarget', { targetId });
  }

  async closeTarget(targetId) {
    try { return await this.cdp.send('Target.closeTarget', { targetId }); } catch { return { success: false }; }
  }

  /** Close the whole browser process (only meaningful for a browser DevLens launched). */
  async closeBrowser() {
    try { await this.cdp.send('Browser.close', {}, undefined, 5000); } catch { /* already closed */ }
  }
}

/**
 * Return a connected Browser, reusing a live CDP endpoint when possible, otherwise
 * launching a dedicated Chromium instance with its own profile directory.
 */
export async function ensureBrowser(options = {}) {
  const explicitUrl = options.cdpUrl || process.env.DEVLENS_CDP_URL || null;
  const envPort = Number(process.env.DEVLENS_PORT) || 0;
  const forcedPort = Number(options.port) || envPort || 0;
  const state = readState();
  const ignoreState = !!options.fresh || !!explicitUrl;

  const candidates = [];
  if (explicitUrl) candidates.push({ base: explicitUrl, port: Number(new URL(explicitUrl).port) || 0 });
  if (forcedPort) candidates.push({ base: baseUrlOf(forcedPort), port: forcedPort });
  if (!ignoreState && !forcedPort && state.baseUrl) candidates.push({ base: state.baseUrl, port: state.port });
  if (!forcedPort && !explicitUrl) candidates.push({ base: baseUrlOf(DEFAULT_PORT), port: DEFAULT_PORT });

  const seen = new Set();
  for (const cand of candidates) {
    if (seen.has(cand.base)) continue;
    seen.add(cand.base);
    const info = await probeCdp(cand.base);
    if (!info) continue;
    const cdp = await CdpConnection.connect(info.webSocketDebuggerUrl);
    const launched = !!state.pid && state.port === cand.port && !!state.profileDir;
    return { browser: new Browser(cdp, { port: cand.port, version: info, launched, exe: state.exe || null }), launched };
  }

  // Nothing to reuse: launch our own instance.
  const exe = options.chrome || process.env.DEVLENS_CHROME || findChrome();
  if (!exe) {
    throw new Error('未找到 Chrome / Edge。请安装 Chrome，或设置环境变量 DEVLENS_CHROME 指向浏览器可执行文件。');
  }
  let port = forcedPort;
  if (!port) {
    // Prefer 9222 if it is free (not answering as CDP above, so check that nothing else listens there).
    port = (await portIsFree(DEFAULT_PORT)) ? DEFAULT_PORT : await freePort();
  }
  const headless = options.headless ?? (process.env.DEVLENS_HEADLESS === '1' || process.env.DEVLENS_HEADLESS === 'true');
  const profile = options.profileDir || profileDir();
  ensureDir(profile);

  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-default-apps',
    '--disable-features=Translate,MediaRouter,OptimizationHints,InterestFeedContentSuggestions',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-popup-blocking',
    '--hide-crash-restore-bubble',
    '--metrics-recording-only',
    '--mute-audio',
    '--window-size=1440,900',
  ];
  if (headless) args.push('--headless=new', '--disable-gpu');
  else args.push('--window-position=80,60');
  args.push('about:blank');

  const child = spawn(exe, args, { detached: true, stdio: 'ignore' });
  let spawnError = null;
  child.once('error', (err) => { spawnError = err; });
  child.unref();

  const deadline = Date.now() + (options.launchTimeoutMs || 20000);
  let info = null;
  while (Date.now() < deadline) {
    if (spawnError) throw new Error(`无法启动浏览器 ${exe}: ${spawnError.message}`);
    info = await probeCdp(baseUrlOf(port), 800);
    if (info) break;
    await sleep(150);
  }
  if (!info) throw new Error(`浏览器已启动但 CDP 端口 ${port} 在 20s 内没有响应 (${exe})`);

  const cdp = await CdpConnection.connect(info.webSocketDebuggerUrl);
  writeJson(statePath(), {
    baseUrl: baseUrlOf(port),
    port,
    pid: child.pid,
    exe,
    profileDir: profile,
    headless,
    startedAt: new Date().toISOString(),
  });
  return { browser: new Browser(cdp, { port, version: info, launched: true, exe }), launched: true };
}

function portIsFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
}

/** Kill a browser process DevLens launched earlier (used by `doctor`/cleanup). */
export function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export function defaultPort() {
  return DEFAULT_PORT;
}
