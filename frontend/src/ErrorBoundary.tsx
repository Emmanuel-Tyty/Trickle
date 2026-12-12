import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = { children: ReactNode };
type State = { error: Error | undefined };

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: undefined };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Trickle crashed:", error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="mx-auto max-w-[60ch] px-6 py-10">
          <h1 className="font-display text-2xl font-medium text-danger">Something broke</h1>
          <p className="mt-3 text-text-muted">{this.state.error.message}</p>
          <pre className="mt-4 overflow-x-auto rounded-sm border border-line bg-surface p-4 text-xs text-text-muted">
            {this.state.error.stack}
          </pre>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-6 cursor-pointer rounded-sm bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-strong"
          >
            Reload
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
