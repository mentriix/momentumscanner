/**
 * Dumps a real scan result into ./out/_fixture.json so the exported UI can be
 * inspected in a plain browser with genuine data instead of placeholders.
 * Development aid only — the packaged app never reads this file.
 */

import fs from 'node:fs';
import { runScan } from '../core/scanner.js';

const r = runScan({ minStars: 1, states: ['TRIGGERED', 'IMMINENT', 'FORMING'] });
const out = {
  rows: r.rows.slice(0, 80),
  asOf: r.asOf,
  regime: r.regime,
  counts: r.counts,
  calibrated: r.calibrated,
  universeSize: r.universeSize,
  elapsedMs: r.elapsedMs,
  byState: r.byState,
  byType: r.byType,
};
fs.mkdirSync('out', { recursive: true });
fs.writeFileSync('out/_fixture.json', JSON.stringify(out));
console.log(`fixture: ${out.rows.length} rows, calibrated=${out.calibrated}, regime=${out.regime?.label}`);
