/**
 * The grade scale and what it allocates.
 *
 * These are the numbers a position size is computed from, so the tests here are
 * about the contract rather than the arithmetic: the scale has to be ordered,
 * the allowances have to shrink as the grade does, and a saved filter has to
 * survive a change in how many bands there are.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  RATING_BANDS,
  RATING_LABEL,
  RATING_QUANTILES,
  RISK_ALLOCATION,
  riskBudget,
} from '../core/ratings.js';

test('the scale is complete, named, and ordered', () => {
  assert.equal(RATING_QUANTILES.length, RATING_BANDS - 1, 'one boundary fewer than bands');
  for (let k = 1; k < RATING_QUANTILES.length; k++) {
    assert.ok(RATING_QUANTILES[k] > RATING_QUANTILES[k - 1], 'quantiles must ascend');
  }
  assert.ok(RATING_QUANTILES[0] > 0 && RATING_QUANTILES.at(-1) < 1, 'no empty band');

  for (let g = 1; g <= RATING_BANDS; g++) {
    assert.ok(RATING_LABEL[g], `grade ${g} has no name`);
    assert.ok(RISK_ALLOCATION[g], `grade ${g} allocates nothing`);
  }
  assert.equal(Object.keys(RATING_LABEL).length, RATING_BANDS, 'no name without a band behind it');
  assert.equal(Object.keys(RISK_ALLOCATION).length, RATING_BANDS);
});

test('a better grade never allows less risk than a worse one', () => {
  // The whole point of the scorecard is that the allowance follows the grade.
  // An inversion anywhere in this table would size the worst setups up.
  for (let g = 2; g <= RATING_BANDS; g++) {
    const lo = RISK_ALLOCATION[g - 1];
    const hi = RISK_ALLOCATION[g];
    assert.ok(hi.setup > lo.setup, `${RATING_LABEL[g]} must allow more setup risk than ${RATING_LABEL[g - 1]}`);
    assert.ok(hi.trade > lo.trade, `${RATING_LABEL[g]} must allow more trade risk than ${RATING_LABEL[g - 1]}`);
  }
});

test('no grade may risk more on one trade than the symbol gets all day', () => {
  for (let g = 1; g <= RATING_BANDS; g++) {
    const a = RISK_ALLOCATION[g];
    assert.ok(a.trade <= a.setup, `${RATING_LABEL[g]} trade risk exceeds its setup risk`);
    assert.ok(a.tradeMax <= a.setup, `${RATING_LABEL[g]} trade ceiling exceeds its setup risk`);
    assert.ok(a.tradeMax >= a.trade, 'the ceiling cannot sit below the sizing figure');
    assert.ok(a.setup > 0 && a.setup <= 1, 'allowances are shares of the daily stop');
  }
});

test('riskBudget refuses to invent a figure without a daily stop', () => {
  assert.equal(riskBudget(4, 0), null, 'no stop set');
  assert.equal(riskBudget(4, -100), null, 'a negative stop is not a budget');
  assert.equal(riskBudget(4, NaN), null);
  assert.equal(riskBudget(null, 1000), null, 'an ungraded row allocates nothing');
  assert.equal(riskBudget(RATING_BANDS + 1, 1000), null, 'off the top of the scale');

  const top = riskBudget(RATING_BANDS, 1000);
  assert.deepEqual(top, { setup: 800, trade: 600, tradeMax: 800 });
  const bottom = riskBudget(1, 1000);
  assert.equal(bottom.trade, 20, 'C risks 2% of the daily stop, not 2% of capital');
});

// ─────────────────────────────────────────────────────────────────────────────
// Migration
// ─────────────────────────────────────────────────────────────────────────────

function settingsIn(saved) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rating-'));
  if (saved) fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(saved));
  return dir;
}

test('a minimum grade saved under an older scale keeps its share of the table', async () => {
  const { setDataRoot, getSettings } = await import('../core/config.js');

  // The old two-band scale: 2 meant the top band, which was half of everything.
  // Mapping that to the top of this scale would leave the user looking at one
  // row in twelve without having changed anything.
  setDataRoot(settingsIn({ scan: { minStars: 2 } }));
  const preferred = getSettings();
  assert.ok(preferred.scan.minStars < RATING_BANDS, 'the old top band was not this scale`s top band');
  assert.ok(preferred.scan.minStars > 1, 'nor was it "show everything"');
  assert.equal(preferred.ratingScale, RATING_BANDS, 'the scale is stamped so it migrates once');

  setDataRoot(settingsIn({ scan: { minStars: 1 } }));
  assert.equal(getSettings().scan.minStars, 1, '"show everything" survives any rescaling');

  // Already on this scale: left exactly as the user set it.
  setDataRoot(settingsIn({ ratingScale: RATING_BANDS, scan: { minStars: 3 } }));
  assert.equal(getSettings().scan.minStars, 3, 'a current setting must not be rewritten');

  // Off the end of a scale that no longer exists.
  setDataRoot(settingsIn({ ratingScale: 5, scan: { minStars: 5 } }));
  const legacy = getSettings();
  assert.ok(legacy.scan.minStars >= 1 && legacy.scan.minStars <= RATING_BANDS, 'clamped onto this scale');
});

test('a fresh install starts on this scale with no daily stop', async () => {
  const { setDataRoot, getSettings } = await import('../core/config.js');
  setDataRoot(settingsIn(null));
  const s = getSettings();
  assert.equal(s.ratingScale, RATING_BANDS);
  assert.equal(s.dailyStop, 0, 'sizing is off until the user chooses a number');
  assert.equal(s.scan.minStars, 1, 'and nothing is hidden by default');
});

test('changing the data root drops the settings read from the old one', async () => {
  const { setDataRoot, getSettings } = await import('../core/config.js');
  setDataRoot(settingsIn({ dailyStop: 500 }));
  assert.equal(getSettings().dailyStop, 500);
  setDataRoot(settingsIn({ dailyStop: 1200 }));
  assert.equal(getSettings().dailyStop, 1200, 'the memoised settings belong to their own store');
});
