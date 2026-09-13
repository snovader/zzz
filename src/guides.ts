// Reviewed build facts, not copied guide prose. Numeric scoring weights are our
// interpretation of priority tiers. Do not infer combat uptime from this table.
export const GUIDE_VERSION = 2;
export const GUIDE_REVIEWED = '2026-09-13';
const ATK = 12102,
    HP = 11102,
    CR = 20103,
    CD = 21103,
    AP = 31203;
const PEN = 23103,
    ER = 30502,
    AM = 31402,
    IMP = 12202;
const PHYS = 31503,
    FIRE = 31603,
    ICE = 31703,
    ELEC = 31803,
    ETHER = 31903,
    WIND = 32303;
export const guideStatNames: Record<number, string> = {
    11103: 'HP',
    11102: 'HP %',
    12103: 'ATK',
    12102: 'ATK %',
    13103: 'DEF',
    13102: 'DEF %',
    20103: 'CRIT Rate',
    21103: 'CRIT DMG',
    31203: 'Anomaly Proficiency',
    23203: 'PEN',
    23103: 'PEN Ratio',
    30502: 'Energy Regen',
    31402: 'Anomaly Mastery',
    12202: 'Impact',
    31503: 'Physical DMG',
    31603: 'Fire DMG',
    31703: 'Ice DMG',
    31803: 'Electric DMG',
    31903: 'Ether DMG',
    32303: 'Wind DMG',
};
export interface Guide {
    slug: string;
    mains: Record<string, number[]>;
    tiers: number[][];
    sets: string[];
    variants?: 'support' | 'stun';
    notes?: string[];
}
const g = (
    slug: string,
    mains: number[][],
    tiers: number[][],
    sets: string[],
    variants?: Guide['variants'],
): Guide => ({
    slug,
    mains: { 4: mains[0], 5: mains[1], 6: mains[2] },
    tiers,
    sets,
    variants,
});
const crit = [[CR, CD], [ATK], [23203], [12103]];
const anomaly = [[AP], [ATK], [23203], [12103]];
export const guides: Record<number, Guide> = {
    1591: {
        ...g(
            'sigrid',
            [[CD, ATK], [PEN], [ATK]],
            [[CR], [CD, ATK], [23203], [12103]],
            ['Hormone Punk', 'Puffer Electro', "Dawn's Bloom"],
        ),
        notes: [
            'Puffer Electro is the team-dependent alternative with Dialyn. Hormone Punk is the general recommendation.',
            'CRIT Rate priority only applies until her in-combat cap. The target uses the imported Core skill bonus while its buff is active; additional combat bonuses require a manual cap in Advanced.',
        ],
    },
    1381: g(
        'anby-demara-soldier-0',
        [[CR, CD], [ELEC, ATK], [ATK]],
        [[CR, CD], [ATK], [23203, 12103]],
        ['Shadow Harmony'],
    ),
    1101: g(
        'koleda',
        [[CR, CD], [FIRE, ATK], [IMP]],
        [[CR], [CD], [ATK], [23203, 12103]],
        ['King of the Summit', 'Astral Voice', 'Proto Punk', 'Shockstar Disco'],
    ),
    1281: g(
        'piper',
        [[AP], [PEN, ATK, PHYS], [AM]],
        [[AP], [ATK], [23203, 12103]],
        ['Fanged Metal'],
    ),
    1271: g(
        'seth',
        [
            [ATK, AP],
            [ATK, ELEC],
            [ER, AM],
        ],
        [[ATK], [AP], [12103], [23203]],
        ['Astral Voice', 'Swing Jazz', 'Proto Punk', 'Freedom Blues'],
    ),
    1011: g(
        'anby-demara',
        [[CR, CD], [ELEC, ATK], [IMP]],
        [[CR, CD], [ATK], [23203, 12103]],
        ['King of the Summit', 'Astral Voice', 'Proto Punk', 'Shockstar Disco'],
    ),
    1151: g(
        'lucy',
        [[ATK, CR], [ATK], [ER, ATK]],
        [
            [ATK, CR, CD],
            [23203, 12103],
        ],
        ['Moonlight Lullaby', 'Astral Voice', 'Swing Jazz'],
    ),
    1131: g(
        'soukaku',
        [
            [ATK, CR],
            [ATK, ICE],
            [ER, ATK],
        ],
        [
            [ATK, CR, CD],
            [23203, 12103],
        ],
        ['Freedom Blues', 'Moonlight Lullaby', 'Astral Voice'],
    ),
    1111: g(
        'anton',
        [[CR, CD], [ELEC], [ATK]],
        [[CR, CD], [ATK], [23203, 12103]],
        ['Thunder Metal', 'Puffer Electro', 'Woodpecker Electro'],
    ),
    1081: g(
        'billy-kid',
        [[CR, CD], [PEN, ATK, PHYS], [ATK]],
        [[CR, CD], [ATK], [23203, 12103]],
        ['Woodpecker Electro', 'Shadow Harmony', 'Puffer Electro'],
    ),
    1061: g(
        'corin',
        [[CR], [PEN, ATK, PHYS], [ATK]],
        [[CR, CD], [ATK], [23203, 12103]],
        ['Puffer Electro', 'Hormone Punk'],
    ),
    1301: g(
        'orphie-and-magus',
        [
            [CD, CR],
            [FIRE, ATK],
            [ER, ATK],
        ],
        crit,
        ['Shadow Harmony', 'Astral Voice'],
    ),
    1211: g(
        'rina',
        [[ATK, AP, CR], [PEN], [ER]],
        [[AP, CR, ATK], [CD], [23203], [12103]],
        ['Moonlight Lullaby'],
    ),
    1181: g('grace-howard', [[AP, ATK], [PEN, ELEC, ATK], [AM]], anomaly, [
        'Thunder Metal',
        'Chaos Jazz',
    ]),
    1021: g(
        'nekomata',
        [[CR, CD, ATK], [PEN, ATK, PHYS], [ATK]],
        [[CR], [CD, ATK], [23203, 12103]],
        ['Woodpecker Electro', 'Puffer Electro'],
    ),
    1121: {
        ...g(
            'ben',
            [[CR, CD], [FIRE, PEN], [ATK]],
            [[CR, CD], [ATK], [23203, 12103]],
            ['Inferno Metal', 'Woodpecker Electro', 'Puffer Electro'],
        ),
        notes: [
            "This is Prydwen's personal-damage build. A shield-focused or Daze build needs different preferences in Advanced.",
        ],
    },
    1581: g(
        'remielle',
        [[AP], [ATK], [ATK]],
        [[ATK], [AP], [23203]],
        ['Feathered Fate'],
    ),
    1561: g(
        'velina',
        [[AP], [WIND, ATK, PEN], [ER]],
        [[AP, ATK], [23203], [12103]],
        ['Wuthering Salon'],
    ),
    1551: g(
        'pyrois',
        [[CR, CD], [PEN, ETHER, ATK], [ATK]],
        [[CR], [CD, ATK], [23203], [12103]],
        ['The Sky Ablaze', 'Puffer Electro'],
    ),
    1521: g(
        'cissia',
        [[CR, CD], [ELEC, ATK], [ER]],
        [[CR, CD, ATK], [23203], [12103]],
        ['Astral Voice', "Dawn's Bloom", 'Thunder Metal'],
    ),
    1511: g('nangong-yu', [[AP], [ETHER, ATK, PEN], [AM]], anomaly, [
        "Phaethon's Melody",
        'Freedom Blues',
    ]),
    1501: g('aria', [[AP], [ETHER, ATK, PEN], [AM]], anomaly, [
        "Phaethon's Melody",
        'Shining Aria',
    ]),
    1491: g(
        'sunna',
        [[ATK], [ATK], [ER]],
        [[ATK], [12103]],
        ['Moonlight Lullaby'],
        'support',
    ),
    1481: g(
        'dialyn',
        [[CR], [ATK, PHYS, PEN], [ER]],
        [[CR], [CD, ATK], [23203], [12103]],
        ['King of the Summit'],
    ),
    1461: g('seed', [[CD, CR], [PEN, ATK, ELEC], [ATK]], crit, [
        "Dawn's Bloom",
        'Woodpecker Electro',
        'Hormone Punk',
    ]),
    1451: g(
        'lucia',
        [[HP], [HP], [HP]],
        [[HP], [11103], [CR], [CD]],
        ['Moonlight Lullaby'],
    ),
    1431: g('ye-shunguang', [[ATK, CD], [PEN, ATK], [ATK]], crit, [
        'White Water Ballad',
    ]),
    1411: g(
        'ukinami-yuzuha',
        [
            [ATK, AP],
            [ATK, PEN],
            [AM, ATK],
        ],
        [[ATK], [12103], [AP], [23203]],
        ['Moonlight Lullaby', 'Astral Voice'],
    ),
    1401: g('alice', [[AP, ATK], [PEN, PHYS, ATK], [AM]], anomaly, [
        'Fanged Metal',
        'Hormone Punk',
    ]),
    1371: g(
        'yixuan',
        [[CD, CR], [ETHER, HP], [HP]],
        [[CR, CD], [HP], [ATK], [11103]],
        ['Yunkui Tales'],
    ),
    1341: g(
        'zhao',
        [[HP], [HP], [ER]],
        [[HP], [11103], [CR, CD]],
        ['Bunny in Wonderland', 'Astral Voice'],
    ),
    1331: g(
        'vivian',
        [[AP], [ETHER, PEN, ATK], [AM]],
        [[AP], [], [ATK], [12103, 23203]],
        ["Phaethon's Melody"],
    ),
    1311: g(
        'astra-yao',
        [[ATK], [ATK], [ER, ATK]],
        [[ATK], [12103]],
        ['Astral Voice', 'Moonlight Lullaby'],
        'support',
    ),
    1261: g(
        'jane-doe',
        [[AP], [PEN, PHYS, ATK], [AM]],
        [[AP, ATK], [23203], [12103]],
        ['Fanged Metal'],
    ),
    1191: g(
        'ellen',
        [[CD], [PEN, ICE], [ATK]],
        [[CD, CR], [ATK], [23203, 12103]],
        ['Puffer Electro', 'Woodpecker Electro', 'Shadow Harmony'],
    ),
    1141: g(
        'lycaon',
        [[CR, CD], [ICE, ATK], [IMP]],
        [[CR, CD], [ATK], [23203, 12103]],
        ['King of the Summit', 'Astral Voice', 'Shockstar Disco'],
    ),
    1041: g(
        'soldier-11',
        [[CR, ATK, CD], [PEN, ATK, FIRE], [ATK]],
        [[CR, CD], [ATK], [AP], [23203], [12103]],
        ['Puffer Electro', 'Woodpecker Electro', "Dawn's Bloom"],
    ),
    1441: g(
        'manato',
        [[CR, CD], [FIRE, HP], [HP]],
        [[CR, CD], [HP], [11103], [ATK], [12103]],
        ['Yunkui Tales'],
    ),
    1351: g(
        'pulchra',
        [[CR, CD], [ATK, PHYS], [IMP]],
        [[CR, CD], [ATK], [23203, 12103]],
        ['King of the Summit', 'Astral Voice', 'Proto Punk', 'Shockstar Disco'],
        'stun',
    ),
    1031: g(
        'nicole-demara',
        [
            [ATK, AP],
            [ETHER, ATK],
            [ER, ATK],
        ],
        [
            [AP, ATK],
            [23203, 12103],
        ],
        ['Moonlight Lullaby', 'Astral Voice', 'Swing Jazz'],
    ),
    1421: g(
        'pan-yinhu',
        [[CR, CD, ATK], [PHYS, ATK], [ATK]],
        [[ATK, 12103], [CR, CD], [23203]],
        ['Astral Voice', 'Proto Punk', 'Swing Jazz'],
    ),
};
