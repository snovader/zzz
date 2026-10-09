import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDiscFilters, filterDiscs, inventoryDiscs } from '../src/data.ts';
import { inventoryRecommendations } from '../src/inventory-recommendations.ts';
import { recommendedProfile } from '../src/recommendations.ts';

const stat = (type) => ({
    type,
    name: 'Test stat',
    value: '3%',
    recommended: false,
});
const agent = (id = 999999) => ({
    id,
    name: `Agent ${id}`,
    discs: [],
    properties: [],
    skills: [],
    recommendations: { stats: [stat(12102)] },
});
const entry = (key, slot, main, subs = [], wearer = null) => ({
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
        properties: subs.map(stat),
    },
});
const profile = {
    mains: {},
    rules: {},
    fourSet: '',
    twoSet: '',
    guidance: {
        source: 'fixture',
        weights: { 12102: 1 },
        sets: ['Shockstar Disco'],
        mains: { 4: [20103, 21103], 5: [31803, 12102, 23103], 6: [12202] },
    },
};
const match = (entries, agents = [agent()], profiles = { 999999: profile }) =>
    inventoryRecommendations(entries, agents, profiles);
const matchingKeys = (matches) =>
    new Set(
        [...matches].filter(([, agents]) => agents.length).map(([key]) => key),
    );

test('slots 1–3 require a substat with a recommended set; stat types stay exact', () => {
    const entries = [
        entry('percent', 1, 11103, [12102]),
        entry('flat', 1, 11103, [12103]),
    ];
    // A previous wearer's true/false flags must not decide another agent's match.
    entries[1].disc.properties[0].recommended = true;
    const matches = match(entries);
    assert.deepEqual([...matchingKeys(matches)], ['percent']);
    assert.equal(matches.get('percent')[0].substats.length, 1);
    assert.equal(matches.get('percent')[0].main.length, 0);
});

test('all alternatives in slots 4–6 match independently of substats, and never leak across slots', () => {
    for (const [slot, types] of Object.entries(profile.guidance.mains)) {
        for (const type of types) {
            const result = match([
                entry('main-only', +slot, type, [13103]),
            ]).get('main-only');
            assert.equal(result.length, 1);
            assert.equal(result[0].main[0].type, type);
            assert.equal(result[0].substats.length, 0);
        }
    }
    assert.equal(
        match([entry('wrong-slot', 6, 23103)]).get('wrong-slot').length,
        0,
    );
    for (const slot of [1, 2, 3]) {
        const result = match([entry('fixed-main', slot, 12102)]).get(
            'fixed-main',
        );
        assert.equal(result.length, 0);
    }
});

test('saved slot main requirement overrides alternatives and substats cannot bypass it', () => {
    const profiles = { 999999: { ...profile, mains: { 4: '12102' } } };
    const entries = [
        entry('saved', 4, 12102),
        entry('guide-only', 4, 21103),
        entry('sub', 4, 21103, [12102]),
    ];
    assert.deepEqual(
        [...matchingKeys(match(entries, [agent()], profiles))],
        ['saved'],
    );
});

test('slots 4–6 reject an unsuitable or unknown main even with matching substats', () => {
    for (const position of [4, 5, 6]) {
        const entries = [entry('wrong-main', position, 13102, [12102])];
        const matches = match(entries);
        assert.equal(matchingKeys(matches).size, 0);
        assert.equal(
            filterDiscs(
                entries,
                { ...emptyDiscFilters, recommendation: 'without' },
                matchingKeys(matches),
            ).length,
            1,
        );
        const profiles = {
            999999: {
                ...profile,
                guidance: { ...profile.guidance, mains: {} },
            },
        };
        assert.equal(matchingKeys(match(entries, [agent()], profiles)).size, 0);
    }
});

test('Remielle does not match Fire DMG Feathered Fate despite its AP substat', () => {
    const remielle = {
        ...agent(1581),
        recommendations: { stats: [stat(12102), stat(31203)] },
    };
    const fire = entry('fire', 5, 31603, [31203]);
    fire.disc.set_effect = { id: 34100, name: 'Feathered Fate' };
    const attack = {
        ...fire,
        key: 'attack',
        disc: {
            ...fire.disc,
            main_properties: [stat(12102)],
            properties: [stat(13103)],
        },
    };
    assert.deepEqual(
        [...matchingKeys(inventoryRecommendations([fire, attack], [remielle]))],
        ['attack'],
    );
});

test('HoYoLAB substat preferences coexist with slot-specific guide alternatives', () => {
    const a = agent(1011);
    const entries = [
        entry('crit-damage', 4, 21103),
        entry('attack', 1, 11103, [12102]),
    ];
    assert.equal(matchingKeys(inventoryRecommendations(entries, [a])).size, 2);
    a.recommendations.stats = [];
    assert.equal(
        matchingKeys(
            inventoryRecommendations(
                [entry('fallback', 1, 11103, [20103])],
                [a],
            ),
        ).size,
        1,
    );
    assert.deepEqual(recommendedProfile(a).guidance.mains[4], [20103, 21103]);
});

test('unknown set guidance never invents recommendations even when substats match', () => {
    const entries = [entry('main', 5, 12102), entry('sub', 1, 11103, [12102])];
    assert.deepEqual(
        [...matchingKeys(inventoryRecommendations(entries, [agent()]))],
        [],
    );
    assert.equal(matchingKeys(inventoryRecommendations(entries, [])).size, 0);
});

test('a matching main or substat cannot bypass a missing or unrelated recommended set', () => {
    const entries = [
        entry('main', 4, 21103),
        entry('sub', 1, 11103, [12102]),
        entry('both', 4, 21103, [12102]),
    ];
    for (const sets of [[], ['Unrelated set'], ['Shockstar']]) {
        const profiles = {
            999999: { ...profile, guidance: { ...profile.guidance, sets } },
        };
        const matches = match(entries, [agent()], profiles);
        assert.equal(matchingKeys(matches).size, 0);
        assert.equal(
            filterDiscs(
                entries,
                { ...emptyDiscFilters, recommendation: 'without' },
                matchingKeys(matches),
            ).length,
            3,
        );
    }
    assert.equal(matchingKeys(match(entries)).size, 3);
    // A recommended set alone is insufficient.
    assert.equal(
        matchingKeys(match([entry('set-only', 1, 11103, [13103])])).size,
        0,
    );
});

test('set and stat matches must belong to the same owned agent', () => {
    const agents = [
        agent(1),
        { ...agent(2), recommendations: { stats: [stat(13103)] } },
    ];
    const profiles = {
        1: {
            ...profile,
            guidance: { ...profile.guidance, sets: ['Other set'] },
        },
        2: profile,
    };
    const entries = [entry('split', 1, 11103, [12102])];
    assert.equal(matchingKeys(match(entries, agents, profiles)).size, 0);
    entries[0].disc.properties.push(stat(13103));
    assert.deepEqual(
        match(entries, agents, profiles)
            .get('split')
            .map((m) => m.agent.id),
        [2],
    );
});

test('all listed set alternatives match, tolerating typography but not default equipped requirements', () => {
    const profiles = {
        999999: {
            ...profile,
            fourSet: '1',
            twoSet: '2',
            guidance: {
                ...profile.guidance,
                sets: ['Shockstar Disco', "Dawn's Bloom", "Phaethon's Melody"],
            },
        },
    };
    const entries = [
        entry('first', 1, 11103, [12102]),
        entry('alternative', 4, 21103),
        entry('wrong', 4, 21103),
        entry('modifier-apostrophe', 4, 21103),
        entry('fullwidth-apostrophe', 4, 21103),
    ];
    entries[1].disc.set_effect.name = '  DAWN’S   BLOOM ';
    entries[2].disc.set_effect.name = 'Other set';
    entries[3].disc.set_effect.name = 'Phaethon\u02bcs Melody';
    entries[4].disc.set_effect.name = 'Dawn\uff07s Bloom';
    assert.deepEqual(
        [...matchingKeys(match(entries, [agent()], profiles))],
        ['first', 'alternative', 'modifier-apostrophe', 'fullwidth-apostrophe'],
    );
});

test('with/without partition only unequipped discs, preserve identical copies, and compose with filters', () => {
    const a = agent();
    const entries = [
        entry('a', 4, 21103),
        entry('copy', 4, 21103),
        entry('none', 1, 11103, [13103]),
        entry('equipped-match', 4, 21103, [], a),
        entry('equipped-none', 1, 11103, [], a),
    ];
    const matches = match(entries);
    assert.equal(matches.has('equipped-match'), false);
    const keys = matchingKeys(matches);
    // Even an erroneous supplied key cannot allow an equipped disc into either view.
    keys.add('equipped-match');
    const withMatches = filterDiscs(
        entries,
        { ...emptyDiscFilters, recommendation: 'with' },
        keys,
    );
    const without = filterDiscs(
        entries,
        { ...emptyDiscFilters, recommendation: 'without' },
        keys,
    );
    assert.deepEqual(
        withMatches.map((e) => e.key),
        ['a', 'copy'],
    );
    assert.deepEqual(
        without.map((e) => e.key),
        ['none'],
    );
    assert.equal(filterDiscs(entries, emptyDiscFilters, keys).length, 5);
    assert.equal(
        filterDiscs(
            entries,
            { ...emptyDiscFilters, recommendation: 'with', slot: '1' },
            keys,
        ).length,
        0,
    );
    assert.equal(
        filterDiscs(
            entries,
            {
                ...emptyDiscFilters,
                recommendation: 'with',
                query: 'test',
                set: '1',
                slot: '4',
                main: '21103',
                wearer: 'unequipped',
            },
            keys,
        ).length,
        2,
    );
});

test('matching agents are owned, sorted, and show both reasons without duplicate agent rows', () => {
    const agents = [
        { ...agent(2), name: 'Zed' },
        { ...agent(1), name: 'Amy' },
    ];
    const result = match([entry('a', 4, 21103, [12102])], agents, {
        1: profile,
        2: profile,
    }).get('a');
    assert.deepEqual(
        result.map((m) => m.agent.name),
        ['Amy', 'Zed'],
    );
    assert.ok(
        result.every((m) => m.main.length === 1 && m.substats.length === 1),
    );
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
                    needsReview: {},
                },
            ],
        },
    };
    const compute = () => match(inventoryDiscs(snapshot));
    assert.equal(matchingKeys(compute()).size, 0);
    snapshot.discEdits = {
        items: [
            {
                key: 'physical:a',
                original,
                replacement: { ...original, main_properties: [stat(21103)] },
            },
        ],
    };
    assert.deepEqual([...matchingKeys(compute())], ['physical:a']);
    snapshot.discEdits.items[0].replacement = null;
    assert.equal(compute().size, 0);
});
