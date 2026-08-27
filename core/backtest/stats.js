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

import { mean, median, round, epochDayToISO } from '../util.js';

// ─────────────────────────────────────────────────────────────────────────────
// Uncertainty
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Standard error of a mean R, allowing for trades that are not independent.
 *
 * A three-year run of this strategy enters roughly 31 positions a day. Those
 * are not 31 independent draws: they share the day's market move, they share a
 * regime, and they frequently share a sector. The plain sqrt(n) formula treats
 * them as independent anyway, which is what turned a 0.098R edge into a
 * t-statistic of 8.27 — an arithmetic result, not an empirical one.
 *
 * Clustering by entry day is the standard remedy and the right unit here,
 * because the shared shock is the trading session. The estimator is the usual
 * cluster-robust sandwich for a sample mean:
 *
 *     Var(mean) = [G/(G-1)] * SUM_g (SUM_{i in g} e_i)^2 / n^2 ,  e_i = r_i - mean
 *
 * With one trade per cluster it collapses to the independent formula, so it is
 * never worse than what it replaces — it just stops pretending when the trades
 * pile up on a handful of days.
 *
 * @param {number[]} values
 * @param {Array<number|string>} clusters  cluster key per value, same order
 */
export function clusteredStderr(values, clusters) {
  const n = values.length;
  if (n < 2) return 0;
  const m = mean(values);

  const sums = new Map();
  for (let i = 0; i < n; i++) {
    const k = clusters[i];
    sums.set(k, (sums.get(k) ?? 0) + (values[i] - m));
  }
  const G = sums.size;
  if (G < 2) return 0;

  let acc = 0;
  for (const s of sums.values()) acc += s * s;
  const varMean = (G / (G - 1)) * (acc / (n * n));
  return varMean > 0 ? Math.sqrt(varMean) : 0;
}

/** Aggregate a list of trades into a stat block. */
export function aggregate(trades) {
  const n = trades.length;
  if (!n) {
    return {
      trades: 0, winRate: 0, expectancyR: 0, avgWinR: 0, avgLossR: 0,
      profitFactor: 0, totalR: 0, medianR: 0, avgBarsHeld: 0,
      avgMfeR: 0, avgMaeR: 0, bestR: 0, worstR: 0, payoffRatio: 0,
      seR: 0, tStat: 0, seRClustered: 0, tStatClustered: 0, clusters: 0,
    };
  }

  const rs = trades.map((t) => t.r);
  // Entry day is the shared shock. A trade with no entryDay (a hand-built
  // fixture) becomes its own cluster, which is the independent case.
  const days = trades.map((t, i) => t.entryDay ?? `solo${i}`);
  const seCl = clusteredStderr(rs, days);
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
    // Two standard errors, because they answer different questions and the
    // difference between them is itself informative.
    //
    // `seR` assumes independent trades. It is kept for continuity and because
    // it is the right figure when a subset happens to be spread thinly across
    // many days. `seRClustered` groups by entry day and is the one to quote:
    // it is the honest measure of whether an expectancy is a finding or a
    // coincidence, and every adoption gate in the app now uses it.
    seR: round(stderr(rs), 3),
    tStat: round(tStat(rs), 2),
    seRClustered: round(seCl, 3),
    tStatClustered: round(seCl > 0 ? mean(rs) / seCl : 0, 2),
    clusters: new Set(days).size,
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

  // Annualise over the period the equity curve actually covers, not the period
  // that was requested.
  //
  // The engine needs 260 bars of warmup before it will look at a symbol, so a
  // run asked for three years from a store that only holds three years starts
  // trading roughly a year late. `years` used to come from (toDay - fromDay),
  // which on a measured run reported 2.98 years for a curve spanning 2.06 —
  // and CAGR, being the number that divides by it, came out a third too low.
  // Calmar inherited the error. The curve knows its own span; ask it.
  const curve = portfolio.curve ?? [];
  const activeFrom = curve.length ? curve[0].day : fromDay;
  const activeTo = curve.length ? curve[curve.length - 1].day : toDay;
  const years = (activeTo - activeFrom) / 365.25;
  const requestedYears = (toDay - fromDay) / 365.25;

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
      maxRealisedDrawdownPct: portfolio.maxRealisedDrawdownPct ?? portfolio.maxDrawdownPct,
      calmar: round(portfolio.maxDrawdownPct < 0 ? cagr / Math.abs(portfolio.maxDrawdownPct) : 0, 2),
      sharpe: round(sharpe, 2),
      tradesTaken: portfolio.taken.length,
      // The portfolio limits mean these figures rest on a small fraction of the
      // signal log. Showing the ratio stops a 247-trade equity curve reading as
      // if it were the 15,628-trade sample beside it.
      signalTrades: trades.length,
      takenPct: trades.length ? round((portfolio.taken.length / trades.length) * 100, 1) : 0,
      rejectedSlots: portfolio.rejectedSlots,
      rejectedDup: portfolio.rejectedDup,
      years: round(years, 2),
      requestedYears: round(requestedYears, 2),
      activeFrom: epochDayToISO(activeFrom),
      activeTo: epochDayToISO(activeTo),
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

/**
 * Drop trades too close to the end of the data to have resolved either way.
 *
 * A backtest's final months do not behave like the rest of it. A losing trade
 * hits its stop in a handful of bars and closes; a winner needs twenty or more
 * to reach a target, a trail or a time stop, so when the data runs out it is
 * still open and gets filtered as censored — correctly, since its R is a
 * snapshot rather than an outcome. Keep the closed ones and the tail of the log
 * is all fast losers. Measured on a three-year run: 79% of the trades entered in
 * the last three weeks were still open, the closed remainder exited on a stop
 * 56% of the time against 37% everywhere else, and the final half-year came out
 * at -0.55R on a 17.6% win rate against +0.13R over the three years before it.
 * That alone dragged the evidence model's holdout from +0.11R to -0.02R and made
 * a working base rate look like a dead one.
 *
 * So cut the window back by one full holding period: every trade left had the
 * room to finish. The horizon is read from the log rather than assumed, because
 * the engine caps a hold at `maxHoldDays` bars — the longest span actually
 * observed is therefore the true bound, not an estimate of it.
 */
export function embargoEdge(trades) {
  if (!trades.length) return { kept: trades, horizon: 0, cutoff: null, dropped: 0 };

  let lastDay = -Infinity;
  let horizon = 0;
  for (const t of trades) {
    if (t.entryDay > lastDay) lastDay = t.entryDay;
    if (!t.censored && Number.isFinite(t.exitDay)) {
      const span = t.exitDay - t.entryDay;
      if (span > horizon) horizon = span;
    }
  }

  const cutoff = lastDay - horizon;
  const kept = trades.filter((t) => t.entryDay <= cutoff);
  return { kept, horizon, cutoff, dropped: trades.length - kept.length };
}

// ─────────────────────────────────────────────────────────────────────────────
// Research splits
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Split a trade log into FIT / SELECT / REPORT, purged and embargoed.
 *
 * Every consumer used to carve its own `sorted.slice(0, cut)` at the same
 * point, which produced two problems the audit found.
 *
 * The first was that nothing separated the segments. Trades entered on one day
 * landed on both sides of an index cut, and a position entered just before the
 * boundary stayed open for up to a full holding period afterwards — so the last
 * weeks of training and the first weeks of testing shared not just a regime but
 * literal price bars. That is fixed here by splitting on a DATE rather than an
 * index (so a day cannot straddle), by PURGING any trade whose position was
 * still open when the next segment began, and by EMBARGOING a short gap after
 * each boundary.
 *
 * The second was that the same holdout was consumed three times in one
 * calibration — weights were adopted on it, then the model was adopted on it,
 * then the star bands were cut across it. Three segments fix that by giving
 * each job its own job:
 *
 *   FIT     build things: lift tables, bucket edges, band boundaries, weights
 *   SELECT  choose between things: alpha, band count, whether to adopt at all
 *   REPORT  measure things: every statistic shown to the user, and nothing else
 *
 * REPORT never influences a parameter. It carries exactly one bit back — a veto
 * if it flatly contradicts SELECT — because shipping a rating that the final
 * holdout rejects would be worse than the leakage of that single bit.
 *
 * The embargo is the larger of López de Prado's 1%-of-span rule and the median
 * holding period, which is what actually governs how long two trades can share
 * information. The maximum holding period would be more conservative still, but
 * at 172 days against a two-year sample it consumes half the study.
 *
 * @param {Array} trades  resolved trades, each with entryDay and exitDay
 * @param {object} opts
 * @param {number[]} [opts.weights=[0.5,0.2,0.3]] share of trades per segment
 * @returns {{fit:Array, select:Array, report:Array, bounds:object, embargoDays:number, purged:number}}
 */
export function splitTrades(trades, { weights = [0.5, 0.2, 0.3] } = {}) {
  const sorted = [...trades].sort((a, b) => a.entryDay - b.entryDay);
  const n = sorted.length;
  const empty = { fit: [], select: [], report: [], bounds: {}, embargoDays: 0, purged: 0 };
  if (n < 3) return empty;

  const spanDays = sorted[n - 1].entryDay - sorted[0].entryDay;
  const holds = sorted
    .map((t) => t.exitDay - t.entryDay)
    .filter((d) => Number.isFinite(d) && d >= 0)
    .sort((a, b) => a - b);
  const medianHold = holds.length ? holds[holds.length >> 1] : 0;
  const embargoDays = Math.max(Math.ceil(spanDays * 0.01), medianHold);

  // Boundary DAYS chosen from trade-count quantiles, so the segments are
  // balanced, but applied as dates so no day is split across two segments.
  const dayAt = (frac) => sorted[Math.min(n - 1, Math.floor(n * frac))].entryDay;
  const b1 = dayAt(weights[0]);
  const b2 = dayAt(weights[0] + weights[1]);

  const fitRaw = sorted.filter((t) => t.entryDay < b1);
  const selRaw = sorted.filter((t) => t.entryDay >= b1 + embargoDays && t.entryDay < b2);
  const repRaw = sorted.filter((t) => t.entryDay >= b2 + embargoDays);

  // Purge: a trade whose position was still open when the next segment began
  // shares bars with it and cannot be used to fit or select against it.
  const fit = fitRaw.filter((t) => t.exitDay < b1);
  const select = selRaw.filter((t) => t.exitDay < b2);
  const report = repRaw;

  return {
    fit,
    select,
    report,
    bounds: { fitEnd: b1, selectStart: b1 + embargoDays, selectEnd: b2, reportStart: b2 + embargoDays },
    embargoDays,
    purged: (fitRaw.length - fit.length) + (selRaw.length - select.length) + (n - fitRaw.length - selRaw.length - repRaw.length),
  };
}

/**
 * Standard error of a top-quintile-minus-bottom-quintile difference, clustered
 * by entry day. This is the yardstick every adoption gate is measured against,
 * so that "is this separation real?" is answered by the data's own noise rather
 * than by a constant somebody picked.
 */
export function separationStderr(topTrades, bottomTrades) {
  const seTop = clusteredStderr(topTrades.map((t) => t.r), topTrades.map((t, i) => t.entryDay ?? `a${i}`));
  const seBot = clusteredStderr(bottomTrades.map((t) => t.r), bottomTrades.map((t, i) => t.entryDay ?? `b${i}`));
  return Math.sqrt(seTop * seTop + seBot * seBot);
}
