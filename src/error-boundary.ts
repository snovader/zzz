import { Component, type ComponentChildren, h } from 'preact';

interface Props {
    label: string;
    resetKey: string;
    children?: ComponentChildren;
}
interface State {
    error: Error | null;
    resetKey: string;
}
// Contains a render failure to one panel. Uncaught, Preact abandons the diff
// part-way and can leave duplicate app shells in the page. Written with h()
// rather than JSX so Node tests can exercise it.
export class ErrorBoundary extends Component<Props, State> {
    state: State = { error: null, resetKey: this.props.resetKey };
    static getDerivedStateFromError(error: unknown): Partial<State> {
        return {
            error: error instanceof Error ? error : new Error(String(error)),
        };
    }
    // New data (such as an accepted scan) may resolve the failure, so retry.
    static getDerivedStateFromProps(
        props: Props,
        state: State,
    ): Partial<State> | null {
        return props.resetKey === state.resetKey
            ? null
            : { error: null, resetKey: props.resetKey };
    }
    componentDidCatch(error: unknown) {
        console.error(error);
    }
    render() {
        const { error } = this.state;
        if (!error) return this.props.children;
        return h(
            'div',
            { class: 'notice error', role: 'alert' },
            `${this.props.label} could not be displayed: ${error.message} `,
            h(
                'button',
                {
                    type: 'button',
                    onClick: () => this.setState({ error: null }),
                },
                'Try again',
            ),
        );
    }
}
