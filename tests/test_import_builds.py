import asyncio
import contextlib
import copy
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import genshin
from genshin.models.zzz import ZZZPartialAgent
from scripts import import_builds, storage
from test_storage import equipped_fixture, fixture
import test_storage


class FakeClient:
    """The HoYoLAB calls the importer makes, answered from the storage fixture."""

    def __init__(self, bangboo_error=None):
        self.raw = fixture()['agents'][0]['raw']
        self.bangboo_error = bangboo_error

    async def get_game_accounts(self):
        return [
            genshin.models.GenshinAccount(
                game_biz='nap_global',
                game_uid=123,
                level=60,
                nickname='Example',
                region='prod_gf_eu',
                region_name='Europe',
            )
        ]

    async def get_zzz_agents(self, uid):
        return [ZZZPartialAgent.model_validate(self.raw)]

    async def _request_zzz_record(self, endpoint, uid, payload):
        return {'avatar_list': [self.raw]}

    async def get_bangboos(self, uid):
        if self.bangboo_error:
            raise self.bangboo_error
        return []


class ImportTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        for module in (import_builds, storage):
            root_patch = patch.object(module, 'ROOT', self.root)
            root_patch.start()
            self.addCleanup(root_patch.stop)
        (self.root / '.env').write_text("ZZZ_UID=123\nHOYOLAB_COOKIES='ltoken_v2=private-test-value'\n")
        (self.root / 'data').mkdir()
        self.latest = self.root / 'data/latest.json'
        self.client = FakeClient()

    def run_import(self):
        stderr = io.StringIO()
        with (
            patch.object(import_builds.genshin, 'Client', return_value=self.client) as client,
            contextlib.redirect_stdout(io.StringIO()),
            contextlib.redirect_stderr(stderr),
        ):
            try:
                code = asyncio.run(import_builds.import_builds())
            finally:
                self.connections = client.call_count
        return code, stderr.getvalue()

    def saved_with_preferences(self):
        source = fixture()
        source['optimizer'] = {
            'version': 1,
            'profiles': {},
            'lockedAgents': [1011],
            'lockedDiscs': [],
            'discSnapshot': 'saved',
        }
        return source

    def test_valid_previous_preferences_are_carried_forward(self):
        self.latest.write_text(json.dumps(self.saved_with_preferences()))
        self.assertEqual(self.run_import()[0], 0)
        self.assertEqual(json.loads(self.latest.read_text())['optimizer']['lockedAgents'], [1011])
        self.assertEqual(list((self.root / 'data/imports').glob('unusable-*')), [])

    def test_unusable_previous_file_is_backed_up_and_fresh_builds_still_saved(self):
        outdated = self.saved_with_preferences()
        outdated['agents'][0]['build']['level'] = 1  # No longer matches its raw response.
        other_account = {**self.saved_with_preferences(), 'uid': '999'}
        for previous in [
            b'{"schemaVersion": 1, "agents": [',
            b'\xff',
            b'[]',
            json.dumps(outdated).encode(),
            json.dumps(other_account).encode(),
        ]:
            with self.subTest(previous=previous[:40]):
                self.latest.write_bytes(previous)
                existing = set((self.root / 'data/imports').glob('unusable-before-import-*.json'))
                code, stderr = self.run_import()
                self.assertEqual(code, import_builds.EXIT_LOCAL_DATA_SET_ASIDE)
                [backup] = set((self.root / 'data/imports').glob('unusable-before-import-*.json')) - existing
                self.assertEqual(backup.read_bytes(), previous)
                self.assertIn(backup.name, stderr)
                saved = json.loads(self.latest.read_text())
                self.assertNotIn('optimizer', saved)
                self.assertEqual(storage.validate_snapshot(saved, '123')['summary']['agents'], 1)

    def test_imported_data_that_fails_validation_never_replaces_latest(self):
        before = json.dumps(self.saved_with_preferences())
        self.latest.write_text(before)
        with patch.object(storage, 'validate_snapshot', side_effect=storage.SnapshotError('unsupported')):
            self.assertEqual(self.run_import()[0], import_builds.EXIT_PARTIAL)
        self.assertEqual(self.latest.read_text(), before)
        [partial] = (self.root / 'data/imports').glob('123-*.json')
        saved = json.loads(partial.read_text())
        self.assertFalse(saved['complete'])
        self.assertIn({'component': 'validation', 'errorType': 'SnapshotError'}, saved['failures'])

    def test_bangboo_authentication_errors_stop_the_import(self):
        for error in (genshin.InvalidCookies(), genshin.DataNotPublic()):
            self.client = FakeClient(bangboo_error=error)
            with self.subTest(error=type(error).__name__), self.assertRaises(type(error)):
                self.run_import()
        self.assertFalse((self.root / 'data/imports').exists())
        self.assertFalse(self.latest.exists())
        # Other Bangboo failures remain a partial import.
        self.client = FakeClient(bangboo_error=TimeoutError())
        self.assertEqual(self.run_import()[0], import_builds.EXIT_PARTIAL)

    def test_missing_configuration_fails_before_contacting_hoyolab(self):
        for env in [
            "HOYOLAB_COOKIES='ltoken_v2=private-test-value'\n",
            "ZZZ_UID=\nHOYOLAB_COOKIES='ltoken_v2=private-test-value'\n",
            "ZZZ_UID=example\nHOYOLAB_COOKIES='ltoken_v2=private-test-value'\n",
            "ZZZ_UID=123\nHOYOLAB_COOKIES=''\n",
        ]:
            (self.root / '.env').write_text(env)
            with self.subTest(env=env):
                code, stderr = self.run_import()
                self.assertEqual(code, import_builds.EXIT_CONFIG)
                self.assertEqual(self.connections, 0)
                self.assertNotIn('private-test-value', stderr)
        self.assertFalse(self.latest.exists())


class RefreshDiscInventoryTests(unittest.TestCase):
    @staticmethod
    def withheld(physical_id):
        item = test_storage.StorageTests.inventory_item(physical_id)
        item['needsReview'] = {
            'reason': 'equipped-observation-changed',
            'previousAgentId': 1011,
            'previousSlot': 5,
        }
        return item

    @staticmethod
    def refresh(items, worn):
        agents = equipped_fixture(worn)['agents']
        inventory = import_builds.refresh_disc_inventory({'version': 1, 'items': items}, agents)
        storage.validate_disc_inventory(inventory, agents)
        return inventory['items']

    def test_withheld_record_is_relinked_when_its_slot_shows_it_again(self):
        item = self.withheld('a' * 32)
        [relinked] = self.refresh([item], item['disc'])
        self.assertEqual(relinked['equipped'], {'agentId': 1011, 'slot': 5, 'match': 'exact-stats'})
        self.assertNotIn('needsReview', relinked)

    def test_withheld_record_is_not_relinked_when_the_slot_could_hold_another_record(self):
        scanned = test_storage.StorageTests.inventory_item
        disc = scanned('a' * 32)['disc']
        cases = [
            ('slot shows other stats', [self.withheld('a' * 32)], {**disc, 'level': 12}),
            ('identical withheld copies', [self.withheld('a' * 32), self.withheld('b' * 32)], disc),
            ('identical copy in storage', [self.withheld('a' * 32), scanned('b' * 32)], disc),
            ('slot linked to another record', [self.withheld('a' * 32), scanned('b' * 32, equipped=True)], disc),
        ]
        for label, items, worn in cases:
            with self.subTest(label):
                before = copy.deepcopy(items)
                self.assertEqual(self.refresh(items, worn), before)
