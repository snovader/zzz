"""Validated, credential-free snapshots for local restoration and Drive backups."""

from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import uuid

from dotenv import dotenv_values
from genshin.models.zzz import ZZZFullAgent, ZZZBaseBangboo, ZZZPartialAgent

try:
    from scripts.import_builds import configured_uid, write_snapshot
    from scripts.optimizer_settings import validate_settings
except ModuleNotFoundError:
    from import_builds import configured_uid, write_snapshot
    from optimizer_settings import validate_settings

ROOT = Path(__file__).resolve().parents[1]
MAX_BYTES = 20 * 1024 * 1024
RAW_KEYS = {
    'id',
    'level',
    'name_mi18n',
    'full_name_mi18n',
    'element_type',
    'camp_name_mi18n',
    'avatar_profession',
    'rarity',
    'group_icon_path',
    'hollow_icon_path',
    'equip',
    'weapon',
    'properties',
    'skills',
    'rank',
    'ranks',
    'role_vertical_painting_url',
    'equip_plan_info',
    'us_full_name',
    'vertical_painting_color',
    'sub_element_type',
    'skin_list',
    'role_square_url',
    'awaken_state',
    'skill_awaken',
}


class SnapshotError(ValueError):
    """A request or archive that cannot be accepted. Messages are safe to show."""


class ConflictError(SnapshotError):
    """Local data changed after the page read it, or is not in a changeable state."""


class LocalDataError(ConflictError):
    """data/latest.json is unreadable, for another UID or no longer supported."""


class ConfigError(SnapshotError):
    """.env lacks a setting the API needs."""


LOCAL_DATA_INVALID = (
    'Your local builds file could not be read or is no longer supported. '
    'Refresh builds or load a saved version; the current file is backed up first.'
)


STAT_TYPES = {
    11103,
    11102,
    12103,
    12102,
    13103,
    13102,
    12202,
    20103,
    21103,
    31402,
    31203,
    23103,
    30502,
    23203,
    31503,
    31603,
    31703,
    31803,
    31903,
    32303,
}


def _timestamp(value):
    return isinstance(value, str) and datetime.fromisoformat(value).tzinfo is not None


def _inventory_stat(value):
    if not isinstance(value, dict):
        raise SnapshotError('The scanned inventory contains an invalid stat.')
    result = {key: value[key] for key in ('name', 'type', 'value')}
    if (
        not isinstance(result['name'], str)
        or not result['name']
        or type(result['type']) is not int
        or result['type'] not in STAT_TYPES
        or not isinstance(result['value'], str)
        or not re.fullmatch(r'[0-9]+(?:\.[0-9]+)?%?', result['value'])
    ):
        raise SnapshotError('The scanned inventory contains an invalid stat.')
    if 'rolls' in value:
        if type(value['rolls']) is not int or not 1 <= value['rolls'] <= 6:
            raise SnapshotError('The scanned inventory contains an invalid roll count.')
        result['rolls'] = value['rolls']
    if 'upgrades' in value:
        if type(value['upgrades']) is not int or not 0 <= value['upgrades'] <= 5:
            raise SnapshotError('The scanned inventory contains an invalid upgrade count.')
        if 'rolls' not in result or result['rolls'] != value['upgrades'] + 1:
            raise SnapshotError('The scanned inventory contains inconsistent roll counts.')
        result['upgrades'] = value['upgrades']
    return result


def _inventory_disc(value, minimum_stats=3):
    if not isinstance(value, dict):
        raise SnapshotError('The scanned inventory contains an invalid Drive Disc.')
    try:
        result = {key: value[key] for key in ('id', 'position', 'level', 'name', 'icon', 'rarity')}
        effect = value['set_effect']
        result['main_properties'] = [_inventory_stat(item) for item in value['main_properties']]
        result['properties'] = [_inventory_stat(item) for item in value['properties']]
        result['set_effect'] = {
            key: effect[key] for key in ('id', 'name', 'two_piece_description', 'four_piece_description')
        }
    except (KeyError, TypeError):
        raise SnapshotError('The scanned inventory contains an invalid Drive Disc.') from None
    if (
        type(result['id']) is not int
        or type(result['position']) is not int
        or result['position'] not in range(1, 7)
        or type(result['level']) is not int
        or not 0 <= result['level'] <= 15
        or result['rarity'] not in ('B', 'A', 'S')
        or not isinstance(result['name'], str)
        or not result['name']
        or not isinstance(result['icon'], str)
        or len(result['main_properties']) != 1
        or not minimum_stats <= len(result['properties']) <= 4
        or len({item['type'] for item in result['properties']}) != len(result['properties'])
        or result['main_properties'][0]['type'] in {item['type'] for item in result['properties']}
        or type(result['set_effect']['id']) is not int
        or any(
            not isinstance(result['set_effect'][key], str)
            for key in ('name', 'two_piece_description', 'four_piece_description')
        )
    ):
        raise SnapshotError('The scanned inventory contains an invalid Drive Disc.')
    return result


def disc_fingerprint(disc):
    """Observable identity: set name, slot, rarity, level and stat type/value pairs.

    The only Python definition of which discs count as the same. `discFingerprint`
    in src/data.ts must treat the same fields as identity; the contract tests in
    tests/test_contract.py and tests/contract.test.mjs check both on shared fixtures.
    """
    return json.dumps(
        {
            'set': disc['set_effect']['name'],
            'slot': disc['position'],
            'rarity': disc['rarity'],
            'level': disc['level'],
            'main': sorted((stat['type'], stat['value']) for stat in disc['main_properties']),
            'sub': sorted((stat['type'], stat['value']) for stat in disc['properties']),
        },
        sort_keys=True,
        separators=(',', ':'),
    )


def validate_disc_inventory(value, agents):
    """Validate the optional schema-v1 extension while preserving old archives."""
    if not isinstance(value, dict) or value.get('version') != 1 or not isinstance(value.get('items'), list):
        raise SnapshotError('The scanned Drive Disc inventory has an unsupported format.')
    if len(value['items']) > 5000:
        raise SnapshotError('The scanned Drive Disc inventory is too large.')
    result = {'version': 1, 'items': []}
    agent_ids = {entry['build']['id'] for entry in agents}
    equipped_discs = {
        (entry['build']['id'], disc['position']): disc for entry in agents for disc in entry['build']['discs']
    }
    physical_ids = set()
    equipped_slots = set()
    for item in value['items']:
        try:
            physical_id = item['physicalId']
            first_seen, last_seen = item['firstSeenAt'], item['lastSeenAt']
            source = item['source']
        except (KeyError, TypeError):
            raise SnapshotError('The scanned Drive Disc inventory is invalid.') from None
        if (
            not isinstance(physical_id, str)
            or not re.fullmatch(r'[a-f0-9]{32}', physical_id)
            or physical_id in physical_ids
            or not _timestamp(first_seen)
            or not _timestamp(last_seen)
        ):
            raise SnapshotError('The scanned Drive Disc inventory has invalid physical identity.')
        physical_ids.add(physical_id)
        if (
            not isinstance(source, dict)
            or source.get('kind') != 'android-ocr'
            or not re.fullmatch(r'[a-f0-9]{32}', str(source.get('scanId', '')))
            or not re.fullmatch(r'[a-f0-9]{16}', str(source.get('captureId', '')))
            or type(source.get('confidence')) not in (int, float)
            or not 0 <= source['confidence'] <= 1
            or type(source.get('observedRolls')) is not bool
        ):
            raise SnapshotError('The scanned Drive Disc inventory has invalid source metadata.')
        equipped = item.get('equipped')
        if equipped is not None:
            if (
                not isinstance(equipped, dict)
                or type(equipped.get('agentId')) is not int
                or equipped['agentId'] not in agent_ids
                or type(equipped.get('slot')) is not int
                or equipped['slot'] not in range(1, 7)
                or equipped.get('match') not in ('exact-stats', 'reviewed')
            ):
                raise SnapshotError('The scanned Drive Disc inventory has an invalid equipped match.')
            equipped = {key: equipped[key] for key in ('agentId', 'slot', 'match')}
            equipped_key = (equipped['agentId'], equipped['slot'])
            if equipped_key in equipped_slots:
                raise SnapshotError('The scanned Drive Disc inventory matches one equipped slot more than once.')
            equipped_slots.add(equipped_key)
        needs_review = item.get('needsReview')
        if needs_review is not None:
            if (
                equipped is not None
                or not isinstance(needs_review, dict)
                or needs_review.get('reason') != 'equipped-observation-changed'
                or type(needs_review.get('previousAgentId')) is not int
                or needs_review['previousAgentId'] not in agent_ids
                or type(needs_review.get('previousSlot')) is not int
                or needs_review['previousSlot'] not in range(1, 7)
            ):
                raise SnapshotError('The scanned Drive Disc has invalid reconciliation metadata.')
            needs_review = {key: needs_review[key] for key in ('reason', 'previousAgentId', 'previousSlot')}
        validated_disc = _inventory_disc(item['disc'])
        if equipped is not None:
            observed = equipped_discs.get((equipped['agentId'], equipped['slot']))
            if observed is None or disc_fingerprint(validated_disc) != disc_fingerprint(observed):
                raise SnapshotError('The scanned Drive Disc does not match its equipped observation.')
        validated_item = {
            'physicalId': physical_id,
            'firstSeenAt': first_seen,
            'lastSeenAt': last_seen,
            'disc': validated_disc,
            'equipped': equipped,
            'lockState': item.get('lockState') if type(item.get('lockState')) is bool else None,
            'source': {key: source[key] for key in ('kind', 'scanId', 'captureId', 'confidence', 'observedRolls')},
        }
        if needs_review is not None:
            validated_item['needsReview'] = needs_review
        result['items'].append(validated_item)
    if 'updatedAt' in value:
        if not _timestamp(value['updatedAt']):
            raise SnapshotError('The scanned Drive Disc inventory has an invalid timestamp.')
        result['updatedAt'] = value['updatedAt']
    if 'lastScan' in value:
        scan = value['lastScan']
        required = (
            'scanId',
            'acceptedAt',
            'mode',
            'requestedScope',
            'filters',
            'coverage',
            'coverageVerified',
            'acceptedItems',
        )
        if not isinstance(scan, dict) or any(key not in scan for key in required):
            raise SnapshotError('The scanned Drive Disc inventory has invalid scan metadata.')
        if (
            not re.fullmatch(r'[a-f0-9]{32}', str(scan['scanId']))
            or not _timestamp(scan['acceptedAt'])
            or scan['mode'] not in ('manual-selection', 'automatic-2340x1080')
            or scan['requestedScope'] not in ('all', 'filtered')
            or not isinstance(scan['filters'], str)
            or len(scan['filters']) > 500
            or scan['coverage'] not in ('partial', 'complete')
            or type(scan['coverageVerified']) is not bool
            or (scan['coverage'] == 'complete') != scan['coverageVerified']
            or (scan['coverageVerified'] and scan['mode'] != 'automatic-2340x1080')
            or type(scan['acceptedItems']) is not int
            or scan['acceptedItems'] < 1
        ):
            raise SnapshotError('The scanned Drive Disc inventory has invalid scan metadata.')
        result['lastScan'] = {key: scan[key] for key in required}
    return result


def config():
    env = dotenv_values(ROOT / '.env', interpolate=False)
    client = env.get('GOOGLE_CLIENT_ID') or ''
    if client and not re.fullmatch(r'[a-zA-Z0-9.-]+\.apps\.googleusercontent\.com', client):
        client = ''
    uid = configured_uid(env)
    if uid is None:
        raise ConfigError('Set ZZZ_UID in .env to your numeric ZZZ UID.')
    return {'googleClientId': client, 'uid': uid}


def reject_credentials(value):
    if isinstance(value, dict):
        for key, item in value.items():
            if re.search(r'cookie|token|secret|password|authorization', key, re.I):
                raise SnapshotError('The snapshot contains an unexpected credential field.')
            reject_credentials(item)
    elif isinstance(value, list):
        for item in value:
            reject_credentials(item)


def validate_snapshot(source, uid):
    """Rebuild a known schema; unknown top-level fields never reach Drive."""
    try:
        if source['schemaVersion'] != 1 or str(source['uid']) != str(uid) or source['complete'] is not True:
            raise SnapshotError('Choose a complete version for this ZZZ UID using a supported format.')
        if source.get('source') != 'hoyolab' or source.get('scope') != 'currently-equipped':
            raise SnapshotError('This is not an equipped-build snapshot.')
        for key in ('startedAt', 'completedAt'):
            if datetime.fromisoformat(source[key]).tzinfo is None:
                raise SnapshotError('The snapshot has an invalid import timestamp.')
        if not isinstance(source['agents'], list) or len(source['agents']) > 500:
            raise SnapshotError('The snapshot has an invalid Agent list.')
        entries, ids = [], set()
        for entry in source['agents']:
            raw = {k: v for k, v in entry['raw'].items() if k in RAW_KEYS}
            reject_credentials(raw)
            # Kept for display only, so the parsed build model never checks it.
            if raw.get('equip_plan_info') is not None and not isinstance(raw['equip_plan_info'], dict):
                raise SnapshotError('The snapshot has invalid HoYoLAB recommendation data.')
            build = ZZZFullAgent.model_validate(raw)
            if build.model_dump(mode='json') != entry['build']:
                raise SnapshotError('The original response does not match its parsed build.')
            positions = [disc.position for disc in build.discs]
            if build.id in ids or len(positions) != len(set(positions)) or any(p not in range(1, 7) for p in positions):
                raise SnapshotError('The snapshot has duplicate Agents or invalid disc slots.')
            ids.add(build.id)
            result = {'observedAt': entry['observedAt'], 'build': build.model_dump(mode='json')}
            result['raw'] = raw
            entries.append(result)
        roster = [ZZZPartialAgent.model_validate(a, by_name=True).model_dump(mode='json') for a in source['roster']]
        if len(roster) != len(ids) or {a['id'] for a in roster} != ids:
            raise SnapshotError('The snapshot does not contain its complete owned roster.')
        bangboos = [ZZZBaseBangboo.model_validate(b, by_name=True).model_dump(mode='json') for b in source['bangboos']]
        if len({b['id'] for b in bangboos}) != len(bangboos):
            raise SnapshotError('The snapshot contains duplicate Bangboos.')
        disc_ids = [d['id'] for entry in entries for d in entry['build']['discs']]
        account = source['account']
        if (
            not isinstance(account, dict)
            or type(account.get('uid')) not in (int, str)
            or not isinstance(account.get('nickname'), str)
            or len(account['nickname']) > 100
            or type(account.get('level')) is not int
            or not 0 <= account['level'] <= 1000
            or not isinstance(account.get('server'), str)
            or len(account['server']) > 100
        ):
            raise SnapshotError('The saved account details are invalid.')
        if str(account['uid']) != str(uid):
            raise SnapshotError('The saved account does not match your ZZZ UID.')
        inventory = validate_disc_inventory(source['discInventory'], entries) if 'discInventory' in source else None
        inventory_count = len(inventory['items']) if inventory else 0
        active_inventory = [item for item in (inventory or {}).get('items', []) if 'needsReview' not in item]
        matched = {
            (item['equipped']['agentId'], item['equipped']['slot']) for item in active_inventory if item['equipped']
        }
        available_discs = len(active_inventory) + sum(
            (entry['build']['id'], disc['position']) not in matched
            for entry in entries
            for disc in entry['build']['discs']
        )
        result = {
            'schemaVersion': 1,
            'source': 'hoyolab',
            'uid': str(uid),
            'startedAt': source['startedAt'],
            'completedAt': source['completedAt'],
            'scope': 'currently-equipped',
            'equipmentIdentity': 'snapshot-agent-slot; source IDs are not assumed unique',
            'complete': True,
            'failures': [],
            'agents': entries,
            'roster': roster,
            'bangboos': bangboos,
            'account': {k: account[k] for k in ('uid', 'nickname', 'level', 'server')},
            'summary': {
                'agents': len(entries),
                'discs': available_discs,
                'equippedDiscs': len(disc_ids),
                'scannedDiscs': inventory_count,
                'wEngines': sum(e['build']['w_engine'] is not None for e in entries),
                'bangboos': len(bangboos),
                'repeatedDiscSourceIds': sum(disc_ids.count(i) > 1 for i in set(disc_ids)),
            },
        }
        if inventory:
            result['discInventory'] = inventory
        if 'discEdits' in source:
            try:
                from scripts.disc_edits import validate_edits, available_count, active_edits
            except ModuleNotFoundError:
                from disc_edits import validate_edits, available_count, active_edits
            result['discEdits'] = validate_edits(source['discEdits'])
            # Superseded corrections must not reactivate if a later import
            # happens to reproduce an old fingerprint in the same slot.
            result['discEdits']['items'] = list(active_edits(result).values())
            result['summary']['discs'] = available_count(result)
        if 'optimizer' in source:
            result['optimizer'] = validate_settings(source['optimizer'])
        reject_credentials(result)
        return result
    except SnapshotError:
        raise
    except Exception:
        raise SnapshotError('This saved version has invalid or unsupported build data.') from None


def export_snapshot():
    uid = config()['uid']
    try:
        source = validate_snapshot(json.loads((ROOT / 'data/latest.json').read_bytes()), uid)
    except ValueError:  # Includes SnapshotError and undecodable or truncated files.
        raise LocalDataError(LOCAL_DATA_INVALID) from None
    payload = json.dumps(source, sort_keys=True, separators=(',', ':'), ensure_ascii=False)
    return {
        'payload': payload,
        'hash': hashlib.sha256(payload.encode()).hexdigest(),
        'uid': uid,
        'importedAt': source['completedAt'],
        'summary': source['summary'],
    }


def restore_snapshot(payload, expected_hash):
    """Replace local builds with a saved version.

    expected_hash is the hash of the local export the page saw, or None when the
    page found no usable local file: missing, unreadable or no longer valid.
    """
    if not isinstance(payload, str) or len(payload.encode()) > MAX_BYTES:
        raise SnapshotError('The saved version is too large or invalid.')
    try:
        source = json.loads(payload)
    except ValueError:
        raise SnapshotError('The saved version is too large or invalid.') from None
    source = validate_snapshot(source, config()['uid'])
    latest = ROOT / 'data/latest.json'
    try:
        current_hash = export_snapshot()['hash']
    except (FileNotFoundError, LocalDataError):
        current_hash = None
    if expected_hash != current_hash:
        raise ConflictError('Local builds changed while loading. Check the latest local import and try again.')
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
    if latest.exists():
        write_snapshot(ROOT / f'data/imports/before-drive-load-{stamp}.json', latest.read_bytes())
    encoded = json.dumps(source, ensure_ascii=False, indent=2) + '\n'
    write_snapshot(ROOT / f'data/imports/drive-load-{stamp}-{uuid.uuid4().hex[:8]}.json', encoded)
    write_snapshot(latest, encoded)


def save_optimizer(settings, expected_hash):
    current = export_snapshot()
    if current['hash'] != expected_hash:
        raise ConflictError('Builds or preferences changed. Reload before saving preferences.')
    source = json.loads(current['payload'])
    try:
        source['optimizer'] = validate_settings(settings)
    except ValueError as error:  # validate_settings raises one fixed message.
        raise SnapshotError(str(error)) from None
    write_snapshot(ROOT / 'data/latest.json', json.dumps(source, ensure_ascii=False, indent=2) + '\n')
