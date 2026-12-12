import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
    canCapture,
    canDiscard,
    canInclude,
    dismissSession,
    phoneBlocker,
    replacesInventory,
    sessionToRecover,
    SAVED_SESSION_KEY
} from './android-session.ts';
import { api } from './local-api.ts';
import type {
    AndroidScanItem,
    AndroidScanSession,
    AndroidStatus,
    ImportState,
    Snapshot
} from './types.ts';

function resultTitle(item: AndroidScanItem): string {
    if (!item.disc) {
        return 'Uncertain capture';
    }
    return `${item.disc.set_effect.name} · Slot ${item.disc.position} · +${item.disc.level}`;
}

export function AndroidImportPanel({
    snapshot,
    importing,
    onAccept
}: {
    snapshot: Snapshot | null;
    importing: boolean;
    onAccept: () => Promise<void>;
}): JSX.Element {
    const [open, setOpen] = useState(false);
    const [status, setStatus] = useState<AndroidStatus | null>(null);
    const [session, setSession] = useState<AndroidScanSession | null>(null);
    const [device, setDevice] = useState('');
    const [scope, setScope] = useState<'all' | 'filtered'>('all');
    const [filters, setFilters] = useState('');
    const [mode, setMode] = useState<
        'manual-selection' | 'automatic-2340x1080'
    >('automatic-2340x1080');
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');
    const locked = useRef(false);

    async function token(): Promise<string> {
        return (await api<ImportState>('/api/import')).token;
    }
    async function post<T>(path: string, body: object): Promise<T> {
        return api<T>(path, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Import-Token': await token()
            },
            body: JSON.stringify(body)
        });
    }
    async function refreshStatus(): Promise<void> {
        try {
            const next = await api<AndroidStatus>('/api/android/status');
            setStatus(next);
            const recoverable = sessionToRecover(
                next.recoverableSessionId,
                localStorage
            );
            if (!session && recoverable) {
                const recovered = await api<AndroidScanSession>(
                    `/api/android/sessions/${recoverable}`
                );
                localStorage.setItem(SAVED_SESSION_KEY, recovered.id);
                setSession(recovered);
            }
            const usable = next.devices.filter(item => item.state === 'device');
            setDevice(current =>
                usable.some(item => item.serial === current)
                    ? current
                    : usable.length === 1
                      ? usable[0].serial
                      : ''
            );
        } catch (caught) {
            setError((caught as Error).message);
        }
    }
    useEffect(() => {
        if (!open) {
            return;
        }
        void refreshStatus();
        const saved = sessionToRecover(
            localStorage.getItem(SAVED_SESSION_KEY),
            localStorage
        );
        if (saved && !session) {
            api<AndroidScanSession>(`/api/android/sessions/${saved}`)
                .then(setSession)
                .catch(() => localStorage.removeItem(SAVED_SESSION_KEY));
        }
        const timer = setInterval(() => void refreshStatus(), 3000);
        return () => clearInterval(timer);
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- refreshStatus is redefined on each render, and reads only `session`, which is listed: listing it would restart the polling on every render
    }, [open, session]);
    useEffect(() => {
        if (session?.status !== 'running') {
            return;
        }
        const timer = setInterval(() => {
            void api<AndroidScanSession>(`/api/android/sessions/${session.id}`)
                .then(setSession)
                .catch(caught => setError((caught as Error).message));
        }, 1000);
        return () => clearInterval(timer);
    }, [session]);

    async function task(
        label: string,
        work: () => Promise<void>
    ): Promise<void> {
        if (locked.current) {
            return;
        }
        locked.current = true;
        setBusy(label);
        setError('');
        try {
            await work();
        } catch (caught) {
            setError((caught as Error).message);
        } finally {
            locked.current = false;
            setBusy('');
        }
    }
    function start(): void {
        void task('Starting local Android scan…', async () => {
            const next = await post<AndroidScanSession>(
                '/api/android/sessions',
                { serial: device, scope, filters, mode }
            );
            localStorage.setItem(SAVED_SESSION_KEY, next.id);
            setSession(next);
        });
    }
    function capture(): void {
        if (!session) {
            return;
        }
        void task(
            'Waiting for a stable detail panel and reading it locally…',
            async () => {
                setSession(
                    await post<AndroidScanSession>(
                        `/api/android/sessions/${session.id}/capture`,
                        {}
                    )
                );
            }
        );
    }
    function review(item: AndroidScanItem, decision: string): void {
        if (!session) {
            return;
        }
        void task('Saving review choice…', async () => {
            setSession(
                await post<AndroidScanSession>(
                    `/api/android/sessions/${session.id}/review`,
                    { captureId: item.id, decision }
                )
            );
        });
    }
    function cancel(): void {
        if (!session) {
            return;
        }
        void task('Cancelling scan…', async () => {
            const next = await post<AndroidScanSession>(
                `/api/android/sessions/${session.id}/cancel`,
                {}
            );
            setSession(next);
            localStorage.removeItem(SAVED_SESSION_KEY);
        });
    }
    function setAside(): void {
        if (!session) {
            return;
        }
        dismissSession(localStorage, session.id);
        localStorage.removeItem(SAVED_SESSION_KEY);
        setSession(null);
    }
    function discard(): void {
        if (!session) {
            return;
        }
        void task('Discarding scan…', async () => {
            await post<AndroidScanSession>(
                `/api/android/sessions/${session.id}/cancel`,
                {}
            );
            setAside();
        });
    }
    function accept(): void {
        if (!session) {
            return;
        }
        void task(
            `Validating and accepting this ${replacesInventory(session) ? 'complete' : 'partial'} scan…`,
            async () => {
                // The server compares each capture with the builds it was
                // matched against, so no client-side hash is sent.
                let next: AndroidScanSession;
                try {
                    next = await post<AndroidScanSession>(
                        `/api/android/sessions/${session.id}/accept`,
                        {}
                    );
                } catch (caught) {
                    // A rejected accept may have re-matched stale captures;
                    // show the choices that now need review.
                    const current = await api<AndroidScanSession>(
                        `/api/android/sessions/${session.id}`
                    ).catch(() => null);
                    if (current) {
                        setSession(current);
                    }
                    throw caught;
                }
                setSession(next);
                localStorage.removeItem(SAVED_SESSION_KEY);
                await onAccept();
            }
        );
    }
    const usable =
        status?.devices.filter(item => item.state === 'device') ?? [];
    const blocker = phoneBlocker(status);
    const capturing = session?.status === 'capturing';
    const running = session?.status === 'running';
    const reviewable =
        session?.status === 'capturing' ||
        session?.status === 'reviewing' ||
        session?.status === 'failed';
    const unresolved =
        session?.items.some(
            item => item.included && item.reconciliation.reviewRequired
        ) ?? false;
    const invalid =
        session?.items.some(item => item.included && item.issues.length > 0) ??
        false;
    const included = session?.items.filter(item => item.included).length ?? 0;
    const physicalLevels = new Map(
        snapshot?.discInventory?.items.map(item => [
            item.physicalId,
            item.disc.level
        ]) ?? []
    );
    const priorReviewCount =
        snapshot?.discInventory?.items.filter(item => item.needsReview)
            .length ?? 0;
    const label = session
        ? `Android · ${running ? `${session.progress ?? session.items.length}/${session.expectedCount ?? '?'} scanning` : session.status === 'capturing' ? `${session.items.length} captured` : session.status}`
        : usable.length > 0
          ? `Android · ${usable.length} device${usable.length === 1 ? '' : 's'} ready`
          : 'Import from Android';

    return (
        <section class="android-import" aria-label="Android Drive Disc import">
            <button
                type="button"
                class="drive-toggle"
                onClick={() => setOpen(!open)}
                aria-expanded={open}
            >
                <span aria-hidden="true" class="android-mark">
                    ADB
                </span>
                <span>{label}</span>
                <b>{open ? '−' : 'Open'}</b>
            </button>
            {open && (
                <div class="drive-body android-body">
                    <div class="drive-heading">
                        <div>
                            <h2>Import Drive Discs from Android</h2>
                            <p>
                                Screenshots and OCR stay on this Mac. The
                                guarded scanner only selects inventory cards. It
                                never equips, upgrades, locks, dismantles, or
                                opens item actions.
                            </p>
                        </div>
                        <button
                            type="button"
                            class="text-button"
                            disabled={!!busy}
                            onClick={() => void refreshStatus()}
                        >
                            Check device
                        </button>
                    </div>
                    {priorReviewCount > 0 && (
                        <p class="drive-warning">
                            {priorReviewCount} previously scanned disc
                            {priorReviewCount === 1 ? '' : 's'} changed or moved
                            after the latest HoYoLAB refresh and{' '}
                            {priorReviewCount === 1 ? 'is' : 'are'} withheld
                            from optimization. Recapture and update the existing
                            physical ID to resolve{' '}
                            {priorReviewCount === 1 ? 'it' : 'them'}.
                        </p>
                    )}
                    {blocker === 'checking' ? (
                        <p>Checking ADB and local OCR…</p>
                    ) : blocker === 'adb-missing' ? (
                        <p class="drive-warning">
                            ADB is not installed. Install Android
                            platform-tools, then retry.
                        </p>
                    ) : blocker === 'unauthorized' ? (
                        <p class="drive-warning">
                            Unlock the phone and approve this Mac in the USB
                            debugging prompt.
                        </p>
                    ) : blocker === 'disconnected' ? (
                        <p class="drive-warning">
                            Connect the phone by USB, enable USB debugging, and
                            open ZZZ’s Drive Disc inventory.
                        </p>
                    ) : blocker === 'ocr' ? (
                        <p class="drive-warning">{status?.ocr.message}</p>
                    ) : null}
                    {/* An existing scan stays reviewable without the phone;
                        only starting a new one waits for it. */}
                    {!session && status && !blocker && (
                        <div class="android-setup">
                            <label>
                                Android device
                                <select
                                    value={device}
                                    onChange={event =>
                                        setDevice(event.currentTarget.value)
                                    }
                                >
                                    <option value="">Choose a phone</option>
                                    {usable.map(item => (
                                        <option
                                            key={item.serial}
                                            value={item.serial}
                                        >
                                            {item.model} · {item.serial}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label>
                                Capture mode
                                <select
                                    value={mode}
                                    onChange={event => {
                                        const next = event.currentTarget
                                            .value as
                                            | 'manual-selection'
                                            | 'automatic-2340x1080';
                                        setMode(next);
                                        if (next === 'automatic-2340x1080') {
                                            setScope('all');
                                            setFilters('');
                                        }
                                    }}
                                >
                                    <option value="automatic-2340x1080">
                                        Automatic · calibrated 2340×1080
                                    </option>
                                    <option value="manual-selection">
                                        Manual selection
                                    </option>
                                </select>
                            </label>
                            <label>
                                Scan scope
                                <select
                                    value={scope}
                                    disabled={mode === 'automatic-2340x1080'}
                                    onChange={event =>
                                        setScope(
                                            event.currentTarget.value as
                                                | 'all'
                                                | 'filtered'
                                        )
                                    }
                                >
                                    <option value="all">
                                        All inventory intended
                                    </option>
                                    <option value="filtered">
                                        Current game filter only
                                    </option>
                                </select>
                            </label>
                            <label>
                                Active game filters
                                <input
                                    value={filters}
                                    disabled={mode === 'automatic-2340x1080'}
                                    maxLength={500}
                                    placeholder="For example: S-rank, unlocked, all sets"
                                    onInput={event =>
                                        setFilters(event.currentTarget.value)
                                    }
                                />
                            </label>
                            <p class="muted">
                                OCR: {status.ocr.engine} · {status.ocr.language}
                                . Automatic traversal requires English,
                                2340×1080 landscape, all inventory, and no
                                active game filters.
                            </p>
                            <button
                                type="button"
                                class="primary"
                                disabled={
                                    !device || importing || !!busy || !snapshot
                                }
                                onClick={start}
                            >
                                {mode === 'automatic-2340x1080'
                                    ? 'Scan complete inventory'
                                    : 'Start manual scan'}
                            </button>
                        </div>
                    )}
                    {session && (
                        <>
                            <div class="android-progress">
                                <b>{session.device.model}</b>
                                <span>
                                    {session.items.length} captured · {included}{' '}
                                    ready to accept · coverage{' '}
                                    {session.scope.coverageVerified
                                        ? 'verified complete'
                                        : 'unverified'}
                                </span>
                            </div>
                            <p role="status" class="drive-message">
                                {session.message}
                            </p>
                            {(capturing || running) && (
                                <div class="android-actions">
                                    {capturing && (
                                        <button
                                            type="button"
                                            class="primary"
                                            disabled={
                                                !!busy ||
                                                importing ||
                                                !canCapture(session, status)
                                            }
                                            onClick={capture}
                                        >
                                            Capture selected disc
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        class="text-button"
                                        disabled={!!busy}
                                        onClick={cancel}
                                    >
                                        Cancel scan
                                    </button>
                                </div>
                            )}
                            <div class="android-results">
                                {session.items.map((item, index) => (
                                    <article
                                        key={item.id}
                                        class="android-result"
                                    >
                                        <img
                                            src={item.screenshotUrl}
                                            loading="lazy"
                                            alt={`Local source screenshot for capture ${index + 1}`}
                                        />
                                        <div>
                                            <h3>
                                                {index + 1}. {resultTitle(item)}
                                            </h3>
                                            {item.disc && (
                                                <p>
                                                    {item.disc.main_properties
                                                        .map(
                                                            stat =>
                                                                `${stat.name} ${stat.value}`
                                                        )
                                                        .join(', ')}{' '}
                                                    ·{' '}
                                                    {item.disc.properties
                                                        .map(
                                                            stat =>
                                                                `${stat.name} ${stat.value}${stat.upgrades === undefined ? '' : ` (+${stat.upgrades} observed upgrades; ${stat.rolls} rolls)`}`
                                                        )
                                                        .join(' · ')}
                                                </p>
                                            )}
                                            <p class="muted">
                                                OCR confidence{' '}
                                                {Math.round(
                                                    item.confidence * 100
                                                )}
                                                %
                                            </p>
                                            {item.issues.map(issue => (
                                                <p
                                                    key={issue}
                                                    class="drive-warning"
                                                >
                                                    {issue}
                                                </p>
                                            ))}
                                            {item.warnings.map(warning => (
                                                <p
                                                    key={warning}
                                                    class="android-warning"
                                                >
                                                    {warning}
                                                </p>
                                            ))}
                                            {item.reconciliation
                                                .reviewRequired && (
                                                <div class="android-review">
                                                    <b>
                                                        Choose this physical
                                                        disc’s identity
                                                    </b>
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            review(item, 'new')
                                                        }
                                                    >
                                                        Keep as a separate new
                                                        disc
                                                    </button>
                                                    {item.reconciliation.existingCandidates.map(
                                                        physicalId => (
                                                            <button
                                                                key={physicalId}
                                                                type="button"
                                                                onClick={() =>
                                                                    review(
                                                                        item,
                                                                        `existing:${physicalId}`
                                                                    )
                                                                }
                                                            >
                                                                Update existing{' '}
                                                                {physicalId.slice(
                                                                    0,
                                                                    8
                                                                )}
                                                                {physicalLevels.has(
                                                                    physicalId
                                                                ) &&
                                                                    ` (stored at +${physicalLevels.get(physicalId)})`}
                                                            </button>
                                                        )
                                                    )}
                                                    {item.reconciliation.equippedCandidates.map(
                                                        match => (
                                                            <button
                                                                key={`${match.agentId}:${match.slot}`}
                                                                type="button"
                                                                onClick={() =>
                                                                    review(
                                                                        item,
                                                                        `equipped:${match.agentId}:${match.slot}`
                                                                    )
                                                                }
                                                            >
                                                                Match{' '}
                                                                {
                                                                    match.agentName
                                                                }{' '}
                                                                slot{' '}
                                                                {match.slot}
                                                            </button>
                                                        )
                                                    )}
                                                    {item.reconciliation.existingCandidates.flatMap(
                                                        physicalId =>
                                                            item.reconciliation.equippedCandidates.map(
                                                                match => (
                                                                    <button
                                                                        key={`${physicalId}:${match.agentId}:${match.slot}`}
                                                                        type="button"
                                                                        onClick={() =>
                                                                            review(
                                                                                item,
                                                                                `existing:${physicalId}:equipped:${match.agentId}:${match.slot}`
                                                                            )
                                                                        }
                                                                    >
                                                                        Update{' '}
                                                                        {physicalId.slice(
                                                                            0,
                                                                            8
                                                                        )}{' '}
                                                                        and
                                                                        match{' '}
                                                                        {
                                                                            match.agentName
                                                                        }{' '}
                                                                        slot{' '}
                                                                        {
                                                                            match.slot
                                                                        }
                                                                    </button>
                                                                )
                                                            )
                                                    )}
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            review(
                                                                item,
                                                                'exclude'
                                                            )
                                                        }
                                                    >
                                                        Exclude this capture
                                                    </button>
                                                </div>
                                            )}
                                            {!item.reconciliation
                                                .reviewRequired &&
                                                reviewable &&
                                                (item.included ||
                                                    canInclude(item)) && (
                                                    <button
                                                        type="button"
                                                        class="text-button"
                                                        onClick={() =>
                                                            review(
                                                                item,
                                                                item.included
                                                                    ? 'exclude'
                                                                    : 'new'
                                                            )
                                                        }
                                                    >
                                                        {item.included
                                                            ? 'Exclude capture'
                                                            : 'Include as new disc'}
                                                    </button>
                                                )}
                                        </div>
                                    </article>
                                ))}
                            </div>
                            {reviewable && (
                                <div class="drive-confirm">
                                    <p>
                                        Accepting merges only included results.{' '}
                                        {replacesInventory(session)
                                            ? 'This verified complete scan replaces older physical records not observed now.'
                                            : session.scope.coverageVerified
                                              ? 'Excluded captures make this a partial merge, so it cannot remove existing inventory.'
                                              : 'This partial scan cannot remove existing inventory.'}
                                    </p>
                                    <button
                                        type="button"
                                        class="primary"
                                        disabled={
                                            !!busy ||
                                            !included ||
                                            unresolved ||
                                            invalid
                                        }
                                        onClick={accept}
                                    >
                                        Accept {included} validated disc
                                        {included === 1 ? '' : 's'}
                                    </button>
                                    {canDiscard(session) && (
                                        <button
                                            type="button"
                                            class="text-button"
                                            disabled={!!busy}
                                            onClick={discard}
                                        >
                                            Discard scan
                                        </button>
                                    )}
                                </div>
                            )}
                            {!capturing && !running && (
                                <button
                                    type="button"
                                    class="secondary"
                                    disabled={!!busy}
                                    onClick={setAside}
                                >
                                    Start another scan
                                </button>
                            )}
                        </>
                    )}
                    {busy && <p role="status">{busy}</p>}
                    {error && (
                        <p role="alert" class="drive-warning">
                            {error}
                        </p>
                    )}
                    <p class="drive-footnote">
                        Source PNGs are original resolution, owner-only, and
                        retained under the Git-ignored local data directory.
                        Disconnecting or cancelling never changes the active
                        inventory.
                    </p>
                </div>
            )}
        </section>
    );
}
