// node --test        The watch over a picked pause in a pretend world: its own chain, clock and sound, so an hour takes a moment.
// The readings go through the real readAgain and roundAtLeast of chain.js; only the servers behind them are pretend.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as sound from '../sound.js';
import { readAgain, roundAtLeast } from '../chain.js';
const { Alarm, Sound, CLEAR, LATE } = sound, LEFT = sound.LEFT ?? 20;

/**
 * 1 round = 0.3 s. stall: [[second, seconds]] the chain stands still from then on for so long. down: [[from, to]] the servers do not answer.
 * sleep: [[second, seconds]] the computer sleeps, the clock of the sound stands still. lag: seconds that the reading was off at the beginning.
 * ahead: rounds and blocks that the first of the two servers claims beyond the true ones. bare: the servers give no slotNumber for the newest block.
 */
function world({ first, length = 1000, stall = [], down = [], sleep = [], lag = 0, silent = false, ahead = 0, bare = false }) {
  const PACE = 0.3, at0 = 1_000_000, OFF = 160_000; let t = 0; const jobs = [], played = [], told = [], asked = [];
  const round = (x) => { let s = x; for (const [a, d] of stall) if (x > a) s -= Math.min(d, x - a); return at0 + Math.floor(s / PACE); };          // the true round at second x
  const slept = (x) => sleep.reduce((n, [a, d]) => n + (x > a ? Math.min(d, x - a) : 0), 0), audio = () => t - slept(t);
  const isDown = () => down.some(([a, b]) => t >= a && t < b), later = (s) => new Promise((done) => jobs.push({ at: audio() + s, done }));
  const answer = async (f) => { const dead = isDown(); asked.push(t); if (dead && silent) return new Promise(() => {}); await later(0.4); if (dead) throw new Error('down'); return f(); };
  // every round has its block here, OFF rounds behind
  const chain = {
    height: () => answer(() => ({ latest: round(t) - OFF + ahead, seenAt: t })),                    // the first server is the one that runs ahead
    blocks: (a, b) => answer(() => Array.from({ length: b - a + 1 }, (_, i) => ({ b: a + i, t: Math.round(t), slot: a + i + OFF, author: 1 }))),
    newest: () => answer(() => [{ b: round(t) - OFF, slot: bare ? null : round(t) }, { b: round(t) - OFF + ahead, slot: bare ? null : round(t) + ahead }]),
  };
  // the answer of findPauses: block head is 30 behind the newest one, round is the round of head, tip the round of the newest block
  const r0 = at0 + Math.round(lag / PACE), r = { round: r0 - 30, head: r0 - OFF - 30, tip: r0, seenAt: 0, chain, fits: () => true };
  const pause = { from: at0 + Math.round(first / PACE), to: at0 + Math.round(first / PACE) + length };
  const io = {
    until: (q) => r.seenAt + (q - r.tip) * PACE - t, after: later, time: audio, tell: (s) => { told.push([s, t]); if (s === 'over') alarm.stop(); },     // as the page does
    readAgain: () => readAgain(r), roundAtLeast: () => roundAtLeast(r),
    // a tune lasts a second, and one that is cut short does not count as heard
    play: (name, s) => { const tone = { name, at: audio() + s, live: true, round: round(t), cancel() { if (audio() < tone.at + 1) tone.live = false; } }; played.push(tone); return tone; },
  };
  const alarm = new Alarm(pause, io);
  return {
    alarm, pause, told, asked, round, io, r, get t() { return t; },
    async go(until) {                                                 // moves the clock from event to event
      const flush = async () => { for (let i = 0; i < 25; i++) await null; };
      alarm.run(); await flush();
      while (t < until) {
        t = Math.round((t + 0.1) * 10) / 10;
        for (const j of jobs.filter((x) => x.at <= audio() + 1e-9)) { jobs.splice(jobs.indexOf(j), 1); j.done(); }
        for (const p of played) if (p.live && p.heard === undefined && p.at <= audio() + 1e-9) p.heard = t;
        await flush();
      }
    },
    heard: () => played.filter((p) => p.live && p.heard !== undefined).map((p) => [p.name, p.heard]),
  };
}
const names = (w) => w.heard().map((x) => x[0]), when = (w, n) => w.heard().find((x) => x[0] === n)?.[1];

test('beeps a minute before, the start after our last block, the end on time', async () => {
  const w = world({ first: 600 }); await w.go(960);
  assert.deepEqual(names(w), ['ready', 'start', 'end']);
  assert.ok(Math.abs(when(w, 'ready') - 541.2) < 1.5, 'ready at ' + when(w, 'ready'));
  assert.ok(w.round(when(w, 'start')) >= w.pause.from + CLEAR && when(w, 'start') < 600 + 4.5, 'start at ' + when(w, 'start'));
  assert.ok(Math.abs(when(w, 'end') - 900) < 1.5, 'end at ' + when(w, 'end')); assert.equal(w.told.at(-1)[0], 'over');
});
test('the chain is slower than the forecast: the start never comes before our last block', async () => {
  for (const stall of [[[575, 3]], [[590, 8]], [[598, 12]], [[575, 2], [585, 4], [596, 6]]]) {
    const w = world({ first: 600, stall }); await w.go(960); const s = when(w, 'start');
    assert.ok(s !== undefined && w.round(s) >= w.pause.from + CLEAR, 'too early'); assert.ok(w.round(s) <= w.pause.from + CLEAR + 8, 'too late: ' + (w.round(s) - w.pause.from));
  }
});
test('the first reading was wrong: the reading half a minute before puts it right', async () => {
  for (const lag of [-20, 20]) { const w = world({ first: 600, lag }); await w.go(1000); const s = when(w, 'start'); assert.ok(w.round(s) >= w.pause.from + CLEAR && w.round(s) <= w.pause.from + 20, 'start at ' + s); assert.equal(names(w).filter((n) => n === 'start').length, 1); }
});
test('the server is down at the start: no start signal as if nothing had happened, and it says so', async () => {
  let w = world({ first: 600, down: [[560, 640]] }); await w.go(960);
  assert.ok(!names(w).includes('start')); assert.deepEqual(w.told.map((x) => x[0]), ['unsure', 'missed']); assert.ok(w.told[0][1] < 600);
  w = world({ first: 600, down: [[560, 607]] }); await w.go(960);                        // back in time: the signal comes, late but true
  assert.ok(when(w, 'start') > 606 && w.round(when(w, 'start')) <= w.pause.from + LATE); assert.deepEqual(w.told.map((x) => x[0]), ['unsure', 'on', 'over']);
  w = world({ first: 600, down: [[560, 2000]] }); await w.go(960);                       // down to the end
  assert.deepEqual(names(w), ['ready']); assert.deepEqual(w.told.map((x) => x[0]), ['unsure', 'over']);
});
test('a server that keeps silent does not hold up the watch', async () => {
  const w = world({ first: 600, down: [[565, 604]], silent: true }); await w.go(960);
  assert.equal(w.told[0][0], 'unsure'); assert.ok(when(w, 'start') < 615, 'start at ' + when(w, 'start'));
});
test('the computer slept over the start: no late notes, it says that the start was missed', async () => {
  const w = world({ first: 600, length: 4000, sleep: [[300, 500]] }); await w.go(1900); assert.deepEqual(names(w), []); assert.equal(w.told.at(-1)[0], 'missed');
});
test('picked 20 seconds before the start: no beeps, but the start', async () => { const w = world({ first: 20 }); await w.go(400); assert.deepEqual(names(w), ['start', 'end']); });
test('turned off: nothing more is heard', async () => {
  for (const off of [100, 545, 590, 700]) { const w = world({ first: 600 }); let done = false; const until = w.io.until; w.io.until = (q) => { if (!done && w.t >= off) { done = true; w.alarm.stop(); } return until(q); }; await w.go(960); assert.ok(w.heard().every((x) => x[1] <= off + 5), JSON.stringify([off, w.heard()])); }
});
test('it asks the chain a few times, not all the time, and never not at all', async () => {
  const w = world({ first: 3000 }); await w.go(3400); assert.ok(w.asked.length <= 8, w.asked.length + ' requests');
  assert.ok(w.asked.length >= 3, 'it did not ask the chain before the start: ' + w.asked.length);           // one reading half a minute before, at least one round at the start
  assert.ok(w.asked.every((x) => x > 3000 - 45), 'it asked long before the start');
});
test('a phone that has a setting for silent mode gets it when a pause is picked, and back when it is dropped', async () => {
  const before = globalThis.AudioContext; globalThis.AudioContext = class { state = 'running'; };
  try {
    const plain = new Sound(); assert.equal(await plain.on(), true); plain.off();                                  // a browser without the setting
    const session = { type: 'auto' }; Object.defineProperty(navigator, 'audioSession', { value: session, configurable: true });
    const s = new Sound(); await s.on(); assert.equal(session.type, 'playback'); s.off(); assert.equal(session.type, 'auto'); await s.on(); assert.equal(session.type, 'playback');
  } finally { delete navigator.audioSession; globalThis.AudioContext = before; }
});

test('6.1 one server that runs ahead does not bring the start early', async () => {
  for (const ahead of [30, 500]) {
    const w = world({ first: 600, ahead }); await w.go(960); const s = when(w, 'start');
    assert.ok(s !== undefined && w.round(s) >= w.pause.from + CLEAR, `ahead ${ahead}: start at round ${w.round(s) - w.pause.from} of the pause`);
  }
});
test('6.1 servers without a round for the newest block: the offset of the last reading, and still not early', async () => {
  const w = world({ first: 600, bare: true, stall: [[590, 8]] }); await w.go(960); const s = when(w, 'start');
  assert.ok(s !== undefined && w.round(s) >= w.pause.from + CLEAR, 'start at round ' + (w.round(s) - w.pause.from));
});
test('6.1 roundAtLeast takes the offset before it waits: a reading in between does not mix two of them', async () => {
  let give;                                                            // servers that give no round for the newest block, only its number
  const chain = { height: () => new Promise((ok) => { give = (n) => ok({ latest: n, seenAt: 0 }); }), newest: () => new Promise((ok) => { give = (n) => ok([{ b: n, slot: null }, { b: n, slot: null }]); }) };
  const r = { round: 1000, head: 980, chain }, got = roundAtLeast(r); await null; Object.assign(r, { head: 950, round: 970 }); give(1043);
  assert.equal(await got, 1063);                                    // c98b498 gave 1093: the round of one reading and the block of another
});
test('6.1 a reading that comes back late, or older than the one held, is not written', async () => {
  const gate = []; let latest = 1000;
  const chain = { height: () => { const at = latest; return new Promise((ok) => gate.push(() => ok({ latest: at, seenAt: at }))); }, blocks: async (a, b) => Array.from({ length: b - a + 1 }, (_, i) => ({ b: a + i, t: 1, slot: a + i + 20, author: 1 })) };
  const r = { round: 1000, head: 980, chain, fits: () => true };
  const first = readAgain(r); latest = 1100; const second = readAgain(r);
  gate[1](); const b = await second; assert.equal(r.head, 1070);
  gate[0](); const a = await first; assert.equal(r.head, 1070, 'the late reading wrote over a newer one');
  latest = 900; const third = readAgain(r); gate[2](); const c = await third; assert.equal(r.head, 1070, 'an older block was written');
  assert.deepEqual([b, a, c], [true, false, false], 'readAgain says whether it wrote');
});
test('6.3 a short pause that the chain has already passed: no start signal', async () => {
  const played = [], io = { until: (x) => (x - 1104) * 0.3, readAgain: async () => true, roundAtLeast: async () => 1112, after: () => new Promise((ok) => setTimeout(ok, 1)),
    play: (n) => { played.push(n); return { at: 0, cancel() {} }; }, time: () => 0, tell() {} };
  const a = new Alarm({ from: 1100, to: 1110 }, io); a.run(); await new Promise((ok) => setTimeout(ok, 60)); a.stop();
  assert.ok(!played.includes('start'), JSON.stringify(played));     // c98b498 played start at round 1112 of the pause 1100-1110
});
test('6.3 an answer that comes after the end of the pause: no start signal', async () => {
  let c = 0, give; const played = [], told = [];
  const io = { until: (x) => (x === 2000 ? 300 : 1) - c, readAgain: async () => true, roundAtLeast: () => new Promise((ok) => { give = ok; }), after: () => new Promise(() => {}),
    play: (n) => { played.push(n); return { at: 0, cancel() {} }; }, time: () => c, tell: (s) => told.push(s) };
  const a = new Alarm({ from: 1000, to: 2000 }, io); a.run(); await new Promise((ok) => setTimeout(ok, 20));
  c = 320; give(1004); await new Promise((ok) => setTimeout(ok, 20)); a.stop();
  assert.ok(!played.includes('start'), JSON.stringify(played)); assert.ok(told.includes('missed'), JSON.stringify(told));
});
test('the start needs LEFT rounds of the pause still ahead', async () => {
  for (const [at, starts] of [[1070 - LEFT - 1, true], [1070 - LEFT, false]]) {                 // a pause of 70 rounds: LEFT decides before LATE does
    const played = [], io = { until: (x) => (x - at) * 0.3, readAgain: async () => true, roundAtLeast: async () => at, after: () => new Promise((ok) => setTimeout(ok, 1)),
      play: (n) => { played.push(n); return { at: 0, cancel() {} }; }, time: () => 0, tell() {} };
    const a = new Alarm({ from: 1000, to: 1070 }, io); a.run(); await new Promise((ok) => setTimeout(ok, 40)); a.stop();
    assert.equal(played.includes('start'), starts, `round ${at}: ${JSON.stringify(played)}`);
  }
});
