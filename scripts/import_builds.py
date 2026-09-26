"""Import equipped ZZZ builds locally without logging authentication material."""

import asyncio
from collections import Counter
from datetime import datetime, timezone
import json
import logging
import os
from pathlib import Path
from http.cookies import SimpleCookie
import sys
import tempfile

from dotenv import dotenv_values
import genshin
from genshin.models.zzz import ZZZFullAgent

ROOT = Path(__file__).resolve().parents[1]


def write_snapshot(path: Path, payload: str) -> None:
    """Replace atomically, keeping local account snapshots owner-readable only."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(dir=path.parent, prefix=".import-")
    try:
        with os.fdopen(fd, "w") as stream:
            stream.write(payload)
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def refresh_disc_inventory(inventory: dict, agents: list[dict]) -> dict:
    """Carry reviewed identities across an import without guessing between copies."""
    try:
        from scripts.android_scan import disc_fingerprint
    except ModuleNotFoundError:
        from android_scan import disc_fingerprint
    observed = {
        (entry['build']['id'], disc['position']): disc
        for entry in agents for disc in entry['build']['discs']
    }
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


async def import_builds() -> int:
    config = dotenv_values(ROOT / ".env", interpolate=False)
    cookie_header = config.get("HOYOLAB_COOKIES", "")
    if not cookie_header:
        print("HOYOLAB_COOKIES is empty in .env.", file=sys.stderr)
        return 1
    uid = int(config.get("ZZZ_UID") or "1506673790")
    started = datetime.now(timezone.utc)
    snapshot = {
        "schemaVersion": 1,
        "source": "hoyolab",
        "uid": str(uid),
        "startedAt": started.isoformat(),
        "scope": "currently-equipped",
        "equipmentIdentity": "snapshot-agent-slot; source IDs are not assumed unique",
        "agents": [],
        "bangboos": [],
        "failures": [],
    }

    client = genshin.Client(cookies=cookie_header, lang="en-us")
    # Authenticate and verify ownership before requesting any detailed builds.
    accounts = await asyncio.wait_for(client.get_game_accounts(), timeout=30)
    account = next((a for a in accounts if a.uid == uid and a.game == genshin.Game.ZZZ), None)
    if account is None:
        print("The authenticated HoYoLAB account does not list the configured ZZZ UID.", file=sys.stderr)
        return 1
    snapshot["account"] = account.model_dump(mode="json")
    roster = await asyncio.wait_for(client.get_zzz_agents(uid=uid), timeout=30)
    snapshot["roster"] = [agent.model_dump(mode="json") for agent in roster]
    print(f"Connected to ZZZ UID {uid}. Found {len(roster)} owned Agents.", flush=True)

    for index, agent in enumerate(roster, 1):
        try:
            # Keep original game fields for schema inspection. The public model
            # drops fields that may matter for future equipment identity work.
            response = await asyncio.wait_for(
                client._request_zzz_record("avatar/info", uid, payload={"id_list[]": agent.id}),
                timeout=30,
            )
            raw = next(item for item in response["avatar_list"] if int(item["id"]) == agent.id)
            build = ZZZFullAgent(**raw)
            positions = [disc.position for disc in build.discs]
            if len(positions) != len(set(positions)) or any(p not in range(1, 7) for p in positions):
                raise ValueError("Invalid equipped disc slots")
            snapshot["agents"].append({
                "observedAt": datetime.now(timezone.utc).isoformat(),
                "build": build.model_dump(mode="json"),
                "raw": raw,
            })
            print(f"Imported {index}/{len(roster)}: {build.name} ({len(build.discs)} discs)", flush=True)
        except (genshin.InvalidCookies, genshin.DataNotPublic):
            raise
        except Exception as error:
            snapshot["failures"].append({"agentId": agent.id, "errorType": type(error).__name__})
            print(f"Agent {agent.id} failed ({type(error).__name__}); continuing.", flush=True)

    try:
        bangboos = await asyncio.wait_for(client.get_bangboos(uid=uid), timeout=30)
        snapshot["bangboos"] = [buddy.model_dump(mode="json") for buddy in bangboos]
    except Exception as error:
        snapshot["failures"].append({"component": "bangboos", "errorType": type(error).__name__})

    snapshot["completedAt"] = datetime.now(timezone.utc).isoformat()
    snapshot["complete"] = not snapshot["failures"]
    builds = [entry["build"] for entry in snapshot["agents"]]
    discs = [disc for build in builds for disc in build["discs"]]
    source_ids = Counter(disc["id"] for disc in discs)
    snapshot["summary"] = {
        "agents": len(builds),
        "discs": len(discs),
        "wEngines": sum(build["w_engine"] is not None for build in builds),
        "bangboos": len(snapshot["bangboos"]),
        "repeatedDiscSourceIds": sum(count > 1 for count in source_ids.values()),
    }
    # Preferences belong to the account. Individual locks remain scoped to the
    # old observation and are ignored by the UI after a new equipment import.
    latest_path = ROOT / 'data/latest.json'
    if snapshot['complete'] and latest_path.exists():
        previous = json.loads(latest_path.read_text())
        if str(previous.get('uid')) == str(uid):
            preserve_local_data(snapshot, previous, uid)
    payload = json.dumps(snapshot, indent=2, ensure_ascii=False) + "\n"
    cookies = SimpleCookie()
    cookies.load(cookie_header)
    for name, morsel in cookies.items():
        if "token" in name.lower() and morsel.value and morsel.value in payload:
            raise ValueError("Credential detected in output; refusing to write")
    stamp = started.strftime("%Y%m%dT%H%M%S%fZ")
    destination = ROOT / "data" / "imports" / f"{uid}-{stamp}.json"
    write_snapshot(destination, payload)
    if snapshot["complete"]:
        write_snapshot(ROOT / "data" / "latest.json", payload)
    print(json.dumps(snapshot["summary"]))
    print(f"Saved {'complete' if snapshot['complete'] else 'partial'} snapshot: {destination}")
    return 0 if snapshot["complete"] else 2


if __name__ == "__main__":
    logging.disable(logging.CRITICAL)
    try:
        sys.exit(asyncio.run(import_builds()))
    except genshin.InvalidCookies:
        print("HoYoLAB rejected the session cookies. Refresh HOYOLAB_COOKIES in .env.", file=sys.stderr)
        sys.exit(1)
    except genshin.DataNotPublic:
        print("HoYoLAB denied Battle Chronicle access. Check visibility/account settings on HoYoLAB.", file=sys.stderr)
        sys.exit(1)
    except Exception as error:
        # Never print arbitrary exception messages or tracebacks containing requests.
        print(f"Import failed ({type(error).__name__}); existing snapshots were preserved.", file=sys.stderr)
        sys.exit(1)
