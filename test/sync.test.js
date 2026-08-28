import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rankByLiquidity } from '../core/sync.js';
import { fetchUniverse } from '../core/universe.js';
import { setDataRoot } from '../core/config.js';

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

test('a failed symbol-directory fetch never shrinks the universe', async () => {
  // The bundled fallback holds 285 names against the ~6,350 the exchanges list.
  // Writing it over a good cache turned one transient network error into a
  // permanent change: later syncs target only the universe, so everything else
  // stopped being maintained. Observed live — 6,353 symbols became 284.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uni-'));
  setDataRoot(dir);

  const cached = Array.from({ length: 4000 }, (_, i) => ({
    symbol: `S${i}`, name: `Name ${i}`, exchange: 'nasdaq', etf: false,
  }));
  fs.writeFileSync(
    path.join(dir, 'universe.json'),
    // Deliberately older than the cache TTL: an expired real universe still
    // beats the fallback by an order of magnitude.
    JSON.stringify({ fetchedAt: Date.now() - 400 * 24 * 3600 * 1000, symbols: cached }),
  );

  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('network down'); };
  try {
    const out = await fetchUniverse({ force: true });
    assert.equal(out.length, 4000, 'the cached universe must survive a failed fetch');

    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'universe.json'), 'utf8'));
    assert.equal(onDisk.symbols.length, 4000, 'and must not be overwritten by the fallback');
  } finally {
    globalThis.fetch = realFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the bundled fallback is used when nothing is cached, but never persisted', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uni-'));
  setDataRoot(dir);

  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('network down'); };
  try {
    const out = await fetchUniverse({ force: true });
    assert.ok(out.length > 0, 'a first run with no cache still gets a working list');
    assert.ok(out.length < 500, 'and it is the bundled fallback');

    assert.equal(
      fs.existsSync(path.join(dir, 'universe.json')),
      false,
      'caching the fallback would stop the directory ever being retried',
    );
  } finally {
    globalThis.fetch = realFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
