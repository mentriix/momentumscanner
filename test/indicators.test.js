import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sma, ema, rollingMax, rollingMin, atr, adrPct, rsi, rocPct,
  linRegSlopePct, volumeRatio, swingPivots, alignBenchmark, computeIndicators,
  trendTemplate,
} from '../core/indicators.js';
import { seriesFromRows } from '../core/store.js';

const arr = (a) => Float64Array.from(a);

test('sma matches a hand calculation and warms up correctly', () => {
  const out = sma(arr([1, 2, 3, 4, 5]), 3);
  assert.ok(Number.isNaN(out[0]) && Number.isNaN(out[1]));
  assert.equal(out[2], 2);
  assert.equal(out[4], 4);
});

test('ema seeds on the SMA and converges toward a constant', () => {
  const out = ema(arr(Array(50).fill(10)), 10);
  assert.ok(Math.abs(out[49] - 10) < 1e-9);
});

test('rollingMax/Min use the inclusive window', () => {
  const src = arr([3, 1, 4, 1, 5, 9, 2, 6]);
  const mx = rollingMax(src, 3);
  const mn = rollingMin(src, 3);
  assert.equal(mx[2], 4);
  assert.equal(mx[5], 9);
  assert.equal(mn[5], 1);
  assert.equal(mn[7], 2);
});

test('rollingMax deque handles a long descending series', () => {
  const n = 500;
  const src = arr(Array.from({ length: n }, (_, i) => n - i));
  const mx = rollingMax(src, 20);
  for (let i = 19; i < n; i++) assert.equal(mx[i], src[i - 19]);
});

test('atr on a constant-range series equals the range', () => {
  const n = 60;
  const h = arr(Array.from({ length: n }, () => 11));
  const l = arr(Array.from({ length: n }, () => 10));
  const c = arr(Array.from({ length: n }, () => 10.5));
  const a = atr(h, l, c, 14);
  assert.ok(Math.abs(a[59] - 1) < 1e-9);
});

test('adrPct computes the mean high/low ratio', () => {
  const n = 40;
  const h = arr(Array.from({ length: n }, () => 110));
  const l = arr(Array.from({ length: n }, () => 100));
  const d = adrPct(h, l, 20);
  assert.ok(Math.abs(d[39] - 10) < 1e-9); // 110/100 - 1 = 10%
});

test('rsi is 100 on a monotonically rising series', () => {
  const c = arr(Array.from({ length: 50 }, (_, i) => 10 + i));
  const r = rsi(c, 14);
  assert.ok(r[49] > 99.9);
});

test('rocPct measures percent change over the lookback', () => {
  const c = arr([100, 105, 110, 121]);
  const r = rocPct(c, 3);
  assert.ok(Math.abs(r[3] - 21) < 1e-9);
});

test('linRegSlopePct is positive on an uptrend and negative on a downtrend', () => {
  const up = arr(Array.from({ length: 40 }, (_, i) => 100 + i));
  const dn = arr(Array.from({ length: 40 }, (_, i) => 100 - i * 0.5));
  assert.ok(linRegSlopePct(up, 20)[39] > 0);
  assert.ok(linRegSlopePct(dn, 20)[39] < 0);
});

test('volumeRatio compares today against yesterday-and-earlier average', () => {
  const v = arr([...Array(50).fill(1000), 5000]);
  const r = volumeRatio(v, 50);
  assert.ok(Math.abs(r[50] - 5) < 1e-9);
});

test('swingPivots confirms a high only after the right-hand bars', () => {
  //            0  1  2  3  4   5  6  7  8  9
  const h = arr([1, 2, 3, 4, 10, 5, 4, 3, 2, 1]);
  const l = arr([1, 1, 1, 1, 9, 1, 1, 1, 1, 1]);
  const { highs } = swingPivots(h, l, 3, 3);
  assert.equal(highs[7], 4, 'pivot at bar 4 is confirmed at bar 7');
  for (let i = 0; i < 7; i++) assert.equal(highs[i], -1, 'no lookahead before confirmation');
});

test('alignBenchmark carries the last benchmark close forward', () => {
  const stockT = Int32Array.from([10, 11, 12, 13]);
  const benchT = Int32Array.from([10, 12]);
  const benchC = arr([100, 200]);
  const out = alignBenchmark(stockT, benchT, benchC);
  assert.deepEqual([...out], [100, 100, 200, 200]);
});

test('computeIndicators produces a full bundle and trendTemplate passes on a clean uptrend', () => {
  const n = 400;
  const rows = Array.from({ length: n }, (_, i) => {
    const base = 20 * Math.exp(i * 0.005); // steady compounding uptrend
    return { t: 20000 + i, o: base * 0.995, h: base * 1.02, l: base * 0.98, c: base, v: 1e6, ac: base };
  });
  const s = seriesFromRows('UP', rows);
  const bench = Float64Array.from(Array.from({ length: n }, () => 100));
  const ind = computeIndicators(s, bench);

  assert.equal(ind.n, n);
  assert.ok(ind.ma50[n - 1] > 0 && ind.ma200[n - 1] > 0);
  assert.ok(ind.ma200Slope[n - 1] > 0);
  assert.ok(ind.distHigh[n - 1] > -5, 'price should sit near its high');

  // Eight conditions, all of them a property of this chart alone.
  const tt = trendTemplate(s, ind, n - 1);
  assert.equal(tt.count, 8, 'the eight price and moving-average conditions hold');
  assert.equal(tt.size, 8);
  assert.equal(tt.pass, true, `trend template should pass, got ${tt.count}/8`);
});

test('the template does not answer the relative-strength question', () => {
  // Minervini's ninth condition is a comparison against every other name in the
  // universe, and the scanner has a Min RS control for it. Counting it here as
  // well made the two disagree: the template took the Min RS value when one was
  // set but fell back to 70 when it was zero, so a scan with Min RS explicitly
  // at 0 and the template on still demanded RS 70 — against a control the user
  // had just turned off. The template must be a pure function of the chart.
  const n = 400;
  const rows = Array.from({ length: n }, (_, i) => {
    const base = 20 * Math.exp(i * 0.005);
    return { t: 20000 + i, o: base * 0.995, h: base * 1.02, l: base * 0.98, c: base, v: 1e6, ac: base };
  });
  const s = seriesFromRows('UP', rows);
  const ind = computeIndicators(s, Float64Array.from(Array.from({ length: n }, () => 100)));

  const plain = trendTemplate(s, ind, n - 1);
  assert.ok(!('rsRank70' in plain.flags), 'relative strength is not one of the flags');

  // Extra arguments are ignored; there is no RS input to influence the result.
  for (const extra of [0, 42, 88, 99, null, undefined]) {
    const out = trendTemplate(s, ind, n - 1, extra, extra);
    assert.equal(out.count, plain.count, `count changed when passed ${extra}`);
    assert.equal(out.pass, plain.pass, `pass changed when passed ${extra}`);
  }
});

test('the trend template names all eight of its conditions', () => {
  const n = 400;
  const rows = Array.from({ length: n }, (_, i) => {
    const base = 20 * Math.exp(i * 0.005);
    return { t: 20000 + i, o: base * 0.995, h: base * 1.02, l: base * 0.98, c: base, v: 1e6, ac: base };
  });
  const s = seriesFromRows('UP', rows);
  const ind = computeIndicators(s, Float64Array.from(Array.from({ length: n }, () => 100)));
  const tt = trendTemplate(s, ind, n - 1);

  assert.deepEqual(Object.keys(tt.flags), [
    'aboveMA150', 'aboveMA200', 'ma150AboveMA200', 'ma200Rising',
    'ma50AboveBoth', 'aboveMA50', 'above52wLowBy30', 'within25OfHigh',
  ]);
  assert.equal(tt.size, 8);
});

test('a stock below its 200-day fails the template', () => {
  const n = 400;
  // Rises for a year, then rolls over hard.
  const rows = Array.from({ length: n }, (_, i) => {
    const base = i < 300 ? 20 * Math.exp(i * 0.006) : 20 * Math.exp(300 * 0.006) * Math.exp((300 - i) * 0.01);
    return { t: 20000 + i, o: base, h: base * 1.02, l: base * 0.98, c: base, v: 1e6, ac: base };
  });
  const s = seriesFromRows('DOWN', rows);
  const ind = computeIndicators(s, Float64Array.from(Array.from({ length: n }, () => 100)));
  const tt = trendTemplate(s, ind, n - 1);
  assert.equal(tt.pass, false);
  assert.equal(tt.flags.aboveMA200, false, 'price is under the 200-day');
});

test('indicators never read a future bar', () => {
  // Truncating the series must not change any value at the truncation point.
  const n = 300;
  const rows = Array.from({ length: n }, (_, i) => {
    const base = 50 + Math.sin(i / 9) * 6 + i * 0.05;
    return { t: 20000 + i, o: base, h: base * 1.03, l: base * 0.97, c: base, v: 1e6 + i * 10, ac: base };
  });
  const full = computeIndicators(seriesFromRows('X', rows), null);
  const cut = 250;
  const part = computeIndicators(seriesFromRows('X', rows.slice(0, cut + 1)), null);

  for (const key of ['ma50', 'ma20', 'atr14', 'adr20', 'rsi14', 'roc63', 'hi52w', 'volRatio', 'distHigh']) {
    const a = full[key][cut];
    const b = part[key][cut];
    if (Number.isNaN(a) && Number.isNaN(b)) continue;
    assert.ok(Math.abs(a - b) < 1e-9, `${key} leaks future data: ${a} vs ${b}`);
  }
});
