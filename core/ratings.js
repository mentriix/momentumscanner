/**
 * The rating scale, as names, risk allocation, and nothing else.
 *
 * A leaf module on purpose: scoring.js reaches for node:fs to read the
 * calibration file, so the renderer cannot import it, and the labels are needed
 * on both sides. Nothing here imports anything.
 *
 * Four grades, and the shape of the split is a measurement rather than a
 * preference. Walked forward across 2017-2026 — every factor fitted on the
 * years before, then used to grade the year after, 108,092 backtested trades —
 * with the boundaries proposed at the 30th, 75th and 92nd percentile of the
 * fitted rank:
 *
 *     C  27.9% of setups   -0.012R
 *     B  45.9%             +0.021R      C -> B  +0.033R at 3.0 SE
 *     A  17.8%             +0.044R      B -> A  +0.023R at 1.9 SE
 *     A+  8.4%             +0.085R      A -> A+ +0.041R at 2.2 SE
 *
 * A+ against C is +0.097R at 3.0 SE and positive in all nine years. Every step
 * of the ladder is positive; the B -> A boundary is the soft one at 1.9 SE and
 * is the first thing to re-check when the population moves.
 *
 * The shape matters as much as the count. Equal quartiles measure worse in the
 * middle (B -> A collapses to 1.2 SE) and cutting A+ any finer destroys it: at
 * the top 5% the A -> A+ step falls to 0.42 SE and reverses in four years of
 * nine. Roughly one setup in twelve is A+, which is also what makes the risk
 * table below spendable — a grade a quarter of the table reaches is not a
 * reason to size up.
 *
 * An earlier version of this file carried two bands, on the finding that no
 * ranking resolved five levels. That still holds: five was never the question.
 * Four bands at these percentiles do resolve, on the same walk-forward test
 * that rejected five.
 *
 * All four grades are close to break-even before costs. This orders a
 * watchlist and sizes risk against it; it does not sort winners from losers.
 */

export const RATING_BANDS = 4;

export const RATING_LABEL = { 4: 'A+', 3: 'A', 2: 'B', 1: 'C' };

/**
 * Where the boundaries sit in the population that reaches the table. Kept here
 * so the calibration proposes its cuts at the same percentiles the fallback
 * uses, and so re-measuring the fallback cuts is a matter of reading these off
 * the current population rather than guessing.
 */
export const RATING_QUANTILES = [0.30, 0.75, 0.92];

/**
 * Risk allocation per grade, as a share of the daily stop.
 *
 * The SMB Capital opportunity scorecard (Jeff Holden, Head of Trader
 * Development). `setup` is the most risk a symbol may cost across the whole
 * day; `trade` is the most any single entry in it may risk. Two numbers rather
 * than one because a grade earns the right to be tried more than once: an A+
 * symbol may be worth 80% of the day's stop in total while no single attempt at
 * it is worth more than 60-80%.
 *
 * Percentages of the daily stop, not of capital. The daily stop is the user's
 * own number — see `dailyStop` in the settings — and is typically 1-2% of total
 * capital.
 */
export const RISK_ALLOCATION = {
  4: { setup: 0.80, trade: 0.60, tradeMax: 0.80 },
  3: { setup: 0.40, trade: 0.30, tradeMax: 0.30 },
  2: { setup: 0.10, trade: 0.10, tradeMax: 0.10 },
  1: { setup: 0.05, trade: 0.02, tradeMax: 0.02 },
};

/**
 * What one setup at this grade may risk, in account currency.
 *
 * The A+ band is the only one the scorecard gives as a range (60-80%). The
 * lower end is returned as the number to size on, because the top of a range is
 * a ceiling for the trade that is working, not the size to open with.
 *
 * @param {number} stars     1-4
 * @param {number} dailyStop the day's maximum loss, in account currency
 * @returns {{setup:number, trade:number, tradeMax:number}|null}
 */
export function riskBudget(stars, dailyStop) {
  const a = RISK_ALLOCATION[stars];
  if (!a || !Number.isFinite(dailyStop) || dailyStop <= 0) return null;
  return {
    setup: dailyStop * a.setup,
    trade: dailyStop * a.trade,
    tradeMax: dailyStop * a.tradeMax,
  };
}
