import { useState, useMemo, memo } from 'react';

const TV = (ticker, exchange = 'nasdaq') =>
  `https://www.tradingview.com/chart/?symbol=${exchange === 'nyse' ? 'NYSE' : 'NASDAQ'}:${ticker}`;

const COLS = [
  { key: 'idx',           label: '#',        align: 'right',  sortable: false, w: '36px'  },
  { key: 'ticker',        label: 'Ticker',   align: 'left',   sortable: true,  w: '76px'  },
  { key: 'name',          label: 'Company',  align: 'left',   sortable: false, w: 'auto'  },
  { key: 'price',         label: 'Price',    align: 'right',  sortable: true,  w: '88px'  },
  { key: 'pctChange',     label: 'Chg %',    align: 'right',  sortable: true,  w: '76px'  },
  { key: 'dollarVolume',  label: '$ Vol',    align: 'right',  sortable: true,  w: '110px' },
  { key: 'adr',           label: 'ADR %',    align: 'right',  sortable: true,  w: '74px'  },
  { key: 'rsRating',      label: 'RS',       align: 'right',  sortable: true,  w: '54px'  },
  { key: 'stage2',        label: 'Stage',    align: 'center', sortable: true,  w: '60px'  },
  { key: 'distFrom52wHigh', label: 'vs High', align: 'right', sortable: true,  w: '76px'  },
  { key: 'growthValue',   label: 'Growth',   align: 'right',  sortable: true,  w: '80px'  },
  { key: 'growthPct',     label: 'Pct',      align: 'right',  sortable: true,  w: '60px'  },
  { key: 'chart',         label: '',         align: 'center', sortable: false, w: '44px'  },
];

const f = {
  price:  v => `$${v.toFixed(2)}`,
  pct:    v => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`,
  vol:    v => v >= 1e9 ? `${(v/1e9).toFixed(1)}B`
              : v >= 1e6 ? `${(v/1e6).toFixed(1)}M`
              : v >= 1e3 ? `${(v/1e3).toFixed(0)}K` : String(v),
  dollar: v => v >= 1e9 ? `$${(v/1e9).toFixed(2)}B`
              : v >= 1e6 ? `$${(v/1e6).toFixed(1)}M`
              : `$${(v/1e3).toFixed(0)}K`,
  growth: v => `+${((v-1)*100).toFixed(1)}%`,
  pctile: v => `${v.toFixed(0)}`,
};

function exportCSV(rows, label, exchange) {
  const hdr = ['#','Ticker','Company','Price','Chg%','$Volume','ADR%','RS','Stage2','vsHigh%','Growth%','Percentile','TradingView'];
  const body = rows.map((r, i) => [
    i+1, r.ticker,
    `"${(r.name||'').replace(/"/g,'""')}"`,
    r.price.toFixed(2), r.pctChange.toFixed(2),
    Math.round(r.dollarVolume),
    r.adr.toFixed(2), r.rsRating ?? 0,
    r.stage2 ? 'Y' : 'N',
    (r.distFrom52wHigh ?? 0).toFixed(1),
    ((r.growthValue-1)*100).toFixed(2),
    r.growthPct.toFixed(0), TV(r.ticker, exchange),
  ].join(','));
  const blob = new Blob([[hdr.join(','), ...body].join('\n')], { type: 'text/csv' });
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(blob),
    download: `scanner_${label.replace(/\s+/g,'_')}_${new Date().toISOString().slice(0,10)}.csv`,
  });
  a.click(); URL.revokeObjectURL(a.href);
}

// Memoised row — avoids re-rendering unchanged rows on sort
const Row = memo(function Row({ row, idx, exchange }) {
  const rs = row.rsRating ?? 0;
  const dist = row.distFrom52wHigh ?? 0;

  return (
    <tr>
      <td className="num muted">{idx + 1}</td>

      <td>
        <a href={TV(row.ticker, exchange)} target="_blank" rel="noreferrer" className="ticker">
          {row.ticker}
        </a>
      </td>

      <td><span className="company">{row.name || '—'}</span></td>

      <td className="num">{f.price(row.price)}</td>

      <td className={`num ${row.pctChange > 0 ? 'pos' : row.pctChange < 0 ? 'neg' : ''}`}>
        {f.pct(row.pctChange)}
      </td>

      <td className="num muted">{f.dollar(row.dollarVolume)}</td>

      <td className={`num ${row.adr >= 15 ? 'amber' : row.adr >= 10 ? 'amber-soft' : 'muted'}`}>
        {row.adr.toFixed(1)}%
      </td>

      {/* RS Rating — green >85, amber >70 */}
      <td className={`num rs ${rs >= 85 ? 'rs-hi' : rs >= 70 ? 'rs-mid' : 'muted2'}`}>
        {rs}
      </td>

      {/* Stage 2 */}
      <td className={`center ${row.stage2 ? 'pos' : 'muted2'}`}>
        {row.stage2 ? '●' : '○'}
      </td>

      {/* Distance from 52w high */}
      <td className={`num ${dist >= -5 ? 'pos' : dist >= -15 ? 'muted' : 'muted2'}`}>
        {dist.toFixed(1)}%
      </td>

      <td className="num growth">{f.growth(row.growthValue)}</td>

      <td className="num muted2">{f.pctile(row.growthPct)}</td>

      <td className="center">
        <a href={TV(row.ticker, exchange)} target="_blank" rel="noreferrer" className="tv-link" title="Chart">
          ↗
        </a>
      </td>
    </tr>
  );
});

export default function StockTable({ rows = [], tabLabel = '', exchange = 'nasdaq' }) {
  const [sortKey, setSortKey] = useState('growthValue');
  const [sortDir, setSortDir] = useState('desc');

  function handleSort(key) {
    setSortDir(sortKey === key ? (sortDir === 'asc' ? 'desc' : 'asc') : 'desc');
    setSortKey(key);
  }

  const sorted = useMemo(() => {
    if (!sortKey) return rows;
    return [...rows].sort((a, b) => {
      const av = a[sortKey] ?? 0, bv = b[sortKey] ?? 0;
      const cmp = typeof av === 'string' ? av.localeCompare(bv) : av - bv;
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }, [rows, sortKey, sortDir]);

  if (!rows.length) return (
    <p className="empty">No stocks matched the current filters.</p>
  );

  return (
    <div className="wrap">
      {/* toolbar */}
      <div className="toolbar">
        <span className="count">{rows.length} results</span>
        <button className="csv" onClick={() => exportCSV(sorted, tabLabel, exchange)}>
          Export CSV
        </button>
      </div>

      {/* table */}
      <div className="scroll">
        <table>
          <thead>
            <tr>
              {COLS.map(col => (
                <th key={col.key}
                  style={{ width: col.w, textAlign: col.align }}
                  className={col.sortable ? 'sort' : ''}
                  onClick={() => col.sortable && handleSort(col.key)}
                >
                  {col.label}
                  {col.sortable && sortKey === col.key && (
                    <span className="arrow">{sortDir === 'asc' ? '↑' : '↓'}</span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row, i) => <Row key={row.ticker} row={row} idx={i} exchange={exchange} />)}
          </tbody>
        </table>
      </div>

      <style jsx>{`
        .wrap {
          border: 1px solid var(--b1);
          border-radius: var(--radius);
          overflow: hidden;
          box-shadow: 0 1px 3px rgba(0,0,0,0.12);
        }
        .toolbar {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 9px 14px;
          background: var(--s2);
          border-bottom: 1px solid var(--b1);
        }
        .count {
          font-size: 0.72rem;
          color: var(--fg-3);
          font-variant-numeric: tabular-nums;
        }
        .csv {
          font-size: 0.72rem;
          color: var(--fg-2);
          background: transparent;
          border: 1px solid var(--b1);
          border-radius: 4px;
          padding: 3px 10px;
          cursor: pointer;
          font-family: inherit;
          transition: color 0.15s, border-color 0.15s;
        }
        .csv:hover { color: var(--fg); border-color: var(--b2); }

        .scroll { overflow-x: auto; }

        table {
          width: 100%;
          border-collapse: collapse;
          font-size: 0.82rem;
          font-family: var(--font-mono);
        }

        /* ── Head ── */
        thead th {
          padding: 8px 10px;
          background: var(--s2);
          color: var(--fg-3);
          font-size: 0.65rem;
          font-weight: 600;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          white-space: nowrap;
          border-bottom: 1px solid var(--b1);
        }
        th.sort { cursor: pointer; }
        th.sort:hover { color: var(--fg-2); }
        .arrow { margin-left: 4px; color: var(--accent); font-size: 0.7rem; }

        /* ── Body ── */
        tbody :global(tr) {
          border-bottom: 1px solid var(--b1);
          transition: background 0.1s;
          contain: layout style;       /* perf: limit repaint scope */
        }
        tbody :global(tr:last-child) { border-bottom: none; }
        tbody :global(tr:hover) { background: var(--s3); }

        tbody :global(td) {
          padding: 8px 10px;
          white-space: nowrap;
          color: var(--fg);
        }

        /* ── Cell types ── */
        tbody :global(.num) {
          text-align: right;
          font-variant-numeric: tabular-nums;
        }
        tbody :global(.center) { text-align: center; }
        tbody :global(.muted)  { color: var(--fg-2); }
        tbody :global(.muted2) { color: var(--fg-3); font-size: 0.75rem; }

        /* ── Status colours ── */
        tbody :global(.pos)        { color: var(--green); }
        tbody :global(.neg)        { color: var(--red); }
        tbody :global(.amber)      { color: var(--amber); font-weight: 600; }
        tbody :global(.amber-soft) { color: var(--amber); opacity: 0.75; }
        tbody :global(.growth)     { color: var(--cyan); font-weight: 600; }
        tbody :global(.rs)         { font-weight: 600; }
        tbody :global(.rs-hi)      { color: var(--green); }
        tbody :global(.rs-mid)     { color: var(--amber); }

        /* ── Links ── */
        tbody :global(.ticker) {
          color: var(--fg);
          font-weight: 600;
          text-decoration: none;
          letter-spacing: 0.03em;
        }
        tbody :global(.ticker:hover) { color: var(--accent); }

        tbody :global(.company) {
          color: var(--fg-2);
          max-width: 200px;
          overflow: hidden;
          text-overflow: ellipsis;
          display: inline-block;
          font-family: var(--font-sans);
          font-size: 0.8rem;
        }

        tbody :global(.tv-link) {
          color: var(--fg-3);
          text-decoration: none;
          font-size: 0.9rem;
          transition: color 0.15s;
        }
        tbody :global(.tv-link:hover) { color: var(--accent); }

        .empty {
          padding: 48px 16px;
          text-align: center;
          color: var(--fg-3);
          font-size: 0.8rem;
        }
      `}</style>
    </div>
  );
}
