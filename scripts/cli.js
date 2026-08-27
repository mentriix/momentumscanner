#!/usr/bin/env node
/**
 * Headless CLI — the same core the desktop app drives, without the window.
 *
 *   node scripts/cli.js sync [--full] [--limit N]
 *   node scripts/cli.js status
 *   node scripts/cli.js scan [--stars N] [--state TRIGGERED,IMMINENT] [--setup VCP,EP] [--top N]
 *   node scripts/cli.js backtest [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--setups A,B] [--save name]
 *   node scripts/cli.js edge [--file run.json]
 *   node scripts/cli.js calibrate [--file run.json]
 *   node scripts/cli.js detail SYMBOL
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncHistory, storeStatus, selectSymbols, rankByLiquidity } from '../core/sync.js';
import { runScan, symbolDetail } from '../core/scanner.js';
import { runBacktest } from '../core/backtest/engine.js';
import { mineEdges } from '../core/backtest/edge.js';
import { calibrateStars, readCalibration } from '../core/backtest/calibrate.js';
import { fitWeights } from '../core/backtest/optimize.js';
import { fitModel } from '../core/backtest/model.js';
import { paths, getSettings, saveSettings } from '../core/config.js';
import { defaultFilters } from '../core/filters.js';
import { epochDayToISO } from '../core/util.js';

const args = process.argv.slice(2);
const cmd = args[0];

function flag(name, fallback = null) {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = args[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

const bytes = (b) => (b > 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${(b / 1e3).toFixed(0)} KB`);
const pad = (s, n) => String(s ?? '').padEnd(n);
const padL = (s, n) => String(s ?? '').padStart(n);

let lastLine = 0;
function progress(p) {
  const now = Date.now();
  if (now - lastLine < 400 && p.phase !== 'done') return;
  lastLine = now;
  const pct = p.total ? ` ${Math.round((p.done / p.total) * 100)}%` : '';
  process.stdout.write(`\r  ${pad(p.phase, 12)}${pad(p.message ?? '', 58)}${pct}   `);
  if (p.phase === 'done') process.stdout.write('\n');
}

// ─────────────────────────────────────────────────────────────────────────────

switch (cmd) {
  case 'sync':
    await doSync();
    break;
  case 'status':
    doStatus();
    break;
  case 'scan':
    doScan();
    break;
  case 'backtest':
    await doBacktest();
    break;
  case 'edge':
    doEdge();
    break;
  case 'calibrate':
    doCalibrate();
    break;
  case 'detail':
    doDetail(args[1]);
    break;
  case 'settings':
    doSettings();
    break;
  default:
    // fileURLToPath, not a hand-rolled pathname fix: the latter leaves %20 in
    // place, so the help text vanished under any path containing a space.
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(2, 14).join('\n').replace(/^ \* ?/gm, ''));
}

// ─────────────────────────────────────────────────────────────────────────────

async function doSync() {
  const full = Boolean(flag('full', false));
  const limit = Number(flag('limit', 0)) || 0;

  console.log(`\nSync ${full ? '(full history)' : '(incremental)'}\n`);
  let symbols;
  let selected;
  if (limit) {
    const sel = await selectSymbols({ onProgress: progress });
    selected = sel.selected;
    symbols = rankByLiquidity(sel.selected)
      .slice(0, limit)
      .map((s) => s.symbol);
    console.log(`\n  limiting to the ${symbols.length} most liquid of ${selected.length} symbols`);
  }

  const res = await syncHistory({ full, symbols, selected, onProgress: progress });
  console.log('');
  console.log(`  created ${res.created}  updated ${res.updated}  empty ${res.empty}  failed ${res.failed}  skipped ${res.skipped}`);
  console.log(`  ${res.storedSymbols} symbols stored, ${bytes(res.storeBytes)} on disk, ${res.elapsedSec}s`);
  if (res.failures.length) {
    console.log('\n  first failures:');
    for (const f of res.failures.slice(0, 8)) console.log(`    ${f}`);
  }
}

function doStatus() {
  const st = storeStatus();
  const cal = readCalibration();
  console.log('\nLocal store');
  console.log(`  symbols      ${st.symbols}`);
  console.log(`  bars         ${st.totalBars.toLocaleString()}`);
  console.log(`  size         ${bytes(st.bytes)}`);
  console.log(`  range        ${st.firstDay ? epochDayToISO(st.firstDay) : '-'} to ${st.lastDay ? epochDayToISO(st.lastDay) : '-'}`);
  console.log(`  stale (>5d)  ${st.staleSymbols}`);
  console.log(`  last sync    ${st.lastSync ? new Date(st.lastSync).toLocaleString() : 'never'}`);
  console.log(`  data dir     ${paths.bars}`);
  console.log(`\nCalibration    ${cal ? `${cal.trades} trades, cuts ${cal.starCuts.join(' / ')}${cal.monotonic ? '' : ' (not monotonic)'}` : 'none — stars use default cuts'}`);
}

function doScan() {
  // Defaults come from the shared filter module, so a CLI scan and an app scan
  // of the same store return the same rows. They used to disagree on five
  // filters at once.
  const d = defaultFilters();
  const minStars = Number(flag('stars', d.minStars));
  const top = Number(flag('top', 30));
  const states = flag('state') ? String(flag('state')).split(',') : d.states;
  const setups = flag('setup') ? String(flag('setup')).split(',') : d.setups;

  const res = runScan({ ...d, minStars, states, setups, minRS: Number(flag('rs', d.minRS)) });
  if (res.message) {
    console.log(`\n  ${res.message}`);
    return;
  }

  console.log(`\nScan as of ${res.asOf}  ·  ${res.universeSize} symbols  ·  ${res.elapsedMs}ms`);
  if (res.regime) console.log(`Regime: ${res.regime.label} (${res.regime.score}/100) — ${res.regime.summary}`);
  console.log(`Stars: ${res.calibrated ? 'calibrated from backtest' : 'DEFAULT cuts (run a backtest + calibrate)'}`);
  console.log(`${res.counts.examined} examined, ${res.counts.withSetup} with a setup, ${res.counts.filtered} passed filters\n`);

  console.log(
    `${pad('SYM', 7)}${pad('SETUP', 13)}${pad('STATE', 10)}${pad('★', 6)}${padL('SCORE', 6)}${padL('PRICE', 9)}${padL('PIVOT', 9)}${padL('STOP', 9)}${padL('RISK%', 7)}${padL('TO PIV%', 8)}${padL('RS', 4)}${padL('ADR%', 6)}  NOTES`,
  );
  console.log('─'.repeat(130));
  for (const r of res.rows.slice(0, top)) {
    console.log(
      pad(r.symbol, 7) +
        pad(r.setup, 13) +
        pad(r.state, 10) +
        pad('★'.repeat(r.stars), 6) +
        padL(r.score, 6) +
        padL(r.price, 9) +
        padL(r.pivot, 9) +
        padL(r.stop, 9) +
        padL(r.riskPct, 7) +
        padL(r.distToPivotPct, 8) +
        padL(r.rsRank, 4) +
        padL(r.adr, 6) +
        '  ' +
        (r.notes?.[0] ?? ''),
    );
  }
  if (res.rows.length > top) console.log(`\n  … ${res.rows.length - top} more`);
}

async function doBacktest() {
  const from = flag('from');
  const to = flag('to');
  const setups = flag('setups') ? String(flag('setups')).split(',') : undefined;
  const save = flag('save', `run-${new Date().toISOString().slice(0, 10)}`);

  console.log('\nBacktest\n');
  const res = runBacktest({
    from: from || undefined,
    to: to || undefined,
    setups,
    minRS: Number(flag('rs', 0)),
    minDollarVolume: Number(flag('dv', 2_000_000)),
    onProgress: progress,
  });
  process.stdout.write('\n');

  printBacktest(res);

  if (save) {
    const file = path.join(paths.backtests, `${save}.json`);
    fs.writeFileSync(file, JSON.stringify(res));
    console.log(`\n  saved to ${file}`);
  }
}

function printBacktest(res) {
  const s = res.stats;
  console.log(`\nPeriod ${res.meta.from} to ${res.meta.to}  ·  ${res.meta.symbols} symbols  ·  ${res.meta.elapsedSec}s`);
  console.log(`${res.meta.signalCount} signals produced ${res.meta.tradeCount} triggered trades\n`);

  console.log('Signal level (flat 1R per trade)');
  const o = s.overall;
  console.log(`  trades ${o.trades}   win ${o.winRate}%   expectancy ${o.expectancyR}R   PF ${o.profitFactor}   payoff ${o.payoffRatio}`);
  console.log(`  avg win ${o.avgWinR}R   avg loss ${o.avgLossR}R   avg hold ${o.avgBarsHeld} bars   t=${o.tStat}`);

  console.log('\nPortfolio');
  const p = s.portfolio;
  console.log(`  ${p.startEquity.toLocaleString()} to ${p.endEquity.toLocaleString()}  (${p.totalReturnPct}%, CAGR ${p.cagrPct}%)`);
  console.log(`  max drawdown ${p.maxDrawdownPct}%   Calmar ${p.calmar}   Sharpe ${p.sharpe}   trades taken ${p.tradesTaken}`);
  console.log(`  skipped: ${p.rejectedSlots} (no slot), ${p.rejectedDup} (already in that name)`);

  table('By setup', s.bySetup);
  table('By stars', s.byStars);
  table('By regime', s.byRegime);
  table('By exit', s.byExitReason);
  table('By year', s.byYear);

  console.log(`\n  ${res.meta.survivorshipNote}`);
}

function table(title, obj) {
  const keys = Object.keys(obj ?? {}).sort();
  if (!keys.length) return;
  console.log(`\n${title}`);
  console.log(`  ${pad('', 14)}${padL('n', 6)}${padL('win%', 7)}${padL('expR', 8)}${padL('PF', 7)}${padL('avgW', 7)}${padL('avgL', 7)}${padL('bars', 6)}`);
  for (const k of keys) {
    const a = obj[k];
    console.log(
      `  ${pad(k, 14)}${padL(a.trades, 6)}${padL(a.winRate, 7)}${padL(a.expectancyR, 8)}${padL(a.profitFactor, 7)}${padL(a.avgWinR, 7)}${padL(a.avgLossR, 7)}${padL(a.avgBarsHeld, 6)}`,
    );
  }
}

function loadRun() {
  const name = flag('file');
  const dir = paths.backtests;
  let file;
  if (name) {
    file = path.isAbsolute(String(name)) ? String(name) : path.join(dir, String(name).endsWith('.json') ? String(name) : `${name}.json`);
  } else {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    if (!files.length) throw new Error('No saved backtests — run `node scripts/cli.js backtest` first.');
    files.sort((a, b) => fs.statSync(path.join(dir, b)).mtimeMs - fs.statSync(path.join(dir, a)).mtimeMs);
    file = path.join(dir, files[0]);
  }
  console.log(`\n  using ${file}`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function doEdge() {
  const run = loadRun();
  const res = mineEdges(run.trades, { minSample: Number(flag('min', 40)) });
  if (res.error) {
    console.log(`\n  ${res.error}`);
    return;
  }

  console.log(`\nBaseline: ${res.baseline.trades} trades, expectancy ${res.baseline.expectancyR}R, win ${res.baseline.winRate}%`);
  console.log(`Tested ${res.method.conditionsTested} conditions on ${res.method.trainTrades} trades, held out ${res.method.holdoutTrades}.`);
  console.log(`Significance: |t| > 2.0 raw, |t| > ${res.method.bonferroniT} after multiple-testing adjustment.\n`);

  const head = `${pad('CONDITION', 42)}${padL('n', 6)}${padL('win%', 7)}${padL('expR', 8)}${padL('lift', 8)}${padL('t', 7)}${padL('holdR', 8)}`;

  console.log('Strongest single conditions');
  console.log(head);
  console.log('─'.repeat(86));
  for (const e of res.singles.slice(0, 20)) {
    console.log(
      pad(e.label, 42) + padL(e.trades, 6) + padL(e.winRate, 7) + padL(e.expectancyR, 8) +
      padL(e.lift > 0 ? `+${e.lift}` : e.lift, 8) + padL(e.tStat, 7) +
      padL(e.holdout?.expectancyR ?? '-', 8),
    );
  }

  if (res.pairs.length) {
    console.log('\nInteractions');
    console.log(head);
    console.log('─'.repeat(86));
    for (const e of res.pairs.slice(0, 12)) {
      console.log(
        pad(e.label, 42) + padL(e.trades, 6) + padL(e.winRate, 7) + padL(e.expectancyR, 8) +
        padL(e.lift > 0 ? `+${e.lift}` : e.lift, 8) + padL(e.tStat, 7) +
        padL(e.holdout?.expectancyR ?? '-', 8),
      );
    }
  }

  if (res.antiEdges.length) {
    console.log('\nConditions to avoid');
    console.log(head);
    console.log('─'.repeat(86));
    for (const e of res.antiEdges.slice(0, 10)) {
      console.log(
        pad(e.label, 42) + padL(e.trades, 6) + padL(e.winRate, 7) + padL(e.expectancyR, 8) +
        padL(e.lift, 8) + padL(e.tStat, 7) + padL(e.holdout?.expectancyR ?? '-', 8),
      );
    }
  }

  console.log(`\n  ${res.method.note}`);
}

function doCalibrate() {
  const run = loadRun();

  // Step 1: fit the scoring weights, validated on a chronological holdout.
  const fit = fitWeights(run.trades);
  if (fit.ok) {
    console.log(`\nWeight fit — train ${fit.train.trades} trades, holdout ${fit.holdout.trades}`);
    console.log(`  separation (top vs bottom quintile, in R)`);
    console.log(`    hand-set   train ${fit.train.baselineSeparation}   holdout ${fit.holdout.baselineSeparation}`);
    console.log(`    fitted     train ${fit.train.fittedSeparation}   holdout ${fit.holdout.fittedSeparation}`);
    console.log(`  ${fit.note}`);
    if (fit.adopt) {
      console.log(`  adopted weights: ${Object.entries(fit.weights).map(([k, v]) => `${k} ${v}`).join('  ')}`);
    }
    if (fit.ranking?.fitted?.length) {
      console.log(`\n  holdout expectancy by score quintile (fitted weights)`);
      for (const q of fit.ranking.fitted) {
        console.log(`    Q${q.quintile}  n=${padL(q.trades, 4)}  win ${padL(q.winRate, 5)}%  ${padL(q.expectancyR, 7)}R`);
      }
    }
  } else {
    console.log(`\n  weight fit skipped: ${fit.reason}`);
  }

  // Step 2: fit the evidence model — measured expected R per factor bucket.
  const model = fitModel(run.trades);
  if (model.ok) {
    const v = model.validation;
    console.log(`\nEvidence model — train ${v.trainTrades}, holdout ${v.holdoutTrades}, alpha ${model.alpha}`);
    console.log(`  separation (R, top vs bottom quintile): cv ${v.cvSeparation}  train ${v.trainSeparation}  holdout ${v.holdoutSeparation}`);
    console.log(`  ${model.note}`);
    if (v.holdoutQuintiles?.length) {
      console.log(`\n  holdout: predicted vs actual`);
      console.log(`    ${pad('', 5)}${padL('n', 6)}${padL('pred R', 9)}${padL('actual R', 10)}${padL('win%', 8)}`);
      for (const q of v.holdoutQuintiles) {
        console.log(`    ${pad('Q' + q.quintile, 5)}${padL(q.trades, 6)}${padL(q.predictedR, 9)}${padL(q.expectancyR, 10)}${padL(q.winRate, 8)}`);
      }
    }
    if (model.adopt) {
      console.log(`\n  star bands (measured on holdout)${model.monotonic ? '' : ' — NOT monotonic'}`);
      console.log(`    ${pad('STARS', 8)}${padL('n', 6)}${padL('win%', 8)}${padL('expR', 8)}${padL('PF', 7)}`);
      for (const k of [5, 4, 3, 2, 1]) {
        const a = model.starStats[k];
        console.log(`    ${pad('★'.repeat(k), 8)}${padL(a.trades, 6)}${padL(a.winRate, 8)}${padL(a.expectancyR, 8)}${padL(a.profitFactor, 7)}`);
      }
    }
  } else {
    console.log(`\n  evidence model skipped: ${model.reason}`);
  }

  // Step 3: cut the composite-score bands as a fallback, under whichever
  // weights won, and persist everything.
  const res = calibrateStars(run.trades, {
    weights: fit.ok && fit.adopt ? fit.weights : null,
    model: model.ok ? model : null,
  });
  if (!res.ok) {
    console.log(`\n  ${res.reason}`);
    return;
  }
  console.log(`\nCalibrated on ${res.trades} trades. Score cuts: ${res.starCuts.join(' / ')}`);
  console.log(`  ${res.note}\n`);
  console.log(`  ${pad('STARS', 8)}${padL('n', 7)}${padL('win%', 8)}${padL('expR', 8)}${padL('PF', 7)}${padL('avgW', 7)}${padL('avgL', 7)}`);
  for (const k of [5, 4, 3, 2, 1]) {
    const a = res.stars[k];
    console.log(`  ${pad('★'.repeat(k), 8)}${padL(a.trades, 7)}${padL(a.winRate, 8)}${padL(a.expectancyR, 8)}${padL(a.profitFactor, 7)}${padL(a.avgWinR, 7)}${padL(a.avgLossR, 7)}`);
  }
  console.log(`\n  written to ${paths.calibration}`);
}

function doDetail(symbol) {
  if (!symbol) {
    console.log('  usage: node scripts/cli.js detail SYMBOL');
    return;
  }
  const d = symbolDetail(symbol.toUpperCase());
  if (!d) {
    console.log(`  no local data for ${symbol}`);
    return;
  }
  console.log(`\n${d.symbol} — ${d.name}   as of ${d.asOf}`);
  console.log(`  price ${d.stats.price}  ADR ${d.stats.adr}%  RS rank ${d.rsRank}  RSI ${d.stats.rsi}  ADX ${d.stats.adx}`);
  console.log(`  ${d.stats.distHighPct}% from 52w high, ${d.stats.aboveLowPct}% above 52w low`);
  console.log(`  returns: 1m ${d.stats.roc21}%  3m ${d.stats.roc63}%  12m ${d.stats.roc252}%`);
  if (!d.setups.length) {
    console.log('\n  no setup detected right now');
    return;
  }
  for (const s of d.setups) {
    console.log(`\n  ${s.type}  ${s.state}  ${starText(s.stars)}  score ${s.score}`);
    console.log(`    pivot ${s.pivot.toFixed(2)}  stop ${s.stop.toFixed(2)}  risk ${s.riskPct.toFixed(1)}%  to pivot ${s.distToPivotPct.toFixed(1)}%`);
    console.log(`    ${s.notes.join('; ')}`);
    if (s.hist) console.log(`    history at ${s.stars}★: ${s.hist.trades} trades, ${s.hist.winRate}% win, ${s.hist.expectancyR}R`);
  }
}

function doSettings() {
  const key = args[1];
  const value = args[2];
  if (!key) {
    console.log(JSON.stringify(getSettings(), null, 2));
    return;
  }
  const parsed = value === 'true' ? true : value === 'false' ? false : Number.isFinite(+value) ? +value : value;
  const patch = {};
  let node = patch;
  const parts = key.split('.');
  parts.forEach((p, i) => {
    if (i === parts.length - 1) node[p] = parsed;
    else node = node[p] = {};
  });
  saveSettings(patch);
  console.log(`  set ${key} = ${parsed}`);
}
