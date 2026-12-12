import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import {
    BackupError,
    backupFileName,
    parseBackup,
    serializeBackup,
    validateSnapshot,
} from '../src/backup.ts';

const icon = (name) =>
    `https://act-webstatic.hoyoverse.com/game_record/zzzv2/${name}.png`;
const disc = (position = 1) => ({
    id: 34140 + position,
    position,
    level: 15,
    name: `Feathered Fate [${position}]`,
    icon: icon('disc'),
    rarity: 'S',
    main_properties: [{ name: 'HP', type: 11103, value: '2200' }],
    properties: [
        { name: 'PEN', type: 23203, value: '18', rolls: 2, upgrades: 1 },
        { name: 'ATK', type: 12102, value: '6%', recommended: true },
    ],
    set_effect: {
        id: 34100,
        name: 'Feathered Fate',
        two_piece_description: 'Anomaly Proficiency +30.',
        four_piece_description: '',
    },
    recommendedRolls: null,
    recommendedUpgrades: null,
});
const agent = (id = 1581, extra = {}) => ({
    id,
    name: 'Remielle',
    full_name: 'Remielle Dan',
    square_icon: icon('square'),
    rectangle_icon: icon('rectangle'),
    faction_icon: icon('faction'),
    faction_name: 'Covenant of Dayat',
    element: 300,
    specialty: 3,
    rarity: 'S',
    level: 60,
    rank: 1,
    properties: [
        { name: 'HP', type: 1, value: '7482', add: '3772', final: '11254' },
    ],
    discs: [disc(1), disc(2)],
    skills: [
        {
            type: 0,
            level: 12,
            items: [{ title: 'Basic Attack', text: 'Press to attack.' }],
        },
    ],
    ranks: [{ id: 1, name: 'Naive Oath', description: '…' }],
    w_engine: {
        name: 'Ode of Resurrected Wings',
        icon: icon('weapon'),
        level: 60,
        main_properties: [{ name: 'Base ATK', type: 12101, value: '743' }],
        properties: [{ name: 'ATK', type: 12102, value: '30%' }],
    },
    hoyolabRating: { grade: 'S', score: 76.92 },
    recommendations: {
        stats: [{ type: 12102, name: 'Percent ATK', systemId: 121 }],
        rolls: 30,
        upgrades: 16,
    },
    ...extra,
});
const settings = () => ({
    version: 1,
    profiles: {},
    lockedAgents: [1581],
    lockedDiscs: [],
    discSnapshot: '',
});
const snapshot = (extra = {}) => ({
    schemaVersion: 1,
    uid: '1506673790',
    account: { nickname: 'Proxy', level: 60, server: 'prod_gf_eu' },
    completedAt: '2026-10-01T17:31:00+00:00',
    complete: true,
    summary: { agents: 1, discs: 2, wEngines: 1, bangboos: 0 },
    agents: [agent()],
    optimizer: settings(),
    ...extra,
});
const rejects = (value, pattern) =>
    assert.throws(
        () => validateSnapshot(value),
        (e) => e instanceof BackupError && pattern.test(e.message),
    );

test('a backup round-trips through its file format', () => {
    const now = new Date('2026-10-09T12:00:00Z');
    const text = serializeBackup(snapshot(), now);
    assert.equal(JSON.parse(text).format, 'sixth-slot-backup');
    assert.deepEqual(parseBackup(text), snapshot());
    assert.equal(
        backupFileName(snapshot(), now),
        'sixth-slot-1506673790-2026-10-09.json',
    );
    // The local app's /api/builds output, saved as is, also imports.
    assert.equal(parseBackup(JSON.stringify(snapshot())).uid, '1506673790');
});

test('other files get an explanation instead of a crash', () => {
    const fails = (text, pattern) =>
        assert.throws(
            () => parseBackup(text),
            (e) => e instanceof BackupError && pattern.test(e.message),
        );
    fails('not json', /not JSON/);
    fails('[]', /not a Sixth Slot backup/);
    fails(JSON.stringify({ format: 'ZOD', version: 1 }), /ZOD/);
    fails(
        JSON.stringify({ format: 'zzz-drive-archive', version: 1 }),
        /Google Drive save/,
    );
    fails(
        JSON.stringify({ format: 'sixth-slot-backup', version: 2 }),
        /newer version/,
    );
    fails(
        JSON.stringify({
            ...snapshot(),
            agents: [{ build: agent(), raw: {} }],
        }),
        /local data file/,
    );
});

test('shapes the app relies on are checked before anything is stored', () => {
    const withDisc = (change) => {
        const a = agent();
        a.discs = [{ ...disc(1), ...change }];
        return snapshot({ agents: [a] });
    };
    rejects(withDisc({ position: 7 }), /slot/);
    rejects(withDisc({ rarity: 'SS' }), /rank/);
    rejects(withDisc({ main_properties: [] }), /main stat/);
    rejects(
        withDisc({
            properties: Array.from({ length: 5 }, () => disc().properties[0]),
        }),
        /substats/,
    );
    rejects(
        snapshot({ agents: [agent(1581, { discs: [disc(1), disc(1)] })] }),
        /two discs in one slot/,
    );
    rejects(snapshot({ agents: [agent(), agent()] }), /agent appears twice/);
    rejects(snapshot({ uid: '15e6' }), /UID/);
    rejects(snapshot({ completedAt: 'yesterday' }), /import time/);
    rejects(
        snapshot({ optimizer: { ...settings(), version: 2 } }),
        /optimizer preferences/,
    );
});

test('images may only come from game and Enka hosts over HTTPS', () => {
    const picture = (url) =>
        snapshot({ agents: [agent(1581, { square_icon: url })] });
    rejects(picture('https://tracker.example/pixel.png'), /image host/);
    rejects(picture('http://act-webstatic.hoyoverse.com/a.png'), /image host/);
    rejects(picture('javascript:alert(1)'), /image host/);
    rejects(picture('not a url'), /not a URL/);
    validateSnapshot(picture(''));
    validateSnapshot(picture('https://enka.network/ui/zzz/a.png'));
});

test('inventory and corrections from every contract fixture are accepted', () => {
    const directory = new URL('./fixtures/contract/', import.meta.url);
    const fixtures = readdirSync(directory).filter(
        (file) => file !== 'expected.json',
    );
    assert.ok(fixtures.length > 0);
    for (const file of fixtures) {
        const source = JSON.parse(readFileSync(new URL(file, directory)));
        const agents = source.agents.map(({ build }) =>
            agent(build.id, { name: build.name, discs: build.discs }),
        );
        assert.doesNotThrow(
            () =>
                validateSnapshot(
                    snapshot({
                        agents,
                        discInventory: source.discInventory,
                        discEdits: source.discEdits,
                    }),
                ),
            file,
        );
    }
});

test('inventory discs must be unique and worn by a known agent', () => {
    const item = (physicalId, equipped = null) => ({
        physicalId,
        firstSeenAt: '2026-01-01T00:00:00+00:00',
        lastSeenAt: '2026-01-01T00:00:00+00:00',
        disc: disc(3),
        equipped,
        lockState: null,
        source: { kind: 'android-ocr' },
    });
    const id = 'a'.repeat(32);
    rejects(
        snapshot({
            discInventory: { version: 1, items: [item(id), item(id)] },
        }),
        /inventory disc ID/,
    );
    rejects(
        snapshot({
            discInventory: {
                version: 1,
                items: [
                    item(id, { agentId: 9999, slot: 3, match: 'exact-stats' }),
                ],
            },
        }),
        /unknown agent/,
    );
});
