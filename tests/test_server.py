import http.client
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from http.server import ThreadingHTTPServer

from scripts import server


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

    def test_cross_origin_and_rebound_hosts_are_rejected(self):
        self.assertEqual(self.request('GET', '/api/builds', {'Origin':'https://unrelated.example'})[0],403)
        self.assertEqual(self.request('GET', '/api/import', {'Host':'unrelated.example'})[0],403)

    def test_refresh_requires_origin_and_current_token(self):
        self.assertEqual(self.request('POST','/api/import')[0],403)
        self.assertEqual(self.request('POST','/api/import',{'Origin':'http://127.0.0.1:5173','X-Import-Token':'invalid'})[0],403)
        with patch('scripts.server.Thread') as thread:
            headers={'Origin':'http://127.0.0.1:5173','X-Import-Token':server.TOKEN}
            self.assertEqual(self.request('POST','/api/import',headers)[0],202)
            self.assertEqual(self.request('POST','/api/import',headers)[0],409)
            thread.return_value.start.assert_called_once()
        with server.LOCK:
            server.STATE['running']=False

    def test_public_snapshot_excludes_raw_upstream_fields(self):
        fixture={'schemaVersion':1,'uid':'1','account':{'nickname':'Example','unexpected':'private'},'completedAt':'2026-01-01','complete':True,'summary':{},'agents':[{'build':{'id':1},'raw':{'private':'secret'}}], 'cookies':'secret'}
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'snapshot.json'
            path.write_text(json.dumps(fixture))
            result=server.public_snapshot(path)
        self.assertEqual(result['agents'],[{'id':1}])
        self.assertNotIn('secret',json.dumps(result))
        self.assertNotIn('unexpected',result['account'])

    def test_missing_snapshot_produces_actionable_empty_state(self):
        with patch('scripts.server.public_snapshot',side_effect=FileNotFoundError):
            status, body=self.request('GET','/api/builds')
        self.assertEqual(status,404)
        self.assertIn('Refresh builds',body['error'])

    def test_restore_requires_origin_token_and_no_active_import(self):
        path='/api/storage/restore'
        self.assertEqual(self.request('POST',path)[0],403)
        headers={'Origin':'http://127.0.0.1:5173','X-Import-Token':server.TOKEN}
        with patch.dict(server.STATE,running=True), patch.object(server.storage,'restore_snapshot') as restore:
            self.assertEqual(self.request('POST',path,headers,json.dumps({'payload':'example'}))[0],409)
            restore.assert_not_called()
        with patch.object(server.storage,'restore_snapshot') as restore:
            self.assertEqual(self.request('POST',path,headers,json.dumps({'payload':'example','expectedHash':'expected'}))[0],200)
            restore.assert_called_once_with('example','expected')

    def test_export_failure_does_not_leak_details(self):
        with patch.object(server.storage,'export_snapshot',side_effect=ValueError('private-test-value')):
            status,body=self.request('GET','/api/storage/export')
        self.assertEqual(status,422)
        self.assertNotIn('private-test-value',json.dumps(body))
