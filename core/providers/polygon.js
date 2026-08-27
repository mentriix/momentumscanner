/**
 * Polygon.io — requires an API key.
 *
 * The killer endpoint here is the grouped daily aggregate:
 *
 *   /v2/aggs/grouped/locale/us/market/stocks/{date}
 *
 * ONE request returns the OHLCV of every US equity for that session. Building
 * three years of history for the whole market is ~750 requests total, and the
 * daily incremental update is a single request. Nothing else comes close.
 *
 * Free keys are limited to 5 requests/minute, so `bulkDaily` paces itself; a
 * paid key removes the wait. Keys: https://polygon.io/dashboard/api-keys
 */

import { fetchRetry, toEpochDay, sleep, epochDayToISO } from '../util.js';
import { getSettings } from '../config.js';
import { ADJ } from '../store.js';

const BASE = 'https://api.polygon.io';

export const id = 'polygon';
export const label = 'Polygon.io (key, bulk market snapshots)';
export const needsKey = true;
export const capabilities = { daily: true, quotes: true, bulkDaily: true, intraday: true };

/** `adjusted=true` applies splits only — Polygon does not adjust for dividends. */
export const adjustment = ADJ.SPLIT;

export const toVendor = (sym) => sym.replace(/\./g, '.');

function key() {
  const k = getSettings().apiKeys.polygon;
  if (!k) throw new Error('Polygon API key not configured');
  return k;
}

export function configured() {
  return Boolean(getSettings().apiKeys.polygon);
}

export async function daily(symbol, { fromDay, toDay } = {}) {
  const from = epochDayToISO(fromDay ?? toEpochDay(Date.now()) - 365 * 5);
  const to = epochDayToISO(toDay ?? toEpochDay(Date.now()));
  const url =
    `${BASE}/v2/aggs/ticker/${encodeURIComponent(toVendor(symbol))}/range/1/day/${from}/${to}` +
    `?adjusted=true&sort=asc&limit=50000&apiKey=${key()}`;

  const resp = await fetchRetry(url, {}, { retries: 2, timeoutMs: 20000, backoffMs: 2000 });
  if (resp.status === 404) return [];
  if (!resp.ok) throw new Error(`polygon HTTP ${resp.status}`);
  const json = await resp.json();
  return (json.results ?? [])
    .filter((b) => b.c > 0)
    .map((b) => ({ t: toEpochDay(b.t), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v ?? 0, ac: b.c }));
}

/**
 * Every US equity for one session, in one request.
 * @returns {Promise<Map<string,{t,o,h,l,c,v,ac}>>}
 */
export async function groupedDay(day) {
  const url =
    `${BASE}/v2/aggs/grouped/locale/us/market/stocks/${epochDayToISO(day)}` +
    `?adjusted=true&apiKey=${key()}`;
  const resp = await fetchRetry(url, {}, { retries: 2, timeoutMs: 30000, backoffMs: 3000 });
  if (!resp.ok) throw new Error(`polygon grouped HTTP ${resp.status}`);
  const json = await resp.json();
  const out = new Map();
  for (const b of json.results ?? []) {
    if (!(b.c > 0) || !b.T) continue;
    out.set(b.T.replace(/-/g, '.'), { t: toEpochDay(b.t), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v ?? 0, ac: b.c });
  }
  return out;
}

/**
 * Walk `days` sessions of grouped aggregates and pivot them into per-symbol row
 * arrays. Weekends/holidays come back empty and are skipped.
 * @returns {Promise<Map<string, Array>>}
 */
export async function bulkDaily(fromDay, toDay, { onProgress, paceMs = 13000, symbols } = {}) {
  const want = symbols ? new Set(symbols) : null;
  const out = new Map();
  const days = [];
  for (let d = fromDay; d <= toDay; d++) {
    const dow = new Date(d * 86400000).getUTCDay();
    if (dow === 0 || dow === 6) continue; // skip weekends; holidays return empty
    days.push(d);
  }

  for (let i = 0; i < days.length; i++) {
    try {
      const m = await groupedDay(days[i]);
      for (const [sym, row] of m) {
        if (want && !want.has(sym)) continue;
        const arr = out.get(sym) ?? [];
        arr.push(row);
        out.set(sym, arr);
      }
    } catch (err) {
      if (/HTTP 4(01|03)/.test(err.message)) throw err; // bad key: stop immediately
    }
    onProgress?.(i + 1, days.length);
    if (paceMs && i < days.length - 1) await sleep(paceMs);
  }
  return out;
}

export async function quotes(symbols) {
  const out = new Map();
  try {
    const url = `${BASE}/v2/snapshot/locale/us/markets/stocks/tickers?apiKey=${key()}`;
    const resp = await fetchRetry(url, {}, { retries: 1, timeoutMs: 30000 });
    if (!resp.ok) return out;
    const json = await resp.json();
    const want = new Set(symbols);
    for (const t of json.tickers ?? []) {
      const sym = (t.ticker ?? '').replace(/-/g, '.');
      if (!want.has(sym)) continue;
      const price = t.lastTrade?.p ?? t.day?.c ?? t.prevDay?.c ?? 0;
      const volume = t.day?.v || t.prevDay?.v || 0;
      if (!(price > 0)) continue;
      out.set(sym, {
        price,
        volume,
        dollarVol: price * volume,
        changePct: t.todaysChangePerc ?? 0,
        marketCap: 0,
      });
    }
  } catch {
    /* fall through */
  }
  return out;
}

export async function health() {
  try {
    if (!configured()) return { ok: false, detail: 'no API key' };
    const rows = await daily('AAPL', { fromDay: toEpochDay(Date.now()) - 15 });
    return { ok: rows.length > 0, detail: `${rows.length} bars` };
  } catch (err) {
    return { ok: false, detail: err.message };
  }
}
