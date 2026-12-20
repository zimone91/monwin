"""python3 -m unittest discover test        The same checks as test/schedule.test.mjs, for the terminal version. No network needed."""
import json, os, subprocess, sys, time, unittest
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.dirname(HERE))
import pauses
F = json.load(open(os.path.join(HERE, "fixtures.json")))

def schedule(f): return pauses.Schedule([(k, i, int(w), 0) for i, k, w in f["validators"]])

class Pauses(unittest.TestCase):
    def test_draw(self):
        for r, h in F["draws"]: self.assertEqual(format(pauses.draw(r), "064x"), h)
    def test_rounds_as_the_network_had_them(self):
        for f in F["epochs"]: self.assertEqual(schedule(f).rounds_of(f["id"], f["rounds"][0], f["rounds"][-1] + 1), f["rounds"])
    def test_many_calls_in_one(self):
        w = lambda n: format(n, "064x")
        self.assertEqual(pauses.unpack_results("0x" + "".join(map(w, [32, 2, 64, 192, 1, 64, 32, 7, 1, 64, 64, 8, 9]))), ["0x" + w(7), "0x" + w(8) + w(9)])
        for bad in ([0, 1, 32, 1, 0, 32, 7], [32, 1, 32, 2, 64, 32, 7], [32, 1, 32, 1, 96, 32, 7, 7],          # С: offsets and the flag that the layout fixes
                    [0, 1, 32, 1, 64, 32, 7], [32, 2, 64, 64, 1, 64, 32, 7], [32, 1, 64, 99, 1, 64, 32, 7], [32, 1, 32, 1, 64, 32, 7, 9]):   # № 12: two places for one
            with self.assertRaisesRegex(ValueError, "cannot be read"): pauses.unpack_results("0x" + "".join(map(w, bad)))   # result, a gap, a tail
    def test_command_line(self):                     # О: what the command line refuses, before any request (a dead proxy keeps it off the network)
        env = dict(os.environ, https_proxy="http://127.0.0.1:9", http_proxy="http://127.0.0.1:9")
        for args in (["109", "mainnet", "0", "extra"], ["0"], ["007"], ["109", "testnet", "00000"], []):
            r = subprocess.run([sys.executable, "-I", os.path.join(os.path.dirname(HERE), "pauses.py"), *args], capture_output=True, text=True, env=env, timeout=120)
            self.assertEqual(r.returncode, 1, args); self.assertIn("MONwin: pauses between the blocks", r.stderr, args)

    # ---- the third review (Codex, 20 December): № 8 and № 10
    def test_slow_headers_end_in_time(self):         # the time of an answer counts from the connection on, the headers too
        from slowserver import SlowHeaders
        srv, before = SlowHeaders(), pauses.TIMEOUT; pauses.TIMEOUT = 1
        try:
            t0 = time.monotonic()
            with self.assertRaisesRegex(ValueError, "no whole answer in 1 s"): pauses.Server(srv.url, "x", 15).post([("eth_blockNumber", [])])
            self.assertLess(time.monotonic() - t0, 2, "the headers held the request")
        finally: pauses.TIMEOUT = before; srv.stop()
    def test_a_rate_below_one_is_refused(self):
        for rate in (0, -1, 1.5, "15"):
            with self.assertRaises(pauses.Refused): pauses.Server("http://127.0.0.1:9/", "x", rate)

if __name__ == "__main__": unittest.main()
