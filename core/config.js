/**
 * Config + on-disk paths.
 *
 * Everything the app writes lives under one data root:
 *   <root>/bars/<SYMBOL>.msb     binary OHLCV history (see store.js)
 *   <root>/meta.json             per-symbol sync bookkeeping
 *   <root>/universe.json         cached symbol list
 *   <root>/settings.json         user settings (providers, API keys, scan defaults)
 *   <root>/ui-prefs.json         interface state: filters, sort, chart range
 *   <root>/calibration.json      score -> star mapping produced by the backtester
 *   <root>/backtests/*.json      saved backtest runs
 *
 * In Electron the root is app.getPath('userData'); headless (CLI) it is ./data.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

let ROOT = null;

export function setDataRoot(dir) {
  ROOT = dir;
  ensureDirs();
  return ROOT;
}

export function dataRoot() {
  if (!ROOT) {
    ROOT =
      process.env.MSCAN_DATA_DIR ||
      path.join(process.cwd(), 'data');
    ensureDirs();
  }
  return ROOT;
}

function ensureDirs() {
  for (const d of [ROOT, path.join(ROOT, 'bars'), path.join(ROOT, 'backtests'), path.join(ROOT, 'cache')]) {
    fs.mkdirSync(d, { recursive: true });
  }
}

export const paths = {
  get bars() { return path.join(dataRoot(), 'bars'); },
  get meta() { return path.join(dataRoot(), 'meta.json'); },
  get universe() { return path.join(dataRoot(), 'universe.json'); },
  get settings() { return path.join(dataRoot(), 'settings.json'); },
  get uiPrefs() { return path.join(dataRoot(), 'ui-prefs.json'); },
  get calibration() { return path.join(dataRoot(), 'calibration.json'); },
  get backtests() { return path.join(dataRoot(), 'backtests'); },
  get cache() { return path.join(dataRoot(), 'cache'); },
  bar: (symbol) => path.join(dataRoot(), 'bars', `${symbol.replace(/[^A-Z0-9._-]/gi, '_')}.msb`),
};

// ─────────────────────────────────────────────────────────────────────────────
// Settings
// ─────────────────────────────────────────────────────────────────────────────

export const DEFAULT_SETTINGS = {
  // Ordered provider chain. The first that can serve a request wins; on failure
  // the next is tried. Keys live in `apiKeys`.
  providers: ['yahoo', 'nasdaq'],
  apiKeys: { alpaca: '', alpacaSecret: '', polygon: '', tiingo: '' },

  // Universe
  exchanges: ['nasdaq', 'nyse', 'amex'],
  minMarketCap: 300_000_000,
  minPrice: 3,
  maxPrice: 0,               // 0 = no cap
  minDollarVolume: 3_000_000,
  includeETFs: false,

  // History
  historyYears: 3,           // how far back to sync
  benchmark: 'SPY',
  secondaryBenchmark: 'QQQ',

  // Networking
  concurrency: 24,
  batchDelayMs: 60,

  // Scan defaults
  scan: {
    minADR: 3,
    minRS: 70,
    requireTrendTemplate: false,
    minStars: 3,
    states: ['IMMINENT', 'TRIGGERED', 'FORMING'],
    setups: ['VCP', 'FLAT_BASE', 'CUP_HANDLE', 'HTF', 'EP', 'MA_PULLBACK', 'POCKET_PIVOT', 'INSIDE_COIL'],
    maxRiskPct: 12,          // reject setups whose stop is further than this from the pivot
  },
};

let _settings = null;

export function getSettings() {
  if (_settings) return _settings;
  try {
    const raw = JSON.parse(fs.readFileSync(paths.settings, 'utf8'));
    _settings = deepMerge(structuredClone(DEFAULT_SETTINGS), raw);
  } catch {
    _settings = structuredClone(DEFAULT_SETTINGS);
  }
  return _settings;
}

export function saveSettings(patch) {
  const next = deepMerge(getSettings(), patch ?? {});
  _settings = next;
  fs.writeFileSync(paths.settings, JSON.stringify(next, null, 2));
  return next;
}

export function resetSettings() {
  _settings = structuredClone(DEFAULT_SETTINGS);
  fs.writeFileSync(paths.settings, JSON.stringify(_settings, null, 2));
  return _settings;
}

function deepMerge(base, patch) {
  for (const [k, v] of Object.entries(patch ?? {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      base[k] = deepMerge(base[k], v);
    } else if (v !== undefined) {
      base[k] = v;
    }
  }
  return base;
}

export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

export const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mscan-'));
