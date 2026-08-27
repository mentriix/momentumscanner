/**
 * Provider registry + fallback chain.
 *
 * Callers never talk to a provider directly. They ask this module, which walks
 * the user's configured chain in order, skips providers that are missing keys,
 * and falls through on error. A provider that fails repeatedly is benched for
 * the rest of the process so one dead source cannot stall a whole sync.
 */

import * as yahoo from './yahoo.js';
import * as nasdaq from './nasdaq.js';
import * as alpaca from './alpaca.js';
import * as polygon from './polygon.js';
import * as tiingo from './tiingo.js';
import { getSettings } from '../config.js';
import { ADJ } from '../store.js';

export const REGISTRY = { yahoo, nasdaq, alpaca, polygon, tiingo };

export const PROVIDER_INFO = Object.values(REGISTRY).map((p) => ({
  id: p.id,
  label: p.label,
  needsKey: p.needsKey,
  capabilities: p.capabilities,
  adjustment: p.adjustment ?? ADJ.UNKNOWN,
}));

/** Consecutive-failure counters; a provider is benched at 6. */
const strikes = new Map();
const BENCH_AT = 6;

export function resetStrikes() {
  strikes.clear();
}

function available(p) {
  if (!p) return false;
  if ((strikes.get(p.id) ?? 0) >= BENCH_AT) return false;
  if (p.needsKey && typeof p.configured === 'function' && !p.configured()) return false;
  return true;
}

/** The active provider chain, filtered to usable entries. */
export function chain(capability) {
  const ids = getSettings().providers ?? ['yahoo', 'nasdaq'];
  return ids
    .map((id) => REGISTRY[id])
    .filter((p) => available(p) && (!capability || p.capabilities?.[capability]));
}

/** The single best provider for a capability, or null. */
export function best(capability) {
  return chain(capability)[0] ?? null;
}

function strike(p, err) {
  const n = (strikes.get(p.id) ?? 0) + 1;
  strikes.set(p.id, n);
  if (n === BENCH_AT) {
    console.warn(`[providers] benching ${p.id} after ${n} failures — last: ${err?.message}`);
  }
}

/**
 * Daily bars for one symbol, trying each provider in order.
 * Returns [] when every provider says the symbol simply has no data,
 * and throws only when all of them errored.
 *
 * The `adjustment` field is not decoration. Providers disagree about what a
 * close means — see each module's `adjustment` export — and the sync layer
 * needs to know which convention produced these rows before it may append
 * them to a file written under a different one.
 *
 * @returns {Promise<{rows:Array, source:string|null, adjustment:number}>}
 */
export async function daily(symbol, range) {
  const providers = chain('daily');
  if (!providers.length) throw new Error('no data provider available — check Settings');

  let lastErr = null;
  let sawEmpty = false;
  for (const p of providers) {
    try {
      const rows = await p.daily(symbol, range);
      if (rows && rows.length) {
        strikes.set(p.id, 0);
        return { rows, source: p.id, adjustment: p.adjustment ?? ADJ.UNKNOWN };
      }
      sawEmpty = true;
    } catch (err) {
      lastErr = err;
      strike(p, err);
    }
  }
  if (sawEmpty) return { rows: [], source: null, adjustment: ADJ.UNKNOWN };
  throw lastErr ?? new Error(`no data for ${symbol}`);
}

/**
 * Multi-symbol daily bars. Uses a provider's batch path when it has one
 * (Alpaca), otherwise the caller should fall back to per-symbol `daily`.
 * @returns {Promise<Map<string, Array>|null>} null when no batch provider exists
 */
export async function dailyMany(symbols, range, opts) {
  for (const p of chain('daily')) {
    if (typeof p.dailyMany !== 'function') continue;
    try {
      const m = await p.dailyMany(symbols, { ...range, ...opts });
      if (m && m.size) {
        strikes.set(p.id, 0);
        return { map: m, source: p.id, adjustment: p.adjustment ?? ADJ.UNKNOWN };
      }
    } catch (err) {
      strike(p, err);
    }
  }
  return null;
}

/** Last price/volume snapshot for many symbols. Merges partial results. */
export async function quotes(symbols, opts) {
  const merged = new Map();
  for (const p of chain('quotes')) {
    if (typeof p.quotes !== 'function') continue;
    const missing = symbols.filter((s) => !merged.has(s));
    if (!missing.length) break;
    try {
      const m = await p.quotes(missing, opts ?? {});
      for (const [k, v] of m) merged.set(k, v);
      if (m.size) strikes.set(p.id, 0);
    } catch (err) {
      strike(p, err);
    }
  }
  return merged;
}

/** Run every registered provider's reachability probe. */
export async function healthAll() {
  const out = [];
  for (const p of Object.values(REGISTRY)) {
    const configuredOk = !p.needsKey || (typeof p.configured === 'function' && p.configured());
    if (!configuredOk) {
      out.push({ id: p.id, label: p.label, ok: false, detail: 'API key not set', needsKey: p.needsKey });
      continue;
    }
    const r = await p.health();
    out.push({ id: p.id, label: p.label, needsKey: p.needsKey, ...r });
  }
  return out;
}
