import { capOptions, effectCaps } from './caps.ts';
import { setNameKey } from './data.ts';
import { number, setCounts, type Profile } from './optimizer.ts';
import type { Agent, Disc } from './types.ts';

export const RATING_VERSION = 1;
export const substats = [
    [11103, 'HP', 0.25],
    [11102, 'HP %', 1],
    [12103, 'ATK', 0.25],
    [12102, 'ATK %', 1],
    [13103, 'DEF', 0.25],
    [13102, 'DEF %', 1],
    [20103, 'CRIT Rate', 1],
    [21103, 'CRIT DMG', 1],
    [31203, 'Anomaly Proficiency', 1],
    [23203, 'PEN', 0.5]
] as const;

// These are app defaults, not weights supplied by HoYoLAB or damage estimates.
// Explicit custom weights replace the entire default profile, including zeros.
export function ratingWeights(
    agent: Agent,
    profile?: Profile
): Record<string, number> {
    if (profile?.ratingWeights) {
        return profile.ratingWeights;
    }
    if (profile?.guidance) {
        return profile.guidance.weights;
    }
    const recommended = new Set(agent.recommendations?.stats.map(s => s.type));
    return Object.fromEntries(
        substats.map(([id, , weight]) => [id, recommended.has(id) ? weight : 0])
    );
}

export interface DiscQualityRow {
    type: number;
    name: string;
    rolls: number | undefined;
    weight: number;
    points: number | null;
}
export interface DiscQuality {
    score: number | null;
    grade: 'S' | 'A' | 'B' | 'C' | 'D' | null;
    points: number;
    ceiling: number;
    rows: DiscQualityRow[];
    reason: string | null;
    remaining: number | null;
}
export function discQuality(
    agent: Agent,
    disc: Disc,
    profile?: Profile
): DiscQuality {
    const weights = ratingWeights(agent, profile);
    const allowed = substats.filter(
        ([id]) => !disc.main_properties.some(s => s.type === id)
    );
    const best = allowed.map(([id]) => weights[id] ?? 0).sort((a, b) => b - a);
    // Best legal S-rank disc: four initial substats, five upgrades to the best one.
    // Excluding the main stat makes CR-main and other restricted slots comparable.
    const ceiling = best.slice(0, 4).reduce((a, b) => a + b, 0) + 5 * best[0];
    const rows = disc.properties.map((s): DiscQualityRow => ({
        type: s.type,
        name: substats.find(([id]) => id === s.type)?.[1] ?? s.name,
        rolls: s.rolls,
        weight: weights[s.type] ?? 0,
        points: s.rolls === undefined ? null : s.rolls * (weights[s.type] ?? 0)
    }));
    const milestones = Math.floor(disc.level / 3);
    const totalRolls = rows.reduce((sum, r) => sum + (r.rolls ?? 0), 0);
    const known =
        disc.main_properties.length === 1 &&
        Number.isInteger(disc.main_properties[0].type) &&
        rows.length >= 3 &&
        rows.length <= 4 &&
        new Set(rows.map(r => r.type)).size === rows.length &&
        rows.every(
            r =>
                allowed.some(([id]) => id === r.type) &&
                Number.isInteger(r.rolls) &&
                r.rolls! >= 1 &&
                r.rolls! <= 1 + milestones
        ) &&
        Number.isInteger(disc.level) &&
        disc.level >= 0 &&
        disc.level <= 15 &&
        (milestones === 0 || rows.length === 4) &&
        (totalRolls === 3 + milestones || totalRolls === 4 + milestones);
    const points = rows.reduce((sum, r) => sum + (r.points ?? 0), 0);
    const score =
        disc.rarity === 'S' && ceiling > 0 && known
            ? Math.min(100, (100 * points) / ceiling)
            : null;
    // Band the whole number shown in the badge, so float noise such as
    // 49.99999999999999 cannot grade a disc below the score it shows.
    const banded = score === null ? null : Math.round(score);
    const grade =
        banded === null || disc.level < 15
            ? null
            : banded >= 85
              ? 'S'
              : banded >= 70
                ? 'A'
                : banded >= 50
                  ? 'B'
                  : banded >= 30
                    ? 'C'
                    : 'D';
    const reason =
        disc.rarity === 'S'
            ? ceiling
                ? known
                    ? null
                    : 'Complete, consistent substat roll metadata is unavailable.'
                : 'Choose positive disc-rating weights in Optimize › Advanced.'
            : 'Only S-rank discs are rated in this version.';
    return {
        score,
        grade,
        points,
        ceiling,
        rows,
        reason,
        remaining: disc.rarity === 'S' ? 5 - Math.floor(disc.level / 3) : null
    };
}

// recommendedProfile fills fourSet/twoSet from the equipped build when nothing
// is saved; checking a build against its own sets would always report "met".
export function savedSetRequirements(
    profile?: Profile
): Pick<Profile, 'fourSet' | 'twoSet'> {
    return profile && profile.guidance?.explicitSets !== false
        ? { fourSet: profile.fourSet, twoSet: profile.twoSet }
        : { fourSet: '', twoSet: '' };
}

export interface ReadinessCheck {
    label: string;
    status: 'met' | 'missing' | 'unknown';
    note: string;
}
const fmt = (n: number): string =>
    n.toLocaleString(undefined, { maximumFractionDigits: 1 });
export function buildReadiness(
    agent: Agent,
    profile?: Profile
): ReadinessCheck[] {
    const checks: ReadinessCheck[] = [];
    const add = (label: string, result: boolean | null, note: string): void => {
        checks.push({
            label,
            status: result === null ? 'unknown' : result ? 'met' : 'missing',
            note
        });
    };
    const full = new Set(agent.discs.map(d => d.position)).size === 6;
    add('Six discs equipped', full, `${agent.discs.length}/6 slots filled.`);
    add(
        'Disc enhancement',
        full && agent.discs.every(d => d.rarity === 'S' && d.level === 15),
        `${agent.discs.filter(d => d.rarity === 'S' && d.level === 15).length}/6 S-rank discs at +15. This is an endgame equipment check.`
    );
    add(
        'W-engine equipped',
        !!agent.w_engine,
        agent.w_engine
            ? `${agent.w_engine.name} · Level ${agent.w_engine.level}`
            : 'No W-engine equipped.'
    );
    for (const slot of [4, 5, 6]) {
        const required = profile?.mains[slot];
        const suggested = profile?.guidance?.mains[slot];
        const disc = agent.discs.find(d => d.position === slot);
        add(
            `Slot ${slot} main stat`,
            required
                ? !!disc?.main_properties.some(s => s.type === +required)
                : suggested?.length
                  ? !!disc?.main_properties.some(s =>
                        suggested.includes(s.type)
                    )
                  : null,
            required
                ? 'Checked against your saved main-stat requirement.'
                : suggested?.length
                  ? 'Checked against the reviewed guide’s acceptable main stats. Alternatives are allowed.'
                  : 'No saved requirement. Recommended substats do not establish a slot-specific main stat.'
        );
    }
    const counts = setCounts(agent.discs);
    const { fourSet, twoSet } = savedSetRequirements(profile);
    const guideSets = profile?.guidance?.sets.map(setNameKey);
    add(
        'Set requirements',
        fourSet || twoSet
            ? (!fourSet || counts[fourSet] >= 4) &&
                  (!twoSet || counts[twoSet] >= (fourSet === twoSet ? 6 : 2))
            : guideSets?.length
              ? agent.discs.some(
                    d =>
                        counts[d.set_effect.id] >= 4 &&
                        guideSets.includes(setNameKey(d.set_effect.name))
                )
              : null,
        fourSet || twoSet
            ? 'Checked against your saved 4-piece / 2-piece requirements.'
            : guideSets?.length
              ? 'Checked against reviewed 4-piece recommendations. Changing active 4-piece effects is not modeled; search preserves them.'
              : 'Choose set requirements in Advanced; equipped sets alone do not establish suitability.'
    );
    for (const [id, rule] of Object.entries(profile?.rules ?? {})) {
        if (rule.minimum === null) {
            continue;
        }
        const stat = agent.properties.find(s => s.type === +id);
        const value = number(stat?.final);
        add(
            `${stat?.name ?? id} minimum`,
            value === null ? null : value + 1e-7 >= rule.minimum,
            `${value === null ? 'Unknown' : fmt(value)} / ${fmt(rule.minimum)} · saved initial-stat minimum.`
        );
    }
    for (const cap of effectCaps(agent, profile)) {
        const options = capOptions(cap, profile ?? {});
        if (!options.enabled) {
            continue;
        }
        const stat = agent.properties.find(s => s.type === cap.stat);
        const initial = number(stat?.final);
        const value =
            initial === null ||
            (cap.scope === 'combat' && options.combatBonus === null)
                ? null
                : initial + (cap.scope === 'combat' ? options.combatBonus! : 0);
        add(
            `${stat?.name ?? cap.stat} · ${cap.effect}`,
            value === null || cap.threshold === null
                ? null
                : value + 1e-7 >= cap.threshold,
            `${value === null ? 'Unknown' : fmt(value)} / ${cap.threshold === null ? 'unresolved target' : fmt(cap.threshold)} · ${cap.scope === 'combat' ? 'assumed combat stat' : 'initial stat'}. ${cap.condition} ${cap.remaining}`
        );
    }
    return checks;
}
