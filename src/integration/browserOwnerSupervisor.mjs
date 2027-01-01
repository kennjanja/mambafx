// STEP 6 Stage 2 — MambaFX BrowserOwner supervisor (status-only).
//
// Observes the SAT-owned BrowserOwner and reports status to the unified app.
// It NEVER owns, starts, stops or controls the browser, never grants execution
// authority, and never treats status as authorization. It only reads.

import { BrowserOwnerClient } from './browserOwnerClient.mjs';

export function createBrowserOwnerSupervisor(opts = {}) {
  const client = opts.client || new BrowserOwnerClient({
    baseUrl: opts.baseUrl || process.env.SUPER_AI_TRADER_BASE_URL || '',
    token: opts.token || process.env.MAMBAFX_API_TOKEN || '',
    timeoutMs: Number(opts.timeoutMs || process.env.SUPER_AI_TRADER_TIMEOUT_MS || 5000),
    fetchImpl: opts.fetchImpl,
  });

  function enabledForEnv() {
    return String(process.env.MAMBAFX_BROWSER_STATUS_ENABLED || '').trim() === '1';
  }

  async function status() {
    if (!enabledForEnv() && !opts.forceEnabled) {
      return { ok: false, error: 'browser_status_disabled', status: 0, data: null };
    }
    const res = await client.status();
    if (!res || !res.ok || !res.data) {
      return { ok: false, error: (res && res.error) || 'unavailable', status: res ? res.status : 0, data: null };
    }
    // Status-only projection. Never an execution-authorizing verdict.
    const d = res.data;
    return {
      ok: true,
      error: null,
      status: res.status,
      data: {
        state: d.state,
        connected: d.connected,
        enabled: d.enabled,
        engine: d.engine,
        generation: d.generation,
        seq: d.seq,
        read_only: d.read_only === true,
        purchase_capability: false,
        observed_at: d.observed_at,
      },
      execution_authorized: false,
    };
  }

  /** Read-only health/session/account/dtrader projections. */
  async function observe(kind) {
    if (!enabledForEnv() && !opts.forceEnabled) {
      return { ok: false, error: 'browser_status_disabled', status: 0, data: null };
    }
    return client.observe(kind);
  }

  return { client, status, observe, enabledForEnv };
}