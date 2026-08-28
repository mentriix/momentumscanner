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
 *
 * Entry days are spread over a year and interleaved across the plateaus. The
 * spread is needed because calibration now splits the log by date and reports
 * band statistics on a segment the boundary search never saw; the interleaving
 * is needed because a plateau confined to one stretch of the calendar would sit
 * entirely inside one segment, and the search would never see the boundary it
 * is being asked to find. Score and time are independent here, which is the
 * assumption the split is entitled to make.
 */
function plateauTrades() {
  const plateaus = [[100, -0.3], [300, -0.1], [200, 0.0], [250, 0.15], [150, 0.4]];
  const trades = [];
  let score = 0;
  for (const [count, r] of plateaus) {
    for (let i = 0; i < count; i++) {
      // Score and day must be independent, or the split does the fixture's
      // work for it. Spreading each plateau evenly is not enough: inside a
      // plateau the score still rises with i, so a day that also rises with i
      // puts the plateau's high scores exclusively in the last segment and the
      // boundary between the top two bands lands wherever the split fell. The
      // stride is coprime with the calendar length, so consecutive scores jump
      // 137 days and the two axes decorrelate.
      const day = 20000 + ((i * 137) % 360);
      trades.push({ score: score++, r, entryDay: day, exitDay: day, censored: false });
    }
  }
  return trades;
}

test('the cut lands on a real boundary in the data', () => {
  const cal = calibrateStars(plateauTrades(), { write: false });
  assert.equal(cal.ok, true, cal.reason);
  assert.equal(cal.starCuts.length, 1, `expected one cut, got ${JSON.stringify(cal.starCuts)}`);

  // The fixture's plateaus break at 100 / 400 / 600 / 850, and the biggest step
  // in expectancy is 200|250 at 600. A single cut has to find a real edge, not
  // split the population down the middle regardless of where the outcomes turn.
  const [c] = cal.starCuts;
  assert.ok(
    [100, 400, 600, 850].some((edge) => Math.abs(c - edge) <= 40),
    `cut ${c} does not sit on any plateau boundary`,
  );
});

test('the top band beats the bottom one on separable data', () => {
  const cal = calibrateStars(plateauTrades(), { write: false });
  assert.equal(cal.monotonic, true);
  assert.ok(
    cal.stars[2].expectancyR > cal.stars[1].expectancyR,
    `top band ${cal.stars[2].expectancyR} did not beat bottom band ${cal.stars[1].expectancyR}`,
  );
});

test('neither band is starved to buy an extreme mean', () => {
  const cal = calibrateStars(plateauTrades(), { write: false });
  // Bands are reported on the holdout segment, so the floor is a share of that
  // segment rather than of the whole log.
  const total = cal.split.reportTrades;
  for (const k of [1, 2]) {
    assert.ok(cal.stars[k].trades >= Math.floor(total * 0.1), `band ${k} holds only ${cal.stars[k].trades} of ${total}`);
  }
});

test('calibration refuses a sample too small to say anything', () => {
  const cal = calibrateStars(Array.from({ length: 50 }, (_, i) => ({ score: i, r: 0.1, entryDay: 20000 + i, exitDay: 20000 + i, censored: false })), { write: false });
  assert.equal(cal.ok, false);
  assert.match(cal.reason, /need 200/);
});

// ── the F3 property: boundaries and the numbers about them come from ───────
// ── different data ────────────────────────────────────────────────────────

test('band statistics are measured on trades the boundary search never saw', () => {
  const cal = calibrateStars(plateauTrades(), { write: false });
  assert.equal(cal.ok, true, cal.reason);

  const reported = Object.values(cal.stars).reduce((a, b) => a + b.trades, 0);
  assert.ok(cal.split.searchTrades > 0 && cal.split.reportTrades > 0);
  assert.ok(
    reported <= cal.split.reportTrades,
    `bands report on ${reported} trades but only ${cal.split.reportTrades} were held out`,
  );
  assert.ok(
    cal.split.searchTrades + cal.split.reportTrades <= cal.trades,
    'the segments must not overlap',
  );
});

test('perturbing the holdout cannot move a star boundary', () => {
  // The strongest statement of what F3 was: if the reported segment can change
  // the cuts, then the numbers reported about those cuts are not out of sample.
  const base = plateauTrades();
  const calA = calibrateStars(base, { write: false });

  // Reverse every outcome in the last third of the calendar. If the search set
  // is genuinely separated, the cuts are untouched.
  const boundary = calA.split.bounds.reportStart;
  const perturbed = base.map((t) => (t.entryDay >= boundary ? { ...t, r: -t.r * 3 } : t));
  const calB = calibrateStars(perturbed, { write: false });

  assert.deepEqual(calB.starCuts, calA.starCuts, 'holdout outcomes leaked into the boundary search');
  assert.notDeepEqual(calB.stars, calA.stars, 'sanity: the perturbation should change what is reported');
});

test('a log that cannot be split is refused rather than reported in-sample', () => {
  // Every trade on one day: there is no later segment to hold out, so there is
  // no honest way to report what the bands did.
  const sameDay = Array.from({ length: 1000 }, (_, i) => ({
    score: i, r: i / 1000 - 0.5, entryDay: 1, exitDay: 1, censored: false,
  }));
  const cal = calibrateStars(sameDay, { write: false });
  assert.equal(cal.ok, false);
  assert.match(cal.reason, /separated/);
});
