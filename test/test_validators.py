"""python3 -m unittest discover test      The list of names: what gets into it, what does not, and that a bad answer changes nothing."""
import contextlib, io, json, os, sys, tempfile, threading, time, unittest
from unittest import mock
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import validators as v

KEY = "02" + "ab" * 32


def row(i, name="Node", status="green", codes=(), metrics=True):
    return {"id": i, "name": name, "secp": KEY, "bls": "aa" * 48, "staking": {"address": "0x" + "cd" * 20, "stake": 5}, "cohort": "2",
            "validator_info": {"website": "https://secret.example", "metrics_address": "192.0.2.9"},
            "peer": {"address": "192.0.2.7:8000", "host": "host.secret.example"}, "geo": {"city": "Secretville", "isp": "Secret Hosting"},
            "metrics": {"has_metrics": metrics}, "compliance": {"status": status, "reasons": [{"code": c, "name": "x", "description": "x"} for c in codes]}}


def read(path):
    with open(path, "rb") as f: return f.read()


def source(network="mainnet", rows=None, **more):
    return {"network": network, "generated_at_ts": 1797480306, "expected_version": "0.17.1", "validators": rows or [row(i, "Node %d" % i) for i in range(1, 151)], **more}


class List(unittest.TestCase):
    def test_only_named_fields(self):
        out = v.cut(source(), "mainnet"); text = json.dumps(out)
        self.assertEqual(set(out), {"at", "expected", "validators"})
        self.assertEqual(out["validators"][109], ["Node 109", True])
        self.assertEqual(v.cut(source(rows=[row(i, KEY, metrics=False) for i in range(1, 151)]), "mainnet")["validators"][7], [""])      # an ID without a name is still an ID
        for x in out["validators"].values(): self.assertTrue(isinstance(x[0], str) and len(x) <= 2 and x[1:] in ([], [True], [False]))
        for word in ("192.0.2", "secret", "Secret", "ab" * 32, "cd" * 20, "8000"): self.assertNotIn(word, text)

    def test_version(self):
        for want, r in [(True, row(1)), (False, row(1, status="amber", codes=["wrong_version"])), (False, row(1, status="red", codes=["no_info", "wrong_version"])),
                        (True, row(1, status="red", codes=["no_info"])), (None, row(1, status="red", codes=["no_metrics"], metrics=False)),
                        (None, row(1, metrics=False)), (None, row(1, status="amber", codes=["something_new"])), (None, row(1, status="amber")),
                        (None, row(1, status="green", codes=["something_new"])), (None, row(1, status="green", codes=["no_info", "something_new"])),
                        (True, row(1, status="green", codes=["no_info"])),
                        (None, {"id": 1, "name": "x"}), (None, {"id": 1, "name": "x", "metrics": None, "compliance": None})]:
            self.assertIs(v.current(r), want, r)

    def test_names(self):
        for text, want in [("zim.one", "zim.one"), ("  two \n\t lines  ", "two lines"), (KEY, ""), ("0x" + "AB" * 20, ""), ("", ""), (None, ""), (7, ""),
                           ("a‮b⁦c​\u0000d﻿", "abcd"), ("<img src=x onerror=alert(1)>", "<img src=x onerror=alert(1)>"), ("ㅤ⠀", ""),
                           ("Example 🦏", "Example 🦏"), ("Node ❤️ by X", "Node ❤️ by X"), ("Z" + "̵" * 30 + "o", "Z̵̵o"), ("Café", "Café"),
                           ("x" * 40, "x" * 40), ("x" * 41, "x" * 39 + "…"), ("deadbeef", "deadbeef"),
                           ("192.0.2.11:9000 (Host City)", ""), ("node at 192.0.2.11", ""), ("node.example.com:8000", ""), ("2001:db8::1", ""),
                           ("[2001:db8::7]:30303", ""), ("::1", ""), ("Node 2.0", "Node 2.0"), ("v0.17.1", "v0.17.1"), ("12:30 club", "12:30 club"),
                           ("Node 192.0.2.11.", ""), ("host:8000", ""), ("node.example.com.:8000", ""), ("node.example.org:000080", ""),
                           ("Node:1", ""), ("192.0.2.4.5", ""), ("Node.192.0.2.11", ""), ("foo.example.org:9", ""), ("v1.192.0.2.11-x", ""),   # Н, and 2.10 (a) of the fourth review
                           ("Node_2001:db8::1", ""), ("Node_::1", ""), ("node.example.org:9_admin", ""), ("Team:1st", ""), ("snake_case:name", "snake_case:name")]:   # 2.9 of the fifth
            self.assertEqual(v.clean(text), want, ascii(text))

    def test_strange_answers(self):
        bad = [source("testnet"), source(expected_version="<b>1</b>"), source(expected_version="192.0.2.7"), source(expected_version="0.17"), source(expected_version=17),
               source(expected_version="0.17.1-192.0.2.7"),                                                          # Н: an address after the version
               source(expected_version="0.17.1-rc.192.0.2.7"), source(expected_version="0.17.1+ip.192.0.2.7"),         # 2.10 (a): an address in a suffix
               source(generated_at_ts="1797480306"), source(generated_at_ts=0), source(generated_at_ts=4102444800), source(generated_at_ts=True),
               source(rows=[row(1)]), source(rows=[row(i) for i in range(1, 151)] + ["x"]), {"network": "mainnet"}, {"network": "mainnet", "validators": {}}, [], {}, None]
        for data in bad:
            with self.assertRaises(ValueError, msg=str(data)[:80]): v.cut(data, "mainnet")
        for version in ("0.17.1", "0.17.1-rc.2", "1.0.0+build.7"): self.assertEqual(v.cut(source(expected_version=version), "mainnet")["expected"], version)

    def test_two_writers(self):
        with tempfile.TemporaryDirectory() as folder:
            path, errors = os.path.join(folder, "validators-mainnet.json"), []
            datas = [{"at": 1797480306, "expected": "0.17.1", "validators": {i: ["Node %d %s" % (i, "x" * k), True] for i in range(1, 300)}} for k in range(8)]
            def go(data):
                try:
                    for _ in range(30): v.write(path, data)
                except Exception as e: errors.append(e)
            runs = [threading.Thread(target=go, args=(d,)) for d in datas]
            for x in runs: x.start()
            for x in runs: x.join()
            self.assertEqual(errors, []); self.assertIn(json.loads(read(path)), [json.loads(json.dumps(d)) for d in datas])
            self.assertEqual(os.listdir(folder), ["validators-mainnet.json"])

    def test_two_runs_at_once(self):
        def opened(request, timeout): return contextlib.nullcontext(io.BytesIO(json.dumps(source("testnet" if "testnet" in request.full_url else "mainnet")).encode()))
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(v.urllib.request, "urlopen", opened), contextlib.redirect_stderr(io.StringIO()):
            codes = []; runs = [threading.Thread(target=lambda: codes.append(v.main(folder))) for _ in range(4)]
            for x in runs: x.start()
            for x in runs: x.join()
            self.assertEqual(codes, [0, 0, 0, 0]); self.assertEqual(sorted(os.listdir(folder)), ["validators-mainnet.json", "validators-testnet.json"])
            for n in ("mainnet", "testnet"): self.assertEqual(json.loads(read(os.path.join(folder, "validators-%s.json" % n)))["at"], 1797480306)

    def test_older_list_stays(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "validators-mainnet.json"); v.write(path, v.cut(source(), "mainnet")); before = read(path)
            with self.assertRaises(ValueError): v.write(path, v.cut(source(generated_at_ts=1797480306 - 600), "mainnet"))
            self.assertEqual(read(path), before)
            v.write(path, v.cut(source(generated_at_ts=1797480306 + 300), "mainnet")); self.assertEqual(json.loads(read(path))["at"], 1797480306 + 300)

    def test_old_file_stays(self):
        def run(answers):
            def opened(request, timeout):
                a = answers["testnet" if "testnet" in request.full_url else "mainnet"]
                if isinstance(a, Exception): raise a
                return contextlib.nullcontext(io.BytesIO(a))
            with mock.patch.object(v.urllib.request, "urlopen", opened), contextlib.redirect_stderr(io.StringIO()) as said: return v.main(folder), said.getvalue()
        good = lambda n: json.dumps(source(n)).encode()
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "validators-mainnet.json")
            self.assertEqual(run({"mainnet": good("mainnet"), "testnet": good("testnet")}), (0, "")); before = read(path)
            self.assertEqual(os.stat(path).st_mode & 0o777, 0o644)
            for answer in (OSError("no route"), b"<html>busy</html>", good("mainnet")[:5000], good("testnet")):
                code, said = run({"mainnet": answer, "testnet": good("testnet")})
                self.assertEqual((code, read(path)), (1, before)); self.assertIn("mainnet: no new list", said); self.assertNotIn("testnet:", said)
            self.assertEqual(sorted(os.listdir(folder)), ["validators-mainnet.json", "validators-testnet.json"])

    # ---- the second review of the fixes (Codex, 20 December): Н, М and И
    def test_twice_and_strange_shapes(self):
        rows = [row(i, "Node %d" % i) for i in range(1, 151)] + [row(7, "Other 7"), {"id": 0, "name": "zero"}, {"id": 2 ** 32, "name": "big"}, {"id": "8", "name": "text"}]
        out = v.cut(source(rows=rows), "mainnet")["validators"]
        self.assertEqual(out[7], [""], "an ID that comes twice keeps a name"); self.assertNotIn(0, out); self.assertNotIn(2 ** 32, out); self.assertEqual(out[8], ["Node 8", True])
        for r in ({"id": 1, "metrics": {"has_metrics": True}, "compliance": {"status": "green", "reasons": ["unknown"]}},
                  {"id": 1, "metrics": {"has_metrics": True}, "compliance": {"status": "green", "reasons": [{"code": 7}]}},
                  {"id": 1, "metrics": {"has_metrics": True}, "compliance": "green"}, {"id": 1, "metrics": "yes", "compliance": {"status": "green"}}):
            self.assertIsNone(v.current(r), r)

    def test_without_the_lock_nothing_is_written(self):
        def opened(request, timeout): return contextlib.nullcontext(io.BytesIO(json.dumps(source("testnet" if "testnet" in request.full_url else "mainnet")).encode()))
        def no(fd, how): raise OSError("no locks on this disk")
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(v.urllib.request, "urlopen", opened), mock.patch.object(v.fcntl, "flock", no), contextlib.redirect_stderr(io.StringIO()) as said:
            self.assertEqual(v.main(folder), 1); self.assertEqual(os.listdir(folder), []); self.assertIn("nothing is written", said.getvalue())

    def test_a_second_run_stops_while_the_first_one_writes(self):
        inside, go = threading.Event(), threading.Event()
        def opened(request, timeout):
            if threading.current_thread().name.startswith("first"): inside.set(); go.wait(10)      # the request runs in a thread of its own: first/fetch
            return contextlib.nullcontext(io.BytesIO(json.dumps(source("testnet" if "testnet" in request.full_url else "mainnet")).encode()))
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(v.urllib.request, "urlopen", opened), contextlib.redirect_stderr(io.StringIO()) as said:
            codes = []; first = threading.Thread(target=lambda: codes.append(("first", v.main(folder))), name="first", daemon=True); first.start(); inside.wait(5)
            second = threading.Thread(target=lambda: codes.append(("second", v.main(folder))), name="second", daemon=True); second.start(); second.join(3)
            waited = second.is_alive(); files = os.listdir(folder); go.set(); first.join(10); second.join(10)
            self.assertFalse(waited, "the second run waited for the first one"); self.assertEqual(files, [], "the second run wrote")
            self.assertEqual(sorted(codes), [("first", 0), ("second", 0)]); self.assertIn("another run is writing", said.getvalue())

    @unittest.skipIf(os.geteuid() == 0, "root reads any file")
    def test_a_file_that_cannot_be_read_stays(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "validators-mainnet.json"); v.write(path, v.cut(source(generated_at_ts=1797480306 + 600), "mainnet")); before = read(path)
            os.chmod(path, 0)
            try:
                with self.assertRaises(OSError): v.write(path, v.cut(source(), "mainnet"))      # older than the file, which cannot be read now
            finally: os.chmod(path, 0o644)
            self.assertEqual(read(path), before)

    def test_a_slow_answer_ends_in_time(self):
        class Drip(io.RawIOBase):
            def readable(self): return True
            def read1(self, n=-1): time.sleep(0.2); return b" "
            def read(self, n=-1): time.sleep(30); return b""
        def opened(request, timeout): return contextlib.nullcontext(Drip())
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(v.urllib.request, "urlopen", opened), mock.patch.object(v, "WAIT", 1, create=True), contextlib.redirect_stderr(io.StringIO()):
            codes = []; run = threading.Thread(target=lambda: codes.append(v.main(folder)), daemon=True); run.start(); run.join(6)
            self.assertFalse(run.is_alive(), "a server that sends one byte at a time held the run"); self.assertEqual(codes, [1])


    # ---- the third review (Codex, 20 December): № 8 and the two cheap points of № 11
    def test_slow_headers_end_in_time(self):
        from slowserver import SlowHeaders
        srv = SlowHeaders()
        try:
            t0 = time.monotonic()
            with self.assertRaisesRegex(TimeoutError, "no whole answer in 1 s"): v.fetch(srv.url, 1)
            self.assertLess(time.monotonic() - t0, 2, "the headers held the run, and the lock")
        finally: srv.stop()

    # ---- the fifth review (Codex, 21 December): 2.10, the thread of a read whose time is up stops at its next part
    def test_a_late_read_ends_soon(self):
        from slowserver import SlowBody
        srv = SlowBody(); before = set(threading.enumerate())
        try:
            with self.assertRaisesRegex(TimeoutError, "no whole answer in 1 s"): v.fetch(srv.url, 1)
            t0 = time.monotonic()
            while [t for t in set(threading.enumerate()) - before if t.is_alive()] and time.monotonic() - t0 < 5: time.sleep(0.05)
            self.assertEqual([t.name for t in set(threading.enumerate()) - before if t.is_alive()], [], "the read lives on")
        finally: srv.stop()

    def test_a_long_name_is_none_before_any_search(self):
        t0 = time.monotonic(); self.assertEqual(v.clean("N" * 8000), ""); self.assertLess(time.monotonic() - t0, 0.05)
        self.assertEqual(v.clean("N" * 200), "N" * 39 + "…")

    def test_fields_of_another_kind_give_no_version(self):
        ok = {"id": 1, "metrics": {"has_metrics": True}, "compliance": {"status": "green", "reasons": []}}
        self.assertIs(v.current(ok), True); self.assertIs(v.current({**ok, "compliance": {"status": "green"}}), True)       # no reasons at all
        self.assertIs(v.current({**ok, "compliance": {"status": "green", "reasons": None}}), True)
        for reasons in ({}, False, 0, "", "wrong_version"):
            self.assertIsNone(v.current({**ok, "compliance": {"status": "green", "reasons": reasons}}), reasons)
        for status in (["green"], 1, True):
            self.assertIsNone(v.current({**ok, "compliance": {"status": status, "reasons": []}}), status)
            self.assertIsNone(v.current({**ok, "compliance": {"status": status, "reasons": [{"code": "no_info"}]}}), status)   # 1.1, finding 11 of the fourth review
        for has in ("true", 1, {}):
            self.assertIsNone(v.current({**ok, "metrics": {"has_metrics": has}}), has)
        self.assertIsNone(v.current({**ok, "metrics": []})); self.assertIsNone(v.current({**ok, "compliance": []}))


if __name__ == "__main__":
    unittest.main()
