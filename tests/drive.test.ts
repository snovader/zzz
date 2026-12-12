import { afterEach, expect, test, vi } from 'hypotes';
import {
    headIds,
    sha256,
    validateArchive,
    DriveAuthError,
    DriveClient,
    DriveConflictError,
    type Archive,
    type DriveFile,
    type LocalExport
} from '../src/drive.ts';

// What an upload carries: the file's metadata and the archive
interface Upload {
    metadata: { parents: string[]; appProperties: Record<string, string> };
    archive: Archive;
}

const file = (revision: string, parents: string[] = [], hash = 'hash'): DriveFile => ({
    id: revision,
    name: 'snapshot.json',
    createdTime: '2026-01-01T00:00:00Z',
    appProperties: {
        app: 'zzz-drive',
        uid: '123',
        format: '1',
        revision,
        hash,
        ...Object.fromEntries(parents.map((p, i) => [`parent${i}`, p]))
    }
});
const response = (data: unknown): Response => new Response(JSON.stringify(data), { status: 200 });
const address = (input: RequestInfo | URL): URL =>
    new URL(input instanceof Request ? input.url : input);

afterEach(() => {
    vi.restoreAllMocks();
});

test('default fetch retains the browser global receiver', async () => {
    let called = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(function (this: unknown) {
        expect(this, 'native Chrome fetch rejects other receivers').toBe(globalThis);
        called = true;
        return Promise.resolve(
            response({
                user: {
                    displayName: 'Example',
                    emailAddress: 'example@example.com'
                }
            })
        );
    });
    const client = new DriveClient(() => 'test-token');
    expect((await client.account()).displayName).toBe('Example');
    expect(called).toBe(true);
});

test('simultaneous saves remain separate heads until explicitly reconciled', () => {
    const history = [file('a'), file('b', ['a']), file('c', ['a'])];
    expect(headIds(history)).toStrictEqual(['b', 'c']);
    expect(headIds([...history, file('d', ['b', 'c'])])).toStrictEqual(['d']);
    expect(history).toHaveLength(3);
});

test('a remote change rejects save without issuing a write', async () => {
    let calls = 0;
    const client = new DriveClient(
        () => 'test-token',
        (_url, options) => {
            calls++;
            expect(options?.method).toBeUndefined();
            return Promise.resolve(response({ files: [file('remote')] }));
        }
    );
    // A conflict is found before anything but the UID is read
    const local = { uid: '123' } as LocalExport;
    await expect(client.save(local, [])).rejects.toThrow(DriveConflictError);
    expect(calls).toBe(1);
});

test('save uploads a new app-data revision with all current parents and a verified payload', async () => {
    const payload = JSON.stringify({ example: 'builds' });
    const hash = await sha256(payload);
    const uploads: Upload[] = [];
    const client = new DriveClient(
        () => 'test-token',
        (url, options) => {
            const headers = new Headers(options?.headers);
            expect(options?.credentials).toBe('omit');
            expect(headers.get('Authorization')).toBe('Bearer test-token');
            if (!options?.method) {
                return Promise.resolve(response({ files: [file('a'), file('b')] }));
            }
            expect(options.method).toBe('POST');
            expect(url).toMatch(/upload\/drive\/v3\/files\?uploadType=multipart/);
            const boundary = headers.get('Content-Type')?.split('boundary=')[1];
            const { body } = options;
            if (typeof body !== 'string') {
                throw new TypeError('The upload has no text body.');
            }
            const parts = body.split(`--${boundary}`);
            const upload: Upload = {
                metadata: JSON.parse(parts[1].split('\r\n\r\n')[1].trim()),
                archive: JSON.parse(parts[2].split('\r\n\r\n')[1].trim())
            };
            const { archive, metadata } = upload;
            uploads.push(upload);
            return Promise.resolve(
                response({
                    ...file(archive.revision),
                    appProperties: metadata.appProperties
                })
            );
        }
    );
    const saved = await client.save(
        {
            payload,
            hash,
            uid: '123',
            importedAt: '2026-01-01T00:00:00Z',
            summary: { agents: 1, discs: 6, wEngines: 1, bangboos: 0 }
        },
        ['b', 'a']
    );
    const [{ archive, metadata }] = uploads;
    expect(metadata.parents).toStrictEqual(['appDataFolder']);
    expect(archive.parents).toStrictEqual(['a', 'b']);
    expect((await validateArchive(archive, saved, '123')).payload).toBe(payload);
    await expect(
        validateArchive({ ...archive, payload: 'corrupted' }, saved, '123')
    ).rejects.toThrow(/integrity/);
    await expect(validateArchive(archive, saved, '999')).rejects.toThrow(/another ZZZ account/);
});

test('version listing follows pagination and detects repeated page tokens', async () => {
    let calls = 0;
    const client = new DriveClient(
        () => 'test-token',
        url => {
            calls++;
            if (calls === 1) {
                return Promise.resolve(
                    response({
                        files: [file('b', ['a'])],
                        nextPageToken: 'next'
                    })
                );
            }
            expect(address(url).searchParams.get('pageToken')).toBe('next');
            return Promise.resolve(response({ files: [file('a')] }));
        }
    );
    expect(headIds(await client.list('123'))).toStrictEqual(['b']);
    const broken = new DriveClient(
        () => 'test-token',
        () => Promise.resolve(response({ files: [], nextPageToken: 'same' }))
    );
    await expect(broken.list('123')).rejects.toThrow(/incomplete version list/);
});

test('expired authorization is actionable and response details are not exposed', async () => {
    const client = new DriveClient(
        () => 'test-token',
        () => Promise.resolve(new Response('private response', { status: 401 }))
    );
    const listing = client.list('123');
    await expect(listing).rejects.toThrow(DriveAuthError);
    await expect(listing).rejects.not.toThrow(/private/);
});
