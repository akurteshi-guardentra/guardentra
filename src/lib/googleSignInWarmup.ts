import { auth } from '../firebase';
import { isPopupFrameReady, popupNeedsWarmFrame, warmPopupResolver } from './deferredPopupResolver';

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

/** Longest the Google button waits for the frame before it is offered anyway. */
export const GOOGLE_SIGN_IN_READY_CAP_MS = 3000;

/**
 * True when a tap on Google can open the popup straight away: either this
 * browser does not need the frame beforehand, or the frame has loaded.
 */
export function isGoogleSignInReady(): boolean {
  return !popupNeedsWarmFrame() || isPopupFrameReady();
}

/**
 * Starts the warm-up now and resolves when Google sign-in is ready, or after
 * the cap, whichever is first. Never rejects.
 */
export function whenGoogleSignInReady(capMs: number = GOOGLE_SIGN_IN_READY_CAP_MS): Promise<void> {
  if (isGoogleSignInReady()) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = window.setTimeout(resolve, capMs);
    void warmPopupResolver(auth).then(() => {
      window.clearTimeout(timer);
      resolve();
    });
  });
}
