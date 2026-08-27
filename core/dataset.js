/**
 * In-memory dataset shared by the scanner and the backtester.
 *
 * Holds raw Series (cheap: ~36 KB per symbol for three years) but deliberately
 * does NOT cache indicator bundles — a full bundle is ~270 KB per symbol, which
 * across a few thousand names would run past a gigabyte. Indicators are built
 * per symbol, consumed, and dropped.
 */

import { loadMany, listStoredSymbols, readSeries, applyAdjustment, readHeaders } from './store.js';
import { computeIndicators, alignBenchmark } from './indicators.js';
import { buildRegimeTimeline, computeBreadth } from './regime.js';
import { getSettings } from './config.js';
import { pctRank } from './util.js';

let _cache = null;

/**
 * Load every stored symbol (or a given subset) into memory.
 * @param {object} opts
 * @param {string[]} [opts.symbols]
 * @param {boolean}  [opts.force]   ignore the cached load
 * @param {boolean}  [opts.adjust]  back-adjust O/H/L using the adjusted close
 */
export function loadDataset({ symbols, force = false, adjust = true, onProgress } = {}) {
  const list = symbols ?? listStoredSymbols();

  // The key has to change when the DATA changes, not just when the symbol list
  // does. It used to be the count plus the alphabetical endpoints, which is
  // identical before and after a sync that rewrote every bar — so any writer
  // that forgot to call clearDatasetCache() was served stale prices for five
  // minutes with no signal. Headers are a cheap read, 32 bytes per file, and
  // carry exactly what is needed to tell one generation of the store from the
  // next.
  const key = `${list.length}:${list[0] ?? ''}:${list[list.length - 1] ?? ''}:${adjust}:${storeGeneration()}`;

  if (!force && _cache && _cache.key === key && Date.now() - _cache.at < 5 * 60_000) {
    return _cache.data;
  }

  onProgress?.({ phase: 'load', done: 0, total: list.length, message: `Loading ${list.length} symbols…` });
  const series = loadMany(list);
  if (adjust) for (const s of series.values()) applyAdjustment(s);
  onProgress?.({ phase: 'load', done: series.size, total: list.length, message: `${series.size} symbols in memory` });

  const settings = getSettings();
  const benchSymbol = settings.benchmark || 'SPY';
  let bench = series.get(benchSymbol) ?? readSeries(benchSymbol);
  if (bench && adjust && !series.has(benchSymbol)) applyAdjustment(bench);
  if (!bench) {
    const alt = settings.secondaryBenchmark || 'QQQ';
    bench = series.get(alt) ?? readSeries(alt);
    if (bench && adjust && !series.has(alt)) applyAdjustment(bench);
  }

  const data = { series, bench, benchSymbol: bench?.symbol ?? null };
  _cache = { key, at: Date.now(), data };
  return data;
}

export function clearDatasetCache() {
  _cache = null;
  _gen = null; // a forced reload must re-read the generation, not trust the memo
}

let _gen = null;

/**
 * A short string that changes whenever any stored series is rewritten.
 *
 * Reading 2,462 file headers costs about a second on Windows, and paying that
 * on every scan turned a 1.2 s warm scan into 2.2 s — measured, not guessed.
 * Directory mtime would be free but does not move when a rename replaces an
 * existing file, so it cannot see the case that matters.
 *
 * So it is memoised. This is a backstop, not the primary mechanism: every
 * writer in the app already calls clearDatasetCache(), and the window only has
 * to be short enough to catch a writer that did not — a second process, or a
 * future caller that forgets. Thirty seconds is far shorter than the dataset
 * cache's own five-minute lifetime and far shorter than any sync, while
 * keeping a 454 ms read out of the path of every scan.
 */
function storeGeneration({ maxAgeMs = 30_000 } = {}) {
  if (_gen && Date.now() - _gen.at < maxAgeMs) return _gen.value;
  let value = 'unknown';
  try {
    const headers = readHeaders();
    let lastDay = 0;
    let synced = 0;
    for (const h of headers.values()) {
      if (h.lastDay > lastDay) lastDay = h.lastDay;
      if (h.syncedDay > synced) synced = h.syncedDay;
    }
    value = `${headers.size}:${lastDay}:${synced}`;
  } catch {
    value = 'unknown';
  }
  _gen = { value, at: Date.now() };
  return value;
}

/**
 * Regime timeline for the dataset's benchmark, including breadth computed from
 * the loaded universe. Cached on the dataset object.
 */
export function getRegime(data, { withBreadth = true } = {}) {
  if (data._regime) return data._regime;
  if (!data.bench) return null;
  const breadth = withBreadth ? computeBreadth(data.series, data.bench.t, 50) : null;
  data._regime = buildRegimeTimeline(data.bench, breadth);
  data._breadth = breadth;
  return data._regime;
}

/**
 * Indicators for one symbol, with the benchmark aligned onto its bars.
 * Not cached — see the note at the top of this file.
 */
export function indicatorsFor(data, symbol) {
  const s = data.series.get(symbol);
  if (!s) return null;
  const benchClose = data.bench ? alignBenchmark(s.t, data.bench.t, data.bench.c) : null;
  return computeIndicators(s, benchClose);
}

/**
 * Universe-wide relative-strength ranks (1-99) at a given day.
 *
 * IBD-style: the weighted four-quarter performance of every symbol is ranked
 * against every other symbol as of that day.
 *
 * Survivorship, stated where it happens: "every other symbol" means every
 * symbol in the store today. The names that fell 80% and delisted are not in
 * the distribution, so a historical rank of 90 is the top decile of the
 * survivors rather than of the market at the time, and every historical rank is
 * understated for the names that made it. Fixing this needs a point-in-time
 * universe, which needs archived listing files the app does not keep. Computing this per bar during a
 * backtest would be O(n^2 log n), so the backtester asks for a set of ranking
 * days (one per month) and interpolates between them.
 *
 * @returns {Map<string,number>} symbol to 1-99 rank
 */
export function rsRanksAt(data, day) {
  const perf = [];
  const bySymbol = new Map();

  for (const [sym, s] of data.series) {
    const i = lastIndexAtOrBefore(s, day);
    if (i < 252) continue;
    const q = 63;
    const p0 = s.c[i];
    const p1 = s.c[i - q];
    const p2 = s.c[i - q * 2];
    const p3 = s.c[i - q * 3];
    const p4 = s.c[i - q * 4];
    if (!(p1 > 0 && p2 > 0 && p3 > 0 && p4 > 0)) continue;
    const w = 0.4 * (p0 / p1) + 0.2 * (p1 / p2) + 0.2 * (p2 / p3) + 0.2 * (p3 / p4);
    if (!Number.isFinite(w)) continue;
    perf.push(w);
    bySymbol.set(sym, w);
  }

  if (!perf.length) return new Map();
  const sorted = Float64Array.from(perf).sort();
  const ranks = new Map();
  for (const [sym, w] of bySymbol) {
    ranks.set(sym, Math.max(1, Math.min(99, Math.round(pctRank(sorted, w)))));
  }
  return ranks;
}

/** Index of the last bar at or before `day`, or -1. */
export function lastIndexAtOrBefore(s, day) {
  let lo = 0;
  let hi = s.n - 1;
  let res = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (s.t[mid] <= day) {
      res = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return res;
}

/** The most recent bar day present anywhere in the dataset. */
export function latestDay(data) {
  let max = -Infinity;
  for (const s of data.series.values()) if (s.n && s.t[s.n - 1] > max) max = s.t[s.n - 1];
  return Number.isFinite(max) ? max : null;
}
