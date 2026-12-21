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
// Phase 12.1 legacy browser field set (signal_id/run_id). Kept for the
// existing bridge; the STEP 2 path below uses canonical instruction fields.
const ALLOWED_FIELDS = new Set([
  'signal_id', 'run_id', 'contract_family', 'contract_type', 'direction',
  'symbol', 'stake', 'currency', 'duration', 'duration_unit',
  'account_mode', 'created_at', 'expires_at',
]);
// STEP 2 production contract (preparationOrchestrator + satInstructionClient
// submitPayload): the normalized instruction plus identity, provenance,
// idempotency and the retained preparation_id.
const STEP2_FIELDS = new Set([
  'instruction_id', 'prediction_id', 'strategy_id', 'instruction_family',
  'contract_family', 'contract_type', 'direction', 'barrier', 'selected_tick',
  'symbol', 'stake', 'currency', 'duration', 'duration_unit', 'account_mode',
  'created_at', 'expires_at', 'configuration_fingerprint', 'preparation_id',
  'idempotency_key', 'protocol_version', 'parameters', 'sat_instruction_id',
]);
const STEP2_REQUIRED = [
  'instruction_id', 'prediction_id', 'strategy_id', 'symbol', 'contract_family',
  'contract_type', 'direction', 'stake', 'currency', 'duration', 'duration_unit',
  'account_mode', 'created_at', 'expires_at', 'preparation_id',
];
const STEP2_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const STEP2_DIRECTIONS = new Set(['RISE', 'FALL']);
const STEP2_CONTRACT_TYPES = new Set(['RISE_FALL', 'CALL', 'PUT']);
// Family-aware STEP 2 compatibility (MambaFX <-> SAT):
//   UP_DOWN  -> RISE_FALL/CALL/PUT, direction RISE/FALL
//   DIGITS   -> DIGIT_MATCH, strict integer target_digit 0-9, 1 tick, no direction
//   HIGH_LOW -> HIGH_LOW_TICKS, direction HIGH/LOW, selected_tick 1-5, 5 ticks
const STEP2_FAMILY_RULES = {
  UP_DOWN: { types: ['RISE_FALL', 'CALL', 'PUT'], direction: ['RISE', 'FALL'], needsDirection: true },
  DIGITS: { types: ['DIGIT_MATCH'], direction: ['', 'MATCH'], needsDirection: false },
  HIGH_LOW: { types: ['HIGH_LOW_TICKS'], direction: ['HIGH', 'LOW'], needsDirection: true },
};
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

/** True when the payload uses the STEP 2 canonical instruction contract. */
function isStep2Payload(payload) {
  return Boolean(payload && typeof payload === 'object' && !Array.isArray(payload)
    && (payload.instruction_id !== undefined || payload.preparation_id !== undefined));
}

/** Strict validation for the STEP 2 production contract. */
function validateStep2Payload(payload) {
  const keys = Object.keys(payload);
  for (const k of keys) {
    if (!STEP2_FIELDS.has(k)) return { ok: false, error: 'unexpected_field' };
    const v = payload[k];
    // Conditional fields are allowed to be omitted or omitted-as-null; if a
    // value is present it must be a scalar string/number (never an object).
    if (['barrier', 'selected_tick'].includes(k) && v !== undefined && v !== null
      && !(typeof v === 'number' || (typeof v === 'string' && v.trim() !== ''))) {
      return { ok: false, error: 'invalid_' + k };
    }
  }
  // DIGIT_MATCH has no directional prediction: direction may be absent/None/
  // empty for that family only (every other family still requires it).
  const familyKey = String(payload.contract_family || '').toUpperCase();
  for (const k of STEP2_REQUIRED) {
    if (k === 'direction' && familyKey === 'DIGITS') continue;
    if (payload[k] === undefined || payload[k] === null || payload[k] === '') return { ok: false, error: 'missing_field:' + k };
  }
  for (const k of ['instruction_id', 'prediction_id', 'strategy_id', 'preparation_id']) {
    if (typeof payload[k] !== 'string' || !STEP2_ID_RE.test(payload[k])) return { ok: false, error: 'invalid_' + k };
  }
  if (payload.idempotency_key !== undefined) {
    if (typeof payload.idempotency_key !== 'string' || !STEP2_ID_RE.test(payload.idempotency_key)) {
      return { ok: false, error: 'invalid_idempotency_key' };
    }
  }
  const family = String(payload.contract_family).toUpperCase();
  const familyRules = STEP2_FAMILY_RULES[family];
  if (!familyRules) return { ok: false, error: 'unsupported_contract_family' };
  if (!familyRules.types.includes(String(payload.contract_type).toUpperCase())) {
    return { ok: false, error: 'unsupported_contract_type' };
  }
  const direction = payload.direction === undefined || payload.direction === null
    ? '' : String(payload.direction).toUpperCase();
  if (familyRules.needsDirection) {
    if (!familyRules.direction.includes(direction)) {
      return { ok: false, error: 'invalid_direction' };
    }
  } else if (direction !== '' && !familyRules.direction.includes(direction)) {
    return { ok: false, error: 'invalid_direction' };
  }
  // Family-specific identity evidence (strict, matching SAT Step 2).
  if (family === 'DIGITS') {
    const params = payload.parameters && typeof payload.parameters === 'object' ? payload.parameters : {};
    const digit = payload.barrier !== undefined && payload.barrier !== null ? payload.barrier : params.target_digit;
    if (typeof digit !== 'number' || !Number.isInteger(digit) || digit < 0 || digit > 9) {
      return { ok: false, error: 'invalid_target_digit' };
    }
    if (payload.selected_tick !== undefined && payload.selected_tick !== null) {
      return { ok: false, error: 'unsupported_field_value' };
    }
    if (Number(payload.duration) !== 1 || String(payload.duration_unit || 't').toLowerCase() !== 't') {
      return { ok: false, error: 'invalid_duration' };
    }
  } else if (family === 'HIGH_LOW') {
    const tick = payload.selected_tick;
    if (typeof tick !== 'number' || !Number.isInteger(tick) || tick < 1 || tick > 5) {
      return { ok: false, error: 'invalid_selected_tick' };
    }
    if (Number(payload.duration) !== 5 || String(payload.duration_unit || 't').toLowerCase() !== 't') {
      return { ok: false, error: 'invalid_duration' };
    }
  }
  if (!Number.isFinite(Number(payload.stake)) || Number(payload.stake) <= 0) return { ok: false, error: 'invalid_stake' };
  if (!Number.isInteger(Number(payload.duration)) || Number(payload.duration) < 1) return { ok: false, error: 'invalid_duration' };
  if (typeof payload.symbol !== 'string' || !/^(R_(10|25|50|75|100)|1HZ(10|25|50|75|100)V)$/.test(payload.symbol.toUpperCase())) {
    return { ok: false, error: 'invalid_symbol' };
  }
  if (String(payload.account_mode).toUpperCase() !== 'DEMO') return { ok: false, error: 'demo_only' };
  if (!Number.isFinite(Date.parse(payload.created_at)) || !Number.isFinite(Date.parse(payload.expires_at))) {
    return { ok: false, error: 'invalid_timestamp' };
  }
  if (Date.parse(payload.expires_at) <= Date.parse(payload.created_at)) return { ok: false, error: 'invalid_expiry' };
  return { ok: true, payload };
}

/** Validate the forwarded signal payload. Returns { ok, payload } or { ok:false, error }. */
function validateSignal(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, error: 'invalid_payload' };
  if (isStep2Payload(payload)) return validateStep2Payload(payload);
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
  // STEP 2: the legacy 12.1 browser bridge (signal_id/run_id field set) has
  // no default-on path anymore: the production browser path is the
  // orchestrator (POST /api/sat/orchestrate). The legacy `/api/sat/instructions`
  // field set stays reachable ONLY when the operator explicitly opts in
  // (MAMBAFX_LEGACY_SIGNAL_BRIDGE_ENABLED=1) or the legacy bridge explicitly
  // passes its own legacy-enabled flag (config.legacyEnabled). Default = off.
  const legacyBridgeAllowed = String(env.MAMBAFX_LEGACY_SIGNAL_BRIDGE_ENABLED || '').trim() === '1';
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
    orchestrateEndpoint: '/api/sat/orchestrate',
    csrfHeader: 'X-MFX-SAT-CSRF',
    csrfToken,
    configured: Boolean(satOrigin && token && enabled),
    step2: true,
    legacyBridgeEnabled: legacyBridgeAllowed,
  });

  async function handleSatConfig(req, res) {
    // csrfToken is a per-process nonce, not a credential; only same-origin may read it.
    if (!sameOrigin(req)) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'forbidden' })); return; }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: true, config: publicConfig() }));
  }

  function _checkLocal(req, res) {
    // 1) local authentication: same-origin + CSRF header
    if (!sameOrigin(req)) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'forbidden' })); return false; }
    const csrf = req.headers['x-mfx-sat-csrf'];
    if (typeof csrf !== 'string' || csrf.length !== csrfToken.length ||
      !crypto.timingSafeEqual(Buffer.from(csrf), Buffer.from(csrfToken))) {
      res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'csrf_failed' })); return false;
    }
    // 2) explicitly enabled (default OFF)
    if (!enabled) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'submission_disabled' })); return false; }
    // 3) server-side config present & safe
    if (!satOrigin || !token) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'proxy_not_configured' })); return false; }
    return true;
  }

  async function _readAndValidate(req, res) {
    // 4) body size + JSON + schema
    let payload;
    try { payload = await readJsonBody(req, MAX_BODY_BYTES); }
    catch (e) {
      const code = e.code === 'payload_too_large' ? 413 : 400;
      res.writeHead(code, { 'Content-Type': 'application/json', 'Connection': 'close' });
      res.end(JSON.stringify({ ok: false, error: e.code || 'invalid_json' }));
      try { req.resume(); } catch (_) {}
      return null;
    }
    const v = validateSignal(payload);
    if (!v.ok) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: v.error })); return null; }
    return v.payload;
  }

  async function _forwardToSat(payload, res) {
    // 5) forward server-side to the FIXED validated SAT origin only
    const target = satOrigin + ENDPOINT_PATH;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let satResp;
    try {
      satResp = await fetchImpl(target, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + token,
          ...(payload && payload.idempotency_key ? { 'Idempotency-Key': String(payload.idempotency_key) } : {}),
        },
        body: JSON.stringify(payload),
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
      for (const k of ['instruction_id', 'prediction_id', 'source_id', 'state', 'execution_status', 'error', 'code', 'preparation_id', 'idempotency_key']) {
        if (body[k] !== undefined) safe[k] = body[k];
      }
    }
    res.writeHead(satResp.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(safe));
  }

  async function handleInstructions(req, res) {
    if (!_checkLocal(req, res)) return;
    // Body size + JSON + schema first (so malformed/oversized requests keep
    // their 400/413 semantics), then the legacy-gate decision.
    let payload;
    try { payload = await readJsonBody(req, MAX_BODY_BYTES); }
    catch (e) {
      const code = e.code === 'payload_too_large' ? 413 : 400;
      res.writeHead(code, { 'Content-Type': 'application/json', 'Connection': 'close' });
      res.end(JSON.stringify({ ok: false, error: e.code || 'invalid_json' }));
      try { req.resume(); } catch (_) {}
      return;
    }
    // Legacy bridge path (signal_id / run_id): disabled by default; the
    // production path is the orchestrator STEP 2 contract below. Responses
    // for the legacy field shape are kept identical to the historical
    // contract when the gate is open; when closed the legacy shape is
    // rejected with 410 and the caller is pointed at /api/sat/orchestrate.
    if (!legacyBridgeAllowed) {
      const v = validateSignal(payload);
      if (!v.ok) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: v.error })); return; }
      res.writeHead(410, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'legacy_bridge_disabled', use: '/api/sat/orchestrate' }));
      return;
    }
    const v = validateSignal(payload);
    if (!v.ok) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: v.error })); return; }
    await _forwardToSat(v.payload, res);
  }

  async function handleOrchestrate(req, res) {
    // STEP 2 production path: the browser posts a finalized MAMBAFX prediction
    // (not a pre-built payload). The local server runs the orchestrator
    // (validation -> adapter -> PreparationManager -> preparation_id retained)
    // and only then submits the normalized instruction to SAT through the
    // existing instruction endpoint. The legacy field set is not accepted here.
    if (!_checkLocal(req, res)) return;
    let prediction;
    try { prediction = await readJsonBody(req, MAX_BODY_BYTES); }
    catch (e) {
      const code = e.code === 'payload_too_large' ? 413 : 400;
      res.writeHead(code, { 'Content-Type': 'application/json', 'Connection': 'close' });
      res.end(JSON.stringify({ ok: false, error: e.code || 'invalid_json' }));
      try { req.resume(); } catch (_) {}
      return;
    }
    if (!prediction || typeof prediction !== 'object' || Array.isArray(prediction)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'invalid_prediction' })); return;
    }
    // A legacy payload shape (signal_id/run_id without canonical identity) is
    // explicitly rejected on the STEP 2 route.
    if (prediction.signal_id !== undefined || prediction.run_id !== undefined) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'legacy_payload_not_accepted' })); return;
    }
    const orch = global.__mfxOrchestrator;
    if (!orch || typeof orch.prepareAndSubmit !== 'function') {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'orchestrator_unavailable' })); return;
    }
    let result;
    try { result = await orch.prepareAndSubmit(prediction); }
    catch (e) {
      log('orchestrator error:', (e && e.code) || 'unexpected');
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'orchestrator_error' })); return;
    }
    // Sanitize: never echo secrets. Only orchestration status is returned.
    const statusMap = {
      sat_submitted: 202, duplicate_prediction: 409, preparation_in_progress: 409,
      invalid_prediction: 400, provenance_mismatch: 400, instruction_id_mismatch: 400,
    };
    const code = String(result.code || result.sat_result || '');
    const httpStatus = result.ok ? 202 : (statusMap[code] || 422);
    const safe = {
      ok: Boolean(result.ok), http_status: httpStatus,
      instruction_id: result.instruction_id || null,
      prediction_id: result.prediction_id || null,
      preparation_id: result.preparation_id || null,
      idempotency_key: result.idempotency_key || null,
      configuration_fingerprint: result.configuration_fingerprint || null,
      preparation_status: result.preparation_status || null,
      sat_segment: result.sat_segment || null,
      sat_result: result.sat_result || null,
      code: result.code || null,
      error: result.error || null,
      terminal: result.terminal === true,
    };
    res.writeHead(httpStatus, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(safe));
  }

  async function handle(req, res) {
    const reqPath = (req.url || '').split('?')[0];
    if (req.method === 'GET' && reqPath === '/api/sat/config') return handleSatConfig(req, res);
    if (req.method === 'POST' && reqPath === '/api/sat/instructions') return handleInstructions(req, res);
    if (req.method === 'POST' && reqPath === '/api/sat/orchestrate') return handleOrchestrate(req, res);
    return false;
  }

  return { handle, csrfToken, config: publicConfig(), satOrigin, enabled, hasToken: Boolean(token), legacyBridgeAllowed };
}

module.exports = {
  createSatProxy, validateSignal, MAX_BODY_BYTES, ENDPOINT_PATH, DEFAULT_ALLOWED_HOSTS,
  STEP2_FIELDS, STEP2_REQUIRED,
};
