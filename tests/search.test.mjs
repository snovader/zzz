import assert from 'node:assert/strict';
import test from 'node:test';
import { equippedDiscs, inventoryDiscs } from '../src/data.ts';
import {
    defaultProfile,
    emptySettings,
    epoch,
    evaluate
} from '../src/optimizer.ts';
import { allocate, searchAgent } from '../src/search.ts';

function fixture() {
    const set = {
        id: 10,
        name: 'Set A',
        two_piece_description: 'ATK +10%',
        four_piece_description: 'Held constant'
    };
    const make = id => ({
        id,
        name: `Agent ${id}`,
        properties: [{ type: 2, value: '1000', final: '2000' }],
        discs: Array.from({ length: 6 }, (_, i) => ({
            id: 100 + i,
            position: i + 1,
            name: `Disc ${i}`,
            level: 15,
            main_properties: [{ type: 12103, name: 'ATK', value: '0' }],
            properties: [
                { type: 12103, name: 'ATK', value: String(id === 2 ? 20 : 0) }
            ],
            set_effect: set
        }))
    });
    const snapshot = {
        uid: '123',
        completedAt: 'test',
        agents: [make(1), make(2)]
    };
    const settings = emptySettings();
    for (const a of snapshot.agents) {
        const p = defaultProfile(a);
        p.rules = { 2: { weight: 1, minimum: null, cap: null, afterCap: 0 } };
        settings.profiles[a.id] = p;
    }
    return { snapshot, settings };
}

test('exhaustive six-slot search matches an independent Cartesian oracle', () => {
    const { snapshot, settings } = fixture();
    const a = snapshot.agents[0];
    const pool = equippedDiscs(snapshot.agents);
    const p = settings.profiles[a.id];
    // Requires several simultaneous swaps; one-slot ranking cannot find it.
    p.rules[2].minimum = 2080;
    p.rules[2].cap = 2100;
    p.rules[2].afterCap = 0.1;
    const scores = [];
    function visit(ds = []) {
        if (ds.length === 6) {
            const r = evaluate(a, ds, p);
            if (r.valid && r.score !== null) {
                scores.push(r.score);
            }
            return;
        }
        for (const e of pool.filter(e => e.disc.position === ds.length + 1)) {
            visit([...ds, e.disc]);
        }
    }
    visit();
    const r = searchAgent(snapshot, a, p, settings, pool);
    assert.equal(r.exact, true);
    assert.equal(r.builds[0].score, Math.max(...scores));
    assert.ok(r.builds[0].changes >= 4);
});

test('priority allocation never assigns an observation twice, and order changes who wins contested discs', () => {
    const { snapshot, settings } = fixture();
    const request = {
        snapshot,
        settings,
        order: [1, 2],
        allowDonors: false,
        mode: 'priority'
    };
    const r = allocate(request);
    assert.equal(r.complete, true);
    assert.deepEqual(r.assignments[1], [
        '2:1',
        '2:2',
        '2:3',
        '2:4',
        '2:5',
        '2:6'
    ]);
    const keys = Object.values(r.assignments).flat().filter(Boolean);
    assert.equal(keys.length, new Set(keys).size);
    const reversed = allocate({ ...request, order: [2, 1] });
    assert.equal(reversed.complete, true);
    assert.deepEqual(reversed.assignments[2], r.assignments[1]);
});

test('unselected donors are opt-in and lose only their reassigned slots', () => {
    const { snapshot, settings } = fixture(),
        request = {
            snapshot,
            settings,
            order: [1],
            mode: 'single',
            allowDonors: false
        };
    const local = allocate(request);
    assert.equal(local.results[0].builds[0].changes, 0);
    const shared = allocate({ ...request, allowDonors: true });
    assert.equal(shared.complete, true);
    assert.deepEqual(shared.assignments[2], new Array(6).fill(''));
});

test('accepted unequipped physical discs are available without donor opt-in and stay unique', () => {
    const { snapshot, settings } = fixture();
    snapshot.discInventory = {
        items: snapshot.agents[1].discs.map((disc, index) => ({
            physicalId: String(index).padStart(32, 'a'),
            disc: structuredClone(disc),
            equipped: null
        }))
    };
    const result = allocate({
        snapshot,
        settings,
        order: [1],
        allowDonors: false,
        mode: 'single'
    });
    assert.equal(result.complete, true);
    assert.equal(
        result.assignments[1].every(key => key.startsWith('physical:')),
        true
    );
    const assigned = Object.values(result.assignments).flat().filter(Boolean);
    assert.equal(assigned.length, new Set(assigned).size);
});

test('every allocation mode uses corrected stats and excludes deleted physical and equipped entries', t => {
    // Roster budgets are wall-clock deadlines; a stalled process could expire
    // them before the edited disc is searched. A frozen clock never expires.
    t.mock.method(performance, 'now', () => 0);
    for (const mode of [
        'single',
        'priority',
        'balanced',
        'weighted',
        'specialty'
    ]) {
        for (const roster of [undefined, { budgetMs: 100 }]) {
            if (roster && ['single', 'priority'].includes(mode)) {
                continue;
            }
            const { snapshot, settings } = fixture();
            const original = structuredClone(snapshot.agents[0].discs[0]);
            snapshot.discInventory = {
                items: [{ physicalId: 'extra', disc: original, equipped: null }]
            };
            const better = {
                ...original,
                properties: [{ type: 12103, name: 'ATK', value: '300' }]
            };
            snapshot.discEdits = {
                items: [
                    { key: 'physical:extra', original, replacement: better },
                    {
                        key: '2:1',
                        original: snapshot.agents[1].discs[0],
                        replacement: null
                    }
                ]
            };
            const request = {
                snapshot,
                settings,
                order: [1],
                allowDonors: false,
                mode,
                roster
            };
            const edited = allocate(request);
            assert.equal(
                edited.complete,
                true,
                `${mode}: ${edited.errors.join(', ')}`
            );
            assert.equal(edited.assignments[1][0], 'physical:extra');
            assert.equal(
                inventoryDiscs(snapshot).find(
                    entry => entry.key === 'physical:extra'
                ).disc.properties[0].value,
                '300'
            );
            snapshot.discEdits.items[0].replacement = null;
            const deleted = allocate(request);
            assert.equal(deleted.complete, true);
            assert.equal(deleted.assignments[1][0], '1:1');
            assert.ok(
                !Object.values(deleted.assignments).flat().includes('2:1')
            );
            assert.ok(
                edited.results[0].builds[0].score >
                    deleted.results[0].builds[0].score
            );
        }
    }
});

test('whole-Agent and current-snapshot individual locks constrain every search slot', () => {
    const { snapshot, settings } = fixture();
    settings.lockedDiscs = ['2:1'];
    settings.discSnapshot = epoch(snapshot);
    const request = {
        snapshot,
        settings,
        order: [1],
        mode: 'single',
        allowDonors: true
    };
    assert.equal(allocate(request).assignments[1][0], '1:1');
    settings.lockedAgents = [2];
    assert.equal(allocate(request).results[0].builds[0].changes, 0);
    settings.lockedAgents = [1];
    assert.equal(allocate(request).results[0].builds[0].changes, 0);
});

test('a greedy dead end produces no complete or partially applied assignment map', () => {
    const { snapshot, settings } = fixture();
    settings.profiles[2].rules[2].minimum = 1990;
    const r = allocate({
        snapshot,
        settings,
        order: [1, 2],
        allowDonors: false,
        mode: 'priority'
    });
    assert.equal(r.complete, false);
    assert.deepEqual(r.assignments, {});
    assert.equal(r.results[0].builds.length > 0, true);
    assert.match(r.errors[0], /Agent 2/);
});

test('bounded search reports approximation and keeps a feasible baseline', () => {
    const { snapshot, settings } = fixture(),
        a = snapshot.agents[1],
        p = settings.profiles[2];
    const r = searchAgent(
        snapshot,
        a,
        p,
        settings,
        equippedDiscs(snapshot.agents),
        () => {},
        { exactLimit: 1, beamWidth: 1 }
    );
    assert.equal(r.exact, false);
    assert.ok(r.builds[0].score >= evaluate(a, a.discs, p).score);
});

test('weights and distinct selections are validated before any allocation', () => {
    const { snapshot, settings } = fixture();
    settings.profiles[2].rules = {};
    const r = allocate({
        snapshot,
        settings,
        order: [1, 2],
        allowDonors: false,
        mode: 'priority'
    });
    assert.equal(r.results.length, 0);
    assert.match(r.errors[0], /positive stat weight/);
    assert.equal(
        allocate({
            snapshot,
            settings,
            order: [1, 1],
            allowDonors: false,
            mode: 'priority'
        }).complete,
        false
    );
});

test('beam reserves separate slots for both required sets instead of filling with high-score dead ends', () => {
    const { snapshot, settings } = fixture();
    const [a, b] = snapshot.agents;
    const setB = { ...a.discs[0].set_effect, id: 20, name: 'Set B' };
    a.discs[4].set_effect = setB;
    a.discs[5].set_effect = setB;
    b.discs[0].set_effect = { ...setB, id: 30, name: 'Distractor' };
    b.discs[0].properties[0].value = '100000';
    settings.profiles[1] = {
        ...defaultProfile(a),
        rules: settings.profiles[1].rules
    };
    const result = searchAgent(
        snapshot,
        a,
        settings.profiles[1],
        settings,
        equippedDiscs(snapshot.agents),
        () => {},
        { exactLimit: 1, beamWidth: 1 }
    );
    assert.ok(result.builds[0].score > 2000);
    assert.equal(result.builds[0].keys.includes('2:1'), false);
    assert.deepEqual(result.builds[0].keys.slice(4), ['1:5', '1:6']);
});

// Independent oracle: with two complete builds, every slot has exactly two
// observations. Enumerate all 64 ownership splits, including score constraints.
function jointOracle(snapshot, settings, mode, weights = { 1: 1, 2: 1 }) {
    const agents = snapshot.agents;
    const candidates = agents.map(a => {
        const rows = [];
        for (let mask = 0; mask < 64; mask++) {
            const discs = a.discs.map(
                (_, slot) => agents[(mask >> slot) & 1].discs[slot]
            );
            const score = evaluate(a, discs, settings.profiles[a.id]);
            if (score.valid && score.score !== null) {
                rows.push({ mask, score: score.score });
            }
        }
        return rows;
    });
    const refs = candidates.map(rows => Math.max(...rows.map(r => r.score)));
    let best = -Infinity;
    for (const a of candidates[0]) {
        for (const b of candidates[1]) {
            if ((a.mask ^ b.mask) !== 63) {
                continue;
            }
            const ratios = [a.score / refs[0], b.score / refs[1]];
            const objective =
                mode === 'balanced'
                    ? Math.min(...ratios)
                    : (weights[1] * ratios[0] + weights[2] * ratios[1]) /
                      (weights[1] + weights[2]);
            best = Math.max(best, objective);
        }
    }
    return best;
}

test('balanced global allocation matches a joint oracle and shares contested discs', () => {
    const { snapshot, settings } = fixture();
    const request = {
        snapshot,
        settings,
        order: [1, 2],
        allowDonors: false,
        mode: 'balanced'
    };
    const result = allocate(request);
    assert.equal(result.complete, true);
    assert.equal(result.global.exact, true);
    assert.ok(
        Math.abs(
            result.global.objective -
                jointOracle(snapshot, settings, 'balanced')
        ) < 1e-12
    );
    assert.equal(
        result.assignments[1].filter(k => k.startsWith('2:')).length,
        3
    );
    const keys = Object.values(result.assignments).flat().filter(Boolean);
    assert.equal(keys.length, new Set(keys).size);
    assert.deepEqual(
        allocate({ ...request, order: [2, 1] }).assignments,
        result.assignments
    );
});

test('weighted global allocation uses normalized scores and editable Agent importance', () => {
    const { snapshot, settings } = fixture();
    const request = {
        snapshot,
        settings,
        order: [1, 2],
        allowDonors: false,
        mode: 'weighted',
        agentWeights: { 1: 10, 2: 1 }
    };
    const result = allocate(request);
    assert.ok(
        Math.abs(
            result.global.objective -
                jointOracle(
                    snapshot,
                    settings,
                    'weighted',
                    request.agentWeights
                )
        ) < 1e-12
    );
    assert.equal(
        result.assignments[1].filter(k => k.startsWith('2:')).length,
        6
    );
    settings.profiles[1].rules[2].weight = 100;
    assert.deepEqual(
        allocate(request).assignments,
        result.assignments,
        'Changing stat score units must not change Agent importance'
    );
    const reversed = allocate({ ...request, agentWeights: { 1: 1, 2: 10 } });
    assert.equal(
        reversed.assignments[2].filter(k => k.startsWith('2:')).length,
        6
    );
});

test('joint search resolves a greedy dead end and respects minimums and soft caps', () => {
    const { snapshot, settings } = fixture();
    settings.profiles[2].rules[2].minimum = 1990;
    settings.profiles[1].rules[2].cap = 2050;
    settings.profiles[1].rules[2].afterCap = 0.1;
    const request = { snapshot, settings, order: [1, 2], allowDonors: false };
    assert.equal(allocate({ ...request, mode: 'priority' }).complete, false);
    for (const mode of ['balanced', 'weighted']) {
        const result = allocate({ ...request, mode });
        assert.equal(result.complete, true);
        assert.ok(
            Math.abs(
                result.global.objective - jointOracle(snapshot, settings, mode)
            ) < 1e-12
        );
        assert.deepEqual(
            result.assignments[2],
            Array.from({ length: 6 }, (_, i) => `2:${i + 1}`)
        );
    }
});

test('global allocation protects donor and recipient locks and never exports infeasible partial plans', () => {
    const { snapshot, settings } = fixture();
    settings.discSnapshot = epoch(snapshot);
    settings.lockedDiscs = ['2:1'];
    const request = {
        snapshot,
        settings,
        order: [1, 2],
        mode: 'weighted',
        agentWeights: { 1: 10 },
        allowDonors: true
    };
    assert.equal(allocate(request).assignments[2][0], '2:1');
    settings.lockedAgents = [2];
    assert.equal(allocate(request).results[0].builds[0].changes, 0);
    settings.lockedAgents = [];
    settings.lockedDiscs = [];
    settings.profiles[1].rules[2].minimum = 2120;
    settings.profiles[2].rules[2].minimum = 2000;
    const failed = allocate(request);
    assert.equal(failed.complete, false);
    assert.deepEqual(failed.assignments, {});
    assert.match(failed.errors[0], /No joint allocation/);
});

test('global scoring rejects invalid importance and zero reference scores', () => {
    const { snapshot, settings } = fixture();
    const request = {
        snapshot,
        settings,
        order: [1, 2],
        mode: 'weighted',
        allowDonors: false
    };
    for (const value of [0, -1, Number.NaN, Infinity, 1001]) {
        const result = allocate({ ...request, agentWeights: { 1: value } });
        assert.equal(result.complete, false);
        assert.match(result.errors[0], /importance/);
    }
    settings.profiles[1].rules[2].cap = 0;
    assert.match(allocate(request).errors[0], /positive individual reference/);
});

test('bounded candidate portfolios report joint approximation and keep a feasible equipped plan', () => {
    const { snapshot, settings } = fixture();
    const donor = structuredClone(snapshot.agents[1]);
    donor.id = 3;
    donor.name = 'Donor';
    snapshot.agents.push(donor);
    const request = {
        snapshot,
        settings,
        order: [1, 2],
        mode: 'balanced',
        allowDonors: true
    };
    const result = allocate(request);
    assert.equal(result.complete, true);
    assert.equal(result.global.exact, false);
    assert.ok(
        result.results.every(r => r.exact),
        'Individual searches can be exhaustive while candidate portfolios are truncated'
    );
    const equippedMin = Math.min(
        ...result.results.map(
            r =>
                evaluate(
                    snapshot.agents.find(a => a.id === r.agentId),
                    snapshot.agents.find(a => a.id === r.agentId).discs,
                    settings.profiles[r.agentId]
                ).score / result.global.references[r.agentId]
        )
    );
    assert.ok(result.global.objective >= equippedMin);
    const keys = Object.values(result.assignments).flat().filter(Boolean);
    assert.equal(keys.length, new Set(keys).size);
});

test('joint objectives match an oracle with heterogeneous flat and percentage contributions', () => {
    const { snapshot, settings } = fixture();
    snapshot.agents[0].properties[0] = {
        type: 2,
        value: '1500',
        final: '2100'
    };
    snapshot.agents[1].properties[0] = { type: 2, value: '900', final: '2200' };
    snapshot.agents[0].discs.forEach((disc, i) => {
        disc.properties = [
            {
                type: i % 2 ? 12102 : 12103,
                name: 'ATK',
                value: String(i % 2 ? i + 1 : 20 + i * 3)
            }
        ];
    });
    snapshot.agents[1].discs.forEach((disc, i) => {
        disc.properties = [
            {
                type: i % 2 ? 12103 : 12102,
                name: 'ATK',
                value: String(i % 2 ? 20 + i * 2 : i + 1)
            }
        ];
    });
    settings.profiles[1].rules[2].minimum = 2020;
    settings.profiles[2].rules[2].cap = 2210;
    settings.profiles[2].rules[2].afterCap = 0.15;
    const weights = { 1: 2.5, 2: 1 };
    for (const mode of ['balanced', 'weighted']) {
        const r = allocate({
            snapshot,
            settings,
            order: [1, 2],
            allowDonors: false,
            mode,
            agentWeights: weights
        });
        assert.equal(r.global.exact, true);
        assert.ok(
            Math.abs(
                r.global.objective -
                    jointOracle(snapshot, settings, mode, weights)
            ) < 1e-12
        );
    }
});
