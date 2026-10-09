import assert from 'node:assert/strict';
import test from 'node:test';
import { guides } from '../src/guides.ts';
import {
    emptySettings,
    evaluate,
    loadout,
    mainPreferenceScore,
    setCounts,
    statScore,
} from '../src/optimizer.ts';
import {
    buildReadiness,
    ratingWeights,
    savedSetRequirements,
} from '../src/ratings.ts';
import {
    discWithRecommendations,
    displayRecommendations,
    emptyProfile,
    recommendedProfile,
    recommendedProfiles,
} from '../src/recommendations.ts';
import { allocate } from '../src/search.ts';

const disc = (position, type = 12102, value = '30%') => ({
    id: position,
    position,
    level: 15,
    rarity: 'S',
    main_properties: [{ type, value, name: 'ATK' }],
    properties: [],
    set_effect: {
        id: 10,
        name: 'Moonlight Lullaby',
        two_piece_description: 'ATK +10%',
    },
});
const agent = (id = 1491, atk = 3500) => ({
    id,
    name: `Agent ${id}`,
    skills: [
        {
            items: [
                {
                    text: "equal to 30% of Sunna's initial ATK, up to a maximum of 1050 ATK",
                },
            ],
        },
    ],
    properties: [
        { type: 2, name: 'ATK', value: '1000', final: String(atk) },
        { type: 1, value: '8000', final: '10000' },
        { type: 3, value: '600', final: '900' },
        { type: 5, final: '50' },
        { type: 6, final: '100' },
        { type: 8, final: '100' },
        { type: 232, final: '0' },
        { type: 11, final: '2.4' },
    ],
    discs: Array.from({ length: 6 }, (_, i) => disc(i + 1)),
    w_engine: { name: 'Engine', level: 60 },
});

test('all 41 reviewed profiles have valid alternatives and source provenance', () => {
    assert.equal(Object.keys(guides).length, 41);
    for (const id of Object.keys(guides)) {
        const p = recommendedProfile(agent(+id));
        assert.ok(Object.values(p.rules).some((r) => r.weight > 0));
        assert.equal(p.guidance.version, 2);
        assert.match(
            p.guidance.source,
            /^https:\/\/www.prydwen.gg\/zenless\/characters\//,
        );
        for (const slot of [4, 5, 6]) assert.ok(p.guidance.mains[slot].length);
        assert.ok(p.guidance.sets.length);
    }
});

test('unequipped agents receive guide defaults without inventing an imported plan', () => {
    for (const id of [
        1591, 1381, 1101, 1281, 1271, 1011, 1151, 1131, 1111, 1081, 1061, 1301,
        1211, 1181, 1021, 1121,
    ]) {
        const a = { ...agent(id), discs: [] };
        const before = structuredClone(a);
        const p = recommendedProfile(a);
        assert.ok(Object.values(p.rules).some((r) => r.weight > 0));
        assert.ok(p.guidance.mains[4].length && p.guidance.sets.length);
        assert.equal(displayRecommendations(a, p).source, 'Prydwen');
        assert.equal(p.fourSet, ''); // Guidance does not invent equipped or saved requirements.
        assert.deepEqual(a, before);
    }
    assert.deepEqual(
        recommendedProfile({ ...agent(1381), discs: [] }).guidance.sets,
        ['Shadow Harmony'],
    );
});

test('display keeps usable HoYoLAB stats; missing and empty plans fall back to Prydwen', () => {
    const a = {
        ...agent(1381),
        recommendations: {
            stats: [{ type: 31203, name: 'AP', systemId: 312 }],
            rolls: 4,
            upgrades: 2,
        },
    };
    assert.deepEqual(displayRecommendations(a), {
        source: 'HoYoLAB',
        stats: a.recommendations.stats,
    });
    const empty = {
        ...a,
        recommendations: { stats: [], rolls: 0, upgrades: 0 },
    };
    const result = displayRecommendations(empty);
    assert.equal(result.source, 'Prydwen');
    assert.ok(result.stats.some((s) => s.type === 20103 && s.systemId === 201));
    assert.deepEqual(empty.recommendations.stats, []);
    assert.deepEqual(displayRecommendations(agent(99999)), {
        source: null,
        stats: [],
    });
});

test('equipped Android discs recover preferred-stat marks from their wearer', () => {
    const scanned = {
        ...disc(5, 12102),
        properties: [
            { type: 31203, name: 'Anomaly Proficiency', value: '27', rolls: 3 },
            { type: 21103, name: 'CRIT DMG', value: '9.6%', rolls: 2 },
        ],
    };
    const a = {
        ...agent(99999),
        recommendations: {
            stats: [
                { type: 12102, name: 'ATK', systemId: 121 },
                {
                    type: 31203,
                    name: 'Anomaly Proficiency',
                    systemId: 312,
                },
            ],
            rolls: null,
            upgrades: null,
        },
    };
    const result = discWithRecommendations(a, scanned);
    assert.equal(result.source, 'HoYoLAB');
    assert.equal(result.disc.main_properties[0].recommended, true);
    assert.equal(result.disc.properties[0].recommended, true);
    assert.equal(result.disc.properties[1].recommended, false);
    assert.equal(scanned.properties[0].recommended, undefined);
});

test('imported flags stay authoritative and guide fallbacks use slot-specific mains', () => {
    const imported = {
        ...disc(5, 12102),
        properties: [
            {
                type: 31203,
                name: 'Anomaly Proficiency',
                value: '27',
                recommended: false,
            },
        ],
    };
    const hoyolab = {
        ...agent(99999),
        recommendations: {
            stats: [{ type: 31203, name: 'AP', systemId: 312 }],
            rolls: 0,
            upgrades: 0,
        },
    };
    assert.equal(
        discWithRecommendations(hoyolab, imported).disc.properties[0]
            .recommended,
        false,
    );

    const fallbackAgent = agent(1381);
    const profile = recommendedProfile(fallbackAgent);
    const mainType = profile.guidance.mains[5][0];
    const substatType = +Object.entries(profile.guidance.weights).find(
        ([, weight]) => weight > 0,
    )[0];
    const fallbackDisc = {
        ...disc(5, mainType),
        properties: [{ type: substatType, name: 'Preferred', value: '1' }],
    };
    const result = discWithRecommendations(
        fallbackAgent,
        fallbackDisc,
        profile,
    );
    assert.equal(result.source, 'Prydwen');
    assert.equal(result.disc.main_properties[0].recommended, true);
    assert.equal(result.disc.properties[0].recommended, true);
});

test('defaults need no saved weights and preserve explicit Advanced overrides', () => {
    const a = agent();
    const p = recommendedProfile(a);
    assert.ok(evaluate(a, a.discs, p).score > 0);
    const saved = {
        ...emptyProfile(),
        rules: { 2: { weight: 0.2, minimum: 3600, cap: 4000, afterCap: 0.5 } },
        mains: { 4: '20103' },
        ratingWeights: { 12102: 0.5 },
        fourSet: '20',
    };
    const before = structuredClone(saved),
        resolved = recommendedProfile(a, saved);
    assert.deepEqual(resolved.rules[2], saved.rules[2]);
    assert.equal(resolved.mains[4], '20103');
    assert.equal(resolved.fourSet, '20');
    assert.deepEqual(ratingWeights(a, resolved), saved.ratingWeights);
    assert.deepEqual(saved, before);
});

test('main recommendations are soft alternatives, not hard feasibility constraints', () => {
    const a = agent(1261),
        p = recommendedProfile(a);
    const before = evaluate(a, a.discs, p);
    assert.equal(before.valid, true);
    const improved = a.discs.map((d) =>
        d.position === 4 ? disc(4, 31203, '92') : d,
    );
    assert.equal(
        mainPreferenceScore(improved, p) - mainPreferenceScore(a.discs, p),
        5,
    );
    assert.equal(evaluate(a, improved, p).valid, true);
    // The bonus is fixed: scaling every stat weight scales only the stat score.
    const bonus = mainPreferenceScore(a.discs, p);
    assert.ok(bonus > 0);
    const scaled = {
        ...p,
        rules: Object.fromEntries(
            Object.entries(p.rules).map(([id, rule]) => [
                id,
                { ...rule, weight: rule.weight * 100 },
            ]),
        ),
    };
    assert.ok(
        Math.abs(
            evaluate(a, a.discs, scaled).score -
                (100 * (before.score - bonus) + bonus),
        ) < 1e-6,
    );
});

test('automatic mode rejects unknown base changes even when the affected stat is unweighted', () => {
    const a = agent();
    a.discs[5] = disc(6, 30502, '60%');
    const p = recommendedProfile(a);
    assert.equal(evaluate(a, a.discs, p).valid, true);
    const changed = a.discs.map((d) => (d.position === 6 ? disc(6) : d));
    assert.equal(evaluate(a, changed, p).score, null);
    assert.ok(
        evaluate(a, changed, p).violations.some((s) =>
            s.includes('no supplied base'),
        ),
    );
});

test('main-only PEN has a scoring value; unreported elemental totals cannot silently be traded away', () => {
    const a = agent(1261);
    a.properties.push({ type: 9, final: '0' });
    const p = recommendedProfile(a);
    assert.equal(p.rules[9].weight, 10 / 24);
    const pen = a.discs.map((d) =>
        d.position === 5 ? disc(5, 23103, '24%') : d,
    );
    assert.equal(evaluate(a, pen, p).valid, true);
    a.discs[4] = disc(5, 31503, '30%');
    const changed = a.discs.map((d) => (d.position === 5 ? disc(5) : d));
    assert.equal(evaluate(a, changed, p).score, null);
});

test('variants share their defaults with ratings and readiness; no team is inferred', () => {
    const a = agent();
    const p = recommendedProfile(a, {
        ...emptyProfile(),
        buildVariant: 'anomaly',
    });
    assert.ok(ratingWeights(a, p)[31203] > 0);
    assert.ok(!ratingWeights(a, recommendedProfile(a))[31203]);
    assert.equal(
        buildReadiness(a, p).find((c) => c.label === 'Slot 4 main stat').status,
        'met',
    );
    assert.equal(
        buildReadiness(a, p).find((c) => c.label === 'Slot 6 main stat').status,
        'missing',
    );
    const remielle = {
        ...agent(1581),
        skills: [
            {
                items: [
                    {
                        text: "equal to 6%/12%/40% of Remielle's initial ATK, up to a maximum increase of 1600",
                    },
                ],
            },
        ],
    };
    assert.ok(
        recommendedProfile(remielle).guidance.notes.some((n) =>
            n.includes('unresolved'),
        ),
    );
    const rp = recommendedProfile(remielle, {
        ...emptyProfile(),
        anomalyTeamSize: 3,
    });
    assert.equal(
        statScore(remielle, rp, 2, 4000),
        statScore(remielle, rp, 2, 5000),
    );
});

test('unknown agents use HoYoLAB recommendations without invented guide attribution', () => {
    const a = {
        ...agent(99999),
        recommendations: { stats: [{ type: 31203 }] },
    };
    const p = recommendedProfile(a);
    assert.equal(p.guidance.source, null);
    assert.ok(p.rules[8].weight > 0);
    assert.deepEqual(p.guidance.mains, {});
    assert.deepEqual(recommendedProfile(agent(99999)).rules, {});
});

test('automatic balanced allocation respects uniqueness and unselected donor protection', () => {
    const agents = [agent(1491), agent(1031), agent(99999)];
    const snapshot = { uid: 'test', completedAt: 'test', agents };
    const settings = {
        ...emptySettings(),
        profiles: Object.fromEntries(
            agents.map((a) => [a.id, recommendedProfile(a)]),
        ),
    };
    const result = allocate({
        snapshot,
        settings,
        order: [1491, 1031],
        mode: 'balanced',
        allowDonors: false,
    });
    assert.equal(result.complete, true);
    const keys = Object.values(result.assignments).flat().filter(Boolean);
    assert.equal(new Set(keys).size, keys.length);
    assert.deepEqual(
        result.assignments[99999],
        agents[2].discs.map((d) => `99999:${d.position}`),
    );
});

test('automatic defaults preserve equipped 4+2 sets across every allocation strategy', () => {
    const make = (id, twoSet, flat) => {
        const a = agent(id);
        a.discs = a.discs.map((d) =>
            d.position <= 4
                ? d
                : {
                      ...d,
                      properties: [
                          { type: 12103, name: 'ATK', value: String(flat) },
                      ],
                      set_effect: {
                          id: twoSet,
                          name: `Set ${twoSet}`,
                          two_piece_description: 'ATK +10%',
                      },
                  },
        );
        return a;
    };
    const agents = [make(1511, 20, 19), make(1501, 30, 1000)];
    const snapshot = { uid: 'sets', completedAt: 'test', agents };
    const settings = {
        ...emptySettings(),
        profiles: Object.fromEntries(
            agents.map((a) => [a.id, recommendedProfile(a)]),
        ),
    };
    assert.equal(settings.profiles[1511].fourSet, '10');
    assert.equal(settings.profiles[1511].twoSet, '20');
    for (const mode of ['single', 'priority', 'balanced', 'weighted']) {
        const order = mode === 'single' ? [1511] : [1511, 1501];
        const r = allocate({
            snapshot,
            settings,
            order,
            mode,
            allowDonors: true,
        });
        assert.equal(r.complete, true, mode);
        for (const id of order) {
            const counts = setCounts(
                loadout(
                    agents.find((a) => a.id === id),
                    r.assignments[id],
                    snapshot,
                ),
            );
            assert.ok(counts[10] >= 4, mode);
            assert.ok(counts[id === 1511 ? 20 : 30] >= 2, mode);
        }
    }
    // Explicit overrides still win, including a deliberate opt-out.
    for (const twoSet of ['30', '']) {
        settings.profiles[1511] = recommendedProfile(agents[0], {
            ...settings.profiles[1511],
            twoSet,
        });
        const r = allocate({
            snapshot,
            settings,
            order: [1511],
            mode: 'single',
            allowDonors: true,
        });
        assert.equal(r.complete, true);
        assert.equal(
            setCounts(loadout(agents[0], r.assignments[1511], snapshot))[30],
            2,
        );
    }
    settings.profiles[1511] = recommendedProfile(agents[0], {
        ...settings.profiles[1511],
        twoSet: '999',
    });
    const impossible = allocate({
        snapshot,
        settings,
        order: [1511],
        mode: 'single',
        allowDonors: true,
    });
    assert.equal(impossible.complete, false);
    assert.equal(impossible.results[0].builds.length, 0);
});

test('readiness ignores equipped set defaults and falls back to the guide', () => {
    const a = agent(1491);
    a.discs = a.discs.map((d) => ({
        ...d,
        set_effect: { ...d.set_effect, name: 'Unrecommended Set' },
    }));
    const check = (p) =>
        buildReadiness(a, p).find((c) => c.label === 'Set requirements');
    const automatic = recommendedProfile(a);
    assert.equal(automatic.fourSet, '10'); // Still a search constraint.
    assert.deepEqual(savedSetRequirements(automatic), {
        fourSet: '',
        twoSet: '',
    });
    assert.equal(check(automatic).status, 'missing');
    assert.match(check(automatic).note, /reviewed 4-piece/);
    const saved = recommendedProfile(a, { ...emptyProfile(), fourSet: '10' });
    assert.equal(check(saved).status, 'met');
    assert.match(check(saved).note, /saved 4-piece/);
    const optOut = recommendedProfile(a, emptyProfile());
    assert.equal(check(optOut).status, 'missing');
});

test('inventory profiles are one stable object per snapshot', () => {
    const agents = [agent(1491), agent(1261)];
    const snapshot = { uid: 'memo', completedAt: 'test', agents };
    const profiles = recommendedProfiles(snapshot);
    assert.equal(recommendedProfiles(snapshot), profiles);
    assert.deepEqual(profiles[1491], recommendedProfile(agents[0]));
    assert.notEqual(recommendedProfiles({ ...snapshot }), profiles);
});
