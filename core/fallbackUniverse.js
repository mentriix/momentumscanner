/**
 * Offline fallback universe.
 *
 * Only used when the NASDAQ Trader symbol directory is unreachable. Deliberately
 * broad rather than "the mega caps": a momentum scanner that can only see AAPL
 * and MSFT is useless, so this covers the liquid mid/large-cap names across
 * sectors where momentum setups actually appear.
 *
 * Rows are [symbol, name, exchange] to keep the file compact.
 */

export const FALLBACK_UNIVERSE = [
  // ── Mega / large-cap tech ────────────────────────────────────────────────
  ['AAPL', 'Apple', 'nasdaq'], ['MSFT', 'Microsoft', 'nasdaq'], ['NVDA', 'NVIDIA', 'nasdaq'],
  ['AMZN', 'Amazon', 'nasdaq'], ['META', 'Meta Platforms', 'nasdaq'], ['GOOGL', 'Alphabet', 'nasdaq'],
  ['TSLA', 'Tesla', 'nasdaq'], ['AVGO', 'Broadcom', 'nasdaq'], ['NFLX', 'Netflix', 'nasdaq'],
  ['ORCL', 'Oracle', 'nyse'], ['CRM', 'Salesforce', 'nyse'], ['ADBE', 'Adobe', 'nasdaq'],
  ['AMD', 'Advanced Micro Devices', 'nasdaq'], ['INTC', 'Intel', 'nasdaq'], ['QCOM', 'Qualcomm', 'nasdaq'],
  ['TXN', 'Texas Instruments', 'nasdaq'], ['MU', 'Micron', 'nasdaq'], ['AMAT', 'Applied Materials', 'nasdaq'],
  ['LRCX', 'Lam Research', 'nasdaq'], ['KLAC', 'KLA Corp', 'nasdaq'], ['ASML', 'ASML', 'nasdaq'],
  ['MRVL', 'Marvell', 'nasdaq'], ['NXPI', 'NXP Semiconductors', 'nasdaq'], ['ON', 'ON Semiconductor', 'nasdaq'],
  ['MCHP', 'Microchip', 'nasdaq'], ['SNPS', 'Synopsys', 'nasdaq'], ['CDNS', 'Cadence', 'nasdaq'],
  ['ARM', 'Arm Holdings', 'nasdaq'], ['SMCI', 'Super Micro Computer', 'nasdaq'], ['DELL', 'Dell', 'nyse'],
  ['HPE', 'Hewlett Packard Enterprise', 'nyse'], ['CSCO', 'Cisco', 'nasdaq'], ['ANET', 'Arista Networks', 'nyse'],
  ['IBM', 'IBM', 'nyse'], ['NOW', 'ServiceNow', 'nyse'], ['INTU', 'Intuit', 'nasdaq'],
  ['PANW', 'Palo Alto Networks', 'nasdaq'], ['CRWD', 'CrowdStrike', 'nasdaq'], ['ZS', 'Zscaler', 'nasdaq'],
  ['FTNT', 'Fortinet', 'nasdaq'], ['OKTA', 'Okta', 'nasdaq'], ['S', 'SentinelOne', 'nyse'],
  ['DDOG', 'Datadog', 'nasdaq'], ['SNOW', 'Snowflake', 'nyse'], ['MDB', 'MongoDB', 'nasdaq'],
  ['NET', 'Cloudflare', 'nyse'], ['PLTR', 'Palantir', 'nasdaq'], ['TEAM', 'Atlassian', 'nasdaq'],
  ['HUBS', 'HubSpot', 'nyse'], ['VEEV', 'Veeva Systems', 'nyse'], ['WDAY', 'Workday', 'nasdaq'],
  ['TWLO', 'Twilio', 'nyse'], ['SHOP', 'Shopify', 'nasdaq'], ['SQ', 'Block', 'nyse'],
  ['PYPL', 'PayPal', 'nasdaq'], ['COIN', 'Coinbase', 'nasdaq'], ['HOOD', 'Robinhood', 'nasdaq'],
  ['MSTR', 'MicroStrategy', 'nasdaq'], ['RBLX', 'Roblox', 'nyse'], ['U', 'Unity Software', 'nyse'],
  ['APP', 'AppLovin', 'nasdaq'], ['TTD', 'Trade Desk', 'nasdaq'], ['DASH', 'DoorDash', 'nasdaq'],
  ['UBER', 'Uber', 'nyse'], ['LYFT', 'Lyft', 'nasdaq'], ['ABNB', 'Airbnb', 'nasdaq'],
  ['SPOT', 'Spotify', 'nyse'], ['SNAP', 'Snap', 'nyse'], ['PINS', 'Pinterest', 'nyse'],
  ['RDDT', 'Reddit', 'nyse'], ['MELI', 'MercadoLibre', 'nasdaq'], ['SE', 'Sea Limited', 'nyse'],
  ['GRAB', 'Grab Holdings', 'nasdaq'], ['NU', 'Nu Holdings', 'nyse'], ['SOFI', 'SoFi', 'nasdaq'],
  ['AFRM', 'Affirm', 'nasdaq'], ['TOST', 'Toast', 'nyse'], ['CRWV', 'CoreWeave', 'nasdaq'],
  ['PSTG', 'Pure Storage', 'nyse'], ['NTNX', 'Nutanix', 'nasdaq'], ['WDC', 'Western Digital', 'nasdaq'],
  ['STX', 'Seagate', 'nasdaq'], ['VRT', 'Vertiv', 'nyse'], ['CIEN', 'Ciena', 'nyse'],
  ['COHR', 'Coherent', 'nyse'], ['LITE', 'Lumentum', 'nasdaq'], ['ALAB', 'Astera Labs', 'nasdaq'],

  // ── Financials ───────────────────────────────────────────────────────────
  ['JPM', 'JPMorgan Chase', 'nyse'], ['BAC', 'Bank of America', 'nyse'], ['WFC', 'Wells Fargo', 'nyse'],
  ['C', 'Citigroup', 'nyse'], ['GS', 'Goldman Sachs', 'nyse'], ['MS', 'Morgan Stanley', 'nyse'],
  ['SCHW', 'Charles Schwab', 'nyse'], ['BLK', 'BlackRock', 'nyse'], ['BX', 'Blackstone', 'nyse'],
  ['KKR', 'KKR', 'nyse'], ['APO', 'Apollo Global', 'nyse'], ['ARES', 'Ares Management', 'nyse'],
  ['V', 'Visa', 'nyse'], ['MA', 'Mastercard', 'nyse'], ['AXP', 'American Express', 'nyse'],
  ['COF', 'Capital One', 'nyse'], ['DFS', 'Discover', 'nyse'], ['SYF', 'Synchrony', 'nyse'],
  ['PGR', 'Progressive', 'nyse'], ['ALL', 'Allstate', 'nyse'], ['TRV', 'Travelers', 'nyse'],
  ['CB', 'Chubb', 'nyse'], ['AIG', 'AIG', 'nyse'], ['MET', 'MetLife', 'nyse'],
  ['PRU', 'Prudential', 'nyse'], ['ICE', 'Intercontinental Exchange', 'nyse'], ['CME', 'CME Group', 'nasdaq'],
  ['SPGI', 'S&P Global', 'nyse'], ['MCO', 'Moody’s', 'nyse'], ['NDAQ', 'Nasdaq Inc', 'nasdaq'],

  // ── Healthcare / biotech ─────────────────────────────────────────────────
  ['LLY', 'Eli Lilly', 'nyse'], ['UNH', 'UnitedHealth', 'nyse'], ['JNJ', 'Johnson & Johnson', 'nyse'],
  ['ABBV', 'AbbVie', 'nyse'], ['MRK', 'Merck', 'nyse'], ['PFE', 'Pfizer', 'nyse'],
  ['TMO', 'Thermo Fisher', 'nyse'], ['ABT', 'Abbott', 'nyse'], ['DHR', 'Danaher', 'nyse'],
  ['AMGN', 'Amgen', 'nasdaq'], ['GILD', 'Gilead', 'nasdaq'], ['VRTX', 'Vertex Pharmaceuticals', 'nasdaq'],
  ['REGN', 'Regeneron', 'nasdaq'], ['BIIB', 'Biogen', 'nasdaq'], ['MRNA', 'Moderna', 'nasdaq'],
  ['ISRG', 'Intuitive Surgical', 'nasdaq'], ['SYK', 'Stryker', 'nyse'], ['BSX', 'Boston Scientific', 'nyse'],
  ['MDT', 'Medtronic', 'nyse'], ['EW', 'Edwards Lifesciences', 'nyse'], ['DXCM', 'DexCom', 'nasdaq'],
  ['PODD', 'Insulet', 'nasdaq'], ['ALNY', 'Alnylam', 'nasdaq'], ['NBIX', 'Neurocrine', 'nasdaq'],
  ['UTHR', 'United Therapeutics', 'nasdaq'], ['EXAS', 'Exact Sciences', 'nasdaq'], ['NTRA', 'Natera', 'nasdaq'],
  ['HIMS', 'Hims & Hers', 'nyse'], ['CRSP', 'CRISPR Therapeutics', 'nasdaq'], ['BEAM', 'Beam Therapeutics', 'nasdaq'],
  ['MCK', 'McKesson', 'nyse'], ['CI', 'Cigna', 'nyse'], ['ELV', 'Elevance Health', 'nyse'],
  ['HCA', 'HCA Healthcare', 'nyse'], ['CVS', 'CVS Health', 'nyse'],

  // ── Consumer / retail ────────────────────────────────────────────────────
  ['WMT', 'Walmart', 'nyse'], ['COST', 'Costco', 'nasdaq'], ['TGT', 'Target', 'nyse'],
  ['HD', 'Home Depot', 'nyse'], ['LOW', 'Lowe’s', 'nyse'], ['TJX', 'TJX Companies', 'nyse'],
  ['ROST', 'Ross Stores', 'nasdaq'], ['DG', 'Dollar General', 'nyse'], ['DLTR', 'Dollar Tree', 'nasdaq'],
  ['NKE', 'Nike', 'nyse'], ['LULU', 'Lululemon', 'nasdaq'], ['DECK', 'Deckers Outdoor', 'nyse'],
  ['ONON', 'On Holding', 'nyse'], ['SKX', 'Skechers', 'nyse'], ['CROX', 'Crocs', 'nasdaq'],
  ['MCD', 'McDonald’s', 'nyse'], ['SBUX', 'Starbucks', 'nasdaq'], ['CMG', 'Chipotle', 'nyse'],
  ['DRI', 'Darden Restaurants', 'nyse'], ['YUM', 'Yum Brands', 'nyse'], ['WING', 'Wingstop', 'nasdaq'],
  ['PG', 'Procter & Gamble', 'nyse'], ['KO', 'Coca-Cola', 'nyse'], ['PEP', 'PepsiCo', 'nasdaq'],
  ['MNST', 'Monster Beverage', 'nasdaq'], ['CELH', 'Celsius Holdings', 'nasdaq'], ['KDP', 'Keurig Dr Pepper', 'nasdaq'],
  ['PM', 'Philip Morris', 'nyse'], ['MO', 'Altria', 'nyse'], ['DIS', 'Walt Disney', 'nyse'],
  ['CMCSA', 'Comcast', 'nasdaq'], ['TTWO', 'Take-Two Interactive', 'nasdaq'], ['EA', 'Electronic Arts', 'nasdaq'],
  ['DKNG', 'DraftKings', 'nasdaq'], ['LVS', 'Las Vegas Sands', 'nyse'], ['MGM', 'MGM Resorts', 'nyse'],
  ['RCL', 'Royal Caribbean', 'nyse'], ['CCL', 'Carnival', 'nyse'], ['NCLH', 'Norwegian Cruise', 'nyse'],
  ['MAR', 'Marriott', 'nasdaq'], ['HLT', 'Hilton', 'nyse'], ['BKNG', 'Booking Holdings', 'nasdaq'],
  ['EXPE', 'Expedia', 'nasdaq'], ['DAL', 'Delta Air Lines', 'nyse'], ['UAL', 'United Airlines', 'nasdaq'],
  ['LUV', 'Southwest Airlines', 'nyse'],

  // ── Industrials / defense / transport ────────────────────────────────────
  ['GE', 'GE Aerospace', 'nyse'], ['BA', 'Boeing', 'nyse'], ['RTX', 'RTX Corp', 'nyse'],
  ['LMT', 'Lockheed Martin', 'nyse'], ['NOC', 'Northrop Grumman', 'nyse'], ['GD', 'General Dynamics', 'nyse'],
  ['LHX', 'L3Harris', 'nyse'], ['HWM', 'Howmet Aerospace', 'nyse'], ['TDG', 'TransDigm', 'nyse'],
  ['AXON', 'Axon Enterprise', 'nasdaq'], ['CAT', 'Caterpillar', 'nyse'], ['DE', 'Deere', 'nyse'],
  ['HON', 'Honeywell', 'nasdaq'], ['MMM', '3M', 'nyse'], ['EMR', 'Emerson Electric', 'nyse'],
  ['ETN', 'Eaton', 'nyse'], ['PH', 'Parker Hannifin', 'nyse'], ['ROK', 'Rockwell Automation', 'nyse'],
  ['UNP', 'Union Pacific', 'nyse'], ['CSX', 'CSX', 'nasdaq'], ['NSC', 'Norfolk Southern', 'nyse'],
  ['UPS', 'United Parcel Service', 'nyse'], ['FDX', 'FedEx', 'nyse'], ['URI', 'United Rentals', 'nyse'],
  ['PWR', 'Quanta Services', 'nyse'], ['BLDR', 'Builders FirstSource', 'nyse'], ['CARR', 'Carrier Global', 'nyse'],
  ['JCI', 'Johnson Controls', 'nyse'], ['TT', 'Trane Technologies', 'nyse'],

  // ── Energy / materials / utilities ───────────────────────────────────────
  ['XOM', 'Exxon Mobil', 'nyse'], ['CVX', 'Chevron', 'nyse'], ['COP', 'ConocoPhillips', 'nyse'],
  ['EOG', 'EOG Resources', 'nyse'], ['SLB', 'SLB', 'nyse'], ['OXY', 'Occidental Petroleum', 'nyse'],
  ['PSX', 'Phillips 66', 'nyse'], ['MPC', 'Marathon Petroleum', 'nyse'], ['VLO', 'Valero Energy', 'nyse'],
  ['FANG', 'Diamondback Energy', 'nasdaq'], ['HAL', 'Halliburton', 'nyse'], ['DVN', 'Devon Energy', 'nyse'],
  ['FCX', 'Freeport-McMoRan', 'nyse'], ['NEM', 'Newmont', 'nyse'], ['NUE', 'Nucor', 'nyse'],
  ['STLD', 'Steel Dynamics', 'nasdaq'], ['CLF', 'Cleveland-Cliffs', 'nyse'], ['X', 'United States Steel', 'nyse'],
  ['AA', 'Alcoa', 'nyse'], ['MP', 'MP Materials', 'nyse'], ['LIN', 'Linde', 'nasdaq'],
  ['SHW', 'Sherwin-Williams', 'nyse'], ['ECL', 'Ecolab', 'nyse'], ['APD', 'Air Products', 'nyse'],
  ['NEE', 'NextEra Energy', 'nyse'], ['DUK', 'Duke Energy', 'nyse'], ['SO', 'Southern Company', 'nyse'],
  ['CEG', 'Constellation Energy', 'nasdaq'], ['VST', 'Vistra', 'nyse'], ['TLN', 'Talen Energy', 'nasdaq'],
  ['NRG', 'NRG Energy', 'nyse'], ['FSLR', 'First Solar', 'nasdaq'], ['ENPH', 'Enphase Energy', 'nasdaq'],
  ['CCJ', 'Cameco', 'nyse'], ['LEU', 'Centrus Energy', 'amex'], ['OKLO', 'Oklo', 'nyse'],
  ['SMR', 'NuScale Power', 'nyse'],

  // ── Real estate / misc ───────────────────────────────────────────────────
  ['AMT', 'American Tower', 'nyse'], ['PLD', 'Prologis', 'nyse'], ['EQIX', 'Equinix', 'nasdaq'],
  ['DLR', 'Digital Realty', 'nyse'], ['SPG', 'Simon Property', 'nyse'], ['O', 'Realty Income', 'nyse'],
  ['BRK.B', 'Berkshire Hathaway', 'nyse'], ['LIN', 'Linde', 'nasdaq'], ['ACN', 'Accenture', 'nyse'],
  ['ADP', 'ADP', 'nasdaq'], ['PAYX', 'Paychex', 'nasdaq'], ['FI', 'Fiserv', 'nyse'],
  ['GEV', 'GE Vernova', 'nyse'], ['SN', 'SharkNinja', 'nyse'], ['RKLB', 'Rocket Lab', 'nasdaq'],
  ['ASTS', 'AST SpaceMobile', 'nasdaq'], ['LUNR', 'Intuitive Machines', 'nasdaq'], ['ACHR', 'Archer Aviation', 'nyse'],
  ['JOBY', 'Joby Aviation', 'nyse'], ['IONQ', 'IonQ', 'nyse'], ['RGTI', 'Rigetti Computing', 'nasdaq'],
];
