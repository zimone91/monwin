// node --test        The watch over a picked pause in a pretend world: its own chain, clock and sound, so an hour takes a moment.
// The readings go through the real readAgain and roundNow of chain.js; only the servers behind them are pretend.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as sound from '../sound.js';
import * as reading from '../chain.js';
const { Alarm, Sound, CLEAR, LATE } = sound, LEFT = sound.LEFT ?? 20;
/** the window of ten blocks that gave the round of an answer, up to block `head`: [{ b, t, slot }] */
const held = (head, slotOf = (b) => b + 20, timeOf = () => 1) => Array.from({ length: 10 }, (_, i) => head - 9 + i).map((b) => ({ b, t: timeOf(b), slot: slotOf(b) }));

/**
 * 1 round = 0.3 s. stall: [[second, seconds]] the chain stands still from then on for so long. down: [[from, to]] the servers do not answer.
 * sleep: [[second, seconds]] the computer sleeps, the clock of the sound stands still. lag: seconds that the reading was off at the beginning.
 * ahead: rounds and blocks that the first of the two servers claims beyond the true ones (its newest block has the time of now); behind:
 * the same, short of them (its newest block is that much older). bare: the servers give no slotNumber for the newest block; bare2: the
 * second one does not. shift: the first server gives every round so much too high. stale: seconds by which both servers lag the chain.
 * The clock of this computer, Date.now(), is the clock of this world while it runs; an answer about the newest blocks is taken when it
 * is asked and comes 0.4 s later on the clock of the sound, so after a sleep it comes old.
 */
function world({ first, length = 1000, stall = [], down = [], sleep = [], lag = 0, silent = false, ahead = 0, bare = false, behind = 0, shift = 0, bare2 = false, stale = 0 }) {
  const PACE = 0.3, at0 = 1_000_000, OFF = 160_000, BASE = 1_800_000_000; let t = 0; const jobs = [], played = [], told = [], asked = [];
  const round = (x) => { let s = x; for (const [a, d] of stall) if (x > a) s -= Math.min(d, x - a); return at0 + Math.floor(s / PACE); };          // the true round at second x
  const slept = (x) => sleep.reduce((n, [a, d]) => n + (x > a ? Math.min(d, x - a) : 0), 0), audio = () => t - slept(t);
  const isDown = () => down.some(([a, b]) => t >= a && t < b), later = (s) => new Promise((done) => jobs.push({ at: audio() + s, done }));
  const still = (x) => stall.reduce((n, [a, d]) => n + (x > a && x <= a + d ? x - a : 0), 0);   // seconds since the chain last moved
  const timeOf = (b) => BASE + Math.floor((b + OFF - at0) * PACE);   // the time written in block b: it does not change from one reading to the next
  const answer = async (f) => { const dead = isDown(); asked.push(t); if (dead && silent) return new Promise(() => {}); await later(0.4); if (dead) throw new Error('down'); return f(); };
  // every round has its block here, OFF rounds behind
  const chain = { view() { return this; },                          // the pretend chain is one view for every question
    height: () => answer(() => ({ latest: round(t - stale) - OFF + ahead - behind, seenAt: t, seen: t })),   // the first server, which readAgain asks
    blocks: (a, b) => answer(() => Array.from({ length: b - a + 1 }, (_, i) => ({ b: a + i, t: timeOf(a + i), slot: a + i + OFF + shift, author: 1 }))),
    newest: () => {
      const x = t - stale, made = BASE + x - still(x), since = t;
      const tops = [{ b: round(x) - OFF + ahead - behind, slot: bare ? null : round(x) + ahead - behind + shift, t: Math.floor(made - behind * PACE) }, { b: round(x) - OFF, slot: bare || bare2 ? null : round(x), t: Math.floor(made) }];
      return answer(() => tops.map((top) => ({ ...top, took: (t - since) * 1000 })));
    },
  };
  // the answer of findPauses: block head is 30 behind the newest one, round is the round of head, tip the round of the newest block
  const r0 = at0 + Math.round(lag / PACE), r = { round: r0 - 30, head: r0 - OFF - 30, latest: r0 - OFF, tip: r0, seenAt: 0, seen: -1, chain, fits: () => true };
  r.win = held(r.head, (x) => x + OFF, timeOf);                      // the window that gave the round of the first reading
  const pause = { from: at0 + Math.round(first / PACE), to: at0 + Math.round(first / PACE) + length };
  const io = {
    until: (q) => r.seenAt + (q - r.tip) * PACE - t, after: later, time: audio, tell: (s) => { told.push([s, t]); if (s === 'over') alarm.stop(); },     // as the page does
    readAgain: async () => {                                         // as the page does: a reading that contradicts the answer ends the pick
      const s = await reading.readAgain(r); if (!s || !alarm.alive) return false;
      let ok; try { ok = reading.follows(r, s); } catch { told.push(['failed', t]); alarm.stop(); return false; }
      if (ok) Object.assign(r, s); return ok;
    },
    roundNow: () => reading.roundNow(r),
    // a tune lasts a second, and one that is cut short does not count as heard
    play: (name, s) => { const tone = { name, at: audio() + s, live: true, round: round(t), cancel() { if (audio() < tone.at + 1) tone.live = false; } }; played.push(tone); return tone; },
  };
  const alarm = new Alarm(pause, io);
  return {
    alarm, pause, told, asked, round, io, r, get t() { return t; },
    async go(until) {                                                 // moves the clock from event to event
      const flush = async () => { for (let i = 0; i < 25; i++) await null; }, real = Date.now;
      Date.now = () => Math.floor((BASE + t) * 1000);
      try {
        alarm.run(); await flush();
        while (t < until) {
          t = Math.round((t + 0.1) * 10) / 10;
          for (const j of jobs.filter((x) => x.at <= audio() + 1e-9)) { jobs.splice(jobs.indexOf(j), 1); j.done(); }
          for (const p of played) if (p.live && p.heard === undefined && p.at <= audio() + 1e-9) p.heard = t;
          await flush();
        }
      } finally { Date.now = real; }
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
test('r5 2.5 turned off as soon as the start is told: the notes of the start are taken back (A102)', async () => {
  const w = world({ first: 600 }), tell = w.io.tell; let start;
  w.io.tell = (s) => { tell(s); if (s === 'on') w.alarm.stop(); };          // a listener that turns it off at once
  const play = w.io.play; w.io.play = (name, s) => { const tone = play(name, s); if (name === 'start') start = tone; return tone; };
  await w.go(700); assert.ok(start, 'no start'); assert.equal(start.live, false, 'the notes of the start were left to play');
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

test('6.1 one server that runs ahead does not bring the start early; one 500 blocks ahead of the other brings none (Е)', async () => {
  for (const ahead of [30, 500]) {
    const w = world({ first: 600, ahead }); await w.go(960); const s = when(w, 'start');
    if (ahead > 60) assert.equal(s, undefined, 'two servers 500 blocks apart: nothing can be told, so no start signal');
    // 30 rounds ahead: the higher round with its margin leaves the start signal a round or two, so it may not come at all (№ 4), but
    // it never comes early
    else assert.ok(s === undefined || w.round(s) >= w.pause.from + CLEAR, `ahead ${ahead}: start at round ${w.round(s) - w.pause.from} of the pause`);
  }
});
test('Е servers without a round for the newest block: no start signal, and the watch says it is unsure', async () => {
  const w = world({ first: 600, bare: true, stall: [[590, 8]] }); await w.go(960);
  assert.ok(!names(w).includes('start'), JSON.stringify(w.heard())); assert.ok(w.told.some((x) => x[0] === 'unsure'), JSON.stringify(w.told));
});
test('Е, № 4 roundNow: two fresh answers that fit each other, or nothing', async () => {
  // the clock of this computer stands still for the whole test: a second that ended between two looks at it once let a block 5 s old
  // pass for one 6 s old (2.7 of the fourth review)
  const real = Date.now, now = 1_800_000_000; Date.now = () => now * 1000;
  try {
    const at = (tops) => reading.roundNow({ chain: { newest: async () => tops, view() { return this; } } });
    const top = (b, slot, age = 1, took = 400) => ({ b, slot, t: now - age, took });       // a block `age` seconds old by this clock
    const r = await at([top(100, 1100), top(160, 1160)]); assert.equal(r.low, 1100);
    // at most the higher round plus what may have passed since its block: its age, 5 s for this clock, 1 s for the whole seconds, at 0.25 s
    assert.equal(r.high, 1160 + 28, JSON.stringify(r));
    assert.equal(await at([top(100, 1100), top(161, 1161)]), null, 'more than 60 blocks apart');
    assert.equal(await at([top(100, 1100), top(101, null)]), null, 'no round');
    // what does not fit is refused in either order of the two servers
    for (const [a, b, why] of [[top(100, 1004), top(100, 1040), 'one block with two rounds (Codex, № 4)'], [top(100, 1100), top(101, 1099), 'a higher block with a lower round'],
      [top(100, 1100), top(101, 1100), 'two blocks with one round']]) {
      assert.equal(await at([a, b]), null, why); assert.equal(await at([b, a]), null, why + ', the other way round');
    }
    assert.equal(await at([top(1100, 1099), top(1100, 1099)]), null, 'a round below the number of its block');
    assert.equal(await at([top(100, 1100, 6), top(100, 1100)]), null, 'a block 6 s old by this clock');
    assert.equal(await at([top(100, 1100, -6), top(100, 1100)]), null, 'a block 6 s ahead of this clock');
    assert.equal(await at([top(100, 1100, 1, 4100), top(100, 1100)]), null, 'an answer that took 4.1 s');
    // 2.5 (a) of the fourth review: the two blocks have to fit each other as blocks of one chain do, in either order
    for (const [a, b, why] of [[top(100, 1004), top(160, 1005), '60 blocks in one round'], [top(100, 1100), top(101, 1101, 2), 'a higher block with an earlier time'],
      [top(100, 1100), top(100, 1100, 2), 'one block with two times']]) {
      assert.equal(await at([a, b]), null, why); assert.equal(await at([b, a]), null, why + ', the other way round');
    }
    assert.notEqual(await at([top(100, 1100), top(101, 1101)]), null, 'two blocks a round apart, in one second');
  } finally { Date.now = real; }
});

test('r4 2.7 roundNow at its edges, on one frozen clock: 5 s each way and 4 s for an answer hold, 1 ms more does not; high is exact', async () => {
  const real = Date.now, T = 1_800_000_000;
  const at = (ms, tops) => { Date.now = () => ms; return reading.roundNow({ chain: { newest: async () => tops, view() { return this; } } }); };
  const two = (t, took = 0) => [{ b: 100, slot: 1100, t, took }, { b: 100, slot: 1100, t, took }];
  try {
    assert.notEqual(await at((T + 5) * 1000, two(T)), null, 'blocks 5 s old');
    assert.equal(await at((T + 5) * 1000 + 1, two(T)), null, 'blocks 5 s and 1 ms old');
    assert.notEqual(await at((T - 5) * 1000, two(T)), null, 'blocks 5 s ahead');
    assert.equal(await at((T - 5) * 1000 - 1, two(T)), null, 'blocks 5 s and 1 ms ahead');
    assert.notEqual(await at(T * 1000, two(T, 4000)), null, 'answers that took 4 s');
    assert.equal(await at(T * 1000, two(T, 4001)), null, 'answers that took 4 s and 1 ms');
    // high = the round of a block + ceil((its age + SKEW + 1 s for the whole seconds) / 0.25 s), the largest of the two
    for (const [ms, high] of [[0, 1124], [1, 1125], [100, 1125], [999, 1128], [1000, 1128], [5000, 1144]]) {
      assert.deepEqual(await at(T * 1000 + ms, two(T)), { low: 1100, high }, `blocks ${ms} ms old`);
    }
    // the older and lower block can give the higher bound: 1100 + ceil(7.1 / 0.25) = 1129 against 1101 + ceil(6.1 / 0.25) = 1126
    assert.deepEqual(await at(T * 1000 + 100, [{ b: 100, slot: 1100, t: T - 1, took: 0 }, { b: 101, slot: 1101, t: T, took: 0 }]), { low: 1100, high: 1129 });
  } finally { Date.now = real; }
});
test('Е, № 4 two true servers, one 60 blocks behind the other: its newest block is 18 s old, so no start signal, and the watch is unsure', async () => {
  const w = world({ first: 600, length: 53, behind: 60, lag: -18 }); await w.go(700);
  assert.equal(when(w, 'start'), undefined, `start at round ${w.round(when(w, 'start')) - w.pause.from} of a pause of 53`);
  assert.ok(w.told.some((x) => x[0] === 'unsure'), JSON.stringify(w.told));
});
test('Е one server five rounds too high, the other without a round for its newest block: no start before our block is out', async () => {
  const w = world({ first: 600, shift: 5, bare2: true }); await w.go(960); const s = when(w, 'start');
  assert.ok(s === undefined || w.round(s) >= w.pause.from + CLEAR, `start at round ${w.round(s) - w.pause.from} of the pause`);
});
test('Л a reading that comes back after its time writes nothing, and one that writes nothing does not end the doubt', async () => {
  let open; const late = { view() { return this; }, height: () => new Promise((ok) => { open = () => ok({ latest: 1100, seenAt: 1 }); }), blocks: async (a, b) => Array.from({ length: b - a + 1 }, (_, i) => ({ b: a + i, t: 1, slot: a + i + 20, author: 1 })) };
  const r = { round: 1000, head: 980, chain: late, fits: () => true, win: held(980) }, got = reading.readAgain(r, 0.05);
  await new Promise((ok) => setTimeout(ok, 80)); open();
  assert.equal(await got, null, 'a late reading gave new times'); assert.equal(r.head, 980, 'the late reading was written');
  const io = { until: () => 100, readAgain: async () => false, roundNow: async () => null, after: () => new Promise((ok) => setTimeout(ok, 1)), play: () => ({ at: 0, cancel() {} }), time: () => 0, tell() {} };
  const a = new Alarm({ from: 1000, to: 2000 }, io); a.state = 'unsure';
  assert.equal(await a.read(), false); assert.equal(a.state, 'unsure', 'a reading that wrote nothing ended the doubt');
});
test('6.3 turned off while the chain is asked at the start: no start signal after it', { timeout: 5000 }, async () => {     // fails, not hangs, if the chain is never asked
  // no clock runs here: the question to the chain stays open until the test answers it, after the stop, so nothing races the stop
  let give, asked; const reached = new Promise((ok) => { asked = ok; }), played = [];
  const io = { until: (x) => (x - 1004) * 0.3, readAgain: async () => true, roundNow: () => { asked(); return new Promise((ok) => { give = ok; }); }, after: () => new Promise(() => {}),
    play: (n) => { played.push(n); return { at: 0, cancel() {} }; }, time: () => 0, tell() {} };
  const a = new Alarm({ from: 1000, to: 2000 }, io); a.run(); await reached;
  a.stop(); give({ low: 1005, high: 1005 }); await new Promise((ok) => setImmediate(ok));          // every step that the answer starts is done by then
  assert.ok(!played.includes('start'), JSON.stringify(played));
});
test('6.1 a reading that comes back late, or older than the one held, is not written', async () => {
  const gate = []; let latest = 1000, seen = 0;                       // seen: the order in which the heights come back
  const chain = { view() { return this; }, height: () => { const at = latest; return new Promise((ok) => gate.push(() => ok({ latest: at, seenAt: at, seen: ++seen }))); }, blocks: async (a, b) => Array.from({ length: b - a + 1 }, (_, i) => ({ b: a + i, t: 1, slot: a + i + 20, author: 1 })) };
  const r = { round: 1000, head: 980, latest: 1010, tip: 1030, seen: 0, chain, fits: () => true, win: held(980) };
  const first = reading.readAgain(r); latest = 1100; const second = reading.readAgain(r);
  gate[1](); const b = await second; assert.equal(r.head, 980, 'readAgain wrote into the answer itself');
  assert.equal(reading.follows(r, b), true); Object.assign(r, b); assert.equal(r.head, 1070);   // the page puts it in, since follows() lets it
  gate[0](); const a = await first; assert.equal(reading.follows(r, a), false, 'the late reading would be written');
  latest = 900; const third = reading.readAgain(r); gate[2](); const c = await third; assert.equal(reading.follows(r, c), false, 'an older block would be written');
});
test('6.3 a short pause that the chain has already passed: no start signal', async () => {
  const played = [], io = { until: (x) => (x - 1104) * 0.3, readAgain: async () => true, roundNow: async () => ({ low: 1112, high: 1112 }), after: () => new Promise((ok) => setTimeout(ok, 1)),
    play: (n) => { played.push(n); return { at: 0, cancel() {} }; }, time: () => 0, tell() {} };
  const a = new Alarm({ from: 1100, to: 1110 }, io); a.run(); await new Promise((ok) => setTimeout(ok, 60)); a.stop();
  assert.ok(!played.includes('start'), JSON.stringify(played));     // c98b498 played start at round 1112 of the pause 1100-1110
});
test('6.3 an answer that comes after the end of the pause: no start signal', async () => {
  let c = 0, give; const played = [], told = [];
  const io = { until: (x) => (x === 2000 ? 300 : 1) - c, readAgain: async () => true, roundNow: () => new Promise((ok) => { give = ok; }), after: () => new Promise(() => {}),
    play: (n) => { played.push(n); return { at: 0, cancel() {} }; }, time: () => c, tell: (s) => told.push(s) };
  const a = new Alarm({ from: 1000, to: 2000 }, io); a.run(); await new Promise((ok) => setTimeout(ok, 20));
  c = 320; give({ low: 1004, high: 1004 }); await new Promise((ok) => setTimeout(ok, 20)); a.stop();
  assert.ok(!played.includes('start'), JSON.stringify(played)); assert.ok(told.includes('missed'), JSON.stringify(told));
});
test('the start needs LEFT rounds of the pause still ahead', async () => {
  for (const [at, starts] of [[1070 - LEFT - 1, true], [1070 - LEFT, false]]) {                 // a pause of 70 rounds: LEFT decides before LATE does
    const played = [], io = { until: (x) => (x - at) * 0.3, readAgain: async () => true, roundNow: async () => ({ low: at, high: at }), after: () => new Promise((ok) => setTimeout(ok, 1)),
      play: (n) => { played.push(n); return { at: 0, cancel() {} }; }, time: () => 0, tell() {} };
    const a = new Alarm({ from: 1000, to: 1070 }, io); a.run(); await new Promise((ok) => setTimeout(ok, 40)); a.stop();
    assert.equal(played.includes('start'), starts, `round ${at}: ${JSON.stringify(played)}`);
  }
});

// ---- № 4 and № 5 of the third review (Codex, 20 December)
test('№ 4 both servers 18 s behind the chain, the same height: no start signal, not even after the pause is over', async () => {
  const w = world({ first: 600, length: 53, stale: 18 }); await w.go(700);
  assert.equal(when(w, 'start'), undefined, `start at round ${w.round(when(w, 'start')) - w.pause.from} of a pause of 53`);
  assert.ok(w.told.some((x) => x[0] === 'unsure'), JSON.stringify(w.told));
});
test('№ 4 the computer sleeps while it asks the chain at the start: the old answer that comes after the sleep brings no start signal', async () => {
  // the watch asks at 601.4 s, in round from+4, and the answer would come at 601.8 s; the computer sleeps from 601.5 s for 300 s
  const w = world({ first: 600, length: 4000, sleep: [[601.5, 300]] }); await w.go(1000);
  assert.equal(when(w, 'start'), undefined, `start at round ${w.round(when(w, 'start')) - w.pause.from}`);
  assert.ok(w.told.some((x) => x[0] === 'missed'), JSON.stringify(w.told));
});
test('№ 5 turned off while it waits: it asks nothing more, not even when the wait ends as after a sleep', async () => {
  let release, reads = 0, c = 0;
  const io = { until: () => 100 - c, readAgain: async () => { reads++; return true; }, roundNow: async () => null,
    after: () => new Promise((ok) => { release = ok; }), play: () => ({ at: 0, cancel() {} }), time: () => 0, tell() {} };
  const a = new Alarm({ from: 1000, to: 2000 }, io); a.run(); await new Promise((ok) => setImmediate(ok));
  a.stop(); c = 50; release(); await new Promise((ok) => setImmediate(ok));      // the wait ends after the stop, the forecast 50 s on: a sleep
  assert.equal(reads, 0, 'it asked the chain after it was turned off');
});
test('№ 5 turned off while the chain is read again: the reading counts for nothing, and nothing more is asked', async () => {
  let give, asks = 0; const told = [];
  const io = { until: () => 10, readAgain: () => { asks++; return new Promise((ok) => { give = ok; }); }, roundNow: async () => { asks++; return null; },
    after: () => new Promise(() => {}), play: () => ({ at: 0, cancel() {} }), time: () => 0, tell: (s) => told.push(s) };
  const a = new Alarm({ from: 1000, to: 2000 }, io); a.state = 'unsure'; const got = a.read();
  a.stop(); give(true);
  assert.equal(await got, false); assert.deepEqual(told, []); assert.equal(asks, 1);
});
test('№ 5 a block read before keeps its round: an answer that moves it, or gives later blocks fewer rounds than blocks, is refused', async () => {
  const chain = (latest, shift = 0) => ({ view() { return this; }, height: async () => ({ latest, seenAt: 1, seen: 2 }), blocks: async (a, b) => Array.from({ length: b - a + 1 }, (_, i) => ({ b: a + i, t: 1, slot: a + i + 20 + shift, author: 1 })) });
  const r = (c) => ({ round: 1000, head: 980, latest: 1010, tip: 1030, seen: 1, chain: c, fits: () => true, win: held(980) }), again = async (c) => { const x = r(c); return reading.follows(x, await reading.readAgain(x)); };
  assert.equal(await again(chain(1015)), true, 'the same round for block 980: a new reading');
  await assert.rejects(again(chain(1015, 1)), /moves the round/, 'block 980 in round 1001 now');
  await assert.rejects(again(chain(1100, -10)), /moves the round/, '90 blocks later and 80 rounds later');
});

// ---- 2.5 (b) and 1.1 of the fourth review (Codex, 20 December)
test('r4 2.5б the blocks read before keep their rounds and times, and the first block after them comes no earlier and no lower', async () => {
  // rounds 997 and 999 have no block: block 979 (H−1) could move from 998 to 997 and the window would still look right by itself
  const old = held(980, (b) => (b <= 978 ? b + 18 : b === 979 ? 998 : 1000), (b) => b - 871);
  const chain = (head, change = {}) => ({ view() { return this; }, height: async () => ({ latest: head + 30, seenAt: 1, seen: 2 }),
    blocks: async (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i).map((x) => ({ b: x, t: x - 871, slot: old.find((o) => o.b === x)?.slot ?? x + 20, author: 1, ...change[x] })) });
  const r = (c) => ({ round: 1000, head: 980, latest: 1010, tip: 1030, seen: 1, chain: c, fits: () => true, win: old });
  const again = async (c) => { const x = r(c), s = await reading.readAgain(x); assert.equal(reading.follows(x, s), true); return s; };   // the page writes it only so
  assert.equal((await again(chain(981))).round, 1001, 'a block on, the blocks before it as they were');
  assert.equal((await again(chain(990))).round, 1010, 'ten blocks on');
  await assert.rejects(again(chain(981, { 979: { slot: 997 } })), /moves the round/, 'block 979 (H−1) from round 998 to 997');
  await assert.rejects(again(chain(981, { 978: { t: 108 } })), /moves the round/, 'block 978 a second later than before');
  await assert.rejects(again(chain(990, { 981: { slot: 999 } })), /moves the round/, 'block 981 (H+1) in round 999, below the 1000 of block 980');
  await assert.rejects(again(chain(990, { 981: { t: 108 } })), /moves the round/, 'block 981 (H+1) a second earlier than block 980');
});
test('r4 1.1 LEFT and LATE go by the higher of the two rounds: 1004-1030 in a pause of 50, 1040-1061 in a long one, bring no start', async () => {
  for (const [to, low, high, starts] of [[1050, 1004, 1030, false], [1050, 1004, 1029, true], [2000, 1040, 1061, false], [2000, 1040, 1060, true]]) {
    const played = [], told = [], io = { until: (x) => (x - low) * 0.3, readAgain: async () => true, roundNow: async () => ({ low, high }), after: () => new Promise((ok) => setTimeout(ok, 1)),
      play: (n) => { played.push(n); return { at: 0, cancel() {} }; }, time: () => 0, tell: (s) => told.push(s) };
    const a = new Alarm({ from: 1000, to }, io); a.run(); await new Promise((ok) => setTimeout(ok, 40)); a.stop();
    assert.equal(played.includes('start'), starts, `${low}-${high} in the pause 1000-${to}: ${JSON.stringify(played)}`);
    assert.equal(told.includes('missed'), !starts, `${low}-${high} in the pause 1000-${to}: ${JSON.stringify(told)}`);
  }
});
