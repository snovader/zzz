import assert from 'node:assert/strict';
import test from 'node:test';
import { emptySettings, metrics } from '../src/optimizer.ts';
import {
    distribution,
    suggestUpgrades,
    upgradeOutcomes,
    upgradeValidation,
} from '../src/upgrade-potential.ts';

const sub = (type, value, rolls = 1) => ({
    type,
    name: String(type),
    value,
    rolls,
});
const disc = (extra = {}) => ({
    id: 1,
    name: 'Test [1]',
    icon: '',
    rarity: 'S',
    position: 1,
    level: 0,
    main_properties: [sub(11103, '550')],
    properties: [sub(12102, '3%'), sub(20103, '2.4%'), sub(21103, '4.8%')],
    set_effect: {
        id: 10,
        name: 'Test',
        two_piece_description: 'ATK +10%',
        four_piece_description: '',
    },
    ...extra,
});
const sumProbability = (outcomes) =>
    outcomes.reduce((s, o) => s + o.probability, 0);

test('three-stat reveal excludes the main and existing stats and conserves probability', () => {
    const input = disc();
    const before = structuredClone(input);
    const reveal = upgradeOutcomes(input, 3);
    assert.equal(reveal.length, 6);
    assert.ok(Math.abs(sumProbability(reveal) - 1) < 1e-10);
    for (const { disc: next, probability } of reveal) {
        assert.equal(probability, 1 / 6);
        assert.equal(next.main_properties[0].value, '880');
        assert.equal(next.properties.length, 4);
        assert.ok(next.properties.every((s) => s.rolls === 1));
        assert.ok(
            ![11103, 12102, 20103, 21103].includes(next.properties[3].type),
        );
        assert.equal(upgradeValidation(next), null);
    }
    assert.deepEqual(input, before);
    const finishes = upgradeOutcomes(input);
    assert.ok(Math.abs(sumProbability(finishes) - 1) < 1e-10);
    assert.ok(
        finishes.every(
            (o) => o.disc.properties.reduce((s, p) => s + p.rolls, 0) === 8,
        ),
    );
    assert.ok(
        finishes.every((o) =>
            o.disc.properties.every((s) => s.upgrades === undefined),
        ),
    );
});

test('four-stat starts have five improvements and merged outcomes have multinomial probabilities', () => {
    const input = disc({ properties: [...disc().properties, sub(23203, '9')] });
    const atSix = upgradeOutcomes(input, 6);
    assert.equal(atSix.length, 10);
    assert.equal(
        atSix.find((o) => o.disc.properties[0].rolls === 3).probability,
        1 / 16,
    );
    assert.equal(
        atSix.find(
            (o) =>
                o.disc.properties[0].rolls === 2 &&
                o.disc.properties[1].rolls === 2,
        ).probability,
        2 / 16,
    );
    const finishes = upgradeOutcomes(input);
    assert.ok(Math.abs(sumProbability(finishes) - 1) < 1e-10);
    assert.ok(
        finishes.every(
            (o) => o.disc.properties.reduce((s, p) => s + p.rolls, 0) === 9,
        ),
    );
    assert.ok(
        finishes.every((o) => o.disc.main_properties[0].value === '2200'),
    );
    assert.ok(finishes.every((o) => upgradeValidation(o.disc) === null));
});

test('intermediate levels consume only future milestones; invalid observations fail closed', () => {
    const fractional = disc({
        position: 3,
        level: 3,
        main_properties: [sub(13103, '73')],
        properties: [...disc().properties, sub(23203, '9')],
    });
    assert.equal(upgradeValidation(fractional), null);
    assert.equal(
        upgradeOutcomes(fractional, 6)[0].disc.main_properties[0].value,
        '101',
    );
    const atThree = upgradeOutcomes(disc(), 3)[0].disc;
    const atFour = {
        ...atThree,
        level: 4,
        main_properties: [sub(11103, '990')],
    };
    assert.equal(upgradeOutcomes(atFour, 6).length, 4);
    assert.equal(upgradeOutcomes(atFour, 5).length, 1);
    const maxed = upgradeOutcomes(atFour)[0].disc;
    assert.equal(upgradeOutcomes(maxed).length, 1);
    for (const bad of [
        disc({ rarity: 'A' }),
        disc({ level: 3 }),
        disc({ main_properties: [sub(11103, '1')] }),
        disc({
            properties: [sub(11103, '112'), ...disc().properties.slice(1)],
        }),
        disc({
            properties: [
                sub(12102, '3%', undefined),
                ...disc().properties.slice(1),
            ].map((s) => ({ ...s, rolls: undefined })),
        }),
        disc({ properties: [sub(12102, '3'), ...disc().properties.slice(1)] }),
    ])
        assert.throws(() => upgradeOutcomes(bad));
    assert.throws(() => upgradeOutcomes(atFour, 3));
});

function request() {
    const slots = [11103, 12103, 13103, 11102, 11102, 11102];
    const values = ['550', '79', '46', '7.5%', '7.5%', '7.5%'];
    const equipped = slots.map((type, i) =>
        disc({ position: i + 1, main_properties: [sub(type, values[i])] }),
    );
    const agent = {
        id: 99999,
        name: 'Test Agent',
        discs: equipped,
        skills: [],
        properties: metrics.map(([type]) => ({
            type,
            name: String(type),
            value: '1000',
            final: '2000',
        })),
        recommendations: { stats: [{ type: 12102, name: 'ATK' }] },
    };
    return {
        selected: [agent.id],
        allowDonors: false,
        snapshot: {
            uid: 'test',
            completedAt: 'test',
            agents: [agent],
            discInventory: {
                items: [
                    { physicalId: 'copy-a', disc: disc(), equipped: null },
                    { physicalId: 'copy-b', disc: disc(), equipped: null },
                ],
            },
        },
        settings: {
            ...emptySettings(),
            profiles: {
                [agent.id]: {
                    rules: {
                        ...Object.fromEntries(
                            metrics.map(([id]) => [
                                id,
                                {
                                    weight: 0,
                                    minimum: null,
                                    cap: null,
                                    afterCap: 0,
                                },
                            ]),
                        ),
                        1: { weight: 1, minimum: null, cap: null, afterCap: 0 },
                    },
                    mains: {},
                    fourSet: '10',
                    twoSet: '',
                    ratingWeights: { 12102: 1 },
                },
            },
        },
    };
}

test('guaranteed main growth, distinct copies and partial observations stay separate from inventory', () => {
    const input = request();
    const before = structuredClone(input);
    const result = suggestUpgrades(input);
    const copies = result.suggestions.filter((s) =>
        s.key.startsWith('physical:'),
    );
    assert.equal(copies.length, 2);
    assert.ok(
        copies.every(
            (s) =>
                Math.abs(s.chance - 1) < 1e-10 && s.action === 'Finish to +15',
        ),
    );
    assert.ok(copies.every((s) => s.nextLevel === 15 && s.expectedGain > 0));
    assert.ok(copies.every((s) => s.reveal.length === 6));
    assert.deepEqual(input, before);
});

test('caps remove upgrade value and missing totals remain unknown instead of zero', () => {
    const capped = request();
    capped.settings.profiles[99999].rules[1].cap = 2000;
    const results = suggestUpgrades(capped).suggestions;
    assert.ok(results.length > 0);
    assert.ok(
        results.every((s) => s.chance === 0 && s.action === 'Low priority'),
    );
    const missing = request();
    missing.snapshot.agents[0].properties.find((p) => p.type === 1).final =
        undefined;
    const unknown = suggestUpgrades(missing).suggestions;
    assert.ok(unknown.length > 0);
    assert.ok(
        unknown.every((s) => s.chance === null && s.expectedGain === null),
    );
});

test('the reference includes better unequipped discs, not just the equipped slot', () => {
    const input = request();
    input.snapshot.discInventory.items.push({
        physicalId: 'strong-finished',
        equipped: null,
        disc: disc({
            level: 15,
            main_properties: [sub(11103, '2200')],
            properties: [sub(11102, '18%', 6), ...disc().properties],
        }),
    });
    const copies = suggestUpgrades(input).suggestions.filter((s) =>
        s.key.startsWith('physical:'),
    );
    assert.equal(copies.length, 2);
    assert.ok(copies.every((s) => s.chance === 0));
});

test('protections, donor opt-in, requirements and unsupported data constrain suggestions', () => {
    const locked = request();
    locked.settings.lockedAgents = [99999];
    assert.equal(suggestUpgrades(locked).suggestions.length, 0);
    const physical = request();
    physical.snapshot.discInventory.items[0].equipped = {
        agentId: 99999,
        slot: 1,
    };
    physical.settings.discSnapshot = 'test:test';
    physical.settings.lockedDiscs = ['physical:copy-a'];
    assert.ok(
        suggestUpgrades(physical).suggestions.every(
            (s) => s.disc.position !== 1,
        ),
    );
    const donor = request();
    donor.snapshot.agents.push({
        ...donor.snapshot.agents[0],
        id: 99998,
        name: 'Donor',
        discs: [disc()],
    });
    assert.ok(
        suggestUpgrades(donor).suggestions.every((s) => s.wearer !== 'Donor'),
    );
    donor.allowDonors = true;
    assert.ok(
        suggestUpgrades(donor).suggestions.some((s) => s.wearer === 'Donor'),
    );
    const requirements = request();
    requirements.settings.profiles[99999].mains[1] = '12103';
    assert.ok(
        suggestUpgrades(requirements).suggestions.every(
            (s) => s.disc.position !== 1,
        ),
    );
    const invalid = request();
    invalid.snapshot.discInventory.items[0].disc = disc({ level: 3 });
    assert.equal(suggestUpgrades(invalid).skipped, 1);
});

test('a disc that would break the reference sets is left out, not sent to review', () => {
    const twoPiece = {
        id: 20,
        name: 'Two-piece',
        two_piece_description: 'HP +10%',
        four_piece_description: '',
    };
    // Saved 4pc A + 2pc B requirements, and none (the 4-piece bonus still changes).
    for (const [fourSet, twoSet] of [
        ['10', '20'],
        ['', ''],
    ]) {
        const input = request();
        Object.assign(input.settings.profiles[99999], { fourSet, twoSet });
        for (const equipped of input.snapshot.agents[0].discs.slice(4))
            equipped.set_effect = twoPiece;
        input.snapshot.discInventory.items = [
            {
                physicalId: 'breaks-four',
                disc: disc({ set_effect: twoPiece }),
                equipped: null,
            },
            {
                physicalId: 'fills-two',
                disc: disc({
                    position: 5,
                    main_properties: [sub(11102, '7.5%')],
                    set_effect: twoPiece,
                }),
                equipped: null,
            },
        ];
        const result = suggestUpgrades(input);
        const keys = result.suggestions.map((s) => s.key);
        assert.ok(!keys.includes('physical:breaks-four'));
        assert.ok(keys.includes('physical:fills-two'));
        assert.ok(
            result.suggestions.every(
                (s) => s.chance !== null && s.action !== 'Review potential',
            ),
        );
        assert.deepEqual(
            result.notes.filter((note) => note.includes('left out')),
            [
                "Test Agent: 1 disc left out because, with the reference's other five slots fixed, the set or main stat would break a requirement or change an active 4-piece bonus.",
            ],
        );
    }
});

test('weighted distribution separates expectation, central interval and extreme upside', () => {
    assert.deepEqual(
        distribution([
            { value: 0, probability: 0.1 },
            { value: 50, probability: 0.85 },
            { value: 100, probability: 0.05 },
        ]),
        { mean: 47.5, low: 0, high: 50, min: 0, max: 100 },
    );
});
