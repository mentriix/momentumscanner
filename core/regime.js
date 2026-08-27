/**
 * Market regime.
 *
 * Momentum breakouts are regime-dependent to a degree that dwarfs most other
 * factors: the same VCP that pays 3R in a healthy tape gives back 1R when the
 * index is under its 50-day and breadth is collapsing. The backtester slices
 * every trade by the regime it was taken in, and the live scanner shows the
 * current reading, so the user can see whether the tape is paying for risk at
 * all right now.
 *
 * Inputs are the benchmark series plus (optionally) a breadth series computed
 * from the whole universe.
 */

import { computeIndicators } from './indicators.js';
import { ramp, clamp } from './util.js';

export const REGIME = {
  RISK_ON: 'RISK_ON',
  NEUTRAL: 'NEUTRAL',
  RISK_OFF: 'RISK_OFF',
};

/**
 * Distribution days: sessions in the last `window` bars where the index closed
 * lower on higher volume than the day before. O'Neil's institutional-selling
 * count; five or more inside a month is the classic warning.
 */
export function distributionDays(s, i, window = 25) {
  let count = 0;
  for (let k = Math.max(1, i - window + 1); k <= i; k++) {
    if (s.c[k] < s.c[k - 1] * 0.998 && s.v[k] > s.v[k - 1]) count++;
  }
  return count;
}

/**
 * Follow-through style momentum: consecutive higher closes on rising volume in
 * the last few sessions, used to catch turns off a low.
 */
export function followThrough(s, ind, i) {
  if (i < 5) return false;
  return s.c[i] > ind.ma20[i] && ind.roc5[i] > 1.5 && s.v[i] > ind.volAvg20[i];
}

/**
 * Build a per-bar regime timeline for the benchmark.
 * @param {object} bench   benchmark Series
 * @param {Float64Array|null} breadthPct  percentage of the universe above its
 *        50-day MA, aligned to the benchmark bars (optional but valuable)
 * @returns {{score:Float64Array,label:string[],detail:object[]}}
 */
export function buildRegimeTimeline(bench, breadthPct = null) {
  const ind = computeIndicators(bench, null);
  const n = bench.n;
  const score = new Float64Array(n).fill(50);
  const label = new Array(n).fill(REGIME.NEUTRAL);
  const detail = new Array(n);

  for (let i = 0; i < n; i++) {
    const c = bench.c[i];
    const aboveMA50 = c > ind.ma50[i];
    const aboveMA200 = c > ind.ma200[i];
    const ma50Rising = ind.ma50Slope[i] > 0;
    const ma200Rising = ind.ma200Slope[i] > 0;
    const dd = ind.distHigh[i];
    const dist = distributionDays(bench, i, 25);
    const breadth = breadthPct ? breadthPct[i] : NaN;

    let sc =
      (aboveMA50 ? 18 : 0) +
      (aboveMA200 ? 16 : 0) +
      (ma50Rising ? 12 : 0) +
      (ma200Rising ? 8 : 0) +
      ramp(dd, -20, 0) * 16 +
      (1 - ramp(dist, 2, 8)) * 14;

    sc += Number.isFinite(breadth) ? ramp(breadth, 25, 70) * 16 : 8;

    score[i] = clamp(sc, 0, 100);
    label[i] = score[i] >= 62 ? REGIME.RISK_ON : score[i] >= 38 ? REGIME.NEUTRAL : REGIME.RISK_OFF;
    detail[i] = {
      aboveMA50,
      aboveMA200,
      ma50Rising,
      ma200Rising,
      drawdownPct: dd,
      distributionDays: dist,
      breadthPct: Number.isFinite(breadth) ? breadth : null,
    };
  }

  return { score, label, detail, ind };
}

/**
 * Percentage of a universe trading above its own 50-day moving average, per
 * bar, aligned to `refT` (the benchmark's bar days).
 *
 * Deliberately computes its own 50-bar mean instead of taking a precomputed
 * indicator bundle: holding full indicator sets for several thousand symbols
 * at once costs well over a gigabyte, while this needs one Float64Array per
 * symbol at a time and is discarded immediately.
 *
 * @param {Map<string,object>} seriesMap  symbol to Series
 * @param {Int32Array} refT               reference bar days
 * @param {number} period                 moving-average length
 */
export function computeBreadth(seriesMap, refT, period = 50, { maxStaleDays = 7 } = {}) {
  const n = refT.length;
  const above = new Float64Array(n);
  const total = new Float64Array(n);

  for (const s of seriesMap.values()) {
    if (s.n < period) continue;

    // Rolling mean of close, computed once per symbol.
    const ma = new Float64Array(s.n).fill(NaN);
    let sum = 0;
    for (let k = 0; k < s.n; k++) {
      sum += s.c[k];
      if (k >= period) sum -= s.c[k - period];
      if (k >= period - 1) ma[k] = sum / period;
    }

    let j = 0;
    for (let i = 0; i < n; i++) {
      while (j + 1 < s.n && s.t[j + 1] <= refT[i]) j++;
      if (s.t[j] > refT[i]) continue;
      // Once a symbol's data ends — delisted, halted, or simply failed to sync
      // — `j` pins at its final bar and it kept casting the same above/below
      // vote for every later day, forever. Let it expire.
      if (refT[i] - s.t[j] > maxStaleDays) continue;
      const m = ma[j];
      if (!(m > 0)) continue;
      total[i]++;
      if (s.c[j] > m) above[i]++;
    }
  }

  const pct = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) if (total[i] >= 20) pct[i] = (above[i] / total[i]) * 100;
  return pct;
}

/** Human-readable summary of the regime at bar i. */
export function describeRegime(timeline, i) {
  const d = timeline.detail[i] ?? {};
  const parts = [];
  parts.push(d.aboveMA50 ? 'index above 50MA' : 'index below 50MA');
  parts.push(d.aboveMA200 ? 'above 200MA' : 'below 200MA');
  if (Number.isFinite(d.drawdownPct)) parts.push(`${d.drawdownPct.toFixed(1)}% from high`);
  parts.push(`${d.distributionDays} distribution days`);
  if (d.breadthPct != null) parts.push(`${d.breadthPct.toFixed(0)}% above 50MA`);
  return {
    label: timeline.label[i],
    score: Math.round(timeline.score[i]),
    summary: parts.join(' · '),
    detail: d,
  };
}
