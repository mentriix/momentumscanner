# MBOut

[![CI](https://github.com/mentriix/momentumscanner/actions/workflows/ci.yml/badge.svg)](https://github.com/mentriix/momentumscanner/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**MBOut 2.0.0** is a desktop scanner for US stock momentum breakouts. It reads a local daily-bar store, detects eight setups, grades each one **A+ / A / B / C**, and can walk-forward backtest the same rules. A full scan of a store that is already on disk does not need the network.

The npm package name is `mbout`. The GitHub repository is [mentriix/momentumscanner](https://github.com/mentriix/momentumscanner). The package is marked `"private": true` and is not published to the npm registry. Version **2.0.0** is the version in `package.json`. It has not been tagged or published as a GitHub Release. There is no project website.

This is research software. It does not send orders. It is not financial advice.

## What it does

The scanner lists setups by how close they are to triggering. `core/patterns/common.js` classifies each bar from that bar's close:

| State | Meaning |
| --- | --- |
| `TRIGGERED` | The close went through the pivot, and not so far that it is already extended |
| `IMMINENT` | Still under the pivot, within 1.5× ADR and at most 4% away |
| `FORMING` | The structure is valid and price is further from the trigger |
| `EXTENDED` | The close is more than 2.5× ADR past the pivot |

The default scan includes `TRIGGERED`, `IMMINENT`, and `FORMING`. `EXTENDED` is detected and left out of the default, because price has already run.

Each row carries the trigger, an ATR-bounded stop, risk as a percent of price, an R multiple, and — once you set a daily stop — a position size taken from the grade's risk budget. Grades are a ranking used to order a watchlist and to size risk. They are not a forecast.

## Features

- Eight detectors in `core/patterns/detectors.js`: volatility contraction (VCP), flat base / Darvas box, cup with handle, high tight flag, episodic pivot, moving-average pullback, pocket pivot, and inside-day coil.
- Four grades, A+ through C, defined in `core/ratings.js`. The numeric field in the engine is still called `stars` and runs from 1 (C) to 4 (A+).
- A walk-forward backtest (`core/backtest/engine.js`) that arms a buy-stop on the signal bar and fills on a later bar, with slippage, commission, and a gap guard.
- An edge explorer that tests conditions against a saved trade log and reports a holdout the search did not use.
- A columnar on-disk store (`core/store.js`), one file per symbol, with no database and no native addon.
- A headless CLI (`scripts/cli.js`) that calls the same engine as the Electron app.
- Market data from Yahoo Finance and the Nasdaq public API with no key. Alpaca, Polygon.io, and Tiingo are optional and need keys you enter in the app. Keys stay in the local settings file. They are not part of this repository.

## Grades

`core/ratings.js` records the study behind the four grades: a walk-forward over 2017–2026, 108,092 backtested trades, with cuts at the 30th, 75th, and 92nd percentile of the fitted rank. Those figures live in that file. The test suite does not re-run that study, and a scan of your own store will not reproduce them.

| Grade | Share of that study | Recorded expectancy | Share of the daily stop (symbol / one trade) |
| --- | --- | --- | --- |
| C | 27.9% | −0.012R | 5% / 2% |
| B | 45.9% | +0.021R | 10% / 10% |
| A | 17.8% | +0.044R | 40% / 30% |
| A+ | 8.4% | +0.085R | 80% / 60% (80% ceiling) |

The same file says every step of that ladder was positive in the recorded test, that the B → A step was the soft one, and that all four grades were close to break-even before costs. If calibration cannot separate the bands, the UI keeps the grades as a rank and says they are uncalibrated.

An earlier revision of this README described a five-star score. That scale was removed. Commit `724c53f` records why five bands were dropped, and commit `ac4dff1` introduced A+ / A / B / C.

## Quick start

Requirements: Node.js 22 (the version [CI](.github/workflows/ci.yml) installs) and npm. `npm ci` downloads Electron. There is no lint script.

```bash
git clone https://github.com/mentriix/momentumscanner.git
cd momentumscanner
npm ci
npm test
```

Run the desktop app from source, with the Next.js UI and Electron together:

```bash
npm run app:dev
```

Build the UI once and open Electron without the dev server:

```bash
npm run build && npm run app
```

Package a desktop build (Windows NSIS and portable, plus the macOS and Linux targets listed in `package.json`):

```bash
npm run app:pack    # unpacked directory
npm run app:build   # installers
```

`npm run shortcut` is a Windows PowerShell script that installs a shortcut after `app:pack`. It does not run on macOS or Linux.

On first launch the store is empty. Open **Data** and run **Sync now**. That step needs the network. History comes from Yahoo Finance, with the Nasdaq public API as a fallback. Listings come from the Nasdaq Trader symbol directory. Test issues, warrants, units, rights, and preferreds are filtered out.

Then open **Backtest**, run a backtest, and calibrate grades from that run if you want the cuts measured on your store.

## Usage

Screens, from `components/Shell.jsx`:

| Screen | Role |
| --- | --- |
| Scanner | Rated setups from the local store |
| Backtest | Walk-forward run, equity curve, breakdowns, calibration |
| Edge | Condition mining on a saved run, with a holdout column |
| Data | Sync, providers, API keys, daily stop |

The CLI uses the same filters as the app (`core/filters.js`):

```bash
node scripts/cli.js sync --limit 1500
node scripts/cli.js scan --stars 3 --state TRIGGERED,IMMINENT
node scripts/cli.js backtest --from 2023-09-01 --save myrun
node scripts/cli.js edge --file myrun
node scripts/cli.js calibrate --file myrun
```

`--stars 3` keeps grades A and A+ (the internal values 3 and 4).

### Where the data lives

A packaged app stores data in the OS application-data folder (`MBOut` under the Electron user-data path; on Windows that is `%APPDATA%\MBOut`). A first launch under the name MBOut renames a leftover `MBreakOut` folder when one is present. Running from source uses `./data`, which is gitignored. Set `MSCAN_DATA_DIR` to point the CLI and the app at the same directory.

### Providers

Providers are tried in the order you configure. One that keeps failing is benched for a cooldown and then retried. It is not removed for the rest of the session.

| Provider | Key | Role in the default chain |
| --- | --- | --- |
| Yahoo Finance | no | Default history. Adjusted closes. |
| Nasdaq public API | no | Fallback history, and bulk market caps. Bars are not split-adjusted and are not spliced onto a Yahoo series. |
| Alpaca | key and secret | Up to 150 symbols per request (`SYMS_PER_REQ` in `core/providers/alpaca.js`). |
| Polygon.io | key | Grouped daily bars for a session. The free tier is paced. |
| Tiingo | token | End-of-day history, one symbol per request. |

Keys are typed in **Data → Providers** and written to `settings.json` under the data root. Do not commit that file.

### Storage

Bars are a binary columnar file per symbol. The project notes in `core/store.js` and the previous README measured about 38 KB per symbol for three years of daily bars. That size depends on how much history you sync.

## How the backtest avoids fooling itself

- Indicators at bar `i` use bars `0..i` only. A test truncates the series and checks the boundary.
- A setup on bar `i` arms a buy-stop. The fill is on a later bar, at the worse of the pivot and that bar's open, plus slippage and commission. A large gap through the pivot is skipped.
- Relative-strength ranks are snapshotted monthly and applied only to later days.
- One trade per bar per symbol.
- Trades still open when the data ends are left out of calibration.
- The edge miner reports a Bonferroni bar and a holdout column.

**Survivorship.** The universe is built from current listings, so delisted companies are absent. `core/backtest/engine.js` states that this flatters long-side absolute returns. Comparisons between setups, scores, and regimes are what calibration uses, and those are less affected than the absolute equity curve. Treat the curve as a research output.

## Tests

```bash
npm test
```

That runs `node --test "test/*.test.js"`: 13 files covering the store format, corporate-action adjustments, indicators, pattern state, execution, portfolio stats, the evidence model, ratings, the worker bridge, file locking, and sync bookkeeping. Fetches in the universe tests are stubbed. No API key and no live market-data call is required.

`test/icon.test.js` reads `build/icon.ico` and `build/icon.png`, which are committed. If those files are missing it skips with "run `npm run icons` first".

There is no ESLint (or other linter) configuration. CI runs the test script only. See [.github/workflows/ci.yml](.github/workflows/ci.yml).

## Layout

```
core/                 engine (Node, no UI)
  store.js            columnar OHLCV files
  providers/          yahoo, nasdaq, alpaca, polygon, tiingo
  universe.js         Nasdaq Trader symbol directory
  sync.js             incremental history sync
  indicators.js       indicators, precomputed into typed arrays
  patterns/           eight detectors and shared geometry
  regime.js           benchmark trend and breadth
  scoring.js          composite score and grade assignment
  ratings.js          A+ / A / B / C labels and risk budgets
  scanner.js          live scan
  backtest/           walk-forward engine, rules, stats, edge, model, calibration
electron/             window, loopback server, worker thread, IPC bridge
pages/ components/    Next.js UI, statically exported
scripts/cli.js        headless commands
test/                 node:test files
```

The scan runs on one long-lived worker thread so the dataset cache stays warm and a backtest does not freeze the window.

## Icon

`public/favicon.svg` is the source for the UI. `npm run icons` redraws it and writes `build/icon.ico` and `build/icon.png` for electron-builder. The script has no image-library dependency.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). The code of conduct is [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Vulnerability reports go through [SECURITY.md](SECURITY.md). History of the tree is in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE). Copyright 2026 Daniel Racu.

## Disclaimer

Educational tool. Nothing in this repository is financial advice, a solicitation, or a promise of return. Backtested expectancy is not a forecast. Past momentum does not determine future performance. A grade is a rank from a model with the limitations recorded in `core/ratings.js` and `core/backtest/engine.js`, including survivorship bias and bands that sit close to break-even before costs. You can lose money trading any setup this program surfaces.
