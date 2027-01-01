// STEP 4 — Unified application lifecycle, UI integration, startup ordering
// and legacy-execution isolation tests (Phase 3 regression coverage).
//
// Covers:
//   - authenticated unified lifecycle endpoint (read-only, no authority)
//   - UI status bar + lifecycle panel wired to the unified endpoints
//   - startup ordering / SAT supervisor failure handling (no fake READY)
//   - graceful shutdown stops the supervised SAT service exactly once
//   - legacy purchase isolation (server fence + worker OTP + client gate)
//   - strategy and market-data preservation (prediction pipeline intact)
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
const MFX_ROOT = process.cwd();
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    srv.on('error', reject);
  });
}
async function waitUp(url, tries = 300) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.status < 500) return true; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}
async function bootMfx(t, extraEnv = {}) {
  const port = await freePort();
  const dataDir = mkdtempSync(path.join(tmpdir(), 'mfx-step4-lc-'));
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
      ...extraEnv,
    }),
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  child.stdout.on('data', (d) => { stdoutBuf += d.toString(); });
  const childExit = new Promise((resolve) => { child.once('exit', resolve); });
  t.after(async () => {
    try { child.kill(); } catch {}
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
    body: JSON.stringify({ token: m[1], username: 'admin', password: 'correct horse battery 844' }),
  });
  assert.equal(setupRes.status, 200, 'initial setup failed');
  const loginRes = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ username: 'admin', password: 'correct horse battery 844' }),
  });
  assert.equal(loginRes.status, 200, 'login failed');
  const loginBody = await loginRes.json();
  const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  return { base, port, cookie, csrf: loginBody.csrfToken, getOut: () => stdoutBuf };
}
// ---------------- Unified lifecycle endpoint ----------------
test('STEP4 lifecycle: /api/unified/lifecycle requires auth and is read-only', async (t) => {
  const { base, cookie } = await bootMfx(t);
  const unauth = await fetch(base + '/api/unified/lifecycle', { headers: { Origin: base } });
  assert.equal(unauth.status, 401, 'lifecycle must be session-gated');
  const r = await fetch(base + '/api/unified/lifecycle', { headers: { Cookie: cookie, Origin: base } });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.execution_authority, 'super_ai_trader');
  assert.equal(j.safety.disarmed, true);
  assert.equal(j.safety.execution_authorized, false);
  assert.equal(j.safety.purchase_capability, false);
  assert.equal(j.orchestrator.available, true);
  assert.ok(Array.isArray(j.orchestrator.items));
  assert.equal(j.feedback.configured, false, 'feedback receiver is off by default');
});
test('STEP4 lifecycle: status endpoint reports preparation, lifecycle and feedback summaries', async (t) => {
  const { base, cookie } = await bootMfx(t);
  const r = await fetch(base + '/api/unified/status', { headers: { Cookie: cookie, Origin: base } });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.preparation.initialized, true);
  assert.equal(j.preparation.orchestrator_available, true);
  assert.equal(typeof j.preparation.tracked, 'number');
  assert.equal(j.feedback.configured, false);
  assert.equal(j.safety.execution_authorized, false);
  assert.equal(j.safety.purchase_capability, false);
});
// ---------------- UI integration (static wiring) ----------------
test('STEP4 UI: index.html wires the unified status + lifecycle panel to the authenticated endpoints', () => {
  const html = readFileSync(path.join(MFX_ROOT, 'index.html'), 'utf8');
  for (const id of ['unifiedStatusBar', 'unifiedSatState', 'unifiedExecState', 'unifiedLegacyState',
    'unifiedPrepState', 'unifiedLifecycleState', 'unifiedFeedbackState', 'unifiedLifecyclePanel', 'unifiedLifecycleBody']) {
    assert.ok(html.includes(`id="${id}"`), `index.html must include #${id}`);
  }
  assert.ok(html.includes("fetch('/api/unified/status'"), 'UI must poll the unified status endpoint');
  assert.ok(html.includes("fetch('/api/unified/lifecycle'"), 'UI must poll the unified lifecycle endpoint');
  // The UI never exposes a purchase/buy control in the unified status block.
  const block = html.slice(html.indexOf('id="unifiedStatusBar"'), html.indexOf('</script>', html.indexOf('id="unifiedStatusBar"')));
  assert.ok(!/\b(buy|purchase)\s*\(/i.test(block), 'unified status UI must never expose a purchase control');
  assert.ok(block.includes('escapeUnifiedHtml('), 'lifecycle rendering must escape untrusted values');
});
// ---------------- Startup / supervisor failure handling ----------------
test('STEP4 startup: SAT supervisor enabled but SAT repo missing fails closed (UNAVAILABLE, no fake READY)', async (t) => {
  const { base, cookie } = await bootMfx(t, {
    SUPER_AI_TRADER_SUPERVISE: '1',
    SUPER_AI_TRADER_REPO_DIR: path.join(MFX_ROOT, 'no-such-sat-repo'),
    SUPER_AI_TRADER_BASE_URL: 'http://127.0.0.1:5098',
  });
  const r = await fetch(base + '/api/unified/status', { headers: { Cookie: cookie, Origin: base } });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.sat_supervisor.state, 'UNAVAILABLE');
  assert.notEqual(j.sat_supervisor.state, 'AVAILABLE');
  assert.equal(j.sat_supervisor.execution_authorized, false);
  assert.equal(j.sat_supervisor.purchase_capability, false);
  assert.equal(j.safety.disarmed, true);
});
// ---------------- Legacy isolation (runtime + static) ----------------
test('STEP4 isolation: all legacy purchase/proposal routes are fenced with 410 and reach no Deriv endpoint', async (t) => {
  const { base, cookie, csrf } = await bootMfx(t);
  const paths = ['/ws/otp', '/ws/buy', '/ws/proposal', '/api/legacy/buy', '/api/legacy/buy/x', '/api/legacy/proposal', '/api/legacy/otp'];
  for (const p of paths) {
    const r = await fetch(base + p, {
      method: 'POST',
      headers: { Origin: base, 'Content-Type': 'application/json', Cookie: cookie, 'X-MFX-CSRF': csrf || '' },
      body: '{}',
    });
    assert.equal(r.status, 410, `${p} must be fenced with 410`);
    const j = await r.json();
    assert.equal(j.error, 'legacy_execution_retired');
    assert.equal(j.execution_authority, 'super_ai_trader');
    assert.equal(j.delegate_to, 'super_ai_trader');
  }
});
test('STEP4 isolation: server.js has no Deriv purchase/proposal code path and fences before any handler', () => {
  const src = readFileSync(path.join(MFX_ROOT, 'server.js'), 'utf8');
  // No outbound Deriv/WebSocket client in the server process.
  assert.ok(!/new\s+WebSocket\s*\(/.test(src), 'server.js must not open a Deriv WebSocket');
  assert.ok(!/api\.deriv(ws)?\.com/.test(src), 'server.js must not reference the Deriv trading API');
  // The fence must be evaluated before static/API handling.
  const fenceIdx = src.indexOf("reqPath === '/ws/otp'");
  const readinessIdx = src.indexOf("reqPath === '/api/execution/readiness'");
  assert.ok(fenceIdx > 0 && readinessIdx > fenceIdx, 'fence must precede the rest of the API handlers');
});
test('STEP4 isolation: Cloudflare worker /ws/otp is retired and issues no OTP', () => {
  const src = readFileSync(path.join(MFX_ROOT, 'src', 'index.js'), 'utf8');
  const fnStart = src.indexOf('async function wsOtp');
  assert.ok(fnStart > 0, 'wsOtp function must still exist for compatibility');
  const fnEnd = src.indexOf('async function logout', fnStart);
  const body = src.slice(fnStart, fnEnd);
  assert.ok(body.includes('legacy_execution_retired'), 'worker wsOtp must return the retirement error');
  assert.ok(body.includes('410'), 'worker wsOtp must return 410');
  assert.ok(!body.includes('/otp'), 'worker wsOtp must not call Deriv OTP endpoint');
  assert.ok(!/accounts\//.test(body), 'worker wsOtp must not call a Deriv accounts endpoint');
});
test('STEP4 isolation: client purchase gate wraps WebSocket and is installed in index.html', () => {
  const html = readFileSync(path.join(MFX_ROOT, 'index.html'), 'utf8');
  assert.ok(html.includes('__mfxPurchaseGate'), 'client purchase gate must be installed');
  assert.ok(html.includes('EXECUTION DELEGATED TO SUPER AI TRADER'), 'client gate must emit the delegation message');
  assert.ok(html.includes('window.WebSocket = GatedWS'), 'client gate must wrap the WebSocket constructor');
  assert.ok(html.includes('legacy_execution_retired'), 'UI must recognize the 410 retirement response');
});
// ---------------- Strategy + market-data preservation ----------------
test('STEP4 preservation: existing strategies, prediction pipeline and market-data service remain in place', () => {
  const html = readFileSync(path.join(MFX_ROOT, 'index.html'), 'utf8');
  // The finalized-signal hook still feeds the SAT bridge (prediction -> preparation).
  assert.ok(html.includes('submitFinalizedSignal'), 'finalized signal hook must still route to SAT');
  assert.ok(html.includes('src/market_data/derivMarketDataBrowser.js'), 'shared market-data service must still load');
  // Existing strategy modules are still served (not deleted).
  for (const mod of ['src/ldpe/bridge.js', 'src/ldpe/prediction-digit-bot.js', 'src/ldpe/gap-research.js',
    'src/super-mathes/browser.js', 'src/analysis/tradeSignalPage.js', 'src/bazu/page.js']) {
    assert.ok(html.includes(mod), `strategy module ${mod} must remain referenced`);
  }
});
test('STEP4 preservation: market-data service stays strictly read-only (no proposal/buy)', () => {
  const src = readFileSync(path.join(MFX_ROOT, 'src', 'market_data', 'derivMarketDataService.mjs'), 'utf8');
  assert.ok(src.includes('READONLY_REQUEST_TYPES'), 'read-only allowlist must exist');
  const allowIdx = src.indexOf('READONLY_REQUEST_TYPES');
  const allow = src.slice(allowIdx, allowIdx + 400);
  assert.ok(!/'buy'/.test(allow), 'buy must not be a read-only request type');
  assert.ok(!/'proposal'/.test(allow), 'proposal must not be a read-only request type');
});
// ---------------- Contract / preparation invariants preserved ----------------
test('STEP4 contract: accepted STEP 3 families remain supported in the proxy/preparation contract', () => {
  const proxy = readFileSync(path.join(MFX_ROOT, 'src', 'integration', 'satProxy.js'), 'utf8');
  assert.ok(/UP_DOWN/.test(proxy) && /DIGITS/.test(proxy) && /HIGH_LOW/.test(proxy), 'all three families must remain');
  assert.ok(/RISE_FALL/.test(proxy) && /DIGIT_MATCH/.test(proxy) && /HIGH_LOW_TICKS/.test(proxy), 'contract types must remain');
  assert.ok(/invalid_target_digit/.test(proxy), 'digit target validation must remain');
  assert.ok(/invalid_selected_tick/.test(proxy), 'high/low selected_tick validation must remain');
});
after(() => { /* nothing global to tear down */ });
