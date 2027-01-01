// Phase 4 — Append-only journal tests (ported from SAT journal semantics).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExecutionJournal, JournalCorruptionError, validateEntry } from '../../src/execution/journal/executionJournal.mjs';

function tmpJournal() {
  const dir = mkdtempSync(join(tmpdir(), 'mfx-journal-'));
  return { dir, journal: new ExecutionJournal(dir) };
}
function journalFiles(dir) {
  return readdirSync(dir).filter((n) => /^journal-.*\.log$/.test(n));
}

test('append writes one immutable JSON line with increasing sequence', () => {
  const { dir, journal } = tmpJournal();
  const e1 = journal.append('I-1', 'auto_execution_started', 'SUBMITTING_ORDER', { a: 1 });
  const e2 = journal.append('I-1', 'purchase_clicked', 'SUBMITTING_ORDER', { b: 2 });
  assert.equal(e1.journalSequence, 1);
  assert.equal(e2.journalSequence, 2);
  const files = journalFiles(dir);
  assert.equal(files.length, 1);
  const lines = readFileSync(join(dir, files[0]), 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  const parsed = lines.map((l) => JSON.parse(l));
  assert.equal(parsed[0].instruction_id, 'I-1');
  assert.equal(parsed[1].event, 'purchase_clicked');
  assert.ok(parsed[0].entry_id);
  assert.ok(parsed[0].timestamp);
});

test('append preserves order and readAll returns sequence-ordered entries', () => {
  const { journal } = tmpJournal();
  for (let i = 1; i <= 5; i++) journal.append(`I-${i}`, 'evt', null, { n: i });
  const entries = journal.readAll();
  assert.equal(entries.length, 5);
  assert.deepEqual(entries.map((e) => e.journalSequence), [1, 2, 3, 4, 5]);
  assert.deepEqual(entries.map((e) => e.instructionId), ['I-1', 'I-2', 'I-3', 'I-4', 'I-5']);
});

test('readAll can filter by instruction_id', () => {
  const { journal } = tmpJournal();
  journal.append('I-1', 'a', null, {});
  journal.append('I-2', 'b', null, {});
  journal.append('I-1', 'c', null, {});
  const entries = journal.readAll('I-1');
  assert.deepEqual(entries.map((e) => e.event), ['a', 'c']);
});

test('malformed record raises JournalCorruptionError on strict read', () => {
  const { dir, journal } = tmpJournal();
  journal.append('I-1', 'ok', null, {});
  const f = journalFiles(dir)[0];
  appendFileSync(join(dir, f), '{not valid json}\n');
  assert.throws(() => journal.readAll(), JournalCorruptionError);
});

test('structurally invalid record raises on strict read', () => {
  const { dir, journal } = tmpJournal();
  journal.append('I-1', 'ok', null, {});
  const f = journalFiles(dir)[0];
  appendFileSync(join(dir, f), JSON.stringify({ event: 'no-instruction-id' }) + '\n');
  assert.throws(() => journal.readAll(), JournalCorruptionError);
});

test('an incomplete final line is a corruption signal on strict read', () => {
  const { dir, journal } = tmpJournal();
  journal.append('I-1', 'ok', null, {});
  const f = journalFiles(dir)[0];
  // Simulate a crash mid-append: truncated JSON with no newline.
  appendFileSync(join(dir, f), '{"instruction_id":"I-2","event":"partial');
  assert.throws(() => journal.readAll(), JournalCorruptionError);
  // integrityStatus is the non-raising view.
  const status = journal.integrityStatus();
  assert.equal(status.clean, false);
  assert.ok(status.problemCount >= 1);
});

test('corrupt journal is never repaired, truncated or deleted automatically', () => {
  const { dir, journal } = tmpJournal();
  journal.append('I-1', 'ok', null, {});
  const f = journalFiles(dir)[0];
  const before = readFileSync(join(dir, f), 'utf8');
  appendFileSync(join(dir, f), 'garbage line\n');
  try { journal.readAll(); } catch { /* expected */ }
  const after = readFileSync(join(dir, f), 'utf8');
  assert.ok(after.startsWith(before)); // earlier valid records preserved verbatim
  assert.ok(after.includes('garbage line')); // never silently removed
});

test('append refuses to continue past a corrupt journal (unordered append blocked)', () => {
  const { dir, journal } = tmpJournal();
  journal.append('I-1', 'ok', null, {});
  const f = journalFiles(dir)[0];
  appendFileSync(join(dir, f), '{broken}\n');
  assert.throws(() => journal.append('I-2', 'next', null, {}));
});

test('validateEntry accepts valid and rejects invalid records', () => {
  assert.doesNotThrow(() => validateEntry({ instruction_id: 'I-1', event: 'x' }));
  assert.throws(() => validateEntry({ event: 'x' }), JournalCorruptionError);
  assert.throws(() => validateEntry({ instruction_id: '', event: 'x' }), JournalCorruptionError);
  assert.throws(() => validateEntry({ instruction_id: 'I-1', event: '' }), JournalCorruptionError);
  assert.throws(() => validateEntry([]), JournalCorruptionError);
  assert.throws(() => validateEntry(null), JournalCorruptionError);
});

test('contractIdsFor returns only recorded contract ids', () => {
  const { journal } = tmpJournal();
  journal.append('I-1', 'execution_confirmed', 'EXECUTED', {}, { contractId: 'C-1' });
  journal.append('I-1', 'note', null, {});
  assert.deepEqual(journal.contractIdsFor('I-1'), ['C-1']);
});

test('lastStateFor returns the most recent entry for an instruction', () => {
  const { journal } = tmpJournal();
  journal.append('I-1', 'a', 'VALIDATED', {});
  journal.append('I-1', 'b', 'SUBMITTING_ORDER', {});
  assert.equal(journal.lastStateFor('I-1').event, 'b');
});

test('journal entries are independent across instructions (no cross-contamination)', () => {
  const { journal } = tmpJournal();
  journal.append('I-A', 'purchase_clicked', 'SUBMITTING_ORDER', {});
  journal.append('I-B', 'validated', 'VALIDATED', {});
  assert.equal(journal.contractIdsFor('I-B').length, 0);
  assert.equal(journal.lastStateFor('I-B').event, 'validated');
});
