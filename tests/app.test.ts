import { expect, test } from 'hypotes';
import type { VNode } from 'preact';
import { DiscActions } from '../src/disc-actions.ts';
import { ErrorBoundary } from '../src/error-boundary.ts';
import type { Snapshot } from '../src/types.ts';
import { workspace } from '../src/workspace.ts';

// The fixture holds only the fields that say a snapshot exists
const snapshot = {
    uid: '1',
    completedAt: 'now',
    agents: []
} as unknown as Snapshot;

// What the tests read of the elements that the components render
type Button = VNode<{ children: string; disabled: boolean }>;
type Alert = VNode<{ role: string; children: [string, Button] }>;
type Actions = VNode<{ children: Array<Button | false | undefined> }>;

test('first run shows onboarding instead of panels that need a snapshot', () => {
    // No import yet: /api/builds returns 404 and sets a load error.
    expect(workspace('discs', null, 'Not found')).toBe('onboarding');
    expect(workspace('optimizer', null, 'Not found')).toBe('onboarding');
    expect(workspace('agents', null, 'Not found')).toBe('onboarding');
    // No builds yet is not an error, but still needs onboarding.
    expect(workspace('agents', null, true)).toBe('onboarding');
    for (const view of ['agents', 'discs', 'optimizer'] as const) {
        expect(workspace(view, null, '')).toBe('loading');
        expect(workspace(view, snapshot, '')).toBe(view);
        expect(workspace(view, snapshot, 'Retry failed')).toBe(view);
    }
});

test('a panel error renders a contained alert and retries on new data', () => {
    const boundary = new ErrorBoundary({
        label: 'Optimization',
        resetKey: 'before-scan',
        children: 'panel'
    });
    expect(boundary.render()).toBe('panel');
    const failed = {
        ...boundary.state,
        ...ErrorBoundary.getDerivedStateFromError(
            new TypeError("Cannot read properties of null (reading 'agents')")
        )
    };
    boundary.state = failed;
    const alert = boundary.render() as Alert;
    expect(alert.props.role).toBe('alert');
    expect(alert.props.children[0]).toMatch(/^Optimization could not be/);
    expect(alert.props.children[1].props.children).toBe('Try again');
    // Re-rendering with the same data keeps the alert.
    expect(
        ErrorBoundary.getDerivedStateFromProps(
            { label: 'Optimization', resetKey: 'before-scan' },
            failed
        )
    ).toBeNull();
    // An accepted scan changes the inventory and retries the panel.
    expect(
        ErrorBoundary.getDerivedStateFromProps(
            { label: 'Optimization', resetKey: 'after-scan' },
            failed
        )
    ).toStrictEqual({ error: null, resetKey: 'after-scan' });
});

test('Edit and Delete are both disabled during an import', () => {
    const isButton = (child: Button | false | undefined): child is Button =>
        child !== false && child?.type === 'button';
    const buttons = (props: { disabled: boolean }): Array<[string, boolean]> => {
        const actions: Actions = DiscActions({
            onEdit() {},
            onDelete() {},
            ...props
        });
        return actions.props.children
            .filter(isButton)
            .map(button => [button.props.children, button.props.disabled]);
    };
    expect(buttons({ disabled: true })).toStrictEqual([
        ['Edit', true],
        ['Delete', true]
    ]);
    expect(buttons({ disabled: false })).toStrictEqual([
        ['Edit', false],
        ['Delete', false]
    ]);
});
