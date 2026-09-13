import assert from 'node:assert/strict';
import test from 'node:test';
import { effectCaps, scoringCap } from '../src/caps.ts';
import { evaluate, statScore } from '../src/optimizer.ts';
import { allocate } from '../src/search.ts';

const agent = (id, text, rank = 0) => ({
    id,
    rank,
    name: String(id),
    skills: [{ type: 5, level: 7, items: [{ title: 'Core', text }] }],
    properties: [],
    discs: [],
});
const profile = (stat) => ({
    rules: { [stat]: { weight: 1, minimum: null, cap: null, afterCap: 0 } },
    mains: {},
    fourSet: '',
    twoSet: '',
});
const sunnaText =
    "equal to 30% of Sunna's initial ATK, up to a maximum of 1050 ATK";

test('Sigrid crit target uses the imported Core bonus and can be disabled', () => {
    const a = agent(
        1591,
        "Activating or refreshing [Aerial Patrol Spear] increases Sigrid's CRIT Rate by 66% for 8s.",
    );
    const p = profile(5);
    assert.equal(effectCaps(a)[0].threshold, 34);
    assert.equal(statScore(a, p, 5, 34), statScore(a, p, 5, 80));
    assert.equal(
        effectCaps(agent(1591, "increases Sigrid's CRIT Rate by 33%"))[0]
            .threshold,
        67,
    );
    assert.equal(effectCaps(agent(1591, 'changed wording'))[0].threshold, null);
    p.effectCaps = { 5: { enabled: false, afterCap: 0, combatBonus: null } };
    assert.equal(statScore(a, p, 5, 80), 80);
});

test('thresholds derive from imported skill values, not fixed max-level assumptions', () => {
    assert.equal(effectCaps(agent(1491, sunnaText))[0].threshold, 3500);
    assert.equal(
        effectCaps(agent(1491, sunnaText.replace('1050', '525')))[0].threshold,
        1750,
    );
    assert.equal(
        effectCaps(
            agent(1131, 'increased by 12.5% of her initial ATK, up to 500'),
        )[0].threshold,
        4000,
    );
    assert.ok(
        Math.abs(
            effectCaps(
                agent(
                    1151,
                    "ATK increases by 17% of Lucy's initial ATK + 60, up to a maximum of 600",
                ),
            )[0].threshold -
                54000 / 17,
        ) < 1e-8,
    );
    assert.equal(
        effectCaps(agent(1491, 'new unsupported wording'))[0].threshold,
        null,
    );
    assert.deepEqual(effectCaps(agent(9999, sunnaText)), []);
});

test('Astra Mindscape 2 adjusts both scaling and ceiling, or fails closed', () => {
    const a = agent(
        1311,
        "equal to 35% of Astra Yao's initial ATK, up to a maximum of 1200",
        2,
    );
    assert.equal(effectCaps(a)[0].threshold, null);
    const b = {
        ...a,
        ranks: [
            {
                position: 2,
                desc: 'further increased by 19%, with an increased maximum of 400.',
            },
        ],
    };
    assert.ok(Math.abs(effectCaps(b)[0].threshold - 160000 / 54) < 1e-8);
});

test('Pan Yinhu uses the imported buff ratio rather than an endgame guide threshold', () => {
    const a = agent(
        1421,
        "Sheer Force boost equal to 12% of Pan Yinhu's initial ATK and lasts for 25s. The Sheer Force provided by this effect cannot exceed 540 points.",
    );
    assert.equal(effectCaps(a)[0].threshold, 4500);
    assert.equal(
        effectCaps(agent(1421, 'unsupported wording'))[0].threshold,
        null,
    );
});

test('Remielle needs an explicit team and never infers it from allocation order', () => {
    const a = agent(
        1581,
        "equal to 6%/12%/40% of Remielle's initial ATK, up to a maximum increase of 1600",
    );
    assert.equal(effectCaps(a)[0].threshold, null);
    assert.equal(effectCaps(a, { anomalyTeamSize: 3 })[0].threshold, 4000);
    assert.ok(
        Math.abs(
            effectCaps(a, { anomalyTeamSize: 2 })[0].threshold - 160000 / 12,
        ) < 1e-8,
    );
});

test('automatic support caps, opt-out, residual value and manual overrides share one scoring rule', () => {
    const a = agent(1491, sunnaText),
        p = profile(2);
    assert.equal(statScore(a, p, 2, 3600), 3500);
    assert.equal(statScore(a, p, 2, 3400), 3400);
    p.effectCaps = { 2: { enabled: true, afterCap: 0.25, combatBonus: null } };
    assert.equal(statScore(a, p, 2, 3600), 3525);
    p.effectCaps[2].enabled = false;
    assert.equal(statScore(a, p, 2, 3600), 3600);
    p.rules[2].cap = 3000;
    p.rules[2].afterCap = 0.5;
    assert.equal(statScore(a, p, 2, 3600), 3300);
});

test('combat caps require explicit bonuses; Jane AP retains value above her conversion cap', () => {
    const a = agent(
        1261,
        'Anomaly Proficiency exceeds 120, each extra point raises her ATK by 2, up to a maximum of 600',
    );
    const cap = effectCaps(a)[0],
        p = profile(8);
    assert.equal(cap.threshold, 420);
    assert.equal(scoringCap(cap, p), null);
    assert.equal(statScore(a, p, 8, 500), 500);
    p.effectCaps = { 8: { enabled: true, afterCap: 1, combatBonus: 60 } };
    assert.equal(scoringCap(cap, p), 360);
    assert.equal(statScore(a, p, 8, 500), 500);
    const y = agent(
        1411,
        "When Yuzuha's Anomaly Mastery is at 200, she grants the full buff effect",
    );
    const yp = profile(7);
    yp.effectCaps = { 7: { enabled: true, afterCap: 0, combatBonus: 30 } };
    assert.equal(statScore(y, yp, 7, 190), 170);
});

test('Dialyn conversion can value initial CR above 100 at low Core levels', () => {
    const a = agent(
        1481,
        'initial CRIT Rate surpasses 50%, her Impact increases by 1.4 for each additional 1%, up to a maximum increase of 100',
    );
    assert.equal(statScore(a, profile(5), 5, 110), 110);
    assert.equal(statScore(agent(1, ''), profile(5), 5, 110), 100);
});

test('joint allocation gives excess capped ATK to another Agent without lowering the capped buff', () => {
    const set = {
        id: 10,
        name: 'Set A',
        two_piece_description: 'ATK +10%',
        four_piece_description: 'Same',
    };
    const make = (id, atk, flat, text) => ({
        ...agent(id, text),
        properties: [{ type: 2, value: '1000', final: String(atk) }],
        discs: Array.from({ length: 6 }, (_, i) => ({
            id: 100 + i,
            position: i + 1,
            main_properties: [{ type: 12103, name: 'ATK', value: '0' }],
            properties: [{ type: 12103, name: 'ATK', value: String(flat) }],
            set_effect: set,
        })),
    });
    const sunna = make(1491, 3600, 100, sunnaText),
        dps = make(1, 3000, 0, '');
    const snapshot = { uid: '123', completedAt: 'test', agents: [sunna, dps] };
    const settings = {
        version: 1,
        profiles: { 1491: profile(2), 1: profile(2) },
        lockedAgents: [],
        lockedDiscs: [],
        discSnapshot: '',
    };
    const request = {
        snapshot,
        settings,
        order: [1491, 1],
        mode: 'weighted',
        agentWeights: { 1491: 20, 1: 1 },
        allowDonors: false,
    };
    const r = allocate(request);
    assert.equal(r.complete, true);
    assert.equal(r.global.exact, true);
    assert.equal(
        r.assignments[1].filter((k) => k.startsWith('1491:')).length,
        1,
    );
    assert.equal(
        r.results.find((r) => r.agentId === 1491).builds[0].score,
        3500,
    );
    assert.equal(r.results.find((r) => r.agentId === 1).builds[0].score, 3100);
    settings.profiles[1491].effectCaps = {
        2: { enabled: false, afterCap: 0, combatBonus: null },
    };
    const uncapped = allocate(request);
    assert.equal(
        uncapped.assignments[1].filter((k) => k.startsWith('1491:')).length,
        0,
    );
});

test('minimum constraints use actual stats even when the score is capped', () => {
    const a = agent(1491, sunnaText);
    a.properties = [{ type: 2, value: '1000', final: '3600' }];
    a.discs = Array.from({ length: 6 }, (_, i) => ({
        position: i + 1,
        main_properties: [],
        properties: [],
        set_effect: { id: 10, name: 'A', two_piece_description: 'ATK +10%' },
    }));
    const p = profile(2);
    p.rules[2].minimum = 3550;
    const result = evaluate(a, a.discs, p);
    assert.equal(result.valid, true);
    assert.equal(result.score, 3500);
});
