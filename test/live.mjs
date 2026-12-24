// node test/live.mjs ID mainnet|testnet      Does MONwin give pauses now, from the real RPC? Every other test here does without the network, so none of them
// notices when a server changes its answers. .github/workflows/live.yml runs this once a day. It ends with 1 when all its tries have failed.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Chain, NETWORKS, findPauses } from '../chain.js';
const [ID, NET] = process.argv.slice(2), TRIES = 4, MINUTES = 5, SITE = 'https://zim.one';
// a reading may take LONG seconds, as on the page (STUCK in page.js)
const LONG = 180, read = (id) => findPauses(NET, id, undefined, { until: Date.now() + LONG * 1000 });

/** whether a browser may ask this server for a page of SITE: it first asks for leave to send JSON, then it sends the question, and both answers have to name the site */
async function letsIn(url) {
  const ask = (method, headers, body) => fetch(url, { method, redirect: 'error', headers: { Origin: SITE, ...headers }, body, signal: AbortSignal.timeout(15000) });
  const named = (r) => r.ok && ['*', SITE].includes(r.headers.get('access-control-allow-origin'));
  try {
    const leave = await ask('OPTIONS', { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' });
    const answer = await ask('POST', { 'Content-Type': 'application/json' }, '{"jsonrpc":"2.0","id":0,"method":"eth_chainId","params":[]}');
    return named(leave) && /(^|,) *(content-type|\*) *(,|$)/i.test(leave.headers.get('access-control-allow-headers') ?? '') && named(answer);
  } catch { return false; }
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
  console.log(py.stdout); let open = 0;
  for (const url of NETWORKS[NET].rpc) if (await letsIn(url)) open++; else console.log(`::warning::${new URL(url).host} does not let in a page of another site, or does not answer.`);
  if (open < 2) throw new Error(`a page of another site can ask ${open} of the ${NETWORKS[NET].rpc.length} servers, and it needs two`);
  console.log(`${open} of the ${NETWORKS[NET].rpc.length} servers let in a page of another site.`);
}
for (let n = 1; ; n++) {
  try { await look(); break; } catch (e) { console.log(`Try ${n} of ${TRIES}: ${e.message}`); if (n === TRIES) { console.log(`::error::MONwin failed all ${TRIES} tries in ${NET}. The last one: ${e.message}`); process.exit(1); } }
  await new Promise((r) => setTimeout(r, MINUTES * 60000));
}
