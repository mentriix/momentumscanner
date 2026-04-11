import Head from 'next/head';
import { useState, useCallback, useEffect, useRef } from 'react';
import FilterPanel from '../components/FilterPanel';
import StockTable from '../components/StockTable';
import LoadingSpinner from '../components/LoadingSpinner';

const TABS = [
  { id: '1M', longLabel: '1 Month',  desc: 'Close / MIN(Low, 22d)',  key: 'tab1M' },
  { id: '3M', longLabel: '3 Months', desc: 'Close / MIN(Low, 56d)',  key: 'tab3M' },
  { id: '6M', longLabel: '6 Months', desc: 'Close / MIN(Low, 126d)', key: 'tab6M' },
];

const DEFAULT_FILTERS = {
  minPrice: '', maxPrice: '',
  minADR: 6, minDollarVolume: 1000000, percentileCutoff: 93,
  requireStage2: false, minRS: '', maxDistFromHigh: '',
};

/* ── Theme hook — persists in localStorage, sets class on <html> ── */
function useTheme() {
  const [dark, setDark] = useState(true);

  useEffect(() => {
    const saved = localStorage.getItem('theme');
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const isDark = saved ? saved === 'dark' : prefersDark;
    setDark(isDark);
    document.documentElement.classList.toggle('light', !isDark);
  }, []);

  const toggle = useCallback(() => {
    setDark(prev => {
      const next = !prev;
      document.documentElement.classList.toggle('light', !next);
      localStorage.setItem('theme', next ? 'dark' : 'light');
      return next;
    });
  }, []);

  return { dark, toggle };
}

export default function Home() {
  const { dark, toggle } = useTheme();
  const [tab, setTab]         = useState('1M');
  const [exchange, setExchange] = useState('nasdaq');

  useEffect(() => {
    document.documentElement.classList.toggle('nyse', exchange === 'nyse');
  }, [exchange]);
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState(null);
  const [data, setData]       = useState(null);
  const [progress, setProgress] = useState({ done: 0, total: 0, status: '', phase: '' });
  const esRef = useRef(null);

  const scan = useCallback((bust = false) => {
    // Close any previous stream
    if (esRef.current) { esRef.current.close(); esRef.current = null; }

    setLoading(true); setError(null);
    setProgress({ done: 0, total: 0, status: '' });

    const params = new URLSearchParams({
      minPrice:         filters.minPrice        ?? '',
      maxPrice:         filters.maxPrice        ?? '',
      minADR:           filters.minADR,
      minDollarVolume:  filters.minDollarVolume,
      percentileCutoff: filters.percentileCutoff,
      requireStage2:    filters.requireStage2   ? 'true' : 'false',
      minRS:            filters.minRS           ?? '',
      maxDistFromHigh:  filters.maxDistFromHigh ?? '',
      exchange,
      bust:             bust.toString(),
    });

    const es = new EventSource(`/api/scan-stream?${params}`);
    esRef.current = es;

    es.addEventListener('status',   e => setProgress(p => ({ ...p, status: JSON.parse(e.data).message })));
    es.addEventListener('progress', e => {
      const { done, total, phase } = JSON.parse(e.data);
      setProgress(p => ({ ...p, done, total, phase: phase || p.phase }));
    });
    es.addEventListener('result', e => {
      setData(JSON.parse(e.data));
      setLoading(false);
      es.close(); esRef.current = null;
    });
    es.addEventListener('error', e => {
      try { setError(JSON.parse(e.data).message); } catch { setError('Connection error'); }
      setLoading(false);
      es.close(); esRef.current = null;
    });
    es.onerror = () => {
      setError('Connection lost');
      setLoading(false);
      es.close(); esRef.current = null;
    };
  }, [filters, exchange]);

  const activeDef  = TABS.find(t => t.id === tab);
  const activeRows = data?.[activeDef?.key] ?? [];

  return (
    <>
      <Head>
        <title>Momentum Stock Scanner</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="description" content="Nasdaq momentum scanner — TC2000 formulas" />
        <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
      </Head>

      {/* ── Header ─────────────────────────────────────────────────── */}
      <header className="hdr">
        <div className="container hdr-inner">

          {/* Logo */}
          <div className="brand">
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
              <rect width="20" height="20" rx="5" fill="var(--accent)" fillOpacity="0.15"/>
              <path d="M3.5 14.5L7.5 9L11 12.5L16 5.5"
                stroke="var(--accent)" strokeWidth="1.8"
                strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            <span className="brand-name">Momentum Scanner</span>
            <span className="brand-tag">MOMENTUM</span>

            {/* Exchange selector */}
            <div className="exch-wrap">
              <button
                className={`exch-btn ${exchange === 'nasdaq' ? 'active' : ''}`}
                onClick={() => { setExchange('nasdaq'); setData(null); }}
                disabled={loading}
              >NASDAQ</button>
              <button
                className={`exch-btn ${exchange === 'nyse' ? 'active' : ''}`}
                onClick={() => { setExchange('nyse'); setData(null); }}
                disabled={loading}
              >NYSE</button>
            </div>
          </div>

          {/* Right side */}
          <div className="hdr-right">
            {data && (
              <div className="meta">
                <Stat label="scanned"  value={data.totalScanned?.toLocaleString()} />
                <Sep />
                <Stat label="passed"   value={data.afterBaseFilters} />
                <Sep />
                <Stat label={data.fromCache ? 'cached' : 'time'}
                      value={data.fromCache ? '⚡' : `${data.scanDurationSec}s`}
                      accent />
                <button className="re-btn" onClick={() => scan(true)} disabled={loading}>
                  Refresh
                </button>
              </div>
            )}

            {/* Theme toggle */}
            <button className="theme-btn" onClick={toggle} title={dark ? 'Switch to light mode' : 'Switch to dark mode'}>
              {dark
                ? <SunIcon />
                : <MoonIcon />
              }
            </button>
          </div>
        </div>
      </header>

      {/* ── Main ───────────────────────────────────────────────────── */}
      <main className="container body">

        <FilterPanel filters={filters} onChange={setFilters}
                     onScan={() => scan(false)} loading={loading} />


        {error && <div className="err-bar">{error}</div>}

        {loading && <LoadingSpinner status={progress.status} done={progress.done} total={progress.total} phase={progress.phase} />}

        {!loading && data && (
          <>
            {/* Tabs */}
            <div className="tabs">
              {TABS.map(t => {
                const n = data[t.key]?.length ?? 0;
                return (
                  <button key={t.id}
                    className={`tab-btn ${tab === t.id ? 'on' : ''}`}
                    onClick={() => setTab(t.id)}
                  >
                    {t.longLabel} Gainers
                    <span className={`badge ${n ? 'lit' : ''}`}>{n}</span>
                  </button>
                );
              })}
              <span className="formula-pill">
                {activeDef?.desc}
              </span>
            </div>

            <StockTable rows={activeRows} tabLabel={activeDef?.longLabel} exchange={exchange} />
          </>
        )}

        {!loading && !data && !error && (
          <div className="splash">
            <div className="splash-icon">
              <svg width="36" height="36" viewBox="0 0 36 36" fill="none">
                <rect width="36" height="36" rx="10" fill="var(--accent)" fillOpacity="0.12"/>
                <path d="M7 26L13 17L18.5 21.5L26 10"
                  stroke="var(--accent)" strokeWidth="2.2"
                  strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </div>
            <h1>Find Nasdaq Momentum</h1>
            <p>Set your filters and click <strong>Scan Market</strong> to find stocks with strong momentum using TC2000-style formulas.</p>
            <div className="formula-box">
              <FormulaRow label="ADR %" code="100 × ( mean(H/L, 20 days) − 1 )" />
              <FormulaRow label="Growth" code="Close / MIN( Low, N days )" />
              <FormulaRow label="Rank" code="Top 7% by growth percentile" />
            </div>
          </div>
        )}
      </main>

      <footer className="footer">
        <div className="container">
          Data via Yahoo Finance · Educational use only · Not financial advice
        </div>
      </footer>

      <style jsx>{`
        /* ── Header ── */
        .hdr {
          height: var(--hh);
          border-bottom: 1px solid var(--b1);
          display: flex;
          align-items: center;
          position: sticky;
          top: 0;
          z-index: 100;
          background: var(--hdr-bg);
          backdrop-filter: blur(14px);
          -webkit-backdrop-filter: blur(14px);
        }
        .hdr-inner {
          display: flex;
          justify-content: space-between;
          align-items: center;
          width: 100%;
        }
        .brand {
          display: flex;
          align-items: center;
          gap: 9px;
        }
        .brand-name {
          font-size: 0.88rem;
          font-weight: 650;
          letter-spacing: -0.015em;
          color: var(--fg);
        }
        .brand-tag {
          font-size: 0.58rem;
          font-weight: 700;
          letter-spacing: 0.1em;
          color: var(--accent);
          background: var(--accent-dim);
          border: 1px solid var(--accent-border);
          border-radius: 3px;
          padding: 1px 5px;
        }

        .exch-wrap {
          display: flex;
          align-items: center;
          background: var(--s2);
          border: 1px solid var(--b1);
          border-radius: var(--radius);
          overflow: hidden;
          margin-left: 4px;
        }
        .exch-btn {
          height: 24px;
          padding: 0 10px;
          background: transparent;
          border: none;
          color: var(--fg-3);
          font-size: 0.68rem;
          font-weight: 700;
          font-family: inherit;
          letter-spacing: 0.06em;
          cursor: pointer;
          transition: background 0.15s, color 0.15s;
        }
        .exch-btn:hover:not(:disabled) { color: var(--fg); }
        .exch-btn.active {
          background: var(--accent);
          color: #fff;
        }
        .exch-btn:disabled { opacity: 0.4; cursor: not-allowed; }

        .hdr-right {
          display: flex;
          align-items: center;
          gap: 12px;
        }

        /* Meta stats */
        .meta {
          display: flex;
          align-items: center;
          gap: 8px;
          font-size: 0.72rem;
          color: var(--fg-3);
        }
        .re-btn {
          padding: 3px 10px;
          background: transparent;
          border: 1px solid var(--b1);
          border-radius: 4px;
          color: var(--fg-3);
          font-size: 0.7rem;
          font-family: inherit;
          cursor: pointer;
          transition: all 0.15s;
        }
        .re-btn:hover:not(:disabled) { color: var(--fg); border-color: var(--b2); }
        .re-btn:disabled { opacity: 0.3; cursor: not-allowed; }

        /* Theme toggle */
        .theme-btn {
          width: 32px;
          height: 32px;
          display: flex;
          align-items: center;
          justify-content: center;
          background: var(--s2);
          border: 1px solid var(--b1);
          border-radius: var(--radius);
          cursor: pointer;
          color: var(--fg-2);
          transition: all 0.15s;
          flex-shrink: 0;
        }
        .theme-btn:hover {
          background: var(--s3);
          color: var(--fg);
          border-color: var(--b2);
        }

        /* ── Body ── */
        .body {
          padding-top: 24px;
          padding-bottom: 60px;
          min-height: calc(100vh - var(--hh) - 40px);
        }

        /* ── Error ── */
        .err-bar {
          padding: 10px 14px;
          margin-bottom: 16px;
          background: var(--red-dim);
          border: 1px solid rgba(240,82,79,0.3);
          border-radius: var(--radius);
          color: var(--red);
          font-size: 0.82rem;
        }

        /* ── Tabs ── */
        .tabs {
          display: flex;
          align-items: center;
          gap: 0;
          border-bottom: 1px solid var(--b1);
          margin-bottom: 16px;
        }
        .tab-btn {
          display: flex;
          align-items: center;
          gap: 7px;
          padding: 9px 16px;
          background: transparent;
          border: none;
          border-bottom: 2px solid transparent;
          margin-bottom: -1px;
          color: var(--fg-3);
          font-size: 0.8rem;
          font-weight: 500;
          font-family: inherit;
          cursor: pointer;
          transition: color 0.15s;
          white-space: nowrap;
        }
        .tab-btn:hover { color: var(--fg-2); }
        .tab-btn.on    { color: var(--fg); border-bottom-color: var(--accent); font-weight: 600; }
        .badge {
          font-size: 0.68rem;
          padding: 1px 6px;
          border-radius: 99px;
          background: var(--s3);
          color: var(--fg-3);
          font-family: var(--font-mono);
          font-variant-numeric: tabular-nums;
          transition: all 0.2s;
        }
        .badge.lit {
          background: var(--accent-dim);
          color: var(--accent);
        }
        .formula-pill {
          margin-left: auto;
          font-size: 0.69rem;
          font-family: var(--font-mono);
          color: var(--fg-3);
          padding: 3px 0 3px 12px;
        }

        /* ── Splash ── */
        .splash {
          margin: 80px auto 0;
          max-width: 480px;
          text-align: center;
        }
        .splash-icon { display: inline-flex; margin-bottom: 20px; }
        .splash h1 {
          font-size: 1.3rem;
          font-weight: 650;
          letter-spacing: -0.02em;
          color: var(--fg);
          margin-bottom: 10px;
        }
        .splash p {
          font-size: 0.82rem;
          color: var(--fg-2);
          line-height: 1.75;
          margin-bottom: 28px;
        }
        .splash strong { color: var(--fg); font-weight: 600; }
        .formula-box {
          background: var(--s1);
          border: 1px solid var(--b1);
          border-radius: var(--radius);
          padding: 16px 20px;
          text-align: left;
          display: flex;
          flex-direction: column;
          gap: 12px;
        }

        /* ── Footer ── */
        .footer {
          border-top: 1px solid var(--b1);
          padding: 14px 0;
          text-align: center;
          font-size: 0.68rem;
          color: var(--fg-3);
          letter-spacing: 0.01em;
        }
      `}</style>
    </>
  );
}

/* ── Small helper components ── */

function Stat({ label, value, accent }) {
  return (
    <span style={{ color: accent ? 'var(--accent)' : 'var(--fg-2)', fontWeight: accent ? 600 : 400 }}>
      {value} <span style={{ color: 'var(--fg-3)', fontWeight: 400 }}>{label}</span>
    </span>
  );
}

function Sep() {
  return <span style={{ color: 'var(--b2)', fontSize: '0.6rem' }}>|</span>;
}

function FormulaRow({ label, code }) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
      <span style={{
        fontSize: '0.65rem', fontWeight: 700, textTransform: 'uppercase',
        letterSpacing: '0.07em', color: 'var(--fg-3)', minWidth: 50,
      }}>{label}</span>
      <code style={{
        fontSize: '0.78rem', fontFamily: 'var(--font-mono)', color: 'var(--fg-2)',
      }}>{code}</code>
    </div>
  );
}

function SunIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="4"/>
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
    </svg>
  );
}
