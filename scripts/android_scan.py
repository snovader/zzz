"""Safe ADB screenshot capture and staged, local-only Drive Disc OCR.

Only fixed ADB operations are exposed: device listing, screencap, tap, and swipe.
The current UI starts with manual selection; automated coordinates are deliberately
disabled until a device/layout profile has been validated against real captures.
"""

from __future__ import annotations

from datetime import datetime, timezone
from difflib import SequenceMatcher
from functools import lru_cache
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import platform
import re
import shutil
import struct
import subprocess
import tempfile
import threading
import time
import unicodedata
import uuid

from PIL import Image, ImageChops, ImageEnhance, ImageStat

try:
    from scripts.import_builds import write_snapshot
except ModuleNotFoundError:
    from import_builds import write_snapshot


ROOT = Path(__file__).resolve().parents[1]
SCAN_ROOT = ROOT / 'data/android-scans'
SESSION_PATTERN = re.compile(r'^[a-f0-9]{32}$')
CAPTURE_PATTERN = re.compile(r'^[a-f0-9]{16}$')
PNG_SIGNATURE = b'\x89PNG\r\n\x1a\n'
MAX_SCREENSHOT_BYTES = 30 * 1024 * 1024
AUTOMATIC_PROFILE = {
    'dimensions': (2340, 1080),
    'columns': (385, 558, 730, 903, 1075, 1248, 1421),
    'rows': (330, 550, 770),
    'scroll': ((900, 760), (900, 600), 1000),
}
# The scrollbar thumb's length and per-row step depend on the inventory size,
# so neither is part of the profile; both are measured during each traversal.
# Thumb positions within THUMB_NOISE pixels count as unmoved, and one row must
# move the thumb at least three times that far so a skipped or repeated row
# cannot hide inside the tolerance.
THUMB_NOISE = 2
MIN_THUMB_STEP = 3 * THUMB_NOISE

# Names, IDs, and simple two-piece properties from Enka.Network's versioned
# ZZZ equipment metadata. Historical HoYoLAB imports override these entries
# with their localized descriptions and icons when available.
KNOWN_SETS = {
    31000: ('Woodpecker Electro', 'CRIT Rate +8%'),
    31100: ('Puffer Electro', 'PEN Ratio +8%'),
    31200: ('Shockstar Disco', 'Impact +6%'),
    31300: ('Freedom Blues', 'Anomaly Proficiency +30'),
    31400: ('Hormone Punk', 'ATK +10%'),
    31500: ('Soul Rock', 'DEF +16%'),
    31600: ('Swing Jazz', 'Energy Regen +20%'),
    31800: ('Chaos Jazz', 'Anomaly Proficiency +30'),
    31900: ('Proto Punk', ''),
    32200: ('Inferno Metal', 'Fire DMG +10%'),
    32300: ('Chaotic Metal', 'Ether DMG +10%'),
    32400: ('Thunder Metal', 'Electric DMG +10%'),
    32500: ('Polar Metal', 'Ice DMG +10%'),
    32600: ('Fanged Metal', 'Physical DMG +10%'),
    32700: ('Branch & Blade Song', 'CRIT DMG +16%'),
    32800: ('Astral Voice', 'ATK +10%'),
    32900: ('Shadow Harmony', ''),
    33000: ("Phaethon's Melody", 'Anomaly Mastery +8%'),
    33100: ('Yunkui Tales', 'HP +10%'),
    33200: ('King of the Summit', ''),
    33300: ("Dawn's Bloom", ''),
    33400: ('Moonlight Lullaby', 'Energy Regen +20%'),
    33500: ('White Water Ballad', 'Physical DMG +10%'),
    33600: ('Shining Aria', 'Ether DMG +10%'),
    33700: ('Bunny in Wonderland', 'HP +10%'),
    33800: ('Notes From the Chained', 'Ice DMG +10%'),
    33900: ('Wuthering Salon', 'Wind DMG +10%'),
    34000: ('The Sky Ablaze', 'Ether DMG +10%'),
    34100: ('Feathered Fate', 'Anomaly Proficiency +30'),
    34200: ('Thorned Rose', 'DEF +16%'),
}


class AndroidScanError(ValueError):
    pass


class ScanStopped(AndroidScanError):
    """The session left the state a worker or capture was started for."""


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


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def adb_executable() -> str | None:
    found = shutil.which('adb')
    if found:
        return found
    candidates = [
        Path.home() / 'Library/Android/sdk/platform-tools/adb',
        Path.home() / 'Android/Sdk/platform-tools/adb',
    ]
    return str(next((path for path in candidates if path.is_file()), '')) or None


def _adb(arguments: list[str], timeout: float = 15, binary: bool = False):
    executable = adb_executable()
    if not executable:
        raise AndroidScanError('ADB is not installed. Install Android platform-tools and retry.')
    try:
        return subprocess.run(
            [executable, *arguments],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=not binary,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired:
        raise AndroidScanError('The Android device did not respond in time.') from None
    except OSError:
        raise AndroidScanError('ADB could not be started.') from None


def list_devices() -> list[dict]:
    if not adb_executable():
        return []
    result = _adb(['devices', '-l'])
    devices = []
    for line in result.stdout.splitlines()[1:]:
        fields = line.strip().split()
        if len(fields) < 2:
            continue
        serial, state = fields[:2]
        details = dict(field.split(':', 1) for field in fields[2:] if ':' in field)
        devices.append(
            {
                'serial': serial,
                'state': state,
                'model': details.get('model', 'Android device').replace('_', ' '),
                'transportId': details.get('transport_id'),
            }
        )
    return devices


def _device(serial: str) -> dict:
    matches = [item for item in list_devices() if item['serial'] == serial]
    if not matches:
        raise AndroidScanError('The selected Android device is no longer connected.')
    device = matches[0]
    if device['state'] == 'unauthorized':
        raise AndroidScanError('Authorize USB debugging on the selected phone, then retry.')
    if device['state'] != 'device':
        raise AndroidScanError('The selected Android device is offline or unavailable.')
    return device


def _png_dimensions(data: bytes) -> tuple[int, int]:
    if len(data) < 24 or not data.startswith(PNG_SIGNATURE):
        raise AndroidScanError('ADB returned an invalid screenshot.')
    width, height = struct.unpack('>II', data[16:24])
    if not (320 <= width <= 10000 and 320 <= height <= 10000):
        raise AndroidScanError('The Android screenshot has unsupported dimensions.')
    return width, height


def capture_png(serial: str) -> tuple[bytes, tuple[int, int]]:
    _device(serial)
    result = _adb(['-s', serial, 'exec-out', 'screencap', '-p'], timeout=20, binary=True)
    data = result.stdout
    if result.returncode != 0 or not data or len(data) > MAX_SCREENSHOT_BYTES:
        raise AndroidScanError('Could not capture the Android screen. Check the USB connection.')
    return data, _png_dimensions(data)


def _screen_signature(data: bytes) -> tuple[str, Image.Image]:
    with tempfile.NamedTemporaryFile(suffix='.png') as stream:
        stream.write(data)
        stream.flush()
        with Image.open(stream.name) as source:
            image = source.convert('L')
    width, height = image.size
    # Use only the text/value portion of the right detail panel. Disc artwork,
    # character portraits, the grid, and the background all animate continuously.
    region = image.crop((int(width * 0.705), int(height * 0.18), int(width * 0.965), int(height * 0.80)))
    sample = region.resize((192, 96))
    return hashlib.sha256(sample.tobytes()).hexdigest(), sample


def _difference(first: Image.Image, second: Image.Image) -> float:
    return ImageStat.Stat(ImageChops.difference(first, second)).mean[0]


def _scroll_thumb(data: bytes) -> tuple[int, int]:
    """The first and last pixel rows of the inventory scrollbar's thumb."""
    with Image.open(BytesIO(data)) as source:
        image = source.convert('L')
    if image.size != AUTOMATIC_PROFILE['dimensions']:
        raise AndroidScanError('Automatic traversal supports only the calibrated 2340×1080 layout.')
    bright = []
    for y in range(220, 900):
        pixels = list(image.crop((1584, y, 1592, y + 1)).getdata())
        if sum(pixels) / len(pixels) > 70:
            bright.append(y)
    groups = []
    for y in bright:
        if not groups or y > groups[-1][-1] + 1:
            groups.append([y])
        else:
            groups[-1].append(y)
    candidates = [group for group in groups if len(group) >= 25]
    if len(candidates) != 1:
        raise AndroidScanError('The inventory scrollbar could not be located reliably.')
    return candidates[0][0], candidates[0][-1]


def _thumb_tolerance(step: float) -> float:
    return max(THUMB_NOISE, step / 4)


def _thumb_position(data: bytes, length: int) -> float:
    """The thumb's centre. Its length depends only on the inventory size, so it must not change."""
    top, bottom = _scroll_thumb(data)
    if abs(bottom - top + 1 - length) > THUMB_NOISE:
        raise AndroidScanError(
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


def _selected_cell(data: bytes) -> tuple[int, int] | None:
    with Image.open(BytesIO(data)) as source:
        image = source.convert('RGB')
    if image.size != AUTOMATIC_PROFILE['dimensions']:
        return None
    pixels = image.load()
    scores = []
    for row, y in enumerate(AUTOMATIC_PROFILE['rows']):
        for column, x in enumerate(AUTOMATIC_PROFILE['columns']):
            points = [(xx, yy) for xx in range(x - 78, x + 79) for yy in range(y - 82, y - 72)]
            points += [
                (xx, yy) for yy in range(y - 75, y + 75) for xx in (*range(x - 82, x - 72), *range(x + 72, x + 82))
            ]
            score = sum(
                red > 160 and green > 120 and blue < 110
                for red, green, blue in (pixels[x_point, y_point] for x_point, y_point in points)
            )
            scores.append((score, row, column))
    best, row, column = max(scores)
    runner_up = sorted(scores, reverse=True)[1][0]
    return (row, column) if best >= 700 and best >= runner_up + 300 else None


def stable_capture(serial: str, attempts: int = 8) -> tuple[bytes, tuple[int, int], str]:
    previous_sample = None
    stable = 0
    latest = None
    for _ in range(attempts):
        data, dimensions = capture_png(serial)
        signature, sample = _screen_signature(data)
        latest = (data, dimensions, signature)
        if previous_sample is not None and _difference(previous_sample, sample) <= 1.5:
            stable += 1
            if stable >= 2:
                return latest
        else:
            stable = 0
        previous_sample = sample
        time.sleep(0.25)
    if latest is None:
        raise AndroidScanError('No Android screenshot was captured.')
    raise AndroidScanError('The detail panel did not stabilize. Stop scrolling or animations and retry.')


def tap(serial: str, x: int, y: int, dimensions: tuple[int, int]) -> None:
    width, height = dimensions
    if not (0 <= x < width and 0 <= y < height):
        raise AndroidScanError('The requested tap is outside the screen.')
    _device(serial)
    result = _adb(['-s', serial, 'shell', 'input', 'tap', str(x), str(y)])
    if result.returncode != 0:
        raise AndroidScanError('The phone disconnected before the tap completed.')


def swipe(
    serial: str, start: tuple[int, int], end: tuple[int, int], duration_ms: int, dimensions: tuple[int, int]
) -> None:
    width, height = dimensions
    if not 100 <= duration_ms <= 2000 or any(
        x < 0 or y < 0 or x >= width or y >= height for x, y in (*[start], *[end])
    ):
        raise AndroidScanError('The requested swipe is outside the supported range.')
    _device(serial)
    result = _adb(
        [
            '-s',
            serial,
            'shell',
            'input',
            'swipe',
            str(start[0]),
            str(start[1]),
            str(end[0]),
            str(end[1]),
            str(duration_ms),
        ]
    )
    if result.returncode != 0:
        raise AndroidScanError('The phone disconnected before the swipe completed.')


def _vision_source() -> Path:
    return ROOT / 'scripts/vision_ocr.swift'


def _vision_binary() -> Path:
    return SCAN_ROOT / '.vision-ocr'


def ocr_status() -> dict:
    swiftc = shutil.which('swiftc') or shutil.which('xcrun')
    ready = platform.system() == 'Darwin' and bool(swiftc) and _vision_source().is_file()
    return {
        'engine': 'Apple Vision',
        'ready': ready,
        'language': 'English (en-US)',
        'message': '' if ready else 'Apple Vision OCR requires macOS with the Xcode command-line tools.',
    }


def _ensure_vision_binary() -> Path:
    if not ocr_status()['ready']:
        raise AndroidScanError(ocr_status()['message'])
    SCAN_ROOT.mkdir(parents=True, exist_ok=True, mode=0o700)
    binary = _vision_binary()
    source = _vision_source()
    if binary.is_file() and binary.stat().st_mtime_ns >= source.stat().st_mtime_ns:
        return binary
    temporary = binary.with_name(f'.vision-ocr-{uuid.uuid4().hex}')
    compiler = shutil.which('swiftc')
    command = (
        [compiler, str(source), '-o', str(temporary)]
        if compiler
        else ['/usr/bin/xcrun', 'swiftc', str(source), '-o', str(temporary)]
    )
    try:
        result = subprocess.run(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=90)
    except (OSError, subprocess.TimeoutExpired):
        raise AndroidScanError('Apple Vision OCR could not be prepared.') from None
    if result.returncode != 0 or not temporary.is_file():
        temporary.unlink(missing_ok=True)
        raise AndroidScanError('Apple Vision OCR could not be prepared.')
    temporary.chmod(0o700)
    os.replace(temporary, binary)
    return binary


def recognize(path: Path) -> list[dict]:
    binary = _ensure_vision_binary()
    try:
        result = subprocess.run(
            [str(binary), str(path)],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=45,
        )
        observations = json.loads(result.stdout) if result.returncode == 0 else None
    except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError):
        observations = None
    if not isinstance(observations, list):
        raise AndroidScanError('Local OCR failed. The screenshot was retained for review.')
    return observations


def recognize_detail(path: Path) -> list[dict]:
    """Upscale the validated right-side text panel before local OCR."""
    with Image.open(path) as source:
        width, height = source.size
        left, top = int(width * 0.695), int(height * 0.14)
        right, bottom = int(width * 0.985), int(height * 0.84)
        detail = source.crop((left, top, right, bottom)).resize(((right - left) * 2, (bottom - top) * 2))
        detail = ImageEnhance.Contrast(detail).enhance(1.15)
        with tempfile.NamedTemporaryFile(suffix='.png') as stream:
            detail.save(stream, format='PNG')
            stream.flush()
            observations = recognize(Path(stream.name))
    horizontal = (right - left) / width
    vertical = (bottom - top) / height
    bottom_origin = 1 - bottom / height
    for item in observations:
        item['x'] = left / width + item['x'] * horizontal
        item['y'] = bottom_origin + item['y'] * vertical
        item['width'] *= horizontal
        item['height'] *= vertical
    return observations


def _text(value: str) -> str:
    value = unicodedata.normalize('NFKC', value)
    return re.sub(r'\s+', ' ', value.replace('•', ' ').replace('·', ' ')).strip()


STAT_ALIASES = {
    'ANOMALY PROFICIENCY': 'Anomaly Proficiency',
    'ANOMALY MASTERY': 'Anomaly Mastery',
    'PHYSICAL DMG BONUS': 'Physical DMG',
    'PHYSICAL DMG': 'Physical DMG',
    'FIRE DMG BONUS': 'Fire DMG',
    'FIRE DMG': 'Fire DMG',
    'ICE DMG BONUS': 'Ice DMG',
    'ICE DMG': 'Ice DMG',
    'ELECTRIC DMG BONUS': 'Electric DMG',
    'ELECTRIC DMG': 'Electric DMG',
    'ETHER DMG BONUS': 'Ether DMG',
    'ETHER DMG': 'Ether DMG',
    'WIND DMG BONUS': 'Wind DMG',
    'WIND DMG': 'Wind DMG',
    'ENERGY REGEN': 'Energy Regen',
    'PEN RATIO': 'PEN Ratio',
    'CRIT RATE': 'CRIT Rate',
    'CRIT DMG': 'CRIT DMG',
    'CRIT DG': 'CRIT DMG',
    'IMPACT': 'Impact',
    'PEN': 'PEN',
    'ATK': 'ATK',
    'DEF': 'DEF',
    'HP': 'HP',
}

STAT_TYPES = {
    ('HP', False): 11103,
    ('HP', True): 11102,
    ('ATK', False): 12103,
    ('ATK', True): 12102,
    ('DEF', False): 13103,
    ('DEF', True): 13102,
    ('Impact', True): 12202,
    ('CRIT Rate', True): 20103,
    ('CRIT DMG', True): 21103,
    ('Anomaly Mastery', True): 31402,
    ('Anomaly Proficiency', False): 31203,
    ('PEN Ratio', True): 23103,
    ('Energy Regen', True): 30502,
    ('PEN', False): 23203,
    ('Physical DMG', True): 31503,
    ('Fire DMG', True): 31603,
    ('Ice DMG', True): 31703,
    ('Electric DMG', True): 31803,
    ('Ether DMG', True): 31903,
    ('Wind DMG', True): 32303,
}

SUBSTAT_UNITS = {
    'S': {
        11103: 112,
        11102: 3,
        12103: 19,
        12102: 3,
        13103: 15,
        13102: 4.8,
        20103: 2.4,
        21103: 4.8,
        31203: 9,
        23203: 9,
    },
    'A': {
        11103: 75,
        11102: 2,
        12103: 13,
        12102: 2,
        13103: 10,
        13102: 3.2,
        20103: 1.6,
        21103: 3.2,
        31203: 6,
        23203: 6,
    },
    'B': {
        11103: 37,
        11102: 1,
        12103: 6,
        12102: 1,
        13103: 5,
        13102: 1.6,
        20103: 0.8,
        21103: 1.6,
        31203: 3,
        23203: 3,
    },
}

MAIN_START_STEP = {
    'S': {
        11103: (550, 110),
        12103: (79, 15.8),
        13103: (46, 9.2),
        11102: (7.5, 1.5),
        12102: (7.5, 1.5),
        13102: (12, 2.4),
        20103: (6, 1.2),
        21103: (12, 2.4),
        31203: (23, 4.6),
        31503: (7.5, 1.5),
        31603: (7.5, 1.5),
        31703: (7.5, 1.5),
        31803: (7.5, 1.5),
        31903: (7.5, 1.5),
        32303: (7.5, 1.5),
        23103: (6, 1.2),
        12202: (4.5, 0.9),
        31402: (7.5, 1.5),
        30502: (15, 3),
    },
    'A': {
        11103: (367, 91.75),
        12103: (53, 13.25),
        13103: (31, 7.75),
        11102: (5, 1.25),
        12102: (5, 1.25),
        13102: (8, 2),
        20103: (4, 1),
        21103: (8, 2),
        31203: (15, 3.75),
        31503: (5, 1.25),
        31603: (5, 1.25),
        31703: (5, 1.25),
        31803: (5, 1.25),
        31903: (5, 1.25),
        32303: (5, 1.25),
        23103: (4, 1),
        12202: (3, 0.75),
        31402: (5, 1.25),
        30502: (10, 2.5),
    },
    'B': {
        11103: (183, 61),
        12103: (26, 8.666666667),
        13103: (15, 5),
        11102: (2.5, 0.833333333),
        12102: (2.5, 0.833333333),
        13102: (4, 1.333333333),
        20103: (2, 0.666666667),
        21103: (4, 1.333333333),
        31203: (7, 2.555555556),
        31503: (2.5, 0.833333333),
        31603: (2.5, 0.833333333),
        31703: (2.5, 0.833333333),
        31803: (2.5, 0.833333333),
        31903: (2.5, 0.833333333),
        32303: (2.5, 0.833333333),
        23103: (2, 0.666666667),
        12202: (1.5, 0.5),
        31402: (2.5, 0.833333333),
        30502: (5, 1.666666667),
    },
}

RANK_MAX_LEVEL = {'S': 15, 'A': 12, 'B': 9}
# One roll at creation plus every +3 upgrade landing on the same substat.
RANK_ROLL_CAP = {rank: 1 + level // 3 for rank, level in RANK_MAX_LEVEL.items()}

SLOT_MAINS = {
    1: {11103},
    2: {12103},
    3: {13103},
    4: {11102, 12102, 13102, 20103, 21103, 31203},
    5: {11102, 12102, 13102, 23103, 31503, 31603, 31703, 31803, 31903, 32303},
    6: {11102, 12102, 13102, 12202, 31402, 30502},
}


def _number_token(value: str) -> tuple[float, bool, str] | None:
    candidate = value.replace(',', '').replace('O', '0').replace('o', '0')
    matches = list(re.finditer(r'(?<![A-Za-z])\+?\s*(\d+(?:[.,]\d+)?)\s*(%)?', candidate))
    if not matches:
        return None
    # The mobile detail panel renders an orange upgrade marker before the
    # right-aligned value (for example, "PEN +1 18"). The value is last.
    match = matches[-1]
    number = float(match.group(1).replace(',', '.'))
    percent = bool(match.group(2))
    formatted = f'{number:g}{"%" if percent else ""}'
    return number, percent, formatted


UPGRADE_MARKER = re.compile(r'\s*\+\s*([0-5])\b')


def _stat_label(line: str) -> tuple[str, str, str] | None:
    """Split a line around its longest stat alias: (alias, before, after)."""
    upper = _text(line).upper().replace('DAMAGE', 'DMG')
    for alias in sorted(STAT_ALIASES, key=len, reverse=True):
        if re.search(rf'\b{re.escape(alias)}\b', upper):
            start = upper.find(alias)
            return alias, upper[:start], upper[start + len(alias) :]
    return None


def _parse_stat(line: str) -> dict | None:
    label = _stat_label(line)
    if label is None:
        return None
    alias, before, after = label
    token = _number_token(after) or _number_token(before)
    if not token:
        return None
    value, percent, formatted = token
    name = STAT_ALIASES[alias]
    stat_type = STAT_TYPES.get((name, percent))
    if stat_type is None:
        return None
    upgrade = UPGRADE_MARKER.match(after)
    return {
        'name': name,
        'type': stat_type,
        'value': formatted,
        '_number': value,
        **({'_upgrades': int(upgrade.group(1))} if upgrade else {}),
    }


def _awaits_value(line: str) -> bool:
    """A stat label, at most followed by its upgrade marker, with no value."""
    label = _stat_label(line)
    if label is None:
        return False
    _, before, after = label
    marker = UPGRADE_MARKER.match(after)
    return _number_token(before) is None and _number_token(after[marker.end() if marker else 0 :]) is None


def _bare_value(line: str) -> bool:
    candidate = line.replace(',', '').replace('O', '0').replace('o', '0')
    return re.fullmatch(r'\d+(?:\.\d+)?\s*%?', candidate) is not None


def _ocr_lines(observations: list[dict]) -> tuple[list[str], bool]:
    positioned = [item for item in observations if all(isinstance(item.get(key), (int, float)) for key in ('x', 'y'))]
    detail = [item for item in positioned if item['x'] >= 0.70 and 0.17 <= item['y'] <= 0.82]
    selected = detail if len(detail) >= 6 else observations
    if selected is observations:
        return [_text(str(item.get('text', ''))) for item in selected if _text(str(item.get('text', '')))], False
    groups = []
    for item in sorted(selected, key=lambda value: (-value['y'], value['x'])):
        if not groups or abs(groups[-1][0] - item['y']) > 0.018:
            groups.append([item['y'], [item]])
        else:
            groups[-1][1].append(item)
    lines = [
        _text(' '.join(str(item.get('text', '')) for item in sorted(group, key=lambda value: value['x'])))
        for _, group in groups
    ]
    return [line for line in lines if line], True


@lru_cache(maxsize=1)
def _historical_sets() -> tuple[dict, ...]:
    sets = {}
    for path in sorted((ROOT / 'data/imports').glob('*.json')):
        try:
            archive = json.loads(path.read_text())
        except (OSError, json.JSONDecodeError):
            continue
        for entry in archive.get('agents', []):
            for disc in entry.get('build', {}).get('discs', []):
                effect = disc.get('set_effect') or {}
                if effect.get('name'):
                    sets[effect['name']] = {
                        'effect': effect,
                        'slots': {},
                        'icon': disc.get('icon', ''),
                    }
    return tuple({'name': name, **value} for name, value in sets.items())


def _catalog(source: dict) -> tuple[list[dict], list[dict]]:
    sets = {
        name: {
            'effect': {
                'id': set_id,
                'name': name,
                'two_piece_description': two_piece,
                'four_piece_description': '',
            },
            'slots': {},
            'icon': '',
        }
        for set_id, (name, two_piece) in KNOWN_SETS.items()
    }
    for item in _historical_sets():
        sets[item['name']] = {key: item[key] for key in ('effect', 'slots', 'icon')}
    equipped = []
    for entry in source.get('agents', []):
        agent = entry.get('build', entry)
        for disc in agent.get('discs', []):
            effect = disc.get('set_effect') or {}
            name = effect.get('name')
            if name:
                current = sets.setdefault(name, {'effect': effect, 'slots': {}, 'icon': disc.get('icon', '')})
                current['effect'] = effect
                current['icon'] = disc.get('icon', current['icon'])
                current['slots'][disc.get('position')] = disc
            equipped.append({'agentId': agent.get('id'), 'agentName': agent.get('name'), 'disc': disc})
    return [{'name': name, **value} for name, value in sets.items()], equipped


def _best_set(lines: list[str], sets: list[dict]) -> tuple[dict | None, str, float]:
    best = (None, '', 0.0)
    candidates = [*lines, *(f'{first} {second}' for first, second in zip(lines, lines[1:]))]
    for line in candidates:
        plain = re.sub(r'[^A-Za-z0-9 ]', ' ', line).strip().casefold()
        for item in sets:
            name = re.sub(r'[^A-Za-z0-9 ]', ' ', item['name']).strip().casefold()
            aliases = [name]
            if item['name'] == 'Yunkui Tales':
                aliases.append('yunkul tales')
            score = max(1.0 if alias in plain else SequenceMatcher(None, alias, plain).ratio() for alias in aliases)
            if score > best[2]:
                best = (item, line, score)
    return best


def _slot(line: str) -> int | None:
    # Vision sometimes reads the closing bracket as another "1" ("[11").
    bracket = re.search(r'[\[(]\s*([1-6])(?:\s*[\])1Il])?', line)
    if bracket:
        return int(bracket.group(1))
    surrounded = re.search(r'\b1([1-6])1\s*$', line)
    if surrounded:
        return int(surrounded.group(1))
    roman = re.search(r'\b(VI|IV|V|III|II|I)\b', line.upper())
    if roman:
        return {'I': 1, 'II': 2, 'III': 3, 'IV': 4, 'V': 5, 'VI': 6}[roman.group(1)]
    return None


def _level(lines: list[str]) -> tuple[int | None, int | None]:
    for line in lines:
        if not re.search(r'(?i)level|lv\.?|\+\s*\d', line):
            continue
        match = re.search(r'(?:LEVEL|LV\.?)?\s*\+?\s*(\d{1,2})(?:\s*/\s*(9|12|15))?', line.upper())
        if match:
            return int(match.group(1)), int(match.group(2)) if match.group(2) else None
    return None, None


def _rarity(lines: list[str], maximum: int | None) -> str | None:
    for line in lines:
        match = re.search(r'\b([SAB])\s*(?:RANK|GRADE|RARITY)\b|\b(?:RANK|GRADE|RARITY)\s*([SAB])\b', line.upper())
        if match:
            return match.group(1) or match.group(2)
    return {15: 'S', 12: 'A', 9: 'B'}.get(maximum)


def _owner(lines: list[str], agents: list[dict]) -> tuple[int | None, str | None, float]:
    candidates = []
    for line in lines:
        if re.search(r'(?i)equipped|worn|agent', line):
            candidates.append(line)
    best = (None, None, 0.0)
    for line in candidates:
        plain = line.casefold()
        for agent in agents:
            name = str(agent.get('name', ''))
            score = 1.0 if name.casefold() in plain else SequenceMatcher(None, name.casefold(), plain).ratio()
            if score > best[2]:
                best = (agent.get('id'), name, score)
    return best


def _main_expected(rarity: str, stat_type: int, level: int) -> float | None:
    rule = MAIN_START_STEP.get(rarity, {}).get(stat_type)
    return rule[0] + rule[1] * level if rule else None


def _near(actual: float, expected: float, percent: bool) -> bool:
    if percent:
        return abs(actual - expected) <= 0.11
    # The game truncates fractional flat main-stat progression for display.
    return abs(actual - int(expected + 1e-6)) <= 0.1


def disc_fingerprint(disc: dict) -> str:
    payload = {
        'set': disc['set_effect']['name'],
        'slot': disc['position'],
        'rarity': disc['rarity'],
        'level': disc['level'],
        'main': sorted((stat['type'], stat['value']) for stat in disc['main_properties']),
        'sub': sorted((stat['type'], stat['value']) for stat in disc['properties']),
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def parse_observations(observations: list[dict], source: dict) -> dict:
    catalog, equipped = _catalog(source)
    lines, detail_layout = _ocr_lines(observations)
    issues = []
    warnings = []
    matched_set, set_line, set_score = _best_set(lines, catalog)
    if not matched_set or set_score < 0.72:
        issues.append('The Drive Disc set name could not be matched to the HoYoLAB catalog.')
    elif set_score < 0.90:
        warnings.append(f'The set name was fuzzy-matched to {matched_set["name"]}.')
    slot = _slot(set_line) if set_line else None
    if slot is None:
        for line in lines:
            slot = _slot(line)
            if slot:
                break
            if re.search(r'(?i)slot|partition', line):
                slot = next((int(x) for x in re.findall(r'[1-6]', line)), None)
            if slot:
                break
    if slot is None:
        issues.append('The Drive Disc slot could not be read.')
    level, maximum = _level(lines)
    rarity = _rarity(lines, maximum)

    # Vision can return a right-aligned value as its own line. Reattach it only
    # to a label with no value of its own, so a value whose '%' was not read
    # stays unparsed instead of taking the next substat's value.
    joined = []
    for index, line in enumerate(lines):
        following = lines[index + 1] if index + 1 < len(lines) else ''
        joined.append(f'{line} {following}' if _awaits_value(line) and _bare_value(following) else line)
    stats = []
    for line in joined:
        stat = _parse_stat(line)
        if stat and not any(
            existing['type'] == stat['type'] and existing['value'] == stat['value'] for existing in stats
        ):
            stats.append(stat)
    main = stats[0] if stats else None
    properties = stats[1:5]
    if main and (rarity is None or level is None):
        progression = [
            (rank, candidate_level)
            for rank, cap in (('S', 15), ('A', 12), ('B', 9))
            for candidate_level in range(cap + 1)
            if (rarity is None or rarity == rank)
            and (level is None or level == candidate_level)
            and (maximum is None or maximum == cap)
            and (expected := _main_expected(rank, main['type'], candidate_level)) is not None
            and _near(main['_number'], expected, main['value'].endswith('%'))
        ]
        if len(progression) == 1:
            rarity, level = progression[0]
    if level is None or level < 0 or level > 15:
        issues.append('The enhancement level could not be read or inferred from the main stat.')
    if rarity is None:
        issues.append('The rarity could not be read or inferred from the stat progression.')
    elif maximum is not None and maximum != RANK_MAX_LEVEL[rarity]:
        issues.append('The rarity and maximum enhancement level disagree.')
    elif level is not None and level > RANK_MAX_LEVEL[rarity]:
        issues.append(f'+{level} exceeds the {rarity}-rank maximum of +{RANK_MAX_LEVEL[rarity]}.')
    if main is None:
        issues.append('The main stat and value could not be read.')
    if len(properties) < 3:
        issues.append('Fewer than three substats were read.')
    elif level is not None and level >= 3 and len(properties) != 4:
        # A three-substat disc gains its fourth substat at +3, so a missing
        # substat (for example, a value whose '%' was not read) cannot pass.
        issues.append('A disc at +3 or higher must show four substats.')
    if slot and main and main['type'] not in SLOT_MAINS[slot]:
        issues.append('The main stat is impossible for this slot.')
    if main and any(stat['type'] == main['type'] for stat in properties):
        issues.append('A substat duplicates the main stat.')
    if len({stat['type'] for stat in properties}) != len(properties):
        issues.append('The OCR result contains duplicate substats.')

    if rarity and level is not None and main:
        expected = _main_expected(rarity, main['type'], level)
        if expected is None or not _near(main['_number'], expected, main['value'].endswith('%')):
            issues.append('The main-stat value is impossible for this rarity and level.')
    if rarity:
        for stat in properties:
            unit = SUBSTAT_UNITS.get(rarity, {}).get(stat['type'])
            rolls = round(stat['_number'] / unit) if unit else 0
            if (
                not unit
                or not 1 <= rolls <= RANK_ROLL_CAP[rarity]
                or not _near(stat['_number'], unit * rolls, stat['value'].endswith('%'))
            ):
                issues.append(f'{stat["name"]} has an impossible substat value for {rarity}-rank.')
            else:
                stat['rolls'] = rolls
                upgrades = stat.pop('_upgrades', 0 if detail_layout else None)
                if upgrades is not None:
                    if rolls != upgrades + 1:
                        issues.append(f'{stat["name"]} value disagrees with its observed +{upgrades} upgrade marker.')
                    stat['upgrades'] = upgrades
    if level is not None and 0 <= level <= 15 and len(properties) >= 3 and all('rolls' in stat for stat in properties):
        upgrades = level // 3
        total = sum(stat['rolls'] for stat in properties)
        # Discs start with four substats, or three plus a fourth added by the
        # first upgrade; every other upgrade adds one roll to an existing one.
        allowed = {3} if len(properties) == 3 else {4 + upgrades, *((3 + upgrades,) if upgrades else ())}
        if total not in allowed:
            expected = ' or '.join(str(value) for value in sorted(allowed))
            issues.append(f'The substats show {total} rolls, but a +{level} disc has {expected}.')
        for stat in properties:
            if stat['rolls'] > 1 + upgrades:
                issues.append(f'{stat["name"]} shows more rolls than a +{level} disc allows.')

    confidences = [
        float(item.get('confidence', 0)) for item in observations if isinstance(item.get('confidence'), (int, float))
    ]
    confidence = sum(confidences) / len(confidences) if confidences else 0
    if confidence < 0.60:
        warnings.append('OCR confidence is low; compare every value with the screenshot.')

    disc = None
    owner_id, owner_name, owner_score = _owner(lines, [entry.get('build', entry) for entry in source.get('agents', [])])
    if owner_score < 0.84:
        owner_id = owner_name = None
    if not issues and matched_set and slot and rarity and level is not None and main:
        template = matched_set['slots'].get(slot, {})
        rarity_offset = {'S': 40, 'A': 30, 'B': 20}[rarity]
        for stat in [main, *properties]:
            stat.pop('_number', None)
            stat.pop('_upgrades', None)
        disc = {
            'id': template.get('id', int(matched_set['effect']['id']) + rarity_offset + slot),
            'position': slot,
            'level': level,
            'name': template.get('name', f'{matched_set["name"]} [{slot}]'),
            'icon': template.get('icon', matched_set.get('icon', '')),
            'rarity': rarity,
            'main_properties': [main],
            'properties': properties,
            'set_effect': matched_set['effect'],
        }
    return {
        'disc': disc,
        'issues': list(dict.fromkeys(issues)),
        'warnings': list(dict.fromkeys(warnings)),
        'confidence': round(confidence, 4),
        'observedRolls': bool(disc and detail_layout),
        'equippedOwner': {'agentId': owner_id, 'name': owner_name} if owner_id else None,
        'lineCount': len(lines),
    }


def parse_screenshot(path: Path, source: dict) -> dict:
    detail = recognize_detail(path)
    primary = parse_observations(detail, source)
    if not primary['issues'] and not primary['warnings']:
        return primary
    full = recognize(path)
    secondary = parse_observations(full, source)
    hybrid = parse_observations(
        [item for item in full if item.get('y', 0) > 0.55] + [item for item in detail if item.get('y', 0) <= 0.55],
        source,
    )
    return min(
        (primary, secondary, hybrid),
        key=lambda result: (len(result['issues']), len(result['warnings'])),
    )


def _session_path(session_id: str) -> Path:
    if not SESSION_PATTERN.fullmatch(session_id):
        raise AndroidScanError('Invalid Android scan session.')
    return SCAN_ROOT / session_id / 'session.json'


def _load_session(session_id: str) -> dict:
    path = _session_path(session_id)
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        raise AndroidScanError('The Android scan session is no longer available.') from None
    except (OSError, json.JSONDecodeError):
        raise AndroidScanError('The Android scan session could not be read.') from None


def _save_session(session: dict) -> None:
    path = _session_path(session['id'])
    for directory in (SCAN_ROOT, path.parent):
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
    for path in SCAN_ROOT.glob('*/session.json'):
        try:
            session = json.loads(path.read_text())
        except (OSError, json.JSONDecodeError):
            continue
        if session.get('status') in {'capturing', 'running', 'reviewing', 'failed'}:
            recoverable.append((path.stat().st_mtime_ns, session.get('id')))
    return {
        'adb': {'installed': bool(adb_executable())},
        'devices': list_devices(),
        'ocr': ocr_status(),
        'automation': {
            'available': True,
            'reason': 'Validated for the 2340×1080 English landscape inventory layout.',
        },
        'recoverableSessionId': max(recoverable)[1] if recoverable else None,
    }


def _storage_count(observations: list[dict]) -> int | None:
    for item in observations:
        match = re.search(r'Drive Disc Storage\s*\[\s*(\d+)\s*/\s*3000\s*\]', str(item.get('text', '')), re.I)
        if match:
            return int(match.group(1))
    return None


def _storage_count_in(data: bytes) -> int | None:
    """OCR one inventory screenshot for its Drive Disc Storage count."""
    with tempfile.NamedTemporaryFile(suffix='.png') as stream:
        stream.write(data)
        stream.flush()
        return _storage_count(recognize(Path(stream.name)))


def create_session(
    serial: str,
    scope: str,
    filters: str,
    source: dict,
    mode: str = 'manual-selection',
    source_hash: str | None = None,
) -> dict:
    if scope not in {'all', 'filtered'}:
        raise AndroidScanError('Choose all visible inventory or a filtered scan scope.')
    if mode not in {'manual-selection', 'automatic-2340x1080'}:
        raise AndroidScanError('Choose manual capture or the validated automatic layout.')
    if not isinstance(filters, str) or len(filters) > 500:
        raise AndroidScanError('The filter description is too long.')
    device = _device(serial)
    if not ocr_status()['ready']:
        raise AndroidScanError(ocr_status()['message'])
    session_id = uuid.uuid4().hex
    automatic = mode == 'automatic-2340x1080'
    overview = expected_count = None
    if automatic:
        if scope != 'all' or filters.strip().casefold() not in {'', 'none', 'none recorded'}:
            raise AndroidScanError('Complete automatic traversal requires all inventory with no active filters.')
        overview, dimensions = capture_png(serial)
        if dimensions != AUTOMATIC_PROFILE['dimensions']:
            raise AndroidScanError('Automatic traversal supports only the calibrated 2340×1080 layout.')
        # The end of the traversal reads the count again from its final screen.
        expected_count = _storage_count_in(overview)
        if expected_count is None or not 1 <= expected_count <= 3000:
            raise AndroidScanError('The Drive Disc Storage count could not be verified from the inventory screen.')
    session = {
        'version': 1,
        'id': session_id,
        'uid': str(source['uid']),
        'createdAt': now(),
        'updatedAt': now(),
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


def _substat_rolls(stat: dict, rarity: str) -> float | None:
    if type(stat.get('rolls')) is int:
        return stat['rolls']
    unit = SUBSTAT_UNITS.get(rarity, {}).get(stat.get('type'))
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
    _, equipped = _catalog(source)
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
        raise ScanStopped('This Android scan is no longer accepting captures.')
    capture_id = uuid.uuid4().hex[:16]
    directory = _session_path(session_id).parent / 'captures'
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = directory / f'{capture_id}.png'
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'wb') as stream:
        stream.write(data)
    # OCR runs without the session lock so cancel, review, and accept stay
    # responsive; the session is reloaded and re-checked before saving.
    parsed = parse_screenshot(path, source)
    reconciliation = _reconciliation(parsed, source)
    with _session_lock(session_id):
        session = _load_session(session_id)
        if session['status'] != expected_status or _cancel_event(session_id).is_set():
            path.unlink(missing_ok=True)
            raise ScanStopped('This Android scan is no longer accepting captures.')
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
            'capturedAt': now(),
            'dimensions': {'width': dimensions[0], 'height': dimensions[1]},
            'screenSignature': signature,
            'sourceHash': source_hash,
            **parsed,
            'reconciliation': reconciliation,
            'included': parsed['disc'] is not None and not parsed['issues'],
        }
        session['items'].append(item)
        _flag_conflicts(session['items'])
        session['updatedAt'] = now()
        if expected_status == 'capturing':
            session['message'] = (
                'Capture saved locally. Select the next disc on the phone or review and accept this partial scan.'
            )
        _save_session(session)
        return public_session(session)


def capture_item(session_id: str, source: dict, source_hash: str | None = None) -> dict:
    session = _load_session(session_id)
    if session['status'] != 'capturing' or session['scope']['mode'] != 'manual-selection':
        raise AndroidScanError('This Android scan is not accepting manual captures.')
    if str(source['uid']) != session['uid']:
        raise AndroidScanError('The active ZZZ account changed during the Android scan.')
    data, dimensions, signature = stable_capture(session['serial'])
    return _append_capture(session_id, source, source_hash, 'capturing', data, dimensions, signature)


def review_item(session_id: str, capture_id: str, decision: str) -> dict:
    if not CAPTURE_PATTERN.fullmatch(capture_id):
        raise AndroidScanError('Invalid Android capture.')
    with _session_lock(session_id):
        session = _load_session(session_id)
        if session['status'] in TERMINAL_STATUSES:
            raise AndroidScanError('This Android scan has already ended.')
        item = next((value for value in session['items'] if value['id'] == capture_id), None)
        if not item:
            raise AndroidScanError('The Android capture is no longer available.')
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
            raise AndroidScanError('Choose one of the reviewed reconciliation options.')
        if decision != 'exclude' and (item['issues'] or not item['disc']):
            raise AndroidScanError(
                'A result with validation issues cannot be included. Select the disc again and recapture it.'
            )
        reconciliation['decision'] = decision
        reconciliation['reviewRequired'] = False
        reconciliation['reviewed'] = True
        item['included'] = decision != 'exclude'
        session['updatedAt'] = now()
        _save_session(session)
        return public_session(session)


def _ensure_running(session_id: str) -> dict:
    """Stop the worker before any further phone input once a scan has ended."""
    session = _load_session(session_id)
    if _cancel_event(session_id).is_set() or session['status'] != 'running':
        raise ScanStopped('The automatic Android scan is no longer running.')
    return session


def _automatic_selected_capture(
    session_id: str, serial: str, row: int, column: int
) -> tuple[bytes, tuple[int, int], str]:
    dimensions = AUTOMATIC_PROFILE['dimensions']
    _ensure_running(session_id)
    tap(serial, AUTOMATIC_PROFILE['columns'][column], AUTOMATIC_PROFILE['rows'][row], dimensions)
    for _ in range(3):
        time.sleep(0.18)
        data, captured_dimensions = capture_png(serial)
        if _selected_cell(data) == (row, column):
            signature, _ = _screen_signature(data)
            return data, captured_dimensions, signature
    raise AndroidScanError('The selected grid cell could not be confirmed; traversal stopped safely.')


def _automatic_swipe(session_id: str, serial: str, start, end, duration: int, dimensions: tuple[int, int]) -> None:
    _ensure_running(session_id)
    swipe(serial, start, end, duration, dimensions)


def _return_to_first_row(session_id: str, serial: str) -> tuple[tuple[int, int], tuple[int, int]]:
    """Swipe toward the first row until two swipes in a row leave the thumb in place.

    Where the thumb rests at the first row depends on its length, and so on the
    inventory size; the first row is where the list refuses to move further. A
    swipe the game ignored would look the same, so a false start is caught later
    when the list runs out before the expected number of row scrolls.
    """
    data, dimensions = capture_png(serial)
    span = _scroll_thumb(data)
    settled = 0
    # Each swipe moves about two rows: enough for every inventory whose
    # scrollbar can still resolve single rows (MIN_THUMB_STEP).
    for _ in range(60):
        _automatic_swipe(session_id, serial, (900, 320), (900, 760), 1000, dimensions)
        time.sleep(0.35)
        data, dimensions = capture_png(serial)
        following = _scroll_thumb(data)
        movement = sum(following) / 2 - sum(span) / 2
        if movement > THUMB_NOISE:
            raise AndroidScanError('The inventory moved away from its first row.')
        resized = abs((following[1] - following[0]) - (span[1] - span[0])) > THUMB_NOISE
        settled = 0 if movement < -THUMB_NOISE or resized else settled + 1
        span = following
        if settled == 2:
            return dimensions, span
    raise AndroidScanError('The first inventory row could not be verified.')


def _same_panel(first: bytes, second: bytes) -> bool:
    return _difference(_screen_signature(first)[1], _screen_signature(second)[1]) <= 1.5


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
    dimensions = AUTOMATIC_PROFILE['dimensions']
    _ensure_running(session_id)
    tap(serial, AUTOMATIC_PROFILE['columns'][cell[1]], AUTOMATIC_PROFILE['rows'][cell[0]], dimensions)
    frames = []
    for _ in range(3):
        time.sleep(0.18)
        frames.append(capture_png(serial)[0])
    if any(_selected_cell(frame) == cell for frame in frames):
        return f'a disc follows the last of the {expected} counted, so the storage count was misread'
    if _selected_cell(frames[-1]) != last or not _same_panel(frames[-1], last_data):
        return (
            'tapping the cell after the last counted disc changed the selection, so the end of the list is unconfirmed'
        )
    return None


def _automatic_progress(session_id: str, message: str) -> None:
    with _session_lock(session_id):
        session = _load_session(session_id)
        if session['status'] == 'running':
            session['progress'] = len(session['items'])
            session['message'] = message
            session['updatedAt'] = now()
            _save_session(session)


def _automatic_failed(session_id: str, message: str) -> None:
    with _session_lock(session_id):
        session = _load_session(session_id)
        if session['status'] == 'running':
            session['status'] = 'failed'
            session['scope']['coverage'] = 'partial'
            session['scope']['coverageVerified'] = False
            session['progress'] = len(session['items'])
            session['message'] = message
            session['updatedAt'] = now()
            _save_session(session)


def run_automatic_scan(session_id: str, source: dict, source_hash: str | None = None) -> None:
    """Traverse only the calibrated inventory grid; safe to run in a worker thread."""
    try:
        session = _ensure_running(session_id)
        if session['scope']['mode'] != 'automatic-2340x1080':
            raise AndroidScanError('The automatic Android scan is not active.')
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
            _append_capture(session_id, source, source_hash, 'running', *capture)
            last_data = capture[0]
            _automatic_progress(session_id, f'Captured {index + 1} of {expected}; coverage is not yet verified.')

        captured = initial
        for scroll_index in range(max(0, total_rows - 3)):
            start, end, duration = AUTOMATIC_PROFILE['scroll']
            _automatic_swipe(session_id, serial, start, end, duration, dimensions)
            time.sleep(0.35)
            data, dimensions = capture_png(serial)
            positions.append(_thumb_position(data, length))
            failure = _row_scroll_failure(positions, length)
            if failure:
                raise AndroidScanError(
                    f'Row continuity failed after {captured} captures: {failure}. The scan remains partial.'
                )
            remaining = min(7, expected - captured)
            for column in range(remaining):
                capture = _automatic_selected_capture(session_id, serial, 2, column)
                _append_capture(session_id, source, source_hash, 'running', *capture)
                last_data = capture[0]
                captured += 1
                _automatic_progress(
                    session_id,
                    f'Captured {captured} of {expected}; verified row {scroll_index + 4} of {total_rows}.',
                )

        # End-of-list gates. Each failure is recorded and leaves the scan
        # partial; the phone is only touched again while the end still holds.
        failures = []
        start, end, duration = AUTOMATIC_PROFILE['scroll']
        _automatic_swipe(session_id, serial, start, end, duration, dimensions)
        time.sleep(0.35)
        final_data, _ = capture_png(serial)
        last, following = _end_cells(expected)
        end_verified = abs(_thumb_position(final_data, length) - positions[-1]) <= THUMB_NOISE
        if not end_verified:
            failures.append('one more scroll moved the list past the expected final row')
        # The scrollbar alone cannot see a one-row move once rows are only a
        # few pixels apart, but the selection border moves with its disc.
        held = _selected_cell(final_data) == last and _same_panel(final_data, last_data)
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
            recount = _storage_count_in(final_data)
        except AndroidScanError:
            recount = None
        if recount != expected:
            failures.append(
                f'the storage count read {expected} before traversal but {recount} after it'
                if recount is not None
                else 'the storage count could not be read again after traversal'
            )

        with _session_lock(session_id):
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
            session['updatedAt'] = now()
            session['message'] = (
                f'Captured and validated all {expected} discs; the first row, every row, the end of the list, '
                'and a second storage count read are verified.'
                if verified
                else f'Traversal reached {len(items)} captures, but {"; ".join(failures)}. '
                'Treat this scan as partial; it cannot remove existing inventory.'
            )
            _save_session(session)
    except ScanStopped:
        return
    except AndroidScanError as error:
        _automatic_failed(session_id, str(error))
    except Exception:
        _automatic_failed(session_id, 'Automatic traversal stopped unexpectedly; existing inventory is unchanged.')


def cancel_session(session_id: str) -> dict:
    with _session_lock(session_id):
        session = _load_session(session_id)
        if session['status'] == 'accepted':
            raise AndroidScanError('An accepted Android scan cannot be cancelled.')
        # Set while holding the lock so a worker never sees an uncancelled
        # session after this returns.
        _cancel_event(session_id).set()
        session['status'] = 'cancelled'
        session['updatedAt'] = now()
        session['message'] = (
            'Scan cancelled. Its local screenshots remain available for review and were not added to inventory.'
        )
        _save_session(session)
        return public_session(session)


def _equipped_from_decision(item: dict) -> dict | None:
    decision = item['reconciliation']['decision'] or ''
    match = re.search(r'(?:^|:)equipped:(\d+):([1-6])$', decision)
    if match:
        agent, slot = match.groups()
        return {'agentId': int(agent), 'slot': int(slot), 'match': 'reviewed'}
    return None


def accept_session(session_id: str, source: dict, source_hash: str | None, commit) -> dict:
    """Merge included captures into `source` and mark the session accepted.

    `commit(snapshot)` must validate and persist the merged snapshot, returning
    the stored version. It runs before the session is marked accepted, so a
    rejected snapshot leaves the scan available to fix and accept again.
    """
    with _session_lock(session_id):
        session = _load_session(session_id)
        if session['status'] not in {'capturing', 'reviewing', 'failed'}:
            raise AndroidScanError('This Android scan has already ended.')
        if str(source['uid']) != session['uid']:
            raise AndroidScanError('The active ZZZ account changed during the Android scan.')
        if _refresh_reconciliation(session, source, source_hash):
            session['updatedAt'] = now()
            session['message'] = 'Builds changed during the scan. Review the updated matches, then accept again.'
            _save_session(session)
            raise AndroidScanError(session['message'])
        selected = [item for item in session['items'] if item.get('included')]
        if not selected:
            raise AndroidScanError('Capture and include at least one validated Drive Disc before accepting the scan.')
        for item in selected:
            if item['issues'] or not item['disc']:
                raise AndroidScanError('Exclude or recapture every result with validation issues before accepting.')
            if item['reconciliation']['reviewRequired'] or not item['reconciliation']['decision']:
                raise AndroidScanError('Resolve every ambiguous duplicate or equipped match before accepting.')
        existing_decisions = [
            item['reconciliation']['decision'].split(':')[1]
            for item in selected
            if item['reconciliation']['decision'].startswith('existing:')
        ]
        if len(existing_decisions) != len(set(existing_decisions)):
            raise AndroidScanError('Two captures cannot update the same physical Drive Disc.')

        inventory = source.get('discInventory') or {'version': 1, 'items': []}
        inventory = json.loads(json.dumps(inventory))
        by_id = {item['physicalId']: item for item in inventory['items']}
        observations = {(item['agentId'], item['disc'].get('position')): item['disc'] for item in _catalog(source)[1]}
        accepted_at = now()
        added = updated = 0
        touched = set()
        for item in selected:
            decision = item['reconciliation']['decision']
            physical = None
            if decision.startswith('existing:'):
                physical = by_id.get(decision.split(':')[1])
                if physical is None:
                    raise AndroidScanError('A reviewed inventory match no longer exists.')
                updated += 1
            if physical is None:
                physical_id = uuid.uuid4().hex
                physical = {'physicalId': physical_id, 'firstSeenAt': accepted_at}
                inventory['items'].append(physical)
                by_id[physical_id] = physical
                added += 1
            touched.add(physical['physicalId'])
            equipped = _equipped_from_decision(item)
            needs_review = None
            prior = physical.get('equipped') if decision.startswith('existing:') else None
            if equipped is None and prior is not None:
                observed = observations.get((prior['agentId'], prior['slot']))
                if observed is not None and disc_fingerprint(observed) == disc_fingerprint(item['disc']):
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
            raise AndroidScanError(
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
        raise AndroidScanError('Invalid Android capture.')
    path = _session_path(session_id).parent / 'captures' / f'{capture_id}.png'
    if not path.is_file():
        raise AndroidScanError('The Android screenshot is no longer available.')
    return path
