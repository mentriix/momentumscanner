/**
 * Core scanner — TC2000 / Kris Quillamaggie formulas.
 *
 * Metrics calculated per stock:
 *   ADR%, Growth (1M/3M/6M), DollarVolume, PctChange
 *   MA50, MA150, MA200, Stage2, AboveMA50, DistFrom52wHigh
 *   RS Rating (relative strength vs Nasdaq/QQQ, 0-99)
 */

// ─────────────────────────────────────────────────────────────────────────────
// Basic metrics
// ─────────────────────────────────────────────────────────────────────────────

/** ADR% = 100 × (mean(H/L, 20 days) − 1) */
export function calculateADR(candles, days = 20) {
  if (candles.length < days) return 0;
  const slice = candles.slice(-days);
  const sum   = slice.reduce((a, c) => a + (c.low > 0 ? c.high / c.low : 1), 0);
  return (sum / days - 1) * 100;
}

/** Growth = Close / MIN(Low, N days) */
export function calculateGrowth(candles, lookbackDays) {
  const days   = Math.min(lookbackDays, candles.length);
  const minLow = Math.min(...candles.slice(-days).map(c => c.low));
  if (minLow <= 0) return 1;
  return candles[candles.length - 1].close / minLow;
}

export function calculateDollarVolume(candles) {
  const c = candles[candles.length - 1];
  return c.close * c.volume;
}

export function calculatePctChange(candles) {
  if (candles.length < 2) return 0;
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  return prev.close > 0 ? ((last.close - prev.close) / prev.close) * 100 : 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// Moving averages & trend metrics
// ─────────────────────────────────────────────────────────────────────────────

/** Simple moving average of closing prices over last `period` candles */
function calcMA(candles, period) {
  if (candles.length < period) return null;
  const slice = candles.slice(-period);
  return slice.reduce((s, c) => s + c.close, 0) / period;
}

/**
 * MA Slope — % change of the MA over the last `lookback` trading days.
 * Positive = MA is rising (uptrend signal).
 */
function calcMASlope(candles, period, lookback = 20) {
  if (candles.length < period + lookback) return null;
  const ma_now  = calcMA(candles, period);
  const ma_past = calcMA(candles.slice(0, -lookback), period);
  if (!ma_now || !ma_past || ma_past === 0) return null;
  return ((ma_now - ma_past) / ma_past) * 100;
}

/**
 * Distance from 52-week high (252 trading days).
 * Returns a negative % — e.g. -5 means 5% below the high.
 */
function calcDistFrom52wHigh(candles) {
  const lookback = Math.min(252, candles.length);
  const high52   = Math.max(...candles.slice(-lookback).map(c => c.high));
  const price    = candles[candles.length - 1].close;
  return high52 > 0 ? ((price - high52) / high52) * 100 : 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// Relative Strength vs benchmark (QQQ)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Raw RS = (stock performance over N days) / (benchmark performance over N days)
 *
 * > 1.0 → outperforming
 * < 1.0 → underperforming
 *
 * Uses 63-day window (~3 months) which is the most common RS calculation.
 */
function calcRSRaw(stockCandles, benchCandles, period = 63) {
  if (stockCandles.length < period || benchCandles.length < period) return 1;

  const sEnd   = stockCandles[stockCandles.length - 1].close;
  const sStart = stockCandles[stockCandles.length - period].close;
  const bEnd   = benchCandles[benchCandles.length - 1].close;
  const bStart = benchCandles[benchCandles.length - period].close;

  if (sStart <= 0 || bStart <= 0) return 1;
  return (sEnd / sStart) / (bEnd / bStart);
}

// ─────────────────────────────────────────────────────────────────────────────
// Percentile rank — O(log n) per call via binary search on pre-sorted array
// ─────────────────────────────────────────────────────────────────────────────

/** Sort an array of numbers ascending — call once per metric per scan. */
export function sortedAsc(values) {
  return [...values].sort((a, b) => a - b);
}

/**
 * Percentile rank using binary search on a pre-sorted array.
 * O(log n) vs O(n) for the naive filter approach.
 * "What fraction of values are strictly less than `value`?"
 */
export function percentileRankSorted(sortedValues, value) {
  if (!sortedValues.length) return 0;
  let lo = 0, hi = sortedValues.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedValues[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return (lo / sortedValues.length) * 100;
}

/** Legacy helper kept for external callers — still O(n) but rarely used. */
export function percentileRank(values, value) {
  if (!values.length) return 0;
  return (values.filter(v => v < value).length / values.length) * 100;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main scanner entry point
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Full TC2000 + Quillamaggie pipeline.
 *
 * @param {Array}  stockData   [{ symbol, name, candles }]
 * @param {Array}  benchCandles  QQQ candles for RS calculation
 * @param {object} opts         filter parameters
 */
export function runScanner(stockData, benchCandles = [], opts = {}) {
  const {
    minPrice         = 0,
    maxPrice         = Infinity,
    minADR           = 6,
    minDollarVolume  = 1_000_000,
    percentileCutoff = 93,
    // New Quillamaggie filters
    requireStage2    = false,
    minRS            = 0,
    maxDistFromHigh  = Infinity, // e.g. -30 means must be within 30% of high
  } = opts;

  // ── Step 1: calculate all metrics ──────────────────────────────────────
  const metrics = stockData
    .map(({ symbol, name, candles }) => {
      if (!candles || candles.length < 22) return null;

      const last  = candles[candles.length - 1];
      const price = last.close;

      // MAs
      const ma50  = calcMA(candles, 50);
      const ma150 = calcMA(candles, 150);
      const ma200 = calcMA(candles, 200);

      // Stage 2: price > MA50 > MA150, all moving up
      // Quillamaggie: stock must be in a clear uptrend
      const ma50Slope = calcMASlope(candles, 50, 20);
      const stage2 = !!(
        ma50  && ma150 &&
        price > ma50   &&
        ma50  > ma150  &&
        (ma50Slope === null || ma50Slope > 0) // MA50 trending up
      );

      const aboveMA50      = ma50  ? ((price - ma50)  / ma50)  * 100 : null;
      const distFrom52wHigh = calcDistFrom52wHigh(candles);

      // RS raw vs benchmark
      const rsRaw = calcRSRaw(candles, benchCandles, 63);

      return {
        ticker:      symbol,
        name,
        price,
        volume:      last.volume,
        dollarVolume: calculateDollarVolume(candles),
        pctChange:   calculatePctChange(candles),
        adr:         calculateADR(candles, 20),
        growth1M:    calculateGrowth(candles, 22),
        growth3M:    calculateGrowth(candles, 56),
        growth6M:    calculateGrowth(candles, 126),
        // Trend metrics
        ma50,
        ma150,
        ma200,
        ma50Slope,
        aboveMA50,
        stage2,
        distFrom52wHigh,
        rsRaw,
        rsRating: 0, // filled below after full-universe rank
      };
    })
    .filter(Boolean);

  // ── Step 2: compute RS Rating (0–99) across the full universe ──────────
  // Pre-sort once → O(n log n) total instead of O(n²)
  const sortedRS = sortedAsc(metrics.map(s => s.rsRaw));
  metrics.forEach(s => {
    s.rsRating = Math.round(percentileRankSorted(sortedRS, s.rsRaw));
  });

  // ── Step 3: base filters ───────────────────────────────────────────────
  function passesBase(s) {
    if (s.dollarVolume < minDollarVolume) return false;
    if (s.adr          < minADR)         return false;
    if (s.price        < minPrice)       return false;
    if (s.price        > maxPrice)       return false;
    if (requireStage2  && !s.stage2)     return false;
    if (minRS > 0 && s.rsRating < minRS) return false;
    // maxDistFromHigh is negative (e.g. -30 = within 30% of high)
    if (maxDistFromHigh < 0 && s.distFrom52wHigh < maxDistFromHigh) return false;
    return true;
  }

  const baseFiltered = metrics.filter(passesBase);

  // ── Step 4: build each tab (percentile on full universe) ───────────────
  function buildTab(growthKey) {
    // Pre-sort once per tab → O(n log n) total per tab
    const sortedGrowth = sortedAsc(metrics.map(s => s[growthKey]));

    return metrics
      .map(s => ({
        ...s,
        growthValue: s[growthKey],
        growthPct:   percentileRankSorted(sortedGrowth, s[growthKey]),
      }))
      .filter(s =>
        s.growthPct >= percentileCutoff &&
        passesBase(s)
      )
      .sort((a, b) => b.growthValue - a.growthValue);
  }

  return {
    tab1M:           buildTab('growth1M'),
    tab3M:           buildTab('growth3M'),
    tab6M:           buildTab('growth6M'),
    totalScanned:    metrics.length,
    afterBaseFilters: baseFiltered.length,
  };
}
