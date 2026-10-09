import copy
from datetime import datetime, timezone
from pathlib import Path
import stat
import tempfile
import threading
import unittest
from unittest.mock import patch

from scripts import android_scan, storage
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
        result = android_scan.parse_observations(observations('3O%'), source())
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
        result = android_scan.parse_observations(actual, source())
        self.assertEqual(result['issues'], [])
        self.assertEqual(result['disc']['position'], 1)
        self.assertEqual(result['disc']['main_properties'][0]['value'], '2200')
        self.assertEqual(
            [(item['value'], item['upgrades']) for item in result['disc']['properties']],
            [('18', 1), ('6%', 1), ('19', 0), ('27', 2)],
        )

    def test_flags_impossible_values_instead_of_guessing(self):
        result = android_scan.parse_observations(observations('29%'), source())
        self.assertIsNone(result['disc'])
        self.assertIn('main-stat value is impossible', ' '.join(result['issues']))
        low = android_scan.parse_observations(observations(confidence=0.2), source())
        self.assertIn('OCR confidence is low', ' '.join(low['warnings']))

    def test_equipped_reconciliation_is_exact_and_ambiguity_is_exposed(self):
        parsed = android_scan.parse_observations(observations(), source(disc()))
        unique = android_scan._reconciliation(parsed, source(disc()))
        self.assertFalse(unique['reviewRequired'])
        self.assertEqual(unique['decision'], 'equipped:1011:5')
        self.assertEqual(unique['equippedCandidates'][0]['agentId'], 1011)
        duplicate = source(disc())
        duplicate['agents'].append(
            {
                'build': {'id': 1021, 'name': 'Billy', 'discs': [copy.deepcopy(disc())]},
            }
        )
        ambiguous = android_scan._reconciliation(parsed, duplicate)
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
        return android_scan.parse_observations(panel(*args, **kwargs), source())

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
        parsed = android_scan.parse_observations(observations(), current)
        result = android_scan._reconciliation(parsed, current)
        self.assertEqual(result['existingCandidates'], ['1' * 32, '5' * 32])
        self.assertTrue(result['reviewRequired'])
        self.assertIsNone(result['decision'])

        current['discInventory']['items'].append(record('6' * 32, disc()))
        exact = android_scan._reconciliation(parsed, current)
        self.assertEqual(exact['existingCandidates'][0], '6' * 32)
        self.assertFalse(exact['reviewRequired'])
        self.assertEqual(exact['decision'], f'existing:{"6" * 32}')


class SessionTestCase(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name) / 'android-scans'
        self.patch = patch.object(android_scan, 'SCAN_ROOT', self.root)
        self.patch.start()
        self.addCleanup(self.patch.stop)
        # Fixtures reuse one session ID; real sessions never share an ID.
        self.addCleanup(android_scan._CANCEL_EVENTS.clear)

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
        android_scan._save_session(session)
        return session_id

    def load(self, session_id='a' * 32):
        return android_scan._load_session(session_id)

    def parsed(self, current=None):
        return android_scan.parse_observations(observations(), current or source())


class AndroidMergeTests(SessionTestCase):
    def test_identical_physical_discs_remain_distinct(self):
        session_id = self.save_session(
            [
                staged_item('1' * 16, disc()),
                staged_item('2' * 16, copy.deepcopy(disc())),
            ]
        )
        result = android_scan.accept_session(session_id, source(), HASH, keep)['snapshot']
        items = result['discInventory']['items']
        self.assertEqual(len(items), 2)
        self.assertEqual(len({item['physicalId'] for item in items}), 2)
        self.assertEqual(
            android_scan.disc_fingerprint(items[0]['disc']),
            android_scan.disc_fingerprint(items[1]['disc']),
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
        result = android_scan.accept_session(session_id, previous, HASH, keep)['snapshot']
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
            patch.object(android_scan, '_device', return_value={'model': 'Fixture'}),
            patch.object(android_scan, 'ocr_status', return_value={'ready': True, 'message': ''}),
        ):
            session = android_scan.create_session('test', 'all', '', source(), source_hash=HASH)
        directory = self.root / session['id']
        self.assertEqual(stat.S_IMODE(self.root.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE((directory / 'session.json').stat().st_mode), 0o600)
        self.assertEqual(session['sourceHash'], HASH)

    def test_identical_copies_matching_one_equipped_slot_require_review(self):
        current = source(disc())
        session_id = self.save_session([])
        with patch.object(android_scan, 'parse_screenshot', side_effect=lambda *_: self.parsed(current)):
            android_scan._append_capture(session_id, current, HASH, 'capturing', b'png', (2340, 1080), 'one')
            self.assertEqual(self.load()['items'][0]['reconciliation']['decision'], 'equipped:1011:5')
            android_scan._append_capture(session_id, current, HASH, 'capturing', b'png', (2340, 1080), 'two')
        items = self.load()['items']
        self.assertEqual([item['reconciliation']['reviewRequired'] for item in items], [True, True])
        self.assertEqual([item['reconciliation']['decision'] for item in items], [None, None])
        with self.assertRaisesRegex(android_scan.AndroidScanError, 'Resolve every ambiguous'):
            android_scan.accept_session(session_id, current, HASH, keep)

        for item in items:
            android_scan.review_item(session_id, item['id'], 'equipped:1011:5')
        with self.assertRaisesRegex(android_scan.AndroidScanError, 'same equipped Agent slot'):
            android_scan.accept_session(session_id, current, HASH, keep)
        self.assertEqual(self.load()['status'], 'capturing')

        android_scan.review_item(session_id, items[1]['id'], 'new')
        result = android_scan.accept_session(session_id, current, HASH, keep)
        equipped = [item['equipped'] for item in result['snapshot']['discInventory']['items']]
        self.assertEqual(sorted(equipped, key=bool), [None, {'agentId': 1011, 'slot': 5, 'match': 'reviewed'}])

    def test_rejected_snapshot_leaves_the_scan_open_and_reports_why(self):
        session_id = self.save_session([staged_item('1' * 16, disc())], status='reviewing')

        def reject(_):
            raise storage.SnapshotError('The scanned Drive Disc does not match its equipped observation.')

        with self.assertRaisesRegex(storage.SnapshotError, 'does not match its equipped observation'):
            android_scan.accept_session(session_id, source(), HASH, reject)
        self.assertEqual(self.load()['status'], 'reviewing')
        committed = []
        result = android_scan.accept_session(session_id, source(), HASH, lambda value: committed.append(value) or value)
        self.assertEqual(len(committed), 1)
        self.assertEqual(result['session']['status'], 'accepted')

    def test_accept_rematches_captures_made_against_older_builds(self):
        session_id = self.save_session([staged_item('1' * 16, disc())], status='reviewing')
        unchanged = source()
        unchanged['optimizer'] = {'changed': True}
        self.assertEqual(android_scan.accept_session(session_id, unchanged, 'e' * 64, keep)['added'], 1)

        session_id = self.save_session([staged_item('1' * 16, disc())], status='reviewing')
        current = source()
        current['discInventory'] = {'version': 1, 'items': [record('b' * 32, disc())]}
        with self.assertRaisesRegex(android_scan.AndroidScanError, 'Builds changed during the scan'):
            android_scan.accept_session(session_id, copy.deepcopy(current), 'e' * 64, keep)
        session = self.load()
        self.assertEqual(session['status'], 'reviewing')
        self.assertEqual(session['items'][0]['sourceHash'], 'e' * 64)
        self.assertEqual(session['items'][0]['reconciliation']['decision'], f'existing:{"b" * 32}')
        result = android_scan.accept_session(session_id, copy.deepcopy(current), 'e' * 64, keep)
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
        item = staged_item('1' * 16, parsed['disc'], android_scan._reconciliation(parsed, current))
        self.assertTrue(item['reconciliation']['reviewRequired'])
        self.assertIn('b' * 32, item['reconciliation']['existingCandidates'])
        session_id = self.save_session([item], status='reviewing')
        android_scan.review_item(session_id, item['id'], f'existing:{"b" * 32}')
        result = android_scan.accept_session(session_id, current, HASH, keep)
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
            return android_scan.accept_session(session_id, current, HASH, keep)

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
        with patch.object(android_scan, 'adb_executable', return_value=None):
            for status in ('reviewing', 'failed'):
                session_id = self.save_session([staged_item('1' * 16, disc())], status=status)
                self.assertEqual(android_scan.scanner_status()['recoverableSessionId'], session_id)
                self.assertEqual(android_scan.cancel_session(session_id)['status'], 'cancelled')
                self.assertIsNone(android_scan.scanner_status()['recoverableSessionId'])
        with self.assertRaisesRegex(android_scan.AndroidScanError, 'already ended'):
            android_scan.review_item('a' * 32, '1' * 16, 'new')

    def test_accept_during_manual_capture_is_not_reverted(self):
        session_id = self.save_session([staged_item('1' * 16, disc())])
        accepted = []

        def ocr_while_accepting(*_):
            worker = threading.Thread(
                target=lambda: accepted.append(android_scan.accept_session(session_id, source(), HASH, keep)),
            )
            worker.start()
            worker.join(5)
            self.assertFalse(worker.is_alive(), 'accept must not wait for OCR')
            return self.parsed()

        with (
            patch.object(android_scan, 'stable_capture', return_value=(b'png', (2340, 1080), 'new')),
            patch.object(android_scan, 'parse_screenshot', side_effect=ocr_while_accepting),
        ):
            with self.assertRaisesRegex(android_scan.AndroidScanError, 'no longer accepting captures'):
                android_scan.capture_item(session_id, source(), HASH)
        session = self.load()
        self.assertEqual(session['status'], 'accepted')
        self.assertEqual(len(session['items']), 1)
        self.assertEqual(len(accepted[0]['snapshot']['discInventory']['items']), 1)
        self.assertEqual(list((self.root / session_id / 'captures').glob('*.png')), [])
        with self.assertRaisesRegex(android_scan.AndroidScanError, 'already ended'):
            android_scan.accept_session(session_id, source(), HASH, keep)


class FakePhone:
    """Stands in for adb: records input and reports the tapped cell as selected."""

    def __init__(self, signatures):
        self.taps = []
        self.swipes = []
        self.signatures = iter(signatures)
        self.selected = None

    def tap(self, serial, x, y, dimensions):
        self.taps.append((x, y))
        profile = android_scan.AUTOMATIC_PROFILE
        self.selected = (profile['rows'].index(y), profile['columns'].index(x))

    def swipe(self, *arguments):
        self.swipes.append(arguments)

    def patches(self, parse):
        return [
            patch.object(android_scan, 'capture_png', return_value=(b'png', (2340, 1080))),
            patch.object(android_scan, '_scroll_thumb', return_value=android_scan.AUTOMATIC_PROFILE['topThumb']),
            patch.object(android_scan, '_selected_cell', side_effect=lambda _: self.selected),
            patch.object(android_scan, '_screen_signature', side_effect=lambda _: (next(self.signatures), None)),
            patch.object(android_scan, 'tap', side_effect=self.tap),
            patch.object(android_scan, 'swipe', side_effect=self.swipe),
            patch.object(android_scan, 'parse_screenshot', side_effect=parse),
            patch.object(android_scan, 'time'),
        ]


class AndroidAutomaticScanTests(SessionTestCase):
    def run_scan(self, phone, parse, expected=3):
        session_id = self.save_session([], status='running', automatic=True, expectedCount=expected, progress=0)
        patches = phone.patches(parse)
        for item in patches:
            item.start()
        try:
            android_scan.run_automatic_scan(session_id, source(), HASH)
        finally:
            for item in patches:
                item.stop()
        return self.load(session_id)

    def test_complete_traversal_is_verified(self):
        phone = FakePhone(['one', 'two', 'three'])
        session = self.run_scan(phone, lambda *_: self.parsed())
        self.assertEqual(session['status'], 'reviewing')
        self.assertTrue(session['scope']['coverageVerified'])
        self.assertEqual(len(phone.taps), 3)

    def test_cancel_during_ocr_stops_the_worker_and_is_kept(self):
        phone = FakePhone(['one', 'two', 'three'])

        def ocr_while_cancelling(*_):
            worker = threading.Thread(target=android_scan.cancel_session, args=('a' * 32,))
            worker.start()
            worker.join(5)
            self.assertFalse(worker.is_alive(), 'cancel must not wait for OCR')
            return self.parsed()

        session = self.run_scan(phone, ocr_while_cancelling)
        self.assertEqual(session['status'], 'cancelled')
        self.assertFalse(session['scope']['coverageVerified'])
        self.assertEqual(session['items'], [])
        self.assertEqual(len(phone.taps), 1)
        self.assertEqual(phone.swipes, [])

    def test_cancel_between_items_stops_before_the_next_tap(self):
        phone = FakePhone(['one', 'two', 'three'])
        progress = android_scan._automatic_progress

        def progress_then_cancel(session_id, message):
            progress(session_id, message)
            worker = threading.Thread(target=android_scan.cancel_session, args=(session_id,))
            worker.start()
            worker.join(5)

        with patch.object(android_scan, '_automatic_progress', side_effect=progress_then_cancel):
            session = self.run_scan(phone, lambda *_: self.parsed())
        self.assertEqual(session['status'], 'cancelled')
        self.assertEqual(len(session['items']), 1)
        self.assertEqual(len(phone.taps), 1)

    def test_pixel_identical_panel_fails_validation(self):
        phone = FakePhone(['one', 'one'])
        session = self.run_scan(phone, lambda *_: self.parsed(), expected=2)
        self.assertEqual(session['status'], 'reviewing')
        self.assertFalse(session['scope']['coverageVerified'])
        duplicate = session['items'][1]
        self.assertIn('pixel-identical', ' '.join(duplicate['issues']))
        self.assertEqual(duplicate['warnings'], [])
        self.assertFalse(duplicate['included'])
        self.assertEqual(duplicate['reconciliation']['decision'], 'exclude')
        with self.assertRaisesRegex(android_scan.AndroidScanError, 'validation issues cannot be included'):
            android_scan.review_item('a' * 32, duplicate['id'], 'new')


if __name__ == '__main__':
    unittest.main()
