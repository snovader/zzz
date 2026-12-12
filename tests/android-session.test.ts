import { expect, test } from 'hypotes';
import {
    canCapture,
    canDiscard,
    canInclude,
    dismissSession,
    phoneBlocker,
    replacesInventory,
    sessionToRecover
} from '../src/android-session.ts';
import type {
    AndroidDevice,
    AndroidScanItem,
    AndroidScanSession,
    AndroidStatus,
    Disc
} from '../src/types.ts';

function store(initial: Record<string, string> = {}): Pick<Storage, 'getItem' | 'setItem'> {
    const values = new Map(Object.entries(initial));
    return {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value)
    };
}

// The fixtures hold only the fields that the session rules read
const session = (
    status: AndroidScanSession['status'],
    items: AndroidScanItem[],
    coverageVerified = false
): AndroidScanSession =>
    ({
        status,
        scope: { coverageVerified },
        items
    }) as AndroidScanSession;
const capture = (
    included: boolean,
    issues: string[] = [],
    disc: Partial<Disc> | null = {}
): AndroidScanItem =>
    ({
        included,
        issues,
        disc
    }) as AndroidScanItem;
const status = ({
    installed = true,
    devices = [{ serial: 'phone', model: 'Phone', state: 'device' }],
    ocrReady = true
}: {
    installed?: boolean;
    devices?: AndroidDevice[];
    ocrReady?: boolean;
} = {}): AndroidStatus => ({
    adb: { installed },
    devices,
    ocr: { engine: 'vision', ready: ocrReady, language: 'en-US', message: '' },
    automation: { available: true, reason: '' }
});

test('a scan set aside with Start another scan is not recovered again', () => {
    const local = store();
    expect(sessionToRecover('a'.repeat(32), local)).toBe('a'.repeat(32));
    dismissSession(local, 'a'.repeat(32));
    expect(sessionToRecover('a'.repeat(32), local)).toBeNull();
    expect(sessionToRecover('b'.repeat(32), local)).toBe('b'.repeat(32));
    expect(sessionToRecover(null, local)).toBeNull();
});

test('corrupt dismissal storage falls back to normal recovery', () => {
    const local = store({ 'zzz-android-scan-dismissed': '{not json' });
    expect(sessionToRecover('a'.repeat(32), local)).toBe('a'.repeat(32));
    dismissSession(local, 'a'.repeat(32));
    expect(sessionToRecover('a'.repeat(32), local)).toBeNull();
});

test('reviewing and failed scans can be discarded', () => {
    expect(canDiscard(session('reviewing', []))).toBe(true);
    expect(canDiscard(session('failed', []))).toBe(true);
    for (const status of ['capturing', 'running', 'cancelled', 'accepted'] as const) {
        expect(canDiscard(session(status, []))).toBe(false);
    }
});

test('excluded captures keep a verified scan from replacing inventory', () => {
    const items = [capture(true), capture(false)];
    expect(replacesInventory(session('reviewing', items, true))).toBe(false);
    expect(replacesInventory(session('reviewing', [capture(true)], true))).toBe(true);
    expect(replacesInventory(session('reviewing', [capture(true)], false))).toBe(false);
});

test('captures with validation issues cannot be included', () => {
    expect(canInclude(capture(false))).toBe(true);
    expect(canInclude(capture(false, ['pixel-identical']))).toBe(false);
    expect(canInclude(capture(false, [], null))).toBe(false);
});

test('the phone is ready only with ADB, an authorized device and OCR', () => {
    expect(phoneBlocker(null)).toBe('checking');
    expect(phoneBlocker(status({ installed: false }))).toBe('adb-missing');
    expect(
        phoneBlocker(
            status({
                devices: [
                    { serial: 'a', model: 'A', state: 'device' },
                    { serial: 'b', model: 'B', state: 'unauthorized' }
                ]
            })
        )
    ).toBe('unauthorized');
    expect(phoneBlocker(status({ devices: [] }))).toBe('disconnected');
    expect(
        phoneBlocker(
            status({
                devices: [{ serial: 'a', model: 'A', state: 'offline' }]
            })
        )
    ).toBe('disconnected');
    expect(phoneBlocker(status({ ocrReady: false }))).toBe('ocr');
    expect(phoneBlocker(status())).toBeNull();
});

test('only manual capture waits for the phone', () => {
    const capturing = session('capturing', [capture(true)]);
    expect(canCapture(capturing, status())).toBe(true);
    for (const blocked of [null, status({ devices: [] }), status({ ocrReady: false })]) {
        expect(canCapture(capturing, blocked)).toBe(false);
    }
    for (const value of ['running', 'reviewing', 'failed', 'accepted'] as const) {
        expect(canCapture(session(value, []), status())).toBe(false);
    }
});
