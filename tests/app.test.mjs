import assert from 'node:assert/strict';
import test from 'node:test';
import { DiscActions } from '../src/disc-actions.ts';
import { ErrorBoundary } from '../src/error-boundary.ts';
import { workspace } from '../src/workspace.ts';

const snapshot = { uid: '1', completedAt: 'now', agents: [] };

test('first run shows onboarding instead of panels that need a snapshot', () => {
    // No import yet: /api/builds returns 404 and sets a load error.
    assert.equal(workspace('discs', null, 'Not found'), 'onboarding');
    assert.equal(workspace('optimizer', null, 'Not found'), 'onboarding');
    assert.equal(workspace('agents', null, 'Not found'), 'onboarding');
    // No builds yet is not an error, but still needs onboarding.
    assert.equal(workspace('agents', null, true), 'onboarding');
    for (const view of ['agents', 'discs', 'optimizer']) {
        assert.equal(workspace(view, null, ''), 'loading');
        assert.equal(workspace(view, snapshot, ''), view);
        assert.equal(workspace(view, snapshot, 'Retry failed'), view);
    }
});

test('a panel error renders a contained alert and retries on new data', () => {
    const boundary = new ErrorBoundary({
        label: 'Optimization',
        resetKey: 'before-scan',
        children: 'panel',
    });
    assert.equal(boundary.render(), 'panel');
    const failed = {
        ...boundary.state,
        ...ErrorBoundary.getDerivedStateFromError(
            new TypeError("Cannot read properties of null (reading 'agents')"),
        ),
    };
    boundary.state = failed;
    const alert = boundary.render();
    assert.equal(alert.props.role, 'alert');
    assert.match(alert.props.children[0], /^Optimization could not be/);
    assert.equal(alert.props.children[1].props.children, 'Try again');
    // Re-rendering with the same data keeps the alert.
    assert.equal(
        ErrorBoundary.getDerivedStateFromProps(
            { label: 'Optimization', resetKey: 'before-scan' },
            failed,
        ),
        null,
    );
    // An accepted scan changes the inventory and retries the panel.
    assert.deepEqual(
        ErrorBoundary.getDerivedStateFromProps(
            { label: 'Optimization', resetKey: 'after-scan' },
            failed,
        ),
        { error: null, resetKey: 'after-scan' },
    );
});

test('Edit and Delete are both disabled during an import', () => {
    const buttons = (props) =>
        DiscActions({ onEdit() {}, onDelete() {}, ...props })
            .props.children.filter((child) => child?.type === 'button')
            .map((button) => [button.props.children, button.props.disabled]);
    assert.deepEqual(buttons({ disabled: true }), [
        ['Edit', true],
        ['Delete', true],
    ]);
    assert.deepEqual(buttons({ disabled: false }), [
        ['Edit', false],
        ['Delete', false],
    ]);
});
