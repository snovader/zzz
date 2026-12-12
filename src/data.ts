import type { Agent, Disc, DiscEdit, Snapshot, Stat } from './types.ts';

export const statName = (s: Stat): string =>
    `${s.name}${s.value.includes('%') && ['HP', 'ATK', 'DEF'].includes(s.name) ? ' %' : ''}`;
export const clean = (text = ''): string =>
    text.replaceAll(/<[^>]*>/g, '').replaceAll('\\n', '\n');
// Compare the guide's set names exactly apart from typography, not by substring
// or fuzzy matching. Imported item-type IDs are not the guide's set identifiers.
// Typographic apostrophes: left/right quotes, modifier letter and fullwidth.
export const setNameKey = (name: string): string =>
    name
        .normalize('NFKC')
        .trim()
        .toLowerCase()
        .replaceAll(/[\u2018\u2019\u02BC\uFF07]/g, "'")
        .replaceAll(/\s+/g, ' ');

export const recommendedStatName = (s: {
    type: number;
    name: string;
}): string =>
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
        232: 232
    };
    return (
        agent.recommendations?.stats.some(s => s.systemId === systems[type]) ??
        false
    );
}
export interface DiscEntry {
    key: string;
    disc: Disc;
    wearer: Agent | null;
    source: 'hoyolab-equipped' | 'android-scan';
    edited?: boolean;
}
export interface DiscFilters {
    query: string;
    set: string;
    slot: string;
    main: string;
    wearer: string;
    recommendation: string;
}
export const emptyDiscFilters: DiscFilters = {
    query: '',
    set: '',
    slot: '',
    main: '',
    wearer: '',
    recommendation: ''
};
export function equippedDiscs(agents: Agent[]): DiscEntry[] {
    // IDs returned by HoYoLAB are item types. Agent + slot identifies an
    // observation in the currently displayed snapshot without collapsing copies.
    return agents.flatMap(wearer =>
        wearer.discs.map(disc => ({
            key: `${wearer.id}:${disc.position}`,
            disc,
            wearer,
            source: 'hoyolab-equipped' as const
        }))
    );
}
// Allocatable observations by identity; `withheld` adds scanned discs held for
// review, as `original_discs` in scripts/disc_edits.py does.
export function originalInventoryDiscs(
    snapshot: Snapshot,
    withheld = false
): DiscEntry[] {
    const scanned =
        snapshot.discInventory?.items
            .filter(item => withheld || !item.needsReview)
            .map(item => ({
                key: `physical:${item.physicalId}`,
                disc: item.disc,
                wearer: item.equipped
                    ? (snapshot.agents.find(
                          agent => agent.id === item.equipped?.agentId
                      ) ?? null)
                    : null,
                source: 'android-scan' as const
            })) ?? [];
    const matched = new Set(
        snapshot.discInventory?.items.flatMap(item =>
            item.equipped
                ? [`${item.equipped.agentId}:${item.equipped.slot}`]
                : []
        ) ?? []
    );
    return [
        ...scanned,
        ...equippedDiscs(snapshot.agents).filter(
            entry => !matched.has(entry.key)
        )
    ];
}
// Observable stats and set only: scanned copies omit HoYoLAB's recommendation
// metadata, so whole-object comparisons would treat identical discs as changed.
// `disc_fingerprint` in scripts/storage.py must use the same fields; the
// contract tests check both against tests/fixtures/contract/.
export function discFingerprint(disc: Disc): string {
    const stats = (values: Stat[]): Array<Array<number | string>> =>
        values
            .map(({ type, value }) => [type, value])
            .sort((a, b) => Number(a[0]) - Number(b[0]));
    return JSON.stringify([
        disc.set_effect.name,
        disc.position,
        disc.rarity,
        disc.level,
        stats(disc.main_properties),
        stats(disc.properties ?? [])
    ]);
}
// A disc withheld for review keeps its correction until its own stats change,
// so the correction applies again once the disc is reconciled. Matches
// `active_edits` in scripts/disc_edits.py, which decides which edits are saved;
// inventoryDiscs and deletedDiscs only look up allocatable keys.
export function activeDiscEdits(snapshot: Snapshot): Map<string, DiscEdit> {
    const originals = new Map(
        originalInventoryDiscs(snapshot, true).map(entry => [
            entry.key,
            entry.disc
        ])
    );
    return new Map(
        (snapshot.discEdits?.items ?? [])
            .filter(edit => {
                const original = originals.get(edit.key);
                return (
                    original &&
                    discFingerprint(original) === discFingerprint(edit.original)
                );
            })
            .map(edit => [edit.key, edit])
    );
}
export function inventoryDiscs(snapshot: Snapshot): DiscEntry[] {
    const edits = activeDiscEdits(snapshot);
    return originalInventoryDiscs(snapshot).flatMap(entry => {
        const edit = edits.get(entry.key);
        if (!edit) {
            return [entry];
        }
        return edit.replacement
            ? [{ ...entry, disc: edit.replacement, edited: true }]
            : [];
    });
}
// Changes whenever an allocatable identity, its wearer or its stats change, such
// as an accepted Android scan replacing `agentId:slot` with `physical:` keys.
// State holding inventory keys is keyed by this so it never outlives them.
export function inventoryVersion(snapshot: Snapshot): string {
    const text = inventoryDiscs(snapshot)
        .map(
            entry =>
                `${entry.key}@${entry.wearer?.id ?? ''}=${discFingerprint(entry.disc)}`
        )
        .join('\n');
    // FNV-1a
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    }
    return `${snapshot.uid}:${snapshot.completedAt}:${(hash >>> 0).toString(36)}`;
}
export function deletedDiscs(snapshot: Snapshot): DiscEntry[] {
    const edits = activeDiscEdits(snapshot);
    return originalInventoryDiscs(snapshot).filter(
        entry => edits.get(entry.key)?.replacement === null
    );
}
export function filterDiscs(
    entries: DiscEntry[],
    filters: DiscFilters,
    recommendedKeys = new Set<string>()
): DiscEntry[] {
    const query = filters.query.trim().toLowerCase();
    return entries.filter(
        ({ key, disc, wearer }) =>
            (!filters.recommendation ||
                (wearer === null &&
                    (filters.recommendation === 'with'
                        ? recommendedKeys.has(key)
                        : !recommendedKeys.has(key)))) &&
            (!query ||
                `${disc.name} ${disc.set_effect.name} ${wearer?.name ?? 'unequipped'}`
                    .toLowerCase()
                    .includes(query)) &&
            (!filters.set || disc.set_effect.id === Number(filters.set)) &&
            (!filters.slot || disc.position === Number(filters.slot)) &&
            (!filters.main ||
                disc.main_properties.some(
                    s => s.type === Number(filters.main)
                )) &&
            (!filters.wearer ||
                (filters.wearer === 'unequipped'
                    ? wearer === null
                    : wearer?.id === Number(filters.wearer)))
    );
}

export function sortDiscs(entries: DiscEntry[]): DiscEntry[] {
    return [...entries].sort(
        (a, b) =>
            a.disc.set_effect.name.localeCompare(b.disc.set_effect.name) ||
            a.disc.position - b.disc.position ||
            b.disc.level - a.disc.level ||
            a.key.localeCompare(b.key)
    );
}
