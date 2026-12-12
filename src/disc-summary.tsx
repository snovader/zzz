import type { JSX } from 'preact';
import type { DiscEntry } from './data.ts';
import type { Disc, Stat } from './types.ts';

// Percentage values carry their own % sign, so "ATK 30%" and "ATK 316" stay
// distinct without the "ATK %" label used in stat tables.
const statLine = (s: Stat): string => `${s.name} ${s.value}`;

/** Enough of a disc to find it in the game: set, level, main stat, substats. */
export function DiscSummary({ disc }: { disc: Disc }): JSX.Element {
    return (
        <span class="disc-summary">
            <span class="disc-summary-title">
                {disc.set_effect.name} <i>+{disc.level}</i>
            </span>
            <span class="disc-summary-main">
                {disc.main_properties.map(statLine).join(' / ')}
            </span>
            {disc.properties.length > 0 && (
                <span class="disc-summary-subs">
                    {disc.properties.map(statLine).join(' · ')}
                </span>
            )}
        </span>
    );
}

/** One slot of an equipment change: what comes off and what goes on. */
export function SlotChange({
    slot,
    from,
    to
}: {
    slot: number;
    from?: DiscEntry;
    to?: DiscEntry;
}): JSX.Element {
    return (
        <div class="slot-change">
            <span class="slot-change-slot">Slot {slot}</span>
            <div class="slot-change-side removed">
                <span class="slot-change-label">Remove</span>
                {from ? <DiscSummary disc={from.disc} /> : <em>Empty slot</em>}
            </div>
            <div class="slot-change-side added">
                <span class="slot-change-label">
                    {to
                        ? to.wearer
                            ? `Equip · from ${to.wearer.name}`
                            : 'Equip · unequipped'
                        : 'Leave empty'}
                </span>
                {to && <DiscSummary disc={to.disc} />}
            </div>
        </div>
    );
}
