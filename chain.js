// What the schedule needs from the chain: the validators of an epoch with their stakes, and the round of a block.
// Everything is read at one block, from two public RPC servers, of two providers where the network has them, and the two have to give
// the same answers. Public RPC only, nothing is sent anywhere else.
import { Schedule, pauses } from './schedule.js';

// by: who runs each server, as docs.monad.xyz listed them on 20 December 2026: the Monad Foundation or one of two other providers; two
// servers of different providers are compared where the network has them. least: a set of fewer validators than this is not believed
// (that day the active set had 197 validators on mainnet and 200 on testnet). rate: calls a second to one server, under its limit.
export const NETWORKS = {
  mainnet: {
    rpc: ['https://rpc.monad.xyz', 'https://rpc1.monad.xyz', 'https://rpc2.monad.xyz', 'https://rpc3.monad.xyz', 'https://rpc-mainnet.monadinfra.com'],
    by: ['Foundation', 'Foundation', 'other 1', 'other 2', 'Foundation'], least: 100, rate: 15,
  },
  testnet: {
    rpc: ['https://testnet-rpc.monad.xyz', 'https://rpc-testnet.monadinfra.com'],
    by: ['Foundation', 'Foundation'], least: 100, rate: 15,
  },
};
const STAKING = '0x0000000000000000000000000000000000001000', MULTICALL = '0xcA11bde05977b3631167028862bE2a173976CA11';
const GET = { epoch: '0x757991a8', consensus: '0xfb29b729', snapshot: '0xde66a368', validator: '0x2b6d639a', proposer: '0xfbacb0be', aggregate3: '0x82ad56cb' };
const EPOCH_BLOCKS = 50000, START_DELAY = 5000;   // blocks in an epoch; rounds from its last block to the start of the next one
const LOOK = 10;                                  // blocks whose authors are read together
const BEHIND = 30, LAG = 60;                      // blocks between the newest one and the one that is read; a server further behind is not used
const BATCH = 10, PAGES = 10;                     // calls in one request (two of the public servers take no more); pages of the list of validators
const BAD = Symbol('BAD');                        // a field that a server gives but that cannot be read: it differs from any that can
const BACK = [1000, 400, 150];                    // blocks back for the length of a round: most servers give rounds only for the newest ~1000 blocks
const TIMES = [1.5e9, 4.1e9];                     // seconds: the time of a block is from 2017 to 2100, else it is no date
// seconds: the newest block of a server may be this old, or this far ahead, by the clock of this computer. On 20 December the five public
// servers of mainnet gave it at most 1.8 s old, and a clock that is set from the network is within a second; FAST: a round never takes less
export const SKEW = 5, FAST = 0.25;
// NEED: seconds a restart needs, as the command gives it to wait-for-pause.sh. TAKES: rounds a pause needs before the script takes it
// with that NEED, counted as the script counts them: NEED at 0.25 s a round, 4 after the last own round, 9 for the clocks and 4 for the
// step to the next command, 657 in all. The command of the page and PAUSES of pauses.py hold no shorter pause.
export const NEED = 160, TAKES = Math.ceil(NEED / FAST) + 4 + 9 + 4;

const word = (n) => BigInt(n).toString(16).padStart(64, '0'), hexOf = (n) => '0x' + n.toString(16);
const words = (hex) => { const out = []; for (let i = 2; i + 64 <= hex.length; i += 64) out.push(BigInt('0x' + hex.slice(i, i + 64))); return out; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), clock = () => Date.now() / 1000, same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
let wait = sleep;
/** A hidden tab holds timers back, up to a minute. While the page has to be on time it gives another way to wait here. */
export const setWait = (f) => { wait = f ?? sleep; };
/** waits ms, and stops at once, with the reason, when the signal of the question that waits is called off: also when the clock of wait() stands still */
function pause(ms, signal) {
  if (!signal) return wait(ms);
  signal.throwIfAborted();
  let off;
  const called = new Promise((_, no) => { off = () => no(signal.reason); signal.addEventListener('abort', off, { once: true }); });
  return Promise.race([wait(ms), called]).finally(() => signal.removeEventListener('abort', off));
}

/** a whole number from a hex string of the RPC, or an error that says what it was */
function num(x, what) {
  if (typeof x !== 'string' || !/^0x[0-9a-fA-F]{1,13}$/.test(x)) throw new Error(`gives ${what} that is not a number`);
  return Number(x);
}
/** an answer of eth_call in lower case, once it is checked to be whole 32-byte words; the words themselves are not made here */
function callHex(x, what) {
  if (typeof x !== 'string' || !/^0x([0-9a-fA-F]{64})*$/.test(x)) throw new Error(`gives ${what} that cannot be read`);
  return x.toLowerCase();
}
/** the 32-byte words of an answer of eth_call */
const wordsOf = (x, what) => words(callHex(x, what));

/** many calls to the staking precompile in one, through Multicall3.aggregate3 */
export function packCalls(datas) {
  const items = datas.map((d) => { const h = d.slice(2), n = h.length / 2; return word(BigInt(STAKING)) + word(0) + word(96) + word(n) + h.padEnd(Math.ceil(n / 32) * 64, '0'); });
  let at = 32 * items.length;
  const heads = items.map((x) => { const h = word(at); at += x.length / 2; return h; });
  return GET.aggregate3 + word(32) + word(items.length) + heads.join('') + items.join('');
}
/**
 * the results of aggregate3, as the layout of the answer fixes them: the first one right after the table of their places, each next one
 * right after the one before it, and the answer ends where the last one does; a place, a length or a flag that does not fit is no answer
 */
export function unpackResults(hex) {
  const bad = () => new Error('gives a Multicall answer that cannot be read'), size = (hex.length - 2) / 2, out = [];
  const num = (byte) => { const w = hex.slice(2 + 2 * byte, 66 + 2 * byte); if (w.length !== 64) throw bad(); return Number(BigInt('0x' + w)); };
  if (num(0) !== 32) throw bad();
  const n = num(32); let next = 32 * n;                              // places count from byte 64, right after the number of results
  for (let i = 0; i < n; i++) {
    if (num(64 + 32 * i) !== next) throw bad();
    const t = 64 + next, ok = num(t), len = num(t + 64), data = hex.slice(2 + 2 * (t + 96), 2 + 2 * (t + 96 + len));
    if (ok > 1 || num(t + 32) !== 64) throw bad();                  // a flag is 0 or 1, and the data of a result follows its two words
    if (!ok) throw new Error('A read from the staking contract failed');
    if (data.length !== 2 * len) throw bad();
    out.push('0x' + data); next += 96 + Math.ceil(len / 32) * 32;
  }
  if (64 + next !== size) throw bad();
  return out;
}

// the times of the calls and of the requests to each server in the last WINDOW ms, for every reading of this page, on a clock that does not
// jump with the clock of the computer: a request that takes longer on its way than the next one does not bring the two closer together at
// the server than a second, as long as the difference stays under 100 ms. POSTS: requests in a window, under the 5 batches a second that
// the Foundation lists for its servers. MOST: bytes of an answer at most, as in pauses.py, so that no answer holds the page up.
const sent = new Map(), WINDOW = 1100, POSTS = 4, MOST = 4_000_000;
/** the body of an answer as text: it is read in parts, and the reading stops once it passes MOST bytes (post() calls the rest of it off) */
async function textOf(res) {
  if (!res.body) return '';
  const reader = res.body.getReader(), parts = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((n += value.byteLength) > MOST) throw new Error(`gives an answer of more than ${MOST} bytes`);
    parts.push(value);
  }
  const all = new Uint8Array(n); let at = 0; for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return new TextDecoder().decode(all);
}
/** One RPC server. It sends at most BATCH calls in a request and no more than its rate in any second, and it checks every answer. */
class Server {
  constructor(url, by, rate) {
    if (!Number.isInteger(rate) || rate < 1) throw new Error(`The rate of ${url} has to be a whole number of calls a second, from 1.`);
    this.url = url; this.by = by; this.host = new URL(url).host; this.rate = rate; if (!sent.has(url)) sent.set(url, { calls: [], posts: [] });
  }
  async post(calls, signal) {
    for (const { calls: log, posts } = sent.get(this.url); ;) {      // counted when they are sent, over all readings at once
      signal?.throwIfAborted();                                         // also after a wait for the rate: a question called off sends nothing
      const now = performance.now(); for (const l of [log, posts]) while (l.length && l[0] <= now - WINDOW) l.shift();
      if (log.length + calls.length <= this.rate && posts.length < POSTS) { for (let i = 0; i < calls.length; i++) log.push(now); posts.push(now); break; }
      const free = Math.max(log.length + calls.length > this.rate ? log[log.length + calls.length - this.rate - 1] : -Infinity, posts.length >= POSTS ? posts[posts.length - POSTS] : -Infinity);
      await pause(free + WINDOW + 1 - now, signal);
    }
    let res, out;
    const body = JSON.stringify(calls.map(([method, params], id) => ({ jsonrpc: '2.0', id, method, params })));
    // 15 s for the whole answer, and a reading that is called off ends its request at once, or sends none: also between two requests
    signal?.throwIfAborted();
    const stop = new AbortController(), off = () => stop.abort(), limit = setTimeout(off, 15000); signal?.addEventListener('abort', off);
    try {
      try { res = await fetch(this.url, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body, signal: stop.signal }); }
      catch (e) { throw new Error(`cannot be reached (${e.message})`); }
      if (!res.ok) throw new Error(`answers HTTP ${res.status}`);
      if (Number(res.headers.get('content-length')) > MOST) throw new Error(`gives an answer of more than ${MOST} bytes`);
      const text = await textOf(res);
      try { out = JSON.parse(text); } catch { throw new Error('gives an answer that is not JSON'); }
    } finally { clearTimeout(limit); signal?.removeEventListener('abort', off); stop.abort(); }   // a body that is not read to its end is called off
    if (!Array.isArray(out) || out.length !== calls.length) throw new Error(`gives ${Array.isArray(out) ? out.length : 'no list of'} answers to ${calls.length} questions`);
    const got = [];
    for (const x of out) {
      if (x?.jsonrpc !== '2.0') throw new Error('gives an answer that is not JSON-RPC 2.0');
      if (!Number.isInteger(x.id) || x.id < 0 || x.id >= calls.length || got[x.id]) throw new Error('gives an answer with a wrong or repeated id'); got[x.id] = x;
    }
    return got.map((x) => { if (x.error != null || x.result == null) throw new Error(`gives an error: ${String(x.error?.message ?? 'no result').slice(0, 100)}`); return x.result; });
  }
  /** in requests of at most BATCH calls, and never more calls in one request than the rate allows in a second (a whole number from 1) */
  async ask(calls, signal) { const out = [], n = Math.min(BATCH, this.rate); for (let i = 0; i < calls.length; i += n) out.push(...(await this.post(calls.slice(i, i + n), signal))); return out; }
}

/** Two servers that answer the same questions about the same block. One that fails, lags or answers nonsense gives its place to another. */
export class Chain {
  constructor(network) {
    const net = NETWORKS[network]; if (!net) throw new Error('The network is mainnet or testnet.');
    this.net = net; this.network = network; this.why = '';
    this.pool = net.rpc.map((url, i) => new Server(url, net.by?.[i] ?? url, net.rate ?? 15));
    for (let i = this.pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [this.pool[i], this.pool[j]] = [this.pool[j], this.pool[i]]; }  // none gets all the requests
    this.out = new Set(); this.misses = new Map();                     // servers that failed, and misses of a server, in this reading
    this.pair = [this.pool[0], null]; this.pair[1] = this.pick(this.pair[0]);
    this.limit = {};                                                   // { signal, until } of the reading that runs now, see findPauses
  }
  /** a reading that was called off, or that has taken too long (until: Date.now() at most), stops here, before its next request */
  stopped() {
    this.limit.signal?.throwIfAborted();
    if (this.limit.until && Date.now() > this.limit.until) throw new Error('The public RPC took too long to answer. Try again in a few minutes.');
  }
  /**
   * One question of the watch, with its own signal and time (see findPauses), on the same servers and their limits of calls a second. It
   * begins with the pair as the reading left it and has its own misses, replacements and reason: a server that failed in one question is
   * asked again in the next one, and the message of a question names what went wrong in it.
   */
  view(limit = {}) { const v = Object.create(this); v.limit = limit; v.pair = [...this.pair]; v.out = new Set(); v.misses = new Map(); v.why = ''; return v; }
  /** a server that is not in use and has not failed in this question, of another provider than `other` if there is one */
  pick(other) { const free = this.pool.filter((s) => !this.out.has(s) && !this.pair.includes(s)); return free.find((s) => s.by !== other?.by) ?? free[0] ?? null; }
  drop(i, why) { const s = this.pair[i]; this.out.add(s); this.why = `${s.host} ${why}`; this.pair[i] = this.pick(this.pair[1 - i]); }
  /** the calls on the server in place i, its answer through read(); a server gets two tries */
  async one(i, calls, read = (x) => x) {
    for (;;) {
      this.stopped();
      const s = this.pair[i]; if (!s) throw new Error(`The public RPC does not answer: ${this.why}. Try again in a few minutes.`);
      try { const out = read(await s.ask(calls, this.limit.signal)); this.misses.delete(s); return out; }
      catch (e) {
        this.stopped(); const n = (this.misses.get(s) ?? 0) + 1; this.misses.set(s, n);
        if (n < 2) await pause(1000, this.limit.signal); else if (this.pair[i] === s) this.drop(i, e.message);
      }
    }
  }
  /** the same calls on both servers: one answer, the same from both, or an error that says that they differ */
  async both(calls, read, what) {
    const [a, b] = await Promise.all([this.one(0, calls, read), this.one(1, calls, read)]);
    if (!same(a, b)) throw this.differ(what);
    return a;
  }
  differ(what) { return new Error(`Two public RPC servers, ${this.pair[0]?.host} and ${this.pair[1]?.host}, disagree about ${what}. MONwin gives no pauses from such answers. Try again in a few minutes.`); }
  read(data, block) { return ['eth_call', [{ to: STAKING, data }, hexOf(block)]]; }

  /**
   * the newest block, as the slower of the two servers has it, and when it was seen: seenAt by the clock of this computer, seen by one that
   * does not jump (performance.now()), to put answers in the order in which they saw the chain. Each server gives its newest block with the time
   * written in it. One further behind the other than LAG blocks, or than SKEW seconds by those two times, gives its place: its newest
   * round would already be an old one. A higher block with an earlier time, or one block with two times, is refused.
   */
  async height() {
    for (;;) {
      const get = (i) => this.one(i, [['eth_getBlockByNumber', ['latest', false]]], ([h]) => {
        if (!h || typeof h !== 'object') throw new Error('gives no newest block');
        const b = num(h.number, 'a block number'), t = num(h.timestamp, 'a time');
        if (t < TIMES[0] || t > TIMES[1]) throw new Error(`gives a time of block ${b} that cannot be right`);
        return { b, t };
      });
      const [x, y] = await Promise.all([get(0), get(1)]), blocks = Math.abs(x.b - y.b), seconds = Math.abs(x.t - y.t);
      if (Math.sign(x.b - y.b) * Math.sign(x.t - y.t) < 0 || (x.b === y.b && x.t !== y.t)) throw this.differ('the times of their newest blocks');
      if (blocks <= LAG && seconds <= SKEW) return { latest: Math.min(x.b, y.b), seenAt: clock(), seen: performance.now() };
      this.drop(x.b < y.b ? 0 : 1, blocks > LAG ? `is ${blocks} blocks behind` : `is ${seconds} s behind`);
    }
  }
  /** { epoch, nextKnown } at block H: nextKnown from the last block of an epoch on, when the stakes of the next one are fixed */
  async epoch(H) {
    return this.both([this.read(GET.epoch, H)], ([x]) => {
      const w = wordsOf(x, 'the epoch');
      if (w.length < 2 || w[0] < 1n || w[0] >= 1n << 32n || w[1] > 1n) throw new Error('gives an epoch that cannot be read');
      return { epoch: Number(w[0]), nextKnown: w[1] === 1n };
    }, `the epoch at block ${H}`);
  }
  /** the validators of the running epoch ('snapshot' while the next one is known, else 'consensus') or of the next one ('consensus') */
  async schedule(H, view) {
    const ids = [];
    for (let start = 0n, page = 0; ; page++) {
      if (page === PAGES) throw new Error(`The list of validators from the RPC does not end after ${PAGES} pages. MONwin gives no pauses from it.`);
      const { done, next, part } = await this.both([this.read(GET[view] + word(start), H)], ([x]) => {
        const w = wordsOf(x, 'a list of validators'), n = w.length > 3 ? Number(w[3]) : -1;
        if (n < 0 || n > 1000 || w[0] > 1n || w[2] !== 96n || w.length < 4 + n) throw new Error('gives a list of validators that cannot be read');
        return { done: w[0] === 1n, next: w[1].toString(), part: w.slice(4, 4 + n).map(String) };
      }, `the validators at block ${H}`);
      ids.push(...part.map(BigInt));
      if (done) break;
      if (BigInt(next) <= start) throw new Error('The list of validators from the RPC does not move on. MONwin gives no pauses from it.');
      start = BigInt(next);
    }
    if (ids.some((id) => id < 1n || id >= 1n << 32n) || new Set(ids).size !== ids.length) throw new Error('The list of validators from the RPC holds a wrong or repeated ID. MONwin gives no pauses from it.');
    if (!ids.length) return new Schedule([]);
    const rows = await this.both([['eth_call', [{ to: MULTICALL, data: packCalls(ids.map((id) => GET.validator + word(id))) }, hexOf(H)]]], ([x]) => {
      const out = unpackResults(callHex(x, 'the stakes'));
      if (out.length !== ids.length) throw new Error(`gives the stakes of ${out.length} validators for ${ids.length}`);
      return out.map((hex, i) => {
        const w = wordsOf(hex, 'a validator'), at = w.length > 10 ? Number(w[10]) : -1, len = at >= 0 && at + 32 <= (hex.length - 2) / 2 ? Number(BigInt('0x' + hex.slice(2 + 2 * at, 66 + 2 * at))) : -1;
        const key = len === 33 ? hex.slice(66 + 2 * at, 66 + 2 * at + 66) : '', stake = w[view === 'snapshot' ? 8 : 6], commission = w[view === 'snapshot' ? 9 : 7];
        if (!/^0[23][0-9a-f]{64}$/.test(key) || commission > 10n ** 18n) throw new Error(`gives validator ${ids[i]} that cannot be read`);
        return { id: Number(ids[i]), key, stake: stake.toString(), commission: commission.toString() };
      });
    }, `the stakes at block ${H}`);
    if (new Set(rows.map((v) => v.key)).size !== rows.length) throw new Error('Two validators from the RPC have the same key. MONwin gives no pauses from it.');
    return new Schedule(rows.map((v) => ({ ...v, stake: BigInt(v.stake), commission: BigInt(v.commission) })));
  }
  /**
   * the newest block of each of the two servers: [{ b, slot, t, took }], its round, the time written in it, and the ms its answer took
   * (performance.now()). A server that gives no round for it is not used for the rest of this reading, as in blocks() with full.
   */
  async newest() {
    const read = ([h]) => {
      if (!h || typeof h !== 'object') throw new Error('gives no newest block');
      const b = num(h.number, 'a block number'), t = num(h.timestamp, 'a time');
      if (t < TIMES[0] || t > TIMES[1]) throw new Error(`gives a time of block ${b} that cannot be right`);
      if (h.slotNumber == null) throw new Error(`gives no round (slotNumber) for block ${b}`);
      return { b, slot: num(h.slotNumber, 'a round'), t };
    };
    return Promise.all([0, 1].map(async (i) => { const sent = performance.now(), x = await this.one(i, [['eth_getBlockByNumber', ['latest', false]]], read); return { ...x, took: performance.now() - sent }; }));
  }
  /**
   * blocks from..to: { b, t, slot, author }; slot is the round (slotNumber) when both servers give it, else null: one server alone is not
   * believed. Whatever comes from a server is kept field by field, request by request (see side). Everything that both servers gave is
   * compared first, before anything is asked again or a server is replaced: a value that
   * differs is refused, and so is a field that cannot be read against one that can, or against a missing round. Only then does a server
   * that came back short (an answer that did not come, a field that cannot be read, or no round where full needs every round) get a
   * second try; at the second miss it gives its place to a server from the pool, of another provider than the one that stays if there
   * is one. Both read the same blocks again.
   */
  async blocks(from, to, { full = false } = {}) {
    const bs = []; for (let b = from; b <= to; b++) bs.push(b);
    const parts = [[bs.map((b) => ['eth_getBlockByNumber', [hexOf(b), false]]), header], [bs.map((b) => this.read(GET.proposer, b)), author]];
    for (const misses = new Map(); ;) {                               // misses: how often a server, itself and not its place, came back short
      this.stopped();
      const [p, q] = await Promise.all([this.side(0, bs, parts), this.side(1, bs, parts)]);
      if (p.rows.some((x, k) => differs(x, q.rows[k]))) throw this.differ(`blocks ${from}-${to}`);
      const short = [p, q].map((side) => shortOf(side, full));
      if (!short[0] && !short[1]) {
        const out = p.rows.map((x, k) => ({ b: x.b, t: x.t, slot: q.rows[k].slot === null ? null : x.slot, author: x.author }));
        for (let i = 1; i < out.length; i++) if (out[i].t < out[i - 1].t) throw new Error(`The times of blocks ${from}-${to} from the RPC go back. MONwin gives no pauses from it.`);
        return out;
      }
      let again = false;
      for (const [i, { s }] of [p, q].entries()) {
        if (!short[i]) continue;
        const n = (misses.get(s) ?? 0) + 1; misses.set(s, n);
        if (n < 2) again = true; else if (this.pair[i] === s) this.drop(i, short[i]);
      }
      this.stopped(); if (again) await pause(1000, this.limit.signal);
    }
  }
  /**
   * What the server in place i gives about blocks bs: { s, rows, why }. The calls go in requests of BATCH as before, the headers first: a
   * request that fails takes nothing away from one that came. A row keeps what came for its block: a value, BAD for a field that cannot
   * be read (with why), slot null for a header without a round, or no field when its request failed (why of the side says what failed).
   * Nothing is thrown before blocks() has compared the two sides, unless the reading is over.
   */
  async side(i, bs, parts) {
    const s = this.pair[i]; if (!s) throw new Error(`The public RPC does not answer: ${this.why}. Try again in a few minutes.`);
    const calls = parts.flatMap(([c]) => c), puts = parts.flatMap(([c, put]) => c.map((_, k) => [put, k]));
    const rows = bs.map((b) => ({ b })), n = Math.min(BATCH, s.rate); let why = '';
    for (let k = 0; k < calls.length; k += n) {
      let out; try { out = await s.post(calls.slice(k, k + n), this.limit.signal); } catch (e) { this.stopped(); why ||= e.message; continue; }
      out.forEach((x, j) => { const [put, at] = puts[k + j], { why: w, ...f } = put(x, bs[at]), row = rows[at]; Object.assign(row, f); row.why ||= w; });
    }
    return { s, rows, why };
  }
}

/** a field of an answer, or BAD when it cannot be read */
const field = (f) => { try { return f(); } catch { return BAD; } };
/** the header of block b, field by field: a header about another block cannot be read at all, a time from before 2017 or after 2100 neither */
function header(h, b) {
  if (!h || typeof h !== 'object' || field(() => num(h.number, 'a block number')) !== b) return { t: BAD, slot: BAD, why: `gives another block for block ${b}` };
  const t = field(() => num(h.timestamp, 'a time')), slot = h.slotNumber == null ? null : field(() => num(h.slotNumber, 'a round'));
  const time = t === BAD || t < TIMES[0] || t > TIMES[1] ? BAD : t;
  return { t: time, slot, why: time === BAD ? `gives a time of block ${b} that cannot be right` : slot === BAD ? `gives a round of block ${b} that cannot be read` : '' };
}
/** the author of block b, from the staking precompile: an ID from 1 to 2^32 - 1, or BAD */
function author(x, b) {
  const w = field(() => wordsOf(x, 'an author'));
  return w === BAD || w.length !== 1 || w[0] < 1n || w[0] >= 1n << 32n ? { author: BAD, why: `gives an author of block ${b} that cannot be read` } : { author: Number(w[0]), why: '' };
}
/**
 * whether two answers about one block differ in what both of them gave: a value against another, or a field that cannot be read against
 * one that can (a round that cannot be read also against a missing one). Two fields that cannot be read do not differ: neither side gave
 * anything, and both count as short.
 */
function differs(x, y) {
  for (const k of ['t', 'author', 'slot']) {
    if (!(k in x) || !(k in y)) continue;                             // a request of one side failed: nothing to compare
    const a = x[k], c = y[k];
    if ((a === BAD) !== (c === BAD)) return true;                     // one cannot be read, the other can, or is a missing round
    if (a !== BAD && a !== null && c !== null && a !== c) return true;
  }
  return false;
}
/** why a side came back short, or '' when it gave everything: every field, and with full a round for every block */
function shortOf({ rows, why }, full) {
  const bad = rows.find((x) => x.why), gap = full && rows.find((x) => x.slot === null);
  return why || bad?.why || (gap ? `gives no round (slotNumber) for block ${gap.b}` : '');
}

/** Throws unless every block has its round, the rounds grow, and the author of each block leads its round by fits(round, author). */
function check(blocks, fits) {
  const where = `blocks ${blocks[0].b}-${blocks.at(-1).b}`;
  for (const [i, x] of blocks.entries()) {
    if (x.slot === null) throw new Error(`The public RPC gives no round (slotNumber) for block ${x.b}. Try again in a minute.`);
    if (x.slot < x.b || (i && x.slot <= blocks[i - 1].slot)) throw new Error(`The rounds of ${where} from the RPC cannot be right. MONwin gives no pauses from them.`);
    if (!fits(x.slot, x.author)) throw new Error(`The authors of ${where} do not fit the schedule from the validators that the RPC gives. MONwin gives no pauses from it. Try again in a few minutes.`);
  }
}

/**
 * The round of block `latest`, which both servers have to give: a server without it gets a second try, then gives its place. There is
 * no estimate in its stead, so without it the whole reading gives no pauses, and the message says so. The round is at least that of
 * block `head` and one for every block between them, and the time of `latest` is not earlier than that of `head`: anything else is
 * wrong data.
 */
async function tipOf(chain, latest, head, round, headTime) {
  let x;
  try { [x] = await chain.blocks(latest, latest, { full: true }); }
  catch (e) {
    const none = 'The public RPC does not answer: ';
    if (typeof e?.message === 'string' && e.message.startsWith(none)) throw new Error(`The public RPC does not give the round of its newest block, so there are no pauses at all: ${e.message.slice(none.length)}`);
    throw e;
  }
  if (x.slot < round + (latest - head) || x.t < headTime) throw new Error(`The rounds and times of blocks ${head} and ${latest} from the RPC cannot be right. MONwin gives no pauses from them.`);
  return x.slot;
}

/**
 * Everything the page shows. pauses holds every gap between two rounds of the validator, { from, to }, in the order of time.
 *
 * Two clocks: seenAt is the moment, on the clock of this computer, when the chain was at block `latest`. headTime is the time written
 * in block `head`. Countdowns go by the first, so a wrong clock does not matter. Times of the day go by the second.
 */
export async function findPauses(network, id, say = () => {}, limit = {}) {
  const chain = new Chain(network); chain.limit = limit;           // signal: the page calls the reading off; until: the latest Date.now()
  say('Reading the validators');
  let latest, seenAt, seen, H, epoch, nextKnown;
  for (let tries = 0; ; tries++) {
    ({ latest, seenAt, seen } = await chain.height()); H = latest - BEHIND;
    ({ epoch, nextKnown } = await chain.epoch(H));
    if (H - LOOK + 1 >= (epoch - 1) * EPOCH_BLOCKS + START_DELAY - 1) break;      // from that block on, every block belongs to this epoch
    if (tries === 2) throw new Error(`Epoch ${epoch} has only just begun. Try again in a minute.`);
    await pause(10000, limit.signal);
  }
  const border = epoch * EPOCH_BLOCKS - 1;                                   // the last block of this epoch
  if (nextKnown !== H >= border) throw new Error(`The epoch that the RPC gives does not fit block ${H}. MONwin gives no pauses from it.`);
  const now = await chain.schedule(H, nextKnown ? 'snapshot' : 'consensus'), next = nextKnown ? await chain.schedule(H, 'consensus') : null;
  for (const s of [now, next]) if (s && s.list.length < chain.net.least) {
    throw new Error(`The public RPC gave only ${s.list.length} validators in the active set of ${network}, fewer than the ${chain.net.least} that MONwin expects. That is suspiciously small, so there are no pauses from it.`);
  }
  if (!now.has(id) && !next?.has(id)) return { epoch, nextKnown, inSet: false, head: H, latest, seenAt, seen };     // when it saw the chain, as below

  say('Finding the current round');
  const head = await chain.blocks(H - LOOK + 1, H, { full: true });  // these ten need their rounds: a server without them gives its place
  check(head, (r, who) => now.leader(r) === who);
  const round = head.at(-1).slot, headTime = head.at(-1).t, tip = await tipOf(chain, latest, H, round, headTime);
  let back = null;
  for (const d of BACK) { const [x] = await chain.blocks(H - d, H - d); if (x.slot !== null) { back = x; break; } }
  if (!back) throw new Error('The public RPC gives no rounds (slotNumber) for recent blocks. Try again in a minute.');
  const pace = (headTime - back.t) / (round - back.slot);                    // seconds a round, counted in rounds, not in blocks
  // every block takes a round of its own, and time goes on: anything else is wrong data, not a pace
  if (round - back.slot < H - back.b || headTime <= back.t || !(pace > 0.01 && pace < 10)) throw new Error(`The rounds and times of blocks ${back.b} and ${H} from the RPC make no sense. MONwin gives no pauses from them.`);

  // The first round of the next epoch: 5000 rounds after the round of the last block of this one. It has not begun at H, and every
  // block after the border took a round of its own, so it is one from `early` to `late`. Only both servers together give it exactly.
  let starts;
  const misfit = new Error(`The end of epoch ${epoch} that the RPC gives does not fit the current round. MONwin gives no pauses from it.`);
  if (nextKnown) {
    say('Reading the end of the epoch');
    const early = round + 1, late = round - (H - border) + START_DELAY, w = Math.min(border - 4, H - LOOK + 1), win = await chain.blocks(w, w + LOOK - 1);
    if (late < early) throw misfit;
    if (win.every((x) => x.slot !== null)) {
      check(win, (r, who) => now.leader(r) === who);
      const s = win[border - w].slot + START_DELAY; if (s < early || s > late) throw misfit;
      starts = [s];
    } else starts = [early, late];               // not known exactly: every start in between is possible, and a round in doubt counts as own
  } else starts = [round + (border - H) + START_DELAY];                    // the earliest it can begin; until then this schedule holds
  const first = starts[0], lastStart = starts.at(-1), end = next ? first + EPOCH_BLOCKS : first;

  say('Counting the pauses');
  // begin a little earlier to see a pause that is already on, but never before the start of this epoch
  const past = Math.max(0, Math.min(3000, H - ((epoch - 1) * EPOCH_BLOCKS + START_DELAY - 1)));
  const mine = now.roundsOf(id, round - past, first);
  if (next) {
    // when the start of the next epoch is not known exactly, a round in doubt is the validator's if it is so by either set
    for (let r = first; r < lastStart; r++) if (now.leader(r) === id || next.leader(r) === id) mine.push(r);
    mine.push(...next.roundsOf(id, lastStart, end));
  }
  const fits = (r, who) => (r < first || !next ? now.leader(r) === who : r >= lastStart ? next.leader(r) === who : now.leader(r) === who || next.leader(r) === who);
  // stake, commission and share as they count in this epoch, or in the next one for a validator that only joins there
  const set = now.has(id) ? now : next, self = set.list.find((v) => v.id === id);
  chain.limit = {};                                                  // the limits were for this reading; readAgain and roundNow ask later
  return {
    chain, fits, epoch, nextKnown, inSet: true, head: H, latest, round, pace, headTime, tip, seenAt, seen, starts, servers: chain.pair.map((s) => s.host),
    win: head.map(({ b, t, slot }) => ({ b, t, slot })),            // the blocks that gave the round: readAgain holds the chain to them
    stake: Number(self.stake) / 1e18, commission: Number(self.commission) / 1e18,                // in MON, and as a part of 1
    knownUntil: end, share: set.share(id), shareEpoch: set === now ? epoch : epoch + 1, pauses: pauses(mine, 1).filter((p) => p.to > round),
  };
}

/**
 * Reads the round again for an answer of findPauses, from both servers as findPauses does, and gives the new times: { head, latest,
 * round, headTime, tip, seenAt, seen, win }. The pauses stay as they are. It writes nothing and holds nothing against the answer: the
 * page puts the times into it only while the pick that asked is still on, and only when follows() says so. null for a reading that took
 * longer than `seconds`.
 */
export async function readAgain(r, seconds = 10, limit = {}) {
  const t0 = performance.now(), chain = r.chain.view(limit);     // limit: the signal and time of this question
  const { latest, seenAt, seen } = await chain.height(), head = latest - BEHIND, win = await chain.blocks(head - LOOK + 1, head, { full: true });
  check(win, r.fits);
  const tip = await tipOf(chain, latest, head, win.at(-1).slot, win.at(-1).t);
  if (performance.now() - t0 > seconds * 1000) return null;
  return { head, latest, round: win.at(-1).slot, headTime: win.at(-1).t, tip, seenAt, seen, win: win.map(({ b, t, slot }) => ({ b, t, slot })) };
}
/**
 * Whether answer s may take the place of answer r on the page, from a full reading or a new reading of the watch. Only one that saw the
 * chain later (seen, on the clock that does not jump) at a newest block no lower (latest) may: false for an older one, which is not
 * written, whichever began first. One that contradicts r throws, and the page then fails as with any reading that failed: a block that
 * both read with another round or time, the first block after those of r with fewer rounds more than blocks more or with an earlier
 * time, or a newest round that grew less than the newest block did. The round of the newest block itself may still grow: a block that
 * is not final yet can be proposed again in a later round. An answer without the validator holds no blocks to compare.
 */
export function follows(r, s) {
  if (!(s.seen > r.seen) || s.latest < r.latest) return false;
  if (s.inSet === false) return true;
  const before = new Map(r.win.map((x) => [x.b, x])), last = r.win.at(-1), next = s.win.find((x) => x.b > last.b);
  if (s.win.some((x) => before.has(x.b) && (before.get(x.b).slot !== x.slot || before.get(x.b).t !== x.t))
    || (next && (next.slot - last.slot < next.b - last.b || next.t < last.t)) || s.tip - r.tip < s.latest - r.latest) {
    throw new Error('The public RPC moves the round of a block that was read before. MONwin gives no pauses from it. Ask again with Show pauses.');
  }
  return true;
}
/**
 * The round that the network has reached, from the newest block of each of the two servers: { low, high }. The round is at least the
 * lower of the two rounds, whatever the age of the blocks: that one says whether our block is out. It is at most the higher one plus
 * the rounds that may have passed since its block was made, counted from its time by the clock of this computer, with SKEW for that
 * clock and a second for the whole seconds of the block: that one says whether it is too late. One server alone decides neither.
 * null, and so no start signal, when the two do not fit each other (more than LAG blocks apart, a higher block without a higher round or
 * a higher round without a higher block, fewer rounds between them than blocks, a higher block with an earlier time or one block with
 * two times, a round below the number of its block, or no round), when an answer took longer than 4 s, or when a block is more than
 * SKEW seconds old or ahead by this clock: a stale pair, or a computer that slept while it asked. The same two answers give the same
 * result in either order.
 */
export async function roundNow(r, limit = {}) {
  const tops = await r.chain.view(limit).newest(), now = Date.now() / 1000, [x, y] = tops;
  if (tops.some((z) => z.slot == null || z.slot < z.b) || Math.abs(x.b - y.b) > LAG || Math.sign(x.b - y.b) !== Math.sign(x.slot - y.slot)
    || Math.abs(x.slot - y.slot) < Math.abs(x.b - y.b) || Math.sign(x.b - y.b) * Math.sign(x.t - y.t) < 0 || (x.b === y.b && x.t !== y.t)) return null;
  if (tops.some((z) => !(z.took <= 4000) || !(Math.abs(now - z.t) <= SKEW))) return null;
  return { low: Math.min(x.slot, y.slot), high: Math.max(...tops.map((z) => z.slot + Math.ceil((now - z.t + SKEW + 1) / FAST))) };
}
