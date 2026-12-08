# Static server for the app: like `python -m http.server`, but HTTP/1.1 keep-alive with a larger backlog
# (python -m http.server can reset connections on Windows when many files load at once) and no caching.
# Usage: python serve.py [port]   then open http://localhost:8000/
import http.server, sys, functools, os


class Handler(http.server.SimpleHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json'}

    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()


class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 128


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
root = os.path.dirname(os.path.abspath(__file__))
with Server(('127.0.0.1', port), functools.partial(Handler, directory=root)) as s:
    print(f'Borpunkt-digitalisering: http://localhost:{port}/')
    s.serve_forever()
