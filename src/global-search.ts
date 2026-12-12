import {
    searchAgent,
    type AgentSearch,
    type Allocation,
    type BuildCandidate,
    type SearchProgress,
    type SearchRequest
} from './agent-search.ts';
import type { DiscEntry } from './data.ts';
import { defaultProfile } from './optimizer.ts';
import {
    specialtyGroup,
    specialtyQuality,
    specialtySummary
} from './specialty-priority.ts';

// Keep bounded candidate portfolios, supplemented with feasible equipped and
// rotated-priority plans so contested high-score builds are not the only choices.
const CANDIDATES = 256;
const ALLOCATION_BEAM = 512;
type Plan = Record<string, BuildCandidate>;
interface PlanQuality {
    objective: number;
    average: number;
    changes: number;
}

export function searchGlobal(
    request: SearchRequest,
    pool: DiscEntry[],
    progress: (p: SearchProgress) => void
): Allocation {
    const { snapshot, settings, mode } = request;
    // Selection order has no priority meaning in either global mode.
    const group = (id: number): number =>
        mode === 'specialty'
            ? specialtyGroup(snapshot.agents.find(a => a.id === id)!.specialty)
            : 0;
    const ids = [...request.order].sort((a, b) => group(a) - group(b) || a - b);
    const output: Allocation = {
        results: [],
        assignments: {},
        complete: false,
        errors: []
    };
    const weights = Object.fromEntries(
        ids.map(id => [
            id,
            mode === 'weighted' ? (request.agentWeights?.[id] ?? 1) : 1
        ])
    );
    if (
        Object.values(weights).some(
            w => !Number.isFinite(w) || w <= 0 || w > 1000
        )
    ) {
        output.errors.push(
            'Agent importance must be greater than zero and at most 1,000.'
        );
        return output;
    }
    const run = (
        id: number,
        available: DiscEntry[],
        candidateLimit = CANDIDATES
    ): AgentSearch => {
        const agent = snapshot.agents.find(a => a.id === id)!;
        return searchAgent(
            snapshot,
            agent,
            settings.profiles[id] ?? defaultProfile(agent),
            settings,
            available,
            progress,
            { exactLimit: 50000, beamWidth: 200, candidateLimit }
        );
    };
    const searches = ids.map(id => {
        progress({
            agentId: id,
            examined: 0,
            phase: 'Finding individual reference and alternatives'
        });
        return run(id, pool);
    });
    const portfolios = searches.map(
        r => new Map(r.builds.map(b => [b.keys.join('|'), b]))
    );
    const add = (id: number, build: BuildCandidate): void => {
        portfolios[ids.indexOf(id)].set(build.keys.join('|'), build);
    };
    const seeds: Plan[] = [];
    const equipped: Plan = {};
    for (const id of ids) {
        const build = run(
            id,
            pool.filter(e => e.wearer?.id === id),
            1
        ).builds[0] as BuildCandidate | undefined;
        if (build) {
            equipped[id] = build;
            add(id, build);
        }
    }
    if (Object.keys(equipped).length === ids.length) {
        seeds.push(equipped);
    }
    for (let offset = 0; offset < ids.length; offset++) {
        const sequence = [...ids.slice(offset), ...ids.slice(0, offset)];
        const used = new Set<string>();
        const plan: Plan = {};
        for (const id of sequence) {
            const build = run(
                id,
                pool.filter(e => !used.has(e.key)),
                1
            ).builds[0] as BuildCandidate | undefined;
            if (!build) {
                break;
            }
            add(id, build);
            plan[id] = build;
            build.keys.forEach(key => {
                used.add(key);
            });
        }
        if (Object.keys(plan).length === ids.length) {
            seeds.push(plan);
        }
    }
    const references: Record<string, number> = {};
    for (const [index, id] of ids.entries()) {
        const builds = [...portfolios[index].values()];
        if (builds.length === 0) {
            output.errors.push(
                `${snapshot.agents.find(a => a.id === id)!.name}: no valid individual build found. Check constraints or narrow the pool.`
            );
        } else {
            references[id] = Math.max(...builds.map(b => b.score));
            if (references[id] <= 0) {
                output.errors.push(
                    `${snapshot.agents.find(a => a.id === id)!.name}: global comparison needs a positive individual reference score. Adjust the stat weights.`
                );
            }
        }
    }
    if (output.errors.length > 0) {
        return output;
    }
    const quality = (plan: Plan): PlanQuality => {
        const assigned = Object.keys(plan);
        const ratios = assigned.map(id => plan[id].score / references[id]);
        const average =
            assigned.reduce(
                (sum, id) =>
                    sum + (weights[id] * plan[id].score) / references[id],
                0
            ) / assigned.reduce((sum, id) => sum + weights[id], 0);
        return {
            objective: mode === 'balanced' ? Math.min(...ratios) : average,
            average,
            changes: assigned.reduce((sum, id) => sum + plan[id].changes, 0)
        };
    };
    const compare = (a: Plan, b: Plan): number => {
        if (mode === 'specialty') {
            const x = specialtyQuality(a, references, snapshot.agents),
                y = specialtyQuality(b, references, snapshot.agents);
            for (let i = 0; i < x.length; i++) {
                if (Math.abs(x[i] - y[i]) > 1e-12) {
                    return y[i] - x[i];
                }
            }
            return (
                quality(a).changes - quality(b).changes ||
                JSON.stringify(a).localeCompare(JSON.stringify(b))
            );
        }
        const x = quality(a),
            y = quality(b);
        const primary = y.objective - x.objective;
        const secondary = y.average - x.average;
        return (
            (Math.abs(primary) > 1e-12 ? primary : 0) ||
            (Math.abs(secondary) > 1e-12 ? secondary : 0) ||
            x.changes - y.changes ||
            JSON.stringify(a).localeCompare(JSON.stringify(b))
        );
    };
    let beam: Array<{ plan: Plan; used: Set<string> }> = [
        { plan: {}, used: new Set() }
    ];
    let exact = searches.every(r => r.candidateComplete);
    for (const [index, id] of ids.entries()) {
        const expanded: typeof beam = [];
        for (const partial of beam) {
            for (const build of portfolios[index].values()) {
                if (build.keys.some(key => partial.used.has(key))) {
                    continue;
                }
                expanded.push({
                    plan: { ...partial.plan, [id]: build },
                    used: new Set([...partial.used, ...build.keys])
                });
            }
        }
        expanded.sort((a, b) => compare(a.plan, b.plan));
        if (expanded.length > ALLOCATION_BEAM) {
            exact = false;
        }
        beam = expanded.slice(0, ALLOCATION_BEAM);
        progress({
            agentId: id,
            examined: expanded.length,
            phase: `Combining allocations: ${index + 1} of ${ids.length} Agents`
        });
    }
    const best = [...beam.map(p => p.plan), ...seeds].sort(compare)[0] as
        | Plan
        | undefined;
    if (!best) {
        output.errors.push(
            exact
                ? 'No joint allocation satisfies all constraints in the supported model.'
                : 'The bounded global search found no joint allocation. This does not prove none exists; try fewer Agents or narrower constraints.'
        );
        return output;
    }
    output.complete = true;
    output.results = ids.map((id, index) => ({
        ...searches[index],
        builds: [best[id]],
        reason: undefined
    }));
    output.global = {
        exact,
        objective:
            mode === 'specialty'
                ? specialtyQuality(best, references, snapshot.agents)[0]
                : quality(best).objective,
        ...(mode === 'specialty'
            ? {
                  specialtyGroups: specialtySummary(
                      best,
                      references,
                      snapshot.agents
                  )
              }
            : {}),
        references,
        retained: Object.fromEntries(
            ids.map(id => [id, best[id].score / references[id]])
        ),
        candidateCounts: Object.fromEntries(
            ids.map((id, index) => [id, portfolios[index].size])
        )
    };
    return output;
}
