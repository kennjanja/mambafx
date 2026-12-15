// Phase 12 — centralized MambaFX purchase gate.
//
// Super AI Trader is the sole execution authority. This module wraps the
// Deriv WebSocket `send()` and drops any purchase-related frame (proposal for
// a contract, or buy), whichever code path produced it (grid / engine /
// digit / over-under / rise-fall / LDPE / manual / auto / widgets).
//
// It does NOT touch market-data subscriptions, ticks, balances, history,
// pings, authorize, or any non-purchase request. It fails CLOSED: a message
// that cannot be classified but looks like a purchase is blocked.
//
// The blocked frame is never sent; a clear status message is emitted:
//     EXECUTION DELEGATED TO SUPER AI TRADER

export const PURCHASE_DELEGATED_MESSAGE = 'EXECUTION DELEGATED TO SUPER AI TRADER';

// Messages that ARE purchase operations on the Deriv WebSocket API.
const PURCHASE_KEYS = new Set(['buy', 'proposal']);
// proposal is only a purchase when it carries a contract contract_type/basis
// payload; a proposal for a price-only/quote is also a proposal to buy in
// Deriv (it creates a proposal that can be bought) -> we block ALL proposals
// from MambaFX because MambaFX must not prepare a purchase at all.
const SAFE_TOP_LEVEL_SINGLE_KEYS = new Set([
  'ticks', 'ticks_history', 'subscribe', 'unsubscribe', 'forget', 'ping',
  'authorize', 'balance', 'transaction', 'statement', 'portfolio',
  'profit_table', 'contracts_for', 'active_symbols', 'asset_index',
  'exchange_rates', 'get_settings', 'payout_currencies', 'website_status',
  'sell', 'cancel', 'proposal_open_contract', 'residence_list',
  'landing_company', 'time', 'verify_email', 'logout',
]);

/** Classify an outgoing Deriv WS message.
 *  Returns { purchase: boolean, op: string|null }. */
export function classifyOutgoing(message) {
  if (message === null || typeof message !== 'object' || Array.isArray(message)) {
    return { purchase: false, op: null };
  }
  const keys = Object.keys(message).filter((k) => k !== 'req_id' && k !== 'passthrough');
  for (const key of keys) {
    if (PURCHASE_KEYS.has(key)) {
      return { purchase: true, op: key };
    }
  }
  // Fail closed: if the message has no recognizable safe single operation and
  // is not a known non-purchase request, treat it as purchase-like when it
  // carries any of the purchase-ish command fields.
  const suspicious = ['contract_type', 'contract_id', 'amount', 'basis', 'duration', 'symbol', 'price'];
  if (keys.length === 0) return { purchase: false, op: null };
  if (keys.some((k) => suspicious.includes(k)) && !keys.some((k) => SAFE_TOP_LEVEL_SINGLE_KEYS.has(k))) {
    return { purchase: true, op: 'unclassified_purchase_like' };
  }
  return { purchase: false, op: null };
}

/** Wrap a WebSocket's send() to drop purchase frames.
 *  Returns a handle { uninstall, stats, blocked: [...] }. */
export function installPurchaseGate(ws, options = {}) {
  if (!ws || typeof ws.send !== 'function') throw new Error('installPurchaseGate: invalid ws');
  if (ws.__satPurchaseGate) return ws.__satPurchaseGate;
  const onBlocked = options.onBlocked || (() => {});
  const realSend = ws.send.bind(ws);
  const stats = { attempted: 0, blocked: 0, allowed: 0 };
  const blocked = [];

  ws.send = function gatedSend(data, ...rest) {
    stats.attempted += 1;
    let parsed = null;
    try {
      parsed = typeof data === 'string' ? JSON.parse(data) : data;
    } catch (_) {
      parsed = null;
    }
    const verdict = classifyOutgoing(parsed);
    if (verdict.purchase) {
      stats.blocked += 1;
      const rec = { op: verdict.op, ts: Date.now(), payload: parsed };
      blocked.push(rec);
      try { onBlocked({ message: PURCHASE_DELEGATED_MESSAGE, op: verdict.op, payload: parsed }); } catch (_) {}
      return undefined; // dropped: never reaches the Deriv WebSocket
    }
    stats.allowed += 1;
    return realSend(data, ...rest);
  };

  const handle = {
    uninstall() { ws.send = realSend; delete ws.__satPurchaseGate; },
    stats,
    blocked,
    message: PURCHASE_DELEGATED_MESSAGE,
  };
  ws.__satPurchaseGate = handle;
  return handle;
}

/** Install the gate on every WebSocket whose URL points at Deriv
 *  (wss://ws.derivws.com / *.derivws.com / *.binaryws.com / *.deriv.com).
 *  Safe to call before the WebSocket object is created: works by wrapping
 *  the global WebSocket constructor. */
export function installGlobalPurchaseGate(target = globalThis, options = {}) {
  if (target.__satGlobalPurchaseGate) return target.__satGlobalPurchaseGate;
  const Original = target.WebSocket;
  if (typeof Original !== 'function') return null;
  function GatedWebSocket(url, protocols) {
    const ws = protocols === undefined ? new Original(url) : new Original(url, protocols);
    try { installPurchaseGate(ws, options); } catch (_) {}
    return ws;
  }
  GatedWebSocket.prototype = Original.prototype;
  Object.assign(GatedWebSocket, Original);
  target.WebSocket = GatedWebSocket;
  const handle = { restore() { target.WebSocket = Original; delete target.__satGlobalPurchaseGate; } };
  target.__satGlobalPurchaseGate = handle;
  return handle;
}
