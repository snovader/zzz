import { inventoryDiscs } from './data.ts';
import {
    canUse,
    changedFourPieces,
    evaluate,
    isLocked,
    loadout,
    number,
    slotViolations,
    type OptimizerSettings,
    type Profile
} from './optimizer.ts';
import { discQuality } from './ratings.ts';
import { recommendedProfile } from './recommendations.ts';
import { searchAgent, type BuildCandidate } from './search.ts';
import type { Disc, Snapshot, Stat } from './types.ts';

// S-rank increments and main-stat progression, shared with the scanner's
// validated English layout model. Probabilities below are modeling assumptions.
const units: Record<number, [string, number, boolean]> = {
    11103: ['HP', 112, false],
    11102: ['HP', 3, true],
    12103: ['ATK', 19, false],
    12102: ['ATK', 3, true],
    13103: ['DEF', 15, false],
    13102: ['DEF', 4.8, true],
    20103: ['CRIT Rate', 2.4, true],
    21103: ['CRIT DMG', 4.8, true],
    31203: ['Anomaly Proficiency', 9, false],
    23203: ['PEN', 9, false]
};
const mains: Record<number, [number, number]> = {
    11103: [550, 110],
    12103: [79, 15.8],
    13103: [46, 9.2],
    11102: [7.5, 1.5],
    12102: [7.5, 1.5],
    13102: [12, 2.4],
    20103: [6, 1.2],
    21103: [12, 2.4],
    31203: [23, 4.6],
    31503: [7.5, 1.5],
    31603: [7.5, 1.5],
    31703: [7.5, 1.5],
    31803: [7.5, 1.5],
    31903: [7.5, 1.5],
    32303: [7.5, 1.5],
    23103: [6, 1.2],
    12202: [4.5, 0.9],
    31402: [7.5, 1.5],
    30502: [15, 3]
};
const slotMains: Record<number, number[]> = {
    1: [11103],
    2: [12103],
    3: [13103],
    4: [11102, 12102, 13102, 20103, 21103, 31203],
    5: [11102, 12102, 13102, 23103, 31503, 31603, 31703, 31803, 31903, 32303],
    6: [11102, 12102, 13102, 12202, 31402, 30502]
};
const formatted = (value: number, percent: boolean): string =>
    `${percent ? Number(value.toFixed(3)) : Math.floor(value + 1e-7)}${percent ? '%' : ''}`;

export interface UpgradeOutcome {
    disc: Disc;
    probability: number;
}

export function upgradeValidation(disc: Disc): string | null {
    if (disc.rarity !== 'S') {
        return 'Only S-rank discs are supported.';
    }
    if (!Number.isInteger(disc.level) || disc.level < 0 || disc.level > 15) {
        return 'Invalid enhancement level.';
    }
    const main = disc.main_properties[0];
    if (
        disc.main_properties.length !== 1 ||
        !slotMains[disc.position]?.includes(main?.type)
    ) {
        return 'Unsupported main stat or slot.';
    }
    const [start, step] = mains[main.type];
    const percent = ![11103, 12103, 13103, 31203].includes(main.type);
    const expected = number(formatted(start + step * disc.level, percent))!;
    if (
        main.value.endsWith('%') !== percent ||
        number(main.value) === null ||
        Math.abs(number(main.value)! - expected) > 0.11
    ) {
        return 'Main stat disagrees with its enhancement level.';
    }
    const stats = disc.properties;
    const milestones = Math.floor(disc.level / 3);
    const total = stats.reduce((sum, s) => sum + (s.rolls ?? 0), 0);
    if (
        stats.length < 3 ||
        stats.length > 4 ||
        (milestones > 0 && stats.length !== 4) ||
        new Set(stats.map(s => s.type)).size !== stats.length ||
        ![3 + milestones, 4 + milestones].includes(total) ||
        stats.some(s => {
            const unit = units[s.type] as (typeof units)[number] | undefined;
            return (
                !unit ||
                s.type === main.type ||
                !Number.isInteger(s.rolls) ||
                s.rolls! < 1 ||
                s.rolls! > milestones + 1 ||
                (s.upgrades !== undefined && s.upgrades !== s.rolls! - 1) ||
                s.value.endsWith('%') !== unit[2] ||
                number(s.value) === null ||
                Math.abs(number(s.value)! - unit[1] * s.rolls!) > 0.11
            );
        })
    ) {
        return 'Complete, consistent substat rolls are needed.';
    }
    return null;
}

function rolled(type: number, rolls: number): Stat {
    const [name, increment, percent] = units[type];
    return { type, name, rolls, value: formatted(increment * rolls, percent) };
}

// Merge equivalent roll sequences, retaining their probability mass. No random
// samples: every legal outcome is included under the equal-chance assumption.
export function upgradeOutcomes(disc: Disc, target = 15): UpgradeOutcome[] {
    const issue = upgradeValidation(disc);
    if (issue) {
        throw new Error(issue);
    }
    if (!Number.isInteger(target) || target < disc.level || target > 15) {
        throw new Error('Invalid target level.');
    }
    let states = [
        {
            stats: disc.properties.map(s => rolled(s.type, s.rolls!)),
            probability: 1
        }
    ];
    const remaining = Math.floor(target / 3) - Math.floor(disc.level / 3);
    for (let step = 0; step < remaining; step++) {
        const next = new Map<string, (typeof states)[number]>();
        for (const state of states) {
            const choices =
                state.stats.length < 4
                    ? Object.keys(units)
                          .map(Number)
                          .filter(
                              type =>
                                  type !== disc.main_properties[0].type &&
                                  !state.stats.some(s => s.type === type)
                          )
                    : state.stats.map(s => s.type);
            for (const type of choices) {
                const stats = state.stats.some(s => s.type === type)
                    ? state.stats.map(s =>
                          s.type === type ? rolled(type, s.rolls! + 1) : s
                      )
                    : [...state.stats, rolled(type, 1)];
                const key = stats.map(s => `${s.type}:${s.rolls}`).join('|');
                const existing = next.get(key);
                const probability = state.probability / choices.length;
                if (existing) {
                    existing.probability += probability;
                } else {
                    next.set(key, { stats, probability });
                }
            }
        }
        states = [...next.values()];
    }
    const main = disc.main_properties[0];
    const [start, step] = mains[main.type];
    return states.map(({ stats, probability }) => ({
        probability,
        disc: {
            ...disc,
            level: target,
            recommendedRolls: undefined,
            recommendedUpgrades: undefined,
            main_properties: [
                {
                    type: main.type,
                    name: main.name,
                    value: formatted(
                        start + step * target,
                        main.value.endsWith('%')
                    )
                }
            ],
            properties: stats
        }
    }));
}

export interface Distribution {
    mean: number;
    low: number;
    high: number;
    min: number;
    max: number;
}
export function distribution(
    values: Array<{ value: number; probability: number }>
): Distribution {
    const ordered = [...values].sort((a, b) => a.value - b.value);
    const quantile = (q: number): number => {
        let cumulative = 0;
        for (const item of ordered) {
            cumulative += item.probability;
            if (cumulative + 1e-9 >= q) {
                return item.value;
            }
        }
        return ordered.at(-1)!.value;
    };
    return {
        mean: values.reduce((sum, v) => sum + v.value * v.probability, 0),
        low: quantile(0.1),
        high: quantile(0.9),
        min: ordered[0].value,
        max: ordered.at(-1)!.value
    };
}

export interface UpgradeSuggestion {
    key: string;
    disc: Disc;
    wearer: string | null;
    agentId: number;
    agent: string;
    quality: Distribution;
    chance: number | null;
    expectedGain: number | null;
    baselineExact: boolean;
    reason: string;
    nextLevel: number;
    action: string;
    reveal: Array<{
        stat: string;
        chance: number;
        improvement: number | null;
        quality: number;
    }>;
}
export interface UpgradeRequest {
    snapshot: Snapshot;
    settings: OptimizerSettings;
    selected: number[];
    allowDonors: boolean;
}
export interface UpgradeResult {
    suggestions: UpgradeSuggestion[];
    skipped: number;
    timedOut: boolean;
    notes: string[];
}

export function suggestUpgrades(
    request: UpgradeRequest,
    progress: (message: string) => void = () => {}
): UpgradeResult {
    const { snapshot, settings, allowDonors } = request;
    const selected = [...new Set(request.selected)];
    if (
        selected.length === 0 ||
        selected.length > 8 ||
        selected.some(id => !snapshot.agents.some(a => a.id === id))
    ) {
        throw new Error('Select one to eight known agents.');
    }
    const deadline = performance.now() + 30000;
    const pool = inventoryDiscs(snapshot).filter(
        e => !e.wearer || selected.includes(e.wearer.id) || allowDonors
    );
    const candidates = pool.filter(
        e => e.disc.level < 15 && !isLocked(e, settings, snapshot)
    );
    const invalid = candidates.filter(e => upgradeValidation(e.disc));
    const valid = candidates.filter(e => !upgradeValidation(e.disc));
    const cache = new Map<string, UpgradeOutcome[]>();
    const result: UpgradeResult = {
        suggestions: [],
        skipped: invalid.length,
        timedOut: false,
        notes: []
    };
    for (const id of selected) {
        const agent = snapshot.agents.find(a => a.id === id)!;
        if (settings.lockedAgents.includes(id)) {
            result.notes.push(
                `${agent.name}: protected by optimizer preferences.`
            );
            continue;
        }
        const profile: Profile = recommendedProfile(
            agent,
            settings.profiles[id]
        );
        progress(`Finding a current build for ${agent.name}…`);
        const reference = searchAgent(
            snapshot,
            agent,
            profile,
            settings,
            pool,
            () => {},
            {
                exactLimit: 5000,
                beamWidth: 48,
                candidateLimit: 1,
                deadline: Math.min(deadline, performance.now() + 1500)
            }
        );
        const best = reference.builds[0] as BuildCandidate | undefined;
        const baseline = best ? loadout(agent, best.keys, snapshot) : null;
        // Read only beside an evaluation, which needs the baseline
        const referenceScore = best?.score ?? 0;
        if (!best) {
            result.notes.push(
                `${agent.name}: no feasible current reference found. Suggestions show roll quality only.`
            );
        }
        let misfits = 0;
        for (const entry of valid) {
            if (performance.now() >= deadline) {
                result.timedOut = true;
                return finish(result);
            }
            if (!canUse(entry, agent, settings, snapshot)) {
                continue;
            }
            const disc = entry.disc;
            if (
                pool.some(
                    equipped =>
                        equipped.wearer?.id === id &&
                        equipped.disc.position === disc.position &&
                        isLocked(equipped, settings, snapshot)
                )
            ) {
                continue;
            }
            const required = profile.mains[disc.position];
            const suggested = profile.guidance?.mains[disc.position];
            if (
                required
                    ? +required !== disc.main_properties[0].type
                    : suggested !== undefined &&
                      suggested.length > 0 &&
                      !suggested.includes(disc.main_properties[0].type)
            ) {
                continue;
            }
            const requiredSets = [profile.fourSet, profile.twoSet].filter(
                Boolean
            );
            if (
                requiredSets.length === 2 &&
                !requiredSets.includes(String(disc.set_effect.id))
            ) {
                continue;
            }
            if (discQuality(agent, disc, profile).score === null) {
                continue;
            }
            // Rolls never change a disc's set or main stat. If swapping it into
            // the reference breaks a requirement or changes an active 4-piece
            // bonus (which search preserves), no finish can beat the reference.
            const placed = baseline?.map(d =>
                d.position === disc.position ? disc : d
            );
            if (
                placed &&
                (slotViolations(placed, profile).length > 0 ||
                    changedFourPieces(agent.discs, placed).length > 0)
            ) {
                misfits++;
                continue;
            }
            progress(
                `Estimating ${agent.name} · ${disc.set_effect.name} [${disc.position}] +${disc.level}…`
            );
            let outcomes = cache.get(entry.key);
            if (!outcomes) {
                outcomes = upgradeOutcomes(disc);
                cache.set(entry.key, outcomes);
            }
            const qualities: Array<{ value: number; probability: number }> = [];
            let chance = 0,
                gain = 0,
                minimumGain = Infinity;
            let unknown = !baseline;
            let reason = baseline ? '' : 'No feasible current reference build.';
            const reveal = new Map<
                number,
                {
                    stat: string;
                    chance: number;
                    improvement: number;
                    quality: number;
                }
            >();
            for (const outcome of outcomes) {
                const { probability, disc: projected } = outcome;
                const projectedQuality = discQuality(
                    agent,
                    projected,
                    profile
                ).score!;
                qualities.push({
                    value: projectedQuality,
                    probability
                });
                const evaluated = baseline
                    ? evaluate(
                          agent,
                          baseline.map(d =>
                              d.position === disc.position ? projected : d
                          ),
                          profile
                      )
                    : null;
                const improves =
                    !!evaluated?.valid &&
                    evaluated.score! > referenceScore + 1e-7;
                if (
                    evaluated?.score === null ||
                    evaluated?.projection.blocked
                ) {
                    unknown = true;
                    reason =
                        evaluated.projection.warnings[0] ??
                        evaluated.violations[0] ??
                        'Build comparison unavailable.';
                }
                if (improves) {
                    chance += probability;
                    gain += probability * (evaluated.score! - referenceScore);
                }
                minimumGain = Math.min(
                    minimumGain,
                    improves ? evaluated.score! - referenceScore : 0
                );
                if (disc.properties.length === 3) {
                    const stat = projected.properties[3];
                    const branch = reveal.get(stat.type) ?? {
                        stat: `${stat.name}${stat.value.includes('%') && ['HP', 'ATK', 'DEF'].includes(stat.name) ? ' %' : ''}`,
                        chance: 0,
                        improvement: 0,
                        quality: 0
                    };
                    branch.chance += probability;
                    branch.quality += projectedQuality * probability;
                    if (improves) {
                        branch.improvement += probability;
                    }
                    reveal.set(stat.type, branch);
                }
            }
            const quality = distribution(qualities);
            const guaranteed = !unknown && minimumGain > 1e-7;
            result.suggestions.push({
                key: entry.key,
                disc,
                wearer: entry.wearer?.name ?? null,
                agentId: id,
                agent: agent.name,
                quality,
                chance: unknown ? null : chance,
                expectedGain: unknown ? null : gain,
                baselineExact: reference.exact,
                reason:
                    reason ||
                    (chance === 0
                        ? 'No modeled finish beats the current reference with the other five slots fixed.'
                        : guaranteed
                          ? 'Every modeled finish improves the reference build.'
                          : chance < 0.1
                            ? 'Under 10% modeled improvement chance. A long shot; prioritize stronger candidates first.'
                            : 'Reassess after the next milestone; future rolls remain random.'),
                nextLevel: guaranteed
                    ? 15
                    : Math.min(15, (Math.floor(disc.level / 3) + 1) * 3),
                action: guaranteed
                    ? 'Finish to +15'
                    : unknown
                      ? 'Review potential'
                      : chance === 0
                        ? 'Low priority'
                        : chance < 0.1
                          ? 'Long shot'
                          : disc.properties.length === 3
                            ? 'Reveal fourth stat'
                            : 'Try next milestone',
                reveal: [...reveal.values()].map(b => ({
                    stat: b.stat,
                    chance: b.chance,
                    improvement: unknown ? null : b.improvement / b.chance,
                    quality: b.quality / b.chance
                }))
            });
        }
        if (misfits) {
            result.notes.push(
                `${agent.name}: ${misfits} disc${misfits === 1 ? '' : 's'} left out because, with the reference's other five slots fixed, the set or main stat would break a requirement or change an active 4-piece bonus.`
            );
        }
    }
    return finish(result);
}

function finish(result: UpgradeResult): UpgradeResult {
    result.suggestions.sort(
        (a, b) =>
            (b.chance ?? -1) - (a.chance ?? -1) ||
            b.quality.mean - a.quality.mean ||
            a.key.localeCompare(b.key)
    );
    return result;
}
