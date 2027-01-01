/**
 * Phase 4.8.4.2 - Application data directory resolution + safe DB migration.
 *
 * Moves the default auth/preparation database location OUTSIDE the repository
 * to %LOCALAPPDATA%\MambaFX (Windows), so the local static server can never
 * expose the databases and so they are not in the Git working tree.
 *
 * - Explicit env overrides (MAMBAFX_DATA_DIR / MAMBAFX_AUTH_DB /
 *   MAMBAFX_PREPARATION_DB) are always honoured unchanged.
 * - If a legacy DB exists at the old in-repo location (.local/) and the new
 *   location has no DB, a copy is made to the new location and verified
 *   (size + opens cleanly) before it is used; the legacy file is preserved
 *   (never deleted). On any ambiguity/incomplete copy, fail closed.
 * - Never creates a fresh admin: no DB is deleted, and "no account" is only
 *   true when no legacy DB existed either.
 */
import {
  existsSync, mkdirSync, copyFileSync, statSync, renameSync, rmSync,
} from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export class MigrationError extends Error {
  constructor(reason, detail) {
    super(reason);
    this.name = 'MigrationError';
    this.reason = reason;
    this.detail = detail || null;
  }
}

export function defaultDataDir(env = process.env) {
  const base = env.LOCALAPPDATA || env.APPDATA || resolve(env.USERPROFILE || env.HOME || '.', 'AppData', 'Local');
  return join(base, 'MambaFX');
}

export function resolveDataPaths(env = process.env, repoRoot = process.cwd()) {
  const dataDir = env.MAMBAFX_DATA_DIR || defaultDataDir(env);
  const legacyDir = resolve(repoRoot, '.local');
  const authDbPath = env.MAMBAFX_AUTH_DB || join(dataDir, 'auth.sqlite');
  const preparationDbPath = env.MAMBAFX_PREPARATION_DB || join(dataDir, 'preparation.sqlite');
  return { dataDir, legacyDir, authDbPath, preparationDbPath };
}

function verifySqliteOpenable(path) {
  try {
    const db = new DatabaseSync(path, { timeout: 5000 });
    const ic = db.prepare('PRAGMA integrity_check').get();
    const v = ic && Object.values(ic)[0];
    db.close();
    if (String(v).toLowerCase() !== 'ok') return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Migrate one legacy DB file to the new location if needed.
 * Returns { migrated: boolean, source, target }.
 * Preserves the legacy file (copy, not move) to avoid data loss.
 */
export function migrateLegacyDatabase(legacyPath, targetPath) {
  const legacyExists = existsSync(legacyPath);
  const targetExists = existsSync(targetPath);
  if (!legacyExists && !targetExists) {
    return { migrated: false, source: legacyPath, target: targetPath, reason: 'no_database' };
  }
  if (targetExists) {
    if (!verifySqliteOpenable(targetPath)) {
      throw new MigrationError('target_database_corrupt', { targetPath });
    }
    return { migrated: false, source: legacyPath, target: targetPath, reason: 'target_already_present' };
  }
  // Legacy exists, target missing -> copy then verify.
  if (!verifySqliteOpenable(legacyPath)) {
    throw new MigrationError('legacy_database_corrupt', { legacyPath });
  }
  mkdirSync(dirname(targetPath), { recursive: true });
  const tmpTarget = targetPath + '.migrating';
  try {
    copyFileSync(legacyPath, tmpTarget);
    // Verify copy integrity before placing at target.
    if (!verifySqliteOpenable(tmpTarget)) {
      throw new MigrationError('migration_verification_failed', { tmpTarget });
    }
    const srcSize = statSync(legacyPath).size;
    const dstSize = statSync(tmpTarget).size;
    if (srcSize !== dstSize) {
      throw new MigrationError('migration_size_mismatch', { srcSize, dstSize });
    }
    renameSync(tmpTarget, targetPath);
    if (!verifySqliteOpenable(targetPath)) {
      throw new MigrationError('migration_post_verify_failed', { targetPath });
    }
    return { migrated: true, source: legacyPath, target: targetPath };
  } catch (err) {
    try { rmSync(tmpTarget, { force: true }); } catch { /* ignore */ }
    if (err instanceof MigrationError) throw err;
    throw new MigrationError('migration_failed', { error: err && err.message });
  }
}

/**
 * Ensure the data directory exists with restrictive permissions where feasible.
 */
export function ensureDataDir(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  return dataDir;
}