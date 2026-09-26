import copy
from datetime import datetime, timezone
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts import android_scan
from scripts.import_builds import refresh_disc_inventory


STAMP = datetime(2026, 1, 1, tzinfo=timezone.utc).isoformat()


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
    equipped = equipped or {**disc(), 'properties': [{
        'name': 'HP', 'type': 11103, 'value': '112', 'rolls': 1,
    }, {
        'name': 'CRIT DMG', 'type': 21103, 'value': '4.8%', 'rolls': 1,
    }, {
        'name': 'PEN', 'type': 23203, 'value': '9', 'rolls': 1,
    }]}
    return {
        'uid': '123',
        'agents': [{
            'build': {
                'id': 1011,
                'name': 'Anby',
                'discs': [equipped],
            },
        }],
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
    return [
        {'text': text, 'confidence': confidence, 'x': 0.73, 'y': y}
        for text, y in zip(texts, ys)
    ]


def staged_item(capture_id, value, reconciliation=None):
    return {
        'id': capture_id,
        'capturedAt': STAMP,
        'dimensions': {'width': 2340, 'height': 1080},
        'screenSignature': capture_id,
        'disc': value,
        'issues': [],
        'warnings': [],
        'confidence': 0.95,
        'observedRolls': True,
        'equippedOwner': None,
        'lineCount': 7,
        'reconciliation': reconciliation or {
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
        self.assertEqual(result['disc']['main_properties'][0], {
            'name': 'ATK', 'type': 12102, 'value': '30%',
        })
        self.assertEqual(
            [
                (item['type'], item['rolls'], item['upgrades'])
                for item in result['disc']['properties']
            ],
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
        duplicate['agents'].append({
            'build': {'id': 1021, 'name': 'Billy', 'discs': [copy.deepcopy(disc())]},
        })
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


class AndroidMergeTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.patch = patch.object(android_scan, 'SCAN_ROOT', self.root)
        self.patch.start()
        self.addCleanup(self.patch.stop)

    def save_session(self, items):
        session_id = 'a' * 32
        session = {
            'version': 1,
            'id': session_id,
            'uid': '123',
            'createdAt': STAMP,
            'updatedAt': STAMP,
            'status': 'capturing',
            'serial': 'test',
            'device': {'model': 'Fixture'},
            'scope': {
                'requested': 'all',
                'filters': 'None recorded',
                'mode': 'manual-selection',
                'coverage': 'partial',
                'coverageVerified': False,
            },
            'message': '',
            'items': items,
        }
        android_scan._save_session(session)
        return session_id

    def test_identical_physical_discs_remain_distinct(self):
        session_id = self.save_session([
            staged_item('1' * 16, disc()),
            staged_item('2' * 16, copy.deepcopy(disc())),
        ])
        result = android_scan.accept_session(session_id, source())['snapshot']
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
                        'kind': 'android-ocr', 'scanId': 'd' * 32,
                        'captureId': '4' * 16, 'confidence': 0.9,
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
                        'kind': 'android-ocr', 'scanId': 'e' * 32,
                        'captureId': '5' * 16, 'confidence': 0.9,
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
        result = android_scan.accept_session(session_id, previous)['snapshot']
        items = {item['physicalId']: item for item in result['discInventory']['items']}
        self.assertEqual(set(items), {existing_id, untouched_id})
        self.assertEqual(items[existing_id]['disc']['level'], 15)
        self.assertEqual(items[existing_id]['equipped']['agentId'], 1011)
        self.assertNotIn('needsReview', items[existing_id])
        self.assertEqual(result['discInventory']['lastScan']['coverage'], 'partial')
        self.assertFalse(result['discInventory']['lastScan']['coverageVerified'])
        self.assertEqual(result['optimizer'], {'preserved': True})


if __name__ == '__main__':
    unittest.main()
