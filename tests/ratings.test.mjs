import assert from 'node:assert/strict';
import test from 'node:test';
import { buildReadiness, discQuality, ratingWeights } from '../src/ratings.ts';

const agent = (overrides = {}) => ({
    id: 1,
    name: 'Test',
    discs: [],
    properties: [],
    skills: [],
    recommendations: {
        stats: [
            { type: 12102 },
            { type: 12103 },
            { type: 31203 },
            { type: 23203 },
        ],
    },
    w_engine: { name: 'Engine', level: 60 },
    ...overrides,
});
const profile = (ratingWeights) => ({
    rules: {},
    mains: {},
    fourSet: '',
    twoSet: '',
    ...(ratingWeights ? { ratingWeights } : {}),
});
const disc = (
    stats = [
        [12102, 6],
        [31203, 1],
        [12103, 1],
        [23203, 1],
    ],
    overrides = {},
) => ({
    position: 1,
    rarity: 'S',
    level: 15,
    main_properties: [{ type: 11103 }],
    properties: stats.map(([type, rolls]) => ({
        type,
        rolls,
        name: String(type),
    })),
    set_effect: { id: 10 },
    ...overrides,
});

test('recommended defaults distinguish flat stats; custom zeros replace them', () => {
    const a = agent();
    assert.equal(ratingWeights(a)[12102], 1);
    assert.equal(ratingWeights(a)[12103], 0.25);
    assert.equal(ratingWeights(a)[23203], 0.5);
    assert.equal(ratingWeights(a)[20103], 0);
    assert.deepEqual(ratingWeights(a, profile({ 12102: 0 })), { 12102: 0 });
    assert.equal(discQuality(a, disc(), profile({ 12102: 0 })).score, null);
    assert.equal(
        discQuality(agent({ recommendations: undefined }), disc()).score,
        null,
    );
});

test('legal best scores 100 and main-stat exclusions change the denominator', () => {
    const a = agent();
    assert.equal(discQuality(a, disc()).score, 100);
    const p = profile({ 20103: 1, 21103: 1, 12102: 0.75, 12103: 0.25 });
    const d = disc(
        [
            [21103, 6],
            [12102, 1],
            [12103, 1],
            [31203, 1],
        ],
        { position: 4, main_properties: [{ type: 20103 }] },
    );
    const r = discQuality(a, d, p);
    assert.equal(r.ceiling, 7);
    assert.equal(r.score, 100);
    assert.equal(r.grade, 'S');
});

test('three-substat starts have one fewer roll; high roll quality does not certify main-stat fit', () => {
    const d = disc([
        [12102, 5],
        [31203, 1],
        [12103, 1],
        [23203, 1],
    ]);
    const p = profile();
    p.mains[1] = '99999';
    const r = discQuality(agent(), d, p);
    assert.ok(Math.abs(r.score - (100 * 6.75) / 7.75) < 1e-8);
});

test('missing or impossible rolls and unsupported rarities are unrated', () => {
    for (const d of [
        disc(undefined, { main_properties: [] }),
        disc(undefined, { rarity: 'A' }),
        disc([
            [12102, 7],
            [31203, 1],
            [12103, 1],
            [23203, 1],
        ]),
        disc([
            [12102, undefined],
            [31203, 1],
            [12103, 1],
            [23203, 1],
        ]),
        disc([
            [12102, 6],
            [12102, 1],
            [12103, 1],
            [23203, 1],
        ]),
        disc([
            [12102, 1],
            [31203, 1],
            [12103, 1],
            [23203, 1],
        ]),
        disc([
            [11103, 6],
            [31203, 1],
            [12103, 1],
            [23203, 1],
        ]),
    ]) {
        assert.equal(discQuality(agent(), d).score, null);
    }
});

test('unfinished discs have a current score and milestones but no final grade', () => {
    const r = discQuality(
        agent(),
        disc(
            [
                [12102, 1],
                [31203, 1],
                [12103, 1],
            ],
            { level: 0 },
        ),
    );
    assert.ok(r.score > 0);
    assert.equal(r.grade, null);
    assert.equal(r.remaining, 5);
});

test('known zero quality is distinct from unavailable recommendations', () => {
    const d = disc([
        [13102, 6],
        [20103, 1],
        [21103, 1],
        [11102, 1],
    ]);
    assert.equal(discQuality(agent(), d).score, 0);
    assert.equal(discQuality(agent(), d).grade, 'D');
});

test('readiness never infers main-stat or set requirements from currently equipped gear', () => {
    const a = agent({
        discs: Array.from({ length: 6 }, (_, i) =>
            disc(undefined, { position: i + 1 }),
        ),
    });
    const checks = buildReadiness(a);
    assert.equal(checks.filter((c) => c.status === 'unknown').length, 4);
    const p = profile();
    p.fourSet = '10';
    p.twoSet = '11';
    p.mains[4] = '20103';
    const configured = buildReadiness(a, p);
    assert.equal(
        configured.find((c) => c.label === 'Set requirements').status,
        'missing',
    );
    assert.equal(
        configured.find((c) => c.label === 'Slot 4 main stat').status,
        'missing',
    );
    p.twoSet = '10';
    assert.equal(
        buildReadiness(a, p).find((c) => c.label === 'Set requirements').status,
        'met',
    );
});

test('readiness matches guide 4-piece sets apart from apostrophe typography', () => {
    const readiness = (name) =>
        buildReadiness(
            agent({
                discs: Array.from({ length: 6 }, (_, i) =>
                    disc(undefined, {
                        position: i + 1,
                        set_effect: { id: i < 4 ? 10 : 11, name },
                    }),
                ),
            }),
            {
                ...profile(),
                guidance: { mains: {}, sets: ["Phaethon's Melody"] },
            },
        ).find((c) => c.label === 'Set requirements').status;
    assert.equal(readiness('Phaethonʼs Melody'), 'met');
    assert.equal(readiness('Phaethon＇s Melody'), 'met');
    assert.equal(readiness('Phaethon’s Melody'), 'met');
    assert.equal(readiness('Phaethons Melody'), 'missing');
});

test("Sunna cap readiness saturates without lowering the disc's reusable quality", () => {
    const make = (atk) =>
        agent({
            id: 1491,
            properties: [{ type: 2, name: 'ATK', final: String(atk) }],
            skills: [
                {
                    items: [
                        {
                            text: "equal to 30% of Sunna's initial ATK, up to a maximum of 1050 ATK",
                        },
                    ],
                },
            ],
        });
    assert.equal(buildReadiness(make(3554)).at(-1).status, 'met');
    assert.equal(buildReadiness(make(3499)).at(-1).status, 'missing');
    assert.equal(
        discQuality(make(3554), disc()).score,
        discQuality(make(3499), disc()).score,
    );
});

test('combat assumptions and unresolved team context stay unknown until supplied', () => {
    const a = agent({
        id: 1411,
        properties: [{ type: 7, name: 'AM', final: '170' }],
        skills: [
            {
                items: [
                    {
                        text: "When Yuzuha's Anomaly Mastery is at 200, she grants the full buff effect",
                    },
                ],
            },
        ],
    });
    assert.equal(buildReadiness(a).at(-1).status, 'unknown');
    const p = {
        ...profile(),
        effectCaps: { 7: { enabled: true, afterCap: 0, combatBonus: 30 } },
    };
    assert.equal(buildReadiness(a, p).at(-1).status, 'met');
    p.effectCaps[7].combatBonus = 0;
    assert.equal(buildReadiness(a, p).at(-1).status, 'missing');
    p.rules[7] = { weight: 0, minimum: 180, cap: null, afterCap: 0 };
    assert.equal(
        buildReadiness(a, p).find((c) => c.label === 'AM minimum').status,
        'missing',
    );
});

test('grades band the displayed score, not float noise below a boundary', () => {
    const weights = { 12102: 0.1, 31203: 0.1, 12103: 0.35, 23203: 0.2 };
    const d = disc([
        [12102, 5],
        [31203, 2],
        [12103, 1],
        [23203, 1],
    ]);
    const rating = discQuality(agent(), d, profile(weights));
    assert.ok(rating.score < 50 && rating.score > 49.99); // 1.25 / 2.5 in floats
    assert.equal(rating.grade, 'B');
});
