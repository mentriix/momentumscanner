/**
 * Alpaca Market Data v2 — free tier, requires an API key/secret pair.
 *
 * The reason to plug this in: /v2/stocks/bars takes up to ~200 symbols in ONE
 * request and pages 10 000 bars at a time. Syncing a 3 000-name universe drops
 * from thousands of HTTP calls (Yahoo) to a few dozen. This is the fastest
 * daily-history source the app supports.
 *
 * Keys: https://app.alpaca.markets  (paper account keys work fine)
 */

import { fetchRetry, toEpochDay, chunk } from '../util.js';
import { getSettings } from '../config.js';
import { ADJ } from '../store.js';

const BASE = 'https://data.alpaca.markets/v2/stocks';
const SYMS_PER_REQ = 150;

export const id = 'alpaca';
export const label = 'Alpaca (key, fastest)';
export const needsKey = true;
export const capabilities = { daily: true, quotes: true, bulkDaily: true, intraday: true };

/** Requested with `adjustment: 'all'`, so the bars arrive split+dividend adjusted. */
export const adjustment = ADJ.SPLIT_DIV;

export const toVendor = (sym) => sym.replace(/\./g, '.');

function auth() {
  const { apiKeys } = getSettings();
  if (!apiKeys.alpaca || !apiKeys.alpacaSecret) throw new Error('Alpaca API key/secret not configured');
  return {
    'APCA-API-KEY-ID': apiKeys.alpaca,
    'APCA-API-SECRET-KEY': apiKeys.alpacaSecret,
    Accept: 'application/json',
  };
}

export function configured() {
  const { apiKeys } = getSettings();
  return Boolean(apiKeys.alpaca && apiKeys.alpacaSecret);
}

const isoDay = (day) => new Date(day * 86400000).toISOString().slice(0, 10);

/**
 * Multi-symbol daily bars. This is the interesting entry point — prefer it
 * over `daily()` whenever the caller has a list.
 * @returns {Promise<Map<string, Array<{t,o,h,l,c,v,ac}>>>}
 */
export async function dailyMany(symbols, { fromDay, toDay, onProgress } = {}) {
  const out = new Map();
  const start = isoDay(fromDay ?? toEpochDay(Date.now()) - 365 * 5);
  const end = isoDay(toDay ?? toEpochDay(Date.now()));
  const groups = chunk(symbols, SYMS_PER_REQ);
  let done = 0;

  for (const group of groups) {
    let pageToken = null;
    do {
      const params = new URLSearchParams({
        symbols: group.map(toVendor).join(','),
        timeframe: '1Day',
        start,
        end,
        limit: '10000',
        adjustment: 'all', // split + dividend adjusted
        feed: 'sip',
        sort: 'asc',
      });
      if (pageToken) params.set('page_token', pageToken);

      let resp = await fetchRetry(`${BASE}/bars?${params}`, { headers: auth() }, { retries: 2, timeoutMs: 30000 });
      if (resp.status === 403) {
        // Free plans are IEX-only; retry with the free feed before giving up.
        params.set('feed', 'iex');
        resp = await fetchRetry(`${BASE}/bars?${params}`, { headers: auth() }, { retries: 1, timeoutMs: 30000 });
      }
      if (!resp.ok) throw new Error(`alpaca HTTP ${resp.status}`);

      const json = await resp.json();
      for (const [sym, bars] of Object.entries(json.bars ?? {})) {
        const key = sym.replace(/-/g, '.');
        const arr = out.get(key) ?? [];
        for (const b of bars) {
          if (!(b.c > 0)) continue;
          arr.push({ t: toEpochDay(Date.parse(b.t)), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v ?? 0, ac: b.c });
        }
        out.set(key, arr);
      }
      pageToken = json.next_page_token ?? null;
    } while (pageToken);

    done += group.length;
    onProgress?.(done, symbols.length);
  }
  return out;
}

export async function daily(symbol, range = {}) {
  const m = await dailyMany([symbol], range);
  return m.get(symbol) ?? [];
}

/** Latest trade + daily bar for many symbols, in one request per 150 names. */
export async function quotes(symbols, { onProgress } = {}) {
  const out = new Map();
  const groups = chunk(symbols, SYMS_PER_REQ);
  let done = 0;

  for (const group of groups) {
    const params = new URLSearchParams({ symbols: group.map(toVendor).join(','), feed: 'iex' });
    try {
      const resp = await fetchRetry(`${BASE}/snapshots?${params}`, { headers: auth() }, { retries: 1, timeoutMs: 20000 });
      if (resp.ok) {
        const json = await resp.json();
        for (const [sym, snap] of Object.entries(json ?? {})) {
          const bar = snap?.dailyBar;
          const prev = snap?.prevDailyBar;
          const price = snap?.latestTrade?.p ?? bar?.c ?? 0;
          const volume = bar?.v ?? 0;
          if (!(price > 0)) continue;
          out.set(sym.replace(/-/g, '.'), {
            price,
            volume,
            dollarVol: price * volume,
            changePct: prev?.c > 0 ? ((price - prev.c) / prev.c) * 100 : 0,
            marketCap: 0,
          });
        }
      }
    } catch {
      /* fall back to another provider upstream */
    }
    done += group.length;
    onProgress?.(done, symbols.length);
  }
  return out;
}

export async function health() {
  try {
    if (!configured()) return { ok: false, detail: 'no API key' };
    const m = await dailyMany(['AAPL'], { fromDay: toEpochDay(Date.now()) - 10 });
    const n = m.get('AAPL')?.length ?? 0;
    return { ok: n > 0, detail: `${n} bars` };
  } catch (err) {
    return { ok: false, detail: err.message };
  }
}
