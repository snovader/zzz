import { expect, test } from 'hypotes';
import type { Profile } from '../src/optimizer.ts';
import { buildReadiness, discQuality, ratingWeights, type ReadinessCheck } from '../src/ratings.ts';
import type { Guidance } from '../src/recommendations.ts';
import type { Agent, Disc } from '../src/types.ts';

// The fixtures hold only the fields that the ratings read
const agent = (overrides: Record<string, unknown> = {}): Agent =>
    ({
        id: 1,
        name: 'Test',
        discs: [],
        properties: [],
        skills: [],
        recommendations: {
            stats: [{ type: 12102 }, { type: 12103 }, { type: 31203 }, { type: 23203 }]
        },
        w_engine: { name: 'Engine', level: 60 },
        ...overrides
    }) as unknown as Agent;
const profile = (weights?: Record<string, number>): Profile => ({
    rules: {},
    mains: {},
    fourSet: '',
    twoSet: '',
    ...(weights ? { ratingWeights: weights } : {})
});
const disc = (
    stats: Array<[type: number, rolls: number | undefined]> = [
        [12102, 6],
        [31203, 1],
        [12103, 1],
        [23203, 1]
    ],
    overrides: Record<string, unknown> = {}
): Disc =>
    ({
        position: 1,
        rarity: 'S',
        level: 15,
        main_properties: [{ type: 11103 }],
        properties: stats.map(([type, rolls]) => ({
            type,
            rolls,
            name: String(type)
        })),
        set_effect: { id: 10 },
        ...overrides
    }) as unknown as Disc;

test('recommended defaults distinguish flat stats; custom zeros replace them', () => {
    const a = agent();
    expect(ratingWeights(a)[12102]).toBe(1);
    expect(ratingWeights(a)[12103]).toBe(0.25);
    expect(ratingWeights(a)[23203]).toBe(0.5);
    expect(ratingWeights(a)[20103]).toBe(0);
    expect(ratingWeights(a, profile({ 12102: 0 }))).toStrictEqual({ 12102: 0 });
    expect(discQuality(a, disc(), profile({ 12102: 0 })).score).toBeNull();
    expect(discQuality(agent({ recommendations: undefined }), disc()).score).toBeNull();
});

test('legal best scores 100 and main-stat exclusions change the denominator', () => {
    const a = agent();
    expect(discQuality(a, disc()).score).toBe(100);
    const p = profile({ 20103: 1, 21103: 1, 12102: 0.75, 12103: 0.25 });
    const d = disc(
        [
            [21103, 6],
            [12102, 1],
            [12103, 1],
            [31203, 1]
        ],
        { position: 4, main_properties: [{ type: 20103 }] }
    );
    const r = discQuality(a, d, p);
    expect(r.ceiling).toBe(7);
    expect(r.score).toBe(100);
    expect(r.grade).toBe('S');
});

test('three-substat starts have one fewer roll; high roll quality does not certify main-stat fit', () => {
    const d = disc([
        [12102, 5],
        [31203, 1],
        [12103, 1],
        [23203, 1]
    ]);
    const p = profile();
    p.mains[1] = '99999';
    const r = discQuality(agent(), d, p);
    expect(r.score).toBeCloseTo((100 * 6.75) / 7.75, 8);
});

test('missing or impossible rolls and unsupported rarities are unrated', () => {
    for (const d of [
        disc(undefined, { main_properties: [] }),
        disc(undefined, { rarity: 'A' }),
        disc([
            [12102, 7],
            [31203, 1],
            [12103, 1],
            [23203, 1]
        ]),
        disc([
            [12102, undefined],
            [31203, 1],
            [12103, 1],
            [23203, 1]
        ]),
        disc([
            [12102, 6],
            [12102, 1],
            [12103, 1],
            [23203, 1]
        ]),
        disc([
            [12102, 1],
            [31203, 1],
            [12103, 1],
            [23203, 1]
        ]),
        disc([
            [11103, 6],
            [31203, 1],
            [12103, 1],
            [23203, 1]
        ])
    ]) {
        expect(discQuality(agent(), d).score).toBeNull();
    }
});

test('unfinished discs have a current score and milestones but no final grade', () => {
    const r = discQuality(
        agent(),
        disc(
            [
                [12102, 1],
                [31203, 1],
                [12103, 1]
            ],
            { level: 0 }
        )
    );
    expect(r.score).toBeGreaterThan(0);
    expect(r.grade).toBeNull();
    expect(r.remaining).toBe(5);
});

test('known zero quality is distinct from unavailable recommendations', () => {
    const d = disc([
        [13102, 6],
        [20103, 1],
        [21103, 1],
        [11102, 1]
    ]);
    expect(discQuality(agent(), d).score).toBe(0);
    expect(discQuality(agent(), d).grade).toBe('D');
});

test('readiness never infers main-stat or set requirements from currently equipped gear', () => {
    const a = agent({
        discs: Array.from({ length: 6 }, (_, i) => disc(undefined, { position: i + 1 }))
    });
    const checks = buildReadiness(a);
    expect(checks.filter(c => c.status === 'unknown')).toHaveLength(4);
    const p = profile();
    p.fourSet = '10';
    p.twoSet = '11';
    p.mains[4] = '20103';
    const configured = buildReadiness(a, p);
    expect(configured.find(c => c.label === 'Set requirements')?.status).toBe('missing');
    expect(configured.find(c => c.label === 'Slot 4 main stat')?.status).toBe('missing');
    p.twoSet = '10';
    expect(buildReadiness(a, p).find(c => c.label === 'Set requirements')?.status).toBe('met');
});

test('readiness matches guide 4-piece sets apart from apostrophe typography', () => {
    const readiness = (name: string): ReadinessCheck['status'] | undefined =>
        buildReadiness(
            agent({
                discs: Array.from({ length: 6 }, (_, i) =>
                    disc(undefined, {
                        position: i + 1,
                        set_effect: { id: i < 4 ? 10 : 11, name }
                    })
                )
            }),
            {
                ...profile(),
                guidance: {
                    mains: {},
                    sets: ["Phaethon's Melody"]
                } as Guidance
            }
        ).find(c => c.label === 'Set requirements')?.status;
    expect(readiness('Phaethonʼs Melody')).toBe('met');
    expect(readiness('Phaethon＇s Melody')).toBe('met');
    expect(readiness('Phaethon’s Melody')).toBe('met');
    expect(readiness('Phaethons Melody')).toBe('missing');
});

test("Sunna cap readiness saturates without lowering the disc's reusable quality", () => {
    const make = (atk: number): Agent =>
        agent({
            id: 1491,
            properties: [{ type: 2, name: 'ATK', final: String(atk) }],
            skills: [
                {
                    items: [
                        {
                            text: "equal to 30% of Sunna's initial ATK, up to a maximum of 1050 ATK"
                        }
                    ]
                }
            ]
        });
    expect(buildReadiness(make(3554)).at(-1)?.status).toBe('met');
    expect(buildReadiness(make(3499)).at(-1)?.status).toBe('missing');
    expect(discQuality(make(3554), disc()).score).toBe(discQuality(make(3499), disc()).score);
});

test('combat assumptions and unresolved team context stay unknown until supplied', () => {
    const a = agent({
        id: 1411,
        properties: [{ type: 7, name: 'AM', final: '170' }],
        skills: [
            {
                items: [
                    {
                        text: "When Yuzuha's Anomaly Mastery is at 200, she grants the full buff effect"
                    }
                ]
            }
        ]
    });
    expect(buildReadiness(a).at(-1)?.status).toBe('unknown');
    const p = {
        ...profile(),
        effectCaps: { 7: { enabled: true, afterCap: 0, combatBonus: 30 } }
    };
    expect(buildReadiness(a, p).at(-1)?.status).toBe('met');
    p.effectCaps[7].combatBonus = 0;
    expect(buildReadiness(a, p).at(-1)?.status).toBe('missing');
    p.rules[7] = { weight: 0, minimum: 180, cap: null, afterCap: 0 };
    expect(buildReadiness(a, p).find(c => c.label === 'AM minimum')?.status).toBe('missing');
});

test('grades band the displayed score, not float noise below a boundary', () => {
    const weights = { 12102: 0.1, 31203: 0.1, 12103: 0.35, 23203: 0.2 };
    const d = disc([
        [12102, 5],
        [31203, 2],
        [12103, 1],
        [23203, 1]
    ]);
    const rating = discQuality(agent(), d, profile(weights));
    // 1.25 / 2.5 in floats
    const { score } = rating;
    expect(score != null && score < 50 && score > 49.99).toBeTruthy();
    expect(rating.grade).toBe('B');
});
