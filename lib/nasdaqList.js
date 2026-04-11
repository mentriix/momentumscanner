/**
 * Fetches the full Nasdaq stock list from Nasdaq's public screener API.
 *
 * Pre-filter: market cap >= MIN_MARKET_CAP removes shell companies and
 * true OTC micro-caps that would never pass the $1M dollar-volume filter.
 * No artificial stock count cap — scans the entire exchange.
 */

const NASDAQ_SCREENER_URL =
  'https://api.nasdaq.com/api/screener/stocks?tableonly=true&limit=5000&exchange=nasdaq';

const MIN_MARKET_CAP    = 1_000_000_000; // $1B — matches TC2000 "High Cap" universe
const LIST_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour — list barely changes intraday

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

export async function fetchNasdaqStocks() {
  // Serve from module-level cache if still fresh (saves ~1-2s per scan)
  if (_listCache && Date.now() - _listCachedAt < LIST_CACHE_TTL_MS) {
    return _listCache;
  }

  try {
    const resp = await fetch(NASDAQ_SCREENER_URL, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122 Safari/537.36',
        Accept: 'application/json, text/plain, */*',
      },
      signal: AbortSignal.timeout(20_000),
    });

    if (!resp.ok) throw new Error(`Nasdaq screener HTTP ${resp.status}`);

    const json = await resp.json();
    const rows = json?.data?.table?.rows ?? [];
    if (rows.length === 0) throw new Error('Empty rows from Nasdaq API');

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
          /^[A-Z]{1,5}$/.test(s.symbol) &&   // plain ticker letters only
          s.marketCap >= MIN_MARKET_CAP &&
          s.price > 0,
      )
      .sort((a, b) => b.marketCap - a.marketCap);

    console.log(
      `[nasdaqList] ${rows.length} raw → ${stocks.length} after filter (mktcap ≥ $${MIN_MARKET_CAP / 1e6}M)`,
    );
    _listCache    = stocks;
    _listCachedAt = Date.now();
    return stocks;
  } catch (err) {
    console.error('[nasdaqList] API failed, using fallback:', err.message);
    return FALLBACK_STOCKS;
  }
}

// ---------------------------------------------------------------------------
// Fallback list — ~100 liquid Nasdaq names
// ---------------------------------------------------------------------------
const FALLBACK = [
  'AAPL','MSFT','NVDA','AMZN','META','GOOGL','TSLA','AVGO','COST','NFLX',
  'AMD','ADBE','QCOM','INTU','AMAT','LRCX','KLAC','MRVL','PANW','SNPS',
  'CDNS','MCHP','GILD','REGN','VRTX','AMGN','ISRG','MRNA','COIN','CRWD',
  'ZS','OKTA','DDOG','SNOW','NET','PLTR','ABNB','UBER','SHOP','MELI',
  'SPOT','SNAP','TEAM','HUBS','VEEV','MDB','DOCU','TWLO','SMCI','PSTG',
  'NTNX','LULU','CELH','MNST','TTWO','EA','RBLX','MSTR','RIOT','MARA',
  'FTFT','GRMN','ZBRA','KEYS','NTAP','CSCO','INTC','ORCL','DELL','HPE',
];
export const FALLBACK_STOCKS = FALLBACK.map(s => ({ symbol: s, name: s, price: 0, marketCap: 1e10 }));
