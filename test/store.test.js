import test from 'node:test';
import assert from 'node:assert/strict';
import { seriesFromRows, encode, decode, indexAtOrBefore, mergeSeries } from '../core/store.js';

const mkRows = (n, start = 20000) =>
  Array.from({ length: n }, (_, i) => ({
    t: start + i,
    o: 10 + i * 0.1,
    h: 11 + i * 0.1,
    l: 9 + i * 0.1,
    c: 10.5 + i * 0.1,
    v: 1e6 + i,
    ac: 10.5 + i * 0.1,
  }));

test('encode/decode round-trips a series exactly', () => {
  const s = seriesFromRows('TEST', mkRows(500).reverse());
  const d = decode(encode(s), 'TEST');
  assert.equal(d.n, 500);
  assert.equal(d.t[0], 20000);
  assert.equal(d.t[499], 20499);
  assert.ok(Math.abs(d.c[499] - (10.5 + 499 * 0.1)) < 1e-12);
  assert.ok(Math.abs(d.v[10] - (1e6 + 10)) < 1e-9);
});

test('seriesFromRows drops malformed bars', () => {
  const s = seriesFromRows('X', [
    { t: 1, o: 1, h: 2, l: 1, c: 1.5, v: 10, ac: 1.5 },
    { t: 2, o: 1, h: 0, l: 1, c: 0, v: 10, ac: 0 }, // close <= 0
    { t: 3, o: 1, h: 1, l: 5, c: 2, v: 10, ac: 2 }, // high < low
    { t: NaN, o: 1, h: 2, l: 1, c: 1.5, v: 10, ac: 1.5 },
  ]);
  assert.equal(s.n, 1);
  assert.equal(s.t[0], 1);
});

test('mergeSeries appends and lets the newer bar win on a duplicate day', () => {
  const base = seriesFromRows('T', mkRows(10));
  const inc = seriesFromRows('T', [
    { t: 20009, o: 1, h: 2, l: 0.5, c: 1.5, v: 5, ac: 1.5 },
    { t: 20010, o: 1, h: 2, l: 0.5, c: 1.6, v: 5, ac: 1.6 },
  ]);
  const m = mergeSeries(base, inc);
  assert.equal(m.n, 11);
  assert.equal(m.c[9], 1.5); // overwritten
  assert.equal(m.t[10], 20010);
});

test('indexAtOrBefore binary-searches correctly', () => {
  const s = seriesFromRows('T', mkRows(100));
  assert.equal(indexAtOrBefore(s, 20000), 0);
  assert.equal(indexAtOrBefore(s, 20050), 50);
  assert.equal(indexAtOrBefore(s, 29999), 99);
  assert.equal(indexAtOrBefore(s, 19999), -1);
});

test('decode rejects a non-store buffer', () => {
  assert.equal(decode(Buffer.alloc(64), 'X'), null);
  assert.equal(decode(Buffer.alloc(4), 'X'), null);
});
