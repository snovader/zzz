import type { Snapshot } from './types.ts';

export type View = 'agents' | 'discs' | 'optimizer';
// Discs and Optimize need an imported snapshot. Without one (first run, or the
// local API failed), they show onboarding instead of panels that assume one.
export function workspace(
    view: View,
    snapshot: Snapshot | null,
    loadError: string,
): View | 'loading' | 'onboarding' {
    if (snapshot) return view;
    if (!loadError) return 'loading';
    return view === 'agents' ? 'agents' : 'onboarding';
}
