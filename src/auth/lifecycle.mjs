/**
 * Phase 4.8.4 - Authentication subsystem lifecycle.
 *
 * Opens the dedicated auth database (.local/auth.sqlite), builds the in-memory
 * session store + rate limiter + service. FAIL-CLOSED: on storage error, no
 * auth service is returned (protected APIs must refuse).
 *
 * Does NOT touch ExecutionSafety, preparation DB or execution DB.
 */

import { openAuthDatabase, AuthRepository } from './store.mjs';
import { SessionManager } from './sessions.mjs';
import { AuthRateLimiter } from './ratelimit.mjs';
import { AuthService } from './service.mjs';

export class AuthInitializationError extends Error {
  constructor(reason, cause) {
    super(reason);
    this.name = 'AuthInitializationError';
    this.reason = reason;
    if (cause) this.cause = cause;
  }
}

export function initializeAuthSubsystem(opts = {}) {
  const { dbPath, now, idleMs, absoluteMs } = opts;
  if (!dbPath || typeof dbPath !== 'string') {
    throw new AuthInitializationError('auth_db_path_required');
  }
  let db;
  try {
    db = openAuthDatabase(dbPath);
  } catch (err) {
    throw new AuthInitializationError('auth_db_open_failed', err);
  }
  try {
    const repository = new AuthRepository(db);
    const sessions = new SessionManager({ idleMs, absoluteMs, now });
    const rateLimiter = new AuthRateLimiter({ now });
    const service = new AuthService({ repository, sessions, rateLimiter, now });

    let closed = false;
    function close() {
      if (closed) return { already_closed: true };
      closed = true;
      sessions.revokeAll();
      try { db.close(); } catch { /* ignore */ }
      return { closed: true };
    }

    return {
      service,
      repository,
      sessions,
      rateLimiter,
      db,
      setupRequired: !repository.hasAccount(),
      close,
    };
  } catch (err) {
    try { if (db) db.close(); } catch { /* ignore */ }
    throw new AuthInitializationError('auth_initialization_failed', err);
  }
}