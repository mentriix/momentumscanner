export default function LoadingSpinner({ status, done, total, phase }) {
  const pct    = total > 0 ? Math.round((done / total) * 100) : 0;
  const isHist = phase === 'history';

  return (
    <div className="wrap">
      <div className="top">
        <span className="ring" />
        <span className="msg">{status || 'Initializing…'}</span>
      </div>

      {total > 0 && (
        <>
          {/* Two-phase label */}
          <div className="phases">
            <span className={`phase ${!isHist ? 'active' : 'done'}`}>
              {!isHist ? '●' : '✓'} Pre-filter quotes
            </span>
            <span className="arrow">→</span>
            <span className={`phase ${isHist ? 'active' : 'idle'}`}>
              {isHist ? '●' : '○'} Fetch history
            </span>
          </div>

          <div className="track">
            <div className="fill" style={{ width: `${pct}%` }} />
          </div>
          <div className="counters">
            <span>{done.toLocaleString()} / {total.toLocaleString()}</span>
            <span className="pct">{pct}%</span>
          </div>
        </>
      )}

      <style jsx>{`
        .wrap {
          padding: 32px 0 24px;
          display: flex;
          flex-direction: column;
          gap: 12px;
          max-width: 420px;
        }
        .top {
          display: flex;
          align-items: center;
          gap: 10px;
        }
        .ring {
          flex-shrink: 0;
          width: 14px; height: 14px;
          border: 2px solid var(--b2);
          border-top-color: var(--accent);
          border-radius: 50%;
          animation: spin 0.7s linear infinite;
        }
        .msg { font-size: 0.8rem; color: var(--fg-2); }

        .phases {
          display: flex;
          align-items: center;
          gap: 8px;
          font-size: 0.7rem;
          font-family: var(--font-mono);
        }
        .phase       { color: var(--fg-3); }
        .phase.active { color: var(--accent); font-weight: 600; }
        .phase.done   { color: var(--green); }
        .arrow        { color: var(--fg-3); }

        .track {
          width: 100%;
          height: 2px;
          background: var(--b1);
          border-radius: 99px;
          overflow: hidden;
        }
        .fill {
          height: 100%;
          background: var(--accent);
          border-radius: 99px;
          transition: width 0.25s ease;
        }
        .counters {
          display: flex;
          justify-content: space-between;
          font-size: 0.68rem;
          font-family: var(--font-mono);
          color: var(--fg-3);
        }
        .pct { color: var(--accent); font-weight: 600; }
        @keyframes spin { to { transform: rotate(360deg); } }
      `}</style>
    </div>
  );
}
