// Phase 4.4 (C3) — Windows persistence path normalization for lock identities.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePersistPath, normalizeScopeKey, SingleInstanceGuard } from '../../src/execution/lifecycle/singleInstance.mjs';

test('case-insensitive equivalents produce the same normalized path (win32)', () => {
  const base = process.platform === 'win32' ? 'C:\\Users\\X\\exec\\' : '/tmp/exec/';
  const a = normalizePersistPath(base + 'executions.sqlite3', base);
  const b = normalizePersistPath((base + 'EXECUTIONS.SQLITE3').toLowerCase() === (base + 'executions.sqlite3').toLowerCase() ? base + 'EXECUTIONS.SQLITE3' : base + 'executions.sqlite3', base);
  assert.equal(a, b);
});

test('forward/backslash variants normalize consistently', () => {
  const p1 = normalizePersistPath('C:/Users/X/exec/db.sqlite3', 'C:/Users/X');
  const p2 = normalizePersistPath('C:\\Users\\X\\exec\\db.sqlite3', 'C:/Users/X');
  assert.equal(p1, p2);
});

test('relative vs absolute equivalent paths normalize consistently', () => {
  const base = process.platform === 'win32' ? 'C:\\Users\\X' : '/home/x';
  const abs = normalizePersistPath(joinBase(base, 'exec', 'db.sqlite3'), base);
  const rel = normalizePersistPath('exec/db.sqlite3', base);
  assert.equal(abs, rel);
});

test('. and .. segments are resolved', () => {
  const base = process.platform === 'win32' ? 'C:\\Users\\X' : '/home/x';
  const a = normalizePersistPath(joinBase(base, 'exec', 'db.sqlite3'), base);
  const b = normalizePersistPath('exec/sub/../db.sqlite3', base);
  assert.equal(a, b);
  const c = normalizePersistPath('./exec/./db.sqlite3', base);
  assert.equal(a, c);
});

test('distinct persistence directories remain distinct identities', () => {
  const base = process.platform === 'win32' ? 'C:\\Users\\X' : '/home/x';
  const a = normalizePersistPath(joinBase(base, 'exec-a', 'db.sqlite3'), base);
  const b = normalizePersistPath(joinBase(base, 'exec-b', 'db.sqlite3'), base);
  assert.notEqual(a, b);
});

test('invalid (empty / non-string) path is rejected (returns empty)', () => {
  assert.equal(normalizePersistPath(''), '');
  assert.equal(normalizePersistPath(null), '');
  assert.equal(normalizePersistPath(undefined), '');
  assert.equal(normalizePersistPath('   '), '');
});

test('exec: scope keys normalize the same path to the same pipe identity', () => {
  const base = process.platform === 'win32' ? 'C:\\Users\\X' : '/home/x';
  const k1 = normalizeScopeKey('exec:' + joinBase(base, 'exec', 'db.sqlite3'));
  const k2 = normalizeScopeKey('exec:exec/db.sqlite3');
  // k2 resolves relative to cwd, so compare the absolute forms instead:
  const k1b = normalizeScopeKey('exec:' + normalizePersistPath(joinBase(base, 'exec', 'db.sqlite3'), base));
  assert.equal(k1, k1b);
  // Two guards with equivalent keys -> same pipe name.
  const g1 = new SingleInstanceGuard({ key: k1 });
  const g2 = new SingleInstanceGuard({ key: k1b });
  assert.equal(g1.pipeName, g2.pipeName);
});

function joinBase(base, ...parts) {
  const sep = process.platform === 'win32' ? '\\' : '/';
  return base + sep + parts.join(sep);
}
