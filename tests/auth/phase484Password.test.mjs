// Phase 4.8.4 - Authentication tests (password, setup, sessions, CSRF,
// host/origin, rate limiting, single-instance, API authorization).
// Temp dirs only; no Deriv, no Playwright, no execution imports.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  hashPassword, verifyPassword, SCRYPT_PARAMS, activeScryptCount,
  MAX_CONCURRENT_SCRYPT, validatePasswordPolicy, PasswordError, randomToken, sha256Hex, safeStringEqual,
} from '../../src/auth/crypto.mjs';

// Helper: hash is expensive; compute a few shared hashes once.
let sharedHash;
async function getHash() {
  if (!sharedHash) sharedHash = await hashPassword('correct horse battery 42');
  return sharedHash;
}

test('Password: correct password verifies, incorrect rejects', async () => {
  const h = await getHash();
  assert.equal(await verifyPassword('correct horse battery 42', { hash: h.hash, salt: h.salt, kdfParams: h.kdfParams }), true);
  assert.equal(await verifyPassword('wrong password 123', { hash: h.hash, salt: h.salt, kdfParams: h.kdfParams }), false);
});

test('Password: unique salts per hash', async () => {
  const a = await hashPassword('same password 1234');
  const b = await hashPassword('same password 1234');
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.hash, b.hash);
});

test('Password: scrypt params are approved values (N=131072,r=8,p=1,keyLen=64)', () => {
  assert.equal(SCRYPT_PARAMS.N, 131072);
  assert.equal(SCRYPT_PARAMS.r, 8);
  assert.equal(SCRYPT_PARAMS.p, 1);
  assert.equal(SCRYPT_PARAMS.keyLen, 64);
  assert.ok(SCRYPT_PARAMS.maxmem >= 256 * 1024 * 1024);
});

test('Password: minimum length 12 enforced', async () => {
  await assert.rejects(() => hashPassword('short123'), (e) => e instanceof PasswordError && e.reason === 'password_too_short');
  assert.equal(validatePasswordPolicy('123456789012'), true);
});

test('Password: timing-safe compare equal-length only', () => {
  assert.equal(safeStringEqual('abc', 'abc'), true);
  assert.equal(safeStringEqual('abc', 'abd'), false);
  assert.equal(safeStringEqual('abc', 'abcd'), false);
});

test('Password: concurrent scrypt bounded to MAX_CONCURRENT_SCRYPT', async () => {
  // Fire several derives and observe active count never exceeds the cap.
  let maxObserved = 0;
  const header = {
    async hashPassword(p) {
      const h = hashPassword(p);
      const c = activeScryptCount();
      if (c > maxObserved) maxObserved = c;
      return h;
    },
  };
  const tasks = [];
  for (let i = 0; i < 6; i++) tasks.push(header.hashPassword('concurrency test ' + i));
  // sample during
  const iv = setInterval(() => { const c = activeScryptCount(); if (c > maxObserved) maxObserved = c; }, 1);
  await Promise.all(tasks);
  clearInterval(iv);
  assert.ok(maxObserved <= MAX_CONCURRENT_SCRYPT, 'max observed ' + maxObserved);
});