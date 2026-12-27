/**
 * Minimal Chrome DevTools Protocol client on top of the built-in WebSocket (Node >= 22).
 * Supports the browser-level endpoint with flattened sessions (sessionId on every message).
 */

export class CdpError extends Error {
  constructor(message, code, data) {
    super(message);
    this.name = 'CdpError';
    this.code = code;
    this.data = data;
  }
}

export class CdpConnection {
  #ws;
  #nextId = 1;
  #pending = new Map();
  #listeners = new Map(); // method -> Set<fn>; '*' receives everything
  #closed = false;

  constructor(ws) {
    this.#ws = ws;
    ws.addEventListener('message', (ev) => this.#onMessage(ev.data));
    ws.addEventListener('close', () => this.#onClose('CDP connection closed'));
    ws.addEventListener('error', () => this.#onClose('CDP websocket error'));
  }

  static connect(wsUrl, { timeoutMs = 10000 } = {}) {
    return new Promise((resolve, reject) => {
      let ws;
      try {
        ws = new WebSocket(wsUrl);
      } catch (err) {
        reject(new Error(`Invalid CDP websocket url: ${wsUrl} (${err.message})`));
        return;
      }
      const timer = setTimeout(() => {
        try { ws.close(); } catch { /* ignore */ }
        reject(new Error(`CDP connect timeout after ${timeoutMs}ms: ${wsUrl}`));
      }, timeoutMs);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(new CdpConnection(ws));
      }, { once: true });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error(`CDP connect failed: ${wsUrl}`));
      }, { once: true });
    });
  }

  get closed() {
    return this.#closed;
  }

  send(method, params = {}, sessionId = undefined, timeoutMs = 30000) {
    if (this.#closed) return Promise.reject(new Error('CDP connection is closed'));
    const id = this.#nextId++;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`CDP timeout after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);
      this.#pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      try {
        this.#ws.send(JSON.stringify(msg));
      } catch (err) {
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(new Error(`Failed to send ${method}: ${err.message}`));
      }
    });
  }

  /** Subscribe to a CDP event. Handler receives (params, sessionId). Returns an unsubscribe fn. */
  on(method, handler) {
    let set = this.#listeners.get(method);
    if (!set) this.#listeners.set(method, (set = new Set()));
    set.add(handler);
    return () => set.delete(handler);
  }

  close() {
    this.#onClose('CDP connection closed by client');
    try { this.#ws.close(); } catch { /* ignore */ }
  }

  #emit(method, params, sessionId) {
    const direct = this.#listeners.get(method);
    if (direct) {
      for (const fn of [...direct]) {
        try { fn(params, sessionId); } catch (err) { console.error(`[devlens] listener error for ${method}:`, err); }
      }
    }
    const wildcard = this.#listeners.get('*');
    if (wildcard) {
      for (const fn of [...wildcard]) {
        try { fn(method, params, sessionId); } catch (err) { console.error('[devlens] wildcard listener error:', err); }
      }
    }
  }

  #onMessage(raw) {
    let msg;
    try { msg = JSON.parse(typeof raw === 'string' ? raw : String(raw)); } catch { return; }
    if (msg.id !== undefined) {
      const pending = this.#pending.get(msg.id);
      if (!pending) return;
      this.#pending.delete(msg.id);
      if (msg.error) {
        pending.reject(new CdpError(`${msg.error.message}`, msg.error.code, msg.error.data));
      } else {
        pending.resolve(msg.result ?? {});
      }
      return;
    }
    if (msg.method) this.#emit(msg.method, msg.params || {}, msg.sessionId);
  }

  #onClose(reason) {
    if (this.#closed) return;
    this.#closed = true;
    for (const [, pending] of this.#pending) pending.reject(new Error(reason));
    this.#pending.clear();
    const closeHandlers = this.#listeners.get('__close');
    if (closeHandlers) for (const fn of [...closeHandlers]) { try { fn(reason); } catch { /* ignore */ } }
  }

  onClose(fn) {
    return this.on('__close', fn);
  }
}
