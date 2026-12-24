// node --test        No network needed: the real sets and rounds are in fixtures.json
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
test('the manual names exactly the servers that the page calls', () => {
  const text = readFileSync(new URL('../MANUAL.md', import.meta.url), 'utf8').match(/connect-src`:\n\n```text\n([^`]+)```/)[1].trim().split('\n');
  assert.deepEqual(text, ["'self'", ...Object.values(NETWORKS).flatMap((n) => n.rpc)]);            // 'self' is for the list of names
});
test('the manual and the page promise nothing that the code does not keep (review of c98b498)', () => {
  const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8'), manual = read('MANUAL.md'), page = read('index.html');
  for (const [name, text] of [['MANUAL.md', manual], ['index.html', page], ['README.md', read('README.md')]]) {
    for (const gone of ['even by one wei', 'does not tell the round', 'does not leave the page']) assert.ok(!text.includes(gone), `${name} still says "${gone}"`);
    if (name !== 'README.md') for (const kept of ['as long as the data from the public RPC is right', 'python3 -m http.server --bind 127.0.0.1']) assert.ok(text.includes(kept), `${name} lacks "${kept}"`);
  }
  for (const kept of ['Most servers of the public RPC do not give the round of a block', 'suspiciously small', 'only by comparing the two endpoints']) assert.ok(manual.includes(kept), `MANUAL.md lacks "${kept}"`);
  // one NEED everywhere: the script, the page (chain.js), pauses.py and the command in the manual
  const need = [read('wait-for-pause.sh').match(/^FORM=".* NEED=(\d+) /m)?.[1], read('chain.js').match(/export const NEED = (\d+),/)?.[1], read('pauses.py').match(/^NEED = (\d+) /m)?.[1],
    manual.match(/\nbash 'wait-for-pause\.sh' NEED=(\d+) /)?.[1]];
  assert.deepEqual(need, ['160', '160', '160', '160']);
});

test('the texts after the second review (Codex, 20 December): what the code does not keep is gone, what it needs is said', () => {
  const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8'), texts = { 'MANUAL.md': read('MANUAL.md'), 'index.html': read('index.html'), 'README.md': read('README.md') };
  const gone = ['any change in the total stake', 'never longer', 'exact round', 'a second or two late', 'off by half a minute', 'sends no request with',
    'until the end of the epoch', 'known to the end of the epoch', 'would end it', 'Everything is read at one block', 'the true chain', 'no address gets into', 'the same list'];
  for (const [name, text] of Object.entries(texts)) for (const g of gone) assert.ok(!text.includes(g), `${name} still says "${g}"`);
  const kept = { 'MANUAL.md': ['No rule of the protocol says so', 'less than two seconds', 'does not wait for them to be final', 'checks neither the network nor the validator',
    'which is a model', 'Node 22 or later', 'from its start until the node is in sync again', 'does not check that the node is in sync',
    'either set of stakes', 'the earliest round in which the next epoch can start', 'end earlier'],
  'index.html': ['from its start until the node is in sync again', 'does not check that', '0.25 seconds', 'the earliest round in which the next epoch can start', 'end earlier'] };
  for (const [name, list] of Object.entries(kept)) for (const k of list) assert.ok(texts[name].includes(k), `${name} lacks "${k}"`);
});

test('the texts after the third review (Codex, 20 December): no promise beyond the code, and its numbers', () => {
  const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  const files = Object.fromEntries(['README.md', 'MANUAL.md', 'index.html', 'page.js', 'pauses.py', 'wait-for-pause.sh', 'chain.js'].map((f) => [f, read(f)]));
  const gone = { 'MANUAL.md': ['The rounds are exact', 'Every pause is checked', 'A name that holds an address is written empty', 'does not learn which one',
    'the last block of the one before', 'the next one is further ahead', 'the slower one at least 4 rounds'],
  'index.html': ['counts a round as 0.25 seconds and adds'], 'page.js': ['exact round', 'reads the round again every five minutes'], 'pauses.py': ['"Validator %d: %d rounds'],
  'wait-for-pause.sh': ['would end it', 'the wait ends', 'safely in the chain', 'a round never takes less'] };
  const kept = { 'MANUAL.md': ['boundary block', 'those of the four blocks before it and those of the five after it', 'can still be refused',
    'only when no server of another provider is left', 'does not catch every address', 'whatever ID somebody types', 'Check them yourself',
    'by a pause that starts within seconds', 'names the network and the validator'],
  'index.html': ['The first one names the network and the validator', 'can still be refused', 'no rule of the protocol says so', 'can be in one command and not in the other'],
  'page.js': ['takes no pause that has begun', 'will be yours'],
  'pauses.py': ['at most %d of its rounds', 'the same length asked for', 'by the forecast'], 'wait-for-pause.sh': ['can end it', 'the wait can end', 'Neither is a rule of the protocol'] };
  gone['README.md'] = gone['MANUAL.md']; for (const [name, list] of Object.entries(gone)) for (const g of list) assert.ok(!files[name].includes(g), `${name} still says "${g}"`);
  for (const [name, list] of Object.entries(kept)) for (const k of list) assert.ok(files[name].includes(k), `${name} lacks "${k}"`);
  // the numbers of the manual are those of the code: the rounds the script keeps on top of NEED, a round, the clocks of the start signal
  const sh = (k) => Number(files['wait-for-pause.sh'].match(new RegExp(`\\b${k}=(\\d+)`))?.[1]), fast = sh('FAST_MS'), clocks = (sh('AHEAD_MS') + fast) / fast;
  const manual = files['MANUAL.md'], extra = sh('CLEAR') + clocks + sh('HANDOFF');
  assert.ok(manual.includes(`holds \`NEED\` and ${extra} rounds more`) && manual.includes(`${sh('CLEAR')} rounds for your last block`) && manual.includes(`${clocks} for the clocks`)
    && manual.includes(`${sh('HANDOFF')} (a second)`), `MANUAL.md: the rounds on top of NEED are ${sh('CLEAR')} + ${clocks} + ${sh('HANDOFF')} = ${extra} in the script`);
  assert.ok(manual.includes(`counts a round as ${fast / 1000} seconds`), `MANUAL.md: the script counts a round as ${fast / 1000} s`);
});

test('the texts after the fourth review (Codex, 20 December): the conditions of the code, and its numbers', async () => {
  const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  const files = Object.fromEntries(['README.md', 'MANUAL.md', 'index.html', 'page.js', 'pauses.py', 'wait-for-pause.sh', 'test/fixtures/record-border.mjs'].map((f) => [f, read(f)]));
  const gone = { 'MANUAL.md': ['further ahead than any schedule', 'the last block of the running epoch', 'If any of this is missing', 'If the clock is off by more, or a server lags by more',
    'A list of another validator of the same network is not.', 'from the round after the newest one', 'but not before your block is out'],
  'index.html': ['Pick a pause to hear when it starts and when it ends.'], 'page.js': ['does not tell the round now for sure'], 'pauses.py': ['at most %d rounds until then'],
  'wait-for-pause.sh': ['shows your last round before the pause four rounds back'], 'test/fixtures/record-border.mjs': ['about a hundred calls'] };
  const kept = { 'MANUAL.md': ['round 1061 is too late', 'whether or not your own block is in the log', 'It does not go on to the next pause of the list',
    'block 50,000 × N − 1 of epoch N', 'does not make the list younger', 'five minutes or more apart', 'may pass', 'bash 5 or later, for `EPOCHREALTIME`',
    'nothing stops the script for more than a second'],
  'index.html': ['It needs Linux and bash 5 or later', 'when the length is 4 minutes'],
  'page.js': ['The next one starts at about'],
  'pauses.py': ['at most %d of its rounds from that block', '657 rounds or more, as wait-for-pause.sh needs with NEED=160'], 'wait-for-pause.sh': ['4 to 60 rounds past your last round', 'bash 5 or later, for EPOCHREALTIME'] };
  gone['README.md'] = gone['MANUAL.md']; for (const [name, list] of Object.entries(gone)) for (const g of list) assert.ok(!files[name].includes(g), `${name} still says "${g}"`);
  for (const [name, list] of Object.entries(kept)) for (const k of list) assert.ok(files[name].includes(k), `${name} lacks "${k}"`);
  // the numbers of the texts are those of the code: the script, and the pauses that the command holds (chain.js)
  const { NEED, TAKES } = await import('../chain.js'), manual = files['MANUAL.md'];
  const sh = (k) => Number(files['wait-for-pause.sh'].match(new RegExp(`\\b${k}=(\\d+)`))?.[1]);
  assert.ok(manual.includes(`at least ${sh('CLEAR')} past your last round, whether or not`) && manual.includes(`more than ${sh('LATE')} rounds after your last round`)
    && manual.includes(`round ${1000 + sh('LATE') + 1} is too late`) && manual.includes(`more than ${sh('FAR').toLocaleString('en')} rounds after the round in the log`),
    `MANUAL.md: the script goes by CLEAR ${sh('CLEAR')}, LATE ${sh('LATE')} and FAR ${sh('FAR')}`);
  for (const f of ['MANUAL.md', 'index.html']) assert.ok(files[f].includes(`${TAKES} rounds or more`) && files[f].includes(`NEED=${NEED}`), `${f}: the command holds pauses of ${TAKES} rounds or more, for NEED=${NEED}`);
});

test('the texts after the fifth review (Codex, 21 December): what the code no longer does is gone, its conditions and numbers are said', async () => {
  // the fourth review held "an end may be any round in doubt": since the fifth, an end in doubt is the validator's by one set at least
  const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  const files = Object.fromEntries(['README.md', 'MANUAL.md', 'index.html', 'page.js', 'pauses.py', 'wait-for-pause.sh'].map((f) => [f, read(f)]));
  const gone = { 'MANUAL.md': ['music from other apps stops', 'The pause has started. One last check', 'the last block of the old epoch', 'an end may be any round in doubt',
    'and when it ends. |', 'the newest round from the newest block when both servers give it'],
  'index.html': ['to hear a sound a minute before it, when the chain shows that it has started, and when it ends'],
  'page.js': ['The table shows the shorter ones', 'began without a signal', 'learned too late', 'The pause you picked has started.'],
  'pauses.py': ['the newest round is about'], 'wait-for-pause.sh': ['The pause has started. One last check', 'only $(( to - now - lag - HANDOFF ))'] };
  const kept = { 'MANUAL.md': ['whose first round is still ahead', 'On a narrow screen the table hides their rounds', 'counted up to the next millisecond',
    'the whole delay from its last look at the clock to your command has to fit into that second',
    'compared first, before any server is asked again or replaced', 'there are no pauses at all', 'the round of the boundary block', 'every start that is possible counts',
    'an end may be a round in doubt, as long as at least one of the two sets of stakes gives it to the validator', 'on whichever of two clocks says more',
    'checked by the two servers against each other, not by the clock of your device', 'the reading fails as a whole and gives no pauses at all', 'A clock of your device set forward after a reading'],
  'index.html': ['whose first round is still ahead', 'From that check to your command it allows a second at most', 'the last two lines of <code>python3 pauses.py 109</code>'],
  'page.js': ['The command takes only those of', 'has both the ${TAKES} rounds that wait-for-pause.sh needs with NEED=${NEED} and a first round still ahead by the forecast, so there is no command.'],
  'pauses.py': ['whose first round is still ahead', 'the newest block both servers had, %d, is in round %d'],
  'wait-for-pause.sh': ['Checking whether the command may run.', 'rounds of the pause are left after the margins', 'whose first round is still ahead and that holds NEED',
    'nothing\n# holds the script for more than a second between its last check and your command'] };
  gone['README.md'] = gone['MANUAL.md']; for (const [name, list] of Object.entries(gone)) for (const g of list) assert.ok(!files[name].includes(g), `${name} still says "${g}"`);
  for (const [name, list] of Object.entries(kept)) for (const k of list) assert.ok(files[name].includes(k), `${name} lacks "${k}"`);
  // the numbers of the texts are those of the code: the limits of the list of versions
  const num = (k) => Number(files['page.js'].match(new RegExp(`\\b${k} = (\\d+)`))?.[1]), manual = files['MANUAL.md'];
  assert.deepEqual([num('OLD'), num('DRIFT')], [1800, 300], 'page.js: the texts say half an hour and five minutes for OLD and DRIFT');
  assert.ok(manual.includes('half an hour old or older') && manual.includes('five minutes or more in the future') && manual.includes('five minutes or more apart'), 'MANUAL.md: the limits of the list of versions');
});

test('the texts after the sixth review (Codex, 21 December): nothing is left of the sound, the watch and the reading in the background, and nothing sends a person to restart by hand', () => {
  const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  const files = Object.fromEntries(['README.md', 'MANUAL.md', 'index.html', 'page.js', 'pauses.py', 'page.css', 'chain.js'].map((f) => [f, read(f)]));
  const gone = { 'MANUAL.md': ['sound', 'start signal', 'picked pause', 'pause you picked', 'pause is picked', 'Pick one', 'every five minutes while', 'Copy the element', 'in a pretend world'],
    'index.html': ['sound', 'start signal', 'picked', 'Pick a pause to', 'rw-hint', 'rw-off'],
    'page.js': ['sound', 'picked', 'start signal', 'CustomEvent', 'reads the chain again every five minutes', 'visible or a pause'],
    'pauses.py': ['pause is picked'], 'page.css': ['rw-pick', 'rw-on', 'rw-sound'], 'chain.js': ['readAgain', 'roundNow', 'follows(', 'setWait', 'the watch'] };
  const kept = { 'MANUAL.md': ['Do not act by what you see there', 'goes by the round itself, from the log of the node',
      'only when you press Show pauses', 'when the reading ended and how long ago that was', 'Press Show pauses again', 'Keep it a page of its own'],
    'index.html': ['Do not act by what you see there', 'goes by the round itself, from the log of your node',
      'when the length is 4 minutes'],
    'page.js': ['ago. The page does not read the chain again by itself: press Show pauses for a new reading.'] };
  gone['README.md'] = gone['MANUAL.md']; for (const [name, list] of Object.entries(gone)) for (const g of list) assert.ok(!files[name].includes(g), `${name} still says "${g}"`);
  for (const [name, list] of Object.entries(kept)) for (const k of list) assert.ok(files[name].includes(k), `${name} lacks "${k}"`);
});

// 1.3 and 2.9 of the sixth review, 1.6 of the seventh (Codex, 21 December) and 2.1 to 2.7 of the eighth (22 December): each text checked in
// its own place, in the order of its parts, and with the numbers of the code, not anywhere in the file
test('the texts of round 9: a forecast on the page, the script that runs the command, what is compared, what the script reads and needs, each in its place with the numbers of the code', () => {
  const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  const readme = read('README.md'), manual = read('MANUAL.md'), html = read('index.html'), sh = read('wait-for-pause.sh'), js = read('chain.js'), py = read('pauses.py'), page = read('page.js');
  const num = (src, re) => { const m = src.match(re); assert.ok(m, `no ${re}`); return Number(m[1]); };
  const BACK = num(js, /\bBACK = \[(\d+)/), LAG = num(js, /\bLAG = (\d+)/), SKEW = num(js, /\bSKEW = (\d+)/), BEHIND = num(js, /\bBEHIND = (\d+)/), LOOK = num(js, /\bLOOK = (\d+)/), MID = LOOK / 2 - 1, LEAD = LOOK - 1 - MID + num(js, /\bFIRST = (\d+)/) / 2 - 1, FURTHER = num(js, /\bFURTHER = (\d+)/), SPARE = num(js, /\bSPARE = (\d+)/), STILL = num(js, /\bSTILL = (\d+)/), BACKS = js.match(/\bBACK = \[([\d, ]+)\]/)[1].split(', ').map(Number), ROWS = num(py, /CLEAR, ROWS = \d+, (\d+)/);
  const SHORT = num(py, /int\(args\[2\]\) if len\(args\) > 2 else (\d+)/), CLEAR = num(sh, /^CLEAR=(\d+)/m), LATE = num(sh, /LATE=(\d+)/), HANDOFF = num(sh, /^HANDOFF=(\d+)/m);
  const FAST = num(sh, /FAST_MS=(\d+)/), AHEAD = num(sh, /AHEAD_MS=(\d+)/), clocks = Math.floor((AHEAD + FAST) / FAST), two = ['', 'one', 'two', 'three'][AHEAD / 1000];
  const inOrder = (where, text, parts) => { assert.ok(text, `no ${where}`); let at = 0; for (const x of parts) { const i = text.indexOf(x, at); assert.ok(i >= 0, `${where} lacks, or not in its order: "${x}"`); at = i + x.length; } };
  const lines = manual.split('\n'), line = (start) => lines.find((l) => l.startsWith(start)), tag = (has) => html.split('\n').find((l) => l.includes(has));
  inOrder('the row of pauses.py', line('| `pauses.py` |'), [`It lists the first ${ROWS} pauses ahead that are long enough in seconds, ${SHORT / 60} minutes by default`, 'Its last two lines are the command for the node, as the page writes it',
    `the first ${ROWS} in the order of time whose first round is still ahead by the forecast and that hold ${chain.TAKES} rounds or more, as \`wait-for-pause.sh\` needs with \`NEED=${chain.NEED}\``, 'The script checks them again by the log of the node',
    'With the same data, the same length of a round and the same length asked for, they give the same command', 'Each counts from its own reading', 'by a pause that starts within seconds',
    'by one whose length is right at the limit', 'or by one at the end of the known schedule']);
  inOrder('the first step of Use it', line('1. Take the command'), ['from the page, or from the last two lines of `python3 pauses.py 109`', `whose first round is still ahead by the forecast and that hold ${chain.TAKES} rounds or more, as the script needs with \`NEED=${chain.NEED}\``, 'The script checks for itself, by the log of the node',
    'put shorter pauses into the command', 'Copy both lines. The first one names the network and the validator. Check them, because the script on the node does not.']);
  inOrder('the step of the page with the command', tag('<li>Paste the command, both lines.'), ['The first one names the network and the validator. Check them and where the list came from, because the script does not', `whose first round is still ahead by the forecast and that hold ${chain.TAKES} rounds or more, as the script needs with <code>NEED=${chain.NEED}</code>`]);
  inOrder('the paragraph on NEED', line('`NEED` is how many seconds'), [`${HANDOFF + CLEAR + clocks} rounds more`, `${clocks} for the clocks (${two} seconds and a round)`, 'counted up to the next millisecond']);
  inOrder('the paragraph on NEED of the page', tag('<code>NEED</code> is how many seconds'), [`the clocks differ by less than ${two} seconds`, 'counted up']);
  inOrder('the paragraph on the script', line('The numbers are rounds'), ['It takes the highest round it can read there', 'A round is 1 to 15 digits, in a string or as a whole JSON number',
    'a time it cannot read, or two times', 'gives its round in another form', 'gives a key twice', 'does not fall back to an older one', 'A later read may find one', `round ${1000 + LATE + 1} is too late`]);
  const whole = (text, want, where) => assert.ok(text.includes('\n' + want.join('\n') + '\n'), `${where} is not, word for word:\n${want.join('\n')}`);
  whole(html, ['      <p class="rw-card-note">These times are a forecast from the moment the page read the chain. They can be off by seconds or by minutes, and the page may not notice, however fresh the reading looks: '
    + 'the chain can change its pace, and your computer can sleep or have its clock set. Do not restart by them. <code>wait-for-pause.sh</code> goes by the round itself, from the log of your node: '
    + 'when the pause has begun, it runs your command. How to use it is below.</p>'], 'the note on the card');
  // no recipe for a restart by hand any more (the tenth review), and no advice on when to press Ctrl-C (the eleventh): the key can reach the node late,
  // as the screen can. The same words in both places, right under those on RUN
  const there = (q) => 'When you paste the line, you agree to the restart: from then on everything runs by itself. You can stay at the terminal and watch. Do not act by what you see there, because the screen can be late, '
    + 'for example if your computer slept. Ctrl-C ends the wait only if it reaches the node before the last check. Later no key stops your command, and the prompt comes back when it has ended.';
  // after a lost connection: first what still runs, and only when nothing does, the node itself: is each service active, and did it start after the paste. The log
  // does not say how a wait ended. Two write to it, and a line of the command can look like that of the wait: with NEED= (the sixteenth review, Codex, 23
  // December) and with PAUSES= (the seventeenth), and then a good upgrade was to be done again. The services by name, with .service: a pattern leaves out a
  // service that is down, and a name without it is a program, which a line broken in front of it would start. Nothing here shows the password in the arguments of
  // monad-bft. The node that is down comes first of the three cases
  const items = (xs) => xs.map((x) => `      <li>${x}</li>`);
  const lost = (q) => ({ first: `If the connection was lost, or you do not know how a wait ended, do not start anything yet, not even a second wait. If the script ran in tmux, ${q('tmux attach')} brings you back to it. If it is not there or has ended, first see whether anything is still at work:`,
    work: [`${q('pgrep -af \'bash \'')} lists what bash runs now: ${q('wait-for-pause.sh')} as long as it waits, then your own script as long as that runs. If ${q('RUN')} starts with another program, look for its name too.`,
      `${q('systemctl list-jobs')} lists the services that systemd is still stopping or starting.`],
    then: 'Repeat both until they show neither the script nor your command. Only then look at the node:',
    look: `${q('date -u; systemctl show --timestamp=utc -p Id,ActiveState,ActiveEnterTimestamp monad-bft.service monad-execution.service monad-rpc.service')} shows the time now and, for each service, whether it is active and when it last started, all in UTC. Leave out ${q('monad-rpc.service')} if your node does not run it.`,
    cases: 'That leaves three cases:',
    ends: [`A service is not ${q('active')}: the node or a part of it is down, whatever time stands beside it. Bring it back before anything else.`,
      `All are ${q('active')}, and one or more started after you pasted the command: there was a restart. Check that every service your command restarts is among them, and that the node is in sync, because ${q('active')} does not mean that yet.`,
      `All are ${q('active')}, and none started after that: nothing was restarted.`],
    last: `After an upgrade, check also which version is installed. A service that did not start again still runs the old one. Begin again, with a new list of pauses, only if the work is still to be done. What your command printed is in ${q('wait-for-pause.log')}, in the folder of the script. It can help you, but it decides nothing: a plain restart that works prints nothing.` });
  const fails = (q) => `If a step fails, the script itself has to go back to the old version and start the node, because nobody is there to do it. Try both ways on testnet, and set ${q('NEED')} to the longer one.`;
  const tick = (x) => '`' + x + '`', code = (x) => `<code>${x}</code>`;
  assert.ok(readFileSync(new URL('../page.css', import.meta.url), 'utf8').includes('\n.rw code { overflow-wrap: anywhere; }\n'), 'the sum, one word of 64 signs, widens a narrow page');
  whole(manual, ['| `wait-for-pause.sh` | Runs on the node, waits until a pause starts, then runs your command. |'], 'the row of the script in MANUAL.md');
  whole(html, ['    <p>The times above are a forecast. A small script on the node is what decides: it reads the round from the log of the node and runs your command when the pause has started.</p>'], 'the first words on the script in index.html');
  // a copy with a sign lost in its middle can pass any other test (4 of the twelfth review): the sum of the file as it is here, in both places
  const SUM = createHash('sha256').update(readFileSync(new URL('../wait-for-pause.sh', import.meta.url))).digest('hex');
  const copied = (q, history = '') => `Read it first: it is short, and you will run it as root. ${history}Then run ${q('sha256sum wait-for-pause.sh')} there. It has to give ${q(SUM)}. If it gives another sum, the copy is not this file: copy it again.`;
  const own = (q) => `Put the whole script between a line with ${q('{')} and a line with ${q('}')}. Bash then reads all of it before it runs any of it, so a copy that lost its end does nothing. `
    + `Bash has to stay until the upgrade has ended: do not replace it with ${q('exec')}, and leave nothing running in the background. Otherwise the look with ${q('pgrep')} above may not show an upgrade that is still at work.`;
  const file = (q) => `Copy your script to the folder of ${q('wait-for-pause.sh')}, and keep no older script there. Its SHA-256 there has to be the same as where you tried it. It needs no right to execute, so leave it without. `
    + `${q('wait-for-pause.sh')} ends before the wait if there is no file of that name. It takes any file that is there, so compare the name in ${q('RUN')} with the name of your file before you paste. It does not look again, so do not change or move either file until your command has ended.`;
  const [, CODE_URL] = readFileSync(new URL('../page.js', import.meta.url), 'utf8').match(/^const CODE_URL = '(https:\/\/github\.com\/[^']+)';/m);
  const TMUX = 'Open tmux on the node as root, in the folder of the script. The wait can take hours, and a lost connection can end it.';
  whole(manual, [`2. Copy ${tick('wait-for-pause.sh')} to the node. ${copied(tick)}`, `3. ${TMUX}`, '4. Paste the command. For a plain restart:'], 'the steps 2 and 3 of MANUAL.md');
  whole(html, [`      <li>Copy <a href="wait-for-pause.sh" download>wait-for-pause.sh</a> to the node. ${copied(code, `<a href="${CODE_URL}/commits/main/wait-for-pause.sh">Its history</a> is on GitHub. `)}</li>`, `      <li>${TMUX}</li>`], 'the steps 1 and 2 of index.html');
  // every line that a person copies to a terminal, whole, and what stands beside it: the restart, the upgrade, the header of the script, the example that it
  // gives when it refuses a line, and the command of the page. The script runs the command itself (the twelfth review): behind && it ran on any exit 0.
  // The names stand inside the quotes: before them, a command of one word, as "reboot", would run at once when the line breaks in front of it. NEED comes
  // first: at the end it could lose its last digit, and the script would take what is left (2 of the thirteenth review). The name of the script has quotes of
  // its own: without them a line cut or broken inside it ran the file of an upgrade that is called as the start of that name, wait-for-pause for one (the
  // fourteenth review). They are single ones: two double ones meet when the middle is lost, and bash "./my-upgrade.sh" is left
  // (test/wait.test.sh runs the lines, whole and with every part of them lost)
  const RESTART = 'systemctl restart monad-bft monad-execution monad-rpc', LIST = '131601362-131602431 131604765-131605913', LONG = '131578300-131580316';
  const command = (need, list, run) => `bash 'wait-for-pause.sh' NEED=${need} "PAUSES=${list}" "RUN=${run}"`, PLAIN = command(chain.NEED, LIST, RESTART), UPGRADE = command(300, LONG, 'bash ./my-upgrade.sh'), FORM = command(300, 'the pauses of the command above', 'bash ./my-upgrade.sh');
  const holds = (need) => Math.ceil(need * 1000 / FAST) + CLEAR + clocks + HANDOFF, [from, to] = LONG.split('-').map(Number); assert.ok(to - from >= holds(300), `${LONG} does not hold the ${holds(300)} rounds of NEED=300`);
  const rounds = LIST.split(/[ -]/).map(Number); assert.ok(rounds.every((x, i) => i === 0 || x > rounds[i - 1]) && rounds[1] - rounds[0] >= chain.TAKES && rounds[3] - rounds[2] >= chain.TAKES, 'the pauses of the example are not such as the script takes');
  // its first line is that of the page, and it is true: by the stakes of that epoch both pauses are those of that validator
  const f = F.epochs[0], WHOSE = `# ${f.network}, validator ${f.id}`, turns = new Schedule(f.validators.map(([id, key, stake]) => ({ id, key, stake: BigInt(stake) })));
  for (const [a, b] of [rounds.slice(0, 2), rounds.slice(2), [from, to]]) assert.deepEqual(turns.roundsOf(f.id, a, b + 1), [a, b], `${a}-${b} is no pause of validator ${f.id}`);
  assert.deepEqual(manual.split('```').filter((b) => b.startsWith('bash\n')).map((b) => b.slice(5, -1)), [`${WHOSE}\n${PLAIN}`, `${WHOSE}\n${UPGRADE}`], 'the commands of MANUAL.md');
  assert.deepEqual(html.match(/<pre\b.*<\/pre>/g), ['<pre id="rw-code">Type your validator ID above, then the command stands here.</pre>', `<pre>${FORM}</pre>`], 'the commands of index.html');
  assert.ok(page.includes('`# ${shown.net}, validator ${shown.id}\\nbash \'wait-for-pause.sh\' NEED=${NEED} "PAUSES=${code.map((p) => `${p.from}-${p.to}`).join(\' \')}" "RUN=' + RESTART + '"`'), 'the command that page.js writes is not that of MANUAL.md');
  assert.equal(sh.split('\n')[5], `#   ${PLAIN}`, 'the command in the header of the script'); assert.ok(sh.includes(`\nFORM="give NEED, PAUSES and RUN, in this order, for example: ${PLAIN.replaceAll('"', '\\"')}"\n`), 'the example of the script when it refuses a line');
  assert.deepEqual(sh.match(/RUN=bash [^"\\ ]*/g), ['RUN=bash ./my-upgrade.sh'], 'the example of the script for a file of your own');
  // the line on the sum of an upgrade of one's own is not one to copy: without its start it would run that file (3 of the thirteenth review)
  for (const [name, src] of [['README.md', readme], ['MANUAL.md', manual], ['index.html', html]]) assert.doesNotMatch(src, /sha256sum my-|sha256sum <?[^<`]*my-upgrade/, `${name} has a line whose end is the file of the upgrade`);
  // nothing is left of the line that ran the command itself, nor of what it needed: braces, env, setsid, a try without a list, no sudo
  for (const [name, src] of [['README.md', readme], ['MANUAL.md', manual], ['index.html', html], ['pauses.py', py], ['page.js', page], ['the header of the script', sh.slice(0, sh.indexOf('set -uo pipefail')).replace('timeout, setsid and python3', '')]])
    for (const g of [/pause\.sh[^\n]*&(amp;)?&/, /(after|behind) (`|<code>)?&(amp;)?&/, /env NEED/, /\bsetsid\b/, /the braces make/i, /without a list/i, /\bsudo\b/, /right after it/i, /the script returns/i, /does nothing, or/i, /in any order/i, /it can leave the node stopped/i, /if the line was cut/i, /your command does not run:/i, /no part of the line/i, /a part lost/i, /takes no settings/i, /bash wait-for-pause\.sh NEED/, /bash my-upgrade/, /cannot tell that a digit/i, /shows at once/i, /last line with/i, /\bgrep -a/, /the wait you mean/i, /did not begin/i, /nobody can see/i, /as soon as it has the whole line/i]) assert.doesNotMatch(src, g, `${name} still has words of the command behind &&`);
  // the braces: the first line after #!, and the last one (the ninth to eleventh reviews and we missed what a copy cut short does without them)
  assert.match(sh, /^#!\/bin\/bash\n\{ .*\n[^]*\nexec setsid .*\n\}\n$/, 'the script does not stand in braces as a whole');
  // RUN is plain words that no shell reads, and it runs in one place, at the end, where it takes the place of the script. Between the last check and
  // that start nothing is written, opened or waited for, no key counts, and no process is made: one made with & took Ctrl-Z for a moment, and fg then
  // started it without a check (Codex on the design of this, 23 December). The log is opened once, before the wait, and nowhere else
  // All that is printed goes to the log from the exec on: the bash in between can print a warning, and a terminal held with Ctrl-S kept the start there (1 of the
  // thirteenth review). Only the input of the terminal stays with setsid
  const START = `exec setsid -w bash -p -c 'exec "$@" < /dev/null' _ "\${run[@]}" >&3 2>&1 3>&-`, runs = sh.replace(/^#.*$/gm, '').replace(/die ".*"$/gm, '').match(/^.*(\$\{?RUN\b|\$\{run\[).*$/gm);
  assert.deepEqual(runs.map((l) => l.slice(0, 40)), ['[[ $RUN =~ ^[A-Za-z0-9/._@:=+-]+(\\ [A-Za', 'read -ra run <<<"$RUN"; prog=$(type -P -', 'if [[ ${prog##*/} == bash && ${run[1]:-}', '  file=${run[1]:-}; [[ -e $file ]] || fi', 'echo "Your command: $RUN"', '( umask 077; : >> "$LOG" ) && chmod 600 ', START.slice(0, 40)], 'where the script takes RUN');
  assert.ok(sh.endsWith(`\n${START}\n}\n`), 'the start of the command is not the end of the script'); assert.ok(sh.includes(' With -p this bash does not read BASH_ENV or SHELLOPTS.\n') && !/takes no settings/.test(sh), 'what -p leaves out'); const at = sh.indexOf("\nset +x +v +m; trap '' INT QUIT TSTP\nuptime_s\n"), check = sh.slice(at + 1, sh.indexOf(START)); assert.ok(at > 0, 'the last check does not begin with the keys off');
  assert.doesNotMatch(check.replace(/^#.*$/gm, '').replace(/die ".*"/g, ''), /echo|printf|\$\((?!\()|`|sleep|look|read|wait|[<>]{1,2} *["$/&]|&$/m, 'something between the last check and the start of the command writes, opens or waits');
  assert.deepEqual(sh.match(/^.*"\$LOG".*$/gm).map((l) => l.slice(0, 49)), ['( umask 077; : >> "$LOG" ) && chmod 600 "$LOG" &&'], 'where the script opens the log'); assert.ok(sh.indexOf('exec 3>> "$LOG"') < sh.indexOf('\nwhile :; do\n'), 'the log is opened after the wait began');
  const need = '`NEED`', second = `${HANDOFF} (a second)`;
  const CHANGE = 'Change only the seconds, the pauses, the services and the name of your own script. Leave the order, the names and the quotes as they are. '
    + 'Then neither a start or end lost in copying nor a line break makes the line run your command without the check.';
  const pasted = (q, prompt) => `Read the line before you paste it, because the pause can start at once. The script does not notice a digit missing in ${q('NEED')}, a letter missing in the name of a service, or the name of another file that is there too. Before it waits, it prints ${q('Your command:')} and ${q('NEED')}. At the prompt ${prompt} the line is not whole: press Ctrl-C and `
    + `paste both lines again. After an error, first look for ${q('Your command:')}, which the script prints after its first checks. If it is there, do not paste again while the script runs. `
    + 'If it is not, and the prompt is back, fix what the error names and paste both lines again.';
  assert.ok(sh.includes('\necho "Your command: $RUN"\nfor _ in 1 2 3 4 5; do got=$(look)') && sh.includes(' s. NEED=$NEED s."\n'), 'the script does not print what the texts tell a person to look for, or prints it late');
  const SIGNS = '/ . _ @ : = + -'; assert.ok(sh.includes(`[[ $RUN =~ ^[A-Za-z0-9${SIGNS.replaceAll(' ', '')}]+(`), 'the signs that RUN may have');
  const apart = (q) => `Write the command in plain words, with only letters, digits and ${q(SIGNS)}. No shell reads it, so anything else goes into a script of your own. ` + 'The terminal has no part in it: no key stops it, and neither does a closed window. It cannot ask you anything either. A question gets no answer, and an upgrade that asks one can end there with the node stopped. '
    + `It runs in the folder where you started the script. What it prints goes to ${q('wait-for-pause.log')} there, and ${q('tail -f wait-for-pause.log')} shows it.`;
  whole(manual, ['4. Paste the command. For a plain restart:', '', '```bash', WHOSE, PLAIN, '```', '', 'Leave out `monad-rpc` if your node does not run it. This restart starts the services again and does not check that the node is in sync.', '', CHANGE, '', pasted(tick, '`>`'), '',
    `${need} is how many seconds your command needs, from its start until the node is in sync again. The ${chain.NEED} here is our plain restart of 77 seconds with room to spare. `
    + `An upgrade, a reboot or a long sync takes longer: measure it on your own node and set ${need} to that, for example \`NEED=300\`. The script counts a round as ${FAST / 1000} seconds (see Limits). `
    + `It takes the first pause ahead that holds ${need} and ${HANDOFF + CLEAR + clocks} rounds more, and skips shorter ones: ${CLEAR} rounds for your last block to get out, ${clocks} for the clocks (${two} seconds and a round) and ${second} for the step to your command. `
    + 'At the start it checks once more, with the real age of the newest round in the log, counted up to the next millisecond, so a pause that only just fits can still be refused then. '
    + `It runs your command only when the pause has begun and ${need} still fits into what is left of it, as long as the list is right, the assumptions under Limits hold, and nothing stops the script for more than a second between that last check and your command: `
    + 'the whole delay from its last look at the clock to your command has to fit into that second.', '',
    '**`RUN` is your command, and it runs by itself when the pause starts.** You may be away by then, so it has to bring the node back and check that it is in sync. ' + apart(tick)
    + ' A command that only stops the node would leave it down.', '', there(tick), '', lost(tick).first, '', ...lost(tick).work.map((x, i) => `${i + 1}. ${x}`), '', lost(tick).then, '', `3. ${lost(tick).look}`, '', lost(tick).cases, '', ...lost(tick).ends.map((x) => `- ${x}`), '', lost(tick).last, '',
    `For an upgrade, write a script that stops the node, installs the new version and starts it again. ${fails(tick)} ${own(tick)}`, '', `${file(tick)} Put the script into \`RUN\`. This one has a pause that holds 300 seconds:`, '', '```bash', WHOSE, UPGRADE, '```', '',
    'Read the release notes, prepare the config and download the packages before the wait, so that the stop stays short.', ''], 'the restart and the upgrade of MANUAL.md');
  whole(html, ['    <p>Leave out <code>monad-rpc</code> if your node does not run it.</p>', `    <p>${CHANGE}</p>`, `    <p>${pasted(code, '<code>&gt;</code>')}</p>`, '    <p><code>NEED</code> is how many seconds your command needs, from its start until the node is in sync again. ' + `A plain restart of ours took 77 seconds, so ${chain.NEED} leaves room. `
    + 'An upgrade, a reboot or a long sync takes longer: measure it on your own node and set <code>NEED</code> to that. The script skips a pause that leaves less than <code>NEED</code> after its start. '
    + `It assumes that a round takes at least ${FAST / 1000} seconds and that the clocks differ by less than ${two} seconds; no rule of the protocol says so. `
    + 'At the start it checks again, with the age of the newest round counted up, so a pause that only just fits can still be refused then. From that check to your command it allows a second at most.</p>',
    '    <p><strong><code>RUN</code> is your command, and it runs by itself when the pause starts,</strong> maybe when you are away. So it has to bring the node back and check that it is in sync. '
    + `The plain restart above does not check that. ${apart(code)}</p>`, `    <p>${there(code)}</p>`, `    <p>${lost(code).first}</p>`, '    <ol>', ...items(lost(code).work), '    </ol>', `    <p>${lost(code).then}</p>`, '    <ol start="3">', ...items([lost(code).look]), '    </ol>', `    <p>${lost(code).cases}</p>`, '    <ul>', ...items(lost(code).ends), '    </ul>', `    <p>${lost(code).last}</p>`,
    `    <p>For an upgrade, write a script that stops the node, installs the new version and starts it again. ${fails(code)} ${own(code)}</p>`, `    <p>${file(code)} In the command above, put the script into <code>RUN</code>:</p>`,
    `    <pre>${FORM}</pre>`], 'the upgrade of index.html');
  inOrder('the paragraph on the script', line('The numbers are rounds'), ['The script itself only writes `wait-for-pause.log`. It returns an error and does not run your command if the log shows no fresh round']);
  // the numbers of the lead's check of 22 December on four weeks of our own blocks
  inOrder('the paragraph on the times of the page', line('Do not restart by the times of the page'), ['They are a forecast', 'from 24 November to 22 December 2026, we tried 120,000 random moments.',
    'A countdown of five minutes ended before the validator\'s own last block in 0.6 % of them, and one of an hour in 2.3 %.', 'its clock is set back meanwhile', 'the page may not notice', 'The script goes by the round itself, from the log of the node']);
  inOrder('the paragraph on where the data come from', line('The stakes come from the staking precompile'), ['Each server first names its newest block',
    `more than ${LAG} blocks or ${SKEW} seconds behind the other gives its place`, 'have to agree on their time. The epoch',
    `${BEHIND} blocks behind the newest block of the slower server`, 'That block stays when a server is replaced later', `The reading ends with the newest block of the slower server and the ${['', 'nine'][LOOK - 9]} blocks before it, which both read by their numbers`, 'has to be the one the slower server told with it',
    'makes both ask once more, and a second mismatch fails the reading', 'The newest block is never older than the block read for the stakes',
    'an error, an empty result or no answer at all in one call takes nothing from the others', 'The whole answer is refused when a part of it is not JSON-RPC 2.0, has a wrong id or repeats an id', 'compared first, before any server is asked again or replaced',
    'gets a second try, then another one takes its place', 'a field that cannot be read, it also gets a second try, then gives its place, and both read those blocks again']);
  // 0.1.2: nothing goes by slotNumber any more, and what the calculation goes by in its place is said with its numbers
  assert.doesNotMatch(readme + manual + html + py + js + page, /slotNumber/, 'a text or a program still goes by slotNumber');
  inOrder('the paragraph on the round of a block', line('Most servers of the public RPC do not give the round of a block'), ['takes it from none of them and works it out from the authors', 'The author of a block led its round, and the authors of a group of blocks in a row', 'Each block stands in a later round than the one before it',
    'the times of the blocks limit how many: from the first of a group to the last', `no more than fit at ${FAST / 1000} seconds a round, with ${['', 'one', 'two'][SPARE]} seconds to spare`, 'No rule of the protocol says so', 'Every way to place a group counts',
    'keeps the first and the last of them', 'If a group fits nowhere, or if ten blocks fit in two places further apart than they can reach, there are no pauses at all']);
  inOrder('the paragraph on the first group', line('The first group is'), [`The first group is ${['', 'forty'][num(js, /\bFIRST = (\d+)/) - 39]} blocks in a row, about ${BACKS[0]} blocks before the newest one, or about ${BACKS[1]} or ${BACKS[2]} in the first minutes of an epoch`, 'from a block whose round is written in the code', 'That search ends once it has found a place that fits and tried the ones that overlap it', 'Everything after it goes by the round of the middle block of the group',
    'has to be long enough to fit its own place alone', 'At a wrong place forty rounds would need the right leaders, in the right order, by chance', 'By the stakes of 24 December 2026 two rounds had the same leader once in 65 times on mainnet and once in 185 on testnet',
    `As long as that happens no more often than once in ${1 / num(js, /\bSQUARES = ([\d.]+)/)} times, the chance that forty blocks fit a wrong place anywhere in the search is below one in a hundred billion`, 'If it is more often, MONwin gives no pauses', 'If the authors leave the middle block in more than one round, there are no pauses either, and a reading a little later takes other blocks']);
  // the chance that the manual tells: 40 of the rounds that 15 seconds allow, chosen in every way in both places, at the largest sum of squares that is taken
  const span = Math.floor((STILL + SPARE) / (FAST / 1000)) + 1, first = num(js, /\bFIRST = (\d+)/); let ways = 1; for (let i = 0; i < first; i++) ways *= (span - i) / (first - i);
  assert.ok(FURTHER * ways ** 2 * num(js, /\bSQUARES = ([\d.]+)/) ** first < 1e-11, 'the chance of a wrong place is above one in a hundred billion');
  inOrder('the paragraph on the newest blocks', line('The newest ten blocks are looked for from there'), ['a sample of the stakes: wrong stakes can still give the right authors for a few blocks',
    'Until the next one has blocks of its own, its stakes are checked only by comparing the two endpoints']);
  inOrder('the paragraph on the usual pace', line('MONwin gives pauses only while the network runs at its usual pace'), [`Each group of blocks may take ${STILL} seconds at most`, `From the middle of the first group to the first block of any other it may take ${num(js, /\bSLOW = ([\d.]+)/)} seconds a block and ${STILL} seconds more`,
    'stood still, was very slow or went through many rounds without a block', 'there are no pauses until the blocks that are read have come at the usual pace again', 'a few minutes, or up to half an hour when it happened at the end of an epoch', '14.3 million blocks on mainnet from 3 November to 23 December 2026', 'at one in 10,000 of them, and never for more than 30 seconds in a row']);
  inOrder('the groups of blocks that were checked', line('- Mainnet, all '), [`all 112,931 groups of ${['', 'forty'][num(js, /\bFIRST = (\d+)/) - 39]} blocks in a row and all 113,051 groups of ${['', 'ten'][LOOK - 9]}, each within one epoch`, 'The true round was never left out, and the middle block, the fifth of a ten, had only one round']);
  inOrder('the paragraph on the next epoch', line('The next epoch starts'), ['5,000 rounds after the round of the boundary block', `its own, those of the ${['', 'four'][MID - 3]} blocks before it and those of the ${['', 'five'][LOOK - MID - 5]} after it`, 'as they can when its leader also had the round before or after and no block came in that one, every start that is possible counts', 'when either set of stakes gives it to you', 'A pause can come out shorter that way, but not longer', `The schedule then ends ${num(js, /\bEPOCH_BLOCKS = (\d+)/).toLocaleString('en')} rounds after the first start that is possible, because the epoch after the next one can begin there`]);
  inOrder('the paragraph on the stakes of an epoch', line('The stakes of an epoch are fixed'), ['the earliest round in which the next epoch can start', `At the start of an epoch there are no pauses for about ${Math.round((LEAD + BACKS[2]) * 0.3 / 10) * 10} seconds at the usual pace, because the blocks that are read have to be from that epoch`,
    `the ${num(js, /\bSTART_DELAY = (\d+)/).toLocaleString('en')}th block after the boundary block is the first that has to be in the new epoch`, 'If many rounds before the start had no block, it takes longer']);
  const limits = lines.slice(lines.indexOf('## Limits')), bullet = (start) => limits.find((l) => l.startsWith(start));
  inOrder('the bullet on comparing', bullet('- The schedule is computed'), ['catches a server that is wrong alone in what both are asked', 'the stakes and the epoch, the authors of the blocks read, the times of the first, the middle and the last block of each group, and the newest block both have',
    'A newer block that only one of them names cannot be compared', 'can only take pauses away', 'leaves no pauses at all']);
  inOrder('the bullet on the times', bullet('- The ends of a pause'), ['counted from the two bounds of the newest round', 'The times of the day go from the time of the newest block both servers had',
    'only when you press Show pauses', 'only fills in the form', 'when the reading ended and how long ago that was']);
  inOrder('the bullet on the newest round', bullet('- The newest round has two bounds'), ['The late one is the round of the newest block both servers have',
    'read by its number and checked by the two servers against each other', 'not by the clock of your device', 'the later of the two servers first told a block as high', 'Where the authors leave more than one round for that block, the first of them counts, for both bounds', 'The countdown runs to this bound',
    'The early one goes on from the same round', 'a round for each block above the newest one of both, the fewest there can be, and the time since the question went out, and the highest result counts', 'A pause leaves the command and the list by it', 'The card shows the gap between the two, for example as "uncertain by 3 s or more"',
    'It does not hold what the page cannot see: a pace that has changed, rounds without a block just before the reading, or a sleep of the device during which its clock was set back',
    'a pause in the command can have begun already, and the script then skips it by the log', 'the countdown is late by as much', 'the reading fails as a whole and gives no pauses at all']);
  inOrder('the bullet on the pace', bullet('- The length of a round is measured over'), [`over ${BACK} recent blocks, or over ${BACKS[1]} or ${BACKS[2]} in the first minutes of an epoch`, 'in whole seconds', `over ${BACK} blocks the length is uncertain by about ${(100 / 0.3 / BACK).toFixed(1)} %`,
    'the shortest length that these times allow and the late one with the longest', 'about a second later for every five minutes ahead', 'If the chain has slowed down since those blocks, the countdown can end before the pause starts',
    'a pause can end before the time shown', `when the network stood still among those ${BACK} blocks for up to ${['four', 'four and a half', 'five'][Math.floor(((num(js, /\bSLOW = ([\d.]+)/) - 0.3) * (BACK - 4) + STILL) / 30) - 8]} minutes`,
    'comes out too long, up to about twice, and with it the times and the lengths of the pauses', 'The script is not misled by that, since it counts rounds']);
  inOrder('the bullet on the known block', bullet('- The search for the first group of blocks'), ['`since` in `chain.js` and `pauses.py`', `at most ${FURTHER.toLocaleString('en')} rounds past the place where that group would stand if every round since then had a block`, 'After that MONwin gives an error and no pauses, until `since` names a later block']);
  inOrder('the bullet on the length', bullet('- The length of a pause'), [`from ${CLEAR} rounds after your last round before it to your next round`, 'the same on the card, in the table, on the strip and in `pauses.py`', 'a forecast too']);
  inOrder('the bullet on the clock', bullet('- A clock of your device set forward'), ['makes the pauses look begun earlier', 'does not bring them back', 'sleeps and its clock is set back meanwhile', 'ends late, and the page may not notice']);
  inOrder('the bullet on a held terminal', bullet('- A terminal stopped with Ctrl-S'), ['keeps the script waiting before its last check', 'your command does not run', 'stopped by a signal', 'Once your command has started, neither holds it']);
  inOrder('the paragraph of the terminal on the page', tag('the last two lines of <code>python3 pauses.py 109</code>'), ['are the command above for validator 109 on mainnet', `when the length is ${SHORT / 60} minutes and both readings got the same data`,
    'Each counts from its own reading', 'A pause that began between the two readings, or starts within seconds, can be in one command and not in the other',
    'whose length is right at the limit', 'at the end of the known schedule']);
  inOrder('the header of the script', sh.slice(0, sh.indexOf('set -uo pipefail')).replace(/\n# ?/g, ' '), ['then runs your command', 'The script itself writes one file and changes nothing else on the machine',
    'from its start until the node is in sync again', 'It has to be the one for this network and this validator, which the script cannot check',
    `RUN: your command, in plain words: only letters, digits and ${SIGNS} can stand in it. No shell reads it, so anything else goes into a script of your own.`,
    'If it is bash and a file, the script looks for that file before the wait, and not again.',
    'RUN runs on its own when the pause starts, so it has to bring the node back without you. No key and no closed window reaches it, and it cannot ask you anything. What it prints goes to wait-for-pause.log, in the folder where you start the script.',
    'NEED, PAUSES and RUN stand in this order. The names PAUSES and RUN are inside the quotes, and the name of this script has quotes of its own. So neither a start or end lost in copying nor a line break makes the line run your command without the check.',
    `whose first round is still ahead and that holds NEED and ${CLEAR + clocks + HANDOFF} rounds more: ${CLEAR} after your last round, ${clocks} for the clocks and ${HANDOFF} for the step to your command`,
    'It runs your command only when the newest round', 'read last and checked again to be fresh', `${CLEAR} to ${LATE} rounds past your last round`,
    `as long as a round takes at least ${FAST / 1000} seconds and the clocks`, `differ by less than ${two} seconds`, 'holds the script for more than a second', 'Run it as root, inside tmux. The wait can take hours, and a lost connection can end it.', 'from the round and block_ts_ms fields of its proposed_block lines', 'Nothing promises that format',
    'A round is 1 to 15 digits, in a string or as a whole JSON number', 'has a time the script cannot read, or two', 'gives its round in another form', 'a line gives a key twice', 'that read finds no round', 'takes no older one in its place', 'A later read may find one',
    'Returns what your command returns.', 'it does not run your command and returns 1.']);
  inOrder('the docstring of pauses.py', py.split('\x22\x22\x22')[1].replace(/\s+/g, ' '), [`It lists the first ${ROWS} pauses ahead that are long enough in seconds by the forecast`, 'Its last two lines are the command for the node, as the page writes it: a comment with the network and the validator, and one line to run there',
    `the first ${ROWS} in the order of time whose first round is still ahead by the forecast and that hold ${chain.TAKES} rounds or more, as wait-for-pause.sh needs with NEED=${chain.NEED}`,
    'With the same data, the same length of a round and the same length asked for, the page gives the same command', 'Each counts from its own reading', 'by a pause that starts within seconds',
    'by one whose length is right at the limit', 'or by one at the end of the known schedule', 'The script checks the pauses again by the log of the node',
    'Do not restart by the times printed here: they are a forecast. The script goes by the round in that log and runs your command when the pause has begun.']);
  // whatever is said of Ctrl-C is this and nothing beside it: the key can reach the node late (what no test noticed, 2, the twelfth review)
  const said = (src) => (src.replace(/<[^>]*>/g, '').match(/[^.\n]*\bctrl-?c\b[^.\n]*\./gi) ?? []).map((x) => x.trim()), CTRL_C = (prompt) => [`At the prompt ${prompt} the line is not whole: press Ctrl-C and paste both lines again.`, 'Ctrl-C ends the wait only if it reaches the node before the last check.'];
  for (const [name, src, want] of [['MANUAL.md', manual, CTRL_C('`>`')], ['index.html', html, CTRL_C('&gt;')], ['pauses.py', py, []], ['page.js', page, []], ['wait-for-pause.sh', sh, []]]) assert.deepEqual(said(src), want, `what ${name} says of Ctrl-C`);
  for (const x of said(readme)) assert.ok(CTRL_C('`>`').includes(x), `README.md says of Ctrl-C what the manual does not: ${x}`);
  // no place is left where a person acts by the times of the page: the advice of the earlier rounds, wherever it stood, and "at most" where the start of a pause is told
  // the recipe for a restart by hand, in any of its words, wherever it stands; the script too: its header, and what it says
  for (const [name, src] of [['README.md', readme], ['MANUAL.md', manual], ['index.html', html], ['pauses.py', py], ['page.js', page], ['wait-for-pause.sh', sh]])
    for (const g of [/by hand only/i, /reaches 0/, /reach 0/, /shows? (0|zero)/i, /latest (start|moment)/, /wait for the next one, at/, /last five minutes/, /cannot time/, /without the script/, /restart now/i, /(script|pause\.sh\S*) says when/i, /node ask/i, /read -r?t/, /press enter/i, /by hand too/i,
      /the question comes/i, /for your answer/i, /as your answer/i, /later answer/i, /to restart by hand,/i, /only well before/i, /stop waiting/i])
      assert.doesNotMatch(src, g, `${name} still tells a person to act by the page, or by words that can reach a screen late`);
  assert.doesNotMatch(sh, /by hand|says when/i, 'wait-for-pause.sh sends a person to restart by hand');
  const start = page.indexOf('function card('); assert.ok(start > 0); for (const [name, text] of [['the card', page.slice(start, page.indexOf('\nconst pos', start))], ['the note on the card', tag('class="rw-card-note"')],
    ['the paragraph on being there', line('When you paste the line')], ['the paragraph on the times', line('Do not restart by the times')], ['the bullet on the two bounds', bullet('- The newest round has two bounds')], ['the bullet on the pace', bullet('- The length of a round')]])
    assert.doesNotMatch(text, /\bat most\b/, `${name} promises a start`);
  for (const g of ['Whatever both servers give is compared first', 'counted from the newest round of their own reading', 'catches a server that is wrong alone. If',
    'from the moment the page asked for that block', 'makes it shorter, not longer', 'both read the chain at about the same time', 'counted from the moment the page read the chain',
    'the ones the script takes with', 'the ones that `wait-for-pause.sh` takes with', 'shortly before the pause', 'Both bounds count with one length of a round', 'each time because the chain slowed down', 'the only ones that'])
    for (const [name, src] of [['MANUAL.md', manual], ['README.md', readme]]) assert.ok(!src.includes(g), `${name} still says "${g}"`);
  for (const [name, src] of [['index.html', html], ['pauses.py', py], ['page.js', page], ['wait-for-pause.sh', sh]])
    for (const g of ['both read the chain at about the same time', 'known only to', 'the script finds no round and refuses', 'the ones the script takes with', 'shortly before the pause']) assert.ok(!src.includes(g), `${name} still says "${g}"`);
  // the forecast is a forecast: no text promises more (the lead's addition 1 to the plan of round 8)
  for (const [name, src] of [['README.md', readme], ['MANUAL.md', manual], ['index.html', html], ['pauses.py', py], ['page.js', page], ['wait-for-pause.sh', sh], ['chain.js', js]])
    assert.ok(!/\b(surely|certainly)\b/i.test(src), `${name} says "${src.match(/\b(surely|certainly)\b/i)?.[0]}"`);
  assert.ok(!py.replace(/\s+/g, ' ').includes('Both programs check the pauses against the round at the moment they show them'), 'pauses.py still says that both check the pauses at the moment they show them');
});

// 2.10 of the seventh review: the page and the command line list as many pauses; a ROWS of 13 on the page passed every test
test('r7 2.10 ROWS is the same in page.js and in pauses.py', () => {
  const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  assert.equal(Number(read('page.js').match(/\bROWS = (\d+)/)[1]), Number(read('pauses.py').match(/^CLEAR, ROWS = \d+, (\d+)/m)[1]));
});

// ---- 0.1.2: the round of a block comes from the authors, and the search begins at a block whose round is written in both programs. The pretend RPC of
// the tests brings a known block of its own, so a wrong one would go by there. That of mainnet is as our own node recorded it on 23 December 2026
test('0.1.2 the known blocks are the true ones, and both programs go by the same numbers', () => {
  assert.deepEqual(NETWORKS.mainnet.since, [133300000, 133461653]); assert.deepEqual(NETWORKS.testnet.since, [90750000, 91420210]);
  const js = readFileSync(new URL('../chain.js', import.meta.url), 'utf8'), names = ['FIRST', 'LOOK', 'FURTHER', 'SPARE', 'STILL', 'SLOW', 'SQUARES', 'BEHIND', 'LAG', 'EPOCH_BLOCKS', 'START_DELAY', 'BATCH', 'PAGES', 'SKEW', 'FAST'];
  const of = (name) => JSON.parse(js.match(new RegExp(`\\b${name} = (\\[[\\d, ]+\\]|[\\d.]+)`))[1]);
  const py = execFileSync('python3', ['-B', '-c', `import json, pauses as p; print(json.dumps([p.NETWORKS["mainnet"]["since"], p.NETWORKS["testnet"]["since"], p.BACK, ${names.map((n) => 'p.' + n).join(', ')}]))`], { cwd: new URL('..', import.meta.url) });
  assert.deepEqual(JSON.parse(py), [NETWORKS.mainnet.since, NETWORKS.testnet.since, of('BACK'), ...names.map(of)]);
  // the middle one of forty blocks and of ten, and the blocks from the first one that is read to the newest, besides those of BACK
  assert.match(js, /^const MID = \(n\) => n \/ 2 - 1; /m); assert.match(js, /^const LEAD = LOOK - 1 - MID\(LOOK\) \+ MID\(FIRST\); /m);
  assert.deepEqual(JSON.parse(execFileSync('python3', ['-B', '-c', 'import json, pauses as p; print(json.dumps([p.MID(p.FIRST), p.MID(p.LOOK), p.LEAD]))'], { cwd: new URL('..', import.meta.url) })), [19, 4, 24]);
});

// ---- 0.1.1: a pause at the end of the known schedule can be shorter than the least width of its bar. Then the bar reached under the hatching, which took
// the pointer, and no tip showed. No test here draws a page, so this holds the two rules; they were tried in a browser
test('0.1.1 the strip: a bar stands above the hatching, and the hatching takes no pointer', () => {
  const css = readFileSync(new URL('../page.css', import.meta.url), 'utf8');
  const rule = (name) => { const found = css.split('\n').filter((l) => l.startsWith(name + ' {')); assert.equal(found.length, 1, `${name}: ${found.length} rules`); return found[0]; };
  assert.match(rule('.rw .rw-strip .rw-bar'), / position: absolute; z-index: 1;.* min-width: 3px;/); assert.match(rule('.rw-strip u'), / pointer-events: none;/); assert.doesNotMatch(rule('.rw-strip u'), /z-index/);
});

test('0.1.1 the tests on GitHub: started by hand, with the right to read only, and what others wrote is held by its commit', () => {
  // the whole file without its comments, so that no change of it goes by: a right, a commit, a step or a condition of a step or of the job, in any form of YAML
  // (3 of the list of the seventeenth review, Codex, 23 December: if : and 'if': went by a check of the steps)
  const yml = readFileSync(new URL('../.github/workflows/tests.yml', import.meta.url), 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  assert.equal(yml, `name: tests
on: workflow_dispatch
permissions:
  contents: read
jobs:
  tests:
    strategy:
      fail-fast: false
      matrix:
        os: [ubuntu-22.04, ubuntu-24.04]
    runs-on: \${{ matrix.os }}
    timeout-minutes: 60
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 22
      - name: the page and the calculation
        run: npm test
      - name: pauses.py and validators.py
        if: \${{ !cancelled() }}
        run: python3 -m unittest discover test
      - name: wait-for-pause.sh
        if: \${{ !cancelled() }}
        run: bash test/wait.test.sh
`);
});

// the one check that goes to the network, once a day (24 December 2026). Its file is held whole as well, with what others wrote at the commits of the tests
test('the daily check on GitHub: the right to read only, the commits of the tests, both networks, a box for the alarm, and a reading as long as on the page', () => {
  const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8'), bare = (f) => read('.github/workflows/' + f).split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  const live = bare('live.yml'), [checkout, node] = bare('tests.yml').match(/uses: .*/g);
  assert.deepEqual([...live.matchAll(/\b\d+ (\w+)[,\]]/g)].map((m) => m[1]), Object.keys(NETWORKS), 'the networks of the daily check are not those of chain.js');
  assert.equal(read('test/live.mjs').match(/\bLONG = (\d+)/)[1], read('page.js').match(/\bSTUCK = (\d+)/)[1], 'a reading of the daily check may not take as long as one of the page');
  assert.equal(live, `name: live
on:
  schedule:
    - cron: '17 7 * * *'
  workflow_dispatch:
    inputs:
      alarm:
        description: End with an error at once, to see that the mail comes
        type: boolean
        default: false
permissions:
  contents: read
jobs:
  live:
    strategy:
      fail-fast: false
      matrix:
        who: [109 mainnet, 132 testnet]
    runs-on: ubuntu-24.04
    timeout-minutes: 90
    steps:
      - name: the alarm
        if: \${{ inputs.alarm }}
        run: |
          echo "::error::This is the alarm, started by hand. Nothing is wrong with MONwin."
          exit 1
      - ${checkout}
        with:
          persist-credentials: false
      - ${node}
        with:
          node-version: 22
      - name: both programs, and the servers
        run: node test/live.mjs \${{ matrix.who }}
`);
});

// ---- since 24 December 2026 the README is short, and MANUAL.md has the text that stood there. What a person copies from the README is what the manual gives,
// and the header of the script sends to its Limits
test('the README: the sum of the script, the commands of the manual, both assumptions under Limits, links that lead somewhere, and 1,000 words at most', () => {
  const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8'), readme = read('README.md'), manual = read('MANUAL.md'), sh = read('wait-for-pause.sh');
  // the sum of the file as it is here, and no other sum; the lines for the node, the restart first, then the upgrade
  assert.deepEqual(readme.match(/\b[0-9a-f]{64}\b/g), [createHash('sha256').update(readFileSync(new URL('../wait-for-pause.sh', import.meta.url))).digest('hex')], 'the sum of the script in README.md');
  const commands = (text) => (text.match(/```[a-z]*\n[^`]*```/g) ?? []).filter((x) => x.includes('pause.sh'));
  assert.equal(commands(manual).length, 2); assert.deepEqual(commands(readme), commands(manual), 'the commands of README.md are not those of MANUAL.md, in their order');
  assert.ok(commands(readme)[0].includes(`NEED=${chain.NEED} `), `the restart is not for NEED=${chain.NEED}`);
  // the header of the script names this part for its two assumptions
  assert.ok(sh.includes('(see Limits in the README)')); const parts = readme.split(/\n(?=## )/), limits = parts.filter((x) => x.startsWith('## Limits\n')); assert.equal(limits.length, 1, 'README.md has no part Limits, or more than one');
  const num = (k) => Number(sh.match(new RegExp(`\\b${k}=(\\d+)`))[1]);
  for (const x of [`at least ${num('FAST_MS') / 1000} seconds`, `less than ${['', 'one', 'two', 'three'][num('AHEAD_MS') / 1000]} seconds`]) assert.ok(limits[0].includes(x), `the Limits of README.md lack "${x}"`);
  // every link to a file of ours, and to a part of it, as GitHub names the parts
  const slug = (h) => h.replace(/^#+ /, '').toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '').replaceAll(' ', '-'), to = [...readme.matchAll(/\]\((?!https:\/\/)([^)]*)\)/g)].map((m) => m[1].split('#'));
  assert.ok(to.some(([file]) => file === 'MANUAL.md'), 'README.md does not lead to MANUAL.md');
  for (const [file, part] of to) { const text = file ? read(file) : readme; assert.ok(part === undefined || text.split('\n').filter((l) => /^#+ /.test(l)).map(slug).includes(part), `README.md leads to ${file}#${part}, which is not there`); }
  const words = readme.split(/\s+/).filter(Boolean).length; assert.ok(words <= 1000, `README.md has ${words} words, and the manual is there for more`);
});
test('the version of this release', () => assert.equal(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version, '0.1.2'));
