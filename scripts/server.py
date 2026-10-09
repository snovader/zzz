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
    from scripts import android_scan, disc_edits, storage
    from scripts.display import public_agent
    from scripts.import_builds import EXIT_CONFIG, EXIT_LOCAL_DATA_SET_ASIDE, EXIT_PARTIAL, write_snapshot
except ModuleNotFoundError:
    import android_scan
    import disc_edits
    import storage
    from display import public_agent
    from import_builds import EXIT_CONFIG, EXIT_LOCAL_DATA_SET_ASIDE, EXIT_PARTIAL, write_snapshot

ROOT = Path(__file__).resolve().parents[1]
TOKEN = secrets.token_urlsafe(32)
LOCK = threading.Lock()
STATE = {'running': False, 'message': '', 'outcome': None, 'finishedAt': None}
ORIGINS = {'http://127.0.0.1:5173', 'http://localhost:5173'}
HOSTS = {'127.0.0.1:8765', 'localhost:8765', '127.0.0.1:5173', 'localhost:5173'}


def public_snapshot(path=None):
    if path is None:
        path = ROOT / 'data/latest.json'
    source = json.loads(path.read_text())
    # Explicit boundary: never send raw upstream responses or local config.
    return {
        'schemaVersion': source['schemaVersion'],
        'uid': source['uid'],
        'account': {k: source.get('account', {}).get(k) for k in ('nickname', 'level', 'server')},
        'completedAt': source['completedAt'],
        'complete': source['complete'],
        'summary': source['summary'],
        'agents': [public_agent(entry) for entry in source['agents']],
        **({'discInventory': source['discInventory']} if 'discInventory' in source else {}),
        **({'discEdits': source['discEdits']} if 'discEdits' in source else {}),
        **({'optimizer': storage.validate_settings(source['optimizer'])} if 'optimizer' in source else {}),
    }


def error_status(error):
    """HTTP status for a storage.SnapshotError, whose message is safe to show."""
    if isinstance(error, storage.ConfigError):
        return 503
    if isinstance(error, storage.ConflictError):
        return 409
    return 422


# Fixed messages for local-data writes that fail outside the validators.
INVALID_REQUEST = {
    '/api/storage/restore': 'The saved version could not be loaded. Your previous builds are preserved.',
    '/api/optimizer': 'The preferences could not be saved. Reload and try again.',
    '/api/discs/edit': 'The disc could not be saved. Reload and check the entered values.',
}
WRITE_FAILED = {
    '/api/storage/restore': 'The saved version could not be written. Your previous builds are preserved.',
    '/api/optimizer': 'The preferences could not be written. Your previous builds are preserved.',
    '/api/discs/edit': 'The disc could not be written. Your previous builds are preserved.',
}


def run_import():
    outcome, message = 'error', 'Import stopped unexpectedly. Your previous builds are still available.'
    try:
        with subprocess.Popen(
            [sys.executable, '-u', 'scripts/import_builds.py'],
            cwd=ROOT,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        ) as process:
            for line in process.stdout:
                progress = re.match(r'Imported (\d+)/(\d+):', line)
                if progress:
                    with LOCK:
                        STATE['message'] = f'Importing Agent {progress[1]} of {progress[2]}…'
            code = process.wait()
        if code == 0:
            outcome, message = 'success', 'All equipped builds refreshed.'
        elif code == EXIT_PARTIAL:
            message = 'Some data could not be imported. Your previous complete import is still shown. Try again.'
        elif code == EXIT_LOCAL_DATA_SET_ASIDE:
            outcome = 'warning'
            message = (
                'Builds refreshed, but the previous local builds file could not be read for this UID. '
                'It was backed up to data/imports/; its optimizer preferences, disc corrections and '
                'scanned inventory were not carried over.'
            )
        elif code == EXIT_CONFIG:
            message = 'Set HOYOLAB_COOKIES and a numeric ZZZ_UID in .env, then try again.'
        else:
            message = 'Import failed. Check your HoYoLAB session cookies and connection, then try again.'
    except Exception:
        pass
    finally:
        with LOCK:
            STATE.update(
                running=False, outcome=outcome, message=message, finishedAt=datetime.now(timezone.utc).isoformat()
            )


def commit_scan(snapshot):
    """Validate and store an accepted Android scan; raises before any write."""
    validated = storage.validate_snapshot(snapshot, storage.config()['uid'])
    write_snapshot(ROOT / 'data/latest.json', json.dumps(validated, ensure_ascii=False, indent=2) + '\n')
    return validated


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, code, body):
        payload = json.dumps(body).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(payload)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(payload)

    def reply_png(self, path):
        payload = path.read_bytes()
        self.send_response(200)
        self.send_header('Content-Type', 'image/png')
        self.send_header('Content-Length', str(len(payload)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(payload)

    def body(self, maximum=100_000):
        length = int(self.headers.get('Content-Length', '0'))
        if length <= 0 or length > maximum:
            raise ValueError('invalid body size')
        self.connection.settimeout(20)
        return json.loads(self.rfile.read(length))

    def authorized(self):
        if self.headers.get('Origin') not in ORIGINS or not secrets.compare_digest(
            self.headers.get('X-Import-Token', ''), TOKEN
        ):
            self.reply(403, {'error': 'Reload this page before changing local data.'})
            return False
        return True

    def allowed(self):
        if self.headers.get('Host') not in HOSTS:
            self.reply(403, {'error': 'Unrecognized local host.'})
            return False
        origin = self.headers.get('Origin')
        if origin and origin not in ORIGINS:
            self.reply(403, {'error': 'Unrecognized origin.'})
            return False
        return True

    def do_GET(self):
        if not self.allowed():
            return
        if self.path == '/api/config':
            try:
                self.reply(200, storage.config())
            except storage.ConfigError as error:
                self.reply(error_status(error), {'error': str(error)})
        elif self.path == '/api/storage/export':
            try:
                self.reply(200, storage.export_snapshot())
            except FileNotFoundError:
                self.reply(404, {'error': 'Import your builds before saving to Google Drive.'})
            except storage.SnapshotError as error:
                self.reply(error_status(error), {'error': str(error)})
            except Exception:
                self.reply(500, {'error': 'The local snapshot could not be exported. Try again.'})
        elif self.path == '/api/builds':
            try:
                self.reply(200, public_snapshot())
            except FileNotFoundError:
                self.reply(404, {'error': 'No builds imported yet. Use Refresh builds to import your account.'})
            except Exception:
                self.reply(
                    500, {'error': 'The saved import could not be read. Refresh builds or load a saved version.'}
                )
        elif self.path == '/api/import':
            with LOCK:
                self.reply(200, {**STATE, 'token': TOKEN})
        elif self.path == '/api/discs/editor':
            self.reply(200, disc_edits.editor_catalog())
        elif self.path == '/api/android/status':
            try:
                self.reply(200, android_scan.scanner_status())
            except android_scan.AndroidScanError as error:
                self.reply(503, {'error': str(error)})
            except Exception:
                self.reply(500, {'error': 'The Android scanner status could not be read. Check device and retry.'})
        elif re.fullmatch(r'/api/android/sessions/[a-f0-9]{32}', self.path):
            try:
                session_id = self.path.rsplit('/', 1)[-1]
                self.reply(200, android_scan.public_session(android_scan._load_session(session_id)))
            except android_scan.AndroidScanError as error:
                self.reply(404, {'error': str(error)})
            except Exception:
                self.reply(500, {'error': 'The Android scan session could not be read.'})
        elif match := re.fullmatch(r'/api/android/scans/([a-f0-9]{32})/captures/([a-f0-9]{16})\.png', self.path):
            try:
                self.reply_png(android_scan.screenshot_path(match[1], match[2]))
            except android_scan.AndroidScanError as error:
                self.reply(404, {'error': str(error)})
        else:
            self.reply(404, {'error': 'Not found.'})

    def do_POST(self):
        if not self.allowed():
            return
        android_path = self.path == '/api/android/sessions' or re.fullmatch(
            r'/api/android/sessions/[a-f0-9]{32}/(?:capture|review|cancel|accept)', self.path
        )
        if (
            self.path not in ('/api/import', '/api/storage/restore', '/api/optimizer', '/api/discs/edit')
            and not android_path
        ):
            return self.reply(404, {'error': 'Not found.'})
        if not self.authorized():
            return
        if android_path:
            try:
                body = self.body()
                parts = self.path.split('/')
                action = parts[5] if len(parts) > 5 else 'create'
                if action == 'cancel':
                    session = android_scan.cancel_session(parts[4])
                elif action == 'review':
                    session = android_scan.review_item(parts[4], body['captureId'], body['decision'])
                elif action == 'accept':
                    # The import check, stale-snapshot comparison, validation,
                    # and write all happen in one LOCK hold.
                    with LOCK:
                        if STATE['running']:
                            return self.reply(409, {'error': 'Wait for the HoYoLAB import to finish before scanning.'})
                        current = storage.export_snapshot()
                        accepted = android_scan.accept_session(
                            parts[4], json.loads(current['payload']), current['hash'], commit_scan
                        )
                    session = accepted['session']
                else:
                    with LOCK:
                        if STATE['running']:
                            return self.reply(409, {'error': 'Wait for the HoYoLAB import to finish before scanning.'})
                    current = storage.export_snapshot()
                    source = json.loads(current['payload'])
                    if action == 'capture':
                        session = android_scan.capture_item(parts[4], source, current['hash'])
                    else:
                        session = android_scan.create_session(
                            body['serial'],
                            body.get('scope', 'all'),
                            body.get('filters', ''),
                            source,
                            body.get('mode', 'manual-selection'),
                            source_hash=current['hash'],
                        )
                        if session['scope']['mode'] == 'automatic-2340x1080':
                            Thread(
                                target=android_scan.run_automatic_scan,
                                args=(session['id'], source, current['hash']),
                                daemon=True,
                            ).start()
                return self.reply(201 if action == 'create' else 200, session)
            except FileNotFoundError:
                return self.reply(404, {'error': 'Import your HoYoLAB builds before scanning Android inventory.'})
            except android_scan.AndroidScanError as error:
                return self.reply(409, {'error': str(error)})
            except storage.SnapshotError as error:
                return self.reply(422, {'error': str(error)})
            except (KeyError, TypeError, ValueError):
                return self.reply(422, {'error': 'The Android scan request is invalid.'})
            except Exception:
                return self.reply(
                    500, {'error': 'The Android scan could not be completed. Existing inventory is preserved.'}
                )
        if self.path == '/api/import':
            with LOCK:
                if STATE['running']:
                    return self.reply(409, {'error': 'An import is already running.'})
                STATE.update(running=True, message='Connecting to HoYoLAB…', outcome=None, finishedAt=None)
            Thread(target=run_import, daemon=True).start()
            return self.reply(202, {'started': True})
        # Read the body before taking LOCK so a slow client cannot stall other requests.
        try:
            body = self.body(storage.MAX_BYTES)
        except Exception:
            return self.reply(400, {'error': 'The request could not be read. Reload and try again.'})
        with LOCK:
            if STATE['running']:
                return self.reply(409, {'error': 'An import is already running.'})
            try:
                if self.path == '/api/discs/edit':
                    return self.reply(200, disc_edits.mutate(body))
                if self.path == '/api/optimizer':
                    storage.save_optimizer(body['settings'], body['expectedHash'])
                    return self.reply(200, {'saved': True})
                # expectedHash is required; null means no usable local file was found.
                storage.restore_snapshot(body['payload'], body['expectedHash'])
                return self.reply(200, {'restored': True})
            except storage.SnapshotError as error:
                return self.reply(error_status(error), {'error': str(error)})
            except FileNotFoundError:
                return self.reply(404, {'error': 'Import your builds before changing local data.'})
            except (KeyError, TypeError, ValueError):
                return self.reply(422, {'error': INVALID_REQUEST[self.path]})
            except Exception:
                return self.reply(500, {'error': WRITE_FAILED[self.path]})


if __name__ == '__main__':
    print('Local build API: http://127.0.0.1:8765', flush=True)
    ThreadingHTTPServer(('127.0.0.1', 8765), Handler).serve_forever()
