import type { Snapshot } from './types.ts';

export type View = 'agents' | 'discs' | 'optimizer';
// Every view needs builds. Without them (first run, or the local API failed),
// show onboarding instead of panels and empty lists that assume a snapshot.
export function workspace(
    view: View,
    snapshot: Snapshot | null,
    unavailable: string | boolean,
): View | 'loading' | 'onboarding' {
    if (snapshot) return view;
    return unavailable ? 'onboarding' : 'loading';
}
