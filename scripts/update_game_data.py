"""Regenerate src/game-data.json, the game data the browser stat calculator needs.

Reads Enka.Network's parsed ZZZ store files (agent base stats, growth, promotion
and core-skill stats; 2-piece set bonuses; property display formats) and keeps
only those numbers. After a game patch adds agents or sets, update REVISION
below and run:

    uv run --locked python scripts/update_game_data.py

Pass a directory instead to read avatars.json, equipments.json and
property.json from disk. Downloaded files are untrusted input: every value is
checked before anything is written.
"""

import json
import math
from pathlib import Path
import re
import sys
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'src/game-data.json'
# The API-docs commit the committed file was generated from. Downloads are
# pinned to it so a rerun reproduces that file; after a game patch, set it to
# the newest commit that changed store/zzz and rerun.
REVISION = 'a0031d569876bf6b65a9fce95339c9be6a34bf42'
SOURCE = f'https://raw.githubusercontent.com/EnkaNetwork/API-docs/{REVISION}/store/zzz/'


class DataError(ValueError):
    pass


def require(ok, message):
    if not ok:
        raise DataError(message)


def load(name, directory=None):
    if directory:
        return json.loads((Path(directory) / name).read_text())
    with urllib.request.urlopen(SOURCE + name, timeout=30) as response:
        return json.load(response)


def identifier(value, what):
    require(isinstance(value, str) and re.fullmatch(r'[1-9][0-9]{0,8}', value), f'{what}: invalid ID {value!r}')
    return value


def props(value, what):
    """Property ID -> integer value, as every store file in use stores them."""
    require(isinstance(value, dict) and len(value) <= 64, f'{what}: expected properties')
    result = {}
    for key, number in value.items():
        identifier(key, what)
        require(
            type(number) in (int, float) and math.isfinite(number) and number == int(number) and abs(number) < 1e9,
            f'{what}: invalid value for {key}',
        )
        result[key] = int(number)
    return dict(sorted(result.items(), key=lambda item: int(item[0])))


def build(avatars, equipments, properties):
    require(isinstance(avatars, dict) and avatars, 'avatars.json: expected agents')
    agents = {}
    for agent_id in sorted(avatars, key=int):
        a = avatars[identifier(agent_id, 'avatars.json')]
        what = f'agent {agent_id}'
        require(isinstance(a, dict), what)
        promotion = a.get('PromotionProps')
        core = a.get('CoreEnhancementProps')
        # Promotion levels 1-6 and core enhancements none, A-F.
        require(isinstance(promotion, list) and len(promotion) == 6, f'{what}: expected 6 promotion levels')
        require(isinstance(core, list) and len(core) == 7, f'{what}: expected 7 core levels')
        agents[agent_id] = dict(
            base=props(a.get('BaseProps'), what),
            growth=props(a.get('GrowthProps'), what),
            promotion=[props(p, what) for p in promotion],
            core=[props(c, what) for c in core],
        )
    suits = equipments.get('Suits') if isinstance(equipments, dict) else None
    require(isinstance(suits, dict) and suits, 'equipments.json: expected sets')
    sets = {
        identifier(set_id, 'equipments.json'): props(suits[set_id].get('SetBonusProps') or {}, f'set {set_id}')
        for set_id in sorted(suits, key=int)
    }
    used = {
        key for a in agents.values() for group in [a['base'], a['growth'], *a['promotion'], *a['core']] for key in group
    }
    used |= {key for bonus in sets.values() for key in bonus}
    require(isinstance(properties, dict), 'property.json: expected properties')
    scales = {}
    for key in sorted(used, key=int):
        fmt = properties.get(key, {}).get('Format') if isinstance(properties.get(key), dict) else None
        require(isinstance(fmt, str), f'property.json: no display format for {key}')
        # Percentages ("{0:0.#%}") and two-decimal stats ("{0:0.##}", Energy
        # Regen) are stored x100: 800 is 8%, 120 is 1.20.
        scales[key] = 100 if '%' in fmt or '.##' in fmt else 1
    return {
        'source': 'Enka.Network API-docs store/zzz: avatars.json, equipments.json, property.json',
        'scales': scales,
        'agents': agents,
        'sets': sets,
    }


def main(argv):
    directory = argv[1] if len(argv) > 1 else None
    data = build(*(load(name, directory) for name in ('avatars.json', 'equipments.json', 'property.json')))
    OUT.write_text(json.dumps(data, indent=1, separators=(',', ':')) + '\n')
    print(f'Wrote {len(data["agents"])} agents and {len(data["sets"])} sets to {OUT.relative_to(ROOT)}.')


if __name__ == '__main__':
    try:
        main(sys.argv)
    except (DataError, OSError, json.JSONDecodeError) as error:
        print(f'Game data was not updated: {error}', file=sys.stderr)
        sys.exit(1)
