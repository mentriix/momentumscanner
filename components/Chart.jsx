/**
 * Daily candlestick chart, drawn as inline SVG.
 *
 * No charting library on purpose: the app must run fully offline inside
 * Electron, and everything this needs is a few hundred lines.
 *
 * Interaction follows the conventions of a real charting terminal:
 *
 *   drag the plot        pan through time; dragging vertically also moves the
 *                        price scale, which switches it out of auto-fit
 *   drag the price axis  compress / expand the price scale
 *   drag the time axis   compress / expand the time scale
 *   wheel on the plot    zoom time around the cursor
 *   wheel on price axis  zoom price around the centre
 *   double-click         reset — on an axis it resets only that axis
 *
 * The window is expressed as a global bar index `from` plus a `span`, rather
 * than a slice, so it can run past the last bar. That right-hand margin is what
 * lets you scroll the most recent candles away from the edge of the pane.
 *
 * Prices use a log scale: a 10% move looks the same at $8 and at $800.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadPrefs, savePrefs } from '../ui/prefs';

const PAD = { top: 14, right: 62, bottom: 30, left: 10 };
const VOL_FRAC = 0.19;
const WIDTH = 1000;
const MIN_BARS = 15;
const MIN_ON_SCREEN = 12; // keep at least this many real bars in view when panning
const DEFAULT_MARGIN = 3; // empty slots left at the right edge, terminal-style

const RANGES = [
  { label: '3M', bars: 65 },
  { label: '6M', bars: 128 },
  { label: '1Y', bars: 252 },
  { label: 'All', bars: Infinity },
];
const DEFAULT_RANGE = '3M';

/** Colours live in CSS so the 200-day line can darken in the light theme. */
const MA_LINES = [
  { key: 'ma10', label: '10', color: 'var(--ma10)', w: 1.5 },
  { key: 'ma20', label: '20', color: 'var(--ma20)', w: 1.5 },
  { key: 'ma50', label: '50', color: 'var(--ma50)', w: 1.5 },
  { key: 'ma200', label: '200', color: 'var(--ma200)', w: 1.6 },
];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export default function Chart({ candles = [], overlays = {}, height = 340, showVolume = true }) {
  const [hover, setHover] = useState(null);
  const [hidden, setHidden] = useState(() => new Set());
  const [range, setRange] = useState(DEFAULT_RANGE);
  const [timeView, setTimeView] = useState(null); // { from, span }; null follows `range`
  const [priceView, setPriceView] = useState(null); // { logLo, logHi }; null auto-fits
  const [mode, setMode] = useState(null); // active drag: 'pan' | 'price' | 'time'
  const svgRef = useRef(null);
  const drag = useRef(null);

  const total = candles.length;

  useEffect(() => {
    const saved = loadPrefs('chart', { range: DEFAULT_RANGE, hidden: [] });
    if (RANGES.some((r) => r.label === saved.range)) setRange(saved.range);
    if (Array.isArray(saved.hidden)) setHidden(new Set(saved.hidden));
  }, []);

  // A new symbol drops manual zoom and scale, but keeps the chosen range.
  useEffect(() => {
    setTimeView(null);
    setPriceView(null);
    setHover(null);
  }, [candles]);

  const rangeBars = RANGES.find((r) => r.label === range)?.bars ?? Infinity;
  const span = clamp(timeView ? timeView.span : Math.min(rangeBars, total), MIN_BARS, Math.max(total, MIN_BARS));
  const from = timeView ? timeView.from : total - span + Math.min(DEFAULT_MARGIN, Math.floor(span * 0.06));
  const to = from + span;

  const persist = (nextRange, nextHidden) => savePrefs('chart', { range: nextRange, hidden: [...nextHidden] });

  const toggleMA = (key) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      persist(range, next);
      return next;
    });

  const pickRange = (label) => {
    setRange(label);
    setTimeView(null);
    setPriceView(null);
    persist(label, hidden);
  };

  /** Bars actually present in the window, with their global index. */
  const visible = useMemo(() => {
    const out = [];
    for (let i = Math.max(0, Math.floor(from)); i < Math.min(total, Math.ceil(to)); i++) {
      out.push({ i, c: candles[i] });
    }
    return out;
  }, [candles, from, to, total]);

  const geom = useMemo(() => {
    if (!visible.length) return null;

    const volH = showVolume ? (height - PAD.top - PAD.bottom) * VOL_FRAC : 0;
    const priceH = height - PAD.top - PAD.bottom - volH - (showVolume ? 10 : 0);

    // Auto-fit range from the bars on screen, plus the setup levels — those must
    // stay visible because they are the reason the chart is open.
    let lo = Infinity;
    let hi = -Infinity;
    for (const { c } of visible) {
      if (c.l < lo) lo = c.l;
      if (c.h > hi) hi = c.h;
      for (const m of MA_LINES) {
        if (hidden.has(m.key)) continue;
        const v = c[m.key];
        if (Number.isFinite(v) && v > 0) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
    }
    for (const v of Object.values(overlays)) {
      if (Number.isFinite(v) && v > 0) {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    if (!(lo > 0)) lo = Math.max(0.01, hi * 0.5);

    const autoLo = Math.log(lo * 0.98);
    const autoHi = Math.log(hi * 1.02);
    const logLo = priceView ? priceView.logLo : autoLo;
    const logHi = priceView ? priceView.logHi : autoHi;
    const logRange = logHi - logLo || 1;

    const innerW = WIDTH - PAD.left - PAD.right;
    const step = innerW / span;
    const bw = Math.max(1.5, Math.min(16, step * 0.7));

    const y = (p) => PAD.top + priceH - ((Math.log(Math.max(p, 1e-9)) - logLo) / logRange) * priceH;
    const priceAt = (yy) => Math.exp(logLo + ((PAD.top + priceH - yy) / priceH) * logRange);
    const x = (globalIdx) => PAD.left + step * (globalIdx - from + 0.5);

    let maxVol = 0;
    for (const { c } of visible) if (c.v > maxVol) maxVol = c.v;
    const volTop = PAD.top + priceH + 10;
    const vy = (vol) => volTop + volH - (maxVol > 0 ? (vol / maxVol) * volH : 0);

    const ticks = [];
    for (let k = 0; k <= 5; k++) {
      const p = Math.exp(logLo + (logRange * k) / 5);
      ticks.push({ p, y: y(p) });
    }

    const dateTicks = [];
    let lastMonth = null;
    for (const { i, c } of visible) {
      const month = c.d.slice(0, 7);
      if (month !== lastMonth) {
        const [yy, mm] = c.d.split('-');
        const showYear = mm === '01' || dateTicks.length === 0;
        dateTicks.push({ i, label: showYear ? `${MONTHS[+mm - 1]} ${yy.slice(2)}` : MONTHS[+mm - 1] });
        lastMonth = month;
      }
    }

    return { priceH, volH, volTop, x, y, priceAt, vy, step, bw, ticks, dateTicks, logLo, logHi, autoLo, autoHi };
  }, [visible, overlays, height, showVolume, hidden, priceView, span, from]);

  /** Where in the chart a client point falls: the plot, or one of the axes. */
  const zoneAt = useCallback(
    (clientX, clientY) => {
      const el = svgRef.current;
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      const vx = ((clientX - rect.left) / rect.width) * WIDTH;
      const vy = ((clientY - rect.top) / rect.height) * height;
      if (vx > WIDTH - PAD.right) return 'price';
      if (vy > height - PAD.bottom) return 'time';
      return 'plot';
    },
    [height],
  );

  // Wheel: time zoom over the plot, price zoom over the price axis.
  useEffect(() => {
    const el = svgRef.current;
    if (!el || !geom) return undefined;

    const onWheel = (e) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const zone = zoneAt(e.clientX, e.clientY);
      const factor = e.deltaY > 0 ? 1.18 : 1 / 1.18;

      if (zone === 'price') {
        const mid = (geom.logLo + geom.logHi) / 2;
        const half = ((geom.logHi - geom.logLo) / 2) * factor;
        setPriceView({ logLo: mid - half, logHi: mid + half });
        return;
      }

      const innerW = WIDTH - PAD.left - PAD.right;
      const vx = ((e.clientX - rect.left) / rect.width) * WIDTH;
      const rel = clamp((vx - PAD.left) / innerW, 0, 1);
      const nextSpan = clamp(Math.round(span * factor), MIN_BARS, Math.max(total, MIN_BARS));
      if (nextSpan === span) return;
      const anchor = from + rel * span; // pin the bar under the cursor
      setTimeView({ from: Math.round(anchor - rel * nextSpan), span: nextSpan });
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [geom, span, from, total, zoneAt]);

  // Drag: pan the plot, or scale whichever axis was grabbed.
  useEffect(() => {
    if (!mode) return undefined;

    const onMove = (e) => {
      const d = drag.current;
      const el = svgRef.current;
      if (!d || !el || !geom) return;
      const rect = el.getBoundingClientRect();
      const pxPerBar = (rect.width / WIDTH) * ((WIDTH - PAD.left - PAD.right) / d.span);
      const plotPx = (rect.height / height) * geom.priceH;

      if (d.mode === 'time') {
        // Dragging left compresses (more bars), right expands.
        const k = 1 + (d.startX - e.clientX) / Math.max(120, rect.width * 0.35);
        const nextSpan = clamp(Math.round(d.span * k), MIN_BARS, Math.max(total, MIN_BARS));
        setTimeView({ from: d.rightEdge - nextSpan, span: nextSpan });
        return;
      }

      if (d.mode === 'price') {
        // Dragging down compresses the price scale, up expands it.
        const k = 1 + (e.clientY - d.startY) / Math.max(120, plotPx * 0.9);
        const factor = clamp(k, 0.2, 5);
        const mid = (d.logLo + d.logHi) / 2;
        const half = ((d.logHi - d.logLo) / 2) * factor;
        setPriceView({ logLo: mid - half, logHi: mid + half });
        return;
      }

      // Plain pan. Horizontal always; vertical only once the pointer has
      // travelled enough to be deliberate, so a normal sideways drag does not
      // knock the price scale out of auto-fit by accident.
      const shiftBars = Math.round((d.startX - e.clientX) / pxPerBar);
      setTimeView({ from: clamp(d.from + shiftBars, -Math.floor(d.span * 0.5), total - MIN_ON_SCREEN), span: d.span });

      const dy = e.clientY - d.startY;
      if (Math.abs(dy) > 4) {
        const dLog = (dy / plotPx) * (d.logHi - d.logLo);
        setPriceView({ logLo: d.logLo + dLog, logHi: d.logHi + dLog });
      }
    };

    const onUp = () => {
      drag.current = null;
      setMode(null);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [mode, geom, height, total]);

  const startDrag = (e, dragMode) => {
    if (e.button !== 0 || !geom) return;
    e.preventDefault();
    drag.current = {
      mode: dragMode,
      startX: e.clientX,
      startY: e.clientY,
      from,
      span,
      rightEdge: to,
      logLo: geom.logLo,
      logHi: geom.logHi,
    };
    setMode(dragMode);
  };

  const barAt = useCallback(
    (clientX) => {
      const el = svgRef.current;
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      const innerW = WIDTH - PAD.left - PAD.right;
      const vx = ((clientX - rect.left) / rect.width) * WIDTH;
      return Math.floor(from + ((vx - PAD.left) / innerW) * span);
    },
    [from, span],
  );

  if (!geom) return <div className="empty">No price data</div>;

  const { x, y, vy, bw, ticks, dateTicks, priceH, volTop, volH } = geom;
  const lastReal = candles[total - 1];
  const prevReal = total > 1 ? candles[total - 2] : lastReal;
  const lastUp = lastReal.c >= prevReal.c;
  const customTime = timeView !== null;
  const customPrice = priceView !== null;
  const plotR = WIDTH - PAD.right;
  const plotBottom = PAD.top + priceH;

  const linePoints = (key) => {
    const pts = [];
    for (const { i, c } of visible) {
      const v = c[key];
      if (Number.isFinite(v) && v > 0) pts.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`);
    }
    return pts.length > 1 ? pts.join(' ') : null;
  };

  const hc = hover != null && hover >= 0 && hover < total ? candles[hover] : null;

  const pivot = Number(overlays.pivot);
  const stop = Number(overlays.stop);
  const hasZones = Number.isFinite(pivot) && Number.isFinite(stop) && pivot > stop;
  const target = hasZones ? pivot + (pivot - stop) * 2 : null;
  const clampY = (v) => clamp(v, PAD.top, plotBottom);

  return (
    <div className="wrap">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${WIDTH} ${height}`}
        preserveAspectRatio="none"
        className={mode ? `drag-${mode}` : ''}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          if (mode) return;
          const i = barAt(e.clientX);
          setHover(i != null && i >= 0 && i < total ? i : null);
        }}
      >
        <defs>
          <linearGradient id="plotbg" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--s2)" stopOpacity="0.55" />
            <stop offset="1" stopColor="var(--s1)" stopOpacity="0.15" />
          </linearGradient>
          <clipPath id="plotclip">
            <rect x={PAD.left} y={PAD.top} width={plotR - PAD.left} height={priceH} />
          </clipPath>
          <clipPath id="volclip">
            <rect x={PAD.left} y={volTop} width={plotR - PAD.left} height={volH} />
          </clipPath>
        </defs>

        <rect x={PAD.left} y={PAD.top} width={plotR - PAD.left} height={priceH} fill="url(#plotbg)" />

        {/* Reward above the trigger, risk below it — the trade in two colours. */}
        {hasZones && (
          <>
            <rect
              x={PAD.left}
              y={clampY(y(target))}
              width={plotR - PAD.left}
              height={Math.max(0, clampY(y(pivot)) - clampY(y(target)))}
              fill="var(--green)"
              opacity="0.07"
            />
            <rect
              x={PAD.left}
              y={clampY(y(pivot))}
              width={plotR - PAD.left}
              height={Math.max(0, clampY(y(stop)) - clampY(y(pivot)))}
              fill="var(--red)"
              opacity="0.09"
            />
          </>
        )}

        {ticks.map((t, k) => (
          <g key={k}>
            <line x1={PAD.left} x2={plotR} y1={t.y} y2={t.y} stroke="var(--b1)" strokeWidth="0.6" opacity="0.8" />
            <text x={plotR + 6} y={t.y + 3.2} fontSize="9.5" fill="var(--fg-3)" fontFamily="var(--font-mono)">
              {t.p >= 100 ? t.p.toFixed(0) : t.p.toFixed(2)}
            </text>
          </g>
        ))}

        {dateTicks.map((t) => (
          <g key={t.i}>
            <line
              x1={x(t.i) - geom.step / 2}
              x2={x(t.i) - geom.step / 2}
              y1={PAD.top}
              y2={volTop + volH}
              stroke="var(--b1)"
              strokeWidth="0.6"
              opacity="0.55"
            />
            <text x={x(t.i) - geom.step / 2 + 4} y={height - 10} fontSize="9.5" fill="var(--fg-3)" fontFamily="var(--font-mono)">
              {t.label}
            </text>
          </g>
        ))}

        {showVolume && (
          <>
            <g clipPath="url(#volclip)">
              {visible.map(({ i, c }) => (
                <rect
                  key={`v${i}`}
                  x={x(i) - bw / 2}
                  y={vy(c.v)}
                  width={bw}
                  height={Math.max(0.6, volTop + volH - vy(c.v))}
                  fill={c.c >= c.o ? 'var(--green)' : 'var(--red)'}
                  opacity="0.45"
                />
              ))}
            </g>
            <line x1={PAD.left} x2={plotR} y1={volTop + volH} y2={volTop + volH} stroke="var(--b1)" strokeWidth="0.7" />
          </>
        )}

        {/* Everything price-scaled is clipped, so panning cannot spill candles
            or moving averages over the axes and the header. */}
        <g clipPath="url(#plotclip)">
          {MA_LINES.map((m) => {
            if (hidden.has(m.key)) return null;
            const pts = linePoints(m.key);
            return pts ? (
              <polyline key={m.key} points={pts} fill="none" stroke={m.color} strokeWidth={m.w} strokeLinejoin="round" opacity="0.95" />
            ) : null;
          })}

          {visible.map(({ i, c }) => {
            const up = c.c >= c.o;
            const col = up ? 'var(--green)' : 'var(--red)';
            const yo = y(c.o);
            const yc = y(c.c);
            const top = Math.min(yo, yc);
            const h = Math.max(1, Math.abs(yc - yo));
            return (
              <g key={i}>
                <line x1={x(i)} x2={x(i)} y1={y(c.h)} y2={y(c.l)} stroke={col} strokeWidth={Math.max(0.9, bw * 0.18)} />
                <rect x={x(i) - bw / 2} y={top} width={bw} height={h} fill={col} />
              </g>
            );
          })}

          {Object.entries(overlays).map(([label, price]) => {
            if (!Number.isFinite(price) || price <= 0) return null;
            const color = label === 'stop' ? 'var(--red)' : label === 'pivot' ? 'var(--amber)' : 'var(--accent)';
            return (
              <g key={label}>
                <line x1={PAD.left} x2={plotR} y1={y(price)} y2={y(price)} stroke={color} strokeWidth="1.1" strokeDasharray="6 4" opacity="0.95" />
                <text x={PAD.left + 5} y={y(price) - 4} fontSize="9.5" fill={color} fontFamily="var(--font-mono)" fontWeight="600">
                  {label} {price.toFixed(2)}
                </text>
              </g>
            );
          })}

          <line
            x1={PAD.left}
            x2={plotR}
            y1={y(lastReal.c)}
            y2={y(lastReal.c)}
            stroke={lastUp ? 'var(--green)' : 'var(--red)'}
            strokeWidth="0.8"
            strokeDasharray="2 3"
            opacity="0.6"
          />
        </g>

        {/* Last close, tagged on the axis. Outside the clip so it stays put. */}
        {y(lastReal.c) > PAD.top - 2 && y(lastReal.c) < plotBottom + 2 && (
          <g>
            <rect x={plotR + 2} y={y(lastReal.c) - 7.5} width={PAD.right - 4} height={15} rx="3" fill={lastUp ? 'var(--green)' : 'var(--red)'} />
            <text x={plotR + 6} y={y(lastReal.c) + 3.4} fontSize="9.5" fill="#08090c" fontFamily="var(--font-mono)" fontWeight="700">
              {lastReal.c >= 100 ? lastReal.c.toFixed(1) : lastReal.c.toFixed(2)}
            </text>
          </g>
        )}

        {hc && hover >= from && hover < to && (
          <line
            x1={x(hover)}
            x2={x(hover)}
            y1={PAD.top}
            y2={volTop + volH}
            stroke="var(--fg-2)"
            strokeWidth="0.7"
            strokeDasharray="3 3"
            opacity="0.7"
          />
        )}

        {/* Hit targets, drawn last so they win the pointer. Transparent fill is
            required — `fill: none` would not receive events. */}
        <rect
          className="zone plot"
          x={PAD.left}
          y={PAD.top}
          width={plotR - PAD.left}
          height={priceH + (showVolume ? volH + 10 : 0)}
          fill="transparent"
          onMouseDown={(e) => startDrag(e, 'pan')}
          onDoubleClick={() => {
            setTimeView(null);
            setPriceView(null);
          }}
        />
        <rect
          className="zone price"
          x={plotR}
          y={PAD.top}
          width={PAD.right}
          height={priceH + (showVolume ? volH + 10 : 0)}
          fill="transparent"
          onMouseDown={(e) => startDrag(e, 'price')}
          onDoubleClick={() => setPriceView(null)}
        />
        <rect
          className="zone time"
          x={PAD.left}
          y={height - PAD.bottom}
          width={WIDTH - PAD.left}
          height={PAD.bottom}
          fill="transparent"
          onMouseDown={(e) => startDrag(e, 'time')}
          onDoubleClick={() => setTimeView(null)}
        />
      </svg>

      <div className="legend">
        <div className="ranges">
          {RANGES.map((r) => (
            <button
              key={r.label}
              type="button"
              className={`rg ${!customTime && range === r.label ? 'on' : ''}`}
              onClick={() => pickRange(r.label)}
            >
              {r.label}
            </button>
          ))}
        </div>

        <span className="sep" />

        {MA_LINES.map((m) => {
          const off = hidden.has(m.key);
          return (
            <button
              key={m.key}
              type="button"
              className={`ma ${off ? 'off' : ''}`}
              style={{ '--c': m.color }}
              onClick={() => toggleMA(m.key)}
              title={`${off ? 'Show' : 'Hide'} the ${m.label}-day moving average`}
            >
              <span className="swatch" />
              {m.label}
              {hc && !off && Number.isFinite(hc[m.key]) ? <span className="val">{hc[m.key]}</span> : null}
            </button>
          );
        })}

        {(customTime || customPrice) && (
          <button
            type="button"
            className="reset"
            onClick={() => {
              setTimeView(null);
              setPriceView(null);
            }}
            title="Double-clicking the plot resets it too"
          >
            {span} bars{customPrice ? ' · manual scale' : ''} · reset
          </button>
        )}

        {hc && (
          <span className="ohlc mono">
            {hc.d} &nbsp; O {hc.o} &nbsp; H {hc.h} &nbsp; L {hc.l} &nbsp; C{' '}
            <b style={{ color: hc.c >= hc.o ? 'var(--green)' : 'var(--red)' }}>{hc.c}</b> &nbsp; V{' '}
            {hc.v >= 1e6 ? `${(hc.v / 1e6).toFixed(1)}M` : `${(hc.v / 1e3).toFixed(0)}K`}
          </span>
        )}
      </div>

      <style jsx>{`
        .wrap {
          width: 100%;
        }
        svg {
          width: 100%;
          height: ${height}px;
          display: block;
          touch-action: none;
          user-select: none;
        }
        svg :global(.zone.plot) {
          cursor: crosshair;
        }
        svg :global(.zone.price) {
          cursor: ns-resize;
        }
        svg :global(.zone.time) {
          cursor: ew-resize;
        }
        svg.drag-pan :global(.zone) {
          cursor: grabbing;
        }
        svg.drag-price :global(.zone) {
          cursor: ns-resize;
        }
        svg.drag-time :global(.zone) {
          cursor: ew-resize;
        }
        .legend {
          display: flex;
          gap: 4px;
          align-items: center;
          padding: 8px 10px 2px;
          font-size: 0.68rem;
          font-family: var(--font-mono);
          color: var(--fg-3);
          flex-wrap: wrap;
        }
        .ranges {
          display: flex;
          gap: 2px;
          padding: 2px;
          background: var(--s2);
          border: 1px solid var(--b1);
          border-radius: 6px;
        }
        .rg {
          padding: 2px 9px;
          background: none;
          border: none;
          border-radius: 4px;
          color: var(--fg-3);
          font-family: inherit;
          font-size: inherit;
          cursor: pointer;
          transition: color 0.13s, background 0.13s;
        }
        .rg:hover {
          color: var(--fg-2);
        }
        .rg.on {
          background: var(--accent-dim);
          color: var(--accent);
          font-weight: 700;
        }
        .sep {
          width: 1px;
          height: 15px;
          background: var(--b1);
          margin: 0 5px;
        }
        .ma {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 3px 7px;
          background: none;
          border: 1px solid transparent;
          border-radius: 5px;
          color: var(--c);
          font-family: inherit;
          font-size: inherit;
          cursor: pointer;
          transition: opacity 0.13s, background 0.13s, border-color 0.13s;
        }
        .ma:hover {
          background: var(--s2);
          border-color: var(--b1);
        }
        .ma.off {
          color: var(--fg-3);
          opacity: 0.5;
        }
        .swatch {
          width: 11px;
          height: 2.5px;
          border-radius: 2px;
          background: var(--c);
        }
        .ma.off .swatch {
          background: var(--fg-3);
        }
        .val {
          color: var(--fg-2);
          opacity: 0.85;
        }
        .reset {
          margin-left: 4px;
          padding: 3px 9px;
          background: var(--s2);
          border: 1px solid var(--b1);
          border-radius: 5px;
          color: var(--fg-3);
          font-family: inherit;
          font-size: inherit;
          cursor: pointer;
        }
        .reset:hover {
          color: var(--fg);
          border-color: var(--b2);
        }
        .ohlc {
          margin-left: auto;
          color: var(--fg-2);
          font-size: 0.7rem;
        }
        .empty {
          padding: 40px;
          text-align: center;
          color: var(--fg-3);
          font-size: 0.82rem;
        }
      `}</style>
    </div>
  );
}
