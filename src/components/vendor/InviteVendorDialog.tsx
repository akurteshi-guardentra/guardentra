import React, { useRef, useState } from 'react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { cn } from '../../lib/utils';
import { VENDOR_CATEGORIES } from '../../lib/vendor/constants';
import { SelectMenu } from '../ui/SelectMenu';
import { useDialogFocus } from '../../lib/useDialogFocus';

type InviteVendorDialogProps = {
  inviteError: string;
  inviteSaving: boolean;
  onClose: () => void;
  onSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
};

export function InviteVendorDialog({
  inviteError,
  inviteSaving,
  onClose,
  onSubmit,
}: InviteVendorDialogProps) {
  const [category, setCategory] = useState<string>(VENDOR_CATEGORIES[0]);
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, () => {
    // Escape must not look like a cancel while the save is already on its way.
    if (!inviteSaving) onClose();
  });
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="invite-vendor-title" className="w-full max-w-md">
      <form
        onSubmit={onSubmit}
        className="space-y-4 rounded-xl border border-white/10 bg-slate-900 p-6 shadow-xl"
      >
        <div>
          <h2 id="invite-vendor-title" className="text-lg font-semibold text-white">Invite Vendor</h2>
          <p className="mt-1 text-xs text-slate-400">
            Adds the vendor to your register and queues a welcome email to their primary
            contact.
          </p>
        </div>
        {inviteError && <p role="alert" className="text-sm text-rose-400">{inviteError}</p>}
        <div>
          <label htmlFor="invite-vendor-name" className="text-xs font-medium text-slate-400">Vendor name</label>
          <Input id="invite-vendor-name" name="name" data-autofocus autoComplete="off" className="mt-1 border-white/10 bg-black/20 text-white" required />
        </div>
        <div>
          <label htmlFor="invite-vendor-category" className="text-xs font-medium text-slate-400">Category</label>
          <SelectMenu
            id="invite-vendor-category"
            name="category"
            className="mt-1 block w-full"
            value={category}
            onChange={setCategory}
            options={VENDOR_CATEGORIES.map((c) => ({ value: c, label: c }))}
          />
        </div>
        <div>
          <label htmlFor="invite-vendor-contact" className="text-xs font-medium text-slate-400">Contact name</label>
          <Input
            id="invite-vendor-contact"
            name="primaryContactName"
            className="mt-1 border-white/10 bg-black/20 text-white"
            placeholder="e.g. Jane Doe"
          />
        </div>
        <div>
          <label htmlFor="invite-vendor-email" className="text-xs font-medium text-slate-400">Contact email</label>
          <Input
            id="invite-vendor-email"
            name="primaryContactEmail"
            type="email"
            className="mt-1 border-white/10 bg-black/20 text-white"
            placeholder="e.g. jane@vendor.com"
            required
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
            disabled={inviteSaving}
          >
            {inviteSaving ? 'Sending…' : 'Add & Invite'}
          </Button>
        </div>
      </form>
      </div>
    </div>
  );
}
