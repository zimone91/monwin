// The page itself. The calculation is in schedule.js, the reading of the chain in chain.js, the sound in sound.js.
import { findPauses, readAgain, follows, roundNow, setWait, SKEW, NEED, TAKES } from './chain.js';
import { Alarm, Sound, CLEAR } from './sound.js';
const CODE_URL = 'https://github.com/zimone91/monwin';                // the repository on GitHub
const FRESH = 300, AHEAD = 3 * 3600, ROWS = 12, OLD = 1800;           // seconds until the round is read again, seconds on the strip, rows in the table, seconds that a version is worth showing
const STUCK = 180;                                                    // seconds after which a reading that has not come back counts as lost
const SIGNALS = 'two short beeps a minute before, three rising notes at the start, two falling notes at the end';
const $ = (id) => document.getElementById('rw-' + id), two = (n) => String(n).padStart(2, '0'), make = (tag, set = {}) => Object.assign(document.createElement(tag), set);
const TITLE = document.title, NOTHING = $('code').textContent;

// ---- what the page knows: asked is the question, shown the answer, picked the pause with the sound, by its rounds
// failed: why the last new reading failed, or false; busy: a new reading runs in the background
let asked = null, shown = null, at = 0, tried = 0, run = 0, timer = 0, longest = false, failed = false, busy = false;
let atSteady = 0, triedSteady = 0;                                    // at and tried on the clock that does not jump, see ago()
let picked = null, alarm = null, sound = null, tipped = null, beats = 0, picks = 0;           // run and picks count the loads and the picks: only the last one counts
let tune = null;                                                      // the two beeps that say a pick took: they go with the pick
let book = null;                                                      // names and versions of all validators, written by validators.py
const aged = new Map();                                               // the greatest age that a list of names has had, by network and stamp: a file that does not come forgets nothing
const DRIFT = 300;                                                    // seconds: a list ahead of the clock by less still counts; two clocks further apart show no version
let copied = 0;                                                       // the timer that puts "Copy" back on the button
let asking = null;                                                    // the AbortController of the reading on its way, to call it off
const FAILED = 'The last new reading of the chain failed, so there is no command until a reading succeeds.';
// seconds: a time of the day is drawn only from 2017 to 2100, else the answer is no date (as in chain.js)
const dated = (r) => [r.headTime, r.headTime + (r.knownUntil - r.round) * r.pace].every((t) => Number.isFinite(t) && t > 1.5e9 && t < 4.1e9);

const now = () => Date.now() / 1000, steady = () => performance.now() / 1000;      // the clock of this computer, and one that does not jump
// seconds since a moment taken on both clocks: the larger of the two, so that neither a clock set back nor a sleep of the computer makes
// the time since look shorter, and a pause that is over look ahead. A clock set forward makes it look longer: pauses look begun earlier.
const ago = (cal, mono) => Math.max(now() - cal, steady() - mono);
const until = (round) => (round - shown.tip) * shown.pace - ago(shown.seenAt, shown.seen / 1000);      // countdown, from the moment the chain was read
const day = (round) => shown.headTime + (round - shown.round) * shown.pace;                              // time of the day, by the blocks
const lasts = (p) => (p.to - p.from) * shown.pace, same = (p, q) => !!p && !!q && p.from === q.from && p.to === q.to;
const span = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return h ? `${h} h ${two(m)} min` : m ? `${m} min ${two(s % 60)} s` : `${s} s`; };
const digits = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return (h ? `${h}:${two(m)}` : m) + ':' + two(s % 60); };
const utc = (t) => new Date(t * 1000).toISOString().slice(11, 16), local = (t) => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const say = (text, bad) => { $('state').textContent = text; $('state').className = bad ? 'rw-state rw-bad' : 'rw-state'; };
const isOn = (p) => until(p.from + CLEAR) <= 0, describe = (p) => `${span(lasts(p))}, ${isOn(p) ? `on now by the forecast, ends in ${span(until(p.to))}` : `starts in ${span(until(p.from + CLEAR))}, at ${utc(day(p.from))} UTC`}`;

/**
 * The pauses to show. on: the one that runs now, if it is long enough. rows: those ahead, and caption says what they are:
 * the ones of the chosen length in the order of time, or the longest, or three of them if there is none of that length (none: true).
 * fit: the pauses ahead of the chosen length in the order of time, whatever the rows are: the command takes them.
 */
function view() {
  const left = shown.pauses.filter((p) => until(p.to) > 0), ahead = left.filter((p) => !isOn(p)), size = `${$('min').value / 60} minutes or longer`, end = `until ${utc(day(shown.knownUntil))} UTC`;
  const fits = (p) => lasts(p) >= Number($('min').value), fit = ahead.filter(fits), on = longest ? null : left.find((p) => isOn(p) && fits(p)), byLength = [...ahead].sort((a, b) => b.to - b.from - (a.to - a.from));
  if (!ahead.length) return { on, rows: [], fit, none: true, size, caption: `No pause is left ${end}` };
  if (longest) { const n = ahead.length; return { rows: byLength.slice(0, ROWS), fit, size, caption: n === 1 ? `The last pause ${end}` : `${n > ROWS ? `The ${ROWS} longest` : `All ${n}`} pauses ${end}, the longest first${byLength.slice(0, ROWS).some((p) => !fits(p)) ? `. The command takes only those of ${size}` : ''}` }; }
  if (fit.length) return { on, rows: fit, fit, size, caption: `${fit.length > ROWS ? `The first ${ROWS} of ` : ''}${fit.length} ${fit.length > 1 ? 'pauses' : 'pause'} of ${size} ${end}` };
  const rows = byLength.slice(0, 3); return { on, rows, fit, none: true, size, caption: `No ${on ? 'other ' : ''}pause of ${size} ${end}. ${['This is the longest', 'These are the two longest', 'These are the three longest'][rows.length - 1]}:` };
}

/**
 * Names and versions of all validators, from a small file beside the page. The whole file, so the server does not learn the ID.
 * Without it, as on your own computer, the page shows what the chain gives.
 */
async function readList(net, signal) {                              // 4 s at most, and called off with the reading that asks for it
  try { const res = await fetch(new URL(`validators-${net}.json`, import.meta.url), { cache: 'no-cache', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]) }); return res.ok ? await res.json() : null; } catch { return null; }
}
const entry = (id) => { const e = book?.validators?.[id]; return Array.isArray(e) ? e : []; };            // [name, does it run the expected version]

// ---- drawing
function who() {                                                      // a name is text from a stranger: textContent, nothing else
  const [name, current] = entry(asked.id), share = shown.share * 100, stake = new Intl.NumberFormat('en', { notation: 'compact', maximumSignificantDigits: 3 }).format(shown.stake);
  // by the blocks and by this computer, whichever says older: a stuck chain or a wrong clock alone does not make a list look new, and a
  // new reading of the same block does not make it younger than it was. By the blocks is the time of block H and the time since the
  // reading (see ago), so a clock set back after it does not make the list younger: the two then are as far apart as the clock moved.
  // Where they are DRIFT apart, neither is believed.
  const byBlocks = shown.headTime + ago(shown.seenAt, shown.seen / 1000), sure = Math.abs(byBlocks - now()) < DRIFT, key = book && `${asked.net} ${book.at}`;
  let age = Math.max(byBlocks, now()) - book?.at;
  if (key) { age = Math.max(age, aged.get(key) ?? -Infinity); aged.set(key, age); }
  $('name').textContent = name || `Validator ${asked.id}`;
  $('facts').textContent = `${name ? `Validator ${asked.id}. ` : ''}Stake ${stake} MON, ${share < 0.01 ? 'under 0.01' : share.toFixed(2)} % of the total. Commission ${Number((shown.commission * 100).toFixed(2))} %.`
    + (typeof current === 'boolean' && sure && age > -DRIFT && age < OLD ? ` ${current ? 'Runs' : 'Not on'} ${book.expected}, the version the Foundation expects (seen at ${utc(book.at)} UTC).` : '');
}

function absent({ net, id }, epoch) {                                   // the signs around the name keep one written from right to left in its place
  // Never advice to restart: the number may be mistyped, and the set from the RPC may be wrong.
  const [name] = entry(id), who = `Validator ${id}${name ? ` (\u2068${name}\u2069)` : ''}`;      // a list without it proves nothing: it may be incomplete
  return `${who} is not in the active set of ${net} that the public RPC gave for epoch ${epoch}, so this page has no pauses for it. Check the number and the network.`;
}

function card() {
  const list = view(), p = picked ?? list.on ?? list.rows[0], on = p && (picked ? alarm.state === 'on' : isOn(p)), late = picked && alarm.state === 'missed', set = (what, clock, when) => { $('what').textContent = what; $('clock').textContent = clock; $('when').textContent = when; };
  $('next').className = on && picked ? 'rw-next rw-on' : 'rw-next'; $('sound').hidden = $('off').hidden = !picked;   // green only when the chain has said so
  if (!p) return set('No pause is left in the known schedule', 'Come back later', 'The schedule of the next epoch appears about 25 minutes before it starts.');
  const start = day(p.from), times = `at ${utc(start)} UTC, ${local(start)} your time`, length = span(lasts(p)), end = span(until(p.to));
  if (picked) {
    const before = Math.max(0, until(p.from + CLEAR));
    if (on) set('The chain shows that the pause you picked has started. By the forecast it ends in about', end, `at ${utc(day(p.to))} UTC, ${local(day(p.to))} your time`);
    else if (late) set('The page could not confirm in time that the pause you picked has begun, so there is no start signal. By the forecast it ends in about', end, 'Before a restart, check the next pause and its length.');
    else set(`By the forecast the pause you picked, ${length} long, starts in about`, before ? span(before) : 'any moment now', times);
    $('sound').textContent = late ? 'No start signal: the page could not confirm the start in time.' : on ? 'You will hear two falling notes at the end.'
      : sound.ctx.state !== 'running' ? 'The browser has stopped the sound. Pick the pause again.'
      : alarm.state === 'unsure' ? `The page is not sure of the round now: the two RPC servers did not answer within 4 s or do not fit each other, their newest blocks are more than ${SKEW} s old or ahead by the clock of this device, or a new reading of the chain failed. Until their newest blocks fit, there is no start signal. The script on the node does not need the RPC.`
      : `The sound is on: ${SIGNALS}. Keep this tab open and the computer awake. On a phone, keep the page on the screen and the ringer on. The script on the node goes by the newest round proposed in its own log, see below.`;
    document.title = late ? TITLE : `${digits(on ? until(p.to) : before)} ${on ? 'left' : 'to go'} | ${TITLE}`;
  } else if (on) {
    set('By the forecast a pause is on. It ends in about', end, `The script on the node goes by the newest round proposed in its log. ${list.none ? `There is no other of ${list.size} until ${utc(day(shown.knownUntil))} UTC.` : `For a full restart, wait for the next one, at ${utc(day(list.rows[0].from))} UTC, if it is long enough for your restart.`}`);
  } else if (longest) set(`The longest pause, ${length}, starts in about`, span(until(p.from + CLEAR)), times);
  else if (list.none) set(`No pause of ${list.size} is left in the known schedule. The longest, ${length}, starts in about`, span(until(p.from + CLEAR)), times);
  else set(`The next pause of ${length} starts in about`, span(until(p.from + CLEAR)), times);
}

const left = (round) => Math.min(100, Math.max(0, (until(round) / AHEAD) * 100));                       // place on the strip, per cent
const place = (b) => { b.style.left = left(b.pause.from) + '%'; b.style.width = left(b.pause.to) - left(b.pause.from) + '%'; return b; };
function draw() {
  if (!shown) return;
  const { on, rows, fit, caption } = view(), list = rows.slice(0, ROWS), held = document.activeElement?.dataset?.rw, end = left(shown.knownUntil);
  const bars = [on, ...rows, !rows.some((p) => same(p, picked)) && !same(on, picked) && picked].filter(Boolean).filter((p) => until(p.from) < AHEAD).sort((a, b) => a.from - b.from);
  $('strip').replaceChildren(...bars.map((p) => {
    const b = make('button', { type: 'button', className: same(p, picked) ? 'rw-picked' : '' }); b.dataset.rw = 'bar-' + p.from; b.setAttribute('aria-label', 'Pause of ' + describe(p)); b.setAttribute('aria-pressed', same(p, picked));
    b.pause = p; return place(b);
  }));
  if (end < 100) { const u = make('u'); u.style.left = end + '%'; $('strip').append(u); }                 // hatched: not known yet
  $('caption').textContent = caption;
  $('rows').replaceChildren(...list.map((p) => {
    const tr = make('tr', { className: same(p, picked) ? 'rw-picked' : '' }), cells = [utc(day(p.from)), local(day(p.from)), span(until(p.from + CLEAR)), span(lasts(p)), `${p.from}-${p.to}`, ''].map((x) => make('td', { textContent: x }));
    const b = make('button', { type: 'button', className: 'rw-plain', textContent: 'Pick' }); b.dataset.rw = 'row-' + p.from; b.setAttribute('aria-pressed', same(p, picked)); b.setAttribute('aria-label', `Sound for the pause at ${utc(day(p.from))} UTC`);
    if (same(p, picked)) b.replaceChildren(make('span', { textContent: 'Sound is ' }), 'on');
    tr.dataset.from = p.from; cells[5].append(b); tr.append(...cells); return tr;
  }));
  if (held) document.querySelector(`.rw [data-rw="${held}"]`)?.focus({ preventScroll: true });
  $('longest').setAttribute('aria-pressed', longest);
  who();
  // the share is that of the running epoch, or of the next one for a validator that joins the set there: more than 0 for any validator
  // in the set, which is the only one that gets this far
  const share = `one round in ${Math.round(1 / shown.share)} is yours, on average one every ${span(shown.pace / shown.share)}`;
  $('known').textContent = `Epoch ${shown.epoch}${shown.shareEpoch === shown.epoch ? `: ${share}` : `. From epoch ${shown.shareEpoch}, ${share.replace('is yours', 'will be yours')}`}. The schedule is known until about ${utc(day(shown.knownUntil))} UTC.${end < 100 ? ' The hatched part is not known yet.' : ''}`;
  $('fresh').textContent = failed ? `Calculated at ${utc(at)} UTC. The last new reading failed. The page tries again every minute while this tab is visible.`
    : `Calculated at ${utc(at)} UTC. The page reads the chain again every five minutes while this tab is visible or a pause is picked, but not within 45 seconds of the start of a picked pause.`;
  showCommand(fit); card();
}

/**
 * The command for the node, counted anew every second and before Copy, not only when the page is drawn: only pauses whose first round is
 * still ahead by the forecast, as wait-for-pause.sh takes them, in the order of time, of the chosen length (fit is) and of TAKES rounds or
 * more, which the script needs with NEED (a slow chain makes shorter ones long enough in seconds), the first ROWS of them. A picked pause
 * on all of these terms. Never one of the longest shown for want of others, and nothing that the last reading did not confirm.
 */
function command(fit = view().fit) {
  const size = `${$('min').value / 60} minutes`, ahead = (p) => until(p.from) > 0, takes = (p) => p.to - p.from >= TAKES;
  const code = failed ? [] : picked ? [picked].filter((p) => lasts(p) >= Number($('min').value) && takes(p) && ahead(p)) : fit.filter((p) => takes(p) && ahead(p)).slice(0, ROWS);
  // the first line says for which network and validator the list is: a list of another one has rounds of its own in these pauses
  const text = code.length ? `# ${asked.net}, validator ${asked.id}\nPAUSES="${code.map((p) => `${p.from}-${p.to}`).join(' ')}"\nNEED=${NEED} bash wait-for-pause.sh "$PAUSES" && systemctl restart monad-bft monad-execution monad-rpc`
    : failed ? FAILED
    : picked && !ahead(picked) ? 'The pause you picked has begun by the forecast, and wait-for-pause.sh takes only a pause whose first round is still ahead, so there is no command for it.'
    : picked ? `The pause you picked is shorter than ${size}, or has fewer than the ${TAKES} rounds that wait-for-pause.sh needs with NEED=${NEED}, so there is no command for it.`
    : fit.length ? `No pause of ${size} or longer has both the ${TAKES} rounds that wait-for-pause.sh needs with NEED=${NEED} and a first round still ahead, so there is no command.` : `No pause of ${size} or longer to wait for.`;
  return { text, any: code.length > 0 };
}
function showCommand(fit) { const { text, any } = command(fit); if ($('code').textContent !== text) { $('code').textContent = text; uncopied(); } $('copy').hidden = !any; }

function tip() {                                                      // counted at the moment it is shown, and while it stays
  const bar = tipped && $('strip').querySelector(`[data-rw="bar-${tipped}"]`), p = tipped && (picked?.from === tipped ? picked : shown.pauses.find((x) => x.from === tipped)), t = $('tip');
  t.hidden = !bar || !p; if (t.hidden) return;
  t.textContent = describe(p); bar.setAttribute('aria-label', 'Pause of ' + t.textContent); const room = $('strip').offsetWidth - t.offsetWidth; t.style.left = Math.max(0, Math.min(room, bar.offsetLeft + (bar.offsetWidth - t.offsetWidth) / 2)) + 'px';
}

function tick() {
  if (!shown) return;
  // first the sound, also when the browser said nothing about it: a pick without it goes before a new reading is decided on, so a
  // hidden tab does not read the chain for a pick that is gone. A reading lost meanwhile is dealt with on the next second.
  if (picked && sound.ctx.state !== 'running') return paused();
  // one new reading at a time: another one only when it has come back, or is lost. A lost one is a failed one: its command goes too.
  if (busy && ago(tried, triedSteady) > STUCK) { run++; asking?.abort(); asking = null; busy = false; fail(`it did not come back in ${STUCK / 60} minutes.`); }
  if (ago(at, atSteady) > FRESH && ago(tried, triedSteady) > (busy ? STUCK : 60) && (picked || !document.hidden) && !(picked && Math.abs(until(picked.from)) < 45)) load(true);
  if (picked && until(picked.to) <= 0 && alarm.state === 'missed') return drop();
  for (const tr of $('rows').children) { const left = until(Number(tr.dataset.from) + CLEAR); if (left <= 0) return draw(); tr.children[2].textContent = span(left); }
  for (const b of $('strip').querySelectorAll('button')) place(b);
  card(); tip(); who(); showCommand();                               // the version is shown only while the list is fresh, the command only while its first pause is ahead
}

// ---- the sound for one pause
async function pick(from) {
  if (picked?.from === from) return drop();
  if (!shown) return;
  if (failed) return say('The last new reading of the chain failed, so a pause can be picked only when a reading succeeds again.', true);
  const p = shown.pauses.find((x) => x.from === from); if (!p || isOn(p)) return;
  const mine = ++picks, q = asked;
  alarm?.stop(); tune?.cancel(); tune = null; let ok = false;        // the beeps of the pick before go with it
  try { sound ??= new Sound(); ok = await sound.on(); } catch { ok = false; }                              // first of all, while this is still the click
  if (mine !== picks) return;                                                                            // another pick came meanwhile
  if (!ok) { drop(); return say('The browser does not allow the sound. Pick the pause once more, or rely on the script on the node.', true); }
  // the answer may have changed while the browser turned the sound on: another validator, or a new reading of the chain
  if (q !== asked || !shown?.pauses.some((x) => same(x, p)) || isOn(p) || failed) { drop(); return say('The answer changed while the sound was turned on. Pick the pause again.', true); }
  const lost = () => { if (picked) { drop(); say('The browser stopped the sound, so the pause is no longer picked. Pick it again, or rely on the script on the node.', true); } };
  try {
    say(''); picked = { from: p.from, to: p.to }; tune = sound.play('ready'); setWait((ms) => sound.after(ms / 1000));
    sound.ctx.onstatechange = () => { if (picked && sound.ctx.state !== 'running') paused(); };
    // a new reading goes into the answer only while this watch is still on and the answer is the one it was read for
    const me = alarm = new Alarm(picked, { until, readAgain: async (signal) => { const r = shown, s = await readAgain(r, 10, { signal }); if (!s || alarm !== me || !me.alive || r !== shown) return false; let ok; try { ok = follows(r, s); } catch (e) { fail(e.message); return false; } if (ok) Object.assign(r, s); return ok; }, roundNow: (signal) => roundNow(shown, { signal }), play: (n, s) => sound.play(n, s), after: (s) => sound.after(s), time: () => sound.time,
      // told only once the watch has kept what it planned, so that whoever hears of it may turn the sound off at once; and after them it
      // looks again whether this is still the pick
      tell: (state) => { note(state === 'on' ? 'start' : state); if (alarm !== me) return; if (state === 'over') { drop(); say('The pause you picked is over.'); } else card(); } });
    alarm.run().catch(lost); note('picked'); draw();
    for (const mine = ++beats; picked && mine === beats;) { await sound.after(1); if (mine === beats) tick(); }  // a hidden tab gets its seconds from the clock of the sound
  } catch { lost(); }
}
/**
 * The browser stopped the clock of the sound (suspended, interrupted): a tone planned on it would come when the clock goes on again, maybe
 * after the pause is over. So the pick goes with every tone it planned, and the page says so. Nothing tries to start the clock again.
 */
function paused() {
  if (!picked) return;
  drop(true); try { draw(); } catch {}
  say('The browser paused the sound, so the pause is no longer picked. Pick it again, or rely on the script on the node.', true);
}
function drop(quiet) { picks++; tune?.cancel(); tune = null; alarm?.stop(); sound?.off(); picked = alarm = null; beats++; setWait(null); document.title = TITLE; note('dropped'); if (shown && !quiet) draw(); }   // picks: a pick still on its way does not come back
const note = (what) => document.dispatchEvent(new CustomEvent('monwin', { detail: { what, pause: picked, at: now() } }));                  // for tests, and for whoever wants to build on it

// ---- asking the chain
/**
 * Nothing of an answer stays once it is not shown: not the command, not the countdown, not the pick and its sound. As in fail(), the
 * plain steps that cannot fail come first, and the pick goes without drawing the page: a drawing that breaks leaves nothing behind.
 */
function clear() {
  $('out').hidden = $('copy').hidden = true; $('code').textContent = NOTHING; uncopied(); clearInterval(timer); shown = null;
  asking?.abort(); asking = null; if (picked) drop(true);
}
/**
 * A new reading failed or was lost: whatever the last reading did not confirm goes, the pick, its sound and the command, first by plain
 * steps that cannot fail, and only then is the page drawn again.
 */
function fail(why) {
  failed = why; $('copy').hidden = true; $('code').textContent = FAILED; uncopied(); if (picked) drop(true);
  try { draw(); } catch {}
  say(`The last new reading of the chain failed: ${why} The command and the sound are off until a reading succeeds.`, true);
}
/** "Copied" speaks of the text that was copied: a new command puts "Copy" back. */
function uncopied() { clearTimeout(copied); $('copy').textContent = 'Copy'; }
/**
 * The form no longer asks what the page shows or reads: another ID or network typed or chosen, not asked yet, or a field that the browser
 * does not accept (always: true). Nothing of that answer stays, and a reading on its way is not written. The field counts as it is typed:
 * "109 " is not 109, and the browser would not send it.
 */
function forget(always) {
  if (!asked || (always !== true && $('id').value === String(asked.id) && $('net').value === asked.net)) return;
  run++; clear(); asked = null; busy = false; $('go').disabled = false; say('');
}

async function load(again) {                                          // again: the same question, only to keep the times right
  const mine = ++run, q = asked; tried = now(); triedSteady = steady(); busy = again;
  if (!again) { clear(); $('go').disabled = true; book = null; }
  asking?.abort(); const ask = asking = new AbortController();      // one reading at a time: a newer one calls off the one before it
  // Three minutes for the whole reading, the file of names too, the first reading as well, on two clocks: one that does not jump, and
  // that of this computer, which also counts a sleep. Then the reading is called off, and an answer that comes later is not written.
  const t0 = performance.now(), until = Date.now() + STUCK * 1000, late = () => performance.now() - t0 > STUCK * 1000 || Date.now() > until;
  const limit = setTimeout(() => ask.abort(), STUCK * 1000), file = readList(q.net, ask.signal);
  try {
    const r = await findPauses(q.net, q.id, (t) => { if (!again && mine === run) say(t + '…'); }, { signal: ask.signal, until }), names = await file;
    if (mine !== run || q !== asked) return;                         // a newer load has begun
    if (late() || ask.signal.aborted) throw new Error('late');
    if (r.inSet && !dated(r)) throw new Error('The times of the blocks from the RPC cannot be dates. MONwin gives no pauses from them.');
    // only a reading that saw the chain later than the answer on the page, at a newest block no lower, and agrees with it is written
    // (see follows in chain.js): one that began before a watch read the chain again, or from servers further behind, is not, whatever it
    // says, also that the validator is not in the set; one that contradicts the answer fails
    if (again && shown && !follows(shown, r)) return;
    book = names ?? book;
    if (!r.inSet) { clear(); return say(absent(q, r.epoch)); }
    // a new reading of the chain that no longer holds the picked pause, both ends as they were: the sound for it goes off
    if (again && picked && r.round < picked.to && !r.pauses.some((x) => same(x, picked))) { drop(); say('A new reading of the chain moved the pause you picked, so its sound is off. Pick it again.', true); }
    const was = failed; shown = r; at = now(); atSteady = steady(); failed = false; if (!again || was) say(''); $('out').hidden = false; draw(); tip();
    if (!again) { timer = setInterval(tick, 1000); history.replaceState(null, '', `#net=${q.net}&id=${q.id}&min=${$('min').value}`); }   // after the #, so the web server does not see it
  } catch (err) {
    if (mine !== run) return;
    const slow = late() || ask.signal.aborted;                        // only its own three minutes call this reading off here
    if (!again) return say(slow ? 'The public RPC took too long to answer. Try again in a few minutes.' : err.message, true);
    fail(slow ? `it did not come back in ${STUCK / 60} minutes.` : err.message);     // whatever went wrong, nothing stays that it did not confirm
  } finally { clearTimeout(limit); if (asking === ask) asking = null; if (mine === run) { $('go').disabled = false; busy = false; } }
}

// ---- hands
const idOf = (e) => Number(e.target.closest?.('[data-rw]')?.dataset.rw.split('-')[1]) || null;
const ID = /^[1-9][0-9]{0,8}$/;                                       // a validator ID: a whole number from 1, small enough to be exact
$('form').addEventListener('submit', (e) => {
  e.preventDefault(); const id = String($('id').value).trim();
  if (!ID.test(id)) { clear(); asked = null; return say('A validator ID is a whole number, for example 109.', true); }
  asked = { net: $('net').value, id: Number(id) }; load(false);
});
for (const [what, type] of [['id', 'input'], ['net', 'change']]) $(what).addEventListener(type, forget);
$('id').addEventListener('invalid', () => forget(true));
$('min').addEventListener('change', () => { longest = false; history.replaceState(null, '', location.hash.replace(/min=\d+/, 'min=' + $('min').value)); draw(); });
$('longest').addEventListener('click', () => { longest = !longest; draw(); });
$('strip').addEventListener('click', (e) => { const from = idOf(e); if (from) pick(from); });
$('rows').addEventListener('click', (e) => { const from = Number(e.target.closest('tr')?.dataset.from); if (from) pick(from); });
for (const [type, show] of [['pointerover', true], ['focusin', true], ['pointerout', false], ['focusout', false]]) $('strip').addEventListener(type, (e) => { tipped = show ? idOf(e) : null; tip(); });
$('off').addEventListener('click', () => drop());
document.addEventListener('visibilitychange', tick);
$('copy').addEventListener('click', async () => {
  const before = $('code').textContent; showCommand(); const text = $('code').textContent;     // counted again: a pause may have begun since the last second
  if ($('copy').hidden) return;
  if (text !== before) { $('copy').textContent = 'The command changed. Copy it again'; clearTimeout(copied); copied = setTimeout(() => ($('copy').textContent = 'Copy'), 4000); return; }
  try { await navigator.clipboard.writeText(text); $('copy').textContent = $('code').textContent === text ? 'Copied' : 'The command changed meanwhile. Copy it again'; }
  catch { $('copy').textContent = 'The browser does not let the page copy: select the text and copy it by hand'; }
  clearTimeout(copied); copied = setTimeout(() => ($('copy').textContent = 'Copy'), 4000);
});
if (CODE_URL) { const a = $('source').querySelector('a'); a.href = CODE_URL; a.textContent = CODE_URL.replace('https://', ''); $('source').hidden = false; }
const q = new URLSearchParams(location.hash.slice(1));
if (q.get('net') in { mainnet: 1, testnet: 1 }) $('net').value = q.get('net');
if ([...$('min').options].some((o) => o.value === q.get('min'))) $('min').value = q.get('min');
if (ID.test(q.get('id') || '')) { $('id').value = q.get('id'); $('form').requestSubmit(); }
