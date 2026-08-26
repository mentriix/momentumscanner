/**
 * Star calibration.
 *
 * Turns a backtest trade log into the score thresholds the live scanner uses to
 * award 1-5 stars. Without this step "5 stars" is decoration; with it, a star
 * band is a claim with a measured win rate and expectancy behind it.
 *
 * Method: sort trades by their composite score, then search for four cuts that
 * both spread the bands apart and keep them rising — a band that measured worse
 * than the one below it is charged for, so the search cannot buy width at the
 * ends by scrambling the middle. Whether it managed it is reported honestly in
 * `monotonic`; the bands are never quietly merged to make the number look
 * better. The result is written to calibration.json, which scoring.js loads on
 * the next scan.
 */

import fs from 'node:fs';
import { paths } from '../config.js';
import { aggregate, embargoEdge } from './stats.js';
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

  const global = bandsFor(usable, minPerBand);
  if (!global) {
    return {
      ok: false,
      reason: `${usable.length} trades will not divide into five bands of a usable size.`,
      starCuts: DEFAULT_STAR_CUTS,
    };
  }

  // Per-setup cuts, but only where the sample supports them.
  const byType = {};
  const types = [...new Set(usable.map((t) => t.setup))];
  for (const type of types) {
    const subset = usable.filter((t) => t.setup === type);
    if (subset.length < minPerBand * 5) {
      byType[type] = { samples: subset.length, starCuts: null, stars: starStatsFrom(subset, global.cuts) };
      continue;
    }
    const b = bandsFor(subset, minPerBand);
    byType[type] = b
      ? { samples: subset.length, starCuts: b.cuts, stars: b.stars, monotonic: b.monotonic }
      : { samples: subset.length, starCuts: null, stars: starStatsFrom(subset, global.cuts) };
  }

  const payload = {
    version: 2,
    createdAt: new Date().toISOString(),
    trades: usable.length,
    embargoDays: embargo.horizon,
    embargoDropped: embargo.dropped,
    weights: opts.weights ?? null,
    // When an evidence model passed out-of-sample validation it becomes the
    // authority for stars; the composite-score cuts below stay as a fallback.
    model: opts.model?.adopt ? opts.model : null,
    modelRejected: opts.model && !opts.model.adopt ? { note: opts.model.note, validation: opts.model.validation } : null,
    starCuts: global.cuts,
    stars: global.stars,
    monotonic: global.monotonic,
    separation: global.separation,
    byType,
    note: bandNote(global),
  };

  if (opts.write !== false) {
    fs.writeFileSync(paths.calibration, JSON.stringify(payload, null, 2));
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

/** Aggregate trades into per-star stat blocks given score cuts. */
export function starStatsFrom(trades, cuts) {
  const buckets = { 1: [], 2: [], 3: [], 4: [], 5: [] };
  for (const t of trades) {
    let stars = 1;
    for (let k = 0; k < cuts.length; k++) if (t.score >= cuts[k]) stars = k + 2;
    buckets[stars].push(t);
  }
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
      tStat: a.tStat,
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
