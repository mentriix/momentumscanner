/**
 * Fetches the full NYSE stock list from Nasdaq's public screener API.
 */

const NYSE_SCREENER_URL =
  'https://api.nasdaq.com/api/screener/stocks?tableonly=true&limit=5000&exchange=nyse';

const MIN_MARKET_CAP    = 1_000_000_000;
const LIST_CACHE_TTL_MS = 60 * 60 * 1000;

let _listCache    = null;
let _listCachedAt = 0;

function parseMarketCap(str) {
  if (!str) return 0;
  return parseFloat(str.replace(/,/g, '')) || 0;
}

function parsePrice(str) {
  if (!str) return 0;
  return parseFloat(str.replace(/[$,]/g, '')) || 0;
}

export async function fetchNYSEStocks() {
  if (_listCache && Date.now() - _listCachedAt < LIST_CACHE_TTL_MS) {
    return _listCache;
  }

  try {
    const resp = await fetch(NYSE_SCREENER_URL, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122 Safari/537.36',
        Accept: 'application/json, text/plain, */*',
      },
      signal: AbortSignal.timeout(20_000),
    });

    if (!resp.ok) throw new Error(`NYSE screener HTTP ${resp.status}`);

    const json = await resp.json();
    const rows = json?.data?.table?.rows ?? [];
    if (rows.length === 0) throw new Error('Empty rows from NYSE API');

    const stocks = rows
      .map((r) => ({
        symbol: r.symbol?.trim(),
        name:   r.name ?? r.symbol,
        price:  parsePrice(r.lastsale),
        marketCap: parseMarketCap(r.marketCap),
      }))
      .filter(
        (s) =>
          s.symbol &&
          /^[A-Z]{1,5}$/.test(s.symbol) &&
          s.marketCap >= MIN_MARKET_CAP &&
          s.price > 0,
      )
      .sort((a, b) => b.marketCap - a.marketCap);

    console.log(
      `[nyseList] ${rows.length} raw → ${stocks.length} after filter (mktcap ≥ $${MIN_MARKET_CAP / 1e6}M)`,
    );
    _listCache    = stocks;
    _listCachedAt = Date.now();
    return stocks;
  } catch (err) {
    console.error('[nyseList] API failed, using fallback:', err.message);
    return FALLBACK_STOCKS;
  }
}

// ---------------------------------------------------------------------------
// Fallback list — ~80 liquid NYSE names
// ---------------------------------------------------------------------------
const FALLBACK = [
  'BRK','JPM','V','MA','UNH','JNJ','WMT','PG','HD','CVX',
  'XOM','BAC','KO','PFE','MRK','DIS','VZ','T','ABT','TMO',
  'ABBV','ACN','NKE','MCD','LLY','PM','UPS','HON','CAT','GE',
  'IBM','MMM','BA','RTX','LMT','GS','MS','AXP','BLK','SCHW',
  'C','WFC','USB','PNC','TFC','COF','AIG','MET','PRU','ALL',
  'SPG','AMT','PLD','CCI','EQIX','PSA','O','WPC','DLR','VTR',
  'NEE','DUK','SO','D','AEP','EXC','SRE','XEL','ES','ETR',
  'CVS','WBA','MCK','ABC','CAH','HCA','CNC','UHS','THC','HUM',
];
export const FALLBACK_STOCKS = FALLBACK.map(s => ({ symbol: s, name: s, price: 0, marketCap: 1e10 }));
