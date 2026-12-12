import { h, type JSX } from 'preact';

// Edit and Delete rewrite the active snapshot, as Restore does, so all three
// are disabled while an import replaces it. Written with h() rather than JSX
// so Node tests can render it.
export function DiscActions({
    edited,
    disabled,
    onEdit,
    onDelete
}: {
    edited?: boolean;
    disabled: boolean;
    onEdit: () => void;
    onDelete: () => void;
}): JSX.Element {
    return h(
        'div',
        { class: 'disc-card-actions' },
        edited && h('span', { class: 'muted' }, 'Edited locally'),
        h('button', { type: 'button', disabled, onClick: onEdit }, 'Edit'),
        h(
            'button',
            {
                type: 'button',
                class: 'danger-button',
                disabled,
                onClick: onDelete
            },
            'Delete'
        )
    );
}
