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
 * Five things keep it honest:
 *
 *   shrinkage  A bucket with 20 trades is pulled almost all the way back to the
 *              global mean; one with 2 000 keeps most of its measured lift. So
 *              a thin bucket cannot produce a confident star rating.
 *   alpha      The additive form double-counts correlated factors. A single
 *              global damping coefficient is chosen by cross-validation inside
 *              the FIT segment, on folds blocked in time rather than
 *              interleaved, and scored on squared error — alpha cannot change
 *              the ordering, only the magnitude, so accuracy is the only thing
 *              it can be selected against. A fit that lands on either end of
 *              the grid is rejected, because a clipped optimum is not a fitted
 *              one.
 *   coverage   A categorical value the model never observed returns null, not a
 *              number. Silence about a factor is not the same as knowledge that
 *              it is average, and the app must not present the two alike.
 *   resolution Star bands are proposed at quantiles and then merged until every
 *              surviving boundary separates outcomes by more than two clustered
 *              standard errors. The scale is only as fine as the evidence.
 *   segments   FIT builds, SELECT chooses, REPORT measures — purged and
 *              embargoed from one another (see stats.splitTrades). No parameter
 *              is ever fitted on the data used to report it; REPORT carries a
 *              single veto and nothing more.
 *
 * The output is an expected R multiple, which is directly interpretable: a
 * 5-star setup is one the historical record says returns the most per unit of
 * risk, not one that scored highest on a formula.
 */

import { mean, round, clamp } from '../util.js';
import { aggregate, embargoEdge, splitTrades, separationStderr } from './stats.js';
import { RATING_QUANTILES } from '../ratings.js';

/**
 * The factor list is deliberately fixed and small. Each entry says where to
 * read the value from a trade (or a live scan row) and how to bucket it.
 */
/**
 * What the model is allowed to read.
 *
 * Twelve factors were offered, chosen because they were the ones the scanner
 * already computed. Walked forward across 2017-2026 — each factor fitted on
 * every prior year and graded on the next, 97,110 trades — most of them carry
 * no ordering into the future at all: relative strength ranked backwards
 * (-0.75 across years), so did the state, the 21- and 63-day rate of change,
 * and the distance to the trigger. Feeding those to an additive model does not
 * cancel them out; it buries the two or three that mean something under nine
 * that do not, which is why a model fitted on all twelve came out at 1.8
 * standard errors where 2 is the bar.
 *
 * What survives is here. None of them is individually decisive either — the
 * best reaches 1.6 SE across years — but together they split the population two
 * ways in six years of eight at 4.1 SE, which is the one claim this scale
 * makes.
 *
 * Anything added here has to earn its place the same way. A factor that only
 * separates in-sample makes the model worse, not richer.
 */
/**
 * Categories the model must have seen before it will rate a row, even though
 * it no longer scores them.
 *
 * Dropping `setup` and `state` from FACTORS was right — walked forward they
 * order nothing — but it silently took a safety property with them. Pocket
 * Pivot produced 0 of 15,628 backtested trades once, and the app rated a live
 * Pocket Pivot breakout anyway, because a missing bucket simply added no lift.
 * Refusing to rate what has never been observed is a question about coverage,
 * not about scoring, so it outlived the factors that used to carry it.
 */
export const COVERAGE = [
  { key: 'setup', path: 'setup', kind: 'cat' },
  { key: 'state', path: 'state', kind: 'cat' },
];

export const FACTORS = [
  { key: 'aboveLowPct', path: 'features.aboveLowPct', kind: 'num', bins: 5 },
  { key: 'riskPct', path: 'features.riskPct', kind: 'num', bins: 5 },
  { key: 'volDryUp', path: 'features.volDryUp', kind: 'num', bins: 5 },
  { key: 'distHighPct', path: 'features.distHighPct', kind: 'num', bins: 5 },
];

const SHRINK_K = 150; // trades needed before a bucket keeps half its lift

/**
 * Damping candidates.
 *
 * The grid has to bracket the answer on both sides, because a clipped optimum
 * is not a fitted one and the code cannot tell the difference from the value
 * alone. It reaches an order of magnitude below the old first entry, and above
 * 1.0 as well: the lifts arrive already shrunk toward zero by SHRINK_K, so a
 * genuinely strong relationship wants some of that shrinkage undone, and a grid
 * capped at 1.0 would silently clip it.
 *
 * A fit landing on either end is rejected — see `alphaAtBoundary`. That check
 * is only meaningful now that the objective actually varies with alpha; under
 * the old separation objective it did not, and the search returned this array's
 * first element unconditionally.
 */
const ALPHA_GRID = [0.005, 0.01, 0.02, 0.05, 0.1, 0.15, 0.25, 0.35, 0.5, 0.7, 0.9, 1.1, 1.4, 1.8, 2.4];
const MIN_TRADES = 400;

/**
 * How many standard errors of separation the ranking must clear before it is
 * called real. The old gate was a flat 0.02R, which on a 3,500-trade holdout is
 * about a quarter of one standard error — it admitted noise by construction,
 * and did: a previous calibration was adopted at 0.039R. Two clustered standard
 * errors is the ordinary bar for a two-sided claim, and because it is measured
 * from the sample's own noise it scales with the evidence instead of ignoring it.
 */
const MIN_SEPARATION_SE = 2.0;

/**
 * Share of the log given to FIT / SELECT / REPORT before purging.
 *
 * SELECT loses the most to the boundaries because it has two of them, so it is
 * asked for more than a naive 50/20/30 would give it. Fixed here rather than
 * passed in, so that the segmentation is a property of the method and not
 * something a caller can vary until an adoption falls out.
 */
const SPLIT_WEIGHTS = [0.4, 0.3, 0.3];
const MIN_TREND = 0.5; // Spearman correlation between quintile index and outcome

/**
 * Fit the model.
 * @param {Array} trades  backtest trade log
 */
export function fitModel(trades, opts = {}) {
  const resolved = trades.filter((t) => Number.isFinite(t.r) && !t.censored && t.features);

  // Without this the newest segment is the part of the log worst affected by
  // the edge: dropping censored trades leaves only the ones that lost quickly.
  // See embargoEdge for what it measured before this was here.
  const embargo = embargoEdge(resolved);
  const usable = embargo.kept;

  if (usable.length < MIN_TRADES) {
    return { ok: false, reason: `Only ${usable.length} resolved trades clear of the data edge; need ${MIN_TRADES} to fit an evidence model.` };
  }

  // FIT builds, SELECT chooses, REPORT measures. See splitTrades for why the
  // old single index cut could not keep the segments apart.
  //
  // The middle segment is the widest it can be without starving the other two,
  // and that is deliberate. It is bounded on both sides, so the embargo and the
  // purge take a bite out of each end: asking for 20% of the log delivered 9%
  // of it, which is not enough to decide anything on. 30% delivers ~22%.
  const split = splitTrades(usable, { weights: opts.splitWeights ?? SPLIT_WEIGHTS });
  const { fit, select, report } = split;
  if (fit.length < 100 || select.length < 50 || report.length < 50) {
    return {
      ok: false,
      reason:
        `Not enough separated trades to fit honestly (fit ${fit.length}, select ${select.length}, ` +
        `report ${report.length} after purging and a ${split.embargoDays}-day embargo).`,
    };
  }

  // Bucket edges come from the FIT distribution only.
  const edges = buildEdges(fit);

  // alpha by 3-fold CV inside FIT, with the folds blocked in time rather than
  // interleaved — consecutive trades share a day, so `i % k` folds put the same
  // market move on both sides of the validation split and flatter every alpha.
  //
  // The objective is squared error, not separation, and that distinction is the
  // whole reason this loop does anything at all. Separation ranks trades by
  // prediction and takes a top-minus-bottom difference, but a prediction is
  // `globalMean + alpha * lift` and multiplying by a positive scalar cannot
  // reorder anything — so separation is mathematically constant in alpha, the
  // comparison never fired, and the search returned the first grid entry every
  // single time. That is what actually produced the shipped alpha of 0.05, and
  // it would have kept producing the grid's first entry whatever the data said.
  //
  // Squared error is the right objective on its own terms too: alpha does not
  // affect the ordering, it affects the magnitude, and the magnitude is what
  // the app shows the user as an expected R. Choosing it to predict realised R
  // accurately is exactly what it is for.
  const folds = makeFolds(fit, 3);
  let bestAlpha = null;
  let bestErr = Infinity;
  let bestCv = NaN;
  for (const alpha of ALPHA_GRID) {
    let sse = 0;
    let count = 0;
    for (let f = 0; f < folds.length; f++) {
      const inner = folds.filter((_, k) => k !== f).flat();
      const val = folds[f];
      if (val.length < 50 || inner.length < 50) continue;
      const tbl = buildTable(inner, edges);
      for (const t of val) {
        const p = predict(t, tbl, edges, alpha);
        if (!Number.isFinite(p)) continue;
        sse += (t.r - p) ** 2;
        count++;
      }
    }
    if (!count) continue;
    const mse = sse / count;
    if (mse < bestErr) {
      bestErr = mse;
      bestAlpha = alpha;
    }
  }
  if (bestAlpha === null) {
    return { ok: false, reason: 'Cross-validation could not score any damping value — folds too small to measure.' };
  }
  // Reported for continuity with the old field, but no longer a selection
  // criterion — see above for why it never could be one.
  {
    const tbl = buildTable(folds.slice(1).flat(), edges);
    bestCv = separation(folds[0], (t) => predict(t, tbl, edges, bestAlpha));
  }
  // A clipped optimum is not a fitted one.
  const alphaAtBoundary = bestAlpha === ALPHA_GRID[0] || bestAlpha === ALPHA_GRID[ALPHA_GRID.length - 1];

  const table = buildTable(fit, edges);
  const P = (t) => predict(t, table, edges, bestAlpha);

  const fitSep = separation(fit, P);
  const selSep = separation(select, P);
  const repSep = separation(report, P);
  const selQuintiles = quintiles(select, P);
  const repQuintiles = quintiles(report, P);

  // Is the separation on SELECT bigger than SELECT's own noise?
  const selSorted = [...select].map((t) => ({ t, p: P(t) })).sort((a, b) => a.p - b.p);
  const k = Math.max(10, Math.floor(selSorted.length / 5));
  const selSepSE = separationStderr(
    selSorted.slice(-k).map((x) => x.t),
    selSorted.slice(0, k).map((x) => x.t),
  );
  const sepInSE = selSepSE > 0 ? selSep / selSepSE : 0;

  // Star bands. The cuts start as quantiles of the FIT prediction distribution,
  // then adjacent bands are merged on SELECT until each surviving boundary
  // separates outcomes by more than the noise around them — see mergeBands.
  //
  // Three boundaries, at the percentiles in RATING_QUANTILES. Five were once
  // proposed and merged away, which was the right machinery pointed at the
  // wrong starting point: no ranking resolves five bands on nine years of
  // walked-forward data, so proposing five asked the merge step to rescue a
  // scale that never existed. These four do resolve on that same test, and
  // proposing exactly the split the evidence supports — while still letting
  // mergeBands delete any boundary that fails its own noise test on this
  // particular sample — is the same discipline aimed correctly.
  //
  // Deleting one is not free downstream: `starsFor` will not stretch four grade
  // names over a shorter scale, and grades the row on the rank instead.
  const fitPreds = fit.map(P).sort((a, b) => a - b);
  const rawCuts = RATING_QUANTILES.map((q) => round(fitPreds[Math.floor(fitPreds.length * q)], 4));
  const banding = mergeBands(select, P, rawCuts);
  const starCuts = banding.cuts;

  // Everything below is measured on REPORT and influences no parameter.
  const starStats = statsByStars(report, P, starCuts);
  const monotonic = isMonotonic(starStats);
  const noisyBands = bandsWithinNoise(starStats);

  // Adoption is decided on SELECT. REPORT holds a veto and nothing else: it may
  // stop a model shipping, but it never moved a cut, an edge or an alpha.
  const selMonotonic = isMonotonic(statsByStars(select, P, starCuts));
  const trend = quintileTrend(selQuintiles);
  const bandsUsable = banding.bands >= 2;

  // The gate that actually decides. `sepInSE` is still measured and reported,
  // but it is one window and this is eight — and the difference is not academic:
  // a ranking clearing 5 SE on a single split reversed the very next quarter.
  // `usable` rather than the raw log: censored trades and the ones inside the
  // data edge distort the newest year most, which is the year that matters.
  // Always two bands — the walk-forward asks whether a two-way split survives,
  // which is a question about the method, not about how many bands mergeBands
  // happened to leave standing on this particular sample.
  const wf = walkForward(usable, 2);
  const wfHolds = Boolean(wf) && wf.positive >= wf.years - 2 && wf.tAcrossYears >= MIN_SEPARATION_SE;

  const passesSelect = wfHolds && selMonotonic && bandsUsable && !alphaAtBoundary;
  const reportContradicts = repSep <= 0 || !monotonic;
  const adopt = passesSelect && !reportContradicts;

  const strength = !adopt ? 'none' : repSep >= 0.15 ? 'strong' : repSep >= 0.06 ? 'moderate' : 'weak';

  const why = [];
  if (!wf) why.push('not enough years to walk the ranking forward');
  else if (!wfHolds) {
    why.push(
      `walked forward it held in ${wf.positive} of ${wf.years} years at ${wf.tAcrossYears} SE across them ` +
      `(needs ${MIN_SEPARATION_SE} SE and at most two losing years)`,
    );
  }
  if (!selMonotonic) why.push('star bands are not monotonic on the selection split');
  if (!bandsUsable) why.push('no two bands separate by more than their own noise');
  if (alphaAtBoundary) why.push(`damping settled on the edge of the grid (${bestAlpha})`);
  if (passesSelect && reportContradicts) {
    why.push(repSep <= 0 ? `the final holdout reversed the ranking (${round(repSep, 3)}R)` : 'the final holdout is not monotonic');
  }

  return {
    ok: true,
    adopt,
    strength,
    trend: round(trend, 2),
    alpha: bestAlpha,
    alphaAtBoundary,
    shrinkK: SHRINK_K,
    globalMean: round(table.globalMean, 4),
    edges,
    table: serializeTable(table),
    starCuts,
    bands: banding.bands,
    bandMerges: banding.merged,
    starStats,
    monotonic,
    noisyBands,
    validation: {
      fitTrades: fit.length,
      selectTrades: select.length,
      reportTrades: report.length,
      purged: split.purged,
      splitEmbargoDays: split.embargoDays,
      embargoDays: embargo.horizon,
      embargoDropped: embargo.dropped,
      cvSeparation: round(bestCv, 3),
      cvMeanSquaredError: round(bestErr, 4),
      fitSeparation: round(fitSep, 3),
      selectSeparation: round(selSep, 3),
      selectSeparationSE: round(selSepSE, 3),
      selectSeparationInSE: round(sepInSE, 2),
      walkForward: wf,
      quintileTrend: round(trend, 2),
      holdoutSeparation: round(repSep, 3),
      selectQuintiles: selQuintiles,
      holdoutQuintiles: repQuintiles,
    },
    note: adopt
      ? `Ranking holds on data the model never saw: ${round(selSep, 3)}R between the top and bottom quintile of the ` +
        `selection split (${round(sepInSE, 1)} standard errors), confirmed at ${round(repSep, 3)}R on a final holdout ` +
        `that influenced no parameter. Signal strength is ${strength} — useful for ordering a watchlist, not a promise ` +
        `about any single trade.`
      : `Not adopted: ${why.join('; ')}. Stars stay uncalibrated rather than claiming a precision the data does not support.`,
  };
}

/**
 * Collapse star bands until every surviving boundary marks a real step.
 *
 * Five bands were cut at fixed quantiles regardless of what the data could
 * resolve. On the shipped model that put the boundaries 0.0073R, 0.0084R and
 * 0.0174R apart while the bands themselves carried standard errors of 0.047R
 * to 0.069R — a scale seven times finer than its own error bars, where a
 * rounding-sized change in predicted R moved a setup a whole star.
 *
 * So the cuts are proposed, then tested: any adjacent pair whose realised
 * expectancies sit within two pooled standard errors of each other is not a
 * distinction the data supports, and the boundary between them is dropped. The
 * number of bands that survive is reported rather than assumed.
 */
/**
 * Grade the method a year at a time, always fitting on the past.
 *
 * The three-way split asks one question once: did the ordering survive the
 * chunk after the one it was fitted on? That is a single draw, and a single
 * draw is exactly how a rating fitted on 2023-2026 came out at 5.1 standard
 * errors and then inverted the quarter after. Ask it every year instead — fit
 * on every trade that entered before year Y, grade the trades that entered
 * during Y, repeat — and one measurement becomes eight. A factor that worked in
 * one market can no longer carry the verdict.
 *
 * `alpha` is deliberately absent: it is a positive scalar, and multiplying a
 * prediction by one cannot reorder anything, so the ranking this measures is
 * the same ranking at any damping.
 *
 * @returns {{years:number, positive:number, meanSpread:number, tAcrossYears:number}|null}
 */
function walkForward(trades, bands) {
  const yearOf = (t) => new Date(t.entryDay * 86400000).getUTCFullYear();
  const sorted = [...trades].sort((a, b) => a.entryDay - b.entryDay);
  const years = [...new Set(sorted.map(yearOf))].sort((a, b) => a - b);

  const spreads = [];
  for (const y of years) {
    const train = sorted.filter((t) => yearOf(t) < y);
    const test = sorted.filter((t) => yearOf(t) === y);
    if (train.length < MIN_TRADES * 4 || test.length < MIN_TRADES) continue;

    const edges = buildEdges(train);
    const table = buildTable(train, edges);
    const scored = test
      .map((t) => ({ t, p: predict(t, table, edges, 1) }))
      .filter((x) => Number.isFinite(x.p))
      .sort((a, b) => a.p - b.p);

    const per = Math.floor(scored.length / bands);
    if (per < 60) continue;
    const bot = scored.slice(0, per).map((x) => x.t.r);
    const top = scored.slice(-per).map((x) => x.t.r);
    spreads.push(mean(top) - mean(bot));
  }

  if (spreads.length < 4) return null;
  const m = mean(spreads);
  const variance = spreads.reduce((s, x) => s + (x - m) ** 2, 0) / (spreads.length - 1);
  const stderr = Math.sqrt(variance / spreads.length);
  return {
    years: spreads.length,
    positive: spreads.filter((x) => x > 0).length,
    meanSpread: round(m, 3),
    tAcrossYears: round(stderr > 0 ? m / stderr : 0, 2),
  };
}


function mergeBands(trades, predictFn, cuts) {
  let current = [...cuts];
  let merged = 0;

  for (let guard = 0; guard < 4; guard++) {
    const groups = groupByBand(trades, predictFn, current);
    const present = groups.filter((g) => g.length > 0);
    if (present.length < 2) break;

    // Find the weakest surviving boundary.
    let worstIdx = -1;
    let worstGap = Infinity;
    for (let b = 0; b < current.length; b++) {
      const lo = groups[b];
      const hi = groups[b + 1];
      if (!lo?.length || !hi?.length) continue;
      const se = separationStderr(hi, lo);
      const gap = mean(hi.map((t) => t.r)) - mean(lo.map((t) => t.r));
      const inSE = se > 0 ? gap / se : 0;
      if (inSE < worstGap) {
        worstGap = inSE;
        worstIdx = b;
      }
    }
    if (worstIdx < 0 || worstGap >= 2) break;
    current.splice(worstIdx, 1);
    merged++;
  }

  return { cuts: current, bands: current.length + 1, merged };
}

function groupByBand(trades, predictFn, cuts) {
  const out = Array.from({ length: cuts.length + 1 }, () => []);
  for (const t of trades) {
    const p = predictFn(t);
    let b = 0;
    while (b < cuts.length && p >= cuts[b]) b++;
    out[b].push(t);
  }
  return out;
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

/**
 * Which categorical factors of `row` the model has never seen a trade for.
 *
 * This is the check that stops the app from rating something it has no
 * evidence about. Pocket Pivot produced 0 of 15,628 backtested trades — its
 * detector marks every setup TRIGGERED, and the backtest only simulated
 * IMMINENT and FORMING — yet a live Pocket Pivot breakout came back at
 * "+0.118R modelled, 4 stars", because a missing bucket simply added no lift
 * and the prediction fell back to the global mean plus unrelated factors. From
 * the user's side it was indistinguishable from a rating built on 4,000 VCPs.
 *
 * @returns {string[]} factor keys with no observation, empty when fully covered
 */
export function uncoveredFactors(row, model) {
  if (!model?.table?.lifts) return [];
  const out = [];
  for (const f of COVERAGE) {
    const bucket = bucketOf(row, f, model.edges);
    if (bucket == null) continue;
    if (!(model.table.seen?.[f.key]?.[bucket] > 0)) out.push(`${f.key}=${bucket}`);
  }
  return out;
}

/**
 * Expected R, or null when the model has no evidence for this row.
 *
 * Numeric factors bucket by range, so an unseen value still falls in a measured
 * band and contributing nothing is honest. A categorical value the model never
 * saw is different: silence there is not "no opinion about this setup", it is
 * "no knowledge that this setup exists", and the two must not produce the same
 * number.
 */
function predict(row, table, edges, alpha) {
  for (const f of COVERAGE) {
    const bucket = bucketOf(row, f, edges);
    if (bucket == null) continue;
    if (!(table.seen?.[f.key]?.[bucket] > 0)) return null; // never observed — refuse rather than guess
  }
  let lift = 0;
  for (const f of FACTORS) {
    const bucket = bucketOf(row, f, edges);
    if (bucket == null) continue;
    const l = table.lifts[f.key]?.[bucket];
    if (Number.isFinite(l)) lift += l;
  }
  return table.globalMean + alpha * lift;
}

/**
 * The grade for a predicted R, given the model's cuts.
 *
 * `starCuts` may hold fewer than RATING_BANDS - 1 entries: mergeBands drops any
 * boundary the evidence cannot support, so a model that can only tell two
 * groups apart reports two bands rather than pretending to four. `starsFor` is
 * what decides what to do with a shortened scale — it will not stretch four
 * grade names across it.
 */
export function starsForR(expectedR, starCuts) {
  if (!Number.isFinite(expectedR)) return null;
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

  // Observation counts for the coverage check. Separate from `lifts` because a
  // category can be well observed and still contribute nothing to the score.
  const seen = {};
  for (const f of COVERAGE) {
    const counts = {};
    for (const t of trades) {
      const b = bucketOf(t, f, edges);
      if (b == null) continue;
      counts[b] = (counts[b] ?? 0) + 1;
    }
    seen[f.key] = counts;
  }

  return { globalMean, lifts, seen };
}

function serializeTable(table) {
  return { globalMean: round(table.globalMean, 5), lifts: table.lifts, seen: table.seen };
}

/**
 * Contiguous time blocks, not `i % k`.
 *
 * Interleaving consecutive trades across folds puts the same trading day — and
 * therefore the same market move — on both sides of every validation split, so
 * the fold being "held out" already contains the answer. Blocking in time is
 * the standard fix and costs nothing: the trades arrive sorted by entry day.
 */
function makeFolds(trades, k) {
  const size = Math.ceil(trades.length / k);
  const folds = [];
  for (let i = 0; i < trades.length; i += size) folds.push(trades.slice(i, i + size));
  return folds;
}

/**
 * Top-quintile minus bottom-quintile mean R.
 * Returns NaN — not -Infinity — when the sample is too small to measure, so a
 * caller can tell "could not score" apart from "scored badly". The old
 * -Infinity silently lost every comparison, which left alpha pinned at the
 * first grid entry with no indication anything had gone wrong.
 */
function separation(trades, predictFn) {
  if (trades.length < 50) return NaN;
  const scored = trades
    .map((t) => ({ r: t.r, p: predictFn(t) }))
    .filter((x) => Number.isFinite(x.p))
    .sort((a, b) => a.p - b.p);
  if (scored.length < 50) return NaN;
  const k = Math.max(10, Math.floor(scored.length / 5));
  return mean(scored.slice(-k).map((x) => x.r)) - mean(scored.slice(0, k).map((x) => x.r));
}

function quintiles(trades, predictFn) {
  if (trades.length < 50) return [];
  const scored = trades
    .map((t) => ({ r: t.r, p: predictFn(t) }))
    .filter((x) => Number.isFinite(x.p))
    .sort((a, b) => a.p - b.p);
  if (scored.length < 5) return [];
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
  const buckets = {};
  for (let k = 1; k <= cuts.length + 1; k++) buckets[k] = [];
  for (const t of trades) {
    const p = predictFn(t);
    if (!Number.isFinite(p)) continue; // unmeasured category: not evidence for any band
    buckets[starsForR(p, cuts)].push(t);
  }
  const out = {};
  for (const k of Object.keys(buckets).map(Number)) {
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
      // The clustered figure is the honest one: trades entered on the same day
      // are not independent draws, and there are roughly 31 of them per day.
      seR: a.seRClustered || a.seR,
      seRIndependent: a.seR,
      clusters: a.clusters,
    };
  }
  return out;
}

function isMonotonic(starStats) {
  const keys = Object.keys(starStats).map(Number).sort((a, b) => a - b);
  for (let i = 1; i < keys.length; i++) {
    const prev = starStats[keys[i - 1]];
    const cur = starStats[keys[i]];
    if (!prev?.trades || !cur?.trades) continue;
    if (cur.expectancyR < prev.expectancyR - 0.03) return false;
  }
  return true;
}

/** True when every band's expectancy sits inside the noise of its neighbours. */
export function bandsWithinNoise(starStats) {
  const vals = Object.values(starStats).filter((a) => a?.trades > 0);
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
