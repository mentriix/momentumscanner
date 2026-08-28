# Codex adversarial review — detector state classification

Routed because the user asked to verify work Claude had just written.
Codex CLI 0.146.1. Reviewed 5ab50bb..91ddc08.

## Accepted and fixed
1. P0 — EP and INSIDE_COIL excluded only bar i, not two: `i - MIN + 1` is `i-1`
   and highestHigh's bound is inclusive. Worse than reported: the EP gap search
   starts at k=i, so a gap printed today gave gapIdx=i and pivot=h[i] — the
   tautology survived in that path.
2. P1 — stopFor substituted `pivot * 0.5` for an unplaceable stop. That passes
   detectAll's sanity filter, so an invented price reached the screen labelled
   as the level that says the setup failed. Now returns the real value and the
   setup is dropped.
3. P2 — `barsSinceHigh > len * 0.9` could no longer reject anything once the
   ceiling window stopped reaching bar i. Measured against `len - 1` now.
4. P2 — two-bar exclusion stepped over yesterday's supply: a bar spiking to 110
   and closing at 98 left the older 100 rim as the pivot, so a close at 105 read
   as a breakout through resistance it had not touched. MIN_BARS_SINCE_HIGH is
   1: the ceiling excludes only the bar being classified.
5. Stale JSDoc in bits.jsx said "nine" conditions.

## Accepted as designed, now pinned by a test
- MA_PULLBACK can never be TRIGGERED. Its trigger is the high of the last two
  bars, which a valid bar cannot close above, so it is a forward buy-stop and
  reads IMMINENT. Codex called this a silent capability loss; it is the honest
  state, but it was undocumented and untested. Now asserted.

## Rejected
- None outright.

## Tests added (6)
Previous-bar clearance, same-day gap, MA pullback contract, per-detector trigger
coverage, unplaceable stop, ceiling-age boundary.

## Effect
TRIGGERED tightened: VCP 739->490, FLAT_BASE 803->483, HTF 231->90,
CUP_HANDLE 95->26, POCKET_PIVOT 524->419. 137/137 tests, no look-ahead,
deterministic.
