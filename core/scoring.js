/**
 * Composite scoring and the 1-5 star rating.
 *
 * The score is a weighted blend of nine independent dimensions. What makes it
 * more than an opinion is the calibration step: backtest/calibrate.js buckets
 * historical trades by this exact score and measures what each bucket actually
 * returned. The star thresholds are then set from those buckets, so "5 stars"
 * means "the score band that historically produced the best expectancy", not
 * "a number I liked".
 *
 * Until a calibration file exists the app falls back to fixed thresholds and
 * says so in the UI, because an uncalibrated star is a guess.
 */

import fs from 'node:fs';
import { paths } from './config.js';
import { ramp, clamp, round } from './util.js';
import { trendTemplate, TREND_TEMPLATE_SIZE } from './indicators.js';
import { STATE } from './patterns/common.js';
import { RATING_BANDS } from './ratings.js';
import { predictR, starsForR, explain, uncoveredFactors } from './backtest/model.js';

// ─────────────────────────────────────────────────────────────────────────────
// Dimension weights
// ─────────────────────────────────────────────────────────────────────────────

export const WEIGHTS = {
  pattern: 0.20,     // how clean the structure is
  rs: 0.18,          // relative strength vs the market
  trend: 0.14,       // stage-2 / trend-template health
  volume: 0.12,      // dry-up in the base, accumulation signature
  volatility: 0.09,  // enough ADR to pay, not so much it is noise
  risk: 0.09,        // how tight the stop is relative to the target move
  proximity: 0.08,   // how close to the trigger
  liquidity: 0.06,   // tradability
  regime: 0.04,      // market backdrop
};

/**
 * The weights actually in force: the fitted vector from the last calibration
 * when one was adopted, otherwise the hand-set defaults above.
 */
export function activeWeights() {
  const cal = loadCalibration();
  const w = cal?.weights;
  if (!w) return WEIGHTS;
  for (const k of Object.keys(WEIGHTS)) if (!Number.isFinite(w[k])) return WEIGHTS;
  return w;
}

/**
 * Score one setup. All inputs are point-in-time.
 *
 * @param {object} ctx
 * @param {object} ctx.s        Series
 * @param {object} ctx.ind      indicator bundle
 * @param {number} ctx.i        bar index
 * @param {object} ctx.setup    Setup from a detector
 * @param {number} ctx.rsRank   0-99 relative-strength rank across the universe
 * @param {number} ctx.regimeScore 0-100
 * @returns {{total:number, parts:object, features:object}}
 */
export function scoreSetup({ s, ind, i, setup, rsRank = 50, regimeScore = 50, weights = null }) {
  const c = s.c[i];
  const adr = ind.adr20[i];
  const tt = trendTemplate(s, ind, i);

  // 1. Pattern quality, straight from the detector.
  const pattern = setup.quality;

  // 2. Relative strength. Rank dominates; the RS line making a new high while
  //    price is still based is the single most reliable pre-breakout tell.
  const rsLineNewHigh =
    ind.rsLine && ind.rsLineHi ? (ind.rsLine[i] >= ind.rsLineHi[i] * 0.998 ? 1 : 0) : 0;
  const rs = clamp(rsRank * 0.82 + rsLineNewHigh * 18, 0, 100);

  // 3. Trend health.
  const trend =
    (tt.count / TREND_TEMPLATE_SIZE) * 62 +
    ramp(ind.ma50Slope[i], 0, 6) * 20 +
    ramp(ind.distHigh[i], -30, 0) * 18;

  // 4. Volume signature.
  const dryUp = Number.isFinite(ind.volDryUp[i]) ? ind.volDryUp[i] : 1;
  const udv = Number.isFinite(ind.upDownVol[i]) ? ind.upDownVol[i] : 1;
  const triggerVol = setup.state === STATE.TRIGGERED ? (ind.volRatio[i] ?? 1) : 1;
  const volume =
    (1 - ramp(dryUp, 0.45, 1.25)) * 40 +
    ramp(udv, 0.85, 1.9) * 34 +
    (setup.state === STATE.TRIGGERED ? ramp(triggerVol, 1.1, 3.5) * 26 : 13);

  // 5. Volatility. Backtesting says this monotonically favours movement far
  //    longer than intuition suggests: through ~2 500 trades, ADR >= 5% earned
  //    0.45R against a 0.12R baseline, with a lower win rate and much larger
  //    winners. So the curve rises to 8% and holds, rather than peaking at 6%
  //    and punishing everything above it. It does taper past 16%, where the
  //    initial stop starts getting hit by noise alone.
  const volatility = Number.isFinite(adr)
    ? adr <= 8
      ? ramp(adr, 1.5, 8) * 100
      : adr <= 16
        ? 100
        : clamp(100 - (adr - 16) * 7, 25, 100)
    : 40;

  // 6. Risk quality — a tight stop means more R per point of move.
  const risk = (1 - ramp(setup.riskPct, 2.5, 12)) * 100;

  // 7. Proximity to the trigger, by state.
  const proximity =
    setup.state === STATE.TRIGGERED
      ? 100
      : setup.state === STATE.IMMINENT
        ? 60 + (1 - ramp(setup.distToPivotPct, 0, 4)) * 40
        : setup.state === STATE.FORMING
          ? (1 - ramp(setup.distToPivotPct, 4, 18)) * 55
          : 15; // EXTENDED

  // 8. Liquidity. Treated as a floor, not a virtue: below roughly $2M a day
  //    the fills stop resembling the backtest, but above ~$8M more liquidity
  //    buys nothing (in testing, the LESS liquid half actually returned more).
  //    So this saturates instead of rewarding mega-caps for being mega-caps.
  const dv = ind.dollarVol[i] ?? 0;
  const liquidity = ramp(Math.log10(Math.max(dv, 1e4)), 5.3, 6.9) * 100; // ~$200k to ~$8M

  // 9. Regime.
  const regime = regimeScore;

  const parts = { pattern, rs, trend, volume, volatility, risk, proximity, liquidity, regime };
  // A caller may pin the weight vector. The backtester does, so that a run is a
  // function of its data and its rules and nothing else — reading the fitted
  // weights off disk here is what let one calibration decide which trades the
  // next backtest would even generate.
  const w = weights ?? activeWeights();
  let total = 0;
  for (const k in w) total += clamp(parts[k] ?? 0, 0, 100) * w[k];

  // Hard penalties for things no weighting should be allowed to paper over.
  if (setup.state === STATE.EXTENDED) total *= 0.55;
  if (tt.count <= 3) total *= 0.8;
  if (dv < 1_000_000) total *= 0.75;

  // A stock that cannot move cannot break out.
  //
  // Below roughly 1.5% average daily range there is no momentum trade to be
  // had: the target is inside the noise and the stop is inside the spread. The
  // volatility dimension already scores these at zero, but zero out of nine
  // points is not enough to stop them ranking — a stock pinned at an
  // acquisition price sails through the whole trend template (it is above every
  // moving average, sitting at its high, with a strong RS rank from the deal
  // pop) and came out at five stars on 0.17% ADR while trading in a five-cent
  // range. Both Minervini and Qullamaggie screen these out before anything
  // else, and so does this.
  if (Number.isFinite(adr) && adr < 1.5) total *= 0.45;

  const features = {
    ...setup.features,
    setupType: setup.type,
    state: setup.state,
    rsRank,
    rsLineNewHigh: Boolean(rsLineNewHigh),
    trendTemplateCount: tt.count,
    trendTemplateSize: TREND_TEMPLATE_SIZE,
    trendTemplatePass: tt.pass,
    trendTemplateFlags: tt.flags,
    adr: round(adr, 2),
    atrPct: round(ind.atrPct14[i], 2),
    distHighPct: round(ind.distHigh[i], 2),
    aboveLowPct: round(ind.aboveLow[i], 1),
    dollarVol: Math.round(dv),
    volDryUp: round(dryUp, 3),
    upDownVol: round(udv, 3),
    volRatio: round(ind.volRatio[i], 2),
    rsi14: round(ind.rsi14[i], 1),
    adx14: round(ind.adx14[i], 1),
    roc21: round(ind.roc21[i], 1),
    roc63: round(ind.roc63[i], 1),
    roc126: round(ind.roc126[i], 1),
    riskPct: round(setup.riskPct, 2),
    distToPivotPct: round(setup.distToPivotPct, 2),
    regimeScore: Math.round(regimeScore),
    aboveMA50: c > ind.ma50[i],
    aboveMA200: c > ind.ma200[i],
  };

  return { total: clamp(total, 0, 100), parts, features };
}

// ─────────────────────────────────────────────────────────────────────────────
// Stars
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The rating scale. Works out of the box; nothing has to be calibrated first.
 *
 * Three cuts, so four grades — C, B, A, A+. Both the number and the percentiles
 * they sit at are measurements; see RATING_LABEL in ratings.js for the nine
 * years of walk-forward testing behind them, and for why five bands failed the
 * same test that these four pass.
 *
 * Three successive sets of five cuts were tried here and the fault was never
 * where they sat. [42, 54, 65, 76] needed 76 for the top band, which 0.1% of
 * signals reach. [42, 52, 57, 63] was measured across every setup the detectors
 * emit rather than the ones that survive the filters, so the bottom bands were
 * unreachable and 58% of a scan came out at the top. [54, 58, 62, 66] split the
 * right population evenly and still ordered nothing, because evenly spread is
 * not the same as meaningful. Each fix moved the numbers and left the real
 * problem alone — they were all cut on the composite score, which RANK_FACTORS
 * below shows ranks backwards.
 *
 * These sit at the 30th, 75th and 92nd percentile of the population that
 * reaches the table, measured on the shipped filters after one-row-per-symbol
 * and pooled over 56 sessions of the stored history: 14,398 rows, p10 0.0008,
 * p30 0.0450, p50 0.0831, p75 0.1401, p92 0.1983. They are ranks in R, produced
 * by RANK_FACTORS below, not composite scores.
 *
 * Measure them with the rating filter off. An earlier attempt pooled sessions
 * that were still being filtered by a saved minimum rating, so only the top of
 * the population reached the sample and the cut came out far too high — which
 * put the whole of a typical day in the top band. It is a ranking and makes no
 * claim about return; a validated model supplies that when one exists.
 * Uncalibrated ratings are drawn muted, so which one is on screen is visible
 * without hovering.
 *
 * Any change to what the detectors emit or what the filters keep moves this
 * population, and the cuts have to be re-measured when it does.
 */
export const DEFAULT_STAR_CUTS = [0.045, 0.1401, 0.1983];

/**
 * What the uncalibrated rating actually ranks on.
 *
 * Not the composite score. The composite is built from relative strength, ADR,
 * trend health and volume, and walked forward across 2017-2026 it ranks
 * BACKWARDS: taking its top half against its bottom half lost in 6 of 9 years,
 * and inside an ordinary filter of RS >= 70 and ADR >= 3 it lost in 7 of 7, by
 * 0.145R at 7.0 standard errors. The band called "Preferred" was marking the
 * worse half of the table, hardest exactly where the filters were tightest.
 *
 * There is a second, quieter problem with using it: the filters are made of the
 * same ingredients, so once they are tight everything that survives scores high
 * and the rating collapses into one band. It was both wrong and, where it was
 * not wrong, useless.
 *
 * These four are what survived a walk-forward screen of all 25 recorded
 * features, and they are close to independent of what the filter bar controls.
 * On the same test the ranking below held in 7 of 9 years overall (+0.046R,
 * 2.0 SE) and in 7 of 7 inside RS >= 70 / ADR >= 3 (+0.113R, 3.8 SE).
 *
 * Bucket edges are quintiles of 97,110 backtested trades over nine years; the
 * lifts are each bucket's expectancy less the global mean, shrunk toward zero
 * by n/(n+300) so a thin bucket cannot shout. Both are re-measured whenever the
 * detectors or the filters move the population — see the calibration, which
 * replaces all of this the moment a model validates.
 *
 * Two of the four read backwards from intuition and are kept because the data
 * is not a matter of opinion: a wider stop rates better than a tight one, and a
 * setup well below its 52-week high rates better than one pressed against it.
 */
export const RANK_FACTORS = [
  { key: 'aboveLowPct', edges: [21.3, 34.3, 52.7, 90.5], lifts: [-0.0541, -0.0219, -0.0055, 0.0052, 0.0761] },
  { key: 'riskPct', edges: [4.88, 6.26, 7.82, 10.31], lifts: [-0.0229, -0.0329, -0.0397, 0.0075, 0.0881] },
  { key: 'volDryUp', edges: [0.72, 0.85, 0.99, 1.22], lifts: [-0.031, -0.0036, 0.0046, 0.0113, 0.0185] },
  { key: 'distHighPct', edges: [-24.17, -14.25, -8.05, -4.36], lifts: [0.031, 0.0033, 0.0178, -0.0096, -0.0424] },
];

/** Global expectancy the lifts are measured against, in R. */
const RANK_BASE = 0.0341;

/**
 * The uncalibrated rank of one row, in the same units as the lifts (R).
 *
 * A feature the row does not carry contributes nothing rather than a guess,
 * which is the same rule the evidence model follows.
 */
export function rankValue(features) {
  if (!features) return null;
  let v = RANK_BASE;
  for (const f of RANK_FACTORS) {
    const x = features[f.key];
    if (!Number.isFinite(x)) continue;
    let b = 0;
    while (b < f.edges.length && x >= f.edges[b]) b++;
    v += f.lifts[b];
  }
  return v;
}

export { RATING_LABEL, RATING_BANDS } from './ratings.js';

let _cal = null;
let _calLoadedAt = 0;

/** Load the calibration produced by the backtester, if any. */
export function loadCalibration({ force = false } = {}) {
  if (!force && _cal && Date.now() - _calLoadedAt < 30_000) return _cal;
  try {
    const raw = JSON.parse(fs.readFileSync(paths.calibration, 'utf8'));
    // Any number of cuts is valid, including none. Boundaries the evidence
    // cannot support are merged away, so a calibration may legitimately
    // describe a single band — and when it does, the ranking scale in
    // `rankCuts` is the thing the scanner needs from the file. Requiring a
    // non-empty starCuts made exactly those files unloadable, which silently
    // dropped the app back to the mis-scaled constant cuts.
    if (Array.isArray(raw.starCuts)) {
      _cal = raw;
      _calLoadedAt = Date.now();
      return _cal;
    }
  } catch {
    /* not calibrated yet */
  }
  _cal = null;
  _calLoadedAt = Date.now();
  return null;
}

export function clearCalibrationCache() {
  _cal = null;
  _calLoadedAt = 0;
}

/**
 * Rate a setup: 4 for A+, 3 for A, 2 for B, 1 for C, null when unmeasurable.
 *
 * Preference order:
 *   1. the evidence model, when one passed out-of-sample validation — stars are
 *      then bands of measured expected R;
 *   2. calibrated composite-score cuts from a backtest;
 *   3. fixed defaults, flagged as uncalibrated so the UI can say so.
 *
 * `row` carries the features the model reads (setup, state, regime, features).
 */
export function starsFor(score, setupType = null, row = null, calibration = undefined) {
  // `undefined` means "read the file"; an explicit null means "no calibration",
  // which is what the backtester passes so its output cannot depend on state
  // left behind by a previous calibration of the same data.
  const cal = calibration === undefined ? loadCalibration() : calibration;

  // A model in a version-2 file was fitted by the pre-fix calibrator, whose
  // damping was chosen by an objective that turned out to be mathematically
  // constant in it, and whose bands were cut and reported on the same trades.
  // Those files still say `model.adopt: true`. `usable` below already refuses
  // version 2 for exactly this reason; the model needs the same guard. Without
  // it a stale file keeps rating live setups — and since it was fitted before
  // TRIGGERED was simulated at all, every breakout row comes back unrated.
  const modelUsable = Boolean(cal?.model?.adopt) && (cal?.version ?? 0) >= 3;

  if (modelUsable && row) {
    // A row the model has no observation for is not a low rating — it is not a
    // rating at all. Pocket Pivot produced zero backtested trades, and the old
    // code turned that silence into "+0.118R modelled, 4 stars" because a
    // missing bucket simply contributed no lift. Refusing here is what makes
    // the difference visible to the user.
    const uncovered = uncoveredFactors(row, cal.model);
    if (uncovered.length) {
      return {
        stars: null,
        source: 'unmeasured',
        cuts: cal.model.starCuts,
        expectedR: null,
        uncovered,
      };
    }
    const expectedR = predictR(row, cal.model);
    if (Number.isFinite(expectedR)) {
      const cuts = cal.model.starCuts ?? [];
      const rounded = Math.round(expectedR * 1000) / 1000;

      // The model proposes a boundary at each of RATING_QUANTILES and then
      // deletes the ones that do not separate outcomes by more than their own
      // noise. When it deletes any, the surviving cuts describe a shorter scale
      // than the grades do — and mapping four names onto three bands would put
      // an "A+" on the top third of the table, which is the one thing the grade
      // must never quietly become. The measured expectancy is still real and
      // still shown; only the grade falls back to the full-length rank scale.
      if (cuts.length === RATING_BANDS - 1) {
        return { stars: starsForR(expectedR, cuts), source: 'model', cuts, expectedR: rounded };
      }
      const rank = rankValue(row?.features);
      if (Number.isFinite(rank)) {
        return {
          stars: gradeFor(rank, DEFAULT_STAR_CUTS),
          source: 'model:partial',
          cuts,
          expectedR: rounded,
          mergedBands: cuts.length + 1,
        };
      }
    }
  }

  let cuts = DEFAULT_STAR_CUTS;
  let source = 'default';

  // `usable` is false when the bands came out of order on the holdout or barely
  // separated at all. Version 2 files predate the flag; they were cut and
  // reported on the same trades, so they are not treated as calibrated either.
  if (cal && cal.usable) {
    cuts = cal.starCuts;
    source = 'calibrated';
    const byType = cal.byType?.[setupType];
    if (byType?.starCuts && byType.samples >= 60 && byType.monotonic) {
      cuts = byType.starCuts;
      source = 'calibrated:type';
    }
  }

  // Calibrated cuts are cut on the composite score, so they keep reading it.
  // The uncalibrated fallback does not: see RANK_FACTORS for why the composite
  // is the wrong thing to rank on.
  const basis = source === 'default' ? rankValue(row?.features) : score;
  if (!Number.isFinite(basis)) return { stars: null, source: 'unmeasured', cuts, expectedR: null, uncovered: [] };

  return { stars: gradeFor(basis, cuts), source, cuts };
}

/** Which band a value falls in, 1-based, for cuts given low to high. */
function gradeFor(value, cuts) {
  let stars = 1;
  for (let k = 0; k < cuts.length; k++) if (value >= cuts[k]) stars = k + 2;
  return stars;
}

/**
 * Whether a star rating rests on measured outcomes.
 *
 * `Stars` in the UI treated only `model` as calibrated, so a real backtest-
 * derived score cut rendered hollow and told the user to go and run the
 * backtest they had already run — while the page banner, using a different
 * test, stayed silent. One predicate now answers for both.
 */
export const STAR_SOURCE = {
  model: { calibrated: true, label: 'measured expected return' },
  'calibrated:type': { calibrated: true, label: 'score bands measured for this setup' },
  calibrated: { calibrated: true, label: 'score bands measured across all setups' },
  default: { calibrated: false, label: 'quality ranking across everything the scanner looks at' },
  unmeasured: { calibrated: false, label: 'no historical trades for this setup or state' },
};

export const isCalibratedSource = (source) => Boolean(STAR_SOURCE[source]?.calibrated);

/**
 * Whether the ratings currently being issued rest on measured outcomes.
 *
 * The scanner used to answer this with `Boolean(loadCalibration())` — the mere
 * existence of a file — while `starsFor` was independently deciding the file
 * was not good enough to use. The page then stayed quiet about ratings its own
 * stars were labelling uncalibrated.
 */
export function isCalibrated() {
  const cal = loadCalibration();
  if (!cal) return false;
  return Boolean(cal.model?.adopt || cal.usable);
}

/**
 * Historical performance of a star band. When the evidence model is in force
 * these are holdout numbers — trades the model never saw while being fitted.
 * Returns null when the app has no backtest to speak from.
 */
export function starStats(stars, setupType = null) {
  const cal = loadCalibration();
  if (!cal) return null;
  if (stars == null) return null; // unmeasured: there is no band to quote
  if (cal.model?.adopt) return cal.model.starStats?.[stars] ?? null;
  if (!cal.usable) return null;   // bands exist but do not measure anything
  const byType = setupType ? cal.byType?.[setupType]?.stars?.[stars] : null;
  return byType ?? cal.stars?.[stars] ?? null;
}

/** Per-factor contributions behind a star rating, for the UI's "why" panel. */
export function explainStars(row) {
  const cal = loadCalibration();
  if (!cal?.model?.adopt) return [];
  return explain(row, cal.model);
}
