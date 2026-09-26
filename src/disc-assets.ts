import type { Disc } from './types.ts';

// Enka.Network equipment metadata, checked 2026-09-14:
// https://raw.githubusercontent.com/EnkaNetwork/API-docs/master/store/zzz/equipments.json
// Explicit set IDs/filenames: names and item-type IDs cannot safely derive URLs.
const icons: Record<number, string> = {
    31000: 'SuitWoodpeckerElectro',
    31100: 'SuitPufferElectro',
    31200: 'SuitShockstarDisco',
    31300: 'SuitFreedomBlues',
    31400: 'SuitHormonePunk',
    31500: 'SuitSoulRock',
    31600: 'SuitSwingJazz',
    31800: 'SuitChaosJazz',
    31900: 'SuitProtoPunk',
    32200: 'SuitInfernoMetal',
    32300: 'SuitChaosMetal',
    32400: 'SuitThunderMetal',
    32500: 'SuitPolarMetal',
    32600: 'SuitFangedMetal',
    32700: 'SuitBranch&BladeSong',
    32800: 'SuitAstralVoice',
    32900: 'SuitShadow',
    33000: 'SuitSavior',
    33100: 'SuitYunkuiTales',
    33200: 'SuitKingoftheSummit',
    33300: 'SuitDawnsBloom',
    33400: 'SuitMoonlightLullaby',
    33500: 'SuitWhiteWaterBallad',
    33600: 'SuitShiningAria',
    33700: 'SuitBunnyinWonderland',
    33800: 'SuitNotesFromtheChained',
    33900: 'SuitWutheringSalon',
    34000: 'SuitTheSkyAblaze',
    34100: 'SuitFeatheredFate',
    34200: 'SuitThornedRose',
};

// Display-only: never persist an inferred icon in a source observation/archive.
// Failed sources are remembered per image so a broken CDN cannot retry-loop.
export function discImageSource(
    disc: Disc,
    failed: ReadonlySet<string> = new Set(),
): string | undefined {
    const icon = icons[disc.set_effect.id];
    return [
        disc.icon?.trim(),
        icon ? `https://enka.network/ui/zzz/${icon}.png` : undefined,
    ].find((url) => !!url && !failed.has(url));
}
