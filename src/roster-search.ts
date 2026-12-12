import {
    searchAgent,
    type Allocation,
    type BuildCandidate,
    type SearchProgress,
    type SearchRequest
} from './agent-search.ts';
import type { DiscEntry } from './data.ts';
import {
    canUse,
    defaultProfile,
    equippedKeys,
    evaluate,
    loadout
} from './optimizer.ts';
import {
    specialtyGroup,
    specialtyQuality,
    specialtySummary
} from './specialty-priority.ts';

type Plan = Record<string, BuildCandidate>;

// An anytime heuristic: keep a feasible incumbent, combine bounded portfolios,
// then re-search pairs/triples against the discs released by that group.
export function searchRoster(
    request: SearchRequest,
    pool: DiscEntry[],
    progress: (p: SearchProgress) => void,
    onCandidate: (a: Allocation) => void
): Allocation {
    const { snapshot, settings, mode } = request;
    const group = (id: number): number =>
        mode === 'specialty'
            ? specialtyGroup(snapshot.agents.find(a => a.id === id)!.specialty)
            : 0;
    const ids = [...request.order].sort((a, b) => group(a) - group(b) || a - b);
    const deadline = performance.now() + request.roster!.budgetMs;
    const expired = (): boolean => performance.now() >= deadline;
    const agents = new Map(snapshot.agents.map(a => [a.id, a]));
    const profiles = Object.fromEntries(
        ids.map(id => [
            id,
            settings.profiles[id] ?? defaultProfile(agents.get(id)!)
        ])
    );
    const weights = Object.fromEntries(
        ids.map(id => [
            id,
            mode === 'weighted' ? (request.agentWeights?.[id] ?? 1) : 1
        ])
    );
    const failure = (message: string): Allocation => ({
        complete: false,
        assignments: {},
        results: [],
        errors: [message]
    });
    if (
        Object.values(weights).some(
            w => !Number.isFinite(w) || w <= 0 || w > 1000
        )
    ) {
        return failure(
            'Agent importance must be greater than zero and at most 1,000.'
        );
    }
    for (let slot = 1; slot <= 6; slot++) {
        const count = pool.filter(
            e =>
                e.disc.position === slot &&
                ids.some(id => canUse(e, agents.get(id)!, settings, snapshot))
        ).length;
        if (count < ids.length) {
            return failure(
                `Slot ${slot} has only ${count} usable discs for ${ids.length} Build agents. Move agents to Protect or Bench, or make more donors available. Every Build agent needs all six slots.`
            );
        }
    }
    const portfolios: Record<string, BuildCandidate[]> = {};
    const references: Record<string, number> = {};
    // Assigned in `accept`, which the compiler doesn't follow
    let best = null as Plan | null;
    const baseline: Plan = {};
    const available = new Map(pool.map(e => [e.key, e]));
    for (const id of ids) {
        const a = agents.get(id)!;
        // Score the current inventory, not the imported originals: edits and
        // deletions change what this agent actually wears.
        const keys = equippedKeys(a, snapshot);
        const usable = keys.every(key => {
            const entry = available.get(key);
            return entry !== undefined && canUse(entry, a, settings, snapshot);
        });
        const score = usable
            ? evaluate(a, loadout(a, keys, snapshot), profiles[id])
            : null;
        if (score?.valid && score.score !== null && score.score > 0) {
            const build = { keys, score: score.score, changes: 0 };
            baseline[id] = build;
            references[id] = score.score;
            portfolios[id] = [build];
        } else {
            portfolios[id] = [];
        }
    }
    const quality = (plan: Plan): number[] => {
        const members = Object.keys(plan);
        if (mode === 'specialty') {
            return [
                ...specialtyQuality(plan, references, snapshot.agents),
                -members.reduce((sum, id) => sum + plan[id].changes, 0)
            ];
        }
        const ratios = members.map(id => plan[id].score / references[id]);
        const average =
            members.reduce(
                (sum, id) =>
                    sum + (weights[id] * plan[id].score) / references[id],
                0
            ) / members.reduce((sum, id) => sum + weights[id], 0);
        return [
            mode === 'balanced' ? Math.min(...ratios) : average,
            average,
            -members.reduce((sum, id) => sum + plan[id].changes, 0)
        ];
    };
    const compare = (a: Plan, b: Plan): number => {
        const x = quality(a),
            y = quality(b);
        for (let i = 0; i < x.length; i++) {
            if (Math.abs(x[i] - y[i]) > 1e-10) {
                return y[i] - x[i];
            }
        }
        return 0;
    };
    const result = (plan: Plan): Allocation => {
        const used = new Set(Object.values(plan).flatMap(b => b.keys));
        if (used.size !== ids.length * 6) {
            throw new Error('Duplicate disc in roster proposal');
        }
        const assignments = Object.fromEntries(
            snapshot.agents.map(a => [
                a.id,
                plan[a.id]?.keys ??
                    equippedKeys(a, snapshot).map(k => (used.has(k) ? '' : k))
            ])
        );
        return {
            complete: true,
            assignments,
            errors: [],
            results: ids.map(id => ({
                agentId: id,
                builds: [plan[id]],
                exact: false,
                examined: 0,
                combinations: 0
            })),
            global: {
                exact: false,
                objective: quality(plan)[0],
                references: { ...references },
                ...(mode === 'specialty'
                    ? {
                          specialtyGroups: specialtySummary(
                              plan,
                              references,
                              snapshot.agents
                          )
                      }
                    : {}),
                retained: Object.fromEntries(
                    ids.map(id => [id, plan[id].score / references[id]])
                ),
                candidateCounts: Object.fromEntries(
                    ids.map(id => [id, portfolios[id].length])
                )
            }
        };
    };
    const accept = (plan: Plan): void => {
        if (
            Object.keys(plan).length !== ids.length ||
            (best && compare(plan, best) >= 0)
        ) {
            return;
        }
        best = { ...plan };
        onCandidate(result(best));
    };
    if (Object.keys(baseline).length === ids.length) {
        accept(baseline);
    }
    const run = (
        id: number,
        available: DiscEntry[],
        cap: number,
        sliceMs: number
    ): BuildCandidate[] =>
        searchAgent(
            snapshot,
            agents.get(id)!,
            profiles[id],
            settings,
            available,
            () => {},
            {
                exactLimit: 2000,
                beamWidth: 48,
                candidateLimit: cap,
                deadline: Math.min(deadline, performance.now() + sliceMs)
            }
        ).builds;
    // Reserve most of the budget for joint improvements. References are fixed
    // after this stage so subsequent objectives remain comparable.
    for (const id of ids) {
        if (expired()) {
            break;
        }
        progress({
            agentId: id,
            examined: 0,
            phase: 'Finding roster alternatives'
        });
        const builds = run(
            id,
            pool,
            32,
            Math.max(20, (request.roster!.budgetMs * 0.25) / ids.length)
        );
        const combined = [...builds, ...portfolios[id]];
        portfolios[id] = [
            ...new Map(combined.map(b => [b.keys.join('|'), b])).values()
        ];
        references[id] = Math.max(
            references[id] ?? 0,
            ...portfolios[id].map(b => b.score)
        );
    }
    if (best) {
        onCandidate(result(best));
    }
    if (ids.some(id => !references[id] || portfolios[id].length === 0)) {
        return best
            ? result(best)
            : failure(
                  'No complete roster allocation found within the budget. Some agents have no supported build; check their sets, main stats, locks and available discs.'
              );
    }

    function combine(
        group: number[],
        choices: Record<string, BuildCandidate[]>,
        outside: Plan
    ): void {
        const used = new Set(Object.values(outside).flatMap(b => b.keys));
        let beam: Array<{ plan: Plan; used: Set<string> }> = [
            { plan: outside, used }
        ];
        for (const id of group) {
            if (expired()) {
                return;
            }
            const next: typeof beam = [];
            for (const state of beam) {
                for (const build of choices[id]) {
                    if (expired()) {
                        return;
                    }
                    if (build.keys.some(k => state.used.has(k))) {
                        continue;
                    }
                    next.push({
                        plan: { ...state.plan, [id]: build },
                        used: new Set([...state.used, ...build.keys])
                    });
                }
            }
            next.sort((a, b) => compare(a.plan, b.plan));
            beam = next.slice(0, 96);
        }
        if (beam.length > 0) {
            accept(beam[0].plan);
        }
    }
    combine(
        [...ids].sort(
            (a, b) =>
                group(a) - group(b) ||
                portfolios[a].length - portfolios[b].length ||
                a - b
        ),
        portfolios,
        {}
    );
    if (!best) {
        return failure(
            'The bounded search found no complete roster allocation. This does not prove none exists; narrow the Build group or adjust constraints.'
        );
    }

    // Releasing whole builds allows coordinated trades, including moves that
    // temporarily lower one agent's score but improve the shared objective.
    for (let pass = 0; pass < 4 && !expired(); pass++) {
        const before: Plan = best;
        const ranked = [...ids].sort(
            (a, b) =>
                group(a) - group(b) ||
                before[a].score / references[a] -
                    before[b].score / references[b] ||
                a - b
        );
        for (let i = 0; i < ranked.length && !expired(); i++) {
            for (let j = i + 1; j < ranked.length && !expired(); j++) {
                const group = [ranked[i], ranked[j]];
                if (pass % 2 && ranked.length > 2) {
                    const third = ranked[(j + 1) % ranked.length];
                    if (!group.includes(third)) {
                        group.push(third);
                    }
                }
                const outside: Plan = Object.fromEntries(
                    Object.entries(best).filter(([id]) => !group.includes(+id))
                );
                const reserved = new Set(
                    Object.values(outside).flatMap(b => b.keys)
                );
                const available = pool.filter(e => !reserved.has(e.key));
                const choices: Record<string, BuildCandidate[]> = {};
                for (const id of group) {
                    choices[id] = [best[id], ...run(id, available, 12, 80)];
                }
                progress({
                    agentId: group[0],
                    examined: j,
                    phase: `Improving ${group.length}-agent trades · pass ${pass + 1}`
                });
                combine(group, choices, outside);
            }
        }
        // Try triples even if no pair helped, then finish if a full cycle stalled.
        if (pass % 2 && best === before) {
            break;
        }
    }
    return result(best);
}
