/**
 * Yahoo Finance data fetcher — direct HTTP, no library.
 *
 * Two-phase strategy:
 *   1. fetchAllQuotes()      — price+volume snapshot for pre-filtering (100/req)
 *   2. fetchHistoricalBatch() — 12-month OHLCV per symbol
 *
 * Also exports fetchBenchmark() for QQQ (used for RS Rating).
 */

const HIST_BATCH_SIZE = 25;
const HIST_DELAY_MS   = 150;
const QUOTE_BATCH     = 100;

const YF_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122 Safari/537.36',
  Accept: 'application/json',
};

// ─── Batch quotes (phase 1 pre-filter) ────────────────────────────────────

async function fetchQuoteBatch(symbols) {
  const url =
    `https://query1.finance.yahoo.com/v7/finance/quote` +
    `?symbols=${symbols.join(',')}` +
    `&fields=regularMarketPrice,regularMarketVolume,regularMarketChangePercent`;
  try {
    const resp = await fetch(url, { headers: YF_HEADERS, signal: AbortSignal.timeout(10_000) });
    if (!resp.ok) return new Map();
    const json = await resp.json();
    const out  = new Map();
    for (const q of (json?.quoteResponse?.result ?? [])) {
      const price  = q.regularMarketPrice  ?? 0;
      const volume = q.regularMarketVolume ?? 0;
      out.set(q.symbol, { price, volume, dollarVol: price * volume });
    }
    return out;
  } catch { return new Map(); }
}

export async function fetchAllQuotes(stocks, onProgress) {
  const out   = new Map();
  const total = stocks.length;
  for (let i = 0; i < total; i += QUOTE_BATCH) {
    const batch = stocks.slice(i, i + QUOTE_BATCH).map(s => s.symbol);
    const res   = await fetchQuoteBatch(batch);
    res.forEach((v, k) => out.set(k, v));
    onProgress?.(Math.min(i + QUOTE_BATCH, total), total);
    if (i + QUOTE_BATCH < total) await sleep(120);
  }
  return out;
}

// ─── Full OHLCV history (phase 2) ─────────────────────────────────────────

// 12mo gives ~252 trading days — enough for MA200 + RS calculations
const YF_HIST = (ticker) =>
  `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}` +
  `?interval=1d&range=12mo&includePrePost=false&events=`;

async function fetchHistory(ticker) {
  try {
    const resp = await fetch(YF_HIST(ticker), {
      headers: YF_HEADERS,
      signal: AbortSignal.timeout(9_000),
    });
    if (!resp.ok) return null;
    const json   = await resp.json();
    const result = json?.chart?.result?.[0];
    if (!result) return null;

    const { timestamp }                      = result;
    const { open, high, low, close, volume } = result.indicators.quote[0];
    if (!timestamp || timestamp.length < 22) return null;

    const candles = [];
    for (let i = 0; i < timestamp.length; i++) {
      if (high[i] == null || low[i] == null || close[i] == null ||
          volume[i] == null || low[i] <= 0) continue;
      candles.push({
        date: new Date(timestamp[i] * 1000),
        open: open[i], high: high[i], low: low[i],
        close: close[i], volume: volume[i],
      });
    }
    return candles.length >= 22 ? candles : null;
  } catch { return null; }
}

export async function fetchHistoricalBatch(stocks, onProgress, isAborted) {
  const results = [];
  const total   = stocks.length;
  for (let i = 0; i < total; i += HIST_BATCH_SIZE) {
    if (isAborted?.()) break;
    const batch   = stocks.slice(i, i + HIST_BATCH_SIZE);
    const settled = await Promise.allSettled(
      batch.map(async s => {
        const candles = await fetchHistory(s.symbol);
        return candles ? { symbol: s.symbol, name: s.name, candles } : null;
      }),
    );
    settled.forEach(r => { if (r.status === 'fulfilled' && r.value) results.push(r.value); });
    onProgress?.(Math.min(i + HIST_BATCH_SIZE, total), total);
    if (i + HIST_BATCH_SIZE < total) await sleep(HIST_DELAY_MS);
  }
  return results;
}

// ─── Benchmark (QQQ) for RS Rating ────────────────────────────────────────

/**
 * Fetch QQQ candles — used as the market benchmark for RS Rating.
 * Returns candle array or empty array on failure.
 */
export async function fetchBenchmark(symbol = 'QQQ') {
  try {
    const candles = await fetchHistory(symbol);
    return candles ?? [];
  } catch { return []; }
}

// ─────────────────────────────────────────────────────────────────────────────

const sleep = ms => new Promise(r => setTimeout(r, ms));
