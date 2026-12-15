// Phase 13.1 — secure server-side Super AI Trader integration proxy (MambaFX).
//
// The MAMBAFX_API_TOKEN never reaches browser JavaScript. The browser posts a
// finalized MambaFX signal (same-origin, with a CSRF header) to this local
// proxy; the proxy validates it, adds `Authorization: Bearer <MAMBAFX_API_TOKEN>`
// server-side and forwards it to the configured Super AI Trader endpoint.
//
// Security: same-origin + CSRF token, host/origin validation, strict payload
// whitelist + size limit, destination fixed by validated env (no arbitrary
// URL / SSRF), timeout, sanitized responses (never echoes credentials),
// idempotent (instruction id preserved; the browser dedups, the server 409s).
// It never opens a Deriv WebSocket and has no direct-purchase fallback.

const crypto = require('crypto');

const ENDPOINT_PATH = '/v1/sources/MAMBAFX/instructions';
const MAX_BODY_BYTES = 16 * 1024;
const ALLOWED_FIELDS = new Set([
  'signal_id', 'run_id', 'contract_family', 'contract_type', 'direction',
  'symbol', 'stake', 'currency', 'duration', 'duration_unit',
  'account_mode', 'created_at', 'expires_at',
]);
// Base URL host allowlist (loopback only by default; configurable via env).
const DEFAULT_ALLOWED_HOSTS = '127.0.0.1,localhost,::1';

function _hostAllowed(hostname, allowedCsv) {
  const hosts = new Set(String(allowedCsv || DEFAULT_ALLOWED_HOSTS).split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
  return hosts.has(String(hostname || '').toLowerCase());
}

function _validateBaseUrl(raw, allowedHostsCsv) {
  let u;
  try { u = new URL(raw); } catch (_) { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!_hostAllowed(u.hostname, allowedHostsCsv)) return null;
  // Only the fixed SAT origin; never a caller-supplied path.
  return u.origin;
}

/** Validate the forwarded signal payload. Returns { ok, payload } or { ok:false, error }. */
function validateSignal(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, error: 'invalid_payload' };
  const keys = Object.keys(payload);
  for (const k of keys) if (!ALLOWED_FIELDS.has(k)) return { ok: false, error: 'unexpected_field' };
  const required = ['signal_id', 'symbol', 'contract_type', 'direction', 'stake', 'currency', 'duration', 'duration_unit'];
  for (const k of required) if (payload[k] === undefined || payload[k] === null || payload[k] === '') return { ok: false, error: 'missing_field:' + k };
  if (typeof payload.signal_id !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(payload.signal_id)) return { ok: false, error: 'invalid_signal_id' };
  return { ok: true, payload };
}

function readJsonBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0; let settled = false;
    const fail = (err) => { if (settled) return; settled = true; reject(err); };
    req.on('data', (c) => {
      if (settled) return;
      size += c.length;
      if (size > limit) {
        // Do NOT destroy the socket: we still want to send the 413 response.
        fail(Object.assign(new Error('payload_too_large'), { code: 'payload_too_large' }));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (settled) return;
      let parsed;
      try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch (_) { fail(Object.assign(new Error('invalid_json'), { code: 'invalid_json' })); return; }
      settled = true; resolve(parsed);
    });
    req.on('error', fail);
  });
}

function _originOf(req) {
  const origin = req.headers && req.headers.origin;
  const referer = req.headers && req.headers.referer;
  const host = (req.headers && req.headers.host) || '';
  if (origin) return origin;
  if (referer) { try { return new URL(referer).origin; } catch (_) { return ''; } }
  return host ? ('http://' + host) : '';
}

/**
 * createSatProxy({ env, fetchImpl, log }) -> { handle(req,res), csrfToken, config }
 * `env` defaults to process.env. `fetchImpl` defaults to globalThis.fetch.
 */
function createSatProxy(options = {}) {
  const env = options.env || process.env;
  const log = options.log || (() => { });
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const csrfToken = crypto.randomBytes(24).toString('hex');

  const baseUrlRaw = env.SUPER_AI_TRADER_BASE_URL || '';
  const allowedHosts = env.SUPER_AI_TRADER_ALLOWED_HOSTS || DEFAULT_ALLOWED_HOSTS;
  const satOrigin = _validateBaseUrl(baseUrlRaw, allowedHosts);
  const token = env.MAMBAFX_API_TOKEN || '';
  const enabled = String(env.MAMBAFX_INSTRUCTION_SUBMIT_ENABLED || '').trim() === '1';
  const timeoutMs = Math.max(500, Math.min(60000, Number(env.SUPER_AI_TRADER_TIMEOUT_MS || 8000) || 8000));
  const localOrigins = new Set(['http://127.0.0.1', 'http://localhost', 'http://[::1]']);
  const allowedPorts = env.MAMBAFX_PROXY_PORT ? String(env.MAMBAFX_PROXY_PORT) : null;

  function sameOrigin(req) {
    const origin = _originOf(req);
    if (!origin) return false;
    let u; try { u = new URL(origin); } catch (_) { return false; }
    if (!localOrigins.has(u.origin.replace(/:\d+$/, ''))) return false;
    if (allowedPorts && u.port && u.port !== allowedPorts) return false;
    return true;
  }

  const publicConfig = () => ({
    // non-secret only — NEVER the token or the SAT URL path
    enabled,
    proxyEndpoint: '/api/sat/instructions',
    csrfHeader: 'X-MFX-CSRF',
    csrfToken,
    configured: Boolean(satOrigin && token && enabled),
  });

  async function handleSatConfig(req, res) {
    // csrfToken is a per-process nonce, not a credential; only same-origin may read it.
    if (!sameOrigin(req)) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'forbidden' })); return; }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: true, config: publicConfig() }));
  }

  async function handleInstructions(req, res) {
    // 1) local authentication: same-origin + CSRF header
    if (!sameOrigin(req)) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'forbidden' })); return; }
    const csrf = req.headers['x-mfx-csrf'];
    if (typeof csrf !== 'string' || csrf.length !== csrfToken.length ||
      !crypto.timingSafeEqual(Buffer.from(csrf), Buffer.from(csrfToken))) {
      res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'csrf_failed' })); return;
    }
    // 2) explicitly enabled (default OFF)
    if (!enabled) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'submission_disabled' })); return; }
    // 3) server-side config present & safe
    if (!satOrigin || !token) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'proxy_not_configured' })); return; }
    // 4) body size + JSON + schema
    let payload;
    try { payload = await readJsonBody(req, MAX_BODY_BYTES); }
    catch (e) {
      const code = e.code === 'payload_too_large' ? 413 : 400;
      res.writeHead(code, { 'Content-Type': 'application/json', 'Connection': 'close' });
      res.end(JSON.stringify({ ok: false, error: e.code || 'invalid_json' }));
      try { req.resume(); } catch (_) {}
      return;
    }
    const v = validateSignal(payload);
    if (!v.ok) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: v.error })); return; }
    // 5) forward server-side to the FIXED validated SAT origin only
    const target = satOrigin + ENDPOINT_PATH;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let satResp;
    try {
      satResp = await fetchImpl(target, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify(v.payload),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR');
      log('sat proxy forward error:', isAbort ? 'timeout' : (err && err.code) || 'network');
      res.writeHead(isAbort ? 504 : 502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: isAbort ? 'sat_timeout' : 'sat_unreachable' }));
      return;
    }
    clearTimeout(timer);
    let body = null; try { body = await satResp.json(); } catch (_) { body = null; }
    log('sat proxy response status:', satResp.status);
    // 6) sanitized response: never echo Authorization or credentials
    const safe = { ok: satResp.status === 202, http_status: satResp.status };
    if (body && typeof body === 'object') {
      for (const k of ['instruction_id', 'prediction_id', 'source_id', 'state', 'execution_status', 'error', 'code']) {
        if (body[k] !== undefined) safe[k] = body[k];
      }
    }
    res.writeHead(satResp.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(safe));
  }

  async function handle(req, res) {
    const reqPath = (req.url || '').split('?')[0];
    if (req.method === 'GET' && reqPath === '/api/sat/config') return handleSatConfig(req, res);
    if (req.method === 'POST' && reqPath === '/api/sat/instructions') return handleInstructions(req, res);
    return false;
  }

  return { handle, csrfToken, config: publicConfig(), satOrigin, enabled, hasToken: Boolean(token) };
}

module.exports = { createSatProxy, validateSignal, MAX_BODY_BYTES, ENDPOINT_PATH, DEFAULT_ALLOWED_HOSTS };
