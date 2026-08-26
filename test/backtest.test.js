import test from 'node:test';
import assert from 'node:assert/strict';
import { embargoEdge } from '../core/backtest/stats.js';
import { calibrateStars } from '../core/backtest/calibrate.js';

// ── embargoEdge ────────────────────────────────────────────────────────────

const closed = (entryDay, span, r) => ({ entryDay, exitDay: entryDay + span, r, censored: false });

test('embargoEdge cuts the window back by one full holding period', () => {
  const trades = Array.from({ length: 100 }, (_, i) => closed(i, 10, 0.1));
  const { kept, horizon, cutoff, dropped } = embargoEdge(trades);
  assert.equal(horizon, 10);
  assert.equal(cutoff, 89); // last entry 99, minus the horizon
  assert.equal(dropped, 10);
  assert.equal(kept.length, 90);
  assert.ok(kept.every((t) => t.entryDay <= 89));
});

test('the horizon comes from the longest span actually observed', () => {
  const trades = [...Array.from({ length: 50 }, (_, i) => closed(i, 5, 0.1)), closed(20, 31, 0.1)];
  assert.equal(embargoEdge(trades).horizon, 31);
});

test('censored trades set no horizon of their own', () => {
  // Their exitDay is where the data ran out, not where the trade resolved, so
  // letting them define the horizon would embargo an arbitrary extra stretch.
  const trades = [...Array.from({ length: 40 }, (_, i) => closed(i, 4, 0.1)),
                  { entryDay: 38, exitDay: 900, r: 0.5, censored: true }];
  assert.equal(embargoEdge(trades).horizon, 4);
});

test('embargoEdge keeps everything when nothing is held overnight', () => {
  const trades = Array.from({ length: 20 }, (_, i) => closed(i, 0, 0.1));
  const { dropped, kept } = embargoEdge(trades);
  assert.equal(dropped, 0);
  assert.equal(kept.length, 20);
});

test('embargoEdge survives an empty log', () => {
  assert.deepEqual(embargoEdge([]).kept, []);
});

// ── band cutting ───────────────────────────────────────────────────────────

/**
 * Five plateaus of deliberately unequal size. Equal-count quintiles cut at
 * 200/400/600/800 and straddle them; the boundaries that actually separate the
 * groups are 100/400/600/850. The two in the middle are the ones the old
 * objective could not see, because it read only the top and bottom bands.
 */
function plateauTrades() {
  const plateaus = [[100, -0.3], [300, -0.1], [200, 0.0], [250, 0.15], [150, 0.4]];
  const trades = [];
  let score = 0;
  for (const [count, r] of plateaus) {
    for (let i = 0; i < count; i++) {
      trades.push({ score: score++, r, entryDay: 1, exitDay: 1, censored: false });
    }
  }
  return trades;
}

test('band cuts find the real boundaries, including the middle two', () => {
  const cal = calibrateStars(plateauTrades(), { write: false });
  assert.equal(cal.ok, true);
  const [c1, c2, c3, c4] = cal.starCuts;
  assert.ok(Math.abs(c1 - 100) <= 20, `first cut ${c1}, expected ~100`);
  assert.ok(Math.abs(c2 - 400) <= 20, `second cut ${c2}, expected ~400`);
  assert.ok(Math.abs(c3 - 600) <= 20, `third cut ${c3}, expected ~600`);
  assert.ok(Math.abs(c4 - 850) <= 20, `fourth cut ${c4}, expected ~850`);
});

test('bands built on separable data are monotonic in expectancy', () => {
  const cal = calibrateStars(plateauTrades(), { write: false });
  assert.equal(cal.monotonic, true);
  for (let k = 2; k <= 5; k++) {
    assert.ok(cal.stars[k].expectancyR > cal.stars[k - 1].expectancyR, `band ${k} did not beat ${k - 1}`);
  }
});

test('no band is starved to buy an extreme mean', () => {
  const cal = calibrateStars(plateauTrades(), { write: false });
  const total = cal.trades;
  for (const k of [1, 2, 3, 4, 5]) {
    assert.ok(cal.stars[k].trades >= Math.floor(total * 0.04), `band ${k} holds only ${cal.stars[k].trades} of ${total}`);
  }
});

test('calibration refuses a sample too small to say anything', () => {
  const cal = calibrateStars(Array.from({ length: 50 }, (_, i) => ({ score: i, r: 0.1, entryDay: 1, exitDay: 1, censored: false })), { write: false });
  assert.equal(cal.ok, false);
  assert.match(cal.reason, /need 200/);
});
