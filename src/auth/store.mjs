/**
 * Phase 4.8.4 - Authentication storage (dedicated auth.sqlite).
 *
 * Separate from preparation and execution databases. WAL, synchronous=FULL,
 * busy_timeout. Fail-closed on corruption/initialization errors: a corrupt DB
 * is NEVER silently recreated as an empty database.
 *
 * Stores: account (single administrator), auth state, audit events.
 * NEVER stores plaintext passwords, session tokens, setup tokens or other
 * authentication secrets (only hashes / counters).
 */

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, statSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';

export class AuthStorageError extends Error {
  constructor(reason, cause) {
    super(reason);
    this.name = 'AuthStorageError';
    this.reason = reason;
    if (cause) this.cause = cause;
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    username TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    kdf TEXT NOT NULL,
    kdf_params TEXT NOT NULL,
    password_changed_at TEXT NOT NULL,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    event TEXT NOT NULL,
    account_id INTEGER,
    detail TEXT
);
`;

function nowIso() {
  return new Date().toISOString();
}

export function openAuthDatabase(dbPath) {
  if (!dbPath || typeof dbPath !== 'string') {
    throw new AuthStorageError('auth_db_path_required');
  }
  mkdirSync(dirname(dbPath), { recursive: true });
  let db;
  try {
    db = new DatabaseSync(dbPath, { timeout: 30000 });
    const mode = db.prepare('PRAGMA journal_mode=WAL').get();
    const modeVal = mode && Object.values(mode)[0];
    if (String(modeVal).toLowerCase() !== 'wal') {
      throw new AuthStorageError('auth_db_wal_unavailable');
    }
    db.exec('PRAGMA synchronous=FULL');
    db.exec('PRAGMA busy_timeout=30000');
    // Integrity check: fail closed on a corrupt database.
    const ic = db.prepare('PRAGMA integrity_check').get();
    const icVal = ic && Object.values(ic)[0];
    if (String(icVal).toLowerCase() !== 'ok') {
      throw new AuthStorageError('auth_db_corrupt');
    }
    db.exec(SCHEMA);
  } catch (err) {
    try { if (db) db.close(); } catch { /* ignore */ }
    if (err instanceof AuthStorageError) throw err;
    throw new AuthStorageError('auth_db_open_failed', err);
  }
  // POSIX-only best-effort mode bits. This is NOT Windows ACL enforcement;
  // Windows ACLs are applied and verified by src/auth/windowsAcl.mjs at startup.
  if (process.platform !== 'win32') {
    try { chmodSync(dbPath, 0o600); } catch { /* ignore */ }
  }
  return db;
}

export class AuthRepository {
  constructor(db) {
    if (!db) throw new AuthStorageError('auth_db_required');
    this._db = db;
  }

  /** True when no administrator account exists. */
  hasAccount() {
    const row = this._db.prepare('SELECT COUNT(*) AS c FROM accounts').get();
    return Number(row && row.c) > 0;
  }

  getAccount() {
    const row = this._db.prepare('SELECT * FROM accounts WHERE id = 1').get();
    if (!row) return null;
    return {
      id: row.id,
      username: row.username,
      password_hash: row.password_hash,
      password_salt: row.password_salt,
      kdf: row.kdf,
      kdf_params: JSON.parse(row.kdf_params),
      password_changed_at: row.password_changed_at,
      failed_attempts: row.failed_attempts,
      locked_until: row.locked_until || null,
      created_at: row.created_at,
    };
  }

  /**
   * Atomically create the single administrator. Fails if an account already
   * exists (CHECK id=1 also enforces single row).
   */
  createAccount({ username, password_hash, password_salt, kdf, kdfParams }) {
    if (this.hasAccount()) {
      throw new AuthStorageError('account_exists');
    }
    const now = nowIso();
    this._db.exec('BEGIN IMMEDIATE');
    try {
      this._db
        .prepare(
          `INSERT INTO accounts (id, username, password_hash, password_salt, kdf, kdf_params, password_changed_at, failed_attempts, created_at)
           VALUES (1, ?, ?, ?, ?, ?, ?, 0, ?)`,
        )
        .run(username, password_hash, password_salt, kdf, JSON.stringify(kdfParams), now, now);
      this._db.prepare('INSERT OR REPLACE INTO auth_state (key, value) VALUES (?, ?)').run('setup_complete', 'true');
      this.audit('account_created', 1, null);
      this._db.exec('COMMIT');
    } catch (err) {
      try { this._db.exec('ROLLBACK'); } catch { /* ignore */ }
      if (err instanceof AuthStorageError) throw err;
      throw new AuthStorageError('account_create_failed', err);
    }
    return this.getAccount();
  }

  updatePassword(password_hash, password_salt, kdf, kdfParams) {
    const now = nowIso();
    this._db
      .prepare(
        'UPDATE accounts SET password_hash = ?, password_salt = ?, kdf = ?, kdf_params = ?, password_changed_at = ? WHERE id = 1',
      )
      .run(password_hash, password_salt, kdf, JSON.stringify(kdfParams), now);
    this.audit('password_changed', 1, null);
  }

  recordLoginFailure({ maxAttempts, lockoutMs, nowMs }) {
    const acct = this.getAccount();
    if (!acct) return null;
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    const attempts = (acct.failed_attempts || 0) + 1;
    let lockedUntil = null;
    if (attempts >= maxAttempts) {
      lockedUntil = new Date(now + lockoutMs).toISOString();
    }
    this._db
      .prepare('UPDATE accounts SET failed_attempts = ?, locked_until = ? WHERE id = 1')
      .run(attempts >= maxAttempts ? 0 : attempts, lockedUntil);
    this.audit('login_fail', 1, null);
    return { attempts, lockedUntil };
  }

  resetLoginFailure() {
    this._db.prepare('UPDATE accounts SET failed_attempts = 0, locked_until = NULL WHERE id = 1').run();
  }

  getState(key) {
    const row = this._db.prepare('SELECT value FROM auth_state WHERE key = ?').get(key);
    return row ? row.value : null;
  }

  setState(key, value) {
    this._db.prepare('INSERT OR REPLACE INTO auth_state (key, value) VALUES (?, ?)').run(key, String(value));
  }

  audit(event, accountId = null, detail = null) {
    this._db
      .prepare('INSERT INTO auth_audit (ts, event, account_id, detail) VALUES (?, ?, ?, ?)')
      .run(nowIso(), event, accountId, detail ? JSON.stringify(detail) : null);
  }

  listAudit({ limit = 100 } = {}) {
    const safe = Math.max(1, Math.min(1000, Number(limit) || 100));
    return this._db.prepare('SELECT * FROM auth_audit ORDER BY id DESC LIMIT ?').all(safe);
  }

  close() {
    try { this._db.close(); } catch { /* ignore */ }
  }
}