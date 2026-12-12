// Agent stat totals from game data, for builds that arrive without HoYoLAB's
// computed totals (Enka.Network showcases, ZOD files). The output has the
// shape of HoYoLAB's `properties`, so the optimizer treats both alike.
//
// Rounding was matched against HoYoLAB on 41 agents (tests/stats.test.mjs):
// growth is floored per Enka's formula notes; HP totals round up while ATK,
// DEF, Impact and Anomaly Mastery round down; Energy Regen shows truncated to
// two decimals. Agents not covered there are computed by the same rules but
// have not been checked against the game.
import { number } from './optimizer.ts';
import type { Agent, Disc, Stat } from './types.ts';

type Props = Record<string, number>;
export interface GameData {
    /** Divisor from stored to displayed units: 800 → 8 (%), 120 → 1.20. */
    scales: Record<string, number>;
    agents: Record<
        string,
        { base: Props; growth: Props; promotion: Props[]; core: Props[] }
    >;
    /** 2-piece set bonuses by set ID. */
    sets: Record<string, Props>;
}
export interface StatSources {
    agentId: number;
    level: number;
    /** 1–6, as Enka's PromotionLevel; ZOD's promotion + 1. */
    promotion: number;
    /** Core enhancements unlocked, 0 (none) to 6 (A–F). */
    core: number;
    specialty: number;
    element: number;
    /** W-engine stats already at its level and modification. */
    weapon: Agent['w_engine'];
    discs: Disc[];
}

type Part = 'base' | 'percent' | 'flat';
// Property ID → [displayed stat, how it combines]. Base and flat IDs end in 1
// and 3, percent bonuses in 2, except where a stat has no percent form.
const PARTS: Record<number, [number, Part]> = {
    11101: [1, 'base'],
    11102: [1, 'percent'],
    11103: [1, 'flat'],
    12101: [2, 'base'],
    12102: [2, 'percent'],
    12103: [2, 'flat'],
    13101: [3, 'base'],
    13102: [3, 'percent'],
    13103: [3, 'flat'],
    12201: [4, 'base'],
    12202: [4, 'percent'],
    12203: [4, 'flat'],
    20101: [5, 'flat'],
    20103: [5, 'flat'],
    21101: [6, 'flat'],
    21103: [6, 'flat'],
    31401: [7, 'base'],
    31402: [7, 'percent'],
    31403: [7, 'flat'],
    31201: [8, 'flat'],
    31203: [8, 'flat'],
    23101: [9, 'flat'],
    23103: [9, 'flat'],
    30501: [11, 'base'],
    30502: [11, 'percent'],
    30503: [11, 'flat'],
    23201: [232, 'flat'],
    23203: [232, 'flat'],
    32001: [20, 'flat'],
    31501: [315, 'flat'],
    31503: [315, 'flat'],
    31601: [316, 'flat'],
    31603: [316, 'flat'],
    31701: [317, 'flat'],
    31703: [317, 'flat'],
    31801: [318, 'flat'],
    31803: [318, 'flat'],
    31901: [319, 'flat'],
    31903: [319, 'flat'],
    32301: [323, 'flat'],
    32303: [323, 'flat']
};
const NAMES: Record<number, string> = {
    1: 'HP',
    2: 'ATK',
    3: 'DEF',
    4: 'Impact',
    5: 'CRIT Rate',
    6: 'CRIT DMG',
    7: 'Anomaly Mastery',
    8: 'Anomaly Proficiency',
    9: 'PEN Ratio',
    11: 'Energy Regen',
    232: 'PEN',
    19: 'Sheer Force',
    20: 'Automatic Adrenaline Accumulation',
    315: 'Physical DMG Bonus',
    316: 'Fire DMG Bonus',
    317: 'Ice DMG Bonus',
    318: 'Electric DMG Bonus',
    319: 'Ether DMG Bonus',
    323: 'Wind DMG Bonus'
};
const PERCENT = new Set([5, 6, 9, 315, 316, 317, 318, 319, 323]);
const ELEMENT_BONUS: Record<number, number> = {
    200: 315,
    201: 316,
    202: 317,
    203: 318,
    204: 323,
    205: 319
};
const RUPTURE = 6;

// Core passives that convert one stat into another at the panel, which the
// game data files do not encode. Only ratios confirmed for a core level are
// listed; at other levels the converted stat is unavailable, not guessed.
const CONVERSIONS: Record<
    number,
    { from: number; to: number; ratio: Record<number, number> }
> = {
    // Ben: a share of his initial DEF as ATK. Core level 1 from Prydwen;
    // level 2 matched HoYoLAB's ATK total.
    1121: { from: 3, to: 2, ratio: { 0: 0.4, 1: 0.46 } }
};

// Rupture agents' core passives add Sheer Force per point of Max HP, on top of
// the 0.3 per ATK every Rupture agent gets. The game data files do not encode
// it, so only agents whose totals matched HoYoLAB are listed; any other Rupture
// agent's Sheer Force is unavailable, not guessed.
const SHEER_FORCE_PER_HP: Record<number, number> = {
    1371: 0.1,
    1441: 0.1
};

const sum = (values: Props, id: number, amount: number): void => {
    values[id] = (values[id] ?? 0) + amount;
};

/** Unscaled panel stats as HoYoLAB lists them; null for an unknown agent. */
export function agentProperties(
    sources: StatSources,
    data: GameData
): Stat[] | null {
    const agent = data.agents[sources.agentId] as
        | GameData['agents'][string]
        | undefined;
    const promotion = agent?.promotion[sources.promotion - 1];
    const core = agent?.core[sources.core];
    if (!agent || !promotion || !core || sources.level < 1) {
        return null;
    }

    const parts: Record<Part, Props> = { base: {}, percent: {}, flat: {} };
    const unknown = new Set<number>();
    const add = (id: number, value: number): void => {
        const part = PARTS[id] as [number, Part] | undefined;
        // Unmapped stats that are zero (unused base stats) cannot matter.
        if (part) {
            sum(parts[part[1]], part[0], value);
        } else if (value) {
            unknown.add(id);
        }
    };
    // Agent level, promotion and core stats, in stored units.
    const stored: Props = { ...agent.base };
    for (const [id, value] of Object.entries(agent.growth)) {
        sum(stored, +id, Math.floor((value * (sources.level - 1)) / 10000));
    }
    for (const group of [promotion, core]) {
        for (const [id, value] of Object.entries(group)) {
            sum(stored, +id, value);
        }
    }
    for (const [id, value] of Object.entries(stored)) {
        add(+id, value / (data.scales[id] ?? 1));
    }
    // Equipment, in displayed units ("12%" is 12).
    const equipment = [
        ...(sources.weapon
            ? [...sources.weapon.main_properties, ...sources.weapon.properties]
            : []),
        ...sources.discs.flatMap(d => [...d.main_properties, ...d.properties])
    ];
    for (const stat of equipment) {
        const value = number(stat.value);
        if (value === null) {
            unknown.add(stat.type);
        } else {
            add(stat.type, value);
        }
    }
    const counts: Props = {};
    for (const disc of sources.discs) {
        sum(counts, disc.set_effect.id, 1);
    }
    for (const [id, count] of Object.entries(counts)) {
        const bonus = data.sets[id] as Props | undefined;
        if (!bonus) {
            unknown.add(+id);
        } else if (count >= 2) {
            for (const [prop, value] of Object.entries(bonus)) {
                add(+prop, value / (data.scales[prop] ?? 1));
            }
        }
    }

    const total = (id: number): number => {
        const base = parts.base[id] ?? 0;
        const raw = base * (1 + (parts.percent[id] ?? 0) / 100);
        // HP rounds up and the others down, as the game displays them.
        const rounded =
            id === 11
                ? raw
                : id === 1
                  ? Math.ceil(raw - 1e-9)
                  : Math.floor(raw + 1e-9);
        return rounded + (parts.flat[id] ?? 0);
    };
    const totals = new Map<number, number | null>();
    for (const id of [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 232, 20]) {
        totals.set(id, total(id));
    }
    const conversion = CONVERSIONS[sources.agentId] as
        | (typeof CONVERSIONS)[number]
        | undefined;
    if (conversion) {
        const ratio = conversion.ratio[sources.core];
        const from = totals.get(conversion.from)!;
        totals.set(
            conversion.to,
            ratio === undefined || from === null
                ? null
                : totals.get(conversion.to)! + Math.floor(from * ratio)
        );
    }
    const rupture = sources.specialty === RUPTURE;
    if (rupture) {
        const atk = totals.get(2),
            hp = totals.get(1),
            perHp = SHEER_FORCE_PER_HP[sources.agentId];
        totals.set(
            19,
            atk == null || hp == null || perHp === undefined
                ? null
                : Math.floor(atk * 0.3) + Math.floor(hp * perHp)
        );
    }
    const element = ELEMENT_BONUS[sources.element];
    if (element) {
        totals.set(element, parts.flat[element] ?? 0);
    }

    const shown = [
        1,
        2,
        3,
        4,
        5,
        6,
        7,
        8,
        ...(rupture ? [19, 20] : [9, 11, 232]),
        ...(element ? [element] : [])
    ];
    return shown.map(id => {
        const value = totals.get(id) ?? null;
        // HoYoLAB omits some bases; computed ones are always known.
        const base = [1, 2, 3, 4, 7, 11].includes(id)
            ? (parts.base[id] ?? 0)
            : null;
        // An unknown stat or set could change any total, so none is claimed.
        const known = value !== null && unknown.size === 0;
        return {
            name: NAMES[id],
            type: id,
            value: base === null ? '' : format(id, base),
            final: known ? format(id, value) : ''
        };
    });
}

function format(id: number, value: number): string {
    if (PERCENT.has(id)) {
        return `${(Math.round(value * 10) / 10).toFixed(1)}%`;
    }
    if (id === 11 || id === 20) {
        return (Math.floor(value * 100 + 1e-6) / 100).toFixed(2);
    }
    return String(Math.round(value));
}
