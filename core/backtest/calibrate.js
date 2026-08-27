/**
 * Star calibration.
 *
 * Turns a backtest trade log into the score thresholds the live scanner uses to
 * award 1-5 stars. Without this step "5 stars" is decoration; with it, a star
 * band is a claim with a measured win rate and expectancy behind it.
 *
 * Method, in three steps that must not be confused with one another.
 *
 *   search   Sort by composite score and hill-climb four cuts that spread the
 *            bands apart and keep them rising. A band measuring worse than the
 *            one below it is charged for, so the search cannot buy width at the
 *            ends by scrambling the middle.
 *   merge    Drop every boundary whose two sides are not separated by more than
 *            two clustered standard errors. Five bands were previously cut
 *            regardless of what the sample could resolve; on real data that
 *            produced four boundaries all sitting inside 1.2 SE of their
 *            neighbours. The surviving count is reported, not assumed.
 *   report   Measure what those bands did — on trades neither the search nor the
 *            merge ever saw.
 *
 * The first two steps see the FIT and SELECT segments; the third sees only
 * REPORT. That separation is the point: the shipped calibration used to
 * hill-climb the cuts and then quote the resulting bands' t-statistics from the
 * same trades, which reports the objective function rather than a measurement.
 *
 * `usable` says whether the result may be used as a rating at all. When it is
 * false the scanner falls back to uncalibrated stars and says so, which is the
 * correct outcome for a scale that separates nothing — not a failure to hide.
 */

import fs from 'node:fs';
import { paths, writeJsonAtomic } from '../config.js';
import { aggregate, embargoEdge, splitTrades, clusteredStderr } from './stats.js';
import { round } from '../util.js';
import { clearCalibrationCache, DEFAULT_STAR_CUTS } from '../scoring.js';
import { rescore } from './optimize.js';

const MIN_PER_BAND = 30;
const MIN_TOTAL = 200;

// Below this the bands are flat, whatever order they happen to fall in. Saying
// a rating is monotonic without saying how far apart its ends are is how a
// scale that separates nothing gets reported as working.
const MIN_USEFUL_SPREAD = 0.05;

/**
 * @param {Array} trades  trade log with `score` on every entry
 * @param {object} opts
 * @param {boolean} [opts.write=true]
 * @param {number}  [opts.minPerBand]
 * @param {object}  [opts.weights]  fitted scoring weights to adopt; when given,
 *                  trades are re-scored under them before the bands are cut, so
 *                  the thresholds match the weights the scanner will use
 */
export function calibrateStars(trades, opts = {}) {
  const minPerBand = opts.minPerBand ?? MIN_PER_BAND;
  // Censored trades were still open when the data ended, so their R is a
  // snapshot rather than an outcome. Including them would let unfinished
  // winners flatter whichever band they happen to land in.
  let usable = trades.filter((t) => Number.isFinite(t.score) && Number.isFinite(t.r) && !t.censored);

  // Dropping censored trades is necessary but not sufficient: on its own it
  // biases the end of the log toward whatever resolved fastest, which is losses.
  // Cut the window back by a full holding period so the bands are cut on trades
  // that all had room to finish. See embargoEdge.
  const embargo = embargoEdge(usable);
  usable = embargo.kept;

  if (opts.weights) {
    usable = usable
      .filter((t) => t.parts)
      .map((t) => ({ ...t, score: rescore(t, opts.weights) }));
  }

  if (usable.length < MIN_TOTAL) {
    return {
      ok: false,
      reason: `Only ${usable.length} trades clear of the data edge; need ${MIN_TOTAL} before star bands mean anything.`,
      starCuts: DEFAULT_STAR_CUTS,
    };
  }

  // The boundaries are searched for; the numbers reported about them are not.
  //
  // `bandsFor` hill-climbs four cut points to maximise between-band variance.
  // Run over the whole log and then asked what those bands returned, it answers
  // with its own objective function — the shipped calibration reported band
  // t-statistics from 2.36 to 4.41 on an in-sample optimum. So the search sees
  // FIT and SELECT only, and every figure the UI displays comes from REPORT,
  // which the search never touched. See stats.splitTrades.
  const split = splitTrades(usable);
  const searchSet = [...split.fit, ...split.select];
  const reportSet = split.report;

  if (searchSet.length < MIN_TOTAL || reportSet.length < minPerBand * 5) {
    return {
      ok: false,
      reason:
        `Not enough separated trades to cut bands honestly (${searchSet.length} to search, ` +
        `${reportSet.length} to report on, after purging and a ${split.embargoDays}-day embargo).`,
      starCuts: DEFAULT_STAR_CUTS,
    };
  }

  const search = bandsFor(searchSet, minPerBand);
  if (!search) {
    return {
      ok: false,
      reason: `${searchSet.length} trades will not divide into five bands of a usable size.`,
      starCuts: DEFAULT_STAR_CUTS,
    };
  }

  // Collapse boundaries the evidence cannot support — the same rule the model
  // applies to itself, and for the same reason. Five bands were cut regardless
  // of what the sample could resolve, and on a rebuilt store that produced a
  // scale reading 0.021 / 0.147 / 0.153 / 0.156 / 0.136R whose every adjacent
  // pair sat inside 1.2 standard errors of its neighbour. Four of those
  // boundaries were decoration.
  //
  // Merged on the SEARCH segments only. Using the reporting segment to choose
  // how many bands there are would make the numbers reported about them
  // in-sample again, which is the whole defect this function was rewritten to
  // remove.
  const merged = mergeBandsByNoise(searchSet, search.cuts);

  // Out-of-sample band behaviour: the only figures shown to the user.
  const stars = starStatsFrom(reportSet, merged.cuts);
  const global = {
    cuts: merged.cuts,
    stars,
    monotonic: monotonicOf(stars),
    separation: separationOf(reportSet, merged.cuts),
    inSampleSeparation: search.separation,
    bands: merged.cuts.length + 1,
    bandMerges: merged.merged,
  };

  // Per-setup cuts, but only where the sample supports them — searched on the
  // same segments, reported on the same holdout.
  const byType = {};
  const types = [...new Set(usable.map((t) => t.setup))];
  for (const type of types) {
    const searchSub = searchSet.filter((t) => t.setup === type);
    const reportSub = reportSet.filter((t) => t.setup === type);
    if (searchSub.length < minPerBand * 5 || reportSub.length < minPerBand) {
      byType[type] = {
        samples: searchSub.length,
        reportSamples: reportSub.length,
        starCuts: null,
        stars: starStatsFrom(reportSub, global.cuts),
      };
      continue;
    }
    const b = bandsFor(searchSub, minPerBand);
    if (!b) {
      byType[type] = { samples: searchSub.length, reportSamples: reportSub.length, starCuts: null, stars: starStatsFrom(reportSub, global.cuts) };
      continue;
    }
    const typeStars = starStatsFrom(reportSub, b.cuts);
    byType[type] = {
      samples: searchSub.length,
      reportSamples: reportSub.length,
      starCuts: b.cuts,
      stars: typeStars,
      monotonic: monotonicOf(typeStars),
    };
  }

  // A ranking scale, always, whether or not the bands carry an expectancy claim.
  //
  // These are two different jobs and conflating them broke the scanner. Whether
  // a star band predicts a return is a statistical question, and on this data
  // the answer is no. Whether a setup is among the best the scanner can see is a
  // different question with a perfectly good answer, and it is the one a
  // watchlist actually asks.
  //
  // The fixed fallback cuts were calibrated against nothing: measured against
  // the real score distribution they put 5 stars at score 76, which 0.1% of
  // signals reach, and 4 stars at 65, which 5.6% reach. The scale had no top
  // half. Quintiles of the observed distribution give five bands that are
  // actually populated, and being drawn from 18,000 historical signals rather
  // than from today's crop they do not drift with the weather.
  const rankCuts = scoreQuintiles(usable);

  const payload = {
    version: 3,
    // Ranking only: "this setup scores in the top N% of what this scanner has
    // seen". Never an expectancy claim — that is `stars` and `model`.
    rankCuts,
    createdAt: new Date().toISOString(),
    trades: usable.length,
    embargoDays: embargo.horizon,
    embargoDropped: embargo.dropped,
    // How the sample was divided, so the provenance of every number below is
    // recoverable from the file itself.
    split: {
      searchTrades: searchSet.length,
      reportTrades: reportSet.length,
      purged: split.purged,
      embargoDays: split.embargoDays,
      bounds: split.bounds,
    },
    weights: opts.weights ?? null,
    // When an evidence model passed out-of-sample validation it becomes the
    // authority for stars; the composite-score cuts below stay as a fallback.
    model: opts.model?.adopt ? opts.model : null,
    modelRejected: opts.model && !opts.model.adopt ? { note: opts.model.note, validation: opts.model.validation } : null,
    starCuts: global.cuts,
    stars: global.stars,
    monotonic: global.monotonic,
    separation: global.separation,
    inSampleSeparation: global.inSampleSeparation,
    // How many bands survived the noise test, and how many boundaries were
    // dropped getting there. A scale of two is not a failure; it is the
    // resolution the sample supports.
    bands: global.bands,
    bandMerges: global.bandMerges,
    // Whether these bands may be used as a rating at all.
    //
    // The same rule the evidence model now applies to itself: a scale whose
    // bands come out of order on data the search never saw, or whose ends sit
    // closer together than MIN_USEFUL_SPREAD, is not measuring anything. It was
    // previously shipped anyway with a caveat in a note that nothing read, and
    // the stars went on screen looking exactly like calibrated ones.
    usable: global.monotonic && global.separation >= MIN_USEFUL_SPREAD && global.bands >= 2,
    byType,
    note: bandNote(global),
  };

  if (opts.write !== false) {
    writeJsonAtomic(paths.calibration, payload);
    clearCalibrationCache();
  }

  return { ok: true, ...payload };
}

/**
 * Choose four cut points that split the trades into five bands.
 *
 * What is being optimised matters more than it looks. The objective used to be
 * the spread between the top and bottom band alone — and a function of only
 * idx[0] and idx[3] is blind to the two boundaries in the middle: moving them
 * changed the score by exactly zero, so the hill-climb never adopted a move and
 * the 2|3 and 3|4 cuts sat wherever the initial quintiles left them. Nothing in
 * the loop was pulling the middle of the scale into order, which is half of what
 * a five-band rating is for.
 *
 * The sum of adjacent rises cannot replace it: it telescopes straight back to
 * top minus bottom. What works is between-band variance, charged for inversions
 * — see `quality`. Every boundary moves that number, it is largest when each cut
 * lands on a real step in outcome, and a monotone split beats a scrambled one
 * with wider ends.
 */
function bandsFor(trades, minPerBand) {
  const sorted = [...trades].sort((a, b) => a.score - b.score);
  const n = sorted.length;

  // A band of 30 trades out of twelve thousand is an outlier waiting to be
  // chosen: the search would happily starve one to buy an extreme mean. Hold
  // every band to a share of the sample as well as to the absolute floor.
  const floor = Math.max(minPerBand, Math.floor(n * 0.04));

  // Start from equal-count quintiles, then walk the boundaries toward whichever
  // side improves the bands, keeping every one above the minimum size.
  let idx = [1, 2, 3, 4].map((k) => Math.floor((n * k) / 5));
  idx = enforceMin(idx, n, floor);
  if (!idx) return null;

  let best = { idx, q: quality(sorted, idx) };

  // Coarse to fine: a single step size either cannot reach a distant optimum or
  // cannot settle on a near one.
  for (const divisor of [20, 60, 200]) {
    const step = Math.max(1, Math.floor(n / divisor));
    for (let pass = 0; pass < 4; pass++) {
      let moved = false;
      for (let b = 0; b < 4; b++) {
        for (const dir of [-1, 1]) {
          const trial = best.idx.slice();
          trial[b] += dir * step;
          const fixed = enforceMin(trial, n, floor);
          if (!fixed) continue;
          const q = quality(sorted, fixed);
          if (q > best.q) {
            best = { idx: fixed, q };
            moved = true;
          }
        }
      }
      if (!moved) break;
    }
  }

  const cuts = best.idx.map((i) => round(sorted[Math.min(i, n - 1)].score, 1));
  const stars = starStatsFrom(trades, cuts);

  // Monotonicity check across the five bands.
  let monotonic = true;
  for (let k = 2; k <= 5; k++) {
    const prev = stars[k - 1];
    const cur = stars[k];
    if (!prev || !cur) continue;
    if (cur.expectancyR < prev.expectancyR - 0.02) monotonic = false;
  }

  return { cuts, stars, monotonic, separation: round(separation(sorted, best.idx), 3) };
}

/** Mean R and trade count of each of the five bands, bottom first. */
function bandMeans(sorted, idx) {
  const bounds = [0, ...idx, sorted.length];
  const out = [];
  for (let k = 0; k < 5; k++) {
    const band = sorted.slice(bounds[k], bounds[k + 1]);
    if (!band.length) return null;
    out.push({ n: band.length, mean: band.reduce((a, t) => a + t.r, 0) / band.length });
  }
  return out;
}

// An inversion is charged in the same units as the spread it would buy, at twice
// the rate, so the search can never sell the order of the scale for width.
const INVERSION_COST = 2;

/**
 * How well a set of cuts explains the outcomes, less what its inversions cost.
 *
 * The spread from the bottom band to the top one is not enough on its own: it
 * is flat with respect to where a boundary sits inside a run of equal outcomes,
 * so a cut can drift far from the step it is supposed to mark and the score
 * never notices. Between-band variance does notice — it is largest exactly when
 * each boundary lands on a real change in outcome, which is what a natural-breaks
 * split is. Taking its square root puts it back in R, so the inversion charge
 * below is in the same units as the thing it is charged against.
 */
function quality(sorted, idx) {
  const bands = bandMeans(sorted, idx);
  if (!bands) return -Infinity;

  const n = sorted.length;
  const mu = bands.reduce((a, b) => a + b.mean * b.n, 0) / n;
  const between = bands.reduce((a, b) => a + (b.n / n) * (b.mean - mu) ** 2, 0);

  let drops = 0;
  for (let k = 1; k < 5; k++) {
    if (bands[k].mean < bands[k - 1].mean) drops += bands[k - 1].mean - bands[k].mean;
  }
  return Math.sqrt(between) - INVERSION_COST * drops;
}

function enforceMin(idx, n, minPerBand) {
  const out = [...idx].sort((a, b) => a - b);
  for (let k = 0; k < out.length; k++) {
    const lower = k === 0 ? 0 : out[k - 1];
    out[k] = Math.max(out[k], lower + minPerBand);
  }
  if (out[3] > n - minPerBand) {
    out[3] = n - minPerBand;
    for (let k = 2; k >= 0; k--) out[k] = Math.min(out[k], out[k + 1] - minPerBand);
  }
  if (out[0] < minPerBand) return null;
  for (let k = 1; k < 4; k++) if (out[k] - out[k - 1] < minPerBand) return null;
  return out;
}

function separation(sorted, idx) {
  const bottom = sorted.slice(0, idx[0]);
  const top = sorted.slice(idx[3]);
  if (!bottom.length || !top.length) return -Infinity;
  const bR = bottom.reduce((a, t) => a + t.r, 0) / bottom.length;
  const tR = top.reduce((a, t) => a + t.r, 0) / top.length;
  return tR - bR;
}

/**
 * Say what the bands actually are.
 *
 * Monotonic on its own is not the good news it sounds like: the check runs with
 * a tolerance, so a band that dipped slightly still passes, and a set of bands
 * can be perfectly ordered across a range too narrow to act on. Both facts have
 * to travel with the verdict or the flag reads as a green light on a scale that
 * separates nothing.
 */
function bandNote(bands) {
  const spread = bands.separation;
  if (!bands.monotonic) {
    return `Bands could not be made fully monotonic — the score separates trades only weakly on this sample (${spread}R bottom to top). Treat stars as a sort order, not a promise.`;
  }
  if (!(spread >= MIN_USEFUL_SPREAD)) {
    return `Bands are in order but nearly flat: ${spread}R between the bottom and top band. The score barely separates trades on this sample, so the ordering is not worth much on its own.`;
  }
  return `Bands are monotonic in expectancy, ${spread}R from the bottom band to the top: a higher star rating did measure better on this sample.`;
}

/**
 * Drop every boundary whose two sides are not distinguishable.
 *
 * A boundary earns its place only if the bands either side of it differ by more
 * than two clustered standard errors of that difference. Clustered, because
 * trades pile onto trading days and the independent formula would call a
 * boundary real on the strength of the same day counted many times.
 *
 * @returns {{cuts:number[], merged:number}}
 */
function mergeBandsByNoise(trades, cuts, { minSE = 2 } = {}) {
  let current = [...cuts];
  let merged = 0;

  for (let guard = 0; guard < cuts.length; guard++) {
    const groups = groupByScore(trades, current);
    if (groups.filter((g) => g.length).length < 2) break;

    let worstIdx = -1;
    let worstGap = Infinity;
    for (let b = 0; b < current.length; b++) {
      const lo = groups[b];
      const hi = groups[b + 1];
      if (!lo?.length || !hi?.length) continue;
      const seLo = clusteredStderr(lo.map((t) => t.r), lo.map((t, i) => t.entryDay ?? `l${i}`));
      const seHi = clusteredStderr(hi.map((t) => t.r), hi.map((t, i) => t.entryDay ?? `h${i}`));
      const se = Math.sqrt(seLo * seLo + seHi * seHi);
      const gap = mean(hi.map((t) => t.r)) - mean(lo.map((t) => t.r));
      const inSE = se > 0 ? gap / se : 0;
      if (inSE < worstGap) {
        worstGap = inSE;
        worstIdx = b;
      }
    }
    if (worstIdx < 0 || worstGap >= minSE) break;
    current.splice(worstIdx, 1);
    merged++;
  }

  return { cuts: current, merged };
}

function groupByScore(trades, cuts) {
  const out = Array.from({ length: cuts.length + 1 }, () => []);
  for (const t of trades) {
    let b = 0;
    while (b < cuts.length && t.score >= cuts[b]) b++;
    out[b].push(t);
  }
  return out;
}

const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);

/**
 * Score quintiles across the whole usable log, for the ranking scale.
 *
 * Deliberately not the hill-climbed band boundaries: those chase outcome
 * separation, and when the outcomes do not separate they collapse to one band.
 * A ranking needs five populated bands regardless, because its claim is about
 * relative quality and not about return.
 */
function scoreQuintiles(trades) {
  const scores = trades.map((t) => t.score).filter(Number.isFinite).sort((a, b) => a - b);
  if (scores.length < 100) return null;
  return [0.2, 0.4, 0.6, 0.8].map((q) => round(scores[Math.floor(scores.length * q)], 1));
}

/** Monotone in expectancy across the bands that actually hold trades. */
function monotonicOf(stars) {
  const keys = Object.keys(stars).map(Number).sort((a, b) => a - b);
  for (let i = 1; i < keys.length; i++) {
    const prev = stars[keys[i - 1]];
    const cur = stars[keys[i]];
    if (!prev?.trades || !cur?.trades) continue;
    if (cur.expectancyR < prev.expectancyR - 0.02) return false;
  }
  return true;
}

/** Top band minus bottom band, measured on whichever set is passed in. */
function separationOf(trades, cuts) {
  const bands = { top: [], bottom: [] };
  for (const t of trades) {
    let stars = 1;
    for (let k = 0; k < cuts.length; k++) if (t.score >= cuts[k]) stars = k + 2;
    if (stars === 1) bands.bottom.push(t);
    if (stars === cuts.length + 1) bands.top.push(t);
  }
  if (!bands.top.length || !bands.bottom.length) return 0;
  const m = (a) => a.reduce((s, t) => s + t.r, 0) / a.length;
  return round(m(bands.top) - m(bands.bottom), 3);
}

/** Aggregate trades into per-star stat blocks given score cuts. */
export function starStatsFrom(trades, cuts) {
  const buckets = {};
  for (let k = 1; k <= cuts.length + 1; k++) buckets[k] = [];
  for (const t of trades) {
    let stars = 1;
    for (let k = 0; k < cuts.length; k++) if (t.score >= cuts[k]) stars = k + 2;
    buckets[stars].push(t);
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
      // Clustered by entry day: ~31 trades share each session, so the
      // independent t-statistic that used to sit here overstated every band.
      tStat: a.tStatClustered,
      tStatIndependent: a.tStat,
      seR: a.seRClustered,
    };
  }
  return out;
}

/** Read the current calibration file, or null. */
export function readCalibration() {
  try {
    return JSON.parse(fs.readFileSync(paths.calibration, 'utf8'));
  } catch {
    return null;
  }
}

/** Delete the calibration so the scanner falls back to default star cuts. */
export function clearCalibration() {
  try {
    fs.unlinkSync(paths.calibration);
  } catch {
    /* nothing to clear */
  }
  clearCalibrationCache();
}
