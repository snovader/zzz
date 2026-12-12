import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { effectCaps, type CapContext } from './caps.ts';
import type { Agent } from './types.ts';

/** The default context: one object, so that every render passes the same */
const NO_CONTEXT: CapContext = {};

export function CapNote({
    agent,
    stat,
    context = NO_CONTEXT
}: {
    agent: Agent;
    stat: number;
    context?: CapContext;
}): JSX.Element | null {
    const cap = effectCaps(agent, context).find(c => c.stat === stat);
    const [pinned, setPinned] = useState(false);
    const [hover, setHover] = useState(false);
    const [position, setPosition] = useState({ left: 0, top: 0 });
    const root = useRef<HTMLDivElement>(null);
    const open = pinned || hover;
    useEffect(() => {
        if (!open) {
            return;
        }
        const outside = (e: PointerEvent): void => {
            if (!root.current?.contains(e.target as Node)) {
                setPinned(false);
                setHover(false);
            }
        };
        const onEscape = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                setPinned(false);
                setHover(false);
            }
        };
        document.addEventListener('pointerdown', outside);
        document.addEventListener('keydown', onEscape);
        return () => {
            document.removeEventListener('pointerdown', outside);
            document.removeEventListener('keydown', onEscape);
        };
    }, [open]);
    if (!cap) {
        return null;
    }
    const show = (): void => {
        const rect = root.current?.getBoundingClientRect();
        if (!rect) {
            return;
        }
        setPosition({
            left: Math.max(12, Math.min(rect.left, window.innerWidth - 332)),
            top: Math.max(
                12,
                Math.min(rect.bottom + 6, window.innerHeight - 330)
            )
        });
        setHover(true);
    };
    const rawCurrent = agent.properties.find(p => p.type === stat)?.final;
    const current = rawCurrent?.trim()
        ? Number(rawCurrent.replace('%', ''))
        : Number.NaN;
    const fmt = (n: number): string =>
        n.toLocaleString(undefined, { maximumFractionDigits: 2 });
    const id = `cap-note-${agent.id}-${stat}`;
    return (
        // A group of a trigger and its note, not of form fields
        <div
            role="group"
            ref={root}
            class="cap-note"
            onMouseEnter={show}
            onMouseLeave={() => setHover(false)}
            onBlur={e => {
                if (!root.current?.contains(e.relatedTarget as Node)) {
                    setHover(false);
                    setPinned(false);
                }
            }}
        >
            <button
                type="button"
                class="cap-note-button"
                aria-label={`${cap.effect} cap information`}
                aria-expanded={open}
                aria-controls={id}
                onFocus={show}
                onClick={() => {
                    if (pinned) {
                        setPinned(false);
                        setHover(false);
                    } else {
                        show();
                        setPinned(true);
                    }
                }}
            >
                i
            </button>
            {open && (
                <div
                    id={id}
                    role="note"
                    class="cap-popover"
                    style={{
                        left: `${position.left}px`,
                        top: `${position.top}px`
                    }}
                >
                    <h4>{cap.effect}</h4>
                    <p class="cap-status">
                        {cap.threshold === null
                            ? 'Threshold needs context or could not be read from this import.'
                            : cap.scope === 'combat'
                              ? `Effect cap: ${fmt(cap.threshold)} in combat. The displayed stat alone cannot confirm it is reached.`
                              : `${Number.isFinite(current) && current + 1e-7 >= cap.threshold ? 'Effect capped' : 'Below effect cap'}: ${Number.isFinite(current) ? fmt(current) : 'Unavailable'} / ${fmt(cap.threshold)} initial stat`}
                    </p>
                    <p>{cap.condition}</p>
                    <p>{cap.remaining}</p>
                    <p class="cap-source">
                        Threshold uses this import’s skill values and supported
                        Mindscapes. Team context comes from saved preferences.
                    </p>
                    <a href={cap.source} target="_blank" rel="noreferrer">
                        Build guide ↗
                    </a>
                </div>
            )}
        </div>
    );
}
