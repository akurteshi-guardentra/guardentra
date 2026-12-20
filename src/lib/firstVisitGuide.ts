import { useEffect } from 'react';

export const GUIDE_SEEN_KEY = 'guardentra_guide_seen';
const FIRST_DELAY_MS = 2000;
const RETRY_MS = 1000;

/** True while any dialog (Add vendor, Invite, review panel, ...) is on screen. */
export function isDialogOpen(doc: Document = document): boolean {
  return doc.querySelector('[role="dialog"], [role="alertdialog"]') !== null;
}

/**
 * Opens the quick guide once, shortly after a person's first visit.
 * It never opens on top of another dialog: while one is open it waits and
 * tries again, so a form the person has just opened is not covered.
 * The visit is marked as seen only when the guide actually opens.
 */
export function useFirstVisitGuide(open: () => void): void {
  useEffect(() => {
    if (localStorage.getItem(GUIDE_SEEN_KEY)) return;
    let timer: ReturnType<typeof setTimeout>;
    const attempt = () => {
      if (isDialogOpen()) {
        timer = setTimeout(attempt, RETRY_MS);
        return;
      }
      localStorage.setItem(GUIDE_SEEN_KEY, 'true');
      open();
    };
    timer = setTimeout(attempt, FIRST_DELAY_MS);
    return () => clearTimeout(timer);
    // Runs once per mount; `open` is a state setter wrapper.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
