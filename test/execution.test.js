/**
 * Trade execution integrity (audit F21).
 *
 * The rule these tests defend is narrow and absolute: a simulated fill must be
 * one a real order could have got. Everything else about the backtest can be
 * argued over; a trade that books a profit after its stop traded is simply
 * fiction, and one such trade in the log poisons every statistic built on it.
 *
 * The failure was not in the R arithmetic. It was in the same-bar stop check,
 * which carried a condition with no else branch, so an entry bar that opened
 * at or below the stop escaped the check entirely and the position ran on.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { simulateTrade, normalizeRules } from '../core/backtest/rules.js';
import { seriesFromRows, ADJ } from '../core/store.js';

/** Bars as [o, h, l, c]; a flat 1.0 ATR track is enough for these rules. */
function mk(rows) {
  const s = seriesFromRows(
    'T',
    rows.map((b, i) => ({ t: 20000 + i, o: b[0], h: b[1], l: b[2], c: b[3], v: 1e6, ac: b[3] })),
    ADJ.SPLIT_DIV,
    100,
  );
  return {
    s,
    track: { ma10: new Float64Array(s.n), ma20: new Float64Array(s.n), atr14: new Float64Array(s.n).fill(1) },
  };
}

/** Rules with the management layer switched off, so only entry and stop are under test. */
const plain = (over = {}) =>
  normalizeRules({ partialAtR: 0, breakevenAtR: 0, trailMA: 'none', timeStopDays: 0, gapGuardPct: 0, ...over });

// ── the reported failure ───────────────────────────────────────────────────

test('entry bar that opened below the stop is stopped, not run on', () => {
  // The exact reproduction from the audit: open 88 (below the 90 stop), low 86,
  // then a rally to 112 which triggers the 105 buy-stop.
  const { s, track } = mk([
    [100, 100, 100, 100],
    [88, 112, 86, 110],
    [110, 130, 109, 128],
    [128, 132, 127, 131],
  ]);
  const t = simulateTrade(s, track, 0, { pivot: 105, stop: 90 }, plain(), 10);

  assert.ok(t, 'the trade is entered — the pivot really did trade');
  assert.equal(t.reason, 'stop');
  assert.equal(t.exitIdx, t.entryIdx, 'entered and stopped on the same bar');
  assert.ok(t.r < 0, `expected a loss, got ${t.r.toFixed(2)}R`);
  assert.ok(t.r > -1.2, `a stop-out is about -1R, got ${t.r.toFixed(2)}R`);
});

test('the exit price on the entry bar is the stop, not the open', () => {
  // We were not holding at the open, so a "gap through the stop" fill at 88
  // would be an exit at a price that printed before we owned anything.
  const { s, track } = mk([
    [100, 100, 100, 100],
    [88, 112, 86, 110],
    [110, 130, 109, 128],
  ]);
  const t = simulateTrade(s, track, 0, { pivot: 105, stop: 90 }, plain(), 10);
  // exit is the stop less slippage and commission.
  assert.ok(Math.abs(t.exit - 90 * (1 - 0.0011)) < 0.01, `exit ${t.exit}, expected ~89.90`);
});

// ── the cases that already worked must keep working ────────────────────────

test('same bar, open above the stop — unchanged behaviour', () => {
  const { s, track } = mk([
    [100, 100, 100, 100],
    [106, 112, 86, 110],
    [110, 130, 109, 128],
  ]);
  const t = simulateTrade(s, track, 0, { pivot: 105, stop: 90 }, plain(), 10);
  assert.equal(t.reason, 'stop');
  assert.ok(Math.abs(t.r + 1.01) < 0.02, `expected ~-1.01R, got ${t.r.toFixed(2)}R`);
});

test('a later bar gapping through the stop fills at the open, which is worse', () => {
  const { s, track } = mk([
    [100, 100, 100, 100],
    [106, 112, 104, 110],   // clean entry
    [70, 72, 68, 69],       // gaps far below the 90 stop overnight
    [69, 70, 68, 69],
  ]);
  const t = simulateTrade(s, track, 0, { pivot: 105, stop: 90 }, plain(), 10);
  assert.equal(t.reason, 'stop');
  assert.ok(t.r < -1.5, `a gap through the stop must cost more than 1R, got ${t.r.toFixed(2)}R`);
  assert.ok(Math.abs(t.exit - 70 * (1 - 0.0011)) < 0.01, 'filled at the open, not the stop');
});

test('a bar reaching both the profit target and the stop takes the stop', () => {
  const { s, track } = mk([
    [100, 100, 100, 100],
    [105, 106, 104, 105],
    [105, 140, 94, 96],     // +3.5R high and -1.1R low in one candle
    [96, 97, 95, 96],
  ]);
  const rules = normalizeRules({ partialAtR: 3, partialSize: 0.5, breakevenAtR: 0, trailMA: 'none', timeStopDays: 0, gapGuardPct: 0 });
  const t = simulateTrade(s, track, 0, { pivot: 105, stop: 95 }, rules, 10);
  assert.equal(t.reason, 'stop');
  assert.equal(t.partialTaken, false, 'the partial must not be booked on a bar that stopped out');
  assert.ok(t.r < 0);
});

test('the gap guard still rejects a chase', () => {
  const { s, track } = mk([
    [100, 100, 100, 100],
    [120, 125, 118, 124],   // opens 19% past the pivot
    [124, 130, 123, 129],
  ]);
  assert.equal(simulateTrade(s, track, 0, { pivot: 101, stop: 95 }, plain({ gapGuardPct: 4 }), 10), null);
});

test('a setup whose stop breaks before the pivot ever trades is void', () => {
  const { s, track } = mk([
    [100, 100, 100, 100],
    [99, 100, 88, 89],      // stop 90 taken out, pivot 105 never reached
    [89, 92, 88, 91],
  ]);
  assert.equal(simulateTrade(s, track, 0, { pivot: 105, stop: 90 }, plain(), 10), null);
});

// ── the invariant, stated directly ─────────────────────────────────────────

test('no trade can profit from a bar on which its stop traded', () => {
  // Sweep the ambiguous geometry: entry bars that open anywhere from far below
  // the stop to well above it, all of which rally through the pivot and all of
  // which print a low under the stop.
  const pivot = 105;
  const stop = 90;
  for (let open = 80; open <= 104; open += 2) {
    for (let low = 70; low <= stop; low += 5) {
      const { s, track } = mk([
        [100, 100, 100, 100],
        [open, 140, low, 138],       // huge rally, but the stop traded
        [138, 150, 137, 149],
        [149, 155, 148, 154],
      ]);
      const t = simulateTrade(s, track, 0, { pivot, stop }, plain(), 10);
      if (!t) continue;
      assert.ok(
        t.r < 0,
        `open ${open} low ${low}: booked ${t.r.toFixed(2)}R on a bar whose stop traded`,
      );
      assert.equal(t.exitIdx, t.entryIdx, `open ${open} low ${low}: should exit on the entry bar`);
    }
  }
});

test('a clean winner is untouched by the fix', () => {
  const { s, track } = mk([
    [100, 100, 100, 100],
    [106, 112, 104, 110],
    [110, 122, 109, 121],   // +1R territory, never near the stop
    [121, 136, 120, 135],   // +3R
    [135, 140, 134, 139],
  ]);
  const t = simulateTrade(s, track, 0, { pivot: 105, stop: 95 }, plain(), 10);
  assert.ok(t.r > 1, `a clean winner should still book a profit, got ${t.r.toFixed(2)}R`);
  assert.ok(t.exitIdx > t.entryIdx);
});

test('execution never reads a bar before the signal bar', () => {
  // Everything up to and including the signal bar is deliberately hostile: if
  // any of it reached the simulation the trade would look completely different.
  const { s, track } = mk([
    [999, 999, 1, 999],
    [999, 999, 1, 999],
    [100, 100, 100, 100],   // signal bar, index 2
    [106, 112, 104, 110],
    [110, 122, 109, 121],
    [121, 136, 120, 135],
  ]);
  const t = simulateTrade(s, track, 2, { pivot: 105, stop: 95 }, plain(), 10);
  assert.equal(t.entryIdx, 3, 'entry must be the first bar after the signal');
  assert.ok(t.r > 0);
});
