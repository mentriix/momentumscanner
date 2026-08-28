/**
 * Round-trips UI preferences through electron/worker.js to prove they survive
 * on disk. This is the fix for filters silently resetting: the packaged app
 * serves its UI from a random loopback port, so localStorage was a new, empty
 * bucket on every launch.
 *
 *   node scripts/prefs-check.js
 */

import { Worker } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';

const dataRoot = process.env.MSCAN_DATA_DIR || path.join(process.cwd(), 'data');
const file = path.join(dataRoot, 'ui-prefs.json');

const worker = new Worker(new URL('../electron/worker.js', import.meta.url), { workerData: { dataRoot } });
let nextId = 0;
const pending = new Map();

worker.on('message', (m) => {
  if (m.type === 'ready' || m.type === 'progress') return;
  const entry = pending.get(m.id);
  if (!entry) return;
  pending.delete(m.id);
  if (m.type === 'error') entry.reject(new Error(m.message));
  else entry.resolve(m.payload);
});

const call = (method, args) =>
  new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, method, args });
  });

console.log(`\nUI preference store: ${file}\n`);

fs.rmSync(file, { force: true });
console.log('empty start      :', JSON.stringify(await call('getPrefs')));

const written = {
  scanner: { minADR: 7.5, minRS: 88, minStars: 2 },
  chart: { range: '6M', hidden: ['ma200'] },
};
await call('putPrefs', written);
console.log('after write      :', JSON.stringify(await call('getPrefs')));

// A second worker stands in for a fresh app launch on a different port: the
// process is new, any web-storage bucket would be new, but the file is not.
await worker.terminate();
const w2 = new Worker(new URL('../electron/worker.js', import.meta.url), { workerData: { dataRoot } });
const pending2 = new Map();
let id2 = 0;
w2.on('message', (m) => {
  if (m.type === 'ready' || m.type === 'progress') return;
  const e = pending2.get(m.id);
  if (!e) return;
  pending2.delete(m.id);
  if (m.type === 'error') e.reject(new Error(m.message));
  else e.resolve(m.payload);
});
const call2 = (method, args) =>
  new Promise((resolve, reject) => {
    const id = ++id2;
    pending2.set(id, { resolve, reject });
    w2.postMessage({ id, method, args });
  });

const reloaded = await call2('getPrefs');
console.log('after "relaunch" :', JSON.stringify(reloaded));

const ok = JSON.stringify(reloaded) === JSON.stringify(written);
console.log(`\n${ok ? 'PASS' : 'FAIL'} — preferences survive a process restart\n`);
await w2.terminate();
process.exit(ok ? 0 : 1);
