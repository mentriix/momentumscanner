/**
 * Tiingo — requires a (free) API token.
 *
 * Included because Tiingo's end-of-day history is the cleanest free-tier data
 * available: properly adjusted, survivorship-aware back to the 1990s, and
 * without Yahoo's occasional bad prints. One symbol per request, so it is a
 * quality source rather than a speed source.
 *
 * Token: https://www.tiingo.com/account/api/token
 */

import { fetchRetry, toEpochDay, epochDayToISO } from '../util.js';
import { getSettings } from '../config.js';
import { ADJ } from '../store.js';

const BASE = 'https://api.tiingo.com/tiingo/daily';

export const id = 'tiingo';
export const label = 'Tiingo (key, cleanest EOD)';
export const needsKey = true;
export const capabilities = { daily: true, quotes: false, bulkDaily: false, intraday: false };

/** adjOpen/High/Low/Close/Volume are split and dividend adjusted at source. */
export const adjustment = ADJ.SPLIT_DIV;

export const toVendor = (sym) => sym.replace(/\./g, '-');

function token() {
  const t = getSettings().apiKeys.tiingo;
  if (!t) throw new Error('Tiingo API token not configured');
  return t;
}

export function configured() {
  return Boolean(getSettings().apiKeys.tiingo);
}

export async function daily(symbol, { fromDay, toDay } = {}) {
  const params = new URLSearchParams({
    startDate: epochDayToISO(fromDay ?? toEpochDay(Date.now()) - 365 * 5),
    endDate: epochDayToISO(toDay ?? toEpochDay(Date.now())),
    format: 'json',
    resampleFreq: 'daily',
  });
  const resp = await fetchRetry(
    `${BASE}/${encodeURIComponent(toVendor(symbol))}/prices?${params}`,
    { headers: { Authorization: `Token ${token()}`, 'Content-Type': 'application/json' } },
    { retries: 2, timeoutMs: 15000 },
  );
  if (resp.status === 404) return [];
  if (!resp.ok) throw new Error(`tiingo HTTP ${resp.status}`);

  const json = await resp.json();
  return (Array.isArray(json) ? json : [])
    .filter((b) => b.close > 0)
    .map((b) => ({
      t: toEpochDay(Date.parse(b.date)),
      o: b.adjOpen ?? b.open,
      h: b.adjHigh ?? b.high,
      l: b.adjLow ?? b.low,
      c: b.adjClose ?? b.close,
      v: b.adjVolume ?? b.volume ?? 0,
      ac: b.adjClose ?? b.close,
    }));
}

export async function health() {
  try {
    if (!configured()) return { ok: false, detail: 'no API token' };
    const rows = await daily('AAPL', { fromDay: toEpochDay(Date.now()) - 15 });
    return { ok: rows.length > 0, detail: `${rows.length} bars` };
  } catch (err) {
    return { ok: false, detail: err.message };
  }
}
