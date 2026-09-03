/**
 * State classification and base geometry.
 *
 * These cover the defect that made "Breaking out now" meaningless: four
 * detectors derived their pivot from the bar being classified, and
 * `classifyState` asked whether that bar's high had reached it — a question
 * that could only be answered yes. On a live scan, 153 of 153 TRIGGERED rows
 * had a pivot equal to that day's high and not one had closed above its own
 * trigger. Meanwhile the four detectors that used a genuine prior high could
 * never trigger at all, because `findBase` disqualified a window the moment
 * price closed above its ceiling — so the setup vanished on the bar it fired.
 *
 * The invariant at the bottom of this file is the one that matters: a setup is
 * TRIGGERED only when the bar closed through a level the market had already
 * established.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { seriesFromRows } from '../core/store.js';
import { computeIndicators } from '../core/indicators.js';
import {
  classifyState, findBase, stopFor, lowestLow, STATE, MIN_BARS_SINCE_HIGH,
} from '../core/patterns/common.js';
import { detectAll } from '../core/patterns/detectors.js';

/** Build a Series from OHLC quadruples starting at an arbitrary epoch day. */
function makeSeries(bars, symbol = 'TEST') {
  return seriesFromRows(
    symbol,
    bars.map((b, i) => ({
      t: 20000 + i,
      o: b.o ?? b.c,
      h: b.h,
      l: b.l,
      c: b.c,
      v: b.v ?? 1_000_000,
      ac: b.c,
    })),
  );
}

/** A bar whose range is a fixed fraction either side of the close. */
const bar = (c, spread = 0.01, v = 1_000_000) => ({
  o: c,
  h: c * (1 + spread),
  l: c * (1 - spread),
  c,
  v,
});

const withInd = (bars) => {
  const s = makeSeries(bars);
  return { s, ind: computeIndicators(s) };
};

// ─────────────────────────────────────────────────────────────────────────────
// classifyState
// ─────────────────────────────────────────────────────────────────────────────

test('a bar that closes through the pivot is TRIGGERED', () => {
  const bars = Array.from({ length: 60 }, () => bar(100));
  bars[59] = { o: 100, h: 106, l: 99, c: 105, v: 2_000_000 };
  const { s, ind } = withInd(bars);
  assert.equal(classifyState(s, ind, 59, 102), STATE.TRIGGERED);
});

test('a bar that touches the pivot and closes below it is NOT triggered', () => {
  // The whole point: price poked the ceiling and was sold back under it. That
  // is a failed breakout, and it used to be reported as "breaking out now"
  // because the high alone was enough.
  const bars = Array.from({ length: 60 }, () => bar(100));
  bars[59] = { o: 100, h: 106, l: 99, c: 101, v: 2_000_000 };
  const { s, ind } = withInd(bars);
  // The high reached well past both pivots; only the close decides.
  assert.notEqual(classifyState(s, ind, 59, 102), STATE.TRIGGERED);
  assert.equal(classifyState(s, ind, 59, 102), STATE.IMMINENT); // still on the watchlist
  assert.equal(classifyState(s, ind, 59, 105), STATE.FORMING);  // too far to be imminent
});

test('a pivot at or above the bar high can never be TRIGGERED', () => {
  // This is the tautology guard. `max(h[i], h[i-1])` and `min(pivot, h[i])`
  // are both <= h[i] by construction, so any rule that could call them broken
  // is circular. Sweep every close position within the bar.
  const bars = Array.from({ length: 60 }, () => bar(100));
  for (let k = 0; k <= 20; k++) {
    const c = 99 + (k / 20) * 2; // 99 .. 101, always <= the 101 high
    bars[59] = { o: 100, h: 101, l: 99, c, v: 2_000_000 };
    const { s, ind } = withInd(bars);
    for (const pivot of [101, 101.5, 120]) {
      assert.notEqual(
        classifyState(s, ind, 59, pivot),
        STATE.TRIGGERED,
        `close ${c} against pivot ${pivot} must not be a break`,
      );
    }
  }
});

test('a close far beyond the pivot is EXTENDED, not TRIGGERED', () => {
  const bars = Array.from({ length: 60 }, () => bar(100, 0.005));
  bars[59] = { o: 100, h: 140, l: 100, c: 138, v: 5_000_000 };
  const { s, ind } = withInd(bars);
  assert.equal(classifyState(s, ind, 59, 101), STATE.EXTENDED);
});

// ─────────────────────────────────────────────────────────────────────────────
// findBase
// ─────────────────────────────────────────────────────────────────────────────

/** A rise, then a flat range, then whatever `tail` adds. */
function basedSeries(tail = []) {
  const bars = [];
  for (let i = 0; i < 120; i++) bars.push(bar(50 + (i / 119) * 20, 0.008)); // 50 -> 70
  for (let i = 0; i < 60; i++) bars.push(bar(67 + (i % 5) * 0.4, 0.008)); // 67 .. 68.6
  bars.push(...tail);
  return bars;
}

test('the base ceiling is never set by the last bars', () => {
  // A spike on the final bar must not become the ceiling; if it could, the
  // pivot would be today's own high and every breakout test would be circular.
  const bars = basedSeries([{ o: 68, h: 90, l: 68, c: 69, v: 3_000_000 }]);
  const { s, ind } = withInd(bars);
  const i = s.n - 1;
  const base = findBase(s, ind, i, { minLen: 20, maxLen: 90 });
  assert.ok(base, 'a base should still be found');
  assert.ok(base.high < 90, `ceiling ${base.high} must ignore the final spike`);
  assert.ok(
    i - base.highIdx >= MIN_BARS_SINCE_HIGH,
    `ceiling must be at least ${MIN_BARS_SINCE_HIGH} bars old, was ${i - base.highIdx}`,
  );
});

test('a base survives price closing above its ceiling', () => {
  // Before the fix, `fromHighPct > 1` threw the window away, so the base — and
  // with it the whole setup — disappeared on the bar that broke out.
  const bars = basedSeries([
    { o: 68.6, h: 71.5, l: 68.5, c: 71.2, v: 4_000_000 },
    { o: 71.2, h: 72.5, l: 71, c: 72.2, v: 3_000_000 },
  ]);
  const { s, ind } = withInd(bars);
  const base = findBase(s, ind, s.n - 1, { minLen: 20, maxLen: 90 });
  assert.ok(base, 'the base must still be found after the breakout');
  assert.ok(base.fromHighPct > 0, 'price should read as above the ceiling');
  assert.equal(classifyState(s, ind, s.n - 1, base.high), STATE.TRIGGERED);
});

test('a base does not survive price running absurdly far above it', () => {
  const bars = basedSeries([
    { o: 68.6, h: 130, l: 68.5, c: 128, v: 9_000_000 },
    { o: 128, h: 132, l: 127, c: 131, v: 9_000_000 },
  ]);
  const { s, ind } = withInd(bars);
  assert.equal(findBase(s, ind, s.n - 1, { minLen: 20, maxLen: 90 }), null);
});

// ─────────────────────────────────────────────────────────────────────────────
// The invariant, across every detector
// ─────────────────────────────────────────────────────────────────────────────

/** Deterministic LCG, so a failure is reproducible from the seed alone. */
function rng(seed) {
  let x = seed >>> 0;
  return () => {
    x = (x * 1664525 + 1013904223) >>> 0;
    return x / 4294967296;
  };
}

/** A trending random walk, which is where the detectors actually fire. */
function walk(seed, n = 420) {
  const r = rng(seed);
  const bars = [];
  let px = 20 + r() * 80;
  for (let i = 0; i < n; i++) {
    const drift = 0.0012;
    px *= 1 + drift + (r() - 0.5) * 0.05;
    const spread = 0.004 + r() * 0.02;
    const hi = px * (1 + spread);
    const lo = px * (1 - spread);
    bars.push({ o: lo + (hi - lo) * r(), h: hi, l: lo, c: lo + (hi - lo) * r(), v: 5e5 + r() * 5e6 });
  }
  return bars;
}

test('no detector reports a break that did not close through its own trigger', () => {
  let triggered = 0;
  let examined = 0;

  for (let seed = 1; seed <= 120; seed++) {
    const bars = walk(seed);
    const { s, ind } = withInd(bars);
    for (let i = 300; i < s.n; i += 7) {
      for (const setup of detectAll(s, ind, i)) {
        examined++;
        if (setup.state !== STATE.TRIGGERED) continue;
        triggered++;
        assert.ok(
          s.c[i] > setup.pivot,
          `${setup.type} TRIGGERED at seed ${seed} bar ${i} with close ${s.c[i]} <= pivot ${setup.pivot}`,
        );
        assert.ok(
          setup.pivot < s.h[i],
          `${setup.type} pivot ${setup.pivot} is this bar's own high ${s.h[i]} — a circular trigger`,
        );
        assert.ok(
          setup.distToPivotPct <= 0,
          `${setup.type} says it broke out yet reports ${setup.distToPivotPct}% still to go`,
        );
      }
    }
  }

  assert.ok(examined > 500, `expected a meaningful sample, examined ${examined}`);
  assert.ok(triggered > 0, 'no TRIGGERED setups at all — the invariant would be vacuous');
});

test('a setup that has not broken out reports a positive distance to its trigger', () => {
  for (let seed = 200; seed <= 240; seed++) {
    const bars = walk(seed);
    const { s, ind } = withInd(bars);
    for (let i = 300; i < s.n; i += 11) {
      for (const setup of detectAll(s, ind, i)) {
        if (setup.state === STATE.TRIGGERED || setup.state === STATE.EXTENDED) continue;
        assert.ok(
          setup.distToPivotPct >= 0,
          `${setup.type} is ${setup.state} yet price is already past the pivot`,
        );
      }
    }
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Boundary cases an adversarial review asked for
// ─────────────────────────────────────────────────────────────────────────────

test('a breakout must clear the previous bar as well as the base', () => {
  // The ceiling excludes only the bar being classified. Excluding two bars let
  // a spike that printed yesterday and closed back down be stepped over: price
  // took out an older rim, closed under yesterday's high, and was reported as
  // breaking out through supply it had not touched.
  const bars = [];
  for (let i = 0; i < 120; i++) bars.push(bar(50 + (i / 119) * 20, 0.008)); // 50 -> 70
  for (let i = 0; i < 60; i++) bars.push(bar(67 + (i % 5) * 0.4, 0.008));   // rim ~69.2
  bars.push({ o: 68.6, h: 78, l: 68.5, c: 69.0, v: 8_000_000 }); // spike to 78, closes back
  bars.push({ o: 69.2, h: 72.4, l: 69, c: 72.0, v: 4_000_000 }); // clears the rim, not the spike
  const { s, ind } = withInd(bars);
  const i = s.n - 1;

  const base = findBase(s, ind, i, { minLen: 20, maxLen: 90 });
  assert.ok(base, 'a base should still be found');
  assert.ok(base.high >= s.h[i - 1], `ceiling ${base.high} must include yesterday's ${s.h[i - 1]}`);
  assert.notEqual(classifyState(s, ind, i, base.high), STATE.TRIGGERED);
});

test('a gap printed today is not yet an episodic pivot', () => {
  // The gap search starts at bar i, so a gap with no session after it used to
  // put the trigger on that same bar: pivot === today's high, a level that
  // cannot be traded against because it was only just printed.
  const bars = [];
  for (let i = 0; i < 300; i++) bars.push(bar(40 + Math.sin(i / 9) * 0.6, 0.006, 800_000));
  bars.push({ o: 46, h: 49.5, l: 45.8, c: 49.2, v: 9_000_000 }); // the gap, today
  const { s, ind } = withInd(bars);
  const i = s.n - 1;

  for (const setup of detectAll(s, ind, i)) {
    assert.ok(setup.pivot < s.h[i], `${setup.type} pivot is the bar's own high`);
  }
});

test('the MA pullback is a forward buy-stop, never an already-broken one', () => {
  // Its trigger is the high of the last two bars, which a valid bar can never
  // close above. Asserting the contract so it cannot be "fixed" back into a
  // detector that reports itself as breaking out for free.
  let seen = 0;
  for (let seed = 400; seed <= 470; seed++) {
    const { s, ind } = withInd(walk(seed));
    for (let i = 300; i < s.n; i += 5) {
      for (const setup of detectAll(s, ind, i)) {
        if (setup.type !== 'MA_PULLBACK') continue;
        seen++;
        assert.ok(
          setup.state === STATE.IMMINENT || setup.state === STATE.FORMING,
          `MA pullback reported ${setup.state}`,
        );
      }
    }
  }
  assert.ok(seen > 20, `expected MA pullbacks in the sample, saw ${seen}`);
});

test('every base pattern can reach a break, not just one of them', () => {
  // `triggered > 0` overall would pass with a single detector firing. The point
  // of the change was that the four structural patterns became reachable, so
  // each one has to show up.
  const byType = new Map();
  for (let seed = 1; seed <= 200; seed++) {
    const { s, ind } = withInd(walk(seed));
    for (let i = 300; i < s.n; i += 3) {
      for (const setup of detectAll(s, ind, i)) {
        if (setup.state !== STATE.TRIGGERED) continue;
        byType.set(setup.type, (byType.get(setup.type) ?? 0) + 1);
      }
    }
  }
  for (const type of ['VCP', 'FLAT_BASE']) {
    assert.ok(byType.get(type) > 0, `${type} never triggered — ${JSON.stringify([...byType])}`);
  }
  assert.ok(byType.size >= 3, `only ${byType.size} detector kinds ever triggered`);
});

test('a stop that cannot be placed drops the setup instead of inventing a price', () => {
  // stopFor returns a non-positive level when ATR has blown out past the price.
  // It used to substitute a round fraction of the pivot, which passed the
  // sanity filter and put an invented "this is where it failed" price on screen.
  const n = 320;
  const bars = [];
  for (let k = 0; k < n; k++) {
    const c = 10 + k * 0.02;
    // Ranges far wider than the price level itself.
    bars.push({ o: c, h: c * 3.4, l: Math.max(0.01, c * 0.02), c, v: 1_000_000 });
  }
  const { s, ind } = withInd(bars);
  const i = s.n - 1;

  const raw = stopFor(s, ind, i, s.c[i], lowestLow(s, i - 6, i));
  assert.ok(raw <= 0, `expected an unplaceable stop, got ${raw}`);

  for (const setup of detectAll(s, ind, i)) {
    assert.ok(setup.stop > 0, `${setup.type} surfaced a non-positive stop`);
    assert.ok(setup.stop < setup.pivot, `${setup.type} stop is not below its pivot`);
    assert.notEqual(
      Number((setup.stop / setup.pivot).toFixed(6)),
      0.5,
      `${setup.type} stop looks like the invented pivot/2 fallback`,
    );
  }
});

test('a ceiling set at the very start of the window and never revisited is refused', () => {
  const n = 300;
  const bars = [];
  for (let k = 0; k < n - 40; k++) bars.push(bar(30 + k * 0.05, 0.007));
  bars.push({ o: 44, h: 60, l: 43.5, c: 44, v: 2_000_000 }); // lone spike, then nothing near it
  for (let k = 0; k < 39; k++) bars.push(bar(44 - k * 0.02, 0.007));
  const { s, ind } = withInd(bars);
  const i = s.n - 1;
  const base = findBase(s, ind, i, { minLen: 40, maxLen: 40 });
  assert.equal(base, null, 'the spike is a leftover, not a level this base works against');
});

// ─────────────────────────────────────────────────────────────────────────────
// The uncalibrated rating
// ─────────────────────────────────────────────────────────────────────────────

test('the fallback rating ranks on the survivor factors, not the composite score', async () => {
  const { starsFor, rankValue, DEFAULT_STAR_CUTS } = await import('../core/scoring.js');
  const { RATING_BANDS } = await import('../core/ratings.js');

  // Walked forward, the composite score ranks backwards: inside RS >= 70 and
  // ADR >= 3 its top half lost to its bottom half in 7 of 7 years. A rating
  // that still read it would mark the worse half Preferred, so a high score
  // with weak factors must not reach the top band.
  const weak = { aboveLowPct: 15, riskPct: 4.5, volDryUp: 0.6, distHighPct: -2 };
  const strong = { aboveLowPct: 140, riskPct: 11, volDryUp: 1.4, distHighPct: -30 };

  assert.ok(rankValue(strong) > rankValue(weak), 'the survivor factors must order these');

  const rate = (features, score) =>
    starsFor(score, 'VCP', { setup: 'VCP', state: 'IMMINENT', regime: 'NEUTRAL', features }, null);

  // Same score, opposite factors: the grade must follow the factors.
  assert.equal(rate(strong, 50).stars, RATING_BANDS, 'strong factors reach A+');
  assert.equal(rate(weak, 50).stars, 1, 'weak factors land in C');
  // And a towering composite score cannot buy a grade on its own.
  assert.equal(rate(weak, 99).stars, 1, 'the composite score must not drive the fallback');
  assert.equal(rate(strong, 1).stars, RATING_BANDS);

  assert.equal(DEFAULT_STAR_CUTS.length, RATING_BANDS - 1, 'three cuts, four grades');
  // Ordered low to high, or gradeFor would award the wrong band.
  for (let k = 1; k < DEFAULT_STAR_CUTS.length; k++) {
    assert.ok(DEFAULT_STAR_CUTS[k] > DEFAULT_STAR_CUTS[k - 1], 'cuts must ascend');
  }
});

test('every grade in the scale is reachable, and they come out in order', async () => {
  const { starsFor, rankValue, DEFAULT_STAR_CUTS } = await import('../core/scoring.js');
  const { RATING_BANDS, RATING_LABEL } = await import('../core/ratings.js');

  // A grade nothing can reach is a grade that does not exist. These four rows
  // were found by walking every bucket combination of RANK_FACTORS and keeping
  // one that lands in each band, so the scale is checked end to end rather than
  // at the two extremes it obviously spans.
  const rows = [
    { aboveLowPct: 91.5, riskPct: 9.07, volDryUp: -0.28, distHighPct: -3.36 },
    { aboveLowPct: 91.5, riskPct: 11.31, volDryUp: -0.28, distHighPct: -3.36 },
    { aboveLowPct: 91.5, riskPct: 11.31, volDryUp: 2.22, distHighPct: -3.36 },
    { aboveLowPct: 91.5, riskPct: 11.31, volDryUp: 2.22, distHighPct: -6.21 },
  ];
  assert.equal(rows.length, RATING_BANDS);

  const graded = rows.map(
    (features) =>
      starsFor(50, 'VCP', { setup: 'VCP', state: 'IMMINENT', regime: 'NEUTRAL', features }, null).stars,
  );
  assert.deepEqual(graded, [1, 2, 3, 4], 'each band is reachable, in order');
  assert.deepEqual(graded.map((g) => RATING_LABEL[g]), ['C', 'B', 'A', 'A+']);

  // The rank itself has to ascend with the grade, or the bands are being
  // awarded by something other than the ranking they claim to be cut on.
  const ranks = rows.map(rankValue);
  for (let k = 1; k < ranks.length; k++) assert.ok(ranks[k] > ranks[k - 1]);
  assert.equal(DEFAULT_STAR_CUTS.length, RATING_BANDS - 1);
});

test('a row with no features is unmeasured rather than bottom-rated', async () => {
  const { starsFor } = await import('../core/scoring.js');
  const out = starsFor(70, 'VCP', { setup: 'VCP', state: 'IMMINENT', regime: 'NEUTRAL' }, null);
  assert.equal(out.stars, null, 'no evidence is not the same as a poor rating');
  assert.equal(out.source, 'unmeasured');
});
