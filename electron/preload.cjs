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

const { contextBridge, ipcRenderer } = require('electron');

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
