"""Fixed ADB operations (device listing, screencap, tap, swipe) and screenshot pixel checks."""

from __future__ import annotations

import hashlib
from io import BytesIO
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import time

from PIL import Image, ImageChops, ImageStat

try:
    from scripts import android_common
except ModuleNotFoundError:
    import android_common


PNG_SIGNATURE = b'\x89PNG\r\n\x1a\n'
MAX_SCREENSHOT_BYTES = 30 * 1024 * 1024
AUTOMATIC_PROFILE = {
    'dimensions': (2340, 1080),
    'columns': (385, 558, 730, 903, 1075, 1248, 1421),
    'rows': (330, 550, 770),
    'scroll': ((900, 760), (900, 600), 1000),
}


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
        raise android_common.AndroidScanError('ADB is not installed. Install Android platform-tools and retry.')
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
        raise android_common.AndroidScanError('The Android device did not respond in time.') from None
    except OSError:
        raise android_common.AndroidScanError('ADB could not be started.') from None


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
        raise android_common.AndroidScanError('The selected Android device is no longer connected.')
    device = matches[0]
    if device['state'] == 'unauthorized':
        raise android_common.AndroidScanError('Authorize USB debugging on the selected phone, then retry.')
    if device['state'] != 'device':
        raise android_common.AndroidScanError('The selected Android device is offline or unavailable.')
    return device


def _png_dimensions(data: bytes) -> tuple[int, int]:
    if len(data) < 24 or not data.startswith(PNG_SIGNATURE):
        raise android_common.AndroidScanError('ADB returned an invalid screenshot.')
    width, height = struct.unpack('>II', data[16:24])
    if not (320 <= width <= 10000 and 320 <= height <= 10000):
        raise android_common.AndroidScanError('The Android screenshot has unsupported dimensions.')
    return width, height


def capture_png(serial: str) -> tuple[bytes, tuple[int, int]]:
    _device(serial)
    result = _adb(['-s', serial, 'exec-out', 'screencap', '-p'], timeout=20, binary=True)
    data = result.stdout
    if result.returncode != 0 or not data or len(data) > MAX_SCREENSHOT_BYTES:
        raise android_common.AndroidScanError('Could not capture the Android screen. Check the USB connection.')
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
        raise android_common.AndroidScanError('Automatic traversal supports only the calibrated 2340×1080 layout.')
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
        raise android_common.AndroidScanError('The inventory scrollbar could not be located reliably.')
    return candidates[0][0], candidates[0][-1]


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
        raise android_common.AndroidScanError('No Android screenshot was captured.')
    raise android_common.AndroidScanError('The detail panel did not stabilize. Stop scrolling or animations and retry.')


def tap(serial: str, x: int, y: int, dimensions: tuple[int, int]) -> None:
    width, height = dimensions
    if not (0 <= x < width and 0 <= y < height):
        raise android_common.AndroidScanError('The requested tap is outside the screen.')
    _device(serial)
    result = _adb(['-s', serial, 'shell', 'input', 'tap', str(x), str(y)])
    if result.returncode != 0:
        raise android_common.AndroidScanError('The phone disconnected before the tap completed.')


def swipe(
    serial: str, start: tuple[int, int], end: tuple[int, int], duration_ms: int, dimensions: tuple[int, int]
) -> None:
    width, height = dimensions
    if not 100 <= duration_ms <= 2000 or any(
        x < 0 or y < 0 or x >= width or y >= height for x, y in (*[start], *[end])
    ):
        raise android_common.AndroidScanError('The requested swipe is outside the supported range.')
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
        raise android_common.AndroidScanError('The phone disconnected before the swipe completed.')
