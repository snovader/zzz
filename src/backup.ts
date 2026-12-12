// Sixth Slot backup files: the snapshot the app displays, wrapped with a format
// marker. Files come from strangers as easily as from the user, so everything
// the app relies on is checked before it is stored or rendered.
import { validateSettings, InvalidSettingsError } from './settings.ts';
import type { Snapshot } from './types.ts';

export const BACKUP_FORMAT = 'sixth-slot-backup';
export const MAX_BACKUP_CHARS = 20 * 1024 * 1024;
// Images load without a referrer, but any host still sees the viewer's IP.
const IMAGE_HOSTS = [
    /(^|\.)hoyoverse\.com$/,
    /(^|\.)hoyolab\.com$/,
    /^enka\.network$/
];

export class BackupError extends Error {}
const fail = (what: string): never => {
    throw new BackupError(
        `This file is not a usable Sixth Slot backup: ${what}.`
    );
};
type Fields = Record<string, unknown>;
const isRecord = (value: unknown): value is Fields =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

function record(value: unknown, what: string): Fields {
    return isRecord(value) ? value : fail(what);
}
function list(value: unknown, what: string, max: number): unknown[] {
    return Array.isArray(value) && value.length <= max ? value : fail(what);
}
function text(value: unknown, what: string, max = 20_000): string {
    return typeof value === 'string' && value.length <= max
        ? value
        : fail(what);
}
function integer(
    value: unknown,
    what: string,
    min: number,
    max: number
): number {
    return Number.isInteger(value) &&
        (value as number) >= min &&
        (value as number) <= max
        ? (value as number)
        : fail(what);
}
// A check reports by throwing, so what it returns is ignored
const optional = (
    source: Fields,
    key: string,
    check: (v: unknown) => unknown
): void => {
    if (source[key] !== undefined) {
        check(source[key]);
    }
};
function image(value: unknown, what: string): void {
    const url = text(value, what, 2048);
    if (url === '') {
        return;
    }
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        fail(`${what} is not a URL`);
        return;
    }
    if (
        parsed.protocol !== 'https:' ||
        !IMAGE_HOSTS.some(host => host.test(parsed.hostname))
    ) {
        fail(`${what} points to an unexpected image host`);
    }
}

function stat(value: unknown, what: string): void {
    const s = record(value, what);
    integer(s.type, `${what} type`, 1, 999_999);
    text(s.name, `${what} name`, 100);
    text(s.value, `${what} value`, 32);
    optional(s, 'final', v => text(v, `${what} total`, 32));
    optional(s, 'recommended', v => typeof v === 'boolean' || fail(what));
    optional(s, 'rolls', v => integer(v, `${what} rolls`, 0, 10));
    optional(s, 'upgrades', v => integer(v, `${what} upgrades`, 0, 10));
}
function stats(value: unknown, what: string, max: number): void {
    for (const s of list(value, what, max)) {
        stat(s, what);
    }
}

export function validateDisc(value: unknown, what = 'a disc'): void {
    const d = record(value, what);
    integer(d.id, `${what} ID`, 1, 99_999_999);
    integer(d.position, `${what} slot`, 1, 6);
    integer(d.level, `${what} level`, 0, 15);
    text(d.name, `${what} name`, 200);
    image(d.icon, `${what} icon`);
    if (!['S', 'A', 'B'].includes(d.rarity as string)) {
        fail(`${what} rank`);
    }
    const mains = list(d.main_properties, `${what} main stat`, 1);
    if (mains.length !== 1) {
        fail(`${what} main stat`);
    }
    stats(mains, `${what} main stat`, 1);
    stats(d.properties, `${what} substats`, 4);
    const set = record(d.set_effect, `${what} set`);
    integer(set.id, `${what} set ID`, 1, 99_999_999);
    text(set.name, `${what} set name`, 200);
    optional(set, 'two_piece_description', v => text(v, `${what} set`));
    optional(set, 'four_piece_description', v => text(v, `${what} set`));
    for (const key of ['recommendedRolls', 'recommendedUpgrades']) {
        optional(
            d,
            key,
            v => v === null || integer(v, `${what} rolls`, 0, 100)
        );
    }
}

function agent(value: unknown, index: number): void {
    const a = record(value, `agent ${index + 1}`);
    const what = typeof a.name === 'string' ? a.name : `agent ${index + 1}`;
    integer(a.id, `${what} ID`, 1, 9_999_999);
    text(a.name, `${what} name`, 100);
    for (const key of ['full_name', 'faction_name', 'rarity']) {
        optional(a, key, v => text(v, `${what} ${key}`, 200));
    }
    for (const key of [
        'square_icon',
        'rectangle_icon',
        'faction_icon',
        'banner_icon'
    ]) {
        optional(a, key, v => image(v, `${what} picture`));
    }
    integer(a.level, `${what} level`, 0, 100);
    integer(a.rank, `${what} Mindscape`, 0, 6);
    integer(a.specialty, `${what} specialty`, 0, 999);
    integer(a.element, `${what} element`, 0, 9999);
    stats(a.properties, `${what} stats`, 100);
    const discs = list(a.discs, `${what} discs`, 6);
    for (const disc of discs) {
        validateDisc(disc, `a disc on ${what}`);
    }
    const slots = discs.map(d => (d as Fields).position);
    if (new Set(slots).size !== slots.length) {
        fail(`${what} has two discs in one slot`);
    }
    for (const skill of list(a.skills, `${what} skills`, 50)) {
        const s = record(skill, `${what} skills`);
        integer(s.type, `${what} skill type`, 0, 999);
        integer(s.level, `${what} skill level`, 0, 99);
        for (const item of list(s.items, `${what} skill text`, 100)) {
            const i = record(item, `${what} skill text`);
            text(i.title, `${what} skill text`);
            text(i.text, `${what} skill text`);
        }
    }
    for (const rank of list(a.ranks, `${what} Mindscapes`, 20)) {
        record(rank, `${what} Mindscapes`);
    }
    if (a.w_engine !== null) {
        const w = record(a.w_engine, `${what} W-engine`);
        text(w.name, `${what} W-engine name`, 200);
        image(w.icon, `${what} W-engine icon`);
        integer(w.level, `${what} W-engine level`, 0, 100);
        stats(w.main_properties, `${what} W-engine stats`, 4);
        stats(w.properties, `${what} W-engine stats`, 4);
    }
    optional(a, 'hoyolabRating', v => {
        const r = record(v, `${what} HoYoLAB grade`);
        text(r.grade, `${what} HoYoLAB grade`, 10);
        if (r.score !== null && !Number.isFinite(r.score)) {
            fail(`${what} HoYoLAB grade`);
        }
    });
    optional(a, 'recommendations', v => {
        const r = record(v, `${what} recommendations`);
        for (const s of list(r.stats, `${what} recommendations`, 50)) {
            const item = record(s, `${what} recommendations`);
            integer(item.type, `${what} recommendations`, 1, 999_999);
            text(item.name, `${what} recommendations`, 100);
        }
        for (const key of ['rolls', 'upgrades']) {
            if (r[key] !== null) {
                integer(r[key], `${what} recommendations`, 0, 1000);
            }
        }
    });
}

function inventory(value: unknown, agentIds: Set<number>): void {
    const inv = record(value, 'disc inventory');
    if (inv.version !== 1) {
        fail('disc inventory version');
    }
    const items = list(inv.items, 'disc inventory', 5000);
    const ids = new Set<string>();
    for (const value of items) {
        const item = record(value, 'an inventory disc');
        const id = text(item.physicalId, 'an inventory disc ID', 32);
        if (!/^[a-f0-9]{32}$/.test(id) || ids.has(id)) {
            fail('an inventory disc ID');
        }
        ids.add(id);
        validateDisc(item.disc, 'an inventory disc');
        if (item.equipped !== null) {
            const e = record(item.equipped, 'an inventory disc wearer');
            integer(e.slot, 'an inventory disc slot', 1, 6);
            if (!agentIds.has(e.agentId as number)) {
                fail('an inventory disc is worn by an unknown agent');
            }
        }
        if (item.lockState !== null && typeof item.lockState !== 'boolean') {
            fail('an inventory disc lock');
        }
        optional(item, 'needsReview', v =>
            record(v, 'an inventory disc review')
        );
    }
}

function edits(value: unknown): void {
    const e = record(value, 'disc corrections');
    if (e.version !== 1) {
        fail('disc corrections version');
    }
    const keys = new Set<string>();
    for (const value of list(e.items, 'disc corrections', 5000)) {
        const item = record(value, 'a disc correction');
        const key = text(item.key, 'a disc correction', 50);
        if (
            !/^(?:physical:[a-f0-9]{32}|[1-9][0-9]{0,8}:[1-6])$/.test(key) ||
            keys.has(key)
        ) {
            fail('a disc correction');
        }
        keys.add(key);
        validateDisc(item.original, 'a corrected disc');
        if (item.replacement !== null) {
            validateDisc(item.replacement, 'a corrected disc');
        }
    }
}

/** Checks a displayed snapshot in place and returns it; throws BackupError. */
export function validateSnapshot(value: unknown): Snapshot {
    const s = record(value, 'missing builds');
    const agents = list(s.agents, 'agents', 500);
    if (isRecord(agents[0]) && 'build' in agents[0]) {
        fail(
            'it is a local data file. Open it in the local app and use Back up there'
        );
    }
    const uid = text(s.uid, 'UID', 20);
    if (!/^[0-9]{1,20}$/.test(uid)) {
        fail('UID');
    }
    text(s.completedAt, 'import time', 64);
    if (Number.isNaN(Date.parse(s.completedAt as string))) {
        fail('import time');
    }
    if (typeof s.complete !== 'boolean') {
        fail('import status');
    }
    const account = record(s.account, 'account');
    text(account.nickname, 'account name', 100);
    record(s.summary, 'summary');
    agents.forEach(agent);
    const ids = new Set(agents.map(a => (a as Fields).id as number));
    if (ids.size !== agents.length) {
        fail('an agent appears twice');
    }
    optional(s, 'discInventory', v => inventory(v, ids));
    optional(s, 'discEdits', edits);
    optional(s, 'optimizer', v => {
        try {
            s.optimizer = validateSettings(v);
        } catch (e) {
            if (e instanceof InvalidSettingsError) {
                fail('optimizer preferences');
            }
            throw e;
        }
    });
    return s as unknown as Snapshot;
}

export function serializeBackup(snapshot: Snapshot, now = new Date()): string {
    return JSON.stringify({
        format: BACKUP_FORMAT,
        version: 1,
        exportedAt: now.toISOString(),
        snapshot
    });
}

export const backupFileName = (snapshot: Snapshot, now = new Date()): string =>
    `sixth-slot-${snapshot.uid}-${now.toISOString().slice(0, 10)}.json`;

/** Snapshot from a backup file's text; throws BackupError with a safe message. */
export function parseBackup(source: string): Snapshot {
    if (source.length > MAX_BACKUP_CHARS) {
        throw new BackupError(
            'This file is too large to be a Sixth Slot backup.'
        );
    }
    let value: unknown;
    try {
        value = JSON.parse(source);
    } catch {
        throw new BackupError(
            'This file is not JSON, so it is not a Sixth Slot backup.'
        );
    }
    const file = isRecord(value) ? value : {};
    if (file.format === BACKUP_FORMAT) {
        if (file.version !== 1) {
            throw new BackupError(
                'This backup was made by a newer version of Sixth Slot. Reload the page and try again.'
            );
        }
        return validateSnapshot(file.snapshot);
    }
    if (file.format === 'ZOD' || file.format === 'ZOOD') {
        throw new BackupError(
            'Zenless Optimizer (ZOD) files are not supported yet. Choose a Sixth Slot backup.'
        );
    }
    if (file.format === 'zzz-drive-archive') {
        throw new BackupError(
            'This is a Google Drive save from the local app. Load it there, then use Back up.'
        );
    }
    // A bare snapshot, as the local app's API returns it.
    if (file.schemaVersion === 1 && Array.isArray(file.agents)) {
        return validateSnapshot(file);
    }
    throw new BackupError('This file is not a Sixth Slot backup.');
}
