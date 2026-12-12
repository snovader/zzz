import { expect, test } from 'hypotes';
import {
    clean,
    deletedDiscs,
    emptyDiscFilters,
    equippedDiscs,
    filterDiscs,
    inventoryDiscs,
    inventoryVersion,
    sortDiscs,
    statName,
    type DiscEntry
} from '../src/data.ts';
import type { Agent, Disc, DiscInventory, PhysicalDisc, Snapshot } from '../src/types.ts';

// The fixtures hold only the fields that the inventory reads
type DiscEdits = NonNullable<Snapshot['discEdits']>;
const disc = {
    id: 34145,
    position: 5,
    name: 'Feathered Fate [5]',
    set_effect: { id: 34100, name: 'Feathered Fate' },
    main_properties: [{ type: 12102, name: 'ATK', value: '30%' }]
} as Disc;
const agents = [
    { id: 1, name: 'Agent A', discs: [disc] },
    {
        id: 2,
        name: 'Agent B',
        discs: [
            {
                ...disc,
                main_properties: [{ type: 12103, name: 'ATK', value: '316' }]
            }
        ]
    }
] as Agent[];

test('disc browsing sorts by set, ascending slot, descending level without mutating or collapsing copies', () => {
    const entry = (key: string, set: string, slot: number, level: number): DiscEntry =>
        ({
            key,
            disc: {
                ...disc,
                set_effect: { id: 1, name: set },
                position: slot,
                level
            }
        }) as DiscEntry;
    const entries = [
        entry('z', 'Zeta', 1, 15),
        entry('low', 'Alpha', 2, 3),
        entry('slot1', 'Alpha', 1, 0),
        entry('copy-b', 'Alpha', 2, 15),
        entry('middle', 'Alpha', 2, 9),
        entry('copy-a', 'Alpha', 2, 15)
    ];
    const before = [...entries];
    expect(sortDiscs(entries).map(entry => entry.key)).toStrictEqual([
        'slot1',
        'copy-a',
        'copy-b',
        'middle',
        'low',
        'z'
    ]);
    expect(entries).toStrictEqual(before);
    expect(sortDiscs([])).toStrictEqual([]);
});
test('identical source IDs remain distinct equipped items', () => {
    const entries = equippedDiscs(agents);
    expect(entries).toHaveLength(2);
    expect(new Set(entries.map(e => e.key)).size).toBe(2);
});

test('local corrections preserve copies and deletions suppress equipped fallback', () => {
    const original: Disc = { ...disc, rarity: 'S', level: 15, properties: [] };
    const discInventory = {
        items: [
            {
                physicalId: 'a',
                disc: original,
                equipped: { agentId: 1, slot: 5 }
            },
            { physicalId: 'b', disc: original, equipped: null }
        ]
    } as DiscInventory;
    const discEdits = {
        version: 1,
        items: [
            {
                key: 'physical:a',
                original,
                replacement: { ...original, level: 12 }
            }
        ]
    } as DiscEdits;
    const snapshot = {
        agents: [{ ...agents[0], discs: [original] }],
        discInventory,
        discEdits
    } as Snapshot;
    let entries = inventoryDiscs(snapshot);
    expect(entries.map(entry => [entry.key, entry.disc.level])).toStrictEqual([
        ['physical:a', 12],
        ['physical:b', 15]
    ]);
    expect(entries[0].wearer?.id).toBe(1);
    expect(entries[0].edited).toBe(true);
    expect(snapshot.agents[0].discs[0].level).toBe(15);
    discEdits.items[0].replacement = null;
    entries = inventoryDiscs(snapshot);
    expect(entries.map(entry => entry.key)).toStrictEqual(['physical:b']);
    expect(deletedDiscs(snapshot).map(entry => entry.key)).toStrictEqual(['physical:a']);
    discInventory.items[0].disc = { ...original, level: 9 };
    expect(deletedDiscs(snapshot)).toHaveLength(0);
    expect(inventoryDiscs(snapshot)[0].disc.level).toBe(9);
    discEdits.items = [];
    expect(inventoryDiscs(snapshot)).toHaveLength(2);
});

test('HoYoLAB-only corrections use agent-slot identity and ignore stat order', () => {
    const original = {
        ...disc,
        level: 0,
        properties: [
            { type: 11103, value: '112' },
            { type: 20103, value: '2.4%' }
        ]
    } as Disc;
    const snapshot = {
        agents: [{ ...agents[0], discs: [original] }],
        discEdits: {
            items: [
                {
                    key: '1:5',
                    original: {
                        ...original,
                        properties: [...original.properties].reverse()
                    },
                    replacement: null
                }
            ]
        }
    } as Snapshot;
    expect(inventoryDiscs(snapshot)).toHaveLength(0);
    expect(deletedDiscs(snapshot)).toHaveLength(1);
});

test('accepted physical inventory replaces reconciled observations and preserves identical copies', () => {
    const physical = (
        physicalId: string,
        equipped: { agentId: number; slot: number } | null
    ): PhysicalDisc =>
        ({
            physicalId,
            disc: { ...disc, properties: [] },
            equipped
        }) as unknown as PhysicalDisc;
    const snapshot = {
        agents,
        discInventory: {
            items: [
                physical('a', { agentId: 1, slot: 5 }),
                physical('b', null),
                physical('c', null),
                {
                    ...physical('pending', null),
                    needsReview: {
                        reason: 'equipped-observation-changed',
                        previousAgentId: 1,
                        previousSlot: 5
                    }
                }
            ]
        }
    } as Snapshot;
    const entries = inventoryDiscs(snapshot);
    expect(entries).toHaveLength(4);
    expect(entries.filter(entry => entry.source === 'android-scan')).toHaveLength(3);
    expect(entries.some(entry => entry.key === '1:5')).toBe(false);
    expect(entries.some(entry => entry.key === '2:5')).toBe(true);
    expect(new Set(entries.map(entry => entry.key)).size).toBe(entries.length);
    expect(filterDiscs(entries, { ...emptyDiscFilters, wearer: 'unequipped' })).toHaveLength(2);
});
test('combined filters distinguish percentage and flat main stats', () => {
    const entries = equippedDiscs(agents);
    expect(
        filterDiscs(entries, {
            ...emptyDiscFilters,
            slot: '5',
            set: '34100',
            main: '12102'
        }).map(e => e.wearer?.id)
    ).toStrictEqual([1]);
    expect(filterDiscs(entries, { ...emptyDiscFilters, slot: '4', main: '12102' })).toHaveLength(0);
    expect(
        filterDiscs(entries, {
            ...emptyDiscFilters,
            query: ' agent b ',
            wearer: '2'
        })
    ).toHaveLength(1);
});
test('upstream descriptions render as text and stat labels retain units', () => {
    expect(clean('<color=#fff>ATK</color>\\n+30%')).toBe('ATK\n+30%');
    expect(statName({ type: 12102, name: 'ATK', value: '30%' })).toBe('ATK %');
    expect(statName({ type: 12103, name: 'ATK', value: '316' })).toBe('ATK');
});

test('recommended stats keep percentage labels separate and map to the correct Agent totals', async () => {
    const { recommendedStatName, recommendedTotal } = await import('../src/data.ts');
    expect(recommendedStatName({ type: 12102, name: 'Percent ATK' })).toBe('ATK %');
    expect(recommendedStatName({ type: 12103, name: 'ATK' })).toBe('ATK');
    expect(recommendedStatName({ type: 31203, name: 'Anomaly Proficiency' })).toBe('AP');
    const agent = {
        recommendations: {
            stats: [
                { type: 12102, systemId: 121 },
                { type: 31203, systemId: 312 }
            ]
        }
    } as Agent;
    expect(recommendedTotal(agent, 2)).toBe(true);
    expect(recommendedTotal(agent, 8)).toBe(true);
    expect(recommendedTotal(agent, 7)).toBe(false);
    expect(recommendedTotal({} as Agent, 2)).toBe(false);
});

test('inventory version changes when a scan reconciles an equipped slot', () => {
    const original: Disc = { ...disc, rarity: 'S', level: 15, properties: [] };
    const snapshot = {
        uid: '1',
        completedAt: 'import',
        agents: [{ ...agents[0], discs: [original] }]
    } as Snapshot;
    const version = inventoryVersion(snapshot);
    expect(inventoryVersion(structuredClone(snapshot))).toBe(version);
    // Accepting a scan changes neither the import nor the edits.
    const accepted: Snapshot = {
        ...snapshot,
        discInventory: {
            version: 1,
            items: [
                {
                    physicalId: 'a',
                    disc: original,
                    equipped: { agentId: 1, slot: 5 }
                }
            ]
        } as DiscInventory
    };
    expect(inventoryVersion(accepted)).not.toBe(version);
    const edited: Snapshot = {
        ...accepted,
        discEdits: {
            version: 1,
            updatedAt: 'now',
            items: [
                {
                    key: 'physical:a',
                    original,
                    replacement: { ...original, level: 12 }
                }
            ]
        }
    };
    expect(inventoryVersion(edited)).not.toBe(inventoryVersion(accepted));
});
