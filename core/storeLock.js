/**
 * Reader/writer lock over the bar store (audit F32).
 *
 * The worker handles every message the moment it arrives, and a sync yields at
 * each network await. A scan arriving during one of those awaits ran against a
 * store where some symbols had been rewritten and some had not — per-file
 * atomicity meant nothing was torn, but the result mixed two generations of the
 * data and nothing said so.
 *
 * The rule is the ordinary one: many readers, or one writer, never both.
 *
 *   readers  scan, detail, backtest, edge, calibrate, validate
 *   writers  sync, prune
 *
 * Writers also wait for in-flight readers, because a scan that started before a
 * sync is entitled to finish against the store it began with — a 2 s scan is
 * not worth interrupting, and killing it would only move the inconsistency
 * somewhere harder to see.
 *
 * There is no timeout here on purpose. A stuck job is the bridge's problem and
 * it already has a request timeout; adding a second one here would just produce
 * a lock released while its holder is still writing.
 */

/** Deferred promise: the queue holds these and resolves them in order. */
function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

export function createStoreLock() {
  let activeReaders = 0;
  let writing = false;
  const waitingWriters = [];
  const waitingReaders = [];

  function drain() {
    // A waiting writer goes first once the store is quiet, so a steady stream
    // of scans cannot starve a sync out indefinitely.
    if (!writing && activeReaders === 0 && waitingWriters.length) {
      writing = true;
      waitingWriters.shift().resolve();
      return;
    }
    // Readers only proceed when no writer holds or is waiting.
    if (!writing && waitingWriters.length === 0) {
      while (waitingReaders.length) {
        activeReaders++;
        waitingReaders.shift().resolve();
      }
    }
  }

  async function acquireRead() {
    if (!writing && waitingWriters.length === 0) {
      activeReaders++;
      return;
    }
    const d = deferred();
    waitingReaders.push(d);
    await d.promise;
  }

  function releaseRead() {
    activeReaders = Math.max(0, activeReaders - 1);
    drain();
  }

  async function acquireWrite() {
    if (!writing && activeReaders === 0 && waitingWriters.length === 0) {
      writing = true;
      return;
    }
    const d = deferred();
    waitingWriters.push(d);
    await d.promise;
  }

  function releaseWrite() {
    writing = false;
    drain();
  }

  return {
    /** Run `fn` with shared access. Many of these can overlap. */
    async read(fn) {
      await acquireRead();
      try {
        return await fn();
      } finally {
        releaseRead();
      }
    },

    /** Run `fn` with exclusive access. Nothing else touches the store meanwhile. */
    async write(fn) {
      await acquireWrite();
      try {
        return await fn();
      } finally {
        releaseWrite();
      }
    },

    /** For diagnostics and tests. */
    state: () => ({
      activeReaders,
      writing,
      waitingReaders: waitingReaders.length,
      waitingWriters: waitingWriters.length,
    }),
  };
}
