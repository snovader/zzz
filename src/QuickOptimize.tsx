import { useMemo, useState } from 'preact/hooks';
import { guides, guideStatNames as names } from './guides.ts';
import type { OptimizerSettings, Profile } from './optimizer.ts';
import { defaultProfile } from './optimizer.ts';
import { recommendedProfile } from './recommendations.ts';
import { SearchPanel } from './SearchPanel.tsx';
import type { Snapshot } from './types.ts';
import { UpgradePanel } from './UpgradePanel.tsx';

export function QuickOptimize({
    snapshot,
    settings,
    onChange,
    importing,
    onAdvanced,
    onSelection,
}: {
    snapshot: Snapshot;
    settings: OptimizerSettings;
    onChange: (s: OptimizerSettings) => void;
    importing: boolean;
    onAdvanced: (id?: number, keys?: string[]) => void;
    onSelection: (ids: number[]) => void;
}) {
    const [selected, setSelected] = useState<number[]>([
        snapshot.agents.find((a) => a.discs.length === 6)?.id ??
            snapshot.agents[0].id,
    ]);
    const [query, setQuery] = useState('');
    const resolved = useMemo(
        () => ({
            ...settings,
            profiles: Object.fromEntries(
                snapshot.agents.map((a) => [
                    a.id,
                    recommendedProfile(a, settings.profiles[a.id]),
                ]),
            ),
        }),
        [settings, snapshot],
    );
    const change = (id: number, extra: Partial<Profile>) =>
        onChange({
            ...settings,
            profiles: {
                ...settings.profiles,
                [id]: {
                    ...defaultProfile(
                        snapshot.agents.find((a) => a.id === id)!,
                    ),
                    ...settings.profiles[id],
                    ...extra,
                },
            },
        });
    const sets = [
        ...new Map(
            snapshot.agents.flatMap((a) =>
                a.discs.map(
                    (d) =>
                        [String(d.set_effect.id), d.set_effect.name] as const,
                ),
            ),
        ).entries(),
    ].sort((a, b) => a[1].localeCompare(b[1]));
    const setName = (id: string) =>
        !id
            ? 'No requirement'
            : (sets.find(([key]) => key === id)?.[1] ?? `Set ${id}`);
    return (
        <>
            <section class='optimizer-card quick-picker'>
                <div class='optimizer-section-heading'>
                    <div>
                        <span class='eyebrow'>1 · CHOOSE AGENTS</span>
                        <h3>Who are we building?</h3>
                        <p class='muted'>
                            Pick up to 8 agents. One agent gets an individual
                            search; multiple agents share discs in specialty
                            priority groups.
                        </p>
                    </div>
                    <input
                        aria-label='Find agents to optimize'
                        placeholder='Find an agent…'
                        value={query}
                        onInput={(e) => setQuery(e.currentTarget.value)}
                    />
                </div>
                <div class='quick-agent-grid'>
                    {snapshot.agents
                        .filter((a) =>
                            a.name.toLowerCase().includes(query.toLowerCase()),
                        )
                        .map((a) => (
                            <label
                                class={`quick-agent ${selected.includes(a.id) ? 'selected' : ''}`}
                                key={a.id}
                            >
                                <input
                                    type='checkbox'
                                    aria-label={`Optimize ${a.name}`}
                                    checked={selected.includes(a.id)}
                                    disabled={
                                        !selected.includes(a.id) &&
                                        (selected.length >= 8 ||
                                            !Object.values(
                                                resolved.profiles[a.id].rules,
                                            ).some((r) => r.weight > 0))
                                    }
                                    onChange={(e) => {
                                        const ids = e.currentTarget.checked
                                            ? [...selected, a.id]
                                            : selected.filter(
                                                  (id) => id !== a.id,
                                              );
                                        setSelected(ids);
                                        onSelection(ids);
                                    }}
                                />
                                <img
                                    src={a.square_icon}
                                    alt=''
                                    loading='lazy'
                                    referrerPolicy='no-referrer'
                                />
                                <span>
                                    <b>{a.name}</b>
                                    <small>
                                        {!Object.values(
                                            resolved.profiles[a.id].rules,
                                        ).some((r) => r.weight > 0)
                                            ? 'No recommendations'
                                            : `${a.discs.length}/6 discs`}
                                        {settings.lockedAgents.includes(a.id)
                                            ? ' · protected'
                                            : ''}
                                    </small>
                                </span>
                            </label>
                        ))}
                </div>
            </section>
            {!!selected.length && (
                <section class='optimizer-card'>
                    <span class='eyebrow'>2 · AUTOMATIC BUILDS</span>
                    <h3>Recommendations are ready</h3>
                    <p class='muted'>
                        Uses reviewed Prydwen main stats and priorities, HoYoLAB
                        equipment, and skill-specific caps. Selected agents are
                        an allocation group, not an assumed team.
                    </p>
                    <div class='quick-profiles'>
                        {selected.map((id) => {
                            const a = snapshot.agents.find((a) => a.id === id)!;
                            const p = resolved.profiles[id],
                                guide = p.guidance!;
                            return (
                                <article key={id}>
                                    <div class='optimizer-section-heading'>
                                        <h4>{a.name}</h4>
                                        <span class='muted'>{guide.label}</span>
                                    </div>
                                    <p class='quick-stat-priorities'>
                                        {Object.entries(guide.weights)
                                            .filter(([, w]) => w > 0)
                                            .sort((a, b) => b[1] - a[1])
                                            .map(([id]) => names[+id])
                                            .join(' · ') ||
                                            'No recommended stats available'}
                                    </p>
                                    <p class='muted'>
                                        {Object.entries(guide.mains)
                                            .map(
                                                ([slot, types]) =>
                                                    `Slot ${slot}: ${types.map((t) => names[t] ?? t).join(' / ')}`,
                                            )
                                            .join(' · ')}
                                    </p>
                                    <details class='quick-set-requirements'>
                                        <summary>
                                            Disc sets · 4-piece:{' '}
                                            {setName(p.fourSet)} · 2-piece:{' '}
                                            {setName(p.twoSet)}
                                        </summary>
                                        <p>
                                            Selected sets are required for every
                                            proposal. Defaults keep your
                                            equipped 4-piece and 2-piece
                                            combination. Changes apply
                                            immediately; save preferences to
                                            keep them after a reload.
                                        </p>
                                        {(['fourSet', 'twoSet'] as const).map(
                                            (field) => (
                                                <label key={field}>
                                                    {field === 'fourSet'
                                                        ? 'Required 4-piece'
                                                        : 'Required 2-piece'}
                                                    <select
                                                        aria-label={`${a.name} required ${field === 'fourSet' ? '4-piece' : '2-piece'} set`}
                                                        value={p[field]}
                                                        onChange={(e) =>
                                                            change(id, {
                                                                [field]:
                                                                    e
                                                                        .currentTarget
                                                                        .value,
                                                            })
                                                        }
                                                    >
                                                        <option value=''>
                                                            No requirement
                                                        </option>
                                                        {p[field] &&
                                                            !sets.some(
                                                                ([key]) =>
                                                                    key ===
                                                                    p[field],
                                                            ) && (
                                                                <option
                                                                    value={
                                                                        p[field]
                                                                    }
                                                                >
                                                                    {setName(
                                                                        p[
                                                                            field
                                                                        ],
                                                                    )}{' '}
                                                                    (not in this
                                                                    import)
                                                                </option>
                                                            )}
                                                        {sets.map(
                                                            ([key, name]) => (
                                                                <option
                                                                    key={key}
                                                                    value={key}
                                                                >
                                                                    {name}
                                                                </option>
                                                            ),
                                                        )}
                                                    </select>
                                                </label>
                                            ),
                                        )}
                                        <p class='muted'>
                                            Active 4-piece effects are still
                                            held constant by the model. A
                                            different required 4-piece may leave
                                            no supported build; the optimizer
                                            will report that rather than ignore
                                            the requirement.
                                        </p>
                                    </details>
                                    {guides[id]?.variants && (
                                        <label>
                                            Build style{' '}
                                            <select
                                                aria-label={`${a.name} build style`}
                                                value={
                                                    p.buildVariant ??
                                                    'recommended'
                                                }
                                                onChange={(e) =>
                                                    change(id, {
                                                        buildVariant: e
                                                            .currentTarget
                                                            .value as Profile['buildVariant'],
                                                    })
                                                }
                                            >
                                                <option value='recommended'>
                                                    {guides[id].variants ===
                                                    'support'
                                                        ? 'Buff-focused (default)'
                                                        : 'Recommended crit build'}
                                                </option>
                                                <option value='anomaly'>
                                                    Anomaly build
                                                </option>
                                                {guides[id].variants ===
                                                    'support' && (
                                                    <option value='crit'>
                                                        Crit build
                                                    </option>
                                                )}
                                            </select>
                                        </label>
                                    )}
                                    {id === 1581 && (
                                        <label>
                                            Anomaly agents in Remielle’s actual
                                            team{' '}
                                            <select
                                                aria-label='Remielle Anomaly team size'
                                                value={p.anomalyTeamSize ?? ''}
                                                onChange={(e) =>
                                                    change(id, {
                                                        anomalyTeamSize: e
                                                            .currentTarget.value
                                                            ? Number(
                                                                  e
                                                                      .currentTarget
                                                                      .value,
                                                              )
                                                            : undefined,
                                                    })
                                                }
                                            >
                                                <option value=''>
                                                    Unknown · keep ATK uncapped
                                                </option>
                                                {[1, 2, 3].map((n) => (
                                                    <option value={n}>
                                                        {n} (including Remielle)
                                                    </option>
                                                ))}
                                            </select>
                                        </label>
                                    )}
                                    <details>
                                        <summary>
                                            Sources and assumptions
                                        </summary>
                                        {guide.source ? (
                                            <p>
                                                <a
                                                    href={guide.source}
                                                    target='_blank'
                                                    rel='noreferrer'
                                                >
                                                    Prydwen build guide
                                                </a>{' '}
                                                · reviewed {guide.reviewed} ·
                                                profile v{guide.version}
                                            </p>
                                        ) : (
                                            <p>
                                                HoYoLAB recommendation list from
                                                this import.
                                            </p>
                                        )}
                                        {guide.sets.length > 0 && (
                                            <p>
                                                Recommended 4-piece sets:{' '}
                                                {guide.sets.join(', ')}. Search
                                                preserves active 4-piece
                                                effects, even if your current
                                                set differs.
                                            </p>
                                        )}
                                        {guide.notes.map((n) => (
                                            <p class='muted'>{n}</p>
                                        ))}
                                        <p class='muted'>
                                            Weights are app heuristics,
                                            normalized to S-rank roll
                                            equivalents. A full S-rank PEN Ratio
                                            or elemental main adds 10 points
                                            when its total is reported;
                                            main-stat matches add 5 preference
                                            points per slot. Targets are soft
                                            unless you saved an Advanced
                                            minimum.
                                        </p>
                                        <button
                                            type='button'
                                            class='text-button'
                                            onClick={() => onAdvanced(id)}
                                        >
                                            Edit Advanced preferences
                                        </button>
                                    </details>
                                </article>
                            );
                        })}
                    </div>
                </section>
            )}
            {selected.length ? (
                <>
                    <SearchPanel
                        snapshot={snapshot}
                        settings={resolved}
                        importing={importing}
                        agent={
                            snapshot.agents.find((a) => a.id === selected[0])!
                        }
                        simpleOrder={selected}
                        onPreview={(keys) => onAdvanced(selected[0], keys)}
                    />
                    {/* Not a step of the flow: upgrades are planned separately. */}
                    <UpgradePanel
                        snapshot={snapshot}
                        settings={resolved}
                        selected={selected}
                        importing={importing}
                    />
                </>
            ) : (
                <p class='empty-state'>Select an agent to start.</p>
            )}
        </>
    );
}
