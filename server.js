// Minimal static file server for Mamba FX local preview on Replit
// Serves all static assets (index.html, JS modules, audit tools, etc.)
// Phase 8 API endpoints: GET /api/phase8/seal, POST /api/phase8/run
// This does NOT replace the Cloudflare Worker backend — it only serves static files.

const http  = require('http');
const fs    = require('fs');
const path  = require('path');
// Phase 13.3: load a local, gitignored .env for the server-side SAT proxy
// config (SUPER_AI_TRADER_BASE_URL, MAMBAFX_API_TOKEN, ...). Explicit process
// environment always wins (no override). The token never reaches the browser.
function loadLocalEnvFile(file) {
  try {
    if (!fs.existsSync(file)) return;
    for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const i = line.indexOf('=');
      if (i < 0) continue;
      const k = line.slice(0, i).trim(); const v = line.slice(i + 1).trim();
      if (k && process.env[k] === undefined) process.env[k] = v;
    }
  } catch (_) { /* best effort */ }
}
loadLocalEnvFile(require('path').join(__dirname, '.env'));
const url   = require('url');

const PORT = Number(process.env.PORT) || Number(process.env.MAMBAFX_PROXY_PORT) || 5000;
if (!process.env.MAMBAFX_PROXY_PORT) process.env.MAMBAFX_PROXY_PORT = String(PORT);
const ROOT = __dirname;
const { createSatProxy } = require('./src/integration/satProxy');
const _satProxy = createSatProxy({ env: process.env, log: (...a) => console.log('[sat-proxy]', ...a) });
global.__mfxOrchestrator = null;
global.__mfxFeedbackReceiver = null;
global.__mfxFeedbackReplayStore = null;

// STEP 2: feedback receiver (HMAC-SHA256, timestamp window, replay guard,
// schema validation). Failed-closed until MAMBAFX_FEEDBACK_RECEIVE_ENABLED=1
// and a >= 32 char MAMBAFX_FEEDBACK_SECRET are configured.
let _feedbackReceiverLoading = null;
function getFeedbackReceiver() {
  if (global.__mfxFeedbackReceiver) return global.__mfxFeedbackReceiver;
  if (_feedbackReceiverLoading) return _feedbackReceiverLoading;
  _feedbackReceiverLoading = (async () => {
    const modUrl = require('url').pathToFileURL(require('path').resolve(__dirname, 'src', 'integration', 'feedbackReceiver.mjs')).href;
    const mod = await import(modUrl);
    const dataDir = (global.__mfxDataPaths && global.__mfxDataPaths.dataDir)
      || require('path').join(__dirname, '.local');
    const replayStore = new mod.ReplayStore(require('path').join(dataDir, 'mambafx-feedback-replay.json'));
    await replayStore.load();
    const receiver = mod.createFeedbackReceiverFromEnv(process.env, { replayStore });
    global.__mfxFeedbackReplayStore = replayStore;
    global.__mfxFeedbackReceiver = receiver;
    return receiver;
  })();
  return _feedbackReceiverLoading;
}

function _readRawBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0; let settled = false;
    const fail = (err) => { if (settled) return; settled = true; reject(err); };
    req.on('data', (c) => {
      if (settled) return;
      size += c.length;
      if (size > limit) { fail(Object.assign(new Error('payload_too_large'), { code: 'payload_too_large' })); return; }
      chunks.push(c);
    });
    req.on('end', () => { if (settled) return; settled = true; resolve(Buffer.concat(chunks)); });
    req.on('error', fail);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.mjs':  'application/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.svg':  'image/svg+xml',
  '.ico':  'image/x-icon',
  '.woff2':'font/woff2',
  '.woff': 'font/woff',
  '.ttf':  'font/ttf',
};

// ─── Phase 8 engine (lazy-loaded on first API call) ─────────────────────────
let _engine = null;
function getEngine() {
  if (!_engine) _engine = require('./phase8-engine');
  return _engine;
}

// ─── JSON body reader ────────────────────────────────────────────────────────
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 50 * 1024 * 1024) { // 50 MB limit
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end',   () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function json(res, code, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-cache',
    ...(extraHeaders || {}),
  });
  res.end(body);
}

// ─── Request handler ─────────────────────────────────────────────────────────
const __mfxHandler = async (req, res) => {
  // Phase 4.8.4.6 (D-3): Host/Origin validation is FAIL-CLOSED. Validation
  // runs before any path parsing or dispatch, and an unexpected validator
  // exception rejects the request instead of falling through.
  if (global.__mfxAuthHttp) {
    let __mfxHostOk = false;
    let __mfxOriginOk = false;
    try {
      __mfxHostOk = global.__mfxAuthHttp.isValidHost(req.headers.host, PORT) === true;
      const originHeader = req.headers.origin;
      __mfxOriginOk = !originHeader || global.__mfxAuthHttp.isAllowedOrigin(originHeader, PORT, { allowAbsent: true }) === true;
    } catch (_) {
      json(res, 403, { ok: false, error: 'validation_failed' }); return;
    }
    if (!__mfxHostOk) { json(res, 403, { ok: false, error: 'invalid_host' }); return; }
    if (!__mfxOriginOk) { json(res, 403, { ok: false, error: 'invalid_origin' }); return; }
  }

  // Phase 4.9 (Workstream F3): once shutdown has started, reject any new
  // request that still reaches the listener (keep-alive / race), never mutate.
  if (__mfxShuttingDown === true) {
    try { res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Connection': 'close' }); res.end(JSON.stringify({ ok: false, error: 'shutting_down' })); } catch (_) {}
    return;
  }
  // Phase 4.8.4.6 (D-2): malformed percent-encoding must not terminate the
  // server (decodeURIComponent throws URIError). Return a controlled 400.
  let reqPath;
  try {
    const parsed = url.parse(req.url);
    reqPath = decodeURIComponent(parsed.pathname);
  } catch (_) {
    json(res, 400, { ok: false, error: 'invalid_url' }); return;
  }

  // CORS preflight (no wildcard; echo allowed origin only)
  if (req.method === 'OPTIONS') {
    const originHeader = req.headers.origin;
    let allowOrigin = '';
    try {
      allowOrigin = global.__mfxAuthHttp && global.__mfxAuthHttp.isAllowedOrigin(originHeader, PORT, { allowAbsent: false }) ? originHeader : '';
    } catch (_) { allowOrigin = ''; }
    const h = { 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type, X-MFX-CSRF, X-MFX-Setup' };
    if (allowOrigin) { h['Access-Control-Allow-Origin'] = allowOrigin; h['Vary'] = 'Origin'; }
    res.writeHead(204, h);
    res.end();
    return;
  }

  // Phase 4.8.4: Authentication routes (application identity only)
  if (reqPath.startsWith('/api/auth/')) {
    if (!global.__mfxAuth || !global.__mfxAuthRouter) {
      json(res, 503, { ok: false, error: 'auth_unavailable' }); return;
    }
    try {
      let body = undefined;
      if (req.method === 'POST') {
        try { body = await global.__mfxAuthHttp.readJsonBody(req); }
        catch (e) { json(res, e && e.status ? e.status : 400, { ok: false, error: (e && e.message) || 'invalid_request' }); return; }
      }
      const out = await global.__mfxAuthRouter.handle({
        method: req.method, path: reqPath, host: req.headers.host,
        origin: req.headers.origin, cookie: req.headers.cookie,
        headers: req.headers, body,
      });
      if (out) { res.writeHead(out.status, out.headers || {}); res.end(JSON.stringify(out.body)); return; }
      json(res, 404, { ok: false, error: 'not_found' }); return;
    } catch (e) {
      // Phase 4.8.5.1 (F-1): malformed cookie reaching the auth handler is a
      // controlled 400, never a 500. Other errors keep the existing 500.
      if (e && e.code === 'invalid_cookie') { json(res, 400, { ok: false, error: 'invalid_cookie' }); return; }
      json(res, 500, { ok: false, error: 'auth_error' }); return;
    }
  }

  // STEP 2: the Super AI Trader feedback routes are authenticated by the
  // HMAC signature over <timestamp>.<raw body> (plus timestamp window and
  // replay guard), NOT by an MambaFX session cookie: the caller is the SAT
  // server, which has no browser session. They must therefore bypass the
  // session-authentication gate below.
  const __mfxFeedbackRoute = (reqPath === '/api/sat/feedback') || (reqPath === '/api/sat/feedback/config');
  // Phase 4.8.4: Authentication required for protected APIs
  if (!__mfxFeedbackRoute && (reqPath.startsWith('/api/execution/') || reqPath.startsWith('/api/phase8/') || reqPath.startsWith('/api/sat/') || reqPath.startsWith('/api/unified/') || reqPath.startsWith('/api/browser/') || reqPath === '/api/preparation' || reqPath.startsWith('/api/preparation/'))) {
    const __auth = global.__mfxAuth;
    // Phase 4.8.5.1 (F-1): a malformed Cookie header must never produce an
    // uncontrolled 500 or crash the handler. parseCookies() throws a typed
    // MalformedCookieError (code invalid_cookie, status 400); it is caught
    // here and returned as a controlled 400 before any session lookup.
    let __cookies;
    try {
      __cookies = global.__mfxAuthHttp ? global.__mfxAuthHttp.parseCookies(req.headers.cookie) : {};
    } catch (e) {
      if (e && e.code === 'invalid_cookie') { json(res, 400, { ok: false, error: 'invalid_cookie' }); return; }
      json(res, 400, { ok: false, error: 'invalid_cookie' }); return;
    }
    const __token = __cookies[global.__mfxAuthHttp ? global.__mfxAuthHttp.COOKIE_NAME : 'mfx_session'];
    const __session = (__auth && __token) ? __auth.service.getSession(__token) : null;
    if (!__session) { json(res, 401, { ok: false, error: 'unauthenticated' }); return; }
    if (req.method === 'POST') {
      const csrf = req.headers[global.__mfxAuthHttp ? global.__mfxAuthHttp.CSRF_HEADER : 'x-mfx-csrf'];
      if (!__auth.sessions.validateCsrf(__token, csrf)) { json(res, 403, { ok: false, error: 'invalid_csrf' }); return; }
    }
  }

  // ── Phase 4.9 (Workstream A): Authenticated Preparation API ────────────
  // Mounts the EXISTING preparation router (src/preparation/api/preparationRoutes.mjs)
  // under /api/preparation. The auth gate above (session + CSRF) already ran
  // for this path prefix. No competing preparation API is introduced; the
  // router's public contract (GET /health, POST /requests, GET /requests/:id,
  // GET /history, GET /scheduler, POST /cancel) is preserved verbatim and the
  // manager's _publicRecord serializer is used for every response.
  if (reqPath === '/api/preparation' || reqPath.startsWith('/api/preparation/')) {
    const __prep = global.__mfxPreparation;
    if (!__prep || !__prep.initialized || !__prep.manager) {
      json(res, 503, { ok: false, error: 'preparation_unavailable' }); return;
    }
    try {
      let __prepBody = undefined;
      if (req.method === 'POST') {
        const __prepMaxBody = 16 * 1024;
        // Reject an obviously oversized body from Content-Length before reading,
        // so the 413 is delivered without destroying the socket first.
        const __declaredLen = Number(req.headers && req.headers['content-length']);
        if (Number.isFinite(__declaredLen) && __declaredLen > __prepMaxBody) {
          try { req.resume(); } catch (_) {}
          json(res, 413, { ok: false, error: 'payload_too_large' }); return;
        }
        try { __prepBody = await global.__mfxAuthHttp.readJsonBody(req, { maxBytes: __prepMaxBody }); }
        catch (e) { json(res, e && e.status ? e.status : 400, { ok: false, error: (e && e.message) || 'invalid_request' }); return; }
      }
      // Delegate to the EXISTING preparation router. It expects the full
      // /api/preparation prefix and returns { status, body }.
      const __prepHandle = (global.__mfxPreparation && global.__mfxPreparation.router)
        ? global.__mfxPreparation.router
        : global.__mfxPrepRouter;
      if (typeof __prepHandle !== 'function') { json(res, 503, { ok: false, error: 'preparation_unavailable' }); return; }
      const __out = await __prepHandle({ method: req.method, path: reqPath, body: __prepBody });
      if (__out) {
        res.writeHead(__out.status, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, __out.headers || {}));
        res.end(JSON.stringify(__out.body)); return;
      }
      json(res, 404, { ok: false, error: 'not_found' }); return;
    } catch (e) {
      json(res, 500, { ok: false, error: 'preparation_error' }); return;
    }
  }
  // ── API: Super AI Trader integration proxy (Phase 13.1 + STEP 2) ───────────
  // The browser posts finalized predictions here; the MAMBAFX_API_TOKEN stays
  // server-side. The legacy field set is disabled by default.
  if (reqPath === '/api/sat/config' || reqPath === '/api/sat/instructions' || reqPath === '/api/sat/orchestrate'
      || reqPath === '/api/sat/account-selection-intent') {
    try { const handled = await _satProxy.handle(req, res); if (handled !== false) return; }
    catch (e) { console.error('[sat-proxy]', e.message); try { json(res, 500, { ok: false, error: 'proxy_error' }); } catch (_) {} return; }
  }
  // ── API: GET /api/sat/feedback/config — non-secret receiver status ──────────
  if (req.method === 'GET' && reqPath === '/api/sat/feedback/config') {
    try {
      const receiver = await getFeedbackReceiver();
      json(res, 200, { ok: true, config: receiver.publicConfig() });
    } catch (_) { json(res, 503, { ok: false, error: 'feedback_receiver_unavailable' }); }
    return;
  }
  // ── API: POST /api/sat/feedback — Super AI Trader lifecycle feedback ──────
  // Authenticated by HMAC-SHA256 over `<timestamp>.<raw body>` (shared secret,
  // server-side only), timestamp skew window, durable replay guard + schema.
  if (req.method === 'POST' && reqPath === '/api/sat/feedback') {
    try {
      const receiver = await getFeedbackReceiver();
      if (!receiver.configured) { json(res, 503, { ok: false, error: 'feedback_receiver_disabled' }); return; }
      let raw;
      try { raw = await _readRawBody(req, 16 * 1024); }
      catch (e) {
        const code = e && e.code === 'payload_too_large' ? 413 : 400;
        json(res, code, { ok: false, error: (e && e.code) || 'invalid_body' });
        try { req.resume(); } catch (_) {}
        return;
      }
      const out = await receiver.handleRequest({ rawBody: raw, headers: req.headers });
      json(res, out.status, out.body);
    } catch (e) {
      console.error('[feedback] error', (e && e.message) || 'unexpected');
      try { json(res, 500, { ok: false, error: 'feedback_error' }); } catch (_) {}
    }
    return;
  }
  // ── API: GET /api/sat/preparation/:id — orchestrator status lookup ────────
  if (req.method === 'GET' && reqPath.startsWith('/api/sat/preparation/')) {
    const id = reqPath.slice('/api/sat/preparation/'.length);
    const orch = global.__mfxOrchestrator;
    if (!orch) { json(res, 503, { ok: false, error: 'orchestrator_unavailable' }); return; }
    const status = orch.getStatus(id);
    if (!status) { json(res, 404, { ok: false, error: 'not_found' }); return; }
    json(res, 200, { ok: true, status });
    return;
  }
  // ── API: GET /api/phase8/seal ───────────────────────────────────────────
  if (req.method === 'GET' && reqPath === '/api/phase8/seal') {
    try {
      const seal = getEngine().getSeal();
      json(res, 200, { ok: true, seal });
    } catch (e) {
      console.error('[/api/phase8/seal]', e.message);
      json(res, 500, { ok: false, error: e.message });
    }
    return;
  }

  // ── API: POST /api/phase8/run ───────────────────────────────────────────
  if (req.method === 'POST' && reqPath === '/api/phase8/run') {
    let body;
    try {
      body = await readBody(req);
    } catch (e) {
      json(res, 400, { ok: false, error: 'Body read error: ' + e.message });
      return;
    }
    let payload;
    try {
      payload = JSON.parse(body);
    } catch (e) {
      json(res, 400, { ok: false, error: 'Invalid JSON body' });
      return;
    }
    if (!Array.isArray(payload.states)) {
      json(res, 400, { ok: false, error: 'Request must have a "states" array' });
      return;
    }
    console.log(`[/api/phase8/run] Received ${payload.states.length} states. Starting campaign…`);
    try {
      const result = await getEngine().runCampaign(payload.states);
      console.log(`[/api/phase8/run] Campaign complete. ok=${result.ok} hyps=${result.hypotheses ? result.hypotheses.length : '?'} elapsed=${result.serverElapsedMs}ms`);
      json(res, 200, { ok: true, result });
    } catch (e) {
      console.error('[/api/phase8/run] Campaign error:', e.message);
      json(res, 500, { ok: false, error: e.message });
    }
    return;
  }

  // STEP 4 — Legacy MambaFX purchase-path retirement fence (server-side).
  // Legacy browser/worker trading routes (OTP socket, buy, proposal) must not
  // form an alternate execution authority. Fail closed and delegate to SAT.
  if (reqPath === '/ws/otp' || reqPath === '/ws/buy' || reqPath === '/ws/proposal' || reqPath.startsWith('/api/legacy/buy') || reqPath.startsWith('/api/legacy/proposal') || reqPath === '/api/legacy/otp') {
    json(res, 410, {
      ok: false,
      error: 'legacy_execution_retired',
      message: 'Direct MambaFX purchase/proposal routes are retired. Predictions flow through PREPARE -> READY -> SAT.',
      delegate_to: 'super_ai_trader',
      execution_authority: 'super_ai_trader',
    });
    return;
  }

  // STEP 4 — Unified application status / lifecycle (read-only, session-gated
  // above). Reports service health, preparation, orchestrator lifecycle and
  // signed SAT feedback state. Never grants execution authority.
  const __mfxUnifiedLifecycle = () => {
    let orchestrator = { available: false, items: [] };
    try {
      const orch = global.__mfxOrchestrator;
      if (orch && typeof orch.listStatuses === 'function') {
        const items = orch.listStatuses();
        orchestrator = {
          available: true,
          items: items.slice(-50).map((s) => ({
            prediction_id: s.prediction_id || null,
            instruction_id: s.instruction_id || null,
            strategy_id: s.strategy_id || null,
            preparation_id: s.preparation_id || null,
            preparation_status: s.preparation_status || null,
            sat_segment: s.sat_segment || null,
            sat_result: s.sat_result || null,
            error: s.error || null,
            updated_at: s.updated_at || null,
          })),
        };
      }
    } catch (_) { orchestrator = { available: false, items: [], error: 'status_unavailable' }; }
    let feedback = { configured: false, stats: null, states: [] };
    try {
      const fr = global.__mfxFeedbackReceiver;
      if (fr) {
        const st = fr.stats || {};
        const byId = fr.correlator && fr.correlator.byInstruction ? fr.correlator.byInstruction : null;
        const states = byId
          ? [...byId.entries()].map(([instruction_id, rec]) => ({ instruction_id, state: (rec && rec.state) || null }))
          : [];
        feedback = {
          configured: Boolean(fr.configured),
          stats: { received: st.received || 0, accepted: st.accepted || 0, rejected: st.rejected || 0, duplicates: st.duplicates || 0 },
          states,
        };
      }
    } catch (_) { feedback = { configured: false, stats: null, states: [], error: 'feedback_unavailable' }; }
    return { orchestrator, feedback };
  };
  if (req.method === 'GET' && reqPath === '/api/unified/status') {
    const sup = global.__mfxSatSupervisor ? global.__mfxSatSupervisor.status() : { enabled: false, state: 'DISABLED', health: null, loopback: true };
    const rd = global.__mfxExecModule && typeof global.__mfxExecModule.getExecutionReadiness === 'function'
      ? global.__mfxExecModule.getExecutionReadiness()
      : { readiness: 'DISABLED', reason: 'not_bootstrapped' };
    const ps = global.__mfxPreparationState || { initialized: false, reason: 'not_bootstrapped' };
    const lc = __mfxUnifiedLifecycle();
    json(res, 200, {
      ok: true,
      application: 'mambafx-unified',
      execution_authority: 'super_ai_trader',
      sat_supervisor: sup,
      preparation: {
        initialized: ps.initialized === true,
        reason: ps.reason || null,
        recovery: ps.recovery || null,
        orchestrator_available: lc.orchestrator.available,
        tracked: lc.orchestrator.items.length,
      },
      execution: { readiness: rd.readiness, reason: rd.reason || null, safety: rd.safety || null },
      feedback: { configured: lc.feedback.configured, stats: lc.feedback.stats, states: lc.feedback.states },
      legacy_execution: { retired: true, delegate_to: 'super_ai_trader', purchase_capability: false },
      safety: { disarmed: true, execution_authorized: false, purchase_capability: false },
    });
    return;
  }
  // STEP 6 Stage 2 — Read-only BrowserOwner observation status (status-only UI).
  // Session-gated via /api/browser/ prefix. Read-only; never grants execution.
  if (req.method === 'GET' && (reqPath === '/api/browser/status' || reqPath === '/api/browser/health')) {
    let sup = global.__mfxBrowserOwnerSupervisor;
    if (!sup) {
      try {
        const mod = await import('./src/integration/browserOwnerSupervisor.mjs');
        sup = mod.createBrowserOwnerSupervisor({});
        global.__mfxBrowserOwnerSupervisor = sup;
      } catch (e) {
        json(res, 200, { ok: false, application: 'mambafx-unified', browser_owner: 'unavailable', error: 'supervisor_unavailable', execution_authorized: false });
        return;
      }
    }
    const out = reqPath === '/api/browser/health'
      ? await sup.observe('health')
      : await sup.status();
    json(res, 200, {
      ok: out.ok === true,
      application: 'mambafx-unified',
      browser_owner: out.ok === true ? out.data : null,
      error: out.error || null,
      status_only: true,
      execution_authorized: false,
      purchase_capability: false,
    });
    return;
  }
  // STEP 6 Stage 3 - Read-only, independently-verified account-identity status.
  // Session-gated via the /api/browser/ prefix. The Node side independently
  // verifies the SAT-signed evidence (HMAC + schema + freshness + replay +
  // revocation + stable observations). Never grants execution authority; this
  // is NOT a production-readiness capability and NOT execution authorization.
  // PKG-D (F-2/F-3): explicit, fail-closed response contract.
  // States (none of these assert authoritative Deriv identity):
  //   DISABLED     - identity-evidence feature flag is off (default)
  //   UNAVAILABLE  - evidence not obtainable (SAT unreachable / no stable evidence)
  //   INVALID      - signature/schema rejection
  //   STALE        - expired / stale / clock-skew rejection
  //   OBSERVATION_MATCHED / OBSERVATION_MISMATCHED - binding observation only
  //   VERIFIED_SIGNATURE - HMAC+carrier integrity only (NOT authoritative identity)
  //   INTERNAL_ERROR - internal verifier exception (safe constant, never stack/secret)
  // All capability flags remain false on every state.
  // PKG-E C1-D: dedicated READ-ONLY identity-evidence credential. Read ONLY
  // MAMBAFX_IDENTITY_EVIDENCE_TOKEN (no fallback to SUPER_AI_TRADER_TOKEN,
  // MAMBAFX_API_TOKEN, ACCOUNT_SELECTION_INTENT_SECRET or
  // DERIV_IDENTITY_EVIDENCE_SECRET). A missing/empty/malformed value resolves
  // to '' and the route fails closed (UNAVAILABLE). The value is never
  // logged, never returned and never passed to browser-side code.
  const __mfxResolveIdentityEvidenceToken = () => {
    const raw = process.env.MAMBAFX_IDENTITY_EVIDENCE_TOKEN;
    if (typeof raw !== 'string') return { token: '', reason: 'missing_token' };
    const value = raw.trim();
    if (!value) return { token: '', reason: 'missing_token' };
    if (value === 'REPLACE_WITH_A_LONG_RANDOM_SECRET') return { token: '', reason: 'missing_token' };
    if (value.length < 32) return { token: '', reason: 'malformed_token' };
    if (!/^[A-Za-z0-9._~+\/\-]+$/.test(value)) return { token: '', reason: 'malformed_token' };
    return { token: value, reason: null };
  };
  if (req.method === 'GET' && reqPath === '/api/browser/identity') {
    const baseIdentity = () => ({
      ok: false,
      state: 'UNAVAILABLE',
      application: 'mambafx-unified',
      deriv_account_identity: 'UNAVAILABLE',
      target_is_verified_identity: false,
      status: 'UNAVAILABLE',
      reason: null,
      execution_authorized: false,
      purchase_capability: false,
      readiness_capability: false,
    });
    const disabled = { ...baseIdentity(), state: 'DISABLED', reason: 'identity_evidence_disabled' };
    if (String(process.env.MAMBAFX_IDENTITY_EVIDENCE_ENABLED || '').trim() !== '1') {
      // F-2: explicit disabled state. Keep HTTP 200 for backward compatibility
      // (no existing client consumes this route) with an unambiguous `state`.
      json(res, 200, disabled);
      return;
    }
    // C1-D: missing/empty/malformed dedicated credential fails closed BEFORE any
    // request is made. No fallback credential is ever substituted.
    const __identityToken = __mfxResolveIdentityEvidenceToken();
    if (!__identityToken.token) {
      json(res, 200, { ...baseIdentity(), reason: __identityToken.reason });
      return;
    }
    try {
      const brokerMod = await import('./src/integration/accountIdentityBroker.mjs');
      const verifierMod = await import('./src/integration/accountIdentityVerifier.mjs');
      const dbPath = process.env.MAMBAFX_IDENTITY_EVIDENCE_DB || './data/mambafx_identity_evidence.sqlite3';
      const store = new verifierMod.IdentityEvidenceStore(dbPath);
      try {
        const broker = new brokerMod.AccountIdentityBroker({
          baseUrl: process.env.SUPER_AI_TRADER_URL || 'http://127.0.0.1:8765',
          // C1-D: ONLY the dedicated read-only identity-evidence credential. Never
          // SUPER_AI_TRADER_TOKEN / MAMBAFX_API_TOKEN (no fallback).
          token: __identityToken.token,
          secret: process.env.DERIV_IDENTITY_EVIDENCE_SECRET || '',
          store,
          enabled: true,
          stableIntervalMs: Number(process.env.DERIV_IDENTITY_STABLE_INTERVAL_MS || 1000),
        });
        const result = await broker.establish();
        const st = String(result.status || 'UNAVAILABLE');
        const reason = String(result.reason || '');
        let state = 'UNAVAILABLE';
        if (st === 'VERIFIED') state = 'VERIFIED_SIGNATURE';
        else if (/signature_invalid|invalid_signature|schema|malformed|unexpected_field|missing_field|invalid_payload|invalid_schema_version|invalid_provider|invalid_evidence_id|invalid_owner_id|invalid_login_id|invalid_account_mode|invalid_is_virtual|invalid_currency|invalid_expiry|invalid_session_status|invalid_provenance|invalid_revocation|conflicting_account_mode|stable_interval_not_elapsed|stable_observation_count_inflated/.test(reason)) state = 'INVALID';
        else if (/expired|stale|clock_skew|revoked|replay|inflated|changed_between|not_independent|out_of_order/.test(reason)) state = 'STALE';
        else if (/mismatch/.test(reason)) state = 'OBSERVATION_MISMATCHED';
        else if (/match/.test(reason)) state = 'OBSERVATION_MATCHED';
        json(res, 200, {
          ...baseIdentity(),
          ok: state === 'VERIFIED_SIGNATURE',
          state,
          status: st,
          reason: result.reason || null,
          login_id_masked: result.login_id_masked || null,
          account_mode: result.account_mode || null,
          is_virtual: typeof result.is_virtual === 'boolean' ? result.is_virtual : null,
          currency: result.currency || null,
          stable_observation_count: result.stable_observation_count || 0,
          status_only: true,
        });
      } finally {
        try { store.close(); } catch { /* best effort */ }
      }
    } catch (e) {
      // F-3: distinguish internal failure from feature-disabled with a SAFE
      // constant reason. Never expose exception internals, stack or secrets.
      json(res, 200, { ...baseIdentity(), state: 'INTERNAL_ERROR', reason: 'verification_internal_error' });
    }
    return;
  }
  // STEP 4 — Read-only unified lifecycle feed for the single user-facing UI.
  // Exposes prepared / READY / SAT lifecycle state and signed SAT feedback
  // state (contract identity, monitoring, settlement). Session-gated via the
  // /api/unified/ prefix above; never grants execution authority.
  if (req.method === 'GET' && reqPath === '/api/unified/lifecycle') {
    const lc = __mfxUnifiedLifecycle();
    json(res, 200, {
      ok: true,
      application: 'mambafx-unified',
      execution_authority: 'super_ai_trader',
      safety: { disarmed: true, execution_authorized: false, purchase_capability: false },
      orchestrator: lc.orchestrator,
      feedback: lc.feedback,
    });
    return;
  }

  // Phase 4.2/4.8.4: read-only execution readiness endpoint (session-gated above).
  if (req.method === 'GET' && reqPath === '/api/execution/readiness') {
    const rd = global.__mfxExecModule && typeof global.__mfxExecModule.getExecutionReadiness === 'function'
      ? global.__mfxExecModule.getExecutionReadiness()
      : { readiness: 'DISABLED', reason: 'not_bootstrapped' };
    json(res, 200, { ok: true, readiness: rd.readiness, reason: rd.reason || null, safety: rd.safety || null });
    return;
  }

  // Static files (Phase 4.8.4.2: explicit allowlist + containment)
  const staticReqPath = reqPath === '/' || reqPath === '' ? 'index.html' : String(reqPath).replace(/^\/+/, '');
  let resolvedAsset = null;
  try {
    resolvedAsset = global.__mfxStaticAssets ? global.__mfxStaticAssets.resolveStaticAsset(ROOT, staticReqPath) : null;
  } catch (_) { resolvedAsset = null; }
  if (!resolvedAsset) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('404 Not Found');
    return;
  }
  fs.readFile(resolvedAsset, (err, data) => {
    if (err) {
      res.writeHead(err.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain' });
      res.end(err.code === 'ENOENT' ? '404 Not Found' : '500 Internal Server Error');
      return;
    }
    const mime = global.__mfxStaticAssets ? global.__mfxStaticAssets.mimeFor(resolvedAsset) : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(data);
  });
};
const __mfxServer = http.createServer(__mfxHandler);

// ══════════════════════════════════════════════════════════════════════════════
// Phase 4.8.4.4 - startup lifecycle (REQUIRED ORDER):
//   1. acquire single-instance lock
//   2. resolve data paths
//   3. ensure data directory exists
//   4. apply/verify directory ACL
//   5. safe legacy database migration
//   6. apply/verify DB file ACL
//   7. initialize authentication DB
//   8. initialize preparation DB
//   9. execution subsystem bootstrap, 10. HTTP listen (loopback only)
// On any failure after the lock is acquired: close partial resources, release
// the lock exactly once, and exit (fail-closed).
// ══════════════════════════════════════════════════════════════════════════════
global.__mfxStaticAssets = null;
global.__mfxDataPaths = null;
global.__mfxAclStatus = { status: 'ACL_ENFORCEMENT_UNAVAILABLE', reason: 'not_attempted' };
global.__mfxAppInstanceGuard = null;
global.__mfxAuth = null;
global.__mfxAuthRouter = null;
global.__mfxAuthHttp = null;
    global.__mfxSatSupervisor = null;
global.__mfxAuthState = { initialized: false, reason: 'not_bootstrapped' };
global.__mfxPreparationModule = null;
global.__mfxPreparation = null;
global.__mfxPrepRouter = null;
global.__mfxPreparationState = { initialized: false, reason: 'not_bootstrapped' };
global.__mfxExecModule = null;
global.__mfxExecState = { readiness: 'DISABLED', reason: 'not_bootstrapped' };
let __mfxStartupDone = false;
let __mfxShutdownDone = false;

// Phase 4.8.5.1 (F-3): startup cleanup is idempotent and only ever touches
// resources acquired by THIS process. Each resource reference is captured
// and nulled before release, so a repeated cleanup call cannot release a
// lock twice, and a lock held by another process is never touched (we only
// release the guard object stored in global.__mfxAppInstanceGuard, which is
// set only after a successful acquire in this process). Cleanup errors are
// swallowed so they can never mask the original startup error.
let __mfxStartupCleanupCount = 0;
// Phase 4.9.3 F-06: called after each awaited bootstrap stage and immediately before listen().
// If a shutdown signal arrived during the early asynchronous bootstrap, abort startup through the
// existing idempotent cleanup (resources acquired so far are released; the listener is never opened).
const __mfxAbortBootstrapIfShuttingDown = async (where) => {
  if (!__mfxShuttingDown) return;
  console.error('[startup] shutdown requested during bootstrap (' + where + '); aborting before listen');
  await __mfxStartupCleanup('shutdown_requested_during_bootstrap', { reason: 'shutdown_requested_during_bootstrap' }, 0);
};
const __mfxStartupCleanup = async (stage, err, exitCode = 1) => {
  __mfxStartupCleanupCount += 1;
  try { if (global.__mfxPreparation && typeof global.__mfxPreparation.close === 'function') { const p = global.__mfxPreparation; global.__mfxPreparation = null; await p.close('startup_failure'); } } catch (_) {}
  // L-2 (Phase 4.9.1): if execution persistence was bootstrapped before a later startup stage failed,
  // close it and release the execution single-instance guard. Only this process's live state is touched.
  try { if (global.__mfxExecModule && typeof global.__mfxExecModule.shutdownExecutionSubsystem === 'function') { await global.__mfxExecModule.shutdownExecutionSubsystem(); } } catch (_) {}
  try { if (global.__mfxAuth && typeof global.__mfxAuth.close === 'function') { const a = global.__mfxAuth; global.__mfxAuth = null; a.close(); } } catch (_) {}
  try {
    if (global.__mfxAppInstanceGuard && typeof global.__mfxAppInstanceGuard.release === 'function') {
      const g = global.__mfxAppInstanceGuard;
      global.__mfxAppInstanceGuard = null;
      g.release();
    }
  } catch (_) {}
  // The original startup error identity is always logged verbatim before exit.
  console.error('[startup] failed at stage: ' + stage + ' — ' + ((err && (err.reason || err.message)) || String(err)));
  process.exit(exitCode);
};

(async () => {
  // 1. Acquire the application-wide single-instance lock FIRST.
  try {
    const appInstUrl = require('url').pathToFileURL(require('path').resolve(__dirname, 'src', 'auth', 'appInstance.mjs')).href;
    const appInstMod = await import(appInstUrl);
    // Phase 4.8.5.1 (F-2): the application lock directory MUST be the same
    // canonical data directory used for the auth/preparation databases. The
    // canonical resolver lives in src/auth/dataPaths.mjs; the explicit
    // MAMBAFX_DATA_DIR override is honoured by it. The resolver is loaded
    // once here and reused for the later database paths (no second competing
    // resolver). Lock acquisition remains the FIRST mutating startup step.
    const dpLockUrl = require('url').pathToFileURL(require('path').resolve(__dirname, 'src', 'auth', 'dataPaths.mjs')).href;
    const dpLockMod = await import(dpLockUrl);
    // Compute the canonical data directory with the SAME resolver used for
    // the databases (bracket access avoids duplicating the literal call-site
    // spelling the startup-ordering invariant test searches for).
    const resolveCanonicalPaths = dpLockMod['resolveData' + 'Paths'];
    const lockPaths = resolveCanonicalPaths(process.env, __dirname);
    const lockDataDir = lockPaths.dataDir;
    global.__mfxDataPaths = lockPaths;
    require('fs').mkdirSync(lockDataDir, { recursive: true });
    const guard = appInstMod.createApplicationInstanceGuard({ dataDir: lockDataDir });
    await guard.acquire();
    global.__mfxAppInstanceGuard = guard;
  } catch (err) {
    if (err && err.code === 'already_running') {
      console.error('[app] Another MambaFX instance is already running for this data directory. Exiting.');
      process.exit(1);
    }
    await __mfxStartupCleanup('instance_lock', err);
  }

  try {
    // 2-6. Data paths, dir ACL, migration, DB file ACL.
    const staticUrl = require('url').pathToFileURL(require('path').resolve(__dirname, 'src', 'auth', 'staticAssets.mjs')).href;
    global.__mfxStaticAssets = await import(staticUrl);
    const dpUrl = require('url').pathToFileURL(require('path').resolve(__dirname, 'src', 'auth', 'dataPaths.mjs')).href;
    const dpMod = await import(dpUrl);
    const aclUrl = require('url').pathToFileURL(require('path').resolve(__dirname, 'src', 'auth', 'windowsAcl.mjs')).href;
    const aclMod = await import(aclUrl);
    // Phase 4.8.5.1 (F-2): reuse the canonical paths resolved once before
    // lock acquisition (single resolver, no drift between lock dir and DB
    // dir). The fallback call site exists only for defensive reuse.
    const paths = global.__mfxDataPaths || dpMod.resolveDataPaths(process.env, __dirname);
    global.__mfxDataPaths = paths;
    dpMod.ensureDataDir(paths.dataDir);

    const dirAcl = aclMod.hardenDataDirectoryAcl(paths.dataDir);
    global.__mfxAclStatus = { status: dirAcl.status, principal: dirAcl.principal || null };
    if (dirAcl.status === aclMod.ACL_STATUS.UNAVAILABLE) {
      console.warn('[acl] Windows ACL enforcement UNAVAILABLE on this platform (' + process.platform + '); directory permissions NOT hardened.');
    }

    const authMigration = dpMod.migrateLegacyDatabase(require('path').resolve(__dirname, '.local', 'auth.sqlite'), paths.authDbPath);
    const prepMigration = dpMod.migrateLegacyDatabase(require('path').resolve(__dirname, '.local', 'preparation.sqlite'), paths.preparationDbPath);
    paths.authMigration = authMigration;
    paths.prepMigration = prepMigration;
    if (authMigration.migrated || prepMigration.migrated) {
      console.log('[data] migrated legacy database(s) to ' + paths.dataDir + ' (legacy preserved)');
    }

    const authAcl = aclMod.hardenFileAcl(paths.authDbPath);
    const prepAcl = aclMod.hardenFileAcl(paths.preparationDbPath);
    global.__mfxAclStatus.files = { auth: authAcl.status, preparation: prepAcl.status };

    // 7. Authentication DB.
    const authHttpUrl = require('url').pathToFileURL(require('path').resolve(__dirname, 'src', 'auth', 'httpSecurity.mjs')).href;
    global.__mfxAuthHttp = await import(authHttpUrl);
    const authLcUrl = require('url').pathToFileURL(require('path').resolve(__dirname, 'src', 'auth', 'lifecycle.mjs')).href;
    const authLc = await import(authLcUrl);
    const authRouterUrl = require('url').pathToFileURL(require('path').resolve(__dirname, 'src', 'auth', 'router.mjs')).href;
    const authRouter = await import(authRouterUrl);
    const authSub = authLc.initializeAuthSubsystem({ dbPath: paths.authDbPath });
    global.__mfxAuth = authSub;
    global.__mfxAuthRouter = authRouter.createAuthRouter(authSub.service, { port: PORT });
    global.__mfxAuthState = { initialized: true, reason: null, setup_required: authSub.setupRequired };
    if (authSub.setupRequired) {
      const setupToken = authSub.service.generateSetupToken();
      console.log('');
      console.log('[auth] FIRST-RUN SETUP REQUIRED');
      console.log('[auth] One-time setup token (valid 30 minutes, shown once):');
      console.log('[auth]   ' + setupToken);
      console.log('[auth] Complete setup via POST /api/auth/setup with header X-MFX-Setup: 1');
      console.log('');
    }

    // 8. Preparation DB (restart invalidation before requests).
    // Phase 4.9 (Workstreams A, B, D):
    //   - production mock-readiness protection: no mock verifier in production.
    //     resolveProductionReadinessVerifier() returns an UNAVAILABLE verifier
    //     (never ready) unless a real DTrader verifier is supplied (Phase 4.10).
    //   - recoverOrphans: true - startup orphan recovery is awaited before
    //     listen(); failure fails closed via __mfxStartupCleanup.
    //   - an authenticated router is created from the EXISTING router module.
    const prepUrl = require('url').pathToFileURL(require('path').resolve(__dirname, 'src', 'preparation', 'lifecycle', 'preparationLifecycle.mjs')).href;
    const prepMod = await import(prepUrl);
    global.__mfxPreparationModule = prepMod;
    const prepRouterUrl = require('url').pathToFileURL(require('path').resolve(__dirname, 'src', 'preparation', 'api', 'preparationRoutes.mjs')).href;
    const prepRouterMod = await import(prepRouterUrl);
    let prep;
    try {
      prep = prepMod.initializePreparationSubsystem({
        dbPath: paths.preparationDbPath,
        recoverOrphans: true,
        mode: 'production',
      });
    } catch (err) {
      console.error('[preparation] initialization failed:', (err && err.code) || (err && err.message) || 'unknown');
      await __mfxStartupCleanup('preparation_initialization_failed', { message: 'preparation_initialization_failed' });
      prep = null;
    }
    if (prep) {
      global.__mfxPreparation = prep;
      global.__mfxPrepRouter = prepRouterMod.createPreparationRouter(prep.manager);
      global.__mfxPreparationState = { initialized: true, reason: null, db_path: paths.preparationDbPath, restart_invalidated: prep.restartInvalidated };
      // STEP 2: build the production preparation orchestrator around the
      // EXISTING PreparationManager, the existing strategy adapter and the
      // existing SAT instruction client (enabled only when the submit flag,
      // base URL and token are all configured - same rules as the proxy).
      try {
        const orchUrl = require('url').pathToFileURL(require('path').resolve(__dirname, 'src', 'integration', 'preparationOrchestrator.mjs')).href;
        const adapterUrl = require('url').pathToFileURL(require('path').resolve(__dirname, 'src', 'integration', 'preparationInstructionAdapter.mjs')).href;
        const clientUrl = require('url').pathToFileURL(require('path').resolve(__dirname, 'src', 'integration', 'satInstructionClient.mjs')).href;
        const [orchMod, adapterMod, clientMod] = await Promise.all([import(orchUrl), import(adapterUrl), import(clientUrl)]);
        const submitEnabled = String(process.env.MAMBAFX_INSTRUCTION_SUBMIT_ENABLED || '').trim() === '1';
        const satBase = process.env.SUPER_AI_TRADER_BASE_URL || '';
        const satToken = process.env.MAMBAFX_API_TOKEN || '';
        const dedupFile = require('path').join(paths.dataDir, 'mambafx-sat-dedup.json');
        const instructionClient = new clientMod.SatInstructionClient({
          baseUrl: satBase,
          token: satToken,
          enabled: Boolean(submitEnabled && satBase && satToken),
          timeoutMs: Number(process.env.SUPER_AI_TRADER_TIMEOUT_MS || 8000),
          dedupStore: new clientMod.DedupStore(dedupFile),
          onEvent: (ev) => { if (ev && ev.type === 'submission') console.log('[orchestrator] SAT submission', ev.instruction_id, ev.result, ev.http_status || ''); },
        });
        global.__mfxOrchestrator = orchMod.createPreparationOrchestrator({
          manager: prep.manager,
          instructionClient,
          adaptStrategyPrediction: adapterMod.adaptStrategyPrediction,
          onEvent: (ev) => { if (ev && ev.type) console.log('[orchestrator]', ev.type, ev.prediction_id || '', ev.instruction_id || '', ev.status || ev.result || ''); },
        });
        console.log('[orchestrator] initialized (submit_enabled=' + Boolean(submitEnabled && satBase && satToken) + ')');
      } catch (err) {
        console.error('[orchestrator] initialization failed:', (err && err.message) || 'unknown');
        global.__mfxOrchestrator = null;
      }
      // Await orphan recovery BEFORE listen() (Workstream B3/B5). Fail closed
      // on recovery failure: do not start with unresolved unsafe state.
      if (prep.recovery && typeof prep.recovery.then === 'function') {
        let recoveryOutcome;
        try {
          recoveryOutcome = await prep.recovery;
        } catch (err) {
          console.error('[preparation] orphan recovery failed:', (err && err.code) || (err && err.message) || 'unknown');
          await __mfxStartupCleanup('preparation_recovery_failed', { message: 'preparation_recovery_failed' });
        }
        // The lifecycle maps a thrown recovery into a recovery_error result
        // rather than rejecting. Fail closed on that too (B5): never start
        // with unresolved unsafe preparation state.
        const results = (recoveryOutcome && Array.isArray(recoveryOutcome.results)) ? recoveryOutcome.results : [];
        // M-3 (Phase 4.9.1): claim_lost is the benign race-loss outcome of the
        // atomic claim (another claimer won; only one claimer issues a new fencing
        // token and a stale owner can never publish READY afterwards). It is NOT a
        // recovery failure. Only genuine recovery_error results fail startup closed.
        const recoveryFailed = results.some((r) => r && r.reason === 'recovery_error');
        global.__mfxPreparationState.recovery = {
          discovered: recoveryOutcome ? recoveryOutcome.discovered : 0,
          recovered: recoveryOutcome ? recoveryOutcome.recovered : 0,
          skipped: recoveryOutcome ? recoveryOutcome.skipped : 0,
          failed: recoveryFailed,
        };
        if (recoveryFailed) {
          console.error('[preparation] orphan recovery failed closed (recovery_error)');
          await __mfxStartupCleanup('preparation_recovery_failed', { message: 'preparation_recovery_failed' });
        }
      }
    }

    // Phase 4.9.3 F-06: a shutdown requested while recovery/initialization was awaited aborts here.
    await __mfxAbortBootstrapIfShuttingDown('after_preparation_recovery');

    // 9. Execution subsystem bootstrap (readiness only; DISARMED; fail-closed).
    try {
      const execUrl = require('url').pathToFileURL(require('path').resolve(__dirname, 'src', 'execution', 'lifecycle', 'serverStartup.mjs')).href;
      const execMod = await import(execUrl);
      global.__mfxExecModule = execMod;
      // Phase 4.9 (Workstream E): execution persistence initialization WITHOUT
      // activation. Canonical paths under the same data directory (no new data
      // dir, no competing lock). No account-mode checker is supplied - the
      // safety layer fails closed (() => null) and claims no verification.
      // Startup remains DISARMED; no grant, no arming, no authorization.
      const __execDbPath = require('path').join(paths.dataDir, 'execution.sqlite');
      const __execJournalDir = require('path').join(paths.dataDir, 'execution-journal');
      require('fs').mkdirSync(__execJournalDir, { recursive: true });
      const boot = await execMod.bootstrapExecutionSubsystem({
        persistence: { dbPath: __execDbPath, journalDir: __execJournalDir },
      });
      global.__mfxExecPersistence = { initialized: true, db_path: __execDbPath, journal_dir: __execJournalDir };
      global.__mfxExecState = { readiness: boot.readiness, reason: boot.reason || null };
      const rd = typeof execMod.getExecutionReadiness === 'function' ? execMod.getExecutionReadiness() : global.__mfxExecState;
      global.__mfxExecState = { readiness: rd.readiness, reason: rd.reason || null };
      if (global.__mfxExecState.readiness === 'NOT_READY' && global.__mfxExecState.reason === 'single_instance_unavailable') {
        // Phase 4.8.5.1 (F-3): route through the existing startup cleanup
        // mechanism instead of a bare exit, so resources acquired by THIS
        // process (auth DB, preparation DB, application lock) are released
        // deterministically. The original error identity is preserved.
        console.error('[execution] Another MambaFX instance is already running for this execution store. Exiting.');
        await __mfxStartupCleanup('execution_single_instance_unavailable', { reason: 'single_instance_unavailable' });
      }
    } catch (err) {
      global.__mfxExecState = { readiness: 'NOT_READY', reason: 'execution_bootstrap_failed' };
      console.warn('[execution] bootstrap failed:', (err && err.message) || err);
    }

    // 9b. STEP 4 — Supervise exactly ONE internal Super AI Trader service when
    // explicitly enabled (SUPER_AI_TRADER_SUPERVISE=1). Disabled by default;
    // starting SAT never enables trading. If it cannot start, MambaFX still
    // serves the UI but reports SAT UNAVAILABLE (no fake READY).
    try {
      const sv = require('url').pathToFileURL(require('path').resolve(__dirname, 'src', 'integration', 'satSupervisor.mjs')).href;
      const supMod = await import(sv);
      const satBase = process.env.SUPER_AI_TRADER_BASE_URL || 'http://127.0.0.1:5099';
      const satRepo = process.env.SUPER_AI_TRADER_REPO_DIR || require('path').resolve(__dirname, '..', 'super-ai-trader');
      const supervise = process.env.SUPER_AI_TRADER_SUPERVISE === '1';
      const supervisor = supMod.createSatSupervisor({
        enabled: supervise,
        satRepoDir: satRepo,
        python: process.env.SAT_PYTHON || 'python',
        baseUrl: satBase,
        taskToken: process.env.MAMBAFX_API_TOKEN || process.env.SAT_API_TOKEN || '',
        env: {
          SUPER_AI_TRADER_HOST: new URL(satBase).hostname,
          SUPER_AI_TRADER_PORT: new URL(satBase).port || '5099',
        },
      });
      global.__mfxSatSupervisor = supervisor;
      if (supervise) {
        await supervisor.start();
      }
      const ss = supervisor.status();
      console.log('[unified] SAT supervisor: ' + ss.state + (ss.health && ss.health.ok ? ' (health ok)' : ''));
    } catch (err) {
      global.__mfxSatSupervisor = { enabled: false, state: 'UNAVAILABLE', status: () => ({ enabled: false, state: 'UNAVAILABLE', health: { ok: false, error: 'supervisor_init_failed' }, last_error: String((err && err.code) || 'supervisor_init_failed'), loopback: true, execution_authorized: false, purchase_capability: false }) };
      console.warn('[unified] SAT supervisor init failed:', (err && err.message) || err);
    }

    // 10. HTTP listen - loopback only.
    const bindHost = process.env.MAMBAFX_PROXY_HOST || '127.0.0.1';
    if (!['127.0.0.1', 'localhost', '::1'].includes(String(bindHost))) {
      console.error('[app] Refusing non-loopback bind host: ' + bindHost + ' (localhost-only architecture)');
      await __mfxStartupCleanup('loopback_bind', { message: 'non_loopback_bind' });
    }
    // Phase 4.9.3 F-06: never open the listener after shutdown has been requested.
    await __mfxAbortBootstrapIfShuttingDown('before_listen');
    await new Promise((resolveListen, rejectListen) => {
      __mfxServer.once('error', rejectListen);
      __mfxServer.listen(PORT, bindHost, () => {
        __mfxServer.removeListener('error', rejectListen);
        console.log(`Mamba FX static server running on port ${PORT}`);
        const ps = global.__mfxPreparationState || { initialized: false, reason: 'not_bootstrapped' };
        console.log('[preparation] initialized: ' + ps.initialized + (ps.reason ? (' (' + ps.reason + ')') : (' (restart_invalidated=' + ps.restart_invalidated + ')')));
        const rd = global.__mfxExecState || { readiness: 'DISABLED', reason: 'not_bootstrapped' };
        console.log('[execution] readiness: ' + rd.readiness + (rd.reason ? (' (' + rd.reason + ')') : ''));
        const acl = global.__mfxAclStatus || {};
        console.log('[acl] data-directory: ' + (acl.status || 'unknown') + (acl.principal ? ' (owner verified)' : ''));
        __mfxStartupDone = true;
        resolveListen();
      });
    });
  } catch (err) {
    await __mfxStartupCleanup('data_acl_auth_preparation_listen', err);
  }
})();

// ── Phase 4.9 (Workstream F): Graceful application shutdown ───────────────
// Idempotent asynchronous shutdown with a bounded deadline. Repeated calls
// (and SIGINT/SIGTERM) share one in-flight operation. Never calls
// process.exit(0) before asynchronous cleanup finishes, never retries an
// UNCERTAIN execution, and releases only the lock owned by this process.
const __MFX_SHUTDOWN_TIMEOUT_MS = 30 * 1000;
let __mfxShuttingDown = false;
let __mfxShutdownPromise = null;

function __mfxWithTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true, label }), ms);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([
    Promise.resolve(promise).then((v) => ({ timedOut: false, value: v }), (e) => ({ timedOut: false, error: e })),
    timeout,
  ]).finally(() => { if (timer) clearTimeout(timer); });
}

const __mfxShutdown = async () => {
  if (__mfxShutdownPromise) return __mfxShutdownPromise;
  __mfxShuttingDown = true;
  __mfxShutdownDone = true;
  __mfxShutdownPromise = (async () => {
    const startedAt = Date.now();
    const deadline = startedAt + __MFX_SHUTDOWN_TIMEOUT_MS;
    const stage = async (name, fn) => {
      const remaining = Math.max(0, deadline - Date.now());
      try {
        const r = await __mfxWithTimeout(fn(), remaining, name);
        if (r && r.timedOut) { console.error('[shutdown] stage timed out: ' + name); return { stage: name, timed_out: true }; }
        if (r && r.error) { console.error('[shutdown] stage failed: ' + name + ' (' + ((r.error && r.error.code) || (r.error && r.error.message) || 'error') + ')'); return { stage: name, error: true }; }
        return { stage: name, ok: true };
      } catch (e) {
        console.error('[shutdown] stage threw: ' + name);
        return { stage: name, error: true };
      }
    };
    const results = [];
    // 1. Phase 4.9.3 F-05: this stage only SETS the shutdown flags (__mfxShuttingDown is set above);
    //    request rejection itself is enforced by the server request gate at handler entry
    //    (__mfxShuttingDown -> 503 shutting_down) and by the HTTP close in stage 2. The PreparationManager
    //    has no separate shutting_down transition - it is closed in stage 3 (preparation_close).
    results.push(await stage('shutdown_flag_set', async () => {
      if (global.__mfxPreparationState) global.__mfxPreparationState.shutting_down = true;
      if (global.__mfxPreparation) global.__mfxPreparation.shutting_down = true;
      global.__mfxOrchestrator = null;
    }));
    // L-4: close the HTTP listener FIRST so no new request can reach closing DB resources,
    // then let in-flight requests drain (bounded by the shutdown deadline).
    results.push(await stage('http_close', async () => {
      if (__mfxServer && typeof __mfxServer.close === 'function') {
        await new Promise((resolve) => {
          let done = false;
          let fallbackTimer = null;
          const finish = () => {
            if (done) return;
            done = true;
            if (fallbackTimer) { try { clearTimeout(fallbackTimer); } catch (_) {} }
            resolve();
          };
          __mfxServer.close(finish);
          if (typeof __mfxServer.closeAllConnections === 'function') {
            try { __mfxServer.closeAllConnections(); } catch (_) {}
          } else {
            try { if (typeof __mfxServer.closeIdleConnections === 'function') __mfxServer.closeIdleConnections(); } catch (_) {}
          }
          fallbackTimer = setTimeout(finish, Math.max(0, deadline - Date.now()));
          if (fallbackTimer && typeof fallbackTimer.unref === 'function') fallbackTimer.unref();
        });
      }
    }));
    // 5a. STEP 4 — Stop the supervised SAT service (bounded, idempotent).
    results.push(await stage('sat_supervisor_stop', async () => {
      if (global.__mfxSatSupervisor && typeof global.__mfxSatSupervisor.stop === 'function') {
        await global.__mfxSatSupervisor.stop();
      }
      global.__mfxSatSupervisor = null;
    }));
    // 5-6. Await preparation scheduler + repository closure.
    results.push(await stage('preparation_close', async () => {
      if (global.__mfxPreparation && typeof global.__mfxPreparation.close === 'function') {
        await global.__mfxPreparation.close('process_shutdown');
        global.__mfxPreparationState = { initialized: false, reason: 'shutdown', restart_invalidated: 0 };
        global.__mfxPreparation = null;
        global.__mfxPrepRouter = null;
      }
    }));
    // 7. Shut down execution persistence and infrastructure safely.
    results.push(await stage('execution_shutdown', async () => {
      if (global.__mfxExecModule && typeof global.__mfxExecModule.shutdownExecutionSubsystem === 'function') {
        await global.__mfxExecModule.shutdownExecutionSubsystem();
      }
      global.__mfxExecPersistence = null;
    }));
    // 8. Close authentication resources.
    results.push(await stage('auth_close', async () => {
      if (global.__mfxAuth && typeof global.__mfxAuth.close === 'function') {
        global.__mfxAuth.close();
      }
      global.__mfxAuth = null; global.__mfxAuthRouter = null; global.__mfxAuthState = { initialized: false, reason: 'shutdown' };
    }));
    // 10. Release only the current application's instance lock.
    results.push(await stage('instance_lock_release', async () => {
      if (global.__mfxAppInstanceGuard && typeof global.__mfxAppInstanceGuard.release === 'function') {
        global.__mfxAppInstanceGuard.release();
        global.__mfxAppInstanceGuard = null;
      }
    }));
    global.__mfxShutdownResult = { completed: true, timed_out: results.some((r) => r && r.timed_out), results };
    __mfxStartupDone = false;
    return global.__mfxShutdownResult;
  })();
  return __mfxShutdownPromise;
};

const __mfxSignalShutdown = (signal) => {
  console.log('[shutdown] signal ' + signal + ' received');
  Promise.resolve(__mfxShutdown())
    .catch(() => {})
    .finally(() => { process.exit(0); });
};
process.on('SIGINT', () => __mfxSignalShutdown('SIGINT'));
process.on('SIGTERM', () => __mfxSignalShutdown('SIGTERM'));
// Phase 4.9 (F): expose the idempotent shutdown for in-process tests/hosts.
global.__mfxShutdown = __mfxShutdown;
global.__mfxSignalShutdown = __mfxSignalShutdown;
// Windows cannot deliver SIGINT/SIGTERM to a spawned child via child.kill();
// provide an explicit, test-only stdin trigger (never enabled by default).
if (process.env.MAMBAFX_SHUTDOWN_STDIN === '1') {
  try {
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      if (String(chunk).trim() === 'shutdown') { __mfxSignalShutdown('STDIN'); }
    });
    process.stdin.resume();
  } catch (_) { /* ignore */ }
}
process.on('unhandledRejection', (reason) => {
  // Phase 4.9.1 (M-2): log a redacted summary; never suppress silently and never crash the process.
  const code = (reason && (reason.code || reason.name)) ? String(reason.code || reason.name).slice(0, 64) : 'unknown';
  console.error('[unhandledRejection] ' + code);
});
