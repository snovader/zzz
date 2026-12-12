import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'hypotes';
import {
    backupFileName,
    parseBackup,
    serializeBackup,
    validateSnapshot,
    BackupError
} from '../src/backup.ts';
import type { OptimizerSettings } from '../src/optimizer.ts';
import type { Agent, Disc, DiscInventory, PhysicalDisc, Snapshot } from '../src/types.ts';

// A contract fixture, of which these tests read the builds and the inventory
interface ContractFixture {
    agents: Array<{ build: Agent }>;
    discInventory?: DiscInventory;
    discEdits?: Snapshot['discEdits'];
}

const icon = (name: string): string =>
    `https://act-webstatic.hoyoverse.com/game_record/zzzv2/${name}.png`;
const disc = (position = 1): Disc => ({
    id: 34140 + position,
    position,
    level: 15,
    name: `Feathered Fate [${position}]`,
    icon: icon('disc'),
    rarity: 'S',
    main_properties: [{ name: 'HP', type: 11103, value: '2200' }],
    properties: [
        { name: 'PEN', type: 23203, value: '18', rolls: 2, upgrades: 1 },
        { name: 'ATK', type: 12102, value: '6%', recommended: true }
    ],
    set_effect: {
        id: 34100,
        name: 'Feathered Fate',
        two_piece_description: 'Anomaly Proficiency +30.',
        four_piece_description: ''
    },
    recommendedRolls: null,
    recommendedUpgrades: null
});
// The agent and the snapshot are as a backup file holds them, with the fields
// of HoYoLAB and of the local app that the app's types leave out
const agent = (id = 1581, extra: Partial<Agent> = {}): Agent =>
    ({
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
        properties: [{ name: 'HP', type: 1, value: '7482', add: '3772', final: '11254' }],
        discs: [disc(1), disc(2)],
        skills: [
            {
                type: 0,
                level: 12,
                items: [{ title: 'Basic Attack', text: 'Press to attack.' }]
            }
        ],
        ranks: [{ id: 1, name: 'Naive Oath', description: '…' }],
        w_engine: {
            name: 'Ode of Resurrected Wings',
            icon: icon('weapon'),
            level: 60,
            main_properties: [{ name: 'Base ATK', type: 12101, value: '743' }],
            properties: [{ name: 'ATK', type: 12102, value: '30%' }]
        },
        hoyolabRating: { grade: 'S', score: 76.92 },
        recommendations: {
            stats: [{ type: 12102, name: 'Percent ATK', systemId: 121 }],
            rolls: 30,
            upgrades: 16
        },
        ...extra
    }) as Agent;
const settings = (): OptimizerSettings => ({
    version: 1,
    profiles: {},
    lockedAgents: [1581],
    lockedDiscs: [],
    discSnapshot: ''
});
const snapshot = (extra: Partial<Snapshot> = {}): Snapshot =>
    ({
        schemaVersion: 1,
        uid: '1506673790',
        account: { nickname: 'Proxy', level: 60, server: 'prod_gf_eu' },
        completedAt: '2026-10-01T17:31:00+00:00',
        complete: true,
        summary: { agents: 1, discs: 2, wEngines: 1, bangboos: 0 },
        agents: [agent()],
        optimizer: settings(),
        ...extra
    }) as Snapshot;
const expectRejected = (value: unknown, pattern: RegExp): void => {
    const validate = (): Snapshot => validateSnapshot(value);
    expect(validate).toThrow(BackupError);
    expect(validate).toThrow(pattern);
};

test('a backup round-trips through its file format', () => {
    const now = new Date('2026-10-09T12:00:00Z');
    const text = serializeBackup(snapshot(), now);
    expect((JSON.parse(text) as { format: string }).format).toBe('sixth-slot-backup');
    expect(parseBackup(text)).toStrictEqual(snapshot());
    expect(backupFileName(snapshot(), now)).toBe('sixth-slot-1506673790-2026-10-09.json');
    // The local app's /api/builds output, saved as is, also imports.
    expect(parseBackup(JSON.stringify(snapshot())).uid).toBe('1506673790');
});

test('other files get an explanation instead of a crash', () => {
    const expectFailure = (text: string, pattern: RegExp): void => {
        const parse = (): Snapshot => parseBackup(text);
        expect(parse).toThrow(BackupError);
        expect(parse).toThrow(pattern);
    };
    expectFailure('not json', /not JSON/);
    expectFailure('[]', /not a Sixth Slot backup/);
    expectFailure(JSON.stringify({ format: 'ZOD', version: 1 }), /ZOD/);
    expectFailure(JSON.stringify({ format: 'zzz-drive-archive', version: 1 }), /Google Drive save/);
    expectFailure(JSON.stringify({ format: 'sixth-slot-backup', version: 2 }), /newer version/);
    expectFailure(
        JSON.stringify({
            ...snapshot(),
            agents: [{ build: agent(), raw: {} }]
        }),
        /local data file/
    );
});

test('shapes the app relies on are checked before anything is stored', () => {
    const withDisc = (change: Partial<Disc>): Snapshot => {
        const a = agent();
        a.discs = [{ ...disc(1), ...change }];
        return snapshot({ agents: [a] });
    };
    expectRejected(withDisc({ position: 7 }), /slot/);
    expectRejected(withDisc({ rarity: 'SS' }), /rank/);
    expectRejected(withDisc({ main_properties: [] }), /main stat/);
    expectRejected(
        withDisc({
            properties: Array.from({ length: 5 }, () => disc().properties[0])
        }),
        /substats/
    );
    expectRejected(
        snapshot({ agents: [agent(1581, { discs: [disc(1), disc(1)] })] }),
        /two discs in one slot/
    );
    expectRejected(snapshot({ agents: [agent(), agent()] }), /agent appears twice/);
    expectRejected(snapshot({ uid: '15e6' }), /UID/);
    expectRejected(snapshot({ completedAt: 'yesterday' }), /import time/);
    expectRejected(
        snapshot({
            optimizer: {
                ...settings(),
                version: 2
            } as unknown as OptimizerSettings
        }),
        /optimizer preferences/
    );
});

test('images may only come from game and Enka hosts over HTTPS', () => {
    const picture = (url: string): Snapshot =>
        snapshot({ agents: [agent(1581, { square_icon: url })] });
    expectRejected(picture('https://tracker.example/pixel.png'), /image host/);
    expectRejected(picture('http://act-webstatic.hoyoverse.com/a.png'), /image host/);
    expectRejected(picture('javascript:alert(1)'), /image host/);
    expectRejected(picture('not a url'), /not a URL/);
    validateSnapshot(picture(''));
    validateSnapshot(picture('https://enka.network/ui/zzz/a.png'));
});

test('inventory and corrections from every contract fixture are accepted', () => {
    const directory = new URL('./fixtures/contract/', import.meta.url);
    const fixtures = readdirSync(directory).filter(file => file !== 'expected.json');
    expect(fixtures.length).toBeGreaterThan(0);
    for (const file of fixtures) {
        const source = JSON.parse(
            readFileSync(new URL(file, directory), 'utf8')
        ) as ContractFixture;
        const agents = source.agents.map(({ build }) =>
            agent(build.id, { name: build.name, discs: build.discs })
        );
        const validate = (): Snapshot =>
            validateSnapshot(
                snapshot({
                    agents,
                    discInventory: source.discInventory,
                    discEdits: source.discEdits
                })
            );
        expect(validate, file).not.toThrow();
    }
});

test('inventory discs must be unique and worn by a known agent', () => {
    // Holds only the fields of the scan's source that the validation reads
    const item = (physicalId: string, equipped: PhysicalDisc['equipped'] = null): PhysicalDisc =>
        ({
            physicalId,
            firstSeenAt: '2026-01-01T00:00:00+00:00',
            lastSeenAt: '2026-01-01T00:00:00+00:00',
            disc: disc(3),
            equipped,
            lockState: null,
            source: { kind: 'android-ocr' }
        }) as PhysicalDisc;
    const id = 'a'.repeat(32);
    expectRejected(
        snapshot({
            discInventory: { version: 1, items: [item(id), item(id)] }
        }),
        /inventory disc ID/
    );
    expectRejected(
        snapshot({
            discInventory: {
                version: 1,
                items: [item(id, { agentId: 9999, slot: 3, match: 'exact-stats' })]
            }
        }),
        /unknown agent/
    );
});
