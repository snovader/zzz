import { backend } from './backend.ts';
import { readStored, updateStored } from './browser-store.ts';
import type { LocalExport } from './drive.ts';
import { api } from './local-api.ts';
import { emptySettings, type OptimizerSettings } from './optimizer.ts';
import { validateSettings } from './settings.ts';
import type { ImportState, Snapshot } from './types.ts';

export interface SavedPreferences {
    settings: OptimizerSettings;
    /** What a save must start from: a payload hash or a browser revision. */
    version: string;
}

/** Saved preferences, or null while the saved builds differ from `snapshot`. */
export async function loadPreferences(
    snapshot: Snapshot
): Promise<SavedPreferences | null> {
    if (backend === 'browser') {
        const stored = await readStored();
        return stored?.snapshot.uid === snapshot.uid &&
            stored.snapshot.completedAt === snapshot.completedAt
            ? {
                  settings: stored.snapshot.optimizer ?? emptySettings(),
                  version: String(stored.revision)
              }
            : null;
    }
    const local = await api<LocalExport>('/api/storage/export');
    return local.importedAt === snapshot.completedAt
        ? {
              settings:
                  (JSON.parse(local.payload) as Snapshot).optimizer ??
                  emptySettings(),
              version: local.hash
          }
        : null;
}

export async function savePreferences(
    settings: OptimizerSettings,
    version: string
): Promise<void> {
    if (backend === 'browser') {
        const valid = validateSettings(settings);
        await updateStored(Number(version), snapshot => ({
            ...snapshot,
            optimizer: valid
        }));
        return;
    }
    const status = await api<ImportState>('/api/import');
    await api('/api/optimizer', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Import-Token': status.token
        },
        body: JSON.stringify({ settings, expectedHash: version })
    });
}

export const savedMessage =
    backend === 'browser'
        ? 'Preferences saved in this browser. Use Back up to keep a copy.'
        : 'Preferences saved locally. Use Save builds to Drive to back them up with your builds.';
