/**
 * Detail drawer for one symbol: chart with the setup's pivot and stop drawn on
 * it, the trade plan those two numbers imply, and — when a calibrated model is
 * in force — the factors that actually moved its star rating.
 */

import { useEffect, useState } from 'react';
import Chart from './Chart';
import { Stars, StatePill, SetupPill, Stat } from './bits';
import { api, fmt, tradingViewUrl, SETUP_LABEL } from '../ui/api';

export default function SymbolPanel({ symbol, row, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [active, setActive] = useState(0);

  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    setActive(0);
    if (!symbol) return undefined;
    api
      .detail(symbol, 280)
      .then((d) => live && (d ? setData(d) : setError('No local history for this symbol.')))
      .catch((e) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [symbol]);

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose?.();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!symbol) return null;

  // Prefer the setup the user clicked; fall back to the best one detected.
  const setups = data?.setups ?? [];
  const idx = Math.min(active, Math.max(0, setups.length - 1));
  const chosen =
    setups.find((s) => row && s.type === row.setup) && active === 0
      ? setups.find((s) => s.type === row.setup)
      : setups[idx];

  const overlays = chosen ? { pivot: chosen.pivot, stop: chosen.stop } : {};
  const risk = chosen ? chosen.pivot - chosen.stop : 0;

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="panel">
        <header>
          <div className="ttl">
            <h2>{symbol}</h2>
            <span className="co">{data?.name ?? row?.name ?? ''}</span>
          </div>
          <div className="acts">
            <button className="btn" onClick={() => api.openExternal(tradingViewUrl(symbol, row?.exchange))}>
              TradingView ↗
            </button>
            <button className="btn" onClick={onClose} title="Close (Esc)">
              ✕
            </button>
          </div>
        </header>

        {error && <div className="banner err">{error}</div>}
        {!data && !error && (
          <div className="loading">
            <span className="spin" /> Loading history…
          </div>
        )}

        {data && (
          <>
            <div className="stats">
              <Stat label="Price" value={fmt.money(data.stats.price)} />
              <Stat label="RS rank" value={data.rsRank} tone={data.rsRank >= 85 ? 'pos' : undefined} />
              <Stat label="ADR" value={`${fmt.plain(data.stats.adr)}%`} />
              <Stat label="vs 52w high" value={fmt.pct(data.stats.distHighPct)} />
              <Stat label="$ volume" value={fmt.vol(data.stats.dollarVol)} />
              <Stat label="3m return" value={fmt.pct(data.stats.roc63, 0)} tone={data.stats.roc63 > 0 ? 'pos' : 'neg'} />
            </div>

            <div className="chart card">
              <Chart candles={data.candles} overlays={overlays} height={368} />
            </div>

            {setups.length > 1 && (
              <div className="tabs">
                {setups.map((s, i) => (
                  <button
                    key={s.type}
                    className={`tab ${chosen === s ? 'on' : ''}`}
                    onClick={() => setActive(i)}
                  >
                    {SETUP_LABEL[s.type] ?? s.type}
                  </button>
                ))}
              </div>
            )}

            {chosen ? (
              <section className="setup card">
                <div className="shead">
                  <SetupPill setup={chosen.type} />
                  <StatePill state={chosen.state} />
                  <Stars n={chosen.stars} source={chosen.starSource} expectedR={chosen.expectedR} size={15} />
                  <span className="score mono">score {chosen.score}</span>
                </div>

                <p className="notes">{chosen.notes?.join(' · ')}</p>

                <div className="plan">
                  <Plan label="Buy stop" value={fmt.money(chosen.pivot)} note="trigger" tone="accent" />
                  <Plan label="Stop loss" value={fmt.money(chosen.stop)} note={`${fmt.plain(chosen.riskPct)}% risk`} tone="neg" />
                  <Plan label="Target 2R" value={fmt.money(chosen.pivot + risk * 2)} note="partial" />
                  <Plan label="Target 3R" value={fmt.money(chosen.pivot + risk * 3)} note="scale out" tone="pos" />
                  <Plan
                    label="Distance"
                    value={fmt.pct(chosen.distToPivotPct)}
                    note={chosen.distToPivotPct <= 0 ? 'above trigger' : 'to trigger'}
                  />
                  <Plan
                    label="Size for 1% risk"
                    value={`${Math.floor((10000 * 0.01) / Math.max(risk, 0.01)).toLocaleString()} sh`}
                    note="per $10k equity"
                  />
                </div>

                {chosen.hist && chosen.hist.trades > 0 && (
                  <div className="hist">
                    <b>{chosen.stars}★ historically</b>: {chosen.hist.trades} trades ·{' '}
                    {chosen.hist.winRate}% win · {fmt.r(chosen.hist.expectancyR)} per trade · PF{' '}
                    {chosen.hist.profitFactor}
                    <span className="fine"> — measured out of sample on the last backtest.</span>
                  </div>
                )}

                {chosen.why?.length > 0 && (
                  <div className="why">
                    <div className="wl">What moved the rating</div>
                    {chosen.why.map((w) => (
                      <div key={w.factor} className="wrow">
                        <span className="wf">{w.factor}</span>
                        <span className="wb mono">{w.bucket}</span>
                        <span className={`wc mono ${w.contributionR > 0 ? 'pos' : 'neg'}`}>
                          {w.contributionR > 0 ? '+' : ''}
                          {w.contributionR.toFixed(3)}R
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            ) : (
              <div className="banner info">No setup detected on this symbol right now.</div>
            )}
          </>
        )}
      </aside>

      <style jsx>{`
        .scrim {
          position: fixed;
          inset: 0;
          background: rgba(0, 0, 0, 0.5);
          z-index: 200;
          animation: fade 0.15s;
        }
        @keyframes fade {
          from {
            opacity: 0;
          }
        }
        .panel {
          position: fixed;
          top: 0;
          right: 0;
          bottom: 0;
          width: min(760px, 92vw);
          background: var(--bg);
          border-left: 1px solid var(--b1);
          z-index: 201;
          overflow-y: auto;
          padding: 16px 20px 40px;
          animation: slide 0.18s ease-out;
        }
        @keyframes slide {
          from {
            transform: translateX(24px);
            opacity: 0.4;
          }
        }
        header {
          display: flex;
          align-items: flex-start;
          gap: 12px;
          margin-bottom: 14px;
          /* The drawer runs to the top of the window, and the OS paints its
             minimise/maximise/close buttons over that strip no matter what this
             page does. Reserve the same width the app header does, or the
             drawer's own buttons end up underneath them. */
          padding-right: var(--wc-right, 0px);
        }
        .ttl h2 {
          font-size: 1.3rem;
          font-weight: 660;
          letter-spacing: -0.02em;
        }
        .co {
          font-size: 0.78rem;
          color: var(--fg-2);
        }
        .acts {
          margin-left: auto;
          display: flex;
          gap: 6px;
        }
        .loading {
          display: flex;
          align-items: center;
          gap: 9px;
          padding: 40px;
          color: var(--fg-2);
          font-size: 0.84rem;
        }
        .stats {
          display: grid;
          grid-template-columns: repeat(6, 1fr);
          gap: 12px;
          margin-bottom: 14px;
        }
        .chart {
          /* The plot draws its own margins, so the card only supplies the
             hairline and a little breathing room under the legend. */
          padding: 2px 2px 6px;
          margin-bottom: 14px;
          background: var(--s1);
          overflow: hidden;
        }
        .tabs {
          display: flex;
          gap: 4px;
          margin-bottom: 10px;
          flex-wrap: wrap;
        }
        .tab {
          padding: 4px 10px;
          background: var(--s2);
          border: 1px solid var(--b1);
          border-radius: var(--radius);
          font-size: 0.74rem;
          color: var(--fg-3);
          cursor: pointer;
        }
        .tab.on {
          background: var(--s4);
          color: var(--fg);
          border-color: var(--b2);
        }
        .setup {
          padding: 14px 16px;
        }
        .shead {
          display: flex;
          align-items: center;
          gap: 9px;
          flex-wrap: wrap;
          margin-bottom: 8px;
        }
        .score {
          font-size: 0.72rem;
          color: var(--fg-3);
          margin-left: auto;
        }
        .notes {
          font-size: 0.8rem;
          color: var(--fg-2);
          margin-bottom: 14px;
        }
        .plan {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 12px;
          padding: 12px;
          background: var(--s2);
          border-radius: var(--radius);
        }
        .hist {
          margin-top: 12px;
          padding: 9px 12px;
          background: var(--accent-dim);
          border: 1px solid var(--accent-border);
          border-radius: var(--radius);
          font-size: 0.76rem;
          color: var(--fg-2);
        }
        .hist b {
          color: var(--fg);
        }
        .fine {
          color: var(--fg-3);
        }
        .why {
          margin-top: 12px;
        }
        .wl {
          font-size: 0.6rem;
          font-weight: 700;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          color: var(--fg-3);
          margin-bottom: 6px;
        }
        .wrow {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 4px 0;
          border-bottom: 1px solid var(--b1);
          font-size: 0.76rem;
        }
        .wf {
          min-width: 110px;
          color: var(--fg-2);
        }
        .wb {
          color: var(--fg-3);
          font-size: 0.72rem;
        }
        .wc {
          margin-left: auto;
          font-weight: 600;
        }
      `}</style>
    </>
  );
}

function Plan({ label, value, note, tone }) {
  const color = tone === 'pos' ? 'var(--green)' : tone === 'neg' ? 'var(--red)' : tone === 'accent' ? 'var(--accent)' : 'var(--fg)';
  return (
    <div>
      <div style={{ fontSize: '0.6rem', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--fg-3)', fontWeight: 700 }}>
        {label}
      </div>
      <div className="mono" style={{ fontSize: '0.98rem', fontWeight: 600, color }}>
        {value}
      </div>
      <div style={{ fontSize: '0.66rem', color: 'var(--fg-3)' }}>{note}</div>
    </div>
  );
}
