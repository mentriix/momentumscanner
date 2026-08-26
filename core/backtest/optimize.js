/**
 * Score-weight fitting.
 *
 * The nine scoring dimensions start with hand-set weights, which are a guess.
 * This module replaces the guess with a fit: it searches for the weight vector
 * that best separates profitable trades from losing ones on a training split,
 * then reports how that same vector performs on trades the search never saw.
 *
 * The objective is deliberately blunt — mean R of the top score quintile minus
 * mean R of the bottom quintile — because anything more elaborate invites the
 * optimiser to memorise noise. Two further guards:
 *
 *   - weights are bounded and re-normalised, so no single dimension can take
 *     over and the result stays interpretable;
 *   - the holdout number, not the training number, decides whether the fit is
 *     adopted. `fitWeights` reports both and says plainly when the improvement
 *     did not survive.
 *
 * Every trade carries the `parts` breakdown recorded at signal time, so the
 * search is a cheap re-weighting of stored numbers — no re-simulation needed.
 */

import { WEIGHTS } from '../scoring.js';
import { embargoEdge } from './stats.js';
import { mean, round, clamp } from '../util.js';

const DIMENSIONS = Object.keys(WEIGHTS);
const MIN_W = 0.01;
const MAX_W = 0.35;

/**
 * @param {Array} trades  trade log; each entry needs `parts` and `r`
 * @param {object} opts
 * @param {number} [opts.holdoutPct=30]
 * @param {number} [opts.iterations=6]  coordinate-ascent passes
 * @param {number} [opts.minTrades=300]
 */
export function fitWeights(trades, opts = {}) {
  const { holdoutPct = 30, iterations = 6, minTrades = 300 } = opts;

  const resolved = trades.filter(
    (t) => t.parts && Number.isFinite(t.r) && !t.censored && DIMENSIONS.every((d) => Number.isFinite(t.parts[d])),
  );

  // The holdout below is the newest 30% of the log, which is precisely where
  // dropping censored trades leaves only the ones that resolved fastest — the
  // losses. Both the baseline and the fitted weights would be scored on that
  // same skew, so the comparison survives it, but the noise it adds buries the
  // difference the adoption test is trying to see. See embargoEdge.
  const embargo = embargoEdge(resolved);
  const usable = embargo.kept;

  if (usable.length < minTrades) {
    return {
      ok: false,
      reason: `Only ${usable.length} usable trades clear of the data edge; need ${minTrades} before fitting weights means anything.`,
      weights: { ...WEIGHTS },
    };
  }

  const sorted = [...usable].sort((a, b) => a.entryDay - b.entryDay);
  const cut = Math.floor(sorted.length * (1 - holdoutPct / 100));
  const train = sorted.slice(0, cut);
  const holdout = sorted.slice(cut);

  const baseline = { ...WEIGHTS };
  const baseTrain = separation(train, baseline);
  const baseHold = separation(holdout, baseline);

  let best = { ...baseline };
  let bestScore = baseTrain;

  const steps = [0.06, 0.03, 0.015];
  for (const step of steps) {
    for (let pass = 0; pass < iterations; pass++) {
      let improved = false;
      for (const dim of DIMENSIONS) {
        for (const dir of [1, -1]) {
          const trial = { ...best };
          trial[dim] = clamp(trial[dim] + dir * step, MIN_W, MAX_W);
          normalize(trial);
          const sc = separation(train, trial);
          if (sc > bestScore + 1e-6) {
            best = trial;
            bestScore = sc;
            improved = true;
          }
        }
      }
      if (!improved) break;
    }
  }

  normalize(best);
  const fitHold = separation(holdout, best);

  // Adopt only if the fit beats the hand-set weights on data it never saw.
  const holdoutImprovement = fitHold - baseHold;
  const adopt = holdoutImprovement > 0.02;

  return {
    ok: true,
    adopt,
    weights: adopt ? round4(best) : { ...baseline },
    fitted: round4(best),
    baseline: round4(baseline),
    train: {
      trades: train.length,
      baselineSeparation: round(baseTrain, 3),
      fittedSeparation: round(bestScore, 3),
    },
    embargoDays: embargo.horizon,
    embargoDropped: embargo.dropped,
    holdout: {
      trades: holdout.length,
      baselineSeparation: round(baseHold, 3),
      fittedSeparation: round(fitHold, 3),
      improvement: round(holdoutImprovement, 3),
    },
    ranking: {
      baseline: quintiles(holdout, baseline),
      fitted: quintiles(holdout, best),
    },
    note: adopt
      ? 'The fitted weights separated trades better on the holdout than the hand-set ones, so they are worth adopting.'
      : 'The fit did not beat the hand-set weights out of sample — it found noise. Keeping the originals is the correct outcome, not a failure.',
  };
}

/** Recompute a trade's composite score under a given weight vector. */
export function rescore(trade, weights) {
  let total = 0;
  for (const d of DIMENSIONS) total += clamp(trade.parts[d] ?? 0, 0, 100) * weights[d];
  return total;
}

/** Mean R of the top score quintile minus the bottom quintile. */
function separation(trades, weights) {
  if (trades.length < 25) return -Infinity;
  const scored = trades.map((t) => ({ r: t.r, s: rescore(t, weights) })).sort((a, b) => a.s - b.s);
  const k = Math.max(5, Math.floor(scored.length / 5));
  const bottom = scored.slice(0, k).map((x) => x.r);
  const top = scored.slice(-k).map((x) => x.r);
  return mean(top) - mean(bottom);
}

/** Mean R per score quintile — the readable version of the objective. */
function quintiles(trades, weights) {
  if (trades.length < 25) return [];
  const scored = trades.map((t) => ({ r: t.r, s: rescore(t, weights) })).sort((a, b) => a.s - b.s);
  const k = Math.floor(scored.length / 5);
  const out = [];
  for (let q = 0; q < 5; q++) {
    const slice = scored.slice(q * k, q === 4 ? scored.length : (q + 1) * k);
    out.push({
      quintile: q + 1,
      trades: slice.length,
      expectancyR: round(mean(slice.map((x) => x.r)), 3),
      winRate: round((slice.filter((x) => x.r > 0).length / slice.length) * 100, 1),
    });
  }
  return out;
}

function normalize(w) {
  let sum = 0;
  for (const d of DIMENSIONS) sum += w[d];
  if (sum <= 0) return;
  for (const d of DIMENSIONS) w[d] = w[d] / sum;
}

function round4(w) {
  const out = {};
  for (const d of DIMENSIONS) out[d] = round(w[d], 4);
  return out;
}
