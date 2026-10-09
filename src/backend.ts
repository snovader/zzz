// Where builds live. The local app (npm run dev on this machine) keeps them in
// data/latest.json behind the Python API, which also imports from HoYoLAB and
// Android. Everywhere else, and in `--mode web` builds, they live in this
// browser. Decided once, from the build and address, never by probing: a
// stopped local API must show its error, not an empty browser store.
export type Backend = 'local' | 'browser';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export const backend: Backend =
    import.meta.env.MODE === 'web' || !LOCAL_HOSTS.has(location.hostname)
        ? 'browser'
        : 'local';
