import http.client
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from http.server import ThreadingHTTPServer

from scripts import android_common, android_sessions, server


class LocalApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        cls.port = cls.httpd.server_address[1]
        server.HOSTS.add(f'127.0.0.1:{cls.port}')
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def request(self, method, path, headers=None, body=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        connection.request(method, path, headers=headers or {}, body=body)
        response = connection.getresponse()
        result = response.status, json.loads(response.read())
        connection.close()
        return result

    def test_configuration_is_not_served(self):
        for path in ('/.env', '/data/latest.json', '/scripts/server.py'):
            self.assertEqual(self.request('GET', path)[0], 404)

    def test_disc_editor_is_fixed_authenticated_and_import_guarded(self):
        status, catalog = self.request('GET', '/api/discs/editor')
        self.assertEqual(status, 200)
        self.assertIn('slotMains', catalog)
        self.assertEqual(self.request('POST', '/api/discs/edit')[0], 403)
        self.assertEqual(self.request('GET', '/api/discs/edit')[0], 404)
        headers = {'Origin': 'http://127.0.0.1:5173', 'X-Import-Token': server.TOKEN}
        with patch.dict(server.STATE, running=True), patch.object(server.disc_edits, 'mutate') as mutate:
            self.assertEqual(self.request('POST', '/api/discs/edit', headers, '{}')[0], 409)
            mutate.assert_not_called()
        with patch.object(server.disc_edits, 'mutate', return_value={'saved': True}) as mutate:
            self.assertEqual(
                self.request('POST', '/api/discs/edit', headers, '{"action":"delete"}'), (200, {'saved': True})
            )
            mutate.assert_called_once_with({'action': 'delete'})
        with patch.object(server.disc_edits, 'mutate', side_effect=ValueError('private-test-value')):
            status, body = self.request('POST', '/api/discs/edit', headers, '{}')
            self.assertEqual(status, 422)
            self.assertNotIn('private-test-value', json.dumps(body))

    def test_disc_editor_http_round_trip_on_isolated_inventory(self):
        import test_storage

        source = test_storage.fixture()
        item = test_storage.StorageTests.inventory_item('a' * 32)
        source['discInventory'] = {'version': 1, 'items': [item]}
        headers = {'Origin': 'http://127.0.0.1:5173', 'X-Import-Token': server.TOKEN}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'data').mkdir()
            (root / '.env').write_text('ZZZ_UID=123\n')
            (root / 'data/latest.json').write_text(json.dumps(source))
            with patch.object(server, 'ROOT', root), patch.object(server.storage, 'ROOT', root):
                disc = item['disc']
                changes = dict(
                    level=15,
                    main=dict(type=12102, value='30'),
                    substats=[
                        dict(type=20103, value='7.2'),
                        dict(type=21103, value='9.6'),
                        dict(type=12103, value='38'),
                        dict(type=23203, value='18'),
                    ],
                )

                def mutate(action, expected):
                    status, exported = self.request('GET', '/api/storage/export')
                    self.assertEqual(status, 200)
                    return self.request(
                        'POST',
                        '/api/discs/edit',
                        headers,
                        json.dumps(
                            dict(
                                action=action,
                                key='physical:' + 'a' * 32,
                                expectedHash=exported['hash'],
                                expectedDisc=expected,
                                changes=changes,
                            )
                        ),
                    )

                self.assertEqual(mutate('edit', disc), (200, {'saved': True}))
                status, public = self.request('GET', '/api/builds')
                self.assertEqual(status, 200)
                replacement = public['discEdits']['items'][0]['replacement']
                self.assertEqual(replacement['properties'][0]['value'], '7.2%')
                self.assertEqual(public['discInventory']['items'][0]['disc'], disc)
                self.assertEqual(mutate('delete', replacement), (200, {'saved': True}))
                self.assertEqual(self.request('GET', '/api/builds')[1]['summary']['discs'], 0)
                self.assertEqual(mutate('reset', None), (200, {'saved': True}))
                self.assertEqual(self.request('GET', '/api/builds')[1]['summary']['discs'], 1)

    def test_cross_origin_and_rebound_hosts_are_rejected(self):
        self.assertEqual(self.request('GET', '/api/builds', {'Origin': 'https://unrelated.example'})[0], 403)
        self.assertEqual(self.request('GET', '/api/import', {'Host': 'unrelated.example'})[0], 403)

    def test_refresh_requires_origin_and_current_token(self):
        self.assertEqual(self.request('POST', '/api/import')[0], 403)
        self.assertEqual(
            self.request('POST', '/api/import', {'Origin': 'http://127.0.0.1:5173', 'X-Import-Token': 'invalid'})[0],
            403,
        )
        with patch('scripts.server.Thread') as thread:
            headers = {'Origin': 'http://127.0.0.1:5173', 'X-Import-Token': server.TOKEN}
            self.assertEqual(self.request('POST', '/api/import', headers)[0], 202)
            self.assertEqual(self.request('POST', '/api/import', headers)[0], 409)
            thread.return_value.start.assert_called_once()
        with server.LOCK:
            server.STATE['running'] = False

    def test_public_snapshot_excludes_raw_upstream_fields(self):
        fixture = {
            'schemaVersion': 1,
            'uid': '1',
            'account': {'nickname': 'Example', 'unexpected': 'private'},
            'completedAt': '2026-01-01',
            'complete': True,
            'summary': {},
            'agents': [{'build': {'id': 1}, 'raw': {'private': 'secret'}}],
            'cookies': 'secret',
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'snapshot.json'
            path.write_text(json.dumps(fixture))
            result = server.public_snapshot(path)
        self.assertEqual(result['agents'], [{'id': 1}])
        self.assertNotIn('secret', json.dumps(result))
        self.assertNotIn('unexpected', result['account'])

    def test_missing_snapshot_produces_actionable_empty_state(self):
        with patch('scripts.server.public_snapshot', side_effect=FileNotFoundError):
            status, body = self.request('GET', '/api/builds')
        self.assertEqual(status, 404)
        self.assertIn('Refresh builds', body['error'])

    def test_restore_requires_origin_token_and_no_active_import(self):
        path = '/api/storage/restore'
        self.assertEqual(self.request('POST', path)[0], 403)
        headers = {'Origin': 'http://127.0.0.1:5173', 'X-Import-Token': server.TOKEN}
        with patch.dict(server.STATE, running=True), patch.object(server.storage, 'restore_snapshot') as restore:
            self.assertEqual(self.request('POST', path, headers, json.dumps({'payload': 'example'}))[0], 409)
            restore.assert_not_called()
        with patch.object(server.storage, 'restore_snapshot') as restore:
            self.assertEqual(
                self.request('POST', path, headers, json.dumps({'payload': 'example', 'expectedHash': 'expected'}))[0],
                200,
            )
            restore.assert_called_once_with('example', 'expected')

    def test_export_failure_does_not_leak_details(self):
        with patch.object(server.storage, 'export_snapshot', side_effect=ValueError('private-test-value')):
            status, body = self.request('GET', '/api/storage/export')
        self.assertEqual(status, 500)
        self.assertNotIn('private-test-value', json.dumps(body))

    def isolated_root(self, source=None):
        import test_storage

        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        (root / 'data').mkdir()
        (root / '.env').write_text('ZZZ_UID=123\n')
        (root / 'data/latest.json').write_text(json.dumps(source or test_storage.fixture()))
        for target in (server, server.storage):
            root_patch = patch.object(target, 'ROOT', root)
            root_patch.start()
            self.addCleanup(root_patch.stop)
        return root

    HEADERS = {'Origin': 'http://127.0.0.1:5173', 'X-Import-Token': server.TOKEN}

    def test_missing_uid_and_damaged_local_file_get_actionable_errors(self):
        root = self.isolated_root()
        (root / '.env').write_text('')
        for path in ('/api/config', '/api/storage/export'):
            status, body = self.request('GET', path)
            self.assertEqual(status, 503)
            self.assertIn('ZZZ_UID', body['error'])
        (root / '.env').write_text('ZZZ_UID=123\n')
        (root / 'data/latest.json').write_text('{"schemaVersion": 1, "uid"')
        status, body = self.request('GET', '/api/storage/export')
        self.assertEqual(status, 409)
        self.assertIn('load a saved version', body['error'])

    def test_restore_over_a_damaged_local_file_needs_an_explicit_null_hash(self):
        root = self.isolated_root()
        archive = self.request('GET', '/api/storage/export')[1]['payload']
        (root / 'data/latest.json').write_text('{"truncated": ')
        path = '/api/storage/restore'
        self.assertEqual(self.request('POST', path, self.HEADERS, json.dumps({'payload': archive}))[0], 422)
        status, body = self.request('POST', path, self.HEADERS, json.dumps({'payload': archive, 'expectedHash': 'old'}))
        self.assertEqual(status, 409)
        self.assertIn('Local builds changed', body['error'])
        self.assertEqual(
            self.request('POST', path, self.HEADERS, json.dumps({'payload': archive, 'expectedHash': None})),
            (200, {'restored': True}),
        )
        self.assertEqual(self.request('GET', '/api/storage/export')[1]['payload'], archive)
        [backup] = (root / 'data/imports').glob('before-drive-load-*.json')
        self.assertEqual(backup.read_text(), '{"truncated": ')

    def test_validation_failures_are_422_and_stale_writes_are_409(self):
        import test_storage

        source = test_storage.fixture()
        item = test_storage.StorageTests.inventory_item('a' * 32)
        source['discInventory'] = {'version': 1, 'items': [item]}
        self.isolated_root(source)
        current = self.request('GET', '/api/storage/export')[1]['hash']
        settings = {'version': 1, 'profiles': {}, 'lockedAgents': [], 'lockedDiscs': [], 'discSnapshot': 'saved'}

        def post(path, body):
            return self.request('POST', path, self.HEADERS, json.dumps(body))

        status, body = post('/api/optimizer', {'settings': {**settings, 'version': 2}, 'expectedHash': current})
        self.assertEqual((status, body['error']), (422, 'Invalid optimizer preferences. Reload and try again.'))
        self.assertEqual(post('/api/optimizer', {'settings': settings, 'expectedHash': 'stale'})[0], 409)
        self.assertEqual(post('/api/optimizer', {'settings': settings})[0], 422)
        edit = dict(
            action='edit',
            key='physical:' + 'a' * 32,
            expectedHash=current,
            expectedDisc=item['disc'],
            changes=dict(level=99, main=dict(type=12102, value='30'), substats=[]),
        )
        status, body = post('/api/discs/edit', edit)
        self.assertEqual((status, body['error']), (422, 'Level must be between 0 and 15.'))
        self.assertEqual(post('/api/discs/edit', {**edit, 'expectedHash': 'stale'})[0], 409)
        self.assertEqual(post('/api/discs/edit', {**edit, 'key': '1011:9'})[0], 409)
        self.assertEqual(self.request('GET', '/api/storage/export')[1]['hash'], current)

    def test_request_bodies_are_read_before_taking_the_lock(self):
        read_while_locked = []
        original = server.Handler.body

        def body(handler, *args, **kwargs):
            read_while_locked.append(server.LOCK.locked())
            return original(handler, *args, **kwargs)

        with (
            patch.object(server.Handler, 'body', body),
            patch.object(server.storage, 'save_optimizer'),
            patch.object(server.storage, 'restore_snapshot'),
            patch.object(server.disc_edits, 'mutate', return_value={'saved': True}),
        ):
            for path in ('/api/optimizer', '/api/storage/restore', '/api/discs/edit'):
                payload = {'settings': {}, 'payload': '', 'expectedHash': None}
                self.assertEqual(self.request('POST', path, self.HEADERS, json.dumps(payload))[0], 200)
            self.assertEqual(self.request('POST', '/api/optimizer', self.HEADERS, '{')[0], 400)
        self.assertEqual(read_while_locked, [False] * 4)

    def test_import_exit_codes_produce_distinct_messages(self):
        class Process:
            def __init__(self, code):
                self.code = code
                self.stdout = iter(['Imported 1/1: Example\n'])

            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

            def wait(self):
                return self.code

        results = {}
        for code in (0, 1, 2, 3, 4):
            with patch.dict(server.STATE), patch.object(server.subprocess, 'Popen', return_value=Process(code)):
                server.run_import()
                results[code] = (server.STATE['outcome'], server.STATE['message'])
        self.assertEqual(results[0][0], 'success')
        self.assertEqual(results[3][0], 'warning')
        self.assertIn('backed up', results[3][1])
        self.assertIn('ZZZ_UID', results[4][1])
        self.assertIn('cookies', results[1][1])
        self.assertEqual(len({message for _, message in results.values()}), 5)

    def test_unusable_retained_recommendations_do_not_break_the_builds_view(self):
        import test_storage

        source = server.storage.validate_snapshot(test_storage.fixture(), '123')
        source['agents'][0]['raw']['equip_plan_info'] = 'x'  # As written before validation existed.
        self.isolated_root(source)
        status, body = self.request('GET', '/api/builds')
        self.assertEqual(status, 200)
        self.assertEqual(body['agents'][0]['id'], 1011)

    def test_android_api_exposes_only_fixed_scan_operations(self):
        status = {'adb': {'installed': True}, 'devices': [], 'ocr': {'ready': True}}
        with patch.object(server.android_scan, 'scanner_status', return_value=status):
            self.assertEqual(self.request('GET', '/api/android/status'), (200, status))
        headers = {
            'Origin': 'http://127.0.0.1:5173',
            'X-Import-Token': server.TOKEN,
            'Content-Type': 'application/json',
        }
        self.assertEqual(
            self.request('POST', '/api/android/shell', headers, json.dumps({'command': 'anything'}))[0],
            404,
        )
        exported = {'payload': json.dumps({'uid': '1'}), 'hash': 'h' * 64}
        session = {
            'id': 'a' * 32,
            'items': [],
            'scope': {'mode': 'manual-selection'},
        }
        with (
            patch.object(server.storage, 'export_snapshot', return_value=exported),
            patch.object(server.android_scan, 'create_session', return_value=session) as create,
        ):
            response = self.request(
                'POST',
                '/api/android/sessions',
                headers,
                json.dumps({'serial': 'device', 'scope': 'all', 'filters': 'S rank'}),
            )
        self.assertEqual(response, (201, session))
        create.assert_called_once_with(
            'device',
            'all',
            'S rank',
            {'uid': '1'},
            'manual-selection',
            source_hash='h' * 64,
        )

    def test_android_status_failures_are_reported_without_details(self):
        with patch.object(
            server.android_scan,
            'scanner_status',
            side_effect=server.android_scan.AndroidScanError('The Android device did not respond in time.'),
        ):
            self.assertEqual(
                self.request('GET', '/api/android/status'),
                (503, {'error': 'The Android device did not respond in time.'}),
            )
        with patch.object(server.android_scan, 'scanner_status', side_effect=OSError('private-test-value')):
            status, body = self.request('GET', '/api/android/status')
        self.assertEqual(status, 500)
        self.assertNotIn('private-test-value', json.dumps(body))

    def test_android_accept_checks_import_and_builds_in_one_lock_hold(self):
        headers = {'Origin': 'http://127.0.0.1:5173', 'X-Import-Token': server.TOKEN}
        path = f'/api/android/sessions/{"a" * 32}/accept'
        exported = {'payload': json.dumps({'uid': '1'}), 'hash': 'h' * 64}

        def accept(session_id, source, source_hash, commit):
            self.assertTrue(server.LOCK.locked())
            self.assertFalse(server.STATE['running'])
            return {'session': {'id': session_id, 'status': 'accepted'}}

        with (
            patch.object(server.storage, 'export_snapshot', return_value=exported),
            patch.object(server.android_scan, 'accept_session', side_effect=accept) as accepted,
        ):
            with patch.dict(server.STATE, running=True):
                self.assertEqual(self.request('POST', path, headers, '{}')[0], 409)
            accepted.assert_not_called()
            # The client no longer supplies the hash; a stale value is ignored.
            self.assertEqual(
                self.request('POST', path, headers, json.dumps({'expectedHash': 'stale'})),
                (200, {'id': 'a' * 32, 'status': 'accepted'}),
            )
        accepted.assert_called_once_with('a' * 32, {'uid': '1'}, 'h' * 64, server.commit_scan)

    def test_android_accept_writes_validated_builds_before_ending_the_scan(self):
        import test_android_scan
        import test_storage

        headers = {'Origin': 'http://127.0.0.1:5173', 'X-Import-Token': server.TOKEN}
        path = f'/api/android/sessions/{"a" * 32}/accept'
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'data').mkdir()
            (root / '.env').write_text('ZZZ_UID=123\n')
            latest = root / 'data/latest.json'
            latest.write_text(json.dumps(test_storage.fixture()))
            invalid = test_android_scan.disc()
            invalid['icon'] = None
            session = {
                'version': 1,
                'id': 'a' * 32,
                'uid': '123',
                'createdAt': test_android_scan.STAMP,
                'updatedAt': test_android_scan.STAMP,
                'status': 'reviewing',
                'serial': 'test',
                'device': {'model': 'Fixture'},
                'message': '',
                'scope': {
                    'requested': 'all',
                    'filters': 'None recorded',
                    'mode': 'manual-selection',
                    'coverage': 'partial',
                    'coverageVerified': False,
                },
                'items': [test_android_scan.staged_item('1' * 16, invalid)],
            }
            with (
                patch.object(server, 'ROOT', root),
                patch.object(server.storage, 'ROOT', root),
                patch.object(android_common, 'SCAN_ROOT', root / 'data/android-scans'),
            ):
                android_sessions._save_session(session)
                before = latest.read_text()
                self.assertEqual(
                    self.request('POST', path, headers, '{}'),
                    (422, {'error': 'The scanned inventory contains an invalid Drive Disc.'}),
                )
                self.assertEqual(latest.read_text(), before)
                self.assertEqual(android_sessions._load_session('a' * 32)['status'], 'reviewing')

                session['items'] = [test_android_scan.staged_item('1' * 16, test_android_scan.disc())]
                android_sessions._save_session(session)
                status, body = self.request('POST', path, headers, '{}')
                self.assertEqual((status, body['status']), (200, 'accepted'))
                stored = json.loads(latest.read_text())
                self.assertEqual(len(stored['discInventory']['items']), 1)
                self.assertEqual(stored['summary']['scannedDiscs'], 1)
