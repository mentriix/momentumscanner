/**
 * Data screen — the local store, the provider chain, and the universe filter.
 *
 * This is where the speed comes from, so it says so plainly: history is
 * downloaded once and then extended incrementally, and every scan afterwards
 * reads from disk with no network at all.
 */

import { useEffect, useRef, useState } from 'react';
import Shell from '../components/Shell';
import { Stat, Progress, Empty } from '../components/bits';
import { api, fmt, useBridge, onProgress } from '../ui/api';
import { NumField, compactNumber, parseCompact } from '../components/controls';
import { RATING_LABEL, RISK_ALLOCATION, riskBudget } from '../core/ratings';

/**
 * What share of a scan each grade takes, measured on the walk-forward test the
 * bands were cut from. Shown next to the allowance because the two only make
 * sense together: 80% of the daily stop is a reasonable ceiling for one setup
 * in twelve and a reckless one for a quarter of the table.
 */
const GRADE_SHARE = { 4: '~8%', 3: '~18%', 2: '~46%', 1: '~28%' };

/**
 * What a sync run actually achieved.
 *
 * The old line read "Sync complete: N new, M updated, K already current" no
 * matter what happened, including the run that left 2,403 symbols two sessions
 * behind because every provider had benched itself half-way through. A summary
 * that cannot report a bad outcome is not a summary, it is decoration — the
 * scanner's own stale-rows banner was the only thing telling the user, and it
 * could not say why or what to do.
 */
function syncSummary(r, verb = 'Sync') {
  if (!r) return null;
  const parts = [`${r.created} new`, `${r.updated} updated`, `${r.skipped} already current`];
  if (r.failed) parts.push(`${r.failed} failed`);
  return `${verb} ${r.aborted ? 'stopped early' : 'complete'}: ${parts.join(', ')} — ${r.elapsedSec}s.${calibrationLine(r.calibration)}`;
}

/**
 * What became of the ratings after the sync.
 *
 * The calibration runs inside the sync job and its outcome came back with the
 * result, and the summary dropped it on the floor. So a scale that failed to
 * fit, or fitted and was rejected as unusable, looked exactly like one that
 * worked — the only trace was every grade in the scanner going grey.
 */
function calibrationLine(c) {
  if (c === null || c === undefined) return '';
  if (!c.ok) return ` Ratings not recalibrated: ${c.note}.`;
  const n = typeof c.trades === 'number' ? ` on ${c.trades.toLocaleString('en-US')} trades` : '';
  return c.usable
    ? ` Ratings recalibrated${n}.`
    : ` Ratings recalibrated${n} but the scale did not separate, so grades stay ranking-only: ${c.note}`;
}

/**
 * The job in flight, kept outside the component.
 *
 * A sync takes minutes, and this page is one route in an app with four. Leave
 * for the Scanner and come back and the component has remounted: `busy` is
 * false, the progress card is gone, and when the sync finishes its result
 * resolves a promise nobody is awaiting any more. The store is up to date and
 * the screen never said so — which is what "no me da la info" was.
 *
 * Kept here, a remount finds the job still running, shows it, and gets its
 * outcome. `last` keeps the outcome of the most recent job for the same
 * reason: a message that vanishes on navigation was never read.
 */
let running = null;   // { name, promise, startedAt }
let last = null;      // { message, warning, error }

/** The one thing the user has to act on, or null when the run was clean. */
function syncWarning(r) {
  if (!r || typeof r.behind !== 'number') return null;
  if (r.aborted) return 'Sync was stopped before it finished — run it again to bring the rest of the store up to date.';
  if (!r.behind) return null;
  const who = r.benched?.length ? ` ${r.benched.join(' and ')} stopped answering (rate limit).` : '';
  const sample = r.behindSample?.length ? ` e.g. ${r.behindSample.slice(0, 6).join(', ')}.` : '';
  return `${r.behind} symbols are still behind the last completed session.${who}${sample} Run the sync again in a few minutes.`;
}

export default function DataPage() {
  const [status, setStatus] = useState(null);
  const [settings, setSettings] = useState(null);
  const [health, setHealth] = useState(null);
  const [busy, setBusy] = useState(null);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState(null);
  const [warning, setWarning] = useState(null);
  const [limit, setLimit] = useState(0);
  const [startedAt, setStartedAt] = useState(null);
  const bridge = useBridge();

  useEffect(() => onProgress(setProgress), []);

  // Pick up a job started before this mount, or the outcome of the last one.
  useEffect(() => {
    if (running) {
      setBusy(running.name);
      setStartedAt(running.startedAt);
      running.promise.then(show, show);
    } else if (last) {
      setMessage(last.message);
      setWarning(last.warning);
      setError(last.error);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Put a finished job's outcome on screen and remember it. */
  function show(outcome) {
    last = outcome;
    setMessage(outcome.message);
    setWarning(outcome.warning);
    setError(outcome.error);
    setBusy(null);
    setProgress(null);
    setStartedAt(null);
  }

  const refresh = () =>
    api
      .status()
      .then((s) => {
        setStatus(s);
        setSettings(s.settings);
      })
      .catch((e) => setError(e.message));

  useEffect(() => {
    if (bridge === true) refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge]);

  async function act(name, fn, successMsg) {
    setBusy(name);
    setError(null);
    setMessage(null);
    setWarning(null);
    const startedAt = Date.now();
    setStartedAt(startedAt);
    // The outcome is computed once, here, whoever is mounted when it lands.
    const promise = (async () => {
      try {
        const res = await fn();
        return {
          message: successMsg ? (typeof successMsg === 'function' ? successMsg(res) : successMsg) : null,
          warning: syncWarning(res),
          error: null,
          res,
        };
      } catch (e) {
        return { message: null, warning: null, error: e.message, res: null };
      }
    })();
    running = { name, promise, startedAt };
    const outcome = await promise;
    if (running?.promise === promise) running = null;
    show(outcome);
    await refresh();
    return outcome.res;
  }

  const saveField = (patch) => {
    setSettings((s) => ({ ...s, ...patch }));
    api.saveSettings(patch).catch((e) => setError(e.message));
  };

  const saveKey = (key, value) => {
    setSettings((s) => ({ ...s, apiKeys: { ...s.apiKeys, [key]: value } }));
    api.saveSettings({ apiKeys: { [key]: value } }).catch((e) => setError(e.message));
  };

  if (bridge === false) {
    return (
      <Shell title="Data">
        <Empty title="Engine not attached">Open the desktop app to manage the local data store.</Empty>
      </Shell>
    );
  }

  const st = status?.store;

  return (
    <Shell title="Data">
      {error && <div className="banner err">{error}</div>}
      {warning && <div className="banner warn">{warning}</div>}
      {message && <div className="banner info">{message}</div>}
      {busy && <Progress progress={progress} label="Working…" startedAt={startedAt} />}

      <section className="card pad">
        <div className="shead">
          <div>
            <h3>Local store</h3>
            <p className="sub">
              Daily bars live on disk. The first sync downloads history; later syncs only fetch the bars that are
              new, which is why a full scan takes under a second.
            </p>
          </div>
          <div className="acts">
            <NumField
              label="Limit to top N"
              value={limit}
              onCommit={setLimit}
              min={0}
              step={250}
              width={118}
              placeholder="all"
              hint="Sync only the N most liquid symbols. Leave empty for the whole universe."
            />
            <button
              className="btn primary"
              disabled={Boolean(busy)}
              onClick={() =>
                act(
                  'sync',
                  () => api.sync({ limit: limit || undefined }),
                  (r) => syncSummary(r),
                )
              }
            >
              {busy === 'sync' ? <><span className="spin" /> Syncing</> : 'Sync now'}
            </button>
            <button
              className="btn"
              disabled={Boolean(busy)}
              onClick={() =>
                act(
                  'full',
                  () => api.sync({ full: true, limit: limit || undefined }),
                  (r) => syncSummary(r, 'Full rebuild'),
                )
              }
            >
              Rebuild full history
            </button>
          </div>
        </div>

        {st && (
          <div className="stats">
            <Stat label="Symbols" value={fmt.int(st.symbols)} />
            <Stat label="Bars" value={fmt.int(st.totalBars)} />
            <Stat label="On disk" value={fmt.bytes(st.bytes)} />
            <Stat label="Coverage" value={st.firstDay ? `${daysBetween(st.firstDay, st.lastDay)} d` : '—'} sub={st.lastDay ? `through ${isoOf(st.lastDay)}` : ''} />
            <Stat label="Stale" value={fmt.int(st.staleSymbols)} sub="older than 5 days" tone={st.staleSymbols > 0 ? 'neg' : undefined} />
            <Stat label="Last sync" value={fmt.ago(st.lastSync)} />
          </div>
        )}

        <div className="minor">
          <button className="btn" onClick={() => api.openDataDir()}>
            Open data folder
          </button>
          <button
            className="btn"
            disabled={Boolean(busy)}
            onClick={() => act('universe', () => api.refreshUniverse(), (r) => `Symbol directory refreshed: ${r.symbols} listings.`)}
          >
            Refresh symbol list
          </button>
          <button
            className="btn danger"
            disabled={Boolean(busy)}
            onClick={() => act('prune', () => api.prune(), (r) => `Removed ${r.removed} symbols no longer in the universe.`)}
          >
            Prune store
          </button>
        </div>
      </section>

      <section className="card pad">
        <h3>Risk</h3>
        <p className="sub">
          The most the account may lose in one day. Every allowance in the scorecard is a share of it, so
          without this the scanner can show what percentage a grade is worth but not what that is in dollars.
        </p>

        {settings && (
          <div className="row">
            <NumField
              label="Daily stop"
              value={settings.dailyStop}
              onCommit={(v) => saveField({ dailyStop: v })}
              min={0}
              step={50}
              prefix="$"
              width={120}
              placeholder="not set"
              hint="Typically 1-2% of total capital. Leave empty to see grades without position sizes."
            />
          </div>
        )}

        <div className="scorecard">
          <table>
            <thead>
              <tr>
                <th>Grade</th>
                <th>Share of table</th>
                <th>Setup risk (max)</th>
                <th>Trade risk (max)</th>
                {settings?.dailyStop > 0 && <th>Per trade</th>}
              </tr>
            </thead>
            <tbody>
              {[4, 3, 2, 1].map((g) => (
                <tr key={g}>
                  <td className={`grade g${g}`}>{RATING_LABEL[g]}</td>
                  <td className="muted">{GRADE_SHARE[g]}</td>
                  <td>{Math.round(RISK_ALLOCATION[g].setup * 100)}%</td>
                  <td>
                    {g === 4
                      ? `${Math.round(RISK_ALLOCATION[g].trade * 100)}-${Math.round(RISK_ALLOCATION[g].tradeMax * 100)}%`
                      : `${Math.round(RISK_ALLOCATION[g].trade * 100)}%`}
                  </td>
                  {settings?.dailyStop > 0 && (
                    <td className="mono">${fmt.int(riskBudget(g, settings.dailyStop).trade)}</td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="sub">
            Setup risk is the most a symbol may cost across the whole day; trade risk is the most any single
            entry in it may risk. Grades are cut at the 30th, 75th and 92nd percentile of the ranking, which
            is where four bands separate out of sample — see the calibration below.
          </p>
        </div>

      </section>

      <div className="grid2">
        <section className="card pad">
          <h3>Universe filter</h3>
          <p className="sub">Which listings get history downloaded. Tighter filters mean faster syncs.</p>

          {settings && (
            <>
              <div className="row">
                <NumField label="Min price" value={settings.minPrice} onCommit={(v) => saveField({ minPrice: v })} min={0} prefix="$" width={92} />
                <NumField
                  label="Min $ volume"
                  value={settings.minDollarVolume}
                  onCommit={(v) => saveField({ minDollarVolume: v })}
                  min={0}
                  step={500000}
                  prefix="$"
                  width={110}
                  format={compactNumber}
                  parse={parseCompact}
                />
                <NumField
                  label="Min market cap"
                  value={settings.minMarketCap}
                  onCommit={(v) => saveField({ minMarketCap: v })}
                  min={0}
                  step={50000000}
                  prefix="$"
                  width={118}
                  format={compactNumber}
                  parse={parseCompact}
                />
                <NumField label="History" value={settings.historyYears} onCommit={(v) => saveField({ historyYears: v })} min={1} max={15} suffix="yr" width={88} />
              </div>

              <div className="row">
                <div className="chips">
                  {['nasdaq', 'nyse', 'amex'].map((ex) => (
                    <button
                      key={ex}
                      className={`chip ${settings.exchanges.includes(ex) ? 'on' : ''}`}
                      onClick={() =>
                        saveField({
                          exchanges: settings.exchanges.includes(ex)
                            ? settings.exchanges.filter((v) => v !== ex)
                            : [...settings.exchanges, ex],
                        })
                      }
                    >
                      {ex.toUpperCase()}
                    </button>
                  ))}
                </div>
                <div className="field">
                  <label>Benchmark</label>
                  <input value={settings.benchmark} onChange={(e) => saveField({ benchmark: e.target.value.toUpperCase() })} style={{ width: 76 }} />
                </div>
                <NumField label="Concurrency" value={settings.concurrency} onCommit={(v) => saveField({ concurrency: v })} min={2} max={64} step={4} width={92} />
              </div>
            </>
          )}
        </section>

        <section className="card pad">
          <div className="shead">
            <div>
              <h3>Data providers</h3>
              <p className="sub">
                Tried in order; the next one takes over when a source fails. Yahoo and the Nasdaq public API need no
                key. A key unlocks faster paths — Alpaca fetches 150 symbols per request, Polygon returns the whole
                market for a session in one call.
              </p>
            </div>
            <button className="btn" disabled={Boolean(busy)} onClick={() => act('health', async () => setHealth(await api.providerHealth()), null)}>
              {busy === 'health' ? <><span className="spin" /> Testing</> : 'Test all'}
            </button>
          </div>

          {health && (
            <table className="grid" style={{ marginBottom: 12 }}>
              <tbody>
                {health.map((h) => (
                  <tr key={h.id}>
                    <td className="left mono">{h.id}</td>
                    <td className="left muted2" style={{ fontSize: '0.72rem' }}>{h.detail}</td>
                    <td>
                      <span className="tag" style={{ color: h.ok ? 'var(--green)' : 'var(--fg-3)', background: h.ok ? 'var(--green-dim)' : 'var(--s3)' }}>
                        {h.ok ? 'reachable' : 'unavailable'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {settings && (
            <>
              <div className="field" style={{ marginBottom: 10 }}>
                <label>Chain order (comma separated)</label>
                <input
                  value={settings.providers.join(', ')}
                  onChange={(e) => saveField({ providers: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })}
                />
              </div>
              <div className="keys">
                <KeyField label="Alpaca key" name="alpaca" value={settings.apiKeys.alpaca} onSave={(v) => saveKey('alpaca', v)} />
                <KeyField label="Alpaca secret" name="alpacaSecret" value={settings.apiKeys.alpacaSecret} onSave={(v) => saveKey('alpacaSecret', v)} />
                <KeyField label="Polygon key" name="polygon" value={settings.apiKeys.polygon} onSave={(v) => saveKey('polygon', v)} />
                <KeyField label="Tiingo token" name="tiingo" value={settings.apiKeys.tiingo} onSave={(v) => saveKey('tiingo', v)} />
              </div>
              <p className="fine">Keys are stored in plain text in the app's data folder on this machine and are only ever sent to the provider they belong to.</p>
            </>
          )}
        </section>
      </div>

      <section className="card pad">
        <div className="shead">
          <div>
            <h3>Rating calibration</h3>
            <p className="sub">
              {status?.calibration
                ? status.calibration.usingModel
                  ? 'Ratings come from an evidence model fitted on backtested trades and walked forward a year at a time.'
                  : 'Ratings use composite-score bands from the last backtest.'
                : 'No calibration yet — ratings rank on the composite score and are marked uncalibrated everywhere they appear.'}
              {settings?.autoCalibrate !== false
                ? ' Rebuilt automatically at the end of every sync, so the scale always describes the bars you hold.'
                : ' Automatic rebuilding is off, so this scale ages as the store moves on.'}
            </p>
          </div>
          <div className="acts">
            {settings && (
              <button
                className={`chip ${settings.autoCalibrate !== false ? 'on' : ''}`}
                onClick={() => saveField({ autoCalibrate: settings.autoCalibrate === false })}
                title="Re-cut the rating band at the end of every sync"
              >
                Auto after sync
              </button>
            )}
            {status?.calibration && (
              <button className="btn danger" disabled={Boolean(busy)} onClick={() => act('cal', () => api.clearCalibration(), 'Calibration cleared.')}>
                Clear calibration
              </button>
            )}
          </div>
        </div>

        {status?.calibration && (
          <>
            <div className="stats">
              <Stat label="Trades" value={fmt.int(status.calibration.trades)} />
              <Stat label="Created" value={new Date(status.calibration.createdAt).toLocaleDateString()} />
              <Stat label="Source" value={status.calibration.usingModel ? 'evidence model' : 'score bands'} />
              <Stat
                label="Holdout separation"
                value={status.calibration.modelValidation ? `${status.calibration.modelValidation.holdoutSeparation}R` : '—'}
                tone={status.calibration.modelValidation?.holdoutSeparation > 0 ? 'pos' : 'neg'}
              />
              <Stat label="Monotonic" value={status.calibration.monotonic ? 'yes' : 'no'} />
            </div>
            <p className="fine">{status.calibration.modelNote ?? status.calibration.note}</p>
          </>
        )}
      </section>

      <style jsx>{`

         .scorecard {
            margin-top: 14px;
          }
         .scorecard table {
            width: 100%;
            border-collapse: collapse;
            font-size: 0.78rem;
          }
         .scorecard th {
            text-align: right;
            font-size: 0.66rem;
            letter-spacing: 0.06em;
            text-transform: uppercase;
            color: var(--fg-2);
            font-weight: 700;
            padding: 0 0 6px;
            border-bottom: 1px solid var(--b1);
          }
         .scorecard th:first-child,
         .scorecard td:first-child {
            text-align: left;
          }
         .scorecard td {
            text-align: right;
            padding: 6px 0;
            border-bottom: 1px solid var(--b1);
          }
         .scorecard tr:last-child td {
            border-bottom: none;
          }
          /* The same ladder the scanner's grade pill uses, so this table reads
             as its legend rather than as a second, unrelated scale. */
          .grade {
            font-weight: 700;
            letter-spacing: 0.05em;
          }
          .grade.g4 {
            color: var(--star);
          }
          .grade.g3 {
            color: var(--green);
          }
          .grade.g2 {
            color: var(--accent);
          }
          .grade.g1 {
            color: var(--fg-3);
          }
          .muted {
            color: var(--fg-3);
          }
          .mono {
            font-variant-numeric: tabular-nums;
          }
        .pad {
          padding: 14px 16px;
          margin-bottom: 14px;
        }
        .shead {
          display: flex;
          align-items: flex-start;
          gap: 16px;
          margin-bottom: 14px;
        }
        .acts {
          margin-left: auto;
          display: flex;
          align-items: flex-end;
          gap: 8px;
        }
        .shead > :global(.btn) {
          margin-left: auto;
        }
        h3 {
          font-size: 0.86rem;
          font-weight: 640;
        }
        .sub {
          font-size: 0.74rem;
          color: var(--fg-3);
          margin-top: 3px;
          max-width: 620px;
          line-height: 1.6;
        }
        .stats {
          display: grid;
          grid-template-columns: repeat(6, 1fr);
          gap: 14px;
          padding: 12px;
          background: var(--s2);
          border-radius: var(--radius);
        }
        .minor {
          display: flex;
          gap: 8px;
          margin-top: 12px;
        }
        .grid2 {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 14px;
        }
        .row {
          display: flex;
          gap: 10px;
          flex-wrap: wrap;
          align-items: flex-end;
        }
        .row + .row {
          margin-top: 11px;
        }
        .chips {
          display: flex;
          gap: 4px;
        }
        .chip {
          height: 30px;
          padding: 0 11px;
          background: var(--s2);
          border: 1px solid var(--b1);
          border-radius: var(--radius);
          color: var(--fg-3);
          font-size: 0.72rem;
          font-weight: 600;
          cursor: pointer;
        }
        .chip.on {
          background: var(--accent-dim);
          border-color: var(--accent-border);
          color: var(--accent);
        }
        .keys {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 10px;
        }
        .fine {
          margin-top: 10px;
          font-size: 0.7rem;
          color: var(--fg-3);
          line-height: 1.6;
        }
      `}</style>
    </Shell>
  );
}

/** Open eye — the field is currently readable. */
function EyeOpen() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M1.6 12S5.5 5 12 5s10.4 7 10.4 7-3.9 7-10.4 7S1.6 12 1.6 12Z" />
      <circle cx="12" cy="12" r="3.1" />
    </svg>
  );
}

/** Struck-through eye — the field is masked. */
function EyeClosed() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9.9 5.2A9.6 9.6 0 0 1 12 5c6.5 0 10.4 7 10.4 7a17.9 17.9 0 0 1-3.5 4.3M6.2 6.7A17.6 17.6 0 0 0 1.6 12S5.5 19 12 19a9.7 9.7 0 0 0 4-.85" />
      <path d="M9.9 9.9a3.1 3.1 0 0 0 4.3 4.3" />
      <path d="M3 3l18 18" />
    </svg>
  );
}

/**
 * One API credential.
 *
 * The engine never puts key material in the settings payload, so `value`
 * arrives as a row of bullets whenever a key is stored. Unmasking therefore
 * cannot be a local `type` flip — there is nothing behind the bullets to
 * reveal — and the eye asks the engine for that one field before it opens.
 * A key the user has typed in this session is already here and needs no trip.
 */
function KeyField({ label, name, value, onSave }) {
  const [v, setV] = useState(value ?? '');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  // What the engine handed back, so re-masking can restore it and a blur after
  // a reveal does not write the key back over itself.
  const revealed = useRef(null);

  useEffect(() => {
    setV(value ?? '');
    setShow(false);
    revealed.current = null;
  }, [value]);

  const masked = v === value && Boolean(value);

  const toggle = async () => {
    if (show) {
      setShow(false);
      // Put the bullets back rather than leaving the key sitting in the DOM.
      if (revealed.current !== null && v === revealed.current) setV(value ?? '');
      return;
    }
    if (masked && name) {
      setBusy(true);
      try {
        const res = await api.revealKey(name);
        revealed.current = res?.value ?? '';
        setV(revealed.current);
      } catch {
        // Leave the mask in place; the field stays exactly as it was.
      } finally {
        setBusy(false);
      }
    }
    setShow(true);
  };

  const commit = () => {
    if (v === value) return;                 // untouched, still the mask
    if (v === revealed.current) return;      // revealed but not edited
    onSave(v);
  };

  return (
    <div className="field">
      <label>{label}</label>
      <div style={{ display: 'flex', gap: 4 }}>
        <input
          type={show ? 'text' : 'password'}
          value={v}
          placeholder="not set"
          onChange={(e) => setV(e.target.value)}
          onBlur={commit}
          style={{ flex: 1, minWidth: 0 }}
        />
        <button
          type="button"
          className="btn"
          style={{ padding: '0 9px', color: show ? 'var(--fg)' : 'var(--fg-3)' }}
          disabled={busy}
          // Keeps the click from blurring the input first, which would commit
          // the mask as an edit on the way to opening the eye.
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggle}
          title={show ? 'Hide' : 'Show'}
          aria-label={show ? `Hide ${label}` : `Show ${label}`}
          aria-pressed={show}
        >
          {show ? <EyeOpen /> : <EyeClosed />}
        </button>
      </div>
    </div>
  );
}

const isoOf = (day) => new Date(day * 86400000).toISOString().slice(0, 10);
const daysBetween = (a, b) => (Number.isFinite(a) && Number.isFinite(b) ? b - a : 0);
