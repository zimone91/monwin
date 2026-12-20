"""A local HTTP server for the tests of pauses.py and validators.py, not a test itself: it sends the line of the status at once, then ten
lines of headers 0.31 s apart, as Codex's server did in the third review (№ 8), then an empty answer. Nothing leaves this computer."""
import socket, threading, time


class SlowHeaders:
    def __init__(self):
        self.sock = socket.socket(); self.sock.bind(("127.0.0.1", 0)); self.sock.listen()
        self.url = "http://127.0.0.1:%d/" % self.sock.getsockname()[1]
        threading.Thread(target=self.serve, daemon=True).start()

    def serve(self):
        while True:
            try: c, _ = self.sock.accept()
            except OSError: return
            threading.Thread(target=self.one, args=(c,), daemon=True).start()

    def one(self, c):
        try:
            c.recv(65536); c.sendall(b"HTTP/1.1 200 OK\r\n")
            for i in range(10): time.sleep(0.31); c.sendall(b"X-Slow-%d: 1\r\n" % i)
            c.sendall(b"Content-Type: application/json\r\nContent-Length: 2\r\n\r\n[]")
        except OSError: pass
        finally: c.close()

    def stop(self): self.sock.close()
