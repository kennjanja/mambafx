// STEP 6 Stage 2 - MambaFX read-only BrowserOwner client/supervisor tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserOwnerClient, isLoopbackUrl } from '../../src/integration/browserOwnerClient.mjs';
import { createBrowserOwnerSupervisor } from '../../src/integration/browserOwnerSupervisor.mjs';

test('isLoopbackUrl accepts loopback only', () => {
  assert.equal(isLoopbackUrl('http://127.0.0.1:8765'), true);
  assert.equal(isLoopbackUrl('http://localhost:8765'), true);
  assert.equal(isLoopbackUrl('http://[::1]:8765'), true);
  assert.equal(isLoopbackUrl('http://evil.example'), false);
  assert.equal(isLoopbackUrl(''), false);
});

test('client refuses non-loopback target (fail closed)', async () => {
  const c = new BrowserOwnerClient({ baseUrl: 'http://evil.example', token: 'x', fetchImpl: async () => { throw new Error('should not call'); } });
  c.enabled = true;
  const r = await c.observe('status');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'non_loopback_target');
});

test('client rejects unknown observation kind', async () => {
  const c = new BrowserOwnerClient({ baseUrl: 'http://127.0.0.1:8765', token: 'x', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }) });
  const r = await c.observe('buy');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'unsupported_observation_kind');
});

test('client rejects unauthorized (mapped to error, no data)', async () => {
  const c = new BrowserOwnerClient({ baseUrl: 'http://127.0.0.1:8765', token: 'x', fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) }) });
  const r = await c.status();
  assert.equal(r.ok, false);
  assert.equal(r.error, 'unauthorized');
  assert.equal(r.data, null);
});

test('client rejects response claiming purchase capability', async () => {
  const c = new BrowserOwnerClient({ baseUrl: 'http://127.0.0.1:8765', token: 'x', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ state: 'RUNNING', purchase_capability: true }) }) });
  const r = await c.status();
  assert.equal(r.ok, false);
  assert.equal(r.error, 'unexpected_capability_claim');
});

test('client strips sensitive keys from response', async () => {
  const c = new BrowserOwnerClient({ baseUrl: 'http://127.0.0.1:8765', token: 'x', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ state: 'RUNNING', cookies: 'secret', token: 'abc', nested: { password: 'p' } }) }) });
  const r = await c.status();
  assert.equal(r.ok, true);
  assert.equal('cookies' in r.data, false);
  assert.equal('token' in r.data, false);
  assert.equal('password' in r.data.nested, false);
});

test('supervisor status is status-only and never execution_authorized', async () => {
  const sup = createBrowserOwnerSupervisor({ baseUrl: 'http://127.0.0.1:8765', token: 'x', forceEnabled: true, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ state: 'RUNNING', connected: true, purchase_capability: false, read_only: true, generation: 1, seq: 2 }) }) });
  const out = await sup.status();
  assert.equal(out.ok, true);
  assert.equal(out.execution_authorized, false);
  assert.equal(out.data.purchase_capability, false);
});

test('supervisor disabled by default (no request)', async () => {
  const prev = process.env.MAMBAFX_BROWSER_STATUS_ENABLED;
  delete process.env.MAMBAFX_BROWSER_STATUS_ENABLED;
  let called = false;
  const sup = createBrowserOwnerSupervisor({ baseUrl: 'http://127.0.0.1:8765', token: 'x', fetchImpl: async () => { called = true; return { ok: true, status: 200, json: async () => ({}) }; } });
  const out = await sup.status();
  assert.equal(out.ok, false);
  assert.equal(out.error, 'browser_status_disabled');
  assert.equal(called, false);
  if (prev !== undefined) process.env.MAMBAFX_BROWSER_STATUS_ENABLED = prev;
});