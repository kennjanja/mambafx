// STEP 6 Stage 2 — MambaFX read-only BrowserOwner observation client.
//
// Strictly READ-ONLY. This client talks to the SAT-owned BrowserOwner over the
// loopback HTTP channel using the existing SAT bearer token. It can ONLY read
// observation status; it can never start/stop/control the browser, never submit
// proposals or purchases, and never grant execution authority. A browser status
// response is NEVER treated as execution authorization.
//
// Loopback-only: the baseUrl must resolve to a loopback host (127.0.0.1 / ::1 /
// localhost). Any non-loopback target is rejected (fail closed).

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost', '[::1]']);

/** @param {string} baseUrl */
export function isLoopbackUrl(baseUrl) {
  if (!baseUrl || typeof baseUrl !== 'string') return false;
  try {
    const u = new URL(baseUrl);
    return (u.protocol === 'http:' || u.protocol === 'https:') && LOOPBACK_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Read-only observation endpoints (GET only). No mutating route exists here. */
const READ_ONLY_PATHS = Object.freeze({
  status: '/v1/browser/status',
  health: '/v1/browser/health',
  session: '/v1/browser/session',
  account_display: '/v1/browser/account-display',
  dtrader_config: '/v1/browser/dtrader-config',
  snapshot: '/v1/browser/snapshot',
  events: '/v1/browser/events',
});

const FORBIDDEN_KEYS = ['cookies', 'cookie', 'token', 'oauth', 'password', 'secret', 'credential'];

function _stripSensitive(value) {
  if (Array.isArray(value)) return value.map(_stripSensitive);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const lk = k.toLowerCase();
      if (FORBIDDEN_KEYS.some((f) => lk.includes(f))) continue;
      out[k] = _stripSensitive(v);
    }
    return out;
  }
  return value;
}

export class BrowserOwnerClient {
  constructor(opts = {}) {
    this.baseUrl = String(opts.baseUrl || '').replace(/\/+$/, '');
    this.token = String(opts.token || '');
    this.timeoutMs = Number(opts.timeoutMs || 5000);
    this.fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    this.enabled = opts.enabled !== undefined
      ? Boolean(opts.enabled)
      : Boolean(this.baseUrl && this.token && isLoopbackUrl(this.baseUrl));
    this.lastError = null;
  }

  /** Only GET observation. Rejects unknown kinds and never mutates. */
  async observe(kind) {
    const path = READ_ONLY_PATHS[kind];
    if (!path) {
      return { ok: false, error: 'unsupported_observation_kind', status: 0, data: null };
    }
    if (!this.enabled) {
      return { ok: false, error: 'browser_owner_client_disabled', status: 0, data: null };
    }
    if (!isLoopbackUrl(this.baseUrl)) {
      return { ok: false, error: 'non_loopback_target', status: 0, data: null };
    }
    if (!this.fetchImpl) {
      return { ok: false, error: 'fetch_unavailable', status: 0, data: null };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(this.baseUrl + path, {
        method: 'GET',
        headers: { Authorization: 'Bearer ' + this.token, Accept: 'application/json' },
        signal: controller.signal,
      });
      const status = res && res.status ? res.status : 0;
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (status === 401 || status === 403) {
        this.lastError = 'unauthorized';
        return { ok: false, error: 'unauthorized', status, data: null };
      }
      if (!res.ok) {
        this.lastError = 'http_' + status;
        return { ok: false, error: 'http_' + status, status, data: null };
      }
      if (!data || typeof data !== 'object') {
        this.lastError = 'malformed_response';
        return { ok: false, error: 'malformed_response', status, data: null };
      }
      if (data.purchase_capability === true || data.execution_authorized === true) {
        this.lastError = 'unexpected_capability_claim';
        return { ok: false, error: 'unexpected_capability_claim', status, data: null };
      }
      this.lastError = null;
      return { ok: true, error: null, status, data: _stripSensitive(data) };
    } catch (err) {
      this.lastError = err && err.name === 'AbortError' ? 'timeout' : 'fetch_failed';
      return { ok: false, error: this.lastError, status: 0, data: null };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Read-only status. Never returns an execution-authorizing verdict. */
  async status() {
    return this.observe('status');
  }
}

export { READ_ONLY_PATHS };