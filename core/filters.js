/**
 * Scan filter defaults — one definition, four consumers.
 *
 * There used to be four. `DEFAULT_RULES.states` in the backtester, `scan` in
 * DEFAULT_SETTINGS, `DEFAULTS` in pages/index.js and the flag defaults in
 * scripts/cli.js each carried their own numbers, and they disagreed on five
 * filters at once — minStars 1 against 3, minRS 0 against 70, minADR 2 against
 * 3. The UI always sent its full object, so the settings copy was dead code
 * that still looked authoritative, and a CLI scan and an app scan of the same
 * store returned different rows.
 *
 * This module holds no I/O so the renderer can import it directly; config.js
 * layers user overrides on top for the engine side.
 */

export const ALL_SETUPS = [
  'VCP', 'FLAT_BASE', 'CUP_HANDLE', 'HTF', 'EP', 'MA_PULLBACK', 'POCKET_PIVOT', 'INSIDE_COIL',
];

export const ALL_STATES = ['TRIGGERED', 'IMMINENT', 'FORMING', 'EXTENDED'];

/**
 * States a signal may be in to be worth showing or simulating.
 *
 * TRIGGERED is included, and that is a correction rather than a widening. The
 * backtester used to simulate IMMINENT and FORMING only, while the scanner's
 * headline row — "Breaking out" — was TRIGGERED, so the state the user acts on
 * most was the one state with no measured history behind it. Pocket Pivot was
 * worse: its detector marks every setup TRIGGERED, so it produced 0 of 15,628
 * backtested trades while shipping enabled by default.
 *
 * Simulating a triggered signal is honest. The setup is identified on bar i
 * from bar i's close, the buy-stop rests at the pivot, and the fill still
 * happens no earlier than bar i+1 at the worse of the pivot and that bar's
 * open — with the gap guard rejecting it if the open has run away. That is
 * exactly what a trader does when a breakout closes and they buy the next
 * morning.
 *
 * EXTENDED stays out of the default: it means price has already run more than
 * 2.5 ADR past the trigger, which the scoring layer penalises for the same
 * reason.
 */
export const DEFAULT_STATES = ['TRIGGERED', 'IMMINENT', 'FORMING'];

/** Filters shared by the scanner UI, the settings file and the CLI. */
export const DEFAULT_FILTERS = {
  minStars: 1,
  minRS: 0,
  minADR: 2,
  minDollarVolume: 2_000_000,
  minPrice: 3,
  maxPrice: 0,               // 0 = no cap
  maxRiskPct: 12,
  requireTrendTemplate: false,
  exchange: 'all',
  states: [...DEFAULT_STATES],
  setups: [...ALL_SETUPS],
};

/** A fresh copy, so a consumer mutating its filters cannot reach the others. */
export const defaultFilters = () => structuredClone(DEFAULT_FILTERS);
