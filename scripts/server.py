"""Loopback-only build data API. No cookie values are ever returned to the UI."""
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import secrets
import subprocess
import sys
import threading
from threading import Thread
try:
    from scripts import storage
    from scripts.display import public_agent
except ModuleNotFoundError:
    import storage
    from display import public_agent

ROOT = Path(__file__).resolve().parents[1]
TOKEN = secrets.token_urlsafe(32)
LOCK = threading.Lock()
STATE = {"running": False, "message": "", "outcome": None, "finishedAt": None}
ORIGINS = {"http://127.0.0.1:5173", "http://localhost:5173"}
HOSTS = {"127.0.0.1:8765", "localhost:8765", "127.0.0.1:5173", "localhost:5173"}


def public_snapshot(path=ROOT / "data/latest.json"):
    source = json.loads(path.read_text())
    # Explicit boundary: never send raw upstream responses or local config.
    return {
        "schemaVersion": source["schemaVersion"],
        "uid": source["uid"],
        "account": {k: source.get("account", {}).get(k) for k in ("nickname", "level", "server")},
        "completedAt": source["completedAt"],
        "complete": source["complete"],
        "summary": source["summary"],
        "agents": [public_agent(entry) for entry in source["agents"]],
        **({"optimizer": storage.validate_settings(source["optimizer"])} if "optimizer" in source else {}),
    }


def run_import():
    outcome, message = "error", "Import stopped unexpectedly. Your previous builds are still available."
    try:
        with subprocess.Popen(
            [sys.executable, "-u", "scripts/import_builds.py"], cwd=ROOT,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        ) as process:
            for line in process.stdout:
                progress = re.match(r"Imported (\d+)/(\d+):", line)
                if progress:
                    with LOCK:
                        STATE["message"] = f"Importing Agent {progress[1]} of {progress[2]}…"
            code = process.wait()
        if code == 0:
            outcome, message = "success", "All equipped builds refreshed."
        elif code == 2:
            message = "Some data could not be imported. Your previous complete import is still shown. Try again."
        else:
            message = "Import failed. Check your HoYoLAB session cookies and connection, then try again."
    except Exception:
        pass
    finally:
        with LOCK:
            STATE.update(running=False, outcome=outcome, message=message, finishedAt=datetime.now(timezone.utc).isoformat())


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, code, body):
        payload = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(payload)

    def allowed(self):
        if self.headers.get("Host") not in HOSTS:
            self.reply(403, {"error": "Unrecognized local host."})
            return False
        origin = self.headers.get("Origin")
        if origin and origin not in ORIGINS:
            self.reply(403, {"error": "Unrecognized origin."})
            return False
        return True

    def do_GET(self):
        if not self.allowed():
            return
        if self.path == "/api/config":
            self.reply(200, storage.config())
        elif self.path == "/api/storage/export":
            try:
                self.reply(200, storage.export_snapshot())
            except FileNotFoundError:
                self.reply(404, {"error": "Import your builds before saving to Google Drive."})
            except Exception:
                self.reply(422, {"error": "The local snapshot could not be validated for saving."})
        elif self.path == "/api/builds":
            try:
                self.reply(200, public_snapshot())
            except FileNotFoundError:
                self.reply(404, {"error": "No builds imported yet. Use Refresh builds to import your account."})
            except Exception:
                self.reply(500, {"error": "The saved import could not be read. Refresh builds to try again."})
        elif self.path == "/api/import":
            with LOCK:
                self.reply(200, {**STATE, "token": TOKEN})
        else:
            self.reply(404, {"error": "Not found."})

    def do_POST(self):
        if not self.allowed():
            return
        if self.path not in ("/api/import", "/api/storage/restore", "/api/optimizer"):
            return self.reply(404, {"error": "Not found."})
        if self.headers.get("Origin") not in ORIGINS or not secrets.compare_digest(self.headers.get("X-Import-Token", ""), TOKEN):
            return self.reply(403, {"error": "Reload this page before refreshing builds."})
        with LOCK:
            if STATE["running"]:
                return self.reply(409, {"error": "An import is already running."})
            if self.path in ("/api/storage/restore", "/api/optimizer"):
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                    if length <= 0 or length > storage.MAX_BYTES:
                        return self.reply(413, {"error": "The saved version is too large or invalid."})
                    self.connection.settimeout(20)
                    body = json.loads(self.rfile.read(length))
                    if self.path == '/api/optimizer':
                        storage.save_optimizer(body['settings'], body['expectedHash'])
                        return self.reply(200, {"saved": True})
                    storage.restore_snapshot(body['payload'], body.get('expectedHash'))
                    return self.reply(200, {"restored": True})
                except storage.SnapshotError as error:
                    return self.reply(409, {"error": str(error)})
                except Exception:
                    return self.reply(422, {"error": "The saved version could not be loaded. Your previous builds are preserved."})
            STATE.update(running=True, message="Connecting to HoYoLAB…", outcome=None, finishedAt=None)
        Thread(target=run_import, daemon=True).start()
        self.reply(202, {"started": True})


if __name__ == "__main__":
    print("Local build API: http://127.0.0.1:8765", flush=True)
    ThreadingHTTPServer(("127.0.0.1", 8765), Handler).serve_forever()
