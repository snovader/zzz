"""Paths, errors and timestamps shared by the Android importer modules."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SCAN_ROOT = ROOT / 'data/android-scans'


class AndroidScanError(ValueError):
    pass


class ScanStopped(AndroidScanError):
    """The session left the state a worker or capture was started for."""


def now() -> str:
    return datetime.now(timezone.utc).isoformat()
