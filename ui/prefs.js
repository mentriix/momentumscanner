/**
 * Persisted UI preferences and the in-memory scan cache.
 *
 * Where they live, and why not localStorage
 * -----------------------------------------
 * The packaged app serves its interface from a loopback HTTP server that binds
 * to port 0 — a free port chosen by the OS at every launch. That makes the page
 * origin `http://127.0.0.1:<random>`, and every web-storage bucket is keyed by
 * origin, so localStorage started empty on every single run. Filters looked like
 * they saved during a session and then silently reset.
 *
 * So preferences go to disk through the engine bridge, beside the market data.
 * localStorage remains only as the fallback for opening the pages in a plain
 * browser, where there is no bridge.
 *
 * Reads are synchronous against an in-memory mirror; call `initPrefs()` once and
 * await it before the first read. Writes update the mirror immediately and are
 * flushed to disk on a short debounce, so dragging a slider does not hammer the
 * filesystem.
 */

import { useEffect, useState } from 'react';
import { api, hasBridge } from './api';

const KEY = 'mbreakout.prefs.v1';

let mirror = {};
let ready = null;
let flushTimer = null;

// ─────────────────────────────────────────────────────────────────────────────
// Backing store
// ─────────────────────────────────────────────────────────────────────────────

function readLocal() {
  if (typeof window === 'undefined') return {};
  try {
    return JSON.parse(window.localStorage.getItem(KEY)) ?? {};
  } catch {
    return {};
  }
}

function writeLocal(all) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* private mode or quota — preferences are a convenience, not a requirement */
  }
}

/** Hydrate the mirror. Idempotent; safe to call from every component. */
export function initPrefs() {
  if (ready) return ready;
  ready = (async () => {
    if (hasBridge()) {
      try {
        const disk = await api.getPrefs();
        mirror = disk && typeof disk === 'object' ? disk : {};
        return mirror;
      } catch {
        /* fall through to local storage */
      }
    }
    mirror = readLocal();
    return mirror;
  })();
  return ready;
}

function flush() {
  clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    const snapshot = { ...mirror };
    if (hasBridge()) api.putPrefs(snapshot).catch(() => writeLocal(snapshot));
    else writeLocal(snapshot);
  }, 250);
}

// ─────────────────────────────────────────────────────────────────────────────
// API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A saved section merged over the supplied defaults, so a field added in a later
 * version still gets a sensible value from an older saved blob.
 */
export function loadPrefs(section, defaults) {
  const saved = mirror[section];
  if (!saved || typeof saved !== 'object') return defaults;

  const out = { ...defaults };
  for (const [k, v] of Object.entries(saved)) {
    if (!(k in defaults)) continue; // drop keys the app no longer understands
    if (Array.isArray(defaults[k]) && !Array.isArray(v)) continue;
    if (typeof defaults[k] === 'number' && typeof v !== 'number' && v !== '') continue;
    out[k] = v;
  }
  return out;
}

export function savePrefs(section, value) {
  mirror[section] = value;
  flush();
}

export function clearPrefs() {
  mirror = {};
  flush();
}

/**
 * Await hydration inside a component. Returns false until preferences are
 * available, so a page can hold off reading them (and running its first scan)
 * until the saved values are in place rather than the defaults.
 */
export function usePrefsReady() {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    let alive = true;
    initPrefs().then(() => alive && setOk(true));
    return () => {
      alive = false;
    };
  }, []);
  return ok;
}

// ─────────────────────────────────────────────────────────────────────────────
// Scan result cache (per session, not persisted — results go stale on sync)
// ─────────────────────────────────────────────────────────────────────────────

let cached = null;

export const scanCacheKey = (filters) => JSON.stringify(filters);

export function putScan(filters, result) {
  cached = { key: scanCacheKey(filters), result, at: Date.now() };
}

/** The cached result for these exact filters, or null. */
export function getScan(filters) {
  if (!cached) return null;
  return cached.key === scanCacheKey(filters) ? cached.result : null;
}

/** Anything at all, regardless of filters — used to repaint immediately on return. */
export function lastScan() {
  return cached?.result ?? null;
}

export function clearScanCache() {
  cached = null;
}
