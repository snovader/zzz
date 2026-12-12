import assert from 'node:assert/strict';
import test from 'node:test';
import {
    defaultProfile,
    emptySettings,
    epoch,
    equippedKeys,
    evaluate,
    loadout
} from '../src/optimizer.ts';
import { allocate } from '../src/search.ts';
import { specialtyGroup, specialtyQuality } from '../src/specialty-priority.ts';

function fixture(specialties) {
    const agents = specialties.map((specialty, i) => ({
        id: i + 1,
        name: `Agent ${i + 1}`,
        specialty,
        properties: [{ type: 2, value: '1000', final: '2000' }],
        discs: Array.from({ length: 6 }, (_, slot) => ({
            id: slot,
            position: slot + 1,
            level: 15,
            rarity: 'S',
            main_properties: [{ type: 12103, name: 'ATK', value: '0' }],
            properties: [
                {
                    type: 12103,
                    name: 'ATK',
                    value: String(slot === 0 ? i * 50 : 0)
                }
            ],
            set_effect: {
                id: 10,
                name: 'Set',
                two_piece_description: 'ATK +10%'
            }
        }))
    }));
    const snapshot = { uid: 'tiers', completedAt: 'test', agents };
    const settings = {
        ...emptySettings(),
        discSnapshot: epoch(snapshot),
        lockedDiscs: agents.flatMap(a => equippedKeys(a).slice(1)),
        profiles: Object.fromEntries(
            agents.map(a => [
                a.id,
                {
                    ...defaultProfile(a),
                    rules: {
                        2: { weight: 1, minimum: null, cap: null, afterCap: 0 }
                    }
                }
            ])
        )
    };
    return {
        snapshot,
        settings,
        order: agents.map(a => a.id),
        mode: 'specialty',
        allowDonors: false
    };
}
test('specialties map to three equal-priority groups; unknowns follow known specialties', () => {
    assert.deepEqual(
        [1, 3, 6, 2, 4, 5, 7, 999].map(specialtyGroup),
        [0, 0, 0, 1, 1, 2, 2, 3]
    );
});
test('both allocators prioritize all damage specialties, then Stun/Support, then Defense/Armorer', () => {
    for (const specialties of [
        [1, 2, 5],
        [3, 4, 7],
        [6, 2, 7]
    ]) {
        for (const roster of [undefined, { budgetMs: 1000 }]) {
            const request = { ...fixture(specialties), roster };
            const result = allocate(request);
            assert.equal(result.complete, true);
            // Best disc goes to group 1.
            assert.equal(result.assignments[1][0], '3:1');
            // Next best to group 2.
            assert.equal(result.assignments[2][0], '2:1');
            assert.equal(result.assignments[3][0], '1:1');
            assert.deepEqual(
                result.global.specialtyGroups.map(g => g.group),
                [1, 2, 3]
            );
            assert.equal(
                new Set(Object.values(result.assignments).flat()).size,
                18
            );
            for (const a of request.snapshot.agents) {
                assert.equal(
                    evaluate(
                        a,
                        loadout(a, result.assignments[a.id], request.snapshot),
                        request.settings.profiles[a.id]
                    ).valid,
                    true
                );
            }
            const reversed = allocate({ ...request, order: [3, 2, 1] });
            assert.deepEqual(reversed.assignments, result.assignments);
        }
    }
});
test('Stun and Support remain balanced equally regardless of which specialty owns a disc', () => {
    for (const roster of [undefined, { budgetMs: 1000 }]) {
        const a = allocate({ ...fixture([2, 4, 5]), roster }),
            b = allocate({ ...fixture([4, 2, 5]), roster });
        assert.equal(a.complete, true);
        assert.deepEqual(a.assignments, b.assignments);
        assert.equal(a.assignments[3][0], '1:1');
        assert.deepEqual(
            a.global.specialtyGroups.map(g => g.group),
            [2, 3]
        );
    }
});
test('higher priority never bypasses lower-group minimum stats or locks', () => {
    for (const roster of [undefined, { budgetMs: 1000 }]) {
        const request = { ...fixture([1, 2, 5]), roster };
        request.settings.profiles[3].rules[2].minimum = 2000;
        const result = allocate(request);
        assert.equal(result.complete, true);
        assert.equal(result.assignments[3][0], '3:1');
        assert.equal(result.assignments[1][0], '2:1');
        request.settings.lockedAgents = [2, 3];
        assert.deepEqual(
            allocate(request).assignments[1],
            equippedKeys(request.snapshot.agents[0])
        );
    }
});
test('caps release excess value to the next group', () => {
    for (const roster of [undefined, { budgetMs: 1000 }]) {
        const request = { ...fixture([1, 2, 5]), roster };
        request.settings.profiles[1].rules[2].cap = 2050;
        const result = allocate(request);
        assert.equal(result.complete, true);
        assert.equal(result.assignments[1][0], '2:1');
        assert.equal(result.assignments[2][0], '3:1');
    }
});
test('within-group fairness compares normalized minimum then average, not raw totals', () => {
    const agents = [
        { id: 1, specialty: 1 },
        { id: 2, specialty: 3 },
        { id: 3, specialty: 6 },
        { id: 4, specialty: 4 }
    ];
    const references = { 1: 100, 2: 1000, 3: 10, 4: 100 };
    assert.deepEqual(
        specialtyQuality(
            {
                1: { score: 80 },
                2: { score: 900 },
                3: { score: 10 },
                4: { score: 100 }
            },
            references,
            agents
        ),
        [0.8, 0.9, 1, 1]
    );
});
