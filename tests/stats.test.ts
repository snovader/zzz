import { readFileSync } from 'node:fs';
import { expect, test } from 'hypotes';
import { agentProperties, type GameData, type StatSources } from '../src/stats.ts';
import type { Disc, Stat } from '../src/types.ts';

// An agent of the fixture: its equipment and the totals that HoYoLAB reported.
// The equipment holds only the fields that the calculator reads.
interface ReportedAgent {
    id: number;
    level: number;
    core: number;
    specialty: number;
    element: number;
    w_engine: StatSources['weapon'];
    discs: Disc[];
    properties: Stat[];
}

const read = (path: string): unknown =>
    JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const data = read('../src/game-data.json') as GameData;
const { agents } = read('./fixtures/stats/hoyolab-totals.json') as {
    agents: ReportedAgent[];
};

function reported(id: number): ReportedAgent {
    const agent = agents.find(a => a.id === id);
    if (agent == null) {
        throw new Error(`The fixture has no agent ${id}.`);
    }
    return agent;
}
const sources = (
    agent: ReportedAgent,
    promotion: number,
    change: Partial<StatSources> = {}
): StatSources => ({
    agentId: agent.id,
    level: agent.level,
    promotion,
    core: agent.core,
    specialty: agent.specialty,
    element: agent.element,
    weapon: agent.w_engine,
    discs: agent.discs,
    ...change
});
// Promotion p allows levels 10(p-1) to 10p; at a breakpoint both are possible.
const promotions = (level: number): number[] =>
    [1, 2, 3, 4, 5, 6].filter(p => 10 * (p - 1) <= level && level <= 10 * p);
// HoYoLAB's values that are present, and what the calculator says for them.
function compare(agent: ReportedAgent, computed: Stat[] | null): string[] {
    if (computed == null) {
        return ['no totals computed'];
    }
    const mismatches: string[] = [];
    for (const theirs of agent.properties) {
        const mine = computed.find(p => p.type === theirs.type);
        if (theirs.final && mine?.final !== theirs.final) {
            mismatches.push(`${theirs.type} total ${mine?.final} ≠ ${theirs.final}`);
        }
        if (theirs.value && mine?.value !== theirs.value) {
            mismatches.push(`${theirs.type} base ${mine?.value} ≠ ${theirs.value}`);
        }
    }
    return mismatches;
}

test('every HoYoLAB total and base value is reproduced from game data', () => {
    let checked = 0;
    for (const agent of agents) {
        const results = promotions(agent.level).map(p =>
            compare(agent, agentProperties(sources(agent, p), data))
        );
        // At a breakpoint, one of the two promotions must match everything.
        const best = results.reduce((a, b) => (b.length < a.length ? b : a));
        expect(best, `agent ${agent.id} at level ${agent.level}`).toStrictEqual([]);
        checked += agent.properties.filter(p => p.final).length;
    }
    expect(checked, `${checked} totals checked`).toBeGreaterThanOrEqual(485);
});

test('the same rows HoYoLAB lists, in its order', () => {
    for (const agent of agents) {
        const [promotion] = promotions(agent.level).slice(-1);
        expect(
            agentProperties(sources(agent, promotion), data)?.map(p => p.type),
            `agent ${agent.id}`
        ).toStrictEqual(agent.properties.map(p => p.type));
    }
});

test('Ben converts DEF to ATK only at core levels with a confirmed ratio', () => {
    const ben = reported(1121);
    const atk = (core: number): Stat | undefined =>
        agentProperties(sources(ben, 2, { core }), data)?.find(p => p.type === 2);
    expect(atk(1)?.final).toBe('577');
    expect(atk(6)?.final).toBe('');
    // Base ATK does not need the ratio, so it is still reported.
    expect(atk(6)?.value).toBe('515');
});

test('Sheer Force is reported only for Rupture agents with a confirmed HP ratio', () => {
    const confirmed = reported(1371);
    const row = (change?: Partial<StatSources>): Stat | undefined =>
        agentProperties(sources(confirmed, 6, change), data)?.find(p => p.type === 19);
    expect(row()?.final).toMatch(/^[0-9]+$/);
    // The same build on a Rupture agent whose core passive is not confirmed:
    // its Sheer Force is left blank, and the other totals are still reported.
    const unconfirmed = Object.keys(data.agents)
        .map(Number)
        .find(id => id !== 1371 && id !== 1441 && id !== 1611);
    if (unconfirmed == null) {
        throw new Error('The game data has no agent without a confirmed ratio.');
    }
    const rows = agentProperties(sources(confirmed, 6, { agentId: unconfirmed }), data);
    expect(rows?.find(p => p.type === 19)?.final).toBe('');
    expect(rows?.find(p => p.type === 2)?.final).not.toBe('');
});

test('unknown agents, sets and stats never produce a guessed total', () => {
    const remielle = reported(1581);
    expect(agentProperties(sources(remielle, 6, { agentId: 999 }), data)).toBeNull();
    expect(agentProperties(sources(remielle, 7), data)).toBeNull();
    const finals = (change: Partial<StatSources>): Array<string | undefined> | undefined =>
        agentProperties(sources(remielle, 6, change), data)?.map(p => p.final);
    const newSet = remielle.discs.map(d => ({ ...d, set_effect: { id: 99900 } }) as Disc);
    expect(finals({ discs: newSet })?.every(f => f === '')).toBeTruthy();
    const newStat = {
        ...remielle.w_engine,
        properties: [{ type: 99999, value: '5%' }]
    } as StatSources['weapon'];
    expect(finals({ weapon: newStat })?.every(f => f === '')).toBeTruthy();
    // Agents whose game data has stats this calculator does not model.
    const armorer = agentProperties(sources(remielle, 6, { agentId: 1611, specialty: 7 }), data);
    expect(armorer?.every(p => p.final === '')).toBeTruthy();
});

test('an agent with nothing equipped still has base totals', () => {
    const remielle = reported(1581);
    const bare = agentProperties(sources(remielle, 6, { weapon: null, discs: [] }), data);
    const stat = (type: number): Stat | undefined => bare?.find(p => p.type === type);
    expect(stat(1)?.final).toBe('7482');
    expect(stat(2)?.final).toBe('823');
    expect(stat(5)?.final).toBe('5.0%');
    expect(stat(11)?.final).toBe('1.20');
});
