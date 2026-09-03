import { useEffect, useState } from 'react';
/**
 * Small shared display pieces: ratings, state pills, stat blocks, progress.
 */

import { STATE_LABEL, SETUP_LABEL, STAR_SOURCE_LABEL, isCalibratedSource } from '../ui/api';
import { RATING_LABEL, RISK_ALLOCATION } from '../core/ratings';

/**
 * Setup grade — C, B, A, A+.
 *
 * A labelled pill rather than a row of stars. A glyph scale is a promise of
 * precision in itself: nobody reads three stars out of five as "somewhere in
 * the upper half", which was all the data ever supported. Letters carry the one
 * thing the grade is for — how much of the daily stop this setup may spend, see
 * RISK_ALLOCATION in core/ratings.js — without implying a resolution behind it.
 *
 * Colour is graded rather than binary because the grades are: A+ is loud
 * because it is rare and expensive, A is warm, B is the ordinary middle of the
 * table and C is deliberately quiet. Two shades for four grades would put A
 * next to A+ and lose the boundary that carries most of the sizing.
 *
 * `source` decides the fill. A grade measured against real backtested outcomes
 * is filled; a fixed fallback is outlined and muted, so the two are
 * distinguishable across a whole table without hovering any of it.
 *
 * `n === null` is its own state: the calibration has no observation for this
 * setup at all, which is neither a high grade nor a low one. It is drawn as
 * "no data", because there is nothing to award.
 */
export function Rating({ n, source, expectedR }) {
  const calibrated = isCalibratedSource(source);
  const sourceLabel = STAR_SOURCE_LABEL[source] ?? 'uncalibrated';

  if (n == null) {
    return (
      <span className="none" title={`No historical trades for this setup or state — ${sourceLabel}. The rating is withheld rather than guessed.`}>
        no data
        <style jsx>{`
          .none {
            font-size: 0.7rem;
            letter-spacing: 0.04em;
            color: var(--fg-3);
            border: 1px dashed var(--b2);
            border-radius: 3px;
            padding: 1px 5px;
            white-space: nowrap;
          }
        `}</style>
      </span>
    );
  }

  const share = RISK_ALLOCATION[n];
  const budget = share ? ` Risk up to ${Math.round(share.trade * 100)}% of the daily stop per trade, ${Math.round(share.setup * 100)}% on the symbol all day.` : '';
  const title = calibrated
    ? `${RATING_LABEL[n] ?? n} — ${sourceLabel}${Number.isFinite(expectedR) ? ` (${expectedR > 0 ? '+' : ''}${expectedR.toFixed(3)}R measured)` : ''}.${budget}`
    : `${RATING_LABEL[n] ?? n} — ${sourceLabel}. Ranking only; no measured expectancy behind it.${budget}`;

  return (
    <span className={`pill g${n} ${calibrated ? 'measured' : 'raw'}`} title={title}>
      {RATING_LABEL[n] ?? n}
      <style jsx>{`
        .pill {
          display: inline-block;
          font-size: 0.68rem;
          font-weight: 700;
          letter-spacing: 0.06em;
          text-transform: uppercase;
          border-radius: 4px;
          padding: 2px 7px;
          white-space: nowrap;
          border: 1px solid transparent;
        }
        /* A four-step ladder, hottest at the top. Fill is reserved for A+
           alone: it is one row in twelve and the only grade that may spend most
           of the day's stop, so it has to be findable by colour from across the
           table rather than by reading letters. Everything below it is
           outlined, which keeps a scan of forty rows from turning into a
           patchwork. */
        .g4.measured {
          color: #1b1205;
          background: var(--star);
          border-color: var(--star);
        }
        .g3.measured {
          color: var(--green);
          background: var(--green-dim);
          border-color: var(--green);
        }
        .g2.measured {
          color: var(--accent);
          border-color: var(--accent-border);
        }
        .g1.measured {
          color: var(--fg-3);
          border-color: var(--b2);
        }
        /* Nothing measured stands behind these, so the fill comes off and the
           hue carries the grade on its own. */
        .g4.raw {
          color: var(--star);
          border-color: var(--star);
        }
        .g3.raw {
          color: var(--green);
          border-color: var(--green);
        }
        .g2.raw {
          color: var(--accent);
          border-color: var(--accent-border);
        }
        .g1.raw {
          color: var(--fg-3);
          border-color: var(--b1);
        }
      `}</style>
    </span>
  );
}

const STATE_COLOR = {
  TRIGGERED: ['var(--green)', 'var(--green-dim)'],
  IMMINENT: ['var(--amber)', 'var(--amber-dim)'],
  FORMING: ['var(--accent)', 'var(--accent-dim)'],
  EXTENDED: ['var(--fg-3)', 'var(--s3)'],
};

export function StatePill({ state }) {
  const [fg, bg] = STATE_COLOR[state] ?? STATE_COLOR.FORMING;
  return (
    <span className="tag" style={{ color: fg, background: bg }} title={state}>
      {STATE_LABEL[state] ?? state}
    </span>
  );
}

/**
 * The setup, plus how many other detectors agreed on the same chart.
 *
 * The scanner keeps one row per symbol — three rows for one ticker is one
 * opportunity crowding two others off the screen, not three opportunities — and
 * records the runners-up in `alsoSetups`. That half was computed and never
 * shown, so 20% of what the detectors found disappeared with nothing on screen
 * to say so. Several patterns firing on one chart is corroboration and belongs
 * in front of the user.
 */
export function SetupPill({ setup, also }) {
  const others = (also ?? []).filter((x) => x && x !== setup);
  return (
    <span className="wrap">
      <span className="tag" style={{ color: 'var(--violet)', background: 'rgba(169,123,255,0.13)' }}>
        {SETUP_LABEL[setup] ?? setup}
      </span>
      {others.length > 0 && (
        <span
          className="more"
          title={`Also detected on this chart: ${others.map((x) => SETUP_LABEL[x] ?? x).join(', ')}`}
        >
          +{others.length}
        </span>
      )}
      <style jsx>{`
        .wrap {
          display: inline-flex;
          align-items: center;
          gap: 4px;
        }
        .more {
          font-size: 0.66rem;
          color: var(--violet);
          border: 1px solid rgba(169, 123, 255, 0.35);
          border-radius: 3px;
          padding: 0 3px;
          cursor: help;
        }
      `}</style>
    </span>
  );
}

/**
 * How many of the eight trend-template conditions the row satisfies.
 *
 * The count and its nine flags were computed on every row and rendered
 * nowhere — the template existed only as an on/off filter, so there was no way
 * to see whether a name cleared 9/9 or scraped 5/9, or which condition it
 * missed. On a screen built around that template, that is the number to show.
 */
export function TrendCount({ row }) {
  const n = row?.trendTemplate;
  if (!Number.isFinite(n)) return <span className="mono muted">—</span>;
  const size = row?.features?.trendTemplateSize ?? 8;
  const flags = row?.features?.trendTemplateFlags;
  const failed = flags
    ? Object.entries(flags).filter(([, v]) => !v).map(([k]) => TREND_FLAG_LABEL[k] ?? k)
    : [];
  const title = failed.length
    ? `Fails: ${failed.join(', ')}`
    : `All ${size} trend-template conditions — relative strength is the Min RS filter, not one of these`;

  return (
    <span className={`cnt ${n >= size ? 'full' : n >= size - 2 ? 'near' : ''}`} title={title}>
      {n}/{size}
      <style jsx>{`
        .cnt {
          font-variant-numeric: tabular-nums;
          font-size: 0.76rem;
          color: var(--fg-3);
          cursor: help;
        }
        .near {
          color: var(--fg-2);
        }
        .full {
          color: var(--green);
          font-weight: 600;
        }
      `}</style>
    </span>
  );
}

/**
 * The eight, in the words the UI uses elsewhere. Minervini's ninth condition,
 * relative strength, is the scan's own Min RS control rather than one of these.
 */
const TREND_FLAG_LABEL = {
  aboveMA150: 'price under the 150MA',
  aboveMA200: 'price under the 200MA',
  ma150AboveMA200: '150MA under the 200MA',
  ma200Rising: '200MA not rising',
  ma50AboveBoth: '50MA not above the 150/200',
  aboveMA50: 'price under the 50MA',
  above52wLowBy30: 'less than 30% off the 52w low',
  within25OfHigh: 'more than 25% below the 52w high',
};

/**
 * What the row's prices are standing on.
 *
 * A setup is a claim about a shape, and a shape drawn on a series the provider
 * adjusted inconsistently with itself is a claim about an artefact. The store
 * records both facts — the adjustment basis, and whether the series contains a
 * split-shaped step on ordinary volume — and neither reached the screen. On the
 * live store 47 of 211 rows sat on series of unknown basis, including the top
 * row, and a symbol the validator flags as broken was rated four stars.
 */
export function DataFlags({ row }) {
  const suspect = row?.adjSuspect;
  const unknown = !suspect && row?.adjBasis === 'unknown';
  const stale = row?.barLagDays > 0;
  if (!suspect && !unknown && !stale) return null;

  return (
    <span className="flags">
      {suspect && (
        <b className="f bad" title="This series contains a split-shaped step on ordinary volume — the provider adjusted it inconsistently with itself. Re-sync before trusting the shape.">
          !
        </b>
      )}
      {unknown && (
        <b className="f warn" title="The adjustment basis of this series was never recorded, so it is not known whether the history is split- and dividend-adjusted.">
          ?
        </b>
      )}
      {stale && (
        <b className="f warn" title={`This row's newest bar is ${row.barLagDays} session${row.barLagDays === 1 ? '' : 's'} behind the scan date — the symbol did not sync.`}>
          {row.barLagDays}d
        </b>
      )}
      <style jsx>{`
        .flags {
          display: inline-flex;
          gap: 3px;
          margin-left: 5px;
          vertical-align: middle;
        }
        .f {
          font-size: 0.6rem;
          line-height: 1.5;
          padding: 0 3px;
          border-radius: 3px;
          cursor: help;
        }
        .bad {
          color: var(--red);
          background: var(--red-dim);
        }
        .warn {
          color: var(--amber);
          background: var(--amber-dim);
        }
      `}</style>
    </span>
  );
}

export function RegimePill({ regime }) {
  if (!regime) return null;
  const color =
    regime.label === 'RISK_ON' ? 'var(--green)' : regime.label === 'RISK_OFF' ? 'var(--red)' : 'var(--amber)';
  const bg =
    regime.label === 'RISK_ON' ? 'var(--green-dim)' : regime.label === 'RISK_OFF' ? 'var(--red-dim)' : 'var(--amber-dim)';
  return (
    <span className="tag" style={{ color, background: bg }} title={regime.summary}>
      {regime.label.replace('_', ' ')} {regime.score}
    </span>
  );
}

/** Compact labelled figure. */
export function Stat({ label, value, sub, tone }) {
  const color = tone === 'pos' ? 'var(--green)' : tone === 'neg' ? 'var(--red)' : tone === 'accent' ? 'var(--accent)' : 'var(--fg)';
  return (
    <div className="stat">
      <div className="lbl">{label}</div>
      <div className="val mono" style={{ color }}>
        {value}
      </div>
      {sub && <div className="sub">{sub}</div>}
      <style jsx>{`
        .stat {
          min-width: 0;
        }
        .lbl {
          font-size: 0.65rem;
          font-weight: 700;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          color: var(--fg-3);
          margin-bottom: 2px;
        }
        .val {
          font-size: 1.02rem;
          font-weight: 600;
          line-height: 1.25;
        }
        .sub {
          font-size: 0.68rem;
          color: var(--fg-3);
          margin-top: 1px;
        }
      `}</style>
    </div>
  );
}

/** Progress readout for a running job. */
/** "1:42" for a job that started at `startedAt` (ms), ticking once a second. */
function useElapsed(startedAt) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!startedAt) return undefined;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [startedAt]);
  if (!startedAt) return null;
  const s = Math.max(0, Math.floor((now - startedAt) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function Progress({ progress, label, startedAt }) {
  const pct = progress?.total ? Math.round((progress.done / progress.total) * 100) : null;
  const elapsed = useElapsed(startedAt);
  return (
    <div className="p">
      <div className="row">
        <span className="spin" />
        <span className="msg">{progress?.message ?? label ?? 'Working…'}</span>
        {/* A clock, because a message that does not change for thirty
            seconds reads as a hang, and a clock that does change reads as
            waiting. The phases that stay quiet longest — a rate-limit
            pause, the calibration fits — are exactly the ones where the
            user has nothing else to go on. */}
        {elapsed != null && <span className="clock mono">{elapsed}</span>}
        {pct != null && <span className="pct mono">{pct}%</span>}
      </div>
      {pct != null && (
        <div className="track">
          <div style={{ width: `${pct}%` }} />
        </div>
      )}
      <style jsx>{`
        .p {
          display: flex;
          flex-direction: column;
          gap: 8px;
          padding: 14px 16px;
          background: var(--s1);
          border: 1px solid var(--b1);
          border-radius: var(--radius);
          margin-bottom: 14px;
        }
        .row {
          display: flex;
          align-items: center;
          gap: 10px;
        }
        .msg {
          font-size: 0.82rem;
          color: var(--fg-2);
        }
        .clock {
          margin-left: auto;
          font-size: 0.74rem;
          color: var(--fg-3);
          font-variant-numeric: tabular-nums;
        }
        .clock + .pct {
          margin-left: 10px;
        }
        .pct {
          margin-left: auto;
          font-size: 0.78rem;
          color: var(--accent);
          font-weight: 600;
        }
      `}</style>
    </div>
  );
}

export function Empty({ title, children }) {
  return (
    <div className="e">
      <h3>{title}</h3>
      <p>{children}</p>
      <style jsx>{`
        .e {
          padding: 56px 20px;
          text-align: center;
          max-width: 560px;
          margin: 30px auto;
        }
        h3 {
          font-size: 1.02rem;
          font-weight: 620;
          margin-bottom: 8px;
        }
        p {
          font-size: 0.84rem;
          color: var(--fg-2);
          line-height: 1.7;
        }
      `}</style>
    </div>
  );
}
