import type { JSX } from 'preact';
import { useRef, useState } from 'preact/hooks';
import {
    backupFileName,
    parseBackup,
    serializeBackup,
    BackupError,
    MAX_BACKUP_CHARS
} from './backup.ts';
import {
    replaceStored,
    requestPersistence,
    type Stored
} from './browser-store.ts';
import type { Snapshot } from './types.ts';

/** Saves the displayed builds as a Sixth Slot backup file. */
export function downloadBackup(snapshot: Snapshot): void {
    const url = URL.createObjectURL(
        new Blob([serializeBackup(snapshot)], { type: 'application/json' })
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = backupFileName(snapshot);
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url));
}

/** Chooses a backup file and saves it in this browser, keeping the old one. */
export function ImportButton({
    label,
    className,
    onImported,
    onError
}: {
    label: string;
    className: string;
    onImported: (stored: Stored) => void;
    onError: (message: string) => void;
}): JSX.Element {
    const input = useRef<HTMLInputElement>(null);
    const [busy, setBusy] = useState(false);
    async function load(file: File): Promise<void> {
        setBusy(true);
        try {
            // UTF-8 bytes are at least one per character.
            if (file.size > MAX_BACKUP_CHARS * 4) {
                throw new BackupError(
                    'This file is too large to be a Sixth Slot backup.'
                );
            }
            const stored = await replaceStored(parseBackup(await file.text()));
            void requestPersistence();
            onImported(stored);
        } catch (e) {
            onError(
                e instanceof Error && e.message
                    ? e.message
                    : 'This file could not be imported.'
            );
        } finally {
            setBusy(false);
            if (input.current) {
                input.current.value = '';
            }
        }
    }
    return (
        <>
            <button
                type="button"
                class={className}
                disabled={busy}
                onClick={() => input.current?.click()}
            >
                {busy ? 'Importing…' : label}
            </button>
            <input
                ref={input}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={e => {
                    const file = e.currentTarget.files?.[0];
                    if (file) {
                        void load(file);
                    }
                }}
            />
        </>
    );
}
