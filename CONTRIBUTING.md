# Contributing to MBOut

MBOut is maintained by Daniel Racu ([mentriix](https://github.com/mentriix)). The repository is [mentriix/momentumscanner](https://github.com/mentriix/momentumscanner). Version 2.0.0 in `package.json` is the version of the source tree. It is not a published GitHub Release yet.

By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## What help is useful

- A bug with steps, the commit you ran, the operating system, and the Node.js version.
- A failing test that pins a real defect in the engine or the UI.
- Documentation that matches the code.

A losing trade, or a backtest that does not match a number you hoped for, is not by itself a defect. The [disclaimer in the README](README.md#disclaimer) is part of the project.

## Setup

Node.js 22 and npm. CI uses Node.js 22.

```bash
git clone https://github.com/mentriix/momentumscanner.git
cd momentumscanner
npm ci
npm test
```

`npm test` runs the 13 files in `test/` with `node --test`. It does not need network access or API keys. Market-data fetches in the suite are stubbed.

There is no lint script and no ESLint config. Do not add a formatter pass over unrelated files in a functional change.

The desktop app:

```bash
npm run app:dev
```

`./data` is the store used when you run from source. It is gitignored. Do not commit it, `settings.json`, or anything else that contains API keys.

## Pull requests

1. Open an issue for a large change before writing it. Small fixes can go straight to a pull request.
2. Branch from `main`.
3. Keep the change focused. Do not mix a scanner-behavior change with unrelated cleanup.
4. Run `npm test`. If you change detection, execution, calibration, or sync, add or adjust a test in `test/`.
5. Update the README when a command, screen, or default changes.
6. Fill in the pull request template. Remove secrets from logs and fixtures.

The maintainer reviews pull requests when they can. There is no separate review team and no claim of a response-time guarantee.

## Releasing

Nothing in this repository has been tagged. After the maintenance pull request is merged and CI is green on `main`, a source release of the declared version is:

1. On the merge commit of `main`, confirm `package.json` still says `"version": "2.0.0"`.
2. Draft the GitHub Release notes from [CHANGELOG.md](CHANGELOG.md). Move the unreleased notes under `2.0.0` and set the date to the day you publish.
3. Create an annotated tag and a GitHub Release:

   ```bash
   git checkout main
   git pull
   git tag -a v2.0.0 -m "MBOut 2.0.0"
   git push origin v2.0.0
   ```

   Then publish the release in the GitHub UI, or with the GitHub CLI:

   ```bash
   gh release create v2.0.0 --title "MBOut 2.0.0" --notes-file CHANGELOG.md
   ```

4. This is a source release. The repository does not ship prebuilt installers. Do not attach binaries you have not built from that tag, and do not describe download or user counts the project does not have.

Do not publish the package to npm. `package.json` sets `"private": true` on purpose.

## Security

See [SECURITY.md](SECURITY.md). Do not file a public issue that contains an API key or a step-by-step abuse of a data provider.

## License

Contributions are under the [MIT License](LICENSE), copyright 2026 Daniel Racu, the same license as the rest of the repository.
