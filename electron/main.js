/**
 * Electron main process.
 *
 * Owns the window, a loopback static server for the exported Next.js UI, and
 * the bridge to the core worker. It deliberately does no analysis itself — see
 * worker.js for why.
 *
 * Dev:  MSCAN_DEV=1 electron .   (loads http://localhost:3000 from `next dev`)
 * Prod: electron .               (serves ./out over 127.0.0.1)
 */

import { app, BrowserWindow, ipcMain, shell, dialog, Menu, screen } from 'electron';
import { Worker } from 'node:worker_threads';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadState, trackState } from './windowState.js';
import { createBridge } from './bridge.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const isDev = process.env.MSCAN_DEV === '1';

let mainWindow = null;
let staticServer = null;

/**
 * The worker bridge lives in bridge.js so its lifecycle rules can be tested
 * without Electron — see the invariant documented there and test/bridge.test.js.
 */
let bridge = null;

// ─────────────────────────────────────────────────────────────────────────────
// Worker bridge
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Where the bar store lives. Defaults to the OS app-data folder so a packaged
 * install behaves like a normal desktop app; MSCAN_DATA_DIR overrides it, which
 * is how the CLI and the app can be pointed at the same store.
 */
function dataRoot() {
  return process.env.MSCAN_DATA_DIR || app.getPath('userData');
}

/**
 * Carry the store over from the app's former name.
 *
 * userData is derived from the app name, so renaming MBreakOut to MBOut points
 * Electron at a directory that does not exist yet. Everything the app has ever
 * built - the bar store, the settings, the calibration, the window state -
 * would still be sitting in the old folder, invisible, and the app would open
 * looking freshly installed with an empty universe.
 *
 * Renaming the folder once, on the first launch under the new name, keeps it.
 * The paths are built from `appData` rather than `getPath('userData')` because
 * the latter already answers with the new name. It runs before the first read,
 * does nothing once the new folder exists, and treats a failed rename as
 * non-fatal - the worst case is the old store is left where it is.
 */
function adoptLegacyUserData() {
  const from = path.join(app.getPath('appData'), 'MBreakOut');
  const to = path.join(app.getPath('appData'), 'MBOut');
  if (!fs.existsSync(from) || fs.existsSync(to)) return;
  try {
    fs.renameSync(from, to);
    console.log(`[app] moved the store from ${from} to ${to}`);
  } catch (err) {
    console.warn(`[app] could not move the store out of ${from}: ${err.message}`);
  }
}

function startWorker() {
  bridge = createBridge({
    workerUrl: new URL('./worker.js', import.meta.url),
    workerData: { dataRoot: dataRoot() },
    resourceLimits: { maxOldGenerationSizeMb: 4096 },
    onProgress: ({ id, payload }) => mainWindow?.webContents.send('job:progress', { id, payload }),
    onFatal: ({ reason, error, lost }) => {
      dialog.showErrorBox(
        'Engine error',
        `${error?.message ?? `The analysis engine ${reason}.`}

` +
          `${lost} in-flight request${lost === 1 ? '' : 's'} failed. The engine has restarted — run the action again.`,
      );
    },
  });
}

function call(method, args) {
  if (!bridge) return Promise.reject(new Error('Engine not running'));
  return bridge.call(method, args);
}

// ─────────────────────────────────────────────────────────────────────────────
// Static server for the exported UI
// ─────────────────────────────────────────────────────────────────────────────

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

function serveStatic(root) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const url = new URL(req.url, 'http://127.0.0.1');
        let rel = decodeURIComponent(url.pathname);
        if (rel.endsWith('/')) rel += 'index.html';

        // Contain every request inside the export directory.
        //
        // A startsWith comparison is not containment: with root ".../out", the
        // path ".../outsider/x" passes it. Ask for the relative path instead —
        // anything outside begins with ".." or is absolute.
        let file = path.join(root, rel);
        const relToRoot = path.relative(path.resolve(root), path.resolve(file));
        if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) {
          res.writeHead(403).end('Forbidden');
          return;
        }
        if (!fs.existsSync(file) && fs.existsSync(`${file}.html`)) file = `${file}.html`;
        if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
          const fallback = path.join(root, 'index.html');
          if (fs.existsSync(fallback)) file = fallback;
          else {
            res.writeHead(404).end('Not found');
            return;
          }
        }
        res.writeHead(200, {
          'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
          'Cache-Control': 'no-cache',
        });
        fs.createReadStream(file).pipe(res);
      } catch (err) {
        res.writeHead(500).end(err.message);
      }
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      staticServer = server;
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Window
// ─────────────────────────────────────────────────────────────────────────────

function setZoom(delta) {
  const next = Math.max(-3, Math.min(3, mainWindow.webContents.getZoomLevel() + delta));
  mainWindow.webContents.setZoomLevel(next);
}

/** Path to the window icon, or null when it has not been generated yet. */
function windowIcon() {
  const file = path.join(ROOT, 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
  return fs.existsSync(file) ? file : null;
}

/** Title-bar height, matched to the app header so the window buttons line up. */
const TITLEBAR_H = 50;

/** Window background, seen only before the first paint and while resizing. */
const WINDOW_BG = { dark: '#0b0c10', light: '#f4f5f9' };

async function createWindow() {
  const isMac = process.platform === 'darwin';
  const state = loadState(dataRoot(), screen);

  mainWindow = new BrowserWindow({
    width: state.width,
    height: state.height,
    ...(Number.isFinite(state.x) ? { x: state.x, y: state.y } : {}),
    minWidth: 1080,
    minHeight: 680,
    backgroundColor: '#0b0c10',
    show: false,
    title: 'MBOut',
    // Windows and Linux take the window icon from here; macOS uses the bundle
    // icon electron-builder generates from build/icon.png.
    ...(windowIcon() ? { icon: windowIcon() } : {}),
    // The app's own header acts as the title bar.
    //
    // On Windows and Linux this used `titleBarOverlay`, which keeps OS-drawn
    // caption buttons on a strip Windows composites on top of the page. That
    // strip repaints on Chromium's schedule, not the page's, so it could not be
    // held in step through a theme cross-fade: the corner ran a frame or so
    // ahead or behind and drew as a lighter or darker rectangle — ~18 of 255
    // levels in a recorded swap, plainly visible against the flat header. No
    // amount of timing work closes that, because there are two repaint
    // pipelines. So the app draws its own minimise/maximise/close instead
    // (see Shell.jsx) and the corner becomes ordinary page content, on the same
    // clock as everything around it. The cost is Windows' Snap Layouts flyout
    // on hover, which only the overlay provides; Win+Z and edge-snapping still
    // work. macOS keeps its traffic lights, inset to sit on the header row.
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac ? { trafficLightPosition: { x: 16, y: (TITLEBAR_H - 16) / 2 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    // Maximise while still hidden, then show: no flash of a small window, and
    // unlike maximising at construction time the state actually sticks —
    // Windows discards it on a window that has never been shown.
    if (state.maximized) mainWindow.maximize();
    mainWindow.show();

    // Only start recording geometry once the window has settled. Attaching
    // earlier captures the transient startup size and writes it back as though
    // the user had chosen it, which then suppresses the maximise next launch.
    setTimeout(() => {
      if (!mainWindow.isDestroyed()) trackState(mainWindow, dataRoot());
    }, 600);
  });

  // The app's maximise button draws a different glyph when the window is
  // maximised, and the window reaches that state by routes the button knows
  // nothing about — a double-click on the header, Win+Up, a snap gesture.
  const pushWindowState = () => {
    if (mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('win:state', { maximized: mainWindow.isMaximized() });
  };
  mainWindow.on('maximize', pushWindowState);
  mainWindow.on('unmaximize', pushWindowState);

  // Without an application menu the standard accelerators would disappear with
  // it, so they are bound directly to the window instead.
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const mod = process.platform === 'darwin' ? input.meta : input.control;
    const key = (input.key || '').toLowerCase();

    const act = () => {
      if (key === 'f12' || (mod && input.shift && key === 'i')) return () => mainWindow.webContents.toggleDevTools();
      if (mod && key === 'r') return () => (input.shift ? mainWindow.webContents.reloadIgnoringCache() : mainWindow.webContents.reload());
      if (mod && (key === '=' || key === '+')) return () => setZoom(0.5);
      if (mod && key === '-') return () => setZoom(-0.5);
      if (mod && key === '0') return () => mainWindow.webContents.setZoomLevel(0);
      if (mod && key === 'q') return () => app.quit();
      if (mod && key === 'w') return () => mainWindow.close();
      return null;
    };

    const run = act();
    if (run) {
      event.preventDefault();
      run();
    }
  });

  // External links open in the real browser, never inside the app shell.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  let url;
  if (isDev) {
    url = 'http://localhost:3000';
  } else {
    const out = path.join(ROOT, 'out');
    if (!fs.existsSync(out)) {
      dialog.showErrorBox(
        'UI not built',
        'The exported interface is missing.\n\nRun `npm run build` once, then start the app again — or use `npm run app:dev` for live reloading.',
      );
      app.quit();
      return;
    }
    url = await serveStatic(out);
  }

  await mainWindow.loadURL(url);
  if (isDev) mainWindow.webContents.openDevTools({ mode: 'detach' });
}

/**
 * No application menu.
 *
 * A File/View/Help strip above the app's own header is the clearest visual tell
 * that a window is a wrapper around a web page. Everything it held is still
 * reachable: "Open data folder" is a button on the Data screen, the version
 * shows in the footer, and the standard accelerators are bound to the window in
 * createWindow().
 *
 * On macOS a null menu also removes the system-wide Edit menu, so that platform
 * keeps a minimal one — copy/paste in text fields depends on it.
 */
function buildMenu() {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: app.getName(),
        submenu: [
          {
            label: 'About MBOut',
            click: () =>
              dialog.showMessageBox(mainWindow, {
                type: 'info',
                title: 'MBOut',
                message: `MBOut ${app.getVersion()}`,
                detail:
                  'Momentum breakout scanner: pattern detection, star-rated setups and\n' +
                  'walk-forward backtesting on a local market-data store.\n\n' +
                  'Educational tool. Nothing here is financial advice, and backtested\n' +
                  'results are not a forecast.',
              }),
          },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      },
      { role: 'editMenu' },
      { role: 'windowMenu' },
    ]),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// IPC
// ─────────────────────────────────────────────────────────────────────────────

ipcMain.handle('core:call', async (_evt, method, args) => {
  try {
    const data = await call(method, args);
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  dataDir: dataRoot(),
  platform: process.platform,
  dev: isDev,
  // The renderer reserves room for the window buttons and marks the header as a
  // drag region only when the app is actually hosting the title bar.
  titleBarHeight: TITLEBAR_H,
  windowControls: process.platform === 'darwin' ? 'left' : 'right',
}));

/**
 * Follow the app theme with the window's own background colour.
 *
 * Nothing on screen depends on this while the app is running: it is what the
 * frame shows before the first paint and in the moment a resize outruns the
 * renderer. There is no caption strip left to keep in step, so it can simply
 * be set.
 */
ipcMain.handle('app:theme', (_evt, theme) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(WINDOW_BG[theme === 'light' ? 'light' : 'dark']);
  }
});

/**
 * Window controls.
 *
 * The buttons live in the page (see Shell.jsx), so the actions they used to get
 * from the OS have to be routed back to it.
 */
ipcMain.handle('win:action', (_evt, what) => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (what === 'minimize') mainWindow.minimize();
  else if (what === 'close') mainWindow.close();
  else if (what === 'maximize') {
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  }
  return mainWindow.isDestroyed() ? false : mainWindow.isMaximized();
});

ipcMain.handle('win:isMaximized', () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()));

ipcMain.handle('app:openDataDir', () => shell.openPath(dataRoot()));
ipcMain.handle('app:openExternal', (_evt, url) => {
  if (/^https?:\/\//.test(String(url))) shell.openExternal(String(url));
});

// ─────────────────────────────────────────────────────────────────────────────

// Windows groups taskbar buttons and picks the icon by AppUserModelID; without
// this an unpackaged run shows up as "Electron" with the default icon.
app.setName('MBOut');
app.setAppUserModelId('com.mbout.app');
adoptLegacyUserData();

app.whenReady().then(async () => {
  startWorker();
  buildMenu();
  await createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  app.isQuiting = true;
  bridge?.stop();
  // close() stops accepting new sockets but waits on keep-alive connections,
  // which the renderer holds open — without this the process can outlive the
  // window it was serving.
  staticServer?.closeAllConnections?.();
  staticServer?.close();
});
