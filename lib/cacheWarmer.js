/**
 * Background cache warmer.
 *
 * When a scan result is served from cache and the cache is > WARM_THRESHOLD
 * minutes old, this module kicks off a silent background re-scan so the
 * next user gets a fresh result instantly.
 *
 * Usage (in scan-stream.js):
 *   import { maybeWarm } from '../../lib/cacheWarmer';
 *   maybeWarm(cacheKey, scanParams);
 */

import { cache }               from './cache.js';
import { fetchNasdaqStocks }   from './nasdaqList.js';
import { fetchAllQuotes, fetchHistoricalBatch, fetchBenchmark } from './dataFetcher.js';
import { runScanner }          from './scanner.js';

const WARM_THRESHOLD_MS = 10 * 60 * 1000; // Re-warm when cache is > 10 min old
const warming           = new Set();       // Track in-progress warm jobs

export function maybeWarm(cacheKey, params) {
  const entry = cache.getRaw(cacheKey);
  if (!entry) return;                                           // No entry → nothing to warm
  if (Date.now() - entry.createdAt < WARM_THRESHOLD_MS) return; // Still fresh
  if (warming.has(cacheKey)) return;                           // Already warming

  warming.add(cacheKey);
  console.log(`[cacheWarmer] Background refresh for ${cacheKey}`);

  // Fire-and-forget — don't await
  warmAsync(cacheKey, params).finally(() => warming.delete(cacheKey));
}

async function warmAsync(cacheKey, params) {
  try {
    const stocks = await fetchNasdaqStocks();

    const minDollarVol = Number(params.minDollarVolume) || 1_000_000;
    const minPx        = params.minPrice === '' ? 0       : Number(params.minPrice);
    const maxPx        = params.maxPrice === '' ? Infinity : Number(params.maxPrice);

    // Phase 1: batch quote pre-filter
    const quotes      = await fetchAllQuotes(stocks);
    const preFiltered = stocks.filter(s => {
      const q = quotes.get(s.symbol);
      if (!q) return false;
      return q.dollarVol >= minDollarVol * 0.5 &&
             q.price     >= minPx &&
             (maxPx === Infinity || q.price <= maxPx);
    });

    // Phase 2: fetch history + QQQ benchmark in parallel
    const [stockData, benchCandles] = await Promise.all([
      fetchHistoricalBatch(preFiltered),
      fetchBenchmark('QQQ'),
    ]);

    const result = runScanner(stockData, benchCandles, {
      minPrice:         minPx,
      maxPrice:         maxPx,
      minADR:           Number(params.minADR)           || 6,
      minDollarVolume:  minDollarVol,
      percentileCutoff: Number(params.percentileCutoff) || 93,
      requireStage2:    params.requireStage2 === 'true',
      minRS:            params.minRS === '' ? 0 : Number(params.minRS) || 0,
      maxDistFromHigh:  params.maxDistFromHigh === '' ? Infinity : Number(params.maxDistFromHigh) || Infinity,
    });

    const payload = {
      ...result,
      cachedAt:        new Date().toISOString(),
      scanDurationSec: 0,
      fromCache:       false,
    };

    cache.set(cacheKey, payload, 15 * 60 * 1000);
    console.log(`[cacheWarmer] Done — ${cacheKey}`);
  } catch (err) {
    console.error('[cacheWarmer] Error:', err.message);
  }
}
