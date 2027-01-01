/**
 * Phase 4.8.4 - Password hashing (Node.js built-in crypto.scrypt only).
 *
 * No external dependency. Uses the approved scrypt parameters:
 *   N = 131072, r = 8, p = 1, derived key = 64 bytes, unique 16-byte salt.
 * maxmem is configured explicitly (Node's default is insufficient for N=131072).
 * Concurrent scrypt operations are bounded to prevent memory-exhaustion.
 *
 * Never stores or logs plaintext passwords. Comparison uses timingSafeEqual
 * after a length check.
 */

import { scrypt, randomBytes, timingSafeEqual, createHash } from 'node:crypto';

export const SCRYPT_PARAMS = Object.freeze({
  N: 131072,
  r: 8,
  p: 1,
  keyLen: 64,
  saltLen: 16,
  // 128 * N * r bytes ~= 134 MB; allow headroom for Node/scrypt internals.
  maxmem: 256 * 1024 * 1024,
});

export const MIN_PASSWORD_LENGTH = 12;

/** Maximum concurrent scrypt computations across the process. */
export const MAX_CONCURRENT_SCRYPT = 4;

export class PasswordError extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'PasswordError';
    this.reason = reason;
  }
}

let _activeScrypt = 0;
const _waiters = [];

function acquireScryptSlot() {
  if (_activeScrypt < MAX_CONCURRENT_SCRYPT) {
    _activeScrypt += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => _waiters.push(resolve));
}

function releaseScryptSlot() {
  const next = _waiters.shift();
  if (next) {
    next();
  } else {
    _activeScrypt -= 1;
  }
}

export function activeScryptCount() {
  return _activeScrypt;
}

/**
 * Derive a 64-byte key from a password + salt with the approved params.
 * Bounded concurrency.
 */
export async function deriveKey(password, salt, params = SCRYPT_PARAMS) {
  await acquireScryptSlot();
  try {
    return await new Promise((resolve, reject) => {
      scrypt(
        Buffer.from(String(password), 'utf8'),
        salt,
        params.keyLen,
        { N: params.N, r: params.r, p: params.p, maxmem: params.maxmem },
        (err, derivedKey) => {
          if (err) reject(err);
          else resolve(derivedKey);
        },
      );
    });
  } finally {
    releaseScryptSlot();
  }
}

export function validatePasswordPolicy(password) {
  if (typeof password !== 'string') throw new PasswordError('password_must_be_string');
  if (password.length < MIN_PASSWORD_LENGTH) throw new PasswordError('password_too_short');
  return true;
}

/**
 * Hash a password for storage.
 * @returns {{ hash: string, salt: string, kdf: string, kdfParams: object }}
 */
export async function hashPassword(password, params = SCRYPT_PARAMS) {
  validatePasswordPolicy(password);
  const salt = randomBytes(params.saltLen);
  const key = await deriveKey(password, salt, params);
  return {
    hash: key.toString('base64'),
    salt: salt.toString('base64'),
    kdf: 'scrypt',
    kdfParams: { N: params.N, r: params.r, p: params.p, keyLen: params.keyLen },
  };
}

/**
 * Verify a password against a stored record. Returns boolean; never throws on
 * mismatch. Uses timingSafeEqual after equal-length validation.
 */
export async function verifyPassword(password, record, params = SCRYPT_PARAMS) {
  if (!record || typeof record.hash !== 'string' || typeof record.salt !== 'string') {
    return false;
  }
  if (typeof password !== 'string') return false;
  const salt = Buffer.from(record.salt, 'base64');
  let stored;
  try {
    stored = Buffer.from(record.hash, 'base64');
  } catch {
    return false;
  }
  const p = record.kdfParams
    ? {
        N: record.kdfParams.N,
        r: record.kdfParams.r,
        p: record.kdfParams.p,
        keyLen: record.kdfParams.keyLen || params.keyLen,
        saltLen: params.saltLen,
        maxmem: params.maxmem,
      }
    : params;
  const derived = await deriveKey(password, salt, p);
  if (derived.length !== stored.length) return false;
  return timingSafeEqual(derived, stored);
}

/** SHA-256 hex hash (for session-token storage: only the hash is stored). */
export function sha256Hex(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

/** Constant-time compare of two strings (e.g. session hashes / CSRF tokens). */
export function safeStringEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/** Cryptographically random base64url token. */
export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString('base64url');
}