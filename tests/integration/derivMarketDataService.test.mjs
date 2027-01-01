// Phase 2 — tests for the shared Deriv market-data service.
// Mocked Deriv WebSocket responses only; NO live network / account / trade.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DerivMarketDataService,
  READONLY_REQUEST_TYPES,
  SERVICE_STATES,
} from '../../src/market_data/derivMarketDataService.mjs';

// ---------------------------------------------------------------------------
// A tiny in-memory WebSocket mock implementing the browser-like surface the
// service expects (addEventListener + send + close), with scripted replies.
// ---------------------------------------------------------------------------
class MockWebSocket {
  constructor() {
    this.readyState = 0;
    this.sent = [];
    this._listeners = { open: [], message: [], error: [], close: [] };
    this.onMessageHandler = null; // optional callback: (msg) => void
    MockWebSocket.instances.push(this);
  }

  addEventListener(type, fn) {
    if (this._listeners[type]) this._listeners[type].push(fn);
  }

  _fire(type, ev) {
    for (const fn of this._listeners[type] || []) fn(ev);
  }

  open() {
    this.readyState = 1;
    this._fire('open', {});
  }

  emitMessage(obj) {
    this._fire('message', { data: JSON.stringify(obj) });
  }

  emitRaw(data) {
    this._fire('message', { data });
  }

  send(raw) {
    const msg = JSON.parse(raw);
    this.sent.push(msg);
    if (this.onMessageHandler) this.onMessageHandler(msg, this);
  }

  close() {
    this.readyState = 3;
    this._fire('close', {});
  }

  // simulate server-side close
  serverClose() {
    this.readyState = 3;
    this._fire('close', {});
  }

  simulateError(err = new Error('ws error')) {
    this._fire('error', err);
  }
}
MockWebSocket.instances = [];

function makeService(extra = {}) {
  MockWebSocket.instances = [];
  const service = new DerivMarketDataService({
    WebSocketImpl: () => new MockWebSocket(),
    reconnectBaseMs: 5,
    reconnectMaxMs: 20,
    requestTimeoutMs: 500,
    metadataCacheTtlMs: 1000,
    ...extra,
  });
  return service;
}

// A default auto-responder: answers ping / active_symbols / contracts_for and
// subscribe requests with deterministic Deriv-shaped payloads, echoing req_id.
function installDefaultResponder(ws) {
  ws.onMessageHandler = (req) => {
    if (req.ticks && req.subscribe) {
      ws.emitMessage({
        req_id: req.req_id, msg_type: 'tick',
        tick: { symbol: req.ticks, epoch: 1, quote: 100 },
        subscription: { id: `SUB-${req.ticks}` },
      });
    } else if (req.forget) {
      ws.emitMessage({ req_id: req.req_id, msg_type: 'forget', echo_req: { forget: req.forget } });
    } else if (req.active_symbols) {
      ws.emitMessage({ req_id: req.req_id, msg_type: 'active_symbols',
        active_symbols: [{ symbol: 'R_25' }, { symbol: '1HZ100V' }] });
    } else if (req.contracts_for) {
      ws.emitMessage({ req_id: req.req_id, msg_type: 'contracts_for',
        contracts_for: { available: [{ contract_type: 'CALL' }] } });
    } else if (req.ping) {
      ws.emitMessage({ req_id: req.req_id, msg_type: 'pong' });
    }
  };
}

// ---------------------------------------------------------------------------
// Connection tests
// ---------------------------------------------------------------------------
test('initial connection & state transitions', async () => {
  const svc = makeService();
  assert.equal(svc.getConnectionStatus().state, SERVICE_STATES.IDLE);
  const connecting = svc.connect();
  const ws = MockWebSocket.instances[0];
  ws.open();
  assert.equal(await connecting, true);
  assert.equal(svc.getConnectionStatus().state, SERVICE_STATES.CONNECTED);
  assert.equal(svc.getConnectionStatus().connected, true);
  await svc.close();
  assert.equal(svc.getConnectionStatus().state, SERVICE_STATES.CLOSED);
});

test('connection failure schedules a reconnect', async () => {
  const svc = makeService();
  const connecting = svc.connect();
  const ws = MockWebSocket.instances[0];
  ws.simulateError(new Error('refused'));
  await assert.rejects(connecting);
  ws.serverClose();
  assert.equal(svc.getConnectionStatus().state, SERVICE_STATES.RECONNECTING);
  await svc.close();
});

test('reconnect and resubscribe after server close', async () => {
  const svc = makeService();
  const c = svc.connect();
  let ws = MockWebSocket.instances[0];
  installDefaultResponder(ws);
  ws.open();
  await c;

  let ticks = 0;
  svc.subscribeTicks('R_25', () => { ticks += 1; });
  // first tick delivered via subscribe response
  assert.equal(ticks, 1);
  // server disconnect
  ws.serverClose();
  assert.equal(svc.getConnectionStatus().state, SERVICE_STATES.RECONNECTING);
  // wait for scheduled reconnect (5ms base)
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(MockWebSocket.instances.length >= 2);
  ws = MockWebSocket.instances[MockWebSocket.instances.length - 1];
  installDefaultResponder(ws);
  ws.open();
  await new Promise((r) => setTimeout(r, 15));
  // resubscribed: a subscribe request was sent on the new socket
  assert.ok(ws.sent.some((m) => m.ticks === 'R_25' && m.subscribe === 1));
  assert.equal(svc.getServiceDiagnostics().metrics.resubscriptions >= 1, true);
  await svc.close();
});

test('reconnect backoff increases', async () => {
  const delays = [];
  const svc = makeService({
    setTimeoutImpl: (fn, ms) => { delays.push(ms); return setTimeout(fn, ms); },
  });
  const c = svc.connect();
  MockWebSocket.instances[0].simulateError(new Error('x'));
  await assert.rejects(c);
  MockWebSocket.instances[0].serverClose();
  // 3 failed reconnects -> escalating delays 5,10,20(capped)
  for (let i = 0; i < 3; i += 1) {
    await new Promise((r) => setTimeout(r, 40));
    const ws = MockWebSocket.instances[MockWebSocket.instances.length - 1];
    if (ws) ws.serverClose();
  }
  assert.ok(delays.length >= 2);
  for (let i = 1; i < delays.length; i += 1) {
    assert.ok(delays[i] >= delays[i - 1], `delay[${i}] ${delays[i]} >= ${delays[i-1]}`);
  }
  await svc.close();
});

// ---------------------------------------------------------------------------
// Subscription multiplexing / ref-counting
// ---------------------------------------------------------------------------
test('duplicate subscription reuse for one symbol', async () => {
  const svc = makeService();
  const c = svc.connect();
  const ws = MockWebSocket.instances[0];
  installDefaultResponder(ws);
  ws.open();
  await c;
  svc.subscribeTicks('R_25', () => {});
  svc.subscribeTicks('R_25', () => {});
  const subscribeMsgs = ws.sent.filter((m) => m.ticks === 'R_25' && m.subscribe === 1);
  assert.equal(subscribeMsgs.length, 1, 'one upstream subscription for two consumers');
  assert.equal(svc.getServiceDiagnostics().activeSubscriptionRefs, 2);
  await svc.close();
});

test('independent subscriptions for different symbols', async () => {
  const svc = makeService();
  const c = svc.connect();
  const ws = MockWebSocket.instances[0];
  installDefaultResponder(ws);
  ws.open();
  await c;
  svc.subscribeTicks('R_25', () => {});
  svc.subscribeTicks('1HZ100V', () => {});
  const subs = ws.sent.filter((m) => m.subscribe === 1);
  assert.equal(subs.length, 2);
  assert.equal(svc.getServiceDiagnostics().activeSymbols, 2);
  await svc.close();
});

test('unsubscribe by one consumer keeps upstream; last unsubscribe forgets', async () => {
  const svc = makeService();
  const c = svc.connect();
  const ws = MockWebSocket.instances[0];
  installDefaultResponder(ws);
  ws.open();
  await c;
  const a = svc.subscribeTicks('R_25', () => {});
  const b = svc.subscribeTicks('R_25', () => {});
  svc.unsubscribeTicks('R_25', a);
  let forgets = ws.sent.filter((m) => m.forget);
  assert.equal(forgets.length, 0, 'no forget while one consumer remains');
  svc.unsubscribeTicks('R_25', b);
  forgets = ws.sent.filter((m) => m.forget);
  assert.equal(forgets.length, 1, 'forget sent when final consumer leaves');
  assert.equal(svc.getServiceDiagnostics().activeSymbols, 0);
  await svc.close();
});

test('tick delivery to multiple listeners with no duplicates', async () => {
  const svc = makeService();
  const c = svc.connect();
  const ws = MockWebSocket.instances[0];
  installDefaultResponder(ws);
  ws.open();
  await c;
  let a = 0; let b = 0; let g = 0;
  svc.onTick(() => { g += 1; });
  // First consumer triggers the upstream subscription (the mock returns one
  // initial tick in the subscribe response, delivered to this consumer).
  svc.subscribeTicks('R_25', () => { a += 1; });
  // Second consumer shares the SAME upstream subscription (no new subscribe).
  svc.subscribeTicks('R_25', () => { b += 1; });
  assert.equal(a, 1, 'first consumer got the initial subscribe-response tick');
  assert.equal(b, 0, 'second consumer did not receive the pre-existing initial tick');
  assert.equal(g, 1, 'global listener saw the initial tick');
  const subscribes = ws.sent.filter((m) => m.ticks === 'R_25' && m.subscribe === 1);
  assert.equal(subscribes.length, 1, 'only one upstream subscription for the symbol');

  // Deliver a fresh tick -> BOTH consumers and the global listener receive it.
  ws.emitMessage({ msg_type: 'tick', tick: { symbol: 'R_25', epoch: 2, quote: 101 },
    subscription: { id: 'SUB-R_25' } });
  assert.equal(a, 2, 'consumer A receives the fresh tick');
  assert.equal(b, 1, 'consumer B receives the fresh tick');
  assert.equal(g, 2, 'global listener receives the fresh tick');

  // Deliver the SAME tick again -> duplicate guard must skip it for everyone.
  ws.emitMessage({ msg_type: 'tick', tick: { symbol: 'R_25', epoch: 2, quote: 101 },
    subscription: { id: 'SUB-R_25' } });
  assert.equal(a, 2, 'duplicate tick not re-delivered to A');
  assert.equal(b, 1, 'duplicate tick not re-delivered to B');
  assert.equal(g, 2, 'duplicate tick not re-delivered globally');
  assert.equal(svc.getServiceDiagnostics().metrics.duplicateTicksSkipped, 1);
  await svc.close();
});

test('malformed messages are handled safely', async () => {
  const svc = makeService();
  const c = svc.connect();
  const ws = MockWebSocket.instances[0];
  installDefaultResponder(ws);
  ws.open();
  await c;
  ws.emitRaw('not-json');
  ws.emitMessage({ msg_type: 'tick' }); // no tick payload
  ws.emitMessage({ msg_type: 'tick', tick: {} }); // no symbol
  assert.ok(svc.getServiceDiagnostics().metrics.malformedMessages >= 2);
  assert.equal(svc.getConnectionStatus().state, SERVICE_STATES.CONNECTED);
  await svc.close();
});

// ---------------------------------------------------------------------------
// Request correlation / metadata
// ---------------------------------------------------------------------------
test('request-id correlation and metadata caching', async () => {
  const svc = makeService();
  const c = svc.connect();
  const ws = MockWebSocket.instances[0];
  installDefaultResponder(ws);
  ws.open();
  await c;
  const syms1 = await svc.getActiveSymbols();
  assert.deepEqual(syms1.map((s) => s.symbol), ['R_25', '1HZ100V']);
  const syms2 = await svc.getActiveSymbols(); // cached, should not re-send
  assert.equal(ws.sent.filter((m) => m.active_symbols).length, 1);
  assert.deepEqual(syms2, syms1);

  const cf = await svc.getContractsFor('R_25', 'CALL');
  assert.ok(cf && Array.isArray(cf.available));
  assert.equal(ws.sent.filter((m) => m.contracts_for).length, 1);
  await svc.close();
});

test('request timeout rejects with request_timeout', async () => {
  const svc = makeService({ requestTimeoutMs: 20 });
  const c = svc.connect();
  const ws = MockWebSocket.instances[0];
  ws.open();
  await c;
  ws.onMessageHandler = () => { /* never reply */ };
  const res = await svc.sendRequest({ ping: 1 });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'request_timeout');
  await svc.close();
});

test('error response is correlated to the pending request', async () => {
  const svc = makeService();
  const c = svc.connect();
  const ws = MockWebSocket.instances[0];
  ws.onMessageHandler = (req) => {
    ws.emitMessage({ req_id: req.req_id, error: { code: 'MarketIsClosed', message: 'x' } });
  };
  ws.open();
  await c;
  const res = await svc.sendRequest({ contracts_for: 'R_25' });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'MarketIsClosed');
  await svc.close();
});

// ---------------------------------------------------------------------------
// Read-only boundary & security
// ---------------------------------------------------------------------------
test('no proposal or buy request can be issued through the service', async () => {
  const svc = makeService();
  const c = svc.connect();
  const ws = MockWebSocket.instances[0];
  ws.open();
  await c;
  for (const forbidden of [{ buy: 1, price: 1, parameters: {} },
                           { proposal: 1, amount: 1, basis: 'stake', contract_type: 'CALL' },
                           { sell: 1, contract_id: '1' }]) {
    await assert.rejects(() => svc.sendRequest(forbidden), /read-only violation/);
  }
  assert.equal(ws.sent.filter((m) => m.buy || m.proposal || m.sell).length, 0);
  assert.equal(READONLY_REQUEST_TYPES.has('buy'), false);
  assert.equal(READONLY_REQUEST_TYPES.has('proposal'), false);
  await svc.close();
});

test('public connection URL carries no account trading token', async () => {
  let capturedUrl = null;
  let createdSocket = null;
  MockWebSocket.instances = [];
  const svc = new DerivMarketDataService({
    WebSocketImpl: (url) => {
      capturedUrl = url;
      createdSocket = new MockWebSocket();
      MockWebSocket.instances.push(createdSocket);
      return createdSocket;
    },
  });
  const c = svc.connect();
  // Open THIS test's socket (not a stale one from an earlier test).
  createdSocket.open();
  await c;
  assert.ok(capturedUrl.startsWith('wss://'));
  // No account token / loginid / authorize payload in the URL
  assert.equal(/authorize|token|loginid|Bearer/i.test(capturedUrl), false);
  // And no authorize request is ever sent on the public socket.
  assert.equal(createdSocket.sent.some((m) => m.authorize), false);
  await svc.close();
});

// ---------------------------------------------------------------------------
// Cleanup / shutdown
// ---------------------------------------------------------------------------
test('listener and subscription cleanup', async () => {
  const svc = makeService();
  const c = svc.connect();
  const ws = MockWebSocket.instances[0];
  installDefaultResponder(ws);
  ws.open();
  await c;
  const lid = svc.onTick(() => {});
  const sid = svc.subscribeTicks('R_25', () => {});
  assert.equal(svc.getServiceDiagnostics().globalTickListeners, 1);
  svc.removeTickListener(lid);
  svc.unsubscribeTicks('R_25', sid);
  const diag = svc.getServiceDiagnostics();
  assert.equal(diag.globalTickListeners, 0);
  assert.equal(diag.activeSubscriptionRefs, 0);
  await svc.close();
});

test('graceful shutdown closes the socket and rejects pending work', async () => {
  const svc = makeService();
  const c = svc.connect();
  const ws = MockWebSocket.instances[0];
  ws.open();
  await c;
  const pending = svc.sendRequest({ ping: 1 }); // no responder -> pending
  await svc.close();
  const res = await pending;
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'service_closed');
  assert.equal(svc.getConnectionStatus().state, SERVICE_STATES.CLOSED);
});

test('diagnostics report active counts without credentials', async () => {
  const svc = makeService();
  const c = svc.connect();
  const ws = MockWebSocket.instances[0];
  installDefaultResponder(ws);
  ws.open();
  await c;
  svc.subscribeTicks('R_25', () => {});
  svc.subscribeTicks('R_25', () => {});
  const diag = svc.getServiceDiagnostics();
  assert.equal(diag.upstreamConnectionCount, 1);
  assert.equal(diag.activeSymbols, 1);
  assert.equal(diag.activeSubscriptionRefs, 2);
  const text = JSON.stringify(diag);
  assert.equal(/token|password|secret|authorize/i.test(text), false);
  await svc.close();
});

