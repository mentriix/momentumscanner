/**
 * Yahoo Finance provider — no API key.
 *
 * Two endpoints:
 *   v8/finance/chart/{sym}  daily OHLCV + adjclose (one symbol per request)
 *   v7/finance/quote        last price/volume for up to ~100 symbols per request
 *
 * v7/quote now requires a crumb + cookie for many client IPs, so the quote path
 * degrades gracefully: if it fails we fall back to a 1-day chart request, which
 * has never required auth.
 */

import { fetchRetry, toEpochDay, pool } from '../util.js';
import { USER_AGENT } from '../config.js';
import { ADJ } from '../store.js';

const HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
let hostIdx = 0;
const nextHost = () => HOSTS[hostIdx++ % HOSTS.length];

const headers = () => ({
  'User-Agent': USER_AGENT,
  Accept: 'application/json,text/plain,*/*',
  'Accept-Language': 'en-US,en;q=0.9',
});

export const id = 'yahoo';
export const label = 'Yahoo Finance';
export const needsKey = false;
export const capabilities = { daily: true, quotes: true, bulkDaily: false, intraday: true };

/**
 * v8/chart returns a raw close plus an adjclose carrying both splits and
 * dividends, and `daily` puts that adjclose in `ac`. store.applyAdjustment
 * back-adjusts O/H/L/V onto it, so the stored basis is split+dividend.
 */
export const adjustment = ADJ.SPLIT_DIV;

/** Yahoo wants BRK.B as BRK-B. */
export const toVendor = (sym) => sym.replace(/\./g, '-');
const fromVendor = (sym) => sym;

/**
 * Daily bars for one symbol.
 * @param {string} symbol
 * @param {{fromDay?:number, toDay?:number}} range epoch-day bounds (inclusive)
 * @returns {Promise<Array<{t,o,h,l,c,v,ac}>|null>}
 */
export async function daily(symbol, { fromDay, toDay } = {}) {
  const p1 = fromDay ? Math.max(0, (fromDay - 5) * 86400) : Math.floor(Date.parse('2005-01-01') / 1000);
  const p2 = toDay ? (toDay + 1) * 86400 : Math.floor(Date.now() / 1000) + 86400;

  const url =
    `${nextHost()}/v8/finance/chart/${encodeURIComponent(toVendor(symbol))}` +
    `?period1=${p1}&period2=${p2}&interval=1d&includePrePost=false&events=div%2Csplit`;

  const resp = await fetchRetry(url, { headers: headers() }, { retries: 2, timeoutMs: 12000 });
  if (!resp.ok) {
    if (resp.status === 404) return []; // delisted / bad ticker: not an error, just empty
    throw new Error(`yahoo chart HTTP ${resp.status}`);
  }

  const json = await resp.json();
  const r = json?.chart?.result?.[0];
  if (!r?.timestamp) return [];

  const q = r.indicators?.quote?.[0] ?? {};
  const adj = r.indicators?.adjclose?.[0]?.adjclose ?? null;
  const rows = [];
  for (let i = 0; i < r.timestamp.length; i++) {
    const c = q.close?.[i];
    const h = q.high?.[i];
    const l = q.low?.[i];
    if (c == null || h == null || l == null || !(l > 0)) continue;
    rows.push({
      t: toEpochDay(r.timestamp[i] * 1000),
      o: q.open?.[i] ?? c,
      h,
      l,
      c,
      v: q.volume?.[i] ?? 0,
      ac: adj?.[i] ?? c,
    });
  }
  return rows;
}

/**
 * Last price + volume for many symbols.
 * Tries the batch quote endpoint first, then falls back to per-symbol
 * 1-day chart calls (slower but always available).
 * @returns {Promise<Map<string,{price:number,volume:number,dollarVol:number,changePct:number}>>}
 */
export async function quotes(symbols, { concurrency = 8, onProgress } = {}) {
  const out = new Map();
  const batches = [];
  for (let i = 0; i < symbols.length; i += 100) batches.push(symbols.slice(i, i + 100));

  let batchOk = 0;
  let done = 0;
  await pool(batches, 4, async (batch) => {
    const url =
      `${nextHost()}/v7/finance/quote?symbols=${batch.map(toVendor).map(encodeURIComponent).join(',')}` +
      `&fields=regularMarketPrice,regularMarketVolume,regularMarketChangePercent,averageDailyVolume3Month,marketCap`;
    try {
      const resp = await fetchRetry(url, { headers: headers() }, { retries: 1, timeoutMs: 10000 });
      if (!resp.ok) return;
      const json = await resp.json();
      const list = json?.quoteResponse?.result ?? [];
      if (!list.length) return;
      batchOk++;
      for (const q of list) {
        const price = q.regularMarketPrice ?? 0;
        const volume = q.regularMarketVolume ?? q.averageDailyVolume3Month ?? 0;
        out.set(fromVendor(q.symbol.replace(/-/g, '.')), {
          price,
          volume,
          dollarVol: price * volume,
          changePct: q.regularMarketChangePercent ?? 0,
          marketCap: q.marketCap ?? 0,
        });
      }
    } catch {
      /* fall through to the chart fallback below */
    } finally {
      done += batch.length;
      onProgress?.(Math.min(done, symbols.length), symbols.length);
    }
  });

  if (out.size >= symbols.length * 0.5) return out;

  // Fallback: the batch endpoint is gated for this IP. Use 1-day chart calls.
  const missing = symbols.filter((s) => !out.has(s));
  let done2 = 0;
  await pool(missing, concurrency, async (sym) => {
    try {
      const url = `${nextHost()}/v8/finance/chart/${encodeURIComponent(toVendor(sym))}?range=5d&interval=1d`;
      const resp = await fetchRetry(url, { headers: headers() }, { retries: 1, timeoutMs: 9000 });
      if (!resp.ok) return;
      const j = await resp.json();
      const r = j?.chart?.result?.[0];
      const meta = r?.meta;
      if (!meta) return;
      const q = r.indicators?.quote?.[0] ?? {};
      const last = (q.close ?? []).filter((x) => x != null).pop() ?? meta.regularMarketPrice ?? 0;
      const vol = (q.volume ?? []).filter((x) => x != null).pop() ?? 0;
      const prev = meta.chartPreviousClose ?? meta.previousClose ?? last;
      out.set(sym, {
        price: last,
        volume: vol,
        dollarVol: last * vol,
        changePct: prev > 0 ? ((last - prev) / prev) * 100 : 0,
        marketCap: 0,
      });
    } catch {
      /* symbol unavailable */
    } finally {
      onProgress?.(symbols.length - missing.length + ++done2, symbols.length);
    }
  });

  return out;
}

/** Cheap reachability probe used by the settings screen. */
export async function health() {
  try {
    const rows = await daily('AAPL', { fromDay: toEpochDay(Date.now()) - 10 });
    return { ok: Array.isArray(rows) && rows.length > 0, detail: `${rows?.length ?? 0} bars` };
  } catch (err) {
    return { ok: false, detail: err.message };
  }
}
