// Trade Signal page scans public market history and lists profile-based setups.
// Its analysis socket stays read-only; optional orders use the separate Trading Grid host bridge.
import { buildTradeSignal, PROFILE_LIST, ALL_GRANULARITIES, fmtPrice } from './tradeSignal.js?v=integrity1';
import { openTracked, updateTracked, progress, summarize, deduplicateOpenRecords, lifecycleMatchesPrediction } from './tradeSignalTracker.js?v=integrity2';
import { predictionHistoryStore } from './tradeSignalStorage.js?v=4';
import { createLifecycleRegistry } from './tradeSignalLifecycle.js?v=integrity4';
import { defaultLifecycleStore } from './tradeSignalLifecycleStore.js?v=integrity4';
import { createFunnel } from './tradeSignalProgress.js?v=fvg2';
import { fvgQuoteError } from './fvgQualification.js?v=fvg2';
import { claimInverseFvg } from './ifvgClaims.js?v=2';
import { tradeSignalDisplay } from './tradeSignalDisplay.js?v=1';
if (typeof window !== 'undefined') window.tsBotFvgQuoteError = fvgQuoteError;
if (typeof window !== 'undefined') window.tsBotClaimInverseFvg = claimInverseFvg;
const funnel = createFunnel();
if (typeof window !== 'undefined') window.__tsFunnel = funnel.data;
if (typeof window !== 'undefined') window.__tsFunnelBySymbol = funnel.bySymbol;
import { isVolatilityAbove100, nextSignalStake, signalDuration, signalPriceState, signalTradeKey, tradeBotLimitReached, validateTradeBotSettings } from './tradeSignalBot.js';

const TFS = [...new Set([60, ...ALL_GRANULARITIES])].sort((a, b) => a - b).map((g) => ({ g }));
const COUNT = 300, MARKET_TIMEOUT_MS = 12000, RESCAN_MS = 60000;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const results = new Map();     // symbol/profile -> { sig, at }
// Lifecycle state is persisted in IndexedDB. A failure is shown with its cause while the live in-memory state keeps working.
let lifecycleNotice = '';
const lifecycleRegistry = createLifecycleRegistry({ store: defaultLifecycleStore(), onPersistChange: (error) => {
  lifecycleNotice = error ? `lifecycle state not saved - ${error.name || 'Error'}: ${error.message} (live state kept in memory)` : '';
  render();
} });
let lifecycleLoadError = null;   // tracked-signal storage parse problems only
let running = false, endpointIdx = 0, symMap = {}, scanTimer = null, marketTimer = null;
// Phase 3: public candle/tick history comes from the shared read-only
// market-data service (window.MFXDerivMarketData); no private WebSocket.
const mdClient = () => (typeof window !== 'undefined' ? window.MFXDerivMarketData : null);
let mdConnected = false, mdStateBound = false;
let queue = [], cur = null, scanned = 0, total = 0, lastScanAt = null, reqSeq = 7100, status = 'idle';
const pendingExpiryTicks = new Map();
// Every signal produced is followed until its predicted window lapses, then marked correct (green tick) or wrong (red X).
const TRACK_KEY = 'mfx_ts_track_v1', TRACK_MAX = 300;
let tracked = [];
try { tracked = deduplicateOpenRecords(JSON.parse(localStorage.getItem(TRACK_KEY) || '[]').filter((r) => r && r.id && r.expiresAt)); } catch (error) { lifecycleLoadError = lifecycleLoadError || error; }
// Browser storage can be full from other data. Resolved records already live in IndexedDB Prediction History,
// so on quota failure retry with fewer of them, and finally with open records only, instead of failing the scan.
const saveTracked = () => {
  const open = tracked.filter((r) => r.state !== 'correct' && r.state !== 'wrong');
  const attempts = [tracked.slice(-TRACK_MAX), tracked.slice(-60), open.slice(-60), open.slice(-10)];
  let lastError = null;
  for (const rows of attempts) {
    try { localStorage.setItem(TRACK_KEY, JSON.stringify(rows)); return; } catch (error) { lastError = error; }
  }
  try { localStorage.removeItem(TRACK_KEY); } catch (_) {}
  status = 'browser storage full – open signals are tracked in memory only';
  console.warn('Trade Signal tracking could not be persisted:', lastError && lastError.message);
};
const nowSec = () => Math.floor(Date.now() / 1000);
// Resolved predictions use shared IndexedDB persistence; the legacy browser archive remains untouched until migration verification.
let archiveError = null;
function archive(recs) {
  if (!recs.length) return Promise.resolve();
  return predictionHistoryStore.add(recs).then(() => { archiveError = null; window.dispatchEvent(new Event('mfx-prediction-archived')); })
    .catch((error) => { archiveError = error; status = 'Prediction History storage error'; render(); });
}
predictionHistoryStore.migrateLegacy().then(() => archive(tracked.filter((r) => r.state === 'correct' || r.state === 'wrong'))).catch((error) => { archiveError = error; status = 'Prediction History storage error'; });
let uiTimer = null;
const pending = new Map();     // req_id -> request type and candle granularity
let tsBotAuto = false;
const tsBotSessions = { demo:{ pnl:0, losses:0, settled:new Set() }, real:{ pnl:0, losses:0, settled:new Set() } };
const tsBotSubmitted = new Set(), tsBotRejected = new Set();
let tsBotStatus = 'Automatic execution is off.';

const isActive = () => ['page-tradesignal', 'page-beastmode'].some((id) => { const p = $(id); return !!p && p.classList.contains('active'); });
const markets = () => (typeof MARKETS !== 'undefined' ? Object.keys(MARKETS) : []);
const labelOf = (s) => (typeof MARKETS !== 'undefined' && MARKETS[s]) || s;
// restore persisted setups here: labelOf must be initialised first
function restoreRows() {
for (const record of lifecycleRegistry.list()) {
  const profile = PROFILE_LIST.find((item) => item.id === record.key?.split('|').slice(-1)[0]);
  const symbol = record.key?.slice(0, record.key.lastIndexOf('|'));
  if (!profile || !symbol || results.has(record.key)) continue;
  results.set(record.key, { sig: { symbol, label: labelOf(symbol), profile: profile.id, profileName: record.profileName || profile.name, holdSec: record.holdSec || profile.holdSec, holdLabel: record.holdLabel || profile.holdLabel, entryG: record.entryG || profile.tfs.entry.g, confirmedAt: record.confirmedAt ?? null, dir: record.direction || 0, status: record.state === 'Signal Active' ? 'signal' : ['Watching', 'Approaching Location', 'Trigger Detected'].includes(record.state) ? 'watching' : 'none', action: record.action, headline: record.headline || `${labelOf(symbol)}: ${record.state}`, reason: record.reason || '', waitingCondition: record.waitingCondition || '', nearestLevel: record.nearestLevel, bias: record.bias || { balance: record.overallBalance || 0 }, entry: record.entry || null, overallBalance: record.overallBalance, familyValues: record.familyValues || [], primaryModel: record.primaryModel, secondaryModels: record.secondaryModels || [], inducementEvents: record.inducementEvents || [], evidenceSnapshot: record.evidenceSnapshot || [], target: record.target, invalidation: record.invalidation, lifecycleState: record.state, lifecycleHistory: record.lifecycleHistory || [] }, at: record.updatedAt || Date.now() });
}
}
// Nothing scans before the stored lifecycle has been read, so a live scan can never be overwritten by older stored state.
const lifecycleReady = lifecycleRegistry.init()
  .then(() => { restoreRows(); render(); })
  .catch((error) => {
    lifecycleNotice = `lifecycle state could not be loaded from IndexedDB - ${error.name || 'Error'}: ${error.message} (live scans continue, nothing is saved)`;
    try { lifecycleRegistry.load(); restoreRows(); } catch (_) { /* no readable legacy state either */ }
    render();
  });

// Phase 3: send a read-only request through the shared service and route the
// response to the same handlers the old socket's onmessage used.
function mdRequest(request, kind) {
  const md = mdClient();
  if (!md || !mdConnected) {
    if (kind === 'candles' && pending.has(request.req_id)) onCandles(request.req_id, null);
    else if (kind === 'expiry' && pendingExpiryTicks.has(request.req_id)) onExpiryTicks(request.req_id, null);
    else if (kind === 'spot' && pending.has(request.req_id)) onCandles(request.req_id, null);
    return;
  }
  md.request(request).then((r) => {
    const m = r && r.msg;
    if (!r || !r.ok || !m) {
      if (pending.has(request.req_id)) onCandles(request.req_id, null);
      if (pendingExpiryTicks.has(request.req_id)) onExpiryTicks(request.req_id, null);
      return;
    }
    if (m.error) {
      if (pending.has(request.req_id)) onCandles(request.req_id, null);
      if (pendingExpiryTicks.has(request.req_id)) onExpiryTicks(request.req_id, null);
      return;
    }
    if (m.msg_type === 'candles' && Array.isArray(m.candles) && pending.has(request.req_id)) onCandles(request.req_id, m.candles);
    if (m.msg_type === 'history' && pending.has(request.req_id)) onCandles(request.req_id, m.history || null);
    if (m.msg_type === 'history' && pendingExpiryTicks.has(request.req_id)) onExpiryTicks(request.req_id, m.history || null);
  }).catch(() => {
    if (pending.has(request.req_id)) onCandles(request.req_id, null);
    if (pendingExpiryTicks.has(request.req_id)) onExpiryTicks(request.req_id, null);
  });
}

function connect() {
  const md = mdClient();
  if (!md) { status = 'shared market-data service unavailable'; render(); return; }
  status = 'connecting';
  md.ensureReady().then(() => {
    mdConnected = true;
    if (!mdStateBound && md.service && typeof md.service.on === 'function') {
      mdStateBound = true;
      md.service.on('state', (st) => { mdConnected = (st === 'CONNECTED'); if (st === 'CONNECTED' && running && !mdConnected) connect(); });
    }
    md.getActiveSymbols().then((list) => onSymbols({ active_symbols: list || [] })).catch(() => { status = 'no symbols'; render(); });
  }).catch(() => { mdConnected = false; status = 'connecting'; if (running) retry(); });
}
function retry() { clearTimeout(scanTimer); scanTimer = setTimeout(() => { if (running && !mdConnected) connect(); }, 3000); }

function onSymbols(m) {
  const list = m.active_symbols || [];
  symMap = {};
  for (const k of markets()) {
    let d = null;
    try { d = typeof _findDiscoveredSymbol === 'function' ? _findDiscoveredSymbol(list, k) : null; } catch (_) {}
    symMap[k] = d ? (d.underlying_symbol || d.symbol || k) : k;
  }
  scan();
}

const scanStats = [];
if (typeof window !== 'undefined') window.__tsScanStats = scanStats;
let scanProfiles = null, scanMeta = null, fullPending = false;
const closePending = new Set();
function startScan(profiles) {
  if (!running || !mdConnected) return;
  if (status === 'scanning') { if (profiles) profiles.forEach((id) => closePending.add(id)); else fullPending = true; return; }
  requestExpiredTicks();
  scanProfiles = profiles || null;
  scanMeta = { kind: profiles ? 'candle-close' : 'full', profiles: scanProfiles, startedAt: Date.now(), timedOut: [], errors: [] };
  queue = markets().slice(); total = queue.length; scanned = 0; status = 'scanning';
  next();
}
function scan() { startScan(null); }
function runCloseScan() {
  const ids = new Set(closePending); closePending.clear();
  if (ids.size) startScan(ids);
}
// Rescan a profile as soon as its entry-timeframe candle closes, instead of waiting up to a minute for the cycle.
const lastBucket = {};
let closeDueAt = 0;
function checkCandleClose(t) {
  if (!running || !mdConnected) return;
  for (const profile of PROFILE_LIST) {
    const g = profile.tfs.entry.g, bucket = Math.floor(t / g);
    if (lastBucket[profile.id] == null) { lastBucket[profile.id] = bucket; continue; }
    if (bucket !== lastBucket[profile.id] && t - bucket * g >= 2) { lastBucket[profile.id] = bucket; closePending.add(profile.id); }
  }
  if (closePending.size && status === 'idle') runCloseScan();
}
function next() {
  clearTimeout(marketTimer); pending.clear();
  if (!running) return;
  const sym = queue.shift();
  if (!sym) {
    status = 'idle'; render();
    if (scanMeta) {
      const entry = { kind: scanMeta.kind, profiles: scanMeta.profiles ? [...scanMeta.profiles] : 'all', startedAt: scanMeta.startedAt, durationMs: Date.now() - scanMeta.startedAt, markets: total, timedOut: scanMeta.timedOut, errors: scanMeta.errors };
      scanStats.push(entry); if (scanStats.length > 200) scanStats.shift(); scanMeta = null;
    }
    if (scanProfiles) {
      scanProfiles = null;
      if (closePending.size) runCloseScan();
      else if (fullPending) { fullPending = false; scan(); }
      return;
    }
    lastScanAt = Date.now(); clearTimeout(scanTimer); fullPending = false;
    scanTimer = setTimeout(() => { if (isActive()) scan(); else stop(); }, RESCAN_MS);
    if (closePending.size) runCloseScan();
    return;
  }
  const monitorOpen = tracked.some((r) => r.symbol === sym && r.state === 'open');
  const needed = scanProfiles ? new Set([...scanProfiles].flatMap((id) => { const p = PROFILE_LIST.find((x) => x.id === id); return p ? [p.tfs.entry.g, p.tfs.bias.g, ...p.tfs.htf.map((h) => h.g)] : []; })) : null;
  const scanTfs = TFS.filter((tf) => (tf.g !== 60 || monitorOpen) && (!needed || needed.has(tf.g) || tf.g === 60));
  cur = { sym, candles: {}, tick: null, got: 0, want: scanTfs.length + 1, startedAt: Date.now() };
  for (const tf of scanTfs) {
    const id = ++reqSeq; pending.set(id, { type: 'candles', g: tf.g });
    mdRequest({ ticks_history: symMap[sym] || sym, end: 'latest', count: tf.g === 60 ? 360 : COUNT, style: 'candles', granularity: tf.g, req_id: id }, 'candles');
  }
  const spotId = ++reqSeq; pending.set(spotId, { type: 'spot' });
  mdRequest({ ticks_history: symMap[sym] || sym, end: 'latest', count: 1, style: 'ticks', req_id: spotId }, 'spot');
  marketTimer = setTimeout(finishMarket, MARKET_TIMEOUT_MS);
  render();
}
function onCandles(id, candles) {
  const req = pending.get(id); pending.delete(id);
  if (!cur || !req) return;
  if (req.type === 'spot') {
    const times = candles && candles.times, prices = candles && candles.prices;
    if (Array.isArray(times) && times.length && Array.isArray(prices) && prices.length) cur.tick = { epoch: +times[times.length - 1], quote: +prices[prices.length - 1] };
  } else if (candles) cur.candles[req.g] = candles.map((c) => ({ epoch: +c.epoch, open: +c.open, high: +c.high, low: +c.low, close: +c.close }));
  if (++cur.got >= cur.want) finishMarket();
}
function finishMarket() {
  clearTimeout(marketTimer);
  if (!cur) return;
  const { sym, candles, tick } = cur;
  if (scanMeta && cur.got < cur.want) scanMeta.timedOut.push({ symbol: sym, got: cur.got, want: cur.want, afterMs: Date.now() - cur.startedAt });
  cur = null;
  const scanTime = nowSec();
  for (const profile of PROFILE_LIST) {
    if (scanProfiles && !scanProfiles.has(profile.id)) continue;
    let sig;
    try { sig = buildTradeSignal({ symbol: sym, label: labelOf(sym), candles, profile, nowSec: scanTime }); }
    catch (e) { if (scanMeta) scanMeta.errors.push({ symbol: sym, profile: profile.id, message: e.message }); sig = { symbol: sym, label: labelOf(sym), profile: profile.id, profileName: profile.name, status: 'insufficient', dir: 0, reason: 'analysis error: ' + e.message, headline: labelOf(sym) + ': analysis error' }; }
    if (tick && Number.isFinite(tick.quote) && tick.quote > 0) { sig.price = tick.quote; sig.entryAt = tick.epoch; sig.detectedAt = scanTime; }
    updateLifecycle(sig, profile, scanTime);
    funnel.record(profile.id, sig.modelProgress, sym);
    results.set(sym + '|' + profile.id, { sig, at: Date.now() });
    if (tsBotAuto && sig.status === 'signal') tsBotSubmit(sig, 'ts-auto');
    track(sym, sig, candles[60] || []);
  }
  scanned++; render(); next();
}

function updateLifecycle(sig, profile, at) {
  try { lifecycleRegistry.update(sig, profile, at); }
  catch (error) {
    lifecycleNotice = `lifecycle state not saved - ${error.name || 'Error'}: ${error.message} (live state kept in memory)`;
    if (!sig.lifecycleState) sig.lifecycleState = sig.status === 'signal' ? 'Signal Active' : sig.dir ? 'Watching' : 'No Setup';
  }
}

function archiveResolved(record, at) {
  try {
    const key = `${record.symbol}|${record.profile || 'intraday'}`;
    const current = lifecycleRegistry.get(key);
    if (!lifecycleMatchesPrediction(current, record)) {
      lifecycleNotice = `resolved prediction ${record.id} could not be matched to the lifecycle identity; reconciliation is required`;
    } else {
      const lifecycle = lifecycleRegistry.close(key, record.resolvedAt || at);
      if (lifecycle) { record.lifecycleState = lifecycle.state; record.lifecycleHistory = lifecycle.lifecycleHistory; }
    }
  } catch (error) { status = 'lifecycle storage error: ' + error.message; }
  return archive([record]);
}

function track(sym, sig, resolutionCandles) {
  const t = nowSec();
  const pid = sig.profile || 'intraday', mine = (r) => r.symbol === sym && (r.profile || 'intraday') === pid && r.state === 'open';
  let open = tracked.find(mine);
  if (open) {
    updateTracked(open, { candles: resolutionCandles, nowSec: t });
    if (open.state !== 'open') archiveResolved(open, t);
  }
  const lifecycle = lifecycleRegistry.get(sym + '|' + pid);
  if (!tracked.some(mine) && (!lifecycle || lifecycle.state === 'Signal Active')) {
    const entryAt = Number.isFinite(sig.entryAt) ? sig.entryAt : Number.isFinite(sig.detectedAt) ? sig.detectedAt : t;
    const rec = openTracked(sig, entryAt);
    if (rec) tracked.push(rec);
  }
  try { saveTracked(); } catch (_) {}
}
function requestExpiredTicks() {
  if (!mdConnected) return;
  const t = nowSec();
  for (const rec of tracked) {
    if (rec.state !== 'open' || t < rec.expiresAt || (rec._tickRequestedAt && t - rec._tickRequestedAt < 30)) continue;
    const id = ++reqSeq; pendingExpiryTicks.set(id, rec.id); rec._tickRequestedAt = t;
    mdRequest({ ticks_history: symMap[rec.symbol] || rec.symbol, start: rec.expiresAt - 30, end: rec.expiresAt, count: 1000, style: 'ticks', req_id: id }, 'expiry');
  }
}
function onExpiryTicks(id, history) {
  const recordId = pendingExpiryTicks.get(id); pendingExpiryTicks.delete(id);
  const rec = tracked.find((r) => r.id === recordId && r.state === 'open'); if (!rec) return;
  const times = history && history.times, prices = history && history.prices;
  const ticks = Array.isArray(times) && Array.isArray(prices) ? times.map((epoch, i) => ({ epoch: +epoch, quote: +prices[i] })).filter((tick) => Number.isFinite(tick.epoch) && Number.isFinite(tick.quote)) : [];
  updateTracked(rec, { ticks, nowSec: nowSec() });
  if (rec.state !== 'open') archiveResolved(rec, nowSec());
  saveTracked(); render();
}

function trackedHtml() {
  const t = nowSec();
  const open = tracked.filter((r) => r.state === 'open').sort((a, b) => a.expiresAt - b.expiresAt);
  const done = tracked.filter((r) => r.state !== 'open').sort((a, b) => (b.resolvedAt || 0) - (a.resolvedAt || 0)).slice(0, 40);
  const s = summarize(tracked);
  const fmtLeft = (sec) => { sec = Math.max(0, sec); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); };
  const line = (r) => {
    const endRule = (x) => x.rule === 'end' || (x.rule === 'hold' && x.hit !== 'wrong');
    const buy = r.dir === 1, cls = r.state === 'correct' ? 'ts-ok' : r.state === 'wrong' ? 'ts-bad' : '';
    const mark = r.state === 'correct' ? '<span class="ts-res ok" title="Correct">&#10003;</span>' : r.state === 'wrong' ? '<span class="ts-res bad" title="Wrong">&#10007;</span>' : `<span class="ts-res run" title="Running">${fmtLeft(r.expiresAt - t)}</span>`;
    const priceState = r.state === 'open' && endRule(r) ? signalPriceState(r.dir, r.entry, r.last) : null;
    const liveEntryState = priceState
      ? `<span class="${priceState.className}">currently ${priceState.position} entry</span> · ${priceState.favorable ? 'favorable to signal' : 'not favorable yet'}; only the end of the period counts`
      : null;
    let legacyWhy;
    if (endRule(r)) {
      if (r.state === 'open') {
        const favorable = (r.last - r.entry) * r.dir > 0;
        legacyWhy = favorable
          ? 'currently ' + (r.dir === 1 ? 'above' : 'below') + ' the entry; only the end of the period counts'
          : 'currently not ' + (r.dir === 1 ? 'above' : 'below') + ' the entry; only the end of the period counts';
      } else {
        legacyWhy = r.state === 'correct' ? 'ended ' + (r.dir === 1 ? 'above' : 'below') + ' the entry'
          : 'ended ' + (r.dir === 1 ? 'at or below' : 'at or above') + ' the entry';
      }
      if (r.targetHit) legacyWhy += ', target touched (reference only)';
    } else if (r.hit === 'exit') legacyWhy = 'exited early: ' + esc(r.exitReason || 'opposing reversal');
    else if (r.hit === 'correct') legacyWhy = 'target reached first';
    else if (r.hit === 'wrong') legacyWhy = 'invalidation reached first';
    else legacyWhy = r.state === 'correct' ? 'lapsed, price moved with the signal' : 'lapsed, price moved against the signal';
    const why = liveEntryState || legacyWhy;
    return `<div class="ts-trk ${cls}" data-sym="${esc(r.symbol)}" data-track="${esc(r.id)}" role="button" tabindex="0" title="Open ${esc(r.label)} in Candle Charts">
      ${mark}<span class="ts-main"><b>${esc(r.label)} · ${esc(r.action)} @ ${fmtPrice(r.entry)} <em class="ts-prof">${esc(r.profileName || 'Intraday')} · hold ${esc(r.holdLabel || '30 min')}</em></b>
      <span class="ts-sub">${r.trigger ? 'trigger: ' + esc(r.trigger) + ' · ' : ''}${r.target != null ? 'target ' + fmtPrice(r.target) : 'no target'} · invalidation ${r.invalidation != null ? fmtPrice(r.invalidation) : '—'} · last ${fmtPrice(r.last)} · ${why} · ${new Date(r.openedAt * 1000).toLocaleTimeString()}</span>
      ${r.state === 'open' ? `<span class="ts-bar"><i data-id="${esc(r.id)}" style="width:${(progress(r, t) * 100).toFixed(1)}%"></i></span>` : ''}</span></div>`;
  };
  if (!tracked.length) return '';
  return `<div class="ts-h">Signal results — ${s.open} running · ${s.correct} &#10003; · ${s.wrong} &#10007;${s.hitRate != null ? ' · ' + (s.hitRate * 100).toFixed(0) + '% (n=' + s.resolved + ', not a validated edge)' : ''}</div>`
    + open.map(line).join('') + done.map(line).join('');
}
function tickUi() {
  if (!isActive()) return;
  const t = nowSec(); let expired = false;
  for (const r of tracked) if (r.state === 'open' && t >= r.expiresAt + 1 && !r._late) { expired = true; }
  document.querySelectorAll('#tsList .ts-bar i').forEach((i) => { const r = tracked.find((x) => x.id === i.dataset.id); if (r) i.style.width = (progress(r, t) * 100).toFixed(1) + '%'; });
  document.querySelectorAll('#tsList .ts-res.run').forEach((el) => { const row = el.closest('.ts-trk'); const r = tracked.find((x) => x.id === (row.querySelector('i') || {}).dataset?.id); if (r) { const s = Math.max(0, r.expiresAt - t); el.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); } });
  // a lapsed record is resolved by the next scan (needs the candles); trigger one promptly
  if (expired && status === 'idle' && mdConnected) scan();
  checkCandleClose(t);
}

function row(sig) {
  const display = tradeSignalDisplay(sig);
  const indicator = (label, state, detail) => `<div class="ts-layer"><div><b>${esc(label)}</b><span class="ts-state ${state === 'PASSED' ? 'good' : state === 'PENDING' ? 'pending' : 'neutral'}">${esc(state)}</span></div><span>${esc(detail)}</span></div>`;
  const modelSteps = [
    display.confirmed.length ? `${sig.primaryModel ? 'Model confirmation events' : 'Diagnostic sequence events'}: ${display.confirmed.join(' → ')}` : 'No confirmed sequence events reported',
    display.remaining.length ? `Remaining diagnostic steps: ${display.remaining.join(' → ')}` : '',
  ].filter(Boolean).join(' · ');
  const extra = [
    `Nearest level: ${Number.isFinite(sig.nearestLevel) ? fmtPrice(sig.nearestLevel) : 'not reported'}`,
    `Target: ${Number.isFinite(sig.target?.price) ? fmtPrice(sig.target.price) : 'not reported'}`,
    `Invalidation: ${Number.isFinite(sig.invalidation?.price) ? fmtPrice(sig.invalidation.price) : 'not reported'}`,
    `Hold: ${sig.holdLabel || 'not reported'}`,
    sig.trigger ? `Trigger: ${sig.trigger.kind}: ${sig.trigger.label}` : '',
  ].filter(Boolean).join(' · ');
  const familyText = (sig.familyValues || []).filter((f) => Number.isFinite(f.value)).map((f) => `${f.family} ${f.value >= 0 ? '+' : ''}${f.value.toFixed(2)}`).join(' | ');
  const tradeKey = signalTradeKey(sig);
  const blocked = isVolatilityAbove100(sig.symbol, sig.label);
  const tradeButton = sig.status === 'signal' && tradeKey
    ? `<button type="button" class="ts-trade-btn" data-ts-trade-key="${esc(tradeKey)}" ${blocked || (tsBotSubmitted.has(tradeKey) && !tsBotRejected.has(tradeKey)) ? 'disabled' : ''}>${blocked ? 'Disabled: >100' : tsBotRejected.has(tradeKey) ? 'Retry manually' : tsBotSubmitted.has(tradeKey) ? 'Order submitted' : 'Trade this signal'}</button>`
    : '';
  return `<div class="ts-row ts-card ${display.tone}" data-sym="${esc(sig.symbol)}" data-key="${esc(sig.symbol + '|' + sig.profile)}" role="button" tabindex="0" title="Open ${esc(sig.label)} in Candle Charts with the stored evidence highlighted">
    <div class="ts-card-head"><div><b>${esc(sig.label)}</b> <em class="ts-prof">${esc(sig.profileName || sig.profile || '')}</em>
      <div class="ts-card-bias">${esc(display.biasText)} · evidence balance ${display.balance == null ? 'unavailable' : display.balance.toFixed(2)} <span>(not a probability)</span></div></div>
      <span class="ts-overall ${display.tone}">${esc(display.overall)}</span></div>
    <div class="ts-layer-grid">
      ${indicator('1 · Directional Bias', display.biasStatus, display.biasText)}
      ${indicator('2 · Location Gate', display.locationStatus, `${display.locationText} — ${display.locationDetail}`)}
      ${indicator('3 · Entry Confirmation', display.entryStatus, display.entryStatus === 'PASSED' ? 'Ordered entry model confirmed' : display.entryStatus === 'PENDING' ? 'Waiting for ordered entry confirmation' : 'Not evaluated or not retained')}
    </div>
    <div class="ts-card-model"><b>${esc(display.modelName)}</b> · ${esc(display.sequenceStatus)}<br><span>${esc(modelSteps)}</span></div>
    <div class="ts-card-reason"><b>Reason:</b> ${esc(display.reason)}</div>
    <details class="ts-card-details"><summary>Additional evidence</summary><span>${esc(extra)}</span>${familyText ? `<br><span>Families: ${esc(familyText)} (heuristic, provisional)</span>` : ''}</details>
    <div class="ts-card-footer"><span>Lifecycle: ${esc(display.lifecycle)} · Setup: ${display.overall === 'QUALIFIED - ENTRY CONFIRMED' ? 'qualified' : 'not confirmed'} · Entry authorization: ${esc(display.authorization)}</span><span class="ts-go">Open charts</span></div>
    ${tradeButton}</div>`;
}

function tsBotSettings() {
  return {
    accountType: $('tsBotAccount')?.value || 'demo',
    baseStake: Number($('tsBotStake')?.value),
    progression: $('tsBotProgression')?.value || 'flat',
    multiplier: Number($('tsBotMultiplier')?.value),
    takeProfit: Number($('tsBotTakeProfit')?.value),
    stopLoss: Number($('tsBotStopLoss')?.value),
  };
}
function tsBotSession(accountType = tsBotSettings().accountType) {
  return tsBotSessions[accountType] || tsBotSessions.demo;
}
function tsBotConnectionError(accountType) {
  const host = window.__ldpeHost;
  if (!host || !host.gridAuthed) return 'Connect and authorize the selected account on the Trading Grid first.';
  if (host.gridIsVirtual !== (accountType === 'demo')) return 'The connected Trading Grid account does not match the selected account.';
  return null;
}
function tsBotUpdateUi() {
  const settings = tsBotSettings();
  const session = tsBotSession(settings.accountType);
  const next = nextSignalStake({ baseStake: settings.baseStake, multiplier: settings.multiplier, progression: settings.progression, consecutiveLosses: session.losses });
  const currency = window.__ldpeHost?.gridCurrency || '';
  const stats = $('tsBotStats');
  if (stats) stats.textContent = `${tsBotAuto ? 'Auto ON' : 'Auto off'} · settled P/L ${session.pnl >= 0 ? '+' : ''}${session.pnl.toFixed(2)} ${currency} · loss streak ${session.losses} · next stake ${next == null ? '—' : next.toFixed(2)} ${currency}`;
  const statusEl = $('tsBotStatus');
  if (statusEl) statusEl.textContent = tsBotStatus;
  const start = $('tsBotStart'), stop = $('tsBotStop');
  if (start) start.disabled = tsBotAuto;
  if (stop) stop.disabled = !tsBotAuto;
}
function tsBotSetStatus(message) {
  tsBotStatus = message;
  tsBotUpdateUi();
}
function tsBotSubmit(signal, source) {
  const executionBlock = typeof window.tsBotExecutionBlockReason === 'function'
    ? window.tsBotExecutionBlockReason() : 'Trade Signal execution eligibility is unavailable.';
  if (executionBlock) return { ok:false, error:executionBlock };
  const key = signalTradeKey(signal);
  if (!key) return { ok:false, error:'Signal confirmation identity is unavailable.' };
  if (tsBotSubmitted.has(key)) {
    if (source !== 'ts-manual' || !tsBotRejected.has(key)) return { ok:false, error:'This confirmed signal has already been submitted.' };
    tsBotSubmitted.delete(key);
    tsBotRejected.delete(key);
  }
  if (isVolatilityAbove100(signal.symbol, signal.label)) return { ok:false, error:'Volatility indices above 100 are disabled.' };
  const settings = tsBotSettings();
  const error = validateTradeBotSettings(settings, source === 'ts-auto');
  if (error) {
    if (source === 'ts-auto') tsBotAuto = false;
    return { ok:false, error };
  }
  const connectionError = tsBotConnectionError(settings.accountType);
  if (connectionError) {
    if (source === 'ts-auto') tsBotAuto = false;
    return { ok:false, error:connectionError };
  }
  if (source === 'ts-manual' && settings.accountType === 'real' &&
      !window.confirm(`Place a REAL ${signal.dir === 1 ? 'RISE' : 'FALL'} trade on ${signal.label}? This order uses live money.`)) {
    return { ok:false, error:'Manual real-money order cancelled.' };
  }
  const session = tsBotSession(settings.accountType);
  const hasRiskLimits = Number.isFinite(settings.takeProfit) && settings.takeProfit > 0 &&
    Number.isFinite(settings.stopLoss) && settings.stopLoss > 0;
  if (hasRiskLimits && tradeBotLimitReached(session.pnl, settings.takeProfit, settings.stopLoss)) {
    if (source === 'ts-auto') tsBotAuto = false;
    return { ok:false, error:'Take-profit or stop-loss has been reached; new entries are blocked.' };
  }
  const duration = signalDuration(signal);
  if (!duration) return { ok:false, error:'Signal hold duration is unavailable.' };
  const stake = nextSignalStake({
    baseStake:settings.baseStake, multiplier:settings.multiplier,
    progression:settings.progression, consecutiveLosses:session.losses,
  });
  if (stake == null) return { ok:false, error:'Could not calculate a finite stake from the current progression.' };
  const submit = window.tsBotPlaceTrade;
  if (typeof submit !== 'function') return { ok:false, error:'Trade execution bridge is not ready.' };
  const result = submit({ ...signal, ...duration }, source, stake, settings.accountType, key);
  if (!result?.ok) return result || { ok:false, error:'Trade was not submitted.' };
  tsBotSubmitted.add(key);
  tsBotSetStatus(`${source === 'ts-auto' ? 'Automatic' : 'Manual'} ${signal.dir === 1 ? 'RISE' : 'FALL'} submitted: ${signal.label} · ${signal.profileName} · ${duration.duration}${duration.durationUnit} · stake ${stake.toFixed(2)} ${window.__ldpeHost?.gridCurrency || ''}.`);
  render();
  return { ok:true };
}
function tsBotStart() {
  const executionBlock = typeof window.tsBotExecutionBlockReason === 'function'
    ? window.tsBotExecutionBlockReason() : 'Trade Signal execution eligibility is unavailable.';
  if (executionBlock) { tsBotSetStatus(executionBlock); return; }
  const settings = tsBotSettings();
  const error = validateTradeBotSettings(settings, true);
  if (error) { tsBotSetStatus(error); return; }
  const connectionError = tsBotConnectionError(settings.accountType);
  if (connectionError) { tsBotSetStatus(connectionError); return; }
  if (settings.accountType === 'real' &&
      !window.confirm('Start automatic trading on your REAL account? Every currently displayed eligible signal and each new eligible signal can place a live-money contract.')) return;
  if (tradeBotLimitReached(tsBotSession(settings.accountType).pnl, settings.takeProfit, settings.stopLoss)) {
    tsBotSetStatus('Automatic execution cannot start because the configured take-profit or stop-loss is already reached.');
    return;
  }
  tsBotAuto = true;
  tsBotSetStatus('Automatic trading is armed. Submitting each currently displayed eligible signal; new eligible signals will also be submitted.');
  [...results.values()].map(({ sig }) => sig).filter((sig) => sig.status === 'signal').forEach((sig) => {
    const result = tsBotSubmit(sig, 'ts-auto');
    if (!result.ok && !tsBotSubmitted.has(signalTradeKey(sig))) tsBotStatus = result.error;
  });
  render();
  tsBotUpdateUi();
}
function tsBotStop() {
  tsBotAuto = false;
  tsBotSetStatus('Automatic execution stopped. Already-open contracts will continue until their configured expiry.');
}
async function tsBotConnect() {
  const connect = window.tsBotConnectAccount;
  if (typeof connect !== 'function') { tsBotSetStatus('Trading Grid account bridge is not ready.'); return; }
  const type = tsBotSettings().accountType;
  tsBotSetStatus(`Connecting to selected ${type} account…`);
  const result = await connect(type);
  tsBotSetStatus(result.ok ? `Connected to ${type} account ${result.accountId}.` : result.error);
}
function render() {
  const el = $('tsList'); if (!el) return;
  const all = [...results.values()].map((r) => r.sig);
  if (lifecycleLoadError) status = 'tracked-signal storage error';
  if (archiveError) status = 'Prediction History storage error';
  const live = all.filter((s) => s.status === 'signal').sort((a, b) => Math.abs(b.bias.balance) - Math.abs(a.bias.balance));
  const watch = all.filter((s) => s.status === 'watching').sort((a, b) => Math.abs(b.bias.balance) - Math.abs(a.bias.balance));
  const wait = all.filter((s) => s.status === 'wait');
  const rest = all.filter((s) => !['signal', 'watching', 'wait'].includes(s.status));
  const bar = $('tsStatus');
  if (bar) bar.textContent = `${status === 'scanning' ? `scanning ${scanned}/${total}…` : status}${lastScanAt ? ' · last full scan ' + new Date(lastScanAt).toLocaleTimeString() : ''} · ${live.length} entry signal(s) · ${watch.length} watching for a trigger · ${wait.length} opposed${lifecycleNotice ? ' · ⚠ ' + lifecycleNotice : ''}`;
  el.innerHTML = trackedHtml() + (live.length ? live.map(row).join('') : `<div class="ts-empty">${status === 'scanning' && !all.length ? 'Scanning markets…' : 'No market has an entry trigger right now.'}</div>`)
    + (watch.length ? `<div class="ts-h">Watching markets</div>` + watch.map(row).join('') : '')
    + (wait.length ? `<div class="ts-h">Opposed (bias lean, entry timeframe against it)</div>` + wait.map(row).join('') : '')
    + (rest.length ? `<div class="ts-h">Other market statuses (${rest.length})</div>${rest.map(row).join('')}` : '');
  tsBotUpdateUi();
}

export function tsStart() {
  if (lifecycleLoadError) status = 'tracked-signal storage error: ' + lifecycleLoadError.message;
  if (running) { render(); return; }
  running = true; status = 'connecting'; render();
  clearInterval(uiTimer); uiTimer = setInterval(tickUi, 1000);
  lifecycleReady.then(() => { if (!running) return; if (!mdConnected) connect(); else scan(); });
}
export function tsStop() {
  running = false; clearTimeout(scanTimer); clearTimeout(marketTimer); clearInterval(uiTimer);
  status = 'idle';
}
export function tsRescan() { if (running && mdConnected && status !== 'scanning') scan(); else if (!running) tsStart(); }

/** Open Candle Charts on the market with the blue evidence highlight on. */
export function tsOpen(sym, key, trackId = null) {
  const trackedRecord = trackId ? tracked.find((record) => record.id === trackId && record.symbol === sym) : key ? null : tracked.filter((record) => record.symbol === sym).sort((a, b) => b.openedAt - a.openedAt)[0];
  const r = trackedRecord ? { sig: { symbol: sym, label: trackedRecord.label, headline: trackedRecord.headline, profile: trackedRecord.profile,
    entryG: trackedRecord.entryG, evidenceSnapshot: trackedRecord.evidenceSnapshot, entry: trackedRecord.entryEvidence, primaryModel: trackedRecord.primaryModel,
    secondaryModels: trackedRecord.secondaryModels, inducementEvents: trackedRecord.inducementEvents, lifecycleHistory: trackedRecord.lifecycleHistory } }
    : results.get(key) || [...results.entries()].find(([k]) => k.startsWith(sym + '|') && results.get(k).sig.status === 'signal')?.[1] || [...results.entries()].find(([k]) => k.startsWith(sym + '|'))?.[1];
  window.__tsFocus = { symbol: sym, headline: r ? r.sig.headline : sym, profile: r?.sig.profile, evidenceSnapshot: r?.sig.evidenceSnapshot || [], entryG: r?.sig.entryG, entryEvidence: r?.sig.entry ? { sufficient: true, verdict: r.sig.entry.verdict, balance: r.sig.entry.balance } : null, primaryModel: r?.sig.primaryModel || null, secondaryModels: r?.sig.secondaryModels || [], inducementEvents: r?.sig.inducementEvents || [], lifecycleHistory: r?.sig.lifecycleHistory || [] };
  const chip = $('pa-evid');
  if (chip && !chip.checked) { chip.checked = true; chip.dispatchEvent(new Event('change')); }
  if (typeof window.mfxSwitchMarket === 'function') window.mfxSwitchMarket(sym);
  showPage('candles');
  if (typeof window.mfxTfFocusRefresh === 'function') window.mfxTfFocusRefresh();
}

document.addEventListener('click', (e) => {
  const tradeButton = e.target.closest && e.target.closest('#tsList [data-ts-trade-key]');
  if (tradeButton) {
    e.preventDefault(); e.stopPropagation();
    const signal = [...results.values()].map(({ sig }) => sig).find((item) => signalTradeKey(item) === tradeButton.dataset.tsTradeKey);
    if (!signal) { tsBotSetStatus('That signal is no longer active. Rescan before trading.'); return; }
    const result = tsBotSubmit(signal, 'ts-manual');
    if (!result.ok) tsBotSetStatus(result.error);
    return;
  }
  if (e.target.closest && e.target.closest('#tsList .ts-card-details')) return;
  const r = e.target.closest && e.target.closest('#tsList .ts-row, #tsList .ts-trk'); if (r) tsOpen(r.dataset.sym, r.dataset.key, r.dataset.track);
  if (e.target && e.target.id === 'tsRescan') tsRescan();
  if (e.target && e.target.id === 'tsBotStart') tsBotStart();
  if (e.target && e.target.id === 'tsBotStop') tsBotStop();
  if (e.target && e.target.id === 'tsBotConnect') tsBotConnect();
});
document.addEventListener('change', (e) => {
  const ids = ['tsBotAccount', 'tsBotStake', 'tsBotProgression', 'tsBotMultiplier', 'tsBotTakeProfit', 'tsBotStopLoss'];
  if (!e.target || !ids.includes(e.target.id)) return;
  if (tsBotAuto) tsBotStop();
  else tsBotUpdateUi();
});
window.addEventListener('mambafx:tradeClosed', (event) => {
  const trade = event.detail || {};
  if (!['ts-manual', 'ts-auto'].includes(trade.source)) return;
  const accountType = trade.isVirtual === true ? 'demo' : trade.isVirtual === false ? 'real' : tsBotSettings().accountType;
  const session = tsBotSession(accountType);
  if (session.settled.has(String(trade.id))) return;
  const pnl = Number(trade.pnl);
  if (!Number.isFinite(pnl)) return;
  session.settled.add(String(trade.id));
  session.pnl += pnl;
  session.losses = trade.won ? 0 : session.losses + 1;
  const settings = tsBotSettings();
  if (tsBotAuto && accountType === settings.accountType && Number.isFinite(settings.takeProfit) && Number.isFinite(settings.stopLoss) &&
      tradeBotLimitReached(session.pnl, settings.takeProfit, settings.stopLoss)) {
    tsBotAuto = false;
    tsBotStatus = `Automatic execution stopped at its settled P/L limit (${session.pnl >= 0 ? '+' : ''}${session.pnl.toFixed(2)} ${window.__ldpeHost?.gridCurrency || ''}). Existing open contracts continue to expiry.`;
  } else {
    tsBotStatus = `Trade settled ${trade.won ? 'win' : 'loss'}: ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} ${window.__ldpeHost?.gridCurrency || ''}.`;
  }
  tsBotUpdateUi();
});
window.addEventListener('mambafx:tradeOpened', (event) => {
  const trade = event.detail || {};
  if (['ts-manual', 'ts-auto'].includes(trade.source)) {
    tsBotStatus = `${trade.source === 'ts-auto' ? 'Automatic' : 'Manual'} contract ${trade.id} open on ${trade.symbol}.`;
    tsBotUpdateUi();
  }
});
window.addEventListener('mambafx:tradeRejected', (event) => {
  const trade = event.detail || {};
  if (!['ts-manual', 'ts-auto'].includes(trade.source) || !trade.signalKey) return;
  if (trade.source === 'ts-manual') tsBotSubmitted.delete(trade.signalKey);
  tsBotRejected.add(trade.signalKey);
  tsBotStatus = `Deriv rejected the ${trade.source === 'ts-auto' ? 'automatic' : 'manual'} order: ${trade.error || 'unknown error'}`;
  render();
});
document.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && (e.target.classList.contains('ts-row') || e.target.classList.contains('ts-trk'))) { e.preventDefault(); tsOpen(e.target.dataset.sym, e.target.dataset.key, e.target.dataset.track); } });
Object.assign(window, {
  tsStart, tsStop, tsOpen, tsRescan, tsBotStart, tsBotStop, tsBotConnect,
  tsBotCanContinueAuto: () => {
    const settings = tsBotSettings();
    return tsBotAuto && !validateTradeBotSettings(settings, true) && !tsBotConnectionError(settings.accountType) &&
      !tradeBotLimitReached(tsBotSession(settings.accountType).pnl, settings.takeProfit, settings.stopLoss);
  },
  __tsResults: results, __tsIsVolatilityAbove100: isVolatilityAbove100,
});

if (typeof window !== 'undefined') window.__tsLifecycle = () => { const byState = {}; const list = lifecycleRegistry.list(); for (const r of list) byState[r.state] = (byState[r.state] || 0) + 1; return { records: list.length, byState, persistenceError: lifecycleRegistry.persistenceError ? String(lifecycleRegistry.persistenceError.message || lifecycleRegistry.persistenceError) : null }; };
