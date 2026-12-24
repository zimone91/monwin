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
  const w = new Worker(new URL('./find.mjs', import.meta.url), { workerData: { net: 'mainnet', id, twice, fixed, back, conf: { rpc: rpc.urls, by: rpc.by, since: rpc.since, rate } } });
  try { return await new Promise((ok) => { const t = setTimeout(() => ok({ hang: true }), SECONDS * 1000); w.on('message', (m) => { clearTimeout(t); ok(m); }); w.on('error', (e) => { clearTimeout(t); ok({ error: e.message }); }); }); }
  finally { await w.terminate(); }
}
// fixed: the servers in the order of the scenario, the first two as the pair, so that a test knows which ones are asked
const run = async (rpc, id, fixed = false) => { const [a, b] = await Promise.all([js(rpc, id, { fixed }), python({ net: 'mainnet', id, rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed })]); return { js: a, py: b }; };

/**
 * No pause may hold a round in which the validator truly leads; a pause begins and ends with such a round, or with a round in doubt about
 * the start of the next epoch that is the validator's by one of the two sets at least (C26-36 of the fifth review).
 */
async function truthful(rpc, id, r, who) {
  assert.ok(!r.hang, `${who}: the search did not end`); assert.ok(!r.error, `${who}: ${r.error}`); assert.equal(r.inSet, true, `${who}: not in the set`);
  assert.equal(r.tip, await rpc.round(r.latest), `${who}: the round of block ${r.latest}`);
  assert.ok(r.pauses.length > 0, `${who}: no pauses at all`);
  assert.deepEqual(r.pauses.filter((p) => p.to >= r.knownUntil).map((p) => `${p.from}-${p.to}`), [], `${who}: pauses past the end of the known schedule`);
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
    for (const k of ['latest', 'tip', 'tipTime', 'knownUntil', 'starts', 'pauses']) assert.deepEqual(out.js[k], out.py[k], `JS and Python differ in ${k}`);
    for (const k of ['pace', 'fast', 'slow']) assert.ok(Math.abs(out.js[k] - out.py[k]) < 1e-9, `JS and Python differ in the length of a round: ${k}`);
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
// the block in the middle of the first group that a reading of PLAIN looks at, 900 blocks before the one in the middle of the newest ten. The group is
// forty blocks, OLD - 19 to OLD + 20, and the headers of those two and of OLD are read
const OLD = PLAIN.tip - 905;
const scene = async (scenario, f) => { const rpc = await fakeRpc(scenario); try { await f(rpc); } finally { rpc.stop(); } };

// Epoch 2629 ends with block 131449999. The round right before the round of that block had no block, and one leader has them both: the
// authors do not tell which of the two is the round of the block, so the next epoch begins in TRUE_START or in the round before it.
const BORDER = { epoch: 2629, offsets: [[0, 162127], [131449999, 162128]], next: { 160: '20000000000000000000' } }, TRUE_START = 131612127 + 5000;
// and the other way round: that block stands in the first of the two rounds, and the second has no block. The next epoch begins a round before
// TRUE_START, in a round that 106 leads by the set of this epoch and 3 by that of the next one
const EARLY = { ...BORDER, offsets: [[0, 162127], [131450000, 162128]] };

test('1.1 the end of the epoch, its last block in one of two rounds by the authors: both starts are possible, and a round in doubt counts as own, soon after it and long after', async () => {
  for (const tip of [131450099, 131452999, 131454990]) await scene({ ...BORDER, tip }, async (rpc) => {
    for (const id of [106, 109]) { const out = await run(rpc, id); await holds(rpc, id, out); assert.deepEqual(out.js.starts, [TRUE_START - 1, TRUE_START], `the newest block ${tip}`); }
  });
  for (const tip of [131450099, 131454990]) await scene({ ...EARLY, tip }, async (rpc) => { const out = await run(rpc, 3); await holds(rpc, 3, out); assert.deepEqual(out.js.starts, [TRUE_START - 1, TRUE_START], `the newest block ${tip}, the first of the two rounds`); });
});

test('1.1 the end of the epoch with a block in every round around it: the next epoch begins in the right round, and no other is possible', async () => {
  // at 131450029 block H is the last block of the epoch: from it on the next epoch is known
  for (const tip of [131450029, 131450099, 131454990]) await scene({ ...BORDER, offsets: [[0, 162127]], tip }, async (rpc) => {
    for (const id of [106, 109]) { const out = await run(rpc, id); await holds(rpc, id, out); assert.deepEqual(out.js.starts, [TRUE_START - 1], `the newest block ${tip}`); }
  });
});

test('1.1 before the last block of the epoch the schedule ends with the earliest start of the next one, also with that block among the newest and a round without a block after it', async () => {
  // block H is one before the last block of the epoch, which 29 blocks and one round without a block follow: counted from the newest block
  // the start would come out a round late
  // and with one round without a block 499 blocks before it: counted from the first blocks that are read, the start would come out a round early
  for (const [tip, offsets] of [[131450028, [[0, 162127], [131450010, 162128]]], [131449999, [[0, 162126], [131449500, 162127]]], [131449000, [[0, 162127]]]]) {
    await scene({ ...BORDER, tip, offsets }, async (rpc) => { const out = await run(rpc, 109); await holds(rpc, 109, out); assert.deepEqual(out.js.starts, [TRUE_START - 1]); assert.equal(out.js.knownUntil, TRUE_START - 1); });
  }
});

// А: rounds without a block around the last block of the epoch, more than the search of the first version allowed (Codex, second review: 5
// and 25 of them). It took four at most, so the true place was left out and a wrong one remained, with a pause that held an own round
for (const [id, offsets] of [[53, [[0, 811785], [131449999, 811789], [131450000, 811790]]],
  [195, [[0, 199113], [131449996, 199120], [131449997, 199126], [131449998, 199127], [131449999, 199129], [131450000, 199138]]]]) {
  test(`А ${offsets.at(-1)[1] - offsets[0][1]} rounds without a block around the end of the epoch: no pause holds an own round of validator ${id}, and the true start is among the possible ones`, async () => {
    for (const tip of [131450099, 131452999]) await scene({ epoch: 2629, tip, offsets, next: { 160: '20000000000000000000' } }, async (rpc) => {
      const out = await run(rpc, id), start = (await rpc.round(131449999)) + 5000; await holds(rpc, id, out);
      assert.ok(out.js.starts[0] <= start && start <= out.js.starts.at(-1), `${JSON.stringify(out.js.starts)} without ${start}`);
    });
  });
}

// the next epoch begins among the newest ten blocks: the ones before are led by the set of this epoch, the others by that of the next one,
// which has other stakes, so neither set alone fits the ten. Block H is still in this epoch
test('the next epoch begins among the newest ten blocks: they are placed by both sets, each on its side of the start', async () => {
  for (const more of [2, 5, 8]) await scene({ epoch: 2629, tip: 131454999 + more, offsets: [[0, 162127]], next: { 109: '400000000000000000000000000', 97: '-900000000000000000000000000' } }, async (rpc) => {
    const out = await run(rpc, 109), start = 131449999 + 162127 + 5000; await holds(rpc, 109, out);
    assert.deepEqual(out.js.starts, [start]); assert.equal(out.js.tip, start + more, 'the newest block is not in the next epoch');
  });
});

test('the next epoch begins among the newest ten blocks, in one of two rounds: the block in the round in doubt can be of either set', async () => {
  for (const [chain, more] of [[BORDER, 1], [BORDER, 4], [BORDER, 8], [EARLY, 0], [EARLY, 7]]) await scene({ ...chain, tip: 131454999 + more, next: { 109: '400000000000000000000000000', 97: '-900000000000000000000000000' } }, async (rpc) => {
    const out = await run(rpc, 109); await holds(rpc, 109, out); assert.deepEqual(out.js.starts, [TRUE_START - 1, TRUE_START]); assert.equal(out.js.tip, TRUE_START + more, 'the newest block is not in the next epoch');
  });
});

test('the middle of the first group in one of two rounds: no pauses, since everything else goes by its round', () =>
  // that block is the last one of the epoch in BORDER
  scene({ ...BORDER, tip: 131449999 + 905 }, async (rpc) => refuse(rpc, 109, await run(rpc, 109), /^The authors leave block 131449999 in more than one round\. MONwin gives no pauses from it\. Try again in a minute\.$/)));

test('the middle of the newest ten blocks in one of two rounds, 900 or 901 after that of the first group: the shortest and the longest length of a round count with both', () =>
  scene({ ...BORDER, tip: 131449999 + 5 }, async (rpc) => {
    const out = await run(rpc, 109); await holds(rpc, 109, out); const { pace, fast, slow } = out.js, seconds = pace * 900;
    assert.ok(Math.abs(seconds - Math.round(seconds)) < 1e-6, `${seconds} s`); assert.ok(Math.abs(fast - (seconds - 1) / 901) < 1e-9 && Math.abs(slow - (seconds + 1) / 900) < 1e-9, `${fast}, ${slow}, ${seconds} s`);
  }));

test('before the first round of this epoch another set led: no pause begins with a round of that time', async () => {
  // 109 is new in this epoch, and by the set of this epoch it would have led rounds before it too
  const F = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8')).epochs[0], stake = String(F.validators.find((v) => v[0] === 109)[2]);
  for (const tip of [131404999 + 174, 131404999 + 500, PLAIN.tip]) await scene({ ...PLAIN, tip, before: { 109: '-' + stake } }, async (rpc) => holds(rpc, 109, await run(rpc, 109)));
});

test('times of the newest blocks 70 years on, both servers alike: the search ends, and both programs refuse', () => {
  const bad = { bad_times: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [PLAIN.tip - i, 2.2e9])) };
  return scene({ ...PLAIN, servers: [{ by: MF, ...bad }, { by: GS, ...bad }] }, async (rpc) => refuse(rpc, 109, await run(rpc, 109), /^The network stood still or was very slow between blocks \d+ and \d+: 896 blocks took 2200000\d\d\d s\. MONwin gives no pauses now\. Try again in a few minutes\.$/));
});

test('a server that still gives slotNumber, and a wrong one, or one that cannot be read: nothing goes by it', async () => {
  for (const slots of [true, 'null', 'bad']) await scene({ ...BORDER, tip: 131450099, servers: [{ by: MF, slots }, { by: GS }] }, async (rpc) => { const out = await run(rpc, 106); await holds(rpc, 106, out); assert.deepEqual(out.js.starts, [TRUE_START - 1, TRUE_START]); });
});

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

test('7.2 authors that are not in the set, around the end of the epoch, among the newest blocks or among the first: refused, and no search without an end', async () => {
  const strangers = (b) => ({ [b - 1]: 999999, [b]: 999999 });
  for (const scenario of [{ ...BORDER, tip: 131450069, stranger_authors: strangers(131449999) }, { ...BORDER, tip: 131452999, stranger_authors: strangers(131449999) },
    { ...PLAIN, stranger_authors: strangers(PLAIN.tip) }, { ...PLAIN, stranger_authors: strangers(OLD) }]) {
    await scene(scenario, async (rpc) => refuse(rpc, 109, await run(rpc, 109), /^The authors of blocks \d+-\d+ do not fit one place of the schedule from the validators that the RPC gives\. .* look for a newer version of MONwin\.$/));
  }
});

test('the search for the first round: a chain whose blocks have not reached the known one, as after a new start, is searched from its own numbers', () =>
  scene({ ...PLAIN, offsets: [[0, 40]], since: [PLAIN.tip + 5000, PLAIN.tip + 900000] }, async (rpc) => holds(rpc, 109, await run(rpc, 109))));

test('the search for the first round when every round since the known block had a block: the place is the first one that is looked at', () => {
  // the lead's mutant: a search that begins a round later misses it
  const b = PLAIN.tip - 5000; return scene({ ...PLAIN, since: [b, b + PLAIN.offsets[0][1]] }, async (rpc) => holds(rpc, 109, await run(rpc, 109)));
});

test('the search for the first round goes 300000 rounds past the one from the known block: a place is taken when every other one that the group can reach from it was looked at too, and one round further on it is not', async () => {
  // from: the first block that is read, x rounds ahead of its number. Another place may begin as many rounds after this one as the group can reach: 52 or 56, by its times
  const from = PLAIN.tip - 924, x = PLAIN.offsets[0][1], t = (b) => Math.floor((b + x) * 0.3), reach = Math.floor((t(from + 39) - t(from) + 2) / 0.25);
  for (const [more, taken] of [[0, true], [1, false]]) await scene({ ...PLAIN, since: [from, from + x - 300000 + reach - more] }, async (rpc) => {
    const out = await run(rpc, 109); await (taken ? holds(rpc, 109, out) : refuse(rpc, 109, out, new RegExp(`^The authors of blocks ${from}-${from + 39} do not fit one place of the schedule`)));
  });
});

test('an epoch that has only just begun: it does not hold the first group 150 blocks before the newest ten yet, and both programs say from which block on they can read it', async () => {
  const begin = 131404999;                                             // the first block that is surely of this epoch
  await scene({ ...PLAIN, tip: begin + 173 }, async (rpc) => refuse(rpc, 109, await run(rpc, 109), /^MONwin can read epoch 2629 once block 131405173 is there, and the newest one is 131405172\. Try again in a minute\.$/));
  await scene({ ...PLAIN, tip: begin + 174 }, async (rpc) => holds(rpc, 109, await run(rpc, 109)));
});

test('an epoch that does not fit the block it is read at, the next one known before the end of this one or not known after it: both programs refuse', async () => {
  for (const [tip, known] of [[131449000, 1], [131450099, 0]]) await scene({ ...BORDER, tip, servers: [MF, GS].map((by) => ({ by, epoch_says: [2629, known] })) }, async (rpc) => refuse(rpc, 109, await run(rpc, 109), /^The epoch that the RPC gives does not fit block \d+\. MONwin gives no pauses from it\.$/));
});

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
  scene({ ...PLAIN, offsets: [[0, 160190], [PLAIN.tip - 530, 161090]] }, async (rpc) => {      // 900 rounds without a block, 530 blocks before the newest one
    const out = await run(rpc, 109); for (const [who, r] of Object.entries(out)) assert.ok(Math.abs(r.pace - 0.3) < 0.003, `${who}: pace ${r.pace}`); await holds(rpc, 109, out);
  }));

test('З another author of a block 900 back: from one server it is refused as a disagreement, from both the authors do not fit', async () => {
  const bad = { bad_authors: { [OLD]: 88 } };                          // 88 is in the set, and leads another round
  await scene({ ...PLAIN, servers: [{ by: MF, ...bad }, { by: GS }] }, async (rpc) => refuse(rpc, 109, await run(rpc, 109), /disagree about blocks/));
  await scene({ ...PLAIN, servers: [{ by: MF, ...bad }, { by: GS, ...bad }] }, async (rpc) => refuse(rpc, 109, await run(rpc, 109), /do not fit one place of the schedule/));
});

test('С answers without "jsonrpc": "2.0" are not taken', () =>
  scene({ ...PLAIN, servers: [{ by: MF, no_jsonrpc: true }, { by: GS, no_jsonrpc: true }] }, async (rpc) => refuse(rpc, 109, await run(rpc, 109), /does not answer/)));

test('1.2 the epoch, the lists and the stakes are read at block H of the answer, never at the newest block', () =>
  scene(PLAIN, async (rpc) => {
    const out = await run(rpc, 109); await holds(rpc, 109, out);
    for (const i of [0, 1]) assert.deepEqual(await rpc.tags(i), ['0x' + (out.js.latest - 30).toString(16)], `server ${i + 1}`);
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
    const [a, b] = await Promise.all([js(rpc, 109, { rate: 15, twice: true }), python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, since: rpc.since, rate: 15 })]);
    assert.ok(a.inSet && b.inSet, JSON.stringify([a.error, b.error]));
    for (const i of [0, 1]) for (const who of ['JS', 'Python']) { const n = await most(rpc, i, who); assert.ok(n <= 15, `server ${i + 1}, ${who}: ${n} calls in one second`); }
    // № 10: and no more than 4 requests, under the 5 batches a second of the Foundation's servers, also when most of them hold one call
    for (const i of [0, 1]) for (const who of ['JS', 'Python']) { const n = await posts(rpc, i, who); assert.ok(n <= 4, `server ${i + 1}, ${who}: ${n} requests in one second`); }
  }));

test('К a rate below the size of a request, 3 a second: both programs end with the true answer and keep to it', () =>
  scene(PLAIN, async (rpc) => {
    const [a, b] = await Promise.all([js(rpc, 109, { rate: 3 }), python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, since: rpc.since, rate: 3 })]);
    await holds(rpc, 109, { js: a, py: b });
    for (const i of [0, 1]) for (const who of ['JS', 'Python']) { const n = await most(rpc, i, who); assert.ok(n <= 3, `server ${i + 1}, ${who}: ${n} calls in one second`); }
  }));

test('И servers that send one byte a second do not hold the reading up', () =>
  scene({ ...PLAIN, servers: [{ by: MF, drip: true }, { by: GS, drip: true }, { by: MF }] }, async (rpc) => {
    const r = await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, since: rpc.since, timeout: 2 });     // JS: the signal of its fetch ends the whole answer
    assert.ok(!r.hang, 'the reading never ended'); assert.match(r.error ?? '', /does not answer/, JSON.stringify(r));
  }));

test('№ 3 times of blocks that are no dates: both programs refuse, and the command line says why instead of stopping with a traceback', () =>
  scene({ ...PLAIN, servers: [{ by: MF, time_shift: 0x100000000000 }, { by: GS, time_shift: 0x100000000000 }] }, async (rpc) => {
    await refuse(rpc, 109, await run(rpc, 109), /time of block \d+ that cannot be right/);
    const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, since: rpc.since });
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

// ---- № 13 of the third review: a server that leaves something out about one of the ten blocks it is asked about is not used for this
// reading, and a server from the pool takes its place for the same blocks. It was the round then, which rpc2 of mainnet left out at H−4 and
// H−1 on 20 December; it is the author now.
const N1 = PLAIN.tip - 1, GONE = { author_errors: { [N1]: 1000 } };     // no author of the block before the newest one, whenever it is asked for
test('№ 13 a server without the author of one of the newest blocks: a reserve takes its place, and both programs give the true answer', () =>
  scene({ ...PLAIN, servers: [{ by: MF, ...GONE }, { by: GS }, { by: MF }] }, async (rpc) => {
    await holds(rpc, 109, await run(rpc, 109, true));
    assert.ok((await rpc.hits(2)) > 0, 'the reserve was not asked');
  }));

test('№ 13 the same without a reserve: refused, and the message names the server and what it said', () =>
  scene({ ...PLAIN, servers: [{ by: MF, ...GONE }, { by: GS }] }, async (rpc) =>
    refuse(rpc, 109, await run(rpc, 109, true), /^The public RPC does not answer: 127\.0\.0\.1:\d+ gives an error: no author here\./)));

test('№ 13 another author of that block is no missing one: refused as two servers that disagree, and no reserve is asked', () =>
  scene({ ...PLAIN, servers: [{ by: MF, bad_authors: { [N1]: 88 } }, { by: GS }, { by: MF }] }, async (rpc) => {
    await refuse(rpc, 109, await run(rpc, 109, true), /disagree/);
    assert.equal(await rpc.hits(2), 0, 'a reserve was asked about a disagreement');
  }));

test('№ 13 the reserve is of another provider than the server that stays, where the pool has one', () =>
  scene({ ...PLAIN, servers: [{ by: MF }, { by: 'other 1', ...GONE }, { by: MF }, { by: 'other 2' }] }, async (rpc) => {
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

// ---- 2.4 of the fourth and 2.3 of the fifth review (Codex, 20 and 21 December): what both servers give is compared before a server that
// leaves something out is replaced, and before a field that cannot be read or a request that failed makes a server short. Servers A (the
// one with the faults), B and C (the reserve), in both orders of A and B; each program alone, so that the requests to each server are its
// own. The faults are in the first group of blocks, so nothing else can end the reading before. Of its times three are read: M is its middle.
{
  const H = OLD + 20, M = OLD, gone = { author_errors: { [H - 1]: 1000 } };      // the last of that group, and no author of the one before it
  const cases = [
    ['another author of H−2', { bad_authors: { [H - 2]: 88 } }, 'refuse'],
    ['another author of H−2 and none of H−1', { bad_authors: { [H - 2]: 88 }, ...gone }, 'refuse'],
    ['no author of H−5 before another one of H−2', { bad_authors: { [H - 2]: 88 }, author_errors: { [H - 5]: 1000 } }, 'refuse'],
    ['the time of M one second off and no author of H−1', { bad_times: { [M]: 1 }, ...gone }, 'refuse'],
    ['an author of H−2 that cannot be read', { bad_authors: { [H - 2]: 0 } }, 'refuse'],
    ['another author of H−2 and a time of H that cannot be right', { bad_authors: { [H - 2]: 88 }, bad_times: { [H]: 3000000000 } }, 'refuse'],
    ['another author of H−2, none of H−1 and a time of H that cannot be right', { bad_authors: { [H - 2]: 88 }, bad_times: { [H]: 3000000000 }, ...gone }, 'refuse'],
    ['the time of M one second off and HTTP 502 for every request of authors', { bad_times: { [M]: 1 }, fail_authors: 502 }, 'refuse'],
    ['another author of H−2 and HTTP 502 for every request of headers', { bad_authors: { [H - 2]: 88 }, fail_headers: 502 }, 'refuse'],
    ['no author of H−1 in the first answer only', { author_errors: { [H - 1]: 1 } }, 'true'],
  ];
  for (const [what, fault, want] of cases) for (const first of [true, false]) {
    test(`r4 2.4, r5 2.3 ${what}, the server with it ${first ? 'first' : 'second'}: ${want === 'refuse' ? 'both programs refuse, and no reserve is asked' : 'a second try, no reserve'}`, async () => {
      const A = { by: MF, ...fault }, B = { by: GS }, C = { by: MF };
      for (const who of ['JS', 'Python']) {
        const rpc = await fakeRpc({ ...PLAIN, servers: first ? [A, B, C] : [B, A, C] });
        try {
          const r = who === 'JS' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true });
          if (want === 'refuse') assert.match(r.error ?? '', /disagree/, `${who}: ${JSON.stringify(r).slice(0, 300)}`); else await truthful(rpc, 109, r, who);
          assert.equal(await rpc.hits(2), 0, `${who}: the reserve was asked`);
        } finally { rpc.stop(); }
      }
    });
  }
}

// ---- 2.1 of the fifth review (Codex, 21 December): the round of the newest block comes from what both servers give, and a server whose newest block is behind the other's by more than SKEW seconds gives its place. 900 rounds without a block right after H:
// counted from H, the pause 131594446-131595281 still looks ahead, but it ended 50 rounds before the newest block.
{
  const AFTER = { ...PLAIN, tip: 131433441, offsets: [[0, 160990], [131433412, 161890]] }, OVER = '131594446-131595281';
  const newest = async (rpc) => {                                  // both programs, the pair fixed (A and B), and the command line
    const out = await run(rpc, 109, true), tip = await rpc.round(131433441);
    for (const [who, r] of Object.entries(out)) { assert.ok(!r.error, `${who}: ${r.error}`); assert.equal(r.tip, tip, `${who}: the newest round`); }
    const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true }), pairs = listOf(cli.out ?? '')?.split(' ') ?? [];
    assert.ok(pairs.length > 0, cli.out); assert.ok(!pairs.includes(OVER), `the command holds ${OVER}, which ended before the newest block`);
    assert.equal(pairs[0], '131595779-131596704', cli.out);
  };
  test('r5 2.1 a server that gives no author of the newest block: a reserve takes its place, and no pause that is over is in the command', () =>
    scene({ ...AFTER, servers: [{ by: MF, author_errors: { 131433441: 1000 } }, { by: GS }, { by: MF }] }, newest));
  test('r5 2.1 a server 30 blocks behind the other, 279 s by the times of the two blocks: a reserve takes its place, and no pause that is over is in the command', () =>
    scene({ ...AFTER, servers: [{ by: MF, lag: 30 }, { by: GS }, { by: MF }] }, newest));
  test('r5 2.1 no server gives the author of the newest block: no pauses at all, and the message says so', () =>
    scene({ ...AFTER, servers: [MF, GS].map((by) => ({ by, author_errors: { 131433441: 1000 } })) }, async (rpc) =>
      refuse(rpc, 109, await run(rpc, 109, true), /^The public RPC does not answer: \S+ gives an error: no author here\. Try again in a few minutes\.$/)));
  test('r5 2.1 the newest block 100 s earlier than the ones before it by the times written in them: both programs refuse', () =>
    scene({ ...PLAIN, servers: [MF, GS].map((by) => ({ by, bad_times: { [PLAIN.tip]: -100 } })) }, async (rpc) =>
      refuse(rpc, 109, await run(rpc, 109, true), /The times of blocks \d+-\d+ from the RPC go back/)));
  // the ten newest blocks as a whole earlier than the ones 900 blocks back, or so little later that not every block had a round of its own
  for (const [what, seconds] of [['300 s earlier than', -570], ['only 200 s later than', -70]]) test(`r5 2.1 the newest ten blocks ${what} the ones 900 blocks before them: both programs refuse`, () => {
    const bad = { bad_times: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [PLAIN.tip - i, seconds])) };
    return scene({ ...PLAIN, servers: [{ by: MF, ...bad }, { by: GS, ...bad }] }, async (rpc) => refuse(rpc, 109, await run(rpc, 109, true), /^The times of blocks \d+ and \d+ from the RPC cannot be right\. MONwin gives no pauses from them\.$/));
  });
  test('r5 2.1 a higher newest block with an earlier time than the lower one: both programs refuse', () =>
    scene({ ...PLAIN, servers: [{ by: MF, lag: 1 }, { by: GS, bad_times: { [PLAIN.tip]: -100 } }] }, async (rpc) =>
      refuse(rpc, 109, await run(rpc, 109, true), /disagree about the times of their newest blocks/)));
}

// ---- 2.2 of the sixth review (Codex, 21 December): what a server says of its newest block, its time, has to be what both servers give for
// that block by its number. In AFTER a server 30 blocks behind gives the time of its newest block 279 s late, only where it is asked for
// "latest": by those two times the newest blocks are 0 s apart, and counted from its block the pause 131594446-131595281, which ended 50
// rounds before the newest block, would still look ahead.
{
  const AFTER = { ...PLAIN, tip: 131433441, offsets: [[0, 160990], [131433412, 161890]] }, TWICE = /gives block \d+ with two different times\./;
  const noOver = async (rpc) => { const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true }); assert.doesNotMatch(cli.out, /131594446-131595281/, cli.out); };
  test('r6 2.2 a server 30 blocks behind whose answer for "latest" says a time 279 s later: both programs refuse, and the command line holds no pause that is over', () =>
    scene({ ...AFTER, servers: [{ by: MF, lag: 30, latest_shift: 279 }, { by: GS }, { by: MF }] }, async (rpc) => { await refuse(rpc, 109, await run(rpc, 109, true), TWICE); await noOver(rpc); }));
  test('r6 2.2 both servers give another time of their newest block where it is asked for by its number: both programs refuse', () =>
    scene({ ...AFTER, servers: [MF, GS].map((by) => ({ by, stale_by_number: 1 })) }, async (rpc) => refuse(rpc, 109, await run(rpc, 109, true), TWICE)));
  // the older version goes to the first answers for "latest", whoever asks, or the newer one to the first answers by number: each program on
  // servers of its own
  for (const [what, odd] of [['', { old_latest: 1 }], [', the first answer by number being the odd one', { new_by_number: 1 }]]) {
    test(`r6 2.2 the newest block proposed again between the two questions, both servers alike${what}: each program asks again, once, and takes it`, async () => {
      for (const who of ['js', 'py']) await scene({ ...PLAIN, servers: [{ by: MF, ...odd }, { by: GS, ...odd }] }, async (rpc) => {
        const r = who === 'js' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true });
        await truthful(rpc, 109, r, who); assert.equal(r.tip, await rpc.round(PLAIN.tip), `${who}: the newest round`);
      });
    });
  }
  test('r6 2.2 the higher of two newest blocks proposed again between the two questions: it is not read by its number, so each program takes the lower one at once', async () => {
    for (const who of ['js', 'py']) await scene({ ...PLAIN, tip: 131406000, servers: [{ by: MF, lag: 10 }, { by: GS, old_latest: 1 }] }, async (rpc) => {
      const r = who === 'js' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true });
      await truthful(rpc, 109, r, who); assert.equal(r.tip, await rpc.round(131405990), `${who}: the newest round`);
    });
  });
  test('r6 2.2 a server 10 blocks behind whose newest block is proposed again between the two questions: each program asks again and takes it', async () => {
    for (const who of ['js', 'py']) await scene({ ...PLAIN, tip: 131406000, servers: [{ by: MF, lag: 10, old_latest: 1 }, { by: GS }] }, async (rpc) => {
      const r = who === 'js' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true });
      assert.ok(!r.error, `${who}: ${r.error}`); assert.equal(r.tip, await rpc.round(131405990), `${who}: the newest round`);
    });
  });
}
// 2.9 of the sixth review: the two limits of height() one at a time, given to it straight, in both orders (Python: test_pauses.py)
test('r6 2.9 the limits of height(): newest blocks 60 blocks and 5 s apart are taken, 61 blocks or 6 s make the lower server give its place', async () => {
  const { Chain } = await import('../chain.js'), T = 1797600000, hx = (n) => '0x' + n.toString(16);
  for (const [blocks, seconds, taken] of [[60, 5, true], [61, 5, false], [60, 6, false]]) for (const lowFirst of [true, false]) {
    const c = new Chain('mainnet'), [A, B] = c.pair, low = { b: 1000, t: T }, high = { b: 1000 + blocks, t: T + seconds };
    const told = new Map([[A, lowFirst ? low : high], [B, lowFirst ? high : low]]), what = `${blocks} blocks and ${seconds} s apart, ${lowFirst ? 'the lower first' : 'the higher first'}`;
    c.one = async (i, calls, read) => { const r = told.get(c.pair[i]) ?? high; return read(Object.assign([{ number: hx(r.b), timestamp: hx(r.t) }], { sent: { at: 0, mono: 0 } })); };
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
// calls of that answer. A server gives a time of a block that differs from the other's, the first of the group, and in the same answer an
// error, or no result, for its middle: what both gave is compared first, so the two are refused, and no reserve is asked.
for (const kind of ['error', 'null']) for (const first of [true, false]) {
  const bad = { by: MF, bad_times: { [OLD - 19]: 1 }, error_items: { [OLD]: kind } }, good = { by: GS };
  test(`r6 2.4 a time of a block that differs, and ${kind === 'error' ? 'an error' : 'no result'} for another one in the same answer${first ? '' : ', in the other order'}: both programs refuse, and no reserve is asked`, () =>
    scene({ ...PLAIN, servers: [...(first ? [bad, good] : [good, bad]), { by: MF }] }, async (rpc) => {
      await refuse(rpc, 109, await run(rpc, 109, true), /disagree about blocks/); assert.equal(await rpc.hits(2), 0, 'a reserve was asked');
    }));
}
// and an error or no result for one block, with nothing else wrong, is a miss, not a difference: the server has its second try, then gives
// its place, as a public server behind a balancer whose node lags may answer
for (const kind of ['error', 'null']) {
  test(`r6 2.4 ${kind === 'error' ? 'an error' : 'no result'} for one block alone, in every answer of one server: it has its second try, then gives its place, and the answer is right`, () =>
    scene({ ...PLAIN, servers: [{ by: MF, error_items: { [OLD]: kind } }, { by: GS }, { by: MF }] }, async (rpc) => {
      await holds(rpc, 109, await run(rpc, 109, true)); assert.ok((await rpc.hits(2)) > 0, 'the reserve was not asked');
    }));
}
// 2.9 of the sixth review: a server that came back short is counted by itself, not by its place. A always leaves out one author, B
// is right, and C, which takes the place of A, leaves it out the first time only: C has its two tries. Each program on servers of its own,
// so that the first answer of C goes to the program that is tested.
test('r6 2.9 the misses of a server are its own: the server that takes the place of one that missed twice has its own two tries', async () => {
  for (const who of ['js', 'py']) await scene({ ...PLAIN, servers: [{ by: MF, author_errors: { [OLD]: 1000 } }, { by: GS }, { by: MF, author_errors: { [OLD]: 1 } }] }, async (rpc) => {
    const r = who === 'js' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true });
    await truthful(rpc, 109, r, who); assert.ok((await rpc.hits(2)) > 0, `${who}: C was not asked`);
  });
});

// ---- 2.5 of the sixth review (Codex, 21 December), the command line: the countdown goes on from the moment the earlier question for the
// newest block went out, not from when its answer came; the times of the day go from the newest block both servers had, for the round at
// which the countdown ends; the first line has the time written in that block. The page: page.test.mjs.
const HM = (t) => new Date(t * 1000).toISOString().slice(11, 16);
test('r6 2.5 one server keeps its answer for the newest block 12 s: the command line holds no pause that began meanwhile', () =>
  scene({ ...PLAIN, tip: 131406515, offsets: [[0, 160990]], servers: [{ by: MF, hold_latest: 12 }, { by: GS }] }, async (rpc) => {
    const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true });
    assert.ok(listOf(cli.out ?? ''), JSON.stringify(cli)); assert.doesNotMatch(listOf(cli.out), /131567533-131568639/, cli.out);
    assert.match(cli.out, /  131567533-131568639  may have begun\n/, cli.out);         // in the list as one that may have begun, as in the table of the page
  }));
test('r6 2.5 the last 30 blocks each a second later than the one before: the command line counts the times of the day from the newest block', () => {
  // 30 s are a minute of the day less or more in every second row, so all of them are looked at
  const late = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [131406471 + i, i + 1]));
  return scene({ ...PLAIN, tip: 131406500, servers: [{ by: MF, bad_times: late }, { by: GS, bad_times: late }] }, async (rpc) => {
    const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true }), out = cli.out ?? JSON.stringify(cli), r = await js(rpc, 109, { fixed: true });
    const tipTime = (await rpc.time()) + 30, tip = await rpc.round(131406500), printed = [...out.matchAll(/^ {2}(\d\d:\d\d) UTC .* (\d+)-\d+$/gm)];
    assert.ok(r.pace > 0.32 && r.pace < 0.34, `the length of a round, over 900 rounds with 25 s more in them: ${r.pace}`); assert.ok(printed.length >= 8, out);
    for (const [, at, from] of printed) assert.equal(at, HM(tipTime + (Number(from) + 4 - tip) * r.pace), out);
    assert.match(out, new RegExp(`the newest block both servers had, 131406500, is in round ${tip}, at ${HM(tipTime)} UTC\\.`), out);      // at its own time
  });
});

test('r6 2.5 one server answers its first question with HTTP 500 and the second a second later: each program counts from the question to the other one, the earlier', async () => {
  for (const who of ['js', 'py']) await scene({ ...PLAIN, servers: [{ by: MF, fail_first: 1 }, { by: GS }] }, async (rpc) => {
    const r = who === 'js' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true });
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
    const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true }), out = cli.out ?? JSON.stringify(cli);
    assert.match(out, new RegExp(`^ {2}${want} UTC .* ${q.from}-${q.to}$`, 'm'), out);
  });
});

// 2.9 of the sixth review: the limit of the command line, from what it prints, against what it says of itself; the manual has the same
// number (schedule.test.mjs takes it from the code)
test('r6 2.9 the command line lists the first 12 pauses ahead and says so; the command holds no more, in the order of time, and its note says so (2.11, 11); the manual says that number', () =>
  scene(PLAIN, async (rpc) => {
    const cli = await python({ net: 'mainnet', cli: ['109', 'mainnet', '180'], rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true }), out = cli.out ?? JSON.stringify(cli);
    const printed = out.split('\n').filter((l) => /^ {2}\d\d:\d\d UTC /.test(l)), [, said] = out.match(/ahead by the forecast, the first (\d+):/) ?? [];
    assert.ok(said, `the command line does not say how many it lists: ${out}`); assert.equal(printed.length, Number(said), out);
    const pairs = (listOf(out)?.split(' ') ?? []).map((x) => Number(x.split('-')[0]));
    assert.ok(pairs.length > 0 && pairs.length <= Number(said), out); assert.deepEqual(pairs, [...pairs].sort((a, b) => a - b), 'the command in the order of time');
    // remainder 11: a pause of the list that the command leaves out, and one beyond the list that it holds; its note then says the limit
    const listed = printed.map((l) => Number(l.match(/ (\d+)-\d+$/)[1])), { NEED, TAKES } = await import('../chain.js');
    assert.ok(listed.some((x) => !pairs.includes(x)) && pairs.some((x) => !listed.includes(x)), `the case of remainder 11 is not there: ${out}`);
    const note = `The command holds only pauses whose first round is still ahead by the forecast and that hold ${TAKES} rounds or more, as wait-for-pause.sh needs with NEED=${NEED}. The script checks them again by the log of the node. Among the pauses of 180 s and longer, it holds the first ${said} such pauses in the order of time.`;
    assert.ok(out.split('\n').includes(note), `the command line does not print "${note}": ${out}`);
    const manual = readFileSync(new URL('../MANUAL.md', import.meta.url), 'utf8');
    for (const x of [`It lists the first ${said} pauses ahead`, `the first ${said} in the order of time`]) assert.ok(manual.includes(x), `MANUAL.md lacks "${x}"`);
  }));

// 2.10 of the fifth review: the newest block is read with its time now, so a chain whose times are all from before 2017 is refused there;
// blocks() keeps its own check, for a block of the window alone. Both servers give the same wrong time, so nothing differs.
test('r5 2.10 blocks() itself refuses a time from before 2017 that both servers give for one of the blocks, in both programs', async () => {
  const { Chain, NETWORKS } = await import('../chain.js'), H = PLAIN.tip - 30, bad = { bad_times: { [H - 5]: -300000000 } };      // the middle one of the ten
  const rpc = await fakeRpc({ ...PLAIN, servers: [{ by: MF, ...bad }, { by: GS, ...bad }] });
  try {
    rpc.use(NETWORKS); await assert.rejects(new Chain('mainnet').blocks(H - 9, H), /time of block \d+ that cannot be right/);
    const py = await python({ net: 'mainnet', blocks: [H - 9, H], rpc: rpc.urls, by: rpc.by, since: rpc.since });
    assert.match(py.error ?? JSON.stringify(py).slice(0, 200), /time of block \d+ that cannot be right/);
  } finally { rpc.stop(); }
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
  assert.equal(get(/^FORM=".* NEED=(\d+) /m), NEED, 'the NEED in the example of the script');
  assert.equal(Math.ceil((NEED * 1000) / fast) + clear + Math.floor((ahead + fast) / fast) + handoff, TAKES);
  assert.equal(TAKES, 657); assert.equal(Number(execFileSync('python3', ['-I', '-c', 'import sys; sys.path.insert(0, sys.argv[1]); import pauses; print(pauses.TAKES)', fileURLToPath(new URL('..', import.meta.url))], { encoding: 'utf8' })), 657);
});
test('r4 2.9 rounds without a block after H: both programs count from the round of the newest block, and the command line drops what is over', () =>
  scene({ ...PLAIN, tip: 131433441, offsets: [[0, 160990], [131433412, 161890]] }, async (rpc) => {
    const out = await run(rpc, 109), tip = await rpc.round(131433441);
    for (const [who, r] of Object.entries(out)) { assert.ok(!r.error, `${who}: ${r.error}`); assert.equal(r.tip, tip, `${who}: the newest round`); }
    const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, since: rpc.since }), pairs = listOf(cli.out ?? '')?.split(' ') ?? [];
    assert.ok(pairs.length > 0, cli.out); for (const p of pairs) assert.ok(Number(p.split('-')[0]) + 4 > tip, `${p} began before round ${tip}`);
  }));
test('r4 2.9 the command line prints no pause that began while it read the chain (1.1, finding 9)', () =>
  scene({ ...PLAIN, tip: 131406546, offsets: [[0, 160990]], servers: [{ by: MF, slow: 0.4 }, { by: GS, slow: 0.4 }] }, async (rpc) => {
    const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, since: rpc.since });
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

// ---- 2.1 of the fifth review, the checks of the newest blocks in height() (the lead's mutants, 21 December): one block with two times, and
// two newest blocks within LAG blocks but more than SKEW seconds apart by the times written in them
/** each program alone, one after the other, and how often it asked the third server, the reserve */
const alone = async (rpc, id) => {
  const out = {};
  for (const [who, f] of [['js', () => js(rpc, id, { fixed: true })], ['py', () => python({ net: 'mainnet', id, rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true })]]) {
    const before = await rpc.hits(2), r = await f(); out[who] = { r, reserve: (await rpc.hits(2)) - before };
  }
  return out;
};
test('r5 2.1 both servers give the same newest block, its times 3 s apart: both programs refuse, and no reserve is asked', () =>
  scene({ ...PLAIN, servers: [{ by: MF, bad_times: { [PLAIN.tip]: 3 } }, { by: GS }, { by: MF }] }, async (rpc) => {
    await refuse(rpc, 109, await run(rpc, 109, true), /disagree about the times of their newest blocks/); assert.equal(await rpc.hits(2), 0, 'a reserve was asked');
  }));
// the lead's check of the plan for 0.1.2: a leader whose clock is 5 s fast. A block has to be later than the one before it, so the blocks
// after its own keep that time until the real one has caught up: 16 blocks here. Ten blocks at one moment have more rounds than fit
// into it, and there are no pauses; with some of the blocks before them the times allow the true place
for (const [what, first, wrong] of [['the newest ten blocks at one moment: both programs refuse', 9, true], ['four of the newest ten before it: both programs take the true round', 5, false],
  ['the first group begins with it: 39 rounds do not fit into its times, and both programs refuse', 924, true]]) {
  test(`0.1.2 the lead: the clock of a leader 5 s fast, ${what}`, () => {
    const t = (b) => Math.floor((b + PLAIN.offsets[0][1]) * 0.3), from = PLAIN.tip - first, bad = { bad_times: {} };
    for (let b = from; b <= PLAIN.tip && t(b) < t(from) + 5; b++) bad.bad_times[b] = t(from) + 5 - t(b);
    return scene({ ...PLAIN, servers: [{ by: MF, ...bad }, { by: GS, ...bad }] }, async (rpc) => { const out = await run(rpc, 109); await (wrong ? refuse(rpc, 109, out, /^The times of blocks \d+-\d+ from the RPC lie too close together for so many rounds: the clock of a leader may be wrong\. MONwin gives no pauses from them\. Try again in a minute\.$/) : holds(rpc, 109, out)); });
  });
}
// The usual pace (the lead, after the twentieth review): there are pauses only while the network runs as it always did since 3 November. A stop, a slow
// stretch or a run of rounds without a block near the blocks that are read opens places that no search can rule out, so then there are none. First each
// group of blocks: 15 s at most. The ten around the end of the epoch stay the same until the next one begins, so there the message says half an hour
const SOON = 'Try again in a few minutes', LATER = 'Try again in half an hour, when the next epoch has begun', END = { ...BORDER, offsets: [[0, 162127]] };
for (const [where, chain, first, n, again] of [['the first group of blocks', PLAIN, OLD - 19, 40, SOON], ['the newest ten blocks', PLAIN, PLAIN.tip - 9, 10, SOON],
  ['the ten blocks around the end of the epoch', { ...END, tip: 131452999 }, 131449995, 10, LATER]]) {
  const x = chain.offsets[0][1], last = first + n - 1, at = first + n / 2, t = (b) => Math.floor((b + x) * 0.3), usual = t(last) - t(first);
  const STOOD = new RegExp(`^The network stood still or was very slow around block ${last}: ${n} blocks took (\\d+) s\\. MONwin gives no pauses now\\. ${again}\\.$`);
  test(`0.1.2 the lead: the network stood still among ${where}, for a minute or for an hour, with or without rounds that had no block: both programs refuse`, async () => {
    for (const [seconds, lost] of [[60, 0], [60, 50], [3600, 2500]]) await scene({ ...chain, halts: [[at, seconds]], offsets: [[0, x], [at, x + lost]] }, async (rpc) => {
      const out = await run(rpc, 109); await refuse(rpc, 109, out, STOOD); const s = Number(out.js.error.match(STOOD)[1]); assert.ok(Math.abs(s - (seconds + (n - 1 + lost) * 0.3)) <= 1, `${s} s`);
    });
  });
  test(`0.1.2 the lead: ${where} took 15 s: both programs take them, 16 s: they refuse`, async () => {
    for (const s of [15, 16]) await scene({ ...chain, halts: [[at, s - usual]] }, async (rpc) => { const out = await run(rpc, 109); await (s === 15 ? holds(rpc, 109, out) : refuse(rpc, 109, out, STOOD)); });
  });
}
// then the way from the middle of the first group to the first of the ten others: 0.6 s a block and 15 s more at most
for (const [what, chain, far, first, at, limit] of [
  ['the newest ten, 896 blocks on: 552.6 s', PLAIN, 900, PLAIN.tip - 9, PLAIN.tip - 400, 552],
  ['the newest ten, 146 blocks on, in a young epoch: 102.6 s', { ...PLAIN, tip: 131404999 + 174 }, 150, 131404999 + 165, 131404999 + 100, 102],
  ['the ten around the end of the epoch, 500 blocks on: 315 s', { ...END, tip: 131450400 }, 900, 131449995, 131449800, 315],
  ['the ten around the end of the epoch, 1000 blocks before: 615 s', { ...END, tip: 131451900 }, 900, 131449995, 131450500, 615]]) {
  test(`0.1.2 the usual pace, from the first group to ${what}: both programs take that, and refuse at a second more`, async () => {
    const old = chain.tip - far - 5, [a, z] = [Math.min(old, first), Math.max(old, first)], t = (b) => Math.floor((b + chain.offsets[0][1]) * 0.3), usual = t(z) - t(a);
    for (const more of [0, 1]) await scene({ ...chain, halts: [[at, limit + more - usual]] }, async (rpc) => {
      const out = await run(rpc, 109);
      await (more ? refuse(rpc, 109, out, new RegExp(`^The network stood still or was very slow between blocks ${a} and ${z}: ${z - a} blocks took ${limit + 1} s\\. MONwin gives no pauses now\\. ${SOON}\\.$`)) : holds(rpc, 109, out));
    });
  });
}
test('0.1.2 the shares of the stake: the sum of their squares 0.04 at most, and forty blocks fit no second place by chance; above it both programs refuse', async () => {
  const V = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8')).epochs[0].validators, STEP = 10n ** 24n;      // a million MON
  const sum = (more) => { const w = V.map(([id, , stake]) => Number(BigInt(stake) + (id === 97 ? more : 0n))), all = w.reduce((a, b) => a + b); return w.reduce((a, b) => a + (b / all) ** 2, 0); };
  let more = 0n; while (sum(more + STEP) <= 0.04) more += STEP;
  assert.ok(sum(0n) < 0.03 && sum(more) > 0.03999 && sum(more + STEP) < 0.04001, `${sum(0n)}, ${sum(more)}, ${sum(more + STEP)}`);
  await scene({ ...PLAIN, now: { 97: String(more) } }, async (rpc) => holds(rpc, 109, await run(rpc, 109)));
  await scene({ ...PLAIN, now: { 97: String(more + STEP) } }, async (rpc) => refuse(rpc, 109, await run(rpc, 109), /^A few validators hold so much of the stake of mainnet that the authors of blocks can fit two places of the schedule\. MONwin gives no pauses from it\. Look for a newer version of MONwin\.$/));
});
// ---- the first review of 0.1.2 (Codex, 24 December). 1.1 and 1.2: the first group was ten blocks, and the search for it ends at the first place that fits. In this
// chain the ten around the end of the epoch fit a place 92 rounds before their own too, though only 6 of the 16 rounds there had no block. The forty blocks around them
// fit their own place alone. With the wrong one the next epoch began 91 rounds early, and 69 validators got a pause with an own round inside, 145 one of 2247 rounds
{
  const LURE = { epoch: 2629, tip: 131449999 + 905, next: { 160: '20000000000000000000' }, offsets: [[0, 221318], [131449998, 221319], [131450000, 221320], [131450002, 221324]] }, WRONG = 131671221, OWN = 131671313;
  test('r19 1.1 ten blocks that fit a wrong place 92 rounds before their own: the forty around them do not, and the next epoch begins in the right round', async () => {
    const { place } = await import('../chain.js'), { Schedule } = await import('../schedule.js'), F = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8')).epochs[0];
    await scene({ ...LURE, since: [0, 161192] }, async (rpc) => {
      const set = new Schedule(F.validators.map(([id, key, stake]) => ({ id, key, stake: BigInt(stake) }))), time = (r) => Math.floor(r * 0.3), leads = (r, who) => set.leader(r) === who;
      const some = async (from, n) => { const out = []; for (let b = from; b < from + n; b++) { const r = await rpc.round(b); out.push({ b, t: time(r), author: set.leader(r) }); } return out; };
      const ten = await some(131449995, 10), forty = await some(131449980, 40), lo = OWN - 1000;
      const mid = await rpc.round(131449999), at = (blocks, k) => { const x = place(blocks, leads, lo, lo + 5000, true)[k]; return [x.least, x.most]; };
      assert.deepEqual(at(ten, 4), [mid - 91, mid - 91], 'the ten fit no wrong place, so this chain shows nothing'); assert.deepEqual(at(forty, 19), [mid, mid], 'the forty fit another place');
      for (const id of [145, 90, 109]) { const out = await run(rpc, id); await holds(rpc, id, out); assert.deepEqual(out.js.starts, [(await rpc.round(131449999)) + 5000]); }
    });
  });
  test('r19 1.2 the same blocks with the true place past the end of the search and the wrong one before it: nothing fits, and both programs refuse', () =>
    // at the wrong place the forty would begin in round WRONG - 15 or before, and the search goes on for all of the 68 rounds that they can reach from there
    scene({ ...LURE, since: [131449980, WRONG - 15 + 68 - 300000] }, async (rpc) => refuse(rpc, 106, await run(rpc, 106), /^The authors of blocks 131449980-131450019 do not fit one place of the schedule .* look for a newer version of MONwin\.$/)));
  test('0.1.2 the ten around the end of the epoch fit a second place 92 rounds before their own, seen from 900 blocks on: both programs refuse, and take neither', () =>
    scene({ ...LURE, tip: LURE.tip + 900 }, async (rpc) => refuse(rpc, 106, await run(rpc, 106), /^The authors of blocks 131449995-131450004 do not fit one place of the schedule /)));
}
// The chains of both reviews of 0.1.2, with the true stakes of three epochs in a row: a stop, a slow stretch or hundreds of rounds without a block near the blocks that are
// read, or a stake in few hands. Each of them led ccc3e40 or f238359 to pauses with an own round inside. B is the last block of the epoch, the numbers are counted from it
{
  const F = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8')).epochs[0], STAKES = JSON.parse(readFileSync(new URL('./fixtures/stakes-2667.json', import.meta.url), 'utf8')).stakes;
  const change = (e, more = {}) => Object.fromEntries(F.validators.map(([id, , w]) => [id, String(BigInt(STAKES[e][id]) + BigInt(more[id] ?? 0) - BigInt(w))])), M = 10n ** 27n;      // a billion MON
  const both = async (scenario, id, why, more) => scene({ since: [133300000, 133461653], now: change(2667, more), next: change(2668, more), later: change(2669), ...scenario }, async (rpc) => refuse(rpc, id, await run(rpc, id), why));
  const GROUP = /^The network stood still or was very slow around block \d+: 40 blocks took (18|2[345]) s\. .* a few minutes\.$/, TEN = /^The network stood still or was very slow around block \d+: 10 blocks took \d{4,5} s\. .* when the next epoch has begun\.$/;
  const WAY = /^The network stood still or was very slow between blocks \d+ and \d+: \d{3} blocks took \d{5} s\. .* a few minutes\.$/, FEW = /^A few validators hold so much of the stake /;
  // rounds without a block since the known one, then before each of the blocks from B-3 on so many of them, and so many seconds more
  for (const [what, epoch, id, after, s, holes, more, why] of [
    ['halt', 2709, 202, 905, 1869, [], [12], GROUP], ['empty', 2667, 233, 905, 602, [1, 6, 0, 0, 2, 1], [1, 5, 0, 0, 1, 1], GROUP], ['upper', 3985, 69, 905, 300176, [0, 1, 8, 1, 0, 1, 0, 1], [0, 1, 5, 1, 0, 1, 0, 1], GROUP],
    ['long', 2667, 111, 1200, 0, [3500, 3500, 3500, 3500], [2450, 2450, 2450, 2450], TEN], ['future', 2667, 162, 100, 0, [2900, 2900, 2900, 2900, 800, 800, 800, 800, 800], [2610, 2610, 2610, 2610, 720, 720, 720, 720, 720], TEN]]) {
    test(`r19 1.1 to 1.3 the chain "${what}" of the review: both programs refuse`, () => {
      const B = 50000 * epoch - 1, offsets = [[0, 161653], [B - 45000, 161653 + s]], halts = [];
      for (let i = 0; i < 9; i++) { if (holes[i]) offsets.push([B - 3 + i, offsets.at(-1)[1] + holes[i]]); if (more[i]) halts.push([B - 3 + i, more[i]]); }
      return both({ epoch, tip: B + after, offsets, halts }, id, why);
    });
  }
  // the rounds minus the blocks from a block on
  for (const [what, epoch, id, after, step, more, why, stakes] of [
    ['tailfast', 2667, 91, 30, 0.3, [[1, 166697], [2, 166776], [3, 166828], [4, 166865], [5, 167007], [22, 167016], [23, 167019], [25, 167029], [26, 167033], [27, 167039], [28, 167042], [30, 167046]], TEN],
    ['shift', 3641, 113, 727, 0.25, [[-43000, 461654], [-178, 461664], [-177, 461666], [-174, 461668], [-173, 461671], [-171, 461674], [-170, 461676], [-169, 461677], [-168, 461678], [-167, 461679], [-166, 461682], [-164, 461685], [-163, 461687],
      [-4, 461963], [-3, 461966], [-2, 461971], [-1, 461977], [1, 461986], [2, 461987], [3, 461999], [4, 462005], [5, 462008], [718, 462011]], GROUP],
    ['pure', 2667, 6, 111, 0.3, [[-43000, 162447], [-400, 461910], [-3, 461916], [-1, 461921], [0, 461922], [1, 461923], [2, 461924], [3, 461926], [4, 461928], [5, 461941], [103, 461942], [105, 461944], [106, 461949], [107, 461951], [108, 461953],
      [109, 461955], [110, 461957], [111, 461981]], WAY],
    ['far60-50-20', 2671, 22, 905, 0.3, [[-43000, 421887], [-12, 421889], [-11, 421890], [-9, 421892], [-7, 421893], [-3, 421895], [-2, 421896], [0, 421897], [2, 421901], [6, 421902], [7, 421903], [10, 421905], [13, 421906], [14, 421907]], FEW, { 97: 6n * M, 165: 5n * M, 102: 2n * M }],
    ['low', 4991, 182, 910, 0.25, [[-43000, 161651], [-5, 161652], [-2, 161655], [-1, 161657], [0, 161660], [1, 161667], [3, 161672], [5, 161675], [6, 161684]], GROUP]]) {
    test(`r20 1 the chain "${what}" of the review: both programs refuse`, () => {
      const B = 50000 * epoch - 1; return both({ epoch, tip: B + after, round_seconds: step, offsets: [[0, Math.min(161653, more[0][1])], ...more.map(([b, x]) => [B + b, x])] }, id, why, stakes);
    });
  }
}
test('r19 1.3 5000 rounds without a block before the last blocks of the epoch, while the next one is not known yet: the newest block could be in it, but that is far from the usual pace, and both programs refuse', async () => {
  // block H is one of the last of the epoch; with 4979 rounds the newest block is right in the first round in which the next one can begin
  for (const lost of [4979, 6000]) await scene({ ...BORDER, offsets: [[0, 162127], [131449700, 162127 + lost]], tip: 131450020 }, async (rpc) => refuse(rpc, 109, await run(rpc, 109), /^The network stood still or was very slow between blocks 131449115 and 131450011: 896 blocks took \d{4} s\. /));
});
test('r19 2, r20 4 the network stood still for an hour between the first group and the newest ten, which both came at the usual pace, 150, 400 or 900 blocks apart: both programs refuse, and say so', async () => {
  for (const [tip, n] of [[131405200, 146], [131405500, 396], [131405940, 896]]) await scene({ ...PLAIN, tip, halts: [[tip - 100, 3600]] }, async (rpc) =>
    refuse(rpc, 109, await run(rpc, 109), new RegExp(`^The network stood still or was very slow between blocks ${tip - 9 - n} and ${tip - 9}: ${n} blocks took 3[678]\\d\\d s\\. MONwin gives no pauses now\\. ${SOON}\\.$`)));
});
test('0.1.2 the middle block of the first group is earlier than the first one by the times in the headers that are read: both programs refuse', () =>
  scene({ ...PLAIN, servers: [MF, GS].map((by) => ({ by, bad_times: { [OLD]: -20 } })) }, async (rpc) => refuse(rpc, 109, await run(rpc, 109), new RegExp(`^The times of blocks ${OLD - 19}-${OLD + 20} from the RPC go back\\. MONwin gives no pauses from it\\.$`))));
test('0.1.2 each program reads three headers of each group of blocks from both servers, the first, the middle and the last, and no others', async () => {
  // the first group, the ten around the end of the epoch and the newest ten
  const tip = 131451999, B = 131449999, old = tip - 905, read = [B - 4, B, B + 5, old - 19, old, old + 20, tip - 9, tip - 5, tip];
  for (const who of ['js', 'py']) await scene({ ...BORDER, tip }, async (rpc) => {
    const r = who === 'js' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true });
    await truthful(rpc, 109, r, who); for (const i of [0, 1]) assert.deepEqual(await rpc.headers(i), read, `${who}, server ${i + 1}`);
  });
});

test('r5 2.1 a server 40 blocks behind the other, 12 s by the times of the two blocks: each program puts a reserve in its place; 5 blocks, 1.5 s: it stays', async () => {
  for (const [lag, asks] of [[40, true], [5, false]]) {
    await scene({ ...PLAIN, tip: 131406000, servers: [{ by: MF, lag }, { by: GS }, { by: MF }] }, async (rpc) => {   // PLAIN is 11 rounds into its epoch
      for (const [who, { r, reserve }] of Object.entries(await alone(rpc, 109))) {
        await truthful(rpc, 109, r, `${who}, ${lag} blocks behind:`); assert.equal(reserve > 0, asks, `${who}, ${lag} blocks behind: ${reserve} requests to the reserve`);
      }
    });
  }
});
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
  // the first server gives no author of one block in its first answer about it: the blocks are read again after a second
  scene({ ...PLAIN, servers: [{ by: MF, author_errors: { [OLD]: 1 } }, { by: GS }] }, async (rpc) => {
    const { findPauses, NETWORKS } = await import('../chain.js'), random = Math.random; rpc.use(NETWORKS);
    const real = globalThis.fetch, A = rpc.urls[0], asks = `"0x${OLD.toString(16)}"]`; let short = false;
    globalThis.fetch = async (url, o) => { const res = await real(url, o); if (String(url) === A && String(o?.body).includes('0xfbacb0be') && String(o?.body).includes(asks)) short = true; return res; };
    try {
      Math.random = () => 0.999999; const stop = new AbortController(), q = findPauses('mainnet', 109, () => {}, { signal: stop.signal }); Math.random = random;
      for (let i = 0; i < 100 && !short; i++) await new Promise((ok) => setTimeout(ok, 50));
      assert.ok(short, 'the first server was not asked about that author'); await new Promise((ok) => setTimeout(ok, 300)); stop.abort();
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
// stays for the whole reading (told), also from a server that gave its place; the newest block is never below block H; the pair that reads
// it by its number is the one that told its newest blocks, and that read comes last. The servers count their answers, so each program, and
// the command line, has servers of its own.
{
  const AFTER = { ...PLAIN, tip: 131433441, offsets: [[0, 160990], [131433412, 161890]] }, OVER = '131594446-131595281';
  const each = async (scenario, f) => {                            // each program on servers of its own, the pair fixed
    for (const who of ['js', 'py']) await scene(scenario, async (rpc) => f(who, rpc, who === 'js' ? await js(rpc, 109, { fixed: true }) : await python({ net: 'mainnet', id: 109, rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true })));
  };
  const fresh = async (scenario) => {                              // the newest round of the chain, and the command line holds no pause that is over
    await each(scenario, async (who, rpc, r) => { assert.ok(!r.error, `${who}: ${r.error}`); assert.equal(r.tip, await rpc.round(131433441), `${who}: the newest round`); });
    await scene(scenario, async (rpc) => {
      const cli = await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true }), pairs = listOf(cli.out ?? '')?.split(' ') ?? [];
      assert.ok(pairs.length > 0, JSON.stringify(cli)); assert.ok(!pairs.includes(OVER), `the command holds ${OVER}, which ended before the newest block`);
      assert.equal(pairs[0], '131595779-131596704', cli.out);
    });
  };
  test('r7 2.3 A: both servers say a newer block, then step back below block H: both programs refuse', () =>
    each({ ...PLAIN, tip: 131406001, offsets: [[0, 160990], [131405972, 161790]], servers: [MF, GS].map((by) => ({ by, old_latest: 1, retreat: [1, 31] })) }, async (who, rpc, r) => {
      assert.ok(!r.hang, `${who}: the search did not end`); assert.ok(r.error, `${who} gave an answer instead of refusing`);
      assert.match(r.error, /The newest block that the RPC gives, 131405970, is older than block 131405971/, `${who}: ${r.error}`);
    }));
  // a pair 30 blocks behind tells block 131433411, and one of the two gives its place: at the first group of blocks, or at the ten
  // newest ones, in either place of the pair. The new pair says again what its newest blocks are, and they are ahead
  for (const [what, block] of [['the first blocks are read', 131432506], ['the newest blocks are read', 131433406]]) for (const first of [true, false]) {
    test(`r7 2.3 C: a server of a pair 30 blocks behind, in the ${first ? 'first' : 'second'} place, gives its place while ${what}: the newest block is read again by the pair that the reading ends with`, () => {
      const pair = [{ by: MF, lag: 30 }, { by: GS, lag: 30 }]; pair[first ? 0 : 1].fail_block = { [block]: 2 };
      return fresh({ ...AFTER, servers: [...pair, { by: MF }, { by: 'other 2' }] });
    });
  }
}

// ---- 2.2 and 2.4 of the seventh review (Codex, 21 December): every newest block told in a reading counts, each in its own direction. The
// early bound, from the highest of them, takes pauses out of the list and the command; the late bound, from the newest block that both
// servers gave by its number, runs the countdown. The command line here, the page in page.test.mjs
{
  const cli = async (rpc) => (await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true })).out ?? '';
  const pausesOf = (out) => listOf(out)?.split(' ') ?? [];
  test('r7 2.2 sync15: a server 16 blocks and 5 s behind, the other already at the start of a pause: the command leaves it out, and the list says it may have begun', () =>
    scene({ ...PLAIN, tip: 131448530, offsets: [[0, 160990]], servers: [{ by: MF, lag: 16 }, { by: GS }] }, async (rpc) => {
      const out = await cli(rpc);
      assert.ok(!pausesOf(out).includes('131609516-131610596'), out); assert.match(out, /  131609516-131610596  may have begun\n/, out);
      assert.match(out, /The newest round is uncertain by [45] s or more\./, out);
    }));
  // 2.3 A of the review above block H: both servers step back 10 blocks at the second question, still above block H. No refusal, but the
  // early bound keeps the block told at the first question, and the line says so
  test('r7 2.3 A above block H: both servers step back 10 blocks at the second question: the reading holds, and the newest round is known only to some seconds', () =>
    scene({ ...PLAIN, tip: 131406001, offsets: [[0, 160990], [131405972, 161790]], servers: [{ by: MF, new_by_number: 1, retreat: [1, 10] }, { by: GS, new_by_number: 1, retreat: [1, 10] }] }, async (rpc) => {
      const out = await cli(rpc);
      assert.ok(listOf(out), out); assert.match(out, /the newest block both servers had, 131405991, is in round 131567781, at /, out);
      assert.match(out, /The newest round is uncertain by [34] s or more\./, out);
    }));
}

// bounds() on small examples (test_pauses.py has the same): early from the highest block, with the fewest rounds it can have, counted on from
// its question by the larger clock; late from the later of the two servers of the pair to tell a block as high as the newest one, counted on
// from that answer by the smaller clock
test('r7 2.2 bounds() on small examples', async () => {
  const { bounds } = await import('../chain.js');
  const o = (s, b, sent, came) => ({ s, b, t: 0, sent: { at: sent, mono: sent * 1000 }, came: { at: came, mono: came * 1000 } });
  const near = (x, y, what) => assert.ok(Math.abs(x - y) < 1e-6, `${what}: ${x}, not ${y}`);
  let b = bounds([o('A', 10, 0, 1), o('B', 10, 0, 2)], ['A', 'B'], 100, 10, 0.5, { at: 3, mono: 3000 });
  near(b.early, 106, 'early from the question, 3 s'); near(b.late, 102, 'late from the later answer, 1 s');
  b = bounds([o('A', 10, 0, 1), o('B', 12, 0, 2)], ['A', 'B'], 100, 10, 0.5, { at: 3, mono: 3000 });
  near(b.early, 108, 'a block 2 higher: 100 + 2 rounds, counted on 3 s'); near(b.late, 102, 'and as high as the newest one for late');
  b = bounds([o('A', 10, 0, 1), o('B', 10, 0, 1), o('C', 110, 0, 1)], ['A', 'B'], 100, 10, 0.5, { at: 1, mono: 1000 });
  near(b.early, 202, 'a server not in the pair counts for early'); near(b.late, 100, 'and not for late');
  b = bounds([o('A', 10, 0, 1), o('B', 10, 0, 1)], ['A', 'B'], 100, 10, 0.5, { at: 11, mono: 3000 });
  near(b.early, 122, 'early by the larger clock: 11 s'); near(b.late, 104, 'late by the smaller clock: 2 s');
  b = bounds([o('A', 9, 0, 1), o('A', 10, 2, 3), o('B', 10, 0, 1)], ['A', 'B'], 100, 10, 0.5, { at: 4, mono: 4000 });
  near(b.late, 102, 'late: the first answer of A as high as the newest block, the later of the two servers');
  b = bounds([o('A', 10, 0, 1), o('A', 10, 2, 3), o('B', 10, 0, 2)], ['A', 'B'], 100, 10, 0.5, { at: 4, mono: 4000 });
  near(b.late, 104, 'late: the first answer of each server, not its last');
  // each bound by its own length of a round: early by the shortest, late by the longest that whole seconds allow
  b = bounds([o('A', 10, 0, 1), o('B', 10, 0, 2)], ['A', 'B'], 100, 10, 0.5, { at: 3, mono: 3000 }, 0.25, 1);
  near(b.early, 112, 'early: 3 s at 0.25 s a round'); near(b.late, 101, 'late: 1 s at 1 s a round');
});

// place() on small examples (test_pauses.py has the same): blocks by authors that are letters, and who leads which round from round 0 on
test('0.1.2 place() on small examples: every round that the authors and the times allow, and no other', async () => {
  const { place } = await import('../chain.js');
  // led: the leader of each round; who: the authors, one a block; seconds: between the first block and the last by their times
  const at = (led, who, seconds, lo = 0, hi = led.length, near) => {
    const out = place([...who].map((author, i) => ({ b: i, t: i === who.length - 1 ? seconds : 0, author })), (r, x) => led[r] === x, lo, hi, near);
    return out && out.map((x) => (x.least === x.most ? x.least : [x.least, x.most]));
  };
  assert.deepEqual(at('ABCDE', 'ABCDE', 0), [0, 1, 2, 3, 4], 'a block in every round');
  assert.deepEqual(at('ABxCxxDE', 'ABCDE', 0), [0, 1, 3, 6, 7], 'three rounds without a block');
  assert.deepEqual(at('ABxxxxxxCD', 'ABCD', 1), [0, 1, 8, 9], 'six rounds without a block: no number of them is too many');
  assert.deepEqual(at('ABCCDE', 'ABCDE', 0), [0, 1, [2, 3], 4, 5], 'one leader twice in a row: its block can stand in either round, and the others in one');
  assert.deepEqual(at('AABCD', 'ABCD', 0), [[0, 1], 2, 3, 4], 'the first one too'); assert.deepEqual(at('ABCDD', 'ABCD', 0), [0, 1, 2, [3, 4]], 'and the last one');
  assert.deepEqual(at('AACBB', 'ACB', 0), [[0, 1], 2, [3, 4]], 'both ends');
  assert.deepEqual(at('ABABAB', 'AB', 1), [[0, 4], [1, 5]], 'every place counts, not only the first');
  assert.deepEqual(at('ABxxxxxxAB', 'AB', 0), [[0, 8], [1, 9]], 'two places 8 rounds apart, as far as these blocks can reach'); assert.equal(at('ABxxxxxxxAB', 'AB', 0), null, '9 rounds apart they are two places, and that is no answer');
  assert.deepEqual(at('ABxxxxxxxAB', 'AB', 0, 0, 11, true), [0, 1], 'with near the search ends 8 rounds after the first one'); assert.deepEqual(at('ABxxxxxxABAB', 'AB', 0, 0, 12, true), [[0, 8], [1, 11]], 'and takes in what begins no further');
  assert.deepEqual(at('ABxxxxxxxAB', 'AB', 0, 0, 8, true), [0, 1], 'the first way 8 rounds before the end of the search'); assert.equal(at('ABxxxxxxxAB', 'AB', 0, 0, 7, true), null, '7 rounds before it: another way could begin past the end');
  assert.equal(at('ABCDE', 'ACB', 0), null, 'another order'); assert.equal(at('ABCDE', 'ABz', 0), null, 'an author that leads none of the rounds'); assert.equal(at('ABCDE', 'AAB', 0), null, 'two blocks do not share a round');
  // a round lasts 0.25 s at least, and the times of two blocks can hide 2 s: 8 rounds from the first block to the last with times that are
  // the same, 12 a second apart
  assert.deepEqual(at('AxxxxxxxB', 'AB', 0), [0, 8], '8 rounds in 0 s'); assert.equal(at('AxxxxxxxxB', 'AB', 0), null, '9 rounds in 0 s');
  assert.deepEqual(at('AxxxxxxxxxxxB', 'AB', 1), [0, 12], '12 rounds in 1 s'); assert.equal(at('AxxxxxxxxxxxxB', 'AB', 1), null, '13 rounds in 1 s');
  // lo and hi are for the first block alone
  assert.equal(at('ABCxx', 'ABC', 0, 1), null, 'before lo'); assert.deepEqual(at('xxABC', 'ABC', 0, 0, 2), [2, 3, 4], 'at hi, the others after it'); assert.equal(at('xxABC', 'ABC', 0, 0, 1), null, 'past hi');
});

// ---- 2.5 of the seventh review: the command line counts a length from the start shown, rounds it as the page does, and prints no pair
// without a round after that start, nor one that is over
{
  const rows = (out) => [...out.matchAll(/^ {2}\d\d:\d\d UTC +(\d+) min (\d\d) s +(\d+)-(\d+)/gm)].map(([, m, s, a, b]) => ({ s: Number(m) * 60 + Number(s), a: Number(a), b: Number(b) }));
  test('r7 2.5 PLAIN, 228: 131579376-131580176 is not a pause of 240 s; among those of 180 s it lasts 3 min 59 s, as on the page', () =>
    scene(PLAIN, async (rpc) => {
      for (const [short, has] of [['240', false], ['180', true]]) {
        const out = (await python({ net: 'mainnet', cli: ['228', 'mainnet', short], rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true })).out ?? '';
        const row = rows(out).find((x) => x.a === 131579376 && x.b === 131580176);
        assert.equal(Boolean(row), has, `${short}: ${out}`); if (row) assert.equal(row.s, 239, out);
      }
    }));
  test('r8 2.7 PLAIN, 221: 131613300-131614319 lasts 1015 rounds of 0.3 s, 304.5 s: 5 min 05 s, a half rounded up as on the page', () =>
    scene(PLAIN, async (rpc) => {
      const out = (await python({ net: 'mainnet', cli: ['221', 'mainnet', '300'], rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true })).out ?? '', r = await js(rpc, 221, { fixed: true });
      const p = r.pauses.find((x) => x.from === 131613300 && x.to === 131614319); assert.equal((p.to - p.from - 4) * r.pace, 304.5); assert.equal(Math.round(304.5), 305);      // span() of page.js
      assert.equal(rows(out).find((x) => x.a === 131613300 && x.b === 131614319)?.s, 305, out);
    }));
  // the network stood still for three minutes between the first group of blocks and the newest ten, 900 rounds apart: 0.5 s a round
  test('r7 2.5 0.5 s a round, 97, pauses of 1 s: no pair without a round after its start shown, and none that is over', () =>
    scene({ ...PLAIN, tip: PLAIN.tip + 166, halts: [[PLAIN.tip - 234, 180]] }, async (rpc) => {
      const out = (await python({ net: 'mainnet', cli: ['97', 'mainnet', '1'], rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true })).out ?? '', tip = await rpc.round(PLAIN.tip + 166);
      assert.ok(rows(out).length > 0, out); assert.ok(rows(out).every((x) => x.b > x.a + 4 && x.b > tip), out);
      assert.doesNotMatch(out, /131566195-131566196/, out);
    }));
}

// the lead's check of commit 3: what a server told counts for the early bound also once it gave its place (the page: page.test.mjs)
test('r7 2.2 the lead: the fastest server tells a block past the start of a pause, then gives its place: the pause is not in the command', () =>
  // as on the page: A 60 blocks ahead of B and C, whose clocks are 15 s ahead; their newest round 50 rounds, 15 s, before 131567533
  scene({ ...PLAIN, tip: 131406553, offsets: [[0, 160990]], servers: [{ by: MF, fail_block: { 131405588: 2 } }, { by: GS, lag: 60, time_shift: 15 }, { by: MF, lag: 60, time_shift: 15 }] }, async (rpc) => {
    const out = (await python({ net: 'mainnet', cli: ['109'], rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true })).out ?? '';
    assert.match(out, /the newest block both servers had, 131406493, is in round 131567483, at /, out);
    assert.ok(listOf(out), out); assert.doesNotMatch(listOf(out), /131567533-131568639/, out); assert.match(out, /  131567533-131568639  may have begun\n/, out);
  }));

// ---- 2.7 of the seventh review (Codex, 21 December): an error whose message is no string, and a call that the answer leaves out, are a
// miss of that call alone, as an error is. A server gives a time of a block that differs from the other's, and in the same answer such an
// error, or no answer, for another one: what both gave is compared first, so the two are refused, and no reserve is asked
const FORMS = { badmsg: 'an error whose message is no string', omitted: 'no answer at all', both: 'an error beside a right result' };
for (const kind of Object.keys(FORMS)) {
  for (const first of [true, false]) {
    const bad = { by: MF, bad_times: { [OLD - 19]: 1 }, error_items: { [OLD]: kind } }, good = { by: GS };
    test(`r7 2.7 a time of a block that differs, and ${FORMS[kind]} for another one in the same answer${first ? '' : ', in the other order'}: both programs refuse, and no reserve is asked`, () =>
      scene({ ...PLAIN, servers: [...(first ? [bad, good] : [good, bad]), { by: MF }] }, async (rpc) => {
        await refuse(rpc, 109, await run(rpc, 109, true), /disagree about blocks/); assert.equal(await rpc.hits(2), 0, 'a reserve was asked');
      }));
  }
  // with nothing else wrong it is a miss: the server has its second try, then gives its place, and the answer is right
  test(`r7 2.7 ${FORMS[kind]} for one block alone, in every answer of one server: it has its second try, then gives its place, and the answer is right`, () =>
    scene({ ...PLAIN, servers: [{ by: MF, error_items: { [OLD]: kind } }, { by: GS }, { by: MF }] }, async (rpc) => {
      await holds(rpc, 109, await run(rpc, 109, true)); assert.ok((await rpc.hits(2)) > 0, 'the reserve was not asked');
    }));
  // on every server: the reading fails and says what the last server did, in the same words in both programs
  test(`r7 2.7 ${FORMS[kind]} for one block on every server: both programs refuse, with the same reason`, () =>
    scene({ ...PLAIN, servers: [MF, GS, MF].map((by) => ({ by, error_items: { [OLD]: kind } })) }, async (rpc) => {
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

// the lead's check of 22 December and 2.7 of the eighth review: the length of a round is measured over 900 blocks, and over 400 or 150 where the
// epoch is too young for more: the two lengths that whole seconds allow are 2 s apart over the rounds measured
for (const [age, n] of [[924, 900], [923, 400], [424, 400], [423, 150]]) test(`r7 2.4 the lead, r8 2.7: the newest block ${age} blocks into its epoch: both programs measure the length of a round over ${n} blocks, and agree on it`, () =>
  scene({ ...PLAIN, tip: 131404999 + age }, async (rpc) => {
    const out = await run(rpc, 109, true); await holds(rpc, 109, out);
    for (const [who, r] of Object.entries(out)) {
      assert.ok(r.fast < r.pace && r.pace < r.slow, `${who}: ${r.fast}, ${r.pace}, ${r.slow}`);
      assert.ok(Math.abs(r.slow - r.fast - 2 / n) < 1e-9, `${who}: the two lengths are ${r.slow - r.fast} s apart, not 2 s over ${n} rounds`);
    }
  }));

// 2.1 to 2.5 of the eighth review (Codex, 22 December): the command line forecasts too. It says so under the times it prints, and the doubt
// about the newest round, 12 blocks of 0.3 s here, as "or more" in whole seconds rounded down; without a pause to list there is no time to warn of
test('r8 2.4 the command line: under its times that they are a forecast and that the script runs the command, the doubt rounded down and "or more"; nothing of the times when it lists none', async () => {
  const warn = /^These times are a forecast, to the minute\. Do not restart by them: wait-for-pause\.sh goes by the round in the log of the node and runs your command when the pause has begun\.$/m;
  const said = (rpc, id) => python({ net: 'mainnet', cli: [id], rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true }).then((c) => c.out ?? JSON.stringify(c));
  await scene({ ...PLAIN, tip: PLAIN.tip + 60, servers: [{ by: MF, lag: 12 }, { by: GS }] }, async (rpc) => {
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
    const out = (await python({ net: 'mainnet', cli: ['14'], rpc: rpc.urls, by: rpc.by, since: rpc.since, fixed: true })).out ?? '', two = out.trimEnd().split('\n').slice(-2), list = listOf(out);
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
