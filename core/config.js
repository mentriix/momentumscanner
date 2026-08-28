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

import { RATING_BANDS } from './ratings.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { defaultFilters } from './filters.js';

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

  // Re-cut the star scale whenever a sync changes the store. A calibration
  // describes one specific body of trades, so new bars date it; leaving the
  // rebuild to a button made "no calibration, stars are decoration" the normal
  // state of the app rather than the exceptional one.
  autoCalibrate: true,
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

  // Scan defaults — see core/filters.js. Defined once so the scanner UI, the
  // CLI and this file cannot drift apart the way they had.
  scan: defaultFilters(),
};

let _settings = null;

/** Set when settings.json existed but could not be parsed, so the UI can say so. */
let _settingsCorrupt = false;
export const settingsWereCorrupt = () => _settingsCorrupt;

export function getSettings() {
  if (_settings) return _settings;
  const read = readJsonSafe(paths.settings, null);
  _settingsCorrupt = Boolean(read.corrupt);
  _settings = read.value
    ? deepMerge(structuredClone(DEFAULT_SETTINGS), read.value)
    : structuredClone(DEFAULT_SETTINGS);

  // A minimum rating saved under the old five-band scale — a 3, 4 or 5 — asks
  // for something the scale no longer offers. Left alone it either empties the
  // table or quietly means the top band while the control shows otherwise, so
  // it is folded onto the nearest thing that still exists: anything above the
  // bottom band meant "be selective", and the top band is what that is now.
  const saved = _settings.scan?.minStars;
  if (Number.isFinite(saved) && saved > RATING_BANDS) _settings.scan.minStars = RATING_BANDS;

  return _settings;
}

export function saveSettings(patch) {
  const clean = scrubRedacted(patch ?? {});
  const next = deepMerge(getSettings(), clean);
  _settings = next;
  writeJsonAtomic(paths.settings, next);
  return next;
}

/**
 * Drop any API key that came back as the redaction placeholder.
 *
 * The renderer is shown bullets instead of key material, so a settings form
 * that saves without the user retyping would otherwise write the bullets over
 * the real credential. An unchanged field means "leave it alone".
 */
function scrubRedacted(patch) {
  if (!patch?.apiKeys) return patch;
  const apiKeys = {};
  for (const [k, v] of Object.entries(patch.apiKeys)) {
    if (v === REDACTED) continue;
    apiKeys[k] = v;
  }
  return { ...patch, apiKeys };
}

export function resetSettings() {
  _settings = structuredClone(DEFAULT_SETTINGS);
  _settingsCorrupt = false;
  writeJsonAtomic(paths.settings, _settings);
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

/**
 * The string a redacted key is shown as. Defined here so the worker and the
 * settings screen agree, and so `saveSettings` can recognise it coming back.
 */
export const REDACTED = '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022';

/**
 * Write JSON the way the bar store already writes bars: to a temporary file,
 * flushed, then renamed over the target.
 *
 * Only bars had this. settings.json, meta.json, ui-prefs.json, universe.json
 * and saved backtest runs were plain writeFileSync, and every reader of those
 * catches a parse failure and silently substitutes a default — so a crash or a
 * full disk mid-write did not produce an error, it produced an app that had
 * quietly forgotten the user's API keys and reset the provider chain.
 */
export function writeJsonAtomic(file, value, { pretty = true } = {}) {
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  return file;
}

/**
 * Read JSON, distinguishing "not there yet" from "there but broken".
 *
 * The difference matters: the first is normal on a fresh install, the second
 * means data was lost and the user should be told rather than quietly handed
 * defaults. The damaged file is preserved with a .corrupt suffix so it can be
 * inspected instead of being overwritten by the next successful write.
 */
export function readJsonSafe(file, fallback = null) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return { value: fallback, missing: true, corrupt: false };
  }
  try {
    return { value: JSON.parse(raw), missing: false, corrupt: false };
  } catch (err) {
    try {
      fs.copyFileSync(file, `${file}.corrupt`);
    } catch {
      /* best effort */
    }
    return { value: fallback, missing: false, corrupt: true, error: err.message };
  }
}

export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

export const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mscan-'));
