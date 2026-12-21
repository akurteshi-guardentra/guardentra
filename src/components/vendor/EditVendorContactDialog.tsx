import React, { useRef, useState } from 'react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { useDialogFocus } from '../../lib/useDialogFocus';

type EditVendorContactDialogProps = {
  vendorName: string;
  contactName: string;
  contactEmail: string;
  saving: boolean;
  error: string;
  onClose: () => void;
  onSave: (contact: { primaryContactName: string; primaryContactEmail: string }) => void;
};

/** Administrators change who the vendor's contact is. The change is saved by the server and recorded. */
export function EditVendorContactDialog({
  vendorName,
  contactName,
  contactEmail,
  saving,
  error,
  onClose,
  onSave,
}: EditVendorContactDialogProps) {
  const [name, setName] = useState(contactName);
  const [email, setEmail] = useState(contactEmail);
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, () => {
    // Escape must not look like a cancel while the save is already on its way.
    if (!saving) onClose();
  });
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="edit-contact-title" className="w-full max-w-md">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSave({ primaryContactName: name.trim(), primaryContactEmail: email.trim() });
          }}
          className="space-y-4 rounded-xl border border-white/10 bg-slate-900 p-6 shadow-xl"
        >
          <div>
            <h2 id="edit-contact-title" className="text-lg font-semibold text-white">Change contact</h2>
            <p className="mt-1 text-xs text-slate-400">
              The contact for {vendorName} receives the vendor&apos;s assessment links. The change is recorded in the
              activity history. Assessments already sent keep their recipient until an administrator sends them again.
            </p>
          </div>
          {error && <p role="alert" className="text-sm text-rose-400">{error}</p>}
          <div>
            <label htmlFor="edit-contact-name" className="text-xs font-medium text-slate-400">Contact name</label>
            <Input
              id="edit-contact-name"
              data-autofocus
              autoComplete="off"
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 border-white/10 bg-black/20 text-white"
            />
          </div>
          <div>
            <label htmlFor="edit-contact-email" className="text-xs font-medium text-slate-400">Contact email</label>
            <Input
              id="edit-contact-email"
              type="email"
              autoComplete="off"
              required
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 border-white/10 bg-black/20 text-white"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" className="border-white/10" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" className="bg-primary text-white hover:bg-primary/90" disabled={saving}>
              {saving ? 'Saving…' : 'Save contact'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
