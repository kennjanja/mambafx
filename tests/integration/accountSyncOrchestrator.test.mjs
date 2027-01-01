// STEP 6 Stage 4 - MambaFX account-sync orchestrator (bounded, read-only) tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAccountSyncOrchestrator, projectAccountSyncStatus,
  ACCOUNT_SYNC_STATUS_PATH, IDENTITY_UNAVAILABLE, EXTERNAL_BINDING,
} from '../../src/integration/accountSyncOrchestrator.mjs';

function _okRes(body) {
  return { ok: true, status: 200, json: async () => body };
}

test('identity is explicitly unavailable in every projection', () => {
  const p = projectAccountSyncStatus({ sync_state: 'ACCOUNT_MATCHED', observation_match: 'MATCHED' });
  assert.equal(p.deriv_account_identity, IDENTITY_UNAVAILABLE);
  assert.equal(p.deriv_auth_account_binding, EXTERNAL_BINDING);
  assert.equal(p.identity_available, false);
  assert.equal(p.comparison_is_identity_verification, false);
  assert.equal(p.execution_authorized, false);
  assert.equal(p.purchase_capability, false);
});

test('observation match does not become identity or execution', () => {
  const p = projectAccountSyncStatus({
    sync_state: 'SELECTION_COMPLETED_UNVERIFIED', observation_match: 'MATCHED',
    observation_current: true, browser_connected: true,
  });
  assert.equal(p.ok, true);
  assert.equal(p.observation_match, 'MATCHED');
  assert.equal(p.execution_authorized, false);
  assert.equal(p.purchase_capability, false);
  assert.equal(p.target_is_verified_identity, false);
  assert.equal(p.identity_available, false);
});

test('fails closed on unexpected capability claim', () => {
  const p = projectAccountSyncStatus({ sync_state: 'ACCOUNT_MATCHED', execution_authorized: true });
  assert.equal(p.ok, false);
  assert.equal(p.error, 'unexpected_capability_claim');
  assert.equal(p.execution_authorized, false);
});

test('fails closed on a non-UNAVAILABLE identity claim', () => {
  const p = projectAccountSyncStatus({ deriv_account_identity: 'VERIFIED' });
  assert.equal(p.ok, false);
  assert.equal(p.error, 'unexpected_capability_claim');
  assert.equal(p.deriv_account_identity, IDENTITY_UNAVAILABLE);
});

test('malformed payload fails closed', () => {
  assert.equal(projectAccountSyncStatus(null).ok, false);
  assert.equal(projectAccountSyncStatus('nope').error, 'malformed_status');
});

test('disabled by default (no baseUrl/token -> not enabled)', async () => {
  const o = createAccountSyncOrchestrator({});
  assert.equal(o.enabled, false);
  const r = await o.fetchStatus();
  assert.equal(r.ok, false);
  assert.equal(r.error, 'account_sync_disabled');
});

test('refuses non-loopback target (fail closed)', async () => {
  const o = createAccountSyncOrchestrator({
    baseUrl: 'http://evil.example', token: 'x', forceEnabled: true,
    fetchImpl: async () => { throw new Error('should not call'); },
  });
  const r = await o.fetchStatus();
  assert.equal(r.ok, false);
  assert.equal(r.error, 'non_loopback_target');
});

test('reads SAT account-sync-status over loopback with bearer and projects', async () => {
  let seenUrl = null; let seenAuth = null; let seenMethod = null;
  const o = createAccountSyncOrchestrator({
    baseUrl: 'http://127.0.0.1:8765', token: 'tok', forceEnabled: true,
    fetchImpl: async (url, init) => {
      seenUrl = url; seenAuth = init.headers.Authorization; seenMethod = init.method;
      return _okRes({
        sync_state: 'ACCOUNT_MATCHED', observation_match: 'MATCHED', observation_current: true,
        browser_connected: true, intended_target: { account_id: 'CR1', account_type: 'demo', currency: 'USD' },
        observed_account: { account_id: 'CR1', account_type: 'demo', currency: 'USD' },
        interrupted_operation_count: 0, superseded_count: 1, mismatch_count: 0,
        recovery_status: 'CLEAN', last_success_observed_at_ms: 123,
        selector_compatibility: { compatibility_status: 'SUPPORTED', compatible: true },
      });
    },
  });
  const r = await o.fetchStatus();
  assert.equal(seenUrl, 'http://127.0.0.1:8765' + ACCOUNT_SYNC_STATUS_PATH);
  assert.equal(seenAuth, 'Bearer tok');
  assert.equal(seenMethod, 'GET'); // read-only, never mutating
  assert.equal(r.ok, true);
  assert.equal(r.sync_state, 'ACCOUNT_MATCHED');
  assert.equal(r.intended_account.account_id, 'CR1');
  assert.equal(r.observed_account.account_id, 'CR1');
  assert.equal(r.execution_authorized, false);
  assert.equal(r.deriv_account_identity, IDENTITY_UNAVAILABLE);
});

test('maps unauthorized and errors without data', async () => {
  const o = createAccountSyncOrchestrator({
    baseUrl: 'http://127.0.0.1:8765', token: 'x', forceEnabled: true,
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) }),
  });
  const r = await o.fetchStatus();
  assert.equal(r.ok, false);
  assert.equal(r.error, 'unauthorized');
});

test('strips sensitive keys from a response before projecting', async () => {
  const o = createAccountSyncOrchestrator({
    baseUrl: 'http://127.0.0.1:8765', token: 'x', forceEnabled: true,
    fetchImpl: async () => _okRes({ sync_state: 'ACCOUNT_MATCHED', cookie: 'abc', token: 'zzz', secret: 'q' }),
  });
  const r = await o.fetchStatus();
  assert.equal(r.ok, true);
  assert.equal(JSON.stringify(r).includes('abc'), false);
  assert.equal(JSON.stringify(r).includes('zzz'), false);
});

test('monitor is single-flight: concurrent calls are prevented', async () => {
  let resolveFetch;
  const o = createAccountSyncOrchestrator({
    baseUrl: 'http://127.0.0.1:8765', token: 'x', forceEnabled: true,
    fetchImpl: () => new Promise((res) => { resolveFetch = () => res(_okRes({ sync_state: 'SYNC_UNCONFIRMED' })); }),
  });
  const p1 = o.fetchStatus();
  const r2 = await o.fetchStatus(); // while first in flight
  assert.equal(r2.ok, false);
  assert.equal(r2.error, 'monitor_in_flight');
  resolveFetch();
  const r1 = await p1;
  assert.equal(r1.ok, true);
});

test('startMonitoring is idempotent and stopMonitoring cleans timers', () => {
  const o = createAccountSyncOrchestrator({
    baseUrl: 'http://127.0.0.1:8765', token: 'x', forceEnabled: true, pollIntervalMs: 100000,
    fetchImpl: async () => _okRes({ sync_state: 'SYNC_UNCONFIRMED' }),
  });
  const a = o.startMonitoring();
  const b = o.startMonitoring();
  assert.equal(a.ok, true);
  assert.equal(b.already, true); // duplicate scheduler prevented
  o.stopMonitoring();
  assert.equal(o.status().polling, false);
});

test('status() is read-only and never execution-authorizing', () => {
  const o = createAccountSyncOrchestrator({ baseUrl: 'http://127.0.0.1:8765', token: 'x', forceEnabled: true });
  const s = o.status();
  assert.equal(s.execution_authorized, false);
  assert.equal(s.purchase_capability, false);
  assert.equal(s.deriv_account_identity, IDENTITY_UNAVAILABLE);
  assert.equal(s.max_in_flight, 1);
});
