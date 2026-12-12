// Browser half of scripts/optimizer_settings.py: the same strict, versioned
// checks for preferences that arrive in a backup file instead of via the API.
import type { CapOptions } from './caps.ts';
import type { OptimizerSettings, Profile, Rule } from './optimizer.ts';

const METRICS = new Set([
    1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 232, 315, 316, 317, 318, 319, 323
]);
const RATING_STATS = new Set([
    '11103',
    '11102',
    '12103',
    '12102',
    '13103',
    '13102',
    '20103',
    '21103',
    '31203',
    '23203'
]);
export const INVALID_SETTINGS =
    'Invalid optimizer preferences. Reload and try again.';

export class InvalidSettingsError extends Error {
    constructor() {
        super(INVALID_SETTINGS);
    }
}
function require(ok: unknown): asserts ok {
    if (!ok) {
        throw new InvalidSettingsError();
    }
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
function record(value: unknown): Record<string, unknown> {
    require(isRecord(value));
    return value;
}
function numeric(value: unknown, limit = 1_000_000): number {
    require(
        typeof value === 'number' &&
            Number.isFinite(value) &&
            value >= 0 &&
            value <= limit
    );
    return value;
}
// ASCII digits only, as in Python; Number() and the UI disagree on others.
function identifier(value: unknown): string {
    require(typeof value === 'string' && /^[0-9]{1,30}$/.test(value));
    return value;
}
function field(source: Record<string, unknown>, key: string): unknown {
    require(Object.hasOwn(source, key));
    return source[key];
}
// Python treats None and '' as "no choice"; anything else must be an ID.
const optionalId = (value: unknown): string =>
    value === null || value === '' ? '' : identifier(value);

function rule(value: unknown): Rule {
    const r = record(value);
    const minimum = field(r, 'minimum');
    const cap = field(r, 'cap');
    return {
        weight: numeric(field(r, 'weight')),
        minimum: minimum === null ? null : numeric(minimum),
        cap: cap === null ? null : numeric(cap),
        afterCap: numeric(field(r, 'afterCap'), 1)
    };
}

function profile(value: unknown): Profile {
    const p = record(value);
    const rules: Record<string, Rule> = {};
    for (const [stat, r] of Object.entries(record(field(p, 'rules')))) {
        require(METRICS.has(Number(identifier(stat))));
        rules[stat] = rule(r);
    }
    const mains: Record<string, string> = {};
    for (const [slot, main] of Object.entries(record(field(p, 'mains')))) {
        require(['4', '5', '6'].includes(slot));
        mains[slot] = optionalId(main);
    }
    const result: Profile = {
        rules,
        mains,
        fourSet: optionalId(field(p, 'fourSet')),
        twoSet: optionalId(field(p, 'twoSet'))
    };
    if (Object.hasOwn(p, 'buildVariant')) {
        require(
            p.buildVariant === 'recommended' ||
                p.buildVariant === 'crit' ||
                p.buildVariant === 'anomaly'
        );
        result.buildVariant = p.buildVariant;
    }
    if (Object.hasOwn(p, 'ratingWeights')) {
        const weights = Object.entries(record(p.ratingWeights));
        require(weights.length <= 10);
        result.ratingWeights = {};
        for (const [stat, weight] of weights) {
            require(RATING_STATS.has(stat));
            result.ratingWeights[stat] = numeric(weight, 1);
        }
    }
    if (Object.hasOwn(p, 'anomalyTeamSize')) {
        require([1, 2, 3].includes(p.anomalyTeamSize as number));
        result.anomalyTeamSize = p.anomalyTeamSize as number;
    }
    if (Object.hasOwn(p, 'effectCaps')) {
        const caps = Object.entries(record(p.effectCaps));
        require(caps.length <= METRICS.size);
        const effectCaps: Record<string, CapOptions> = {};
        for (const [stat, options] of caps) {
            require(METRICS.has(Number(identifier(stat))));
            const o = record(options);
            const enabled = field(o, 'enabled');
            require(typeof enabled === 'boolean');
            const combatBonus = field(o, 'combatBonus');
            effectCaps[stat] = {
                enabled,
                afterCap: numeric(field(o, 'afterCap'), 1),
                combatBonus: combatBonus === null ? null : numeric(combatBonus)
            };
        }
        result.effectCaps = effectCaps;
    }
    return result;
}

/** Validated copy of saved preferences; throws InvalidSettingsError. */
export function validateSettings(value: unknown): OptimizerSettings {
    try {
        const v = record(value);
        require(field(v, 'version') === 1);
        const entries = Object.entries(record(field(v, 'profiles')));
        require(entries.length <= 500);
        const profiles: Record<string, Profile> = {};
        for (const [agent, p] of entries) {
            profiles[identifier(agent)] = profile(p);
        }
        const agents = field(v, 'lockedAgents');
        require(Array.isArray(agents) && agents.length <= 500);
        for (const a of agents) {
            require(Number.isInteger(a) && a > 0 && a < 10_000_000);
        }
        const discs = field(v, 'lockedDiscs');
        require(Array.isArray(discs) && discs.length <= 3000);
        for (const key of discs) {
            require(typeof key === 'string');
            const parts = key.split(':');
            require(parts.length === 2);
            identifier(parts[0]);
            require(['1', '2', '3', '4', '5', '6'].includes(parts[1]));
        }
        const stamp = field(v, 'discSnapshot');
        require(typeof stamp === 'string' && stamp.length <= 100);
        return {
            version: 1,
            profiles,
            lockedAgents: [...new Set(agents as number[])].sort(
                (a, b) => a - b
            ),
            lockedDiscs: [...new Set(discs as string[])].sort(),
            discSnapshot: stamp
        };
    } catch {
        // Any malformed shape, not only the checks above, is the same error.
        throw new InvalidSettingsError();
    }
}
