// Phase 4.4 (C4) — Bounded cross-process journal lock waiting/retry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExecutionJournal, JournalProcessLock } from '../../src/execution/journal/executionJournal.mjs';

function tmp() { return mkdtempSync(join(tmpdir(), 'mfx-p44-c4-')); }

test('second acquisition waits for the first to release (bounded retry succeeds)', async () => {
  const dir = tmp();
  const a = new JournalProcessLock(dir, { lockFilePath: join(dir, '.l'), forceFallback: true, timeoutMs: 5000, retryBaseMs: 5, retryMaxMs: 20 });
  const b = new JournalProcessLock(dir, { lockFilePath: join(dir, '.l'), forceFallback: true, timeoutMs: 5000, retryBaseMs: 5, retryMaxMs: 20 });
  let aAcquired = false, bAcquired = false, order = [];
  const pa = a.withLock(async () => { aAcquired = true; order.push('a'); await new Promise((r) => setTimeout(r, 80)); });
  await new Promise((r) => setTimeout(r, 15));
  const pb = b.withLock(async () => { bAcquired = true; order.push('b'); });
  await Promise.all([pa, pb]);
  assert.equal(aAcquired, true);
  assert.equal(bAcquired, true);
  assert.deepEqual(order, ['a', 'b']); // b waited for a to release
});

test('bounded timeout produces a clear timeout error (no unbounded wait)', async () => {
  const dir = tmp();
  const holder = new JournalProcessLock(dir, { lockFilePath: join(dir, '.l'), forceFallback: true, timeoutMs: 1000 });
  const waiter = new JournalProcessLock(dir, { lockFilePath: join(dir, '.l'), forceFallback: true, timeoutMs: 80, retryBaseMs: 5, retryMaxMs: 20 });
  let release;
  const holding = holder.withLock(() => new Promise((r) => { release = r; }));
  await new Promise((r) => setTimeout(r, 15));
  await assert.rejects(() => waiter.withLock(async () => { }), /timed out/);
  release();
  await holding;
});

test('permanent (non-contention) failure does not retry', async () => {
  const dir = tmp();
  const { writeFileSync } = await import('node:fs');
  // A FILE where a parent directory is needed -> mkdirSync fails with a permanent
  // path error (not contention) -> must NOT retry.
  writeFileSync(join(dir, 'afile'), 'x');
  const bad = new JournalProcessLock(dir, {
    lockFilePath: join(dir, 'afile', 'cannot.lock'),
    forceFallback: true, timeoutMs: 1000, retryBaseMs: 5, retryMaxMs: 20,
  });
  const start = Date.now();
  await assert.rejects(() => bad.withLock(async () => { }), /journal lock path invalid|journal lock file failed/);
  // Must fail immediately, not after the full timeout.
  assert.ok(Date.now() - start < 500, 'permanent error must not be retried until timeout');
});

test('concurrent appends via appendAsync keep unique, gap-free sequence numbers', async () => {
  const dir = tmp();
  const j = new ExecutionJournal(dir, { forceFallbackLock: true, lockTimeoutMs: 5000 });
  const jobs = [];
  for (let i = 0; i < 20; i++) jobs.push(j.appendAsync(`I-${i}`, 'evt', 'VALIDATED', {}));
  const entries = await Promise.all(jobs);
  const seqs = entries.map((e) => e.journalSequence).sort((a, b) => a - b);
  assert.deepEqual(seqs, Array.from({ length: 20 }, (_, i) => i + 1));
  assert.equal(j.integrityStatus().clean, true);
});

test('recovery (readAllAsync) and append stay mutually exclusive', async () => {
  const dir = tmp();
  const j = new ExecutionJournal(dir, { forceFallbackLock: true, lockTimeoutMs: 5000 });
  const results = await Promise.all([
    j.appendAsync('A', 'evt', 'VALIDATED', {}),
    j.readAllAsync(),
    j.appendAsync('B', 'evt', 'VALIDATED', {}),
    j.readAllAsync(),
  ]);
  assert.ok(results[0] && results[2]);
  assert.equal(j.integrityStatus().clean, true);
  assert.equal(j.readAll().length, 2);
});

test('corrupt journal still detected after retry changes', async () => {
  const dir = tmp();
  const j = new ExecutionJournal(dir, { forceFallbackLock: true });
  await j.appendAsync('I-1', 'evt', 'VALIDATED', {});
  const { readdirSync, appendFileSync } = await import('node:fs');
  const f = readdirSync(dir).find((n) => n.startsWith('journal-'));
  appendFileSync(join(dir, f), 'garbage line\n');
  await assert.rejects(() => j.readAllAsync());
});
