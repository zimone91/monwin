#!/usr/bin/env python3
"""MONwin: pauses between the blocks of one Monad validator, for the terminal. The same calculation as on the page. Needs only Python 3.

  python3 pauses.py 109                     mainnet, pauses of 4 minutes and longer
  python3 pauses.py 132 testnet 300         testnet, 5 minutes and longer

The last line can go straight to wait-for-pause.sh."""
import bisect, datetime as dt, json, sys, time, urllib.request

# servers, and the rounds that had no block since the start, on 17 December 2026 (only a first guess, the search goes on from there)
NETWORKS = {
    "mainnet": (["https://rpc.monad.xyz", "https://rpc1.monad.xyz", "https://rpc2.monad.xyz", "https://rpc3.monad.xyz", "https://rpc-mainnet.monadinfra.com"], 160990),
    "testnet": (["https://testnet-rpc.monad.xyz", "https://rpc-testnet.monadinfra.com"], 667500)}
STAKING, MULTICALL = "0x0000000000000000000000000000000000001000", "0xcA11bde05977b3631167028862bE2a173976CA11"
EPOCH_BLOCKS, START_DELAY = 50000, 5000              # blocks in an epoch; rounds from its last block to the start of the next one
LOOK, ENOUGH = 10, 8                                 # authors read to find the round, and how many of them have to fit
M32, M64 = (1 << 32) - 1, (1 << 64) - 1
turn = 0                                             # the servers take turns, so none gets all the requests

def ask(calls):
    """[(method, params), ...] in one request, the answers in the same order"""
    global turn
    body, err = json.dumps([{"jsonrpc": "2.0", "id": i, "method": m, "params": p} for i, (m, p) in enumerate(calls)]).encode(), None
    for k in range(8):
        turn += 1
        try:
            req = urllib.request.Request(RPC[turn % len(RPC)], data=body, headers={"Content-Type": "application/json", "User-Agent": "monwin"})
            with urllib.request.urlopen(req, timeout=20) as r: out = json.load(r)
            if isinstance(out, list) and len(out) == len(calls) and all(x.get("result") is not None for x in out): return [x["result"] for x in sorted(out, key=lambda x: x["id"])]
            err = next((x["error"] for x in out if "error" in x), out) if isinstance(out, list) else out
        except Exception as e: err = e
        time.sleep(0.3 * (k + 1))
    sys.exit("the public RPC does not answer: %s" % str(err)[:200])

word = lambda n: format(n, "064x")
words = lambda h: [int(h[i:i + 64], 16) for i in range(2, len(h) - 63, 64)]
read = lambda data, block="latest": ("eth_call", [{"to": STAKING, "data": data}, block])
stamp = lambda block: ("eth_getBlockByNumber", [hex(block), False])

def read_all(datas):
    """many reads of the staking precompile in one call, through Multicall3.aggregate3"""
    items = [word(int(STAKING, 16)) + word(0) + word(96) + word(len(d) // 2 - 1) + d[2:].ljust(-(-(len(d) - 2) // 64) * 64, "0") for d in datas]; at, heads = 32 * len(items), ""
    for x in items: heads += word(at); at += len(x) // 2
    h = ask([("eth_call", [{"to": MULTICALL, "data": "0x82ad56cb" + word(32) + word(len(items)) + heads + "".join(items)}, "latest"])])[0]
    num = lambda byte: int(h[2 + 2 * byte:66 + 2 * byte], 16); out = []
    for i in range(num(32)):
        t = 64 + num(64 + 32 * i)
        if not num(t): sys.exit("a read from the staking contract failed")
        out.append("0x" + h[2 + 2 * (t + 96):2 + 2 * (t + 96 + num(t + 64))])
    return out

def draw(rnd):
    """first 32 bytes of ChaCha20Rng::seed_from_u64(round), little-endian"""
    x, key = rnd, []
    for _ in range(8):
        x = (x * 0x5851F42D4C957F2D + 0xA17654E46FBE17F3) & M64; s = (((x >> 18) ^ x) >> 27) & M32; r = x >> 59
        key.append(((s >> r) | (s << (32 - r))) & M32)
    w = [0x61707865, 0x3320646E, 0x79622D32, 0x6B206574] + key + [0, 0, 0, 0]; s = w[:]
    for _ in range(10):
        for a, b, c, d in ((0, 4, 8, 12), (1, 5, 9, 13), (2, 6, 10, 14), (3, 7, 11, 15), (0, 5, 10, 15), (1, 6, 11, 12), (2, 7, 8, 13), (3, 4, 9, 14)):
            for m, n in ((16, 12), (8, 7)):
                s[a] = (s[a] + s[b]) & M32; s[d] ^= s[a]; s[d] = ((s[d] << m) | (s[d] >> (32 - m))) & M32
                s[c] = (s[c] + s[d]) & M32; s[b] ^= s[c]; s[b] = ((s[b] << n) | (s[b] >> (32 - n))) & M32
    return sum(((s[i] + w[i]) & M32) << (32 * i) for i in range(8))

class Schedule:
    def __init__(self, view):
        sel, at = {"consensus": ("0xfb29b729", 6), "snapshot": ("0xde66a368", 8)}[view]; ids, start, rows = [], 0, []
        while True:
            x = words(ask([read(sel + word(start))])[0]); n = x[3] if len(x) > 3 else 0; ids += x[4:4 + n]
            if x[0] or not n: break
            start = x[1]
        for i, h in zip(ids, read_all(["0x2b6d639a" + word(i) for i in ids])):
            x = words(h); off = 2 + 2 * x[10]; rows.append((h[off + 64:off + 64 + 2 * int(h[off:off + 64], 16)], i, x[at]))
        self.rows, self.upper, self.total = sorted(r for r in rows if r[2]), [], 0     # ordered by the SECP public key
        for r in self.rows: self.total += r[2]; self.upper.append(self.total)
    def has(self, vid): return any(r[1] == vid for r in self.rows)
    def leader(self, rnd): return self.rows[bisect.bisect_right(self.upper, draw(rnd) % self.total)][1]
    def rounds_of(self, vid, a, b):
        i = next((k for k, r in enumerate(self.rows) if r[1] == vid), None)
        if i is None: return []
        hi = self.upper[i]; lo = hi - self.rows[i][2]; return [r for r in range(a, b) if lo <= draw(r) % self.total < hi]

def find_round(authors, sch, guess):
    """the round of the first of these blocks: the one place in the schedule where the same authors follow each other"""
    seen = {}
    def at(r):
        if r not in seen: seen[r] = sch.leader(r)
        return seen[r]
    def skips(c):                                    # how many rounds had to be skipped to fit the authors from round c on
        k, r, gaps = 0, c, 0
        while k < len(authors):
            if at(r) == authors[k]: k += 1
            elif k and gaps < 4: gaps += 1
            else: break
            r += 1
        return gaps if k >= ENOUGH else 99
    for step in range(400000):
        for c in ((guess + step, guess - step) if 0 < step < 6000 else (guess + step,)):
            if skips(c) < 99: return min(range(c, c + 6), key=skips)      # the first author may have led a round just before, too
    sys.exit("could not find the current round, try again in a minute")

authors_of = lambda block, more=(): ask([read("0xfbacb0be", hex(block + i)) for i in range(LOOK)] + list(more))

if __name__ == "__main__":
    if len(sys.argv) < 2 or not sys.argv[1].isdigit(): sys.exit(__doc__)
    vid, net, short = int(sys.argv[1]), sys.argv[2] if len(sys.argv) > 2 else "mainnet", int(sys.argv[3]) if len(sys.argv) > 3 else 240
    if net not in NETWORKS: sys.exit("the network is mainnet or testnet")
    RPC, skipped = NETWORKS[net]
    while True:
        epoch, known = words(ask([read("0x757991a8")])[0])               # known: the stakes of the next epoch are already fixed
        now = Schedule("snapshot" if known else "consensus"); nxt = Schedule("consensus") if known else None
        if words(ask([read("0x757991a8")])[0]) == [epoch, known]: break  # the epoch may change while we read
    if not now.has(vid) and not (nxt and nxt.has(vid)): sys.exit("validator %d is not in the active set of %s in epoch %d, so it makes no blocks now" % (vid, net, epoch))
    head = int(ask([("eth_blockNumber", [])])[0], 16) - 30
    got = authors_of(head, (stamp(head), stamp(head - 10000))); t, t0 = (int(b["timestamp"], 16) for b in got[LOOK:]); pace = (t - t0) / 10000
    rnd = find_round([int(h, 16) for h in got[:LOOK]], now, head + skipped)
    last = epoch * EPOCH_BLOCKS - 1; start = end = rnd + (last - head) + START_DELAY      # an epoch holds 50000 blocks, so its rounds are known at least this far
    if known:
        a = last - LOOK + 1; who = [int(h, 16) for h in authors_of(a)]; r, k = find_round(who, now, rnd - (head - a)), 0
        while k < LOOK: k += now.leader(r) == who[k]; r += 1             # r ends one round after the last block of the epoch
        start = r - 1 + START_DELAY; end = start + EPOCH_BLOCKS
    mine = now.rounds_of(vid, rnd, start) + (nxt.rounds_of(vid, start, end) if known else [])
    utc = lambda r: dt.datetime.fromtimestamp(t + (r - rnd) * pace, dt.timezone.utc).strftime("%H:%M")
    good = [(a, b) for a, b in zip(mine, mine[1:]) if (b - a) * pace >= short]
    print("%s, epoch %d, round %d. The schedule is known until about %s UTC." % (net, epoch, rnd, utc(end)))
    print("Validator %d: %d rounds until then, %d pauses of %d s and longer." % (vid, len(mine), len(good), short))
    for a, b in good: print("  %s UTC  %2d min %02d s  %d-%d" % (utc(a), (b - a) * pace // 60, (b - a) * pace % 60, a, b))
    print('PAUSES="%s"' % " ".join("%d-%d" % p for p in good))
