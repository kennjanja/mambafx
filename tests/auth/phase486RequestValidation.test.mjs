// Phase 4.8.4.6 (D-2, D-3) - Malformed URL handling + fail-closed Host/Origin
// validation, verified against a real loopback server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MFX_ROOT = join(__dirname, '..', '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

async function waitUp(url, tries = 200) {
  for (let i = 0; i < tries; i++) {
    try { await fetch(url); return true; } catch { await new Promise((r) => setTimeout(r, 50)); }
  }
  return false;
}

// Raw HTTP over a socket so we can send malformed request-targets and duplicate
// or invalid Host headers that fetch() would normalize/refuse.
function rawRequest(port, text) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(text));
    let buf = '';
    s.on('data', (d) => { buf += d.toString('latin1'); });
    s.on('end', () => resolve(buf));
    s.on('error', () => resolve(buf || 'SOCKET_ERROR'));
    setTimeout(() => { try { s.destroy(); } catch {} resolve(buf || 'TIMEOUT'); }, 3000);
  });
}

function statusLine(txt) {
  const m = txt.match(/^HTTP\/1\.1 (\d{3})/);
  return m ? Number(m[1]) : null;
}

async function startServer(t) {
  const port = await freePort();
  const dataDir = mkdtempSync(join(tmpdir(), 'mfx-live-reqval-'));
  t.after(() => { try { rmSync(dataDir, { recursive: true, force: true }); } catch {} });
  const child = spawn(process.execPath, ['server.js'], {
    cwd: MFX_ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port), MAMBAFX_PROXY_PORT: String(port), MAMBAFX_PROXY_HOST: '127.0.0.1',
      MAMBAFX_DATA_DIR: dataDir, MAMBAFX_AUTH_DB: join(dataDir, 'auth.sqlite'),
      MAMBAFX_PREPARATION_DB: join(dataDir, 'preparation.sqlite'),
      MAMBAFX_INSTRUCTION_SUBMIT_ENABLED: '0',
    }),
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  t.after(() => { try { child.kill(); } catch {} });
  const base = 'http://127.0.0.1:' + port;
  assert.ok(await waitUp(base + '/api/auth/session'), 'server up');
  return { port, child, base };
}

function isAlive(child) {
  return child.exitCode === null && !child.killed;
}

test('D-2: malformed percent-encoded paths return controlled 400 and server survives', async (t) => {
  const { port, child, base } = await startServer(t);

  const malformed = [
    '/%E0%A4%A',            // invalid UTF-8 percent sequence
    '/%',                   // incomplete percent sequence
    '/%E0%A4',              // incomplete UTF-8 sequence
    '/api/%ZZ',             // invalid hex escape
    '/%2',                  // truncated escape
    '/src/%E0%A4%A/x.js',   // malformed inside path
    '/%C0%AF',              // overlong encoding
  ];
  for (const p of malformed) {
    const resp = await rawRequest(port, 'GET ' + p + ' HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\nConnection: close\r\n\r\n');
    assert.equal(statusLine(resp), 400, 'malformed path should be 400: ' + p + ' -> ' + resp.slice(0, 60));
    assert.ok(isAlive(child), 'server must remain alive after malformed path: ' + p);
  }

  // CRITICAL: after repeated malformed requests, a normal request must succeed.
  const ok = await fetch(base + '/api/auth/session');
  assert.equal(ok.status, 401, 'valid request after malformed ones still served (401 unauth)');
  const index = await fetch(base + '/');
  assert.equal(index.status, 200, 'index.html still served after malformed requests');

  // Traversal + double-encoded traversal must still be blocked (not 200).
  for (const p of ['/%2e%2e/server.js', '/%252e%252e%252fserver.js', '/..%5cserver.js', '/src/%2e%2e/%2e%2e/server.js']) {
    const resp = await rawRequest(port, 'GET ' + p + ' HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\nConnection: close\r\n\r\n');
    assert.notEqual(statusLine(resp), 200, 'traversal must not succeed: ' + p);
  }

  // Valid encoded asset path still resolves (e.g. %73 = s in src).
  const enc = await rawRequest(port, 'GET /src/%6darket_data/derivMarketDataBrowser.js HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\nConnection: close\r\n\r\n');
  assert.equal(statusLine(enc), 200, 'valid percent-encoded asset path should resolve to 200');
});

test('D-1 live: SAT bridge + market-data browser modules serve 200; server modules 404', async (t) => {
  const { base } = await startServer(t);
  for (const p of [
    '/src/integration/satSignalBridge.js',
    '/src/market_data/derivMarketDataBrowser.js',
    '/src/market_data/derivMarketDataService.mjs',
    '/src/market_data/eventEmitter.mjs',
  ]) {
    const r = await fetch(base + p);
    assert.equal(r.status, 200, 'must serve ' + p);
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    assert.ok(/javascript/.test(ct), 'JS MIME for ' + p + ' got ' + ct);
  }
  for (const p of ['/server.js', '/src/integration/satProxy.js', '/src/auth/router.mjs', '/src/execution/executionSafety.mjs', '/src/preparation/index.mjs']) {
    const r = await fetch(base + p);
    assert.equal(r.status, 404, 'must 404 ' + p);
  }
});

test('D-3: Host and Origin validation reject invalid values (403)', async (t) => {
  const { port, base } = await startServer(t);
  const badHost = await rawRequest(port, 'GET /api/auth/session HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n');
  assert.equal(statusLine(badHost), 403, 'invalid host must 403');
  const badHostPort = await rawRequest(port, 'GET /api/auth/session HTTP/1.1\r\nHost: 127.0.0.1:1\r\nConnection: close\r\n\r\n');
  assert.equal(statusLine(badHostPort), 403, 'wrong-port host must 403');
  const badOrigin = await rawRequest(port, 'GET /api/auth/session HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\nOrigin: http://evil.example\r\nConnection: close\r\n\r\n');
  assert.equal(statusLine(badOrigin), 403, 'invalid origin must 403');
  const goodOrigin = await fetch(base + '/api/auth/session', { headers: { Origin: base } });
  assert.equal(goodOrigin.status, 401, 'valid origin reaches route (401 unauth)');
  assert.equal(goodOrigin.headers.get('access-control-allow-origin'), null, 'no wildcard CORS');
});

test('D-3: validator exception fails CLOSED (403) and does not dispatch any route', async (t) => {
  // Boot the REAL server, then replace global.__mfxAuthHttp validators with
  // throwing ones so the request handler's validation throws. The handler must
  // respond 403 validation_failed and must NOT dispatch to auth, preparation,
  // SAT or execution routes.
  const port = await freePort();
  const dataDir = mkdtempSync(join(tmpdir(), 'mfx-live-d3-'));
  t.after(() => { try { rmSync(dataDir, { recursive: true, force: true }); } catch {} });
  const wrapper = join(dataDir, 'd3-wrapper.mjs');
  const repoUrl = new URL('../../server.js', import.meta.url).href;
  writeFileSync(wrapper,
    "await import(" + JSON.stringify(repoUrl) + ");\n" +
    "const wait = (ms) => new Promise((r) => setTimeout(r, ms));\n" +
    "for (let i = 0; i < 200 && !global.__mfxAuthHttp; i++) await wait(50);\n" +
    "const orig = global.__mfxAuthHttp;\n" +
    "global.__mfxAuthHttp = Object.assign({}, orig, {\n" +
    "  isValidHost: () => { throw new Error('boom-host'); },\n" +
    "  isAllowedOrigin: () => { throw new Error('boom-origin'); },\n" +
    "});\n" +
    "console.log('D3_READY');\n", 'utf8');
  const child = spawn(process.execPath, [wrapper], {
    cwd: MFX_ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port), MAMBAFX_PROXY_PORT: String(port), MAMBAFX_PROXY_HOST: '127.0.0.1',
      MAMBAFX_DATA_DIR: dataDir, MAMBAFX_AUTH_DB: join(dataDir, 'auth.sqlite'),
      MAMBAFX_PREPARATION_DB: join(dataDir, 'preparation.sqlite'),
      MAMBAFX_INSTRUCTION_SUBMIT_ENABLED: '0',
    }),
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  t.after(() => { try { child.kill(); } catch {} });
  let ready = false;
  child.stdout.on('data', (c) => { if (String(c).includes('D3_READY')) ready = true; });
  for (let i = 0; i < 200 && !ready; i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(ready, 'wrapper reached D3_READY');

  for (const path of ['/api/execution/readiness', '/api/phase8/seal', '/api/auth/session', '/api/sat/config', '/api/preparation/history', '/']) {
    const resp = await rawRequest(port, 'GET ' + path + ' HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\nConnection: close\r\n\r\n');
    assert.equal(statusLine(resp), 403, 'exception must fail closed with 403 for ' + path);
    assert.ok(/validation_failed/.test(resp), 'response body must be validation_failed for ' + path);
  }
  assert.equal(isAlive(child), true, 'server survives validator exception');
});
