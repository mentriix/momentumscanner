/**
 * Live scanner.
 *
 * Reads exclusively from the local bar store — no network, so a full scan of
 * several thousand symbols runs in a couple of seconds instead of the minute
 * and a half the old HTTP-per-symbol design needed.
 *
 * Output is a flat list of rated setups: what the pattern is, whether it is
 * forming / imminent / breaking out right now, where the trigger and stop sit,
 * and how many stars the calibrated scorer gives it.
 */

import { loadDataset, getRegime, indicatorsFor, rsRanksAt, latestDay, lastIndexAtOrBefore } from './dataset.js';
import { detectAll, DETECTOR_IDS, resetDetectorErrors, detectorErrorSummary } from './patterns/detectors.js';
import { STATE } from './patterns/common.js';
import { RATING_BANDS } from './ratings.js';
import { scoreSetup, starsFor, starStats, isCalibrated, explainStars } from './scoring.js';
import { describeRegime } from './regime.js';
import { getSettings } from './config.js';
import { round, epochDayToISO } from './util.js';
import { cachedUniverse } from './universe.js';
import { ADJ, ADJ_LABEL, findAdjustmentBreaks } from './store.js';

/**
 * @param {object} opts
 * @param {number}  [opts.asOfDay]     scan as of a historical day (defaults to latest)
 * @param {string[]} [opts.setups]     detector ids to run
 * @param {string[]} [opts.states]     states to keep
 * @param {number}  [opts.minStars]
 * @param {number}  [opts.minRS]
 * @param {number}  [opts.minADR]
 * @param {number}  [opts.minDollarVolume]
 * @param {number}  [opts.minPrice] / [opts.maxPrice]
 * @param {boolean} [opts.requireTrendTemplate]
 * @param {number}  [opts.maxRiskPct]
 * @param {string}  [opts.exchange]    'all' | 'nasdaq' | 'nyse' | 'amex'
 */
/**
 * Ceiling on the displayed reward-to-risk. Beyond this the ratio is reporting a
 * stop too tight to survive, not a target worth reaching.
 */
const MAX_DISPLAYED_RR = 20;

/** Breaking out first, then imminent, then building. */
const STATE_ORDER = { TRIGGERED: 0, IMMINENT: 1, FORMING: 2, EXTENDED: 3 };
const stateRank = (s) => STATE_ORDER[s] ?? 9;

export function runScan(opts = {}) {
  const t0 = Date.now();
  const settings = getSettings();
  const cfg = { ...settings.scan, ...opts };

  let data;
  try {
    data = loadDataset({ onProgress: opts.onProgress });
  } catch (err) {
    // A store that could not be read is not a store with nothing in it, and
    // the advice for the two is opposite: one wants a sync, the other wants the
    // sync that is already running to finish.
    return emptyResult(`Could not read the local store: ${err.message}`, t0, { error: true });
  }
  if (!data.series.size) {
    return emptyResult('No local data — run a sync first.', t0);
  }

  const day = opts.asOfDay ?? latestDay(data);
  if (day == null) return emptyResult('Store contains no bars.', t0);

  const regime = getRegime(data);
  const regimeIdx = regime ? lastIndexAtOrBefore(data.bench, day) : -1;
  const regimeScore = regime && regimeIdx >= 0 ? regime.score[regimeIdx] : 50;
  const regimeInfo = regime && regimeIdx >= 0 ? describeRegime(regime, regimeIdx) : null;

  const ranks = rsRanksAt(data, day);
  const enabled = cfg.setups?.length ? cfg.setups : DETECTOR_IDS;
  const wantStates = new Set(cfg.states?.length ? cfg.states : Object.values(STATE));

  // Exchange lookup from the cached universe file.
  const exchangeOf = new Map(cachedUniverse().map((u) => [u.symbol, u.exchange]));
  const nameOf = new Map(cachedUniverse().map((u) => [u.symbol, u.name]));
  const wantExchange = cfg.exchange && cfg.exchange !== 'all' ? cfg.exchange : null;

  const minPx = cfg.minPrice > 0 ? cfg.minPrice : 0;
  const maxPx = cfg.maxPrice > 0 ? cfg.maxPrice : Infinity;
  const minDV = cfg.minDollarVolume ?? 0;
  const minADR = cfg.minADR ?? 0;
  const minRS = cfg.minRS ?? 0;
  // A preference saved under the old five-band scale can still hold a 4 or a 5.
  // Left alone that silently empties the table, since nothing rates above 2 now.
  const minStars = Math.min(cfg.minStars ?? 1, RATING_BANDS);
  const maxRisk = cfg.maxRiskPct > 0 ? cfg.maxRiskPct : Infinity;

  const rows = [];
  const counts = {
    examined: 0, withSetup: 0, filtered: 0, stale: 0, unmeasured: 0,
    unknownBasis: 0, adjSuspect: 0,
  };
  const byState = {};
  const byType = {};
  // Per-row bar dates, so the header can report what the scan actually saw
  // rather than the newest bar anywhere in the store.
  const rowDays = new Map();
  resetDetectorErrors();

  for (const [symbol, s] of data.series) {
    if (wantExchange && exchangeOf.get(symbol) !== wantExchange) continue;

    const i = lastIndexAtOrBefore(s, day);
    if (i < 210) continue; // need enough history for MA200 and a 52-week high
    counts.examined++;

    // How far behind this symbol is. A symbol whose sync failed keeps its old
    // bars and used to be scanned against them silently, under a header that
    // claimed today's date — measured before the fix, 1,711 of 2,462 rows were
    // a session old with nothing on screen saying so.
    const barLag = day - s.t[i];
    if (barLag > 0) counts.stale++;

    const price = s.c[i];
    if (price < minPx || price > maxPx) continue;

    const ind = indicatorsFor(data, symbol);
    if (!ind) continue;

    const dv = ind.dollarVol[i] ?? 0;
    if (dv < minDV) continue;
    const adr = ind.adr20[i];
    if (!(adr >= minADR)) continue;

    const rsRank = ranks.get(symbol) ?? 50;
    if (rsRank < minRS) continue;

    const setups = detectAll(s, ind, i, enabled);
    if (!setups.length) continue;
    counts.withSetup++;

    for (const setup of setups) {
      if (!wantStates.has(setup.state)) continue;
      if (setup.riskPct > maxRisk) continue;

      const scored = scoreSetup({ s, ind, i, setup, rsRank, regimeScore });
      if (cfg.requireTrendTemplate && !scored.features.trendTemplatePass) continue;

      // Shape matches a backtest trade row so the evidence model can grade a
      // live setup with exactly the buckets it was fitted on.
      const modelRow = {
        setup: setup.type,
        state: setup.state,
        regime: regimeInfo?.label ?? 'NEUTRAL',
        features: scored.features,
      };
      const { stars, source, expectedR } = starsFor(scored.total, setup.type, modelRow);
      // A null rating means the calibration has no observations for this setup
      // or state. That is not a low rating and must not be filtered as one —
      // the row is shown, flagged as unmeasured.
      if (stars != null && stars < minStars) continue;

      const stats = starStats(stars, setup.type);
      const rr = estimateRR(setup, ind, i);

      rows.push({
        symbol,
        name: nameOf.get(symbol) ?? symbol,
        exchange: exchangeOf.get(symbol) ?? '',
        date: epochDayToISO(s.t[i]),
        // Sessions between this row's bar and the scan day. Non-zero means the
        // row is showing an older close than the header date.
        barLagDays: barLag,
        setup: setup.type,
        state: setup.state,
        stars,
        starSource: source,
        expectedR: expectedR ?? null,
        why: source === 'model' ? explainStars(modelRow) : [],
        score: round(scored.total, 1),
        parts: Object.fromEntries(Object.entries(scored.parts).map(([k, v]) => [k, round(v, 1)])),
        price: round(price, 2),
        changePct: round(((s.c[i] - s.c[i - 1]) / s.c[i - 1]) * 100, 2),
        pivot: round(setup.pivot, 2),
        stop: round(setup.stop, 2),
        riskPct: round(setup.riskPct, 2),
        distToPivotPct: round(setup.distToPivotPct, 2),
        target1R: round(setup.pivot + (setup.pivot - setup.stop), 2),
        target3R: round(setup.pivot + (setup.pivot - setup.stop) * 3, 2),
        rr,
        rsRank,
        adr: round(adr, 2),
        dollarVol: Math.round(dv),
        volRatio: round(ind.volRatio[i], 2),
        distHighPct: round(ind.distHigh[i], 1),
        trendTemplate: scored.features.trendTemplateCount,
        notes: setup.notes,
        features: scored.features,
        histWinRate: stats?.winRate ?? null,
        histExpectancyR: stats?.expectancyR ?? null,
        histTrades: stats?.trades ?? null,
      });

    }
  }

  // One row per symbol.
  //
  // A stock in a base frequently satisfies three or four detectors at once —
  // ORIC showed up as an MA Pullback, an Inside Coil and a High Tight Flag in
  // the same scan — and three rows for one ticker is not three opportunities.
  // It is one opportunity crowding two others off the screen. Keep the best
  // reading and say how many others agreed with it, which is useful in itself:
  // several detectors firing on one chart is corroboration.
  const bySymbol = new Map();
  for (const r of rows) {
    const prev = bySymbol.get(r.symbol);
    if (!prev) {
      bySymbol.set(r.symbol, { ...r, alsoSetups: [] });
      continue;
    }
    const better =
      stateRank(r.state) < stateRank(prev.state) ||
      (stateRank(r.state) === stateRank(prev.state) && r.score > prev.score);
    if (better) {
      const merged = { ...r, alsoSetups: [...prev.alsoSetups, prev.setup] };
      bySymbol.set(r.symbol, merged);
    } else {
      prev.alsoSetups.push(r.setup);
    }
  }
  const deduped = [...bySymbol.values()];
  counts.duplicateSetups = rows.length - deduped.length;
  rows.length = 0;
  rows.push(...deduped);

  // What each surviving row's prices actually are.
  //
  // A setup is a claim about a shape, and the shape is only as good as the
  // adjustment behind it. The store already records whether a series is
  // unadjusted, split-adjusted or split-and-dividend-adjusted, and it can spot
  // a series the provider adjusted inconsistently with itself — a stale split
  // factor leaves a 2:1 step on ordinary volume, which is a textbook breakout
  // that never happened. None of that reached the scanner. Measured on the
  // live store: 47 of 211 rows sat on series of unknown basis, the number one
  // row among them, and a symbol the validator flags as broken was rated four
  // stars. The scan knew nothing and said nothing.
  //
  // Checking only the symbols that produced rows keeps this at a couple of
  // hundred passes rather than the whole store.
  for (const r of rows) {
    const s = data.series.get(r.symbol);
    r.adjMode = s?.adjMode ?? ADJ.UNKNOWN;
    r.adjBasis = ADJ_LABEL[r.adjMode] ?? 'unknown';
    r.adjSuspect = s ? findAdjustmentBreaks(s).length > 0 : false;
    if (r.adjMode === ADJ.UNKNOWN) counts.unknownBasis = (counts.unknownBasis ?? 0) + 1;
    if (r.adjSuspect) counts.adjSuspect = (counts.adjSuspect ?? 0) + 1;
  }

  // Everything that describes the result set is counted here, on the rows that
  // are actually returned. Counting inside the detector loop meant the state
  // and setup tallies were pre-dedupe while the table was post-dedupe: a scan
  // showing 211 rows reported 282 across its chips, and the two never added up.
  for (const r of rows) {
    byState[r.state] = (byState[r.state] ?? 0) + 1;
    byType[r.setup] = (byType[r.setup] ?? 0) + 1;
    if (r.stars == null) counts.unmeasured++;
    const d = day - r.barLagDays;
    rowDays.set(d, (rowDays.get(d) ?? 0) + 1);
  }

  // Rank: breaking out now first, then imminent, then forming; stars and score
  // break ties within each state.
  const stateOrder = STATE_ORDER;
  // An unmeasured row has no rating, so it sorts below every rated one rather
  // than falling through a NaN comparison to wherever the score puts it.
  const starKey = (r) => (r.stars == null ? -1 : r.stars);
  rows.sort(
    (a, b) =>
      stateOrder[a.state] - stateOrder[b.state] ||
      starKey(b) - starKey(a) ||
      b.score - a.score,
  );

  counts.filtered = rows.length;

  // The date most rows are actually on, which is not always the newest bar in
  // the store. Reporting the maximum made a scan look current when two thirds
  // of it was a session behind.
  let modalDay = day;
  let modalCount = 0;
  for (const [d, n] of rowDays) {
    if (n > modalCount) {
      modalCount = n;
      modalDay = d;
    }
  }

  const detectorErrors = detectorErrorSummary();

  return {
    rows,
    asOf: epochDayToISO(modalDay),
    asOfDay: modalDay,
    // The day the scan was requested for, when it differs from what the rows
    // could deliver.
    requestedDay: day,
    requestedAsOf: epochDayToISO(day),
    mixedDates: rowDays.size > 1,
    dateSpread: Object.fromEntries([...rowDays].sort((a, b) => b[0] - a[0]).map(([d, n]) => [epochDayToISO(d), n])),
    regime: regimeInfo,
    counts,
    byState,
    byType,
    // Non-empty means a detector threw and produced no setups for some symbols.
    // It used to be swallowed entirely, so a broken detector looked like a
    // market with no setups of that kind.
    detectorErrors,
    // "Calibrated" must mean a rating that rests on measurement, not merely
    // that a calibration file exists. A file whose bands came out of order on
    // the holdout leaves every star falling back to the default cuts, and the
    // page banner has to agree with what the stars themselves are saying.
    calibrated: isCalibrated(),
    universeSize: data.series.size,
    benchmark: data.benchSymbol,
    elapsedMs: Date.now() - t0,
  };
}

/**
 * Reward-to-risk estimate: distance from the pivot to the measured target
 * (base depth projected up) divided by the initial risk.
 */
function estimateRR(setup, ind, i) {
  const risk = setup.pivot - setup.stop;
  if (!(risk > 0)) return null;
  const depth = setup.features.baseDepthPct ?? setup.features.flagDepthPct ?? setup.features.handleDepthPct ?? 12;
  const measured = setup.pivot * (1 + Math.max(depth, 8) / 100);
  const adrTarget = setup.pivot * (1 + (ind.adr20[i] || 4) * 0.08);
  const rr = (Math.max(measured, adrTarget) - setup.pivot) / risk;
  // Capped, because past this point the number stops describing the trade. A
  // ratio of 110:1 — which the inside coil was reporting — never means the
  // target is far away, it means the stop is a fraction of a percent below the
  // entry and will be taken out by the spread. Showing it as the best
  // reward-to-risk on the screen inverts the ranking.
  return round(Math.min(rr, MAX_DISPLAYED_RR), 2);
}

/**
 * Full detail for one symbol: recent bars for charting plus every setup the
 * detectors currently see on it.
 */
export function symbolDetail(symbol, { bars = 260, asOfDay } = {}) {
  const data = loadDataset();
  const s = data.series.get(symbol);
  if (!s) return null;

  const day = asOfDay ?? latestDay(data);
  const i = lastIndexAtOrBefore(s, day);
  if (i < 60) return null;

  const ind = indicatorsFor(data, symbol);
  const regime = getRegime(data);
  const regimeIdx = regime ? lastIndexAtOrBefore(data.bench, day) : -1;
  const regimeScore = regime && regimeIdx >= 0 ? regime.score[regimeIdx] : 50;
  const rsRank = rsRanksAt(data, day).get(symbol) ?? 50;

  const from = Math.max(0, i - bars + 1);
  const candles = [];
  for (let k = from; k <= i; k++) {
    candles.push({
      d: epochDayToISO(s.t[k]),
      o: round(s.o[k], 2),
      h: round(s.h[k], 2),
      l: round(s.l[k], 2),
      c: round(s.c[k], 2),
      v: s.v[k],
      ma10: round(ind.ma10[k], 2),
      ma20: round(ind.ma20[k], 2),
      ma50: round(ind.ma50[k], 2),
      ma200: round(ind.ma200[k], 2),
      rs: round(ind.rsLine?.[k], 2),
    });
  }

  const regimeLabel = regime && regimeIdx >= 0 ? regime.label[regimeIdx] : 'NEUTRAL';
  const setups = detectAll(s, ind, i).map((setup) => {
    const scored = scoreSetup({ s, ind, i, setup, rsRank, regimeScore });
    const modelRow = { setup: setup.type, state: setup.state, regime: regimeLabel, features: scored.features };
    const { stars, source, expectedR } = starsFor(scored.total, setup.type, modelRow);
    return {
      ...setup,
      stars,
      starSource: source,
      expectedR: expectedR ?? null,
      why: source === 'model' ? explainStars(modelRow) : [],
      score: round(scored.total, 1),
      parts: Object.fromEntries(Object.entries(scored.parts).map(([k, v]) => [k, round(v, 1)])),
      features: scored.features,
      hist: starStats(stars, setup.type),
    };
  });

  const nameOf = new Map(cachedUniverse().map((u) => [u.symbol, u.name]));

  return {
    symbol,
    name: nameOf.get(symbol) ?? symbol,
    asOf: epochDayToISO(s.t[i]),
    candles,
    setups,
    rsRank,
    stats: {
      price: round(s.c[i], 2),
      adr: round(ind.adr20[i], 2),
      atrPct: round(ind.atrPct14[i], 2),
      rsi: round(ind.rsi14[i], 1),
      adx: round(ind.adx14[i], 1),
      dollarVol: Math.round(ind.dollarVol[i] ?? 0),
      distHighPct: round(ind.distHigh[i], 1),
      aboveLowPct: round(ind.aboveLow[i], 1),
      roc21: round(ind.roc21[i], 1),
      roc63: round(ind.roc63[i], 1),
      roc252: round(ind.roc252[i], 1),
      volDryUp: round(ind.volDryUp[i], 2),
      upDownVol: round(ind.upDownVol[i], 2),
    },
  };
}

function emptyResult(message, t0, { error = false } = {}) {
  return {
    rows: [],
    asOf: null,
    asOfDay: null,
    regime: null,
    counts: { examined: 0, withSetup: 0, filtered: 0 },
    byState: {},
    byType: {},
    calibrated: false,
    universeSize: 0,
    benchmark: null,
    message,
    // true when the scan failed rather than found nothing — the UI shows this
    // as an error instead of as an empty result with a suggestion.
    error,
    elapsedMs: Date.now() - t0,
  };
}
