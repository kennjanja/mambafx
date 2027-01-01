// Phase 4.8.5.1 - F-1 (malformed Cookie handling), F-2 (canonical data dir),
// F-3 (startup failure cleanup), F-4 (Windows ACL policy verification).
// Isolated temp dirs only; no Deriv / Playwright / trading.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { parseCookies, MalformedCookieError } from '../../src/auth/httpSecurity.mjs';
import { createAuthRouter } from '../../src/auth/router.mjs';
import { initializeAuthSubsystem } from '../../src/auth/lifecycle.mjs';
import { resolveDataPaths, defaultDataDir } from '../../src/auth/dataPaths.mjs';
import { applicationInstanceKey, createApplicationInstanceGuard } from '../../src/auth/appInstance.mjs';
import {
  verifyAclPolicy, hardenDataDirectoryAcl, hardenFileAcl, ACL_STATUS, isWindows,
  verifyDataDirectoryAcl, currentUserIdentity,
} from '../../src/auth/windowsAcl.mjs';
import { openAuthDatabase } from '../../src/auth/store.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MFX_ROOT = join(__dirname, '..', '..');

function freePort() {
  return new Promise((resolvePort, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolvePort(p)); });
  });
}
async function waitUp(url, tries = 200) {
  for (let i = 0; i < tries; i++) {
    try { await fetch(url); return true; } catch { await new Promise((r) => setTimeout(r, 50)); }
  }
  return false;
}
function rawRequest(port, text) {
  return new Promise((resolveReq) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(text));
    let buf = '';
    s.on('data', (d) => { buf += d.toString('latin1'); });
    s.on('end', () => resolveReq(buf));
    s.on('error', () => resolveReq(buf || 'SOCKET_ERROR'));
    setTimeout(() => { try { s.destroy(); } catch {} resolveReq(buf || 'TIMEOUT'); }, 3000);
  });
}
function statusLine(txt) { const m = String(txt).match(/^HTTP\/1\.1 (\d{3})/); return m ? Number(m[1]) : null; }
function tmpRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-4851-'));
  return { dir, cleanup: () => { try { rmSync(dir, { recursive: true, force: true }); } catch {} } };
}

// ─────────────────────────────────────────────────────────────────────────────
// F-1 — malformed Cookie handling
// ─────────────────────────────────────────────────────────────────────────────
const MALFORMED = ['%E0%A4%A', '%', '%ZZ', '%E0%A4', '%C0%AF'];

test('F-1: parseCookies throws typed MalformedCookieError (code invalid_cookie, status 400)', () => {
  for (const v of MALFORMED) {
    assert.throws(() => parseCookies('mfx_session=' + v), (e) => {
      assert.ok(e instanceof MalformedCookieError);
      assert.equal(e.code, 'invalid_cookie');
      assert.equal(e.status, 400);
      assert.equal(e.message, 'invalid_cookie');
      return true;
    }, 'must reject malformed value: ' + v);
  }
});

test('F-1: malformed cookie among multiple cookies is rejected (not silently skipped)', () => {
  assert.throws(
    () => parseCookies('a=ok; mfx_session=%E0%A4%A; beta=ok'),
    (e) => e instanceof MalformedCookieError && e.code === 'invalid_cookie',
  );
});

test('F-1: valid cookies still parse correctly (no behavioural change)', () => {
  const out = parseCookies('a=1; mfx_session=' + encodeURIComponent('abc_DEF-123') + '; b=hello%20world');
  assert.equal(out.a, '1');
  assert.equal(out.mfx_session, 'abc_DEF-123');
  assert.equal(out.b, 'hello world');
  assert.deepEqual(parseCookies(''), {});
  assert.deepEqual(parseCookies(undefined), {});
});

test('F-1: router returns controlled 400 invalid_cookie for all auth routes', async () => {
  const port = 47101;
  const { dir, cleanup } = tmpRoot();
  const sub = initializeAuthSubsystem({ dbPath: join(dir, 'auth.sqlite') });
  const router = createAuthRouter(sub.service, { port });
  try {
    const base = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, headers: {} };
    const cases = [
      { method: 'POST', path: '/api/auth/logout' },
      { method: 'GET', path: '/api/auth/session' },
      { method: 'POST', path: '/api/auth/password' },
    ];
    for (const v of MALFORMED) {
      for (const c of cases) {
        const r = await router.handle({ ...base, ...c, cookie: 'mfx_session=' + v });
        assert.equal(r.status, 400, `${c.method} ${c.path} malformed=${v}`);
        assert.deepEqual(r.body, { ok: false, error: 'invalid_cookie' });
        assert.ok(!JSON.stringify(r.body).includes('URIError'));
        assert.ok(!JSON.stringify(r.body).includes('stack'));
      }
    }
  } finally { sub.close(); cleanup(); }
});

test('F-1: live HTTP server returns 400 invalid_cookie on protected + auth routes', async (t) => {
  const port = await freePort();
  const dataDir = mkdtempSync(join(tmpdir(), 'mfx-4851-live-'));
  t.after(() => { try { rmSync(dataDir, { recursive: true, force: true }); } catch {} });
  const child = spawn(process.execPath, ['server.js'], {
    cwd: MFX_ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port), MAMBAFX_PROXY_PORT: String(port), MAMBAFX_PROXY_HOST: '127.0.0.1',
      MAMBAFX_DATA_DIR: dataDir, MAMBAFX_AUTH_DB: join(dataDir, 'auth.sqlite'),
      MAMBAFX_PREPARATION_DB: join(dataDir, 'preparation.sqlite'),
    }),
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  t.after(() => { try { child.kill(); } catch {} });
  const base = `http://127.0.0.1:${port}`;
  assert.ok(await waitUp(base + '/api/auth/session'), 'server up');

  for (const v of MALFORMED) {
    for (const p of ['/api/execution/readiness', '/api/auth/session', '/api/auth/logout', '/api/phase8/seal']) {
      const resp = await rawRequest(port,
        `GET ${p} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nCookie: mfx_session=${v}\r\nConnection: close\r\n\r\n`);
      assert.equal(statusLine(resp), 400, `${p} malformed=${v} -> ${String(resp).slice(0, 80)}`);
      assert.ok(/invalid_cookie/.test(resp), 'body must say invalid_cookie for ' + p);
      assert.ok(!/URIError|stack|node:internal/.test(resp), 'no internal detail leaked');
    }
  }
  const post = await rawRequest(port,
    `POST /api/auth/logout HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nCookie: mfx_session=%E0%A4%A\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`);
  assert.equal(statusLine(post), 400);
  assert.ok(/invalid_cookie/.test(post));
  const ok = await fetch(base + '/api/auth/session');
  assert.equal(ok.status, 401, 'valid unauth request still served');
});

// ─────────────────────────────────────────────────────────────────────────────
// F-2 — canonical data-directory + lock-directory consistency
// ─────────────────────────────────────────────────────────────────────────────
test('F-2: default data directory is outside the repo (%LOCALAPPDATA%\\MambaFX)', () => {
  const d = defaultDataDir({ LOCALAPPDATA: 'C:\\Users\\X\\AppData\\Local' });
  assert.equal(d, join('C:\\Users\\X\\AppData\\Local', 'MambaFX'));
  const p = resolveDataPaths({ LOCALAPPDATA: 'C:\\Users\\X\\AppData\\Local' }, 'C:\\repo\\mambafx');
  assert.equal(p.dataDir, join('C:\\Users\\X\\AppData\\Local', 'MambaFX'));
  assert.notEqual(resolve(p.dataDir).toLowerCase(), resolve('C:\\repo\\mambafx\\.local').toLowerCase());
});

test('F-2: explicit MAMBAFX_DATA_DIR override is honoured for both lock and DB paths', () => {
  const dir = 'C:\\Data\\MFX-Custom';
  const p = resolveDataPaths({ MAMBAFX_DATA_DIR: dir }, 'C:\\repo\\mambafx');
  assert.equal(p.dataDir, dir);
  assert.equal(p.authDbPath, join(dir, 'auth.sqlite'));
  assert.equal(p.preparationDbPath, join(dir, 'preparation.sqlite'));
});

test('F-2: lock guard is keyed on the canonical resolved data directory', () => {
  const p = resolveDataPaths({ MAMBAFX_DATA_DIR: 'C:\\Data\\MFX-Custom' }, 'C:\\repo\\mambafx');
  const g = createApplicationInstanceGuard({ dataDir: p.dataDir });
  assert.equal(g.normalizedKey, applicationInstanceKey(p.dataDir));
  assert.ok(g.normalizedKey.includes('mfx-custom'));
});

test('F-2: server.js resolves lock dir from canonical resolver and reuses it (no .local fallback)', () => {
  const src = readFileSync(join(MFX_ROOT, 'server.js'), 'utf8');
  assert.ok(!src.includes("process.env.MAMBAFX_DATA_DIR || require('path').resolve(__dirname, '.local')"),
    'old independent lock-dir expression must be gone');
  assert.ok(/createApplicationInstanceGuard\(\{ dataDir: lockDataDir \}\)/.test(src),
    'guard must be created from canonical lockDataDir');
  assert.ok(/const lockPaths = resolveCanonicalPaths\(process\.env, __dirname\)/.test(src),
    'lock paths resolved from the canonical resolver');
  assert.ok(/global\.__mfxDataPaths \|\| dpMod\.resolveDataPaths/.test(src),
    'DB paths reuse the resolved canonical paths');
});

test('F-2: second instance rejected, lock released after failure allows re-acquire', async () => {
  const { dir, cleanup } = tmpRoot();
  try {
    const g1 = createApplicationInstanceGuard({ dataDir: dir });
    const g2 = createApplicationInstanceGuard({ dataDir: dir });
    await g1.acquire();
    await assert.rejects(() => g2.acquire(), (e) => e && e.code === 'already_running');
    g1.release();
    const g3 = createApplicationInstanceGuard({ dataDir: dir });
    await g3.acquire();
    g3.release();
  } finally { cleanup(); }
});

test('F-2: successful restart after orderly shutdown (lock re-acquirable)', async () => {
  const { dir, cleanup } = tmpRoot();
  try {
    const g1 = createApplicationInstanceGuard({ dataDir: dir });
    await g1.acquire();
    g1.release();
    const g2 = createApplicationInstanceGuard({ dataDir: dir });
    await g2.acquire();
    assert.equal(g2.held, true);
    g2.release();
  } finally { cleanup(); }
});

// ─────────────────────────────────────────────────────────────────────────────
// F-3 — startup failure cleanup
// ─────────────────────────────────────────────────────────────────────────────
function readServerSrc() { return readFileSync(join(MFX_ROOT, 'server.js'), 'utf8'); }

test('F-3: single_instance_unavailable branch routes through __mfxStartupCleanup (no bare exit)', () => {
  const src = readServerSrc();
  const idx = src.indexOf("reason === 'single_instance_unavailable'");
  assert.ok(idx > 0, 'branch present');
  const window = src.slice(idx, idx + 700);
  assert.ok(/__mfxStartupCleanup\(/.test(window), 'branch must invoke __mfxStartupCleanup');
  assert.ok(/execution_single_instance_unavailable/.test(window), 'original error reason preserved');
  assert.ok(/single_instance_unavailable/.test(window), 'original error identity retained');
});

test('F-3: cleanup is idempotent and touches only this processguard (source + behaviour)', async () => {
  const src = readServerSrc();
  assert.ok(/__mfxStartupCleanupCount \+= 1/.test(src), 'cleanup has an idempotency counter');
  assert.ok(/const g = global\.__mfxAppInstanceGuard;[\s\S]{0,80}global\.__mfxAppInstanceGuard = null;[\s\S]{0,40}g\.release\(\);/.test(src),
    'guard reference is captured and nulled before release (never double-released)');
  // Behaviour: calling release() twice is safe and does not throw.
  const { dir, cleanup } = tmpRoot();
  try {
    const g = createApplicationInstanceGuard({ dataDir: dir });
    await g.acquire();
    g.release();
    g.release();
    assert.equal(g.held, false);
  } finally { cleanup(); }
});

test('F-3: another process lock is not released by this process cleanup', async () => {
  const { dir, cleanup } = tmpRoot();
  try {
    // Simulate another process holding the pipe (guard gOther).
    const gOther = createApplicationInstanceGuard({ dataDir: dir });
    await gOther.acquire();
    // This process never acquired (its guard is null) - cleanup must not release gOther.
    const gThis = createApplicationInstanceGuard({ dataDir: dir });
    await assert.rejects(() => gThis.acquire(), (e) => e && e.code === 'already_running');
    // gOther still holds; a fresh acquire still fails.
    const gThird = createApplicationInstanceGuard({ dataDir: dir });
    await assert.rejects(() => gThird.acquire(), (e) => e && e.code === 'already_running');
    gOther.release();
  } finally { cleanup(); }
});

test('F-3: original startup error identity survives cleanup', () => {
  const src = readServerSrc();
  // The cleanup logs err.reason || err.message before exiting.
  assert.ok(/console\.error\('\[startup\] failed at stage: ' \+ stage/.test(src));
  assert.ok(/err\.reason \|\| err\.message/.test(src));
});

test('F-3: application starts after the owning process releases its lock', async () => {
  const { dir, cleanup } = tmpRoot();
  try {
    const owner = createApplicationInstanceGuard({ dataDir: dir });
    await owner.acquire();
    owner.release();
    const contender = createApplicationInstanceGuard({ dataDir: dir });
    await contender.acquire();
    assert.equal(contender.held, true);
    contender.release();
  } finally { cleanup(); }
});

// ─────────────────────────────────────────────────────────────────────────────
// F-4 — Windows ACL policy verification (mocked + live-when-Windows)
// ─────────────────────────────────────────────────────────────────────────────
const ACL_OK_DIR = [
  'C:\\data\\mambafx BUILTIN\\Administrators:(OI)(CI)(F)',
  '                 NT AUTHORITY\\SYSTEM:(OI)(CI)(F)',
  '                 NJANJA\\Administrator:(OI)(CI)(F)',
  'Successfully processed 1 files; Failed processing 0 files',
].join('\r\n');

test('F-4 (mock): expected principals present -> policy ok', () => {
  const v = verifyAclPolicy(ACL_OK_DIR, { kind: 'directory', requiredPrincipals: ['SYSTEM', 'Administrators', 'NJANJA\\Administrator'] });
  assert.equal(v.ok, true);
});

test('F-4 (mock): unexpected Users access is rejected (fail closed)', () => {
  const acl = ACL_OK_DIR.replace('NJANJA\\Administrator:(OI)(CI)(F)',
    'NJANJA\\Administrator:(OI)(CI)(F)\r\n                 BUILTIN\\Users:(OI)(CI)(R)');
  const v = verifyAclPolicy(acl, { kind: 'directory', requiredPrincipals: ['SYSTEM', 'Administrators', 'NJANJA\\Administrator'] });
  assert.equal(v.ok, false);
  assert.match(v.reason, /forbidden_principal:users/);
});

test('F-4 (mock): unexpected Everyone access is rejected', () => {
  const acl = ACL_OK_DIR.replace('NJANJA\\Administrator:(OI)(CI)(F)',
    'NJANJA\\Administrator:(OI)(CI)(F)\r\n                 Everyone:(OI)(CI)(F)');
  const v = verifyAclPolicy(acl, { kind: 'file', requiredPrincipals: ['SYSTEM', 'Administrators', 'NJANJA\\Administrator'] });
  assert.equal(v.ok, false);
  assert.match(v.reason, /forbidden_principal:everyone/);
});

test('F-4 (mock): missing required principal is rejected', () => {
  const acl = 'C:\\data\\mambafx BUILTIN\\Administrators:(OI)(CI)(F)\r\n                 NT AUTHORITY\\SYSTEM:(OI)(CI)(F)';
  const v = verifyAclPolicy(acl, { kind: 'directory', requiredPrincipals: ['SYSTEM', 'Administrators', 'NJANJA\\Administrator'] });
  assert.equal(v.ok, false);
  assert.match(v.reason, /missing_principal:administrator/);
});

test('F-4 (mock): insufficient/excessive permission entry is rejected', () => {
  const acl = ACL_OK_DIR.replace('NJANJA\\Administrator:(OI)(CI)(F)',
    'NJANJA\\Administrator:(OI)(CI)(R)');
  const v = verifyAclPolicy(acl, { kind: 'directory', requiredPrincipals: ['SYSTEM', 'Administrators', 'NJANJA\\Administrator'] });
  assert.equal(v.ok, false);
  assert.match(v.reason, /insufficient_permission/);
});

test('F-4 (mock): unparseable/empty ACL fails closed', () => {
  assert.equal(verifyAclPolicy('', { kind: 'directory', requiredPrincipals: ['SYSTEM'] }).ok, false);
  assert.equal(verifyAclPolicy('garbage', { kind: 'directory', requiredPrincipals: ['SYSTEM'] }).ok, false);
});

test('F-4 (live Windows): harden directory + verify policy; Users injection fails', () => {
  if (!isWindows()) { assert.ok(true, 'non-Windows: live ACL unavailable'); return; }
  const { dir, cleanup } = tmpRoot();
  try {
    const r = hardenDataDirectoryAcl(dir);
    assert.equal(r.status, ACL_STATUS.ENFORCED);
    // Verify the directory policy via our verifier.
    const v = verifyDataDirectoryAcl(dir, { user: currentUserIdentity() });
    assert.equal(v.ok, true, JSON.stringify(v.failures));
    // Inject a Users grant and confirm our verifier rejects it.
    // (uses icacls directly; test-only directory)
    execFileSync('icacls', [dir, '/grant', 'Users:(OI)(CI)R'], { windowsHide: true });
    const v2 = verifyDataDirectoryAcl(dir, { user: currentUserIdentity() });
    assert.equal(v2.ok, false);
    assert.ok(v2.failures.some((f) => /forbidden_principal:users/.test(f)));
  } finally { cleanup(); }
});

test('F-4 (live Windows): db + WAL/SHM ACL verification', () => {
  if (!isWindows()) { assert.ok(true, 'non-Windows: live ACL unavailable'); return; }
  const { dir, cleanup } = tmpRoot();
  try {
    hardenDataDirectoryAcl(dir);
    const dbPath = join(dir, 'auth.sqlite');
    const db = openAuthDatabase(dbPath);
    db.exec('CREATE TABLE IF NOT EXISTS t(x)');
    db.close();
    // Create WAL/SHM side files by opening again in WAL mode and touching.
    const db2 = openAuthDatabase(dbPath);
    db2.exec('PRAGMA journal_mode=WAL');
    db2.exec('INSERT INTO t(x) VALUES (1)');
    // Keep db2 open while verifying so -wal/-shm exist.
    const v = verifyDataDirectoryAcl(dir, { user: currentUserIdentity() });
    assert.equal(v.ok, true, JSON.stringify(v.failures));
    db2.close();
  } finally { cleanup(); }
});

test('F-4: non-Windows path reports UNAVAILABLE and never claims success', () => {
  if (isWindows()) { assert.ok(true, 'Windows: live path covered above'); return; }
  const r = verifyDataDirectoryAcl('C:\\tmp', {});
  assert.equal(r.status, ACL_STATUS.UNAVAILABLE);
  assert.equal(r.ok, false);
});