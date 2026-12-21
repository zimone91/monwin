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
  'pauses.py': ['at most %d of its rounds', 'when no pause is picked', 'by the forecast'], 'wait-for-pause.sh': ['can end it', 'the wait can end', 'Neither is a rule of the protocol'] };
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

test('the texts after the fourth review (Codex, 20 December): the conditions of the code, and its numbers', async () => {
  const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  const files = Object.fromEntries(['README.md', 'index.html', 'page.js', 'pauses.py', 'wait-for-pause.sh', 'test/fixtures/record-border.mjs'].map((f) => [f, read(f)]));
  const gone = { 'README.md': ['further ahead than any schedule', 'the last block of the running epoch', 'If any of this is missing', 'If the clock is off by more, or a server lags by more',
    'A list of another validator of the same network is not.', 'from the round after the newest one', 'but not before your block is out'],
  'index.html': ['Pick a pause to hear when it starts and when it ends.'], 'page.js': ['does not tell the round now for sure'], 'pauses.py': ['at most %d rounds until then'],
  'wait-for-pause.sh': ['shows your last round before the pause four rounds back'], 'test/fixtures/record-border.mjs': ['about a hundred calls'] };
  const kept = { 'README.md': ['round 1061 is too late', 'whether or not your own block is in the log', 'It does not go on to the next pause of the list', 'the page drops the pick and says so',
    'waits and second tries included', 'at least as many rounds more as blocks and no earlier time', 'ends without the three notes', 'block 50,000 × N − 1 of epoch N',
    'does not make the list younger', 'five minutes or more apart', 'though one that began before can still end then',
    'The start signal goes by the newest blocks of both servers alone', 'may pass', 'do not rely on the start signal', 'bash 5 or later, for `EPOCHREALTIME`',
    'nothing stops the script for more than a second'],
  'index.html': ['when the chain shows that it has started', 'It needs Linux and bash 5 or later', 'when no pause is picked and the length is 4 minutes'],
  'page.js': ['did not answer within 4 s', 'or a new reading of the chain failed', 'if it is long enough for your restart'],
  'pauses.py': ['at most %d of its rounds from block %d', 'NEED=160, 657 rounds or more'], 'wait-for-pause.sh': ['4 to 60 rounds past your last round', 'bash 5 or later, for EPOCHREALTIME'] };
  for (const [name, list] of Object.entries(gone)) for (const g of list) assert.ok(!files[name].includes(g), `${name} still says "${g}"`);
  for (const [name, list] of Object.entries(kept)) for (const k of list) assert.ok(files[name].includes(k), `${name} lacks "${k}"`);
  // the numbers of the texts are those of the code: the watch (sound.js), the script, and the pauses that the command holds (chain.js)
  const sound = await import('../sound.js'), { NEED, TAKES } = await import('../chain.js'), readme = files['README.md'];
  const sh = (k) => Number(files['wait-for-pause.sh'].match(new RegExp(`\\b${k}=(\\d+)`))?.[1]);
  assert.ok(readme.includes(`at least ${sound.CLEAR} rounds past your last round before the pause`) && readme.includes(`at most ${sound.LATE} rounds past your last round`)
    && readme.includes(`more than ${sound.LEFT} rounds before the end`), `README.md: the start signal goes by CLEAR ${sound.CLEAR}, LATE ${sound.LATE} and LEFT ${sound.LEFT} of sound.js`);
  assert.ok(readme.includes(`at least ${sh('CLEAR')} past your last round, whether or not`) && readme.includes(`more than ${sh('LATE')} rounds after your last round`)
    && readme.includes(`round ${1000 + sh('LATE') + 1} is too late`) && readme.includes(`more than ${sh('FAR').toLocaleString('en')} rounds after the round in the log`),
    `README.md: the script goes by CLEAR ${sh('CLEAR')}, LATE ${sh('LATE')} and FAR ${sh('FAR')}`);
  for (const f of ['README.md', 'index.html']) assert.ok(files[f].includes(`${TAKES} rounds or more`) && files[f].includes(`NEED=${NEED}`), `${f}: the command holds pauses of ${TAKES} rounds or more, for NEED=${NEED}`);
});

test('the texts after the fifth review (Codex, 21 December): what the code no longer does is gone, its conditions and numbers are said', async () => {
  // the fourth review held "an end may be any round in doubt": since the fifth, an end in doubt is the validator's by one set at least
  const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  const files = Object.fromEntries(['README.md', 'index.html', 'page.js', 'pauses.py', 'wait-for-pause.sh'].map((f) => [f, read(f)]));
  const gone = { 'README.md': ['music from other apps stops', 'The pause has started. One last check', 'the last block of the old epoch', 'an end may be any round in doubt',
    'and when it ends. |', 'the newest round from the newest block when both servers give it'],
  'index.html': ['to hear a sound a minute before it, when the chain shows that it has started, and when it ends'],
  'page.js': ['The table shows the shorter ones', 'began without a signal', 'learned too late', 'The pause you picked has started.'],
  'pauses.py': ['the newest round is about'], 'wait-for-pause.sh': ['The pause has started. One last check', 'only $(( to - now - lag - HANDOFF ))'] };
  const kept = { 'README.md': ['After that start signal, and as long as the sound keeps running', 'after that start signal, as long as the sound keeps running, two falling notes',
    'navigator.audioSession', 'whose first round is still ahead', 'has begun by the forecast', 'On a narrow screen the table hides their rounds', 'counted up to the next millisecond',
    'the whole delay from its last look at the clock to your command has to fit into that second', 'Before it waits for the older round, it checks the round now', 'They sound a moment after that decision',
    'compared first, before any server is asked again or replaced', 'there are no pauses at all', 'the round of the boundary block', 'known exactly from their data',
    'an end may be a round in doubt, as long as at least one of the two sets of stakes gives it to the validator', 'on whichever of two clocks says more', 'fails as well',
    'a question that is called off ends its requests and its waits at once', 'counts a round as at least 0.25 seconds, as the script does',
    'checked by the two servers against each other, not by the clock of your device', 'the reading fails as a whole and gives no pauses at all', 'A clock of your device set forward after a reading'],
  'index.html': ['and after that start signal, when it ends', 'whose first round is still ahead', 'has begun by the forecast', 'From that check to your command it allows a second at most',
    'the last line of <code>python3 pauses.py 109</code>'],
  'page.js': ['The chain shows that the pause you picked has started. By the forecast it ends in about', 'By the forecast the pause you picked', 'could not confirm in time',
    'The command takes only those of', 'has both the ${TAKES} rounds that wait-for-pause.sh needs with NEED=${NEED} and a first round still ahead'],
  'pauses.py': ['whose first round is still ahead', 'the newest block both servers had is in round %d'],
  'wait-for-pause.sh': ['Checking whether the command may run.', 'rounds of the pause are left after the margins', 'whose first round is still ahead and that holds NEED',
    'nothing\n# holds the script for more than a second between its last check and your command'] };
  for (const [name, list] of Object.entries(gone)) for (const g of list) assert.ok(!files[name].includes(g), `${name} still says "${g}"`);
  for (const [name, list] of Object.entries(kept)) for (const k of list) assert.ok(files[name].includes(k), `${name} lacks "${k}"`);
  // the numbers of the texts are those of the code: the age of the newest blocks for the start signal, and the limits of the list of versions
  const { SKEW } = await import('../chain.js'), num = (k) => Number(files['page.js'].match(new RegExp(`\\b${k} = (\\d+)`))?.[1]), readme = files['README.md'];
  assert.ok(readme.includes(`more than ${SKEW} seconds old`), `README.md: the newest blocks may be ${SKEW} s old (SKEW of chain.js)`);
  assert.deepEqual([num('OLD'), num('DRIFT')], [1800, 300], 'page.js: the texts say half an hour and five minutes for OLD and DRIFT');
  assert.ok(readme.includes('half an hour old or older') && readme.includes('five minutes or more in the future') && readme.includes('five minutes or more apart'), 'README.md: the limits of the list of versions');
});
