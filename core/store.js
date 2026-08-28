/**
 * Columnar binary OHLCV store — zero dependencies, no native modules.
 *
 * One file per symbol. Bars are held as parallel typed arrays so the scanner
 * and the backtester can walk millions of bars without allocating an object
 * per candle (the single biggest cost in the previous design).
 *
 * File layout (little-endian):
 *
 *   offset  size      field
 *   0       4         magic  "MSB1"
 *   4       2         version (uint16)
 *   6       2         adjMode (uint16)  ADJ.* — how the bars in this file are adjusted
 *   8       4         n       (uint32)  bar count
 *   12      4         firstDay (int32)  epoch day of bars[0]
 *   16      4         lastDay  (int32)  epoch day of bars[n-1]
 *   20      4         syncedAt (int32)  epoch day of last successful sync
 *   24      4         adjEpoch (int32)  epoch day the ac column's factors were computed
 *   28      4         reserved
 *   32      n*4       t   Int32   epoch day per bar
 *   pad to 8
 *   +0      n*8       o   Float64
 *   +8n     n*8       h   Float64
 *   +16n    n*8       l   Float64
 *   +24n    n*8       c   Float64
 *   +32n    n*8       v   Float64
 *   +40n    n*8       ac  Float64  split/dividend-adjusted close
 *
 * Bars are always sorted ascending by t and de-duplicated on write.
 *
 * Why adjMode and adjEpoch exist
 * ------------------------------
 * The `ac` column is only meaningful relative to two things the file used to
 * leave unstated: which convention produced it, and when.
 *
 * `adjMode` names the convention. Providers disagree — Yahoo returns a raw
 * close plus a split+dividend adjusted close, Nasdaq returns an unadjusted
 * close and no adjustment at all, Polygon returns a split-adjusted close.
 * Merging bars from two of them into one file produces a price step at the
 * join that no market event caused. The mode travels with the file so the sync
 * layer can refuse that merge.
 *
 * `adjEpoch` names the moment. A back-adjustment factor is a function of every
 * corporate action *after* the bar, so it changes the day a new split happens.
 * A file whose recent bars were refetched after a split while its older bars
 * kept the factors they were written with is internally inconsistent, and the
 * discontinuity is indistinguishable from a real 50% crash. Recording the
 * epoch lets the sync layer see that the file predates an action and rebuild
 * it rather than extending it.
 */

import fs from 'node:fs';
import { paths } from './config.js';

const MAGIC = 0x3142534d; // "MSB1" little-endian

/**
 * Version 2 adds adjMode + adjEpoch. Version 1 files still decode — they report
 * ADJ.UNKNOWN, which the sync planner treats as "rebuild before extending".
 */
const VERSION = 2;
const READABLE_VERSIONS = new Set([1, 2]);
const HEADER = 32;

/** How the prices in a file (or a batch of provider rows) are adjusted. */
export const ADJ = {
  UNKNOWN: 0,   // provenance not recorded — a v1 file, or a provider that did not say
  NONE: 1,      // raw exchange prints
  SPLIT: 2,     // split-adjusted only
  SPLIT_DIV: 3, // split and dividend adjusted
};

export const ADJ_LABEL = { 0: 'unknown', 1: 'unadjusted', 2: 'split-adjusted', 3: 'split+dividend' };

/**
 * Bounds on a believable back-adjustment factor (adjusted close / raw close).
 * A 1000:1 forward split lands at 0.001 and a 1:1000 reverse split at 1000;
 * anything past either is a bad print rather than a corporate action.
 */
const MIN_ADJ_FACTOR = 1e-3;
const MAX_ADJ_FACTOR = 1e3;

const align8 = (n) => (n + 7) & ~7;

/** Allocate an empty series of length n. */
export function allocSeries(symbol, n) {
  return {
    symbol,
    n,
    t: new Int32Array(n),
    o: new Float64Array(n),
    h: new Float64Array(n),
    l: new Float64Array(n),
    c: new Float64Array(n),
    v: new Float64Array(n),
    ac: new Float64Array(n),
    adjMode: ADJ.UNKNOWN,
    adjEpoch: 0,
  };
}

/**
 * Build a Series from an array of { t, o, h, l, c, v, ac } rows.
 * Rows are sorted by t; later rows win on duplicate days.
 *
 * @param {number} [adjMode]  ADJ.* convention the rows were produced under
 * @param {number} [adjEpoch] epoch day the provider computed them
 */
export function seriesFromRows(symbol, rows, adjMode = ADJ.UNKNOWN, adjEpoch = 0) {
  const byDay = new Map();
  for (const r of rows) {
    if (!Number.isFinite(r.t)) continue;
    if (!(r.c > 0) || !(r.h > 0) || !(r.l > 0)) continue;
    if (r.h < r.l) continue;
    byDay.set(r.t, r);
  }
  const days = [...byDay.keys()].sort((a, b) => a - b);
  const s = allocSeries(symbol, days.length);
  for (let i = 0; i < days.length; i++) {
    const r = byDay.get(days[i]);
    s.t[i] = days[i];
    s.o[i] = r.o > 0 ? r.o : r.c;
    s.h[i] = r.h;
    s.l[i] = r.l;
    s.c[i] = r.c;
    s.v[i] = r.v >= 0 ? r.v : 0;
    s.ac[i] = r.ac > 0 ? r.ac : r.c;
  }
  s.adjMode = adjMode;
  s.adjEpoch = adjEpoch;
  return s;
}

/**
 * Concatenate incoming onto base, incoming winning on overlapping days.
 *
 * Callers must run `checkContinuity` first — this function performs no
 * validation and will happily splice two incompatible price bases together.
 * The merged series takes the incoming batch's adjustment provenance, since
 * incoming bars win, which is only correct once continuity has been checked.
 */
export function mergeSeries(base, incoming) {
  if (!base || base.n === 0) return incoming;
  if (!incoming || incoming.n === 0) return base;

  const rows = [];
  for (let i = 0; i < base.n; i++) {
    rows.push({ t: base.t[i], o: base.o[i], h: base.h[i], l: base.l[i], c: base.c[i], v: base.v[i], ac: base.ac[i] });
  }
  for (let i = 0; i < incoming.n; i++) {
    rows.push({ t: incoming.t[i], o: incoming.o[i], h: incoming.h[i], l: incoming.l[i], c: incoming.c[i], v: incoming.v[i], ac: incoming.ac[i] });
  }
  return seriesFromRows(
    base.symbol ?? incoming.symbol,
    rows,
    incoming.adjMode ?? ADJ.UNKNOWN,
    incoming.adjEpoch ?? 0,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Continuity
// ─────────────────────────────────────────────────────────────────────────────

/** Adjusted close of a bar, whatever convention the file uses. */
const adjClose = (s, i) => (s.ac[i] > 0 ? s.ac[i] : s.c[i]);

/**
 * Decide whether an incoming batch may be appended to a stored series.
 *
 * Incremental sync deliberately refetches a few bars it already holds. Those
 * overlapping bars are the only evidence available about whether the two price
 * bases still agree, so this is where every adjustment problem is caught:
 *
 *   - a split since the last sync   → the provider now returns the overlap at
 *                                     half price, ratio ~0.5
 *   - a dividend since the last sync → ratio slightly below 1
 *   - a different provider          → ratio off by the whole dividend history,
 *                                     or by a split the other source never applied
 *
 * All three have the same remedy and the same failure if ignored, so they are
 * detected the same way rather than special-cased. A mismatch is not an error:
 * it means the stored history is on a stale basis and must be rebuilt from the
 * incoming provider in full.
 *
 * @returns {{ok:boolean, reason:string, ratio:number, overlap:number}}
 *          ok=false means "refetch the whole history", never "throw the data away"
 */
export function checkContinuity(existing, incoming, { tolerance = 0.005 } = {}) {
  if (!existing || existing.n === 0) return { ok: true, reason: 'new symbol', ratio: 1, overlap: 0 };
  if (!incoming || incoming.n === 0) return { ok: true, reason: 'nothing incoming', ratio: 1, overlap: 0 };

  const exMode = existing.adjMode ?? ADJ.UNKNOWN;
  const inMode = incoming.adjMode ?? ADJ.UNKNOWN;

  // Unknown provenance cannot be reasoned about. A v1 file has no recorded
  // mode, so it is rebuilt once and is trustworthy from then on.
  if (exMode === ADJ.UNKNOWN || inMode === ADJ.UNKNOWN) {
    return { ok: false, reason: 'unknown adjustment provenance', ratio: NaN, overlap: 0 };
  }
  if (exMode !== inMode) {
    return {
      ok: false,
      reason: `adjustment mode changed: ${ADJ_LABEL[exMode]} -> ${ADJ_LABEL[inMode]}`,
      ratio: NaN,
      overlap: 0,
    };
  }

  // Compare the days both sides hold.
  const byDay = new Map();
  for (let i = 0; i < existing.n; i++) byDay.set(existing.t[i], i);

  const ratios = [];
  for (let j = 0; j < incoming.n; j++) {
    const i = byDay.get(incoming.t[j]);
    if (i === undefined) continue;
    const a = adjClose(existing, i);
    const b = adjClose(incoming, j);
    if (a > 0 && b > 0) ratios.push(b / a);
  }

  // No overlap at all means there is a hole between the two, which is its own
  // problem: bars are missing and the gap cannot be validated.
  if (!ratios.length) {
    const gap = incoming.t[0] - existing.t[existing.n - 1];
    if (gap > 5) return { ok: false, reason: `no overlapping bars, ${gap}-day gap`, ratio: NaN, overlap: 0 };
    return { ok: true, reason: 'contiguous, no overlap to check', ratio: 1, overlap: 0 };
  }

  ratios.sort((a, b) => a - b);
  const med = ratios[ratios.length >> 1];

  if (!(Math.abs(med - 1) <= tolerance)) {
    return {
      ok: false,
      reason: `overlap prices differ by ${((med - 1) * 100).toFixed(1)}% — corporate action or provider change`,
      ratio: med,
      overlap: ratios.length,
    };
  }

  // A consistent median hides a single bad bar; the spread catches that.
  const spread = ratios[ratios.length - 1] - ratios[0];
  if (spread > tolerance * 4) {
    return {
      ok: false,
      reason: `overlap prices disagree bar to bar (spread ${(spread * 100).toFixed(1)}%)`,
      ratio: med,
      overlap: ratios.length,
    };
  }

  return { ok: true, reason: 'continuous', ratio: med, overlap: ratios.length };
}

/**
 * Scan a series for adjustment discontinuities left behind by an earlier,
 * unvalidated sync. Looks for the signature a stale split leaves: a one-day
 * move whose ratio sits near a small integer or its reciprocal, on a series
 * that shows no corresponding volume behaviour.
 *
 * Used by the store validator, which cannot ask a provider what happened and
 * has to infer it from the file alone.
 *
 * @returns {Array<{idx:number, day:number, ratio:number}>}
 */
export function findAdjustmentBreaks(s, { minRatio = 1.6 } = {}) {
  const out = [];
  for (let i = 1; i < s.n; i++) {
    const prev = adjClose(s, i - 1);
    const cur = adjClose(s, i);
    if (!(prev > 0) || !(cur > 0)) continue;
    const r = cur / prev;
    if (r < minRatio && r > 1 / minRatio) continue;

    // A real move of this size trades. A stale split factor does not change
    // the volume that was printed, so the day looks utterly ordinary.
    const volRef = avgVolume(s, Math.max(0, i - 20), i - 1);
    const quiet = volRef > 0 ? s.v[i] / volRef < 1.5 : false;
    if (!quiet) continue;

    const factor = r > 1 ? r : 1 / r;
    const nearInteger = Math.abs(factor - Math.round(factor)) < 0.03 * Math.round(factor);
    if (!nearInteger) continue;

    out.push({ idx: i, day: s.t[i], ratio: +r.toFixed(4) });
  }
  return out;
}

function avgVolume(s, a, b) {
  let sum = 0;
  let n = 0;
  for (let k = a; k <= b; k++) {
    sum += s.v[k];
    n++;
  }
  return n ? sum / n : 0;
}

/** Serialize a Series into a Buffer. */
export function encode(s) {
  const tBytes = s.n * 4;
  const floatStart = align8(HEADER + tBytes);
  const total = floatStart + s.n * 8 * 6;

  const ab = new ArrayBuffer(total);
  const dv = new DataView(ab);
  dv.setUint32(0, MAGIC, true);
  dv.setUint16(4, VERSION, true);
  dv.setUint16(6, s.adjMode ?? ADJ.UNKNOWN, true);
  dv.setUint32(8, s.n, true);
  dv.setInt32(12, s.n ? s.t[0] : 0, true);
  dv.setInt32(16, s.n ? s.t[s.n - 1] : 0, true);
  dv.setInt32(20, Math.floor(Date.now() / 86400000), true);
  dv.setInt32(24, s.adjEpoch ?? 0, true);

  new Int32Array(ab, HEADER, s.n).set(s.t);
  const cols = [s.o, s.h, s.l, s.c, s.v, s.ac];
  for (let k = 0; k < cols.length; k++) {
    new Float64Array(ab, floatStart + k * s.n * 8, s.n).set(cols[k]);
  }
  return Buffer.from(ab);
}

/** Parse a Buffer produced by encode(). Returns null when the buffer is not a valid store file. */
export function decode(buf, symbol = '') {
  if (!buf || buf.byteLength < HEADER) return null;
  // Copy into a fresh, 8-byte-aligned ArrayBuffer so Float64Array views are legal.
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const dv = new DataView(ab);
  if (dv.getUint32(0, true) !== MAGIC) return null;
  const version = dv.getUint16(4, true);
  if (!READABLE_VERSIONS.has(version)) return null;

  const n = dv.getUint32(8, true);
  const tBytes = n * 4;
  const floatStart = align8(HEADER + tBytes);
  if (ab.byteLength < floatStart + n * 8 * 6) return null;

  const col = (k) => new Float64Array(ab, floatStart + k * n * 8, n);
  return {
    symbol,
    n,
    t: new Int32Array(ab, HEADER, n),
    o: col(0),
    h: col(1),
    l: col(2),
    c: col(3),
    v: col(4),
    ac: col(5),
    syncedDay: dv.getInt32(20, true),
    version,
    // A v1 file used offset 6 for a flags word it always wrote as 0, and
    // offset 24 as reserved. Both read back as UNKNOWN / epoch 0, which is
    // exactly what they are.
    adjMode: version >= 2 ? dv.getUint16(6, true) : ADJ.UNKNOWN,
    adjEpoch: version >= 2 ? dv.getInt32(24, true) : 0,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Disk I/O
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Counter bumped by every write to the store.
 *
 * Summarising the store means opening the header of every file — 3,232 of them
 * on a full store. That is around a hundred milliseconds with a warm OS cache
 * and seconds without one, and on Windows every open also goes past the virus
 * scanner. The Data screen waits on that single answer before it can draw any
 * of its panels, so it appeared to load in slow motion.
 *
 * A summary can therefore be cached, but only if there is something honest to
 * invalidate it with. The only thing that can change it is a write, and every
 * write goes through this module, so the counter lives here rather than in a
 * caller that could forget.
 */
let generation = 0;

export const storeGeneration = () => generation;

/** For writes that do not go through writeSeries — the metadata file. */
export const bumpStoreGeneration = () => {
  generation++;
};

export function writeSeries(s) {
  generation++;
  const file = paths.bar(s.symbol);
  const tmp = file + '.tmp';
  // Write, flush to the platter, then swap. The rename is atomic on its own,
  // but without the fsync the OS is free to order the rename ahead of the
  // data, which after a power cut leaves the new name pointing at nothing.
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, encode(s));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  return file;
}

export function readSeries(symbol) {
  try {
    return decode(fs.readFileSync(paths.bar(symbol)), symbol);
  } catch {
    return null;
  }
}

export function hasSeries(symbol) {
  try {
    return fs.statSync(paths.bar(symbol)).size > HEADER;
  } catch {
    return false;
  }
}

export function deleteSeries(symbol) {
  try {
    generation++;
    fs.unlinkSync(paths.bar(symbol));
    return true;
  } catch {
    return false;
  }
}

/**
 * Every symbol present in the bar directory.
 *
 * Throws when the directory exists but could not be read, and returns [] only
 * when there genuinely is nothing there.
 *
 * The distinction is not academic. This used to swallow every error and return
 * [], and on Windows `readdirSync` really does fail with EBUSY or EPERM while
 * a sync is renaming hundreds of files into the same directory. The scanner
 * read the empty list as "no local data" and told the user to run a sync —
 * which is exactly what had caused it. A transient I/O error presented itself
 * as an empty database, and the suggested remedy made it worse.
 */
export function listStoredSymbols() {
  try {
    return fs
      .readdirSync(paths.bars)
      .filter((f) => f.endsWith('.msb'))
      .map((f) => f.slice(0, -4));
  } catch (err) {
    if (err.code === 'ENOENT') return []; // no store yet: a real, expected empty
    throw new Error(`Could not read the bar store at ${paths.bars}: ${err.message}`);
  }
}

/**
 * Read the header of every stored symbol without loading the price columns.
 * Used by the sync planner to decide what needs updating.
 */
export function readHeaders() {
  const out = new Map();
  for (const symbol of listStoredSymbols()) {
    let fd;
    try {
      fd = fs.openSync(paths.bar(symbol), 'r');
      const buf = Buffer.alloc(HEADER);
      fs.readSync(fd, buf, 0, HEADER, 0);
      if (buf.readUInt32LE(0) !== MAGIC) continue;
      const version = buf.readUInt16LE(4);
      out.set(symbol, {
        n: buf.readUInt32LE(8),
        firstDay: buf.readInt32LE(12),
        lastDay: buf.readInt32LE(16),
        syncedDay: buf.readInt32LE(20),
        version,
        adjMode: version >= 2 ? buf.readUInt16LE(6) : ADJ.UNKNOWN,
        adjEpoch: version >= 2 ? buf.readInt32LE(24) : 0,
      });
    } catch {
      /* skip unreadable file */
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  return out;
}

/** Total bytes used by the bar store. */
export function storeSize() {
  let bytes = 0;
  let files = 0;
  try {
    for (const f of fs.readdirSync(paths.bars)) {
      if (!f.endsWith('.msb')) continue;
      bytes += fs.statSync(paths.bars + '/' + f).size;
      files++;
    }
  } catch {
    /* empty store */
  }
  return { bytes, files };
}

/**
 * Load many symbols at once. Returns a Map of symbol to Series.
 * Symbols with no stored file are skipped silently.
 */
export function loadMany(symbols) {
  const out = new Map();
  for (const sym of symbols) {
    const s = readSeries(sym);
    if (s && s.n > 0) out.set(sym, s);
  }
  return out;
}

/** Index of the last bar with t <= day, or -1. Binary search. */
/**
 * A copy of `s` with every bar after `lastDay` dropped.
 *
 * The bar of a session that is still trading is not a daily bar. Its high, low
 * and close are only where the tape happens to be right now, yet once stored it
 * is indistinguishable from a settled one: a breakout gets judged against a
 * close with hours left to move, a pivot is set from an intraday high that may
 * not survive the afternoon, and ADR and ATR take in a range that is not a
 * range yet.
 *
 * Returns the series unchanged when it already ends at or before `lastDay`, so
 * this is free on the normal path.
 */
export function truncateAfter(s, lastDay) {
  if (!s.n || s.t[s.n - 1] <= lastDay) return s;
  const n = indexAtOrBefore(s, lastDay) + 1;
  const out = allocSeries(s.symbol, n);
  for (const k of ['t', 'o', 'h', 'l', 'c', 'v', 'ac']) out[k].set(s[k].subarray(0, n));
  out.adjMode = s.adjMode;
  out.adjEpoch = s.adjEpoch;
  return out;
}

export function indexAtOrBefore(series, day) {
  const t = series.t;
  let lo = 0;
  let hi = series.n - 1;
  let res = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (t[mid] <= day) {
      res = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return res;
}

/**
 * Back-adjust raw prices for splits and dividends using the ac (adjusted
 * close) column. Yahoo already returns an adjusted close; this propagates the
 * same factor to O/H/L so pattern geometry stays consistent across a split.
 *
 * Volume is adjusted by the reciprocal, and it has to be. A 2:1 split halves
 * the price and doubles the printed share count, so back-adjusting price
 * without volume leaves a clean 2x volume spike on an ordinary day — which is
 * a Pocket Pivot trigger (`v[i] > maxDownVol`) and an Episodic Pivot trigger
 * (`volRatio >= 2.5`) manufactured out of a corporate action.
 *
 * The factor carries a dividend component that volume should not strictly
 * take. That is deliberate and harmless here: dividends move the factor by
 * well under 1% per event, and every volume indicator in the app is a ratio
 * against a 50-bar trailing mean, so a sub-1% step inside the window shifts
 * the ratio by a fraction of that. The split component — the one that
 * fabricates a signal — is removed exactly.
 *
 * Idempotent: after the first pass `c === ac`, so f is 1 and nothing moves.
 */
export function applyAdjustment(s) {
  if (s._adjusted) return s;
  let rejected = 0;
  for (let i = 0; i < s.n; i++) {
    const f = s.c[i] > 0 ? s.ac[i] / s.c[i] : 1;
    if (!(f > 0) || f === 1) continue;

    // A factor outside this band is not a corporate action, it is a bad print.
    // The bound matters more now that volume is adjusted too: dividing by a
    // factor of 1e-6 turns a million shares into a trillion, and a fabricated
    // volume spike of that size is a Pocket Pivot and an Episodic Pivot
    // trigger at once. Leaving the bar alone keeps the damage to one bar,
    // where the store validator can find it, instead of amplifying it.
    if (f < MIN_ADJ_FACTOR || f > MAX_ADJ_FACTOR) {
      rejected++;
      continue;
    }

    s.o[i] *= f;
    s.h[i] *= f;
    s.l[i] *= f;
    s.c[i] = s.ac[i];
    s.v[i] /= f;
  }
  s._adjusted = true;
  if (rejected) s.adjRejected = rejected;
  return s;
}
