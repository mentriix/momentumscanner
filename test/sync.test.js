import test from 'node:test';
import assert from 'node:assert/strict';
import { rankByLiquidity } from '../core/sync.js';

const mk = (symbol, dollarVol, marketCap) => ({ symbol, dollarVol, marketCap });

test('rankByLiquidity orders by dollar volume', () => {
  const out = rankByLiquidity([mk('A', 1e6, 1e9), mk('B', 9e6, 1e9), mk('C', 4e6, 1e9)]);
  assert.deepEqual(out.map((s) => s.symbol), ['B', 'C', 'A']);
});

test('a missing volume is estimated from market cap, not treated as zero', () => {
  // Median turnover of the priced names is 1%. ERIC has no volume figure but a
  // $34B cap, so it should stand in at ~$340M and lead — the old sort put it last.
  const sel = [
    mk('T1', 1e7, 1e9),
    mk('T2', 2e7, 2e9),
    mk('T3', 3e7, 3e9),
    mk('SMALL', 5e6, 5e8),
    mk('ERIC', 0, 34e9),
  ];
  const out = rankByLiquidity(sel).map((s) => s.symbol);
  assert.equal(out[0], 'ERIC');
  assert.ok(out.indexOf('ERIC') < out.indexOf('SMALL'));
});

test('a name with neither figure stays at the back', () => {
  const out = rankByLiquidity([mk('NONE', 0, 0), mk('A', 1e6, 1e8)]);
  assert.deepEqual(out.map((s) => s.symbol), ['A', 'NONE']);
});

test('undefined fields do not throw or outrank real volume', () => {
  const out = rankByLiquidity([{ symbol: 'U' }, mk('A', 1e6, 1e8)]);
  assert.deepEqual(out.map((s) => s.symbol), ['A', 'U']);
});

test('the input array is not mutated', () => {
  const sel = [mk('A', 1e6, 1e9), mk('B', 9e6, 1e9)];
  rankByLiquidity(sel);
  assert.deepEqual(sel.map((s) => s.symbol), ['A', 'B']);
});

test('an empty selection ranks to an empty list', () => {
  assert.deepEqual(rankByLiquidity([]), []);
});
