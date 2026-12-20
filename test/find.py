"""The Python side of test/chain.test.mjs. Not a test by itself; prints one JSON line.

  python3 -I test/find.py '{"net": "mainnet", "id": 109, "rpc": [...], "by": [...]}'     find_pauses against the pretend RPC"""
import json, os, sys
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.dirname(HERE))
import pauses
q = json.loads(sys.argv[1])
pauses.NETWORKS[q["net"]].update(rpc=q["rpc"], by=q["by"], rate=1000)
try:
    r = pauses.find_pauses(q["net"], q["id"])
    out = {"inSet": False} if not r["in_set"] else {"inSet": True, "round": r["round"], "head": r["head"], "pace": r["pace"], "knownUntil": r["known_until"],
                                                    "starts": r["starts"], "pauses": [{"from": a, "to": b} for a, b in r["pauses"]]}
except pauses.Refused as e: out = {"error": str(e)}
print(json.dumps(out))
