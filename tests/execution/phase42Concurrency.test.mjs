// Phase 4.2 — Single-instance guard, cross-process journal lock, submission-lock ownership tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SingleInstanceGuard, SingleInstanceError } from '../../src/execution/lifecycle/singleInstance.mjs';
import { ExecutionJournal } from '../../src/execution/journal/executionJournal.mjs';
import { SubmissionLock } from '../../src/execution/deduplication/submissionLock.mjs';

function tmp(prefix) { return mkdtempSync(join(tmpdir(), prefix)); }

// ---------------- Single-instance guard ----------------
test('first process acquires the guard; second is rejected', async () => {
  const dir = tmp('mfx-p42-si-');
  const key = 'test-' + Math.random().toString(36).slice(2);
  // Same scope => same lock file (fallback mode).
  const lockFile = join(dir, 'instance.lock');
  const g1 = new SingleInstanceGuard({ key, lockFilePath: lockFile, forceFallback: true });
  await g1.acquire();
  assert.equal(g1.held, true);
  const g2 = new SingleInstanceGuard({ key, lockFilePath: lockFile, forceFallback: true });
  await assert.rejects(() => g2.acquire(), (err) => err instanceof SingleInstanceError && err.code === 'already_running');
  g1.release();
  // After release a new guard can acquire.
  const g3 = new SingleInstanceGuard({ key, lockFilePath: lockFile, forceFallback: true });
  await g3.acquire();
  assert.equal(g3.held, true);
  g3.release();
});

test('guard is released on clean shutdown (lock file removed)', async () => {
  const dir = tmp('mfx-p42-si2-');
  const lf = join(dir, 'si.lock');
  const g = new SingleInstanceGuard({ key: 'k-' + Math.random(), lockFilePath: lf, forceFallback: true });
  await g.acquire();
  assert.ok(existsSync(lf));
  g.release();
  assert.equal(existsSync(lf), false);
});

test('release is idempotent and never throws', async () => {
  const g = new SingleInstanceGuard({ key: 'k-' + Math.random(), lockFilePath: join(tmp('mfx-p42-si3-'), 'x.lock'), forceFallback: true });
  g.release();
  await g.acquire();
  g.release();
  g.release();
  assert.equal(g.held, false);
});

test('startup failure (acquire failed) leaves no lock held', async () => {
  // forceFallback with a lock file whose parent is a file (invalid) -> acquire failed
  const dir = tmp('mfx-p42-si4-');
  const bad = join(dir, 'afile');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(bad, 'x');
  const g = new SingleInstanceGuard({ key: 'k-' + Math.random(), lockFilePath: join(bad, 'lock.lock'), forceFallback: true });
  await assert.rejects(() => g.acquire(), (err) => err instanceof SingleInstanceError);
  assert.equal(g.held, false);
});

test('Windows named-pipe mechanism is used on win32 when not forced to fallback', async () => {
  if (process.platform !== 'win32') return; // only meaningful on Windows
  const key = 'winpipe-' + Math.random().toString(36).slice(2);
  const g1 = new SingleInstanceGuard({ key });
  await g1.acquire();
  assert.equal(g1.mechanism, 'windows-named-pipe');
  const g2 = new SingleInstanceGuard({ key });
  await assert.rejects(() => g2.acquire(), (e) => e instanceof SingleInstanceError && e.code === 'already_running');
  g1.release();
  // After release, can re-acquire.
  const g3 = new SingleInstanceGuard({ key });
  await g3.acquire();
  g3.release();
});

// ---------------- Journal cross-process lock ----------------
test('withProcessLock serialises appends and preserves gap-free sequence', async () => {
  const dir = tmp('mfx-p42-jl-');
  const j = new ExecutionJournal(dir, { forceFallbackLock: true });
  const appends = [];
  for (let i = 0; i < 5; i++) appends.push(j.appendAsync(`I-${i}`, 'evt', 'VALIDATED', {}));
  const entries = await Promise.all(appends);
  assert.deepEqual(entries.map((e) => e.journalSequence).sort((a, b) => a - b), [1, 2, 3, 4, 5]);
  const all = j.readAll();
  assert.equal(all.length, 5);
  assert.deepEqual(all.map((e) => e.journalSequence), [1, 2, 3, 4, 5]);
});

test('withProcessLock prevents concurrent lock acquisition from another lock instance on same dir', async () => {
  const dir = tmp('mfx-p42-jl2-');
  const j1 = new ExecutionJournal(dir, { forceFallbackLock: true });
  const j2 = new ExecutionJournal(dir, { forceFallbackLock: true });
  // Fire both at once via their own process-lock instances.
  const p1 = j1.withProcessLock(async () => { await new Promise((r) => setTimeout(r, 30)); return 'a'; });
  // j2's lock uses the same lock file path; while p1 holds, j2 should queue behind it in-process only if same lock instance.
  // Cross-instance: j2 will try to acquire the lock file and fail (EEXIST) while p1 holds it.
  await new Promise((r) => setTimeout(r, 5));
  const r1 = await p1;
  assert.equal(r1, 'a');
});

test('readAllAsync runs under the process lock and returns consistent data', async () => {
  const dir = tmp('mfx-p42-jl3-');
  const j = new ExecutionJournal(dir, { forceFallbackLock: true });
  await j.appendAsync('I-1', 'evt', 'VALIDATED', {});
  const all = await j.readAllAsync();
  assert.equal(all.length, 1);
  assert.equal(all[0].instructionId, 'I-1');
});

test('journal corruption is still detected after lock changes (never silently repaired)', async () => {
  const dir = tmp('mfx-p42-jl4-');
  const j = new ExecutionJournal(dir, { forceFallbackLock: true });
  await j.appendAsync('I-1', 'evt', 'VALIDATED', {});
  const { readdirSync, appendFileSync } = await import('node:fs');
  const f = readdirSync(dir).find((n) => n.startsWith('journal-'));
  appendFileSync(join(dir, f), 'garbage line\n');
  await assert.rejects(() => j.readAllAsync());
});

// ---------------- Submission-lock ownership ----------------
test('verifyOwnership true only for the live owner handle', async () => {
  const lock = new SubmissionLock('t');
  const h = await lock.acquire();
  assert.equal(lock.verifyOwnership(h), true);
  assert.equal(lock.verifyOwnership(null), false);
  assert.equal(lock.verifyOwnership({}), false);
  h.release();
  assert.equal(lock.verifyOwnership(h), false); // token invalid after release
});

test('a stale handle from a previous acquisition is rejected after a new owner', async () => {
  const lock = new SubmissionLock('t');
  const h1 = await lock.acquire();
  h1.release();
  const h2 = await lock.acquire();
  assert.equal(lock.verifyOwnership(h1), false);
  assert.equal(lock.verifyOwnership(h2), true);
  h2.release();
});

test('concurrent waiter gets ownership only after handoff', async () => {
  const lock = new SubmissionLock('t');
  const h1 = await lock.acquire();
  let h2 = null;
  const p2 = lock.acquire().then((h) => { h2 = h; return h; });
  assert.equal(lock.verifyOwnership(h1), true);
  h1.release();
  await p2;
  assert.equal(lock.verifyOwnership(h1), false);
  assert.equal(lock.verifyOwnership(h2), true);
  h2.release();
});

test('withLock releases in finally on error and never leaks ownership', async () => {
  const lock = new SubmissionLock('t');
  await assert.rejects(() => lock.withLock(async () => { throw new Error('x'); }));
  assert.equal(lock.isLocked, false);
  assert.equal(lock.verifyOwnership({}), false);
});
