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
 * How many bars a structural ceiling is measured back from.
 *
 * A ceiling is the highest high of every bar up to and including `i - 1`. The
 * bar being classified is excluded — a high set by the bar under test is not a
 * ceiling, it is today's tick, and comparing that bar against it is circular.
 * Nothing further back is excluded, because a high printed yesterday is real
 * supply: a bar that spikes to 110 and closes at 98 leaves sellers at 110, and
 * a close at 105 the next day has not cleared them. Excluding two bars instead
 * of one let exactly that be reported as a breakout of the older 100 rim.
 */
export const MIN_BARS_SINCE_HIGH = 1;

/**
 * Classify where price sits relative to the trigger.
 *
 * A break is a CLOSE through the pivot. It used to be enough for the bar's
 * high to touch it, and that was wrong twice over.
 *
 * Wrong on the merits: price that pokes the ceiling and closes back underneath
 * is a failed breakout — supply met demand at the line — and calling that
 * "breaking out now" inverts the meaning of the day. Both Minervini and
 * Qullamaggie want the close through the pivot.
 *
 * Wrong mechanically: four detectors derive their pivot from bar i itself
 * (`max(h[i], h[i-1])` for the MA pullback, `min(pivot, h[i])` for the pocket
 * pivot, a highest-high window ending at i for the episodic pivot and the
 * inside coil). For those, `h[i] >= pivot` held by construction, so the test
 * asked a question that could only be answered yes. Measured on a live scan:
 * 153 of 153 TRIGGERED rows had a pivot equal to that day's high, and not one
 * had closed above its own trigger. The top of every scan was a tautology.
 *
 * Comparing closes fixes both at the source. A pivot at or above the bar's
 * high can no longer be "already broken", so the forward buy-stops those
 * detectors describe now read as IMMINENT — which is what they are.
 */
export function classifyState(s, ind, i, pivot) {
  const c = s.c[i];
  const adr = ind.adr20[i] > 0 ? ind.adr20[i] : 3;
  const distPct = ((pivot - c) / c) * 100;

  if (c > pivot) {
    // Closed through it. If it closed far through, that is a chase, not an entry.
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
 * Strategy: try several lookback windows, and for each, take the highest high
 * of the window's older bars as a candidate ceiling — a level the market set
 * and then left behind, never one the bar under test just printed. A window is
 * a valid base when the drawdown from that ceiling is not catastrophic, price
 * has not run absurdly far above it, and the ceiling is not so old it has
 * become irrelevant. Candidates are scored and the best one wins.
 *
 * `fromHighPct` may be positive: price through the ceiling is a breakout from
 * this base, which is a state of the base and not the end of it. The caller
 * reads that off `classifyState`.
 *
 * @returns {null|{startIdx,endIdx,len,high,highIdx,low,lowIdx,depthPct,
 *                 fromHighPct,tightness,volTrend,score}}
 */
export function findBase(s, ind, i, { minLen = 10, maxLen = 130 } = {}) {
  if (i < minLen + 5) return null;

  const adr = ind.adr20[i] > 0 ? ind.adr20[i] : 3;
  // How far above the ceiling price may sit and still be read off this base.
  // Deliberately wider than EXTENDED_ADR_MULT, so "already ran too far" stays a
  // state the scanner can report rather than a base that stops existing.
  const maxAbovePct = Math.max(2, adr * 4);

  let best = null;
  for (let len = minLen; len <= maxLen; len += len < 30 ? 3 : 8) {
    const start = i - len + 1;
    if (start < 1) break;

    // Ceiling = highest high in the window, excluding the last few bars.
    //
    // It used to run to i, and that made every breakout invisible. The moment
    // price cleared the old ceiling, `high` became today's high, `barsSinceHigh`
    // fell to 0, the guard below rejected the window, and the setup vanished at
    // exactly the bar it triggered. Measured over 42,600 bars: the VCP produced
    // 6 TRIGGERED signals out of 5,677 and the flat base 16 out of 7,630 — 0.2%
    // — while the detectors that read their pivot off bar i fired constantly.
    // "Breaking out now" therefore meant one of the loose detectors 99.4% of
    // the time, and the four real base patterns could not reach the top of a
    // scan at all. A ceiling is a level the market set and then left behind.
    const ceilEnd = i - MIN_BARS_SINCE_HIGH;
    if (ceilEnd <= start) continue;

    let high = -Infinity;
    let highIdx = start;
    for (let k = start; k <= ceilEnd; k++) {
      if (s.h[k] > high) {
        high = s.h[k];
        highIdx = k;
      }
    }
    // The floor spans the whole window: a shakeout on the most recent bars is
    // part of the base even though it cannot set the ceiling.
    let low = Infinity;
    let lowIdx = start;
    for (let k = start; k <= i; k++) {
      if (s.l[k] < low) {
        low = s.l[k];
        lowIdx = k;
      }
    }
    if (!(high > 0) || !(low > 0)) continue;

    const depthPct = ((high - low) / high) * 100;
    if (depthPct > 45) continue;                       // that is a downtrend, not a base
    // Ceiling set at the very start of the window and never revisited, which
    // makes it a leftover rather than a level this base is working against.
    // Measured against the span the high could occupy (start..i-1) rather than
    // against `len`: compared to `len` the test could not reject anything once
    // the ceiling window stopped reaching bar i.
    const barsSinceHigh = i - highIdx;
    if (barsSinceHigh > (len - 1) * 0.9) continue;

    // Price may be under the ceiling, or through it by a sane amount. A
    // breakout is a state of this base, not the end of it. Collapsed still is.
    const fromHighPct = ((s.c[i] - high) / high) * 100;
    if (fromHighPct > maxAbovePct) continue;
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
 * buffer was LOWER, which threw away most of the reward-to-risk.
 *
 * So the structural low is used, then bounded in ATR terms: never tighter than
 * 1.0 ATR below the pivot (noise would take it out), never wider than 2.6 ATR
 * (past that the position is too small to matter and the R is meaningless).
 *
 * There used to be a hard floor at 12% risk on top of that, described as a
 * backstop for pathological cases. It was not one. It bound on 43% of high
 * tight flags and 44% of episodic pivots — exactly the volatile patterns whose
 * stops are genuinely wide — and for those the price shown as the stop was not
 * the flag low, not 2.6 ATR, but a line drawn 12% under the pivot with no
 * meaning at all. Sizing on it would have put on a bigger position than the
 * chart justified. It also silently disabled the maxRiskPct filter, whose
 * default is exactly 12: nothing could exceed the cap, so the control did
 * nothing.
 *
 * Now the stop is where it is, the risk figure is true, and a setup that needs
 * more room than the user allows is rejected by that filter on its merits.
 */
export function stopFor(s, ind, i, pivot, swingLow) {
  const atr = ind.atr14[i] > 0 ? ind.atr14[i] : s.c[i] * 0.02;

  const structural = swingLow > 0 ? swingLow * 0.995 : pivot - atr * 1.6;
  const widest = pivot - atr * 2.6;
  const tightest = pivot - atr * 1.0;

  // May come back non-positive when ATR has blown out past the price itself.
  // That is returned as it is: detectAll rejects any setup whose stop is not a
  // positive level below the pivot, which drops the setup. Substituting a
  // round fraction of the pivot instead would have put an invented price on
  // screen, labelled as the level that says the setup failed, and it would
  // have passed that filter — a fabricated stop is worse than no setup.
  return Math.min(Math.max(structural, widest), tightest);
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
