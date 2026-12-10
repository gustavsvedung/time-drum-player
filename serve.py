"""Local dev server: python3 serve.py  ->  http://localhost:5173"""
import functools
import http.server
import json
import os

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = 5173
MIX_FILE = os.path.join(ROOT, "src", "acoustic-mix.json")


def format_mix(mix):
    """One voice per line, so the file stays readable and diffs stay small."""
    one = lambda v: json.dumps(v, separators=(", ", ": "))
    voices = ",\n".join(f'    "{name}": {one(spec)}' for name, spec in mix["voices"].items())
    return (
        "{\n"
        f'  "voices": {{\n{voices}\n  }},\n'
        f'  "room": {one(mix["room"])},\n'
        f'  "bus": {one(mix["bus"])}\n'
        "}\n"
    )


class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 256  # the app fetches ~190 samples at once


class Handler(http.server.SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def do_POST(self):
        """The tuning panel saves the acoustic mix here."""
        if self.path != "/api/mix":
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length", 0))
            if length > 200_000:
                raise ValueError("too large")
            mix = json.loads(self.rfile.read(length))
            if not all(isinstance(mix.get(k), dict) for k in ("voices", "room", "bus")):
                raise ValueError("expected voices, room and bus")
            text = format_mix(mix)
        except (ValueError, KeyError) as err:
            self.send_error(400, str(err))
            return
        tmp = MIX_FILE + ".tmp"
        with open(tmp, "w") as f:
            f.write(text)
        os.replace(tmp, MIX_FILE)
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    handler = functools.partial(Handler, directory=ROOT)
    with Server(("127.0.0.1", PORT), handler) as httpd:
        print(f"time: http://localhost:{PORT}")
        httpd.serve_forever()
