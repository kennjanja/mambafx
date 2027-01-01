/**
 * Phase 4.8.4.2 - Static file serving containment + allowlist (F1, F2).
 *
 * The local HTTP server MUST NOT serve arbitrary files from the repository.
 * This module implements:
 *   - a resolved-path containment check with a directory-separator boundary
 *     (replaces the weak `startsWith(ROOT)` check);
 *   - an explicit allowlist of browser frontend files (the application shell
 *     and its browser-side ES modules), derived from the index.html asset
 *     graph; everything else (.git, .local, src/auth, src/execution,
 *     src/preparation, tests, docs, server.js, DB files, .env, ...) is refused.
 *
 * Pure functions only; no I/O side effects beyond existence checks.
 */
import { resolve, join, normalize, sep } from 'node:path';
import { realpathSync, existsSync } from 'node:fs';

/** True if `candidate` (already resolved) is inside `root` (directory boundary). */
export function isContained(root, candidate) {
  const r = resolve(root);
  const c = resolve(candidate);
  if (c === r) return false; // never serve the directory itself
  const prefix = r.endsWith(sep) ? r : r + sep;
  return c.startsWith(prefix);
}

/**
 * Reject any suspicious path before resolution: NUL bytes, encoded traversal,
 * absolute paths, drive letters, backslash traversal, mixed separators.
 * Returns a normalized POSIX-style relative path, or null if unsafe.
 */
export function sanitizeRequestPath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath === '') return null;
  if (rawPath.includes('\0')) return null;
  // Decode up to twice to catch single/double encoding.
  let decoded = rawPath;
  for (let i = 0; i < 2; i++) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      return null; // malformed encoding
    }
  }
  if (decoded.includes('\0')) return null;
  // Normalize backslashes to forward slashes then check.
  const p = decoded.replace(/\\/g, '/');
  if (p.includes('..')) return null; // any traversal segment
  if (p.startsWith('/')) return null; // absolute (should be stripped by caller)
  if (/^[A-Za-z]:/.test(p)) return null; // drive letter
  // collapse duplicate slashes
  const clean = p.split('/').filter((s) => s !== '' && s !== '.').join('/');
  if (clean.trim() === '') return null;
  return clean;
}

/**
 * Explicit allowlist predicate for a normalized relative path.
 * Only the application shell and browser-side frontend modules are allowed.
 */
export function isAllowedStaticAsset(relPath) {
  if (typeof relPath !== 'string' || relPath === '') return false;
  // Explicit entry point.
  if (relPath === 'index.html') return true;

  // Phase 4.8.4.6 (D-1): explicitly vetted browser-side ES modules that live
  // under otherwise server-side directories. Each entry is an exact path whose
  // full transitive browser-import graph was inspected for Node-only imports.
  // Directory-wide access to these trees remains denied.
  const ALLOW_EXCEPTIONS = new Set([
    'src/integration/satSignalBridge.js',
    'src/market_data/derivMarketDataBrowser.js',
    'src/market_data/derivMarketDataService.mjs',
    'src/market_data/eventEmitter.mjs',
  ]);
  if (ALLOW_EXCEPTIONS.has(relPath)) return true;
  // Frontend ES module trees (browser-side only). Server-side dirs are denied.
  const DENY_DIRS = [
    'src/auth/', 'src/execution/', 'src/preparation/', 'src/integration/',
    'src/market_data/', 'tests/', 'docs/', '.git/', '.local/', 'node_modules/',
    'manifests/', 'scripts/',
  ];
  for (const d of DENY_DIRS) if (relPath === d.slice(0, -1) || relPath.startsWith(d)) return false;
  if (relPath === 'server.js' || relPath.startsWith('server.')) return false;
  if (relPath.endsWith('.sqlite') || relPath.endsWith('.sqlite-wal') || relPath.endsWith('.sqlite-shm')) return false;
  if (relPath === '.env' || relPath.startsWith('.env.')) return false;
  if (relPath === '.gitignore' || relPath.startsWith('.git')) return false;
  // Allow browser asset extensions only under approved frontend trees.
  const allowedRoots = ['src/', 'mtf/src/', 'research/src/', 'research/integration/'];
  if (!allowedRoots.some((r) => relPath.startsWith(r))) return false;
  const okExt = ['.js', '.mjs', '.css', '.png', '.jpg', '.jpeg', '.svg', '.ico', '.woff', '.woff2', '.html', '.json'];
  return okExt.some((e) => relPath.toLowerCase().endsWith(e));
}

/**
 * Resolve a request path to an absolute file inside `root` if (and only if)
 * the path is safe, contained, and allowlisted. Returns null otherwise.
 */
export function resolveStaticAsset(root, rawPath) {
  const rel = sanitizeRequestPath(rawPath);
  if (!rel) return null;
  if (!isAllowedStaticAsset(rel)) return null;
  const candidate = resolve(join(root, ...rel.split('/')));
  if (!isContained(root, candidate)) return null;
  if (!existsSync(candidate)) return null;
  try {
    // Resolve symlinks to defeat symlink escapes.
    const realRoot = realpathSync(root);
    const realCandidate = realpathSync(candidate);
    if (!isContained(realRoot, realCandidate)) return null;
  } catch {
    return null;
  }
  return candidate;
}

export function mimeFor(relPath) {
  const ext = (relPath.match(/\.[^.]+$/) || [''])[0].toLowerCase();
  const map = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
  };
  return map[ext] || 'application/octet-stream';
}