/**
 * Form controls.
 *
 * The browser's own number spinners and select arrow are drawn by the platform,
 * not by our CSS — on a dark surface they show up as bright grey boxes that
 * clearly belong to something else. Every control here suppresses the native
 * widget and draws its own, so the filter bar reads as one piece.
 *
 * Editing model: numeric fields keep their own draft while you type and only
 * report a value when you commit it (blur, Enter, or a stepper click). That
 * stops a half-typed "150" from firing a scan on the way to "1500000".
 */

import { RATING_LABEL, RATING_BANDS } from '../core/ratings';
import { useEffect, useRef, useState } from 'react';

// ─────────────────────────────────────────────────────────────────────────────
// Numeric field
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @param {object} p
 * @param {string} p.label
 * @param {number} p.value
 * @param {(v:number)=>void} p.onCommit  called on blur / Enter / stepper
 * @param {string} [p.prefix]  static affix drawn inside the field ("$")
 * @param {string} [p.suffix]  static affix drawn inside the field ("%")
 * @param {number} [p.step]
 * @param {number} [p.min] / [p.max]
 * @param {number} [p.width]
 * @param {string} [p.placeholder]
 * @param {(v:number)=>string} [p.format]  display when not focused
 * @param {(s:string)=>number} [p.parse]   accept shorthand like "1.5M"
 * @param {string} [p.hint]  title text
 */
export function NumField({
  label,
  value,
  onCommit,
  prefix,
  suffix,
  step = 1,
  min = -Infinity,
  max = Infinity,
  width = 92,
  placeholder,
  format,
  parse,
  hint,
}) {
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(false);
  const ref = useRef(null);

  const toText = (v) =>
    v === '' || v === null || v === undefined || Number.isNaN(v) ? '' : format && !editing ? format(v) : String(v);

  useEffect(() => {
    if (!editing) setDraft(toText(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, editing]);

  const clamp = (n) => Math.min(Math.max(n, min), max);

  /**
   * Report a value only when it actually differs from the current one.
   *
   * This fires on blur, so without the equality check simply tabbing — or
   * clicking — from one field to the next would report an unchanged value and
   * make the caller redo its work. That showed up as the scanner re-running on
   * every click into a filter box.
   */
  function commit(raw) {
    const n = parse ? parse(raw) : Number(String(raw).replace(/[^0-9.\-]/g, ''));
    const next = raw === '' || Number.isNaN(n) ? (placeholder != null ? '' : clamp(0)) : clamp(n);
    if (next === value) return;
    onCommit(next);
  }

  function bump(dir) {
    const current = Number(value) || 0;
    const next = clamp(current + dir * step);
    setDraft(String(next));
    ref.current?.focus();
    if (next === value) return; // already at the limit
    onCommit(next);
  }

  return (
    <label className="f" data-tip={hint || undefined} data-tip-below="">
      <span className="lbl">{label}</span>
      <span className="box" style={{ width }}>
        {prefix && <span className="fix">{prefix}</span>}
        <input
          ref={ref}
          type="text"
          inputMode="decimal"
          value={draft}
          placeholder={placeholder}
          onFocus={(e) => {
            setEditing(true);
            setDraft(value === '' || value == null ? '' : String(value));
            requestAnimationFrame(() => e.target.select());
          }}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={(e) => {
            setEditing(false);
            // Read the element, not `draft`: if the edit and the blur land in
            // the same tick there has been no re-render, so the state captured
            // by this closure is one step behind what the user actually typed.
            commit(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.currentTarget.blur();
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              bump(1);
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              bump(-1);
            } else if (e.key === 'Escape') {
              setDraft(toText(value));
              e.currentTarget.blur();
            }
          }}
        />
        {suffix && <span className="fix">{suffix}</span>}
        <span className="steps">
          <button type="button" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => bump(1)} aria-label={`Increase ${label}`}>
            <Chevron up />
          </button>
          <button type="button" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => bump(-1)} aria-label={`Decrease ${label}`}>
            <Chevron />
          </button>
        </span>
      </span>

      <style jsx>{`
        .f {
          display: flex;
          flex-direction: column;
          gap: 5px;
          cursor: default;
        }
        .lbl {
          font-size: 0.66rem;
          font-weight: 700;
          letter-spacing: 0.07em;
          text-transform: uppercase;
          color: var(--fg-2);
          white-space: nowrap;
        }
        .box {
          display: flex;
          align-items: center;
          gap: 3px;
          height: 32px;
          padding: 0 4px 0 9px;
          background: var(--s3);
          border: 1px solid var(--b2);
          border-radius: 7px;
          box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.18);
          transition: border-color 0.14s, background 0.14s, box-shadow 0.14s;
        }
        .box:hover {
          border-color: var(--b2);
        }
        .box:focus-within {
          background: var(--s1);
          border-color: var(--accent-border);
          box-shadow: 0 0 0 3px var(--accent-dim);
        }
        .fix {
          font-size: 0.74rem;
          font-weight: 600;
          color: var(--fg-2);
          user-select: none;
          flex-shrink: 0;
        }
        input {
          flex: 1;
          min-width: 0;
          background: none;
          border: none;
          outline: none;
          padding: 0;
          font-family: var(--font-mono);
          font-size: 0.79rem;
          font-variant-numeric: tabular-nums;
          color: var(--fg);
          text-align: right;
        }
        input::placeholder {
          color: var(--fg-3);
          opacity: 0.7;
        }
        .steps {
          display: flex;
          flex-direction: column;
          gap: 1px;
          margin-left: 3px;
          opacity: 0;
          transition: opacity 0.13s;
          flex-shrink: 0;
        }
        .box:hover .steps,
        .box:focus-within .steps {
          opacity: 1;
        }
        .steps button {
          width: 16px;
          height: 12px;
          display: grid;
          place-items: center;
          padding: 0;
          background: none;
          border: none;
          border-radius: 3px;
          color: var(--fg-3);
          cursor: pointer;
          transition: color 0.1s, background 0.1s;
        }
        .steps button:hover {
          color: var(--fg);
          background: var(--s4);
        }
      `}</style>
    </label>
  );
}

function Chevron({ up }) {
  return (
    <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round">
      <path d={up ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} />
    </svg>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Text field
// ─────────────────────────────────────────────────────────────────────────────

export function TextField({ label, value, onChange, placeholder, width = 150, icon }) {
  return (
    <label className="f">
      <span className="lbl">{label}</span>
      <span className="box" style={{ width }}>
        {icon && <span className="ico">{icon}</span>}
        <input value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
        {value && (
          <button type="button" className="clr" onClick={() => onChange('')} aria-label="Clear">
            ×
          </button>
        )}
      </span>
      <style jsx>{`
        .f {
          display: flex;
          flex-direction: column;
          gap: 5px;
        }
        .lbl {
          font-size: 0.66rem;
          font-weight: 700;
          letter-spacing: 0.07em;
          text-transform: uppercase;
          color: var(--fg-2);
          white-space: nowrap;
        }
        .box {
          display: flex;
          align-items: center;
          gap: 6px;
          height: 32px;
          padding: 0 8px;
          background: var(--s3);
          border: 1px solid var(--b2);
          border-radius: 7px;
          box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.18);
          transition: border-color 0.14s, background 0.14s, box-shadow 0.14s;
        }
        .box:hover {
          border-color: var(--b2);
        }
        .box:focus-within {
          background: var(--s1);
          border-color: var(--accent-border);
          box-shadow: 0 0 0 3px var(--accent-dim);
        }
        .ico {
          display: flex;
          color: var(--fg-3);
          flex-shrink: 0;
        }
        input {
          flex: 1;
          min-width: 0;
          background: none;
          border: none;
          outline: none;
          padding: 0;
          font-size: 0.79rem;
          color: var(--fg);
        }
        input::placeholder {
          color: var(--fg-3);
          opacity: 0.75;
        }
        .clr {
          background: none;
          border: none;
          color: var(--fg-3);
          cursor: pointer;
          font-size: 0.95rem;
          line-height: 1;
          padding: 0 2px;
        }
        .clr:hover {
          color: var(--fg);
        }
      `}</style>
    </label>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Select
// ─────────────────────────────────────────────────────────────────────────────

export function SelectField({ label, value, onChange, options, width = 130 }) {
  return (
    <label className="f">
      <span className="lbl">{label}</span>
      <span className="box" style={{ width }}>
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <span className="arrow">
          <Chevron />
        </span>
      </span>
      <style jsx>{`
        .f {
          display: flex;
          flex-direction: column;
          gap: 5px;
        }
        .lbl {
          font-size: 0.66rem;
          font-weight: 700;
          letter-spacing: 0.07em;
          text-transform: uppercase;
          color: var(--fg-2);
          white-space: nowrap;
        }
        .box {
          position: relative;
          display: flex;
          align-items: center;
          height: 32px;
          background: var(--s3);
          border: 1px solid var(--b2);
          border-radius: 7px;
          box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.18);
          transition: border-color 0.14s, background 0.14s, box-shadow 0.14s;
        }
        .box:hover {
          border-color: var(--b2);
        }
        .box:focus-within {
          background: var(--s1);
          border-color: var(--accent-border);
          box-shadow: 0 0 0 3px var(--accent-dim);
        }
        select {
          appearance: none;
          -webkit-appearance: none;
          -moz-appearance: none;
          width: 100%;
          height: 100%;
          padding: 0 26px 0 9px;
          background: none;
          border: none;
          outline: none;
          font-size: 0.79rem;
          color: var(--fg);
          cursor: pointer;
        }
        select option {
          background: var(--s2);
          color: var(--fg);
        }
        .arrow {
          position: absolute;
          right: 8px;
          display: flex;
          color: var(--fg-3);
          pointer-events: none;
        }
        .box:hover .arrow {
          color: var(--fg-2);
        }
      `}</style>
    </label>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Segmented control
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Pill group. `multi` turns it into a toggle set; otherwise it behaves like a
 * radio group. Options are `{ value, label, tone }`.
 */
export function Segmented({ label, options, value, onChange, multi = false }) {
  const selected = multi ? new Set(value) : null;

  function pick(v) {
    if (!multi) return onChange(v);
    const next = new Set(selected);
    if (next.has(v)) next.delete(v);
    else next.add(v);
    // Never let the user empty the set — an empty filter returns nothing and
    // looks like a bug rather than a choice.
    if (next.size === 0) return;
    onChange(options.filter((o) => next.has(o.value)).map((o) => o.value));
  }

  return (
    <div className="f">
      {label && <span className="lbl">{label}</span>}
      <div className="grp" role={multi ? 'group' : 'radiogroup'}>
        {options.map((o) => {
          const on = multi ? selected.has(o.value) : value === o.value;
          return (
            <button
              key={o.value}
              type="button"
              className={`seg ${on ? 'on' : ''}`}
              style={on && o.tone ? { '--seg': o.tone } : undefined}
              onClick={() => pick(o.value)}
              aria-pressed={on}
              data-tip={o.hint || undefined}
              data-tip-below=""
            >
              {o.label}
            </button>
          );
        })}
      </div>
      <style jsx>{`
        .f {
          display: flex;
          flex-direction: column;
          gap: 5px;
        }
        .lbl {
          font-size: 0.66rem;
          font-weight: 700;
          letter-spacing: 0.07em;
          text-transform: uppercase;
          color: var(--fg-2);
          white-space: nowrap;
        }
        .grp {
          display: flex;
          height: 32px;
          padding: 3px;
          gap: 2px;
          background: var(--s3);
          border: 1px solid var(--b2);
          border-radius: 7px;
          box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.18);
        }
        .seg {
          --seg: var(--accent);
          padding: 0 11px;
          background: none;
          border: none;
          border-radius: 5px;
          font-size: 0.74rem;
          font-weight: 500;
          color: var(--fg-3);
          cursor: pointer;
          white-space: nowrap;
          transition: color 0.13s, background 0.13s;
        }
        .seg:hover:not(.on) {
          color: var(--fg-2);
          background: var(--s3);
        }
        .seg.on {
          background: color-mix(in srgb, var(--seg) 20%, transparent);
          color: var(--seg);
          font-weight: 650;
          box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--seg) 40%, transparent);
        }
      `}</style>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Star threshold picker
// ─────────────────────────────────────────────────────────────────────────────

/** Click a star to set the minimum rating. Clicking the current value clears to 1. */
/**
 * Minimum rating filter.
 *
 * A two-way toggle rather than a row of five stars, because the scale behind it
 * is a two-way split — offering five levels of "minimum" implies four
 * distinctions the data cannot make. `value` stays numeric so the filter, the
 * backtest rules and the stored preferences keep their existing contract.
 */
/** The option that reads as active, clamped to the scale actually on offer. */
const active = (value) => Math.min(Math.max(Number(value) || 1, 1), RATING_BANDS);

export function StarPicker({ label, value, onChange }) {
  return (
    <div className="f">
      <span className="lbl">{label}</span>
      <div className="box">
        {Array.from({ length: RATING_BANDS }, (_, k) => k + 1).map((n) => (
          <button
            key={n}
            type="button"
            // Exactly one option reads as active. `value >= n` lit every option
            // at or below the setting, so "All" stayed highlighted while only
            // the top grade was showing.
            className={`opt ${active(value) === n ? 'on' : ''}`}
            onClick={() => onChange(n)}
            aria-pressed={active(value) === n}
            data-tip={
              n === 1
                ? 'Show every graded setup'
                : n === RATING_BANDS
                  ? `Show only ${RATING_LABEL[n]} setups`
                  : `Show ${RATING_LABEL[n]} and better`
            }
            data-tip-below=""
          >
            {n === 1 ? 'All' : RATING_LABEL[n]}
          </button>
        ))}
      </div>
      <style jsx>{`
        .f {
          display: flex;
          flex-direction: column;
          gap: 5px;
        }
        .lbl {
          font-size: 0.66rem;
          font-weight: 700;
          letter-spacing: 0.07em;
          text-transform: uppercase;
          color: var(--fg-2);
          white-space: nowrap;
        }
        .box {
          display: flex;
          align-items: center;
          gap: 2px;
          height: 32px;
          padding: 0 4px;
          background: var(--s2);
          border: 1px solid var(--b1);
          border-radius: 7px;
          transition: border-color 0.14s;
        }
        .box:hover {
          border-color: var(--b2);
        }
        .opt {
          height: 24px;
          padding: 0 9px;
          background: none;
          border: none;
          border-radius: 5px;
          cursor: pointer;
          color: var(--fg-3);
          font-size: 0.7rem;
          font-weight: 600;
          letter-spacing: 0.03em;
          white-space: nowrap;
          transition: color 0.11s, background 0.11s;
        }
        .opt.on {
          color: var(--fg);
          background: var(--s4);
        }
        .opt:hover {
          color: var(--fg);
        }
      `}</style>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Value helpers
// ─────────────────────────────────────────────────────────────────────────────

/** 1500000 -> "1.5M". Used for the dollar-volume field's resting display. */
export function compactNumber(v) {
  if (!Number.isFinite(v) || v === 0) return String(v ?? '');
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${trim(v / 1e9)}B`;
  if (abs >= 1e6) return `${trim(v / 1e6)}M`;
  if (abs >= 1e3) return `${trim(v / 1e3)}K`;
  return String(v);
}

const trim = (n) => String(Math.round(n * 100) / 100);

/** Accepts "1.5m", "1,500,000", "2K" and plain numbers. */
export function parseCompact(s) {
  const raw = String(s).trim().replace(/[$,\s]/g, '');
  if (!raw) return NaN;
  const m = /^(-?[\d.]+)\s*([kmb])?$/i.exec(raw);
  if (!m) return NaN;
  const n = Number(m[1]);
  if (Number.isNaN(n)) return NaN;
  const mult = { k: 1e3, m: 1e6, b: 1e9 }[(m[2] ?? '').toLowerCase()] ?? 1;
  return n * mult;
}

export function SearchIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-3.5-3.5" />
    </svg>
  );
}
