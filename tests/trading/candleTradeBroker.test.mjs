import test from 'node:test';
import assert from 'node:assert/strict';
import { createCandleTradeBroker } from '../../src/trading/candleTradeBroker.js';

class Socket extends EventTarget {
  readyState = 1;
  sent = [];
  handlers = {};
  send(raw) {
    const request = JSON.parse(raw);
    this.sent.push(request);
    const key = ['balance', 'proposal', 'buy', 'time', 'proposal_open_contract'].find(k => k in request);
    queueMicrotask(() => {
      const handler = this.handlers[key];
      if (!handler) return;
      const result = handler(request);
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ req_id: request.req_id, msg_type: key, [key]: result }) }));
    });
  }
}
function harness(sessionKey = () => 'session') {
  const ws = new Socket();
  const current = { connected: true, loggedIn: true, accountId: 'VRTC1', currency: 'USD',
    isVirtual: true, connectionGeneration: 1 };
  let id = 0, authorized = true;
  ws.handlers.balance = () => ({ loginid: 'VRTC1', currency: 'USD', balance: 100 });
  ws.handlers.proposal = () => ({ id: 'quoted-id', ask_price: 1 });
  ws.handlers.buy = () => ({ contract_id: 123, transaction_id: 456, buy_price: 1 });
  ws.handlers.time = () => 1000;
  const connection = { socket: () => ws, account: () => current, nextRequestId: () => ++id, timeoutMs: 30 };
  const authFetch = async path => ({ ok: true, json: async () => path === '/me/session'
    ? { logged_in: true, trade_authorized: authorized }
    : { data: [{ account_id: 'VRTC1', account_type: 'demo' }] } });
  const broker = createCandleTradeBroker({ connection, authFetch, sessionKey });
  return { ws, current, broker, setAuthorized: value => { authorized = value; } };
}
test('cookie-authenticated sessions can verify trade authorization without a bearer token', async () => {
  const h = harness(() => null);
  const account = await h.broker.authorize();
  assert.equal(account.accountId, 'VRTC1');
  await h.broker.propose({ stake: 1, duration: 1, unit: 'm', dir: 1, symbol: 'R_10', account });
});
const order = { accountId: 'VRTC1', currency: 'USD', isVirtual: true, symbol: 'R_10',
  dir: 1, stake: 1, started: 1000, contractId: '123', transactionId: '456' };
const contract = { contract_id: 123, contract_type: 'CALL', currency: 'USD', underlying_symbol: 'R_10',
  buy_price: 1, transaction_ids: { buy: 456 }, date_start: 1001, is_sold: 1, status: 'won', profit: 0.8 };

test('authorized proposal and purchase use actual currency, chart symbol and returned price', async () => {
  const h = harness(), account = await h.broker.authorize();
  const proposal = await h.broker.propose({ stake: 1, duration: 1, unit: 'm', dir: -1, symbol: 'R_10', account });
  await h.broker.buy(proposal, account);
  const p = h.ws.sent.find(x => x.proposal), b = h.ws.sent.find(x => x.buy);
  assert.deepEqual([p.underlying_symbol, p.currency, p.contract_type, p.duration, p.duration_unit, p.amount],
    ['R_10', 'USD', 'PUT', 1, 'm', 1]);
  assert.deepEqual([b.buy, b.price], ['quoted-id', 1]);
});

test('unauthorized, switched account and changed proposal price do not send a buy', async () => {
  const h = harness();
  h.setAuthorized(false);
  await assert.rejects(h.broker.authorize(), /authorization/);
  h.setAuthorized(true);
  const account = await h.broker.authorize();
  h.ws.handlers.proposal = () => ({ id: 'p', ask_price: 1.01 });
  await assert.rejects(h.broker.propose({ stake: 1, duration: 1, unit: 'm', dir: 1, symbol: 'R_10', account }), /price/);
  h.current.connectionGeneration++;
  await assert.rejects(h.broker.buy({ id: 'p', price: 1 }, account), /Account changed/);
  assert.equal(h.ws.sent.filter(x => x.buy).length, 0);
});

test('settlement and manual recovery require matching confirmed contract details', async () => {
  const h = harness();
  h.ws.handlers.proposal_open_contract = () => ({ ...contract });
  assert.deepEqual(await h.broker.contract(order), { status: 'won', profit: 0.8 });
  assert.deepEqual(await h.broker.recover({ ...order, transactionId: undefined, contractId: undefined }, '123'),
    { contractId: '123', transactionId: '456' });
  h.ws.handlers.proposal_open_contract = () => ({ ...contract, underlying_symbol: 'R_25' });
  await assert.rejects(h.broker.contract(order), /does not match/);
  h.ws.handlers.proposal_open_contract = () => ({ ...contract, is_sold: 0, status: 'open' });
  assert.deepEqual(await h.broker.contract(order), { status: 'open' });
  h.ws.handlers.proposal_open_contract = () => ({ ...contract, is_sold: 0, status: 'won' });
  assert.deepEqual(await h.broker.contract(order), { status: 'pending' });
  h.ws.handlers.proposal_open_contract = () => ({ ...contract, date_start: 2000 });
  await assert.rejects(h.broker.recover({ ...order, transactionId: undefined, contractId: undefined }, '123'), /time/);
});
