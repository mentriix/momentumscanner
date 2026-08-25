/**
 * Walk-forward backtest engine.
 *
 * Three phases:
 *
 *   1. Market context — regime timeline from the benchmark plus universe
 *      breadth, and monthly relative-strength rank snapshots. Snapshots are
 *      taken on the last day of each month and only applied to later days, so
 *      no trade is ever ranked using data from its own future.
 *
 *   2. Signal generation — for every symbol, indicators are computed once and
 *      the detectors run on every bar. A setup found on bar i arms a buy-stop at
 *      its pivot; the trade is simulated from bar i+1 onward. This ordering is
 *      what keeps the results honest.
 *
 *   3. Portfolio simulation — trades are independent of each other given the
 *      rules, so they are simulated once and then *selected* by the portfolio
 *      pass under position limits, producing a real compounded equity curve.
 *
 * Known limitation, stated plainly: the universe comes from today's listings,
 * so the study carries survivorship bias. Delisted names are missing, which
 * flatters long-side results. The relative comparisons between setups, scores
 * and regimes — which is what the calibration uses — are far less affected than
 * the absolute return figures.
 */

import { loadDataset, getRegime, latestDay, lastIndexAtOrBefore } from '../dataset.js';
import { computeIndicators, alignBenchmark } from '../indicators.js';
import { detectAll, DETECTOR_IDS } from '../patterns/detectors.js';
import { scoreSetup, starsFor } from '../scoring.js';
import { simulateTrade, normalizeRules } from './rules.js';
import { computeStats } from './stats.js';
import { pctRank, epochDayToISO, isoToEpochDay } from '../util.js';

const WARMUP_BARS = 260; // MA200 + a 52-week high need a year of history

/**
 * @param {object} opts
 * @param {string} [opts.from]  'YYYY-MM-DD'
 * @param {string} [opts.to]
 * @param {string[]} [opts.setups]
 * @param {object} [opts.rules]
 * @param {string[]} [opts.symbols]
 * @param {number} [opts.minRS]
 * @param {number} [opts.minADR]
 * @param {number} [opts.minDollarVolume]
 * @param {string[]} [opts.regimes] only take signals in these regimes
 * @param {function} [opts.onProgress]
 * @param {AbortSignal} [opts.signal]
 */
export function runBacktest(opts = {}) {
  const t0 = Date.now();
  const rules = normalizeRules(opts.rules);
  const onProgress = opts.onProgress;

  const data = loadDataset({ symbols: opts.symbols, onProgress });
  if (!data.series.size) throw new Error('No local data — run a sync first.');
  if (!data.bench) throw new Error('Benchmark history missing — sync SPY or QQQ first.');

  const lastDay = latestDay(data);
  const fromDay = opts.from ? isoToEpochDay(opts.from) : lastDay - 365 * 3;
  const toDay = opts.to ? isoToEpochDay(opts.to) : lastDay;

  // ── Phase 1: market context ─────────────────────────────────────────────
  onProgress?.({ phase: 'regime', done: 0, total: 1, message: 'Building regime timeline…' });
  const regime = getRegime(data);
  const regimeAt = (day) => {
    const i = lastIndexAtOrBefore(data.bench, day);
    return i >= 0 ? { score: regime.score[i], label: regime.label[i] } : { score: 50, label: 'NEUTRAL' };
  };
  const wantRegimes = opts.regimes?.length ? new Set(opts.regimes) : null;

  onProgress?.({ phase: 'ranks', done: 0, total: 1, message: 'Computing relative-strength snapshots…' });
  const rankSnapshots = buildRankSnapshots(data, fromDay - 40, toDay);

  // ── Phase 2: signals + per-trade simulation ─────────────────────────────
  const enabled = opts.setups?.length ? opts.setups : DETECTOR_IDS;
  const wantStates = new Set(rules.states);
  const minRS = opts.minRS ?? 0;
  const minADR = opts.minADR ?? 0;
  const minDV = opts.minDollarVolume ?? 0;

  const trades = [];
  const symbols = [...data.series.keys()];
  let processed = 0;
  let signalCount = 0;

  for (const symbol of symbols) {
    processed++;
    if (opts.signal?.aborted) break;
    if (processed % 50 === 0) {
      onProgress?.({
        phase: 'signals',
        done: processed,
        total: symbols.length,
        message: `Scanning ${symbol} (${trades.length} trades so far)`,
      });
    }

    const s = data.series.get(symbol);
    if (s.n < WARMUP_BARS + 30) continue;
    if (symbol === data.benchSymbol) continue;

    const benchClose = alignBenchmark(s.t, data.bench.t, data.bench.c);
    const ind = computeIndicators(s, benchClose);
    const track = { ma10: ind.ma10, ma20: ind.ma20, atr14: ind.atr14 };

    const startIdx = Math.max(WARMUP_BARS, lastIndexAtOrBefore(s, fromDay));
    const endIdx = lastIndexAtOrBefore(s, toDay);
    if (endIdx <= startIdx) continue;

    // One open trade per symbol at a time: skip bars covered by a live trade.
    let busyUntil = -1;

    for (let i = startIdx; i <= endIdx; i++) {
      if (i <= busyUntil) continue;

      const day = s.t[i];
      const dv = ind.dollarVol[i] ?? 0;
      if (dv < minDV) continue;
      const adr = ind.adr20[i];
      if (!(adr >= minADR)) continue;

      const rsRank = lookupRank(rankSnapshots, symbol, day);
      if (rsRank < minRS) continue;

      const reg = regimeAt(day);
      if (wantRegimes && !wantRegimes.has(reg.label)) continue;

      const setups = detectAll(s, ind, i, enabled);
      if (!setups.length) continue;

      // Take the single best setup per bar — otherwise one stock in one base
      // fires four correlated "trades" and inflates the sample.
      let bestSignal = null;
      for (const setup of setups) {
        if (!wantStates.has(setup.state)) continue;
        const scored = scoreSetup({ s, ind, i, setup, rsRank, regimeScore: reg.score });
        if (scored.total < rules.minScore) continue;
        const { stars } = starsFor(scored.total, setup.type, {
          setup: setup.type,
          state: setup.state,
          regime: reg.label,
          features: scored.features,
        });
        if (stars < rules.minStars) continue;
        if (!bestSignal || scored.total > bestSignal.score) {
          bestSignal = {
            setup,
            score: scored.total,
            stars,
            parts: scored.parts,
            features: scored.features,
            rsRank,
            regimeLabel: reg.label,
            regimeScore: reg.score,
          };
        }
      }
      if (!bestSignal) continue;
      signalCount++;

      const trade = simulateTrade(s, track, i, bestSignal.setup, rules, 10);
      if (!trade) continue;

      trades.push({
        ...trade,
        symbol,
        setup: bestSignal.setup.type,
        state: bestSignal.setup.state,
        score: +bestSignal.score.toFixed(1),
        stars: bestSignal.stars,
        rsRank: bestSignal.rsRank,
        regime: bestSignal.regimeLabel,
        regimeScore: Math.round(bestSignal.regimeScore),
        signalDay: day,
        signalDate: epochDayToISO(day),
        entryDate: epochDayToISO(trade.entryDay),
        exitDate: epochDayToISO(trade.exitDay),
        features: bestSignal.features,
        // The per-dimension breakdown is what lets optimize.js re-weight the
        // score without re-running the whole simulation.
        parts: roundParts(bestSignal.parts),
      });

      busyUntil = trade.exitIdx;
    }
  }

  onProgress?.({ phase: 'portfolio', done: 0, total: 1, message: `Simulating portfolio over ${trades.length} trades…` });

  trades.sort((a, b) => a.entryDay - b.entryDay || b.score - a.score);
  const portfolio = simulatePortfolio(trades, rules, fromDay, toDay);
  const stats = computeStats(trades, portfolio, { fromDay, toDay });

  return {
    trades,
    portfolio,
    stats,
    meta: {
      from: epochDayToISO(fromDay),
      to: epochDayToISO(toDay),
      symbols: symbols.length,
      signalCount,
      tradeCount: trades.length,
      setups: enabled,
      rules,
      benchmark: data.benchSymbol,
      elapsedSec: +((Date.now() - t0) / 1000).toFixed(1),
      survivorshipNote:
        'Universe is built from current listings; delisted companies are absent, which biases absolute returns upward. Relative comparisons between setups, score bands and regimes are the reliable output.',
    },
  };
}

function roundParts(parts) {
  const out = {};
  for (const [k, v] of Object.entries(parts)) out[k] = Math.round(v * 10) / 10;
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Relative-strength snapshots
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Rank every symbol once per month and keep the snapshots in ascending day
 * order. A lookup for day D uses the newest snapshot strictly before D.
 */
function buildRankSnapshots(data, fromDay, toDay) {
  const days = [];
  for (let d = fromDay; d <= toDay; d += 21) days.push(d);
  if (!days.length) days.push(toDay);

  const snaps = [];
  for (const day of days) {
    const perf = [];
    const bySymbol = new Map();
    for (const [sym, s] of data.series) {
      const i = lastIndexAtOrBefore(s, day);
      if (i < 252) continue;
      const q = 63;
      const p0 = s.c[i];
      const p1 = s.c[i - q];
      const p2 = s.c[i - q * 2];
      const p3 = s.c[i - q * 3];
      const p4 = s.c[i - q * 4];
      if (!(p1 > 0 && p2 > 0 && p3 > 0 && p4 > 0)) continue;
      const w = 0.4 * (p0 / p1) + 0.2 * (p1 / p2) + 0.2 * (p2 / p3) + 0.2 * (p3 / p4);
      if (!Number.isFinite(w)) continue;
      perf.push(w);
      bySymbol.set(sym, w);
    }
    if (!perf.length) continue;
    const sorted = Float64Array.from(perf).sort();
    const ranks = new Map();
    for (const [sym, w] of bySymbol) ranks.set(sym, Math.max(1, Math.min(99, Math.round(pctRank(sorted, w)))));
    snaps.push({ day, ranks });
  }
  return snaps;
}

function lookupRank(snaps, symbol, day) {
  let lo = 0;
  let hi = snaps.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (snaps[mid].day < day) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (best < 0) return 50;
  return snaps[best].ranks.get(symbol) ?? 50;
}

// ─────────────────────────────────────────────────────────────────────────────
// Portfolio
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Compound the selected trades under position limits.
 *
 * Trades are pre-simulated, so this pass only decides which ones get taken:
 * on each day, candidates are ranked by score and accepted while there is room.
 * Rejected candidates are counted so the report can show how much opportunity
 * the limits filtered out.
 */
export function simulatePortfolio(trades, rules, fromDay, toDay) {
  const startEquity = 100_000;
  let equity = startEquity;
  let peak = equity;
  let maxDD = 0;

  const byEntryDay = new Map();
  for (const t of trades) {
    const arr = byEntryDay.get(t.entryDay) ?? [];
    arr.push(t);
    byEntryDay.set(t.entryDay, arr);
  }

  const exitsByDay = new Map();
  const open = new Map();      // symbol -> position
  const curve = [];
  const taken = [];
  let rejectedSlots = 0;
  let rejectedDup = 0;

  const days = [...new Set([...byEntryDay.keys(), ...trades.map((t) => t.exitDay)])].sort((a, b) => a - b);

  for (const day of days) {
    if (day < fromDay || day > toDay) continue;

    // Close everything exiting today first — that frees slots for new entries.
    for (const pos of exitsByDay.get(day) ?? []) {
      equity += pos.riskDollars * pos.trade.r;
      open.delete(pos.trade.symbol);
      taken.push({ ...pos.trade, riskDollars: pos.riskDollars, pnl: pos.riskDollars * pos.trade.r });
    }

    const candidates = (byEntryDay.get(day) ?? []).slice().sort((a, b) => b.score - a.score);
    let newToday = 0;
    for (const t of candidates) {
      if (open.has(t.symbol)) {
        rejectedDup++;
        continue;
      }
      if (open.size >= rules.maxPositions) {
        rejectedSlots++;
        continue;
      }
      if (newToday >= rules.maxNewPerDay) {
        rejectedSlots++;
        continue;
      }

      const riskDollars = equity * (rules.riskPerTradePct / 100);
      const shares = riskDollars / t.riskPerShare;
      const notional = shares * t.entry;
      const capped = Math.min(notional, equity * (rules.maxPositionPct / 100));
      const scale = notional > 0 ? capped / notional : 0;
      const effectiveRisk = riskDollars * scale;
      if (!(effectiveRisk > 0)) continue;

      const pos = { trade: t, riskDollars: effectiveRisk };
      open.set(t.symbol, pos);
      newToday++;
      const arr = exitsByDay.get(t.exitDay) ?? [];
      arr.push(pos);
      exitsByDay.set(t.exitDay, arr);
    }

    if (equity > peak) peak = equity;
    const dd = peak > 0 ? ((equity - peak) / peak) * 100 : 0;
    if (dd < maxDD) maxDD = dd;
    curve.push({ day, date: epochDayToISO(day), equity: Math.round(equity), openPositions: open.size, drawdownPct: +dd.toFixed(2) });
  }

  // Anything still open at the end settles at its simulated exit.
  for (const pos of open.values()) {
    equity += pos.riskDollars * pos.trade.r;
    taken.push({ ...pos.trade, riskDollars: pos.riskDollars, pnl: pos.riskDollars * pos.trade.r });
  }

  return {
    startEquity,
    endEquity: Math.round(equity),
    maxDrawdownPct: +maxDD.toFixed(2),
    curve,
    taken,
    rejectedSlots,
    rejectedDup,
  };
}
