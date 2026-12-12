import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
    headIds,
    heads,
    revision,
    sameHeads,
    DriveAuthError,
    DriveClient,
    DriveConflictError,
    type DriveFile,
    type LocalExport
} from './drive.ts';
import { authorizeGoogle, prepareGoogle } from './google.ts';
import { api, ApiError } from './local-api.ts';
import type { ImportState, Snapshot } from './types.ts';

const displayDate = (value: string): string =>
    new Date(value).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short'
    });
export function DrivePanel({
    snapshot,
    importing,
    onRestore
}: {
    snapshot: Snapshot | null;
    importing: boolean;
    onRestore: () => Promise<void>;
}): JSX.Element {
    const [open, setOpen] = useState(false);
    const [config, setConfig] = useState<{
        googleClientId: string;
        uid: string;
    } | null>(null);
    const [ready, setReady] = useState(false);
    const [account, setAccount] = useState('');
    const [files, setFiles] = useState<DriveFile[]>([]);
    const [local, setLocal] = useState<LocalExport | null>(null);
    const [selected, setSelected] = useState('');
    const [busy, setBusy] = useState('');
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');
    const [conflict, setConflict] = useState(false);
    const [confirmLoad, setConfirmLoad] = useState(false);
    const client = useRef<DriveClient | null>(null);
    const base = useRef<string[]>([]);
    const locked = useRef(false);

    async function setup(): Promise<void> {
        try {
            setError('');
            const c = await api<{ googleClientId: string; uid: string }>(
                '/api/config'
            );
            setConfig(c);
            if (c.googleClientId) {
                await prepareGoogle();
                setReady(true);
            }
        } catch (e) {
            setError((e as Error).message);
        }
    }
    useEffect(() => {
        void setup();
    }, []);
    useEffect(() => {
        if (snapshot) {
            api<LocalExport>('/api/storage/export')
                .then(setLocal)
                .catch((e: unknown) => setError((e as Error).message));
        }
    }, [snapshot]);
    function fail(e: unknown): void {
        setError((e as Error).message);
        if (e instanceof DriveAuthError) {
            client.current = null;
            setAccount('');
            setFiles([]);
            base.current = [];
        }
    }
    async function check(
        service = client.current,
        initialize = false
    ): Promise<DriveFile[] | undefined> {
        if (!service || !config) {
            return;
        }
        const fresh = await service.list(config.uid);
        const ids = headIds(fresh);
        if (!initialize && !sameHeads(ids, base.current)) {
            setConflict(true);
        } else {
            setConflict(heads(fresh).length > 1);
        }
        base.current = ids;
        setFiles(fresh);
        setSelected(old =>
            fresh.some(f => f.id === old) ? old : (heads(fresh)[0]?.id ?? '')
        );
        return fresh;
    }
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
        setMessage('');
        setConfirmLoad(false);
        try {
            await work();
        } catch (e) {
            fail(e);
        } finally {
            locked.current = false;
            setBusy('');
        }
    }
    function connect(): void {
        if (!config?.googleClientId || !ready || locked.current) {
            return;
        }
        // Start authorization before any await to keep the popup user-initiated.
        const authorization = authorizeGoogle(config.googleClientId);
        void task('Waiting for Google authorization…', async () => {
            const token = await authorization;
            setBusy('Reading Google Drive account…');
            const service = new DriveClient(token);
            const user = await service.account();
            client.current = service;
            setAccount(user.emailAddress || user.displayName);
            base.current = [];
            setBusy('Checking saved versions…');
            await check(service, true);
            setMessage(
                'Connected. Choose Save builds or load a saved version.'
            );
        });
    }
    async function save(): Promise<void> {
        await task('Saving to Drive…', async () => {
            if (!client.current) {
                return;
            }
            const current = await api<LocalExport>('/api/storage/export');
            setLocal(current);
            try {
                const saved = await client.current.save(current, base.current);
                const fresh = await client.current.list(current.uid);
                // Include the confirmed write even if listing has not caught up yet.
                if (!fresh.some(f => f.id === saved.id)) {
                    fresh.unshift(saved);
                }
                base.current = headIds(fresh);
                setFiles(fresh);
                setSelected(saved.id);
                const branched = heads(fresh).length > 1;
                setConflict(branched);
                setMessage(
                    branched
                        ? 'Saved safely. Another simultaneous save also exists; choose which builds to keep current.'
                        : 'Builds saved to Google Drive. Previous versions are kept.'
                );
            } catch (e) {
                if (e instanceof DriveConflictError) {
                    await check();
                    setConflict(true);
                }
                throw e;
            }
        });
    }
    async function restore(): Promise<void> {
        await task('Loading saved builds…', async () => {
            const file = files.find(f => f.id === selected);
            if (!file || !client.current || !config) {
                return;
            }
            // 404: nothing imported yet. 409: the local file is unreadable or
            // no longer valid. The server accepts a null hash only in those
            // cases, and backs up the unusable file before replacing it.
            const before = await api<LocalExport>('/api/storage/export').catch(
                e => {
                    if (
                        e instanceof ApiError &&
                        (e.status === 404 || e.status === 409)
                    ) {
                        return null;
                    }
                    throw e;
                }
            );
            const archive = await client.current.download(file, config.uid);
            const status = await api<ImportState>('/api/import');
            await api('/api/storage/restore', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Import-Token': status.token
                },
                body: JSON.stringify({
                    payload: archive.payload,
                    expectedHash: before?.hash ?? null
                })
            });
            await onRestore();
            setLocal(await api<LocalExport>('/api/storage/export'));
            setMessage(
                'Saved builds loaded. Your previous local import was backed up. This does not change equipment in the game.'
            );
        });
    }
    const active = heads(files);
    const saved =
        !!local &&
        active.length === 1 &&
        active[0].appProperties.hash === local.hash;
    const label =
        busy ||
        (account
            ? conflict
                ? 'Review Drive changes'
                : saved
                  ? 'Saved to Google Drive'
                  : 'Local changes not saved'
            : 'Google Drive · Not connected');
    const chosen = files.find(f => f.id === selected);
    return (
        <section class="drive-storage" aria-label="Google Drive storage">
            <button
                type="button"
                class="drive-toggle"
                onClick={() => setOpen(!open)}
                aria-expanded={open}
            >
                <svg
                    viewBox="0 0 24 24"
                    width="19"
                    height="19"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.6"
                    aria-hidden="true"
                >
                    <path d="m8 3 8 0 6 11-4 7H6l-4-7Z" />
                    <path d="m8 3 6 11h8M16 3l-6 18M2 14h12" />
                </svg>
                <span>{label}</span>
                <b>{open ? '−' : 'Manage'}</b>
            </button>
            {open && (
                <div class="drive-body">
                    <div class="drive-heading">
                        <div>
                            <h2>Google Drive storage</h2>
                            <p>
                                Keep your builds across devices, with a history
                                of saved versions.
                            </p>
                        </div>
                        {account && (
                            <button
                                type="button"
                                class="text-button"
                                disabled={!!busy}
                                onClick={() => {
                                    client.current = null;
                                    setAccount('');
                                    setFiles([]);
                                    base.current = [];
                                    setConflict(false);
                                    setSelected('');
                                    setConfirmLoad(false);
                                    setMessage(
                                        'Disconnected from this browser session. Saved versions remain in Google Drive.'
                                    );
                                    setError('');
                                }}
                            >
                                Disconnect
                            </button>
                        )}
                    </div>
                    {config ? (
                        config.googleClientId ? (
                            account ? (
                                <>
                                    <div class="drive-account">
                                        <span>CONNECTED ACCOUNT</span>
                                        <b>{account}</b>
                                    </div>
                                    <div class="drive-actions">
                                        <button
                                            type="button"
                                            class="primary"
                                            disabled={
                                                !!busy || importing || !local
                                            }
                                            onClick={() => void save()}
                                        >
                                            {conflict
                                                ? 'Save local builds as current'
                                                : 'Save builds to Drive'}
                                        </button>
                                        <button
                                            type="button"
                                            class="secondary"
                                            disabled={!!busy}
                                            onClick={() =>
                                                void task(
                                                    'Checking Drive…',
                                                    async () => {
                                                        await check();
                                                        setMessage(
                                                            'Saved versions checked.'
                                                        );
                                                    }
                                                )
                                            }
                                        >
                                            Check Drive
                                        </button>
                                        <span class="muted">
                                            {files.length} saved{' '}
                                            {files.length === 1
                                                ? 'version'
                                                : 'versions'}
                                        </span>
                                    </div>
                                    {conflict && (
                                        <div class="drive-warning">
                                            Google Drive has changes to review.
                                            Load the version you want, or save
                                            your local builds as current. Every
                                            existing version will remain
                                            available.
                                        </div>
                                    )}
                                    {files.length === 0 ? (
                                        <p class="muted">
                                            No saved versions for UID{' '}
                                            {config.uid} in this Google account
                                            yet.
                                        </p>
                                    ) : (
                                        <div class="drive-history">
                                            <label for="drive-version">
                                                Saved versions
                                            </label>
                                            <div class="drive-load-row">
                                                <select
                                                    id="drive-version"
                                                    value={selected}
                                                    disabled={!!busy}
                                                    onChange={e => {
                                                        setSelected(
                                                            e.currentTarget
                                                                .value
                                                        );
                                                        setConfirmLoad(false);
                                                    }}
                                                >
                                                    {files.map(f => (
                                                        <option
                                                            key={f.id}
                                                            value={f.id}
                                                        >
                                                            {displayDate(
                                                                f.createdTime
                                                            )}{' '}
                                                            ·{' '}
                                                            {
                                                                f.appProperties
                                                                    .agents
                                                            }{' '}
                                                            Agents /{' '}
                                                            {
                                                                f.appProperties
                                                                    .discs
                                                            }{' '}
                                                            discs
                                                            {active.some(
                                                                a =>
                                                                    revision(
                                                                        a
                                                                    ) ===
                                                                    revision(f)
                                                            )
                                                                ? ' · Current'
                                                                : ''}
                                                        </option>
                                                    ))}
                                                </select>
                                                <button
                                                    type="button"
                                                    class="secondary"
                                                    disabled={
                                                        !!busy ||
                                                        importing ||
                                                        !chosen
                                                    }
                                                    onClick={() =>
                                                        setConfirmLoad(true)
                                                    }
                                                >
                                                    Load version
                                                </button>
                                            </div>
                                            {chosen && (
                                                <p class="muted">
                                                    Builds imported{' '}
                                                    {displayDate(
                                                        chosen.appProperties
                                                            .importedAt
                                                    )}
                                                    .
                                                </p>
                                            )}
                                            {confirmLoad && (
                                                <div class="drive-confirm">
                                                    <p>
                                                        Load the selected
                                                        version into this app?
                                                        Your current local
                                                        builds will be backed up
                                                        first. Equipment in ZZZ
                                                        is unaffected.
                                                    </p>
                                                    <button
                                                        type="button"
                                                        class="primary"
                                                        onClick={() =>
                                                            void restore()
                                                        }
                                                    >
                                                        Back up local builds and
                                                        load
                                                    </button>
                                                    <button
                                                        type="button"
                                                        class="text-button"
                                                        onClick={() =>
                                                            setConfirmLoad(
                                                                false
                                                            )
                                                        }
                                                    >
                                                        Cancel
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </>
                            ) : (
                                <div class="drive-connect">
                                    <p>
                                        Connect the Google account where you
                                        want to keep this app’s data.
                                    </p>
                                    <button
                                        type="button"
                                        class="secondary"
                                        disabled={!ready || !!busy}
                                        onClick={connect}
                                    >
                                        {busy ||
                                            (ready
                                                ? 'Connect Google Drive'
                                                : 'Loading Google sign-in…')}
                                    </button>
                                    {!ready && (
                                        <button
                                            type="button"
                                            class="text-button"
                                            onClick={() => void setup()}
                                        >
                                            Retry sign-in setup
                                        </button>
                                    )}
                                    <p class="muted">
                                        If Google blocks sign-in in this
                                        built-in browser, open this app in
                                        Chrome at the same local address.
                                    </p>
                                </div>
                            )
                        ) : (
                            <div class="drive-setup">
                                <h3>One-time Google setup</h3>
                                <ol>
                                    <li>
                                        Open{' '}
                                        <a
                                            href="https://console.cloud.google.com/apis/library/drive.googleapis.com"
                                            target="_blank"
                                            rel="noreferrer"
                                        >
                                            Google Cloud Console
                                        </a>
                                        , create or select a project, and enable
                                        the <b>Google Drive API</b>.
                                    </li>
                                    <li>
                                        Under <b>Google Auth Platform</b>,
                                        configure Branding and Audience. For a
                                        personal app, choose External / Testing
                                        and add your Google email as a test
                                        user.
                                    </li>
                                    <li>
                                        Under Data Access, add only{' '}
                                        <code>
                                            https://www.googleapis.com/auth/drive.appdata
                                        </code>
                                        .
                                    </li>
                                    <li>
                                        Create an OAuth client of type{' '}
                                        <b>Web application</b>. Add these
                                        Authorized JavaScript origins:
                                        <code class="code-block">
                                            http://127.0.0.1:5173
                                            <br />
                                            http://localhost:5173
                                        </code>
                                        No redirect URI or client secret is
                                        needed for this popup flow.
                                    </li>
                                    <li>
                                        Add the client ID to your local{' '}
                                        <code>.env</code>:
                                        <code class="code-block">
                                            {
                                                "GOOGLE_CLIENT_ID='your-client-id.apps.googleusercontent.com'"
                                            }
                                        </code>
                                        Then select <b>Check setup</b> below.
                                    </li>
                                </ol>
                                <button
                                    type="button"
                                    class="secondary"
                                    onClick={() => void setup()}
                                >
                                    Check setup
                                </button>
                                <a
                                    class="subtle-link"
                                    target="_blank"
                                    rel="noreferrer"
                                    href="https://developers.google.com/identity/oauth2/web/guides/use-token-model"
                                >
                                    Google’s setup documentation ↗
                                </a>
                            </div>
                        )
                    ) : (
                        <p>
                            Checking local configuration…{' '}
                            <button
                                type="button"
                                class="text-button"
                                onClick={() => void setup()}
                            >
                                Retry
                            </button>
                        </p>
                    )}
                    {busy && (
                        <p role="status" class="drive-message">
                            {busy}
                        </p>
                    )}
                    {message && (
                        <p role="status" class="drive-message">
                            {message}
                        </p>
                    )}
                    {error && (
                        <p role="alert" class="drive-warning">
                            {error}
                        </p>
                    )}
                    <p class="drive-footnote">
                        Only build data is saved. HoYoLAB cookies stay on this
                        computer; Google access tokens stay in memory. App
                        storage is hidden from your regular Drive folders. Saves
                        are manual in this version.
                    </p>
                </div>
            )}
        </section>
    );
}
