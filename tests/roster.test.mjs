import assert from 'node:assert/strict';
import test from 'node:test';
import { equippedDiscs, inventoryDiscs } from '../src/data.ts';
import {
    canUse,
    defaultProfile,
    emptySettings,
    epoch,
    equippedKeys,
    evaluate,
    loadout
} from '../src/optimizer.ts';
import { allocate, searchAgent } from '../src/search.ts';

function fixture(count = 2) {
    const agents = Array.from({ length: count }, (_, i) => ({
        id: i + 1,
        name: `Agent ${i + 1}`,
        properties: [
            { type: 2, value: '1000', final: '2000' },
            { type: 5, final: '50%' }
        ],
        discs: Array.from({ length: 6 }, (_, j) => ({
            id: j,
            position: j + 1,
            level: 15,
            rarity: 'S',
            main_properties: [{ type: 12103, name: 'ATK', value: '0' }],
            properties: j
                ? []
                : [
                      {
                          type: i % 2 ? 20103 : 12103,
                          name: 'Stat',
                          value: i % 2 ? '10%' : '100'
                      }
                  ],
            set_effect: {
                id: 10,
                name: 'Test',
                two_piece_description: 'ATK +10%'
            }
        }))
    }));
    const snapshot = { uid: 'roster', completedAt: 'test', agents };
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
                        [a.id % 2 ? 5 : 2]: {
                            weight: 1,
                            minimum: null,
                            cap: null,
                            afterCap: 0
                        }
                    }
                }
            ])
        )
    };
    return {
        snapshot,
        settings,
        order: agents.map(a => a.id),
        mode: 'balanced',
        allowDonors: false,
        roster: { budgetMs: 1000 }
    };
}
function validate(request, result) {
    assert.equal(result.complete, true);
    const all = Object.values(result.assignments).flat().filter(Boolean);
    assert.equal(new Set(all).size, all.length);
    const pool = equippedDiscs(request.snapshot.agents);
    for (const id of request.order) {
        const a = request.snapshot.agents.find(a => a.id === id);
        assert.equal(
            evaluate(
                a,
                loadout(a, result.assignments[id], request.snapshot),
                request.settings.profiles[id]
            ).valid,
            true
        );
        for (const key of result.assignments[id]) {
            assert.equal(
                canUse(
                    pool.find(e => e.key === key),
                    a,
                    request.settings,
                    request.snapshot
                ),
                true
            );
        }
    }
}
test('roster search streams a valid baseline and improves through a coordinated trade', () => {
    const request = fixture();
    const before = structuredClone(request);
    const updates = [];
    const r = allocate(
        request,
        () => {},
        p => {
            validate(request, p);
            updates.push(p);
        }
    );
    validate(request, r);
    assert.ok(updates.length >= 2);
    assert.deepEqual(
        updates[0].assignments[1],
        equippedKeys(request.snapshot.agents[0])
    );
    assert.equal(r.assignments[1][0], '2:1');
    assert.equal(r.assignments[2][0], '1:1');
    assert.equal(r.global.exact, false);
    assert.deepEqual(request, before);
});
test('more than eight agents are allowed only in the bounded roster mode', () => {
    const request = fixture(41);
    request.roster.budgetMs = 200;
    const updates = [];
    const r = allocate(
        request,
        () => {},
        p => {
            updates.push(p);
        }
    );
    validate(request, r);
    assert.ok(updates.length);
    assert.equal(allocate({ ...request, roster: undefined }).complete, false);
});
test('protected donors and current disc locks stay fixed', () => {
    const request = fixture(3);
    request.order = [1, 2];
    request.allowDonors = true;
    request.settings.lockedAgents = [3];
    const r = allocate(request);
    validate(request, r);
    assert.deepEqual(
        r.assignments[3],
        equippedKeys(request.snapshot.agents[2])
    );
    for (const a of request.snapshot.agents) {
        assert.deepEqual(
            r.assignments[a.id].slice(1),
            equippedKeys(a).slice(1)
        );
    }
});
test('bench donations clear donor slots and respect caps and a required 4+2 combination', () => {
    const request = fixture(3);
    request.order = [1, 2];
    request.allowDonors = true;
    request.snapshot.agents[2].discs[0].properties[0].value = '300';
    for (const a of request.snapshot.agents) {
        a.discs[4].set_effect = {
            id: 20,
            name: 'Second',
            two_piece_description: 'ATK +10%'
        };
        a.discs[5].set_effect = a.discs[4].set_effect;
        request.settings.profiles[a.id].twoSet = '20';
    }
    request.settings.profiles[1].rules[5].cap = 50;
    const r = allocate(request);
    validate(request, r);
    assert.equal(r.assignments[2][0], '3:1');
    assert.equal(r.assignments[3][0], '');
    assert.equal(r.results.find(a => a.agentId === 1).builds[0].score, 50);
});
test('insufficient slots fail before search and never emit a partial proposal', () => {
    const request = fixture();
    request.snapshot.agents[1].discs.pop();
    let updates = 0;
    const r = allocate(
        request,
        () => {},
        () => {
            updates++;
        }
    );
    assert.equal(r.complete, false);
    assert.deepEqual(r.assignments, {});
    assert.equal(updates, 0);
    assert.match(r.errors[0], /Slot 6 has only 1/);
});
test('incompatible hard requirements cannot leak an equipped baseline', () => {
    const request = fixture();
    request.settings.profiles[1].twoSet = '999';
    let updates = 0;
    const r = allocate(
        request,
        () => {},
        () => {
            updates++;
        }
    );
    assert.equal(r.complete, false);
    assert.equal(updates, 0);
    assert.deepEqual(r.assignments, {});
});
test('deadline truncation preserves a valid baseline without claiming exhaustive search', () => {
    const r = fixture();
    const a = r.snapshot.agents[0];
    const search = searchAgent(
        r.snapshot,
        a,
        r.settings.profiles[a.id],
        r.settings,
        equippedDiscs(r.snapshot.agents),
        () => {},
        { exactLimit: 50000, beamWidth: 48, deadline: performance.now() - 1 }
    );
    assert.equal(search.exact, false);
    assert.equal(search.candidateComplete, false);
    assert.deepEqual(search.builds[0].keys, equippedKeys(a));
});
test('invalid roster budgets and weighted importance are rejected', () => {
    const r = fixture();
    for (const budgetMs of [Number.NaN, 0, Infinity, 60001]) {
        assert.equal(allocate({ ...r, roster: { budgetMs } }).complete, false);
    }
    assert.equal(
        allocate({ ...r, mode: 'weighted', agentWeights: { 1: 0 } }).complete,
        false
    );
});

// Every exported plan must match the current inventory: six present discs per
// Build agent, used once, with scores computed from the discs actually assigned.
function current(request, result) {
    assert.equal(result.complete, true);
    const all = Object.values(result.assignments).flat().filter(Boolean);
    assert.equal(new Set(all).size, all.length);
    const keys = new Set(inventoryDiscs(request.snapshot).map(e => e.key));
    for (const r of result.results) {
        const a = request.snapshot.agents.find(a => a.id === r.agentId);
        const assigned = result.assignments[a.id];
        assert.ok(
            assigned.every(key => keys.has(key)),
            assigned.join()
        );
        assert.equal(
            r.builds[0].score,
            evaluate(
                a,
                loadout(a, assigned, request.snapshot),
                request.settings.profiles[a.id]
            ).score
        );
    }
}
test('deleted equipped discs are not part of the roster baseline', () => {
    const request = fixture();
    request.settings.lockedDiscs = [];
    const [a] = request.snapshot.agents;
    request.snapshot.discInventory = {
        version: 1,
        items: [2, 3].map(slot => ({
            physicalId: `spare-${slot}`,
            disc: { ...structuredClone(a.discs[slot - 1]), id: 90 + slot },
            equipped: null
        }))
    };
    request.snapshot.discEdits = {
        version: 1,
        updatedAt: 'now',
        items: [2, 3].map(slot => ({
            key: `1:${slot}`,
            original: a.discs[slot - 1],
            replacement: null
        }))
    };
    const updates = [];
    const r = allocate(
        request,
        () => {},
        p => {
            current(request, p);
            updates.push(p);
        }
    );
    current(request, r);
    assert.ok(updates.length);
    assert.deepEqual(r.assignments[1].slice(1, 3), [
        'physical:spare-2',
        'physical:spare-3'
    ]);
});
test('edited equipped discs are scored as edited in the roster baseline', () => {
    const request = fixture();
    const [a] = request.snapshot.agents;
    request.snapshot.discEdits = {
        version: 1,
        updatedAt: 'now',
        items: [
            {
                key: '1:1',
                original: a.discs[0],
                replacement: {
                    ...a.discs[0],
                    properties: [{ type: 20103, name: 'Stat', value: '5%' }]
                }
            }
        ]
    };
    const updates = [];
    const r = allocate(
        request,
        () => {},
        p => {
            current(request, p);
            updates.push(p);
        }
    );
    current(request, r);
    assert.equal(updates[0].global.references[1], 55);
});
