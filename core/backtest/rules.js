/**
 * Trade rules: entry execution, stop management and exits.
 *
 * Modelled on how these setups are actually traded end-of-day: a buy-stop is
 * resting at the pivot, so the fill happens on the bar that trades through it,
 * at the worse of the pivot and that bar's open. Every decision below uses only
 * the bar it is made on.
 */

import { DEFAULT_STATES } from '../filters.js';

export const DEFAULT_RULES = {
  // Execution
  slippagePct: 0.10,       // each way, on top of the fill price
  commissionPct: 0.01,     // each way
  gapGuardPct: 4,          // skip the trade if the open gaps this far past the pivot

  // Risk
  riskPerTradePct: 1.0,    // percent of equity risked at the initial stop
  maxPositions: 10,
  maxNewPerDay: 3,
  maxPositionPct: 25,      // cap any single position at this share of equity

  // Stop management
  breakevenAtR: 1.0,       // move the stop to entry once this many R is reached
  trailMA: 'ma20',         // 'ma10' | 'ma20' | 'none' — exit on a close below it
  trailStartR: 1.5,        // only start MA-trailing once the trade is this far up
  chandelierATR: 0,        // >0 enables an ATR trail from the highest close

  // Profit taking
  partialAtR: 3,           // sell `partialSize` of the position here (0 disables)
  partialSize: 0.5,

  // Time
  timeStopDays: 20,        // if under timeStopMinR by then, get out
  timeStopMinR: 0.5,
  maxHoldDays: 120,

  // Signal filter
  minStars: 1,
  minScore: 0,
  // States a signal may be in on the setup bar. Shared with the scanner — see
  // core/filters.js for why TRIGGERED belongs here and what its absence cost.
  states: [...DEFAULT_STATES],
};

export const EXIT_REASON = {
  STOP: 'stop',
  BREAKEVEN: 'breakeven',
  TRAIL_MA: 'trail_ma',
  TRAIL_ATR: 'trail_atr',
  TIME: 'time',
  MAX_HOLD: 'max_hold',
  END: 'end_of_data',
};

/**
 * Simulate one signal from trigger to exit.
 *
 * @param {object} s      Series
 * @param {object} track  { ma10, ma20, atr14 } aligned to s
 * @param {number} sigIdx bar the setup was identified on (the trigger is live
 *                        from sigIdx+1 onward)
 * @param {object} signal { pivot, stop, ... }
 * @param {object} rules
 * @param {number} maxWaitBars how long the buy-stop stays live
 * @returns {null|object} a Trade, or null if the trigger never fired
 */
export function simulateTrade(s, track, sigIdx, signal, rules, maxWaitBars = 10) {
  const { pivot } = signal;
  const slip = rules.slippagePct / 100;
  const comm = rules.commissionPct / 100;

  // ── Find the trigger bar ────────────────────────────────────────────────
  //
  // The pivot is tested before the stop, so a bar that touched both is treated
  // as triggered rather than void. That ordering is deliberate: voiding would
  // quietly delete a losing trade from the sample, while triggering records it
  // and hands it to the stop logic below, which closes it at -1R. When daily
  // bars cannot say which price came first, the sample must keep the loser.
  let entryIdx = -1;
  for (let k = sigIdx + 1; k <= Math.min(sigIdx + maxWaitBars, s.n - 1); k++) {
    if (s.h[k] >= pivot) {
      entryIdx = k;
      break;
    }
    // The setup is void if price breaks the stop before ever triggering.
    if (s.l[k] <= signal.stop) return null;
  }
  if (entryIdx < 0) return null;

  // Fill at the worse of pivot and open; a large gap through the pivot is a
  // trade a disciplined trader skips rather than chases.
  const open = s.o[entryIdx];
  const rawFill = Math.max(open, pivot);
  if (rules.gapGuardPct > 0 && ((rawFill - pivot) / pivot) * 100 > rules.gapGuardPct) return null;

  const entry = rawFill * (1 + slip + comm);
  let stop = signal.stop;
  const risk = entry - stop;
  if (!(risk > 0)) return null;

  // ── Manage the position ─────────────────────────────────────────────────
  let peakClose = s.c[entryIdx];
  let mfeR = 0;
  let maeR = 0;
  let partialDone = false;
  let realized = 0;      // R already banked from the partial
  let remaining = 1;     // fraction of the position still open
  let movedToBE = false;

  const lastIdx = s.n - 1;
  const maxIdx = Math.min(entryIdx + rules.maxHoldDays, lastIdx);

  for (let k = entryIdx; k <= maxIdx; k++) {
    const high = s.h[k];
    const low = s.l[k];
    const close = s.c[k];
    const held = k - entryIdx;

    // Excursions, measured in R.
    const hiR = (high - entry) / risk;
    const loR = (low - entry) / risk;
    if (hiR > mfeR) mfeR = hiR;
    if (loR < maeR) maeR = loR;

    // 1. Stop — checked first, on every bar including the entry bar.
    //
    // The entry bar used to carry an extra condition, `s.o[k] > stop`, meant to
    // say "we opened above the stop, so the low happened while we held". It had
    // no else branch, so a bar that opened at or below the stop and then rallied
    // through the pivot matched neither case and the position simply ran on. A
    // recorded example: open 88, low 86, high 112, pivot 105, stop 90 — booked
    // +1.70R on a trade whose stop had traded before it ever showed a profit.
    //
    // A daily bar cannot say whether the low came before or after the fill, so
    // the rule is the conservative one and it is the same on every bar: if the
    // stop traded, the position is out.
    if (low <= stop) {
      // Where the exit fills depends on whether we were holding at the open.
      // On a later bar a gap straight through the stop fills at the open, which
      // is worse than the stop and is what actually happens. On the entry bar
      // we were not in the position at the open — price came back up through
      // the pivot to fill us — so the only defensible exit is the stop itself.
      const fill = k === entryIdx ? stop : Math.min(s.o[k], stop);
      return close_(k, fill, movedToBE ? EXIT_REASON.BREAKEVEN : EXIT_REASON.STOP);
    }

    // 2. Partial profit.
    if (!partialDone && rules.partialAtR > 0 && hiR >= rules.partialAtR) {
      const px = entry + risk * rules.partialAtR;
      realized += rules.partialSize * ((px * (1 - slip - comm) - entry) / risk);
      remaining -= rules.partialSize;
      partialDone = true;
      if (remaining <= 0.001) {
        return finish(k, px, EXIT_REASON.TRAIL_MA, realized);
      }
    }

    // 3. Breakeven stop.
    if (!movedToBE && rules.breakevenAtR > 0 && hiR >= rules.breakevenAtR) {
      stop = Math.max(stop, entry);
      movedToBE = true;
    }

    // 4. Trailing stops — evaluated on the close, exit on the close.
    if (close > peakClose) peakClose = close;
    const rNow = (close - entry) / risk;

    if (rules.chandelierATR > 0) {
      const atr = track.atr14[k];
      if (atr > 0) stop = Math.max(stop, peakClose - atr * rules.chandelierATR);
    }

    if (rules.trailMA && rules.trailMA !== 'none' && rNow >= rules.trailStartR) {
      const ma = track[rules.trailMA]?.[k];
      if (ma > 0 && close < ma) {
        return finish(k, close, EXIT_REASON.TRAIL_MA, realized);
      }
    }

    // 5. Time stop.
    if (rules.timeStopDays > 0 && held >= rules.timeStopDays && rNow < rules.timeStopMinR) {
      return finish(k, close, EXIT_REASON.TIME, realized);
    }
  }

  const endIdx = maxIdx;
  return finish(endIdx, s.c[endIdx], endIdx === lastIdx ? EXIT_REASON.END : EXIT_REASON.MAX_HOLD, realized);

  function close_(k, px, reason) {
    return finish(k, px, reason, realized);
  }

  function finish(k, exitPx, reason, banked) {
    const netExit = exitPx * (1 - slip - comm);
    const openR = ((netExit - entry) / risk) * remaining;
    const totalR = banked + openR;

    // Mark-to-market path: R on the close of every bar the position was held,
    // with the final bar carrying the realised figure. The portfolio pass needs
    // this to value open positions — without it an equity curve only moves on
    // exit days, and the drawdown it reports is a closed-trade drawdown that
    // cannot see a portfolio ten positions deep in a decline.
    const pathDays = [];
    const pathR = [];
    for (let j = entryIdx; j <= k; j++) {
      pathDays.push(s.t[j]);
      if (j === k) {
        pathR.push(totalR);
      } else {
        // Unrealised, net of the cost of getting out at that close.
        const mark = s.c[j] * (1 - slip - comm);
        pathR.push(banked + ((mark - entry) / risk) * remaining);
      }
    }

    return {
      symbol: s.symbol,
      entryIdx,
      exitIdx: k,
      entryDay: s.t[entryIdx],
      exitDay: s.t[k],
      barsHeld: k - entryIdx,
      entry,
      exit: netExit,
      stop: signal.stop,
      riskPerShare: risk,
      r: totalR,
      pnlPct: ((netExit - entry) / entry) * 100,
      mfeR,
      maeR,
      pathDays,
      pathR,
      reason,
      partialTaken: partialDone,
      // Still open when the data ran out: the outcome is truncated, not
      // realised. Calibration excludes these so unfinished winners cannot
      // inflate a star band.
      censored: reason === EXIT_REASON.END,
    };
  }
}

/** Rules with any missing field filled from the defaults. */
export function normalizeRules(rules = {}) {
  return { ...DEFAULT_RULES, ...rules };
}
