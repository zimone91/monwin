// node --test        The reading of the chain against the pretend RPC of fakerpc.py, in both programs: findPauses of chain.js and
// find_pauses of pauses.py. Every answer is checked against the true chain, and the two programs have to give the same one.
// Each case is a finding of the review of c98b498 (numbers) or of its second review (letters). Needs python3.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { fakeRpc, PLAIN } from './dom.mjs';

const MF = 'Foundation', GS = 'other', SECONDS = 90, FIND_PY = fileURLToPath(new URL('./find.py', import.meta.url));
const python = (q) => new Promise((ok) => execFile('python3', ['-I', FIND_PY, JSON.stringify(q)], { timeout: SECONDS * 1000, maxBuffer: 1 << 26 }, (err, out, errText) => {
  if (err?.killed) return ok({ hang: true });
  try { ok(JSON.parse(out.trim().split('\n').at(-1))); } catch { ok({ error: 'pauses.py stopped: ' + String(errText).trim().split('\n').at(-1) }); }
}));
/** findPauses in a thread of its own, so that a search that never ends can be stopped: its answer, { error } or { hang: true } */
async function js(rpc, id, { rate = 1000, twice = false, fixed = false } = {}) {
  const w = new Worker(new URL('./find.mjs', import.meta.url), { workerData: { net: 'mainnet', id, twice, fixed, conf: { rpc: rpc.urls, by: rpc.by, rate } } });
  try { return await new Promise((ok) => { const t = setTimeout(() => ok({ hang: true }), SECONDS * 1000); w.on('message', (m) => { clearTimeout(t); ok(m); }); w.on('error', (e) => { clearTimeout(t); ok({ error: e.message }); }); }); }
  finally { await w.terminate(); }
}
// fixed: the servers in the order of the scenario, the first two as the pair, so that a test knows which ones are asked
const run = async (rpc, id, fixed = false) => { const [a, b] = await Promise.all([js(rpc, id, { fixed }), python({ net: 'mainnet', id, rpc: rpc.urls, by: rpc.by, fixed })]); return { js: a, py: b }; };

/**
 * No pause may hold a round in which the validator truly leads; a pause begins and ends with such a round, or with a round in doubt about
 * the start of the next epoch that is the validator's by one of the two sets at least (C26-36 of the fifth review).
 */
async function truthful(rpc, id, r, who) {
  assert.ok(!r.hang, `${who}: the search did not end`); assert.ok(!r.error, `${who}: ${r.error}`); assert.equal(r.inSet, true, `${who}: not in the set`);
  assert.equal(r.round, await rpc.round(r.head), `${who}: the round of block ${r.head}`);
  assert.ok(r.pauses.length > 0, `${who}: no pauses at all`);
  const lo = Math.min(...r.pauses.map((p) => p.from)), hi = Math.max(...r.pauses.map((p) => p.to)) + 1, own = await rpc.truth(id, lo, hi), mine = new Set(own);
  const [d0, d1] = r.starts ? [Math.max(lo, r.starts[0]), Math.min(hi, r.starts.at(-1))] : [0, 0];   // the rounds in doubt that the pauses reach
  const either = new Set(d0 < d1 ? await rpc.either(id, d0, d1) : []), doubt = (x) => x >= d0 && x < d1 && either.has(x);
  assert.deepEqual(r.pauses.filter((p) => own.some((x) => x > p.from && x < p.to)).map((p) => `${p.from}-${p.to}`), [], `${who}: pauses with an own round inside`);
  assert.deepEqual(r.pauses.filter((p) => !(mine.has(p.from) || doubt(p.from)) || !(mine.has(p.to) || doubt(p.to))).map((p) => `${p.from}-${p.to}`), [], `${who}: pauses that do not begin and end with an own round`);
}
/** both programs: true answers, or a refusal whose message matches `why`; and the same in both */
async function holds(rpc, id, out, why) {
  for (const [who, r] of Object.entries(out)) if (why && r.error) assert.match(r.error, why, `${who}: ${r.error}`); else await truthful(rpc, id, r, who);
  assert.equal(!!out.js.error, !!out.py.error, `one program refused and the other did not: ${out.js.error ?? out.py.error}`);
  if (!out.js.error) {
    for (const k of ['round', 'head', 'knownUntil', 'starts', 'pauses']) assert.deepEqual(out.js[k], out.py[k], `JS and Python differ in ${k}`);
    assert.ok(Math.abs(out.js.pace - out.py.pace) < 1e-9, 'JS and Python differ in the length of a round');
  }
}
/** both programs refuse, with a message that matches `why`; an answer instead is checked first, to say whether it was a wrong one */
async function refuse(rpc, id, out, why) {
  for (const [who, r] of Object.entries(out)) {
    assert.ok(!r.hang, `${who}: the search did not end`);
    if (!r.error && r.inSet) await truthful(rpc, id, r, `${who} gave an answer instead of refusing, and`);
    assert.ok(r.error, `${who} gave an answer instead of refusing${r.inSet === false ? ': not in the set' : ' (a true one)'}`); assert.match(r.error, why, `${who}: ${r.error}`);
  }
}
const scene = async (scenario, f) => { const rpc = await fakeRpc(scenario); try { await f(rpc); } finally { rpc.stop(); } };

// Epoch 2629 ends with block 131449999. One round without a block right before it, led by the leader of the round of that block.
const BORDER = { epoch: 2629, offsets: [[0, 162127], [131449999, 162128]], next: { 160: '20000000000000000000' } }, TRUE_START = 131612127 + 5000;

test('1.1 the end of the epoch while the servers still give the round of its last block: the next epoch begins in the right round', () =>
  scene({ ...BORDER, tip: 131450099 }, async (rpc) => {
    for (const id of [106, 109]) { const out = await run(rpc, id); await holds(rpc, id, out); assert.deepEqual(out.js.starts, [TRUE_START]); }
  }));

/** every first round of the next epoch that the chain allows at block `head`: it has not begun there, and each block after the border took a round */
const allowed = (r) => [r.round + 1, r.round - (r.head - 131449999) + 5000];

test('1.1, А when the servers no longer give the round of the last block of the epoch: every start the chain allows, a round in doubt counts as own', () =>
  scene({ ...BORDER, tip: 131452999 }, async (rpc) => {                     // 2970 blocks after the border: the servers no longer give its round
    for (const id of [106, 109]) { const out = await run(rpc, id); await holds(rpc, id, out); assert.deepEqual(out.js.starts, allowed(out.js)); assert.equal(out.js.starts[1], TRUE_START); }
  }));

test('Б a round from one server alone counts as no round: one of the public servers gives the rounds of old blocks, the others do not', () =>
  scene({ ...BORDER, tip: 131452999, servers: [{ by: MF }, { by: GS, slots: null }] }, async (rpc) => {
    const out = await run(rpc, 106); await holds(rpc, 106, out); assert.deepEqual(out.js.starts, allowed(out.js));
  }));

test('Б one server without the round of the last block of the epoch, the other wrong by one in it: no pause holds an own round', () =>
  scene({ ...BORDER, tip: 131452999, servers: [{ by: MF }, { by: GS, slots: null, bad_slots: { 131449999: 131612126 } }] }, async (rpc) => holds(rpc, 106, await run(rpc, 106))));

// А: rounds without a block around the last block of the epoch, more than the old search allowed (Codex, second review: 5 and 25 of them)
for (const [id, offsets] of [[53, [[0, 811785], [131449999, 811789], [131450000, 811790]]],
  [195, [[0, 199113], [131449996, 199120], [131449997, 199126], [131449998, 199127], [131449999, 199129], [131450000, 199138]]]]) {
  test(`А ${offsets.at(-1)[1] - offsets[0][1]} rounds without a block around the end of the epoch: no pause holds an own round of validator ${id}`, () =>
    scene({ epoch: 2629, tip: 131452999, offsets, next: { 160: '20000000000000000000' } }, async (rpc) => holds(rpc, id, await run(rpc, id))));
}

test('Ж rounds far ahead for the blocks around the end of the epoch: refused when both servers give them, not used when one does', () =>
  scene({ ...BORDER, tip: 131450069, servers: [{ by: MF, far: 3000 }, { by: GS, far: 3000 }] }, async (rpc) => refuse(rpc, 106, await run(rpc, 106), /does not fit/))
    .then(() => scene({ ...BORDER, tip: 131452999, servers: [{ by: MF }, { by: GS, slots: null, far: 3000 }] }, async (rpc) => holds(rpc, 106, await run(rpc, 106)))));

test('1.2 a server that answers about another block than the one asked: never its stakes', () =>
  scene({ ...BORDER, tip: 131450069, offsets: [[0, 160990]], servers: [{ by: MF, lag: 100, ignore_block: true }, { by: GS }] },
    async (rpc) => holds(rpc, 132, await run(rpc, 132), /disagree|does not answer/)));

test('1.2 the same with a server that is not behind: refused, not believed', () =>
  scene({ ...BORDER, tip: 131450069, offsets: [[0, 160990]], servers: [{ by: MF, ignore_block: true }, { by: GS }] },
    async (rpc) => holds(rpc, 132, await run(rpc, 132), /disagree|does not answer/)));

for (const bad of [0, 1]) test(`1.2 a list of the next epoch from before the end of the epoch, on server ${bad + 1} of 2: refused, not believed`, () => {
  const servers = [{ by: MF }, { by: GS }]; servers[bad].stale_consensus = true;
  return scene({ ...BORDER, tip: 131450069, offsets: [[0, 160990]], servers }, async (rpc) => refuse(rpc, 132, await run(rpc, 132), /disagree/));
});

for (const bad of [0, 1]) test(`1.3 stakes moved between validators, the total kept, on server ${bad + 1} of 2: refused, not believed`, () => {
  const servers = [{ by: MF }, { by: GS }]; servers[bad].tamper = { 109: '-7000000000000000000000000', 104: '7000000000000000000000000' };
  return scene({ ...PLAIN, servers }, async (rpc) => refuse(rpc, 109, await run(rpc, 109), /disagree/));
});

test('1.4 a server that gives an empty set while the validator is active: not "not in the set"', () =>
  scene({ ...PLAIN, servers: [{ by: MF, empty: true }, { by: GS }] }, async (rpc) => {
    const out = await run(rpc, 109); for (const r of Object.values(out)) assert.notEqual(r.inSet, false, 'an empty answer made an active validator look inactive');
    await refuse(rpc, 109, out, /disagree/);
  }));

test('a set that is suspiciously small is refused as such', () =>
  scene({ ...PLAIN, servers: [{ by: MF, empty: true }, { by: GS, empty: true }] }, async (rpc) => refuse(rpc, 109, await run(rpc, 109), /only 0 validators .* fewer than the 100 .* suspiciously small/)));

test('7.2 authors that are not in the set: refused where their rounds are known, not read where they are not, and no search anywhere', () =>
  scene({ ...BORDER, tip: 131450069, offsets: [[0, 160990]], stranger_authors: { 131449998: 999999, 131449999: 999999 } }, async (rpc) => {
    await refuse(rpc, 109, await run(rpc, 109), /do not fit the schedule/);
  }).then(() => scene({ ...BORDER, tip: 131452999, stranger_authors: { 131449998: 999999, 131449999: 999999 } }, async (rpc) => holds(rpc, 109, await run(rpc, 109)))));

test('7.3 a validator list that never moves on: an error, no endless reading', () =>
  scene({ ...PLAIN, servers: [{ by: MF, stuck_cursor: true }, { by: GS, stuck_cursor: true }] }, async (rpc) => refuse(rpc, 109, await run(rpc, 109), /does not move on/)));

test('7.3 a Multicall answer with one result too few: the message says so', () =>
  scene({ ...PLAIN, servers: [{ by: MF, short_multicall: 1 }, { by: GS, short_multicall: 1 }] }, async (rpc) => refuse(rpc, 109, await run(rpc, 109), /stakes of 196 validators for 197/)));

test('7.3 answers in another order with a repeated id: that server is not used', () =>
  scene({ ...PLAIN, servers: [{ by: MF, duplicate_ids: true, reverse: true }, { by: GS }, { by: MF }] }, async (rpc) => holds(rpc, 109, await run(rpc, 109))));

test('answers in another order are put back in order by their ids', () =>
  scene({ ...PLAIN, servers: [{ by: MF, reverse: true }, { by: GS, reverse: true }] }, async (rpc) => holds(rpc, 109, await run(rpc, 109))));

test('two of the public servers take at most 10 calls in one request: no request is larger', () =>
  scene({ ...PLAIN, servers: [{ by: MF, batch_limit: 10 }, { by: GS, batch_limit: 10 }] }, async (rpc) => {
    await holds(rpc, 109, await run(rpc, 109)); assert.deepEqual([await rpc.rejected(0), await rpc.rejected(1)], [0, 0]);
  }));

test('a server far behind the other is not used', () =>
  scene({ ...PLAIN, servers: [{ by: MF, lag: 500 }, { by: GS }, { by: MF }] }, async (rpc) => holds(rpc, 109, await run(rpc, 109))));

test('3.2 a server that redirects is not followed', () =>
  scene({ ...PLAIN, servers: [{ by: GS }, { by: MF, redirect: true }, { by: 'trap', trap: true }] }, async (rpc) => {
    const out = await run(rpc, 109); assert.equal(await rpc.hits(2), 0, 'the redirect was followed'); await refuse(rpc, 109, out, /does not answer/);
  }));

test('7.4 the length of a round comes from rounds, not from blocks: rounds without a block do not stretch it', () =>
  scene({ ...PLAIN, offsets: [[0, 160990], [131404510, 161990]] }, async (rpc) => {      // 1000 rounds without a block, 500 blocks before the one read
    const out = await run(rpc, 109); for (const [who, r] of Object.entries(out)) assert.ok(Math.abs(r.pace - 0.3) < 0.003, `${who}: pace ${r.pace}`); await holds(rpc, 109, out);
  }));

test('З a wrong round for the block 1000 back: from one server it is not used, from both it is refused', () =>
  scene({ ...PLAIN, servers: [{ by: MF, slots: 1000 }, { by: GS, slots: null, bad_slots: { 131404010: 131565969 } }] }, async (rpc) => {
    const out = await run(rpc, 109); for (const [who, r] of Object.entries(out)) assert.ok(Math.abs(r.pace - 0.3) < 0.003, `${who}: pace ${r.pace}`); await holds(rpc, 109, out);
  }).then(() => scene({ ...PLAIN, servers: [{ by: MF, bad_slots: { 131404010: 131565969 } }, { by: GS, bad_slots: { 131404010: 131565969 } }] },
    async (rpc) => refuse(rpc, 109, await run(rpc, 109), /make no sense/))));

test('С answers without "jsonrpc": "2.0" are not taken', () =>
  scene({ ...PLAIN, servers: [{ by: MF, no_jsonrpc: true }, { by: GS, no_jsonrpc: true }] }, async (rpc) => refuse(rpc, 109, await run(rpc, 109), /does not answer/)));

test('1.2 the epoch, the lists and the stakes are read at block H of the answer, never at the newest block', () =>
  scene(PLAIN, async (rpc) => {
    const out = await run(rpc, 109); await holds(rpc, 109, out);
    for (const i of [0, 1]) assert.deepEqual(await rpc.tags(i), ['0x' + out.js.head.toString(16)], `server ${i + 1}`);
  }));

/** the most calls that server i got in any one second from one of the programs (Python says "monwin", the fetch of Node something else) */
const most = async (rpc, i, who) => {
  const t = (await rpc.times(i)).filter((x) => (x[2] === 'monwin') === (who === 'Python'));
  return Math.max(0, ...t.map(([s]) => t.filter(([u]) => u >= s && u < s + 1).reduce((n, x) => n + x[1], 0)));
};
/** the most requests, not calls, that one program sent to server i in any second, by their arrival */
const posts = async (rpc, i, who) => {
  const t = (await rpc.times(i)).filter((x) => (x[2] === 'monwin') === (who === 'Python'));
  return Math.max(0, ...t.map(([s]) => t.filter(([u]) => u >= s && u < s + 1).length));
};
test('К no more than 15 calls to one server in any second, also from two readings at once', () =>
  scene(PLAIN, async (rpc) => {
    const [a, b] = await Promise.all([js(rpc, 109, { rate: 15, twice: true }), python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, rate: 15 })]);
    assert.ok(a.inSet && b.inSet, JSON.stringify([a.error, b.error]));
    for (const i of [0, 1]) for (const who of ['JS', 'Python']) { const n = await most(rpc, i, who); assert.ok(n <= 15, `server ${i + 1}, ${who}: ${n} calls in one second`); }
    // № 10: and no more than 4 requests, under the 5 batches a second of the Foundation's servers, also when most of them hold one call
    for (const i of [0, 1]) for (const who of ['JS', 'Python']) { const n = await posts(rpc, i, who); assert.ok(n <= 4, `server ${i + 1}, ${who}: ${n} requests in one second`); }
  }));

test('К a rate below the size of a request, 3 a second: both programs end with the true answer and keep to it', () =>
  scene(PLAIN, async (rpc) => {
    const [a, b] = await Promise.all([js(rpc, 109, { rate: 3 }), python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, rate: 3 })]);
    await holds(rpc, 109, { js: a, py: b });
    for (const i of [0, 1]) for (const who of ['JS', 'Python']) { const n = await most(rpc, i, who); assert.ok(n <= 3, `server ${i + 1}, ${who}: ${n} calls in one second`); }
  }));

test('И servers that send one byte a second do not hold the reading up', () =>
  scene({ ...PLAIN, servers: [{ by: MF, drip: true }, { by: GS, drip: true }, { by: MF }] }, async (rpc) => {
    const r = await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, timeout: 2 });     // JS: the signal of its fetch ends the whole answer
    assert.ok(!r.hang, 'the reading never ended'); assert.match(r.error ?? '', /does not answer/, JSON.stringify(r));
  }));

test('№ 3 times of blocks that are no dates: both programs refuse, and the command line says why instead of stopping with a traceback', () =>
  scene({ ...PLAIN, servers: [{ by: MF, time_shift: 0x100000000000 }, { by: GS, time_shift: 0x100000000000 }] }, async (rpc) => {
    await refuse(rpc, 109, await run(rpc, 109), /time of block \d+ that cannot be right/);
    const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by });
    assert.equal(cli.code, 1, JSON.stringify(cli)); assert.equal(cli.out, '');
  }).then(() => scene({ ...PLAIN, servers: [{ by: MF, time_shift: -300000000 }, { by: GS, time_shift: -300000000 }] },   // before 2017 (r5 2.10)
    async (rpc) => refuse(rpc, 109, await run(rpc, 109), /time of block \d+ that cannot be right/)))
    .then(() => scene({ ...PLAIN, servers: [{ by: MF, time_shift: 1e13 }, { by: GS }, { by: MF }] }, async (rpc) => holds(rpc, 109, await run(rpc, 109)))));

test('№ 3 a reading that is called off between two requests of one question sends the second one no more', async () => {
  const rpc = await fakeRpc(PLAIN), real = globalThis.fetch, stop = new AbortController(); let sent = 0;
  const { Chain, NETWORKS } = await import('../chain.js'); rpc.use(NETWORKS);
  // the first request comes back whole, and the reading is called off right then: before the second request of the same question
  globalThis.fetch = async (url, o) => { sent++; const res = await real(url, o), text = await res.text(); if (sent === 1) stop.abort(); return new Response(text, { status: res.status }); };
  try {
    const chain = new Chain('mainnet'); chain.limit = { signal: stop.signal };
    await assert.rejects(chain.one(0, Array.from({ length: 20 }, () => ['eth_blockNumber', []])));     // 20 calls: two requests of 10
    assert.equal(sent, 1, 'a second request went out after the reading was called off');
  } finally { globalThis.fetch = real; rpc.stop(); }
});

// ---- № 13 of the third review: a server without the round of one of the newest ten blocks is not used for this reading, and a server
// from the pool takes its place for the same blocks. Rpc2 of mainnet left the round out at H−4 and H−1 on 20 December.
const H1 = PLAIN.tip - 30 - 1;                                        // block H−1 of a reading of PLAIN
test('№ 13 a server without the round of block H−1: a reserve takes its place, and both programs give the true answer', () =>
  scene({ ...PLAIN, servers: [{ by: MF, bad_slots: { [H1]: null } }, { by: GS }, { by: MF }] }, async (rpc) => {
    await holds(rpc, 109, await run(rpc, 109, true));
    assert.ok((await rpc.hits(2)) > 0, 'the reserve was not asked');
  }));

test('№ 13 the same without a reserve: refused, and the message names the server and the block', () =>
  scene({ ...PLAIN, servers: [{ by: MF, bad_slots: { [H1]: null } }, { by: GS }] }, async (rpc) =>
    refuse(rpc, 109, await run(rpc, 109, true), new RegExp(`127\\.0\\.0\\.1:\\d+ gives no round \\(slotNumber\\) for block ${H1}`))));

test('№ 13 a wrong round of block H−1 is no missing one: refused as two servers that disagree, and no reserve is asked', () =>
  scene({ ...PLAIN, servers: [{ by: MF, bad_slots: { [H1]: H1 + 160990 + 1 } }, { by: GS }, { by: MF }] }, async (rpc) => {
    await refuse(rpc, 109, await run(rpc, 109, true), /disagree/);
    assert.equal(await rpc.hits(2), 0, 'a reserve was asked about a disagreement');
  }));

test('№ 13 the reserve is of another provider than the server that stays, where the pool has one', () =>
  scene({ ...PLAIN, servers: [{ by: MF }, { by: 'other 1', bad_slots: { [H1]: null } }, { by: MF }, { by: 'other 2' }] }, async (rpc) => {
    await holds(rpc, 109, await run(rpc, 109, true));
    assert.ok((await rpc.hits(3)) > 0, 'other 2 was not asked'); assert.equal(await rpc.hits(2), 0, 'a second server of the Foundation was asked');
  }));

test('№ 4, № 7 the real Chain.newest(): one request to each of the two servers; a server without the round of its newest block gives its place', async () => {
  const { Chain, NETWORKS } = await import('../chain.js'), random = Math.random;
  let rpc = await fakeRpc(PLAIN); rpc.use(NETWORKS);
  try {
    const tops = await new Chain('mainnet').newest(), round = await rpc.round(PLAIN.tip);
    assert.deepEqual([await rpc.hits(0), await rpc.hits(1)], [1, 1]);
    for (const x of tops) { assert.equal(x.b, PLAIN.tip); assert.equal(x.slot, round); assert.ok(Number.isInteger(x.t) && x.took >= 0, JSON.stringify(x)); }
  } finally { rpc.stop(); }
  rpc = await fakeRpc({ ...PLAIN, servers: [{ by: MF, bad_slots: { [PLAIN.tip]: null } }, { by: GS }, { by: MF }] }); rpc.use(NETWORKS);
  try {
    Math.random = () => 0.999999; const chain = new Chain('mainnet'); Math.random = random;          // the servers in the order given
    const tops = await chain.newest(), round = await rpc.round(PLAIN.tip);
    assert.ok((await rpc.hits(2)) > 0, 'the reserve was not asked'); for (const x of tops) assert.equal(x.slot, round);
  } finally { Math.random = random; rpc.stop(); }
});

// ---- № 8, № 10 and № 12 of the third review (Codex, 20 December)
test('№ 10 the clock of the computer jumps: the calls still keep to their rate, and no wait is an hour long', { timeout: 30000 }, async () => {
  const { Chain, NETWORKS } = await import('../chain.js'), rpc = await fakeRpc(PLAIN), real = Date.now;
  rpc.use(NETWORKS); NETWORKS.mainnet.rate = 15;
  try {
    const chain = new Chain('mainnet'), calls = Array.from({ length: 15 }, () => ['eth_blockNumber', []]);
    await chain.one(0, calls); const t0 = performance.now();
    Date.now = () => real() + 2000; await chain.one(0, calls);        // two seconds on: the next 15 still wait for their second
    const waited = performance.now() - t0, t1 = performance.now();
    Date.now = () => real() - 3600_000; await chain.one(0, calls);    // an hour back: no wait of an hour
    assert.ok(waited > 900, `the second 15 calls went after ${Math.round(waited)} ms`); assert.ok(performance.now() - t1 < 3000, 'an hour back held the calls');
  } finally { Date.now = real; rpc.stop(); }
});

test('№ 10 a rate below one call a second is refused in both programs, before any request', async () => {
  const { Chain, NETWORKS } = await import('../chain.js'), before = NETWORKS.mainnet.rate;
  try { for (const rate of [0, -1, 1.5]) { NETWORKS.mainnet.rate = rate; assert.throws(() => new Chain('mainnet'), /whole number of calls a second/, String(rate)); } }
  finally { NETWORKS.mainnet.rate = before; }
  const py = await python({ net: 'mainnet', id: 109, rpc: ['http://127.0.0.1:9/', 'http://127.0.0.1:9/'], by: [MF, GS], rate: 0 });
  assert.match(py.error ?? '', /whole number of calls a second/, JSON.stringify(py));
});

test('№ 8 answers larger than 4 MB are not read: both programs refuse', () =>
  scene({ ...PLAIN, servers: [{ by: MF, pad: 4_000_001 }, { by: GS, pad: 4_000_001 }] }, async (rpc) => refuse(rpc, 109, await run(rpc, 109), /more than 4000000 bytes/)));

test('the share of a validator that is only in the next set is said to be of the next epoch, the share of one in the running set of this one', async () => {
  const { findPauses, NETWORKS } = await import('../chain.js'), F = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8')).epochs[0];
  const stake = String(F.validators.find((v) => v[0] === 109)[2]);
  for (const [now, epoch] of [[{}, 2629], [{ 109: '-' + stake }, 2630]]) {
    const rpc = await fakeRpc({ ...BORDER, tip: 131452999, now }); rpc.use(NETWORKS);
    try { const r = await findPauses('mainnet', 109, () => {}); assert.equal(r.inSet, true); assert.equal(r.epoch, 2629); assert.equal(r.shareEpoch, epoch); assert.ok(r.share > 0); }
    finally { rpc.stop(); }
  }
});

// ---- 2.4 of the fourth review (Codex, 20 December): whatever both servers give is compared before a server that leaves rounds out
// is replaced. Servers A (the one with the fault), B and C (the reserve), in both orders of A and B; each program alone, so that the
// requests to each server are its own.
{
  const H = PLAIN.tip - 30, R = (b) => b + PLAIN.offsets[0][1];   // block H of a reading of PLAIN, and the true round of a block
  const cases = [
    ['a wrong round of H−2', { bad_slots: { [H - 2]: R(H - 1) } }, 'refuse'],
    ['a wrong round of H−2 and no round of H−1', { bad_slots: { [H - 2]: R(H - 1), [H - 1]: null } }, 'refuse'],
    ['no round of H−5 before a wrong round of H−2', { bad_slots: { [H - 5]: null, [H - 2]: R(H - 1) } }, 'refuse'],
    ['the time of H−3 one second off and no round of H−1', { bad_times: { [H - 3]: 1 }, bad_slots: { [H - 1]: null } }, 'refuse'],
    ['a round of H−2 that cannot be read', { bad_slots: { [H - 2]: 'zz' } }, 'refuse'],
    ['no round of H−1 in the first answer only', { flaky_slots: { [H - 1]: 1 } }, 'true'],
  ];
  for (const [what, fault, want] of cases) for (const first of [true, false]) {
    test(`r4 2.4 ${what}, the server with it ${first ? 'first' : 'second'}: ${want === 'refuse' ? 'both programs refuse, and no reserve is asked' : 'a second try, no reserve'}`, async () => {
      const A = { by: MF, ...fault }, B = { by: GS }, C = { by: MF };
      for (const who of ['JS', 'Python']) {
        const rpc = await fakeRpc({ ...PLAIN, servers: first ? [A, B, C] : [B, A, C] });
        try {
          const r = who === 'JS' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, fixed: true });
          if (want === 'refuse') { assert.match(r.error ?? '', /disagree/, `${who}: ${JSON.stringify(r).slice(0, 300)}`); }
          else { assert.ok(!r.error && r.inSet, `${who}: ${r.error}`); assert.equal(r.round, await rpc.round(r.head), `${who}: the round of block ${r.head}`); }
          assert.equal(await rpc.hits(2), 0, `${who}: the reserve was asked`);
        } finally { rpc.stop(); }
      }
    });
  }
}

// ---- 2.3 of the fifth review (Codex, 21 December): what a server gave is compared before any of it is lost, before a field that
// cannot be read or a request that failed makes that server short. Servers A (the one with the faults), B and C (the reserve), in both
// orders of A and B; each program alone.
{
  const H = PLAIN.tip - 30, R = (b) => b + PLAIN.offsets[0][1];
  const cases = [
    ['a wrong round of H−2 and a time of H that cannot be right', { bad_slots: { [H - 2]: R(H - 1) }, bad_times: { [H]: 3000000000 } }],
    ['a wrong round of H−2, no round of H−1 and a time of H that cannot be right', { bad_slots: { [H - 2]: R(H - 1), [H - 1]: null }, bad_times: { [H]: 3000000000 } }],
    ['a wrong round of H−2 and HTTP 502 for every request of authors', { bad_slots: { [H - 2]: R(H - 1) }, fail_authors: 502 }],
    ['another author of H−2 with the same time and round, and no round of H−1', { bad_authors: { [H - 2]: 99999 }, bad_slots: { [H - 1]: null } }],
  ];
  for (const [what, fault] of cases) for (const first of [true, false]) {
    test(`r5 2.3 ${what}, the server with it ${first ? 'first' : 'second'}: both programs refuse, and no reserve is asked`, async () => {
      const A = { by: MF, ...fault }, B = { by: GS }, C = { by: MF };
      for (const who of ['JS', 'Python']) {
        const rpc = await fakeRpc({ ...PLAIN, servers: first ? [A, B, C] : [B, A, C] });
        try {
          const r = who === 'JS' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, fixed: true });
          assert.match(r.error ?? '', /disagree/, `${who}: ${JSON.stringify(r).slice(0, 300)}`);
          assert.equal(await rpc.hits(2), 0, `${who}: the reserve was asked`);
        } finally { rpc.stop(); }
      }
    });
  }
}

// ---- 2.1 of the fifth review (Codex, 21 December): the round of the newest block comes from both servers and from no estimate, and a
// server whose newest block is behind the other's by more than SKEW seconds gives its place. 2000 rounds without a block right after H:
// counted from H, the pause 131567533-131568639 still looks ahead, but it ended 351 rounds before the newest block.
{
  const AFTER = { ...PLAIN, tip: 131406000, offsets: [[0, 160990], [131405971, 162990]] }, OVER = '131567533-131568639';
  const newest = async (rpc) => {                                  // both programs, the pair fixed (A and B), and the command line
    const out = await run(rpc, 109, true), tip = await rpc.round(131406000);
    for (const [who, r] of Object.entries(out)) { assert.ok(!r.error, `${who}: ${r.error}`); assert.equal(r.tip, tip, `${who}: the newest round`); }
    const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, fixed: true }), pairs = cli.out.match(/PAUSES="([^"]*)"/)?.[1].split(' ').filter(Boolean) ?? [];
    assert.ok(pairs.length > 0, cli.out); assert.ok(!pairs.includes(OVER), `the command holds ${OVER}, which ended before the newest block`);
    assert.equal(pairs[0], '131576549-131577465', cli.out);
  };
  test('r5 2.1 a server that gives no round of the newest block: a reserve takes its place, and no pause that is over is in the command', () =>
    scene({ ...AFTER, servers: [{ by: MF, bad_slots: { 131406000: null } }, { by: GS }, { by: MF }] }, newest));
  test('r5 2.1 a server 30 blocks behind the other, 609 s by the times of the two blocks: a reserve takes its place, and no pause that is over is in the command', () =>
    scene({ ...AFTER, servers: [{ by: MF, lag: 30 }, { by: GS }, { by: MF }] }, newest));
  test('r5 2.1 no server gives the round of the newest block: no pauses at all, and the message says so', () =>
    scene({ ...AFTER, servers: [{ by: MF, bad_slots: { 131406000: null } }, { by: GS, bad_slots: { 131406000: null } }] }, async (rpc) =>
      refuse(rpc, 109, await run(rpc, 109, true), /does not give the round of its newest block, so there are no pauses at all: .*131406000/)));
  test('r5 2.1 the newest block 100 s earlier than block H by the times written in them: both programs refuse', () =>
    scene({ ...PLAIN, servers: [{ by: MF, bad_times: { [PLAIN.tip]: -100 } }, { by: GS, bad_times: { [PLAIN.tip]: -100 } }] }, async (rpc) =>
      refuse(rpc, 109, await run(rpc, 109, true), /The rounds and times of blocks \d+ and \d+ from the RPC cannot be right/)));
  test('r5 2.1 a higher newest block with an earlier time than the lower one: both programs refuse', () =>
    scene({ ...PLAIN, servers: [{ by: MF, lag: 1 }, { by: GS, bad_times: { [PLAIN.tip]: -100 } }] }, async (rpc) =>
      refuse(rpc, 109, await run(rpc, 109, true), /disagree about the times of their newest blocks/)));
}

// 2.10 of the fifth review: the newest block is read with its time now, so a chain whose times are all from before 2017 is refused there;
// blocks() keeps its own check, for a block of the window alone. Both servers give the same wrong time, so nothing differs.
test('r5 2.10 blocks() itself refuses a time from before 2017 that both servers give for a block of the window, in both programs', async () => {
  const { Chain, NETWORKS } = await import('../chain.js'), H = PLAIN.tip - 30, bad = { bad_times: { [H - 3]: -300000000 } };
  const rpc = await fakeRpc({ ...PLAIN, servers: [{ by: MF, ...bad }, { by: GS, ...bad }] });
  try {
    rpc.use(NETWORKS); await assert.rejects(new Chain('mainnet').blocks(H - 9, H, { full: true }), /time of block \d+ that cannot be right/);
    const py = await python({ net: 'mainnet', blocks: [H - 9, H], full: true, rpc: rpc.urls, by: rpc.by });
    assert.match(py.error ?? JSON.stringify(py).slice(0, 200), /time of block \d+ that cannot be right/);
  } finally { rpc.stop(); }
});

// ---- 2.2 of the fifth review (Codex, 21 December): an answer takes the place of the one on the page only when it saw the chain later
// at a newest block no lower, and agrees with it. H is 30 blocks below the newest block; its window holds H-9..H.
test('r5 2.2 follows(): a later answer at a newest block no lower is written, an older one is not, one that contradicts throws', async () => {
  const { follows } = await import('../chain.js');
  const win = (H, s, t) => Array.from({ length: 10 }, (_, i) => ({ b: H - 9 + i, slot: s - 9 + i, t: t - 9 + i }));
  const r = { seen: 100, latest: 1030, tip: 5030, inSet: true, win: win(1000, 5000, 9000) }, on = { seen: 101, latest: 1031, tip: 5031, win: win(1001, 5001, 9001) };
  assert.equal(follows(r, { ...r, seen: 101 }), true, 'a later look at the same chain');
  assert.equal(follows(r, on), true, 'one block on');
  assert.equal(follows(r, { ...on, seen: 100 }), false, 'seen at the same moment');
  assert.equal(follows(r, { ...on, seen: 99 }), false, 'seen before, though at a higher block');
  assert.equal(follows(r, { ...r, seen: 101, latest: 1029, tip: 5029, win: win(999, 4999, 8999) }), false, 'seen later from servers further behind');
  const moved = (f) => assert.throws(() => follows(r, f), /moves the round of a block that was read before/);
  moved({ ...r, seen: 101, win: r.win.map((x) => (x.b === 995 ? { ...x, slot: x.slot + 1 } : x)) });
  moved({ ...r, seen: 101, win: r.win.map((x) => (x.b === 995 ? { ...x, t: x.t + 1 } : x)) });
  moved({ ...on, win: [...on.win.slice(0, 9), { b: 1001, slot: 5000, t: 9001 }] });           // the new block in no later round
  moved({ ...on, win: [...on.win.slice(0, 9), { b: 1001, slot: 5001, t: 8999 }] });           // the new block earlier
  moved({ ...on, tip: 5030 });                                     // a block more, and no round more: as the 1999 rounds back of Codex
  assert.equal(follows(r, { ...r, seen: 101, tip: 5031 }), true, 'the newest block proposed again in a later round');
  assert.equal(follows(r, { seen: 101, latest: 1030, inSet: false }), true, 'no validator, later and no lower');
  assert.equal(follows(r, { seen: 101, latest: 1000, inSet: false }), false, 'no validator, from servers further behind');
});
test('r5 2.2 the watch reads again one block on, a server without the round of the new newest block: the newest round does not go back', async () => {
  const { findPauses, readAgain, follows, NETWORKS } = await import('../chain.js');
  const rpc = await fakeRpc({ ...PLAIN, tip: 131406000, offsets: [[0, 160990], [131405972, 162990]], servers: [{ by: MF, bad_slots: { 131406001: null } }, { by: GS }, { by: MF }] }), random = Math.random;
  try {
    Math.random = () => 0.9999;                                    // the pool keeps its order: the server with the fault is in the pair
    rpc.use(NETWORKS); const r = await findPauses('mainnet', 109); assert.equal(r.tip, await rpc.round(131406000)); assert.equal(r.servers[0], new URL(rpc.urls[0]).host);
    await rpc.settip(131406001); const s = await readAgain(r, 60);
    assert.equal(s.tip, await rpc.round(131406001), 'the round of the new newest block'); assert.equal(follows(r, s), true);
  } finally { Math.random = random; rpc.stop(); }
});

// ---- 1.2 of the fourth review: a start of the next epoch before the round after the newest one, with every author right. 5001 rounds
// without a block right after the last block of the epoch: by the chain the next epoch has begun, but the epoch still says it has not.
test('r4 1.2 a start of the next epoch before the round after the newest one, the authors all right: both programs refuse', () =>
  scene({ epoch: 2629, tip: 131450100, offsets: [[0, 162127], [131450000, 167128]] }, async (rpc) =>
    refuse(rpc, 109, await run(rpc, 109), /does not fit the current round/)));

test('r4 2.4 a round that cannot be read from one server and none from the other: refused at once, no reserve is asked', async () => {
  const H = PLAIN.tip - 30, A = { by: MF, bad_slots: { [H - 2]: 'zz' } }, B = { by: GS, bad_slots: { [H - 2]: null } }, C = { by: MF };
  for (const who of ['JS', 'Python']) {
    const rpc = await fakeRpc({ ...PLAIN, servers: [A, B, C] });
    try {
      const r = who === 'JS' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, fixed: true });
      assert.match(r.error ?? '', /disagree/, `${who}: ${JSON.stringify(r).slice(0, 300)}`); assert.equal(await rpc.hits(2), 0, `${who}: the reserve was asked`);
    } finally { rpc.stop(); }
  }
});

// ---- 1.1 of the fourth review: what the real Chain does for the watch
test('r4 1.1 the real newest(): took is the time the answer really took', async () => {
  const { Chain, NETWORKS } = await import('../chain.js'), rpc = await fakeRpc({ ...PLAIN, servers: [{ by: MF, slow: 0.3 }, { by: GS }] }); rpc.use(NETWORKS);
  try {
    const tops = await new Chain('mainnet').newest(), took = tops.map((x) => x.took).sort((a, b) => a - b);
    assert.ok(took[1] >= 290 && took[1] < 4000, `the slow server: ${took[1]} ms`); assert.ok(took[0] >= 0 && took[0] < 290, `the other one: ${took[0]} ms`);
  } finally { rpc.stop(); }
});
test('r4 1.1 the real readAgain asks both servers for the height and the blocks, and a server that leaves a round out there gives its place', async () => {
  const { findPauses, readAgain, NETWORKS } = await import('../chain.js'), random = Math.random;
  let rpc = await fakeRpc(PLAIN); rpc.use(NETWORKS);
  try {
    const r = await findPauses('mainnet', 109), was = [await rpc.hits(0), await rpc.hits(1)];
    await rpc.settip(PLAIN.tip + 10); const s = await readAgain(r);
    assert.equal(s?.head, r.head + 10); assert.equal(s.round, await rpc.round(r.head + 10));
    const asked = [(await rpc.hits(0)) - was[0], (await rpc.hits(1)) - was[1]];
    assert.ok(asked[0] > 0 && asked[0] === asked[1], `requests of readAgain to the two servers: ${asked}`);
  } finally { rpc.stop(); }
  // block H + 7 is read first by readAgain: the server without its round has a second try, then the reserve reads in its place
  rpc = await fakeRpc({ ...PLAIN, servers: [{ by: MF, bad_slots: { [PLAIN.tip - 30 + 7]: null } }, { by: GS }, { by: MF }] }); rpc.use(NETWORKS);
  try {
    Math.random = () => 0.999999; const r = await findPauses('mainnet', 109); Math.random = random;       // the servers in the order given
    assert.equal(await rpc.hits(2), 0, 'the reserve was asked before readAgain');
    await rpc.settip(PLAIN.tip + 10); const s = await readAgain(r);
    assert.equal(s?.round, await rpc.round(r.head + 10)); assert.ok((await rpc.hits(2)) > 0, 'the reserve was not asked');
  } finally { Math.random = random; rpc.stop(); }
});

// ---- 2.8 of the fourth review: the limit of an answer is 4 000 000 bytes however the answer comes, and the rest of a longer one is not read
{
  const post = async (huge) => {
    const { Chain, NETWORKS } = await import('../chain.js'), rpc = await fakeRpc({ ...PLAIN, servers: [{ by: MF, huge }, { by: GS }] }); rpc.use(NETWORKS);
    return [rpc, new Chain('mainnet').pool.find((x) => x.url === rpc.urls[0]).post([['eth_blockNumber', []]])];
  };
  for (const [huge, what, broken, why = /more than 4000000 bytes/] of [
    [{ bytes: 4_000_042 }, 'ASCII without Content-Length, 42 bytes too many'],
    [{ bytes: 4_500_055, char: '界' }, '1 500 000 characters of three bytes each, without Content-Length'],
    [{ bytes: 12_000_000 }, '12 MB without Content-Length', true],
    [{ bytes: 12_000_000, header: true }, '12 MB with Content-Length', true],
    [{ bytes: 12_000_000, header: true, status: 502 }, 'HTTP 502 with 12 MB', true, /answers HTTP 502/],
  ]) {
    test(`r4 2.8 ${what}: refused${broken ? ', and the rest of it is called off' : ''}`, async () => {
      const [rpc, asked] = await post(huge);
      try {
        await assert.rejects(asked, why);
        if (broken) {                                                   // the server sees the connection end long before its last byte
          const t0 = Date.now(); while (!(await rpc.cut(0)) && Date.now() - t0 < 3000) await new Promise((ok) => setTimeout(ok, 50));
          assert.equal(await rpc.cut(0), 1, 'it was read to the end, or left open');
        }
      } finally { rpc.stop(); }
    });
  }
  test('r4 2.8 an answer just under the limit, in characters of three bytes, is read', async () => {
    const [rpc, asked] = await post({ bytes: 3_999_000, char: '界' });
    try { assert.deepEqual(await asked, ['0x7']); } finally { rpc.stop(); }
  });
}

// ---- 2.9 and 2.10 (c) of the fourth review: where the newest round is, the pauses that the script takes, the share of a stake of 1 wei
test('r4 2.9 the pauses of the command are those that wait-for-pause.sh takes with NEED: the same numbers as the script', async () => {
  const { NEED, TAKES } = await import('../chain.js'), sh = readFileSync(new URL('../wait-for-pause.sh', import.meta.url), 'utf8');
  const get = (re) => Number(sh.match(re)?.[1]), fast = get(/FAST_MS=(\d+);/), ahead = get(/AHEAD_MS=(\d+) /), clear = get(/^CLEAR=(\d+);/m), handoff = get(/^HANDOFF=(\d+) /m);
  assert.equal(get(/NEED=\$\{NEED:-(\d+)\}/), NEED, 'the NEED of the script');
  assert.equal(Math.ceil((NEED * 1000) / fast) + clear + Math.floor((ahead + fast) / fast) + handoff, TAKES);
  assert.equal(TAKES, 657); assert.equal(Number(execFileSync('python3', ['-I', '-c', 'import sys; sys.path.insert(0, sys.argv[1]); import pauses; print(pauses.TAKES)', fileURLToPath(new URL('..', import.meta.url))], { encoding: 'utf8' })), 657);
});
test('r4 2.9 rounds without a block after H: both programs count from the round of the newest block, and the command line drops what is over', () =>
  scene({ ...PLAIN, tip: 131406000, offsets: [[0, 160990], [131405971, 162990]] }, async (rpc) => {
    const out = await run(rpc, 109), tip = await rpc.round(131406000);
    for (const [who, r] of Object.entries(out)) { assert.ok(!r.error, `${who}: ${r.error}`); assert.equal(r.tip, tip, `${who}: the newest round`); }
    const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by }), pairs = cli.out.match(/PAUSES="([^"]*)"/)?.[1].split(' ').filter(Boolean) ?? [];
    assert.ok(pairs.length > 0, cli.out); for (const p of pairs) assert.ok(Number(p.split('-')[0]) + 4 > tip, `${p} began before round ${tip}`);
  }));
test('r4 2.9 a round of the newest block below that of H and the blocks after it: both programs refuse', async () => {
  const first = await fakeRpc(PLAIN), least = (await first.round(PLAIN.tip - 30)) + 30; first.stop();
  await scene({ ...PLAIN, servers: [{ by: MF, bad_slots: { [PLAIN.tip]: least - 1 } }, { by: GS, bad_slots: { [PLAIN.tip]: least - 1 } }] }, async (rpc) =>
    refuse(rpc, 109, await run(rpc, 109), /The rounds and times of blocks \d+ and \d+ from the RPC cannot be right/));
});
test('r4 2.9 the command line prints no pause that began while it read the chain (1.1, finding 9)', () =>
  scene({ ...PLAIN, tip: 131406546, servers: [{ by: MF, slow: 0.4 }, { by: GS, slow: 0.4 }] }, async (rpc) => {
    const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by });
    assert.equal(cli.code, 0, JSON.stringify(cli)); assert.doesNotMatch(cli.out, /131567533-131568639/, cli.out);   // 131567533 + 4 was 0.3 s ahead when it read
  }));
test('r4 2.10в a stake of 1 wei in the running set: a share above zero, of this epoch, in both programs', async () => {
  const F = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8')).epochs[0], stake = BigInt(F.validators.find((v) => v[0] === 109)[2]);
  await scene({ ...BORDER, tip: 131452999, now: { 109: '-' + String(stake - 1n) } }, async (rpc) => {
    for (const [who, r] of Object.entries(await run(rpc, 109))) {
      assert.ok(!r.error, `${who}: ${r.error}`); assert.equal(r.shareEpoch, 2629, `${who}: the epoch of the share`); assert.ok(r.share > 0 && r.share < 1e-20, `${who}: share ${r.share}`);
    }
  });
});
test('r4 2.9 rounds without a block after H: a new reading of the watch also counts from the round of the newest block', () =>
  scene({ ...PLAIN, tip: 131406000, offsets: [[0, 160990], [131405971, 162990]] }, async (rpc) => {
    const { findPauses, readAgain, NETWORKS } = await import('../chain.js'); rpc.use(NETWORKS);
    const r = await findPauses('mainnet', 109), s = await readAgain(r);
    assert.equal(s?.tip, await rpc.round(131406000)); assert.equal(s.round, r.round);
  }));
test('r4 the answer of Multicall about the stakes is checked as a string first: a digit more, or a letter that is no hex digit, is refused as such', async () => {
  for (const garble of ['digit', 'letter']) {
    await scene({ ...PLAIN, servers: [{ by: MF, garble }, { by: GS, garble }] }, async (rpc) => refuse(rpc, 109, await run(rpc, 109), /gives the stakes that cannot be read/));
  }
});

// ---- 2.1 of the fifth review, the checks of the newest blocks in height() and tipOf() (the lead's mutants, 21 December): one block with
// two times; two newest blocks within LAG blocks but more than SKEW seconds apart by the times written in them; and two rounds for one
// newest block, which is a disagreement, not a missing round
/** each program alone, one after the other, and how often it asked the third server, the reserve */
const alone = async (rpc, id) => {
  const out = {};
  for (const [who, f] of [['js', () => js(rpc, id, { fixed: true })], ['py', () => python({ net: 'mainnet', id, rpc: rpc.urls, by: rpc.by, fixed: true })]]) {
    const before = await rpc.hits(2), r = await f(); out[who] = { r, reserve: (await rpc.hits(2)) - before };
  }
  return out;
};
test('r5 2.1 both servers give the same newest block, its times 3 s apart: both programs refuse, and no reserve is asked', () =>
  scene({ ...PLAIN, servers: [{ by: MF, bad_times: { [PLAIN.tip]: 3 } }, { by: GS }, { by: MF }] }, async (rpc) => {
    await refuse(rpc, 109, await run(rpc, 109, true), /disagree about the times of their newest blocks/); assert.equal(await rpc.hits(2), 0, 'a reserve was asked');
  }));
test('r5 2.1 a server 40 blocks behind the other, 12 s by the times of the two blocks: each program puts a reserve in its place; 5 blocks, 1.5 s: it stays', async () => {
  for (const [lag, asks] of [[40, true], [5, false]]) {
    await scene({ ...PLAIN, tip: 131406000, servers: [{ by: MF, lag }, { by: GS }, { by: MF }] }, async (rpc) => {   // PLAIN is 11 rounds into its epoch
      for (const [who, { r, reserve }] of Object.entries(await alone(rpc, 109))) {
        await truthful(rpc, 109, r, `${who}, ${lag} blocks behind:`); assert.equal(reserve > 0, asks, `${who}, ${lag} blocks behind: ${reserve} requests to the reserve`);
      }
    });
  }
});
test('r5 2.1 the two servers give two rounds for the same newest block: both programs say that they disagree, not that there is no round', () =>
  scene({ ...PLAIN, servers: [{ by: MF, bad_slots: { [PLAIN.tip]: PLAIN.tip + 160991 } }, { by: GS }] }, async (rpc) =>
    refuse(rpc, 109, await run(rpc, 109, true), /^Two public RPC servers, .* disagree about /)));

// ---- 2.3 of the fifth review, the requests of one side (the lead's mutants, 21 December): a request of headers that fails takes nothing
// away from the request of authors after it, so another author of H−2 is still compared
for (const first of [true, false]) {
  test(`r5 2.3 another author of H−2 and HTTP 502 for every request of headers, the server with it ${first ? 'first' : 'second'}: both programs refuse, and no reserve is asked`, async () => {
    const H = PLAIN.tip - 30, A = { by: MF, bad_authors: { [H - 2]: 99999 }, fail_headers: 502 }, B = { by: GS }, C = { by: MF };
    for (const who of ['JS', 'Python']) {
      const rpc = await fakeRpc({ ...PLAIN, servers: first ? [A, B, C] : [B, A, C] });
      try {
        const r = who === 'JS' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, fixed: true });
        assert.match(r.error ?? '', /disagree/, `${who}: ${JSON.stringify(r).slice(0, 300)}`);
        assert.equal(await rpc.hits(2), 0, `${who}: the reserve was asked`);
      } finally { rpc.stop(); }
    }
  });
}

// ---- 2.8 of the fifth review (Codex, 21 December): each question of the watch has its own misses, replacements and reason, and a wait
// before a second try or for the limit of calls a second ends when its question is called off
/** the clock of this computer set to the chain of rpc, a second after its newest block, so that the newest blocks are new; gives it back */
const chainClock = async (rpc) => { const real = Date.now, t0 = await rpc.time(), z = performance.now(); Date.now = () => Math.floor((t0 + 1) * 1000 + performance.now() - z); return () => { Date.now = real; }; };
test('r5 2.8 two questions of the watch in a row fail on one server, then it answers again: each failure names the server, and the next question has two tries again', () =>
  scene({ ...PLAIN, servers: [{ by: MF }, { by: GS }] }, async (rpc) => {
    const { findPauses, roundNow, NETWORKS } = await import('../chain.js'); rpc.use(NETWORKS);
    const r = await findPauses('mainnet', 109), real = globalThis.fetch, A = rpc.urls[0], host = new URL(A).host, back = await chainClock(rpc); let fails = Infinity;
    globalThis.fetch = (url, o) => (String(url) === A && fails-- > 0 ? Promise.resolve(new Response('{}', { status: 502 })) : real(url, o));
    try {
      for (const k of [1, 2]) await assert.rejects(roundNow(r), (e) => e.message.includes(`${host} answers HTTP 502`), `question ${k} does not name ${host}`);
      fails = 1; const got = await roundNow(r);                       // it fails once more, then answers: the second try of this question
      assert.ok(got && got.low > 0 && got.high >= got.low, `the third question: ${JSON.stringify(got)}`);
    } finally { globalThis.fetch = real; back(); }
  }));
test('r5 2.8 a question that waits before its second try, or for its limit of calls a second, ends at once when it is called off, even if the clock of its waits stands still', () =>
  scene({ ...PLAIN, servers: [{ by: MF }, { by: GS }] }, async (rpc) => {
    const { findPauses, roundNow, setWait, NETWORKS } = await import('../chain.js'); rpc.use(NETWORKS);
    const r = await findPauses('mainnet', 109), real = globalThis.fetch, A = rpc.urls[0], back = await chainClock(rpc); let fails = 1;
    globalThis.fetch = (url, o) => (String(url) === A && fails-- > 0 ? Promise.resolve(new Response('{}', { status: 502 })) : real(url, o));
    setWait(() => new Promise(() => {}));                           // a clock of waits that stands still, as the one of a sound the browser stopped
    const ends = (q) => Promise.race([q.then(() => 'answered', (e) => e.name), new Promise((ok) => setTimeout(() => ok('still waiting'), 3000))]);
    try {
      let stop = new AbortController(), q = roundNow(r, { signal: stop.signal });
      await new Promise((ok) => setTimeout(ok, 300)); stop.abort();   // A has failed once, and the question waits before it asks A again
      assert.equal(await ends(q), 'AbortError', 'the wait before the second try');
      for (const s of r.chain.pool) s.rate = 1;                      // one call a second: the servers were asked just now, so a new question waits
      stop = new AbortController(); q = roundNow(r, { signal: stop.signal });
      await new Promise((ok) => setTimeout(ok, 300)); stop.abort();
      assert.equal(await ends(q), 'AbortError', 'the wait for the limit of calls a second');
    } finally { setWait(null); globalThis.fetch = real; back(); for (const s of r.chain.pool) s.rate = 1000; }
  }));
test('r5 2.8 a new reading of the watch that waits before it reads the blocks again ends at once when it is called off, even if the clock of its waits stands still', () =>
  // block H + 15 is the new block H once the chain is 15 blocks on: the first server gives no round for it in its first answer about it
  scene({ ...PLAIN, servers: [{ by: MF, flaky_slots: { [PLAIN.tip - 15]: 1 } }, { by: GS }] }, async (rpc) => {
    const { findPauses, readAgain, setWait, NETWORKS } = await import('../chain.js'); rpc.use(NETWORKS);
    const r = await findPauses('mainnet', 109), real = globalThis.fetch, A = rpc.urls[0], H = '0x' + (PLAIN.tip - 15).toString(16); let short = false;
    globalThis.fetch = async (url, o) => { const res = await real(url, o); if (String(url) === A && String(o?.body).includes(H)) short = true; return res; };
    await rpc.settip(PLAIN.tip + 15); setWait(() => new Promise(() => {}));
    try {
      const stop = new AbortController(), q = readAgain(r, 10, { signal: stop.signal });
      for (let i = 0; i < 100 && !short; i++) await new Promise((ok) => setTimeout(ok, 50));
      assert.ok(short, 'the first server was not asked about the new block H'); await new Promise((ok) => setTimeout(ok, 300)); stop.abort();
      assert.equal(await Promise.race([q.then(() => 'answered', (e) => e.name), new Promise((ok) => setTimeout(() => ok('still waiting'), 3000))]), 'AbortError');
    } finally { setWait(null); globalThis.fetch = real; }
  }));

// ---- 2.10 of the fifth review (Codex, 21 December): code that does not change, held by tests with mutants instead of a red run
test('r5 2.10 an answer whose Content-Length is over 4 MB: its body is not read, and each such request is called off', async () => {
  // a fetch of its own, so that no server and no race of seconds is in it (the third remainder of the fourth review)
  const { Chain, NETWORKS } = await import('../chain.js'), real = globalThis.fetch, before = { ...NETWORKS.mainnet }, signals = []; let pulled = 0;
  Object.assign(NETWORKS.mainnet, { rpc: ['http://127.0.0.1:9/a', 'http://127.0.0.1:9/b'], by: ['A', 'B'], rate: 1000 });
  globalThis.fetch = async (url, o) => {
    signals.push(o?.signal);
    return new Response(new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(1000)); } }, { highWaterMark: 0 }), { headers: { 'content-length': '5000000' } });
  };
  try {
    await assert.rejects(new Chain('mainnet').height(), /gives an answer of more than 4000000 bytes/);
    for (let i = 0; i < 60 && signals.length < 4; i++) await new Promise((ok) => setTimeout(ok, 50));   // the other server's second try too
    assert.equal(pulled, 0, 'the body was read'); assert.ok(signals.length >= 4 && signals.every((x) => x?.aborted), `${signals.filter((x) => !x?.aborted).length} requests left open`);
  } finally { globalThis.fetch = real; Object.assign(NETWORKS.mainnet, before); }
});
