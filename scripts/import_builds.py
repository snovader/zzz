"""Import equipped ZZZ builds locally without logging authentication material."""

import asyncio
from collections import Counter
import copy
from datetime import datetime, timezone
import json
import logging
import os
from pathlib import Path
from http.cookies import SimpleCookie
import re
import sys
import tempfile

from dotenv import dotenv_values
import genshin
from genshin.models.zzz import ZZZFullAgent

try:
    import fcntl
except ImportError:  # Windows has no fcntl; os.fsync is the best available there.
    fcntl = None

ROOT = Path(__file__).resolve().parents[1]

# Exit codes interpreted by scripts/server.py. 1 means HoYoLAB rejected the
# session or the import failed before anything was saved.
EXIT_PARTIAL = 2
EXIT_LOCAL_DATA_SET_ASIDE = 3
EXIT_CONFIG = 4


def configured_uid(config) -> str | None:
    """The ZZZ UID from .env, or None when it is missing or not a plain number."""
    uid = (config.get('ZZZ_UID') or '').strip()
    return uid if re.fullmatch(r'[1-9][0-9]{0,19}', uid) else None


def _flush_to_disk(fd: int) -> None:
    # On macOS fsync() can leave data in the drive's cache; F_FULLFSYNC flushes it.
    if hasattr(fcntl, 'F_FULLFSYNC'):
        try:
            fcntl.fcntl(fd, fcntl.F_FULLFSYNC)
            return
        except OSError:
            pass  # Unsupported by this file system; fall back to fsync.
    os.fsync(fd)


def write_snapshot(path: Path, payload: str | bytes) -> None:
    """Replace atomically and durably, keeping local account snapshots owner-readable only."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(dir=path.parent, prefix='.import-')
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(payload.encode() if isinstance(payload, str) else payload)
            stream.flush()
            _flush_to_disk(stream.fileno())
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)
    if os.name == 'posix':
        # Persist the rename too, or a crash can bring back the old entry.
        directory = os.open(path.parent, os.O_RDONLY)
        try:
            _flush_to_disk(directory)
        finally:
            os.close(directory)


def refresh_disc_inventory(inventory: dict, agents: list[dict]) -> dict:
    """Carry reviewed identities across an import without guessing between copies."""
    try:
        from scripts.android_reconcile import disc_fingerprint
    except ModuleNotFoundError:
        from android_reconcile import disc_fingerprint
    observed = {(entry['build']['id'], disc['position']): disc for entry in agents for disc in entry['build']['discs']}
    for item in inventory['items']:
        prior = item.get('equipped')
        if prior is None:
            continue
        current = observed.get((prior['agentId'], prior['slot']))
        if current is not None and disc_fingerprint(current) == disc_fingerprint(item['disc']):
            item['equipped'] = {**prior, 'match': 'exact-stats'}
            item.pop('needsReview', None)
            continue
        item['equipped'] = None
        item['needsReview'] = {
            'reason': 'equipped-observation-changed',
            'previousAgentId': prior['agentId'],
            'previousSlot': prior['slot'],
        }
    # A withheld record returns to its previous slot only when that slot shows
    # its exact stats again and no other unlinked record (withheld or in storage)
    # could be the disc now worn there.
    linked = {(i['equipped']['agentId'], i['equipped']['slot']) for i in inventory['items'] if i.get('equipped')}
    unlinked = Counter(disc_fingerprint(i['disc']) for i in inventory['items'] if not i.get('equipped'))
    for item in inventory['items']:
        review = item.get('needsReview')
        if review is None:
            continue
        slot = (review['previousAgentId'], review['previousSlot'])
        current = observed.get(slot)
        fingerprint = disc_fingerprint(item['disc'])
        if (
            slot not in linked
            and current is not None
            and disc_fingerprint(current) == fingerprint
            and unlinked[fingerprint] == 1
        ):
            item['equipped'] = {'agentId': slot[0], 'slot': slot[1], 'match': 'exact-stats'}
            item.pop('needsReview')
    return inventory


def preserve_local_data(snapshot: dict, previous: dict, uid: int) -> None:
    try:
        from scripts.storage import validate_snapshot
    except ModuleNotFoundError:
        from storage import validate_snapshot
    previous = validate_snapshot(previous, uid)
    if 'optimizer' in previous:
        snapshot['optimizer'] = previous['optimizer']
    if 'discEdits' in previous:
        snapshot['discEdits'] = previous['discEdits']
    if 'discInventory' not in previous:
        if 'discEdits' in snapshot:
            snapshot['summary'] = validate_snapshot(snapshot, uid)['summary']
        return
    inventory = refresh_disc_inventory(previous['discInventory'], snapshot['agents'])
    snapshot['discInventory'] = inventory
    active = [item for item in inventory['items'] if 'needsReview' not in item]
    matched = sum(item['equipped'] is not None for item in active)
    snapshot['summary']['equippedDiscs'] = snapshot['summary']['discs']
    snapshot['summary']['scannedDiscs'] = len(inventory['items'])
    snapshot['summary']['discs'] += len(active) - matched
    if 'discEdits' in snapshot:
        snapshot['summary'] = validate_snapshot(snapshot, uid)['summary']


def merge_previous_local_data(snapshot: dict, latest_path: Path, uid: int, stamp: str) -> Path | None:
    """Carry preferences, corrections and scans forward from the previous latest.json.

    A previous file that is unreadable, for another UID or no longer valid is
    backed up and left out rather than failing the import. Returns that backup.
    """
    try:
        from scripts.storage import SnapshotError
    except ModuleNotFoundError:
        from storage import SnapshotError
    try:
        previous_bytes = latest_path.read_bytes()
    except FileNotFoundError:
        return None
    merged = copy.deepcopy(snapshot)
    try:
        previous = json.loads(previous_bytes)
        if not isinstance(previous, dict):
            raise SnapshotError('The previous snapshot is not an object.')
        preserve_local_data(merged, previous, uid)
    except (SnapshotError, ValueError):
        backup = ROOT / 'data' / 'imports' / f'unusable-before-import-{stamp}.json'
        write_snapshot(backup, previous_bytes)
        return backup
    snapshot.clear()
    snapshot.update(merged)
    return None


async def import_builds() -> int:
    config = dotenv_values(ROOT / '.env', interpolate=False)
    cookie_header = config.get('HOYOLAB_COOKIES', '')
    if not cookie_header:
        print('HOYOLAB_COOKIES is empty in .env.', file=sys.stderr)
        return EXIT_CONFIG
    uid_text = configured_uid(config)
    if uid_text is None:
        print('ZZZ_UID is missing or invalid in .env. Set it to your numeric ZZZ UID.', file=sys.stderr)
        return EXIT_CONFIG
    uid = int(uid_text)
    started = datetime.now(timezone.utc)
    snapshot = {
        'schemaVersion': 1,
        'source': 'hoyolab',
        'uid': str(uid),
        'startedAt': started.isoformat(),
        'scope': 'currently-equipped',
        'equipmentIdentity': 'snapshot-agent-slot; source IDs are not assumed unique',
        'agents': [],
        'bangboos': [],
        'failures': [],
    }

    client = genshin.Client(cookies=cookie_header, lang='en-us')
    # Authenticate and verify ownership before requesting any detailed builds.
    accounts = await asyncio.wait_for(client.get_game_accounts(), timeout=30)
    account = next((a for a in accounts if a.uid == uid and a.game == genshin.Game.ZZZ), None)
    if account is None:
        print('The authenticated HoYoLAB account does not list the configured ZZZ UID.', file=sys.stderr)
        return 1
    snapshot['account'] = account.model_dump(mode='json')
    roster = await asyncio.wait_for(client.get_zzz_agents(uid=uid), timeout=30)
    snapshot['roster'] = [agent.model_dump(mode='json') for agent in roster]
    print(f'Connected to ZZZ UID {uid}. Found {len(roster)} owned Agents.', flush=True)

    for index, agent in enumerate(roster, 1):
        try:
            # Keep original game fields for schema inspection. The public model
            # drops fields that may matter for future equipment identity work.
            response = await asyncio.wait_for(
                client._request_zzz_record('avatar/info', uid, payload={'id_list[]': agent.id}),
                timeout=30,
            )
            raw = next(item for item in response['avatar_list'] if int(item['id']) == agent.id)
            build = ZZZFullAgent(**raw)
            positions = [disc.position for disc in build.discs]
            if len(positions) != len(set(positions)) or any(p not in range(1, 7) for p in positions):
                raise ValueError('Invalid equipped disc slots')
            snapshot['agents'].append(
                {
                    'observedAt': datetime.now(timezone.utc).isoformat(),
                    'build': build.model_dump(mode='json'),
                    'raw': raw,
                }
            )
            print(f'Imported {index}/{len(roster)}: {build.name} ({len(build.discs)} discs)', flush=True)
        except (genshin.InvalidCookies, genshin.DataNotPublic):
            raise
        except Exception as error:
            snapshot['failures'].append({'agentId': agent.id, 'errorType': type(error).__name__})
            print(f'Agent {agent.id} failed ({type(error).__name__}); continuing.', flush=True)

    try:
        bangboos = await asyncio.wait_for(client.get_bangboos(uid=uid), timeout=30)
        snapshot['bangboos'] = [buddy.model_dump(mode='json') for buddy in bangboos]
    except (genshin.InvalidCookies, genshin.DataNotPublic):
        raise
    except Exception as error:
        snapshot['failures'].append({'component': 'bangboos', 'errorType': type(error).__name__})

    snapshot['completedAt'] = datetime.now(timezone.utc).isoformat()
    snapshot['complete'] = not snapshot['failures']
    builds = [entry['build'] for entry in snapshot['agents']]
    discs = [disc for build in builds for disc in build['discs']]
    source_ids = Counter(disc['id'] for disc in discs)
    snapshot['summary'] = {
        'agents': len(builds),
        'discs': len(discs),
        'wEngines': sum(build['w_engine'] is not None for build in builds),
        'bangboos': len(snapshot['bangboos']),
        'repeatedDiscSourceIds': sum(count > 1 for count in source_ids.values()),
    }
    stamp = started.strftime('%Y%m%dT%H%M%S%fZ')
    if snapshot['complete']:
        try:
            from scripts.storage import SnapshotError, validate_snapshot
        except ModuleNotFoundError:
            from storage import SnapshotError, validate_snapshot
        try:
            # A response the app cannot read must not replace the last good import.
            validate_snapshot(snapshot, uid)
        except SnapshotError as error:
            snapshot['failures'].append({'component': 'validation', 'errorType': type(error).__name__})
            snapshot['complete'] = False
            print('Imported data failed validation; data/latest.json was not replaced.', flush=True)
    # Preferences belong to the account. Individual locks remain scoped to the
    # old observation and are ignored by the UI after a new equipment import.
    set_aside = None
    if snapshot['complete']:
        set_aside = merge_previous_local_data(snapshot, ROOT / 'data' / 'latest.json', uid, stamp)
    payload = json.dumps(snapshot, indent=2, ensure_ascii=False) + '\n'
    cookies = SimpleCookie()
    cookies.load(cookie_header)
    for name, morsel in cookies.items():
        if 'token' in name.lower() and morsel.value and morsel.value in payload:
            raise ValueError('Credential detected in output; refusing to write')
    destination = ROOT / 'data' / 'imports' / f'{uid}-{stamp}.json'
    write_snapshot(destination, payload)
    if snapshot['complete']:
        write_snapshot(ROOT / 'data' / 'latest.json', payload)
    print(json.dumps(snapshot['summary']))
    print(f'Saved {"complete" if snapshot["complete"] else "partial"} snapshot: {destination}')
    if set_aside is not None:
        print(
            'The previous data/latest.json was unreadable, for another UID or no longer supported. '
            f'It was backed up to {set_aside}; its preferences, disc corrections and scanned '
            'inventory were not carried over.',
            file=sys.stderr,
        )
        return EXIT_LOCAL_DATA_SET_ASIDE
    return 0 if snapshot['complete'] else EXIT_PARTIAL


if __name__ == '__main__':
    logging.disable(logging.CRITICAL)
    try:
        sys.exit(asyncio.run(import_builds()))
    except genshin.InvalidCookies:
        print('HoYoLAB rejected the session cookies. Refresh HOYOLAB_COOKIES in .env.', file=sys.stderr)
        sys.exit(1)
    except genshin.DataNotPublic:
        print('HoYoLAB denied Battle Chronicle access. Check visibility/account settings on HoYoLAB.', file=sys.stderr)
        sys.exit(1)
    except Exception as error:
        # Never print arbitrary exception messages or tracebacks containing requests.
        print(f'Import failed ({type(error).__name__}); existing snapshots were preserved.', file=sys.stderr)
        sys.exit(1)
