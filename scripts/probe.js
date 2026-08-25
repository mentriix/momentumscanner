/**
 * Connectivity probe — checks every data source the app can use and prints a
 * short report. Run with: node scripts/probe.js
 */

import { healthAll } from '../core/providers/index.js';
import { fetchUniverse } from '../core/universe.js';
import * as yahoo from '../core/providers/yahoo.js';

const t = (ms) => `${(ms / 1000).toFixed(2)}s`;

console.log('── Providers ──────────────────────────────────────────');
for (const h of await healthAll()) {
  console.log(`${h.ok ? 'OK  ' : 'FAIL'}  ${h.id.padEnd(9)} ${h.detail}`);
}

console.log('\n── Universe ───────────────────────────────────────────');
let t0 = Date.now();
const uni = await fetchUniverse({ force: true });
console.log(`${uni.length} symbols in ${t(Date.now() - t0)}`);
const byEx = uni.reduce((a, s) => ((a[s.exchange] = (a[s.exchange] ?? 0) + 1), a), {});
console.log(byEx);
console.log('sample:', uni.slice(0, 8).map((s) => s.symbol).join(' '));

console.log('\n── Yahoo daily history ────────────────────────────────');
t0 = Date.now();
const rows = await yahoo.daily('NVDA', { fromDay: Math.floor(Date.now() / 86400000) - 400 });
console.log(`NVDA ${rows.length} bars in ${t(Date.now() - t0)}`);
if (rows.length) {
  const last = rows[rows.length - 1];
  console.log(`last bar ${new Date(last.t * 86400000).toISOString().slice(0, 10)} c=${last.c} v=${last.v}`);
}

console.log('\n── Yahoo quote throughput (200 symbols) ───────────────');
t0 = Date.now();
const q = await yahoo.quotes(uni.slice(0, 200).map((s) => s.symbol));
console.log(`${q.size}/200 quotes in ${t(Date.now() - t0)}`);
