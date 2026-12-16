# Changelog

All notable changes to MBOut are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

This repository has no Git tags and no GitHub Releases. `package.json` has declared **2.0.0** since the first commit. The notes under `2.0.0` are a summary of `git log` on `main`, not a record of a published release. Subjects below are the commit subjects, grouped by date.

## [Unreleased]

Maintenance only. Scanner, backtest, and grading behavior are unchanged.

- Add an MIT license, copyright 2026 Daniel Racu, and `"license": "MIT"` in `package.json`.
- Add GitHub Actions CI that runs `npm ci` and `npm test` on push to `main` and on pull requests. No linter is configured, so CI does not run one.
- Rewrite the README for version 2.0.0, including the A+ / A / B / C grades, and add contributing, conduct, and security docs plus issue and pull request templates.
- Remove `three-brain-out/`. It held an unused review note and diff from 2026-08-27 and was not imported by the app.
- Set the package author, repository, and bugs URL. Do not set `homepage`: the repository's GitHub website field points at a URL that returns 404, and there is no replacement site.

## [2.0.0] - Unreleased

Declared version of the source tree through `795a11d` (2026-09-03). Not tagged.

### 2026-09-03

- Report how a sync ended, and stop timing out the ones that are still talking.
- Let the table headers wrap so the columns stop running off the edge.
- Give each grade its own colour, and spend the fill on A+.
- Grade setups A+ / A / B / C, and size risk against the grade.

### 2026-09-01

- Stop a rate limit from stranding two thirds of the store.

### 2026-08-28

- Stop rating setups on a score that ranks backwards.
- Rate setups in two bands, because five was never measurable. (Superseded on 2026-09-03 by the four-grade scale.)
- Backtest the history the store holds, not three hard-coded years.
- Stop re-walking every bar file to answer the same question.
- Refuse the session that is still trading, and re-cut the scale on every sync.
- Let the person who typed a key read it back.
- Rename the app to MBOut.
- Stop a failed symbol-directory fetch from shrinking the universe.
- Re-cut the star scale for the population the classifier now produces.
- Measure a ceiling to yesterday, and drop a stop that cannot be placed.

### 2026-08-27

- Leave relative strength to the Min RS control.
- Show what the rows are standing on, and stop capping the stop.
- Make a breakout mean the close went through the trigger.
- Let the trend template use the RS bar the scan is set to.
- Make the star rating work without being calibrated, and complete the template.
- Fix the scanner regressions the remediation introduced.
- Merge audit remediation: data integrity, execution and calibration.
- Refuse a series the provider serves inconsistent with itself.
- Say where survivorship actually reaches.
- Fix data-integrity, execution and calibration defects found in the audit.

### 2026-08-26

- Stop drawing scrollbars anywhere in the window.
- Let a third header click hand the table back to the scanner's order.
- Give the light chart the dark theme's own line colours.
- Lift the light theme's moving averages off the page.
- Stop measuring the backtest against its own unfinished trades.
- Float the window buttons, and stop reserving a scrollbar column.
- Fix the font pipeline, and give the light theme an actual white.
- Keep liquid symbols in a limited sync, and record what the filter selected.
- Draw the window buttons in the page instead of the OS caption strip.
- Fix the blank Desktop icon and two title-bar artefacts.
- Fix preference persistence, smooth the theme swap, and rework the chart UI.
- Rewrite as MBreakOut: local data store, pattern engine, backtesting, desktop app.

### 2026-04-11

- Fix TradingView links for NYSE stocks to use the `NYSE:` prefix.
- Add a red accent theme when NYSE is selected.
- Add an NYSE/Nasdaq exchange selector to the navbar.
- Add a favicon and set the browser tab title to Momentum Stock Scanner.
- Initial commit: Nasdaq momentum scanner.

Commit list: <https://github.com/mentriix/momentumscanner/commits/main>. There is no `v2.0.0` tag to diff against.
