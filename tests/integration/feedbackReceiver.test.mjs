// STEP 2 — MambaFX feedback receiver tests: HMAC, timestamp window, replay
// guard, strict schema, lifecycle correlation over HTTP.
// No network, no Deriv, no purchase.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import nodeCrypto from 'node:crypto';

import {
  FeedbackReceiver,
  ReplayStore,
  signFeedback,
  verifyFeedbackRequest,
  validateFeedbackSchema,
  createFeedbackReceiverFromEnv,
  FEEDBACK_RECEIVE_PATH,
  FEEDBACK_SIGNATURE_HEADER,
  FEEDBACK_TIMESTAMP_HEADER,
} from '../../src/integration/feedbackReceiver.mjs';

if (!globalThis.crypto || !globalThis.crypto.subtle) globalThis.crypto = nodeCrypto.webcrypto;

const SECRET = 's'.repeat(40);
const NOW = Date.parse('2026-03-01T12:00:00.000Z');

function tmpReplayFile() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-fb-replay-'));
  return { dir, file: join(dir, 'replay.json'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
const iso = (ms) => new Date(ms).toISOString();

function event(over = {}) {
  return {
    event_id: 'evt-1', event_type: 'EXECUTED', instruction_id: 'mfxp-' + 'a'.repeat(32),
    source_id: 'MAMBAFX', contract_id: 'C-1', outcome: null, profit_loss: null,
    metadata: { execution_status: 'EXECUTED', account_mode: 'DEMO' },
    timestamp: iso(NOW - 1000), ...over,
  };
}

function signedRequest(payload, { at = NOW, secret = SECRET } = {}) {
  const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
  const timestamp = String(at);
  const signature = signFeedback(secret, timestamp, rawBody);
  return { rawBody, headers: { [FEEDBACK_TIMESTAMP_HEADER]: timestamp, [FEEDBACK_SIGNATURE_HEADER]: signature } };
}

function makeReceiver(over = {}) {
  const { file, cleanup } = tmpReplayFile();
  const replayStore = new ReplayStore(file);
  const receiver = new FeedbackReceiver({
    enabled: true, secret: SECRET, now: () => NOW, replayStore, ...over,
  });
  return { receiver, replayStore, cleanup };
}

// ---------------------------------------------------------------------------
// Signature / timestamp / replay / schema
// ---------------------------------------------------------------------------

test('HMAC signature: valid signature accepted; tampered body / wrong secret / malformed rejected', () => {
  const p = event();
  const req = signedRequest(p);
  const ok = verifyFeedbackRequest({ secret: SECRET, rawBody: req.rawBody, timestamp: req.headers[FEEDBACK_TIMESTAMP_HEADER], signature: req.headers[FEEDBACK_SIGNATURE_HEADER], nowMs: NOW });
  assert.equal(ok.ok, true);
  assert.equal(ok.event.event_id, 'evt-1');
  assert.equal(ok.event.event_type, 'EXECUTED');

  // tampered body: signature no longer matches
  const tampered = Buffer.from(JSON.stringify({ ...p, event_type: 'UNCERTAIN' }), 'utf8');
  const t = verifyFeedbackRequest({ secret: SECRET, rawBody: tampered, timestamp: req.headers[FEEDBACK_TIMESTAMP_HEADER], signature: req.headers[FEEDBACK_SIGNATURE_HEADER], nowMs: NOW });
  assert.equal(t.ok, false);
  assert.equal(t.status, 401);
  assert.equal(t.code, 'invalid_signature');

  // wrong secret
  const w = verifyFeedbackRequest({ secret: 'x'.repeat(40), rawBody: req.rawBody, timestamp: req.headers[FEEDBACK_TIMESTAMP_HEADER], signature: req.headers[FEEDBACK_SIGNATURE_HEADER], nowMs: NOW });
  assert.equal(w.code, 'invalid_signature');

  // missing / malformed signature and timestamp
  assert.equal(verifyFeedbackRequest({ secret: SECRET, rawBody: req.rawBody, timestamp: req.headers[FEEDBACK_TIMESTAMP_HEADER], signature: 'zz', nowMs: NOW }).code, 'invalid_signature');
  assert.equal(verifyFeedbackRequest({ secret: SECRET, rawBody: req.rawBody, timestamp: 'abc', signature: req.headers[FEEDBACK_SIGNATURE_HEADER], nowMs: NOW }).code, 'invalid_timestamp');
  assert.equal(verifyFeedbackRequest({ secret: SECRET, rawBody: req.rawBody, timestamp: undefined, signature: undefined, nowMs: NOW }).code, 'invalid_timestamp');

  // secret too short => receiver not configured (fail closed)
  const s = verifyFeedbackRequest({ secret: 'short', rawBody: req.rawBody, timestamp: req.headers[FEEDBACK_TIMESTAMP_HEADER], signature: req.headers[FEEDBACK_SIGNATURE_HEADER], nowMs: NOW });
  assert.equal(s.status, 503);
  assert.equal(s.code, 'feedback_receiver_not_configured');

  // insufficient signature length must not throw in timingSafeEqual
  const short = verifyFeedbackRequest({ secret: SECRET, rawBody: req.rawBody, timestamp: req.headers[FEEDBACK_TIMESTAMP_HEADER], signature: 'a'.repeat(10), nowMs: NOW });
  assert.equal(short.code, 'invalid_signature');
});

test('timestamp window: stale and far-future timestamps are rejected; within skew accepted', () => {
  const p = event();
  const skew = 300_000;
  const fresh = signedRequest(p, { at: NOW - 1000 });
  assert.equal(verifyFeedbackRequest({ secret: SECRET, rawBody: fresh.rawBody, timestamp: fresh.headers[FEEDBACK_TIMESTAMP_HEADER], signature: fresh.headers[FEEDBACK_SIGNATURE_HEADER], nowMs: NOW }).ok, true);

  const stale = signedRequest(p, { at: NOW - skew - 1 });
  const s = verifyFeedbackRequest({ secret: SECRET, rawBody: stale.rawBody, timestamp: stale.headers[FEEDBACK_TIMESTAMP_HEADER], signature: stale.headers[FEEDBACK_SIGNATURE_HEADER], nowMs: NOW });
  assert.equal(s.ok, false);
  assert.equal(s.code, 'timestamp_expired');
  assert.equal(s.status, 401);

  const future = signedRequest(p, { at: NOW + skew + 1 });
  const f = verifyFeedbackRequest({ secret: SECRET, rawBody: future.rawBody, timestamp: future.headers[FEEDBACK_TIMESTAMP_HEADER], signature: future.headers[FEEDBACK_SIGNATURE_HEADER], nowMs: NOW });
  assert.equal(f.ok, false);
  assert.equal(f.code, 'timestamp_in_future');

  // epoch-seconds form (10 digits) is also accepted
  const secs = String(Math.floor(NOW / 1000));
  const raw = Buffer.from(JSON.stringify(p), 'utf8');
  const sigSecs = signFeedback(SECRET, secs, raw);
  assert.equal(verifyFeedbackRequest({ secret: SECRET, rawBody: raw, timestamp: secs, signature: sigSecs, nowMs: NOW }).ok, true);
});

test('schema: closed field set, required fields, known event types, bounded metadata, source lock', () => {
  assert.equal(validateFeedbackSchema(event()).ok, true);
  assert.equal(validateFeedbackSchema(event({ event_type: 'VALIDATED' })).ok, true);
  assert.equal(validateFeedbackSchema(event({ event_type: 'CONTRACT_SETTLED', outcome: 'WIN', profit_loss: 1.5 })).ok, true);

  assert.equal(validateFeedbackSchema(null).code, 'invalid_payload');
  assert.equal(validateFeedbackSchema(event({ extra: 1 })).code, 'unexpected_field:extra');
  assert.equal(validateFeedbackSchema(event({ event_id: '' })).code, 'missing_field:event_id');
  assert.equal(validateFeedbackSchema(event({ instruction_id: 'bad id!' })).code, 'invalid_instruction_id');
  assert.equal(validateFeedbackSchema(event({ source_id: 'OTHER' })).code, 'invalid_source_id');
  assert.equal(validateFeedbackSchema(event({ event_type: 'PURCHASED' })).code, 'invalid_event_type');
  assert.equal(validateFeedbackSchema(event({ timestamp: 'not-a-date' })).code, 'invalid_timestamp_format');
  assert.equal(validateFeedbackSchema(event({ profit_loss: 'big' })).code, 'invalid_profit_loss');
  assert.equal(validateFeedbackSchema(event({ metadata: 'x' })).code, 'invalid_metadata');
  assert.equal(validateFeedbackSchema(event({ metadata: { blob: 'x'.repeat(4000) } })).code, 'metadata_too_large');
  // metadata keys claiming execution state are just data; they never alter the state
  assert.equal(validateFeedbackSchema(event({ event_type: 'VALIDATED', metadata: { execution_status: 'EXECUTED' } })).ok, true);
  // event_type normalized to upper case
  assert.equal(validateFeedbackSchema(event({ event_type: 'executed' })).event.event_type, 'EXECUTED');
});

test('replay guard: duplicate event_id and duplicate signature are rejected (409), persisted durably', async () => {
  const { receiver, replayStore, cleanup } = makeReceiver();
  try {
    await replayStore.load();
    const req1 = signedRequest(event());
    const r1 = await receiver.handleRequest(req1);
    assert.equal(r1.status, 200);
    assert.equal(r1.body.acknowledged, true);
    assert.equal(r1.body.applied, true);
    assert.equal(r1.body.state, 'EXECUTED');

    // exact same request again (same signature, same event id)
    const r2 = await receiver.handleRequest(req1);
    assert.equal(r2.status, 409);
    assert.equal(r2.body.error, 'replay_detected');

    // same event id re-signed with a fresh timestamp/signature => still a replay
    const req3 = signedRequest(event(), { at: NOW });
    const r3 = await receiver.handleRequest(req3);
    assert.equal(r3.status, 409);
    assert.equal(r3.body.error, 'replay_detected');

    // same signature but different payload cannot happen (signature covers body);
    // a DIFFERENT event id signed at the same ts is accepted.
    const r4 = await receiver.handleRequest(signedRequest(event({ event_id: 'evt-2', event_type: 'CONTRACT_SETTLED' })));
    assert.equal(r4.status, 200);

    // durable: a NEW receiver on the SAME store still rejects the first event
    const store2 = new ReplayStore(replayStore.filePath);
    await store2.load();
    const receiver2 = new FeedbackReceiver({ enabled: true, secret: SECRET, now: () => NOW, replayStore: store2 });
    const r5 = await receiver2.handleRequest(req1);
    assert.equal(r5.status, 409);
  } finally { cleanup(); }
});

test('receiver is fail-closed when disabled or secret missing/short', async () => {
  const disabled = new FeedbackReceiver({ enabled: false, secret: SECRET, now: () => NOW });
  const r = await disabled.handleRequest(signedRequest(event()));
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'feedback_receiver_disabled');

  const noSecret = createFeedbackReceiverFromEnv({ MAMBAFX_FEEDBACK_RECEIVE_ENABLED: '1', MAMBAFX_FEEDBACK_SECRET: 'short' });
  assert.equal(noSecret.configured, false);
  const r2 = await noSecret.handleRequest(signedRequest(event()));
  assert.equal(r2.status, 503);

  const enabled = createFeedbackReceiverFromEnv({ MAMBAFX_FEEDBACK_RECEIVE_ENABLED: '1', MAMBAFX_FEEDBACK_SECRET: SECRET });
  assert.equal(enabled.configured, true);
  assert.equal(enabled.publicConfig().enabled, true);
  assert.equal(enabled.publicConfig().endpoint, FEEDBACK_RECEIVE_PATH);
  assert.equal(Object.values(enabled.publicConfig()).includes(SECRET), false, 'secret never exposed');
});

test('lifecycle correlation: out-of-order and duplicate states are not applied; UNCERTAIN is never downgraded', async () => {
  const { receiver, cleanup } = makeReceiver();
  try {
    const instr = 'mfxp-correlate';
    const send = (event_type, over = {}) => receiver.handleRequest(signedRequest(event({ instruction_id: instr, event_id: `evt-${event_type}`, event_type, ...over })));
    assert.equal((await send('VALIDATED')).body.state, 'VALIDATED');
    assert.equal((await send('EXECUTING')).body.state, 'EXECUTING');
    assert.equal((await send('UNCERTAIN')).body.state, 'UNCERTAIN');
    // NOT_EXECUTED is rejected (uncertain is not not-executed): never applied,
    // state stays UNCERTAIN. (The correlator reports duplicate_or_out_of_order
    // because NOT_EXECUTED ranks below UNCERTAIN.)
    const ne = await send('NOT_EXECUTED');
    assert.equal(ne.status, 200);
    assert.equal(ne.body.applied, false);
    assert.equal(['uncertain_is_not_not_executed', 'duplicate_or_out_of_order'].includes(ne.body.reason), true);
    assert.equal(receiver.stateFor(instr), 'UNCERTAIN');
    // a state that does not outrank UNCERTAIN (EXECUTED shares rank 4) is not applied
    const ex = await send('EXECUTED', { event_id: 'evt-exec' });
    assert.equal(ex.body.applied, false);
    assert.equal(ex.body.reason, 'duplicate_or_out_of_order');
    assert.equal(receiver.stateFor(instr), 'UNCERTAIN');
    // CONTRACT_SETTLED is allowed after UNCERTAIN
    const settled = await send('CONTRACT_SETTLED', { outcome: 'WIN', profit_loss: 0.8 });
    assert.equal(settled.body.applied, true);
    assert.equal(receiver.stateFor(instr), 'CONTRACT_SETTLED');
    // stale VALIDATED after settlement is ignored, state stays settled
    const late = await send('VALIDATED', { event_id: 'evt-late' });
    assert.equal(late.body.applied, false);
    assert.equal(late.body.state, 'CONTRACT_SETTLED');
  } finally { cleanup(); }
});

// ---------------------------------------------------------------------------
// HTTP surface: same code path as server.js /api/sat/feedback
// ---------------------------------------------------------------------------

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    srv.on('error', reject);
  });
}

async function startReceiverServer(t, { env, receiver } = {}) {
  const { file, cleanup } = tmpReplayFile();
  t.after(cleanup);
  const replayStore = new ReplayStore(file);
  await replayStore.load();
  const rec = receiver || createFeedbackReceiverFromEnv(Object.assign({
    MAMBAFX_FEEDBACK_RECEIVE_ENABLED: '1', MAMBAFX_FEEDBACK_SECRET: SECRET,
  }, env || {}), { replayStore, now: () => NOW });
  const port = await freePort();
  const server = http.createServer(async (req, res) => {
    const pathname = (req.url || '').split('?')[0];
    if (req.method === 'GET' && pathname === '/api/sat/feedback/config') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, config: rec.publicConfig() }));
      return;
    }
    if (req.method === 'POST' && pathname === FEEDBACK_RECEIVE_PATH) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const out = await rec.handleRequest({ rawBody: Buffer.concat(chunks), headers: req.headers });
      res.writeHead(out.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out.body));
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  return { base: `http://127.0.0.1:${port}`, receiver: rec };
}

test('HTTP: signed feedback POST is acknowledged; unsigned is 401', async (t) => {
  const { base } = await startReceiverServer(t);
  const p = event({ event_id: 'http-evt-1' });
  const raw = Buffer.from(JSON.stringify(p), 'utf8');
  const timestamp = String(NOW - 1000);
  const signature = signFeedback(SECRET, timestamp, raw);
  let resp = await fetch(base + FEEDBACK_RECEIVE_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [FEEDBACK_TIMESTAMP_HEADER]: timestamp, [FEEDBACK_SIGNATURE_HEADER]: signature },
    body: raw,
  });
  let body = await resp.json();
  assert.equal(resp.status, 200);
  assert.equal(body.acknowledged, true);
  assert.equal(body.applied, true);

  resp = await fetch(base + FEEDBACK_RECEIVE_PATH, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw,
  });
  assert.equal(resp.status, 401);
  body = await resp.json();
  assert.equal(body.error, 'invalid_timestamp');

  // config is public and non-secret
  const cfg = await (await fetch(base + '/api/sat/feedback/config')).json();
  assert.equal(cfg.config.enabled, true);
  assert.equal(JSON.stringify(cfg).includes(SECRET), false);
});

test('HTTP: disabled receiver answers 503 and never acknowledges', async (t) => {
  const { base } = await startReceiverServer(t, {
    env: { MAMBAFX_FEEDBACK_RECEIVE_ENABLED: '0' },
  });
  const p = event();
  const raw = Buffer.from(JSON.stringify(p), 'utf8');
  const timestamp = String(NOW - 1000);
  const resp = await fetch(base + FEEDBACK_RECEIVE_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [FEEDBACK_TIMESTAMP_HEADER]: timestamp, [FEEDBACK_SIGNATURE_HEADER]: signFeedback(SECRET, timestamp, raw) },
    body: raw,
  });
  assert.equal(resp.status, 503);
  assert.equal((await resp.json()).error, 'feedback_receiver_disabled');
});
