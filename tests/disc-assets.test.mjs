import assert from 'node:assert/strict';
import test from 'node:test';
import { discImageSource } from '../src/disc-assets.ts';

const notes = {
    id: -1,
    icon: '',
    position: 1,
    set_effect: { id: 33800, name: 'Notes From the Chained' },
};
const fallback = 'https://enka.network/ui/zzz/SuitNotesFromtheChained.png';

test('Notes From the Chained uses its set asset for every slot without mutating the record', () => {
    const before = structuredClone(notes);
    for (const position of [1, 2, 3, 4, 5, 6]) {
        assert.equal(discImageSource({ ...notes, position }), fallback);
    }
    assert.deepEqual(notes, before);
    assert.equal(discImageSource({ ...notes, icon: '   ' }), fallback);
    assert.equal(discImageSource({ ...notes, icon: undefined }), fallback);
});

test('imported artwork is preferred, then CDN fallback, then no URL without retrying failed sources', () => {
    const imported = 'https://example.test/imported.png';
    const disc = { ...notes, icon: imported };
    assert.equal(discImageSource(disc), imported);
    assert.equal(discImageSource(disc, new Set([imported])), fallback);
    assert.equal(
        discImageSource(disc, new Set([imported, fallback])),
        undefined,
    );
    assert.equal(
        discImageSource({ ...notes, icon: fallback }, new Set([fallback])),
        undefined,
    );
    assert.equal(
        discImageSource(
            { ...notes, icon: 'https://example.test/new.png' },
            new Set([imported, fallback]),
        ),
        'https://example.test/new.png',
    );
});

test('unknown sets never fabricate URLs from localized names or item IDs', () => {
    const unknown = {
        ...notes,
        id: 33841,
        set_effect: { id: 99999, name: 'Notes From the Chained' },
    };
    assert.equal(discImageSource(unknown), undefined);
    assert.equal(
        discImageSource({
            ...unknown,
            icon: 'https://example.test/unknown.png',
        }),
        'https://example.test/unknown.png',
    );
    assert.equal(
        discImageSource({
            ...notes,
            set_effect: { id: 33800, name: 'Localized name' },
        }),
        fallback,
    );
});

test('non-obvious filenames use explicit mappings instead of generated slugs', () => {
    for (const [id, name] of [
        [32300, 'SuitChaosMetal'],
        [32700, 'SuitBranch&BladeSong'],
        [32900, 'SuitShadow'],
        [33000, 'SuitSavior'],
    ]) {
        assert.equal(
            discImageSource({ ...notes, set_effect: { id } }),
            `https://enka.network/ui/zzz/${name}.png`,
        );
    }
});
