import json
import subprocess
import sys
import unittest
from pathlib import Path

import test_storage
from scripts import storage
from scripts.optimizer_settings import validate_settings


def settings():
    return dict(
        version=1,
        profiles={
            '1011': dict(
                rules={'2': dict(weight=0.01, minimum=2000, cap=3000, afterCap=0.2)},
                mains={'4': '20103'},
                fourSet='31000',
                twoSet='31100',
            )
        },
        lockedAgents=[1011],
        lockedDiscs=['1011:1'],
        discSnapshot='123:2026-01-01T00:00:00+00:00',
    )


class SettingsValidationTests(unittest.TestCase):
    def test_rejects_nonfinite_weights_and_unknown_versions(self):
        for bad in [float('nan'), float('inf'), -1, True]:
            value = settings()
            value['profiles']['1011']['rules']['2']['weight'] = bad
            with self.assertRaises(ValueError):
                validate_settings(value)
        value = settings()
        value['version'] = 2
        with self.assertRaises(ValueError):
            validate_settings(value)

    def test_rejects_invalid_slots_and_taper(self):
        value = settings()
        value['lockedDiscs'] = ['1011:7']
        with self.assertRaises(ValueError):
            validate_settings(value)
        value = settings()
        value['profiles']['1011']['rules']['2']['afterCap'] = 2
        with self.assertRaises(ValueError):
            validate_settings(value)

    def test_identifiers_accept_only_ascii_digits(self):
        # str.isdigit() also accepts these; int() and the UI do not agree on them.
        for bad in ['١٠١١', '²', '1011\n', '']:
            value = settings()
            value['profiles'][bad] = value['profiles'].pop('1011')
            with self.assertRaises(ValueError):
                validate_settings(value)
            value = settings()
            value['profiles']['1011']['fourSet'] = bad or '３'
            with self.assertRaises(ValueError):
                validate_settings(value)

    def test_rejects_invalid_values_when_python_strips_asserts(self):
        # Archives restored by a server started with python -O must still be validated.
        bad = []
        value = settings()
        value['version'] = 2
        bad.append(value)
        value = settings()
        value['profiles']['1011']['rules']['2']['weight'] = float('nan')
        bad.append(value)
        value = settings()
        value['profiles']['1011']['rules']['2']['afterCap'] = 2
        bad.append(value)
        value = settings()
        value['lockedDiscs'] = ['1011:7']
        bad.append(value)
        value = settings()
        value['profiles']['x'] = value['profiles'].pop('1011')
        bad.append(value)
        script = (
            'import json,sys\n'
            'from scripts.optimizer_settings import validate_settings\n'
            'for value in json.load(sys.stdin):\n'
            '    try: validate_settings(value); print("accepted")\n'
            '    except ValueError as error: print(error)\n'
            'print(sys.flags.optimize)\n'
        )
        result = subprocess.run(
            [sys.executable, '-O', '-c', script],
            input=json.dumps(bad),
            capture_output=True,
            text=True,
            cwd=Path(__file__).resolve().parent.parent,
            check=True,
        )
        self.assertEqual(
            result.stdout.splitlines(), ['Invalid optimizer preferences. Reload and try again.'] * len(bad) + ['1']
        )


class SettingsPersistenceTests(unittest.TestCase):
    setUp = test_storage.StorageTests.setUp

    def test_preferences_round_trip_in_drive_payload_and_stale_updates_fail(self):
        chosen = settings()
        chosen['profiles']['1011']['ratingWeights'] = {'12102': 1, '12103': 0.25}
        before = storage.export_snapshot()
        storage.save_optimizer(chosen, before['hash'])
        exported = storage.export_snapshot()
        self.assertNotEqual(exported['hash'], before['hash'])
        self.assertEqual(json.loads(exported['payload'])['optimizer'], validate_settings(chosen))
        with self.assertRaises(storage.SnapshotError):
            storage.save_optimizer(settings(), before['hash'])
        storage.restore_snapshot(before['payload'], exported['hash'])
        self.assertNotIn('optimizer', json.loads(storage.export_snapshot()['payload']))
        storage.restore_snapshot(exported['payload'], before['hash'])
        self.assertEqual(json.loads(storage.export_snapshot()['payload'])['optimizer'], validate_settings(chosen))


class CapSettingsTests(unittest.TestCase):
    def test_build_variant_persists_but_derived_guide_data_is_recomputed(self):
        value = settings()
        p = value['profiles']['1011']
        p['buildVariant'] = 'anomaly'
        p['guidance'] = {'source': 'untrusted', 'weights': {}}
        validated = validate_settings(value)['profiles']['1011']
        self.assertEqual(validated['buildVariant'], 'anomaly')
        self.assertNotIn('guidance', validated)
        for bad in ['random', None, 1, True]:
            p['buildVariant'] = bad
            with self.assertRaises(ValueError):
                validate_settings(value)

    def test_rating_weights_round_trip_and_invalid_values_are_rejected(self):
        value = settings()
        value['profiles']['1011']['ratingWeights'] = {'12102': 1, '12103': 0.25, '31203': 0}
        payload = test_storage.fixture()
        payload['optimizer'] = value
        self.assertEqual(storage.validate_snapshot(payload, '123')['optimizer'], value)
        for key, bad in [('2', 1), ('12102', True), ('12102', 1.1), ('12102', -1), ('12102', float('nan'))]:
            value['profiles']['1011']['ratingWeights'] = {key: bad}
            with self.assertRaises(ValueError):
                validate_settings(value)

    def test_caps_and_team_context_round_trip(self):
        value = settings()
        p = value['profiles']['1011']
        p['anomalyTeamSize'] = 3
        p['effectCaps'] = {
            '7': dict(enabled=True, afterCap=0.1, combatBonus=30),
            '2': dict(enabled=False, afterCap=0, combatBonus=None),
        }
        self.assertEqual(validate_settings(value)['profiles']['1011'], p)
        payload = test_storage.fixture()
        payload['optimizer'] = value
        self.assertEqual(storage.validate_snapshot(payload, '123')['optimizer'], validate_settings(value))

    def test_invalid_cap_context_is_rejected(self):
        for bad in [0, 4, True, 1.5]:
            value = settings()
            value['profiles']['1011']['anomalyTeamSize'] = bad
            with self.assertRaises(ValueError):
                validate_settings(value)
        for field, bad in [('enabled', 1), ('afterCap', 1.1), ('combatBonus', float('nan')), ('combatBonus', -1)]:
            value = settings()
            options = dict(enabled=True, afterCap=0, combatBonus=None)
            options[field] = bad
            value['profiles']['1011']['effectCaps'] = {'2': options}
            with self.assertRaises(ValueError):
                validate_settings(value)
