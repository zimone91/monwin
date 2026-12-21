// Which rounds a Monad validator leads.
// The rule is the node's own (category-labs/monad-bft, monad-validator, weighted round robin), written anew from its description:
//   the round number seeds ChaCha20 (rand_core seed_from_u64), the first 32 bytes, read as a little-endian number,
//   are taken modulo the total stake, and the result is looked up in the cumulative stakes of the epoch,
//   with the validators ordered by their SECP public key.
const M64 = (1n << 64n) - 1n;

function seedWords(round) {
  let x = BigInt(round);
  const out = new Array(8);
  for (let i = 0; i < 8; i++) {
    x = (x * 0x5851f42d4c957f2dn + 0xa17654e46fbe17f3n) & M64;
    const s = Number((((x >> 18n) ^ x) >> 27n) & 0xffffffffn), r = Number(x >> 59n);
    out[i] = r ? (s >>> r) | (s << (32 - r)) : s | 0;
  }
  return out;
}

const rotl = (v, n) => (v << n) | (v >>> (32 - n));
const W = new Int32Array(16), S = new Int32Array(16);
function quarter(a, b, c, d) {
  S[a] = (S[a] + S[b]) | 0; S[d] = rotl(S[d] ^ S[a], 16);
  S[c] = (S[c] + S[d]) | 0; S[b] = rotl(S[b] ^ S[c], 12);
  S[a] = (S[a] + S[b]) | 0; S[d] = rotl(S[d] ^ S[a], 8);
  S[c] = (S[c] + S[d]) | 0; S[b] = rotl(S[b] ^ S[c], 7);
}

/** The first 32 bytes of ChaCha20Rng::seed_from_u64(round) as a BigInt. */
export function draw(round) {
  const k = seedWords(round);
  W[0] = 0x61707865; W[1] = 0x3320646e; W[2] = 0x79622d32; W[3] = 0x6b206574;
  for (let i = 0; i < 8; i++) W[4 + i] = k[i];
  W[12] = W[13] = W[14] = W[15] = 0;
  S.set(W);
  for (let i = 0; i < 10; i++) {
    quarter(0, 4, 8, 12); quarter(1, 5, 9, 13); quarter(2, 6, 10, 14); quarter(3, 7, 11, 15);
    quarter(0, 5, 10, 15); quarter(1, 6, 11, 12); quarter(2, 7, 8, 13); quarter(3, 4, 9, 14);
  }
  let r = 0n;
  for (let i = 7; i >= 0; i--) r = (r << 32n) | BigInt((S[i] + W[i]) >>> 0);
  return r;
}

export class Schedule {
  /** validators: [{ id, key, stake }], key is the compressed SECP key in hex, stake a BigInt in wei */
  constructor(validators) {
    this.list = validators.filter((v) => v.stake > 0n).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    let t = 0n;
    this.upper = this.list.map((v) => (t += v.stake));
    this.total = t;
  }
  has(id) { return this.list.some((v) => v.id === id); }
  /** the part of all stake, a plain ratio: a stake of 1 wei is not 0 */
  share(id) { const v = this.list.find((x) => x.id === id); return v ? Number(v.stake) / Number(this.total) : 0; }
  /** id of the validator that leads this round */
  leader(round) {
    const x = draw(round) % this.total;
    let lo = 0, hi = this.upper.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.upper[mid] > x) hi = mid; else lo = mid + 1; }
    return this.list[lo].id;
  }
  /** rounds from..to-1 led by one validator */
  roundsOf(id, from, to) {
    const i = this.list.findIndex((v) => v.id === id), out = [];
    if (i < 0) return out;
    const hi = this.upper[i], lo = hi - this.list[i].stake;
    for (let r = from; r < to; r++) { const x = draw(r) % this.total; if (x >= lo && x < hi) out.push(r); }
    return out;
  }
}

/** pauses between consecutive own rounds that last at least minRounds: [{ from, to }], from is the last own round before the pause */
export function pauses(rounds, minRounds) {
  const out = [];
  for (let i = 1; i < rounds.length; i++) if (rounds[i] - rounds[i - 1] >= minRounds) out.push({ from: rounds[i - 1], to: rounds[i] });
  return out;
}
