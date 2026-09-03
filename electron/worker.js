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

import { setDataRoot, paths, getSettings, saveSettings, resetSettings, writeJsonAtomic, REDACTED } from '../core/config.js';
import { syncHistory, storeStatus, selectSymbols, rankByLiquidity, pruneStore, validateStore } from '../core/sync.js';
import { runScan, symbolDetail } from '../core/scanner.js';
import { runBacktest } from '../core/backtest/engine.js';
import { mineEdges } from '../core/backtest/edge.js';
import { calibrateStars, readCalibration, clearCalibration } from '../core/backtest/calibrate.js';
import { fitWeights } from '../core/backtest/optimize.js';
import { fitModel } from '../core/backtest/model.js';
import { healthAll, PROVIDER_INFO } from '../core/providers/index.js';
import { fetchUniverse, cachedUniverse } from '../core/universe.js';
import { clearDatasetCache } from '../core/dataset.js';
import { createStoreLock } from '../core/storeLock.js';
import { DETECTORS } from '../core/patterns/detectors.js';
import { STATE } from '../core/patterns/common.js';

if (workerData?.dataRoot) setDataRoot(workerData.dataRoot);

/**
 * Guards the bar store so a read never sees a half-finished write.
 *
 * Which methods are readers and which are writers is declared in ACCESS below,
 * rather than by wrapping each one, so the classification is visible in one
 * place and a new method that forgets to declare itself is caught by the test
 * that walks METHODS.
 */
const storeLock = createStoreLock();

/** Backtest run the automatic calibration overwrites each time. */
const AUTO_RUN = 'auto';

/** How each job touches the bar store. Anything absent does not touch it. */
export const ACCESS = {
  sync: 'write',
  prune: 'write',
  scan: 'read',
  detail: 'read',
  backtest: 'read',
  edge: 'read',
  calibrate: 'read',
  validateStore: 'read',
  backtestSummary: 'read',
};

/** Jobs the renderer can invoke. Each receives (args, emit). */
const METHODS = {
  // ── Fast, synchronous ──────────────────────────────────────────────────
  status: () => ({
    store: storeStatus(),
    calibration: summarizeCalibration(readCalibration()),
    settings: redactSettings(getSettings()),
    detectors: DETECTORS.map((d) => ({ id: d.id, label: d.label })),
    states: Object.values(STATE),
    providers: PROVIDER_INFO,
    dataDir: paths.bars,
  }),

  // The renderer never receives key material. It only needs to know which
  // providers are configured, and it can set a key without reading one back.
  getSettings: () => redactSettings(getSettings()),
  saveSettings: (patch) => {
    const next = saveSettings(patch);
    clearDatasetCache();
    return redactSettings(next);
  },
  resetSettings: () => redactSettings(resetSettings()),

  /**
   * The raw value of one API key, on request.
   *
   * Redaction exists so key material is not pushed to the renderer on every
   * status poll. It was never meant to stop the person who typed the key from
   * checking what they typed — without this they cannot tell a good token from
   * one with a stray space in it, which is exactly the failure a masked field
   * hides. So the key is still absent from every automatic payload and is only
   * handed over when the settings screen asks for this one field by name.
   */
  revealKey: (name) => {
    const value = getSettings().apiKeys?.[String(name)];
    if (value === undefined) throw new Error(`unknown key: ${name}`);
    return { value };
  },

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
    writeJsonAtomic(paths.uiPrefs, all ?? {});
    return true;
  },

  // ── Long-running ───────────────────────────────────────────────────────
  providerHealth: () => healthAll(),

  refreshUniverse: async () => {
    const u = await fetchUniverse({ force: true });
    return { symbols: u.length };
  },

  sync: async (args, emit, signal) => {
    const opts = { full: Boolean(args?.full), onProgress: emit, signal };
    if (args?.limit) {
      const sel = await selectSymbols({ onProgress: emit, signal });
      opts.selected = sel.selected;
      opts.symbols = rankByLiquidity(sel.selected)
        .slice(0, args.limit)
        .map((s) => s.symbol);
    }
    const res = await syncHistory(opts);
    clearDatasetCache();
    // The store just moved, so whatever star scale was in force describes a
    // population that no longer exists. Rebuilt here, inside the same job and
    // the same store lock, so the app is never left rating setups against
    // yesterday's evidence.
    const calibration = getSettings().autoCalibrate === false ? null : recalibrate(emit, signal);
    return { ...res, calibration };
  },

  /**
   * Stop a running job.
   *
   * `runBacktest` and `syncHistory` both check `opts.signal?.aborted` at their
   * loop boundaries, and the engine even reports `aborted` in its result — but
   * nothing ever constructed a controller, so every one of those checks was
   * dead code and a 2,462-symbol sync could not be stopped once started.
   */
  cancel: (args) => {
    const id = args?.id;
    const ctl = inFlight.get(id);
    if (!ctl) return { cancelled: false, reason: 'no such job' };
    ctl.abort();
    return { cancelled: true };
  },

  /** Which jobs are running, so the UI can offer to stop them. */
  jobs: () => [...inFlight.keys()],

  validateStore: (args, emit) => validateStore({ onProgress: emit }),

  scan: (args, emit) => runScan({ ...(args ?? {}), onProgress: emit }),

  detail: (args) => symbolDetail(String(args?.symbol ?? '').toUpperCase(), { bars: args?.bars ?? 260 }),

  backtest: (args, emit, signal) => {
    const res = runBacktest({ ...(args ?? {}), onProgress: emit, signal });
    const name = sanitize(args?.save || `run-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}`);
    writeJsonAtomic(path.join(paths.backtests, `${name}.json`), res, { pretty: false });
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
    const universe = cachedUniverse();
    if (!universe.length) {
      throw new Error('The cached symbol list is empty or unreadable — refresh the universe before pruning.');
    }
    const uni = new Set(universe.map((u) => u.symbol));
    const s = getSettings();
    uni.add(s.benchmark);
    uni.add(s.secondaryBenchmark);
    const removed = pruneStore([...uni]);
    clearDatasetCache();
    return { removed };
  },
};

/**
 * Backtest the current store and re-cut the star scale from it.
 *
 * Everything this needs is already on disk, and a full run over three years of
 * ~3,200 symbols takes about twelve seconds, so it is cheap enough to redo
 * every time the bars change rather than asking the user to remember.
 *
 * A failure must not fail the sync that called it. The bars are written by
 * then, and the worst outcome is that the previous calibration stays in place —
 * which is where the app was a moment ago. `calibrateStars` already refuses to
 * rate anything with a scale that separates nothing, so an unusable result is
 * reported rather than quietly worn.
 *
 * The run is saved under a fixed name so the automatic ones replace each other
 * instead of filling the backtests folder with a 33MB file per sync.
 */
function recalibrate(emit, signal) {
  try {
    emit?.({ phase: 'calibrate', message: 'Backtesting the updated store…' });
    const res = runBacktest({ signal });
    if (res.aborted) return { ok: false, note: 'cancelled before the scale could be cut' };

    // Each of these is synchronous CPU work with nothing to report from
    // inside, and together they are about twenty seconds on a full store —
    // measured: 2 s to write the run, 9 s for the weights, 6 s for the model.
    // One message for all of it read as a hang. The count is there so the
    // user can see the line moving and knows how much is left.
    const n = res.trades.length.toLocaleString('en-US');
    emit?.({ phase: 'calibrate', message: `Saving the backtest run (${n} trades)… step 1 of 4` });
    writeJsonAtomic(path.join(paths.backtests, `${AUTO_RUN}.json`), res, { pretty: false });

    emit?.({ phase: 'calibrate', message: `Fitting scoring weights on ${n} trades… step 2 of 4, about 10 s` });
    const weights = fitWeights(res.trades);
    emit?.({ phase: 'calibrate', message: `Fitting the evidence model… step 3 of 4, about 6 s` });
    const model = fitModel(res.trades);
    emit?.({ phase: 'calibrate', message: 'Cutting the grade bands… step 4 of 4' });
    const cal = calibrateStars(res.trades, {
      weights: weights.ok && weights.adopt ? weights.weights : null,
      model: model.ok ? model : null,
    });
    clearDatasetCache();
    return { ok: true, run: AUTO_RUN, usable: cal.usable, trades: cal.trades, note: cal.note };
  } catch (err) {
    console.warn('[calibrate] automatic calibration failed:', err.message);
    return { ok: false, note: err.message };
  }
}

function sanitize(name) {
  return String(name ?? 'run').replace(/[^A-Za-z0-9._-]/g, '_');
}

/**
 * Settings with the key material replaced by a boolean.
 *
 * `status` and `getSettings` used to hand the renderer the whole object,
 * apiKeys included, on every status poll — readable from DevTools (F12 is bound
 * in main.js) and from any third-party code that ever lands in the UI bundle.
 * The settings screen needs to know whether a key is set, not what it is, and a
 * key is written through saveSettings without ever being read back.
 */
function redactSettings(settings) {
  const apiKeys = {};
  for (const [k, v] of Object.entries(settings.apiKeys ?? {})) apiKeys[k] = v ? REDACTED : '';
  return { ...settings, apiKeys, apiKeysSet: Object.fromEntries(Object.entries(settings.apiKeys ?? {}).map(([k, v]) => [k, Boolean(v)])) };
}

/** Strip anything that could carry a secret out of an error before it leaves the worker. */
function scrubError(err) {
  const redact = (s) =>
    String(s ?? '')
      .replace(/([?&](?:apiKey|apikey|token|key)=)[^&\s]+/gi, '$1REDACTED')
      .replace(/(Token\s+)\S+/gi, '$1REDACTED');
  return { message: redact(err?.message ?? String(err)), stack: redact(err?.stack) };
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

/** Abort controllers for jobs currently running, keyed by request id. */
const inFlight = new Map();

// Exported so a test can check that every method touching the store has
// declared its access. Without this the ACCESS map is only as good as whoever
// last remembered to update it.
export { METHODS };

// Importable outside a worker host: the message handler only attaches when
// there is a port to attach it to, which is what lets the test above run.
if (parentPort) parentPort.on('message', async (msg) => {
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

  const controller = new AbortController();
  inFlight.set(id, controller);
  try {
    const access = ACCESS[method];
    const run = () => fn(args, emit, controller.signal);
    const result =
      access === 'write' ? await storeLock.write(run)
        : access === 'read' ? await storeLock.read(run)
          : await run();
    parentPort.postMessage({ id, type: 'result', payload: result ?? null });
  } catch (err) {
    // Polygon puts its key in the query string, so a URL reaching an error
    // message would carry the credential with it into the renderer.
    const safe = scrubError(err);
    parentPort.postMessage({ id, type: 'error', message: safe.message, stack: safe.stack });
  } finally {
    inFlight.delete(id);
  }
});

if (parentPort) parentPort.postMessage({ id: null, type: 'ready' });
