"""A pretend Monad RPC for the tests: a true chain made of the real stakes in fixtures.json, and what the servers say about it.

  python3 -I test/fakerpc.py SCENARIO_JSON      prints "port N" when it listens on 127.0.0.1:N

GET /truth?id=&a=&b= gives the own rounds in [a, b) of the true chain, to check every pause a program gives.
A scenario: epoch, next_known, tip, offsets [[first block, rounds minus blocks from there on], ...], now and next ({id: wei added}),
and what goes wrong: stale_consensus, tamper ({id: wei}), empty, ghost_authors ({block: id}), short_multicall, stuck_cursor, duplicate_ids."""
import bisect, http.server, json, os, re, sys, urllib.parse
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.dirname(HERE))
import pauses                                                 # draw() of this repository, checked against the network by the tests
SC = json.loads(sys.argv[1]); F = json.load(open(os.path.join(HERE, "fixtures.json")))["epochs"][0]
word = lambda n: format(n % (1 << 256), "064x")

class Set:
    def __init__(self, tweak):
        rows = [(k, i, int(w) + int(tweak.get(str(i), 0))) for i, k, w in F["validators"]]
        self.rows = sorted(r for r in rows if r[2] > 0); self.upper, t = [], 0
        for r in self.rows: t += r[2]; self.upper.append(t)
        self.total = t
    def leader(self, r): return self.rows[bisect.bisect_right(self.upper, pauses.draw(r) % self.total)][1]

NOW, NEXT = Set(SC.get("now", {})), Set(SC.get("next", {}))
EPOCH, KNOWN, TIP = SC["epoch"], SC["next_known"], SC["tip"]
SEG = sorted(SC["offsets"])
def round_of(b): return b + SEG[bisect.bisect_right([s[0] for s in SEG], b) - 1][1]
BORDER = EPOCH * 50000 - 1; START = round_of(BORDER) + 5000
def true_leader(r): return (NEXT if KNOWN and r >= START else NOW).leader(r)
GHOST = {int(k): v for k, v in SC.get("ghost_authors", {}).items()}

def served(view):                                             # the set and the stakes a server gives for a view
    if SC.get("empty"): return []
    rows = NOW.rows if view == "snapshot" or not KNOWN or SC.get("stale_consensus") else NEXT.rows
    tamper = {int(k): int(v) for k, v in SC.get("tamper", {}).items()}
    return [(k, i, w + tamper.get(i, 0)) for k, i, w in rows]

def validator(i, cons, snap):
    key = (cons.get(i) or snap.get(i) or ("02" + "00" * 32,))[0]
    c, s = (cons[i][2] if i in cons else 0), (snap[i][2] if i in snap else 0)
    return "".join(word(x) for x in [0, 0, c, 0, 9 * 10**16, 0, c, 9 * 10**16, s, 9 * 10**16, 384, 480]) + word(33) + key.ljust(128, "0") + word(0)

def call(p):
    to, data, block = p[0]["to"].lower(), p[0]["data"].lower(), p[1]; sel = data[2:10]
    if to.endswith("1000"):
        if sel == "757991a8": return "0x" + word(EPOCH) + word(KNOWN)
        if sel in ("fb29b729", "de66a368"):
            rows = served("consensus" if sel == "fb29b729" else "snapshot")
            if SC.get("stuck_cursor"): return "0x" + word(0) + word(0) + word(96) + word(1) + word(rows[0][1] if rows else 1)
            return "0x" + word(1) + word(0) + word(96) + word(len(rows)) + "".join(word(r[1]) for r in rows)
        if sel == "fbacb0be": b = int(block, 16); return "0x" + word(GHOST.get(b, true_leader(round_of(b))))
    if to == "0xca11bde05977b3631167028862be2a173976ca11":
        ids = [int(x, 16) for x in re.findall(r"2b6d639a([0-9a-f]{64})", data)]
        cons, snap = {r[1]: r for r in served("consensus")}, {r[1]: r for r in served("snapshot")}
        items = [validator(i, cons, snap) for i in ids][: max(0, len(ids) - SC.get("short_multicall", 0))]
        heads, body, at = "", "", 32 * len(items)
        for d in items: item = word(1) + word(64) + word(len(d) // 2) + d; heads += word(at); at += len(item) // 2; body += item
        return "0x" + word(32) + word(len(items)) + heads + body
    raise ValueError("unknown call " + data[:10])

def answer(q):
    m, p = q["method"], q.get("params", [])
    if m == "eth_blockNumber": return hex(TIP)
    if m == "eth_getBlockByNumber": b = int(p[0], 16); return {"number": p[0], "timestamp": hex(1797600000 + int(round_of(b) * 0.3) - 39000000)}
    if m == "eth_call": return call(p)
    raise ValueError(m)

class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def reply(self, obj):
        b = json.dumps(obj).encode(); self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_POST(self):
        qs = json.loads(self.rfile.read(int(self.headers["Content-Length"]))); one = not isinstance(qs, list); qs = [qs] if one else qs; out = []
        for q in qs:
            try: out.append({"jsonrpc": "2.0", "id": q["id"], "result": answer(q)})
            except Exception as e: out.append({"jsonrpc": "2.0", "id": q["id"], "error": {"code": -32000, "message": str(e)}})
        if SC.get("duplicate_ids") and len(out) > 1: out[1]["id"] = out[0]["id"]
        self.reply(out[0] if one else out)
    def do_GET(self):
        q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query); i, a, b = int(q["id"][0]), int(q["a"][0]), int(q["b"][0])
        self.reply({"own": [r for r in range(a, b) if true_leader(r) == i], "start": START})
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H); print("port", server.server_address[1], flush=True); server.serve_forever()
