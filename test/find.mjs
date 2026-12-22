// The worker of test/chain.test.mjs: one findPauses against the pretend RPC, in a thread of its own, so that a search that never ends
// can be stopped from outside. Not a test by itself.
import { workerData, parentPort } from 'node:worker_threads';
const chain = await import('../chain.js');
Object.assign(chain.NETWORKS[workerData.net], workerData.conf);
if (workerData.fixed) Math.random = () => 0.999999;                  // the servers in the order given: the shuffle swaps nothing
if (workerData.back) {                                               // the clock of the computer so many seconds back once the height is read, as in find.py
  const height = chain.Chain.prototype.height, real = Date.now;
  chain.Chain.prototype.height = async function () { const got = await height.call(this); Date.now = () => real() - workerData.back * 1000; return got; };
}
try {
  const [r] = await Promise.all(Array.from({ length: workerData.twice ? 2 : 1 }, () => chain.findPauses(workerData.net, workerData.id)));   // twice: two readings at once
  parentPort.postMessage(r.inSet ? { inSet: true, round: r.round, head: r.head, tip: r.tip, tipTime: r.tipTime, seenAt: r.seenAt, pace: r.pace, fast: r.fast, slow: r.slow, knownUntil: r.knownUntil, starts: r.starts, share: r.share, shareEpoch: r.shareEpoch, pauses: r.pauses } : { inSet: false });
} catch (e) { parentPort.postMessage({ error: e.message }); }
