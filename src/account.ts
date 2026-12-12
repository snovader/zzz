// HoYoverse region codes reported as the account's `server` for ZZZ.
const serverLabels: Record<string, string> = {
    prod_gf_us: 'America',
    prod_gf_eu: 'Europe',
    prod_gf_jp: 'Asia',
    prod_gf_sg: 'TW/HK/MO'
};

/** "Europe · UID 123"; unknown region codes are shown as-is, missing ones omitted. */
export const accountDetails = (
    server: string | null | undefined,
    uid: string
): string =>
    [server && (serverLabels[server] ?? server), `UID ${uid}`]
        .filter(Boolean)
        .join(' · ');

/** First character of the nickname (not a UTF-16 half), or '?' without one. */
export const accountInitial = (nickname: string | null | undefined): string =>
    Array.from(nickname?.trim() ?? '')[0]?.toUpperCase() ?? '?';
