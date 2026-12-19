import type { Auth, PopupRedirectResolver } from 'firebase/auth';

/**
 * Google sign-in frame: load it when the sign-in screen needs it, not before
 * the session is known.
 *
 * Firebase's stock browser resolver loads Google's hidden sign-in frame during
 * auth start-up on phones and on Safari, and the SDK waits for that frame
 * before it reports whether anyone is signed in. Every page then pays for it,
 * including signed-in pages that never open a Google popup (#329 follow-up).
 *
 * Phones and Safari still need the frame ready *before* the tap, because they
 * only allow a popup that opens straight from the tap. So the frame is not
 * dropped: `warmPopupResolver` loads it in the background on the sign-in
 * screen, and a tap after that opens the popup at once, exactly as before.
 *
 * This leans on two underscore members of the SDK's resolver
 * (`_shouldInitProactively`, `_initialize`). If either is missing after an SDK
 * upgrade, `deferPopupResolver` hands back the stock resolver unchanged, so the
 * worst case is the old, slower start-up. `deferredPopupResolver.test.ts` runs
 * against the real SDK and fails when that fallback is taken.
 */

type ResolverInstance = {
  _initialize(auth: Auth): Promise<unknown>;
};

type ResolverClass = new () => ResolverInstance;

let liveInstance: ResolverInstance | null = null;
let stockWantsProactiveInit: (() => boolean) | null = null;
let frameReady = false;
// One wrapper per stock class, so a hot reload hands auth the same class again.
const wrappedByStock = new WeakMap<object, PopupRedirectResolver>();

function findGetter(proto: object | null, name: string): (() => unknown) | null {
  for (let p = proto; p; p = Object.getPrototypeOf(p)) {
    const descriptor = Object.getOwnPropertyDescriptor(p, name);
    if (descriptor) return typeof descriptor.get === 'function' ? descriptor.get : null;
  }
  return null;
}

/** True when the wrapper is in place (false means the stock resolver is used). */
export function isPopupResolverDeferred(): boolean {
  return stockWantsProactiveInit !== null;
}

/**
 * Wraps the SDK's browser resolver so auth start-up no longer waits for the
 * Google frame. Returns the input unchanged when its shape is not the expected
 * one.
 */
export function deferPopupResolver(stock: PopupRedirectResolver | undefined): PopupRedirectResolver | undefined {
  const Base = stock as unknown as ResolverClass | undefined;
  if (typeof Base !== 'function' || !Base.prototype) return stock;
  if (typeof Base.prototype._initialize !== 'function') return stock;
  const cached = wrappedByStock.get(Base);
  if (cached) return cached;
  const getter = findGetter(Base.prototype, '_shouldInitProactively');
  if (!getter) return stock;

  class DeferredPopupResolver extends Base {
    constructor() {
      super();
      liveInstance = this;
    }
    get _shouldInitProactively(): boolean {
      return false;
    }
  }
  stockWantsProactiveInit = () => {
    try {
      return Boolean(getter.call(liveInstance ?? Base.prototype));
    } catch {
      // Unknown browser: warm anyway, a ready frame never hurts a popup.
      return true;
    }
  };
  const wrapped = DeferredPopupResolver as unknown as PopupRedirectResolver;
  wrappedByStock.set(Base, wrapped);
  return wrapped;
}

/**
 * True on browsers that only allow the popup when the frame is already loaded
 * (where the SDK would have loaded it at start-up), and only while the wrapper
 * is in place.
 */
export function popupNeedsWarmFrame(): boolean {
  return Boolean(liveInstance && stockWantsProactiveInit && stockWantsProactiveInit());
}

/** True once a warm-up has loaded the frame. */
export function isPopupFrameReady(): boolean {
  return frameReady;
}

/**
 * Loads the Google sign-in frame in the background on the browsers where the
 * SDK would have loaded it at start-up (phones, Safari). Safe to call many
 * times: the SDK keeps one frame per auth instance. Never throws.
 */
export function warmPopupResolver(auth: Auth): Promise<void> {
  if (!liveInstance || !popupNeedsWarmFrame()) {
    return Promise.resolve();
  }
  try {
    return liveInstance._initialize(auth).then(
      () => {
        frameReady = true;
      },
      () => undefined,
    );
  } catch {
    return Promise.resolve();
  }
}

/** Test hook. */
export function resetDeferredPopupResolverForTests(): void {
  liveInstance = null;
  stockWantsProactiveInit = null;
  frameReady = false;
}
