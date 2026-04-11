/**
 * GET /api/scan-stream — SSE endpoint
 *
 * Pipeline (optimised):
 *   1. Nasdaq stock list (~1100 stocks)
 *   2. Batch quote pre-filter  — fetch price+volume for 100 stocks/request
 *      Discards ~65% that would never pass dollar-volume / price filters
 *   3. Full OHLCV history      — only for the ~350 survivors
 *   4. Scanner filters + percentile ranking
 *
 * Events: status | progress | result | error
 */

import { fetchNasdaqStocks } from '../../lib/nasdaqList';
import { fetchNYSEStocks }   from '../../lib/nyseList';
import { fetchAllQuotes, fetchHistoricalBatch, fetchBenchmark } from '../../lib/dataFetcher';
import { runScanner }                                            from '../../lib/scanner';
import { cache }                                from '../../lib/cache';
import { maybeWarm }                            from '../../lib/cacheWarmer';

export const config = { api: { responseLimit: false } };

export default async function handler(req, res) {
  res.setHeader('Content-Type',      'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control',     'no-cache, no-transform');
  res.setHeader('Connection',        'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const ping = setInterval(() => { if (!res.destroyed) res.write(': ping\n\n'); }, 20_000);
  const send = (event, data) => {
    if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  let aborted = false;
  req.on('close', () => { aborted = true; });

  try {
    const {
      minPrice         = '',
      maxPrice         = '',
      minADR           = '6',
      minDollarVolume  = '1000000',
      percentileCutoff = '93',
      requireStage2    = 'false',
      minRS            = '0',
      maxDistFromHigh  = '',
      exchange         = 'nasdaq',
      bust             = 'false',
    } = req.query;

    const params = { minPrice, maxPrice, minADR, minDollarVolume, percentileCutoff, requireStage2, minRS, maxDistFromHigh, exchange };
    const cacheKey = `v3_${exchange}_${minPrice}_${maxPrice}_${minADR}_${minDollarVolume}_${percentileCutoff}_${requireStage2}_${minRS}_${maxDistFromHigh}`;

    // ── Cache hit ───────────────────────────────────────────────────────────
    if (bust !== 'true') {
      const cached = cache.get(cacheKey);
      if (cached) {
        send('result', { ...cached, fromCache: true });
        // Trigger background refresh if cache is getting stale
        maybeWarm(cacheKey, params);
        res.end(); clearInterval(ping); return;
      }
    }

    const t0       = Date.now();
    const minPx    = minPrice  === '' ? 0        : Number(minPrice);
    const maxPx    = maxPrice  === '' ? Infinity  : Number(maxPrice);
    const minDVol  = Number(minDollarVolume);

    // ── 1. Stock list ───────────────────────────────────────────────────────
    const exchangeLabel = exchange === 'nyse' ? 'NYSE' : 'Nasdaq';
    send('status', { message: `Fetching ${exchangeLabel} stock list…` });
    const stocks = exchange === 'nyse' ? await fetchNYSEStocks() : await fetchNasdaqStocks();
    if (aborted) { res.end(); clearInterval(ping); return; }

    // ── 2. Batch quote pre-filter ───────────────────────────────────────────
    // Fetch current price+volume for all stocks (100 per request, ~11 calls)
    // and discard those that obviously won't pass dollar-volume / price filters.
    send('status', { message: `Pre-filtering ${stocks.length} stocks by volume…` });
    send('progress', { done: 0, total: stocks.length, phase: 'quotes' });

    const quotes = await fetchAllQuotes(
      stocks,
      (done, total) => send('progress', { done, total, phase: 'quotes' }),
    );

    // Use a 50% threshold to account for day-to-day volume variation
    const preFiltered = stocks.filter(s => {
      const q = quotes.get(s.symbol);
      if (!q) return true; // Keep if quote fetch failed (fetch history to be safe)
      return (
        q.dollarVol >= minDVol * 0.5 &&
        q.price     >= minPx   &&
        (maxPx === Infinity || q.price <= maxPx)
      );
    });

    const removed = stocks.length - preFiltered.length;
    send('status', {
      message: `Fetching history for ${preFiltered.length} stocks (${removed} removed by pre-filter)…`,
    });
    send('progress', { done: 0, total: preFiltered.length, phase: 'history' });

    if (aborted) { res.end(); clearInterval(ping); return; }

    // ── 3. Full OHLCV history + QQQ benchmark in parallel ─────────────────
    // QQQ fetch (~200ms) runs concurrently with the slow history batch (~15s)
    const [stockData, benchCandles] = await Promise.all([
      fetchHistoricalBatch(
        preFiltered,
        (done, total) => send('progress', { done, total, phase: 'history' }),
        () => aborted,
      ),
      fetchBenchmark('QQQ'),
    ]);

    if (aborted) { res.end(); clearInterval(ping); return; }

    // ── 5. Filter & rank ────────────────────────────────────────────────────
    send('status', { message: 'Applying filters & ranking…' });
    const result = runScanner(stockData, benchCandles, {
      minPrice:         minPx,
      maxPrice:         maxPx,
      minADR:           Number(minADR),
      minDollarVolume:  minDVol,
      percentileCutoff: Number(percentileCutoff),
      requireStage2:    requireStage2 === 'true',
      minRS:            minRS === '' ? 0 : Number(minRS),
      maxDistFromHigh:  maxDistFromHigh === '' ? Infinity : Number(maxDistFromHigh),
    });

    const elapsed = +((Date.now() - t0) / 1000).toFixed(1);
    const payload = {
      ...result,
      cachedAt:        new Date().toISOString(),
      scanDurationSec: elapsed,
      stocksPreFiltered: preFiltered.length,
      stocksRemoved:   removed,
      fromCache:       false,
    };

    console.log(
      `[scan] ${stocks.length} → ${preFiltered.length} (pre-filter) → ` +
      `${stockData.length} (history) in ${elapsed}s | ` +
      `1M:${result.tab1M.length} 3M:${result.tab3M.length} 6M:${result.tab6M.length}`,
    );

    cache.set(cacheKey, payload, 15 * 60 * 1000);
    send('result', payload);

  } catch (err) {
    console.error('[scan-stream]', err);
    send('error', { message: err.message ?? 'Scan error' });
  } finally {
    clearInterval(ping);
    res.end();
  }
}
