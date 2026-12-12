import { expect, test } from 'hypotes';
import { equippedDiscs, inventoryDiscs } from '../src/data.ts';
import {
    canUse,
    defaultProfile,
    emptySettings,
    epoch,
    equippedKeys,
    evaluate,
    loadout,
    type OptimizerSettings
} from '../src/optimizer.ts';
import { allocate, searchAgent, type Allocation, type SearchRequest } from '../src/search.ts';
import type { Agent, Disc, PhysicalDisc, Snapshot } from '../src/types.ts';

type RosterRequest = SearchRequest & { roster: { budgetMs: number } };

function defined<T>(value: T | null | undefined): T {
    if (value == null) {
        throw new Error('Expected a value');
    }
    return value;
}

// The fixtures hold only the fields that the searches read
function fixture(count = 2): RosterRequest {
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
    })) as Agent[];
    const snapshot = { uid: 'roster', completedAt: 'test', agents } as Snapshot;
    const settings: OptimizerSettings = {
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
function validate(request: SearchRequest, result: Allocation): void {
    expect(result.complete).toBe(true);
    const all = Object.values(result.assignments).flat().filter(Boolean);
    expect(new Set(all).size).toBe(all.length);
    const pool = equippedDiscs(request.snapshot.agents);
    for (const id of request.order) {
        const a = defined(request.snapshot.agents.find(a => a.id === id));
        expect(
            evaluate(
                a,
                loadout(a, result.assignments[id], request.snapshot),
                request.settings.profiles[id]
            ).valid
        ).toBe(true);
        for (const key of result.assignments[id]) {
            expect(
                canUse(
                    defined(pool.find(e => e.key === key)),
                    a,
                    request.settings,
                    request.snapshot
                )
            ).toBe(true);
        }
    }
}
test('roster search streams a valid baseline and improves through a coordinated trade', () => {
    const request = fixture();
    const before = structuredClone(request);
    const updates: Allocation[] = [];
    const r = allocate(
        request,
        () => {},
        p => {
            validate(request, p);
            updates.push(p);
        }
    );
    validate(request, r);
    expect(updates.length).toBeGreaterThanOrEqual(2);
    expect(updates[0].assignments[1]).toStrictEqual(equippedKeys(request.snapshot.agents[0]));
    expect(r.assignments[1][0]).toBe('2:1');
    expect(r.assignments[2][0]).toBe('1:1');
    expect(r.global?.exact).toBe(false);
    expect(request).toStrictEqual(before);
});
test('more than eight agents are allowed only in the bounded roster mode', () => {
    const request = fixture(41);
    request.roster.budgetMs = 200;
    const updates: Allocation[] = [];
    const r = allocate(
        request,
        () => {},
        p => {
            updates.push(p);
        }
    );
    validate(request, r);
    expect(updates.length).toBeTruthy();
    expect(allocate({ ...request, roster: undefined }).complete).toBe(false);
});
test('protected donors and current disc locks stay fixed', () => {
    const request = fixture(3);
    request.order = [1, 2];
    request.allowDonors = true;
    request.settings.lockedAgents = [3];
    const r = allocate(request);
    validate(request, r);
    expect(r.assignments[3]).toStrictEqual(equippedKeys(request.snapshot.agents[2]));
    for (const a of request.snapshot.agents) {
        expect(r.assignments[a.id].slice(1)).toStrictEqual(equippedKeys(a).slice(1));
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
        } as Disc['set_effect'];
        a.discs[5].set_effect = a.discs[4].set_effect;
        request.settings.profiles[a.id].twoSet = '20';
    }
    request.settings.profiles[1].rules[5].cap = 50;
    const r = allocate(request);
    validate(request, r);
    expect(r.assignments[2][0]).toBe('3:1');
    expect(r.assignments[3][0]).toBe('');
    expect(r.results.find(a => a.agentId === 1)?.builds[0]?.score).toBe(50);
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
    expect(r.complete).toBe(false);
    expect(r.assignments).toStrictEqual({});
    expect(updates).toBe(0);
    expect(r.errors[0]).toMatch(/Slot 6 has only 1/);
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
    expect(r.complete).toBe(false);
    expect(updates).toBe(0);
    expect(r.assignments).toStrictEqual({});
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
    expect(search.exact).toBe(false);
    expect(search.candidateComplete).toBe(false);
    expect(search.builds[0].keys).toStrictEqual(equippedKeys(a));
});
test('invalid roster budgets and weighted importance are rejected', () => {
    const r = fixture();
    for (const budgetMs of [Number.NaN, 0, Infinity, 60001]) {
        expect(allocate({ ...r, roster: { budgetMs } }).complete).toBe(false);
    }
    expect(allocate({ ...r, mode: 'weighted', agentWeights: { 1: 0 } }).complete).toBe(false);
});

// Every exported plan must match the current inventory: six present discs per
// Build agent, used once, with scores computed from the discs actually assigned.
function current(request: SearchRequest, result: Allocation): void {
    expect(result.complete).toBe(true);
    const all = Object.values(result.assignments).flat().filter(Boolean);
    expect(new Set(all).size).toBe(all.length);
    const keys = new Set(inventoryDiscs(request.snapshot).map(e => e.key));
    for (const r of result.results) {
        const a = defined(request.snapshot.agents.find(a => a.id === r.agentId));
        const assigned = result.assignments[a.id];
        expect(
            assigned.every(key => keys.has(key)),
            assigned.join()
        ).toBeTruthy();
        expect(r.builds[0].score).toBe(
            evaluate(a, loadout(a, assigned, request.snapshot), request.settings.profiles[a.id])
                .score
        );
    }
}
test('deleted equipped discs are not part of the roster baseline', () => {
    const request = fixture();
    request.settings.lockedDiscs = [];
    const [a] = request.snapshot.agents;
    request.snapshot.discInventory = {
        version: 1,
        items: [2, 3].map(
            slot =>
                ({
                    physicalId: `spare-${slot}`,
                    disc: {
                        ...structuredClone(a.discs[slot - 1]),
                        id: 90 + slot
                    },
                    equipped: null
                }) as PhysicalDisc
        )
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
    const updates: Allocation[] = [];
    const r = allocate(
        request,
        () => {},
        p => {
            current(request, p);
            updates.push(p);
        }
    );
    current(request, r);
    expect(updates.length).toBeTruthy();
    expect(r.assignments[1].slice(1, 3)).toStrictEqual(['physical:spare-2', 'physical:spare-3']);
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
    const updates: Allocation[] = [];
    const r = allocate(
        request,
        () => {},
        p => {
            current(request, p);
            updates.push(p);
        }
    );
    current(request, r);
    expect(updates[0]?.global?.references[1]).toBe(55);
});
