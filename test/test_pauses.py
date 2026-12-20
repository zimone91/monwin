"""python3 -m unittest discover test        The same checks as test/schedule.test.mjs, for the terminal version. No network needed."""
import json, os, subprocess, sys, unittest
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
        for bad in ([0, 1, 32, 1, 0, 32, 7], [32, 1, 32, 2, 64, 32, 7], [32, 1, 32, 1, 96, 32, 7, 7]):          # С: offsets and the flag that the layout fixes
            with self.assertRaisesRegex(ValueError, "cannot be read"): pauses.unpack_results("0x" + "".join(map(w, bad)))
    def test_command_line(self):                     # О: what the command line refuses, before any request (a dead proxy keeps it off the network)
        env = dict(os.environ, https_proxy="http://127.0.0.1:9", http_proxy="http://127.0.0.1:9")
        for args in (["109", "mainnet", "0", "extra"], ["0"], ["007"], ["109", "testnet", "00000"], []):
            r = subprocess.run([sys.executable, "-I", os.path.join(os.path.dirname(HERE), "pauses.py"), *args], capture_output=True, text=True, env=env, timeout=120)
            self.assertEqual(r.returncode, 1, args); self.assertIn("MONwin: pauses between the blocks", r.stderr, args)

if __name__ == "__main__": unittest.main()
