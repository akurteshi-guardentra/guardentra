import { useSyncExternalStore } from 'react';

/**
 * Adding Guardentra to the home screen. Chrome and Edge announce that the site can
 * be installed with one event, often before the page is drawn, so it is kept here
 * until somebody presses the button. iPhone and iPad have no such event: there the
 * person adds it from the Share menu.
 */
type InstallPromptEvent = Event & { prompt: () => Promise<unknown> };

let waiting: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

export function listenForInstallPrompt(target: Window = window): void {
  target.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    waiting = event as InstallPromptEvent;
    changed();
  });
  target.addEventListener('appinstalled', () => {
    waiting = null;
    changed();
  });
}

/** Opened from the home screen of an iPhone or iPad (only Apple sets this value). */
export function isAppleHomeScreenApp(): boolean {
  return (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function openedAsApp(): boolean {
  return isAppleHomeScreenApp() || Boolean(window.matchMedia?.('(display-mode: standalone)').matches);
}

function isAppleTouchDevice(): boolean {
  // An iPad introduces itself as a Mac; a Mac has no touch screen.
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

export type InstallWay = 'button' | 'share-menu' | null;

/** How this browser can add the app; null when it cannot, or when this already is the app. */
export function installWay(): InstallWay {
  if (openedAsApp()) return null;
  if (waiting) return 'button';
  return isAppleTouchDevice() ? 'share-menu' : null;
}

/** Opens the browser's own question. The browser allows that once per event. */
export async function askToInstall(): Promise<void> {
  const event = waiting;
  waiting = null;
  changed();
  await event?.prompt();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function useInstallWay(): InstallWay {
  return useSyncExternalStore(subscribe, installWay, () => null);
}
