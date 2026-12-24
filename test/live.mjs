// node test/live.mjs ID mainnet|testnet      Does MONwin give pauses now, from the real RPC? Every other test here does without the network, so none of them
// notices when a server changes its answers. .github/workflows/live.yml runs this once a day. It ends with 1 when none of its tries went well.
// The machines of GitHub share their addresses with many others, and the servers of testnet turn most of them away with HTTP 429, too many requests. That says
// nothing about MONwin: when no try failed for another reason, this ends with a warning and no error. So one thing it does not see: servers that turn everybody away.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Chain, NETWORKS, findPauses } from '../chain.js';
const [ID, NET] = process.argv.slice(2), TRIES = 6, MINUTES = 5, SITE = 'https://zim.one', AWAY = /\bHTTP 429\b/;
// a reading may take LONG seconds, as on the page (STUCK in page.js)
const LONG = 180, read = (id) => findPauses(NET, id, undefined, { until: Date.now() + LONG * 1000 });

/** what keeps a browser from asking this server for a page of SITE, or ''. A browser first asks for leave to send JSON, then it sends the question, and both answers have to name the site */
async function bars(url) {
  const ask = async (method, headers, body) => {
    const r = await fetch(url, { method, redirect: 'error', headers: { Origin: SITE, ...headers }, body, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`answers HTTP ${r.status}`); if (!['*', SITE].includes(r.headers.get('access-control-allow-origin'))) throw new Error('does not let in a page of another site'); return r;
  };
  try {
    const leave = await ask('OPTIONS', { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' });
    if (!/(^|,) *(content-type|\*) *(,|$)/i.test(leave.headers.get('access-control-allow-headers') ?? '')) throw new Error('does not let a page of another site send JSON');
    await ask('POST', { 'Content-Type': 'application/json' }, '{"jsonrpc":"2.0","id":0,"method":"eth_chainId","params":[]}'); return '';
  } catch (e) { return `${new URL(url).host}: ${e.message}`; }
}
/** one try: it throws what is wrong */
async function look() {
  let id = Number(ID), r = await read(id);
  if (!r.inSet) {
    // a validator can leave the set, and that is no fault of MONwin: another one then stands in for it, the middle one by its stake
    const { list } = await new Chain(NET).schedule(r.latest, r.nextKnown ? 'snapshot' : 'consensus'); id = [...list].sort((a, b) => (a.stake < b.stake ? -1 : 1))[list.length >> 1].id;
    console.log(`::notice::Validator ${ID} is not in the active set of ${NET} in epoch ${r.epoch}. That is no fault of MONwin. The check goes on with validator ${id}.`); r = await read(id);
  }
  if (!r.pauses?.length) throw new Error(`the page has no pause for validator ${id}`);
  console.log(`The calculation of the page, ${NET}, epoch ${r.epoch}: block ${r.latest} is in round ${r.tip}, ${r.pauses.length} pauses for validator ${id}, by ${r.servers.join(' and ')}.\n`);
  const py = spawnSync('python3', ['pauses.py', String(id), NET], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', timeout: LONG * 1000 });
  if (py.status !== 0) throw new Error(`pauses.py: ${py.error?.message ?? py.stderr.trim().split('\n').at(-1)}`);
  console.log(py.stdout);
  // the page needs two servers. One that turns this machine away may still let others in, so that alone is no reason to fail
  const all = NETWORKS[NET].rpc, barred = (await Promise.all(all.map(bars))).filter(Boolean), broken = barred.filter((x) => !AWAY.test(x));
  for (const x of barred) console.log(`::warning::${x}`);
  if (all.length - broken.length < 2) throw new Error(`a page of another site needs two servers that let it in. ${broken.join('; ')}`);
  console.log(`${all.length - barred.length} of the ${all.length} servers let in a page of another site.`);
}
let fault = '';                                                         // what went wrong last, other than being turned away
for (let n = 1; ; n++) {
  try { await look(); break; } catch (e) { console.log(`Try ${n} of ${TRIES}: ${e.message}`); if (!AWAY.test(e.message)) fault = e.message; }
  if (n === TRIES) {
    if (fault) { console.log(`::error::MONwin did not pass in ${NET} in ${TRIES} tries: ${fault}`); process.exit(1); }
    console.log(`::warning::The servers of ${NET} turned this machine away in all ${TRIES} tries, with HTTP 429. MONwin could not be checked there today, which is no sign of a fault in it.`); break;
  }
  await new Promise((r) => setTimeout(r, MINUTES * 60000));
}
