"""Drive Disc game rules: stat IDs, roll units, main-stat progression, rank and slot limits, and set names."""

from __future__ import annotations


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


def _main_expected(rarity: str, stat_type: int, level: int) -> float | None:
    rule = MAIN_START_STEP.get(rarity, {}).get(stat_type)
    return rule[0] + rule[1] * level if rule else None
