import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const resolver = vi.hoisted(() => ({
  needsWarm: true,
  ready: false,
  warm: vi.fn(async () => undefined),
}));

vi.mock('../firebase', () => ({ auth: { name: 'synthetic' } }));
vi.mock('../lib/deferredPopupResolver', () => ({
  popupNeedsWarmFrame: () => resolver.needsWarm,
  isPopupFrameReady: () => resolver.ready,
  warmPopupResolver: resolver.warm,
}));

import { isGoogleSignInReady, warmGoogleSignIn, whenGoogleSignInReady } from '../lib/googleSignInWarmup';

beforeEach(() => {
  vi.useFakeTimers();
  resolver.needsWarm = true;
  resolver.ready = false;
  resolver.warm.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
  delete (window as unknown as { requestIdleCallback?: unknown }).requestIdleCallback;
});

describe('warmGoogleSignIn', () => {
  it('starts at once by default', () => {
    warmGoogleSignIn();
    expect(resolver.warm).toHaveBeenCalledTimes(1);
  });

  it('waits for a quiet moment with whenIdle, and can be cancelled (no requestIdleCallback, as in Safari)', () => {
    const cancel = warmGoogleSignIn({ whenIdle: true });
    expect(resolver.warm).not.toHaveBeenCalled();
    cancel();
    vi.advanceTimersByTime(1000);
    expect(resolver.warm).not.toHaveBeenCalled();

    warmGoogleSignIn({ whenIdle: true });
    vi.advanceTimersByTime(200);
    expect(resolver.warm).toHaveBeenCalledTimes(1);
  });

  it('uses requestIdleCallback where the browser has it', () => {
    const idle = vi.fn((cb: () => void) => {
      cb();
      return 7;
    });
    (window as unknown as { requestIdleCallback: unknown }).requestIdleCallback = idle;
    warmGoogleSignIn({ whenIdle: true });
    expect(idle).toHaveBeenCalledTimes(1);
    expect(resolver.warm).toHaveBeenCalledTimes(1);
  });
});

describe('isGoogleSignInReady', () => {
  it('is ready on browsers that do not need the frame beforehand', () => {
    resolver.needsWarm = false;
    expect(isGoogleSignInReady()).toBe(true);
  });
  it('is not ready until the frame has loaded where it is needed', () => {
    expect(isGoogleSignInReady()).toBe(false);
    resolver.ready = true;
    expect(isGoogleSignInReady()).toBe(true);
  });
});

describe('whenGoogleSignInReady', () => {
  it('resolves at once, without a warm-up, when already ready', async () => {
    resolver.needsWarm = false;
    await whenGoogleSignInReady();
    expect(resolver.warm).not.toHaveBeenCalled();
  });

  it('resolves when the warm-up finishes', async () => {
    let done = false;
    void whenGoogleSignInReady().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(resolver.warm).toHaveBeenCalledTimes(1);
    expect(done).toBe(true);
  });

  it('gives up waiting after the cap when Google stays silent', async () => {
    resolver.warm.mockReturnValue(new Promise(() => {}));
    let done = false;
    void whenGoogleSignInReady(3000).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(2999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });
});
