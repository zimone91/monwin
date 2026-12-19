"""python3 -m unittest discover test      The list of names: what gets into it, what does not, and that a bad answer changes nothing."""
import contextlib, io, json, os, sys, tempfile, unittest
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
                        (None, {"id": 1, "name": "x"}), (None, {"id": 1, "name": "x", "metrics": None, "compliance": None})]:
            self.assertIs(v.current(r), want, r)

    def test_names(self):
        for text, want in [("zim.one", "zim.one"), ("  two \n\t lines  ", "two lines"), (KEY, ""), ("0x" + "AB" * 20, ""), ("", ""), (None, ""), (7, ""),
                           ("a‮b⁦c​\u0000d﻿", "abcd"), ("<img src=x onerror=alert(1)>", "<img src=x onerror=alert(1)>"), ("ㅤ⠀", ""),
                           ("Example 🦏", "Example 🦏"), ("Node ❤️ by X", "Node ❤️ by X"), ("Z" + "̵" * 30 + "o", "Z̵̵o"), ("Café", "Café"),
                           ("x" * 40, "x" * 40), ("x" * 41, "x" * 39 + "…"), ("deadbeef", "deadbeef")]:
            self.assertEqual(v.clean(text), want, ascii(text))

    def test_strange_answers(self):
        bad = [source("testnet"), source(expected_version="<b>1</b>"), source(generated_at_ts="1797480306"), source(rows=[row(1)]), {"network": "mainnet"}, [], {}]
        for data in bad:
            with self.assertRaises(Exception, msg=str(data)[:80]): v.cut(data, "mainnet")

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


if __name__ == "__main__":
    unittest.main()
