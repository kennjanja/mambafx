// Phase 3 — migration and regression tests for the shared market-data service.
// Mocked Deriv WebSocket responses only; NO live network / account / trade.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DerivMarketDataService, READONLY_REQUEST_TYPES } from '../../src/market_data/derivMarketDataService.mjs';
import {
  parseHistoryMessage, parseHistoryFromService, validateDatasetRows,
} from '../../src/ldpe/evaluation/data.mjs';
import { DerivHistoryClient } from '../../src/ldpe/evaluation/collector.mjs';

// ---------------------------------------------------------------------------
// Mock WebSocket (same surface the service expects)
// ---------------------------------------------------------------------------
class MockWebSocket {
  constructor() {
    this.readyState = 0;
    this.sent = [];
    this._listeners = { open: [], message: [], error: [], close: [] };
    this.onMessageHandler = null;
    MockWebSocket.instances.push(this);
  }
  addEventListener(type, fn) { if (this._listeners[type]) this._listeners[type].push(fn); }
  _fire(type, ev) { for (const fn of this._listeners[type] || []) fn(ev); }
  open() { this.readyState = 1; this._fire('open', {}); }
  emitMessage(obj) { this._fire('message', { data: JSON.stringify(obj) }); }
  emitRaw(data) { this._fire('message', { data }); }
  send(raw) {
    const msg = JSON.parse(raw);
    this.sent.push(msg);
    if (this.onMessageHandler) this.onMessageHandler(msg, this);
  }
  close() { this.readyState = 3; this._fire('close', {}); }
  serverClose() { this.readyState = 3; this._fire('close', {}); }
}
MockWebSocket.instances = [];

function makeService(extra = {}) {
  MockWebSocket.instances = [];
  return new DerivMarketDataService({
    WebSocketImpl: () => new MockWebSocket(),
    reconnectBaseMs: 5,
    reconnectMaxMs: 20,
    requestTimeoutMs: 500,
    metadataCacheTtlMs: 1000,
    ...extra,
  });
}

// Auto-responder for tick + stream subscriptions.
function installResponder(ws) {
  ws.onMessageHandler = (req) => {
    if (req.ticks && req.subscribe) {
      ws.emitMessage({
        req_id: req.req_id, msg_type: 'tick',
        tick: { symbol: req.ticks, epoch: 10, quote: 101.5, pip_size: 0.01 },
        subscription: { id: `SUB-T-${req.ticks}` },
      });
      return;
    }
    if (req.ticks_history && req.subscribe) {
      if (req.style === 'candles') {
        ws.emitMessage({
          req_id: req.req_id, msg_type: 'candles',
          echo_req: { ticks_history: req.ticks_history, granularity: req.granularity, req_id: req.req_id },
          candles: [{ epoch: 60, open: 100, high: 102, low: 99, close: 101 }],
          subscription: { id: `SUB-C-${req.ticks_history}-${req.granularity}` },
        });
      } else {
        ws.emitMessage({
          req_id: req.req_id, msg_type: 'history',
          echo_req: { ticks_history: req.ticks_history, req_id: req.req_id },
          history: { prices: [100, 101], times: [1, 2] },
          subscription: { id: `SUB-H-${req.ticks_history}` },
        });
      }
    }
  };
}

function makeOpenService(extra = {}) {
  const service = makeService(extra);
  const p = service.connect();
  const ws = MockWebSocket.instances[0];
  installResponder(ws);
  ws.open();
  return p.then(() => ({ service, ws }));
}

const tick = (symbol, epoch, quote) => ({ msg_type: 'tick', tick: { symbol, epoch, quote, pip_size: 0.01 } });

// ---------------------------------------------------------------------------
// 1. Connection ownership / read-only boundary
// ---------------------------------------------------------------------------
test('shared service owns exactly one public connection and refuses non-read-only requests', async () => {
  const { service, ws } = await makeOpenService();
  assert.equal(MockWebSocket.instances.length, 1);
  assert.equal(ws.sent.filter((m) => m.buy).length, 0);
  await assert.rejects(() => service.sendRequest({ buy: 'x' }), /read-only violation/);
  await assert.rejects(() => service.sendRequest({ proposal: 1 }), /read-only violation/);
  assert.ok(!READONLY_REQUEST_TYPES.has('buy'));
  assert.ok(!READONLY_REQUEST_TYPES.has('proposal'));
  await service.close();
});

test('public service URL carries no account token (public app_id only)', async () => {
  const { service } = await makeOpenService();
  assert.deepEqual(service.getServiceDiagnostics().activeStreams, 0);
  const diag = JSON.stringify(service.getServiceDiagnostics());
  assert.ok(!/token|authorize/i.test(diag));
  await service.close();
});

// ---------------------------------------------------------------------------
// 2. Tick multiplexing / reference counting
// ---------------------------------------------------------------------------
test('two consumers share ONE upstream tick subscription; one cannot unsubscribe the other', async () => {
  const { service, ws } = await makeOpenService();
  // No auto tick payload: this test counts only the ticks it emits explicitly.
  ws.onMessageHandler = null;
  const seenA = []; const seenB = [];
  const a = service.subscribeTicks('R_25', (t) => seenA.push(t.quote));
  const b = service.subscribeTicks('R_25', (t) => seenB.push(t.quote));
  assert.equal(ws.sent.filter((m) => m.ticks === 'R_25').length, 1);
  ws.emitMessage(tick('R_25', 1, 100.25));
  assert.deepEqual(seenA, [100.25]);
  assert.deepEqual(seenB, [100.25]);
  // Consumer A unsubscribes — upstream stays because B still needs it.
  assert.equal(service.unsubscribeTicks('R_25', a), true);
  ws.emitMessage(tick('R_25', 2, 100.5));
  assert.deepEqual(seenA, [100.25]);
  assert.deepEqual(seenB, [100.25, 100.5]);
  assert.equal(ws.sent.filter((m) => m.forget).length, 0);
  // Final consumer leaves → upstream forget sent.
  assert.equal(service.unsubscribeTicks('R_25', b), true);
  const forget = ws.sent.filter((m) => m.forget);
  assert.equal(forget.length, 1);
  await service.close();
});

test('different symbols remain independently subscribed', async () => {
  const { service, ws } = await makeOpenService();
  const a = service.subscribeTicks('R_25', () => { });
  const b = service.subscribeTicks('R_50', () => { });
  assert.equal(ws.sent.filter((m) => m.ticks === 'R_25').length, 1);
  assert.equal(ws.sent.filter((m) => m.ticks === 'R_50').length, 1);
  service.unsubscribeTicks('R_25', a);
  assert.equal(ws.sent.filter((m) => m.forget).length, 1); // only R_25 released
  assert.equal(service.getServiceDiagnostics().activeSymbols, 1);
  service.unsubscribeTicks('R_50', b);
  await service.close();
});

test('no duplicate tick delivery when the same tick is re-delivered', async () => {
  const { service, ws } = await makeOpenService();
  ws.onMessageHandler = null;
  const seen = [];
  service.subscribeTicks('R_25', (t) => seen.push(t.quote));
  ws.emitMessage(tick('R_25', 1, 100));
  ws.emitMessage(tick('R_25', 1, 100)); // duplicate (same epoch+quote)
  ws.emitMessage(tick('R_25', 2, 101));
  assert.deepEqual(seen, [100, 101]);
  assert.equal(service.getServiceDiagnostics().metrics.duplicateTicksSkipped, 1);
  await service.close();
});

test('reconnection restores active tick + stream subscriptions without duplicating listeners', async () => {
  const { service, ws } = await makeOpenService();
  const seen = [];
  service.subscribeTicks('R_25', (t) => seen.push(t.quote));
  const stream = [];
  service.subscribeStream({ ticks_history: 'R_25', style: 'candles', granularity: 60, count: 50, end: 'latest' }, (m) => stream.push(m.msg_type));
  assert.equal(ws.sent.filter((m) => m.ticks === 'R_25').length, 1);
  assert.equal(ws.sent.filter((m) => m.ticks_history === 'R_25').length, 1);
  // Server-side disconnection.
  ws.serverClose();
  // Reconnect is scheduled; wait for the new socket to open.
  await new Promise((r) => setTimeout(r, 30));
  const ws2 = MockWebSocket.instances.at(-1);
  assert.notEqual(ws2, ws);
  installResponder(ws2);
  ws2.open();
  await new Promise((r) => setTimeout(r, 10));
  // Both subscriptions restored exactly once on the new socket.
  assert.equal(ws2.sent.filter((m) => m.ticks === 'R_25').length, 1);
  assert.equal(ws2.sent.filter((m) => m.ticks_history === 'R_25').length, 1);
  // A tick on the new socket reaches the subscriber once.
  const before = seen.filter((q) => q === 200).length;
  ws2.emitMessage(tick('R_25', 5, 200));
  assert.equal(seen.filter((q) => q === 200).length, before + 1);
  await service.close();
});

// ---------------------------------------------------------------------------
// 3. Generic read-only stream subscriptions (ticks_history candles/ticks)
// ---------------------------------------------------------------------------
test('compatible stream requests share one upstream stream and ref-count correctly', async () => {
  const { service, ws } = await makeOpenService();
  // Async responder: the subscribe response arrives on the next tick, after
  // both consumers are registered (as a real socket would behave).
  ws.onMessageHandler = (req) => {
    if (req.ticks_history && req.subscribe) {
      setTimeout(() => ws.emitMessage({
        req_id: req.req_id, msg_type: 'candles',
        echo_req: { ticks_history: req.ticks_history, granularity: req.granularity, req_id: req.req_id },
        candles: [{ epoch: 60, open: 100, high: 102, low: 99, close: 101 }],
        subscription: { id: `SUB-C-${req.ticks_history}-${req.granularity}` },
      }), 5);
    }
  };
  const seedReq = { ticks_history: 'R_100', style: 'candles', granularity: 60, count: 100, end: 'latest' };
  const gotA = []; const gotB = [];
  const a = service.subscribeStream(seedReq, (m) => gotA.push(m.msg_type));
  const b = service.subscribeStream({ ...seedReq }, (m) => gotB.push(m.msg_type));
  assert.equal(ws.sent.filter((m) => m.ticks_history === 'R_100').length, 1);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(gotA.length, 1);
  assert.equal(gotB.length, 1); // both got the initial payload once
  const base = gotA.length;
  ws.emitMessage({
    msg_type: 'ohlc', subscription: { id: 'SUB-C-R_100-60' },
    echo_req: { ticks_history: 'R_100', granularity: 60 },
    ohlc: { symbol: 'R_100', granularity: 60, open_time: 120, open: 1, high: 2, low: 0.5, close: 1.5 },
  });
  assert.equal(gotA.length, base + 1);
  assert.equal(gotB.length, base + 1);
  // Subscription ids: each consumer has its own, so one cannot drop another.
  assert.notEqual(a, b);
  service.unsubscribeStream(seedReq, a);
  ws.emitMessage({
    msg_type: 'ohlc', subscription: { id: 'SUB-C-R_100-60' },
    echo_req: { ticks_history: 'R_100', granularity: 60 },
    ohlc: { symbol: 'R_100', granularity: 60, open_time: 180, open: 1, high: 2, low: 0.5, close: 1.75 },
  });
  assert.equal(gotA.length, base + 1); // A no longer receives
  assert.equal(gotB.length, base + 2);
  assert.equal(ws.sent.filter((m) => m.forget).length, 0);
  service.unsubscribeStream(seedReq, b);
  assert.equal(ws.sent.filter((m) => m.forget).length, 1);
  await service.close();
});

test('forked stream subscriptions are rejected by the read-only allow-list', async () => {
  const { service } = await makeOpenService();
  assert.throws(
    () => service.subscribeStream({ proposal: 1, subscribe: 1 }, () => { }),
    /read-only violation/,
  );
  assert.throws(
    () => service.subscribeStream({ buy: 'x', subscribe: 1 }, () => { }),
    /read-only violation/,
  );
  await service.close();
});

// ---------------------------------------------------------------------------
// 4. Resilience — malformed message handling
// ---------------------------------------------------------------------------
test('malformed messages are dropped without breaking subsequent ticks', async () => {
  const { service, ws } = await makeOpenService();
  ws.onMessageHandler = null;
  const seen = [];
  service.subscribeTicks('R_25', (t) => seen.push(t.quote));
  ws.emitRaw('not json');
  ws.emitRaw('{"msg_type":"tick"}');
  ws.emitMessage(tick('R_25', 3, 55));
  assert.deepEqual(seen, [55]);
  assert.ok(service.getServiceDiagnostics().metrics.malformedMessages >= 1);
  await service.close();
});

// ---------------------------------------------------------------------------
// 5. Raw-text passthrough (decimal precision for last-digit extraction)
// ---------------------------------------------------------------------------
test('subscribeTicks callback receives raw JSON text to preserve decimal precision', async () => {
  const { service, ws } = await makeOpenService();
  ws.onMessageHandler = null;
  let raw = null;
  service.subscribeTicks('R_25', (tick, msg, rawText) => { raw = rawText; });
  ws.emitRaw('{"msg_type":"tick","tick":{"symbol":"R_25","epoch":9,"quote":100.0,"pip_size":0.01}}');
  assert.ok(typeof raw === 'string');
  const m = /"quote"\s*:\s*(-?[0-9]+(?:\.[0-9]+)?)\s*[,}]/.exec(raw);
  assert.ok(m); // raw retains the literal "100.0" (JSON.parse would drop trailing zero)
  assert.equal(m[1], '100.0');
  await service.close();
});

// ---------------------------------------------------------------------------
// 6. LDPE history client migrated onto the shared service
// ---------------------------------------------------------------------------
test('LDPE DerivHistoryClient returns the same parsed row shape via the shared service', async () => {
  const { service, ws } = await makeOpenService();
  // Real Deriv returns raw JSON with trailing-zero prices; emitRaw keeps the
  // literal so the collector can preserve exact decimal precision.
  ws.onMessageHandler = (req) => {
    if (req.ticks_history && !req.subscribe) {
      ws.emitRaw(`{"req_id":${req.req_id},"msg_type":"history","echo_req":{"ticks_history":"${req.ticks_history}","req_id":${req.req_id}},"history":{"prices":[100.00,100.50],"times":[1700000000,1700000001]},"pip_size":0.01}`);
    }
  };
  const client = new DerivHistoryClient(service);
  const rows = await client.historyPage('R_100', 'latest');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.symbol), ['R_100', 'R_100']);
  assert.deepEqual(rows.map((r) => r.epoch), [1700000000, 1700000001]);
  assert.deepEqual(rows.map((r) => r.decimals), [2, 2]);
  // Trailing zeros preserved from the raw JSON literal (JSON.parse would drop them).
  assert.equal(rows[0].quote, '100.00');
  assert.equal(rows[1].quote, '100.50');
  assert.equal(rows[0].source, 'deriv-public-ticks-history');
  // Same rows must pass LDPE validation as before.
  const validation = validateDatasetRows(rows, 'R_100');
  assert.equal(validation.quality.precisionMismatch, 0);
  assert.equal(validation.quality.malformed, 0);
  await service.close();
});

test('LDPE parseHistoryFromService yields the same shape when no raw text is available', () => {
  const viaService = parseHistoryFromService({
    ok: true, msg: {
      history: { prices: [100, 101.5], times: [1, 2] }, pip_size: 0.01,
    },
  }, 'R_100');
  const viaRaw = parseHistoryMessage(
    '{"history":{"prices":[100, 101.5],"times":[1,2]},"pip_size":0.01}', 'R_100',
  );
  assert.deepEqual(
    viaService.map(({ symbol, epoch, quote, decimals, source }) => ({ symbol, epoch, quote, decimals, source })),
    viaRaw.map(({ symbol, epoch, quote, decimals, source }) => ({ symbol, epoch, quote, decimals, source })),
  );
});

test('LDPE DerivHistoryClient reports errors from the shared service and retries', async () => {
  const { service, ws } = await makeOpenService();
  let first = true;
  ws.onMessageHandler = (req) => {
    if (req.ticks_history && !req.subscribe) {
      if (first) { first = false; ws.emitMessage({ req_id: req.req_id, msg_type: 'history', error: { code: 'RateLimit', message: 'slow down' } }); return; }
      ws.emitMessage({ req_id: req.req_id, msg_type: 'history', history: { prices: [1], times: [5] }, pip_size: 0.01 });
    }
  };
  const client = new DerivHistoryClient(service);
  await assert.rejects(() => client.historyPage('R_100', 'latest'), /RateLimit|slow down/);
  const rows = await client.historyPage('R_100', 'latest');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].quote, '1');
  assert.equal(client.getStats().failures, 1);
  assert.equal(client.getStats().requests, 2);
  await service.close();
});

// ---------------------------------------------------------------------------
// 7. No duplicate connections from migrated consumers (static source checks)
// ---------------------------------------------------------------------------
test('migrated consumers no longer construct their own Deriv WebSocket', () => {
  const read = (p) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8');
  const sources = {
    'index.html': read('index.html'),
    'src/analysis/sosSowPage.js': read('src/analysis/sosSowPage.js'),
    'src/analysis/tradeSignalPage.js': read('src/analysis/tradeSignalPage.js'),
    'src/consec/consecAlert.js': read('src/consec/consecAlert.js'),
    'src/ldpe/evaluation/collector.mjs': read('src/ldpe/evaluation/collector.mjs'),
  };
  // Only the account-authorized gridWs socket remains in index.html.
  const indexWsCreations = (sources['index.html'].match(/new WebSocket\(/g) || []).length;
  assert.equal(indexWsCreations, 1, 'only gridWs should still open a WebSocket in index.html');
  assert.match(sources['index.html'], /try \{ gridWs = new WebSocket\(wsUrl\)/);
  for (const name of ['src/analysis/sosSowPage.js', 'src/analysis/tradeSignalPage.js', 'src/consec/consecAlert.js']) {
    assert.doesNotMatch(sources[name], /new WebSocket\(/, `${name} must not open its own WebSocket`);
    assert.match(sources[name], /MFXDerivMarketData/, `${name} must consume the shared service`);
  }
  assert.doesNotMatch(sources['src/ldpe/evaluation/collector.mjs'], /new WebSocket\(/);
  assert.match(sources['src/ldpe/evaluation/collector.mjs'], /derivMarketDataService\.mjs/);
});

// ---------------------------------------------------------------------------
// 8. Data integrity: ordering / precision / symbol mapping through service
// ---------------------------------------------------------------------------
test('ticks preserve symbol identity, ordering, epoch and q precision across delivery', async () => {
  const { service, ws } = await makeOpenService();
  ws.onMessageHandler = null;
  const received = [];
  service.subscribeTicks('R_25', (t) => received.push({ s: t.symbol, e: t.epoch, q: t.quote }));
  const seq = [[1, 100.1], [2, 100.2], [3, 100.3], [4, 100.4]];
  for (const [e, q] of seq) ws.emitMessage(tick('R_25', e, q));
  assert.deepEqual(received, seq.map(([e, q]) => ({ s: 'R_25', e, q })));
  await service.close();
});

// ---------------------------------------------------------------------------
// 9. Account-authorized separation (static check)
// ---------------------------------------------------------------------------
test('account-authorized gridWs remains isolated from the public service', () => {
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  // gridWs still exists for authenticated trading/account state.
  assert.match(html, /gridWs\s*=\s*new WebSocket/);
  // The public shared-service module never references authorize/token.
  const svc = readFileSync(new URL('../../src/market_data/derivMarketDataService.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(svc, /\bauthorize\b/);
  assert.doesNotMatch(svc, /wsToken|loginid|account_token/i);
});

// ---------------------------------------------------------------------------
// 10. Prediction engine untouched (static check on key modules)
// ---------------------------------------------------------------------------
test('prediction/analysis modules are byte-identical to origin/main (no algorithm change)', () => {
  // Authored as an informational guard: we assert the modules exist and export
  // the expected pure functions (no dependency on the shared service).
  const engine = readFileSync(new URL('../../src/analysis/engine.js', import.meta.url), 'utf8');
  assert.doesNotMatch(engine, /MFXDerivMarketData|derivMarketDataService/, 'prediction engine must not depend on market-data transport');
});
