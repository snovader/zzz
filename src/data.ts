import type { Agent, Disc, Stat } from './types.ts';

export const statName = (s: Stat) =>
    `${s.name}${s.value.includes('%') && ['HP', 'ATK', 'DEF'].includes(s.name) ? ' %' : ''}`;
export const clean = (text = '') =>
    text.replace(/<[^>]*>/g, '').replace(/\\n/g, '\n');

export const recommendedStatName = (s: { type: number; name: string }) =>
    ({ 11102: 'HP %', 12102: 'ATK %', 13102: 'DEF %', 31203: 'AP' })[s.type] ??
    s.name;

export function recommendedTotal(agent: Agent, type: number): boolean {
    const systems: Record<number, number> = {
        1: 111,
        2: 121,
        3: 131,
        4: 122,
        5: 201,
        6: 211,
        7: 314,
        8: 312,
        9: 231,
        11: 305,
        232: 232,
    };
    return (
        agent.recommendations?.stats.some(
            (s) => s.systemId === systems[type],
        ) ?? false
    );
}
export interface DiscEntry {
    key: string;
    disc: Disc;
    wearer: Agent;
}
export interface DiscFilters {
    query: string;
    set: string;
    slot: string;
    main: string;
    wearer: string;
}
export const emptyDiscFilters: DiscFilters = {
    query: '',
    set: '',
    slot: '',
    main: '',
    wearer: '',
};
export function equippedDiscs(agents: Agent[]): DiscEntry[] {
    // IDs returned by HoYoLAB are item types. Agent + slot identifies an
    // observation in the currently displayed snapshot without collapsing copies.
    return agents.flatMap((wearer) =>
        wearer.discs.map((disc) => ({
            key: `${wearer.id}:${disc.position}`,
            disc,
            wearer,
        })),
    );
}
export function filterDiscs(
    entries: DiscEntry[],
    filters: DiscFilters,
): DiscEntry[] {
    const query = filters.query.trim().toLowerCase();
    return entries.filter(
        ({ disc, wearer }) =>
            (!query ||
                `${disc.name} ${disc.set_effect.name} ${wearer.name}`
                    .toLowerCase()
                    .includes(query)) &&
            (!filters.set || disc.set_effect.id === Number(filters.set)) &&
            (!filters.slot || disc.position === Number(filters.slot)) &&
            (!filters.main ||
                disc.main_properties.some(
                    (s) => s.type === Number(filters.main),
                )) &&
            (!filters.wearer || wearer.id === Number(filters.wearer)),
    );
}
