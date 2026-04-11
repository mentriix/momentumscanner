export default function FilterPanel({ filters, onChange, onScan, loading }) {
  function set(field, raw) {
    onChange({ ...filters, [field]: raw === '' ? '' : Number(raw) });
  }
  function toggle(field) {
    onChange({ ...filters, [field]: !filters[field] });
  }

  return (
    <div className="panel">
      {/* ── Row 1: base filters ── */}
      <div className="bar">

        {/* Price Min */}
        <Field label="Price Min">
          <InputAddon prefix="$">
            <input type="number" min="0" placeholder="0"
              value={filters.minPrice}
              onChange={e => set('minPrice', e.target.value)} />
          </InputAddon>
        </Field>

        {/* Price Max */}
        <Field label="Price Max">
          <InputAddon prefix="$">
            <input type="number" min="0" placeholder="0"
              value={filters.maxPrice}
              onChange={e => set('maxPrice', e.target.value)} />
          </InputAddon>
        </Field>

        <Divider />

        {/* ADR */}
        <Field label="Min ADR">
          <InputAddon suffix="%">
            <input type="number" min="0" step="0.5"
              value={filters.minADR}
              onChange={e => set('minADR', e.target.value)} />
          </InputAddon>
        </Field>

        {/* Dollar Volume */}
        <Field label="Min $ Vol">
          <InputAddon prefix="$">
            <input type="number" min="0" step="100000" className="wide"
              value={filters.minDollarVolume}
              onChange={e => set('minDollarVolume', e.target.value)} />
          </InputAddon>
        </Field>

        {/* Percentile */}
        <Field label="Percentile">
          <InputAddon suffix="–100">
            <input type="number" min="0" max="99"
              value={filters.percentileCutoff}
              onChange={e => set('percentileCutoff', e.target.value)} />
          </InputAddon>
        </Field>

        {/* Scan button — pushed right */}
        <button className={`btn ${loading ? 'busy' : ''}`} onClick={onScan} disabled={loading}>
          {loading ? <><Spinner /> Scanning</> : 'Scan Market'}
        </button>
      </div>

      {/* ── Row 2: Quillamaggie advanced filters ── */}
      <div className="adv">
        <span className="adv-label">Quillamaggie</span>

        {/* Stage 2 toggle */}
        <label className="toggle-wrap">
          <button
            type="button"
            role="switch"
            aria-checked={filters.requireStage2}
            className={`toggle ${filters.requireStage2 ? 'on' : ''}`}
            onClick={() => toggle('requireStage2')}
          />
          <span className="toggle-lbl">Stage 2 only</span>
        </label>

        <Divider />

        {/* Min RS Rating */}
        <Field label="Min RS Rating">
          <InputAddon suffix="/99">
            <input type="number" min="0" max="99" placeholder="0"
              value={filters.minRS}
              onChange={e => onChange({ ...filters, minRS: e.target.value === '' ? '' : Number(e.target.value) })} />
          </InputAddon>
        </Field>

        {/* Max dist from 52w high */}
        <Field label="Max % from High">
          <InputAddon suffix="%">
            <input type="number" max="0" step="5" placeholder="any"
              value={filters.maxDistFromHigh}
              onChange={e => onChange({ ...filters, maxDistFromHigh: e.target.value === '' ? '' : Number(e.target.value) })} />
          </InputAddon>
        </Field>
      </div>

      <style jsx>{`
        .panel {
          border-bottom: 1px solid var(--b1);
          margin-bottom: 20px;
        }
        .bar {
          display: flex;
          align-items: flex-end;
          flex-wrap: wrap;
          gap: 8px 12px;
          padding: 16px 0 14px;
        }
        .adv {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 8px 14px;
          padding: 10px 0 14px;
          border-top: 1px solid var(--b1);
        }
        .adv-label {
          font-size: 0.62rem;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.1em;
          color: var(--accent);
          opacity: 0.7;
          margin-right: 2px;
        }

        /* Toggle switch */
        .toggle-wrap {
          display: flex;
          align-items: center;
          gap: 7px;
          cursor: pointer;
          user-select: none;
        }
        .toggle {
          width: 30px;
          height: 16px;
          border-radius: 99px;
          background: var(--s3);
          border: 1px solid var(--b2);
          cursor: pointer;
          position: relative;
          transition: background 0.2s, border-color 0.2s;
          flex-shrink: 0;
          padding: 0;
        }
        .toggle::after {
          content: '';
          position: absolute;
          top: 2px;
          left: 2px;
          width: 10px;
          height: 10px;
          border-radius: 50%;
          background: var(--fg-3);
          transition: transform 0.2s, background 0.2s;
        }
        .toggle.on {
          background: var(--accent-dim);
          border-color: var(--accent);
        }
        .toggle.on::after {
          transform: translateX(14px);
          background: var(--accent);
        }
        .toggle-lbl {
          font-size: 0.75rem;
          color: var(--fg-2);
          white-space: nowrap;
        }

        .btn {
          margin-left: auto;
          height: 32px;
          padding: 0 20px;
          background: var(--accent);
          color: #fff;
          border: none;
          border-radius: var(--radius);
          font-size: 0.8rem;
          font-weight: 600;
          font-family: inherit;
          cursor: pointer;
          display: flex;
          align-items: center;
          gap: 7px;
          letter-spacing: 0.01em;
          transition: opacity 0.15s, transform 0.1s;
          box-shadow: 0 2px 8px rgba(79,140,245,0.25);
        }
        .btn:hover:not(:disabled) { opacity: 0.9; transform: translateY(-1px); box-shadow: 0 4px 14px rgba(79,140,245,0.35); }
        .btn:disabled { opacity: 0.4; cursor: not-allowed; box-shadow: none; }
      `}</style>
    </div>
  );
}

/* ── Sub-components ── */

function Field({ label, children }) {
  return (
    <div className="field">
      <span className="lbl">{label}</span>
      {children}
      <style jsx>{`
        .field { display: flex; flex-direction: column; gap: 4px; }
        .lbl {
          font-size: 0.68rem;
          font-weight: 600;
          color: var(--fg-3);
          text-transform: uppercase;
          letter-spacing: 0.07em;
        }
      `}</style>
    </div>
  );
}

function InputAddon({ prefix, suffix, children }) {
  return (
    <div className="wrap">
      {prefix && <span className="addon">{prefix}</span>}
      {children}
      {suffix && <span className="addon right">{suffix}</span>}
      <style jsx>{`
        .wrap {
          display: flex;
          align-items: stretch;
          height: 32px;
          background: var(--s2);
          border: 1px solid var(--b1);
          border-radius: var(--radius);
          overflow: hidden;
          transition: border-color 0.15s;
        }
        .wrap:focus-within { border-color: var(--accent); }
        .addon {
          display: flex;
          align-items: center;
          padding: 0 8px;
          background: var(--s3);
          color: var(--fg-3);
          font-size: 0.78rem;
          font-family: var(--font-mono);
          border-right: 1px solid var(--b1);
          user-select: none;
          white-space: nowrap;
        }
        .right { border-right: none; border-left: 1px solid var(--b1); }
        .wrap :global(input) {
          flex: 1;
          min-width: 0;
          width: 82px;
          background: transparent;
          border: none;
          outline: none;
          color: var(--fg);
          padding: 0 8px;
          font-size: 0.82rem;
          font-family: var(--font-mono);
        }
        .wrap :global(input.wide) { width: 120px; }
        .wrap :global(input::placeholder) { color: var(--fg-3); }
        .wrap :global(input[type=number]::-webkit-inner-spin-button),
        .wrap :global(input[type=number]::-webkit-outer-spin-button) { -webkit-appearance: none; }
        .wrap :global(input[type=number]) { -moz-appearance: textfield; }
      `}</style>
    </div>
  );
}

function Divider() {
  return (
    <div style={{ width: 1, height: 32, background: 'var(--b1)', alignSelf: 'flex-end' }} />
  );
}

function Spinner() {
  return (
    <>
      <span className="s" />
      <style jsx>{`
        .s {
          display: inline-block;
          width: 11px; height: 11px;
          border: 1.5px solid rgba(255,255,255,0.3);
          border-top-color: #fff;
          border-radius: 50%;
          animation: spin 0.7s linear infinite;
        }
        @keyframes spin { to { transform: rotate(360deg); } }
      `}</style>
    </>
  );
}
