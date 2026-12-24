// The page itself. The calculation is in schedule.js, the reading of the chain in chain.js.
import { findPauses, bounds, NEED, TAKES, CLEAR } from './chain.js';
const CODE_URL = 'https://github.com/zimone91/monwin';                // the repository on GitHub
const AHEAD = 3 * 3600, ROWS = 12, OLD = 1800;                       // seconds on the strip, rows in the table, seconds that a version is worth showing
const STUCK = 180;                                                    // seconds after which a reading that has not come back counts as lost
// the document this page was loaded into: in a browser it never changes, and in the tests a page of an earlier test writes only into its own
const doc = document, $ = (id) => doc.getElementById('rw-' + id), two = (n) => String(n).padStart(2, '0'), make = (tag, set = {}) => Object.assign(doc.createElement(tag), set);
const NOTHING = $('code').textContent;

// ---- what the page knows: asked is the question, shown the answer. The chain is read only when somebody presses Show pauses: an
// address with an ID after the # only fills the form in. Nothing reads it again in the background.
let asked = null, shown = null, at = 0, run = 0, timer = 0, longest = false;      // run counts the readings: only the last one counts
let atSteady = 0;                                                     // at on the clock that does not jump, see ago()
let lateHeld = -Infinity, earlyHeld = -Infinity, agoHeld = 0;      // the highest bounds and age counted for the answer shown: none goes back
let drawn = '';                                                       // what the last drawing holds, see shape()
let tipped = null;                                                    // the pause whose bar has the pointer or the focus
let book = null;                                                      // names and versions of all validators, written by validators.py
const aged = new Map();                                               // the greatest age that a list of names has had, by network and stamp: a file that does not come forgets nothing
const DRIFT = 300;                                                    // seconds: a list ahead of the clock by less still counts; two clocks further apart show no version
let copied = 0;                                                       // the timer that puts "Copy" back on the button
let asking = null;                                                    // the AbortController of the reading on its way, to call it off
// seconds: a time of the day is drawn only from 2017 to 2100, else the answer is no date (as in chain.js)
const dated = (r) => [r.tipTime, r.tipTime + (r.knownUntil - r.tip) * r.pace].every((t) => Number.isFinite(t) && t > 1.5e9 && t < 4.1e9);

const now = () => Date.now() / 1000, steady = () => performance.now() / 1000;      // the clock of this computer, and one that does not jump
// seconds since a moment taken on both clocks: the larger of the two, so that neither a clock set back nor a sleep of the computer makes
// the time since look shorter, and a pause that is over look ahead. Both at once can: a sleep during which the clock is set back. A clock
// set forward makes it look longer: pauses look begun earlier.
const ago = (cal, mono) => Math.max(now() - cal, steady() - mono);
// The two bounds of the newest round, now (bounds in chain.js). early: from the highest block that any server told in this reading, with the
// fewest rounds it can have; pauses leave the command and the list by it, and a pause on ends by it. late: the newest block both servers gave by its
// number, counted on from the moment the later of the two had told it; the countdown to a start goes by it. The early one counts by the
// shortest length of a round that the times of the blocks allow and the late one by the longest, so a chain that keeps the pace of those
// blocks stays between them. One that has slowed down since, before the reading or after it, can fall behind both. One that has sped up
// can get ahead of both, and so can one that had rounds without a block just before the reading. The page keeps the highest late bound it
// has counted for this answer (lateHeld), and the highest early bound (earlyHeld): a clock set back, after one set forward, takes back
// neither a start that has come nor a pause that has gone. roundE() and roundL() give them now.
const both = () => bounds(shown.told, shown.pair, shown.tip, shown.latest, shown.pace, { at: now(), mono: performance.now() }, shown.fast, shown.slow);
const roundE = () => (earlyHeld = Math.max(earlyHeld, both().early)), roundL = () => (lateHeld = Math.max(lateHeld, both().late));
// seconds until each bound reaches round, each by its own length of a round: the early one by the shortest, the late one by the longest
const byE = (round) => (round - roundE()) * shown.fast, byL = (round) => (round - roundL()) * shown.slow;
const day = (round) => shown.tipTime + (round - shown.tip) * shown.pace;     // time of the day, by the blocks, from the newest one both servers had
const lasts = (p) => (p.to - p.from - CLEAR) * shown.pace;          // from the start shown, the first round + CLEAR, to the next own round
const span = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return h ? `${h} h ${two(m)} min` : m ? `${m} min ${two(s % 60)} s` : `${s} s`; };
const utc = (t) => new Date(t * 1000).toISOString().slice(11, 16), local = (t) => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const say = (text, bad) => { $('state').textContent = text; $('state').className = bad ? 'rw-state rw-bad' : 'rw-state'; };
const gone = (p) => byE(p.to) <= 0;                                  // over, even for the fastest server
const isOn = (p) => byL(p.from + CLEAR) <= 0;                        // on by the forecast: the late bound is past its start
const maybe = (p) => !isOn(p) && byE(p.from + CLEAR) <= 0;           // may have begun: the early bound is past its start, the late one not
const describe = (p) => `${span(lasts(p))}, ${isOn(p) ? `on now by the forecast, ends in about ${span(byE(p.to))}` : maybe(p) ? `may have begun, by the forecast it begins in ${span(byL(p.from + CLEAR))}` : `starts in about ${span(byL(p.from + CLEAR))}, at about ${utc(day(p.from + CLEAR))} UTC`}`;

/**
 * The pauses to show. on: the one that runs now, if it is long enough. rows: those ahead, and caption says what they are:
 * the ones of the chosen length in the order of time, or the longest, or three of them if there is none of that length (none: true).
 * fit: the pauses ahead of the chosen length in the order of time, whatever the rows are: the command takes them.
 */
function view() {
  // a pair with no round after the start shown is no pause, whatever the length chosen: it goes before the rows are chosen
  const left = shown.pauses.filter((p) => p.to > p.from + CLEAR && !gone(p)), ahead = left.filter((p) => !isOn(p)), size = `${$('min').value / 60} minutes or longer`, end = `until ${utc(day(shown.knownUntil))} UTC`;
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
// an entry only in the forms that validators.py writes, [name] or [name, does it run the expected version], a string and a boolean;
// any other form is no entry
const entry = (id) => { const e = book?.validators?.[id]; return Array.isArray(e) && e.length <= 2 && typeof e[0] === 'string' && (e.length < 2 || typeof e[1] === 'boolean') ? e : []; };

// ---- drawing
function who() {                                                      // a name is text from a stranger: textContent, nothing else
  const [name, current] = entry(shown.id), share = shown.share * 100, stake = new Intl.NumberFormat('en', { notation: 'compact', maximumSignificantDigits: 3 }).format(shown.stake);
  // by the blocks and by this computer, whichever says older: a stuck chain or a wrong clock alone does not make a list look new, and a
  // new reading of the same block does not make it younger than it was. By the blocks is the time of the newest one read and the time since the
  // reading (see ago), so a clock set back after it does not make the list younger: the two then are as far apart as the clock moved.
  // Where they are DRIFT apart, neither is believed.
  // the time of the list a number and the version a string, as validators.py writes them, else no version is shown
  const listAt = typeof book?.at === 'number' ? book.at : NaN, version = typeof book?.expected === 'string' ? book.expected : '';
  const byBlocks = shown.tipTime + ago(shown.seenAt, shown.seen / 1000), sure = Math.abs(byBlocks - now()) < DRIFT, key = Number.isFinite(listAt) && `${shown.net} ${listAt}`;
  let age = Math.max(byBlocks, now()) - listAt;
  if (key) { age = Math.max(age, aged.get(key) ?? -Infinity); aged.set(key, age); }
  $('name').textContent = name || `Validator ${shown.id}`;
  $('facts').textContent = `${name ? `Validator ${shown.id}. ` : ''}Stake ${stake} MON, ${share < 0.01 ? 'under 0.01' : share.toFixed(2)} % of the total. Commission ${Number((shown.commission * 100).toFixed(2))} %.`
    + (typeof current === 'boolean' && version && sure && age > -DRIFT && age < OLD ? ` ${current ? 'Runs' : 'Not on'} ${version}, the version the Foundation expects (seen at ${utc(listAt)} UTC).` : '');
}

function absent({ net, id }, epoch) {                                   // the signs around the name keep one written from right to left in its place
  // Never advice to restart: the number may be mistyped, and the set from the RPC may be wrong.
  const [name] = entry(id), who = `Validator ${id}${name ? ` (\u2068${name}\u2069)` : ''}`;      // a list without it proves nothing: it may be incomplete
  return `${who} is not in the active set of ${net} that the public RPC gave for epoch ${epoch}, so this page has no pauses for it. Check the number and the network.`;
}

// The card forecasts, and says no word of when to restart: that is for wait-for-pause.sh, which goes by the round in the log of the node. The
// times of the day are those of from + CLEAR, the round at which the countdown ends, on the card as in the table and on a bar
function card(list) {
  const p = list.on ?? list.rows[0], set = (what, clock, when) => { $('what').textContent = what; $('clock').textContent = clock; $('when').textContent = when; };
  if (!p) return set('No pause is left in the known schedule', 'Come back later', 'The schedule of the next epoch appears about 25 minutes before it starts.');
  if (list.on) return set('By the forecast a pause is on. It ends in about', span(byE(p.to)), `wait-for-pause.sh takes no pause that has begun. ${list.none ? `There is no other of ${list.size} until ${utc(day(shown.knownUntil))} UTC.` : `The next one starts at about ${utc(day(list.rows[0].from + CLEAR))} UTC.`}`);
  // the length is that of the table, of the bar and of the command line. u: what the reading itself leaves open about the start, the gap of
  // the two bounds, in whole seconds, rounded down. A chain that changes its pace, a sleep or a clock that is set can add to it: "or more"
  const start = p.from + CLEAR, left = byL(start), u = Math.floor(left - byE(start)), length = span(lasts(p)), doubt = u < 1 ? '' : `The start is uncertain by ${span(u)} or more.`;
  if (maybe(p)) return set(`The pause of ${length} may have begun. By the forecast it begins in`, span(left), `${doubt} This pause is not in the command.`.trim());
  const which = longest ? `The longest pause, ${length},` : list.none ? `No pause of ${list.size} is left in the known schedule. The longest, ${length},` : `The next pause of ${length}`;
  set(`${which} starts in about`, span(left), `at about ${utc(day(start))} UTC, ${local(day(start))} your time${doubt && `. ${doubt}`}`);
}

const pos = (seconds) => Math.min(100, Math.max(0, (seconds / AHEAD) * 100));                         // place on the strip, per cent
// a bar from the start shown (first round + CLEAR), by the late bound, as long as its label says; that of a pause on ends where the card says.
// The hatched part begins at the end of the known schedule, by the late bound too, so a bar ends there at the latest. Only its least width can take
// one further: bars stand above the hatching, which takes no pointer (page.css), so that its tip shows too
const place = (b) => { const p = b.pause, left = byL(p.from + CLEAR), a = pos(left), z = pos(isOn(p) ? byE(p.to) : left + lasts(p)); b.style.left = a + '%'; b.style.width = z - a + '%'; return b; };
// the pauses on the strip: the one on and the rows, those that start within AHEAD
const barsOf = (v) => [v.on, ...v.rows].filter(Boolean).filter((p) => byL(p.from + CLEAR) < AHEAD).sort((a, b) => a.from - b.from);
// what a drawing of the view v holds: the pause on, the rows with their states, the bars, the caption, the hatching. A second that changes it
// draws everything again (tick)
const shape = (v) => JSON.stringify([v.on?.from ?? null, v.rows.slice(0, ROWS).map((p) => [p.from, maybe(p)]), barsOf(v).map((p) => p.from), v.caption, pos(byL(shown.knownUntil)) < 100]);
/**
 * The answer drawn whole, or nothing of it: when a part cannot be drawn, the answer goes, with a word that says so, and no part of it
 * stays beside a part of another one. True when it was drawn.
 */
function whole(f) {
  try { f(); return true; }
  catch (e) { console.error(e); forget(true); say('MONwin could not draw this answer, so it shows none of it. Press Show pauses to read the chain again.', true); return false; }
}
function draw() { return !!shown && whole(() => paint(view())); }
function paint(v) {
  const { on, rows, fit, caption } = v, list = rows.slice(0, ROWS), held = doc.activeElement?.dataset?.rw, end = pos(byL(shown.knownUntil)), bars = barsOf(v);
  drawn = shape(v);
  $('strip').replaceChildren(...bars.map((p) => {                      // a bar is no button: it shows a pause and its tip, nothing more
    const b = make('span', { className: 'rw-bar', tabIndex: 0 }); b.dataset.rw = 'bar-' + p.from; b.setAttribute('role', 'img'); b.setAttribute('aria-label', 'Pause of ' + describe(p));
    b.pause = p; return place(b);
  }));
  if (end < 100) { const u = make('u'); u.style.left = end + '%'; $('strip').append(u); }                 // hatched: not known yet
  $('caption').textContent = caption;
  $('rows').replaceChildren(...list.map((p) => {
    const at = day(p.from + CLEAR), tr = make('tr'), cells = [utc(at), local(at), maybe(p) ? 'may have begun' : span(byL(p.from + CLEAR)), span(lasts(p)), `${p.from}-${p.to}`].map((x) => make('td', { textContent: x }));
    tr.dataset.from = p.from; tr.dataset.may = maybe(p) ? '1' : ''; tr.append(...cells); return tr;
  }));
  if (held) doc.querySelector(`.rw [data-rw="${held}"]`)?.focus({ preventScroll: true });
  $('longest').setAttribute('aria-pressed', longest);
  who();
  // the share is that of the running epoch, or of the next one for a validator that joins the set there: more than 0 for any validator
  // in the set, which is the only one that gets this far
  const share = `one round in ${Math.round(1 / shown.share)} is yours, on average one every ${span(shown.pace / shown.share)}`;
  $('known').textContent = `Epoch ${shown.epoch}${shown.shareEpoch === shown.epoch ? `: ${share}` : `. From epoch ${shown.shareEpoch}, ${share.replace('is yours', 'will be yours')}`}. The schedule is known until about ${utc(day(shown.knownUntil))} UTC.${end < 100 ? ' The hatched part is not known yet.' : ''}`;
  fresh(); showCommand(fit); card(v); tip();                         // one view() for the whole drawing; a tip of a bar that is gone goes
}
/** How old the answer is, counted again every second: the page does not read the chain again by itself. */
function fresh() { $('fresh').textContent = `Calculated at ${utc(at)} UTC, ${span(agoHeld = Math.max(agoHeld, ago(at, atSteady)))} ago. The page does not read the chain again by itself: press Show pauses for a new reading.`; }

/**
 * The command for the node, counted anew every second and before Copy, not only when the page is drawn: only pauses whose first round is
 * still ahead by the forecast, as wait-for-pause.sh takes them, in the order of time, of the chosen length (fit is) and of TAKES rounds or
 * more, which the script needs with NEED (a slow chain makes shorter ones long enough in seconds), the first ROWS of them. Never one of
 * the longest shown for want of others. One line holds all that the script gets, and the script runs the restart itself. PAUSES and RUN
 * stand inside the quotes, and the name of the script has quotes of its own: then neither a start or end lost in copying nor a line break
 * restarts anything without the check of the script.
 */
function command(fit = view().fit) {
  const size = `${$('min').value / 60} minutes`, ahead = (p) => byE(p.from) > 0, takes = (p) => p.to - p.from >= TAKES;     // ahead even of the fastest server
  const code = fit.filter((p) => takes(p) && ahead(p)).slice(0, ROWS);
  // the first line says for which network and validator the list is, as the answer says: a list of another one has rounds of its own
  const text = code.length ? `# ${shown.net}, validator ${shown.id}\nbash 'wait-for-pause.sh' NEED=${NEED} "PAUSES=${code.map((p) => `${p.from}-${p.to}`).join(' ')}" "RUN=systemctl restart monad-bft monad-execution monad-rpc"`
    : fit.length ? `No pause of ${size} or longer has both the ${TAKES} rounds that wait-for-pause.sh needs with NEED=${NEED} and a first round still ahead by the forecast, so there is no command.` : `No pause of ${size} or longer to wait for.`;
  return { text, any: code.length > 0 };
}
function showCommand(fit) { const { text, any } = command(fit); if ($('code').textContent !== text) { $('code').textContent = text; uncopied(); } $('copy').hidden = !any; }

function tip() {                                                      // counted at the moment it is shown, and while it stays
  const bar = tipped && $('strip').querySelector(`[data-rw="bar-${tipped}"]`), p = tipped && shown.pauses.find((x) => x.from === tipped), t = $('tip');
  t.hidden = !bar || !p; if (t.hidden) return;
  t.textContent = describe(p); bar.setAttribute('aria-label', 'Pause of ' + t.textContent); const room = $('strip').offsetWidth - t.offsetWidth; t.style.left = Math.max(0, Math.min(room, bar.offsetLeft + (bar.offsetWidth - t.offsetWidth) / 2)) + 'px';
}

function tick() {
  if (!shown) return;
  if (!asks(shown)) return forget(true);                            // a field changed without an event: the answer goes, as at an edit
  whole(() => {
    const v = view();
    if (shape(v) !== drawn) return paint(v);                        // a pause began, may have begun or is over, a new one came within reach: all again
    for (const tr of $('rows').children) if (tr.dataset.may !== '1') tr.children[2].textContent = span(byL(Number(tr.dataset.from) + CLEAR));
    for (const b of $('strip').querySelectorAll('[data-rw]')) { place(b); b.setAttribute('aria-label', 'Pause of ' + describe(b.pause)); }
    const u = $('strip').querySelector('u'); if (u) u.style.left = pos(byL(shown.knownUntil)) + '%';
    card(v); tip(); who(); fresh(); showCommand(v.fit);           // the version only while the list is fresh, the command only while its first pause is ahead
  });
}

// ---- asking the chain
/** Nothing of an answer stays once it is not shown: not the command, not the countdown, and a reading on its way is called off. */
function clear() {
  $('out').hidden = $('copy').hidden = true; $('code').textContent = NOTHING; uncopied(); clearInterval(timer); shown = null;
  asking?.abort(); asking = null;
}
/** "Copied" speaks of the text that was copied: a new command puts "Copy" back. */
function uncopied() { clearTimeout(copied); $('copy').textContent = 'Copy'; }
/**
 * Whether the form, as it is now, asks for the answer r ({ net, id }): the fields themselves, so that a value changed without an event
 * counts too, as when a browser fills a page in again after Back. The field counts as it is typed: "109 " is not 109, and the browser
 * would not send it.
 */
const asks = (r) => !!r && $('id').value === String(r.id) && $('net').value === r.net;
/** The address keeps the network and the ID only while the page shows their answer: a change of the form or a refusal takes them out. */
function unhash() { const min = location.hash.match(/min=\d+/); history.replaceState(null, '', min ? `#${min[0]}` : location.pathname + location.search); }
/**
 * The form no longer asks what the page shows or reads: another ID or network typed or chosen, not asked yet, a field changed without
 * an event, or a field that the browser does not accept (always: true). Nothing of that answer stays, a reading on its way is not
 * written, and the address loses the network and the ID.
 */
function forget(always) {
  if (asked && always !== true && asks(asked)) return;
  drop(); unhash();
}
/** The answer, or the reading on its way, goes: nothing of it stays, and a reading on its way is not written. The address stays. */
function drop() { if (asked) { run++; clear(); asked = null; $('go').disabled = false; say(''); } }
/**
 * The address after the # fills the form in, when the page opens and when only that part of it changes in the same tab, as another
 * bookmark, or Back between two such addresses, does: the length if the list has it. An address with a valid ID asks a question, and
 * sets the ID and the network, mainnet if it names none of the list, as when the page first opens: the form never mixes two questions.
 * Returns that question, { net, id }, or null. The chain is read only when Show pauses is pressed.
 */
function fromHash() {
  const q = new URLSearchParams(location.hash.slice(1)), min = q.get('min') ?? '', id = q.get('id') ?? '';
  const listed = (field, value) => [...$(field).options].some((o) => o.value === value);
  if (listed('min', min) && $('min').value !== min) { $('min').value = min; longest = false; }
  if (!ID.test(id)) return null;
  const net = listed('net', q.get('net') ?? '') ? q.get('net') : 'mainnet';
  $('net').value = net; $('id').value = id; return { net, id };
}

async function load() {                                               // Show pauses: a new reading takes the old answer away at once
  const mine = ++run, q = asked;
  clear(); $('go').disabled = true; book = null;
  const ask = asking = new AbortController();                        // one reading at a time: a newer one calls off the one before it (clear)
  // Three minutes for the whole reading, the file of names too, on two clocks: one that does not jump, and that of this computer, which
  // also counts a sleep. Then the reading is called off, and an answer that comes later is not written.
  const t0 = performance.now(), until = Date.now() + STUCK * 1000, late = () => performance.now() - t0 > STUCK * 1000 || Date.now() > until;
  const limit = setTimeout(() => ask.abort(), STUCK * 1000), file = readList(q.net, ask.signal);
  try {
    const r = await findPauses(q.net, q.id, (t) => { if (mine === run) say(t + '…'); }, { signal: ask.signal, until }), names = await file;
    if (mine !== run || q !== asked) return;                         // a newer load has begun
    if (!asks(q)) return forget(true);                               // a field changed without an event while it read: not shown
    if (late() || ask.signal.aborted) throw new Error('late');
    if (r.inSet && !dated(r)) throw new Error('The times of the blocks from the RPC cannot be dates. MONwin gives no pauses from them.');
    book = names;                                                    // null since this reading began, as long as no file came
    if (!r.inSet) { clear(); unhash(); return say(absent(q, r.epoch)); }
    shown = r; at = now(); atSteady = steady(); lateHeld = earlyHeld = -Infinity; agoHeld = 0; say('');
    if (!draw()) return;                                             // shown only once it is drawn whole (see whole)
    $('out').hidden = false; tip();
    timer = setInterval(tick, 1000); history.replaceState(null, '', `#net=${q.net}&id=${q.id}&min=${$('min').value}`);   // after the #, so the web server does not see it
  } catch (err) {
    if (mine !== run) return;
    const slow = late() || ask.signal.aborted;                        // only its own three minutes call this reading off here
    say(slow ? 'The public RPC took too long to answer. Try again in a few minutes.' : err.message, true); unhash();
  } finally {
    // however the reading ends, what it still has on its way ends with it: the other server, the file of names. Its own controller only:
    // a newer reading has one of its own
    clearTimeout(limit); ask.abort(); if (asking === ask) asking = null; if (mine === run) $('go').disabled = false;
  }
}

// ---- hands
const idOf = (e) => Number(e.target.closest?.('[data-rw]')?.dataset.rw.split('-')[1]) || null;
const ID = /^[1-9][0-9]{0,8}$/;                                       // a validator ID: a whole number from 1, small enough to be exact
$('form').addEventListener('submit', (e) => {
  e.preventDefault(); const id = String($('id').value).trim();
  if (!ID.test(id)) { clear(); asked = null; unhash(); return say('A validator ID is a whole number, for example 109.', true); }
  asked = { net: $('net').value, id: Number(id) }; load();
});
for (const [what, type] of [['id', 'input'], ['net', 'change']]) $(what).addEventListener(type, forget);
$('id').addEventListener('invalid', () => forget(true));
$('min').addEventListener('change', () => { longest = false; history.replaceState(null, '', location.hash.replace(/min=\d+/, 'min=' + $('min').value)); draw(); });
$('longest').addEventListener('click', () => { longest = !longest; draw(); });
for (const [type, show] of [['pointerover', true], ['focusin', true], ['pointerout', false], ['focusout', false]]) $('strip').addEventListener(type, (e) => { tipped = show ? idOf(e) : null; tip(); });
doc.addEventListener('visibilitychange', tick);                       // back in the tab: the countdown and the command at once
// shown again, after Back or from the memory of the browser: the browser may have filled the fields in without an event
globalThis.addEventListener?.('pageshow', () => { if (asked && !asks(asked)) forget(true); });
// another address after the # in the same tab: the form follows it, and an answer that it does not name goes, as after a change of the
// form, but the address stays: it is the question now. replaceState sends no hashchange, so what the page writes there comes not back
globalThis.addEventListener?.('hashchange', () => {
  const q = fromHash();
  if (asked && !(q && q.net === asked.net && q.id === String(asked.id))) drop(); else draw();
});
$('copy').addEventListener('click', async () => {
  if (!shown || !asks(shown)) return forget(true);                  // only the answer that the form, as it is now, asks for
  const before = $('code').textContent; showCommand(); const text = $('code').textContent;     // counted again: a pause may have begun since the last second
  if ($('copy').hidden) return;
  if (text !== before) { $('copy').textContent = 'The command changed. Copy it again'; clearTimeout(copied); copied = setTimeout(() => ($('copy').textContent = 'Copy'), 4000); return; }
  try { await navigator.clipboard.writeText(text); $('copy').textContent = $('code').textContent === text ? 'Copied' : 'The command changed meanwhile. Copy it again'; }
  catch { $('copy').textContent = 'The browser does not let the page copy: select the text and copy it by hand'; }
  clearTimeout(copied); copied = setTimeout(() => ($('copy').textContent = 'Copy'), 4000);
});
if (CODE_URL) { const a = $('source').querySelector('a'); a.href = CODE_URL; a.textContent = CODE_URL.replace('https://', ''); $('source').hidden = false; }
fromHash();                                                           // the form only: the page reads when Show pauses is pressed
