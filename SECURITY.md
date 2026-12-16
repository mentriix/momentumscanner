# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| 2.0.0 (source on `main`) | Yes |
| Older commits | No |

`package.json` declares 2.0.0. There is no Git tag and no GitHub Release yet. Until `v2.0.0` is published, "supported" means the current `main` branch.

MBOut is a local desktop program. It is not a hosted service, and this repository does not operate accounts for users.

## Reporting a vulnerability

Report a vulnerability privately. Do not open a public GitHub issue, and do not include API keys, access tokens, or a live proof that hits a third-party market-data service.

1. Open a draft advisory: <https://github.com/mentriix/momentumscanner/security/advisories/new>
2. If private vulnerability reporting is not enabled on the repository, contact the maintainer at <https://github.com/mentriix> instead. Say that the message is a security report and wait for a private channel. Do not post the details on a public issue in the meantime.

The maintainer is one person. There is no bug-bounty program and no promised response window. A report that includes a fix is welcome. Please allow time for a reply before any public write-up.

## What belongs in a report

- A local bug that leaks a provider key into a log, a window title, or a committed file.
- A crash or data-loss bug in the on-disk store that can be triggered by ordinary market data.
- A dependency vulnerability that is reachable from the app.

## What does not

- Trading losses, or disagreement with a grade or a backtest statistic.
- Rate limits, outages, or terms of Yahoo, Nasdaq, Alpaca, Polygon, or Tiingo. Those are third-party services. Keys for them are entered by the person running the app and stored under the local data root (`settings.json`). They are not issued by this project.

## Secrets in the tree

Do not commit `.env` files, `data/`, `settings.json`, or a settings export. `.gitignore` already excludes `.env*` and `data/`. If you find a key that was committed, report it as a vulnerability and rotate the key at the provider. Do not paste the key into the report; name the file path and the commit.
