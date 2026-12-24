// What the schedule needs from the chain: the validators of an epoch with their stakes, and the round of a block.
// The stakes are read at one block, H. Most servers do not give the round of a block, so it is taken from none of them and worked out from
// the authors of blocks in a row and their times: of forty about 900 blocks back, then of ten at the end of the epoch and of the ten up to
// the newest block both servers have. That works only while the network runs at its usual pace: after a stop there are no pauses until the
// blocks that are read have come at that pace again. Everything comes from two public RPC servers, of two providers where the network has
// them, and the two have to give the same answers. Public RPC only, nothing is sent anywhere else.
import { Schedule, pauses } from './schedule.js';

// by: who runs each server, as docs.monad.xyz listed them on 20 December 2026: the Monad Foundation or one of two other providers; two
// servers of different providers are compared where the network has them. least: a set of fewer validators than this is not believed
// (that day the active set had 197 validators on mainnet and 200 on testnet). rate: calls a second to one server, under its limit.
// since: a block and its round, known on 23 December 2026. A block is never fewer rounds ahead of it than blocks, so the search for the
// round of a later block begins there.
export const NETWORKS = {
  mainnet: {
    rpc: ['https://rpc.monad.xyz', 'https://rpc1.monad.xyz', 'https://rpc2.monad.xyz', 'https://rpc3.monad.xyz', 'https://rpc-mainnet.monadinfra.com'],
    by: ['Foundation', 'Foundation', 'other 1', 'other 2', 'Foundation'], least: 100, rate: 15, since: [133300000, 133461653],
  },
  testnet: {
    rpc: ['https://testnet-rpc.monad.xyz', 'https://rpc-testnet.monadinfra.com'],
    by: ['Foundation', 'Foundation'], least: 100, rate: 15, since: [90750000, 91420210],
  },
};
const STAKING = '0x0000000000000000000000000000000000001000', MULTICALL = '0xcA11bde05977b3631167028862bE2a173976CA11';
const GET = { epoch: '0x757991a8', consensus: '0xfb29b729', snapshot: '0xde66a368', validator: '0x2b6d639a', proposer: '0xfbacb0be', aggregate3: '0x82ad56cb' };
const EPOCH_BLOCKS = 50000, START_DELAY = 5000;   // blocks in an epoch; rounds from its last block to the start of the next one
const FIRST = 40, LOOK = 10;                      // blocks whose authors are read together: the first group, which says where the epoch stands, and the two after it
const MID = (n) => n / 2 - 1;                     // the one of n blocks in a row, from 0, that has neighbours on both sides
const FURTHER = 300000, SPARE = 2;                // rounds that the search for the first group goes on; seconds that the times of two blocks can hide (see most)
// the usual pace: a group of blocks takes STILL seconds at most, and from the first group to another one SLOW seconds a block and STILL more (see findPauses)
const STILL = 15, SLOW = 0.6;
const SQUARES = 0.04;                             // the sum of the squares of the shares of the stake, at most: the chance that two rounds have the same leader
const LEAD = LOOK - 1 - MID(LOOK) + MID(FIRST);   // blocks from the first one of the first group to the newest one, besides those of BACK
const BEHIND = 30, LAG = 60;                      // blocks between the newest one and the one that is read; a server further behind is not used
const BATCH = 10, PAGES = 10;                     // calls in one request (two of the public servers take no more); pages of the list of validators
const BAD = Symbol('BAD');                        // a field that a server gives but that cannot be read: it differs from any that can
/** one call of an answer that came, which itself gave an error or no result, or was left out: it takes nothing from the other calls of that answer */
class Missing { constructor(why) { this.why = why; } }
const BACK = [900, 400, 150];                     // blocks from the middle of the first group to that of the newest ten: the first of these that the epoch holds
const TIMES = [1.5e9, 4.1e9];                     // seconds: the time of a block is from 2017 to 2100, else it is no date
// seconds: the newest blocks of the two servers may be this far apart by the times written in them (see height()). On 20 December the
// five public servers of mainnet gave theirs at most 1.8 s old; FAST: seconds a round at the least, as wait-for-pause.sh counts too: no rule of the protocol says it
export const SKEW = 5, FAST = 0.25;
// NEED: seconds a restart needs, as the command gives it to wait-for-pause.sh. CLEAR: rounds after the last own round from which a pause
// has begun for the script, and for the countdown of the page. TAKES: rounds a pause needs before the script takes it with that NEED,
// counted as the script counts them: NEED at 0.25 s a round, CLEAR after the last own round, 9 for the clocks and 4 for the step to the
// next command, 657 in all. The command, of the page and of pauses.py, holds no shorter pause.
export const NEED = 160, CLEAR = 4, TAKES = Math.ceil(NEED / FAST) + CLEAR + 9 + 4;

const word = (n) => BigInt(n).toString(16).padStart(64, '0'), hexOf = (n) => '0x' + n.toString(16);
const words = (hex) => { const out = []; for (let i = 2; i + 64 <= hex.length; i += 64) out.push(BigInt('0x' + hex.slice(i, i + 64))); return out; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), clock = () => Date.now() / 1000, same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** waits ms, and stops at once, with the reason, when the signal of the question that waits is called off */
function pause(ms, signal) {
  if (!signal) return sleep(ms);
  signal.throwIfAborted();
  let off;
  const called = new Promise((_, no) => { off = () => no(signal.reason); signal.addEventListener('abort', off, { once: true }); });
  return Promise.race([sleep(ms), called]).finally(() => signal.removeEventListener('abort', off));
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
    const went = { at: clock(), mono: performance.now() };            // when the request goes out, after any wait for the rate
    const stop = new AbortController(), off = () => stop.abort(), limit = setTimeout(off, 15000); signal?.addEventListener('abort', off);
    try {
      try { res = await fetch(this.url, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body, signal: stop.signal }); }
      catch (e) { throw new Error(`cannot be reached (${e.message})`); }
      if (!res.ok) throw new Error(`answers HTTP ${res.status}`);
      if (Number(res.headers.get('content-length')) > MOST) throw new Error(`gives an answer of more than ${MOST} bytes`);
      const text = await textOf(res);
      try { out = JSON.parse(text); } catch { throw new Error('gives an answer that is not JSON'); }
    } finally { clearTimeout(limit); signal?.removeEventListener('abort', off); stop.abort(); }   // a body that is not read to its end is called off
    const came = { at: clock(), mono: performance.now() };            // the whole answer has come and is read
    if (!Array.isArray(out)) throw new Error(`gives no list of answers to ${calls.length} questions`);
    // every answer that came is JSON-RPC 2.0 and has the id of a question that no other answer has, else the whole request fails. A
    // question left without an answer is a miss of that call alone, as one that gives an error is: got holds every question, null for that
    const got = calls.map(() => null);
    for (const x of out) {
      if (x?.jsonrpc !== '2.0') throw new Error('gives an answer that is not JSON-RPC 2.0');
      if (!Number.isInteger(x.id) || x.id < 0 || x.id >= calls.length || got[x.id]) throw new Error('gives an answer with a wrong or repeated id'); got[x.id] = x;
    }
    // an answer is no older than the moment its request went out and no younger than the moment it came: both go with it, as sent and
    // came (see height, tipOf), which no comparison sees
    // the reason of an error is its message only when that is a string
    const why = (x) => (x === null ? 'gives no answer to one of the questions' : `gives an error: ${(typeof x.error?.message === 'string' ? x.error.message : 'no result').slice(0, 100)}`);
    return Object.defineProperties(got.map((x) => (x === null || x.error != null || x.result == null ? new Missing(why(x)) : x.result)), { sent: { value: went }, came: { value: came } });
  }
  /**
   * in requests of at most BATCH calls, and never more calls in one request than the rate allows in a second (a whole number from 1);
   * a call without its result makes the whole question fail, as a request that failed does
   */
  async ask(calls, signal) {
    const out = [], n = Math.min(BATCH, this.rate); let part;
    for (let i = 0; i < calls.length; i += n) { part = await this.post(calls.slice(i, i + n), signal); const miss = part.find((x) => x instanceof Missing); if (miss) throw new Error(miss.why); out.push(...part); if (!out.sent) Object.defineProperty(out, 'sent', { value: part.sent }); }
    return Object.defineProperty(out, 'came', { value: part?.came });      // the first request went out at sent, the last answer came at came
  }
}

/** Two servers that answer the same questions about the same block. One that fails, lags or answers nonsense gives its place to another. */
export class Chain {
  constructor(network) {
    const net = NETWORKS[network]; if (!net) throw new Error('The network is mainnet or testnet.');
    this.net = net; this.network = network; this.why = '';
    this.pool = net.rpc.map((url, i) => new Server(url, net.by?.[i] ?? url, net.rate ?? 15));
    for (let i = this.pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [this.pool[i], this.pool[j]] = [this.pool[j], this.pool[i]]; }  // none gets all the requests
    this.out = new Set(); this.misses = new Map();                     // servers that failed, and misses of a server, in this reading
    // what the servers told of their newest blocks in this reading, from its first height() on, also a server that then gave its place:
    // { b, t, s, sent, came } (see bounds)
    this.told = [];
    this.pair = [this.pool[0], null]; this.pair[1] = this.pick(this.pair[0]);
    this.limit = {};                                                   // { signal, until } of the reading that runs now, see findPauses
  }
  /** a reading that was called off, or that has taken too long (until: Date.now() at most), stops here, before its next request */
  stopped() {
    this.limit.signal?.throwIfAborted();
    if (this.limit.until && Date.now() > this.limit.until) throw new Error('The public RPC took too long to answer. Try again in a few minutes.');
  }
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
  differ(what, [a, b] = this.pair) { return new Error(`Two public RPC servers, ${a?.host} and ${b?.host}, disagree about ${what}. MONwin gives no pauses from such answers. Try again in a few minutes.`); }
  read(data, block) { return ['eth_call', [{ to: STAKING, data }, hexOf(block)]]; }

  /**
   * The newest block, as the slower of the two servers has it: { latest, t, seenAt, seen, pair }, t the time that this server gives for it.
   * seenAt and seen are the moment the earlier of the two questions went out, after any wait for the rate, by the clock of this computer
   * and by one that does not jump (performance.now()); the page counts the age of its list of names from there (see bounds() for the
   * countdowns). A higher block with an earlier time, or one block with two times, is refused. One further behind the other than LAG
   * blocks, or than SKEW seconds by those two times, gives its place: its newest block would already be an old one. newest() then holds
   * the two to the block read by its number. pair: the two servers that answered, as newest() needs them. What each told of its own newest
   * block goes into told, before any of them gives its place.
   */
  async height() {
    for (;;) {
      const get = (i) => this.one(i, [['eth_getBlockByNumber', ['latest', false]]], (got) => {
        const [h] = got;
        if (!h || typeof h !== 'object') throw new Error('gives no newest block');
        const b = num(h.number, 'a block number'), t = num(h.timestamp, 'a time');
        if (t < TIMES[0] || t > TIMES[1]) throw new Error(`gives a time of block ${b} that cannot be right`);
        return { b, t, sent: got.sent, came: got.came, s: this.pair[i] };
      });
      const [x, y] = await Promise.all([get(0), get(1)]), seenAt = Math.min(x.sent.at, y.sent.at), seen = Math.min(x.sent.mono, y.sent.mono);
      this.told.push(x, y);
      const blocks = Math.abs(x.b - y.b), seconds = Math.abs(x.t - y.t);
      if (Math.sign(x.b - y.b) * Math.sign(x.t - y.t) < 0 || (x.b === y.b && x.t !== y.t)) throw this.differ('the times of their newest blocks');
      const lo = x.b <= y.b ? 0 : 1, low = [x, y][lo];
      if (blocks <= LAG && seconds <= SKEW) return { latest: low.b, t: low.t, seenAt, seen, pair: [x.s, y.s] };
      this.drop(lo, blocks > LAG ? `is ${blocks} blocks behind` : `is ${seconds} s behind`);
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
   * blocks from..to: { b, t, author }, with t for the first, the middle and the last of them: no other header is read, since only the times of
   * these three are used. Whatever comes from a server is kept field by field, call by call (see side). Everything that both
   * servers gave is compared first, before anything is asked again or a server is replaced: a value that differs is refused, and so is a
   * field that cannot be read against one that can. Only then does a server that came back short (an answer that did not come, or a field
   * that cannot be read) get a second try; at the second miss it gives its place to a server from the pool, of another provider than the
   * one that stays if there is one. Both read the same blocks again.
   */
  async blocks(from, to) {
    const bs = []; for (let b = from; b <= to; b++) bs.push(b);
    const parts = [[[from, bs[MID(bs.length)], to], (b) => ['eth_getBlockByNumber', [hexOf(b), false]], header], [bs, (b) => this.read(GET.proposer, b), author]];
    for (const misses = new Map(); ;) {                               // misses: how often a server, itself and not its place, came back short
      this.stopped();
      const [p, q] = await Promise.all([this.side(0, bs, parts), this.side(1, bs, parts)]);
      if (p.rows.some((x, k) => differs(x, q.rows[k]))) throw this.differ(`blocks ${from}-${to}`);
      const short = [p, q].map(shortOf);
      if (!short[0] && !short[1]) {
        const out = p.rows.map(({ b, t, author }) => ({ b, t, author })), told = out.filter((x) => x.t !== undefined);
        for (let i = 1; i < told.length; i++) if (told[i].t < told[i - 1].t) throw new Error(`The times of blocks ${from}-${to} from the RPC go back. MONwin gives no pauses from it.`);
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
   * What the server in place i gives about blocks bs: { s, rows, why }. The calls go in requests of BATCH, first those for headers, then those
   * for authors: a request that fails takes nothing away from one that came, and a call that gives an error, no result or no answer at all takes nothing
   * away from the other calls of its answer. A row keeps what came for its block: a value, BAD for a field that cannot be read (with why),
   * no field when its call gave an error or no result (with why), or no field when its request failed (why of the side says what failed).
   * Nothing is thrown before blocks() has compared the two sides, unless the reading is over.
   */
  async side(i, bs, parts) {
    const s = this.pair[i]; if (!s) throw new Error(`The public RPC does not answer: ${this.why}. Try again in a few minutes.`);
    const rows = bs.map((b) => ({ b })), n = Math.min(BATCH, s.rate); let why = '';
    for (const [of, call, put] of parts) for (let k = 0; k < of.length; k += n) {
      const asked = of.slice(k, k + n); let out;
      try { out = await s.post(asked.map(call), this.limit.signal); } catch (e) { this.stopped(); why ||= e.message; continue; }
      out.forEach((x, j) => {
        const row = rows[asked[j] - bs[0]];
        if (x instanceof Missing) { row.why ||= x.why; return; }       // nothing to compare, and the side is short
        const { why: w, ...f } = put(x, asked[j]); Object.assign(row, f); row.why ||= w;
      });
    }
    return { s, rows, why };
  }
}

/** a field of an answer, or BAD when it cannot be read */
const field = (f) => { try { return f(); } catch { return BAD; } };
/** the header of block b, field by field: a header about another block cannot be read at all, a time from before 2017 or after 2100 neither */
function header(h, b) {
  if (!h || typeof h !== 'object' || field(() => num(h.number, 'a block number')) !== b) return { t: BAD, why: `gives another block for block ${b}` };
  const t = field(() => num(h.timestamp, 'a time'));
  return t === BAD || t < TIMES[0] || t > TIMES[1] ? { t: BAD, why: `gives a time of block ${b} that cannot be right` } : { t, why: '' };
}
/** the author of block b, from the staking precompile: an ID from 1 to 2^32 - 1, or BAD */
function author(x, b) {
  const w = field(() => wordsOf(x, 'an author'));
  return w === BAD || w.length !== 1 || w[0] < 1n || w[0] >= 1n << 32n ? { author: BAD, why: `gives an author of block ${b} that cannot be read` } : { author: Number(w[0]), why: '' };
}
/**
 * whether two answers about one block differ in what both of them gave: a value against another, or a field that cannot be read against
 * one that can. Two fields that cannot be read do not differ: neither side gave anything, and both count as short.
 */
function differs(x, y) {
  return ['t', 'author'].some((k) => k in x && k in y && x[k] !== y[k]);      // BAD is like no value; a field that a side lacks is not compared
}
/** why a side came back short, or '' when it gave every field */
const shortOf = ({ rows, why }) => why || rows.find((x) => x.why)?.why || '';

/**
 * the most rounds that fit between two blocks whose times are so many seconds apart, at FAST seconds a round and with SPARE seconds more:
 * the times are whole seconds, and each comes from the clock of the leader of its block. In 14 287 968 stretches of ten blocks that our
 * own node recorded on mainnet from 3 November to 23 December 2026 none had more rounds than that, and none came closer to it than 7
 */
const most = (seconds) => Math.floor((seconds + SPARE) / FAST);
/**
 * The rounds that some blocks in a row can have had, from their authors: each block with least and most, the first and the last round that
 * it can stand in, or null when they fit nowhere. The author of a block leads its round (leads(round, author)), each block stands in a
 * later round than the one before it, and no more rounds lie between the first and the last than their times allow (reach). Every way to
 * place them with the first one in a round from lo to hi counts, however many rounds without a block it needs: where least and most are
 * the same, the authors leave no choice, and where they are not, nobody can tell. Two ways that begin further apart than reach are two
 * places, and then the answer is null too. With near the search ends that far after the first way found, so it is only for blocks that
 * fit no second place (see findPauses). Then a way less than reach before hi is none, since another one could begin after hi.
 */
export function place(blocks, leads, lo, hi, near = false) {
  const n = blocks.length, reach = most(blocks.at(-1).t - blocks[0].t); let out = null, first;
  for (let r = lo; r <= hi; r++) {
    if (!leads(r, blocks[0].author)) continue;
    const from = [r], to = new Array(n).fill(r);                      // each block as early as it can stand, and as late
    for (let q = r + 1; from.length < n && q <= r + reach; q++) if (leads(q, blocks[from.length].author)) from.push(q);
    if (from.length < n) continue;
    for (let q = r + reach, i = n - 1; i > 0; q--) if (leads(q, blocks[i].author)) to[i--] = q;
    if (!out) { first = r; if (near) { if (r + reach > hi) return null; hi = r + reach; } }
    if (r - first > reach) return null;
    out = blocks.map((x, i) => ({ ...x, least: Math.min(out?.[i].least ?? from[i], from[i]), most: Math.max(out?.[i].most ?? to[i], to[i]) }));
  }
  return out;
}

/**
 * The two bounds of the newest round at the moment now ({ at, mono }: seconds on the clock of this computer, milliseconds on one that does
 * not jump), from what the servers told in a reading (told, see Chain; s may be any mark of a server, its URL in an answer). tip is the
 * round of block latest, the newest one that both servers have. early: from the highest block that any server told, one round for each
 * block above latest, the fewest it can have, counted on from the moment its question went out, by the larger of the two clocks. late:
 * round tip, counted on from the moment when the later of the two servers of pair had first told a block as high as latest, by the smaller
 * of the two clocks. pace: seconds a round; fast and slow: the shortest and the longest that the times of the blocks allow, in whole
 * seconds as the RPC gives them: early counts by fast, late by slow, so that neither is wrong by the length of a round alone. The page
 * holds late from going back (see roundL in page.js).
 */
export function bounds(told, pair, tip, latest, pace, now, fast = pace, slow = pace) {
  const larger = (o) => Math.max(now.at - o.sent.at, (now.mono - o.sent.mono) / 1000), smaller = (o) => Math.min(now.at - o.came.at, (now.mono - o.came.mono) / 1000);
  const early = Math.max(...told.map((o) => tip + (o.b - latest) + larger(o) / fast));
  const heard = (s) => told.filter((o) => o.s === s && o.b >= latest).reduce((a, o) => (o.came.mono < a.came.mono ? o : a));
  const last = pair.map(heard).reduce((a, o) => (o.came.mono > a.came.mono ? o : a));
  return { early, late: tip + smaller(last) / slow };
}

/**
 * The ten blocks up to block latest (top, from height()), read by their numbers from both servers: top with blocks. The time that a server
 * told for block latest as its newest one has to be the one that both give for it by its number: anything else is a block proposed again
 * in between, or a server that says two things about one block: both ask again, once, and a second time the reading is refused. The pair has
 * to be the one that answered height(): a server that gave its place since, wherever in the reading, makes the new pair say again what its
 * newest blocks are; findPauses calls this last, so no server can give its place after it. The newest block is never below block H.
 */
async function newest(chain, top, H) {
  for (let again = false; ;) {
    const { latest, t, pair } = top;
    if (latest < H) throw new Error(`The newest block that the RPC gives, ${latest}, is older than block ${H}, which it gave before. MONwin gives no pauses from that. Try again in a minute.`);
    const blocks = await chain.blocks(latest - LOOK + 1, latest);
    if (chain.pair.some((s, k) => s !== pair[k])) { top = await chain.height(); continue; }     // a server gave its place: the new pair says again
    if (blocks.at(-1).t === t) return { ...top, blocks };
    if (again) throw new Error(`The public RPC gives block ${latest} with two different times. MONwin gives no pauses from it. Try again in a minute.`);
    again = true; top = await chain.height();
  }
}

/**
 * Everything the page shows. pauses holds every gap between two rounds of the validator, { from, to }, in the order of time.
 *
 * Two clocks: seenAt is the moment, on the clock of this computer, when the chain was at block `latest`; tipTime is the time written in
 * that block. The age of the list of names on the page goes by both, times of the day by tipTime, countdowns by bounds().
 */
export async function findPauses(network, id, say = () => {}, limit = {}) {
  const chain = new Chain(network); chain.limit = limit;           // signal: the page calls the reading off; until: the latest Date.now()
  say('Reading the validators');
  let top, H, epoch, nextKnown, begin, far;
  for (let tries = 0; ; tries++) {
    top = await chain.height(); H = top.latest - BEHIND;
    ({ epoch, nextKnown } = await chain.epoch(H));
    begin = (epoch - 1) * EPOCH_BLOCKS + START_DELAY - 1;              // from this block on, no block belongs to an earlier epoch
    far = BACK.find((d) => top.latest - d - LEAD >= begin); if (far) break;
    if (tries === 2) throw new Error(`MONwin can read epoch ${epoch} once block ${begin + BACK.at(-1) + LEAD} is there, and the newest one is ${top.latest}. Try again in a minute.`);
    await pause(10000, limit.signal);
  }
  const border = epoch * EPOCH_BLOCKS - 1;                                   // the last block of this epoch
  if (nextKnown !== H >= border) throw new Error(`The epoch that the RPC gives does not fit block ${H}. MONwin gives no pauses from it.`);
  const now = await chain.schedule(H, nextKnown ? 'snapshot' : 'consensus'), next = nextKnown ? await chain.schedule(H, 'consensus') : null;
  for (const s of [now, next]) if (s && s.list.length < chain.net.least) {
    throw new Error(`The public RPC gave only ${s.list.length} validators in the active set of ${network}, fewer than the ${chain.net.least} that MONwin expects. That is suspiciously small, so there are no pauses from it.`);
  }
  if (!now.has(id) && !next?.has(id)) return { net: network, id, epoch, nextKnown, inSet: false, latest: top.latest, seenAt: top.seenAt, seen: top.seen };     // when it saw the chain, as below

  say('Finding the current round');
  const by = (set) => { const kept = new Map(); return (r, who) => { let v = kept.get(r); if (v === undefined) kept.set(r, (v = set.leader(r))); return v === who; }; };
  const ours = by(now), theirs = next && by(next);
  const SOON = 'Try again in a few minutes.', LATER = 'Try again in half an hour, when the next epoch has begun.';
  // Every group of blocks has to have come at the usual pace: STILL seconds allow 68 rounds from its first block to its last, and a group that took longer has
  // far more places to fit. Slow blocks are soon behind the groups that are read, but the ten around the end of the epoch are the same ones until the next
  // epoch begins. again: when to try again
  const brisk = (blocks, again) => {
    const seconds = blocks.at(-1).t - blocks[0].t;
    if (seconds > STILL) throw new Error(`The network stood still or was very slow around block ${blocks.at(-1).b}: ${blocks.length} blocks took ${seconds} s. MONwin gives no pauses now. ${again}`);
    return blocks;
  };
  const placed = (blocks, leads, lo, hi, near) => {
    const [a, z] = [blocks[0], blocks.at(-1)];
    if (most(z.t - a.t) < blocks.length - 1) throw new Error(`The times of blocks ${a.b}-${z.b} from the RPC lie too close together for so many rounds: the clock of a leader may be wrong. MONwin gives no pauses from them. Try again in a minute.`);
    const out = place(blocks, leads, lo, hi, near);
    if (!out) throw new Error(`The authors of blocks ${a.b}-${z.b} do not fit one place of the schedule from the validators that the RPC gives. MONwin gives no pauses from it. Try again in a few minutes. If it stays so, look for a newer version of MONwin.`);
    return out;
  };
  // The first group, looked for from the block that the code knows on; all of it is of this epoch. Everything after it goes by the round of its middle block.
  // It is forty blocks, so that it fits no place far from its own, however the rounds without a block lie: 40 of 69 rounds can be chosen in C(69, 40) ways, so
  // the chance that some 40 rounds of one place have the leaders of some 40 rounds of another is below C(69, 40)^2 * SQUARES^40, and with FURTHER places to
  // try below 10^-11. On 24 December 2026 the sum of the squares was 0.0153 on mainnet and 0.0054 on testnet. A place that is only shifted by some rounds is
  // found with the true one, and if the middle block stands in another round there, it has more than one.
  const total = Number(now.total);
  if (now.list.reduce((sum, v) => sum + (Number(v.stake) / total) ** 2, 0) > SQUARES) throw new Error(`A few validators hold so much of the stake of ${network} that the authors of blocks can fit two places of the schedule. MONwin gives no pauses from it. Look for a newer version of MONwin.`);
  const from = top.latest - far - LEAD, [b0, r0] = chain.net.since, least = from < b0 ? from : r0 + (from - b0);
  const old = placed(brisk(await chain.blocks(from, from + FIRST - 1), SOON), ours, least, least + FURTHER, true)[MID(FIRST)];
  if (old.least !== old.most) throw new Error(`The authors leave block ${old.b} in more than one round. MONwin gives no pauses from it. Try again in a minute.`);
  // Ten more, as seen from the block old: each block between them took a round, and no more rounds passed than fit into the time between them. The true place is
  // always among those that are tried, so a second one can only take the answer away. The usual pace has two more uses. At most 2286 rounds pass from the block
  // old to the newest one, 905 blocks on, and at most 4014 even when the page reads for 180 s, the longest it does. The next epoch begins 5000 rounds after the
  // last block of this one or later, so as long as its set is not known, the newest block is not in it. And once it is known, its start is in doubt by 136
  // rounds at most, so both the newest block and that doubt are far from the end of the schedule, 50000 rounds on.
  const seat = (blocks, leads) => {
    const [{ b, t }] = blocks, n = Math.abs(b - old.b), seconds = Math.abs(t - old.t), m = most(seconds);
    if ((b - old.b) * (t - old.t) < 0 || m < n) throw new Error(`The times of blocks ${old.b} and ${b} from the RPC cannot be right. MONwin gives no pauses from them.`);
    if (seconds > SLOW * n + STILL) throw new Error(`The network stood still or was very slow between blocks ${Math.min(b, old.b)} and ${Math.max(b, old.b)}: ${n} blocks took ${seconds} s. MONwin gives no pauses now. ${SOON}`);
    return placed(blocks, leads, ...(b < old.b ? [old.least - m, old.least - n] : [old.least + n, old.least + m]));
  };

  // The next epoch begins 5000 rounds after the round of the last block of this one. Where the authors leave more than one round for that
  // block, every start from the first of them to the last is possible.
  let starts;
  if (nextKnown) {
    say('Reading the end of the epoch');
    const end = seat(brisk(await chain.blocks(border - MID(LOOK), border - MID(LOOK) + LOOK - 1), LATER), ours)[MID(LOOK)];
    starts = [...new Set([end.least, end.most])].map((r) => r + START_DELAY);
  }
  // the newest blocks last: the pair that the reading ends with says them, and no server can give its place after it. The next epoch can
  // have begun among them
  const { latest, seenAt, seen, blocks } = await newest(chain, top, H);
  const ten = seat(brisk(blocks, SOON), nextKnown ? (r, who) => (r < starts.at(-1) && ours(r, who)) || (r >= starts[0] && theirs(r, who)) : ours);
  const mid = ten[MID(LOOK)], last = ten.at(-1), tip = last.least, tipTime = last.t;
  // the earliest round in which the next epoch can begin, while its set is not known: every block up to the last one takes a round of its own
  if (!nextKnown) { const x = latest <= border ? last : old; starts = [x.least + (border - x.b) + START_DELAY]; }
  // seconds a round, counted in rounds, not in blocks. The times of blocks are whole seconds, each less than a second off the time of its
  // block: fast and slow are the shortest and the longest length they allow
  const seconds = mid.t - old.t, pace = seconds / (mid.least - old.least), fast = (seconds - 1) / (mid.most - old.least), slow = (seconds + 1) / (mid.least - old.least);
  // the schedule is known up to end: the epoch after the next one can begin there, 50000 rounds after the first possible start of the next one
  const first = starts[0], lastStart = starts.at(-1), end = next ? first + EPOCH_BLOCKS : first;

  say('Counting the pauses');
  // begin a little earlier to see a pause that is already on, but never before the start of this epoch: block begin is in it, and every
  // block after that one took a round
  const mine = now.roundsOf(id, Math.max(tip - 3000, mid.most - (mid.b - begin)), first);
  if (next) {
    // when the start of the next epoch is not known exactly, a round in doubt is the validator's if it is so by either set
    for (let r = first; r < lastStart; r++) if (ours(r, id) || theirs(r, id)) mine.push(r);
    mine.push(...next.roundsOf(id, lastStart, end));
  }
  // stake, commission and share as they count in this epoch, or in the next one for a validator that only joins there
  const set = now.has(id) ? now : next, self = set.list.find((v) => v.id === id);
  return {
    net: network, id, epoch, nextKnown, inSet: true, latest, tip, tipTime, pace, fast, slow, seenAt, seen, starts, servers: chain.pair.map((s) => s.host),
    // what bounds() needs, the servers by their URL: everything told in this reading, and the pair that the reading ended with
    told: chain.told.map((o) => ({ ...o, s: o.s.url })), pair: chain.pair.map((s) => s.url),
    stake: Number(self.stake) / 1e18, commission: Number(self.commission) / 1e18,                // in MON, and as a part of 1
    knownUntil: end, share: set.share(id), shareEpoch: set === now ? epoch : epoch + 1, pauses: pauses(mine, 1).filter((p) => p.to > tip),
  };
}
