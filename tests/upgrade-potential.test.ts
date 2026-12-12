import { expect, test } from 'hypotes';
import { emptySettings, metrics } from '../src/optimizer.ts';
import type { Agent, Disc, DiscInventory, PhysicalDisc, Snapshot, Stat } from '../src/types.ts';
import {
    distribution,
    suggestUpgrades,
    upgradeOutcomes,
    upgradeValidation,
    type UpgradeOutcome,
    type UpgradeRequest
} from '../src/upgrade-potential.ts';

// A request whose snapshot has an inventory, which the tests change
interface InventoryRequest extends UpgradeRequest {
    snapshot: Snapshot & { discInventory: DiscInventory };
}

const sub = (type: number, value: string, rolls: number | undefined = 1): Stat => ({
    type,
    name: String(type),
    value,
    rolls
});
const disc = (extra: Partial<Disc> = {}): Disc => ({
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
        four_piece_description: ''
    },
    ...extra
});
const sumProbability = (outcomes: UpgradeOutcome[]): number =>
    outcomes.reduce((s, o) => s + o.probability, 0);

test('three-stat reveal excludes the main and existing stats and conserves probability', () => {
    const input = disc();
    const before = structuredClone(input);
    const reveal = upgradeOutcomes(input, 3);
    expect(reveal).toHaveLength(6);
    expect(Math.abs(sumProbability(reveal) - 1)).toBeLessThan(1e-10);
    for (const { disc: next, probability } of reveal) {
        expect(probability).toBe(1 / 6);
        expect(next.main_properties[0].value).toBe('880');
        expect(next.properties).toHaveLength(4);
        expect(next.properties.every(s => s.rolls === 1)).toBeTruthy();
        expect(![11103, 12102, 20103, 21103].includes(next.properties[3].type)).toBeTruthy();
        expect(upgradeValidation(next)).toBeNull();
    }
    expect(input).toStrictEqual(before);
    const finishes = upgradeOutcomes(input);
    expect(Math.abs(sumProbability(finishes) - 1)).toBeLessThan(1e-10);
    expect(
        finishes.every(
            o => o.disc.properties.reduce((s, p) => s + (p.rolls ?? Number.NaN), 0) === 8
        )
    ).toBeTruthy();
    expect(
        finishes.every(o => o.disc.properties.every(s => s.upgrades === undefined))
    ).toBeTruthy();
});

test('four-stat starts have five improvements and merged outcomes have multinomial probabilities', () => {
    const input = disc({ properties: [...disc().properties, sub(23203, '9')] });
    const atSix = upgradeOutcomes(input, 6);
    expect(atSix).toHaveLength(10);
    expect(atSix.find(o => o.disc.properties[0].rolls === 3)?.probability).toBe(1 / 16);
    expect(
        atSix.find(o => o.disc.properties[0].rolls === 2 && o.disc.properties[1].rolls === 2)
            ?.probability
    ).toBe(2 / 16);
    const finishes = upgradeOutcomes(input);
    expect(Math.abs(sumProbability(finishes) - 1)).toBeLessThan(1e-10);
    expect(
        finishes.every(
            o => o.disc.properties.reduce((s, p) => s + (p.rolls ?? Number.NaN), 0) === 9
        )
    ).toBeTruthy();
    expect(finishes.every(o => o.disc.main_properties[0].value === '2200')).toBeTruthy();
    expect(finishes.every(o => upgradeValidation(o.disc) === null)).toBeTruthy();
});

test('intermediate levels consume only future milestones; invalid observations fail closed', () => {
    const fractional = disc({
        position: 3,
        level: 3,
        main_properties: [sub(13103, '73')],
        properties: [...disc().properties, sub(23203, '9')]
    });
    expect(upgradeValidation(fractional)).toBeNull();
    expect(upgradeOutcomes(fractional, 6)[0].disc.main_properties[0].value).toBe('101');
    const atThree = upgradeOutcomes(disc(), 3)[0].disc;
    const atFour = {
        ...atThree,
        level: 4,
        main_properties: [sub(11103, '990')]
    };
    expect(upgradeOutcomes(atFour, 6)).toHaveLength(4);
    expect(upgradeOutcomes(atFour, 5)).toHaveLength(1);
    const maxed = upgradeOutcomes(atFour)[0].disc;
    expect(upgradeOutcomes(maxed)).toHaveLength(1);
    for (const bad of [
        disc({ rarity: 'A' }),
        disc({ level: 3 }),
        disc({ main_properties: [sub(11103, '1')] }),
        disc({
            properties: [sub(11103, '112'), ...disc().properties.slice(1)]
        }),
        disc({
            properties: [sub(12102, '3%', undefined), ...disc().properties.slice(1)].map(s =>
                Object.assign(s, { rolls: undefined })
            )
        }),
        disc({ properties: [sub(12102, '3'), ...disc().properties.slice(1)] })
    ]) {
        expect(() => upgradeOutcomes(bad)).toThrow(Error);
    }
    expect(() => upgradeOutcomes(atFour, 3)).toThrow('Invalid target level.');
});

// The fixtures below hold only the fields that the suggestions read
const item = (physicalId: string, unequipped: Disc): PhysicalDisc =>
    ({ physicalId, disc: unequipped, equipped: null }) as PhysicalDisc;
function request(): InventoryRequest {
    const slots = [11103, 12103, 13103, 11102, 11102, 11102];
    const values = ['550', '79', '46', '7.5%', '7.5%', '7.5%'];
    const equipped = slots.map((type, i) =>
        disc({ position: i + 1, main_properties: [sub(type, values[i])] })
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
            final: '2000'
        })),
        recommendations: { stats: [{ type: 12102, name: 'ATK' }] }
    } as unknown as Agent;
    return {
        selected: [agent.id],
        allowDonors: false,
        snapshot: {
            uid: 'test',
            completedAt: 'test',
            agents: [agent],
            discInventory: {
                items: [item('copy-a', disc()), item('copy-b', disc())]
            }
        } as InventoryRequest['snapshot'],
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
                                    afterCap: 0
                                }
                            ])
                        ),
                        1: { weight: 1, minimum: null, cap: null, afterCap: 0 }
                    },
                    mains: {},
                    fourSet: '10',
                    twoSet: '',
                    ratingWeights: { 12102: 1 }
                }
            }
        }
    };
}

test('guaranteed main growth, distinct copies and partial observations stay separate from inventory', () => {
    const input = request();
    const before = structuredClone(input);
    const result = suggestUpgrades(input);
    const copies = result.suggestions.filter(s => s.key.startsWith('physical:'));
    expect(copies).toHaveLength(2);
    expect(
        copies.every(
            s => s.chance != null && Math.abs(s.chance - 1) < 1e-10 && s.action === 'Finish to +15'
        )
    ).toBeTruthy();
    expect(
        copies.every(s => s.nextLevel === 15 && s.expectedGain != null && s.expectedGain > 0)
    ).toBeTruthy();
    expect(copies.every(s => s.reveal.length === 6)).toBeTruthy();
    expect(input).toStrictEqual(before);
});

test('caps remove upgrade value and missing totals remain unknown instead of zero', () => {
    const capped = request();
    capped.settings.profiles[99999].rules[1].cap = 2000;
    const results = suggestUpgrades(capped).suggestions;
    expect(results.length).toBeGreaterThan(0);
    expect(results.every(s => s.chance === 0 && s.action === 'Low priority')).toBeTruthy();
    const missing = request();
    const totals = missing.snapshot.agents[0].properties;
    totals[totals.findIndex(p => p.type === 1)].final = undefined;
    const unknown = suggestUpgrades(missing).suggestions;
    expect(unknown.length).toBeGreaterThan(0);
    expect(unknown.every(s => s.chance === null && s.expectedGain === null)).toBeTruthy();
});

test('the reference includes better unequipped discs, not just the equipped slot', () => {
    const input = request();
    input.snapshot.discInventory.items.push(
        item(
            'strong-finished',
            disc({
                level: 15,
                main_properties: [sub(11103, '2200')],
                properties: [sub(11102, '18%', 6), ...disc().properties]
            })
        )
    );
    const copies = suggestUpgrades(input).suggestions.filter(s => s.key.startsWith('physical:'));
    expect(copies).toHaveLength(2);
    expect(copies.every(s => s.chance === 0)).toBeTruthy();
});

test('protections, donor opt-in, requirements and unsupported data constrain suggestions', () => {
    const locked = request();
    locked.settings.lockedAgents = [99999];
    expect(suggestUpgrades(locked).suggestions).toHaveLength(0);
    const physical = request();
    physical.snapshot.discInventory.items[0].equipped = {
        agentId: 99999,
        slot: 1
    } as PhysicalDisc['equipped'];
    physical.settings.discSnapshot = 'test:test';
    physical.settings.lockedDiscs = ['physical:copy-a'];
    expect(suggestUpgrades(physical).suggestions.every(s => s.disc.position !== 1)).toBeTruthy();
    const donor = request();
    donor.snapshot.agents.push({
        ...donor.snapshot.agents[0],
        id: 99998,
        name: 'Donor',
        discs: [disc()]
    });
    expect(suggestUpgrades(donor).suggestions.every(s => s.wearer !== 'Donor')).toBeTruthy();
    donor.allowDonors = true;
    expect(suggestUpgrades(donor).suggestions.some(s => s.wearer === 'Donor')).toBeTruthy();
    const requirements = request();
    requirements.settings.profiles[99999].mains[1] = '12103';
    expect(
        suggestUpgrades(requirements).suggestions.every(s => s.disc.position !== 1)
    ).toBeTruthy();
    const invalid = request();
    invalid.snapshot.discInventory.items[0].disc = disc({ level: 3 });
    expect(suggestUpgrades(invalid).skipped).toBe(1);
});

test('a disc that would break the reference sets is left out, not sent to review', () => {
    const twoPiece = {
        id: 20,
        name: 'Two-piece',
        two_piece_description: 'HP +10%',
        four_piece_description: ''
    };
    // Saved 4pc A + 2pc B requirements, and none (the 4-piece bonus still changes).
    for (const [fourSet, twoSet] of [
        ['10', '20'],
        ['', '']
    ]) {
        const input = request();
        Object.assign(input.settings.profiles[99999], { fourSet, twoSet });
        for (const equipped of input.snapshot.agents[0].discs.slice(4)) {
            equipped.set_effect = twoPiece;
        }
        input.snapshot.discInventory.items = [
            item('breaks-four', disc({ set_effect: twoPiece })),
            item(
                'fills-two',
                disc({
                    position: 5,
                    main_properties: [sub(11102, '7.5%')],
                    set_effect: twoPiece
                })
            )
        ];
        const result = suggestUpgrades(input);
        const keys = new Set(result.suggestions.map(s => s.key));
        expect(!keys.has('physical:breaks-four')).toBeTruthy();
        expect(keys.has('physical:fills-two')).toBeTruthy();
        expect(
            result.suggestions.every(s => s.chance !== null && s.action !== 'Review potential')
        ).toBeTruthy();
        expect(result.notes.filter(note => note.includes('left out'))).toStrictEqual([
            "Test Agent: 1 disc left out because, with the reference's other five slots fixed, the set or main stat would break a requirement or change an active 4-piece bonus."
        ]);
    }
});

test('weighted distribution separates expectation, central interval and extreme upside', () => {
    expect(
        distribution([
            { value: 0, probability: 0.1 },
            { value: 50, probability: 0.85 },
            { value: 100, probability: 0.05 }
        ])
    ).toStrictEqual({ mean: 47.5, low: 0, high: 50, min: 0, max: 100 });
});
