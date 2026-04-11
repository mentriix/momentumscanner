/**
 * Simple in-memory cache with TTL support.
 * Prevents hammering Yahoo Finance on every button click.
 */

const store = new Map();

export const cache = {
  get(key) {
    const entry = store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      store.delete(key);
      return null;
    }
    return entry.value;
  },

  set(key, value, ttlMs = 15 * 60 * 1000) {
    store.set(key, {
      value,
      expiresAt: Date.now() + ttlMs,
      createdAt: Date.now(),
    });
  },

  // Returns the raw entry { value, expiresAt, createdAt } — for warmer logic
  getRaw(key) {
    return store.get(key) ?? null;
  },

  delete(key) {
    store.delete(key);
  },

  clear() {
    store.clear();
  },

  // How many entries are alive
  size() {
    let count = 0;
    const now = Date.now();
    for (const [key, entry] of store) {
      if (now <= entry.expiresAt) count++;
      else store.delete(key);
    }
    return count;
  },
};
