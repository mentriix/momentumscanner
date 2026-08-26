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
              <Chart candles={data.candles} overlays={overlays} height={392} symbol={symbol} />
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

                <div className="planwrap">
                  <div className="plabel">Trade plan</div>
                  <div className="plan">
                    <Plan label="Buy stop" value={fmt.money(chosen.pivot)} note="trigger" tone="accent" big />
                    <Plan label="Stop loss" value={fmt.money(chosen.stop)} note={`${fmt.plain(chosen.riskPct)}% risk`} tone="neg" big />
                    <Plan label="Target 2R" value={fmt.money(chosen.pivot + risk * 2)} note="take partial" />
                    <Plan label="Target 3R" value={fmt.money(chosen.pivot + risk * 3)} note="scale out" tone="pos" />
                    <Plan
                      label="Distance"
                      value={fmt.pct(chosen.distToPivotPct)}
                      note={chosen.distToPivotPct <= 0 ? 'above trigger' : 'to trigger'}
                    />
                    <Plan
                      label="Size · 1% risk"
                      value={`${Math.floor((10000 * 0.01) / Math.max(risk, 0.01)).toLocaleString()} sh`}
                      note="per $10k equity"
                    />
                  </div>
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
          inset: var(--hh) 0 0 0;
          background: rgba(0, 0, 0, 0.55);
          backdrop-filter: blur(1.5px);
          z-index: 200;
          animation: fade 0.22s var(--ease);
        }
        @keyframes fade {
          from {
            opacity: 0;
          }
        }
        .panel {
          position: fixed;
          top: var(--hh);
          right: 0;
          bottom: 0;
          width: min(820px, 94vw);
          background: var(--bg);
          border-left: 1px solid var(--b2);
          box-shadow: var(--sh-3);
          z-index: 201;
          overflow-y: auto;
          overscroll-behavior: contain;
          padding: 0 20px 40px;
          animation: slide 0.26s var(--ease);
        }
        @keyframes slide {
          from {
            transform: translateX(40px);
            opacity: 0;
          }
        }
        /* Sticky so the ticker and the close button stay reachable however far
           down the panel you scroll. */
        header {
          position: sticky;
          top: 0;
          z-index: 2;
          display: flex;
          align-items: flex-start;
          gap: 12px;
          padding: 15px 0 13px;
          margin-bottom: 13px;
          background: linear-gradient(var(--bg) 72%, transparent);
          border-bottom: 1px solid var(--b1);
        }
        .ttl h2 {
          font-size: 1.42rem;
          font-weight: 680;
          letter-spacing: -0.025em;
          line-height: 1.15;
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
          margin-bottom: 12px;
          padding: 11px 14px;
          background: var(--s1);
          border: 1px solid var(--b1);
          border-radius: var(--radius);
        }
        .chart {
          /* The plot draws its own margins, so the card only supplies the
             hairline and a little breathing room under the legend. */
          padding: 2px 2px 6px;
          margin-bottom: 14px;
          overflow: hidden;
          box-shadow: var(--sh-2), var(--hairline);
        }
        .tabs {
          display: flex;
          gap: 4px;
          margin-bottom: 10px;
          flex-wrap: wrap;
        }
        .tab {
          padding: 5px 12px;
          background: var(--s2);
          border: 1px solid var(--b1);
          border-radius: 7px;
          font-size: 0.75rem;
          color: var(--fg-3);
          cursor: pointer;
          transition: background 0.14s, color 0.14s, border-color 0.14s, transform 0.12s var(--ease);
        }
        .tab:hover {
          color: var(--fg-2);
          transform: translateY(-1px);
        }
        .tab.on {
          background: var(--accent-dim);
          color: var(--accent);
          border-color: var(--accent-border);
          font-weight: 600;
        }
        .setup {
          padding: 15px 16px 16px;
          box-shadow: var(--sh-2), var(--hairline);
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
        .planwrap {
          border: 1px solid var(--b1);
          border-radius: var(--radius);
          overflow: hidden;
        }
        .plabel {
          padding: 6px 12px;
          background: var(--s2);
          border-bottom: 1px solid var(--b1);
          font-size: 0.65rem;
          font-weight: 700;
          letter-spacing: 0.09em;
          text-transform: uppercase;
          color: var(--fg-3);
        }
        .plan {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 14px 12px;
          padding: 13px;
          background: var(--s2);
        }
        .hist {
          margin-top: 13px;
          padding: 10px 13px;
          background: var(--accent-dim);
          border: 1px solid var(--accent-border);
          border-left: 3px solid var(--accent);
          border-radius: 7px;
          font-size: 0.76rem;
          color: var(--fg-2);
          line-height: 1.55;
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
          font-size: 0.65rem;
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

function Plan({ label, value, note, tone, big }) {
  const color = tone === 'pos' ? 'var(--green)' : tone === 'neg' ? 'var(--red)' : tone === 'accent' ? 'var(--accent)' : 'var(--fg)';
  return (
    <div className="p">
      <div className="l">{label}</div>
      <div className="v mono" style={{ color, fontSize: big ? '1.14rem' : '0.98rem' }}>
        {value}
      </div>
      <div className="n">{note}</div>
      <style jsx>{`
        .p {
          min-width: 0;
        }
        .l {
          font-size: 0.65rem;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          color: var(--fg-3);
          font-weight: 700;
          margin-bottom: 1px;
        }
        .v {
          font-weight: 650;
          line-height: 1.3;
        }
        .n {
          font-size: 0.68rem;
          color: var(--fg-2);
        }
      `}</style>
    </div>
  );
}
