/**
 * Window geometry persistence.
 *
 * A trading tool is a full-screen instrument; opening in a small floating box
 * that has to be maximised by hand every launch is friction with no upside. So
 * the app opens maximised by default, and after that it simply reopens however
 * the user last left it — including which display it was on.
 *
 * The saved bounds are validated against the displays actually attached now,
 * because a window restored onto a monitor that has since been unplugged is
 * invisible and looks like a crash.
 */

import fs from 'node:fs';
import path from 'node:path';

const FILE = 'window-state.json';
const DEFAULT = { width: 1520, height: 940, maximized: true };

export function loadState(dataDir, screen) {
  let saved = null;
  try {
    saved = JSON.parse(fs.readFileSync(path.join(dataDir, FILE), 'utf8'));
  } catch {
    return { ...DEFAULT };
  }

  const state = {
    width: Number(saved.width) || DEFAULT.width,
    height: Number(saved.height) || DEFAULT.height,
    maximized: saved.maximized !== false,
  };

  // Only restore a position that still lands on a connected display.
  if (Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    const visible = screen.getAllDisplays().some((d) => {
      const b = d.workArea;
      return (
        saved.x + state.width > b.x &&
        saved.x < b.x + b.width &&
        saved.y + 40 > b.y && // at least the title bar must be reachable
        saved.y < b.y + b.height
      );
    });
    if (visible) {
      state.x = saved.x;
      state.y = saved.y;
    }
  }

  return state;
}

/**
 * Persist geometry on move/resize/close. Debounced, because dragging a window
 * fires these continuously.
 */
export function trackState(win, dataDir) {
  let timer = null;

  const save = () => {
    if (win.isDestroyed()) return;
    // While maximised or full-screen, getBounds() reports the expanded size —
    // keep the last normal bounds so unmaximising restores something sensible.
    const normal = win.isMaximized() || win.isFullScreen() ? win.getNormalBounds() : win.getBounds();
    const state = {
      x: normal.x,
      y: normal.y,
      width: normal.width,
      height: normal.height,
      maximized: win.isMaximized() || win.isFullScreen(),
    };
    try {
      fs.writeFileSync(path.join(dataDir, FILE), JSON.stringify(state));
    } catch {
      /* geometry is a convenience; never let it break shutdown */
    }
  };

  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(save, 400);
  };

  for (const evt of ['resize', 'move', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) {
    win.on(evt, schedule);
  }
  win.on('close', () => {
    clearTimeout(timer);
    save();
  });
}
