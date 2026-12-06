// One order at a time. An unanswered buy is never retried.
export function createCandleTradeEngine({ broker, store, ownership, market, onChange = () => {} }) {
  let running = false, direction = null, settings = null, state = null;
  let busy = false, stoppedVersion = 0, owned = false, releasing = null;
  let message = 'Stopped.';

  function snapshot() {
    return { running, busy, direction, state, message };
  }
  function notify(text) {
    if (text) message = text;
    onChange(snapshot());
  }
  function validate(input) {
    const stake = Number(input.stake), duration = Number(input.duration), unit = input.unit;
    const account = input.account;
    if (!account || typeof account.accountId !== 'string' || !account.accountId ||
        typeof account.isVirtual !== 'boolean' || typeof account.currency !== 'string' ||
        !account.currency || !Number.isSafeInteger(account.generation) ||
        typeof input.market !== 'string' || !input.market) throw new Error('Connect an account and select a market first.');
    if (!Number.isFinite(stake) || stake <= 0 || !/^\d+(?:\.\d{1,2})?$/.test(String(input.stake)))
      throw new Error('Enter a positive stake with at most two decimal places.');
    if (!Number.isSafeInteger(duration) || duration < 1 ||
        !['t', 's', 'm'].includes(unit) || (unit === 't' && duration > 10) ||
        (unit === 's' && duration < 15)) throw new Error('Enter a valid duration (1–10 ticks, at least 15 seconds, or minutes).');
    return { stake, duration, unit, account: { ...account }, market: input.market };
  }
  async function save(next) {
    await store.save(next);
    state = next;
  }
  function validStoredOrder(s) {
    if (!s || typeof s.accountId !== 'string' || !s.accountId ||
        typeof s.currency !== 'string' || !s.currency || typeof s.isVirtual !== 'boolean' ||
        !['buying', 'unknown', 'open', 'settled', 'cancelled', 'rejected'].includes(s.phase) ||
        typeof s.symbol !== 'string' || !s.symbol || ![1, -1].includes(s.dir) ||
        !Number.isFinite(s.stake) || s.stake <= 0 ||
        Math.abs(Math.round(s.stake * 100) - s.stake * 100) > 1e-8 ||
        !Number.isSafeInteger(s.duration) || s.duration < 1 || !['t', 's', 'm'].includes(s.unit) ||
        !Number.isSafeInteger(s.started) || s.started < 0) return false;
    const validId = id => typeof id === 'string' && /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));
    if (s.phase === 'open' && (!validId(s.contractId) || !validId(s.transactionId))) return false;
    if (s.phase === 'unknown' && (s.contractId || s.transactionId) &&
        (!validId(s.contractId) || !validId(s.transactionId))) return false;
    return true;
  }
  async function acquire() {
    if (releasing) await releasing;
    if (owned && typeof ownership.owns === 'function' && !ownership.owns()) owned = false;
    if (owned) return;
    await ownership.acquire();
    owned = true;
    try {
      const all = await store.list();
      if (!Array.isArray(all) || !all.every(validStoredOrder))
        throw new Error('Saved panel trading state is invalid; trading is blocked.');
      const unresolved = all.filter(s => ['buying', 'unknown', 'open'].includes(s.phase));
      if (unresolved.length > 1) throw new Error('Multiple unresolved panel trades require reconciliation.');
      state = unresolved[0] || null;
    } catch (error) {
      await ownership.release(async () => {});
      owned = false;
      throw error;
    }
  }
  function releaseIfIdle() {
    if (releasing) return releasing;
    if (!owned || running || busy || state) return Promise.resolve();
    releasing = ownership.release(async () => {}).then(() => { owned = false; })
      .finally(() => { releasing = null; });
    return releasing;
  }
  function stop(reason = 'Stopped. Open contracts will continue to be monitored.') {
    running = false;
    stoppedVersion++;
    notify(reason);
    if (!busy) releaseIfIdle().catch(error => notify('Cannot release trading lock: ' + error.message));
  }
  async function settle(order) {
    const result = await broker.contract(order);
    if (result.status === 'open') {
      notify('Contract ' + order.contractId + ' is open.');
      return false;
    }
    if (result.status === 'pending') {
      notify('Awaiting Deriv settlement confirmation for contract ' + order.contractId + '.');
      return false;
    }
    if (!['won', 'lost'].includes(result.status) || !Number.isFinite(result.profit))
      throw new Error('Settlement is incomplete; awaiting Deriv confirmation.');
    await save({ ...order, phase: 'settled', result: result.status, profit: result.profit });
    state = null;
    notify('Contract ' + order.contractId + ' ' + result.status + '; P/L ' + result.profit.toFixed(2) + ' ' + order.currency + '.');
    return true;
  }
  async function reconcile() {
    if (!state) return;
    if (state.phase === 'buying' || state.phase === 'unknown') {
      const found = await broker.recover(state);
      if (!found) throw new Error('Purchase outcome is uncertain. Check the original account; no new trade will be placed.');
      await save({ ...state, phase: 'open', contractId: found.contractId, transactionId: found.transactionId });
    }
    if (state.phase === 'open') await settle(state);
  }
  async function place(dir, cfg, version) {
    const symbol = market();
    if (!symbol) throw new Error('The chart market is unavailable.');
    if (cfg.market && cfg.market !== symbol) throw new Error('Chart market changed before purchase.');
    const account = await broker.authorize();
    if (account.accountId !== cfg.account.accountId || account.isVirtual !== cfg.account.isVirtual ||
        account.currency !== cfg.account.currency || account.generation !== cfg.account.generation)
      throw new Error('Account changed; stop and start again on the selected account.');
    const proposal = await broker.propose({ ...cfg, dir, symbol, account });
    if (version !== stoppedVersion || market() !== symbol) throw new Error('Trade cancelled before purchase.');
    const started = await broker.serverTime();
    if (version !== stoppedVersion || market() !== symbol) throw new Error('Trade cancelled before purchase.');
    const order = { accountId: account.accountId, currency: account.currency, isVirtual: account.isVirtual,
      phase: 'buying', symbol, dir, stake: cfg.stake, duration: cfg.duration, unit: cfg.unit, started };
    await save(order);
    if (version !== stoppedVersion || market() !== symbol) {
      await save({ ...order, phase: 'cancelled' });
      state = null;
      throw new Error('Trade cancelled before purchase.');
    }
    let receipt;
    try {
      receipt = await broker.buy(proposal, account);
      await save({ ...order, phase: 'open', contractId: receipt.contractId, transactionId: receipt.transactionId });
      notify('Contract ' + receipt.contractId + ' is open.');
    } catch (error) {
      if (!receipt && typeof error.code === 'string') {
        await save({ ...order, phase: 'rejected' });
        state = null;
        throw new Error('Deriv rejected the purchase (' + error.code + ').');
      }
      // The request may have reached Deriv, including when saving the receipt fails.
      running = false;
      try { await save({ ...order, phase: 'unknown', ...(receipt || {}) }); }
      catch (saveError) { notify('Purchase outcome uncertain; storage failed: ' + saveError.message); }
      throw new Error('Purchase outcome uncertain; reconcile before another trade. ' + error.message);
    }
  }
  async function execute(dir, input, auto) {
    if (busy) throw new Error('A panel operation is already in progress.');
    if (running) throw new Error('Stop automatic trading before placing another order.');
    if (![1, -1].includes(dir)) throw new Error('Select Rise or Fall.');
    const cfg = validate(input), version = stoppedVersion;
    busy = true;
    notify();
    try {
      await acquire();
      if (version !== stoppedVersion) throw new Error('Trade cancelled before purchase.');
      if (state) {
        await reconcile();
        if (state) throw new Error('Wait for the existing contract to settle.');
      }
      if (version !== stoppedVersion) throw new Error('Trade cancelled before purchase.');
      if (auto) { running = true; direction = dir; settings = cfg; }
      await place(dir, cfg, version);
    } catch (error) {
      running = false;
      notify(error.message);
      throw error;
    } finally {
      busy = false;
      notify();
      await releaseIfIdle();
    }
  }
  async function pulse() {
    if (busy || (!running && !state)) return;
    busy = true;
    const version = stoppedVersion;
    try {
      if (!owned) await acquire();
      if (state) await reconcile();
      if (running && !state && version === stoppedVersion) await place(direction, { ...settings, market: null }, version);
    } catch (error) {
      running = false;
      notify('Stopped: ' + error.message);
    } finally {
      busy = false;
      notify();
      await releaseIfIdle();
    }
  }
  async function restore() {
    if (busy) return;
    busy = true;
    try {
      await acquire();
      if (state) {
        notify('Stopped: an earlier contract needs reconciliation.');
        await reconcile();
      }
    } catch (error) {
      notify('Stopped: ' + error.message);
    } finally {
      busy = false;
      notify();
      await releaseIfIdle();
    }
  }
  async function reconcileId(id) {
    if (busy) throw new Error('A panel operation is already in progress.');
    if (!/^[1-9]\d*$/.test(String(id))) throw new Error('Enter a valid Deriv contract ID.');
    busy = true;
    running = false;
    try {
      await acquire();
      if (!state || !['buying', 'unknown'].includes(state.phase))
        throw new Error('There is no uncertain purchase to reconcile.');
      const found = await broker.recover(state, String(id));
      await save({ ...state, phase: 'open', contractId: found.contractId, transactionId: found.transactionId });
      await settle(state);
    } catch (error) {
      notify('Stopped: ' + error.message);
      throw error;
    } finally {
      busy = false;
      notify();
      await releaseIfIdle();
    }
  }
  return { snapshot, manual: (dir, cfg) => execute(dir, cfg, false),
    start: (dir, cfg) => execute(dir, cfg, true), stop, pulse, restore, reconcileId };
}
