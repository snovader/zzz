import type { AndroidScanSession, AndroidStatus } from './types.ts';

export const SAVED_SESSION_KEY = 'zzz-android-scan-session';
const DISMISSED_KEY = 'zzz-android-scan-dismissed';

type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>;

/** Sessions the user set aside with “Start another scan”. */
export function dismissedSessions(store: KeyValueStore): string[] {
    try {
        const value: unknown = JSON.parse(store.getItem(DISMISSED_KEY) ?? '[]');
        return Array.isArray(value)
            ? value.filter((id): id is string => typeof id === 'string')
            : [];
    } catch {
        return [];
    }
}

export function dismissSession(store: KeyValueStore, id: string): void {
    const next = [
        id,
        ...dismissedSessions(store).filter(item => item !== id)
    ].slice(0, 50);
    store.setItem(DISMISSED_KEY, JSON.stringify(next));
}

/** The server's recoverable session, unless the user already set it aside. */
export function sessionToRecover(
    recoverableId: string | null | undefined,
    store: KeyValueStore
): string | null {
    return recoverableId && !dismissedSessions(store).includes(recoverableId)
        ? recoverableId
        : null;
}

/** Reviewing and failed scans can be discarded instead of accepted. */
export function canDiscard(session: AndroidScanSession): boolean {
    return session.status === 'reviewing' || session.status === 'failed';
}

/**
 * Only a verified traversal that accepts every capture may remove records it
 * did not observe; excluding a capture makes the merge partial.
 */
export function replacesInventory(session: AndroidScanSession): boolean {
    return (
        session.scope.coverageVerified &&
        session.items.every(item => item.included)
    );
}

/** Whether a capture may be included without first being recaptured. */
export function canInclude(item: AndroidScanSession['items'][number]): boolean {
    return item.disc !== null && item.issues.length === 0;
}

/** Why the phone cannot start a scan or capture a disc right now. */
export type PhoneBlocker =
    | 'checking'
    | 'adb-missing'
    | 'unauthorized'
    | 'disconnected'
    | 'ocr';

export function phoneBlocker(
    status: AndroidStatus | null
): PhoneBlocker | null {
    if (!status) {
        return 'checking';
    }
    if (!status.adb.installed) {
        return 'adb-missing';
    }
    if (status.devices.some(item => item.state === 'unauthorized')) {
        return 'unauthorized';
    }
    if (!status.devices.some(item => item.state === 'device')) {
        return 'disconnected';
    }
    if (!status.ocr.ready) {
        return 'ocr';
    }
    return null;
}

/**
 * Manual capture is the only session action that needs the phone and OCR;
 * reviewing, accepting and discarding work while it is disconnected.
 */
export function canCapture(
    session: AndroidScanSession,
    status: AndroidStatus | null
): boolean {
    return session.status === 'capturing' && phoneBlocker(status) === null;
}
