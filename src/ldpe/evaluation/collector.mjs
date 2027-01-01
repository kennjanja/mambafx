import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import {
  EVALUATION_SYMBOLS, PUBLIC_HISTORY_URL, SHARED_SERVICE_HISTORY_SOURCE,
  SHARED_SERVICE_LABEL, appendJsonLines, parseHistoryMessage, parseHistoryFromService,
  readJsonLines, validateDatasetRows, writeJsonAtomically,
} from "./data.mjs";
import { createDerivMarketDataService } from "../../market_data/derivMarketDataService.mjs";

export const DEFAULT_DATA_DIR = path.join(os.homedir(), ".mambafx", "ldpe-evaluation-v2");
const PAGE_SIZE = 1000;
const PAGE_DELAY_MS = 1000;
const MAX_PAGE_ATTEMPTS = 8;
const MAX_RETRY_DELAY_MS = 15000;

// Phase 3 migration: LDPE no longer opens its own Deriv WebSocket. Historical
// ticks are requested through the shared PUBLIC read-only market-data service
// (the single centrally-owned public Deriv connection). `historyPage()` keeps
// its exact contract: it returns the same normalized row shape produced by
// parseHistoryMessage (symbol, epoch, string quote, decimals, source,
// collectedAt). On any transient failure the collector still retries with
// backoff — it just does so through the shared service.
export class DerivHistoryClient {
  constructor(sharedService = null, options = {}) {
    // Accept either a shared service instance, a factory, or nothing (in which
    // case the process-wide shared singleton is resolved lazily).
    this._injected = sharedService;
    this.timeoutMs = options.timeoutMs ?? 30000;
    this._service = null;
    this._ownsService = false;
    this._lastError = null;
    this._stats = { requests: 0, failures: 0, serviceConnects: 0 };
  }

  async _resolveService() {
    if (this._service) return this._service;
    if (this._injected && typeof this._injected.sendRequest === "function") {
      this._service = this._injected;
      return this._service;
    }
    if (typeof this._injected === "function") {
      this._service = this._injected();
      this._ownsService = false;
      return this._service;
    }
    // Lazily created shared singleton: one shared public connection per process.
    if (!DerivHistoryClient._shared) {
      DerivHistoryClient._shared = createDerivMarketDataService();
    }
    this._service = DerivHistoryClient._shared;
    this._stats.serviceConnects += 1;
    return this._service;
  }

  async _ensureConnected(service) {
    const status = service.getConnectionStatus ? service.getConnectionStatus() : null;
    if (status && status.connected) return;
    if (typeof service.connect === "function") await service.connect();
  }

  async historyPage(symbol, end) {
    this._stats.requests += 1;
    let service;
    try {
      service = await this._resolveService();
      await this._ensureConnected(service);
    } catch (error) {
      this._stats.failures += 1;
      this._lastError = error;
      throw new Error(`${symbol}: shared market-data connection failed: ${error.message}`);
    }

    const payload = {
      ticks_history: symbol, end, count: PAGE_SIZE, style: "ticks",
    };
    let result;
    try {
      result = await service.sendRequest(payload);
    } catch (error) {
      // sendRequest throws only on a read-only violation / invalid payload.
      this._stats.failures += 1;
      this._lastError = error;
      throw new Error(`${symbol}: history request rejected: ${error.message}`);
    }
    if (!result || !result.ok) {
      this._stats.failures += 1;
      const err = result && result.error;
      const code = (err && (err.code || err.message)) || "request_failed";
      this._lastError = new Error(`${symbol}: history request failed (${code})`);
      throw this._lastError;
    }
    if (result.msg && result.msg.error) {
      this._stats.failures += 1;
      const msg = result.msg.error.message || "Deriv history error";
      this._lastError = new Error(`${symbol}: ${msg}`);
      throw this._lastError;
    }
    // Prefer the raw JSON text (exact trailing-zero precision), then the
    // parsed message reconstruction — both yield the identical row shape.
    if (result.raw) {
      return parseHistoryMessage(result.raw, symbol);
    }
    return parseHistoryFromService(result, symbol);
  }

  // `close()` is retained for API compatibility, but the collector no longer
  // owns a physical connection — it must NOT close the shared service. Callers
  // that injected their own client still work exactly as before.
  close() {
    this._service = null;
  }

  getStats() {
    return { ...this._stats, lastError: this._lastError ? this._lastError.message : null };
  }
}

function statePath(directory, symbol) { return path.join(directory, `${symbol}.collection.json`); }
function ticksPath(directory, symbol) { return path.join(directory, `${symbol}.ticks.jsonl`); }
async function readMetadata(filePath) {
  try { return JSON.parse(await fs.readFile(filePath, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}
function epochBounds(values) {
  let min = Infinity, max = -Infinity;
  for (const value of values) { if (value < min) min = value; if (value > max) max = value; }
  return values.size ? { min, max } : { min: null, max: null };
}

export async function collectSymbol(symbol, {
  directory = process.env.MAMBAFX_LDPE_DATA_DIR || DEFAULT_DATA_DIR,
  days = 3,
  requestDelayMs = PAGE_DELAY_MS,
  maxPages = Infinity,
  onProgress = () => {},
  client = new DerivHistoryClient(),
} = {}) {
  if (!EVALUATION_SYMBOLS.includes(symbol)) throw new Error(`unregistered evaluation symbol: ${symbol}`);
  if (days !== 3) throw new Error("this evaluation is limited to the most recent 3 days");
  const file = ticksPath(directory, symbol), metadataFile = statePath(directory, symbol);
  const existing = await readJsonLines(file);
  const previousMetadata = await readMetadata(metadataFile);
  const accepted = new Set(existing.map((row) => Number(row.epoch)).filter(Number.isFinite));
  const bounds = epochBounds(accepted);
  const oldestExisting = bounds.min;
  const cutoff = Math.floor(Date.now() / 1000 - days * 86400);
  const pageIds = new Set(existing.map((row) => row.pageId).filter((id) => Number.isInteger(id)));
  let pageId = [...pageIds].reduce((max, value) => Math.max(max, value), 0);
  let end = "latest", pages = 0, fresh = 0, reconnects = 0, reachedOverlap = false, exhausted = false;
  let historyRangeUnavailable = false;
  const reconnectEvents = [...(previousMetadata?.reconnectEvents || [])];
  try {
    while (pages < maxPages) {
      let rows;
      for (let attempt = 0; ; attempt++) {
        try {
          rows = await client.historyPage(symbol, end);
          break;
        } catch (error) {
          if (attempt >= MAX_PAGE_ATTEMPTS - 1) throw error;
          reconnects++;
          reconnectEvents.push({ at: new Date().toISOString(), end, message: error.message, retry: attempt + 1 });
          client.close();
          await delay(Math.min(MAX_RETRY_DELAY_MS, 1000 * (2 ** attempt)));
        }
      }
      pages++;
      if (!rows?.length) { exhausted = true; break; }
      pageId++;
      const pageEpochs = rows.map((row) => Number(row.epoch)).filter(Number.isFinite);
      if (pageEpochs.some((epoch, i) => i > 0 && epoch <= pageEpochs[i - 1])) {
        throw new Error(`${symbol}: Deriv returned non-ascending or duplicate epochs within a page`);
      }
      const requestedEnd = end === "latest" ? null : Number(end);
      if (requestedEnd !== null && pageEpochs[0] > requestedEnd) {
        historyRangeUnavailable = true;
        break;
      }
      const overlap = rows.some((row) => accepted.has(Number(row.epoch)));
      const freshRows = rows.filter((row) => {
        const epoch = Number(row.epoch);
        if (!Number.isFinite(epoch) || accepted.has(epoch)) return false;
        accepted.add(epoch);
        if (bounds.min === null || epoch < bounds.min) bounds.min = epoch;
        if (bounds.max === null || epoch > bounds.max) bounds.max = epoch;
        return true;
      }).map((row) => ({ ...row, pageId }));
      await appendJsonLines(file, freshRows);
      fresh += freshRows.length;
      const oldestPageEpoch = pageEpochs[0];
      onProgress({ symbol, pages, fresh, total: accepted.size, oldestEpoch: oldestPageEpoch, cutoff });
      await writeJsonAtomically(metadataFile, {
        version: 1,
        symbol,
        source: PUBLIC_HISTORY_URL,
        feedSource: SHARED_SERVICE_LABEL,
        windowDays: days,
        startedAt: new Date().toISOString(),
        lastUpdatedAt: new Date().toISOString(),
        pages,
        totalUniqueTicks: accepted.size,
        oldestEpoch: bounds.min,
        newestEpoch: bounds.max,
        lastRequestEnd: end,
        reconnects: (previousMetadata?.reconnects || 0) + reconnects,
        reconnectEvents,
        complete: oldestPageEpoch <= cutoff || exhausted,
        historyRangeUnavailable,
      });
      if (oldestPageEpoch <= cutoff || rows.length < PAGE_SIZE) {
        exhausted = rows.length < PAGE_SIZE;
        if (exhausted && oldestPageEpoch > cutoff) historyRangeUnavailable = true;
        break;
      }
      if (overlap && !reachedOverlap) {
        reachedOverlap = true;
        if (oldestExisting !== null && oldestExisting <= cutoff) break;
        end = oldestExisting !== null ? String(oldestExisting - 1) : String(oldestPageEpoch - 1);
      } else {
        end = String(oldestPageEpoch - 1);
      }
      if (requestDelayMs) await delay(requestDelayMs);
      if (freshRows.length === 0 && pageEpochs[0] <= requestedEnd) {
        throw new Error(`${symbol}: history pagination made no progress at end=${end}`);
      }
    }
  } finally {
    client.close();
  }

  const allRows = await readJsonLines(file);
  const validation = validateDatasetRows(allRows, symbol);
  const metadata = {
    version: 1,
    symbol,
    source: PUBLIC_HISTORY_URL,
    feedSource: SHARED_SERVICE_LABEL,
    windowDays: days,
    lastUpdatedAt: new Date().toISOString(),
    pageCountThisRun: pages,
    totalPageCount: (previousMetadata?.totalPageCount || previousMetadata?.pages || 0) + pages,
    newTicksThisRun: fresh,
    totalNewTicks: (previousMetadata?.totalNewTicks || previousMetadata?.newTicksThisRun || 0) + fresh,
    totalUniqueTicks: validation.quality.accepted,
    oldestEpoch: validation.rows[0]?.epoch ?? null,
    newestEpoch: validation.rows.length ? validation.rows[validation.rows.length - 1].epoch : null,
    reconnects: (previousMetadata?.reconnects || 0) + reconnects,
    reconnectEvents,
    reachedRequestedWindow: validation.rows.length > 0 && validation.rows[0].epoch <= cutoff,
    complete: validation.rows.length > 0 && validation.rows[0].epoch <= cutoff,
    historyRangeUnavailable,
    quality: validation.quality,
    validationStatus: validation.quality.precisionMismatch || validation.quality.malformed ||
      validation.quality.duplicates || validation.quality.outOfOrder ? "failed" : "checked",
  };
  await writeJsonAtomically(metadataFile, metadata);
  return metadata;
}

export async function collectAll(options = {}) {
  const symbols = options.symbols || [...EVALUATION_SYMBOLS];
  const results = [];
  for (const symbol of symbols) {
    results.push(await collectSymbol(symbol, {
      ...options,
      onProgress: (progress) => {
        options.onProgress?.(progress);
      },
    }));
  }
  return results;
}
