import type { JSX } from 'preact';

// Six disc slots as a ring of arcs, with the sixth one lit. The same geometry
// is drawn in public/favicon.svg.
const RADIUS = 11;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const PITCH = CIRCUMFERENCE / 6;
const GAP = 2.4;
const DASH = PITCH - GAP;
// Start at 12 o'clock, half a gap clockwise, so gaps sit between slots.
const ROTATION = -90 + (GAP / 2 / CIRCUMFERENCE) * 360;

export function BrandMark({ size = 32 }: { size?: number }): JSX.Element {
    const ring = {
        cx: 16,
        cy: 16,
        r: RADIUS,
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 4.5,
        transform: `rotate(${ROTATION} 16 16)`
    };
    return (
        <svg
            class="brand-mark"
            width={size}
            height={size}
            viewBox="0 0 32 32"
            aria-hidden="true"
        >
            <circle
                {...ring}
                opacity={0.3}
                stroke-dasharray={`${DASH} ${GAP}`}
            />
            <circle
                {...ring}
                stroke-dasharray={`${DASH} ${CIRCUMFERENCE}`}
                stroke-dashoffset={-5 * PITCH}
            />
        </svg>
    );
}
