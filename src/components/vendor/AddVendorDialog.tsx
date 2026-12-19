import React, { useRef } from 'react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { cn } from '../../lib/utils';
import { VENDOR_CATEGORIES, RISK_LEVELS } from '../../lib/vendor/constants';
import { useDialogFocus } from '../../lib/useDialogFocus';

export const SELECT_CLASS =
  'h-9 rounded-md border border-white/10 bg-slate-950 px-3 text-sm text-white [&>option]:bg-slate-950 [&>option]:text-white';

type AddVendorDialogProps = {
  formError: string;
  saving: boolean;
  onClose: () => void;
  onSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
};

export function AddVendorDialog({ formError, saving, onClose, onSubmit }: AddVendorDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  // Focus starts in the dialog, Tab stays inside it, Escape closes it.
  useDialogFocus(dialogRef, () => {
    // Escape must not look like a cancel while the save is already on its way.
    if (!saving) onClose();
  });
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="add-vendor-title" className="w-full max-w-md">
      <form
        onSubmit={onSubmit}
        className="space-y-4 rounded-xl border border-white/10 bg-slate-900 p-6 shadow-xl"
      >
        <h2 id="add-vendor-title" className="text-lg font-semibold text-white">Add Vendor</h2>
        {formError && <p role="alert" className="text-sm text-rose-400">{formError}</p>}
        <div>
          <label htmlFor="add-vendor-name" className="text-xs font-medium text-slate-400">Name</label>
          <Input id="add-vendor-name" name="name" data-autofocus autoComplete="off" className="mt-1 border-white/10 bg-black/20 text-white" required />
        </div>
        <div>
          <label htmlFor="add-vendor-category" className="text-xs font-medium text-slate-400">Category</label>
          <select id="add-vendor-category" name="category" className={cn(SELECT_CLASS, 'mt-1 w-full')} required>
            {VENDOR_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="add-vendor-criticality" className="text-xs font-medium text-slate-400">Criticality</label>
          <select
            id="add-vendor-criticality"
            name="criticality"
            className={cn(SELECT_CLASS, 'mt-1 w-full')}
            defaultValue="Medium"
          >
            {RISK_LEVELS.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="add-vendor-contact" className="text-xs font-medium text-slate-400">Primary contact</label>
          <Input
            id="add-vendor-contact"
            name="primaryContactName"
            className="mt-1 border-white/10 bg-black/20 text-white"
            placeholder="e.g. Jane Doe"
          />
        </div>
        <div>
          <label htmlFor="add-vendor-email" className="text-xs font-medium text-slate-400">Contact email</label>
          <Input
            id="add-vendor-email"
            name="primaryContactEmail"
            type="email"
            className="mt-1 border-white/10 bg-black/20 text-white"
            placeholder="e.g. jane@vendor.com"
          />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button
            type="button"
            variant="outline"
            className="border-white/10"
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            className="bg-primary text-white hover:bg-primary/90"
            disabled={saving}
          >
            {saving ? 'Saving…' : 'Create'}
          </Button>
        </div>
      </form>
      </div>
    </div>
  );
}
