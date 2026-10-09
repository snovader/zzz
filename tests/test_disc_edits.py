import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts import disc_edits, storage
from scripts.import_builds import preserve_local_data
from test_storage import fixture
import test_storage


class DiscEditTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        root_patch = patch.object(storage, 'ROOT', self.root)
        root_patch.start()
        self.addCleanup(root_patch.stop)
        (self.root / '.env').write_text('ZZZ_UID=123\n')
        (self.root / 'data').mkdir()
        self.latest = self.root / 'data/latest.json'
        self.source = fixture()
        self.source['discInventory'] = {
            'version': 1,
            'items': [
                test_storage.StorageTests.inventory_item('a' * 32),
                test_storage.StorageTests.inventory_item('b' * 32),
            ],
        }
        self.disc = self.source['discInventory']['items'][0]['disc']
        self.source['optimizer'] = {
            'version': 1,
            'profiles': {},
            'lockedAgents': [1011],
            'lockedDiscs': [],
            'discSnapshot': 'saved',
        }
        self.latest.write_text(json.dumps(self.source))
        self.key = 'physical:' + 'a' * 32

    def body(self, action='edit', changes=None):
        source = json.loads(storage.export_snapshot()['payload'])
        edit = disc_edits.active_edits(source).get(self.key)
        effective = edit['replacement'] if edit else disc_edits.original_discs(source)[self.key]
        return dict(
            action=action,
            key=self.key,
            expectedHash=storage.export_snapshot()['hash'],
            expectedDisc=effective,
            changes=changes or self.changes(),
        )

    def changes(self):
        return dict(
            level=15,
            main=dict(type=12102, value='30'),
            substats=[
                dict(type=20103, value='7.2'),
                dict(type=21103, value='9.6'),
                dict(type=12103, value='38'),
                dict(type=23203, value='18'),
            ],
        )

    def test_edit_retains_identity_original_evidence_and_other_identical_copy(self):
        before = self.latest.read_bytes()
        disc_edits.mutate(self.body())
        after = json.loads(self.latest.read_text())
        self.assertEqual(after['discInventory']['items'], self.source['discInventory']['items'])
        self.assertEqual(after['agents'][0]['raw'], self.source['agents'][0]['raw'])
        self.assertEqual(after['optimizer'], self.source['optimizer'])
        edits = disc_edits.active_edits(after)
        self.assertEqual(list(edits), [self.key])
        replacement = edits[self.key]['replacement']
        self.assertEqual(replacement['properties'][0]['value'], '7.2%')
        self.assertEqual(replacement['properties'][0]['rolls'], 3)
        self.assertNotIn('upgrades', replacement['properties'][0])
        self.assertEqual(after['summary']['discs'], 2)
        backup = next((self.root / 'data/imports').glob('before-disc-edit-*.json'))
        self.assertEqual(backup.read_bytes(), before)
        self.assertEqual(backup.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.latest.stat().st_mode & 0o777, 0o600)

    def test_delete_restore_and_archive_round_trip(self):
        disc_edits.mutate(self.body('delete'))
        exported = storage.export_snapshot()
        archive = storage.validate_snapshot(json.loads(exported['payload']), '123')
        self.assertEqual(archive['summary']['discs'], 1)
        self.assertIsNone(archive['discEdits']['items'][0]['replacement'])
        self.assertEqual(len(archive['discInventory']['items']), 2)
        storage.restore_snapshot(exported['payload'], exported['hash'])
        disc_edits.mutate(self.body('reset'))
        restored = json.loads(self.latest.read_text())
        self.assertEqual(restored['summary']['discs'], 2)
        self.assertEqual(restored['discEdits']['items'], [])

    def test_level_and_fourth_stat_update(self):
        changes = dict(
            level=0,
            main=dict(type=12102, value='7.5'),
            substats=[
                dict(type=20103, value='2.4'),
                dict(type=21103, value='4.8'),
                dict(type=12103, value='19'),
            ],
        )
        disc_edits.mutate(self.body(changes=changes))
        changes['level'] = 3
        changes['main']['value'] = '12'
        changes['substats'].append(dict(type=23203, value='9'))
        disc_edits.mutate(self.body(changes=changes))
        disc = disc_edits.active_edits(json.loads(self.latest.read_text()))[self.key]['replacement']
        self.assertEqual(disc['level'], 3)
        self.assertEqual(len(disc['properties']), 4)
        self.assertEqual(sum(s['rolls'] for s in disc['properties']), 4)

    def test_validation_and_conflicts_never_write(self):
        invalid = []
        for path, value in [('level', 16), ('level', 1.5), ('level', True)]:
            changes = self.changes()
            changes[path] = value
            invalid.append(self.body(changes=changes))
        for value in ['7.2%', '-2', '0', 'NaN', '7.3', '1e4']:
            changes = self.changes()
            changes['substats'][0]['value'] = value
            invalid.append(self.body(changes=changes))
        changes = self.changes()
        changes['substats'][0]['type'] = 12102
        invalid.append(self.body(changes=changes))
        changes = self.changes()
        changes['substats'][0]['type'] = 21103
        invalid.append(self.body(changes=changes))
        changes = self.changes()
        changes['main']['type'] = 20103
        invalid.append(self.body(changes=changes))
        changes = self.changes()
        changes['main']['value'] = '10'
        invalid.append(self.body(changes=changes))
        invalid.append({**self.body('delete'), 'expectedHash': 'stale'})
        invalid.append({**self.body('delete'), 'expectedDisc': {**self.disc, 'level': 0}})
        invalid.append({**self.body('delete'), 'key': 'physical:missing'})
        before = self.latest.read_bytes()
        for body in invalid:
            with self.subTest(body=body['action']):
                with self.assertRaises(storage.SnapshotError):
                    disc_edits.mutate(body)
                self.assertEqual(self.latest.read_bytes(), before)

    def test_edited_archive_validates_and_changed_observation_invalidates_correction(self):
        disc_edits.mutate(self.body())
        snapshot = json.loads(storage.export_snapshot()['payload'])
        self.assertEqual(storage.validate_snapshot(snapshot, '123')['discEdits'], snapshot['discEdits'])
        refreshed = fixture()
        refreshed['summary'] = dict(discs=0)
        preserve_local_data(refreshed, snapshot, '123')
        self.assertEqual(refreshed['discEdits'], snapshot['discEdits'])
        snapshot['discInventory']['items'][0]['disc']['level'] = 12
        self.assertEqual(disc_edits.active_edits(snapshot), {})
        self.assertEqual(storage.validate_snapshot(snapshot, '123')['discEdits']['items'], [])
        self.assertNotIn('discEdits', storage.validate_snapshot(fixture(), '123'))

    def test_deleted_equipped_observation_does_not_fall_back(self):
        # Source pool logic is independent of raw HoYoLAB schema validation.
        source = copy.deepcopy(self.source)
        source['agents'][0]['build']['discs'] = [self.disc]
        source['discInventory']['items'][0]['equipped'] = dict(agentId=1011, slot=5)
        source['discEdits'] = dict(items=[dict(key=self.key, original=self.disc, replacement=None)])
        self.assertNotIn('1011:5', disc_edits.original_discs(source))
        self.assertEqual(disc_edits.available_count(source), 1)

    def test_deletion_survives_review_and_applies_again_when_relinked(self):
        linked = test_storage.equipped_fixture(self.disc)
        linked['discInventory'] = {
            'version': 1,
            'items': [test_storage.StorageTests.inventory_item('a' * 32, equipped=True)],
        }
        self.latest.write_text(json.dumps(linked))
        disc_edits.mutate(self.body('delete'))
        deletion = json.loads(self.latest.read_text())['discEdits']['items']
        self.assertEqual(len(deletion), 1)

        # The slot now shows another disc: the deleted record is withheld for review.
        changed = test_storage.equipped_fixture({**self.disc, 'level': 12})
        changed['summary'] = dict(discs=1)
        preserve_local_data(changed, json.loads(self.latest.read_text()), '123')
        self.assertIn('needsReview', changed['discInventory']['items'][0])
        self.latest.write_text(json.dumps(changed))
        storage.save_optimizer(self.source['optimizer'], storage.export_snapshot()['hash'])
        withheld = json.loads(self.latest.read_text())
        self.assertEqual(withheld['discEdits']['items'], deletion)
        self.assertEqual(withheld['summary']['discs'], 1)  # Only the changed HoYoLAB slot.

        # The slot shows the deleted disc again: it is relinked and stays deleted.
        restored = test_storage.equipped_fixture(self.disc)
        restored['summary'] = dict(discs=1)
        preserve_local_data(restored, withheld, '123')
        [item] = restored['discInventory']['items']
        self.assertEqual(item['equipped'], dict(agentId=1011, slot=5, match='exact-stats'))
        self.assertNotIn('needsReview', item)
        validated = storage.validate_snapshot(restored, '123')
        self.assertEqual(validated['discEdits']['items'], deletion)
        self.assertEqual(validated['summary']['discs'], 0)
        self.assertNotIn('1011:5', disc_edits.original_discs(validated))

    def test_b_rank_one_stat_is_editable_and_wrong_roll_total_rejected(self):
        original = {**self.disc, 'rarity': 'B'}
        result = disc_edits.replacement_disc(
            original, dict(level=0, main=dict(type=12102, value='2.5'), substats=[dict(type=12103, value='6')])
        )
        self.assertEqual(len(result['properties']), 1)
        changes = self.changes()
        changes['substats'][0]['value'] = '2.4'
        changes['substats'][1]['value'] = '4.8'
        with self.assertRaisesRegex(storage.SnapshotError, 'total rolls'):
            disc_edits.replacement_disc(self.disc, changes)
