/**
 * Persisted UI preferences and the in-memory scan cache.
 *
 * Next.js unmounts a page when you navigate away, so component state — the
 * scanner's filters, the sort column — is gone by the time you come back. Two
 * separate problems, two separate fixes:
 *
 *   localStorage  keeps the *settings* across restarts of the whole app.
 *   module cache  keeps the last *result* for the session, so returning to the
 *                 Scanner shows the table instantly instead of re-running a scan
 *                 that would produce the same rows.
 *
 * Reads never happen during render — that would produce markup differing from
 * the prerendered HTML and break hydration. Callers load inside an effect.
 */

const KEY = 'mbreakout.prefs.v1';

function readAll() {
  if (typeof window === 'undefined') return {};
  try {
    return JSON.parse(window.localStorage.getItem(KEY)) ?? {};
  } catch {
    return {};
  }
}

function writeAll(obj) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(obj));
  } catch {
    /* private mode or quota — preferences are a convenience, not a requirement */
  }
}

/**
 * Load a saved section, merged over the supplied defaults so that a field added
 * in a later version still gets a sensible value from an older saved blob.
 */
export function loadPrefs(section, defaults) {
  const saved = readAll()[section];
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
  const all = readAll();
  all[section] = value;
  writeAll(all);
}

export function clearPrefs() {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    /* nothing to clear */
  }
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
