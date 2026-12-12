import assert from 'node:assert/strict';
import test from 'node:test';
import {
    headIds,
    sha256,
    validateArchive,
    DriveAuthError,
    DriveClient,
    DriveConflictError
} from '../src/drive.ts';

const file = (revision, parents = [], hash = 'hash') => ({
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
const response = data => new Response(JSON.stringify(data), { status: 200 });

test('default fetch retains the browser global receiver', async t => {
    let called = false;
    t.mock.method(globalThis, 'fetch', function () {
        assert.equal(
            this,
            globalThis,
            'native Chrome fetch rejects other receivers'
        );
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
    assert.equal((await client.account()).displayName, 'Example');
    assert.equal(called, true);
});

test('simultaneous saves remain separate heads until explicitly reconciled', () => {
    const history = [file('a'), file('b', ['a']), file('c', ['a'])];
    assert.deepEqual(headIds(history), ['b', 'c']);
    assert.deepEqual(headIds([...history, file('d', ['b', 'c'])]), ['d']);
    assert.equal(history.length, 3);
});

test('a remote change rejects save without issuing a write', async () => {
    let calls = 0;
    const client = new DriveClient(
        () => 'test-token',
        (_url, options) => {
            calls++;
            assert.equal(options.method, undefined);
            return Promise.resolve(response({ files: [file('remote')] }));
        }
    );
    await assert.rejects(client.save({ uid: '123' }, []), DriveConflictError);
    assert.equal(calls, 1);
});

test('save uploads a new app-data revision with all current parents and a verified payload', async () => {
    const payload = JSON.stringify({ example: 'builds' });
    const hash = await sha256(payload);
    let archive, metadata;
    const client = new DriveClient(
        () => 'test-token',
        (url, options) => {
            assert.equal(options.credentials, 'omit');
            assert.equal(options.headers.Authorization, 'Bearer test-token');
            if (!options.method) {
                return Promise.resolve(
                    response({ files: [file('a'), file('b')] })
                );
            }
            assert.equal(options.method, 'POST');
            assert.match(url, /upload\/drive\/v3\/files\?uploadType=multipart/);
            const boundary =
                options.headers['Content-Type'].split('boundary=')[1];
            const parts = options.body.split(`--${boundary}`);
            metadata = JSON.parse(parts[1].split('\r\n\r\n')[1].trim());
            archive = JSON.parse(parts[2].split('\r\n\r\n')[1].trim());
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
            summary: { agents: 1, discs: 6 }
        },
        ['b', 'a']
    );
    assert.deepEqual(metadata.parents, ['appDataFolder']);
    assert.deepEqual(archive.parents, ['a', 'b']);
    assert.equal(
        (await validateArchive(archive, saved, '123')).payload,
        payload
    );
    await assert.rejects(
        validateArchive({ ...archive, payload: 'corrupted' }, saved, '123'),
        /integrity/
    );
    await assert.rejects(
        validateArchive(archive, saved, '999'),
        /another ZZZ account/
    );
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
            assert.equal(new URL(url).searchParams.get('pageToken'), 'next');
            return Promise.resolve(response({ files: [file('a')] }));
        }
    );
    assert.deepEqual(headIds(await client.list('123')), ['b']);
    const broken = new DriveClient(
        () => 'test-token',
        () => Promise.resolve(response({ files: [], nextPageToken: 'same' }))
    );
    await assert.rejects(broken.list('123'), /incomplete version list/);
});

test('expired authorization is actionable and response details are not exposed', async () => {
    const client = new DriveClient(
        () => 'test-token',
        () => Promise.resolve(new Response('private response', { status: 401 }))
    );
    await assert.rejects(
        client.list('123'),
        error =>
            error instanceof DriveAuthError &&
            !error.message.includes('private')
    );
});
