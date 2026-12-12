import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { CapControls } from './cap-controls.tsx';
import { clean, inventoryDiscs, statName } from './data.ts';
import {
    blankRule,
    candidates,
    canUse,
    emptySettings,
    epoch,
    equippedKeys,
    evaluate,
    isLocked,
    loadout,
    lockKey,
    metrics,
    presentKeys,
    setCounts,
    type OptimizerSettings,
    type Profile
} from './optimizer.ts';
import {
    loadPreferences,
    savedMessage,
    savePreferences
} from './preferences.ts';
import { QuickOptimize } from './quick-optimize.tsx';
import { RatingControls } from './rating-panel.tsx';
import { recommendedProfile } from './recommendations.ts';
import { RosterOptimize } from './roster-optimize.tsx';
import { SearchPanel } from './search-panel.tsx';
import type { Agent, Snapshot } from './types.ts';

const format = (value: number | null, percent = false): string =>
    value === null
        ? 'Unavailable'
        : `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}${percent ? '%' : ''}`;
export function Optimizer({
    snapshot,
    importing,
    onSave,
    onDirty
}: {
    snapshot: Snapshot;
    importing: boolean;
    onSave: () => Promise<void>;
    /** Told whether preferences have unsaved changes. */
    onDirty?: (dirty: boolean) => void;
}): JSX.Element {
    const [advanced, setAdvanced] = useState(false);
    const [roster, setRoster] = useState(false);
    const [simpleSelection, setSimpleSelection] = useState<
        number[] | undefined
    >(undefined);
    const [agentId, setAgentId] = useState(
        snapshot.agents.find(a => a.discs.length === 6)?.id ??
            snapshot.agents[0]?.id
    );
    // Undefined while the snapshot has no agents
    const shown =
        snapshot.agents.find(a => a.id === agentId) ?? snapshot.agents.at(0);
    const [settings, setSettings] = useState<OptimizerSettings>(
        snapshot.optimizer ?? emptySettings()
    );
    const [trialKeys, setKeys] = useState(
        shown ? equippedKeys(shown, snapshot) : []
    );
    const [slot, setSlot] = useState(4);
    const [dirty, setDirty] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [baseHash, setBaseHash] = useState('');
    useEffect(() => {
        onDirty?.(dirty);
        return () => onDirty?.(false);
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- reports only when `dirty` changes: a caller's inline `onDirty` would otherwise re-run this on every render
    }, [dirty]);
    useEffect(() => {
        let active = true;
        setSettings(snapshot.optimizer ?? emptySettings());
        setDirty(false);
        setBaseHash('');
        loadPreferences(snapshot)
            .then(saved => {
                if (active && saved) {
                    setBaseHash(saved.version);
                    setSettings(saved.settings);
                }
                return saved;
            })
            .catch((e: unknown) => {
                if (active) {
                    setError((e as Error).message);
                }
            });
        return () => {
            active = false;
        };
    }, [snapshot]);
    if (!shown) {
        return (
            <div class="empty-state">
                Import an Agent before comparing builds.
            </div>
        );
    }
    const agent = shown;
    if (!baseHash) {
        return (
            <div class="loading">
                {error || 'Loading optimization preferences…'}
                {error && (
                    <button
                        type="button"
                        class="text-button"
                        onClick={() => void onSave()}
                    >
                        Retry
                    </button>
                )}
            </div>
        );
    }
    const entries = inventoryDiscs(snapshot);
    const profile = recommendedProfile(agent, settings.profiles[agent.id]);
    const keys = presentKeys(trialKeys, snapshot);
    const discs = loadout(agent, keys, snapshot);
    const current = evaluate(agent, agent.discs, profile);
    const trial = evaluate(agent, discs, profile);
    const options = candidates(snapshot, agent, keys, slot, profile, settings);
    const sets = [
        ...new Map(
            entries.map(e => [e.disc.set_effect.id, e.disc.set_effect])
        ).values()
    ].sort((a, b) => a.name.localeCompare(b.name));
    const donorSlots = new Map<Agent, number[]>();
    keys.forEach((key, index) => {
        const wearer = entries.find(e => e.key === key)?.wearer;
        if (wearer && wearer.id !== agent.id) {
            donorSlots.set(wearer, [
                ...(donorSlots.get(wearer) ?? []),
                index + 1
            ]);
        }
    });
    const donors = [...donorSlots];
    const stale =
        settings.lockedDiscs.length > 0 &&
        settings.discSnapshot !== epoch(snapshot);
    const changed =
        JSON.stringify(keys) !== JSON.stringify(equippedKeys(agent, snapshot));
    function update(next: OptimizerSettings): void {
        setSettings(next);
        setDirty(true);
        setMessage('');
        setError('');
    }
    function updateProfile(next: Profile): void {
        update({
            ...settings,
            profiles: { ...settings.profiles, [agent.id]: next }
        });
    }
    function lockAgent(id: number): void {
        const next = {
            ...settings,
            lockedAgents: settings.lockedAgents.includes(id)
                ? settings.lockedAgents.filter(x => x !== id)
                : [...settings.lockedAgents, id]
        };
        update(next);
        setKeys(equippedKeys(agent, snapshot));
    }
    function lockDisc(key: string): void {
        const existing = stale ? [] : settings.lockedDiscs;
        update({
            ...settings,
            discSnapshot: epoch(snapshot),
            lockedDiscs: existing.includes(key)
                ? existing.filter(k => k !== key)
                : [...existing, key]
        });
        setKeys(equippedKeys(agent, snapshot));
    }
    async function save(): Promise<void> {
        if (!baseHash || saving) {
            return;
        }
        setSaving(true);
        setError('');
        setMessage('');
        try {
            await savePreferences(settings, baseHash);
            // Saved: the reload below must not treat these as unsaved changes.
            onDirty?.(false);
            await onSave();
            setDirty(false);
            setMessage(savedMessage);
        } catch (e) {
            onDirty?.(true);
            setError((e as Error).message);
        } finally {
            setSaving(false);
        }
    }
    return (
        <div class="optimizer">
            <div class="optimizer-intro">
                <div>
                    <span class="eyebrow">YOUR SHARED DISC COLLECTION</span>
                    <h2>
                        {advanced
                            ? 'Advanced comparison'
                            : 'Optimize your builds'}
                    </h2>
                    <p>
                        Automatic recommendations, shared allocation, and a
                        clear list of equipment changes.
                    </p>
                </div>
                <div>
                    {!advanced && (
                        <button
                            type="button"
                            class="secondary"
                            onClick={() => setRoster(!roster)}
                        >
                            {roster
                                ? 'Choose a small group'
                                : 'Optimize roster'}
                        </button>
                    )}
                    <button
                        type="button"
                        class="secondary"
                        onClick={() => setAdvanced(!advanced)}
                    >
                        {advanced ? 'Back to simple optimization' : 'Advanced'}
                    </button>
                    <button
                        type="button"
                        class="primary"
                        disabled={!dirty || saving || importing || !baseHash}
                        onClick={() => void save()}
                    >
                        {saving ? 'Saving…' : 'Save preferences'}
                    </button>
                    <p class="muted">
                        {dirty
                            ? 'Unsaved preferences'
                            : 'Preferences saved with build snapshots'}
                    </p>
                </div>
            </div>
            {error && (
                <p role="alert" class="notice error">
                    {error}{' '}
                    <button
                        type="button"
                        class="text-button"
                        onClick={() => void onSave()}
                    >
                        Reload saved preferences
                    </button>
                </p>
            )}
            {message && (
                <p role="status" class="notice">
                    {message}
                </p>
            )}
            <div hidden={advanced}>
                {roster && (
                    <RosterOptimize
                        snapshot={snapshot}
                        settings={settings}
                        importing={importing}
                        onAdvanced={(id, nextKeys) => {
                            setAgentId(id);
                            setKeys(
                                nextKeys ??
                                    equippedKeys(
                                        snapshot.agents.find(a => a.id === id)!,
                                        snapshot
                                    )
                            );
                            setAdvanced(true);
                        }}
                    />
                )}
            </div>
            <div hidden={advanced || roster}>
                <QuickOptimize
                    snapshot={snapshot}
                    settings={settings}
                    onChange={update}
                    importing={importing}
                    onSelection={ids => {
                        setSimpleSelection(ids);
                        if (ids.length > 0) {
                            setAgentId(ids[0]);
                            setKeys(
                                equippedKeys(
                                    snapshot.agents.find(a => a.id === ids[0])!,
                                    snapshot
                                )
                            );
                        }
                    }}
                    onAdvanced={(id, nextKeys) => {
                        if (id) {
                            setAgentId(id);
                            setKeys(
                                nextKeys ??
                                    equippedKeys(
                                        snapshot.agents.find(a => a.id === id)!,
                                        snapshot
                                    )
                            );
                        }
                        setAdvanced(true);
                    }}
                />
            </div>
            <div hidden={!advanced}>
                <div class="optimizer-controls">
                    <label>
                        Agent
                        <select
                            aria-label="Agent to optimize"
                            value={agent.id}
                            onChange={e => {
                                const next = snapshot.agents.find(
                                    a => a.id === Number(e.currentTarget.value)
                                )!;
                                setAgentId(next.id);
                                setKeys(equippedKeys(next, snapshot));
                            }}
                        >
                            {snapshot.agents.map(a => (
                                <option key={a.id} value={a.id}>
                                    {a.name} · Lv. {a.level}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label class="check-line">
                        <input
                            type="checkbox"
                            checked={settings.lockedAgents.includes(agent.id)}
                            onChange={() => lockAgent(agent.id)}
                        />
                        Protect this Agent’s equipped build
                    </label>
                    <button
                        type="button"
                        class="secondary"
                        disabled={!changed}
                        onClick={() => setKeys(equippedKeys(agent, snapshot))}
                    >
                        Reset comparison
                    </button>
                </div>
                <div class="optimizer-note">
                    <b>Equipment-only estimates.</b> Anchored to the imported
                    stats, adding the difference in disc stats and recognized
                    2-piece bonuses. Existing Agent, W-engine and 4-piece
                    effects are held constant in the stat estimate. Supported
                    effect caps taper the preference score using the assumptions
                    below; combat damage, team buffs and uptime are not
                    simulated. A changed 4-piece bonus or unknown effect blocks
                    scoring. This is a stat preference score, not damage.
                </div>
                <SearchPanel
                    initialOrder={simpleSelection}
                    snapshot={snapshot}
                    settings={{
                        ...settings,
                        profiles: Object.fromEntries(
                            snapshot.agents.map(a => [
                                a.id,
                                recommendedProfile(a, settings.profiles[a.id])
                            ])
                        )
                    }}
                    agent={agent}
                    importing={importing}
                    onPreview={setKeys}
                />
                <div class="optimizer-grid">
                    <section class="optimizer-card">
                        <h3>
                            Trial loadout{' '}
                            <span class="muted">{discs.length}/6 slots</span>
                        </h3>
                        <p class="muted">
                            All {entries.length} observations remain separate,
                            including identical discs. Choosing another Agent’s
                            disc leaves their slot empty in a future allocation;
                            it does not swap your old disc back.
                        </p>
                        {Array.from({ length: 6 }, (_, index) => {
                            const own = entries.find(
                                e =>
                                    e.wearer?.id === agent.id &&
                                    e.disc.position === index + 1
                            );
                            const selected = entries.find(
                                e => e.key === keys[index]
                            );
                            const protectedSlot =
                                settings.lockedAgents.includes(agent.id) ||
                                (!!own && isLocked(own, settings, snapshot));
                            return (
                                <div class="trial-slot" key={index}>
                                    <div class="slot-number">{index + 1}</div>
                                    <div>
                                        <label for={`trial-${index}`}>
                                            Slot {index + 1}
                                        </label>
                                        <select
                                            id={`trial-${index}`}
                                            value={keys[index]}
                                            disabled={protectedSlot}
                                            onChange={e => {
                                                const next = [...keys];
                                                next[index] =
                                                    e.currentTarget.value;
                                                setKeys(next);
                                            }}
                                        >
                                            <option value="">Empty slot</option>
                                            {entries
                                                .filter(
                                                    e =>
                                                        e.disc.position ===
                                                            index + 1 &&
                                                        canUse(
                                                            e,
                                                            agent,
                                                            settings,
                                                            snapshot
                                                        )
                                                )
                                                .map(e => (
                                                    <option
                                                        key={e.key}
                                                        value={e.key}
                                                    >
                                                        {e.disc.set_effect.name}{' '}
                                                        +{e.disc.level} ·{' '}
                                                        {e.disc.main_properties
                                                            .map(
                                                                s =>
                                                                    `${statName(s)} ${s.value}`
                                                            )
                                                            .join(', ')}{' '}
                                                        ·{' '}
                                                        {e.wearer?.name ??
                                                            'unequipped inventory'}
                                                    </option>
                                                ))}
                                        </select>
                                        {selected && (
                                            <p class="muted">
                                                {selected.disc.properties
                                                    .map(
                                                        s =>
                                                            `${statName(s)} ${s.value}`
                                                    )
                                                    .join(' · ')}
                                            </p>
                                        )}
                                    </div>
                                    {own && (
                                        <button
                                            type="button"
                                            class={`text-button ${isLocked(own, settings, snapshot) ? 'locked' : ''}`}
                                            disabled={settings.lockedAgents.includes(
                                                agent.id
                                            )}
                                            aria-label={`${isLocked(own, settings, snapshot) ? 'Unlock' : 'Lock'} equipped slot ${index + 1}`}
                                            onClick={() =>
                                                lockDisc(lockKey(own))
                                            }
                                        >
                                            {isLocked(own, settings, snapshot)
                                                ? 'Locked'
                                                : 'Lock'}
                                        </button>
                                    )}
                                </div>
                            );
                        })}
                        <p class="optimizer-note">
                            Comparison only. No equipment or saved assignments
                            are changed.
                        </p>
                        {donors.length > 0 && (
                            <div class="donor-list">
                                <h4>Agents contributing discs</h4>
                                {donors.map(([d, slots]) => (
                                    <p key={d.id}>
                                        {d.name}: slots {slots.join(', ')}{' '}
                                        <button
                                            type="button"
                                            class="text-button"
                                            onClick={() => lockAgent(d.id)}
                                        >
                                            Protect {d.name}
                                        </button>
                                    </p>
                                ))}
                            </div>
                        )}
                        <details>
                            <summary>Set effects in this comparison</summary>
                            {Object.entries(setCounts(discs)).map(
                                ([id, count]) => {
                                    const set = sets.find(
                                        s => s.id === Number(id)
                                    )!;
                                    return (
                                        <p key={id}>
                                            <b>
                                                {set.name} · {count} pieces
                                            </b>
                                            <br />
                                            {count >= 2
                                                ? clean(
                                                      set.two_piece_description
                                                  )
                                                : '2-piece bonus inactive'}
                                            {count >= 4 && (
                                                <>
                                                    <br />
                                                    {clean(
                                                        set.four_piece_description
                                                    )}{' '}
                                                    <em>
                                                        (effect held constant)
                                                    </em>
                                                </>
                                            )}
                                        </p>
                                    );
                                }
                            )}
                        </details>
                    </section>
                    <section class="optimizer-card">
                        <h3>Stat comparison</h3>
                        <div class="score-summary">
                            <div>
                                <span>Imported score</span>
                                <b>{format(current.score)}</b>
                            </div>
                            <div>
                                <span>Trial score</span>
                                <b>{format(trial.score)}</b>
                            </div>
                        </div>
                        <div class="optimizer-table-wrap">
                            <table class="optimizer-table">
                                <thead>
                                    <tr>
                                        <th>Stat</th>
                                        <th>Imported</th>
                                        <th>Trial estimate</th>
                                        <th>Change</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {trial.projection.rows
                                        .filter(
                                            r =>
                                                r.current !== null ||
                                                r.delta !== 0
                                        )
                                        .map(r => (
                                            <tr key={r.name}>
                                                <th>
                                                    {r.name}
                                                    {r.reason && (
                                                        <small>
                                                            {r.reason}
                                                        </small>
                                                    )}
                                                </th>
                                                <td>
                                                    {format(
                                                        r.current,
                                                        r.percent
                                                    )}
                                                </td>
                                                <td>
                                                    {format(
                                                        r.projected,
                                                        r.percent
                                                    )}
                                                </td>
                                                <td
                                                    class={
                                                        r.delta !== null &&
                                                        r.delta > 0
                                                            ? 'positive'
                                                            : ''
                                                    }
                                                >
                                                    {r.delta !== null &&
                                                    r.delta > 0
                                                        ? '+'
                                                        : ''}
                                                    {format(r.delta, r.percent)}
                                                </td>
                                            </tr>
                                        ))}
                                </tbody>
                            </table>
                        </div>
                        {trial.projection.warnings.map(w => (
                            <p key={w} class="optimizer-warning">
                                {w}
                            </p>
                        ))}
                        {trial.violations.length > 0 && (
                            <div class="optimizer-warning">
                                <b>Targets not met</b>
                                <ul>
                                    {trial.violations.map(v => (
                                        <li key={v}>{v}</li>
                                    ))}
                                </ul>
                            </div>
                        )}
                        {trial.score === null && !trial.projection.blocked && (
                            <p class="muted">
                                Set a positive stat weight below to enable
                                ranking. Required stats must have a supported
                                projection.
                            </p>
                        )}
                    </section>
                </div>
                <section class="optimizer-card">
                    <div class="optimizer-section-heading">
                        <div>
                            <h3>One-slot candidates</h3>
                            <p class="muted">
                                Top 10 valid replacements for one slot in the
                                current trial. This is not a six-slot or global
                                search.
                            </p>
                        </div>
                        <label>
                            Compare slot
                            <select
                                aria-label="Candidate slot"
                                value={slot}
                                onChange={e =>
                                    setSlot(Number(e.currentTarget.value))
                                }
                            >
                                {[1, 2, 3, 4, 5, 6].map(i => (
                                    <option key={i} value={i}>
                                        {i}
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>
                    {options.length > 0 ? (
                        <div class="candidate-list">
                            {options.map(({ entry, keys: next, result }) => (
                                <button
                                    key={entry.key}
                                    type="button"
                                    class={
                                        keys[slot - 1] === entry.key
                                            ? 'selected'
                                            : ''
                                    }
                                    onClick={() => setKeys(next)}
                                >
                                    <span>
                                        <b>{entry.disc.set_effect.name}</b>
                                        <small>
                                            {entry.wearer?.name ??
                                                'Unequipped inventory'}{' '}
                                            · Slot {slot} ·{' '}
                                            {entry.disc.main_properties
                                                .map(
                                                    s =>
                                                        `${statName(s)} ${s.value}`
                                                )
                                                .join(', ')}
                                        </small>
                                    </span>
                                    <strong>{format(result.score)} pts</strong>
                                </button>
                            ))}
                        </div>
                    ) : (
                        <p class="empty-state">
                            No scored candidates. Set stat weights and review
                            set requirements, targets, locks, or unsupported
                            effects.
                        </p>
                    )}
                </section>
                <section class="optimizer-card">
                    <h3>{agent.name}’s build preferences</h3>
                    <p class="muted">
                        Weights are your preferences. Supported effect caps use
                        the imported skill values and the assumptions below.
                        Targets refer to the equipment estimate; combat damage
                        and team rotations are not simulated.
                    </p>
                    <RatingControls
                        agent={agent}
                        profile={profile}
                        onChange={updateProfile}
                    />
                    <CapControls
                        agent={agent}
                        profile={profile}
                        onChange={updateProfile}
                    />
                    <div class="profile-selects">
                        {(['fourSet', 'twoSet'] as const).map(field => (
                            <label key={field}>
                                {field === 'fourSet'
                                    ? 'Required 4-piece'
                                    : 'Required 2-piece'}
                                <select
                                    aria-label={
                                        field === 'fourSet'
                                            ? 'Required 4-piece set'
                                            : 'Required 2-piece set'
                                    }
                                    value={profile[field]}
                                    onChange={e =>
                                        updateProfile({
                                            ...profile,
                                            [field]: e.currentTarget.value
                                        })
                                    }
                                >
                                    <option value="">No requirement</option>
                                    {sets.map(s => (
                                        <option key={s.id} value={s.id}>
                                            {s.name}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        ))}
                        {[4, 5, 6].map(i => (
                            <label key={i}>
                                Slot {i} main stat
                                <select
                                    aria-label={`Preferred slot ${i} main stat`}
                                    value={profile.mains[i] ?? ''}
                                    onChange={e =>
                                        updateProfile({
                                            ...profile,
                                            mains: {
                                                ...profile.mains,
                                                [i]: e.currentTarget.value
                                            }
                                        })
                                    }
                                >
                                    <option value="">Any main stat</option>
                                    {[
                                        ...new Map(
                                            entries
                                                .filter(
                                                    e => e.disc.position === i
                                                )
                                                .flatMap(e =>
                                                    e.disc.main_properties.map(
                                                        p =>
                                                            [
                                                                p.type,
                                                                statName(p)
                                                            ] as const
                                                    )
                                                )
                                        ).entries()
                                    ].map(([id, name]) => (
                                        <option key={id} value={id}>
                                            {name}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        ))}
                    </div>
                    <p class="muted">
                        Weight = points per stat unit (1% = 1 unit). A soft cap
                        reduces the weight above your target; “After cap” is the
                        fraction retained, from 0 to 1. CRIT chance scoring
                        stops at 100%; Dialyn’s supported Impact conversion can
                        extend the scoring threshold at lower Core levels.
                    </p>
                    <div class="optimizer-table-wrap">
                        <table class="optimizer-table preference-table">
                            <thead>
                                <tr>
                                    <th>Stat</th>
                                    <th>Weight</th>
                                    <th>Minimum</th>
                                    <th>Soft cap</th>
                                    <th>After cap</th>
                                </tr>
                            </thead>
                            <tbody>
                                {metrics.map(([id, name]) => {
                                    const rule =
                                        profile.rules[id] ?? blankRule();
                                    return (
                                        <tr key={id}>
                                            <th>{name}</th>
                                            {(
                                                [
                                                    'weight',
                                                    'minimum',
                                                    'cap',
                                                    'afterCap'
                                                ] as const
                                            ).map(field => (
                                                <td key={field}>
                                                    <input
                                                        type="number"
                                                        min="0"
                                                        max={
                                                            field === 'afterCap'
                                                                ? 1
                                                                : 1000000
                                                        }
                                                        step="any"
                                                        aria-label={`${name} ${field}`}
                                                        placeholder={
                                                            field ===
                                                                'minimum' ||
                                                            field === 'cap'
                                                                ? 'None'
                                                                : '0'
                                                        }
                                                        value={
                                                            rule[field] ?? ''
                                                        }
                                                        onInput={e => {
                                                            const value =
                                                                e.currentTarget
                                                                    .value;
                                                            const numeric =
                                                                value === '' &&
                                                                (field ===
                                                                    'cap' ||
                                                                    field ===
                                                                        'minimum')
                                                                    ? null
                                                                    : Math.max(
                                                                          0,
                                                                          Math.min(
                                                                              field ===
                                                                                  'afterCap'
                                                                                  ? 1
                                                                                  : 1000000,
                                                                              Number(
                                                                                  value
                                                                              ) ||
                                                                                  0
                                                                          )
                                                                      );
                                                            updateProfile({
                                                                ...profile,
                                                                rules: {
                                                                    ...profile.rules,
                                                                    [id]: {
                                                                        ...rule,
                                                                        [field]:
                                                                            numeric
                                                                    }
                                                                }
                                                            });
                                                        }}
                                                    />
                                                </td>
                                            ))}
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </section>
                <section class="optimizer-card">
                    <h3>Protected equipment</h3>
                    <p class="muted">
                        Protecting an Agent fixes their current loadout and
                        removes their discs from other Agents’ candidates.
                        Changing a lock resets the trial comparison.
                    </p>
                    {stale && (
                        <p class="optimizer-warning">
                            {settings.lockedDiscs.length} disc locks belong to
                            an older import and are ignored. Agent protections
                            remain active. Review individual disc locks for this
                            snapshot.
                        </p>
                    )}
                    <div class="agent-locks">
                        {snapshot.agents
                            .filter(a => a.discs.length > 0)
                            .map(a => (
                                <label key={a.id} class="check-line">
                                    <input
                                        type="checkbox"
                                        checked={settings.lockedAgents.includes(
                                            a.id
                                        )}
                                        onChange={() => lockAgent(a.id)}
                                    />
                                    {a.name}
                                </label>
                            ))}
                    </div>
                    <p class="muted">
                        Individual locks:{' '}
                        {stale ? 0 : settings.lockedDiscs.length}. Select an
                        Agent and use Lock beside their equipped slots.
                    </p>
                </section>
            </div>
        </div>
    );
}
