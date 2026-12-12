import { expect, test } from 'hypotes';
import { guides } from '../src/guides.ts';
import {
    emptySettings,
    evaluate,
    loadout,
    mainPreferenceScore,
    setCounts,
    statScore,
    type Profile
} from '../src/optimizer.ts';
import {
    buildReadiness,
    ratingWeights,
    savedSetRequirements,
    type ReadinessCheck
} from '../src/ratings.ts';
import {
    discWithRecommendations,
    displayRecommendations,
    emptyProfile,
    recommendedProfile,
    recommendedProfiles,
    type Guidance
} from '../src/recommendations.ts';
import { allocate } from '../src/search.ts';
import type { Agent, Disc, Snapshot, Stat } from '../src/types.ts';

const sunnaText = "equal to 30% of Sunna's initial ATK, up to a maximum of 1050 ATK";

// The fixtures hold only the fields that the recommendations, the scoring, and
// the searches read
const disc = (position: number, type = 12102, value = '30%'): Disc =>
    ({
        id: position,
        position,
        level: 15,
        rarity: 'S',
        main_properties: [{ type, value, name: 'ATK' }],
        properties: [],
        set_effect: {
            id: 10,
            name: 'Moonlight Lullaby',
            two_piece_description: 'ATK +10%'
        }
    }) as unknown as Disc;
const agent = (id = 1491, atk = 3500, text = sunnaText): Agent =>
    ({
        id,
        name: `Agent ${id}`,
        skills: [{ items: [{ text }] }],
        properties: [
            { type: 2, name: 'ATK', value: '1000', final: String(atk) },
            { type: 1, value: '8000', final: '10000' },
            { type: 3, value: '600', final: '900' },
            { type: 5, final: '50' },
            { type: 6, final: '100' },
            { type: 8, final: '100' },
            { type: 232, final: '0' },
            { type: 11, final: '2.4' }
        ],
        discs: Array.from({ length: 6 }, (_, i) => disc(i + 1)),
        w_engine: { name: 'Engine', level: 60 }
    }) as Agent;
const snapshot = (uid: string, agents: Agent[]): Snapshot =>
    ({ uid, completedAt: 'test', agents }) as Snapshot;
// The guidance of a profile that the guides or HoYoLAB's recommendations made
function guidanceOf(profile: Profile): Guidance {
    if (profile.guidance == null) {
        throw new Error('The profile has no guidance');
    }
    return profile.guidance;
}

test('all 41 reviewed profiles have valid alternatives and source provenance', () => {
    expect(Object.keys(guides)).toHaveLength(41);
    for (const id of Object.keys(guides)) {
        const p = recommendedProfile(agent(+id));
        expect(Object.values(p.rules).some(r => r.weight > 0)).toBeTruthy();
        expect(p.guidance?.version).toBe(2);
        expect(p.guidance?.source).toMatch(/^https:\/\/www.prydwen.gg\/zenless\/characters\//);
        for (const slot of [4, 5, 6]) {
            expect(p.guidance?.mains[slot]?.length).toBeTruthy();
        }
        expect(p.guidance?.sets.length).toBeTruthy();
    }
});

test('unequipped agents receive guide defaults without inventing an imported plan', () => {
    for (const id of [
        1591, 1381, 1101, 1281, 1271, 1011, 1151, 1131, 1111, 1081, 1061, 1301, 1211, 1181, 1021,
        1121
    ]) {
        const a = { ...agent(id), discs: [] };
        const before = structuredClone(a);
        const p = recommendedProfile(a);
        expect(Object.values(p.rules).some(r => r.weight > 0)).toBeTruthy();
        const guidance = guidanceOf(p);
        expect(guidance.mains[4].length > 0 && guidance.sets.length > 0).toBeTruthy();
        expect(displayRecommendations(a, p).source).toBe('Prydwen');
        // Guidance does not invent equipped or saved requirements.
        expect(p.fourSet).toBe('');
        expect(a).toStrictEqual(before);
    }
    expect(recommendedProfile({ ...agent(1381), discs: [] }).guidance?.sets).toStrictEqual([
        'Shadow Harmony'
    ]);
});

test('display keeps usable HoYoLAB stats; missing and empty plans fall back to Prydwen', () => {
    const a = {
        ...agent(1381),
        recommendations: {
            stats: [{ type: 31203, name: 'AP', systemId: 312 }],
            rolls: 4,
            upgrades: 2
        }
    };
    expect(displayRecommendations(a)).toStrictEqual({
        source: 'HoYoLAB',
        stats: a.recommendations.stats
    });
    const empty = {
        ...a,
        recommendations: { stats: [], rolls: 0, upgrades: 0 }
    };
    const result = displayRecommendations(empty);
    expect(result.source).toBe('Prydwen');
    expect(result.stats.some(s => s.type === 20103 && s.systemId === 201)).toBeTruthy();
    expect(empty.recommendations.stats).toStrictEqual([]);
    expect(displayRecommendations(agent(99999))).toStrictEqual({
        source: null,
        stats: []
    });
});

test('equipped Android discs recover preferred-stat marks from their wearer', () => {
    const scanned: Disc = {
        ...disc(5, 12102),
        properties: [
            { type: 31203, name: 'Anomaly Proficiency', value: '27', rolls: 3 },
            { type: 21103, name: 'CRIT DMG', value: '9.6%', rolls: 2 }
        ]
    };
    const a = {
        ...agent(99999),
        recommendations: {
            stats: [
                { type: 12102, name: 'ATK', systemId: 121 },
                {
                    type: 31203,
                    name: 'Anomaly Proficiency',
                    systemId: 312
                }
            ],
            rolls: null,
            upgrades: null
        }
    };
    const result = discWithRecommendations(a, scanned);
    expect(result.source).toBe('HoYoLAB');
    expect(result.disc.main_properties[0].recommended).toBe(true);
    expect(result.disc.properties[0].recommended).toBe(true);
    expect(result.disc.properties[1].recommended).toBe(false);
    expect(scanned.properties[0].recommended).toBeUndefined();
});

test('imported flags stay authoritative and guide fallbacks use slot-specific mains', () => {
    const imported = {
        ...disc(5, 12102),
        properties: [
            {
                type: 31203,
                name: 'Anomaly Proficiency',
                value: '27',
                recommended: false
            }
        ]
    };
    const hoyolab = {
        ...agent(99999),
        recommendations: {
            stats: [{ type: 31203, name: 'AP', systemId: 312 }],
            rolls: 0,
            upgrades: 0
        }
    };
    expect(discWithRecommendations(hoyolab, imported).disc.properties[0].recommended).toBe(false);

    const fallbackAgent = agent(1381);
    const profile = recommendedProfile(fallbackAgent);
    const guidance = guidanceOf(profile);
    const mainType = guidance.mains[5][0];
    const substatType = Object.entries(guidance.weights)
        .filter(([, weight]) => weight > 0)
        .map(([type]) => +type)[0];
    const fallbackDisc = {
        ...disc(5, mainType),
        properties: [{ type: substatType, name: 'Preferred', value: '1' }]
    };
    const result = discWithRecommendations(fallbackAgent, fallbackDisc, profile);
    expect(result.source).toBe('Prydwen');
    expect(result.disc.main_properties[0].recommended).toBe(true);
    expect(result.disc.properties[0].recommended).toBe(true);
});

test('defaults need no saved weights and preserve explicit Advanced overrides', () => {
    const a = agent();
    const p = recommendedProfile(a);
    expect(evaluate(a, a.discs, p).score).toBeGreaterThan(0);
    const saved = {
        ...emptyProfile(),
        rules: { 2: { weight: 0.2, minimum: 3600, cap: 4000, afterCap: 0.5 } },
        mains: { 4: '20103' },
        ratingWeights: { 12102: 0.5 },
        fourSet: '20'
    };
    const before = structuredClone(saved),
        resolved = recommendedProfile(a, saved);
    expect(resolved.rules[2]).toStrictEqual(saved.rules[2]);
    expect(resolved.mains[4]).toBe('20103');
    expect(resolved.fourSet).toBe('20');
    expect(ratingWeights(a, resolved)).toStrictEqual(saved.ratingWeights);
    expect(saved).toStrictEqual(before);
});

test('main recommendations are soft alternatives, not hard feasibility constraints', () => {
    const a = agent(1261),
        p = recommendedProfile(a);
    const before = evaluate(a, a.discs, p);
    expect(before.valid).toBe(true);
    const improved = a.discs.map(d => (d.position === 4 ? disc(4, 31203, '92') : d));
    expect(mainPreferenceScore(improved, p) - mainPreferenceScore(a.discs, p)).toBe(5);
    expect(evaluate(a, improved, p).valid).toBe(true);
    // The bonus is fixed: scaling every stat weight scales only the stat score.
    const bonus = mainPreferenceScore(a.discs, p);
    expect(bonus).toBeGreaterThan(0);
    const scaled = {
        ...p,
        rules: Object.fromEntries(
            Object.entries(p.rules).map(([id, rule]) => [
                id,
                { ...rule, weight: rule.weight * 100 }
            ])
        )
    };
    expect(evaluate(a, a.discs, scaled).score).toBeCloseTo(
        100 * ((before.score ?? Number.NaN) - bonus) + bonus,
        6
    );
});

test('automatic mode rejects unknown base changes even when the affected stat is unweighted', () => {
    const a = agent();
    a.discs[5] = disc(6, 30502, '60%');
    const p = recommendedProfile(a);
    expect(evaluate(a, a.discs, p).valid).toBe(true);
    const changed = a.discs.map(d => (d.position === 6 ? disc(6) : d));
    expect(evaluate(a, changed, p).score).toBeNull();
    expect(
        evaluate(a, changed, p).violations.some(s => s.includes('no supplied base'))
    ).toBeTruthy();
});

test('main-only PEN has a scoring value; unreported elemental totals cannot silently be traded away', () => {
    const a = agent(1261);
    a.properties.push({ type: 9, final: '0' } as Stat);
    const p = recommendedProfile(a);
    expect(p.rules[9].weight).toBe(10 / 24);
    const pen = a.discs.map(d => (d.position === 5 ? disc(5, 23103, '24%') : d));
    expect(evaluate(a, pen, p).valid).toBe(true);
    a.discs[4] = disc(5, 31503, '30%');
    const changed = a.discs.map(d => (d.position === 5 ? disc(5) : d));
    expect(evaluate(a, changed, p).score).toBeNull();
});

test('variants share their defaults with ratings and readiness; no team is inferred', () => {
    const a = agent();
    const p = recommendedProfile(a, {
        ...emptyProfile(),
        buildVariant: 'anomaly'
    });
    expect(ratingWeights(a, p)[31203]).toBeGreaterThan(0);
    expect(!ratingWeights(a, recommendedProfile(a))[31203]).toBeTruthy();
    expect(buildReadiness(a, p).find(c => c.label === 'Slot 4 main stat')?.status).toBe('met');
    expect(buildReadiness(a, p).find(c => c.label === 'Slot 6 main stat')?.status).toBe('missing');
    const remielle = agent(
        1581,
        3500,
        "equal to 6%/12%/40% of Remielle's initial ATK, up to a maximum increase of 1600"
    );
    expect(
        recommendedProfile(remielle).guidance?.notes.some(n => n.includes('unresolved'))
    ).toBeTruthy();
    const rp = recommendedProfile(remielle, {
        ...emptyProfile(),
        anomalyTeamSize: 3
    });
    expect(statScore(remielle, rp, 2, 4000)).toBe(statScore(remielle, rp, 2, 5000));
});

test('unknown agents use HoYoLAB recommendations without invented guide attribution', () => {
    const a = {
        ...agent(99999),
        recommendations: { stats: [{ type: 31203 }] }
    } as Agent;
    const p = recommendedProfile(a);
    expect(p.guidance?.source).toBeNull();
    expect(p.rules[8].weight).toBeGreaterThan(0);
    expect(p.guidance?.mains).toStrictEqual({});
    expect(recommendedProfile(agent(99999)).rules).toStrictEqual({});
});

test('automatic balanced allocation respects uniqueness and unselected donor protection', () => {
    const agents = [agent(1491), agent(1031), agent(99999)];
    const inventory = snapshot('test', agents);
    const settings = {
        ...emptySettings(),
        profiles: Object.fromEntries(agents.map(a => [a.id, recommendedProfile(a)]))
    };
    const result = allocate({
        snapshot: inventory,
        settings,
        order: [1491, 1031],
        mode: 'balanced',
        allowDonors: false
    });
    expect(result.complete).toBe(true);
    const keys = Object.values(result.assignments).flat().filter(Boolean);
    expect(new Set(keys).size).toBe(keys.length);
    expect(result.assignments[99999]).toStrictEqual(
        agents[2].discs.map(d => `99999:${d.position}`)
    );
});

test('automatic defaults preserve equipped 4+2 sets across every allocation strategy', () => {
    const make = (id: number, twoSet: number, flat: number): Agent => {
        const a = agent(id);
        a.discs = a.discs.map(d =>
            d.position <= 4
                ? d
                : {
                      ...d,
                      properties: [{ type: 12103, name: 'ATK', value: String(flat) }],
                      set_effect: {
                          ...d.set_effect,
                          id: twoSet,
                          name: `Set ${twoSet}`,
                          two_piece_description: 'ATK +10%'
                      }
                  }
        );
        return a;
    };
    const agents = [make(1511, 20, 19), make(1501, 30, 1000)];
    const inventory = snapshot('sets', agents);
    const settings = {
        ...emptySettings(),
        profiles: Object.fromEntries(agents.map(a => [a.id, recommendedProfile(a)]))
    };
    expect(settings.profiles[1511].fourSet).toBe('10');
    expect(settings.profiles[1511].twoSet).toBe('20');
    const modes = ['single', 'priority', 'balanced', 'weighted'] as const;
    for (const mode of modes) {
        const order = mode === 'single' ? [1511] : [1511, 1501];
        const r = allocate({
            snapshot: inventory,
            settings,
            order,
            mode,
            allowDonors: true
        });
        expect(r.complete, mode).toBe(true);
        for (const a of agents.filter(a => order.includes(a.id))) {
            const id = a.id;
            const counts = setCounts(loadout(a, r.assignments[id], inventory));
            expect(counts[10], mode).toBeGreaterThanOrEqual(4);
            expect(counts[id === 1511 ? 20 : 30], mode).toBeGreaterThanOrEqual(2);
        }
    }
    // Explicit overrides still win, including a deliberate opt-out.
    for (const twoSet of ['30', '']) {
        settings.profiles[1511] = recommendedProfile(agents[0], {
            ...settings.profiles[1511],
            twoSet
        });
        const r = allocate({
            snapshot: inventory,
            settings,
            order: [1511],
            mode: 'single',
            allowDonors: true
        });
        expect(r.complete).toBe(true);
        expect(setCounts(loadout(agents[0], r.assignments[1511], inventory))[30]).toBe(2);
    }
    settings.profiles[1511] = recommendedProfile(agents[0], {
        ...settings.profiles[1511],
        twoSet: '999'
    });
    const impossible = allocate({
        snapshot: inventory,
        settings,
        order: [1511],
        mode: 'single',
        allowDonors: true
    });
    expect(impossible.complete).toBe(false);
    expect(impossible.results[0].builds).toHaveLength(0);
});

test('readiness ignores equipped set defaults and falls back to the guide', () => {
    const a = agent(1491);
    a.discs = a.discs.map(d => ({
        ...d,
        set_effect: { ...d.set_effect, name: 'Unrecommended Set' }
    }));
    const check = (p: Profile): ReadinessCheck | undefined =>
        buildReadiness(a, p).find(c => c.label === 'Set requirements');
    const automatic = recommendedProfile(a);
    // Still a search constraint.
    expect(automatic.fourSet).toBe('10');
    expect(savedSetRequirements(automatic)).toStrictEqual({
        fourSet: '',
        twoSet: ''
    });
    expect(check(automatic)?.status).toBe('missing');
    expect(check(automatic)?.note).toMatch(/reviewed 4-piece/);
    const saved = recommendedProfile(a, { ...emptyProfile(), fourSet: '10' });
    expect(check(saved)?.status).toBe('met');
    expect(check(saved)?.note).toMatch(/saved 4-piece/);
    const optOut = recommendedProfile(a, emptyProfile());
    expect(check(optOut)?.status).toBe('missing');
});

test('inventory profiles are one stable object per snapshot', () => {
    const agents = [agent(1491), agent(1261)];
    const inventory = snapshot('memo', agents);
    const profiles = recommendedProfiles(inventory);
    expect(recommendedProfiles(inventory)).toBe(profiles);
    expect(profiles[1491]).toStrictEqual(recommendedProfile(agents[0]));
    expect(recommendedProfiles({ ...inventory })).not.toBe(profiles);
});
