import type { JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { inventoryDiscs, inventoryVersion } from './data.ts';
import { DiscSummary, SlotChange } from './disc-summary.tsx';
import {
    appliedEffectCaps,
    defaultProfile,
    equippedKeys,
    evaluate,
    loadout,
    presentKeys,
    CAP_MODEL_VERSION,
    type OptimizerSettings
} from './optimizer.ts';
import type { Allocation, SearchProgress, SearchRequest } from './search.ts';
import { specialtyGroups } from './specialty-priority.ts';
import type { Agent, Snapshot } from './types.ts';

/** What `search.worker.ts` posts */
type WorkerMessage =
    | { type: 'progress'; progress: SearchProgress }
    | { type: 'candidate'; result: Allocation }
    | { type: 'result'; result: Allocation }
    | { type: 'error'; message: string };

const fmt = (n: number | null): string =>
    n === null
        ? 'Unavailable'
        : n.toLocaleString(undefined, { maximumFractionDigits: 2 });
// Summary cards round like the game does: whole flat stats, one decimal for %
// and two for Energy Regen, whose totals are small decimals.
const fmtStat = (n: number | null, digits: number): string =>
    n === null
        ? 'Unavailable'
        : n.toLocaleString(undefined, { maximumFractionDigits: digits });
const statDigits = (row: { id: number; percent: boolean }): number =>
    row.percent ? 1 : row.id === 11 ? 2 : 0;
export function SearchPanel({
    snapshot,
    settings,
    agent,
    importing,
    onPreview,
    simpleOrder,
    initialOrder,
    roster
}: {
    snapshot: Snapshot;
    settings: OptimizerSettings;
    agent: Agent;
    importing: boolean;
    onPreview: (keys: string[]) => void;
    simpleOrder?: number[];
    initialOrder?: number[];
    roster?: { budgetMs: number };
}): JSX.Element {
    const [chosenMode, setMode] = useState<SearchRequest['mode']>('single');
    const mode = roster
        ? 'specialty'
        : simpleOrder
          ? simpleOrder.length === 1
              ? 'single'
              : 'specialty'
          : chosenMode;
    const [agentWeights, setAgentWeights] = useState<Record<string, number>>(
        {}
    );
    const globalMode =
        mode === 'balanced' || mode === 'weighted' || mode === 'specialty';
    const [order, setOrder] = useState<number[]>([agent.id]);
    useEffect(() => {
        if (initialOrder) {
            setOrder(initialOrder);
        }
    }, [initialOrder]);
    const [addId, setAddId] = useState('');
    const [donorsChecked, setAllowDonors] = useState(false);
    const allowDonors = !!roster || donorsChecked;
    const [running, setRunning] = useState(false);
    const [progress, setProgress] = useState<SearchProgress | null>(null);
    const [outcome, setOutcome] = useState<{
        key: string;
        result: Allocation;
    } | null>(null);
    const [error, setError] = useState('');
    const worker = useRef<Worker | null>(null);
    const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(
        undefined
    );
    const activeOrder = simpleOrder ?? (mode === 'single' ? [agent.id] : order);
    // The inventory is a search input: results reference its keys, which an
    // accepted scan can replace before the reset effect below runs.
    const inventory = useMemo(() => inventoryVersion(snapshot), [snapshot]);
    const inputKey = JSON.stringify([
        inventory,
        settings,
        activeOrder,
        allowDonors,
        mode,
        agentWeights,
        roster
    ]);
    const result = outcome?.key === inputKey ? outcome.result : null;
    function stop(): void {
        worker.current?.terminate();
        worker.current = null;
        clearTimeout(timeout.current);
        setRunning(false);
    }
    useEffect(() => {
        stop();
        setOutcome(null);
        setError('');
        setProgress(null);
        return () => {
            worker.current?.terminate();
            clearTimeout(timeout.current);
        };
    }, [inputKey, snapshot]);
    useEffect(() => {
        if (importing) {
            stop();
            setOutcome(null);
        }
    }, [importing]);
    function start(): void {
        if (worker.current || importing) {
            return;
        }
        setOutcome(null);
        setError('');
        setProgress(null);
        setRunning(true);
        try {
            const task = new Worker(
                new URL('./search.worker.ts', import.meta.url),
                {
                    type: 'module'
                }
            );
            worker.current = task;
            const onMessage = (event: MessageEvent<WorkerMessage>): void => {
                if (worker.current !== task) {
                    return;
                }
                if (event.data.type === 'progress') {
                    setProgress(event.data.progress);
                } else if (event.data.type === 'candidate') {
                    setOutcome({ key: inputKey, result: event.data.result });
                } else {
                    stop();
                    if (event.data.type === 'result') {
                        setOutcome({
                            key: inputKey,
                            result: event.data.result
                        });
                    } else {
                        setError(event.data.message);
                    }
                }
            };
            task.addEventListener('message', onMessage);
            task.addEventListener('error', () => {
                if (worker.current === task) {
                    stop();
                    setError(
                        'The search worker failed. Reload and retry; imported builds are unchanged.'
                    );
                }
            });
            timeout.current = setTimeout(
                () => {
                    if (worker.current === task) {
                        stop();
                        setError(
                            roster
                                ? 'Time limit reached. The best valid proposal found is retained below.'
                                : 'Search stopped after 30 seconds. Narrow the pool with main-stat or set requirements and try again. No proposal was applied.'
                        );
                    }
                },
                roster ? roster.budgetMs + 1000 : 30000
            );
            const request: SearchRequest = {
                snapshot,
                settings,
                order: activeOrder,
                mode,
                allowDonors,
                agentWeights,
                roster
            };
            task.postMessage(request);
        } catch {
            stop();
            setError('This browser could not start the search worker.');
        }
    }
    function move(index: number, delta: number): void {
        const next = [...order];
        [next[index], next[index + delta]] = [next[index + delta], next[index]];
        setOrder(next);
    }
    const pool = inventoryDiscs(snapshot);
    const affected = result?.complete
        ? snapshot.agents.filter(
              a =>
                  JSON.stringify(result.assignments[a.id]) !==
                  JSON.stringify(equippedKeys(a, snapshot))
          )
        : [];
    function download(): void {
        if (!result?.complete) {
            return;
        }
        const data = {
            format: 'zzz-allocation-proposal',
            version: 1,
            uid: snapshot.uid,
            snapshot: snapshot.completedAt,
            createdAt: new Date().toISOString(),
            mode,
            order: activeOrder,
            allowDonors,
            settings,
            assignments: result.assignments,
            search: result.results,
            agentWeights,
            global: result.global,
            roster,
            capModelVersion: CAP_MODEL_VERSION,
            effectCaps: Object.fromEntries(
                result.results.map(r => {
                    const target = snapshot.agents.find(
                        a => a.id === r.agentId
                    )!;
                    return [
                        target.id,
                        appliedEffectCaps(
                            target,
                            settings.profiles[target.id] ??
                                defaultProfile(target)
                        )
                    ];
                })
            ),
            discs: pool.map(e => ({
                key: e.key,
                originalWearer: e.wearer?.id ?? null,
                disc: e.disc
            })),
            note: 'Equipment-stat proposal only. Conditional combat effects are held constant. No in-game changes have been made.'
        };
        const url = URL.createObjectURL(
            new Blob([JSON.stringify(data, null, 2)], {
                type: 'application/json'
            })
        );
        const link = document.createElement('a');
        link.href = url;
        link.download = `zzz-${snapshot.uid}-proposal.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    return (
        <section class="optimizer-card search-panel">
            <div class="optimizer-section-heading">
                <div>
                    <span class="eyebrow">
                        {roster
                            ? '2 · OPTIMIZE & REVIEW'
                            : simpleOrder
                              ? '3 · OPTIMIZE & REVIEW'
                              : 'SIX-SLOT SEARCH'}
                    </span>
                    <h3>
                        {simpleOrder
                            ? 'Find a better allocation'
                            : 'Find builds and allocate discs'}
                    </h3>
                    <p class="muted">
                        Search uses your current preferences, including unsaved
                        edits. All six slots must be filled and constraints must
                        be met.
                    </p>
                </div>
                {!simpleOrder && (
                    <label>
                        Strategy
                        <select
                            aria-label="Search strategy"
                            value={mode}
                            onChange={e =>
                                setMode(e.currentTarget.value as typeof mode)
                            }
                        >
                            <option value="single">Single Agent</option>
                            <option value="priority">Priority order</option>
                            <option value="specialty">Specialty groups</option>
                            <option value="balanced">Balanced</option>
                            <option value="weighted">Weighted global</option>
                        </select>
                    </label>
                )}
            </div>
            {simpleOrder && (
                <p class="muted">
                    {mode === 'single'
                        ? 'Individual optimization'
                        : 'Specialty-group priority'}{' '}
                    · {activeOrder.length} selected · tie-breaks prefer fewer
                    equipment changes.{' '}
                    {roster
                        ? 'Valid proposals appear as they are found. Stop at any time to keep the best available proposal.'
                        : 'Other strategies are available in Advanced.'}
                </p>
            )}
            {mode === 'specialty' && (
                <div class="specialty-priorities">
                    <ol>
                        {specialtyGroups.slice(0, 3).map((g, i) => (
                            <li key={g.label}>
                                <span>{i + 1}</span>
                                <div>
                                    <small>Priority group {i + 1}</small>
                                    <strong>{g.label}</strong>
                                </div>
                            </li>
                        ))}
                    </ol>
                    <details>
                        <summary>How priorities work</summary>
                        <p class="muted">
                            Optimize each group’s lowest retained score, then
                            its average, before considering the next group. All
                            specialties within a group have equal priority.
                            Lower-priority gains cannot outweigh a
                            higher-priority group’s loss. Every selected agent
                            still needs a valid complete build; locks, selected
                            sets and minimum stats remain required.
                        </p>
                    </details>
                </div>
            )}
            {!simpleOrder && (
                <div>
                    {mode === 'single' ? (
                        <p>
                            Searching for <b>{agent.name}</b>. Select another
                            Agent above to change the target.
                        </p>
                    ) : (
                        <>
                            <p class="muted">
                                {mode === 'priority'
                                    ? 'Earlier Agents choose first. Ties prefer fewer equipment changes. This greedy strategy can leave later Agents without a valid build; it does not backtrack or maximize a global score.'
                                    : mode === 'specialty'
                                      ? 'Groups follow the imported HoYoLAB specialty. Selection order does not rank agents within their group.'
                                      : mode === 'balanced'
                                        ? 'Maximize the lowest retained score among selected Agents, then their average. Selection order has no priority meaning.'
                                        : 'Maximize the weighted average retained score. Agent importance controls the tradeoff; selection order has no priority meaning.'}
                            </p>
                            {globalMode && (
                                <p class="muted">
                                    Retained score = proposed stat score ÷ best
                                    individual score found with the same pool
                                    and constraints. Individual results may be
                                    approximate. This compares your stat
                                    preferences, not damage or percentage
                                    improvement.
                                </p>
                            )}
                            <ol class="priority-list">
                                {order.map((id, index) => (
                                    <li key={id}>
                                        <b>
                                            {
                                                snapshot.agents.find(
                                                    a => a.id === id
                                                )?.name
                                            }
                                        </b>
                                        <div>
                                            {mode === 'weighted' && (
                                                <label class="importance-input">
                                                    Importance
                                                    <input
                                                        type="number"
                                                        min="0.01"
                                                        max="1000"
                                                        step="0.1"
                                                        aria-label={`${snapshot.agents.find(a => a.id === id)?.name} importance`}
                                                        value={
                                                            agentWeights[id] ??
                                                            1
                                                        }
                                                        onInput={e =>
                                                            setAgentWeights({
                                                                ...agentWeights,
                                                                [id]: Number(
                                                                    e
                                                                        .currentTarget
                                                                        .value
                                                                )
                                                            })
                                                        }
                                                    />
                                                </label>
                                            )}
                                            {mode === 'priority' && (
                                                <>
                                                    <button
                                                        type="button"
                                                        class="text-button"
                                                        disabled={!index}
                                                        aria-label={`Move ${snapshot.agents.find(a => a.id === id)?.name} earlier`}
                                                        onClick={() =>
                                                            move(index, -1)
                                                        }
                                                    >
                                                        ↑
                                                    </button>
                                                    <button
                                                        type="button"
                                                        class="text-button"
                                                        disabled={
                                                            index ===
                                                            order.length - 1
                                                        }
                                                        aria-label={`Move ${snapshot.agents.find(a => a.id === id)?.name} later`}
                                                        onClick={() =>
                                                            move(index, 1)
                                                        }
                                                    >
                                                        ↓
                                                    </button>
                                                </>
                                            )}
                                            <button
                                                type="button"
                                                class="text-button"
                                                onClick={() =>
                                                    setOrder(
                                                        order.filter(
                                                            a => a !== id
                                                        )
                                                    )
                                                }
                                            >
                                                Remove
                                            </button>
                                        </div>
                                    </li>
                                ))}
                            </ol>
                            <div class="add-priority">
                                <label>
                                    Add Agent
                                    <select
                                        aria-label={
                                            mode === 'priority'
                                                ? 'Add priority Agent'
                                                : 'Add allocation Agent'
                                        }
                                        value={addId}
                                        onChange={e =>
                                            setAddId(e.currentTarget.value)
                                        }
                                    >
                                        <option value="">
                                            Choose an Agent
                                        </option>
                                        {snapshot.agents
                                            .filter(a => !order.includes(a.id))
                                            .map(a => (
                                                <option key={a.id} value={a.id}>
                                                    {a.name}
                                                </option>
                                            ))}
                                    </select>
                                </label>
                                <button
                                    type="button"
                                    class="secondary"
                                    disabled={!addId || order.length >= 8}
                                    onClick={() => {
                                        setOrder([...order, Number(addId)]);
                                        setAddId('');
                                    }}
                                >
                                    {mode === 'priority'
                                        ? 'Add to priority order'
                                        : 'Add to allocation'}
                                </button>
                                <span class="muted">Up to 8 Agents</span>
                            </div>
                        </>
                    )}
                </div>
            )}
            {!roster && (
                <label class="check-line search-donors">
                    <input
                        type="checkbox"
                        checked={allowDonors}
                        onChange={e => setAllowDonors(e.currentTarget.checked)}
                    />
                    Borrow discs from unselected agents
                </label>
            )}
            <p class="muted">
                {roster
                    ? 'Bench agents may donate discs. Protect agents keep their equipment. Existing individual locks remain enforced.'
                    : allowDonors
                      ? 'Unprotected donor builds may lose discs. Every affected Agent is listed in the proposal.'
                      : 'Only selected Agents contribute discs. Unselected builds stay intact.'}{' '}
                {!roster &&
                    'Protected Agents and individual locks are always respected.'}
            </p>
            <div class="search-actions">
                <button
                    type="button"
                    class="primary"
                    disabled={running || importing || activeOrder.length === 0}
                    onClick={start}
                >
                    {running
                        ? 'Searching…'
                        : simpleOrder
                          ? 'Optimize builds'
                          : mode === 'single'
                            ? 'Search six slots'
                            : mode === 'priority'
                              ? 'Allocate in priority order'
                              : 'Find global allocation'}
                </button>
                {running && (
                    <button
                        type="button"
                        class="secondary"
                        onClick={() => {
                            stop();
                            setError(
                                roster
                                    ? 'Search stopped. Any valid proposal found is retained below.'
                                    : 'Search cancelled. Imported builds are unchanged.'
                            );
                        }}
                    >
                        {roster ? 'Stop and keep best' : 'Cancel search'}
                    </button>
                )}
                {result?.complete && (
                    <button type="button" class="secondary" onClick={download}>
                        Download top-choice proposal
                    </button>
                )}
            </div>
            <details class="search-method">
                <summary>Search limits and accuracy</summary>
                {roster ? (
                    <p class="muted">
                        Roster search keeps a valid equipped baseline when it
                        meets your requirements, explores up to 32 initial
                        builds per agent, and improves allocations with bounded
                        two- and three-agent trades. The time budget is{' '}
                        {roster.budgetMs / 1000} seconds. Results are
                        approximate; failure does not prove no allocation
                        exists. Individual reference scores are fixed after the
                        initial candidate search, so they are estimates and a
                        later proposal may exceed 100% retained score.
                    </p>
                ) : (
                    <p class="muted">
                        Up to 50,000 combinations: exhaustive within the
                        supported model. Larger pools: a beam search keeps 200
                        partial builds at each slot and may miss better or
                        feasible builds. Runs in a background worker with a
                        30-second limit.{' '}
                        {globalMode &&
                            'Global search combines up to 256 leading builds per Agent, equipped builds, and alternatives from rotated priority searches, retaining up to 512 partial allocations. Any pruning makes the joint result approximate; a better or feasible allocation may be missed.'}
                    </p>
                )}
            </details>
            {running && (
                <p role="status" class="search-progress">
                    {progress
                        ? `${snapshot.agents.find(a => a.id === progress.agentId)?.name}: ${progress.phase} · ${progress.examined.toLocaleString()} candidates checked`
                        : 'Preparing search…'}
                </p>
            )}
            {error && (
                <p role="alert" class="optimizer-warning">
                    {error}
                </p>
            )}
            {result && (
                <div class="search-results">
                    <h4>
                        {result.complete
                            ? running
                                ? 'Best proposal so far'
                                : 'Proposal ready'
                            : 'Search incomplete — no allocation proposal'}
                    </h4>
                    {simpleOrder && result.complete && (
                        <div class="quick-result-summary">
                            <p>
                                {result.results.every(r => r.exact) &&
                                (!result.global || result.global.exact)
                                    ? 'Exhaustive search'
                                    : 'Best found by an approximate search'}{' '}
                                within the supported equipment model. Scores
                                measure preferences, not damage.
                            </p>
                            <section
                                class="proposal-summary"
                                aria-label="Proposal summary"
                            >
                                <span>
                                    <strong>{result.results.length}</strong>{' '}
                                    agents built
                                </span>
                                <span>
                                    <strong>
                                        {
                                            result.results.filter(
                                                r => r.builds[0].changes > 0
                                            ).length
                                        }
                                    </strong>{' '}
                                    builds changed
                                </span>
                                <span>
                                    <strong>
                                        {result.results.reduce(
                                            (sum, r) =>
                                                sum + r.builds[0].changes,
                                            0
                                        )}
                                    </strong>{' '}
                                    slots reassigned
                                </span>
                            </section>
                            <div class="allocation-grid">
                                {result.results.map(r => {
                                    const a = snapshot.agents.find(
                                        a => a.id === r.agentId
                                    )!;
                                    const p = settings.profiles[a.id];
                                    const before = evaluate(a, a.discs, p);
                                    const after = evaluate(
                                        a,
                                        loadout(
                                            a,
                                            presentKeys(
                                                r.builds[0].keys,
                                                snapshot
                                            ),
                                            snapshot
                                        ),
                                        p
                                    );
                                    const changes =
                                        after.projection.rows.filter(
                                            row =>
                                                row.delta !== null &&
                                                Math.abs(row.delta) > 1e-7 &&
                                                (p.rules[row.id]?.weight ?? 0) >
                                                    0
                                        );
                                    return (
                                        <article
                                            class={`allocation-impact ${r.builds[0].changes ? 'has-changes' : 'unchanged'}`}
                                            key={a.id}
                                        >
                                            <div class="allocation-heading">
                                                <b>{a.name}</b>
                                                <span>
                                                    {r.builds[0].changes
                                                        ? `${r.builds[0].changes} slot${r.builds[0].changes === 1 ? '' : 's'} changed`
                                                        : 'Keep build'}
                                                </span>
                                            </div>
                                            <p>
                                                {changes.length > 0
                                                    ? changes
                                                          .map(
                                                              row =>
                                                                  `${row.name}: ${fmtStat(row.current, statDigits(row))} → ${fmtStat(row.projected, statDigits(row))}${row.percent ? '%' : ''}`
                                                          )
                                                          .join(' · ')
                                                    : r.builds[0].changes
                                                      ? 'Scored stats are unchanged; this build may release useful discs for another selected agent.'
                                                      : 'Keep the currently equipped discs.'}
                                            </p>
                                            {appliedEffectCaps(a, p).map(
                                                cap => {
                                                    const row =
                                                        after.projection.rows.find(
                                                            row =>
                                                                row.id ===
                                                                cap.stat
                                                        );
                                                    return (
                                                        <p key={cap.stat}>
                                                            {cap.effect}:{' '}
                                                            {row?.projected !=
                                                                null &&
                                                            row.projected +
                                                                1e-7 >=
                                                                cap.threshold
                                                                ? 'target reached'
                                                                : 'below target'}{' '}
                                                            ·{' '}
                                                            {fmt(
                                                                row?.projected ??
                                                                    null
                                                            )}{' '}
                                                            /{' '}
                                                            {fmt(cap.threshold)}{' '}
                                                            initial stat
                                                            {cap.scope ===
                                                            'combat'
                                                                ? ' (after accounting for your assumed combat bonus)'
                                                                : ''}
                                                            .
                                                        </p>
                                                    );
                                                }
                                            )}
                                            {before.score !== null &&
                                                after.score !== null &&
                                                r.builds[0].changes > 0 &&
                                                Math.abs(
                                                    after.score - before.score
                                                ) <
                                                    Math.max(
                                                        1,
                                                        Math.abs(before.score)
                                                    ) *
                                                        0.001 && (
                                                    <p class="muted">
                                                        Very small modeled score
                                                        change for this agent.
                                                        Keeping the equipped
                                                        build is reasonable
                                                        unless the shared
                                                        allocation benefits
                                                        another agent.
                                                    </p>
                                                )}
                                        </article>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                    {simpleOrder &&
                        result.errors.map(e => (
                            <p key={e} role="alert" class="optimizer-warning">
                                {e}
                            </p>
                        ))}
                    <details open={!simpleOrder}>
                        <summary>
                            Scores, targets and full stat comparisons
                        </summary>
                        {result.global && (
                            <div class="global-summary">
                                <p>
                                    <b>
                                        {result.global.exact
                                            ? 'Exhaustive joint search'
                                            : 'Approximate joint search'}
                                    </b>{' '}
                                    ·{' '}
                                    {mode === 'specialty'
                                        ? "First active group's lowest retained score"
                                        : mode === 'balanced'
                                          ? 'Lowest retained score'
                                          : 'Weighted average retained score'}
                                    : {fmt(result.global.objective * 100)}%
                                </p>
                                {result.global.specialtyGroups?.map(g => (
                                    <p key={g.group}>
                                        Group {g.group} · {g.label}: lowest{' '}
                                        {fmt(g.minimum * 100)}% · average{' '}
                                        {fmt(g.average * 100)}%
                                    </p>
                                ))}
                                <div class="optimizer-table-wrap">
                                    <table class="optimizer-table">
                                        <thead>
                                            <tr>
                                                <th>Agent</th>
                                                <th>Individual reference</th>
                                                <th>Allocated score</th>
                                                <th>Retained</th>
                                                {mode === 'weighted' && (
                                                    <th>Importance</th>
                                                )}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {result.results.map(r => (
                                                <tr key={r.agentId}>
                                                    <th>
                                                        {
                                                            snapshot.agents.find(
                                                                a =>
                                                                    a.id ===
                                                                    r.agentId
                                                            )?.name
                                                        }
                                                    </th>
                                                    <td>
                                                        {fmt(
                                                            result.global!
                                                                .references[
                                                                r.agentId
                                                            ]
                                                        )}
                                                    </td>
                                                    <td>
                                                        {fmt(r.builds[0].score)}
                                                    </td>
                                                    <td>
                                                        {fmt(
                                                            result.global!
                                                                .retained[
                                                                r.agentId
                                                            ] * 100
                                                        )}
                                                        %
                                                    </td>
                                                    {mode === 'weighted' && (
                                                        <td>
                                                            {agentWeights[
                                                                r.agentId
                                                            ] ?? 1}
                                                        </td>
                                                    )}
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                                <p class="muted">
                                    Each individual reference assumes that Agent
                                    can choose first. Joint allocation shares
                                    each disc only once. A higher retained score
                                    is better within your stat preferences;
                                    combat effects are held constant.
                                </p>
                            </div>
                        )}
                        {result.errors.map(e => (
                            <p key={e} role="alert" class="optimizer-warning">
                                {e}
                            </p>
                        ))}
                        {result.results.map(r => {
                            const target = snapshot.agents.find(
                                a => a.id === r.agentId
                            )!;
                            const profile =
                                settings.profiles[target.id] ??
                                defaultProfile(target);
                            const baseline = evaluate(
                                target,
                                target.discs,
                                profile
                            );
                            return (
                                <div
                                    class="agent-search-result"
                                    key={r.agentId}
                                >
                                    <h4>{target.name}</h4>
                                    {appliedEffectCaps(target, profile).map(
                                        cap => (
                                            <p
                                                class="applied-cap"
                                                key={cap.stat}
                                            >
                                                {cap.effect}: score tapers at{' '}
                                                {fmt(cap.threshold)} ·{' '}
                                                {fmt(cap.afterCap * 100)}%
                                                weight above cap
                                                {cap.scope === 'combat'
                                                    ? ` · assumes +${cap.combatBonus} in combat`
                                                    : ''}
                                            </p>
                                        )
                                    )}
                                    <p class="muted">
                                        {r.exact
                                            ? 'Exhaustive search'
                                            : 'Approximate search'}{' '}
                                        · {r.examined.toLocaleString()} complete
                                        builds checked ·{' '}
                                        {r.combinations.toLocaleString()}{' '}
                                        combinations before set pruning
                                    </p>
                                    {r.builds.length > 0 && (
                                        <p>
                                            Imported score:{' '}
                                            {fmt(baseline.score)}
                                            {baseline.valid
                                                ? ''
                                                : ' (current build does not meet constraints)'}
                                        </p>
                                    )}
                                    {(mode === 'single'
                                        ? r.builds
                                        : r.builds.slice(0, 1)
                                    ).map((build, index) => (
                                        <details
                                            // oxlint-disable-next-line react/no-array-index-key -- a build is known by its rank
                                            key={index}
                                            class="proposed-build"
                                            open={index === 0}
                                        >
                                            <summary>
                                                {mode === 'single'
                                                    ? `Result ${index + 1}`
                                                    : mode === 'priority'
                                                      ? 'Priority choice'
                                                      : 'Allocated build'}{' '}
                                                · {fmt(build.score)} pts ·{' '}
                                                {build.changes} changed slots
                                            </summary>
                                            {!result.complete && (
                                                <p class="optimizer-warning">
                                                    Tentative choice only; a
                                                    later Agent could not be
                                                    allocated.
                                                </p>
                                            )}
                                            <div class="proposal-slots">
                                                {build.keys.map((key, slot) => {
                                                    const e = pool.find(
                                                        e => e.key === key
                                                    );
                                                    if (!e) {
                                                        return (
                                                            // oxlint-disable-next-line react/no-array-index-key -- a key's index is its slot
                                                            <p key={slot}>
                                                                <b>
                                                                    Slot{' '}
                                                                    {slot + 1}
                                                                </b>
                                                                <span>
                                                                    No longer in
                                                                    your
                                                                    inventory
                                                                </span>
                                                            </p>
                                                        );
                                                    }
                                                    return (
                                                        // oxlint-disable-next-line react/no-array-index-key -- a key's index is its slot
                                                        <p key={slot}>
                                                            <b>
                                                                Slot {slot + 1}
                                                            </b>
                                                            <DiscSummary
                                                                disc={e.disc}
                                                            />
                                                            <span>
                                                                {e.wearer
                                                                    ? `from ${e.wearer.name}`
                                                                    : 'unequipped'}
                                                            </span>
                                                        </p>
                                                    );
                                                })}
                                            </div>
                                            <div class="optimizer-table-wrap">
                                                <table class="optimizer-table">
                                                    <thead>
                                                        <tr>
                                                            <th>Stat</th>
                                                            <th>Imported</th>
                                                            <th>Proposed</th>
                                                            <th>Change</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody>
                                                        {evaluate(
                                                            target,
                                                            loadout(
                                                                target,
                                                                presentKeys(
                                                                    build.keys,
                                                                    snapshot
                                                                ),
                                                                snapshot
                                                            ),
                                                            profile
                                                        )
                                                            .projection.rows.filter(
                                                                row =>
                                                                    row.current !==
                                                                        null &&
                                                                    row.delta !==
                                                                        0
                                                            )
                                                            .map(row => (
                                                                <tr
                                                                    key={row.id}
                                                                >
                                                                    <th>
                                                                        {
                                                                            row.name
                                                                        }
                                                                    </th>
                                                                    <td>
                                                                        {fmt(
                                                                            row.current
                                                                        )}
                                                                        {row.percent
                                                                            ? '%'
                                                                            : ''}
                                                                    </td>
                                                                    <td>
                                                                        {fmt(
                                                                            row.projected
                                                                        )}
                                                                        {row.projected !==
                                                                            null &&
                                                                        row.percent
                                                                            ? '%'
                                                                            : ''}
                                                                    </td>
                                                                    <td>
                                                                        {row.delta !==
                                                                            null &&
                                                                        row.delta >
                                                                            0
                                                                            ? '+'
                                                                            : ''}
                                                                        {fmt(
                                                                            row.delta
                                                                        )}
                                                                        {row.delta !==
                                                                            null &&
                                                                        row.percent
                                                                            ? ' pp'
                                                                            : ''}
                                                                    </td>
                                                                </tr>
                                                            ))}
                                                    </tbody>
                                                </table>
                                            </div>
                                            {mode === 'single' && (
                                                <button
                                                    type="button"
                                                    class="secondary"
                                                    onClick={() =>
                                                        onPreview(build.keys)
                                                    }
                                                >
                                                    Compare this build
                                                </button>
                                            )}
                                        </details>
                                    ))}
                                </div>
                            );
                        })}
                    </details>
                    {result.complete && (
                        <>
                            <h4>Equipment changes</h4>
                            {affected.length > 0 ? (
                                affected.map(a => {
                                    const before = equippedKeys(a, snapshot);
                                    const after = result.assignments[a.id];
                                    return (
                                        <div class="swap-agent" key={a.id}>
                                            <b>
                                                {a.name}
                                                {activeOrder.includes(a.id)
                                                    ? ''
                                                    : ' · gives up discs'}
                                            </b>
                                            {after.map((key, slot) =>
                                                before[slot] === key ? null : (
                                                    <SlotChange
                                                        // oxlint-disable-next-line react/no-array-index-key -- a key's index is its slot
                                                        key={slot}
                                                        slot={slot + 1}
                                                        from={pool.find(
                                                            e =>
                                                                e.key ===
                                                                before[slot]
                                                        )}
                                                        to={pool.find(
                                                            e => e.key === key
                                                        )}
                                                    />
                                                )
                                            )}
                                        </div>
                                    );
                                })
                            ) : (
                                <p>
                                    The best result found keeps all currently
                                    equipped discs.
                                </p>
                            )}
                        </>
                    )}
                </div>
            )}
            <p class="optimizer-note">
                Proposals do not change equipment in ZZZ or replace your
                imported snapshot. Downloads are local files; proposals are not
                yet stored in Drive. Supported effect caps modify stat
                preference scores; conditional combat damage and team rotations
                are not simulated. Strategy, selection and Agent importance are
                kept for this page session and included in downloads; Save
                preferences stores stat profiles and locks only.
            </p>
        </section>
    );
}
