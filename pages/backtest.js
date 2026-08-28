/**
 * Backtest lab.
 *
 * Runs the walk-forward simulation, shows the equity curve and the breakdowns
 * that matter (by setup, by star band, by regime, by exit reason), and hosts
 * the Calibrate action that turns those results into the star thresholds the
 * scanner uses.
 */

import { useEffect, useState } from 'react';
import Shell from '../components/Shell';
import { Stat, Progress, Empty, Rating } from '../components/bits';
import { api, fmt, useBridge, onProgress, SETUP_LABEL } from '../ui/api';
import { NumField, Segmented, SelectField, compactNumber, parseCompact } from '../components/controls';

const ALL_SETUPS = ['VCP', 'FLAT_BASE', 'CUP_HANDLE', 'HTF', 'EP', 'MA_PULLBACK', 'POCKET_PIVOT', 'INSIDE_COIL'];

export default function BacktestPage() {
  const [cfg, setCfg] = useState({
    from: isoYearsAgo(3),
    to: '',
    setups: ALL_SETUPS,
    minRS: 0,
    minADR: 0,
    minDollarVolume: 2000000,
    save: 'run',
  });
  const [rules, setRules] = useState({
    riskPerTradePct: 1,
    maxPositions: 10,
    maxNewPerDay: 3,
    breakevenAtR: 1,
    trailMA: 'ma20',
    trailStartR: 1.5,
    partialAtR: 3,
    timeStopDays: 20,
    slippagePct: 0.1,
  });

  const [runs, setRuns] = useState([]);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [calib, setCalib] = useState(null);
  const [calibBusy, setCalibBusy] = useState(false);
  const [status, setStatus] = useState(null);
  const bridge = useBridge();

  useEffect(() => onProgress(setProgress), []);

  useEffect(() => {
    if (bridge !== true) return;
    api.listBacktests().then(setRuns).catch(() => {});
    api.status().then(setStatus).catch(() => {});
  }, [bridge]);

  async function run() {
    setBusy(true);
    setError(null);
    setResult(null);
    setCalib(null);
    try {
      const res = await api.backtest({ ...cfg, to: cfg.to || undefined, rules });
      setResult(res);
      api.listBacktests().then(setRuns).catch(() => {});
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  async function load(name) {
    setBusy(true);
    setError(null);
    try {
      setResult(await api.backtestSummary(name));
      setCalib(null);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function calibrate() {
    if (!result?.name) return;
    setCalibBusy(true);
    setError(null);
    try {
      const res = await api.calibrate({ name: result.name });
      setCalib(res);
      api.status().then(setStatus).catch(() => {});
    } catch (e) {
      setError(e.message);
    } finally {
      setCalibBusy(false);
      setProgress(null);
    }
  }

  const s = result?.stats;
  const noData = status && status.store.symbols === 0;

  return (
    <Shell
      title="Backtest"
      right={
        <button className="btn primary" onClick={run} disabled={busy || bridge === false || noData}>
          {busy ? <><span className="spin" /> Running</> : 'Run backtest'}
        </button>
      }
    >
      {error && <div className="banner err">{error}</div>}

      {noData ? (
        <Empty title="No market data yet">
          A backtest needs local history to walk through. Sync the store from the <b>Data</b> screen first.
        </Empty>
      ) : (
        <>
          <div className="cfg card">
            <div className="row">
              <div className="field">
                <label>From</label>
                <input type="date" value={cfg.from} onChange={(e) => setCfg({ ...cfg, from: e.target.value })} />
              </div>
              <div className="field">
                <label>To</label>
                <input type="date" value={cfg.to} onChange={(e) => setCfg({ ...cfg, to: e.target.value })} />
              </div>
              <NumField label="Min RS" value={cfg.minRS} onCommit={(v) => setCfg({ ...cfg, minRS: v })} min={0} max={99} step={5} width={88} />
              <NumField label="Min ADR" value={cfg.minADR} onCommit={(v) => setCfg({ ...cfg, minADR: v })} min={0} step={0.5} suffix="%" width={94} />
              <NumField
                label="Min $ vol"
                value={cfg.minDollarVolume}
                onCommit={(v) => setCfg({ ...cfg, minDollarVolume: v })}
                min={0}
                step={500000}
                prefix="$"
                width={106}
                format={compactNumber}
                parse={parseCompact}
              />
              <div className="field">
                <label>Save as</label>
                <input value={cfg.save} onChange={(e) => setCfg({ ...cfg, save: e.target.value })} style={{ width: 110 }} />
              </div>
            </div>

            <div className="row">
              <Segmented
                label="Setups"
                multi
                value={cfg.setups}
                onChange={(v) => setCfg({ ...cfg, setups: v })}
                options={ALL_SETUPS.map((x) => ({ value: x, label: SETUP_LABEL[x] }))}
              />
            </div>

            <div className="row rules">
              <span className="rl">Rules</span>
              <Num label="Risk / trade" suffix="%" value={rules.riskPerTradePct} step="0.25" onChange={(v) => setRules({ ...rules, riskPerTradePct: v })} />
              <Num label="Max positions" value={rules.maxPositions} onChange={(v) => setRules({ ...rules, maxPositions: v })} />
              <Num label="New per day" value={rules.maxNewPerDay} onChange={(v) => setRules({ ...rules, maxNewPerDay: v })} />
              <Num label="Breakeven at" suffix="R" value={rules.breakevenAtR} step="0.25" onChange={(v) => setRules({ ...rules, breakevenAtR: v })} />
              <Num label="Partial at" suffix="R" value={rules.partialAtR} step="0.5" onChange={(v) => setRules({ ...rules, partialAtR: v })} />
              <Num label="Trail from" suffix="R" value={rules.trailStartR} step="0.25" onChange={(v) => setRules({ ...rules, trailStartR: v })} />
              <Num label="Time stop" suffix="d" value={rules.timeStopDays} onChange={(v) => setRules({ ...rules, timeStopDays: v })} />
              <Num label="Slippage" suffix="%" value={rules.slippagePct} step="0.05" onChange={(v) => setRules({ ...rules, slippagePct: v })} />
              <SelectField
                label="Trail MA"
                value={rules.trailMA}
                onChange={(v) => setRules({ ...rules, trailMA: v })}
                width={104}
                options={[
                  { value: 'ma10', label: '10 day' },
                  { value: 'ma20', label: '20 day' },
                  { value: 'none', label: 'None' },
                ]}
              />
            </div>

            {runs.length > 0 && (
              <div className="row saved">
                <span className="rl">Saved</span>
                {runs.slice(0, 8).map((r) => (
                  <button key={r.name} className="chip" onClick={() => load(r.name)}>
                    {r.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          {(busy || calibBusy) && <Progress progress={progress} label={calibBusy ? 'Calibrating…' : 'Running walk-forward simulation…'} />}

          {s && !busy && (
            <>
              <div className="head">
                <h2>{result.name}</h2>
                <span className="muted2">
                  {result.meta.from} → {result.meta.to} · {result.meta.symbols} symbols · {result.meta.tradeCount.toLocaleString()} trades ·{' '}
                  {result.meta.elapsedSec}s
                </span>
                <button className="btn primary" onClick={calibrate} disabled={calibBusy}>
                  Calibrate stars from this run
                </button>
              </div>

              <div className="grid4">
                <section className="card pad">
                  <h3>Signal level</h3>
                  <p className="sub">Every trade the rules produced, at a flat 1R of risk. This is the edge test.</p>
                  <div className="stats">
                    <Stat label="Trades" value={fmt.int(s.overall.trades)} />
                    <Stat label="Win rate" value={`${s.overall.winRate}%`} />
                    <Stat label="Expectancy" value={fmt.r(s.overall.expectancyR)} tone={s.overall.expectancyR > 0 ? 'pos' : 'neg'} />
                    <Stat label="Profit factor" value={s.overall.profitFactor} />
                    <Stat label="Avg win" value={`${s.overall.avgWinR}R`} tone="pos" />
                    <Stat label="Avg loss" value={`${s.overall.avgLossR}R`} tone="neg" />
                    <Stat label="Payoff" value={s.overall.payoffRatio} />
                    <Stat
                      label="t-stat"
                      value={s.overall.tStat}
                      sub={Math.abs(s.overall.tStat) > 2 ? 'significant' : 'noise'}
                      tone={Math.abs(s.overall.tStat) > 2 ? 'pos' : undefined}
                    />
                  </div>
                </section>

                <section className="card pad">
                  <h3>Portfolio</h3>
                  <p className="sub">Compounded under the position limits above.</p>
                  <div className="stats">
                    <Stat label="Return" value={`${s.portfolio.totalReturnPct}%`} tone={s.portfolio.totalReturnPct > 0 ? 'pos' : 'neg'} />
                    <Stat label="CAGR" value={`${s.portfolio.cagrPct}%`} />
                    <Stat label="Max DD" value={`${s.portfolio.maxDrawdownPct}%`} tone="neg" />
                    <Stat label="Calmar" value={s.portfolio.calmar} />
                    <Stat label="Sharpe" value={s.portfolio.sharpe} />
                    <Stat label="Taken" value={fmt.int(s.portfolio.tradesTaken)} sub={`${fmt.int(s.portfolio.rejectedSlots)} skipped`} />
                  </div>
                </section>
              </div>

              {result.curve?.length > 1 && (
                <section className="card pad">
                  <h3>Equity curve</h3>
                  <EquityCurve curve={result.curve} />
                </section>
              )}

              <div className="grid2">
                <Breakdown title="By setup" data={s.bySetup} labelMap={SETUP_LABEL} />
                <Breakdown title="By star rating" data={s.byStars} starKeys />
                <Breakdown title="By market regime" data={s.byRegime} />
                <Breakdown title="By exit reason" data={s.byExitReason} />
                <Breakdown title="By year" data={s.byYear} />
                <Breakdown title="By RS rank" data={s.byRsBucket} />
              </div>

              <div className="banner info">{result.meta.survivorshipNote}</div>
            </>
          )}

          {calib && <CalibrationReport calib={calib} />}

          {!s && !busy && (
            <Empty title="No results yet">
              Set a period and press <b>Run backtest</b>. Every setup is detected bar by bar with no forward
              knowledge, a buy-stop is armed at its pivot, and the trade is simulated from the next bar onward.
            </Empty>
          )}
        </>
      )}

      <style jsx>{`
        .cfg {
          padding: 12px 14px;
          margin-bottom: 14px;
        }
        .row {
          display: flex;
          align-items: flex-end;
          gap: 10px;
          flex-wrap: wrap;
        }
        .row + .row {
          margin-top: 11px;
          padding-top: 11px;
          border-top: 1px solid var(--b1);
        }
        .rl {
          font-size: 0.65rem;
          font-weight: 700;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          color: var(--fg-3);
          align-self: center;
          min-width: 44px;
        }
        .chip {
          height: 28px;
          padding: 0 10px;
          background: var(--s2);
          border: 1px solid var(--b1);
          border-radius: var(--radius);
          color: var(--fg-3);
          font-size: 0.73rem;
          cursor: pointer;
        }
        .chip.on {
          background: var(--accent-dim);
          border-color: var(--accent-border);
          color: var(--accent);
          font-weight: 600;
        }
        .head {
          display: flex;
          align-items: center;
          gap: 12px;
          margin-bottom: 14px;
          flex-wrap: wrap;
        }
        .head h2 {
          font-size: 1.05rem;
          font-weight: 640;
        }
        .head :global(.btn) {
          margin-left: auto;
        }
        .grid4 {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 14px;
          margin-bottom: 14px;
        }
        .grid2 {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 14px;
          margin: 14px 0;
        }
        .pad {
          padding: 14px 16px;
        }
        h3 {
          font-size: 0.82rem;
          font-weight: 640;
          margin-bottom: 2px;
        }
        .sub {
          font-size: 0.72rem;
          color: var(--fg-3);
          margin-bottom: 12px;
        }
        .stats {
          display: grid;
          grid-template-columns: repeat(4, 1fr);
          gap: 14px 10px;
        }
        section.card {
          margin-bottom: 0;
        }
      `}</style>
    </Shell>
  );
}

/** Thin wrapper so the rule editor uses the same control as the scanner bar. */
function Num({ label, value, onChange, step = 1, suffix, width = 92 }) {
  return <NumField label={label} value={value} onCommit={onChange} step={Number(step)} suffix={suffix} width={width} />;
}

function Breakdown({ title, data, labelMap, starKeys }) {
  const keys = Object.keys(data ?? {}).sort((a, b) => (data[b]?.trades ?? 0) - (data[a]?.trades ?? 0));
  if (!keys.length) return null;
  return (
    <section className="card">
      <div className="t">{title}</div>
      <table className="grid">
        <thead>
          <tr>
            <th className="left">Group</th>
            <th>n</th>
            <th>Win</th>
            <th>Exp R</th>
            <th>PF</th>
            <th>Avg W</th>
            <th>Avg L</th>
            <th>Bars</th>
          </tr>
        </thead>
        <tbody>
          {keys.map((k) => {
            const a = data[k];
            return (
              <tr key={k}>
                <td className="left">
                  {starKeys ? <Rating n={Number(k)} source="model" /> : labelMap?.[k] ?? k.replace('_', ' ')}
                </td>
                <td className="mono muted">{a.trades}</td>
                <td className="mono">{a.winRate}%</td>
                <td className={`mono ${a.expectancyR > 0 ? 'pos' : 'neg'}`}>{a.expectancyR}</td>
                <td className="mono muted">{a.profitFactor}</td>
                <td className="mono muted2">{a.avgWinR}</td>
                <td className="mono muted2">{a.avgLossR}</td>
                <td className="mono muted2">{a.avgBarsHeld}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <style jsx>{`
        .t {
          padding: 10px 14px;
          font-size: 0.8rem;
          font-weight: 620;
          border-bottom: 1px solid var(--b1);
        }
        section {
          overflow: hidden;
        }
      `}</style>
    </section>
  );
}

function EquityCurve({ curve }) {
  const w = 1000;
  const h = 200;
  const pad = { l: 6, r: 54, t: 10, b: 16 };
  const eq = curve.map((p) => p.equity);
  const lo = Math.min(...eq);
  const hi = Math.max(...eq);
  const span = hi - lo || 1;
  const x = (i) => pad.l + ((w - pad.l - pad.r) * i) / Math.max(1, curve.length - 1);
  const y = (v) => pad.t + (h - pad.t - pad.b) * (1 - (v - lo) / span);
  const pts = curve.map((p, i) => `${x(i).toFixed(1)},${y(p.equity).toFixed(1)}`).join(' ');
  const start = curve[0].equity;
  const zeroY = start >= lo && start <= hi ? y(start) : null;

  return (
    <>
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" style={{ width: '100%', height: h }}>
        {zeroY != null && (
          <line x1={pad.l} x2={w - pad.r} y1={zeroY} y2={zeroY} stroke="var(--b2)" strokeWidth="0.8" strokeDasharray="4 4" />
        )}
        <polyline points={pts} fill="none" stroke="var(--accent)" strokeWidth="1.6" />
        <text x={w - pad.r + 6} y={y(hi) + 4} fontSize="10" fill="var(--fg-3)" fontFamily="var(--font-mono)">
          {Math.round(hi).toLocaleString()}
        </text>
        <text x={w - pad.r + 6} y={y(lo) + 4} fontSize="10" fill="var(--fg-3)" fontFamily="var(--font-mono)">
          {Math.round(lo).toLocaleString()}
        </text>
      </svg>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.68rem', color: 'var(--fg-3)', fontFamily: 'var(--font-mono)' }}>
        <span>{curve[0].date}</span>
        <span>{curve[curve.length - 1].date}</span>
      </div>
    </>
  );
}

function CalibrationReport({ calib }) {
  const m = calib.model;
  const w = calib.weights;
  return (
    <section className="card pad">
      <h3>Calibration</h3>

      <div className={`banner ${m?.ok && m.adopt ? 'info' : 'warn'}`}>{m?.ok ? m.note : m?.reason}</div>

      {m?.ok && (
        <>
          <div className="v">
            <Stat label="Train trades" value={fmt.int(m.validation.trainTrades)} />
            <Stat label="Holdout trades" value={fmt.int(m.validation.holdoutTrades)} />
            <Stat label="CV separation" value={`${m.validation.cvSeparation}R`} />
            <Stat label="Train separation" value={`${m.validation.trainSeparation}R`} />
            <Stat
              label="Holdout separation"
              value={`${m.validation.holdoutSeparation}R`}
              tone={m.validation.holdoutSeparation > 0 ? 'pos' : 'neg'}
              sub="the number that counts"
            />
          </div>

          {m.adopt && (
            <table className="grid" style={{ marginTop: 14 }}>
              <thead>
                <tr>
                  <th className="left">Rating</th>
                  <th>Trades</th>
                  <th>Win rate</th>
                  <th>Expectancy</th>
                  <th>± std err</th>
                  <th>Profit factor</th>
                  <th>Avg hold</th>
                </tr>
              </thead>
              <tbody>
                {Object.keys(m.starStats).map(Number).sort((a, b) => b - a).map((k) => {
                  const a = m.starStats[k];
                  return (
                    <tr key={k}>
                      <td className="left">
                        <Rating n={k} source="model" />
                      </td>
                      <td className="mono muted">{a.trades}</td>
                      <td className="mono">{a.winRate}%</td>
                      <td className={`mono ${a.expectancyR > 0 ? 'pos' : 'neg'}`}>{fmt.r(a.expectancyR)}</td>
                      <td className="mono muted2">±{a.seR}</td>
                      <td className="mono muted">{a.profitFactor}</td>
                      <td className="mono muted2">{a.avgBarsHeld}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          <p className="fine">
            Bands are measured on the holdout — trades the model never saw while being fitted. Signal strength is{' '}
            <b>{m.strength}</b> (quintile trend {m.trend}).
            {m.noisyBands &&
              ' The gaps between individual bands are smaller than their standard errors, so read the rating as a ranking of the whole list, not as a per-band forecast.'}
            {!m.monotonic &&
              !m.noisyBands &&
              ' They are not perfectly monotonic, so treat the rating as a sort order rather than a guarantee.'}
          </p>
        </>
      )}

      {w?.ok && (
        <p className="fine" style={{ marginTop: 10 }}>
          Weight fit: {w.note}
        </p>
      )}

      <style jsx>{`
        .pad {
          padding: 14px 16px;
          margin-top: 14px;
        }
        h3 {
          font-size: 0.82rem;
          font-weight: 640;
          margin-bottom: 10px;
        }
        .v {
          display: grid;
          grid-template-columns: repeat(5, 1fr);
          gap: 12px;
          margin-top: 12px;
        }
        .fine {
          margin-top: 10px;
          font-size: 0.72rem;
          color: var(--fg-3);
          line-height: 1.6;
        }
      `}</style>
    </section>
  );
}

function isoYearsAgo(n) {
  const d = new Date();
  d.setFullYear(d.getFullYear() - n);
  return d.toISOString().slice(0, 10);
}
