/** An error response from the local API; its message is safe to show. */
export class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
        super(message);
        this.status = status;
    }
}

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
    let r: Response;
    try {
        r = await fetch(path, {
            ...options,
            signal: AbortSignal.timeout(
                path.startsWith('/api/android/') ? 120000 : 30000
            )
        });
    } catch {
        throw new Error(
            'Could not reach the local importer. Check that the app is running, then retry.'
        );
    }
    if (!r.headers.get('Content-Type')?.includes('application/json')) {
        throw new Error(
            'The local importer is unavailable. Restart the app and try again.'
        );
    }
    const data = (await r.json()) as T & { error?: string };
    if (!r.ok) {
        throw new ApiError(
            // oxlint-disable-next-line typescript/prefer-nullish-coalescing -- an empty message is replaced too
            data.error || 'The local importer could not complete the request.',
            r.status
        );
    }
    return data;
}
