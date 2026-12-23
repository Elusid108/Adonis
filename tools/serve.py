"""Local server for Adonis Engine, started by launch.bat.

Serves the app folder on http://localhost:<port>/ with no console window
(when run with pythonw / pyw), opens the browser, and exits by itself once
every tab of the app has been closed.

How it knows: index.html holds an EventSource open on /__alive while a tab
is open. When no tab has been connected for GRACE_SECONDS, the server stops.
A reload reconnects well inside the grace period.

Usage: serve.py [port]
Set ADONIS_NO_BROWSER=1 to skip opening the browser.
"""

import os
import sys
import threading
import time
import webbrowser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ALIVE_PATH = "/__alive"
GRACE_SECONDS = 8        # no tab connected for this long -> stop
FIRST_TAB_SECONDS = 120  # nobody ever connected -> stop
PING_SECONDS = 2


class State:
    def __init__(self):
        self.lock = threading.Lock()
        self.clients = 0
        self.ever_connected = False
        self.last_seen = time.monotonic()
        self.started = time.monotonic()


STATE = State()


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        # pythonw has no stderr; stay silent.
        pass

    def end_headers(self):
        # Always pick up edited files on reload.
        if self.path.split("?", 1)[0] != ALIVE_PATH:
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def do_GET(self):
        if self.path.split("?", 1)[0] == ALIVE_PATH:
            self.hold_open()
        else:
            super().do_GET()

    def hold_open(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        with STATE.lock:
            STATE.clients += 1
            STATE.ever_connected = True
        try:
            while True:
                self.wfile.write(b": ping\n\n")
                self.wfile.flush()
                time.sleep(PING_SECONDS)
        except OSError:
            pass  # the tab closed or reloaded
        finally:
            with STATE.lock:
                STATE.clients -= 1
                STATE.last_seen = time.monotonic()


def watchdog(server):
    while True:
        time.sleep(1)
        now = time.monotonic()
        with STATE.lock:
            if STATE.clients > 0:
                continue
            if STATE.ever_connected:
                idle = now - STATE.last_seen > GRACE_SECONDS
            else:
                idle = now - STATE.started > FIRST_TAB_SECONDS
        if idle:
            server.shutdown()
            return


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
    url = f"http://localhost:{port}/"
    open_browser = os.environ.get("ADONIS_NO_BROWSER") != "1"

    ThreadingHTTPServer.daemon_threads = True
    try:
        # Loopback only: the app is not offered to the rest of the network.
        server = ThreadingHTTPServer(("127.0.0.1", port), partial(Handler, directory=ROOT))
    except OSError:
        # Port is taken, most likely by a copy of this server that is already running.
        if open_browser:
            webbrowser.open(url)
        return

    threading.Thread(target=watchdog, args=(server,), daemon=True).start()
    if open_browser:
        webbrowser.open(url)
    server.serve_forever()
    server.server_close()


if __name__ == "__main__":
    main()
