"""Local disc corrections; original observations remain intact for stat baselines."""

from copy import deepcopy
from datetime import datetime, timezone
import json
import math
import re

try:
    from scripts import android_scan, storage
except ModuleNotFoundError:
    import android_scan
    import storage


def editor_catalog():
    return {
        'stats': [
            dict(type=type_id, name=name, percent=percent)
            for (name, percent), type_id in android_scan.STAT_TYPES.items()
        ],
        'substatUnits': android_scan.SUBSTAT_UNITS,
        'mainProgression': android_scan.MAIN_START_STEP,
        'slotMains': {slot: sorted(types) for slot, types in android_scan.SLOT_MAINS.items()},
    }


def original_discs(source, withheld=False):
    """Allocatable observations by identity; `withheld` adds scanned discs held for review."""
    inventory = source.get('discInventory', {}).get('items', [])
    matched = {(i['equipped']['agentId'], i['equipped']['slot']) for i in inventory if i.get('equipped')}
    discs = {f'physical:{i["physicalId"]}': i['disc'] for i in inventory if withheld or not i.get('needsReview')}
    for entry in source['agents']:
        agent = entry['build']
        for disc in agent['discs']:
            if (agent['id'], disc['position']) not in matched:
                discs[f'{agent["id"]}:{disc["position"]}'] = disc
    return discs


def active_edits(source):
    # A disc withheld for review keeps its correction until its own stats change,
    # so the correction applies again once the disc is reconciled.
    originals = original_discs(source, withheld=True)
    return {
        edit['key']: edit
        for edit in source.get('discEdits', {}).get('items', [])
        if edit['key'] in originals
        and storage.disc_fingerprint(originals[edit['key']]) == storage.disc_fingerprint(edit['original'])
    }


def deleted_keys(source):
    """Allocatable identities a local deletion removes; a withheld disc is never listed."""
    edits = active_edits(source)
    return [key for key in original_discs(source) if key in edits and edits[key]['replacement'] is None]


def inventory_keys(source):
    """Allocatable identities after deletions, as `inventoryDiscs` in src/data.ts lists them."""
    deleted = set(deleted_keys(source))
    return [key for key in original_discs(source) if key not in deleted]


def available_count(source):
    return len(inventory_keys(source))


def replacement_disc(original, changes):
    if not isinstance(changes, dict) or set(changes) != {'level', 'main', 'substats'}:
        raise storage.SnapshotError('Provide a level, main stat and substats.')
    level = changes['level']
    rarity = original['rarity']
    maximum = {'S': 15, 'A': 12, 'B': 9}[rarity]
    if type(level) is not int or not 0 <= level <= maximum:
        raise storage.SnapshotError(f'Level must be between 0 and {maximum}.')
    definitions = {type_id: (name, percent) for (name, percent), type_id in android_scan.STAT_TYPES.items()}

    def stat(value, main=False):
        if not isinstance(value, dict) or set(value) != {'type', 'value'}:
            raise storage.SnapshotError('A stat is invalid.')
        type_id = value['type']
        text = value['value']
        if (
            type(type_id) is not int
            or type_id not in definitions
            or not isinstance(text, str)
            or not re.fullmatch(r'[0-9]{1,7}(?:\.[0-9]{1,3})?', text)
        ):
            raise storage.SnapshotError('Stat values must be positive numbers with at most three decimal places.')
        number = float(text)
        if number <= 0:
            raise storage.SnapshotError('Stat values must be greater than zero.')
        name, percent = definitions[type_id]
        result = dict(type=type_id, name=name, value=f'{number:g}' + ('%' if percent else ''))
        if main:
            if type_id not in android_scan.SLOT_MAINS[original['position']]:
                raise storage.SnapshotError('That main stat is not available for this slot.')
            expected = android_scan._main_expected(rarity, type_id, level)
            displayed = (
                {math.floor(expected * 10 + 1e-6) / 10, round(expected, 1)}
                if percent and expected is not None
                else {math.floor(expected + 1e-6)}
                if expected is not None
                else set()
            )
            if not any(abs(number - value) < 1e-6 for value in displayed):
                raise storage.SnapshotError('The main-stat value does not match the selected level.')
        else:
            unit = android_scan.SUBSTAT_UNITS[rarity].get(type_id)
            rolls = round(number / unit) if unit else 0
            if not unit or not 1 <= rolls <= 6 or abs(number - unit * rolls) > 1e-6:
                raise storage.SnapshotError(f'{name} is not a possible substat value for this rank.')
            # Derived counts, not OCR-observed upgrade indicators.
            result['rolls'] = rolls
        return result

    main = stat(changes['main'], main=True)
    if not isinstance(changes['substats'], list) or not 1 <= len(changes['substats']) <= 4:
        raise storage.SnapshotError('Provide one to four substats.')
    subs = [stat(item) for item in changes['substats']]
    if len({s['type'] for s in subs}) != len(subs) or any(s['type'] == main['type'] for s in subs):
        raise storage.SnapshotError('Substats must be distinct and different from the main stat.')
    milestones = level // 3
    starts = {'S': (3, 4), 'A': (2, 3), 'B': (1, 2)}[rarity]
    total = sum(s['rolls'] for s in subs)
    if not any(
        total == initial + milestones
        and len(subs) == min(4, initial + milestones)
        and all(s['rolls'] <= 1 + max(0, milestones - (4 - initial)) for s in subs)
        for initial in starts
    ):
        raise storage.SnapshotError(
            'The number of substats and total rolls do not match this level. Update the substats after changing the level.'
        )
    disc = deepcopy(original)
    disc.update(level=level, main_properties=[main], properties=subs)
    disc.pop('recommendedRolls', None)
    disc.pop('recommendedUpgrades', None)
    return storage._inventory_disc(disc, minimum_stats=1)


def validate_edits(value):
    if (
        not isinstance(value, dict)
        or value.get('version') != 1
        or not isinstance(value.get('items'), list)
        or len(value['items']) > 5000
    ):
        raise storage.SnapshotError('Invalid local disc corrections.')
    if not storage._timestamp(value.get('updatedAt')):
        raise storage.SnapshotError('Invalid disc correction timestamp.')
    items, keys = [], set()
    for item in value['items']:
        key = item.get('key') if isinstance(item, dict) else None
        if (
            not isinstance(key, str)
            or not re.fullmatch(r'(?:physical:[a-f0-9]{32}|[1-9][0-9]{0,8}:[1-6])', key)
            or key in keys
        ):
            raise storage.SnapshotError('Invalid disc correction identity.')
        keys.add(key)
        original = storage._inventory_disc(item['original'], minimum_stats=1)
        replacement = item['replacement']
        if replacement is not None:
            replacement = replacement_disc(
                original,
                {
                    'level': replacement['level'],
                    'main': {
                        k: (v.rstrip('%') if k == 'value' else v)
                        for k, v in replacement['main_properties'][0].items()
                        if k in ('type', 'value')
                    },
                    'substats': [
                        {k: (v.rstrip('%') if k == 'value' else v) for k, v in s.items() if k in ('type', 'value')}
                        for s in replacement['properties']
                    ],
                },
            )
        items.append(dict(key=key, original=original, replacement=replacement))
    return dict(version=1, updatedAt=value['updatedAt'], items=items)


def mutate(body):
    if not isinstance(body, dict) or body.get('action') not in ('edit', 'delete', 'reset'):
        raise storage.SnapshotError('Choose edit, delete or restore.')
    current = storage.export_snapshot()
    if body.get('expectedHash') != current['hash']:
        raise storage.ConflictError(
            'Inventory or preferences changed. Close this editor, reload the inventory, and try again.'
        )
    source = json.loads(current['payload'])
    key = body.get('key')
    originals = original_discs(source)
    if not isinstance(key, str) or key not in originals:
        raise storage.ConflictError('This disc is no longer available. Reload the inventory.')
    edits = active_edits(source)
    existing = edits.get(key)
    effective = existing['replacement'] if existing else originals[key]
    expected = body.get('expectedDisc')
    if (effective is None) != (expected is None) or (
        effective is not None and storage.disc_fingerprint(effective) != storage.disc_fingerprint(expected)
    ):
        raise storage.ConflictError('This disc changed since it was displayed. Reload the inventory.')
    if body['action'] == 'reset':
        edits.pop(key, None)
    else:
        if effective is None:
            raise storage.SnapshotError('Restore this disc before editing it.')
        replacement = replacement_disc(originals[key], body.get('changes')) if body['action'] == 'edit' else None
        edits[key] = dict(
            key=key, original=storage._inventory_disc(originals[key], minimum_stats=1), replacement=replacement
        )
    source['discEdits'] = dict(version=1, updatedAt=datetime.now(timezone.utc).isoformat(), items=list(edits.values()))
    validated = storage.validate_snapshot(source, current['uid'])
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
    latest = storage.ROOT / 'data/latest.json'
    storage.write_snapshot(storage.ROOT / f'data/imports/before-disc-edit-{stamp}.json', latest.read_bytes())
    storage.write_snapshot(latest, json.dumps(validated, ensure_ascii=False, indent=2) + '\n')
    return {'saved': True}
