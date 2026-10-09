import assert from 'node:assert/strict';
import test from 'node:test';
import {
    canDiscard,
    canInclude,
    dismissSession,
    replacesInventory,
    sessionToRecover,
} from '../src/android-session.ts';

function store(initial = {}) {
    const values = new Map(Object.entries(initial));
    return {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, String(value)),
    };
}

const session = (status, items, coverageVerified = false) => ({
    status,
    scope: { coverageVerified },
    items,
});
const capture = (included, issues = [], disc = {}) => ({
    included,
    issues,
    disc,
});

test('a scan set aside with Start another scan is not recovered again', () => {
    const local = store();
    assert.equal(sessionToRecover('a'.repeat(32), local), 'a'.repeat(32));
    dismissSession(local, 'a'.repeat(32));
    assert.equal(sessionToRecover('a'.repeat(32), local), null);
    assert.equal(sessionToRecover('b'.repeat(32), local), 'b'.repeat(32));
    assert.equal(sessionToRecover(null, local), null);
});

test('corrupt dismissal storage falls back to normal recovery', () => {
    const local = store({ 'zzz-android-scan-dismissed': '{not json' });
    assert.equal(sessionToRecover('a'.repeat(32), local), 'a'.repeat(32));
    dismissSession(local, 'a'.repeat(32));
    assert.equal(sessionToRecover('a'.repeat(32), local), null);
});

test('reviewing and failed scans can be discarded', () => {
    assert.equal(canDiscard(session('reviewing', [])), true);
    assert.equal(canDiscard(session('failed', [])), true);
    for (const status of ['capturing', 'running', 'cancelled', 'accepted'])
        assert.equal(canDiscard(session(status, [])), false);
});

test('excluded captures keep a verified scan from replacing inventory', () => {
    const items = [capture(true), capture(false)];
    assert.equal(replacesInventory(session('reviewing', items, true)), false);
    assert.equal(
        replacesInventory(session('reviewing', [capture(true)], true)),
        true,
    );
    assert.equal(
        replacesInventory(session('reviewing', [capture(true)], false)),
        false,
    );
});

test('captures with validation issues cannot be included', () => {
    assert.equal(canInclude(capture(false)), true);
    assert.equal(canInclude(capture(false, ['pixel-identical'])), false);
    assert.equal(canInclude(capture(false, [], null)), false);
});
