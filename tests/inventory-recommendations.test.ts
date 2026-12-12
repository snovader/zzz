import { expect, test } from 'hypotes';
import { emptyDiscFilters, filterDiscs, inventoryDiscs, type DiscEntry } from '../src/data.ts';
import { inventoryRecommendations, type DiscAgentMatch } from '../src/inventory-recommendations.ts';
import type { Profile } from '../src/optimizer.ts';
import { recommendedProfile, type Guidance } from '../src/recommendations.ts';
import type { Agent, Snapshot, Stat } from '../src/types.ts';

// The fixtures hold only the fields that the recommendations read
const stat = (type: number): Stat => ({
    type,
    name: 'Test stat',
    value: '3%',
    recommended: false
});
const agent = (id = 999999, stats = [stat(12102)]): Agent =>
    ({
        id,
        name: `Agent ${id}`,
        discs: [],
        properties: [],
        skills: [],
        recommendations: { stats }
    }) as unknown as Agent;
const entry = (
    key: string,
    slot: number,
    main: number,
    subs: number[] = [],
    wearer: Agent | null = null
): DiscEntry =>
    ({
        key,
        wearer,
        source: 'android-scan',
        disc: {
            id: 1,
            name: 'Test disc',
            position: slot,
            level: 0,
            rarity: 'S',
            set_effect: { id: 1, name: 'Shockstar Disco' },
            main_properties: [stat(main)],
            properties: subs.map(type => stat(type))
        }
    }) as DiscEntry;
const guidance = {
    source: 'fixture',
    weights: { 12102: 1 },
    sets: ['Shockstar Disco'],
    mains: { 4: [20103, 21103], 5: [31803, 12102, 23103], 6: [12202] }
} as unknown as Guidance;
const profile: Profile = {
    mains: {},
    rules: {},
    fourSet: '',
    twoSet: '',
    guidance
};
const match = (
    entries: DiscEntry[],
    agents = [agent()],
    profiles: Record<string, Profile> = { 999999: profile }
): Map<string, DiscAgentMatch[]> => inventoryRecommendations(entries, agents, profiles);
const matchingKeys = (matches: Map<string, DiscAgentMatch[]>): Set<string> =>
    new Set([...matches].filter(([, agents]) => agents.length).map(([key]) => key));

test('slots 1–3 require a substat with a recommended set; stat types stay exact', () => {
    const entries = [entry('percent', 1, 11103, [12102]), entry('flat', 1, 11103, [12103])];
    // A previous wearer's true/false flags must not decide another agent's match.
    entries[1].disc.properties[0].recommended = true;
    const matches = match(entries);
    expect([...matchingKeys(matches)]).toStrictEqual(['percent']);
    expect(matches.get('percent')?.[0].substats).toHaveLength(1);
    expect(matches.get('percent')?.[0].main).toHaveLength(0);
});

test('all alternatives in slots 4–6 match independently of substats, and never leak across slots', () => {
    for (const [slot, types] of Object.entries(guidance.mains)) {
        for (const type of types) {
            const result = match([entry('main-only', +slot, type, [13103])]).get('main-only');
            expect(result).toHaveLength(1);
            expect(result?.[0].main[0].type).toBe(type);
            expect(result?.[0].substats).toHaveLength(0);
        }
    }
    expect(match([entry('wrong-slot', 6, 23103)]).get('wrong-slot')).toHaveLength(0);
    for (const slot of [1, 2, 3]) {
        const result = match([entry('fixed-main', slot, 12102)]).get('fixed-main');
        expect(result).toHaveLength(0);
    }
});

test('saved slot main requirement overrides alternatives and substats cannot bypass it', () => {
    const profiles = { 999999: { ...profile, mains: { 4: '12102' } } };
    const entries = [
        entry('saved', 4, 12102),
        entry('guide-only', 4, 21103),
        entry('sub', 4, 21103, [12102])
    ];
    expect([...matchingKeys(match(entries, [agent()], profiles))]).toStrictEqual(['saved']);
});

test('slots 4–6 reject an unsuitable or unknown main even with matching substats', () => {
    for (const position of [4, 5, 6]) {
        const entries = [entry('wrong-main', position, 13102, [12102])];
        const matches = match(entries);
        expect(matchingKeys(matches).size).toBe(0);
        expect(
            filterDiscs(
                entries,
                { ...emptyDiscFilters, recommendation: 'without' },
                matchingKeys(matches)
            )
        ).toHaveLength(1);
        const profiles = {
            999999: {
                ...profile,
                guidance: { ...guidance, mains: {} }
            }
        };
        expect(matchingKeys(match(entries, [agent()], profiles)).size).toBe(0);
    }
});

test('Remielle does not match Fire DMG Feathered Fate despite its AP substat', () => {
    const remielle = agent(1581, [stat(12102), stat(31203)]);
    const fire = entry('fire', 5, 31603, [31203]);
    fire.disc.set_effect = {
        ...fire.disc.set_effect,
        id: 34100,
        name: 'Feathered Fate'
    };
    const attack = {
        ...fire,
        key: 'attack',
        disc: {
            ...fire.disc,
            main_properties: [stat(12102)],
            properties: [stat(13103)]
        }
    };
    expect([...matchingKeys(inventoryRecommendations([fire, attack], [remielle]))]).toStrictEqual([
        'attack'
    ]);
});

test('HoYoLAB substat preferences coexist with slot-specific guide alternatives', () => {
    const a = agent(1011);
    const entries = [entry('crit-damage', 4, 21103), entry('attack', 1, 11103, [12102])];
    expect(matchingKeys(inventoryRecommendations(entries, [a])).size).toBe(2);
    const unrated = agent(1011, []);
    expect(
        matchingKeys(inventoryRecommendations([entry('fallback', 1, 11103, [20103])], [unrated]))
            .size
    ).toBe(1);
    expect(recommendedProfile(unrated).guidance?.mains[4]).toStrictEqual([20103, 21103]);
});

test('unknown set guidance never invents recommendations even when substats match', () => {
    const entries = [entry('main', 5, 12102), entry('sub', 1, 11103, [12102])];
    expect([...matchingKeys(inventoryRecommendations(entries, [agent()]))]).toStrictEqual([]);
    expect(matchingKeys(inventoryRecommendations(entries, [])).size).toBe(0);
});

test('a matching main or substat cannot bypass a missing or unrelated recommended set', () => {
    const entries = [
        entry('main', 4, 21103),
        entry('sub', 1, 11103, [12102]),
        entry('both', 4, 21103, [12102])
    ];
    for (const sets of [[], ['Unrelated set'], ['Shockstar']]) {
        const profiles = {
            999999: { ...profile, guidance: { ...guidance, sets } }
        };
        const matches = match(entries, [agent()], profiles);
        expect(matchingKeys(matches).size).toBe(0);
        expect(
            filterDiscs(
                entries,
                { ...emptyDiscFilters, recommendation: 'without' },
                matchingKeys(matches)
            )
        ).toHaveLength(3);
    }
    expect(matchingKeys(match(entries)).size).toBe(3);
    // A recommended set alone is insufficient.
    expect(matchingKeys(match([entry('set-only', 1, 11103, [13103])])).size).toBe(0);
});

test('set and stat matches must belong to the same owned agent', () => {
    const agents = [agent(1), agent(2, [stat(13103)])];
    const profiles = {
        1: {
            ...profile,
            guidance: { ...guidance, sets: ['Other set'] }
        },
        2: profile
    };
    const entries = [entry('split', 1, 11103, [12102])];
    expect(matchingKeys(match(entries, agents, profiles)).size).toBe(0);
    entries[0].disc.properties.push(stat(13103));
    expect(
        match(entries, agents, profiles)
            .get('split')
            ?.map(m => m.agent.id)
    ).toStrictEqual([2]);
});

test('all listed set alternatives match, tolerating typography but not default equipped requirements', () => {
    const profiles = {
        999999: {
            ...profile,
            fourSet: '1',
            twoSet: '2',
            guidance: {
                ...guidance,
                sets: ['Shockstar Disco', "Dawn's Bloom", "Phaethon's Melody"]
            }
        }
    };
    const entries = [
        entry('first', 1, 11103, [12102]),
        entry('alternative', 4, 21103),
        entry('wrong', 4, 21103),
        entry('modifier-apostrophe', 4, 21103),
        entry('fullwidth-apostrophe', 4, 21103)
    ];
    entries[1].disc.set_effect.name = '  DAWN’S   BLOOM ';
    entries[2].disc.set_effect.name = 'Other set';
    entries[3].disc.set_effect.name = 'Phaethon\u02BCs Melody';
    entries[4].disc.set_effect.name = 'Dawn\uFF07s Bloom';
    expect([...matchingKeys(match(entries, [agent()], profiles))]).toStrictEqual([
        'first',
        'alternative',
        'modifier-apostrophe',
        'fullwidth-apostrophe'
    ]);
});

test('with/without partition only unequipped discs, preserve identical copies, and compose with filters', () => {
    const a = agent();
    const entries = [
        entry('a', 4, 21103),
        entry('copy', 4, 21103),
        entry('none', 1, 11103, [13103]),
        entry('equipped-match', 4, 21103, [], a),
        entry('equipped-none', 1, 11103, [], a)
    ];
    const matches = match(entries);
    expect(matches.has('equipped-match')).toBe(false);
    const keys = matchingKeys(matches);
    // Even an erroneous supplied key cannot allow an equipped disc into either view.
    keys.add('equipped-match');
    const withMatches = filterDiscs(entries, { ...emptyDiscFilters, recommendation: 'with' }, keys);
    const without = filterDiscs(entries, { ...emptyDiscFilters, recommendation: 'without' }, keys);
    expect(withMatches.map(e => e.key)).toStrictEqual(['a', 'copy']);
    expect(without.map(e => e.key)).toStrictEqual(['none']);
    expect(filterDiscs(entries, emptyDiscFilters, keys)).toHaveLength(5);
    expect(
        filterDiscs(entries, { ...emptyDiscFilters, recommendation: 'with', slot: '1' }, keys)
    ).toHaveLength(0);
    expect(
        filterDiscs(
            entries,
            {
                ...emptyDiscFilters,
                recommendation: 'with',
                query: 'test',
                set: '1',
                slot: '4',
                main: '21103',
                wearer: 'unequipped'
            },
            keys
        )
    ).toHaveLength(2);
});

test('matching agents are owned, sorted, and show both reasons without duplicate agent rows', () => {
    const agents = [
        { ...agent(2), name: 'Zed' },
        { ...agent(1), name: 'Amy' }
    ];
    const result = match([entry('a', 4, 21103, [12102])], agents, {
        1: profile,
        2: profile
    }).get('a');
    expect(result?.map(m => m.agent.name)).toStrictEqual(['Amy', 'Zed']);
    expect(result?.every(m => m.main.length === 1 && m.substats.length === 1)).toBeTruthy();
});

test('local edits reclassify recommendations; deleted and unresolved records stay excluded', () => {
    const original = entry('a', 4, 12102).disc;
    const snapshot = {
        agents: [agent()],
        discInventory: {
            items: [
                { physicalId: 'a', disc: original, equipped: null },
                {
                    physicalId: 'pending',
                    disc: original,
                    equipped: null,
                    needsReview: {}
                }
            ]
        }
    } as Snapshot;
    const compute = (): Map<string, DiscAgentMatch[]> => match(inventoryDiscs(snapshot));
    expect(matchingKeys(compute()).size).toBe(0);
    const discEdits = {
        items: [
            {
                key: 'physical:a',
                original,
                replacement: { ...original, main_properties: [stat(21103)] }
            }
        ]
    } as NonNullable<Snapshot['discEdits']>;
    snapshot.discEdits = discEdits;
    expect([...matchingKeys(compute())]).toStrictEqual(['physical:a']);
    discEdits.items[0].replacement = null;
    expect(compute().size).toBe(0);
});
