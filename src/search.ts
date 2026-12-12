import type { DiscEntry } from './data.ts';
import { inventoryDiscs } from './data.ts';
import { searchGlobal } from './global-search.ts';
import type { OptimizerSettings, Profile } from './optimizer.ts';
import {
    canUse,
    defaultProfile,
    equippedKeys,
    evaluate,
    mainPreferenceScore,
    setCounts,
    statScore,
} from './optimizer.ts';
import { searchRoster } from './roster-search.ts';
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
        specialtyGroups?: ReturnType<
            typeof import('./specialty-priority.ts').specialtySummary
        >;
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

function compare(a: BuildCandidate, b: BuildCandidate) {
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
        beamWidth: BEAM_WIDTH,
    },
): AgentSearch {
    const candidateLimit = limits.candidateLimit ?? TOP;
    let truncated = false;
    const expired = () =>
        limits.deadline !== undefined && performance.now() >= limits.deadline;
    const slots = Array.from({ length: 6 }, (_, i) =>
        available.filter(
            (e) =>
                e.disc.position === i + 1 &&
                canUse(e, agent, settings, snapshot) &&
                (!profile.mains[i + 1] ||
                    e.disc.main_properties.some(
                        (s) => String(s.type) === profile.mains[i + 1],
                    )),
        ),
    );
    const combinations = slots.reduce((n, s) => n * s.length, 1);
    const result: AgentSearch = {
        agentId: agent.id,
        builds: [],
        exact: combinations <= limits.exactLimit,
        examined: 0,
        combinations,
    };
    if (!Object.values(profile.rules).some((r) => r.weight > 0)) {
        result.reason =
            'Set at least one positive stat weight in Optimize › Advanced.';
        return result;
    }
    if (slots.some((s) => !s.length)) {
        result.exact = true;
        result.reason =
            'At least one slot has no available disc after locks, main-stat rules and earlier allocations.';
        return result;
    }
    const original = equippedKeys(agent, snapshot),
        currentCounts = setCounts(agent.discs);
    const requirements: Record<string, number> = {};
    // Preserve existing 4-piece activation: conditional effects remain frozen.
    for (const [id, count] of Object.entries(currentCounts))
        if (count >= 4) requirements[id] = 4;
    if (profile.fourSet) requirements[profile.fourSet] = 4;
    if (profile.twoSet)
        requirements[profile.twoSet] = Math.max(
            requirements[profile.twoSet] ?? 0,
            profile.twoSet === profile.fourSet ? 6 : 2,
        );
    function possible(chosen: DiscEntry[]) {
        const counts = setCounts(chosen.map((e) => e.disc));
        // Different sets compete for the same remaining slots. Independent
        // reachability checks alone can retain impossible 4+2 partial builds.
        const missing = Object.entries(requirements).reduce(
            (sum, [id, need]) => sum + Math.max(0, need - (counts[id] ?? 0)),
            0,
        );
        if (missing > 6 - chosen.length) return false;
        for (const [id, count] of Object.entries(counts))
            if (count >= 4 && !(currentCounts[id] >= 4)) return false;
        for (const [id, need] of Object.entries(requirements)) {
            const reachable =
                (counts[id] ?? 0) +
                slots
                    .slice(chosen.length)
                    .filter((slot) =>
                        slot.some((e) => String(e.disc.set_effect.id) === id),
                    ).length;
            if (reachable < need) return false;
        }
        return true;
    }
    const found = new Map<string, BuildCandidate>();
    function accept(chosen: DiscEntry[]) {
        result.examined++;
        if (result.examined % 500 === 0)
            progress({
                agentId: agent.id,
                examined: result.examined,
                phase: result.exact
                    ? 'Enumerating complete builds'
                    : 'Checking beam candidates',
            });
        const evaluated = evaluate(
            agent,
            chosen.map((e) => e.disc),
            profile,
        );
        if (!evaluated.valid || evaluated.score === null) return;
        const keys = chosen.map((e) => e.key),
            id = keys.join('|');
        found.set(id, {
            keys,
            score: evaluated.score,
            changes: keys.filter((key, i) => key !== original[i]).length,
        });
        if (found.size > candidateLimit * 2) {
            truncated = true;
            const best = [...found.values()]
                .sort(compare)
                .slice(0, candidateLimit);
            found.clear();
            for (const b of best) found.set(b.keys.join('|'), b);
        }
    }
    // Keep a feasible equipped baseline, even if the beam discards its path.
    const baseline = original.map((key, i) =>
        slots[i].find((e) => e.key === key),
    );
    if (baseline.every(Boolean)) accept(baseline as DiscEntry[]);
    if (result.exact) {
        function visit(chosen: DiscEntry[]) {
            if (expired()) {
                result.exact = false;
                return;
            }
            if (!possible(chosen)) return;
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
        visit([]);
    } else {
        function heuristic(chosen: DiscEntry[]) {
            const provisional = slots.map(
                (slot, i) =>
                    chosen[i] ??
                    slot.find((e) => e.key === original[i]) ??
                    slot[0],
            );
            const projected = evaluate(
                agent,
                provisional.map((e) => e.disc),
                profile,
            ).projection;
            let score = 0,
                shortfall = 0;
            for (const row of projected.rows) {
                const rule = profile.rules[row.id];
                if (!rule) continue;
                const value = row.projected ?? 0;
                score += statScore(agent, profile, row.id, value);
                if (rule.minimum !== null)
                    shortfall +=
                        Math.max(0, rule.minimum - value) /
                        Math.max(1, rule.minimum);
            }
            score += mainPreferenceScore(
                provisional.map((e) => e.disc),
                profile,
            );
            if (profile.guidance)
                score -=
                    1000 *
                    projected.rows.filter(
                        (row) =>
                            row.delta === null ||
                            (row.delta !== 0 && row.projected === null),
                    ).length;
            return score - Math.max(1, Math.abs(score)) * shortfall;
        }
        let beam: DiscEntry[][] = [[]];
        for (let depth = 0; depth < 6; depth++) {
            if (expired()) break;
            const expanded: {
                chosen: DiscEntry[];
                score: number;
                moves: number;
            }[] = [];
            expansion: for (const partial of beam)
                for (const entry of slots[depth]) {
                    if (expired()) break expansion;
                    const chosen = [...partial, entry];
                    if (!possible(chosen)) continue;
                    if (depth === 5) {
                        accept(chosen);
                        continue;
                    }
                    expanded.push({
                        chosen,
                        score: heuristic(chosen),
                        moves: chosen.filter((e, i) => e.key !== original[i])
                            .length,
                    });
                }
            expanded.sort(
                (a, b) =>
                    b.score - a.score ||
                    a.moves - b.moves ||
                    a.chosen
                        .map((e) => e.key)
                        .join('|')
                        .localeCompare(b.chosen.map((e) => e.key).join('|')),
            );
            beam = expanded.slice(0, limits.beamWidth).map((n) => n.chosen);
            progress({
                agentId: agent.id,
                examined: result.examined,
                phase: `Searched ${depth + 1} of 6 slots`,
            });
        }
    }
    result.candidateComplete =
        result.exact && !truncated && found.size <= candidateLimit;
    result.builds = [...found.values()].sort(compare).slice(0, candidateLimit);
    if (!result.builds.length)
        result.reason = result.exact
            ? 'No complete build satisfies the constraints and supported scoring model.'
            : 'The bounded search found no valid build. This does not prove that none exists; try narrower set/main-stat rules or a different priority order.';
    return result;
}

export function allocate(
    request: SearchRequest,
    progress: (p: SearchProgress) => void = () => {},
    onCandidate: (result: Allocation) => void = () => {},
): Allocation {
    const { snapshot, settings, order, allowDonors, mode } = request;
    const output: Allocation = {
        results: [],
        complete: false,
        assignments: {},
        errors: [],
    };
    if (
        !order.length ||
        order.length > (request.roster ? snapshot.agents.length : 8) ||
        new Set(order).size !== order.length ||
        order.some((id) => !snapshot.agents.some((a) => a.id === id)) ||
        (mode === 'single' && order.length !== 1)
    ) {
        output.errors.push(
            request.roster
                ? 'Choose distinct owned Agents for roster optimization.'
                : 'Choose one to eight distinct owned Agents (one for single-Agent search).',
        );
        return output;
    }
    const selected = order.map(
        (id) => snapshot.agents.find((a) => a.id === id)!,
    );
    for (const agent of selected) {
        const profile = settings.profiles[agent.id] ?? defaultProfile(agent);
        if (!Object.values(profile.rules).some((r) => r.weight > 0))
            output.errors.push(
                `${agent.name}: set at least one positive stat weight in Optimize › Advanced.`,
            );
    }
    if (output.errors.length) return output;
    const globalMode =
        mode === 'balanced' || mode === 'weighted' || mode === 'specialty';
    const pool = inventoryDiscs(snapshot).filter(
        (e) => allowDonors || e.wearer === null || order.includes(e.wearer.id),
    );
    if (request.roster) {
        if (
            !['balanced', 'weighted', 'specialty'].includes(mode) ||
            !Number.isFinite(request.roster.budgetMs) ||
            request.roster.budgetMs < 100 ||
            request.roster.budgetMs > 60000
        ) {
            output.errors.push(
                'Roster search requires a global strategy and a time budget between 100 ms and 60 seconds.',
            );
            return output;
        }
        return searchRoster(request, pool, progress, onCandidate);
    }
    const used = new Set<string>();
    if (globalMode)
        Object.assign(output, searchGlobal(request, pool, progress));
    else
        for (const agent of selected) {
            progress({
                agentId: agent.id,
                examined: 0,
                phase: 'Starting search',
            });
            const profile =
                settings.profiles[agent.id] ?? defaultProfile(agent);
            const result = searchAgent(
                snapshot,
                agent,
                profile,
                settings,
                pool.filter((e) => !used.has(e.key)),
                progress,
            );
            output.results.push(result);
            if (!result.builds.length) {
                output.errors.push(`${agent.name}: ${result.reason}`);
                break;
            }
            for (const key of result.builds[0].keys) used.add(key);
        }
    output.complete =
        output.results.length === order.length &&
        output.results.every((r) => r.builds.length > 0);
    if (!output.complete) return output; // Failed greedy prefixes are not allocation plans.
    for (const result of output.results)
        for (const key of result.builds[0].keys) used.add(key);
    // Non-selected Agents keep only discs not reassigned by this proposal.
    for (const agent of snapshot.agents)
        output.assignments[agent.id] = equippedKeys(agent, snapshot).map(
            (key) => (used.has(key) ? '' : key),
        );
    for (const result of output.results)
        output.assignments[result.agentId] = result.builds[0].keys;
    const assigned = Object.values(output.assignments).flat().filter(Boolean);
    if (new Set(assigned).size !== assigned.length)
        throw new Error('Allocation violated unique ownership.');
    return output;
}
