/** Small shared helpers (formatting, URL parsing, HTML escaping). */

export function fmtBytes(n) {
  if (n == null || Number.isNaN(n)) return '—';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export function fmtMs(ms) {
  if (ms == null || Number.isNaN(ms)) return '—';
  if (Math.abs(ms) < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function round(n, digits = 1) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

export function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

export function safeUrl(u) {
  try { return new URL(u); } catch { return null; }
}

export function originOf(u) {
  const p = safeUrl(u);
  return p ? p.origin : null;
}

export function hostOf(u) {
  const p = safeUrl(u);
  return p ? p.host : null;
}

/** Short display form of a URL: path + query, truncated. */
export function shortUrl(u, max = 90) {
  if (!u) return '';
  const p = safeUrl(u);
  let s = p ? `${p.pathname}${p.search}` : String(u);
  if (s === '/' && p) s = '/';
  if (s.length > max) s = s.slice(0, max - 1) + '…';
  return s;
}

export function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function truncate(s, n) {
  s = String(s ?? '');
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

export const SEVERITY_ICON = { critical: '🔴', warning: '🟠', info: '🔵', good: '🟢' };
export const SEVERITY_LABEL = { critical: '严重', warning: '警告', info: '提示', good: '良好' };
export const SEVERITY_WEIGHT = { critical: 4, warning: 3, info: 2, good: 1 };
