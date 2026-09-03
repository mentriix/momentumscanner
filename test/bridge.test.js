/**
 * Worker lifecycle and request protocol (audit F14).
 *
 * The bug here was silence. A worker killed without an `error` event left every
 * in-flight promise unsettled, and nothing anywhere in the chain had a timeout,
 * so the renderer showed a spinner for the rest of the session with no error to
 * report. The invariant is stated in bridge.js and asserted here:
 *
 *     every request reaches exactly one terminal state, result or error,
 *     and one worker failure produces exactly one replacement worker
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createBridge } from '../electron/bridge.js';

const WORKER = new URL('./fixtures/echo-worker.js', import.meta.url);

/** A bridge plus a record of the fatal events it reported. */
function makeBridge(opts = {}) {
  const fatals = [];
  const progress = [];
  const bridge = createBridge({
    workerUrl: WORKER,
    onFatal: (info) => fatals.push(info),
    onProgress: (m) => progress.push(m),
    ...opts,
  });
  return { bridge, fatals, progress };
}

// ── the ordinary path ─────────────────────────────────────────────────────

test('a successful request resolves with its payload', async () => {
  const { bridge } = makeBridge();
  const res = await bridge.call('echo', { hello: 'world' });
  assert.deepEqual(res.args, { hello: 'world' });
  assert.equal(bridge.stats().pending, 0, 'the entry must be released, not leaked');
  await bridge.stop();
});

test('a failed request rejects with the engine message', async () => {
  const { bridge } = makeBridge();
  await assert.rejects(() => bridge.call('fail'), /deliberate failure/);
  assert.equal(bridge.stats().pending, 0);
  await bridge.stop();
});

test('progress messages arrive and do not settle the request', async () => {
  const { bridge, progress } = makeBridge();
  const res = await bridge.call('progress');
  assert.equal(res.method, 'progress');
  assert.equal(progress.length, 1);
  assert.deepEqual(progress[0].payload, { phase: 'work' });
  await bridge.stop();
});

test('simultaneous requests each get their own answer', async () => {
  const { bridge } = makeBridge();
  const results = await Promise.all([
    bridge.call('slow', { ms: 40, tag: 'a' }),
    bridge.call('slow', { ms: 10, tag: 'b' }),
    bridge.call('echo', { tag: 'c' }),
  ]);
  assert.deepEqual(results.map((r) => r.args.tag), ['a', 'b', 'c'], 'answers must not be crossed');
  assert.equal(bridge.stats().pending, 0);
  await bridge.stop();
});

// ── the failures that used to hang ────────────────────────────────────────

test('a worker that throws rejects every in-flight request', async () => {
  const { bridge, fatals } = makeBridge();
  const slow = bridge.call('slow', { ms: 5000 });
  const crash = bridge.call('crash');

  await assert.rejects(() => slow, /deliberate crash|engine/i);
  await assert.rejects(() => crash, /deliberate crash|engine/i);
  assert.equal(bridge.stats().pending, 0, 'nothing may be left unsettled');
  assert.equal(fatals.length, 1, 'one failure, one report');
  await bridge.stop();
});

test('a worker that EXITS without an error event still rejects everything', async () => {
  // This is the case that hung. process.exit() emits `exit` and no `error`, and
  // the old handler only cleared `pending` from the `error` path.
  const { bridge, fatals } = makeBridge();
  const slow = bridge.call('slow', { ms: 5000 });
  const gone = bridge.call('exit');

  await assert.rejects(() => slow, /exited with code 3|engine/i);
  await assert.rejects(() => gone, /exited with code 3|engine/i);
  assert.equal(bridge.stats().pending, 0);
  assert.equal(fatals.length, 1);
  assert.equal(fatals[0].lost, 2, 'both in-flight requests are counted as lost');
  await bridge.stop();
});

test('one failure produces exactly one replacement worker', async () => {
  // `error` then `exit` both fire for an uncaught throw. Both used to restart.
  const { bridge, fatals } = makeBridge();
  const before = bridge.stats().generation;
  await assert.rejects(() => bridge.call('crash'));

  // Give the second event time to arrive and try to restart again.
  await new Promise((r) => setTimeout(r, 300));

  assert.equal(fatals.length, 1, `expected one fatal report, got ${fatals.length}`);
  assert.equal(bridge.stats().generation, before + 1, 'exactly one new generation');
  await bridge.stop();
});

test('the bridge is usable again after a crash', async () => {
  const { bridge } = makeBridge();
  await assert.rejects(() => bridge.call('crash'));
  const res = await bridge.call('echo', { after: 'restart' });
  assert.deepEqual(res.args, { after: 'restart' });
  await bridge.stop();
});

test('a request to a replaced worker cannot be answered by the old one', async () => {
  // Request ids continue across generations while the pending map is shared, so
  // a surviving predecessor answering id N would resolve its successor's id N.
  const { bridge } = makeBridge();
  await assert.rejects(() => bridge.call('crash'));

  const a = await bridge.call('echo', { tag: 'first-after' });
  const b = await bridge.call('echo', { tag: 'second-after' });
  assert.equal(a.args.tag, 'first-after');
  assert.equal(b.args.tag, 'second-after');
  assert.equal(a.pid, b.pid, 'both answered by the same, current worker');
  await bridge.stop();
});

// ── the wedged worker ─────────────────────────────────────────────────────

test('a request that is never answered times out rather than hanging', async () => {
  const { bridge } = makeBridge({ timeoutMs: 250 });
  await assert.rejects(() => bridge.call('hang'), /went silent/);
  assert.equal(bridge.stats().pending, 0);
  await bridge.stop();
});

test('a long job that keeps reporting progress is not timed out', async () => {
  // The timeout bounds silence, not duration. A sync waiting out a rate limit
  // runs far past any sensible wall-clock limit while saying so every second;
  // it must be allowed to finish.
  const { bridge, progress } = makeBridge({ timeoutMs: 120 });
  const res = await bridge.call('ticking', { every: 30, ms: 500 });
  assert.equal(res.method, 'ticking');
  assert.ok(progress.length >= 10, `expected a stream of progress, got ${progress.length}`);
  assert.equal(bridge.stats().pending, 0);
  await bridge.stop();
});

test('a job that reports progress and THEN goes quiet still times out', async () => {
  // Progress must not buy an unlimited stay: once the reports stop, the same
  // silence limit applies from the last one.
  const { bridge } = makeBridge({ timeoutMs: 120 });
  await assert.rejects(
    () => bridge.call('ticking', { every: 30, ms: 200, silence: 600 }),
    /went silent/,
  );
  assert.equal(bridge.stats().pending, 0);
  await bridge.stop();
});

// ── shutdown ──────────────────────────────────────────────────────────────

test('stopping the bridge settles anything still outstanding', async () => {
  const { bridge } = makeBridge();
  const slow = bridge.call('slow', { ms: 5000 });
  // Attach the expectation before the rejection is triggered: stop() settles
  // the promise synchronously, and a rejection with no handler yet attached is
  // an unhandled rejection rather than a test failure.
  const settled = assert.rejects(() => slow, /closing/i);
  await bridge.stop();
  await settled;
  await assert.rejects(() => bridge.call('echo'), /not running/i);
});
