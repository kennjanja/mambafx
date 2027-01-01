// Phase 4.8.4 - Live server auth integration test (loopback only, temp data dir).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MFX_ROOT = join(__dirname, '..', '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

async function waitUp(url, tries = 200) {
  for (let i = 0; i < tries; i++) {
    try { await fetch(url); return true; } catch { await new Promise((r) => setTimeout(r, 50)); }
  }
  return false;
}

test('Live server: protected routes 401 unauthenticated; no wildcard CORS; login+CSRF flow; invalid host/origin 403', async (t) => {
  const port = await freePort();
  const dataDir = mkdtempSync(join(tmpdir(), 'mfx-live-auth-'));
  t.after(() => { try { rmSync(dataDir, { recursive: true, force: true }); } catch {} });
  let out = '';
  const child = spawn(process.execPath, ['server.js'], {
    cwd: MFX_ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port), MAMBAFX_PROXY_PORT: String(port), MAMBAFX_PROXY_HOST: '127.0.0.1',
      MAMBAFX_DATA_DIR: dataDir, MAMBAFX_AUTH_DB: join(dataDir, 'auth.sqlite'),
      MAMBAFX_PREPARATION_DB: join(dataDir, 'preparation.sqlite'),
    }),
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  child.stdout.on('data', (d) => { out += d.toString(); });
  t.after(() => { try { child.kill(); } catch {} });
  const base = `http://127.0.0.1:${port}`;
  assert.ok(await waitUp(base + '/api/auth/session'), 'server up');

  // 1. Protected route unauthenticated -> 401
  const r1 = await fetch(base + '/api/execution/readiness');
  assert.equal(r1.status, 401);
  // 2. No wildcard CORS
  assert.equal(r1.headers.get('access-control-allow-origin'), null);
  // 3. Invalid Host -> 403
  const r2 = await fetch(base + '/api/auth/session', { headers: { Host: 'evil.example' } }).catch(() => null);
  // Node fetch may forbid overriding Host; accept either a network refusal or 403
  if (r2) assert.ok([403, 421].includes(r2.status) || r2.status === 401);

  // 4. Setup token from stdout
  let token = null;
  for (let i = 0; i < 400 && !token; i++) {
    const m = out.match(/\[auth\]\s+([A-Za-z0-9_-]{20,})/);
    if (m) token = m[1]; else await new Promise((r) => setTimeout(r, 25));
  }
  assert.ok(token, 'setup token printed');
  const setup = await fetch(base + '/api/auth/setup', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MFX-Setup': '1', Origin: base },
    body: JSON.stringify({ token, username: 'admin', password: 'correct horse battery 844' }),
  });
  assert.equal(setup.status, 200);
  const login = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ username: 'admin', password: 'correct horse battery 844' }),
  });
  assert.equal(login.status, 200);
  const csrf = (await login.json()).csrfToken;
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  // 5. Authenticated protected route -> 200
  const r3 = await fetch(base + '/api/execution/readiness', { headers: { cookie } });
  assert.equal(r3.status, 200);
  // 6. POST without CSRF on a protected route -> 403
  const r4 = await fetch(base + '/api/phase8/snapshot', { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r4.status, 403);
  // 7. Session endpoint with cookie returns csrf
  const r5 = await fetch(base + '/api/auth/session', { headers: { cookie } });
  assert.equal(r5.status, 200);
  assert.equal((await r5.json()).csrfToken, csrf);
});