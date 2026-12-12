import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { DiscEntry } from './data.ts';
import type { LocalExport } from './drive.ts';
import { api } from './local-api.ts';
import type { ImportState, Stat } from './types.ts';

interface Catalog {
    stats: Array<{ type: number; name: string; percent: boolean }>;
    substatUnits: Record<string, Record<number, number>>;
    mainProgression: Record<string, Record<number, [number, number]>>;
    slotMains: Record<number, number[]>;
}
export type DiscEditorMode = 'edit' | 'delete' | 'restore';
const inputStat = (stat: Stat): { type: number; value: string } => ({
    type: stat.type,
    value: stat.value.replace('%', '')
});

export function DiscEditor({
    entry,
    mode,
    onClose,
    onSaved
}: {
    entry: DiscEntry;
    mode: DiscEditorMode;
    onClose: () => void;
    onSaved: () => Promise<void>;
}): JSX.Element {
    const dialog = useRef<HTMLDialogElement>(null);
    const busyRef = useRef(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [context, setContext] = useState<{
        catalog: Catalog;
        hash: string;
        token: string;
    } | null>(null);
    const [level, setLevel] = useState(String(entry.disc.level));
    const [main, setMain] = useState(inputStat(entry.disc.main_properties[0]));
    const [subs, setSubs] = useState(entry.disc.properties.map(inputStat));
    const [saved, setSaved] = useState(false);
    useEffect(() => {
        const element = dialog.current;
        const previous = document.activeElement;
        element?.showModal();
        let active = true;
        const loadContext = async (): Promise<void> => {
            try {
                const [catalog, local, state] = await Promise.all([
                    api<Catalog>('/api/discs/editor'),
                    api<LocalExport>('/api/storage/export'),
                    api<ImportState>('/api/import')
                ]);
                if (active) {
                    setContext({
                        catalog,
                        hash: local.hash,
                        token: state.token
                    });
                }
            } catch (e) {
                if (active) {
                    setError((e as Error).message);
                }
            }
        };
        void loadContext();
        return () => {
            active = false;
            element?.close();
            if (previous instanceof HTMLElement && previous.isConnected) {
                previous.focus();
            }
        };
    }, []);
    const catalog = context?.catalog;
    const title =
        mode === 'edit'
            ? 'Edit disc'
            : mode === 'delete'
              ? 'Delete disc?'
              : 'Restore disc?';
    const updateMain = (type: number, nextLevel: string): void => {
        const rule = catalog?.mainProgression[entry.disc.rarity]?.[type];
        const percent = catalog?.stats.find(
            stat => stat.type === type
        )?.percent;
        const value =
            rule && nextLevel !== ''
                ? rule[0] + rule[1] * Number(nextLevel)
                : null;
        setMain({
            type,
            value:
                value === null
                    ? main.value
                    : String(
                          percent
                              ? Math.round(value * 10) / 10
                              : Math.floor(value + 1e-6)
                      )
        });
    };
    const submit = async (
        action: 'edit' | 'delete' | 'reset'
    ): Promise<void> => {
        if (!context || busyRef.current || saved) {
            return;
        }
        busyRef.current = true;
        setBusy(true);
        setError('');
        try {
            await api('/api/discs/edit', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Import-Token': context.token
                },
                body: JSON.stringify({
                    action,
                    key: entry.key,
                    expectedHash: context.hash,
                    expectedDisc: mode === 'restore' ? null : entry.disc,
                    changes: {
                        level: level === '' ? null : Number(level),
                        main,
                        substats: subs
                    }
                })
            });
            setSaved(true);
            await onSaved();
            onClose();
        } catch (e) {
            setError(
                e instanceof Error ? e.message : 'Could not save this disc.'
            );
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    };
    const statOptions = (types: number[]): JSX.Element[] | undefined =>
        catalog?.stats
            .filter(stat => types.includes(stat.type))
            .map(stat => (
                <option key={stat.type} value={stat.type}>
                    {stat.name}
                    {stat.percent ? ' %' : ' (flat)'}
                </option>
            ));
    return (
        <dialog
            ref={dialog}
            class="disc-editor"
            aria-labelledby="disc-editor-title"
            onCancel={event => {
                event.preventDefault();
                if (!busyRef.current) {
                    onClose();
                }
            }}
        >
            <form
                onSubmit={event => {
                    event.preventDefault();
                    void submit(mode === 'restore' ? 'reset' : mode);
                }}
            >
                <h2 id="disc-editor-title">{title}</h2>
                <p>
                    {entry.disc.set_effect.name} · Slot {entry.disc.position} ·{' '}
                    {entry.disc.rarity}-rank ·{' '}
                    {entry.wearer?.name ?? 'Unequipped'}
                </p>
                {mode === 'edit' ? (
                    <>
                        <p class="muted">
                            Local corrections apply to inventory and
                            optimization, not the game. Enter the actual stats
                            you see after upgrading. Flat and percentage stats
                            are separate.
                        </p>
                        <fieldset disabled={!context || busy || saved}>
                            <label>
                                Level
                                <input
                                    aria-label="Disc level"
                                    type="number"
                                    min="0"
                                    max={
                                        { S: 15, A: 12, B: 9 }[
                                            entry.disc.rarity
                                        ] ?? 15
                                    }
                                    step="1"
                                    required
                                    value={level}
                                    onInput={e => {
                                        setLevel(e.currentTarget.value);
                                        updateMain(
                                            main.type,
                                            e.currentTarget.value
                                        );
                                    }}
                                />
                            </label>
                            <h3>Main stat</h3>
                            <div class="disc-stat-input">
                                <select
                                    aria-label="Main stat type"
                                    value={main.type}
                                    onChange={e =>
                                        updateMain(
                                            Number(e.currentTarget.value),
                                            level
                                        )
                                    }
                                >
                                    {statOptions(
                                        catalog?.slotMains[
                                            entry.disc.position
                                        ] ?? []
                                    )}
                                </select>
                                <input
                                    aria-label="Main stat value"
                                    type="number"
                                    min="0.001"
                                    step="0.001"
                                    required
                                    value={main.value}
                                    onInput={e =>
                                        setMain({
                                            ...main,
                                            value: e.currentTarget.value
                                        })
                                    }
                                />
                            </div>
                            <p class="muted">
                                Main value updates with level; you can correct
                                it manually.
                            </p>
                            <h3>Substats</h3>
                            {subs.map((stat, index) => (
                                // oxlint-disable-next-line react/no-array-index-key -- a substat is known by its position: its type and value are what's edited
                                <div class="disc-stat-input" key={index}>
                                    <select
                                        aria-label={`Substat ${index + 1} type`}
                                        value={stat.type}
                                        onChange={e =>
                                            setSubs(
                                                subs.map((s, i) =>
                                                    i === index
                                                        ? {
                                                              ...s,
                                                              type: Number(
                                                                  e
                                                                      .currentTarget
                                                                      .value
                                                              )
                                                          }
                                                        : s
                                                )
                                            )
                                        }
                                    >
                                        {statOptions(
                                            Object.keys(
                                                catalog?.substatUnits[
                                                    entry.disc.rarity
                                                ] ?? {}
                                            ).map(Number)
                                        )}
                                    </select>
                                    <input
                                        aria-label={`Substat ${index + 1} value`}
                                        type="number"
                                        min="0.001"
                                        step="0.001"
                                        required
                                        value={stat.value}
                                        onInput={e =>
                                            setSubs(
                                                subs.map((s, i) =>
                                                    i === index
                                                        ? {
                                                              ...s,
                                                              value: e
                                                                  .currentTarget
                                                                  .value
                                                          }
                                                        : s
                                                )
                                            )
                                        }
                                    />
                                    <button
                                        type="button"
                                        aria-label={`Remove substat ${index + 1}`}
                                        onClick={() =>
                                            setSubs(
                                                subs.filter(
                                                    (_, i) => i !== index
                                                )
                                            )
                                        }
                                    >
                                        Remove
                                    </button>
                                </div>
                            ))}
                            <button
                                type="button"
                                disabled={subs.length >= 4}
                                onClick={() => {
                                    const type = Object.keys(
                                        catalog?.substatUnits[
                                            entry.disc.rarity
                                        ] ?? {}
                                    )
                                        .map(Number)
                                        .find(
                                            type =>
                                                type !== main.type &&
                                                !subs.some(s => s.type === type)
                                        );
                                    if (type) {
                                        setSubs([
                                            ...subs,
                                            {
                                                type,
                                                value: String(
                                                    catalog?.substatUnits[
                                                        entry.disc.rarity
                                                    ][type]
                                                )
                                            }
                                        ]);
                                    }
                                }}
                            >
                                Add substat
                            </button>
                            <p class="muted">
                                Values and roll totals must match the level.
                                Roll counts are derived from your values, not
                                observed upgrade markers.
                            </p>
                        </fieldset>
                    </>
                ) : (
                    <p>
                        {mode === 'delete'
                            ? 'This removes this physical disc from the available inventory and all optimizer candidate pools. It does not touch the game or other identical discs. You can restore the imported record from Deleted discs.'
                            : 'Restore the original imported record to the inventory? Any local stat corrections for this disc will be cleared.'}
                    </p>
                )}
                {error && (
                    <p class="error" role="alert">
                        {saved
                            ? 'Saved locally, but reload failed. Reload the page. '
                            : ''}
                        {error}
                    </p>
                )}
                {!context && !error && <p role="status">Loading editor…</p>}
                <div class="disc-editor-actions">
                    <button type="button" disabled={busy} onClick={onClose}>
                        {saved ? 'Close' : 'Cancel'}
                    </button>
                    {entry.edited && mode === 'edit' && (
                        <button
                            type="button"
                            disabled={!context || busy || saved}
                            onClick={() => {
                                if (
                                    window.confirm(
                                        'Discard your corrections and restore the original imported stats?'
                                    )
                                ) {
                                    void submit('reset');
                                }
                            }}
                        >
                            Reset to imported
                        </button>
                    )}
                    <button
                        type="submit"
                        class={mode === 'delete' ? 'danger-button' : 'primary'}
                        disabled={!context || busy || saved}
                    >
                        {busy
                            ? 'Saving…'
                            : mode === 'edit'
                              ? 'Save changes'
                              : mode === 'delete'
                                ? 'Delete from inventory'
                                : 'Restore imported disc'}
                    </button>
                </div>
            </form>
        </dialog>
    );
}
