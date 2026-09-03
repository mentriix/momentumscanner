/**
 * Worker bridge.
 *
 * Lives apart from main.js so it can be tested without Electron — the lifecycle
 * rules below are the ones the audit found broken, and they are not the kind of
 * thing to leave asserted only by inspection.
 *
 * The invariant, stated once so the rest of the file can be read against it:
 *
 *     every request reaches exactly one terminal state, result or error,
 *     and one worker failure produces exactly one replacement worker
 *
 * Three things used to violate it.
 *
 * A worker that exited without emitting `error` — an out-of-memory kill against
 * the 4 GB limit, or a hard terminate — left `pending` untouched, so every
 * in-flight promise stayed unsettled forever. Nothing downstream had a timeout,
 * so the renderer showed a spinner for the rest of the session.
 *
 * An uncaught throw emits `error` and then `exit`, and both handlers called
 * startWorker(). The intermediate instance was never terminated and never
 * referenced again: a leaked thread holding a full dataset and its own memory
 * reservation, still listening on the same channel.
 *
 * And because request ids came from one global counter while every worker
 * closed over the same `pending` map, that leaked instance could answer id 7
 * and resolve a different request numbered 7 belonging to its successor — a
 * scan result delivered to a backtest call.
 */

import { Worker } from 'node:worker_threads';

/**
 * Default ceiling on how long a request may go SILENT.
 *
 * Silent, not unanswered. This started as a wall-clock limit on the whole
 * request, and a sync tripped it: three retry passes waiting out a rate limit
 * and a backtest on the way out take the job past fifteen minutes on a slow
 * day, while it is reporting progress the whole time. The renderer then showed
 * "sync did not respond within 15 minutes", the worker finished a minute later,
 * and the result had nowhere to go — the store was up to date and the screen
 * said it had failed.
 *
 * A job that keeps talking is not wedged. The timer restarts on every progress
 * message, so this bounds how long a request may go with no sign of life, which
 * is the thing a timeout is for.
 */
export const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * @param {object} opts
 * @param {URL|string} opts.workerUrl
 * @param {object} [opts.workerData]
 * @param {object} [opts.resourceLimits]
 * @param {(msg:{id:number,payload:any}) => void} [opts.onProgress]
 * @param {(info:{reason:string, error:Error, lost:number}) => void} [opts.onFatal]
 * @param {number} [opts.timeoutMs]
 * @returns {{call:Function, stop:Function, stats:Function}}
 */
export function createBridge({
  workerUrl,
  workerData,
  resourceLimits,
  onProgress,
  onFatal,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  const pending = new Map();
  let worker = null;
  let generation = 0;
  let replacing = false;
  let stopped = false;

  /** Settle every outstanding request as an error. Returns how many there were. */
  function failPending(err) {
    const entries = [...pending.values()];
    pending.clear();
    for (const e of entries) {
      clearTimeout(e.timer);
      e.reject(err);
    }
    return entries.length;
  }

  function start() {
    const mine = ++generation;
    const instance = new Worker(workerUrl, { workerData, ...(resourceLimits ? { resourceLimits } : {}) });
    worker = instance;

    instance.on('message', (msg) => {
      // A message from a superseded worker must not touch its successor's map.
      if (mine !== generation) return;
      if (!msg || msg.type === 'ready') return;
      const entry = pending.get(msg.id);
      if (!entry) return;

      if (msg.type === 'progress') {
        clearTimeout(entry.timer);
        entry.timer = arm(msg.id, entry.method);
        onProgress?.({ id: msg.id, payload: msg.payload });
        return;
      }
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.type === 'error') entry.reject(Object.assign(new Error(msg.message), { stack: msg.stack }));
      else entry.resolve(msg.payload);
    });

    const replace = (reason, err) => {
      if (stopped) return;
      if (mine !== generation) return; // the other event already handled it
      if (replacing) return;
      replacing = true;
      const lost = failPending(err);
      instance.terminate().catch(() => {});
      start();
      replacing = false;
      onFatal?.({ reason, error: err, lost });
    };

    instance.on('error', (err) => replace('crashed', err));
    instance.on('exit', (code) => {
      if (code === 0) return;
      replace('exited', new Error(`Analysis engine exited with code ${code}`));
    });
  }

  start();

  return {
    call(method, args) {
      return new Promise((resolve, reject) => {
        if (stopped || !worker) return reject(new Error('Engine not running'));
        const id = nextId();
        pending.set(id, { resolve, reject, timer: arm(id, method), method });
        worker.postMessage({ id, method, args });
      });
    },

    async stop() {
      stopped = true;
      failPending(new Error('Application is closing'));
      const w = worker;
      worker = null;
      await w?.terminate().catch(() => {});
    },

    stats: () => ({ pending: pending.size, generation }),
  };

  function nextId() {
    return nextId.n = (nextId.n ?? 0) + 1;
  }

  /** Start (or restart) the silence timer for one request. */
  function arm(id, method) {
    const timer = setTimeout(() => {
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      const mins = timeoutMs >= 60_000 ? `${Math.round(timeoutMs / 60000)} minutes` : `${timeoutMs} ms`;
      entry.reject(new Error(`${method} went silent for ${mins} and was given up on`));
    }, timeoutMs);
    timer.unref?.();
    return timer;
  }
}
