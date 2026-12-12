import { expect, test } from 'hypotes';
import { inventoryDiscs, type DiscEntry } from '../src/data.ts';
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
import type { Agent, Disc, Snapshot, Stat } from '../src/types.ts';

// The fixtures hold only the fields that the projection and the scoring read
const stat = (type: number, value: string): Stat => ({
    type,
    value,
    name: String(type)
});
const set = {
    id: 10,
    name: 'Example',
    two_piece_description: 'ATK +10%',
    four_piece_description: 'Conditional effect'
};
const disc = (
    position: number,
    properties: Stat[] = [],
    setEffect: Disc['set_effect'] = set
): Disc =>
    ({
        id: 100 + position,
        position,
        level: 15,
        name: 'Example',
        rarity: 'S',
        main_properties: [],
        properties,
        set_effect: setEffect
    }) as unknown as Disc;
const agent = (id = 1): Agent =>
    ({
        id,
        name: `Agent ${id}`,
        properties: [
            { type: 1, value: '1000', final: '2000' },
            { type: 2, value: '1500', final: '3000' },
            { type: 5, value: '', final: '80%' },
            { type: 4, value: '', final: '180' }
        ],
        discs: Array.from({ length: 6 }, (_, i) => disc(i + 1))
    }) as unknown as Agent;
const snapshot = (agents: Agent[]): Snapshot =>
    ({
        uid: '123',
        completedAt: '2026-01-01T00:00:00Z',
        agents
    }) as Snapshot;
function entryOf(pool: DiscEntry[], key: string): DiscEntry {
    const entry = pool.find(e => e.key === key);
    if (entry == null) {
        throw new Error(`No disc ${key} in the inventory`);
    }
    return entry;
}

test('unchanged builds reproduce every imported total', () => {
    const a = agent();
    const result = project(a, a.discs);
    for (const row of result.rows) {
        expect(row.projected).toBe(row.current);
    }
    expect(result.blocked).toBe(false);
});
test('flat and percentage ATK swaps use imported base ATK, without adding the engine twice', () => {
    const a = agent();
    a.discs[0] = disc(1, [stat(12102, '9%'), stat(12103, '19')]);
    const next = [...a.discs];
    next[0] = disc(1, [stat(12102, '15%'), stat(12103, '57')]);
    const atk = project(a, next).rows.find(r => r.id === 2);
    expect(atk?.delta).toBe(128);
    expect(atk?.projected).toBe(3128);
});
test('2-piece bonuses activate once at two pieces, never twice at four or six', () => {
    const a = agent();
    a.discs = a.discs.slice(0, 1);
    const next = [...a.discs, disc(2)];
    expect(project(a, next).rows.find(r => r.id === 2)?.delta).toBe(150);
    a.discs = next;
    expect(project(a, [...next, disc(3)]).rows.find(r => r.id === 2)?.delta).toBe(0);
});
test('missing multiplicative bases and changed 4-piece effects block the affected scoring', () => {
    const a = agent();
    const next = [...a.discs];
    next[5] = disc(6, [stat(12202, '18%')]);
    const profile = defaultProfile(a);
    profile.rules = { 4: { weight: 1, minimum: null, cap: null, afterCap: 0 } };
    expect(evaluate(a, next, profile).score).toBeNull();
    expect(project(a, next).rows.find(r => r.id === 4)?.projected).toBeNull();
    const changed = a.discs.map((d, i) => (i < 3 ? { ...d, set_effect: { ...set, id: 20 } } : d));
    expect(project(a, changed).blocked).toBe(true);
});
test('soft caps taper scores, hard CR cap stops at 100, and minimums remain constraints', () => {
    const a = agent();
    const profile = defaultProfile(a);
    profile.rules = {
        2: { weight: 1, minimum: 3500, cap: 2500, afterCap: 0.2 }
    };
    const result = evaluate(a, a.discs, profile);
    expect(result.score).toBe(2600);
    expect(result.valid).toBe(false);
    a.properties = a.properties.map(p => (p.type === 5 ? { ...p, final: '120%' } : p));
    profile.rules = { 5: { weight: 1, minimum: null, cap: null, afterCap: 0 } };
    expect(evaluate(a, a.discs, profile).score).toBe(100);
});
test('locks protect both donor equipment and recipient slots; disc locks expire across imports', () => {
    const a = agent(),
        b = agent(2),
        s = snapshot([a, b]);
    const entry: DiscEntry = {
            disc: b.discs[0],
            wearer: b,
            key: '2:1',
            source: 'hoyolab-equipped'
        },
        settings = emptySettings();
    settings.lockedAgents = [2];
    expect(canUse(entry, a, settings, s)).toBe(false);
    settings.lockedAgents = [];
    settings.discSnapshot = epoch(s);
    settings.lockedDiscs = ['1:1'];
    expect(canUse(entry, a, settings, s)).toBe(false);
    expect(canUse(entry, a, settings, { ...s, completedAt: 'new' })).toBe(true);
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
    expect(
        candidates(s, a, equippedKeys(a), 4, profile, emptySettings()).map(c => c.entry.key)
    ).toStrictEqual(['1:4']);
    profile.mains = {};
    expect(candidates(s, a, equippedKeys(a), 4, profile, emptySettings())).toHaveLength(2);
    expect(() => loadout(a, ['1:1', '1:1'], s)).toThrow(/Invalid or duplicate/);
});

// An accepted scan that matches Agent 1's slot 1 replaces the HoYoLAB `1:1`
// observation with a physical identity.
const reconciled = (): Snapshot => {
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
    } as unknown as Snapshot;
};
test('protected agents keep their reconciled physical disc', () => {
    const s = reconciled();
    const [a] = s.agents;
    const pool = inventoryDiscs(s);
    const own = entryOf(pool, 'physical:p1');
    const other = entryOf(pool, '2:1');
    const settings = { ...emptySettings(), lockedAgents: [1] };
    expect(canUse(own, a, settings, s)).toBe(true);
    expect(canUse(other, a, settings, s)).toBe(false);
    const profile = defaultProfile(a);
    profile.rules = { 2: { weight: 1, minimum: null, cap: null, afterCap: 0 } };
    const search = searchAgent(s, a, profile, settings, pool);
    expect(search.builds[0]?.keys).toStrictEqual(equippedKeys(a, s));
    expect(search.builds[0].keys[0]).toBe('physical:p1');
});
test('slot locks follow a reconciled disc and still reserve its slot', () => {
    const s = reconciled();
    const [a, b] = s.agents;
    const pool = inventoryDiscs(s);
    const own = entryOf(pool, 'physical:p1');
    const other = entryOf(pool, '2:1');
    // Saved preferences only accept `agentId:slot` locks.
    const settings = {
        ...emptySettings(),
        discSnapshot: epoch(s),
        lockedDiscs: ['1:1']
    };
    expect(isLocked(own, settings, s)).toBe(true);
    expect(canUse(own, b, settings, s)).toBe(false);
    expect(canUse(own, a, settings, s)).toBe(true);
    expect(canUse(other, a, settings, s)).toBe(false);
    // A lock on a slot whose disc was deleted no longer reserves the slot.
    const deleted: Snapshot = {
        ...s,
        discEdits: {
            version: 1,
            updatedAt: 'now',
            items: [{ key: 'physical:p1', original: own.disc, replacement: null }]
        }
    };
    expect(canUse(other, a, settings, deleted)).toBe(true);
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
        .map(({ recommendedRolls: _rolls, recommendedUpgrades: _upgrades, ...d }) => ({
            ...d,
            properties: d.properties.map(({ type, value, name }) => ({
                type,
                value,
                name
            }))
        }))
        .reverse();
    expect(project(a, scanned).blocked).toBe(false);
    expect(project(a, scanned).warnings).toStrictEqual([]);
    const changed = [...scanned];
    changed[0] = { ...changed[0], properties: [stat(12103, '38')] };
    expect(project(a, changed).blocked).toBe(true);
});
test('stale trial keys are blanked instead of crashing the comparison', () => {
    const before = snapshot([agent(), agent(2)]);
    const keys = equippedKeys(before.agents[0], before);
    const after = reconciled();
    expect(() => loadout(after.agents[0], keys, after)).toThrow(/Invalid/);
    const present = presentKeys(keys, after);
    expect(present).toStrictEqual(['', '1:2', '1:3', '1:4', '1:5', '1:6']);
    expect(loadout(after.agents[0], present, after)).toHaveLength(5);
    expect(presentKeys(['1:2', '1:2'], after)).toStrictEqual(['', '1:2', '', '', '', '']);
});
