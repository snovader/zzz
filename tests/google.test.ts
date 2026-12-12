import { afterEach, expect, test, vi } from 'hypotes';
import { DRIVE_SCOPE } from '../src/drive.ts';
import { authorizeGoogle } from '../src/google.ts';

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

// What authorizeGoogle hands to Google's token client, as the tests call it
interface TokenClientConfig {
    callback: (response: { access_token: string; expires_in: number; scope: string }) => void;
    error_callback: (error: { type: string }) => void;
}

function installGoogle(): { callbacks: TokenClientConfig; opened: boolean } {
    let callbacks: TokenClientConfig | undefined,
        opened = false;
    vi.stubGlobal('window', {
        google: {
            accounts: {
                oauth2: {
                    initTokenClient(config: TokenClientConfig) {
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
    });
    return {
        get callbacks() {
            if (callbacks == null) {
                throw new Error('No token client was created');
            }
            return callbacks;
        },
        get opened() {
            return opened;
        }
    };
}

test('missing Google callback times out, ignores a late token, and permits a fresh attempt', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const google = installGoogle();
    const pending = authorizeGoogle('test-client');
    expect(google.opened, 'popup must open synchronously in the click handler').toBe(true);
    const oldCallback = google.callbacks.callback;
    vi.advanceTimersByTime(120000);
    await expect(pending).rejects.toThrow(/Google did not return an authorization response/);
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
    expect((await next)()).toBe('fresh-test-token');
    vi.advanceTimersByTime(120000);
});

test('Google popup closure rejects immediately with an actionable error', async () => {
    const google = installGoogle();
    const pending = authorizeGoogle('test-client');
    google.callbacks.error_callback({ type: 'popup_closed' });
    await expect(pending).rejects.toThrow(/Google sign-in was closed/);
});
