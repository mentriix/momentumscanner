/**
 * Exercises electron/worker.js exactly as the main process does — same
 * postMessage protocol, same worker file — so the IPC path can be verified
 * without launching a window.
 *
 *   node scripts/worker-check.js
 */

import { Worker } from 'node:worker_threads';
import path from 'node:path';

const dataRoot = process.env.MSCAN_DATA_DIR || path.join(process.cwd(), 'data');
const worker = new Worker(new URL('../electron/worker.js', import.meta.url), {
  workerData: { dataRoot },
  resourceLimits: { maxOldGenerationSizeMb: 4096 },
});

let nextId = 1;
const pending = new Map();

worker.on('message', (msg) => {
  if (msg.type === 'ready') return;
  const entry = pending.get(msg.id);
  if (!entry) return;
  if (msg.type === 'progress') {
    process.stdout.write(`\r    ${(msg.payload?.message ?? '').slice(0, 70).padEnd(72)}`);
    return;
  }
  pending.delete(msg.id);
  if (msg.type === 'error') entry.reject(new Error(msg.message));
  else entry.resolve(msg.payload);
});
worker.on('error', (e) => {
  console.error('\nWORKER ERROR', e);
  process.exit(1);
});

const call = (method, args) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, method, args });
  });

async function check(label, fn) {
  const t0 = Date.now();
  try {
    const r = await fn();
    process.stdout.write(`\rOK    ${label.padEnd(24)} ${String(Date.now() - t0).padStart(6)}ms  ${r ?? ''}\n`);
    return true;
  } catch (e) {
    process.stdout.write(`\rFAIL  ${label.padEnd(24)} ${e.message}\n`);
    return false;
  }
}

console.log(`\nWorker check — data root: ${dataRoot}\n`);
let ok = true;

ok &= await check('status', async () => {
  const s = await call('status');
  return `${s.store.symbols} symbols, ${s.detectors.length} detectors, calibration ${s.calibration ? 'present' : 'none'}`;
});

ok &= await check('getSettings', async () => {
  const s = await call('getSettings');
  return `providers ${s.providers.join(' > ')}`;
});

ok &= await check('scan', async () => {
  const r = await call('scan', { minStars: 1, states: ['TRIGGERED', 'IMMINENT'] });
  return `${r.rows.length} setups from ${r.counts.examined} symbols in ${r.elapsedMs}ms, regime ${r.regime?.label}`;
});

ok &= await check('detail', async () => {
  const scan = await call('scan', { minStars: 1 });
  const sym = scan.rows[0]?.symbol ?? 'AAPL';
  const d = await call('detail', { symbol: sym });
  return d ? `${d.symbol}: ${d.candles.length} candles, ${d.setups.length} setups` : 'no data';
});

ok &= await check('listBacktests', async () => {
  const r = await call('listBacktests');
  return `${r.length} saved runs`;
});

ok &= await check('edge', async () => {
  const runs = await call('listBacktests');
  if (!runs.length) return 'skipped (no runs)';
  const e = await call('edge', { name: runs[0].name });
  return e.error ?? `${e.singles.length} single conditions, ${e.pairs.length} pairs`;
});

ok &= await check('universe', async () => `${await call('universe')} cached listings`);

console.log(`\n${ok ? 'All worker methods responded.' : 'Some methods failed.'}\n`);
await worker.terminate();
process.exit(ok ? 0 : 1);
