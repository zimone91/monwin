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
again by the log of the node. Do not restart by the times printed here: they are a forecast. The script goes by the round in
that log and runs your command when the pause has begun."""
import bisect, datetime as dt, json, random, re, sys, threading, time, urllib.error, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor

# by: who runs each server, as docs.monad.xyz listed them on 20 December 2026: the Monad Foundation or one of two other providers; two
# servers of different providers are compared where the network has them. least: a set of fewer validators than this is not believed
# (that day the active set had 197 validators on mainnet and 200 on testnet). rate: calls a second to one server, under its limit.
# since: a block and its round, known on 23 December 2026: the search for the round of a later block begins there (see chain.js).
NETWORKS = {
    "mainnet": {"rpc": ["https://rpc.monad.xyz", "https://rpc1.monad.xyz", "https://rpc2.monad.xyz", "https://rpc3.monad.xyz", "https://rpc-mainnet.monadinfra.com"],
                "by": ["Foundation", "Foundation", "other 1", "other 2", "Foundation"], "least": 100, "rate": 15, "since": (133300000, 133461653)},
    "testnet": {"rpc": ["https://testnet-rpc.monad.xyz", "https://rpc-testnet.monadinfra.com"], "by": ["Foundation", "Foundation"], "least": 100, "rate": 15, "since": (90750000, 91420210)}}
STAKING, MULTICALL = "0x0000000000000000000000000000000000001000", "0xcA11bde05977b3631167028862bE2a173976CA11"
GET = {"epoch": "0x757991a8", "consensus": "0xfb29b729", "snapshot": "0xde66a368", "validator": "0x2b6d639a", "proposer": "0xfbacb0be", "aggregate3": "0x82ad56cb"}
EPOCH_BLOCKS, START_DELAY = 50000, 5000              # blocks in an epoch; rounds from its last block to the start of the next one
FIRST, LOOK = 40, 10                                 # blocks whose authors are read together: the first group, which says where the epoch stands, and the two after it
MID = lambda n: n // 2 - 1                           # the one of n blocks in a row, from 0, that has neighbours on both sides
LEAD = LOOK - 1 - MID(LOOK) + MID(FIRST)             # blocks from the first one of the first group to the newest one, besides those of BACK
FURTHER, SPARE = 300000, 2                           # rounds that the search for the first group goes on; seconds that the times of two blocks can hide (see most)
FAST = 0.25                                          # seconds a round at the least, as wait-for-pause.sh counts too: no rule of the protocol says it
STILL, SLOW = 15, 0.6                                # the usual pace: a group of blocks takes STILL seconds at most, and from the first group to another one SLOW seconds
                                                     # a block and STILL more (see find_pauses)
SQUARES = 0.04                                       # the sum of the squares of the shares of the stake, at most: the chance that two rounds have the same leader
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
BACK = (900, 400, 150)                               # blocks from the middle of the first group to that of the newest ten: the first of these that the epoch holds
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
        self.told = []      # what the servers told of their newest blocks in this reading, as told in chain.js: dicts b, t, s, sent, came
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
        """the newest block, as the slower of the two servers has it, as height() in chain.js: (latest, t, seen_at, seen_mono, pair), t the
        time that this server gives for it. seen_at and seen_mono are the moment the earlier of the two questions went out, after any wait
        for the rate. A higher block with an earlier time, or one block with two times, is refused; one further behind the other than LAG
        blocks or SKEW seconds gives its place. pair: the two that answered, as newest() needs them; what each told of its own newest block
        goes into told, before any of them gives its place"""
        def told(x, i):
            h = x[0]
            if not isinstance(h, dict): raise ValueError("gives no newest block")
            b, t = num(h.get("number"), "a block number"), num(h.get("timestamp"), "a time")
            if not TIMES[0] <= t <= TIMES[1]: raise ValueError("gives a time of block %d that cannot be right" % b)
            return {"b": b, "t": t, "s": self.pair[i], "sent": x.sent, "came": x.came}
        while True:
            get = lambda i: self.one(i, [("eth_getBlockByNumber", ["latest", False])], lambda x: told(x, i))
            with ThreadPoolExecutor(2) as ex: x, y = ex.map(get, (0, 1))
            seen_at, seen_mono = min(x["sent"][0], y["sent"][0]), min(x["sent"][1], y["sent"][1])      # the earlier question: an answer is no older than it
            self.told += [x, y]; blocks, seconds = y["b"] - x["b"], y["t"] - x["t"]
            if blocks * seconds < 0 or (blocks == 0 and seconds != 0): raise self.differ("the times of their newest blocks")
            lo = 0 if blocks >= 0 else 1; low = (x, y)[lo]
            if abs(blocks) <= LAG and abs(seconds) <= SKEW: return low["b"], low["t"], seen_at, seen_mono, (x["s"], y["s"])
            with self.lock: self.drop(lo, "is %d blocks behind" % abs(blocks) if abs(blocks) > LAG else "is %d s behind" % abs(seconds))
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
    def blocks(self, a, b):
        """blocks a..b: [{b, t, author}], with t for the first, the middle and the last of them: no other header is read. As blocks() in
        chain.js: whatever comes from a server is kept field by field, call by call, and
        everything that both servers gave is compared before anything is asked again or a server is replaced: a value that differs is refused,
        and so is a field that cannot be read against one that can. Only then does a server that came back short (an answer that did not come,
        or a field that cannot be read) get a second try; at the second miss it gives its place to a server from the pool, of another provider
        than the one that stays if there is one. Both read the same blocks again."""
        bs = list(range(a, b + 1))
        parts = [([a, bs[MID(len(bs))], b], lambda x: ("eth_getBlockByNumber", [hex(x), False]), header), (bs, lambda x: self.read(GET["proposer"], x), author)]
        misses = {}                                                  # how often a server, itself and not its place, came back short
        while True:
            with ThreadPoolExecutor(2) as ex: (s0, p, w0), (s1, q, w1) = list(ex.map(lambda i: self.side(i, bs, parts), (0, 1)))
            if any(differs(x, y) for x, y in zip(p, q)): raise self.differ("blocks %d-%d" % (a, b))
            short = [short_of(p, w0), short_of(q, w1)]
            if not short[0] and not short[1]:
                out = [{k: x[k] for k in ("b", "t", "author") if k in x} for x in p]; told = [x["t"] for x in out if "t" in x]
                if any(y < x for x, y in zip(told, told[1:])): raise Refused("The times of blocks %d-%d from the RPC go back. MONwin gives no pauses from it." % (a, b))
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
    def side(self, i, bs, parts):
        """what the server in place i gives about blocks bs, as side() in chain.js: (server, rows, why). The calls go in requests of BATCH,
        first those for headers, then those for authors: a request that fails takes nothing away from one that came, nor a call that gives an error, no result or
        no answer at all from the other calls of its answer. A row keeps what came for its block, BAD for a field that cannot be read, and no field when its
        call or its request failed; nothing is raised before blocks() has compared both sides."""
        s = self.pair[i]
        if s is None: raise Refused("The public RPC does not answer: %s. Try again in a few minutes." % self.why)
        rows, why, n = [{"b": x} for x in bs], "", min(BATCH, s.rate)
        for asked, call, put in ((of[k:k + n], call, put) for of, call, put in parts for k in range(0, len(of), n)):
            try: out = s.post([call(b) for b in asked])
            except Exception as e: why = why or str(e); continue
            for b, x in zip(asked, out):
                row = rows[b - bs[0]]
                if isinstance(x, Missing): row["why"] = row.get("why") or x.why; continue      # nothing to compare, and the side is short
                f = put(x, b); w = f.pop("why"); row.update(f); row["why"] = row.get("why") or w
        return s, rows, why

def field(f):
    """a field of an answer, or BAD when it cannot be read"""
    try: return f()
    except (ValueError, TypeError, KeyError, AttributeError): return BAD

def header(h, b):
    """the header of block b, field by field: a header about another block cannot be read at all, a time from before 2017 or after 2100 neither"""
    if not isinstance(h, dict) or field(lambda: num(h.get("number"), "a block number")) != b: return {"t": BAD, "why": "gives another block for block %d" % b}
    t = field(lambda: num(h.get("timestamp"), "a time"))
    if t is BAD or not TIMES[0] <= t <= TIMES[1]: return {"t": BAD, "why": "gives a time of block %d that cannot be right" % b}
    return {"t": t, "why": ""}

def author(x, b):
    """the author of block b, from the staking precompile: an ID from 1 to 2^32 - 1, or BAD"""
    w = field(lambda: words_of(x, "an author"))
    if w is BAD or len(w) != 1 or not 1 <= w[0] < 1 << 32: return {"author": BAD, "why": "gives an author of block %d that cannot be read" % b}
    return {"author": w[0], "why": ""}

def differs(x, y):
    """whether two answers about one block differ in what both gave, as differs() in chain.js; two fields that cannot be read do not differ,
    and a field that one side lacks is not compared"""
    return any(k in x and k in y and x[k] != y[k] for k in ("t", "author"))

def short_of(rows, why):
    """why a side came back short, or "" when it gave every field"""
    return why or next((x["why"] for x in rows if x.get("why")), "")

def most(seconds):
    """the most rounds that fit between two blocks whose times are so many seconds apart, at FAST seconds a round and with SPARE seconds
    more, as most() in chain.js"""
    return int((seconds + SPARE) // FAST)

def place(blocks, leads, lo, hi, near=False):
    """the rounds that some blocks in a row can have had, from their authors, as place() in chain.js: each block with least and most, the
    first and the last round that it can stand in, or None when they fit nowhere. Its author leads the round of a block (leads(round,
    author)), each block stands in a later round than the one before it, and no more rounds lie between the first and the last than their
    times allow (reach); every way with the first one in a round from lo to hi counts, however many rounds without a block it needs.
    Two ways that begin further apart than reach are two places: None. near: the search ends that far after the first way found, so it is only
    for blocks that fit no second place (see find_pauses), and a way less than reach before hi is none"""
    n, reach, out, r = len(blocks), most(blocks[-1]["t"] - blocks[0]["t"]), None, lo - 1
    while r < hi:
        r += 1
        if not leads(r, blocks[0]["author"]): continue
        early, late, q = [r], [r] * n, r + 1                         # each block as early as it can stand, and as late
        while len(early) < n and q <= r + reach:
            if leads(q, blocks[len(early)]["author"]): early.append(q)
            q += 1
        if len(early) < n: continue
        q, i = r + reach, n - 1
        while i > 0:
            if leads(q, blocks[i]["author"]): late[i] = q; i -= 1
            q -= 1
        if not out:
            first = r
            if near:
                if r + reach > hi: return None
                hi = r + reach
        if r - first > reach: return None
        out = [dict(x, least=min(x.get("least", a), a), most=max(x.get("most", z), z)) for x, a, z in zip(out or blocks, early, late)]
    return out

def bounds(told, pair, tip, latest, pace, now, fast=None, slow=None):
    """the two bounds of the newest round at the moment now, (time.time(), time.monotonic()), as bounds() in chain.js: (early, late). tip is
    the round of block latest. early: from the highest block that any server told, one round for each block above latest, counted on from
    the moment its question went out by the larger of the two clocks; late: round tip counted on from the moment when the later of the two
    servers of pair had first told a block as high as latest, by the smaller of the two clocks; early by fast and late by slow, the
    shortest and the longest length of a round that whole seconds allow (pace for both if not given)"""
    larger = lambda o: max(now[0] - o["sent"][0], now[1] - o["sent"][1])
    fast, slow = fast or pace, slow or pace
    early = max(tip + (o["b"] - latest) + larger(o) / fast for o in told)
    heard = lambda s: min((o for o in told if o["s"] == s and o["b"] >= latest), key=lambda o: o["came"][1])
    last = max((heard(s) for s in pair), key=lambda o: o["came"][1])
    return early, tip + min(now[0] - last["came"][0], now[1] - last["came"][1]) / slow

def newest(chain, top, H):
    """the ten blocks up to block latest (top, from height()), read by their numbers from both servers, as newest() in chain.js: (latest,
    seen_at, seen_mono, blocks). The time that a server told for block latest as its newest one has to be the one that both give by its
    number, else both ask again, once, and a second time the reading is refused; the pair has to be the one that answered height(), else
    the new pair says again; find_pauses calls this last. The newest block is never below block H"""
    again = False
    while True:
        latest, t, seen_at, seen_mono, pair = top
        if latest < H: raise Refused("The newest block that the RPC gives, %d, is older than block %d, which it gave before. MONwin gives no pauses from that. Try again in a minute." % (latest, H))
        blocks = chain.blocks(latest - LOOK + 1, latest)
        if tuple(chain.pair) != tuple(pair): top = chain.height(); continue      # a server gave its place: the new pair says again
        if blocks[-1]["t"] == t: return latest, seen_at, seen_mono, blocks
        if again: raise Refused("The public RPC gives block %d with two different times. MONwin gives no pauses from it. Try again in a minute." % latest)
        again = True; top = chain.height()

def find_pauses(network, vid, say=lambda text: None):
    """Everything the page shows, as a dict; pauses: every gap (from, to) between two rounds of the validator that ends after the
    newest round. Refused says why there is no answer. The steps are those of findPauses() in chain.js."""
    chain = Chain(network); say("Reading the validators")
    for tries in range(3):
        top = chain.height(); H = top[0] - BEHIND
        epoch, next_known = chain.epoch(H)
        begin = (epoch - 1) * EPOCH_BLOCKS + START_DELAY - 1                       # from this block on, no block belongs to an earlier epoch
        far = next((d for d in BACK if top[0] - d - LEAD >= begin), None)
        if far: break
        if tries == 2: raise Refused("MONwin can read epoch %d once block %d is there, and the newest one is %d. Try again in a minute." % (epoch, begin + BACK[-1] + LEAD, top[0]))
        time.sleep(10)
    border = epoch * EPOCH_BLOCKS - 1                                             # the last block of this epoch
    if next_known != (H >= border): raise Refused("The epoch that the RPC gives does not fit block %d. MONwin gives no pauses from it." % H)
    now = chain.schedule(H, "snapshot" if next_known else "consensus"); nxt = chain.schedule(H, "consensus") if next_known else None
    for s in (now, nxt):
        if s is not None and len(s.rows) < chain.net["least"]:
            raise Refused("The public RPC gave only %d validators in the active set of %s, fewer than the %d that MONwin expects. That is suspiciously small, so there are no pauses from it." % (len(s.rows), network, chain.net["least"]))
    if not now.has(vid) and not (nxt and nxt.has(vid)): return {"net": network, "id": vid, "epoch": epoch, "next_known": next_known, "in_set": False}

    say("Finding the current round")
    def by(sset):
        kept = {}
        def leads(r, who):
            if r not in kept: kept[r] = sset.leader(r)
            return kept[r] == who
        return leads
    ours, theirs = by(now), by(nxt) if nxt else None
    soon, later = "Try again in a few minutes.", "Try again in half an hour, when the next epoch has begun."
    def brisk(blocks, again):
        """a group of blocks that came at the usual pace, as brisk() in chain.js; again: when to try again"""
        seconds = blocks[-1]["t"] - blocks[0]["t"]
        if seconds > STILL: raise Refused("The network stood still or was very slow around block %d: %d blocks took %d s. MONwin gives no pauses now. %s" % (blocks[-1]["b"], len(blocks), seconds, again))
        return blocks
    def placed(blocks, leads, lo, hi, near=False):
        a, z = blocks[0], blocks[-1]
        if most(z["t"] - a["t"]) < len(blocks) - 1: raise Refused("The times of blocks %d-%d from the RPC lie too close together for so many rounds: the clock of a leader may be wrong. MONwin gives no pauses from them. Try again in a minute." % (a["b"], z["b"]))
        out = place(blocks, leads, lo, hi, near)
        if not out: raise Refused("The authors of blocks %d-%d do not fit one place of the schedule from the validators that the RPC gives. MONwin gives no pauses from it. Try again in a few minutes. If it stays so, look for a newer version of MONwin." % (a["b"], z["b"]))
        return out
    # The first group, looked for from the block that the code knows on; all of it is of this epoch. Everything after it goes by the round of its
    # middle block, so it is forty blocks: with the shares of the stake as even as SQUARES asks, they fit no place far from their own, however the
    # rounds without a block lie (see chain.js).
    if sum((r[2] / now.total) ** 2 for r in now.rows) > SQUARES: raise Refused("A few validators hold so much of the stake of %s that the authors of blocks can fit two places of the schedule. MONwin gives no pauses from it. Look for a newer version of MONwin." % network)
    start = top[0] - far - LEAD; b0, r0 = chain.net["since"]; least = start if start < b0 else r0 + (start - b0)
    old = placed(brisk(chain.blocks(start, start + FIRST - 1), soon), ours, least, least + FURTHER, True)[MID(FIRST)]
    if old["least"] != old["most"]: raise Refused("The authors leave block %d in more than one round. MONwin gives no pauses from it. Try again in a minute." % old["b"])
    def seat(blocks, leads):
        """ten more, as seen from the block old, as seat() in chain.js: each block between them took a round, and no more rounds passed than fit
        into the time. The true place is always among those that are tried, so a second one can only take the answer away. At the usual pace the
        newest block is never in an epoch whose set is not known, and far from the end of the schedule"""
        b, t = blocks[0]["b"], blocks[0]["t"]; n, seconds = abs(b - old["b"]), abs(t - old["t"]); m = most(seconds)
        if (b - old["b"]) * (t - old["t"]) < 0 or m < n: raise Refused("The times of blocks %d and %d from the RPC cannot be right. MONwin gives no pauses from them." % (old["b"], b))
        if seconds > SLOW * n + STILL: raise Refused("The network stood still or was very slow between blocks %d and %d: %d blocks took %d s. MONwin gives no pauses now. %s" % (min(b, old["b"]), max(b, old["b"]), n, seconds, soon))
        return placed(blocks, leads, *((old["least"] - m, old["least"] - n) if b < old["b"] else (old["least"] + n, old["least"] + m)))

    # The next epoch begins 5000 rounds after the round of the last block of this one. Where the authors leave more than one round for that
    # block, every start from the first of them to the last is possible.
    if next_known:
        say("Reading the end of the epoch")
        end = seat(brisk(chain.blocks(border - MID(LOOK), border - MID(LOOK) + LOOK - 1), later), ours)[MID(LOOK)]
        starts = [r + START_DELAY for r in sorted({end["least"], end["most"]})]
    # the newest blocks last: the pair that the reading ends with says them, and no server can give its place after it. The next epoch can
    # have begun among them
    latest, seen_at, seen_mono, blocks = newest(chain, top, H)
    ten = seat(brisk(blocks, soon), (lambda r, who: (r < starts[-1] and ours(r, who)) or (r >= starts[0] and theirs(r, who))) if next_known else ours)
    mid, last = ten[MID(LOOK)], ten[-1]; tip, tip_time = last["least"], last["t"]
    # the earliest round in which the next epoch can begin, while its set is not known: every block up to the last one takes a round of its own
    if not next_known: x = last if latest <= border else old; starts = [x["least"] + (border - x["b"]) + START_DELAY]
    # seconds a round, counted in rounds, not in blocks; fast and slow: the shortest and the longest length that whole seconds allow
    seconds = mid["t"] - old["t"]
    pace, fast, slow = seconds / (mid["least"] - old["least"]), (seconds - 1) / (mid["most"] - old["least"]), (seconds + 1) / (mid["least"] - old["least"])
    # the schedule is known up to end: the epoch after the next one can begin there, 50000 rounds after the first possible start of the next one
    first, last_start = starts[0], starts[-1]; end = first + EPOCH_BLOCKS if nxt else first

    say("Counting the pauses")
    mine = now.rounds_of(vid, max(tip - 3000, mid["most"] - (mid["b"] - begin)), first)      # to see a pause that is already on, never before this epoch
    if nxt:                                      # a round in doubt about the start of the next epoch is the validator's if it is so by either set
        mine += [r for r in range(first, last_start) if ours(r, vid) or theirs(r, vid)] + nxt.rounds_of(vid, last_start, end)
    sset = now if now.has(vid) else nxt; me = next(r for r in sset.rows if r[1] == vid)   # as it counts in this epoch, or in the next one
    return {"net": network, "id": vid, "epoch": epoch, "next_known": next_known, "in_set": True, "latest": latest, "tip": tip, "tip_time": tip_time, "pace": pace, "fast": fast, "slow": slow,
            "told": [dict(o, s=o["s"].url) for o in chain.told], "pair": [s.url for s in chain.pair],   # what bounds() needs
            "seen_at": seen_at, "seen_mono": seen_mono, "starts": starts, "servers": [s.host for s in chain.pair], "stake": me[2] / 1e18, "commission": me[3] / 1e18,
            "known_until": end, "share": me[2] / sset.total, "share_epoch": epoch if sset is now else epoch + 1, "turns": sum(1 for r in mine if r >= tip),
            "pauses": [(a, b) for a, b in zip(mine, mine[1:]) if b > tip]}

def main(args):
    """The command line: ID, then the network and the shortest pause in seconds if not the defaults."""
    if not 1 <= len(args) <= 3 or not re.fullmatch(r"[1-9][0-9]{0,8}", args[0]) or (len(args) > 2 and not re.fullmatch(r"[1-9][0-9]{0,4}", args[2])): sys.exit(__doc__)
    vid, net, short = int(args[0]), args[1] if len(args) > 1 else "mainnet", int(args[2]) if len(args) > 2 else 240
    try: r = find_pauses(net, vid, lambda text: print(text + "...", file=sys.stderr))
    except Refused as e: sys.exit(str(e))
    if not r["in_set"]:
        sys.exit("Validator %d is not in the active set of %s that the public RPC gave for epoch %d, so there are no pauses for it. Check the number and the network." % (vid, net, r["epoch"]))
    tip, pace = r["tip"], r["pace"]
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
        lines.append("%s, epoch %d: the newest block both servers had, %d, is in round %d, at %s UTC. The schedule is known until about %s UTC."
                     % (net, r["epoch"], r["latest"], tip, hm(r["tip_time"]), utc(r["known_until"])))
        lines.append("Validator %d: at most %d of its rounds from that block until then. %s of %d s and longer ahead by the forecast%s:" % (vid, r["turns"], "No pause" if not good else "%d pause%s" % (len(good), "s" * (len(good) > 1)), short, ", the first %d" % ROWS if len(ahead) > ROWS else ""))
        for a, b in good:                                    # when the countdown ends; the length rounded as on the page (Math.round)
            s = int(lasts(a, b) + 0.5); lines.append("  %s UTC  %2d min %02d s  %d-%d%s" % (utc(a + CLEAR), s // 60, s % 60, a, b, "  may have begun" if a + CLEAR <= early else ""))
    except (ValueError, OverflowError, OSError): sys.exit(dates)          # fromtimestamp: a time that is no date after all
    if good: lines.append("These times are a forecast, to the minute. Do not restart by them: wait-for-pause.sh goes by the round in the log of the node and runs your command when the pause has begun.")
    if (early - late) * pace >= 1: lines.append("The newest round is uncertain by %d s or more. The command leaves out every pause that may have begun by the highest block a server named." % int((early - late) * pace))
    if takes and any(p not in takes for p in good): lines.append("The command holds only pauses whose first round is still ahead by the forecast and that hold %d rounds or more, as wait-for-pause.sh needs with NEED=%d. The script checks them again by the log of the node. Among the pauses of %d s and longer, it holds the first %d such pauses in the order of time." % (TAKES, NEED, short, ROWS))
    # the last lines are the command, or why there is none, both in the words of the page (command() in page.js)
    size = "%d minutes" % (short // 60) if short % 60 == 0 and short > 60 else "%d s" % short
    if takes: lines.append('# %s, validator %d\nbash \'wait-for-pause.sh\' NEED=%d "PAUSES=%s" "RUN=systemctl restart monad-bft monad-execution monad-rpc"' % (net, vid, NEED, " ".join("%d-%d" % p for p in takes)))
    elif good: lines.append("No pause of %s or longer has both the %d rounds that wait-for-pause.sh needs with NEED=%d and a first round still ahead by the forecast, so there is no command." % (size, TAKES, NEED))
    else: lines.append("No pause of %s or longer to wait for." % size)
    print("\n".join(lines))

if __name__ == "__main__": main(sys.argv[1:])
