/**
 * Preload bridge.
 *
 * The renderer gets a small, explicit API surface and nothing else — no Node,
 * no filesystem, no arbitrary IPC channel names. Every core method is invoked
 * through one `call` funnel that the main process validates.
 *
 * CommonJS on purpose: Electron preload scripts only load as ESM with sandbox
 * disabled and an .mjs extension, and a .cjs preload works everywhere.
 */

const { contextBridge, ipcRenderer, webFrame } = require('electron');

/**
 * Reserve room for the window buttons before the first paint.
 *
 * macOS keeps the OS traffic lights on the left; everywhere else the app draws
 * its own three on the right, pinned to the header's edge. They span 128px, and
 * the reserve is 146 so the gap left of them is wide enough to read the theme
 * toggle as a separate control rather than a fourth window button. Doing this
 * here rather than from `app:info` matters
 * because that is an async IPC round trip which only resolves once the window
 * is on screen — the header would lay out with no reserve for the first few
 * frames, paint its controls under the buttons, and then jump.
 */
webFrame.insertCSS(
  process.platform === 'darwin'
    ? ':root{--wc-left:78px;--wc-right:0px}'
    : ':root{--wc-left:0px;--wc-right:146px}',
);

const progressHandlers = new Set();

ipcRenderer.on('job:progress', (_evt, msg) => {
  for (const h of progressHandlers) {
    try {
      // The id travels all the way from the worker and used to be dropped here,
      // so every screen received every job's progress and a sync started on the
      // Data page drove the Scanner's progress bar. Pass it on and let the
      // subscriber decide whether the update is theirs.
      h(msg.payload, msg.id);
    } catch {
      /* a broken listener must not break the others */
    }
  }
});

contextBridge.exposeInMainWorld('scanner', {
  /** Readable at first render, unlike `app:info` — the header needs it there. */
  platform: process.platform,

  /**
   * Invoke a core method. Resolves with the payload, or throws with the
   * engine's error message.
   */
  async call(method, args) {
    const res = await ipcRenderer.invoke('core:call', method, args);
    if (!res?.ok) throw new Error(res?.error ?? 'Engine call failed');
    return res.data;
  },

  /** Subscribe to progress events from long-running jobs. Returns an unsubscribe. */
  onProgress(handler) {
    progressHandlers.add(handler);
    return () => progressHandlers.delete(handler);
  },

  info: () => ipcRenderer.invoke('app:info'),
  openDataDir: () => ipcRenderer.invoke('app:openDataDir'),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),

  /** Keep the window's pre-paint background colour with the app theme. */
  setTheme: (theme) => ipcRenderer.invoke('app:theme', theme),

  /** Minimise / maximise / close, for the header's own window buttons. */
  win: (what) => ipcRenderer.invoke('win:action', what),
  isMaximized: () => ipcRenderer.invoke('win:isMaximized'),

  /** Fires when the window is maximised or restored by any route. */
  onWindowState(handler) {
    const fn = (_evt, state) => handler(state);
    ipcRenderer.on('win:state', fn);
    return () => ipcRenderer.off('win:state', fn);
  },
});
