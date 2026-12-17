import React from 'react';
import { Link } from 'react-router-dom';
import { reloadOnceForChunkError } from '../../lib/chunkReload';

type Props = {
  children: React.ReactNode;
  label?: string;
  /** When this changes (e.g. the route path), a shown error is cleared. */
  resetKey?: string;
  /** Recovery link under the error card. */
  backTo?: { to: string; label: string };
};

type State = { error: Error | null; reloading: boolean };

/**
 * Catches lazy-route failures (stale chunk after deploy, network blip).
 * Without this, React white-screens the main pane with no recovery UI.
 */
export class RouteErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null, reloading: false };

  static getDerivedStateFromError(error: Error): State {
    return { error, reloading: false };
  }

  componentDidCatch(error: Error) {
    // One guarded automatic reload; after that the manual Reload button below.
    // While that reload is in flight, render nothing instead of flashing the card.
    if (reloadOnceForChunkError(error)) this.setState({ reloading: true });
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && !this.state.reloading && prev.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private clearAndReload = () => {
    window.location.reload();
  };

  render() {
    const { error, reloading } = this.state;
    if (!error) return this.props.children;
    if (reloading) return null;

    const label = this.props.label || 'This page';
    const back = this.props.backTo ?? { to: '/vendors', label: 'Back to Vendors' };
    return (
      <div className="mx-auto flex max-w-lg flex-col items-center justify-center space-y-4 py-24 text-center">
        <h1 className="font-display text-2xl font-bold text-slate-50">{label} failed to load</h1>
        <p className="text-sm text-slate-400">
          This usually happens right after an update. Reload to get the latest version.
        </p>
        <div className="flex flex-wrap justify-center gap-2 pt-2">
          <button
            type="button"
            onClick={this.clearAndReload}
            className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-white hover:bg-primary/90"
          >
            Reload page
          </button>
          <Link
            to={back.to}
            className="inline-flex h-9 items-center rounded-md border border-white/10 px-4 text-sm font-medium text-slate-300 hover:bg-white/5"
          >
            {back.label}
          </Link>
        </div>
      </div>
    );
  }
}
