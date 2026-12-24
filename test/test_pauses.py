"""python3 -m unittest discover test        The same checks as test/schedule.test.mjs, for the terminal version. No network needed."""
import json, os, subprocess, sys, threading, time, types, unittest, urllib.request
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
        odd = "0x" + "".join(map(w, [32, 2, 64, 224, 1, 64, 33])) + "ab" * 33 + "0" * 62 + "".join(map(w, [1, 64, 32])) + "cd" * 32   # № 12 of the fourth
        self.assertEqual(pauses.unpack_results(odd), ["0x" + "ab" * 33, "0x" + "cd" * 32])                                          # review: 33 bytes, two words
    def test_command_line(self):                     # О: what the command line refuses, before any request (a dead proxy keeps it off the network)
        env = dict(os.environ, https_proxy="http://127.0.0.1:9", http_proxy="http://127.0.0.1:9")
        for args in (["109", "mainnet", "0", "extra"], ["0"], ["007"], ["109", "testnet", "00000"], []):
            r = subprocess.run([sys.executable, "-I", os.path.join(os.path.dirname(HERE), "pauses.py"), *args], capture_output=True, text=True, env=env, timeout=120)
            self.assertEqual(r.returncode, 1, args); self.assertIn("MONwin: pauses between the blocks", r.stderr, args)
            self.assertEqual(r.stderr.strip(), pauses.__doc__.strip(), args)          # the whole of it, to the words on the times at its end

    # ---- the third review (Codex, 20 December): № 8 and № 10
    def test_slow_headers_end_in_time(self):         # the time of an answer counts from the connection on, the headers too
        from slowserver import SlowHeaders
        srv, before = SlowHeaders(), pauses.TIMEOUT; pauses.TIMEOUT = 1
        try:
            t0 = time.monotonic()
            with self.assertRaisesRegex(ValueError, "no whole answer in 1 s"): pauses.Server(srv.url, "x", 15).post([("eth_blockNumber", [])])
            self.assertLess(time.monotonic() - t0, 2, "the headers held the request")
        finally: pauses.TIMEOUT = before; srv.stop()
    # ---- the fourth review (Codex, 20 December): 2.8, and № 10 of 1.1
    def test_a_late_read_ends_soon(self):            # the thread of a read whose time is up stops at its next part, and closes the connection
        from slowserver import SlowBody
        srv = SlowBody(); before = set(threading.enumerate())
        try:
            with self.assertRaisesRegex(TimeoutError, "no whole answer in 1 s"): pauses.whole(urllib.request.Request(srv.url, data=b"[]"), 1)
            t0 = time.monotonic()
            while [t for t in set(threading.enumerate()) - before if t.is_alive()] and time.monotonic() - t0 < 5: time.sleep(0.05)
            self.assertEqual([t for t in set(threading.enumerate()) - before if t.is_alive()], [], "the read lives on")
        finally: srv.stop()
    # ---- the fifth review (Codex, 21 December): 2.10, a program whose request is late ends soon after its time
    def test_a_late_request_does_not_hold_the_program(self):   # the thread of the request is a daemon: nobody waits for it at the end
        from slowserver import SlowHeaders
        srv = SlowHeaders()
        try:
            code = "import sys; sys.path.insert(0, %r); import pauses; pauses.TIMEOUT = 1; pauses.Server(%r, 'x', 15).post([('eth_blockNumber', [])])" % (os.path.dirname(HERE), srv.url)
            t0 = time.monotonic(); p = subprocess.run([sys.executable, "-I", "-c", code], capture_output=True, text=True, timeout=30); took = time.monotonic() - t0
            self.assertNotEqual(p.returncode, 0); self.assertIn("no whole answer in 1 s", p.stderr)
            self.assertLess(took, 2.5, "the program waited for the thread of its late request: the headers take 3.1 s")
        finally: srv.stop()

    def test_the_rate_does_not_follow_the_clock_of_the_computer(self):   # a clock put back an hour makes no wait of an hour
        n, real_time, real_whole = [0], pauses.time, pauses.whole
        def jumped(): n[0] += 1; return time.time() - (3600 if n[0] > 2 else 0)
        def short(s):
            if s > 5: raise AssertionError("asked to wait %.0f s" % s)
            time.sleep(s)
        pauses.time = types.SimpleNamespace(time=jumped, monotonic=time.monotonic, sleep=short)
        pauses.whole = lambda request, seconds: b'[{"jsonrpc": "2.0", "id": 0, "result": "0x1"}]'
        try:
            s = pauses.Server("http://127.0.0.1:9/", "x", 2)
            for _ in range(3): self.assertEqual(s.post([("eth_blockNumber", [])]), ["0x1"])
        finally: pauses.time, pauses.whole = real_time, real_whole
    def test_a_rate_below_one_is_refused(self):
        for rate in (0, -1, 1.5, "15"):
            with self.assertRaises(pauses.Refused): pauses.Server("http://127.0.0.1:9/", "x", rate)

    # ---- the sixth review (Codex, 21 December): 2.9, the two limits of height() one at a time, in both orders, as in chain.test.mjs
    def test_the_limits_of_height(self):
        T = 1797600000
        for blocks, seconds, taken in ((60, 5, True), (61, 5, False), (60, 6, False)):
            for low_first in (True, False):
                c = pauses.Chain("mainnet"); a, b = c.pair; low, high = (1000, T), (1000 + blocks, T + seconds)
                told, what = {a: low if low_first else high, b: high if low_first else low}, "%d blocks and %d s apart, %s first" % (blocks, seconds, "the lower" if low_first else "the higher")
                c.one = lambda i, calls, read, c=c, told=told, high=high: read(pauses.Got([dict(zip(("number", "timestamp"), map(hex, told.get(c.pair[i], high))))], (0, 0)))
                got, lower = c.height(), a if low_first else b
                if taken: self.assertEqual((got[0], lower.out), (low[0], False), what)
                else: self.assertTrue(lower.out, what + ": the lower server stayed"); self.assertEqual(got[0], high[0], what)

    # ---- the seventh review: bounds() on small examples, as in chain.test.mjs
    def test_bounds_small_examples(self):
        o = lambda s, b, sent, came: {"s": s, "b": b, "t": 0, "sent": (sent, sent), "came": (came, came)}
        near = lambda x, y, what: self.assertAlmostEqual(x, y, 6, what)
        e, l = pauses.bounds([o("A", 10, 0, 1), o("B", 10, 0, 2)], ["A", "B"], 100, 10, 0.5, (3, 3)); near(e, 106, "early from the question"); near(l, 102, "late from the later answer")
        e, l = pauses.bounds([o("A", 10, 0, 1), o("B", 12, 0, 2)], ["A", "B"], 100, 10, 0.5, (3, 3)); near(e, 108, "a block 2 higher: 100 + 2 rounds"); near(l, 102, "as high as the newest one for late")
        e, l = pauses.bounds([o("A", 10, 0, 1), o("B", 10, 0, 1), o("C", 110, 0, 1)], ["A", "B"], 100, 10, 0.5, (1, 1)); near(e, 202, "not in the pair: early"); near(l, 100, "not late")
        e, l = pauses.bounds([o("A", 10, 0, 1), o("B", 10, 0, 2)], ["A", "B"], 100, 10, 0.5, (3, 3), 0.25, 1); near(e, 112, "early by the shortest round"); near(l, 101, "late by the longest round")
        e, l = pauses.bounds([o("A", 10, 0, 1), o("B", 10, 0, 1)], ["A", "B"], 100, 10, 0.5, (11, 3)); near(e, 122, "the larger clock"); near(l, 104, "the smaller clock")
        e, l = pauses.bounds([o("A", 9, 0, 1), o("A", 10, 2, 3), o("B", 10, 0, 1)], ["A", "B"], 100, 10, 0.5, (4, 4)); near(l, 102, "the first answer as high")
        e, l = pauses.bounds([o("A", 10, 0, 1), o("A", 10, 2, 3), o("B", 10, 0, 2)], ["A", "B"], 100, 10, 0.5, (4, 4)); near(l, 104, "the first answer of each server")

    # ---- 0.1.2: place() on small examples, as in chain.test.mjs: blocks by authors that are letters, and who leads which round from round 0 on
    def test_place_small_examples(self):
        def at(led, who, seconds, lo=0, hi=None, near=False):
            blocks = [{"b": i, "t": seconds if i == len(who) - 1 else 0, "author": a} for i, a in enumerate(who)]
            out = pauses.place(blocks, lambda r, x: 0 <= r < len(led) and led[r] == x, lo, len(led) if hi is None else hi, near)
            return out and [x["least"] if x["least"] == x["most"] else [x["least"], x["most"]] for x in out]
        for led, who, seconds, want, what in (("ABCDE", "ABCDE", 0, [0, 1, 2, 3, 4], "a block in every round"), ("ABxCxxDE", "ABCDE", 0, [0, 1, 3, 6, 7], "three rounds without a block"),
                                              ("ABxxxxxxCD", "ABCD", 1, [0, 1, 8, 9], "six rounds without a block"), ("ABCCDE", "ABCDE", 0, [0, 1, [2, 3], 4, 5], "one leader twice in a row"),
                                              ("AABCD", "ABCD", 0, [[0, 1], 2, 3, 4], "the first one"), ("ABCDD", "ABCD", 0, [0, 1, 2, [3, 4]], "the last one"), ("AACBB", "ACB", 0, [[0, 1], 2, [3, 4]], "both ends"),
                                              ("ABABAB", "AB", 1, [[0, 4], [1, 5]], "every place counts"), ("ABxxxxxxAB", "AB", 0, [[0, 8], [1, 9]], "two places as far apart as they can reach"), ("ABxxxxxxxAB", "AB", 0, None, "two places further apart"),
                                              ("ABCDE", "ACB", 0, None, "another order"), ("ABCDE", "ABz", 0, None, "an author that leads none"), ("ABCDE", "AAB", 0, None, "two blocks do not share a round"),
                                              ("AxxxxxxxB", "AB", 0, [0, 8], "8 rounds in 0 s"), ("AxxxxxxxxB", "AB", 0, None, "9 rounds in 0 s"), ("AxxxxxxxxxxxB", "AB", 1, [0, 12], "12 rounds in 1 s"), ("AxxxxxxxxxxxxB", "AB", 1, None, "13 rounds in 1 s")):
            self.assertEqual(at(led, who, seconds), want, what)
        self.assertEqual((at("ABxxxxxxxAB", "AB", 0, 0, 11, True), at("ABxxxxxxABAB", "AB", 0, 0, 12, True)), ([0, 1], [[0, 8], [1, 11]]), "near: the search ends 8 rounds after the first one")
        self.assertEqual((at("ABxxxxxxxAB", "AB", 0, 0, 8, True), at("ABxxxxxxxAB", "AB", 0, 0, 7, True)), ([0, 1], None), "near: the first way 8 rounds before the end of the search, and 7, where another way could begin past the end")
        self.assertEqual((at("ABCxx", "ABC", 0, 1), at("xxABC", "ABC", 0, 0, 2), at("xxABC", "ABC", 0, 0, 1)), (None, [2, 3, 4], None), "lo and hi are for the first block alone")

    # ---- the eighth review (Codex, 22 December), 2.7: the moment of a question, the earlier of two, and the two lengths of a round in main()
    def test_the_moment_of_a_question_is_after_the_wait_for_the_rate(self):
        real = pauses.whole; pauses.whole = lambda request, seconds: b'[{"jsonrpc": "2.0", "id": 0, "result": "0x1"}]'
        try: s = pauses.Server("http://127.0.0.1:9/", "x", 1); a, b = (s.post([("eth_blockNumber", [])]).sent for _ in range(2))
        finally: pauses.whole = real
        self.assertGreaterEqual(b[1] - a[1], 1, "by the clock that does not jump"); self.assertGreaterEqual(b[0] - a[0], 0.99, "by the clock of the computer")
    def test_height_counts_from_the_earlier_question(self):
        for first, second in (((100, 7), (101, 8)), ((101, 8), (100, 7))):
            c = pauses.Chain("mainnet"); sent = dict(zip(c.pair, (first, second)))
            c.one = lambda i, calls, read: read(pauses.Got([{"number": "0x3e8", "timestamp": hex(1797600000)}], sent[c.pair[i]], (102, 9)))
            self.assertEqual(c.height()[2:4], (100, 7), "the clock of the computer, and the one that does not jump")
    # Codex: the first round of 131609516-131610596 is 12 rounds ahead of the newest one. 3.59 s after the question the command leaves it out by the
    # shortest round, 269/900 s, and would not by 0.3. 4.91 s after it, 4.81 s after the answer, its start is 16 rounds ahead: not yet by the
    # longest round, 271/900 s, so the list still holds it as one that may have begun, and would not by 0.3
    def test_main_counts_by_the_shortest_and_the_longest_round(self):
        import contextlib, io, re
        T, told = 1797600000, [{"s": s, "b": 131448514, "t": 0, "sent": (0, 0), "came": (0.1, 0.1)} for s in ("A", "B")]
        r = {"net": "mainnet", "id": 109, "epoch": 2629, "in_set": True, "pace": 0.3, "fast": 269 / 900, "slow": 271 / 900, "tip": 131609504, "latest": 131448514, "tip_time": T,
              "told": told, "pair": ["A", "B"], "known_until": 131616000, "turns": 3, "pauses": [(131609516, 131610596), (131611000, 131612000)]}
        for now, row in ((3.59, "  131609516-131610596\n"), (4.91, "  131609516-131610596  may have begun\n")):
            real, out = (pauses.find_pauses, pauses.time), io.StringIO()
            pauses.find_pauses, pauses.time = lambda *a: r, types.SimpleNamespace(time=lambda: now, monotonic=lambda: now)
            try:
                with contextlib.redirect_stdout(out): pauses.main(["109"])
            finally: pauses.find_pauses, pauses.time = real
            self.assertEqual(re.search(r'''^bash 'wait-for-pause\.sh' NEED=160 "PAUSES=([^"]*)" "RUN=systemctl restart monad-bft monad-execution monad-rpc"$''', out.getvalue(), re.M).group(1), "131611000-131612000", "%s s: %s" % (now, out.getvalue()))
            self.assertIn(row, out.getvalue(), "%s s after the question" % now)

if __name__ == "__main__": unittest.main()
