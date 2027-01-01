/**
 * Phase 4.8.4 - In-memory session store + CSRF tokens.
 *
 * Sessions live ONLY in memory; every application restart requires login.
 * Only the SHA-256 hash of a session token is stored (never the token itself).
 * CSRF token is per-session, server-authoritative, compared timing-safe.
 */

import { randomToken, sha256Hex, safeStringEqual } from './crypto.mjs';

export const DEFAULT_IDLE_MS = 30 * 60 * 1000; // 30 min
export const DEFAULT_ABSOLUTE_MS = 12 * 60 * 60 * 1000; // 12 h

export class SessionManager {
  constructor({ idleMs = DEFAULT_IDLE_MS, absoluteMs = DEFAULT_ABSOLUTE_MS, now } = {}) {
    this._idleMs = idleMs;
    this._absoluteMs = absoluteMs;
    this._now = typeof now === 'function' ? now : () => Date.now();
    this._sessions = new Map(); // tokenHash -> session record
  }

  /**
   * Create a new session. Returns { token, csrfToken } — the raw token is
   * returned to the caller ONCE and never stored.
   */
  create(accountId) {
    const token = randomToken(32); // 32 random bytes
    const csrfToken = randomToken(32);
    const hash = sha256Hex(token);
    const now = this._now();
    this._sessions.set(hash, {
      accountId,
      csrfToken,
      createdAt: now,
      lastSeenAt: now,
      idleExpiresAt: now + this._idleMs,
      absoluteExpiresAt: now + this._absoluteMs,
    });
    return { token, csrfToken };
  }

  /** Validate a session token; returns the session or null. Slides idle expiry. */
  validate(token) {
    if (typeof token !== 'string' || token === '') return null;
    const hash = sha256Hex(token);
    const s = this._sessions.get(hash);
    if (!s) return null;
    const now = this._now();
    if (now >= s.absoluteExpiresAt || now >= s.idleExpiresAt) {
      this._sessions.delete(hash);
      return null;
    }
    s.lastSeenAt = now;
    s.idleExpiresAt = now + this._idleMs;
    return { accountId: s.accountId, csrfToken: s.csrfToken };
  }

  /** Validate CSRF token for a session token (timing-safe). */
  validateCsrf(token, csrfToken) {
    const session = this.validate(token);
    if (!session) return false;
    return safeStringEqual(session.csrfToken, String(csrfToken || ''));
  }

  revoke(token) {
    if (typeof token !== 'string') return false;
    return this._sessions.delete(sha256Hex(token));
  }

  revokeAll() {
    this._sessions.clear();
  }

  revokeAllForAccount(accountId) {
    for (const [hash, s] of this._sessions.entries()) {
      if (s.accountId === accountId) this._sessions.delete(hash);
    }
  }

  count() {
    return this._sessions.size;
  }

  /** Bounded cleanup of expired sessions. */
  prune() {
    const now = this._now();
    for (const [hash, s] of this._sessions.entries()) {
      if (now >= s.absoluteExpiresAt || now >= s.idleExpiresAt) this._sessions.delete(hash);
    }
  }
}