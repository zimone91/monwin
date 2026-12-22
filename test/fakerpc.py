"""A pretend Monad RPC for the tests: a true chain made of the real stakes in fixtures.json, and several servers that speak about it.

  python3 -I test/fakerpc.py SCENARIO_JSON      prints "ports A B ..." when every server listens on 127.0.0.1

The chain: epoch, tip, offsets [[first block, rounds minus blocks from there on], ...], now and next ({id: wei added} to the real
stakes), round_seconds (0.3), stranger_authors ({block: id} that every server names as the author). Its last block of the epoch is
epoch * 50000 - 1; from that block on the stakes of the next epoch are fixed (as getEpoch on mainnet shows), and the next epoch begins
5000 rounds after its round.

servers: a list, one per port, each a dict: by (the provider), slots (the newest blocks whose header holds slotNumber, the round;
1500 by default as on most public servers, null for all of them as on one of them), and what is wrong with it: lag (blocks behind the
tip), ignore_block (answers about its newest block whatever block is asked), tamper ({id: wei}), empty, short_multicall, duplicate_ids,
far_id (the last answer of every request has an id one past the last question), stuck_cursor, stale_consensus (its list of the next epoch is the one from before the end of the epoch), batch_limit (larger batches get HTTP 413), redirect (to the server that has trap: true), reverse (answers in reverse
order), dead (HTTP 500), drip (sends its answers one byte a second), bad_slots ({block: round} it gives instead of the true one, null: no slotNumber at all), far (k: for the ten blocks around the last one of
the epoch it gives rounds from k rounds after the true ones on, each led by the true author of its block), no_jsonrpc (answers without
"jsonrpc": "2.0"), time_shift (seconds added to the time of every block), pad (spaces after every answer), bad_times ({block: seconds added to
its time}), flaky_slots ({block: n}: no slotNumber in the first n answers about that block), slow (seconds before every answer),
huge ({bytes, char, header, status}: every answer is that many bytes, the right results with a field filled up with char, "x" by
default; header: with Content-Length; status: 200 by default; an answer that the client breaks off counts in cut of /hits), garble
("digit" or "letter": its answer of Multicall has one hex digit more, or a last character that is no hex digit), fail_headers (an HTTP
status for every request that asks for the header of a block by its number), fail_block ({block: n}: its first n requests that ask
for that block by its number answer HTTP 500), bad_authors ({block: id}
it names as the author), fail_authors (an HTTP status for every request that asks for an author), latest_shift and latest_slot (seconds
and rounds added to its newest block only where it is asked for as "latest"), stale_by_number ([seconds, rounds] taken from its newest
block where it is asked for by its number: an older version of it), old_latest (n: its first n answers for "latest" give an older version
of its newest block, a second earlier and a round lower), new_by_number (n: its first n answers for its newest block asked for by its
number give a newer version, a second later and a round higher), climb ([k, d]: the first time a server is asked for its newest block by
its number, the chain grows by k blocks with only d rounds more, once for all servers), error_items ({block: "error", "null", "badmsg", "omitted" or "both"}:
where the header of that block is asked for by its number, that one call gives an error, no result, an error whose message is no string,
no answer at all, or an error beside the right result, and the other calls of the answer are right; "epoch" for block: the same for every
call of getEpoch), hold_latest (seconds that it keeps back a ready answer that holds its newest block asked for as "latest": the answer says what
the chain was when it was asked), fail_first (n: its first n requests answer HTTP 500), retreat ([n, k]: after its first n answers for
"latest" its newest block is k blocks lower, as a node behind the same address that lags; blocks above it are not there), author_errors
({block: n}: its first n calls for the author of that block give an error, the other calls of the answer are right), first_latest ([n,
k]: its first n answers for "latest" give the round k higher), by_number_slots ({block: [k1, k2, ...]}: its first answer for that block
by its number gives the round k1 higher, the second k2 higher, and so on; then the true one). Default: two good servers. A trap server is not
given to the programs.

GET /offsets?o= sets the offsets anew: the chain then gives other rounds for blocks read before, as a server that changes its mind would.
GET /truth?id=&a=&b= on any port gives the own rounds in [a, b) of the true chain, GET /either?id=&a=&b= those that are own by the set of
this epoch or by that of the next one, either of them, GET /round?b= the true round of block b, GET /time the
time written in the newest block of the true chain, GET /hits how many requests a server got, how many batches it refused, the blocks its
reads of the epoch, the lists and the stakes asked for, and times: [[seconds, calls, User-Agent]] for every request."""
import bisect, functools, http.server, json, os, re, sys, threading, time, urllib.parse
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.dirname(HERE))
import pauses                                                 # draw() of this repository, checked against the network by the tests
SC = json.loads(sys.argv[1]); F = json.load(open(os.path.join(HERE, "fixtures.json")))["epochs"][0]
word = lambda n: format(n % (1 << 256), "064x")
PAGE = 100                                                    # validator IDs on one page of the list, as the public servers give them

class Set:
    def __init__(self, tweak):
        self.rows = [(k, i, int(w) + int(tweak.get(str(i), 0))) for i, k, w in F["validators"]]
        live = sorted(r for r in self.rows if r[2] > 0); self.keys, self.upper, t = live, [], 0
        for r in live: t += r[2]; self.upper.append(t)
        self.total = t
    def leader(self, r): return self.keys[bisect.bisect_right(self.upper, pauses.draw(r) % self.total)][1]

NOW, NEXT = Set(SC.get("now", {})), Set(SC.get("next", {}))
EPOCH, TIP, PACE = SC["epoch"], SC["tip"], SC.get("round_seconds", 0.3)
SEG = sorted(SC["offsets"]); BORDER = EPOCH * 50000 - 1
def round_of(b): return b + SEG[bisect.bisect_right([s[0] for s in SEG], b) - 1][1]
def time_of(b): return 1797600000 + int(round_of(b) * PACE) - 39000000   # seconds, as in the header of block b
CLIMB, CLIMBED = threading.Lock(), []
def climb(k, d):
    """the chain grows by k blocks at once, with only d rounds more: one time only, for all servers"""
    global TIP
    with CLIMB:
        if CLIMBED: return
        CLIMBED.append(1); SEG.append([TIP + 1, round_of(TIP) - TIP + d - k]); SEG.sort(); TIP += k
START = round_of(BORDER) + 5000                               # the first round of the next epoch
def known(b): return b >= BORDER                                # the stakes of the next epoch are fixed from this block on
def true_leader(r): return (NEXT if r >= START and TIP > BORDER else NOW).leader(r)
STRANGER = {int(k): v for k, v in SC.get("stranger_authors", {}).items()}
SERVERS = SC.get("servers") or [{"by": "Foundation"}, {"by": "other"}]

class Server:
    def __init__(self, i, conf): self.i, self.c, self.hits, self.rejected, self.tags, self.times, self.flaky, self.lock, self.cut = i, conf, 0, 0, set(), [], {}, threading.Lock(), 0
    def height(self): return TIP - self.c.get("lag", 0) - getattr(self, "back", 0)
    def block(self, tag):                                     # the block a call speaks of, or None if this server does not have it
        b = self.height() if tag == "latest" or self.c.get("ignore_block") else int(tag, 16)
        return b if b <= self.height() else None
    def rows(self, view, b):
        if self.c.get("empty"): return []
        tamper = {int(k): int(v) for k, v in self.c.get("tamper", {}).items()}
        s = NEXT if view == "consensus" and known(b) and not self.c.get("stale_consensus") else NOW
        return [(k, i, w + tamper.get(i, 0)) for k, i, w in s.rows]
    def call(self, p):
        to, data = p[0]["to"].lower(), p[0]["data"].lower(); sel = data[2:10]; b = self.block(p[1] if len(p) > 1 else "latest")
        if b is None: raise ValueError("block not found")
        if sel in ("757991a8", "fb29b729", "de66a368", "82ad56cb"): self.tags.add(p[1] if len(p) > 1 else "latest")
        if to.endswith("1000"):
            if sel == "757991a8":
                kind = self.c.get("error_items", {}).get("epoch")
                if kind == "error": raise ValueError("no epoch here")              # do_POST makes it an error of this call alone
                if kind == "badmsg": raise BadMessage()
                if kind == "omitted": raise Omitted()
                if kind == "null": return None
                return "0x" + word(EPOCH) + word(1 if known(b) else 0)
            if sel in ("fb29b729", "de66a368"):
                ids = [r[1] for r in self.rows("consensus" if sel == "fb29b729" else "snapshot", b)]; start = int(data[10:74] or "0", 16)
                if self.c.get("stuck_cursor"): return "0x" + word(0) + word(0) + word(96) + word(1) + word(ids[0] if ids else 1)
                part = ids[start:start + PAGE]; done = start + PAGE >= len(ids)
                return "0x" + word(1 if done else 0) + word(start + PAGE) + word(96) + word(len(part)) + "".join(word(x) for x in part)
            if sel == "fbacb0be":
                if int(self.c.get("author_errors", {}).get(str(b), 0)):
                    with self.lock: n = self.flaky.get(("author", b), 0); self.flaky[("author", b)] = n + 1
                    if n < int(self.c["author_errors"][str(b)]): raise ValueError("no author here")       # do_POST makes it an error of this call alone
                return "0x" + word(int(self.c.get("bad_authors", {}).get(str(b), STRANGER.get(b, true_leader(round_of(b))))))
        if to == "0xca11bde05977b3631167028862be2a173976ca11":
            ids = [int(x, 16) for x in re.findall(r"2b6d639a([0-9a-f]{64})", data)]
            cons, snap = {r[1]: r for r in self.rows("consensus", b)}, {r[1]: r for r in self.rows("snapshot", b)}
            items = [validator(i, cons, snap) for i in ids][: max(0, len(ids) - self.c.get("short_multicall", 0))]
            heads, body, at = "", "", 32 * len(items)
            for d in items: item = word(1) + word(64) + word(len(d) // 2) + d; heads += word(at); at += len(item) // 2; body += item
            out = "0x" + word(32) + word(len(items)) + heads + body
            garble = self.c.get("garble")                            # "digit": one hex digit more at the end; "letter": a letter that is no hex digit
            return out + "0" if garble == "digit" else out[:-1] + "g" if garble == "letter" else out
        raise ValueError("unknown call " + data[:10])
    def kind(self, q):                                        # error_items: the form of the call q, or None
        m, p = q.get("method"), q.get("params") or []
        if m == "eth_getBlockByNumber" and p and p[0] != "latest": return self.c.get("error_items", {}).get(str(int(p[0], 16)))
        if m == "eth_call" and p and str(p[0].get("data", "")).lower().startswith("0x757991a8"): return self.c.get("error_items", {}).get("epoch")
        return None
    def answer(self, q):
        m, p = q["method"], q.get("params", [])
        if m == "eth_blockNumber": return hex(self.height())
        if m == "eth_getBlockByNumber":
            if p[0] == "latest" and self.c.get("retreat"):
                with self.lock: n = self.flaky.get("retreat", 0); self.flaky["retreat"] = n + 1
                if n >= self.c["retreat"][0]: self.back = self.c["retreat"][1]
            b = self.block(p[0])
            if b is None: return None
            if p[0] != "latest" and b == self.height() and self.c.get("climb"): climb(*self.c["climb"])     # the answer for b stays as it was
            kind = None if p[0] == "latest" else self.c.get("error_items", {}).get(str(b))
            if kind == "error": raise ValueError("no such block here")             # do_POST makes it an error of this call alone
            if kind == "badmsg": raise BadMessage()
            if kind == "omitted": raise Omitted()
            if kind == "null": return None
            out = {"number": hex(b), "timestamp": hex(time_of(b) + self.c.get("time_shift", 0) + int(self.c.get("bad_times", {}).get(str(b), 0)))}
            reach = self.c.get("slots", 1500)
            if reach is None or b >= self.height() - reach: out["slotNumber"] = hex(round_of(b))
            wrong = {**(far_rounds(self.c["far"]) if "far" in self.c else {}), **{int(k): v for k, v in self.c.get("bad_slots", {}).items()}}
            if b in wrong:
                if wrong[b] is None: out.pop("slotNumber", None)
                else: out["slotNumber"] = wrong[b] if isinstance(wrong[b], str) else hex(wrong[b])      # a string goes as it is: a round that cannot be read
            flaky = int(self.c.get("flaky_slots", {}).get(str(b), 0))
            if flaky:
                with self.lock: n = self.flaky.get(b, 0); self.flaky[b] = n + 1
                if n < flaky: out.pop("slotNumber", None)
            if p[0] == "latest" and self.c.get("old_latest"):
                with self.lock: n = self.flaky.get("latest", 0); self.flaky["latest"] = n + 1
                if n < self.c["old_latest"]:
                    out["timestamp"] = hex(int(out["timestamp"], 16) - 1)
                    if "slotNumber" in out: out["slotNumber"] = hex(int(out["slotNumber"], 16) - 1)
            if p[0] != "latest" and b == self.height() and self.c.get("new_by_number"):
                with self.lock: n = self.flaky.get("by_number", 0); self.flaky["by_number"] = n + 1
                if n < self.c["new_by_number"]:
                    out["timestamp"] = hex(int(out["timestamp"], 16) + 1)
                    if "slotNumber" in out: out["slotNumber"] = hex(int(out["slotNumber"], 16) + 1)
            if p[0] == "latest" and self.c.get("first_latest") and "slotNumber" in out:
                with self.lock: n = self.flaky.get("first_latest", 0); self.flaky["first_latest"] = n + 1
                if n < self.c["first_latest"][0]: out["slotNumber"] = hex(int(out["slotNumber"], 16) + self.c["first_latest"][1])
            if p[0] != "latest" and str(b) in self.c.get("by_number_slots", {}) and "slotNumber" in out:
                with self.lock: n = self.flaky.get(("by_number", b), 0); self.flaky[("by_number", b)] = n + 1
                ks = self.c["by_number_slots"][str(b)]
                if n < len(ks): out["slotNumber"] = hex(int(out["slotNumber"], 16) + ks[n])
            shift, more = (self.c.get("latest_shift", 0), self.c.get("latest_slot", 0)) if p[0] == "latest" else (-self.c.get("stale_by_number", [0, 0])[0], -self.c.get("stale_by_number", [0, 0])[1]) if b == self.height() else (0, 0)
            out["timestamp"] = hex(int(out["timestamp"], 16) + shift)
            if "slotNumber" in out and more: out["slotNumber"] = hex(int(out["slotNumber"], 16) + more)
            return out
        if m == "eth_call": return self.call(p)
        raise ValueError(m)

class BadMessage(Exception): """error_items "badmsg": the call gives an error whose message is an object, not a string"""
class Omitted(Exception): """error_items "omitted": the answer leaves the call out"""

@functools.lru_cache(None)
def far_rounds(k):                                            # rounds that the authors of the ten blocks around the border lead, far ahead
    out, r = {}, round_of(BORDER - 4) + k
    for b in range(BORDER - 4, BORDER + 6):
        who = STRANGER.get(b, true_leader(round_of(b)))
        while NOW.leader(r) != who: r += 1
        out[b] = r; r += 1
    return out

def validator(i, cons, snap):
    key = (cons.get(i) or snap.get(i) or ("02" + "00" * 32,))[0]
    c, s = (cons[i][2] if i in cons else 0), (snap[i][2] if i in snap else 0)
    return "".join(word(x) for x in [0, 0, c, 0, 9 * 10**16, 0, c, 9 * 10**16, s, 9 * 10**16, 384, 480]) + word(33) + key.ljust(128, "0") + word(0)

def handler(srv):
    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a): pass
        def reply(self, obj, code=200, more=(), drip=False):
            b = json.dumps(obj).encode() + b" " * srv.c.get("pad", 0); self.send_response(code); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(b)))
            for k, v in more: self.send_header(k, v)
            self.end_headers()
            if not drip: return self.wfile.write(b)
            for i in range(len(b)): self.wfile.write(b[i:i + 1]); self.wfile.flush(); time.sleep(1)
        def do_POST(self):
            srv.hits += 1; qs = json.loads(self.rfile.read(int(self.headers["Content-Length"]))); one = not isinstance(qs, list); qs = [qs] if one else qs
            srv.times.append([time.monotonic(), len(qs), self.headers.get("User-Agent", ""), time.time()])      # the last: the clock of this computer
            if srv.hits <= srv.c.get("fail_first", 0): return self.reply({"error": "down"}, 500)
            if srv.c.get("slow"): time.sleep(srv.c["slow"])
            if srv.c.get("huge"): return self.huge(qs, srv.c["huge"])
            if srv.c.get("dead"): return self.reply({"error": "down"}, 500)
            if srv.c.get("redirect"): return self.reply({}, 307, [("Location", TRAP)])
            if len(qs) > srv.c.get("batch_limit", 1000): srv.rejected += 1; return self.reply({"error": "batch too large"}, 413)
            if srv.c.get("fail_authors") and any(str(q.get("params", [{}])[0].get("data", "")).lower().startswith("0xfbacb0be") for q in qs if q.get("method") == "eth_call"):
                return self.reply({"error": "down"}, srv.c["fail_authors"])
            if srv.c.get("fail_headers") and any(q.get("method") == "eth_getBlockByNumber" and q.get("params", ["latest"])[0] != "latest" for q in qs):
                return self.reply({"error": "down"}, srv.c["fail_headers"])
            asked = {int(q["params"][0], 16) for q in qs if q.get("method") == "eth_getBlockByNumber" and (q.get("params") or ["latest"])[0] != "latest"}
            for b, n in srv.c.get("fail_block", {}).items():
                if int(b) in asked:
                    with srv.lock: k = srv.flaky.get(("fail", b), 0); srv.flaky[("fail", b)] = k + 1
                    if k < n: return self.reply({"error": "down"}, 500)
            out = []
            for q in qs:
                try: out.append({"jsonrpc": "2.0", "id": q["id"], "result": srv.answer(q)})
                except Omitted: pass
                except BadMessage: out.append({"jsonrpc": "2.0", "id": q["id"], "error": {"code": -32000, "message": {"toString": None}}})
                except Exception as e: out.append({"jsonrpc": "2.0", "id": q["id"], "error": {"code": -32000, "message": str(e)}})
                if srv.kind(q) == "both" and out and out[-1]["id"] == q["id"] and out[-1].get("result") is not None: out[-1]["error"] = {"code": -32000, "message": "an error beside the result"}
            if srv.c.get("duplicate_ids") and len(out) > 1: out[1]["id"] = out[0]["id"]
            if srv.c.get("far_id") and out: out[-1]["id"] = len(qs)
            if srv.c.get("no_jsonrpc"):
                for x in out: del x["jsonrpc"]
            if srv.c.get("reverse"): out.reverse()
            if srv.c.get("hold_latest") and any(q.get("method") == "eth_getBlockByNumber" and (q.get("params") or [None])[0] == "latest" for q in qs):
                time.sleep(srv.c["hold_latest"])
            self.reply(out[0] if one else out, drip=srv.c.get("drip", False))
        def huge(self, qs, h):
            ch = h.get("char", "x"); base = json.dumps([{"jsonrpc": "2.0", "id": q.get("id"), "result": "0x7", "pad": ""} for q in qs], ensure_ascii=False).encode()
            fill = (h["bytes"] - len(base)) // len(ch.encode()); body = base.replace(b'"pad": ""', b'"pad": "' + (ch * fill).encode() + b'"', 1)
            self.send_response(h.get("status", 200)); self.send_header("Content-Type", "application/json")
            if h.get("header"): self.send_header("Content-Length", str(len(body)))
            self.end_headers(); self.close_connection = True                     # without Content-Length the answer ends with the connection
            try:
                for i in range(0, len(body), 65536): self.wfile.write(body[i:i + 65536])
            except OSError: srv.cut += 1
        def do_GET(self):
            global TIP
            u = urllib.parse.urlparse(self.path); q = urllib.parse.parse_qs(u.query)
            if u.path == "/settip": TIP = int(q["b"][0]); return self.reply({"tip": TIP})      # the chain grows: every server sees the new newest block
            if u.path == "/offsets": SEG[:] = sorted(json.loads(q["o"][0])); return self.reply({"offsets": SEG})
            if u.path == "/hits": return self.reply({"hits": srv.hits, "rejected": srv.rejected, "tags": sorted(srv.tags), "times": srv.times, "cut": srv.cut})
            if u.path == "/round": return self.reply({"round": round_of(int(q["b"][0]))})
            if u.path == "/time": return self.reply({"time": time_of(TIP)})
            i, a, b = int(q["id"][0]), int(q["a"][0]), int(q["b"][0])
            if u.path == "/either": return self.reply({"own": [r for r in range(a, b) if i in (NOW.leader(r), NEXT.leader(r))]})
            self.reply({"own": [r for r in range(a, b) if true_leader(r) == i], "start": START, "border_round": round_of(BORDER)})
    return H

servers = [(Server(i, c), http.server.ThreadingHTTPServer(("127.0.0.1", 0), None)) for i, c in enumerate(SERVERS)]
for s, h in servers: h.RequestHandlerClass = handler(s)
TRAP = next((f"http://127.0.0.1:{h.server_address[1]}/" for s, h in servers if s.c.get("trap")), "http://127.0.0.1:9/")
for s, h in servers[1:]: threading.Thread(target=h.serve_forever, daemon=True).start()
print("ports", *[h.server_address[1] for s, h in servers], flush=True); servers[0][1].serve_forever()
