/**
 * The rating scale, as names and nothing else.
 *
 * A leaf module on purpose: scoring.js reaches for node:fs to read the
 * calibration file, so the renderer cannot import it, and the labels are needed
 * on both sides. Nothing here imports anything.
 *
 * Two bands, and that is a measurement rather than a preference. Walked forward
 * across 2017-2026 — every factor fitted on the past and graded on the year
 * after, 97,110 backtested trades — no ranking resolved five levels: the best
 * single factor reached 1.6 standard errors across years against a bar of 2,
 * and a five-band scale pooled to 0.013R between top and bottom at 0.9 SE. A
 * two-way split does hold: 0.062R against 0.021R, positive in six years of
 * eight, 4.1 SE.
 *
 * Both bands are positive. This orders a watchlist; it does not sort winners
 * from losers, and the labels are chosen so as not to suggest it does.
 */

export const RATING_BANDS = 2;

export const RATING_LABEL = { 2: 'Preferred', 1: 'Standard' };
