/**
 * Scanner — the main screen.
 *
 * Reads the local store and lists rated setups, grouped by how close each one
 * is to actually triggering: breaking out today, coiled right under the pivot,
 * or still building. That ordering is the point of the app — a watchlist of
 * things about to move is more useful than a list of things that already did.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Shell from '../components/Shell';
import SymbolPanel from '../components/SymbolPanel';
import {
  Rating, StatePill, SetupPill, RegimePill, Progress, Empty, TrendCount, DataFlags,
} from '../components/bits';
import { api, fmt, useBridge, onProgress, SETUP_LABEL } from '../ui/api';
import {
  NumField,
  TextField,
  SelectField,
  Segmented,
  StarPicker,
  SearchIcon,
  compactNumber,
  parseCompact,
} from '../components/controls';
import { loadPrefs, savePrefs, putScan, getScan, lastScan, initPrefs, storeStamp } from '../ui/prefs';

import { ALL_SETUPS, ALL_STATES, defaultFilters } from '../core/filters.js';
import { RATING_LABEL, RISK_ALLOCATION, riskBudget } from '../core/ratings';

const DEFAULTS = defaultFilters();

const COLUMNS = [
  { key: 'symbol', label: 'Symbol', left: true },
  { key: 'setup', label: 'Setup', left: true, sort: false },
  { key: 'state', label: 'State', left: true, sort: false },
  { key: 'stars', label: 'Rating' },
  { key: 'trendTemplate', label: 'Trend' },
  { key: 'price', label: 'Price' },
  { key: 'changePct', label: 'Chg' },
  { key: 'pivot', label: 'Trigger' },
  { key: 'distToPivotPct', label: 'To trigger' },
  { key: 'stop', label: 'Stop' },
  { key: 'riskPct', label: 'Risk' },
  { key: 'tradeRisk', label: 'Max risk', sort: false },
  { key: 'shares', label: 'Size', sort: false },
  { key: 'rr', label: 'R:R' },
  { key: 'rsRank', label: 'RS' },
  { key: 'adr', label: 'ADR' },
  { key: 'dollarVol', label: '$ Vol' },
  { key: 'distHighPct', label: 'vs High' },
];

export default function ScannerPage() {
  const [filters, setFilters] = useState(DEFAULTS);
  const [status, setStatus] = useState(null);
  // The scorecard allocates shares of this; 0 means the user has not set one,
  // and the table then shows the percentage instead of a currency figure.
  const dailyStop = status?.settings?.dailyStop ?? 0;
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState(null);
  const [sort, setSort] = useState({ key: null, dir: 'desc' });
  const [query, setQuery] = useState('');
  const [restored, setRestored] = useState(false);
  const bridge = useBridge();

  // Which scan the visible result belongs to. Two scans can be in flight — a
  // filter control commits and rescans without waiting for the Run button's
  // disabled state — and whichever finished last used to win regardless of
  // which was asked for last, leaving the table showing results for filters
  // that were no longer selected.
  const scanSeq = useRef(0);

  useEffect(() => onProgress((payload) => setProgress(payload)), []);

  useEffect(() => {
    if (bridge !== true) return;
    api.status().then(setStatus).catch((e) => setError(e.message));
  }, [bridge]);

  /**
   * Run a scan. `overrides` carries the filter change that triggered it, since
   * a control commits and re-scans in the same tick and the state update has
   * not landed in this closure yet.
   */
  const scan = useCallback(
    async (overrides) => {
      const active = { ...filters, ...(overrides ?? {}) };
      const seq = ++scanSeq.current;
      setBusy(true);
      setError(null);
      setProgress(null);
      try {
        const res = await api.scan(active);
        // A slower earlier scan must not overwrite a newer one.
        if (seq !== scanSeq.current) return;
        setResult(res);
        const fresh = await api.status().catch(() => null);
        if (fresh) setStatus(fresh);
        putScan(active, res, storeStamp(fresh ?? status));
      } catch (e) {
        if (seq === scanSeq.current) setError(e.message);
      } finally {
        if (seq === scanSeq.current) {
          setBusy(false);
          setProgress(null);
        }
      }
    },
    [filters, status],
  );

  // Restore saved filters before anything is scanned, so the first run uses the
  // user's settings rather than the defaults. Reading storage here rather than
  // in the initial state keeps the first render identical to the exported HTML.
  useEffect(() => {
    let alive = true;
    // Preferences now live on disk behind the bridge, so hydration is async.
    initPrefs().then(() => {
      if (!alive) return;
      const saved = loadPrefs('scanner', DEFAULTS);
      setFilters(saved);
      setSort(loadPrefs('scannerSort', { key: null, dir: 'desc' }));
      // Only reuse a cached result if it belongs to the store as it stands
      // now. Before this the page would repaint pre-sync rows and then skip
      // its own automatic rescan, so a sync could replace every bar and the
      // screen would never notice.
      const stamp = storeStamp(status);
      const prior = getScan(saved, stamp) ?? lastScan(stamp);
      if (prior) setResult(prior);
      setRestored(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  // Persist whenever the filters or the sort column settle.
  useEffect(() => {
    if (restored) savePrefs('scanner', filters);
  }, [filters, restored]);

  useEffect(() => {
    if (restored) savePrefs('scannerSort', sort);
  }, [sort, restored]);

  // Auto-run once the store is known to hold data — but only after the saved
  // filters are in place, and only when no cached result already answers them.
  useEffect(() => {
    if (!restored || busy || result) return;
    if (!(status?.store?.symbols > 0)) return;
    scan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, restored]);

  const set = (patch) => setFilters((f) => ({ ...f, ...patch }));

  const rows = useMemo(() => {
    let r = result?.rows ?? [];
    if (query.trim()) {
      const q = query.trim().toUpperCase();
      r = r.filter((x) => x.symbol.includes(q) || (x.name ?? '').toUpperCase().includes(q));
    }
    if (sort.key) {
      const dir = sort.dir === 'asc' ? 1 : -1;
      r = [...r].sort((a, b) => {
        const av = a[sort.key];
        const bv = b[sort.key];
        if (typeof av === 'string') return av.localeCompare(bv) * dir;
        return ((av ?? 0) - (bv ?? 0)) * dir;
      });
    }
    return r;
  }, [result, sort, query]);

  const noData = status && status.store.symbols === 0;

  return (
    <Shell
      title="Scanner"
      right={
        <>
          {result?.regime && <RegimePill regime={result.regime} />}
          <button className="btn primary" onClick={() => scan()} disabled={busy || bridge === false}>
            {busy ? <><span className="spin" /> Scanning</> : 'Run scan'}
          </button>
        </>
      }
    >
      {error && <div className="banner err">{error}</div>}

      {result?.error && result?.message && (
        <div className="banner err">
          {result.message}
          {' '}This is a failure to read the store, not an empty store — if a sync is running, wait for it to finish
          and scan again.
        </div>
      )}

      {noData && (
        <Empty title="No market data yet">
          The scanner reads from a local store of daily bars, so the first step is a one-time download. Open{' '}
          <b>Data</b> and run a sync — a few thousand symbols with three years of history takes a minute or two, and
          every scan after that is instant.
        </Empty>
      )}

      {!noData && (
        <>
          <FilterBar filters={filters} set={set} onScan={scan} query={query} setQuery={setQuery} />

          {busy && <Progress progress={progress} label="Scanning local store…" />}

          {result && !busy && (
            <>
              <div className="summary">
                <span>
                  <b className="mono">{rows.length}</b> setups
                </span>
                <Dot />
                <span className="muted2">
                  {result.counts.examined.toLocaleString()} symbols examined · {result.counts.withSetup} with a
                  pattern
                </span>
                <Dot />
                <span className="muted2">as of {result.asOf}</span>
                <Dot />
                <span className="muted2">{result.elapsedMs} ms</span>
                {result.regime && (
                  <>
                    <Dot />
                    <span className="muted2">{result.regime.summary}</span>
                  </>
                )}
                <span className="right">
                  <button className="btn" onClick={() => exportCSV(rows, dailyStop)} disabled={!rows.length}>
                    Export CSV
                  </button>
                </span>
              </div>

              {result.error && (
                <div className="banner err">
                  {result.message} Nothing below is a result — the scan could not read the store, which is not
                  the same as the store being empty. If a sync is running, wait for it to finish and scan again.
                </div>
              )}

              {result.counts.adjSuspect > 0 && (
                <div className="banner err">
                  {result.counts.adjSuspect === 1 ? 'One row sits' : `${result.counts.adjSuspect} rows sit`} on a
                  price series the store believes the provider adjusted inconsistently with itself — a stale split
                  factor leaves a step that reads as a textbook breakout and never happened. Re-sync those symbols
                  from the <b>Data</b> screen before acting on them.
                </div>
              )}

              {result.counts.unknownBasis > 0 && (
                <div className="banner warn">
                  {result.counts.unknownBasis} of {rows.length} rows come from series whose adjustment basis was
                  never recorded, so it is not known whether their history is split- and dividend-adjusted. The
                  shapes are only as good as that. Re-syncing rewrites them with the basis stamped in.
                </div>
              )}

              {result.mixedDates && (
                <div className="banner warn">
                  Rows come from more than one session:{' '}
                  {Object.entries(result.dateSpread ?? {})
                    .map(([d, n]) => `${n} on ${d}`)
                    .join(', ')}
                  . Symbols behind the newest bar did not sync — run a sync on the <b>Data</b> screen before
                  treating the older rows as current.
                </div>
              )}

              {result.counts.unmeasured > 0 && (
                <div className="banner warn">
                  {result.counts.unmeasured} row{result.counts.unmeasured === 1 ? '' : 's'} show{' '}
                  <b>no data</b> instead of a rating: the calibration has no historical trades for that setup or
                  state, so no expectancy can be claimed for them.
                </div>
              )}

              {Object.keys(result.detectorErrors ?? {}).length > 0 && (
                <div className="banner err">
                  Some detectors failed during this scan and produced no setups:{' '}
                  {Object.entries(result.detectorErrors)
                    .map(([id, n]) => `${SETUP_LABEL[id] ?? id} (${n})`)
                    .join(', ')}
                  . These results are incomplete.
                </div>
              )}

              {rows.length === 0 ? (
                result.error ? (
                  <Empty title="The scan could not run">{result.message}</Empty>
                ) : (
                  <Empty title="Nothing matched">
                    No setup passed these filters. Loosen the rating floor, add setup types, or include the{' '}
                    <b>Building</b> state to see patterns that are still forming.
                  </Empty>
                )
              ) : (
                <div className="tablecard card">
                  <div className="scroll">
                    <table className="grid">
                      <thead>
                        <tr>
                          {COLUMNS.map((c) => (
                            <th
                              key={c.key}
                              className={c.left ? 'left' : ''}
                              style={{ cursor: c.sort === false ? 'default' : 'pointer' }}
                              title={
                                c.sort === false
                                  ? undefined
                                  : sort.key === c.key && sort.dir === 'asc'
                                    ? 'Click to go back to breaking out first'
                                    : 'Click to sort'
                              }
                              onClick={() =>
                                c.sort !== false &&
                                setSort((s) => {
                                  if (s.key !== c.key) return { key: c.key, dir: 'desc' };
                                  if (s.dir === 'desc') return { key: c.key, dir: 'asc' };
                                  // A third click drops the column sort entirely and
                                  // hands the table back to the scanner's own order:
                                  // breaking out, then imminent, then building. Without
                                  // it there is no way back once any header is clicked,
                                  // and that order is the reason to look at this screen.
                                  return { key: null, dir: 'desc' };
                                })
                              }
                            >
                              {c.label}
                              {sort.key === c.key && <span className="arr">{sort.dir === 'asc' ? '↑' : '↓'}</span>}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r, i) => {
                          const sz = sizing(r, dailyStop);
                          return (
                          <tr key={`${r.symbol}-${r.setup}-${i}`} onClick={() => setSelected(r)}>
                            <td className="left">
                              <span className="sym">{r.symbol}</span>
                              <DataFlags row={r} />
                              <span className="co">{r.name}</span>
                            </td>
                            <td className="left">
                              <SetupPill setup={r.setup} also={r.alsoSetups} />
                            </td>
                            <td className="left">
                              <StatePill state={r.state} />
                            </td>
                            <td>
                              <Rating n={r.stars} source={r.starSource} expectedR={r.expectedR} />
                            </td>
                            <td>
                              <TrendCount row={r} />
                            </td>
                            <td className="mono">{fmt.money(r.price)}</td>
                            <td className={`mono ${r.changePct > 0 ? 'pos' : r.changePct < 0 ? 'neg' : ''}`}>
                              {fmt.pct(r.changePct)}
                            </td>
                            <td className="mono amber">{fmt.money(r.pivot)}</td>
                            <td className={`mono ${r.distToPivotPct <= 0 ? 'pos' : ''}`}>
                              {fmt.pct(r.distToPivotPct)}
                            </td>
                            <td className="mono neg">{fmt.money(r.stop)}</td>
                            <td className="mono">{fmt.plain(r.riskPct)}%</td>
                            <td className="mono" title={sz.why}>{sz.riskLabel}</td>
                            <td className="mono" title={sz.why}>{sz.sizeLabel}</td>
                            <td className="mono">{r.rr ?? '—'}</td>
                            <td className={`mono ${r.rsRank >= 85 ? 'pos' : r.rsRank < 50 ? 'muted' : ''}`}>
                              {r.rsRank}
                            </td>
                            <td className={`mono ${r.adr >= 5 ? 'amber' : ''}`}>{fmt.plain(r.adr)}%</td>
                            <td className="mono muted">{fmt.vol(r.dollarVol)}</td>
                            <td className="mono muted">{fmt.pct(r.distHighPct, 0)}</td>
                          </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </>
      )}

      {selected && (
        <SymbolPanel symbol={selected.symbol} row={selected} onClose={() => setSelected(null)} />
      )}

      <style jsx>{`
        .summary {
          display: flex;
          align-items: center;
          gap: 9px;
          font-size: 0.78rem;
          margin-bottom: 12px;
          flex-wrap: wrap;
        }
        .right {
          margin-left: auto;
        }
        .tablecard {
          overflow: hidden;
        }
        /* The one scrollbar the app draws.
           Everything else here scrolls on a wheel, so hiding the bar costs
           nothing. A wheel does not scroll sideways: with the bar hidden, a
           table wider than the window simply ended, and the columns past the
           edge were unreachable without knowing to hold shift. Vertical stays
           hidden, so this is a horizontal bar under the rows and not a seam
           down the side of the card. */
        .scroll {
          overflow-x: auto;
          max-height: calc(100vh - 300px);
          overflow-y: auto;
          scrollbar-width: auto;
        }
        .scroll::-webkit-scrollbar {
          display: block;
          width: 0;
          height: 9px;
        }
        .scroll::-webkit-scrollbar:vertical {
          display: none;
          width: 0;
        }
        .scroll::-webkit-scrollbar-track {
          background: transparent;
        }
        .scroll::-webkit-scrollbar-thumb {
          background: var(--b2);
          border-radius: 6px;
        }
        .scroll:hover::-webkit-scrollbar-thumb {
          background: var(--fg-3);
        }
        .arr {
          margin-left: 4px;
          color: var(--accent);
        }
        tbody tr {
          cursor: pointer;
        }
        .sym {
          font-family: var(--font-mono);
          font-weight: 700;
          letter-spacing: 0.02em;
        }
        .co {
          display: block;
          font-size: 0.72rem;
          color: var(--fg-2);
          max-width: 190px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
      `}</style>
    </Shell>
  );
}

function Dot() {
  return <span style={{ color: 'var(--b2)' }}>·</span>;
}

function FilterBar({ filters, set, onScan, query, setQuery }) {
  const [open, setOpen] = useState(false);

  // Numeric fields report on commit (blur, Enter, or a stepper click), so a
  // filter change re-scans once with a finished value instead of firing on the
  // way from "150" to "1500000".
  const commit = (patch) => {
    set(patch);
    onScan(patch);
  };

  return (
    <div className="bar card">
      <div className="row">
        <TextField
          label="Search"
          value={query}
          onChange={setQuery}
          placeholder="ticker or name"
          width={172}
          icon={<SearchIcon />}
        />

        <Divider />

        <StarPicker label="Min rating" value={filters.minStars} onChange={(v) => commit({ minStars: v })} />

        <NumField
          label="Min RS"
          value={filters.minRS}
          onCommit={(v) => commit({ minRS: v })}
          min={0}
          max={99}
          step={5}
          width={88}
          hint="Relative strength rank across the whole universe, 1-99"
        />
        <NumField
          label="Min ADR"
          value={filters.minADR}
          onCommit={(v) => commit({ minADR: v })}
          min={0}
          max={40}
          step={0.5}
          suffix="%"
          width={94}
          hint="Average daily range — the strongest single edge found in testing"
        />
        <NumField
          label="Min $ vol"
          value={filters.minDollarVolume}
          onCommit={(v) => commit({ minDollarVolume: v })}
          min={0}
          step={500000}
          prefix="$"
          width={106}
          format={compactNumber}
          parse={parseCompact}
          hint="Accepts shorthand: 1.5M, 750K"
        />
        <NumField
          label="Max risk"
          value={filters.maxRiskPct}
          onCommit={(v) => commit({ maxRiskPct: v })}
          min={1}
          max={30}
          step={1}
          suffix="%"
          width={92}
          hint="Reject setups whose stop sits further than this below the trigger"
        />

        <Divider />

        <Segmented
          label="Stage"
          multi
          value={filters.states}
          onChange={(v) => commit({ states: v })}
          options={ALL_STATES.map((s) => STAGE_OPTION[s])}
        />

        <button className={`more ${open ? 'on' : ''}`} onClick={() => setOpen((o) => !o)}>
          <span className={`caret ${open ? 'up' : ''}`}>
            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M6 9l6 6 6-6" />
            </svg>
          </span>
          {open ? 'Less' : 'More'}
        </button>
      </div>

      {open && (
        <div className="row adv">
          <Segmented
            label="Setups"
            multi
            value={filters.setups}
            onChange={(v) => commit({ setups: v })}
            options={ALL_SETUPS.map((x) => ({ value: x, label: SETUP_LABEL[x] }))}
          />

          <Divider />

          <SelectField
            label="Exchange"
            value={filters.exchange}
            onChange={(v) => commit({ exchange: v })}
            width={144}
            options={[
              { value: 'all', label: 'All exchanges' },
              { value: 'nasdaq', label: 'Nasdaq' },
              { value: 'nyse', label: 'NYSE' },
              { value: 'amex', label: 'NYSE American' },
            ]}
          />

          <NumField label="Price min" value={filters.minPrice} onCommit={(v) => commit({ minPrice: v })} min={0} prefix="$" width={92} />
          <NumField
            label="Price max"
            value={filters.maxPrice}
            onCommit={(v) => commit({ maxPrice: v })}
            min={0}
            prefix="$"
            width={92}
            placeholder="any"
          />

          <Toggle
            label="Trend template"
            checked={filters.requireTrendTemplate}
            onChange={(v) => commit({ requireTrendTemplate: v })}
            hint="Require all eight of Minervini's trend conditions"
          />
        </div>
      )}

      <style jsx>{`
        .bar {
          padding: 14px 16px 15px;
          margin-bottom: 14px;
          background: linear-gradient(var(--s2), var(--s1));
          border-color: var(--b2);
          box-shadow: var(--sh-2), var(--hairline);
        }
        .row {
          display: flex;
          align-items: flex-end;
          gap: 11px;
          flex-wrap: wrap;
        }
        .adv {
          margin-top: 14px;
          padding-top: 14px;
          border-top: 1px solid var(--b2);
        }
        .more {
          display: flex;
          align-items: center;
          gap: 5px;
          height: 32px;
          padding: 0 12px;
          background: none;
          border: 1px solid transparent;
          border-radius: 7px;
          color: var(--fg-3);
          font-size: 0.76rem;
          font-weight: 500;
          cursor: pointer;
          transition: color 0.14s, background 0.14s, border-color 0.14s;
        }
        .more:hover {
          color: var(--fg);
          background: var(--s2);
          border-color: var(--b1);
        }
        .more.on {
          color: var(--fg);
          background: var(--s3);
          border-color: var(--b1);
        }
        .caret {
          display: flex;
          transition: transform 0.18s;
        }
        .caret.up {
          transform: rotate(180deg);
        }
      `}</style>
    </div>
  );
}

const STAGE_OPTION = {
  TRIGGERED: { value: 'TRIGGERED', label: 'Breaking', tone: 'var(--green)', hint: 'Broke its trigger today' },
  IMMINENT: { value: 'IMMINENT', label: 'Imminent', tone: 'var(--amber)', hint: 'Coiled just under the trigger' },
  FORMING: { value: 'FORMING', label: 'Building', tone: 'var(--accent)', hint: 'Structure valid, price still away' },
  EXTENDED: { value: 'EXTENDED', label: 'Extended', tone: 'var(--fg-2)', hint: 'Already ran past the trigger' },
};

/** Hairline between groups of controls, aligned to the input row. */
function Divider() {
  return (
    <span className="d">
      <style jsx>{`
        .d {
          width: 1px;
          height: 22px;
          margin: 0 3px 5px;
          background: var(--b1);
          flex-shrink: 0;
        }
      `}</style>
    </span>
  );
}

function Toggle({ label, checked, onChange, hint }) {
  return (
    <div className="f" title={hint}>
      <span className="lbl">{label}</span>
      <button
        type="button"
        className={`sw ${checked ? 'on' : ''}`}
        onClick={() => onChange(!checked)}
        role="switch"
        aria-checked={checked}
      >
        <span className="knob" />
        <span className="txt">{checked ? 'All 8' : 'Off'}</span>
      </button>
      <style jsx>{`
        .f {
          display: flex;
          flex-direction: column;
          gap: 5px;
        }
        .lbl {
          font-size: 0.65rem;
          font-weight: 700;
          letter-spacing: 0.09em;
          text-transform: uppercase;
          color: var(--fg-3);
          white-space: nowrap;
        }
        .sw {
          display: flex;
          align-items: center;
          gap: 8px;
          height: 32px;
          padding: 0 12px 0 6px;
          background: var(--s2);
          border: 1px solid var(--b1);
          border-radius: 7px;
          cursor: pointer;
          transition: border-color 0.14s;
        }
        .sw:hover {
          border-color: var(--b2);
        }
        .knob {
          position: relative;
          width: 26px;
          height: 15px;
          border-radius: 99px;
          background: var(--s4);
          transition: background 0.16s;
          flex-shrink: 0;
        }
        .knob::after {
          content: '';
          position: absolute;
          top: 2px;
          left: 2px;
          width: 11px;
          height: 11px;
          border-radius: 50%;
          background: var(--fg-3);
          transition: transform 0.16s, background 0.16s;
        }
        .sw.on .knob {
          background: var(--accent-dim);
        }
        .sw.on .knob::after {
          transform: translateX(11px);
          background: var(--accent);
        }
        .txt {
          font-size: 0.74rem;
          color: var(--fg-3);
        }
        .sw.on .txt {
          color: var(--fg-2);
        }
      `}</style>
    </div>
  );
}

/**
 * What the scorecard allows on this row, and how many shares that buys.
 *
 * The grade is an allowance, not a target: A+ may spend 60% of the day's stop
 * on one entry and C may spend 2%, so the same chart is a different position
 * depending on which band it landed in. Sizing off the trigger rather than the
 * last price is deliberate — the entry is the trigger, and sizing off a price
 * the trade has not paid yet quietly buys more shares than the stop allows.
 *
 * With no daily stop set there is nothing to take a percentage of, so the cell
 * says so rather than inventing a figure.
 */
function sizing(row, dailyStop) {
  const share = RISK_ALLOCATION[row.stars];
  if (!share) {
    return { riskLabel: '—', sizeLabel: '—', why: 'Ungraded, so the scorecard allocates nothing.' };
  }
  const pct = `${Math.round(share.trade * 100)}% of the daily stop`;
  if (!(dailyStop > 0)) {
    return {
      riskLabel: `${Math.round(share.trade * 100)}%`,
      sizeLabel: '—',
      why: `${RATING_LABEL[row.stars]} allows ${pct} per trade. Set a daily stop on the Data screen to turn that into a position size.`,
    };
  }
  const budget = riskBudget(row.stars, dailyStop);
  const perShare = row.pivot - row.stop;
  const shares = perShare > 0 ? Math.floor(budget.trade / perShare) : null;
  return {
    riskLabel: `$${fmt.int(budget.trade)}`,
    sizeLabel: shares > 0 ? fmt.int(shares) : '—',
    why:
      `${RATING_LABEL[row.stars]}: up to $${fmt.int(budget.trade)} per trade (${pct}), ` +
      `$${fmt.int(budget.setup)} on ${row.symbol} across the whole day. ` +
      (shares > 0
        ? `At ${fmt.money(row.pivot)} with a ${fmt.money(row.stop)} stop that is ${fmt.int(shares)} shares.`
        : 'The stop is not below the trigger, so no size can be derived.'),
  };
}

function exportCSV(rows, dailyStop) {
  const head = [
    'Symbol', 'Name', 'Setup', 'AlsoSetups', 'State', 'Rating', 'Score', 'Trend', 'Price', 'Chg%',
    'Trigger', 'ToTrigger%', 'Stop', 'Risk%', 'MaxTradeRisk', 'Shares', 'RR', 'Target3R', 'RS', 'ADR%', 'DollarVol', 'VsHigh%',
    'PriceBasis', 'BarLagDays', 'Notes',
  ];
  const body = rows.map((r) =>
    [
      r.symbol,
      `"${(r.name ?? '').replace(/"/g, '""')}"`,
      r.setup,
      `"${(r.alsoSetups ?? []).join('; ')}"`,
      r.state,
      RATING_LABEL[r.stars] ?? '',
      r.score,
      `${r.trendTemplate}/${r.features?.trendTemplateSize ?? 8}`,
      r.price,
      r.changePct,
      r.pivot,
      r.distToPivotPct,
      r.stop,
      r.riskPct,
      sizing(r, dailyStop).riskLabel.replace(/[$,]/g, ''),
      sizing(r, dailyStop).sizeLabel.replace(/[,]/g, ''),
      r.rr ?? '',
      r.target3R,
      r.rsRank,
      r.adr,
      Math.round(r.dollarVol),
      r.distHighPct,
      r.adjSuspect ? 'SUSPECT' : (r.adjBasis ?? ''),
      r.barLagDays ?? 0,
      `"${(r.notes ?? []).join('; ').replace(/"/g, '""')}"`,
    ].join(','),
  );
  const blob = new Blob([[head.join(','), ...body].join('\n')], { type: 'text/csv' });
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(blob),
    download: `setups_${new Date().toISOString().slice(0, 10)}.csv`,
  });
  a.click();
  URL.revokeObjectURL(a.href);
}
