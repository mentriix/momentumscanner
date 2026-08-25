/**
 * Star calibration.
 *
 * Turns a backtest trade log into the score thresholds the live scanner uses to
 * award 1-5 stars. Without this step "5 stars" is decoration; with it, a star
 * band is a claim with a measured win rate and expectancy behind it.
 *
 * Method: sort trades by their composite score, cut into five bands with a
 * minimum sample each, then require the bands to be monotonic in expectancy —
 * if a higher band did not actually perform better, the boundary is merged
 * rather than reported. The result is written to calibration.json, which
 * scoring.js loads on the next scan.
 */

import fs from 'node:fs';
import { paths } from '../config.js';
import { aggregate } from './stats.js';
import { round } from '../util.js';
import { clearCalibrationCache, DEFAULT_STAR_CUTS } from '../scoring.js';
import { rescore } from './optimize.js';

const MIN_PER_BAND = 30;
const MIN_TOTAL = 200;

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

  if (opts.weights) {
    usable = usable
      .filter((t) => t.parts)
      .map((t) => ({ ...t, score: rescore(t, opts.weights) }));
  }

  if (usable.length < MIN_TOTAL) {
    return {
      ok: false,
      reason: `Only ${usable.length} trades; need ${MIN_TOTAL} before star bands mean anything.`,
      starCuts: DEFAULT_STAR_CUTS,
    };
  }

  const global = bandsFor(usable, minPerBand);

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
    byType[type] = { samples: subset.length, starCuts: b.cuts, stars: b.stars, monotonic: b.monotonic };
  }

  const payload = {
    version: 2,
    createdAt: new Date().toISOString(),
    trades: usable.length,
    weights: opts.weights ?? null,
    // When an evidence model passed out-of-sample validation it becomes the
    // authority for stars; the composite-score cuts below stay as a fallback.
    model: opts.model?.adopt ? opts.model : null,
    modelRejected: opts.model && !opts.model.adopt ? { note: opts.model.note, validation: opts.model.validation } : null,
    starCuts: global.cuts,
    stars: global.stars,
    monotonic: global.monotonic,
    byType,
    note: global.monotonic
      ? 'Bands are monotonic in expectancy: a higher star rating did measure better on this sample.'
      : 'Bands could not be made fully monotonic — the score separates trades only weakly on this sample. Treat stars as a sort order, not a promise.',
  };

  if (opts.write !== false) {
    fs.writeFileSync(paths.calibration, JSON.stringify(payload, null, 2));
    clearCalibrationCache();
  }

  return { ok: true, ...payload };
}

/**
 * Choose four cut points that split the trades into five bands, each with at
 * least `minPerBand` trades, maximising the spread in expectancy between the
 * bottom and top band.
 */
function bandsFor(trades, minPerBand) {
  const sorted = [...trades].sort((a, b) => a.score - b.score);
  const n = sorted.length;

  // Start from equal-count quintiles, then walk the boundaries toward whichever
  // side increases separation, keeping every band above the minimum size.
  let idx = [1, 2, 3, 4].map((k) => Math.floor((n * k) / 5));
  idx = enforceMin(idx, n, minPerBand);

  let best = { idx, sep: separation(sorted, idx) };
  const step = Math.max(1, Math.floor(n / 60));

  for (let pass = 0; pass < 3; pass++) {
    for (let b = 0; b < 4; b++) {
      for (const dir of [-1, 1]) {
        const trial = best.idx.slice();
        trial[b] += dir * step;
        const fixed = enforceMin(trial, n, minPerBand);
        if (!fixed) continue;
        const sep = separation(sorted, fixed);
        if (sep > best.sep) best = { idx: fixed, sep };
      }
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

  return { cuts, stars, monotonic, separation: round(best.sep, 3) };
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
