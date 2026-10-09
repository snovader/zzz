"""Local Apple Vision OCR and parsing of the Drive Disc detail panel into a validated disc."""

from __future__ import annotations

from difflib import SequenceMatcher
from functools import lru_cache
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import tempfile
import unicodedata
import uuid

from PIL import Image, ImageEnhance

try:
    from scripts import android_common, disc_rules
except ModuleNotFoundError:
    import android_common
    import disc_rules


def _vision_source() -> Path:
    return android_common.ROOT / 'scripts/vision_ocr.swift'


def _vision_binary() -> Path:
    return android_common.SCAN_ROOT / '.vision-ocr'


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
        raise android_common.AndroidScanError(ocr_status()['message'])
    android_common.SCAN_ROOT.mkdir(parents=True, exist_ok=True, mode=0o700)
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
        raise android_common.AndroidScanError('Apple Vision OCR could not be prepared.') from None
    if result.returncode != 0 or not temporary.is_file():
        temporary.unlink(missing_ok=True)
        raise android_common.AndroidScanError('Apple Vision OCR could not be prepared.')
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
        raise android_common.AndroidScanError('Local OCR failed. The screenshot was retained for review.')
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
    stat_type = disc_rules.STAT_TYPES.get((name, percent))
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
    for path in sorted((android_common.ROOT / 'data/imports').glob('*.json')):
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
        for set_id, (name, two_piece) in disc_rules.KNOWN_SETS.items()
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


def _near(actual: float, expected: float, percent: bool) -> bool:
    if percent:
        return abs(actual - expected) <= 0.11
    # The game truncates fractional flat main-stat progression for display.
    return abs(actual - int(expected + 1e-6)) <= 0.1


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
            and (expected := disc_rules._main_expected(rank, main['type'], candidate_level)) is not None
            and _near(main['_number'], expected, main['value'].endswith('%'))
        ]
        if len(progression) == 1:
            rarity, level = progression[0]
    if level is None or level < 0 or level > 15:
        issues.append('The enhancement level could not be read or inferred from the main stat.')
    if rarity is None:
        issues.append('The rarity could not be read or inferred from the stat progression.')
    elif maximum is not None and maximum != disc_rules.RANK_MAX_LEVEL[rarity]:
        issues.append('The rarity and maximum enhancement level disagree.')
    elif level is not None and level > disc_rules.RANK_MAX_LEVEL[rarity]:
        issues.append(f'+{level} exceeds the {rarity}-rank maximum of +{disc_rules.RANK_MAX_LEVEL[rarity]}.')
    if main is None:
        issues.append('The main stat and value could not be read.')
    if len(properties) < 3:
        issues.append('Fewer than three substats were read.')
    elif level is not None and level >= 3 and len(properties) != 4:
        # A three-substat disc gains its fourth substat at +3, so a missing
        # substat (for example, a value whose '%' was not read) cannot pass.
        issues.append('A disc at +3 or higher must show four substats.')
    if slot and main and main['type'] not in disc_rules.SLOT_MAINS[slot]:
        issues.append('The main stat is impossible for this slot.')
    if main and any(stat['type'] == main['type'] for stat in properties):
        issues.append('A substat duplicates the main stat.')
    if len({stat['type'] for stat in properties}) != len(properties):
        issues.append('The OCR result contains duplicate substats.')

    if rarity and level is not None and main:
        expected = disc_rules._main_expected(rarity, main['type'], level)
        if expected is None or not _near(main['_number'], expected, main['value'].endswith('%')):
            issues.append('The main-stat value is impossible for this rarity and level.')
    if rarity:
        for stat in properties:
            unit = disc_rules.SUBSTAT_UNITS.get(rarity, {}).get(stat['type'])
            rolls = round(stat['_number'] / unit) if unit else 0
            if (
                not unit
                or not 1 <= rolls <= disc_rules.RANK_ROLL_CAP[rarity]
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
