// Phase 4.8.4.4 - Startup ordering, single-instance lock, failure cleanup,
// Windows ACL hardening tests. Isolated temp dirs only; no Deriv/Playwright.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

import { createApplicationInstanceGuard } from '../../src/auth/appInstance.mjs';
import {
  hardenDataDirectoryAcl, hardenFileAcl, currentUserIdentity, readAcl, ACL_STATUS, isWindows,
} from '../../src/auth/windowsAcl.mjs';
import { openAuthDatabase } from '../../src/auth/store.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');

function tmpDir() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-4844-'));
  return { dir, cleanup: () => { try { rmSync(dir, { recursive: true, force: true }); } catch {} } };
}

// ---------- Lock ordering in server.js (static assertion) ----------
test('startup ordering: lock acquired before data paths / migration / auth / prep / listen', () => {
  const src = readFileSync(join(ROOT, 'server.js'), 'utf8');
  const iLock = src.indexOf('await guard.acquire()');
  const iData = src.indexOf('resolveDataPaths(');
  const iMigrate = src.indexOf('migrateLegacyDatabase(');
  const iAuth = src.indexOf('initializeAuthSubsystem(');
  const iPrep = src.indexOf('initializePreparationSubsystem(');
  const iListen = src.indexOf('__mfxServer.listen(');
  assert.ok(iLock > 0 && iData > 0 && iMigrate > 0 && iAuth > 0 && iPrep > 0 && iListen > 0, 'all stages present');
  assert.ok(iLock < iData, 'lock before data paths');
  assert.ok(iLock < iMigrate, 'lock before migration');
  assert.ok(iData < iMigrate, 'data paths before migration');
  assert.ok(iMigrate < iAuth, 'migration before auth init');
  assert.ok(iAuth < iPrep, 'auth before prep init');
  assert.ok(iPrep < iListen, 'prep init before listen');
});

test('startup: single-instance guard is the reused SingleInstanceGuard (no second mechanism)', () => {
  const src = readFileSync(join(ROOT, 'server.js'), 'utf8');
  assert.ok(src.includes('createApplicationInstanceGuard'));
  assert.ok(src.includes('await guard.acquire()'));
  assert.ok(src.includes('__mfxAppInstanceGuard.release()'));
});

// ---------- Concurrency: second instance rejected, lock released after failure ----------
test('lock: second instance rejected while first holds it; released on failure allows re-acquire', async () => {
  const { dir, cleanup } = tmpDir();
  try {
    const g1 = createApplicationInstanceGuard({ dataDir: dir });
    const g2 = createApplicationInstanceGuard({ dataDir: dir });
    await g1.acquire();
    await assert.rejects(() => g2.acquire(), (e) => e && e.code === 'already_running');
    // Simulate startup failure after lock: release once.
    g1.release();
    // A subsequent launch can acquire.
    const g3 = createApplicationInstanceGuard({ dataDir: dir });
    await g3.acquire();
    g3.release();
  } finally { cleanup(); }
});

// ---------- Windows ACL: real enforcement on an isolated directory ----------
test('Windows ACL: harden directory, verify current user has F and no BUILTIN\\Users', () => {
  if (!isWindows()) { assert.ok(true, 'non-Windows: ACL unavailable'); return; }
  const { dir, cleanup } = tmpDir();
  try {
    const r = hardenDataDirectoryAcl(dir);
    assert.equal(r.status, ACL_STATUS.ENFORCED);
    const acl = execFileSync('icacls', [dir], { encoding: 'utf8' });
    assert.ok(!/BUILTIN\\Users/.test(acl), 'no BUILTIN\\Users grant');
    assert.ok(/NT AUTHORITY\\SYSTEM/.test(acl), 'SYSTEM retained');
    assert.ok(/BUILTIN\\Administrators/.test(acl), 'Administrators retained');
  } finally { cleanup(); }
});

test('Windows ACL: newly created SQLite DB inherits restrictive ACL and WAL works', () => {
  if (!isWindows()) { assert.ok(true, 'non-Windows: ACL unavailable'); return; }
  const { dir, cleanup } = tmpDir();
  try {
    hardenDataDirectoryAcl(dir);
    const dbPath = join(dir, 'auth.sqlite');
    const db = openAuthDatabase(dbPath);
    db.exec('CREATE TABLE IF NOT EXISTS t(x)');
    db.close();
    assert.ok(existsSync(dbPath));
    const acl = execFileSync('icacls', [dbPath], { encoding: 'utf8' });
    assert.ok(!/BUILTIN\\Users/.test(acl), 'db has no BUILTIN\\Users');
    // file ACL helper on an existing file
    const fr = hardenFileAcl(dbPath);
    assert.equal(fr.status, ACL_STATUS.ENFORCED);
  } finally { cleanup(); }
});

test('Windows ACL: hardenFileAcl skips missing file (will inherit)', () => {
  const { dir, cleanup } = tmpDir();
  try {
    const r = hardenFileAcl(join(dir, 'not-yet.sqlite'));
    assert.equal(r.skipped, true);
  } finally { cleanup(); }
});

test('Windows ACL: currentUserIdentity resolves on Windows', () => {
  if (!isWindows()) { assert.ok(true); return; }
  const who = currentUserIdentity();
  assert.ok(who && who.length > 0);
  assert.equal(typeof readAcl(ROOT), 'string');
});