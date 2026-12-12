import { expect, test } from 'hypotes';
import { agentSlug, findAgent, parseRoute, routePath } from '../src/route.ts';

test('agent names become stable URL slugs', () => {
    expect(agentSlug({ name: 'Soldier 0 - Anby' })).toBe('soldier-0-anby');
    expect(agentSlug({ name: 'Orphie & Magus' })).toBe('orphie-magus');
    expect(agentSlug({ name: 'Astra Yao' })).toBe('astra-yao');
});

test('paths map to views and back', () => {
    expect(parseRoute('/')).toStrictEqual({ view: 'agents', agent: null });
    expect(parseRoute('/agents')).toStrictEqual({
        view: 'agents',
        agent: null
    });
    expect(parseRoute('/agents/Astra-Yao')).toStrictEqual({
        view: 'agents',
        agent: 'astra-yao'
    });
    expect(parseRoute('/discs')).toStrictEqual({ view: 'discs', agent: null });
    expect(parseRoute('/optimize/')).toStrictEqual({
        view: 'optimizer',
        agent: null
    });
    // Unknown and malformed paths fall back to Agents rather than throwing.
    expect(parseRoute('/nope')).toStrictEqual({ view: 'agents', agent: null });
    expect(parseRoute('/agents/%E0%A4%A')).toStrictEqual({
        view: 'agents',
        agent: null
    });
    expect(routePath('optimizer')).toBe('/optimize');
    expect(routePath('discs', { name: 'Jane' })).toBe('/discs');
    expect(routePath('agents', { name: 'Ye Shunguang' })).toBe('/agents/ye-shunguang');
});

test('slugs and numeric IDs both find an agent', () => {
    const agents = [
        { id: 1091, name: 'Miyabi' },
        { id: 1381, name: 'Soldier 0 - Anby' }
    ];
    expect(findAgent(agents, 'soldier-0-anby')?.id).toBe(1381);
    expect(findAgent(agents, '1091')?.name).toBe('Miyabi');
    expect(findAgent(agents, 'unknown')).toBeUndefined();
});
