// Phase 4.2 — Native append-only execution journal with cross-process locking.
//
// Preserves all SAT / Phase-4 journal semantics:
//   * append-only JSONL, daily files, gap-free monotonic `journal_sequence`,
//     fsync'd writes, strict `readAll` (corruption raises JournalCorruptionError),
//     never repairs/truncates/deletes, integrityStatus() diagnostics.
//
// Phase 4.2 hardening:
//   * The in-process no-op lock is replaced by a real CROSS-PROCESS lock
//     (Windows named pipe bound per journal directory, auto-released by the OS
//     on process exit; O_EXCL lock file on non-Windows). See JournalProcessLock.
//   * `withProcessLock(fn)` (async) runs `fn` while holding the cross-process
//     lock — use it for append+read sequences or recovery vs append exclusion.
//   * `appendAsync(...)` performs the append while holding the cross-process
//     lock (use this for cross-process-safe writes; the synchronous `append`
//     remains for in-process audit writes and does NOT claim cross-process
//     exclusivity).

import {
  readFileSync, readdirSync, appendFileSync, openSync, closeSync,
  fsyncSync, mkdirSync, writeFileSync, existsSync,
} from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export class JournalCorruptionError extends Error {
  constructor(message, { path = null, lineNumber = null } = {}) {
    super(message);
    this.name = 'JournalCorruptionError';
    this.path = path;
    this.lineNumber = lineNumber;
  }
}

const REQUIRED_EVENT_KEYS = ['instruction_id', 'event'];

export function validateEntry(record) {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) {
    throw new JournalCorruptionError('journal record is not a JSON object');
  }
  for (const key of REQUIRED_EVENT_KEYS) {
    if (!(key in record)) throw new JournalCorruptionError(`journal record missing '${key}' field`);
  }
  if (typeof record.instruction_id !== 'string' || !record.instruction_id) {
    throw new JournalCorruptionError('journal record has an invalid instruction_id');
  }
  if (typeof record.event !== 'string' || !record.event) {
    throw new JournalCorruptionError('journal record has an invalid event name');
  }
}

function utcStamp() { return new Date().toISOString(); }
function utcDateCompact() {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}
function makeEntryId(instructionId) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('.', '');
  return `${instructionId}-${stamp}-${randomUUID().slice(0, 8)}`;
}

export class JournalEntry {
  constructor({
    instructionId, event, state = null, report = {}, contractId = null,
    error = null, executionAttemptId = null, journalSequence = null,
    entryId = null, timestamp = null, detail = null,
  }) {
    this.entryId = entryId || makeEntryId(instructionId);
    this.instructionId = instructionId;
    this.event = event;
    this.state = state;
    this.report = report || {};
    this.contractId = contractId;
    this.error = error;
    this.executionAttemptId = executionAttemptId;
    this.journalSequence = journalSequence;
    this.timestamp = timestamp || utcStamp();
    this.detail = detail;
  }
  toDict() {
    return {
      entry_id: this.entryId,
      instruction_id: this.instructionId,
      event: this.event,
      state: this.state,
      report: this.report,
      contract_id: this.contractId,
      error: this.error,
      execution_attempt_id: this.executionAttemptId,
      journal_sequence: this.journalSequence,
      timestamp: this.timestamp,
      ...(this.detail !== null && this.detail !== undefined ? { detail: this.detail } : {}),
    };
  }
  toLine() { return JSON.stringify(this.toDict()); }
}

// --- cross-process lock (named pipe on Windows; O_EXCL lock file elsewhere) ---
import net from 'node:net';
import { createHash } from 'node:crypto';

export const JOURNAL_LOCK_PIPE_PREFIX = 'MambaFX-JournalLock-';

function lockNameFor(dirKey) {
  const hash = createHash('sha256').update(String(dirKey || 'journal')).digest('hex').slice(0, 24);
  return `${JOURNAL_LOCK_PIPE_PREFIX}${hash}`;
}

export class JournalProcessLock {
  constructor(dirKey, {
    lockFilePath = null, forceFallback = false,
    timeoutMs = 15000, retryBaseMs = 10, retryMaxMs = 200,
  } = {}) {
    this.dirKey = String(dirKey || 'journal');
    this.pipeName = lockNameFor(this.dirKey);
    this.lockFilePath = lockFilePath;
    this.forceFallback = forceFallback;
    this.timeoutMs = timeoutMs;
    this.retryBaseMs = retryBaseMs;
    this.retryMaxMs = retryMaxMs;
    this._queue = Promise.resolve();
  }

  /**
   * Attempt ONE acquisition. Resolves with a handle on success. Rejects with an
   * Error that carries `.contended = true` ONLY when the lock is already held
   * (EADDRINUSE on the named pipe / EEXIST on the fallback lock file). Every
   * other failure is a permanent error and MUST NOT be retried.
   */
  _tryAcquireOnce() {
    if (process.platform === 'win32' && !this.forceFallback) {
      return new Promise((resolve, reject) => {
        const server = net.createServer((socket) => {
          try { socket.write(JSON.stringify({ mambafx: 'journal-lock', held: true }) + '\n'); } catch { /* ignore */ }
          socket.end();
        });
        server.once('error', (err) => {
          if (err && err.code === 'EADDRINUSE') {
            const e = new Error('journal lock is held by another process');
            e.contended = true;
            reject(e);
          } else {
            reject(new Error(`journal lock failed (${err && err.code}): ${err && err.message}`));
          }
        });
        server.listen(`\\\\.\\pipe\\${this.pipeName}`, () => {
          resolve({ release: () => { try { server.close(); } catch { /* ignore */ } } });
        });
      });
    }
    if (!this.lockFilePath) {
      return Promise.reject(new Error('journal lock requires lockFilePath for fallback'));
    }
    try {
      mkdirSync(dirname(this.lockFilePath), { recursive: true });
    } catch (err) {
      return Promise.reject(new Error(`journal lock path invalid (${err && err.code})`));
    }
    try {
      const fd = openSync(this.lockFilePath, 'wx');
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      closeSync(fd);
      return Promise.resolve({ release: () => { try { unlinkSync(this.lockFilePath); } catch { /* ignore */ } } });
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        const e = new Error('journal lock file is held by another process');
        e.contended = true;
        return Promise.reject(e);
      }
      // Permission / invalid path / other permanent failures are NOT retried.
      return Promise.reject(new Error(`journal lock file failed (${err && err.code}): ${err && err.message}`));
    }
  }

  /**
   * Bounded wait + retry on contention only. Uses exponential backoff between
   * `retryBaseMs` and `retryMaxMs` until `timeoutMs` elapses, then throws a
   * clear timeout error. Permanent failures propagate immediately.
   */
  async _acquireCrossProcess() {
    const deadline = Date.now() + this.timeoutMs;
    let delay = this.retryBaseMs;
    for (;;) {
      try {
        return await this._tryAcquireOnce();
      } catch (err) {
        if (!err || err.contended !== true) throw err; // permanent error: no retry
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new Error(`journal lock acquisition timed out after ${this.timeoutMs}ms (held by another process)`);
        }
        await new Promise((r) => setTimeout(r, Math.min(delay, remaining)));
        delay = Math.min(delay * 2, this.retryMaxMs);
      }
    }
  }

  withLock(fn) {
    const run = this._queue.then(async () => {
      const handle = await this._acquireCrossProcess();
      try { return await fn(); }
      finally { try { handle.release(); } catch { /* ignore */ } }
    });
    this._queue = run.then(() => undefined, () => undefined);
    return run;
  }
}

import { unlinkSync } from 'node:fs';
import { dirname } from 'node:path';

export class ExecutionJournal {
  constructor(path = null, options = {}) {
    this.dir = path ? String(path) : join(process.cwd(), 'data', 'execution_journal');
    mkdirSync(this.dir, { recursive: true });
    this._forceFallbackLock = Boolean(options.forceFallbackLock);
    this._processLock = new JournalProcessLock(this.dir, {
      lockFilePath: join(this.dir, '.mfx-journal.lock'),
      forceFallback: this._forceFallbackLock,
      timeoutMs: Number.isFinite(options.lockTimeoutMs) ? options.lockTimeoutMs : 15000,
      retryBaseMs: Number.isFinite(options.retryBaseMs) ? options.retryBaseMs : 10,
      retryMaxMs: Number.isFinite(options.retryMaxMs) ? options.retryMaxMs : 200,
    });
  }

  _pathFor(dateStr) { return join(this.dir, `journal-${dateStr}.log`); }

  _files() {
    return readdirSync(this.dir)
      .filter((n) => /^journal-.*\.log$/.test(n))
      .sort()
      .map((n) => join(this.dir, n));
  }

  // Run `fn` while holding the cross-process journal lock (async).
  withProcessLock(fn) {
    return this._processLock.withLock(fn);
  }

  _highestSequence() {
    const sequences = [];
    const seen = new Set();
    for (const path of this._files()) {
      const text = readFileSync(path, 'utf8');
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        let data;
        try { data = JSON.parse(line); }
        catch {
          throw new JournalCorruptionError(`Malformed journal record in ${path}:${i + 1}`, { path, lineNumber: i + 1 });
        }
        if (data === null || typeof data !== 'object' || Array.isArray(data)) {
          throw new JournalCorruptionError(`Malformed journal record in ${path}:${i + 1}`, { path, lineNumber: i + 1 });
        }
        if (!('journal_sequence' in data)) continue;
        const sequence = data.journal_sequence;
        if (typeof sequence !== 'number' || !Number.isInteger(sequence) || sequence < 1) {
          throw new Error(`Invalid journal sequence in ${path}:${i + 1}`);
        }
        if (seen.has(sequence)) throw new Error(`Duplicate journal sequence ${sequence}`);
        seen.add(sequence);
        sequences.push(sequence);
      }
    }
    if (sequences.length) {
      const highest = Math.max(...sequences);
      const sorted = [...sequences].sort((a, b) => a - b);
      for (let n = 1; n <= highest; n++) {
        if (sorted[n - 1] !== n) throw new Error('Journal sequence has a gap; refusing an unordered append');
      }
      return highest;
    }
    return 0;
  }

  _appendInternal(instructionId, event, state, report, opts) {
    const { contractId = null, error = null, executionAttemptId = null, detail = null } = opts || {};
    const dateStr = utcDateCompact();
    const sequence = this._highestSequence() + 1;
    const entry = new JournalEntry({
      instructionId, event, state, report: report || {},
      contractId, error, executionAttemptId, journalSequence: sequence, detail,
    });
    const path = this._pathFor(dateStr);
    appendFileSync(path, entry.toLine() + '\n', { encoding: 'utf8' });
    let fd;
    try { fd = openSync(path, 'r+'); fsyncSync(fd); }
    finally { if (fd !== undefined) closeSync(fd); }
    return entry;
  }

  /** Synchronous append (in-process audit writes; does NOT claim cross-process exclusivity). */
  append(instructionId, event, state = null, report = null, opts = {}) {
    return this._appendInternal(instructionId, event, state, report, opts);
  }

  /** Cross-process-safe append: holds the named-pipe/journal-lock for the whole write. */
  appendAsync(instructionId, event, state = null, report = null, opts = {}) {
    return this.withProcessLock(() => this._appendInternal(instructionId, event, state, report, opts));
  }

  /** Cross-process-safe read: holds the lock while scanning. */
  readAllAsync(instructionId = null) {
    return this.withProcessLock(() => this.readAll(instructionId));
  }

  _scanFiles(instructionId = null) {
    const entries = [];
    const problems = [];
    for (const path of this._files()) {
      let text;
      try { text = readFileSync(path, 'utf8'); }
      catch (err) { problems.push({ path, line: null, error: `unreadable:${err.code || err.name}` }); continue; }
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        let data;
        try { data = JSON.parse(line); }
        catch (err) { problems.push({ path, line: i + 1, error: `invalid_json:${err.message}` }); continue; }
        try { validateEntry(data); }
        catch (err) { problems.push({ path, line: i + 1, error: `invalid_record:${err.message}` }); continue; }
        if (instructionId && data.instruction_id !== instructionId) continue;
        entries.push(new JournalEntry({
          instructionId: data.instruction_id,
          event: data.event,
          state: data.state ?? null,
          report: data.report || {},
          contractId: data.contract_id ?? null,
          error: data.error ?? null,
          executionAttemptId: data.execution_attempt_id ?? null,
          journalSequence: data.journal_sequence ?? null,
          entryId: data.entry_id ?? null,
          timestamp: data.timestamp ?? null,
          detail: data.detail ?? null,
        }));
      }
    }
    return { entries, problems };
  }

  findCorruption() {
    const problems = this._scanFiles().problems.slice();
    // Phase 4.2: also verify journal_sequence integrity (duplicates / gaps).
    // A gap or duplicate means the journal may be missing/hiding a record.
    try {
      const entries = this._scanFiles().entries;
      const seqs = entries.map((e) => e.journalSequence).filter((s) => s !== null && s !== undefined);
      const seen = new Set();
      let dup = false;
      for (const s of seqs) { if (seen.has(s)) dup = true; seen.add(s); }
      if (dup) problems.push({ path: null, line: null, error: 'duplicate_journal_sequence' });
      if (seqs.length) {
        const sorted = [...seen].sort((a, b) => a - b);
        const max = sorted[sorted.length - 1];
        for (let n = 1; n <= max; n++) {
          if (sorted[n - 1] !== n) { problems.push({ path: null, line: null, error: 'journal_sequence_gap' }); break; }
        }
      }
    } catch { /* structural problems already recorded */ }
    return problems;
  }

  integrityStatus() {
    const problems = this.findCorruption();
    return { clean: problems.length === 0, problemCount: problems.length, problems: problems.slice(0, 20) };
  }

  readAll(instructionId = null) {
    const { entries, problems } = this._scanFiles(instructionId);
    if (problems.length) {
      const first = problems[0];
      throw new JournalCorruptionError(`journal integrity violation: ${first.error}`, { path: first.path, lineNumber: first.line });
    }
    const allSequenced = entries.length && entries.every((e) => e.journalSequence !== null);
    if (allSequenced) entries.sort((a, b) => a.journalSequence - b.journalSequence);
    else entries.sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
    return entries;
  }

  lastStateFor(instructionId) {
    const entries = this.readAll(instructionId);
    return entries.length ? entries[entries.length - 1] : null;
  }

  contractIdsFor(instructionId) {
    const ids = [];
    for (const entry of this.readAll(instructionId)) {
      if (entry.contractId) ids.push(entry.contractId);
    }
    return ids;
  }

  appendAudit(instructionId, event, detail = {}) {
    return this.append(instructionId, event, 'AUTHORIZATION', detail);
  }
}

export default ExecutionJournal;
