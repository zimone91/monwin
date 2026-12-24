// node --test        The end of epoch 2646 of mainnet as the public RPC gave it, not as the pretend RPC models it: every call that
// findPauses made at block 132300099, 100 blocks after the last block of the epoch, while the next epoch was known, as rpc2.monad.xyz
// answered it (test/fixtures/border-2646.json, one call a line, written by test/fixtures/record-border.mjs). Both servers give these. The
// two rounds below are not from these answers: rpc2 gave them on 20 December, when its headers still held the rounds of blocks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as chain from '../chain.js';

// at 3 calls a second too, as test/fixtures/record-border.mjs reads: fewer than the calls of one request
for (const rate of [1000, 3]) test(`the end of epoch 2646 as mainnet had it, at ${rate} calls a second: the next epoch begins in round 132466301, as the live check of that day found`, { timeout: 60000 }, async () => {
  const { calls } = JSON.parse(readFileSync(new URL('./fixtures/border-2646.json', import.meta.url)));
  const answer = new Map(calls.map((c) => [JSON.stringify([c.method, c.params]), c.result]));
  Object.assign(chain.NETWORKS.mainnet, { rpc: ['http://one.test', 'http://two.test'], by: ['one', 'two'], rate });
  globalThis.fetch = async (url, { body }) => new Response(JSON.stringify(JSON.parse(body).map((q) => ({ jsonrpc: '2.0', id: q.id, result: answer.get(JSON.stringify([q.method, q.params])) }))));
  const r = await chain.findPauses('mainnet', 109);
  assert.deepEqual(r.starts, [132466301]); assert.deepEqual([r.latest, r.tip], [132300129, 132461431]);      // the newest block here, and its round
});
