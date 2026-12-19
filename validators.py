#!/usr/bin/env python3
"""python3 validators.py [folder]      Writes the names for the page: validators-mainnet.json and validators-testnet.json.

The Monad Foundation publishes a list of all validators. The address and the place of every node are in it, so do not put it on a site
as it is. This script takes the time of the list and the expected version, and for every ID the name and whether the node runs that
version: true, false, or nothing if the Foundation does not see it. All the rest stays out.

On a site, run it every five minutes. The page stops showing the version when the list is older than half an hour. If the Foundation's
server does not answer, or the answer looks different from what we know, the old file stays. Needs Python 3 and nothing else."""
import json, os, re, sys, unicodedata, urllib.request

SOURCE = "https://bucket.monadinfra.com/validator-data/%s.json"
LONGEST = 40                                                                        # characters in a name
BLANK = "ᅟᅠ⠀ㅤﾠ"                                            # letters that look like nothing
ELSE = {"no_info", "out_of_sync", "proposing_timeout", "decommissioned"}            # reasons that say nothing about the version


def clean(text):
    """A name is text from a stranger: one line, no control or direction characters, not too long, and a key is no name."""
    out, marks = [], 0
    for c in unicodedata.normalize("NFC", text if isinstance(text, str) else ""):
        kind = unicodedata.category(c)
        marks = marks + 1 if kind in ("Mn", "Me") else 0                            # accents piled up would reach into other lines
        if c.isspace() or c in BLANK: out.append(" ")
        elif kind not in ("Cc", "Cf", "Cs", "Co") and marks <= 2: out.append(c)
    text = " ".join("".join(out).split())
    if re.fullmatch(r"(0x)?[0-9a-fA-F]{40,}", text): return ""
    return text if len(text) <= LONGEST else text[:LONGEST - 1].rstrip() + "…"


def current(row):
    """Does the node run the expected version? None if the Foundation has no metrics of it or gives a reason we do not know."""
    state = row.get("compliance") or {}
    codes = {x.get("code") for x in state.get("reasons") or []}
    if (row.get("metrics") or {}).get("has_metrics") is not True: return None
    if "wrong_version" in codes: return False
    return True if state.get("status") == "green" or (codes and codes <= ELSE) else None


def cut(data, network):
    """The small list. Only what is named here gets into it."""
    at, version, out = data["generated_at_ts"], data["expected_version"], {}
    if data["network"] != network or type(at) is not int or not re.fullmatch(r"\d+\.\d+\.\d+[\w.+-]{0,16}", version):
        raise ValueError("this is not the list we know")
    for row in data["validators"]:
        state = current(row)
        if type(row.get("id")) is int: out[row["id"]] = [clean(row.get("name"))] + ([] if state is None else [state])
    if len(out) < 100: raise ValueError("only %d validators in the list" % len(out))
    return {"at": at, "expected": version, "validators": out}


def write(path, data):
    """In one step, so that nobody reads half a file."""
    with open(path + ".new", "w", encoding="utf-8") as f: json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    os.chmod(path + ".new", 0o644)
    os.replace(path + ".new", path)


def main(folder):
    failed = 0
    for network in ("mainnet", "testnet"):
        try:
            request = urllib.request.Request(SOURCE % network, headers={"User-Agent": "monwin"})
            with urllib.request.urlopen(request, timeout=20) as answer: data = json.loads(answer.read(8_000_000))
            write(os.path.join(folder, "validators-%s.json" % network), cut(data, network))
        except Exception as e:
            failed = 1
            print("%s: no new list, the old one stays. %s: %s" % (network, type(e).__name__, str(e)[:100]), file=sys.stderr)
    return failed


if __name__ == "__main__":
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.abspath(__file__))))
