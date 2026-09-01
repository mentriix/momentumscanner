/**
 * Shared low-level helpers. No dependencies, no I/O.
 */

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Milliseconds in one day. */
export const DAY_MS = 86_400_000;

/** Convert a Date / ms timestamp to whole days since the Unix epoch (UTC). */
export function toEpochDay(d) {
  const ms = d instanceof Date ? d.getTime() : Number(d);
  return Math.floor(ms / DAY_MS);
}

/** Inverse of toEpochDay. */
export function fromEpochDay(day) {
  return new Date(day * DAY_MS);
}

/** 'YYYY-MM-DD' for an epoch-day number. */
export function epochDayToISO(day) {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** Epoch-day number for a 'YYYY-MM-DD' string. */
export function isoToEpochDay(iso) {
  return Math.floor(Date.parse(`${iso}T00:00:00Z`) / DAY_MS);
}

/** Clamp n into [lo, hi]. */
export const clamp = (n, lo, hi) => (n < lo ? lo : n > hi ? hi : n);

/** Map x from [inLo, inHi] onto [0, 1], clamped. Returns 0 when the range is degenerate. */
export function ramp(x, inLo, inHi) {
  if (!Number.isFinite(x) || inHi === inLo) return 0;
  return clamp((x - inLo) / (inHi - inLo), 0, 1);
}

/** True when v is a usable, finite number. */
export const num = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Run `worker` over `items` with at most `limit` promises in flight.
 * Results keep the input order. Rejections become `null` entries.
 */
export async function pool(items, limit, worker, onProgress) {
  const out = new Array(items.length).fill(null);
  let next = 0;
  let done = 0;

  async function run() {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      try {
        out[i] = await worker(items[i], i);
      } catch {
        out[i] = null;
      }
      onProgress?.(++done, items.length);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return out;
}

/** Split an array into chunks of at most `size`. */
export function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/**
 * How long the server itself said to wait, in ms, or null when it did not say.
 * `Retry-After` is either a delay in seconds or an HTTP date; both are capped,
 * because a provider asking for an hour is not a wait a sync can honour.
 */
function retryAfterMs(resp) {
  const raw = resp.headers?.get?.('retry-after');
  if (!raw) return null;
  const secs = Number(raw);
  const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(raw) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.min(ms, 30_000);
}

/**
 * fetch with a timeout and bounded retries on network errors / 429 / 5xx.
 * Returns the Response, or throws after the final attempt.
 */
export async function fetchRetry(url, opts = {}, { retries = 2, timeoutMs = 15_000, backoffMs = 600 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const resp = await fetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });
      if (resp.status === 429 || resp.status >= 500) {
        lastErr = new Error(`HTTP ${resp.status}`);
        if (attempt < retries) {
          // A rate limit is not a flaky connection. Retrying it 600ms later
          // just spends another request on the same refusal, and six of those
          // in a row is what benches the provider and strands the rest of the
          // sync. Wait what the server asks for, or seconds rather than
          // milliseconds when it does not say.
          await sleep(retryAfterMs(resp) ?? (resp.status === 429 ? 2500 : backoffMs) * 2 ** attempt);
          continue;
        }
      }
      return resp;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await sleep(backoffMs * 2 ** attempt);
    }
  }
  throw lastErr ?? new Error('fetch failed');
}

/** Percentile rank (0-100): fraction of `sorted` strictly below `value`. */
export function pctRank(sorted, value) {
  if (!sorted.length) return 0;
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return (lo / sorted.length) * 100;
}

export const sortedAsc = (values) => Float64Array.from(values).sort();

export function mean(a) {
  if (!a.length) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s / a.length;
}

export function stdev(a) {
  if (a.length < 2) return 0;
  const m = mean(a);
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - m) ** 2;
  return Math.sqrt(s / (a.length - 1));
}

export function median(a) {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export const round = (n, dp = 2) => {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
};
