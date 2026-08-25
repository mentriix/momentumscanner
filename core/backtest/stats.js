/**
 * Backtest statistics.
 *
 * Two levels of reporting, because they answer different questions:
 *
 *   Signal level  — every trade the rules generated, sized at a flat 1R. This
 *                   is the honest measure of whether a setup has an edge, free
 *                   of position-limit luck.
 *   Portfolio     — the compounded equity curve under real constraints.
 *
 * Expectancy is quoted in R (multiples of the initial risk) because that is the
 * only unit that lets a 2% stop and a 9% stop be compared.
 */

import { mean, median, round } from '../util.js';

/** Aggregate a list of trades into a stat block. */
export function aggregate(trades) {
  const n = trades.length;
  if (!n) {
    return {
      trades: 0, winRate: 0, expectancyR: 0, avgWinR: 0, avgLossR: 0,
      profitFactor: 0, totalR: 0, medianR: 0, avgBarsHeld: 0,
      avgMfeR: 0, avgMaeR: 0, bestR: 0, worstR: 0, payoffRatio: 0,
    };
  }

  const rs = trades.map((t) => t.r);
  const wins = rs.filter((r) => r > 0);
  const losses = rs.filter((r) => r <= 0);
  const grossWin = wins.reduce((a, b) => a + b, 0);
  const grossLoss = Math.abs(losses.reduce((a, b) => a + b, 0));

  const avgWinR = wins.length ? grossWin / wins.length : 0;
  const avgLossR = losses.length ? grossLoss / losses.length : 0;

  return {
    trades: n,
    winRate: round((wins.length / n) * 100, 1),
    expectancyR: round(mean(rs), 3),
    totalR: round(rs.reduce((a, b) => a + b, 0), 1),
    medianR: round(median(rs), 3),
    avgWinR: round(avgWinR, 2),
    avgLossR: round(avgLossR, 2),
    payoffRatio: round(avgLossR > 0 ? avgWinR / avgLossR : 0, 2),
    profitFactor: round(grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 99 : 0, 2),
    avgBarsHeld: round(mean(trades.map((t) => t.barsHeld)), 1),
    avgMfeR: round(mean(trades.map((t) => t.mfeR ?? 0)), 2),
    avgMaeR: round(mean(trades.map((t) => t.maeR ?? 0)), 2),
    bestR: round(Math.max(...rs), 2),
    worstR: round(Math.min(...rs), 2),
    // Standard error of the mean R — the number that says whether an
    // expectancy is a finding or a coincidence.
    seR: round(stderr(rs), 3),
    tStat: round(tStat(rs), 2),
  };
}

function stderr(xs) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  const v = xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1);
  return Math.sqrt(v / xs.length);
}

function tStat(xs) {
  const se = stderr(xs);
  return se > 0 ? mean(xs) / se : 0;
}

/** Group trades by a key function and aggregate each group. */
export function groupBy(trades, keyFn) {
  const groups = new Map();
  for (const t of trades) {
    const k = keyFn(t);
    if (k === null || k === undefined) continue;
    const arr = groups.get(k) ?? [];
    arr.push(t);
    groups.set(k, arr);
  }
  const out = {};
  for (const [k, arr] of groups) out[k] = aggregate(arr);
  return out;
}

/** Full report: overall, per setup, per star, per regime, per exit reason, by year. */
export function computeStats(trades, portfolio, { fromDay, toDay } = {}) {
  const overall = aggregate(trades);

  const years = (toDay - fromDay) / 365.25;
  const totalReturn = portfolio.startEquity > 0
    ? ((portfolio.endEquity - portfolio.startEquity) / portfolio.startEquity) * 100
    : 0;
  const cagr = years > 0 && portfolio.endEquity > 0
    ? ((portfolio.endEquity / portfolio.startEquity) ** (1 / years) - 1) * 100
    : 0;

  const monthly = monthlyReturns(portfolio.curve);
  const sharpe = monthly.length > 1 ? sharpeFromMonthly(monthly) : 0;

  return {
    overall,
    portfolio: {
      startEquity: portfolio.startEquity,
      endEquity: portfolio.endEquity,
      totalReturnPct: round(totalReturn, 1),
      cagrPct: round(cagr, 1),
      maxDrawdownPct: portfolio.maxDrawdownPct,
      calmar: round(portfolio.maxDrawdownPct < 0 ? cagr / Math.abs(portfolio.maxDrawdownPct) : 0, 2),
      sharpe: round(sharpe, 2),
      tradesTaken: portfolio.taken.length,
      rejectedSlots: portfolio.rejectedSlots,
      rejectedDup: portfolio.rejectedDup,
      years: round(years, 2),
    },
    bySetup: groupBy(trades, (t) => t.setup),
    byStars: groupBy(trades, (t) => t.stars),
    byRegime: groupBy(trades, (t) => t.regime),
    byExitReason: groupBy(trades, (t) => t.reason),
    byYear: groupBy(trades, (t) => t.entryDate?.slice(0, 4)),
    byScoreBucket: groupBy(trades, (t) => scoreBucket(t.score)),
    byRsBucket: groupBy(trades, (t) => rsBucket(t.rsRank)),
    monthly,
  };
}

export function scoreBucket(score) {
  if (!Number.isFinite(score)) return null;
  const lo = Math.floor(score / 5) * 5;
  return `${lo}-${lo + 5}`;
}

export function rsBucket(rs) {
  if (!Number.isFinite(rs)) return null;
  const lo = Math.floor(rs / 10) * 10;
  return `${lo}-${lo + 10}`;
}

function monthlyReturns(curve) {
  if (!curve?.length) return [];
  const byMonth = new Map();
  for (const p of curve) byMonth.set(p.date.slice(0, 7), p.equity);
  const months = [...byMonth.keys()].sort();
  const out = [];
  let prev = null;
  for (const m of months) {
    const eq = byMonth.get(m);
    if (prev != null && prev > 0) out.push({ month: m, returnPct: round(((eq - prev) / prev) * 100, 2), equity: eq });
    prev = eq;
  }
  return out;
}

function sharpeFromMonthly(monthly) {
  const rs = monthly.map((m) => m.returnPct / 100);
  const m = mean(rs);
  const v = rs.reduce((a, b) => a + (b - m) ** 2, 0) / (rs.length - 1);
  const sd = Math.sqrt(v);
  return sd > 0 ? (m / sd) * Math.sqrt(12) : 0;
}
