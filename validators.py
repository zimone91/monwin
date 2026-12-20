#!/usr/bin/env python3
"""python3 validators.py [folder]      Writes the names for the page: validators-mainnet.json and validators-testnet.json.

The Monad Foundation publishes a list of all validators. The address and the place of every node are in it, so do not put it on a site
as it is. This script takes the time of the list and the expected version, and for every ID the name and whether the node runs that
version: true, false, or nothing if the Foundation does not see it. All the rest stays out.

On a site, run it every five minutes. The page stops showing the version when the list is older than half an hour. If the Foundation's
server does not answer, the answer looks different from what we know, or it is older than the file, the old file stays. Two runs at
the same time do not spoil it: the second one waits for the first. Needs Python 3 and nothing else."""
import json, os, re, sys, tempfile, time, unicodedata, urllib.request

SOURCE = "https://bucket.monadinfra.com/validator-data/%s.json"
LONGEST = 40                                                                        # characters in a name
BLANK = "ᅟᅠ⠀ㅤﾠ"                                            # letters that look like nothing
ELSE = {"no_info", "out_of_sync", "proposing_timeout", "decommissioned"}            # reasons that say nothing about the version
SINCE = 1735689600                                                                  # 1 January 2025: a list cannot be older
VERSION = re.compile(r"\d{1,4}\.\d{1,4}\.\d{1,4}(-[0-9A-Za-z][0-9A-Za-z.-]{0,15})?(\+[0-9A-Za-z][0-9A-Za-z.-]{0,15})?")   # semver: 0.17.1, 0.17.1-rc.2
# an address in a name: IPv4, IPv6, or a host with a port; such a name is written empty, it may be where a node is
ADDRESS = re.compile(r"(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])|(?<![\w:])(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}(?![\w:])|[\w-]+(?:\.[\w-]+)+:\d{1,5}\b")


def clean(text):
    """A name is text from a stranger: one line, no control or direction characters, not too long, and a key is no name."""
    out, marks = [], 0
    for c in unicodedata.normalize("NFC", text if isinstance(text, str) else ""):
        kind = unicodedata.category(c)
        marks = marks + 1 if kind in ("Mn", "Me") else 0                            # accents piled up would reach into other lines
        if c.isspace() or c in BLANK: out.append(" ")
        elif kind not in ("Cc", "Cf", "Cs", "Co") and marks <= 2: out.append(c)
    text = " ".join("".join(out).split())
    if re.fullmatch(r"(0x)?[0-9a-fA-F]{40,}", text) or ADDRESS.search(text): return ""
    return text if len(text) <= LONGEST else text[:LONGEST - 1].rstrip() + "…"


def current(row):
    """Does the node run the expected version? None if the Foundation has no metrics of it or gives a reason we do not know."""
    state = row.get("compliance") or {}
    codes = {x.get("code") for x in state.get("reasons") or [] if isinstance(x, dict)}
    if (row.get("metrics") or {}).get("has_metrics") is not True: return None
    if "wrong_version" in codes: return False
    if codes - ELSE: return None                                                    # a reason we do not know, even next to green
    return True if state.get("status") == "green" or codes else None


def cut(data, network):
    """The small list. Only what is named here gets into it."""
    if not isinstance(data, dict) or not isinstance(data.get("validators"), list): raise ValueError("this is not the list we know")
    at, version, out = data.get("generated_at_ts"), data.get("expected_version"), {}
    if data.get("network") != network or type(at) is not int or not SINCE <= at <= time.time() + 3600 or not isinstance(version, str) or not VERSION.fullmatch(version):
        raise ValueError("this is not the list we know")
    for row in data["validators"]:
        if not isinstance(row, dict): raise ValueError("this is not the list we know")
        state = current(row)
        if type(row.get("id")) is int: out[row["id"]] = [clean(row.get("name"))] + ([] if state is None else [state])
    if len(out) < 100: raise ValueError("only %d validators in the list" % len(out))
    return {"at": at, "expected": version, "validators": out}


def write(path, data):
    """In one step, so that nobody reads half a file, through a file of its own name, so that two writers do not meet; never an older list."""
    try:
        with open(path, encoding="utf-8") as f: held = json.load(f).get("at")
    except (OSError, ValueError, AttributeError): held = None
    if type(held) is int and held > data["at"]: raise ValueError("the list is older than the file")
    fd, new = tempfile.mkstemp(dir=os.path.dirname(path) or ".", prefix=".validators-", suffix=".new")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f: json.dump(data, f, ensure_ascii=False, separators=(",", ":")); f.flush(); os.fsync(f.fileno())
        os.chmod(new, 0o644); os.replace(new, path)
    except BaseException:
        if os.path.exists(new): os.unlink(new)
        raise


def main(folder):
    failed = 0
    try:
        import fcntl                                                                # one run at a time: the second waits for the first
        lock = os.open(folder, os.O_RDONLY); fcntl.flock(lock, fcntl.LOCK_EX)
    except (ImportError, OSError): lock = None                                     # no lock where there is no flock; a missing folder fails below, with a message
    for network in ("mainnet", "testnet"):
        try:
            request = urllib.request.Request(SOURCE % network, headers={"User-Agent": "monwin"})
            with urllib.request.urlopen(request, timeout=20) as answer: data = json.loads(answer.read(8_000_000))
            write(os.path.join(folder, "validators-%s.json" % network), cut(data, network))
        except Exception as e:
            failed = 1
            print("%s: no new list, the old one stays. %s: %s" % (network, type(e).__name__, str(e)[:100]), file=sys.stderr)
    if lock is not None: os.close(lock)
    return failed


if __name__ == "__main__":
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.abspath(__file__))))
