import assert from 'node:assert/strict';
import test from 'node:test';
import {
    clean,
    emptyDiscFilters,
    equippedDiscs,
    filterDiscs,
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
test('identical source IDs remain distinct equipped items', () => {
    const entries = equippedDiscs(agents);
    assert.equal(entries.length, 2);
    assert.equal(new Set(entries.map((e) => e.key)).size, 2);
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
