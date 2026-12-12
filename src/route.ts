import type { View } from './workspace.ts';

export interface Route {
    view: View;
    /** Agent slug from /agents/<slug>, resolved once builds are loaded. */
    agent: string | null;
}

const paths: Record<View, string> = {
    agents: '/agents',
    discs: '/discs',
    optimizer: '/optimize',
};

/** URL-safe agent name: "Soldier 0 - Anby" → "soldier-0-anby". */
export const agentSlug = (agent: { name: string }) =>
    agent.name
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');

export function parseRoute(pathname: string): Route {
    let parts: string[];
    try {
        parts = pathname.split('/').filter(Boolean).map(decodeURIComponent);
    } catch {
        parts = [];
    }
    const [first, second] = parts;
    if (first === 'discs') return { view: 'discs', agent: null };
    if (first === 'optimize') return { view: 'optimizer', agent: null };
    return {
        view: 'agents',
        agent: first === 'agents' && second ? second.toLowerCase() : null,
    };
}

export function routePath(view: View, agent?: { name: string } | null) {
    return view === 'agents' && agent
        ? `${paths.agents}/${agentSlug(agent)}`
        : paths[view];
}

/** Match a slug, or a numeric agent ID for links built from IDs. */
export function findAgent<T extends { id: number; name: string }>(
    agents: T[],
    slug: string,
): T | undefined {
    return (
        agents.find((a) => agentSlug(a) === slug) ??
        agents.find((a) => String(a.id) === slug)
    );
}
