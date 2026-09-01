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
import {
  seriesFromRows,
  mergeSeries,
  writeSeries,
  readSeries,
  readHeaders,
  storeSize,
  listStoredSymbols,
  deleteSeries,
  checkContinuity,
  findAdjustmentBreaks,
  ADJ,
  ADJ_LABEL,
  truncateAfter,
  storeGeneration,
  bumpStoreGeneration,
} from './store.js';
import { getSettings, paths, writeJsonAtomic, readJsonSafe } from './config.js';
import { toEpochDay, pool, sleep } from './util.js';

const TODAY = () => toEpochDay(Date.now());

/**
 * How hard a sync tries to finish what it started.
 *
 * See the retry loop in syncHistory: the first pass is the one that gets rate
 * limited, so the passes after it exist to pick the tail back up rather than to
 * grind at a provider that is genuinely down.
 */
const RETRY_PASSES = 3;
const RETRY_MIN_WAIT_MS = 4_000;
const RETRY_THROTTLE_WAIT_MS = 45_000;
const RETRY_MAX_WAIT_MS = 120_000;
/** Above this many symbols left over, assume a rate limit rather than bad luck. */
const RETRY_THROTTLE_HINT = 40;

/**
 * The last US equity session that has closed, as an epoch day.
 *
 * The old test was `lastDay >= today - 1`, which reads as "we already have
 * yesterday, nothing to do". On a Tuesday evening that is true of a file whose
 * newest bar is Monday, so Tuesday's close was never fetched on Tuesday — the
 * store sat a full session behind all day, every day, and a momentum scanner
 * could not see today's breakout until tomorrow. Measured before the fix: 1,590
 * of 2,462 symbols skipped by a sync run on a trading day.
 *
 * The right question is not how many calendar days have passed but whether the
 * session that would produce a new bar has finished. That is a question about
 * New York, so it is asked in New York: the close is 16:00 ET, plus a margin
 * for the consolidated tape settling and the provider writing the bar.
 *
 * Reading the clock in UTC instead, as this did, is off by an hour for half the
 * year — 21:00 UTC is a comfortable hour past the close in summer and the exact
 * moment of the close in winter, so the margin was either too generous or
 * absent depending on the date. Asking ET directly makes it the same margin in
 * both, which is both safer in winter and an earlier bar in summer.
 *
 * Holidays are not modelled: on a holiday this returns a day for which no bar
 * exists, the fetch comes back empty, and the symbol is retried next run. That
 * costs a request and cannot produce a wrong bar, which is the right way round.
 */
const SESSION_SETTLED_ET_MINUTES = 16 * 60 + 20;

const ET_CLOCK = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function lastCompletedSession(now = Date.now()) {
  const parts = ET_CLOCK.formatToParts(new Date(now));
  const at = (type) => Number(parts.find((p) => p.type === type)?.value);
  // The calendar date in New York, as an epoch day. Built through Date.UTC so
  // the machine's own timezone never enters into it.
  let day = Math.floor(Date.UTC(at('year'), at('month') - 1, at('day')) / 86400000);
  const closed = at('hour') * 60 + at('minute') >= SESSION_SETTLED_ET_MINUTES;
  if (!closed) day -= 1;
  // Walk back off the weekend.
  for (let guard = 0; guard < 5; guard++) {
    const dow = new Date(day * 86400000).getUTCDay();
    if (dow !== 0 && dow !== 6) break;
    day -= 1;
  }
  return day;
}

// ─────────────────────────────────────────────────────────────────────────────
// Metadata
// ─────────────────────────────────────────────────────────────────────────────

export function readMeta() {
  const read = readJsonSafe(paths.meta, null);
  return read.value ?? { lastFullSync: 0, lastSync: 0, symbols: {}, failures: {} };
}

export function writeMeta(meta) {
  try {
    // Counts and timestamps in the summary come from here, not only from the
    // bar files, so this has to age the cache too.
    bumpStoreGeneration();
    writeJsonAtomic(paths.meta, meta, { pretty: false });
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
  const session = lastCompletedSession();

  // Every sync starts with a clean slate. A bench earned by an earlier run
  // describes a rate limit that has long since expired, and carrying it in
  // means the run the user just asked for skips a working provider.
  providers.resetStrikes();

  // Split into "needs everything" and "needs the last few bars".
  //
  // A file whose adjustment provenance is unknown (a v1 file, or one written
  // before the provider declared its convention) cannot be safely extended:
  // there is no way to tell whether the bars it holds are on the same price
  // basis as the ones about to arrive. Those are rebuilt once, and are
  // extendable from then on.
  const plan = targets.map((symbol) => {
    const h = headers.get(symbol);
    if (full || !h || h.n < 60 || h.firstDay > historyStart + 45) {
      return { symbol, fromDay: historyStart, mode: 'full' };
    }
    if ((h.adjMode ?? ADJ.UNKNOWN) === ADJ.UNKNOWN) {
      return { symbol, fromDay: historyStart, mode: 'full', why: 'unknown adjustment basis' };
    }
    if (h.lastDay === session) return { symbol, mode: 'skip' };
    // A file reaching PAST the last completed session holds a bar for a session
    // that is still trading. It is not current, it is contaminated — and the
    // test here used to be `>=`, which read exactly that as up to date and
    // skipped the symbol on every run, so the partial bar could never be
    // cleaned up. Refetching from the last settled session lets applyRows drop
    // it. Observed live: 232 symbols pinned to a session two hours from close.
    const from = Math.min(h.lastDay, session);
    // The overlap is what continuity is checked against, so it has to be wide
    // enough to survive a holiday week.
    return { symbol, fromDay: from - 10, mode: 'incremental' };
  });

  const work = plan.filter((p) => p.mode !== 'skip');
  const skipped = plan.length - work.length;

  onProgress?.({
    phase: 'plan',
    done: 0,
    total: work.length,
    message: `${work.length} symbols to fetch (${skipped} already current)`,
  });

  const stats = {
    updated: 0, created: 0, empty: 0, failed: 0, skipped, bars: 0,
    // Bars refused because the stored history was on a different price basis.
    // A non-zero count is normal (splits happen); a large one means a provider
    // changed under the store and every one of those names was rebuilt.
    rebuilt: 0, rejected: 0, discontinuities: [],
    // Symbols the provider served in an internally inconsistent state. These
    // are not stored at all — see applyRows for why refusing beats flagging.
    inconsistent: [],
  };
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
        const outcome = applyRows(p.symbol, rows, stats, batch.adjustment);
        // An inconsistent batch is retried per symbol, which may reach a
        // different provider; if that fails too the symbol is dropped there.
        if (outcome === 'refetch' || outcome === 'inconsistent') {
          p.mode = 'full';
          p.fromDay = historyStart;
        } else {
          p.mode = 'skip';
        }
      }
      onProgress?.({ phase: 'history', done: batchable.length, total: work.length, message: `Batch updated via ${batch.source}` });
    }
  }

  const remaining = work.filter((p) => p.mode !== 'skip');
  let done = 0;

  const fetchOne = async (p) => {
    if (signal?.aborted) return null;
    try {
      const { rows, adjustment } = await providers.daily(p.symbol, { fromDay: p.fromDay, toDay: today });
      if (!rows.length) {
        stats.empty++;
        meta.failures = meta.failures ?? {};
        meta.failures[p.symbol] = (meta.failures[p.symbol] ?? 0) + 1;
        return null;
      }

      let outcome = applyRows(p.symbol, rows, stats, adjustment, { rebuild: p.mode === 'full' });

      // The stored history is on a stale basis — a split or dividend landed
      // since the last sync, or a different provider answered this time.
      // Re-download the full range from whoever just answered and replace
      // the file outright: a series must sit on exactly one price basis.
      if (outcome === 'refetch') {
        const rebuilt = await providers.daily(p.symbol, { fromDay: historyStart, toDay: today });
        if (rebuilt.rows.length) {
          outcome = applyRows(p.symbol, rebuilt.rows, stats, rebuilt.adjustment, { rebuild: true });
        }
      }

      // The provider's own data is broken. Whatever is on disk for this
      // symbol was written under the same conditions, so leaving it in place
      // would keep serving the corruption the fetch just refused.
      if (outcome === 'inconsistent') deleteSeries(p.symbol);
      if (meta.failures) delete meta.failures[p.symbol];
    } catch (err) {
      stats.failed++;
      if (failures.length < 25) failures.push(`${p.symbol}: ${err.message}`);
    }
    return null;
  };

  const baseConcurrency = Math.max(2, settings.concurrency ?? 16);
  await pool(remaining, baseConcurrency, fetchOne, (d, total) => {
    done = d;
    onProgress?.({ phase: 'history', done: d, total, message: `Fetching history ${d}/${total}` });
  });

  // Retry whatever is still short of the last completed session.
  //
  // A provider that starts refusing part-way through — a rate limit, almost
  // always — benches itself, and from that moment every remaining symbol fails
  // instantly. The first pass therefore does not fail a few names, it fails the
  // whole tail of the queue: one run left 2,403 of 3,380 symbols two sessions
  // behind and still called itself complete. Waiting out the cooldown and going
  // again at a gentler rate is the difference between a sync that self-heals
  // and one the user has to notice, diagnose, and repeat by hand.
  //
  // Passes are bounded and only ever shrink the list, so a genuinely dead
  // provider costs two fast sweeps, not an unbounded loop.
  for (let pass = 1; pass <= RETRY_PASSES && !signal?.aborted; pass++) {
    const now = readHeaders();
    const retry = remaining.filter((p) => {
      const h = now.get(p.symbol);
      // A symbol with no file yet is retried too: on a first sync that is every
      // symbol, and it is exactly the case a mid-run bench wrecks.
      return !h || h.lastDay < session;
    });
    if (!retry.length) break;

    // How long to wait before going again.
    //
    // A benched provider names its own price. Nothing benched but hundreds of
    // symbols left is the harder case: Yahoo throttles by answering 200 with an
    // empty chart, which is indistinguishable from a delisting at the provider
    // layer and never earns a strike. The tell is the volume — a real sync does
    // not discover four hundred delistings in one pass — and the cure is time.
    // Measured: the same 519 symbols that came back empty during a 2,564-symbol
    // run all resolved on a run of their own minutes later.
    const cooling = providers.benched();
    const waitMs = cooling.length
      ? Math.min(RETRY_MAX_WAIT_MS, Math.max(...cooling.map((c) => c.secondsLeft)) * 1000)
      : retry.length >= RETRY_THROTTLE_HINT
        ? RETRY_THROTTLE_WAIT_MS * pass
        : RETRY_MIN_WAIT_MS;
    onProgress?.({
      phase: 'history',
      done: 0,
      total: retry.length,
      message: cooling.length
        ? `Waiting ${Math.round(waitMs / 1000)}s for ${cooling.map((c) => c.id).join(', ')} — ${retry.length} symbols left`
        : `Waiting ${Math.round(waitMs / 1000)}s before retrying ${retry.length} symbols`,
    });
    await sleep(waitMs);
    if (signal?.aborted) break;
    providers.resetStrikes();

    // Half the rate each pass: whatever refused the first time refused because
    // there were too many requests in flight, so repeating the same rate would
    // reproduce the same bench.
    const conc = Math.max(2, Math.round(baseConcurrency / (pass + 1)));
    await pool(retry, conc, fetchOne, (d, total) =>
      onProgress?.({ phase: 'history', done: d, total, message: `Retry ${pass}: ${d}/${total}` }),
    );
  }

  if (settings.batchDelayMs) await sleep(0);

  meta.lastSync = Date.now();
  if (full || !meta.lastFullSync) meta.lastFullSync = Date.now();
  writeMeta(meta);

  // What the store actually holds now, which is the only honest measure of
  // whether this run did its job. `updated` counts writes; it says nothing
  // about the symbols that never got a response at all.
  const finalHeaders = readHeaders();
  // Only symbols that HAVE a file count as behind. A name with no file at all
  // is a name the scanner never sees — most of them are preferreds and other
  // listings no provider serves daily bars for, and folding them in here would
  // pin the count above zero forever and make the warning meaningless.
  const behindSymbols = targets.filter((symbol) => {
    const h = finalHeaders.get(symbol);
    return h && h.lastDay < session;
  });
  stats.behind = behindSymbols.length;
  stats.behindSample = behindSymbols.slice(0, 12);
  stats.benched = providers.benched().map((c) => c.id);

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
    // A symbol refused for inconsistent data has NO local history afterwards.
    // That is deliberate, and the user has to be told which names it cost them.
    inconsistentCount: stats.inconsistent.length,
    elapsedSec: +elapsed.toFixed(1),
    storedSymbols: size.files,
    storeBytes: size.bytes,
    selectedCount: list.length,
    aborted: Boolean(signal?.aborted),
  };
}

/**
 * Merge a batch of provider rows into the stored series for `symbol`.
 *
 * This is the single gate every bar passes through, and the only place the
 * store can be told that its history is on a stale price basis. It refuses to
 * splice rather than repairing in place, because a partial repair is
 * indistinguishable from the corruption it is meant to fix.
 *
 * @param {number} adjMode   ADJ.* convention the rows were produced under
 * @param {boolean} rebuild  true when the caller already knows this is a full
 *                           refetch, so continuity has nothing to check against
 * @returns {'created'|'updated'|'empty'|'refetch'}
 *          'refetch' means the stored history is stale and the caller must
 *          re-download the full range before this batch can be used.
 */
function applyRows(symbol, rows, stats, adjMode = ADJ.UNKNOWN, { rebuild = false } = {}) {
  // Providers serve the session that is running right now, and its bar is not a
  // daily bar — see truncateAfter. It is refused on the way in, and the merged
  // result is trimmed as well so a partial bar already on disk is cleaned up
  // rather than preserved by the merge.
  const session = lastCompletedSession();
  const incoming = seriesFromRows(symbol, rows.filter((r) => r.t <= session), adjMode, TODAY());
  if (!incoming.n) {
    stats.empty++;
    return 'empty';
  }

  // A provider that will not say how its prices are adjusted cannot be stored:
  // every later sync would have to guess, and guessing is what produced the
  // fabricated 50% gaps this gate exists to stop.
  if (adjMode === ADJ.UNKNOWN) {
    stats.rejected = (stats.rejected ?? 0) + 1;
    return 'empty';
  }

  // A batch has to be consistent with ITSELF, not only with what is stored.
  //
  // checkContinuity compares an incoming batch against the bars it overlaps, so
  // it catches everything that happens *between* two fetches — a split, a
  // dividend, a change of provider. It cannot see a series that arrives already
  // broken, because there is nothing to compare a single response against.
  //
  // That case is real and was found in live data: Yahoo serves MNST, which
  // split 2:1, with some bars adjusted and some not inside one response. The
  // closes flip between ~47 and ~95 on ordinary volume. Every downstream
  // consumer reads that as a series of 95% moves.
  //
  // Refusing is the right answer rather than storing it and flagging it. A
  // symbol with no local data is skipped by the scanner and shows up in the
  // sync report; a symbol with fabricated 95% moves produces High Tight Flags
  // and Episodic Pivots that look exactly like the real thing.
  const selfBreaks = findAdjustmentBreaks(incoming);
  if (selfBreaks.length) {
    stats.inconsistent = stats.inconsistent ?? [];
    if (stats.inconsistent.length < 50) {
      stats.inconsistent.push(
        `${symbol}: ${selfBreaks.length} unexplained jump${selfBreaks.length === 1 ? '' : 's'}` +
        ` (first ${selfBreaks[0].ratio}x on day ${selfBreaks[0].day})`,
      );
    }
    stats.rejected = (stats.rejected ?? 0) + 1;
    return 'inconsistent';
  }

  const existing = rebuild ? null : readSeries(symbol);

  if (existing) {
    const cont = checkContinuity(existing, incoming);
    if (!cont.ok) {
      stats.discontinuities = stats.discontinuities ?? [];
      if (stats.discontinuities.length < 50) stats.discontinuities.push(`${symbol}: ${cont.reason}`);
      stats.rebuilt = (stats.rebuilt ?? 0) + 1;
      return 'refetch';
    }
  }

  const merged = truncateAfter(existing ? mergeSeries(existing, incoming) : incoming, session);
  merged.symbol = symbol;
  merged.adjMode = adjMode;
  merged.adjEpoch = TODAY();
  writeSeries(merged);
  stats.bars += incoming.n;
  if (existing) {
    stats.updated++;
    return 'updated';
  }
  stats.created++;
  return 'created';
}

// ─────────────────────────────────────────────────────────────────────────────
// Housekeeping
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Drop stored symbols that no longer pass the universe filter.
 *
 * Refuses to run when the keep-list is implausibly small relative to what is
 * stored. `prune` builds that list from universe.json, and every reader of that
 * file falls back to [] when it cannot be parsed — so a truncated or missing
 * universe would have handed this function an empty set and had it delete the
 * entire store, one symbol at a time, reporting success.
 *
 * A real prune removes the tail of a universe that has drifted, which is tens
 * or hundreds of names. Anything that would remove most of the store is a bug
 * upstream, not a housekeeping job.
 */
export function pruneStore(keepSymbols, { maxFraction = 0.5 } = {}) {
  const keep = new Set(keepSymbols);
  const stored = listStoredSymbols();
  const doomed = stored.filter((sym) => !keep.has(sym));

  if (stored.length && doomed.length > stored.length * maxFraction) {
    throw new Error(
      `Refusing to prune ${doomed.length} of ${stored.length} stored symbols — the keep-list holds only ` +
      `${keep.size}. That is a failed universe read, not a housekeeping job.`,
    );
  }

  let removed = 0;
  for (const sym of doomed) {
    deleteSeries(sym);
    removed++;
  }
  return removed;
}

/** Everything the UI needs to describe the local store. */
/** Memoised against the store's write counter — see storeGeneration. */
let statusCache = null;

export function storeStatus() {
  const generation = storeGeneration();
  if (statusCache?.generation === generation) return statusCache.value;

  const meta = readMeta();
  const headers = readHeaders();
  const size = storeSize();

  let minFirst = Infinity;
  let maxLast = -Infinity;
  let totalBars = 0;
  let stale = 0;
  let unknownBasis = 0;
  const session = lastCompletedSession();
  const byMode = {};

  for (const h of headers.values()) {
    if (h.firstDay < minFirst) minFirst = h.firstDay;
    if (h.lastDay > maxLast) maxLast = h.lastDay;
    totalBars += h.n;
    if (h.lastDay < session - 3) stale++;
    const mode = h.adjMode ?? ADJ.UNKNOWN;
    if (mode === ADJ.UNKNOWN) unknownBasis++;
    byMode[ADJ_LABEL[mode] ?? mode] = (byMode[ADJ_LABEL[mode] ?? mode] ?? 0) + 1;
  }

  const value = {
    symbols: headers.size,
    totalBars,
    bytes: size.bytes,
    firstDay: Number.isFinite(minFirst) ? minFirst : null,
    lastDay: Number.isFinite(maxLast) ? maxLast : null,
    // Bars behind the last completed session, not behind the wall clock.
    staleSymbols: stale,
    lastSession: session,
    // Symbols whose price basis was never recorded. These are rebuilt on the
    // next sync; until then nothing may be appended to them.
    unknownBasis,
    adjustmentModes: byMode,
    lastSync: meta.lastSync ?? 0,
    lastFullSync: meta.lastFullSync ?? 0,
    selected: meta.selected?.length ?? 0,
  };

  statusCache = { generation, value };
  return value;
}

/**
 * Sweep the whole store for the damage an unvalidated sync leaves behind.
 *
 * This exists because "the data looks fine" is not a claim the app was
 * previously able to make about itself. A stale split factor produces a large
 * one-day move on ordinary volume whose ratio sits on a small integer — a
 * shape that essentially never occurs naturally — and a provider splice
 * produces a persistent offset. Neither is visible in the header, so the only
 * way to know is to read every bar.
 *
 * @returns {{symbols:number, unknownBasis:string[], suspect:Array, ordering:string[],
 *            emptyOrShort:string[], clean:boolean}}
 */
export function validateStore({ onProgress } = {}) {
  const symbols = listStoredSymbols();
  const unknownBasis = [];
  const suspect = [];
  const ordering = [];
  const emptyOrShort = [];
  let done = 0;

  for (const symbol of symbols) {
    const s = readSeries(symbol);
    done++;
    if (done % 200 === 0) {
      onProgress?.({ phase: 'validate', done, total: symbols.length, message: `Validating ${symbol}` });
    }
    if (!s || s.n === 0) {
      emptyOrShort.push(symbol);
      continue;
    }
    if ((s.adjMode ?? ADJ.UNKNOWN) === ADJ.UNKNOWN) unknownBasis.push(symbol);

    for (let i = 1; i < s.n; i++) {
      if (s.t[i] <= s.t[i - 1]) {
        ordering.push(`${symbol}: day ${s.t[i]} not after ${s.t[i - 1]}`);
        break;
      }
    }

    const breaks = findAdjustmentBreaks(s);
    for (const b of breaks) suspect.push({ symbol, ...b });
  }

  onProgress?.({ phase: 'done', done: symbols.length, total: symbols.length, message: 'Validation complete' });

  return {
    symbols: symbols.length,
    unknownBasis,
    suspect,
    ordering,
    emptyOrShort,
    clean: unknownBasis.length === 0 && suspect.length === 0 && ordering.length === 0,
  };
}
