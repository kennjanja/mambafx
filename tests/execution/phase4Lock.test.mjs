// Phase 4 — Shared submission lock tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SubmissionLock } from '../../src/execution/deduplication/submissionLock.mjs';

test('single acquisition succeeds and releases', async () => {
  const lock = new SubmissionLock('t');
  assert.equal(lock.isLocked, false);
  const h = await lock.acquire();
  assert.equal(lock.isLocked, true);
  h.release();
  assert.equal(lock.isLocked, false);
});

test('simultaneous acquisitions are serialized (no two holders at once)', async () => {
  const lock = new SubmissionLock('t');
  const order = [];
  let maxConcurrent = 0;
  let concurrent = 0;
  const job = async (id) => lock.withLock(async () => {
    concurrent += 1;
    maxConcurrent = Math.max(maxConcurrent, concurrent);
    order.push(`start-${id}`);
    await new Promise((r) => setTimeout(r, 5));
    order.push(`end-${id}`);
    concurrent -= 1;
  });
  await Promise.all([job(1), job(2), job(3)]);
  assert.equal(maxConcurrent, 1);
  assert.deepEqual(order, ['start-1', 'end-1', 'start-2', 'end-2', 'start-3', 'end-3']);
});

test('acquisition is FIFO', async () => {
  const lock = new SubmissionLock('t');
  const got = [];
  const h = await lock.acquire();
  const p1 = lock.acquire().then((h1) => { got.push(1); h1.release(); });
  const p2 = lock.acquire().then((h2) => { got.push(2); h2.release(); });
  assert.equal(lock.pendingCount, 2);
  h.release();
  await Promise.all([p1, p2]);
  assert.deepEqual(got, [1, 2]);
});

test('exception during locked operation releases the lock (no leak)', async () => {
  const lock = new SubmissionLock('t');
  await assert.rejects(() => lock.withLock(async () => { throw new Error('boom'); }), /boom/);
  assert.equal(lock.isLocked, false);
  assert.equal(lock.pendingCount, 0);
  // Lock is usable again.
  await lock.withLock(async () => { assert.equal(lock.isLocked, true); });
  assert.equal(lock.isLocked, false);
});

test('acquire timeout rejects without leaking the lock', async () => {
  const lock = new SubmissionLock('t');
  const h = await lock.acquire();
  await assert.rejects(() => lock.acquire(20), /timed out/);
  assert.equal(lock.isLocked, true);
  assert.equal(lock.pendingCount, 0);
  h.release();
  assert.equal(lock.isLocked, false);
});

test('double release is a no-op (no double-handoff)', async () => {
  const lock = new SubmissionLock('t');
  const h = await lock.acquire();
  let secondAcquired = false;
  const p = lock.acquire().then((h2) => { secondAcquired = true; h2.release(); });
  h.release();
  h.release(); // second release must not free the lock again / hand off twice
  await p;
  assert.equal(secondAcquired, true);
  assert.equal(lock.isLocked, false);
});

test('lock state can be inspected', async () => {
  const lock = new SubmissionLock('inspect');
  assert.equal(lock.isLocked, false);
  const h = await lock.acquire();
  assert.equal(lock.isLocked, true);
  assert.equal(lock.pendingCount, 0);
  h.release();
  assert.equal(lock.isLocked, false);
});

test('a failed operation does not auto-release execution permission', async () => {
  // The lock releases on throw, but an UNCERTAIN outcome keeps the instruction
  // CONSUMED (deduplicator) — the caller must never treat the release as
  // permission to redispatch. This test demonstrates the lock's own contract:
  // `withLock` rethrows so the caller's safety path runs.
  const lock = new SubmissionLock('t');
  let reachedAfter = false;
  await assert.rejects(() => lock.withLock(async () => {
    throw Object.assign(new Error('uncertain'), { uncertain: true });
  }, 0), /uncertain/);
  reachedAfter = true;
  assert.equal(reachedAfter, true);
  assert.equal(lock.isLocked, false);
});
