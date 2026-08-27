/**
 * Small shared display pieces: stars, state pills, stat blocks, progress.
 */

import { STATE_LABEL, SETUP_LABEL, STAR_SOURCE_LABEL, isCalibratedSource } from '../ui/api';

/**
 * Star rating.
 *
 * `source` decides how it is drawn, and the predicate behind that used to be
 * `source === 'model'` alone — so a rating from real backtest-derived score
 * bands rendered hollow and told the user to go and run the backtest they had
 * already run, while the page banner used a different test and stayed silent.
 * Both now read the same taxonomy.
 *
 * `n === null` is its own state: the calibration has no observations at all for
 * this setup or state, which is neither a high rating nor a low one. It is
 * drawn as a dash rather than as stars, because there is nothing to award.
 */
export function Stars({ n, source, expectedR, size = 13 }) {
  const calibrated = isCalibratedSource(source);
  const label = STAR_SOURCE_LABEL[source] ?? 'uncalibrated';

  if (n == null) {
    return (
      <span className="none" title={`No historical trades for this setup or state — ${label}. The rating is withheld rather than guessed.`}>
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

  const title = calibrated
    ? `${n}/5 — ${label}${Number.isFinite(expectedR) ? ` (${expectedR > 0 ? '+' : ''}${expectedR.toFixed(3)}R modelled)` : ''}`
    : `${n}/5 — ${label}. Run a backtest and calibrate to ground these in measured results.`;

  return (
    <span className="wrap" title={title}>
      {[1, 2, 3, 4, 5].map((k) => (
        <svg key={k} width={size} height={size} viewBox="0 0 24 24" className={k <= n ? 'on' : 'off'}>
          <path
            d="M12 2.5l2.9 6.1 6.6.9-4.8 4.6 1.2 6.6L12 17.6 6.1 20.7l1.2-6.6L2.5 9.5l6.6-.9z"
            fill={k <= n ? 'currentColor' : 'none'}
            stroke="currentColor"
            strokeWidth={k <= n ? 0 : 1.6}
            strokeLinejoin="round"
          />
        </svg>
      ))}
      {!calibrated && <span className="dot" title="Uncalibrated">*</span>}
      <style jsx>{`
        .wrap {
          display: inline-flex;
          align-items: center;
          gap: 1px;
          color: var(--star);
          line-height: 0;
        }
        .off {
          opacity: 0.28;
        }
        .dot {
          margin-left: 3px;
          font-size: 0.7rem;
          color: var(--fg-3);
          line-height: 1;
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

export function SetupPill({ setup }) {
  return (
    <span className="tag" style={{ color: 'var(--violet)', background: 'rgba(169,123,255,0.13)' }}>
      {SETUP_LABEL[setup] ?? setup}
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
export function Progress({ progress, label }) {
  const pct = progress?.total ? Math.round((progress.done / progress.total) * 100) : null;
  return (
    <div className="p">
      <div className="row">
        <span className="spin" />
        <span className="msg">{progress?.message ?? label ?? 'Working…'}</span>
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
