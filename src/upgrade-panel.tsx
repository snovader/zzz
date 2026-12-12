import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { statName } from './data.ts';
import type { OptimizerSettings } from './optimizer.ts';
import type { Snapshot } from './types.ts';
import type { UpgradeResult } from './upgrade-potential.ts';

const fmt = (n: number): string =>
    n > 0 && n < 0.05
        ? '<0.1'
        : n.toLocaleString(undefined, { maximumFractionDigits: 1 });
/** What `upgrade.worker.ts` posts */
type WorkerMessage =
    | { type: 'progress'; message: string }
    | { type: 'result'; result: UpgradeResult }
    | { type: 'error'; message: string };

const percent = (n: number | null): string =>
    n === null ? 'Unavailable' : `${fmt(n * 100)}%`;

export function UpgradePanel({
    snapshot,
    settings,
    selected,
    importing
}: {
    snapshot: Snapshot;
    settings: OptimizerSettings;
    selected: number[];
    importing: boolean;
}): JSX.Element {
    const [allowDonors, setAllowDonors] = useState(false);
    const [result, setResult] = useState<UpgradeResult | null>(null);
    const [running, setRunning] = useState(false);
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');
    const [limit, setLimit] = useState(20);
    const worker = useRef<Worker | null>(null);
    const selection = selected.join(',');
    // Changed inputs invalidate even a completed analysis. Terminating the worker
    // also prevents a stale result from arriving after cancellation or a rescan.
    useEffect(() => {
        worker.current?.terminate();
        worker.current = null;
        setRunning(false);
        setResult(null);
        setMessage('');
        setError('');
        setLimit(20);
        return () => {
            worker.current?.terminate();
            worker.current = null;
        };
    }, [snapshot, settings, selection, allowDonors, importing]);

    const analyze = (): void => {
        worker.current?.terminate();
        setResult(null);
        setError('');
        setRunning(true);
        setLimit(20);
        setMessage('Finding reference builds…');
        try {
            const active = new Worker(
                new URL('./upgrade.worker.ts', import.meta.url),
                { type: 'module' }
            );
            worker.current = active;
            active.addEventListener(
                'message',
                (event: MessageEvent<WorkerMessage>) => {
                    if (worker.current !== active) {
                        return;
                    }
                    if (event.data.type === 'progress') {
                        setMessage(event.data.message);
                    } else {
                        if (event.data.type === 'result') {
                            setResult(event.data.result);
                            setMessage('Analysis complete.');
                        } else {
                            setError(event.data.message);
                            setMessage('');
                        }
                        setRunning(false);
                        active.terminate();
                        worker.current = null;
                    }
                }
            );
            active.addEventListener('error', () => {
                if (worker.current !== active) {
                    return;
                }
                setError(
                    'Upgrade analysis could not finish. Try again with fewer agents.'
                );
                setRunning(false);
                setMessage('');
                active.terminate();
                worker.current = null;
            });
            active.postMessage({ snapshot, settings, selected, allowDonors });
        } catch {
            setRunning(false);
            setMessage('');
            setError('Could not start upgrade analysis.');
        }
    };
    const groups = [...new Set(result?.suggestions.map(s => s.key))].map(key =>
        result!.suggestions.filter(s => s.key === key)
    );
    return (
        <section
            class="optimizer-card upgrade-panel"
            aria-label="Upgrade suggestions"
        >
            <span class="eyebrow">PLAN YOUR NEXT UPGRADES</span>
            <h3>Upgrade suggestions</h3>
            <p>
                Find unfinished discs worth testing for your selected agents.
                Start with a small upgrade, inspect the result in ZZZ, then
                rescan to reassess.
            </p>
            <div class="upgrade-actions">
                <label class="check-line">
                    <input
                        type="checkbox"
                        checked={allowDonors}
                        disabled={running}
                        onChange={e => setAllowDonors(e.currentTarget.checked)}
                    />{' '}
                    Include discs equipped by unselected agents
                </label>
                <button
                    type="button"
                    class="primary"
                    disabled={running || importing || selected.length === 0}
                    onClick={analyze}
                >
                    Analyze upgrade potential
                </button>
                {running && (
                    <button
                        type="button"
                        class="secondary"
                        onClick={() => {
                            worker.current?.terminate();
                            worker.current = null;
                            setRunning(false);
                            setMessage('Analysis cancelled.');
                        }}
                    >
                        Cancel analysis
                    </button>
                )}
            </div>
            <p class="muted">
                Uses current preferences and optimizer protections. Unequipped
                discs are included. Estimated outcomes stay in this view.
            </p>
            <details class="upgrade-method">
                <summary>How estimates and checkpoints work</summary>
                <p>
                    Each remaining milestone at +3, +6, +9, +12 and +15 adds a
                    substat or improves one. Main-stat growth is guaranteed.
                    S-rank only; all legal outcomes are enumerated.
                </p>
                <p>
                    Odds assume equal chances for each legal fourth stat and
                    each of four upgrade targets, with independent rolls. These
                    probabilities are assumptions, not verified game rates. The
                    middle 80% range describes outcomes under this model; best
                    case can be rare. Special tuning items are not modeled.
                </p>
                <p>
                    Build improvement means beating the best current build found
                    for that agent, replacing this slot while keeping the other
                    five fixed. The reference search is bounded and may be
                    approximate. Caps, main-stat requirements and set
                    constraints apply. Unsupported comparisons show roll quality
                    only. Multi-disc changes and shared allocation are not
                    simulated here.
                </p>
                <p>
                    Ranking uses chance of improvement, then expected roll
                    quality. Below 10% is labeled a long shot; this cutoff is an
                    app heuristic. Quality is the existing weighted substat
                    score, not damage. Each physical disc appears once with
                    alternative recipients; those recipients cannot all use the
                    same disc. A checkpoint is a suggestion to reassess, not a
                    guarantee. Material costs are not modeled.
                </p>
                <p>
                    After upgrading in ZZZ, use Import from Android to capture
                    the changed disc, choose Update existing for its physical
                    identity, and accept the result. Unobserved rolls are never
                    saved as inventory.
                </p>
            </details>
            {message && <p role="status">{message}</p>}
            {error && (
                <p role="alert" class="notice error">
                    {error}
                </p>
            )}
            {result && (
                <>
                    <p>
                        {groups.length} candidate discs for {selected.length}{' '}
                        selected agent{selected.length === 1 ? '' : 's'}.
                        {result.skipped > 0 &&
                            ` ${result.skipped} discs skipped because their rank or stat data is unsupported.`}
                    </p>
                    {result.timedOut && (
                        <p class="notice">
                            30-second limit reached. This is a partial analysis;
                            some discs or agents were not evaluated. Try fewer
                            agents.
                        </p>
                    )}
                    {result.notes.map(note => (
                        <p key={note} class="muted">
                            {note}
                        </p>
                    ))}
                    {groups.length === 0 && (
                        <p class="empty-state">
                            No eligible unfinished discs found for this
                            selection. Check main-stat requirements, sets and
                            protections, or select another agent.
                        </p>
                    )}
                    <div class="upgrade-grid">
                        {groups.slice(0, limit).map(([item, ...others]) => (
                            <article key={item.key} class="upgrade-card">
                                <div class="optimizer-section-heading">
                                    <h4>
                                        {item.disc.set_effect.name} · Slot{' '}
                                        {item.disc.position}
                                    </h4>
                                    <strong>+{item.disc.level}</strong>
                                </div>
                                <p class="upgrade-action">
                                    {item.action}
                                    {![
                                        'Low priority',
                                        'Finish to +15'
                                    ].includes(item.action) &&
                                        ` · next +${item.nextLevel}`}
                                </p>
                                <p>
                                    For <strong>{item.agent}</strong> ·{' '}
                                    {item.wearer
                                        ? `equipped by ${item.wearer}`
                                        : 'unequipped'}
                                </p>
                                <p class="muted">
                                    Disc{' '}
                                    {item.key
                                        .replace('physical:', '')
                                        .slice(0, 8)}
                                </p>
                                <p>
                                    {item.disc.main_properties
                                        .map(s => `${statName(s)} ${s.value}`)
                                        .join(' / ')}
                                </p>
                                <ul class="upgrade-stats">
                                    {item.disc.properties.map(s => (
                                        <li key={s.type}>
                                            {statName(s)}{' '}
                                            <strong>{s.value}</strong>
                                        </li>
                                    ))}
                                </ul>
                                {item.disc.properties.length === 3 && (
                                    <p class="muted">
                                        Fourth substat revealed at +3
                                    </p>
                                )}
                                <dl class="upgrade-metrics">
                                    <div>
                                        <dt>
                                            Estimated chance to improve build
                                        </dt>
                                        <dd>{percent(item.chance)}</dd>
                                    </div>
                                    <div>
                                        <dt>Expected +15 roll quality</dt>
                                        <dd>{fmt(item.quality.mean)} / 100</dd>
                                    </div>
                                    <div>
                                        <dt>Middle 80% of finishes</dt>
                                        <dd>
                                            {fmt(item.quality.low)}–
                                            {fmt(item.quality.high)}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt>Best possible roll quality</dt>
                                        <dd>{fmt(item.quality.max)} / 100</dd>
                                    </div>
                                </dl>
                                <p>{item.reason}</p>
                                {item.chance !== null && (
                                    <p class="muted">
                                        {item.baselineExact
                                            ? 'Exhaustive'
                                            : 'Approximate'}{' '}
                                        current reference · other five slots
                                        fixed. Expected gain if you keep only
                                        improvements: {fmt(item.expectedGain!)}{' '}
                                        score points.
                                    </p>
                                )}
                                {item.reveal.length > 0 && (
                                    <details>
                                        <summary>
                                            Which fourth stats would help?
                                        </summary>
                                        <ul>
                                            {item.reveal.map(branch => (
                                                <li key={branch.stat}>
                                                    {branch.stat}:{' '}
                                                    {percent(branch.chance)}{' '}
                                                    reveal chance
                                                    {branch.improvement !==
                                                        null &&
                                                        `; then ${percent(branch.improvement)} chance to beat the reference at +15`}
                                                    {`; expected final quality ${fmt(branch.quality)} / 100`}
                                                    .
                                                </li>
                                            ))}
                                        </ul>
                                    </details>
                                )}
                                {others.length > 0 && (
                                    <details>
                                        <summary>
                                            Other potential recipients (
                                            {others.length})
                                        </summary>
                                        <ul>
                                            {others.map(other => (
                                                <li key={other.agentId}>
                                                    {other.agent}:{' '}
                                                    {percent(other.chance)}{' '}
                                                    improvement chance ·
                                                    expected quality{' '}
                                                    {fmt(other.quality.mean)} /
                                                    100 · {other.action}.
                                                </li>
                                            ))}
                                        </ul>
                                    </details>
                                )}
                            </article>
                        ))}
                    </div>
                    {groups.length > limit && (
                        <button
                            type="button"
                            class="secondary"
                            onClick={() => setLimit(limit + 20)}
                        >
                            Show 20 more
                        </button>
                    )}
                </>
            )}
        </section>
    );
}
