// node --test        The reading of the chain against the pretend RPC of fakerpc.py, in both programs: findPauses of chain.js and
// find_pauses of pauses.py. Every answer is checked against the true chain, and the two programs have to give the same one.
// Each case is a finding of the review of c98b498 (numbers) or of its second review (letters). Needs python3.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeRpc, listOf, PLAIN } from './dom.mjs';

const MF = 'Foundation', GS = 'other', SECONDS = 90, FIND_PY = fileURLToPath(new URL('./find.py', import.meta.url));
const python = (q) => new Promise((ok) => execFile('python3', ['-I', FIND_PY, JSON.stringify(q)], { timeout: SECONDS * 1000, maxBuffer: 1 << 26 }, (err, out, errText) => {
  if (err?.killed) return ok({ hang: true });
  try { ok(JSON.parse(out.trim().split('\n').at(-1))); } catch { ok({ error: 'pauses.py stopped: ' + String(errText).trim().split('\n').at(-1) }); }
}));
/** findPauses in a thread of its own, so that a search that never ends can be stopped: its answer, { error } or { hang: true } */
async function js(rpc, id, { rate = 1000, twice = false, fixed = false, back = 0 } = {}) {
  const w = new Worker(new URL('./find.mjs', import.meta.url), { workerData: { net: 'mainnet', id, twice, fixed, back, conf: { rpc: rpc.urls, by: rpc.by, rate } } });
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

test('З a wrong round for the block 900 back: from one server it is not used, from both it is refused', () =>
  scene({ ...PLAIN, servers: [{ by: MF, slots: 900 }, { by: GS, slots: null, bad_slots: { 131404110: 131565969 } }] }, async (rpc) => {
    const out = await run(rpc, 109); for (const [who, r] of Object.entries(out)) assert.ok(Math.abs(r.pace - 0.3) < 0.003, `${who}: pace ${r.pace}`); await holds(rpc, 109, out);
  }).then(() => scene({ ...PLAIN, servers: [{ by: MF, bad_slots: { 131404110: 131565969 } }, { by: GS, bad_slots: { 131404110: 131565969 } }] },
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
    const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, fixed: true }), pairs = listOf(cli.out ?? '')?.split(' ') ?? [];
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

// ---- 2.2 of the sixth review (Codex, 21 December): what a server says of its newest block, its time and its round, has to be what both
// servers give for that block by its number. In AFTER a server 30 blocks behind gives the time of its newest block 609 s late, only where
// it is asked for "latest": by those two times the newest blocks are 0 s apart, and counted from its block the pause 131567533-131568639,
// which ended 351 rounds before the newest block, would still look ahead.
{
  const AFTER = { ...PLAIN, tip: 131406000, offsets: [[0, 160990], [131405971, 162990]] }, TWICE = /gives block \d+ with two different times or rounds/;
  const BEFORE = /The rounds that the RPC gave for block \d+ before and for block \d+ now cannot both be right/;
  const noOver = async (rpc) => { const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, fixed: true }); assert.doesNotMatch(cli.out, /131567533-131568639/, cli.out); };
  test('r6 2.2 a server 30 blocks behind whose answer for "latest" says a time 609 s later: both programs refuse, and the command line holds no pause that is over', () =>
    scene({ ...AFTER, servers: [{ by: MF, lag: 30, latest_shift: 609 }, { by: GS }, { by: MF }] }, async (rpc) => { await refuse(rpc, 109, await run(rpc, 109, true), TWICE); await noOver(rpc); }));
  for (const first of [true, false]) {
    const odd = { by: MF, latest_slot: 1 }, good = { by: GS };
    test(`r6 2.2 two servers at one newest block, one of them a round further where it is asked for "latest"${first ? '' : ', in the other order'}: both programs refuse`, () =>
      scene({ ...PLAIN, servers: first ? [odd, good] : [good, odd] }, async (rpc) => refuse(rpc, 109, await run(rpc, 109, true), /disagree about the rounds of their newest blocks/)));
  }
  // 300 s earlier: the second question finds the same mismatch; 1000 rounds lower: the second question finds a round lower than before
  for (const [seconds, rounds, why] of [[300, 0, TWICE], [0, 1000, BEFORE]]) {
    test(`r6 2.2 both servers give their newest block ${seconds ? `${seconds} s earlier` : `${rounds} rounds lower`} where it is asked for by its number: both programs refuse`, () =>
      scene({ ...AFTER, servers: [{ by: MF, stale_by_number: [seconds, rounds] }, { by: GS, stale_by_number: [seconds, rounds] }] }, async (rpc) => refuse(rpc, 109, await run(rpc, 109, true), why)));
  }
  test('r6 2.2 a higher newest block with fewer rounds more than blocks more: both programs refuse', () =>
    scene({ ...PLAIN, tip: 131406000, servers: [{ by: MF, lag: 10 }, { by: GS, latest_slot: -10 }] }, async (rpc) => refuse(rpc, 109, await run(rpc, 109, true), /disagree about the rounds of their newest blocks/)));
  test('r6 2.2 the newest block proposed again between the two questions, both servers alike: each program asks again, once, and takes it', async () => {
    // each program on servers of its own: the older version goes to the first answers for "latest", whoever asks
    for (const who of ['js', 'py']) await scene({ ...PLAIN, servers: [{ by: MF, old_latest: 1 }, { by: GS, old_latest: 1 }] }, async (rpc) => {
      const r = who === 'js' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, fixed: true });
      assert.ok(!r.error, `${who}: ${r.error}`); assert.equal(r.tip, await rpc.round(PLAIN.tip), `${who}: the newest round`);
    });
  });
  test('r6 2.2 the newest block by its number a round higher, then as it was before: each program refuses the lower round, and takes none', async () => {
    // the first question by number gives a newer version, which does not fit the record for "latest"; the second gives the older one,
    // which fits it: its round is lower than one both servers gave before. Each program on servers of its own, as above.
    for (const who of ['js', 'py']) await scene({ ...PLAIN, servers: [{ by: MF, new_by_number: 1 }, { by: GS, new_by_number: 1 }] }, async (rpc) => {
      const r = who === 'js' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, fixed: true });
      assert.ok(!r.hang, `${who}: the search did not end`); assert.ok(r.error, `${who} gave an answer instead of refusing`); assert.match(r.error, BEFORE, `${who}: ${r.error}`);
    });
  });
  test('r6 2.2 the chain 3 blocks higher at the second question, with 1 round more: each program refuses, though block H, 2000 rounds lower, allows it', async () => {
    // AFTER has 2000 rounds without blocks between block H and the newest block, so the rounds from block H allow 3 blocks with 1 round;
    // the rounds the servers gave before, at the first question, do not. Each program on servers of its own: the chain grows once.
    for (const who of ['js', 'py']) await scene({ ...AFTER, servers: [{ by: MF, old_latest: 1, climb: [3, 1] }, { by: GS, old_latest: 1, climb: [3, 1] }] }, async (rpc) => {
      const r = who === 'js' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, fixed: true });
      assert.ok(!r.hang, `${who}: the search did not end`); assert.ok(r.error, `${who} gave an answer instead of refusing`); assert.match(r.error, BEFORE, `${who}: ${r.error}`);
    });
  });
  test('r6 2.2 a server gives its place while the newest block is read by its number, then the chain is 3 blocks higher with 1 round more: each program refuses, by what the old pair gave', async () => {
    // A fails twice where block 131406000 is asked for by its number, and C takes its place. What the pair gave before, A too, still holds
    // at the second question, which the new pair answers. Each program on servers of its own: the chain grows once.
    const servers = [{ by: MF, fail_block: { 131406000: 2 }, climb: [3, 1] }, { by: GS, climb: [3, 1] }, { by: MF, climb: [3, 1] }];
    for (const who of ['js', 'py']) await scene({ ...AFTER, servers }, async (rpc) => {
      const r = who === 'js' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, fixed: true });
      assert.ok(!r.hang, `${who}: the search did not end`); assert.ok(r.error, `${who} gave an answer instead of refusing`); assert.match(r.error, BEFORE, `${who}: ${r.error}`);
      assert.ok((await rpc.hits(2)) > 0, `${who}: C never took the place of A`);
    });
  });
  test('r6 2.2 a server 10 blocks behind whose newest block is proposed again between the two questions: each program asks again and takes it, though the other server gave a higher round for a higher block', async () => {
    for (const who of ['js', 'py']) await scene({ ...PLAIN, tip: 131406000, servers: [{ by: MF, lag: 10, old_latest: 1 }, { by: GS }] }, async (rpc) => {
      const r = who === 'js' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, fixed: true });
      assert.ok(!r.error, `${who}: ${r.error}`); assert.equal(r.tip, await rpc.round(131406000 - 10), `${who}: the newest round`);
    });
  });
}
// 2.9 of the sixth review: the two limits of height() one at a time, given to it straight, in both orders (Python: test_pauses.py)
test('r6 2.9 the limits of height(): newest blocks 60 blocks and 5 s apart are taken, 61 blocks or 6 s make the lower server give its place', async () => {
  const { Chain } = await import('../chain.js'), T = 1797600000, hx = (n) => '0x' + n.toString(16);
  for (const [blocks, seconds, taken] of [[60, 5, true], [61, 5, false], [60, 6, false]]) for (const lowFirst of [true, false]) {
    const c = new Chain('mainnet'), [A, B] = c.pair, low = { b: 1000, t: T, slot: 5000 }, high = { b: 1000 + blocks, t: T + seconds, slot: 5000 + blocks };
    const told = new Map([[A, lowFirst ? low : high], [B, lowFirst ? high : low]]), what = `${blocks} blocks and ${seconds} s apart, ${lowFirst ? 'the lower first' : 'the higher first'}`;
    c.one = async (i, calls, read) => { const r = told.get(c.pair[i]) ?? high; return read(Object.assign([{ number: hx(r.b), timestamp: hx(r.t), slotNumber: hx(r.slot) }], { sent: { at: 0, mono: 0 } })); };
    c.blocks = async (from) => { const r = from === low.b ? low : high; return [{ ...r, author: 1 }]; };
    const got = await c.height(), lower = lowFirst ? A : B;
    if (taken) { assert.equal(got.latest, low.b, what); assert.equal(c.out.size, 0, what); }
    else { assert.ok(c.out.has(lower), `${what}: the lower server stayed`); assert.equal(got.latest, high.b, what); }
  }
});
// 2.11 of the sixth review, remainder 7: the check of the dates in height() is what refuses here, before the set is read
test('r6 2.11 a validator not in the set, and both servers give times from before 2017: both programs refuse the date, not the validator', () =>
  scene({ ...PLAIN, servers: [{ by: MF, time_shift: -300000000 }, { by: GS, time_shift: -300000000 }] }, async (rpc) =>
    refuse(rpc, 999, await run(rpc, 999), /time of block \d+ that cannot be right/)));

// ---- 2.4 of the sixth review (Codex, 21 December): one call of an answer that gives an error, or no result, takes nothing from the other
// calls of that answer. A server gives a round of block H-2 that differs from the other's, and in the same answer an error, or no result,
// for block H: what both gave is compared first, so the two are refused, and no reserve is asked.
for (const kind of ['error', 'null']) for (const first of [true, false]) {
  const bad = { by: MF, bad_slots: { [PLAIN.tip - 32]: PLAIN.tip - 32 + 160991 }, error_items: { [PLAIN.tip - 30]: kind } }, good = { by: GS };
  test(`r6 2.4 a round of H-2 that differs, and ${kind === 'error' ? 'an error' : 'no result'} for H in the same answer${first ? '' : ', in the other order'}: both programs refuse, and no reserve is asked`, () =>
    scene({ ...PLAIN, servers: [...(first ? [bad, good] : [good, bad]), { by: MF }] }, async (rpc) => {
      await refuse(rpc, 109, await run(rpc, 109, true), /disagree about blocks/); assert.equal(await rpc.hits(2), 0, 'a reserve was asked');
    }));
}
// and an error or no result for block H, with nothing else wrong, is a miss, not a difference: the server has its second try, then gives
// its place, as a public server behind a balancer whose node lags may answer
for (const kind of ['error', 'null']) {
  test(`r6 2.4 ${kind === 'error' ? 'an error' : 'no result'} for block H alone, in every answer of one server: it has its second try, then gives its place, and the answer is right`, () =>
    scene({ ...PLAIN, servers: [{ by: MF, error_items: { [PLAIN.tip - 30]: kind } }, { by: GS }, { by: MF }] }, async (rpc) => {
      await holds(rpc, 109, await run(rpc, 109, true)); assert.ok((await rpc.hits(2)) > 0, 'the reserve was not asked');
    }));
}
// 2.9 of the sixth review: a server that came back short is counted by itself, not by its place. A always leaves out the round of H-1, B
// is right, and C, which takes the place of A, leaves it out the first time only: C has its two tries. Each program on servers of its own,
// so that the first answer of C goes to the program that is tested.
test('r6 2.9 the misses of a server are its own: the server that takes the place of one that missed twice has its own two tries', async () => {
  for (const who of ['js', 'py']) await scene({ ...PLAIN, servers: [{ by: MF, flaky_slots: { [PLAIN.tip - 31]: 1000 } }, { by: GS }, { by: MF, flaky_slots: { [PLAIN.tip - 31]: 1 } }] }, async (rpc) => {
    const r = who === 'js' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, fixed: true });
    await truthful(rpc, 109, r, who); assert.ok((await rpc.hits(2)) > 0, `${who}: C was not asked`);
  });
});

// ---- 2.5 of the sixth review (Codex, 21 December), the command line: the countdown goes on from the moment the earlier question for the
// newest block went out, not from when its answer came; the times of the day go from the newest block both servers had, for the round at
// which the countdown ends; the first line keeps the real time of block H. The page: page.test.mjs.
const HM = (t) => new Date(t * 1000).toISOString().slice(11, 16);
test('r6 2.5 one server keeps its answer for the newest block 12 s: the command line holds no pause that began meanwhile', () =>
  scene({ ...PLAIN, tip: 131406515, servers: [{ by: MF, hold_latest: 12 }, { by: GS }] }, async (rpc) => {
    const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, fixed: true });
    assert.ok(listOf(cli.out ?? ''), JSON.stringify(cli)); assert.doesNotMatch(listOf(cli.out), /131567533-131568639/, cli.out);
    assert.match(cli.out, /  131567533-131568639  may have begun\n/, cli.out);         // in the list as one that may have begun, as in the table of the page
  }));
test('r6 2.5 the last 30 blocks each 4 s later than the one before: the command line counts the times of the day from the newest block', () => {
  const late = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [131406471 + i, 4 * (i + 1)]));
  return scene({ ...PLAIN, tip: 131406500, servers: [{ by: MF, bad_times: late }, { by: GS, bad_times: late }] }, async (rpc) => {
    const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, fixed: true }), out = cli.out ?? JSON.stringify(cli);
    const tipTime = (await rpc.time()) + 120, tip = await rpc.round(131406500), [, at, from] = out.match(/^ {2}(\d\d:\d\d) UTC .* (\d+)-\d+$/m) ?? [];
    assert.equal(at, HM(tipTime + (Number(from) + 4 - tip) * 0.3), out);
    assert.match(out, new RegExp(`block 131406470 in round \\d+ at ${HM(tipTime - 120 - 9)} UTC`), out);      // block H, at its own time
  });
});

test('r6 2.5 one server answers its first question with HTTP 500 and the second a second later: each program counts from the question to the other one, the earlier', async () => {
  for (const who of ['js', 'py']) await scene({ ...PLAIN, servers: [{ by: MF, fail_first: 1 }, { by: GS }] }, async (rpc) => {
    const r = who === 'js' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, fixed: true });
    assert.ok(!r.error && r.inSet, `${who}: ${r.error}`);
    const [b0] = await rpc.times(1), [, a1] = await rpc.times(0);           // the first question to the other server, the second to the one that failed
    assert.ok(a1[3] - b0[3] > 0.9, `${who}: the second question went out ${a1[3] - b0[3]} s after the other one`);
    assert.ok(r.seenAt <= b0[3] + 0.05 && r.seenAt > b0[3] - 1, `${who}: counted from ${r.seenAt}, the other server was asked at ${b0[3]}, the one that failed again at ${a1[3]}`);
  });
});
test('r6 2.5 the edge of a minute on the command line: the time of a pause is that of its first round + 4, where the countdown ends', async () => {
  let r; await scene(PLAIN, async (rpc) => { r = await js(rpc, 109, { fixed: true }); });
  const q = r.pauses.find((x) => (x.to - x.from) * r.pace >= 240 && (x.from - r.tip) * r.pace > 120), x = r.tipTime + (q.from + 4 - r.tip) * r.pace;
  const d = Math.ceil(60 - (x % 60)), want = HM(x + d);
  assert.notEqual(want, HM(x + d - 4 * r.pace), 'the test does not stand at the edge of a minute');
  await scene({ ...PLAIN, servers: [{ by: MF, time_shift: d }, { by: GS, time_shift: d }] }, async (rpc) => {
    const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, fixed: true }), out = cli.out ?? JSON.stringify(cli);
    assert.match(out, new RegExp(`^ {2}${want} UTC .* ${q.from}-${q.to}$`, 'm'), out);
  });
});

// 2.9 of the sixth review: the limit of the command line, from what it prints, against what it says of itself; the README has the same
// number (schedule.test.mjs takes it from the code)
test('r6 2.9 the command line lists the first 12 pauses ahead and says so; the command holds no more, in the order of time, and its note says so (2.11, 11); the README says that number', () =>
  scene(PLAIN, async (rpc) => {
    const cli = await python({ net: 'mainnet', cli: ['109', 'mainnet', '180'], rpc: rpc.urls, by: rpc.by, fixed: true }), out = cli.out ?? JSON.stringify(cli);
    const printed = out.split('\n').filter((l) => /^ {2}\d\d:\d\d UTC /.test(l)), [, said] = out.match(/ahead by the forecast, the first (\d+):/) ?? [];
    assert.ok(said, `the command line does not say how many it lists: ${out}`); assert.equal(printed.length, Number(said), out);
    const pairs = (listOf(out)?.split(' ') ?? []).map((x) => Number(x.split('-')[0]));
    assert.ok(pairs.length > 0 && pairs.length <= Number(said), out); assert.deepEqual(pairs, [...pairs].sort((a, b) => a - b), 'the command in the order of time');
    // remainder 11: a pause of the list that the command leaves out, and one beyond the list that it holds; its note then says the limit
    const listed = printed.map((l) => Number(l.match(/ (\d+)-\d+$/)[1])), { NEED, TAKES } = await import('../chain.js');
    assert.ok(listed.some((x) => !pairs.includes(x)) && pairs.some((x) => !listed.includes(x)), `the case of remainder 11 is not there: ${out}`);
    const note = `The command holds only pauses whose first round is still ahead by the forecast and that hold ${TAKES} rounds or more, as wait-for-pause.sh needs with NEED=${NEED}. The script checks them again by the log of the node. Among the pauses of 180 s and longer, it holds the first ${said} such pauses in the order of time.`;
    assert.ok(out.split('\n').includes(note), `the command line does not print "${note}": ${out}`);
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    for (const x of [`It lists the first ${said} pauses ahead`, `the first ${said} in the order of time`]) assert.ok(readme.includes(x), `README.md lacks "${x}"`);
  }));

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
  assert.equal(get(/^FORM='.* NEED=(\d+) /m), NEED, 'the NEED in the example of the script');
  assert.equal(Math.ceil((NEED * 1000) / fast) + clear + Math.floor((ahead + fast) / fast) + handoff, TAKES);
  assert.equal(TAKES, 657); assert.equal(Number(execFileSync('python3', ['-I', '-c', 'import sys; sys.path.insert(0, sys.argv[1]); import pauses; print(pauses.TAKES)', fileURLToPath(new URL('..', import.meta.url))], { encoding: 'utf8' })), 657);
});
test('r4 2.9 rounds without a block after H: both programs count from the round of the newest block, and the command line drops what is over', () =>
  scene({ ...PLAIN, tip: 131406000, offsets: [[0, 160990], [131405971, 162990]] }, async (rpc) => {
    const out = await run(rpc, 109), tip = await rpc.round(131406000);
    for (const [who, r] of Object.entries(out)) { assert.ok(!r.error, `${who}: ${r.error}`); assert.equal(r.tip, tip, `${who}: the newest round`); }
    const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by }), pairs = listOf(cli.out ?? '')?.split(' ') ?? [];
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

// ---- 2.8 of the fifth review (Codex, 21 December): a wait before a second try, or for the limit of calls a second, ends as soon as its
// reading is called off. Called off 300 ms into a wait of a second, a reading that waited its time out would end 700 ms later.
const ends = (q) => Promise.race([q.then(() => 'answered', (e) => e.name), new Promise((ok) => setTimeout(() => ok('still waiting'), 300))]);
test('r5 2.8 a reading that waits before its second try, or for its limit of calls a second, ends at once when it is called off', () =>
  scene({ ...PLAIN, servers: [{ by: MF }, { by: GS }] }, async (rpc) => {
    const { findPauses, NETWORKS } = await import('../chain.js'); rpc.use(NETWORKS);
    const real = globalThis.fetch, A = rpc.urls[0]; let fails = 1;
    globalThis.fetch = (url, o) => (String(url) === A && fails-- > 0 ? Promise.resolve(new Response('{}', { status: 502 })) : real(url, o));
    try {
      let stop = new AbortController(), q = findPauses('mainnet', 109, () => {}, { signal: stop.signal });
      await new Promise((ok) => setTimeout(ok, 300)); stop.abort();   // A has failed once, and the reading waits a second before it asks A again
      assert.equal(await ends(q), 'AbortError', 'the wait before the second try');
      NETWORKS.mainnet.rate = 1;                                       // one call a second: the servers were asked just now, so the reading waits
      stop = new AbortController(); q = findPauses('mainnet', 109, () => {}, { signal: stop.signal });
      await new Promise((ok) => setTimeout(ok, 300)); stop.abort();
      assert.equal(await ends(q), 'AbortError', 'the wait for the limit of calls a second');
    } finally { globalThis.fetch = real; NETWORKS.mainnet.rate = 1000; }
  }));
test('r5 2.8 a reading that waits before it reads the blocks again ends at once when it is called off', () =>
  // the first server gives no round for block H in its first answer about it: the blocks of H-9..H are read again after a second
  scene({ ...PLAIN, servers: [{ by: MF, flaky_slots: { [PLAIN.tip - 30]: 1 } }, { by: GS }] }, async (rpc) => {
    const { findPauses, NETWORKS } = await import('../chain.js'), random = Math.random; rpc.use(NETWORKS);
    const real = globalThis.fetch, A = rpc.urls[0], H = `"params":["0x${(PLAIN.tip - 30).toString(16)}",false]`; let short = false;
    globalThis.fetch = async (url, o) => { const res = await real(url, o); if (String(url) === A && String(o?.body).includes(H)) short = true; return res; };
    try {
      Math.random = () => 0.999999; const stop = new AbortController(), q = findPauses('mainnet', 109, () => {}, { signal: stop.signal }); Math.random = random;
      for (let i = 0; i < 100 && !short; i++) await new Promise((ok) => setTimeout(ok, 50));
      assert.ok(short, 'the first server was not asked about block H'); await new Promise((ok) => setTimeout(ok, 300)); stop.abort();
      assert.equal(await ends(q), 'AbortError');
    } finally { Math.random = random; globalThis.fetch = real; }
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

// ---- 2.3 of the seventh review (Codex, 21 December): a second reading of the newest block lost what was told before it. Every newest block
// and every header of it read by its number stays for the whole reading (told), also from a request that came back short and from a server
// that gave its place; the newest block is never below block H; the pair that reads it by its number is the one that told its newest
// blocks, and that read comes last. The cases of the review, with its numbers: A (reset), B (partialboth), C (late.mjs, case 0), and the
// two smaller ones, lag:61 and fail_block with new_by_number. The servers count their answers, so each program, and the command line, has
// servers of its own.
{
  const AFTER = { ...PLAIN, tip: 131406000, offsets: [[0, 160990], [131405971, 162990]] }, OVER = '131567533-131568639';
  const BEFORE = /The rounds that the RPC gave for block \d+ before and for block \d+ now cannot both be right/;
  const each = async (scenario, f) => {                            // each program on servers of its own, the pair fixed
    for (const who of ['js', 'py']) await scene(scenario, async (rpc) => f(who, rpc, who === 'js' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, fixed: true })));
  };
  const refused = (scenario, why) => each(scenario, async (who, rpc, r) => {
    assert.ok(!r.hang, `${who}: the search did not end`); assert.ok(r.error, `${who} gave an answer instead of refusing`); assert.match(r.error, why, `${who}: ${r.error}`);
  });
  const fresh = async (scenario) => {                              // the newest round of the chain, and the command line holds no pause that is over
    await each(scenario, async (who, rpc, r) => { assert.ok(!r.error, `${who}: ${r.error}`); assert.equal(r.tip, await rpc.round(131406000), `${who}: the newest round`); });
    await scene(scenario, async (rpc) => {
      const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, fixed: true }), pairs = listOf(cli.out ?? '')?.split(' ') ?? [];
      assert.ok(pairs.length > 0, JSON.stringify(cli)); assert.ok(!pairs.includes(OVER), `the command holds ${OVER}, which ended before the newest block`);
      assert.equal(pairs[0], '131576549-131577465', cli.out);
    });
  };
  test('r7 2.3 A: both servers say a newer block, then step back below block H: both programs refuse', () =>
    refused({ ...PLAIN, tip: 131406001, offsets: [[0, 160990], [131405972, 162990]], servers: [{ by: MF, old_latest: 1, retreat: [1, 31] }, { by: GS, old_latest: 1, retreat: [1, 31] }] },
      /The newest block that the RPC gives, 131405970, is older than block 131405971/));
  test('r7 2.3 B: the newest block by its number 2000 rounds higher than "latest" said, in an answer short of an author, then as "latest" said: both programs refuse', () =>
    refused({ ...AFTER, servers: [{ by: MF, latest_slot: -2000, by_number_slots: { 131406000: [0, -2000] }, author_errors: { 131406000: 1 } }, { by: GS, latest_slot: -2000, by_number_slots: { 131406000: [0, -2000] } }] }, BEFORE));
  test('r7 2.3 C: a server of a pair 30 blocks behind gives its place at block H: the newest block is read again with the new pair, ahead', () =>
    fresh({ ...AFTER, servers: [{ by: MF, lag: 30, fail_block: { 131405940: 2 } }, { by: GS, lag: 30 }, { by: MF }, { by: 'other 2' }] }));
  test('r7 2.3 C, later: a server of a pair 30 blocks behind gives its place while the length of a round is read: the newest block is read by the pair that the reading ends with', () =>
    fresh({ ...AFTER, servers: [{ by: MF, lag: 30, fail_block: { 131405040: 2 } }, { by: GS, lag: 30 }, { by: MF }, { by: 'other 2' }] }));
  test('r7 2.3 lag:61: a server 61 blocks behind gives its place, and the other gave its newest block 100 rounds higher at the first question than at the second: both programs refuse', () =>
    refused({ ...AFTER, servers: [{ by: MF, lag: 61 }, { by: GS, first_latest: [1, 100] }, { by: MF }] }, BEFORE));
  test('r7 2.3 lag:61, at once: a server 61 blocks behind gives its newest block more rounds than the other gives its own, then gives its place: both programs refuse, and name those two', () =>
    each({ ...PLAIN, tip: 131406000, servers: [{ by: MF, lag: 61, latest_slot: 100 }, { by: GS }, { by: MF }] }, async (who, rpc, r) => {
      assert.ok(!r.hang, `${who}: the search did not end`); assert.ok(r.error, `${who} gave an answer instead of refusing`);
      assert.match(r.error, /disagree about the rounds of their newest blocks/, `${who}: ${r.error}`);
      const [a, b, c] = rpc.urls.map((u) => new URL(u).host);
      assert.ok(r.error.includes(a) && r.error.includes(b) && !r.error.includes(c), `${who} names other servers: ${r.error}`);
    }));
  // which answer came first goes by the clock that does not jump. Both servers give their newest block 100 rounds higher at the first
  // question, then the round that it has by its number and at the second question. The clock of the computer goes an hour back once the
  // first question is answered: by that clock the lower rounds would come first, and nothing would be wrong
  test('r7 2.3 the clock of the computer an hour back during the reading: a round given first and higher than one given later still makes both programs refuse', async () => {
    for (const who of ['js', 'py']) await scene({ ...AFTER, servers: [{ by: MF, first_latest: [1, 100] }, { by: GS, first_latest: [1, 100] }] }, async (rpc) => {
      const r = who === 'js' ? await js(rpc, 109, { fixed: true, back: 3600 }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, fixed: true, back: 3600 });
      assert.ok(!r.hang, `${who}: the search did not end`); assert.ok(r.error, `${who} gave an answer instead of refusing`); assert.match(r.error, BEFORE, `${who}: ${r.error}`);
    });
  });
  test('r7 2.3 fail_block and new_by_number: one server answers HTTP 500 for the newest block, the other gives it a round higher, then both the round lower: both programs refuse', () =>
    refused({ ...AFTER, servers: [{ by: MF, fail_block: { 131406000: 1 } }, { by: GS, new_by_number: 1 }] }, BEFORE));
  // the rules of unfit() on small examples: which of two answers came first goes by question and answer (sent, came), not by the order of
  // the list; answers whose times overlap or touch were told at once (test_pauses.py has the same)
  test('r7 2.3 unfit() on small examples: an answer is before another only when it came before the other was asked; times that overlap or touch are at once', async () => {
    const { unfit } = await import('../chain.js');
    const o = (b, slot, sent, came, s = 'A') => ({ b, slot, t: 0, s, sent: { at: 0, mono: sent }, came: { at: 0, mono: came } });
    const said = (told) => { const x = unfit(told); return x && [x[0].slot, x[1].slot, x[2]]; };
    assert.equal(said([o(10, 100, 0, 1), o(10, 100, 0, 1, 'B')]), null, 'one block, one round, at once');
    assert.deepEqual(said([o(10, 100, 0, 1), o(10, 101, 0, 1, 'B')]), [100, 101, true], 'one block, two rounds, at once');
    assert.equal(said([o(10, 100, 0, 1), o(10, 101, 2, 3)]), null, 'a round higher later: proposed again');
    assert.equal(said([o(10, 101, 2, 3), o(10, 100, 0, 1)]), null, 'the same, the later one first in the list');
    assert.deepEqual(said([o(10, 101, 0, 1), o(10, 100, 2, 3)]), [101, 100, false], 'a round lower later');
    assert.deepEqual(said([o(10, 100, 2, 3), o(10, 101, 0, 1)]), [101, 100, false], 'the same, the later one first in the list');
    assert.deepEqual(said([o(10, 101, 0, 2), o(10, 100, 2, 3)]), [101, 100, true], 'an answer that came as the other was asked: at once');
    assert.deepEqual(said([o(10, 100, 0, 1), o(20, 109, 2, 3)]), [100, 109, false], '10 blocks more with 9 rounds more');
    assert.deepEqual(said([o(20, 119, 0, 1), o(10, 110, 2, 3)]), [119, 110, false], 'a step back of 10 blocks with 9 rounds');
    assert.equal(said([o(20, 120, 0, 1), o(10, 110, 2, 3)]), null, 'a step back of 10 blocks with 10 rounds');
  });
  // 1.2 of the seventh review: in C421 ten blocks had exactly ten rounds, so a rule for the higher block with the wrong sign passed it. With 11
  // rounds for 10 blocks such a rule refuses, and the right one takes it
  test('r7 1.2 a server 10 blocks behind whose newest block is proposed again, the other 11 rounds ahead for 10 blocks: both programs take it', () =>
    each({ ...PLAIN, tip: 131406000, offsets: [[0, 160990], [131405991, 160991]], servers: [{ by: MF, lag: 10, old_latest: 1 }, { by: GS }] }, async (who, rpc, r) => {
      assert.ok(!r.error, `${who}: ${r.error}`); assert.equal(r.tip, await rpc.round(131405990), `${who}: the newest round`);
    }));
}

// ---- 2.2 and 2.4 of the seventh review (Codex, 21 December): every newest round told in a reading counts, each in its own direction. The
// early bound, from the highest of them, takes pauses out of the list and the command; the late bound, from the newest block that both
// servers gave by its number, runs the countdown. The command line here, the page in page.test.mjs
{
  const AFTER = { ...PLAIN, tip: 131406000, offsets: [[0, 160990], [131405971, 162990]] }, OVER = '131567533-131568639';
  const cli = async (rpc) => (await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, fixed: true })).out ?? '';
  const pausesOf = (out) => listOf(out)?.split(' ') ?? [];
  test('r7 2.2 a server 30 blocks behind that gives its block right, the other its newest block 609 s early where it is asked for "latest": no pause that is over in the command, and a line says how far the round is unknown', () =>
    scene({ ...AFTER, servers: [{ by: MF, lag: 30 }, { by: GS, latest_shift: -609 }, { by: MF }] }, async (rpc) => {
      const out = await cli(rpc), pairs = pausesOf(out);
      assert.ok(pairs.length > 0, out); assert.ok(!pairs.includes(OVER), `the command holds ${OVER}, which ended before the newest block of the faster server`);
      assert.equal(pairs[0], '131576549-131577465', out); assert.doesNotMatch(out, new RegExp(`  ${OVER}`), 'the list holds it');
      const s = Number(out.match(/The newest round is uncertain by (\d+) s or more\. The command leaves out every pause that may have begun by the highest round a server named\./)?.[1]); assert.ok(s >= 600 && s <= 620, out);
    }));
  test('r7 2.2 sync15: a server 16 blocks and 5 s behind, the other already at the start of a pause: the command leaves it out, and the list says it may have begun', () =>
    scene({ ...PLAIN, tip: 131448530, servers: [{ by: MF, lag: 16 }, { by: GS }] }, async (rpc) => {
      const out = await cli(rpc);
      assert.ok(!pausesOf(out).includes('131609516-131610596'), out); assert.match(out, /  131609516-131610596  may have begun\n/, out);
      assert.match(out, /The newest round is uncertain by [45] s or more\./, out);
    }));
  test('r7 2.2 sync15 with a faster server that gives no round for its newest block: the early bound takes the fewest rounds it can have, and the command leaves the pause out', () =>
    scene({ ...PLAIN, tip: 131448530, servers: [{ by: MF, lag: 16 }, { by: GS, bad_slots: { 131448530: null } }] }, async (rpc) => {
      const out = await cli(rpc);
      assert.ok(!pausesOf(out).includes('131609516-131610596'), out); assert.match(out, /  131609516-131610596  may have begun\n/, out);
    }));
  // the lead's mutants of commit 2 found that every case C had the server in the first place give way; here the second one does
  test('r7 2.3 C, the second place: a server of a pair 30 blocks behind, in the second place, gives its place at block H: the newest block is read again with the new pair, ahead', async () => {
    const scenario = { ...AFTER, servers: [{ by: MF, lag: 30 }, { by: GS, lag: 30, fail_block: { 131405940: 2 } }, { by: MF }, { by: 'other 2' }] };
    for (const who of ['js', 'py']) await scene(scenario, async (rpc) => {
      const r = who === 'js' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, fixed: true });
      assert.ok(!r.error, `${who}: ${r.error}`); assert.equal(r.tip, await rpc.round(131406000), `${who}: the newest round`);
    });
    await scene(scenario, async (rpc) => { const out = await cli(rpc); assert.ok(!pausesOf(out).includes(OVER), out); assert.equal(pausesOf(out)[0], '131576549-131577465', out); });
  });
  // 2.3 A of the review above block H: both servers step back 10 blocks at the second question, still above block H. No refusal, but the
  // early bound keeps the round told at the first question, and the line says so
  test('r7 2.3 A above block H: both servers step back 10 blocks at the second question: the reading holds, and the newest round is known only to some seconds', () =>
    scene({ ...PLAIN, tip: 131406001, offsets: [[0, 160990], [131405972, 162990]], servers: [{ by: MF, new_by_number: 1, retreat: [1, 10] }, { by: GS, new_by_number: 1, retreat: [1, 10] }] }, async (rpc) => {
      const out = await cli(rpc);
      assert.ok(listOf(out), out); assert.match(out, /the newest block both servers had is in round 131568981\./, out);
      assert.match(out, /The newest round is uncertain by [34] s or more\./, out);
    }));
}

// bounds() on small examples (test_pauses.py has the same): early from the highest round counted on from its question by the larger clock,
// an answer without a round as the fewest it can have; late from the later of the two servers of the pair to tell a round as high as the
// newest block, counted on from that answer by the smaller clock
test('r7 2.2 bounds() on small examples', async () => {
  const { bounds } = await import('../chain.js');
  const o = (s, b, slot, sent, came) => ({ s, b, slot, t: 0, sent: { at: sent, mono: sent * 1000 }, came: { at: came, mono: came * 1000 } });
  const near = (x, y, what) => assert.ok(Math.abs(x - y) < 1e-6, `${what}: ${x}, not ${y}`);
  let b = bounds([o('A', 10, 100, 0, 1), o('B', 10, 100, 0, 2)], ['A', 'B'], 100, 10, 0.5, { at: 3, mono: 3000 });
  near(b.early, 106, 'early from the question, 3 s'); near(b.late, 102, 'late from the later answer, 1 s');
  b = bounds([o('A', 10, 100, 0, 1), o('B', 12, null, 0, 1), o('B', 10, 100, 1, 2)], ['A', 'B'], 100, 10, 0.5, { at: 3, mono: 3000 });
  near(b.early, 108, 'an answer without a round: 100 + 2 blocks, counted on 3 s'); near(b.late, 102, 'not in late');
  b = bounds([o('A', 10, 100, 0, 1), o('B', 10, 100, 0, 1), o('C', 15, 200, 0, 1)], ['A', 'B'], 100, 10, 0.5, { at: 1, mono: 1000 });
  near(b.early, 202, 'a server not in the pair counts for early'); near(b.late, 100, 'and not for late');
  b = bounds([o('A', 10, 100, 0, 1), o('B', 10, 100, 0, 1)], ['A', 'B'], 100, 10, 0.5, { at: 11, mono: 3000 });
  near(b.early, 122, 'early by the larger clock: 11 s'); near(b.late, 104, 'late by the smaller clock: 2 s');
  b = bounds([o('A', 10, 99, 0, 1), o('A', 10, 100, 2, 3), o('B', 10, 100, 0, 1)], ['A', 'B'], 100, 10, 0.5, { at: 4, mono: 4000 });
  near(b.late, 102, 'late: the first answer of A as high as the newest block, the later of the two servers');
  b = bounds([o('A', 10, 100, 0, 1), o('A', 10, 100, 2, 3), o('B', 10, 100, 0, 2)], ['A', 'B'], 100, 10, 0.5, { at: 4, mono: 4000 });
  near(b.late, 104, 'late: the first answer of each server, not its last');
  // each bound by its own length of a round: early by the shortest, late by the longest that whole seconds allow
  b = bounds([o('A', 10, 100, 0, 1), o('B', 10, 100, 0, 2)], ['A', 'B'], 100, 10, 0.5, { at: 3, mono: 3000 }, 0.25, 1);
  near(b.early, 112, 'early: 3 s at 0.25 s a round'); near(b.late, 101, 'late: 1 s at 1 s a round');
});

// ---- 2.5 of the seventh review: the command line counts a length from the start shown, rounds it as the page does, and prints no pair
// without a round after that start, nor one that is over
{
  const rows = (out) => [...out.matchAll(/^ {2}\d\d:\d\d UTC +(\d+) min (\d\d) s +(\d+)-(\d+)/gm)].map(([, m, s, a, b]) => ({ s: Number(m) * 60 + Number(s), a: Number(a), b: Number(b) }));
  test('r7 2.5 PLAIN, 228: 131579376-131580176 is not a pause of 240 s; among those of 180 s it lasts 3 min 59 s, as on the page', () =>
    scene(PLAIN, async (rpc) => {
      for (const [short, has] of [['240', false], ['180', true]]) {
        const out = (await python({ net: 'mainnet', cli: ['228', 'mainnet', short], rpc: rpc.urls, by: rpc.by, fixed: true })).out ?? '';
        const row = rows(out).find((x) => x.a === 131579376 && x.b === 131580176);
        assert.equal(Boolean(row), has, `${short}: ${out}`); if (row) assert.equal(row.s, 239, out);
      }
    }));
  test('r8 2.7 PLAIN, 221: 131613300-131614319 lasts 1015 rounds of 0.3 s, 304.5 s: 5 min 05 s, a half rounded up as on the page', () =>
    scene(PLAIN, async (rpc) => {
      const out = (await python({ net: 'mainnet', cli: ['221', 'mainnet', '300'], rpc: rpc.urls, by: rpc.by, fixed: true })).out ?? '', r = await js(rpc, 221, { fixed: true });
      const p = r.pauses.find((x) => x.from === 131613300 && x.to === 131614319); assert.equal((p.to - p.from - 4) * r.pace, 304.5); assert.equal(Math.round(304.5), 305);      // span() of page.js
      assert.equal(rows(out).find((x) => x.a === 131613300 && x.b === 131614319)?.s, 305, out);
    }));
  test('r7 2.5 4 s a round, 97, pauses of 1 s: no pair without a round after its start shown, and none that is over', () =>
    scene({ ...PLAIN, tip: 131405206, round_seconds: 4 }, async (rpc) => {
      const out = (await python({ net: 'mainnet', cli: ['97', 'mainnet', '1'], rpc: rpc.urls, by: rpc.by, fixed: true })).out ?? '', tip = await rpc.round(131405206);
      assert.ok(rows(out).length > 0, out); assert.ok(rows(out).every((x) => x.b > x.a + 4 && x.b > tip), out);
      assert.doesNotMatch(out, /131566195-131566196/, out);
    }));
}

// the lead's check of commit 3: what a server told counts for the early bound also once it gave its place (the page: page.test.mjs)
test('r7 2.2 the lead: the fastest server tells a round past the start of a pause, then gives its place: the pause is not in the command', () =>
  // as on the page: A 60 blocks ahead of B and C, whose clocks are 15 s ahead; their newest round 50 rounds, 15 s, before 131567533
  scene({ ...PLAIN, tip: 131406553, servers: [{ by: MF, fail_block: { 131406463: 2 } }, { by: GS, lag: 60, time_shift: 15 }, { by: MF, lag: 60, time_shift: 15 }] }, async (rpc) => {
    const out = (await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, fixed: true })).out ?? '';
    assert.match(out, /the newest block both servers had is in round 131567483\./, out);
    assert.ok(listOf(out), out); assert.doesNotMatch(listOf(out), /131567533-131568639/, out); assert.match(out, /  131567533-131568639  may have begun\n/, out);
  }));

// ---- 2.7 of the seventh review (Codex, 21 December): an error whose message is no string, and a call that the answer leaves out, are a
// miss of that call alone, as an error is. A server gives a round of block H-2 that differs from the other's, and in the same answer such
// an error, or no answer, for block H: what both gave is compared first, so the two are refused, and no reserve is asked
const FORMS = { badmsg: 'an error whose message is no string', omitted: 'no answer at all', both: 'an error beside a right result' };
for (const kind of Object.keys(FORMS)) {
  for (const first of [true, false]) {
    const bad = { by: MF, bad_slots: { [PLAIN.tip - 32]: PLAIN.tip - 32 + 160991 }, error_items: { [PLAIN.tip - 30]: kind } }, good = { by: GS };
    test(`r7 2.7 a round of H-2 that differs, and ${FORMS[kind]} for H in the same answer${first ? '' : ', in the other order'}: both programs refuse, and no reserve is asked`, () =>
      scene({ ...PLAIN, servers: [...(first ? [bad, good] : [good, bad]), { by: MF }] }, async (rpc) => {
        await refuse(rpc, 109, await run(rpc, 109, true), /disagree about blocks/); assert.equal(await rpc.hits(2), 0, 'a reserve was asked');
      }));
  }
  // with nothing else wrong it is a miss: the server has its second try, then gives its place, and the answer is right
  test(`r7 2.7 ${FORMS[kind]} for block H alone, in every answer of one server: it has its second try, then gives its place, and the answer is right`, () =>
    scene({ ...PLAIN, servers: [{ by: MF, error_items: { [PLAIN.tip - 30]: kind } }, { by: GS }, { by: MF }] }, async (rpc) => {
      await holds(rpc, 109, await run(rpc, 109, true)); assert.ok((await rpc.hits(2)) > 0, 'the reserve was not asked');
    }));
  // on every server: the reading fails and says what the last server did, in the same words in both programs
  test(`r7 2.7 ${FORMS[kind]} for block H on every server: both programs refuse, with the same reason`, () =>
    scene({ ...PLAIN, servers: [MF, GS, MF].map((by) => ({ by, error_items: { [PLAIN.tip - 30]: kind } })) }, async (rpc) => {
      const why = { badmsg: 'gives an error: no result', omitted: 'gives no answer to one of the questions', both: 'gives an error: an error beside the result' }[kind];
      await refuse(rpc, 109, await run(rpc, 109, true), new RegExp(`^The public RPC does not answer: \\S+ ${why}\\. Try again in a few minutes\\.$`));
    }));
}

// ---- remainder 8 of the seventh review (Codex, 21 December): the reason why a server gave its place is in the message, as ask() gives
// it. getEpoch gives an error on every server
test('r7 2.11 getEpoch gives an error on every server: both programs refuse, and the message says what the last server gave', () =>
  scene({ ...PLAIN, servers: [MF, GS, MF].map((by) => ({ by, error_items: { epoch: 'error' } })) }, async (rpc) =>
    refuse(rpc, 109, await run(rpc, 109, true), /^The public RPC does not answer: \S+ gives an error: no epoch here\. Try again in a few minutes\.$/)));

// the lead's check of commit 6: an answer with a repeated id, or with an id out of range, fails the whole request, as the message of commit
// 6 says. On one server the reserve takes its place; on every server the reading fails, and both programs say why
for (const [what, conf] of [['a repeated id', { duplicate_ids: true }], ['an id out of range', { far_id: true }]]) {
  test(`r7 2.7 the lead: ${what} in every answer of every server: both programs refuse, and say so`, () =>
    scene({ ...PLAIN, servers: [MF, GS, MF].map((by) => ({ by, ...conf })) }, async (rpc) =>
      refuse(rpc, 109, await run(rpc, 109, true), /^The public RPC does not answer: \S+ gives an answer with a wrong or repeated id\. Try again in a few minutes\.$/)));
}

// the lead's check of 22 December: most servers keep the rounds of their newest ~1022 blocks, so the length of a round comes from 900 blocks
// back, not from 1000, which a server never had and the reading then took from 400. And 2.7 of the eighth review: from 400 where the servers
// keep 500, from 150 where they keep 200: the two lengths that whole seconds allow are 2 s apart over the rounds measured
for (const [slots, n] of [[1022, 900], [500, 400], [200, 150]]) test(`r7 2.4 the lead, r8 2.7: servers that keep rounds for ${slots} blocks: both programs measure the length of a round over ${n} blocks, and agree on it`, () =>
  scene({ ...PLAIN, servers: [{ by: MF, slots }, { by: GS, slots }, { by: MF, slots }] }, async (rpc) => {
    const out = await run(rpc, 109, true);
    for (const [who, r] of Object.entries(out)) {
      assert.ok(!r.error, `${who}: ${r.error}`); assert.ok(r.fast < r.pace && r.pace < r.slow, `${who}: ${r.fast}, ${r.pace}, ${r.slow}`);
      assert.ok(Math.abs(r.slow - r.fast - 2 / n) < 1e-9, `${who}: the two lengths are ${r.slow - r.fast} s apart, not 2 s over ${n} rounds`);
    }
    for (const k of ['fast', 'slow']) assert.ok(Math.abs(out.js[k] - out.py[k]) < 1e-12, `JS and Python differ in ${k}`);
  }));

// 2.1 to 2.5 of the eighth review (Codex, 22 December): the command line forecasts too. It says so under the times it prints, and the doubt
// about the newest round, 12 blocks of 0.3 s here, as "or more" in whole seconds rounded down; without a pause to list there is no time to warn of
test('r8 2.4 the command line: under its times that they are a forecast and that the script runs the command, the doubt rounded down and "or more"; nothing of the times when it lists none', async () => {
  const warn = /^These times are a forecast, to the minute\. Do not restart by them: wait-for-pause\.sh goes by the round in the log of the node and runs your command when the pause has begun\.$/m;
  const said = (rpc, id) => python({ net: 'mainnet', cli: [id], rpc: rpc.urls, by: rpc.by, fixed: true }).then((c) => c.out ?? JSON.stringify(c));
  await scene({ ...PLAIN, tip: 131405100, servers: [{ by: MF, lag: 12 }, { by: GS }] }, async (rpc) => {
    const out = await said(rpc, '109'), lines = out.split('\n'), last = lines.findLastIndex((l) => /^ {2}\d\d:\d\d UTC /.test(l));
    assert.ok(last > 0, out); assert.match(lines[last + 1], warn, out); assert.match(lines[last + 2], /^The newest round is uncertain by 3 s or more\. /, out);
  });
  await scene(PLAIN, async (rpc) => { const out = await said(rpc, '97'); assert.match(out, /No pause of 240 s and longer/, out); assert.doesNotMatch(out, warn, out); });
});

// 2.7 of the eighth review: the moment of a question is taken after the wait for the rate, on both clocks, and height() counts from the
// earlier of its two questions on the clock that does not jump as well. test_pauses.py has the same two for the command line
test('r8 2.7 two questions in a row at one call a second: the moment of the second is that of its request, a second after the first, on both clocks', async () => {
  const { Chain, NETWORKS } = await import('../chain.js'), net = { ...NETWORKS.mainnet };
  await scene(PLAIN, async (rpc) => {
    rpc.use(NETWORKS); NETWORKS.mainnet.rate = 1; const c = new Chain('mainnet'); await c.height(); await c.height();
    for (const s of new Set(c.told.map((o) => o.s))) {
      const [a, b] = c.told.filter((o) => o.s === s).map((o) => o.sent);
      assert.ok(b.mono - a.mono >= 1000, `${b.mono - a.mono} ms apart by the clock that does not jump`); assert.ok(b.at - a.at >= 0.99, `${b.at - a.at} s apart by the clock of the computer`);
    }
  }).finally(() => Object.assign(NETWORKS.mainnet, net));
});
test('r8 2.7 one server answers only the second try, a second later: height() counts from the question to the other one on both clocks', async () => {
  const { Chain, NETWORKS } = await import('../chain.js'), net = { ...NETWORKS.mainnet };
  await scene({ ...PLAIN, servers: [{ by: MF, fail_first: 1 }, { by: GS }] }, async (rpc) => {
    rpc.use(NETWORKS); const c = new Chain('mainnet'), h = await c.height(), sent = c.told.map((o) => o.sent);
    assert.equal(sent.length, 2); assert.ok(Math.abs(sent[0].mono - sent[1].mono) > 900, `${sent[0].mono - sent[1].mono} ms`);
    assert.equal(h.seen, Math.min(...sent.map((x) => x.mono))); assert.equal(h.seenAt, Math.min(...sent.map((x) => x.at)));
  }).finally(() => Object.assign(NETWORKS.mainnet, net));
});

// 2 of the eleventh review (Codex, 22 December): "yPAUSES=..." of the last line of pauses.py only set another variable, and the command took the
// list of another validator that the shell had from before. What the command line prints goes into a bash as it stands, with a script and a
// systemctl that only say what they got; that shell has such a list from before, exported too. The restart is for the script to run, not for the line
test('r11 2 the last two lines of pauses.py, pasted with a letter left at the prompt: the script gets the new list and no other, or nothing runs', () =>
  scene(PLAIN, async (rpc) => {
    const out = (await python({ net: 'mainnet', cli: ['14'], rpc: rpc.urls, by: rpc.by, fixed: true })).out ?? '', two = out.trimEnd().split('\n').slice(-2), list = listOf(out);
    assert.ok(list, out); assert.equal(two[0], '# mainnet, validator 14', out); assert.ok(two[1].includes(list), out);
    const dir = mkdtempSync(join(tmpdir(), 'monwin-'));
    try {
      writeFileSync(join(dir, 'wait-for-pause.sh'), 'echo "script: $#|$1|$2|$3"\n'); writeFileSync(join(dir, 'systemctl'), '#!/bin/bash\necho "ran: systemctl $*"\n', { mode: 0o755 });
      const pasted = (text) => { const r = spawnSync('bash', ['-c', `export PAUSES="131601362-131602431"\n${text}`], { cwd: dir, env: { ...process.env, NEED: '35', PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8' }); return [r.stdout, r.status]; };
      const ran = [`script: 3|NEED=160|PAUSES=${list}|RUN=systemctl restart monad-bft monad-execution monad-rpc\n`, 0];
      assert.deepEqual(pasted(two.join('\n')), ran, 'as they stand'); assert.deepEqual(pasted(`y${two.join('\n')}`), ran, 'a letter before both lines');
      assert.deepEqual(pasted(`y${two[1]}`), ['', 127], 'a letter before the second line'); assert.deepEqual(pasted(`${two[0]}\ny${two[1]}`), ['', 127], 'a letter between them');
    } finally { rmSync(dir, { recursive: true }); }
  }));
