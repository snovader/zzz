import copy
from datetime import datetime, timezone
import hashlib
from pathlib import Path
import stat
import tempfile
import threading
import unittest
from unittest.mock import patch

from PIL import Image

from scripts import (
    android_common,
    android_device,
    android_ocr,
    android_reconcile,
    android_sessions,
    android_traversal,
    import_builds,
    storage,
)
from scripts.import_builds import refresh_disc_inventory


STAMP = datetime(2026, 1, 1, tzinfo=timezone.utc).isoformat()
HASH = 'f' * 64


def keep(snapshot):
    return snapshot


def disc(level=15, attack='30%', crit='4.8%'):
    return {
        'id': 34145,
        'position': 5,
        'level': level,
        'name': 'Feathered Fate [5]',
        'icon': 'https://example.invalid/disc.png',
        'rarity': 'S',
        'main_properties': [{'name': 'ATK', 'type': 12102, 'value': attack}],
        'properties': [
            {'name': 'CRIT Rate', 'type': 20103, 'value': crit, 'rolls': 2},
            {'name': 'CRIT DMG', 'type': 21103, 'value': '9.6%', 'rolls': 2},
            {'name': 'ATK', 'type': 12103, 'value': '57', 'rolls': 3},
            {'name': 'PEN', 'type': 23203, 'value': '18', 'rolls': 2},
        ],
        'set_effect': {
            'id': 34100,
            'name': 'Feathered Fate',
            'two_piece_description': 'ATK +10%',
            'four_piece_description': 'Held constant',
        },
    }


def source(equipped=None):
    equipped = equipped or {
        **disc(),
        'properties': [
            {
                'name': 'HP',
                'type': 11103,
                'value': '112',
                'rolls': 1,
            },
            {
                'name': 'CRIT DMG',
                'type': 21103,
                'value': '4.8%',
                'rolls': 1,
            },
            {
                'name': 'PEN',
                'type': 23203,
                'value': '9',
                'rolls': 1,
            },
        ],
    }
    return {
        'uid': '123',
        'agents': [
            {
                'build': {
                    'id': 1011,
                    'name': 'Anby',
                    'discs': [equipped],
                },
            }
        ],
    }


def observations(attack='30%', confidence=0.96):
    texts = [
        'Feathered Fate',
        '[51',
        'Level +15/15',
        f'ATK {attack}',
        'CRIT Rate +1 4.8%',
        'CRIT DMG +1 9.6%',
        'ATK +2 57',
        'PEN +1 18',
    ]
    ys = [0.75, 0.71, 0.59, 0.49, 0.40, 0.35, 0.29, 0.22]
    return [{'text': text, 'confidence': confidence, 'x': 0.73, 'y': y} for text, y in zip(texts, ys)]


def panel(level, main, substats, extra=()):
    texts = ['Feathered Fate', '[51', *extra, level, main, *substats]
    return [{'text': text, 'confidence': 0.96, 'x': 0.73, 'y': 0.78 - index * 0.06} for index, text in enumerate(texts)]


def record(physical_id, value, **extra):
    return {
        'physicalId': physical_id,
        'firstSeenAt': STAMP,
        'lastSeenAt': STAMP,
        'disc': value,
        'equipped': None,
        'lockState': None,
        'source': {
            'kind': 'android-ocr',
            'scanId': 'd' * 32,
            'captureId': '4' * 16,
            'confidence': 0.9,
            'observedRolls': True,
        },
        **extra,
    }


def earlier_disc():
    """disc() at +12, one ATK roll before its final upgrade."""
    value = disc(level=12, attack='25.5%')
    value['properties'][2] = {'name': 'ATK', 'type': 12103, 'value': '38', 'rolls': 2}
    return value


def staged_item(capture_id, value, reconciliation=None):
    return {
        'id': capture_id,
        'capturedAt': STAMP,
        'dimensions': {'width': 2340, 'height': 1080},
        'screenSignature': capture_id,
        'sourceHash': HASH,
        'disc': value,
        'issues': [],
        'warnings': [],
        'confidence': 0.95,
        'observedRolls': True,
        'equippedOwner': None,
        'lineCount': 7,
        'reconciliation': reconciliation
        or {
            'reviewRequired': False,
            'existingCandidates': [],
            'equippedCandidates': [],
            'decision': 'new',
        },
        'included': True,
    }


class AndroidOcrTests(unittest.TestCase):
    def test_normalizes_stats_and_retains_observed_roll_counts(self):
        result = android_ocr.parse_observations(observations('3O%'), source())
        self.assertEqual(result['issues'], [])
        self.assertEqual(
            result['disc']['main_properties'][0],
            {
                'name': 'ATK',
                'type': 12102,
                'value': '30%',
            },
        )
        self.assertEqual(
            [(item['type'], item['rolls'], item['upgrades']) for item in result['disc']['properties']],
            [(20103, 2, 1), (21103, 2, 1), (12103, 3, 2), (23203, 2, 1)],
        )
        self.assertTrue(result['observedRolls'])

    def test_real_detail_layout_joins_right_aligned_values(self):
        actual = [
            {'text': 'Feathered Fate', 'confidence': 1, 'x': 0.721, 'y': 0.745},
            {'text': '[11', 'confidence': 1, 'x': 0.721, 'y': 0.714},
            {'text': 'Lv. 15/15', 'confidence': 1, 'x': 0.748, 'y': 0.591},
            {'text': 'Main Stat', 'confidence': 1, 'x': 0.728, 'y': 0.540},
            {'text': 'HP', 'confidence': 0.5, 'x': 0.730, 'y': 0.494},
            {'text': '2,200', 'confidence': 1, 'x': 0.900, 'y': 0.487},
            {'text': 'Sub-Stats', 'confidence': 1, 'x': 0.728, 'y': 0.449},
            {'text': 'PEN +1', 'confidence': 1, 'x': 0.728, 'y': 0.402},
            {'text': '18', 'confidence': 1, 'x': 0.917, 'y': 0.403},
            {'text': 'ATK +1', 'confidence': 1, 'x': 0.728, 'y': 0.346},
            {'text': '6%', 'confidence': 1, 'x': 0.914, 'y': 0.343},
            {'text': 'ATK', 'confidence': 0.5, 'x': 0.728, 'y': 0.286},
            {'text': '19', 'confidence': 1, 'x': 0.917, 'y': 0.286},
            {'text': 'Anomaly Proficiency +2', 'confidence': 1, 'x': 0.728, 'y': 0.217},
            {'text': '27', 'confidence': 1, 'x': 0.917, 'y': 0.226},
        ]
        result = android_ocr.parse_observations(actual, source())
        self.assertEqual(result['issues'], [])
        self.assertEqual(result['disc']['position'], 1)
        self.assertEqual(result['disc']['main_properties'][0]['value'], '2200')
        self.assertEqual(
            [(item['value'], item['upgrades']) for item in result['disc']['properties']],
            [('18', 1), ('6%', 1), ('19', 0), ('27', 2)],
        )

    def test_flags_impossible_values_instead_of_guessing(self):
        result = android_ocr.parse_observations(observations('29%'), source())
        self.assertIsNone(result['disc'])
        self.assertIn('main-stat value is impossible', ' '.join(result['issues']))
        low = android_ocr.parse_observations(observations(confidence=0.2), source())
        self.assertIn('OCR confidence is low', ' '.join(low['warnings']))

    def test_equipped_reconciliation_is_exact_and_ambiguity_is_exposed(self):
        parsed = android_ocr.parse_observations(observations(), source(disc()))
        unique = android_reconcile._reconciliation(parsed, source(disc()))
        self.assertFalse(unique['reviewRequired'])
        self.assertEqual(unique['decision'], 'equipped:1011:5')
        self.assertEqual(unique['equippedCandidates'][0]['agentId'], 1011)
        duplicate = source(disc())
        duplicate['agents'].append(
            {
                'build': {'id': 1021, 'name': 'Billy', 'discs': [copy.deepcopy(disc())]},
            }
        )
        ambiguous = android_reconcile._reconciliation(parsed, duplicate)
        self.assertTrue(ambiguous['reviewRequired'])
        self.assertEqual(len(ambiguous['equippedCandidates']), 2)

    def test_hoyolab_refresh_never_reassigns_identical_copies_by_id_order(self):
        equipped_item = {
            'physicalId': 'a' * 32,
            'disc': disc(),
            'equipped': {'agentId': 1011, 'slot': 5, 'match': 'reviewed'},
        }
        unequipped_copy = {
            'physicalId': '0' * 32,
            'disc': copy.deepcopy(disc()),
            'equipped': None,
        }
        inventory = {'version': 1, 'items': [equipped_item, unequipped_copy]}
        refreshed = refresh_disc_inventory(copy.deepcopy(inventory), source(disc())['agents'])
        self.assertEqual(refreshed['items'][0]['equipped']['agentId'], 1011)
        self.assertIsNone(refreshed['items'][1]['equipped'])

        changed = refresh_disc_inventory(copy.deepcopy(inventory), source(disc(level=12, attack='25.5%'))['agents'])
        self.assertIsNone(changed['items'][0]['equipped'])
        self.assertEqual(
            changed['items'][0]['needsReview'],
            {
                'reason': 'equipped-observation-changed',
                'previousAgentId': 1011,
                'previousSlot': 5,
            },
        )
        self.assertNotIn('needsReview', changed['items'][1])


class AndroidOcrValidationTests(unittest.TestCase):
    def parse(self, *args, **kwargs):
        return android_ocr.parse_observations(panel(*args, **kwargs), source())

    def test_missing_percent_cannot_drop_a_substat_from_an_upgraded_disc(self):
        substats = ['CRIT Rate +1 4.8%', 'ATK +1 38', 'PEN +1 18', 'CRIT DMG +0 4.8%']
        valid = self.parse('Level +9/15', 'ATK 21%', substats)
        self.assertEqual(valid['issues'], [])
        self.assertEqual(len(valid['disc']['properties']), 4)
        dropped = self.parse('Level +9/15', 'ATK 21%', [*substats[:3], 'CRIT DMG +0 4.8'])
        self.assertIsNone(dropped['disc'])
        self.assertIn('must show four substats', ' '.join(dropped['issues']))

    def test_missing_percent_is_not_filled_from_the_next_substat(self):
        # CRIT DMG's 4.8% also agrees with CRIT Rate's +1 marker, so a borrowed
        # value would pass every other check.
        borrowed = self.parse(
            'Level +9/15',
            'ATK 21%',
            ['CRIT Rate +1 4.8', 'CRIT DMG +0 4.8%', 'ATK +1 38', 'PEN +1 18'],
        )
        self.assertIsNone(borrowed['disc'])
        self.assertIn('must show four substats', ' '.join(borrowed['issues']))
        split = self.parse(
            'Level +9/15',
            'ATK 21%',
            ['CRIT Rate +1', '4.8%', 'CRIT DMG +0 4.8%', 'ATK +1 38', 'PEN +1', '18'],
        )
        self.assertEqual(split['issues'], [])
        self.assertEqual(
            [(item['name'], item['value'], item['upgrades']) for item in split['disc']['properties']],
            [('CRIT Rate', '4.8%', 1), ('CRIT DMG', '4.8%', 0), ('ATK', '38', 1), ('PEN', '18', 1)],
        )

    def test_total_rolls_must_match_the_enhancement_level(self):
        fresh = self.parse('Level +0/15', 'ATK 7.5%', ['CRIT Rate +0 2.4%', 'CRIT DMG +0 4.8%', 'PEN +0 9'])
        self.assertEqual(fresh['issues'], [])
        short = self.parse(
            'Level +15/15',
            'ATK 30%',
            ['CRIT Rate +1 4.8%', 'CRIT DMG +1 9.6%', 'ATK +1 38', 'PEN +0 9'],
        )
        self.assertIsNone(short['disc'])
        self.assertIn('show 7 rolls, but a +15 disc has 8 or 9', ' '.join(short['issues']))
        early = self.parse(
            'Level +3/15',
            'ATK 12%',
            ['CRIT Rate +2 7.2%', 'CRIT DMG +0 4.8%', 'ATK +0 19', 'PEN +0 9'],
        )
        self.assertIsNone(early['disc'])
        self.assertIn('CRIT Rate shows more rolls than a +3 disc allows', ' '.join(early['issues']))

    def test_rank_caps_reject_rolls_and_levels_beyond_the_rarity(self):
        capped = self.parse(
            'Level +12/12',
            'ATK 20%',
            ['CRIT Rate +5 9.6%', 'CRIT DMG +0 3.2%', 'ATK +0 13', 'PEN +0 6'],
        )
        self.assertIsNone(capped['disc'])
        self.assertIn('CRIT Rate has an impossible substat value for A-rank', ' '.join(capped['issues']))
        beyond = self.parse(
            'Level +15',
            'ATK 23.8%',
            ['CRIT Rate +2 4.8%', 'CRIT DMG +1 6.4%', 'ATK +1 26', 'PEN +1 12'],
            extra=('A Rank',),
        )
        self.assertIsNone(beyond['disc'])
        self.assertEqual(beyond['issues'], ['+15 exceeds the A-rank maximum of +12.'])


class AndroidReconciliationTests(unittest.TestCase):
    def test_upgraded_and_withheld_records_are_update_candidates(self):
        current = source()
        unrelated = copy.deepcopy(disc())
        unrelated['properties'][3] = {'name': 'HP', 'type': 11103, 'value': '224', 'rolls': 2}
        other_slot = copy.deepcopy(earlier_disc())
        other_slot['position'] = 4
        rolled_back = earlier_disc()
        rolled_back['properties'][0] = {'name': 'CRIT Rate', 'type': 20103, 'value': '7.2%', 'rolls': 3}
        withheld = copy.deepcopy(unrelated)
        current['discInventory'] = {
            'version': 1,
            'items': [
                record('1' * 32, earlier_disc()),
                record('2' * 32, unrelated),
                record('3' * 32, other_slot),
                record('4' * 32, rolled_back),
                record(
                    '5' * 32,
                    withheld,
                    needsReview={
                        'reason': 'equipped-observation-changed',
                        'previousAgentId': 1011,
                        'previousSlot': 5,
                    },
                ),
            ],
        }
        parsed = android_ocr.parse_observations(observations(), current)
        result = android_reconcile._reconciliation(parsed, current)
        self.assertEqual(result['existingCandidates'], ['1' * 32, '5' * 32])
        self.assertTrue(result['reviewRequired'])
        self.assertIsNone(result['decision'])

        current['discInventory']['items'].append(record('6' * 32, disc()))
        exact = android_reconcile._reconciliation(parsed, current)
        self.assertEqual(exact['existingCandidates'][0], '6' * 32)
        self.assertFalse(exact['reviewRequired'])
        self.assertEqual(exact['decision'], f'existing:{"6" * 32}')


class SessionTestCase(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name) / 'android-scans'
        self.patch = patch.object(android_common, 'SCAN_ROOT', self.root)
        self.patch.start()
        self.addCleanup(self.patch.stop)
        # Fixtures reuse one session ID; real sessions never share an ID.
        self.addCleanup(android_sessions._CANCEL_EVENTS.clear)

    def save_session(self, items, status='capturing', automatic=False, verified=False, **extra):
        session_id = 'a' * 32
        session = {
            'version': 1,
            'id': session_id,
            'uid': '123',
            'createdAt': STAMP,
            'updatedAt': STAMP,
            'status': status,
            'sourceHash': HASH,
            'serial': 'test',
            'device': {'model': 'Fixture'},
            'scope': {
                'requested': 'all',
                'filters': 'None recorded',
                'mode': 'automatic-2340x1080' if automatic else 'manual-selection',
                'coverage': 'complete' if verified else 'partial',
                'coverageVerified': verified,
            },
            'message': '',
            'items': items,
            **extra,
        }
        android_sessions._save_session(session)
        return session_id

    def load(self, session_id='a' * 32):
        return android_sessions._load_session(session_id)

    def parsed(self, current=None):
        return android_ocr.parse_observations(observations(), current or source())


class AndroidMergeTests(SessionTestCase):
    def test_identical_physical_discs_remain_distinct(self):
        session_id = self.save_session(
            [
                staged_item('1' * 16, disc()),
                staged_item('2' * 16, copy.deepcopy(disc())),
            ]
        )
        result = android_sessions.accept_session(session_id, source(), HASH, keep)['snapshot']
        items = result['discInventory']['items']
        self.assertEqual(len(items), 2)
        self.assertEqual(len({item['physicalId'] for item in items}), 2)
        self.assertEqual(
            android_reconcile.disc_fingerprint(items[0]['disc']),
            android_reconcile.disc_fingerprint(items[1]['disc']),
        )

    def test_partial_rescan_updates_selected_identity_without_deleting_missing(self):
        existing_id = 'b' * 32
        untouched_id = 'c' * 32
        previous = source()
        previous['optimizer'] = {'preserved': True}
        previous['discInventory'] = {
            'version': 1,
            'items': [
                {
                    'physicalId': existing_id,
                    'firstSeenAt': STAMP,
                    'lastSeenAt': STAMP,
                    'disc': disc(level=12, attack='25.5%'),
                    'equipped': None,
                    'lockState': None,
                    'source': {
                        'kind': 'android-ocr',
                        'scanId': 'd' * 32,
                        'captureId': '4' * 16,
                        'confidence': 0.9,
                        'observedRolls': True,
                    },
                    'needsReview': {
                        'reason': 'equipped-observation-changed',
                        'previousAgentId': 1011,
                        'previousSlot': 5,
                    },
                },
                {
                    'physicalId': untouched_id,
                    'firstSeenAt': STAMP,
                    'lastSeenAt': STAMP,
                    'disc': copy.deepcopy(disc()),
                    'equipped': None,
                    'lockState': None,
                    'source': {
                        'kind': 'android-ocr',
                        'scanId': 'e' * 32,
                        'captureId': '5' * 16,
                        'confidence': 0.9,
                        'observedRolls': True,
                    },
                },
            ],
        }
        reconciliation = {
            'reviewRequired': False,
            'existingCandidates': [existing_id],
            'equippedCandidates': [{'agentId': 1011, 'agentName': 'Anby', 'slot': 5}],
            'decision': f'existing:{existing_id}:equipped:1011:5',
        }
        session_id = self.save_session([staged_item('3' * 16, disc(), reconciliation)])
        result = android_sessions.accept_session(session_id, previous, HASH, keep)['snapshot']
        items = {item['physicalId']: item for item in result['discInventory']['items']}
        self.assertEqual(set(items), {existing_id, untouched_id})
        self.assertEqual(items[existing_id]['disc']['level'], 15)
        self.assertEqual(items[existing_id]['equipped']['agentId'], 1011)
        self.assertNotIn('needsReview', items[existing_id])
        self.assertEqual(result['discInventory']['lastScan']['coverage'], 'partial')
        self.assertFalse(result['discInventory']['lastScan']['coverageVerified'])
        self.assertEqual(result['optimizer'], {'preserved': True})

    def test_session_directories_are_owner_only_and_record_the_export_hash(self):
        with (
            patch.object(android_device, '_device', return_value={'model': 'Fixture'}),
            patch.object(android_ocr, 'ocr_status', return_value={'ready': True, 'message': ''}),
        ):
            session = android_sessions.create_session('test', 'all', '', source(), source_hash=HASH)
        directory = self.root / session['id']
        self.assertEqual(stat.S_IMODE(self.root.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE((directory / 'session.json').stat().st_mode), 0o600)
        self.assertEqual(session['sourceHash'], HASH)

    def test_identical_copies_matching_one_equipped_slot_require_review(self):
        current = source(disc())
        session_id = self.save_session([])
        with patch.object(android_ocr, 'parse_screenshot', side_effect=lambda *_: self.parsed(current)):
            android_sessions._append_capture(session_id, current, HASH, 'capturing', b'png', (2340, 1080), 'one')
            self.assertEqual(self.load()['items'][0]['reconciliation']['decision'], 'equipped:1011:5')
            android_sessions._append_capture(session_id, current, HASH, 'capturing', b'png', (2340, 1080), 'two')
        items = self.load()['items']
        self.assertEqual([item['reconciliation']['reviewRequired'] for item in items], [True, True])
        self.assertEqual([item['reconciliation']['decision'] for item in items], [None, None])
        with self.assertRaisesRegex(android_common.AndroidScanError, 'Resolve every ambiguous'):
            android_sessions.accept_session(session_id, current, HASH, keep)

        for item in items:
            android_sessions.review_item(session_id, item['id'], 'equipped:1011:5')
        with self.assertRaisesRegex(android_common.AndroidScanError, 'same equipped Agent slot'):
            android_sessions.accept_session(session_id, current, HASH, keep)
        self.assertEqual(self.load()['status'], 'capturing')

        android_sessions.review_item(session_id, items[1]['id'], 'new')
        result = android_sessions.accept_session(session_id, current, HASH, keep)
        equipped = [item['equipped'] for item in result['snapshot']['discInventory']['items']]
        self.assertEqual(sorted(equipped, key=bool), [None, {'agentId': 1011, 'slot': 5, 'match': 'reviewed'}])

    def test_rejected_snapshot_leaves_the_scan_open_and_reports_why(self):
        session_id = self.save_session([staged_item('1' * 16, disc())], status='reviewing')

        def reject(_):
            raise storage.SnapshotError('The scanned Drive Disc does not match its equipped observation.')

        with self.assertRaisesRegex(storage.SnapshotError, 'does not match its equipped observation'):
            android_sessions.accept_session(session_id, source(), HASH, reject)
        self.assertEqual(self.load()['status'], 'reviewing')
        committed = []
        result = android_sessions.accept_session(
            session_id, source(), HASH, lambda value: committed.append(value) or value
        )
        self.assertEqual(len(committed), 1)
        self.assertEqual(result['session']['status'], 'accepted')

    def test_accept_rematches_captures_made_against_older_builds(self):
        session_id = self.save_session([staged_item('1' * 16, disc())], status='reviewing')
        unchanged = source()
        unchanged['optimizer'] = {'changed': True}
        self.assertEqual(android_sessions.accept_session(session_id, unchanged, 'e' * 64, keep)['added'], 1)

        session_id = self.save_session([staged_item('1' * 16, disc())], status='reviewing')
        current = source()
        current['discInventory'] = {'version': 1, 'items': [record('b' * 32, disc())]}
        with self.assertRaisesRegex(android_common.AndroidScanError, 'Builds changed during the scan'):
            android_sessions.accept_session(session_id, copy.deepcopy(current), 'e' * 64, keep)
        session = self.load()
        self.assertEqual(session['status'], 'reviewing')
        self.assertEqual(session['items'][0]['sourceHash'], 'e' * 64)
        self.assertEqual(session['items'][0]['reconciliation']['decision'], f'existing:{"b" * 32}')
        result = android_sessions.accept_session(session_id, copy.deepcopy(current), 'e' * 64, keep)
        self.assertEqual((result['added'], result['updated']), (0, 1))
        self.assertEqual(len(result['snapshot']['discInventory']['items']), 1)

    def test_upgraded_disc_updates_its_existing_identity(self):
        current = source(earlier_disc())
        current['discInventory'] = {
            'version': 1,
            'items': [
                record('b' * 32, earlier_disc(), equipped={'agentId': 1011, 'slot': 5, 'match': 'reviewed'}),
                record('c' * 32, disc(level=12, attack='25.5%', crit='2.4%')),
            ],
        }
        parsed = self.parsed(current)
        item = staged_item('1' * 16, parsed['disc'], android_reconcile._reconciliation(parsed, current))
        self.assertTrue(item['reconciliation']['reviewRequired'])
        self.assertIn('b' * 32, item['reconciliation']['existingCandidates'])
        session_id = self.save_session([item], status='reviewing')
        android_sessions.review_item(session_id, item['id'], f'existing:{"b" * 32}')
        result = android_sessions.accept_session(session_id, current, HASH, keep)
        self.assertEqual((result['added'], result['updated']), (0, 1))
        items = {value['physicalId']: value for value in result['snapshot']['discInventory']['items']}
        self.assertEqual(set(items), {'b' * 32, 'c' * 32})
        self.assertEqual(items['b' * 32]['disc']['level'], 15)
        # HoYoLAB still shows the +12 observation, so the upgraded record is
        # withheld instead of being counted beside it.
        self.assertIsNone(items['b' * 32]['equipped'])
        self.assertEqual(items['b' * 32]['needsReview']['previousAgentId'], 1011)
        storage.validate_disc_inventory(result['snapshot']['discInventory'], current['agents'])

    def test_complete_scan_with_excluded_captures_is_merged_as_partial(self):
        def run(included):
            current = source()
            current['discInventory'] = {'version': 1, 'items': [record('b' * 32, disc()), record('c' * 32, disc())]}
            excluded = staged_item('2' * 16, disc())
            excluded['included'] = included
            items = [
                staged_item(
                    '1' * 16,
                    disc(),
                    {
                        'reviewRequired': False,
                        'existingCandidates': ['b' * 32],
                        'equippedCandidates': [],
                        'decision': f'existing:{"b" * 32}',
                    },
                ),
                excluded,
            ]
            session_id = self.save_session(items, status='reviewing', automatic=True, verified=True)
            return android_sessions.accept_session(session_id, current, HASH, keep)

        partial = run(included=False)
        self.assertEqual(partial['removed'], 0)
        self.assertEqual(
            {item['physicalId'] for item in partial['snapshot']['discInventory']['items']}, {'b' * 32, 'c' * 32}
        )
        self.assertEqual(partial['snapshot']['discInventory']['lastScan']['coverage'], 'partial')
        self.assertFalse(partial['snapshot']['discInventory']['lastScan']['coverageVerified'])
        self.assertIn('Excluded captures made this a partial scan', partial['session']['message'])

        complete = run(included=True)
        self.assertEqual(complete['removed'], 1)
        self.assertEqual(len(complete['snapshot']['discInventory']['items']), 2)
        self.assertNotIn('c' * 32, {item['physicalId'] for item in complete['snapshot']['discInventory']['items']})
        self.assertTrue(complete['snapshot']['discInventory']['lastScan']['coverageVerified'])
        self.assertIn('1 older record removed', complete['session']['message'])

    def test_reviewing_and_failed_scans_can_be_discarded(self):
        with patch.object(android_device, 'adb_executable', return_value=None):
            for status in ('reviewing', 'failed'):
                session_id = self.save_session([staged_item('1' * 16, disc())], status=status)
                self.assertEqual(android_sessions.scanner_status()['recoverableSessionId'], session_id)
                self.assertEqual(android_sessions.cancel_session(session_id)['status'], 'cancelled')
                self.assertIsNone(android_sessions.scanner_status()['recoverableSessionId'])
        with self.assertRaisesRegex(android_common.AndroidScanError, 'already ended'):
            android_sessions.review_item('a' * 32, '1' * 16, 'new')

    def test_accept_during_manual_capture_is_not_reverted(self):
        session_id = self.save_session([staged_item('1' * 16, disc())])
        accepted = []

        def ocr_while_accepting(*_):
            worker = threading.Thread(
                target=lambda: accepted.append(android_sessions.accept_session(session_id, source(), HASH, keep)),
            )
            worker.start()
            worker.join(5)
            self.assertFalse(worker.is_alive(), 'accept must not wait for OCR')
            return self.parsed()

        with (
            patch.object(android_device, 'stable_capture', return_value=(b'png', (2340, 1080), 'new')),
            patch.object(android_ocr, 'parse_screenshot', side_effect=ocr_while_accepting),
        ):
            with self.assertRaisesRegex(android_common.AndroidScanError, 'no longer accepting captures'):
                android_sessions.capture_item(session_id, source(), HASH)
        session = self.load()
        self.assertEqual(session['status'], 'accepted')
        self.assertEqual(len(session['items']), 1)
        self.assertEqual(len(accepted[0]['snapshot']['discInventory']['items']), 1)
        self.assertEqual(list((self.root / session_id / 'captures').glob('*.png')), [])
        with self.assertRaisesRegex(android_common.AndroidScanError, 'already ended'):
            android_sessions.accept_session(session_id, source(), HASH, keep)


class FakePhone:
    """Stands in for adb and the game: `count` discs in a seven-column grid, three rows visible.

    Captures are opaque tokens; the patched screen readers look up the grid
    state each one was taken in. The scrollbar thumb is `length` pixels long
    and moves `step` pixels per row, or by `moves[k]` on the k-th row.
    """

    TRACK_TOP = 280

    def __init__(
        self,
        count,
        panels=None,
        offset=0,
        length=39,
        step=13,
        moves=None,
        shown=None,
        jumps=None,
        resize_after=None,
        stuck=False,
    ):
        self.count = count
        self.panels = panels or [f'disc-{index}' for index in range(count)]
        self.offset = offset  # The first visible row.
        self.length = length
        self.step = step
        self.moves = moves
        # What OCR reads as the storage count.
        self.shown = count if shown is None else shown
        self.jumps = jumps or {}  # Forward scroll number → rows it moves.
        self.resize_after = resize_after
        self.stuck = stuck  # Ignore swipes toward the first row.
        self.forward = 0
        self.selected = None
        self.inputs = []
        self.frames = {}

    @property
    def taps(self):
        return [entry[1:] for entry in self.inputs if entry[0] == 'tap']

    def tap(self, serial, x, y, dimensions):
        profile = android_device.AUTOMATIC_PROFILE
        row, column = profile['rows'].index(y), profile['columns'].index(x)
        self.inputs.append(('tap', row, column))
        index = (self.offset + row) * 7 + column
        if index < self.count:
            self.selected = index

    def swipe(self, serial, start, end, duration, dimensions):
        forward = start[1] > end[1]
        self.inputs.append(('swipe', 'forward' if forward else 'back'))
        if forward:
            self.forward += 1
            self.offset = min(self.offset + self.jumps.get(self.forward, 1), max(0, (self.count + 6) // 7 - 3))
            if self.forward == self.resize_after:
                self.length += 8
        elif not self.stuck:
            self.offset = max(0, self.offset - 2)

    def capture(self, serial):
        frame = f'frame-{len(self.frames)}'.encode()
        self.frames[frame] = (self.offset, self.selected, self.length)
        return frame, (2340, 1080)

    def thumb(self, frame):
        offset, _, length = self.frames[frame]
        top = self.TRACK_TOP + (sum(self.moves[:offset]) if self.moves else offset * self.step)
        return top, top + length - 1

    def selected_cell(self, frame):
        offset, selected, _ = self.frames[frame]
        if selected is None:
            return None
        row, column = divmod(selected, 7)
        return (row - offset, column) if 0 <= row - offset < 3 else None

    def signature(self, frame):
        selected = self.frames[frame][1]
        panel = 'none' if selected is None else self.panels[selected]
        return panel, Image.frombytes('L', (8, 8), hashlib.sha256(panel.encode()).digest() * 2)

    def recognize(self, path):
        return [{'text': f'Drive Disc Storage [{self.shown}/3000]'}]

    def patches(self, parse):
        return [
            patch.object(android_device, 'capture_png', side_effect=self.capture),
            patch.object(android_device, '_scroll_thumb', side_effect=self.thumb),
            patch.object(android_device, '_selected_cell', side_effect=self.selected_cell),
            patch.object(android_device, '_screen_signature', side_effect=self.signature),
            patch.object(android_ocr, 'recognize', side_effect=self.recognize),
            patch.object(android_device, 'tap', side_effect=self.tap),
            patch.object(android_device, 'swipe', side_effect=self.swipe),
            patch.object(android_ocr, 'parse_screenshot', side_effect=parse),
            patch.object(android_traversal, 'time'),
        ]


# Thumb movements per row that each stay within the per-row tolerance of the
# mean so far, yet put row 5 four pixels from where the whole travel says it
# belongs (13 px per row).
DRIFTING_MOVES = [15, 15, 14, 13, 12, 11, 11]

# Phones that each fail exactly one coverage gate, with the storage count the
# session was created with.
GATE_FAILURES = {
    # 24 discs read as 23 twice: the count and end-of-list scroll agree, but the
    # cell after the 23rd disc holds the 24th.
    'count misread inside the final row': ({'count': 24, 'shown': 23}, 23),
    'second storage count read disagrees': ({'count': 24, 'shown': 25}, 24),
    'second storage count read is unreadable': ({'count': 24, 'shown': '2?'}, 24),
    # 28 discs read as 21 twice: a fourth row exists beyond the expected end.
    'list scrolls past the expected end': ({'count': 28, 'shown': 21}, 21),
    'scroll skipped a row': ({'count': 45, 'jumps': {2: 2}}, 45),
    'scrollbar changed size': ({'count': 45, 'resize_after': 2}, 45),
    'rows too close for the scrollbar to resolve': ({'count': 45, 'length': 27, 'step': 5}, 45),
    'scrollbar drifted across scrolls': ({'count': 70, 'length': 42, 'moves': DRIFTING_MOVES}, 70),
    # A game that ignores swipes toward the first row looks settled mid-list.
    'first row never reached': ({'count': 70, 'offset': 3, 'stuck': True}, 70),
}


class AndroidAutomaticScanTests(SessionTestCase):
    def setUp(self):
        super().setUp()
        # A traversal saves its session after every capture; the storage tests
        # cover durable writes, so these skip the disk flush.
        flush = patch.object(import_builds, '_flush_to_disk')
        flush.start()
        self.addCleanup(flush.stop)

    def run_scan(self, phone, parse=None, expected=3, current=None):
        session_id = self.save_session([], status='running', automatic=True, expectedCount=expected, progress=0)
        if parse is None:
            parsed = self.parsed()
            parse = lambda *_: copy.deepcopy(parsed)  # noqa: E731
        patches = phone.patches(parse)
        for item in patches:
            item.start()
        try:
            android_traversal.run_automatic_scan(session_id, current or source(), HASH)
        finally:
            for item in patches:
                item.stop()
        return self.load(session_id)

    def test_complete_traversal_is_verified(self):
        phone = FakePhone(3)
        session = self.run_scan(phone)
        self.assertEqual(session['status'], 'reviewing')
        self.assertTrue(session['scope']['coverageVerified'])
        # Three captures, then the empty cell after the last disc.
        self.assertEqual(phone.taps, [(0, 0), (0, 1), (0, 2), (0, 3)])
        self.assertEqual(
            {key: value for key, value in session['traversal'].items() if key != 'scrollbar'},
            {
                'topVerified': True,
                'rowContinuityVerified': True,
                'endVerified': True,
                'followingCellVerified': True,
                'countVerified': True,
                'storageCounts': [3, 3],
            },
        )

    def test_scrollbar_calibration_follows_the_inventory_size(self):
        # A small inventory has a long thumb and large steps, a large one the
        # reverse; neither matches a fixed thumb position or step.
        for length, step in ((60, 20), (39, 13), (27, 7)):
            with self.subTest(length=length, step=step):
                phone = FakePhone(45, offset=3, length=length, step=step)
                session = self.run_scan(phone, expected=45)
                self.assertTrue(session['scope']['coverageVerified'], session['message'])
                self.assertEqual(len(session['items']), 45)
                scrollbar = session['traversal']['scrollbar']
                self.assertEqual(scrollbar['thumbLength'], length)
                self.assertEqual(
                    [position - scrollbar['positions'][0] for position in scrollbar['positions']],
                    [row * step for row in range(5)],
                )

    def test_count_misread_inside_the_final_row_is_caught_by_the_following_cell(self):
        phone, expected = GATE_FAILURES['count misread inside the final row']
        phone = FakePhone(**phone)
        session = self.run_scan(phone, expected=expected)
        self.assertEqual(session['status'], 'reviewing')
        self.assertFalse(session['scope']['coverageVerified'])
        self.assertEqual(session['scope']['coverage'], 'partial')
        self.assertEqual(len(session['items']), 23)
        self.assertEqual(phone.taps[-1], (2, 2))
        self.assertFalse(session['traversal']['followingCellVerified'])
        self.assertTrue(session['traversal']['countVerified'])
        self.assertIn('a disc follows the last of the 23 counted', session['message'])

    def test_second_storage_count_read_must_agree(self):
        for name, message in (
            ('second storage count read disagrees', 'read 24 before traversal but 25 after it'),
            ('second storage count read is unreadable', 'could not be read again after traversal'),
        ):
            with self.subTest(name):
                phone, expected = GATE_FAILURES[name]
                session = self.run_scan(FakePhone(**phone), expected=expected)
                self.assertFalse(session['scope']['coverageVerified'])
                self.assertFalse(session['traversal']['countVerified'])
                self.assertTrue(session['traversal']['followingCellVerified'])
                self.assertIn(message, session['message'])

    def test_list_that_scrolls_past_the_expected_end_is_partial(self):
        phone, expected = GATE_FAILURES['list scrolls past the expected end']
        phone = FakePhone(**phone)
        session = self.run_scan(phone, expected=expected)
        self.assertFalse(session['scope']['coverageVerified'])
        self.assertFalse(session['traversal']['endVerified'])
        self.assertIn('one more scroll moved the list past the expected final row', session['message'])
        self.assertIn('no longer selected in its cell', session['message'])
        # The cell after the 21st disc is off-screen, so only the end-of-list
        # scroll and the held selection can show the extra row.
        self.assertEqual(len(phone.taps), 21)
        self.assertIsNone(session['traversal']['followingCellVerified'])

    def test_scroll_mismatch_stops_the_traversal(self):
        for name, message, captured in (
            ('scroll skipped a row', 'the scrollbar moved 26 px where one row is 13.0 px', 28),
            ('scrollbar changed size', 'The scrollbar changed size during traversal', 28),
            ('rows too close for the scrollbar to resolve', 'the first scroll moved the scrollbar 5 px', 21),
            # Stuck at row 3, the list runs out a row early.
            ('first row never reached', 'the scrollbar moved 0 px where one row is 13.0 px', 49),
        ):
            with self.subTest(name):
                phone, expected = GATE_FAILURES[name]
                phone = FakePhone(**phone)
                session = self.run_scan(phone, expected=expected)
                self.assertEqual(session['status'], 'failed')
                self.assertFalse(session['scope']['coverageVerified'])
                self.assertEqual(session['scope']['coverage'], 'partial')
                self.assertIn(message, session['message'])
                self.assertEqual(len(session['items']), captured)
                # Nothing is tapped or scrolled after the mismatch.
                self.assertEqual(phone.inputs[-1], ('swipe', 'forward'))

    def test_scrollbar_drift_across_scrolls_is_partial(self):
        phone, expected = GATE_FAILURES['scrollbar drifted across scrolls']
        session = self.run_scan(FakePhone(**phone), expected=expected)
        # Every single scroll passed, so traversal finished, but the positions
        # do not fit the travel from the first row to the last.
        self.assertEqual(session['status'], 'reviewing')
        self.assertEqual(len(session['items']), 70)
        self.assertFalse(session['scope']['coverageVerified'])
        self.assertFalse(session['traversal']['rowContinuityVerified'])
        self.assertTrue(session['traversal']['endVerified'])
        self.assertIn('the scrollbar was 4 px from where row 5 belongs', session['message'])

    def test_every_failed_coverage_gate_deletes_nothing_on_accept(self):
        unobserved = copy.deepcopy(disc())
        unobserved['position'] = 4

        def accept(phone, expected):
            current = source()
            current['discInventory'] = {'version': 1, 'items': [record('b' * 32, unobserved)]}
            session = self.run_scan(phone, expected=expected, current=current)
            return session, android_sessions.accept_session('a' * 32, current, HASH, keep)

        # The same setup with every gate passing does replace the unobserved record.
        session, result = accept(FakePhone(24), 24)
        self.assertTrue(session['scope']['coverageVerified'])
        self.assertEqual(result['removed'], 1)

        for name, (phone, expected) in GATE_FAILURES.items():
            with self.subTest(name):
                session, result = accept(FakePhone(**phone), expected)
                self.assertEqual(session['scope']['coverage'], 'partial')
                self.assertFalse(session['scope']['coverageVerified'])
                self.assertEqual(result['removed'], 0)
                inventory = result['snapshot']['discInventory']
                self.assertIn('b' * 32, {item['physicalId'] for item in inventory['items']})
                self.assertEqual(len(inventory['items']), len(session['items']) + 1)
                self.assertEqual(inventory['lastScan']['coverage'], 'partial')
                self.assertFalse(inventory['lastScan']['coverageVerified'])

    def test_cancel_during_ocr_stops_the_worker_and_is_kept(self):
        phone = FakePhone(3)

        def ocr_while_cancelling(*_):
            worker = threading.Thread(target=android_sessions.cancel_session, args=('a' * 32,))
            worker.start()
            worker.join(5)
            self.assertFalse(worker.is_alive(), 'cancel must not wait for OCR')
            return self.parsed()

        session = self.run_scan(phone, ocr_while_cancelling)
        self.assertEqual(session['status'], 'cancelled')
        self.assertFalse(session['scope']['coverageVerified'])
        self.assertEqual(session['items'], [])
        # No tap or scroll follows the first tap.
        self.assertEqual(phone.inputs[-1], ('tap', 0, 0))
        self.assertEqual(len(phone.taps), 1)

    def test_cancel_between_items_stops_before_the_next_tap(self):
        phone = FakePhone(3)
        progress = android_traversal._automatic_progress

        def progress_then_cancel(session_id, message):
            progress(session_id, message)
            worker = threading.Thread(target=android_sessions.cancel_session, args=(session_id,))
            worker.start()
            worker.join(5)

        with patch.object(android_traversal, '_automatic_progress', side_effect=progress_then_cancel):
            session = self.run_scan(phone)
        self.assertEqual(session['status'], 'cancelled')
        self.assertEqual(len(session['items']), 1)
        self.assertEqual(len(phone.taps), 1)

    def test_pixel_identical_panel_fails_validation(self):
        phone = FakePhone(2, panels=['one', 'one'])
        session = self.run_scan(phone, expected=2)
        self.assertEqual(session['status'], 'reviewing')
        self.assertFalse(session['scope']['coverageVerified'])
        duplicate = session['items'][1]
        self.assertIn('pixel-identical', ' '.join(duplicate['issues']))
        self.assertEqual(duplicate['warnings'], [])
        self.assertFalse(duplicate['included'])
        self.assertEqual(duplicate['reconciliation']['decision'], 'exclude')
        with self.assertRaisesRegex(android_common.AndroidScanError, 'validation issues cannot be included'):
            android_sessions.review_item('a' * 32, duplicate['id'], 'new')


if __name__ == '__main__':
    unittest.main()
