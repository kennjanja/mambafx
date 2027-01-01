// Phase 4.2 — Windows single-instance guard.
//
// Prevents two MambaFX processes from operating against the same execution
// persistence/journal. On Windows the primary mechanism is a **named pipe**
// (`\\.\pipe\MambaFX-SingleInstance-<key>`): the first process binds it and
// holds it for its lifetime; Windows releases the name automatically when the
// owning process exits (cleanly OR by crash), so there is NO stale-lock problem
// for the pipe itself. A PID is NOT used to decide staleness — the bind is the
// authority: if it fails with EADDRINUSE another live process owns it → fail closed.
//
// On non-Windows we fall back to an exclusive lock file (O_EXCL); this is a
// dev/test convenience, not the production path.
//
// This module never touches a database or journal.

import net from 'node:net';
import { createHash } from 'node:crypto';
import { openSync, closeSync, writeFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const SINGLE_INSTANCE_PIPE_PREFIX = 'MambaFX-SingleInstance-';

export class SingleInstanceError extends Error {
  constructor(message, { code = 'single_instance' } = {}) {
    super(message);
    this.name = 'SingleInstanceError';
    this.code = code;
  }
}

import { resolve as pathResolve, normalize as pathNormalize } from 'node:path';

/**
 * Phase 4.4 (C3): normalize a Windows persistence path (or an `exec:<path>`
 * scope key) so equivalent paths produce the SAME lock identity. Handles:
 *  - relative -> resolved against `baseDir` (default process.cwd())
 *  - mixed `/` and `\` separators
 *  - `.`/`..` segments
 *  - Windows case-insensitive comparison (lower-cased on win32)
 * Pure deterministic; no filesystem access.
 */
export function normalizePersistPath(input, baseDir = process.cwd()) {
  if (typeof input !== 'string' || !input.trim()) return '';
  const trimmed = input.trim();
  // Resolve relative to baseDir, normalize separators and `.`/`..`.
  const abs = pathResolve(baseDir, trimmed.replace(/\\/g, '/'));
  const norm = pathNormalize(abs).replace(/\\/g, '/');
  // Windows paths are case-insensitive; canonicalise to lower-case there.
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

/**
 * Normalize a guard scope key. An `exec:<path>` key has its path part
 * normalized; any other key is trimmed verbatim.
 */
export function normalizeScopeKey(key) {
  const raw = String(key || 'default');
  if (raw.startsWith('exec:')) {
    const p = raw.slice('exec:'.length);
    return 'exec:' + normalizePersistPath(p);
  }
  return raw;
}

function pipeNameFor(key) {
  const normalized = normalizeScopeKey(key);
  const hash = createHash('sha256').update(normalized).digest('hex').slice(0, 24);
  return `${SINGLE_INSTANCE_PIPE_PREFIX}${hash}`;
}

export class SingleInstanceGuard {
  /**
   * @param {object} opts
   * @param {string} opts.key   Scope key (e.g. the execution data directory).
   * @param {string} [opts.lockFilePath] Optional fallback lock-file path.
   * @param {boolean} [opts.forceFallback] Force the file-lock path (tests).
   */
  constructor(opts = {}) {
    this.key = String(opts.key || 'default');
    this.normalizedKey = normalizeScopeKey(this.key);
    this.pipeName = pipeNameFor(this.key);
    this.lockFilePath = opts.lockFilePath || null;
    this.forceFallback = Boolean(opts.forceFallback);
    this._server = null;
    this._held = false;
    this._mechanism = null;
  }

  get held() { return this._held; }
  get mechanism() { return this._mechanism; }

  /** Acquire the guard. Throws SingleInstanceError (code='already_running') if held elsewhere. */
  async acquire() {
    if (this._held) return true;
    if (process.platform === 'win32' && !this.forceFallback) {
      return this._acquireNamedPipe();
    }
    return this._acquireLockFile();
  }

  _acquireNamedPipe() {
    return new Promise((resolve, reject) => {
      const server = net.createServer((socket) => {
        try { socket.write(JSON.stringify({ mambafx: 'single-instance', held: true }) + '\n'); } catch { /* ignore */ }
        socket.end();
      });
      server.once('error', (err) => {
        if (err && err.code === 'EADDRINUSE') {
          reject(new SingleInstanceError(
            'Another MambaFX instance is already running for this execution store.',
            { code: 'already_running' },
          ));
        } else {
          reject(new SingleInstanceError(
            `Single-instance guard could not be acquired (${err && err.code}): ${err && err.message}`,
            { code: 'acquire_failed' },
          ));
        }
      });
      server.listen(`\\\\.\\pipe\\${this.pipeName}`, () => {
        this._server = server;
        this._held = true;
        this._mechanism = 'windows-named-pipe';
        resolve(true);
      });
    });
  }

  _acquireLockFile() {
    if (!this.lockFilePath) {
      throw new SingleInstanceError('Single-instance guard requires lockFilePath for the file fallback.', { code: 'misconfigured' });
    }
    try {
      mkdirSync(dirname(this.lockFilePath), { recursive: true });
      const fd = openSync(this.lockFilePath, 'wx'); // O_CREAT|O_EXCL — atomic
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      closeSync(fd);
      this._held = true;
      this._mechanism = 'exclusive-lock-file';
      return Promise.resolve(true);
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        // Do NOT auto-remove based on a PID (could be reused). Fail closed.
        throw new SingleInstanceError(
          'Another MambaFX instance is already running for this execution store (lock file exists).',
          { code: 'already_running' },
        );
      }
      throw new SingleInstanceError(
        `Single-instance guard could not be acquired (${err && err.code}): ${err && err.message}`,
        { code: 'acquire_failed' },
      );
    }
  }

  /** Release the guard. Safe to call multiple times; never throws. */
  release() {
    if (!this._held && !this._server) return;
    try {
      if (this._server) { try { this._server.close(); } catch { /* ignore */ } this._server = null; }
      if (this._mechanism === 'exclusive-lock-file' && this.lockFilePath) {
        try { unlinkSync(this.lockFilePath); } catch { /* ignore */ }
      }
    } finally {
      this._held = false;
      this._mechanism = null;
    }
  }

  status() {
    return {
      held: this._held,
      mechanism: this._mechanism,
      pipeName: this.pipeName,
      hasLockFile: Boolean(this.lockFilePath),
    };
  }
}

export function createSingleInstanceGuard(opts) {
  return new SingleInstanceGuard(opts);
}

export default SingleInstanceGuard;
