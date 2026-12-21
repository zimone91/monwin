// node --test        page.js itself, in the pretend browser of dom.mjs and against the pretend RPC of fakerpc.py. Needs python3.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { browser, fakeRpc, restore, PLAIN } from './dom.mjs';
import { NETWORKS } from '../chain.js';

let n = 0;
afterEach(restore);
async function page(scenario) {                                     // a fresh page.js on a fresh document, reading the pretend chain
  const rpc = await fakeRpc(scenario); rpc.use(NETWORKS);
  const b = browser((await rpc.time()) + 1); await import(`../page.js?page=${++n}`);       // the clock: a second after the newest block
  return { ...b, rpc };
}
const settle = () => new Promise((r) => setTimeout(r, 50));

test('a validator that is not in the set: no advice to restart at any moment (Codex 1.4)', async () => {
  for (const [scenario, id] of [[{ ...PLAIN, servers: [{ empty: true }, { by: 'other', empty: true }] }, 109], [PLAIN, 999]]) {      // an empty answer of the RPC; a mistyped number
    const p = await page(scenario);
    try {
      await p.ask(id); const said = p.$('state').textContent;
      assert.match(said, /not in the active set|suspiciously small/, said); assert.doesNotMatch(said, /any moment/i, said); assert.equal(p.$('out').hidden, true);
    } finally { p.rpc.stop(); }
  }
});

test('the command for the node holds only pauses of the chosen length or longer, and NEED (Codex 2.1)', async () => {
  const p = await page(PLAIN);
  try {
    await p.ask(97);                                                // a large validator: this schedule has no pause of 4 minutes for it
    assert.match(p.$('caption').textContent, /^No pause of 4 minutes or longer/);
    assert.doesNotMatch(p.$('code').textContent, /PAUSES=/, p.$('code').textContent); assert.equal(p.$('copy').hidden, true);
    p.$('longest').dispatch('click');                               // the longest ones are for looking only
    assert.doesNotMatch(p.$('code').textContent, /PAUSES=/, p.$('code').textContent);
    p.$('longest').dispatch('click');
    await p.ask(109);
    const code = p.$('code').textContent, pairs = code.match(/PAUSES="([^"]+)"/)[1].split(' ').map((x) => x.split('-').map(Number));
    assert.match(code, /\nNEED=160 bash wait-for-pause\.sh "\$PAUSES" && /, code);
    for (const [a, b] of pairs) assert.ok((b - a) * 0.3 >= 239.9, `${a}-${b} is shorter than 4 minutes`);
  } finally { p.rpc.stop(); }
});

test('without a picked pause the page does not show one as on by the clock alone (Codex 1.5)', async () => {
  const p = await page(PLAIN);
  try {
    await p.ask(109);
    const [a] = p.$('rows').children[0].children[4].textContent.split('-').map(Number);
    p.jump((a + 4 - (PLAIN.tip + 160990)) * 0.3 + 2);              // the clock passes the start of the pause, the chain does not move
    document.hidden = true; p.tick();                                // a tab in the background: no new reading that would outlive this test
    assert.doesNotMatch(p.$('next').className, /rw-on/); assert.doesNotMatch(p.$('what').textContent, /^A pause is on/, p.$('what').textContent);
    const bar = p.$('strip').querySelectorAll('button').find((b) => b.pause?.from === a);      // Л: the strip says it is the forecast too
    assert.match(bar.getAttribute('aria-label'), /by the forecast/, bar.getAttribute('aria-label'));
  } finally { p.rpc.stop(); }
});

test('a validator ID that is not a whole number is refused before any request (Codex 8.4)', async () => {
  const p = await page(PLAIN);
  try {
    for (const id of ['12abc', '1e3', '99999999999999999999', '0', '007']) {
      await p.ask(id); assert.match(p.$('state').textContent, /whole number/, p.$('state').textContent); assert.equal(p.$('out').hidden, true);
    }
  } finally { p.rpc.stop(); }
});

test('when copying or the sound fails, the page says so (Codex 8.3)', async () => {
  const p = await page(PLAIN), rejected = [], seen = (e) => rejected.push(e);
  process.on('unhandledRejection', seen);
  try {
    await p.ask(109);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('not allowed')) }, configurable: true });
    p.$('copy').dispatch('click'); await settle();
    assert.match(p.$('copy').textContent, /copy it by hand/, p.$('copy').textContent);
    const before = globalThis.AudioContext; globalThis.AudioContext = class { constructor() { throw new Error('no sound here'); } };
    try {
      const row = p.$('rows').children[0], button = row.children[5].children[0];
      p.$('rows').dispatch('click', { target: button }); await settle();
      assert.match(p.$('state').textContent, /does not allow the sound/, p.$('state').textContent);
      assert.equal(p.events.filter((e) => e.what === 'picked').length, 0);
    } finally { globalThis.AudioContext = before; }
    assert.deepEqual(rejected, []);
  } finally { process.off('unhandledRejection', seen); delete navigator.clipboard; p.rpc.stop(); }
});

/**
 * Web Audio that turns on when wake() is called (at once with on: true). Its clock runs in real time, as a browser's does: while a pause
 * is picked the page waits on it, also between requests to the RPC. Its timers do not hold the test up at the end. tones: every tone
 * made, with the time it starts at (at) and whether it was cut off from the output (cut). suspend() stops the sound as a browser does,
 * and says so through onstatechange.
 */
function audio(on) {
  const t0 = performance.now(), clock = () => (performance.now() - t0) / 1000, tones = [];
  const node = (tone) => {
    const n = { type: '', frequency: { value: 0 }, gain: { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {} }, onended: null, at: null, cut: false,
      connect(x) { return x ?? this; }, disconnect() { this.cut = true; }, start(at) { this.at = at ?? clock(); }, stop(at) { setTimeout(() => this.onended?.(), Math.max(0, (at - clock()) * 1000)).unref(); } };
    if (tone) tones.push(n);
    return n;
  };
  const box = { wake: () => {}, tones, clock };
  box.Context = class { state = on ? 'running' : 'suspended'; onstatechange = null; destination = {}; constructor() { box.last = this; } get currentTime() { return clock(); }
    resume() { return new Promise((ok) => { box.wake = () => { this.state = 'running'; ok(); }; }); }
    suspend() { this.state = 'suspended'; this.onstatechange?.(); return Promise.resolve(); }
    createOscillator() { return node(true); } createGain() { return node(); } createConstantSource() { return node(); } };
  return box;
}
const picked = (p) => p.$('rows').querySelectorAll('tr').filter((tr) => tr.className === 'rw-picked').length;
const pickRow = (p, tr) => p.$('rows').dispatch('click', { target: tr });

test('6.2 a pick that waits for the sound while another validator is asked: it does not stay', async () => {
  const p = await page(PLAIN), sound = audio(false), before = globalThis.AudioContext, errors = [], seen = (e) => errors.push(e);
  globalThis.AudioContext = sound.Context; process.on('unhandledRejection', seen);
  try {
    await p.ask(109);
    pickRow(p, p.$('rows').querySelectorAll('tr')[0]);              // the browser asks for the sound to be turned on...
    const second = p.ask(104);                                       // ...and meanwhile another validator is asked
    sound.wake(); await second; await settle();
    assert.ok(!p.events.some((e) => e.what === 'picked'), 'the pick for the old answer stayed');
    assert.equal(picked(p), 0); assert.deepEqual(errors.map(String), []);
  } finally { globalThis.AudioContext = before; process.off('unhandledRejection', seen); p.rpc.stop(); p.$('off').dispatch('click'); }
});

test('6.2 a new reading of the chain that moves the picked pause: its sound goes off, and the page says so', async () => {
  const p = await page(PLAIN), sound = audio(true), before = globalThis.AudioContext, errors = [], seen = (e) => errors.push(e);
  const moved = { 109: '-7000000000000000000000000', 104: '7000000000000000000000000' }, other = await fakeRpc({ ...PLAIN, servers: [{ tamper: moved }, { by: 'other', tamper: moved }] });
  globalThis.AudioContext = sound.Context; process.on('unhandledRejection', seen);
  try {
    await p.ask(109);
    pickRow(p, p.$('rows').querySelectorAll('tr').at(-1)); await settle();      // a pause far ahead, so that the reading is not held back for it
    assert.ok(p.events.some((e) => e.what === 'picked') && picked(p) === 1, 'the pick did not take');
    other.use(NETWORKS); p.jump(400); p.tick();                       // the stakes read differently now, and a new reading is due
    for (let i = 0; i < 600 && !p.events.some((e) => e.what === 'dropped'); i++) await settle();
    assert.ok(p.events.some((e) => e.what === 'dropped'), 'the sound stayed on for a pause that is no longer there');
    assert.match(p.$('state').textContent, /moved the pause you picked/); assert.equal(picked(p), 0); assert.deepEqual(errors.map(String), []);
  } finally { globalThis.AudioContext = before; process.off('unhandledRejection', seen); p.rpc.stop(); other.stop(); p.$('off').dispatch('click'); }
});

test('8.2 the version from the list of the Foundation is shown only while the list is fresh, also on a page that stays open', async () => {
  const p = await page(PLAIN), real = globalThis.fetch, at = p.start - 1780;       // 1780 s before the clock of the page: just fresh
  globalThis.fetch = (url, o) => (String(url).endsWith('validators-mainnet.json') ? Promise.resolve(new Response(JSON.stringify({ at, expected: '0.17.1', validators: { 109: ['Example node', true] } }))) : real(url, o));
  try {
    await p.ask(109); assert.match(p.$('facts').textContent, /Runs 0\.17\.1/);
    document.hidden = true; p.jump(20); p.tick();                      // a tab in the background: no new reading, no pause begins, but the list grows old
    assert.doesNotMatch(p.$('facts').textContent, /Runs 0\.17\.1/, 'a list of half an hour ago still speaks for the node');
  } finally { globalThis.fetch = real; p.rpc.stop(); }
});

// ---- the second review of the fixes (Codex, 20 December): В, Д, Л, И, and the gaps of 2.1, 3.2 and 8.4
const settled = async (p, what) => { for (let i = 0; i < 600 && !p.events.some((e) => e.what === what); i++) await settle(); };

test('В a new reading in which the servers disagree: the pick, its sound and the command go, and the page says why', async () => {
  const p = await page(PLAIN), sound = audio(true), before = globalThis.AudioContext, errors = [], seen = (e) => errors.push(e);
  const split = await fakeRpc({ ...PLAIN, servers: [{}, { by: 'other', tamper: { 109: '-7000000000000000000000000', 104: '7000000000000000000000000' } }] });
  globalThis.AudioContext = sound.Context; process.on('unhandledRejection', seen);
  try {
    await p.ask(109); pickRow(p, p.$('rows').querySelectorAll('tr').at(-1)); await settle(); assert.equal(picked(p), 1, 'the pick did not take');
    split.use(NETWORKS); p.jump(400); p.tick(); await settled(p, 'dropped');
    assert.ok(p.events.some((e) => e.what === 'dropped'), 'the pick and its sound stayed');
    assert.doesNotMatch(p.$('code').textContent, /PAUSES=/, p.$('code').textContent); assert.equal(p.$('copy').hidden, true);
    assert.match(p.$('state').textContent, /disagree/, p.$('state').textContent); assert.deepEqual(errors.map(String), []);
  } finally { globalThis.AudioContext = before; process.off('unhandledRejection', seen); p.rpc.stop(); split.stop(); p.$('off').dispatch('click'); }
});

test('Д an answer that is gone takes the command and the pick with it: not in the set at a new reading, a wrong ID after a pick', async () => {
  const stake = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url))).epochs[0].validators.find((v) => v[0] === 109)[2];
  const p = await page(PLAIN), sound = audio(true), before = globalThis.AudioContext, gone = await fakeRpc({ ...PLAIN, servers: [{ tamper: { 109: '-' + stake } }, { by: 'other', tamper: { 109: '-' + stake } }] });
  globalThis.AudioContext = sound.Context;
  try {
    await p.ask(109); pickRow(p, p.$('rows').querySelectorAll('tr').at(-1)); await settle();
    gone.use(NETWORKS); p.jump(400); p.tick();
    for (let i = 0; i < 600 && !/not in the active set/.test(p.$('state').textContent); i++) await settle();
    assert.match(p.$('state').textContent, /not in the active set/, p.$('state').textContent);
    assert.doesNotMatch(p.$('code').textContent, /PAUSES=/, p.$('code').textContent); assert.equal(p.$('copy').hidden, true);
    p.rpc.use(NETWORKS); p.events.length = 0; await p.ask(109); pickRow(p, p.$('rows').querySelectorAll('tr').at(-1)); await settle(); assert.equal(picked(p), 1);
    await p.ask('1111111111');                                       // a wrong ID while a pause is picked
    assert.match(p.$('state').textContent, /whole number/); assert.ok(p.events.some((e) => e.what === 'dropped'), 'the pick stayed');
    assert.doesNotMatch(p.$('code').textContent, /PAUSES=/, p.$('code').textContent); assert.equal(p.$('copy').hidden, true);
  } finally { globalThis.AudioContext = before; p.rpc.stop(); gone.stop(); p.$('off').dispatch('click'); }
});

test('Л a pick that is turned off while the browser turns the sound on does not come back', async () => {
  const p = await page(PLAIN), sound = audio(true), before = globalThis.AudioContext;
  globalThis.AudioContext = sound.Context;
  try {
    await p.ask(109); pickRow(p, p.$('rows').querySelectorAll('tr').at(-1)); await settle(); assert.equal(picked(p), 1);
    sound.last.state = 'suspended';                                  // the browser has stopped the sound: the next pick has to wake it
    pickRow(p, p.$('rows').querySelectorAll('tr').at(-2)); await settle();
    p.$('off').dispatch('click');                                    // turned off while the browser is still at it
    await new Promise((ok) => setTimeout(ok, 900)); await settle();
    assert.equal(picked(p), 0, 'the pick came back'); assert.equal(p.events.at(-1).what, 'dropped', p.events.map((e) => e.what).join(','));
  } finally { globalThis.AudioContext = before; p.rpc.stop(); p.$('off').dispatch('click'); }
});

test('Л a sound that fails after the browser turned it on: the pick goes, and the page says so', async () => {
  const p = await page(PLAIN), before = globalThis.AudioContext, errors = [], seen = (e) => errors.push(e), no = () => { throw new Error('no sound'); };
  globalThis.AudioContext = class { state = 'running'; currentTime = 0; destination = {}; createOscillator = no; createGain = no; createConstantSource = no; close() { return Promise.resolve(); } };
  process.on('unhandledRejection', seen);
  try {
    await p.ask(109); pickRow(p, p.$('rows').querySelectorAll('tr').at(-1)); await settle(); p.tick(); await settle();
    assert.equal(picked(p), 0); assert.match(p.$('state').textContent, /sound/, p.$('state').textContent); assert.deepEqual(errors.map(String), []);
  } finally { globalThis.AudioContext = before; process.off('unhandledRejection', seen); p.rpc.stop(); p.$('off').dispatch('click'); }
});

test('И one reading of the chain at a time: a slow one is not begun again every minute, a stuck one is after three', async () => {
  const p = await page(PLAIN), real = globalThis.fetch; let calls = 0;
  try {
    await p.ask(109);
    globalThis.fetch = (url, o) => (String(url).startsWith('http://127.0.0.1') ? (calls++, new Promise(() => {})) : real(url, o));   // the servers go silent
    // the requests of the first reading fill the window of the rate for a second of real time, whatever the clock of the page says
    p.jump(400); p.tick(); for (let i = 0; i < 60 && !calls; i++) await settle(); await new Promise((ok) => setTimeout(ok, 300));   // both servers
    const first = calls; assert.ok(first > 0, 'no new reading began');
    p.jump(61); p.tick(); await settle(); assert.equal(calls, first, 'a second reading began while the first one still ran');
    p.jump(130); p.tick(); await settle(); assert.ok(calls > first, 'a stuck reading held the page up for good');
  } finally { globalThis.fetch = real; p.rpc.stop(); }
});

test('2.1 a picked pause shorter than the chosen length: no command for it', async () => {
  const p = await page(PLAIN), sound = audio(true), before = globalThis.AudioContext;
  globalThis.AudioContext = sound.Context;
  try {
    await p.ask(97);                                                // no pause of 4 minutes for it: the rows show the longest ones
    pickRow(p, p.$('rows').querySelectorAll('tr')[0]); await settle(); assert.equal(picked(p), 1);
    assert.doesNotMatch(p.$('code').textContent, /PAUSES=/, p.$('code').textContent); assert.match(p.$('code').textContent, /shorter than 4 minutes/);
  } finally { globalThis.AudioContext = before; p.rpc.stop(); p.$('off').dispatch('click'); }
});

test('3.2 the file of names is not taken from a redirect', async () => {
  const p = await page(PLAIN), real = globalThis.fetch, asked = [];
  globalThis.fetch = (url, o) => { if (String(url).endsWith('validators-mainnet.json')) asked.push(o?.redirect); return real(url, o); };
  try { await p.ask(109); assert.deepEqual(asked, ['error']); } finally { globalThis.fetch = real; p.rpc.stop(); }
});

test('8.4 an ID after the # that is not a whole number: no request at all', async () => {
  const rpc = await fakeRpc(PLAIN); rpc.use(NETWORKS);
  try {
    const b = browser(); location.hash = '#net=mainnet&id=1e3'; await import(`../page.js?page=${++n}`); await settle();
    assert.equal((await rpc.hits(0)) + (await rpc.hits(1)), 0); assert.equal(b.$('id').value, '');
  } finally { rpc.stop(); }
});

// ---- the second review of the fixes: О and Н
const cli = (rpc, args, more = {}) => JSON.parse(execFileSync('python3', ['-I', new URL('./find.py', import.meta.url).pathname, JSON.stringify({ net: 'mainnet', cli: args, rpc: rpc.urls, by: rpc.by, ...more })], { encoding: 'utf8' }).trim().split('\n').at(-1));

test('О the command line lists the pauses that the page puts into its command', async () => {
  const p = await page(PLAIN);
  try {
    await p.ask(109); const onPage = p.$('code').textContent.match(/PAUSES="([^"]+)"/)[1], said = cli(p.rpc, ['109', 'mainnet', '240']);
    assert.equal(said.out.match(/PAUSES="([^"]*)"/)?.[1], onPage, said.out);
  } finally { p.rpc.stop(); }
});

test('Н the list of names proves nothing by what it lacks, and a version from the future is not shown', async () => {
  const p = await page(PLAIN), real = globalThis.fetch; let at = p.start - 60;
  globalThis.fetch = (url, o) => (String(url).endsWith('validators-mainnet.json') ? Promise.resolve(new Response(JSON.stringify({ at, expected: '0.17.1', validators: { 109: ['Example node', true] } }))) : real(url, o));
  try {
    await p.ask(999); assert.match(p.$('state').textContent, /not in the active set/); assert.doesNotMatch(p.$('state').textContent, /Foundation/, p.$('state').textContent);
    await p.ask(109); assert.match(p.$('facts').textContent, /Runs 0\.17\.1/);
    at = p.start + 600; await p.ask(109); assert.doesNotMatch(p.$('facts').textContent, /Runs 0\.17\.1/, 'a list from ten minutes ahead speaks for the node');
  } finally { globalThis.fetch = real; p.rpc.stop(); }
});

// ---- the third review of the fixes (Codex, 20 December): № 2
test('№ 2 another ID or network in the form, not asked yet: the answer, its pick and its command go at once', async () => {
  const p = await page(PLAIN), sound = audio(true), before = globalThis.AudioContext;
  globalThis.AudioContext = sound.Context;
  const type = (v) => { p.$('id').value = v; p.$('id').dispatch('input'); };
  const changes = [['12abc', () => type('12abc')], ['an empty field', () => type('')], ['104', () => type('104')],
    ['a value the browser does not send', () => { p.$('id').value = '12abc'; p.$('id').dispatch('invalid'); }],          // the browser stops the form and says "invalid"
    ['testnet', () => { p.$('net').value = 'testnet'; p.$('net').dispatch('change'); }]];
  try {
    for (const [what, change] of changes) {
      p.events.length = 0; await p.ask(109); pickRow(p, p.$('rows').querySelectorAll('tr').at(-1)); await settle();
      assert.equal(picked(p), 1, `${what}: the pick did not take`); assert.match(p.$('code').textContent, /PAUSES=/);
      change();
      assert.equal(p.$('out').hidden, true, what); assert.equal(p.$('copy').hidden, true, what);
      assert.doesNotMatch(p.$('code').textContent, /PAUSES=/, `${what}: ${p.$('code').textContent}`); assert.ok(p.events.some((e) => e.what === 'dropped'), `${what}: the pick stayed`);
    }
    // a reading on its way when the field changes: it is not shown, and the button works again
    p.$('net').value = 'mainnet'; p.$('id').value = '109'; p.$('form').requestSubmit(); type('1090');
    for (let i = 0; i < 60; i++) await settle();
    assert.equal(p.$('out').hidden, true, 'the answer for 109 came after the field said 1090'); assert.equal(p.$('go').disabled, false);
  } finally { globalThis.AudioContext = before; p.rpc.stop(); p.$('off').dispatch('click'); }
});

test('№ 2 the command says its network and validator; "Copied" goes with a new command, and the clipboard holds the text on the page', async () => {
  const p = await page(PLAIN), sound = audio(true), before = globalThis.AudioContext; let clip = null;
  globalThis.AudioContext = sound.Context;
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { clip = t; } }, configurable: true });
  try {
    await p.ask(109); assert.match(p.$('code').textContent, /^# mainnet, validator 109\nPAUSES="/, p.$('code').textContent);
    const rows = p.$('rows').querySelectorAll('tr');
    pickRow(p, rows.at(-1)); await settle(); assert.equal(picked(p), 1, 'the pick did not take');
    p.$('copy').dispatch('click'); await settle();
    assert.equal(p.$('copy').textContent, 'Copied'); assert.equal(clip, p.$('code').textContent);
    pickRow(p, rows.at(-2)); await settle();                         // another pause, within the 4 s of "Copied"
    assert.notEqual(clip, p.$('code').textContent, 'the pick did not change the command');
    assert.equal(p.$('copy').textContent, 'Copy', '"Copied" next to a command that is not in the clipboard');
    // the command changes while the browser is still copying: the page does not say "Copied" for a text that is no longer there
    const slow = []; navigator.clipboard.writeText = (t) => new Promise((ok) => slow.push(() => { clip = t; ok(); }));
    p.$('copy').dispatch('click'); pickRow(p, rows.at(-1)); await settle();
    assert.equal(slow.length, 1, 'the copy did not begin'); slow.shift()(); await settle();
    assert.notEqual(clip, p.$('code').textContent, 'the pick did not change the command');
    assert.match(p.$('copy').textContent, /changed meanwhile/, p.$('copy').textContent);
  } finally { globalThis.AudioContext = before; delete navigator.clipboard; p.rpc.stop(); p.$('off').dispatch('click'); }
});

// ---- № 3: a new reading that fails in any way leaves nothing it did not confirm, and every reading has its limit
test('№ 3 a new reading that never comes back counts as failed after three minutes: the pick, Copy and the command go at once', async () => {
  const p = await page(PLAIN), sound = audio(true), before = globalThis.AudioContext, real = globalThis.fetch, errors = [], seen = (e) => errors.push(e);
  globalThis.AudioContext = sound.Context; process.on('unhandledRejection', seen);
  try {
    await p.ask(109); pickRow(p, p.$('rows').querySelectorAll('tr').at(-1)); await settle(); assert.equal(picked(p), 1, 'the pick did not take');
    globalThis.fetch = (url, o) => (String(url).startsWith('http://127.0.0.1') ? new Promise(() => {}) : real(url, o));   // the servers go silent
    p.jump(400); p.tick(); await settle();                           // a new reading begins and never comes back
    assert.match(p.$('code').textContent, /PAUSES=/, 'the command went before the reading was lost');
    p.jump(181); p.tick(); await settle();
    assert.doesNotMatch(p.$('code').textContent, /PAUSES=/, p.$('code').textContent); assert.equal(p.$('copy').hidden, true);
    assert.equal(picked(p), 0); assert.ok(p.events.some((e) => e.what === 'dropped'), 'the pick stayed');
    assert.match(p.$('state').textContent, /did not come back in 3 minutes/, p.$('state').textContent); assert.deepEqual(errors.map(String), []);
  } finally { globalThis.fetch = real; globalThis.AudioContext = before; process.off('unhandledRejection', seen); p.rpc.stop(); p.$('off').dispatch('click'); }
});

test('№ 3 times of blocks that are no dates: a new reading is refused and takes the pick and the command with it, a first one shows nothing', async () => {
  const p = await page(PLAIN), sound = audio(true), before = globalThis.AudioContext, errors = [], seen = (e) => errors.push(e);
  const odd = await fakeRpc({ ...PLAIN, servers: [{ time_shift: 0x100000000000 }, { by: 'other', time_shift: 0x100000000000 }] });
  globalThis.AudioContext = sound.Context; process.on('unhandledRejection', seen);
  try {
    await p.ask(109); pickRow(p, p.$('rows').querySelectorAll('tr').at(-1)); await settle(); assert.equal(picked(p), 1, 'the pick did not take');
    odd.use(NETWORKS); p.jump(400); p.tick(); await settled(p, 'dropped');
    assert.ok(p.events.some((e) => e.what === 'dropped'), 'the pick stayed');
    assert.doesNotMatch(p.$('code').textContent, /PAUSES=/, p.$('code').textContent); assert.equal(p.$('copy').hidden, true);
    assert.match(p.$('state').textContent, /cannot be right/, p.$('state').textContent);
    p.tick(); p.$('min').dispatch('change');                         // the page goes on with the old answer, and nothing throws
    await p.ask(109);                                                // a first reading of such a chain
    assert.equal(p.$('out').hidden, true); assert.match(p.$('state').textContent, /cannot be right/, p.$('state').textContent);
    assert.deepEqual(errors.map(String), []);
  } finally { globalThis.AudioContext = before; process.off('unhandledRejection', seen); p.rpc.stop(); odd.stop(); p.$('off').dispatch('click'); }
});

test('№ 3 a failed reading while drawing breaks: the pick, Copy and the command go first, and nothing escapes', async () => {
  const p = await page(PLAIN), sound = audio(true), before = globalThis.AudioContext, errors = [], seen = (e) => errors.push(e);
  globalThis.AudioContext = sound.Context; process.on('unhandledRejection', seen);
  try {
    // the last row is far ahead, and the first one starts more than 400 s from now: no countdown runs out in this test, so only the
    // failure draws the page
    await p.ask(109); pickRow(p, p.$('rows').querySelectorAll('tr').at(-1)); await settle(); assert.equal(picked(p), 1, 'the pick did not take');
    p.rpc.stop(); p.jump(400); p.tick();                            // the servers are gone, and a new reading begins
    p.$('strip').replaceChildren = () => { throw new Error('the drawing broke'); };      // from now on draw() throws at its first step
    for (let i = 0; i < 200 && !/failed/.test(p.$('state').textContent); i++) await settle();
    assert.match(p.$('state').textContent, /failed/, p.$('state').textContent);
    assert.doesNotMatch(p.$('code').textContent, /PAUSES=/, p.$('code').textContent); assert.equal(p.$('copy').hidden, true);
    assert.ok(p.events.some((e) => e.what === 'dropped'), 'the pick stayed'); assert.deepEqual(errors.map(String), []);
  } finally { globalThis.AudioContext = before; process.off('unhandledRejection', seen); p.rpc.stop(); delete p.$('strip').replaceChildren; p.$('off').dispatch('click'); }
});

test('№ 3 the first reading has its three minutes too: then it ends with a message, and the button works again', async () => {
  const p = await page(PLAIN);
  try {
    p.$('id').value = '109'; p.$('net').value = 'mainnet'; p.$('form').requestSubmit(); p.jump(181);       // the clock runs past the limit at once
    for (let i = 0; i < 200 && p.$('go').disabled; i++) await settle();
    assert.equal(p.$('go').disabled, false); assert.equal(p.$('out').hidden, true);
    assert.match(p.$('state').textContent, /took too long/, p.$('state').textContent);
  } finally { p.rpc.stop(); }
});

test('№ 3 a reading that is called off asks the servers nothing more', async () => {
  const p = await page(PLAIN), real = globalThis.fetch; let calls = 0;
  // every request to the servers of this test takes 100 ms longer, so that the reading is still on its way when the field changes
  // (readings of the pages of earlier tests may still try their stopped servers: those do not count)
  globalThis.fetch = async (url, o) => { if (p.rpc.urls.includes(String(url))) { calls++; await new Promise((ok) => setTimeout(ok, 100)); } return real(url, o); };
  try {
    p.$('id').value = '109'; p.$('net').value = 'mainnet'; p.$('form').requestSubmit(); await settle();
    assert.equal(p.$('go').disabled, true, 'the reading ended before the test could call it off'); assert.ok(calls > 0, 'no reading began');
    p.$('id').value = '1090'; p.$('id').dispatch('input'); const at = calls;       // the field changes while the reading is on its way
    for (let i = 0; i < 40; i++) await settle();
    assert.equal(calls, at, 'the reading went on after it was called off');
  } finally { globalThis.fetch = real; p.rpc.stop(); }
});

test('the share under the table says its epoch: of the running one, or of the next one for a validator that only joins there', async () => {
  const F = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8')).epochs[0], stake = String(F.validators.find((v) => v[0] === 109)[2]);
  const BORDER = { epoch: 2629, tip: 131452999, offsets: [[0, 162127], [131449999, 162128]] };
  for (const [now, said] of [[{}, /^Epoch 2629: one round in \d+ is yours, on average one every /], [{ 109: '-' + stake }, /^Epoch 2629\. From epoch 2630, one round in \d+ will be yours, on average /]]) {
    const p = await page({ ...BORDER, now });
    try { await p.ask(109); assert.match(p.$('known').textContent, said, p.$('known').textContent); } finally { p.rpc.stop(); }
  }
});

// ---- the fourth review (Codex, 20 December): 2.1
test('r4 2.1 the drawing breaks while the form changes to another validator: its command and Copy go anyway, and nothing escapes', async () => {
  const p = await page(PLAIN), sound = audio(true), before = globalThis.AudioContext;
  globalThis.AudioContext = sound.Context;
  try {
    await p.ask(109); pickRow(p, p.$('rows').querySelectorAll('tr').at(-1)); await settle();
    assert.equal(picked(p), 1, 'the pick did not take'); assert.match(p.$('code').textContent, /validator 109\nPAUSES=/);
    p.$('strip').replaceChildren = () => { throw new Error('the drawing broke'); };      // from now on draw() throws at its first step
    let escaped = null; p.events.length = 0;
    try { p.$('id').value = '104'; p.$('id').dispatch('input'); } catch (e) { escaped = e; }
    for (let i = 0; i < 5; i++) await settle();
    assert.equal(p.$('out').hidden, true); assert.equal(p.$('copy').hidden, true);
    assert.doesNotMatch(p.$('code').textContent, /PAUSES=|validator 109/, p.$('code').textContent);
    assert.ok(p.events.some((e) => e.what === 'dropped'), 'the pick stayed'); assert.equal(escaped, null, String(escaped));
  } finally { globalThis.AudioContext = before; p.rpc.stop(); delete p.$('strip').replaceChildren; p.$('off').dispatch('click'); }
});

test('r4 2.1 the asked ID with a space, or any field the browser does not accept: the answer, its pick and its command go', async () => {
  const p = await page(PLAIN), sound = audio(true), before = globalThis.AudioContext;
  globalThis.AudioContext = sound.Context;
  const changes = [['"109 " typed', () => { p.$('id').value = '109 '; p.$('id').dispatch('input'); }],
    ['"109" that the browser still calls invalid', () => { p.$('id').value = '109'; p.$('id').dispatch('invalid'); }]];
  try {
    for (const [what, change] of changes) {
      p.$('id').value = '109'; p.events.length = 0; await p.ask(109); pickRow(p, p.$('rows').querySelectorAll('tr').at(-1)); await settle();
      assert.equal(picked(p), 1, `${what}: the pick did not take`);
      change();
      assert.equal(p.$('out').hidden, true, what); assert.equal(p.$('copy').hidden, true, what);
      assert.doesNotMatch(p.$('code').textContent, /PAUSES=/, `${what}: ${p.$('code').textContent}`); assert.ok(p.events.some((e) => e.what === 'dropped'), `${what}: the pick stayed`);
    }
  } finally { globalThis.AudioContext = before; p.rpc.stop(); p.$('off').dispatch('click'); }
});

// ---- the fourth review: 2.2, and the two checks of a pick before and after the sound is turned on (1.1, № 3)
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
test('r4 2.2 the browser pauses the sound while a pause is picked: the pick goes with every tone it planned, the beeps of the pick too, and nothing turns the sound on again', async () => {
  const p = await page(PLAIN), sound = audio(true), before = globalThis.AudioContext;
  globalThis.AudioContext = sound.Context;
  try {
    await p.ask(109); p.events.length = 0; pickRow(p, p.$('rows').querySelectorAll('tr').at(-1)); await flush();
    assert.ok(p.events.some((e) => e.what === 'picked'), 'the pick did not take');
    const now = sound.clock(), ahead = sound.tones.filter((t) => t.at > now);
    assert.ok(ahead.length >= 2, `no tone planned ahead: ${sound.tones.length} tones`);      // the beeps of the pick, 50 ms on, and those a minute before
    sound.last.suspend();
    assert.ok(p.events.some((e) => e.what === 'dropped'), 'the pick stayed'); assert.equal(picked(p), 0);
    assert.deepEqual(ahead.filter((t) => !t.cut).map((t) => t.at), [], 'tones planned before the pause of the sound are still on');
    assert.match(p.$('state').textContent, /paused the sound/, p.$('state').textContent);
    const made = sound.tones.length; sound.last.state = 'running'; p.jump(30); p.tick(); await settle();
    assert.equal(sound.tones.length, made, 'a tone was made after the pick went'); assert.ok(!p.events.slice(-1).some((e) => e.what === 'picked'));
  } finally { globalThis.AudioContext = before; p.rpc.stop(); p.$('off').dispatch('click'); }
});

test('r4 2.2 the sound stops without a word from the browser: the next tick drops the pick and says why', async () => {
  const p = await page(PLAIN), sound = audio(true), before = globalThis.AudioContext;
  globalThis.AudioContext = sound.Context;
  try {
    await p.ask(109); p.events.length = 0; pickRow(p, p.$('rows').querySelectorAll('tr').at(-1)); await flush();
    assert.ok(p.events.some((e) => e.what === 'picked'), 'the pick did not take');
    sound.last.state = 'interrupted'; p.tick();
    assert.ok(p.events.some((e) => e.what === 'dropped'), 'the pick stayed'); assert.match(p.$('state').textContent, /paused the sound/);
  } finally { globalThis.AudioContext = before; p.rpc.stop(); p.$('off').dispatch('click'); }
});

test('r4 2.2 Off right after Pick: the two beeps of the pick go too', async () => {
  const p = await page(PLAIN), sound = audio(true), before = globalThis.AudioContext;
  globalThis.AudioContext = sound.Context;
  try {
    await p.ask(109); pickRow(p, p.$('rows').querySelectorAll('tr').at(-1)); await flush();
    const now = sound.clock(), ahead = sound.tones.filter((t) => t.at > now); assert.ok(ahead.length >= 2, 'the beeps of the pick are not ahead');
    p.$('off').dispatch('click');
    assert.deepEqual(ahead.filter((t) => !t.cut).map((t) => t.at), [], 'a tone of the pick is still on after Off');
  } finally { globalThis.AudioContext = before; p.rpc.stop(); }
});

test('r4 № 3 a pick while the last reading failed is refused, and the sound is not asked for', async () => {
  const p = await page(PLAIN), sound = audio(true), before = globalThis.AudioContext;
  globalThis.AudioContext = sound.Context;
  try {
    await p.ask(109); p.rpc.stop(); p.jump(400); p.tick();         // the servers are gone, and a new reading begins
    for (let i = 0; i < 200 && !/failed/.test(p.$('state').textContent); i++) await settle();
    p.events.length = 0; pickRow(p, p.$('rows').querySelectorAll('tr').at(-1)); await flush();
    assert.ok(!p.events.some((e) => e.what === 'picked'), 'a pick took after a failed reading'); assert.equal(sound.last, undefined, 'the sound was asked for');
    assert.match(p.$('state').textContent, /can be picked only when a reading succeeds again/, p.$('state').textContent);
  } finally { globalThis.AudioContext = before; p.rpc.stop(); }
});

test('r4 № 3 a reading that fails while the browser turns the sound on: the pick does not take', async () => {
  const p = await page(PLAIN), sound = audio(false), before = globalThis.AudioContext;
  globalThis.AudioContext = sound.Context;
  try {
    await p.ask(109); p.rpc.stop(); p.jump(400); p.tick();         // a new reading that will not come back
    p.events.length = 0; pickRow(p, p.$('rows').querySelectorAll('tr').at(-1)); await flush();       // the pick waits for the sound
    p.jump(200); p.tick();                                          // the reading is lost: it counts as failed
    assert.match(p.$('state').textContent, /failed/, p.$('state').textContent);
    sound.wake(); for (let i = 0; i < 10; i++) await settle();
    assert.ok(!p.events.some((e) => e.what === 'picked'), 'the pick took after the reading failed');
    assert.match(p.$('state').textContent, /changed while the sound was turned on/, p.$('state').textContent);
  } finally { globalThis.AudioContext = before; p.rpc.stop(); p.$('off').dispatch('click'); }
});

// ---- the fourth review: 2.3 and 2.5в, and two checks of № 3 that no test held (1.1)
/**
 * fetch with hands on the requests to the pretend RPC. hold(match, abortable) keeps back every request whose calls match until
 * release(n) sends the first n of them (all by default); a request kept back ends at once with an AbortError when its signal is
 * called off, as a real one does, unless abortable is false. seen counts the requests that reached fetch.
 */
function hands() {
  const real = globalThis.fetch, box = { seen: 0, open: 0, last: performance.now(), rules: [] };
  globalThis.fetch = (url, o) => {
    if (!String(url).startsWith('http://127.0.0.1')) return real(url, o);
    box.seen++; box.open++; box.last = performance.now(); const calls = JSON.parse(String(o?.body ?? '[]')), rule = box.rules.find((r) => r.match(calls));
    const answer = rule ? new Promise((ok, no) => {
      rule.queue.push(() => real(url, { ...o, signal: undefined }).then(ok, no));       // release() counts it as answered when it is
      if (rule.abortable && o?.signal) o.signal.addEventListener('abort', () => { rule.aborted++; no(new DOMException('This operation was aborted', 'AbortError')); });
    }) : real(url, o);
    return answer.finally(() => { box.open--; box.last = performance.now(); });
  };
  /** no request open, and none begun or ended for 1.5 s, longer than a wait for the rate of a server or before a second try: a reading has
   *  ended, or waits for something else. A request too quick to be seen open still counts by its times. */
  box.quiet = () => until(() => box.open === 0 && performance.now() - box.last > 1500, 'no request for 1.5 s');
  box.hold = (match, abortable = true) => {
    const r = { match, abortable, queue: [], answered: 0, aborted: 0 }; box.rules.push(r);
    return { get count() { return r.queue.length; }, get answered() { return r.answered; }, get aborted() { return r.aborted; }, done: () => box.rules.splice(box.rules.indexOf(r), 1),
      release: (n = Infinity) => { for (const go of r.queue.splice(0, n)) go().finally(() => { r.answered++; }); } };
  };
  box.restore = () => { globalThis.fetch = real; };
  return box;
}
const blockOf = (c) => (c.method === 'eth_getBlockByNumber' && /^0x[0-9a-f]+$/.test(c.params?.[0]) ? parseInt(c.params[0], 16) : null);
const until = async (f, what) => { for (let i = 0; i < 400; i++) { if (await f()) return; await settle(); } assert.fail(`waited in vain: ${what}`); };
const seconds = (text) => { const m = text.match(/(?:(\d+) min )?(\d+) s/); return m ? Number(m[1] ?? 0) * 60 + Number(m[2]) : NaN; };

test('r4 2.3 a first reading whose last part comes after its three minutes: nothing is shown, and the button works again', async () => {
  const p = await page(PLAIN), h = hands(), real = globalThis.fetch; let release; const held = new Promise((ok) => { release = ok; });
  globalThis.fetch = (url, o) => (String(url).endsWith('validators-mainnet.json') ? held.then(() => new Response('', { status: 404 })) : real(url, o));
  try {
    p.$('id').value = '109'; p.$('form').requestSubmit();
    await until(() => p.$('state').textContent.startsWith('Counting the pauses'), 'the reading of the chain to end'); await h.quiet();
    p.jump(181); release();                                       // the file of names comes 181 s after the reading began, by the clock of the page
    for (let i = 0; i < 10; i++) await settle();
    assert.equal(p.$('out').hidden, true, 'an answer was shown after its three minutes'); assert.equal(p.$('go').disabled, false);
    assert.match(p.$('state').textContent, /took too long/, p.$('state').textContent);
  } finally { globalThis.fetch = real; h.restore(); p.rpc.stop(); }
});

test('r4 2.3 a new reading whose last part comes after its three minutes: it is not written, and counts as failed', async () => {
  const p = await page(PLAIN), h = hands(), real = globalThis.fetch; let hold = false, release; const held = new Promise((ok) => { release = ok; });
  globalThis.fetch = (url, o) => (String(url).endsWith('validators-mainnet.json') ? (hold ? held : Promise.resolve()).then(() => new Response('', { status: 404 })) : real(url, o));
  try {
    await p.ask(109); assert.match(p.$('code').textContent, /PAUSES=/); const was = p.$('fresh').textContent;
    hold = true; const seen = h.seen; p.jump(301); p.tick();      // five minutes on: a new reading begins
    await until(() => h.seen > seen, 'the new reading to begin'); await h.quiet();
    p.jump(181); release();
    for (let i = 0; i < 10; i++) await settle();
    assert.match(p.$('state').textContent, /failed: it did not come back in 3 minutes/, p.$('state').textContent);
    assert.doesNotMatch(p.$('code').textContent, /PAUSES=/); assert.equal(p.$('copy').hidden, true); assert.equal(p.$('fresh').textContent.startsWith(was.slice(0, 20)), true);
  } finally { globalThis.fetch = real; h.restore(); p.rpc.stop(); }
});

test('r4 2.3 an older full reading that comes after a newer one of the watch is not written: the countdown does not go back', async () => {
  // The chain moves with the clock of the page here: 300 s on it is 1000 blocks further, when reading A asks; the watch asks a little
  // later and sees 62 blocks more. A waits for its old block of the length of a round until the watch has written what it read.
  const T0 = 131405365, p = await page({ ...PLAIN, tip: T0 }), sound = audio(true), before = globalThis.AudioContext, h = hands();
  globalThis.AudioContext = sound.Context;
  try {
    await p.ask(109); const tr = p.$('rows').querySelectorAll('tr').find((x) => Number(x.dataset.from) === 131567533); assert.ok(tr, 'no row 131567533');
    pickRow(p, tr); await flush(); assert.equal(picked(p), 1, 'the pick did not take');
    const heights = h.hold((cs) => cs.some((c) => c.method === 'eth_getBlockByNumber' && c.params?.[0] === 'latest')), old = h.hold((cs) => cs.some((c) => blockOf(c) !== null && blockOf(c) < T0 + 500));
    await new Promise((ok) => setTimeout(ok, 1300));             // the window of the rate of each server is empty again: A asks at once
    await p.rpc.settip(T0 + 1000); p.jump(300); p.tick();         // five minutes on: the full reading A begins, and the watch sees the jump
    assert.equal(heights.count, 2, 'reading A did not ask for the height at once'); heights.release(2);
    await until(() => heights.answered >= 2, 'the heights of reading A'); await p.rpc.settip(T0 + 1062);   // A has read the chain at T0 + 1000
    const at = seconds(p.$('clock').textContent);
    await until(() => heights.count >= 2, 'the heights of the watch'); heights.done(); heights.release();   // the watch reads at T0 + 1062
    await until(() => seconds(p.$('clock').textContent) < at - 10, 'the newer reading of the watch to be written');
    await until(() => old.count >= 1, 'A to ask for the old blocks of the length of a round');            // A waits there meanwhile
    const fresh = p.$('fresh').textContent, newer = seconds(p.$('clock').textContent);
    old.done(); old.release(); await until(() => old.answered >= 1 && h.open === 0, 'A to come back');
    for (let i = 0; i < 20; i++) await settle();
    assert.ok(seconds(p.$('clock').textContent) <= newer, `the countdown went back from ${newer} s to ${p.$('clock').textContent}`);
    assert.equal(p.$('fresh').textContent, fresh, 'the older reading was written');
  } finally { h.restore(); globalThis.AudioContext = before; p.rpc.stop(); p.$('off').dispatch('click'); }
});

// 2.2 of the fifth review (Codex, 21 December): a full reading that saw the chain before the watch did, at the same newest block, came
// later and put the times back: the countdown went from 24 to 17 s, or from 25 to 35 s with a server of it without the round of the
// newest block. Now it is not written. 60 rounds without a block at T1.
for (const gap of [false, true]) {
  test(`r5 2.2 a full reading that saw the chain before the watch did, at the same newest block${gap ? ', a server of it without the round of that block at first' : ''}: not written`, async () => {
    const T0 = 131405365, T1 = 131406392, servers = gap ? [{ by: 'Foundation', flaky_slots: { [T1]: 1 } }, { by: 'other' }] : undefined;
    const p = await page({ ...PLAIN, tip: T0, offsets: [[0, 160990], [T1, 161050]], ...(servers && { servers }) }), sound = audio(true), before = globalThis.AudioContext, h = hands();
    globalThis.AudioContext = sound.Context;
    try {
      await p.ask(109); const tr = p.$('rows').querySelectorAll('tr').find((x) => Number(x.dataset.from) === 131567533); assert.ok(tr, 'no row 131567533');
      pickRow(p, tr); await flush(); assert.equal(picked(p), 1, 'the pick did not take');
      const heights = h.hold((cs) => cs.some((c) => c.method === 'eth_getBlockByNumber' && c.params?.[0] === 'latest')), old = h.hold((cs) => cs.some((c) => blockOf(c) !== null && blockOf(c) < T0 + 500));
      await new Promise((ok) => setTimeout(ok, 1300));             // the window of the rate of each server is empty again: A asks at once
      await p.rpc.settip(T1); p.jump(300); p.tick();               // five minutes on: the full reading A begins, and the watch sees the jump
      assert.equal(heights.count, 2, 'reading A did not ask for the height at once'); heights.release(2);
      await until(() => heights.answered >= 2, 'the heights of reading A');                // A has read the newest block T1
      const at = seconds(p.$('clock').textContent);
      await until(() => heights.count >= 2, 'the heights of the watch'); heights.done(); heights.release();   // the watch reads T1 too, later
      await until(() => seconds(p.$('clock').textContent) < at - 10, 'the newer reading of the watch to be written');
      await until(() => old.count >= 1, 'A to ask for the old blocks of the length of a round');            // A waits there meanwhile
      const fresh = p.$('fresh').textContent, newer = seconds(p.$('clock').textContent);
      old.done(); old.release(); await until(() => old.answered >= 1 && h.open === 0, 'A to come back');
      for (let i = 0; i < 20; i++) await settle();
      assert.ok(Math.abs(seconds(p.$('clock').textContent) - newer) <= 2, `the countdown went from ${newer} s to ${p.$('clock').textContent}`);
      assert.equal(p.$('fresh').textContent, fresh, 'the older reading was written');
    } finally { h.restore(); globalThis.AudioContext = before; p.rpc.stop(); p.$('off').dispatch('click'); }
  });
}

test('r5 2.2 a new reading from servers further behind, which does not find the validator in the set: the answer on the page stays', async () => {
  // 109 is only in the next set here. The first reading is after the last block of epoch 2629, when the next set is known; the next one
  // comes from servers back before it, when it is not known yet, so 109 is in neither set they give.
  const F = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url))).epochs[0], stake = String(F.validators.find((v) => v[0] === 109)[2]);
  const p = await page({ epoch: 2629, tip: 131450080, offsets: [[0, 162127], [131449999, 162128]], next: { 160: '20000000000000000000' }, now: { 109: '-' + stake } });
  try {
    await p.ask(109); assert.match(p.$('known').textContent, /From epoch 2630/, p.$('known').textContent); const code = p.$('code').textContent, h = hands();
    try {
      await p.rpc.settip(131450020); p.jump(301); p.tick();        // a new reading, from servers that are 60 blocks back now
      await until(() => h.seen > 0, 'the new reading to ask'); await h.quiet();
    } finally { h.restore(); }
    assert.doesNotMatch(p.$('state').textContent, /not in the active set/, p.$('state').textContent);
    assert.equal(p.$('out').hidden, false, 'the answer went'); assert.equal(p.$('code').textContent, code, 'the command changed');
  } finally { p.rpc.stop(); }
});

test('r5 2.2 the watch reads a block read before with another round: the reading fails, and the pick and the command go', async () => {
  const T = 131405365, p = await page({ ...PLAIN, tip: T }), sound = audio(true), before = globalThis.AudioContext;
  globalThis.AudioContext = sound.Context;
  try {
    await p.ask(109); const tr = p.$('rows').querySelectorAll('tr').find((x) => Number(x.dataset.from) === 131567533); assert.ok(tr, 'no row 131567533');
    pickRow(p, tr); await flush(); assert.equal(picked(p), 1, 'the pick did not take');
    await p.rpc.offsets([[0, 160991]]);                           // every block a round later than the page read it
    p.jump(30); p.tick();                                           // the watch sees the clock jump, and reads the chain again
    await until(() => picked(p) === 0, 'the pick to go');
    assert.match(p.$('state').textContent, /moves the round of a block that was read before/, p.$('state').textContent);
    assert.doesNotMatch(p.$('code').textContent, /PAUSES=/, p.$('code').textContent); assert.equal(p.$('copy').hidden, true);
  } finally { globalThis.AudioContext = before; p.rpc.stop(); p.$('off').dispatch('click'); }
});

// 2.4 and 2.5 of the fifth review (Codex, 21 December): the card said that a pause had begun when the chain had not shown it, and a
// listener that turned the sound off at the start could leave the notes of the start to play.
/** keeps the newest block of the pretend chain as new as the clock of the page (0.3 s a round, t0 the time of block T), and never below
 *  block `least`: a chain that stood still would make every answer about it too old by that clock. It moves a block at a time; a jump
 *  of the chain belongs before the pick, where no question of the watch is on its way. Returns a function that stops it. */
function follow(p, T, t0, least) {
  let on = true;
  (async () => { while (on) { await p.rpc.settip(Math.max(least, T + Math.floor((Date.now() / 1000 - t0 - 0.5) / 0.3))); await settle(); } })();
  return () => { on = false; };
}

test('r5 2.4 a pause whose start the chain shows too late: the card does not say that it began, and no start or end is planned', async () => {
  // 20 rounds before the last own round 131567533 of 109. The chain is 100 blocks on, 80 rounds past it, when the pause is picked, and
  // then the clock of the page jumps 26 s to it: more than 60 rounds past, so there is no start signal. The card is the same whatever the
  // chain shows then, also before the pause begins.
  const T = 131406523, p = await page({ ...PLAIN, tip: T }), t0 = await p.rpc.time(), sound = audio(true), before = globalThis.AudioContext;
  globalThis.AudioContext = sound.Context; let stop = () => {};
  try {
    await p.ask(109); const tr = p.$('rows').querySelectorAll('tr').find((x) => Number(x.dataset.from) === 131567533); assert.ok(tr, 'no row 131567533');
    await p.rpc.settip(T + 100); pickRow(p, tr); await flush(); assert.equal(picked(p), 1, 'the pick did not take');
    p.jump(26); stop = follow(p, T, t0, T + 100); await settled(p, 'missed');
    assert.ok(p.events.some((e) => e.what === 'missed'), 'the watch did not give up on the start');
    const card = [p.$('what'), p.$('when'), p.$('sound')].map((e) => e.textContent).join(' ');
    assert.doesNotMatch(card, /began|has started|had started/, card); assert.match(card, /could not confirm/, card);
    assert.doesNotMatch(p.$('next').className, /rw-on/);
    assert.ok(!sound.tones.some((n) => [523, 392].includes(n.frequency.value)), 'a start or an end was planned');
  } finally { stop(); globalThis.AudioContext = before; p.rpc.stop(); p.$('off').dispatch('click'); }
});

test('r5 2.5 a listener that turns the sound off when it hears of the start: no note of the start is left to play', async () => {
  // 20 rounds before the last own round 131567533 of 109. The chain is 24 blocks on when the pause is picked, round 131567537: four past
  // it, so the start is confirmed, and the listener presses Off in the same moment.
  const T = 131406523, p = await page({ ...PLAIN, tip: T }), t0 = await p.rpc.time(), sound = audio(true), before = globalThis.AudioContext;
  globalThis.AudioContext = sound.Context; document.addEventListener('monwin', (e) => { if (e.detail.what === 'start') p.$('off').dispatch('click'); });
  let stop = () => {};
  try {
    await p.ask(109); const tr = p.$('rows').querySelectorAll('tr').find((x) => Number(x.dataset.from) === 131567533); assert.ok(tr, 'no row 131567533');
    await p.rpc.settip(T + 24); pickRow(p, tr); await flush(); assert.equal(picked(p), 1, 'the pick did not take');
    stop = follow(p, T, t0, T + 24); await settled(p, 'dropped');
    assert.ok(p.events.some((e) => e.what === 'start'), 'the start was not confirmed');
    const start = sound.tones.filter((n) => n.frequency.value === 523);
    assert.ok(start.length > 0, 'no note of the start was planned'); assert.ok(start.every((n) => n.cut), 'a note of the start was left to play after Off');
  } finally { stop(); globalThis.AudioContext = before; p.rpc.stop(); }
});

test('r5 2.5 a pause picked, another picked at once, then Off: the beeps of the first pick do not play', async () => {
  const p = await page(PLAIN), sound = audio(true), before = globalThis.AudioContext;
  globalThis.AudioContext = sound.Context;
  try {
    await p.ask(109); const [a, b] = p.$('rows').querySelectorAll('tr');
    const n0 = sound.tones.length; pickRow(p, a); await flush(); const first = sound.tones.slice(n0);
    assert.ok(first.length > 0, 'the first pick planned no beeps');
    pickRow(p, b); await flush(); p.$('off').dispatch('click');
    assert.ok(first.every((n) => n.cut), 'the beeps of the first pick are left to play');
  } finally { globalThis.AudioContext = before; p.rpc.stop(); p.$('off').dispatch('click'); }
});

test('r4 2.3 a watch turned off while the last answer of its reading is on the way: what it read is not written', async () => {
  // Off calls the requests of the watch off (2.5в), so only an answer that has come already, here the last request of the reading, the
  // newest block, can still end it: the check before the page writes it is all that stands in the way then
  const T = 131406523, p = await page({ ...PLAIN, tip: T }), sound = audio(true), before = globalThis.AudioContext, h = hands();
  globalThis.AudioContext = sound.Context;
  try {
    await p.ask(109); const tr = p.$('rows').querySelectorAll('tr').find((x) => Number(x.dataset.from) === 131567533); assert.ok(tr, 'no row 131567533');
    await p.rpc.settip(T + 50);                                   // the chain is 50 blocks on when the watch asks
    const win = h.hold((cs) => cs.some((c) => c.method === 'eth_getBlockByNumber' && c.params?.[0] === '0x' + (T + 50).toString(16)), false);
    pickRow(p, tr); await flush(); assert.equal(picked(p), 1, 'the pick did not take');
    await until(() => win.count >= 2, 'the watch to read its window');
    p.$('off').dispatch('click'); const command = p.$('code').textContent;
    win.done(); win.release(); await until(() => win.answered >= 2, 'the window to come'); for (let i = 0; i < 5; i++) await settle();
    p.tick();                                                       // written, the reading would put the first pause on: the next tick draws it
    assert.equal(p.$('code').textContent, command, 'the reading of a watch that was turned off was written');
  } finally { h.restore(); globalThis.AudioContext = before; p.rpc.stop(); }
});

test('r4 2.5в a watch turned off while it waits for the chain asks it nothing more', async () => {
  const T = 131406523, p = await page({ ...PLAIN, tip: T }), sound = audio(true), before = globalThis.AudioContext, h = hands();
  globalThis.AudioContext = sound.Context;
  try {
    await p.ask(109); const tr = p.$('rows').querySelectorAll('tr').find((x) => Number(x.dataset.from) === 131567533); assert.ok(tr, 'no row 131567533');
    const heights = h.hold((cs) => cs.some((c) => c.method === 'eth_getBlockByNumber' && c.params?.[0] === 'latest'));
    pickRow(p, tr); await flush(); await until(() => heights.count >= 2, 'the watch to ask for the height');
    p.$('off').dispatch('click'); const seen = h.seen;
    heights.done(); heights.release(); for (let i = 0; i < 30; i++) await settle();
    assert.equal(h.seen - seen, 0, `${h.seen - seen} requests went out after Off`);
  } finally { h.restore(); globalThis.AudioContext = before; p.rpc.stop(); }
});

test('r4 № 3 times of blocks so near the end of the dates that the schedule runs past it: refused, nothing shown', async () => {
  const p = await page({ ...PLAIN, servers: [{ by: 'Foundation', time_shift: 2301920191 }, { by: 'other', time_shift: 2301920191 }] });
  try {
    await p.ask(109);
    assert.match(p.$('state').textContent, /cannot be dates/, p.$('state').textContent); assert.equal(p.$('out').hidden, true);
  } finally { p.rpc.stop(); }
});

test('r4 № 3 a reading lost after three minutes asks the servers nothing more', async () => {
  const p = await page({ ...PLAIN, servers: [{ by: 'Foundation' }, { by: 'other' }, { by: 'Foundation' }, { by: 'other' }] }), h = hands();
  try {
    await p.ask(109); const dead = h.hold(() => true);              // from now on every request stays without an answer
    p.jump(301); p.tick(); await until(() => dead.count >= 2, 'the new reading to ask');
    document.hidden = true;                                         // a tab in the background: the tick below begins no new reading
    p.jump(181); p.tick();                                         // lost: it counts as failed, and is called off
    assert.match(p.$('state').textContent, /did not come back/, p.$('state').textContent);
    assert.ok(dead.aborted >= 2, `the requests on their way were not called off: ${dead.aborted} of ${dead.count}`);
    const seen = h.seen; for (let i = 0; i < 50; i++) await settle();
    assert.equal(h.seen - seen, 0, `${h.seen - seen} requests went out after the reading was lost`);
  } finally { h.restore(); p.rpc.stop(); }
});

// ---- 1.1 of the fourth review: the clock of node after a page test. These two run in this order, one after the other.
test('r4 1.1 the clock of node after a page test, 1 of 2: a page whose clock is in 2030', () => {
  browser(1_900_000_000); assert.ok(Math.abs(Date.now() - 1_900_000_000_000) < 5000, new Date(Date.now()).toISOString());
});
test('r4 1.1 the clock of node after a page test, 2 of 2: it is the clock of node again', () => {
  assert.ok(Math.abs(Date.now() - (performance.timeOrigin + performance.now())) < 2000, new Date(Date.now()).toISOString());
});

// ---- 2.9 and 2.10 (c) of the fourth review
test('r4 2.9 a slow chain: a pause long enough in seconds but under 657 rounds is in the table, not in the command', async () => {
  const p = await page({ ...PLAIN, round_seconds: 0.6 });
  try {
    await p.ask(109); const rows = p.$('rows').querySelectorAll('tr').map((tr) => tr.textContent), code = p.$('code').textContent;
    assert.ok(rows.some((x) => x.includes('131566329-131566834')), 'the pause of 505 rounds, 5 min 03 s, is not in the table');
    assert.doesNotMatch(code, /131566329-131566834/, code);
    for (const x of code.match(/PAUSES="([^"]*)"/)?.[1].split(' ') ?? []) { const [a, b] = x.split('-').map(Number); assert.ok(b - a >= 657, `${x} in the command`); }
    const said = cli(p.rpc, ['109', 'mainnet', '240']);                // the command line lists it, and leaves it out of PAUSES as the page does
    assert.match(said.out, /131566329-131566834/, said.out); assert.equal(said.out.match(/PAUSES="([^"]*)"/)?.[1], code.match(/PAUSES="([^"]*)"/)?.[1], said.out);
  } finally { p.rpc.stop(); }
});
test('r4 2.10в a stake of 1 wei in the running set: its share is of this epoch, and the page says no Infinity or NaN', async () => {
  const F = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8')).epochs[0], stake = BigInt(F.validators.find((v) => v[0] === 109)[2]);
  const p = await page({ epoch: 2629, tip: 131452999, offsets: [[0, 162127], [131449999, 162128]], now: { 109: '-' + String(stake - 1n) } });
  try {
    await p.ask(109); const known = p.$('known').textContent;
    assert.match(known, /^Epoch 2629: one round in /, known); assert.doesNotMatch(known + p.$('facts').textContent, /Infinity|NaN/, known);
  } finally { p.rpc.stop(); }
});

// ---- 2.10 (b) of the fourth review: the age of the list of versions
const versions = (at) => { const real = globalThis.fetch; globalThis.fetch = (url, o) => (String(url).endsWith('validators-mainnet.json') ? Promise.resolve(new Response(JSON.stringify({ at: at(), expected: '0.17.1', validators: { 109: ['Example node', true] } }))) : real(url, o)); return () => { globalThis.fetch = real; }; };
test('r4 2.10б a clock of this computer 456 s behind the blocks: no version is shown, whatever age the list seems to have', async () => {
  const p = await page(PLAIN), back = versions(() => p.start - 10 - 1790);  // 1790 s old by the blocks, 1334 s by this clock
  try {
    p.jump(-456); await p.ask(109); assert.doesNotMatch(p.$('facts').textContent, /Runs 0\.17\.1/, p.$('facts').textContent);
  } finally { back(); p.rpc.stop(); }
});
test('r4 2.10б a new reading of the same block does not make the list of versions younger than it was', async () => {
  const p = await page(PLAIN), back = versions(() => p.start - 10 - 1750);  // the clock 200 s behind: the blocks say how old the list is
  try {
    p.jump(-200); await p.ask(109); assert.match(p.$('facts').textContent, /Runs 0\.17\.1/, 'a list 1750 s old');
    p.jump(100); p.tick(); assert.doesNotMatch(p.$('facts').textContent, /Runs 0\.17\.1/, 'a list 1850 s old');
    await p.ask(109); assert.doesNotMatch(p.$('facts').textContent, /Runs 0\.17\.1/, 'the same block, read again 100 s later, made the list 1750 s old again');
  } finally { back(); p.rpc.stop(); }
});

// ---- 2.6 of the fifth review (Codex, 21 December): the command went stale apart from the rows of the table, and a clock set back
// made pauses that were over look ahead
const pairs = (text) => text.match(/PAUSES="([^"]*)"/)?.[1].split(' ').filter(Boolean) ?? [];
test('r5 2.6 the first pause of the command, not one of the rows of Longest, leaves the command once it begins, with no new drawing', async () => {
  // PLAIN, 0.6 s a round, the newest block 131410653 in round 131571643: the command begins with 131571663-131572326, 20 rounds or 12 s
  // on, which is not one of the 12 longest. 210 s later no row of the table has begun, so the table is not drawn again.
  const p = await page({ ...PLAIN, tip: 131410653, round_seconds: 0.6 });
  try {
    await p.ask(109); p.$('longest').dispatch('click');
    assert.equal(pairs(p.$('code').textContent)[0], '131571663-131572326', p.$('code').textContent);
    assert.ok(!p.$('rows').querySelectorAll('tr').some((tr) => tr.dataset.from === '131571663'), 'it is one of the rows');
    p.jump(210); p.tick();
    assert.ok(pairs(p.$('code').textContent).length > 0, p.$('code').textContent);
    assert.ok(!pairs(p.$('code').textContent).includes('131571663-131572326'), p.$('code').textContent);
  } finally { p.rpc.stop(); }
});

test('r5 2.6 the first round of a pause is now: it is in the table until 4 rounds on, but in no command, and a pick of it gives none', async () => {
  // PLAIN, 4 s a round, the newest block 131406543 in round 131567533, where the pause 131567533-131568639 of 109 begins: the script
  // would take it and stop at once, as the pause has begun for it
  const OVER = '131567533-131568639', p = await page({ ...PLAIN, tip: 131406543, round_seconds: 4 }), sound = audio(true), before = globalThis.AudioContext;
  globalThis.AudioContext = sound.Context;
  try {
    await p.ask(109); const tr = p.$('rows').querySelectorAll('tr').find((x) => Number(x.dataset.from) === 131567533);
    assert.ok(tr, 'the pause is not in the table'); assert.ok(pairs(p.$('code').textContent).length > 0, p.$('code').textContent);
    assert.ok(!pairs(p.$('code').textContent).includes(OVER), p.$('code').textContent);
    const said = cli(p.rpc, ['109']);                                // the command line lists it, and leaves it out of PAUSES
    assert.match(said.out, /  131567533-131568639\n/, said.out); assert.ok(!pairs(said.out).includes(OVER), said.out);
    assert.match(said.out, /whose first round is still ahead/, said.out);
    pickRow(p, tr); await flush(); assert.equal(picked(p), 1, 'the pick did not take');
    assert.doesNotMatch(p.$('code').textContent, /PAUSES=/, p.$('code').textContent); assert.match(p.$('code').textContent, /has begun by the forecast/);
    assert.equal(p.$('copy').hidden, true, 'Copy is offered for a pause that has begun');
  } finally { globalThis.AudioContext = before; p.rpc.stop(); p.$('off').dispatch('click'); }
});

test('r5 2.6 the clock of the computer set an hour back after a pause has begun: it does not come back, not in the table nor in the command', async () => {
  const p = await page({ ...PLAIN, tip: 131410653, round_seconds: 0.6 }), has = () => pairs(p.$('code').textContent).includes('131571663-131572326');
  try {
    await p.ask(109); assert.ok(has(), p.$('code').textContent);
    p.pass(20); p.tick(); assert.ok(!has(), 'it began 8 s ago by the forecast');
    p.jump(-3600); p.tick(); p.$('longest').dispatch('click'); p.$('longest').dispatch('click');          // and the table is drawn again
    assert.ok(!has(), p.$('code').textContent);
    assert.ok(!p.$('rows').querySelectorAll('tr').some((tr) => tr.dataset.from === '131571663'), 'it is back in the table');
  } finally { p.rpc.stop(); }
});

test('r5 2.6 the clock of the computer set an hour back once the command line has read the height: no pause that is over comes back', async () => {
  // the newest block 131407650 in round 131568640: the pause 131567533-131568639 of 109 ended a round before it
  const rpc = await fakeRpc({ ...PLAIN, tip: 131407650 });
  try {
    const said = cli(rpc, ['109'], { back: 3600 });
    assert.equal(pairs(said.out)[0], '131576549-131577465', said.out); assert.doesNotMatch(said.out, /131567533-131568639/, said.out);
  } finally { rpc.stop(); }
});

test('r5 2.6 the command is in the order of time also when the table shows the longest pauses, and the same as on the command line', async () => {
  const p = await page(PLAIN);
  try {
    await p.ask(109); const plain = pairs(p.$('code').textContent), from = plain.map((x) => Number(x.split('-')[0]));
    assert.ok(plain.length > 1, p.$('code').textContent); assert.deepEqual(from, [...from].sort((a, b) => a - b), 'not in the order of time');
    p.$('longest').dispatch('click'); assert.deepEqual(pairs(p.$('code').textContent), plain, 'Longest changed the command');
    assert.deepEqual(pairs(cli(p.rpc, ['109', 'mainnet', '240']).out), plain);
  } finally { p.rpc.stop(); }
});

test('r5 2.6 a pause of exactly 657 rounds is in the command of both programs, and a short pick gives a message with NEED and TAKES', async () => {
  // validator 182, 0.6 s a round: 131567953-131568610 has 657 rounds, 6 min 34 s
  const p = await page({ ...PLAIN, round_seconds: 0.6 }), sound = audio(true), before = globalThis.AudioContext;
  globalThis.AudioContext = sound.Context;
  try {
    await p.ask(182); assert.equal(pairs(p.$('code').textContent)[0], '131567953-131568610', p.$('code').textContent);
    const said = cli(p.rpc, ['182', 'mainnet', '240']); assert.equal(pairs(said.out)[0], '131567953-131568610', said.out);
    assert.match(said.out, /PAUSES holds only pauses of 657 rounds or more whose first round is still ahead: with NEED=160 /, said.out);
    const tr = p.$('rows').querySelectorAll('tr').find((x) => Number(x.dataset.from) === 131568610); assert.ok(tr, 'no row 131568610');   // 444 rounds
    pickRow(p, tr); await flush(); assert.equal(picked(p), 1, 'the pick did not take');
    assert.match(p.$('code').textContent, /fewer than the 657 rounds that wait-for-pause\.sh needs with NEED=160/, p.$('code').textContent);
  } finally { globalThis.AudioContext = before; p.rpc.stop(); p.$('off').dispatch('click'); }
});

test('r5 2.6 Copy counts the command again: a pause that began since the last second is not copied, and the page asks to copy again', async () => {
  let clip = null; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { clip = t; } }, configurable: true });
  const p = await page({ ...PLAIN, tip: 131410653, round_seconds: 0.6 });
  try {
    await p.ask(109); const shown = p.$('code').textContent; assert.equal(pairs(shown)[0], '131571663-131572326', shown);
    p.jump(15); p.$('copy').dispatch('click'); await flush();       // 15 s on, and no second of the page has ticked since
    assert.equal(clip, null, 'the command was copied as it was'); assert.match(p.$('copy').textContent, /changed/, p.$('copy').textContent);
    assert.ok(!pairs(p.$('code').textContent).includes('131571663-131572326'), p.$('code').textContent);
    p.$('copy').dispatch('click'); await flush(); assert.equal(clip, p.$('code').textContent); assert.equal(p.$('copy').textContent, 'Copied');
  } finally { delete navigator.clipboard; p.rpc.stop(); }
});

test('r5 2.6 the clock of the computer set an hour back: the chain is still read again after five minutes, and a lost reading still fails after three', async () => {
  const p = await page(PLAIN), real = globalThis.fetch; let silent = false, asked = 0;
  globalThis.fetch = (url, o) => { if (!String(url).startsWith('http://127.0.0.1')) return real(url, o); asked++; return silent ? new Promise(() => {}) : real(url, o); };
  try {
    await p.ask(109); assert.match(p.$('code').textContent, /PAUSES=/); silent = true; const was = asked;
    p.pass(301); p.jump(-3600); p.tick(); await settle();           // five minutes on, the clock an hour back: a new reading begins
    assert.ok(asked > was, 'no new reading five minutes after the last one');
    p.pass(181); p.jump(-3600); p.tick(); await settle();           // and is lost
    assert.match(p.$('state').textContent, /did not come back in 3 minutes/, p.$('state').textContent);
    assert.doesNotMatch(p.$('code').textContent, /PAUSES=/, p.$('code').textContent); assert.equal(p.$('copy').hidden, true);
  } finally { globalThis.fetch = real; p.rpc.stop(); }
});

// ---- 2.8 of the fifth review (Codex, 21 December): the order of a second of the page, a question called off, and the file of names
test('r5 2.8 a hidden tab whose sound the browser stopped without a word: five minutes on, the pick goes before a new reading is decided on, and nothing is asked', async () => {
  const p = await page(PLAIN), sound = audio(true), before = globalThis.AudioContext, real = globalThis.fetch; let asked = 0;
  globalThis.AudioContext = sound.Context;
  try {
    await p.ask(109); pickRow(p, p.$('rows').querySelectorAll('tr').at(-1)); await flush(); assert.equal(picked(p), 1, 'the pick did not take');
    globalThis.fetch = (url, o) => { asked++; return real(url, o); };
    document.hidden = true; sound.last.state = 'suspended';          // and no event about it
    p.jump(302); p.tick(); await settle();
    assert.equal(picked(p), 0, 'the pick stayed'); assert.equal(asked, 0, `${asked} requests before the pick went`);
    p.jump(302); p.tick(); await settle(); assert.equal(asked, 0, 'a hidden tab without a pick read the chain');
  } finally { document.hidden = false; globalThis.fetch = real; globalThis.AudioContext = before; p.rpc.stop(); p.$('off').dispatch('click'); }
});

test('r5 2.8 Off while the watch has two requests for the newest blocks open: both are called off', async () => {
  // 20 rounds before the last own round 131567533 of 109: the watch asks the chain at once
  const T = 131406523, p = await page({ ...PLAIN, tip: T }), sound = audio(true), before = globalThis.AudioContext, h = hands();
  globalThis.AudioContext = sound.Context;
  try {
    await p.ask(109); const latest = h.hold((calls) => calls.some((c) => c.method === 'eth_getBlockByNumber' && c.params?.[0] === 'latest'));
    const tr = p.$('rows').querySelectorAll('tr').find((x) => Number(x.dataset.from) === 131567533); assert.ok(tr, 'no row 131567533');
    pickRow(p, tr); await flush(); await until(() => latest.count >= 2, 'two requests for the newest blocks');
    p.$('off').dispatch('click'); await until(() => latest.aborted >= 2, 'both requests called off');
    assert.equal(picked(p), 0, 'the pick stayed');
  } finally { h.restore(); globalThis.AudioContext = before; p.rpc.stop(); p.$('off').dispatch('click'); }
});

// ---- 2.10 of the fifth review: the three minutes of a reading
test('r5 2.10 a first reading whose file of names comes back after three minutes by the clock that does not jump alone: nothing is shown', async () => {
  const p = await page(PLAIN), h = hands(), inner = globalThis.fetch; let release, asked = false; const held = new Promise((ok) => { release = ok; });
  globalThis.fetch = (url, o) => (String(url).endsWith('validators-mainnet.json') ? ((asked = true), held.then(() => new Response('', { status: 404 }))) : inner(url, o));
  try {
    const q = p.ask(109); await until(() => asked, 'the file of names to be asked for'); await h.quiet();     // the chain is read, the names are not
    p.pass(181); p.jump(-181); release(); await q;                   // 181 s by performance.now, none by the clock of this computer
    assert.match(p.$('state').textContent, /took too long/, p.$('state').textContent); assert.equal(p.$('out').hidden, true);
    assert.doesNotMatch(p.$('code').textContent, /PAUSES=/);
  } finally { globalThis.fetch = inner; h.restore(); p.rpc.stop(); }
});

test('r5 2.10 the three minutes of a first reading run out while two requests are open: both are called off, and the button works again', async () => {
  const realTimeout = globalThis.setTimeout, limits = [];
  globalThis.setTimeout = (f, ms, ...a) => { if (ms === 180000) limits.push(f); return realTimeout(f, ms, ...a); };
  const p = await page(PLAIN), h = hands();
  try {
    const latest = h.hold((calls) => calls.some((c) => c.method === 'eth_getBlockByNumber' && c.params?.[0] === 'latest'));
    const q = p.ask(109); await until(() => latest.count >= 2, 'two requests for the newest blocks');
    limits.at(-1)(); await q;                                        // the three minutes are up
    assert.equal(latest.aborted, 2, `${latest.aborted} of 2 called off`); assert.equal(p.$('go').disabled, false);
    assert.match(p.$('state').textContent, /took too long/, p.$('state').textContent);
  } finally { globalThis.setTimeout = realTimeout; h.restore(); p.rpc.stop(); }
});

test('r5 2.8 the three minutes of a first reading run out while its file of names is on its way: the file is called off with it, and nothing is written', async () => {
  const realTimeout = globalThis.setTimeout, limits = [];
  globalThis.setTimeout = (f, ms, ...a) => { if (ms === 180000) limits.push(f); return realTimeout(f, ms, ...a); };
  const p = await page(PLAIN), h = hands(), inner = globalThis.fetch; let asked = false, off = false;
  globalThis.fetch = (url, o) => {
    if (!String(url).endsWith('validators-mainnet.json')) return inner(url, o);
    asked = true; return new Promise((_, no) => o?.signal?.addEventListener('abort', () => { off = true; no(new DOMException('This operation was aborted', 'AbortError')); }));
  };
  try {
    const q = p.ask(109); await until(() => asked, 'the file of names to be asked for'); await h.quiet();     // the chain is read, the names are not
    limits.at(-1)(); assert.equal(off, true, 'the file of names was not called off with the reading');
    await q; assert.equal(p.$('out').hidden, true, 'the answer was written'); assert.match(p.$('state').textContent, /took too long/, p.$('state').textContent);
  } finally { globalThis.setTimeout = realTimeout; globalThis.fetch = inner; h.restore(); p.rpc.stop(); }
});

// ---- 2.9 of the fifth review (Codex, 21 December): the greatest age of a list of names, by network and stamp, and the clock set back
test('r5 2.9 a file of names that does not come, then the same file again: no version, the list is as old as it was', async () => {
  const p = await page(PLAIN), real = globalThis.fetch; let missing = false;
  const file = () => new Response(JSON.stringify({ at: p.start - 10 - 1750, expected: '0.17.1', validators: { 109: ['Example node', true] } }));
  globalThis.fetch = (url, o) => (String(url).endsWith('validators-mainnet.json') ? Promise.resolve(missing ? new Response('', { status: 404 }) : file()) : real(url, o));
  try {
    p.jump(-200); await p.ask(109); assert.match(p.$('facts').textContent, /Runs 0\.17\.1/, 'a list 1750 s old');   // the clock 200 s behind: the blocks say how old it is
    p.jump(100); p.tick(); assert.doesNotMatch(p.$('facts').textContent, /Runs 0\.17\.1/, 'a list 1850 s old');
    missing = true; await p.ask(109); assert.doesNotMatch(p.$('facts').textContent, /Runs 0\.17\.1/, 'a version without a file');
    missing = false; await p.ask(109);
    assert.doesNotMatch(p.$('facts').textContent, /Runs 0\.17\.1/, 'after a file that did not come, the same file made the list 1750 s old again');
  } finally { globalThis.fetch = real; p.rpc.stop(); }
});

test('r5 2.9 the clock of this computer set 610 s back after a reading with a version, and no new reading: the version goes', async () => {
  const p = await page(PLAIN), back = versions(() => p.start - 10 - 600);   // 600 s old
  try {
    await p.ask(109); assert.match(p.$('facts').textContent, /Runs 0\.17\.1/, 'a list 600 s old');
    p.jump(-610); p.tick(); assert.doesNotMatch(p.$('facts').textContent, /Runs 0\.17\.1/, p.$('facts').textContent);
  } finally { back(); p.rpc.stop(); }
});

test('r5 2.6 a pause left out of PAUSES only because it has begun: the command line says why, with every printed pause of 657 rounds or more', async () => {
  // the lead's mutant q16: the old condition, a printed pause of fewer than 657 rounds, says nothing here. 4 s a round, the newest block
  // in round 131567533, where 131567533-131568639 begins; with pauses of 45 minutes or longer, every printed one has 675 rounds or more
  const rpc = await fakeRpc({ ...PLAIN, tip: 131406543, round_seconds: 4 });
  try {
    const said = cli(rpc, ['109', 'mainnet', '2700']);
    assert.match(said.out, /  131567533-131568639\n/, said.out); assert.ok(!pairs(said.out).includes('131567533-131568639'), said.out);
    for (const m of said.out.matchAll(/  (\d+)-(\d+)\n/g)) assert.ok(m[2] - m[1] >= 657, `${m[1]}-${m[2]} is printed with fewer than 657 rounds`);
    assert.match(said.out, /PAUSES holds only pauses of 657 rounds or more whose first round is still ahead/, said.out);
  } finally { rpc.stop(); }
});
