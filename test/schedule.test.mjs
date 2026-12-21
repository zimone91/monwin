// node --test        No network needed: the real sets and rounds are in fixtures.json
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Schedule, draw, pauses } from '../schedule.js';
import * as chain from '../chain.js';
const { NETWORKS, packCalls, unpackResults } = chain;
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
test('many calls in one', () => {
  const data = packCalls(['0x2b6d639a' + '0'.repeat(62) + '6d', '0x757991a8']);
  assert.equal((data.length - 10) % 64, 0); assert.equal(data.slice(0, 10), '0x82ad56cb');
  const w = (n) => n.toString(16).padStart(64, '0'), answer = '0x' + [32, 2, 64, 192, 1, 64, 32, 7, 1, 64, 64, 8, 9].map(w).join('');
  assert.deepEqual(unpackResults(answer), ['0x' + w(7), '0x' + w(8) + w(9)]);
  assert.throws(() => unpackResults('0x' + [32, 1, 32, 0, 64, 0].map(w).join('')), /failed/);
  // С: the places and the flag that the layout fixes (Codex, second review): a wrong offset of the list or of the data, a flag that is not 0 or 1
  for (const bad of [[0, 1, 32, 1, 0, 32, 7], [32, 1, 32, 2, 64, 32, 7], [32, 1, 32, 1, 96, 32, 7, 7]]) assert.throws(() => unpackResults('0x' + bad.map(w).join('')), /cannot be read/, String(bad));
  // № 12 (third review): one result read twice through two places, a gap before a result, a tail after the last one
  for (const bad of [[0, 1, 32, 1, 64, 32, 7], [32, 2, 64, 64, 1, 64, 32, 7], [32, 1, 64, 99, 1, 64, 32, 7], [32, 1, 32, 1, 64, 32, 7, 9]]) assert.throws(() => unpackResults('0x' + bad.map(w).join('')), /cannot be read/, String(bad));
  // № 12 of the fourth review: a result of 33 bytes fills two words, and the next one begins after both
  const odd = '0x' + [32, 2, 64, 224, 1, 64, 33].map(w).join('') + 'ab'.repeat(33) + '0'.repeat(62) + [1, 64, 32].map(w).join('') + 'cd'.repeat(32);
  assert.deepEqual(unpackResults(odd), ['0x' + 'ab'.repeat(33), '0x' + 'cd'.repeat(32)]);
});
test('the README names exactly the servers that the page calls', () => {
  const text = readFileSync(new URL('../README.md', import.meta.url), 'utf8').match(/connect-src`:\n\n```text\n([^`]+)```/)[1].trim().split('\n');
  assert.deepEqual(text, ["'self'", ...Object.values(NETWORKS).flatMap((n) => n.rpc)]);            // 'self' is for the list of names
});
test('the README and the page promise nothing that the code does not keep (review of c98b498)', () => {
  const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8'), readme = read('README.md'), page = read('index.html');
  for (const [name, text] of [['README.md', readme], ['index.html', page]]) {
    for (const gone of ['even by one wei', 'does not tell the round', 'does not leave the page']) assert.ok(!text.includes(gone), `${name} still says "${gone}"`);
    for (const kept of ['as long as the data from the public RPC is right', 'python3 -m http.server --bind 127.0.0.1']) assert.ok(text.includes(kept), `${name} lacks "${kept}"`);
  }
  for (const kept of ['slotNumber', 'suspiciously small', 'only by comparing the two endpoints', 'puts the sound to sleep']) assert.ok(readme.includes(kept), `README.md lacks "${kept}"`);
  // one NEED everywhere: the script, the page (chain.js), pauses.py and the command in the README
  const need = [read('wait-for-pause.sh').match(/NEED=\$\{NEED:-(\d+)\}/)?.[1], read('chain.js').match(/export const NEED = (\d+),/)?.[1], read('pauses.py').match(/^NEED = (\d+) /m)?.[1],
    readme.match(/\nNEED=(\d+) bash wait-for-pause\.sh/)?.[1]];
  assert.deepEqual(need, ['160', '160', '160', '160']);
});

test('the texts after the second review (Codex, 20 December): what the code does not keep is gone, what it needs is said', () => {
  const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8'), texts = { 'README.md': read('README.md'), 'index.html': read('index.html') };
  const gone = ['any change in the total stake', 'never longer', 'exact round', 'a second or two late', 'off by half a minute', 'sends no request with',
    'until the end of the epoch', 'known to the end of the epoch', 'would end it', 'Everything is read at one block', 'the true chain', 'no address gets into', 'the same list'];
  for (const [name, text] of Object.entries(texts)) for (const g of gone) assert.ok(!text.includes(g), `${name} still says "${g}"`);
  const kept = { 'README.md': ['No rule of the protocol says so', 'less than two seconds', 'does not wait for them to be final', 'checks neither the network nor the validator',
    'When a new reading fails, the page drops the picked pause', 'which is a model', 'Node 22 or later', 'from the moment the script returns', 'does not check that the node is in sync',
    'more than 20 rounds before the end', 'the only warning', 'either set of stakes', 'the earliest round in which the next epoch can start', 'end earlier'],
  'index.html': ['from the moment the script returns', 'does not check that', '0.25 seconds', 'the earliest round in which the next epoch can start', 'end earlier'] };
  for (const [name, list] of Object.entries(kept)) for (const k of list) assert.ok(texts[name].includes(k), `${name} lacks "${k}"`);
});

test('the texts after the third review (Codex, 20 December): no promise beyond the code, and its numbers', () => {
  const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  const files = Object.fromEntries(['README.md', 'index.html', 'page.js', 'pauses.py', 'wait-for-pause.sh', 'chain.js'].map((f) => [f, read(f)]));
  const gone = { 'README.md': ['The rounds are exact', 'Every pause is checked', 'A name that holds an address is written empty', 'does not learn which one',
    'the last block of the one before', 'the next one is further ahead', 'the slower one at least 4 rounds'],
  'index.html': ['counts a round as 0.25 seconds and adds'], 'page.js': ['exact round', 'reads the round again every five minutes'], 'pauses.py': ['"Validator %d: %d rounds'],
  'wait-for-pause.sh': ['would end it', 'the wait ends', 'safely in the chain', 'a round never takes less'] };
  const kept = { 'README.md': ['boundary block', 'nine blocks around it', 'within 4 seconds', 'more than 5 seconds old', 'within 5 seconds', 'can still be refused',
    'only when no server of another provider is left', 'does not catch every address', 'whatever ID somebody types', 'within 45 seconds of the start', 'Check them yourself',
    'the pause stays picked', 'differ by a pause that starts within seconds', 'names the network and the validator', 'the higher block has the higher round'],
  'index.html': ['Its first line names the network and the validator', 'can still be refused', 'no rule of the protocol says so', 'can be in one list and not in the other',
    'does not know how long your restart takes'],
  'page.js': ['newest round proposed', 'while this tab is visible', 'within 45 seconds of the start', 'will be yours'],
  'pauses.py': ['at most %d rounds', 'when no pause is picked', 'by the forecast'], 'wait-for-pause.sh': ['can end it', 'the wait can end', 'Neither is a rule of the protocol'] };
  for (const [name, list] of Object.entries(gone)) for (const g of list) assert.ok(!files[name].includes(g), `${name} still says "${g}"`);
  for (const [name, list] of Object.entries(kept)) for (const k of list) assert.ok(files[name].includes(k), `${name} lacks "${k}"`);
  // the numbers of the README are those of the code: the rounds the script keeps on top of NEED, a round, the clocks of the start signal
  const sh = (k) => Number(files['wait-for-pause.sh'].match(new RegExp(`\\b${k}=(\\d+)`))?.[1]), fast = sh('FAST_MS'), clocks = (sh('AHEAD_MS') + fast) / fast;
  const readme = files['README.md'], extra = sh('CLEAR') + clocks + sh('HANDOFF');
  assert.ok(readme.includes(`holds \`NEED\` and ${extra} rounds more`) && readme.includes(`${sh('CLEAR')} rounds for your last block`) && readme.includes(`${clocks} for the clocks`)
    && readme.includes(`${sh('HANDOFF')} (a second)`), `README.md: the rounds on top of NEED are ${sh('CLEAR')} + ${clocks} + ${sh('HANDOFF')} = ${extra} in the script`);
  assert.ok(readme.includes(`counts a round as ${fast / 1000} seconds`), `README.md: the script counts a round as ${fast / 1000} s`);
  const skew = Number(files['chain.js'].match(/export const SKEW = (\d+)/)?.[1]), took = Number(files['chain.js'].match(/z\.took <= (\d+)/)?.[1]) / 1000;
  assert.ok(readme.includes(`within ${skew} seconds`) && readme.includes(`more than ${skew} seconds old`), `README.md: the clocks of the start signal are ${skew} s in chain.js`);
  assert.ok(readme.includes(`answer within ${took} seconds`), `README.md: an answer for the start signal has ${took} s in chain.js`);
});
