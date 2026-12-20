// STEP 2 — feedback route reachability through the REAL server.js process.
//
// Audit correction: the /api/sat/ session-auth gate previously shadowed
// POST /api/sat/feedback and GET /api/sat/feedback/config, so a SAT-signed
// feedback request (no MambaFX session cookie) was rejected 401 before the
// HMAC receiver ran. These tests boot the actual MambaFX server.js (temp data
// dir, temp feedback secret, no execution) and exercise the real HTTP routing:
//
//   1. valid HMAC-signed feedback, NO session cookie  -> 200 { acknowledged: true }
//   2. invalid signature                               -> 401 invalid_signature
//   3. stale timestamp                                 -> 401 timestamp_expired
//   4. replayed event                                  -> 409 replay_detected
//   5. protected /api/sat/ route without a session     -> 401 unauthenticated
//   6. /api/sat/feedback/config exposes no secrets
//
// The request must reach the real receiver wired into server.js (not a
// separately hosted mock handler).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import nodeCrypto from 'node:crypto';

import {
  signFeedback, FEEDBACK_RECEIVE_PATH,
  FEEDBACK_SIGNATURE_HEADER, FEEDBACK_TIMESTAMP_HEADER,
} from '../../src/integration/feedbackReceiver.mjs';

if (!globalThis.crypto || !globalThis.crypto.subtle) globalThis.crypto = nodeCrypto.webcrypto;

const MFX_ROOT = process.cwd();
const SECRET = 'z'.repeat(40);          // test-only signing secret (never production)
const NOW = Date.now();

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    srv.on('error', reject);
  });
}
function rmTolerant(dir) {
  for (let i = 0; i < 5; i += 1) { try { rmSync(dir, { recursive: true, force: true }); return; } catch { /* WAL */ } }
}
async function waitUp(url, tries = 200) {
  for (let i = 0; i < tries; i += 1) {
    try { const r = await fetch(url); if (r.status < 500) return true; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

/** Boot the REAL server.js as a child process with an isolated data dir + feedback receiver. */
async function bootMfxServer(t) {
  const port = await freePort();
  const dataDir = mkdtempSync(path.join(tmpdir(), 'mfx-live-feedback-'));
  t.after(() => rmTolerant(dataDir));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: MFX_ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port), MAMBAFX_PROXY_PORT: String(port), MAMBAFX_PROXY_HOST: '127.0.0.1',
      MAMBAFX_DATA_DIR: dataDir,
      MAMBAFX_AUTH_DB: path.join(dataDir, 'auth.sqlite'),
      MAMBAFX_PREPARATION_DB: path.join(dataDir, 'preparation.sqlite'),
      // feedback receiver ENABLED for this isolated test process only
      MAMBAFX_FEEDBACK_RECEIVE_ENABLED: '1',
      MAMBAFX_FEEDBACK_SECRET: SECRET,
      // submission stays disabled: this test only exercises the feedback route
      MAMBAFX_INSTRUCTION_SUBMIT_ENABLED: '0',
    }),
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  child.stdout.on('data', () => {});
  t.after(() => { try { child.kill(); } catch { /* already exited */ } });
  const base = `http://127.0.0.1:${port}`;
  assert.ok(await waitUp(base + '/api/auth/session'), 'MambaFX server did not start');
  return { base, port, dataDir };
}

function feedbackEvent(over = {}) {
  return {
    event_id: 'evt-live-1', event_type: 'VALIDATED', instruction_id: 'mfxp-' + 'a'.repeat(32),
    source_id: 'MAMBAFX', contract_id: null, outcome: null, profit_loss: null,
    metadata: { execution_status: 'NOT_EXECUTED' }, timestamp: new Date(NOW - 1000).toISOString(),
    ...over,
  };
}

/** Sign a payload exactly as the SAT feedback outbox does (HMAC over <ts>.<raw body>). */
function signedRequest(payload, { timestamp = String(NOW), secret = SECRET } = {}) {
  const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
  const signature = signFeedback(secret, timestamp, rawBody);
  return {
    rawBody,
    headers: {
      'Content-Type': 'application/json',
      [FEEDBACK_TIMESTAMP_HEADER]: timestamp,
      [FEEDBACK_SIGNATURE_HEADER]: signature,
    },
  };
}

async function postFeedback(base, { rawBody, headers }) {
  const resp = await fetch(base + FEEDBACK_RECEIVE_PATH, {
    method: 'POST', headers, body: rawBody,
  });
  let body = null; try { body = await resp.json(); } catch { /* non-json */ }
  return { status: resp.status, body };
}

test('STEP 2 live: valid SAT-signed feedback WITHOUT a session reaches the real receiver (200 acknowledged)', async (t) => {
  const { base } = await bootMfxServer(t);
  const req = signedRequest(feedbackEvent());
  // no cookie, no CSRF header — HMAC only
  const r = await postFeedback(base, req);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.acknowledged, true);
  assert.equal(r.body.applied, true);
  assert.equal(r.body.instruction_id, 'mfxp-' + 'a'.repeat(32));
  assert.equal(r.body.state, 'VALIDATED');
});

test('STEP 2 live: invalid HMAC signature is rejected (401 invalid_signature) and never acknowledged', async (t) => {
  const { base } = await bootMfxServer(t);
  const req = signedRequest(feedbackEvent({ event_id: 'evt-live-bad' }), { secret: 'x'.repeat(40) });
  const r = await postFeedback(base, req);
  assert.equal(r.status, 401, JSON.stringify(r.body));
  assert.equal(r.body.acknowledged, undefined);
  assert.equal(r.body.error, 'invalid_signature');
});

test('STEP 2 live: stale timestamp is rejected (401 timestamp_expired)', async (t) => {
  const { base } = await bootMfxServer(t);
  const staleTs = String(NOW - (10 * 60 * 1000)); // 10 minutes old (> 300 s skew)
  const req = signedRequest(feedbackEvent({ event_id: 'evt-live-stale' }), { timestamp: staleTs });
  const r = await postFeedback(base, req);
  assert.equal(r.status, 401, JSON.stringify(r.body));
  assert.equal(r.body.error, 'timestamp_expired');
});

test('STEP 2 live: replayed event is rejected (409 replay_detected)', async (t) => {
  const { base } = await bootMfxServer(t);
  const req = signedRequest(feedbackEvent({ event_id: 'evt-live-replay' }));
  const first = await postFeedback(base, req);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const replay = await postFeedback(base, req);
  assert.equal(replay.status, 409, JSON.stringify(replay.body));
  assert.equal(replay.body.error, 'replay_detected');
});

test('STEP 2 live: protected /api/sat/ route WITHOUT a session is still rejected (401)', async (t) => {
  const { base } = await bootMfxServer(t);
  // /api/sat/config is a protected route (not the feedback route)
  const cfg = await fetch(base + '/api/sat/config', { headers: { Origin: base } });
  assert.equal(cfg.status, 401);
  // /api/sat/orchestrate POST without session is also rejected (auth gate/same-origin)
  const orch = await fetch(base + '/api/sat/orchestrate', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: '{}',
  });
  assert.equal(orch.status, 401);
});

test('STEP 2 live: feedback config response exposes no secrets or signing credentials', async (t) => {
  const { base } = await bootMfxServer(t);
  const resp = await fetch(base + '/api/sat/feedback/config', { headers: { Origin: base } });
  assert.equal(resp.status, 200);
  const text = await resp.text();
  assert.equal(text.includes(SECRET), false, 'signing secret must never be exposed');
  assert.equal(/"secret"/i.test(text), false);
  assert.equal(/MAMBAFX_FEEDBACK_SECRET/.test(text), false);
  const body = JSON.parse(text);
  assert.equal(body.ok, true);
  assert.equal(body.config.enabled, true);
  assert.equal(body.config.endpoint, FEEDBACK_RECEIVE_PATH);
  assert.equal(body.config.algorithm, 'HMAC-SHA256');
});
