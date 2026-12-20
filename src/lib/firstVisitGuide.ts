import { useEffect, useRef } from 'react';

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
 * If the person opens the guide themselves first, it does not open again.
 * The visit is marked as seen as soon as the page loads, as before.
 */
export function useFirstVisitGuide(isGuideOpen: boolean, open: () => void): void {
  const firstVisit = useRef(false);
  const openedByPerson = useRef(false);
  if (isGuideOpen) openedByPerson.current = true;

  useEffect(() => {
    // The ref keeps "this is the first visit" across a StrictMode re-run of the effect.
    if (!firstVisit.current && localStorage.getItem(GUIDE_SEEN_KEY)) return;
    firstVisit.current = true;
    localStorage.setItem(GUIDE_SEEN_KEY, 'true');
    let timer: ReturnType<typeof setTimeout>;
    const attempt = () => {
      if (openedByPerson.current) return;
      if (isDialogOpen()) {
        timer = setTimeout(attempt, RETRY_MS);
        return;
      }
      open();
    };
    timer = setTimeout(attempt, FIRST_DELAY_MS);
    return () => clearTimeout(timer);
    // Runs once per mount; `open` is a state setter wrapper.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
