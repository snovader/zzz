import assert from 'node:assert/strict';
import test from 'node:test';
import { agentSlug, findAgent, parseRoute, routePath } from '../src/route.ts';

test('agent names become stable URL slugs', () => {
    assert.equal(agentSlug({ name: 'Soldier 0 - Anby' }), 'soldier-0-anby');
    assert.equal(agentSlug({ name: 'Orphie & Magus' }), 'orphie-magus');
    assert.equal(agentSlug({ name: 'Astra Yao' }), 'astra-yao');
});

test('paths map to views and back', () => {
    assert.deepEqual(parseRoute('/'), { view: 'agents', agent: null });
    assert.deepEqual(parseRoute('/agents'), { view: 'agents', agent: null });
    assert.deepEqual(parseRoute('/agents/Astra-Yao'), {
        view: 'agents',
        agent: 'astra-yao',
    });
    assert.deepEqual(parseRoute('/discs'), { view: 'discs', agent: null });
    assert.deepEqual(parseRoute('/optimize/'), {
        view: 'optimizer',
        agent: null,
    });
    // Unknown and malformed paths fall back to Agents rather than throwing.
    assert.deepEqual(parseRoute('/nope'), { view: 'agents', agent: null });
    assert.deepEqual(parseRoute('/agents/%E0%A4%A'), {
        view: 'agents',
        agent: null,
    });
    assert.equal(routePath('optimizer'), '/optimize');
    assert.equal(routePath('discs', { name: 'Jane' }), '/discs');
    assert.equal(
        routePath('agents', { name: 'Ye Shunguang' }),
        '/agents/ye-shunguang',
    );
});

test('slugs and numeric IDs both find an agent', () => {
    const agents = [
        { id: 1091, name: 'Miyabi' },
        { id: 1381, name: 'Soldier 0 - Anby' },
    ];
    assert.equal(findAgent(agents, 'soldier-0-anby')?.id, 1381);
    assert.equal(findAgent(agents, '1091')?.name, 'Miyabi');
    assert.equal(findAgent(agents, 'unknown'), undefined);
});
