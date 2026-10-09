"""Matching captured discs to existing physical records and equipped HoYoLAB observations."""

from __future__ import annotations

import hashlib
import re

try:
    from scripts import android_ocr, disc_rules, storage
except ModuleNotFoundError:
    import android_ocr
    import disc_rules
    import storage


def disc_fingerprint(disc: dict) -> str:
    """`storage.disc_fingerprint` hashed to a fixed-length ID for staged session files."""
    return hashlib.sha256(storage.disc_fingerprint(disc).encode()).hexdigest()


def _substat_rolls(stat: dict, rarity: str) -> float | None:
    if type(stat.get('rolls')) is int:
        return stat['rolls']
    unit = disc_rules.SUBSTAT_UNITS.get(rarity, {}).get(stat.get('type'))
    try:
        return float(str(stat['value']).rstrip('%')) / unit if unit else None
    except (KeyError, ValueError):
        return None


def _physical_kind(disc: dict) -> tuple:
    """Set, slot, and rarity never change after a disc drops."""
    return disc['set_effect']['name'], disc['position'], disc['rarity']


def _earlier_state(previous: dict, current: dict) -> bool:
    """Whether `previous` could be `current` before more enhancement levels."""
    if previous['level'] > current['level'] or [stat['type'] for stat in previous['main_properties']] != [
        stat['type'] for stat in current['main_properties']
    ]:
        return False
    later = {stat['type']: stat for stat in current['properties']}
    for stat in previous['properties']:
        match = later.get(stat['type'])
        if match is None:
            return False
        before = _substat_rolls(stat, previous['rarity'])
        after = _substat_rolls(match, current['rarity'])
        if before is None or after is None or after + 1e-6 < before:
            return False
    return True


def _reconciliation(parsed: dict, source: dict) -> dict:
    if not parsed['disc']:
        return {'reviewRequired': False, 'existingCandidates': [], 'equippedCandidates': [], 'decision': 'exclude'}
    fingerprint = disc_fingerprint(parsed['disc'])
    inventory = source.get('discInventory', {}).get('items', [])
    exact = []
    related = []
    for item in inventory:
        if disc_fingerprint(item['disc']) == fingerprint:
            exact.append(item['physicalId'])
        elif _physical_kind(item['disc']) == _physical_kind(parsed['disc']) and (
            item.get('needsReview') or _earlier_state(item['disc'], parsed['disc'])
        ):
            # Upgraded discs and records withheld for review can be updated in
            # place, but only after the user picks the physical identity.
            related.append(item['physicalId'])
    existing = exact + related
    _, equipped = android_ocr._catalog(source)
    matches = [
        {'agentId': item['agentId'], 'agentName': item['agentName'], 'slot': item['disc']['position']}
        for item in equipped
        if disc_fingerprint(item['disc']) == fingerprint
    ]
    owner = parsed.get('equippedOwner')
    if owner:
        owned = [item for item in matches if item['agentId'] == owner['agentId']]
        if owned:
            matches = owned
    if len(exact) <= 1 and (exact or not related) and len(matches) <= 1:
        parts = []
        if exact:
            parts.extend(('existing', exact[0]))
        if matches:
            parts.extend(('equipped', str(matches[0]['agentId']), str(matches[0]['slot'])))
        decision = ':'.join(parts) if parts else 'new'
        review = False
    else:
        decision = None
        review = True
    return {
        'fingerprint': fingerprint,
        'reviewRequired': review,
        'existingCandidates': existing,
        'equippedCandidates': matches,
        'decision': decision,
    }


def _decision_targets(decision: str | None) -> set[tuple[str, ...]]:
    """The physical record and equipped slot a decision claims, if any."""
    parts = (decision or '').split(':')
    targets = set()
    if parts[0] == 'existing' and len(parts) >= 2:
        targets.add(('existing', parts[1]))
        parts = parts[2:]
    if parts[0:1] == ['equipped'] and len(parts) == 3:
        targets.add(('equipped', parts[1], parts[2]))
    return targets


def _flag_conflicts(items: list[dict]) -> None:
    """Send automatic decisions that claim the same record or slot to review.

    Two identical-stat copies, one equipped and one in storage, both match the
    equipped observation; only the user can say which capture is which.
    """
    claims: dict[tuple[str, ...], list[dict]] = {}
    for item in items:
        if item.get('included') and not item['reconciliation'].get('reviewRequired'):
            for target in _decision_targets(item['reconciliation'].get('decision')):
                claims.setdefault(target, []).append(item)
    for claimants in claims.values():
        if len(claimants) < 2:
            continue
        for item in claimants:
            if not item['reconciliation'].get('reviewed'):
                item['reconciliation']['reviewRequired'] = True
                item['reconciliation']['decision'] = None


def _refresh_reconciliation(session: dict, source: dict, source_hash: str) -> bool:
    """Re-match captures made against an older snapshot; True when any changed."""
    changed = False
    for item in session['items']:
        if item.get('sourceHash') == source_hash:
            continue
        item['sourceHash'] = source_hash
        if not item.get('disc'):
            continue
        previous = item['reconciliation']
        current = _reconciliation({'disc': item['disc'], 'equippedOwner': item.get('equippedOwner')}, source)
        if (previous.get('existingCandidates'), previous.get('equippedCandidates')) == (
            current['existingCandidates'],
            current['equippedCandidates'],
        ):
            continue
        changed = True
        if not item.get('included'):
            current.update(reviewRequired=False, decision='exclude')
        item['reconciliation'] = current
    if changed:
        _flag_conflicts(session['items'])
    return changed


def _equipped_from_decision(item: dict) -> dict | None:
    decision = item['reconciliation']['decision'] or ''
    match = re.search(r'(?:^|:)equipped:(\d+):([1-6])$', decision)
    if match:
        agent, slot = match.groups()
        return {'agentId': int(agent), 'slot': int(slot), 'match': 'reviewed'}
    return None
