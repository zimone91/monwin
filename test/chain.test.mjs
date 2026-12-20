// node --test        The reading of the chain against the pretend RPC of fakerpc.py, in both programs: findPauses of chain.js and
// find_pauses of pauses.py. Every answer is checked against the true chain, and the two programs have to give the same one.
// Each case is a finding of the review of c98b498. Needs python3.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fakeRpc, PLAIN } from './dom.mjs';
import { Schedule } from '../schedule.js';
import * as chain from '../chain.js';

const MF = 'Foundation', GS = 'other', SECONDS = 90, FIND_PY = fileURLToPath(new URL('./find.py', import.meta.url));
const python = (q) => new Promise((ok) => execFile('python3', ['-I', FIND_PY, JSON.stringify(q)], { timeout: SECONDS * 1000, maxBuffer: 1 << 26 }, (err, out, errText) => {
  if (err?.killed) return ok({ hang: true });
  try { ok(JSON.parse(out.trim().split('\n').at(-1))); } catch { ok({ error: 'pauses.py stopped: ' + String(errText).trim().split('\n').at(-1) }); }
}));
/** findPauses in a thread of its own, so that a search that never ends can be stopped: its answer, { error } or { hang: true } */
async function js(rpc, id) {
  const w = new Worker(new URL('./find.mjs', import.meta.url), { workerData: { net: 'mainnet', id, conf: { rpc: rpc.urls, by: rpc.by, rate: 1000 } } });
  try { return await new Promise((ok) => { const t = setTimeout(() => ok({ hang: true }), SECONDS * 1000); w.on('message', (m) => { clearTimeout(t); ok(m); }); w.on('error', (e) => { clearTimeout(t); ok({ error: e.message }); }); }); }
  finally { await w.terminate(); }
}
const run = async (rpc, id) => { const [a, b] = await Promise.all([js(rpc, id), python({ net: 'mainnet', id, rpc: rpc.urls, by: rpc.by })]); return { js: a, py: b }; };

/** No pause may hold a round in which the validator truly leads; a pause begins and ends with such a round, or with a round in doubt about the start of the next epoch. */
async function truthful(rpc, id, r, who) {
  assert.ok(!r.hang, `${who}: the search did not end`); assert.ok(!r.error, `${who}: ${r.error}`); assert.equal(r.inSet, true, `${who}: not in the set`);
  assert.equal(r.round, await rpc.round(r.head), `${who}: the round of block ${r.head}`);
  assert.ok(r.pauses.length > 0, `${who}: no pauses at all`);
  const lo = Math.min(...r.pauses.map((p) => p.from)), hi = Math.max(...r.pauses.map((p) => p.to)) + 1, own = await rpc.truth(id, lo, hi), mine = new Set(own);
  const doubt = (x) => r.starts && x >= r.starts[0] && x < r.starts.at(-1);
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

test('1.1 the end of the epoch from the authors alone: when they cannot tell the round, a round in doubt counts as own', () =>
  scene({ ...BORDER, tip: 131452999 }, async (rpc) => {                     // 2970 blocks after the border: the servers no longer give its round
    for (const id of [106, 109]) { const out = await run(rpc, id); await holds(rpc, id, out); assert.deepEqual(out.js.starts, [TRUE_START - 1, TRUE_START]); }
  }));

test('1.1 a server that gives the rounds of old blocks too, as one of the public servers does: the exact round, also long after the border', () =>
  scene({ ...BORDER, tip: 131452999, servers: [{ by: MF }, { by: GS, slots: null }] }, async (rpc) => {
    const out = await run(rpc, 106); await holds(rpc, 106, out); assert.deepEqual(out.js.starts, [TRUE_START]);
  }));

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

test('7.2 authors that are not in the set: the search ends with an error, in either way of finding the round', () =>
  scene({ ...BORDER, tip: 131450069, offsets: [[0, 160990]], stranger_authors: { 131449998: 999999, 131449999: 999999 } }, async (rpc) => {
    await refuse(rpc, 109, await run(rpc, 109), /do not fit the schedule/);
  }).then(() => scene({ ...BORDER, tip: 131452999, stranger_authors: { 131449998: 999999, 131449999: 999999 } }, async (rpc) => refuse(rpc, 109, await run(rpc, 109), /do not fit the schedule/))));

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

test('7.1 the same authors give the same rounds in JS and in Python, every way that fits', async () => {
  const f = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url))).epochs[0], s = new Schedule(f.validators.map(([id, key, stake]) => ({ id, key, stake: BigInt(stake) })));
  const cases = [], truth = []; let x = 12345;
  for (let R = f.rounds[0]; cases.length < 300; R += 7) {
    const rounds = [R]; let skipped = 0;                                    // ten blocks, a few rounds without a block among them
    for (let i = 1; i < 10; i++) { x = (x * 1103515245 + 12345) % 2147483648; const gap = x % 5 === 0 ? Math.min(1 + (x >> 8) % 2, 4 - skipped) : 0; skipped += gap; rounds.push(rounds[i - 1] + 1 + gap); }
    const anchor = (x >> 16) % 10, last = rounds.at(-1);
    cases.push([rounds.map((r) => s.leader(r)), last - 40, last + 40, anchor]); truth.push(rounds[anchor]);
  }
  const fromJs = cases.map(([a, lo, hi, anchor]) => chain.roundsFromAuthors(a, s, lo, hi, anchor)), fromPy = await python({ authors: cases });
  assert.deepEqual(fromPy, fromJs);
  assert.ok(fromJs.every((c, i) => c.includes(truth[i])), 'the true round is among the answers in every case');
  assert.ok(fromJs.some((c) => c.length > 1), 'some cases cannot be told apart, and both programs say so');
});
