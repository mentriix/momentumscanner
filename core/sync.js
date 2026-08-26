/**
 * History sync — fills and maintains the local bar store.
 *
 * The whole point of the rewrite: the old app re-downloaded a year of history
 * for every symbol on every scan, which is why a scan took 30-90 seconds and
 * why it fell apart when Yahoo throttled. Here, history is downloaded once and
 * then extended by the handful of bars that are actually new. A cold sync of a
 * few thousand names takes minutes; every sync after that takes seconds, and
 * scanning reads from local disk with no network at all.
 *
 * Sync is also what makes real backtesting possible — you cannot walk forward
 * over three years of data you do not have.
 */

import fs from 'node:fs';
import { fetchUniverse } from './universe.js';
import * as providers from './providers/index.js';
import * as nasdaq from './providers/nasdaq.js';
import { seriesFromRows, mergeSeries, writeSeries, readSeries, readHeaders, storeSize, listStoredSymbols, deleteSeries } from './store.js';
import { getSettings, paths } from './config.js';
import { toEpochDay, pool, sleep } from './util.js';

const TODAY = () => toEpochDay(Date.now());

// ─────────────────────────────────────────────────────────────────────────────
// Metadata
// ─────────────────────────────────────────────────────────────────────────────

export function readMeta() {
  try {
    return JSON.parse(fs.readFileSync(paths.meta, 'utf8'));
  } catch {
    return { lastFullSync: 0, lastSync: 0, symbols: {}, failures: {} };
  }
}

export function writeMeta(meta) {
  try {
    fs.writeFileSync(paths.meta, JSON.stringify(meta));
  } catch (err) {
    console.warn('[sync] meta write failed:', err.message);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Universe selection
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Decide which symbols are worth storing history for.
 *
 * Two cheap network calls do the filtering: the Nasdaq screener for market caps
 * (one request per exchange) and a batched quote sweep for price and volume.
 * Anything that fails the liquidity floor never costs a history request.
 */
export async function selectSymbols({ onProgress, signal } = {}) {
  const settings = getSettings();
  const universe = await fetchUniverse();
  onProgress?.({ phase: 'universe', done: universe.length, total: universe.length, message: `${universe.length} listed symbols` });

  // Market caps — one request per exchange, no key.
  let caps = new Map();
  try {
    caps = await nasdaq.marketCaps(settings.exchanges);
    onProgress?.({ phase: 'fundamentals', done: caps.size, total: caps.size, message: `${caps.size} market caps` });
  } catch (err) {
    console.warn('[sync] market caps unavailable:', err.message);
  }

  const symbols = universe.map((u) => u.symbol);
  const quotes = await providers.quotes(symbols, {
    concurrency: settings.concurrency,
    onProgress: (done, total) => onProgress?.({ phase: 'quotes', done, total, message: `Quoting ${done}/${total}` }),
  });
  if (signal?.aborted) return { selected: [], universe, quotes, caps };

  const minCap = settings.minMarketCap ?? 0;
  const minPx = settings.minPrice ?? 0;
  const maxPx = settings.maxPrice > 0 ? settings.maxPrice : Infinity;
  const minDV = settings.minDollarVolume ?? 0;

  const selected = [];
  const rejected = { noQuote: 0, price: 0, liquidity: 0, marketCap: 0 };

  for (const u of universe) {
    const q = quotes.get(u.symbol);
    const cap = caps.get(u.symbol);
    const price = q?.price ?? cap?.price ?? 0;
    if (!(price > 0)) {
      rejected.noQuote++;
      continue;
    }
    if (price < minPx || price > maxPx) {
      rejected.price++;
      continue;
    }
    // Dollar volume: use whichever measure we have. Keep the symbol when the
    // quote is missing volume rather than silently dropping a valid name.
    const dv = q?.dollarVol ?? 0;
    if (dv > 0 && dv < minDV) {
      rejected.liquidity++;
      continue;
    }
    const mc = cap?.marketCap ?? 0;
    if (minCap > 0 && mc > 0 && mc < minCap) {
      rejected.marketCap++;
      continue;
    }
    selected.push({
      symbol: u.symbol,
      name: cap?.name ?? u.name,
      exchange: u.exchange,
      price,
      dollarVol: dv,
      marketCap: mc,
    });
  }

  onProgress?.({
    phase: 'select',
    done: selected.length,
    total: universe.length,
    message: `${selected.length} symbols pass the liquidity filter`,
  });

  return { selected, universe, quotes, caps, rejected };
}

/**
 * Order a selection most-liquid first, for callers that only sync the top N.
 *
 * Sorting on dollar volume alone sends every symbol whose quote came back with
 * no volume field to the very bottom, however large it is — which is how ERIC,
 * trading $89M a day, fell outside a 1700-name cut. `selectSymbols` deliberately
 * keeps those names, since a missing figure is not a failed liquidity test, and
 * the ranking has to keep them too. Stand the figure in with the symbol's market
 * cap times the median turnover of the names that do report volume: that lands
 * it roughly where a company of its size trades, rather than at either extreme.
 */
export function rankByLiquidity(selected) {
  const turnovers = [];
  for (const s of selected) {
    if (s.dollarVol > 0 && s.marketCap > 0) turnovers.push(s.dollarVol / s.marketCap);
  }
  turnovers.sort((a, b) => a - b);
  const median = turnovers.length ? turnovers[turnovers.length >> 1] : 0;

  // A name with neither figure ranks 0 and stays at the back, which is right:
  // nothing about it suggests it belongs in a liquidity-ordered cut.
  const rank = (s) => (s.dollarVol > 0 ? s.dollarVol : s.marketCap > 0 ? s.marketCap * median : 0);

  return selected.slice().sort((a, b) => rank(b) - rank(a));
}

// ─────────────────────────────────────────────────────────────────────────────
// Sync
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Bring the local store up to date.
 *
 * @param {object} opts
 * @param {string[]} [opts.symbols]  explicit list; otherwise selectSymbols() runs
 * @param {object[]} [opts.selected]  full selection behind that list, for the meta
 * @param {boolean}  [opts.full]     re-download full history instead of extending
 * @param {function} [opts.onProgress]
 * @param {AbortSignal} [opts.signal]
 */
export async function syncHistory(opts = {}) {
  const settings = getSettings();
  const { onProgress, signal, full = false } = opts;
  const t0 = Date.now();
  const today = TODAY();
  const meta = readMeta();

  let list = opts.symbols;
  let selection = null;
  if (!list) {
    selection = await selectSymbols({ onProgress, signal });
    list = selection.selected.map((s) => s.symbol);
    meta.selected = selection.selected;
  } else if (opts.selected?.length) {
    // A caller that narrowed the list itself still knows the whole set that
    // passed the liquidity test. Record that, so the store status reports what
    // the universe holds instead of what this one run happened to fetch — the
    // difference between the two is exactly what a short sync leaves behind.
    meta.selected = opts.selected;
  }

  // Benchmarks are always synced — the scanner cannot compute RS without them.
  const benchmarks = [settings.benchmark, settings.secondaryBenchmark].filter(Boolean);
  const targets = [...new Set([...benchmarks, ...list])];

  const headers = readHeaders();
  const historyStart = today - Math.round((settings.historyYears ?? 3) * 365.25) - 30;

  // Split into "needs everything" and "needs the last few bars".
  const plan = targets.map((symbol) => {
    const h = headers.get(symbol);
    if (full || !h || h.n < 60 || h.firstDay > historyStart + 45) {
      return { symbol, fromDay: historyStart, mode: 'full' };
    }
    if (h.lastDay >= today - 1) return { symbol, mode: 'skip' };
    return { symbol, fromDay: h.lastDay - 5, mode: 'incremental' };
  });

  const work = plan.filter((p) => p.mode !== 'skip');
  const skipped = plan.length - work.length;

  onProgress?.({
    phase: 'plan',
    done: 0,
    total: work.length,
    message: `${work.length} symbols to fetch (${skipped} already current)`,
  });

  const stats = { updated: 0, created: 0, empty: 0, failed: 0, skipped, bars: 0 };
  const failures = [];

  // Batch provider first (Alpaca): one request covers 150 symbols.
  const batchable = work.filter((p) => p.mode === 'incremental');
  if (batchable.length > 150) {
    const oldest = Math.min(...batchable.map((p) => p.fromDay));
    const batch = await providers.dailyMany(
      batchable.map((p) => p.symbol),
      { fromDay: oldest, toDay: today },
      {
        onProgress: (done, total) =>
          onProgress?.({ phase: 'history', done, total, message: `Batch update ${done}/${total}` }),
      },
    );
    if (batch) {
      for (const p of batchable) {
        const rows = batch.map.get(p.symbol);
        if (!rows?.length) continue;
        applyRows(p.symbol, rows, stats);
        p.mode = 'skip';
      }
      onProgress?.({ phase: 'history', done: batchable.length, total: work.length, message: `Batch updated via ${batch.source}` });
    }
  }

  const remaining = work.filter((p) => p.mode !== 'skip');
  let done = 0;

  await pool(
    remaining,
    Math.max(2, settings.concurrency ?? 16),
    async (p) => {
      if (signal?.aborted) return null;
      try {
        const { rows } = await providers.daily(p.symbol, { fromDay: p.fromDay, toDay: today });
        if (!rows.length) {
          stats.empty++;
          meta.failures = meta.failures ?? {};
          meta.failures[p.symbol] = (meta.failures[p.symbol] ?? 0) + 1;
          return null;
        }
        applyRows(p.symbol, rows, stats);
        if (meta.failures) delete meta.failures[p.symbol];
      } catch (err) {
        stats.failed++;
        if (failures.length < 25) failures.push(`${p.symbol}: ${err.message}`);
      }
      return null;
    },
    (d, total) => {
      done = d;
      onProgress?.({ phase: 'history', done: d, total, message: `Fetching history ${d}/${total}` });
    },
  );

  if (settings.batchDelayMs) await sleep(0);

  meta.lastSync = Date.now();
  if (full || !meta.lastFullSync) meta.lastFullSync = Date.now();
  writeMeta(meta);

  const size = storeSize();
  const elapsed = (Date.now() - t0) / 1000;

  onProgress?.({
    phase: 'done',
    done,
    total: remaining.length,
    message: `Sync complete in ${elapsed.toFixed(1)}s`,
  });

  return {
    ...stats,
    failures,
    elapsedSec: +elapsed.toFixed(1),
    storedSymbols: size.files,
    storeBytes: size.bytes,
    selectedCount: list.length,
    aborted: Boolean(signal?.aborted),
  };
}

function applyRows(symbol, rows, stats) {
  const incoming = seriesFromRows(symbol, rows);
  if (!incoming.n) {
    stats.empty++;
    return;
  }
  const existing = readSeries(symbol);
  const merged = existing ? mergeSeries(existing, incoming) : incoming;
  merged.symbol = symbol;
  writeSeries(merged);
  stats.bars += incoming.n;
  if (existing) stats.updated++;
  else stats.created++;
}

// ─────────────────────────────────────────────────────────────────────────────
// Housekeeping
// ─────────────────────────────────────────────────────────────────────────────

/** Drop stored symbols that no longer pass the universe filter. */
export function pruneStore(keepSymbols) {
  const keep = new Set(keepSymbols);
  let removed = 0;
  for (const sym of listStoredSymbols()) {
    if (!keep.has(sym)) {
      deleteSeries(sym);
      removed++;
    }
  }
  return removed;
}

/** Everything the UI needs to describe the local store. */
export function storeStatus() {
  const meta = readMeta();
  const headers = readHeaders();
  const size = storeSize();

  let minFirst = Infinity;
  let maxLast = -Infinity;
  let totalBars = 0;
  let stale = 0;
  const today = TODAY();

  for (const h of headers.values()) {
    if (h.firstDay < minFirst) minFirst = h.firstDay;
    if (h.lastDay > maxLast) maxLast = h.lastDay;
    totalBars += h.n;
    if (h.lastDay < today - 5) stale++;
  }

  return {
    symbols: headers.size,
    totalBars,
    bytes: size.bytes,
    firstDay: Number.isFinite(minFirst) ? minFirst : null,
    lastDay: Number.isFinite(maxLast) ? maxLast : null,
    staleSymbols: stale,
    lastSync: meta.lastSync ?? 0,
    lastFullSync: meta.lastFullSync ?? 0,
    selected: meta.selected?.length ?? 0,
  };
}
