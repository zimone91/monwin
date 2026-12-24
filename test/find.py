"""The Python side of test/chain.test.mjs. Not a test by itself; prints one JSON line.

  python3 -I test/find.py '{"net": "mainnet", "id": 109, "rpc": [...], "by": [...]}'     find_pauses against the pretend RPC
  python3 -I test/find.py '{"net": "mainnet", "cli": ["109"], "rpc": [...], "by": [...]}'   the command line: what it prints, and its exit
  python3 -I test/find.py '{"net": "mainnet", "blocks": [a, b], "rpc": [...], "by": [...]}'   Chain.blocks(a, b) alone
  "since": the block and the round from which the search for a round begins; "rate" and "timeout" in the question set the calls a second (1000 if not given) and the seconds for a whole answer; "fixed" keeps the
  servers in the order given; "back" sets the clock of the computer (time.time, not time.monotonic) so many seconds back once the
  height of the chain is read."""
import json, os, sys
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.dirname(HERE))
import pauses
q = json.loads(sys.argv[1])
pauses.NETWORKS[q["net"]].update(rpc=q["rpc"], by=q["by"], rate=q.get("rate", 1000), since=q.get("since", (0, 0)))
pauses.TIMEOUT = q.get("timeout", getattr(pauses, "TIMEOUT", 15))
if q.get("fixed"): pauses.random.shuffle = lambda x: None           # the servers in the order given
if q.get("back"):
    import time
    class Back:                                                     # the time module, with its clock so many seconds back
        def __getattr__(self, name): return getattr(time, name)
        def time(self): return time.time() - q["back"]
    height = pauses.Chain.height
    def back(self):
        got = height(self); pauses.time = Back(); return got
    pauses.Chain.height = back
if "blocks" in q:
    try: print(json.dumps({"rows": pauses.Chain(q["net"]).blocks(*q["blocks"])}))
    except pauses.Refused as e: print(json.dumps({"error": str(e)}))
    sys.exit()
if "cli" in q:
    import contextlib, io
    out, code, why = io.StringIO(), 0, ""                          # why: the message of a refusal, which goes to stderr
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
        try: pauses.main(q["cli"])
        except SystemExit as e: code = e.code if isinstance(e.code, int) or e.code is None else 1; why = e.code if isinstance(e.code, str) else ""
    print(json.dumps({"out": out.getvalue(), "code": code or 0, "why": why})); sys.exit()
try:
    r = pauses.find_pauses(q["net"], q["id"])
    out = {"inSet": False} if not r["in_set"] else {"inSet": True, "latest": r["latest"], "tip": r["tip"], "tipTime": r["tip_time"], "seenAt": r["seen_at"], "pace": r["pace"], "fast": r["fast"], "slow": r["slow"], "knownUntil": r["known_until"],
                                                    "starts": r["starts"], "share": r["share"], "shareEpoch": r["share_epoch"], "pauses": [{"from": a, "to": b} for a, b in r["pauses"]]}
except pauses.Refused as e: out = {"error": str(e)}
print(json.dumps(out))
