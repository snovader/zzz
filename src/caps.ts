import { clean } from './data.ts';
import type { Agent } from './types.ts';

export interface CapOptions {
    enabled: boolean;
    afterCap: number;
    combatBonus: number | null;
}
export interface CapContext {
    effectCaps?: Record<string, CapOptions>;
    anomalyTeamSize?: number;
}
export interface EffectCap {
    stat: number;
    threshold: number | null;
    effect: string;
    scope: 'initial' | 'combat';
    condition: string;
    remaining: string;
    source: string;
    sourceText: string;
    defaultAfterCap: number;
}
const guide = (slug: string): string =>
    `https://www.prydwen.gg/zenless/characters/${slug}`;
const cache = new WeakMap<Agent, Map<number, EffectCap[]>>();

// Match only known effects in the imported English skill descriptions. Missing
// or changed wording yields an unresolved note, never a guessed endgame cap.
export function effectCaps(
    agent: Agent,
    context: CapContext = {}
): EffectCap[] {
    const teamSize = context.anomalyTeamSize ?? 0;
    const stored = cache.get(agent)?.get(teamSize);
    if (stored) {
        return stored;
    }
    const text = (agent.skills ?? [])
        .flatMap(s => s.items.map(i => clean(i.text)))
        .join('\n');
    const out: EffectCap[] = [];
    const add = (
        stat: number,
        threshold: number | null,
        effect: string,
        slug: string,
        match: RegExpMatchArray | null,
        condition = '',
        scope: EffectCap['scope'] = 'initial',
        remaining = 'Extra stats can still improve personal damage or survival; the named buff no longer grows.',
        defaultAfterCap = 0
    ): void => {
        out.push({
            stat,
            threshold:
                threshold !== null &&
                Number.isFinite(threshold) &&
                threshold > 0
                    ? threshold
                    : null,
            effect,
            scope,
            condition,
            remaining,
            source: guide(slug),
            sourceText: match?.[0] ?? '',
            defaultAfterCap
        });
    };
    let m: RegExpMatchArray | null;
    switch (agent.id) {
        case 1591:
            m = text.match(/increases Sigrid's CRIT Rate by ([\d.]+)%/);
            add(
                5,
                m && +m[1] < 100 ? 100 - +m[1] : null,
                'Aerial Patrol Spear CRIT Rate',
                'sigrid',
                m,
                'Assumes the Core CRIT Rate buff is active. The initial-stat target subtracts the imported skill bonus from 100%; other team and W-engine combat bonuses are not included. Disable this cap to score outside the buff window.',
                'initial',
                'Extra CRIT Rate only helps outside this buff window; CRIT DMG and ATK can still improve damage.'
            );
            break;
        case 1421:
            m = text.match(
                /Sheer Force boost equal to ([\d.]+)% of Pan Yinhu's initial ATK[\s\S]*?Sheer Force provided by this effect cannot exceed ([\d.]+) points/
            );
            add(
                2,
                m ? (+m[2] * 100) / +m[1] : null,
                'Meridian Flow Sheer Force buff',
                'pan-yinhu',
                m,
                'Meridian Flow active after the receiving Agent enters through Quick Assist or Chain Attack. Uses the imported Core skill values.'
            );
            break;
        case 1491:
            m = text.match(
                /equal to ([\d.]+)% of Sunna's initial ATK, up to a maximum of ([\d.]+) ATK/
            );
            add(
                2,
                m ? (+m[2] * 100) / +m[1] : null,
                'Team ATK buff',
                'sunna',
                m,
                'Angelic Chord-ination active.'
            );
            break;
        case 1311: {
            m = text.match(
                /equal to ([\d.]+)% of Astra Yao's initial ATK, up to a maximum of ([\d.]+)/
            );
            let rate = m ? +m[1] : 0;
            let maximum = m ? +m[2] : 0;
            let condition = 'Idyllic Cadenza ATK buff active.';
            if (agent.rank >= 2) {
                const rankText = clean(
                    agent.ranks?.find(r => r.position === 2)?.desc ?? ''
                );
                const extra = rankText.match(
                    /further increased by ([\d.]+)%.*increased maximum of ([\d.]+)/s
                );
                if (extra) {
                    rate += +extra[1];
                    maximum += +extra[2];
                    condition += ' Includes Mindscape 2.';
                } else {
                    rate = 0;
                    condition +=
                        ' Mindscape 2 could not be resolved from this import.';
                }
            }
            add(
                2,
                rate ? (maximum * 100) / rate : null,
                'ATK buff',
                'astra-yao',
                m,
                condition
            );
            break;
        }
        case 1411:
            m = text.match(
                /equal to ([\d.]+)% of Yuzuha's initial ATK, up to a maximum increase of ([\d.]+)/
            );
            add(
                2,
                m ? (+m[2] * 100) / +m[1] : null,
                'Tanuki Wish ATK buff',
                'ukinami-yuzuha',
                m,
                'Tanuki Wish active.'
            );
            m = text.match(
                /When Yuzuha's Anomaly Mastery is at ([\d.]+), she grants the full buff effect/
            );
            add(
                7,
                m ? +m[1] : null,
                'Anomaly buildup and damage buffs',
                'ukinami-yuzuha',
                m,
                'Additional Ability active. Enter the assumed flat in-combat AM bonus in Optimize › Advanced; W-engine and team bonuses are not inferred.',
                'combat',
                'Extra AM can still improve Yuzuha’s own anomaly buildup.'
            );
            break;
        case 1581:
            m = text.match(
                /equal to ([\d.]+)%?\/([\d.]+)%?\/([\d.]+)% of Remielle's initial ATK, up to a maximum increase of ([\d.]+)/
            );
            add(
                2,
                m && teamSize >= 1 && teamSize <= 3
                    ? (+m[4] * 100) / +m[teamSize]
                    : null,
                'Team ATK buff',
                'remielle',
                m,
                teamSize
                    ? `${teamSize} Anomaly Agent(s) in Remielle’s actual team; Additional Ability active.`
                    : `Requires the actual Anomaly team size, including Remielle. Three-Anomaly threshold from this import: ${m ? ((+m[4] * 100) / +m[3]).toLocaleString() : 'unavailable'}. Set the team size in Optimize; an allocation group is not a team.`
            );
            break;
        case 1451:
            m = text.match(
                /When Lucia's initial Max HP reaches ([\d.]+), the above bonus effect reaches its maximum value/
            );
            add(
                1,
                m ? +m[1] : null,
                'Darkbreaker Sheer Force buff',
                'lucia',
                m,
                'Darkbreaker active after a Harmony.'
            );
            break;
        case 1341:
            m = text.match(
                /This bonus reaches its maximum when Zhao's initial Max HP reaches ([\d.]+)/
            );
            add(
                1,
                m ? +m[1] : null,
                'Team damage bonus',
                'zhao',
                m,
                'Additional Ability active and Zhao within an Ether Veil.'
            );
            break;
        case 1131:
            m = text.match(
                /increased by ([\d.]+)% of her initial ATK, up to ([\d.]+)/
            );
            add(
                2,
                m ? (+m[2] * 100) / +m[1] : null,
                'Fly the Flag ATK buff',
                'soukaku',
                m,
                'Consuming Vortex doubles the buff ceiling but does not change the required ATK.'
            );
            break;
        case 1151:
            m = text.match(
                /ATK increases by ([\d.]+)% of Lucy's initial ATK \+ ([\d.]+), up to a maximum of ([\d.]+)/
            );
            add(
                2,
                m ? ((+m[3] - +m[2]) * 100) / +m[1] : null,
                'Cheer On! ATK buff',
                'lucy',
                m,
                'Uses the imported Special skill values, including skill-level increases.'
            );
            break;
        case 1261:
            m = text.match(
                /Anomaly Proficiency exceeds ([\d.]+), each extra point raises her ATK by ([\d.]+), up to a maximum of ([\d.]+)/
            );
            add(
                8,
                m ? +m[1] + +m[3] / +m[2] : null,
                'Passion-state ATK conversion',
                'jane-doe',
                m,
                'Passion active. In-combat AP bonuses must be entered explicitly in Optimize › Advanced.',
                'combat',
                'AP above this threshold still increases anomaly damage. Above-cap score weight defaults to 100%; this is not a cap on AP damage.',
                1
            );
            break;
        case 1481:
            m = text.match(
                /initial CRIT Rate surpasses ([\d.]+)%, her Impact increases by ([\d.]+) for each additional 1%, up to a maximum increase of ([\d.]+)/
            );
            add(
                5,
                m ? +m[1] + +m[3] / +m[2] : null,
                'CRIT Rate to Impact conversion',
                'dialyn',
                m,
                'Uses initial CRIT Rate. At lower Core levels the conversion threshold can exceed 100%.',
                'initial',
                'CRIT chance itself stops at 100%; this separate conversion uses the threshold shown.'
            );
            break;
    }
    if (!cache.has(agent)) {
        cache.set(agent, new Map());
    }
    cache.get(agent)!.set(teamSize, out);
    return out;
}
export function capOptions(cap: EffectCap, context: CapContext): CapOptions {
    return (
        context.effectCaps?.[cap.stat] ?? {
            enabled: true,
            afterCap: cap.defaultAfterCap,
            combatBonus: null
        }
    );
}
export function scoringCap(cap: EffectCap, context: CapContext): number | null {
    const options = capOptions(cap, context);
    if (!options.enabled || cap.threshold === null) {
        return null;
    }
    if (cap.scope === 'combat' && options.combatBonus === null) {
        return null;
    }
    return Math.max(
        0,
        cap.threshold - (cap.scope === 'combat' ? options.combatBonus! : 0)
    );
}
