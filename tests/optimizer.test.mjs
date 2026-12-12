import assert from 'node:assert/strict';
import test from 'node:test';
import { inventoryDiscs } from '../src/data.ts';
import {
    candidates,
    canUse,
    defaultProfile,
    emptySettings,
    epoch,
    equippedKeys,
    evaluate,
    isLocked,
    loadout,
    presentKeys,
    project
} from '../src/optimizer.ts';
import { searchAgent } from '../src/search.ts';

const stat = (type, value) => ({ type, value, name: String(type) });
const set = {
    id: 10,
    name: 'Example',
    two_piece_description: 'ATK +10%',
    four_piece_description: 'Conditional effect'
};
const disc = (position, properties = [], setEffect = set) => ({
    id: 100 + position,
    position,
    level: 15,
    name: 'Example',
    rarity: 'S',
    main_properties: [],
    properties,
    set_effect: setEffect
});
const agent = (id = 1) => ({
    id,
    name: `Agent ${id}`,
    properties: [
        { type: 1, value: '1000', final: '2000' },
        { type: 2, value: '1500', final: '3000' },
        { type: 5, value: '', final: '80%' },
        { type: 4, value: '', final: '180' }
    ],
    discs: Array.from({ length: 6 }, (_, i) => disc(i + 1))
});
const snapshot = agents => ({
    uid: '123',
    completedAt: '2026-01-01T00:00:00Z',
    agents
});

test('unchanged builds reproduce every imported total', () => {
    const a = agent();
    const result = project(a, a.discs);
    for (const row of result.rows) {
        assert.equal(row.projected, row.current);
    }
    assert.equal(result.blocked, false);
});
test('flat and percentage ATK swaps use imported base ATK, without adding the engine twice', () => {
    const a = agent();
    a.discs[0] = disc(1, [stat(12102, '9%'), stat(12103, '19')]);
    const next = [...a.discs];
    next[0] = disc(1, [stat(12102, '15%'), stat(12103, '57')]);
    const atk = project(a, next).rows.find(r => r.id === 2);
    assert.equal(atk.delta, 128);
    assert.equal(atk.projected, 3128);
});
test('2-piece bonuses activate once at two pieces, never twice at four or six', () => {
    const a = agent();
    a.discs = a.discs.slice(0, 1);
    const next = [...a.discs, disc(2)];
    assert.equal(project(a, next).rows.find(r => r.id === 2).delta, 150);
    a.discs = next;
    assert.equal(
        project(a, [...next, disc(3)]).rows.find(r => r.id === 2).delta,
        0
    );
});
test('missing multiplicative bases and changed 4-piece effects block the affected scoring', () => {
    const a = agent();
    const next = [...a.discs];
    next[5] = disc(6, [stat(12202, '18%')]);
    const profile = defaultProfile(a);
    profile.rules = { 4: { weight: 1, minimum: null, cap: null, afterCap: 0 } };
    assert.equal(evaluate(a, next, profile).score, null);
    assert.equal(project(a, next).rows.find(r => r.id === 4).projected, null);
    const changed = a.discs.map((d, i) =>
        i < 3 ? { ...d, set_effect: { ...set, id: 20 } } : d
    );
    assert.equal(project(a, changed).blocked, true);
});
test('soft caps taper scores, hard CR cap stops at 100, and minimums remain constraints', () => {
    const a = agent();
    const profile = defaultProfile(a);
    profile.rules = {
        2: { weight: 1, minimum: 3500, cap: 2500, afterCap: 0.2 }
    };
    const result = evaluate(a, a.discs, profile);
    assert.equal(result.score, 2600);
    assert.equal(result.valid, false);
    a.properties.find(p => p.type === 5).final = '120%';
    profile.rules = { 5: { weight: 1, minimum: null, cap: null, afterCap: 0 } };
    assert.equal(evaluate(a, a.discs, profile).score, 100);
});
test('locks protect both donor equipment and recipient slots; disc locks expire across imports', () => {
    const a = agent(),
        b = agent(2),
        s = snapshot([a, b]);
    const entry = { disc: b.discs[0], wearer: b, key: '2:1' },
        settings = emptySettings();
    settings.lockedAgents = [2];
    assert.equal(canUse(entry, a, settings, s), false);
    settings.lockedAgents = [];
    settings.discSnapshot = epoch(s);
    settings.lockedDiscs = ['1:1'];
    assert.equal(canUse(entry, a, settings, s), false);
    assert.equal(
        canUse(entry, a, settings, { ...s, completedAt: 'new' }),
        true
    );
});
test('candidate ranking respects main stats and retains duplicate type IDs as separate observations', () => {
    const a = agent(),
        b = agent(2),
        s = snapshot([a, b]);
    a.discs[3].main_properties = [stat(20103, '24%')];
    b.discs[3].main_properties = [stat(21103, '48%')];
    const profile = defaultProfile(a);
    profile.rules = { 2: { weight: 1, minimum: null, cap: null, afterCap: 0 } };
    profile.mains = { 4: '20103' };
    assert.deepEqual(
        candidates(s, a, equippedKeys(a), 4, profile, emptySettings()).map(
            c => c.entry.key
        ),
        ['1:4']
    );
    profile.mains = {};
    assert.equal(
        candidates(s, a, equippedKeys(a), 4, profile, emptySettings()).length,
        2
    );
    assert.throws(() => loadout(a, ['1:1', '1:1'], s), /Invalid or duplicate/);
});

// An accepted scan that matches Agent 1's slot 1 replaces the HoYoLAB `1:1`
// observation with a physical identity.
const reconciled = () => {
    const a = agent();
    return {
        ...snapshot([a, agent(2)]),
        discInventory: {
            version: 1,
            items: [
                {
                    physicalId: 'p1',
                    disc: structuredClone(a.discs[0]),
                    equipped: { agentId: 1, slot: 1, match: 'reviewed' }
                }
            ]
        }
    };
};
test('protected agents keep their reconciled physical disc', () => {
    const s = reconciled();
    const [a] = s.agents;
    const pool = inventoryDiscs(s);
    const own = pool.find(e => e.key === 'physical:p1');
    const other = pool.find(e => e.key === '2:1');
    const settings = { ...emptySettings(), lockedAgents: [1] };
    assert.equal(canUse(own, a, settings, s), true);
    assert.equal(canUse(other, a, settings, s), false);
    const profile = defaultProfile(a);
    profile.rules = { 2: { weight: 1, minimum: null, cap: null, afterCap: 0 } };
    const search = searchAgent(s, a, profile, settings, pool);
    assert.deepEqual(search.builds[0]?.keys, equippedKeys(a, s));
    assert.equal(search.builds[0].keys[0], 'physical:p1');
});
test('slot locks follow a reconciled disc and still reserve its slot', () => {
    const s = reconciled();
    const [a, b] = s.agents;
    const pool = inventoryDiscs(s);
    const own = pool.find(e => e.key === 'physical:p1');
    const other = pool.find(e => e.key === '2:1');
    // Saved preferences only accept `agentId:slot` locks.
    const settings = {
        ...emptySettings(),
        discSnapshot: epoch(s),
        lockedDiscs: ['1:1']
    };
    assert.equal(isLocked(own, settings, s), true);
    assert.equal(canUse(own, b, settings, s), false);
    assert.equal(canUse(own, a, settings, s), true);
    assert.equal(canUse(other, a, settings, s), false);
    // A lock on a slot whose disc was deleted no longer reserves the slot.
    const deleted = {
        ...s,
        discEdits: {
            version: 1,
            updatedAt: 'now',
            items: [
                { key: 'physical:p1', original: own.disc, replacement: null }
            ]
        }
    };
    assert.equal(canUse(other, a, settings, deleted), true);
});
test('scanned copies of an unchanged build keep unknown effects constant', () => {
    const a = agent();
    const unknownSet = {
        ...set,
        id: 30,
        two_piece_description: 'Unmodeled bonus'
    };
    a.discs = a.discs.map((d, i) => ({
        ...d,
        set_effect: i < 2 ? unknownSet : set,
        recommendedRolls: 3,
        recommendedUpgrades: 1,
        properties: [{ ...stat(12103, '19'), rolls: 2, recommended: true }]
    }));
    // Android records omit HoYoLAB recommendation metadata and arrive unsorted.
    const scanned = a.discs
        .map(
            ({
                recommendedRolls: _rolls,
                recommendedUpgrades: _upgrades,
                ...d
            }) => ({
                ...d,
                properties: d.properties.map(({ type, value, name }) => ({
                    type,
                    value,
                    name
                }))
            })
        )
        .reverse();
    assert.equal(project(a, scanned).blocked, false);
    assert.deepEqual(project(a, scanned).warnings, []);
    const changed = [...scanned];
    changed[0] = { ...changed[0], properties: [stat(12103, '38')] };
    assert.equal(project(a, changed).blocked, true);
});
test('stale trial keys are blanked instead of crashing the comparison', () => {
    const before = snapshot([agent(), agent(2)]);
    const keys = equippedKeys(before.agents[0], before);
    const after = reconciled();
    assert.throws(() => loadout(after.agents[0], keys, after), /Invalid/);
    const present = presentKeys(keys, after);
    assert.deepEqual(present, ['', '1:2', '1:3', '1:4', '1:5', '1:6']);
    assert.equal(loadout(after.agents[0], present, after).length, 5);
    assert.deepEqual(presentKeys(['1:2', '1:2'], after), [
        '',
        '1:2',
        '',
        '',
        '',
        ''
    ]);
});
