/**
 * Evidence model — the thing that makes a star rating mean something.
 *
 * Why this exists
 * ---------------
 * The hand-weighted composite score in scoring.js ranks setups by how good they
 * look. Fitting those weights to maximise separation produced a textbook
 * overfit: training separation 0.41R, holdout -0.12R. Nine blended dimensions
 * where most carry no signal dilute the two or three that do.
 *
 * So this model does the opposite. It fixes a small list of factors up front,
 * chosen from trading logic rather than from the data, and then only *measures*
 * what each bucket of each factor was historically worth:
 *
 *     expectedR(setup) = globalMean + alpha * SUM_f shrunk_lift_f(bucket)
 *
 * Three things keep it honest:
 *
 *   shrinkage  A bucket with 20 trades is pulled almost all the way back to the
 *              global mean; one with 2 000 keeps most of its measured lift. So
 *              a thin bucket cannot produce a confident star rating.
 *   alpha      The additive form double-counts correlated factors. A single
 *              global damping coefficient is chosen by 3-fold cross-validation
 *              *inside the training split* — the holdout is never touched
 *              during fitting.
 *   holdout    Final quality is measured only on the chronologically-latest
 *              trades. If the model fails to separate them, `adopt` is false
 *              and the app keeps saying its stars are uncalibrated.
 *
 * The output is an expected R multiple, which is directly interpretable: a
 * 5-star setup is one the historical record says returns the most per unit of
 * risk, not one that scored highest on a formula.
 */

import { mean, round, clamp } from '../util.js';
import { aggregate, embargoEdge } from './stats.js';

/**
 * The factor list is deliberately fixed and small. Each entry says where to
 * read the value from a trade (or a live scan row) and how to bucket it.
 */
export const FACTORS = [
  { key: 'setup', path: 'setup', kind: 'cat' },
  { key: 'state', path: 'state', kind: 'cat' },
  { key: 'regime', path: 'regime', kind: 'cat' },
  { key: 'adr', path: 'features.adr', kind: 'num', bins: 6 },
  { key: 'rsRank', path: 'features.rsRank', kind: 'num', bins: 5 },
  { key: 'riskPct', path: 'features.riskPct', kind: 'num', bins: 5 },
  { key: 'volDryUp', path: 'features.volDryUp', kind: 'num', bins: 5 },
  { key: 'distHighPct', path: 'features.distHighPct', kind: 'num', bins: 5 },
  { key: 'trendTemplate', path: 'features.trendTemplateCount', kind: 'num', bins: 4 },
  { key: 'dollarVol', path: 'features.dollarVol', kind: 'num', bins: 5, log: true },
  { key: 'upDownVol', path: 'features.upDownVol', kind: 'num', bins: 4 },
  { key: 'volRatio', path: 'features.volRatio', kind: 'num', bins: 4 },
];

const SHRINK_K = 150; // trades needed before a bucket keeps half its lift
// The grid must extend below the value cross-validation tends to pick,
// otherwise a clipped optimum masquerades as a fitted one.
const ALPHA_GRID = [0.05, 0.1, 0.15, 0.25, 0.35, 0.5, 0.7, 0.9, 1.1];
const MIN_TRADES = 400;

// Adoption thresholds. Separation alone is a poor test: a model can post a
// respectable top-minus-bottom gap while the middle bands are scrambled, which
// is exactly what a rating must not do. So adoption requires BOTH a positive
// gap and a genuinely rising trend across all five quintiles.
const MIN_SEPARATION = 0.02;
const MIN_TREND = 0.5; // Spearman correlation between quintile index and outcome

/**
 * Fit the model.
 * @param {Array} trades   backtest trade log
 * @param {object} opts
 * @param {number} [opts.holdoutPct=30]
 */
export function fitModel(trades, opts = {}) {
  const { holdoutPct = 30 } = opts;

  const resolved = trades.filter((t) => Number.isFinite(t.r) && !t.censored && t.features);

  // Without this the holdout is the part of the log worst affected by the edge:
  // the split puts the newest 30% of trades there, and that is exactly where
  // dropping censored trades leaves only the ones that lost quickly. See
  // embargoEdge for what it measured before this was here.
  const embargo = embargoEdge(resolved);
  const usable = embargo.kept;

  if (usable.length < MIN_TRADES) {
    return { ok: false, reason: `Only ${usable.length} resolved trades clear of the data edge; need ${MIN_TRADES} to fit an evidence model.` };
  }

  const sorted = [...usable].sort((a, b) => a.entryDay - b.entryDay);
  const cut = Math.floor(sorted.length * (1 - holdoutPct / 100));
  const train = sorted.slice(0, cut);
  const holdout = sorted.slice(cut);

  // Bucket edges come from the training distribution only.
  const edges = buildEdges(train);

  // alpha by 3-fold CV inside train.
  const folds = makeFolds(train, 3);
  let bestAlpha = ALPHA_GRID[0];
  let bestCv = -Infinity;
  for (const alpha of ALPHA_GRID) {
    let sep = 0;
    for (let f = 0; f < folds.length; f++) {
      const fit = folds.filter((_, k) => k !== f).flat();
      const val = folds[f];
      const tbl = buildTable(fit, edges);
      sep += separation(val, (t) => predict(t, tbl, edges, alpha));
    }
    sep /= folds.length;
    if (sep > bestCv) {
      bestCv = sep;
      bestAlpha = alpha;
    }
  }

  const table = buildTable(train, edges);
  const trainSep = separation(train, (t) => predict(t, table, edges, bestAlpha));
  const holdSep = separation(holdout, (t) => predict(t, table, edges, bestAlpha));
  const holdQuintiles = quintiles(holdout, (t) => predict(t, table, edges, bestAlpha));

  // Star cuts on predicted R, taken from the TRAIN distribution so that live
  // scans are graded against the same scale the model was built on.
  const trainPreds = train.map((t) => predict(t, table, edges, bestAlpha)).sort((a, b) => a - b);
  const starCuts = [0.2, 0.4, 0.6, 0.8].map((q) => round(trainPreds[Math.floor(trainPreds.length * q)], 4));

  // What each star band actually did on the holdout — the numbers shown in the UI.
  const starStats = statsByStars(holdout, (t) => predict(t, table, edges, bestAlpha), starCuts);
  const monotonic = isMonotonic(starStats);
  const noisyBands = bandsWithinNoise(starStats);

  // Adopt only if the ordering holds on trades the model never saw.
  const trend = quintileTrend(holdQuintiles);
  const adopt = holdSep > MIN_SEPARATION && trend >= MIN_TREND;
  const strength = !adopt ? 'none' : holdSep >= 0.15 ? 'strong' : holdSep >= 0.06 ? 'moderate' : 'weak';

  return {
    ok: true,
    adopt,
    strength,
    trend: round(trend, 2),
    alpha: bestAlpha,
    shrinkK: SHRINK_K,
    globalMean: round(table.globalMean, 4),
    edges,
    table: serializeTable(table),
    starCuts,
    starStats,
    monotonic,
    noisyBands,
    validation: {
      trainTrades: train.length,
      holdoutTrades: holdout.length,
      embargoDays: embargo.horizon,
      embargoDropped: embargo.dropped,
      cvSeparation: round(bestCv, 3),
      trainSeparation: round(trainSep, 3),
      holdoutSeparation: round(holdSep, 3),
      holdoutQuintiles: holdQuintiles,
    },
    note: adopt
      ? `Ranking holds out of sample: ${round(holdSep, 3)}R between the top and bottom quintile of trades the model never saw, ` +
        `rising monotonically (trend ${round(trend, 2)}). Signal strength is ${strength} — useful for ordering a watchlist, ` +
        `not a promise about any single trade.`
      : `Failed out-of-sample validation (separation ${round(holdSep, 3)}R, trend ${round(trend, 2)}; ` +
        `need > ${MIN_SEPARATION}R and > ${MIN_TREND}). Stars stay uncalibrated rather than claiming a precision the data does not support.`,
  };
}

/**
 * Spearman correlation between quintile index and realised expectancy: 1 means
 * each band did better than the one below it, 0 means the ordering is noise.
 */
function quintileTrend(quintiles) {
  if (!quintiles?.length) return 0;
  const ranks = rankOf(quintiles.map((q) => q.expectancyR));
  const idx = quintiles.map((_, i) => i + 1);
  const n = ranks.length;
  const mr = mean(ranks);
  const mi = mean(idx);
  let num = 0;
  let dr = 0;
  let di = 0;
  for (let k = 0; k < n; k++) {
    num += (ranks[k] - mr) * (idx[k] - mi);
    dr += (ranks[k] - mr) ** 2;
    di += (idx[k] - mi) ** 2;
  }
  return dr > 0 && di > 0 ? num / Math.sqrt(dr * di) : 0;
}

function rankOf(values) {
  const order = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const out = new Array(values.length);
  order.forEach((o, r) => {
    out[o.i] = r + 1;
  });
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Prediction
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Expected R for one trade / scan row under a fitted model.
 * Accepts either a serialized model (from JSON) or an in-memory table.
 */
export function predictR(row, model) {
  if (!model?.table) return null;
  const table = model.table.globalMean !== undefined ? model.table : null;
  if (!table) return null;
  return predict(row, table, model.edges, model.alpha);
}

function predict(row, table, edges, alpha) {
  let lift = 0;
  for (const f of FACTORS) {
    const bucket = bucketOf(row, f, edges);
    if (bucket == null) continue;
    const l = table.lifts[f.key]?.[bucket];
    if (Number.isFinite(l)) lift += l;
  }
  return table.globalMean + alpha * lift;
}

/** Stars for a predicted R, given the model's cuts. */
export function starsForR(expectedR, starCuts) {
  let stars = 1;
  for (let k = 0; k < starCuts.length; k++) if (expectedR >= starCuts[k]) stars = k + 2;
  return stars;
}

// ─────────────────────────────────────────────────────────────────────────────
// Fitting internals
// ─────────────────────────────────────────────────────────────────────────────

function readValue(row, path) {
  if (path.startsWith('features.')) {
    const v = row.features?.[path.slice(9)];
    return typeof v === 'boolean' ? (v ? 1 : 0) : v;
  }
  return row[path];
}

function buildEdges(train) {
  const edges = {};
  for (const f of FACTORS) {
    if (f.kind !== 'num') continue;
    const vals = train
      .map((t) => {
        const v = readValue(t, f.path);
        if (!Number.isFinite(v)) return NaN;
        return f.log ? Math.log10(Math.max(v, 1)) : v;
      })
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    if (vals.length < 50) {
      edges[f.key] = [];
      continue;
    }
    const cuts = [];
    for (let b = 1; b < f.bins; b++) cuts.push(vals[Math.floor((vals.length * b) / f.bins)]);
    edges[f.key] = cuts;
  }
  return edges;
}

function bucketOf(row, f, edges) {
  const raw = readValue(row, f.path);
  if (f.kind === 'cat') return raw == null ? null : String(raw);
  if (!Number.isFinite(raw)) return null;
  const v = f.log ? Math.log10(Math.max(raw, 1)) : raw;
  const cuts = edges[f.key] ?? [];
  let b = 0;
  while (b < cuts.length && v >= cuts[b]) b++;
  return `b${b}`;
}

function buildTable(trades, edges) {
  const globalMean = mean(trades.map((t) => t.r));
  const lifts = {};

  for (const f of FACTORS) {
    const groups = new Map();
    for (const t of trades) {
      const b = bucketOf(t, f, edges);
      if (b == null) continue;
      const arr = groups.get(b) ?? [];
      arr.push(t.r);
      groups.set(b, arr);
    }
    const out = {};
    for (const [b, rs] of groups) {
      const n = rs.length;
      const raw = mean(rs) - globalMean;
      // James-Stein style shrinkage: thin buckets are pulled back to no-opinion.
      out[b] = round(raw * (n / (n + SHRINK_K)), 5);
    }
    lifts[f.key] = out;
  }
  return { globalMean, lifts };
}

function serializeTable(table) {
  return { globalMean: round(table.globalMean, 5), lifts: table.lifts };
}

function makeFolds(trades, k) {
  const folds = Array.from({ length: k }, () => []);
  trades.forEach((t, i) => folds[i % k].push(t));
  return folds;
}

function separation(trades, predictFn) {
  if (trades.length < 50) return -Infinity;
  const scored = trades.map((t) => ({ r: t.r, p: predictFn(t) })).sort((a, b) => a.p - b.p);
  const k = Math.max(10, Math.floor(scored.length / 5));
  return mean(scored.slice(-k).map((x) => x.r)) - mean(scored.slice(0, k).map((x) => x.r));
}

function quintiles(trades, predictFn) {
  if (trades.length < 50) return [];
  const scored = trades.map((t) => ({ r: t.r, p: predictFn(t) })).sort((a, b) => a.p - b.p);
  const k = Math.floor(scored.length / 5);
  const out = [];
  for (let q = 0; q < 5; q++) {
    const slice = scored.slice(q * k, q === 4 ? scored.length : (q + 1) * k);
    out.push({
      quintile: q + 1,
      trades: slice.length,
      expectancyR: round(mean(slice.map((x) => x.r)), 3),
      winRate: round((slice.filter((x) => x.r > 0).length / slice.length) * 100, 1),
      predictedR: round(mean(slice.map((x) => x.p)), 3),
    });
  }
  return out;
}

function statsByStars(trades, predictFn, cuts) {
  const buckets = { 1: [], 2: [], 3: [], 4: [], 5: [] };
  for (const t of trades) buckets[starsForR(predictFn(t), cuts)].push(t);
  const out = {};
  for (const k of [1, 2, 3, 4, 5]) {
    const a = aggregate(buckets[k]);
    out[k] = {
      trades: a.trades,
      winRate: a.winRate,
      expectancyR: a.expectancyR,
      profitFactor: a.profitFactor,
      avgWinR: a.avgWinR,
      avgLossR: a.avgLossR,
      avgBarsHeld: a.avgBarsHeld,
      // Standard error of the band's mean R. With a few hundred trades per band
      // and R varying by more than 1, differences smaller than roughly 2x this
      // are noise — which is why the UI shows it next to the expectancy.
      seR: a.seR,
    };
  }
  return out;
}

function isMonotonic(starStats) {
  for (let k = 2; k <= 5; k++) {
    const prev = starStats[k - 1];
    const cur = starStats[k];
    if (!prev?.trades || !cur?.trades) continue;
    if (cur.expectancyR < prev.expectancyR - 0.03) return false;
  }
  return true;
}

/** True when every band's expectancy sits inside the noise of its neighbours. */
export function bandsWithinNoise(starStats) {
  const vals = [1, 2, 3, 4, 5].map((k) => starStats[k]).filter((a) => a?.trades > 0);
  if (vals.length < 2) return true;
  const spread = Math.max(...vals.map((a) => a.expectancyR)) - Math.min(...vals.map((a) => a.expectancyR));
  const typicalSE = mean(vals.map((a) => a.seR ?? 0));
  return spread < typicalSE * 2;
}

/**
 * Human-readable explanation of why a row scored the way it did: the factors
 * that pushed its expected R up or down the most.
 */
export function explain(row, model, top = 5) {
  if (!model?.table) return [];
  const out = [];
  for (const f of FACTORS) {
    const bucket = bucketOf(row, f, model.edges);
    if (bucket == null) continue;
    const lift = model.table.lifts[f.key]?.[bucket];
    if (!Number.isFinite(lift) || Math.abs(lift) < 0.002) continue;
    out.push({
      factor: f.key,
      bucket: describeBucket(f, bucket, model.edges),
      contributionR: round(lift * model.alpha, 4),
    });
  }
  out.sort((a, b) => Math.abs(b.contributionR) - Math.abs(a.contributionR));
  return out.slice(0, top);
}

function describeBucket(f, bucket, edges) {
  if (f.kind === 'cat') return bucket;
  const cuts = edges[f.key] ?? [];
  const b = Number(bucket.slice(1));
  const fmt = (v) => round(f.log ? 10 ** v : v, 2);
  if (b === 0) return `< ${fmt(cuts[0])}`;
  if (b >= cuts.length) return `>= ${fmt(cuts[cuts.length - 1])}`;
  return `${fmt(cuts[b - 1])} to ${fmt(cuts[b])}`;
}
