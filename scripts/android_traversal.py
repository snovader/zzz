"""Guarded automatic traversal of the calibrated 2340×1080 inventory grid."""

from __future__ import annotations

import time

try:
    from scripts import android_common, android_device, android_ocr, android_sessions
except ModuleNotFoundError:
    import android_common
    import android_device
    import android_ocr
    import android_sessions


# The scrollbar thumb's length and per-row step depend on the inventory size,
# so neither is part of the profile; both are measured during each traversal.
# Thumb positions within THUMB_NOISE pixels count as unmoved, and one row must
# move the thumb at least three times that far so a skipped or repeated row
# cannot hide inside the tolerance.
THUMB_NOISE = 2
MIN_THUMB_STEP = 3 * THUMB_NOISE


def _thumb_tolerance(step: float) -> float:
    return max(THUMB_NOISE, step / 4)


def _thumb_position(data: bytes, length: int) -> float:
    """The thumb's centre. Its length depends only on the inventory size, so it must not change."""
    top, bottom = android_device._scroll_thumb(data)
    if abs(bottom - top + 1 - length) > THUMB_NOISE:
        raise android_common.AndroidScanError(
            'The scrollbar changed size during traversal, so the inventory may have changed; the scan remains partial.'
        )
    return (top + bottom) / 2


def _row_scroll_failure(positions: list[float], length: int) -> str | None:
    """Why the latest scroll did not move the thumb by exactly one row, if it did not.

    `positions` holds the thumb's centre at the first row and after each scroll.
    The first scroll calibrates the per-row step. Three rows are visible, so one
    row moves the thumb at most a third of its length; a larger first move
    skipped rows rather than calibrating anything. Every later scroll must match
    the mean step so far.
    """
    scrolls = len(positions) - 1
    movement = positions[-1] - positions[-2]
    if scrolls == 1:
        if MIN_THUMB_STEP <= movement <= length / 3 + THUMB_NOISE:
            return None
        return f'the first scroll moved the scrollbar {movement:g} px, which is not one row for its {length}-px thumb'
    step = (positions[-2] - positions[0]) / (scrolls - 1)
    if abs(movement - step) <= _thumb_tolerance(step):
        return None
    return f'the scrollbar moved {movement:g} px where one row is {step:.1f} px'


def _thumb_drift(positions: list[float], length: int) -> str | None:
    """Check every recorded thumb position against its row's place on the whole travel.

    Once the end of the list is confirmed, the travel from the first row to the
    last spans exactly the expected number of row scrolls, which fixes the step
    independently of any single scroll. Scrolls that each pass the per-row check
    can still add up to a skipped or repeated row; this catches that.
    """
    scrolls = len(positions) - 1
    if not scrolls:
        return None
    travel = positions[-1] - positions[0]
    step = travel / scrolls
    if not MIN_THUMB_STEP <= step <= length / 3 + THUMB_NOISE:
        return f'the scrollbar travelled {travel:g} px over {scrolls} row scrolls, which does not fit its {length}-px thumb'
    for index, position in enumerate(positions[1:], start=1):
        offset = position - positions[0] - index * step
        if abs(offset) > _thumb_tolerance(step):
            return f'the scrollbar was {abs(offset):.0f} px from where row {index + 3} belongs'
    return None


def _ensure_running(session_id: str) -> dict:
    """Stop the worker before any further phone input once a scan has ended."""
    session = android_sessions._load_session(session_id)
    if android_sessions._cancel_event(session_id).is_set() or session['status'] != 'running':
        raise android_common.ScanStopped('The automatic Android scan is no longer running.')
    return session


def _automatic_selected_capture(
    session_id: str, serial: str, row: int, column: int
) -> tuple[bytes, tuple[int, int], str]:
    dimensions = android_device.AUTOMATIC_PROFILE['dimensions']
    _ensure_running(session_id)
    android_device.tap(
        serial,
        android_device.AUTOMATIC_PROFILE['columns'][column],
        android_device.AUTOMATIC_PROFILE['rows'][row],
        dimensions,
    )
    for _ in range(3):
        time.sleep(0.18)
        data, captured_dimensions = android_device.capture_png(serial)
        if android_device._selected_cell(data) == (row, column):
            signature, _ = android_device._screen_signature(data)
            return data, captured_dimensions, signature
    raise android_common.AndroidScanError('The selected grid cell could not be confirmed; traversal stopped safely.')


def _automatic_swipe(session_id: str, serial: str, start, end, duration: int, dimensions: tuple[int, int]) -> None:
    _ensure_running(session_id)
    android_device.swipe(serial, start, end, duration, dimensions)


def _return_to_first_row(session_id: str, serial: str) -> tuple[tuple[int, int], tuple[int, int]]:
    """Swipe toward the first row until two swipes in a row leave the thumb in place.

    Where the thumb rests at the first row depends on its length, and so on the
    inventory size; the first row is where the list refuses to move further. A
    swipe the game ignored would look the same, so a false start is caught later
    when the list runs out before the expected number of row scrolls.
    """
    data, dimensions = android_device.capture_png(serial)
    span = android_device._scroll_thumb(data)
    settled = 0
    # Each swipe moves about two rows: enough for every inventory whose
    # scrollbar can still resolve single rows (MIN_THUMB_STEP).
    for _ in range(60):
        _automatic_swipe(session_id, serial, (900, 320), (900, 760), 1000, dimensions)
        time.sleep(0.35)
        data, dimensions = android_device.capture_png(serial)
        following = android_device._scroll_thumb(data)
        movement = sum(following) / 2 - sum(span) / 2
        if movement > THUMB_NOISE:
            raise android_common.AndroidScanError('The inventory moved away from its first row.')
        resized = abs((following[1] - following[0]) - (span[1] - span[0])) > THUMB_NOISE
        settled = 0 if movement < -THUMB_NOISE or resized else settled + 1
        span = following
        if settled == 2:
            return dimensions, span
    raise android_common.AndroidScanError('The first inventory row could not be verified.')


def _same_panel(first: bytes, second: bytes) -> bool:
    return (
        android_device._difference(
            android_device._screen_signature(first)[1], android_device._screen_signature(second)[1]
        )
        <= 1.5
    )


def _end_cells(expected: int) -> tuple[tuple[int, int], tuple[int, int] | None]:
    """The visible cell of the last counted disc, and of the cell after it when that is on screen."""
    row, column = divmod(expected - 1, 7)
    last = (min(row, 2), column)
    if column < 6:
        return last, (last[0], column + 1)
    # A following row below the visible grid is covered by the end-of-list scroll.
    return last, (last[0] + 1, 0) if last[0] < 2 else None


def _following_cell_failure(
    session_id: str, serial: str, expected: int, cell: tuple[int, int], last: tuple[int, int], last_data: bytes
) -> str | None:
    """Tap the cell after the last counted disc; it must select nothing new.

    A storage count misread inside the final row (140 read as 139) passes the
    count and end-of-list scroll gates, so this cell has to be shown empty: the
    tap must leave the last disc selected and its detail panel unchanged.
    """
    dimensions = android_device.AUTOMATIC_PROFILE['dimensions']
    _ensure_running(session_id)
    android_device.tap(
        serial,
        android_device.AUTOMATIC_PROFILE['columns'][cell[1]],
        android_device.AUTOMATIC_PROFILE['rows'][cell[0]],
        dimensions,
    )
    frames = []
    for _ in range(3):
        time.sleep(0.18)
        frames.append(android_device.capture_png(serial)[0])
    if any(android_device._selected_cell(frame) == cell for frame in frames):
        return f'a disc follows the last of the {expected} counted, so the storage count was misread'
    if android_device._selected_cell(frames[-1]) != last or not _same_panel(frames[-1], last_data):
        return (
            'tapping the cell after the last counted disc changed the selection, so the end of the list is unconfirmed'
        )
    return None


def _automatic_progress(session_id: str, message: str) -> None:
    with android_sessions._session_lock(session_id):
        session = android_sessions._load_session(session_id)
        if session['status'] == 'running':
            session['progress'] = len(session['items'])
            session['message'] = message
            session['updatedAt'] = android_common.now()
            android_sessions._save_session(session)


def _automatic_failed(session_id: str, message: str) -> None:
    with android_sessions._session_lock(session_id):
        session = android_sessions._load_session(session_id)
        if session['status'] == 'running':
            session['status'] = 'failed'
            session['scope']['coverage'] = 'partial'
            session['scope']['coverageVerified'] = False
            session['progress'] = len(session['items'])
            session['message'] = message
            session['updatedAt'] = android_common.now()
            android_sessions._save_session(session)


def run_automatic_scan(session_id: str, source: dict, source_hash: str | None = None) -> None:
    """Traverse only the calibrated inventory grid; safe to run in a worker thread."""
    try:
        session = _ensure_running(session_id)
        if session['scope']['mode'] != 'automatic-2340x1080':
            raise android_common.AndroidScanError('The automatic Android scan is not active.')
        serial = session['serial']
        expected = session['expectedCount']
        dimensions, first = _return_to_first_row(session_id, serial)
        length = first[1] - first[0] + 1
        positions = [sum(first) / 2]

        total_rows = (expected + 6) // 7
        initial = min(expected, 21)
        for index in range(initial):
            row, column = divmod(index, 7)
            capture = _automatic_selected_capture(session_id, serial, row, column)
            android_sessions._append_capture(session_id, source, source_hash, 'running', *capture)
            last_data = capture[0]
            _automatic_progress(session_id, f'Captured {index + 1} of {expected}; coverage is not yet verified.')

        captured = initial
        for scroll_index in range(max(0, total_rows - 3)):
            start, end, duration = android_device.AUTOMATIC_PROFILE['scroll']
            _automatic_swipe(session_id, serial, start, end, duration, dimensions)
            time.sleep(0.35)
            data, dimensions = android_device.capture_png(serial)
            positions.append(_thumb_position(data, length))
            failure = _row_scroll_failure(positions, length)
            if failure:
                raise android_common.AndroidScanError(
                    f'Row continuity failed after {captured} captures: {failure}. The scan remains partial.'
                )
            remaining = min(7, expected - captured)
            for column in range(remaining):
                capture = _automatic_selected_capture(session_id, serial, 2, column)
                android_sessions._append_capture(session_id, source, source_hash, 'running', *capture)
                last_data = capture[0]
                captured += 1
                _automatic_progress(
                    session_id,
                    f'Captured {captured} of {expected}; verified row {scroll_index + 4} of {total_rows}.',
                )

        # End-of-list gates. Each failure is recorded and leaves the scan
        # partial; the phone is only touched again while the end still holds.
        failures = []
        start, end, duration = android_device.AUTOMATIC_PROFILE['scroll']
        _automatic_swipe(session_id, serial, start, end, duration, dimensions)
        time.sleep(0.35)
        final_data, _ = android_device.capture_png(serial)
        last, following = _end_cells(expected)
        end_verified = abs(_thumb_position(final_data, length) - positions[-1]) <= THUMB_NOISE
        if not end_verified:
            failures.append('one more scroll moved the list past the expected final row')
        # The scrollbar alone cannot see a one-row move once rows are only a
        # few pixels apart, but the selection border moves with its disc.
        held = android_device._selected_cell(final_data) == last and _same_panel(final_data, last_data)
        if not held:
            failures.append('the last counted disc was no longer selected in its cell after one more scroll')
        following_verified = None
        if following and end_verified and held:
            following_failure = _following_cell_failure(session_id, serial, expected, following, last, final_data)
            following_verified = following_failure is None
            if following_failure:
                failures.append(following_failure)
        drift = _thumb_drift(positions, length)
        if drift:
            failures.append(drift)
        try:
            recount = android_ocr._storage_count_in(final_data)
        except android_common.AndroidScanError:
            recount = None
        if recount != expected:
            failures.append(
                f'the storage count read {expected} before traversal but {recount} after it'
                if recount is not None
                else 'the storage count could not be read again after traversal'
            )

        with android_sessions._session_lock(session_id):
            session = _ensure_running(session_id)
            items = session['items']
            invalid = sum(item.get('disc') is None or bool(item.get('issues')) for item in items)
            if invalid:
                failures.insert(0, f'{invalid} capture{"" if invalid == 1 else "s"} failed validation')
            if len(items) != expected:
                failures.insert(0, f'{len(items)} of {expected} discs were captured')
            verified = not failures
            session['traversal'] = {
                'topVerified': True,
                'rowContinuityVerified': drift is None,
                'endVerified': end_verified and held,
                'followingCellVerified': following_verified,
                'countVerified': len(items) == expected and recount == expected,
                'storageCounts': [expected, recount],
                # Recorded so the scrollbar can be checked against a real phone.
                'scrollbar': {'thumbLength': length, 'positions': positions},
            }
            session['status'] = 'reviewing'
            session['scope']['coverage'] = 'complete' if verified else 'partial'
            session['scope']['coverageVerified'] = verified
            session['progress'] = len(items)
            session['updatedAt'] = android_common.now()
            session['message'] = (
                f'Captured and validated all {expected} discs; the first row, every row, the end of the list, '
                'and a second storage count read are verified.'
                if verified
                else f'Traversal reached {len(items)} captures, but {"; ".join(failures)}. '
                'Treat this scan as partial; it cannot remove existing inventory.'
            )
            android_sessions._save_session(session)
    except android_common.ScanStopped:
        return
    except android_common.AndroidScanError as error:
        _automatic_failed(session_id, str(error))
    except Exception:
        _automatic_failed(session_id, 'Automatic traversal stopped unexpectedly; existing inventory is unchanged.')
