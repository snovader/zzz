import copy
import json
import os
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from genshin.models.zzz import ZZZFullAgent, ZZZPartialAgent
from scripts import import_builds, storage


def fixture():
    raw = dict(
        id=1011,
        element_type=200,
        rarity='A',
        name_mi18n='Test Agent',
        full_name_mi18n='Test Agent',
        avatar_profession=1,
        group_icon_path='',
        hollow_icon_path='',
        role_square_url='',
        camp_name_mi18n='Example',
        level=60,
        rank=0,
        properties=[],
        equip=[],
        skills=[],
        ranks=[],
        role_vertical_painting_url='',
        skill_awaken=dict(has_awaken_system=False, awaken_level=0, awaken_max_level=0, skill_awaken_items=[]),
    )
    timestamp = '2026-01-01T00:00:00+00:00'
    return dict(
        schemaVersion=1,
        uid='123',
        source='hoyolab',
        scope='currently-equipped',
        complete=True,
        startedAt=timestamp,
        completedAt=timestamp,
        account=dict(uid='123', nickname='Example', level=60, server='prod_gf_eu'),
        agents=[dict(observedAt=timestamp, raw=raw, build=ZZZFullAgent.model_validate(raw).model_dump(mode='json'))],
        roster=[ZZZPartialAgent.model_validate(raw).model_dump(mode='json')],
        bangboos=[],
    )


def equipped_fixture(disc):
    """The fixture with Agent 1011 wearing a HoYoLAB observation of `disc`."""
    source = fixture()
    raw = source['agents'][0]['raw']

    def stat(value):
        return dict(property_name=value['name'], property_id=value['type'], base=value['value'])

    effect = disc['set_effect']
    raw['equip'] = [
        dict(
            id=34145,
            level=disc['level'],
            name=disc['name'],
            icon=disc['icon'],
            rarity=disc['rarity'],
            main_properties=[stat(s) for s in disc['main_properties']],
            properties=[stat(s) for s in disc['properties']],
            equip_suit=dict(
                suit_id=effect['id'],
                name=effect['name'],
                own=4,
                desc1=effect['two_piece_description'],
                desc2=effect['four_piece_description'],
            ),
            equipment_type=disc['position'],
        )
    ]
    source['agents'][0]['build'] = ZZZFullAgent.model_validate(raw).model_dump(mode='json')
    return source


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
        self.assertEqual(storage.config(), {'uid': '123', 'googleClientId': ''})

    def test_config_requires_a_numeric_uid_instead_of_a_fallback(self):
        for line in [
            '',
            'ZZZ_UID=\n',
            "ZZZ_UID=''\n",
            'ZZZ_UID=example\n',
            'ZZZ_UID=\u0661\u0662\u0663\n',
            'ZZZ_UID=0123\n',
        ]:
            (self.root / '.env').write_text(line)
            with self.assertRaisesRegex(storage.ConfigError, 'ZZZ_UID'):
                storage.config()
        with self.assertRaises(storage.ConfigError):
            storage.export_snapshot()

    def test_export_round_trip_retains_raw_and_strips_unknown_fields(self):
        source = fixture()
        source['cookies'] = 'private-test-value'
        source['account']['extra'] = 'private-test-value'
        self.latest.write_text(json.dumps(source))
        exported = storage.export_snapshot()
        self.assertNotIn('private-test-value', exported['payload'])
        restored = storage.validate_snapshot(json.loads(exported['payload']), '123')
        self.assertEqual(restored['agents'][0]['raw'], source['agents'][0]['raw'])
        self.assertEqual(restored['summary']['agents'], 1)

    def test_restore_backs_up_exact_previous_bytes_and_checks_local_changes(self):
        before = self.latest.read_bytes()
        exported = storage.export_snapshot()
        next_source = json.loads(exported['payload'])
        next_source['account']['nickname'] = 'Restored'
        payload = json.dumps(next_source)
        with self.assertRaisesRegex(storage.SnapshotError, 'Local builds changed'):
            storage.restore_snapshot(payload, 'stale-hash')
        self.assertEqual(self.latest.read_bytes(), before)
        storage.restore_snapshot(payload, exported['hash'])
        backups = list((self.root / 'data/imports').glob('before-drive-load-*.json'))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_bytes(), before)
        self.assertEqual(json.loads(self.latest.read_text())['account']['nickname'], 'Restored')
        self.assertEqual(self.latest.stat().st_mode & 0o777, 0o600)

    def test_unusable_local_file_can_be_replaced_only_with_an_explicit_null_hash(self):
        archive = storage.export_snapshot()['payload']
        outdated = fixture()
        outdated['agents'][0]['build']['level'] = 1  # No longer what the model produces.
        corrupt = [
            b'{"schemaVersion": 1, "uid": "12',
            b'\xff\xfe',
            b'[]',
            json.dumps(outdated).encode(),
            json.dumps({**fixture(), 'uid': '999'}).encode(),
        ]
        backups = self.root / 'data/imports'
        for before in corrupt:
            self.latest.write_bytes(before)
            with self.assertRaisesRegex(storage.LocalDataError, 'Refresh builds or load a saved version'):
                storage.export_snapshot()
            with self.assertRaises(storage.ConflictError):
                storage.restore_snapshot(archive, 'any-previous-hash')
            self.assertEqual(self.latest.read_bytes(), before)
            existing = set(backups.glob('before-drive-load-*.json'))
            storage.restore_snapshot(archive, None)
            [backup] = set(backups.glob('before-drive-load-*.json')) - existing
            self.assertEqual(backup.read_bytes(), before)
            self.assertEqual(storage.export_snapshot()['payload'], archive)
        # A valid local file still needs its current hash.
        with self.assertRaisesRegex(storage.ConflictError, 'Local builds changed'):
            storage.restore_snapshot(archive, None)

    def test_restore_without_a_local_file_uses_a_null_hash(self):
        archive = storage.export_snapshot()['payload']
        self.latest.unlink()
        storage.restore_snapshot(archive, None)
        self.assertEqual(storage.export_snapshot()['payload'], archive)
        self.assertEqual(list((self.root / 'data/imports').glob('before-drive-load-*.json')), [])

    def test_optimizer_saves_distinguish_stale_damaged_and_invalid_requests(self):
        settings = {'version': 1, 'profiles': {}, 'lockedAgents': [], 'lockedDiscs': [], 'discSnapshot': 'saved'}
        current = storage.export_snapshot()['hash']
        with self.assertRaisesRegex(storage.ConflictError, 'changed'):
            storage.save_optimizer(settings, 'stale')
        with self.assertRaises(storage.SnapshotError) as invalid:
            storage.save_optimizer({**settings, 'version': 2}, current)
        self.assertNotIsInstance(invalid.exception, storage.ConflictError)
        self.assertIn('Invalid optimizer preferences', str(invalid.exception))
        self.latest.write_text('{')
        with self.assertRaises(storage.LocalDataError):
            storage.save_optimizer(settings, current)

    def test_restored_values_the_app_cannot_display_are_rejected(self):
        variants = []
        for plan in ['x', 1, ['ER_S']]:
            source = fixture()
            source['agents'][0]['raw']['equip_plan_info'] = plan
            variants.append((f'equip_plan_info={plan!r}', source))
        for key, value in [
            ('nickname', 5),
            ('nickname', None),
            ('level', True),
            ('level', '60'),
            ('server', ['prod_gf_eu']),
            ('uid', True),
        ]:
            source = fixture()
            source['account'][key] = value
            variants.append((f'account.{key}={value!r}', source))
        for account in [None, [], 'Example']:
            variants.append((f'account={account!r}', {**fixture(), 'account': account}))
        reviewed = self.inventory_item('b' * 32)
        reviewed['needsReview'] = {
            'reason': 'equipped-observation-changed',
            'previousAgentId': 1011,
            'previousSlot': True,
        }
        digits = self.inventory_item('b' * 32)
        digits['disc']['properties'][2]['value'] = '\u0665\u0667'  # Arabic-Indic 57
        for label, item in [('previousSlot=True', reviewed), ('non-ASCII digits', digits)]:
            variants.append((label, {**fixture(), 'discInventory': {'version': 1, 'items': [item]}}))
        before = self.latest.read_bytes()
        current = storage.export_snapshot()['hash']
        for label, source in variants:
            with self.subTest(label):
                self.latest.write_bytes(before)
                with self.assertRaises(storage.SnapshotError):
                    storage.restore_snapshot(json.dumps(source), current)
                self.assertEqual(self.latest.read_bytes(), before)
        plan = fixture()
        plan['agents'][0]['raw']['equip_plan_info'] = None
        storage.validate_snapshot(plan, '123')

    def test_boolean_slots_are_not_slot_one(self):
        item = self.inventory_item('b' * 32, equipped=True)
        item['disc']['position'] = 1
        agents = [{'build': {'id': 1011, 'discs': [item['disc']]}}]
        item['equipped']['slot'] = 1
        storage.validate_disc_inventory({'version': 1, 'items': [item]}, agents)
        item['equipped']['slot'] = True  # True == 1 and hashes like it, so it matched slot 1.
        with self.assertRaisesRegex(storage.SnapshotError, 'equipped match'):
            storage.validate_disc_inventory({'version': 1, 'items': [item]}, agents)

    def test_write_snapshot_flushes_the_file_then_replaces_then_flushes_the_directory(self):
        events = []
        replace = os.replace

        def flush(fd):
            events.append('directory' if stat.S_ISDIR(os.fstat(fd).st_mode) else 'file')

        def recorded_replace(source, destination):
            events.append('replace')
            replace(source, destination)

        with (
            patch.object(import_builds, '_flush_to_disk', side_effect=flush),
            patch.object(import_builds.os, 'replace', side_effect=recorded_replace),
        ):
            storage.write_snapshot(self.latest, 'Pr\u00f6xy\n')
            storage.write_snapshot(self.latest, b'bytes\n')
        self.assertEqual(events, ['file', 'replace', 'directory'] * 2)
        self.assertEqual(self.latest.read_bytes(), b'bytes\n')
        self.assertEqual(self.latest.stat().st_mode & 0o777, 0o600)
        self.assertEqual([path.name for path in self.latest.parent.iterdir() if path.name.startswith('.import-')], [])

    def test_flush_prefers_full_fsync_and_falls_back_to_fsync(self):
        calls = []
        fake = SimpleNamespace(F_FULLFSYNC=51, fcntl=lambda fd, command: calls.append(command))
        with patch.object(import_builds, 'fcntl', fake), patch.object(import_builds.os, 'fsync') as fsync:
            import_builds._flush_to_disk(7)
            self.assertEqual(calls, [51])
            fsync.assert_not_called()
            fake.fcntl = lambda fd, command: (_ for _ in ()).throw(OSError('unsupported'))
            import_builds._flush_to_disk(7)
            fsync.assert_called_once_with(7)
        with patch.object(import_builds, 'fcntl', None), patch.object(import_builds.os, 'fsync') as fsync:
            import_builds._flush_to_disk(7)
            fsync.assert_called_once_with(7)

    def test_invalid_snapshots_cannot_replace_local_builds(self):
        original = fixture()
        variants = []
        for key, value in [('uid', '999'), ('complete', False), ('schemaVersion', 2)]:
            source = copy.deepcopy(original)
            source[key] = value
            variants.append(source)
        source = copy.deepcopy(original)
        source['agents'][0]['build']['level'] = 1
        variants.append(source)
        source = copy.deepcopy(original)
        source['agents'][0]['raw']['skill_awaken']['access_token'] = 'private-test-value'
        variants.append(source)
        source = copy.deepcopy(original)
        source['agents'].append(copy.deepcopy(source['agents'][0]))
        variants.append(source)
        before = self.latest.read_bytes()
        for source in variants:
            with self.assertRaises(storage.SnapshotError):
                storage.restore_snapshot(json.dumps(source), storage.export_snapshot()['hash'])
            self.assertEqual(self.latest.read_bytes(), before)

    def test_legacy_and_scanned_inventory_archives_round_trip(self):
        legacy = storage.validate_snapshot(fixture(), '123')
        self.assertNotIn('discInventory', legacy)
        source = fixture()
        source['discInventory'] = {
            'version': 1,
            'updatedAt': '2026-01-02T00:00:00+00:00',
            'lastScan': {
                'scanId': 'a' * 32,
                'acceptedAt': '2026-01-02T00:00:00+00:00',
                'mode': 'manual-selection',
                'requestedScope': 'all',
                'filters': 'None recorded',
                'coverage': 'partial',
                'coverageVerified': False,
                'acceptedItems': 2,
            },
            'items': [self.inventory_item('b' * 32), self.inventory_item('c' * 32)],
        }
        validated = storage.validate_snapshot(source, '123')
        self.assertEqual(len(validated['discInventory']['items']), 2)
        self.assertEqual(validated['summary']['discs'], 2)
        self.latest.write_text(json.dumps(source))
        exported = storage.export_snapshot()
        self.assertEqual(
            len(json.loads(exported['payload'])['discInventory']['items']),
            2,
        )

    def test_duplicate_physical_or_equipped_identity_is_rejected(self):
        source = fixture()
        first = self.inventory_item('b' * 32)
        source['discInventory'] = {'version': 1, 'items': [first, copy.deepcopy(first)]}
        with self.assertRaisesRegex(storage.SnapshotError, 'physical identity'):
            storage.validate_snapshot(source, '123')
        first = self.inventory_item('b' * 32, equipped=True)
        second = self.inventory_item('c' * 32, equipped=True)
        with self.assertRaisesRegex(storage.SnapshotError, 'equipped slot'):
            storage.validate_disc_inventory(
                {'version': 1, 'items': [first, second]},
                [{'build': {'id': 1011, 'discs': [first['disc']]}}],
            )

    def test_unresolved_refresh_identity_is_preserved_but_not_allocatable(self):
        source = fixture()
        item = self.inventory_item('b' * 32)
        item['needsReview'] = {
            'reason': 'equipped-observation-changed',
            'previousAgentId': 1011,
            'previousSlot': 5,
        }
        source['discInventory'] = {'version': 1, 'items': [item]}
        validated = storage.validate_snapshot(source, '123')
        self.assertEqual(validated['summary']['scannedDiscs'], 1)
        self.assertEqual(validated['summary']['discs'], 0)
        self.assertEqual(
            validated['discInventory']['items'][0]['needsReview']['previousSlot'],
            5,
        )

    def test_corrections_on_withheld_discs_are_kept_but_not_counted(self):
        withheld = self.inventory_item('b' * 32)
        withheld['needsReview'] = {
            'reason': 'equipped-observation-changed',
            'previousAgentId': 1011,
            'previousSlot': 5,
        }
        source = equipped_fixture({**withheld['disc'], 'level': 12})
        source['discInventory'] = {'version': 1, 'items': [withheld, self.inventory_item('c' * 32)]}
        deletion = dict(key='physical:' + 'b' * 32, original=copy.deepcopy(withheld['disc']), replacement=None)
        source['discEdits'] = dict(version=1, updatedAt='2026-01-03T00:00:00+00:00', items=[deletion])
        validated = storage.validate_snapshot(source, '123')
        self.assertEqual(validated['discEdits']['items'], [deletion])
        # The scanned copy and the changed HoYoLAB slot; the withheld deletion is not subtracted twice.
        self.assertEqual(validated['summary']['discs'], 2)
        # A rescan that changes the withheld disc still supersedes its correction.
        source['discInventory']['items'][0]['disc']['level'] = 12
        self.assertEqual(storage.validate_snapshot(source, '123')['discEdits']['items'], [])

    @staticmethod
    def inventory_item(physical_id, equipped=False):
        return {
            'physicalId': physical_id,
            'firstSeenAt': '2026-01-02T00:00:00+00:00',
            'lastSeenAt': '2026-01-02T00:00:00+00:00',
            'disc': {
                'id': -1,
                'position': 5,
                'level': 15,
                'name': 'Test Set [5]',
                'icon': '',
                'rarity': 'S',
                'main_properties': [
                    {'name': 'ATK', 'type': 12102, 'value': '30%'},
                ],
                'properties': [
                    {'name': 'CRIT Rate', 'type': 20103, 'value': '4.8%', 'rolls': 2},
                    {'name': 'CRIT DMG', 'type': 21103, 'value': '9.6%', 'rolls': 2},
                    {'name': 'ATK', 'type': 12103, 'value': '57', 'rolls': 3},
                    {'name': 'PEN', 'type': 23203, 'value': '18', 'rolls': 2},
                ],
                'set_effect': {
                    'id': 10,
                    'name': 'Test Set',
                    'two_piece_description': 'ATK +10%',
                    'four_piece_description': 'Held constant',
                },
            },
            'equipped': {
                'agentId': 1011,
                'slot': 5,
                'match': 'exact-stats',
            }
            if equipped
            else None,
            'lockState': None,
            'source': {
                'kind': 'android-ocr',
                'scanId': 'd' * 32,
                'captureId': 'e' * 16,
                'confidence': 0.95,
                'observedRolls': True,
            },
        }
