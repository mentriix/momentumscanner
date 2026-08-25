/**
 * Edge explorer.
 *
 * Answers "what actually separated the winners from the losers?" by testing
 * hundreds of conditions against the trade log, and — just as importantly —
 * shows which of those survived on a holdout the search never touched. The
 * holdout column is the one to read; a big lift with a weak holdout is noise
 * wearing a convincing costume.
 */

import { useEffect, useState } from 'react';
import Shell from '../components/Shell';
import { Empty, Progress, Stat } from '../components/bits';
import { api, fmt, useBridge } from '../ui/api';

export default function EdgePage() {
  const [runs, setRuns] = useState([]);
  const [name, setName] = useState('');
  const [minSample, setMinSample] = useState(40);
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const bridge = useBridge();

  useEffect(() => {
    if (bridge !== true) return;
    api
      .listBacktests()
      .then((r) => {
        setRuns(r);
        if (r.length) setName(r[0].name);
      })
      .catch(() => {});
  }, [bridge]);

  async function mine() {
    setBusy(true);
    setError(null);
    try {
      setRes(await api.edge({ name: name || undefined, minSample }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell
      title="Edge"
      right={
        <button className="btn primary" onClick={mine} disabled={busy || !runs.length}>
          {busy ? <><span className="spin" /> Mining</> : 'Find edges'}
        </button>
      }
    >
      {error && <div className="banner err">{error}</div>}

      {!runs.length ? (
        <Empty title="No backtest to mine">
          The edge explorer works on a saved trade log. Run a backtest first, then come back here.
        </Empty>
      ) : (
        <>
          <div className="bar card">
            <div className="field">
              <label>Backtest run</label>
              <select value={name} onChange={(e) => setName(e.target.value)} style={{ minWidth: 180 }}>
                {runs.map((r) => (
                  <option key={r.name} value={r.name}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Min trades / condition</label>
              <input type="number" min="15" step="5" value={minSample} onChange={(e) => setMinSample(+e.target.value)} style={{ width: 84 }} />
            </div>
            <button className="btn primary" onClick={mine} disabled={busy}>
              Find edges
            </button>
          </div>

          {busy && <Progress label="Testing conditions against the trade log…" />}

          {res?.error && <div className="banner warn">{res.error}</div>}

          {res && !res.error && (
            <>
              <div className="card pad">
                <div className="v">
                  <Stat label="Baseline expectancy" value={fmt.r(res.baseline.expectancyR)} sub={`${fmt.int(res.baseline.trades)} training trades`} />
                  <Stat label="Baseline win rate" value={`${res.baseline.winRate}%`} />
                  <Stat label="Conditions tested" value={fmt.int(res.method.conditionsTested)} />
                  <Stat label="Holdout trades" value={fmt.int(res.method.holdoutTrades)} sub="never searched" />
                  <Stat label="Significance bar" value={`|t| > ${res.method.bonferroniT}`} sub="after multiple testing" />
                </div>
                <p className="note">{res.method.note}</p>
              </div>

              <Table
                title="Conditions that helped"
                subtitle="Ranked by t-statistic. Compare the holdout column against the baseline before trusting a row."
                rows={res.singles.filter((r) => r.lift > 0)}
                baseline={res.baseline.expectancyR}
                bonf={res.method.bonferroniT}
              />

              {res.pairs?.length > 0 && (
                <Table
                  title="Interactions"
                  subtitle="Two conditions together. These have the most room to overfit — most of them will not hold up out of sample, and the holdout column will say so."
                  rows={res.pairs}
                  baseline={res.baseline.expectancyR}
                  bonf={res.method.bonferroniT}
                />
              )}

              {res.antiEdges?.length > 0 && (
                <Table
                  title="Conditions to avoid"
                  subtitle="These reliably dragged expectancy down. Filtering them out is usually easier than finding a new edge."
                  rows={res.antiEdges}
                  baseline={res.baseline.expectancyR}
                  bonf={res.method.bonferroniT}
                  negative
                />
              )}
            </>
          )}

          {!res && !busy && (
            <Empty title="Ready to mine">
              Press <b>Find edges</b> to slice the trade log by every factor recorded at signal time and rank what
              actually mattered.
            </Empty>
          )}
        </>
      )}

      <style jsx>{`
        .bar {
          display: flex;
          align-items: flex-end;
          gap: 12px;
          padding: 12px 14px;
          margin-bottom: 14px;
        }
        .pad {
          padding: 14px 16px;
          margin-bottom: 14px;
        }
        .v {
          display: grid;
          grid-template-columns: repeat(5, 1fr);
          gap: 12px;
        }
        .note {
          margin-top: 12px;
          font-size: 0.73rem;
          color: var(--fg-3);
          line-height: 1.65;
        }
      `}</style>
    </Shell>
  );
}

function Table({ title, subtitle, rows, baseline, bonf, negative }) {
  if (!rows?.length) return null;
  return (
    <section className="card">
      <div className="head">
        <div className="t">{title}</div>
        <p>{subtitle}</p>
      </div>
      <div className="scroll">
        <table className="grid">
          <thead>
            <tr>
              <th className="left">Condition</th>
              <th>Trades</th>
              <th>Share</th>
              <th>Win</th>
              <th>Exp R</th>
              <th>Lift</th>
              <th>t</th>
              <th>Holdout R</th>
              <th className="left">Verdict</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const strong = Math.abs(r.tStat) >= bonf;
              const holdR = r.holdout?.expectancyR;
              const holds = Number.isFinite(holdR)
                ? negative
                  ? holdR < baseline
                  : holdR > baseline
                : null;
              return (
                <tr key={r.id}>
                  <td className="left mono cond">{r.label}</td>
                  <td className="mono muted">{r.trades}</td>
                  <td className="mono muted2">{r.sharePct}%</td>
                  <td className="mono">{r.winRate}%</td>
                  <td className={`mono ${r.expectancyR > 0 ? 'pos' : 'neg'}`}>{r.expectancyR}</td>
                  <td className={`mono ${r.lift > 0 ? 'pos' : 'neg'}`}>
                    {r.lift > 0 ? '+' : ''}
                    {r.lift}
                  </td>
                  <td className={`mono ${strong ? 'amber' : 'muted2'}`}>{r.tStat}</td>
                  <td className={`mono ${holds === true ? 'pos' : holds === false ? 'neg' : 'muted2'}`}>
                    {Number.isFinite(holdR) ? holdR : r.holdout?.note ?? '—'}
                  </td>
                  <td className="left">
                    {holds === true && strong && <span className="tag" style={{ color: 'var(--green)', background: 'var(--green-dim)' }}>holds up</span>}
                    {holds === true && !strong && <span className="tag" style={{ color: 'var(--amber)', background: 'var(--amber-dim)' }}>promising</span>}
                    {holds === false && <span className="tag" style={{ color: 'var(--red)', background: 'var(--red-dim)' }}>failed holdout</span>}
                    {holds === null && <span className="muted2" style={{ fontSize: '0.7rem' }}>too few</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <style jsx>{`
        section {
          overflow: hidden;
          margin-bottom: 14px;
        }
        .head {
          padding: 12px 14px;
          border-bottom: 1px solid var(--b1);
        }
        .t {
          font-size: 0.82rem;
          font-weight: 640;
        }
        .head p {
          font-size: 0.72rem;
          color: var(--fg-3);
          margin-top: 3px;
          max-width: 760px;
          line-height: 1.55;
        }
        .scroll {
          overflow-x: auto;
          max-height: 460px;
          overflow-y: auto;
        }
        .cond {
          font-size: 0.74rem;
          max-width: 340px;
          overflow: hidden;
          text-overflow: ellipsis;
        }
      `}</style>
    </section>
  );
}
