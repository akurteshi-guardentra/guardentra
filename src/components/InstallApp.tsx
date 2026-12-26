import React from 'react';
import { Smartphone } from 'lucide-react';
import { Button } from './ui/button';
import { askToInstall, useInstallWay } from '../lib/installApp';

/** Phone menu entry that puts Guardentra on the home screen; absent where that is not possible. */
export function InstallApp() {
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
        onClick={() => (way === 'button' ? void askToInstall().catch(() => {}) : setShowSteps((v) => !v))}
      >
        <Smartphone className="mr-2 h-4 w-4" aria-hidden="true" />
        Install app
      </Button>
      {way === 'share-menu' && (
        <p className="mt-3 text-sm text-slate-300 empty:hidden" role="status">
          {showSteps && 'Tap the Share button of your browser, then choose "Add to Home Screen".'}
        </p>
      )}
    </div>
  );
}
