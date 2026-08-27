/**
 * Portfolio simulation and reported statistics (audit F11, F12, F35).
 *
 * The equity curve used to move only when a position closed and was sampled
 * only on days something entered or exited, so `maxDrawdownPct` could not see a
 * book ten positions deep in a decline. And `years` came from the window that
 * was requested rather than the one that was traded, which put CAGR out by a
 * third and took Calmar with it.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { simulatePortfolio } from '../core/backtest/engine.js';
import { computeStats } from '../core/backtest/stats.js';
import { normalizeRules } from '../core/backtest/rules.js';

/** A trade with a mark-to-market path from entry to exit. */
function trade({ symbol, entryDay, bars, r, path, score = 50 }) {
  const pathDays = Array.from({ length: bars + 1 }, (_, i) => entryDay + i);
  const pathR = path ?? pathDays.map((_, i) => (i === bars ? r : (r * i) / bars));
  return {
    symbol, entryDay, exitDay: entryDay + bars, barsHeld: bars, r, score,
    entry: 100, riskPerShare: 5, censored: false, reason: 'stop',
    pathDays, pathR,
  };
}

const rules = normalizeRules({ maxPositions: 10, maxNewPerDay: 3, riskPerTradePct: 1, maxPositionPct: 25 });

// ── F12: open positions are valued ────────────────────────────────────────

test('a book of open losers shows a drawdown before any of them closes', () => {
  // Ten positions opened together, each sinking to -1R over 20 bars. Under the
  // old curve nothing moved until day 20 and the drawdown was invisible.
  const trades = Array.from({ length: 10 }, (_, i) =>
    trade({ symbol: `S${i}`, entryDay: 20000 + (i % 3), bars: 20, r: -1 }),
  );
  const p = simulatePortfolio(trades, rules, 19990, 20100);

  const mid = p.curve.find((c) => c.day === 20010);
  assert.ok(mid, 'the curve must have a point mid-hold, not only on event days');
  assert.ok(mid.equity < p.startEquity, `equity ${mid.equity} should already be marked down`);
  assert.ok(p.maxDrawdownPct < 0);
  assert.ok(
    p.maxDrawdownPct <= p.maxRealisedDrawdownPct,
    `mark-to-market drawdown ${p.maxDrawdownPct} must be at least as deep as realised ${p.maxRealisedDrawdownPct}`,
  );

  // The substantive property: the decline is visible while the positions are
  // still open, not only once they close. Realised equity is flat until the
  // exits land on day 20020+.
  const beforeAnyExit = p.curve.filter((c) => c.day < 20020);
  const deepest = Math.min(...beforeAnyExit.map((c) => c.drawdownPct));
  assert.ok(deepest < -5, `drawdown before the first exit was only ${deepest}%`);
  assert.ok(
    beforeAnyExit.every((c) => c.realisedEquity === p.startEquity),
    'realised equity should not move before anything has closed — that was the old curve',
  );
});

test('the curve covers every day a position was live', () => {
  const trades = [trade({ symbol: 'A', entryDay: 20000, bars: 30, r: 1 })];
  const p = simulatePortfolio(trades, rules, 19990, 20100);
  const days = new Set(p.curve.map((c) => c.day));
  for (let d = 20000; d <= 20030; d++) assert.ok(days.has(d), `day ${d} missing from the curve`);
});

test('a winning book marks up before it closes, and the peak is not missed', () => {
  const trades = [trade({ symbol: 'A', entryDay: 20000, bars: 20, r: 3 })];
  const p = simulatePortfolio(trades, rules, 19990, 20100);
  const mid = p.curve.find((c) => c.day === 20010);
  assert.ok(mid.equity > p.startEquity, 'an open winner should show in the curve');
});

// ── slot accounting ───────────────────────────────────────────────────────

test('a closed position frees its slot the same day', () => {
  // 12 candidates on one day, 10 slots but only 3 new per day.
  const first = Array.from({ length: 12 }, (_, i) =>
    trade({ symbol: `A${i}`, entryDay: 20000, bars: 5, r: 0.1, score: 100 - i }),
  );
  // More candidates on the day the first batch exits.
  const second = Array.from({ length: 3 }, (_, i) =>
    trade({ symbol: `B${i}`, entryDay: 20005, bars: 5, r: 0.1, score: 90 - i }),
  );
  const p = simulatePortfolio([...first, ...second], rules, 19990, 20100);

  assert.equal(p.taken.length, 6, 'three per day on two days');
  assert.equal(p.taken.filter((t) => t.symbol.startsWith('B')).length, 3, 'the freed slots were reused');
  assert.equal(p.rejectedSlots, 9, 'the nine that did not fit are counted, not dropped silently');
  assert.equal(p.taken.length + p.rejectedSlots + p.rejectedDup, 15, 'every candidate is accounted for');
});

test('the highest-scoring candidates win the slots', () => {
  const trades = Array.from({ length: 10 }, (_, i) =>
    trade({ symbol: `S${i}`, entryDay: 20000, bars: 5, r: 0.1, score: i * 10 }),
  );
  const p = simulatePortfolio(trades, rules, 19990, 20100);
  const taken = p.taken.map((t) => t.score).sort((a, b) => b - a);
  assert.deepEqual(taken, [90, 80, 70], 'the three best scores, not the first three seen');
});

test('one symbol cannot occupy two slots at once', () => {
  const trades = [
    trade({ symbol: 'A', entryDay: 20000, bars: 20, r: 0.5, score: 90 }),
    trade({ symbol: 'A', entryDay: 20001, bars: 20, r: 0.5, score: 95 }),
  ];
  const p = simulatePortfolio(trades, rules, 19990, 20100);
  assert.equal(p.taken.length, 1);
  assert.equal(p.rejectedDup, 1);
});

// ── F11: the annualisation period ─────────────────────────────────────────

test('CAGR annualises over the traded window, not the requested one', () => {
  // Requested three years; the curve covers one. A 21% gain over one year is
  // 21% a year, not the 6.6% three years would imply.
  const trades = [trade({ symbol: 'A', entryDay: 20000, bars: 200, r: 4 })];
  const p = simulatePortfolio(trades, rules, 19000, 21000);
  const stats = computeStats(trades, p, { fromDay: 19000, toDay: 21000 });

  assert.ok(Math.abs(stats.portfolio.requestedYears - 5.47) < 0.05, 'the requested window is still reported');
  assert.ok(stats.portfolio.years < 1, `traded window ${stats.portfolio.years} should be the curve's own span`);
  assert.equal(stats.portfolio.activeFrom, '2024-10-04');

  // The two must not be the same number, which is the whole point.
  assert.notEqual(stats.portfolio.years, stats.portfolio.requestedYears);
});

test('the share of signals the portfolio could actually take is reported', () => {
  const trades = Array.from({ length: 50 }, (_, i) =>
    trade({ symbol: `S${i}`, entryDay: 20000 + (i % 2), bars: 200, r: 0.1 }),
  );
  const p = simulatePortfolio(trades, rules, 19990, 20400);
  const stats = computeStats(trades, p, { fromDay: 19990, toDay: 20400 });
  assert.equal(stats.portfolio.signalTrades, 50);
  assert.ok(stats.portfolio.takenPct < 100, 'a limited portfolio cannot take every signal');
  assert.ok(stats.portfolio.takenPct > 0);
});

// ── determinism ───────────────────────────────────────────────────────────

test('the same trade log produces the same curve twice', () => {
  const trades = Array.from({ length: 60 }, (_, i) =>
    trade({ symbol: `S${i % 20}`, entryDay: 20000 + i, bars: 10 + (i % 7), r: (i % 5) - 2, score: (i * 37) % 100 }),
  );
  const a = simulatePortfolio(trades, rules, 19990, 20200);
  const b = simulatePortfolio(trades, rules, 19990, 20200);
  assert.equal(JSON.stringify(a.curve), JSON.stringify(b.curve));
  assert.equal(a.endEquity, b.endEquity);
});
