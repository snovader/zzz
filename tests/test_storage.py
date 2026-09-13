import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from genshin.models.zzz import ZZZFullAgent, ZZZPartialAgent
from scripts import storage


def fixture():
    raw = dict(id=1011, element_type=200, rarity='A', name_mi18n='Test Agent',
               full_name_mi18n='Test Agent', avatar_profession=1,
               group_icon_path='', hollow_icon_path='', role_square_url='',
               camp_name_mi18n='Example', level=60, rank=0, properties=[],
               equip=[], skills=[], ranks=[], role_vertical_painting_url='',
               skill_awaken=dict(has_awaken_system=False, awaken_level=0,
                                 awaken_max_level=0, skill_awaken_items=[]))
    timestamp = '2026-01-01T00:00:00+00:00'
    return dict(schemaVersion=1, uid='123', source='hoyolab',
                scope='currently-equipped', complete=True, startedAt=timestamp,
                completedAt=timestamp, account=dict(uid='123', nickname='Example', level=60, server='prod_gf_eu'),
                agents=[dict(observedAt=timestamp, raw=raw, build=ZZZFullAgent.model_validate(raw).model_dump(mode='json'))],
                roster=[ZZZPartialAgent.model_validate(raw).model_dump(mode='json')], bangboos=[])


class StorageTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.patch = patch.object(storage, 'ROOT', self.root)
        self.patch.start()
        self.addCleanup(self.patch.stop)
        (self.root / '.env').write_text("ZZZ_UID=123\nHOYOLAB_COOKIES='private-test-value'\n")
        (self.root / 'data').mkdir()
        self.latest = self.root / 'data/latest.json'
        self.latest.write_text(json.dumps(fixture()))

    def test_config_exposes_only_public_client_and_uid(self):
        self.assertEqual(storage.config(), {'uid':'123', 'googleClientId':''})

    def test_export_round_trip_retains_raw_and_strips_unknown_fields(self):
        source = fixture()
        source['cookies'] = 'private-test-value'
        source['account']['extra'] = 'private-test-value'
        self.latest.write_text(json.dumps(source))
        exported = storage.export_snapshot()
        self.assertNotIn('private-test-value',exported['payload'])
        restored = storage.validate_snapshot(json.loads(exported['payload']), '123')
        self.assertEqual(restored['agents'][0]['raw'], source['agents'][0]['raw'])
        self.assertEqual(restored['summary']['agents'], 1)

    def test_restore_backs_up_exact_previous_bytes_and_checks_local_changes(self):
        before = self.latest.read_bytes()
        exported = storage.export_snapshot()
        next_source = json.loads(exported['payload'])
        next_source['account']['nickname'] = 'Restored'
        payload = json.dumps(next_source)
        with self.assertRaisesRegex(storage.SnapshotError,'Local builds changed'):
            storage.restore_snapshot(payload, 'stale-hash')
        self.assertEqual(self.latest.read_bytes(),before)
        storage.restore_snapshot(payload, exported['hash'])
        backups = list((self.root / 'data/imports').glob('before-drive-load-*.json'))
        self.assertEqual(len(backups),1)
        self.assertEqual(backups[0].read_bytes(),before)
        self.assertEqual(json.loads(self.latest.read_text())['account']['nickname'],'Restored')
        self.assertEqual(self.latest.stat().st_mode & 0o777,0o600)

    def test_invalid_snapshots_cannot_replace_local_builds(self):
        original = fixture()
        variants = []
        for key,value in [('uid','999'),('complete',False),('schemaVersion',2)]:
            source=copy.deepcopy(original)
            source[key]=value
            variants.append(source)
        source=copy.deepcopy(original)
        source['agents'][0]['build']['level']=1
        variants.append(source)
        source=copy.deepcopy(original)
        source['agents'][0]['raw']['skill_awaken']['access_token']='private-test-value'
        variants.append(source)
        source=copy.deepcopy(original)
        source['agents'].append(copy.deepcopy(source['agents'][0]))
        variants.append(source)
        before=self.latest.read_bytes()
        for source in variants:
            with self.assertRaises(storage.SnapshotError):
                storage.restore_snapshot(json.dumps(source),storage.export_snapshot()['hash'])
            self.assertEqual(self.latest.read_bytes(),before)
