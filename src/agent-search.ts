import type { DiscEntry } from './data.ts';
import {
    canUse,
    equippedKeys,
    evaluate,
    mainPreferenceScore,
    setCounts,
    statScore,
    type OptimizerSettings,
    type Profile,
    type Rule
} from './optimizer.ts';
import type { SpecialtySummary } from './specialty-priority.ts';
import type { Agent, Snapshot } from './types.ts';

export interface BuildCandidate {
    keys: string[];
    score: number;
    changes: number;
}
export interface AgentSearch {
    agentId: number;
    builds: BuildCandidate[];
    exact: boolean;
    examined: number;
    combinations: number;
    reason?: string;
    candidateComplete?: boolean;
}
export interface SearchRequest {
    snapshot: Snapshot;
    settings: OptimizerSettings;
    order: number[];
    allowDonors: boolean;
    mode: 'single' | 'priority' | 'balanced' | 'weighted' | 'specialty';
    agentWeights?: Record<string, number>;
    roster?: { budgetMs: number };
}
export interface Allocation {
    results: AgentSearch[];
    complete: boolean;
    assignments: Record<string, string[]>;
    errors: string[];
    global?: {
        exact: boolean;
        objective: number;
        references: Record<string, number>;
        retained: Record<string, number>;
        candidateCounts: Record<string, number>;
        specialtyGroups?: SpecialtySummary[];
    };
}
export interface SearchProgress {
    agentId: number;
    examined: number;
    phase: string;
}
const EXACT_LIMIT = 50000;
const BEAM_WIDTH = 200;
const TOP = 5;

function compare(a: BuildCandidate, b: BuildCandidate): number {
    return (
        b.score - a.score ||
        a.changes - b.changes ||
        a.keys.join('|').localeCompare(b.keys.join('|'))
    );
}

export function searchAgent(
    snapshot: Snapshot,
    agent: Agent,
    profile: Profile,
    settings: OptimizerSettings,
    available: DiscEntry[],
    progress: (p: SearchProgress) => void = () => {},
    limits: {
        exactLimit: number;
        beamWidth: number;
        candidateLimit?: number;
        deadline?: number;
    } = {
        exactLimit: EXACT_LIMIT,
        beamWidth: BEAM_WIDTH
    }
): AgentSearch {
    const candidateLimit = limits.candidateLimit ?? TOP;
    let truncated = false;
    const expired = (): boolean =>
        limits.deadline !== undefined && performance.now() >= limits.deadline;
    const slots = Array.from({ length: 6 }, (_, i) =>
        available.filter(
            e =>
                e.disc.position === i + 1 &&
                canUse(e, agent, settings, snapshot) &&
                (!profile.mains[i + 1] ||
                    e.disc.main_properties.some(
                        s => String(s.type) === profile.mains[i + 1]
                    ))
        )
    );
    const combinations = slots.reduce((n, s) => n * s.length, 1);
    const result: AgentSearch = {
        agentId: agent.id,
        builds: [],
        exact: combinations <= limits.exactLimit,
        examined: 0,
        combinations
    };
    if (!Object.values(profile.rules).some(r => r.weight > 0)) {
        result.reason =
            'Set at least one positive stat weight in Optimize › Advanced.';
        return result;
    }
    if (slots.some(s => s.length === 0)) {
        result.exact = true;
        result.reason =
            'At least one slot has no available disc after locks, main-stat rules and earlier allocations.';
        return result;
    }
    const original = equippedKeys(agent, snapshot);
    const currentCounts = setCounts(agent.discs);
    const requirements: Record<string, number> = {};
    // Preserve existing 4-piece activation: conditional effects remain frozen.
    for (const [id, count] of Object.entries(currentCounts)) {
        if (count >= 4) {
            requirements[id] = 4;
        }
    }
    if (profile.fourSet) {
        requirements[profile.fourSet] = 4;
    }
    if (profile.twoSet) {
        requirements[profile.twoSet] = Math.max(
            requirements[profile.twoSet] ?? 0,
            profile.twoSet === profile.fourSet ? 6 : 2
        );
    }
    function possible(chosen: DiscEntry[]): boolean {
        const counts = setCounts(chosen.map(e => e.disc));
        // Different sets compete for the same remaining slots. Independent
        // reachability checks alone can retain impossible 4+2 partial builds.
        const missing = Object.entries(requirements).reduce(
            (sum, [id, need]) => sum + Math.max(0, need - (counts[id] ?? 0)),
            0
        );
        if (missing > 6 - chosen.length) {
            return false;
        }
        for (const [id, count] of Object.entries(counts)) {
            if (count >= 4 && !(currentCounts[id] >= 4)) {
                return false;
            }
        }
        for (const [id, need] of Object.entries(requirements)) {
            const reachable =
                (counts[id] ?? 0) +
                slots
                    .slice(chosen.length)
                    .filter(slot =>
                        slot.some(e => String(e.disc.set_effect.id) === id)
                    ).length;
            if (reachable < need) {
                return false;
            }
        }
        return true;
    }
    const found = new Map<string, BuildCandidate>();
    function accept(chosen: DiscEntry[]): void {
        result.examined++;
        if (result.examined % 500 === 0) {
            progress({
                agentId: agent.id,
                examined: result.examined,
                phase: result.exact
                    ? 'Enumerating complete builds'
                    : 'Checking beam candidates'
            });
        }
        const evaluated = evaluate(
            agent,
            chosen.map(e => e.disc),
            profile
        );
        if (!evaluated.valid || evaluated.score === null) {
            return;
        }
        const keys = chosen.map(e => e.key);
        const id = keys.join('|');
        found.set(id, {
            keys,
            score: evaluated.score,
            changes: keys.filter((key, i) => key !== original[i]).length
        });
        if (found.size > candidateLimit * 2) {
            truncated = true;
            const best = [...found.values()]
                .sort(compare)
                .slice(0, candidateLimit);
            found.clear();
            for (const b of best) {
                found.set(b.keys.join('|'), b);
            }
        }
    }
    // Keep a feasible equipped baseline, even if the beam discards its path.
    const baseline = original.map((key, i) =>
        slots[i].find(e => e.key === key)
    );
    if (baseline.every(Boolean)) {
        accept(baseline as DiscEntry[]);
    }
    function visit(chosen: DiscEntry[]): void {
        if (expired()) {
            result.exact = false;
            return;
        }
        if (!possible(chosen)) {
            return;
        }
        if (chosen.length === 6) {
            accept(chosen);
            return;
        }
        for (const entry of slots[chosen.length]) {
            if (expired()) {
                result.exact = false;
                break;
            }
            visit([...chosen, entry]);
        }
    }
    function heuristic(chosen: DiscEntry[]): number {
        const provisional = slots.map(
            (slot, i) =>
                chosen[i] ?? slot.find(e => e.key === original[i]) ?? slot[0]
        );
        const projected = evaluate(
            agent,
            provisional.map(e => e.disc),
            profile
        ).projection;
        let score = 0;
        let shortfall = 0;
        for (const row of projected.rows) {
            const rule = profile.rules[row.id] as Rule | undefined;
            if (!rule) {
                continue;
            }
            const value = row.projected ?? 0;
            score += statScore(agent, profile, row.id, value);
            if (rule.minimum !== null) {
                shortfall +=
                    Math.max(0, rule.minimum - value) /
                    Math.max(1, rule.minimum);
            }
        }
        score += mainPreferenceScore(
            provisional.map(e => e.disc),
            profile
        );
        if (profile.guidance) {
            score -=
                1000 *
                projected.rows.filter(
                    row =>
                        row.delta === null ||
                        (row.delta !== 0 && row.projected === null)
                ).length;
        }
        return score - Math.max(1, Math.abs(score)) * shortfall;
    }
    if (result.exact) {
        visit([]);
    } else {
        let beam: DiscEntry[][] = [[]];
        for (let depth = 0; depth < 6; depth++) {
            if (expired()) {
                break;
            }
            const expanded: Array<{
                chosen: DiscEntry[];
                score: number;
                moves: number;
            }> = [];
            expansion: for (const partial of beam) {
                for (const entry of slots[depth]) {
                    if (expired()) {
                        break expansion;
                    }
                    const chosen = [...partial, entry];
                    if (!possible(chosen)) {
                        continue;
                    }
                    if (depth === 5) {
                        accept(chosen);
                        continue;
                    }
                    expanded.push({
                        chosen,
                        score: heuristic(chosen),
                        moves: chosen.filter((e, i) => e.key !== original[i])
                            .length
                    });
                }
            }
            expanded.sort(
                (a, b) =>
                    b.score - a.score ||
                    a.moves - b.moves ||
                    a.chosen
                        .map(e => e.key)
                        .join('|')
                        .localeCompare(b.chosen.map(e => e.key).join('|'))
            );
            beam = expanded.slice(0, limits.beamWidth).map(n => n.chosen);
            progress({
                agentId: agent.id,
                examined: result.examined,
                phase: `Searched ${depth + 1} of 6 slots`
            });
        }
    }
    result.candidateComplete =
        result.exact && !truncated && found.size <= candidateLimit;
    result.builds = [...found.values()].sort(compare).slice(0, candidateLimit);
    if (result.builds.length === 0) {
        result.reason = result.exact
            ? 'No complete build satisfies the constraints and supported scoring model.'
            : 'The bounded search found no valid build. This does not prove that none exists; try narrower set/main-stat rules or a different priority order.';
    }
    return result;
}
