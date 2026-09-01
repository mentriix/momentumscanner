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

// ─────────────────────────────────────────────────────────────────────────────
// The session that is still trading
// ─────────────────────────────────────────────────────────────────────────────

const day = (iso) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 86400000);

test('a session is not complete until New York has closed', async () => {
  const { lastCompletedSession } = await import('../core/sync.js');

  // Thursday 2026-08-28, 14:07 in New York — the session is halfway through.
  assert.equal(
    lastCompletedSession(Date.parse('2026-08-28T18:07:00Z')),
    day('2026-08-27'),
    'a session still trading must not count as complete',
  );

  // 16:05 ET: the bell has gone but the tape is still settling.
  assert.equal(lastCompletedSession(Date.parse('2026-08-28T20:05:00Z')), day('2026-08-27'));

  // 16:25 ET: settled.
  assert.equal(lastCompletedSession(Date.parse('2026-08-28T20:25:00Z')), day('2026-08-28'));
});

test('the close is read in New York, not in UTC', async () => {
  const { lastCompletedSession } = await import('../core/sync.js');

  // January: New York is on EST, so 16:20 ET is 21:20 UTC. Reading the clock as
  // UTC put the boundary at 21:00 — the exact moment of the close, with no room
  // for the tape to settle.
  assert.equal(lastCompletedSession(Date.parse('2026-01-15T21:10:00Z')), day('2026-01-14'));
  assert.equal(lastCompletedSession(Date.parse('2026-01-15T21:25:00Z')), day('2026-01-15'));

  // July: New York is on EDT, so the same instant is an hour later in the
  // session and the bar is available sooner than the UTC rule allowed.
  assert.equal(lastCompletedSession(Date.parse('2026-07-15T20:25:00Z')), day('2026-07-15'));
});

test('the weekend walks back to Friday', async () => {
  const { lastCompletedSession } = await import('../core/sync.js');
  // Sunday evening.
  assert.equal(lastCompletedSession(Date.parse('2026-08-30T22:00:00Z')), day('2026-08-28'));
  // Saturday morning, before any close.
  assert.equal(lastCompletedSession(Date.parse('2026-08-29T12:00:00Z')), day('2026-08-28'));
});

test('a bar from a session still trading is dropped, not stored', async () => {
  const { seriesFromRows, truncateAfter, ADJ } = await import('../core/store.js');

  const rows = [];
  for (let d = day('2026-08-20'); d <= day('2026-08-28'); d++) {
    rows.push({ t: d, o: 10, h: 11, l: 9, c: 10, v: 1000, ac: 10 });
  }
  const s = seriesFromRows('TEST', rows, ADJ.SPLIT_DIV, 0);
  assert.equal(s.t[s.n - 1], day('2026-08-28'));

  const cut = truncateAfter(s, day('2026-08-27'));
  assert.equal(cut.t[cut.n - 1], day('2026-08-27'));
  assert.equal(cut.n, s.n - 1);
  assert.equal(cut.adjMode, ADJ.SPLIT_DIV, 'provenance must survive the trim');

  // Nothing to drop is the common case and must not copy.
  assert.equal(truncateAfter(cut, day('2026-08-27')), cut);
  assert.equal(truncateAfter(cut, day('2026-09-30')), cut);
});

test('the store summary is cached, and a write ages it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'status-'));
  setDataRoot(dir);

  const { storeStatus } = await import('../core/sync.js');
  const { seriesFromRows, writeSeries, deleteSeries, ADJ } = await import('../core/store.js');

  const bars = (symbol, n) =>
    seriesFromRows(
      symbol,
      Array.from({ length: n }, (_, k) => ({ t: 20000 + k, o: 10, h: 11, l: 9, c: 10, v: 100, ac: 10 })),
      ADJ.SPLIT_DIV,
      0,
    );

  writeSeries(bars('AAA', 5));
  const first = storeStatus();
  assert.equal(first.symbols, 1);
  // Same object identity: the header walk did not run again.
  assert.equal(storeStatus(), first);

  writeSeries(bars('BBB', 5));
  const second = storeStatus();
  assert.notEqual(second, first, 'a write must not be served from the cache');
  assert.equal(second.symbols, 2);

  deleteSeries('BBB');
  assert.equal(storeStatus().symbols, 1, 'a delete must not be served from the cache either');
});

// ─────────────────────────────────────────────────────────────────────────────
// Provider benching
//
// The bench used to be permanent: six consecutive failures took a provider out
// for the life of the process, and `resetStrikes` was exported but never
// called. On a universe-wide sync Yahoo reliably 429s part-way through, so
// every symbol after that point failed instantly and the run reported success
// with thousands of names left a session behind.
// ─────────────────────────────────────────────────────────────────────────────

test('a provider is benched only after the limit, and comes back on its own', async () => {
  const { applyStrike, benchClear, BENCH_AT } = await import('../core/providers/index.js');

  const s = { n: 0, until: 0, rounds: 0 };
  const t = 1_000_000;

  for (let k = 1; k < BENCH_AT; k++) {
    applyStrike(s, t);
    assert.equal(s.until, 0, `strike ${k} must not bench`);
    assert.equal(benchClear(s, t), true);
  }

  applyStrike(s, t);
  assert.ok(s.until > t, 'the limit-th strike benches');
  assert.equal(s.n, 0, 'the counter restarts, so the next bench needs a fresh run of failures');
  assert.equal(benchClear(s, t), false, 'still cooling');

  const first = s.until - t;
  assert.equal(benchClear(s, s.until), true, 'the cooldown expiring frees the provider');
  assert.equal(s.until, 0);

  // A provider that fails again earns a longer bench, not the same one — the
  // point of keeping `rounds` across a clear.
  for (let k = 0; k < BENCH_AT; k++) applyStrike(s, t);
  assert.equal(s.until - t, first * 2, 'the second bench doubles');
});

test('the cooldown is capped, so a dead provider is still retried', async () => {
  const { applyStrike, BENCH_AT } = await import('../core/providers/index.js');
  const s = { n: 0, until: 0, rounds: 0 };
  const t = 1_000_000;
  for (let round = 0; round < 20; round++) {
    for (let k = 0; k < BENCH_AT; k++) applyStrike(s, t);
    s.until = 0;
  }
  for (let k = 0; k < BENCH_AT; k++) applyStrike(s, t);
  assert.ok(s.until - t <= 10 * 60_000, 'never sits out longer than ten minutes');
});

test('benched() reports who is sitting out and for how long', async () => {
  const providers = await import('../core/providers/index.js');
  providers.resetStrikes();
  assert.deepEqual(providers.benched(), [], 'a clean slate benches nobody');
});
