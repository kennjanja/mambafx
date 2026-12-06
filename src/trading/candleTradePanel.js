import { createCandleTradeEngine } from './candleTradeEngine.js?v=2';
import { createCandleTradeBroker } from './candleTradeBroker.js?v=2';
import { createExecutionOwnership } from '../super-mathes/executionOwnership.js?v=1';
import { openExecutionStore } from '../super-mathes/executionStorage.js?v=2';

const $ = id => document.getElementById(id);
const panel = $('candleTradePanel'), head = $('candleTradeHead'), minimize = $('candleTradeMin');
let engine = null;

minimize.addEventListener('click', () => {
  const minimized = panel.classList.toggle('minimised');
  minimize.setAttribute('aria-expanded', String(!minimized));
  minimize.setAttribute('aria-label', minimized ? 'Restore trading panel' : 'Minimize trading panel');
  minimize.textContent = minimized ? '+' : '−';
  clamp();
});
function clamp() {
  const rect = panel.getBoundingClientRect();
  const left = Math.max(0, Math.min(rect.left, innerWidth - rect.width));
  const top = Math.max(0, Math.min(rect.top, innerHeight - rect.height));
  panel.style.left = left + 'px';
  panel.style.top = top + 'px';
  panel.style.right = 'auto';
}
let drag = null;
head.addEventListener('pointerdown', event => {
  if (event.target.closest('button')) return;
  const rect = panel.getBoundingClientRect();
  drag = { x: event.clientX - rect.left, y: event.clientY - rect.top, id: event.pointerId };
  head.setPointerCapture(event.pointerId);
});
head.addEventListener('pointermove', event => {
  if (!drag || drag.id !== event.pointerId) return;
  panel.style.left = Math.max(0, Math.min(event.clientX - drag.x, innerWidth - panel.offsetWidth)) + 'px';
  panel.style.top = Math.max(0, Math.min(event.clientY - drag.y, innerHeight - panel.offsetHeight)) + 'px';
  panel.style.right = 'auto';
});
head.addEventListener('pointerup', event => { if (drag?.id === event.pointerId) drag = null; });
head.addEventListener('pointercancel', () => { drag = null; });
window.addEventListener('resize', clamp);

function render(snapshot) {
  const order = snapshot.state;
  const detail = order ? '\nOrder: ' + order.accountId + ' · ' + order.symbol + ' · ' + (order.dir === 1 ? 'Rise' : 'Fall') +
    ' · ' + order.stake + ' ' + order.currency + ' · ' + order.phase +
    (order.contractId ? ' · ' + order.contractId : '') : '';
  $('candleTradeStatus').textContent = snapshot.message + detail;
  $('candleTradeRecovery').hidden = !order || !['buying', 'unknown'].includes(order.phase);
  $('candleTradeRise').disabled = snapshot.busy || snapshot.running;
  $('candleTradeFall').disabled = snapshot.busy || snapshot.running;
  $('candleTradeStart').disabled = snapshot.busy || snapshot.running;
  for (const id of ['candleTradeStake', 'candleTradeDuration', 'candleTradeUnit', 'candleTradeDirection'])
    $(id).disabled = snapshot.busy || snapshot.running;
  $('candleTradeReconcile').disabled = snapshot.busy || !snapshot.state ||
    !['buying', 'unknown'].includes(snapshot.state.phase);
}
function config(automatic, direction) {
  const account = window.MFXDerivConnection.account();
  if (!account?.connected || !account.accountId || !account.currency) throw new Error('Connect an account and wait for its balance.');
  const symbol = window.SYMBOL;
  const stake = $('candleTradeStake').value;
  if (account.isVirtual === false && !window.confirm(
    (automatic ? 'Repeat ' : 'Place ') + (direction === 1 ? 'Rise' : 'Fall') + ' trades on REAL account ' +
      account.accountId + ', ' + symbol + ', stake ' + stake + ' ' + account.currency +
      (automatic ? ' until Stop is pressed? Later orders follow the chart market.' : '?'))) return null;
  return { stake, duration: $('candleTradeDuration').value, unit: $('candleTradeUnit').value, market: symbol,
    account: { accountId: account.accountId, isVirtual: account.isVirtual, currency: account.currency,
      generation: account.connectionGeneration } };
}
function report(error) {
  if (engine) render({ ...engine.snapshot(), message: error.message });
  else $('candleTradeStatus').textContent = error.message;
}
function button(id, action) {
  $(id).addEventListener('click', () => {
    if (!engine) return report(new Error('Trading panel is not ready.'));
    Promise.resolve().then(action).catch(report);
  });
}
button('candleTradeRise', () => { const settings = config(false, 1); if (settings) return engine.manual(1, settings); });
button('candleTradeFall', () => { const settings = config(false, -1); if (settings) return engine.manual(-1, settings); });
button('candleTradeStart', () => {
  const direction = Number($('candleTradeDirection').value), settings = config(true, direction);
  if (settings) return engine.start(direction, settings);
});
button('candleTradeStop', () => engine.stop());
button('candleTradeReconcile', () => {
  const id = $('candleTradeContractId').value.trim();
  if (window.confirm('Confirm that contract ' + id + ' is the uncertain purchase in your Deriv account history.')) return engine.reconcileId(id);
});

function updateAccountAndMarket() {
  const account = window.MFXDerivConnection.account();
  $('candleTradeMarket').textContent = 'Market: ' + (window.SYMBOL || '—');
  $('candleTradeAccount').textContent = account?.connected
    ? 'Account: ' + account.accountId + (account.isVirtual ? ' · Demo' : ' · Real') + ' · ' + (account.currency || 'waiting for balance')
    : 'Account: not connected';
}
window.addEventListener('mambafx:marketChanged', updateAccountAndMarket);

async function init() {
  const connection = window.MFXDerivConnection;
  const store = await openExecutionStore({ name: 'candle-chart-trading-v1' });
  const ownership = createExecutionOwnership({ name: 'candle-chart-trading-v1' });
  const broker = createCandleTradeBroker({ connection, authFetch: url => window.mfxAuthFetch(url),
    sessionKey: () => localStorage.getItem('mfx_session_token') });
  engine = createCandleTradeEngine({ broker, store, ownership, market: () => window.SYMBOL, onChange: render });
  await engine.restore();
  updateAccountAndMarket();
  setInterval(() => {
    updateAccountAndMarket();
    engine.pulse().catch(report);
  }, 2000);
}
init().catch(report);
