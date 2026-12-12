import {
    capOptions,
    effectCaps,
    scoringCap,
    type CapContext,
    type EffectCap
} from './caps.ts';
import {
    clean,
    discFingerprint,
    inventoryDiscs,
    type DiscEntry
} from './data.ts';
import type { Guidance } from './recommendations.ts';
import type { Agent, Disc, Snapshot } from './types.ts';

export const metrics = [
    [1, 'HP', false],
    [2, 'ATK', false],
    [3, 'DEF', false],
    [4, 'Impact', false],
    [5, 'CRIT Rate', true],
    [6, 'CRIT DMG', true],
    [7, 'Anomaly Mastery', false],
    [8, 'Anomaly Proficiency', false],
    [9, 'PEN Ratio', true],
    [11, 'Energy Regen', false],
    [232, 'PEN', false],
    [315, 'Physical DMG', true],
    [316, 'Fire DMG', true],
    [317, 'Ice DMG', true],
    [318, 'Electric DMG', true],
    [319, 'Ether DMG', true],
    [323, 'Wind DMG', true]
] as const;
export interface Rule {
    weight: number;
    minimum: number | null;
    cap: number | null;
    afterCap: number;
}
export interface Profile extends CapContext {
    buildVariant?: 'recommended' | 'crit' | 'anomaly';
    guidance?: Guidance;
    ratingWeights?: Record<string, number>;
    rules: Record<string, Rule>;
    mains: Record<string, string>;
    fourSet: string;
    twoSet: string;
}
// Shared by final evaluation and beam ranking, so capped stats cannot regain
// uncapped value in the candidate-generation heuristic.
export function scoringRule(
    agent: Agent,
    profile: Profile,
    id: number
): Rule | undefined {
    const rule = profile.rules[id] as Rule | undefined;
    // Explicit manual caps win.
    if (!rule || rule.cap !== null) {
        return rule;
    }
    const effect = effectCaps(agent, profile).find(c => c.stat === id);
    const cap = effect && scoringCap(effect, profile);
    return cap == null
        ? rule
        : { ...rule, cap, afterCap: capOptions(effect!, profile).afterCap };
}
export function statScore(
    agent: Agent,
    profile: Profile,
    id: number,
    value: number
): number {
    const rule = scoringRule(agent, profile, id);
    if (!rule) {
        return 0;
    }
    const conversion =
        agent.id === 1481 && id === 5
            ? effectCaps(agent, profile).find(c => c.stat === id)
            : undefined;
    const crLimit = conversion
        ? Math.max(100, scoringCap(conversion, profile) ?? 100)
        : 100;
    const limited = Math.min(value, id === 5 ? crLimit : Infinity);
    return (
        rule.weight *
        (rule.cap === null
            ? limited
            : Math.min(limited, rule.cap) +
              Math.max(0, limited - rule.cap) * rule.afterCap)
    );
}
export interface AppliedEffectCap {
    stat: number;
    effect: string;
    threshold: number;
    afterCap: number;
    scope: EffectCap['scope'];
    combatBonus: number | null;
    condition: string;
}
export function appliedEffectCaps(
    agent: Agent,
    profile: Profile
): AppliedEffectCap[] {
    return effectCaps(agent, profile).flatMap(effect => {
        const rule = profile.rules[effect.stat] as Rule | undefined;
        const cap = scoringCap(effect, profile);
        if (!rule || rule.weight <= 0 || rule.cap !== null || cap === null) {
            return [];
        }
        return [
            {
                stat: effect.stat,
                effect: effect.effect,
                threshold: cap,
                afterCap: capOptions(effect, profile).afterCap,
                scope: effect.scope,
                combatBonus: capOptions(effect, profile).combatBonus,
                condition: effect.condition
            }
        ];
    });
}
export const CAP_MODEL_VERSION = 1;
export interface OptimizerSettings {
    version: 1;
    profiles: Record<string, Profile>;
    lockedAgents: number[];
    lockedDiscs: string[];
    discSnapshot: string;
}
export const emptySettings = (): OptimizerSettings => ({
    version: 1,
    profiles: {},
    lockedAgents: [],
    lockedDiscs: [],
    discSnapshot: ''
});
export const epoch = (s: Snapshot): string => `${s.uid}:${s.completedAt}`;
export const blankRule = (): Rule => ({
    weight: 0,
    minimum: null,
    cap: null,
    afterCap: 0
});
export function defaultProfile(agent: Agent): Profile {
    const counts = setCounts(agent.discs);
    const fourSet = Object.keys(counts).find(id => counts[id] >= 4) ?? '';
    const twoSet =
        Object.keys(counts).find(id => id !== fourSet && counts[id] >= 2) ?? '';
    return { rules: {}, mains: {}, fourSet, twoSet };
}
export function number(value: string | undefined): number | null {
    if (!value?.trim()) {
        return null;
    }
    const text = value.trim().replace(/%$/, '');
    return /^-?\d+(\.\d+)?$/.test(text) && Number.isFinite(Number(text))
        ? Number(text)
        : null;
}
export function setCounts(discs: Disc[]): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const disc of discs) {
        counts[disc.set_effect.id] = (counts[disc.set_effect.id] ?? 0) + 1;
    }
    return counts;
}
// Equipment values use percentage points (e.g. 24 means 24%), not fractions.
const statMap: Record<number, [number, 'flat' | 'percent']> = {
    11103: [1, 'flat'],
    11102: [1, 'percent'],
    12103: [2, 'flat'],
    12102: [2, 'percent'],
    13103: [3, 'flat'],
    13102: [3, 'percent'],
    12202: [4, 'percent'],
    20103: [5, 'flat'],
    21103: [6, 'flat'],
    31402: [7, 'percent'],
    31203: [8, 'flat'],
    23103: [9, 'flat'],
    30502: [11, 'percent'],
    23203: [232, 'flat'],
    31503: [315, 'flat'],
    31603: [316, 'flat'],
    31703: [317, 'flat'],
    31803: [318, 'flat'],
    31903: [319, 'flat'],
    32303: [323, 'flat']
};
const twoPieceNames: Record<string, [number, 'flat' | 'percent', boolean]> = {
    HP: [1, 'percent', true],
    ATK: [2, 'percent', true],
    DEF: [3, 'percent', true],
    Impact: [4, 'percent', true],
    'CRIT Rate': [5, 'flat', true],
    'CRIT DMG': [6, 'flat', true],
    'Anomaly Mastery': [7, 'percent', true],
    'Anomaly Proficiency': [8, 'flat', false],
    'PEN Ratio': [9, 'flat', true],
    'Energy Regen': [11, 'percent', true],
    'Physical DMG': [315, 'flat', true],
    'Fire DMG': [316, 'flat', true],
    'Ice DMG': [317, 'flat', true],
    'Electric DMG': [318, 'flat', true],
    'Ether DMG': [319, 'flat', true],
    'Wind DMG': [323, 'flat', true]
};
interface Contribution {
    flat: Record<string, number>;
    percent: Record<string, number>;
    unknown: string[];
}
function contribution(discs: Disc[]): Contribution {
    const result: Contribution = { flat: {}, percent: {}, unknown: [] };
    function add(id: number, kind: 'flat' | 'percent', value: number): void {
        result[kind][id] = (result[kind][id] ?? 0) + value;
    }
    for (const disc of discs) {
        for (const stat of [...disc.main_properties, ...disc.properties]) {
            const mapped = statMap[stat.type] as
                | (typeof statMap)[number]
                | undefined;
            const value = number(stat.value);
            if (!mapped || value === null) {
                result.unknown.push(
                    `Unsupported disc stat: ${stat.name} (${stat.type})`
                );
                continue;
            }
            add(mapped[0], mapped[1], value);
        }
    }
    const counts = setCounts(discs);
    for (const set of new Map(
        discs.map(d => [d.set_effect.id, d.set_effect])
    ).values()) {
        if (counts[set.id] >= 2) {
            const match = clean(set.two_piece_description)
                .trim()
                .match(/^(.+?)\s*\+\s*(\d+(?:\.\d+)?)(%)?\.?$/);
            const mapped = match && twoPieceNames[match[1]];
            if (!mapped || !!match[3] !== mapped[2]) {
                result.unknown.push(`Unmodeled 2-piece effect: ${set.name}`);
                continue;
            }
            add(mapped[0], mapped[1], Number(match[2]));
        }
    }
    return result;
}
export interface ProjectionRow {
    id: number;
    name: string;
    percent: boolean;
    current: number | null;
    projected: number | null;
    delta: number | null;
    reason?: string;
}
export interface Projection {
    rows: ProjectionRow[];
    warnings: string[];
    blocked: boolean;
}
// Per-slot observable stats and sets. Scanned copies of equipped discs lack
// HoYoLAB's recommendation metadata and may be listed in another order.
const equipment = (discs: Disc[]): string =>
    JSON.stringify(
        [...discs].sort((a, b) => a.position - b.position).map(discFingerprint)
    );
// Sets whose 4-piece bonus is active in one loadout but not the other.
export function changedFourPieces(before: Disc[], after: Disc[]): string[] {
    const currentCounts = setCounts(before),
        nextCounts = setCounts(after);
    return Object.keys({ ...currentCounts, ...nextCounts }).filter(
        id => currentCounts[id] >= 4 !== nextCounts[id] >= 4
    );
}
export function project(agent: Agent, discs: Disc[]): Projection {
    const before = contribution(agent.discs);
    const after = contribution(discs);
    // Unknown effects are safe to hold constant only when their source equipment
    // is identical; do not silently assume a new unknown effect is irrelevant.
    const unknown = [...new Set([...before.unknown, ...after.unknown])];
    const changedUnknown =
        unknown.length > 0 && equipment(agent.discs) !== equipment(discs)
            ? unknown
            : [];
    const changedFour = changedFourPieces(agent.discs, discs);
    const blocked = changedUnknown.length > 0 || changedFour.length > 0;
    const warnings = [...changedUnknown];
    if (changedFour.length > 0) {
        warnings.push(
            'A 4-piece bonus changes. Its effect is not modeled, so this loadout cannot be scored.'
        );
    }
    const rows = metrics.map(([id, name, percent]): ProjectionRow => {
        const imported = agent.properties.find(p => p.type === id);
        const current = number(imported?.final);
        const flat = (after.flat[id] ?? 0) - (before.flat[id] ?? 0);
        const pct = (after.percent[id] ?? 0) - (before.percent[id] ?? 0);
        const base = number(imported?.value);
        const missingBase =
            Math.abs(pct) > 1e-9 && (base === null || ![1, 2, 3].includes(id));
        const delta = missingBase ? null : flat + ((base ?? 0) * pct) / 100;
        return {
            id,
            name,
            percent,
            current,
            delta,
            projected:
                current === null || delta === null
                    ? null
                    : Math.max(0, current + delta),
            reason: missingBase
                ? 'Base stat is not supplied by HoYoLAB.'
                : current === null
                  ? 'Total is not supplied by HoYoLAB.'
                  : undefined
        };
    });
    return { rows, warnings, blocked };
}
export interface Evaluation {
    projection: Projection;
    violations: string[];
    score: number | null;
    valid: boolean;
}
export function evaluate(
    agent: Agent,
    discs: Disc[],
    profile: Profile
): Evaluation {
    const projection = project(agent, discs);
    const violations = slotViolations(discs, profile);
    let score = 0;
    let weighted = false;
    let unknown = projection.blocked;
    if (
        profile.guidance &&
        projection.rows.some(
            row =>
                row.delta === null ||
                (row.delta !== 0 && row.projected === null)
        )
    ) {
        unknown = true;
        violations.push(
            'A changed stat has no supplied base or total; automatic comparison preserves these unsupported contributions.'
        );
    }
    for (const row of projection.rows) {
        const rule = profile.rules[row.id] as Rule | undefined;
        if (!rule) {
            continue;
        }
        if (rule.weight > 0) {
            weighted = true;
        }
        if (row.projected === null) {
            if (rule.weight > 0 || rule.minimum !== null) {
                unknown = true;
                violations.push(`${row.name} cannot be evaluated.`);
            }
            continue;
        }
        if (rule.minimum !== null && row.projected + 1e-7 < rule.minimum) {
            violations.push(`${row.name} is below ${rule.minimum}.`);
        }
        score += statScore(agent, profile, row.id, row.projected);
    }
    score += mainPreferenceScore(discs, profile);
    return {
        projection,
        violations,
        score: unknown || !weighted ? null : score,
        valid: !unknown && violations.length === 0
    };
}
// Slot, main-stat and set requirements depend only on which discs fill which
// slots, never on their substat rolls.
export function slotViolations(discs: Disc[], profile: Profile): string[] {
    const violations: string[] = [];
    const counts = setCounts(discs);
    if (discs.length !== 6) {
        violations.push('Fill all six slots.');
    }
    for (const [slot, type] of Object.entries(profile.mains)) {
        if (
            type &&
            !discs
                .find(d => d.position === Number(slot))
                ?.main_properties.some(p => p.type === Number(type))
        ) {
            violations.push(`Slot ${slot} needs its preferred main stat.`);
        }
    }
    if (profile.fourSet && !(counts[profile.fourSet] >= 4)) {
        violations.push('Required 4-piece set is missing.');
    }
    if (
        profile.twoSet &&
        !(
            counts[profile.twoSet] >=
            (profile.twoSet === profile.fourSet ? 6 : 2)
        )
    ) {
        violations.push('Required 2-piece set is missing.');
    }
    return violations;
}
export function mainPreferenceScore(discs: Disc[], profile: Profile): number {
    return Object.entries(profile.guidance?.mains ?? {}).reduce(
        (sum, [slot, types]) =>
            sum +
            (discs
                .find(d => d.position === +slot)
                ?.main_properties.some(s => types.includes(s.type))
                ? 5
                : 0),
        0
    );
}
// Disc locks name an equipped slot (`agentId:slot`), the only form saved
// preferences accept. When a scan reconciles that slot, its `physical:` entry
// replaces the HoYoLAB observation and inherits the lock.
export const lockKey = (entry: DiscEntry): string =>
    entry.wearer ? `${entry.wearer.id}:${entry.disc.position}` : entry.key;
const slotLocked = (
    key: string,
    settings: OptimizerSettings,
    snapshot: Snapshot
): boolean =>
    settings.discSnapshot === epoch(snapshot) &&
    settings.lockedDiscs.includes(key);
export function isLocked(
    entry: DiscEntry,
    settings: OptimizerSettings,
    snapshot: Snapshot
): boolean {
    return (
        (entry.wearer !== null &&
            settings.lockedAgents.includes(entry.wearer.id)) ||
        slotLocked(entry.key, settings, snapshot) ||
        slotLocked(lockKey(entry), settings, snapshot)
    );
}
// Search calls canUse for every disc and agent, so index the wearers once per
// snapshot. Loaded snapshots are never mutated; edits produce a new snapshot.
const wearers = new WeakMap<Snapshot, Map<string, DiscEntry>>();
// The disc currently filling an agent's slot, whichever key format it uses.
export function ownEntry(
    agent: Agent,
    slot: number,
    snapshot: Snapshot
): DiscEntry | undefined {
    let index = wearers.get(snapshot);
    if (!index) {
        index = new Map();
        for (const e of inventoryDiscs(snapshot)) {
            const key = e.wearer && `${e.wearer.id}:${e.disc.position}`;
            if (key && !index.has(key)) {
                index.set(key, e);
            }
        }
        wearers.set(snapshot, index);
    }
    return index.get(`${agent.id}:${slot}`);
}
export function canUse(
    entry: DiscEntry,
    agent: Agent,
    settings: OptimizerSettings,
    snapshot: Snapshot
): boolean {
    // The agent's own disc for this slot: the entry ownEntry would resolve.
    if (entry.wearer?.id === agent.id) {
        return true;
    }
    if (settings.lockedAgents.includes(agent.id)) {
        return false;
    }
    // A locked own disc reserves its slot. Resolve it only when a lock exists.
    const own =
        settings.discSnapshot === epoch(snapshot) &&
        settings.lockedDiscs.length > 0
            ? ownEntry(agent, entry.disc.position, snapshot)
            : undefined;
    if (own && isLocked(own, settings, snapshot)) {
        return false;
    }
    return !isLocked(entry, settings, snapshot);
}
export function loadout(
    _agent: Agent,
    keys: string[],
    snapshot: Snapshot
): Disc[] {
    const pool = new Map(inventoryDiscs(snapshot).map(e => [e.key, e]));
    const discs: Disc[] = [];
    const seen = new Set<string>();
    keys.forEach((key, index) => {
        if (!key) {
            return;
        }
        const entry = pool.get(key);
        if (!entry || entry.disc.position !== index + 1 || seen.has(key)) {
            throw new Error('Invalid or duplicate disc assignment.');
        }
        seen.add(key);
        discs.push(entry.disc);
    });
    return discs;
}
// Keys can outlive the inventory they came from, e.g. a trial or proposal made
// before an accepted scan. Render paths blank those slots rather than throwing.
export function presentKeys(keys: string[], snapshot: Snapshot): string[] {
    const pool = new Map(inventoryDiscs(snapshot).map(e => [e.key, e]));
    const seen = new Set<string>();
    return Array.from({ length: 6 }, (_, index) => {
        const key = keys[index] ?? '';
        if (pool.get(key)?.disc.position !== index + 1 || seen.has(key)) {
            return '';
        }
        seen.add(key);
        return key;
    });
}
export const equippedKeys = (agent: Agent, snapshot?: Snapshot): string[] =>
    Array.from({ length: 6 }, (_, i) =>
        snapshot
            ? (inventoryDiscs(snapshot).find(
                  entry =>
                      entry.wearer?.id === agent.id &&
                      entry.disc.position === i + 1
              )?.key ?? '')
            : agent.discs.some(d => d.position === i + 1)
              ? `${agent.id}:${i + 1}`
              : ''
    );
export interface Candidate {
    entry: DiscEntry;
    keys: string[];
    result: Evaluation;
}
export function candidates(
    snapshot: Snapshot,
    agent: Agent,
    keys: string[],
    slot: number,
    profile: Profile,
    settings: OptimizerSettings
): Candidate[] {
    return inventoryDiscs(snapshot)
        .filter(
            e =>
                e.disc.position === slot && canUse(e, agent, settings, snapshot)
        )
        .map(entry => {
            const next = [...keys];
            next[slot - 1] = entry.key;
            return {
                entry,
                keys: next,
                result: evaluate(agent, loadout(agent, next, snapshot), profile)
            };
        })
        .filter(c => c.result.valid && c.result.score !== null)
        .sort(
            (a, b) =>
                b.result.score! - a.result.score! ||
                a.entry.key.localeCompare(b.entry.key)
        )
        .slice(0, 10);
}
