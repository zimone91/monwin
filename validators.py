#!/usr/bin/env python3
"""python3 validators.py [folder]      Writes the names for the page: validators-mainnet.json and validators-testnet.json.

The Monad Foundation publishes a list of all validators. The address and the place of every node are in it, so do not put it on a site
as it is. This script takes the time of the list and the expected version, and for every ID the name and whether the node runs that
version: true, false, or nothing if the Foundation does not see it. All the rest stays out.

On a site, run it every five minutes. The page stops showing the version when the list is older than half an hour. If the Foundation's
server does not answer in time, the answer looks different from what we know, or it is older than the file, the old file stays. A run
that finds another one writing stops at once and writes nothing. Needs Python 3 on Linux or macOS and nothing else."""
import fcntl, json, os, re, sys, tempfile, threading, time, unicodedata, urllib.request

SOURCE = "https://bucket.monadinfra.com/validator-data/%s.json"
LONGEST, LONG = 40, 200                                                             # characters in a name; a text longer than LONG is no name
BLANK = "ᅟᅠ⠀ㅤﾠ"                                            # letters that look like nothing
ELSE = {"no_info", "out_of_sync", "proposing_timeout", "decommissioned"}            # reasons that say nothing about the version
SINCE = 1735689600                                                                  # 1 January 2025: a list cannot be older
WAIT = 30                                                                           # seconds for a whole answer of the Foundation's server
VERSION = re.compile(r"\d{1,4}\.\d{1,4}\.\d{1,4}(-[0-9A-Za-z][0-9A-Za-z.-]{0,15})?(\+[0-9A-Za-z][0-9A-Za-z.-]{0,15})?")   # semver: 0.17.1, 0.17.1-rc.2
# an address in a name: four numbers with dots anywhere, also right after a dot or before one, so also in a longer row of them; IPv6,
# also right after or before an underscore (Node_2001:db8::1, Node_::1); a host with a letter in it and a port of any length, Node:1
# too, also with a letter or an underscore right after the port (node.example.org:9_admin). Such a name is written empty: it may say
# where a node is, and a name that only looks like that loses little. The version may not hold one either.
ADDRESS = re.compile(r"(?<!\d)(?:\d{1,3}\.){3}\d{1,3}(?!\d)|(?<![0-9A-Za-z:])(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}(?![0-9A-Za-z:])|(?=[\w.-]*[A-Za-z])[\w-]+(?:\.[\w-]+)*\.?:\d{1,5}(?!\d)")


def clean(text):
    """A name is text from a stranger: one line, no control or direction characters, not too long, and a key is no name."""
    if not isinstance(text, str) or len(text) > LONG: return ""                     # before any search: a long text would hold the run, and the lock
    out, marks = [], 0
    for c in unicodedata.normalize("NFC", text):
        kind = unicodedata.category(c)
        marks = marks + 1 if kind in ("Mn", "Me") else 0                            # accents piled up would reach into other lines
        if c.isspace() or c in BLANK: out.append(" ")
        elif kind not in ("Cc", "Cf", "Cs", "Co") and marks <= 2: out.append(c)
    text = " ".join("".join(out).split())
    if re.fullmatch(r"(0x)?[0-9a-fA-F]{40,}", text) or ADDRESS.search(text): return ""
    return text if len(text) <= LONGEST else text[:LONGEST - 1].rstrip() + "…"


def current(row):
    """Does the node run the expected version? None if the Foundation has no metrics of it, gives a reason we do not know, or the
    answer has a shape we do not know: a field of another kind than we know is no missing field."""
    state, metrics = row.get("compliance"), row.get("metrics")
    if not isinstance(state, dict) or not isinstance(metrics, dict) or metrics.get("has_metrics") is not True: return None
    reasons, status = state.get("reasons"), state.get("status")
    if reasons is None: reasons = []                                                # no reasons; false, 0, "" or {} are no list
    if not isinstance(reasons, list) or not all(isinstance(x, dict) and isinstance(x.get("code"), str) for x in reasons): return None
    if status is not None and not isinstance(status, str): return None
    codes = {x["code"] for x in reasons}
    if "wrong_version" in codes: return False
    if codes - ELSE: return None                                                    # a reason we do not know, even next to green
    return True if status == "green" or codes else None


def cut(data, network):
    """The small list. Only what is named here gets into it."""
    if not isinstance(data, dict) or not isinstance(data.get("validators"), list): raise ValueError("this is not the list we know")
    at, version, out = data.get("generated_at_ts"), data.get("expected_version"), {}
    if (data.get("network") != network or type(at) is not int or not SINCE <= at <= time.time() + 3600 or not isinstance(version, str)
            or not VERSION.fullmatch(version) or ADDRESS.search(version)): raise ValueError("this is not the list we know")
    for row in data["validators"]:
        if not isinstance(row, dict): raise ValueError("this is not the list we know")
        i, state = row.get("id"), current(row)
        if type(i) is not int or not 0 < i < 1 << 32: continue
        out[i] = [""] if i in out else [clean(row.get("name"))] + ([] if state is None else [state])     # an ID that comes twice: no name is surely its own
    if len(out) < 100: raise ValueError("only %d validators in the list" % len(out))
    return {"at": at, "expected": version, "validators": out}


def write(path, data):
    """In one step, so that nobody reads half a file, through a file of its own name, so that two writers do not meet; never an older list."""
    try:                                                                            # no file, or a broken one: written anew. One that cannot be read: kept
        with open(path, encoding="utf-8") as f: held = json.load(f).get("at")
    except (FileNotFoundError, ValueError, AttributeError): held = None
    if type(held) is int and held > data["at"]: raise ValueError("the list is older than the file")
    fd, new = tempfile.mkstemp(dir=os.path.dirname(path) or ".", prefix=".validators-", suffix=".new")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f: json.dump(data, f, ensure_ascii=False, separators=(",", ":")); f.flush(); os.fsync(f.fileno())
        os.chmod(new, 0o644); os.replace(new, path)
    except BaseException:
        if os.path.exists(new): os.unlink(new)
        raise


def fetch(url, seconds, most=8_000_000):
    """The whole answer within `seconds`, from the connection to the last byte, the headers too, or an error: a server that sends its
    headers or its bytes one by one does not hold the run, and the lock, for long. The request runs in a thread of its own; when the time
    is up nobody waits for it, and it stops at its next read, or ends with the run."""
    box = {}
    def get():
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "monwin"}), timeout=10) as answer:
                parts, size = [], 0
                while not box.get("late"):
                    part = answer.read1(65536)
                    if not part: box["raw"] = b"".join(parts); return
                    size += len(part); parts.append(part)
                    if size > most: raise ValueError("an answer of more than %d bytes" % most)
        except BaseException as e: box["error"] = e
    t = threading.Thread(target=get, daemon=True, name=threading.current_thread().name + "/fetch"); t.start(); t.join(seconds)
    if t.is_alive(): box["late"] = True; raise TimeoutError("no whole answer in %d s" % seconds)
    if "error" in box: raise box["error"]
    return box["raw"]


def main(folder):
    """One run at a time: a run that finds another one writing stops at once. Without the lock nothing is written."""
    try: lock = os.open(folder, os.O_RDONLY)
    except OSError as e: print("cannot open %s: %s" % (folder, e), file=sys.stderr); return 1
    try:
        try: fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError: print("another run is writing the lists now, so this one stops", file=sys.stderr); return 0
        except OSError as e: print("cannot lock %s, so nothing is written: %s" % (folder, e), file=sys.stderr); return 1
        failed = 0
        for network in ("mainnet", "testnet"):
            try: write(os.path.join(folder, "validators-%s.json" % network), cut(json.loads(fetch(SOURCE % network, WAIT)), network))
            except Exception as e:
                failed = 1
                print("%s: no new list, the old one stays. %s: %s" % (network, type(e).__name__, str(e)[:100]), file=sys.stderr)
        return failed
    finally: os.close(lock)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.abspath(__file__))))
