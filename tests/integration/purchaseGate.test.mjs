// Phase 12 — centralized purchase gate tests (MambaFX side).
// Runs the REAL inline gate script extracted from index.html against a fake
// WebSocket, and verifies every blocked purchase route + allowed data routes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import {
  classifyOutgoing,
  installPurchaseGate,
  installGlobalPurchaseGate,
  PURCHASE_DELEGATED_MESSAGE,
} from '../../src/integration/purchaseGate.js';

const INDEX = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');

function extractInlineGate() {
  const marker = 'window.__mfxPurchaseGate';
  const start = INDEX.indexOf('<script>', INDEX.indexOf('Phase 12: Super AI Trader'));
  const end = INDEX.indexOf('</script>', start) + '</script>'.length;
  assert.ok(start > 0, 'gate script present in index.html');
  const block = INDEX.slice(start, end).replace(/^<script>/, '').replace(/<\/script>$/, '');
  assert.ok(block.includes(marker));
  return block;
}

function makeSandbox() {
  const sent = [];
  class FakeWS {
    constructor(url) { this.url = url; this.readyState = 1; }
    send(data) { sent.push(data); }
  }
  const warnings = [];
  const sandbox = {
    window: {},
    console: { warn: (...a) => warnings.push(a.join(' ')) },
    WebSocket: FakeWS,
  };
  sandbox.window.WebSocket = FakeWS;
  sandbox.window.console = sandbox.console;
  vm.createContext(sandbox);
  vm.runInContext(extractInlineGate(), sandbox);
  return { sandbox, sent, warnings, FakeWS };
}

test('index.html contains the Phase 12 purchase gate', () => {
  const block = extractInlineGate();
  assert.ok(block.includes('EXECUTION DELEGATED TO SUPER AI TRADER'));
  assert.ok(block.includes("'buy'") || block.includes('buy:1') || block.includes('buy: 1') || block.includes('buy:1') || block.includes("buy:1"));
});

test('gate blocks every purchase route (proposal / buy) on a real WebSocket', () => {
  const { sandbox, sent } = makeSandbox();
  const ws = new sandbox.window.WebSocket('wss://ws.derivws.com/websockets/v3');
  const purchaseFrames = [
    // grid / engine / digit / over-under / rise-fall — all send a proposal or buy
    { proposal: 1, amount: 1, basis: 'stake', contract_type: 'CALL', currency: 'USD', duration: 5, duration_unit: 't', symbol: 'RZ100' },
    { proposal: 1, amount: 1, basis: 'stake', contract_type: 'DIGITMATCH', currency: 'USD', duration: 1, duration_unit: 't', symbol: 'RZ100', barrier: '5' },
    { proposal: 1, amount: 1, basis: 'stake', contract_type: 'DIGITOVER', currency: 'USD', duration: 5, duration_unit: 't', symbol: 'RZ100', barrier: '3' },
    { proposal: 1, amount: 1, basis: 'stake', contract_type: 'ONETOUCH', currency: 'USD', duration: 5, duration_unit: 't', symbol: 'RZ100', barrier: '+0.10' },
    { proposal: 1, amount: 1, basis: 'stake', contract_type: 'HIGHER_LOWER', currency: 'USD', duration: 5, duration_unit: 't', symbol: 'RZ100', barrier: '+0.10' },
    { buy: 'PROPOSAL-ID-123', price: 1 },
    { buy: 1, price: 1 },
    { buy: 'PROPOSAL-ID-123', price: 1, req_id: 9 },
  ];
  for (const f of purchaseFrames) {
    ws.send(JSON.stringify(f));
    assert.equal(ws.__mfxGated, true);
  }
  assert.equal(sent.length, 0, 'no purchase frame reached the socket');
  assert.equal(sandbox.window.__mfxPurchaseGate.blocked, purchaseFrames.length);
});

test('gate allows market-data and non-purchase requests', () => {
  const { sandbox, sent } = makeSandbox();
  const ws = new sandbox.window.WebSocket('wss://ws.derivws.com/websockets/v3');
  const allowed = [
    { ticks: 'RZ100', subscribe: 1 },
    { ticks_history: 'RZ100', count: 100, end: 'latest', style: 'ticks' },
    { authorize: 'TOKEN' },
    { balance: 1 },
    { ping: 1 },
    { forget: 'req-1' },
    { active_symbols: 'brief' },
    { contracts_for: 'RZ100' },
    { proposal_open_contract: 1, contract_id: 1 },
    { sell: 'C-1', price: 1 },
  ];
  for (const m of allowed) ws.send(JSON.stringify(m));
  assert.equal(sent.length, allowed.length);
  assert.equal(sandbox.window.__mfxPurchaseGate.allowed, allowed.length);
  assert.equal(sandbox.window.__mfxPurchaseGate.blocked, 0);
});

test('gate blocks unclassified purchase-like frames (fail closed)', () => {
  const { sandbox, sent } = makeSandbox();
  const ws = new sandbox.window.WebSocket('wss://ws.derivws.com/websockets/v3');
  ws.send(JSON.stringify({ contract_type: 'CALL', amount: 1 }));
  assert.equal(sent.length, 0);
  assert.equal(sandbox.window.__mfxPurchaseGate.blocked, 1);
});

test('gate emits the delegation message when blocking', () => {
  const { sandbox, warnings } = makeSandbox();
  const ws = new sandbox.window.WebSocket('wss://ws.derivws.com/websockets/v3');
  ws.send(JSON.stringify({ buy: 1, price: 1 }));
  assert.ok(warnings.some((w) => w.includes('EXECUTION DELEGATED TO SUPER AI TRADER')));
  assert.equal(sandbox.window.__mfxPurchaseGate.message, 'EXECUTION DELEGATED TO SUPER AI TRADER');
});

test('LDPE path (via H().gridWs.send) shares the same gated socket', () => {
  // bridge.js sends through the same gridWs object -> gate wraps that socket.
  const { sandbox, sent } = makeSandbox();
  const gridWs = new sandbox.window.WebSocket('wss://ws.derivws.com/websockets/v3');
  const H = () => ({ gridWs });
  H().gridWs.send(JSON.stringify({ proposal: 1, amount: 1, basis: 'stake', contract_type: 'DIGITMATCH', duration: 1, duration_unit: 't', symbol: 'RZ100' }));
  assert.equal(sent.length, 0);
  assert.equal(sandbox.window.__mfxPurchaseGate.blocked, 1);
});

test('module purchase gate installs on a given ws and fails closed', () => {
  let sent = 0;
  const ws = { send: () => { sent++; } };
  const handle = installPurchaseGate(ws, { onBlocked: () => {} });
  ws.send(JSON.stringify({ proposal: 1, amount: 1 }));
  ws.send(JSON.stringify({ ticks: 'RZ100', subscribe: 1 }));
  assert.equal(sent, 1);
  assert.equal(handle.stats.blocked, 1);
  assert.equal(handle.stats.allowed, 1);
  assert.equal(handle.message, PURCHASE_DELEGATED_MESSAGE);
});

test('installGlobalPurchaseGate covers WebSocket objects for all modules', () => {
  let created = 0;
  class FakeWS { send() { created++; } }
  const target = { WebSocket: FakeWS };
  installGlobalPurchaseGate(target, {});
  const ws = new target.WebSocket('wss://x');
  ws.send(JSON.stringify({ buy: 1, price: 1 }));
  assert.equal(created, 0);
});

test('classifyOutgoing does not misclassify safe ops', () => {
  assert.equal(classifyOutgoing({ ticks: 'RZ100', subscribe: 1 }).purchase, false);
  assert.equal(classifyOutgoing({ buy: 1 }).purchase, true);
  assert.equal(classifyOutgoing({ proposal: 1, amount: 1 }).purchase, true);
});
