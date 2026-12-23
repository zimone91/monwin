#!/usr/bin/env python3
"""MONwin: pauses between the blocks of one Monad validator, for the terminal. The same calculation as on the page. Needs only Python 3.

  python3 pauses.py 109                     mainnet, pauses of 4 minutes and longer
  python3 pauses.py 132 testnet 300         testnet, 5 minutes and longer

It lists the first 12 pauses ahead that are long enough in seconds by the forecast. Its last two lines are the command for the
node, as the page writes it: a comment with the network and the validator, and one line to run there. The command picks on its
own among all the pauses ahead that are long enough: the first 12 in the order of time whose first round is still ahead by the
forecast and that hold 657 rounds or more, as wait-for-pause.sh needs with NEED=160. On a slow chain the list and the command
can differ far from any start. With the same data, the same length of a round and the same length asked for, the page gives the
same command. Each counts from its own reading, so even two readings made at once can differ by a pause that starts within
seconds, by one whose length is right at the limit, or by one at the end of the known schedule. The script checks the pauses
again by the log of the node. Do not restart by the times printed here: they are a forecast. The script waits for the pause by
the round in that log, and your command runs right after it."""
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
BAD = object()                                       # a field that a server gives but that cannot be read: it differs from any that can
class Missing:
    """one call of an answer that came, which itself gave an error or no result, or was left out: it takes nothing from the other calls of that
    answer"""
    def __init__(self, why): self.why = why
class Got(list):
    """the results of a question; sent: when its first request went out, came: when its last answer had come and was read, each as
    (time.time(), time.monotonic()); an answer is no older than sent and no younger than came"""
    def __init__(self, rows=(), sent=None, came=None): super().__init__(rows); self.sent, self.came = sent, came
BACK = (900, 400, 150)                               # blocks back for the length of a round: most servers give rounds only for the newest ~1022 blocks
TIMES = (1_500_000_000, 4_100_000_000)               # seconds: the time of a block is from 2017 to 2100, else it is no date
SKEW = 5                                             # seconds that the newest block of one server may be behind that of the other (see chain.js)
M32, M64 = (1 << 32) - 1, (1 << 64) - 1
TIMEOUT, MOST = 15, 4_000_000                        # seconds for a whole answer of a server, and its bytes at most
WINDOW, POSTS = 1.1, 4                               # seconds over which `rate` calls and POSTS requests are counted: a second and 100 ms for the way
CLEAR, ROWS = 4, 12                                  # rounds after our last block when a pause has begun, as in wait-for-pause.sh; pauses in the list
NEED = 160                                           # seconds a restart needs, as the command of the page gives it to wait-for-pause.sh
TAKES = -(-NEED * 1000 // 250) + CLEAR + 9 + 4       # rounds a pause needs before the script takes it with NEED, as the script counts them
                                                     # (0.25 s a round, 9 rounds for the clocks, 4 for the step): the command holds no shorter pause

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
        sent = (time.time(), time.monotonic())                # when the request goes out, after any wait for the rate
        body = json.dumps([{"jsonrpc": "2.0", "id": i, "method": m, "params": p} for i, (m, p) in enumerate(calls)]).encode()
        try: raw = whole(urllib.request.Request(self.url, data=body, headers={"Content-Type": "application/json", "User-Agent": "monwin"}), TIMEOUT)
        except urllib.error.HTTPError as e: raise ValueError("answers HTTP %d" % e.code)
        except Exception as e: raise ValueError("cannot be reached (%s)" % e)
        came = (time.time(), time.monotonic())                # the whole answer has come and is read
        try: out = json.loads(raw)
        except ValueError: raise ValueError("gives an answer that is not JSON")
        if not isinstance(out, list): raise ValueError("gives no list of answers to %d questions" % len(calls))
        got = {}                                              # every answer that came is checked, a question without one is a miss (see chain.js)
        for x in out:
            if not isinstance(x, dict) or x.get("jsonrpc") != "2.0": raise ValueError("gives an answer that is not JSON-RPC 2.0")
            i = x.get("id")
            if type(i) is not int or not 0 <= i < len(calls) or i in got: raise ValueError("gives an answer with a wrong or repeated id")
            got[i] = x
        res = Got(sent=sent, came=came)                       # no older than its request, no younger than its answer (see height, tip_of)
        for i in range(len(calls)):
            x = got.get(i)
            if x is None: res.append(Missing("gives no answer to one of the questions")); continue
            e = x.get("error"); m = e.get("message") if isinstance(e, dict) else None      # the reason of an error: its message only if a string
            res.append(Missing("gives an error: %s" % (m if isinstance(m, str) else "no result")[:100]) if e is not None or x.get("result") is None else x["result"])
        return res
    def ask(self, calls):
        """never more calls in one request than the rate allows in a second (a whole number from 1); a call without its result makes the
        whole question fail, as a request that failed does"""
        n, out = min(BATCH, self.rate), Got()
        for i in range(0, len(calls), n):
            part = self.post(calls[i:i + n]); miss = next((x for x in part if isinstance(x, Missing)), None)
            if miss: raise ValueError(miss.why)
            out += part; out.sent, out.came = out.sent or part.sent, part.came
        return out

class Chain:
    """Two servers that answer the same questions about the same block. One that fails, lags or answers nonsense gives its place to another."""
    def __init__(self, network):
        if network not in NETWORKS: raise Refused("The network is mainnet or testnet.")
        net = self.net = NETWORKS[network]; self.network, self.why, self.lock = network, "", threading.Lock()
        self.pool = [Server(u, (net.get("by") or net["rpc"])[i], net.get("rate", 15)) for i, u in enumerate(net["rpc"])]
        random.shuffle(self.pool)                                                    # none gets all the requests
        self.pair = [self.pool[0], None]; self.pair[1] = self.pick(self.pair[0])
        self.told = []      # what the servers told of their newest blocks in this reading, as told in chain.js: dicts b, slot (None: no round), t, s, sent, came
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
    def both(self, calls, read, what):
        """the same calls on both servers: one answer, the same from both, or Refused that says that they differ"""
        with ThreadPoolExecutor(2) as ex: a, b = ex.map(lambda i: self.one(i, calls, read), (0, 1))
        if a != b: raise self.differ(what)
        return a
    def differ(self, what, servers=None):
        a, b = servers or self.pair                  # the pair, or the two that told something at once (see tip_of)
        return Refused("Two public RPC servers, %s and %s, disagree about %s. MONwin gives no pauses from such answers. Try again in a few minutes."
                       % (a and a.host, b and b.host, what))
    def read(self, data, block): return ("eth_call", [{"to": STAKING, "data": data}, hex(block)])

    def height(self):
        """the newest block, as the slower of the two servers has it, and what each server says of its own newest block: (latest, low, high,
        seen_at, seen_mono), low and high as (block, time, round or None, sent), as height() in chain.js: seen_at and seen_mono are the moment
        the earlier of the two questions went out, after any wait for the rate. A higher block with an earlier time, or one block with two
        times or two rounds, is refused; one further behind the other than LAG blocks or SKEW seconds gives its place. The sixth value is the
        pair that answered, as tip_of() needs it; what each told goes into told, before any of them gives its place"""
        def newest(x, i):
            h = x[0]
            if not isinstance(h, dict): raise ValueError("gives no newest block")
            b, t = num(h.get("number"), "a block number"), num(h.get("timestamp"), "a time")
            if not TIMES[0] <= t <= TIMES[1]: raise ValueError("gives a time of block %d that cannot be right" % b)
            return b, t, None if h.get("slotNumber") is None else num(h.get("slotNumber"), "a round"), x.sent, x.came, self.pair[i]
        while True:
            get = lambda i: self.one(i, [("eth_getBlockByNumber", ["latest", False])], lambda x: newest(x, i))
            with ThreadPoolExecutor(2) as ex: x, y = ex.map(get, (0, 1))
            seen_at, seen_mono = min(x[3][0], y[3][0]), min(x[3][1], y[3][1])      # the earlier question: an answer is no older than it
            for z in (x, y): self.told.append({"b": z[0], "slot": z[2], "t": z[1], "s": z[5], "sent": z[3], "came": z[4]})
            if (y[0] - x[0]) * (y[1] - x[1]) < 0 or (x[0] == y[0] and x[1] != y[1]): raise self.differ("the times of their newest blocks")
            if x[0] == y[0] and None not in (x[2], y[2]) and x[2] != y[2]: raise self.differ("the rounds of their newest blocks")
            lo = 0 if x[0] <= y[0] else 1; low, high = (x, y)[lo], (x, y)[1 - lo]
            if high[0] - low[0] <= LAG and abs(high[1] - low[1]) <= SKEW: return low[0], low, high, seen_at, seen_mono, (x[5], y[5])
            with self.lock: self.drop(lo, "is %d blocks behind" % (high[0] - low[0]) if high[0] - low[0] > LAG else "is %d s behind" % abs(high[1] - low[1]))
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
    def blocks(self, a, b, full=False, told=False):                 # told: every header that comes goes into self.told (see tip_of)
        """blocks a..b: [(block, time, slot, author)]; slot is the round (slotNumber) when both servers give it, else None: one server alone is not
        believed. As blocks() in chain.js: whatever comes from a server is kept field by field, call by call, and everything that both
        servers gave is compared before anything is asked again or a server is replaced: a value that
        differs is refused, and so is a field that cannot be read against one that can, or against a missing round. Only then does a server
        that came back short (an answer that did not come, a field that cannot be read, or no round where full needs every round) get a second
        try; at the second miss it gives its place to a server from the pool, of another provider than the one that stays if there is one.
        Both read the same blocks again."""
        bs = list(range(a, b + 1))
        parts = [([("eth_getBlockByNumber", [hex(x), False]) for x in bs], header), ([self.read(GET["proposer"], x) for x in bs], author)]
        misses = {}                                                  # how often a server, itself and not its place, came back short
        while True:
            with ThreadPoolExecutor(2) as ex: (s0, p, w0), (s1, q, w1) = list(ex.map(lambda i: self.side(i, bs, parts, told), (0, 1)))
            if any(differs(x, y) for x, y in zip(p, q)): raise self.differ("blocks %d-%d" % (a, b))
            short = [short_of(p, w0, full), short_of(q, w1, full)]
            if not short[0] and not short[1]:
                out = [(x["b"], x["t"], None if y["slot"] is None else x["slot"], x["author"]) for x, y in zip(p, q)]
                if any(out[i][1] < out[i - 1][1] for i in range(1, len(out))): raise Refused("The times of blocks %d-%d from the RPC go back. MONwin gives no pauses from it." % (a, b))
                return out
            again = False
            for i, s in ((0, s0), (1, s1)):
                if not short[i]: continue
                misses[s] = misses.get(s, 0) + 1
                if misses[s] < 2: again = True
                else:
                    with self.lock:
                        if self.pair[i] is s: self.drop(i, short[i])
            if again: time.sleep(1)
    def side(self, i, bs, parts, told=False):
        """what the server in place i gives about blocks bs, as side() in chain.js: (server, rows, why). The calls go in requests of BATCH as
        before, the headers first: a request that fails takes nothing away from one that came, nor a call that gives an error, no result or
        no answer at all from the other calls of its answer. A row keeps what came for its block, BAD for a field that cannot be read, and no field when its
        call or its request failed; nothing is raised before blocks() has compared both sides."""
        s = self.pair[i]
        if s is None: raise Refused("The public RPC does not answer: %s. Try again in a few minutes." % self.why)
        calls = [c for cs, _ in parts for c in cs]; puts = [(put, k) for cs, put in parts for k in range(len(cs))]
        rows, why, n = [{"b": x} for x in bs], "", min(BATCH, s.rate)
        for k in range(0, len(calls), n):
            try: out = s.post(calls[k:k + n])
            except Exception as e: why = why or str(e); continue
            for j, x in enumerate(out):
                put, at = puts[k + j]; row = rows[at]
                if isinstance(x, Missing): row["why"] = row.get("why") or x.why; continue      # nothing to compare, and the side is short
                f = put(x, bs[at]); w = f.pop("why"); row.update(f); row["why"] = row.get("why") or w
                if told and put is header and (type(f.get("slot")) is int or f.get("slot", 0) is None) and type(f.get("t")) is int:
                    self.told.append({"b": bs[at], "slot": f["slot"], "t": f["t"], "s": s, "sent": out.sent, "came": out.came})
        return s, rows, why

def field(f):
    """a field of an answer, or BAD when it cannot be read"""
    try: return f()
    except (ValueError, TypeError, KeyError, AttributeError): return BAD

def header(h, b):
    """the header of block b, field by field: a header about another block cannot be read at all, a time from before 2017 or after 2100 neither"""
    if not isinstance(h, dict) or field(lambda: num(h.get("number"), "a block number")) != b: return {"t": BAD, "slot": BAD, "why": "gives another block for block %d" % b}
    t = field(lambda: num(h.get("timestamp"), "a time")); slot = None if h.get("slotNumber") is None else field(lambda: num(h["slotNumber"], "a round"))
    if t is not BAD and not TIMES[0] <= t <= TIMES[1]: t = BAD
    return {"t": t, "slot": slot, "why": "gives a time of block %d that cannot be right" % b if t is BAD else "gives a round of block %d that cannot be read" % b if slot is BAD else ""}

def author(x, b):
    """the author of block b, from the staking precompile: an ID from 1 to 2^32 - 1, or BAD"""
    w = field(lambda: words_of(x, "an author"))
    if w is BAD or len(w) != 1 or not 1 <= w[0] < 1 << 32: return {"author": BAD, "why": "gives an author of block %d that cannot be read" % b}
    return {"author": w[0], "why": ""}

def differs(x, y):
    """whether two answers about one block differ in what both gave, as differs() in chain.js; two fields that cannot be read do not differ"""
    for k in ("t", "author", "slot"):
        if k not in x or k not in y: continue                    # a request of one side failed: nothing to compare
        u, v = x[k], y[k]
        if (u is BAD) != (v is BAD): return True                 # one cannot be read, the other can, or is a missing round
        if u is not BAD and u is not None and v is not None and u != v: return True
    return False

def short_of(rows, why, full):
    """why a side came back short, or "" when it gave everything: every field, and with full a round for every block"""
    bad = next((x["why"] for x in rows if x.get("why")), ""); gap = next((x["b"] for x in rows if x.get("slot", 0) is None), None) if full else None
    return why or bad or ("gives no round (slotNumber) for block %d" % gap if gap is not None else "")

def check(blocks, fits):
    """refuses unless every block has its round, the rounds grow, and the author of each block leads its round by fits(round, author)"""
    where = "blocks %d-%d" % (blocks[0][0], blocks[-1][0])
    for i, (b, t, slot, author) in enumerate(blocks):
        if slot is None: raise Refused("The public RPC gives no round (slotNumber) for block %d. Try again in a minute." % b)
        if slot < b or (i and slot <= blocks[i - 1][2]): raise Refused("The rounds of %s from the RPC cannot be right. MONwin gives no pauses from them." % where)
        if not fits(slot, author): raise Refused("The authors of %s do not fit the schedule from the validators that the RPC gives. MONwin gives no pauses from it. Try again in a few minutes." % where)

def unfit(every):
    """two things the servers told of their newest blocks in this reading that cannot both be right, as unfit() in chain.js: (earlier,
    later, at once), or None. A block has a round more for each block more than a lower one; at one block no round is lower than one told
    before it, by the clock that does not jump; two answers whose times overlap give one block one round"""
    told = [o for o in every if o["slot"] is not None]               # an answer without a round says nothing of rounds
    for k, x in enumerate(told):
        for y in told[k + 1:]:
            once = not (x["came"][1] < y["sent"][1] or y["came"][1] < x["sent"][1])
            a, b = (y, x) if not once and y["came"][1] < x["sent"][1] else (x, y)
            lo, hi = (x, y) if x["b"] <= y["b"] else (y, x)
            if (hi["slot"] - lo["slot"] < hi["b"] - lo["b"]) if lo["b"] < hi["b"] else (x["slot"] != y["slot"]) if once else (b["slot"] < a["slot"]): return a, b, once
    return None

def bounds(told, pair, tip, latest, pace, now, fast=None, slow=None):
    """the two bounds of the newest round at the moment now, (time.time(), time.monotonic()), as bounds() in chain.js: (early, late). early:
    the highest round that any server told can have reached, each counted on from the moment its question went out by the larger of the
    two clocks, an answer without a round as round tip of block latest and one round for each block above it; late: round tip counted on
    from the moment when the later of the two servers of pair had first told a round as high, by the smaller of the two clocks; early by
    fast and late by slow, the shortest and the longest length of a round that whole seconds allow (pace for both if not given)"""
    larger = lambda o: max(now[0] - o["sent"][0], now[1] - o["sent"][1])
    fast, slow = fast or pace, slow or pace
    early = max((o["slot"] if o["slot"] is not None else tip + (o["b"] - latest)) + larger(o) / fast for o in told)
    heard = lambda s: min((o for o in told if o["s"] == s and o["slot"] is not None and o["slot"] >= tip), key=lambda o: o["came"][1])
    last = max((heard(s) for s in pair), key=lambda o: o["came"][1])
    return early, tip + min(now[0] - last["came"][0], now[1] - last["came"][1]) / slow

def tip_of(chain, top, H, rnd, head_time):
    """the round and the time of block `latest` (top, from height()), read by its number from both servers, as tipOf() in chain.js:
    (latest, tip, tip_time, seen_at, seen_mono). What a server said of it as its newest block has to be what both give by number, else
    both ask again, once, and a second time the reading is refused; everything the servers told of their newest blocks in this reading
    has to fit with everything else (unfit), so a lower round is never taken; the pair has to be the one that answered height(), else the
    new pair says again; find_pauses calls this last. The newest block is not below block H, and its round and time are no lower than
    those of block H, the round by a round for each block between them"""
    again, none = False, "The public RPC does not answer: "
    while True:
        latest, low, high, seen_at, seen_mono, pair = top
        try: z = chain.blocks(latest, latest, full=True, told=True)[0]
        except Refused as e:
            if str(e).startswith(none): raise Refused("The public RPC does not give the round of its newest block, so there are no pauses at all: " + str(e)[len(none):])
            raise
        bad = unfit(chain.told)
        if bad and bad[2]: raise chain.differ("the rounds of their newest blocks", (bad[0]["s"], bad[1]["s"]))     # the two that told it at once
        if bad: raise Refused("The rounds that the RPC gave for block %d before and for block %d now cannot both be right. MONwin gives no pauses from them. Try again in a minute." % (bad[0]["b"], bad[1]["b"]))
        if tuple(chain.pair) != tuple(pair): top = chain.height(); continue      # a server gave its place: the new pair says again
        if latest < H: raise Refused("The newest block that the RPC gives, %d, is older than block %d, which it gave before. MONwin gives no pauses from that. Try again in a minute." % (latest, H))
        fits = lambda r: r[1] == z[1] and (r[2] is None or r[2] == z[2])
        if fits(low) and (high[0] > latest or fits(high)):
            if z[2] < rnd + (latest - H) or z[1] < head_time: raise Refused("The rounds and times of blocks %d and %d from the RPC cannot be right. MONwin gives no pauses from them." % (H, latest))
            return latest, z[2], z[1], seen_at, seen_mono
        if again: raise Refused("The public RPC gives block %d with two different times or rounds. MONwin gives no pauses from it. Try again in a minute." % latest)
        again = True; top = chain.height()

def find_pauses(network, vid, say=lambda text: None):
    """Everything the page shows, as a dict; pauses: every gap (from, to) between two rounds of the validator that ends after the
    current round. Refused says why there is no answer."""
    chain = Chain(network); say("Reading the validators")
    for tries in range(3):
        top = chain.height(); H = top[0] - BEHIND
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
    if not now.has(vid) and not (nxt and nxt.has(vid)): return {"net": network, "id": vid, "epoch": epoch, "next_known": next_known, "in_set": False}

    say("Finding the current round")
    head = chain.blocks(H - LOOK + 1, H, full=True)                                  # these ten need their rounds: a server without them gives its place
    check(head, lambda r, who: now.leader(r) == who)
    rnd, head_time = head[-1][2], head[-1][1]
    back = None
    for d in BACK:
        x = chain.blocks(H - d, H - d)[0]
        if x[2] is not None: back = x; break
    if back is None: raise Refused("The public RPC gives no rounds (slotNumber) for recent blocks. Try again in a minute.")
    # seconds a round, counted in rounds, not in blocks; every block takes a round of its own, and time goes on: anything else is wrong data
    if rnd - back[2] < H - back[0] or head_time <= back[1] or not 0.01 < (head_time - back[1]) / (rnd - back[2]) < 10:
        raise Refused("The rounds and times of blocks %d and %d from the RPC make no sense. MONwin gives no pauses from them." % (back[0], H))
    pace = (head_time - back[1]) / (rnd - back[2])
    fast, slow = (head_time - back[1] - 1) / (rnd - back[2]), (head_time - back[1] + 1) / (rnd - back[2])   # whole seconds: see chain.js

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
    # the newest block last: the pair that the reading ends with says it, and no server can give its place after it
    latest, tip, tip_time, seen_at, seen_mono = tip_of(chain, top, H, rnd, head_time)
    first, last_start = starts[0], starts[-1]; end = first + EPOCH_BLOCKS if nxt else first

    say("Counting the pauses")
    past = max(0, min(3000, H - ((epoch - 1) * EPOCH_BLOCKS + START_DELAY - 1)))   # to see a pause that is already on, never before this epoch
    mine = now.rounds_of(vid, rnd - past, first)
    if nxt:                                      # a round in doubt about the start of the next epoch is the validator's if it is so by either set
        mine += [r for r in range(first, last_start) if now.leader(r) == vid or nxt.leader(r) == vid] + nxt.rounds_of(vid, last_start, end)
    sset = now if now.has(vid) else nxt; me = next(r for r in sset.rows if r[1] == vid)   # as it counts in this epoch, or in the next one
    return {"net": network, "id": vid, "epoch": epoch, "next_known": next_known, "in_set": True, "head": H, "round": rnd, "pace": pace, "fast": fast, "slow": slow, "head_time": head_time,
            "latest": latest, "told": [dict(o, s=o["s"].url) for o in chain.told], "pair": [s.url for s in chain.pair],   # what bounds() needs
            "tip": tip, "tip_time": tip_time, "seen_at": seen_at, "seen_mono": seen_mono, "starts": starts, "servers": [s.host for s in chain.pair], "stake": me[2] / 1e18, "commission": me[3] / 1e18,
            "known_until": end, "share": me[2] / sset.total, "share_epoch": epoch if sset is now else epoch + 1, "turns": sum(1 for r in mine if r >= rnd),
            "pauses": [(a, b) for a, b in zip(mine, mine[1:]) if b > rnd]}

def main(args):
    """The command line: ID, then the network and the shortest pause in seconds if not the defaults."""
    if not 1 <= len(args) <= 3 or not re.fullmatch(r"[1-9][0-9]{0,8}", args[0]) or (len(args) > 2 and not re.fullmatch(r"[1-9][0-9]{0,4}", args[2])): sys.exit(__doc__)
    vid, net, short = int(args[0]), args[1] if len(args) > 1 else "mainnet", int(args[2]) if len(args) > 2 else 240
    try: r = find_pauses(net, vid, lambda text: print(text + "...", file=sys.stderr))
    except Refused as e: sys.exit(str(e))
    if not r["in_set"]:
        sys.exit("Validator %d is not in the active set of %s that the public RPC gave for epoch %d, so there are no pauses for it. Check the number and the network." % (vid, net, r["epoch"]))
    rnd, tip, pace = r["round"], r["tip"], r["pace"]
    # the dates of the page (dated in page.js): the newest block both servers had and the end of the schedule from 2017 to 2100, else the
    # same refusal as there, before anything is printed
    dates = "The times of the blocks from the RPC cannot be dates. MONwin gives no pauses from them."
    if not all(1.5e9 < t < 4.1e9 for t in (r["tip_time"], r["tip_time"] + (r["known_until"] - tip) * pace)): sys.exit(dates)
    hm = lambda t: dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%H:%M")
    utc = lambda x: hm(r["tip_time"] + (x - tip) * pace)   # the time of the day of round x, from the newest block both servers had, as on the page
    # the two bounds of the newest round when this is printed, as the page counts them: early by the larger of the two clocks since each
    # question of the reading, late by the smaller since the answers that gave the newest block. A pause leaves the list once the early bound
    # is past its end, and the command once it is past its first round; one past its start by the early bound only may have begun
    early, late = bounds(r["told"], r["pair"], tip, r["latest"], pace, (time.time(), time.monotonic()), r["fast"], r["slow"])
    # not on by the forecast, not over, and long enough from the start shown, the first round + CLEAR: the rows of the page. A length of 1 s
    # or more from that start leaves out every pair without a round after it
    lasts = lambda a, b: (b - a - CLEAR) * pace
    ahead = [(a, b) for a, b in r["pauses"] if a + CLEAR > late and b > early and lasts(a, b) >= short]
    good = ahead[:ROWS]
    takes = [p for p in ahead if p[1] - p[0] >= TAKES and p[0] > early][:ROWS]   # the ones for wait-for-pause.sh with NEED, as in the command of the page
    lines = []                                               # printed once all of them are made: a time that is no date prints nothing
    try:
        lines.append("%s, epoch %d: block %d in round %d at %s UTC; the newest block both servers had is in round %d. The schedule is known until about %s UTC."
                     % (net, r["epoch"], r["head"], rnd, hm(r["head_time"]), tip, utc(r["known_until"])))
        lines.append("Validator %d: at most %d of its rounds from block %d until then. %s of %d s and longer ahead by the forecast%s:" % (vid, r["turns"], r["head"], "No pause" if not good else "%d pause%s" % (len(good), "s" * (len(good) > 1)), short, ", the first %d" % ROWS if len(ahead) > ROWS else ""))
        for a, b in good:                                    # when the countdown ends; the length rounded as on the page (Math.round)
            s = int(lasts(a, b) + 0.5); lines.append("  %s UTC  %2d min %02d s  %d-%d%s" % (utc(a + CLEAR), s // 60, s % 60, a, b, "  may have begun" if a + CLEAR <= early else ""))
    except (ValueError, OverflowError, OSError): sys.exit(dates)          # fromtimestamp: a time that is no date after all
    if good: lines.append("These times are a forecast, to the minute. Do not restart by them: wait-for-pause.sh waits for the pause by the round in the log of the node, and your command runs right after it.")
    if (early - late) * pace >= 1: lines.append("The newest round is uncertain by %d s or more. The command leaves out every pause that may have begun by the highest round a server named." % int((early - late) * pace))
    if takes and any(p not in takes for p in good): lines.append("The command holds only pauses whose first round is still ahead by the forecast and that hold %d rounds or more, as wait-for-pause.sh needs with NEED=%d. The script checks them again by the log of the node. Among the pauses of %d s and longer, it holds the first %d such pauses in the order of time." % (TAKES, NEED, short, ROWS))
    # the last lines are the command, or why there is none, both in the words of the page (command() in page.js)
    size = "%d minutes" % (short // 60) if short % 60 == 0 and short > 60 else "%d s" % short
    if takes: lines.append('# %s, validator %d\n{ env NEED=%d bash wait-for-pause.sh "%s" && systemctl restart monad-bft monad-execution monad-rpc; }' % (net, vid, NEED, " ".join("%d-%d" % p for p in takes)))
    elif good: lines.append("No pause of %s or longer has both the %d rounds that wait-for-pause.sh needs with NEED=%d and a first round still ahead by the forecast, so there is no command." % (size, TAKES, NEED))
    else: lines.append("No pause of %s or longer to wait for." % size)
    print("\n".join(lines))

if __name__ == "__main__": main(sys.argv[1:])
