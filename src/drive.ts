export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const API = 'https://www.googleapis.com/drive/v3';
export interface LocalExport {
    payload: string;
    hash: string;
    uid: string;
    importedAt: string;
    summary: {
        agents: number;
        discs: number;
        wEngines: number;
        bangboos: number;
    };
}
export interface DriveFile {
    id: string;
    name: string;
    createdTime: string;
    size?: string;
    appProperties: Record<string, string>;
}
export interface Archive {
    format: 'zzz-drive-archive';
    version: 1;
    uid: string;
    revision: string;
    parents: string[];
    hash: string;
    savedAt: string;
    payload: string;
}
export class DriveAuthError extends Error {}
export class DriveConflictError extends Error {}
export const revision = (file: DriveFile): string =>
    file.appProperties.revision;
export function heads(files: DriveFile[]): DriveFile[] {
    const superseded = new Set(
        files.flatMap(f =>
            Object.entries(f.appProperties)
                .filter(([k]) => /^parent\d+$/.test(k))
                .map(([, v]) => v)
        )
    );
    return files.filter(f => !superseded.has(revision(f)));
}
export const headIds = (files: DriveFile[]): string[] =>
    heads(files).map(revision).sort();
export const sameHeads = (a: string[], b: string[]): boolean =>
    JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
export async function sha256(value: string): Promise<string> {
    const bytes = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(value)
    );
    return [...new Uint8Array(bytes)]
        .map(x => x.toString(16).padStart(2, '0'))
        .join('');
}
export async function validateArchive(
    value: unknown,
    file: DriveFile,
    uid: string
): Promise<Archive> {
    const a = value as Archive;
    if (
        a?.format !== 'zzz-drive-archive' ||
        a.version !== 1 ||
        a.uid !== uid ||
        a.revision !== revision(file) ||
        a.hash !== file.appProperties.hash ||
        typeof a.payload !== 'string' ||
        a.payload.length > 20 * 1024 * 1024 ||
        !Array.isArray(a.parents)
    ) {
        throw new Error(
            'This saved version has an unsupported format or belongs to another ZZZ account.'
        );
    }
    if ((await sha256(a.payload)) !== a.hash) {
        throw new Error(
            'The saved version failed its integrity check. Your local builds were not changed.'
        );
    }
    return a;
}

/** A request's options, with its headers as an object, to spread */
interface CallOptions extends Omit<RequestInit, 'headers'> {
    headers?: Record<string, string>;
}
/** Google's answers, as far as they're read. Their fields are checked where used. */
interface AboutResponse {
    user: { displayName: string; emailAddress: string; permissionId: string };
}
interface ListedFile extends Omit<DriveFile, 'appProperties'> {
    appProperties?: Record<string, string>;
}
interface ListResponse {
    files?: ListedFile[];
    nextPageToken?: string;
}

export class DriveClient {
    private readonly accessToken: () => string;
    private readonly request: typeof fetch;
    constructor(
        accessToken: () => string,
        // Chrome's native fetch requires the Window receiver, even when stored on
        // another object. Node's fetch does not enforce this browser requirement.
        request: typeof fetch = globalThis.fetch.bind(globalThis)
    ) {
        this.accessToken = accessToken;
        this.request = request;
    }
    private async call(
        path: string,
        options: CallOptions = {},
        upload = false
    ): Promise<Response> {
        const token = this.accessToken();
        let response: Response;
        try {
            response = await this.request(
                `${upload ? 'https://www.googleapis.com/upload/drive/v3' : API}${path}`,
                {
                    ...options,
                    cache: 'no-store',
                    credentials: 'omit',
                    headers: {
                        ...options.headers,
                        Authorization: `Bearer ${token}`
                    },
                    signal: AbortSignal.timeout(60000)
                }
            );
        } catch {
            throw new Error(
                'Google Drive could not be reached. Check your connection and check saved versions before retrying a save.'
            );
        }
        if (response.status === 401) {
            throw new DriveAuthError(
                'Your Google session expired. Reconnect to Google Drive.'
            );
        }
        if (!response.ok) {
            if (response.status === 403) {
                throw new Error(
                    'Google Drive denied access. Check that the Drive API is enabled and app-data access was granted.'
                );
            }
            if (response.status === 429) {
                throw new Error(
                    'Google Drive is busy. Wait a moment and try again.'
                );
            }
            if (response.status === 404) {
                throw new Error(
                    'This saved version is no longer available. Check Drive again.'
                );
            }
            throw new Error(
                'Google Drive could not complete the request. Check saved versions before retrying a save.'
            );
        }
        return response;
    }
    async account(): Promise<{
        displayName: string;
        emailAddress: string;
        permissionId: string;
    }> {
        const response = await this.call(
            '/about?fields=user(displayName,emailAddress,permissionId)'
        );
        const about = (await response.json()) as AboutResponse;
        return about.user;
    }
    async list(uid: string): Promise<DriveFile[]> {
        if (!/^\d+$/.test(uid)) {
            throw new Error('Invalid ZZZ UID.');
        }
        const files: DriveFile[] = [];
        let pageToken = '';
        const pages = new Set<string>();
        do {
            const query = new URLSearchParams({
                spaces: 'appDataFolder',
                pageSize: '1000',
                q: `trashed = false and appProperties has { key='app' and value='zzz-drive' } and appProperties has { key='uid' and value='${uid}' }`,
                fields: 'nextPageToken,files(id,name,createdTime,size,appProperties)',
                orderBy: 'createdTime desc',
                ...(pageToken ? { pageToken } : {})
            });
            const response = await this.call(`/files?${query}`);
            const data = (await response.json()) as ListResponse;
            for (const f of data.files ?? []) {
                if (
                    f.appProperties?.format !== '1' ||
                    !f.appProperties?.revision ||
                    !f.appProperties?.hash
                ) {
                    throw new Error(
                        'Drive contains a saved version this app cannot read. Update the app before saving.'
                    );
                }
                files.push(f as DriveFile);
            }
            pageToken = data.nextPageToken ?? '';
            if (pageToken && pages.has(pageToken)) {
                throw new Error(
                    'Google Drive returned an incomplete version list. Try checking again.'
                );
            }
            pages.add(pageToken);
        } while (pageToken);
        if (files.length > 0 && heads(files).length === 0) {
            throw new Error(
                'The saved version history is invalid. No files were changed.'
            );
        }
        return files;
    }
    async download(file: DriveFile, uid: string): Promise<Archive> {
        if (Number(file.size) > 20 * 1024 * 1024) {
            throw new Error('This saved version is too large.');
        }
        const response = await this.call(
            `/files/${encodeURIComponent(file.id)}?alt=media`
        );
        const data: unknown = await response.json();
        return validateArchive(data, file, uid);
    }
    async save(
        local: LocalExport,
        expectedHeads: string[]
    ): Promise<DriveFile> {
        const current = await this.list(local.uid);
        const parents = headIds(current);
        if (!sameHeads(parents, expectedHeads)) {
            throw new DriveConflictError(
                'Another save appeared in Google Drive. Check the saved versions before saving your local builds.'
            );
        }
        const active = heads(current);
        if (
            active.length === 1 &&
            active[0].appProperties.hash === local.hash
        ) {
            return active[0];
        }
        if (parents.length > 20) {
            throw new Error(
                'There are too many simultaneous versions to reconcile in this app version. Existing saves are preserved.'
            );
        }
        if ((await sha256(local.payload)) !== local.hash) {
            throw new Error(
                'The local export failed its integrity check. Refresh the local snapshot and retry.'
            );
        }
        const id = crypto.randomUUID();
        const archive: Archive = {
            format: 'zzz-drive-archive',
            version: 1,
            uid: local.uid,
            revision: id,
            parents,
            hash: local.hash,
            savedAt: new Date().toISOString(),
            payload: local.payload
        };
        const metadata = {
            name: `zzz-${local.uid}-${id}.json`,
            mimeType: 'application/json',
            parents: ['appDataFolder'],
            appProperties: {
                app: 'zzz-drive',
                format: '1',
                uid: local.uid,
                revision: id,
                hash: local.hash,
                importedAt: local.importedAt,
                agents: String(local.summary.agents),
                discs: String(local.summary.discs),
                ...Object.fromEntries(parents.map((p, i) => [`parent${i}`, p]))
            }
        };
        const boundary = `zzz_${crypto.randomUUID()}`;
        const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(archive)}\r\n--${boundary}--`;
        // Append an immutable version. Even two simultaneous saves cannot overwrite
        // one another; a subsequent list surfaces both heads for explicit resolution.
        const response = await this.call(
            '/files?uploadType=multipart&fields=id,name,createdTime,size,appProperties',
            {
                method: 'POST',
                headers: {
                    'Content-Type': `multipart/related; boundary=${boundary}`
                },
                body
            },
            true
        );
        const file = (await response.json()) as DriveFile;
        if (!file.id) {
            throw new Error(
                'The save could not be confirmed. Check Drive before retrying.'
            );
        }
        return file;
    }
}
