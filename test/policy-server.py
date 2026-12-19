"""python3 test/policy-server.py [port]      Serves the page with a strict content policy: only its own files and the RPC servers of chain.js.
If the page works here, the policy below is all that a site has to allow."""
import http.server, os, re, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOSTS = re.findall(r"'(https://[^']+)'", re.search(r"export const NETWORKS = \{(.*?)\n\};", open(ROOT + "/chain.js", encoding="utf-8").read(), re.S).group(1))
POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' %s; base-uri 'none'; form-action 'none'" % " ".join(HOSTS)

class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a): super().__init__(*a, directory=ROOT)
    def end_headers(self): self.send_header("Content-Security-Policy", POLICY); self.send_header("Cache-Control", "no-store"); super().end_headers()

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8138
    print("http://localhost:%d\n%s" % (port, POLICY), flush=True)
    http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
