import assert from 'node:assert/strict';
import test from 'node:test';
import {
    canCapture,
    canDiscard,
    canInclude,
    dismissSession,
    phoneBlocker,
    replacesInventory,
    sessionToRecover
} from '../src/android-session.ts';

function store(initial = {}) {
    const values = new Map(Object.entries(initial));
    return {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, String(value))
    };
}

const session = (status, items, coverageVerified = false) => ({
    status,
    scope: { coverageVerified },
    items
});
const capture = (included, issues = [], disc = {}) => ({
    included,
    issues,
    disc
});
const status = ({
    installed = true,
    devices = [{ serial: 'phone', model: 'Phone', state: 'device' }],
    ocrReady = true
} = {}) => ({
    adb: { installed },
    devices,
    ocr: { engine: 'vision', ready: ocrReady, language: 'en-US', message: '' },
    automation: { available: true, reason: '' }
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
    for (const status of ['capturing', 'running', 'cancelled', 'accepted']) {
        assert.equal(canDiscard(session(status, [])), false);
    }
});

test('excluded captures keep a verified scan from replacing inventory', () => {
    const items = [capture(true), capture(false)];
    assert.equal(replacesInventory(session('reviewing', items, true)), false);
    assert.equal(
        replacesInventory(session('reviewing', [capture(true)], true)),
        true
    );
    assert.equal(
        replacesInventory(session('reviewing', [capture(true)], false)),
        false
    );
});

test('captures with validation issues cannot be included', () => {
    assert.equal(canInclude(capture(false)), true);
    assert.equal(canInclude(capture(false, ['pixel-identical'])), false);
    assert.equal(canInclude(capture(false, [], null)), false);
});

test('the phone is ready only with ADB, an authorized device and OCR', () => {
    assert.equal(phoneBlocker(null), 'checking');
    assert.equal(phoneBlocker(status({ installed: false })), 'adb-missing');
    assert.equal(
        phoneBlocker(
            status({
                devices: [
                    { serial: 'a', model: 'A', state: 'device' },
                    { serial: 'b', model: 'B', state: 'unauthorized' }
                ]
            })
        ),
        'unauthorized'
    );
    assert.equal(phoneBlocker(status({ devices: [] })), 'disconnected');
    assert.equal(
        phoneBlocker(
            status({
                devices: [{ serial: 'a', model: 'A', state: 'offline' }]
            })
        ),
        'disconnected'
    );
    assert.equal(phoneBlocker(status({ ocrReady: false })), 'ocr');
    assert.equal(phoneBlocker(status()), null);
});

test('only manual capture waits for the phone', () => {
    const capturing = session('capturing', [capture(true)]);
    assert.equal(canCapture(capturing, status()), true);
    for (const blocked of [
        null,
        status({ devices: [] }),
        status({ ocrReady: false })
    ]) {
        assert.equal(canCapture(capturing, blocked), false);
    }
    for (const value of ['running', 'reviewing', 'failed', 'accepted']) {
        assert.equal(canCapture(session(value, []), status()), false);
    }
});
