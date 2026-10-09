"""Android scan sessions: storage and locking, manual capture, review, cancel and accept."""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import threading
import uuid

try:
    from scripts import android_common, android_device, android_ocr, android_reconcile
    from scripts.import_builds import write_snapshot
except ModuleNotFoundError:
    import android_common
    import android_device
    import android_ocr
    import android_reconcile
    from import_builds import write_snapshot


SESSION_PATTERN = re.compile(r'^[a-f0-9]{32}$')
CAPTURE_PATTERN = re.compile(r'^[a-f0-9]{16}$')

# Every load→modify→save of a session.json happens under its session lock, and
# long work such as OCR or phone input happens outside it. Terminal states
# (cancelled, accepted) are re-checked under the lock and never overwritten.
_LOCKS_GUARD = threading.Lock()
_SESSION_LOCKS: dict[str, threading.RLock] = {}
_CANCEL_EVENTS: dict[str, threading.Event] = {}
TERMINAL_STATUSES = {'cancelled', 'accepted'}


def _session_lock(session_id: str) -> threading.RLock:
    _session_path(session_id)
    with _LOCKS_GUARD:
        return _SESSION_LOCKS.setdefault(session_id, threading.RLock())


def _cancel_event(session_id: str) -> threading.Event:
    with _LOCKS_GUARD:
        return _CANCEL_EVENTS.setdefault(session_id, threading.Event())


def _session_path(session_id: str) -> Path:
    if not SESSION_PATTERN.fullmatch(session_id):
        raise android_common.AndroidScanError('Invalid Android scan session.')
    return android_common.SCAN_ROOT / session_id / 'session.json'


def _load_session(session_id: str) -> dict:
    path = _session_path(session_id)
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        raise android_common.AndroidScanError('The Android scan session is no longer available.') from None
    except (OSError, json.JSONDecodeError):
        raise android_common.AndroidScanError('The Android scan session could not be read.') from None


def _save_session(session: dict) -> None:
    path = _session_path(session['id'])
    for directory in (android_common.SCAN_ROOT, path.parent):
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        directory.chmod(0o700)
    write_snapshot(path, json.dumps(session, ensure_ascii=False, indent=2) + '\n')


def _public_item(item: dict, session_id: str) -> dict:
    return {key: value for key, value in item.items() if key not in {'ocr'}} | {
        'screenshotUrl': f'/api/android/scans/{session_id}/captures/{item["id"]}.png'
    }


def public_session(session: dict) -> dict:
    return {key: value for key, value in session.items() if key not in {'serial', 'items'}} | {
        'items': [_public_item(item, session['id']) for item in session.get('items', [])]
    }


def scanner_status() -> dict:
    recoverable = []
    for path in android_common.SCAN_ROOT.glob('*/session.json'):
        try:
            session = json.loads(path.read_text())
        except (OSError, json.JSONDecodeError):
            continue
        if session.get('status') in {'capturing', 'running', 'reviewing', 'failed'}:
            recoverable.append((path.stat().st_mtime_ns, session.get('id')))
    return {
        'adb': {'installed': bool(android_device.adb_executable())},
        'devices': android_device.list_devices(),
        'ocr': android_ocr.ocr_status(),
        'automation': {
            'available': True,
            'reason': 'Validated for the 2340×1080 English landscape inventory layout.',
        },
        'recoverableSessionId': max(recoverable)[1] if recoverable else None,
    }


def create_session(
    serial: str,
    scope: str,
    filters: str,
    source: dict,
    mode: str = 'manual-selection',
    source_hash: str | None = None,
) -> dict:
    if scope not in {'all', 'filtered'}:
        raise android_common.AndroidScanError('Choose all visible inventory or a filtered scan scope.')
    if mode not in {'manual-selection', 'automatic-2340x1080'}:
        raise android_common.AndroidScanError('Choose manual capture or the validated automatic layout.')
    if not isinstance(filters, str) or len(filters) > 500:
        raise android_common.AndroidScanError('The filter description is too long.')
    device = android_device._device(serial)
    if not android_ocr.ocr_status()['ready']:
        raise android_common.AndroidScanError(android_ocr.ocr_status()['message'])
    session_id = uuid.uuid4().hex
    automatic = mode == 'automatic-2340x1080'
    overview = expected_count = None
    if automatic:
        if scope != 'all' or filters.strip().casefold() not in {'', 'none', 'none recorded'}:
            raise android_common.AndroidScanError(
                'Complete automatic traversal requires all inventory with no active filters.'
            )
        overview, dimensions = android_device.capture_png(serial)
        if dimensions != android_device.AUTOMATIC_PROFILE['dimensions']:
            raise android_common.AndroidScanError('Automatic traversal supports only the calibrated 2340×1080 layout.')
        # The end of the traversal reads the count again from its final screen.
        expected_count = android_ocr._storage_count_in(overview)
        if expected_count is None or not 1 <= expected_count <= 3000:
            raise android_common.AndroidScanError(
                'The Drive Disc Storage count could not be verified from the inventory screen.'
            )
    session = {
        'version': 1,
        'id': session_id,
        'uid': str(source['uid']),
        'createdAt': android_common.now(),
        'updatedAt': android_common.now(),
        'status': 'running' if automatic else 'capturing',
        # The export hash of the builds this scan is reconciled against; each
        # capture records its own, and accept re-matches any that are stale.
        'sourceHash': source_hash,
        'serial': serial,
        'device': {'model': device['model']},
        'scope': {
            'requested': scope,
            'filters': filters.strip() or 'None recorded',
            'mode': mode,
            'coverage': 'partial',
            'coverageVerified': False,
        },
        'message': (
            f'Preparing guarded traversal of {expected_count} visible discs.'
            if automatic
            else 'Select a Drive Disc on the phone, wait for its detail panel, then capture it here.'
        ),
        'items': [],
        **({'expectedCount': expected_count, 'progress': 0} if automatic else {}),
    }
    _save_session(session)
    if overview is not None:
        path = _session_path(session_id).parent / 'overview.png'
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'wb') as stream:
            stream.write(overview)
    return public_session(session)


def _append_capture(
    session_id: str,
    source: dict,
    source_hash: str | None,
    expected_status: str,
    data: bytes,
    dimensions: tuple[int, int],
    signature: str,
) -> dict:
    if _load_session(session_id)['status'] != expected_status or _cancel_event(session_id).is_set():
        raise android_common.ScanStopped('This Android scan is no longer accepting captures.')
    capture_id = uuid.uuid4().hex[:16]
    directory = _session_path(session_id).parent / 'captures'
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = directory / f'{capture_id}.png'
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'wb') as stream:
        stream.write(data)
    # OCR runs without the session lock so cancel, review, and accept stay
    # responsive; the session is reloaded and re-checked before saving.
    parsed = android_ocr.parse_screenshot(path, source)
    reconciliation = android_reconcile._reconciliation(parsed, source)
    with _session_lock(session_id):
        session = _load_session(session_id)
        if session['status'] != expected_status or _cancel_event(session_id).is_set():
            path.unlink(missing_ok=True)
            raise android_common.ScanStopped('This Android scan is no longer accepting captures.')
        if any(item.get('screenSignature') == signature for item in session['items']):
            if session['scope']['mode'] == 'automatic-2340x1080':
                # Traversal taps a different cell every time, so an unchanged
                # panel means the selection did not move.
                parsed['issues'].append(
                    'This detail panel is pixel-identical to an earlier capture, so the selection may not have moved.'
                )
            else:
                parsed['warnings'].append(
                    'This detail panel is pixel-identical to an earlier capture; confirm it is a distinct disc.'
                )
        if parsed['issues']:
            reconciliation.update(reviewRequired=False, decision='exclude')
        item = {
            'id': capture_id,
            'capturedAt': android_common.now(),
            'dimensions': {'width': dimensions[0], 'height': dimensions[1]},
            'screenSignature': signature,
            'sourceHash': source_hash,
            **parsed,
            'reconciliation': reconciliation,
            'included': parsed['disc'] is not None and not parsed['issues'],
        }
        session['items'].append(item)
        android_reconcile._flag_conflicts(session['items'])
        session['updatedAt'] = android_common.now()
        if expected_status == 'capturing':
            session['message'] = (
                'Capture saved locally. Select the next disc on the phone or review and accept this partial scan.'
            )
        _save_session(session)
        return public_session(session)


def capture_item(session_id: str, source: dict, source_hash: str | None = None) -> dict:
    session = _load_session(session_id)
    if session['status'] != 'capturing' or session['scope']['mode'] != 'manual-selection':
        raise android_common.AndroidScanError('This Android scan is not accepting manual captures.')
    if str(source['uid']) != session['uid']:
        raise android_common.AndroidScanError('The active ZZZ account changed during the Android scan.')
    data, dimensions, signature = android_device.stable_capture(session['serial'])
    return _append_capture(session_id, source, source_hash, 'capturing', data, dimensions, signature)


def review_item(session_id: str, capture_id: str, decision: str) -> dict:
    if not CAPTURE_PATTERN.fullmatch(capture_id):
        raise android_common.AndroidScanError('Invalid Android capture.')
    with _session_lock(session_id):
        session = _load_session(session_id)
        if session['status'] in TERMINAL_STATUSES:
            raise android_common.AndroidScanError('This Android scan has already ended.')
        item = next((value for value in session['items'] if value['id'] == capture_id), None)
        if not item:
            raise android_common.AndroidScanError('The Android capture is no longer available.')
        reconciliation = item['reconciliation']
        allowed = {'new', 'exclude'}
        allowed.update(f'existing:{value}' for value in reconciliation['existingCandidates'])
        allowed.update(f'equipped:{value["agentId"]}:{value["slot"]}' for value in reconciliation['equippedCandidates'])
        allowed.update(
            f'existing:{physical}:equipped:{match["agentId"]}:{match["slot"]}'
            for physical in reconciliation['existingCandidates']
            for match in reconciliation['equippedCandidates']
        )
        if decision not in allowed:
            raise android_common.AndroidScanError('Choose one of the reviewed reconciliation options.')
        if decision != 'exclude' and (item['issues'] or not item['disc']):
            raise android_common.AndroidScanError(
                'A result with validation issues cannot be included. Select the disc again and recapture it.'
            )
        reconciliation['decision'] = decision
        reconciliation['reviewRequired'] = False
        reconciliation['reviewed'] = True
        item['included'] = decision != 'exclude'
        session['updatedAt'] = android_common.now()
        _save_session(session)
        return public_session(session)


def cancel_session(session_id: str) -> dict:
    with _session_lock(session_id):
        session = _load_session(session_id)
        if session['status'] == 'accepted':
            raise android_common.AndroidScanError('An accepted Android scan cannot be cancelled.')
        # Set while holding the lock so a worker never sees an uncancelled
        # session after this returns.
        _cancel_event(session_id).set()
        session['status'] = 'cancelled'
        session['updatedAt'] = android_common.now()
        session['message'] = (
            'Scan cancelled. Its local screenshots remain available for review and were not added to inventory.'
        )
        _save_session(session)
        return public_session(session)


def accept_session(session_id: str, source: dict, source_hash: str | None, commit) -> dict:
    """Merge included captures into `source` and mark the session accepted.

    `commit(snapshot)` must validate and persist the merged snapshot, returning
    the stored version. It runs before the session is marked accepted, so a
    rejected snapshot leaves the scan available to fix and accept again.
    """
    with _session_lock(session_id):
        session = _load_session(session_id)
        if session['status'] not in {'capturing', 'reviewing', 'failed'}:
            raise android_common.AndroidScanError('This Android scan has already ended.')
        if str(source['uid']) != session['uid']:
            raise android_common.AndroidScanError('The active ZZZ account changed during the Android scan.')
        if android_reconcile._refresh_reconciliation(session, source, source_hash):
            session['updatedAt'] = android_common.now()
            session['message'] = 'Builds changed during the scan. Review the updated matches, then accept again.'
            _save_session(session)
            raise android_common.AndroidScanError(session['message'])
        selected = [item for item in session['items'] if item.get('included')]
        if not selected:
            raise android_common.AndroidScanError(
                'Capture and include at least one validated Drive Disc before accepting the scan.'
            )
        for item in selected:
            if item['issues'] or not item['disc']:
                raise android_common.AndroidScanError(
                    'Exclude or recapture every result with validation issues before accepting.'
                )
            if item['reconciliation']['reviewRequired'] or not item['reconciliation']['decision']:
                raise android_common.AndroidScanError(
                    'Resolve every ambiguous duplicate or equipped match before accepting.'
                )
        existing_decisions = [
            item['reconciliation']['decision'].split(':')[1]
            for item in selected
            if item['reconciliation']['decision'].startswith('existing:')
        ]
        if len(existing_decisions) != len(set(existing_decisions)):
            raise android_common.AndroidScanError('Two captures cannot update the same physical Drive Disc.')

        inventory = source.get('discInventory') or {'version': 1, 'items': []}
        inventory = json.loads(json.dumps(inventory))
        by_id = {item['physicalId']: item for item in inventory['items']}
        observations = {
            (item['agentId'], item['disc'].get('position')): item['disc'] for item in android_ocr._catalog(source)[1]
        }
        accepted_at = android_common.now()
        added = updated = 0
        touched = set()
        for item in selected:
            decision = item['reconciliation']['decision']
            physical = None
            if decision.startswith('existing:'):
                physical = by_id.get(decision.split(':')[1])
                if physical is None:
                    raise android_common.AndroidScanError('A reviewed inventory match no longer exists.')
                updated += 1
            if physical is None:
                physical_id = uuid.uuid4().hex
                physical = {'physicalId': physical_id, 'firstSeenAt': accepted_at}
                inventory['items'].append(physical)
                by_id[physical_id] = physical
                added += 1
            touched.add(physical['physicalId'])
            equipped = android_reconcile._equipped_from_decision(item)
            needs_review = None
            prior = physical.get('equipped') if decision.startswith('existing:') else None
            if equipped is None and prior is not None:
                observed = observations.get((prior['agentId'], prior['slot']))
                if observed is not None and android_reconcile.disc_fingerprint(
                    observed
                ) == android_reconcile.disc_fingerprint(item['disc']):
                    equipped = prior
                else:
                    # An upgraded equipped disc no longer matches its HoYoLAB
                    # observation; withhold it rather than count it twice.
                    needs_review = {
                        'reason': 'equipped-observation-changed',
                        'previousAgentId': prior['agentId'],
                        'previousSlot': prior['slot'],
                    }
            physical.update(
                {
                    'disc': item['disc'],
                    'lastSeenAt': accepted_at,
                    'equipped': equipped,
                    'lockState': None,
                    'source': {
                        'kind': 'android-ocr',
                        'scanId': session_id,
                        'captureId': item['id'],
                        'confidence': item['confidence'],
                        'observedRolls': item['observedRolls'],
                    },
                }
            )
            physical.pop('needsReview', None)
            if needs_review:
                physical['needsReview'] = needs_review
        slots = [
            (item['equipped']['agentId'], item['equipped']['slot'])
            for item in inventory['items']
            if item.get('equipped')
        ]
        if len(slots) != len(set(slots)):
            raise android_common.AndroidScanError(
                'Two Drive Discs cannot match the same equipped Agent slot. Keep one of them as a separate disc.'
            )
        # Excluded captures were observed but not accepted, so only a scan that
        # includes every capture may replace records it did not see.
        complete = session['scope']['coverageVerified'] and all(item.get('included') for item in session['items'])
        removed = 0
        if complete:
            kept = [item for item in inventory['items'] if item['physicalId'] in touched]
            removed = len(inventory['items']) - len(kept)
            inventory['items'] = kept
        inventory['updatedAt'] = accepted_at
        inventory['lastScan'] = {
            'scanId': session_id,
            'acceptedAt': accepted_at,
            'mode': session['scope']['mode'],
            'requestedScope': session['scope']['requested'],
            'filters': session['scope']['filters'],
            'coverage': 'complete' if complete else 'partial',
            'coverageVerified': complete,
            'acceptedItems': len(selected),
        }
        source['discInventory'] = inventory
        snapshot = commit(source)
        session['status'] = 'accepted'
        session['updatedAt'] = accepted_at
        summary = f'Accepted {len(selected)} validated discs ({added} new, {updated} updated'
        if complete:
            session['message'] = (
                f'{summary}, {removed} older record{"" if removed == 1 else "s"} removed). '
                'This verified complete scan replaced records it did not observe.'
            )
        elif session['scope']['coverageVerified']:
            session['message'] = (
                f'{summary}). Excluded captures made this a partial scan; no existing inventory was deleted.'
            )
        else:
            session['message'] = f'{summary}). This was a partial scan; no existing inventory was deleted.'
        _save_session(session)
        return {
            'session': public_session(session),
            'snapshot': snapshot,
            'added': added,
            'updated': updated,
            'removed': removed,
        }


def screenshot_path(session_id: str, capture_id: str) -> Path:
    if not CAPTURE_PATTERN.fullmatch(capture_id):
        raise android_common.AndroidScanError('Invalid Android capture.')
    path = _session_path(session_id).parent / 'captures' / f'{capture_id}.png'
    if not path.is_file():
        raise android_common.AndroidScanError('The Android screenshot is no longer available.')
    return path
