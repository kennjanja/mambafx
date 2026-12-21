/**
 * Phase 4.8 - Category 1 preparation API (STANDALONE ROUTE HANDLER).
 *
 * IMPORTANT: This handler is intentionally NOT wired into server.js in Phase
 * 4.8. The existing local server exposes routes without application
 * authentication (CORS `*`), so attaching a preparation API there would cross
 * the security boundary. Until an authenticated application surface exists,
 * this module provides a pure, testable preparation-only request handler that
 * exposes NO privileged object, NO filesystem path, NO capability, NO grant,
 * NO submission lock and NO browser handle.
 *
 * It implements preparation endpoints ONLY:
 *   POST   /api/preparation/requests          - submit a preparation request
 *   GET    /api/preparation/requests/:id      - retrieve status (read-only)
 *   GET    /api/preparation/history           - recent history (read-only)
 *   POST   /api/preparation/requests/:id/cancel - cancel a preparation
 *   GET    /api/preparation/scheduler         - scheduler status (read-only)
 *
 * It contains NO execution or purchase endpoint and has NO dependency on
 * ExecutionSafety, authorizationPolicy or Playwright.
 */

export const PREPARATION_ROUTE_PREFIX = '/api/preparation';

function safeJson(body) {
  return JSON.parse(body);
}

function respond(handler) {
  return { status: handler.status, body: handler.body };
}

// Phase 4.9.3 F-01: server.js decodes the pathname once before delegating, so a raw
// "%25" arrives here as a bare "%". Decoding it again in the route throws URIError
// and previously escaped as a generic 500. Decode exactly once more: malformed
// encoding (or a lone "%" that cannot be decoded) is a controlled 400 invalid_id;
// valid percent-encoding (e.g. "%31" -> "1") keeps working; ids that legitimately
// contain "%" are sent as "%25" and survive this single decode as "%".
function safeDecodeSegment(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  try { return decodeURIComponent(raw); } catch { return null; }
}

// Phase 4.9 (A6): never expose lease/fencing internals at the HTTP boundary.
// The scheduler status recent[].outcome can carry the manager's internal record.
// This recursively strips internal-only fields from any public response.
const __INTERNAL_FIELDS = new Set([
  'fencing_token', 'lease_owner_id', 'lease_acquired_at', 'lease_expires_at',
  'owner_id', 'job', 'ctx', 'abortSignal',
]);
function publicSanitize(value, depth = 0) {
  if (depth > 12 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => publicSanitize(v, depth + 1));
  const out = {};
  for (const k of Object.keys(value)) {
    if (__INTERNAL_FIELDS.has(k)) continue;
    out[k] = publicSanitize(value[k], depth + 1);
  }
  return out;
}

/**
 * Create a preparation route handler bound to a PreparationManager.
 * The handler accepts a normalized request descriptor
 *   { method, path, body (string|object) }
 * and returns { status, body } — no http objects, no side-channel access.
 */
// Phase 4.9.1 (L-1): in production mode the scheduler's static banner is the
// development-only mock banner. Never present it as a production state: replace
// it with an explicit production banner when the manager is in production mode.
const PRODUCTION_READINESS_BANNER = 'PRODUCTION_READINESS - DTRADER VERIFIER UNAVAILABLE';
function productionBannerFor(manager, sanitizedScheduler) {
  if (!sanitizedScheduler || typeof sanitizedScheduler !== 'object') return sanitizedScheduler;
  if (manager && manager._production_mode === true && typeof sanitizedScheduler.banner === 'string' && sanitizedScheduler.banner.indexOf('MOCK_READINESS_ONLY') !== -1) {
    return { ...sanitizedScheduler, banner: PRODUCTION_READINESS_BANNER };
  }
  return sanitizedScheduler;
}

export function createPreparationRouter(manager) {
  if (!manager || typeof manager.requestPreparation !== 'function') {
    throw new TypeError('createPreparationRouter: manager required');
  }

  return async function handlePreparationRoute(req) {
    const method = String(req.method || '').toUpperCase();
    const path = String(req.path || '');

    if (!path.startsWith(PREPARATION_ROUTE_PREFIX)) {
      return respond({ status: 404, body: { ok: false, error: 'not_found' } });
    }
    let rest = path.slice(PREPARATION_ROUTE_PREFIX.length);
    // Phase 4.9 (Workstream A): additive path aliases for the authenticated
    // application gateway. These do NOT change the existing contract; they
    // let the public /api/preparation/* surface use REST nouns while the
    // original /requests, /history, /scheduler routes keep working unchanged.
    //   POST /preparations            -> POST /requests
    //   GET  /preparations/:id        -> GET  /requests/:id
    //   POST /cancel  { preparation_id } -> POST /requests/:id/cancel
    //   GET  /status                  -> GET  /scheduler
    if (method === 'POST' && (rest === '/preparations' || rest === '/preparations/')) rest = '/requests';
    let mAlias = rest.match(/^\/preparations\/([^/]+)$/);
    if (mAlias) rest = '/requests/' + mAlias[1];
    if (method === 'GET' && (rest === '/status' || rest === '/status/')) rest = '/scheduler';
    if (method === 'POST' && (rest === '/cancel' || rest === '/cancel/')) {
      let body;
      try { body = typeof req.body === 'string' ? safeJson(req.body) : req.body; }
      catch { return respond({ status: 400, body: { ok: false, error: 'invalid_json' } }); }
      const cid = body && body.preparation_id;
      if (!cid || typeof cid !== 'string') return respond({ status: 400, body: { ok: false, error: 'preparation_id_required' } });
      const existing = typeof manager.getPreparation === 'function' ? manager.getPreparation(cid) : null;
      if (!existing) return respond({ status: 404, body: { ok: false, error: 'not_found' } });
      const cres = manager.cancelPreparation(cid);
      return respond({ status: cres.ok ? 200 : 409, body: publicSanitize(cres) });
    }

    // POST /requests  -> submit preparation request
    if (method === 'POST' && (rest === '/requests' || rest === '/requests/')) {
      let payload;
      try {
        payload = typeof req.body === 'string' ? safeJson(req.body) : req.body;
      } catch {
        return respond({ status: 400, body: { ok: false, error: 'invalid_json' } });
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return respond({ status: 400, body: { ok: false, error: 'invalid_request' } });
      }
      const result = await manager.requestPreparation(payload);
      const status = result && result.ok === false ? 422 : 200;
      // Phase 4.9.3 F-07: apply the same production banner transform as /health, /scheduler
      // and /status so the POST response never reports the mock banner in production.
      const sanitized = publicSanitize(result);
      if (sanitized && typeof sanitized === 'object' && sanitized.scheduler) {
        sanitized.scheduler = productionBannerFor(manager, sanitized.scheduler);
      }
      return respond({ status, body: sanitized });
    }

    // GET /requests/:id -> status
    let m = rest.match(/^\/requests\/([^/]+)$/);
    if (method === 'GET' && m) {
      const id = safeDecodeSegment(m[1]);
      if (id === null) return respond({ status: 400, body: { ok: false, error: 'invalid_id' } });
      const rec = manager.getPreparation(id);
      if (!rec) return respond({ status: 404, body: { ok: false, error: 'not_found' } });
      return respond({ status: 200, body: { ok: true, preparation: publicSanitize(rec) } });
    }

    // POST /requests/:id/cancel -> cancel
    m = rest.match(/^\/requests\/([^/]+)\/cancel$/);
    if (method === 'POST' && m) {
      const id = safeDecodeSegment(m[1]);
      if (id === null) return respond({ status: 400, body: { ok: false, error: 'invalid_id' } });
      const result = manager.cancelPreparation(id);
      return respond({ status: result.ok ? 200 : 409, body: publicSanitize(result) });
    }

    // GET /health -> preparation subsystem health (Phase 4.9 A2). Read-only;
    // never exposes lease/fencing internals, DB paths or repository objects.
    if (method === 'GET' && (rest === '/health' || rest === '/health/')) {
      const sched = typeof manager.getSchedulerStatus === 'function' ? manager.getSchedulerStatus() : null;
      const unavailable = manager._readiness_verifier_unavailable === true;
      return respond({
        status: 200,
        body: {
          ok: true,
          subsystem: 'preparation',
          scheduler: productionBannerFor(manager, publicSanitize(sched)),
          readiness_verifier_unavailable: unavailable,
          readiness_verifier_outcome: unavailable ? 'unavailable' : 'verifier',
          execution_authorized: false,
        },
      });
    }

    // GET /history -> recent history
    if (method === 'GET' && (rest === '/history' || rest === '/history/')) {
      return respond({ status: 200, body: { ok: true, history: publicSanitize(manager.getHistory({ limit: 50 })) } });
    }

    // GET /scheduler -> scheduler status
    if (method === 'GET' && (rest === '/scheduler' || rest === '/scheduler/')) {
      return respond({ status: 200, body: { ok: true, scheduler: productionBannerFor(manager, publicSanitize(manager.getSchedulerStatus())) } });
    }

    return respond({ status: 404, body: { ok: false, error: 'not_found' } });
  };
}

export default createPreparationRouter;