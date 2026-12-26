import React from 'react';
import { Smartphone } from 'lucide-react';
import { Button } from './ui/button';
import { askToInstall, useInstallWay } from '../lib/installApp';

/** Phone menu entry that puts Guardentra on the home screen; absent where that is not possible. */
export function InstallApp({ onAsk }: { onAsk?: () => void }) {
  const way = useInstallWay();
  const [showSteps, setShowSteps] = React.useState(false);
  if (!way) return null;
  return (
    <div className="border-t border-white/5 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] lg:hidden" data-testid="install-app">
      <Button
        type="button"
        variant="outline"
        className="h-11 w-full border-white/10 text-slate-200"
        aria-expanded={way === 'share-menu' ? showSteps : undefined}
        onClick={() => {
          if (way === 'share-menu') return setShowSteps((v) => !v);
          // The button goes away now, so the menu closes and hands the focus back.
          onAsk?.();
          void askToInstall().catch(() => {});
        }}
      >
        <Smartphone className="mr-2 h-4 w-4" aria-hidden="true" />
        Install app
      </Button>
      {way === 'share-menu' && (
        <div role="status" className="text-sm text-slate-300">
          {showSteps && <p className="mt-3">Tap the Share button of your browser, then choose "Add to Home Screen".</p>}
        </div>
      )}
    </div>
  );
}
