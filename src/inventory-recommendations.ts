import type { DiscEntry } from './data.ts';
import type { Profile } from './optimizer.ts';
import {
    displayRecommendations,
    recommendedProfile,
} from './recommendations.ts';
import type { Agent, Stat } from './types.ts';

export interface DiscAgentMatch {
    agent: Agent;
    main: Stat[];
    substats: Stat[];
}

// Compare the guide's set names exactly apart from typography, not by substring
// or fuzzy matching. Imported item-type IDs are not the guide's set identifiers.
const setName = (name: string) =>
    name
        .normalize('NFKC')
        .trim()
        .toLowerCase()
        .replace(/[‘’]/g, "'")
        .replace(/\s+/g, ' ');

// A set-and-stat browsing shortlist, not a build-score test. Prepare the
// roster once; resolving profiles inside the disc × agent loop is expensive.
export function inventoryRecommendations(
    entries: DiscEntry[],
    agents: Agent[],
    profiles: Record<string, Profile> = {},
): Map<string, DiscAgentMatch[]> {
    const roster = [...agents]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((agent) => {
            const profile = profiles[agent.id] ?? recommendedProfile(agent);
            return {
                agent,
                sets: new Set((profile.guidance?.sets ?? []).map(setName)),
                substats: new Set(
                    displayRecommendations(agent, profile).stats.map(
                        (stat) => stat.type,
                    ),
                ),
                mains: Object.fromEntries(
                    [4, 5, 6].map((slot) => [
                        slot,
                        new Set(
                            profile.mains[slot]
                                ? [Number(profile.mains[slot])]
                                : (profile.guidance?.mains[slot] ?? []),
                        ),
                    ]),
                ),
            };
        });
    return new Map(
        entries
            .filter((entry) => !entry.wearer)
            .map(({ key, disc }) => {
                const matches = roster.flatMap(
                    ({ agent, substats, mains, sets }) => {
                        // Set and stat suitability must belong to the SAME agent.
                        // Equipped/default optimizer requirements are not evidence
                        // that a set is recommended. Missing set guidance fails closed.
                        if (!sets.has(setName(disc.set_effect.name))) return [];
                        // Imported recommended flags belong to the original wearer, not
                        // another candidate Agent. Match exact types (flat ≠ percentage).
                        const matchedSubs = disc.properties.filter((stat) =>
                            substats.has(stat.type),
                        );
                        const main = disc.main_properties.filter((stat) =>
                            mains[disc.position]?.has(stat.type),
                        );
                        // Variable-main slots must match a slot-specific main;
                        // useful substats cannot rescue the wrong main stat.
                        const suitable =
                            disc.position >= 4
                                ? main.length > 0
                                : matchedSubs.length > 0;
                        return suitable
                            ? [{ agent, main, substats: matchedSubs }]
                            : [];
                    },
                );
                return [key, matches];
            }),
    );
}
