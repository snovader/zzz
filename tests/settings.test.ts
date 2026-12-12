// Browser half of the preference rules in scripts/optimizer_settings.py, for
// preferences that arrive in a backup file. The first cases mirror
// tests/test_optimizer_settings.py; both sides must accept and reject alike.
import { expect, test } from 'hypotes';
import { validateSettings, InvalidSettingsError } from '../src/settings.ts';

// Preferences as a file holds them. The tests turn a valid value into an
// invalid one, so the fields that they change accept any value.
interface StoredRule {
    weight: unknown;
    minimum?: unknown;
    cap: unknown;
    afterCap: unknown;
}
interface StoredProfile {
    rules: Record<string, StoredRule>;
    mains: Record<string, string>;
    fourSet?: unknown;
    twoSet: string;
    buildVariant?: unknown;
    anomalyTeamSize?: unknown;
    ratingWeights?: unknown;
    effectCaps?: unknown;
}
interface StoredSettings {
    version: number;
    profiles: Record<string, StoredProfile>;
    lockedAgents: number[];
    lockedDiscs: string[];
    discSnapshot: string;
}

const settings = (): StoredSettings => ({
    version: 1,
    profiles: {
        1011: {
            rules: {
                2: { weight: 0.01, minimum: 2000, cap: 3000, afterCap: 0.2 }
            },
            mains: { 4: '20103' },
            fourSet: '31000',
            twoSet: '31100'
        }
    },
    lockedAgents: [1011],
    lockedDiscs: ['1011:1'],
    discSnapshot: '123:2026-01-01T00:00:00+00:00'
});
const expectInvalid = (change: (value: StoredSettings) => void): void => {
    const value = settings();
    change(value);
    expect(() => validateSettings(value)).toThrow(InvalidSettingsError);
};

test('rejects non-finite weights and unknown versions', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, true, '1']) {
        expectInvalid(v => {
            v.profiles['1011'].rules['2'].weight = bad;
        });
    }
    expectInvalid(v => {
        v.version = 2;
    });
});

test('rejects invalid slots, taper and missing fields', () => {
    expectInvalid(v => {
        v.lockedDiscs = ['1011:7'];
    });
    expectInvalid(v => {
        v.lockedDiscs = ['1011:1:2'];
    });
    expectInvalid(v => {
        v.profiles['1011'].rules['2'].afterCap = 2;
    });
    expectInvalid(v => {
        delete v.profiles['1011'].rules['2'].minimum;
    });
    expectInvalid(v => {
        delete v.profiles['1011'].fourSet;
    });
    expectInvalid(v => {
        v.profiles['1011'].mains = { 3: '11103' };
    });
    expectInvalid(v => {
        v.profiles['1011'].rules = { 10: v.profiles['1011'].rules['2'] };
    });
});

test('identifiers accept only ASCII digits', () => {
    for (const bad of ['١٠١١', '²', '1011\n', '']) {
        expectInvalid(v => {
            v.profiles[bad] = v.profiles['1011'];
            delete v.profiles['1011'];
        });
    }
    expectInvalid(v => {
        v.profiles['1011'].fourSet = '３';
    });
});

test('optional profile fields are checked when present', () => {
    expectInvalid(v => {
        v.profiles['1011'].buildVariant = 'tank';
    });
    for (const size of [0, 4, true, 2.5]) {
        expectInvalid(v => {
            v.profiles['1011'].anomalyTeamSize = size;
        });
    }
    expectInvalid(v => {
        v.profiles['1011'].ratingWeights = { 12101: 1 };
    });
    expectInvalid(v => {
        v.profiles['1011'].ratingWeights = { 12102: 2 };
    });
    expectInvalid(v => {
        v.profiles['1011'].effectCaps = {
            2: { enabled: 'yes', afterCap: 0, combatBonus: null }
        };
    });
});

test('normalizes like the local API', () => {
    const value = settings();
    value.lockedAgents = [3, 1011, 3];
    value.lockedDiscs = ['1011:2', '1011:1', '1011:2'];
    Object.assign(value.profiles['1011'], {
        guidance: { derived: true },
        fourSet: null,
        buildVariant: 'crit',
        anomalyTeamSize: 2,
        ratingWeights: { 12102: 0.5 },
        effectCaps: { 2: { enabled: false, afterCap: 0, combatBonus: 300 } }
    });
    expect(validateSettings(value)).toStrictEqual({
        version: 1,
        profiles: {
            1011: {
                rules: {
                    2: {
                        weight: 0.01,
                        minimum: 2000,
                        cap: 3000,
                        afterCap: 0.2
                    }
                },
                mains: { 4: '20103' },
                fourSet: '',
                twoSet: '31100',
                buildVariant: 'crit',
                anomalyTeamSize: 2,
                ratingWeights: { 12102: 0.5 },
                effectCaps: {
                    2: { enabled: false, afterCap: 0, combatBonus: 300 }
                }
            }
        },
        lockedAgents: [3, 1011],
        lockedDiscs: ['1011:1', '1011:2'],
        discSnapshot: '123:2026-01-01T00:00:00+00:00'
    });
});
