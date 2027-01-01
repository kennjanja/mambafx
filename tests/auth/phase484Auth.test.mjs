// Phase 4.8.4 - Setup, sessions, CSRF, host/origin, rate limiting, API auth.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { initializeAuthSubsystem, AuthInitializationError } from '../../src/auth/lifecycle.mjs';
import { createAuthRouter } from '../../src/auth/router.mjs';
import { isValidHost, isAllowedOrigin, parseCookies } from '../../src/auth/httpSecurity.mjs';
import { SessionManager } from '../../src/auth/sessions.mjs';
import { AuthRateLimiter } from '../../src/auth/ratelimit.mjs';

const PORT = 45999;

function tmpAuth() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-auth484-'));
  const dbPath = join(dir, 'auth.sqlite');
  return { dir, dbPath, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function req(over = {}) {
  return {
    method: 'GET', path: '/api/auth/session',
    host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}`,
    cookie: '', headers: {}, body: undefined, ...over,
  };
}
function parseSetCookie(resp) {
  const sc = (resp.headers || {})['set-cookie'] || '';
  const m = sc.match(/mfx_session=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

// ---------- Setup ----------
test('Setup: one-time token creates administrator; reused token rejected', async () => {
  const { dbPath, cleanup } = tmpAuth();
  const sub = initializeAuthSubsystem({ dbPath });
  try {
    const token = sub.service.generateSetupToken();
    assert.ok(token);
    const r1 = await sub.service.setup({ token, username: 'admin', password: 'correct horse battery' });
    assert.equal(r1.ok, true);
    // reuse after success -> setup already completed
    await assert.rejects(() => sub.service.setup({ token, username: 'admin2', password: 'correct horse battery' }),
      (e) => e.status === 403);
  } finally { sub.close(); cleanup(); }
});

test('Setup: missing/invalid/expired token rejected', async () => {
  const { dbPath, cleanup } = tmpAuth();
  let now = 1000000;
  const sub = initializeAuthSubsystem({ dbPath, now: () => now });
  try {
    const token = sub.service.generateSetupToken({ ttlMs: 1000 });
    await assert.rejects(() => sub.service.setup({ token: '', username: 'a', password: 'correct horse battery' }), (e) => e.status === 403);
    await assert.rejects(() => sub.service.setup({ token: 'wrong', username: 'a', password: 'correct horse battery' }), (e) => e.status === 403);
    now += 5000; // expire
    await assert.rejects(() => sub.service.setup({ token, username: 'a', password: 'correct horse battery' }), (e) => e.status === 403);
  } finally { sub.close(); cleanup(); }
});

test('Setup: token is hashed in memory (not the raw token)', () => {
  const { dbPath, cleanup } = tmpAuth();
  const sub = initializeAuthSubsystem({ dbPath });
  try {
    const token = sub.service.generateSetupToken();
    assert.notEqual(sub.service._setupTokenHash, token);
    assert.equal(sub.service._setupTokenHash.length, 64); // sha256 hex
  } finally { sub.close(); cleanup(); }
});

test('Setup: permanently disabled after account exists (no token generated)', async () => {
  const { dbPath, cleanup } = tmpAuth();
  const sub = initializeAuthSubsystem({ dbPath });
  try {
    const token = sub.service.generateSetupToken();
    await sub.service.setup({ token, username: 'admin', password: 'correct horse battery' });
    assert.equal(sub.service.setupRequired(), false);
    assert.equal(sub.service.generateSetupToken(), null);
  } finally { sub.close(); cleanup(); }
});

test('Setup: corrupt auth database fails closed (no empty recreate)', () => {
  const { dir, dbPath, cleanup } = tmpAuth();
  try {
    writeFileSync(dbPath, 'not a sqlite database at all');
    assert.throws(() => initializeAuthSubsystem({ dbPath }), (e) => e instanceof AuthInitializationError);
  } finally { cleanup(); }
});

// ---------- Login / sessions ----------
async function bootWithAdmin() {
  const { dbPath, cleanup } = tmpAuth();
  const sub = initializeAuthSubsystem({ dbPath });
  const token = sub.service.generateSetupToken();
  await sub.service.setup({ token, username: 'admin', password: 'correct horse battery' });
  return { sub, cleanup };
}

test('Login: success issues session + csrf; wrong password rejected generically', async () => {
  const { sub, cleanup } = await bootWithAdmin();
  try {
    const ok = await sub.service.login({ username: 'admin', password: 'correct horse battery' });
    assert.ok(ok.token && ok.csrfToken);
    await assert.rejects(() => sub.service.login({ username: 'admin', password: 'wrong' }), (e) => e.status === 401 && e.reason === 'invalid_credentials');
  } finally { sub.close(); cleanup(); }
});

test('Session: rotation on login (new token each login)', async () => {
  const { sub, cleanup } = await bootWithAdmin();
  try {
    const a = await sub.service.login({ username: 'admin', password: 'correct horse battery' });
    const b = await sub.service.login({ username: 'admin', password: 'correct horse battery' });
    assert.notEqual(a.token, b.token);
  } finally { sub.close(); cleanup(); }
});

test('Session: idle and absolute expiry', () => {
  let now = 1000000;
  const sm = new SessionManager({ idleMs: 100, absoluteMs: 250, now: () => now });
  const { token } = sm.create(1);
  assert.ok(sm.validate(token));
  now += 101; // idle expired
  assert.equal(sm.validate(token), null);
  const s2 = sm.create(1);
  now += 60; assert.ok(sm.validate(s2.token)); // slide
  now += 60; assert.ok(sm.validate(s2.token));
  now += 140; // absolute expires (created at t, +250)
  assert.equal(sm.validate(s2.token), null);
});

test('Session: only hash stored; revoke and revokeAll', async () => {
  const { sub, cleanup } = await bootWithAdmin();
  try {
    const a = await sub.service.login({ username: 'admin', password: 'correct horse battery' });
    // session map keyed by sha256 hash, not raw token
    assert.ok(sub.sessions._sessions.has((await import('../../src/auth/crypto.mjs')).sha256Hex(a.token)));
    assert.ok(!sub.sessions._sessions.has(a.token));
    sub.service.logout(a.token);
    assert.equal(sub.service.getSession(a.token), null);
  } finally { sub.close(); cleanup(); }
});

test('Password change: requires current password and revokes all sessions', async () => {
  const { sub, cleanup } = await bootWithAdmin();
  try {
    const a = await sub.service.login({ username: 'admin', password: 'correct horse battery' });
    await assert.rejects(() => sub.service.changePassword({ token: a.token, currentPassword: 'wrong', newPassword: 'another good password' }), (e) => e.status === 401);
    const ok = await sub.service.changePassword({ token: a.token, currentPassword: 'correct horse battery', newPassword: 'another good password' });
    assert.equal(ok.ok, true);
    assert.equal(sub.sessions.count(), 0); // all revoked
    // new password works
    const again = await sub.service.login({ username: 'admin', password: 'another good password' });
    assert.ok(again.token);
  } finally { sub.close(); cleanup(); }
});

test('Sessions: cleared on restart (new subsystem has no sessions)', async () => {
  const { dbPath, cleanup } = tmpAuth();
  const sub1 = initializeAuthSubsystem({ dbPath });
  const token = sub1.service.generateSetupToken();
  await sub1.service.setup({ token, username: 'admin', password: 'correct horse battery' });
  const logged = await sub1.service.login({ username: 'admin', password: 'correct horse battery' });
  assert.ok(sub1.service.getSession(logged.token));
  sub1.close();
  const sub2 = initializeAuthSubsystem({ dbPath });
  try {
    assert.equal(sub2.service.getSession(logged.token), null);
    assert.equal(sub2.sessions.count(), 0);
  } finally { sub2.close(); cleanup(); }
});

// ---------- Router: host/origin/CSRF ----------
test('Router: invalid Host rejected; invalid Origin rejected; valid accepted', async () => {
  const { sub, cleanup } = await bootWithAdmin();
  try {
    const router = createAuthRouter(sub.service, { port: PORT });
    const badHost = await router.handle(req({ host: 'evil.example:80' }));
    assert.equal(badHost.status, 403);
    assert.equal(badHost.body.error, 'invalid_host');
    const badOrigin = await router.handle(req({ origin: 'http://evil.example' }));
    assert.equal(badOrigin.status, 403);
    assert.equal(badOrigin.body.error, 'invalid_origin');
    const login = await router.handle(req({ method: 'POST', path: '/api/auth/login', body: { username: 'admin', password: 'correct horse battery' } }));
    assert.equal(login.status, 200);
  } finally { sub.close(); cleanup(); }
});

test('Router: setup requires X-MFX-Setup header', async () => {
  const { dbPath, cleanup } = tmpAuth();
  const sub = initializeAuthSubsystem({ dbPath });
  try {
    const token = sub.service.generateSetupToken();
    const router = createAuthRouter(sub.service, { port: PORT });
    const noHeader = await router.handle(req({ method: 'POST', path: '/api/auth/setup', body: { token, username: 'admin', password: 'correct horse battery' } }));
    assert.equal(noHeader.status, 403);
    assert.equal(noHeader.body.error, 'missing_setup_header');
    const withHeader = await router.handle(req({ method: 'POST', path: '/api/auth/setup', headers: { 'x-mfx-setup': '1' }, body: { token, username: 'admin', password: 'correct horse battery' } }));
    assert.equal(withHeader.status, 200);
  } finally { sub.close(); cleanup(); }
});

test('CSRF: missing/incorrect token rejected on password change; valid accepted', async () => {
  const { sub, cleanup } = await bootWithAdmin();
  try {
    const login = await sub.service.login({ username: 'admin', password: 'correct horse battery' });
    const router = createAuthRouter(sub.service, { port: PORT });
    const cookie = `mfx_session=${encodeURIComponent(login.token)}`;
    const noCsrf = await router.handle(req({ method: 'POST', path: '/api/auth/password', cookie, body: { currentPassword: 'correct horse battery', newPassword: 'another good password' } }));
    assert.equal(noCsrf.status, 403);
    const badCsrf = await router.handle(req({ method: 'POST', path: '/api/auth/password', cookie, headers: { 'x-mfx-csrf': 'wrong' }, body: {} }));
    assert.equal(badCsrf.status, 403);
    const good = await router.handle(req({ method: 'POST', path: '/api/auth/password', cookie, headers: { 'x-mfx-csrf': login.csrfToken }, body: { currentPassword: 'correct horse battery', newPassword: 'another good password' } }));
    assert.equal(good.status, 200);
  } finally { sub.close(); cleanup(); }
});

test('Session endpoint: 401 when unauthenticated, 200 with csrf when authenticated', async () => {
  const { sub, cleanup } = await bootWithAdmin();
  try {
    const login = await sub.service.login({ username: 'admin', password: 'correct horse battery' });
    const router = createAuthRouter(sub.service, { port: PORT });
    const unauth = await router.handle(req({}));
    assert.equal(unauth.status, 401);
    const authed = await router.handle(req({ cookie: `mfx_session=${encodeURIComponent(login.token)}` }));
    assert.equal(authed.status, 200);
    assert.equal(authed.body.csrfToken, login.csrfToken);
  } finally { sub.close(); cleanup(); }
});

// ---------- Host/Origin helpers ----------
test('Host/Origin: allowlist correct', () => {
  assert.equal(isValidHost(`127.0.0.1:${PORT}`, PORT), true);
  assert.equal(isValidHost(`localhost:${PORT}`, PORT), true);
  assert.equal(isValidHost(`evil.example:${PORT}`, PORT), false);
  assert.equal(isValidHost('', PORT), false);
  assert.equal(isAllowedOrigin(`http://127.0.0.1:${PORT}`, PORT), true);
  assert.equal(isAllowedOrigin('http://evil.example', PORT), false);
  assert.equal(isAllowedOrigin(undefined, PORT, { allowAbsent: true }), true);
  assert.equal(isAllowedOrigin(undefined, PORT, { allowAbsent: false }), false);
  assert.deepEqual(parseCookies('a=1; mfx_session=xyz'), { a: '1', mfx_session: 'xyz' });
});

// ---------- Rate limiting ----------
test('Rate limit: repeated failures trigger temporary lockout; recovers after expiry', async () => {
  const { dbPath, cleanup } = tmpAuth();
  let now = 1000000;
  const sub = initializeAuthSubsystem({ dbPath, now: () => now });
  try {
    const token = sub.service.generateSetupToken();
    await sub.service.setup({ token, username: 'admin', password: 'correct horse battery' });
    for (let i = 0; i < 5; i++) {
      await assert.rejects(() => sub.service.login({ username: 'admin', password: 'wrong' }), (e) => e.status === 401 || e.status === 429);
    }
    // After 5 failures the account is temporarily locked -> 429
    await assert.rejects(() => sub.service.login({ username: 'admin', password: 'correct horse battery' }), (e) => e.status === 429);
    now += 6 * 60 * 1000; // advance past lockout
    const ok = await sub.service.login({ username: 'admin', password: 'correct horse battery' });
    assert.ok(ok.token);
  } finally { sub.close(); cleanup(); }
});

test('Rate limit: global auth request limit returns 429', () => {
  let now = 1000000;
  const rl = new AuthRateLimiter({ globalMax: 3, globalWindowMs: 1000, now: () => now });
  rl.recordGlobal(); rl.recordGlobal(); rl.recordGlobal();
  assert.equal(rl.isGlobalLimited(), true);
  now += 2000;
  assert.equal(rl.isGlobalLimited(), false);
  assert.ok(rl.progressiveDelay(5) > rl.progressiveDelay(1));
});