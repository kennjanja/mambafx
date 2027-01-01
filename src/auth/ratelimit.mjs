/**
 * Phase 4.8.4 - Authentication rate limiting.
 *
 * Local application, so IP-based limiting is not the primary control.
 * - per-account failure tracking with temporary lockout (bounded, never
 *   permanent: a lockout cannot be used to lock the sole administrator out
 *   permanently because it expires).
 * - global limit on authentication requests (sliding window).
 * - progressive delay returned to the client.
 */

export const DEFAULT_MAX_ATTEMPTS = 5;
export const DEFAULT_LOCKOUT_MS = 5 * 60 * 1000; // 5 minutes
export const DEFAULT_GLOBAL_WINDOW_MS = 60 * 1000;
export const DEFAULT_GLOBAL_MAX = 30;

export class AuthRateLimiter {
  constructor({
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    lockoutMs = DEFAULT_LOCKOUT_MS,
    globalWindowMs = DEFAULT_GLOBAL_WINDOW_MS,
    globalMax = DEFAULT_GLOBAL_MAX,
    now,
  } = {}) {
    this._maxAttempts = maxAttempts;
    this._lockoutMs = lockoutMs;
    this._globalWindowMs = globalWindowMs;
    this._globalMax = globalMax;
    this._now = typeof now === 'function' ? now : () => Date.now();
    this._globalEvents = [];
  }

  /** Returns true if the global authentication limit is currently exceeded. */
  isGlobalLimited() {
    const now = this._now();
    this._globalEvents = this._globalEvents.filter((t) => now - t < this._globalWindowMs);
    return this._globalEvents.length >= this._globalMax;
  }

  recordGlobal() {
    this._globalEvents.push(this._now());
  }

  /** Returns remaining lockout ms for an account if locked, else 0. */
  lockoutRemaining(account) {
    if (!account || !account.locked_until) return 0;
    const until = Date.parse(account.locked_until);
    if (!Number.isFinite(until)) return 0;
    return Math.max(0, until - this._now());
  }

  /**
   * Progressive delay (ms) based on the number of failed attempts. Bounded.
   */
  progressiveDelay(failedAttempts) {
    const n = Math.max(0, Number(failedAttempts) || 0);
    return Math.min(4000, n * 250);
  }
}