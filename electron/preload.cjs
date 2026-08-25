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
 * Reserve room for the OS caption buttons before the first paint.
 *
 * The renderer used to learn this width from `app:info`, an async IPC round
 * trip that only resolves once the window is already on screen. For those few
 * frames the header laid itself out with no reserve at all, so its right-hand
 * controls painted underneath the minimise button — a blue rectangle in the
 * caption strip — and then jumped left. A preload runs at document start, so
 * injecting the reserve here means the very first frame is already correct.
 * `Shell` refines the figure from `navigator.windowControlsOverlay`, which is
 * exact; these literals only have to be close enough that nothing shifts.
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
      h(msg.payload);
    } catch {
      /* a broken listener must not break the others */
    }
  }
});

contextBridge.exposeInMainWorld('scanner', {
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

  /** Repaint the OS-drawn window buttons to match the app theme. */
  setTheme: (theme) => ipcRenderer.invoke('app:theme', theme),
});
