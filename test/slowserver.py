"""Local HTTP servers for the tests of pauses.py and validators.py, not tests themselves. SlowHeaders sends the line of the status at once,
then ten lines of headers 0.31 s apart, as Codex's server did in the third review (№ 8), then an empty answer. SlowBody sends its body
one byte at a time. Nothing leaves this computer."""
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


class SlowBody(SlowHeaders):
    """the line of the status and the headers at once, then a body of 1000 bytes one byte every 0.3 s, far slower than any time of an answer"""
    def one(self, c):
        try:
            c.recv(65536); c.sendall(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n")
            for _ in range(1000): time.sleep(0.3); c.sendall(b" ")
        except OSError: pass
        finally: c.close()
