import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { agentProperties } from '../src/stats.ts';

const read = (path) =>
    JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const data = read('../src/game-data.json');
const { agents } = read('./fixtures/stats/hoyolab-totals.json');

const sources = (agent, promotion, change = {}) => ({
    agentId: agent.id,
    level: agent.level,
    promotion,
    core: agent.core,
    specialty: agent.specialty,
    element: agent.element,
    weapon: agent.w_engine,
    discs: agent.discs,
    ...change,
});
// Promotion p allows levels 10(p-1) to 10p; at a breakpoint both are possible.
const promotions = (level) =>
    [1, 2, 3, 4, 5, 6].filter((p) => 10 * (p - 1) <= level && level <= 10 * p);
// HoYoLAB's values that are present, and what the calculator says for them.
function compare(agent, computed) {
    const mismatches = [];
    for (const reported of agent.properties) {
        const mine = computed.find((p) => p.type === reported.type);
        if (reported.final && mine?.final !== reported.final)
            mismatches.push(
                `${reported.type} total ${mine?.final} ≠ ${reported.final}`,
            );
        if (reported.value && mine?.value !== reported.value)
            mismatches.push(
                `${reported.type} base ${mine?.value} ≠ ${reported.value}`,
            );
    }
    return mismatches;
}

test('every HoYoLAB total and base value is reproduced from game data', () => {
    let checked = 0;
    for (const agent of agents) {
        const results = promotions(agent.level).map((p) =>
            compare(agent, agentProperties(sources(agent, p), data)),
        );
        // At a breakpoint, one of the two promotions must match everything.
        const best = results.reduce((a, b) => (b.length < a.length ? b : a));
        assert.deepEqual(best, [], `agent ${agent.id} at level ${agent.level}`);
        checked += agent.properties.filter((p) => p.final).length;
    }
    assert.ok(checked >= 485, `${checked} totals checked`);
});

test('the same rows HoYoLAB lists, in its order', () => {
    for (const agent of agents) {
        const [promotion] = promotions(agent.level).slice(-1);
        assert.deepEqual(
            agentProperties(sources(agent, promotion), data).map((p) => p.type),
            agent.properties.map((p) => p.type),
            `agent ${agent.id}`,
        );
    }
});

test('Ben converts DEF to ATK only at core levels with a confirmed ratio', () => {
    const ben = agents.find((a) => a.id === 1121);
    const atk = (core) =>
        agentProperties(sources(ben, 2, { core }), data).find(
            (p) => p.type === 2,
        );
    assert.equal(atk(1).final, '577');
    assert.equal(atk(6).final, '');
    // Base ATK does not need the ratio, so it is still reported.
    assert.equal(atk(6).value, '515');
});

test('Sheer Force is reported only for Rupture agents with a confirmed HP ratio', () => {
    const confirmed = agents.find((a) => a.id === 1371);
    const row = (change) =>
        agentProperties(sources(confirmed, 6, change), data).find(
            (p) => p.type === 19,
        );
    assert.match(row().final, /^[0-9]+$/);
    // The same build on a Rupture agent whose core passive is not confirmed:
    // its Sheer Force is left blank, and the other totals are still reported.
    const unconfirmed = Object.keys(data.agents)
        .map(Number)
        .find((id) => id !== 1371 && id !== 1441 && id !== 1611);
    const rows = agentProperties(
        sources(confirmed, 6, { agentId: unconfirmed }),
        data,
    );
    assert.equal(rows.find((p) => p.type === 19).final, '');
    assert.notEqual(rows.find((p) => p.type === 2).final, '');
});

test('unknown agents, sets and stats never produce a guessed total', () => {
    const remielle = agents.find((a) => a.id === 1581);
    assert.equal(
        agentProperties(sources(remielle, 6, { agentId: 999 }), data),
        null,
    );
    assert.equal(agentProperties(sources(remielle, 7), data), null);
    const finals = (change) =>
        agentProperties(sources(remielle, 6, change), data).map((p) => p.final);
    const newSet = remielle.discs.map((d) => ({
        ...d,
        set_effect: { id: 99900 },
    }));
    assert.ok(finals({ discs: newSet }).every((f) => f === ''));
    const newStat = {
        ...remielle.w_engine,
        properties: [{ type: 99999, value: '5%' }],
    };
    assert.ok(finals({ weapon: newStat }).every((f) => f === ''));
    // Agents whose game data has stats this calculator does not model.
    const armorer = agentProperties(
        sources(remielle, 6, { agentId: 1611, specialty: 7 }),
        data,
    );
    assert.ok(armorer.every((p) => p.final === ''));
});

test('an agent with nothing equipped still has base totals', () => {
    const remielle = agents.find((a) => a.id === 1581);
    const bare = agentProperties(
        sources(remielle, 6, { weapon: null, discs: [] }),
        data,
    );
    const stat = (type) => bare.find((p) => p.type === type);
    assert.equal(stat(1).final, '7482');
    assert.equal(stat(2).final, '823');
    assert.equal(stat(5).final, '5.0%');
    assert.equal(stat(11).final, '1.20');
});
