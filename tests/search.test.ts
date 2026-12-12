import { afterEach, expect, test, vi } from 'hypotes';
import { equippedDiscs, inventoryDiscs } from '../src/data.ts';
import {
    defaultProfile,
    emptySettings,
    epoch,
    evaluate,
    type OptimizerSettings
} from '../src/optimizer.ts';
import { allocate, searchAgent, type SearchRequest } from '../src/search.ts';
import type { Agent, Disc, DiscEdit, PhysicalDisc, Snapshot, Stat } from '../src/types.ts';

afterEach(() => {
    vi.restoreAllMocks();
});

// The fixtures hold only the fields that the searches read
const atk = (value: string, final: string): Stat => ({ type: 2, value, final }) as Stat;
const spare = (physicalId: string, disc: Disc): PhysicalDisc =>
    ({ physicalId, disc, equipped: null }) as PhysicalDisc;

function defined<T>(value: T | null | undefined): T {
    if (value == null) {
        throw new Error('Expected a value');
    }
    return value;
}

function fixture(): { snapshot: Snapshot; settings: OptimizerSettings } {
    const set = {
        id: 10,
        name: 'Set A',
        two_piece_description: 'ATK +10%',
        four_piece_description: 'Held constant'
    };
    const make = (id: number): Agent =>
        ({
            id,
            name: `Agent ${id}`,
            properties: [atk('1000', '2000')],
            discs: Array.from({ length: 6 }, (_, i) => ({
                id: 100 + i,
                position: i + 1,
                name: `Disc ${i}`,
                level: 15,
                main_properties: [{ type: 12103, name: 'ATK', value: '0' }],
                properties: [
                    {
                        type: 12103,
                        name: 'ATK',
                        value: String(id === 2 ? 20 : 0)
                    }
                ],
                set_effect: set
            }))
        }) as Agent;
    const snapshot = {
        uid: '123',
        completedAt: 'test',
        agents: [make(1), make(2)]
    } as Snapshot;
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
    const scores: number[] = [];
    function visit(ds: Disc[] = []): void {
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
    expect(r.exact).toBe(true);
    expect(r.builds[0].score).toBe(Math.max(...scores));
    expect(r.builds[0].changes).toBeGreaterThanOrEqual(4);
});

test('priority allocation never assigns an observation twice, and order changes who wins contested discs', () => {
    const { snapshot, settings } = fixture();
    const request: SearchRequest = {
        snapshot,
        settings,
        order: [1, 2],
        allowDonors: false,
        mode: 'priority'
    };
    const r = allocate(request);
    expect(r.complete).toBe(true);
    expect(r.assignments[1]).toStrictEqual(['2:1', '2:2', '2:3', '2:4', '2:5', '2:6']);
    const keys = Object.values(r.assignments).flat().filter(Boolean);
    expect(keys).toHaveLength(new Set(keys).size);
    const reversed = allocate({ ...request, order: [2, 1] });
    expect(reversed.complete).toBe(true);
    expect(reversed.assignments[2]).toStrictEqual(r.assignments[1]);
});

test('unselected donors are opt-in and lose only their reassigned slots', () => {
    const { snapshot, settings } = fixture(),
        request: SearchRequest = {
            snapshot,
            settings,
            order: [1],
            mode: 'single',
            allowDonors: false
        };
    const local = allocate(request);
    expect(local.results[0].builds[0].changes).toBe(0);
    const shared = allocate({ ...request, allowDonors: true });
    expect(shared.complete).toBe(true);
    expect(shared.assignments[2]).toStrictEqual(new Array(6).fill(''));
});

test('accepted unequipped physical discs are available without donor opt-in and stay unique', () => {
    const { snapshot, settings } = fixture();
    snapshot.discInventory = {
        version: 1,
        items: snapshot.agents[1].discs.map((disc, index) =>
            spare(String(index).padStart(32, 'a'), structuredClone(disc))
        )
    };
    const result = allocate({
        snapshot,
        settings,
        order: [1],
        allowDonors: false,
        mode: 'single'
    });
    expect(result.complete).toBe(true);
    expect(result.assignments[1].every(key => key.startsWith('physical:'))).toBe(true);
    const assigned = Object.values(result.assignments).flat().filter(Boolean);
    expect(assigned).toHaveLength(new Set(assigned).size);
});

test('every allocation mode uses corrected stats and excludes deleted physical and equipped entries', () => {
    // Roster budgets are wall-clock deadlines; a stalled process could expire
    // them before the edited disc is searched. A frozen clock never expires.
    vi.spyOn(performance, 'now').mockReturnValue(0);
    for (const mode of ['single', 'priority', 'balanced', 'weighted', 'specialty'] as const) {
        for (const roster of [undefined, { budgetMs: 100 }]) {
            if (roster && ['single', 'priority'].includes(mode)) {
                continue;
            }
            const { snapshot, settings } = fixture();
            const original = structuredClone(snapshot.agents[0].discs[0]);
            snapshot.discInventory = {
                version: 1,
                items: [spare('extra', original)]
            };
            const better = {
                ...original,
                properties: [{ type: 12103, name: 'ATK', value: '300' }]
            };
            const edits: DiscEdit[] = [
                { key: 'physical:extra', original, replacement: better },
                {
                    key: '2:1',
                    original: snapshot.agents[1].discs[0],
                    replacement: null
                }
            ];
            snapshot.discEdits = {
                version: 1,
                updatedAt: 'test',
                items: edits
            };
            const request: SearchRequest = {
                snapshot,
                settings,
                order: [1],
                allowDonors: false,
                mode,
                roster
            };
            const edited = allocate(request);
            expect(edited.complete, `${mode}: ${edited.errors.join(', ')}`).toBe(true);
            expect(edited.assignments[1][0]).toBe('physical:extra');
            expect(
                inventoryDiscs(snapshot).find(entry => entry.key === 'physical:extra')?.disc
                    .properties[0]?.value
            ).toBe('300');
            edits[0].replacement = null;
            const deleted = allocate(request);
            expect(deleted.complete).toBe(true);
            expect(deleted.assignments[1][0]).toBe('1:1');
            expect(!Object.values(deleted.assignments).flat().includes('2:1')).toBeTruthy();
            expect(edited.results[0].builds[0].score).toBeGreaterThan(
                deleted.results[0].builds[0].score
            );
        }
    }
});

test('whole-Agent and current-snapshot individual locks constrain every search slot', () => {
    const { snapshot, settings } = fixture();
    settings.lockedDiscs = ['2:1'];
    settings.discSnapshot = epoch(snapshot);
    const request: SearchRequest = {
        snapshot,
        settings,
        order: [1],
        mode: 'single',
        allowDonors: true
    };
    expect(allocate(request).assignments[1][0]).toBe('1:1');
    settings.lockedAgents = [2];
    expect(allocate(request).results[0].builds[0].changes).toBe(0);
    settings.lockedAgents = [1];
    expect(allocate(request).results[0].builds[0].changes).toBe(0);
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
    expect(r.complete).toBe(false);
    expect(r.assignments).toStrictEqual({});
    expect(r.results[0].builds.length > 0).toBe(true);
    expect(r.errors[0]).toMatch(/Agent 2/);
});

test('bounded search reports approximation and keeps a feasible baseline', () => {
    const { snapshot, settings } = fixture(),
        a = snapshot.agents[1],
        p = settings.profiles[2];
    const r = searchAgent(snapshot, a, p, settings, equippedDiscs(snapshot.agents), () => {}, {
        exactLimit: 1,
        beamWidth: 1
    });
    expect(r.exact).toBe(false);
    expect(evaluate(a, a.discs, p).score).toBeLessThanOrEqual(r.builds[0].score);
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
    expect(r.results).toHaveLength(0);
    expect(r.errors[0]).toMatch(/positive stat weight/);
    expect(
        allocate({
            snapshot,
            settings,
            order: [1, 1],
            allowDonors: false,
            mode: 'priority'
        }).complete
    ).toBe(false);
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
    expect(result.builds[0].score).toBeGreaterThan(2000);
    expect(result.builds[0].keys.includes('2:1')).toBe(false);
    expect(result.builds[0].keys.slice(4)).toStrictEqual(['1:5', '1:6']);
});

// Independent oracle: with two complete builds, every slot has exactly two
// observations. Enumerate all 64 ownership splits, including score constraints.
function jointOracle(
    snapshot: Snapshot,
    settings: OptimizerSettings,
    mode: SearchRequest['mode'],
    weights: Record<string, number> = { 1: 1, 2: 1 }
): number {
    const agents = snapshot.agents;
    const candidates = agents.map(a => {
        const rows: Array<{ mask: number; score: number }> = [];
        for (let mask = 0; mask < 64; mask++) {
            const discs = a.discs.map((_, slot) => agents[(mask >> slot) & 1].discs[slot]);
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
                    : (weights[1] * ratios[0] + weights[2] * ratios[1]) / (weights[1] + weights[2]);
            best = Math.max(best, objective);
        }
    }
    return best;
}

test('balanced global allocation matches a joint oracle and shares contested discs', () => {
    const { snapshot, settings } = fixture();
    const request: SearchRequest = {
        snapshot,
        settings,
        order: [1, 2],
        allowDonors: false,
        mode: 'balanced'
    };
    const result = allocate(request);
    expect(result.complete).toBe(true);
    expect(result.global?.exact).toBe(true);
    expect(result.global?.objective).toBeCloseTo(jointOracle(snapshot, settings, 'balanced'), 12);
    expect(result.assignments[1].filter(k => k.startsWith('2:'))).toHaveLength(3);
    const keys = Object.values(result.assignments).flat().filter(Boolean);
    expect(keys).toHaveLength(new Set(keys).size);
    expect(allocate({ ...request, order: [2, 1] }).assignments).toStrictEqual(result.assignments);
});

test('weighted global allocation uses normalized scores and editable Agent importance', () => {
    const { snapshot, settings } = fixture();
    const agentWeights = { 1: 10, 2: 1 };
    const request: SearchRequest = {
        snapshot,
        settings,
        order: [1, 2],
        allowDonors: false,
        mode: 'weighted',
        agentWeights
    };
    const result = allocate(request);
    expect(result.global?.objective).toBeCloseTo(
        jointOracle(snapshot, settings, 'weighted', agentWeights),
        12
    );
    expect(result.assignments[1].filter(k => k.startsWith('2:'))).toHaveLength(6);
    settings.profiles[1].rules[2].weight = 100;
    expect(
        allocate(request).assignments,
        'Changing stat score units must not change Agent importance'
    ).toStrictEqual(result.assignments);
    const reversed = allocate({ ...request, agentWeights: { 1: 1, 2: 10 } });
    expect(reversed.assignments[2].filter(k => k.startsWith('2:'))).toHaveLength(6);
});

test('joint search resolves a greedy dead end and respects minimums and soft caps', () => {
    const { snapshot, settings } = fixture();
    settings.profiles[2].rules[2].minimum = 1990;
    settings.profiles[1].rules[2].cap = 2050;
    settings.profiles[1].rules[2].afterCap = 0.1;
    const request = { snapshot, settings, order: [1, 2], allowDonors: false };
    expect(allocate({ ...request, mode: 'priority' }).complete).toBe(false);
    for (const mode of ['balanced', 'weighted'] as const) {
        const result = allocate({ ...request, mode });
        expect(result.complete).toBe(true);
        expect(result.global?.objective).toBeCloseTo(jointOracle(snapshot, settings, mode), 12);
        expect(result.assignments[2]).toStrictEqual(
            Array.from({ length: 6 }, (_, i) => `2:${i + 1}`)
        );
    }
});

test('global allocation protects donor and recipient locks and never exports infeasible partial plans', () => {
    const { snapshot, settings } = fixture();
    settings.discSnapshot = epoch(snapshot);
    settings.lockedDiscs = ['2:1'];
    const request: SearchRequest = {
        snapshot,
        settings,
        order: [1, 2],
        mode: 'weighted',
        agentWeights: { 1: 10 },
        allowDonors: true
    };
    expect(allocate(request).assignments[2][0]).toBe('2:1');
    settings.lockedAgents = [2];
    expect(allocate(request).results[0].builds[0].changes).toBe(0);
    settings.lockedAgents = [];
    settings.lockedDiscs = [];
    settings.profiles[1].rules[2].minimum = 2120;
    settings.profiles[2].rules[2].minimum = 2000;
    const failed = allocate(request);
    expect(failed.complete).toBe(false);
    expect(failed.assignments).toStrictEqual({});
    expect(failed.errors[0]).toMatch(/No joint allocation/);
});

test('global scoring rejects invalid importance and zero reference scores', () => {
    const { snapshot, settings } = fixture();
    const request: SearchRequest = {
        snapshot,
        settings,
        order: [1, 2],
        mode: 'weighted',
        allowDonors: false
    };
    for (const value of [0, -1, Number.NaN, Infinity, 1001]) {
        const result = allocate({ ...request, agentWeights: { 1: value } });
        expect(result.complete).toBe(false);
        expect(result.errors[0]).toMatch(/importance/);
    }
    settings.profiles[1].rules[2].cap = 0;
    expect(allocate(request).errors[0]).toMatch(/positive individual reference/);
});

test('bounded candidate portfolios report joint approximation and keep a feasible equipped plan', () => {
    const { snapshot, settings } = fixture();
    const donor = structuredClone(snapshot.agents[1]);
    donor.id = 3;
    donor.name = 'Donor';
    snapshot.agents.push(donor);
    const request: SearchRequest = {
        snapshot,
        settings,
        order: [1, 2],
        mode: 'balanced',
        allowDonors: true
    };
    const result = allocate(request);
    expect(result.complete).toBe(true);
    expect(result.global?.exact).toBe(false);
    expect(
        result.results.every(r => r.exact),
        'Individual searches can be exhaustive while candidate portfolios are truncated'
    ).toBeTruthy();
    const { references } = defined(result.global);
    const equippedMin = Math.min(
        ...result.results.map(r => {
            const a = defined(snapshot.agents.find(a => a.id === r.agentId));
            const equipped = evaluate(a, a.discs, settings.profiles[r.agentId]);
            return defined(equipped.score) / references[r.agentId];
        })
    );
    expect(result.global?.objective).toBeGreaterThanOrEqual(equippedMin);
    const keys = Object.values(result.assignments).flat().filter(Boolean);
    expect(keys).toHaveLength(new Set(keys).size);
});

test('joint objectives match an oracle with heterogeneous flat and percentage contributions', () => {
    const { snapshot, settings } = fixture();
    snapshot.agents[0].properties[0] = atk('1500', '2100');
    snapshot.agents[1].properties[0] = atk('900', '2200');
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
    for (const mode of ['balanced', 'weighted'] as const) {
        const r = allocate({
            snapshot,
            settings,
            order: [1, 2],
            allowDonors: false,
            mode,
            agentWeights: weights
        });
        expect(r.global?.exact).toBe(true);
        expect(r.global?.objective).toBeCloseTo(jointOracle(snapshot, settings, mode, weights), 12);
    }
});
