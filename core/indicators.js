/**
 * Indicator engine.
 *
 * Everything here is computed ONCE per symbol into Float64Arrays indexed by bar,
 * so a detector running at bar i is an O(1) lookup rather than an O(n) rescan.
 * That is what makes a 6 000-symbol x 750-bar walk-forward backtest finish in
 * seconds instead of hours.
 *
 * Hard rule for every function in this file: the value at index i may only
 * depend on bars 0..i. No lookahead, ever — a single peeking indicator silently
 * turns a backtest into fiction.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Moving averages
// ─────────────────────────────────────────────────────────────────────────────

/** Simple moving average. out[i] = NaN until i >= period-1. */
export function sma(src, period) {
  const n = src.length;
  const out = new Float64Array(n).fill(NaN);
  if (period <= 0 || n < period) return out;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += src[i];
    if (i >= period) sum -= src[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/** Exponential moving average, seeded with the first `period` SMA. */
export function ema(src, period) {
  const n = src.length;
  const out = new Float64Array(n).fill(NaN);
  if (period <= 0 || n < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += src[i];
  out[period - 1] = sum / period;
  for (let i = period; i < n; i++) out[i] = src[i] * k + out[i - 1] * (1 - k);
  return out;
}

/** Rolling maximum over `period` bars, inclusive of i. */
export function rollingMax(src, period) {
  return rollingExtreme(src, period, true);
}

/** Rolling minimum over `period` bars, inclusive of i. */
export function rollingMin(src, period) {
  return rollingExtreme(src, period, false);
}

/** Monotonic-deque rolling extreme — O(n) regardless of window size. */
function rollingExtreme(src, period, wantMax) {
  const n = src.length;
  const out = new Float64Array(n).fill(NaN);
  const dq = new Int32Array(n);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < n; i++) {
    while (tail > head && dq[head] <= i - period) head++;
    while (tail > head) {
      const last = src[dq[tail - 1]];
      if (wantMax ? last <= src[i] : last >= src[i]) tail--;
      else break;
    }
    dq[tail++] = i;
    if (i >= period - 1) out[i] = src[dq[head]];
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Volatility / range
// ─────────────────────────────────────────────────────────────────────────────

/** True range per bar. tr[0] = h[0] - l[0]. */
export function trueRange(h, l, c) {
  const n = c.length;
  const out = new Float64Array(n);
  out[0] = h[0] - l[0];
  for (let i = 1; i < n; i++) {
    const a = h[i] - l[i];
    const b = Math.abs(h[i] - c[i - 1]);
    const d = Math.abs(l[i] - c[i - 1]);
    out[i] = Math.max(a, b, d);
  }
  return out;
}

/** Wilder-smoothed ATR. */
export function atr(h, l, c, period = 14) {
  const tr = trueRange(h, l, c);
  const n = tr.length;
  const out = new Float64Array(n).fill(NaN);
  if (n < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += tr[i];
  out[period - 1] = sum / period;
  for (let i = period; i < n; i++) out[i] = (out[i - 1] * (period - 1) + tr[i]) / period;
  return out;
}

/**
 * ADR% — average daily range as a percentage, the Quillamaggie volatility
 * screen. Mean of (high/low) over `period` bars, minus 1, times 100.
 */
export function adrPct(h, l, period = 20) {
  const n = h.length;
  const ratio = new Float64Array(n);
  for (let i = 0; i < n; i++) ratio[i] = l[i] > 0 ? h[i] / l[i] : 1;
  const m = sma(ratio, period);
  const out = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) out[i] = Number.isNaN(m[i]) ? NaN : (m[i] - 1) * 100;
  return out;
}

/** ATR as a percentage of close. */
export function atrPct(h, l, c, period = 14) {
  const a = atr(h, l, c, period);
  const out = new Float64Array(c.length).fill(NaN);
  for (let i = 0; i < c.length; i++) out[i] = c[i] > 0 ? (a[i] / c[i]) * 100 : NaN;
  return out;
}

/** Rolling standard deviation of daily returns, annualised to a percentage. */
export function realizedVol(c, period = 20) {
  const n = c.length;
  const r = new Float64Array(n);
  for (let i = 1; i < n; i++) r[i] = c[i - 1] > 0 ? Math.log(c[i] / c[i - 1]) : 0;
  const out = new Float64Array(n).fill(NaN);
  for (let i = period; i < n; i++) {
    let sum = 0;
    for (let k = i - period + 1; k <= i; k++) sum += r[k];
    const mean = sum / period;
    let sq = 0;
    for (let k = i - period + 1; k <= i; k++) sq += (r[k] - mean) ** 2;
    out[i] = Math.sqrt(sq / (period - 1)) * Math.sqrt(252) * 100;
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Trend / momentum
// ─────────────────────────────────────────────────────────────────────────────

/** Percent change of `src` over `lookback` bars. */
export function rocPct(src, lookback) {
  const n = src.length;
  const out = new Float64Array(n).fill(NaN);
  for (let i = lookback; i < n; i++) {
    const p = src[i - lookback];
    out[i] = p > 0 ? ((src[i] - p) / p) * 100 : NaN;
  }
  return out;
}

/** Slope of a least-squares fit over `period` bars, expressed as %/bar of the fit mean. */
export function linRegSlopePct(src, period) {
  const n = src.length;
  const out = new Float64Array(n).fill(NaN);
  if (n < period) return out;
  // x = 0..period-1, precomputed sums
  const sx = (period * (period - 1)) / 2;
  const sxx = ((period - 1) * period * (2 * period - 1)) / 6;
  const denom = period * sxx - sx * sx;
  for (let i = period - 1; i < n; i++) {
    let sy = 0;
    let sxy = 0;
    for (let k = 0; k < period; k++) {
      const y = src[i - period + 1 + k];
      sy += y;
      sxy += k * y;
    }
    const slope = (period * sxy - sx * sy) / denom;
    const mean = sy / period;
    out[i] = mean > 0 ? (slope / mean) * 100 : NaN;
  }
  return out;
}

/** Wilder RSI. */
export function rsi(c, period = 14) {
  const n = c.length;
  const out = new Float64Array(n).fill(NaN);
  if (n <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = c[i] - c[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  out[period] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (let i = period + 1; i < n; i++) {
    const d = c[i] - c[i - 1];
    gain = (gain * (period - 1) + (d > 0 ? d : 0)) / period;
    loss = (loss * (period - 1) + (d < 0 ? -d : 0)) / period;
    out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

/** Average Directional Index — trend strength, direction-agnostic. */
export function adx(h, l, c, period = 14) {
  const n = c.length;
  const out = new Float64Array(n).fill(NaN);
  if (n < period * 2) return out;

  const tr = trueRange(h, l, c);
  const plusDM = new Float64Array(n);
  const minusDM = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    const up = h[i] - h[i - 1];
    const dn = l[i - 1] - l[i];
    plusDM[i] = up > dn && up > 0 ? up : 0;
    minusDM[i] = dn > up && dn > 0 ? dn : 0;
  }

  let atrS = 0;
  let pS = 0;
  let mS = 0;
  for (let i = 1; i <= period; i++) {
    atrS += tr[i];
    pS += plusDM[i];
    mS += minusDM[i];
  }

  const dx = new Float64Array(n).fill(NaN);
  // Wilder's first smoothed value belongs to bar `period`, where the seed sums
  // end. Starting the recursion one bar later skipped it and left every value
  // fractionally behind a reference implementation.
  for (let i = period; i < n; i++) {
    atrS = atrS - atrS / period + tr[i];
    pS = pS - pS / period + plusDM[i];
    mS = mS - mS / period + minusDM[i];
    if (atrS <= 0) continue;
    const pdi = (pS / atrS) * 100;
    const mdi = (mS / atrS) * 100;
    const sum = pdi + mdi;
    dx[i] = sum > 0 ? (Math.abs(pdi - mdi) / sum) * 100 : 0;
  }

  let first = -1;
  let acc = 0;
  let cnt = 0;
  for (let i = period; i < n; i++) {
    if (Number.isNaN(dx[i])) continue;
    acc += dx[i];
    cnt++;
    if (cnt === period) {
      first = i;
      out[i] = acc / period;
      break;
    }
  }
  if (first < 0) return out;
  for (let i = first + 1; i < n; i++) {
    if (Number.isNaN(dx[i])) continue;
    out[i] = (out[i - 1] * (period - 1) + dx[i]) / period;
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Volume
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Volume ratio vs its own average — the single most useful volume feature.
 * out[i] = v[i] / SMA(v, period)[i-1]  (yesterday's average, so a huge day does
 * not dilute its own ratio).
 */
export function volumeRatio(v, period = 50) {
  const avg = sma(v, period);
  const n = v.length;
  const out = new Float64Array(n).fill(NaN);
  // A zero-volume bar is a hole in the feed, not a session nobody traded. It
  // used to yield a ratio of 0 and drag the trailing mean down for `period`
  // bars afterwards; NaN keeps it out of the comparison entirely.
  for (let i = 1; i < n; i++) out[i] = avg[i - 1] > 0 && v[i] > 0 ? v[i] / avg[i - 1] : NaN;
  return out;
}

/**
 * Up/down volume ratio over `period` bars: volume on up days divided by volume
 * on down days. Above ~1.3 means accumulation, below ~0.8 distribution.
 */
export function upDownVolume(c, v, period = 50) {
  const n = c.length;
  const out = new Float64Array(n).fill(NaN);
  for (let i = period; i < n; i++) {
    let up = 0;
    let dn = 0;
    for (let k = i - period + 1; k <= i; k++) {
      if (c[k] >= c[k - 1]) up += v[k];
      else dn += v[k];
    }
    // No down-day volume at all in fifty sessions means the window is not
    // measurable, usually because the feed has holes. Returning a hard 3 here
    // manufactured a strong accumulation reading out of missing data and fed it
    // to the evidence model as though it had been observed.
    out[i] = dn > 0 && up > 0 ? up / dn : NaN;
  }
  return out;
}

/**
 * Volume dry-up: the recent average volume relative to the base average.
 * Values well below 1 mean supply has been exhausted — the classic tell that a
 * base is ready to break rather than roll over.
 */
export function volumeDryUp(v, recent = 5, base = 50) {
  const rAvg = sma(v, recent);
  const bAvg = sma(v, base);
  const n = v.length;
  const out = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) out[i] = bAvg[i] > 0 ? rAvg[i] / bAvg[i] : NaN;
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Relative strength vs a benchmark
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The relative-strength line: stock close divided by benchmark close, rebased
 * to 100 at the first shared bar. `bench` must already be aligned to the same
 * bar indexes as `c` (see alignBenchmark).
 */
export function rsLine(c, benchClose) {
  const n = c.length;
  const out = new Float64Array(n).fill(NaN);
  let base = NaN;
  for (let i = 0; i < n; i++) {
    if (!(benchClose[i] > 0) || !(c[i] > 0)) continue;
    const r = c[i] / benchClose[i];
    if (Number.isNaN(base)) base = r;
    out[i] = (r / base) * 100;
  }
  return out;
}

/**
 * IBD-style weighted relative performance: 40% of the most recent quarter plus
 * 20% for each of the three prior quarters. Returned as a raw number; the
 * scanner converts it into a 1-99 rank across the whole universe.
 */
export function weightedPerf(c, q = 63) {
  const n = c.length;
  const out = new Float64Array(n).fill(NaN);
  for (let i = q * 4; i < n; i++) {
    const p0 = c[i];
    const p1 = c[i - q];
    const p2 = c[i - q * 2];
    const p3 = c[i - q * 3];
    const p4 = c[i - q * 4];
    if (!(p1 > 0 && p2 > 0 && p3 > 0 && p4 > 0)) continue;
    out[i] = 0.4 * (p0 / p1) + 0.2 * (p1 / p2) + 0.2 * (p2 / p3) + 0.2 * (p3 / p4);
  }
  return out;
}

/**
 * Align a benchmark series onto a stock's bar timeline.
 * Returns a Float64Array of benchmark closes indexed like the stock's bars,
 * carrying the last known benchmark close forward across missing days.
 */
export function alignBenchmark(stockT, benchT, benchC) {
  const n = stockT.length;
  const out = new Float64Array(n).fill(NaN);
  let j = 0;
  let last = NaN;
  for (let i = 0; i < n; i++) {
    while (j < benchT.length && benchT[j] <= stockT[i]) {
      last = benchC[j];
      j++;
    }
    out[i] = last;
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Swing structure
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Causal swing pivots. A bar is a pivot high at index i once `right` later bars
 * have failed to exceed it — so the pivot is only *known* at i + right, which
 * is exactly when out[i + right] is set. This keeps pattern detection honest.
 *
 * @returns {{highs:Int32Array, lows:Int32Array}} for each bar index, the index
 *          of the pivot confirmed on that bar, or -1.
 */
export function swingPivots(h, l, left = 3, right = 3) {
  const n = h.length;
  const highs = new Int32Array(n).fill(-1);
  const lows = new Int32Array(n).fill(-1);
  for (let i = left; i < n - right; i++) {
    let isHigh = true;
    let isLow = true;
    for (let k = i - left; k <= i + right; k++) {
      if (k === i) continue;
      if (h[k] >= h[i]) isHigh = false;
      if (l[k] <= l[i]) isLow = false;
      if (!isHigh && !isLow) break;
    }
    if (isHigh) highs[i + right] = i;
    if (isLow) lows[i + right] = i;
  }
  return { highs, lows };
}

/** Collect confirmed pivot indexes at or before bar i, most recent first. */
export function pivotsBefore(pivotArr, i, max = 8) {
  const out = [];
  for (let k = i; k >= 0 && out.length < max; k--) {
    if (pivotArr[k] >= 0) out.push(pivotArr[k]);
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Bundle
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Compute every indicator a detector might need, once.
 * @param {object} s   Series from store.js
 * @param {Float64Array|null} benchClose  benchmark closes aligned to s.t
 */
export function computeIndicators(s, benchClose = null) {
  const { h, l, c, v, o } = s;

  const ma10 = sma(c, 10);
  const ma20 = sma(c, 20);
  const ma50 = sma(c, 50);
  const ma150 = sma(c, 150);
  const ma200 = sma(c, 200);
  const ema21 = ema(c, 21);

  const ind = {
    n: s.n,
    ma10,
    ma20,
    ma50,
    ma150,
    ma200,
    ema21,
    ma50Slope: linRegSlopePct(ma50, 20),
    ma200Slope: linRegSlopePct(ma200, 20),
    ma20Slope: linRegSlopePct(ma20, 10),

    atr14: atr(h, l, c, 14),
    atrPct14: atrPct(h, l, c, 14),
    adr20: adrPct(h, l, 20),
    vol20: realizedVol(c, 20),
    vol60: realizedVol(c, 60),

    rsi14: rsi(c, 14),
    adx14: adx(h, l, c, 14),

    hi20: rollingMax(h, 20),
    hi50: rollingMax(h, 50),
    hi52w: rollingMax(h, 252),
    lo20: rollingMin(l, 20),
    lo50: rollingMin(l, 50),
    lo52w: rollingMin(l, 252),

    volAvg20: sma(v, 20),
    volAvg50: sma(v, 50),
    volRatio: volumeRatio(v, 50),
    volDryUp: volumeDryUp(v, 5, 50),
    upDownVol: upDownVolume(c, v, 50),

    roc5: rocPct(c, 5),
    roc21: rocPct(c, 21),
    roc63: rocPct(c, 63),
    roc126: rocPct(c, 126),
    roc252: rocPct(c, 252),

    dollarVol: (() => {
      const dv = new Float64Array(s.n);
      for (let i = 0; i < s.n; i++) dv[i] = c[i] * v[i];
      return sma(dv, 20);
    })(),
  };

  ind.pivots = swingPivots(h, l, 3, 3);

  if (benchClose) {
    ind.benchClose = benchClose;
    ind.rsLine = rsLine(c, benchClose);
    ind.rsLineHi = rollingMax(ind.rsLine, 63);
    ind.weightedPerf = weightedPerf(c, 63);
    // Relative performance vs benchmark over three horizons.
    ind.relPerf21 = relPerf(c, benchClose, 21);
    ind.relPerf63 = relPerf(c, benchClose, 63);
    ind.relPerf126 = relPerf(c, benchClose, 126);
  }

  // Distance from the 52-week high, as a negative percentage.
  ind.distHigh = new Float64Array(s.n).fill(NaN);
  for (let i = 0; i < s.n; i++) {
    const hi = ind.hi52w[i];
    ind.distHigh[i] = hi > 0 ? ((c[i] - hi) / hi) * 100 : NaN;
  }

  // Distance above the 52-week low, as a positive percentage.
  ind.aboveLow = new Float64Array(s.n).fill(NaN);
  for (let i = 0; i < s.n; i++) {
    const lo = ind.lo52w[i];
    ind.aboveLow[i] = lo > 0 ? ((c[i] - lo) / lo) * 100 : NaN;
  }

  // Where the close sits inside the day's range (1 = closed on the high).
  ind.closeRangePos = new Float64Array(s.n).fill(NaN);
  for (let i = 0; i < s.n; i++) {
    const r = h[i] - l[i];
    ind.closeRangePos[i] = r > 0 ? (c[i] - l[i]) / r : 0.5;
  }

  // Gap versus the prior close, in percent.
  ind.gapPct = new Float64Array(s.n).fill(0);
  for (let i = 1; i < s.n; i++) {
    ind.gapPct[i] = c[i - 1] > 0 ? ((o[i] - c[i - 1]) / c[i - 1]) * 100 : 0;
  }

  return ind;
}

function relPerf(c, bench, lookback) {
  const n = c.length;
  const out = new Float64Array(n).fill(NaN);
  for (let i = lookback; i < n; i++) {
    const cp = c[i - lookback];
    const bp = bench[i - lookback];
    if (!(cp > 0) || !(bp > 0) || !(bench[i] > 0)) continue;
    out[i] = (c[i] / cp - bench[i] / bp) * 100;
  }
  return out;
}

/** Minervini's minimum relative-strength rank. */
export const TREND_TEMPLATE_MIN_RS = 70;

/** How many conditions the full template holds. */
export const TREND_TEMPLATE_SIZE = 9;

/**
 * Minervini's trend template, evaluated at bar i.
 *
 * All nine conditions, in the order he states them:
 *
 *   1  price above the 150-day moving average
 *   2  price above the 200-day
 *   3  the 150-day above the 200-day
 *   4  the 200-day trending up — measured over 20 bars, his "at least one month"
 *   5  the 50-day above both the 150-day and the 200-day
 *   6  price above the 50-day
 *   7  price at least 30% above its 52-week low
 *   8  price within 25% of its 52-week high
 *   9  relative-strength rank of 70 or better
 *
 * The ninth was missing. Eight conditions were implemented and the ninth —
 * which is the one that separates a stock merely in an uptrend from a market
 * leader — was left to the scoring layer, so "passes the trend template" could
 * be true of a name lagging the index. Relative strength is not an optional
 * extra in this screen; it is the point of it.
 *
 * `rsRank` is the universe-wide 1-99 rank. Pass it. When it is absent the
 * ninth condition cannot be evaluated and is counted as unmet, because a
 * template that quietly grades itself out of eight is how this went wrong.
 *
 * `minRs` is the bar that rank has to clear, and it is a parameter rather than
 * a constant because 70 is Minervini's floor, not a law. A scan set to demand
 * RS 85 should have its template demand 85 too — otherwise the ninth condition
 * is answering a different question from the one on screen.
 *
 * @param {number} [rsRank] universe-wide relative-strength rank, 1-99
 * @param {number} [minRs]  the rank to clear; defaults to Minervini's 70
 */
export function trendTemplate(s, ind, i, rsRank = null, minRs = TREND_TEMPLATE_MIN_RS) {
  const c = s.c[i];
  const f = {
    aboveMA150: c > ind.ma150[i],
    aboveMA200: c > ind.ma200[i],
    ma150AboveMA200: ind.ma150[i] > ind.ma200[i],
    ma200Rising: ind.ma200Slope[i] > 0,
    ma50AboveBoth: ind.ma50[i] > ind.ma150[i] && ind.ma50[i] > ind.ma200[i],
    aboveMA50: c > ind.ma50[i],
    above52wLowBy30: ind.aboveLow[i] >= 30,
    within25OfHigh: ind.distHigh[i] >= -25,
    // Named for the default rather than the value in force, so the key stays
    // stable for the evidence model's feature buckets.
    rsRank70: Number.isFinite(rsRank) && rsRank >= (minRs > 0 ? minRs : TREND_TEMPLATE_MIN_RS),
  };
  let count = 0;
  for (const k in f) if (f[k] === true) count++;
  return {
    flags: f,
    count,
    size: TREND_TEMPLATE_SIZE,
    minRs: minRs > 0 ? minRs : TREND_TEMPLATE_MIN_RS,
    pass: count === TREND_TEMPLATE_SIZE,
  };
}
