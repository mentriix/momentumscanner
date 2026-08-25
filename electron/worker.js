/**
 * Core worker.
 *
 * All scanning, syncing and backtesting happens here, on a single long-lived
 * worker thread. Two reasons it is one thread rather than a pool:
 *
 *   - the dataset cache (a few hundred MB of price columns) is loaded once and
 *     stays warm, so the second scan is instant;
 *   - the main process stays free to paint, so a 35-second backtest never
 *     freezes the window.
 *
 * Protocol over postMessage:
 *   in   { id, method, args }
 *   out  { id, type: 'progress' | 'result' | 'error', ... }
 */

import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';

import { setDataRoot, paths, getSettings, saveSettings, resetSettings } from '../core/config.js';
import { syncHistory, storeStatus, selectSymbols, pruneStore } from '../core/sync.js';
import { runScan, symbolDetail } from '../core/scanner.js';
import { runBacktest } from '../core/backtest/engine.js';
import { mineEdges } from '../core/backtest/edge.js';
import { calibrateStars, readCalibration, clearCalibration } from '../core/backtest/calibrate.js';
import { fitWeights } from '../core/backtest/optimize.js';
import { fitModel } from '../core/backtest/model.js';
import { healthAll, PROVIDER_INFO } from '../core/providers/index.js';
import { fetchUniverse, cachedUniverse } from '../core/universe.js';
import { clearDatasetCache } from '../core/dataset.js';
import { DETECTORS } from '../core/patterns/detectors.js';
import { STATE } from '../core/patterns/common.js';

if (workerData?.dataRoot) setDataRoot(workerData.dataRoot);

/** Jobs the renderer can invoke. Each receives (args, emit). */
const METHODS = {
  // ── Fast, synchronous ──────────────────────────────────────────────────
  status: () => ({
    store: storeStatus(),
    calibration: summarizeCalibration(readCalibration()),
    settings: getSettings(),
    detectors: DETECTORS.map((d) => ({ id: d.id, label: d.label })),
    states: Object.values(STATE),
    providers: PROVIDER_INFO,
    dataDir: paths.bars,
  }),

  getSettings: () => getSettings(),
  saveSettings: (patch) => {
    const next = saveSettings(patch);
    clearDatasetCache();
    return next;
  },
  resetSettings: () => resetSettings(),

  listBacktests: () => {
    try {
      return fs
        .readdirSync(paths.backtests)
        .filter((f) => f.endsWith('.json'))
        .map((f) => {
          const st = fs.statSync(path.join(paths.backtests, f));
          return { name: f.replace(/\.json$/, ''), bytes: st.size, modified: st.mtimeMs };
        })
        .sort((a, b) => b.modified - a.modified);
    } catch {
      return [];
    }
  },

  deleteBacktest: (name) => {
    fs.unlinkSync(path.join(paths.backtests, `${sanitize(name)}.json`));
    return true;
  },

  clearCalibration: () => {
    clearCalibration();
    return true;
  },

  universe: () => cachedUniverse().length,

  /**
   * Interface preferences.
   *
   * These cannot live in localStorage: the packaged app serves its UI from a
   * loopback server on a port chosen at random each launch, so the page origin
   * — and with it every web-storage bucket — is different every time. Keeping
   * them on disk beside the market data makes them genuinely persistent.
   */
  getPrefs: () => {
    try {
      return JSON.parse(fs.readFileSync(paths.uiPrefs, 'utf8'));
    } catch {
      return {};
    }
  },

  putPrefs: (all) => {
    fs.writeFileSync(paths.uiPrefs, JSON.stringify(all ?? {}, null, 2));
    return true;
  },

  // ── Long-running ───────────────────────────────────────────────────────
  providerHealth: () => healthAll(),

  refreshUniverse: async () => {
    const u = await fetchUniverse({ force: true });
    return { symbols: u.length };
  },

  sync: async (args, emit) => {
    const opts = { full: Boolean(args?.full), onProgress: emit };
    if (args?.limit) {
      const sel = await selectSymbols({ onProgress: emit });
      opts.symbols = sel.selected
        .slice()
        .sort((a, b) => (b.dollarVol || 0) - (a.dollarVol || 0))
        .slice(0, args.limit)
        .map((s) => s.symbol);
    }
    const res = await syncHistory(opts);
    clearDatasetCache();
    return res;
  },

  scan: (args, emit) => runScan({ ...(args ?? {}), onProgress: emit }),

  detail: (args) => symbolDetail(String(args?.symbol ?? '').toUpperCase(), { bars: args?.bars ?? 260 }),

  backtest: (args, emit) => {
    const res = runBacktest({ ...(args ?? {}), onProgress: emit });
    const name = sanitize(args?.save || `run-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}`);
    fs.writeFileSync(path.join(paths.backtests, `${name}.json`), JSON.stringify(res));
    // Trades are large; the renderer only needs the summary plus a sample.
    return { name, meta: res.meta, stats: res.stats, curve: res.portfolio.curve, sampleTrades: res.trades.slice(0, 400) };
  },

  backtestSummary: (args) => {
    const res = loadRun(args?.name);
    return { name: args?.name, meta: res.meta, stats: res.stats, curve: res.portfolio.curve, sampleTrades: res.trades.slice(0, 400) };
  },

  edge: (args) => {
    const res = loadRun(args?.name);
    return mineEdges(res.trades, { minSample: args?.minSample ?? 40, holdoutPct: args?.holdoutPct ?? 30 });
  },

  calibrate: (args, emit) => {
    const res = loadRun(args?.name);
    emit?.({ phase: 'fit', message: 'Fitting scoring weights…' });
    const weights = fitWeights(res.trades);
    emit?.({ phase: 'model', message: 'Fitting evidence model…' });
    const model = fitModel(res.trades);
    emit?.({ phase: 'bands', message: 'Cutting star bands…' });
    const cal = calibrateStars(res.trades, {
      weights: weights.ok && weights.adopt ? weights.weights : null,
      model: model.ok ? model : null,
    });
    clearDatasetCache();
    return { weights, model, calibration: cal };
  },

  prune: () => {
    const uni = new Set(cachedUniverse().map((u) => u.symbol));
    const s = getSettings();
    uni.add(s.benchmark);
    uni.add(s.secondaryBenchmark);
    const removed = pruneStore([...uni]);
    clearDatasetCache();
    return { removed };
  },
};

function sanitize(name) {
  return String(name ?? 'run').replace(/[^A-Za-z0-9._-]/g, '_');
}

function loadRun(name) {
  const dir = paths.backtests;
  let file;
  if (name) {
    file = path.join(dir, `${sanitize(name)}.json`);
  } else {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    if (!files.length) throw new Error('No saved backtest yet — run one first.');
    files.sort((a, b) => fs.statSync(path.join(dir, b)).mtimeMs - fs.statSync(path.join(dir, a)).mtimeMs);
    file = path.join(dir, files[0]);
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function summarizeCalibration(cal) {
  if (!cal) return null;
  return {
    createdAt: cal.createdAt,
    trades: cal.trades,
    starCuts: cal.starCuts,
    monotonic: cal.monotonic,
    note: cal.note,
    usingModel: Boolean(cal.model?.adopt),
    modelValidation: cal.model?.validation ?? cal.modelRejected?.validation ?? null,
    modelNote: cal.model?.note ?? cal.modelRejected?.note ?? null,
    starStats: cal.model?.adopt ? cal.model.starStats : cal.stars,
    weightsAdopted: Boolean(cal.weights),
  };
}

// ─────────────────────────────────────────────────────────────────────────────

parentPort.on('message', async (msg) => {
  const { id, method, args } = msg ?? {};
  const fn = METHODS[method];
  if (!fn) {
    parentPort.postMessage({ id, type: 'error', message: `Unknown method: ${method}` });
    return;
  }

  let lastEmit = 0;
  const emit = (payload) => {
    // Throttle progress so a tight loop cannot flood the IPC channel.
    const now = Date.now();
    if (now - lastEmit < 120 && payload?.phase !== 'done') return;
    lastEmit = now;
    parentPort.postMessage({ id, type: 'progress', payload });
  };

  try {
    const result = await fn(args, emit);
    parentPort.postMessage({ id, type: 'result', payload: result ?? null });
  } catch (err) {
    parentPort.postMessage({ id, type: 'error', message: err?.message ?? String(err), stack: err?.stack });
  }
});

parentPort.postMessage({ id: null, type: 'ready' });
