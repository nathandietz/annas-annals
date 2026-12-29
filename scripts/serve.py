"""Serve the app and its section URLs for local development."""

from argparse import ArgumentParser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


class AppHandler(SimpleHTTPRequestHandler):
    def translate_path(self, path):
        route = urlsplit(path).path.removesuffix(".html")
        if route in {"/check", "/library", "/loans", "/settings"}:
            path = "/index.html"
        return super().translate_path(path)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("port", nargs="?", type=int, default=8000)
    args = parser.parse_args()
    root = Path(__file__).resolve().parent.parent
    handler = partial(AppHandler, directory=str(root))
    with ThreadingHTTPServer(("", args.port), handler) as server:
        print(f"Serving Anna’s Annals at http://localhost:{args.port}", flush=True)
        server.serve_forever()
