/**
 * Shared geometry for the pattern detectors.
 *
 * Every function takes a bar index `i` and may only look at bars 0..i. The
 * detectors are run once per bar during a backtest, so anything expensive
 * belongs in indicators.js instead.
 */

import { clamp, ramp } from '../util.js';

export const STATE = {
  FORMING: 'FORMING',     // valid structure, price still away from the trigger
  IMMINENT: 'IMMINENT',   // coiled right under the trigger — this is the watchlist
  TRIGGERED: 'TRIGGERED', // broke the trigger on this bar
  EXTENDED: 'EXTENDED',   // already ran past the trigger; chasing it is the mistake
};

/** How close price must be to the pivot to count as IMMINENT, in ADR units. */
const IMMINENT_ADR_MULT = 1.5;
const IMMINENT_MAX_PCT = 4;
const EXTENDED_ADR_MULT = 2.5;

/**
 * Classify where price sits relative to the trigger.
 * `triggeredToday` is true when this bar's high actually traded through it.
 */
export function classifyState(s, ind, i, pivot) {
  const c = s.c[i];
  const adr = ind.adr20[i] > 0 ? ind.adr20[i] : 3;
  const distPct = ((pivot - c) / c) * 100;

  if (s.h[i] >= pivot) {
    // Broke today. If it also closed far above, treat it as extended instead —
    // a 10% gap through the pivot is not an entry, it is a chase.
    const beyond = ((c - pivot) / pivot) * 100;
    return beyond > adr * EXTENDED_ADR_MULT ? STATE.EXTENDED : STATE.TRIGGERED;
  }
  if (c > pivot) {
    const beyond = ((c - pivot) / pivot) * 100;
    return beyond > adr * EXTENDED_ADR_MULT ? STATE.EXTENDED : STATE.TRIGGERED;
  }
  if (distPct <= Math.min(adr * IMMINENT_ADR_MULT, IMMINENT_MAX_PCT)) return STATE.IMMINENT;
  return STATE.FORMING;
}

/** Percent distance from close to pivot; negative means price is already above. */
export const distToPivotPct = (s, i, pivot) => ((pivot - s.c[i]) / s.c[i]) * 100;

/**
 * Tightness of the last `len` bars: the average daily range over that window
 * divided by the stock's own 20-day ADR. Below 1 means the stock is quieter
 * than usual — the contraction that precedes a real move.
 */
export function tightness(s, ind, i, len = 10) {
  if (i < len) return NaN;
  let sum = 0;
  for (let k = i - len + 1; k <= i; k++) sum += s.l[k] > 0 ? (s.h[k] / s.l[k] - 1) * 100 : 0;
  const recent = sum / len;
  const adr = ind.adr20[i];
  return adr > 0 ? recent / adr : NaN;
}

/** Closing-price spread over the last `len` bars, as a percentage of the mean. */
export function closeSpreadPct(s, i, len = 10) {
  if (i < len) return NaN;
  let hi = -Infinity;
  let lo = Infinity;
  let sum = 0;
  for (let k = i - len + 1; k <= i; k++) {
    if (s.c[k] > hi) hi = s.c[k];
    if (s.c[k] < lo) lo = s.c[k];
    sum += s.c[k];
  }
  const mean = sum / len;
  return mean > 0 ? ((hi - lo) / mean) * 100 : NaN;
}

/**
 * Locate the consolidation that price is currently sitting in.
 *
 * Strategy: try several lookback windows, and for each, take the window's
 * highest high as a candidate ceiling. A window is a valid base when price has
 * spent the whole window under that ceiling, the drawdown from it is not
 * catastrophic, and the ceiling is not so old that it has become irrelevant.
 * Candidates are scored and the best one wins.
 *
 * @returns {null|{startIdx,endIdx,len,high,highIdx,low,lowIdx,depthPct,
 *                 fromHighPct,tightness,volTrend,score}}
 */
export function findBase(s, ind, i, { minLen = 10, maxLen = 130 } = {}) {
  if (i < minLen + 5) return null;

  let best = null;
  for (let len = minLen; len <= maxLen; len += len < 30 ? 3 : 8) {
    const start = i - len + 1;
    if (start < 1) break;

    // Ceiling = highest high in the window.
    let high = -Infinity;
    let highIdx = start;
    let low = Infinity;
    let lowIdx = start;
    for (let k = start; k <= i; k++) {
      if (s.h[k] > high) {
        high = s.h[k];
        highIdx = k;
      }
      if (s.l[k] < low) {
        low = s.l[k];
        lowIdx = k;
      }
    }
    if (!(high > 0) || !(low > 0)) continue;

    const depthPct = ((high - low) / high) * 100;
    if (depthPct > 45) continue;                       // that is a downtrend, not a base
    const barsSinceHigh = i - highIdx;
    if (barsSinceHigh < 2) continue;                   // the high is today: nothing has formed
    if (barsSinceHigh > len * 0.9) continue;           // ceiling set at the very start and never revisited

    // Price must currently be under the ceiling but not collapsed.
    const fromHighPct = ((s.c[i] - high) / high) * 100;
    if (fromHighPct > 1) continue;
    if (fromHighPct < -35) continue;

    const tight = tightness(s, ind, i, Math.min(10, len));
    const volTrend = baseVolumeTrend(s, start, i);

    // Score: prefer shallow, long-enough, tight bases whose volume has dried up.
    const score =
      ramp(len, 8, 45) * 26 +
      (1 - ramp(depthPct, 6, 40)) * 26 +
      (1 - ramp(tight, 0.5, 1.6)) * 22 +
      (1 - ramp(volTrend, 0.6, 1.4)) * 16 +
      (1 - ramp(Math.abs(fromHighPct), 0, 22)) * 10;

    if (!best || score > best.score) {
      best = {
        startIdx: start,
        endIdx: i,
        len,
        high,
        highIdx,
        low,
        lowIdx,
        depthPct,
        fromHighPct,
        tightness: tight,
        volTrend,
        score,
      };
    }
  }
  return best;
}

/**
 * Ratio of average volume in the second half of a window to the first half.
 * Below 1 means supply is drying up as the base matures.
 */
export function baseVolumeTrend(s, start, end) {
  const mid = Math.floor((start + end) / 2);
  let a = 0;
  let an = 0;
  let b = 0;
  let bn = 0;
  for (let k = start; k < mid; k++) {
    a += s.v[k];
    an++;
  }
  for (let k = mid; k <= end; k++) {
    b += s.v[k];
    bn++;
  }
  if (!an || !bn || a === 0) return 1;
  return b / bn / (a / an);
}

/**
 * Successive pullbacks inside a base, most recent last.
 * A contraction is measured peak-to-trough between confirmed swing pivots that
 * fall inside [startIdx, i].
 *
 * @returns {Array<{highIdx,lowIdx,depthPct,volAtLow}>}
 */
export function contractions(s, ind, startIdx, i) {
  const { highs, lows } = ind.pivots;
  const pts = [];
  for (let k = startIdx; k <= i; k++) {
    if (highs[k] >= startIdx && highs[k] <= i) pts.push({ idx: highs[k], type: 'H' });
    if (lows[k] >= startIdx && lows[k] <= i) pts.push({ idx: lows[k], type: 'L' });
  }
  pts.sort((a, b) => a.idx - b.idx);

  const out = [];
  let lastHigh = null;
  for (const p of pts) {
    if (p.type === 'H') {
      if (!lastHigh || s.h[p.idx] > s.h[lastHigh]) lastHigh = p.idx;
      else lastHigh = p.idx;
    } else if (lastHigh !== null && p.idx > lastHigh) {
      const hi = s.h[lastHigh];
      const lo = s.l[p.idx];
      if (hi > 0 && lo > 0 && hi > lo) {
        out.push({
          highIdx: lastHigh,
          lowIdx: p.idx,
          depthPct: ((hi - lo) / hi) * 100,
          volAtLow: ind.volRatio[p.idx] ?? 1,
        });
      }
      lastHigh = null;
    }
  }
  return out;
}

/** True when each contraction is meaningfully shallower than the one before it. */
export function isContracting(list, tolerance = 1.08) {
  if (list.length < 2) return false;
  for (let k = 1; k < list.length; k++) {
    if (list[k].depthPct > list[k - 1].depthPct * tolerance) return false;
  }
  return true;
}

/** Highest high over [a, b]. */
export function highestHigh(s, a, b) {
  let hi = -Infinity;
  for (let k = Math.max(0, a); k <= b; k++) if (s.h[k] > hi) hi = s.h[k];
  return hi;
}

/** Lowest low over [a, b]. */
export function lowestLow(s, a, b) {
  let lo = Infinity;
  for (let k = Math.max(0, a); k <= b; k++) if (s.l[k] < lo) lo = s.l[k];
  return lo;
}

/**
 * Stop placement.
 *
 * The structural low is the right reference — that is the price which says the
 * setup failed — but taken literally it produces absurd risk on volatile names:
 * an earlier version placed the stop at whichever of the swing low and an ATR
 * buffer was LOWER, which pinned nearly every high-ADR setup at the 12% risk
 * cap and threw away most of the reward-to-risk.
 *
 * So the structural low is used, then bounded in ATR terms: never tighter than
 * 1.0 ATR below the pivot (noise would take it out), never wider than 2.6 ATR
 * (past that the position is too small to matter and the R is meaningless).
 * A hard 12% floor stays as a backstop for pathological cases.
 */
export function stopFor(s, ind, i, pivot, swingLow) {
  const atr = ind.atr14[i] > 0 ? ind.atr14[i] : s.c[i] * 0.02;

  const structural = swingLow > 0 ? swingLow * 0.995 : pivot - atr * 1.6;
  const widest = pivot - atr * 2.6;
  const tightest = pivot - atr * 1.0;

  const bounded = Math.min(Math.max(structural, widest), tightest);
  return Math.max(bounded, pivot * 0.88);
}

/** Assemble a Setup object with the derived fields filled in. */
export function makeSetup(type, s, ind, i, { pivot, stop, quality, features = {}, notes = [] }) {
  const state = classifyState(s, ind, i, pivot);
  const riskPct = pivot > 0 ? ((pivot - stop) / pivot) * 100 : NaN;
  return {
    type,
    state,
    pivot,
    stop,
    riskPct,
    distToPivotPct: distToPivotPct(s, i, pivot),
    quality: clamp(quality, 0, 100),
    features,
    notes,
  };
}
