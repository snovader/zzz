"""Python half of the disc-identity contract; tests/contract.test.mjs checks src/data.ts against the same file.

Each fixture in tests/fixtures/contract/ is a stored snapshot (the shape of
data/latest.json). If only one half fails, the languages disagree: fix the side
that contradicts the README rather than the expected results.
"""

import json
from pathlib import Path
import unittest

from scripts import android_reconcile, disc_edits, storage

FIXTURES = Path(__file__).resolve().parent / 'fixtures/contract'
EXPECTED = json.loads((FIXTURES / 'expected.json').read_text())


def load(name):
    return json.loads((FIXTURES / f'{name}.json').read_text())


def observations(source):
    """Every disc in a snapshot, labelled by where it was observed."""
    for item in source.get('discInventory', {}).get('items', []):
        yield f'physical:{item["physicalId"]}', item['disc']
    for entry in source['agents']:
        for disc in entry['build']['discs']:
            yield f'{entry["build"]["id"]}:{disc["position"]}', disc
    for edit in source.get('discEdits', {}).get('items', []):
        yield f'original:{edit["key"]}', edit['original']
        if edit['replacement'] is not None:
            yield f'replacement:{edit["key"]}', edit['replacement']


def fingerprint_classes(source, fingerprint):
    classes = {}
    for label, disc in observations(source):
        classes.setdefault(fingerprint(disc), []).append(label)
    return sorted(sorted(labels) for labels in classes.values())


class ContractTests(unittest.TestCase):
    def test_every_fixture_has_expected_results(self):
        fixtures = sorted(path.stem for path in FIXTURES.glob('*.json') if path.name != 'expected.json')
        self.assertEqual(fixtures, sorted(EXPECTED))

    def test_fixtures_are_snapshots_the_app_accepts(self):
        for name in EXPECTED:
            with self.subTest(name):
                source = load(name)
                if 'discInventory' in source:
                    storage.validate_disc_inventory(source['discInventory'], source['agents'])
                if 'discEdits' in source:
                    disc_edits.validate_edits(source['discEdits'])

    def test_python_identity_rules_match_expected_results(self):
        for name, expected in EXPECTED.items():
            with self.subTest(name):
                source = load(name)
                classes = fingerprint_classes(source, storage.disc_fingerprint)
                # Android reconciliation compares a hash of the same identity.
                self.assertEqual(fingerprint_classes(source, android_reconcile.disc_fingerprint), classes)
                actual = {
                    'fingerprintClasses': classes,
                    'inventoryKeys': sorted(disc_edits.inventory_keys(source)),
                    'activeEditKeys': sorted(disc_edits.active_edits(source)),
                    'deletedKeys': sorted(disc_edits.deleted_keys(source)),
                    'availableCount': disc_edits.available_count(source),
                }
                self.assertEqual(actual, {key: value for key, value in expected.items() if key != 'description'})


if __name__ == '__main__':
    unittest.main()
