// Requires an isolated Chromium CDP endpoint and local preview; no real orders are sent.
import assert from 'node:assert/strict';
const cdp = process.env.MFX_CDP_URL || 'http://127.0.0.1:19352';
const preview = process.env.MFX_PREVIEW_URL || 'http://127.0.0.1:18871/';
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(preview).hostname))
  throw new Error('The panel fixture requires a local preview.');
const target = await (await fetch(`${cdp}/json/new?about:blank`, { method: 'PUT' })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let next = 0;
const pending = new Map();
ws.onmessage = event => {
  const message = JSON.parse(event.data), pair = pending.get(message.id);
  if (!pair) return;
  pending.delete(message.id);
  message.error ? pair[1](new Error(message.error.message)) : pair[0](message.result);
};
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++next;
  pending.set(id, [resolve, reject]);
  ws.send(JSON.stringify({ id, method, params }));
});
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}
async function waitFor(expression, description) {
  for (let i = 0; i < 80; i++) {
    if (await evaluate(expression)) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Timed out waiting for ' + description);
}
try {
  await send('Page.enable');
  await send('Page.navigate', { url: new URL('tests/smoke/candleTradeFixture.html', preview).href });
  await waitFor("document.getElementById('candleTradeStatus')?.textContent === 'Stopped.'", 'panel initialization');
  await evaluate("document.getElementById('candleTradeStart').click()");
  await waitFor("window.fixture.requests.filter(x => x.buy).length === 1", 'first buy');
  await waitFor("document.getElementById('candleTradeStatus').textContent.includes('open')", 'open contract');
  assert.equal(await evaluate("document.getElementById('candleTradeRecovery').hidden"), true);
  await new Promise(resolve => setTimeout(resolve, 2500));
  assert.equal(await evaluate("fixture.requests.filter(x => x.buy).length"), 1);
  const first = await evaluate("fixture.requests.find(x => x.proposal)");
  assert.deepEqual([first.contract_type, first.underlying_symbol, first.amount, first.duration, first.duration_unit],
    ['CALL', 'R_10', 1, 1, 'm']);
  await evaluate("fixture.settled.push(101)");
  await waitFor("fixture.requests.filter(x => x.buy).length === 2", 'next buy after settlement');
  await evaluate("document.getElementById('candleTradeStop').click(); fixture.settled.push(102)");
  await waitFor("document.getElementById('candleTradeStatus').textContent.includes('102 lost')", 'stopped contract settlement');
  await new Promise(resolve => setTimeout(resolve, 2500));
  assert.equal(await evaluate("fixture.requests.filter(x => x.buy).length"), 2);
  await evaluate("document.getElementById('candleTradeFall').click()");
  await waitFor("fixture.requests.filter(x => x.buy).length === 3", 'manual fall');
  assert.equal(await evaluate("fixture.requests.filter(x => x.proposal).at(-1).contract_type"), 'PUT');
  await evaluate("fixture.settled.push(103)");
  await waitFor("document.getElementById('candleTradeStatus').textContent.includes('103 lost')", 'manual contract settlement');
  await evaluate("localStorage.removeItem('mfx_session_token')");
  console.log('Chart trading panel passed mocked Deriv integration.');
} finally {
  await new Promise(resolve => {
    if (ws.readyState === WebSocket.CLOSED) return resolve();
    ws.onclose = resolve;
    ws.close();
  });
  await fetch(`${cdp}/json/close/${target.id}`);
}
