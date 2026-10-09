"""Local Android Drive Disc importer: the API the local server uses.

The importer is split by layer; each module depends only on those listed before it:

- `android_common`: paths, errors and timestamps.
- `disc_rules`: stat IDs, roll units, main-stat progression, rank and slot limits, and set names.
- `android_device`: fixed ADB operations (device listing, screencap, tap, swipe) and screenshot pixel checks.
- `android_ocr`: local Apple Vision OCR and detail-panel parsing.
- `android_reconcile`: matching captures to physical records and equipped HoYoLAB observations.
- `android_sessions`: session storage and locking, manual capture, review, cancel and accept.
- `android_traversal`: guarded automatic traversal of the calibrated 2340×1080 inventory grid.

Cross-module calls are module-qualified (`android_device.capture_png(...)`), so a
test patches a function on the module that defines it.
"""

from __future__ import annotations

try:
    from scripts.android_common import AndroidScanError
    from scripts.android_sessions import (
        _load_session,
        accept_session,
        cancel_session,
        capture_item,
        create_session,
        public_session,
        review_item,
        scanner_status,
        screenshot_path,
    )
    from scripts.android_traversal import run_automatic_scan
except ModuleNotFoundError:
    from android_common import AndroidScanError
    from android_sessions import (
        _load_session,
        accept_session,
        cancel_session,
        capture_item,
        create_session,
        public_session,
        review_item,
        scanner_status,
        screenshot_path,
    )
    from android_traversal import run_automatic_scan

__all__ = [
    'AndroidScanError',
    '_load_session',
    'accept_session',
    'cancel_session',
    'capture_item',
    'create_session',
    'public_session',
    'review_item',
    'run_automatic_scan',
    'scanner_status',
    'screenshot_path',
]
