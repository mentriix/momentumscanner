/**
 * Renderer-side client for the core engine.
 *
 * In the packaged app this talks to the worker through the preload bridge. When
 * the same pages are opened in a plain browser (`npm run dev` without Electron)
 * there is no bridge, so every call fails fast with an explanatory message
 * rather than hanging — the UI shows a banner instead of pretending to work.
 */

import { useEffect, useState } from 'react';

export const hasBridge = () => typeof window !== 'undefined' && Boolean(window.scanner);

/**
 * Bridge availability as render state.
 *
 * Reading `hasBridge()` during render breaks hydration: the exported HTML is
 * produced with no bridge, then the browser hydrates with one, and the two
 * trees disagree. This returns `null` until after mount, so the first client
 * render always matches the export and the truth arrives on the next paint.
 *
 * @returns {null|boolean} null while unknown, then true/false
 */
export function useBridge() {
  const [ready, setReady] = useState(null);
  useEffect(() => setReady(hasBridge()), []);
  return ready;
}

const NO_BRIDGE =
  'The analysis engine is only available inside the desktop app. Start it with `npm run app:dev` (development) or `npm run app` after `npm run build`.';

export async function call(method, args) {
  if (!hasBridge()) throw new Error(NO_BRIDGE);
  return window.scanner.call(method, args);
}

export function onProgress(handler) {
  if (!hasBridge()) return () => {};
  return window.scanner.onProgress(handler);
}

export const api = {
  status: () => call('status'),
  getSettings: () => call('getSettings'),
  saveSettings: (patch) => call('saveSettings', patch),
  revealKey: (name) => call('revealKey', name),
  resetSettings: () => call('resetSettings'),
  providerHealth: () => call('providerHealth'),
  refreshUniverse: () => call('refreshUniverse'),
  sync: (args) => call('sync', args),
  scan: (args) => call('scan', args),
  detail: (symbol, bars) => call('detail', { symbol, bars }),
  backtest: (args) => call('backtest', args),
  backtestSummary: (name) => call('backtestSummary', { name }),
  listBacktests: () => call('listBacktests'),
  deleteBacktest: (name) => call('deleteBacktest', name),
  edge: (args) => call('edge', args),
  calibrate: (args) => call('calibrate', args),
  clearCalibration: () => call('clearCalibration'),
  prune: () => call('prune'),
  validateStore: () => call('validateStore'),
  getPrefs: () => call('getPrefs'),
  putPrefs: (all) => call('putPrefs', all),
  info: () => (hasBridge() ? window.scanner.info() : Promise.resolve({ version: 'dev', dataDir: '-', dev: true })),
  openDataDir: () => (hasBridge() ? window.scanner.openDataDir() : null),
  openExternal: (url) => (hasBridge() ? window.scanner.openExternal(url) : window.open(url, '_blank', 'noreferrer')),
  setTheme: (theme) => (hasBridge() && window.scanner.setTheme ? window.scanner.setTheme(theme) : null),
  win: (what) => (hasBridge() && window.scanner.win ? window.scanner.win(what) : null),
  isMaximized: () => (hasBridge() && window.scanner.isMaximized ? window.scanner.isMaximized() : Promise.resolve(false)),
  onWindowState: (handler) => (hasBridge() && window.scanner.onWindowState ? window.scanner.onWindowState(handler) : () => {}),
};

// ── Formatting helpers shared across the UI ─────────────────────────────────

export const fmt = {
  money: (v) => (Number.isFinite(v) ? `$${v.toFixed(2)}` : '—'),
  pct: (v, dp = 1) => (Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(dp)}%` : '—'),
  plain: (v, dp = 1) => (Number.isFinite(v) ? v.toFixed(dp) : '—'),
  r: (v) => (Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(2)}R` : '—'),
  int: (v) => (Number.isFinite(v) ? Math.round(v).toLocaleString() : '—'),
  vol: (v) =>
    !Number.isFinite(v)
      ? '—'
      : v >= 1e9
        ? `$${(v / 1e9).toFixed(2)}B`
        : v >= 1e6
          ? `$${(v / 1e6).toFixed(1)}M`
          : `$${(v / 1e3).toFixed(0)}K`,
  bytes: (b) =>
    !Number.isFinite(b) ? '—' : b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${(b / 1e3).toFixed(0)} KB`,
  ago: (ts) => {
    if (!ts) return 'never';
    const s = (Date.now() - ts) / 1000;
    if (s < 90) return 'just now';
    if (s < 5400) return `${Math.round(s / 60)} min ago`;
    if (s < 172800) return `${Math.round(s / 3600)} h ago`;
    return `${Math.round(s / 86400)} d ago`;
  },
};

export const tradingViewUrl = (symbol, exchange) =>
  `https://www.tradingview.com/chart/?symbol=${(exchange || 'NASDAQ').toUpperCase()}:${symbol.replace('.', '.')}`;

export const SETUP_LABEL = {
  VCP: 'Volatility Contraction',
  FLAT_BASE: 'Flat Base',
  CUP_HANDLE: 'Cup & Handle',
  HTF: 'High Tight Flag',
  EP: 'Episodic Pivot',
  MA_PULLBACK: 'MA Pullback',
  POCKET_PIVOT: 'Pocket Pivot',
  INSIDE_COIL: 'Inside Coil',
};

/**
 * How a star rating was arrived at. Mirrors STAR_SOURCE in core/scoring.js —
 * duplicated rather than imported because that module pulls in node:fs.
 */
export const STAR_SOURCE_LABEL = {
  model: 'banded by measured expected return',
  'model:partial': 'measured expectancy, graded on the ranking because bands were merged',
  'calibrated:type': 'score bands measured for this setup',
  calibrated: 'score bands measured across all setups',
  default: 'quality ranking across everything the scanner looks at',
  unmeasured: 'no historical trades for this setup or state',
};

const CALIBRATED_SOURCES = new Set(['model', 'model:partial', 'calibrated', 'calibrated:type']);
export const isCalibratedSource = (source) => CALIBRATED_SOURCES.has(source);

export const STATE_LABEL = {
  TRIGGERED: 'Breaking out',
  IMMINENT: 'About to break',
  FORMING: 'Building',
  EXTENDED: 'Extended',
};
