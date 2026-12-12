import { effectCaps } from './caps.ts';
import {
    guides,
    guideStatNames,
    GUIDE_REVIEWED,
    GUIDE_VERSION,
    type Guide
} from './guides.ts';
import {
    blankRule,
    defaultProfile,
    number,
    type Profile,
    type Rule
} from './optimizer.ts';
import type { Agent, Disc, Snapshot, Stat } from './types.ts';

// Keep imported HoYoLAB choices intact and label the fallback explicitly.
// Guide weights never fabricate HoYoLAB flags or roll counts.
export interface DisplayRecommendations {
    source: 'HoYoLAB' | 'Prydwen' | null;
    stats: NonNullable<Agent['recommendations']>['stats'];
}
export function displayRecommendations(
    agent: Agent,
    profile?: Profile
): DisplayRecommendations {
    if (agent.recommendations?.stats.length) {
        return {
            source: 'HoYoLAB',
            stats: agent.recommendations.stats
        };
    }
    const guidance = (profile ?? recommendedProfile(agent)).guidance;
    const stats = guidance?.source
        ? Object.entries(guidance.weights)
              .filter(([, weight]) => weight > 0)
              .sort((a, b) => b[1] - a[1])
              .map(([id]) => ({
                  type: +id,
                  name: guideStatNames[+id] ?? id,
                  systemId: Math.floor(+id / 100)
              }))
        : [];
    return { source: stats.length > 0 ? 'Prydwen' : null, stats };
}

export function discWithRecommendations(
    agent: Agent,
    disc: Disc,
    profile?: Profile
): { source: DisplayRecommendations['source']; disc: Disc } {
    const recommendations = displayRecommendations(agent, profile);
    const recommendedTypes = new Set(
        recommendations.stats.map(stat => stat.type)
    );
    const resolvedProfile = profile ?? recommendedProfile(agent);
    const mainTypes = new Set(
        recommendations.source === 'Prydwen'
            ? (resolvedProfile.guidance?.mains[disc.position] ?? [])
            : recommendedTypes
    );
    const mark = (stat: Stat, preferred: boolean): Stat => ({
        ...stat,
        recommended:
            recommendations.source === 'Prydwen'
                ? preferred
                : (stat.recommended ?? preferred)
    });
    return {
        source: recommendations.source,
        disc: {
            ...disc,
            main_properties: disc.main_properties.map(stat =>
                mark(stat, mainTypes.has(stat.type))
            ),
            properties: disc.properties.map(stat =>
                mark(stat, recommendedTypes.has(stat.type))
            )
        }
    };
}

export interface Guidance {
    version: number;
    reviewed: string;
    source: string | null;
    label: string;
    mains: Record<string, number[]>;
    sets: string[];
    weights: Record<string, number>;
    notes: string[];
    /** False when fourSet/twoSet are equipped defaults rather than saved choices. */
    explicitSets?: boolean;
}
export const emptyProfile = (): Profile => ({
    rules: {},
    mains: {},
    fourSet: '',
    twoSet: ''
});
// S-rank roll equivalents make unlike stat units comparable. Percentage HP/ATK/
// DEF and flat rolls collapse to the same total-stat objective, using the larger
// recommendation after converting each to points per actual stat unit.
const rolls: Record<number, [number, number, boolean]> = {
    11102: [1, 3, true],
    11103: [1, 112, false],
    12102: [2, 3, true],
    12103: [2, 19, false],
    13102: [3, 4.8, true],
    13103: [3, 15, false],
    20103: [5, 2.4, false],
    21103: [6, 4.8, false],
    31203: [8, 9, false],
    23203: [232, 9, false]
};

export function recommendedProfile(agent: Agent, saved?: Profile): Profile {
    const guide = guides[agent.id] as Guide | undefined;
    const variant = saved?.buildVariant ?? 'recommended';
    const weights: Record<string, number> = {};
    let tiers = guide?.tiers ?? [
        agent.recommendations?.stats.map(s => s.type) ?? []
    ];
    const mains = structuredClone(guide?.mains ?? {});
    if (guide?.variants === 'support' && variant !== 'recommended') {
        tiers = [
            ...tiers,
            variant === 'anomaly' ? [31203] : [20103, 21103],
            [23203]
        ];
    }
    if (guide?.variants === 'stun' && variant === 'anomaly') {
        tiers = [[31203], [12102], [23203], [12103]];
        mains[4] = [31203];
    }
    tiers.forEach((tier, index) => {
        tier.forEach(id => {
            const factor = 0.65 ** index;
            weights[id] =
                factor *
                ([11103, 12103, 13103].includes(id)
                    ? 0.25
                    : id === 23203
                      ? 0.5
                      : 1);
        });
    });
    const rules: Record<string, Rule> = {};
    const notes: string[] = [...(guide?.notes ?? [])];
    if (guide && !agent.recommendations?.stats.length) {
        notes.push(
            'This import contains no usable HoYoLAB recommendation list. Prydwen provides the build guidance even when no discs are equipped.'
        );
    }
    for (const [stat, weight] of Object.entries(weights)) {
        const mapped = rolls[+stat] as (typeof rolls)[number] | undefined;
        if (!mapped) {
            continue;
        }
        const [metric, increment, percent] = mapped;
        const base = number(
            agent.properties.find(s => s.type === metric)?.value
        );
        const size = percent ? ((base ?? 0) * increment) / 100 : increment;
        if (size <= 0) {
            continue;
        }
        rules[metric] = {
            ...blankRule(),
            weight: Math.max(rules[metric]?.weight ?? 0, weight / size)
        };
    }
    // Main-only offensive stats need explicit value too. Ten roll-equivalent
    // points for a full S-rank main is a transparent proxy, not damage simulation.
    for (const type of mains[5] ?? []) {
        const metric =
            type === 23103
                ? 9
                : [31503, 31603, 31703, 31803, 31903, 32303].includes(type)
                  ? Math.floor(type / 100)
                  : null;
        if (
            metric !== null &&
            number(agent.properties.find(s => s.type === metric)?.final) !==
                null
        ) {
            rules[metric] = {
                ...blankRule(),
                weight: 10 / (type === 23103 ? 24 : 30)
            };
        }
    }
    // Buff-focused agents prioritize their threshold, then their secondary stats.
    // Remielle still needs actual team context; this never assumes three Anomaly agents.
    for (const cap of effectCaps(agent, saved)) {
        const rule = rules[cap.stat] as Rule | undefined;
        if (cap.defaultAfterCap === 0 && rule) {
            rule.weight *= 3;
        }
        if (
            cap.threshold === null ||
            (cap.scope === 'combat' &&
                saved?.effectCaps?.[cap.stat]?.combatBonus == null)
        ) {
            notes.push(
                `${cap.effect}: team or combat context is unresolved; no automatic numeric cap is assumed.`
            );
        }
    }
    notes.push(
        'Active 4-piece effects are preserved. Changed stats without a reported total, or Impact/AM/Energy Regen changes without a known base, cannot be compared.'
    );
    if (!guide) {
        notes.push(
            'HoYoLAB substats only: no reviewed main-stat or set profile is available for this agent.'
        );
    }
    if (
        Object.keys(saved?.rules ?? {}).length > 0 ||
        Object.values(saved?.mains ?? {}).some(Boolean) ||
        saved?.fourSet ||
        saved?.twoSet
    ) {
        notes.push(
            'Saved Advanced requirements and stat weights override the automatic defaults.'
        );
    }
    return {
        ...defaultProfile(agent),
        ...saved,
        rules: { ...rules, ...saved?.rules },
        guidance: {
            version: GUIDE_VERSION,
            reviewed: GUIDE_REVIEWED,
            source: guide
                ? `https://www.prydwen.gg/zenless/characters/${guide.slug}`
                : null,
            label: guide
                ? `${guide.variants === 'support' && variant === 'recommended' ? 'Buff-focused' : variant === 'anomaly' ? 'Anomaly' : variant === 'crit' ? 'Crit' : 'Recommended'} build`
                : 'HoYoLAB fallback',
            mains,
            sets: guide?.sets ?? [],
            weights,
            notes,
            explicitSets:
                saved?.fourSet !== undefined || saved?.twoSet !== undefined
        }
    };
}
// One stable object per snapshot, so memoized consumers such as the inventory
// recommendations do not recompute on every render.
const snapshotProfiles = new WeakMap<Snapshot, Record<string, Profile>>();
export function recommendedProfiles(
    snapshot: Snapshot
): Record<string, Profile> {
    let profiles = snapshotProfiles.get(snapshot);
    if (!profiles) {
        profiles = Object.fromEntries(
            snapshot.agents.map(a => [
                a.id,
                recommendedProfile(a, snapshot.optimizer?.profiles[a.id])
            ])
        );
        snapshotProfiles.set(snapshot, profiles);
    }
    return profiles;
}
