import React from 'react';
import { Link } from 'react-router-dom';
import { isChunkLoadError, isLeavingPage, reloadFresh, reloadOnceForChunkError } from '../../lib/chunkReload';
import { reportClientError } from '../../lib/errorReporter';

type Props = {
  children: React.ReactNode;
  label?: string;
  /** When this changes (e.g. the route path), a shown error is cleared. */
  resetKey?: string;
  /** Recovery link under the error card. */
  backTo?: { to: string; label: string };
};

type State = { error: Error | null; reloading: boolean };

/** If a started reload never happens (e.g. cancelled), show the card after this long. */
export const RELOAD_STALL_MS = 10_000;

/**
 * Catches lazy-route failures (stale chunk after deploy, network blip).
 * Without this, React white-screens the main pane with no recovery UI.
 */
export class RouteErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null, reloading: false };

  static getDerivedStateFromError(error: Error): State {
    return { error, reloading: false };
  }

  private stallTimer: ReturnType<typeof setTimeout> | null = null;

  componentDidCatch(error: Error) {
    // Tell the server a page broke. reportClientError itself skips stale-file errors.
    reportClientError('react', error);
    // One guarded automatic reload; after that the manual Reload button below.
    // While that reload is in flight, render nothing instead of flashing the card.
    // A chunk "failure" while the page is being left is the browser cancelling downloads:
    // no reload (it would cancel the person's navigation) and no card flashed on the way out.
    // If the page stays after all, the card appears after RELOAD_STALL_MS as usual.
    if (reloadOnceForChunkError(error)) {
      this.waitForReload();
    } else if (isChunkLoadError(error) && isLeavingPage()) {
      // The page stayed after all (a mail link, a download, Back from the page cache):
      // the file may really be stale, so try the one guarded reload now, else show the card.
      this.waitForReload(() => reloadOnceForChunkError(error));
    }
  }

  /** Render nothing for RELOAD_STALL_MS; then `retry` may start a reload, else the card shows. */
  private waitForReload(retry?: () => boolean) {
    this.setState({ reloading: true });
    if (this.stallTimer) clearTimeout(this.stallTimer);
    this.stallTimer = setTimeout(() => {
      if (retry?.()) {
        this.waitForReload();
        return;
      }
      this.setState({ reloading: false });
    }, RELOAD_STALL_MS);
  }

  componentDidUpdate(prev: Props, prevState: State) {
    // Clear only an error that was already showing before this navigation, so
    // an error thrown by the new route's own render is not retried at once.
    if (prevState.error && this.state.error && !this.state.reloading && prev.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  componentWillUnmount() {
    if (this.stallTimer) clearTimeout(this.stallTimer);
  }

  private clearAndReload = () => {
    // Also replaces cached /assets copies, so a broken cached file cannot repeat the error.
    reloadFresh();
  };

  render() {
    const { error, reloading } = this.state;
    if (!error) return this.props.children;
    if (reloading) return null;

    const label = this.props.label || 'This page';
    const back = this.props.backTo ?? { to: '/vendors', label: 'Back to Vendors' };
    const showBack = this.props.resetKey !== back.to;
    const stale = isChunkLoadError(error);
    return (
      <div className="mx-auto flex max-w-lg flex-col items-center justify-center space-y-4 py-24 text-center">
        <h1 className="font-display text-2xl font-bold text-slate-50">{label} failed to load</h1>
        <p className="text-sm text-slate-400">
          {stale
            ? 'This usually happens right after an update. Reload to get the latest version.'
            : 'Something went wrong while loading. Reload to try again.'}
        </p>
        <div className="flex flex-wrap justify-center gap-2 pt-2">
          <button
            type="button"
            onClick={this.clearAndReload}
            className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-white hover:bg-primary/90"
          >
            Reload page
          </button>
          {showBack ? (
            <Link
              to={back.to}
              className="inline-flex h-9 items-center rounded-md border border-white/10 px-4 text-sm font-medium text-slate-300 hover:bg-white/5"
            >
              {back.label}
            </Link>
          ) : null}
        </div>
      </div>
    );
  }
}
