// node --test        No network needed: the real sets and rounds are in fixtures.json
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Schedule, draw, pauses } from '../schedule.js';
import { NETWORKS, findRound, packCalls, unpackResults } from '../chain.js';
const F = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url)));
test('the random draw is the one of rand_chacha', () => { for (const [round, hex] of F.draws) assert.equal(draw(round).toString(16).padStart(64, '0'), hex); });
for (const f of F.epochs) test(`${f.network}, epoch ${f.epoch}: the rounds of validator ${f.id} as the network had them`, () => {
  const s = new Schedule(f.validators.map(([id, key, stake]) => ({ id, key, stake: BigInt(stake) })));
  assert.deepEqual(s.roundsOf(f.id, f.rounds[0], f.rounds.at(-1) + 1), f.rounds);
  for (const r of f.rounds.slice(0, 20)) assert.equal(s.leader(r), f.id);
});
test('one wei more in one stake gives another schedule', () => {
  const f = F.epochs[0], s = new Schedule(f.validators.map(([id, key, stake], i) => ({ id, key, stake: BigInt(stake) + (i === 5 ? 1n : 0n) })));
  assert.notDeepEqual(s.roundsOf(f.id, f.rounds[0], f.rounds.at(-1) + 1), f.rounds);
});
test('pauses', () => {
  assert.deepEqual(pauses([10, 20, 500, 505, 1200], 400), [{ from: 20, to: 500 }, { from: 505, to: 1200 }]);
  assert.deepEqual(pauses([10], 1), []); assert.deepEqual(pauses([], 1), []);
});
test('the round of a block is found from its authors', async () => {
  const f = F.epochs[0], s = new Schedule(f.validators.map(([id, key, stake]) => ({ id, key, stake: BigInt(stake) }))), from = f.rounds[0];
  let twice = 0;
  for (let R = from; R < from + 400; R++) {
    const row = Array.from({ length: 10 }, (_, i) => s.leader(R + i));
    if (row[0] === s.leader(R - 1) || row[0] === s.leader(R - 2)) twice++; else if (R % 20) continue;      // all the tricky ones, some of the others
    assert.equal(await findRound(row, s, R - 37), R);                                  // no round skipped
    assert.equal(await findRound([...row.slice(0, 4), ...Array.from({ length: 6 }, (_, i) => s.leader(R + 6 + i))], s, R + 25), R);   // two rounds skipped
  }
  assert.ok(twice > 5, 'the tricky case is in the data');
});
test('many calls in one', () => {
  const data = packCalls(['0x2b6d639a' + '0'.repeat(62) + '6d', '0x757991a8']);
  assert.equal((data.length - 10) % 64, 0); assert.equal(data.slice(0, 10), '0x82ad56cb');
  const w = (n) => n.toString(16).padStart(64, '0'), answer = '0x' + [32, 2, 64, 192, 1, 64, 32, 7, 1, 64, 64, 8, 9].map(w).join('');
  assert.deepEqual(unpackResults(answer), ['0x' + w(7), '0x' + w(8) + w(9)]);
  assert.throws(() => unpackResults('0x' + [32, 1, 32, 0, 64, 0].map(w).join('')), /failed/);
});
test('the README names exactly the servers that the page calls', () => {
  const text = readFileSync(new URL('../README.md', import.meta.url), 'utf8').match(/connect-src`:\n\n```text\n([^`]+)```/)[1].trim().split('\n');
  assert.deepEqual(text, ["'self'", ...Object.values(NETWORKS).flatMap((n) => n.rpc)]);            // 'self' is for the list of names
});
