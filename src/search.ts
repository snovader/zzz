import {
    searchAgent,
    type Allocation,
    type SearchProgress,
    type SearchRequest
} from './agent-search.ts';
import { inventoryDiscs } from './data.ts';
import { searchGlobal } from './global-search.ts';
import { defaultProfile, equippedKeys } from './optimizer.ts';
import { searchRoster } from './roster-search.ts';

// One Agent's search, and the types that the allocations share with it, live
// in a module of their own, which the global and roster searches import too.
export {
    searchAgent,
    type AgentSearch,
    type Allocation,
    type BuildCandidate,
    type SearchProgress,
    type SearchRequest
} from './agent-search.ts';

export function allocate(
    request: SearchRequest,
    progress: (p: SearchProgress) => void = () => {},
    onCandidate: (result: Allocation) => void = () => {}
): Allocation {
    const { snapshot, settings, order, allowDonors, mode } = request;
    const output: Allocation = {
        results: [],
        complete: false,
        assignments: {},
        errors: []
    };
    if (
        order.length === 0 ||
        order.length > (request.roster ? snapshot.agents.length : 8) ||
        new Set(order).size !== order.length ||
        order.some(id => !snapshot.agents.some(a => a.id === id)) ||
        (mode === 'single' && order.length !== 1)
    ) {
        output.errors.push(
            request.roster
                ? 'Choose distinct owned Agents for roster optimization.'
                : 'Choose one to eight distinct owned Agents (one for single-Agent search).'
        );
        return output;
    }
    const selected = order.map(id => snapshot.agents.find(a => a.id === id)!);
    for (const agent of selected) {
        const profile = settings.profiles[agent.id] ?? defaultProfile(agent);
        if (!Object.values(profile.rules).some(r => r.weight > 0)) {
            output.errors.push(
                `${agent.name}: set at least one positive stat weight in Optimize › Advanced.`
            );
        }
    }
    if (output.errors.length > 0) {
        return output;
    }
    const globalMode =
        mode === 'balanced' || mode === 'weighted' || mode === 'specialty';
    const pool = inventoryDiscs(snapshot).filter(
        e => allowDonors || e.wearer === null || order.includes(e.wearer.id)
    );
    if (request.roster) {
        if (
            !['balanced', 'weighted', 'specialty'].includes(mode) ||
            !Number.isFinite(request.roster.budgetMs) ||
            request.roster.budgetMs < 100 ||
            request.roster.budgetMs > 60000
        ) {
            output.errors.push(
                'Roster search requires a global strategy and a time budget between 100 ms and 60 seconds.'
            );
            return output;
        }
        return searchRoster(request, pool, progress, onCandidate);
    }
    const used = new Set<string>();
    if (globalMode) {
        Object.assign(output, searchGlobal(request, pool, progress));
    } else {
        for (const agent of selected) {
            progress({
                agentId: agent.id,
                examined: 0,
                phase: 'Starting search'
            });
            const profile =
                settings.profiles[agent.id] ?? defaultProfile(agent);
            const result = searchAgent(
                snapshot,
                agent,
                profile,
                settings,
                pool.filter(e => !used.has(e.key)),
                progress
            );
            output.results.push(result);
            if (result.builds.length === 0) {
                output.errors.push(`${agent.name}: ${result.reason}`);
                break;
            }
            for (const key of result.builds[0].keys) {
                used.add(key);
            }
        }
    }
    output.complete =
        output.results.length === order.length &&
        output.results.every(r => r.builds.length > 0);
    // Failed greedy prefixes are not allocation plans.
    if (!output.complete) {
        return output;
    }
    for (const result of output.results) {
        for (const key of result.builds[0].keys) {
            used.add(key);
        }
    }
    // Non-selected Agents keep only discs not reassigned by this proposal.
    for (const agent of snapshot.agents) {
        output.assignments[agent.id] = equippedKeys(agent, snapshot).map(key =>
            used.has(key) ? '' : key
        );
    }
    for (const result of output.results) {
        output.assignments[result.agentId] = result.builds[0].keys;
    }
    const assigned = Object.values(output.assignments).flat().filter(Boolean);
    if (new Set(assigned).size !== assigned.length) {
        throw new Error('Allocation violated unique ownership.');
    }
    return output;
}
