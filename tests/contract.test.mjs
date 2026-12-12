// TypeScript half of the disc-identity contract; tests/test_contract.py checks
// the Python rules against the same expected results. If only one half fails,
// the languages disagree: fix the side that contradicts the README rather than
// the expected results.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import {
    activeDiscEdits,
    deletedDiscs,
    discFingerprint,
    inventoryDiscs
} from '../src/data.ts';

const directory = new URL('./fixtures/contract/', import.meta.url);
const read = name =>
    JSON.parse(readFileSync(new URL(`${name}.json`, directory), 'utf8'));
const expected = read('expected');

// Fixtures are stored snapshots; server.public_snapshot sends the client each
// Agent's `build`. The display-fields fixture carries the metadata it adds.
const clientSnapshot = source => ({
    ...source,
    agents: source.agents.map(entry => entry.build)
});

// Every disc in a snapshot, labelled by where it was observed.
function* observations(snapshot) {
    for (const item of snapshot.discInventory?.items ?? []) {
        yield [`physical:${item.physicalId}`, item.disc];
    }
    for (const agent of snapshot.agents) {
        for (const disc of agent.discs) {
            yield [`${agent.id}:${disc.position}`, disc];
        }
    }
    for (const edit of snapshot.discEdits?.items ?? []) {
        yield [`original:${edit.key}`, edit.original];
        if (edit.replacement) {
            yield [`replacement:${edit.key}`, edit.replacement];
        }
    }
}

function fingerprintClasses(snapshot) {
    const classes = new Map();
    for (const [label, disc] of observations(snapshot)) {
        const fingerprint = discFingerprint(disc);
        classes.set(fingerprint, [...(classes.get(fingerprint) ?? []), label]);
    }
    // Code-unit order, as Python's sorted() uses for these ASCII labels.
    return [...classes.values()]
        .map(labels => labels.sort())
        .sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

test('every contract fixture has expected results', () => {
    const fixtures = readdirSync(directory)
        .filter(file => file.endsWith('.json') && file !== 'expected.json')
        .map(file => file.slice(0, -'.json'.length));
    assert.deepEqual(fixtures.sort(), Object.keys(expected).sort());
});

for (const [name, { description, ...results }] of Object.entries(expected)) {
    test(`contract ${name}: ${description}`, () => {
        const snapshot = clientSnapshot(read(name));
        const inventory = inventoryDiscs(snapshot);
        assert.deepEqual(
            {
                fingerprintClasses: fingerprintClasses(snapshot),
                inventoryKeys: inventory.map(entry => entry.key).sort(),
                activeEditKeys: [...activeDiscEdits(snapshot).keys()].sort(),
                deletedKeys: deletedDiscs(snapshot)
                    .map(entry => entry.key)
                    .sort(),
                availableCount: inventory.length
            },
            results
        );
    });
}
