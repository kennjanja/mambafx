/**
 * Phase 4.8.4 - Authentication service (application identity only).
 *
 * IMPORTANT: This establishes APPLICATION identity only. It NEVER touches
 * ExecutionSafety, authorizationPolicy, grants, arming, execution readiness,
 * account mode or trading. Execution remains DISARMED.
 *
 * First-run setup uses a one-time operator bootstrap token generated at
 * startup, printed ONLY to the local terminal, stored ONLY as a hash in
 * memory, consumed atomically, and invalidated permanently after setup.
 */

import { hashPassword, verifyPassword, safeStringEqual, sha256Hex, randomToken, PasswordError } from './crypto.mjs';
import { AuthStorageError } from './store.mjs';

export class AuthServiceError extends Error {
  constructor(reason, status = 400) {
    super(reason);
    this.name = 'AuthServiceError';
    this.reason = reason;
    this.status = status;
  }
}

export class AuthService {
  /**
   * @param {object} deps
   * @param {object} deps.repository - AuthRepository
   * @param {object} deps.sessions   - SessionManager
   * @param {object} deps.rateLimiter - AuthRateLimiter
   * @param {() => number} [deps.now]
   */
  constructor({ repository, sessions, rateLimiter, now } = {}) {
    if (!repository || !sessions) throw new TypeError('AuthService: repository and sessions required');
    this._repo = repository;
    this._sessions = sessions;
    this._rateLimiter = rateLimiter;
    this._now = typeof now === 'function' ? now : () => Date.now();

    // One-time bootstrap setup token. Generated on startup; hash kept in memory.
    this._setupTokenHash = null;
    this._setupTokenExpiresAt = 0;
    this._setupCompleted = false;
  }

  /**
   * Generate a new one-time setup token (only when no account exists).
   * Returns the raw token to be printed to the local terminal ONLY.
   * If an account already exists, no token is generated.
   */
  generateSetupToken({ ttlMs = 30 * 60 * 1000 } = {}) {
    if (this._repo.hasAccount()) {
      this._setupTokenHash = null;
      this._setupCompleted = true;
      return null;
    }
    const raw = randomToken(32);
    this._setupTokenHash = sha256Hex(raw);
    this._setupTokenExpiresAt = this._now() + ttlMs;
    return raw;
  }

  setupRequired() {
    return !this._repo.hasAccount();
  }

  _consumeSetupToken(provided) {
    if (this._setupTokenHash === null || this._setupTokenExpiresAt <= this._now()) {
      return false;
    }
    const providedHash = sha256Hex(String(provided || ''));
    if (!safeStringEqual(providedHash, this._setupTokenHash)) {
      return false;
    }
    // Atomic single-use: clear before proceeding.
    this._setupTokenHash = null;
    this._setupTokenExpiresAt = 0;
    return true;
  }

  /**
   * First-run administrator setup. Requires the one-time setup token.
   * Permanently disables setup after success.
   */
  async setup({ token, username, password }) {
    if (this._repo.hasAccount()) {
      throw new AuthServiceError('setup_already_completed', 403);
    }
    if (!this._consumeSetupToken(token)) {
      throw new AuthServiceError('invalid_setup_token', 403);
    }
    if (typeof username !== 'string' || username.trim() === '') {
      throw new AuthServiceError('username_required', 400);
    }
    let hashed;
    try {
      hashed = await hashPassword(password);
    } catch (err) {
      if (err instanceof PasswordError) throw new AuthServiceError(err.reason, 400);
      throw err;
    }
    try {
      this._repo.createAccount({
        username: username.trim(),
        password_hash: hashed.hash,
        password_salt: hashed.salt,
        kdf: hashed.kdf,
        kdfParams: hashed.kdfParams,
      });
    } catch (err) {
      if (err instanceof AuthStorageError) {
        throw new AuthServiceError(err.reason === 'account_exists' ? 'setup_already_completed' : 'setup_failed', 409);
      }
      throw err;
    }
    this._setupCompleted = true;
    return { ok: true };
  }

  async login({ username, password }) {
    const account = this._repo.getAccount();
    // Generic failure message for every failure mode.
    const generic = () => new AuthServiceError('invalid_credentials', 401);

    if (this._rateLimiter && this._rateLimiter.isGlobalLimited()) {
      throw new AuthServiceError('too_many_requests', 429);
    }
    if (this._rateLimiter) this._rateLimiter.recordGlobal();

    if (!account) throw generic();

    // Temporary lockout (never permanent).
    if (this._rateLimiter) {
      const remaining = this._rateLimiter.lockoutRemaining(account);
      if (remaining > 0) {
        throw new AuthServiceError('too_many_requests', 429);
      }
    }

    const usernameOk = safeStringEqual(account.username, String(username || '').trim());
    const passwordOk = await verifyPassword(String(password || ''), {
      hash: account.password_hash,
      salt: account.password_salt,
      kdfParams: account.kdf_params,
    });

    if (!usernameOk || !passwordOk) {
      if (this._rateLimiter) {
        this._repo.recordLoginFailure({
          maxAttempts: this._rateLimiter._maxAttempts,
          lockoutMs: this._rateLimiter._lockoutMs,
          nowMs: this._now(),
        });
      }
      throw generic();
    }

    this._repo.resetLoginFailure();
    this._repo.audit('login_ok', account.id, null);
    // Rotation: a brand-new session is created on login.
    const { token, csrfToken } = this._sessions.create(account.id);
    return { token, csrfToken, username: account.username };
  }

  logout(token) {
    this._sessions.revoke(token);
  }

  getSession(token) {
    const session = this._sessions.validate(token);
    if (!session) return null;
    return { accountId: session.accountId, csrfToken: session.csrfToken };
  }

  async changePassword({ token, currentPassword, newPassword }) {
    const session = this._sessions.validate(token);
    if (!session) throw new AuthServiceError('unauthenticated', 401);
    const account = this._repo.getAccount();
    if (!account) throw new AuthServiceError('unauthenticated', 401);

    const currentOk = await verifyPassword(String(currentPassword || ''), {
      hash: account.password_hash,
      salt: account.password_salt,
      kdfParams: account.kdf_params,
    });
    if (!currentOk) throw new AuthServiceError('invalid_credentials', 401);

    let hashed;
    try {
      hashed = await hashPassword(newPassword);
    } catch (err) {
      if (err instanceof PasswordError) throw new AuthServiceError(err.reason, 400);
      throw err;
    }
    this._repo.updatePassword(hashed.hash, hashed.salt, hashed.kdf, hashed.kdfParams);
    // Password change revokes ALL existing sessions.
    this._sessions.revokeAll();
    return { ok: true };
  }
}