#!/usr/bin/env python3
"""MONwin: pauses between the blocks of one Monad validator, for the terminal. The same calculation as on the page. Needs only Python 3.

  python3 pauses.py 109                     mainnet, pauses of 4 minutes and longer
  python3 pauses.py 132 testnet 300         testnet, 5 minutes and longer

It lists the first 12 pauses ahead that are long enough by the forecast. Its last line holds those that wait-for-pause.sh takes with
NEED=160, 657 rounds or more, as the command of the page does when no pause is picked and the length is the same. Both check the
pauses against the round at the moment they show them, so the two can differ by a pause that starts within seconds. The last line
can go straight to wait-for-pause.sh."""
import bisect, datetime as dt, json, random, re, sys, threading, time, urllib.error, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor

# by: who runs each server, as docs.monad.xyz listed them on 20 December 2026: the Monad Foundation or one of two other providers; two
# servers of different providers are compared where the network has them. least: a set of fewer validators than this is not believed
# (that day the active set had 197 validators on mainnet and 200 on testnet). rate: calls a second to one server, under its limit.
NETWORKS = {
    "mainnet": {"rpc": ["https://rpc.monad.xyz", "https://rpc1.monad.xyz", "https://rpc2.monad.xyz", "https://rpc3.monad.xyz", "https://rpc-mainnet.monadinfra.com"],
                "by": ["Foundation", "Foundation", "other 1", "other 2", "Foundation"], "least": 100, "rate": 15},
    "testnet": {"rpc": ["https://testnet-rpc.monad.xyz", "https://rpc-testnet.monadinfra.com"], "by": ["Foundation", "Foundation"], "least": 100, "rate": 15}}
STAKING, MULTICALL = "0x0000000000000000000000000000000000001000", "0xcA11bde05977b3631167028862bE2a173976CA11"
GET = {"epoch": "0x757991a8", "consensus": "0xfb29b729", "snapshot": "0xde66a368", "validator": "0x2b6d639a", "proposer": "0xfbacb0be", "aggregate3": "0x82ad56cb"}
EPOCH_BLOCKS, START_DELAY = 50000, 5000              # blocks in an epoch; rounds from its last block to the start of the next one
LOOK = 10                                            # blocks whose authors are read together
BEHIND, LAG = 30, 60                                 # blocks between the newest one and the one that is read; a server further behind is not used
BATCH, PAGES = 10, 10                                # calls in one request (two of the public servers take no more); pages of the list of validators
BROKEN = -1                                          # a round that a server gives but that cannot be read: it differs from any
BACK = (1000, 400, 150)                              # blocks back for the length of a round: most servers give rounds only for the newest ~1000 blocks
TIMES = (1_500_000_000, 4_100_000_000)               # seconds: the time of a block is from 2017 to 2100, else it is no date
SKEW = 5                                             # seconds that the newest block of one server may be behind that of the other (see chain.js)
M32, M64 = (1 << 32) - 1, (1 << 64) - 1
TIMEOUT, MOST = 15, 4_000_000                        # seconds for a whole answer of a server, and its bytes at most
WINDOW, POSTS = 1.1, 4                               # seconds over which `rate` calls and POSTS requests are counted: a second and 100 ms for the way
CLEAR, ROWS = 4, 12                                  # rounds after our last block when a pause has begun, as in wait-for-pause.sh; pauses in the list
NEED = 160                                           # seconds a restart needs, as the command of the page gives it to wait-for-pause.sh
TAKES = -(-NEED * 1000 // 250) + CLEAR + 9 + 4       # rounds a pause needs before the script takes it with NEED, as the script counts them
                                                     # (0.25 s a round, 9 rounds for the clocks, 4 for the step): PAUSES holds no shorter pause

class Refused(Exception):
    """MONwin gives no pauses, and the message says why."""

word = lambda n: format(n, "064x")
words = lambda h: [int(h[i:i + 64], 16) for i in range(2, len(h) - 63, 64)]

def num(x, what):
    """a whole number from a hex string of the RPC"""
    if not isinstance(x, str) or not re.fullmatch(r"0x[0-9a-fA-F]{1,13}", x): raise ValueError("gives %s that is not a number" % what)
    return int(x, 16)

def call_hex(x, what):
    """an answer of eth_call in lower case, once it is checked to be whole 32-byte words; the words themselves are not made here"""
    if not isinstance(x, str) or not re.fullmatch(r"0x(?:[0-9a-fA-F]{64})*", x): raise ValueError("gives %s that cannot be read" % what)
    return x.lower()

def words_of(x, what):
    """the 32-byte words of an answer of eth_call"""
    return words(call_hex(x, what))

def pack_calls(datas):
    """many calls to the staking precompile in one, through Multicall3.aggregate3"""
    items = [word(int(STAKING, 16)) + word(0) + word(96) + word(len(d) // 2 - 1) + d[2:].ljust(-(-(len(d) - 2) // 64) * 64, "0") for d in datas]; at, heads = 32 * len(items), ""
    for x in items: heads += word(at); at += len(x) // 2
    return GET["aggregate3"] + word(32) + word(len(items)) + heads + "".join(items)

def unpack_results(h):
    """the results of aggregate3, as the layout of the answer fixes them: the first one right after the table of their places, each next one
    right after the one before it, and the answer ends where the last one does; a place, a length or a flag that does not fit is no answer"""
    def num_at(byte):
        w = h[2 + 2 * byte:66 + 2 * byte]
        if len(w) != 64: raise ValueError("gives a Multicall answer that cannot be read")
        return int(w, 16)
    out = []
    if num_at(0) != 32: raise ValueError("gives a Multicall answer that cannot be read")
    count = num_at(32); nxt = 32 * count                         # places count from byte 64, right after the number of results
    for i in range(count):
        if num_at(64 + 32 * i) != nxt: raise ValueError("gives a Multicall answer that cannot be read")
        t = 64 + nxt; ok = num_at(t); n = num_at(t + 64); data = h[2 + 2 * (t + 96):2 + 2 * (t + 96 + n)]
        if ok > 1 or num_at(t + 32) != 64: raise ValueError("gives a Multicall answer that cannot be read")   # a flag is 0 or 1, and the data follows its two words
        if not ok: raise ValueError("a read from the staking contract failed")
        if len(data) != 2 * n: raise ValueError("gives a Multicall answer that cannot be read")
        out.append("0x" + data); nxt += 96 + -(-n // 32) * 32
    if 64 + nxt != (len(h) - 2) // 2 or len(h) % 2: raise ValueError("gives a Multicall answer that cannot be read")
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
    """rows: [(key, id, stake, commission)], key the compressed SECP key in hex; ordered by key, as the node does"""
    def __init__(self, rows):
        self.rows, self.upper, self.total = sorted(r for r in rows if r[2] > 0), [], 0
        for r in self.rows: self.total += r[2]; self.upper.append(self.total)
    def has(self, vid): return any(r[1] == vid for r in self.rows)
    def share(self, vid): return next((r[2] / self.total for r in self.rows if r[1] == vid), 0)    # a plain ratio: 1 wei is not 0
    def leader(self, rnd): return self.rows[bisect.bisect_right(self.upper, draw(rnd) % self.total)][1]
    def rounds_of(self, vid, a, b):
        i = next((k for k, r in enumerate(self.rows) if r[1] == vid), None)
        if i is None: return []
        hi = self.upper[i]; lo = hi - self.rows[i][2]; return [r for r in range(a, b) if lo <= draw(r) % self.total < hi]

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args): return None   # a redirect is an error, not a new address
OPENER = urllib.request.build_opener(NoRedirect)

def whole(request, seconds):
    """The whole answer to a request within `seconds`, from the connection to the last byte, the headers too, or an error. It runs in a
    thread of its own: a server that sends its headers or its bytes one at a time does not hold the reading. When the time is up nobody
    waits for that thread; it stops at its next read, or ends with the program."""
    box = {}
    def get():
        try:
            with OPENER.open(request, timeout=seconds) as r:
                raw = b""
                while not box.get("late"):
                    part = r.read1(65536)
                    if not part: box["raw"] = raw; return
                    raw += part
                    if len(raw) > MOST: raise ValueError("an answer of more than %d bytes" % MOST)
        except BaseException as e: box["error"] = e
    t = threading.Thread(target=get, daemon=True); t.start(); t.join(seconds)
    if t.is_alive(): box["late"] = True; raise TimeoutError("no whole answer in %d s" % seconds)
    if "error" in box: raise box["error"]
    return box["raw"]

class Server:
    """One RPC server. It sends at most BATCH calls in a request and no more than its rate a second, and it checks every answer."""
    def __init__(self, url, by, rate):
        if type(rate) is not int or rate < 1: raise Refused("The rate of %s has to be a whole number of calls a second, from 1." % url)
        self.url, self.by, self.host, self.rate, self.sent, self.posts, self.misses, self.out = url, by, urllib.parse.urlsplit(url).netloc, rate, [], [], 0, False
    def post(self, calls):
        while True:                                  # no more than `rate` calls and POSTS requests in any WINDOW seconds, counted when sent (see chain.js)
            now = time.monotonic(); self.sent = [x for x in self.sent if x > now - WINDOW]; self.posts = [x for x in self.posts if x > now - WINDOW]
            if len(self.sent) + len(calls) <= self.rate and len(self.posts) < POSTS: self.sent += [now] * len(calls); self.posts.append(now); break
            free = max(self.sent[len(self.sent) + len(calls) - self.rate - 1] if len(self.sent) + len(calls) > self.rate else -1e9,
                       self.posts[len(self.posts) - POSTS] if len(self.posts) >= POSTS else -1e9)
            time.sleep(free + WINDOW - now + 0.001)
        body = json.dumps([{"jsonrpc": "2.0", "id": i, "method": m, "params": p} for i, (m, p) in enumerate(calls)]).encode()
        try: raw = whole(urllib.request.Request(self.url, data=body, headers={"Content-Type": "application/json", "User-Agent": "monwin"}), TIMEOUT)
        except urllib.error.HTTPError as e: raise ValueError("answers HTTP %d" % e.code)
        except Exception as e: raise ValueError("cannot be reached (%s)" % e)
        try: out = json.loads(raw)
        except ValueError: raise ValueError("gives an answer that is not JSON")
        if not isinstance(out, list) or len(out) != len(calls): raise ValueError("gives %s answers to %d questions" % (len(out) if isinstance(out, list) else "no list of", len(calls)))
        got = {}
        for x in out:
            if not isinstance(x, dict) or x.get("jsonrpc") != "2.0": raise ValueError("gives an answer that is not JSON-RPC 2.0")
            i = x.get("id")
            if type(i) is not int or not 0 <= i < len(calls) or i in got: raise ValueError("gives an answer with a wrong or repeated id")
            got[i] = x
        res = []
        for i in range(len(calls)):
            e = got[i].get("error")
            if e is not None or got[i].get("result") is None: raise ValueError("gives an error: %s" % str(e.get("message", "no result") if isinstance(e, dict) else "no result")[:100])
            res.append(got[i]["result"])
        return res
    def ask(self, calls):
        n = min(BATCH, self.rate)                    # never more calls in one request than the rate allows in a second (a whole number from 1)
        return [x for i in range(0, len(calls), n) for x in self.post(calls[i:i + n])]

class Chain:
    """Two servers that answer the same questions about the same block. One that fails, lags or answers nonsense gives its place to another."""
    def __init__(self, network):
        if network not in NETWORKS: raise Refused("The network is mainnet or testnet.")
        net = self.net = NETWORKS[network]; self.network, self.why, self.lock = network, "", threading.Lock()
        self.pool = [Server(u, (net.get("by") or net["rpc"])[i], net.get("rate", 15)) for i, u in enumerate(net["rpc"])]
        random.shuffle(self.pool)                                                    # none gets all the requests
        self.pair = [self.pool[0], None]; self.pair[1] = self.pick(self.pair[0])
    def pick(self, other):
        """a server that is not in use and has not failed, of another provider than `other` if there is one"""
        free = [s for s in self.pool if not s.out and s not in self.pair]
        return next((s for s in free if other is None or s.by != other.by), free[0] if free else None)
    def drop(self, i, why):
        s = self.pair[i]; s.out = True; self.why = "%s %s" % (s.host, why); self.pair[i] = self.pick(self.pair[1 - i])
    def one(self, i, calls, read=lambda x: x):
        """the calls on the server in place i, its answer through read(); a server gets two tries"""
        while True:
            s = self.pair[i]
            if s is None: raise Refused("The public RPC does not answer: %s. Try again in a few minutes." % self.why)
            try: out = read(s.ask(calls)); s.misses = 0; return out
            except Refused: raise
            except Exception as e:
                s.misses += 1
                if s.misses < 2: time.sleep(1)
                else:
                    with self.lock:
                        if self.pair[i] is s: self.drop(i, str(e))
    def both(self, calls, read, what, join=lambda a, b: a if a == b else None):
        """the same calls on both servers; join() puts the two answers together or says that they differ"""
        with ThreadPoolExecutor(2) as ex: a, b = ex.map(lambda i: self.one(i, calls, read), (0, 1))
        out = join(a, b)
        if out is None: raise self.differ(what)
        return out
    def differ(self, what):
        return Refused("Two public RPC servers, %s and %s, disagree about %s. MONwin gives no pauses from such answers. Try again in a few minutes."
                       % (self.pair[0] and self.pair[0].host, self.pair[1] and self.pair[1].host, what))
    def read(self, data, block): return ("eth_call", [{"to": STAKING, "data": data}, hex(block)])

    def height(self):
        """the newest block, as the slower of the two servers has it, and when it was seen; as height() in chain.js: one further behind the
        other than LAG blocks or SKEW seconds gives its place, and a higher block with an earlier time, or one block with two times, is refused"""
        def newest(x):
            h = x[0]
            if not isinstance(h, dict): raise ValueError("gives no newest block")
            b, t = num(h.get("number"), "a block number"), num(h.get("timestamp"), "a time")
            if not TIMES[0] <= t <= TIMES[1]: raise ValueError("gives a time of block %d that cannot be right" % b)
            return b, t
        while True:
            get = lambda i: self.one(i, [("eth_getBlockByNumber", ["latest", False])], newest)
            with ThreadPoolExecutor(2) as ex: (a, ta), (c, tc) = ex.map(get, (0, 1))
            if (c - a) * (tc - ta) < 0 or (a == c and ta != tc): raise self.differ("the times of their newest blocks")
            if abs(a - c) <= LAG and abs(ta - tc) <= SKEW: return min(a, c), time.time()
            with self.lock: self.drop(0 if a < c else 1, "is %d blocks behind" % abs(a - c) if abs(a - c) > LAG else "is %d s behind" % abs(ta - tc))
    def epoch(self, H):
        """(epoch, next_known) at block H: next_known from the last block of an epoch on, when the stakes of the next one are fixed"""
        def read(x):
            w = words_of(x[0], "the epoch")
            if len(w) < 2 or not 1 <= w[0] < 1 << 32 or w[1] > 1: raise ValueError("gives an epoch that cannot be read")
            return w[0], w[1] == 1
        return self.both([self.read(GET["epoch"], H)], read, "the epoch at block %d" % H)
    def schedule(self, H, view):
        """the validators of the running epoch ('snapshot' while the next one is known, else 'consensus') or of the next one ('consensus')"""
        ids, start = [], 0
        def page(x):
            w = words_of(x[0], "a list of validators"); n = w[3] if len(w) > 3 else -1
            if not 0 <= n <= 1000 or w[0] > 1 or w[2] != 96 or len(w) < 4 + n: raise ValueError("gives a list of validators that cannot be read")
            return w[0] == 1, w[1], w[4:4 + n]
        for k in range(PAGES + 1):
            if k == PAGES: raise Refused("The list of validators from the RPC does not end after %d pages. MONwin gives no pauses from it." % PAGES)
            done, nxt, part = self.both([self.read(GET[view] + word(start), H)], page, "the validators at block %d" % H); ids += part
            if done: break
            if nxt <= start: raise Refused("The list of validators from the RPC does not move on. MONwin gives no pauses from it.")
            start = nxt
        if any(not 1 <= i < 1 << 32 for i in ids) or len(set(ids)) != len(ids): raise Refused("The list of validators from the RPC holds a wrong or repeated ID. MONwin gives no pauses from it.")
        if not ids: return Schedule([])
        def stakes(x):
            out = unpack_results(call_hex(x[0], "the stakes"))
            if len(out) != len(ids): raise ValueError("gives the stakes of %d validators for %d" % (len(out), len(ids)))
            rows = []
            for vid, h in zip(ids, out):
                w = words_of(h, "a validator"); at = w[10] if len(w) > 10 else -1
                n = int(h[2 + 2 * at:66 + 2 * at], 16) if 0 <= at and at + 32 <= (len(h) - 2) // 2 else -1
                key = h[66 + 2 * at:66 + 2 * at + 66] if n == 33 else ""; stake, commission = (w[8], w[9]) if view == "snapshot" else (w[6], w[7])
                if not re.fullmatch(r"0[23][0-9a-f]{64}", key) or commission > 10 ** 18: raise ValueError("gives validator %d that cannot be read" % vid)
                rows.append((key, vid, stake, commission))
            return rows
        rows = self.both([("eth_call", [{"to": MULTICALL, "data": pack_calls([GET["validator"] + word(i) for i in ids])}, hex(H)])], stakes, "the stakes at block %d" % H)
        if len(set(r[0] for r in rows)) != len(rows): raise Refused("Two validators from the RPC have the same key. MONwin gives no pauses from it.")
        return Schedule(rows)
    def blocks(self, a, b, full=False):
        """blocks a..b: [(block, time, slot, author)]; slot is the round (slotNumber) when both servers give it, else None: one server alone is not
        believed. Whatever both servers give is compared first, times, authors and rounds, and anything that differs is refused, a round that
        cannot be read too. full: every block needs its round. A server that only leaves rounds out gets a second try, then gives its place
        to a server from the pool, of another provider than the one that stays if there is one, and both read the same blocks again."""
        bs = list(range(a, b + 1))
        calls = [("eth_getBlockByNumber", [hex(x), False]) for x in bs] + [self.read(GET["proposer"], x) for x in bs]
        def read(out):
            rows = []
            for i, x in enumerate(bs):
                h, w = out[i], words_of(out[len(bs) + i], "an author")
                if not isinstance(h, dict) or num(h.get("number"), "a block number") != x: raise ValueError("gives another block for block %d" % x)
                if len(w) != 1 or not 1 <= w[0] < 1 << 32: raise ValueError("gives an author of block %d that cannot be read" % x)
                t = num(h.get("timestamp"), "a time")
                if not TIMES[0] <= t <= TIMES[1]: raise ValueError("gives a time of block %d that cannot be right" % x)
                slot = None
                if h.get("slotNumber") is not None:
                    try: slot = num(h["slotNumber"], "a round")
                    except ValueError: slot = BROKEN
                rows.append((x, t, slot, w[0]))
            return rows
        def join(p, q):
            if any(x[1] != y[1] or x[3] != y[3] or BROKEN in (x[2], y[2]) or (x[2] is not None and y[2] is not None and x[2] != y[2]) for x, y in zip(p, q)): return None
            return [(x[0], x[1], None if y[2] is None else x[2], x[3]) for x, y in zip(p, q)]
        gaps = {}                                                    # how often a server left a round of these blocks out
        while True:
            with ThreadPoolExecutor(2) as ex: p, q = ex.map(lambda i: self.one(i, calls, read), (0, 1))
            out = join(p, q)
            if out is None: raise self.differ("blocks %d-%d" % (a, b))
            holes = [next((x for x in side if x[2] is None), None) for side in (p, q)] if full else [None, None]
            if holes == [None, None]:
                if any(out[i][1] < out[i - 1][1] for i in range(1, len(out))): raise Refused("The times of blocks %d-%d from the RPC go back. MONwin gives no pauses from it." % (a, b))
                return out
            again = False
            for i in (0, 1):
                if holes[i] is None: continue
                s = self.pair[i]; gaps[s] = gaps.get(s, 0) + 1
                if gaps[s] < 2: again = True
                else:
                    with self.lock:
                        if self.pair[i] is s: self.drop(i, "gives no round (slotNumber) for block %d" % holes[i][0])
            if again: time.sleep(1)

def check(blocks, fits):
    """refuses unless every block has its round, the rounds grow, and the author of each block leads its round by fits(round, author)"""
    where = "blocks %d-%d" % (blocks[0][0], blocks[-1][0])
    for i, (b, t, slot, author) in enumerate(blocks):
        if slot is None: raise Refused("The public RPC gives no round (slotNumber) for block %d. Try again in a minute." % b)
        if slot < b or (i and slot <= blocks[i - 1][2]): raise Refused("The rounds of %s from the RPC cannot be right. MONwin gives no pauses from them." % where)
        if not fits(slot, author): raise Refused("The authors of %s do not fit the schedule from the validators that the RPC gives. MONwin gives no pauses from it. Try again in a few minutes." % where)

def find_pauses(network, vid, say=lambda text: None):
    """Everything the page shows, as a dict; pauses: every gap (from, to) between two rounds of the validator that ends after the
    current round. Refused says why there is no answer."""
    chain = Chain(network); say("Reading the validators")
    for tries in range(3):
        latest, seen_at = chain.height(); H = latest - BEHIND
        epoch, next_known = chain.epoch(H)
        if H - LOOK + 1 >= (epoch - 1) * EPOCH_BLOCKS + START_DELAY - 1: break      # from that block on, every block belongs to this epoch
        if tries == 2: raise Refused("Epoch %d has only just begun. Try again in a minute." % epoch)
        time.sleep(10)
    border = epoch * EPOCH_BLOCKS - 1                                             # the last block of this epoch
    if next_known != (H >= border): raise Refused("The epoch that the RPC gives does not fit block %d. MONwin gives no pauses from it." % H)
    now = chain.schedule(H, "snapshot" if next_known else "consensus"); nxt = chain.schedule(H, "consensus") if next_known else None
    for s in (now, nxt):
        if s is not None and len(s.rows) < chain.net["least"]:
            raise Refused("The public RPC gave only %d validators in the active set of %s, fewer than the %d that MONwin expects. That is suspiciously small, so there are no pauses from it." % (len(s.rows), network, chain.net["least"]))
    if not now.has(vid) and not (nxt and nxt.has(vid)): return {"epoch": epoch, "next_known": next_known, "in_set": False}

    say("Finding the current round")
    head = chain.blocks(H - LOOK + 1, H, full=True)                                  # these ten need their rounds: a server without them gives its place
    check(head, lambda r, who: now.leader(r) == who)
    rnd, head_time = head[-1][2], head[-1][1]
    # the round of the newest block, which both servers have to give, with no estimate in its stead (see tipOf in chain.js)
    none = "The public RPC does not answer: "
    try: x = chain.blocks(latest, latest, full=True)[0]
    except Refused as e:
        if str(e).startswith(none): raise Refused("The public RPC does not give the round of its newest block, so there are no pauses at all: " + str(e)[len(none):])
        raise
    if x[2] < rnd + (latest - H) or x[1] < head_time: raise Refused("The rounds and times of blocks %d and %d from the RPC cannot be right. MONwin gives no pauses from them." % (H, latest))
    tip = x[2]
    back = None
    for d in BACK:
        x = chain.blocks(H - d, H - d)[0]
        if x[2] is not None: back = x; break
    if back is None: raise Refused("The public RPC gives no rounds (slotNumber) for recent blocks. Try again in a minute.")
    # seconds a round, counted in rounds, not in blocks; every block takes a round of its own, and time goes on: anything else is wrong data
    if rnd - back[2] < H - back[0] or head_time <= back[1] or not 0.01 < (head_time - back[1]) / (rnd - back[2]) < 10:
        raise Refused("The rounds and times of blocks %d and %d from the RPC make no sense. MONwin gives no pauses from them." % (back[0], H))
    pace = (head_time - back[1]) / (rnd - back[2])

    # The first round of the next epoch: 5000 rounds after the round of the last block of this one. It has not begun at H, and every
    # block after the border took a round of its own, so it is one from `early` to `late`. Only both servers together give it exactly.
    misfit = Refused("The end of epoch %d that the RPC gives does not fit the current round. MONwin gives no pauses from it." % epoch)
    if next_known:
        say("Reading the end of the epoch")
        early, late, w = rnd + 1, rnd - (H - border) + START_DELAY, min(border - 4, H - LOOK + 1); win = chain.blocks(w, w + LOOK - 1)
        if late < early: raise misfit
        if all(x[2] is not None for x in win):
            check(win, lambda r, who: now.leader(r) == who); s = win[border - w][2] + START_DELAY
            if not early <= s <= late: raise misfit
            starts = [s]
        else: starts = [early, late]             # not known exactly: every start in between is possible, and a round in doubt counts as own
    else: starts = [rnd + (border - H) + START_DELAY]                             # the earliest it can begin; until then this schedule holds
    first, last_start = starts[0], starts[-1]; end = first + EPOCH_BLOCKS if nxt else first

    say("Counting the pauses")
    past = max(0, min(3000, H - ((epoch - 1) * EPOCH_BLOCKS + START_DELAY - 1)))   # to see a pause that is already on, never before this epoch
    mine = now.rounds_of(vid, rnd - past, first)
    if nxt:                                      # a round in doubt about the start of the next epoch is the validator's if it is so by either set
        mine += [r for r in range(first, last_start) if now.leader(r) == vid or nxt.leader(r) == vid] + nxt.rounds_of(vid, last_start, end)
    sset = now if now.has(vid) else nxt; me = next(r for r in sset.rows if r[1] == vid)   # as it counts in this epoch, or in the next one
    return {"epoch": epoch, "next_known": next_known, "in_set": True, "head": H, "round": rnd, "pace": pace, "head_time": head_time,
            "tip": tip, "seen_at": seen_at, "starts": starts, "servers": [s.host for s in chain.pair], "stake": me[2] / 1e18, "commission": me[3] / 1e18,
            "known_until": end, "share": sset.share(vid), "share_epoch": epoch if sset is now else epoch + 1, "turns": sum(1 for r in mine if r >= rnd),
            "pauses": [(a, b) for a, b in zip(mine, mine[1:]) if b > rnd]}

def main(args):
    """The command line: ID, then the network and the shortest pause in seconds if not the defaults."""
    if not 1 <= len(args) <= 3 or not re.fullmatch(r"[1-9][0-9]{0,8}", args[0]) or (len(args) > 2 and not re.fullmatch(r"[1-9][0-9]{0,4}", args[2])): sys.exit(__doc__)
    vid, net, short = int(args[0]), args[1] if len(args) > 1 else "mainnet", int(args[2]) if len(args) > 2 else 240
    try: r = find_pauses(net, vid, lambda text: print(text + "...", file=sys.stderr))
    except Refused as e: sys.exit(str(e))
    if not r["in_set"]:
        sys.exit("Validator %d is not in the active set of %s that the public RPC gave for epoch %d, so there are no pauses for it. Check the number and the network." % (vid, net, r["epoch"]))
    rnd, tip, pace, t = r["round"], r["tip"], r["pace"], r["head_time"]
    utc = lambda x: dt.datetime.fromtimestamp(t + (x - rnd) * pace, dt.timezone.utc).strftime("%H:%M")
    now = tip + (time.time() - r["seen_at"]) / pace                 # the round when this is printed, as the page counts it when it shows it
    ahead = [(a, b) for a, b in r["pauses"] if a + CLEAR > now and (b - a) * pace >= short]   # ahead of that round and long enough, as on the page
    good = ahead[:ROWS]
    takes = [p for p in ahead if p[1] - p[0] >= TAKES][:ROWS]       # the ones that wait-for-pause.sh takes with NEED, as in the command of the page
    print("%s, epoch %d: block %d in round %d at %s UTC; the newest round is about %d. The schedule is known until about %s UTC."
          % (net, r["epoch"], r["head"], rnd, utc(rnd), tip, utc(r["known_until"])))
    print("Validator %d: at most %d of its rounds from block %d until then. %s of %d s and longer ahead by the forecast%s:" % (vid, r["turns"], r["head"], "No pause" if not good else "%d pause%s" % (len(good), "s" * (len(good) > 1)), short, ", the first %d" % ROWS if len(ahead) > ROWS else ""))
    for a, b in good: print("  %s UTC  %2d min %02d s  %d-%d" % (utc(a), (b - a) * pace // 60, (b - a) * pace % 60, a, b))
    if any(b - a < TAKES for a, b in good): print("PAUSES holds only the pauses of %d rounds or more: with NEED=%d wait-for-pause.sh skips shorter ones." % (TAKES, NEED))
    print('PAUSES="%s"' % " ".join("%d-%d" % p for p in takes))

if __name__ == "__main__": main(sys.argv[1:])
