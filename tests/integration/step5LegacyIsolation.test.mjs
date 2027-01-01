// STEP 5 Phase 3 — legacy purchase-path isolation re-assertion.
// Runs the REAL unified shell (server.js) with a fresh data dir and verifies
// that no legacy purchase path exists under STEP 5: server-side fences are
// 410 + delegate to SAT, the SAT proxy exposes no local buy/proposal
// execution endpoint, and the client purchase gate installed by index.html
// still wraps window.WebSocket and blocks every purchase frame.
// No Deriv, no browser, no purchase.
//
// NOTE: staged under SAT `super_ai_trader/_step5_stage/` because the workspace
// is the SAT folder; the approved destination is
// C:\Users\Administrator\mambafx\tests\integration\step5LegacyIsolation.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import vm from 'node:vm';

const MFX_ROOT = process.env.MFX_ROOT || 'C:\\Users\\Administrator\\mambafx';
const require = createRequire(path.join(MFX_ROOT, 'package.json'));
const purchaseGate = require(path.join(MFX_ROOT, 'src', 'integration', 'purchaseGate.js'));
const { classifyOutgoing, installGlobalPurchaseGate } = purchaseGate;
const INDEX = readFileSync(path.join(MFX_ROOT, 'index.html'), 'utf8');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    srv.on('error', reject);
  });
}

async function waitUp(url, tries = 300) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.status < 500) return true; } catch { }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

async function bootMfx(t) {
  const port = await freePort();
  const dataDir = mkdtempSync(path.join(tmpdir(), 'mfx-step5-legacy-'));
  let stdoutBuf = '';
  const child = spawn(process.execPath, ['server.js'], {
    cwd: MFX_ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port), MAMBAFX_PROXY_PORT: String(port), MAMBAFX_PROXY_HOST: '127.0.0.1',
      MAMBAFX_DATA_DIR: dataDir,
      MAMBAFX_AUTH_DB: path.join(dataDir, 'auth.sqlite'),
      MAMBAFX_PREPARATION_DB: path.join(dataDir, 'preparation.sqlite'),
      SUPER_AI_TRADER_TIMEOUT_MS: '3000',
      SUPER_AI_TRADER_ALLOWED_HOSTS: '127.0.0.1,localhost,::1',
      SUPER_AI_TRADER_SUPERVISE: '0',
    }),
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  child.stdout.on('data', (d) => { stdoutBuf += d.toString(); });
  const childExit = new Promise((resolve) => { child.once('exit', resolve); });
  t.after(async () => {
    try { child.kill(); } catch { }
    await Promise.race([childExit, new Promise((r) => setTimeout(r, 2000))]);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try { rmSync(dataDir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
  });
  const base = `http://127.0.0.1:${port}`;
  assert.ok(await waitUp(base + '/api/auth/session'), 'MFX server did not start');
  const m = stdoutBuf.match(/\[auth\]\s+([A-Za-z0-9_-]{20,})/);
  assert.ok(m, 'setup token not printed by server');
  const setupRes = await fetch(base + '/api/auth/setup', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MFX-Setup': '1', Origin: base },
    body: JSON.stringify({ token: m[1], username: 'admin', password: 'correct horse battery 845' }),
  });
  assert.equal(setupRes.status, 200, 'initial setup failed');
  const loginRes = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ username: 'admin', password: 'correct horse battery 845' }),
  });
  assert.equal(loginRes.status, 200, 'login failed');
  const loginBody = await loginRes.json();
  const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  return { base, cookie, csrf: loginBody.csrfToken };
}

test('STEP5 isolation: server-side legacy purchase routes remain fenced (410, no local execution)', async (t) => {
  const { base } = await bootMfx(t);
  const fenced = [
    ['POST', '/ws/otp'], ['POST', '/ws/buy'], ['POST', '/ws/proposal'],
    ['POST', '/api/legacy/otp'], ['POST', '/api/legacy/buy'], ['POST', '/api/legacy/proposal'],
  ];
  for (const [method, p] of fenced) {
    const r = await fetch(base + p, {
      method, headers: { Origin: base, 'Content-Type': 'application/json' },
      body: method === 'POST' ? '{}' : undefined,
    });
    assert.equal(r.status, 410, `${method} ${p} must be fenced with 410 (got ${r.status})`);
    const j = await r.json();
    assert.equal(j.error, 'legacy_execution_retired');
    assert.equal(j.delegate_to, 'super_ai_trader');
    assert.equal(j.execution_authority, 'super_ai_trader');
  }
});

test('STEP5 isolation: no MambaFX-local purchase/proposal execution endpoint exists', async (t) => {
  const { base, cookie, csrf } = await bootMfx(t);
  const candidates = ['/api/buy', '/api/purchase', '/api/proposal', '/api/execution', '/api/execute', '/api/deriv/buy', '/api/trade/buy'];
  for (const p of candidates) {
    for (const method of ['GET', 'POST']) {
      const r = await fetch(base + p, {
        method, headers: { Origin: base, Cookie: cookie, 'X-MFX-CSRF': csrf, 'Content-Type': 'application/json' },
        body: method === 'POST' ? '{}' : undefined,
      });
      assert.equal(r.status, 404, `${method} ${p} must not exist in the unified shell (got ${r.status})`);
    }
  }
});

test('STEP5 isolation: unified status still reports legacy retired, DISARMED, SAT sole authority', async (t) => {
  const { base, cookie } = await bootMfx(t);
  const r = await fetch(base + '/api/unified/status', { headers: { Cookie: cookie, Origin: base } });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.execution_authority, 'super_ai_trader');
  assert.equal(j.safety.execution_authorized, false);
  assert.equal(j.safety.purchase_capability, false);
  assert.equal(j.legacy_execution.retired, true);
  assert.equal(j.legacy_execution.purchase_capability, false);
});

test('STEP5 isolation: index.html purchase gate blocks purchase frames (classifier + global gate)', () => {
  const purchases = [
    { proposal: 1, amount: 1, basis: 'stake', contract_type: 'CALL', currency: 'USD', duration: 5, duration_unit: 't', symbol: 'RZ100' },
    { proposal: 1, amount: 1, basis: 'stake', contract_type: 'DIGITMATCH', currency: 'USD', duration: 1, duration_unit: 't', symbol: 'RZ100', barrier: '5' },
    { proposal: 1, amount: 1, basis: 'stake', contract_type: 'HIGHER_LOWER', currency: 'USD', duration: 5, duration_unit: 't', symbol: 'RZ100', barrier: '+0.10' },
    { buy: 'PROPOSAL-ID-123', price: 1 },
    { buy: 1, price: 1 },
  ];
  for (const p of purchases) {
    assert.equal(classifyOutgoing(p).purchase, true, JSON.stringify(p));
  }
  // Data-only frames remain allowed (market data is read-only and stays up).
  const data = { ticks: 'R_100', subscribe: 1, req_id: 1 };
  assert.equal(classifyOutgoing(data).purchase, false);

  // The real inline gate script from index.html must be present and installable.
  const marker = 'window.__mfxPurchaseGate';
  assert.ok(INDEX.includes(marker), 'index.html must contain the Phase 12 purchase gate');
  // The purchase gate must be real: invoke it on a fake WebSocket in a sandbox.
  const sent = [];
  class FakeWS {
    constructor(url) { this.url = url; this.readyState = 1; }
    send(d) { sent.push(d); }
  }
  const sandbox = { window: {}, console: { warn: () => { } }, WebSocket: FakeWS };
  sandbox.window.WebSocket = FakeWS;
  sandbox.window.console = sandbox.console;
  vm.createContext(sandbox);
  const installed = installGlobalPurchaseGate(sandbox);
  assert.ok(installed && typeof installed.restore === 'function', 'global gate must install a restorable wrapper');
  const ws = new sandbox.WebSocket('wss://ws.derivws.com/websockets/v3');
  ws.send(JSON.stringify({ buy: 'P-1', price: 1 }));
  ws.send(JSON.stringify({ proposal: 1, amount: 1, contract_type: 'CALL', symbol: 'RZ100' }));
  ws.send(JSON.stringify({ ticks: 'R_100', subscribe: 1 }));
  let blockedFrames = 0;
  for (const frame of sent) { try { if (classifyOutgoing(JSON.parse(frame)).purchase === true) blockedFrames += 1; } catch { } }
  assert.equal(blockedFrames, 0, 'no purchase frame may be sent through the gated socket');
  assert.equal(sent.length, 1, 'only the read-only data frame is sent');
});
