# MBreakOut

A desktop app that hunts for momentum setups **before** they break out, rates them 1–5 stars, and — crucially — backs the rating with a walk-forward backtest instead of an opinion.

Built on a local market-data store, so a full scan of a few thousand symbols takes under a second and needs no network at all.

---

## What it does

**Finds setups at every stage.** Eight patterns are detected bar by bar, and each is classified by how close it is to actually triggering:

| State | Meaning |
|---|---|
| `TRIGGERED` | Broke its pivot today |
| `IMMINENT` | Coiled under the pivot, within ~1.5 ADR — this is the watchlist |
| `FORMING` | Structure is valid, price is still away from the trigger |
| `EXTENDED` | Already ran past the pivot; chasing it is the mistake |

**Patterns detected:** volatility contraction (VCP), flat base / Darvas box, cup with handle, high tight flag, episodic pivot, moving-average pullback, pocket pivot, inside-day coil.

**Gives you the trade, not just the ticker.** Every row carries a buy-stop price, an ATR-bounded stop loss, the resulting risk percentage, R-multiple targets, and position size per unit of equity.

**Backtests everything.** A walk-forward engine replays the whole universe with no forward knowledge, produces a real equity curve, and breaks results down by setup, star band, market regime, exit reason and year.

**Mines for edge.** The edge explorer tests hundreds of conditions against the trade log and reports which ones survived on a holdout the search never touched.

---

## The star rating, honestly

Most scanners score setups with a hand-tuned formula. This one ships that formula too — and then tests it.

The result of that test is worth stating plainly, because it shaped the design:

- Fitting the nine scoring weights to maximise separation gave **0.41R on training data and −0.12R on the holdout**. A textbook overfit. The app detects this and **keeps the original weights**, reporting that the fit found noise.
- So the star rating instead comes from an **evidence model**: a fixed, small list of factors whose bucket-level expectancy is *measured* from historical trades, shrunk toward the mean by sample size, damped by a coefficient chosen with cross-validation inside the training split, and finally validated on the chronologically-latest 30% of trades.

The model is adopted **only** if the ranking holds out of sample — both a positive top-vs-bottom-quintile gap and a monotonically rising trend across all five quintiles. Otherwise the app says its stars are uncalibrated and shows them hollow.

On a 1,710-symbol / 3-year run the model was adopted with a **weak** signal: 0.039R of out-of-sample separation, quintile trend 0.90. That is genuinely useful for ordering a watchlist and genuinely *not* a promise about any single trade — and the UI says exactly that, including the standard error next to each band.

**Stars are a ranking, not a forecast.**

---

## Getting started

```bash
npm install
```

**Build a real, named application** (this is what puts `MBreakOut.exe` with its
own icon on your machine, rather than a window called "Electron"):

```bash
npm run app:pack
```

The result lands in `release/win-<arch>-unpacked/MBreakOut.exe`. For an
installer that creates Start Menu and Desktop shortcuts for you:

```bash
npm run app:build
```

To run it straight from source while developing:

```bash
npm run build && npm run app
```

With live reload:

```bash
npm run app:dev
```

### Where the data lives

The packaged app keeps its market store in the OS application-data folder
(`%APPDATA%\MBreakOut` on Windows). Running from source uses `./data` instead.
Point either at the other with `MSCAN_DATA_DIR`, which is also how the CLI and
the app share one store.

On first launch the store is empty. Open **Data → Sync now**. A few thousand symbols with three years of history takes a minute or two; every sync after that only fetches the new bars and finishes in seconds.

Then: **Backtest → Run backtest → Calibrate stars from this run.**

---

## Data

No API key required. History comes from Yahoo Finance, with the Nasdaq public API as a fallback, and the official NASDAQ Trader symbol directory for listings (test issues, warrants, units, rights and preferreds are filtered out).

Adding a key unlocks faster paths, configurable in **Data → Providers**:

| Provider | Key | Why |
|---|---|---|
| Yahoo Finance | no | Default. Fast, adjusted closes |
| Nasdaq public API | no | Fallback history; the only free source of bulk market caps |
| Alpaca | yes | 150 symbols per request — by far the fastest sync |
| Polygon.io | yes | One request returns the entire market for a session |
| Tiingo | yes | Cleanest end-of-day data |

Providers are tried in order and the next takes over on failure. One that keeps failing is benched for the session so a dead source cannot stall a sync.

### Storage

Bars are stored in a columnar binary format — one file per symbol, parallel typed arrays, no database and no native modules. About 38 KB per symbol for three years; 1,710 symbols is ~66 MB.

---

## Command line

The same engine runs headless:

```bash
node scripts/cli.js sync --limit 1500
```

```bash
node scripts/cli.js scan --stars 3 --state TRIGGERED,IMMINENT
```

```bash
node scripts/cli.js backtest --from 2023-09-01 --save myrun
```

```bash
node scripts/cli.js edge --file myrun
```

```bash
node scripts/cli.js calibrate --file myrun
```

Point the CLI and the app at the same store with `MSCAN_DATA_DIR`.

---

## How the backtest avoids fooling itself

This is the part that decides whether any of the above means anything.

- **No lookahead.** Every indicator at bar `i` depends only on bars `0..i`; a unit test truncates the series and asserts nothing changes at the boundary. Swing pivots are only *confirmed* after their right-hand bars, so a pattern is never detected using bars that had not printed yet.
- **Realistic execution.** A setup found on bar `i` arms a buy-stop at its pivot. The fill happens on the first later bar that trades through it, at the worse of the pivot and that bar's open, plus slippage and commission. A large gap through the pivot is skipped rather than chased.
- **Point-in-time ranking.** Relative-strength ranks are snapshotted monthly and only applied to later days.
- **One trade per bar per symbol.** Otherwise one stock in one base fires four correlated "trades" and inflates the sample.
- **Censored trades excluded from calibration.** Positions still open when the data ends have a truncated outcome, so they cannot flatter a star band.
- **Multiple-testing adjustment.** The edge miner reports a Bonferroni-adjusted significance bar alongside the raw one, plus a holdout column, because testing 300 conditions will always produce impressive-looking noise.

**Known limitation, stated up front:** the universe is built from *current* listings, so the study carries survivorship bias. Delisted companies are absent, which flatters absolute returns. Relative comparisons — between setups, score bands and regimes — are far less affected, and those are what the calibration actually uses.

---

## What the data said

From an 11,350-trade walk-forward run across 1,710 symbols (2023-09 → 2026-08), flat 1R risk per trade:

- Overall expectancy **0.119R**, 37.8% win rate, profit factor 1.27, t = 8.4.
- **Volatility is the dominant edge.** ADR ≥ 5% returned 0.45R against a 0.12R baseline — lower win rate, much bigger winners. The scorer's volatility curve was rewritten to match this after the miner found it.
- **Setup type matters more than pattern polish.** High tight flag 0.268R and VCP 0.201R against flat base 0.070R and MA pullback 0.060R.
- **Liquidity is a floor, not a virtue.** The less liquid half of the sample outperformed, so the liquidity score saturates around $8M/day rather than rewarding mega-caps.
- **Flashy factor combinations mostly evaporate.** Pairs showing +1.2R in training came back at −0.34R on the holdout. This is exactly what the holdout column is for.

Your own run will differ — that is the point of shipping the engine rather than the conclusions.

---

## Architecture

```
core/                    engine — pure Node, no UI dependency
  store.js               columnar binary OHLCV format
  providers/             yahoo · nasdaq · alpaca · polygon · tiingo + fallback chain
  universe.js            NASDAQ Trader symbol directory
  sync.js                incremental history sync
  indicators.js          all indicators, precomputed into typed arrays
  patterns/              the eight detectors + shared geometry
  regime.js              market regime from benchmark trend + breadth
  scoring.js             composite score, star assignment
  scanner.js             live scan orchestration
  backtest/
    engine.js            walk-forward simulator
    rules.js             entry, stop management, exits
    stats.js             metrics
    edge.js              condition mining with holdout validation
    model.js             evidence model behind the star rating
    optimize.js          weight fitting (and its rejection)
    calibrate.js         persists the calibration

electron/
  main.js                window, loopback static server, IPC
  worker.js              the engine, on one long-lived worker thread
  preload.cjs            narrow contextBridge surface

pages/ components/ ui/   Next.js interface, statically exported
scripts/
  cli.js                 headless access to everything
  make-icons.js          draws the app icon and encodes PNG/ICO, no dependencies
```

## Icon

`public/favicon.svg` is the source of truth for the interface; `scripts/make-icons.js`
redraws the same geometry with a small supersampling rasteriser and writes
`build/icon.ico` (7 sizes, 16-256px) and `build/icon.png` (1024px) for
electron-builder:

```bash
npm run icons
```

It has no dependencies — rasterising SVG would mean either a native module or a
headless browser, and the artwork is simple enough to draw directly. A test
asserts the two stay in sync, and `build/icon-sizes.png` is a magnified contact
sheet for checking that the arrow still reads at 16px.

The engine runs on a **single long-lived worker thread**: the dataset cache stays warm so repeat scans are instant, and a 35-second backtest never freezes the window.

---

## Testing

```bash
npm test
```

Covers the binary store round-trip, indicator correctness against hand calculations, and the no-lookahead property.

---

## Disclaimer

Educational tool. Nothing here is financial advice. Backtested results are not a forecast, past momentum does not predict future performance, and a five-star rating is a ranking produced by a model with measurable and openly-reported limitations.
