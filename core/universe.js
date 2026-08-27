/**
 * Symbol universe.
 *
 * Primary source is the official NASDAQ Trader symbol directory — the same
 * files the exchanges publish for their members. They are plain pipe-delimited
 * text, need no auth, never rate-limit, and carry the flags we need to strip
 * the junk that ruins a momentum scan:
 *
 *   nasdaqlisted.txt   every Nasdaq-listed security
 *   otherlisted.txt    NYSE / NYSE American / ARCA / BATS / IEX
 *
 * We drop test issues, when-issued lines, and (by default) ETFs, then keep only
 * common-stock ticker shapes. Market cap and dollar volume come from the quote
 * provider afterwards, so the universe file itself stays cheap and stable.
 */

import fs from 'node:fs';
import { fetchRetry } from './util.js';
import { paths, getSettings, USER_AGENT, writeJsonAtomic, readJsonSafe } from './config.js';
import { FALLBACK_UNIVERSE } from './fallbackUniverse.js';

const NASDAQ_TRADER = 'https://www.nasdaqtrader.com/dynamic/SymDir';
const UNIVERSE_TTL_MS = 12 * 60 * 60 * 1000; // 12 h — listings barely move intraday

const EXCHANGE_CODE = {
  A: 'amex', // NYSE American
  N: 'nyse',
  P: 'arca',
  Z: 'bats',
  V: 'iex',
};

/**
 * @returns {Promise<Array<{symbol:string,name:string,exchange:string,etf:boolean}>>}
 */
export async function fetchUniverse({ force = false } = {}) {
  if (!force) {
    const cached = readCache();
    if (cached) return cached;
  }

  const settings = getSettings();
  let list = [];
  try {
    const [nasdaq, other] = await Promise.all([fetchNasdaqListed(), fetchOtherListed()]);
    list = [...nasdaq, ...other];
    if (list.length < 500) throw new Error(`suspiciously small directory (${list.length})`);
  } catch (err) {
    console.warn('[universe] symbol directory unavailable, using bundled fallback:', err.message);
    list = FALLBACK_UNIVERSE.map((r) => ({ symbol: r[0], name: r[1], exchange: r[2], etf: false }));
  }

  const wanted = new Set(settings.exchanges ?? ['nasdaq', 'nyse', 'amex']);
  const filtered = list.filter(
    (s) => wanted.has(s.exchange) && (settings.includeETFs || !s.etf),
  );

  const deduped = [...new Map(filtered.map((s) => [s.symbol, s])).values()].sort((a, b) =>
    a.symbol.localeCompare(b.symbol),
  );

  writeCache(deduped);
  return deduped;
}

async function fetchNasdaqListed() {
  const text = await getText(`${NASDAQ_TRADER}/nasdaqlisted.txt`);
  // Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares
  return parsePipe(text, (f) => {
    if (f[3] === 'Y') return null; // test issue
    return { symbol: f[0], name: f[1], exchange: 'nasdaq', etf: f[6] === 'Y' };
  });
}

async function fetchOtherListed() {
  const text = await getText(`${NASDAQ_TRADER}/otherlisted.txt`);
  // ACT Symbol|Security Name|Exchange|CQS Symbol|ETF|Round Lot Size|Test Issue|NASDAQ Symbol
  return parsePipe(text, (f) => {
    if (f[6] === 'Y') return null; // test issue
    const exchange = EXCHANGE_CODE[f[2]];
    if (!exchange) return null;
    return { symbol: f[0], name: f[1], exchange, etf: f[4] === 'Y' };
  });
}

async function getText(url) {
  const resp = await fetchRetry(
    url,
    { headers: { 'User-Agent': USER_AGENT, Accept: 'text/plain,*/*' } },
    { retries: 2, timeoutMs: 20000 },
  );
  if (!resp.ok) throw new Error(`${url} HTTP ${resp.status}`);
  return resp.text();
}

/**
 * Parse a NASDAQ Trader pipe file. Skips the header, the "File Creation Time"
 * trailer, and any ticker shape that is not a plain common-stock symbol
 * (warrants `W`, units `U`, rights `R`, preferreds `$`/`p`, and so on).
 */
export function parsePipe(text, mapper) {
  const out = [];
  const lines = text.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.startsWith('File Creation Time')) continue;
    const f = line.split('|');
    if (f.length < 4) continue;
    const row = mapper(f);
    if (!row?.symbol) continue;
    row.symbol = row.symbol.trim().toUpperCase();
    if (!isCommonStockSymbol(row.symbol)) continue;
    row.name = (row.name ?? row.symbol).replace(/\s+-\s+(Common Stock|Class [A-Z] Common Stock|Ordinary Shares).*$/i, '').trim();
    out.push(row);
  }
  return out;
}

/**
 * Ticker shapes we keep: 1-5 letters, optionally a single dotted class suffix
 * (BRK.B). Everything else — warrants, units, rights, preferreds, notes — is
 * noise for a momentum scan and is dropped.
 */
export function isCommonStockSymbol(sym) {
  if (!/^[A-Z]{1,5}(\.[A-Z])?$/.test(sym)) return false;
  if (/[$]/.test(sym)) return false;
  // 5-letter Nasdaq tickers ending in W/R/U/Q are warrants/rights/units/
  // bankrupt issues. `P` is deliberately not in the list despite naming
  // preferreds in the fifth position: it is also the last letter of ordinary
  // tickers (GRMP, SNCP), and dropping every one of them to catch a class of
  // security the ETF and test-issue flags already remove is the wrong trade.
  if (sym.length === 5 && /[WRUQ]$/.test(sym)) return false;
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// Cache
// ─────────────────────────────────────────────────────────────────────────────

function readCache() {
  try {
    const raw = JSON.parse(fs.readFileSync(paths.universe, 'utf8'));
    if (Date.now() - raw.fetchedAt > UNIVERSE_TTL_MS) return null;
    if (!Array.isArray(raw.symbols) || !raw.symbols.length) return null;
    return raw.symbols;
  } catch {
    return null;
  }
}

function writeCache(symbols) {
  try {
    writeJsonAtomic(paths.universe, { fetchedAt: Date.now(), symbols }, { pretty: false });
  } catch (err) {
    console.warn('[universe] cache write failed:', err.message);
  }
}

/** Cached universe without any network access. Returns [] when nothing is cached. */
export function cachedUniverse() {
  try {
    return JSON.parse(fs.readFileSync(paths.universe, 'utf8')).symbols ?? [];
  } catch {
    return [];
  }
}
