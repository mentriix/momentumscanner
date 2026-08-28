/**
 * The eight setups the scanner hunts for.
 *
 * Each detector answers one question: "at bar i, is this stock set up, and
 * where is the trigger?" It returns a Setup (see common.makeSetup) or null.
 * None of them may read past bar i.
 *
 * The `features` object on each Setup is deliberately rich — the edge miner in
 * backtest/edge.js slices historical trades by these fields to find which
 * combinations actually paid, so anything that might matter goes in there.
 */

import { ramp, clamp } from '../util.js';
import {
  STATE,
  MIN_BARS_SINCE_HIGH,
  findBase,
  contractions,
  isContracting,
  tightness,
  closeSpreadPct,
  highestHigh,
  lowestLow,
  stopFor,
  makeSetup,
} from './common.js';

// ─────────────────────────────────────────────────────────────────────────────
// 1. VCP — Volatility Contraction Pattern (Minervini)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A series of progressively shallower pullbacks on shrinking volume, ending
 * with price coiled beneath the base high. The tell is not the shape but the
 * contraction: each shakeout removes more supply than the last.
 */
export function detectVCP(s, ind, i) {
  const base = findBase(s, ind, i, { minLen: 15, maxLen: 130 });
  if (!base) return null;
  if (base.depthPct > 35) return null;

  const cons = contractions(s, ind, base.startIdx, i);
  if (cons.length < 2) return null;

  const last2 = cons.slice(-3);
  if (!isContracting(last2, 1.1)) return null;

  const firstDepth = last2[0].depthPct;
  const lastDepth = last2[last2.length - 1].depthPct;
  if (!(firstDepth > 0) || !(lastDepth > 0)) return null;
  if (lastDepth > 15) return null;                      // final contraction must be tight
  const contractionRatio = lastDepth / firstDepth;
  if (contractionRatio > 0.75) return null;             // needs a real narrowing

  const pivot = base.high;
  const swingLow = lowestLow(s, Math.max(base.startIdx, i - 12), i);
  const stop = stopFor(s, ind, i, pivot, swingLow);

  const tight = tightness(s, ind, i, 10);
  const dryUp = ind.volDryUp[i];

  const quality =
    ramp(cons.length, 2, 4) * 18 +
    (1 - ramp(contractionRatio, 0.15, 0.75)) * 24 +
    (1 - ramp(lastDepth, 3, 15)) * 18 +
    (1 - ramp(tight, 0.45, 1.3)) * 16 +
    (1 - ramp(dryUp, 0.5, 1.15)) * 14 +
    ramp(base.len, 15, 60) * 10;

  return makeSetup('VCP', s, ind, i, {
    pivot,
    stop,
    quality,
    features: {
      baseLen: base.len,
      baseDepthPct: base.depthPct,
      contractionCount: cons.length,
      contractionRatio,
      lastContractionPct: lastDepth,
      tightness: tight,
      volDryUp: dryUp,
      baseVolTrend: base.volTrend,
    },
    notes: [`${cons.length} contractions, last ${lastDepth.toFixed(1)}% deep`],
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Flat base / Darvas box
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A shallow horizontal range after an advance. Less elegant than a VCP but
 * historically the highest-hit-rate continuation base, because the ceiling is
 * unambiguous and every buyer above it is already profitable.
 */
export function detectFlatBase(s, ind, i) {
  const base = findBase(s, ind, i, { minLen: 20, maxLen: 90 });
  if (!base) return null;
  if (base.len < 20) return null;
  if (base.depthPct > 18) return null;                   // "flat" means flat

  // Needs a prior advance to consolidate — a flat range after nothing is nothing.
  const priorStart = Math.max(0, base.startIdx - 60);
  const priorLow = lowestLow(s, priorStart, base.startIdx);
  const priorRun = priorLow > 0 ? ((base.high - priorLow) / priorLow) * 100 : 0;
  if (priorRun < 18) return null;

  const pivot = base.high;
  const stop = stopFor(s, ind, i, pivot, base.low);
  const tight = tightness(s, ind, i, 10);
  const spread = closeSpreadPct(s, i, 10);

  const quality =
    (1 - ramp(base.depthPct, 4, 18)) * 30 +
    ramp(base.len, 20, 60) * 18 +
    (1 - ramp(tight, 0.45, 1.3)) * 18 +
    (1 - ramp(base.volTrend, 0.6, 1.3)) * 16 +
    ramp(priorRun, 18, 90) * 18;

  return makeSetup('FLAT_BASE', s, ind, i, {
    pivot,
    stop,
    quality,
    features: {
      baseLen: base.len,
      baseDepthPct: base.depthPct,
      priorRunPct: priorRun,
      tightness: tight,
      closeSpreadPct: spread,
      baseVolTrend: base.volTrend,
      volDryUp: ind.volDryUp[i],
    },
    notes: [`${base.len}-bar box, ${base.depthPct.toFixed(1)}% deep after +${priorRun.toFixed(0)}%`],
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Cup with handle
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Rounded correction, recovery to the old high, then a short downward drift in
 * the upper half of the base. The handle is the part that matters: it shakes
 * out the traders who bought the left side and waited to break even.
 */
export function detectCupHandle(s, ind, i) {
  const base = findBase(s, ind, i, { minLen: 30, maxLen: 130 });
  if (!base) return null;
  if (base.depthPct < 12 || base.depthPct > 40) return null;

  const { startIdx, highIdx, lowIdx, high, low } = base;
  // The cup low should sit in the middle of the base, not at either edge.
  const posInBase = (lowIdx - startIdx) / Math.max(1, base.len);
  if (posInBase < 0.2 || posInBase > 0.8) return null;
  if (lowIdx <= highIdx) return null;                     // low must come after the left rim

  // Right side must have recovered most of the cup. The rim is measured up to
  // a couple of bars back for the same reason as the flag above: taken to i, it
  // became today's high on the breakout bar, the handle collapsed to zero
  // length and the setup vanished exactly when it fired.
  const rimEnd = i - MIN_BARS_SINCE_HIGH;
  if (rimEnd <= lowIdx) return null;
  const rightHigh = highestHigh(s, lowIdx, rimEnd);
  const recovery = (rightHigh - low) / Math.max(1e-9, high - low);
  if (recovery < 0.62) return null;

  // Handle: the pullback from the right rim, in the upper half of the cup.
  const rightHighIdx = findIdxOfHigh(s, lowIdx, rimEnd, rightHigh);
  const handleLen = i - rightHighIdx;
  if (handleLen < 3 || handleLen > 30) return null;
  const handleLow = lowestLow(s, rightHighIdx, i);
  const handleDepth = ((rightHigh - handleLow) / rightHigh) * 100;
  if (handleDepth > 16) return null;
  if (handleLow < low + (high - low) * 0.4) return null;  // handle dipped too deep into the cup

  const pivot = Math.max(rightHigh, high * 0.995);
  const stop = stopFor(s, ind, i, pivot, handleLow);
  const handleVol = avgVolRatio(ind, rightHighIdx, i);

  const quality =
    ramp(recovery, 0.62, 1.0) * 22 +
    (1 - ramp(handleDepth, 3, 16)) * 22 +
    (1 - ramp(handleVol, 0.6, 1.4)) * 20 +
    ramp(base.len, 30, 90) * 14 +
    (1 - ramp(Math.abs(base.depthPct - 22), 0, 18)) * 12 +
    ramp(handleLen, 4, 15) * 10;

  return makeSetup('CUP_HANDLE', s, ind, i, {
    pivot,
    stop,
    quality,
    features: {
      baseLen: base.len,
      baseDepthPct: base.depthPct,
      cupRecovery: recovery,
      handleLen,
      handleDepthPct: handleDepth,
      handleVolRatio: handleVol,
      volDryUp: ind.volDryUp[i],
    },
    notes: [`cup ${base.depthPct.toFixed(0)}% deep, handle ${handleDepth.toFixed(1)}% over ${handleLen} bars`],
  });
}

function findIdxOfHigh(s, a, b, value) {
  for (let k = a; k <= b; k++) if (s.h[k] === value) return k;
  return b;
}

function avgVolRatio(ind, a, b) {
  let sum = 0;
  let n = 0;
  for (let k = a; k <= b; k++) {
    const r = ind.volRatio[k];
    if (Number.isFinite(r)) {
      sum += r;
      n++;
    }
  }
  return n ? sum / n : 1;
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. High tight flag
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The rarest and most explosive continuation pattern: a near-vertical advance
 * followed by a very shallow, very short pause. Rare enough that the backtester
 * usually reports a small sample — treat its stats accordingly.
 */
export function detectHighTightFlag(s, ind, i) {
  if (i < 70) return null;

  // Flagpole: a large advance within the last 4-10 weeks.
  let bestRun = 0;
  let poleStart = -1;
  for (let len = 20; len <= 55; len += 5) {
    const a = i - len;
    if (a < 1) break;
    const lo = lowestLow(s, a, i);
    const hi = highestHigh(s, a, i);
    if (!(lo > 0)) continue;
    const run = ((hi - lo) / lo) * 100;
    if (run > bestRun) {
      bestRun = run;
      poleStart = a;
    }
  }
  if (bestRun < 70 || poleStart < 0) return null;

  // Flag: short, shallow pause off the high.
  //
  // The pole high is measured up to a couple of bars back. Running the window
  // to i meant that on the day price cleared the flag, `hi` became today's own
  // high, `flagLen` collapsed to 0 and the detector returned null — so a high
  // tight flag could be watched all the way up to its breakout and then
  // disappeared on the one bar that mattered. 2 TRIGGERED signals out of 1,605
  // setups, before this.
  const flagEnd = i - MIN_BARS_SINCE_HIGH;
  if (flagEnd <= poleStart) return null;
  const hi = highestHigh(s, poleStart, flagEnd);
  const hiIdx = findIdxOfHigh(s, poleStart, flagEnd, hi);
  const flagLen = i - hiIdx;
  if (flagLen < 3 || flagLen > 28) return null;

  const flagLow = lowestLow(s, hiIdx, i);
  const flagDepth = ((hi - flagLow) / hi) * 100;
  if (flagDepth > 28) return null;

  const pivot = hi;
  const stop = stopFor(s, ind, i, pivot, flagLow);
  const tight = tightness(s, ind, i, Math.min(10, flagLen + 2));

  const quality =
    ramp(bestRun, 70, 200) * 26 +
    (1 - ramp(flagDepth, 5, 28)) * 26 +
    (1 - ramp(flagLen, 3, 28)) * 16 +
    (1 - ramp(tight, 0.5, 1.4)) * 16 +
    (1 - ramp(ind.volDryUp[i], 0.5, 1.2)) * 16;

  return makeSetup('HTF', s, ind, i, {
    pivot,
    stop,
    quality,
    features: {
      poleRunPct: bestRun,
      flagLen,
      flagDepthPct: flagDepth,
      tightness: tight,
      volDryUp: ind.volDryUp[i],
    },
    notes: [`+${bestRun.toFixed(0)}% pole, ${flagDepth.toFixed(1)}% flag over ${flagLen} bars`],
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Episodic pivot / power earnings gap
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A large gap up on enormous volume out of a quiet area. The catalyst itself is
 * invisible in price data, but its footprint is not: dull base, then a gap the
 * stock has no business making, closing near the high.
 *
 * The window is deliberately a few bars wide — the entry is often the first
 * quiet day after the gap, not the gap bar itself.
 */
export function detectEpisodicPivot(s, ind, i) {
  const LOOK = 8;
  let gapIdx = -1;
  for (let k = i; k > i - LOOK && k > 60; k--) {
    const gap = ind.gapPct[k];
    const vr = ind.volRatio[k];
    if (gap >= 4 && vr >= 2.5 && ind.closeRangePos[k] >= 0.5 && s.c[k] > s.o[k]) {
      gapIdx = k;
      break;
    }
  }
  if (gapIdx < 0) return null;

  // The 30 bars before the gap should have been dull — that is what makes the
  // move "episodic" rather than the continuation of an existing run.
  const preHi = highestHigh(s, gapIdx - 30, gapIdx - 1);
  const preLo = lowestLow(s, gapIdx - 30, gapIdx - 1);
  const preRange = preLo > 0 ? ((preHi - preLo) / preLo) * 100 : 999;
  if (preRange > 45) return null;

  const gapDay = ind.gapPct[gapIdx];
  const gapVol = ind.volRatio[gapIdx];
  const barsSince = i - gapIdx;

  // Trigger: the high of the gap day, or the highest high since it, measured up
  // to yesterday. Running the window to i made the pivot equal today's high on
  // every new high, so the setup reported itself as breaking out for free — and
  // since the gap search starts at bar i, a gap printed today put the pivot on
  // that same bar. A gap with no session after it has no level to trade against
  // yet; it becomes a setup tomorrow.
  const pivotEnd = i - MIN_BARS_SINCE_HIGH;
  if (pivotEnd < gapIdx) return null;
  const pivot = highestHigh(s, gapIdx, pivotEnd);
  // Never let the stock give back the gap — the gap-day low is the line.
  const swingLow = Math.max(lowestLow(s, gapIdx, i), s.l[gapIdx]);
  const stop = stopFor(s, ind, i, pivot, swingLow);
  if (s.c[i] < s.l[gapIdx]) return null;                 // gap already filled: setup is dead

  const quality =
    ramp(gapDay, 4, 20) * 24 +
    ramp(gapVol, 2.5, 12) * 26 +
    (1 - ramp(preRange, 10, 45)) * 18 +
    ramp(ind.closeRangePos[gapIdx], 0.5, 1) * 14 +
    (1 - ramp(barsSince, 0, 8)) * 10 +
    ramp(ind.dollarVol[i] / 1e6, 2, 60) * 8;

  return makeSetup('EP', s, ind, i, {
    pivot,
    stop,
    quality,
    features: {
      gapPct: gapDay,
      gapVolRatio: gapVol,
      barsSinceGap: barsSince,
      preGapRangePct: preRange,
      gapCloseRangePos: ind.closeRangePos[gapIdx],
    },
    notes: [`+${gapDay.toFixed(1)}% gap on ${gapVol.toFixed(1)}x volume, ${barsSince} bars ago`],
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. Moving-average pullback (Quillamaggie continuation)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A stock that has already made a big move, pulls back to its 10 or 20 day
 * moving average, stops going down, and then takes out the prior day's high.
 * This is the bread-and-butter continuation trade — lower reward per trade than
 * a breakout from a long base, but far more opportunities.
 */
export function detectMAPullback(s, ind, i) {
  if (i < 60) return null;
  const c = s.c[i];
  const ma10 = ind.ma10[i];
  const ma20 = ind.ma20[i];
  if (!(ma10 > 0) || !(ma20 > 0)) return null;

  // Must be in an uptrend.
  if (!(c > ma20) && !(c > ma10)) return null;
  if (!(ma10 > ma20)) return null;
  if (!(ind.ma20Slope[i] > 0)) return null;

  // Must have made a real move first.
  const run = ind.roc63[i];
  if (!(run > 25)) return null;

  // Must actually be near the MA, not extended above it.
  const distMA10 = ((c - ma10) / ma10) * 100;
  const distMA20 = ((c - ma20) / ma20) * 100;
  const nearMA = Math.min(Math.abs(distMA10), Math.abs(distMA20));
  const adr = ind.adr20[i] > 0 ? ind.adr20[i] : 3;
  if (nearMA > adr * 1.6) return null;

  // Pullback should be shallow and on lighter volume than the advance.
  const recentHigh = highestHigh(s, i - 15, i);
  const pullbackPct = ((recentHigh - lowestLow(s, i - 8, i)) / recentHigh) * 100;
  if (pullbackPct > 22) return null;

  const pullVol = avgVolRatio(ind, Math.max(0, i - 4), i);

  // Trigger: take out the high of the pullback's last two bars.
  const trigger = Math.max(s.h[i], s.h[i - 1]);
  const swingLow = lowestLow(s, i - 6, i);
  const stop = stopFor(s, ind, i, trigger, swingLow);

  const quality =
    ramp(run, 25, 140) * 22 +
    (1 - ramp(nearMA / adr, 0, 1.6)) * 22 +
    (1 - ramp(pullbackPct, 3, 22)) * 18 +
    (1 - ramp(pullVol, 0.6, 1.5)) * 16 +
    ramp(ind.adx14[i], 15, 45) * 12 +
    ramp(ind.closeRangePos[i], 0.3, 1) * 10;

  return makeSetup('MA_PULLBACK', s, ind, i, {
    pivot: trigger,
    stop,
    quality,
    features: {
      run63Pct: run,
      distMA10Pct: distMA10,
      distMA20Pct: distMA20,
      nearMAAdrUnits: nearMA / adr,
      pullbackPct,
      pullbackVolRatio: pullVol,
      adx: ind.adx14[i],
    },
    notes: [`pullback to ${Math.abs(distMA10) < Math.abs(distMA20) ? '10' : '20'}MA after +${run.toFixed(0)}%`],
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 7. Pocket pivot
// ─────────────────────────────────────────────────────────────────────────────

/**
 * An up day whose volume exceeds the largest DOWN-day volume of the prior ten
 * sessions, occurring inside a base near the 10/50 day average. It is an early
 * signal — institutions accumulating before the obvious breakout — so it fires
 * before the pivot is reached and is scored as a lower-conviction entry.
 */
export function detectPocketPivot(s, ind, i) {
  if (i < 60) return null;
  if (!(s.c[i] > s.c[i - 1])) return null;

  let maxDownVol = 0;
  for (let k = i - 10; k < i; k++) {
    if (k < 1) continue;
    if (s.c[k] < s.c[k - 1] && s.v[k] > maxDownVol) maxDownVol = s.v[k];
  }
  if (!(maxDownVol > 0) || !(s.v[i] > maxDownVol)) return null;

  const ma10 = ind.ma10[i];
  const ma50 = ind.ma50[i];
  if (!(ma10 > 0) || !(ma50 > 0)) return null;
  if (!(s.c[i] > ma50)) return null;

  // Must be constructive, not a dead-cat bounce off a broken chart.
  if (!(ind.distHigh[i] > -25)) return null;
  const nearMA10 = Math.abs((s.c[i] - ma10) / ma10) * 100;
  if (nearMA10 > 8) return null;

  const base = findBase(s, ind, i, { minLen: 10, maxLen: 90 });
  const pivot = base ? base.high : highestHigh(s, i - 20, i);
  const swingLow = lowestLow(s, i - 10, i);
  const stop = stopFor(s, ind, i, s.c[i], Math.min(swingLow, ma50 * 0.98));

  const volEdge = s.v[i] / maxDownVol;

  const quality =
    ramp(volEdge, 1, 3) * 26 +
    ramp(ind.closeRangePos[i], 0.4, 1) * 20 +
    (1 - ramp(nearMA10, 0, 8)) * 18 +
    ramp(ind.distHigh[i], -25, 0) * 18 +
    ramp(ind.upDownVol[i], 0.9, 2) * 18;

  return makeSetup('POCKET_PIVOT', s, ind, i, {
    pivot: Math.min(pivot, s.h[i]), // entry is at/near today's action, not a far pivot
    stop,
    quality,
    features: {
      volEdge,
      closeRangePos: ind.closeRangePos[i],
      distMA10Pct: nearMA10,
      distHighPct: ind.distHigh[i],
      upDownVol: ind.upDownVol[i],
      basePivot: pivot,
    },
    notes: [`volume ${volEdge.toFixed(1)}x the largest down day of the last 10`],
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 8. Inside-day coil near highs
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Two or more consecutive inside/narrow-range days pressed against the highs.
 * Volatility compresses to nothing and then expands — the coil says nothing
 * about direction on its own, which is why it only fires while the larger trend
 * is up and the stock sits near its 52-week high.
 */
export function detectInsideCoil(s, ind, i) {
  if (i < 60) return null;
  if (!(ind.distHigh[i] > -12)) return null;
  if (!(s.c[i] > ind.ma20[i]) || !(ind.ma20[i] > ind.ma50[i])) return null;

  // Count consecutive narrow bars.
  let coil = 0;
  for (let k = i; k > i - 6 && k > 1; k--) {
    const rng = s.h[k] - s.l[k];
    const prevRng = s.h[k - 1] - s.l[k - 1];
    const inside = s.h[k] <= s.h[k - 1] && s.l[k] >= s.l[k - 1];
    const narrow = prevRng > 0 && rng < prevRng * 0.85;
    if (inside || narrow) coil++;
    else break;
  }
  if (coil < 2) return null;

  const tight = tightness(s, ind, i, Math.max(3, coil));
  if (!(tight < 0.85)) return null;

  // The coil's ceiling is set by the bars that built it, not by the bar being
  // classified — the inside-bar rule already means today sits under it.
  const coilEnd = i - MIN_BARS_SINCE_HIGH;
  if (coilEnd < i - coil) return null;
  const pivot = highestHigh(s, i - coil, coilEnd);
  const swingLow = lowestLow(s, i - coil - 2, i);
  const stop = stopFor(s, ind, i, pivot, swingLow);

  const quality =
    ramp(coil, 2, 5) * 22 +
    (1 - ramp(tight, 0.25, 0.85)) * 26 +
    ramp(ind.distHigh[i], -12, 0) * 20 +
    (1 - ramp(ind.volDryUp[i], 0.45, 1.1)) * 18 +
    ramp(ind.adx14[i], 15, 40) * 14;

  return makeSetup('INSIDE_COIL', s, ind, i, {
    pivot,
    stop,
    quality,
    features: {
      coilBars: coil,
      tightness: tight,
      distHighPct: ind.distHigh[i],
      volDryUp: ind.volDryUp[i],
      adx: ind.adx14[i],
    },
    notes: [`${coil}-bar coil, range ${(tight * 100).toFixed(0)}% of normal`],
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Registry
// ─────────────────────────────────────────────────────────────────────────────

export const DETECTORS = [
  { id: 'VCP', label: 'Volatility Contraction', fn: detectVCP },
  { id: 'FLAT_BASE', label: 'Flat Base / Darvas Box', fn: detectFlatBase },
  { id: 'CUP_HANDLE', label: 'Cup with Handle', fn: detectCupHandle },
  { id: 'HTF', label: 'High Tight Flag', fn: detectHighTightFlag },
  { id: 'EP', label: 'Episodic Pivot', fn: detectEpisodicPivot },
  { id: 'MA_PULLBACK', label: 'MA Pullback', fn: detectMAPullback },
  { id: 'POCKET_PIVOT', label: 'Pocket Pivot', fn: detectPocketPivot },
  { id: 'INSIDE_COIL', label: 'Inside-Day Coil', fn: detectInsideCoil },
];

export const DETECTOR_IDS = DETECTORS.map((d) => d.id);
export const DETECTOR_LABEL = Object.fromEntries(DETECTORS.map((d) => [d.id, d.label]));

/**
 * Run every enabled detector at bar i and return the setups found, best first.
 * @param {string[]|null} enabled ids to run, or null for all
 */
/**
 * Detector exceptions, counted per detector id.
 *
 * Swallowing a throw is right — one malformed series must not take down a scan
 * of several thousand symbols — but swallowing it silently is not. A detector
 * that threw on every bar of every symbol produced a scan reporting zero setups
 * of that type and looked completely healthy. The scanner reads this and says
 * so.
 */
export const detectorErrors = new Map();

export function resetDetectorErrors() {
  detectorErrors.clear();
}

export function detectorErrorSummary() {
  return Object.fromEntries(detectorErrors);
}

export function detectAll(s, ind, i, enabled = null) {
  const out = [];
  for (const d of DETECTORS) {
    if (enabled && !enabled.includes(d.id)) continue;
    let setup;
    try {
      setup = d.fn(s, ind, i);
    } catch {
      setup = null; // a malformed series must never take down a whole scan
      detectorErrors.set(d.id, (detectorErrors.get(d.id) ?? 0) + 1);
    }
    if (setup && Number.isFinite(setup.pivot) && setup.pivot > 0 && setup.stop > 0 && setup.stop < setup.pivot) {
      out.push(setup);
    }
  }
  out.sort((a, b) => b.quality - a.quality);
  return out;
}

export { STATE, clamp };
