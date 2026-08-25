/**
 * Serves the exported UI (./out) on a fixed port for visual inspection in a
 * plain browser. The analysis bridge is absent there, so the pages show their
 * "engine not attached" banner — this is for checking layout and styling, not
 * for using the app.
 *
 *   node scripts/preview.js [port]
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const port = Number(process.argv[2]) || 4321;
const root = path.join(process.cwd(), 'out');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

if (!fs.existsSync(root)) {
  console.error('No ./out directory — run `npm run build` first.');
  process.exit(1);
}

const STUB = `
(function () {
  var fx = null;
  var xhr = new XMLHttpRequest();
  xhr.open('GET', '/_fixture.json', false);
  try { xhr.send(); fx = JSON.parse(xhr.responseText); } catch (e) { fx = { rows: [] }; }
  var status = {
    store: { symbols: fx.universeSize || 0, totalBars: 1226000, bytes: 65800000,
             firstDay: 19560, lastDay: 20690, staleSymbols: 0, lastSync: Date.now() - 600000 },
    calibration: { usingModel: true, trades: 10694, monotonic: false,
                   createdAt: new Date().toISOString(),
                   modelValidation: { holdoutSeparation: 0.065 },
                   modelNote: 'Preview stub.' },
    settings: { providers: ['yahoo','nasdaq'], apiKeys: {}, exchanges: ['nasdaq','nyse','amex'],
                minPrice: 3, minDollarVolume: 3000000, minMarketCap: 300000000,
                historyYears: 3, benchmark: 'SPY', concurrency: 24 },
    detectors: [], states: [], providers: []
  };
  window.scanner = {
    call: function (m) {
      if (m === 'status') return Promise.resolve(status);
      if (m === 'getSettings') return Promise.resolve(status.settings);
      if (m === 'scan') return Promise.resolve(fx);
      if (m === 'listBacktests') return Promise.resolve([{ name: 'v3', bytes: 1, modified: Date.now() }]);
      if (m === 'detail') {
        var dx = new XMLHttpRequest();
        dx.open('GET', '/_detail.json', false);
        try { dx.send(); return Promise.resolve(JSON.parse(dx.responseText)); } catch (e) { return Promise.resolve(null); }
      }
      return Promise.resolve(null);
    },
    onProgress: function () { return function () {}; },
    info: function () { return Promise.resolve({ version: '2.0.0-preview', dev: true }); },
    openDataDir: function () {},
    openExternal: function (u) { window.open(u, '_blank'); }
  };
})();
`;

http
  .createServer((req, res) => {
    let rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    let file = path.join(root, rel);
    if (!path.resolve(file).startsWith(path.resolve(root))) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    if (!fs.existsSync(file) && fs.existsSync(`${file}.html`)) file = `${file}.html`;
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, '404.html');
    if (!fs.existsSync(file)) {
      res.writeHead(404).end('Not found');
      return;
    }

    // With ?stub=1 the served HTML gets a fake bridge injected ahead of the app
    // bundle, backed by a real scan dumped by scripts/fixture.js. That makes the
    // populated UI inspectable in a plain browser.
    if (file.endsWith('.html') && new URL(req.url, 'http://localhost').searchParams.get('stub') === '1') {
      const html = fs.readFileSync(file, 'utf8').replace('<head>', `<head><script>${STUB}</script>`);
      res.writeHead(200, { 'Content-Type': MIME['.html'] });
      res.end(html);
      return;
    }

    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  })
  .listen(port, '127.0.0.1', () => console.log(`Preview at http://127.0.0.1:${port}`));
