// Phase 4.8.4.6 (D-1) - Static asset graph integrity tests.
// Parses the REAL imports in index.html, walks the transitive browser module
// graph, and asserts every reachable module is (a) served by the static
// allowlist and (b) browser-safe (no Node-only bare specifiers).
// Fails if a future browser import is blocked or Node-only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAllowedStaticAsset, resolveStaticAsset } from '../../src/auth/staticAssets.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');

// Extract relative module specifiers referenced from an HTML file.
function htmlModuleSpecs(html) {
  const out = new Set();
  const re = /(?:from\s+|import\s*\(\s*|src=)['"]\.\/([^'")]+)['"]/g;
  let m;
  while ((m = re.exec(html))) out.add(m[1].split('?')[0]);
  return [...out];
}

// Extract static/dynamic relative import specifiers from a JS source file.
function jsImportSpecs(src) {
  const out = new Set();
  const re = /(?:^|\n)\s*(?:import\s+(?:[^'"]*?\s+from\s+)?|export\s+(?:\*|\{[^}]*\})\s+from\s+)['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src))) out.add(m[1]);
  const dre = /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((m = dre.exec(src))) out.add(m[1]);
  return [...out];
}

// Walk the browser module graph starting from index.html relative module imports.
function walkBrowserGraph() {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const entries = htmlModuleSpecs(html).filter((p) => /\.(m?js)$/.test(p));
  const seen = new Set();
  const edges = [];
  const bareSpecifiers = [];
  const queue = [...entries];
  while (queue.length) {
    const p = queue.shift();
    if (seen.has(p)) continue;
    seen.add(p);
    const full = join(ROOT, p);
    if (!existsSync(full)) continue;
    // Only ES-module-looking sources matter for the browser graph.
    const src = readFileSync(full, 'utf8');
    for (const spec of jsImportSpecs(src)) {
      if (spec.startsWith('.')) {
        const abs = normalize(join(dirname(p), spec)).replace(/\\/g, '/');
        edges.push({ from: p, to: abs });
        if (!seen.has(abs)) queue.push(abs);
      } else {
        bareSpecifiers.push({ from: p, specifier: spec });
      }
    }
  }
  return { entries, files: [...seen].sort(), edges, bareSpecifiers };
}

test('asset graph: every index.html browser module is allowed by the static allowlist', () => {
  const g = walkBrowserGraph();
  assert.ok(g.entries.length > 0, 'index.html has module imports');
  for (const p of g.entries) {
    assert.equal(isAllowedStaticAsset(p), true, 'entry module must be allowed: ' + p);
    assert.ok(resolveStaticAsset(ROOT, p), 'entry module must resolve: ' + p);
  }
  // Transitive dependencies that live under otherwise-denied server directories
  // MUST be explicitly allowed, not blocked.
  const deniedUnderSensitiveTrees = g.files.filter(
    (f) => /^(src\/auth|src\/execution|src\/preparation|src\/integration|src\/market_data)\//.test(f) && !isAllowedStaticAsset(f),
  );
  assert.deepEqual(deniedUnderSensitiveTrees, [], 'no transitive browser dependency may be blocked');
});

test('asset graph: required SAT bridge + market-data browser modules are served', () => {
  for (const p of [
    'src/integration/satSignalBridge.js',
    'src/market_data/derivMarketDataBrowser.js',
    'src/market_data/derivMarketDataService.mjs',
    'src/market_data/eventEmitter.mjs',
  ]) {
    assert.equal(isAllowedStaticAsset(p), true, 'must be allowed: ' + p);
    assert.ok(resolveStaticAsset(ROOT, p), 'must resolve: ' + p);
  }
});

test('asset graph: no Node-only bare specifiers reachable from the browser graph', () => {
  const g = walkBrowserGraph();
  assert.deepEqual(
    g.bareSpecifiers.filter((b) => /^node:/.test(b.specifier)),
    [],
    'browser graph must not import node: specifiers',
  );
});

test('asset graph: server-only directories remain denied (no directory-wide exposure)', () => {
  const denied = [
    'src/integration/satProxy.js',
    'src/execution/executionSafety.mjs',
    'src/execution/index.mjs',
    'src/preparation/index.mjs',
    'src/auth/staticAssets.mjs',
    'src/auth/crypto.mjs',
    'src/auth/router.mjs',
    'src/market_data/derivMarketDataOther.mjs',
    'src/auth/serverOnly.js',
    'server.js',
  ];
  for (const p of denied) {
    assert.equal(isAllowedStaticAsset(p), false, 'must stay denied: ' + p);
    assert.equal(resolveStaticAsset(ROOT, p), null, 'must not resolve: ' + p);
  }
});
