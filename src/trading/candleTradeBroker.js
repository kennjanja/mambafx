import { createDerivRequest, readAccountBalance } from '../super-mathes/derivRequest.js?v=1';

export function createCandleTradeBroker({ connection, authFetch, sessionKey }) {
  const request = createDerivRequest(connection);
  function sameAccount(original) {
    const current = connection.account();
    return current?.connected === true && current.loggedIn === true &&
      current.accountId === original.accountId && current.isVirtual === original.isVirtual &&
      current.currency === original.currency && current.connectionGeneration === original.generation &&
      sessionKey() === original.sessionKey;
  }
  async function authorize() {
    const before = connection.account(), key = sessionKey();
    if (!before?.connected || !before.loggedIn || !before.accountId || !before.currency ||
        typeof before.isVirtual !== 'boolean' || !Number.isSafeInteger(before.connectionGeneration))
      throw new Error('Connect and authorize an account first.');
    const sessionResponse = await authFetch('/me/session');
    if (!sessionResponse.ok) throw new Error('Could not verify trade authorization.');
    const session = await sessionResponse.json();
    if (session?.logged_in !== true || session.trade_authorized !== true)
      throw new Error('Trade authorization is unavailable; sign in again.');
    const accountsResponse = await authFetch('/me/accounts');
    if (!accountsResponse.ok) throw new Error('Could not verify the selected account.');
    const accounts = await accountsResponse.json();
    const selected = Array.isArray(accounts?.data) && accounts.data.find(a => a.account_id === before.accountId);
    if (!selected || !['demo', 'real'].includes(selected.account_type) ||
        (selected.account_type === 'demo') !== before.isVirtual) throw new Error('Account type could not be verified.');
    const account = { accountId: before.accountId, isVirtual: before.isVirtual,
      currency: before.currency, generation: before.connectionGeneration, sessionKey: key };
    if (!sameAccount(account)) throw new Error('Account changed while authorizing.');
    const balance = await readAccountBalance(request, connection.account);
    if (!sameAccount(account) || balance.currency !== account.currency) throw new Error('Account changed while reading balance.');
    return account;
  }
  function verifyContract(contract, order) {
    if (!contract || String(contract.contract_id) !== order.contractId ||
        contract.contract_type !== (order.dir === 1 ? 'CALL' : 'PUT') ||
        contract.underlying_symbol !== order.symbol || contract.currency !== order.currency ||
        !Number.isFinite(Number(contract.buy_price)) || Math.abs(Number(contract.buy_price) - order.stake) > 1e-8 ||
        (order.transactionId && String(contract.transaction_ids?.buy) !== order.transactionId))
      throw new Error('Deriv contract does not match the recorded purchase.');
    if (contract.is_sold === 0 && contract.status === 'open') return { status: 'open' };
    if (contract.is_sold !== 1 || !['won', 'lost'].includes(contract.status) ||
        typeof contract.profit !== 'number' || !Number.isFinite(contract.profit))
      throw new Error('Settlement is incomplete; awaiting Deriv confirmation.');
    return { status: contract.status, profit: contract.profit };
  }
  return {
    authorize,
    async propose({ stake, duration, unit, dir, symbol, account }) {
      if (!sameAccount(account)) throw new Error('Account changed before proposal.');
      const proposal = await request({ proposal: 1, amount: stake, basis: 'stake',
        contract_type: dir === 1 ? 'CALL' : 'PUT', currency: account.currency,
        duration, duration_unit: unit, underlying_symbol: symbol }, 'proposal');
      if (!sameAccount(account) || typeof proposal.id !== 'string' || !proposal.id ||
          typeof proposal.ask_price !== 'number' || !Number.isFinite(proposal.ask_price) ||
          Math.abs(proposal.ask_price - stake) > 1e-8)
        throw new Error('The proposal price or account could not be verified.');
      return { id: proposal.id, price: proposal.ask_price };
    },
    async serverTime() {
      const time = await request({ time: 1 }, 'time');
      if (!Number.isSafeInteger(time) || time < 0) throw new Error('Deriv server time is unavailable.');
      return time;
    },
    async buy(proposal, account) {
      if (!sameAccount(account)) throw new Error('Account changed before purchase.');
      const receipt = await request({ buy: proposal.id, price: proposal.price }, 'buy');
      if (!Number.isSafeInteger(receipt.contract_id) || receipt.contract_id < 1 ||
          !Number.isSafeInteger(receipt.transaction_id) || receipt.transaction_id < 1 ||
          typeof receipt.buy_price !== 'number' || Math.abs(receipt.buy_price - proposal.price) > 1e-8)
        throw new Error('Deriv purchase receipt is incomplete.');
      return { contractId: String(receipt.contract_id), transactionId: String(receipt.transaction_id) };
    },
    async contract(order) {
      const account = connection.account();
      if (!account?.connected || account.accountId !== order.accountId || account.isVirtual !== order.isVirtual ||
          account.currency !== order.currency) throw new Error('Reconnect the original account to reconcile the contract.');
      const id = Number(order.contractId);
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid contract ID.');
      return verifyContract(await request({ proposal_open_contract: 1, contract_id: id }, 'proposal_open_contract'), order);
    },
    async recover(order, contractId) {
      if (!contractId) throw new Error('Purchase response lost. Enter its contract ID from the original Deriv account; retries are blocked.');
      if (order.contractId && order.contractId !== contractId) throw new Error('Contract ID does not match the saved receipt.');
      const account = connection.account();
      if (!account?.connected || account.accountId !== order.accountId || account.isVirtual !== order.isVirtual ||
          account.currency !== order.currency) throw new Error('Reconnect the original account to reconcile the purchase.');
      const id = Number(contractId);
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid contract ID.');
      const result = await request({ proposal_open_contract: 1, contract_id: id }, 'proposal_open_contract');
      const start = result.purchase_time ?? result.date_start;
      if (!Number.isSafeInteger(start) || start < order.started - 3 || start > order.started + 120)
        throw new Error('Contract purchase time does not match the uncertain order.');
      const transactionId = String(result.transaction_ids?.buy || '');
      if (!/^[1-9]\d*$/.test(transactionId)) throw new Error('Contract buy transaction is unavailable.');
      verifyContract(result, { ...order, contractId, transactionId });
      return { contractId, transactionId };
    },
  };
}
