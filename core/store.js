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
 *   6       2         flags   (uint16, reserved)
 *   8       4         n       (uint32)  bar count
 *   12      4         firstDay (int32)  epoch day of bars[0]
 *   16      4         lastDay  (int32)  epoch day of bars[n-1]
 *   20      4         syncedAt (int32)  epoch day of last successful sync
 *   24      8         reserved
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
 */

import fs from 'node:fs';
import { paths } from './config.js';

const MAGIC = 0x3142534d; // "MSB1" little-endian
const VERSION = 1;
const HEADER = 32;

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
  };
}

/**
 * Build a Series from an array of { t, o, h, l, c, v, ac } rows.
 * Rows are sorted by t; later rows win on duplicate days.
 */
export function seriesFromRows(symbol, rows) {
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
  return s;
}

/** Concatenate incoming onto base, incoming winning on overlapping days. */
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
  return seriesFromRows(base.symbol ?? incoming.symbol, rows);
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
  dv.setUint16(6, 0, true);
  dv.setUint32(8, s.n, true);
  dv.setInt32(12, s.n ? s.t[0] : 0, true);
  dv.setInt32(16, s.n ? s.t[s.n - 1] : 0, true);
  dv.setInt32(20, Math.floor(Date.now() / 86400000), true);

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
  if (dv.getUint16(4, true) !== VERSION) return null;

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
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Disk I/O
// ─────────────────────────────────────────────────────────────────────────────

export function writeSeries(s) {
  const file = paths.bar(s.symbol);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, encode(s));
  fs.renameSync(tmp, file); // atomic swap — a crash mid-write cannot corrupt the store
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
    fs.unlinkSync(paths.bar(symbol));
    return true;
  } catch {
    return false;
  }
}

/** Every symbol present in the bar directory. */
export function listStoredSymbols() {
  try {
    return fs
      .readdirSync(paths.bars)
      .filter((f) => f.endsWith('.msb'))
      .map((f) => f.slice(0, -4));
  } catch {
    return [];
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
      out.set(symbol, {
        n: buf.readUInt32LE(8),
        firstDay: buf.readInt32LE(12),
        lastDay: buf.readInt32LE(16),
        syncedDay: buf.readInt32LE(20),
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
 */
export function applyAdjustment(s) {
  for (let i = 0; i < s.n; i++) {
    const f = s.c[i] > 0 ? s.ac[i] / s.c[i] : 1;
    if (f > 0 && f !== 1) {
      s.o[i] *= f;
      s.h[i] *= f;
      s.l[i] *= f;
      s.c[i] = s.ac[i];
    }
  }
  return s;
}
