/**
 * Nasdaq public API — no key required.
 *
 *   /api/quote/{sym}/historical    daily OHLCV, up to ~10 years
 *   /api/screener/stocks           last sale + market cap for a whole exchange
 *
 * Role in the chain: Yahoo's backup for history, and the primary source of
 * market caps (nothing else free gives them in bulk).
 *
 * Caveat worth knowing: these bars are NOT split-adjusted, so `ac` is set equal
 * to `c`. The sync layer prefers Yahoo for history precisely because Yahoo
 * returns a real adjusted close; Nasdaq is the fallback when Yahoo throttles.
 */

import { fetchRetry, toEpochDay, epochDayToISO } from '../util.js';
import { USER_AGENT } from '../config.js';
import { ADJ } from '../store.js';

const BASE = 'https://api.nasdaq.com/api';

export const id = 'nasdaq';
export const label = 'Nasdaq public API (no key)';
export const needsKey = false;
export const capabilities = { daily: true, quotes: false, bulkDaily: false, intraday: false, fundamentals: true };

/**
 * These bars are raw exchange prints. `ac` is set equal to `c` because there
 * is nothing to adjust with, so a series built from them sits on a different
 * price basis from every other provider's and may not be spliced onto one.
 */
export const adjustment = ADJ.NONE;

export const toVendor = (sym) => sym.replace(/\./g, '.');

const headers = () => ({
  'User-Agent': USER_AGENT,
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: 'https://www.nasdaq.com/',
});

const money = (s) => {
  const n = parseFloat(String(s ?? '').replace(/[$,()]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

/** 'MM/DD/YYYY' -> epoch day */
function usDateToEpochDay(s) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(s ?? '').trim());
  if (!m) return NaN;
  return Math.floor(Date.UTC(+m[3], +m[1] - 1, +m[2]) / 86400000);
}

export async function daily(symbol, { fromDay, toDay } = {}) {
  const from = epochDayToISO(fromDay ?? toEpochDay(Date.now()) - 365 * 5);
  const to = epochDayToISO(toDay ?? toEpochDay(Date.now()));
  const url =
    `${BASE}/quote/${encodeURIComponent(toVendor(symbol))}/historical` +
    `?assetclass=stocks&fromdate=${from}&todate=${to}&limit=9999`;

  const resp = await fetchRetry(url, { headers: headers() }, { retries: 2, timeoutMs: 20000 });
  if (resp.status === 404) return [];
  if (!resp.ok) throw new Error(`nasdaq HTTP ${resp.status}`);

  const json = await resp.json();
  const rows = json?.data?.tradesTable?.rows;
  if (!Array.isArray(rows)) return [];

  const out = [];
  for (const r of rows) {
    const t = usDateToEpochDay(r.date);
    const c = money(r.close);
    const h = money(r.high);
    const l = money(r.low);
    if (!Number.isFinite(t) || !(c > 0) || !(h > 0) || !(l > 0)) continue;
    out.push({ t, o: money(r.open) || c, h, l, c, v: money(r.volume), ac: c });
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

/**
 * Whole-exchange snapshot: symbol, name, last sale, market cap.
 * One request per exchange, so this is how the app gets market caps for
 * thousands of names without a paid fundamentals feed.
 * @returns {Promise<Map<string,{price:number,marketCap:number,name:string,changePct:number}>>}
 */
export async function screener(exchange = 'nasdaq') {
  const url = `${BASE}/screener/stocks?tableonly=true&limit=25000&exchange=${encodeURIComponent(exchange)}`;
  const resp = await fetchRetry(url, { headers: headers() }, { retries: 2, timeoutMs: 30000 });
  if (!resp.ok) throw new Error(`nasdaq screener HTTP ${resp.status}`);
  const json = await resp.json();
  const rows = json?.data?.table?.rows ?? [];

  const out = new Map();
  for (const r of rows) {
    const symbol = String(r.symbol ?? '').trim().toUpperCase().replace(/\^/g, '.');
    if (!symbol) continue;
    out.set(symbol, {
      name: r.name ?? symbol,
      price: money(r.lastsale),
      marketCap: money(r.marketCap),
      changePct: money(r.pctchange),
    });
  }
  return out;
}

/** Market caps for several exchanges merged into one map. */
export async function marketCaps(exchanges = ['nasdaq', 'nyse', 'amex']) {
  const merged = new Map();
  for (const ex of exchanges) {
    try {
      const m = await screener(ex);
      for (const [k, v] of m) if (!merged.has(k)) merged.set(k, v);
    } catch (err) {
      console.warn(`[nasdaq] screener ${ex} failed: ${err.message}`);
    }
  }
  return merged;
}

export async function health() {
  try {
    const rows = await daily('AAPL', { fromDay: toEpochDay(Date.now()) - 20 });
    return { ok: rows.length > 0, detail: `${rows.length} bars` };
  } catch (err) {
    return { ok: false, detail: err.message };
  }
}
