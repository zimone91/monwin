// Just enough of a browser for page.js to run under node --test: the elements of index.html, a clock that can jump, a pretend RPC.
// No packages: the elements are plain objects with the few properties and methods that page.js uses.
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

class Element {
  constructor(tag, id = '') {
    Object.assign(this, { tagName: tag.toUpperCase(), id, children: [], parent: null, own: '', className: '', hidden: false, disabled: false, value: '', type: '' });
    Object.assign(this, { dataset: new Proxy({}, { set: (o, k, v) => { o[k] = String(v); return true; } }), style: {}, attributes: {}, listeners: {}, options: [], offsetWidth: 600, offsetLeft: 0 });
  }
  get textContent() { return this.children.length ? this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('') : this.own; }
  set textContent(v) { this.children = []; this.own = String(v); }
  append(...nodes) { for (const n of nodes) { if (typeof n === 'object') n.parent = this; this.children.push(n); } }
  replaceChildren(...nodes) { this.children = []; this.own = ''; this.append(...nodes); }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  addEventListener(type, f) { (this.listeners[type] ??= []).push(f); }
  dispatch(type, more = {}) { for (const f of this.listeners[type] ?? []) f({ target: this, preventDefault() {}, ...more }); }
  requestSubmit() { this.dispatch('submit'); }
  focus() {}
  matches(sel) {
    const m = sel.match(/^\[data-rw(?:="([^"]*)")?\]$/);
    return m ? this.dataset.rw !== undefined && (m[1] === undefined || this.dataset.rw === m[1]) : this.tagName === sel.toUpperCase();
  }
  closest(sel) { for (let e = this; e; e = e.parent) if (e.matches?.(sel)) return e; return null; }
  querySelectorAll(sel) { const out = []; const walk = (e) => { for (const c of e.children) if (typeof c === 'object') { if (c.matches(sel)) out.push(c); walk(c); } }; walk(this); return out; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}

// the clock of node itself, before any test moves it
const REAL_NOW = Date.now;
/** Puts back the clocks of node: after each test, so that no test starts from where the one before it left them. */
export const restore = () => { Date.now = REAL_NOW; delete performance.now; };

/**
 * A fresh document with every element of index.html that has an id, and the globals page.js needs. Returns what the tests drive.
 * start: the clock of this computer at the beginning, in seconds. A test takes it from its own chain, so the day of the run does not matter.
 */
export function browser(start = REAL_NOW() / 1000) {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8'), byId = new Map();
  for (const [, tag, id] of html.matchAll(/<(\w+)[^>]*\bid="(rw-[^"]+)"/g)) byId.set(id, new Element(tag, id));
  const opt = (id, values, chosen) => { const e = byId.get(id); e.options = values.map((value) => ({ value })); e.value = chosen; };
  opt('rw-min', ['180', '240', '300', '420', '600'], '240'); opt('rw-net', ['mainnet', 'testnet'], 'mainnet');
  byId.get('rw-code').textContent = html.match(/<pre id="rw-code">([^<]*)<\/pre>/)[1];
  byId.get('rw-source').append(new Element('a'));
  for (const id of ['rw-out', 'rw-tip', 'rw-copy', 'rw-source']) byId.get(id).hidden = true;
  const ticks = [], listeners = {};                                // listeners hear the events of the document at once, as in a browser
  globalThis.document = {
    title: 'MONwin: when to restart a Monad validator', hidden: false, activeElement: null,
    getElementById: (id) => byId.get(id) ?? null, createElement: (tag) => new Element(tag), querySelector: () => null,
    addEventListener: (type, f) => { (listeners[type] ??= []).push(f); }, dispatchEvent: (e) => { for (const f of listeners[e.type] ?? []) f(e); },
  };
  // the address after the # follows replaceState, as in a browser; the window hears pageshow and hashchange
  globalThis.location = { hash: '', pathname: '/', search: '' }; globalThis.history = { replaceState: (s, t, url) => { location.hash = String(url).startsWith('#') ? String(url) : ''; } };
  const shows = [], hashes = []; globalThis.addEventListener = (type, f) => { if (type === 'pageshow') shows.push(f); if (type === 'hashchange') hashes.push(f); };
  globalThis.setInterval = (f) => { ticks.push(f); return ticks.length; }; globalThis.clearInterval = () => {};
  const zero = performance.now(); let skew = 0; Date.now = () => Math.floor((start + skew) * 1000 + performance.now() - zero);   // this page's own clock
  const $ = (id) => byId.get('rw-' + id);
  return {
    $, start,
    jump: (seconds) => { skew += seconds; },                          // the clock of this computer moves on, the chain does not
    // time passes for this computer, the chain stands still: both its clock and the one that does not jump (performance.now) move on, as
    // if the test had waited so long. Timers do not fire sooner for it.
    pass: (seconds) => { const was = performance.now.bind(performance); Object.defineProperty(performance, 'now', { value: () => was() + seconds * 1000, configurable: true, writable: true }); },
    tick: () => ticks.at(-1)?.(),
    show: () => { for (const f of shows) f({ type: 'pageshow', persisted: true }); },     // the page shown again, after Back
    hash: (h) => { location.hash = h; for (const f of hashes) f({ type: 'hashchange' }); },   // another address after the # in the same tab
    async ask(id, net = 'mainnet') {                                 // types the ID, presses the button and waits for the answer
      $('id').value = String(id); $('net').value = net; $('form').requestSubmit();
      for (let i = 0; i < 600 && ($('go').disabled || $('state').textContent.endsWith('…')); i++) await new Promise((r) => setTimeout(r, 50));
    },
  };
}

/** The pretend RPC of test/fakerpc.py for one scenario: { urls, by, since, time(), settip(b), offsets(o), truth(id, a, b), either(id, a, b), hits(i), tags(i), headers(i), times(i), cut(i), stop() }. use(NETWORKS) points a network at it. */
export async function fakeRpc(scenario) {
  const p = spawn('python3', ['-I', fileURLToPath(new URL('./fakerpc.py', import.meta.url)), JSON.stringify(scenario)], { stdio: ['ignore', 'pipe', 'inherit'] });
  const ports = await new Promise((ok, no) => { p.stdout.on('data', (d) => { const m = String(d).match(/ports ([\d ]+)/); if (m) ok(m[1].trim().split(' ').map(Number)); }); p.on('exit', () => no(new Error('fakerpc.py stopped'))); });
  const all = ports.map((x) => `http://127.0.0.1:${x}`), servers = scenario.servers ?? [{ by: 'Foundation' }, { by: 'other' }];
  const urls = all.filter((_, i) => !servers[i].trap), by = servers.filter((s) => !s.trap).map((s) => s.by ?? 'Foundation');
  // the block from which the search for a round begins: 100 rounds before the true round of the first block of the scenario
  const [[b0, ahead]] = [...scenario.offsets].sort((x, y) => x[0] - y[0]), since = scenario.since ?? [b0, b0 + ahead - 100];
  return {
    urls, by, since, stop: () => p.kill(),
    use(NETWORKS, net = 'mainnet') { Object.assign(NETWORKS[net], { rpc: urls, by, since, rate: 1000 }); },
    round: async (b) => (await (await fetch(`${all[0]}/round?b=${b}`)).json()).round,
    time: async () => (await (await fetch(`${all[0]}/time`)).json()).time,
    settip: async (b) => (await (await fetch(`${all[0]}/settip?b=${b}`)).json()).tip,
    offsets: async (o) => (await (await fetch(`${all[0]}/offsets?o=${encodeURIComponent(JSON.stringify(o))}`)).json()).offsets,
    truth: async (id, a, b) => (await (await fetch(`${all[0]}/truth?id=${id}&a=${a}&b=${b}`)).json()).own,
    either: async (id, a, b) => (await (await fetch(`${all[0]}/either?id=${id}&a=${a}&b=${b}`)).json()).own,
    hits: async (i) => (await (await fetch(`${all[i]}/hits`)).json()).hits,
    rejected: async (i) => (await (await fetch(`${all[i]}/hits`)).json()).rejected,
    tags: async (i) => (await (await fetch(`${all[i]}/hits`)).json()).tags,
    headers: async (i) => (await (await fetch(`${all[i]}/hits`)).json()).headers,
    cut: async (i) => (await (await fetch(`${all[i]}/hits`)).json()).cut,
    times: async (i) => (await (await fetch(`${all[i]}/hits`)).json()).times,
  };
}

/** the pauses that the command for the node holds, of the page or of the command line: only out of a whole line as both write it, else null */
export const listOf = (text) => text.match(/^bash 'wait-for-pause\.sh' NEED=160 "PAUSES=(\d+-\d+(?: \d+-\d+)*)" "RUN=systemctl restart monad-bft monad-execution monad-rpc"$/m)?.[1] ?? null;
/** anything of a command, whole or not: where there has to be none */
export const COMMAND = /bash '?wait-for-pause|systemctl|PAUSES/;
/** a chain with the stakes of epoch 2629 of mainnet, 941 blocks into that epoch, nothing wrong with it */
export const PLAIN = { epoch: 2629, tip: 131405940, offsets: [[0, 160090]] };
