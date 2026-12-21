// Writes test/fixtures/border-2646.json: every call that findPauses of chain.js makes at block 132300099 of mainnet, 100 blocks after
// the last block of epoch 2646, while the next epoch was known, as rpc2.monad.xyz answers it: the one public server that still gives
// slotNumber that far back. Headers are cut to the fields the program reads. The newest block ("latest") is answered with block + 30,
// the header that the source gives for it, so that the program reads at that block. It only reads: about fifty calls, a few a second.
//     node test/fixtures/record-border.mjs
import { writeFileSync } from 'node:fs';
import * as chain from '../../chain.js';
const H = 132300099, SOURCE = 'https://rpc2.monad.xyz', calls = new Map(), asked = new Map(), real = globalThis.fetch;
Object.assign(chain.NETWORKS.mainnet, { rpc: ['http://one.test', 'http://two.test'], by: ['one', 'two'], rate: 3 });
// The two pretend servers ask the same questions in the same requests: each request goes to the source once, so the source gets no more
// than the rate of one of them, 3 calls a second. 15 s for an answer.
function source(qs) {
  const key = JSON.stringify(qs.map((q) => [q.id, q.method, q.params]));
  if (!asked.has(key)) asked.set(key, (async () => {
    for (let k = 0; ; k++) {
      const res = await real(SOURCE, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'monwin' }, body: JSON.stringify(qs), signal: AbortSignal.timeout(15000) });
      if (res.ok) return res.json();
      if (k === 5) throw new Error(`${SOURCE}: HTTP ${res.status}`);
      await new Promise((r) => setTimeout(r, 15000));                  // a limit of the server: wait and try again
    }
  })());
  return asked.get(key);
}
globalThis.fetch = async (url, { body }) => {
  const pin = (q) => (q.method === 'eth_getBlockByNumber' && q.params[0] === 'latest' ? { ...q, params: ['0x' + (H + 30).toString(16), q.params[1]] } : q);
  const qs = JSON.parse(body), ask = qs.filter((q) => q.method !== 'eth_blockNumber').map(pin), got = ask.length ? await source(ask) : [];
  return new Response(JSON.stringify(qs.map((q) => {
    let result = q.method === 'eth_blockNumber' ? '0x' + (H + 30).toString(16) : got.find((x) => x.id === q.id)?.result;
    if (q.method === 'eth_getBlockByNumber' && result) result = { number: result.number, timestamp: result.timestamp, slotNumber: result.slotNumber };
    calls.set(JSON.stringify([q.method, q.params]), { method: q.method, params: q.params, result });
    return { jsonrpc: '2.0', id: q.id, result };
  })));
};
const r = await chain.findPauses('mainnet', 109);
const about = `Every call that findPauses of chain.js made at block ${H} of mainnet, 100 blocks after the last block of epoch 2646, as ${SOURCE} answered it on ${new Date().toISOString().slice(0, 10)}. Written by record-border.mjs; headers cut to number, timestamp and slotNumber.`;
writeFileSync(new URL('./border-2646.json', import.meta.url), `{"about": ${JSON.stringify(about)},\n"calls": [\n${[...calls.values()].map((c) => JSON.stringify(c)).join(',\n')}\n]}\n`);
console.log(`round ${r.round} at block ${r.head}, starts ${JSON.stringify(r.starts)}, ${calls.size} calls written`);
