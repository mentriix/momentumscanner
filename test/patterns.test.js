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
import { classifyState, findBase, STATE, MIN_BARS_SINCE_HIGH } from '../core/patterns/common.js';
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
