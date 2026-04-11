/**
 * POST /api/scan
 *
 * Body: { minPrice, maxPrice, minADR, minDollarVolume, percentileCutoff }
 *
 * Returns: { tab1M, tab3M, tab6M, totalScanned, afterBaseFilters, cachedAt }
 *
 * Cache: results are stored in-memory for 15 minutes per unique parameter set.
 * Bust the cache by appending ?bust=1 to the request.
 */

import { fetchNasdaqStocks } from '../../lib/nasdaqList';
import { fetchHistoricalBatch } from '../../lib/dataFetcher';
import { runScanner } from '../../lib/scanner';
import { cache } from '../../lib/cache';

// Next.js default body size is 1 MB — fine for our JSON payloads.
export const config = {
  api: { responseLimit: '16mb' },
};

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Use POST.' });
  }

  const {
    minPrice = 0,
    maxPrice = '',
    minADR = 6,
    minDollarVolume = 1_000_000,
    percentileCutoff = 93,
    bust = false,
  } = req.body ?? {};

  // Build a cache key from all parameters that affect results
  const cacheKey = `scan_${minPrice}_${maxPrice}_${minADR}_${minDollarVolume}_${percentileCutoff}`;

  if (!bust) {
    const cached = cache.get(cacheKey);
    if (cached) {
      console.log(`[scan] Cache hit — ${cacheKey}`);
      return res.status(200).json({ ...cached, fromCache: true });
    }
  }

  try {
    const t0 = Date.now();

    // ── 1. Get Nasdaq stock list (with pre-filtering) ─────────────────────
    console.log('[scan] Fetching Nasdaq stock list…');
    const stocks = await fetchNasdaqStocks();
    console.log(`[scan] ${stocks.length} stocks to scan`);

    // ── 2. Fetch historical OHLCV for each stock ──────────────────────────
    console.log('[scan] Fetching historical data…');
    let fetched = 0;
    const stockData = await fetchHistoricalBatch(stocks, (done, total) => {
      fetched = done;
      if (done % 50 === 0 || done === total) {
        console.log(`[scan] Progress: ${done}/${total}`);
      }
    });
    console.log(`[scan] Got data for ${stockData.length}/${stocks.length} stocks`);

    // ── 3. Apply filters and calculate percentile ranks ───────────────────
    console.log('[scan] Running filters…');
    const result = runScanner(stockData, {
      minPrice: minPrice === '' ? 0 : Number(minPrice),
      maxPrice: maxPrice === '' ? Infinity : Number(maxPrice),
      minADR: Number(minADR),
      minDollarVolume: Number(minDollarVolume),
      percentileCutoff: Number(percentileCutoff),
    });

    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(
      `[scan] Done in ${elapsed}s — ` +
        `1M:${result.tab1M.length}, 3M:${result.tab3M.length}, 6M:${result.tab6M.length}`,
    );

    const payload = {
      ...result,
      cachedAt: new Date().toISOString(),
      scanDurationSec: Number(elapsed),
      fromCache: false,
    };

    // Cache for 15 minutes
    cache.set(cacheKey, payload, 15 * 60 * 1000);

    return res.status(200).json(payload);
  } catch (err) {
    console.error('[scan] Fatal error:', err);
    return res.status(500).json({ error: err.message ?? 'Unknown error during scan' });
  }
}
