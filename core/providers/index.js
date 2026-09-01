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

/**
 * Consecutive-failure counters, and the clock a benched provider comes back on.
 *
 * A bench used to be permanent for the life of the process, and nothing ever
 * called `resetStrikes` — so six consecutive 429s from Yahoo, which is what a
 * few thousand history requests at concurrency 24 reliably produces, took the
 * provider out until the app was restarted. With every provider benched,
 * `daily` throws instantly for every symbol still in the queue, the sync burns
 * through its remaining few thousand names in seconds, and reports success.
 * Measured live: 2,403 of 3,380 symbols left sitting two sessions behind while
 * the Data screen said "Sync complete".
 *
 * Throttling is temporary, so the bench has to be too. Each bench doubles the
 * cooldown, and a single success clears the record — that turns a rate limit
 * into a pause instead of an outage.
 */
const strikes = new Map();
export const BENCH_AT = 6;
const BENCH_MS = 45_000;
const BENCH_MAX_MS = 10 * 60_000;

export function resetStrikes() {
  strikes.clear();
}

/** Provider ids currently sitting out, with the seconds left on each. */
export function benched(now = Date.now()) {
  const out = [];
  for (const [id, s] of strikes) {
    if (s.until > now) out.push({ id, secondsLeft: Math.ceil((s.until - now) / 1000) });
  }
  return out;
}

function record(id) {
  let s = strikes.get(id);
  if (!s) {
    s = { n: 0, until: 0, rounds: 0 };
    strikes.set(id, s);
  }
  return s;
}

/**
 * The bench state machine, as a pure function of the record and the clock, so
 * the arithmetic can be tested without waiting out a real cooldown.
 *
 * Mutates and returns `s`: one more strike, and once the limit is reached a
 * bench whose length doubles with every round the provider has already served.
 */
export function applyStrike(s, now) {
  s.n++;
  if (s.n < BENCH_AT) return s;
  s.rounds++;
  s.n = 0;
  s.until = now + Math.min(BENCH_MS * 2 ** (s.rounds - 1), BENCH_MAX_MS);
  return s;
}

/**
 * Whether a benched provider may be tried again, clearing an expired bench.
 *
 * `rounds` deliberately survives: a provider that is still throttled when its
 * cooldown ends earns a longer one, instead of being hammered every 45 seconds
 * for the rest of the run.
 */
export function benchClear(s, now) {
  if (!s || !s.until) return true;
  if (now < s.until) return false;
  s.until = 0;
  s.n = 0;
  return true;
}

function available(p, now = Date.now()) {
  if (!p) return false;
  if (!benchClear(strikes.get(p.id), now)) return false;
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
  const now = Date.now();
  const before = record(p.id).until;
  const s = applyStrike(record(p.id), now);
  if (s.until !== before) {
    console.warn(`[providers] benching ${p.id} for ${Math.round((s.until - now) / 1000)}s — last: ${err?.message}`);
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
        strikes.set(p.id, { n: 0, until: 0, rounds: 0 });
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
        strikes.set(p.id, { n: 0, until: 0, rounds: 0 });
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
      if (m.size) strikes.set(p.id, { n: 0, until: 0, rounds: 0 });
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
