// Minimal static file server for Mamba FX local preview on Replit
// Serves all static assets (index.html, JS modules, audit tools, etc.)
// Phase 8 API endpoints: GET /api/phase8/seal, POST /api/phase8/run
// This does NOT replace the Cloudflare Worker backend — it only serves static files.

const http  = require('http');
const fs    = require('fs');
const path  = require('path');
// Phase 13.3: load a local, gitignored .env for the server-side SAT proxy
// config (SUPER_AI_TRADER_BASE_URL, MAMBAFX_API_TOKEN, ...). Explicit process
// environment always wins (no override). The token never reaches the browser.
function loadLocalEnvFile(file) {
  try {
    if (!fs.existsSync(file)) return;
    for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const i = line.indexOf('=');
      if (i < 0) continue;
      const k = line.slice(0, i).trim(); const v = line.slice(i + 1).trim();
      if (k && process.env[k] === undefined) process.env[k] = v;
    }
  } catch (_) { /* best effort */ }
}
loadLocalEnvFile(require('path').join(__dirname, '.env'));
const url   = require('url');

const PORT = Number(process.env.PORT) || Number(process.env.MAMBAFX_PROXY_PORT) || 5000;
if (!process.env.MAMBAFX_PROXY_PORT) process.env.MAMBAFX_PROXY_PORT = String(PORT);
const ROOT = __dirname;
const { createSatProxy } = require('./src/integration/satProxy');
const _satProxy = createSatProxy({ env: process.env, log: (...a) => console.log('[sat-proxy]', ...a) });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.mjs':  'application/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.svg':  'image/svg+xml',
  '.ico':  'image/x-icon',
  '.woff2':'font/woff2',
  '.woff': 'font/woff',
  '.ttf':  'font/ttf',
};

// ─── Phase 8 engine (lazy-loaded on first API call) ─────────────────────────
let _engine = null;
function getEngine() {
  if (!_engine) _engine = require('./phase8-engine');
  return _engine;
}

// ─── JSON body reader ────────────────────────────────────────────────────────
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 50 * 1024 * 1024) { // 50 MB limit
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end',   () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-cache',
  });
  res.end(body);
}

// ─── Request handler ─────────────────────────────────────────────────────────
http.createServer(async (req, res) => {
  const parsed  = url.parse(req.url);
  const reqPath = decodeURIComponent(parsed.pathname);

  // ── CORS preflight ──────────────────────────────────────────────────────
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type' });
    res.end();
    return;
  }

  // ── API: Super AI Trader integration proxy (Phase 13.1) ───────────
  // The browser posts finalized signals here; the MAMBAFX_API_TOKEN stays server-side.
  if (reqPath === '/api/sat/config' || reqPath === '/api/sat/instructions') {
    try { const handled = await _satProxy.handle(req, res); if (handled !== false) return; }
    catch (e) { console.error('[sat-proxy]', e.message); try { json(res, 500, { ok: false, error: 'proxy_error' }); } catch (_) {} return; }
  }
  // ── API: GET /api/phase8/seal ───────────────────────────────────────────
  if (req.method === 'GET' && reqPath === '/api/phase8/seal') {
    try {
      const seal = getEngine().getSeal();
      json(res, 200, { ok: true, seal });
    } catch (e) {
      console.error('[/api/phase8/seal]', e.message);
      json(res, 500, { ok: false, error: e.message });
    }
    return;
  }

  // ── API: POST /api/phase8/run ───────────────────────────────────────────
  if (req.method === 'POST' && reqPath === '/api/phase8/run') {
    let body;
    try {
      body = await readBody(req);
    } catch (e) {
      json(res, 400, { ok: false, error: 'Body read error: ' + e.message });
      return;
    }
    let payload;
    try {
      payload = JSON.parse(body);
    } catch (e) {
      json(res, 400, { ok: false, error: 'Invalid JSON body' });
      return;
    }
    if (!Array.isArray(payload.states)) {
      json(res, 400, { ok: false, error: 'Request must have a "states" array' });
      return;
    }
    console.log(`[/api/phase8/run] Received ${payload.states.length} states. Starting campaign…`);
    try {
      const result = await getEngine().runCampaign(payload.states);
      console.log(`[/api/phase8/run] Campaign complete. ok=${result.ok} hyps=${result.hypotheses ? result.hypotheses.length : '?'} elapsed=${result.serverElapsedMs}ms`);
      json(res, 200, { ok: true, result });
    } catch (e) {
      console.error('[/api/phase8/run] Campaign error:', e.message);
      json(res, 500, { ok: false, error: e.message });
    }
    return;
  }

  // ── Static files ────────────────────────────────────────────────────────
  let filePath = reqPath === '/' || reqPath === '' ? '/index.html' : reqPath;
  filePath = path.join(ROOT, filePath);

  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(err.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain' });
      res.end(err.code === 'ENOENT' ? '404 Not Found' : '500 Internal Server Error');
      return;
    }
    const ext  = path.extname(filePath).toLowerCase();
    const mime = MIME[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}).listen(PORT, process.env.MAMBAFX_PROXY_HOST || '127.0.0.1', () => {
  console.log(`Mamba FX static server running on port ${PORT}`);
  console.log(`Open the preview to see index.html`);
  console.log(`Phase 7 audit: /msd-phase7-audit.html`);
});
