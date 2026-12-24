// node --test        page.js itself, in the pretend browser of dom.mjs and against the pretend RPC of fakerpc.py. Needs python3.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { browser, fakeRpc, restore, listOf, COMMAND, PLAIN } from './dom.mjs';
import { NETWORKS, findPauses } from '../chain.js';

let n = 0, current = null;                                            // current: the page of the test that runs
// after a test its page calls off a reading still on its way, as when another ID is typed, and has a moment to say so in its own
// document, before the next test brings its own document and its own fetch
afterEach(async () => { const p = current; current = null; if (p) { p.$('id').value = ''; p.$('id').dispatch('input'); await settle(); } restore(); });
async function page(scenario) {                                     // a fresh page.js on a fresh document, reading the pretend chain
  const rpc = await fakeRpc(scenario); rpc.use(NETWORKS);
  const b = browser((await rpc.time()) + 1); current = b; await import(`../page.js?page=${++n}`);       // the clock: a second after the newest block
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
    assert.doesNotMatch(p.$('code').textContent, COMMAND, p.$('code').textContent); assert.equal(p.$('copy').hidden, true);
    p.$('longest').dispatch('click');                               // the longest ones are for looking only
    assert.doesNotMatch(p.$('code').textContent, COMMAND, p.$('code').textContent);
    p.$('longest').dispatch('click');
    await p.ask(109);
    const code = p.$('code').textContent, list = listOf(code), pairs = list.split(' ').map((x) => x.split('-').map(Number));
    assert.equal(code, `# mainnet, validator 109\nbash 'wait-for-pause.sh' NEED=160 "PAUSES=${list}" "RUN=systemctl restart monad-bft monad-execution monad-rpc"`);
    for (const [a, b] of pairs) assert.ok((b - a) * 0.3 >= 239.9, `${a}-${b} is shorter than 4 minutes`);
  } finally { p.rpc.stop(); }
});

test('the page does not show a pause as on by the clock alone (Codex 1.5)', async () => {
  const p = await page(PLAIN);
  try {
    await p.ask(109);
    const [a] = p.$('rows').children[0].children[4].textContent.split('-').map(Number);
    p.jump((a + 4 - (PLAIN.tip + PLAIN.offsets[0][1])) * 0.3 + 2);              // the clock passes the start of the pause, the chain does not move
    p.tick();
    assert.doesNotMatch(p.$('next').className, /rw-on/); assert.doesNotMatch(p.$('what').textContent, /^A pause is on/, p.$('what').textContent);
    const bar = p.$('strip').querySelectorAll('[data-rw]').find((b) => b.pause?.from === a);      // Л: the strip says it is the forecast too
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

test('when copying fails, the page says so (Codex 8.3)', async () => {
  const p = await page(PLAIN), rejected = [], seen = (e) => rejected.push(e);
  process.on('unhandledRejection', seen);
  try {
    await p.ask(109);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('not allowed')) }, configurable: true });
    p.$('copy').dispatch('click'); await settle();
    assert.match(p.$('copy').textContent, /copy it by hand/, p.$('copy').textContent);
    assert.deepEqual(rejected, []);
  } finally { process.off('unhandledRejection', seen); delete navigator.clipboard; p.rpc.stop(); }
});

test('8.2 the version from the list of the Foundation is shown only while the list is fresh, also on a page that stays open', async () => {
  const p = await page(PLAIN), real = globalThis.fetch, at = p.start - 1780;       // 1780 s before the clock of the page: just fresh
  globalThis.fetch = (url, o) => (String(url).endsWith('validators-mainnet.json') ? Promise.resolve(new Response(JSON.stringify({ at, expected: '0.17.1', validators: { 109: ['Example node', true] } }))) : real(url, o));
  try {
    await p.ask(109); assert.match(p.$('facts').textContent, /Runs 0\.17\.1/);
    p.jump(20); p.tick();                                             // no pause begins, but the list grows old
    assert.doesNotMatch(p.$('facts').textContent, /Runs 0\.17\.1/, 'a list of half an hour ago still speaks for the node');
  } finally { globalThis.fetch = real; p.rpc.stop(); }
});

test('r19 5 the age of the list goes by the newest block both servers had: 1804 s by it and 1604 s by a clock 200 s behind, no version; 1780 s by it, the version', async () => {
  for (const [old, shown] of [[1804, false], [1780, true]]) {
    const p = await page(PLAIN), real = globalThis.fetch, at = p.start - 1 - old;      // the page starts a second after the time of that block
    globalThis.fetch = (url, o) => (String(url).endsWith('validators-mainnet.json') ? Promise.resolve(new Response(JSON.stringify({ at, expected: '0.17.1', validators: { 109: ['Example node', true] } }))) : real(url, o));
    try { p.jump(-201); await p.ask(109); assert.equal(/Runs 0\.17\.1/.test(p.$('facts').textContent), shown, `${old} s: ${p.$('facts').textContent}`); } finally { globalThis.fetch = real; p.rpc.stop(); }
  }
});

// ---- the second review of the fixes (Codex, 20 December): the gaps of 3.2 and 8.4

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
const cli = (rpc, args, more = {}) => JSON.parse(execFileSync('python3', ['-I', fileURLToPath(new URL('./find.py', import.meta.url)), JSON.stringify({ net: 'mainnet', cli: args, rpc: rpc.urls, by: rpc.by, since: rpc.since, ...more })], { encoding: 'utf8' }).trim().split('\n').at(-1));

test('О the last lines of the command line are the command of the page, or its words where there is none', async () => {
  const p = await page(PLAIN);
  try {
    // 109 has a command; 97 no pause of 4 minutes; with 10 minutes 97 has none either
    for (const [id, min, some] of [[109, 240, true], [109, 600, true], [97, 240, false], [97, 600, false]]) {
      p.$('min').value = String(min); p.$('min').dispatch('change'); await p.ask(id); const onPage = p.$('code').textContent, said = cli(p.rpc, [String(id), 'mainnet', String(min)]);
      assert.equal(listOf(onPage) !== null, some, onPage); assert.ok(said.out.endsWith(`\n${onPage}\n`), `${id}, ${min} s: the page says\n${onPage}\nand the command line\n${said.out}`);
    }
    // the first of the two lines names the network that was asked, testnet too (what no test noticed, 3, the twelfth review)
    p.rpc.use(NETWORKS, 'testnet'); p.$('min').value = '240'; p.$('min').dispatch('change'); await p.ask(109, 'testnet'); const onPage = p.$('code').textContent, said = cli(p.rpc, ['109', 'testnet', '240'], { net: 'testnet' });
    assert.match(onPage, /^# testnet, validator 109\nbash 'wait-for-pause\.sh' NEED=160 "PAUSES=\d/); assert.ok(said.out.startsWith('testnet, epoch ') && said.out.endsWith(`\n${onPage}\n`), `testnet: the page says\n${onPage}\nand the command line\n${said.out}`);
    let clip = null; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { clip = t; } }, configurable: true });
    p.$('copy').dispatch('click'); await new Promise((r) => setTimeout(r, 0)); assert.equal(clip, onPage, 'Copy takes another text than the one on the page');
  } finally { delete navigator.clipboard; p.rpc.stop(); }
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
test('№ 2 another ID or network in the form, not asked yet: the answer and its command go at once', async () => {
  const p = await page(PLAIN);
  const type = (v) => { p.$('id').value = v; p.$('id').dispatch('input'); };
  const changes = [['12abc', () => type('12abc')], ['an empty field', () => type('')], ['104', () => type('104')],
    ['a value the browser does not send', () => { p.$('id').value = '12abc'; p.$('id').dispatch('invalid'); }],          // the browser stops the form and says "invalid"
    ['testnet', () => { p.$('net').value = 'testnet'; p.$('net').dispatch('change'); }]];
  try {
    for (const [what, change] of changes) {
      await p.ask(109); assert.ok(listOf(p.$('code').textContent), p.$('code').textContent);
      change();
      assert.equal(p.$('out').hidden, true, what); assert.equal(p.$('copy').hidden, true, what);
      assert.doesNotMatch(p.$('code').textContent, COMMAND, `${what}: ${p.$('code').textContent}`);
    }
    // a reading on its way when the field changes: it is not shown, and the button works again
    p.$('net').value = 'mainnet'; p.$('id').value = '109'; p.$('form').requestSubmit(); type('1090');
    for (let i = 0; i < 60; i++) await settle();
    assert.equal(p.$('out').hidden, true, 'the answer for 109 came after the field said 1090'); assert.equal(p.$('go').disabled, false);
  } finally { p.rpc.stop(); }
});

test('№ 2 the command says its network and validator; "Copied" goes with a new command, and the clipboard holds the text on the page', async () => {
  const p = await page(PLAIN); let clip = null;
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { clip = t; } }, configurable: true });
  const length = (v) => { p.$('min').value = v; p.$('min').dispatch('change'); };   // another length: other pauses in the command
  try {
    await p.ask(109); assert.match(p.$('code').textContent, /^# mainnet, validator 109\nbash 'wait-for-pause\.sh' NEED=160 "PAUSES=\d/, p.$('code').textContent);
    p.$('copy').dispatch('click'); await settle();
    assert.equal(p.$('copy').textContent, 'Copied'); assert.equal(clip, p.$('code').textContent);
    length('300'); await settle();                                   // within the 4 s of "Copied"
    assert.notEqual(clip, p.$('code').textContent, 'the length did not change the command');
    assert.equal(p.$('copy').textContent, 'Copy', '"Copied" next to a command that is not in the clipboard');
    // the command changes while the browser is still copying: the page does not say "Copied" for a text that is no longer there
    const slow = []; navigator.clipboard.writeText = (t) => new Promise((ok) => slow.push(() => { clip = t; ok(); }));
    p.$('copy').dispatch('click'); length('240'); await settle();
    assert.equal(slow.length, 1, 'the copy did not begin'); slow.shift()(); await settle();
    assert.notEqual(clip, p.$('code').textContent, 'the length did not change the command');
    assert.match(p.$('copy').textContent, /changed meanwhile/, p.$('copy').textContent);
  } finally { delete navigator.clipboard; p.rpc.stop(); }
});

// ---- № 3: a reading that fails in any way leaves nothing it did not confirm, and every reading has its limit

test('№ 3 times of blocks that are no dates: a reading shows nothing, and says why', async () => {
  const p = await page(PLAIN), errors = [], seen = (e) => errors.push(e);
  const odd = await fakeRpc({ ...PLAIN, servers: [{ time_shift: 0x100000000000 }, { by: 'other', time_shift: 0x100000000000 }] });
  process.on('unhandledRejection', seen);
  try {
    await p.ask(109); assert.ok(listOf(p.$('code').textContent), p.$('code').textContent);
    odd.use(NETWORKS); await p.ask(109);                             // Show pauses again, on such a chain: the answer before goes too
    assert.equal(p.$('out').hidden, true); assert.match(p.$('state').textContent, /cannot be right/, p.$('state').textContent);
    assert.doesNotMatch(p.$('code').textContent, COMMAND, p.$('code').textContent); assert.equal(p.$('copy').hidden, true);
    p.tick(); p.$('min').dispatch('change');                         // nothing throws
    assert.deepEqual(errors.map(String), []);
  } finally { process.off('unhandledRejection', seen); p.rpc.stop(); odd.stop(); }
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
  const p = await page(PLAIN);
  try {
    await p.ask(109); assert.match(p.$('code').textContent, /validator 109\nbash 'wait-for-pause\.sh' NEED=160 "PAUSES=\d/);
    p.$('strip').replaceChildren = () => { throw new Error('the drawing broke'); };      // from now on draw() throws at its first step
    let escaped = null;
    try { p.$('id').value = '104'; p.$('id').dispatch('input'); } catch (e) { escaped = e; }
    for (let i = 0; i < 5; i++) await settle();
    assert.equal(p.$('out').hidden, true); assert.equal(p.$('copy').hidden, true);
    assert.doesNotMatch(p.$('code').textContent, /bash '?wait-for-pause|systemctl|validator 109/, p.$('code').textContent); assert.equal(escaped, null, String(escaped));
  } finally { p.rpc.stop(); delete p.$('strip').replaceChildren; }
});

test('r4 2.1 the asked ID with a space, or any field the browser does not accept: the answer and its command go', async () => {
  const p = await page(PLAIN);
  const changes = [['"109 " typed', () => { p.$('id').value = '109 '; p.$('id').dispatch('input'); }],
    ['"109" that the browser still calls invalid', () => { p.$('id').value = '109'; p.$('id').dispatch('invalid'); }]];
  try {
    for (const [what, change] of changes) {
      p.$('id').value = '109'; await p.ask(109); assert.ok(listOf(p.$('code').textContent), p.$('code').textContent);
      change();
      assert.equal(p.$('out').hidden, true, what); assert.equal(p.$('copy').hidden, true, what);
      assert.doesNotMatch(p.$('code').textContent, COMMAND, `${what}: ${p.$('code').textContent}`);
    }
  } finally { p.rpc.stop(); }
});

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };      // a few turns of the promises, and no time

// ---- the fourth review: 2.3, and a check of № 3 that no test held (1.1)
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
const until = async (f, what) => { for (let i = 0; i < 400; i++) { if (await f()) return; await settle(); } assert.fail(`waited in vain: ${what}`); };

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

test('r4 № 3 times of blocks so near the end of the dates that the schedule runs past it: refused, nothing shown', async () => {
  const p = await page({ ...PLAIN, servers: [{ by: 'Foundation', time_shift: 2301920191 }, { by: 'other', time_shift: 2301920191 }] });
  try {
    await p.ask(109);
    assert.match(p.$('state').textContent, /cannot be dates/, p.$('state').textContent); assert.equal(p.$('out').hidden, true);
  } finally { p.rpc.stop(); }
});

// ---- 1.1 of the fourth review: the clock of node after a page test. These two run in this order, one after the other.
test('r4 1.1 the clock of node after a page test, 1 of 2: a page whose clock is in 2030', () => {
  browser(1_900_000_000); assert.ok(Math.abs(Date.now() - 1_900_000_000_000) < 5000, new Date(Date.now()).toISOString());
});
test('r4 1.1 the clock of node after a page test, 2 of 2: it is the clock of node again', () => {
  assert.ok(Math.abs(Date.now() - (performance.timeOrigin + performance.now())) < 2000, new Date(Date.now()).toISOString());
});

// a slow chain that MONwin still reads: the network stood still for three minutes between the first group of blocks and the newest ten, 900 rounds apart,
// so the length of a round comes out as 0.5 s
const slowTo = (tip) => ({ tip, halts: [[tip - 400, 180]] });
// ---- 2.9 and 2.10 (c) of the fourth review
test('r4 2.9 a slow chain: a pause long enough in seconds but under 657 rounds is in the table, not in the command', async () => {
  const p = await page({ ...PLAIN, ...slowTo(PLAIN.tip) });
  try {
    await p.ask(109); const rows = p.$('rows').querySelectorAll('tr').map((tr) => tr.textContent), code = p.$('code').textContent;
    assert.ok(rows.some((x) => x.includes('131566329-131566834')), 'the pause of 505 rounds, 4 min 11 s, is not in the table');
    assert.doesNotMatch(code, /131566329-131566834/, code);
    for (const x of listOf(code)?.split(' ') ?? []) { const [a, b] = x.split('-').map(Number); assert.ok(b - a >= 657, `${x} in the command`); }
    const said = cli(p.rpc, ['109', 'mainnet', '240']);                // the command line lists it, and leaves it out of the command as the page does
    assert.match(said.out, /131566329-131566834/, said.out); assert.ok(listOf(code), code); assert.ok(said.out.endsWith(`\n${code}\n`), said.out);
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
const pairs = (text) => listOf(text)?.split(' ') ?? [];
test('r5 2.6 the first pause of the command, not one of the rows of Longest, leaves the command once it begins, with no new drawing', async () => {
  // PLAIN, 0.5 s a round, the newest block 131410643 in round 131571633: the command begins with 131571663-131572326, 30 rounds or 15 s
  // on, which is not one of the 12 longest. 210 s later no row of the table has begun, so the table is not drawn again.
  const p = await page({ ...PLAIN, ...slowTo(131410643), offsets: [[0, 160990]] });
  try {
    await p.ask(109); p.$('longest').dispatch('click');
    assert.equal(pairs(p.$('code').textContent)[0], '131571663-131572326', p.$('code').textContent);
    assert.ok(!p.$('rows').querySelectorAll('tr').some((tr) => tr.dataset.from === '131571663'), 'it is one of the rows');
    p.jump(210); p.tick();
    assert.ok(pairs(p.$('code').textContent).length > 0, p.$('code').textContent);
    assert.ok(!pairs(p.$('code').textContent).includes('131571663-131572326'), p.$('code').textContent);
  } finally { p.rpc.stop(); }
});

test('r5 2.6 the first round of a pause is now: it is in the table until 4 rounds on, but in no command', async () => {
  // PLAIN, 0.5 s a round, 40 rounds before the pause 131567533-131568639 of 109; then a second before its countdown ends, 2 rounds after its first one: the
  // script would take it and stop at once, as the pause has begun for it
  const OVER = '131567533-131568639', p = await page({ ...PLAIN, ...slowTo(131406503), offsets: [[0, 160990]] });
  try {
    await p.ask(109); assert.ok(pairs(p.$('code').textContent).includes(OVER), p.$('code').textContent); const row = () => p.$('rows').querySelectorAll('tr').find((x) => Number(x.dataset.from) === 131567533);
    p.tick(); p.pass(secs(row().children[2].textContent) - 1); p.tick();
    assert.ok(row(), 'the pause is not in the table'); assert.ok(pairs(p.$('code').textContent).length > 0, p.$('code').textContent);
    assert.ok(!pairs(p.$('code').textContent).includes(OVER), p.$('code').textContent);
  } finally { p.rpc.stop(); }
  // the command line lists it, and leaves it out of the command: the newest block in its first round, and the clock set back, so that the countdown waits
  const rpc = await fakeRpc({ ...PLAIN, ...slowTo(131406543), offsets: [[0, 160990]] });
  try {
    const said = cli(rpc, ['109'], { back: 3600 });
    assert.match(said.out, /  131567533-131568639(  may have begun)?\n/, said.out); assert.ok(pairs(said.out).length > 0 && !pairs(said.out).includes(OVER), said.out);
    assert.match(said.out, /whose first round is still ahead/, said.out);
  } finally { rpc.stop(); }
});

test('r5 2.6 the clock of the computer set an hour back after a pause has begun: it does not come back, not in the table nor in the command', async () => {
  const p = await page({ ...PLAIN, ...slowTo(131410643), offsets: [[0, 160990]] }), has = () => pairs(p.$('code').textContent).includes('131571663-131572326');
  try {
    await p.ask(109); assert.ok(has(), p.$('code').textContent);
    p.pass(20); p.tick(); assert.ok(!has(), 'it began 5 s ago by the forecast');
    p.jump(-3600); p.tick(); p.$('longest').dispatch('click'); p.$('longest').dispatch('click');          // and the table is drawn again
    assert.ok(!has(), p.$('code').textContent);
    assert.ok(!p.$('rows').querySelectorAll('tr').some((tr) => tr.dataset.from === '131571663'), 'it is back in the table');
  } finally { p.rpc.stop(); }
});

test('r5 2.6 the clock of the computer set an hour back once the command line has read the height: no pause that is over comes back', async () => {
  // the newest block 131407650 in round 131568640: the pause 131567533-131568639 of 109 ended a round before it
  const rpc = await fakeRpc({ ...PLAIN, tip: 131407650, offsets: [[0, 160990]] });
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

test('r5 2.6 a pause of exactly 657 rounds is in the command of both programs', async () => {
  // validator 182, 0.5 s a round: 131567953-131568610 has 657 rounds, 5 min 27 s
  const p = await page({ ...PLAIN, ...slowTo(PLAIN.tip) });
  try {
    await p.ask(182); assert.equal(pairs(p.$('code').textContent)[0], '131567953-131568610', p.$('code').textContent);
    const said = cli(p.rpc, ['182', 'mainnet', '240']); assert.equal(pairs(said.out)[0], '131567953-131568610', said.out);
    assert.match(said.out, /The command holds only pauses whose first round is still ahead by the forecast and that hold 657 rounds or more, as wait-for-pause\.sh needs with NEED=160\. /, said.out);
  } finally { p.rpc.stop(); }
});

test('r5 2.6 Copy counts the command again: a pause that began since the last second is not copied, and the page asks to copy again', async () => {
  let clip = null; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { clip = t; } }, configurable: true });
  const p = await page({ ...PLAIN, ...slowTo(131410643), offsets: [[0, 160990]] });
  try {
    await p.ask(109); const shown = p.$('code').textContent; assert.equal(pairs(shown)[0], '131571663-131572326', shown);
    p.jump(20); p.$('copy').dispatch('click'); await flush();       // 20 s on, and no second of the page has ticked since
    assert.equal(clip, null, 'the command was copied as it was'); assert.match(p.$('copy').textContent, /changed/, p.$('copy').textContent);
    assert.ok(!pairs(p.$('code').textContent).includes('131571663-131572326'), p.$('code').textContent);
    p.$('copy').dispatch('click'); await flush(); assert.equal(clip, p.$('code').textContent); assert.equal(p.$('copy').textContent, 'Copied');
  } finally { delete navigator.clipboard; p.rpc.stop(); }
});

// ---- 2.10 of the fifth review: the three minutes of a reading
test('r5 2.10 a first reading whose file of names comes back after three minutes by the clock that does not jump alone: nothing is shown', async () => {
  const p = await page(PLAIN), h = hands(), inner = globalThis.fetch; let release, asked = false; const held = new Promise((ok) => { release = ok; });
  globalThis.fetch = (url, o) => (String(url).endsWith('validators-mainnet.json') ? ((asked = true), held.then(() => new Response('', { status: 404 }))) : inner(url, o));
  try {
    const q = p.ask(109); await until(() => asked, 'the file of names to be asked for'); await h.quiet();     // the chain is read, the names are not
    p.pass(181); p.jump(-181); release(); await q;                   // 181 s by performance.now, none by the clock of this computer
    assert.match(p.$('state').textContent, /took too long/, p.$('state').textContent); assert.equal(p.$('out').hidden, true);
    assert.doesNotMatch(p.$('code').textContent, COMMAND);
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

test('r19 5 a chain 400000 rounds ahead of its blocks: the command line looks for its place from the same known block as the page, and gives the same command', async () => {
  const p = await page({ ...PLAIN, offsets: [[0, 400000]] });
  try { await p.ask(109); const code = p.$('code').textContent; assert.ok(listOf(code), code); assert.ok(cli(p.rpc, ['109']).out.endsWith(`\n${code}\n`), code); } finally { p.rpc.stop(); }
});

test('r5 2.6 a pause left out of the command only because it has begun: the command line says why, with every printed pause of 657 rounds or more', async () => {
  // the lead's mutant q16: the old condition, a printed pause of fewer than 657 rounds, says nothing here. 0.5 s a round, the newest block
  // in round 131567533, where 131567533-131568639 begins, and the clock set back; with pauses of 340 seconds or longer, every printed one has 684 rounds or more
  const rpc = await fakeRpc({ ...PLAIN, ...slowTo(131406543), offsets: [[0, 160990]] });
  try {
    const said = cli(rpc, ['109', 'mainnet', '340'], { back: 3600 });
    assert.match(said.out, /  131567533-131568639(  may have begun)?\n/, said.out); assert.ok(!pairs(said.out).includes('131567533-131568639'), said.out);
    for (const m of said.out.matchAll(/  (\d+)-(\d+)\n/g)) assert.ok(m[2] - m[1] >= 657, `${m[1]}-${m[2]} is printed with fewer than 657 rounds`);
    assert.match(said.out, /The command holds only pauses whose first round is still ahead by the forecast and that hold 657 rounds or more, as wait-for-pause\.sh needs with NEED=160\. /, said.out);
  } finally { rpc.stop(); }
});

// ---- the sixth review (Codex, 21 December), and the simpler page after it: no sound, no watch, and the chain is read only when asked
test('r6 after a reading the page asks the servers nothing more by itself: ten minutes on, with the tab hidden and shown again', async () => {
  const p = await page(PLAIN), h = hands();
  try {
    await p.ask(109); await h.quiet(); const seen = h.seen;
    p.pass(600); p.tick();
    document.hidden = true; document.dispatchEvent({ type: 'visibilitychange' }); document.hidden = false; document.dispatchEvent({ type: 'visibilitychange' });
    for (let i = 0; i < 40; i++) await settle();
    assert.equal(h.seen - seen, 0, `${h.seen - seen} requests went out after the reading`); assert.ok(listOf(p.$('code').textContent), p.$('code').textContent);
  } finally { h.restore(); p.rpc.stop(); }
});

test('r6 no sound and no pick: no Off and no Sound column, a row has no button, and a bar of the strip is no button', async () => {
  assert.doesNotMatch(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /rw-off|rw-sound|>Sound</);
  const p = await page(PLAIN);
  try {
    await p.ask(109); const rows = p.$('rows').querySelectorAll('tr'), bars = p.$('strip').querySelectorAll('[data-rw]');
    assert.ok(rows.length > 0 && bars.length > 0, 'no rows or no bars');
    for (const tr of rows) assert.equal(tr.children.length, 5, `a row of ${tr.children.length} cells`);
    assert.equal(p.$('rows').querySelectorAll('button').length, 0, 'a button in the table');
    for (const b of bars) assert.equal(b.tagName, 'SPAN', `a bar is a ${b.tagName}`);
  } finally { p.rpc.stop(); }
});

test('r6 the line under the table says when the page counted, how long ago that was, and that it reads the chain only when asked', async () => {
  const p = await page(PLAIN);
  try {
    await p.ask(109);
    assert.match(p.$('fresh').textContent, /^Calculated at \d\d:\d\d UTC, \d s ago\. The page does not read the chain again by itself: press Show pauses for a new reading\.$/, p.$('fresh').textContent);
    p.pass(185); p.tick(); assert.match(p.$('fresh').textContent, /, 3 min 0\d s ago\. /, p.$('fresh').textContent);
  } finally { p.rpc.stop(); }
});

test('r6 Show pauses again reads the chain anew: the old answer goes at once, and the new one stands', async () => {
  const p = await page(PLAIN), h = hands();
  try {
    await p.ask(109); await h.quiet(); const seen = h.seen;
    p.$('form').requestSubmit();
    assert.equal(p.$('out').hidden, true, 'the old answer stayed while the new reading ran'); assert.doesNotMatch(p.$('code').textContent, COMMAND);
    for (let i = 0; i < 600 && p.$('go').disabled; i++) await settle();
    assert.ok(h.seen > seen, 'no new request'); assert.equal(p.$('out').hidden, false); assert.ok(listOf(p.$('code').textContent), p.$('code').textContent);
  } finally { h.restore(); p.rpc.stop(); }
});

test('r6 a page writes only into the document it was loaded into: a reading that ends after another document came in leaves that one alone', async () => {
  const p = await page(PLAIN), h = hands();
  try {
    const held = h.hold((calls) => calls.some((c) => c.method === 'eth_getBlockByNumber' && c.params?.[0] === 'latest'));
    const q = p.ask(109); await until(() => held.count >= 2, 'the requests for the newest blocks');
    const next = browser(p.start);                                   // the document of the next test, while this page still reads
    held.done(); held.release(); await q;
    assert.equal(p.$('out').hidden, false, 'the page did not answer in its own document'); assert.ok(listOf(p.$('code').textContent), p.$('code').textContent);
    assert.equal(next.$('out').hidden, true, 'the page showed its answer in another document');
    assert.doesNotMatch(next.$('code').textContent, COMMAND, next.$('code').textContent); assert.equal(next.$('state').textContent, '', next.$('state').textContent);
  } finally { h.restore(); p.rpc.stop(); }
});

// ---- 2.5 of the sixth review (Codex, 21 December): the countdown goes on from the moment the earlier question for the newest block went
// out, not from when its answer came; the times of the day go from the newest block both servers had, for the round at which the
// countdown ends. The command line: chain.test.mjs.
const HM = (t) => new Date(t * 1000).toISOString().slice(11, 16);
test('r6 2.5 one server keeps its answer for the newest block 12 s: the pause that began meanwhile is not in the command', async () => {
  const p = await page({ ...PLAIN, tip: 131406515, offsets: [[0, 160990]], servers: [{ by: 'Foundation', hold_latest: 12 }, { by: 'other' }] });
  try {
    await p.ask(109);
    assert.equal(p.$('out').hidden, false, p.$('state').textContent); assert.ok(listOf(p.$('code').textContent), p.$('code').textContent);
    assert.doesNotMatch(p.$('code').textContent, /131567533-131568639/, p.$('code').textContent);
  } finally { p.rpc.stop(); }
});
test('r6 2.5 the last 30 blocks each a second later than the one before: the times of the day in the table go from the newest block', async () => {
  const late = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [131406471 + i, i + 1]));
  const rpc = await fakeRpc({ ...PLAIN, tip: 131406500, offsets: [[0, 160990]], servers: [{ by: 'Foundation', bad_times: late }, { by: 'other', bad_times: late }] }); rpc.use(NETWORKS);
  const tipTime = (await rpc.time()) + 30, b = browser(tipTime + 1); current = b; await import(`../page.js?page=${++n}`); const p = { ...b, rpc };
  try {
    await p.ask(109); const { pace } = await findPauses('mainnet', 109);              // 0.33 s: 25 s more are in it
    const trs = [...p.$('rows').children], tip = await rpc.round(131406500); assert.ok(trs.length >= 8, p.$('state').textContent);     // 30 s are a minute of the day less or more in every second row
    for (const tr of trs) assert.equal(tr.children[0].textContent, HM(tipTime + (Number(tr.dataset.from) + 4 - tip) * pace));
  } finally { p.rpc.stop(); }
});
test('r6 2.5 the edge of a minute: the time of a pause in the table, on the card and on its bar is that of its first round + 4, the minute in which the countdown ends', async () => {
  const one = await fakeRpc(PLAIN); one.use(NETWORKS); let r;
  try { r = await findPauses('mainnet', 109); } finally { one.stop(); }
  // a pause of 4 minutes or more, 2 to 50 minutes ahead, whose countdown ends less than a second after a minute begins once the times of
  // the blocks are d whole seconds later, and its first round itself in the minute before
  const lasts = (q) => (q.to - q.from) * r.pace, pick = r.pauses.filter((q) => lasts(q) >= 240 && (q.from - r.tip) * r.pace > 120 && (q.from - r.tip) * r.pace < 3000).map((q) => {
    const x = r.tipTime + (q.from + 4 - r.tip) * r.pace, d = Math.ceil(60 - (x % 60));
    return { q, d, want: HM(x + d), old: HM(x + d - 4 * r.pace) };
  }).find((c) => c.want !== c.old);
  assert.ok(pick, 'no pause at the edge of a minute');
  const rpc = await fakeRpc({ ...PLAIN, servers: [{ by: 'Foundation', time_shift: pick.d }, { by: 'other', time_shift: pick.d }] }); rpc.use(NETWORKS);
  const b = browser((await rpc.time()) + pick.d + 1); current = b; await import(`../page.js?page=${++n}`); const p = { ...b, rpc };
  try {
    await p.ask(109);
    const tr = [...p.$('rows').children].find((t) => Number(t.dataset.from) === pick.q.from), bar = p.$('strip').querySelector(`[data-rw="bar-${pick.q.from}"]`);
    assert.ok(tr && bar, `the pause ${pick.q.from} is not drawn`);
    const [, m, s] = tr.children[2].textContent.match(/^(\d+) min (\d+) s$/), end = Date.now() / 1000 + Number(m) * 60 + Number(s);
    assert.equal(tr.children[0].textContent, pick.want, 'the time in the table'); assert.equal(HM(end), pick.want, 'the minute in which the countdown ends');
    assert.match(bar.getAttribute('aria-label'), new RegExp(`, at about ${pick.want} UTC$`), bar.getAttribute('aria-label'));
    assert.match(p.$('when').textContent, new RegExp(`^at about ${pick.want} UTC`), 'the card: ' + p.$('when').textContent);    // the first pause of this chain
  } finally { p.rpc.stop(); }
});
test('r6 2.5 the edge of a minute while a pause is on: the card says when the next one starts as the table does, for its first round + 4', async () => {
  const one = await fakeRpc(PLAIN); one.use(NETWORKS); let r;
  try { r = await findPauses('mainnet', 109); } finally { one.stop(); }
  const fit = r.pauses.filter((q) => (q.to - q.from) * r.pace >= 240 && q.from > r.tip), [q1, q2] = fit;
  const x = r.tipTime + (q2.from + 4 - r.tip) * r.pace, d = Math.ceil(60 - (x % 60)), want = HM(x + d);
  assert.notEqual(want, HM(x + d - 4 * r.pace), 'the test does not stand at the edge of a minute');
  const rpc = await fakeRpc({ ...PLAIN, servers: [{ by: 'Foundation', time_shift: d }, { by: 'other', time_shift: d }] }); rpc.use(NETWORKS);
  const b = browser((await rpc.time()) + d + 1); current = b; await import(`../page.js?page=${++n}`); const p = { ...b, rpc };
  try {
    await p.ask(109);
    p.pass((q1.from + 4 - r.tip) * r.pace + 10); p.tick();            // 10 s into the first pause
    assert.match(p.$('what').textContent, /pause is on/, p.$('what').textContent);
    assert.equal(p.$('when').textContent, `wait-for-pause.sh takes no pause that has begun. The next one starts at about ${want} UTC.`);
    assert.equal([...p.$('rows').children].find((t) => Number(t.dataset.from) === q2.from)?.children[0].textContent, want, 'the table');
  } finally { p.rpc.stop(); }
});

// ---- 2.7 of the sixth review: however a reading ends, what it still has on its way ends with it, and only its own
test('r6 2.7 a server that fails twice, while the other one and the file of names are on their way: both are called off with the refusal, three requests in all', async () => {
  const p = await page({ ...PLAIN, servers: [{ by: 'Foundation', dead: true }, { by: 'other' }] }), real = globalThis.fetch, B = p.rpc.urls[1], live = new Set();
  let posts = 0;
  globalThis.fetch = (url, o) => {                                    // the other server and the file of names answer only when called off
    const u = String(url); if (p.rpc.urls.includes(u)) posts++;
    if (u !== B && !u.endsWith('validators-mainnet.json')) return real(url, o);
    return new Promise((ok, no) => { live.add(o.signal); o.signal.addEventListener('abort', () => { live.delete(o.signal); no(new DOMException('This operation was aborted', 'AbortError')); }); });
  };
  try {
    p.$('id').value = '109'; p.$('form').requestSubmit();
    await until(() => p.$('state').className.includes('rw-bad'), 'the refusal'); await settle();
    assert.match(p.$('state').textContent, /does not answer/, p.$('state').textContent);
    assert.equal(live.size, 0, `${live.size} requests still on their way after the refusal`); assert.equal(posts, 3, 'requests to the servers');
  } finally { globalThis.fetch = real; p.rpc.stop(); }
});
test('r6 2.7 the field changed and Show pauses pressed at once while a reading is on its way: the first one is called off, the second gives its answer', async () => {
  const p = await page(PLAIN), real = globalThis.fetch; let slow = 2;
  // the first two requests, the newest block from each server, take 2 s, and end at once when they are called off
  globalThis.fetch = (url, o) => {
    if (!p.rpc.urls.includes(String(url)) || slow-- <= 0) return real(url, o);
    return new Promise((ok, no) => { const t = setTimeout(() => real(url, o).then(ok, no), 2000); o.signal.addEventListener('abort', () => { clearTimeout(t); no(new DOMException('This operation was aborted', 'AbortError')); }); });
  };
  try {
    p.$('id').value = '109'; p.$('form').requestSubmit(); await settle();
    assert.equal(p.$('go').disabled, true, 'the first reading ended before the test went on');
    p.$('id').value = '1090'; p.$('id').dispatch('input'); p.$('id').value = '109'; p.$('form').requestSubmit();
    for (let i = 0; i < 600 && p.$('go').disabled; i++) await settle();
    assert.equal(p.$('out').hidden, false, p.$('state').textContent); assert.match(p.$('code').textContent, /validator 109\n/, p.$('code').textContent);
  } finally { globalThis.fetch = real; p.rpc.stop(); }
});

// remainder 10 of the sixth review: the greatest age of a list of names is kept by network and stamp. One stamp in two networks, with the
// clock 200 s back and then 100 s on (Codex): the age that the list of mainnet reached does not carry over to that of testnet
test('r6 the same stamp of the list of names in two networks: the age that one reached does not carry over to the other', async () => {
  const p = await page(PLAIN), real = globalThis.fetch; p.rpc.use(NETWORKS, 'testnet');
  const at = p.start - 10 - 1750, file = () => new Response(JSON.stringify({ at, expected: '0.17.1', validators: { 109: ['Example node', true] } }));
  globalThis.fetch = (url, o) => (/validators-(mainnet|testnet)\.json$/.test(String(url)) ? Promise.resolve(file()) : real(url, o));
  try {
    p.jump(-200); await p.ask(109, 'mainnet'); assert.match(p.$('facts').textContent, /Runs 0\.17\.1/, 'mainnet: a list 1750 s old');
    p.jump(100); p.tick(); assert.doesNotMatch(p.$('facts').textContent, /Runs 0\.17\.1/, 'mainnet: a list 1850 s old');
    await p.ask(109, 'testnet'); assert.match(p.$('facts').textContent, /Runs 0\.17\.1/, 'testnet: its list of the same stamp is 1750 s old by its own reading');
  } finally { globalThis.fetch = real; p.rpc.stop(); }
});

// ---- the seventh review (Codex, 21 December), 2.1: the form and the address. A browser may fill the fields in again after Back without
// an event, and the address held a question of its own: the page goes by the fields as they are, and the address only fills them in
async function pageAt(scenario, hash) {                               // page() for an address with something after the #
  const rpc = await fakeRpc(scenario); rpc.use(NETWORKS); rpc.use(NETWORKS, 'testnet');
  const b = browser((await rpc.time()) + 1); current = b; location.hash = hash; await import(`../page.js?page=${++n}`); await settle();
  return { ...b, rpc };
}
const posts = async (rpc) => (await rpc.hits(0)) + (await rpc.hits(1));

test('r7 2.1 an address with an ID after the # fills the form in and reads nothing: the chain is read only when Show pauses is pressed', async () => {
  const p = await pageAt(PLAIN, '#net=testnet&id=109&min=300');
  try {
    await settle(); assert.equal(await posts(p.rpc), 0, 'requests before Show pauses');
    assert.deepEqual([p.$('id').value, p.$('net').value, p.$('min').value, p.$('out').hidden], ['109', 'testnet', '300', true]);
    await p.ask(109, 'testnet'); assert.equal(p.$('out').hidden, false, 'Show pauses reads');
  } finally { p.rpc.stop(); }
});

test('r7 2.1 a field changed without an event while a reading is on its way, as a browser fills a page in: that answer is not shown', async () => {
  for (const [field, value] of [['net', 'testnet'], ['id', '109 ']]) {
    const p = await page(PLAIN);
    try {
      p.$('id').value = '109'; p.$('net').value = 'mainnet'; p.$('form').requestSubmit();
      p.$(field).value = value;                                       // no event
      for (let i = 0; i < 600 && p.$('go').disabled; i++) await settle();
      assert.equal(p.$('out').hidden, true, `${field}=${JSON.stringify(value)}: the answer of mainnet 109 is shown`); assert.equal(p.$('copy').hidden, true);
      assert.equal(p.$('state').textContent, '', `${field}=${JSON.stringify(value)}: the state line`); assert.equal(p.$('go').disabled, false, 'Show pauses');
    } finally { p.rpc.stop(); }
  }
});

test('r7 2.1 after an answer a field changes without an event: the next second, the page shown again and Copy each take the answer away, and nothing is copied', async () => {
  let clip = null; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { clip = t; } }, configurable: true });
  try {
    for (const [field, value, how] of [['id', '109 ', 'tick'], ['net', 'testnet', 'show'], ['net', 'testnet', 'copy'], ['id', '97', 'copy']]) {
      const p = await page(PLAIN), what = `${field}=${JSON.stringify(value)}, ${how}`;
      try {
        await p.ask(109); assert.equal(p.$('out').hidden, false, `${what}: no answer to begin with`);
        p.$(field).value = value;                                     // no event
        if (how === 'tick') p.tick(); else if (how === 'show') p.show(); else { p.$('copy').dispatch('click'); await settle(); }
        assert.equal(p.$('out').hidden, true, `${what}: the answer stays`); assert.equal(clip, null, `${what}: copied ${clip}`);
      } finally { p.rpc.stop(); }
    }
  } finally { delete navigator.clipboard; }
});

test('r7 2.1 a change of the form, and a refusal, take the network and the ID out of the address; the length stays', async () => {
  const p = await page(PLAIN);
  try {
    await p.ask(109); assert.equal(location.hash, '#net=mainnet&id=109&min=240');
    p.$('id').value = '10'; p.$('id').dispatch('input'); assert.equal(location.hash, '#min=240', 'after an edit');
    await p.ask(109); await p.ask(999); assert.match(p.$('state').textContent, /not in the active set/); assert.equal(location.hash, '#min=240', 'after a validator not in the set');
    await p.ask(109); await p.ask('1e3'); assert.match(p.$('state').textContent, /whole number/); assert.equal(location.hash, '#min=240', 'after an ID that is no number');
  } finally { p.rpc.stop(); }
  for (const [field, value, type] of [['id', '10', 'input'], ['net', 'mainnet', 'change']]) {     // opened with an address, nothing asked yet
    const r = await pageAt(PLAIN, '#net=testnet&id=109&min=300');
    try { r.$(field).value = value; r.$(field).dispatch(type); assert.equal(location.hash, '#min=300', `an edit of ${field} before anything was asked`); }
    finally { r.rpc.stop(); }
  }
  const q = await pageAt({ ...PLAIN, servers: [{ dead: true }, { by: 'other', dead: true }] }, '#net=mainnet&id=109&min=240');
  try {
    await q.ask(109); assert.match(q.$('state').textContent, /does not answer|took too long/, q.$('state').textContent);
    assert.equal(location.hash, '#min=240', 'after a refusal');
  } finally { q.rpc.stop(); }
});

// the lead (22 December): another address after the # in the same tab, as another bookmark, or Back between two such addresses, does
const quiet = async (rpc) => { for (let i = 0, was = -1, now; i < 600; i++) { now = await posts(rpc); if (now === was) return; was = now; await new Promise((r) => setTimeout(r, 200)); } };
test('r7 2.1 another address after the # in the same tab: the form follows it, an answer that it does not name goes, nothing is read, and the address stays', async () => {
  for (const [hash, fields, stays] of [
    ['#net=testnet&id=132&min=240', ['132', 'testnet', '240'], false],   // another question
    ['#id=109&net=mainnet&min=240', ['109', 'mainnet', '240'], true],    // the same question in another order: the answer stays
    ['#net=mainnet&id=109&min=300', ['109', 'mainnet', '300'], true],    // the same question, another length: the answer stays, drawn again
    ['#net=mainnet&id=97&min=240', ['97', 'mainnet', '240'], false],     // another ID in the same network
    ['#net=testnet&id=109&min=240', ['109', 'testnet', '240'], false],   // the same ID in another network
    ['#net=testnet&id=1e3&min=240', ['109', 'mainnet', '240'], false],   // an ID that is no number: no field changes, and the answer goes
    ['#net=mainnet&id=1e3&min=240', ['109', 'mainnet', '240'], false],   // the same, in the network of the answer
    ['#id=109&min=240', ['109', 'mainnet', '240'], true],                // no network: mainnet, as when the page first opens, so the same question
    ['#net=other&id=109&min=240', ['109', 'mainnet', '240'], true],      // a network not in the list: the same
    ['#net=toString&id=109&min=240', ['109', 'mainnet', '240'], true],   // a name that every object has is no network either
    ['', ['109', 'mainnet', '240'], false],                              // nothing after the #
  ]) {
    const p = await page(PLAIN), what = JSON.stringify(hash);
    try {
      await p.ask(109); assert.equal(p.$('out').hidden, false, `${what}: no answer to begin with`); const before = await posts(p.rpc);
      p.hash(hash); await settle();
      assert.deepEqual([p.$('id').value, p.$('net').value, p.$('min').value], fields, `${what}: the form`);
      assert.equal(p.$('out').hidden, !stays, `${what}: the answer`); assert.equal(p.$('copy').hidden, !stays, `${what}: Copy`);
      if (stays) assert.match(p.$('caption').textContent, new RegExp(`${fields[2] / 60} minutes or longer`), `${what}: ${p.$('caption').textContent}`);
      assert.equal(location.hash, hash, `${what}: the address`); assert.equal(await posts(p.rpc), before, `${what}: requests`);
    } finally { p.rpc.stop(); }
  }
});
test('r7 2.1 another address after the # in the same tab, no answer shown: an address without a network of the list sets mainnet, and Longest goes with a new length', async () => {
  const p = await page(PLAIN);
  try {
    p.$('net').value = 'testnet'; p.$('id').value = '132';             // a form for testnet, not asked yet
    for (const [hash, net] of [['#id=109', 'mainnet'], ['#net=testnet&id=132', 'testnet'], ['#net=toString&id=109', 'mainnet']]) {
      p.hash(hash); assert.deepEqual([p.$('id').value, p.$('net').value], [hash.match(/id=(\d+)/)[1], net], hash);
    }
    assert.equal(await posts(p.rpc), 0, 'requests');
    await p.ask(109); p.$('longest').dispatch('click'); assert.equal(p.$('longest').getAttribute('aria-pressed'), 'true');
    p.hash('#net=mainnet&id=109&min=300');
    assert.equal(p.$('longest').getAttribute('aria-pressed'), 'false', 'Longest after a new length'); assert.match(p.$('caption').textContent, /5 minutes or longer/, p.$('caption').textContent);
  } finally { p.rpc.stop(); }
});
test('r7 2.1 another address after the # in the same tab while a reading is on its way: that answer is not shown, the form follows the address, and the address stays', async () => {
  const p = await page(PLAIN);
  try {
    p.$('id').value = '109'; p.$('net').value = 'mainnet'; p.$('form').requestSubmit(); await settle();
    p.hash('#net=testnet&id=132&min=240'); await quiet(p.rpc); await settle();
    assert.equal(p.$('out').hidden, true, 'the answer of mainnet 109 is shown'); assert.equal(p.$('copy').hidden, true);
    assert.deepEqual([p.$('id').value, p.$('net').value], ['132', 'testnet']); assert.equal(location.hash, '#net=testnet&id=132&min=240');
  } finally { p.rpc.stop(); }
});

// ---- 2.2 and 2.4 of the seventh review (Codex, 21 December): the card in its states. The countdown to a start runs to the late bound;
// the list and the command go by the early one; the two are U apart, and since the eighth review the card says "U or more" and one length
const secs = (t) => { const [, h, m, s] = t.match(/^(?:(\d+) h )?(?:(\d+) min)?\s?(?:(\d+) s)?$/) ?? []; return (Number(h ?? 0) * 3600) + (Number(m ?? 0) * 60) + Number(s ?? 0); };
test('r7 2.4 one server holds its answer for the newest block 3 s: the start uncertain by those 3 s and by the length of a round, or more; then may have begun, as uncertain, out of the command; then on, to the early end', async () => {
  const p = await page({ ...PLAIN, servers: [{ by: 'Foundation', hold_latest: 3 }, { by: 'other' }] });
  try {
    await p.ask(109);
    assert.match(p.$('what').textContent, /^The next pause of \d+ min \d+ s starts in about$/, p.$('what').textContent);
    assert.match(p.$('when').textContent, /your time\. The start is uncertain by [67] s or more\.$/, p.$('when').textContent);   // 3 s and 3.35 s
    const tr = p.$('rows').children[0], from = Number(tr.dataset.from), to = Number(tr.children[4].textContent.split('-')[1]);
    assert.equal(p.$('clock').textContent, tr.children[2].textContent, 'the card and the table count to the same moment');
    const length = p.$('what').textContent.match(/of (.*) starts/)[1], full = secs(length), u = secs(p.$('when').textContent.match(/uncertain by (.*?) or more/)[1]);
    assert.equal(length, tr.children[3].textContent, 'the length on the card and in the table');
    assert.ok(pairs(p.$('code').textContent).includes(`${from}-${to}`) || to - from < 657, p.$('code').textContent);
    p.pass(secs(tr.children[2].textContent) - 1.5); p.tick();           // past the start by the early bound, not by the late one
    assert.equal(p.$('what').textContent, `The pause of ${length} may have begun. By the forecast it begins in`);
    assert.match(p.$('clock').textContent, /^[12] s$/, 'the countdown by the late bound, 1.5 s away');
    assert.match(p.$('when').textContent, new RegExp(`^The start is uncertain by ${u} s or more\\. This pause is not in the command\\.$`), p.$('when').textContent);
    assert.equal(p.$('rows').children[0].children[2].textContent, 'may have begun'); assert.ok(!pairs(p.$('code').textContent).includes(`${from}-${to}`), p.$('code').textContent);
    p.tick(); assert.equal(p.$('rows').children[0].children[2].textContent, 'may have begun', 'the next second');
    p.pass(3); p.tick();
    assert.match(p.$('what').textContent, /^By the forecast a pause is on\. It ends in about$/, p.$('what').textContent);
    // to the end by the early bound: the length by the shortest round, 1102 of 1/900 s less, without the doubt and the 1.5 s since the late start
    const left = secs(p.$('clock').textContent), want = full - 1102 / 900 - u - 1.5; assert.ok(Math.abs(left - want) <= 2, `${left} s, ${want.toFixed(1)} s`);
  } finally { p.rpc.stop(); }
});
test('r7 2.2, r8 2.3 the start in more doubt than the pause is long: the card, the row and the bar say the same', async () => {
  // the only pause of 10 minutes that 109 has here lasts 10 min 04 s; the clock of the computer 11 minutes forward puts its start in doubt by that
  const p = await page(PLAIN);
  try {
    p.$('min').value = '600'; await p.ask(109); p.jump(660); p.tick();
    const tr = p.$('rows').children[0], from = Number(tr.dataset.from), length = tr.children[3].textContent;
    assert.equal(tr.children[4].textContent, '131578300-131580316'); assert.equal(length, '10 min 04 s');
    assert.equal(p.$('what').textContent, `The next pause of ${length} starts in about`); assert.equal(p.$('clock').textContent, tr.children[2].textContent);
    assert.match(p.$('when').textContent, /your time\. The start is uncertain by 11 min \d\d s or more\.$/, p.$('when').textContent);
    const bar = p.$('strip').querySelectorAll('[data-rw]').find((b) => b.pause?.from === from); assert.ok(bar, 'no bar');
    assert.ok(bar.getAttribute('aria-label').startsWith(`Pause of ${length}, starts in about `), bar.getAttribute('aria-label'));
    assert.ok(Math.abs(parseFloat(bar.style.width) - secs(length) / (3 * 3600) * 100) < 0.01, `the bar is ${bar.style.width} wide, for ${length}`);
  } finally { p.rpc.stop(); }
});
test('r7 2.2 the clock of the computer set 30 s forward after a reading, or 30 s back and 30 s go by: the start is then uncertain by 30 s more, and the countdown has not gone on', async () => {
  for (const step of [30, -30]) {
    const p = await page(PLAIN);
    try {
      await p.ask(109); assert.match(p.$('when').textContent, /uncertain by 3 s or more/, p.$('when').textContent);       // 1507 rounds at 269/900 s and at 271/900 s
      const before = secs(p.$('clock').textContent);
      p.jump(step); if (step < 0) p.pass(-step); p.tick();              // back: the late bound waits until the clock is where it was
      assert.match(p.$('what').textContent, /starts in about$/, `${step}: ${p.$('what').textContent}`); assert.match(p.$('when').textContent, /uncertain by (33|34) s or more/, `${step}: ${p.$('when').textContent}`);
      assert.ok(secs(p.$('clock').textContent) >= before - 1, `${step}: ${p.$('clock').textContent}, ${before} s before`);
    } finally { p.rpc.stop(); }
  }
});

// ---- 2.5 of the seventh review (Codex, 21 December): the length of a pause, the filter by length and the bar go from the start shown, its
// first round + 4; a pair with no round after that start is no pause. The command line: chain.test.mjs
test('r7 2.5 PLAIN, 228: 131579376-131580176 has 238.8 s from its start shown, so it is not a pause of 4 minutes or longer, and lasts 3 min 59 s among those of 3', async () => {
  const p = await page(PLAIN);
  try {
    await p.ask(228); const row = () => p.$('rows').querySelectorAll('tr').find((tr) => tr.children[4].textContent === '131579376-131580176');
    assert.ok(p.$('rows').children.length > 0, p.$('state').textContent); assert.ok(!row(), 'a pause of 4 minutes or longer');
    p.$('min').value = '180'; p.$('min').dispatch('change');
    assert.ok(row(), 'not among those of 3 minutes'); assert.equal(row().children[3].textContent, '3 min 59 s');
  } finally { p.rpc.stop(); }
});
test('r7 2.5 58: two own rounds in a row near the end of the schedule are no pause, not even under Longest', async () => {
  const p = await page({ ...PLAIN, offsets: [[0, 160990]] });
  try {
    // 131615936-131615937, two rounds of 58 in a row: 2 min before it, few pauses are left, and Longest shows them all
    await p.ask(58); p.pass((131615936 + 4 - (PLAIN.tip + 160990)) * 0.3 - 120); p.tick(); p.$('longest').dispatch('click');
    const rows = p.$('rows').querySelectorAll('tr').map((tr) => tr.children[4].textContent.split('-').map(Number));
    assert.ok(rows.length > 0, p.$('state').textContent); assert.ok(rows.every(([a, b]) => b > a + 4), JSON.stringify(rows));
    assert.ok(!p.$('rows').querySelectorAll('tr').some((tr) => tr.children[3].textContent === '0 s'), 'a row of 0 s');
  } finally { p.rpc.stop(); }
});
test('r7 2.5 the bar of a pause begins where its countdown ends, at its first round + 4', async () => {
  const p = await page(PLAIN);
  try {
    await p.ask(109);
    const tr = p.$('rows').children[0], from = Number(tr.dataset.from), bar = p.$('strip').querySelectorAll('[data-rw]').find((b) => b.pause?.from === from);
    const [, m, s] = tr.children[2].textContent.match(/^(\d+) min (\d+) s$/), left = (Number(m) * 60 + Number(s)) / (3 * 3600) * 100;
    assert.ok(Math.abs(parseFloat(bar.style.left) - left) < 0.006, `${bar.style.left}, ${left}%`);
  } finally { p.rpc.stop(); }
});

// ---- the lead's check of commit 3 (22 December): the order of the card, a new answer on the same page, every server that told
test('r7 2.2 the lead: the clock 55 min forward, inside a pause by the early bound and before it by the late one: it may have begun, and the start is in doubt by those 55 min', async () => {
  const p = await page(PLAIN);
  try {
    await p.ask(109); p.jump(3300); p.tick();                     // 131576549-131577465 of 109: +3156.9 s to +3430.5 s
    const tr = p.$('rows').children[0]; assert.equal(tr.children[4].textContent, '131576549-131577465'); assert.equal(tr.children[2].textContent, 'may have begun');
    assert.equal(p.$('what').textContent, `The pause of ${tr.children[3].textContent} may have begun. By the forecast it begins in`);
    assert.match(p.$('when').textContent, /^The start is uncertain by 55 min \d\d s or more\. This pause is not in the command\.$/, p.$('when').textContent);
    assert.ok(!pairs(p.$('code').textContent).includes('131576549-131577465'), p.$('code').textContent);
  } finally { p.rpc.stop(); }
});
test('r7 2.2 the lead: a second answer on the same page counts from its own reading, not from the bound of the first', async () => {
  const p = await pageAt(PLAIN, '');
  try {
    await p.ask(109, 'mainnet'); const first = secs(p.$('clock').textContent);
    p.pass(120); p.tick(); await p.ask(109, 'testnet');
    assert.ok(Math.abs(secs(p.$('clock').textContent) - first) <= 3, `${p.$('clock').textContent}, ${first} s the first time`);
    // the early bound and the age are those of the second answer too (the lead's n3, n4)
    assert.match(p.$('when').textContent, /uncertain by 3 s or more/, p.$('when').textContent);
    assert.ok(secs(p.$('fresh').textContent.match(/ UTC, (.*?) ago\./)[1]) <= 3, p.$('fresh').textContent);
  } finally { p.rpc.stop(); }
});
test('r7 2.2 the lead: the fastest server tells a block past the start of a pause, then gives its place: the pause is not in the command', async () => {
  // A at block 131406553 in round 131567543, past 131567533; B and C 60 blocks behind, their clocks 15 s ahead, so 3 s apart by the times
  // of the blocks: 50 rounds, 15 s, before 131567533. A fails twice at the first blocks that are read, and C takes its place. The servers in
  // the order given
  const p = await page({ ...PLAIN, tip: 131406553, offsets: [[0, 160990]], servers: [{ by: 'Foundation', fail_block: { 131405588: 2 } }, { by: 'other', lag: 60, time_shift: 15 }, { by: 'Foundation', lag: 60, time_shift: 15 }] });
  const random = Math.random;
  try {
    Math.random = () => 0.999999; await p.ask(109); Math.random = random;
    assert.equal(p.$('out').hidden, false, p.$('state').textContent); assert.ok(!pairs(p.$('code').textContent).includes('131567533-131568639'), p.$('code').textContent);
  } finally { Math.random = random; p.rpc.stop(); }
});

// ---- 2.6 of the seventh review (Codex, 21 December): every second the page compares what the strip and the table hold with the same view
// and draws everything again when it changed; the labels of the bars are counted again; nothing that the page counted goes back
test('r7 2.6 PLAIN, 109: 131567533-131568639 is on at +470 s and ends at +782.7 s; at +870 s its bar and its tip are gone, and the caption is that of a new drawing', async () => {
  const p = await page(PLAIN);
  try {
    await p.ask(109);
    const bar = () => p.$('strip').querySelectorAll('[data-rw]').find((b) => b.pause?.from === 131567533);
    p.pass(470); p.tick();
    // the end by the early bound, as on the card (5 min 13 s by the newest block alone; the first answer of the reading is a little older)
    const ends = () => `on now by the forecast, ends in about ${p.$('clock').textContent}`;
    assert.ok(bar(), 'no bar while it is on'); assert.match(p.$('what').textContent, /pause is on/); assert.ok(bar().getAttribute('aria-label').endsWith(ends()), bar().getAttribute('aria-label'));
    p.$('strip').dispatch('pointerover', { target: bar() }); assert.equal(p.$('tip').hidden, false, 'no tip');
    const before = p.$('clock').textContent; p.pass(100); p.tick();
    assert.notEqual(p.$('clock').textContent, before); assert.ok(bar().getAttribute('aria-label').endsWith(ends()), `the label of the bar a second on: ${bar().getAttribute('aria-label')}`);
    // a bar without its tip, 131576549-131577465: only the second counts its label again, as the table counts its row
    const other = p.$('strip').querySelectorAll('[data-rw]').find((b) => b.pause?.from === 131576549), row = p.$('rows').querySelectorAll('tr').find((tr) => tr.dataset.from === '131576549');
    assert.ok(other && row, 'no bar or row of 131576549-131577465'); assert.ok(other.getAttribute('aria-label').includes(`starts in about ${row.children[2].textContent}, at about ${row.children[0].textContent} UTC`), `${other.getAttribute('aria-label')}; the table: ${row.children[2].textContent}`);
    assert.ok(other.getAttribute('aria-label').startsWith(`Pause of ${row.children[3].textContent}, `), `${other.getAttribute('aria-label')}; the length in the table: ${row.children[3].textContent}`);
    p.pass(300); p.tick();
    assert.ok(!bar(), `its bar stays: ${bar()?.getAttribute('aria-label')}`); assert.equal(p.$('tip').hidden, true, `its tip stays: ${p.$('tip').textContent}`);
    const caption = p.$('caption').textContent; p.$('longest').dispatch('click'); p.$('longest').dispatch('click');
    assert.equal(p.$('caption').textContent, caption, 'the caption before a new drawing');
  } finally { p.rpc.stop(); }
});
// the schedule of PLAIN is known until about +4.10 h: from about +3972 s the end of the strip is hatched (by the late bound and the longest
// round, as the bars are placed); from +3696 s to +4269 s nothing else on the page changes
test('r7 2.6 PLAIN, 109: the hatched part moves on every second, as a new drawing would place it', async () => {
  const p = await page(PLAIN);
  try {
    await p.ask(109); const hatch = () => p.$('strip').querySelector('u')?.style.left;
    // it comes at the second the end of the schedule comes within three hours, while nothing else changes (the lead's n5)
    p.pass(3954); p.tick(); assert.equal(hatch(), undefined, 'hatching before the end of the schedule is within three hours');
    p.pass(40); p.tick(); assert.ok(hatch(), 'no hatching once the end of the schedule is within three hours');
    p.pass(100); p.tick(); const at = hatch(); assert.ok(at, 'no hatching');
    p.pass(30); p.tick(); const ticked = hatch(); assert.notEqual(ticked, at, 'the hatching stays where it was');
    p.$('longest').dispatch('click'); p.$('longest').dispatch('click');          // a moment later: the late bound has moved on a little
    assert.ok(Math.abs(parseFloat(hatch()) - parseFloat(ticked)) < 0.001, `a new drawing puts it at ${hatch()}, not ${ticked}`);
  } finally { p.rpc.stop(); }
});
// 131604765-131605913 of 109 comes within the 3 h of the strip at about +862.5 s, by the late bound and the longest round, and nothing else
// on the page changes for 12 s around it
test('r7 2.6 PLAIN, 109: a pause that comes within three hours while nothing else changes gets its bar at the next second', async () => {
  const p = await page(PLAIN);
  try {
    await p.ask(109); const bar = () => p.$('strip').querySelectorAll('[data-rw]').some((b) => b.pause?.from === 131604765);
    p.pass(862.5 - 5); p.tick(); assert.ok(!bar(), 'a bar 5 s early');
    p.pass(10); p.tick(); assert.ok(bar(), 'no bar 5 s after it came within reach');
  } finally { p.rpc.stop(); }
});
test('r7 2.6 the clock of the computer set past the end of the first pause of the command, then back, the other clock still: the pause does not come back', async () => {
  const p = await page(PLAIN);
  try {
    await p.ask(109); const first = pairs(p.$('code').textContent)[0];
    p.jump(900); p.tick(); assert.ok(!pairs(p.$('code').textContent).includes(first), p.$('code').textContent);
    p.jump(-900); p.tick();
    assert.ok(!pairs(p.$('code').textContent).includes(first), `back in the command: ${p.$('code').textContent}`);
    assert.ok(!p.$('rows').querySelectorAll('tr').some((tr) => tr.children[4].textContent === first), 'back in the table');
    assert.match(p.$('fresh').textContent, /, 15 min 0\d s ago\./, `the age went back: ${p.$('fresh').textContent}`);
  } finally { p.rpc.stop(); }
});

// ---- 2.8 of the seventh review (Codex, 21 December): a list of names in other forms than validators.py writes. With the name of 97 an
// object whose toString is null the drawing threw once the section was shown: the heading and the card of 109 stayed beside the rows of 97
test('r7 2.8 a list of names in other forms: no entry, no version, and the answer of 97 is drawn whole after that of 109', async () => {
  const p = await page(PLAIN), real = globalThis.fetch, at = p.start - 60; let file = { at, expected: '0.17.1', validators: { 109: ['Example node', true] } };
  globalThis.fetch = (url, o) => (String(url).endsWith('validators-mainnet.json') ? Promise.resolve(new Response(JSON.stringify(file))) : real(url, o));
  try {
    await p.ask(109); assert.equal(p.$('name').textContent, 'Example node'); assert.match(p.$('facts').textContent, /Runs 0\.17\.1/);
    for (const [f, name, version] of [
      [{ validators: { 97: [{ toString: null }, false] } }, '', false],                         // the file of Codex
      [{ at, expected: '0.17.1', validators: { 97: ['Node 97', 'yes'] } }, '', false],
      [{ at, expected: '0.17.1', validators: { 97: ['Node 97', null] } }, '', false],
      [{ at, expected: '0.17.1', validators: { 97: ['Node 97', true, 1] } }, '', false],              // a third field: 2.6 of the eighth review
      [{ at, expected: '0.17.1', validators: { 97: { 0: 'Node 97', 1: true } } }, '', false],
      [{ at: { toString: null }, expected: '0.17.1', validators: { 97: ['Node 97', true] } }, 'Node 97', false],
      [{ at: String(at), expected: '0.17.1', validators: { 97: ['Node 97', true] } }, 'Node 97', false],
      [{ at, expected: { toString: null }, validators: { 97: ['Node 97', true] } }, 'Node 97', false],
      [{ at, expected: '0.17.1', validators: { 97: ['Node 97', true] } }, 'Node 97', true],            // as validators.py writes it
      [{ at, expected: '0.17.1', validators: { 97: ['Node 97'] } }, 'Node 97', false],                // and so, for a node whose version is not known
    ]) {
      file = f; await p.ask(97); const what = JSON.stringify(f);
      assert.equal(p.$('state').textContent, '', what); assert.equal(p.$('out').hidden, false, what); assert.equal(p.$('name').textContent, name || 'Validator 97', what);
      assert.match(p.$('facts').textContent, name ? /^Validator 97\. Stake / : /^Stake /, what); assert.equal(/Runs|Not on/.test(p.$('facts').textContent), version, `${what}: ${p.$('facts').textContent}`);
    }
  } finally { globalThis.fetch = real; p.rpc.stop(); }
});
// and whatever cannot be drawn, at the reading or at a later second: the answer goes, the page says so, and nothing of it stays shown
test('r7 2.8 a drawing that fails shows nothing of the answer and says so, at the reading and at a later second', async () => {
  const p = await page(PLAIN);
  const fail = (id) => Object.defineProperty(p.$(id), 'textContent', { configurable: true, get: () => '', set() { throw new TypeError('cannot draw'); } });
  const mend = (id) => delete p.$(id).textContent;                    // the element writes its text again
  try {
    await p.ask(109); assert.equal(p.$('out').hidden, false);
    fail('known'); await p.ask(97); mend('known');
    assert.equal(p.$('out').hidden, true, 'the section is shown'); assert.equal(p.$('copy').hidden, true, 'Copy is shown');
    assert.match(p.$('state').textContent, /could not draw this answer/, p.$('state').textContent); assert.doesNotMatch(p.$('code').textContent, COMMAND);
    p.pass(1); p.tick(); assert.equal(p.$('out').hidden, true, 'a second later');
    await p.ask(109); assert.equal(p.$('out').hidden, false, p.$('state').textContent); assert.equal(p.$('state').textContent, '');
    fail('fresh'); p.pass(1); p.tick(); mend('fresh');                  // fresh() writes every second
    assert.equal(p.$('out').hidden, true, 'the section is shown after a second that failed'); assert.match(p.$('state').textContent, /could not draw this answer/, p.$('state').textContent);
  } finally { p.rpc.stop(); }
});
// 2.8 and remainder 8 of the seventh review: the dates of both programs. The newest block is just before 2100 and the end of the schedule
// after it, and then the newest block is just after 2017 while the first blocks that are read are before it. Both programs refuse, in the
// same words where the answer itself is no date, and the command line prints nothing
test('r7 2.8 the dates of the page and of the command line: from the newest block both servers had, and the same refusal', async () => {
  const p = await page({ ...PLAIN, tip: 131406500, offsets: [[0, 160990]], servers: ['Foundation', 'other'].map((by) => ({ by, time_shift: 2301915143 + 120 })) });
  try {
    await p.ask(109); const said = cli(p.rpc, ['109']);
    assert.equal(p.$('state').textContent, 'The times of the blocks from the RPC cannot be dates. MONwin gives no pauses from them.', p.$('state').textContent);
    assert.equal(p.$('out').hidden, true); assert.equal(said.code, 1, JSON.stringify(said)); assert.equal(said.why, p.$('state').textContent, JSON.stringify(said)); assert.equal(said.out, '');
  } finally { p.rpc.stop(); }
});
// 2.10 of the seventh review: a ROWS of 13 on the page passed every test. PLAIN, 109, pauses of 3 minutes: the page lists 12, and the
// command line prints the same 12 and the same command
test('r7 2.10, r8 2.3 PLAIN, 109, pauses of 3 minutes: the command line prints the rows of the table, 12 of them, with their lengths, and the same command', async () => {
  const p = await page(PLAIN);
  try {
    p.$('min').value = '180'; p.$('min').dispatch('change'); await p.ask(109);
    const rows = p.$('rows').querySelectorAll('tr').map((tr) => tr.children[4].textContent), said = cli(p.rpc, ['109', 'mainnet', '180']);
    const printed = said.out.split('\n').filter((l) => /^ {2}\d\d:\d\d UTC /.test(l)).map((l) => l.match(/ (\d+-\d+)(  may have begun)?$/)[1]);
    assert.equal(rows.length, 12); assert.deepEqual(printed, rows, said.out);
    const lengths = said.out.split('\n').filter((l) => /^ {2}\d\d:\d\d UTC /.test(l)).map((l) => l.match(/UTC +(\d+ min \d\d s)/)[1]);
    assert.deepEqual(lengths, p.$('rows').querySelectorAll('tr').map((tr) => tr.children[3].textContent), said.out);
    assert.ok(listOf(p.$('code').textContent)); assert.ok(said.out.endsWith(`\n${p.$('code').textContent}\n`), said.out);
  } finally { p.rpc.stop(); }
});

// ---- the lead's check on the blocks of our own node (22 December): the times of blocks are whole seconds, so the length of a round that
// a reading measures is wrong by up to a second over the blocks it counts, and the countdown ended before its block without any server
// being wrong. A chain of a steady pace, 0.2874 s a round: at the newest block of PLAIN the reading measures it a little long, a block
// later a little short. For a chain that comes to its newest block only when the reading is over, later than any that the reading
// allows, no row is on 3 s before its first round + 4, and the command no longer holds a pair 1.5 s after that chain is at its first round.
// 900 rounds of 0.2874 s are 258.66 s, so on these two blocks the times say 259 s and 258 s
test('r7 2.4 the lead: a chain of a steady pace measured a little long, then a little short: no countdown ends before its start, and the command drops each pair as it begins', async () => {
  for (const [tip, long] of [[PLAIN.tip, true], [PLAIN.tip + 1, false]]) {
    const p = await page({ ...PLAIN, tip, round_seconds: 0.2874 }), P = 0.2874, round = tip + PLAIN.offsets[0][1];
    try {
      await p.ask(109); const done = Date.now() / 1000;                // no answer came later: the chain had its newest block by then
      const to = (t) => { const d = t - Date.now() / 1000; assert.ok(d >= 0, `${tip}: the clock would go back ${-d} s`); p.pass(d); p.tick(); };
      const rows = p.$('rows').querySelectorAll('tr').map((tr) => tr.children[4].textContent.split('-').map(Number));
      const code = pairs(p.$('code').textContent).map((x) => x.split('-').map(Number)), kept = new Set(code.map(([a]) => a));
      assert.ok(rows.length >= 10 && code.length >= 6, `${tip}: ${rows.length} rows, ${code.length} pairs`);
      const all = [...new Map([...rows, ...code].map((x) => [x[0], x])).values()].sort((x, y) => x[0] - y[0]);
      let far = 0;
      for (const [a, b] of all) {
        if (rows.some(([x]) => x === a)) {
          to(done + (a + 4 - round) * P - 3);
          assert.ok(p.$('rows').querySelectorAll('tr').some((tr) => tr.dataset.from === String(a)), `${tip}: ${a}-${b} is on 3 s before its first round + 4 by the slowest chain`);
        }
        if (kept.has(a)) {
          to(done + (a - round) * P + 1.5);
          assert.ok(!pairs(p.$('code').textContent).includes(`${a}-${b}`), `${tip}: ${a}-${b} is in the command 1.5 s after its first round`);
        }
        // pairs far enough ahead that a length of a round wrong by 1 s in 258 s would show: in the command if it is measured long (the
        // early bound would lag), in the table if it is measured short (the late bound would run ahead)
        if (long ? kept.has(a) && (a - round) * P > 2700 : rows.some(([x]) => x === a) && (a + 4 - round) * P > 1200) far++;
      }
      assert.ok(far >= 3, `${tip}: too few pairs far enough ahead to tell the length of a round`);
    } finally { p.rpc.stop(); }
  }
});

// the doubt about the start of a pause. On PLAIN 900 rounds take 270 s by the times of the blocks: a round is 269/900 s at the shortest and
// 271/900 s at the longest. 131567533-131568639 of 109 starts 1507 rounds after the newest round: its doubt is 3.35 s. With the same newest
// round 300 blocks into the epoch the length of a round comes from 150 rounds, 45 s, so 44/150 s and 46/150 s: a doubt of 20.09 s. The time
// that the answers spent on their way comes on top, up to a second here
const doubt = (p) => secs(p.$('when').textContent.match(/uncertain by (.*?) or more/)[1]);
test('r7 2.4 the lead: the card counts the doubt about the start of each pause, from the lengths of a round that whole seconds allow', async () => {
  const tip = 131404999 + 300, few = { ...PLAIN, tip, offsets: [[0, PLAIN.tip + PLAIN.offsets[0][1] - tip]] };
  for (const [sc, n, short, long] of [[PLAIN, 900, 269, 271], [few, 150, 44, 46]]) {
    const p = await page(sc);
    try {
      await p.ask(109); const u = 1507 * (long - short) / n;
      assert.ok(doubt(p) === Math.floor(u) || doubt(p) === Math.floor(u) + 1, `${n} rounds: ${doubt(p)} s, not ${u.toFixed(2)} s`);
    } finally { p.rpc.stop(); }
  }
});

// ---- 2.1 to 2.4 of the eighth review (Codex, 22 December): the page forecasts, and wait-for-pause.sh runs the command. The card says one
// length with the table, the strip and the command line; the doubt also when a pause may have begun, as "or more", since a chain that
// changed its pace before the reading, a sleep or a clock that is set add to it; and in no state a word of when to restart
const said = (p) => ['what', 'clock', 'when'].map((x) => p.$(x).textContent).join(' | ');
const row = (p) => p.$('rows').children[0], barOf = (p, from) => p.$('strip').querySelectorAll('[data-rw]').find((b) => b.pause?.from === from);
/** page() on what mainnet answered at the end of epoch 2646 (test/fixtures/border-2646.json, see border.test.mjs), a second after its newest block */
async function recorded() {
  const { calls } = JSON.parse(readFileSync(new URL('./fixtures/border-2646.json', import.meta.url))), answer = new Map(calls.map((c) => [JSON.stringify([c.method, c.params]), c.result]));
  Object.assign(NETWORKS.mainnet, { rpc: ['http://one.test', 'http://two.test'], by: ['one', 'two'], rate: 1000 });
  const real = globalThis.fetch;
  globalThis.fetch = async (url, o) => (o?.body ? new Response(JSON.stringify(JSON.parse(o.body).map((q) => ({ jsonrpc: '2.0', id: q.id, result: answer.get(JSON.stringify([q.method, q.params])) })))) : new Response('', { status: 404 }));
  const b = browser(1797726924); current = b; await import(`../page.js?page=${++n}`); return { ...b, back: () => { globalThis.fetch = real; } };
}
test('r8 2.3 mainnet at the end of epoch 2646: one length for a pause, on the card, in the table and on the strip: 41 at 5 minutes, 177 at 10, 67 at 4', async () => {
  // by pace, 272 s for 900 rounds; the card once counted from the latest start to the earliest end, some seconds less
  for (const [id, min, pair, length] of [[41, '300', '132461716-132462720', '5 min 02 s'], [177, '600', '132461501-132463503', '10 min 04 s'], [67, '240', '132464764-132465569', '4 min 02 s']]) {
    const p = await recorded();
    try {
      p.$('min').value = min; await p.ask(id); const from = Number(pair.split('-')[0]);
      assert.deepEqual([row(p)?.children[4].textContent, row(p)?.children[3].textContent], [pair, length], p.$('state').textContent);
      assert.equal(p.$('what').textContent, `The next pause of ${length} starts in about`); assert.equal(p.$('clock').textContent, row(p).children[2].textContent);
      assert.ok(barOf(p, from).getAttribute('aria-label').startsWith(`Pause of ${length}, starts in about `), barOf(p, from).getAttribute('aria-label'));
    } finally { p.back(); }
  }
});
test('r8 2.4 mainnet at the end of epoch 2646, a pause of 171 on: the next one is told as a time, to the minute, and not as one to wait for', async () => {
  const p = await recorded();                                        // 132461928-132463875: its own round at 00:37:52.7, its start at 00:37:53.9
  try {
    await p.ask(171); assert.equal(row(p).children[4].textContent, '132461928-132463875', p.$('state').textContent);
    assert.equal(p.$('what').textContent, 'By the forecast a pause is on. It ends in about'); assert.match(p.$('clock').textContent, /^2 min \d\d s$/);
    assert.equal(p.$('when').textContent, 'wait-for-pause.sh takes no pause that has begun. The next one starts at about 00:37 UTC.');
  } finally { p.back(); }
});
test('r8 2.1 to 2.4 the card in each of its states: a forecast with its doubt, and no word of when to restart', async () => {
  const seen = [], see = (p, state) => { const text = said(p); seen.push(state); assert.doesNotMatch(text, /restart|by hand|only when|reaches|wait for|at most|latest|cannot/i, `${state}: ${text}`); return text; };
  let p = await page(PLAIN);
  try {
    await p.ask(109);
    assert.match(see(p, 'ahead'), /^The next pause of 5 min 31 s starts in about \| 7 min \d\d s \| at about \d\d:\d\d UTC, \d\d:\d\d your time\. The start is uncertain by 3 s or more\.$/);
    p.$('longest').dispatch('click'); assert.match(see(p, 'longest'), /^The longest pause, \d+ min \d\d s, starts in about \| /); p.$('longest').dispatch('click');
    p.pass(secs(p.$('clock').textContent) - 2); p.tick(); assert.match(see(p, 'may have begun'), /^The pause of 5 min 31 s may have begun\. By the forecast it begins in \| [123] s \| The start is uncertain by 3 s or more\. This pause is not in the command\.$/);
    p.pass(10); p.tick(); assert.match(see(p, 'on'), /^By the forecast a pause is on\. It ends in about \| 5 min \d\d s \| wait-for-pause\.sh takes no pause that has begun\. The next one starts at about \d\d:\d\d UTC\.$/);
    p.$('min').value = '600'; p.$('min').dispatch('change'); assert.match(see(p, 'another length'), /^The next pause of 10 min 04 s starts in about \| /);
    p.pass(16000); p.tick(); assert.match(see(p, 'none left'), /^No pause is left in the known schedule \| Come back later \| /);
  } finally { p.rpc.stop(); }
  p = await page(PLAIN);                                             // 97 has no pause of 4 minutes: the longest one, by the forecast alike
  try { await p.ask(97); assert.match(see(p, 'none of that length'), /^No pause of 4 minutes or longer is left in the known schedule\. The longest, 26 s, starts in about \| /); } finally { p.rpc.stop(); }
  assert.equal(seen.length, 7);
});
test('r8 2.3 the bar of a pause on ends where the card says it ends, by the early bound: the clock a minute forward takes a minute off both', async () => {
  const p = await page(PLAIN), wide = () => parseFloat(barOf(p, 131567533).style.width) / 100 * 3 * 3600;      // seconds
  try {
    await p.ask(109); p.pass(secs(p.$('clock').textContent) + 5); p.tick(); assert.match(p.$('what').textContent, /pause is on/, p.$('what').textContent);
    const before = secs(p.$('clock').textContent); assert.ok(Math.abs(wide() - before) < 1.5, `${wide()} s, the card: ${before} s`);
    p.jump(60); p.tick(); const after = secs(p.$('clock').textContent);
    assert.ok(Math.abs(before - after - 60) < 2, `${before} s, then ${after} s`); assert.ok(Math.abs(wide() - after) < 1.5, `${wide()} s, the card: ${after} s`);
  } finally { p.rpc.stop(); }
});
test('r8 2.3 the doubt in whole seconds, never more than the reading leaves open: 2.6 s is "2 s or more", 1.4 s "1 s or more", and under a second nothing is said', async () => {
  // 1170, 650 and 107 rounds before 131567537, 2/900 s each
  for (const [tip, want] of [[PLAIN.tip + 337, / your time\. The start is uncertain by 2 s or more\.$/], [PLAIN.tip + 857, / your time\. The start is uncertain by 1 s or more\.$/], [PLAIN.tip + 1400, /^at about \d\d:\d\d UTC, \d\d:\d\d your time$/]]) {
    const p = await page({ ...PLAIN, tip });
    try { await p.ask(109); assert.match(p.$('when').textContent, want, `${tip}: ${p.$('when').textContent}`); assert.match(p.$('what').textContent, /^The next pause of 5 min 31 s starts in about$/); } finally { p.rpc.stop(); }
  }
});
test('r8 2.4 the lead: a pause on and no other of its length: the card says that there is none, though the table shows the three longest', async () => {
  const p = await page({ ...PLAIN, tip: 131417320, offsets: [[0, 160990]] });                  // 6 rounds into 131578300-131580316, the only pause of 10 minutes that 109 has here
  try {
    p.$('min').value = '600'; await p.ask(109); assert.equal(p.$('rows').children.length, 3, p.$('state').textContent);
    assert.match(said(p), /^By the forecast a pause is on\. It ends in about \| 9 min 5\d s \| wait-for-pause\.sh takes no pause that has begun\. There is no other of 10 minutes or longer until \d\d:\d\d UTC\.$/);
  } finally { p.rpc.stop(); }
});
test('r8 2.3 the lead: "your time" is that of the computer, on the card and in the table, with a clock five and a half hours ahead of UTC', async () => {
  const zone = process.env.TZ, min = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3)); process.env.TZ = 'Asia/Kolkata';
  try {
    const p = await page(PLAIN);
    try {
      await p.ask(109); const [, there, here] = p.$('when').textContent.match(/^at about (\d\d:\d\d) UTC, (\d\d:\d\d) your time/) ?? [];
      assert.equal((min(here) - min(there) + 1440) % 1440, 330, p.$('when').textContent); assert.deepEqual([row(p).children[0].textContent, row(p).children[1].textContent], [there, here]);
    } finally { p.rpc.stop(); }
  } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
});

// ---- the ninth review (Codex, 22 December), after the release 1, 2 and 7: two things that round 9 itself had broken, and a state no test showed
test('r9 1 the strip: no bar reaches under the hatched part, where a pointer finds no tip: the last known pause of 60, a second on, and with the clock 650 s forward', async () => {
  const p = await page({ ...PLAIN, tip: 131420000, offsets: [[0, 160990]] }), hatch = () => parseFloat(p.$('strip').querySelector('u')?.style.left);
  const end = () => Math.max(...p.$('strip').querySelectorAll('[data-rw]').map((b) => parseFloat(b.style.left) + parseFloat(b.style.width)));
  try {
    await p.ask(60); assert.ok(pairs(p.$('code').textContent).includes('131614031-131615966'), p.$('code').textContent);     // in the command, and known to its end
    for (const [step, move] of [['at the reading', () => {}], ['a second on', () => { p.pass(1); p.tick(); }], ['650 s forward', () => { p.jump(650); p.tick(); }]]) {
      move(); assert.ok(barOf(p, 131614031), `${step}: no bar of it`);
      assert.ok(end() <= hatch() + 1e-9, `${step}: a bar ends at ${end()} %, the hatched part begins at ${hatch()} %`);
    }
  } finally { p.rpc.stop(); }
});
test('r9 2 a short pause shown for want of others may have begun: the card says that it is not in the command, which never held it', async () => {
  const p = await page(PLAIN);                                          // 97: the longest is 131613909-131613999, 26 s, over four hours on, its start in doubt by 1 min 46 s there
  try {
    await p.ask(97); const none = 'No pause of 4 minutes or longer to wait for.'; assert.equal(p.$('code').textContent, none);
    p.pass(14312); p.tick(); assert.equal(p.$('code').textContent, none);
    assert.match(said(p), /^The pause of 26 s may have begun\. By the forecast it begins in \| [^|]+ \| The start is uncertain by 1 min 4\d s or more\. This pause is not in the command\.$/);
  } finally { p.rpc.stop(); }
});
test('r9 7 pauses of the length asked for, but none of 657 rounds: the page says why there is no command, and that "ahead" is by the forecast', async () => {
  const p = await page({ ...PLAIN, ...slowTo(PLAIN.tip) });               // 11 at 0.5 s a round: 131594072-131594604 lasts 4 min 24 s in 532 rounds, and none is longer
  try {
    await p.ask(11); assert.ok(p.$('rows').children.length > 0, p.$('state').textContent); assert.equal(p.$('copy').hidden, true);
    const why = 'No pause of 4 minutes or longer has both the 657 rounds that wait-for-pause.sh needs with NEED=160 and a first round still ahead by the forecast, so there is no command.', said = cli(p.rpc, ['11']);
    assert.equal(p.$('code').textContent, why); assert.ok(said.out.endsWith(`\n${why}\n`), said.out); assert.doesNotMatch(said.out, COMMAND, said.out);
    assert.doesNotMatch(said.out, /The command holds/, said.out);                 // what a command holds is said only where there is one
  } finally { p.rpc.stop(); }
});
