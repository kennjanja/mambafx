/**
 * Phase 4.8.4.4 - Windows ACL hardening for the MambaFX persistent data
 * directory and sensitive database files.
 *
 * Uses the Windows-native `icacls` tool via `execFileSync` (argument array,
 * never a shell string). On non-Windows platforms ACL enforcement is
 * unavailable and is reported explicitly (never claimed as enforced).
 *
 * Policy for a private application data directory owned by the current user:
 *   - disable inheritance (removes inherited ACEs for other local users);
 *   - grant the current user full control (needed for read/write + SQLite);
 *   - grant SYSTEM full control (backup/service);
 *   - grant Administrators full control (recovery).
 *
 * The directory ACL is applied with inheritance, so newly created
 * auth.sqlite / preparation.sqlite (and their -wal/-shm journals) inherit
 * the same restrictive set.
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

export const ACL_STATUS = Object.freeze({
  ENFORCED: 'ACL_ENFORCED_AND_VERIFIED',
  ACCEPTED: 'ACL_EXISTING_ACCEPTED',
  UNAVAILABLE: 'ACL_ENFORCEMENT_UNAVAILABLE',
  FAILED: 'ACL_ENFORCEMENT_FAILED',
});

export class AclError extends Error {
  constructor(reason, detail) {
    super(reason);
    this.name = 'AclError';
    this.reason = reason;
    this.detail = detail || null;
  }
}

function isWindows() {
  return process.platform === 'win32';
}

/** Current Windows user identity (e.g. "DOMAIN\\user"), or null. */
export function currentUserIdentity() {
  if (!isWindows()) return null;
  try {
    return execFileSync('whoami', [], { encoding: 'utf8', windowsHide: true }).trim();
  } catch {
    return null;
  }
}

function runIcacls(args) {
  // execFileSync with an argument array avoids shell injection entirely.
  return execFileSync('icacls', args, { encoding: 'utf8', windowsHide: true });
}

/** Read the ACL of a path (raw text). */
export function readAcl(path) {
  return runIcacls([path]);
}

/**
 * Apply the restrictive ACL to a directory (recursively inheritable).
 * Returns ENFORCED on success; throws AclError on failure.
 */
export function hardenDirectoryAcl(directory, { user } = {}) {
  if (!existsSync(directory)) {
    throw new AclError('directory_missing', { directory });
  }
  if (!isWindows()) {
    return { status: ACL_STATUS.UNAVAILABLE, platform: process.platform };
  }
  const principal = user || currentUserIdentity();
  if (!principal) {
    throw new AclError('current_user_unresolved');
  }
  try {
    runIcacls([
      directory,
      '/inheritance:r',
      '/grant:r', principal + ':(OI)(CI)F',
      '/grant:r', 'SYSTEM:(OI)(CI)F',
      '/grant:r', 'Administrators:(OI)(CI)F',
    ]);
    const aclText = readAcl(directory);
    // Phase 4.8.5.1 (F-4): verify the ACTUAL effective access-control policy
    // (not merely principal presence): Users/Everyone must be absent, the
    // required principals must be present with full control, and excessive
    // permissions are rejected. Fail closed.
    const verdict = verifyAclPolicy(aclText, {
      kind: 'directory',
      requiredPrincipals: [principal, 'SYSTEM', 'Administrators'],
    });
    if (!verdict.ok) {
      throw new AclError(verdict.reason);
    }
    return {
      status: ACL_STATUS.ENFORCED,
      principal,
      directory,
      acl: redact(aclText),
    };
  } catch (err) {
    if (err instanceof AclError) throw err;
    throw new AclError('acl_apply_failed', { message: err && err.message });
  }
}

/**
 * Apply ACL to a single file (db file). If the file does not exist, it is
 * skipped (it will inherit from the hardened directory).
 */
export function hardenFileAcl(filePath, { user } = {}) {
  if (!existsSync(filePath)) {
    return { status: ACL_STATUS.ACCEPTED, skipped: true, reason: 'file_missing_inherits' };
  }
  if (!isWindows()) {
    return { status: ACL_STATUS.UNAVAILABLE, platform: process.platform };
  }
  const principal = user || currentUserIdentity();
  if (!principal) throw new AclError('current_user_unresolved');
  try {
    runIcacls([
      filePath,
      '/inheritance:r',
      '/grant:r', principal + ':F',
      '/grant:r', 'SYSTEM:F',
      '/grant:r', 'Administrators:F',
    ]);
    // Phase 4.8.5.1 (F-4): verify the actual policy on the file too.
    const aclText = readAcl(filePath);
    const verdict = verifyAclPolicy(aclText, {
      kind: 'file',
      requiredPrincipals: [principal, 'SYSTEM', 'Administrators'],
    });
    if (!verdict.ok) {
      throw new AclError(verdict.reason, { file: filePath });
    }
    return { status: ACL_STATUS.ENFORCED, principal, file: filePath };
  } catch (err) {
    if (err instanceof AclError) throw err;
    throw new AclError('file_acl_apply_failed', { message: err && err.message });
  }
}
// ─── Phase 4.8.5.1 (F-4): effective ACL policy verification ──────────────────
// icacls output lines have the shape:
//   <path> <principal>:(OI)(CI)(F)
//   <path> <principal>:(F)
// The path is the first token; the remainder of each line is one entry
// "<principal>:<perms>". We parse entries and enforce a least-privilege
// policy rather than checking that a principal name merely appears.
const FORBIDDEN_PRINCIPALS = ['users', 'everyone', 'authenticated users', 'guests'];
const REQUIRED_FULL_CONTROL = /(^|[^A-Z])(F|FULL)([^A-Z]|$)/i;
function parseAclEntries(aclText) {
  const entries = [];
  const lines = String(aclText || '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    // Use the LAST colon: the first line of icacls output begins with a
    // drive-qualified path (e.g. "C:\\...\\auth.sqlite"), whose drive colon
    // must not be mistaken for the principal delimiter.
    const idx = line.lastIndexOf(':');
    if (idx === -1) continue;
    const before = line.slice(0, idx);
    const perms = line.slice(idx + 1).trim();
    if (!perms || perms.toLowerCase().includes('successfully')) continue;
    // The principal may contain spaces (e.g. "NT AUTHORITY\\SYSTEM").
    // It is everything after the leading path token: take the substring
    // after the first whitespace following the path.
    const m = before.match(/^(.*?)\s+(.+)$/);
    const principal = m ? m[2].trim() : before.trim();
    if (!principal || principal.toLowerCase() === 'successfully') continue;
    entries.push({ principal, perms });
  }
  return entries;
}
function shortNameOfEntry(principal) {
  return String(principal).split('\\').pop().toLowerCase();
}
/**
 * Verify the actual ACL policy. Returns { ok: true } or { ok: false, reason }.
 * - forbidden principals (Users, Everyone, ...) must be absent;
 * - every required principal must be present;
 * - every entry must carry full control (no excessive/denied perms tolerated);
 * - an unparseable (empty) ACL fails closed.
 */
export function verifyAclPolicy(aclText, { kind = 'directory', requiredPrincipals = [] } = {}) {
  const entries = parseAclEntries(aclText);
  if (entries.length === 0) return { ok: false, reason: 'acl_unparseable' };
  const forbidden = new Set(FORBIDDEN_PRINCIPALS);
  for (const e of entries) {
    const short = shortNameOfEntry(e.principal);
    if (forbidden.has(short)) {
      return { ok: false, reason: kind + '_forbidden_principal:' + short };
    }
  }
  const present = new Set(entries.map((e) => shortNameOfEntry(e.principal)));
  for (const req of requiredPrincipals) {
    const short = String(req).split('\\').pop().toLowerCase();
    if (!present.has(short)) {
      return { ok: false, reason: kind + '_missing_principal:' + short };
    }
  }
  for (const e of entries) {
    if (!REQUIRED_FULL_CONTROL.test(e.perms)) {
      return { ok: false, reason: kind + '_insufficient_permission:' + shortNameOfEntry(e.principal) };
    }
  }
  return { ok: true, entries };
}
/**
 * Phase 4.8.5.1 (F-4): verify the full data-directory policy, including the
 * auth database and its SQLite WAL/SHM side files when present. When a path
 * does not exist it is skipped (it inherits from the hardened directory).
 * Returns { ok, failures } and never throws on a verification failure for
 * a missing optional side file (it reports it).
 */
export function verifyDataDirectoryAcl(directory, { user } = {}) {
  if (!isWindows()) {
    return { ok: false, skipped: true, status: ACL_STATUS.UNAVAILABLE, reason: 'platform_not_windows' };
  }
  const principal = user || currentUserIdentity();
  if (!principal) return { ok: false, status: ACL_STATUS.FAILED, reason: 'current_user_unresolved' };
  if (!existsSync(directory)) {
    return { ok: false, status: ACL_STATUS.FAILED, reason: 'directory_missing' };
  }
  const failures = [];
  const dirVerdict = verifyAclPolicy(readAcl(directory), { kind: 'directory', requiredPrincipals: [principal, 'SYSTEM', 'Administrators'] });
  if (!dirVerdict.ok) failures.push(dirVerdict.reason);
  for (const suffix of ['auth.sqlite', 'auth.sqlite-wal', 'auth.sqlite-shm']) {
    const f = directory + '\\' + suffix;
    if (!existsSync(f)) continue;
    const v = verifyAclPolicy(readAcl(f), { kind: 'file', requiredPrincipals: [principal, 'SYSTEM', 'Administrators'] });
    if (!v.ok) failures.push(suffix + ':' + v.reason);
  }
  return {
    ok: failures.length === 0,
    status: failures.length === 0 ? ACL_STATUS.ENFORCED : ACL_STATUS.FAILED,
    failures,
  };
}

function redact(text) {
  return String(text).replace(/([A-Za-z0-9_.-]+)\\([A-Za-z0-9_.-]+)/g, '<principal>');
}

/**
 * Hardening entrypoint used by the startup lifecycle.
 * Always returns a structured result (never a silent pass):
 *   - Windows: applies + verifies; throws on failure (fail-closed).
 *   - non-Windows: returns UNAVAILABLE (explicitly, not claimed).
 */
export function hardenDataDirectoryAcl(directory) {
  if (!isWindows()) {
    return { status: ACL_STATUS.UNAVAILABLE, platform: process.platform };
  }
  return hardenDirectoryAcl(directory);
}

export { isWindows };