// What the schedule needs from the chain: the validators of an epoch with their stakes, and the round of a block.
// Public RPC only, about seven requests for a question. Nothing is sent anywhere else.
import { Schedule, pauses } from './schedule.js';

// skipped: rounds that had no block since the start, on 17 December 2026. Only a first guess, the search goes on from there.
export const NETWORKS = {
  mainnet: { rpc: ['https://rpc.monad.xyz', 'https://rpc1.monad.xyz', 'https://rpc2.monad.xyz', 'https://rpc3.monad.xyz', 'https://rpc-mainnet.monadinfra.com'], skipped: 160990 },
  testnet: { rpc: ['https://testnet-rpc.monad.xyz', 'https://rpc-testnet.monadinfra.com'], skipped: 667500 },
};
const STAKING = '0x0000000000000000000000000000000000001000', MULTICALL = '0xcA11bde05977b3631167028862bE2a173976CA11';
const GET = { epoch: '0x757991a8', consensus: '0xfb29b729', snapshot: '0xde66a368', validator: '0x2b6d639a', proposer: '0xfbacb0be', aggregate3: '0x82ad56cb' };
const EPOCH_BLOCKS = 50000, START_DELAY = 5000;        // blocks in an epoch; rounds from its last block to the start of the next one
const LOOK = 10, ENOUGH = 8;                           // authors read to find the round, and how many of them have to fit

const word = (n) => n.toString(16).padStart(64, '0');
const words = (hex) => { const out = []; for (let i = 2; i + 64 <= hex.length; i += 64) out.push(BigInt('0x' + hex.slice(i, i + 64))); return out; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), clock = () => Date.now() / 1000;
let wait = sleep;
/** A hidden tab holds timers back, up to a minute. While the page has to be on time it gives another way to wait here. */
export const setWait = (f) => { wait = f ?? sleep; };

/** many calls to the staking precompile in one, through Multicall3.aggregate3 */
export function packCalls(datas) {
  const items = datas.map((d) => { const h = d.slice(2), n = h.length / 2; return word(BigInt(STAKING)) + word(0) + word(96) + word(n) + h.padEnd(Math.ceil(n / 32) * 64, '0'); });
  let at = 32 * items.length;
  const heads = items.map((x) => { const h = word(at); at += x.length / 2; return h; });
  return GET.aggregate3 + word(32) + word(items.length) + heads.join('') + items.join('');
}
export function unpackResults(hex) {
  const num = (byte) => Number(BigInt('0x' + hex.slice(2 + 2 * byte, 66 + 2 * byte))), out = [];
  for (let i = 0, n = num(32); i < n; i++) {
    const t = 64 + num(64 + 32 * i);
    if (!num(t)) throw new Error('A read from the staking contract failed');
    out.push('0x' + hex.slice(2 + 2 * (t + 96), 2 + 2 * (t + 96 + num(t + 64))));
  }
  return out;
}

export class Chain {
  constructor(network) { this.net = NETWORKS[network]; this.turn = 0; }       // turn: the servers take turns, so none gets all the requests
  /** calls: [[method, params], ...] in one request, the answers in the same order */
  async ask(calls) {
    const body = calls.map(([method, params], id) => ({ jsonrpc: '2.0', id, method, params }));
    let last;
    for (let k = 0; k < 8; k++) {
      try {
        const res = await fetch(this.net.rpc[this.turn++ % this.net.rpc.length], { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const out = await res.json(), bad = Array.isArray(out) ? out.find((x) => x.error || x.result == null) : out;
        if (bad || out.length !== body.length) throw new Error(bad?.error?.message ?? 'an answer is missing');
        return out.sort((a, b) => a.id - b.id).map((x) => x.result);
      } catch (e) { last = e; await wait(250 * (k + 1)); }
    }
    throw new Error('The public RPC does not answer: ' + last.message);
  }
  read(data, block = 'latest') { return ['eth_call', [{ to: STAKING, data }, block]]; }
  async height() { return Number((await this.ask([['eth_blockNumber', []]]))[0]); }
  /** { epoch, nextKnown }: nextKnown is true in the last 5000 rounds of an epoch, when the stakes of the next one are fixed */
  async epoch() { const w = words((await this.ask([this.read(GET.epoch)]))[0]); return { epoch: Number(w[0]), nextKnown: w[1] === 1n }; }
  /** the schedule of the running epoch ('now') or of the next one ('next') */
  async schedule(which, nextKnown) {
    const view = which === 'now' && nextKnown ? 'snapshot' : 'consensus', ids = [];
    for (let start = 0; ;) {
      const w = words((await this.ask([this.read(GET[view] + word(start))]))[0]), n = Number(w[3] ?? 0n);
      for (let i = 0; i < n; i++) ids.push(Number(w[4 + i]));
      if (w[0] === 1n || !n) break;
      start = Number(w[1]);
    }
    const [all] = await this.ask([['eth_call', [{ to: MULTICALL, data: packCalls(ids.map((id) => GET.validator + word(id))) }, 'latest']]]);
    return new Schedule(unpackResults(all).map((hex, i) => {
      const w = words(hex), at = 2 + Number(w[10]) * 2, len = Number(BigInt('0x' + hex.slice(at, at + 64)));
      return { id: ids[i], key: hex.slice(at + 64, at + 64 + 2 * len), stake: w[view === 'snapshot' ? 8 : 6], commission: w[view === 'snapshot' ? 9 : 7] };
    }));
  }
  /** the authors of LOOK blocks in a row and the times of a few more blocks, in one request */
  async look(block, times = []) {
    const calls = []; for (let i = 0; i < LOOK; i++) calls.push(this.read(GET.proposer, '0x' + (block + i).toString(16)));
    for (const b of times) calls.push(['eth_getBlockByNumber', ['0x' + b.toString(16), false]]);
    const out = await this.ask(calls);
    return { authors: out.slice(0, LOOK).map((hex) => Number(BigInt(hex))), times: out.slice(LOOK).map((b) => Number(b.timestamp)) };
  }
}

/**
 * The round of the first of these blocks. The RPC does not give it, so we look for the one place in the schedule
 * where the same authors follow each other. Rounds run ahead of blocks by the number of skipped rounds.
 */
export async function findRound(authors, schedule, guess, tick = () => {}) {
  const lead = new Map(), n = authors.length;
  const at = (r) => { let v = lead.get(r); if (v === undefined) lead.set(r, (v = schedule.leader(r))); return v; };
  // how many rounds had to be skipped to fit the authors from round c on, or Infinity if they do not fit
  const skips = (c) => { let k = 0, gaps = 0; for (let r = c; k < n; r++) { if (at(r) === authors[k]) k++; else if (!k || ++gaps > 4) break; } return k >= ENOUGH ? gaps : Infinity; };
  for (let step = 0; step < 900000; step++) {
    for (const c of step ? [guess + step, guess - step] : [guess]) if ((c >= guess || step < 6000) && skips(c) < Infinity) {
      // the first author may have led a round just before, too: take the place with the fewest skipped rounds
      let best = c; for (let d = c + 1; d <= c + 5; d++) if (skips(d) < skips(best)) best = d;
      return best;
    }
    if (step % 4000 === 3999) { tick(step); await wait(0); if (lead.size > 60000) lead.clear(); }
  }
  throw new Error('Could not find the current round. Try again in a minute, and if it stays so, please tell us.');
}

/**
 * Everything the page shows. pauses holds every gap between two rounds of the validator, { from, to }, in the order of time.
 * before: an earlier answer for the same question, it only makes the search shorter.
 *
 * Two clocks: seenAt is the moment, on the clock of this computer, when the chain was at block `tip`. headTime is the time written in
 * block `head`. Countdowns go by the first, so a wrong clock does not matter. Times of the day go by the second.
 */
export async function findPauses(network, id, say = () => {}, before = null) {
  const chain = new Chain(network);
  say('Reading the validators');
  let epoch, nextKnown, now, next, same = false;
  while (!same) {
    ({ epoch, nextKnown } = await chain.epoch());
    [now, next] = await Promise.all([chain.schedule('now', nextKnown), nextKnown ? chain.schedule('next', nextKnown) : null]);
    const after = await chain.epoch(); same = after.epoch === epoch && after.nextKnown === nextKnown;   // the epoch may change while we read
  }
  if (!now.has(id) && !next?.has(id)) return { epoch, nextKnown, inSet: false };
  say('Finding the current round');
  const ahead = before ? before.round - before.head : chain.net.skipped, back = 10000;
  let tip, seenAt, head, seen, round;
  for (let tries = 0; round === undefined; tries++) {
    tip = await chain.height(); seenAt = clock(); head = tip - 30; seen = await chain.look(head, [head, head - back]);
    // in the first seconds of an epoch these blocks still belong to the one before, so one more try
    try { round = await findRound(seen.authors, now, head + ahead); } catch (e) { if (tries) throw e; await wait(12000); }
  }
  const pace = (seen.times[0] - seen.times[1]) / back;
  // an epoch holds 50000 blocks, so its rounds are known at least this far; the epoch after it is never guessed
  const border = epoch * EPOCH_BLOCKS - 1;
  let start = round + (border - head) + START_DELAY, end = start;
  if (nextKnown) {
    const from = border - LOOK + 1, { authors } = await chain.look(from);
    let r = await findRound(authors, now, round - (head - from));
    for (let k = 0; k < LOOK; r++) if (now.leader(r) === authors[k]) k++;      // r ends one round after the last block of the epoch
    start = r - 1 + START_DELAY; end = start + EPOCH_BLOCKS;
  }
  say('Counting the pauses');
  // begin a little earlier to see a pause that is already on, but never before the start of this epoch
  const past = Math.max(0, Math.min(3000, head - (epoch - 1) * EPOCH_BLOCKS - START_DELAY));
  const mine = now.roundsOf(id, round - past, start).concat(next ? next.roundsOf(id, start, end) : []);
  const self = [...now.list, ...(next?.list ?? [])].find((v) => v.id === id);                    // as it counts in this epoch
  return {
    chain, leaders: { leader: (r) => (next && r >= start ? next : now).leader(r) },
    epoch, nextKnown, inSet: true, head, round, pace, headTime: seen.times[0], tip: round + (tip - head), seenAt,
    stake: Number(self.stake) / 1e18, commission: Number(self.commission) / 1e18,                // in MON, and as a part of 1
    knownUntil: end, share: now.share(id) || next?.share(id) || 0, turns: mine.filter((r) => r >= round).length, pauses: pauses(mine, 1).filter((p) => p.to > round),
  };
}

/** Reads the round again for an answer of findPauses and puts the new times into it. Two requests, the pauses stay as they are. */
export async function readAgain(r) {
  const height = await r.chain.height(), seenAt = clock(), head = height - 30, { authors, times } = await r.chain.look(head, [head]);
  const round = await findRound(authors, r.leaders, r.round + (head - r.head));
  Object.assign(r, { head, round, headTime: times[0], tip: round + (height - head), seenAt });
}
/** The round that the network has reached at least: skipped rounds since the last reading can only add to it. One request. */
export async function roundAtLeast(r) { return r.round + (await r.chain.height()) - r.head; }
