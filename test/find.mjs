// The worker of test/chain.test.mjs: one findPauses against the pretend RPC, in a thread of its own, so that a search that never ends
// can be stopped from outside. Not a test by itself.
import { workerData, parentPort } from 'node:worker_threads';
const chain = await import('../chain.js');
Object.assign(chain.NETWORKS[workerData.net], workerData.conf);
try {
  const r = await chain.findPauses(workerData.net, workerData.id);
  parentPort.postMessage(r.inSet ? { inSet: true, round: r.round, head: r.head, pace: r.pace, knownUntil: r.knownUntil, starts: r.starts, pauses: r.pauses } : { inSet: false });
} catch (e) { parentPort.postMessage({ error: e.message }); }
