/**
 * src/bazu/execution.js
 * EXECUTION layer: commands over Deriv sockets. All entry/exit/payout/profit values come from Deriv.
 * Uses the app's authenticated trading socket (window.gridWs) and its pending-callback table
 * (window.gridPending) so no second authenticated connection is needed.
 */

let nextId = 0;
const own = () => (window.gridReqId = (window.gridReqId || 0) + 1);
const watched = new WeakSet();

export function accountInfo() {
  return {
    connected: !!(window.gridWs && window.gridWs.readyState === 1 && window.gridAuthed),
    isReal: !window.gridIsVirtual, // unknown is treated as REAL so guards apply
    isDemo: !!window.gridIsVirtual,
    balance: window.gridBalance, currency: window.gridCurrency || 'USD', loginId: window.gridLoginId,
    scopes: Array.isArray(window.gridScopes) ? window.gridScopes : null,
    accountType: window.gridIsVirtual === true ? 'demo' : 'real',
  };
}

function call(msg, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const ws = window.gridWs;
    if (!ws || ws.readyState !== 1 || !window.gridAuthed) return reject(new Error('Not connected to a Deriv account'));
    const id = own();
    const t = setTimeout(() => { delete window.gridPending[id]; reject(new Error('Deriv timeout')); }, timeoutMs);
    window.gridPending[id] = (data, err) => { clearTimeout(t); err ? reject(new Error(err.message || 'Deriv error')) : resolve(data); };
    ws.send(JSON.stringify({ ...msg, req_id: id }));
  });
}

export function durationFields(d) { return { duration: d.n, duration_unit: d.unit }; }

/**
 * proposal -> buy, atomically on the live proposal id/ask_price. Resolves with Deriv's buy response.
 * Only src/bazu/choke3m.js may call this. `guard` is mandatory: it runs after the proposal and immediately before the buy,
 * and must throw to cancel (the choke point uses it to re-check the cancellation token).
 */
/**
 * Phase 12 — DISABLED (fails closed).
 *
 * MambaFX is instruction-only now: it generates finalized signals and submits
 * them to Super AI Trader, the SOLE execution authority. This legacy Deriv
 * proposal->buy route has been removed so no caller can place an independent
 * Deriv contract. It throws immediately and never opens a proposal or a buy.
 */
export async function buyRiseFall() {
  const err = new Error('EXECUTION DELEGATED TO SUPER AI TRADER');
  err.code = 'E_MFX_EXECUTION_DELEGATED';
  throw err;
}

/**
 * Subscribe a callback to open-contract updates on the current socket (once per socket).
 * cb(contract) receives Deriv's proposal_open_contract object.
 */
export function watchContracts(cb) {
  const ws = window.gridWs;
  if (!ws || watched.has(ws)) return;
  watched.add(ws);
  ws.addEventListener('message', (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (m.msg_type === 'proposal_open_contract' && m.proposal_open_contract?.contract_id) cb(m.proposal_open_contract);
  });
}

export function requestContractUpdate(contractId) {
  const ws = window.gridWs;
  if (ws && ws.readyState === 1 && /^\d+$/.test(String(contractId))) ws.send(JSON.stringify({ proposal_open_contract: 1, contract_id: Number(contractId), subscribe: 1 }));
}
