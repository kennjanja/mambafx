// STEP 6 Stage 4 — MambaFX operational account-synchronization orchestrator.
//
// Bounded, strictly READ-ONLY monitor over the SAT account-sync status endpoint
// (loopback-only, bearer-authenticated). It builds one truthful operational
// status projection for the unified MambaFX app, explicitly distinguishing:
//   intended account / browser-observed account / navigation outcome /
//   synchronization comparison / authoritative identity (ALWAYS unavailable).
//
// It NEVER owns or controls the browser, NEVER creates a second Deriv connection
// or OAuth flow, NEVER signs an intent, and NEVER grants execution authority.
// A synchronization / observation match is NOT verified identity and NOT
// permission to trade. DERIV-AUTH-ACCOUNT-BINDING-001 remains OPEN — EXTERNAL.
//
// Uses ONLY Node built-ins (global fetch). No new dependency.

import { isLoopbackUrl } from './browserOwnerClient.mjs';

export const ACCOUNT_SYNC_STATUS_PATH = '/v1/browser/account-sync-status';

export const IDENTITY_UNAVAILABLE = 'UNAVAILABLE';
export const EXTERNAL_BINDING = 'OPEN — EXTERNAL';

const FORBIDDEN_KEYS = ['cookie', 'token', 'oauth', 'password', 'secret', 'credential', 'authorization'];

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

/** Immutable safety envelope echoed on every projection. */
function _safetyEnvelope() {
  return {
    deriv_account_identity: IDENTITY_UNAVAILABLE,
    deriv_auth_account_binding: EXTERNAL_BINDING,
    account_binding_status: EXTERNAL_BINDING,
    comparison_is_identity_verification: false,
    target_is_verified_identity: false,
    execution_authorized: false,
    purchase_capability: false,
    identity_available: false,
  };
}

/**
 * Normalize a SAT account-sync-status payload into a bounded operational display
 * projection. Never promotes an observation match to identity/execution. If the
 * payload claims identity/execution capability, the projection fails closed.
 */
export function projectAccountSyncStatus(data) {
  const out = {
    ok: false,
    error: null,
    ..._safetyEnvelope(),
    sync_state: 'SYNC_UNCONFIRMED',
    intended_account: null,
    observed_account: null,
    navigation_result: null,
    observation_match: null,
    observation_current: false,
    browser_connected: false,
    interrupted_operation_count: 0,
    recovery_status: null,
    superseded_count: 0,
    mismatch_count: 0,
    last_success_observed_at_ms: null,
    selector_compatibility: null,
    checked_at_ms: null,
    message: 'Account synchronization status is not verified Deriv identity and not execution authorization. '
      + 'DERIV_ACCOUNT_IDENTITY = UNAVAILABLE; DERIV-AUTH-ACCOUNT-BINDING-001 OPEN — EXTERNAL.',
  };
  if (!data || typeof data !== 'object') {
    out.error = 'malformed_status';
    return out;
  }
  // Fail closed on any capability/identity claim.
  if (data.execution_authorized === true || data.purchase_capability === true
      || data.comparison_is_identity_verification === true
      || data.target_is_verified_identity === true
      || (data.deriv_account_identity && data.deriv_account_identity !== IDENTITY_UNAVAILABLE)) {
    out.error = 'unexpected_capability_claim';
    return out;
  }
  const safe = _stripSensitive(data);
  out.ok = true;
  out.sync_state = safe.sync_state || 'SYNC_UNCONFIRMED';
  out.intended_account = safe.intended_target || null;
  out.observed_account = safe.observed_account || null;
  out.navigation_result = safe.navigation_result || null;
  out.observation_match = safe.observation_match || null;
  out.observation_current = safe.observation_current === true;
  out.browser_connected = safe.browser_connected === true;
  out.interrupted_operation_count = Number(safe.interrupted_operation_count || 0);
  out.recovery_status = safe.recovery_status || null;
  out.superseded_count = Number(safe.superseded_count || 0);
  out.mismatch_count = Number(safe.mismatch_count || 0);
  out.last_success_observed_at_ms = safe.last_success_observed_at_ms ?? null;
  out.selector_compatibility = safe.selector_compatibility || null;
  out.checked_at_ms = safe.checked_at_ms ?? null;
  // Re-assert safety constants unconditionally (never overridden by input).
  Object.assign(out, _safetyEnvelope());
  return out;
}

/**
 * Create a bounded read-only account-sync orchestrator/monitor.
 *
 * opts: { baseUrl, token, fetchImpl, timeoutMs, enabled, pollIntervalMs,
 *         maxInFlight, forceEnabled }
 */
export function createAccountSyncOrchestrator(opts = {}) {
  const baseUrl = String(opts.baseUrl || '').replace(/\/+$/, '');
  const token = String(opts.token || '');
  const timeoutMs = Number(opts.timeoutMs || 5000);
  const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  const enabled = opts.enabled !== undefined
    ? Boolean(opts.enabled)
    : Boolean(baseUrl && token && isLoopbackUrl(baseUrl));
  const pollIntervalMs = Number(opts.pollIntervalMs || 5000);
  const maxInFlight = 1; // single-flight monitoring: no overlapping polls

  let pollTimer = null;
  let polling = false;
  let inFlight = 0;
  let lastProjection = null;
  let lastError = null;

  function _base() {
    return {
      ok: false,
      error: null,
      ..._safetyEnvelope(),
      sync_state: 'SYNC_UNCONFIRMED',
      enabled,
      loopback: isLoopbackUrl(baseUrl),
      execution_authorized: false,
      purchase_capability: false,
    };
  }

  /** One read-only GET of the SAT account-sync status. Never mutates. */
  async function fetchStatus() {
    if (!enabled && !opts.forceEnabled) {
      const r = { ..._base(), error: 'account_sync_disabled' };
      lastError = r.error;
      return r;
    }
    if (!isLoopbackUrl(baseUrl)) {
      const r = { ..._base(), error: 'non_loopback_target' };
      lastError = r.error;
      return r;
    }
    if (!fetchImpl) {
      const r = { ..._base(), error: 'fetch_unavailable' };
      lastError = r.error;
      return r;
    }
    if (inFlight > 0) {
      // Duplicate concurrent monitoring request prevented.
      return { ..._base(), ok: false, error: 'monitor_in_flight', data: lastProjection };
    }
    inFlight += 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(baseUrl + ACCOUNT_SYNC_STATUS_PATH, {
        method: 'GET',
        headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
        signal: controller.signal,
      });
      const status = res && res.status ? res.status : 0;
      if (status === 401 || status === 403) {
        lastError = 'unauthorized';
        return { ..._base(), error: 'unauthorized', status };
      }
      if (!res.ok) {
        lastError = 'http_' + status;
        return { ..._base(), error: 'http_' + status, status };
      }
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      const projection = projectAccountSyncStatus(data);
      lastProjection = projection;
      lastError = projection.ok ? null : projection.error;
      return { ..._base(), ok: projection.ok, error: projection.error, status, ...projection };
    } catch (err) {
      lastError = err && err.name === 'AbortError' ? 'timeout' : 'fetch_failed';
      return { ..._base(), error: lastError };
    } finally {
      clearTimeout(timer);
      inFlight = Math.max(0, inFlight - 1);
    }
  }

  /** Latest cached projection (read-only). */
  function status() {
    return {
      ..._base(),
      in_flight: inFlight > 0,
      max_in_flight: maxInFlight,
      polling,
      last_error: lastError,
      projection: lastProjection,
    };
  }

  /** Start a bounded read-only poll. Idempotent: a second start is a no-op. */
  function startMonitoring(onTick) {
    if (pollTimer) return { ok: true, already: true };
    polling = true;
    pollTimer = setInterval(async () => {
      const res = await fetchStatus();
      if (typeof onTick === 'function') {
        try { onTick(res); } catch (_) { /* never let a consumer break polling */ }
      }
    }, pollIntervalMs);
    if (pollTimer && typeof pollTimer.unref === 'function') pollTimer.unref();
    return { ok: true, already: false };
  }

  /** Stop the poll and clear timers (bounded cleanup). */
  function stopMonitoring() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    polling = false;
    return { ok: true };
  }

  return {
    fetchStatus,
    status,
    startMonitoring,
    stopMonitoring,
    enabled,
    maxInFlight,
    enabledForEnv: () => String(process.env.MAMBAFX_ACCOUNT_SYNC_ENABLED || '').trim() === '1',
  };
}

export default createAccountSyncOrchestrator;
