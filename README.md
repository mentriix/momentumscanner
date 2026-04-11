# Nasdaq Momentum Scanner

A full-stack Next.js stock scanner inspired by TC2000 EasyScan and Kris Quillamaggie's momentum strategy.

## Features

- Scans Nasdaq stocks for momentum setups
- 3 tabs: 1-Month, 3-Month, and 6-Month gainers
- TC2000-compatible formulas (ADR%, Growth from low, Percentile ranking)
- Dark trading-style UI
- Sort by any column, export to CSV
- 15-minute result cache (server-side)
- TradingView chart links for every ticker
- Free — no API key required (uses Yahoo Finance)

## Formulas

### ADR% (Average Daily Range)
```
ADR = 100 × ( mean(High[i] / Low[i]  for i = 0..19) − 1 )
```
Measures average volatility over the last 20 trading days.

### Growth (distance from N-day minimum low)
```
Growth1M = Close / MIN(Low,  last 22 days)   # ~1 month
Growth3M = Close / MIN(Low,  last 56 days)   # ~3 months
Growth6M = Close / MIN(Low,  last 126 days)  # ~6 months
```
A growth of 1.50 means the stock is 50% above its N-day low — a strong momentum signal.

### Dollar Volume
```
DollarVolume = Close × Volume
```

### Percentile Filter
Stocks are ranked by their growth value within the scanned universe.
Only stocks in the **93rd–100th percentile** are shown (adjustable via UI).

## Base Filters (all tabs)

| Filter | Default |
|---|---|
| Exchange | Nasdaq only |
| Dollar Volume | > $1,000,000 |
| ADR% | > 6% |
| Price | Adjustable (default: $1–∞) |

---

## Local Setup

### Prerequisites
- Node.js 18+
- npm or yarn

### Install & Run

```bash
# 1. Install dependencies
npm install

# 2. Start development server
npm run dev

# 3. Open in browser
# http://localhost:3000
```

### Production Build

```bash
npm run build
npm start
```

---

## Architecture

```
stock-scanner/
├── pages/
│   ├── index.js          # Main dashboard UI
│   ├── _app.js           # Global CSS wrapper
│   └── api/
│       └── scan.js       # POST /api/scan — scanner endpoint
├── components/
│   ├── StockTable.jsx    # Sortable results table + CSV export
│   ├── FilterPanel.jsx   # Price/ADR/volume filter inputs
│   └── LoadingSpinner.jsx
├── lib/
│   ├── cache.js          # In-memory TTL cache
│   ├── nasdaqList.js     # Fetches Nasdaq stock list
│   ├── dataFetcher.js    # Yahoo Finance historical data (batched)
│   └── scanner.js        # TC2000 formula calculations + filtering
└── styles/
    └── globals.css       # Dark trading theme
```

## Data Pipeline

```
1. GET Nasdaq stock list   →  api.nasdaq.com (public, no auth)
2. Pre-filter              →  dollar volume > $500K (quick pass)
3. Fetch OHLCV history     →  Yahoo Finance via yahoo-finance2
   - 195 calendar days (~130 trading days)
   - 20 concurrent requests, 200ms delay between batches
4. Calculate metrics       →  ADR%, Growth1M/3M/6M, DollarVolume
5. Base filters            →  DollarVol > $1M, ADR > 6%, price range
6. Percentile ranking      →  93rd–100th percentile by growth
7. Return + cache (15 min) →  JSON response to browser
```

## Performance Notes

- First scan: **30–90 seconds** depending on Nasdaq list size
- Subsequent scans: **< 1 second** (served from cache)
- Cache TTL: 15 minutes (server restarts clear cache)
- Typical result: 15–40 stocks per tab

## Troubleshooting

**Scan takes too long / times out**

Increase the Next.js API timeout or reduce the number of stocks scanned
by raising `minDollarVolume` in the filter panel (e.g., $5M instead of $1M).

**Yahoo Finance rate limiting**

If you see many `null` results, Yahoo Finance may be throttling.
Wait a few minutes and try again. The 200ms batch delay should prevent this
under normal conditions.

**Nasdaq API unreachable**

The app falls back to a hardcoded list of ~300 liquid Nasdaq stocks automatically.

---

## Disclaimer

This tool is for **educational purposes only**. Nothing here constitutes
financial advice. Past momentum is not a guarantee of future performance.
