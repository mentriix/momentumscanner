/**
 * Corporate actions and provider provenance (audit F1, F2, F33).
 *
 * The bug these guard against did not look like a bug. An incremental sync
 * refetched the last few bars, a split had happened in between, and the file
 * ended up holding two price bases spliced at an arbitrary day. Nothing threw.
 * The result was a clean -50% one-day return that no market event caused, and
 * every indicator, detector and backtest downstream treated it as real.
 *
 * So these tests do not assert that a function returns a particular value.
 * They assert the property that was violated: a stored series sits on exactly
 * one price basis, and no sequence of syncs can fabricate a return.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  seriesFromRows, mergeSeries, applyAdjustment, checkContinuity,
  findAdjustmentBreaks, encode, decode, ADJ,
} from '../core/store.js';

// ── helpers ────────────────────────────────────────────────────────────────

/** Flat bars at `px` with `vol` shares, days `from`..`from+n-1`. `f` scales the adjusted close. */
const bars = (from, n, px, vol = 1e6, f = 1) =>
  Array.from({ length: n }, (_, i) => ({
    t: from + i, o: px, h: px * 1.01, l: px * 0.99, c: px, v: vol, ac: px * f,
  }));

/** Largest absolute one-day return in a series, as a percentage. */
function maxDailyMovePct(s) {
  let worst = 0;
  for (let i = 1; i < s.n; i++) {
    if (!(s.c[i - 1] > 0)) continue;
    const move = Math.abs(s.c[i] / s.c[i - 1] - 1) * 100;
    if (move > worst) worst = move;
  }
  return worst;
}

/**
 * Drive the real merge path the way sync.js does: check continuity first, and
 * on a refusal rebuild from the incoming provider instead of splicing.
 * Returns the stored series and what the gate decided.
 */
function syncStep(stored, rows, adjMode, fullHistory) {
  const incoming = seriesFromRows('T', rows, adjMode, 100);
  const cont = checkContinuity(stored, incoming);
  if (!cont.ok) {
    // sync.js refetches the whole range from whoever just answered.
    return { series: seriesFromRows('T', fullHistory, adjMode, 100), action: 'rebuild', reason: cont.reason };
  }
  return { series: mergeSeries(stored, incoming), action: 'extend', reason: cont.reason };
}

// ── 1. no corporate action: the ordinary path still works ──────────────────

test('no corporate action — an incremental sync extends the series', () => {
  const stored = seriesFromRows('T', bars(20000, 20, 100), ADJ.SPLIT_DIV, 100);
  const incoming = bars(20015, 10, 100); // 5 bars of overlap, 5 new

  const { series, action } = syncStep(stored, incoming, ADJ.SPLIT_DIV, bars(20000, 25, 100));
  assert.equal(action, 'extend');
  assert.equal(series.n, 25);
  assert.equal(maxDailyMovePct(applyAdjustment(series)), 0);
});

// ── 2. a 2-for-1 split after the initial download ──────────────────────────

test('a 2:1 split after the initial download does not create a fake return', () => {
  // Downloaded before the split: the provider reported ac == c == 100.
  const stored = seriesFromRows('T', bars(20000, 20, 100), ADJ.SPLIT_DIV, 100);

  // The split lands on day 20020. The provider now halves everything before
  // it, so the refetched overlap comes back at 50 — this is exactly the input
  // that used to be spliced straight in.
  const incoming = [...bars(20015, 5, 50, 2e6), ...bars(20020, 5, 50, 2e6)];
  const fullHistory = bars(20000, 25, 50, 2e6);

  const { series, action, reason } = syncStep(stored, incoming, ADJ.SPLIT_DIV, fullHistory);

  assert.equal(action, 'rebuild', `expected a rebuild, got ${action} (${reason})`);
  assert.match(reason, /corporate action|differ/);

  const adjusted = applyAdjustment(series);
  assert.equal(adjusted.n, 25);
  assert.equal(
    maxDailyMovePct(adjusted), 0,
    'the split must not appear as a price move anywhere in the series',
  );
});

test('the pre-fix behaviour is exactly what the gate now refuses', () => {
  // Same inputs, but spliced without the check — the audit reproduction.
  const stored = seriesFromRows('T', bars(20000, 20, 100), ADJ.SPLIT_DIV, 100);
  const incoming = seriesFromRows('T', [...bars(20015, 5, 50, 2e6), ...bars(20020, 5, 50, 2e6)], ADJ.SPLIT_DIV, 100);
  const spliced = applyAdjustment(mergeSeries(stored, incoming));

  assert.ok(
    maxDailyMovePct(spliced) > 40,
    'sanity: an unchecked splice really does fabricate a ~50% move',
  );
  assert.equal(checkContinuity(stored, incoming).ok, false, 'and checkContinuity catches it');
});

// ── 3. a stale historical adjustment factor ────────────────────────────────

test('a stale historical adjustment factor is detected, not extended', () => {
  // Older bars were written when the factor was 1.0; the provider now reports
  // 0.5 for those same days because a split has since occurred.
  const stored = seriesFromRows('T', bars(20000, 30, 100, 1e6, 1.0), ADJ.SPLIT_DIV, 100);
  const incoming = seriesFromRows('T', bars(20025, 10, 100, 1e6, 0.5), ADJ.SPLIT_DIV, 200);

  const cont = checkContinuity(stored, incoming);
  assert.equal(cont.ok, false);
  assert.ok(Math.abs(cont.ratio - 0.5) < 0.01, `ratio ${cont.ratio} should expose the 2:1 factor`);
});

// ── 4. multiple corporate actions ──────────────────────────────────────────

test('two splits and a dividend in sequence leave a continuous series', () => {
  let stored = seriesFromRows('T', bars(20000, 20, 400), ADJ.SPLIT_DIV, 100);

  // 2:1 split.
  let full = bars(20000, 30, 200, 2e6);
  stored = syncStep(stored, [...bars(20015, 5, 200, 2e6), ...bars(20020, 10, 200, 2e6)], ADJ.SPLIT_DIV, full).series;

  // 4:1 split on top.
  full = bars(20000, 40, 50, 8e6);
  stored = syncStep(stored, [...bars(20025, 5, 50, 8e6), ...bars(20030, 10, 50, 8e6)], ADJ.SPLIT_DIV, full).series;

  // A dividend: prices step down ~1%, which is under the tolerance for a
  // single event but must still not show up as a tradeable move.
  full = bars(20000, 50, 49.5, 8e6);
  stored = syncStep(stored, [...bars(20035, 5, 49.5, 8e6), ...bars(20040, 10, 49.5, 8e6)], ADJ.SPLIT_DIV, full).series;

  const adjusted = applyAdjustment(stored);
  assert.equal(adjusted.n, 50);
  assert.equal(maxDailyMovePct(adjusted), 0, 'three corporate actions, zero fabricated returns');
});

// ── 5. provider fallback matrix (F2) ───────────────────────────────────────

test('yahoo -> nasdaq fallback is refused, not spliced', () => {
  const yahoo = seriesFromRows('T', bars(20000, 20, 100, 1e6, 0.95), ADJ.SPLIT_DIV, 100);
  const nasdaq = seriesFromRows('T', bars(20015, 10, 100, 1e6, 1.0), ADJ.NONE, 100);

  const cont = checkContinuity(yahoo, nasdaq);
  assert.equal(cont.ok, false);
  assert.match(cont.reason, /adjustment mode changed/);
  assert.match(cont.reason, /split\+dividend -> unadjusted/);
});

test('nasdaq -> yahoo fallback is refused in the other direction too', () => {
  const nasdaq = seriesFromRows('T', bars(20000, 20, 100), ADJ.NONE, 100);
  const yahoo = seriesFromRows('T', bars(20015, 10, 100, 1e6, 0.95), ADJ.SPLIT_DIV, 100);
  assert.equal(checkContinuity(nasdaq, yahoo).ok, false);
});

test('same provider, same basis, matching overlap is allowed through', () => {
  const a = seriesFromRows('T', bars(20000, 20, 100, 1e6, 0.95), ADJ.SPLIT_DIV, 100);
  const b = seriesFromRows('T', bars(20015, 10, 100, 1e6, 0.95), ADJ.SPLIT_DIV, 101);
  const cont = checkContinuity(a, b);
  assert.equal(cont.ok, true, cont.reason);
  assert.ok(cont.overlap >= 5, 'the overlap is what makes the check possible');
});

test('a split-only provider may not extend a split+dividend series', () => {
  const yahoo = seriesFromRows('T', bars(20000, 20, 100, 1e6, 0.95), ADJ.SPLIT_DIV, 100);
  const polygon = seriesFromRows('T', bars(20015, 10, 100), ADJ.SPLIT, 100);
  assert.equal(checkContinuity(yahoo, polygon).ok, false);
});

test('unknown provenance can never be extended', () => {
  const legacy = seriesFromRows('T', bars(20000, 20, 100), ADJ.UNKNOWN, 0);
  const fresh = seriesFromRows('T', bars(20015, 10, 100), ADJ.SPLIT_DIV, 100);
  const cont = checkContinuity(legacy, fresh);
  assert.equal(cont.ok, false);
  assert.match(cont.reason, /unknown adjustment provenance/);
});

// ── overlap and gap handling ───────────────────────────────────────────────

test('a hole between stored and incoming bars is refused', () => {
  const stored = seriesFromRows('T', bars(20000, 20, 100), ADJ.SPLIT_DIV, 100);
  const incoming = seriesFromRows('T', bars(20060, 10, 100), ADJ.SPLIT_DIV, 100);
  const cont = checkContinuity(stored, incoming);
  assert.equal(cont.ok, false);
  assert.match(cont.reason, /gap/);
});

test('a single bad bar inside an otherwise matching overlap is caught', () => {
  const stored = seriesFromRows('T', bars(20000, 20, 100), ADJ.SPLIT_DIV, 100);
  const rows = bars(20015, 10, 100);
  rows[1].c = 130;   // one corrupt print the median would hide
  rows[1].ac = 130;
  const incoming = seriesFromRows('T', rows, ADJ.SPLIT_DIV, 100);
  const cont = checkContinuity(stored, incoming);
  assert.equal(cont.ok, false);
  assert.match(cont.reason, /bar to bar/);
});

// ── volume adjustment (F33) ────────────────────────────────────────────────

test('volume is back-adjusted with price, so a split is not a volume spike', () => {
  // 10 pre-split bars at 100 on 1M shares, then 10 post-split at 50 on 2M.
  // The provider halves the pre-split closes, so ac/c = 0.5 there.
  const rows = [
    ...Array.from({ length: 10 }, (_, i) => ({ t: 20000 + i, o: 100, h: 101, l: 99, c: 100, v: 1e6, ac: 50 })),
    ...Array.from({ length: 10 }, (_, i) => ({ t: 20010 + i, o: 50, h: 50.5, l: 49.5, c: 50, v: 2e6, ac: 50 })),
  ];
  const s = applyAdjustment(seriesFromRows('T', rows, ADJ.SPLIT_DIV, 100));

  assert.equal(maxDailyMovePct(s), 0, 'prices are continuous across the split');
  for (let i = 0; i < s.n; i++) {
    assert.ok(Math.abs(s.v[i] - 2e6) < 1, `bar ${i} volume ${s.v[i]} should be back-adjusted to 2e6`);
  }
});

test('an impossible adjustment factor is refused rather than amplified', () => {
  // Adjusting volume made a new failure mode possible: volume divides by the
  // factor, so a bad adjusted close of 0.0001 against a close of 100 turns a
  // million shares into a trillion — which is a Pocket Pivot trigger and an
  // Episodic Pivot trigger manufactured from one corrupt field.
  const s = applyAdjustment(seriesFromRows('X', [
    { t: 20000, o: 100, h: 101, l: 99, c: 100, v: 1e6, ac: 0.0001 },
  ], ADJ.SPLIT_DIV, 100));

  assert.equal(s.c[0], 100, 'the bar is left alone, not scaled by an impossible factor');
  assert.equal(s.v[0], 1e6, 'and volume above all must not be amplified');
  assert.equal(s.adjRejected, 1, 'the refusal is counted so the validator can find it');
});

test('real corporate actions are still applied across the plausible range', () => {
  const cases = [
    { ac: 50, label: '2:1 split', c: 50, v: 2e6 },
    { ac: 1000, label: '1:10 reverse split', c: 1000, v: 1e5 },
    { ac: 99.5, label: 'a dividend', c: 99.5, v: 1005025.13 },
  ];
  for (const k of cases) {
    const s = applyAdjustment(seriesFromRows('X', [
      { t: 20000, o: 100, h: 101, l: 99, c: 100, v: 1e6, ac: k.ac },
    ], ADJ.SPLIT_DIV, 100));
    assert.ok(Math.abs(s.c[0] - k.c) < 0.01, `${k.label}: close ${s.c[0]}`);
    assert.ok(Math.abs(s.v[0] - k.v) / k.v < 0.001, `${k.label}: volume ${s.v[0]}`);
    assert.ok(!s.adjRejected, `${k.label} must not be rejected`);
  }
});

test('applyAdjustment is idempotent for volume as well as price', () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ t: 20000 + i, o: 100, h: 101, l: 99, c: 100, v: 1e6, ac: 50 }));
  const once = applyAdjustment(seriesFromRows('T', rows, ADJ.SPLIT_DIV, 100));
  const v = [...once.v];
  const c = [...once.c];
  applyAdjustment(once);
  applyAdjustment(once);
  assert.deepEqual([...once.v], v);
  assert.deepEqual([...once.c], c);
});

// ── header round-trip ──────────────────────────────────────────────────────

test('adjMode and adjEpoch survive encode/decode', () => {
  const s = seriesFromRows('T', bars(20000, 40, 100), ADJ.SPLIT_DIV, 20123);
  const d = decode(encode(s), 'T');
  assert.equal(d.version, 2);
  assert.equal(d.adjMode, ADJ.SPLIT_DIV);
  assert.equal(d.adjEpoch, 20123);
});

test('a version-1 file still decodes, reporting unknown provenance', () => {
  const s = seriesFromRows('T', bars(20000, 40, 100), ADJ.SPLIT_DIV, 20123);
  const buf = encode(s);
  buf.writeUInt16LE(1, 4);   // pretend it was written by the old encoder
  buf.writeUInt16LE(0, 6);   // v1 always wrote 0 into what is now adjMode
  buf.writeInt32LE(0, 24);   // and left offset 24 reserved

  const d = decode(buf, 'T');
  assert.ok(d, 'v1 files must remain readable — the store is not thrown away');
  assert.equal(d.version, 1);
  assert.equal(d.adjMode, ADJ.UNKNOWN);
  assert.equal(d.n, 40);
});

// ── the store validator ────────────────────────────────────────────────────

test('findAdjustmentBreaks spots a stale split and ignores a real move', () => {
  // A fabricated split: price halves on ordinary volume.
  const stale = seriesFromRows('T', [
    ...bars(20000, 25, 100, 1e6),
    ...bars(20025, 5, 50, 1e6),
  ], ADJ.SPLIT_DIV, 100);
  const found = findAdjustmentBreaks(stale);
  assert.equal(found.length, 1, 'the fabricated halving must be flagged');
  assert.equal(found[0].day, 20025);

  // A real crash: price halves, but 20x volume trades.
  const real = seriesFromRows('T', [
    ...bars(20000, 25, 100, 1e6),
    ...bars(20025, 5, 50, 2e7),
  ], ADJ.SPLIT_DIV, 100);
  assert.equal(findAdjustmentBreaks(real).length, 0, 'a real move trades and must not be flagged');
});

// ── a batch that arrives already broken (found in live Yahoo data) ─────────

test('findAdjustmentBreaks catches a series inconsistent with itself', () => {
  // The MNST shape: a 2:1 split where the provider adjusted some bars and not
  // others inside ONE response. checkContinuity cannot see this — there is no
  // overlap to compare a single fetch against — so the intra-series check is
  // the only thing standing between it and the detectors.
  const rows = [];
  for (let i = 0; i < 40; i++) rows.push({ t: 20000 + i, o: 47, h: 48, l: 46, c: 47, v: 1e7, ac: 47 });
  // Four bars come back on the unadjusted basis, scattered.
  for (const i of [22, 30, 33, 37]) {
    rows[i] = { t: 20000 + i, o: 94, h: 96, l: 93, c: 94, v: 1e7, ac: 94 };
  }
  const s = seriesFromRows('MNST', rows, ADJ.SPLIT_DIV, 100);
  const breaks = findAdjustmentBreaks(s);
  assert.ok(breaks.length >= 4, `expected the flips to be caught, found ${breaks.length}`);
});

test('a clean series is not flagged as inconsistent', () => {
  const clean = seriesFromRows('T', bars(20000, 60, 47), ADJ.SPLIT_DIV, 100);
  assert.equal(findAdjustmentBreaks(clean).length, 0);

  // Nor is a genuinely volatile one. A real move trades AND it persists: the
  // price stays at the new level. Spiking for one bar and returning is the
  // oscillation signature itself, not a counter-example to it.
  const rows = [...bars(20000, 25, 10), ...bars(20025, 15, 30)];
  rows[25] = { t: 20025, o: 10, h: 31, l: 10, c: 30, v: 5e7, ac: 30 };
  const real = seriesFromRows('T', rows, ADJ.SPLIT_DIV, 100);
  assert.equal(findAdjustmentBreaks(real).length, 0, 'a 3x move on 50x volume that holds is a real event');
});
