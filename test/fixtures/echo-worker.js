/**
 * A stand-in for the real core worker, used by test/bridge.test.js.
 * Speaks the same protocol: { id, method, args } in, one terminal message out.
 */
import { parentPort } from 'node:worker_threads';

parentPort.on('message', async ({ id, method, args }) => {
  if (method === 'crash') throw new Error('deliberate crash');
  if (method === 'exit') process.exit(3);
  if (method === 'hang') return;                       // never answers
  if (method === 'fail') {
    parentPort.postMessage({ id, type: 'error', message: 'deliberate failure' });
    return;
  }
  if (method === 'progress') {
    parentPort.postMessage({ id, type: 'progress', payload: { phase: 'work' } });
  }
  if (method === 'slow') await new Promise((r) => setTimeout(r, args?.ms ?? 50));
  if (method === 'ticking') {
    // Reports progress every `every` ms for `ms` ms, then optionally goes
    // quiet for `silence` ms before answering.
    const every = args?.every ?? 20;
    const until = Date.now() + (args?.ms ?? 200);
    while (Date.now() < until) {
      parentPort.postMessage({ id, type: 'progress', payload: { phase: 'tick', at: Date.now() } });
      await new Promise((r) => setTimeout(r, every));
    }
    if (args?.silence) await new Promise((r) => setTimeout(r, args.silence));
  }
  parentPort.postMessage({ id, type: 'result', payload: { method, args, pid: process.pid } });
});

parentPort.postMessage({ id: null, type: 'ready' });
