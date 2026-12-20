// node --test        page.js itself, in the pretend browser of dom.mjs and against the pretend RPC of fakerpc.py. Needs python3.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browser, fakeRpc, PLAIN } from './dom.mjs';
import { NETWORKS } from '../chain.js';

let n = 0;
async function page(scenario) {                                     // a fresh page.js on a fresh document, reading the pretend chain
  const rpc = await fakeRpc(scenario); rpc.use(NETWORKS);
  const b = browser(); await import(`../page.js?page=${++n}`);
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
    p.tick();
    assert.doesNotMatch(p.$('next').className, /rw-on/); assert.doesNotMatch(p.$('what').textContent, /^A pause is on/, p.$('what').textContent);
  } finally { p.rpc.stop(); }
});

test('a validator ID that is not a whole number is refused before any request (Codex 8.4)', async () => {
  const p = await page(PLAIN);
  try {
    for (const id of ['12abc', '1e3', '99999999999999999999']) {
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
 * is picked the page waits on it, also between requests to the RPC. Its timers do not hold the test up at the end.
 */
function audio(on) {
  const t0 = performance.now(), clock = () => (performance.now() - t0) / 1000;
  const node = () => ({ type: '', frequency: { value: 0 }, gain: { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {} }, onended: null,
    connect(x) { return x ?? this; }, disconnect() {}, start() {}, stop(at) { setTimeout(() => this.onended?.(), Math.max(0, (at - clock()) * 1000)).unref(); } });
  const box = { wake: () => {} };
  box.Context = class { state = on ? 'running' : 'suspended'; destination = {}; get currentTime() { return clock(); }
    resume() { return new Promise((ok) => { box.wake = () => { this.state = 'running'; ok(); }; }); }
    createOscillator() { return node(); } createGain() { return node(); } createConstantSource() { return node(); } };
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
  } finally { globalThis.AudioContext = before; process.off('unhandledRejection', seen); p.rpc.stop(); }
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
  } finally { globalThis.AudioContext = before; process.off('unhandledRejection', seen); p.rpc.stop(); other.stop(); }
});

test('8.2 the version from the list of the Foundation is shown only while the list is fresh, also on a page that stays open', async () => {
  const p = await page(PLAIN), real = globalThis.fetch, at = 1798069800 - 1790;     // 1790 s before the time of the block that the page reads: just fresh
  globalThis.fetch = (url, o) => (String(url).endsWith('validators-mainnet.json') ? Promise.resolve(new Response(JSON.stringify({ at, expected: '0.17.1', validators: { 109: ['Example node', true] } }))) : real(url, o));
  try {
    await p.ask(109); assert.match(p.$('facts').textContent, /Runs 0\.17\.1/);
    document.hidden = true; p.jump(20); p.tick();                      // a tab in the background: no new reading, no pause begins, but the list grows old
    assert.doesNotMatch(p.$('facts').textContent, /Runs 0\.17\.1/, 'a list of half an hour ago still speaks for the node');
  } finally { globalThis.fetch = real; p.rpc.stop(); }
});
