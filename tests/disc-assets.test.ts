import { expect, test } from 'hypotes';
import { discImageSource } from '../src/disc-assets.ts';
import type { Disc } from '../src/types.ts';

// The fixtures hold only the fields that the image source reads
const set = (effect: Partial<Disc['set_effect']>): Disc['set_effect'] =>
    effect as Disc['set_effect'];
const notes = {
    id: -1,
    icon: '',
    position: 1,
    set_effect: set({ id: 33800, name: 'Notes From the Chained' })
} as Disc;
const fallback = 'https://enka.network/ui/zzz/SuitNotesFromtheChained.png';

test('Notes From the Chained uses its set asset for every slot without mutating the record', () => {
    const before = structuredClone(notes);
    for (const position of [1, 2, 3, 4, 5, 6]) {
        expect(discImageSource({ ...notes, position })).toBe(fallback);
    }
    expect(notes).toStrictEqual(before);
    expect(discImageSource({ ...notes, icon: '   ' })).toBe(fallback);
    // A disc that was stored without an icon, which the type does not allow
    const iconless = { ...notes, icon: undefined } as unknown as Disc;
    expect(discImageSource(iconless)).toBe(fallback);
});

test('imported artwork is preferred, then CDN fallback, then no URL without retrying failed sources', () => {
    const imported = 'https://example.test/imported.png';
    const disc = { ...notes, icon: imported };
    expect(discImageSource(disc)).toBe(imported);
    expect(discImageSource(disc, new Set([imported]))).toBe(fallback);
    expect(discImageSource(disc, new Set([imported, fallback]))).toBeUndefined();
    expect(discImageSource({ ...notes, icon: fallback }, new Set([fallback]))).toBeUndefined();
    expect(
        discImageSource(
            { ...notes, icon: 'https://example.test/new.png' },
            new Set([imported, fallback])
        )
    ).toBe('https://example.test/new.png');
});

test('unknown sets never fabricate URLs from localized names or item IDs', () => {
    const unknown = {
        ...notes,
        id: 33841,
        set_effect: set({ id: 99999, name: 'Notes From the Chained' })
    };
    expect(discImageSource(unknown)).toBeUndefined();
    expect(
        discImageSource({
            ...unknown,
            icon: 'https://example.test/unknown.png'
        })
    ).toBe('https://example.test/unknown.png');
    expect(
        discImageSource({
            ...notes,
            set_effect: set({ id: 33800, name: 'Localized name' })
        })
    ).toBe(fallback);
});

test('non-obvious filenames use explicit mappings instead of generated slugs', () => {
    const names: Array<[number, string]> = [
        [32300, 'SuitChaosMetal'],
        [32700, 'SuitBranch&BladeSong'],
        [32900, 'SuitShadow'],
        [33000, 'SuitSavior']
    ];
    for (const [id, name] of names) {
        expect(discImageSource({ ...notes, set_effect: set({ id }) })).toBe(
            `https://enka.network/ui/zzz/${name}.png`
        );
    }
});
