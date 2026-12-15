#!/usr/bin/env node
// Phase 13.2 — non-trading synthetic signal test against the CONFIGURED live
// MambaFX proxy -> Super AI Trader. Refuses unless the proxy reports enabled.
//
// Usage:  node scripts/synthetic-signal.mjs [--proxy http://127.0.0.1:8787]
//         [--epoch <int>] [--signal-id <id>]
//
// It sends ONE synthetic instruction (schema-valid) through the same local
// proxy the browser bridge uses, prints the sanitized SAT response (no
// credentials), and verifies state is NOT_EXECUTED. It NEVER sends a Deriv
// proposal/buy and NEVER enables execution.
import { createHash } from 'node:crypto';

const args = process.argv.slice(2);
const arg = (name, dflt) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : dflt; };
const proxy = arg('--proxy', process.env.MAMBAFX_PROXY_BASE || 'http://127.0.0.1:8787').replace(/\/$/, '');
const epoch = Number(arg('--epoch', Math.floor(Date.now() / 1000)));
const symbol = '1HZ100V';

async function main() {
  const cfgResp = await fetch(proxy + '/api/sat/config', { headers: { Origin: proxy } });
  if (!cfgResp.ok) { console.error('config endpoint failed:', cfgResp.status); process.exit(2); }
  const { config } = await cfgResp.json();
  if (!config || !config.enabled) {
    console.error('REFUSING: instruction submission is disabled on the proxy (MAMBAFX_INSTRUCTION_SUBMIT_ENABLED).');
    process.exit(3);
  }
  const signalId = arg('--signal-id',
    'mfx-' + createHash('sha256').update(`MAMBAFX|${symbol}|1|${epoch}`).digest('hex').slice(0, 32));
  const payload = {
    signal_id: signalId, run_id: `mfx-phase132-synthetic-${epoch}`,
    contract_family: 'UP_DOWN', contract_type: 'CALL', direction: 'RISE',
    symbol, stake: '1', currency: 'USD', duration: 5, duration_unit: 't',
    account_mode: 'DEMO',
    created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 60000).toISOString(),
  };
  const resp = await fetch(proxy + (config.proxyEndpoint || '/api/sat/instructions'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [config.csrfHeader || 'X-MFX-CSRF']: config.csrfToken },
    body: JSON.stringify(payload),
  });
  let body = null; try { body = await resp.json(); } catch {}
  console.log(JSON.stringify({ http_status: resp.status, synthetic_signal_id: signalId, response: body }, null, 2));
  if (resp.status === 202 && body && body.execution_status === 'NOT_EXECUTED') { console.log('OK: synthetic instruction accepted and NON-EXECUTED.'); process.exit(0); }
  process.exit(1);
}
main().catch((e) => { console.error('synthetic test failed:', e.message); process.exit(1); });
