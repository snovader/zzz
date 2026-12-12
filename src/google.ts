import { DRIVE_SCOPE, DriveAuthError } from './drive.ts';

interface TokenResponse {
    access_token?: string;
    // Typed as Google documents it, and converted where read, as a string is also accepted
    expires_in: number | string;
    scope?: string;
    error?: string;
}
interface GoogleApi {
    accounts: {
        oauth2: {
            initTokenClient: (config: {
                client_id: string;
                scope: string;
                include_granted_scopes: boolean;
                callback: (r: TokenResponse) => void;
                error_callback: (e: { type: string }) => void;
            }) => { requestAccessToken: (config: { prompt: string }) => void };
        };
    };
}
const googleApi = (): GoogleApi | undefined =>
    (window as Window & { google?: GoogleApi }).google;
let loading: Promise<void> | undefined;
export function prepareGoogle(): Promise<void> {
    if (googleApi()) {
        return Promise.resolve();
    }
    if (loading) {
        return loading;
    }
    loading = new Promise<void>((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://accounts.google.com/gsi/client';
        script.async = true;
        const timer = setTimeout(() => {
            script.remove();
            loading = undefined;
            reject(
                new Error(
                    'Google sign-in did not load. Check your connection and try again.'
                )
            );
        }, 15000);
        script.addEventListener('load', () => {
            clearTimeout(timer);
            if (googleApi()) {
                resolve();
            } else {
                loading = undefined;
                reject(
                    new Error(
                        'Google sign-in is unavailable in this browser. Try Chrome.'
                    )
                );
            }
        });
        script.addEventListener('error', () => {
            clearTimeout(timer);
            script.remove();
            loading = undefined;
            reject(
                new Error(
                    'Google sign-in could not load. Check your connection or content blocker.'
                )
            );
        });
        document.head.append(script);
    });
    return loading;
}
export function authorizeGoogle(clientId: string): Promise<() => string> {
    // Must be invoked directly from the Connect button's click event. Loading GIS
    // happens earlier, so opening the popup retains the browser's user gesture.
    let timer: ReturnType<typeof setTimeout>;
    return new Promise<() => string>((resolve, reject) => {
        // A blocked popup/opener channel can prevent both GIS callbacks from firing.
        timer = setTimeout(
            () =>
                reject(
                    new Error(
                        'Google did not return an authorization response within two minutes. Close any sign-in popup, reload this page, and try again. If you are using the built-in browser, open this app in Chrome.'
                    )
                ),
            120000
        );
        const google = googleApi();
        if (!google) {
            reject(
                new Error(
                    'Google sign-in is still loading. Try again in a moment.'
                )
            );
            return;
        }
        const client = google.accounts.oauth2.initTokenClient({
            client_id: clientId,
            scope: DRIVE_SCOPE,
            include_granted_scopes: false,
            callback(response) {
                const expiresIn = Number(response.expires_in);
                if (
                    response.error ||
                    !response.access_token ||
                    !Number.isFinite(expiresIn) ||
                    expiresIn <= 0
                ) {
                    reject(
                        new Error(
                            'Google authorization was not completed. You can try connecting again.'
                        )
                    );
                    return;
                }
                if (!response.scope?.split(' ').includes(DRIVE_SCOPE)) {
                    reject(
                        new Error(
                            'Allow this app to store its own Google Drive data, then reconnect.'
                        )
                    );
                    return;
                }
                const token = response.access_token;
                const expiry = Date.now() + Math.max(0, expiresIn - 60) * 1000;
                resolve(() => {
                    if (Date.now() >= expiry) {
                        throw new DriveAuthError(
                            'Your Google session expired. Reconnect to Google Drive.'
                        );
                    }
                    return token;
                });
            },
            error_callback(error) {
                reject(
                    new Error(
                        error.type === 'popup_closed'
                            ? 'Google sign-in was closed.'
                            : 'Google sign-in could not open. Allow popups for this app or use Chrome.'
                    )
                );
            }
        });
        client.requestAccessToken({ prompt: 'select_account' });
    }).finally(() => clearTimeout(timer));
}
