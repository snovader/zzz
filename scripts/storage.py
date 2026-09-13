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
    from scripts.import_builds import write_snapshot
    from scripts.optimizer_settings import validate_settings
except ModuleNotFoundError:
    from import_builds import write_snapshot
    from optimizer_settings import validate_settings

ROOT = Path(__file__).resolve().parents[1]
MAX_BYTES = 20 * 1024 * 1024
RAW_KEYS = {'id', 'level', 'name_mi18n', 'full_name_mi18n', 'element_type', 'camp_name_mi18n', 'avatar_profession', 'rarity', 'group_icon_path', 'hollow_icon_path', 'equip', 'weapon', 'properties', 'skills', 'rank', 'ranks', 'role_vertical_painting_url', 'equip_plan_info', 'us_full_name', 'vertical_painting_color', 'sub_element_type', 'skin_list', 'role_square_url', 'awaken_state', 'skill_awaken'}


class SnapshotError(ValueError):
    pass


def config():
    env = dotenv_values(ROOT / '.env', interpolate=False)
    client = env.get('GOOGLE_CLIENT_ID') or ''
    if client and not re.fullmatch(r'[a-zA-Z0-9.-]+\.apps\.googleusercontent\.com', client):
        client = ''
    return {'googleClientId': client, 'uid': env.get('ZZZ_UID') or '1506673790'}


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
        if str(account['uid']) != str(uid):
            raise SnapshotError('The saved account does not match your ZZZ UID.')
        result = {
            'schemaVersion': 1, 'source': 'hoyolab', 'uid': str(uid),
            'startedAt': source['startedAt'], 'completedAt': source['completedAt'],
            'scope': 'currently-equipped', 'equipmentIdentity': 'snapshot-agent-slot; source IDs are not assumed unique',
            'complete': True, 'failures': [], 'agents': entries, 'roster': roster, 'bangboos': bangboos,
            'account': {k: account[k] for k in ('uid', 'nickname', 'level', 'server')},
            'summary': {'agents': len(entries), 'discs': len(disc_ids), 'wEngines': sum(e['build']['w_engine'] is not None for e in entries), 'bangboos': len(bangboos), 'repeatedDiscSourceIds': sum(disc_ids.count(i) > 1 for i in set(disc_ids))},
        }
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
    source = validate_snapshot(json.loads((ROOT / 'data/latest.json').read_text()), uid)
    payload = json.dumps(source, sort_keys=True, separators=(',', ':'), ensure_ascii=False)
    return {'payload': payload, 'hash': hashlib.sha256(payload.encode()).hexdigest(), 'uid': uid, 'importedAt': source['completedAt'], 'summary': source['summary']}


def restore_snapshot(payload, expected_hash):
    if not isinstance(payload, str) or len(payload.encode()) > MAX_BYTES:
        raise SnapshotError('The saved version is too large or invalid.')
    source = validate_snapshot(json.loads(payload), config()['uid'])
    latest = ROOT / 'data/latest.json'
    current_hash = export_snapshot()['hash'] if latest.exists() else None
    if expected_hash != current_hash:
        raise SnapshotError('Local builds changed while loading. Check the latest local import and try again.')
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
    if latest.exists():
        write_snapshot(ROOT / f'data/imports/before-drive-load-{stamp}.json', latest.read_text())
    encoded = json.dumps(source, ensure_ascii=False, indent=2) + '\n'
    write_snapshot(ROOT / f'data/imports/drive-load-{stamp}-{uuid.uuid4().hex[:8]}.json', encoded)
    write_snapshot(latest, encoded)


def save_optimizer(settings, expected_hash):
    current = export_snapshot()
    if current['hash'] != expected_hash:
        raise SnapshotError('Builds or preferences changed. Reload before saving preferences.')
    source = json.loads(current['payload'])
    source['optimizer'] = validate_settings(settings)
    write_snapshot(ROOT / 'data/latest.json', json.dumps(source, ensure_ascii=False, indent=2) + '\n')
