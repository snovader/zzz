import assert from 'node:assert/strict';
import test from 'node:test';
import { DRIVE_SCOPE } from '../src/drive.ts';
import { authorizeGoogle } from '../src/google.ts';

function installGoogle(t) {
    const original = globalThis.window;
    let callbacks,
        opened = false;
    globalThis.window = {
        google: {
            accounts: {
                oauth2: {
                    initTokenClient(config) {
                        callbacks = config;
                        return {
                            requestAccessToken() {
                                opened = true;
                            }
                        };
                    }
                }
            }
        }
    };
    t.after(() => {
        if (original === undefined) {
            delete globalThis.window;
        } else {
            globalThis.window = original;
        }
    });
    return {
        get callbacks() {
            return callbacks;
        },
        get opened() {
            return opened;
        }
    };
}

test('missing Google callback times out, ignores a late token, and permits a fresh attempt', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const google = installGoogle(t);
    const pending = authorizeGoogle('test-client');
    assert.equal(
        google.opened,
        true,
        'popup must open synchronously in the click handler'
    );
    const rejected = assert.rejects(
        pending,
        /Google did not return an authorization response/
    );
    const oldCallback = google.callbacks.callback;
    t.mock.timers.tick(120000);
    await rejected;
    oldCallback({
        access_token: 'late-test-token',
        expires_in: 3600,
        scope: DRIVE_SCOPE
    });
    const next = authorizeGoogle('test-client');
    google.callbacks.callback({
        access_token: 'fresh-test-token',
        expires_in: 3600,
        scope: DRIVE_SCOPE
    });
    assert.equal((await next)(), 'fresh-test-token');
    t.mock.timers.tick(120000);
});

test('Google popup closure rejects immediately with an actionable error', async t => {
    const google = installGoogle(t);
    const pending = authorizeGoogle('test-client');
    google.callbacks.error_callback({ type: 'popup_closed' });
    await assert.rejects(pending, /Google sign-in was closed/);
});
