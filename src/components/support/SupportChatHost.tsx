import React, { Suspense, lazy } from 'react';
import { MessageCircle } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { SUPPORT_IDENTITY_EVENT, SUPPORT_OPEN_EVENT } from '../../lib/support/supportChatClient';
import { hasPersistedFirebaseSession } from '../../lib/sessionRedirect';

const SupportChatPanel = lazy(() => import('./SupportChatPanel').then((m) => ({ default: m.SupportChatPanel })));

/** The public pages that show the round chat button. The signed-in app opens the chat from its quick guide. */
export function showsSupportLauncher(pathname: string, signedIn: boolean): boolean {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (path === '/') return true;
  return path === '/pricing' && !signedIn;
}

/**
 * Mounted once for the whole app while the support chat switch is on (#531).
 * It only listens and shows a button; the chat window itself is loaded when
 * someone opens it, so pages do not get heavier for visitors who never do.
 */
export function SupportChatHost() {
  const { pathname } = useLocation();
  const [open, setOpen] = React.useState(false);

  React.useEffect(() => {
    const onOpen = () => setOpen(true);
    // Sign-out or another account: the open window shows the previous person's chat, so close it.
    const onIdentity = () => setOpen(false);
    window.addEventListener(SUPPORT_OPEN_EVENT, onOpen);
    window.addEventListener(SUPPORT_IDENTITY_EVENT, onIdentity);
    return () => {
      window.removeEventListener(SUPPORT_OPEN_EVENT, onOpen);
      window.removeEventListener(SUPPORT_IDENTITY_EVENT, onIdentity);
    };
  }, []);

  // The vendor questionnaire page has no support chat: close it when a visitor moves there.
  const onPortal = pathname.startsWith('/portal/');
  if (onPortal) return null;

  return (
    <>
      {!open && showsSupportLauncher(pathname, hasPersistedFirebaseSession()) && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="fixed bottom-4 right-4 z-[60] inline-flex h-12 items-center gap-2 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground shadow-lg hover:bg-primary/90"
        >
          <MessageCircle className="h-5 w-5" aria-hidden="true" />
          Chat with support
        </button>
      )}
      {open && (
        <Suspense fallback={null}>
          <SupportChatPanel onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}
