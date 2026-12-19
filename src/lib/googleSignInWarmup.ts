import { auth } from '../firebase';
import { warmPopupResolver } from './deferredPopupResolver';

type IdleWindow = Window & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

/**
 * Gets Google sign-in ready on the sign-in screen (see deferredPopupResolver).
 * With `whenIdle` it waits for a quiet moment so the form paints first; without
 * it (pointer down, focus) it starts at once. Returns a cancel function.
 */
export function warmGoogleSignIn(options: { whenIdle?: boolean } = {}): () => void {
  if (!options.whenIdle) {
    void warmPopupResolver(auth);
    return () => {};
  }
  const w = window as IdleWindow;
  if (typeof w.requestIdleCallback === 'function') {
    const handle = w.requestIdleCallback(() => void warmPopupResolver(auth), { timeout: 1500 });
    return () => w.cancelIdleCallback?.(handle);
  }
  // Safari has no requestIdleCallback.
  const timer = window.setTimeout(() => void warmPopupResolver(auth), 200);
  return () => window.clearTimeout(timer);
}
