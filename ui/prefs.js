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

// Keeps the app's former name. This is a storage key, not a label: renaming it
// orphans every preference already saved under it, and the UI would come back
// with its columns, filters and thresholds reset for no reason the user asked for.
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

/**
 * Which store a result belongs to.
 *
 * The cache used to be keyed on the filters alone, and `clearScanCache` was
 * exported with no call site anywhere in the app. So a sync could replace every
 * bar in the store and the Scanner would still repaint the pre-sync rows on
 * return — and, because the page suppresses its automatic rescan whenever a
 * result is already present, it would not even look. Nothing on screen said the
 * rows were from before.
 *
 * Tying the entry to the store's own stamp fixes it without needing a call site
 * to remember: when the data moves, the key stops matching and the page scans.
 */
export const storeStamp = (status) =>
  status?.store ? `${status.store.lastSync ?? 0}:${status.store.lastDay ?? 0}:${status.store.symbols ?? 0}` : null;

export function putScan(filters, result, stamp) {
  cached = { key: scanCacheKey(filters), stamp: stamp ?? null, result, at: Date.now() };
}

/** The cached result for these exact filters against this exact store, or null. */
export function getScan(filters, stamp) {
  if (!cached) return null;
  if (cached.key !== scanCacheKey(filters)) return null;
  if (cached.stamp !== (stamp ?? null)) return null;
  return cached.result;
}

/**
 * Anything at all for this store, regardless of filters — used to repaint
 * immediately on return to the page. Still gated on the stamp, because a stale
 * repaint is the failure this whole section exists to prevent.
 */
export function lastScan(stamp) {
  if (!cached) return null;
  if (cached.stamp !== (stamp ?? null)) return null;
  return cached.result;
}

export function clearScanCache() {
  cached = null;
}
