/**
 * Data screen — the local store, the provider chain, and the universe filter.
 *
 * This is where the speed comes from, so it says so plainly: history is
 * downloaded once and then extended incrementally, and every scan afterwards
 * reads from disk with no network at all.
 */

import { useEffect, useState } from 'react';
import Shell from '../components/Shell';
import { Stat, Progress, Empty } from '../components/bits';
import { api, fmt, useBridge, onProgress } from '../ui/api';
import { NumField, compactNumber, parseCompact } from '../components/controls';

export default function DataPage() {
  const [status, setStatus] = useState(null);
  const [settings, setSettings] = useState(null);
  const [health, setHealth] = useState(null);
  const [busy, setBusy] = useState(null);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState(null);
  const [limit, setLimit] = useState(0);
  const bridge = useBridge();

  useEffect(() => onProgress(setProgress), []);

  const refresh = () =>
    api
      .status()
      .then((s) => {
        setStatus(s);
        setSettings(s.settings);
      })
      .catch((e) => setError(e.message));

  useEffect(() => {
    if (bridge === true) refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge]);

  async function act(name, fn, successMsg) {
    setBusy(name);
    setError(null);
    setMessage(null);
    try {
      const res = await fn();
      if (successMsg) setMessage(typeof successMsg === 'function' ? successMsg(res) : successMsg);
      await refresh();
      return res;
    } catch (e) {
      setError(e.message);
      return null;
    } finally {
      setBusy(null);
      setProgress(null);
    }
  }

  const saveField = (patch) => {
    setSettings((s) => ({ ...s, ...patch }));
    api.saveSettings(patch).catch((e) => setError(e.message));
  };

  const saveKey = (key, value) => {
    setSettings((s) => ({ ...s, apiKeys: { ...s.apiKeys, [key]: value } }));
    api.saveSettings({ apiKeys: { [key]: value } }).catch((e) => setError(e.message));
  };

  if (bridge === false) {
    return (
      <Shell title="Data">
        <Empty title="Engine not attached">Open the desktop app to manage the local data store.</Empty>
      </Shell>
    );
  }

  const st = status?.store;

  return (
    <Shell title="Data">
      {error && <div className="banner err">{error}</div>}
      {message && <div className="banner info">{message}</div>}
      {busy && <Progress progress={progress} label="Working…" />}

      <section className="card pad">
        <div className="shead">
          <div>
            <h3>Local store</h3>
            <p className="sub">
              Daily bars live on disk. The first sync downloads history; later syncs only fetch the bars that are
              new, which is why a full scan takes under a second.
            </p>
          </div>
          <div className="acts">
            <NumField
              label="Limit to top N"
              value={limit}
              onCommit={setLimit}
              min={0}
              step={250}
              width={118}
              placeholder="all"
              hint="Sync only the N most liquid symbols. Leave empty for the whole universe."
            />
            <button
              className="btn primary"
              disabled={Boolean(busy)}
              onClick={() =>
                act(
                  'sync',
                  () => api.sync({ limit: limit || undefined }),
                  (r) => `Sync complete: ${r.created} new, ${r.updated} updated, ${r.skipped} already current — ${r.elapsedSec}s.`,
                )
              }
            >
              {busy === 'sync' ? <><span className="spin" /> Syncing</> : 'Sync now'}
            </button>
            <button
              className="btn"
              disabled={Boolean(busy)}
              onClick={() =>
                act(
                  'full',
                  () => api.sync({ full: true, limit: limit || undefined }),
                  (r) => `Full rebuild done: ${r.created + r.updated} symbols, ${r.elapsedSec}s.`,
                )
              }
            >
              Rebuild full history
            </button>
          </div>
        </div>

        {st && (
          <div className="stats">
            <Stat label="Symbols" value={fmt.int(st.symbols)} />
            <Stat label="Bars" value={fmt.int(st.totalBars)} />
            <Stat label="On disk" value={fmt.bytes(st.bytes)} />
            <Stat label="Coverage" value={st.firstDay ? `${daysBetween(st.firstDay, st.lastDay)} d` : '—'} sub={st.lastDay ? `through ${isoOf(st.lastDay)}` : ''} />
            <Stat label="Stale" value={fmt.int(st.staleSymbols)} sub="older than 5 days" tone={st.staleSymbols > 0 ? 'neg' : undefined} />
            <Stat label="Last sync" value={fmt.ago(st.lastSync)} />
          </div>
        )}

        <div className="minor">
          <button className="btn" onClick={() => api.openDataDir()}>
            Open data folder
          </button>
          <button
            className="btn"
            disabled={Boolean(busy)}
            onClick={() => act('universe', () => api.refreshUniverse(), (r) => `Symbol directory refreshed: ${r.symbols} listings.`)}
          >
            Refresh symbol list
          </button>
          <button
            className="btn danger"
            disabled={Boolean(busy)}
            onClick={() => act('prune', () => api.prune(), (r) => `Removed ${r.removed} symbols no longer in the universe.`)}
          >
            Prune store
          </button>
        </div>
      </section>

      <div className="grid2">
        <section className="card pad">
          <h3>Universe filter</h3>
          <p className="sub">Which listings get history downloaded. Tighter filters mean faster syncs.</p>

          {settings && (
            <>
              <div className="row">
                <NumField label="Min price" value={settings.minPrice} onCommit={(v) => saveField({ minPrice: v })} min={0} prefix="$" width={92} />
                <NumField
                  label="Min $ volume"
                  value={settings.minDollarVolume}
                  onCommit={(v) => saveField({ minDollarVolume: v })}
                  min={0}
                  step={500000}
                  prefix="$"
                  width={110}
                  format={compactNumber}
                  parse={parseCompact}
                />
                <NumField
                  label="Min market cap"
                  value={settings.minMarketCap}
                  onCommit={(v) => saveField({ minMarketCap: v })}
                  min={0}
                  step={50000000}
                  prefix="$"
                  width={118}
                  format={compactNumber}
                  parse={parseCompact}
                />
                <NumField label="History" value={settings.historyYears} onCommit={(v) => saveField({ historyYears: v })} min={1} max={15} suffix="yr" width={88} />
              </div>

              <div className="row">
                <div className="chips">
                  {['nasdaq', 'nyse', 'amex'].map((ex) => (
                    <button
                      key={ex}
                      className={`chip ${settings.exchanges.includes(ex) ? 'on' : ''}`}
                      onClick={() =>
                        saveField({
                          exchanges: settings.exchanges.includes(ex)
                            ? settings.exchanges.filter((v) => v !== ex)
                            : [...settings.exchanges, ex],
                        })
                      }
                    >
                      {ex.toUpperCase()}
                    </button>
                  ))}
                </div>
                <div className="field">
                  <label>Benchmark</label>
                  <input value={settings.benchmark} onChange={(e) => saveField({ benchmark: e.target.value.toUpperCase() })} style={{ width: 76 }} />
                </div>
                <NumField label="Concurrency" value={settings.concurrency} onCommit={(v) => saveField({ concurrency: v })} min={2} max={64} step={4} width={92} />
              </div>
            </>
          )}
        </section>

        <section className="card pad">
          <div className="shead">
            <div>
              <h3>Data providers</h3>
              <p className="sub">
                Tried in order; the next one takes over when a source fails. Yahoo and the Nasdaq public API need no
                key. A key unlocks faster paths — Alpaca fetches 150 symbols per request, Polygon returns the whole
                market for a session in one call.
              </p>
            </div>
            <button className="btn" disabled={Boolean(busy)} onClick={() => act('health', async () => setHealth(await api.providerHealth()), null)}>
              {busy === 'health' ? <><span className="spin" /> Testing</> : 'Test all'}
            </button>
          </div>

          {health && (
            <table className="grid" style={{ marginBottom: 12 }}>
              <tbody>
                {health.map((h) => (
                  <tr key={h.id}>
                    <td className="left mono">{h.id}</td>
                    <td className="left muted2" style={{ fontSize: '0.72rem' }}>{h.detail}</td>
                    <td>
                      <span className="tag" style={{ color: h.ok ? 'var(--green)' : 'var(--fg-3)', background: h.ok ? 'var(--green-dim)' : 'var(--s3)' }}>
                        {h.ok ? 'reachable' : 'unavailable'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {settings && (
            <>
              <div className="field" style={{ marginBottom: 10 }}>
                <label>Chain order (comma separated)</label>
                <input
                  value={settings.providers.join(', ')}
                  onChange={(e) => saveField({ providers: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })}
                />
              </div>
              <div className="keys">
                <KeyField label="Alpaca key" value={settings.apiKeys.alpaca} onSave={(v) => saveKey('alpaca', v)} />
                <KeyField label="Alpaca secret" value={settings.apiKeys.alpacaSecret} onSave={(v) => saveKey('alpacaSecret', v)} />
                <KeyField label="Polygon key" value={settings.apiKeys.polygon} onSave={(v) => saveKey('polygon', v)} />
                <KeyField label="Tiingo token" value={settings.apiKeys.tiingo} onSave={(v) => saveKey('tiingo', v)} />
              </div>
              <p className="fine">Keys are stored in plain text in the app's data folder on this machine and are only ever sent to the provider they belong to.</p>
            </>
          )}
        </section>
      </div>

      <section className="card pad">
        <div className="shead">
          <div>
            <h3>Star calibration</h3>
            <p className="sub">
              {status?.calibration
                ? status.calibration.usingModel
                  ? 'Ratings come from an evidence model fitted on backtested trades and validated on a holdout.'
                  : 'Ratings use composite-score bands from the last backtest.'
                : 'No calibration yet — ratings fall back to fixed thresholds and are marked uncalibrated everywhere they appear.'}
            </p>
          </div>
          {status?.calibration && (
            <button className="btn danger" disabled={Boolean(busy)} onClick={() => act('cal', () => api.clearCalibration(), 'Calibration cleared.')}>
              Clear calibration
            </button>
          )}
        </div>

        {status?.calibration && (
          <>
            <div className="stats">
              <Stat label="Trades" value={fmt.int(status.calibration.trades)} />
              <Stat label="Created" value={new Date(status.calibration.createdAt).toLocaleDateString()} />
              <Stat label="Source" value={status.calibration.usingModel ? 'evidence model' : 'score bands'} />
              <Stat
                label="Holdout separation"
                value={status.calibration.modelValidation ? `${status.calibration.modelValidation.holdoutSeparation}R` : '—'}
                tone={status.calibration.modelValidation?.holdoutSeparation > 0 ? 'pos' : 'neg'}
              />
              <Stat label="Monotonic" value={status.calibration.monotonic ? 'yes' : 'no'} />
            </div>
            <p className="fine">{status.calibration.modelNote ?? status.calibration.note}</p>
          </>
        )}
      </section>

      <style jsx>{`
        .pad {
          padding: 14px 16px;
          margin-bottom: 14px;
        }
        .shead {
          display: flex;
          align-items: flex-start;
          gap: 16px;
          margin-bottom: 14px;
        }
        .acts {
          margin-left: auto;
          display: flex;
          align-items: flex-end;
          gap: 8px;
        }
        .shead > :global(.btn) {
          margin-left: auto;
        }
        h3 {
          font-size: 0.86rem;
          font-weight: 640;
        }
        .sub {
          font-size: 0.74rem;
          color: var(--fg-3);
          margin-top: 3px;
          max-width: 620px;
          line-height: 1.6;
        }
        .stats {
          display: grid;
          grid-template-columns: repeat(6, 1fr);
          gap: 14px;
          padding: 12px;
          background: var(--s2);
          border-radius: var(--radius);
        }
        .minor {
          display: flex;
          gap: 8px;
          margin-top: 12px;
        }
        .grid2 {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 14px;
        }
        .row {
          display: flex;
          gap: 10px;
          flex-wrap: wrap;
          align-items: flex-end;
        }
        .row + .row {
          margin-top: 11px;
        }
        .chips {
          display: flex;
          gap: 4px;
        }
        .chip {
          height: 30px;
          padding: 0 11px;
          background: var(--s2);
          border: 1px solid var(--b1);
          border-radius: var(--radius);
          color: var(--fg-3);
          font-size: 0.72rem;
          font-weight: 600;
          cursor: pointer;
        }
        .chip.on {
          background: var(--accent-dim);
          border-color: var(--accent-border);
          color: var(--accent);
        }
        .keys {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 10px;
        }
        .fine {
          margin-top: 10px;
          font-size: 0.7rem;
          color: var(--fg-3);
          line-height: 1.6;
        }
      `}</style>
    </Shell>
  );
}

function KeyField({ label, value, onSave }) {
  const [v, setV] = useState(value ?? '');
  const [show, setShow] = useState(false);
  useEffect(() => setV(value ?? ''), [value]);
  return (
    <div className="field">
      <label>{label}</label>
      <div style={{ display: 'flex', gap: 4 }}>
        <input
          type={show ? 'text' : 'password'}
          value={v}
          placeholder="not set"
          onChange={(e) => setV(e.target.value)}
          onBlur={() => v !== value && onSave(v)}
          style={{ flex: 1, minWidth: 0 }}
        />
        <button className="btn" style={{ padding: '0 8px' }} onClick={() => setShow((s) => !s)} title={show ? 'Hide' : 'Show'}>
          {show ? '×' : '•'}
        </button>
      </div>
    </div>
  );
}

const isoOf = (day) => new Date(day * 86400000).toISOString().slice(0, 10);
const daysBetween = (a, b) => (Number.isFinite(a) && Number.isFinite(b) ? b - a : 0);
