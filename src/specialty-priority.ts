import type { Agent } from './types.ts';

export const specialtyGroups = [
    { label: 'Attack · Anomaly · Rupture', specialties: [1, 3, 6] },
    { label: 'Stun · Support', specialties: [2, 4] },
    { label: 'Defense · Armorer', specialties: [5, 7] },
    { label: 'Unknown specialty', specialties: [] }
];
export function specialtyGroup(specialty: number): number {
    const index = specialtyGroups.findIndex(g =>
        g.specialties.includes(specialty)
    );
    return index < 0 ? 3 : index;
}
export interface SpecialtySummary {
    group: number;
    label: string;
    agentIds: number[];
    minimum: number;
    average: number;
}
export function specialtySummary(
    plan: Record<string, { score: number }>,
    references: Record<string, number>,
    agents: Agent[]
): SpecialtySummary[] {
    return specialtyGroups.flatMap((group, index) => {
        const members = agents.filter(
            a => plan[a.id] != null && specialtyGroup(a.specialty) === index
        );
        if (members.length === 0) {
            return [];
        }
        const ratios = members.map(a => plan[a.id].score / references[a.id]);
        return [
            {
                group: index + 1,
                label: group.label,
                agentIds: members.map(a => a.id),
                minimum: Math.min(...ratios),
                average: ratios.reduce((a, b) => a + b, 0) / ratios.length
            }
        ];
    });
}
// Lexicographic priorities: no gain in a lower group compensates for a loss
// in a higher group's minimum/average normalized score. No specialty ordering
// exists within a group. Hard feasibility checks run before this comparison.
export function specialtyQuality(
    plan: Record<string, { score: number }>,
    references: Record<string, number>,
    agents: Agent[]
): number[] {
    return specialtySummary(plan, references, agents).flatMap(g => [
        g.minimum,
        g.average
    ]);
}
