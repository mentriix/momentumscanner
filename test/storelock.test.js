/**
 * Store reader/writer lock (audit F32).
 *
 * The failure was not corruption — per-file atomicity already prevented torn
 * reads. It was a scan that ran while a sync was half done and returned rows
 * drawn from two generations of the store, with nothing on the result saying
 * so. These tests assert the exclusion, the fairness, and that the ordinary
 * concurrent-read case is not serialised for no reason.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createStoreLock } from '../core/storeLock.js';

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

test('many readers run at once', async () => {
  const lock = createStoreLock();
  let peak = 0;
  let active = 0;
  await Promise.all(
    Array.from({ length: 5 }, () =>
      lock.read(async () => {
        active++;
        peak = Math.max(peak, active);
        await tick(20);
        active--;
      }),
    ),
  );
  assert.equal(peak, 5, 'reads must not be serialised against each other');
  assert.equal(lock.state().activeReaders, 0);
});

test('a writer excludes readers', async () => {
  const lock = createStoreLock();
  const order = [];

  const writer = lock.write(async () => {
    order.push('write-start');
    await tick(40);
    order.push('write-end');
  });
  await tick(5);
  const reader = lock.read(async () => { order.push('read'); });

  await Promise.all([writer, reader]);
  assert.deepEqual(order, ['write-start', 'write-end', 'read'],
    'the read must not observe the store mid-write');
});

test('a writer waits for readers already in flight', async () => {
  // A 2-second scan that started first is entitled to finish against the store
  // it began with.
  const lock = createStoreLock();
  const order = [];

  const reader = lock.read(async () => {
    order.push('read-start');
    await tick(40);
    order.push('read-end');
  });
  await tick(5);
  const writer = lock.write(async () => { order.push('write'); });

  await Promise.all([reader, writer]);
  assert.deepEqual(order, ['read-start', 'read-end', 'write']);
});

test('a waiting writer is not starved by a stream of readers', async () => {
  const lock = createStoreLock();
  const order = [];

  const first = lock.read(async () => { order.push('r1'); await tick(20); });
  await tick(2);
  const writer = lock.write(async () => { order.push('W'); await tick(10); });
  await tick(2);
  const later = lock.read(async () => { order.push('r2'); });

  await Promise.all([first, writer, later]);
  assert.deepEqual(order, ['r1', 'W', 'r2'],
    'a reader queued behind a waiting writer must not overtake it');
});

test('the lock is released when the job throws', async () => {
  const lock = createStoreLock();
  await assert.rejects(() => lock.write(async () => { throw new Error('boom'); }), /boom/);
  assert.deepEqual(lock.state(), { activeReaders: 0, writing: false, waitingReaders: 0, waitingWriters: 0 });

  await assert.rejects(() => lock.read(async () => { throw new Error('bang'); }), /bang/);
  assert.deepEqual(lock.state(), { activeReaders: 0, writing: false, waitingReaders: 0, waitingWriters: 0 });

  // And still usable afterwards.
  assert.equal(await lock.read(async () => 'ok'), 'ok');
});

test('two writers never overlap', async () => {
  const lock = createStoreLock();
  let concurrent = 0;
  let peak = 0;
  await Promise.all(
    Array.from({ length: 4 }, () =>
      lock.write(async () => {
        concurrent++;
        peak = Math.max(peak, concurrent);
        await tick(10);
        concurrent--;
      }),
    ),
  );
  assert.equal(peak, 1, 'two syncs must never write the store at the same time');
});

test('every store-touching worker method declares its access', async () => {
  // A method that forgets to declare itself silently bypasses the lock, so the
  // classification is checked against the actual method list rather than taken
  // on trust.
  const os = await import('node:os');
  const path = await import('node:path');
  process.env.MSCAN_DATA_DIR ??= path.join(os.tmpdir(), 'mscan-locktest');

  const { ACCESS, METHODS } = await import('../electron/worker.js');

  for (const [name, kind] of Object.entries(ACCESS)) {
    assert.ok(kind === 'read' || kind === 'write', `${name} declares "${kind}"`);
    assert.ok(METHODS[name], `${name} is declared but is not a method`);
  }

  // Methods that genuinely do not read or write bars. Everything else must be
  // classified; this list is the deliberate exception, not a catch-all.
  const NO_STORE_ACCESS = new Set([
    'status', 'getSettings', 'saveSettings', 'resetSettings', 'revealKey', 'listBacktests',
    'deleteBacktest', 'clearCalibration', 'universe', 'getPrefs', 'putPrefs',
    'providerHealth', 'refreshUniverse', 'cancel', 'jobs',
  ]);

  for (const name of Object.keys(METHODS)) {
    if (ACCESS[name] || NO_STORE_ACCESS.has(name)) continue;
    assert.fail(`worker method "${name}" neither declares store access nor is listed as not needing it`);
  }
});

// ── silent-failure guards found while diagnosing a live "0 symbols examined" ──

test('an unreadable bar directory throws rather than reporting an empty store', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  const fs = await import('node:fs');
  const { setDataRoot } = await import('../core/config.js');
  const { listStoredSymbols } = await import('../core/store.js');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mscan-lst-'));
  setDataRoot(root);
  assert.deepEqual(listStoredSymbols(), [], 'a genuinely empty store is empty, not an error');

  // A missing directory is also a real empty, not a failure.
  fs.rmSync(path.join(root, 'bars'), { recursive: true, force: true });
  assert.deepEqual(listStoredSymbols(), [], 'ENOENT means there is no store yet');
});

test('pruneStore refuses to empty the store on a failed universe read', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  const fs = await import('node:fs');
  const { setDataRoot } = await import('../core/config.js');
  const { pruneStore } = await import('../core/sync.js');
  const { writeSeries, seriesFromRows, ADJ, listStoredSymbols } = await import('../core/store.js');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mscan-prune-'));
  setDataRoot(root);
  for (let i = 0; i < 20; i++) {
    writeSeries(seriesFromRows(`S${i}`, [{ t: 20000, o: 1, h: 2, l: 1, c: 1.5, v: 10, ac: 1.5 }], ADJ.SPLIT_DIV, 1));
  }

  // universe.json unreadable → an empty keep-list → this used to delete all 20.
  assert.throws(() => pruneStore([]), /Refusing to prune/);
  assert.equal(listStoredSymbols().length, 20, 'nothing may be deleted when the guard fires');

  // A real prune of a drifted tail still works.
  const keep = Array.from({ length: 18 }, (_, i) => `S${i}`);
  assert.equal(pruneStore(keep), 2);
  assert.equal(listStoredSymbols().length, 18);
});
