import type { JSX } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import type { OptimizerSettings } from './optimizer.ts';
import { recommendedProfile } from './recommendations.ts';
import { SearchPanel } from './search-panel.tsx';
import { specialtyGroup } from './specialty-priority.ts';
import type { Snapshot } from './types.ts';

type Role = 'build' | 'protect' | 'bench';
export function RosterOptimize({
    snapshot,
    settings,
    importing,
    onAdvanced
}: {
    snapshot: Snapshot;
    settings: OptimizerSettings;
    importing: boolean;
    onAdvanced: (id: number, keys?: string[]) => void;
}): JSX.Element {
    const [roles, setRoles] = useState<Record<string, Role>>({});
    const [query, setQuery] = useState('');
    const [budgetMs, setBudget] = useState(30000);
    const profiles = useMemo(
        () =>
            Object.fromEntries(
                snapshot.agents.map(a => [
                    a.id,
                    recommendedProfile(a, settings.profiles[a.id])
                ])
            ),
        [snapshot, settings.profiles]
    );
    const role = (id: number): Role =>
        settings.lockedAgents.includes(id)
            ? 'protect'
            : (roles[id] ??
              (snapshot.agents.find(a => a.id === id)!.discs.length === 6
                  ? 'build'
                  : 'protect'));
    const built = snapshot.agents.filter(a => role(a.id) === 'build');
    const bench = snapshot.agents.filter(a => role(a.id) === 'bench');
    const lockedAgents = snapshot.agents
        .filter(a => role(a.id) === 'protect')
        .map(a => a.id);
    const resolved = { ...settings, profiles, lockedAgents };
    const order = built.map(a => a.id);
    const slotCounts = [1, 2, 3, 4, 5, 6].map(
        slot =>
            [...built, ...bench]
                .flatMap(a => a.discs)
                .filter(d => d.position === slot).length
    );
    return (
        <>
            <section class="optimizer-card roster-picker">
                <span class="eyebrow">1 · YOUR ROSTER</span>
                <h3>Build your roster</h3>
                <p class="muted">
                    Choose who to build and who can share discs. Your equipped
                    agents are selected to start.
                </p>
                <section
                    class="roster-summary"
                    aria-label="Roster allocation summary"
                >
                    <div class="summary-build">
                        <strong>{built.length}</strong>
                        <span>
                            Build<small>Receive a complete build</small>
                        </span>
                    </div>
                    <div>
                        <strong>{lockedAgents.length}</strong>
                        <span>
                            Protect<small>Keep current equipment</small>
                        </span>
                    </div>
                    <div>
                        <strong>{bench.length}</strong>
                        <span>
                            Bench<small>Available to donate discs</small>
                        </span>
                    </div>
                </section>
                <div class="roster-actions">
                    <button
                        type="button"
                        class="secondary"
                        onClick={() => setRoles({})}
                    >
                        Reset to equipped agents
                    </button>
                    <button
                        type="button"
                        class="secondary"
                        onClick={() =>
                            setRoles({
                                ...roles,
                                ...Object.fromEntries(
                                    snapshot.agents
                                        .filter(
                                            a =>
                                                a.discs.length < 6 &&
                                                !settings.lockedAgents.includes(
                                                    a.id
                                                )
                                        )
                                        .map(a => [a.id, 'bench' as const])
                                )
                            })
                        }
                    >
                        Allow partial builds as donors
                    </button>
                    <button
                        type="button"
                        class="text-button"
                        onClick={() =>
                            setRoles(
                                Object.fromEntries(
                                    snapshot.agents
                                        .filter(
                                            a =>
                                                !settings.lockedAgents.includes(
                                                    a.id
                                                )
                                        )
                                        .map(a => [a.id, 'build'])
                                )
                            )
                        }
                    >
                        Select all for Build
                    </button>
                </div>
                <details class="roster-inventory">
                    <summary>
                        Disc availability{' '}
                        <span>
                            Up to {Math.min(...slotCounts)} complete builds
                        </span>
                    </summary>
                    <div class="slot-availability">
                        {slotCounts.map((count, i) => (
                            // oxlint-disable-next-line react/no-array-index-key -- a count's index is its slot
                            <div key={i}>
                                <span>Slot {i + 1}</span>
                                <strong>{count}</strong>
                            </div>
                        ))}
                    </div>
                    <p class="muted">
                        Counts include Build and Bench agents. Individual locks
                        and set requirements may reduce the number of complete
                        builds.
                    </p>
                </details>
                {built.length > Math.min(...slotCounts) && (
                    <p role="alert" class="optimizer-warning">
                        Not enough discs for every Build agent. Reduce the Build
                        group or allow more donors.
                    </p>
                )}
                <div class="roster-toolbar">
                    <label>
                        Find an agent
                        <input
                            aria-label="Find roster agents"
                            placeholder="Search your roster…"
                            value={query}
                            onInput={e => setQuery(e.currentTarget.value)}
                        />
                    </label>
                    <label>
                        Search time{' '}
                        <select
                            aria-label="Roster search time"
                            value={budgetMs}
                            onChange={e => setBudget(+e.currentTarget.value)}
                        >
                            <option value={10000}>10 seconds</option>
                            <option value={30000}>30 seconds</option>
                            <option value={60000}>60 seconds</option>
                        </select>
                    </label>
                </div>
                <div class="roster-grid">
                    {snapshot.agents
                        .filter(a =>
                            a.name.toLowerCase().includes(query.toLowerCase())
                        )
                        .map(a => (
                            <div
                                class={`roster-agent is-${role(a.id)}`}
                                key={a.id}
                            >
                                <img
                                    src={a.square_icon}
                                    alt=""
                                    loading="lazy"
                                    referrerPolicy="no-referrer"
                                />
                                <span>
                                    <b>{a.name}</b>
                                    <small>
                                        Group {specialtyGroup(a.specialty) + 1}{' '}
                                        · {a.discs.length}/6 discs
                                        {settings.lockedAgents.includes(a.id)
                                            ? ' · saved protection'
                                            : ''}
                                    </small>
                                </span>
                                <select
                                    aria-label={`${a.name} roster role`}
                                    value={role(a.id)}
                                    disabled={settings.lockedAgents.includes(
                                        a.id
                                    )}
                                    onChange={e =>
                                        setRoles({
                                            ...roles,
                                            [a.id]: e.currentTarget
                                                .value as Role
                                        })
                                    }
                                >
                                    <option
                                        value="build"
                                        disabled={
                                            !Object.values(
                                                profiles[a.id].rules
                                            ).some(r => r.weight > 0)
                                        }
                                    >
                                        Build
                                    </option>
                                    <option value="protect">Protect</option>
                                    <option value="bench">Bench</option>
                                </select>
                                <button
                                    type="button"
                                    class="text-button"
                                    aria-label={`${a.name} preferences`}
                                    onClick={() => onAdvanced(a.id)}
                                >
                                    Preferences{' '}
                                    <span aria-hidden="true">→</span>
                                </button>
                            </div>
                        ))}
                </div>
                {!snapshot.agents.some(a =>
                    a.name.toLowerCase().includes(query.toLowerCase())
                ) && (
                    <p class="empty-state">
                        No agents match “{query}”. Try another name.
                    </p>
                )}
                <details class="roster-help">
                    <summary>About roster settings</summary>
                    <p class="muted">
                        Roles and search time apply to this session and are
                        included in downloaded proposals. Change saved
                        protection in Advanced. Recommendations, selected sets
                        and stat caps apply automatically; active 4-piece
                        effects stay fixed.
                    </p>
                </details>
            </section>
            {built.length > 0 ? (
                <SearchPanel
                    snapshot={snapshot}
                    settings={resolved}
                    agent={built[0]}
                    importing={importing}
                    simpleOrder={order}
                    roster={{ budgetMs }}
                    onPreview={keys => onAdvanced(built[0].id, keys)}
                />
            ) : (
                <p class="empty-state">Choose at least one Build agent.</p>
            )}
        </>
    );
}
