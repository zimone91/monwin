"""python3 -m unittest discover test        The same checks as test/schedule.test.mjs, for the terminal version. No network needed."""
import json, os, sys, unittest
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.dirname(HERE))
import pauses
F = json.load(open(os.path.join(HERE, "fixtures.json")))

def schedule(f): return pauses.Schedule([(k, i, int(w), 0) for i, k, w in f["validators"]])

class Pauses(unittest.TestCase):
    def test_draw(self):
        for r, h in F["draws"]: self.assertEqual(format(pauses.draw(r), "064x"), h)
    def test_rounds_as_the_network_had_them(self):
        for f in F["epochs"]: self.assertEqual(schedule(f).rounds_of(f["id"], f["rounds"][0], f["rounds"][-1] + 1), f["rounds"])
    def test_round_from_authors(self):
        s = schedule(F["epochs"][0]); a = F["epochs"][0]["rounds"][0]; tricky = doubt = 0
        for R in range(a, a + 300):
            row = [s.leader(R + i) for i in range(10)]
            if row[0] in (s.leader(R - 1), s.leader(R - 2)): tricky += 1
            elif R % 20: continue
            plain = pauses.rounds_from_authors(row, s, R + 9 - 30, R + 9 + 30, 0)                                          # no round skipped
            skipped = pauses.rounds_from_authors(row[:4] + [s.leader(R + 6 + i) for i in range(6)], s, R + 11 - 30, R + 11 + 30, 0)   # two rounds skipped
            for c in (plain, skipped):
                self.assertIn(R, c); self.assertTrue(all(abs(r - R) <= 4 for r in c)); doubt += len(c) > 1
        self.assertGreater(tricky, 5); self.assertGreater(doubt, 0)

if __name__ == "__main__": unittest.main()
