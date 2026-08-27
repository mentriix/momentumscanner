/**
 * Edge miner.
 *
 * Takes the trade log from a backtest and asks: which conditions, present at
 * the moment of the signal, separated the good trades from the bad ones?
 *
 * How it works
 *   1. Every numeric feature is turned into candidate thresholds at its own
 *      quantiles, giving conditions like "volDryUp <= 0.72" rather than
 *      arbitrary round numbers.
 *   2. Each condition is scored by the expectancy of the trades that satisfy it
 *      versus the baseline, with a Welch t-statistic on the difference.
 *   3. The strongest survivors are combined pairwise to find interactions.
 *
 * Honesty guards, because this is exactly the kind of analysis that manufactures
 * fake discoveries:
 *   - a minimum sample size per condition;
 *   - a two-sided t-test on the difference in mean R, not on the level;
 *   - a Bonferroni-adjusted threshold reported alongside the raw one, since
 *     hundreds of conditions are tested;
 *   - an optional holdout split so a finding can be checked on trades the
 *     search never saw.
 */

import { mean, round } from '../util.js';
import { aggregate, embargoEdge, splitTrades } from './stats.js';

const CATEGORICAL = ['setup', 'state', 'regime'];

/**
 * @param {Array} trades  trade log from runBacktest
 * @param {object} opts
 * @param {number} [opts.minSample=40]
 * @param {number} [opts.maxConditions=250]
 * @param {number} [opts.holdoutPct=30]  reserve the most recent N% of trades
 * @param {number} [opts.topSingles=14]  how many singles feed the pair search
 */
export function mineEdges(trades, opts = {}) {
  const {
    minSample = 40,
    maxConditions = 250,
    holdoutPct = 30,
    topSingles = 14,
  } = opts;

  // The same two guards every other consumer of the trade log applies, and
  // that this module alone was missing.
  //
  // A censored trade's R is a snapshot of an open position, not an outcome; and
  // dropping them without also cutting back the data edge leaves a tail made
  // almost entirely of whatever resolved fastest, which is losses. embargoEdge
  // records what that measured: -0.55R on a 17.6% win rate against +0.13R over
  // the three years before it. Because the holdout here is the newest slice,
  // that tail WAS the holdout — the column the UI tells the user to check
  // before believing a row.
  const resolved = trades.filter((t) => Number.isFinite(t.r) && !t.censored);
  const embargo = embargoEdge(resolved);
  const usable = embargo.kept;

  if (usable.length < minSample * 2) {
    return {
      error:
        `Not enough resolved trades to mine (${usable.length} of ${trades.length} after dropping open ` +
        `positions and a ${embargo.horizon}-day data edge); need at least ${minSample * 2}.`,
      singles: [],
      pairs: [],
    };
  }

  // Chronological split, purged and embargoed: search on the older trades,
  // verify on newer ones that do not share price bars with them.
  const split = splitTrades(usable);
  const train = holdoutPct > 0 ? [...split.fit, ...split.select] : usable;
  const holdout = holdoutPct > 0 ? split.report : [];

  const baseline = aggregate(train);
  const baseR = train.map((t) => t.r);

  const built = buildConditions(train, maxConditions);
  const conditions = built.conditions;

  // Every condition examined is a hypothesis, whether or not it survived the
  // sample-size filter. Counting only survivors made the Bonferroni bar
  // systematically too lenient, in the one module whose stated purpose is to
  // resist exactly this error.
  let hypotheses = 0;

  const singles = [];
  for (const cond of conditions) {
    hypotheses++;
    const inside = train.filter(cond.test);
    if (inside.length < minSample) continue;
    const outside = train.filter((t) => !cond.test(t));
    if (outside.length < minSample) continue;

    const res = evaluate(cond, inside, outside, baseline, baseR);
    if (!res) continue;
    if (holdout.length) {
      const hIn = holdout.filter(cond.test);
      res.holdout = hIn.length >= 15 ? summarize(hIn) : { trades: hIn.length, note: 'too few to verify' };
      res.holdoutConfirms =
        hIn.length >= 15 && res.expectancyR > baseline.expectancyR
          ? res.holdout.expectancyR > baseline.expectancyR
          : null;
    }
    singles.push(res);
  }

  singles.sort((a, b) => Math.abs(b.tStat) - Math.abs(a.tStat));

  // Pairwise interactions among the strongest positive singles.
  const positives = singles.filter((s) => s.lift > 0).slice(0, topSingles);
  const pairs = [];
  for (let a = 0; a < positives.length; a++) {
    for (let b = a + 1; b < positives.length; b++) {
      const ca = conditions.find((c) => c.id === positives[a].id);
      const cb = conditions.find((c) => c.id === positives[b].id);
      if (!ca || !cb) continue;
      if (ca.field === cb.field) continue; // two cuts on the same field is not an interaction
      hypotheses++;
      const test = (t) => ca.test(t) && cb.test(t);
      const inside = train.filter(test);
      if (inside.length < minSample) continue;
      const outside = train.filter((t) => !test(t));
      if (outside.length < minSample) continue;

      const res = evaluate(
        { id: `${ca.id} AND ${cb.id}`, label: `${ca.label} AND ${cb.label}`, field: `${ca.field}+${cb.field}`, test },
        inside,
        outside,
        baseline,
        baseR,
      );
      if (!res) continue;
      // Only interesting if it beats both of its parts.
      res.beatsParts = res.expectancyR > Math.max(positives[a].expectancyR, positives[b].expectancyR);
      if (holdout.length) {
        const hIn = holdout.filter(test);
        res.holdout = hIn.length >= 12 ? summarize(hIn) : { trades: hIn.length, note: 'too few to verify' };
      }
      pairs.push(res);
    }
  }
  pairs.sort((a, b) => b.expectancyR - a.expectancyR);

  const tested = hypotheses;
  const bonferroniT = tested > 0 ? criticalT(0.05 / tested) : 2.0;

  return {
    baseline: { ...baseline, trades: train.length },
    singles: singles.slice(0, 40),
    pairs: pairs.slice(0, 25),
    antiEdges: singles.filter((s) => s.lift < 0).sort((a, b) => a.expectancyR - b.expectancyR).slice(0, 12),
    method: {
      trainTrades: train.length,
      holdoutTrades: holdout.length,
      conditionsTested: tested,
      conditionsReported: singles.length + pairs.length,
      // Non-zero means the search space was cut short and some conditions were
      // never examined, so the absence of a finding is not evidence of absence.
      conditionsTruncated: built.truncated,
      resolvedTrades: usable.length,
      droppedUnresolved: trades.length - resolved.length,
      embargoDays: embargo.horizon,
      embargoDropped: embargo.dropped,
      purged: split.purged,
      minSample,
      significantAt: 2.0,
      bonferroniT: round(bonferroniT, 2),
      note:
        'tStat is a Welch test on the difference in mean R between trades meeting the condition and the rest. ' +
        'With this many conditions tested, treat anything below the Bonferroni threshold as a hypothesis, not a finding — ' +
        'and check the holdout column before believing it.',
    },
  };
}

function evaluate(cond, inside, outside, baseline, baseR) {
  const inR = inside.map((t) => t.r);
  const outR = outside.map((t) => t.r);
  const t = welch(inR, outR);
  if (!Number.isFinite(t)) return null;

  const agg = aggregate(inside);
  return {
    id: cond.id,
    label: cond.label,
    field: cond.field,
    trades: inside.length,
    sharePct: round((inside.length / (inside.length + outside.length)) * 100, 1),
    expectancyR: agg.expectancyR,
    winRate: agg.winRate,
    profitFactor: agg.profitFactor,
    avgWinR: agg.avgWinR,
    avgLossR: agg.avgLossR,
    avgBarsHeld: agg.avgBarsHeld,
    lift: round(agg.expectancyR - baseline.expectancyR, 3),
    liftPct: baseline.expectancyR !== 0 ? round(((agg.expectancyR - baseline.expectancyR) / Math.abs(baseline.expectancyR)) * 100, 0) : null,
    tStat: round(t, 2),
    baselineR: baseline.expectancyR,
    _n: baseR.length,
  };
}

function summarize(trades) {
  const a = aggregate(trades);
  return { trades: a.trades, expectancyR: a.expectancyR, winRate: a.winRate, profitFactor: a.profitFactor };
}

/** Welch's t for the difference of two means. */
function welch(a, b) {
  if (a.length < 2 || b.length < 2) return NaN;
  const ma = mean(a);
  const mb = mean(b);
  const va = variance(a, ma);
  const vb = variance(b, mb);
  const se = Math.sqrt(va / a.length + vb / b.length);
  return se > 0 ? (ma - mb) / se : NaN;
}

function variance(xs, m) {
  return xs.reduce((acc, x) => acc + (x - m) ** 2, 0) / (xs.length - 1);
}

/**
 * Rough two-sided critical |t| for large samples (normal approximation).
 * Always returned as a magnitude — callers compare it against |tStat|.
 */
function criticalT(p) {
  return Math.abs(inverseNormal(p));
}

function inverseNormal(p) {
  // Inverse normal via Beasley-Springer-Moro, adequate for a reporting threshold.
  const q = 1 - p / 2;
  const a = [-39.6968302866538, 220.946098424521, -275.928510446969, 138.357751867269, -30.6647980661472, 2.50662827745924];
  const b = [-54.4760987982241, 161.585836858041, -155.698979859887, 66.8013118877197, -13.2806815528857];
  const c = [-0.00778489400243029, -0.322396458041136, -2.40075827716184, -2.54973253934373, 4.37466414146497, 2.93816398269878];
  const d = [0.00778469570904146, 0.32246712907004, 2.445134137143, 3.75440866190742];
  const pl = 0.02425;
  if (q < pl) {
    const x = Math.sqrt(-2 * Math.log(q));
    return -(((((c[0] * x + c[1]) * x + c[2]) * x + c[3]) * x + c[4]) * x + c[5]) / ((((d[0] * x + d[1]) * x + d[2]) * x + d[3]) * x + 1);
  }
  if (q > 1 - pl) {
    const x = Math.sqrt(-2 * Math.log(1 - q));
    return (((((c[0] * x + c[1]) * x + c[2]) * x + c[3]) * x + c[4]) * x + c[5]) / ((((d[0] * x + d[1]) * x + d[2]) * x + d[3]) * x + 1);
  }
  const x = q - 0.5;
  const r = x * x;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * x) /
    (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

// ─────────────────────────────────────────────────────────────────────────────
// Condition construction
// ─────────────────────────────────────────────────────────────────────────────

function buildConditions(trades, maxConditions) {
  const conds = [];

  // Categorical fields, including everything the detectors put on the trade.
  for (const field of CATEGORICAL) {
    const values = [...new Set(trades.map((t) => t[field]).filter((v) => v != null))];
    for (const v of values) {
      conds.push({
        id: `${field}=${v}`,
        label: `${field} is ${v}`,
        field,
        test: (t) => t[field] === v,
      });
    }
  }

  // Numeric fields: top-level trade fields plus the feature bag.
  const numericFields = collectNumericFields(trades);
  for (const field of numericFields) {
    const vals = trades
      .map((t) => readField(t, field))
      .filter((v) => Number.isFinite(v))
      .sort((a, b) => a - b);
    if (vals.length < 60) continue;

    for (const q of [0.2, 0.35, 0.5, 0.65, 0.8]) {
      const cut = vals[Math.floor(vals.length * q)];
      if (!Number.isFinite(cut)) continue;
      const cutR = round(cut, 3);
      conds.push({
        id: `${field}>=${cutR}`,
        label: `${field} >= ${cutR}`,
        field,
        test: (t) => {
          const v = readField(t, field);
          return Number.isFinite(v) && v >= cut;
        },
      });
      conds.push({
        id: `${field}<=${cutR}`,
        label: `${field} <= ${cutR}`,
        field,
        test: (t) => {
          const v = readField(t, field);
          return Number.isFinite(v) && v <= cut;
        },
      });
    }
  }

  // De-duplicate identical thresholds and cap the search space. The cap is a
  // real limit on what gets tested, in an order that depends on which features
  // happen to appear on the earliest trades, so the caller is told when it bit
  // rather than left to assume the whole space was covered.
  const seen = new Set();
  const out = [];
  let truncated = 0;
  for (const c of conds) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    if (out.length >= maxConditions) {
      truncated++;
      continue;
    }
    out.push(c);
  }
  return { conditions: out, truncated };
}

const TOP_LEVEL_NUMERIC = ['score', 'stars', 'rsRank', 'regimeScore'];

function collectNumericFields(trades) {
  const fields = new Set(TOP_LEVEL_NUMERIC);
  const sample = trades.slice(0, 500);
  for (const t of sample) {
    for (const [k, v] of Object.entries(t.features ?? {})) {
      if (typeof v === 'number' && Number.isFinite(v)) fields.add(`features.${k}`);
      if (typeof v === 'boolean') fields.add(`features.${k}`);
    }
  }
  return [...fields];
}

function readField(t, field) {
  const v = field.startsWith('features.') ? t.features?.[field.slice(9)] : t[field];
  if (typeof v === 'boolean') return v ? 1 : 0;
  return typeof v === 'number' ? v : NaN;
}
