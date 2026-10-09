import assert from 'node:assert/strict';
import test from 'node:test';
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
} from '../src/data.ts';

const disc = {
    id: 34145,
    position: 5,
    name: 'Feathered Fate [5]',
    set_effect: { id: 34100, name: 'Feathered Fate' },
    main_properties: [{ type: 12102, name: 'ATK', value: '30%' }],
};
const agents = [
    { id: 1, name: 'Agent A', discs: [disc] },
    {
        id: 2,
        name: 'Agent B',
        discs: [
            {
                ...disc,
                main_properties: [{ type: 12103, name: 'ATK', value: '316' }],
            },
        ],
    },
];

test('disc browsing sorts by set, ascending slot, descending level without mutating or collapsing copies', () => {
    const entry = (key, set, slot, level) => ({
        key,
        disc: {
            ...disc,
            set_effect: { id: 1, name: set },
            position: slot,
            level,
        },
    });
    const entries = [
        entry('z', 'Zeta', 1, 15),
        entry('low', 'Alpha', 2, 3),
        entry('slot1', 'Alpha', 1, 0),
        entry('copy-b', 'Alpha', 2, 15),
        entry('middle', 'Alpha', 2, 9),
        entry('copy-a', 'Alpha', 2, 15),
    ];
    const before = [...entries];
    assert.deepEqual(
        sortDiscs(entries).map((entry) => entry.key),
        ['slot1', 'copy-a', 'copy-b', 'middle', 'low', 'z'],
    );
    assert.deepEqual(entries, before);
    assert.deepEqual(sortDiscs([]), []);
});
test('identical source IDs remain distinct equipped items', () => {
    const entries = equippedDiscs(agents);
    assert.equal(entries.length, 2);
    assert.equal(new Set(entries.map((e) => e.key)).size, 2);
});

test('local corrections preserve copies and deletions suppress equipped fallback', () => {
    const original = { ...disc, rarity: 'S', level: 15, properties: [] };
    const snapshot = {
        agents: [{ ...agents[0], discs: [original] }],
        discInventory: {
            items: [
                {
                    physicalId: 'a',
                    disc: original,
                    equipped: { agentId: 1, slot: 5 },
                },
                { physicalId: 'b', disc: original, equipped: null },
            ],
        },
        discEdits: {
            version: 1,
            items: [
                {
                    key: 'physical:a',
                    original,
                    replacement: { ...original, level: 12 },
                },
            ],
        },
    };
    let entries = inventoryDiscs(snapshot);
    assert.deepEqual(
        entries.map((entry) => [entry.key, entry.disc.level]),
        [
            ['physical:a', 12],
            ['physical:b', 15],
        ],
    );
    assert.equal(entries[0].wearer.id, 1);
    assert.equal(entries[0].edited, true);
    assert.equal(snapshot.agents[0].discs[0].level, 15);
    snapshot.discEdits.items[0].replacement = null;
    entries = inventoryDiscs(snapshot);
    assert.deepEqual(
        entries.map((entry) => entry.key),
        ['physical:b'],
    );
    assert.deepEqual(
        deletedDiscs(snapshot).map((entry) => entry.key),
        ['physical:a'],
    );
    snapshot.discInventory.items[0].disc = { ...original, level: 9 };
    assert.equal(deletedDiscs(snapshot).length, 0);
    assert.equal(inventoryDiscs(snapshot)[0].disc.level, 9);
    snapshot.discEdits.items = [];
    assert.equal(inventoryDiscs(snapshot).length, 2);
});

test('HoYoLAB-only corrections use agent-slot identity and ignore stat order', () => {
    const original = {
        ...disc,
        level: 0,
        properties: [
            { type: 11103, value: '112' },
            { type: 20103, value: '2.4%' },
        ],
    };
    const snapshot = {
        agents: [{ ...agents[0], discs: [original] }],
        discEdits: {
            items: [
                {
                    key: '1:5',
                    original: {
                        ...original,
                        properties: [...original.properties].reverse(),
                    },
                    replacement: null,
                },
            ],
        },
    };
    assert.equal(inventoryDiscs(snapshot).length, 0);
    assert.equal(deletedDiscs(snapshot).length, 1);
});

test('accepted physical inventory replaces reconciled observations and preserves identical copies', () => {
    const physical = (physicalId, equipped) => ({
        physicalId,
        disc: { ...disc, properties: [] },
        equipped,
    });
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
                        previousSlot: 5,
                    },
                },
            ],
        },
    };
    const entries = inventoryDiscs(snapshot);
    assert.equal(entries.length, 4);
    assert.equal(
        entries.filter((entry) => entry.source === 'android-scan').length,
        3,
    );
    assert.equal(
        entries.some((entry) => entry.key === '1:5'),
        false,
    );
    assert.equal(
        entries.some((entry) => entry.key === '2:5'),
        true,
    );
    assert.equal(
        new Set(entries.map((entry) => entry.key)).size,
        entries.length,
    );
    assert.equal(
        filterDiscs(entries, { ...emptyDiscFilters, wearer: 'unequipped' })
            .length,
        2,
    );
});
test('combined filters distinguish percentage and flat main stats', () => {
    const entries = equippedDiscs(agents);
    assert.deepEqual(
        filterDiscs(entries, {
            ...emptyDiscFilters,
            slot: '5',
            set: '34100',
            main: '12102',
        }).map((e) => e.wearer.id),
        [1],
    );
    assert.equal(
        filterDiscs(entries, { ...emptyDiscFilters, slot: '4', main: '12102' })
            .length,
        0,
    );
    assert.equal(
        filterDiscs(entries, {
            ...emptyDiscFilters,
            query: ' agent b ',
            wearer: '2',
        }).length,
        1,
    );
});
test('upstream descriptions render as text and stat labels retain units', () => {
    assert.equal(clean('<color=#fff>ATK</color>\\n+30%'), 'ATK\n+30%');
    assert.equal(statName({ type: 12102, name: 'ATK', value: '30%' }), 'ATK %');
    assert.equal(statName({ type: 12103, name: 'ATK', value: '316' }), 'ATK');
});

test('recommended stats keep percentage labels separate and map to the correct Agent totals', async () => {
    const { recommendedStatName, recommendedTotal } = await import(
        '../src/data.ts'
    );
    assert.equal(
        recommendedStatName({ type: 12102, name: 'Percent ATK' }),
        'ATK %',
    );
    assert.equal(recommendedStatName({ type: 12103, name: 'ATK' }), 'ATK');
    assert.equal(
        recommendedStatName({ type: 31203, name: 'Anomaly Proficiency' }),
        'AP',
    );
    const agent = {
        recommendations: {
            stats: [
                { type: 12102, systemId: 121 },
                { type: 31203, systemId: 312 },
            ],
        },
    };
    assert.equal(recommendedTotal(agent, 2), true);
    assert.equal(recommendedTotal(agent, 8), true);
    assert.equal(recommendedTotal(agent, 7), false);
    assert.equal(recommendedTotal({}, 2), false);
});

test('inventory version changes when a scan reconciles an equipped slot', () => {
    const original = { ...disc, rarity: 'S', level: 15, properties: [] };
    const snapshot = {
        uid: '1',
        completedAt: 'import',
        agents: [{ ...agents[0], discs: [original] }],
    };
    const version = inventoryVersion(snapshot);
    assert.equal(inventoryVersion(structuredClone(snapshot)), version);
    // Accepting a scan changes neither the import nor the edits.
    const accepted = {
        ...snapshot,
        discInventory: {
            version: 1,
            items: [
                {
                    physicalId: 'a',
                    disc: original,
                    equipped: { agentId: 1, slot: 5 },
                },
            ],
        },
    };
    assert.notEqual(inventoryVersion(accepted), version);
    const edited = {
        ...accepted,
        discEdits: {
            version: 1,
            updatedAt: 'now',
            items: [
                {
                    key: 'physical:a',
                    original,
                    replacement: { ...original, level: 12 },
                },
            ],
        },
    };
    assert.notEqual(inventoryVersion(edited), inventoryVersion(accepted));
});
