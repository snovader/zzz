// Builds saved in this browser (IndexedDB), for the hosted app without the
// local API. Mirrors the local API's safety: a replaced snapshot is kept as the
// previous one, and writes check a revision so two tabs cannot overwrite each
// other's changes silently.
import type { Snapshot } from './types.ts';

const DB_NAME = 'sixth-slot';
const STORE = 'snapshots';
const CHANNEL = 'sixth-slot-data';

export interface Stored {
    snapshot: Snapshot;
    revision: number;
    savedAt: string;
}
export class StoreConflictError extends Error {
    constructor() {
        super(
            'Your builds changed in another tab. Reload this page and try again.'
        );
    }
}

/** A read of a record, which the store holds as it was written */
type StoredRequest = IDBRequest<Stored | undefined>;

let opening: Promise<IDBDatabase> | null = null;
function database(): Promise<IDBDatabase> {
    opening ??= new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE);
        request.onsuccess = () => resolve(request.result);
        request.addEventListener('error', () => {
            opening = null;
            reject(
                new Error(
                    'This browser blocked local storage. Allow site data for this page, or use a regular (not private) window.'
                )
            );
        });
    });
    return opening;
}

// One readwrite transaction: `work` sees current and previous and returns the
// records to write, so reads and writes cannot interleave with another tab.
async function transact<T>(
    work: (
        current: Stored | undefined,
        previous: Stored | undefined
    ) => { current?: Stored | null; previous?: Stored | null; result: T }
): Promise<T> {
    const db = await database();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        const store = tx.objectStore(STORE);
        const current = store.get('current') as StoredRequest;
        const previous = store.get('previous') as StoredRequest;
        let result: T;
        previous.onsuccess = () => {
            try {
                const next = work(current.result, previous.result);
                result = next.result;
                for (const key of ['current', 'previous'] as const) {
                    const value = next[key];
                    if (value === null) {
                        store.delete(key);
                    } else if (value) {
                        store.put(value, key);
                    }
                }
            } catch (e) {
                tx.abort();
                // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- passes on what `work` threw, as it is
                reject(e);
            }
        };
        tx.oncomplete = () => {
            announce();
            resolve(result);
        };
        // Errors and aborts (such as a full disk) both leave the data as it was.
        const failed = (): void =>
            reject(tx.error ?? new Error('Could not save to this browser.'));
        tx.addEventListener('error', failed);
        tx.addEventListener('abort', failed);
    });
}

const stamp = (snapshot: Snapshot, revision: number): Stored => ({
    snapshot,
    revision,
    savedAt: new Date().toISOString()
});

export async function readStored(): Promise<Stored | undefined> {
    const db = await database();
    return new Promise((resolve, reject) => {
        const request = db
            .transaction(STORE, 'readonly')
            .objectStore(STORE)
            .get('current') as StoredRequest;
        request.onsuccess = () => resolve(request.result);
        request.addEventListener('error', () =>
            // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- IndexedDB's own DOMException, or null, as callers saw before
            reject(request.error)
        );
    });
}

/** Saves a new snapshot, keeping the one it replaces for undo. */
export function replaceStored(snapshot: Snapshot): Promise<Stored> {
    return transact(current => {
        const next = stamp(snapshot, (current?.revision ?? 0) + 1);
        return { current: next, previous: current ?? null, result: next };
    });
}

/** Changes the saved snapshot if nothing else changed it since `revision`. */
export function updateStored(
    revision: number,
    change: (snapshot: Snapshot) => Snapshot
): Promise<Stored> {
    return transact(current => {
        if (!current || current.revision !== revision) {
            throw new StoreConflictError();
        }
        const next = stamp(change(current.snapshot), revision + 1);
        return { current: next, result: next };
    });
}

/**
 * Undoes the import that produced `revision`: puts back the snapshot it
 * replaced, or removes the builds when it replaced nothing. Refused once
 * anything else has changed the saved builds, so it never discards later work.
 */
export function undoReplace(revision: number): Promise<Stored | undefined> {
    return transact((current, previous) => {
        if (current?.revision !== revision) {
            throw new StoreConflictError();
        }
        if (!previous) {
            return { current: null, result: undefined };
        }
        const next = stamp(previous.snapshot, revision + 1);
        return { current: next, previous: null, result: next };
    });
}

export function clearStored(): Promise<null> {
    return transact(() => ({ current: null, previous: null, result: null }));
}

// Ask the browser not to evict saved builds under storage pressure. Browsers
// may decline; the data is still saved.
export async function requestPersistence(): Promise<void> {
    try {
        await navigator.storage?.persist?.();
    } catch {
        // Best effort only.
    }
}

// Channels in the same tab also receive each other's messages; the tab ID lets
// a tab ignore its own changes.
const TAB = Math.random().toString(36).slice(2);
function announce(): void {
    try {
        const channel = new BroadcastChannel(CHANNEL);
        channel.postMessage(TAB);
        channel.close();
    } catch {
        // Older browsers: other tabs refresh on reload instead.
    }
}
/** Calls `listener` when another tab changes the saved builds. */
export function onStoredChange(listener: () => void): () => void {
    try {
        const channel = new BroadcastChannel(CHANNEL);
        channel.addEventListener('message', event => {
            if (event.data !== TAB) {
                listener();
            }
        });
        return () => channel.close();
    } catch {
        return () => {};
    }
}
