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
 * The window is a global bar index `from` plus a `span` rather than a slice, so
 * it can run past the last bar. That right-hand margin is what lets you scroll
 * the most recent candles away from the edge of the pane.
 *
 * Two layout rules keep it from feeling like a widget bolted onto a page:
 *
 *   The readout is an overlay pinned inside the plot, not a row underneath it.
 *   A row that appears on hover reflows everything below it, so the panel grew
 *   and shrank as the pointer crossed the chart. It now occupies the same space
 *   whether or not you are hovering, showing the last bar when you are not.
 *
 *   Setup levels are tagged on the price axis rather than filled as wide bands.
 *   A full-width tinted rectangle does not move when you pan sideways, so the
 *   candles appeared to float over a fixed backdrop. Anchoring the levels to the
 *   axis makes them read as part of the scale, which is what they are.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadPrefs, savePrefs, initPrefs } from '../ui/prefs';

const PAD = { top: 12, right: 66, bottom: 26, left: 10 };
const VOL_FRAC = 0.18;
const WIDTH = 1000;
const MIN_BARS = 15;
const MIN_ON_SCREEN = 12;
const DEFAULT_MARGIN = 3;
const READOUT_H = 34; // reserved strip inside the plot for the values overlay

const RANGES = [
  { label: '3M', bars: 65 },
  { label: '6M', bars: 128 },
  { label: '1Y', bars: 252 },
  { label: 'All', bars: Infinity },
];
const DEFAULT_RANGE = '3M';

const MA_LINES = [
  { key: 'ma10', label: '10', color: 'var(--ma10)', w: 1.7 },
  { key: 'ma20', label: '20', color: 'var(--ma20)', w: 1.7 },
  { key: 'ma50', label: '50', color: 'var(--ma50)', w: 1.7 },
  { key: 'ma200', label: '200', color: 'var(--ma200)', w: 1.9 },
];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const fmtVol = (v) => (v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : `${(v / 1e3).toFixed(0)}K`);
const fmtPx = (v) => (v >= 1000 ? v.toFixed(0) : v >= 100 ? v.toFixed(1) : v.toFixed(2));

export default function Chart({ candles = [], overlays = {}, height = 380, showVolume = true, symbol = '' }) {
  const [cursor, setCursor] = useState(null); // { bar, y } while the pointer is over the plot
  const [hidden, setHidden] = useState(() => new Set());
  const [range, setRange] = useState(DEFAULT_RANGE);
  const [timeView, setTimeView] = useState(null);
  const [priceView, setPriceView] = useState(null);
  const [mode, setMode] = useState(null);
  const svgRef = useRef(null);
  const drag = useRef(null);

  const total = candles.length;

  useEffect(() => {
    let alive = true;
    initPrefs().then(() => {
      if (!alive) return;
      const saved = loadPrefs('chart', { range: DEFAULT_RANGE, hidden: [] });
      if (RANGES.some((r) => r.label === saved.range)) setRange(saved.range);
      if (Array.isArray(saved.hidden)) setHidden(new Set(saved.hidden));
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    setTimeView(null);
    setPriceView(null);
    setCursor(null);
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

  const visible = useMemo(() => {
    const out = [];
    for (let i = Math.max(0, Math.floor(from)); i < Math.min(total, Math.ceil(to)); i++) out.push({ i, c: candles[i] });
    return out;
  }, [candles, from, to, total]);

  const geom = useMemo(() => {
    if (!visible.length) return null;

    const volH = showVolume ? (height - PAD.top - PAD.bottom) * VOL_FRAC : 0;
    const priceTop = PAD.top + READOUT_H;
    const priceH = height - priceTop - PAD.bottom - volH - (showVolume ? 8 : 0);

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

    const autoLo = Math.log(lo * 0.985);
    const autoHi = Math.log(hi * 1.015);
    const logLo = priceView ? priceView.logLo : autoLo;
    const logHi = priceView ? priceView.logHi : autoHi;
    const logRange = logHi - logLo || 1;

    const innerW = WIDTH - PAD.left - PAD.right;
    const step = innerW / span;
    const bw = Math.max(1.5, Math.min(16, step * 0.68));

    const y = (p) => priceTop + priceH - ((Math.log(Math.max(p, 1e-9)) - logLo) / logRange) * priceH;
    const priceAt = (yy) => Math.exp(logLo + ((priceTop + priceH - yy) / priceH) * logRange);
    const x = (globalIdx) => PAD.left + step * (globalIdx - from + 0.5);

    let maxVol = 0;
    for (const { c } of visible) if (c.v > maxVol) maxVol = c.v;
    const volTop = priceTop + priceH + 8;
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
        dateTicks.push({ i, label: mm === '01' || dateTicks.length === 0 ? `${MONTHS[+mm - 1]} ${yy.slice(2)}` : MONTHS[+mm - 1] });
        lastMonth = month;
      }
    }

    return { priceTop, priceH, volH, volTop, x, y, priceAt, vy, step, bw, ticks, dateTicks, logLo, logHi };
  }, [visible, overlays, height, showVolume, hidden, priceView, span, from]);

  const zoneAt = useCallback(
    (clientX, clientY) => {
      const el = svgRef.current;
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const vx = ((clientX - r.left) / r.width) * WIDTH;
      const vy = ((clientY - r.top) / r.height) * height;
      if (vx > WIDTH - PAD.right) return 'price';
      if (vy > height - PAD.bottom) return 'time';
      return 'plot';
    },
    [height],
  );

  useEffect(() => {
    const el = svgRef.current;
    if (!el || !geom) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const factor = e.deltaY > 0 ? 1.18 : 1 / 1.18;

      if (zoneAt(e.clientX, e.clientY) === 'price') {
        const mid = (geom.logLo + geom.logHi) / 2;
        const half = ((geom.logHi - geom.logLo) / 2) * factor;
        setPriceView({ logLo: mid - half, logHi: mid + half });
        return;
      }
      const innerW = WIDTH - PAD.left - PAD.right;
      const vx = ((e.clientX - r.left) / r.width) * WIDTH;
      const rel = clamp((vx - PAD.left) / innerW, 0, 1);
      const nextSpan = clamp(Math.round(span * factor), MIN_BARS, Math.max(total, MIN_BARS));
      if (nextSpan === span) return;
      const anchor = from + rel * span;
      setTimeView({ from: Math.round(anchor - rel * nextSpan), span: nextSpan });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [geom, span, from, total, zoneAt]);

  useEffect(() => {
    if (!mode) return undefined;
    const onMove = (e) => {
      const d = drag.current;
      const el = svgRef.current;
      if (!d || !el || !geom) return;
      const r = el.getBoundingClientRect();
      const pxPerBar = (r.width / WIDTH) * ((WIDTH - PAD.left - PAD.right) / d.span);
      const plotPx = (r.height / height) * geom.priceH;

      if (d.mode === 'time') {
        const k = 1 + (d.startX - e.clientX) / Math.max(120, r.width * 0.35);
        const nextSpan = clamp(Math.round(d.span * k), MIN_BARS, Math.max(total, MIN_BARS));
        setTimeView({ from: d.rightEdge - nextSpan, span: nextSpan });
        return;
      }
      if (d.mode === 'price') {
        const k = clamp(1 + (e.clientY - d.startY) / Math.max(120, plotPx * 0.9), 0.2, 5);
        const mid = (d.logLo + d.logHi) / 2;
        const half = ((d.logHi - d.logLo) / 2) * k;
        setPriceView({ logLo: mid - half, logHi: mid + half });
        return;
      }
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

  const trackCursor = useCallback(
    (e) => {
      const el = svgRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const innerW = WIDTH - PAD.left - PAD.right;
      const vx = ((e.clientX - r.left) / r.width) * WIDTH;
      const vy = ((e.clientY - r.top) / r.height) * height;
      const bar = Math.floor(from + ((vx - PAD.left) / innerW) * span);
      setCursor({ bar: bar >= 0 && bar < total ? bar : null, y: vy });
    },
    [from, span, total, height],
  );

  if (!geom) return <div className="empty">No price data</div>;

  const { x, y, priceAt, vy, bw, ticks, dateTicks, priceTop, priceH, volTop, volH } = geom;
  const plotR = WIDTH - PAD.right;
  const plotBottom = priceTop + priceH;

  const lastReal = candles[total - 1];
  const prevReal = total > 1 ? candles[total - 2] : lastReal;
  const lastUp = lastReal.c >= prevReal.c;

  // The readout shows the hovered bar, or the latest one when idle — so the
  // strip is never empty and never changes size.
  const shownIdx = cursor?.bar != null ? cursor.bar : total - 1;
  const shown = candles[shownIdx];
  const shownPrev = shownIdx > 0 ? candles[shownIdx - 1] : shown;
  const shownChg = shownPrev.c > 0 ? ((shown.c - shownPrev.c) / shownPrev.c) * 100 : 0;
  const live = cursor?.bar != null;

  const customTime = timeView !== null;
  const customPrice = priceView !== null;

  /**
   * Moving averages as one or more segments.
   *
   * A single polyline through every point draws near-vertical streaks wherever
   * the average sits far outside the visible range — the clip turns them into
   * spaghetti down the left edge. Points beyond a generous margin are treated
   * as a break instead, so the line simply stops and resumes.
   */
  const maSegments = (key) => {
    const margin = (geom.logHi - geom.logLo) * 0.5;
    const lo = Math.exp(geom.logLo - margin);
    const hi = Math.exp(geom.logHi + margin);
    const segs = [];
    let cur = [];
    for (const { i, c } of visible) {
      const v = c[key];
      if (Number.isFinite(v) && v > 0 && v >= lo && v <= hi) {
        cur.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`);
      } else if (cur.length) {
        if (cur.length > 1) segs.push(cur.join(' '));
        cur = [];
      }
    }
    if (cur.length > 1) segs.push(cur.join(' '));
    return segs;
  };

  const pivot = Number(overlays.pivot);
  const stop = Number(overlays.stop);
  const hasZone = Number.isFinite(pivot) && Number.isFinite(stop) && pivot > stop;
  const target = hasZone ? pivot + (pivot - stop) * 2 : null;

  /** Levels tagged on the price axis, so they read as part of the scale. */
  const levels = [
    hasZone && { key: 'pivot', price: pivot, color: 'var(--amber)', label: 'buy' },
    hasZone && { key: 'stop', price: stop, color: 'var(--red)', label: 'stop' },
    hasZone && { key: 'target', price: target, color: 'var(--green)', label: '2R' },
  ].filter(Boolean);

  const inView = (p) => y(p) > priceTop - 1 && y(p) < plotBottom + 1;
  const cursorPrice = cursor && cursor.y > priceTop && cursor.y < plotBottom ? priceAt(cursor.y) : null;

  return (
    <div className="wrap">
      <div className="plot">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${WIDTH} ${height}`}
          preserveAspectRatio="none"
          className={mode ? `drag-${mode}` : ''}
          onMouseLeave={() => setCursor(null)}
          onMouseMove={(e) => {
            if (!mode) trackCursor(e);
          }}
        >
          <defs>
            <linearGradient id="pricepane" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--s2)" stopOpacity="0.32" />
              <stop offset="1" stopColor="var(--s2)" stopOpacity="0.08" />
            </linearGradient>
            <clipPath id="plotclip">
              <rect x={PAD.left} y={priceTop} width={plotR - PAD.left} height={priceH} />
            </clipPath>
            <clipPath id="volclip">
              <rect x={PAD.left} y={volTop} width={plotR - PAD.left} height={volH} />
            </clipPath>
            {/* Fades out toward the left so the risk band has no hard vertical
                edge to sit still against while the candles slide past it. */}
            <linearGradient id="zonefade" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="var(--red)" stopOpacity="0" />
              <stop offset="0.45" stopColor="var(--red)" stopOpacity="0.05" />
              <stop offset="1" stopColor="var(--red)" stopOpacity="0.09" />
            </linearGradient>
          </defs>

          <rect x={PAD.left} y={priceTop} width={plotR - PAD.left} height={priceH} fill="url(#pricepane)" rx="2" />
          {showVolume && (
            <rect x={PAD.left} y={volTop} width={plotR - PAD.left} height={volH} fill="var(--s2)" opacity="0.22" rx="2" />
          )}

          {hasZone && inView(pivot) && (
            <rect
              x={PAD.left}
              y={clamp(y(pivot), priceTop, plotBottom)}
              width={plotR - PAD.left}
              height={Math.max(0, clamp(y(stop), priceTop, plotBottom) - clamp(y(pivot), priceTop, plotBottom))}
              fill="url(#zonefade)"
            />
          )}

          {ticks.map((t, k) => (
            <g key={k}>
              <line x1={PAD.left} x2={plotR} y1={t.y} y2={t.y} stroke="var(--b1)" strokeWidth="0.5" opacity="0.7" />
              <text x={plotR + 7} y={t.y + 3.2} fontSize="9.5" fill="var(--fg-3)" fontFamily="var(--font-mono)">
                {fmtPx(t.p)}
              </text>
            </g>
          ))}

          {dateTicks.map((t) => (
            <g key={t.i}>
              <line
                x1={x(t.i) - geom.step / 2}
                x2={x(t.i) - geom.step / 2}
                y1={priceTop}
                y2={volTop + volH}
                stroke="var(--b1)"
                strokeWidth="0.5"
                opacity="0.5"
              />
              <text x={x(t.i) - geom.step / 2 + 4} y={height - 9} fontSize="9.5" fill="var(--fg-3)" fontFamily="var(--font-mono)">
                {t.label}
              </text>
            </g>
          ))}

          {showVolume && (
            <g clipPath="url(#volclip)">
              {visible.map(({ i, c }) => (
                <rect
                  key={`v${i}`}
                  x={x(i) - bw / 2}
                  y={vy(c.v)}
                  width={bw}
                  height={Math.max(0.6, volTop + volH - vy(c.v))}
                  fill={c.c >= c.o ? 'var(--c-up)' : 'var(--c-down)'}
                  opacity={live && i === shownIdx ? 1 : 0.62}
                />
              ))}
            </g>
          )}

          <g clipPath="url(#plotclip)">
            {MA_LINES.map((m) =>
              hidden.has(m.key)
                ? null
                : maSegments(m.key).map((pts, k) => (
                    <polyline
                      key={`${m.key}-${k}`}
                      points={pts}
                      fill="none"
                      stroke={m.color}
                      strokeWidth={m.w}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                  )),
            )}

            {levels.map((l) =>
              inView(l.price) ? (
                <line
                  key={l.key}
                  x1={PAD.left}
                  x2={plotR}
                  y1={y(l.price)}
                  y2={y(l.price)}
                  stroke={l.color}
                  strokeWidth="1"
                  strokeDasharray="7 5"
                  opacity="0.9"
                />
              ) : null,
            )}

            {visible.map(({ i, c }) => {
              const up = c.c >= c.o;
              const col = up ? 'var(--c-up)' : 'var(--c-down)';
              const yo = y(c.o);
              const yc = y(c.c);
              const h = Math.max(1, Math.abs(yc - yo));
              return (
                <g key={i}>
                  <line x1={x(i)} x2={x(i)} y1={y(c.h)} y2={y(c.l)} stroke={col} strokeWidth={Math.max(1, bw * 0.2)} />
                  <rect x={x(i) - bw / 2} y={Math.min(yo, yc)} width={bw} height={h} fill={col} />
                </g>
              );
            })}
          </g>

          {/* Crosshair */}
          {cursor && (
            <g pointerEvents="none">
              {cursor.bar != null && cursor.bar >= from && cursor.bar < to && (
                <line x1={x(cursor.bar)} x2={x(cursor.bar)} y1={priceTop} y2={volTop + volH} stroke="var(--fg-3)" strokeWidth="0.7" strokeDasharray="3 3" />
              )}
              {cursorPrice && (
                <>
                  <line x1={PAD.left} x2={plotR} y1={cursor.y} y2={cursor.y} stroke="var(--fg-3)" strokeWidth="0.7" strokeDasharray="3 3" />
                  <Tag x={plotR + 2} y={cursor.y} w={PAD.right - 4} text={fmtPx(cursorPrice)} bg="var(--s4)" fg="var(--fg)" />
                </>
              )}
              {cursor.bar != null && cursor.bar >= from && cursor.bar < to && (
                <g>
                  <rect x={x(cursor.bar) - 30} y={height - PAD.bottom + 2} width="60" height="14" rx="3" fill="var(--s4)" />
                  <text x={x(cursor.bar)} y={height - PAD.bottom + 12} fontSize="9" fill="var(--fg)" fontFamily="var(--font-mono)" textAnchor="middle">
                    {candles[cursor.bar].d.slice(2)}
                  </text>
                </g>
              )}
            </g>
          )}

          {/* Axis tags: setup levels first, last price on top of them. */}
          {levels.map((l) =>
            inView(l.price) ? (
              <Tag key={l.key} x={plotR + 2} y={y(l.price)} w={PAD.right - 4} text={fmtPx(l.price)} bg="var(--bg)" fg={l.color} stroke={l.color} />
            ) : null,
          )}
          {inView(lastReal.c) && (
            <Tag x={plotR + 2} y={y(lastReal.c)} w={PAD.right - 4} text={fmtPx(lastReal.c)} bg={lastUp ? 'var(--c-up)' : 'var(--c-down)'} fg="#08090c" bold />
          )}

          <rect
            className="zone plot"
            x={PAD.left}
            y={PAD.top}
            width={plotR - PAD.left}
            height={height - PAD.top - PAD.bottom}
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
            height={height - PAD.top - PAD.bottom}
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

        {/* Values overlay. Fixed height and always populated, so the panel below
            never shifts as the pointer enters or leaves the chart. */}
        <div className="readout">
          <span className="sym">{symbol}</span>
          <span className={`date ${live ? 'live' : ''}`}>{shown.d}</span>
          <span className="ohlc">
            <b>O</b>
            {fmtPx(shown.o)}
            <b>H</b>
            {fmtPx(shown.h)}
            <b>L</b>
            {fmtPx(shown.l)}
            <b>C</b>
            <em style={{ color: shown.c >= shown.o ? 'var(--c-up)' : 'var(--c-down)' }}>{fmtPx(shown.c)}</em>
          </span>
          <span className={shownChg >= 0 ? 'chg pos' : 'chg neg'}>
            {shownChg >= 0 ? '+' : ''}
            {shownChg.toFixed(2)}%
          </span>
          <span className="vol">
            <b>Vol</b>
            {fmtVol(shown.v)}
          </span>
          <span className="mas">
            {MA_LINES.map((m) =>
              hidden.has(m.key) || !Number.isFinite(shown[m.key]) ? null : (
                <span key={m.key} style={{ color: m.color }}>
                  {m.label} {fmtPx(shown[m.key])}
                </span>
              ),
            )}
          </span>
        </div>
      </div>

      <div className="legend">
        <div className="ranges">
          {RANGES.map((r) => (
            <button key={r.label} type="button" className={`rg ${!customTime && range === r.label ? 'on' : ''}`} onClick={() => pickRange(r.label)}>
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
              data-tip={`${off ? 'Show' : 'Hide'} the ${m.label}-day moving average`}
            >
              <span className="swatch" />
              {m.label}
            </button>
          );
        })}

        <span
          className="hint"
          data-tip="Drag the plot to pan. Drag the price or time axis to compress and expand it. Wheel to zoom, double-click to reset."
        >
          ?
        </span>

        {(customTime || customPrice) && (
          <button
            type="button"
            className="reset"
            data-tip="Back to the default view"
            onClick={() => {
              setTimeView(null);
              setPriceView(null);
            }}
          >
            {span} bars · reset
          </button>
        )}
      </div>

      <style jsx>{`
        .wrap {
          width: 100%;
        }
        .plot {
          position: relative;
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

        .readout {
          position: absolute;
          top: 6px;
          left: 12px;
          right: 74px;
          height: ${READOUT_H - 8}px;
          display: flex;
          align-items: center;
          gap: 13px;
          pointer-events: none;
          font-family: var(--font-mono);
          font-size: 0.7rem;
          font-variant-numeric: tabular-nums;
          white-space: nowrap;
          overflow: hidden;
        }
        .sym {
          font-weight: 700;
          font-size: 0.78rem;
          letter-spacing: 0.04em;
          color: var(--fg);
        }
        .date {
          color: var(--fg-3);
        }
        .date.live {
          color: var(--accent);
        }
        .ohlc {
          display: inline-flex;
          gap: 4px;
          align-items: baseline;
          color: var(--fg-2);
        }
        .ohlc :global(b) {
          color: var(--fg-3);
          font-weight: 500;
          margin-left: 5px;
        }
        .ohlc :global(b):first-child {
          margin-left: 0;
        }
        .ohlc :global(em) {
          font-style: normal;
          font-weight: 700;
        }
        .chg {
          font-weight: 700;
        }
        .chg.pos {
          color: var(--c-up);
        }
        .chg.neg {
          color: var(--c-down);
        }
        .vol {
          color: var(--fg-2);
        }
        .vol :global(b) {
          color: var(--fg-3);
          font-weight: 500;
          margin-right: 4px;
        }
        .mas {
          display: inline-flex;
          gap: 10px;
          margin-left: auto;
          opacity: 0.9;
        }

        .legend {
          display: flex;
          gap: 4px;
          align-items: center;
          min-height: 36px;
          padding: 7px 10px 3px;
          /* Held at its old rendered size while the rest of the app grew with the
             root scale: this line already runs the full width of the chart, and
             the extra 6% pushed the 200-day value off the right edge. */
          font-size: 0.64rem;
          font-family: var(--font-mono);
          color: var(--fg-3);
          /* One line, always. Wrapping here changed the panel height and let the
             hint text run over the moving-average toggles. */
          flex-wrap: nowrap;
          white-space: nowrap;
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
        .hint {
          margin-left: auto;
          display: grid;
          place-items: center;
          width: 17px;
          height: 17px;
          border: 1px solid var(--b1);
          border-radius: 50%;
          color: var(--fg-3);
          font-size: 0.66rem;
          cursor: help;
          flex-shrink: 0;
        }
        .hint:hover {
          color: var(--fg-2);
          border-color: var(--b2);
        }
        .reset {
          margin-left: 8px;
          padding: 3px 9px;
          background: var(--s2);
          border: 1px solid var(--b1);
          border-radius: 5px;
          color: var(--fg-2);
          font-family: inherit;
          font-size: inherit;
          cursor: pointer;
        }
        .reset:hover {
          color: var(--fg);
          border-color: var(--b2);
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

/** Price-axis tag: a pill anchored to the scale rather than a floating label. */
function Tag({ x, y, w, text, bg, fg, stroke, bold }) {
  return (
    <g pointerEvents="none">
      <rect x={x} y={y - 7.5} width={w} height={15} rx="3" fill={bg} stroke={stroke ?? 'none'} strokeWidth={stroke ? 1 : 0} />
      <text x={x + 5} y={y + 3.4} fontSize="9.5" fill={fg} fontFamily="var(--font-mono)" fontWeight={bold ? 700 : 600}>
        {text}
      </text>
    </g>
  );
}
