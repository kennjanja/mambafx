// Phase 4.8.4.2 - Static allowlist/containment (F1/F2), DB migration (F1),
// concurrent setup (F3), logout CSRF (F4). Temp dirs only; no Deriv/Playwright.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  isContained, sanitizeRequestPath, isAllowedStaticAsset, resolveStaticAsset,
} from '../../src/auth/staticAssets.mjs';
import { resolveDataPaths, migrateLegacyDatabase, MigrationError, defaultDataDir } from '../../src/auth/dataPaths.mjs';
import { initializeAuthSubsystem } from '../../src/auth/lifecycle.mjs';
import { createAuthRouter } from '../../src/auth/router.mjs';
import { openPreparationDatabase, PreparationRepository } from '../../src/preparation/persistence/preparationRepository.mjs';
import { PREPARATION_STATES } from '../../src/preparation/models/preparationRecord.mjs';

const ROOT = join(process.cwd());
const PORT = 45999;

// ---------- F2 path containment ----------
test('F2: isContained enforces directory boundary', () => {
  assert.equal(isContained('C:\\repo\\mambafx', 'C:\\repo\\mambafx\\src\\a.js'), true);
  assert.equal(isContained('C:\\repo\\mambafx', 'C:\\repo\\mambafx-x\\a.js'), false); // sibling prefix
  assert.equal(isContained('C:\\repo\\mambafx', 'C:\\repo\\mambafx'), false); // dir itself
});

test('F2: sanitizeRequestPath rejects traversal variants', () => {
  const bad = [
    '../server.js', '..\\server.js', 'src/../../server.js', 'src/%2e%2e/server.js',
    '%252e%252e/server.js', '..%5cserver.js', '/etc/passwd', 'C:\\Windows\\win.ini',
    'src/mix/../../../x', 'a%00b', '%', '   ',
  ];
  for (const p of bad) assert.equal(sanitizeRequestPath(p), null, 'should reject ' + p);
  assert.equal(sanitizeRequestPath('index.html'), 'index.html');
  assert.equal(sanitizeRequestPath('src/trading/dashboardAuto.js'), 'src/trading/dashboardAuto.js');
});

test('F2: encoded/double-encoded traversal resolves to null', () => {
  assert.equal(resolveStaticAsset(ROOT, '../server.js'), null);
  assert.equal(resolveStaticAsset(ROOT, '%2e%2e%2fserver.js'), null);
  assert.equal(resolveStaticAsset(ROOT, '%252e%252e%252fserver.js'), null);
  assert.equal(resolveStaticAsset(ROOT, '..\\server.js'), null);
  assert.equal(resolveStaticAsset(ROOT, 'C:\\Users\\Administrator\\mambafx\\server.js'), null);
});

// ---------- F1 allowlist ----------
test('F1: sensitive files denied by allowlist', () => {
  const denied = [
    'server.js', 'src/auth/crypto.mjs', 'src/auth/store.mjs', 'src/execution/executionSafety.mjs',
    'src/preparation/manager/preparationManager.mjs', 'tests/auth/phase484Auth.test.mjs',
    'docs/PHASE_4_8_4_AUTHENTICATION_IMPLEMENTATION.md', '.git/config', '.gitignore',
    '.local/auth.sqlite', '.local/preparation.sqlite', '.env', 'package.json',
    'src/integration/satProxy.js', 'src/market_data/derivMarketDataOther.mjs',
  ];
  for (const p of denied) assert.equal(isAllowedStaticAsset(p), false, 'must deny ' + p);
  // extension-only allowed but not under an approved root
  assert.equal(isAllowedStaticAsset('random.js'), false);
  // Phase 4.8.4.6 (D-1): vetted browser-side modules are narrowly allowed
  for (const p of [
    'src/integration/satSignalBridge.js',
    'src/market_data/derivMarketDataBrowser.js',
    'src/market_data/derivMarketDataService.mjs',
    'src/market_data/eventEmitter.mjs',
  ]) assert.equal(isAllowedStaticAsset(p), true, 'must allow vetted browser module ' + p);
});

test('F1: legitimate login/shell asset allowed', () => {
  assert.equal(isAllowedStaticAsset('index.html'), true);
  assert.equal(isAllowedStaticAsset('src/trading/dashboardAuto.js'), true);
  assert.equal(resolveStaticAsset(ROOT, 'index.html'), join(ROOT, 'index.html'));
});

test('F1: resolveStaticAsset returns null for existing sensitive repo files', () => {
  assert.equal(resolveStaticAsset(ROOT, 'server.js'), null);
  assert.equal(resolveStaticAsset(ROOT, 'src/auth/crypto.mjs'), null);
  assert.equal(resolveStaticAsset(ROOT, '.git/config'), null);
});

// ---------- F1 DB migration ----------
function tmpRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-4842-'));
  return { dir, cleanup: () => { try { rmSync(dir, { recursive: true, force: true }); } catch {} } };
}

test('F1 migration: legacy DB copied to new path, verified, legacy preserved', () => {
  const { dir, cleanup } = tmpRoot();
  try {
    const legacyDir = join(dir, 'repo', '.local');
    const newDir = join(dir, 'appdata', 'MambaFX');
    mkdirSync(legacyDir, { recursive: true });
    const legacyPath = join(legacyDir, 'auth.sqlite');
    const targetPath = join(newDir, 'auth.sqlite');
    // create a valid legacy sqlite
    const db = openPreparationDatabase(legacyPath);
    db.close();
    const res = migrateLegacyDatabase(legacyPath, targetPath);
    assert.equal(res.migrated, true);
    assert.equal(existsSync(targetPath), true);
    assert.equal(existsSync(legacyPath), true, 'legacy preserved');
  } finally { cleanup(); }
});

test('F1 migration: no DB at either location -> no migration (no fresh admin)', () => {
  const { dir, cleanup } = tmpRoot();
  try {
    const res = migrateLegacyDatabase(join(dir, 'legacy.sqlite'), join(dir, 'new.sqlite'));
    assert.equal(res.migrated, false);
    assert.equal(res.reason, 'no_database');
  } finally { cleanup(); }
});

test('F1 migration: corrupt legacy DB fails closed', () => {
  const { dir, cleanup } = tmpRoot();
  try {
    const legacyPath = join(dir, 'auth.sqlite');
    writeFileSync(legacyPath, 'not a sqlite db');
    assert.throws(() => migrateLegacyDatabase(legacyPath, join(dir, 'new', 'auth.sqlite')), (e) => e instanceof MigrationError);
    assert.equal(existsSync(join(dir, 'new', 'auth.sqlite')), false);
  } finally { cleanup(); }
});

test('F1 dataPaths: default data dir outside repo, env overrides honoured', () => {
  const dir = defaultDataDir({ LOCALAPPDATA: 'C:\\Users\\X\\AppData\\Local' });
  assert.equal(dir, join('C:\\Users\\X\\AppData\\Local', 'MambaFX'));
  const p = resolveDataPaths({ MAMBAFX_DATA_DIR: 'C:\\Data\\MFX' }, 'C:\\repo\\mambafx');
  assert.equal(p.dataDir, 'C:\\Data\\MFX');
  assert.equal(p.authDbPath, join('C:\\Data\\MFX', 'auth.sqlite'));
  const p2 = resolveDataPaths({ MAMBAFX_AUTH_DB: 'C:\\X\\a.sqlite' }, 'C:\\repo\\mambafx');
  assert.equal(p2.authDbPath, 'C:\\X\\a.sqlite');
});

// ---------- F3 concurrent setup ----------
test('F3: concurrent setup with same token -> exactly one succeeds, one admin', async () => {
  const { dir, cleanup } = tmpRoot();
  const dbPath = join(dir, 'auth.sqlite');
  const sub = initializeAuthSubsystem({ dbPath });
  try {
    const token = sub.service.generateSetupToken();
    const results = await Promise.allSettled([
      sub.service.setup({ token, username: 'admin1', password: 'correct horse battery 1' }),
      sub.service.setup({ token, username: 'admin2', password: 'correct horse battery 2' }),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'exactly one succeeds');
    assert.equal(rejected.length, 1, 'exactly one rejected');
    assert.equal(sub.repository.hasAccount(), true);
    // token cannot be reused
    await assert.rejects(() => sub.service.setup({ token, username: 'admin3', password: 'correct horse battery 3' }));
    // exactly one account row
    const count = sub.db.prepare('SELECT COUNT(*) c FROM accounts').get();
    assert.equal(Number(count.c), 1);
    // setup permanently disabled
    assert.equal(sub.service.generateSetupToken(), null);
  } finally { sub.close(); cleanup(); }
});

// ---------- F4 logout CSRF ----------
test('F4: logout requires session-bound CSRF; missing/invalid rejected; valid revokes', async () => {
  const { dir, cleanup } = tmpRoot();
  const dbPath = join(dir, 'auth.sqlite');
  const sub = initializeAuthSubsystem({ dbPath });
  try {
    const token = sub.service.generateSetupToken();
    await sub.service.setup({ token, username: 'admin', password: 'correct horse battery' });
    const login = await sub.service.login({ username: 'admin', password: 'correct horse battery' });
    const router = createAuthRouter(sub.service, { port: PORT });
    const cookie = `mfx_session=${encodeURIComponent(login.token)}`;
    const req = (over = {}) => ({ method: 'POST', path: '/api/auth/logout', host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}`, cookie, headers: {}, ...over });
    const missing = await router.handle(req());
    assert.equal(missing.status, 403);
    const invalid = await router.handle(req({ headers: { 'x-mfx-csrf': 'wrong' } }));
    assert.equal(invalid.status, 403);
    const valid = await router.handle(req({ headers: { 'x-mfx-csrf': login.csrfToken } }));
    assert.equal(valid.status, 200);
    assert.equal(sub.service.getSession(login.token), null, 'session revoked');
  } finally { sub.close(); cleanup(); }
});